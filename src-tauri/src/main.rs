#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod buttons;
mod desktop;
mod live;
mod perf;
mod planner;
mod task;
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::Path,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
};
use tauri::{Emitter, Manager, State, WebviewWindow};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

type Res<T> = Result<T, String>;
struct SavedBounds {
    pos: tauri::PhysicalPosition<i32>,
    size: tauri::PhysicalSize<u32>,
    maximized: bool,
}
pub struct CachedObservation {
    pub review_ticket: Option<u64>,
    pub id: String,
    pub project: String,
    pub epoch: u64,
    pub mime_type: String,
    pub data: String,
    pub hints: Option<String>,
}
struct Store {
    db: Mutex<Connection>,
    stop: AtomicU64,
    shortcuts: bool,
    connection: Mutex<Option<desktop::Session>>,
    observation: Mutex<Option<CachedObservation>>,
    key: Mutex<String>,
    saved_bounds: Mutex<Option<SavedBounds>>,
    hud_pos: Mutex<Option<(i32, i32)>>,
}
fn main_only(window: &WebviewWindow) -> Res<()> {
    if window.label() != "main" {
        return Err("仅限主窗口".into());
    }
    Ok(())
}
#[tauri::command]
fn set_compact_mode(
    window: WebviewWindow,
    state: State<Store>,
    compact: bool,
    height: Option<f64>,
    focus: Option<bool>,
) -> Res<()> {
    main_only(&window)?;
    if window.is_fullscreen().unwrap_or(false) {
        return Ok(());
    }
    let mut saved = state.saved_bounds.lock().unwrap();
    if compact {
        let entering = saved.is_none();
        if entering {
            let maximized = window.is_maximized().unwrap_or(false);
            if maximized {
                let _ = window.unmaximize();
            }
            if let (Ok(pos), Ok(size)) = (window.outer_position(), window.inner_size()) {
                *saved = Some(SavedBounds {
                    pos,
                    size,
                    maximized,
                });
            }
        }
        let compact_w = 396.0_f64;
        let compact_h = height.unwrap_or(156.0).clamp(88.0, 320.0);
        let _ = window.set_min_size(Some(tauri::LogicalSize::new(340.0, 84.0)));
        let _ = window.set_size(tauri::LogicalSize::new(compact_w, compact_h));
        if let Ok(Some(mon)) = window.current_monitor() {
            let scale = mon.scale_factor();
            let area = mon.work_area();
            let margin = (20.0 * scale) as i32;
            let phys_w = (compact_w * scale) as i32;
            let phys_h = (compact_h * scale) as i32;
            let max_x = (area.position.x + area.size.width as i32 - phys_w).max(area.position.x);
            let max_y = (area.position.y + area.size.height as i32 - phys_h).max(area.position.y);
            let saved_hud = *state.hud_pos.lock().unwrap();
            let (tx, ty) = if let Some((hx, hy)) = saved_hud.filter(|_| entering) {
                (
                    hx.clamp(area.position.x, max_x),
                    hy.clamp(area.position.y, max_y),
                )
            } else if !entering {
                if let Ok(cur) = window.outer_position() {
                    (
                        cur.x.clamp(area.position.x, max_x),
                        cur.y.clamp(area.position.y, max_y),
                    )
                } else {
                    (max_x - margin, max_y - margin)
                }
            } else {
                (max_x - margin, max_y - margin)
            };
            let _ = window.set_position(tauri::PhysicalPosition::new(
                tx.clamp(area.position.x, max_x),
                ty.clamp(area.position.y, max_y),
            ));
        }
        let _ = window.set_always_on_top(true);
        if focus == Some(true) {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    } else {
        if saved.is_some() {
            if let Ok(pos) = window.outer_position() {
                *state.hud_pos.lock().unwrap() = Some((pos.x, pos.y));
            }
        }
        let _ = window.set_always_on_top(false);
        let _ = window.set_min_size(Some(tauri::LogicalSize::new(850.0, 600.0)));
        if let Some(b) = saved.take() {
            let _ = window.set_size(b.size);
            let _ = window.set_position(b.pos);
            if b.maximized {
                let _ = window.maximize();
            }
        }
    }
    Ok(())
}
fn read(db: &Connection) -> Res<String> {
    db.query_row("SELECT doc FROM workspace WHERE id=2", [], |r| r.get(0))
        .map_err(|e| e.to_string())
}
#[tauri::command]
fn load(window: WebviewWindow, state: State<Store>) -> Res<Value> {
    main_only(&window)?;
    Ok(
        json!({"doc":read(&state.db.lock().unwrap())?,"shortcuts":state.shortcuts,"dsh":planner::available(),"key":!state.key.lock().unwrap().is_empty()}),
    )
}
#[tauri::command]
fn save(window: WebviewWindow, state: State<Store>, doc: String) -> Res<()> {
    main_only(&window)?;
    if doc.len() > 32 * 1024 * 1024 {
        return Err("本地项目数据超过 32 MB，请精简项目或修改记录".into());
    }
    save_workspace(&state.db.lock().unwrap(), &doc)
}

fn save_workspace(db: &Connection, doc: &str) -> Res<()> {
    let tx = db.unchecked_transaction().map_err(|e| e.to_string())?;
    tx.execute("UPDATE workspace SET doc=?1 WHERE id=2", [&doc])
        .map_err(|e| e.to_string())?;
    tx.execute(
        "DELETE FROM task_resume WHERE json_type(?1,'$.projects')='array' AND NOT EXISTS(
        SELECT 1 FROM json_each(?1,'$.projects') WHERE json_extract(value,'$.id')=project_id)",
        [&doc],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}
#[tauri::command]
fn preview_observation(
    window: WebviewWindow,
    state: State<Store>,
    observation_id: String,
    project: String,
) -> Res<Value> {
    main_only(&window)?;
    let epoch = state.stop.load(Ordering::SeqCst);
    cached_observation(&state, &observation_id, &project, epoch)
}

fn cached_observation(
    state: &Store,
    observation_id: &str,
    project: &str,
    epoch: u64,
) -> Res<Value> {
    let current: String = state
        .db
        .lock()
        .unwrap()
        .query_row(
            "SELECT json_extract(doc, '$.current') FROM workspace WHERE id=2",
            [],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if current != project {
        return Err("项目已切换，请重新观察".into());
    }
    let guard = state.observation.lock().unwrap();
    let Some(obs) = guard.as_ref() else {
        return Err("暂无可预览的窗口画面".into());
    };
    if obs.id != observation_id || obs.epoch != epoch || obs.project != project {
        return Err("窗口画面已过期，请刷新".into());
    }
    Ok(json!({
        "observationId": obs.id,
        "mimeType": obs.mime_type,
        "data": obs.data,
        "hints": obs.hints,
        "bytes": obs.data.len()
    }))
}
fn new_copy(path: &Path, ext: &str, body: &str) -> Res<()> {
    if path.extension().and_then(|x| x.to_str()) != Some(ext) {
        return Err(format!("请使用 .{ext} 后缀"));
    }
    let mut f = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(path)
        .map_err(|_| "请使用新的文件名，已有文件不会被覆盖")?;
    f.write_all(body.as_bytes())
        .and_then(|_| f.sync_all())
        .map_err(|e| e.to_string())?;
    if fs::read(path).map_err(|e| e.to_string())? != body.as_bytes() {
        return Err("文件读回不一致".into());
    }
    Ok(())
}
#[tauri::command]
async fn export_copy(window: WebviewWindow, body: String, kind: String) -> Res<bool> {
    main_only(&window)?;
    let app = window.app_handle().clone();
    let epoch = app.state::<Store>().stop.load(Ordering::SeqCst);
    let (ext, name) = match kind.as_str() {
        "project" => ("yaml", "TeachDesk.yaml"),
        "skill" => ("md", "SKILL.md"),
        _ => return Err("未知文件类型".into()),
    };
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_title("另存为新文件 · 不覆盖原件")
        .add_filter(ext, &[ext])
        .set_file_name(name)
        .save_file()
        .await
    else {
        return Ok(false);
    };
    if app.state::<Store>().stop.load(Ordering::SeqCst) != epoch {
        return Ok(false);
    }
    new_copy(file.path(), ext, &body)?;
    Ok(true)
}
#[tauri::command]
fn set_key(window: WebviewWindow, state: State<Store>, value: String) -> Res<bool> {
    main_only(&window)?;
    let value = value.trim();
    if !value.is_empty()
        && (value.len() < 12 || value.len() > 256 || !value.bytes().all(|c| c.is_ascii_graphic()))
    {
        return Err("请检查 API Key 格式".into());
    }
    {
        let db = state.db.lock().unwrap();
        if value.is_empty() {
            db.execute("DELETE FROM settings WHERE k='api_key'", [])
                .map_err(|e| e.to_string())?;
        } else {
            db.execute(
                "INSERT INTO settings(k,v) VALUES('api_key',?1) ON CONFLICT(k) DO UPDATE SET v=excluded.v",
                [value],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    *state.key.lock().unwrap() = value.to_owned();
    planner::reset();
    Ok(!value.is_empty())
}
#[tauri::command]
fn cancel(app: tauri::AppHandle, state: State<Store>) {
    state.stop.fetch_add(1, Ordering::SeqCst);
    // Revoke input immediately. Clean up just the stopped run even if the renderer is gone.
    if let Some((project, run)) = live::reset(&app, None) {
        let handle = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let state = handle.state::<Store>();
            let db = state.db.lock().unwrap();
            let _ = task::clear_record(&db, &project, Some(&run), None);
        });
    }
    desktop::clear_highlight(app);
    desktop::stop_recording();
    planner::reset();
    if let Ok(mut obs) = state.observation.try_lock() {
        obs.take();
    }
    if let Ok(mut s) = state.connection.try_lock() {
        s.take();
    }
}
#[tauri::command]
fn show_quick(app: tauri::AppHandle) -> Res<()> {
    let main = app.get_webview_window("main").ok_or("主窗口不可用")?;
    // The renderer requests focus only after the native input gate is closed.
    main.emit("hud-toggle", ()).map_err(|e| e.to_string())
}
fn main() {
    let modifier = if cfg!(windows) {
        Modifiers::CONTROL
    } else {
        Modifiers::SUPER
    };
    let quick = Shortcut::new(Some(modifier | Modifiers::SHIFT), Code::KeyJ);
    let stop = Shortcut::new(Some(modifier | Modifiers::SHIFT), Code::KeyK);
    let shortcut_plugin = tauri_plugin_global_shortcut::Builder::new()
        .with_handler(move |app, shortcut, event| {
            if event.state() != ShortcutState::Pressed {
                return;
            }
            if *shortcut == stop {
                if let Some(state) = app.try_state::<Store>() {
                    cancel(app.clone(), state);
                }
                let _ = app.emit_to("main", "stop", ());
            } else if *shortcut == quick {
                let _ = show_quick(app.clone());
            }
        })
        .build();
    tauri::Builder::default()
        .plugin(shortcut_plugin)
        .setup(move |app| {
            let dir = app.path().app_data_dir()?;
            fs::create_dir_all(&dir)?;
            let db = Connection::open(dir.join("teachdesk.sqlite"))?;
            db.execute_batch(
                "CREATE TABLE IF NOT EXISTS workspace(id INTEGER PRIMARY KEY, doc TEXT NOT NULL);
                 INSERT OR IGNORE INTO workspace VALUES(2,'');
                 CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT NOT NULL);",
            )?;
            task::init(&db)?;
            let saved_key = std::env::var("DEEPSEEK_API_KEY")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .or_else(|| {
                    db.query_row("SELECT v FROM settings WHERE k='api_key'", [], |r| {
                        r.get::<_, String>(0)
                    })
                    .ok()
                })
                .unwrap_or_default();
            let shortcuts = app.global_shortcut().register(stop).is_ok()
                && app.global_shortcut().register(quick).is_ok();
            app.manage(Store {
                db: Mutex::new(db),
                stop: AtomicU64::new(0),
                shortcuts,
                key: Mutex::new(saved_key),
                connection: Mutex::new(None),
                observation: Mutex::new(None),
                saved_bounds: Mutex::new(None),
                hud_pos: Mutex::new(None),
            });
            let handle = app.handle().clone();
            app.get_webview_window("main")
                .unwrap()
                .on_window_event(move |e| {
                    if let tauri::WindowEvent::Destroyed = e {
                        cancel(handle.clone(), handle.state::<Store>());
                        handle.exit(0);
                    }
                });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            load,
            save,
            preview_observation,
            export_copy,
            show_quick,
            set_key,
            set_compact_mode,
            desktop::windows,
            desktop::desktop,
            desktop::set_highlight,
            live::live_control,
            desktop::record,
            desktop::activate,
            cancel,
            planner::reveal_helper,
            planner::plan,
            task::task_load,
            task::task_create,
            task::task_update,
            task::task_claim,
            task::task_review,
            task::task_clear
        ])
        .build(tauri::generate_context!())
        .expect("TeachDesk failed to start")
        .run(|_, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                planner::reset();
            }
        });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn observations_require_the_current_project_frame_and_epoch() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            r#"CREATE TABLE workspace(id INTEGER PRIMARY KEY, doc TEXT);
            INSERT INTO workspace VALUES (2,'{"current":"p1"}');"#,
        )
        .unwrap();
        let state = Store {
            db: Mutex::new(db),
            stop: AtomicU64::new(1),
            shortcuts: false,
            connection: Mutex::new(None),
            key: Mutex::new(String::new()),
            saved_bounds: Mutex::new(None),
            hud_pos: Mutex::new(None),
            observation: Mutex::new(Some(CachedObservation {
                review_ticket: None,
                id: "frame".into(),
                project: "p1".into(),
                epoch: 1,
                data: "visible".into(),
                mime_type: "text/plain".into(),
                hints: None,
            })),
        };
        assert_eq!(
            cached_observation(&state, "frame", "p1", 1).unwrap()["data"],
            "visible"
        );
        assert!(cached_observation(&state, "old", "p1", 1).is_err());
        assert!(cached_observation(&state, "frame", "p1", 2).is_err());
        state
            .db
            .lock()
            .unwrap()
            .execute("UPDATE workspace SET doc=?1", [r#"{"current":"p2"}"#])
            .unwrap();
        assert!(cached_observation(&state, "frame", "p1", 1).is_err());
        assert!(cached_observation(&state, "frame", "p2", 1).is_err());
    }

    #[test]
    fn refuse_overwrite_and_wrong_suffix() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sample.md");
        assert!(new_copy(&path, "yaml", "data").is_err());
        new_copy(&path, "md", "original").unwrap();
        assert!(new_copy(&path, "md", "changed").is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "original");
    }
}
