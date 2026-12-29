//! The Rust workflow engine against the TS one.
//!
//! `golden/workflow-rules.json` and `golden/workflows.json` are a frozen
//! record of the deleted TS engine (edit them by hand per
//! docs/runbooks/golden-fixtures.md). The rules
//! must give the same answers; the engine, driven through the same operations
//! against a fake daemon that behaves like the TS test's mocks, must leave the
//! same files and make the same chats, turns, shell calls and actions.
//! The fixtures are frozen (the TS writer is gone); `workflows.json`'s run
//! chats were edited by hand to add `unattended` and `workflowRunId` (#681).
//! The tests after the golden one cover model choice and run safety directly.

use nekko_automation::workflow_rules as rules;
use nekko_automation::workflows::{BoxFut, ShellResult, WorkflowHost, Workflows};
use serde_json::{Map, Value, json};
use std::collections::{HashMap, VecDeque};
use std::path::Path;
use std::sync::{Arc, Mutex};

fn golden(name: &str) -> Value {
    let p = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests").join("golden").join(name);
    serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap()
}

fn same(got: &Value, want: &Value, what: &str) {
    assert_eq!(nekko_js::stringify(got), nekko_js::stringify(want), "{what}");
}

fn opt(v: Option<f64>) -> Value {
    v.map_or(Value::Null, nekko_automation::json::num)
}

#[test]
fn cron_schedules_and_matching_follow_the_shared_rules() {
    let g = golden("workflow-rules.json");
    let cron = g["cron"].as_array().unwrap();
    assert!(cron.len() > 200);
    for c in cron {
        let zone: chrono_tz::Tz = c["tz"].as_str().unwrap().parse().unwrap();
        let expr = c["expr"].as_str().unwrap();
        assert_eq!(rules::is_valid_cron(expr), c["valid"].as_bool().unwrap(), "{expr}");
        let got = rules::next_cron_run(&zone, expr, c["from"].as_f64().unwrap());
        same(&opt(got), &c["next"], &format!("{expr} in {} from {}", c["tz"], c["from"]));
    }
    for c in g["scheduled"].as_array().unwrap() {
        let got = rules::next_scheduled_run(&chrono_tz::UTC, &c["workflow"], c["from"].as_f64().unwrap());
        same(&opt(got), &c["next"], &format!("{}", c["workflow"]["triggers"]));
    }
    let list = g["list"].as_array().unwrap();
    for m in g["matches"].as_array().unwrap() {
        let e = &m["event"];
        let got: Vec<Value> = rules::match_workflows(list, e).iter().map(|w| w["id"].clone()).collect();
        same(&json!(got), &m["matched"], &format!("matched {e}"));
        let accepts: Vec<Vec<bool>> = list
            .iter()
            .map(|w| w["triggers"].as_array().unwrap().iter().map(|t| rules::trigger_accepts(w, t, e)).collect())
            .collect();
        same(&json!(accepts), &m["accepts"], &format!("accepts {e}"));
    }
    for c in g["contexts"].as_array().unwrap() {
        assert_eq!(rules::event_context(&c["event"]), c["context"].as_str().unwrap());
    }
    for c in g["outcomes"].as_array().unwrap() {
        assert_eq!(rules::read_step_outcome(c["text"].as_str().unwrap()), c["outcome"].as_str().unwrap());
    }
    for c in g["slugs"].as_array().unwrap() {
        assert_eq!(rules::slugify(c["name"].as_str().unwrap()), c["slug"].as_str().unwrap(), "{}", c["name"]);
    }
    for c in g["commands"].as_array().unwrap() {
        assert_eq!(rules::cli_command(&c["workflow"], Some(&c["trigger"])), c["command"].as_str().unwrap());
    }
    for c in g["branches"].as_array().unwrap() {
        let patterns = (!c["patterns"].is_null()).then(|| &c["patterns"]);
        assert_eq!(
            rules::branch_matches(c["branch"].as_str().unwrap(), patterns),
            c["matches"].as_bool().unwrap(),
            "{c}"
        );
    }
    assert_eq!(rules::step_outcome_instruction(true), g["instructions"][0].as_str().unwrap());
    assert_eq!(rules::step_outcome_instruction(false), g["instructions"][1].as_str().unwrap());
    for a in g["actions"].as_array().unwrap() {
        assert_eq!(nekko_automation::templates::find_action(a["op"].as_str().unwrap()), Some(a["connector"].as_str()));
    }
}

/// A chat's title and its other saved fields.
type SavedChat = (Value, Map<String, Value>);

#[derive(Default)]
struct Fake {
    settings: Mutex<Value>,
    sessions: Mutex<HashMap<String, Value>>,
    /// Each chat's saved fields besides id, title, workspace and messages (the TS mock's `rest`).
    fields: Mutex<HashMap<String, SavedChat>>,
    next_session: Mutex<u32>,
    log: Mutex<Vec<Value>>,
    replies: Mutex<VecDeque<Value>>,
    turns: Mutex<Vec<Value>>,
    aborts: Mutex<Vec<String>>,
    shells: Mutex<Vec<Value>>,
    shell_results: Mutex<VecDeque<Value>>,
    actions: Mutex<Vec<Value>>,
    action_results: Mutex<VecDeque<Value>>,
    notices: Mutex<Vec<Value>>,
    now: Mutex<f64>,
    engine: Mutex<Option<std::sync::Weak<Workflows>>>,
    /// The settings each poll got, and what the next polls return (none: no poll).
    polls: Mutex<Vec<Value>>,
    poll_results: Mutex<VecDeque<Value>>,
    /// The next page for one repo, ahead of `poll_results`.
    pages: Mutex<HashMap<String, Value>>,
    /// A repo here never answers its polls.
    stuck: Mutex<Option<String>>,
    /// PR checkouts made (`[folder, number, run]`) and removed, and a refusal to make one.
    checkouts: Mutex<Vec<Value>>,
    removed: Mutex<Vec<Value>>,
    checkout_error: Mutex<Option<String>>,
    /// A synthetic `activity:state`, in place of the OS reading (none: cannot tell).
    activity: Mutex<Option<Value>>,
    /// When set, each shell step waits here for a permit before it finishes.
    hold: Mutex<Option<Arc<tokio::sync::Semaphore>>>,
}

impl WorkflowHost for Fake {
    fn settings(&self) -> BoxFut<'_, Value> {
        let s = self.settings.lock().unwrap().clone();
        Box::pin(async move { s })
    }
    fn create_session(
        &self,
        ws: Option<Value>,
        fields: Vec<(&'static str, Value)>,
    ) -> BoxFut<'_, Result<String, String>> {
        let id = {
            let mut n = self.next_session.lock().unwrap();
            *n += 1;
            format!("s_{n}")
        };
        self.log.lock().unwrap().push(json!({ "create": ws.unwrap_or(Value::Null), "id": id }));
        let (mut title, mut rest) = (Value::Null, Map::new());
        for (k, v) in fields {
            if k == "title" {
                title = v;
            } else {
                rest.insert(k.into(), v);
            }
        }
        self.log.lock().unwrap().push(json!({ "save": id, "title": title, "fields": rest }));
        self.fields.lock().unwrap().insert(id.clone(), (title, rest));
        self.sessions.lock().unwrap().insert(id.clone(), json!({ "id": id, "messages": [] }));
        Box::pin(async move { Ok(id) })
    }
    fn get_session(&self, id: &str) -> Option<Value> {
        self.sessions.lock().unwrap().get(id).cloned()
    }
    fn update_session(&self, id: &str, fields: Vec<(&'static str, Value)>) -> BoxFut<'_, Result<(), String>> {
        let mut all = self.fields.lock().unwrap();
        if let Some((title, rest)) = all.get_mut(id) {
            for (k, v) in fields {
                rest.insert(k.into(), v);
            }
            self.log.lock().unwrap().push(json!({ "save": id, "title": title, "fields": rest }));
        }
        Box::pin(async { Ok(()) })
    }
    fn delete_session(&self, id: &str) -> BoxFut<'_, ()> {
        self.log.lock().unwrap().push(json!({ "delete": id }));
        self.sessions.lock().unwrap().remove(id);
        Box::pin(async {})
    }
    fn send_chat(&self, opts: Value) -> BoxFut<'_, Result<Option<String>, String>> {
        self.turns.lock().unwrap().push(opts.clone());
        let next = self.replies.lock().unwrap().pop_front().unwrap_or(json!({ "reply": "" }));
        if next["cancel"] == json!(true) {
            let engine = self.engine.lock().unwrap().clone().and_then(|w| w.upgrade());
            if let Some(engine) = engine
                && let Some(running) = engine.runs(None).into_iter().find(|r| r["status"] == "running")
            {
                engine.cancel(running["id"].as_str().unwrap());
            }
        }
        let result = if let Some(t) = next["throws"].as_str() {
            Err(t.to_string())
        } else {
            let sid = opts["sessionId"].as_str().unwrap();
            if let Some(s) = self.sessions.lock().unwrap().get_mut(sid) {
                let m = s["messages"].as_array_mut().unwrap();
                m.push(json!({ "role": "user", "content": opts["text"] }));
                m.push(json!({ "role": "assistant", "content": next.get("reply").cloned().unwrap_or(json!("")) }));
            }
            Ok(next["event"].as_str().map(str::to_string))
        };
        Box::pin(async move { result })
    }
    fn abort_chat(&self, id: &str) {
        self.aborts.lock().unwrap().push(id.to_string());
    }
    fn skill_defs(&self) -> BoxFut<'_, Vec<Value>> {
        Box::pin(async {
            vec![
                json!({ "id": "review", "name": "Code Review", "template": "  Review the diff.  " }),
                json!({ "id": "empty", "name": "Empty", "template": "   " }),
                json!({ "id": "nyaa:cr", "name": "nyaa:cr", "source": "plugin", "pluginRoot": "/plugins/nyaa/1.0.0",
                    "origin": { "dir": "/plugins/nyaa/1.0.0" },
                    "template": "Review PR $ARGUMENTS with ${CLAUDE_PLUGIN_ROOT}/skills/nyaa/references/rules.md.",
                    "allowedTools": ["Bash(gh:*)", "Bash(git:*)", "Bash(pnpm:*)", "Read", "Grep", "Glob"] }),
            ]
        })
    }
    fn run_action(&self, op: &str, config: Option<Value>, params: Value, ctx: Value) -> BoxFut<'_, Value> {
        self.actions
            .lock()
            .unwrap()
            .push(json!({ "op": op, "config": config.unwrap_or(Value::Null), "params": params, "ctx": ctx }));
        let r = self.action_results.lock().unwrap().pop_front().unwrap_or(json!({ "output": "ok" }));
        Box::pin(async move { r })
    }
    fn run_shell(&self, cmd: &str, cwd: &str, timeout_ms: f64) -> BoxFut<'_, ShellResult> {
        self.shells
            .lock()
            .unwrap()
            .push(json!({ "cmd": cmd, "cwd": cwd, "timeout": nekko_automation::json::num(timeout_ms) }));
        let r = self.shell_results.lock().unwrap().pop_front().unwrap_or(json!({}));
        let s = |k: &str| r.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let res = ShellResult {
            stdout: s("stdout"),
            stderr: s("stderr"),
            error: r.get("error").and_then(Value::as_str).map(str::to_string),
            killed: r.get("killed") == Some(&json!(true)),
        };
        let hold = self.hold.lock().unwrap().clone();
        Box::pin(async move {
            if let Some(gate) = hold {
                gate.acquire().await.unwrap().forget();
            }
            res
        })
    }
    fn poll(&self, _: &str, _: &str, settings: Value, cursor: f64) -> BoxFut<'_, Option<Result<Value, String>>> {
        let repo = settings["repo"].as_str().unwrap_or("").to_string();
        let stuck = self.stuck.lock().unwrap().as_ref() == Some(&repo);
        let page = self.pages.lock().unwrap().remove(&repo);
        let next = page.or_else(|| self.poll_results.lock().unwrap().pop_front());
        if next.is_some() || stuck {
            self.polls.lock().unwrap().push(json!({ "settings": settings, "cursor": cursor }));
        }
        Box::pin(async move {
            if stuck {
                std::future::pending::<()>().await;
            }
            next.map(Ok)
        })
    }
    fn notify(&self, snapshot: &Value) {
        self.notices.lock().unwrap().push(snapshot.clone());
    }
    fn next_run(&self, wf: &Value, from: f64) -> Option<f64> {
        rules::next_scheduled_run(&chrono_tz::UTC, wf, from)
    }
    fn activity(&self, _idle_after_secs: f64) -> BoxFut<'_, Option<Value>> {
        let a = self.activity.lock().unwrap().clone();
        Box::pin(async move { a })
    }
    fn resolve_path(&self, root: &str, rel: &str) -> String {
        if rel.starts_with('/') { rel.to_string() } else { format!("{root}/{rel}") }
    }
    fn pr_checkout(&self, folder: &str, number: &str, run_id: &str) -> BoxFut<'_, Result<Value, String>> {
        self.checkouts.lock().unwrap().push(json!([folder, number, run_id]));
        let r = match self.checkout_error.lock().unwrap().clone() {
            Some(e) => Err(e),
            None => Ok(
                json!({ "path": format!("/checkouts/{run_id}"), "root": format!("/checkouts/{run_id}"), "sourceRoot": folder }),
            ),
        };
        Box::pin(async move { r })
    }
    fn remove_pr_checkout(&self, checkout: &Value) -> BoxFut<'_, ()> {
        self.removed.lock().unwrap().push(checkout.clone());
        Box::pin(async {})
    }
}

#[tokio::test]
async fn the_engine_leaves_the_same_files_and_side_effects() {
    let g = golden("workflows.json");
    let dir = std::env::temp_dir().join(format!("nekko-automation-workflows-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let fake = Arc::new(Fake::default());
    *fake.settings.lock().unwrap() = g["settings"].clone();
    *fake.now.lock().unwrap() = g["start"].as_f64().unwrap();
    let uuid = Arc::new(Mutex::new(0u32));
    let clock = fake.clone();
    let engine = Workflows::new(
        &dir,
        fake.clone(),
        Arc::new(move || *clock.now.lock().unwrap()),
        Arc::new(move || {
            let mut n = uuid.lock().unwrap();
            *n += 1;
            format!("id-{:03}", *n)
        }),
    );
    *fake.engine.lock().unwrap() = Some(Arc::downgrade(&engine));
    let ops = g["ops"].as_array().unwrap();
    for (i, op) in ops.iter().enumerate() {
        let name = op["op"].as_str().unwrap();
        *fake.now.lock().unwrap() = op["now"].as_f64().unwrap();
        *fake.replies.lock().unwrap() = op["replies"].as_array().unwrap().iter().cloned().collect();
        *fake.shell_results.lock().unwrap() = op["shells"].as_array().unwrap().iter().cloned().collect();
        *fake.action_results.lock().unwrap() = op["actions"].as_array().unwrap().iter().cloned().collect();
        let mark = (
            fake.notices.lock().unwrap().len(),
            fake.log.lock().unwrap().len(),
            fake.turns.lock().unwrap().len(),
            fake.aborts.lock().unwrap().len(),
            fake.shells.lock().unwrap().len(),
            fake.actions.lock().unwrap().len(),
        );
        let args = op["args"].as_array().unwrap();
        let a = |k: usize| args[k].as_str().unwrap_or("").to_string();
        let result = match name {
            "snapshot" => engine.snapshot(),
            "create" => engine.create(&args[0]).await.unwrap(),
            "update" => engine.update(&a(0), &args[1]).unwrap_or(Value::Null),
            "delete" => {
                engine.delete(&a(0)).await;
                Value::Null
            }
            "duplicate" => engine.duplicate(&a(0)).await.unwrap().unwrap_or(Value::Null),
            "run" => engine.run(&a(0)).await.unwrap_or(Value::Null),
            "cancel" => {
                engine.cancel(&a(0));
                Value::Null
            }
            "runs" => Value::Array(engine.runs(Some(&a(0)))),
            "event" => Value::Array(engine.dispatch_event(&args[0]).await),
            "webhook" => match engine.dispatch_webhook(&a(0), &a(1), &args[2]).await {
                Ok(v) => Value::Array(v),
                Err(e) => json!({ "thrown": e, "code": "WEBHOOK_UNAUTHORIZED" }),
            },
            "tick" => {
                for id in engine.due(op["now"].as_f64().unwrap()) {
                    engine.dispatch_scheduled(&id).await;
                }
                Value::Null
            }
            "reconcile" => {
                engine.reconcile();
                Value::Null
            }
            "settings" => {
                if let (Value::Object(s), Value::Object(patch)) = (&mut *fake.settings.lock().unwrap(), &args[0]) {
                    for (k, v) in patch {
                        s.insert(k.clone(), v.clone());
                    }
                }
                Value::Null
            }
            "file" => {
                let f = op["file"].as_array().unwrap();
                std::fs::write(dir.join(f[0].as_str().unwrap()), f[1].as_str().unwrap()).unwrap();
                Value::Null
            }
            other => panic!("unknown op {other}"),
        };
        let what = |k: &str| format!("op {i} {name} {k}");
        same(&result, &op["result"], &what("result"));
        let read = |f: &str| std::fs::read_to_string(dir.join(f)).ok();
        assert_eq!(read("workflows.json").as_deref(), op["workflowsFile"].as_str(), "{}", what("workflows.json"));
        assert_eq!(read("workflow-runs.json").as_deref(), op["runsFile"].as_str(), "{}", what("workflow-runs.json"));
        let notices = fake.notices.lock().unwrap()[mark.0..].to_vec();
        assert_eq!(notices.len() as u64, op["noticeCount"].as_u64().unwrap(), "{}", what("notice count"));
        if let Some(last) = notices.last() {
            same(last, &op["lastNotice"], &what("last notice"));
        }
        same(&json!(fake.log.lock().unwrap()[mark.1..]), &op["sessions"], &what("chats"));
        same(&json!(fake.turns.lock().unwrap()[mark.2..]), &op["turns"], &what("turns"));
        same(&json!(fake.aborts.lock().unwrap()[mark.3..]), &op["aborts"], &what("aborts"));
        same(&json!(fake.shells.lock().unwrap()[mark.4..]), &op["shellCalls"], &what("shell calls"));
        same(&json!(fake.actions.lock().unwrap()[mark.5..]), &op["actionCalls"], &what("actions"));
    }
    for d in g["described"].as_array().unwrap() {
        assert_eq!(rules::describe_event(&d["event"]), d["label"].as_str().unwrap(), "{}", d["event"]);
    }
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn an_armed_cursor_holds_until_the_first_event() {
    // A failed-run poll returns no state, and its cursor only moves with an
    // event: the arming time must be kept, or every poll re-arms at "now" and
    // a run failing between two polls is never seen.
    let dir = std::env::temp_dir().join(format!("nekko-automation-armed-cursor-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let fake = Arc::new(Fake::default());
    *fake.settings.lock().unwrap() = json!({ "connectors": [{ "kind": "github", "connected": true, "token": "t" }] });
    *fake.now.lock().unwrap() = 1_000_000.0;
    let clock = fake.clone();
    let engine = Workflows::new(
        &dir,
        fake.clone(),
        Arc::new(move || *clock.now.lock().unwrap()),
        Arc::new(|| "id-1".to_string()),
    );
    engine
        .create(&json!({
            "name": "Diagnose",
            "steps": [{ "id": "s", "name": "S", "kind": "prompt", "run": "x" }],
            "triggers": [{ "id": "t1", "kind": "connector", "connector": "github", "repo": "o/r", "event": "workflow_run_failed", "pollIntervalMs": 120_000 }],
        }))
        .await
        .unwrap();
    fake.poll_results.lock().unwrap().push_back(json!({ "events": [], "nextCursor": 1_000_000 }));
    engine.tick_listeners().await;
    let file: Value =
        serde_json::from_str(&std::fs::read_to_string(dir.join("workflow-cursors.json")).unwrap()).unwrap();
    assert_eq!(file["cursors"]["t1"]["lastCursor"], 1_000_000);

    // Two minutes later, from a fresh engine (a restart), the poll still asks from the arming time.
    drop(engine);
    *fake.now.lock().unwrap() = 1_120_001.0;
    let clock = fake.clone();
    let engine = Workflows::new(
        &dir,
        fake.clone(),
        Arc::new(move || *clock.now.lock().unwrap()),
        Arc::new(|| "id-1".to_string()),
    );
    fake.poll_results.lock().unwrap().push_back(json!({ "events": [], "nextCursor": 1_000_000 }));
    engine.tick_listeners().await;
    assert_eq!(fake.polls.lock().unwrap()[1]["cursor"], 1_000_000.0);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_poll_state_is_kept_in_the_cursor_record_across_restarts() {
    let dir = std::env::temp_dir().join(format!("nekko-automation-poll-state-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let fake = Arc::new(Fake::default());
    *fake.settings.lock().unwrap() = json!({ "connectors": [{ "kind": "github", "connected": true, "token": "t" }] });
    *fake.now.lock().unwrap() = 1_000_000.0;
    let start = |fake: &Arc<Fake>| {
        let clock = fake.clone();
        Workflows::new(
            &dir,
            fake.clone(),
            Arc::new(move || *clock.now.lock().unwrap()),
            Arc::new(|| "id-1".to_string()),
        )
    };
    let engine = start(&fake);
    engine
        .create(&json!({
            "name": "Review PRs",
            "steps": [{ "id": "s", "name": "S", "kind": "prompt", "run": "Review {{trigger.number}}" }],
            "triggers": [{ "id": "t1", "kind": "connector", "connector": "github", "repo": "o/r", "event": "pr_opened", "includeDrafts": true }],
        }))
        .await
        .unwrap();
    // Arming: the poll returns its state and no events.
    fake.poll_results
        .lock()
        .unwrap()
        .push_back(json!({ "events": [], "nextCursor": 1_000_000, "pollState": { "prHeads": { "1": "a" } } }));
    engine.tick_listeners().await;
    let first = fake.polls.lock().unwrap()[0].clone();
    assert_eq!(first["settings"]["includeDrafts"], true);
    assert!(first["settings"].get("pollState").is_none());
    let file: Value =
        serde_json::from_str(&std::fs::read_to_string(dir.join("workflow-cursors.json")).unwrap()).unwrap();
    assert_eq!(file["version"], 1);
    assert_eq!(file["cursors"]["t1"]["lastCursor"], 1_000_000);
    assert_eq!(file["cursors"]["t1"]["pollState"], json!({ "prHeads": { "1": "a" } }));

    // A restart reads the state back and hands it to the next poll.
    drop(engine);
    let engine = start(&fake);
    *fake.now.lock().unwrap() = 2_000_000.0;
    fake.poll_results
        .lock()
        .unwrap()
        .push_back(json!({ "events": [], "nextCursor": 1_000_000, "pollState": { "prHeads": { "1": "a" } } }));
    engine.tick_listeners().await;
    assert_eq!(fake.polls.lock().unwrap()[1]["settings"]["pollState"], json!({ "prHeads": { "1": "a" } }));
    let _ = std::fs::remove_dir_all(&dir);
}

/// A fresh engine over the fake, with the given settings, in its own folder.
fn engine_with(name: &str, settings: Value) -> (Arc<Workflows>, Arc<Fake>, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("nekko-automation-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let fake = Arc::new(Fake::default());
    *fake.settings.lock().unwrap() = settings;
    *fake.now.lock().unwrap() = 1_000.0;
    let n = Arc::new(Mutex::new(0u32));
    let engine = Workflows::new(
        &dir,
        fake.clone(),
        Arc::new(|| 1_000.0),
        Arc::new(move || {
            let mut n = n.lock().unwrap();
            *n += 1;
            format!("id-{n}")
        }),
    );
    (engine, fake, dir)
}

fn local_settings() -> Value {
    json!({
        "workspaces": [{ "id": "w", "path": "/work" }],
        "defaultProviderId": "cloud", "defaultModelId": "claude",
        "providers": [
            { "id": "cloud", "kind": "anthropic", "label": "Cloud", "baseUrl": "https://api.anthropic.com", "enabled": true },
            { "id": "local", "kind": "llamacpp", "label": "Local", "baseUrl": "http://127.0.0.1:8080/v1", "enabled": true },
            { "id": "lan", "kind": "ollama", "label": "LAN box", "baseUrl": "http://10.0.0.5:11434", "enabled": true },
        ],
        "connectors": [{ "kind": "slack", "connected": true, "token": "x" }],
    })
}

fn prompt_step(id: &str, extra: Value) -> Value {
    let mut s = json!({ "id": id, "name": id, "kind": "prompt", "run": "do it" });
    for (k, v) in extra.as_object().unwrap() {
        s[k] = v.clone();
    }
    s
}

#[tokio::test]
async fn a_local_only_workflow_refuses_cloud_models_without_falling_back() {
    let (engine, fake, dir) = engine_with("local-only", local_settings());
    // The global default is cloud: refused, not used.
    let wf = engine
        .create(&json!({ "name": "L", "localModelOnly": true, "steps": [prompt_step("a", json!({}))] }))
        .await
        .unwrap();
    let run = engine.run(wf["id"].as_str().unwrap()).await.unwrap();
    assert_eq!(run["status"], "failure");
    assert!(
        run["message"].as_str().unwrap().contains("This workflow uses local models only; Cloud is not local."),
        "{run}"
    );
    // A step override to cloud, and a local kind on a LAN address, are refused too.
    let wf = engine
        .create(&json!({ "name": "L2", "localModelOnly": true, "providerId": "local", "modelId": "m",
            "steps": [prompt_step("a", json!({ "providerId": "cloud", "modelId": "claude" }))] }))
        .await
        .unwrap();
    assert!(
        engine.run(wf["id"].as_str().unwrap()).await.unwrap()["message"]
            .as_str()
            .unwrap()
            .contains("Cloud is not local.")
    );
    let wf = engine
        .create(&json!({ "name": "L3", "localModelOnly": true, "providerId": "lan", "modelId": "m", "steps": [prompt_step("a", json!({}))] }))
        .await
        .unwrap();
    assert!(
        engine.run(wf["id"].as_str().unwrap()).await.unwrap()["message"]
            .as_str()
            .unwrap()
            .contains("LAN box is not local.")
    );
    assert!(fake.turns.lock().unwrap().is_empty(), "no turn reached any model");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_local_only_run_is_offline_and_still_runs_action_steps() {
    let (engine, fake, dir) = engine_with("local-actions", local_settings());
    fake.replies.lock().unwrap().push_back(json!({ "reply": "diagnosis ⟦PASS⟧" }));
    let wf = engine
        .create(&json!({ "name": "L4", "localModelOnly": true, "toolAccess": "read", "providerId": "local", "modelId": "m",
            "steps": [prompt_step("a", json!({})),
                { "id": "post", "name": "Post", "kind": "action", "run": "slack.postMessage", "params": { "channel": "#ci", "text": "{{steps.a.output}}" } }] }))
        .await
        .unwrap();
    let run = engine.run(wf["id"].as_str().unwrap()).await.unwrap();
    assert_eq!(run["status"], "success", "{run}");
    assert_eq!(fake.turns.lock().unwrap()[0]["providerId"], "local");
    assert_eq!(fake.actions.lock().unwrap()[0]["op"], "slack.postMessage");
    // The outcome token routes the step; it is not part of what gets posted.
    assert_eq!(fake.actions.lock().unwrap()[0]["params"]["text"], "diagnosis");
    let saved = fake.log.lock().unwrap().iter().find(|e| e.get("save").is_some()).cloned().unwrap();
    let fields = &saved["fields"];
    assert_eq!(fields["unattended"], true);
    assert_eq!(fields["workflowRunId"], run["id"]);
    assert_eq!(fields["offline"], true);
    assert_eq!(fields["toolAccess"], "read");
    let off: Vec<&str> = fields["disabledTools"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
    assert!(off.contains(&"write_file") && off.contains(&"bash") && !off.contains(&"read_file"), "{off:?}");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn an_allowlist_workflow_sets_each_steps_tools_before_it_runs() {
    let (engine, fake, dir) = engine_with("allowlist", local_settings());
    fake.replies.lock().unwrap().extend([json!({ "reply": "a" }), json!({ "reply": "b" })]);
    let wf = engine
        .create(&json!({ "name": "A", "toolAccess": "allowlist", "providerId": "local", "modelId": "m",
            "steps": [prompt_step("a", json!({ "allowedTools": ["Read", "Bash(gh:*)"] })), prompt_step("b", json!({}))] }))
        .await
        .unwrap();
    engine.run(wf["id"].as_str().unwrap()).await.unwrap();
    let saves: Vec<Value> = fake.log.lock().unwrap().iter().filter(|e| e.get("save").is_some()).cloned().collect();
    assert_eq!(saves[1]["fields"]["allowedTools"], json!(["Read", "Bash(gh:*)"]));
    let off: Vec<&str> =
        saves[1]["fields"]["disabledTools"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
    assert!(!off.contains(&"read_file") && !off.contains(&"bash") && off.contains(&"write_file"), "{off:?}");
    assert_eq!(saves[2]["fields"]["allowedTools"], json!([]));
    let _ = std::fs::remove_dir_all(&dir);
}

fn pr_event(assoc: &str, fork: bool) -> Value {
    json!({ "kind": "connector", "connector": "github", "event": "pr_opened", "repo": "o/r",
        "payload": { "number": 42, "sha": "abc", "author_association": assoc, "is_fork": fork } })
}

fn review_workflow(extra: Value) -> Value {
    let mut wf = json!({ "name": "Review PRs", "providerId": "local", "modelId": "m", "prCheckout": true,
        "toolAccess": "allowlist",
        "triggers": [{ "id": "t", "kind": "connector", "connector": "github", "event": "pr_opened" }],
        "steps": [{ "id": "review", "name": "Review", "kind": "skill", "run": "nyaa:cr", "args": "{{trigger.number}}" }] });
    for (k, v) in extra.as_object().unwrap() {
        wf[k] = v.clone();
    }
    wf
}

/// Every save of the run's chat, in order.
fn saves(fake: &Fake) -> Vec<Value> {
    fake.log.lock().unwrap().iter().filter(|e| e.get("save").is_some()).map(|e| e["fields"].clone()).collect()
}

#[tokio::test]
async fn an_update_clears_the_settings_it_sends_as_null() {
    let (engine, fake, dir) = engine_with("clear-null", local_settings());
    fake.replies.lock().unwrap().push_back(json!({ "reply": "done" }));
    let wf = engine
        .create(&json!({ "name": "C", "description": "Old", "localModelOnly": true, "toolAccess": "read",
            "prCheckout": true, "providerId": "local", "modelId": "m", "steps": [prompt_step("a", json!({}))] }))
        .await
        .unwrap();
    let id = wf["id"].as_str().unwrap();
    // What the editor sends when every one of them is cleared (JSON has no undefined).
    let wf = engine
        .update(
            id,
            &json!({ "description": null, "localModelOnly": null, "toolAccess": null, "prCheckout": null,
            "providerId": null, "modelId": null }),
        )
        .unwrap();
    for k in ["description", "localModelOnly", "toolAccess", "prCheckout", "providerId", "modelId"] {
        assert!(wf[k].is_null(), "{k}: {wf}");
    }
    // The run reads them as unset: the default model, online, full workspace access.
    assert_eq!(engine.run(id).await.unwrap()["status"], "success");
    let saves = saves(&fake);
    assert!(!saves.is_empty());
    for fields in saves {
        for k in ["providerId", "modelId", "offline", "toolAccess", "disabledTools"] {
            assert!(fields.get(k).is_none(), "{k}: {fields}");
        }
    }
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_skill_step_fills_its_arguments_and_runs_under_its_skills_allowlist() {
    let (engine, fake, dir) = engine_with("skill-args", local_settings());
    fake.replies.lock().unwrap().push_back(json!({ "reply": "LGTM" }));
    let mut wf = review_workflow(json!({ "prCheckout": false }));
    wf["steps"][0]["args"] = json!("42 --strict");
    let wf = engine.create(&wf).await.unwrap();
    let run = engine.run(wf["id"].as_str().unwrap()).await.unwrap();
    assert_eq!(run["status"], "success", "{run}");
    let text = fake.turns.lock().unwrap()[0]["text"].as_str().unwrap().to_string();
    assert!(text.contains("Review PR 42 --strict with /plugins/nyaa/1.0.0/skills/nyaa/references/rules.md."), "{text}");
    assert!(!text.contains("$ARGUMENTS") && !text.contains("${CLAUDE_PLUGIN_ROOT}"), "{text}");
    let last = saves(&fake).last().cloned().unwrap();
    assert_eq!(last["allowedTools"], json!(["Bash(gh:*)", "Bash(git:*)", "Bash(pnpm:*)", "Read", "Grep", "Glob"]));
    assert_eq!(last["readOnlyFolders"], json!(["/plugins/nyaa/1.0.0"]));
    // A step that lists its own tools narrows the skill's.
    let mut wf2 = review_workflow(json!({ "prCheckout": false, "name": "Narrow" }));
    wf2["steps"][0]["allowedTools"] = json!(["Read"]);
    let wf2 = engine.create(&wf2).await.unwrap();
    fake.replies.lock().unwrap().push_back(json!({ "reply": "ok" }));
    engine.run(wf2["id"].as_str().unwrap()).await.unwrap();
    assert_eq!(saves(&fake).last().unwrap()["allowedTools"], json!(["Read"]));
    // No match names the skill it looked for.
    let wf3 = engine
        .create(&json!({ "name": "Missing", "providerId": "local", "modelId": "m",
            "steps": [{ "id": "s", "name": "s", "kind": "skill", "run": "nope:x" }] }))
        .await
        .unwrap();
    let run = engine.run(wf3["id"].as_str().unwrap()).await.unwrap();
    assert!(run["message"].as_str().unwrap().contains("No skill matches \"nope:x\""), "{run}");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_trusted_pr_is_reviewed_in_its_own_checkout_which_is_removed_after() {
    let (engine, fake, dir) = engine_with("pr-trusted", local_settings());
    fake.replies.lock().unwrap().push_back(json!({ "reply": "verdict" }));
    engine.create(&review_workflow(json!({}))).await.unwrap();
    let runs = engine.dispatch_event(&pr_event("MEMBER", false)).await;
    assert_eq!(runs[0]["status"], "success", "{runs:?}");
    let checkouts = fake.checkouts.lock().unwrap().clone();
    assert_eq!(checkouts, vec![json!(["/work", "42", runs[0]["id"]])]);
    let first = saves(&fake)[0].clone();
    assert_eq!(first["gitIsolation"], true);
    assert_eq!(first["gitWorktrees"]["w"]["path"], json!(format!("/checkouts/{}", runs[0]["id"].as_str().unwrap())));
    // Trusted: the skill's tools as they are, package managers included.
    let text = fake.turns.lock().unwrap()[0]["text"].as_str().unwrap().to_string();
    assert!(text.contains("Review PR 42 with"), "{text}");
    assert!(!text.contains("untrusted"), "{text}");
    assert!(saves(&fake).iter().any(|f| f["allowedTools"].to_string().contains("pnpm")));
    assert_eq!(fake.removed.lock().unwrap().len(), 1);
    assert_eq!(saves(&fake).last().unwrap()["gitWorktrees"], json!({}));
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn an_untrusted_pr_never_gets_tools_that_run_its_code() {
    for (name, event, access) in [
        ("fork", pr_event("MEMBER", true), "allowlist"),
        ("outsider", pr_event("CONTRIBUTOR", false), "allowlist"),
        ("workspace-access", pr_event("NONE", false), "workspace"),
    ] {
        let (engine, fake, dir) = engine_with(&format!("pr-untrusted-{name}"), local_settings());
        fake.replies.lock().unwrap().push_back(json!({ "reply": "lint/audit skipped: untrusted PR" }));
        engine.create(&review_workflow(json!({ "toolAccess": access }))).await.unwrap();
        let runs = engine.dispatch_event(&event).await;
        assert_eq!(runs[0]["status"], "success", "{name}: {runs:?}");
        let all = saves(&fake);
        // From the chat's first save on, nothing but reads.
        assert_eq!(all[0]["toolAccess"], "allowlist", "{name}");
        let step = all.iter().rev().find(|f| f.get("readOnlyFolders").is_some()).unwrap();
        assert_eq!(step["toolAccess"], "allowlist", "{name}");
        assert_eq!(step["allowedTools"], json!(["Bash(gh:*)", "Bash(git:*)", "Read", "Grep", "Glob"]), "{name}");
        let off: Vec<&str> = step["disabledTools"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
        assert!(off.contains(&"write_file") && !off.contains(&"bash"), "{name}: {off:?}");
        let text = fake.turns.lock().unwrap()[0]["text"].as_str().unwrap().to_string();
        assert!(text.contains("lint/audit skipped: untrusted PR"), "{name}: {text}");
        assert_eq!(fake.removed.lock().unwrap().len(), 1, "{name}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[tokio::test]
async fn an_untrusted_pr_cannot_bypass_tool_access_with_shell_or_nested_steps() {
    for (name, event) in [
        ("fork", pr_event("MEMBER", true)),
        ("outsider", pr_event("CONTRIBUTOR", false)),
        (
            "missing-trust",
            json!({ "kind": "connector", "connector": "github", "event": "pr_opened",
            "payload": { "number": 42 } }),
        ),
    ] {
        for kind in ["shell", "workflow"] {
            let (engine, fake, dir) = engine_with(&format!("pr-execution-{name}-{kind}"), local_settings());
            let child = engine
                .create(&json!({ "name": "Child", "steps": [
                { "id": "sh", "name": "Shell", "kind": "shell", "run": "echo child" }
            ] }))
                .await
                .unwrap();
            let run_text = if kind == "workflow" { child["id"].as_str().unwrap() } else { "echo parent" };
            engine
                .create(&review_workflow(json!({ "toolAccess": "workspace", "steps": [
                { "id": "bypass", "name": "Bypass", "kind": kind, "run": run_text }
            ] })))
                .await
                .unwrap();
            let runs = engine.dispatch_event(&event).await;
            assert_eq!(runs.len(), 1, "{name}/{kind}: {runs:?}");
            assert_eq!(runs[0]["status"], "failure", "{name}/{kind}: {runs:?}");
            assert!(runs[0]["message"].as_str().unwrap().contains("untrusted PR"), "{runs:?}");
            assert!(fake.shells.lock().unwrap().is_empty(), "{name}/{kind}: no shell may run");
            assert!(fake.turns.lock().unwrap().is_empty(), "{name}/{kind}: no model turn needed");
            assert_eq!(fake.removed.lock().unwrap().len(), 1, "the PR checkout is still removed");
            // No nested run may be created with a fresh, trusted manual context.
            assert!(engine.runs(child["id"].as_str()).is_empty(), "{name}/{kind}");
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
}

#[tokio::test]
async fn trusted_pr_shell_and_nested_steps_still_run() {
    for kind in ["shell", "workflow"] {
        let (engine, fake, dir) = engine_with(&format!("pr-execution-trusted-{kind}"), local_settings());
        let child = engine
            .create(&json!({ "name": "Child", "steps": [
            { "id": "sh", "name": "Shell", "kind": "shell", "run": "echo child" }
        ] }))
            .await
            .unwrap();
        let run_text = if kind == "workflow" { child["id"].as_str().unwrap() } else { "echo parent" };
        engine
            .create(&review_workflow(json!({ "steps": [
            { "id": "allowed", "name": "Allowed", "kind": kind, "run": run_text }
        ] })))
            .await
            .unwrap();
        let runs = engine.dispatch_event(&pr_event("MEMBER", false)).await;
        assert_eq!(runs[0]["status"], "success", "{kind}: {runs:?}");
        assert_eq!(fake.shells.lock().unwrap().len(), 1, "{kind}");
        assert_eq!(fake.removed.lock().unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[tokio::test]
async fn the_checkout_is_removed_when_the_run_fails_or_is_cancelled() {
    let (engine, fake, dir) = engine_with("pr-fail", local_settings());
    *fake.engine.lock().unwrap() = Some(Arc::downgrade(&engine));
    engine.create(&review_workflow(json!({}))).await.unwrap();
    fake.replies.lock().unwrap().push_back(json!({ "throws": "model down" }));
    let runs = engine.dispatch_event(&pr_event("OWNER", false)).await;
    assert_eq!(runs[0]["status"], "failure");
    assert_eq!(fake.removed.lock().unwrap().len(), 1);
    fake.replies.lock().unwrap().push_back(json!({ "cancel": true, "reply": "" }));
    let runs = engine.dispatch_event(&pr_event("OWNER", false)).await;
    assert_eq!(runs[0]["status"], "cancelled");
    assert_eq!(fake.removed.lock().unwrap().len(), 2);
    // A checkout that cannot be made fails the run before any turn.
    *fake.checkout_error.lock().unwrap() = Some("no such ref".into());
    let turns = fake.turns.lock().unwrap().len();
    let runs = engine.dispatch_event(&pr_event("OWNER", false)).await;
    assert_eq!(runs[0]["status"], "failure");
    assert!(runs[0]["message"].as_str().unwrap().contains("could not check out PR #42: no such ref"), "{runs:?}");
    assert_eq!(fake.turns.lock().unwrap().len(), turns);
    assert_eq!(fake.removed.lock().unwrap().len(), 2);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn without_pr_checkout_a_pr_run_uses_the_workspace_as_before() {
    let (engine, fake, dir) = engine_with("pr-off", local_settings());
    fake.replies.lock().unwrap().push_back(json!({ "reply": "ok" }));
    engine.create(&review_workflow(json!({ "prCheckout": false }))).await.unwrap();
    let runs = engine.dispatch_event(&pr_event("NONE", true)).await;
    assert_eq!(runs[0]["status"], "success");
    assert!(fake.checkouts.lock().unwrap().is_empty());
    assert!(saves(&fake)[0].get("gitWorktrees").is_none());
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_local_schedule_waits_for_idle_and_an_event_never_waits() {
    let (engine, fake, dir) = engine_with("idle-gate", local_settings());
    fake.replies.lock().unwrap().extend([json!({ "reply": "one" }), json!({ "reply": "two" })]);
    *fake.activity.lock().unwrap() = Some(json!({ "userActive": true, "strain": [] }));
    let wf = engine
        .create(&json!({ "name": "Nightly", "providerId": "local", "modelId": "m",
            "triggers": [{ "id": "s", "kind": "schedule", "intervalMs": 60_000 },
                { "id": "c", "kind": "connector", "connector": "github", "event": "pr_opened" }],
            "steps": [prompt_step("a", json!({}))] }))
        .await
        .unwrap();
    let id = wf["id"].as_str().unwrap();
    assert!(engine.dispatch_scheduled(id).await.is_none(), "held while the user is active");
    assert!(fake.turns.lock().unwrap().is_empty());
    assert_eq!(engine.list()[0]["waitingSince"], json!(1000));

    // An event is not something to drop: it runs at once, beside the user.
    let runs = engine.dispatch_event(&pr_event("MEMBER", false)).await;
    assert_eq!(runs[0]["status"], "success", "{runs:?}");
    assert_eq!(runs[0]["lowPriority"], json!(true));
    assert_eq!(fake.turns.lock().unwrap()[0]["background"], json!("lowPriority"));
    assert!(engine.list()[0].get("waitingSince").is_none(), "a run started: no longer waiting");

    *fake.activity.lock().unwrap() = Some(json!({ "userActive": false, "strain": [] }));
    let run = engine.dispatch_scheduled(id).await.unwrap();
    assert_eq!(run["status"], "success", "{run}");
    assert!(run.get("lowPriority").is_none(), "{run}");
    assert_eq!(fake.turns.lock().unwrap().len(), 2);
    assert_eq!(fake.turns.lock().unwrap()[1]["background"], json!("idle"));
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_cloud_schedule_and_a_manual_run_do_not_wait() {
    let (engine, fake, dir) = engine_with("idle-cloud", local_settings());
    *fake.activity.lock().unwrap() = Some(json!({ "userActive": true, "strain": ["hot"] }));
    let cloud = engine
        .create(&json!({ "name": "Cloud", "triggers": [{ "id": "s", "kind": "schedule", "intervalMs": 60_000 }],
            "steps": [prompt_step("a", json!({}))] }))
        .await
        .unwrap();
    assert!(engine.dispatch_scheduled(cloud["id"].as_str().unwrap()).await.is_some(), "the default is cloud");
    let local = engine
        .create(
            &json!({ "name": "Local", "providerId": "local", "modelId": "m", "steps": [prompt_step("a", json!({}))] }),
        )
        .await
        .unwrap();
    assert!(engine.run(local["id"].as_str().unwrap()).await.is_some(), "a person asked");
    assert_eq!(fake.turns.lock().unwrap().len(), 2);
    let _ = std::fs::remove_dir_all(&dir);
}

/* ------------------- events that arrive during a run ------------------- */

/// A workflow with one shell step that names the pull request it ran for, and
/// a gate that holds that step until the test adds a permit.
async fn held_builds(
    name: &str,
) -> (Arc<Workflows>, Arc<Fake>, std::path::PathBuf, String, Arc<tokio::sync::Semaphore>) {
    let (engine, fake, dir) = engine_with(name, local_settings());
    let gate = Arc::new(tokio::sync::Semaphore::new(0));
    *fake.hold.lock().unwrap() = Some(gate.clone());
    let wf = engine
        .create(&json!({ "name": "Build", "triggers": [{ "id": "g", "kind": "git" }, { "id": "s", "kind": "schedule", "intervalMs": 60_000 }],
            "steps": [{ "id": "b", "name": "b", "kind": "shell", "run": "build {{trigger.number}}" }] }))
        .await
        .unwrap();
    (engine, fake, dir, wf["id"].as_str().unwrap().to_string(), gate)
}

fn push(n: u32) -> Value {
    json!({ "kind": "git", "provider": "github", "event": "push", "repo": "o/r", "branch": format!("b{n}"), "payload": { "number": n } })
}

fn send(engine: &Arc<Workflows>, event: Value) -> tokio::task::JoinHandle<Vec<Value>> {
    let engine = engine.clone();
    tokio::spawn(async move { engine.dispatch_event(&event).await })
}

/// Let every spawned task run as far as it can.
async fn settle() {
    for _ in 0..50 {
        tokio::task::yield_now().await;
    }
}

fn commands(fake: &Fake) -> Vec<String> {
    fake.shells.lock().unwrap().iter().map(|s| s["cmd"].as_str().unwrap().to_string()).collect()
}

fn statuses(engine: &Workflows) -> Vec<String> {
    let mut runs = engine.runs(None);
    runs.sort_by_key(|r| r["id"].as_str().unwrap()[3..].parse::<u32>().unwrap());
    runs.iter().map(|r| r["status"].as_str().unwrap().to_string()).collect()
}

#[tokio::test]
async fn events_during_a_run_wait_their_turn_and_run_in_order() {
    let (engine, fake, dir, _, gate) = held_builds("queue").await;
    let mut sent = Vec::new();
    for n in 1..=3 {
        sent.push(send(&engine, push(n)));
        settle().await;
    }
    assert_eq!(commands(&fake), ["build 1"], "one run at a time");
    assert_eq!(statuses(&engine), ["running", "queued", "queued"]);
    gate.add_permits(3);
    for s in sent {
        assert_eq!(s.await.unwrap()[0]["status"], "success");
    }
    assert_eq!(commands(&fake), ["build 1", "build 2", "build 3"]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_caller_that_hangs_up_neither_stops_the_run_nor_blocks_the_next_event() {
    let (engine, fake, dir, _, gate) = held_builds("hang-up").await;
    // A webhook sender that times out: its request, and the call it made, are dropped.
    let first = send(&engine, push(1));
    settle().await;
    first.abort();
    assert!(first.await.unwrap_err().is_cancelled());
    let second = send(&engine, push(2));
    settle().await;
    gate.add_permits(2);
    assert_eq!(second.await.unwrap().len(), 1);
    assert_eq!(commands(&fake), ["build 1", "build 2"]);
    assert_eq!(statuses(&engine), ["success", "success"]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_schedule_and_a_manual_run_do_not_join_the_line() {
    let (engine, fake, dir, id, gate) = held_builds("no-line").await;
    let first = send(&engine, push(1));
    settle().await;
    assert!(engine.due(10_000_000.0).is_empty(), "not due while it runs");
    assert!(engine.dispatch_scheduled(&id).await.is_none());
    assert!(engine.run(&id).await.is_none(), "the caller is told it is already running");
    assert_eq!(statuses(&engine), ["running"]);
    gate.add_permits(1);
    first.await.unwrap();
    assert_eq!(engine.due(10_000_000.0), [id], "the schedule comes round again");
    assert_eq!(commands(&fake).len(), 1);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_waiting_run_can_be_cancelled_and_stops_for_pause_off_and_delete() {
    for (name, status, message) in [
        ("cancel", "cancelled", "Cancelled."),
        ("off", "cancelled", "Cancelled: turned off while this run was waiting."),
        ("pause", "cancelled", "Cancelled: automations were paused while this run was waiting."),
        ("delete", "", ""),
    ] {
        let (engine, fake, dir, id, gate) = held_builds(&format!("wait-{name}")).await;
        let (first, second) = (send(&engine, push(1)), {
            settle().await;
            send(&engine, push(2))
        });
        settle().await;
        let waiting = engine.runs(None).into_iter().find(|r| r["status"] == "queued").unwrap();
        assert_eq!(waiting["triggerLabel"], "GitHub \u{b7} push \u{b7} o/r \u{b7} b2");
        match name {
            "cancel" => engine.cancel(waiting["id"].as_str().unwrap()),
            "off" => drop(engine.update(&id, &json!({ "enabled": false }))),
            "pause" => fake.settings.lock().unwrap()["automationsPaused"] = json!(true),
            _ => engine.delete(&id).await,
        }
        gate.add_permits(2);
        first.await.unwrap();
        let runs = second.await.unwrap();
        assert_eq!(commands(&fake), ["build 1"], "{name}");
        if status.is_empty() {
            assert!(runs.is_empty() && engine.runs(None).is_empty(), "{name}: {runs:?}");
        } else {
            assert_eq!((&runs[0]["status"], &runs[0]["message"]), (&json!(status), &json!(message)), "{name}");
            assert_eq!(engine.list()[0]["lastStatus"], "success", "{name}: the last run that ran");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[tokio::test]
async fn a_full_line_refuses_the_next_event_in_the_history_and_keeps_the_rest() {
    let (engine, fake, dir, _, gate) = held_builds("full").await;
    let mut sent = Vec::new();
    for n in 1..=52 {
        sent.push(send(&engine, push(n)));
        settle().await;
    }
    let refused = sent.pop().unwrap().await.unwrap();
    assert_eq!(refused[0]["status"], "failure");
    assert_eq!(refused[0]["message"], "Not started: 50 events were already waiting for this one.");
    gate.add_permits(51);
    for s in sent {
        assert_eq!(s.await.unwrap()[0]["status"], "success");
    }
    let want: Vec<String> = (1..=51).map(|n| format!("build {n}")).collect();
    assert_eq!(commands(&fake), want);
    let _ = std::fs::remove_dir_all(&dir);
}

/* ------------------- a quit, then a restart ------------------- */

const INTERRUPTED: &str = "Interrupted: Nekko Agent stopped while this run was in progress.";

/// The engine after a quit: the same folder, and nothing of the old process.
fn restart(dir: &Path, settings: Value) -> (Arc<Workflows>, Arc<Fake>) {
    let fake = Arc::new(Fake::default());
    *fake.settings.lock().unwrap() = settings;
    let n = Arc::new(Mutex::new(100u32));
    let engine = Workflows::new(
        dir,
        fake.clone(),
        Arc::new(|| 1_000.0),
        Arc::new(move || {
            let mut n = n.lock().unwrap();
            *n += 1;
            format!("id-{n}")
        }),
    );
    (engine, fake)
}

/// [`held_builds`] on a polled connector trigger, `t1`.
async fn held_polls(name: &str) -> (Arc<Workflows>, Arc<Fake>, std::path::PathBuf, Arc<tokio::sync::Semaphore>) {
    let (engine, fake, dir, id, gate) = held_builds(name).await;
    engine.update(&id, &json!({ "triggers": [{ "id": "t1", "kind": "connector", "connector": "github", "repo": "o/r", "event": "pr_opened", "pollIntervalMs": 0 }] }));
    *fake.settings.lock().unwrap() = mention_settings();
    (engine, fake, dir, gate)
}

/// A poll's page: pull requests by number, each at the cursor `1000 + number`.
fn page(numbers: &[u32]) -> Value {
    let events: Vec<Value> = numbers
        .iter()
        .map(|n| json!({ "id": format!("{n}:sha"), "cursor": 1_000 + n, "event": "pr_opened", "payload": { "number": n } }))
        .collect();
    json!({ "events": events, "nextCursor": 1_000 + numbers.iter().max().unwrap_or(&0) })
}

/// Poll one page. A tick lasts until its positions are saved, so it goes on beside the test.
async fn poll(engine: &Arc<Workflows>, fake: &Fake, page: Value) {
    fake.poll_results.lock().unwrap().push_back(page);
    let engine = engine.clone();
    tokio::spawn(async move { engine.tick_listeners().await });
    settle().await;
}

fn messages(engine: &Workflows) -> Vec<Value> {
    let mut runs = engine.runs(None);
    runs.sort_by_key(|r| r["id"].as_str().unwrap()[3..].parse::<u32>().unwrap());
    runs.iter().map(|r| r["message"].clone()).collect()
}

#[tokio::test]
async fn a_quit_during_a_polled_run_does_not_run_its_event_again() {
    let (engine, fake, dir, _gate) = held_polls("quit-running").await;
    poll(&engine, &fake, page(&[1])).await;
    assert_eq!(commands(&fake), ["build 1"]);
    assert_eq!(statuses(&engine), ["running"]);

    let (engine, fake) = restart(&dir, mention_settings());
    engine.start();
    settle().await;

    // The provider still lists the old event, and one from while the app was closed.
    poll(&engine, &fake, page(&[1, 2])).await;
    assert_eq!(fake.polls.lock().unwrap().last().unwrap()["cursor"], 1_001.0, "the position was saved");
    assert_eq!(commands(&fake), ["build 2"]);
    assert_eq!(statuses(&engine), ["failure", "success"]);
    assert_eq!(messages(&engine)[0], INTERRUPTED);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn events_waiting_at_a_quit_run_once_after_it_in_order() {
    let (engine, fake, dir, _gate) = held_polls("quit-waiting").await;
    // Newest first, as some connectors list them.
    poll(&engine, &fake, page(&[3, 2, 1])).await;
    assert_eq!(commands(&fake), ["build 1"], "oldest first");
    assert_eq!(statuses(&engine), ["running", "queued", "queued"]);

    let (engine, fake) = restart(&dir, mention_settings());
    engine.start();
    settle().await;
    poll(&engine, &fake, page(&[3, 2, 1])).await;
    assert_eq!(commands(&fake), ["build 2", "build 3"]);
    assert_eq!(statuses(&engine), ["failure", "success", "success"]);
    assert!(!dir.join("workflow-events.json").exists(), "every run ended");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_quit_before_the_position_is_saved_does_not_repeat_the_events() {
    let (engine, fake, dir, _gate) = held_polls("quit-between").await;
    poll(&engine, &fake, page(&[])).await;

    // Saving the position fails until the quit, and the first event is cancelled meanwhile.
    let cursors = dir.join("workflow-cursors.json");
    let was = block(&cursors);
    let mut polled = page(&[1, 2]);
    polled["pollState"] = json!({ "prHeads": { "1": "sha", "2": "sha" } });
    poll(&engine, &fake, polled).await;
    assert!(commands(&fake).is_empty(), "nothing starts before the position is saved");
    assert_eq!(statuses(&engine), ["queued", "queued"]);
    engine.cancel("id-2");

    // It still fails at the restart: nothing starts from the old position.
    let (stuck, fake) = restart(&dir, mention_settings());
    stuck.start();
    settle().await;
    assert!(commands(&fake).is_empty() && fake.polls.lock().unwrap().is_empty());
    assert_eq!(statuses(&stuck), ["cancelled", "queued"]);
    unblock(&cursors, was);

    let (engine, fake) = restart(&dir, mention_settings());
    engine.start();
    settle().await;
    assert_eq!(commands(&fake), ["build 2"]);
    poll(&engine, &fake, page(&[1, 2, 3])).await;

    // The next poll goes on from the position the events were stored with: a
    // pull request pushed to meanwhile is not "opened" a second time.
    let asked = fake.polls.lock().unwrap().last().unwrap().clone();
    assert_eq!(asked["cursor"], 1_002.0);
    assert_eq!(asked["settings"]["pollState"], json!({ "prHeads": { "1": "sha", "2": "sha" } }));
    assert_eq!(commands(&fake), ["build 2", "build 3"]);
    assert_eq!(statuses(&engine), ["cancelled", "success", "success"]);
    assert!(!dir.join("workflow-events.json").exists());
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn an_event_stored_without_its_run_comes_back_with_the_next_poll() {
    let (engine, fake, dir, gate) = held_polls("quit-half-stored").await;
    poll(&engine, &fake, page(&[])).await;
    std::fs::write(
        dir.join("workflow-events.json"),
        r#"[{"runId":"id-9","event":{"kind":"connector"}},
            {"triggerId":"t1","position":{"lastCursor":1001,"seenIds":["1:sha"],"lastPollAt":1000},"runIds":["id-9"]}]"#,
    )
    .unwrap();
    drop((engine, gate));

    let (engine, fake) = restart(&dir, mention_settings());
    engine.start();
    settle().await;
    assert!(!dir.join("workflow-events.json").exists());
    poll(&engine, &fake, page(&[1])).await;
    assert_eq!(commands(&fake), ["build 1"]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_polled_event_that_cannot_be_stored_is_tried_again() {
    let (engine, fake, dir, gate) = held_polls("no-store").await;
    gate.add_permits(1);
    // A folder in the file's place: every write to it fails.
    let blocked = dir.join("workflow-events.json");
    std::fs::create_dir_all(blocked.join("x")).unwrap();
    poll(&engine, &fake, page(&[1])).await;
    assert!(commands(&fake).is_empty() && engine.runs(None).is_empty());

    std::fs::remove_dir_all(&blocked).unwrap();
    poll(&engine, &fake, page(&[1])).await;
    assert_eq!(commands(&fake), ["build 1"]);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Make every write to a data file fail: a folder in its place.
fn block(file: &Path) -> Vec<u8> {
    let was = std::fs::read(file).unwrap();
    std::fs::remove_file(file).unwrap();
    std::fs::create_dir_all(file.join("x")).unwrap();
    was
}

fn unblock(file: &Path, was: Vec<u8>) {
    std::fs::remove_dir_all(file).unwrap();
    std::fs::write(file, was).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn a_run_waits_to_start_until_it_is_saved_as_started() {
    use std::os::unix::fs::PermissionsExt;
    let (engine, fake, dir, gate) = held_polls("no-start").await;
    poll(&engine, &fake, page(&[1, 2])).await;
    assert_eq!(statuses(&engine), ["running", "queued"]);

    // The first run ends and the second's turn comes while nothing can be written.
    let mode = |m: u32| std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(m)).unwrap();
    mode(0o500);
    if std::fs::write(dir.join("probe"), "").is_ok() {
        // Root writes anywhere.
        mode(0o700);
        let _ = std::fs::remove_dir_all(&dir);
        return;
    }
    gate.add_permits(2);
    settle().await;
    mode(0o700);
    assert_eq!(commands(&fake), ["build 1"]);

    // It keeps its turn and tries again, with no restart.
    tokio::time::sleep(std::time::Duration::from_millis(5_500)).await;
    assert_eq!(commands(&fake), ["build 1", "build 2"]);
    assert_eq!(engine.runs(None).iter().filter(|r| r["status"] == "success").count(), 1);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_poll_with_more_events_than_the_line_holds_refuses_none() {
    let (engine, fake, dir, gate) = held_polls("poll-many").await;
    let all: Vec<u32> = (1..=60).collect();
    poll(&engine, &fake, page(&all)).await;
    assert_eq!(statuses(&engine).iter().filter(|s| *s == "queued").count(), 59);

    gate.add_permits(60);
    for _ in 0..60 {
        settle().await;
    }
    let want: Vec<String> = all.iter().map(|n| format!("build {n}")).collect();
    assert_eq!(commands(&fake), want);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_waiting_webhook_resumes_and_its_event_is_stored_privately_without_the_secret() {
    let (engine, fake, dir, id, _gate) = held_builds("quit-webhook").await;
    engine.update(&id, &json!({ "triggers": [{ "id": "w", "kind": "webhook", "webhookSecret": "sekret" }] }));
    for n in 1..=2 {
        let engine = engine.clone();
        tokio::spawn(async move { engine.dispatch_webhook("build", "sekret", &json!({ "number": n })).await });
        settle().await;
    }
    assert_eq!(statuses(&engine), ["running", "queued"]);
    assert_eq!(commands(&fake), ["build 1"]);

    let file = dir.join("workflow-events.json");
    let stored = std::fs::read_to_string(&file).unwrap();
    assert!(stored.contains("\"number\": 2") && !stored.contains("sekret"), "{stored}");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
    }
    // Windows and phones get the runs, never the event.
    assert!(engine.runs(None).iter().all(|r| r.get("event").is_none()));

    let (engine, fake) = restart(&dir, local_settings());
    engine.start();
    settle().await;
    assert_eq!(commands(&fake), ["build 2"]);
    assert_eq!(statuses(&engine), ["failure", "success"]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_resumed_run_still_stops_for_pause_off_and_a_missing_workflow() {
    for (name, message) in [
        ("off", "Cancelled: turned off while this run was waiting."),
        ("pause", "Cancelled: automations were paused while this run was waiting."),
        ("gone", "Interrupted: Nekko Agent stopped before this run could start."),
    ] {
        let (engine, _, dir, id, _gate) = held_builds(&format!("resume-{name}")).await;
        for n in 1..=2 {
            send(&engine, push(n));
            settle().await;
        }
        let mut settings = local_settings();
        match name {
            "off" => drop(engine.update(&id, &json!({ "enabled": false }))),
            "pause" => settings["automationsPaused"] = json!(true),
            _ => std::fs::write(dir.join("workflows.json"), "[]").unwrap(),
        }

        let (engine, fake) = restart(&dir, settings);
        engine.start();
        settle().await;
        assert!(commands(&fake).is_empty(), "{name}");
        assert_eq!(messages(&engine), [INTERRUPTED, message], "{name}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[tokio::test]
async fn a_waiting_event_its_sender_offers_again_is_written_off() {
    let (engine, _, dir, _, _gate) = held_builds("quit-leased").await;
    for n in 1..=2 {
        let engine = engine.clone();
        tokio::spawn(async move { engine.dispatch_leased_event(&push(n)).await });
        settle().await;
    }
    assert_eq!(statuses(&engine), ["running", "queued"]);

    let (engine, fake) = restart(&dir, local_settings());
    engine.start();
    settle().await;
    assert!(commands(&fake).is_empty());
    assert_eq!(messages(&engine), [INTERRUPTED, "Interrupted: Nekko Agent stopped before this run could start."]);
    let _ = std::fs::remove_dir_all(&dir);
}

/* ------------------- triggers polled side by side ------------------- */

/// An automation polling `repo` for `event`, with one shell step.
async fn polled(engine: &Workflows, repo: &str, event: &str) -> String {
    let wf = engine
        .create(&json!({ "name": repo,
            "triggers": [{ "id": repo, "kind": "connector", "connector": "github", "repo": repo, "event": event, "pollIntervalMs": 0 }],
            "steps": [{ "id": "b", "name": "b", "kind": "shell", "run": "{{trigger.repo}} {{trigger.number}}" }] }))
        .await
        .unwrap();
    // `create` gives triggers ids of its own.
    let mut triggers = wf["triggers"].clone();
    triggers[0]["id"] = json!(repo);
    let id = wf["id"].as_str().unwrap().to_string();
    engine.update(&id, &json!({ "triggers": triggers }));
    id
}

/// A page of `event`s, as [`page`] makes them.
fn page_of(event: &str, numbers: &[u32]) -> Value {
    let mut p = page(numbers);
    for e in p["events"].as_array_mut().unwrap() {
        e["event"] = json!(event);
    }
    p
}

fn list_page(fake: &Fake, repo: &str, page: Value) {
    fake.pages.lock().unwrap().insert(repo.into(), page);
}

fn polls_of(fake: &Fake, repo: &str) -> usize {
    fake.polls.lock().unwrap().iter().filter(|p| p["settings"]["repo"] == repo).count()
}

#[tokio::test]
async fn a_held_run_does_not_delay_another_triggers_poll() {
    let (engine, fake, dir) = engine_with("held-run", mention_settings());
    let gate = Arc::new(tokio::sync::Semaphore::new(0));
    *fake.hold.lock().unwrap() = Some(gate.clone());
    polled(&engine, "o/a", "pr_opened").await;
    polled(&engine, "o/b", "workflow_run_failed").await;

    list_page(&fake, "o/a", page(&[1]));
    engine.tick_listeners().await;
    settle().await;
    assert_eq!(commands(&fake), ["o/a 1"]);

    list_page(&fake, "o/a", page(&[2]));
    list_page(&fake, "o/b", page_of("workflow_run_failed", &[7]));
    engine.tick_listeners().await;
    settle().await;
    assert_eq!(commands(&fake), ["o/a 1", "o/b 7"], "o/a's second event waits for its first");

    gate.add_permits(3);
    settle().await;
    assert_eq!(commands(&fake), ["o/a 1", "o/b 7", "o/a 2"]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(start_paused = true)]
async fn a_stuck_poll_delays_no_other_and_is_given_up() {
    let (engine, fake, dir) = engine_with("stuck-poll", mention_settings());
    polled(&engine, "o/a", "pr_opened").await;
    polled(&engine, "o/b", "workflow_run_failed").await;
    *fake.stuck.lock().unwrap() = Some("o/a".into());
    engine.start();

    for n in 1..=3 {
        list_page(&fake, "o/b", page_of("workflow_run_failed", &[n]));
        tokio::time::sleep(std::time::Duration::from_secs(6)).await;
    }
    assert_eq!(commands(&fake), ["o/b 1", "o/b 2", "o/b 3"]);
    assert_eq!(polls_of(&fake, "o/a"), 1, "never twice at once");

    *fake.stuck.lock().unwrap() = None;
    list_page(&fake, "o/a", page(&[1]));
    tokio::time::sleep(std::time::Duration::from_secs(60)).await;
    assert_eq!(polls_of(&fake, "o/a"), 1, "still within its limit");
    tokio::time::sleep(std::time::Duration::from_secs(60)).await;
    assert_eq!(commands(&fake).last().unwrap(), "o/a 1");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn polls_that_end_together_all_keep_their_position() {
    let (engine, fake, dir) = engine_with("together", mention_settings());
    let repos: Vec<String> = (0..24).map(|n| format!("o/{n}")).collect();
    for repo in &repos {
        polled(&engine, repo, repo).await;
    }

    // Many rounds: a lost position shows only when two saves overlap.
    for round in 1..=20 {
        for repo in &repos {
            list_page(&fake, repo, json!({ "events": [], "nextCursor": 1_000 + round }));
        }
        engine.tick_listeners().await;

        let file: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("workflow-cursors.json")).unwrap()).unwrap();
        for repo in &repos {
            assert_eq!(file["cursors"][repo]["lastCursor"], 1_000 + round, "{repo}, round {round}");
        }
    }
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(start_paused = true)]
async fn a_save_that_is_tried_again_keeps_the_positions_saved_meanwhile() {
    let (engine, fake, dir) = engine_with("save-again", mention_settings());
    polled(&engine, "o/a", "pr_opened").await;
    polled(&engine, "o/b", "workflow_run_failed").await;
    list_page(&fake, "o/a", page(&[]));
    list_page(&fake, "o/b", page_of("workflow_run_failed", &[]));
    engine.tick_listeners().await;

    let cursors = dir.join("workflow-cursors.json");
    let was = block(&cursors);
    list_page(&fake, "o/a", page(&[1]));
    let ticking = engine.clone();
    let held = tokio::spawn(async move { ticking.tick_listeners().await });
    settle().await;
    unblock(&cursors, was);

    // o/b is polled and saved before o/a's save is tried again.
    list_page(&fake, "o/b", page_of("workflow_run_failed", &[7]));
    engine.tick_listeners().await;
    assert!(!held.is_finished());
    held.await.unwrap();
    settle().await;

    let file: Value = serde_json::from_str(&std::fs::read_to_string(&cursors).unwrap()).unwrap();
    assert_eq!(file["cursors"]["o/a"]["lastCursor"], 1_001);
    assert_eq!(file["cursors"]["o/b"]["lastCursor"], 1_007);
    assert_eq!(commands(&fake), ["o/b 7", "o/a 1"]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_bursts_into_one_automation_lose_nothing_and_run_in_order() {
    let (engine, fake, dir) = engine_with("bursts", mention_settings());
    let id = polled(&engine, "o/a", "pr_opened").await;
    let mut triggers = engine.list()[0]["triggers"].clone();
    let mut second = triggers[0].clone();
    second["id"] = json!("o/b");
    second["repo"] = json!("o/b");
    triggers.as_array_mut().unwrap().push(second);
    engine.update(&id, &json!({ "triggers": triggers }));

    // Kept waiting, so the history still lists every one.
    *fake.hold.lock().unwrap() = Some(Arc::new(tokio::sync::Semaphore::new(80)));
    let numbers: Vec<u32> = (1..=40).collect();
    list_page(&fake, "o/a", page(&numbers));
    list_page(&fake, "o/b", page(&numbers));
    engine.tick_listeners().await;
    while commands(&fake).len() < 80 || statuses(&engine).iter().any(|s| s != "success") {
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }

    // Either burst may be stored first, but neither splits the other.
    let ran = commands(&fake);
    let first = ran[0].split(' ').next().unwrap();
    let second = if first == "o/a" { "o/b" } else { "o/a" };
    let want: Vec<String> =
        [first, second].iter().flat_map(|repo| (1..=40).map(move |n| format!("{repo} {n}"))).collect();
    assert_eq!(ran, want);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_full_line_holds_off_only_the_polls_that_would_join_it() {
    let (engine, fake, dir) = engine_with("full-line", mention_settings());
    *fake.hold.lock().unwrap() = Some(Arc::new(tokio::sync::Semaphore::new(0)));
    polled(&engine, "o/a", "pr_opened").await;
    polled(&engine, "o/b", "workflow_run_failed").await;
    list_page(&fake, "o/a", page(&(1..=60).collect::<Vec<_>>()));
    engine.tick_listeners().await;
    settle().await;

    list_page(&fake, "o/a", page(&[61]));
    list_page(&fake, "o/b", page_of("workflow_run_failed", &[7]));
    engine.tick_listeners().await;
    settle().await;
    assert_eq!(polls_of(&fake, "o/a"), 1);
    assert_eq!(commands(&fake), ["o/a 1", "o/b 7"]);
    let _ = std::fs::remove_dir_all(&dir);
}

/* ------------------- one local model, many automations ------------------- */

/// Automations on the local model, one for each branch `b1`, `b2`..., whose
/// runs hold until the gate has a permit.
async fn held_on_the_model(
    name: &str,
    n: u32,
) -> (Arc<Workflows>, Arc<Fake>, std::path::PathBuf, Vec<String>, Arc<tokio::sync::Semaphore>) {
    let (engine, fake, dir) = engine_with(name, local_settings());
    let gate = Arc::new(tokio::sync::Semaphore::new(0));
    *fake.hold.lock().unwrap() = Some(gate.clone());
    fake.replies.lock().unwrap().extend(vec![json!({ "reply": "done" }); 4]);
    let mut ids = Vec::new();
    for n in 1..=n {
        let wf = engine
            .create(&json!({ "name": format!("W{n}"), "providerId": "local", "modelId": "qwen",
                "triggers": [{ "id": "g", "kind": "git", "branches": [format!("b{n}")] }],
                "steps": [{ "id": "b", "name": "b", "kind": "shell", "run": "build {{trigger.number}}" }, prompt_step("p", json!({}))] }))
            .await
            .unwrap();
        ids.push(wf["id"].as_str().unwrap().to_string());
    }
    (engine, fake, dir, ids, gate)
}

fn status_of(engine: &Workflows, workflow_id: &str) -> Vec<String> {
    engine.runs(Some(workflow_id)).iter().map(|r| r["status"].as_str().unwrap().to_string()).collect()
}

#[tokio::test]
async fn event_runs_on_a_local_model_go_one_at_a_time() {
    let (engine, fake, dir, ids, gate) = held_on_the_model("local-cap", 3).await;
    // Shell steps alone need no model.
    engine.update(
        &ids[2],
        &json!({ "steps": [{ "id": "b", "name": "b", "kind": "shell", "run": "build {{trigger.number}}" }] }),
    );
    for n in 1..=3 {
        send(&engine, push(n));
        settle().await;
    }
    assert_eq!(commands(&fake), ["build 1", "build 3"]);
    assert_eq!(status_of(&engine, &ids[1]), ["queued"], "it shows while it waits");

    gate.add_permits(3);
    settle().await;
    assert_eq!(commands(&fake), ["build 1", "build 3", "build 2"]);
    assert!(engine.runs(None).iter().all(|r| r["status"] == "success"), "{:?}", engine.runs(None));
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn event_runs_on_a_cloud_model_go_side_by_side() {
    let (engine, fake, dir, ids, _gate) = held_on_the_model("cloud-no-cap", 2).await;
    for id in &ids {
        engine.update(id, &json!({ "providerId": "cloud", "modelId": "big" }));
    }
    for n in 1..=2 {
        send(&engine, push(n));
        settle().await;
    }
    assert_eq!(commands(&fake), ["build 1", "build 2"]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_run_cancelled_while_it_waits_for_the_model_frees_its_workflow() {
    let (engine, fake, dir, ids, gate) = held_on_the_model("local-cancel", 2).await;
    for n in 1..=2 {
        send(&engine, push(n));
        settle().await;
    }
    let waiting = engine.runs(Some(&ids[1]))[0]["id"].as_str().unwrap().to_string();
    engine.cancel(&waiting);
    settle().await;

    // The model is still taken, and a person's Run does not wait for it.
    let run = tokio::spawn({
        let (engine, id) = (engine.clone(), ids[1].clone());
        async move { engine.run(&id).await }
    });
    settle().await;
    assert_eq!(commands(&fake).len(), 2);
    gate.add_permits(2);
    assert_eq!(run.await.unwrap().unwrap()["status"], "success");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_run_waiting_for_the_model_at_a_quit_resumes() {
    let (engine, _, dir, ids, _gate) = held_on_the_model("local-quit", 2).await;
    for n in 1..=2 {
        send(&engine, push(n));
        settle().await;
    }

    let (engine, fake) = restart(&dir, local_settings());
    fake.replies.lock().unwrap().push_back(json!({ "reply": "done" }));
    engine.start();
    settle().await;
    assert_eq!(commands(&fake), ["build 2"]);
    assert_eq!(status_of(&engine, &ids[1]), ["success"]);
    let _ = std::fs::remove_dir_all(&dir);
}

/* ------------------- the Answer @nekko-agent template ------------------- */

/// The template as the shared package builds it (written by its golden test).
fn answer_mentions_workflow() -> Value {
    let mut wf = golden("answer-mentions-template.json")["workflow"].clone();
    wf["providerId"] = json!("local");
    wf["modelId"] = json!("m");
    wf["triggers"][0]["id"] = json!("t");
    wf
}

fn mention_settings() -> Value {
    let mut s = local_settings();
    s["connectors"] = json!([{ "kind": "github", "connected": true, "token": "gh" }]);
    s
}

fn mention(command: &str, text: &str, pr: Option<bool>) -> Value {
    let mut payload = json!({ "comment_id": 9001, "number": 42, "is_pr": pr.is_some(), "command": command, "text": text,
        "author": "alice", "author_association": "OWNER", "html_url": "https://github.com/o/r/pull/42#issuecomment-9001" });
    if let Some(fork) = pr {
        payload["is_fork"] = json!(fork);
        payload["pr_author_association"] = json!(if fork { "CONTRIBUTOR" } else { "MEMBER" });
        payload["title"] = json!("Add the thing");
        payload["sha"] = json!("abc");
    }
    json!({ "kind": "connector", "connector": "github", "event": "github_mention", "repo": "o/r", "payload": payload })
}

/// The ops the run called, in order.
fn ops(fake: &Fake) -> Vec<String> {
    fake.actions.lock().unwrap().iter().map(|a| a["op"].as_str().unwrap().to_string()).collect()
}

/// Each step's recorded status, in order.
fn step_statuses(run: &Value) -> Vec<(String, String)> {
    run["steps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| (s["stepId"].as_str().unwrap().to_string(), s["status"].as_str().unwrap().to_string()))
        .collect()
}

async fn answer(name: &str, event: Value, prime: impl FnOnce(&Fake)) -> (Value, Arc<Fake>) {
    let (engine, fake, dir) = engine_with(&format!("mention-{name}"), mention_settings());
    prime(&fake);
    engine.create(&answer_mentions_workflow()).await.unwrap();
    let runs = engine.dispatch_event(&event).await;
    let _ = std::fs::remove_dir_all(&dir);
    assert_eq!(runs.len(), 1, "{name}: {runs:?}");
    (runs[0].clone(), fake)
}

#[tokio::test]
async fn a_review_request_claims_reviews_in_a_checkout_and_replies_as_the_bot() {
    let (run, fake) = answer("review", mention("review", "the SQL", Some(false)), |f| {
        f.replies.lock().unwrap().push_back(json!({ "reply": "Looks right. One nit." }));
    })
    .await;
    assert_eq!(run["status"], "success", "{run}");
    assert_eq!(ops(&fake), ["github.claimComment", "github.upsertPRComment"]);
    let actions = fake.actions.lock().unwrap().clone();
    assert_eq!(actions[0]["params"], json!({ "repo": "o/r", "comment_id": "9001", "asBot": "true" }));
    let reply = &actions[1]["params"];
    assert_eq!(reply["marker"], "nekko-agent:reply:9001");
    assert_eq!(reply["number"], "42");
    assert_eq!(reply["asBot"], "true");
    let body = reply["body"].as_str().unwrap();
    assert!(body.starts_with("Looks right. One nit.\n"), "{body}");
    assert!(body.contains("[this request](https://github.com/o/r/pull/42#issuecomment-9001)"), "{body}");
    // The PR is checked out for the review, and the skill gets its number and the focus.
    assert_eq!(fake.checkouts.lock().unwrap().len(), 1);
    let text = fake.turns.lock().unwrap()[0]["text"].as_str().unwrap().to_string();
    assert!(text.contains("Review PR 42 with"), "{text}");
    assert!(text.contains("Their focus, if any: the SQL"), "{text}");
    assert_eq!(
        step_statuses(&run),
        [
            ("claim", "success"),
            ("help", "skipped"),
            ("fork", "skipped"),
            ("not-yet", "skipped"),
            ("not-a-pr", "skipped"),
            ("review", "success"),
            ("ask", "skipped"),
            ("reply", "success")
        ]
        .map(|(a, b)| (a.to_string(), b.to_string()))
    );
}

#[tokio::test]
async fn a_question_is_answered_read_only() {
    let (run, fake) = answer("ask", mention("ask", "where is the cursor kept?", None), |f| {
        f.replies.lock().unwrap().push_back(json!({ "reply": "In `workflow-cursors.json`." }));
    })
    .await;
    assert_eq!(run["status"], "success", "{run}");
    assert_eq!(ops(&fake), ["github.claimComment", "github.upsertPRComment"]);
    // An issue: nothing is checked out.
    assert!(fake.checkouts.lock().unwrap().is_empty());
    let text = fake.turns.lock().unwrap()[0]["text"].as_str().unwrap().to_string();
    assert!(text.contains("alice asked you this on o/r#42"), "{text}");
    assert!(text.contains("where is the cursor kept?"), "{text}");
    assert_eq!(saves(&fake).last().unwrap()["allowedTools"], json!(["Read", "Grep", "Glob"]));
    let body = fake.actions.lock().unwrap()[1]["params"]["body"].as_str().unwrap().to_string();
    assert!(body.starts_with("In `workflow-cursors.json`.\n"), "{body}");
}

#[tokio::test]
async fn help_a_fork_and_a_review_on_an_issue_get_one_line_and_no_model() {
    for (name, event, want) in [
        ("help", mention("help", "", Some(false)), "I answer people who can push to this repository"),
        ("fork", mention("review", "", Some(true)), "branches of this repository"),
        ("fork-ask", mention("ask", "what is this?", Some(true)), "branches of this repository"),
        ("issue-review", mention("review", "", None), "Reviews work on pull requests"),
        ("fix", mention("fix", "", Some(false)), "not answered from this computer yet"),
    ] {
        let (run, fake) = answer(name, event, |_| {}).await;
        assert_eq!(run["status"], "success", "{name}: {run}");
        assert_eq!(ops(&fake), ["github.claimComment", "github.upsertPRComment"], "{name}");
        let body = fake.actions.lock().unwrap()[1]["params"]["body"].as_str().unwrap().to_string();
        assert!(body.contains(want), "{name}: {body}");
        assert!(fake.turns.lock().unwrap().is_empty(), "{name}: no model turn");
    }
    // A fork's code is never checked out, even to decline it.
    let (_, fake) = answer("fork-checkout", mention("review", "", Some(true)), |_| {}).await;
    assert!(fake.checkouts.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_request_another_computer_picked_up_ends_quietly() {
    let (run, fake) = answer("claimed", mention("review", "", Some(false)), |f| {
        f.action_results.lock().unwrap().push_back(json!({ "output": "Already picked up", "isError": true }));
    })
    .await;
    assert_eq!(run["status"], "success", "{run}");
    assert_eq!(ops(&fake), ["github.claimComment"]);
    assert!(fake.turns.lock().unwrap().is_empty());
}

#[tokio::test]
async fn an_offered_request_skips_the_claim_step_and_still_replies() {
    // Cloud already added the eyes reaction; `payload.claimed = "true"` causes the
    // `claim` step's `when` condition to evaluate false and the step to be skipped.
    // The workflow should still run the remaining steps (help, reply, etc.).
    let mut payload = mention("help", "", None)["payload"].clone();
    payload["claimed"] = json!("true");
    let event = json!({
        "kind": "connector",
        "connector": "github",
        "event": "github_mention",
        "repo": "o/r",
        "payload": payload,
    });
    let (run, fake) = answer("offered", event, |_f| {}).await;
    assert_eq!(run["status"], "success", "{run}");
    // github.claimComment must NOT appear: the when condition skipped it.
    let ops = ops(&fake);
    assert!(!ops.contains(&"github.claimComment".to_string()), "claim step was not skipped: {ops:?}");
    // The help reply action ran.
    assert!(ops.contains(&"github.upsertPRComment".to_string()), "reply action missing: {ops:?}");
}
