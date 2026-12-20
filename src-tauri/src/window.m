#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <ApplicationServices/ApplicationServices.h>
#import <sys/sysctl.h>
#import <unistd.h>

// Only regular applications owned by this login session can be selected.
static bool eligible(NSRunningApplication *app) {
    if (!app || app.processIdentifier <= 0 || app.processIdentifier == getpid() ||
        app.activationPolicy != NSApplicationActivationPolicyRegular ||
        !app.bundleIdentifier.length || app.terminated) return false;
    NSSet *excluded = [NSSet setWithArray:@[@"app.teachdesk.desktop", @"com.apple.systempreferences",
        @"com.apple.Terminal", @"com.googlecode.iterm2", @"com.apple.ScriptEditor2",
        @"com.apple.keychainaccess", @"com.apple.finder", @"com.apple.SecurityAgent",
        @"com.apple.Passwords", @"com.mitchellh.ghostty", @"dev.warp.Warp-Stable"]];
    if ([excluded containsObject:app.bundleIdentifier]) return false;
    struct kinfo_proc info = {0};
    size_t size = sizeof(info);
    int mib[] = {CTL_KERN,KERN_PROC,KERN_PROC_PID,app.processIdentifier};
    return getuid() != 0 && !sysctl(mib,4,&info,&size,NULL,0) && size == sizeof(info)
           && info.kp_eproc.e_ucred.cr_uid == getuid();
}

static NSArray *windows(void) {
    return CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly |
                            kCGWindowListExcludeDesktopElements, kCGNullWindowID));
}
static bool bounds(NSDictionary *w, CGRect *rect) {
    return [w[(id)kCGWindowLayer] intValue] == 0 &&
        CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)w[(id)kCGWindowBounds],rect)
        && rect->size.width >= 80 && rect->size.height >= 60;
}

static char *encoded(id data) {
    NSData *json=[NSJSONSerialization dataWithJSONObject:data options:0 error:nil];
    NSString *str=[[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding];
    return str ? strdup(str.UTF8String) : NULL;
}

static NSString *appIcon(NSRunningApplication *app, NSMutableDictionary *cache) {
    NSString *bid = app.bundleIdentifier;
    if (!bid.length) return @"";
    @synchronized(cache) {
        NSString *cached = cache[bid];
        if (cached) return cached;
    }
    NSImage *img = app.icon;
    if (!img) return @"";
    NSBitmapImageRep *rep = [[NSBitmapImageRep alloc]
        initWithBitmapDataPlanes:NULL pixelsWide:36 pixelsHigh:36 bitsPerSample:8
        samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSCalibratedRGBColorSpace
        bytesPerRow:0 bitsPerPixel:0];
    if (!rep) return @"";
    rep.size = NSMakeSize(36, 36);
    [NSGraphicsContext saveGraphicsState];
    NSGraphicsContext *ctx = [NSGraphicsContext graphicsContextWithBitmapImageRep:rep];
    ctx.imageInterpolation = NSImageInterpolationHigh;
    [NSGraphicsContext setCurrentContext:ctx];
    [img drawInRect:NSMakeRect(0, 0, 36, 36) fromRect:NSZeroRect
          operation:NSCompositingOperationSourceOver fraction:1.0];
    [NSGraphicsContext restoreGraphicsState];
    NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    NSString *url = png.length ? [@"data:image/png;base64," stringByAppendingString:[png base64EncodedStringWithOptions:0]] : @"";
    @synchronized(cache) {
        cache[bid] = url;
    }
    return url;
}

char *td_windows(void) {
    @autoreleasepool {
        static NSMutableDictionary *icons = nil;
        static dispatch_once_t onceToken;
        dispatch_once(&onceToken, ^{ icons = [NSMutableDictionary new]; });
        NSMutableArray *rows=[NSMutableArray new];
        for(NSDictionary *w in windows()){
            CGRect frame;
            if (!bounds(w,&frame)) continue;
            pid_t pid=[w[(id)kCGWindowOwnerPID] intValue];
            NSRunningApplication *app=[NSRunningApplication runningApplicationWithProcessIdentifier:pid];
            if (!eligible(app)) continue;
            NSString *icon = appIcon(app, icons);
            NSMutableDictionary *item = [NSMutableDictionary dictionaryWithDictionary:@{
                @"pid":@(pid),@"id":w[(id)kCGWindowNumber],
                @"bundle":app.bundleIdentifier, @"name":app.localizedName?:app.bundleIdentifier,
                @"width":@((long)frame.size.width),@"height":@((long)frame.size.height)}];
            if (icon.length) item[@"icon"] = icon;
            [rows addObject:item];
        }
        return encoded(rows);
    }
}

static NSPanel *tdPanel;
static id monitor;
static id appObserver;
static NSMutableArray *recorded;
static NSTimeInterval lastScroll;
static pid_t lastPid;

// One pre-click accessibility hint, never a post-click lookup on the next page.
// Access is scoped to an eligible application. Never query values or editable fields.
static NSDictionary *hoverHint;
static NSUInteger recordingGeneration;
static bool probing;
static NSTimeInterval lastProbe;

static id axAttribute(AXUIElementRef element, CFStringRef key) {
    CFTypeRef value = NULL;
    if (AXUIElementCopyAttributeValue(element,key,&value) != kAXErrorSuccess) return nil;
    return CFBridgingRelease(value);
}

static NSDictionary *buttonAt(pid_t pid, NSNumber *wid, CGPoint point, NSTimeInterval stamp) {
    AXUIElementRef app = AXUIElementCreateApplication(pid);
    if (!app) return nil;
    AXUIElementSetMessagingTimeout(app, 0.10);
    AXUIElementRef element = NULL;
    AXError err = AXUIElementCopyElementAtPosition(app, point.x, point.y, &element);
    CFRelease(app);
    if (err != kAXErrorSuccess || !element) return nil;
    NSDictionary *hint = nil;
    AXUIElementSetMessagingTimeout(element, 0.10);
    NSString *role = axAttribute(element, kAXRoleAttribute);
    if ([@[@"AXButton",@"AXMenuButton",@"AXPopUpButton",@"AXMenuItem",@"AXLink",@"AXCheckBox",@"AXRadioButton"] containsObject:role]) {
        NSString *name = axAttribute(element, kAXTitleAttribute);
        if (![name isKindOfClass:NSString.class] || !name.length) name = axAttribute(element,kAXDescriptionAttribute);
        id pos = axAttribute(element,kAXPositionAttribute);
        id size = axAttribute(element,kAXSizeAttribute);
        CGPoint origin;
        CGSize extent;
        if ([name isKindOfClass:NSString.class] && name.length && name.length <= 80 &&
            ![name containsString:@"@"] && ![name containsString:@"://"] &&
            [name rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location == NSNotFound &&
            pos && size && CFGetTypeID((__bridge CFTypeRef)pos) == AXValueGetTypeID() &&
            CFGetTypeID((__bridge CFTypeRef)size) == AXValueGetTypeID() &&
            AXValueGetValue((__bridge AXValueRef)pos,kAXValueCGPointType,&origin) &&
            AXValueGetValue((__bridge AXValueRef)size,kAXValueCGSizeType,&extent)) {
            CGRect rect = (CGRect){origin,extent};
            if (CGRectContainsPoint(rect,point)) hint=@{@"pid":@(pid),@"window":wid,@"name":name,@"ms":@(stamp),
                @"rect":[NSValue valueWithRect:rect]};
        }
    }
    CFRelease(element);
    return hint;
}

static void probe(pid_t pid, NSNumber *wid, CGPoint pt, NSTimeInterval time) {
    if(probing || time-lastProbe < 0.10)return;
    probing=true;
    lastProbe=time;
    NSUInteger generation=recordingGeneration;
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY,0), ^{
        NSDictionary *hint=buttonAt(pid,wid,pt,time);
        dispatch_async(dispatch_get_main_queue(), ^{
            probing=false;
            if (generation == recordingGeneration) hoverHint=hint;
        });
    });
}

void td_end(void){
    if (![NSThread isMainThread]) { dispatch_async(dispatch_get_main_queue(), ^{ td_end(); }); return; }
    if (monitor) [NSEvent removeMonitor:monitor];
    monitor=nil;
    hoverHint=nil;
    ++recordingGeneration;
    if (appObserver) [[NSWorkspace sharedWorkspace].notificationCenter removeObserver:appObserver];
    appObserver=nil;
}
char *td_events(void){ return encoded(recorded?:@[]); }

// Pointer events + app activation in global mode. Mouse-up & timestamps distinguish drags and double-clicks.
// When pid == 0 && wid == 0, record globally across any eligible foreground app (inserting switch steps).
bool td_start(int pid,unsigned wid,bool correction) {
    td_end();
    recorded=[NSMutableArray new];
    lastScroll=-1;
    lastPid=0;
    bool global = (pid == 0 && wid == 0);
    // Count logical events separately, reserving mouse-up for the final gesture.
    int limit = correction ? 40 : 200;
    __block int actionCount = 0;
    NSRunningApplication *owner = global ? nil : [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
    if(!global && !eligible(owner)) return false;
    if (global) {
        appObserver = [[NSWorkspace sharedWorkspace].notificationCenter
            addObserverForName:NSWorkspaceDidActivateApplicationNotification
                        object:nil
                         queue:[NSOperationQueue mainQueue]
                    usingBlock:^(NSNotification *note) {
            if (!monitor || actionCount>=100 || (int)recorded.count >= limit - 1) return;
            NSRunningApplication *app = note.userInfo[NSWorkspaceApplicationKey];
            hoverHint=nil;
            ++recordingGeneration;
            if (!eligible(app) || app.processIdentifier == lastPid) return;
            ++actionCount;
            lastPid = app.processIdentifier;
            NSString *bid = app.bundleIdentifier ?: @"";
            NSString *name = app.localizedName ?: bid;
            NSTimeInterval ms = NSProcessInfo.processInfo.systemUptime * 1000.0;
            [recorded addObject:@{@"kind":@"switch",@"app":bid.length ? bid : name,@"name":name,@"ms":@(ms)}];
        }];
    }
    NSEventMask mask=NSEventMaskLeftMouseDown|NSEventMaskLeftMouseUp|NSEventMaskScrollWheel;
    if (!correction && AXIsProcessTrusted()) mask |= NSEventMaskMouseMoved;
    monitor=[NSEvent addGlobalMonitorForEventsMatchingMask:mask
        handler:^(NSEvent *e) {
        if ((int)recorded.count>=limit || (!global && owner.terminated)) {td_end(); return;}
        if (!correction && actionCount>=100 && e.type!=NSEventTypeLeftMouseUp) return;
        bool moving=e.type==NSEventTypeMouseMoved;
        if (moving && (probing || e.timestamp-lastProbe < 0.10)) return;
        NSRunningApplication *front = [NSWorkspace sharedWorkspace].frontmostApplication;
        if (!front || !e.CGEvent) return;
        if (global) {
            if (!eligible(front)) return;
        } else if (front.processIdentifier != pid) {
            return;
        }
        bool scroll=e.type==NSEventTypeScrollWheel;
        if(scroll && (!e.scrollingDeltaY || (lastScroll>=0 && e.timestamp-lastScroll<0.35)))return;
        CGPoint pt=CGEventGetLocation(e.CGEvent);
        pid_t wantPid = global ? front.processIdentifier : pid;
        for(NSDictionary *w in windows()){
            CGRect r;
            if(!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)w[(id)kCGWindowBounds],&r)
                || !CGRectContainsPoint(r,pt) || [w[(id)kCGWindowAlpha] doubleValue]==0) continue;
            if (tdPanel && [w[(id)kCGWindowNumber] intValue] == tdPanel.windowNumber) continue;
            if ([w[(id)kCGWindowOwnerPID] intValue] != wantPid) return;
            if (!global && [w[(id)kCGWindowNumber] unsignedIntValue] != wid) return;
            if(!bounds(w,&r))return;
            if(moving){ probe(wantPid,w[(id)kCGWindowNumber],pt,e.timestamp); return; }
            if(global && lastPid != wantPid && e.type==NSEventTypeLeftMouseUp)return;
            if (global && lastPid != wantPid && (int)recorded.count >= limit - 1) {td_end();return;}
            long x=MIN(999, MAX(0, (long)(1000*(pt.x-r.origin.x)/r.size.width)));
            long y=MIN(999, MAX(0, (long)(1000*(pt.y-r.origin.y)/r.size.height)));
            if (global && lastPid != wantPid && (int)recorded.count < limit - 1) {
                ++actionCount;
                lastPid = wantPid;
                NSString *bid = front.bundleIdentifier ?: @"";
                NSString *name = front.localizedName ?: bid;
                [recorded addObject:@{@"kind":@"switch",@"app":bid.length ? bid : name,@"name":name,@"ms":@(e.timestamp*1000)}];
            }
            if(!correction && actionCount>=100 && e.type!=NSEventTypeLeftMouseUp){td_end();return;}
            if(e.type!=NSEventTypeLeftMouseUp) ++actionCount;
            if(scroll){
                hoverHint=nil;
                ++recordingGeneration;
                lastScroll=e.timestamp;
                [recorded addObject:@{@"kind":@"scroll",@"x":@(x),@"y":@(y),@"delta":@(e.scrollingDeltaY>0?3:-3),@"ms":@(e.timestamp*1000)}];
            }else {
                NSString *kind=e.type==NSEventTypeLeftMouseUp ? @"up" : @"click";
                NSMutableDictionary *row=[@{@"kind":kind,@"x":@(x),@"y":@(y),@"ms":@(e.timestamp*1000),@"window":w[(id)kCGWindowNumber]} mutableCopy];
                if(!correction && e.type==NSEventTypeLeftMouseDown){
                    row[@"count"]=@(e.clickCount);
                    row[@"bundle"]=front.bundleIdentifier;
                    NSDictionary *hint=hoverHint;
                    CGRect b=[hint[@"rect"] rectValue];
                    if ([hint[@"window"] isEqual:row[@"window"]] && [hint[@"pid"] intValue]==wantPid && e.timestamp >= [hint[@"ms"] doubleValue] &&
                        e.timestamp-[hint[@"ms"] doubleValue]<1.5 && CGRectContainsPoint(b,pt) && CGRectContainsRect(r,b)) {
                        row[@"button"]=@{@"name":hint[@"name"],@"rect":@[
                          @((b.origin.x-r.origin.x)*1000/r.size.width),@((b.origin.y-r.origin.y)*1000/r.size.height),
                          @(b.size.width*1000/r.size.width),@(b.size.height*1000/r.size.height)]};
                    }
                    hoverHint=nil;
                    ++recordingGeneration;
                }
                [recorded addObject:row];
            }
            if ((int)recorded.count>=limit) td_end();
            return;
        }
    }];
    if (!monitor) td_end();
    return monitor!=nil;
}

bool td_activate(int pid) {
    NSRunningApplication *app=[NSRunningApplication runningApplicationWithProcessIdentifier:pid];
    return eligible(app) && (app.active || [app activateWithOptions:0]);
}
int td_front(void) {return [NSWorkspace sharedWorkspace].frontmostApplication.processIdentifier;}

// The cue lives above the target, outside the captured window and the input path.
@interface TDOutline : NSView
@property BOOL teaching;
@property NSPoint point;
@property NSTimeInterval until;
@end

@implementation TDOutline
- (BOOL)isFlipped { return YES; }
- (void)drawRect:(NSRect)dirty {
    NSRectFillUsingOperation(dirty, NSCompositingOperationClear);
    NSColor *accent = self.teaching ? [NSColor colorWithSRGBRed:0.96 green:0.62 blue:0.12 alpha:1] : [NSColor colorWithSRGBRed:0.03 green:0.69 blue:0.82 alpha:1];
    NSBezierPath *edge = [NSBezierPath bezierPathWithRoundedRect:NSInsetRect(self.bounds, 1.5, 1.5)
                                                      xRadius:10 yRadius:10];
    for (int pass = 0; pass < 2; pass++) {
        [(pass ? accent : [NSColor colorWithWhite:1 alpha:0.65]) setStroke];
        edge.lineWidth = pass ? 2 : 3;
        [edge stroke];
    }
    if (!self.until) return;
    NSPoint p = NSMakePoint(self.point.x * NSWidth(self.bounds), self.point.y * NSHeight(self.bounds));
    NSBezierPath *ring = [NSBezierPath bezierPathWithOvalInRect:NSMakeRect(p.x-12, p.y-12, 24, 24)];
    [[accent colorWithAlphaComponent:0.18] setFill];
    [ring fill];
    [NSColor.whiteColor setStroke];
    ring.lineWidth = 4;
    [ring stroke];
    [accent setStroke];
    ring.lineWidth = 2;
    [ring stroke];
    [accent setFill];
    [[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(p.x-3, p.y-3, 6, 6)] fill];
}
@end

static NSTimer *tracking;
static int owner;
static CGWindowID tracked;

static void refreshOutline(void) {
    NSArray *rows = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, tracked));
    NSDictionary *w = rows.firstObject;
    CGRect r;
    if ([w[(id)kCGWindowOwnerPID] intValue] != owner || ![w[(id)kCGWindowIsOnscreen] boolValue] ||
        !CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)w[(id)kCGWindowBounds], &r) ||
        CGRectIsEmpty(r)) {
        [tdPanel orderOut:nil];
        [tracking invalidate];
        tracking = nil;
        return;
    }
    int front = td_front();
    if (front != owner && front != getpid()) {
        if (tdPanel.visible) [tdPanel orderOut:nil];
        return;
    }
    r.origin.y = NSMaxY(NSScreen.screens.firstObject.frame) - CGRectGetMaxY(r);
    if (!NSEqualRects(tdPanel.frame, r)) [tdPanel setFrame:r display:YES];
    TDOutline *view = (TDOutline *)tdPanel.contentView;
    if (view.until && NSProcessInfo.processInfo.systemUptime >= view.until) {
        view.until = 0;
        view.needsDisplay = YES;
    }
    if (!tdPanel.visible) [tdPanel orderFrontRegardless];
}

void td_highlight(int pid, unsigned wid, int x, int y) {
    if (!wid) {
        [tracking invalidate];
        tracking = nil;
        [tdPanel orderOut:nil];
        tracked = 0;
        return;
    }
    if (!tdPanel) {
        tdPanel = [[NSPanel alloc] initWithContentRect:NSMakeRect(0,0,1,1)
            styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
            backing:NSBackingStoreBuffered defer:NO];
        tdPanel.opaque = NO;
        tdPanel.backgroundColor = NSColor.clearColor;
        tdPanel.hasShadow = NO;
        tdPanel.ignoresMouseEvents = YES;
        tdPanel.hidesOnDeactivate = NO;
        tdPanel.level = NSFloatingWindowLevel;
        tdPanel.sharingType = NSWindowSharingNone;
        tdPanel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces |
            NSWindowCollectionBehaviorFullScreenAuxiliary | NSWindowCollectionBehaviorIgnoresCycle;
        tdPanel.contentView = [TDOutline new];
    }
    TDOutline *view = (TDOutline *)tdPanel.contentView;
    view.teaching = x == -2;
    if (view.teaching || wid != tracked || pid != owner) view.until = 0;
    tracked = wid;
    owner = pid;
    if (x >= 0 && y >= 0) {
        view.point = NSMakePoint(x/1000., y/1000.);
        view.until = NSProcessInfo.processInfo.systemUptime + 0.42;
    }
    view.needsDisplay = YES;
    if (!tracking) {
        tracking = [NSTimer scheduledTimerWithTimeInterval:0.08 repeats:YES
            block:^(NSTimer *timer) { (void)timer; refreshOutline(); }];
    }
    refreshOutline();
}

bool td_focused(int pid, unsigned wid, unsigned popup) {
    if (td_front() != pid) return false;
    for (NSDictionary *w in windows()) {
        if ([w[(id)kCGWindowOwnerPID] intValue] != pid) continue;
        unsigned current = [w[(id)kCGWindowNumber] unsignedIntValue];
        if (current == popup || current == wid) return true;
        CGRect r;
        if (bounds(w, &r)) return false;
    }
    return false;
}
