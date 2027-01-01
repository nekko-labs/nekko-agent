//! One list for every automation (#5803): the once and recurring tasks made in
//! chats are kept in `workflows.json` with the rest, as one-step automations
//! that remember their chat (`chat.sessionId`).
//!
//! Three things live here: the shape of a task as an automation
//! ([`from_task`]), the way back for clients that still ask for tasks
//! ([`as_task`], [`patch_of`]), and the move of `tasks.json` ([`move_tasks`]).
//!
//! What stays in `tasks.json`: background agents, and the tasks the app made
//! for the person (`system`).

use crate::json::{self, num};
use serde_json::{Map, Value, json};
use std::collections::HashSet;
use std::path::Path;

/// `tasks.json` as it was before its first move.
pub const BACKUP: &str = "tasks-before-one-list.json";
/// The group they are listed under until the person picks another.
pub const CATEGORY: &str = "From chats";
const DEFAULT_INTERVAL: f64 = 5.0 * 60_000.0;
const MIN_INTERVAL: f64 = 60_000.0;

fn text<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v.get(k).and_then(Value::as_str)
}

fn number(v: &Value, k: &str) -> Option<f64> {
    v.get(k).filter(|n| !n.is_null()).map(|n| nekko_js::to_number(Some(n))).filter(|n| n.is_finite())
}

/// Whether a chat made this automation, so it runs in that chat.
pub fn is_chat(wf: &Value) -> bool {
    wf.get("chat").is_some_and(Value::is_object)
}

/// Whether a task (or the input for one) belongs in the one list.
pub fn belongs(task: &Value) -> bool {
    matches!(text(task, "kind"), Some("scheduled" | "recurring")) && !nekko_js::truthy(task.get("system"))
}

/// A run time as a cron expression. Versions from before `runAt` read only
/// this, so going back to one still runs the automation, to the minute.
fn once_cron(at: f64) -> String {
    crate::digest::local_time(at, "%-M %-H %-d %-m *")
}

/// Keep every once trigger's `cron` in step with its `runAt`.
pub fn sync_once(wf: &mut Map<String, Value>) {
    for t in wf.get_mut("triggers").and_then(Value::as_array_mut).into_iter().flatten() {
        if let Some(at) = number(t, "runAt")
            && let Some(t) = t.as_object_mut()
        {
            t.insert("cron".into(), json!(once_cron(at)));
        }
    }
}

/// A stored task as an automation, with the same id, times, state and chat.
pub fn from_task(task: &Value, now: f64) -> Value {
    let id = text(task, "id").unwrap_or("");
    let title = text(task, "title").unwrap_or("Untitled task");
    let active = text(task, "status") == Some("active");
    // Active with no next run: its run was cut short, so it is due now.
    let next = number(task, "nextRunAt").or(active.then_some(now));
    let mut when = json!({ "id": format!("{id}-when"), "kind": "schedule" });
    if text(task, "kind") == Some("scheduled") {
        when["runAt"] = num(next.or_else(|| number(task, "runAt")).unwrap_or(now));
    } else {
        when["intervalMs"] = num(number(task, "intervalMs").unwrap_or(DEFAULT_INTERVAL).max(MIN_INTERVAL));
        if let Some(next) = next {
            when["startAt"] = num(next);
        }
    }
    let mut chat = Map::new();
    if let Some(sid) = task.get("lastSessionId").filter(|s| nekko_js::truthy(Some(s))) {
        chat.insert("sessionId".into(), sid.clone());
    }
    if let Some(said) = task.get("lastResult").filter(|s| s.is_string()) {
        chat.insert("lastResult".into(), said.clone());
    }
    let runs = number(task, "runCount").unwrap_or(0.0);
    let created = task.get("createdAt").cloned().unwrap_or(num(now));
    let mut wf = json!({
        "id": id,
        "name": title,
        "category": CATEGORY,
        "enabled": active,
        "steps": [{ "id": "ask", "name": title, "kind": "prompt", "run": nekko_js::display(task.get("prompt").unwrap_or(&Value::Null)) }],
        "triggers": [when],
        "chat": chat,
        "createdAt": created,
        "updatedAt": created,
        "runCount": num(runs),
    });
    for k in ["workspaceId", "providerId", "modelId", "profileId", "runPolicy", "lastRunAt", "waitingSince"] {
        if let Some(v) = task.get(k).filter(|v| !v.is_null()) {
            wf[k] = v.clone();
        }
    }
    match text(task, "status") {
        Some("error") => {
            wf["lastStatus"] = json!("failure");
            wf["ended"] = json!("error");
        }
        Some("done") => {
            wf["lastStatus"] = json!("success");
            wf["ended"] = json!("done");
        }
        _ if runs > 0.0 => wf["lastStatus"] = json!("success"),
        _ => {}
    }
    if let Some(m) = wf.as_object_mut() {
        sync_once(m);
    }
    wf
}

/// The schedule trigger a client that knows tasks reads and changes.
fn schedule(wf: &Value) -> Option<&Value> {
    wf.get("triggers").and_then(Value::as_array)?.iter().find(|t| text(t, "kind") == Some("schedule"))
}

/// An automation as the task older clients know. `last` is its newest run,
/// and `next` answers its next run after a time.
pub fn as_task(wf: &Value, last: Option<&Value>, now: f64, next: impl Fn(f64) -> Option<f64>) -> Value {
    let running = last.is_some_and(|r| text(r, "status") == Some("running"));
    let enabled = nekko_js::truthy(wf.get("enabled"));
    let when = schedule(wf);
    let run_at = when.and_then(|t| number(t, "runAt"));
    let due = if enabled { next(now) } else { None };
    let mut task = Map::new();
    let mut put = |k: &str, v: Option<Value>| {
        if let Some(v) = v.filter(|v| !v.is_null()) {
            task.insert(k.into(), v);
        }
    };
    put("id", wf.get("id").cloned());
    put("title", wf.get("name").cloned());
    put("kind", Some(json!(if run_at.is_some() { "scheduled" } else { "recurring" })));
    let first = wf.get("steps").and_then(Value::as_array).and_then(|s| s.first());
    put("prompt", Some(first.and_then(|s| s.get("run")).cloned().unwrap_or(json!(""))));
    for k in ["workspaceId", "providerId", "modelId"] {
        put(k, wf.get(k).cloned());
    }
    put("runAt", run_at.map(num));
    if run_at.is_none() {
        // A cron someone gave it since: how far apart its next two runs are.
        let every = when
            .and_then(|t| number(t, "intervalMs"))
            .or_else(|| next(now).and_then(|a| next(a).map(|b| b - a)).filter(|gap| *gap > 0.0));
        put("intervalMs", every.map(num));
    }
    put("runPolicy", wf.get("runPolicy").cloned());
    put("profileId", wf.get("profileId").cloned());
    let status = match text(wf, "ended") {
        _ if running || enabled => "active",
        Some("error") => "error",
        Some(_) => "done",
        None => "paused",
    };
    put("status", Some(json!(status)));
    put("createdAt", wf.get("createdAt").cloned());
    let started = last.filter(|_| running).and_then(|r| r.get("startedAt"));
    put("lastRunAt", started.or_else(|| wf.get("lastRunAt")).cloned());
    let runs = number(wf, "runCount").unwrap_or(0.0) + f64::from(u8::from(running));
    put("runCount", Some(num(runs)));
    put("lastSessionId", wf.pointer("/chat/sessionId").cloned());
    put("lastResult", wf.pointer("/chat/lastResult").cloned());
    // A run under way has no next time yet: that is how clients tell.
    put("nextRunAt", due.filter(|_| !running).map(num));
    put("waitingSince", wf.get("waitingSince").cloned());
    if let Some(r) = last {
        put("lastRunLowPriority", r.get("lowPriority").cloned());
        put("lastRunWaitedMs", r.get("waitedMs").cloned());
    }
    Value::Object(task)
}

/// A client's change to a task, as the change to its automation.
pub fn patch_of(wf: &Value, patch: &Value, now: f64) -> Value {
    let mut out = Map::new();
    for (from, to) in [
        ("title", "name"),
        ("workspaceId", "workspaceId"),
        ("providerId", "providerId"),
        ("modelId", "modelId"),
        ("runPolicy", "runPolicy"),
    ] {
        if let Some(v) = patch.get(from) {
            out.insert(to.into(), v.clone());
        }
    }
    if let Some(prompt) = patch.get("prompt").filter(|p| p.is_string())
        && let Some(Value::Array(steps)) = wf.get("steps")
        && !steps.is_empty()
    {
        let mut steps = steps.clone();
        steps[0]["run"] = prompt.clone();
        out.insert("steps".into(), json!(steps));
    }
    let resumed = text(patch, "status") == Some("active") && !nekko_js::truthy(wf.get("enabled"));
    if let Some(status) = text(patch, "status") {
        out.insert("enabled".into(), json!(status == "active"));
        out.insert("ended".into(), if matches!(status, "done" | "error") { json!(status) } else { Value::Null });
    }
    let mut triggers = wf.get("triggers").and_then(Value::as_array).cloned().unwrap_or_default();
    if let Some(t) = triggers.iter_mut().find(|t| text(t, "kind") == Some("schedule")) {
        let before = t.clone();
        let once = number(t, "runAt").is_some();
        let next = number(patch, "nextRunAt").or_else(|| number(patch, "runAt").filter(|_| once));
        if let Some(every) = number(patch, "intervalMs").filter(|_| !once) {
            t["intervalMs"] = num(every.max(MIN_INTERVAL));
            // An interval replaces a cron, which would win over it.
            t.as_object_mut().map(|m| m.shift_remove("cron"));
        }
        let key = if once { "runAt" } else { "startAt" };
        if let Some(next) = next {
            t[key] = num(next);
        } else if resumed && once {
            // One that already ran runs again now, as resuming a task did.
            let ran = number(wf, "lastRunAt");
            if number(t, key).is_none_or(|at| ran.is_some_and(|ran| ran >= at)) {
                t[key] = num(now);
            }
        }
        if *t != before {
            out.insert("triggers".into(), json!(triggers));
        }
    }
    Value::Object(out)
}

/// Whether a once automation has had its run and nothing else starts it.
pub fn is_spent(wf: &Value) -> bool {
    let last = number(wf, "lastRunAt");
    let mut armed = wf
        .get("triggers")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|t| crate::workflow_rules::trigger_enabled(t) && text(t, "kind") != Some("manual"))
        .peekable();
    armed.peek().is_some() && armed.all(|t| number(t, "runAt").is_some_and(|at| last.is_some_and(|ran| ran >= at)))
}

/// Move the once and recurring tasks of `tasks.json` into `workflows.json`.
///
/// It can stop at any point and start again: an automation is written before
/// its task goes, and a task whose automation is already there is not added
/// twice. Neither file is written over when it cannot be read. It also takes
/// in what an older version added after going back to it. How many it moved.
pub fn move_tasks(dir: &Path, now: f64) -> Result<usize, String> {
    let (tasks_file, list_file) = (dir.join("tasks.json"), dir.join("workflows.json"));
    let Ok(bytes) = std::fs::read(&tasks_file) else { return Ok(0) };
    let Ok(Value::Array(tasks)) = serde_json::from_slice::<Value>(&bytes) else {
        return Err("tasks.json could not be read, so it was left as it is".into());
    };
    let movable = |t: &Value| belongs(t) && text(t, "id").is_some_and(|id| !id.is_empty());
    if !tasks.iter().any(movable) {
        return Ok(0);
    }
    let mut list = match std::fs::read(&list_file) {
        Ok(b) => match serde_json::from_slice::<Value>(&b) {
            Ok(Value::Array(list)) => list,
            _ => return Err("workflows.json could not be read, so no task was moved".into()),
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(e) => return Err(format!("workflows.json: {e}")),
    };
    // The first copy is the one from before any move.
    let backup = dir.join(BACKUP);
    if !backup.exists() {
        let whole = nekko_js::fs::AtomicWrite { mode: nekko_js::fs::Mode::Private, fsync: false, create_dir: true };
        nekko_js::fs::atomic_write(&backup, &bytes, whole).map_err(|e| format!("could not back up tasks.json: {e}"))?;
    }
    let mut known: HashSet<String> = list.iter().filter_map(|w| text(w, "id").map(str::to_string)).collect();
    let mut moved = 0;
    for task in tasks.iter().filter(|t| movable(t)) {
        if known.insert(text(task, "id").unwrap_or("").to_string()) {
            let mut wf = from_task(task, now);
            // The page shown once after the update says these joined the list.
            wf["chat"]["moved"] = json!(true);
            list.push(wf);
            moved += 1;
        }
    }
    json::write_json(&list_file, &Value::Array(list)).map_err(|e| format!("could not save workflows.json: {e}"))?;
    let rest: Vec<Value> = tasks.into_iter().filter(|t| !movable(t)).collect();
    json::write_json(&tasks_file, &Value::Array(rest)).map_err(|e| format!("could not save tasks.json: {e}"))?;
    Ok(moved)
}
