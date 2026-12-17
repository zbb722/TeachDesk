#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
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

static id monitor;
static NSMutableArray *recorded;
static NSTimeInterval lastScroll;
void td_end(void){
    if (![NSThread isMainThread]) { dispatch_async(dispatch_get_main_queue(), ^{ td_end(); }); return; }
    if (monitor) [NSEvent removeMonitor:monitor];
    monitor=nil;
}
char *td_events(void){ return encoded(recorded?:@[]); }

// Only mouse-down and vertical wheel events. Never subscribe to keyboard or clipboard data.
bool td_start(int pid,unsigned wid) {
    td_end();
    recorded=[NSMutableArray new];
    lastScroll=-1;
    NSRunningApplication *owner=[NSRunningApplication runningApplicationWithProcessIdentifier:pid];
    if(!eligible(owner)) return false;
    monitor=[NSEvent addGlobalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown|NSEventMaskScrollWheel
        handler:^(NSEvent *e) {
        if (recorded.count>=20 || owner.terminated) {td_end(); return;}
        if ([NSWorkspace sharedWorkspace].frontmostApplication.processIdentifier!=pid || !e.CGEvent) return;
        bool scroll=e.type==NSEventTypeScrollWheel;
        if(scroll && (!e.scrollingDeltaY || (lastScroll>=0 && e.timestamp-lastScroll<0.35)))return;
        CGPoint pt=CGEventGetLocation(e.CGEvent);
        for(NSDictionary *w in windows()){
            CGRect r;
            if(!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)w[(id)kCGWindowBounds],&r)
                || !CGRectContainsPoint(r,pt) || [w[(id)kCGWindowAlpha] doubleValue]==0) continue;
            if([w[(id)kCGWindowNumber] unsignedIntValue]!=wid || [w[(id)kCGWindowOwnerPID] intValue]!=pid) return;
            if(!bounds(w,&r))return;
            long x=MIN(999, (long)(1000*(pt.x-r.origin.x)/r.size.width));
            long y=MIN(999, (long)(1000*(pt.y-r.origin.y)/r.size.height));
            if(scroll){
                lastScroll=e.timestamp;
                [recorded addObject:@{@"kind":@"scroll",@"x":@(x),@"y":@(y),@"delta":@(e.scrollingDeltaY>0?3:-3)}];
            }else{
                [recorded addObject:@{@"kind":@"click",@"x":@(x),@"y":@(y)}];
            }
            if (recorded.count>=20) td_end();
            return;
        }
    }];
    return monitor!=nil;
}

bool td_activate(int pid) {
    NSRunningApplication *app=[NSRunningApplication runningApplicationWithProcessIdentifier:pid];
    return eligible(app) && (app.active || [app activateWithOptions:0]);
}
int td_front(void) {return [NSWorkspace sharedWorkspace].frontmostApplication.processIdentifier;}
