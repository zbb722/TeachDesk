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
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Target {
    pid: i32,
    id: u32,
    bundle: String,
    name: String,
    width: u32,
    height: u32,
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
        return Err("目标窗口已关闭、隐藏或大小变化，请重新选择".into());
    }
    Ok(())
}
#[tauri::command]
pub fn windows(window: WebviewWindow) -> Res<Vec<Target>> {
    main_only(&window)?;
    visible()
}

pub fn stop_recording() {
    platform::stop()
}
#[tauri::command]
pub fn record(
    window: WebviewWindow,
    state: State<Store>,
    project: String,
    target: Target,
    op: String,
) -> Res<Value> {
    main_only(&window)?;
    if op == "stop" {
        stop_recording();
        return platform::events();
    }
    if op == "start" {
        verify(&target, &project, &state)?;
        if !platform::start(&target) {
            return Err("无法监听鼠标事件".into());
        }
    } else if op == "poll" {
        if let Err(reason) = verify(&target, &project, &state) {
            stop_recording();
            return Err(reason);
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
            Action::Click {x,y} if *x<=999 && *y<=999 => Ok((
                format!("surface.click([{x},{y}],{{relative:true}})"),
                format!("点击窗口位置 ({x}, {y}) / 1000"),
            )),
            Action::Scroll {x,y,delta} if *x<=999 && *y<=999 && (-10..=10).contains(delta) && *delta!=0 => Ok((
                format!("surface.scroll({{x:{x},y:{y},deltaLinesX:0,deltaLinesY:{delta},relative:true}})"),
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
}

pub struct Session {
    child: Child,
    rx: mpsc::Receiver<String>,
    id: u64,
    _dir: tempfile::TempDir,
    screen: bool,
    bound: Option<(String, Target)>,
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
        let dir = tempfile::tempdir().map_err(ioerr)?;
        let profile = dir.path().join("profiles/cua-mcp");
        fs::create_dir_all(&profile).map_err(ioerr)?;
        let config = format!(
            "- id: {}
  config:
    agentPreset: ptc
    blockSystemInput: true
    connectTimeoutMs: 20000
    screenshotTarget: {{longEdge: 1440, maxBytes: 2097152}}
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
            child,
            rx,
            id: 0,
            _dir: dir,
            screen: false,
            bound: None,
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
        self.id += 1;
        self.send(json!({"jsonrpc":"2.0","method":method,"id":self.id,"params":params}))?;
        let deadline = Instant::now() + Duration::from_secs(42);
        loop {
            active(state, epoch)?;
            if Instant::now() > deadline {
                return Err("DSH 桌面请求超时，已断开".into());
            }
            let line = match self.rx.recv_timeout(Duration::from_millis(75)) {
                Ok(l) => l,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(_) => return Err("DSH 连接中断，请检查运行环境".into()),
            };
            let Ok(f) = serde_json::from_str::<Value>(&line) else {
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
                let result = if allow {
                    json!({"action":"accept","content":{"decision":"Allow for this session"}})
                } else {
                    json!({"action":"decline"})
                };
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
                return Err(format!(
                    "DSH 操作失败（{code}）。请检查权限和目标窗口，重新连接后再试。"
                ));
            }
            return Ok(f["result"].clone());
        }
    }
    fn call(&mut self, code: &str, consent: bool, state: &Store, epoch: u64) -> Res<Value> {
        let result=self.request("tools/call",json!({"name":"cua_run_code","arguments":{"description":"TeachDesk scoped window operation","code":code,"timeoutMs":35000}}),consent,state,epoch)?;
        let blocks = result["content"].as_array().ok_or("DSH 未返回结果")?;
        for b in blocks {
            if b["type"] == "image"
                && b["data"].is_string()
                && matches!(
                    b["mimeType"].as_str(),
                    Some("image/jpeg" | "image/png" | "image/webp")
                )
            {
                return Ok(json!({"data":b["data"],"mimeType":b["mimeType"]}));
            }
            if let Some(v) = b["text"]
                .as_str()
                .and_then(|s| serde_json::from_str(s).ok())
            {
                return Ok(v);
            }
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
               inspect(JSON.stringify(surface.windowId === candidates[0].windowId))"#,
            json!(platform::selector(t)?),
            t.id
        );
        if self.call(&init, true, state, epoch)? != true {
            return Err("DSH 未找到此窗口".into());
        }
        verify(t, project, state)?;
        self.bound = Some((project.to_owned(), t.clone()));
        Ok(())
    }
    fn buttons(
        &mut self,
        t: &Target,
        project: &str,
        state: &Store,
        epoch: u64,
    ) -> Res<Vec<buttons::Button>> {
        if self.bound.as_ref() != Some(&(project.to_owned(), t.clone())) {
            return Err("请重新连接所选窗口".into());
        }
        verify(t, project, state)?;
        if cfg!(windows) {
            return Ok(vec![]);
        }
        let view=self.call(
            r#"{const w=(await targetApp.getWindows()).find(w => w.windowId === surface.windowId && w.isOnScreen);
                if (!w) throw Error("WINDOW_CHANGED");
                inspect(JSON.stringify({tree:await surface.getAccessibilityTree({details:true,maxElements:500}),frame:w.bounds}));}"#,
            false,state,epoch)?;
        Ok(buttons::parse(&view))
    }
    fn apply(
        &mut self,
        t: &Target,
        project: &str,
        op: Option<Action>,
        state: &Store,
        epoch: u64,
    ) -> Res<Value> {
        if self.bound.as_ref() != Some(&(project.to_owned(), t.clone())) {
            return Err("请重新连接所选窗口".into());
        }
        verify(t, project, state)?;
        if let Some(action) = op {
            let (mut expression, _) = action.encode()?;
            if let Action::Button { name } = &action {
                // Resolve again AFTER the native confirmation. No coordinate fallback.
                let found = self
                    .buttons(t, project, state, epoch)?
                    .into_iter()
                    .find(|b| b.name == *name)
                    .ok_or("没有找到唯一、可用的同名按钮，已停止并保留原界面")?;
                expression = format!("surface.invoke('{}')", found.id);
                verify(t, project, state)?;
            }
            let keyboard = matches!(action, Action::Key { .. } | Action::Type { .. });
            let code = format!(
                r#"{{const visible = (await targetApp.getWindows()).filter(w=>w.isOnScreen);
       if (!visible.some(w=>w.windowId===surface.windowId) || ({} && visible.length!==1)) throw Error("AMBIGUOUS_WINDOW");
       inspect(JSON.stringify(await {}));}}"#,
                keyboard && !cfg!(windows),
                expression
            );
            let report = self.call(&code, false, state, epoch)?;
            if report["dispatched"] != true {
                return Err("DSH 未派发此操作".into());
            }
            return Ok(report);
        }
        if !self.screen {
            return self.call(
                r#"{const w = (await targetApp.getWindows()).find(w => w.windowId === surface.windowId);
                const tree = await surface.getAccessibilityTree({details:true, maxElements:160});
                inspect(JSON.stringify({mimeType:"text/plain",
                  data:"Window bounds: "+JSON.stringify(w.bounds)+"\n"+tree.slice(0,16000)}));}"#,
                false, state, epoch,
            );
        }
        self.call(
            "inspect(await surface.getScreenshot())",
            false,
            state,
            epoch,
        )
    }
}

#[tauri::command]
pub async fn desktop(
    window: WebviewWindow,
    op: String,
    project: String,
    target: Option<Target>,
    action: Option<Action>,
) -> Res<Value> {
    main_only(&window)?;
    let app = window.app_handle().clone();
    let state = app.state::<Store>();
    let epoch = state.stop.load(Ordering::SeqCst);
    if op != "check" && op != "disconnect" {
        let t = target.as_ref().ok_or("请先选择目标窗口")?;
        verify(t, &project, &state)?;
        let text = match op.as_str() {
            "connect" => {
                Some("允许 DSH 访问此应用，并读取选中的窗口？每个动作仍会单独确认。".into())
            }
            "execute" => Some(action.as_ref().ok_or("缺少动作")?.encode()?.1),
            "observe" | "buttons" => None,
            _ => return Err("未知请求".into()),
        };
        if let Some(summary) = text {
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
            connection.take();
            return Ok(Value::Null);
        }
        if op == "connect" || op == "check" {
            connection.take();
            let mut session = Session::open(&state, epoch)?;
            if op == "check" {
                return session.check(&state, epoch);
            }
            session.bind(&project, target.as_ref().unwrap(), &state, epoch)?;
            *connection = Some(session);
            return Ok(json!(true));
        }
        let session = connection.as_mut().ok_or("请先连接目标窗口")?;
        if op == "buttons" {
            let rows = session.buttons(target.as_ref().unwrap(), &project, &state, epoch)?;
            return Ok(json!(rows));
        }
        let result = session.apply(
            target.as_ref().unwrap(),
            &project,
            if op == "execute" { action } else { None },
            &state,
            epoch,
        );
        if result.is_err() {
            connection.take();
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
            "surface"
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
    let state = Store {
        db: Mutex::new(Connection::open_in_memory().unwrap()),
        stop: AtomicU64::new(0),
        shortcuts: false,
        key: Mutex::new(String::new()),
        connection: Mutex::new(None),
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
    assert!(verify(target, "different", &state).is_err());
    let mut session = Session::open(&state, 0).unwrap();
    session.bind("test", target, &state, 0).unwrap();
    let observe = |s: &mut Session| s.apply(target, "test", None, &state, 0).unwrap();
    let initial = observe(&mut session);
    assert!(!initial["data"].as_str().unwrap().is_empty());
    println!("Read window via {}", initial["mimeType"]);
    #[cfg(target_os = "macos")]
    let locate = |s: &mut Session| {
        let buttons = s.buttons(target, "test", &state, 0).unwrap();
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
            .apply(target, "test", Some(step), &state, 0)
            .unwrap();
        assert_eq!(result["dispatched"], true);
        thread::sleep(Duration::from_millis(400));
    }
    #[cfg(target_os = "macos")]
    {
        let moved = locate(&mut session);
        assert!((moved - before).abs() > 200.);
        let press = |s: &mut Session| {
            s.apply(
                target,
                "test",
                Some(Action::Button {
                    name: "TeachDesk Confirm".into(),
                }),
                &state,
                0,
            )
        };
        assert_eq!(press(&mut session).unwrap()["dispatched"], true);
        thread::sleep(Duration::from_millis(350));
        assert!(press(&mut session).unwrap_err().contains("唯一"));
        println!("Verified named button moved from {before} to {moved}, missing button rejected");
    }
    let after = observe(&mut session);
    assert_ne!(initial["data"], after["data"]);
    state.stop.fetch_add(1, Ordering::SeqCst);
    assert!(session
        .apply(
            target,
            "test",
            Some(Action::Key {
                key: "tab".to_string()
            }),
            &state,
            0
        )
        .is_err());
}
