// Scope one connection to one visible window. Never run a caller-supplied program.
use super::*;
use serde::{Deserialize, Serialize};
use std::{
    io::{BufRead, BufReader},
    process::{Child, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod platform;
#[cfg(windows)]
#[path = "windows.rs"]
mod platform;
use platform::{visible, KEYBOARD};
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Target {
    pid: i32,
    id: u32,
    pub(super) bundle: String,
    pub(super) name: String,
    width: u32,
    height: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    icon: Option<String>,
}
// Match persistent identities before labels. Never guess between unrelated windows.
fn select_window(wins: &[Target], query: &str, current: Option<&Target>) -> Res<Option<Target>> {
    let q = query.trim().to_lowercase();
    let rank = |t: &Target| {
        if t.bundle.to_lowercase() == q {
            0
        } else if t.name.to_lowercase() == q {
            1
        } else if q.chars().count() >= 3
            && !q.contains(['.', '#'])
            && t.name.to_lowercase().split_whitespace().any(|w| w == q)
        {
            2
        } else {
            3
        }
    };
    let Some(best) = wins.iter().map(rank).filter(|n| *n < 3).min() else {
        return Ok(None);
    };
    let mut matches = wins.iter().filter(|w| rank(w) == best);
    let first = matches.next().unwrap();
    if matches.next().is_none() {
        return Ok(Some(first.clone()));
    }
    if let Some(bound) = current.filter(|t| rank(t) == best && wins.contains(t)) {
        return Ok(Some(bound.clone()));
    }
    Err("存在多个匹配窗口，请指定要操作的窗口".into())
}
impl PartialEq for Target {
    fn eq(&self, other: &Self) -> bool {
        self.pid == other.pid
            && self.id == other.id
            && self.bundle == other.bundle
            && self.name == other.name
            && self.width == other.width
            && self.height == other.height
    }
}
fn verify(t: &Target, project: &str, state: &Store) -> Res<()> {
    let data: Value =
        serde_json::from_str(&read(&state.db.lock().unwrap())?).map_err(|e| e.to_string())?;
    if data["current"] != project
        || !data["projects"].as_array().is_some_and(|ps| {
            ps.iter()
                .any(|p| p["id"] == project && p["allowed"] == t.bundle)
        })
    {
        return Err("当前项目未授权此应用".into());
    }
    if !platform::current(t)? {
        return Err(TARGET_LOST.into());
    }
    Ok(())
}
#[tauri::command]
pub fn windows(window: WebviewWindow) -> Res<Vec<Target>> {
    main_only(&window)?;
    visible()
}

pub fn start_correction(t: &Target) -> bool {
    platform::start(Some(t), true)
}
pub fn finish_correction() -> Res<Value> {
    platform::stop();
    platform::events()
}

pub fn stop_recording() {
    platform::stop()
}
#[tauri::command]
pub fn record(
    window: WebviewWindow,
    state: State<Store>,
    project: String,
    target: Option<Target>,
    op: String,
) -> Res<Value> {
    main_only(&window)?;
    if op == "stop" {
        stop_recording();
        return platform::events();
    }
    if op == "start" {
        if let Some(t) = target.as_ref() {
            verify(t, &project, &state)?;
        }
        if !platform::start(target.as_ref(), false) {
            return Err("无法监听鼠标事件".into());
        }
    } else if op == "poll" {
        if let Some(t) = target.as_ref() {
            if let Err(reason) = verify(t, &project, &state) {
                stop_recording();
                return Err(reason);
            }
        }
    } else {
        return Err("未知录制操作".into());
    }
    platform::events()
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum Action {
    Click { x: u16, y: u16 },
    Button { name: String },
    Switch { app: String },
    Scroll { x: u16, y: u16, delta: i8 },
    Type { text: String },
    Key { key: String },
}
impl Action {
    fn encode(&self) -> Res<(String, String)> {
        match self {
            Action::Button { .. } if cfg!(windows) => Err("Windows 暂不支持按名称点击，请改用坐标点击".into()),
            Action::Button { name } if buttons::valid_name(name) => Ok((
                String::new(), format!("按名称点击按钮「{name}」\n找不到唯一匹配项时停止。")
            )),
            Action::Switch { app } if !app.trim().is_empty() && app.chars().count()<=100 &&
                !app.chars().any(|c|c.is_control()||matches!(c,'\u{2028}'..='\u{202e}'|'\u{2066}'..='\u{2069}')) => Ok((
                String::new(), format!("切换到应用「{}」", app.trim()),
            )),
            Action::Click {x,y} if *x<=999 && *y<=999 => Ok((
                format!("activeSurface.click([{x},{y}],{{relative:true}})"),
                format!("点击窗口位置 ({x}, {y}) / 1000"),
            )),
            Action::Scroll {x,y,delta} if *x<=999 && *y<=999 && (-10..=10).contains(delta) && *delta!=0 => Ok((
                format!("activeSurface.scroll({{x:{x},y:{y},deltaLinesX:0,deltaLinesY:{delta},relative:true}})"),
                format!("在 ({x}, {y}) / 1000 向{}滚动 {} 行",if *delta>0{"上"}else{"下"},delta.abs()),
            )),
            Action::Type {text} if !text.trim().is_empty() && text.chars().count()<=300 &&
                !text.chars().any(|c|c.is_control()||matches!(c,'\u{2028}'..='\u{202e}'|'\u{2066}'..='\u{2069}')) => Ok((
                format!("{KEYBOARD}.typeText({})",json!(text)),
                format!("在当前焦点输入以下文字\n{text}"),
            )),
            Action::Key {key} if ["tab","return","escape","space","up","down","left","right"].contains(&key.as_str()) => Ok((
                format!("{KEYBOARD}.pressKey({})",json!(key)),format!("按键 {key}"),
            )),
            _ => Err("拒绝未知操作、越界坐标、控制字符或不支持的按键".into())
        }
    }
    fn kind_name(&self) -> &'static str {
        match self {
            Action::Click { .. } => "click",
            Action::Button { .. } => "button",
            Action::Switch { .. } => "switch",
            Action::Scroll { .. } => "scroll",
            Action::Type { .. } => "type",
            Action::Key { .. } => "key",
        }
    }
    fn safe_summary(&self) -> String {
        match self {
            Action::Click { .. } => "点击界面元素".into(),
            Action::Button { .. } => "点击按钮".into(),
            Action::Switch { .. } => "切换应用".into(),
            Action::Scroll { delta, .. } => if *delta > 0 {
                "向上滚动"
            } else {
                "向下滚动"
            }
            .into(),
            Action::Type { .. } => "输入文字".into(),
            Action::Key { key } => format!("按键 {key}"),
        }
    }
}

const TARGET_LOST: &str = "目标窗口已关闭、隐藏或大小变化，请重新选择";
const ROOT_MISSING: &str = "目标窗口暂时不可见，请检查原窗口";
const VIEW_EXPIRED: &str = "界面已更新，请重新观察";
fn view_error(message: &str) -> bool {
    matches!(message, ROOT_MISSING | VIEW_EXPIRED)
}

// Only repeat reads. Each retry rechecks the original target and its authorization.
fn retry_read<T>(mut read: impl FnMut() -> Res<T>) -> Res<T> {
    let mut result = read();
    for delay in [80, 180] {
        if !result
            .as_ref()
            .is_err_and(|e| view_error(e) || e == TARGET_LOST)
        {
            break;
        }
        thread::sleep(Duration::from_millis(delay));
        result = read();
    }
    result
}

// Observation, readiness checks and dispatch must resolve the same window.
// Recheck inside the DSH request in case a menu changed during approval.
const SURFACES: &str = r#"const wins = (await targetApp.getWindows()).filter(w => w.isOnScreen);
            const mainWin = wins.find(w => w.windowId === surface.windowId);
            if (!mainWin) throw Error("ROOT_MISSING");
            const mb = mainWin.bounds;
            const overlaps = (a, b) => a && b && a.x < b.x + b.width + 120 && a.x + a.width + 120 > b.x && a.y < b.y + b.height + 120 && a.y + a.height + 120 > b.y;
            const popups = wins.filter(w => w.windowId !== surface.windowId && w.bounds && w.bounds.width >= 40 && w.bounds.height >= 24 && overlaps(w.bounds, mb) && (!w.title || w.bounds.width * w.bounds.height < mb.width * mb.height * 0.5));
            const current = popups[0] || mainWin;
            const currentId = current.windowId;
            // Only compare metadata inside DSH. Titles never enter the execution log.
            const viewKey = w => JSON.stringify([w.windowId, w.title, w.bounds?.width, w.bounds?.height, mainWin.title]);
            const changed = currentId !== activeSurface.windowId || (observedView !== null && observedView !== viewKey(current));"#;

// Discard queued paints when a newer target, pause or stop wins the race.
static CUE_VERSION: AtomicU64 = AtomicU64::new(0);

fn paint(app: &tauri::AppHandle, epoch: u64, pid: i32, wid: u32, point: Option<(i32, i32)>) {
    let version = CUE_VERSION.fetch_add(1, Ordering::SeqCst) + 1;
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if CUE_VERSION.load(Ordering::SeqCst) != version {
            return;
        }
        let (x, y) = point.unwrap_or((-1, -1));
        if active(&handle.state::<Store>(), epoch).is_ok() {
            platform::highlight(pid, wid, x, y);
        } else {
            platform::highlight(0, 0, -1, -1);
        }
    });
}

#[tauri::command]
pub fn set_highlight(app: tauri::AppHandle, visible: bool) {
    if visible {
        let state = app.state::<Store>();
        if let Ok(connection) = state.connection.try_lock() {
            if let Some(session) = connection.as_ref() {
                if live::guard(session.ticket).is_ok() {
                    session.cue(None);
                }
            }
        };
    } else {
        clear_highlight(app);
    }
}

pub fn clear_highlight(app: tauri::AppHandle) {
    let epoch = app.state::<Store>().stop.load(Ordering::SeqCst);
    paint(&app, epoch, 0, 0, None);
}

pub struct Session {
    ticket: Option<u64>,
    app: Option<tauri::AppHandle>,
    epoch: u64,
    surface_id: u32,
    child: Child,
    rx: mpsc::Receiver<String>,
    id: u64,
    _dir: tempfile::TempDir,
    screen: bool,
    bound: Option<(String, Target)>,
    global: Option<String>,
    current_target: Option<Target>,
}
impl Drop for Session {
    fn drop(&mut self) {
        self.child.stdin.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
fn ioerr(e: std::io::Error) -> String {
    e.to_string()
}
fn active(state: &Store, epoch: u64) -> Res<()> {
    if state.stop.load(Ordering::SeqCst) != epoch {
        Err("已停止".into())
    } else {
        Ok(())
    }
}
impl Session {
    fn open(state: &Store, epoch: u64) -> Res<Self> {
        let span = perf::Span::start("desktop.session_open");
        let dir = tempfile::tempdir().map_err(ioerr)?;
        let profile = dir.path().join("profiles/cua-mcp");
        fs::create_dir_all(&profile).map_err(ioerr)?;
        let config = format!(
            "- id: {}
  config:
    agentPreset: ptc
    blockSystemInput: true
    connectTimeoutMs: 20000
    screenshotTarget: {{longEdge: 1440, maxBytes: 850000}}
    inputGap:
      activate: {{quietForMs: 100, maxWaitMs: 450, events: keyboard}}
      show: {{quietForMs: 100, maxWaitMs: 450, events: keyboard}}
",
            platform::PROVIDER
        );
        fs::write(profile.join("cordis.patch.yml"), config).map_err(ioerr)?;
        let mut child = planner::command()?
            .args(["--profile", "cua-mcp"])
            .current_dir(dir.path())
            .env("DSH_HOME", dir.path())
            .env("DSH_CUA_CONSENT", "elicit")
            .env("DSH_CUA_WORKSPACE", dir.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(ioerr)?;
        let output = child.stdout.take().unwrap();
        let (tx, rx) = mpsc::sync_channel(16);
        thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
        let mut s = Self {
            ticket: None,
            app: None,
            epoch,
            surface_id: 0,
            child,
            rx,
            id: 0,
            _dir: dir,
            screen: false,
            bound: None,
            global: None,
            current_target: None,
        };
        let hello=s.request("initialize",json!({"protocolVersion":"2025-11-25","clientInfo":{"name":"TeachDesk","version":env!("CARGO_PKG_VERSION")},"capabilities":{"elicitation":{"form":{}}}}),false,state,epoch)?;
        if hello["serverInfo"]["name"] != "dsh_cua"
            || hello["serverInfo"]["version"] != "0.3.0-rc.3"
        {
            return Err("DSH Computer Use 不兼容".into());
        }
        s.send(json!({"jsonrpc":"2.0","method":"notifications/initialized","params":{}}))?;
        s.request(
            "tools/call",
            json!({"name":"cua_get_api_reference","arguments":{}}),
            false,
            state,
            epoch,
        )?;
        span.finish(json!({"provider": platform::PROVIDER}));
        Ok(s)
    }
    fn send(&mut self, frame: Value) -> Res<()> {
        writeln!(self.child.stdin.as_mut().unwrap(), "{frame}").map_err(ioerr)
    }
    fn request(
        &mut self,
        method: &str,
        params: Value,
        mut consent: bool,
        state: &Store,
        epoch: u64,
    ) -> Res<Value> {
        active(state, epoch)?;
        live::guard(self.ticket)?;
        self.id += 1;
        self.send(json!({"jsonrpc":"2.0","method":method,"id":self.id,"params":params}))?;
        let deadline = Instant::now() + Duration::from_secs(42);
        loop {
            active(state, epoch)?;
            if Instant::now() > deadline {
                return Err("DSH 桌面请求超时，已断开".into());
            }
            let line = match self.rx.recv_timeout(Duration::from_millis(45)) {
                Ok(l) => l,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(_) => return Err("DSH 连接中断，请检查运行环境".into()),
            };
            let Ok(mut f) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if f["method"] == "elicitation/create" {
                // Only the fixed getApp request follows explicit user selection and a native consent dialog.
                let allow = consent
                    && f["params"]["message"].as_str().is_some_and(|m| {
                        m.starts_with(
                            "Allow computer use to launch if needed, read, capture, and control ",
                        )
                    })
                    && f.pointer("/params/requestedSchema/properties/decision/enum")
                        .and_then(Value::as_array)
                        .is_some_and(|a| a.contains(&json!("Allow for this session")));
                consent = false;
                let result = if allow && live::guard(self.ticket).is_ok() {
                    json!({"action":"accept","content":{"decision":"Allow for this session"}})
                } else {
                    json!({"action":"decline"})
                };
                active(state, epoch)?;
                self.send(json!({"jsonrpc":"2.0","id":f["id"],"result":result}))?;
                continue;
            }
            if f.get("method").is_some() || f["id"] != self.id {
                continue;
            }
            if f.get("error").is_some() {
                return Err("DSH MCP 请求失败".into());
            }
            if f["result"]["isError"] == true {
                let raw = f["result"]["content"][0]["text"].as_str().unwrap_or("");
                let code = raw
                    .split(|c: char| !c.is_ascii_uppercase() && c != '_')
                    .find(|s| s.len() > 4 && s.contains('_'))
                    .unwrap_or("CUA");
                match code {
                    "ROOT_MISSING" => return Err(ROOT_MISSING.into()),
                    "WINDOW_CHANGED" | "WINDOW_NOT_FOUND" => return Err(VIEW_EXPIRED.into()),
                    _ => {}
                }
                return Err(format!(
                    "DSH 操作失败（{code}）。请检查权限和目标窗口，重新连接后再试。"
                ));
            }
            return Ok(f["result"].take());
        }
    }
    fn call(&mut self, code: &str, consent: bool, state: &Store, epoch: u64) -> Res<Value> {
        let mut result=self.request("tools/call",json!({"name":"cua_run_code","arguments":{"description":"TeachDesk scoped window operation","code":code,"timeoutMs":35000}}),consent,state,epoch)?;
        let blocks = result["content"].as_array_mut().ok_or("DSH 未返回结果")?;
        let mut img: Option<(Value, Value)> = None;
        let mut json_val: Option<Value> = None;
        for b in blocks {
            if img.is_none()
                && b["type"] == "image"
                && b["data"].is_string()
                && matches!(
                    b["mimeType"].as_str(),
                    Some("image/jpeg" | "image/png" | "image/webp")
                )
            {
                img = Some((b["data"].take(), b["mimeType"].clone()));
            } else if json_val.is_none() {
                if let Some(v) = b["text"]
                    .as_str()
                    .and_then(|s| serde_json::from_str::<Value>(s).ok())
                {
                    json_val = Some(v);
                }
            }
        }
        if let Some((data, mime)) = img {
            let mut obj = json!({"mimeType": mime});
            obj["data"] = data;
            if let Some(meta) = &json_val {
                obj["surfaceId"] = meta["surfaceId"].clone();
            }
            if let Some(hints) = json_val.as_ref().and_then(|v| v["hints"].as_str()) {
                if !hints.is_empty() {
                    obj["hints"] = json!(hints);
                }
            }
            return Ok(obj);
        }
        if let Some(v) = json_val {
            return Ok(v);
        }
        Err("DSH 返回格式未知".into())
    }
    fn check(&mut self, state: &Store, epoch: u64) -> Res<Value> {
        self.call(
            "inspect(JSON.stringify((await cua.getCapabilities()).permissions))",
            false,
            state,
            epoch,
        )
    }
    fn bind(&mut self, project: &str, t: &Target, state: &Store, epoch: u64) -> Res<()> {
        let perms = self.check(state, epoch)?;
        self.screen = perms["screenRecording"] == true;
        if perms["accessibility"] != true {
            return Err(if cfg!(windows) {
                "DSH 无法访问桌面，请检查 Windows 会话"
            } else {
                "请先为 DSH Computer Use 授予辅助功能权限"
            }
            .into());
        }
        verify(t, project, state)?;
        let init = format!(
            r#"const targetApp = await cua.getApp({});
               const candidates = (await targetApp.getWindows()).filter(w => w.isOnScreen && w.windowId === '{}');
               if (candidates.length !== 1) throw Error("WINDOW_CHANGED");
               const surface = await targetApp.getWindow(candidates[0].windowId);
               let activeSurface = surface; let observedView = null;
               inspect(JSON.stringify(surface.windowId === candidates[0].windowId))"#,
            json!(platform::selector(t)?),
            t.id
        );
        if self.call(&init, true, state, epoch)? != true {
            return Err("DSH 未找到此窗口".into());
        }
        verify(t, project, state)?;
        self.bound = Some((project.to_owned(), t.clone()));
        self.global = None;
        self.surface_id = t.id;
        self.current_target = Some(t.clone());
        Ok(())
    }
    fn bind_global(&mut self, project: &str, state: &Store, epoch: u64) -> Res<()> {
        let perms = self.check(state, epoch)?;
        self.screen = perms["screenRecording"] == true;
        if perms["accessibility"] != true {
            return Err(if cfg!(windows) {
                "DSH 无法访问桌面，请检查 Windows 会话"
            } else {
                "请先为 DSH Computer Use 授予辅助功能权限"
            }
            .into());
        }
        self.call(
            "const apps = new Map(); let targetApp = null; let surface = null; let activeSurface = null; let observedView = null; inspect(JSON.stringify(true));",
            false,
            state,
            epoch,
        )?;
        self.bound = None;
        self.global = Some(project.to_owned());
        self.current_target = None;
        Ok(())
    }
    fn switch_app(&mut self, project: &str, query: &str, state: &Store, epoch: u64) -> Res<Value> {
        if self.global.as_deref() != Some(project) {
            return Err("当前未处于全局自动模式".into());
        }
        let q = query.trim();
        Self::check_global_app(q)?;
        let wins = visible()?;
        let matched = select_window(&wins, q, self.current_target.as_ref())?;
        if let Some(t) = matched {
            return self.switch_window(t, state, epoch);
        }
        if cfg!(windows) {
            return Err(format!("未找到正在运行的「{q}」窗口，请先打开该应用"));
        }
        let launch_code = format!(
            r#"{{ const found = (await cua.findApps({})).filter(a => {{
              const id = (a.id || '').toLowerCase();
              return !['app.teachdesk.desktop','com.apple.systempreferences','com.apple.terminal','com.googlecode.iterm2','com.apple.scripteditor2','com.apple.keychainaccess','com.apple.finder','com.apple.securityagent','com.apple.passwords','com.mitchellh.ghostty','dev.warp.warp-stable'].includes(id);
            }});
            if (!found.length) throw Error("APP_NOT_FOUND");
            const exact = found.filter(a => (a.displayName || '').toLowerCase() === {} || (a.id || '').toLowerCase() === {});
            if (exact.length !== 1) throw Error("APP_NOT_FOUND");
            const pick = exact[0];
            const key = pick.identity || pick.id;
            let appObj = apps.get(key);
            if (!appObj) {{ appObj = await cua.getApp(key); apps.set(key, appObj); }}
            try {{ await appObj.show(); }} catch {{}}
            try {{ await appObj.activate(); }} catch {{}}
            let ws = [];
            for (let i = 0; i < 12; i++) {{
              ws = (await appObj.getWindows()).filter(w => w.isOnScreen);
              if (ws.length) break;
              await new Promise(r => setTimeout(r, 150));
            }}
            if (ws.length !== 1) throw Error("WINDOW_CHANGED");
            targetApp = appObj;
            surface = await targetApp.getWindow(ws[0].windowId);
            activeSurface = surface; observedView = null;
            inspect(JSON.stringify({{ windowId: surface.windowId, id: pick.id || '', name: pick.displayName || {} }})); }}"#,
            json!(q),
            json!(q.to_lowercase()),
            json!(q.to_lowercase()),
            json!(q)
        );
        let launched = self.call(&launch_code, true, state, epoch)?;
        let after = visible()?;
        let lid = launched["id"].as_str().unwrap_or("").to_lowercase();
        let next_target = after
            .into_iter()
            .find(|w| {
                launched["windowId"] == w.id.to_string()
                    && !lid.is_empty()
                    && w.bundle.eq_ignore_ascii_case(&lid)
            })
            .ok_or("未识别新窗口，请重新选择")?;
        self.surface_id = next_target.id;
        self.current_target = Some(next_target.clone());
        Ok(json!({ "dispatched": true, "target": next_target }))
    }
    fn check_global_app(q: &str) -> Res<()> {
        let ql = q.to_lowercase();
        if [
            "terminal",
            "iterm",
            "ghostty",
            "warp",
            "keychain",
            "password",
            "systempreferences",
            "system settings",
            "系统设置",
            "钥匙串",
            "密码",
            "终端",
            "teachdesk",
            "cmd",
            "powershell",
            "regedit",
            "taskmgr",
        ]
        .iter()
        .any(|bad| ql.contains(bad))
        {
            return Err("安全限制：全局模式禁止操作终端、密码或系统设置类应用".into());
        }
        Ok(())
    }
    fn switch_window(&mut self, t: Target, state: &Store, epoch: u64) -> Res<Value> {
        self.bind_visible(t, state, epoch, true)
    }
    fn bind_visible(&mut self, t: Target, state: &Store, epoch: u64, activate: bool) -> Res<Value> {
        Self::check_global_app(&format!("{} {}", t.name, t.bundle))?;
        let sel = platform::selector(&t)?;
        let activate_js = if activate && cfg!(target_os = "macos") && !platform::foreground(&t) {
            "try { await targetApp.activate(); } catch {}"
        } else {
            ""
        };
        let code = format!(
            r#"{{ const sel = {};
                let appObj = apps.get(sel);
                if (!appObj) {{ appObj = await cua.getApp(sel); apps.set(sel, appObj); }}
                const ws = (await appObj.getWindows()).filter(w => w.isOnScreen);
                const chosen = ws.find(w => w.windowId === '{}');
                if (!chosen) throw Error("WINDOW_CHANGED");
                targetApp = appObj;
                surface = await targetApp.getWindow(chosen.windowId);
                activeSurface = surface; observedView = null;
                {}
                inspect(JSON.stringify(true)); }}"#,
            json!(sel),
            t.id,
            activate_js
        );
        self.call(&code, true, state, epoch)?;
        if activate && cfg!(windows) {
            platform::activate(&t);
        }
        self.surface_id = t.id;
        self.current_target = Some(t.clone());
        Ok(json!({ "dispatched": true, "target": t }))
    }
    pub fn check_owner(&self) -> Res<()> {
        if let Some(t) = &self.current_target {
            if !platform::current(t)? || !(platform::owner_front(t) || platform::desk_front()) {
                return Err("目标应用已变化，已停止执行".into());
            }
        }
        Ok(())
    }

    pub fn takeover_target(&self) -> Res<Option<&Target>> {
        if let Some(t) = &self.current_target {
            if !platform::current(t)?
                || !(platform::focused(t, self.surface_id) || platform::desk_front())
            {
                return Err("目标窗口已变化或失焦，已停止执行".into());
            }
        }
        Ok(self.current_target.as_ref())
    }
    pub fn teaching(&self, on: bool) {
        if let (Some(app), Some(t)) = (&self.app, &self.current_target) {
            paint(app, self.epoch, t.pid, t.id, on.then_some((-2, -2)));
        }
    }
    fn cue(&self, point: Option<(i32, i32)>) {
        if let (Some(app), Some(t)) = (&self.app, &self.current_target) {
            paint(app, self.epoch, t.pid, self.surface_id, point);
        }
    }

    fn verify_scope(
        &self,
        t: Option<&Target>,
        project: &str,
        state: &Store,
        epoch: u64,
    ) -> Res<()> {
        if self.global.as_deref() != Some(project) {
            let t = t.ok_or("请重新连接所选窗口")?;
            if self.bound.as_ref() != Some(&(project.to_owned(), t.clone())) {
                return Err("请重新连接所选窗口".into());
            }
        }
        if let Some(t) = t {
            retry_read(|| {
                active(state, epoch)?;
                live::guard(self.ticket)?;
                verify(t, project, state)
            })?;
        }
        Ok(())
    }

    fn changed(&self, unknown: bool) -> Res<Value> {
        self.check_owner()?;
        let dispatched = (!unknown).then_some(false);
        Ok(json!({"surfaceChanged":true, "dispatched":dispatched, "outcomeUnknown":unknown}))
    }

    fn check_ready(
        &mut self,
        t: Option<&Target>,
        project: &str,
        state: &Store,
        epoch: u64,
    ) -> Res<Value> {
        let span = perf::Span::start("desktop.check_ready");
        self.verify_scope(t, project, state, epoch)?;
        if self.current_target.is_none() {
            return Ok(json!({"ready": false, "surfaceChanged": false, "foreground": false}));
        }
        let code = format!(
            r#"{{ {SURFACES}
            inspect(JSON.stringify({{ready:true, surfaceChanged:changed, currentId}}));
        }}"#
        );
        let mut res = retry_read(|| self.call(&code, false, state, epoch))?;
        let id = res
            .as_object_mut()
            .and_then(|v| v.remove("currentId"))
            .and_then(|v| v.as_str()?.parse().ok())
            .ok_or("无法检查目标窗口")?;
        let fg = self
            .current_target
            .as_ref()
            .is_some_and(|t| platform::focused(t, id));
        res["foreground"] = json!(fg);
        span.finish(json!({
            "ready": res["ready"],
            "surfaceChanged": res["surfaceChanged"],
            "foreground": fg
        }));
        Ok(res)
    }
    fn buttons(
        &mut self,
        t: Option<&Target>,
        project: &str,
        state: &Store,
        epoch: u64,
    ) -> Res<Vec<buttons::Button>> {
        self.verify_scope(t, project, state, epoch)?;
        if cfg!(windows) {
            return Ok(vec![]);
        }
        let view=self.call(
            r#"{const w=(await targetApp.getWindows()).find(w => w.windowId === activeSurface.windowId && w.isOnScreen);
                if (!w) throw Error("WINDOW_CHANGED");
                inspect(JSON.stringify({tree:await activeSurface.getAccessibilityTree({details:true,maxElements:800}),frame:w.bounds}));}"#,
            false,state,epoch)?;
        Ok(buttons::parse(&view))
    }
    fn apply(
        &mut self,
        t: Option<&Target>,
        project: &str,
        op: Option<Action>,
        state: &Store,
        epoch: u64,
    ) -> Res<Value> {
        let is_global = self.global.as_deref() == Some(project);
        self.verify_scope(t, project, state, epoch)?;
        if let Some(action) = op {
            let span = perf::Span::start("desktop.execute");
            let kind = action.kind_name();
            if let Action::Switch { app } = &action {
                let res = self.switch_app(project, app, state, epoch);
                span.finish(json!({"kind": kind, "ok": res.is_ok()}));
                return res;
            }
            if is_global && self.current_target.is_none() {
                return Err("请先切换到目标应用窗口".into());
            }
            let mut point = match &action {
                Action::Click { x, y } | Action::Scroll { x, y, .. } => {
                    Some((*x as i32, *y as i32))
                }
                _ => None,
            };
            let (mut expression, _) = action.encode()?;
            if let Action::Button { name } = &action {
                // A solver or dialog may still be loading. Retry only reads, never the press.
                let mut found = None;
                for delay in [0, 100, 200, 400, 800, 1200] {
                    if delay > 0 {
                        for _ in 0..delay / 50 {
                            thread::sleep(Duration::from_millis(50));
                            active(state, epoch)?;
                            live::guard(self.ticket)?;
                        }
                        let ready = self.check_ready(t, project, state, epoch)?;
                        if ready["surfaceChanged"] == true {
                            return self.changed(false);
                        }
                        if ready["foreground"] != true && !platform::desk_front() {
                            return Err("目标窗口已失焦，已停止执行".into());
                        }
                    }
                    let rows = match self.buttons(t, project, state, epoch) {
                        Err(e) if view_error(&e) => return self.changed(false),
                        other => other?,
                    };
                    if let Some(button) = rows.into_iter().find(|b| b.name == *name) {
                        found = Some(button);
                        break;
                    }
                }
                let found = found.ok_or("没有找到唯一、可用的同名控件，请检查窗口或调整步骤")?;
                let [x, y, w, h] = found.rect;
                point = Some(((x + w / 2.).round() as i32, (y + h / 2.).round() as i32));
                expression = format!("activeSurface.invoke('{}')", found.id);
                if !is_global {
                    self.verify_scope(t, project, state, epoch)?;
                }
            }
            let target = self.current_target.as_ref().ok_or("未连接目标窗口")?;
            let already_front = platform::focused(target, self.surface_id);
            if !already_front {
                if platform::desk_front() {
                    platform::activate(target);
                    for _ in 0..10 {
                        active(state, epoch)?;
                        live::guard(self.ticket)?;
                        if platform::focused(target, self.surface_id) {
                            break;
                        }
                        thread::sleep(Duration::from_millis(20));
                    }
                }
                if !platform::focused(target, self.surface_id) {
                    // A new dialog may own focus, including after approval in the HUD.
                    if platform::owner_front(target) {
                        let ready = self.check_ready(t, project, state, epoch)?;
                        if ready["surfaceChanged"] == true && ready["foreground"] == true {
                            return self.changed(false);
                        }
                    }
                    return Err("目标窗口已失焦，已停止执行".into());
                }
            }
            active(state, epoch)?;
            self.cue(point);
            let code = format!(
                r#"{{ {SURFACES}
                if (changed) {{
                    inspect(JSON.stringify({{surfaceChanged:true, dispatched:false}}));
                }} else {{
                    observedView = viewKey(current);
                    inspect(JSON.stringify(await {expression}));
                }} }}"#
            );
            let report = self.call(&code, false, state, epoch);
            span.finish(json!({
                "kind": kind,
                "alreadyFront": already_front,
                "ok": report.as_ref().is_ok_and(|r| r["dispatched"] == true)
            }));
            let report = match report {
                Ok(r) if r["surfaceChanged"] == true && r["dispatched"] == false => {
                    return self.changed(false)
                }
                Err(e) if e == ROOT_MISSING => return self.changed(false),
                // A provider error after entering the input API is not proof the action failed.
                Err(e) if e == VIEW_EXPIRED => return self.changed(true),
                other => other?,
            };
            if report["dispatched"] != true {
                return Err("DSH 未派发此操作".into());
            }
            return Ok(report);
        }
        let span = perf::Span::start("desktop.observe");
        if is_global && self.current_target.is_none() {
            let list: Vec<String> = visible()?
                .into_iter()
                .map(|w| format!("- {} ({}, {}x{})", w.name, w.bundle, w.width, w.height))
                .collect();
            let out = json!({
                "mimeType": "text/plain",
                "data": format!("Global auto mode active. No window focused yet. Call switch first.\nOpen windows:\n{}", list.join("\n"))
            });
            span.finish(json!({"mode": "global_list", "windows": list.len()}));
            return Ok(out);
        }
        let pick_surface = r#"
            activeSurface = surface;
            if (popups.length) {
              try { activeSurface = await targetApp.getWindow(popups[0].windowId); } catch { activeSurface = surface; }
            }"#;
        let code = if !self.screen {
            format!(
                r#"{{ {SURFACES} {pick_surface}
                let tree;
                try {{
                  tree = await activeSurface.getAccessibilityTree({{details:true, maxElements:240}});
                }} catch {{
                  activeSurface = surface;
                  tree = await surface.getAccessibilityTree({{details:true, maxElements:240}});
                }}
                const w = wins.find(x => x.windowId === activeSurface.windowId) || mainWin;
                observedView = viewKey(w);
                inspect(JSON.stringify({{surfaceId:activeSurface.windowId,mimeType:"text/plain",
                  data:"Window bounds: "+JSON.stringify(w.bounds)+"\n"+tree.slice(0,18000)}}));}}"#
            )
        } else {
            let hints_js = if cfg!(target_os = "macos") {
                r#"let hints = '';
                try {
                  const w = wins.find(x => x.windowId === activeSurface.windowId) || mainWin;
                  const b = w && w.bounds;
                  if (b && b.width > 0 && b.height > 0) {
                    const tree = await activeSurface.getAccessibilityTree({details:true, maxElements:320});
                    const out = [];
                    const seen = new Set();
                    for (const line of String(tree || '').split('\n')) {
                      const m = line.match(/^\s*- (?:\[\d+\] )?(AX(?:Button|MenuButton|PopUpButton|MenuItem|Link|Tab|RadioButton|CheckBox|TextField|SearchField|ComboBox|Row|OutlineRow|StaticText))\s+.*?"((?:[^"\\]|\\.)+)".*?bounds=\[(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(\d+(?:\.\d+)?),(\d+(?:\.\d+)?)\]/);
                      if (!m || line.includes(' disabled ')) continue;
                      const label = m[2].replace(/\\"/g, '"').trim();
                      if (!label || label.length > 60) continue;
                      const l = +m[3], t = +m[4], ew = +m[5], eh = +m[6];
                      if (ew <= 0 || eh <= 0) continue;
                      const cx = Math.round(((l + ew / 2 - b.x) / b.width) * 1000);
                      const cy = Math.round(((t + eh / 2 - b.y) / b.height) * 1000);
                      if (cx < 0 || cx > 999 || cy < 0 || cy > 999) continue;
                      const item = `${m[1].slice(2)} "${label}" (${cx},${cy})`;
                      if (seen.has(item)) continue;
                      seen.add(item);
                      out.push(item);
                      if (out.length >= 120) break;
                    }
                    const kind = activeSurface.windowId === surface.windowId ? 'main' : 'popup';
                    hints = `Surface: ${kind} ${Math.round(b.width)}x${Math.round(b.height)}` + (out.length ? '\n' + out.join('\n') : '');
                  }
                } catch {}
                inspect(JSON.stringify({hints,surfaceId:activeSurface.windowId}));"#
            } else {
                "inspect(JSON.stringify({surfaceId:activeSurface.windowId}));"
            };
            format!(
                r#"{{ {SURFACES} {pick_surface}
                let shot;
                try {{
                  shot = await activeSurface.getScreenshot();
                }} catch {{
                  if (activeSurface.windowId !== surface.windowId) {{
                    activeSurface = surface;
                    shot = await surface.getScreenshot();
                  }} else {{
                    await new Promise(r => setTimeout(r, 150));
                    shot = await surface.getScreenshot();
                  }}
                }}
                observedView = viewKey(wins.find(w => w.windowId === activeSurface.windowId) || mainWin);
                inspect(shot);
                {hints_js} }}"#
            )
        };
        let out = match retry_read(|| self.call(&code, false, state, epoch)) {
            Ok(v) => Ok(v),
            Err(e)
                if view_error(&e)
                    && is_global
                    && !visible()?.iter().any(|w| {
                        self.current_target
                            .as_ref()
                            .is_some_and(|t| t.id == w.id && t.pid == w.pid)
                    }) =>
            {
                self.current_target = None;
                let list: Vec<String> = visible()?
                    .into_iter()
                    .map(|w| format!("- {} ({}, {}x{})", w.name, w.bundle, w.width, w.height))
                    .collect();
                Ok(json!({
                    "mimeType": "text/plain",
                    "data": format!("Previous window closed or changed. Call switch to pick another window.\nOpen windows:\n{}", list.join("\n"))
                }))
            }
            Err(e) => Err(e),
        };
        if let Ok(ref v) = out {
            self.surface_id = v["surfaceId"]
                .as_str()
                .and_then(|id| id.parse().ok())
                .or_else(|| self.current_target.as_ref().map(|t| t.id))
                .unwrap_or_default();
            span.finish(json!({
                "mimeType": v["mimeType"],
                "bytes": v["data"].as_str().map_or(0, str::len),
                "hasHints": v["hints"].as_str().is_some_and(|s| !s.is_empty())
            }));
        } else {
            span.finish(json!({"ok": false}));
        }
        out
    }
}

#[tauri::command]
pub async fn desktop(
    window: WebviewWindow,
    op: String,
    project: String,
    target: Option<Target>,
    action: Option<Action>,
    include_image: Option<bool>,
    highlight: Option<bool>,
    ticket: Option<u64>,
    run_id: Option<String>,
    action_id: Option<String>,
    action_ordinal: Option<u64>,
    task_revision: Option<i64>,
    verify_only: Option<bool>,
) -> Res<Value> {
    main_only(&window)?;
    let app = window.app_handle().clone();
    let state = app.state::<Store>();
    let epoch = state.stop.load(Ordering::SeqCst);
    if op == "connect_global" {
        let ok = rfd::AsyncMessageDialog::new()
            .set_title("TeachDesk · 全局自动模式授权")
            .set_description(
                "允许 DSH 在全局自动模式下按需访问并切换常规桌面应用？\n\n已自动排除终端、系统设置、钥匙串、密码等敏感应用，随时可按全局快捷键停止。",
            )
            .set_buttons(rfd::MessageButtons::OkCancel)
            .show()
            .await;
        if ok != rfd::MessageDialogResult::Ok {
            return Err("已拒绝，未开启全局模式".into());
        }
    } else if op != "check" && op != "disconnect" {
        if op == "connect" {
            let t = target.as_ref().ok_or("请先选择目标窗口")?;
            verify(t, &project, &state)?;
        }
        let text = match op.as_str() {
            "connect" => Some(
                "允许 DSH 访问此应用，并读取选中的窗口？可在应用内确认操作或随时按全局快捷键停止。",
            ),
            "execute" => {
                action.as_ref().ok_or("缺少动作")?.encode()?;
                None
            }
            "observe" | "buttons" | "check_ready" => None,
            _ => return Err("未知请求".into()),
        };
        if let Some(summary) = text {
            let t = target.as_ref().unwrap();
            let ok = rfd::AsyncMessageDialog::new()
                .set_title("TeachDesk · 单次授权")
                .set_description(format!(
                    "{} · 窗口 #{}\n{}\n\n{}",
                    t.name,
                    t.id,
                    platform::consent_label(t)?,
                    summary
                ))
                .set_buttons(rfd::MessageButtons::OkCancel)
                .show()
                .await;
            if ok != rfd::MessageDialogResult::Ok {
                return Err("已拒绝，未执行".into());
            }
        }
    }
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Store>();
        active(&state, epoch)?;
        let mut connection = state.connection.lock().unwrap();
        active(&state, epoch)?;
        if op == "disconnect" {
            clear_highlight(app.clone());
            connection.take();
            state.observation.lock().unwrap().take();
            return Ok(Value::Null);
        }
        if op == "connect" || op == "connect_global" || op == "check" {
            connection.take();
            state.observation.lock().unwrap().take();
            let mut session = Session::open(&state, epoch)?;
            if op == "check" {
                return session.check(&state, epoch);
            }
            if op == "connect_global" {
                session.bind_global(&project, &state, epoch)?;
                if let Some(t)=target.as_ref(){
                    if !platform::current(t)? || !visible()?.contains(t){return Err(TARGET_LOST.into());}
                    session.bind_visible(t.clone(),&state,epoch,false)?;
                }
            } else {
                session.bind(&project, target.as_ref().unwrap(), &state, epoch)?;
            }
            active(&state, epoch)?;
            session.app = Some(app.clone());
            *connection = Some(session);
            return Ok(json!(true));
        }
        let session = connection.as_mut().ok_or("请先连接目标窗口")?;
        active(&state, session.epoch)?;
        live::guard(ticket)?;
        let resuming = live::needs_observation(ticket);
        if resuming && op != "observe" { return Err("接管后需要重新观察窗口".into()); }
        let had_target = session.current_target.is_some();
        session.ticket = ticket;
        if op == "buttons" {
            session.current_target.as_ref().ok_or("未连接目标窗口")?;
            if target.is_none() { session.check_owner()?; }
            let rows = session.buttons(target.as_ref(), &project, &state, epoch)?;
            return Ok(json!(rows));
        }
        if op == "check_ready" {
            return session.check_ready(target.as_ref(), &project, &state, epoch);
        }
        let switching = matches!(action, Some(Action::Switch{..}));
        let prepared_action = if op == "execute" {
            if ticket.is_some()!=run_id.is_some(){return Err("任务授权与断点不匹配".into())}
            if let Some(ref rid) = run_id {
                live::guard_task(&project,rid)?;
                session.verify_scope(target.as_ref(),&project,&state,epoch)?;
                let aid = action_id.as_deref().ok_or("缺少动作标识")?;
                let act_ref = action.as_ref().ok_or("缺少动作")?;
                let db = state.db.lock().unwrap();
                task::verify_current_project(&db,&project)?;
                let record=task::load_record(&db,&project,task::now_ms())?.ok_or("找不到任务断点")?;
                if record["revision"].as_i64()!=task_revision || (record["body"]["scope"]=="global")!=session.global.is_some()
                    || (session.global.is_none() && target.as_ref().is_none_or(|t|record["body"]["target"]["bundle"]!=t.bundle)){
                    return Err("任务版本或范围已变化".into());
                }
                let prep = task::begin_action(
                    &db,
                    &project,
                    rid,
                    aid,
                    action_ordinal.unwrap_or(0),
                    act_ref.kind_name(),
                    &act_ref.safe_summary(),
                    verify_only.unwrap_or(false),
                    task::now_ms(),
                )?;
                drop(db);
                Some(prep)
            } else {
                None
            }
        } else {
            None
        };
        if op == "execute" || op == "observe" {
            let old = state.observation.lock().unwrap().take();
            if op == "execute" { live::remember(ticket,old,switching); }
        }
        if switching {
            clear_highlight(app.clone());
        } else if op == "observe" && highlight == Some(true) {
            session.cue(None);
        }
        active(&state,epoch)?;
        live::guard(ticket)?;
        let mut result = session.apply(
            target.as_ref(),
            &project,
            if op == "execute" { action } else { None },
            &state,
            epoch,
        );
        if let Some(ref prep) = prepared_action {
            let outcome = match &result {
                Ok(v) if v["surfaceChanged"] == true && v["dispatched"] == false => {
                    task::ActionOutcome::NotDispatched
                }
                Ok(v) if v["dispatched"] == true => task::ActionOutcome::Dispatched,
                _ => task::ActionOutcome::Unknown,
            };
            let db = state.db.lock().unwrap();
            {
                let (rev,count)=task::finish_with_target(&db,prep,outcome,task::now_ms(),session.current_target.as_ref())?;
                if let Ok(ref mut v) = result {
                    if let Some(obj) = v.as_object_mut() {
                        obj.insert("_taskRevision".into(), json!(rev));
                        obj.insert("_actionCount".into(), json!(count));
                    }
                }
            }
        }
        active(&state,epoch)?;
        let unbound = session.current_target.is_none();
        let observed_surface = session.surface_id;
        if resuming && result.is_ok() && had_target {
            session.takeover_target()?.ok_or("接管的窗口已关闭，已停止执行")?;
        }
        if result.is_ok() && (switching || (op == "observe" && highlight == Some(true))) {
            if session.current_target.is_some() { session.cue(None); }
            else { clear_highlight(app.clone()); }
        }
        if let Err(ref msg) = result {
            if msg == "LIVE_INTERRUPTED" { return result; }
            clear_highlight(app.clone());
            if switching || msg.contains("超时") || msg.contains("连接中断") || msg.contains("MCP 请求失败") {
                connection.take();
                state.observation.lock().unwrap().take();
                if switching { return Err(format!("{msg}，请重新连接")); }
            }
        }
        if op == "observe" {
            if let Ok(ref mut raw) = result {
                let mime = raw["mimeType"].as_str().unwrap_or("").to_owned();
                let Value::String(data) = raw["data"].take() else { return Err("观察数据无效".into()); };
                let hints = raw["hints"].as_str().map(ToOwned::to_owned);
                let hint_count = hints
                    .as_ref()
                    .map_or(0, |h| h.lines().count().saturating_sub(1));
                let bytes = data.len();
                let obs_id = uuid::Uuid::new_v4().to_string();
                let mut out = json!({"observationId":obs_id,"mimeType":mime,"bytes":bytes,"hintCount":hint_count});
                // Equality hint for the active run only. Never persist frames or send the stamp to the model.
                if ticket.is_some() {
                    use std::hash::{DefaultHasher, Hash, Hasher};
                    let mut stamp=DefaultHasher::new();
                    (observed_surface, &data, &hints).hash(&mut stamp);
                    out["viewStamp"]=json!(stamp.finish().to_string());
                }
                if unbound {out["unbound"]=json!(true);}
                if include_image == Some(true) || mime == "text/plain" {
                    out["data"] = json!(data);
                    if let Some(h) = &hints { out["hints"] = json!(h); }
                }
                let mut cache = state.observation.lock().unwrap();
                active(&state, epoch)?;
                *cache = Some(CachedObservation { review_ticket:None,id:obs_id, project, epoch, mime_type:mime, data, hints });
                return Ok(out);
            }
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn identity_precedes_labels_and_ambiguous_windows_stop() {
        let t = Target {
            pid: 10,
            id: 1,
            name: "Test Editor".into(),
            bundle: "org.example.editor".into(),
            width: 100,
            height: 100,
            icon: None,
        };
        let other = Target { id: 2, ..t.clone() };
        let wins = [t.clone(), other];
        assert!(select_window(&wins, "Editor", None).is_err());
        assert_eq!(
            select_window(&wins, "org.example.editor", Some(&t)).unwrap(),
            Some(t)
        );
        assert!(select_window(&wins, "org.example", None).unwrap().is_none());
    }
    #[test]
    fn transient_reads_are_bounded_and_never_retry_denials() {
        let mut attempts = 0;
        let result = retry_read(|| {
            attempts += 1;
            match attempts {
                1 => Err(ROOT_MISSING.into()),
                2 => Err(VIEW_EXPIRED.into()),
                _ => Ok(42),
            }
        });
        assert_eq!(result, Ok(42));
        for (message, expected) in [
            (TARGET_LOST, 3),
            ("当前项目未授权此应用", 1),
            ("已停止", 1),
            ("LIVE_INTERRUPTED", 1),
        ] {
            let mut n = 0;
            let _: Res<()> = retry_read(|| {
                n += 1;
                Err(message.into())
            });
            assert_eq!(n, expected);
        }
    }

    #[test]
    fn limited_actions() {
        for bad in [
            r#"{"kind":"shell","code":"bad"}"#,
            r#"{"kind":"click","x":0,"y":0,"app":"other"}"#,
        ] {
            assert!(serde_json::from_str::<Action>(bad).is_err());
        }
        for bad in [
            Action::Key {
                key: "delete".into(),
            },
            Action::Click { x: 1000, y: 0 },
            Action::Scroll {
                x: 0,
                y: 0,
                delta: 0,
            },
            Action::Type {
                text: "line\nbreak".into(),
            },
        ] {
            assert!(bad.encode().is_err());
        }
        let input = "\"); unexpected(); //";
        let code = Action::Type { text: input.into() }.encode().unwrap().0;
        let scope = if cfg!(windows) {
            "activeSurface"
        } else {
            "targetApp"
        };
        assert_eq!(code, format!("{scope}.typeText({})", json!(input)));
        assert_eq!(
            Action::Key { key: "tab".into() }.encode().unwrap().0,
            format!(r#"{scope}.pressKey("tab")"#)
        );
        assert_eq!(
            Action::Button { name: "OK".into() }.encode().is_ok(),
            cfg!(target_os = "macos")
        );
    }
}

// A small local operation that also works before the DSH helper has screen access.
#[tauri::command]
pub async fn activate(window: WebviewWindow, project: String, target: Target) -> Res<()> {
    main_only(&window)?;
    let app = window.app_handle().clone();
    let state = app.state::<Store>();
    let epoch = state.stop.load(Ordering::SeqCst);
    verify(&target, &project, &state)?;
    let confirm = rfd::AsyncMessageDialog::new()
        .set_title("TeachDesk · 单次授权")
        .set_description(format!(
            "切换到正在运行的 {}？\n{}",
            target.name,
            platform::consent_label(&target)?
        ))
        .set_buttons(rfd::MessageButtons::OkCancel)
        .show()
        .await;
    if confirm != rfd::MessageDialogResult::Ok {
        return Err("已取消切换".into());
    }
    active(&state, epoch)?;
    verify(&target, &project, &state)?;
    let selected = target.clone();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        if active(&handle.state::<Store>(), epoch).is_ok() {
            platform::activate(&selected);
        }
    })
    .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        for _ in 0..20 {
            active(&app.state::<Store>(), epoch)?;
            if platform::foreground(&target) {
                return Ok(());
            }
            thread::sleep(Duration::from_millis(75));
        }
        Err("目标应用未切到前台".into())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[test]
#[ignore = "requires the installed DSH runtime and a desktop session"]
fn dsh_permissions() {
    let state = Store {
        db: Mutex::new(Connection::open_in_memory().unwrap()),
        stop: AtomicU64::new(0),
        shortcuts: false,
        key: Mutex::new(String::new()),
        connection: Mutex::new(None),
        observation: Mutex::new(None),
        saved_bounds: Mutex::new(None),
        hud_pos: Mutex::new(None),
    };
    let mut session = Session::open(&state, 0).unwrap();
    let permissions = session.check(&state, 0).unwrap();
    println!("DSH permissions: {permissions}");
    assert!(
        permissions["accessibility"].is_boolean() && permissions["screenRecording"].is_boolean()
    );
    println!("Eligible window count: {}", visible().unwrap().len());
}

#[test]
#[ignore = "only for the disposable, offline browser launched by tests/native.mjs"]
fn disposable_window() {
    let pid = std::env::var("TEACHDESK_TEST_PID")
        .unwrap()
        .parse::<i32>()
        .unwrap();
    let targets: Vec<_> = visible()
        .unwrap()
        .into_iter()
        .filter(|t| {
            t.pid == pid
                && if cfg!(windows) {
                    t.name.eq_ignore_ascii_case("chrome")
                } else {
                    t.bundle == "com.google.Chrome"
                }
        })
        .collect();
    assert_eq!(targets.len(), 1);
    let target = &targets[0];
    let state = test_store(target);
    assert!(verify(target, "different", &state).is_err());
    let mut session = Session::open(&state, 0).unwrap();
    session.bind("test", target, &state, 0).unwrap();
    let observe = |s: &mut Session| s.apply(Some(target), "test", None, &state, 0).unwrap();
    let initial = observe(&mut session);
    assert!(!initial["data"].as_str().unwrap().is_empty());
    assert_eq!(initial["surfaceId"], target.id.to_string());
    let ready = session
        .check_ready(Some(target), "test", &state, 0)
        .unwrap();
    assert_eq!(
        ready,
        json!({"ready":true,"foreground":true,"surfaceChanged":false})
    );
    println!("Read window via {}", initial["mimeType"]);
    #[cfg(target_os = "macos")]
    let locate = |s: &mut Session| {
        let buttons = s.buttons(Some(target), "test", &state, 0).unwrap();
        let button = buttons
            .iter()
            .find(|b| b.name == "TeachDesk Confirm")
            .unwrap();
        json!(button)["rect"][0].as_f64().unwrap()
    };
    #[cfg(target_os = "macos")]
    let before = locate(&mut session);
    let steps = [
        Action::Click { x: 500, y: 550 },
        Action::Type {
            text: "TeachDesk".to_owned(),
        },
        Action::Key {
            key: "tab".to_owned(),
        },
        Action::Scroll {
            x: 500,
            y: 550,
            delta: -3,
        },
    ];
    for step in steps {
        let result = session
            .apply(Some(target), "test", Some(step), &state, 0)
            .unwrap();
        assert_eq!(result["dispatched"], true);
        // The test page changes its title asynchronously for each input event.
        thread::sleep(Duration::from_millis(300));
        observe(&mut session);
    }
    #[cfg(target_os = "macos")]
    {
        let moved = locate(&mut session);
        assert!((moved - before).abs() > 200.);
        let press = |s: &mut Session| {
            s.apply(
                Some(target),
                "test",
                Some(Action::Button {
                    name: "TeachDesk Confirm".into(),
                }),
                &state,
                0,
            )
        };
        assert_eq!(press(&mut session).unwrap()["dispatched"], true);
        thread::sleep(Duration::from_millis(200));
        // The click both navigates and removes the named control. Check each guard.
        let stale = press(&mut session).unwrap();
        assert_eq!(stale["surfaceChanged"], true);
        assert_eq!(stale["dispatched"], false);
        observe(&mut session);
        assert!(press(&mut session).unwrap_err().contains("唯一"));
        println!("Verified named button moved from {before} to {moved}, missing button rejected");
    }
    let after = observe(&mut session);
    assert_ne!(initial["data"], after["data"]);
    state.stop.fetch_add(1, Ordering::SeqCst);
    assert!(session
        .apply(
            Some(target),
            "test",
            Some(Action::Key {
                key: "tab".to_string()
            }),
            &state,
            0
        )
        .is_err());
}

#[cfg(test)]
fn test_store(target: &Target) -> Store {
    let state = Store {
        db: Mutex::new(Connection::open_in_memory().unwrap()),
        stop: AtomicU64::new(0),
        shortcuts: false,
        key: Mutex::new(String::new()),
        connection: Mutex::new(None),
        observation: Mutex::new(None),
        saved_bounds: Mutex::new(None),
        hud_pos: Mutex::new(None),
    };
    let ws = json!({"current":"test","projects":[{"id":"test","allowed":target.bundle}]});
    let sql = state.db.lock().unwrap();
    sql.execute(
        "CREATE TABLE workspace(id INTEGER PRIMARY KEY, doc TEXT NOT NULL)",
        [],
    )
    .unwrap();
    sql.execute("INSERT INTO workspace VALUES(2,?1)", [ws.to_string()])
        .unwrap();
    drop(sql);
    state
}

#[test]
#[ignore = "only for the disposable browser in tests/transitions.mjs"]
fn disposable_transition() {
    let pid = std::env::var("TEACHDESK_TEST_PID")
        .unwrap()
        .parse::<i32>()
        .unwrap();
    let dir = std::path::PathBuf::from(std::env::var("TEACHDESK_SYNC").unwrap());
    let targets: Vec<_> = visible()
        .unwrap()
        .into_iter()
        .filter(|t| {
            t.pid == pid
                && (matches!(
                    t.bundle.as_str(),
                    "com.microsoft.edgemac" | "com.google.Chrome"
                ) || (cfg!(windows) && matches!(t.name.as_str(), "msedge" | "chrome")))
        })
        .collect();
    assert_eq!(targets.len(), 1);
    let t = &targets[0];
    let state = test_store(t);
    for mode in 0..2 {
        let sync = |stage: &str| {
            let name = format!("sync {mode}-{stage}");
            println!("{name}");
            let deadline = Instant::now() + Duration::from_secs(10);
            while !dir.join(&name).exists() {
                assert!(Instant::now() < deadline);
                thread::sleep(Duration::from_millis(30));
            }
            thread::sleep(Duration::from_millis(250));
        };
        let mut session = Session::open(&state, 0).unwrap();
        let target = if mode == 0 {
            session.bind("test", t, &state, 0).unwrap();
            Some(t)
        } else {
            session.bind_global("test", &state, 0).unwrap();
            session.bind_visible(t.clone(), &state, 0, false).unwrap();
            None
        };
        let observe = |s: &mut Session| s.apply(target, "test", None, &state, 0).unwrap();
        let click = |s: &mut Session| {
            s.apply(
                target,
                "test",
                Some(Action::Click { x: 500, y: 600 }),
                &state,
                0,
            )
        };
        assert_eq!(observe(&mut session)["surfaceId"], t.id.to_string());
        let assert_stale = |s: &mut Session| {
            let blocked = click(s).unwrap();
            assert_eq!(blocked["dispatched"], false);
            assert_eq!(blocked["surfaceChanged"], true);
        };
        sync("open");
        assert_stale(&mut session);
        let shot = observe(&mut session);
        assert_ne!(shot["surfaceId"], t.id.to_string(), "popup not detected");
        sync("close");
        assert_stale(&mut session);
        observe(&mut session);
        sync("navigate");
        assert_eq!(
            session.check_ready(target, "test", &state, 0).unwrap()["surfaceChanged"],
            true
        );
        assert_stale(&mut session);
        for _ in 0..3 {
            assert_eq!(observe(&mut session)["surfaceId"], t.id.to_string());
            assert_eq!(click(&mut session).unwrap()["dispatched"], true);
        }
        sync("done");
    }
}

#[cfg(all(test, target_os = "macos"))]
#[path = "desktop_professional.rs"]
mod professional;
