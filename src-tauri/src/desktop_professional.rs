use super::*;

// Only the disposable, uniquely titled windows created by tests/engineering.mjs.
#[test]
#[ignore = "requires an isolated Edge or VS Code session"]
fn disposable_professional() {
    let pid = std::env::var("TEACHDESK_TEST_PID")
        .unwrap()
        .parse::<i32>()
        .unwrap();
    let marker = std::env::var("TEACHDESK_MARKER").unwrap();
    assert!(marker.starts_with("TeachDesk-") && marker.len() > 32);
    let editor = marker.ends_with(".csv");
    let bundle = if editor {
        "com.microsoft.VSCode"
    } else {
        "com.microsoft.edgemac"
    };
    let deadline = Instant::now() + Duration::from_secs(15);
    let t = loop {
        let mut windows: Vec<_> = visible()
            .unwrap()
            .into_iter()
            .filter(|t| t.pid == pid && t.bundle == bundle)
            .collect();
        if windows.len() == 1 {
            break windows.pop().unwrap();
        }
        assert!(Instant::now() < deadline, "Missing isolated window");
        thread::sleep(Duration::from_millis(200));
    };
    let state = test_store(&t);
    let mut session = Session::open(&state, 0).unwrap();
    let target = if editor {
        session.bind("test", &t, &state, 0).unwrap();
        Some(&t)
    } else {
        session.bind_global("test", &state, 0).unwrap();
        session.switch_window(t.clone(), &state, 0).unwrap();
        None
    };
    let check = format!(
        r#"{{const w=(await targetApp.getWindows()).find(w=>w.windowId===surface.windowId);inspect(JSON.stringify(!!w && (w.title||'').includes({})));}}"#,
        json!(marker)
    );
    while session.call(&check, false, &state, 0).unwrap() != true {
        assert!(Instant::now() < deadline, "Unexpected window title");
        thread::sleep(Duration::from_millis(200));
    }
    // macOS can report the new window before completing its frontmost transition.
    // Only wait during startup. Later loss of focus must abort immediately.
    let focus_deadline = Instant::now() + Duration::from_secs(3);
    while !platform::focused(&t, t.id) {
        assert!(
            Instant::now() < focus_deadline,
            "Isolated test window not in foreground"
        );
        thread::sleep(Duration::from_millis(50));
    }
    session.apply(target, "test", None, &state, 0).unwrap();
    let button = |name: &str| Action::Button { name: name.into() };
    let mut steps = Vec::new();
    if editor {
        steps.push(Action::Type {
            text: "case,force_N".into(),
        });
        for i in 1..=12 {
            steps.push(Action::Key {
                key: "return".into(),
            });
            steps.push(Action::Type {
                text: format!("LC-{i:02},{}", i * 100),
            });
        }
    } else {
        steps.extend([button("铝合金"), button("细网格")]);
        for i in 1..=8 {
            steps.extend([
                button("新增工况"),
                Action::Type {
                    text: (i * 100).to_string(),
                },
                button("应用载荷"),
            ]);
        }
        steps.extend([button("运行分析"), button("开始求解"), button("查看报告")]);
    }
    for (index, step) in steps.into_iter().enumerate() {
        assert_eq!(session.call(&check, false, &state, 0).unwrap(), true);
        let ready = session.check_ready(target, "test", &state, 0).unwrap();
        assert_eq!(ready["foreground"], true);
        assert_eq!(ready["surfaceChanged"], false);
        if !editor && matches!(step, Action::Type { .. }) {
            assert!(session
                .buttons(target, "test", &state, 0)
                .unwrap()
                .iter()
                .any(|b| b.name == "应用载荷"));
        }
        println!("step {} {step:?}", index + 1);
        let result = session
            .apply(target, "test", Some(step), &state, 0)
            .unwrap();
        assert_eq!(result["dispatched"], true);
        thread::sleep(Duration::from_millis(100));
        if editor && index == 0 {
            let path =
                std::path::PathBuf::from(std::env::var("TEACHDESK_SYNC").unwrap()).join(&marker);
            thread::sleep(Duration::from_millis(1200));
            assert_eq!(
                std::fs::read_to_string(path).unwrap().trim(),
                "case,force_N"
            );
        }
    }
    if !editor {
        let controls = session.buttons(target, "test", &state, 0).unwrap();
        assert_eq!(controls.iter().filter(|b| b.name == "关闭报告").count(), 1);
    }
}
