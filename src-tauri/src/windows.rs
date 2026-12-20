// Window metadata stays in the native process. Never accept a path from the webview.
use super::*;
use sha2::{Digest, Sha256};
use std::{
    mem::size_of_val,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE, HWND, LPARAM, LRESULT, RECT, WPARAM},
    Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED},
    Security::{
        EqualSid, GetTokenInformation, TokenElevation, TokenUser, TOKEN_ELEVATION, TOKEN_QUERY,
        TOKEN_USER,
    },
    System::{LibraryLoader::GetModuleHandleW, Threading::*},
    UI::{
        Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK},
        WindowsAndMessaging::*,
    },
};

pub(super) const PROVIDER: &str = "cua-mcp-provider-windows";
pub(super) const KEYBOARD: &str = "activeSurface";

struct Owned(HANDLE);
impl Drop for Owned {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}

// Keep the token buffer alive while comparing the SID pointers into it.
unsafe fn user(process: HANDLE, storage: &mut [usize; 32]) -> Option<*mut std::ffi::c_void> {
    let mut token = null_mut();
    if OpenProcessToken(process, TOKEN_QUERY, &mut token) == 0 {
        return None;
    }
    let token = Owned(token);
    let mut elevation = TOKEN_ELEVATION::default();
    let mut size = 0;
    if GetTokenInformation(
        token.0,
        TokenElevation,
        (&raw mut elevation).cast(),
        size_of_val(&elevation) as u32,
        &mut size,
    ) == 0
        || elevation.TokenIsElevated != 0
    {
        return None;
    }
    if GetTokenInformation(
        token.0,
        TokenUser,
        storage.as_mut_ptr().cast(),
        size_of_val(storage) as u32,
        &mut size,
    ) == 0
    {
        return None;
    }
    Some((*storage.as_ptr().cast::<TOKEN_USER>()).User.Sid)
}

fn executable(pid: u32) -> Option<String> {
    unsafe {
        if pid == 0 || pid == std::process::id() {
            return None;
        }
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return None;
        }
        let process = Owned(process);
        let (mut own, mut other) = ([0; 32], [0; 32]);
        if EqualSid(
            user(GetCurrentProcess(), &mut own)?,
            user(process.0, &mut other)?,
        ) == 0
        {
            return None;
        }
        let mut buf = vec![0u16; 32768];
        let mut size = buf.len() as u32;
        if QueryFullProcessImageNameW(process.0, 0, buf.as_mut_ptr(), &mut size) == 0 {
            return None;
        }
        let path = String::from_utf16(&buf[..size as usize]).ok()?;
        let name = Path::new(&path).file_name()?.to_str()?.to_ascii_lowercase();
        if path.as_bytes().get(1..3) != Some(b":\\")
            || !name.ends_with(".exe")
            || matches!(
                name.as_str(),
                "teachdesk.exe"
                    | "explorer.exe"
                    | "applicationframehost.exe"
                    | "systemsettings.exe"
                    | "consent.exe"
                    | "cmd.exe"
                    | "conhost.exe"
                    | "powershell.exe"
                    | "pwsh.exe"
                    | "windowsterminal.exe"
                    | "regedit.exe"
                    | "taskmgr.exe"
                    | "credentialuibroker.exe"
                    | "mmc.exe"
            )
        {
            return None;
        }
        Some(path)
    }
}

fn identity(path: &str) -> String {
    let file = Path::new(path)
        .file_name()
        .unwrap_or_default()
        .to_string_lossy();
    let mut label = format!("{file}#");
    for byte in Sha256::digest(path.as_bytes()) {
        use std::fmt::Write;
        write!(label, "{byte:02x}").unwrap();
    }
    label
}

pub(super) fn selector(t: &Target) -> Res<String> {
    executable(t.pid as u32)
        .filter(|path| identity(path) == t.bundle)
        .ok_or_else(|| "目标程序已变化".into())
}
unsafe fn frame(hwnd: HWND) -> Option<RECT> {
    let mut rect = RECT::default();
    if GetWindowRect(hwnd, &mut rect) == 0
        || rect.right - rect.left < 80
        || rect.bottom - rect.top < 60
    {
        return None;
    }
    Some(rect)
}

unsafe fn target(hwnd: HWND) -> Option<Target> {
    if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 || GetWindowTextLengthW(hwnd) == 0 {
        return None;
    }
    let mut cloaked = 0u32;
    if DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED as u32, (&raw mut cloaked).cast(), 4) < 0
        || cloaked != 0
    {
        return None;
    }
    let rect = frame(hwnd)?;
    let mut pid = 0;
    GetWindowThreadProcessId(hwnd, &mut pid);
    let path = executable(pid)?;
    Some(Target {
        pid: pid as i32,
        id: hwnd as usize as u32,
        name: Path::new(&path).file_stem()?.to_str()?.into(),
        bundle: identity(&path),
        width: (rect.right - rect.left) as u32,
        height: (rect.bottom - rect.top) as u32,
        icon: None,
    })
}

pub(super) fn visible() -> Res<Vec<Target>> {
    unsafe extern "system" fn collect(hwnd: HWND, rows: LPARAM) -> i32 {
        if let Some(t) = target(hwnd) {
            (*(rows as *mut Vec<Target>)).push(t);
        }
        1
    }
    let mut rows = Vec::new();
    if unsafe { EnumWindows(Some(collect), (&raw mut rows) as LPARAM) } == 0 {
        return Err("无法列出窗口".into());
    }
    Ok(rows)
}
fn handle(t: &Target) -> HWND {
    t.id as usize as HWND
}
pub(super) fn current(t: &Target) -> Res<bool> {
    Ok(unsafe { target(handle(t)) }.as_ref() == Some(t))
}
pub(super) use selector as consent_label;
pub(super) fn activate(t: &Target) {
    unsafe {
        if target(handle(t)).as_ref() == Some(t) {
            SetForegroundWindow(handle(t));
        }
    }
}
pub(super) fn foreground(t: &Target) -> bool {
    let mut pid = 0;
    unsafe {
        let hwnd = GetForegroundWindow();
        GetWindowThreadProcessId(hwnd, &mut pid);
        hwnd == handle(t) && pid == t.pid as u32
    }
}

#[derive(Default)]
struct Recorder {
    hook: usize,
    activation: usize,
    actions: usize,
    selected: Option<Target>,
    global: bool,
    last_pid: i32,
    last_scroll: Option<u32>,
    steps: Vec<Value>,
    correction: bool,
}
static RECORDER: std::sync::LazyLock<Mutex<Recorder>> = std::sync::LazyLock::new(Mutex::default);

// Installed from the synchronous UI command on the WebView message loop.
// Ignore injected events, overlays and clicks in other windows of the same app.
unsafe fn capture(r: &mut Recorder, msg: u32, e: &MSLLHOOKSTRUCT) -> Option<()> {
    if e.flags & LLMHF_INJECTED != 0 {
        return None;
    }
    let limit = if r.correction { 40 } else { 200 };
    if !r.correction && r.actions >= 100 && msg != WM_LBUTTONUP {
        return None;
    }
    let t = if r.global {
        let hwnd = GetForegroundWindow();
        if GetAncestor(WindowFromPoint(e.pt), GA_ROOT) != hwnd {
            return None;
        }
        target(hwnd)?
    } else {
        let sel = r.selected.as_ref()?.clone();
        if !foreground(&sel) || GetAncestor(WindowFromPoint(e.pt), GA_ROOT) != handle(&sel) {
            return None;
        }
        sel
    };
    let rect = frame(handle(&t))?;
    let (x, y) = (e.pt.x - rect.left, e.pt.y - rect.top);
    if rect.right - rect.left != t.width as i32
        || rect.bottom - rect.top != t.height as i32
        || x < 0
        || y < 0
        || x as u32 >= t.width
        || y as u32 >= t.height
    {
        return None;
    }
    let (x, y) = (
        (x as u32 * 1000 / t.width) as u16,
        (y as u32 * 1000 / t.height) as u16,
    );
    if r.global
        && ((msg == WM_LBUTTONUP && r.last_pid != t.pid) || !r.activate(&t, e.time, limit - 1))
    {
        return None;
    }
    if !r.correction && r.actions >= 100 && msg != WM_LBUTTONUP {
        return None;
    }
    if msg == WM_MOUSEWHEEL {
        let delta = (e.mouseData >> 16) as i16;
        if delta == 0
            || r.last_scroll
                .is_some_and(|time| e.time.wrapping_sub(time) < 350)
        {
            return None;
        }
        r.last_scroll = Some(e.time);
        r.steps.push(json!({
            "kind": "scroll",
            "x": x,
            "y": y,
            "delta": if delta > 0 { 3 } else { -3 },
            "ms": e.time
        }));
    } else {
        let kind = if msg == WM_LBUTTONUP { "up" } else { "click" };
        r.steps
            .push(json!({"kind":kind, "x":x, "y":y, "ms":e.time,"window":t.id}));
    }
    if msg != WM_LBUTTONUP {
        r.actions += 1;
    }
    if r.steps.len() >= limit {
        r.detach()
    }
    Some(())
}
unsafe extern "system" fn mouse(code: i32, msg: WPARAM, data: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32
        && matches!(msg as u32, WM_LBUTTONDOWN | WM_LBUTTONUP | WM_MOUSEWHEEL)
    {
        if let Ok(mut r) = RECORDER.try_lock() {
            capture(&mut r, msg as u32, &*(data as *const MSLLHOOKSTRUCT));
        }
    }
    CallNextHookEx(null_mut(), code, msg, data)
}
unsafe extern "system" fn activated(
    hook: HWINEVENTHOOK,
    _event: u32,
    hwnd: HWND,
    _obj: i32,
    _child: i32,
    _thread: u32,
    ms: u32,
) {
    if hwnd.is_null() || GetForegroundWindow() != hwnd {
        return;
    }
    if let Some(t) = target(hwnd) {
        if let Ok(mut r) = RECORDER.try_lock() {
            if r.global && r.activation == hook as usize {
                r.activate(&t, ms, 199);
            }
        }
    }
}
impl Recorder {
    fn activate(&mut self, t: &Target, ms: u32, limit: usize) -> bool {
        if self.last_pid == t.pid {
            return true;
        }
        if self.actions >= 100 || self.steps.len() >= limit {
            return false;
        }
        self.actions += 1;
        self.last_pid = t.pid;
        self.steps
            .push(json!({"kind":"switch","app":t.bundle,"name":t.name,"ms":ms}));
        true
    }
    fn detach(&mut self) {
        if self.activation != 0 {
            unsafe {
                UnhookWinEvent(self.activation as HWINEVENTHOOK);
            }
            self.activation = 0;
        }
        self.selected = None;
        self.global = false;
        self.last_pid = 0;
        if self.hook != 0 {
            unsafe {
                UnhookWindowsHookEx(self.hook as HHOOK);
            }
            self.hook = 0;
        }
    }
}
pub(super) fn start(t: Option<&Target>, correction: bool) -> bool {
    let mut r = RECORDER.lock().unwrap();
    r.detach();
    let hook = unsafe { SetWindowsHookExW(WH_MOUSE_LL, Some(mouse), GetModuleHandleW(null()), 0) };
    if hook.is_null() {
        return false;
    }
    *r = Recorder {
        hook: hook as usize,
        activation: if t.is_none() {
            unsafe {
                SetWinEventHook(
                    EVENT_SYSTEM_FOREGROUND,
                    EVENT_SYSTEM_FOREGROUND,
                    null_mut(),
                    Some(activated),
                    0,
                    0,
                    WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
                ) as usize
            }
        } else {
            0
        },
        correction,
        selected: t.cloned(),
        global: t.is_none(),
        ..Recorder::default()
    };
    true
}
pub(super) fn stop() {
    RECORDER.lock().unwrap().detach()
}
pub(super) fn events() -> Res<Value> {
    Ok(json!(RECORDER.lock().unwrap().steps))
}

#[test]
fn same_filename_does_not_share_grants() {
    assert_ne!(identity(r"C:\A\app.exe"), identity(r"C:\B\app.exe"));
    assert!(!identity(r"C:\Users\private\app.exe").contains("private"));
}

#[path = "outline.rs"]
mod outline;
pub(super) use outline::highlight;

pub(super) fn focused(t: &Target, popup: u32) -> bool {
    let mut pid = 0;
    unsafe {
        let hwnd = GetForegroundWindow();
        GetWindowThreadProcessId(hwnd, &mut pid);
        pid == t.pid as u32 && (hwnd == handle(t) || hwnd as usize == popup as usize)
    }
}
pub(super) fn owner_front(t: &Target) -> bool {
    let mut pid = 0;
    unsafe {
        GetWindowThreadProcessId(GetForegroundWindow(), &mut pid);
    }
    pid == t.pid as u32
}
pub(super) fn desk_front() -> bool {
    let mut pid = 0;
    unsafe {
        GetWindowThreadProcessId(GetForegroundWindow(), &mut pid);
    }
    pid == std::process::id()
}
