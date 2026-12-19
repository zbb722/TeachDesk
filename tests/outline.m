// Standalone AppKit loop over the disposable browser created by native.mjs.
#import "../src-tauri/src/window.m"

static void tick(double seconds) {
    [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:seconds]];
}

int main(int argc, char **argv) {
    @autoreleasepool {
        assert(argc == 2);
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
        [NSApp finishLaunching];
        int pid = atoi(argv[1]);
        unsigned wid = 0;
        CGRect frame;
        for (NSDictionary *w in windows()) {
            if ([w[(id)kCGWindowOwnerPID] intValue] == pid && bounds(w, &frame)) {
                wid = [w[(id)kCGWindowNumber] unsignedIntValue];
                break;
            }
        }
        assert(pid && wid && td_front() == pid);
        td_highlight(pid, wid, 500, 550);
        tick(0.1);
        assert(tdPanel.visible && !tdPanel.keyWindow && tdPanel.ignoresMouseEvents);
        assert(td_front() == pid && CGSizeEqualToSize(tdPanel.frame.size, frame.size));
        TDOutline *view = (TDOutline *)tdPanel.contentView;
        assert(view.until > 0);
        puts("Outline ready");
        fflush(stdout);
        tick(0.5);
        assert(view.until == 0);
        td_highlight(pid, wid, -2, -2);
        tick(0.05);
        assert(view.teaching && tdPanel.ignoresMouseEvents && td_front() == pid);
        assert(td_start(pid, wid, true));
        tick(0.08);
        td_end();
        td_highlight(pid, wid, -1, -1);
        assert(!view.teaching && monitor == nil);
        for (int i = 0; i < 900 && tdPanel.visible; i++) tick(0.1);
        td_highlight(0, 0, -1, -1);
        assert(!tracking && !tdPanel.visible);
    }
}
