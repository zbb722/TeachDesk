// Line protocol for tests/recovery.mjs. Only the desktop and WebView transport are simulated.
use super::*;
use std::io::BufRead;

#[test]
#[ignore = "isolated restart test with a temporary SQLite file"]
fn fixture_store() {
    let dir = std::path::PathBuf::from(std::env::var_os("TEACHDESK_TEST_DIR").unwrap());
    assert!(dir
        .file_name()
        .unwrap()
        .to_string_lossy()
        .starts_with("teachdesk-recovery-"));
    let db = Connection::open(dir.join("fixture.sqlite")).unwrap();
    init(&db).unwrap();
    db.execute_batch("CREATE TABLE IF NOT EXISTS workspace(id INTEGER PRIMARY KEY,doc TEXT)")
        .unwrap();
    let mut pending = None;
    for line in std::io::stdin().lock().lines() {
        let a: Value = serde_json::from_str(&line.unwrap()).unwrap();
        let field = |k: &str| a[k].as_str().unwrap_or("");
        let project = field("project");
        let run = field("runId");
        let rev = a["revision"].as_i64().unwrap_or(0);
        let now = now_ms();
        let result = (|| -> Res<Value> {
            if field("cmd").starts_with("task_") || field("cmd") == "begin" {
                verify_current_project(&db, project)?;
            }
            match field("cmd") {
                "save" => {
                    db.execute("INSERT OR IGNORE INTO workspace VALUES(2,'')", [])
                        .unwrap();
                    save_workspace(&db, field("doc"))?;
                    Ok(json!(true))
                }
                "load" => Ok(json!(read(&db)?)),
                "task_create" => {
                    create_record(&db, project, run, field("status"), field("body"), now)
                }
                "task_load" => Ok(json!(load_record(&db, project, now)?)),
                "task_claim" => claim_resume_record(&db, project, run, rev, now),
                "task_review" => resolve_record(&db, project, run, rev, now),
                "task_update" => {
                    update_record(&db, project, run, rev, field("status"), field("body"), now)
                }
                "task_clear" => Ok(json!(clear_record(
                    &db,
                    project,
                    a["runId"].as_str(),
                    a["threadId"].as_str()
                )?)),
                "begin" => {
                    if load_record(&db, project, now)?.unwrap()["revision"] != a["taskRevision"] {
                        return Err("stale dispatch".into());
                    }
                    pending = Some(begin_action(
                        &db,
                        project,
                        run,
                        field("actionId"),
                        a["actionOrdinal"].as_u64().unwrap(),
                        field("kind"),
                        "操作界面",
                        a["verifyOnly"] == true,
                        now,
                    )?);
                    Ok(json!(true))
                }
                "finish" => {
                    let target = a["target"]
                        .as_object()
                        .map(|_| serde_json::from_value(a["target"].clone()).unwrap());
                    let (rev, count) = finish_with_target(
                        &db,
                        &pending.take().unwrap(),
                        ActionOutcome::Dispatched,
                        now,
                        target.as_ref(),
                    )?;
                    Ok(json!({"_taskRevision":rev,"_actionCount":count}))
                }
                _ => Err("unexpected fixture request".into()),
            }
        })();
        println!("STORE {}", json!(result));
    }
}
