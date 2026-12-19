use super::*;
use std::ffi::{c_char, c_void, CStr};

extern "C" {
    fn td_windows() -> *mut c_char;
    fn td_events() -> *mut c_char;
    fn td_start(pid: i32, wid: u32, correction: bool) -> bool;
    fn td_end();
    fn td_activate(pid: i32) -> bool;
    fn td_front() -> i32;
    fn td_focused(pid: i32, wid: u32, popup: u32) -> bool;
    fn td_highlight(pid: i32, wid: u32, x: i32, y: i32);
    fn free(ptr: *mut c_void);
}
fn decode(p: *mut c_char) -> Res<Value> {
    if p.is_null() {
        return Err("无法读取窗口".into());
    }
    unsafe {
        let parsed = serde_json::from_slice(CStr::from_ptr(p).to_bytes());
        free(p.cast());
        parsed.map_err(|e| e.to_string())
    }
}
pub(super) fn visible() -> Res<Vec<Target>> {
    serde_json::from_value(decode(unsafe { td_windows() })?).map_err(|e| e.to_string())
}

pub(super) fn start(t: Option<&Target>, correction: bool) -> bool {
    unsafe {
        match t {
            Some(t) => td_start(t.pid, t.id, correction),
            None => td_start(0, 0, false),
        }
    }
}
pub(super) fn stop() {
    unsafe { td_end() }
}
pub(super) fn events() -> Res<Value> {
    decode(unsafe { td_events() })
}
pub(super) fn activate(t: &Target) {
    unsafe {
        td_activate(t.pid);
    }
}
pub(super) use foreground as owner_front;
pub(super) fn foreground(t: &Target) -> bool {
    unsafe { td_front() == t.pid }
}
pub(super) fn selector(t: &Target) -> Res<String> {
    Ok(t.pid.to_string())
}
pub(super) const PROVIDER: &str = "cua-mcp-provider";
pub(super) const KEYBOARD: &str = "targetApp";

pub(super) fn current(t: &Target) -> Res<bool> {
    Ok(visible()?.contains(t))
}
pub(super) fn consent_label(t: &Target) -> Res<String> {
    Ok(t.bundle.clone())
}

pub(super) fn highlight(pid: i32, wid: u32, x: i32, y: i32) {
    unsafe { td_highlight(pid, wid, x, y) }
}

pub(super) fn focused(t: &Target, popup: u32) -> bool {
    unsafe { td_focused(t.pid, t.id, popup) }
}
pub(super) fn desk_front() -> bool {
    unsafe { td_front() == std::process::id() as i32 }
}
