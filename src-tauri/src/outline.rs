// All calls and WM_TIMER callbacks run on the Tauri UI thread.
use super::*;
use std::{
    cell::Cell,
    time::{Duration, Instant},
};
use windows_sys::{w, Win32::Graphics::Gdi::*};

#[derive(Clone, Copy)]
struct Cue {
    teaching: bool,
    panel: HWND,
    target: HWND,
    pid: u32,
    mark: Option<(i32, i32, Instant)>,
}
thread_local! {
    static CUE: Cell<Option<Cue>> = const { Cell::new(None) };
}

pub(crate) fn highlight(pid: i32, wid: u32, x: i32, y: i32) {
    unsafe {
        let old = CUE.get();
        if wid == 0 {
            CUE.set(None);
            if let Some(c) = old {
                DestroyWindow(c.panel);
            }
            return;
        }
        let panel = match old {
            Some(c) => c.panel,
            None => {
                let class = w!("TeachDeskOutline");
                let instance = GetModuleHandleW(null());
                RegisterClassW(&WNDCLASSW {
                    lpfnWndProc: Some(events),
                    hInstance: instance,
                    lpszClassName: class,
                    ..Default::default()
                });
                let panel = CreateWindowExW(
                    WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                    class,
                    null(),
                    WS_POPUP,
                    0,
                    0,
                    0,
                    0,
                    null_mut(),
                    null_mut(),
                    instance,
                    null(),
                );
                if panel.is_null() {
                    return;
                }
                if SetLayeredWindowAttributes(panel, 0, 255, LWA_COLORKEY) == 0
                    || SetTimer(panel, 1, 80, None) == 0
                {
                    DestroyWindow(panel);
                    return;
                }
                SetWindowDisplayAffinity(panel, WDA_EXCLUDEFROMCAPTURE);
                panel
            }
        };
        let target = wid as usize as HWND;
        let mark = if x == -2 {
            None
        } else if x >= 0 && y >= 0 {
            Some((x, y, Instant::now() + Duration::from_millis(420)))
        } else {
            old.filter(|c| c.target == target).and_then(|c| c.mark)
        };
        CUE.set(Some(Cue {
            teaching: x == -2,
            panel,
            target,
            pid: pid as u32,
            mark,
        }));
        refresh();
        InvalidateRect(panel, null(), 0);
    }
}

unsafe fn refresh() {
    let Some(mut c) = CUE.get() else { return };
    let mut pid = 0;
    let mut bounds = RECT::default();
    if GetWindowThreadProcessId(c.target, &mut pid) == 0
        || pid != c.pid
        || IsWindowVisible(c.target) == 0
        || IsIconic(c.target) != 0
        || GetWindowRect(c.target, &mut bounds) == 0
    {
        highlight(0, 0, -1, -1);
        return;
    }
    let mut front = 0;
    GetWindowThreadProcessId(GetForegroundWindow(), &mut front);
    if front != pid && front != std::process::id() {
        if IsWindowVisible(c.panel) != 0 {
            ShowWindow(c.panel, SW_HIDE);
        }
        return;
    }
    let mut prev = RECT::default();
    GetWindowRect(c.panel, &mut prev);
    if IsWindowVisible(c.panel) == 0 || EqualRect(&prev, &bounds) == 0 {
        SetWindowPos(
            c.panel,
            HWND_TOPMOST,
            bounds.left,
            bounds.top,
            bounds.right - bounds.left,
            bounds.bottom - bounds.top,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
        InvalidateRect(c.panel, null(), 0);
    }
    if c.mark.is_some_and(|(_, _, end)| Instant::now() >= end) {
        c.mark = None;
        CUE.set(Some(c));
        InvalidateRect(c.panel, null(), 0);
    }
}

unsafe extern "system" fn events(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match msg {
        WM_NCHITTEST => HTTRANSPARENT as LRESULT,
        WM_TIMER => {
            refresh();
            0
        }
        WM_PAINT => {
            let mut paint = PAINTSTRUCT::default();
            let dc = BeginPaint(hwnd, &mut paint);
            let mut r = RECT::default();
            GetClientRect(hwnd, &mut r);
            FillRect(dc, &r, GetStockObject(BLACK_BRUSH) as _);
            let scale = (windows_sys::Win32::UI::HiDpi::GetDpiForWindow(hwnd) as i32 / 96).max(1);
            let color = if CUE.get().is_some_and(|c| c.teaching) {
                0x001f9ef5
            } else {
                0x00d1b008
            };
            let pen = CreatePen(PS_SOLID, 2 * scale, color);
            let prev = SelectObject(dc, pen);
            let brush = SelectObject(dc, GetStockObject(HOLLOW_BRUSH));
            // GetWindowRect includes invisible resize margins, even offscreen
            // when maximized. Inset the border only, retaining DSH coordinates.
            let mut edge = r;
            if let Some(c) = CUE.get() {
                let mut visible = RECT::default();
                let mut panel = RECT::default();
                if DwmGetWindowAttribute(
                    c.target,
                    windows_sys::Win32::Graphics::Dwm::DWMWA_EXTENDED_FRAME_BOUNDS as u32,
                    (&raw mut visible).cast(),
                    size_of_val(&visible) as u32,
                ) >= 0
                    && GetWindowRect(hwnd, &mut panel) != 0
                {
                    OffsetRect(&mut visible, -panel.left, -panel.top);
                    if IntersectRect(&mut edge, &r, &visible) == 0 {
                        edge = r;
                    }
                }
            }
            RoundRect(
                dc,
                edge.left + scale,
                edge.top + scale,
                edge.right - scale,
                edge.bottom - scale,
                16 * scale,
                16 * scale,
            );
            if let Some((x, y, _)) = CUE.get().and_then(|c| c.mark) {
                let (cx, cy, d) = (r.right * x / 1000, r.bottom * y / 1000, 12 * scale);
                Ellipse(dc, cx - d, cy - d, cx + d, cy + d);
                Ellipse(
                    dc,
                    cx - 2 * scale,
                    cy - 2 * scale,
                    cx + 2 * scale,
                    cy + 2 * scale,
                );
            }
            SelectObject(dc, brush);
            SelectObject(dc, prev);
            DeleteObject(pen);
            EndPaint(hwnd, &paint);
            0
        }
        _ => DefWindowProcW(hwnd, msg, w, l),
    }
}
