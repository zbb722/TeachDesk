use super::*;
use std::time::{SystemTime, UNIX_EPOCH};

pub const MAX_BODY_BYTES: usize = 32 * 1024;
pub const RESUME_TTL_MS: i64 = 24 * 60 * 60 * 1000;
const MAX_TASK_ACTIONS: u64 = 32;

const VALID_STATUSES: &[&str] = &[
    "running",
    "paused",
    "interrupted",
    "needs_verify",
    "completed",
    "failed",
    "abandoned",
];

const RESUMABLE_STATUSES: &[&str] = &["running", "paused", "interrupted", "needs_verify"];

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn init(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS task_resume (
            project_id TEXT PRIMARY KEY,
            run_id TEXT NOT NULL UNIQUE,
            revision INTEGER NOT NULL,
            status TEXT NOT NULL,
            updated_at INTEGER NOT NULL,
            body TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS task_action_log (
            run_id TEXT NOT NULL,
            action_id TEXT NOT NULL,
            ordinal INTEGER NOT NULL,
            state TEXT NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (run_id, action_id)
        );
        CREATE TRIGGER IF NOT EXISTS cleanup_task_actions AFTER DELETE ON task_resume
        BEGIN DELETE FROM task_action_log WHERE run_id=OLD.run_id; END;",
    )
}

fn check_id(label: &str, value: &str) -> Res<()> {
    if value.is_empty()
        || value.len() > 80
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(format!("无效的 {label}"));
    }
    Ok(())
}

fn check_status(status: &str) -> Res<()> {
    if !VALID_STATUSES.contains(&status) {
        return Err("无效的任务状态".into());
    }
    Ok(())
}

fn validate_body(body: &str) -> Res<Value> {
    if body.len() > MAX_BODY_BYTES {
        return Err("任务断点数据超过 32 KB 上限".into());
    }
    if body.contains("data:image/") {
        return Err("任务断点禁止保存截图或原始图像数据".into());
    }
    let parsed: Value = serde_json::from_str(body).map_err(|_| "任务断点 JSON 格式无效")?;
    let Some(obj) = parsed.as_object() else {
        return Err("任务断点必须是 JSON 对象".into());
    };
    for forbidden in [
        "screenshot",
        "image",
        "apiKey",
        "api_key",
        "password",
        "cookie",
    ] {
        if obj.contains_key(forbidden) {
            return Err("任务断点包含禁止持久化的敏感或媒体字段".into());
        }
    }
    let text = |name: &str, max: usize| {
        obj.get(name).and_then(Value::as_str).is_some_and(|s| {
            !s.trim().is_empty() && s.chars().count() <= max && !s.chars().any(char::is_control)
        })
    };
    let allowed = [
        "threadId",
        "turnId",
        "task",
        "revisions",
        "scope",
        "target",
        "skillId",
        "skillVersion",
        "stages",
        "currentStage",
        "checkpoint",
        "actionCount",
        "waitCount",
        "recentSteps",
        "verifyOnly",
        "lastReason",
        "terminalStatus",
        "terminalSummary",
        "pending",
        "redacted",
        "recentKinds",
    ];
    if obj.keys().any(|k| !allowed.contains(&k.as_str()))
        || !text("task", 1500)
        || (parsed["scope"] == "window" && parsed["target"].is_null())
        || !matches!(parsed["scope"].as_str(), Some("window" | "global"))
        || !parsed["actionCount"]
            .as_u64()
            .is_some_and(|n| n <= MAX_TASK_ACTIONS)
        || !parsed["waitCount"].as_u64().is_some_and(|n| n <= 4)
        || !parsed["verifyOnly"].is_boolean()
        || !parsed["recentSteps"]
            .as_array()
            .is_some_and(|a| a.is_empty())
        || !parsed["stages"].as_array().is_some_and(|a| {
            a.len() <= 6
                && parsed["currentStage"]
                    .as_u64()
                    .is_some_and(|i| i < a.len().max(1) as u64)
        })
    {
        return Err("任务断点字段无效".into());
    }
    for id in ["turnId", "threadId", "skillId"] {
        if id == "turnId" || obj.contains_key(id) {
            check_id(id, parsed[id].as_str().unwrap_or(""))?;
        }
    }
    for (name, value) in obj {
        let valid = match name.as_str() {
            "target" => value.as_object().is_some_and(|v| {
                v.len() == 2 && value["name"].is_string() && value["bundle"].is_string()
            }),
            "stages" => value.as_array().unwrap().iter().all(|v| {
                v.as_object().is_some_and(|o| {
                    o.iter().all(|(k, t)| {
                        matches!(k.as_str(), "id" | "goal" | "status" | "evidence") && t.is_string()
                    }) && v["goal"]
                        .as_str()
                        .is_some_and(|s| !s.trim().is_empty() && s.chars().count() <= 80)
                        && v.get("evidence")
                            .is_none_or(|v| v.as_str().is_some_and(|s| s.chars().count() <= 120))
                        && v["id"]
                            .as_str()
                            .is_some_and(|s| s.len() <= 24 && check_id("stage", s).is_ok())
                        && matches!(
                            v["status"].as_str(),
                            Some("done" | "active" | "pending" | "blocked")
                        )
                })
            }),
            "revisions" => value.as_array().is_some_and(|a| {
                a.len() <= 6
                    && a.iter()
                        .all(|v| v.as_str().is_some_and(|s| s.chars().count() <= 600))
            }),
            "recentKinds" => value.as_array().is_some_and(|a| {
                a.len() <= 16
                    && a.iter().all(|v| {
                        matches!(
                            v.as_str(),
                            Some("click" | "button" | "scroll" | "switch" | "type" | "key")
                        )
                    })
            }),
            "terminalSummary" => value.as_str().is_some_and(|s| s.chars().count() <= 500),
            "checkpoint" | "lastReason" => value.as_str().is_some_and(|s| s.chars().count() <= 160),
            "skillVersion" => value
                .as_str()
                .is_some_and(|s| s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit())),
            "terminalStatus" => matches!(
                value.as_str(),
                Some("done" | "blocked" | "stopped" | "error")
            ),
            "pending" => value.as_object().is_some_and(|o| {
                o.iter().all(|(k, v)| {
                    matches!(
                        k.as_str(),
                        "actionId" | "ordinal" | "kind" | "state" | "summary" | "at"
                    ) && (v.is_string() || v.is_u64())
                })
            }),
            "recentSteps" | "actionCount" | "waitCount" | "currentStage" | "verifyOnly" => true,
            "redacted" => value.is_boolean(),
            _ => value.is_string(),
        };
        if !valid {
            return Err("任务断点包含无效字段".into());
        }
    }
    static SECRET: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"(?i)https?://|file://|/(?:Users|home|tmp|Volumes)/|[A-Z]:\\\\|sk-[a-z0-9_-]{8,}|bearer\s+\S+|(?:password|passwd|pwd|token|secret|api[_-]?key|验证码|密码|口令)\s*[:=：]\s*\S+").unwrap()
    });
    if SECRET.is_match(&parsed.to_string()) {
        return Err("任务断点包含敏感内容".into());
    }
    Ok(parsed)
}

pub(super) fn verify_current_project(db: &Connection, project_id: &str) -> Res<()> {
    let current: String = db
        .query_row(
            "SELECT json_extract(doc, '$.current') FROM workspace WHERE id=2",
            [],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if current != project_id {
        return Err("项目已切换，无法操作其他项目的任务断点".into());
    }
    Ok(())
}

pub fn purge_expired(db: &Connection, now: i64) -> Res<usize> {
    let cutoff = now.saturating_sub(RESUME_TTL_MS);
    let removed = db
        .execute("DELETE FROM task_resume WHERE updated_at < ?1", [cutoff])
        .map_err(|e| e.to_string())?;
    Ok(removed)
}

fn row_to_json(
    project_id: String,
    run_id: String,
    revision: i64,
    status: String,
    updated_at: i64,
    body_str: String,
) -> Res<Value> {
    let body: Value = serde_json::from_str(&body_str).map_err(|_| "任务断点数据损坏")?;
    Ok(json!({
        "projectId": project_id,
        "runId": run_id,
        "revision": revision,
        "status": status,
        "updatedAt": updated_at,
        "body": body
    }))
}

pub fn load_record(db: &Connection, project_id: &str, now: i64) -> Res<Option<Value>> {
    check_id("project_id", project_id)?;
    purge_expired(db, now)?;
    let mut stmt = db
        .prepare(
            "SELECT project_id, run_id, revision, status, updated_at, body
             FROM task_resume WHERE project_id = ?1",
        )
        .map_err(|e| e.to_string())?;
    let mut rows = stmt.query([project_id]).map_err(|e| e.to_string())?;
    let Some(row) = rows.next().map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let val = row_to_json(
        row.get(0).map_err(|e| e.to_string())?,
        row.get(1).map_err(|e| e.to_string())?,
        row.get(2).map_err(|e| e.to_string())?,
        row.get(3).map_err(|e| e.to_string())?,
        row.get(4).map_err(|e| e.to_string())?,
        row.get(5).map_err(|e| e.to_string())?,
    )?;
    Ok(Some(val))
}

pub fn create_record(
    db: &Connection,
    project_id: &str,
    run_id: &str,
    status: &str,
    body: &str,
    now: i64,
) -> Res<Value> {
    check_id("project_id", project_id)?;
    check_id("run_id", run_id)?;
    check_status(status)?;
    let parsed = validate_body(body)?;
    purge_expired(db, now)?;
    if !RESUMABLE_STATUSES.contains(&status) || !parsed["pending"].is_null() {
        return Err("无法创建此任务断点".into());
    }
    if load_record(db, project_id, now)?.is_some() {
        return Err("已有未完成任务，请先继续或放弃".into());
    }
    db.execute(
        "INSERT INTO task_resume(project_id, run_id, revision, status, updated_at, body)
         VALUES(?1, ?2, 1, ?3, ?4, ?5)",
        rusqlite::params![project_id, run_id, status, now, body],
    )
    .map_err(|e| e.to_string())?;
    Ok(json!({
        "projectId": project_id,
        "runId": run_id,
        "revision": 1,
        "status": status,
        "updatedAt": now,
        "body": parsed
    }))
}

pub fn update_record(
    db: &Connection,
    project_id: &str,
    run_id: &str,
    expected_revision: i64,
    status: &str,
    body: &str,
    now: i64,
) -> Res<Value> {
    check_id("project_id", project_id)?;
    check_id("run_id", run_id)?;
    check_status(status)?;
    let mut parsed = validate_body(body)?;
    let old = load_record(db, project_id, now)?.ok_or("任务断点已过期")?;
    let prior = &old["body"];
    if old["runId"] != run_id
        || old["revision"] != expected_revision
        || !RESUMABLE_STATUSES.contains(&old["status"].as_str().unwrap_or(""))
        || [
            "turnId",
            "scope",
            "threadId",
            "task",
            "skillId",
            "skillVersion",
        ]
        .iter()
        .any(|k| prior[*k] != parsed[*k])
        || prior["actionCount"] != parsed["actionCount"]
        || parsed["waitCount"].as_u64().unwrap() < prior["waitCount"].as_u64().unwrap_or(0)
        || (prior["scope"] == "window" && prior["target"]["bundle"] != parsed["target"]["bundle"])
    {
        return Err("任务断点已过期或状态不一致".into());
    }
    let terminal = !RESUMABLE_STATUSES.contains(&status);
    let unresolved = prior["verifyOnly"] == true
        || matches!(
            prior["pending"]["state"].as_str(),
            Some("prepared" | "unknown")
        );
    if !terminal && unresolved && (status != "needs_verify" || parsed["verifyOnly"] != true) {
        return Err("上一步尚未核对".into());
    }
    // Lifecycle updates cannot forge an effect, acknowledge an unknown dispatch or rewind a budget.
    parsed.as_object_mut().unwrap().remove("pending");
    if !terminal && !prior["pending"].is_null() {
        parsed["pending"] = prior["pending"].clone();
    }
    let body = parsed.to_string();
    validate_body(&body)?;
    let changed = db
        .execute(
            "UPDATE task_resume
             SET revision = revision + 1, status = ?1, updated_at = ?2, body = ?3
             WHERE project_id = ?4 AND run_id = ?5 AND revision = ?6",
            rusqlite::params![status, now, body, project_id, run_id, expected_revision],
        )
        .map_err(|e| e.to_string())?;
    if changed == 0 {
        return Err("任务断点已过期或发生并发修改，请刷新后重试".into());
    }
    Ok(json!({
        "projectId": project_id,
        "runId": run_id,
        "revision": expected_revision + 1,
        "status": status,
        "updatedAt": now,
        "body": parsed
    }))
}

pub fn claim_resume_record(
    db: &Connection,
    project_id: &str,
    run_id: &str,
    expected_revision: i64,
    now: i64,
) -> Res<Value> {
    check_id("project_id", project_id)?;
    check_id("run_id", run_id)?;
    purge_expired(db, now)?;
    let row: Option<(i64, String, String)> = db
        .query_row(
            "SELECT revision, status, body FROM task_resume WHERE project_id = ?1 AND run_id = ?2",
            rusqlite::params![project_id, run_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .ok();
    let Some((rev, status, body_str)) = row else {
        return Err("未找到可恢复的任务断点或断点已过期".into());
    };
    if rev != expected_revision {
        return Err("该任务已在恢复中或状态已变化".into());
    }
    if !RESUMABLE_STATUSES.contains(&status.as_str()) {
        return Err("当前任务已结束，无法继续恢复".into());
    }
    let mut body: Value = serde_json::from_str(&body_str).map_err(|_| "任务断点数据损坏")?;
    let has_unresolved_pending = body
        .get("pending")
        .and_then(|p| p.get("state"))
        .and_then(Value::as_str)
        .is_some_and(|s| s == "prepared" || s == "unknown");
    let tx = db.unchecked_transaction().map_err(|e| e.to_string())?;
    if body["pending"]["state"] == "prepared" {
        db.execute("UPDATE task_action_log SET state='unknown',updated_at=?1 WHERE run_id=?2 AND action_id=?3 AND state='prepared'",
            rusqlite::params![now,run_id,body["pending"]["actionId"].as_str()]).map_err(|e|e.to_string())?;
        body["pending"]["state"] = json!("unknown");
        body["actionCount"] = json!(body["actionCount"]
            .as_u64()
            .unwrap_or(0)
            .max(body["pending"]["ordinal"].as_u64().unwrap_or(0)));
    }
    if body["recentSteps"].is_array() {
        body["recentSteps"] = json!([]);
    }
    let next_status = if has_unresolved_pending
        || body["pending"]["state"] == "dispatched"
        || body["verifyOnly"] == true
    {
        body["verifyOnly"] = json!(true);
        "needs_verify"
    } else {
        "running"
    };
    let next_body_str = body.to_string();
    validate_body(&next_body_str)?;
    let changed = db
        .execute(
            "UPDATE task_resume
             SET revision = revision + 1, status = ?1, updated_at = ?2, body = ?3
             WHERE project_id = ?4 AND run_id = ?5 AND revision = ?6",
            rusqlite::params![
                next_status,
                now,
                next_body_str,
                project_id,
                run_id,
                expected_revision
            ],
        )
        .map_err(|e| e.to_string())?;
    if changed == 0 {
        return Err("该任务已在恢复中，请勿重复点击".into());
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(json!({
        "projectId": project_id,
        "runId": run_id,
        "revision": expected_revision + 1,
        "status": next_status,
        "updatedAt": now,
        "body": body
    }))
}

pub fn clear_record(
    db: &Connection,
    project_id: &str,
    run_id: Option<&str>,
    thread_id: Option<&str>,
) -> Res<bool> {
    check_id("project_id", project_id)?;
    if let Some(rid) = run_id {
        check_id("run_id", rid)?;
        let n = db
            .execute(
                "DELETE FROM task_resume WHERE project_id = ?1 AND run_id = ?2",
                rusqlite::params![project_id, rid],
            )
            .map_err(|e| e.to_string())?;
        return Ok(n > 0);
    }
    if let Some(tid) = thread_id {
        check_id("thread_id", tid)?;
        let n = db
            .execute(
                "DELETE FROM task_resume
                 WHERE project_id = ?1 AND json_extract(body, '$.threadId') = ?2",
                rusqlite::params![project_id, tid],
            )
            .map_err(|e| e.to_string())?;
        return Ok(n > 0);
    }
    let n = db
        .execute(
            "DELETE FROM task_resume WHERE project_id = ?1",
            [project_id],
        )
        .map_err(|e| e.to_string())?;
    Ok(n > 0)
}

pub struct PreparedAction {
    pub project_id: String,
    pub run_id: String,
    pub action_id: String,
    pub revision: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActionOutcome {
    Dispatched,
    NotDispatched,
    Unknown,
}

/// Pre-dispatch gate executed in a short SQLite transaction BEFORE calling DSH.
/// Enforces: verifyOnly read-only gate, unresolved pending-effect gate,
/// action_id idempotency, and hard action budget.
pub fn begin_action(
    db: &Connection,
    project_id: &str,
    run_id: &str,
    action_id: &str,
    ordinal: u64,
    kind: &str,
    summary: &str,
    verify_only_flag: bool,
    now: i64,
) -> Res<PreparedAction> {
    if verify_only_flag {
        return Err("当前处于核对模式，请先观察界面确认上一步结果".into());
    }
    check_id("project_id", project_id)?;
    check_id("run_id", run_id)?;
    check_id("action_id", action_id)?;

    let row: Option<(i64, String, String)> = db
        .query_row(
            "SELECT revision, status, body FROM task_resume WHERE project_id = ?1 AND run_id = ?2",
            rusqlite::params![project_id, run_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .ok();
    let Some((rev, status, body_str)) = row else {
        return Err("未找到活动任务断点，禁止派发动作".into());
    };
    if status != "running" {
        return Err("上一步操作结果尚未核对，禁止继续派发新动作".into());
    }
    let mut body: Value = serde_json::from_str(&body_str).map_err(|_| "任务断点数据损坏")?;
    if body["verifyOnly"] == true {
        return Err("上一步操作结果尚未核对，禁止继续派发新动作".into());
    }
    if body
        .get("pending")
        .and_then(|p| p.get("state"))
        .and_then(Value::as_str)
        .is_some_and(|s| s == "prepared" || s == "unknown")
    {
        return Err("存在未确认的上一步操作，请先核对当前界面".into());
    }
    let action_count = body["actionCount"].as_u64().ok_or("任务预算无效")?;
    if ordinal != action_count + 1 {
        return Err("任务动作序号已过期".into());
    }
    if action_count >= MAX_TASK_ACTIONS {
        return Err(format!(
            "已达到单次任务 {MAX_TASK_ACTIONS} 步上限，已停止派发"
        ));
    }

    let tx = db.unchecked_transaction().map_err(|e| e.to_string())?;
    let dup: i64 = db
        .query_row(
            "SELECT COUNT(1) FROM task_action_log WHERE run_id = ?1 AND action_id = ?2",
            rusqlite::params![run_id, action_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if dup > 0 {
        return Err("该动作已派发或正在执行，禁止重复派发".into());
    }

    db.execute(
        "INSERT INTO task_action_log(run_id, action_id, ordinal, state, updated_at)
         VALUES(?1, ?2, ?3, 'prepared', ?4)",
        rusqlite::params![run_id, action_id, ordinal as i64, now],
    )
    .map_err(|e| e.to_string())?;

    let safe_summary: String = summary.chars().take(100).collect();
    body["pending"] = json!({
        "actionId": action_id,
        "ordinal": ordinal,
        "kind": kind,
        "summary": safe_summary,
        "state": "prepared",
        "at": now
    });
    let next_body = body.to_string();
    validate_body(&next_body)?;
    let changed = db
        .execute(
            "UPDATE task_resume
             SET revision = revision + 1, status = 'running', updated_at = ?1, body = ?2
             WHERE project_id = ?3 AND run_id = ?4 AND revision = ?5",
            rusqlite::params![now, next_body, project_id, run_id, rev],
        )
        .map_err(|e| e.to_string())?;
    if changed == 0 {
        let _ = db.execute(
            "DELETE FROM task_action_log WHERE run_id = ?1 AND action_id = ?2",
            rusqlite::params![run_id, action_id],
        );
        return Err("任务状态已变化，已取消派发".into());
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(PreparedAction {
        project_id: project_id.to_owned(),
        run_id: run_id.to_owned(),
        action_id: action_id.to_owned(),
        revision: rev + 1,
    })
}

/// Post-dispatch recorder executed in a short SQLite transaction AFTER DSH returns.
/// Returns updated (revision, action_count).
#[cfg(test)]
fn finish_action(
    db: &Connection,
    prep: &PreparedAction,
    outcome: ActionOutcome,
    now: i64,
) -> Res<(i64, u64)> {
    finish_with_target(db, prep, outcome, now, None)
}
pub fn finish_with_target(
    db: &Connection,
    prep: &PreparedAction,
    outcome: ActionOutcome,
    now: i64,
    target: Option<&desktop::Target>,
) -> Res<(i64, u64)> {
    let state_str = match outcome {
        ActionOutcome::Dispatched => "dispatched",
        ActionOutcome::NotDispatched => "not_dispatched",
        ActionOutcome::Unknown => "unknown",
    };
    let tx = db.unchecked_transaction().map_err(|e| e.to_string())?;
    let row = load_record(db, &prep.project_id, now)?.ok_or("动作所属任务已结束")?;
    let mut body = row["body"].clone();
    let rev = prep.revision;
    if row["status"] != "running"
        || row["revision"] != rev
        || row["runId"] != prep.run_id
        || body["pending"]["actionId"] != prep.action_id
        || body["pending"]["state"] != "prepared"
    {
        return Err("动作回包已过期".into());
    }
    if db.execute(
        "UPDATE task_action_log SET state = ?1, updated_at = ?2 WHERE run_id = ?3 AND action_id = ?4 AND state='prepared'",
        rusqlite::params![state_str, now, &prep.run_id, &prep.action_id],
    ).map_err(|e|e.to_string())?!=1{return Err("重复动作回包".into());}
    let mut action_count = body["actionCount"].as_u64().unwrap_or(0);
    let next_status = match outcome {
        ActionOutcome::Dispatched => {
            action_count = action_count.saturating_add(1);
            body["actionCount"] = json!(action_count);
            body["pending"]["state"] = json!("dispatched");
            if let Some(t) = target {
                body["target"] = json!({"name": t.name,"bundle":t.bundle});
            }
            "running"
        }
        ActionOutcome::NotDispatched => {
            if let Some(obj) = body.as_object_mut() {
                obj.remove("pending");
            }
            "running"
        }
        ActionOutcome::Unknown => {
            action_count = action_count.saturating_add(1);
            body["actionCount"] = json!(action_count);
            body["verifyOnly"] = json!(true);
            if let Some(pending) = body.get_mut("pending").and_then(Value::as_object_mut) {
                pending.insert("state".into(), json!("unknown"));
                pending.insert("at".into(), json!(now));
            }
            "needs_verify"
        }
    };
    let next_body = body.to_string();
    validate_body(&next_body)?;
    let changed = db
        .execute(
            "UPDATE task_resume
         SET revision = revision + 1, status = ?1, updated_at = ?2, body = ?3
         WHERE project_id = ?4 AND run_id = ?5 AND revision = ?6",
            rusqlite::params![
                next_status,
                now,
                next_body,
                &prep.project_id,
                &prep.run_id,
                rev
            ],
        )
        .map_err(|e| e.to_string())?;
    if changed != 1 {
        return Err("动作结果写入失败".into());
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok((rev + 1, action_count))
}

#[tauri::command]
pub fn task_load(
    window: WebviewWindow,
    state: State<Store>,
    project: String,
) -> Res<Option<Value>> {
    main_only(&window)?;
    let db = state.db.lock().unwrap();
    verify_current_project(&db, &project)?;
    load_record(&db, &project, now_ms())
}

#[tauri::command]
pub fn task_create(
    window: WebviewWindow,
    state: State<Store>,
    project: String,
    run_id: String,
    status: String,
    body: String,
) -> Res<Value> {
    main_only(&window)?;
    let db = state.db.lock().unwrap();
    verify_current_project(&db, &project)?;
    live::guard_task(&project, &run_id)?;
    create_record(&db, &project, &run_id, &status, &body, now_ms())
}

#[tauri::command]
pub fn task_update(
    window: WebviewWindow,
    state: State<Store>,
    project: String,
    run_id: String,
    revision: i64,
    status: String,
    body: String,
) -> Res<Value> {
    main_only(&window)?;
    let db = state.db.lock().unwrap();
    verify_current_project(&db, &project)?;
    update_record(&db, &project, &run_id, revision, &status, &body, now_ms())
}

#[tauri::command]
pub fn task_claim(
    window: WebviewWindow,
    state: State<Store>,
    project: String,
    run_id: String,
    revision: i64,
) -> Res<Value> {
    main_only(&window)?;
    let db = state.db.lock().unwrap();
    verify_current_project(&db, &project)?;
    claim_resume_record(&db, &project, &run_id, revision, now_ms())
}

fn resolve_record(
    db: &Connection,
    project: &str,
    run_id: &str,
    revision: i64,
    now: i64,
) -> Res<Value> {
    let rec = load_record(db, project, now)?.ok_or("断点已失效")?;
    if rec["status"] != "needs_verify"
        || rec["runId"] != run_id
        || rec["revision"] != revision
        || rec["body"]["pending"]["state"] == "prepared"
    {
        return Err("核对请求已失效，请重新观察".into());
    }
    let n = db
        .execute(
            "UPDATE task_resume SET status='running',revision=revision+1,updated_at=?1,
        body=json_set(json_remove(body,'$.pending'),'$.verifyOnly',json('false'))
        WHERE project_id=?2 AND run_id=?3 AND revision=?4 AND status='needs_verify'",
            rusqlite::params![now, project, run_id, revision],
        )
        .map_err(|e| e.to_string())?;
    if n != 1 {
        return Err("核对请求已过期".into());
    }
    load_record(db, project, now)?.ok_or_else(|| "断点已失效".into())
}

#[tauri::command]
pub fn task_review(
    window: WebviewWindow,
    state: State<Store>,
    project: String,
    run_id: String,
    revision: i64,
    ticket: u64,
    observation_id: String,
) -> Res<Value> {
    main_only(&window)?;
    live::guard(Some(ticket))?;
    live::guard_task(&project, &run_id)?;
    let epoch = state.stop.load(Ordering::SeqCst);
    let connection = state.connection.lock().unwrap();
    let session = connection.as_ref().ok_or("请重新连接窗口")?;
    session
        .takeover_target()?
        .ok_or("未绑定原窗口，请重新核对")?;
    let mut frame = state.observation.lock().unwrap();
    if !frame.as_ref().is_some_and(|obs| {
        obs.id == observation_id
            && obs.epoch == epoch
            && obs.project == project
            && obs.review_ticket == Some(ticket)
    }) {
        return Err("核对画面已过期".into());
    }
    let db = state.db.lock().unwrap();
    verify_current_project(&db, &project)?;
    if state.stop.load(Ordering::SeqCst) != epoch {
        return Err("已停止".into());
    }
    let record = resolve_record(&db, &project, &run_id, revision, now_ms())?;
    frame.take();
    Ok(record)
}

#[tauri::command]
pub fn task_clear(
    window: WebviewWindow,
    state: State<Store>,
    project: String,
    run_id: Option<String>,
    thread_id: Option<String>,
) -> Res<bool> {
    main_only(&window)?;
    let db = state.db.lock().unwrap();
    verify_current_project(&db, &project)?;
    clear_record(&db, &project, run_id.as_deref(), thread_id.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mem_db() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE workspace(id INTEGER PRIMARY KEY, doc TEXT NOT NULL);
             INSERT INTO workspace VALUES(2, '{\"current\":\"p1\"}');",
        )
        .unwrap();
        init(&db).unwrap();
        db
    }

    fn sample_body(action_count: u64, verify_only: bool) -> String {
        json!({
            "threadId": "th1",
            "turnId": "turn1",
            "task": "测试长任务",
            "scope": "global",
            "stages": [{"id":"s1","goal":"阶段一","status":"active"}],
            "currentStage": 0,
            "actionCount": action_count,
            "waitCount": 0,
            "recentSteps": [],
            "verifyOnly": verify_only
        })
        .to_string()
    }

    #[test]
    fn stop_project_cleanup_and_review_are_scoped() {
        let db = mem_db();
        let now = now_ms();
        let body = sample_body(0, false);
        create_record(&db, "p1", "r1", "running", &body, now).unwrap();
        assert!(create_record(&db, "p1", "other", "running", &body, now).is_err());
        create_record(&db, "p2", "r2", "running", &body, now).unwrap();
        let prep = begin_action(&db, "p1", "r1", "a1", 1, "key", "按键", false, now).unwrap();
        let (rev, _) = finish_action(&db, &prep, ActionOutcome::Unknown, now).unwrap();
        assert!(
            update_record(&db, "p1", "r1", rev, "running", &sample_body(1, false), now).is_err()
        );
        assert!(resolve_record(&db, "p1", "r1", rev - 1, now).is_err());
        let resumed = resolve_record(&db, "p1", "r1", rev, now).unwrap();
        assert_eq!(resumed["body"]["actionCount"], 1);
        assert!(resolve_record(&db, "p1", "r1", rev, now).is_err());
        let prep = begin_action(&db, "p1", "r1", "a2", 2, "click", "点击", false, now).unwrap();
        save_workspace(&db, r#"{"current":"p2","projects":[{"id":"p2"}]}"#).unwrap();
        assert!(finish_action(&db, &prep, ActionOutcome::Dispatched, now).is_err());
        assert!(load_record(&db, "p1", now).unwrap().is_none());
        assert!(load_record(&db, "p2", now).unwrap().is_some());
        assert_eq!(
            db.query_row("SELECT count(*) FROM task_action_log", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn failed_result_write_preserves_prepare_and_reserves_last_action_once() {
        let db = mem_db();
        let now = now_ms();
        create_record(&db, "p1", "r1", "running", &sample_body(31, false), now).unwrap();
        let prepared = begin_action(&db, "p1", "r1", "a32", 32, "key", "按键", false, now).unwrap();
        db.execute_batch("CREATE TRIGGER fail_finish BEFORE UPDATE ON task_resume BEGIN SELECT RAISE(ABORT,'disk failure'); END;").unwrap();
        assert!(finish_action(&db, &prepared, ActionOutcome::Dispatched, now).is_err());
        db.execute_batch("DROP TRIGGER fail_finish").unwrap();
        assert_eq!(
            load_record(&db, "p1", now).unwrap().unwrap()["body"]["pending"]["state"],
            "prepared"
        );
        let first = claim_resume_record(&db, "p1", "r1", prepared.revision, now).unwrap();
        let again =
            claim_resume_record(&db, "p1", "r1", first["revision"].as_i64().unwrap(), now).unwrap();
        assert_eq!(again["body"]["actionCount"], 32);
        resolve_record(&db, "p1", "r1", again["revision"].as_i64().unwrap(), now).unwrap();
        assert!(begin_action(&db, "p1", "r1", "a33", 33, "key", "按键", false, now).is_err());
    }

    #[test]
    fn migration_is_idempotent_and_isolated_by_project() {
        let db = mem_db();
        init(&db).unwrap();
        let now = 1_700_000_000_000_i64;
        create_record(&db, "p1", "run1", "running", &sample_body(2, false), now).unwrap();
        create_record(&db, "p2", "run2", "paused", &sample_body(5, false), now).unwrap();
        let r1 = load_record(&db, "p1", now).unwrap().unwrap();
        let r2 = load_record(&db, "p2", now).unwrap().unwrap();
        assert_eq!(r1["runId"], "run1");
        assert_eq!(r2["runId"], "run2");
        assert_eq!(r1["body"]["actionCount"], 2);
        assert_eq!(r2["body"]["actionCount"], 5);
    }

    #[test]
    fn cas_update_and_single_runner_claim_reject_stale_revision() {
        let db = mem_db();
        let now = 1_700_000_000_000_i64;
        create_record(
            &db,
            "p1",
            "run1",
            "interrupted",
            &sample_body(3, false),
            now,
        )
        .unwrap();

        // Two concurrent resume claims with the same revision=1: only the first succeeds.
        let first = claim_resume_record(&db, "p1", "run1", 1, now + 10).unwrap();
        assert_eq!(first["revision"], 2);
        assert_eq!(first["status"], "running");
        assert!(claim_resume_record(&db, "p1", "run1", 1, now + 20).is_err());

        // Stale CAS update with revision=1 fails; revision=2 succeeds.
        assert!(update_record(
            &db,
            "p1",
            "run1",
            1,
            "paused",
            &sample_body(3, false),
            now + 30
        )
        .is_err());
        let ok = update_record(
            &db,
            "p1",
            "run1",
            2,
            "paused",
            &sample_body(3, false),
            now + 40,
        )
        .unwrap();
        assert_eq!(ok["revision"], 3);
    }

    #[test]
    fn pre_dispatch_gate_blocks_verify_only_unresolved_pending_and_duplicates() {
        let db = mem_db();
        let now = 1_700_000_000_000_i64;
        create_record(&db, "p1", "run1", "running", &sample_body(0, false), now).unwrap();

        // verify_only flag blocks dispatch immediately.
        assert!(
            begin_action(&db, "p1", "run1", "act1", 1, "click", "点击按钮", true, now).is_err()
        );

        // Normal prepare -> blocks duplicate or second concurrent action until finished.
        let prep = begin_action(
            &db,
            "p1",
            "run1",
            "act1",
            1,
            "click",
            "点击按钮",
            false,
            now,
        )
        .unwrap();
        assert!(begin_action(
            &db,
            "p1",
            "run1",
            "act1",
            1,
            "click",
            "点击按钮",
            false,
            now + 1
        )
        .is_err());
        assert!(begin_action(
            &db,
            "p1",
            "run1",
            "act2",
            2,
            "click",
            "点第二个",
            false,
            now + 2
        )
        .is_err());

        // Crash simulation: prepared row left in DB -> claim forces verifyOnly & blocks execute!
        let claimed = claim_resume_record(&db, "p1", "run1", prep.revision, now + 5).unwrap();
        assert_eq!(claimed["status"], "needs_verify");
        assert_eq!(claimed["body"]["verifyOnly"], true);
        assert!(begin_action(
            &db,
            "p1",
            "run1",
            "act3",
            2,
            "click",
            "继续点",
            false,
            now + 6
        )
        .is_err());

        assert_eq!(claimed["body"]["actionCount"], 1);
        // A late callback cannot clear the new owner's unknown effect or reset its budget.
        assert!(finish_action(&db, &prep, ActionOutcome::NotDispatched, now + 10).is_err());
        assert!(update_record(
            &db,
            "p1",
            "run1",
            prep.revision + 1,
            "running",
            &sample_body(0, false),
            now + 12
        )
        .is_err());
        clear_record(&db, "p1", Some("run1"), None).unwrap();
        create_record(
            &db,
            "p1",
            "run1",
            "running",
            &sample_body(0, false),
            now + 12,
        )
        .unwrap();
        // Dispatch succeeds -> increments actionCount.
        let prep2 = begin_action(
            &db,
            "p1",
            "run1",
            "act2",
            1,
            "click",
            "点击导出",
            false,
            now + 13,
        )
        .unwrap();
        let (_, count_ok) =
            finish_action(&db, &prep2, ActionOutcome::Dispatched, now + 14).unwrap();
        assert_eq!(count_ok, 1);

        // Unknown outcome -> forces needs_verify, verifyOnly=true, conservatively increments actionCount.
        let prep3 = begin_action(
            &db,
            "p1",
            "run1",
            "act3",
            2,
            "click",
            "导出 STEP",
            false,
            now + 15,
        )
        .unwrap();
        let (_, count_unk) = finish_action(&db, &prep3, ActionOutcome::Unknown, now + 16).unwrap();
        assert_eq!(count_unk, 2);
        assert!(begin_action(
            &db,
            "p1",
            "run1",
            "act4",
            3,
            "click",
            "再导出",
            false,
            now + 17
        )
        .is_err());
    }

    #[test]
    fn ttl_expiry_and_privacy_validation_and_budget_limit() {
        let db = mem_db();
        let now = 1_700_000_000_000_i64;
        // Reject image data and oversized body.
        assert!(create_record(
            &db,
            "p1",
            "run_bad",
            "running",
            "{\"x\":\"data:image/png;base64,AAA\"}",
            now
        )
        .is_err());
        let big = format!("{{\"task\":\"{}\"}}", "a".repeat(MAX_BODY_BYTES + 10));
        assert!(create_record(&db, "p1", "run_big", "running", &big, now).is_err());

        // TTL expiry purges after 24h.
        create_record(&db, "p1", "run_ttl", "paused", &sample_body(1, false), now).unwrap();
        assert!(load_record(&db, "p1", now + RESUME_TTL_MS - 1)
            .unwrap()
            .is_some());
        assert!(load_record(&db, "p1", now + RESUME_TTL_MS + 1)
            .unwrap()
            .is_none());

        // Hard 32-action budget enforced in Rust.
        create_record(
            &db,
            "p1",
            "run_cap",
            "running",
            &sample_body(32, false),
            now,
        )
        .unwrap();
        assert!(begin_action(
            &db,
            "p1",
            "run_cap",
            "act33",
            33,
            "click",
            "超限",
            false,
            now + 1
        )
        .is_err());
    }

    #[test]
    fn thread_delete_clears_matching_checkpoint_only() {
        let db = mem_db();
        let now = 1_700_000_000_000_i64;
        create_record(&db, "p1", "run1", "paused", &sample_body(1, false), now).unwrap();
        assert!(!clear_record(&db, "p1", None, Some("other_thread")).unwrap());
        assert!(load_record(&db, "p1", now).unwrap().is_some());
        assert!(clear_record(&db, "p1", None, Some("th1")).unwrap());
        assert!(load_record(&db, "p1", now).unwrap().is_none());
    }
}

#[cfg(test)]
#[path = "task_fixture.rs"]
mod fixture;
