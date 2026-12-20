// One desktop connection. A held key invalidates the current planner immediately;
// the recorder starts only after the last in-flight DSH request leaves the session.
use super::*;
use std::sync::LazyLock;

pub static GENERATION: AtomicU64 = AtomicU64::new(0);
static LIVE: LazyLock<Mutex<Gate>> = LazyLock::new(Mutex::default);

#[derive(Default)]
struct Gate {
    task: Option<(String, String)>,
    ticket: Option<u64>,
    key: Option<Shortcut>,
    held: bool,
    editing: bool,
    keyboard: bool,
    ready: bool,
    recording: bool,
    previous: Option<CachedObservation>,
    resumed: bool,
}

impl Gate {
    fn accepts(&self, ticket: Option<u64>) -> bool {
        !self.held && !self.editing && self.ticket == ticket
    }
    fn pause_input(&mut self, id: u64) -> Res<bool> {
        if self.ticket != Some(id) || self.held {
            return Err("当前无法补充指令".into());
        }
        Ok(!std::mem::replace(&mut self.editing, true))
    }
    fn resume_input(&mut self, id: u64, next: u64) -> Res<()> {
        if self.ticket != Some(id) || self.held || !self.editing {
            return Err("当前没有待恢复的指令".into());
        }
        self.editing = false;
        self.resumed = true;
        self.ticket = Some(next);
        Ok(())
    }
    fn interrupt(&mut self, ticket: u64, keyboard: bool) -> bool {
        if !self.accepts(Some(ticket)) {
            return false;
        }
        self.held = true;
        self.keyboard = keyboard;
        self.ready = false;
        true
    }
}

pub fn guard(ticket: Option<u64>) -> Res<u64> {
    let gate = LIVE.lock().unwrap();
    if !gate.accepts(ticket) {
        return Err("LIVE_INTERRUPTED".into());
    }
    Ok(GENERATION.load(Ordering::SeqCst))
}

pub fn guard_task(project: &str, run_id: &str) -> Res<()> {
    let gate = LIVE.lock().unwrap();
    if gate
        .task
        .as_ref()
        .is_some_and(|(p, r)| p == project && r == run_id)
    {
        Ok(())
    } else {
        Err("任务授权已过期".into())
    }
}

pub fn remember(ticket: Option<u64>, frame: Option<CachedObservation>, switching: bool) {
    let mut gate = LIVE.lock().unwrap();
    if ticket.is_some() && gate.ticket == ticket {
        if switching {
            gate.previous = None;
        } else if frame.is_some() {
            gate.previous = frame;
        }
    }
}

pub fn needs_observation(ticket: Option<u64>) -> bool {
    let gate = LIVE.lock().unwrap();
    gate.accepts(ticket) && gate.resumed
}

pub fn previous(ticket: Option<u64>, project: &str, epoch: u64) -> Option<CachedObservation> {
    let mut gate = LIVE.lock().unwrap();
    if !gate.accepts(ticket) || !gate.resumed {
        return None;
    }
    gate.resumed = false;
    gate.previous
        .take()
        .filter(|o| o.project == project && o.epoch == epoch)
}

fn signal(app: &tauri::AppHandle, pressed: bool, keyboard: bool, expected: Option<u64>) {
    let mut gate = LIVE.lock().unwrap();
    let Some(ticket) = gate.ticket else { return };
    if expected.is_some_and(|id| id != ticket) {
        return;
    }
    if pressed {
        if !gate.interrupt(ticket, keyboard) {
            return;
        }
        GENERATION.fetch_add(1, Ordering::SeqCst);
    } else if !gate.held || !gate.keyboard {
        return;
    }
    drop(gate);
    let _ = app.emit_to(
        "main",
        "live-teach",
        json!({"ticket":ticket,"pressed":pressed,"keyboard":keyboard}),
    );
}

pub fn reset(app: &tauri::AppHandle, ticket: Option<u64>) -> Option<(String, String)> {
    let mut gate = LIVE.lock().unwrap();
    if ticket.is_some() && gate.ticket != ticket {
        return None;
    }
    GENERATION.fetch_add(1, Ordering::SeqCst);
    let old = std::mem::take(&mut *gate);
    drop(gate);
    if old.recording {
        desktop::stop_recording();
    }
    if let Some(key) = old.key {
        let _ = app.global_shortcut().unregister(key);
    }
    old.task
}

#[tauri::command]
pub fn live_control(
    window: WebviewWindow,
    op: String,
    ticket: Option<u64>,
    key: Option<String>,
    project: Option<String>,
    run_id: Option<String>,
) -> Res<Value> {
    main_only(&window)?;
    let app = window.app_handle();
    let state = app.state::<Store>();
    if op == "arm" {
        let task = project.zip(run_id).ok_or("未指定任务")?;
        if LIVE.lock().unwrap().ticket.is_some() {
            return Err("已有任务正在执行".into());
        }
        state.observation.lock().unwrap().take();
        let shortcut = Shortcut::new(
            None,
            match key.as_deref() {
                Some("F7") => Code::F7,
                Some("F9") => Code::F9,
                _ => Code::F8,
            },
        );
        let registered = app
            .global_shortcut()
            .on_shortcut(shortcut, |app, _, e| {
                signal(app, e.state() == ShortcutState::Pressed, true, None)
            })
            .is_ok();
        let id = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
        *LIVE.lock().unwrap() = Gate {
            ticket: Some(id),
            task: Some(task),
            key: registered.then_some(shortcut),
            ..Gate::default()
        };
        return Ok(json!({"ticket":id,"registered":registered}));
    }
    let id = ticket.ok_or("任务已结束")?;
    if op == "disarm" {
        let _ = reset(app, Some(id));
        return Ok(Value::Null);
    }
    if op == "press" {
        signal(app, true, false, Some(id));
        return Ok(Value::Null);
    }
    if op == "pause_for_input" {
        let mut gate = LIVE.lock().unwrap();
        let first = gate.pause_input(id)?;
        if first {
            GENERATION.fetch_add(1, Ordering::SeqCst);
        }
        drop(gate);
        if first {
            desktop::clear_highlight(app.clone());
        }
        // New sends are barred. Let an already submitted input finish before focusing the HUD.
        return Ok(json!({"pending":state.connection.try_lock().is_err()}));
    }
    if op == "resume_from_input" {
        let session = state
            .connection
            .try_lock()
            .map_err(|_| "桌面操作尚未结束")?;
        session
            .as_ref()
            .ok_or("请重新连接目标窗口")?
            .check_owner()?;
        let mut gate = LIVE.lock().unwrap();
        let next = GENERATION.load(Ordering::SeqCst) + 1;
        gate.resume_input(id, next)?;
        GENERATION.store(next, Ordering::SeqCst);
        return Ok(json!({"ticket": next}));
    }
    // Never block the UI thread behind a long DSH operation.
    let Ok(session) = state.connection.try_lock() else {
        if op == "ready" {
            return Ok(json!({"pending":true}));
        }
        return Err("窗口状态已变化，已停止执行".into());
    };
    let session = session.as_ref().ok_or("请重新连接目标窗口")?;
    let mut gate = LIVE.lock().unwrap();
    if gate.ticket != Some(id) || !gate.held {
        return Err("接管已结束".into());
    }
    if op == "ready" && !gate.ready {
        let target = session.takeover_target()?;
        if let Some(t) = &target {
            if let Some(frame) = state.observation.lock().unwrap().take() {
                gate.previous = Some(frame);
            }
            gate.recording = desktop::start_correction(t);
            session.teaching(true);
        } else {
            gate.previous = None;
        }
        gate.ready = true;
        return Ok(json!({"target":target,"recording":gate.recording}));
    }
    if op == "finish" && gate.ready {
        let steps = if gate.recording {
            gate.recording = false;
            desktop::finish_correction()?
        } else {
            json!([])
        };
        // A newly opened dialog may be frontmost. Resolve its exact window
        // during the mandatory observation before accepting another plan.
        session.check_owner()?;
        session.teaching(false);
        gate.held = false;
        gate.ready = false;
        gate.resumed = true;
        let next = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
        gate.ticket = Some(next);
        return Ok(json!({"ticket":next,"steps":steps}));
    }
    Err("接管状态已变化".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_stale_batch_after_takeover() {
        let mut g = Gate {
            ticket: Some(8),
            ..Default::default()
        };
        assert!(!g.accepts(None));
        assert!(g.interrupt(8, true));
        assert!(!g.interrupt(8, true));
        assert!(!g.accepts(Some(8)));
        g.held = false;
        g.ticket = Some(10);
        assert!(!g.accepts(Some(8)));
        assert!(g.accepts(Some(10)));
    }

    #[test]
    fn pause_for_input_blocks_old_ticket_until_resumed_with_new_ticket() {
        let mut g = Gate {
            ticket: Some(12),
            ..Default::default()
        };
        assert!(g.accepts(Some(12)));
        assert!(g.resume_input(12, 13).is_err());
        assert_eq!(g.pause_input(12), Ok(true));
        assert_eq!(g.pause_input(12), Ok(false));
        assert!(!g.accepts(Some(12)));
        assert!(!g.interrupt(12, true));
        g.resume_input(12, 13).unwrap();
        assert!(g.resume_input(12, 14).is_err());
        assert!(g.interrupt(13, true));
        assert!(g.pause_input(13).is_err());
        assert!(g.resume_input(13, 14).is_err());
        g.held = false;
        assert!(!g.accepts(Some(12)));
        assert!(g.accepts(Some(13)));
        assert!(g.resumed);
    }
}
