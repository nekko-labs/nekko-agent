//! The Rust task service against the TS one.
//!
//! `golden/tasks.json` is a frozen record of the deleted TS service (edit it
//! by hand per docs/runbooks/golden-fixtures.md). The same operations run here against a fake engine that
//! behaves like the TS test's mocks, and `tasks.json`, every reply, change
//! notice, chat made and turn sent must come out exactly as the TS wrote them.

use nekko_automation::tasks::{self, BoxFut, TaskHost, Tasks};
use serde_json::{Map, Value, json};
use std::collections::{HashMap, VecDeque};
use std::path::Path;
use std::sync::{Arc, Mutex};

fn golden() -> Value {
    let p = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests").join("golden").join("tasks.json");
    serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap()
}

fn same(got: &Value, want: &Value, what: &str) {
    assert_eq!(nekko_js::stringify(got), nekko_js::stringify(want), "{what}");
}

#[derive(Default)]
struct Fake {
    settings: Mutex<Value>,
    sessions: Mutex<HashMap<String, Value>>,
    next_session: Mutex<u32>,
    log: Mutex<Vec<Value>>,
    replies: Mutex<VecDeque<Value>>,
    turns: Mutex<Vec<Value>>,
    notices: Mutex<Vec<Value>>,
}

impl TaskHost for Fake {
    fn settings(&self) -> BoxFut<'_, Value> {
        let s = self.settings.lock().unwrap().clone();
        Box::pin(async move { s })
    }

    fn create_session(
        &self,
        workspace_id: Option<Value>,
        fields: Vec<(&'static str, Value)>,
    ) -> BoxFut<'_, Result<String, String>> {
        let id = {
            let mut n = self.next_session.lock().unwrap();
            *n += 1;
            format!("s_{n}")
        };
        let ws = workspace_id.unwrap_or(Value::Null);
        self.log.lock().unwrap().push(json!({ "create": ws, "id": id }));
        let mut title = Value::Null;
        let mut rest = Map::new();
        for (k, v) in fields {
            if k == "title" {
                title = v;
            } else {
                rest.insert(k.into(), v);
            }
        }
        self.log.lock().unwrap().push(json!({ "save": id, "title": title, "fields": rest }));
        self.sessions.lock().unwrap().insert(id.clone(), json!({ "id": id, "messages": [] }));
        Box::pin(async move { Ok(id) })
    }

    fn get_session(&self, id: &str) -> Option<Value> {
        self.sessions.lock().unwrap().get(id).cloned()
    }

    fn delete_session(&self, id: &str) -> BoxFut<'_, ()> {
        self.log.lock().unwrap().push(json!({ "delete": id }));
        self.sessions.lock().unwrap().remove(id);
        Box::pin(async {})
    }

    fn send_chat(&self, opts: Value) -> BoxFut<'_, Result<Option<String>, String>> {
        self.turns.lock().unwrap().push(opts.clone());
        let next = self.replies.lock().unwrap().pop_front().unwrap_or(json!({ "reply": "" }));
        let result = if let Some(e) = next.get("error").and_then(Value::as_str) {
            Err(e.to_string())
        } else if let Some(e) = next.get("turnError").and_then(Value::as_str) {
            Ok(Some(e.to_string()))
        } else {
            let sid = opts["sessionId"].as_str().unwrap().to_string();
            if let Some(s) = self.sessions.lock().unwrap().get_mut(&sid) {
                let m = s["messages"].as_array_mut().unwrap();
                m.push(json!({ "role": "user", "content": opts["text"] }));
                m.push(json!({ "role": "assistant", "content": next.get("reply").cloned().unwrap_or(json!("")) }));
            }
            Ok(None)
        };
        Box::pin(async move { result })
    }

    fn notify(&self, list: &Value) {
        self.notices.lock().unwrap().push(list.clone());
    }
}

#[tokio::test]
async fn tasks_json_and_every_side_effect_match() {
    let g = golden();
    let dir = std::env::temp_dir().join(format!("nekko-automation-tasks-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let fake = Arc::new(Fake::default());
    let now = Arc::new(Mutex::new(g["start"].as_f64().unwrap()));
    let uuid = Arc::new(Mutex::new(0u32));
    let clock_now = now.clone();
    let svc = Tasks::new(
        &dir,
        fake.clone(),
        Arc::new(move || *clock_now.lock().unwrap()),
        Arc::new(move || {
            let mut n = uuid.lock().unwrap();
            *n += 1;
            format!("00000000-0000-4000-8000-{:012}", *n)
        }),
    );
    let file = dir.join("tasks.json");
    let ops = g["ops"].as_array().unwrap();
    assert!(ops.len() > 25);
    for (i, op) in ops.iter().enumerate() {
        *now.lock().unwrap() = op["now"].as_f64().unwrap();
        *fake.settings.lock().unwrap() = op["settings"].clone();
        if let Some(sid) = op["deleteSession"].as_str() {
            fake.sessions.lock().unwrap().remove(sid);
        }
        *fake.replies.lock().unwrap() = op["replies"].as_array().unwrap().iter().cloned().collect();
        let (n, s, t) =
            (fake.notices.lock().unwrap().len(), fake.log.lock().unwrap().len(), fake.turns.lock().unwrap().len());
        let args = op["args"].as_array().unwrap();
        let name = op["op"].as_str().unwrap();
        let result = match name {
            "list" => svc.route("tasks:list", args).await.unwrap(),
            "create" => svc.route("task:create", args).await.unwrap(),
            "update" => svc.route("task:update", args).await.unwrap(),
            "delete" => svc.route("task:delete", args).await.unwrap(),
            "run" => {
                svc.fire(args[0].as_str().unwrap()).await;
                Value::Null
            }
            "tick" => {
                // As the daemon's loop does: fire only what is still due.
                let now = op["now"].as_f64().unwrap();
                for id in svc.due(now) {
                    svc.fire_if_due(&id, now).await;
                }
                Value::Null
            }
            "start" => Value::Null,
            "reconcile" => {
                svc.reconcile();
                Value::Null
            }
            "file" => {
                std::fs::write(&file, op["file"].as_str().unwrap()).unwrap();
                Value::Null
            }
            other => panic!("unknown op {other}"),
        };
        same(&result, &op["result"], &format!("op {i} {name} result"));
        assert_eq!(std::fs::read_to_string(&file).ok().as_deref(), op["file"].as_str(), "op {i} {name} tasks.json");
        let notices = fake.notices.lock().unwrap()[n..].to_vec();
        let want = op["notices"].as_array().unwrap();
        if name == "tick" {
            // Fires run concurrently in the TS, so their middle snapshots
            // interleave differently; the count and the last one must agree.
            assert_eq!(notices.len(), want.len(), "op {i} tick notices");
            if let (Some(got), Some(last)) = (notices.last(), want.last()) {
                same(got, last, &format!("op {i} last notice"));
            }
        } else {
            same(&json!(notices), &json!(want), &format!("op {i} {name} notices"));
        }
        same(&json!(fake.log.lock().unwrap()[s..]), &op["sessions"], &format!("op {i} {name} chats"));
        same(&json!(fake.turns.lock().unwrap()[t..]), &op["turns"], &format!("op {i} {name} turns"));
    }
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn prompts_and_finished_fires_match() {
    let g = golden();
    for c in g["prompts"].as_array().unwrap() {
        assert_eq!(tasks::task_prompt(&c["task"]), c["prompt"].as_str().unwrap(), "{}", c["task"]);
    }
    let patches = g["patches"].as_array().unwrap();
    assert!(patches.len() >= 40);
    for c in patches {
        let patch = tasks::task_run_patch(&c["task"], c["result"].as_str().unwrap(), c["now"].as_f64().unwrap());
        let mut m = Map::new();
        for (k, v) in patch {
            if let Some(v) = v {
                m.insert(k.into(), v);
            }
        }
        same(&Value::Object(m), &c["patch"], &format!("{} with {:?}", c["task"], c["result"]));
    }
}

/// A host whose settings read yields to the runtime before answering, as the
/// daemon's real host does (it asks the backend over IPC).
struct SlowSettings(Fake, tokio::sync::Notify, tokio::sync::Notify);

impl TaskHost for SlowSettings {
    fn settings(&self) -> BoxFut<'_, Value> {
        Box::pin(async move {
            self.1.notify_one();
            self.2.notified().await;
            self.0.settings.lock().unwrap().clone()
        })
    }
    fn create_session(
        &self,
        workspace_id: Option<Value>,
        fields: Vec<(&'static str, Value)>,
    ) -> BoxFut<'_, Result<String, String>> {
        self.0.create_session(workspace_id, fields)
    }
    fn get_session(&self, id: &str) -> Option<Value> {
        self.0.get_session(id)
    }
    fn delete_session(&self, id: &str) -> BoxFut<'_, ()> {
        self.0.delete_session(id)
    }
    fn send_chat(&self, opts: Value) -> BoxFut<'_, Result<Option<String>, String>> {
        self.0.send_chat(opts)
    }
    fn notify(&self, list: &Value) {
        self.0.notify(list)
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_fires_at_once_send_one_turn() {
    let dir = std::env::temp_dir().join(format!("nekko-automation-double-fire-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let host = Arc::new(SlowSettings(Fake::default(), tokio::sync::Notify::new(), tokio::sync::Notify::new()));
    *host.0.settings.lock().unwrap() = json!({});
    let svc = Tasks::new(&dir, host.clone(), Arc::new(|| 1_000.0), Arc::new(|| "t1".to_string()));
    let input = json!({ "title": "Nightly", "kind": "recurring", "prompt": "Summarize", "intervalMs": 3_600_000, "providerId": "p1", "modelId": "m1" });
    // Creating the task also reads settings; let that read complete first.
    host.2.notify_one();
    svc.create(&input).await.unwrap();
    host.1.notified().await;
    let (a, b) = (svc.clone(), svc.clone());
    let first = tokio::spawn(async move { a.fire("t1").await });
    host.1.notified().await;
    // The first fire is claimed and blocked in settings until the second returns.
    b.fire("t1").await;
    host.2.notify_one();
    first.await.unwrap();
    let turns = host.0.turns.lock().unwrap().clone();
    assert_eq!(turns.len(), 1, "{turns:?}");
    assert_eq!(svc.list()[0]["runCount"], json!(1));
    // Once the first fire is done the task can fire again on demand.
    host.2.notify_one();
    svc.fire("t1").await;
    assert_eq!(host.0.turns.lock().unwrap().len(), 2);
    let _ = std::fs::remove_dir_all(&dir);
}

/// The scheduler picked the task from a read made before an earlier fire
/// re-armed it an hour out: the late fire must not run it again.
#[tokio::test]
async fn a_scheduler_fire_from_a_stale_read_does_not_run_again() {
    let dir = std::env::temp_dir().join(format!("nekko-automation-stale-fire-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let host = Arc::new(Fake::default());
    *host.settings.lock().unwrap() = json!({});
    let svc = Tasks::new(&dir, host.clone(), Arc::new(|| 1_000.0), Arc::new(|| "t1".to_string()));
    let input = json!({ "title": "Nightly", "kind": "recurring", "prompt": "Summarize", "intervalMs": 3_600_000, "providerId": "p1", "modelId": "m1" });
    svc.create(&input).await.unwrap();
    let picked = svc.due(1_000.0);
    assert_eq!(picked, vec!["t1".to_string()]);
    // Two loop passes picked it from the same stale read; the first fire ran to the end.
    svc.fire_if_due("t1", 1_000.0).await;
    svc.fire_if_due("t1", 1_000.0).await;
    assert_eq!(host.turns.lock().unwrap().len(), 1);
    assert_eq!(svc.list()[0]["runCount"], json!(1));
    let _ = std::fs::remove_dir_all(&dir);
}

/// A fake engine with a synthetic activity signal in place of the OS reading.
struct Watched(Fake, Mutex<Value>);

impl TaskHost for Watched {
    fn settings(&self) -> BoxFut<'_, Value> {
        self.0.settings()
    }
    fn create_session(
        &self,
        workspace_id: Option<Value>,
        fields: Vec<(&'static str, Value)>,
    ) -> BoxFut<'_, Result<String, String>> {
        self.0.create_session(workspace_id, fields)
    }
    fn get_session(&self, id: &str) -> Option<Value> {
        self.0.get_session(id)
    }
    fn delete_session(&self, id: &str) -> BoxFut<'_, ()> {
        self.0.delete_session(id)
    }
    fn send_chat(&self, opts: Value) -> BoxFut<'_, Result<Option<String>, String>> {
        self.0.send_chat(opts)
    }
    fn notify(&self, list: &Value) {
        self.0.notify(list)
    }
    fn activity(&self, _idle_after_secs: f64) -> BoxFut<'_, Option<Value>> {
        let a = self.1.lock().unwrap().clone();
        Box::pin(async move { Some(a) })
    }
}

const ACTIVE: &str = r#"{ "userActive": true, "strain": [] }"#;
const AWAY: &str = r#"{ "userActive": false, "strain": [] }"#;

fn watched(name: &str) -> (std::path::PathBuf, Arc<Watched>, Arc<Mutex<f64>>, Arc<Tasks>) {
    let dir = std::env::temp_dir().join(format!("nekko-automation-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let host = Arc::new(Watched(Fake::default(), Mutex::new(serde_json::from_str(ACTIVE).unwrap())));
    *host.0.settings.lock().unwrap() = json!({ "providers": [
        { "id": "engine", "kind": "llamacpp", "baseUrl": "http://127.0.0.1:11500/v1", "enabled": true },
        { "id": "cloud", "kind": "openai", "baseUrl": "https://api.openai.com/v1", "enabled": true },
    ]});
    let now = Arc::new(Mutex::new(1_000.0));
    let clock = now.clone();
    let svc = Tasks::new(&dir, host.clone(), Arc::new(move || *clock.lock().unwrap()), Arc::new(|| "t1".to_string()));
    (dir, host, now, svc)
}

async fn nightly(svc: &Arc<Tasks>, provider: &str) {
    let input = json!({ "title": "Nightly", "kind": "recurring", "prompt": "Summarize", "intervalMs": 3_600_000, "providerId": provider, "modelId": "m1" });
    svc.create(&input).await.unwrap();
}

#[tokio::test]
async fn a_local_task_waits_while_the_user_is_active_and_runs_once_they_are_away() {
    let (dir, host, now, svc) = watched("idle-gate");
    nightly(&svc, "engine").await;
    svc.fire_if_due("t1", 1_000.0).await;
    assert!(host.0.turns.lock().unwrap().is_empty(), "held while the user is active");
    assert_eq!(svc.list()[0]["waitingSince"], json!(1000));
    // Held: the scheduler does not pick it again until the next tick.
    assert!(svc.due(1_001.0).is_empty());
    let next_look = 1_000.0 + tasks::TICK.as_millis() as f64;
    assert_eq!(svc.due(next_look), vec!["t1".to_string()]);

    *host.1.lock().unwrap() = serde_json::from_str(AWAY).unwrap();
    *now.lock().unwrap() = next_look;
    svc.fire_if_due("t1", next_look).await;
    assert_eq!(host.0.turns.lock().unwrap().len(), 1, "runs once the user is away");
    assert_eq!(host.0.turns.lock().unwrap()[0]["background"], json!("idle"), "and steps aside if they return");
    let t = &svc.list()[0];
    assert!(t.get("waitingSince").is_none() && t.get("lastRunLowPriority").is_none(), "{t}");
    let _ = std::fs::remove_dir_all(&dir);
}

/// A turn the host refused after taking the call (a plan that may not run unattended, a
/// provider that is down) must not read as an empty success, or as the last run's answer.
#[tokio::test]
async fn a_failed_turn_says_why_and_a_repeating_task_tries_again() {
    let (dir, host, now, svc) = watched("turn-error");
    nightly(&svc, "cloud").await;
    host.0.replies.lock().unwrap().extend([
        json!({ "reply": "All clear" }),
        json!({ "turnError": "This plan cannot run unattended." }),
        json!({ "reply": "Clear again" }),
    ]);
    svc.fire_if_due("t1", 1_000.0).await;
    assert_eq!(svc.list()[0]["lastResult"], json!("All clear"));
    let mut at = svc.list()[0]["nextRunAt"].as_f64().unwrap();
    *now.lock().unwrap() = at;
    svc.fire_if_due("t1", at).await;
    let t = &svc.list()[0];
    assert_eq!(t["lastResult"], json!("Run failed: This plan cannot run unattended."));
    assert_eq!(t["status"], json!("active"));
    at += 3_600_000.0;
    assert_eq!(t["nextRunAt"].as_f64(), Some(at), "one failure does not end it");
    *now.lock().unwrap() = at;
    svc.fire_if_due("t1", at).await;
    assert_eq!(svc.list()[0]["lastResult"], json!("Clear again"));
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_one_time_task_whose_turn_failed_ends_as_an_error() {
    let (dir, host, _, svc) = watched("turn-error-once");
    let input = json!({ "title": "Once", "kind": "scheduled", "prompt": "Go", "runAt": 1_000, "providerId": "cloud", "modelId": "m1" });
    svc.create(&input).await.unwrap();
    host.0.replies.lock().unwrap().push_back(json!({ "turnError": "Offline." }));
    svc.fire_if_due("t1", 1_000.0).await;
    let t = &svc.list()[0];
    assert_eq!((&t["status"], &t["lastResult"]), (&json!("error"), &json!("Run failed: Offline.")));
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_task_kept_waiting_past_the_cap_runs_in_low_priority() {
    let (dir, host, now, svc) = watched("idle-cap");
    nightly(&svc, "engine").await;
    let late = 1_000.0 + nekko_automation::run_policy::WAIT_CAP_MS;
    *now.lock().unwrap() = late;
    svc.fire_if_due("t1", late).await;
    assert_eq!(host.0.turns.lock().unwrap().len(), 1);
    let t = &svc.list()[0];
    assert_eq!(t["lastRunLowPriority"], json!(true));
    assert_eq!(t["lastRunWaitedMs"], json!(7_200_000), "two hours");
    assert_eq!(host.0.turns.lock().unwrap()[0]["background"], json!("lowPriority"));
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn cloud_tasks_and_run_now_do_not_wait() {
    let (dir, host, _now, svc) = watched("idle-cloud");
    nightly(&svc, "cloud").await;
    svc.fire_if_due("t1", 1_000.0).await;
    assert_eq!(host.0.turns.lock().unwrap().len(), 1, "a cloud model does not load this machine");
    assert!(host.0.turns.lock().unwrap()[0].get("background").is_none(), "and never steps aside");
    // A local task the person runs by hand goes at once.
    svc.update("t1", &json!({ "providerId": "engine" })).unwrap();
    svc.fire("t1").await;
    assert_eq!(host.0.turns.lock().unwrap().len(), 2);
    assert!(host.0.turns.lock().unwrap()[1].get("background").is_none(), "a person's run does not step aside");
    // Its own policy wins over the default.
    svc.update("t1", &json!({ "runPolicy": "lowPriority", "nextRunAt": 1_000 })).unwrap();
    svc.fire_if_due("t1", 1_000.0).await;
    assert_eq!(host.0.turns.lock().unwrap().len(), 3);
    assert_eq!(svc.list()[0]["lastRunLowPriority"], json!(true));
    let _ = std::fs::remove_dir_all(&dir);
}

/// A fake engine that also lists chat summaries, for a digest task.
struct Digesting(Fake, Vec<Value>);

impl TaskHost for Digesting {
    fn settings(&self) -> BoxFut<'_, Value> {
        self.0.settings()
    }
    fn create_session(
        &self,
        workspace_id: Option<Value>,
        fields: Vec<(&'static str, Value)>,
    ) -> BoxFut<'_, Result<String, String>> {
        self.0.create_session(workspace_id, fields)
    }
    fn get_session(&self, id: &str) -> Option<Value> {
        self.0.get_session(id)
    }
    fn delete_session(&self, id: &str) -> BoxFut<'_, ()> {
        self.0.delete_session(id)
    }
    fn send_chat(&self, opts: Value) -> BoxFut<'_, Result<Option<String>, String>> {
        self.0.send_chat(opts)
    }
    fn notify(&self, list: &Value) {
        self.0.notify(list)
    }
    fn chat_summaries(&self) -> BoxFut<'_, Vec<Value>> {
        let s = self.1.clone();
        Box::pin(async move { s })
    }
}

#[tokio::test]
async fn a_digest_task_writes_each_summary_in_its_own_chat_from_the_periods_activity() {
    const DAY: f64 = 86_400_000.0;
    let dir = std::env::temp_dir().join(format!("nekko-automation-digest-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let summaries = vec![
        json!({ "id": "a", "title": "Fix the login bug", "createdAt": 9.5 * DAY, "updatedAt": 9.9 * DAY }),
        json!({ "id": "b", "title": "Last week", "updatedAt": 5.0 * DAY }),
        json!({ "id": "c", "title": "Yesterday's summary", "taskId": "t1", "updatedAt": 9.2 * DAY }),
    ];
    let host = Arc::new(Digesting(Fake::default(), summaries));
    *host.0.settings.lock().unwrap() = json!({});
    let now = Arc::new(Mutex::new(10.0 * DAY));
    let clock = now.clone();
    let svc = Tasks::new(&dir, host.clone(), Arc::new(move || *clock.lock().unwrap()), Arc::new(|| "t1".to_string()));
    let input = json!({ "title": "What I did today", "kind": "recurring", "prompt": "Summarize my day.", "intervalMs": 86_400_000,
        "digestMs": 86_400_000, "system": "whatIDid", "providerId": "p1", "modelId": "m1", "bogus": 1 });
    svc.create(&input).await.unwrap();
    let t = &svc.list()[0];
    assert_eq!((t["system"].clone(), t["digestMs"].clone()), (json!("whatIDid"), json!(86_400_000)));
    assert!(t.get("bogus").is_none());

    svc.fire("t1").await;
    let first = host.0.turns.lock().unwrap()[0].clone();
    let text = first["text"].as_str().unwrap();
    assert!(text.starts_with("Summarize my day.\n\nActivity from"), "{text}");
    assert!(text.contains("### Fix the login bug (new)"), "{text}");
    assert!(!text.contains("Last week") && !text.contains("Yesterday's summary"), "{text}");
    // The chat made with the task was empty, so the first run used it.
    assert_eq!(first["sessionId"], json!("s_1"));

    *now.lock().unwrap() = 11.0 * DAY;
    svc.fire("t1").await;
    let second = host.0.turns.lock().unwrap()[1].clone();
    assert_eq!(second["sessionId"], json!("s_2"), "a fresh chat each run");
    assert!(second["text"].as_str().unwrap().ends_with("(No activity in this period.)"));
    assert_eq!(svc.list()[0]["lastSessionId"], json!("s_2"));
    let titled =
        host.0.log.lock().unwrap().iter().filter_map(|e| e["title"].as_str().map(String::from)).collect::<Vec<_>>();
    assert!(titled.last().unwrap().starts_with("What I did today · "), "{titled:?}");
    let _ = std::fs::remove_dir_all(&dir);
}
