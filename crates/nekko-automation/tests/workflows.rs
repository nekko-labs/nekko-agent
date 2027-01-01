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
    /// PR checkouts made (`[folder, repo, number, run]`) and removed, and a refusal to make one.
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
            code: r.get("code").and_then(Value::as_i64).map(|c| c as i32),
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
    fn pr_checkout(&self, folder: &str, repo: &str, number: &str, run_id: &str) -> BoxFut<'_, Result<Value, String>> {
        self.checkouts.lock().unwrap().push(json!([folder, repo, number, run_id]));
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
async fn a_slack_trigger_is_polled_through_a_signed_in_workspace() {
    let settings =
        json!({ "connectorAccounts": [{ "id": "s1", "provider": "slack", "products": { "slack": { "on": true } } }] });
    let (engine, fake, dir) = engine_with("slack-account-poll", settings);
    *fake.now.lock().unwrap() = 1_000_000.0;
    engine
        .create(&json!({
            "name": "Builds",
            "steps": [{ "id": "s", "name": "S", "kind": "prompt", "run": "x" }],
            "triggers": [{ "id": "t1", "kind": "connector", "connector": "slack", "channel": "#ci" }],
        }))
        .await
        .unwrap();
    fake.poll_results.lock().unwrap().push_back(json!({ "events": [], "nextCursor": 0 }));
    engine.tick_listeners().await;
    assert_eq!(fake.polls.lock().unwrap()[0]["settings"]["channel"], "#ci");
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
    let clock = fake.clone();
    let engine = Workflows::new(
        &dir,
        fake.clone(),
        Arc::new(move || *clock.now.lock().unwrap()),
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
async fn an_action_that_sends_is_refused_until_a_step_asked_first() {
    let mut settings = local_settings();
    settings["connectorAccounts"] = json!([{ "id": "g", "products": { "gmail": { "on": true, "compose": true } } }]);
    let (engine, fake, dir) = engine_with("sends-refused", settings);
    let wf = engine
        .create(&json!({ "name": "S1", "toolAccess": "read",
            "steps": [{ "id": "send", "name": "Send", "kind": "action", "run": "gmail.sendDraft", "params": { "draftId": "r1" } }] }))
        .await
        .unwrap();
    let run = engine.run(wf["id"].as_str().unwrap()).await.unwrap();
    assert_eq!(run["status"], "failure", "{run}");
    let said = run.to_string();
    assert!(said.contains("needs a step that asks you first"), "{said}");
    assert!(fake.actions.lock().unwrap().is_empty(), "the host was never asked to send");
    assert!(nekko_automation::templates::action_sends("gmail.sendDraft"));
    assert!(!nekko_automation::templates::action_sends("gmail.createDraft"));
    assert!(!nekko_automation::templates::action_sends("slack.postMessage"));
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
    assert_eq!(checkouts, vec![json!(["/work", "o/r", "42", runs[0]["id"]])]);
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
async fn a_connector_pr_uses_the_same_repo_for_routing_checkout_and_actions() {
    let (engine, fake, dir) = engine_with("pr-repo-scope", mention_settings());
    let mut wf = review_workflow(json!({ "steps": [{ "id": "comment", "name": "Comment", "kind": "action",
        "run": "github.upsertPRComment", "params": { "repo": "{{trigger.repo}}", "number": "{{trigger.number}}", "body": "reviewed" } }] }));
    wf["triggers"][0]["repo"] = json!("o/r");
    engine.create(&wf).await.unwrap();
    let mut event = pr_event("MEMBER", false);
    event["payload"]["repo"] = json!("o/other");
    assert!(engine.dispatch_event(&event).await.is_empty());
    assert!(fake.checkouts.lock().unwrap().is_empty());
    assert!(fake.actions.lock().unwrap().is_empty());

    event["payload"]["repo"] = json!(" O/R ");
    let runs = engine.dispatch_event(&event).await;
    assert_eq!(runs.len(), 1, "{runs:?}");
    assert_eq!(runs[0]["status"], "success", "{runs:?}");
    assert_eq!(fake.checkouts.lock().unwrap()[0][1], "o/r");
    assert_eq!(fake.actions.lock().unwrap()[0]["params"]["repo"], "o/r");
    let _ = std::fs::remove_dir_all(dir);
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
async fn a_step_the_quit_ends_neither_fails_its_run_nor_starts_the_next() {
    let (engine, fake, dir, id, gate) = held_builds("quit-stop").await;
    // A failed step would be tried again, then go on to the next.
    engine.update(&id, &json!({ "steps": [
        { "id": "b", "name": "b", "kind": "shell", "run": "build {{trigger.number}}", "retries": 1, "onFailure": { "goto": "next" } },
        { "id": "c", "name": "c", "kind": "shell", "run": "report {{trigger.number}}" },
    ] }));
    fake.shell_results.lock().unwrap().push_back(json!({ "error": "ended by the quit" }));
    for n in 1..=2 {
        send(&engine, push(n));
        settle().await;
    }

    engine.stop();
    gate.add_permits(9);
    settle().await;
    assert_eq!(commands(&fake), ["build 1"]);
    assert_eq!(statuses(&engine), ["running", "queued"]);

    let (engine, fake) = restart(&dir, local_settings());
    engine.start();
    settle().await;
    assert_eq!(commands(&fake), ["build 2", "report 2"]);
    assert_eq!(statuses(&engine), ["failure", "success"]);
    assert_eq!(messages(&engine)[0], INTERRUPTED);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_run_whose_turn_comes_during_a_quit_stays_queued() {
    let (engine, _, dir, _, _gate) = held_builds("quit-turn").await;
    for n in 1..=2 {
        send(&engine, push(n));
        settle().await;
    }

    // Its turn comes at once here, and the quit is already under way.
    let (engine, fake) = restart(&dir, local_settings());
    engine.stop();
    engine.start();
    settle().await;
    assert!(commands(&fake).is_empty());
    assert_eq!(statuses(&engine), ["failure", "queued"]);

    let (engine, fake) = restart(&dir, local_settings());
    engine.start();
    settle().await;
    assert_eq!(commands(&fake), ["build 2"]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn an_event_that_arrives_during_a_quit_runs_after_the_restart() {
    let (engine, fake, dir, _, _gate) = held_builds("quit-arrival").await;
    // The workflow is free: nothing else would keep the event.
    engine.stop();
    for n in 1..=2 {
        send(&engine, push(n));
        settle().await;
    }
    assert!(commands(&fake).is_empty());
    assert_eq!(statuses(&engine), ["queued", "queued"]);

    let (engine, fake) = restart(&dir, local_settings());
    engine.start();
    settle().await;
    assert_eq!(commands(&fake), ["build 1", "build 2"]);
    assert_eq!(statuses(&engine), ["success", "success"]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn an_event_a_quit_catches_in_its_setup_check_runs_first_after_the_restart() {
    let (engine, fake, dir, id, _gate) = held_builds("quit-caught").await;
    let build = |n: u32| format!("hypergate run --with key -- build {n}");
    engine.update(&id, &json!({ "steps": [{ "id": "b", "name": "b", "kind": "shell", "run": build(0).replace('0', "{{trigger.number}}") }] }));

    // The first has its turn; the check never answers, as when the quit cuts it short.
    for n in 1..=2 {
        send(&engine, push(n));
        settle().await;
    }
    let check = "hypergate run --check --with key";
    assert_eq!(commands(&fake), [check]);
    assert_eq!(statuses(&engine), ["queued", "queued"]);
    engine.stop();

    let (engine, fake) = restart(&dir, local_settings());
    engine.start();
    settle().await;
    assert_eq!(commands(&fake), [check, &build(1), check, &build(2)]);
    assert_eq!(statuses(&engine), ["success", "success"]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn an_event_that_cannot_be_stored_still_runs() {
    let (engine, fake, dir, id, gate) = held_builds("event-no-store").await;
    std::fs::create_dir_all(dir.join("workflow-events.json").join("x")).unwrap();
    gate.add_permits(1);
    send(&engine, push(1));
    settle().await;
    assert_eq!(commands(&fake), ["build 1"]);
    assert_eq!(statuses(&engine), ["success"]);

    // One that waited in memory still stops for a workflow turned off meanwhile.
    for n in 2..=3 {
        send(&engine, push(n));
        settle().await;
    }
    engine.update(&id, &json!({ "enabled": false }));
    gate.add_permits(9);
    settle().await;
    assert_eq!(commands(&fake), ["build 1", "build 2"]);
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

/// A mention as Nekko Cloud hands it over, already claimed on GitHub.
fn offer(n: u32) -> Value {
    json!({ "kind": "connector", "connector": "github", "event": "github_mention", "repo": "o/r",
        "payload": { "number": n, "claimed": "true" } })
}

#[tokio::test]
async fn a_waiting_nekko_cloud_request_resumes_still_claimed() {
    let (engine, fake, dir, id, _gate) = held_builds("quit-offer").await;
    engine.update(&id, &json!({
        "triggers": [{ "id": "t1", "kind": "connector", "connector": "github", "repo": "o/r", "event": "github_mention" }],
        "steps": [{ "id": "b", "name": "b", "kind": "shell", "run": "answer {{trigger.number}} {{trigger.claimed}}" }],
    }));
    for n in 1..=2 {
        send(&engine, offer(n));
        settle().await;
    }
    assert_eq!(commands(&fake), ["answer 1 true"]);
    assert_eq!(statuses(&engine), ["running", "queued"]);

    let (engine, fake) = restart(&dir, local_settings());
    engine.start();
    settle().await;
    assert_eq!(commands(&fake), ["answer 2 true"], "the waiting one once, the started one not again");
    assert_eq!(statuses(&engine), ["failure", "success"]);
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
    // The same event in another repo has a line of its own.
    polled(&engine, "o/c", "pr_opened").await;
    list_page(&fake, "o/a", page(&(1..=60).collect::<Vec<_>>()));
    engine.tick_listeners().await;
    settle().await;

    list_page(&fake, "o/a", page(&[61]));
    list_page(&fake, "o/b", page_of("workflow_run_failed", &[7]));
    list_page(&fake, "o/c", page(&[8]));
    engine.tick_listeners().await;
    settle().await;
    assert_eq!(polls_of(&fake, "o/a"), 1);
    assert_eq!(commands(&fake), ["o/a 1", "o/b 7", "o/c 8"]);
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

/* ---------------------- one list for every automation (#5803) ---------------------- */

use nekko_automation::one_list;

fn task(id: &str, extra: Value) -> Value {
    let mut t = json!({ "id": id, "title": format!("Task {id}"), "kind": "recurring", "prompt": "Check it",
        "intervalMs": 3_600_000, "status": "active", "createdAt": 5, "runCount": 2, "lastRunAt": 1_000,
        "nextRunAt": 5_000, "lastSessionId": format!("chat-{id}"), "lastResult": "All fine." });
    for (k, v) in extra.as_object().unwrap() {
        t[k] = v.clone();
    }
    t
}

fn write(dir: &Path, name: &str, v: &Value) {
    std::fs::write(dir.join(name), v.to_string()).unwrap();
}

fn read(dir: &Path, name: &str) -> Value {
    serde_json::from_slice(&std::fs::read(dir.join(name)).unwrap()).unwrap()
}

fn has_chat(fake: &Fake, id: &str) {
    fake.sessions
        .lock()
        .unwrap()
        .insert(id.into(), json!({ "id": id, "messages": [{ "role": "user", "content": "hi" }] }));
}

#[tokio::test]
async fn chat_tasks_move_into_the_one_list_with_everything_they_had() {
    let (engine, fake, dir) = engine_with("one-list-move", local_settings());
    *fake.now.lock().unwrap() = 2_000.0;
    let stored = json!([
        task("every", json!({ "runPolicy": "always", "providerId": "p", "modelId": "m", "profileId": "p_home", "workspaceId": "ws" })),
        task("once", json!({ "kind": "scheduled", "runAt": 9_000, "nextRunAt": 9_000, "runCount": 0, "lastRunAt": null, "lastResult": null })),
        task("paused", json!({ "status": "paused" })),
        task("over", json!({ "kind": "scheduled", "runAt": 900, "nextRunAt": null, "status": "done" })),
        task("broke", json!({ "status": "error", "nextRunAt": null, "lastResult": "Run failed: no" })),
        task("agent", json!({ "kind": "background", "keepAlive": "forever" })),
        task("sum", json!({ "system": "whatIDid.day", "digestMs": 86_400_000 })),
        { "title": "no id", "kind": "recurring" },
        "not a task",
    ]);
    write(&dir, "tasks.json", &stored);
    assert_eq!(engine.move_tasks(), Ok(5));
    assert_eq!(read(&dir, one_list::BACKUP), stored, "the copy from before");
    let left: Vec<Value> = read(&dir, "tasks.json").as_array().unwrap().clone();
    assert_eq!(left.len(), 4, "background agents, system ones and what is not a task stay: {left:?}");

    let as_tasks = engine.chat_tasks();
    let by = |id: &str| as_tasks.iter().find(|t| t["id"] == id).unwrap().clone();
    for (id, was) in stored.as_array().unwrap()[..5].iter().map(|t| (t["id"].as_str().unwrap(), t)) {
        let now = by(id);
        for k in [
            "title",
            "kind",
            "prompt",
            "status",
            "createdAt",
            "runCount",
            "lastSessionId",
            "runPolicy",
            "providerId",
            "modelId",
            "workspaceId",
            "profileId",
        ] {
            assert_eq!(now.get(k), was.get(k), "{id}.{k}");
        }
        for k in ["lastResult", "lastRunAt"] {
            assert_eq!(now.get(k), was.get(k).filter(|v| !v.is_null()), "{id}.{k}");
        }
    }
    assert_eq!(by("every")["nextRunAt"], json!(5_000));
    assert_eq!(by("once")["nextRunAt"], json!(9_000));
    assert!(by("paused").get("nextRunAt").is_none());

    // Again: nothing is left to move, and the first copy stays.
    assert_eq!(engine.move_tasks(), Ok(0));
    assert_eq!(engine.list().len(), 5);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_move_cut_short_finishes_without_doubling_and_an_older_versions_tasks_join_later() {
    let (engine, _fake, dir) = engine_with("one-list-crash", local_settings());
    // Stopped after the automations were written and before the tasks went.
    write(&dir, "tasks.json", &json!([task("a", json!({})), task("b", json!({}))]));
    write(&dir, "workflows.json", &json!([one_list::from_task(&task("a", json!({ "title": "Kept" })), 1.0)]));
    assert_eq!(engine.move_tasks(), Ok(1));
    let names: Vec<Value> =
        read(&dir, "workflows.json").as_array().unwrap().iter().map(|w| w["name"].clone()).collect();
    assert_eq!(names, [json!("Kept"), json!("Task b")]);
    assert_eq!(read(&dir, "tasks.json"), json!([]));
    // Back on an older version a task was added; the next update takes it in.
    write(&dir, "tasks.json", &json!([task("c", json!({}))]));
    assert_eq!(engine.move_tasks(), Ok(1));
    assert_eq!(engine.list().len(), 3);
    assert_eq!(read(&dir, one_list::BACKUP).as_array().unwrap().len(), 2, "the first copy");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_damaged_file_is_left_alone_and_loses_nothing() {
    let (engine, _fake, dir) = engine_with("one-list-damaged", local_settings());
    std::fs::write(dir.join("tasks.json"), "[{\"id\":\"a\",").unwrap();
    assert!(engine.move_tasks().is_err());
    assert_eq!(std::fs::read_to_string(dir.join("tasks.json")).unwrap(), "[{\"id\":\"a\",");
    let tasks = json!([task("a", json!({}))]);
    write(&dir, "tasks.json", &tasks);
    std::fs::write(dir.join("workflows.json"), "{ torn").unwrap();
    assert!(engine.move_tasks().is_err());
    assert_eq!(std::fs::read_to_string(dir.join("workflows.json")).unwrap(), "{ torn");
    assert_eq!(read(&dir, "tasks.json"), tasks, "still there for the version that reads it");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_run_due_during_the_move_happens_once_in_its_own_chat() {
    let (engine, fake, dir) = engine_with("one-list-due", local_settings());
    *fake.now.lock().unwrap() = 6_000.0;
    has_chat(&fake, "chat-late");
    has_chat(&fake, "chat-cut");
    write(
        &dir,
        "tasks.json",
        &json!([
            task("late", json!({ "kind": "scheduled", "runAt": 5_000 })),
            // Its run was cut short: active, with no next run.
            task("cut", json!({ "nextRunAt": null })),
        ]),
    );
    engine.move_tasks().unwrap();
    assert_eq!(engine.due(6_000.0), ["late", "cut"]);
    for id in ["late", "cut"] {
        fake.replies.lock().unwrap().push_back(json!({ "reply": "Done it." }));
        assert_eq!(engine.dispatch_scheduled(id).await.unwrap()["status"], "success");
    }
    let turns = fake.turns.lock().unwrap().clone();
    assert_eq!(turns.len(), 2);
    assert_eq!(
        (&turns[0]["sessionId"], &turns[0]["text"]),
        (&json!("chat-late"), &json!("Check it")),
        "as the person wrote it"
    );
    assert!(fake.log.lock().unwrap().is_empty(), "no chat was made or renamed");
    assert!(engine.due(6_001.0).is_empty(), "neither is due again");
    let tasks = engine.chat_tasks();
    assert_eq!((&tasks[0]["status"], &tasks[0]["lastResult"]), (&json!("done"), &json!("Done it.")));
    assert!(tasks[0].get("nextRunAt").is_none());
    assert_eq!(tasks[1]["nextRunAt"], json!(6_000 + 3_600_000));
    assert_eq!(engine.due(6_000.0 + 3_600_000.0), ["cut"]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_failed_once_run_says_why_and_resuming_it_runs_it_again() {
    let (engine, fake, dir) = engine_with("one-list-fail", local_settings());
    *fake.now.lock().unwrap() = 6_000.0;
    has_chat(&fake, "chat-late");
    write(&dir, "tasks.json", &json!([task("late", json!({ "kind": "scheduled", "runAt": 5_000 }))]));
    engine.move_tasks().unwrap();
    fake.replies.lock().unwrap().push_back(json!({ "reply": "", "event": "Your plan refuses this." }));
    engine.dispatch_scheduled("late").await.unwrap();
    let t = engine.chat_tasks()[0].clone();
    assert_eq!((&t["status"], &t["lastResult"]), (&json!("error"), &json!("Run failed: Your plan refuses this.")));
    // Turned off and on again by a client that knows tasks: due now, once.
    *fake.now.lock().unwrap() = 7_000.0;
    engine.update_chat_task("late", &json!({ "status": "active" }));
    assert_eq!(engine.chat_tasks()[0]["status"], "active");
    assert_eq!(engine.due(7_000.0), ["late"]);
    // Pausing says nothing about how it ended.
    engine.update_chat_task("late", &json!({ "status": "paused" }));
    assert_eq!(engine.chat_tasks()[0]["status"], "paused");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn an_older_version_still_finds_a_schedule_it_can_run() {
    let once = one_list::from_task(&task("a", json!({ "kind": "scheduled", "nextRunAt": 1_800_000_000_000i64 })), 1.0);
    // What a version without `runAt` or `startAt` reads: a cron or an interval.
    assert!(rules::is_valid_cron(once["triggers"][0]["cron"].as_str().unwrap()), "{once}");
    let mut older = once.clone();
    older["triggers"][0].as_object_mut().unwrap().remove("runAt");
    let at = rules::next_scheduled_run(&chrono::Local, &older, 1_799_999_000_000.0).unwrap();
    assert!((1_800_000_000_000.0 - at).abs() < 60_000.0, "to the minute: {at}");
    let every = one_list::from_task(&task("b", json!({})), 1.0);
    assert_eq!(every["triggers"][0]["intervalMs"], json!(3_600_000));
}

/// An automation made in a chat and later changed to start on an event keeps
/// its chat; a run an event started still has to say which event.
#[tokio::test]
async fn a_chat_automation_started_by_an_event_is_told_the_event() {
    let (engine, fake, dir) = engine_with("one-list-event", local_settings());
    engine.adopt(&task("a", json!({}))).unwrap();
    let on_pr = json!([{ "id": "g", "kind": "connector", "connector": "github", "event": "pr_opened", "repo": "o/r" }]);
    engine.update("a", &json!({ "triggers": on_pr })).unwrap();
    let runs = engine.dispatch_event(&pr_event("OWNER", false)).await;
    assert_eq!(runs.len(), 1, "{runs:?}");
    engine.run("a").await.unwrap();
    let turns = fake.turns.lock().unwrap().clone();
    let text = |i: usize| turns[i]["text"].as_str().unwrap().to_string();
    assert!(text(0).contains("## Workflow step") && text(0).contains("o/r"), "{}", text(0));
    assert!(!text(1).contains("## Workflow step"), "by hand, the prompt goes as it was written: {}", text(1));
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_task_clients_changes_reach_the_automation() {
    let (engine, fake, dir) = engine_with("one-list-patch", local_settings());
    *fake.now.lock().unwrap() = 2_000.0;
    engine.adopt(&task("a", json!({}))).unwrap();
    engine.update_chat_task(
        "a",
        &json!({ "title": "New", "prompt": "Ask this", "intervalMs": 1_000, "nextRunAt": 8_000 }),
    );
    let t = engine.chat_tasks()[0].clone();
    assert_eq!((&t["title"], &t["prompt"]), (&json!("New"), &json!("Ask this")));
    assert_eq!((&t["intervalMs"], &t["nextRunAt"]), (&json!(60_000), &json!(8_000)), "a minute at least");
    let copy = engine.duplicate("a").await.unwrap().unwrap();
    assert!(copy.get("chat").is_none(), "a copy does not write in the first one's chat");
    engine.delete("a").await;
    assert!(engine.chat_tasks().is_empty());
    let _ = std::fs::remove_dir_all(&dir);
}

const GMAIL_RUN: &str = "hypergate run --agent a --with gmail -- python3 invoice.py run";

fn needs_gmail() -> Value {
    json!({ "error": "Command failed (exit code 78)", "code": 78,
        "stderr": "hypergate: Gmail isn't set up yet.\nhypergate: needs-setup id=gmail name=\"Gmail\"" })
}

#[tokio::test]
async fn what_nobody_set_up_is_asked_for_and_makes_no_run() {
    let mut settings = local_settings();
    settings["connectors"] = json!([]);
    let (engine, fake, dir) = engine_with("needs", settings.clone());
    let wf = engine
        .create(&json!({ "name": "Invoice", "steps": [
            { "id": "draft", "name": "Draft", "kind": "shell", "run": GMAIL_RUN },
            { "id": "send", "name": "Send", "kind": "shell", "run": GMAIL_RUN },
            { "id": "tell", "name": "Tell me", "kind": "action", "run": "slack.postMessage", "params": { "channel": "U1", "text": "done" } },
        ] }))
        .await
        .unwrap();
    let id = wf["id"].as_str().unwrap();
    fake.shell_results.lock().unwrap().push_back(needs_gmail());
    assert!(engine.run(id).await.is_none());
    assert!(engine.runs(None).is_empty(), "a missing account is not a failed run");
    let saved = engine.list()[0].clone();
    assert_eq!(
        saved["needs"],
        json!([
            { "kind": "hypergate", "id": "gmail", "label": "Gmail", "stepIds": ["draft", "send"] },
            { "kind": "connector", "id": "slack", "label": "Slack", "stepIds": ["tell"] },
        ])
    );
    assert!(saved.get("lastStatus").is_none());
    // The same sign-in was asked about once, and nothing but the check ran.
    assert_eq!(commands(&fake), ["hypergate run --check --agent a --with gmail"]);

    // Connected: the screen's check clears it and a run goes ahead.
    // A workspace signed in to in the browser is as good as a token.
    let mut signed_in = settings.clone();
    signed_in["connectorAccounts"] =
        json!([{ "id": "s1", "provider": "slack", "account": "Labs", "products": { "slack": { "on": true } } }]);
    *fake.settings.lock().unwrap() = signed_in;
    assert_eq!(engine.route("workflow:checkSetup", &[json!(id)]).await.unwrap(), json!([]));
    assert_eq!(engine.run(id).await.unwrap()["status"], "success");
    let config = fake.actions.lock().unwrap()[0]["config"].clone();
    assert_eq!(config, json!({ "kind": "slack", "connected": true, "via": "accounts" }), "the host adds the token");
    settings["connectors"] = json!([{ "kind": "slack", "connected": true, "token": "x" }]);
    *fake.settings.lock().unwrap() = settings;
    assert_eq!(engine.route("workflow:checkSetup", &[json!(id)]).await.unwrap(), json!([]));
    assert!(engine.list()[0].get("needs").is_none());
    assert_eq!(engine.run(id).await.unwrap()["status"], "success");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_due_schedule_that_needs_setup_looks_again_now_and_then_and_runs_once_connected() {
    let (engine, fake, dir) = engine_with("needs-schedule", local_settings());
    engine
        .create(
            &json!({ "name": "Invoice", "steps": [{ "id": "d", "name": "Draft", "kind": "shell", "run": GMAIL_RUN }],
            "triggers": [{ "id": "t", "kind": "schedule", "intervalMs": 60_000 }] }),
        )
        .await
        .unwrap();
    let id = engine.list()[0]["id"].as_str().unwrap().to_string();
    *fake.now.lock().unwrap() = 100_000.0;
    fake.shell_results.lock().unwrap().push_back(needs_gmail());
    assert_eq!(engine.due(100_000.0), std::slice::from_ref(&id));
    assert!(engine.dispatch_scheduled(&id).await.is_none());
    assert!(engine.dispatch_scheduled(&id).await.is_none());
    assert_eq!(commands(&fake).len(), 1, "the next tick does not ask again");
    // Five minutes on it asks again, is connected by now, and the late run happens.
    *fake.now.lock().unwrap() = 500_000.0;
    assert_eq!(engine.dispatch_scheduled(&id).await.unwrap()["status"], "success");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn an_event_that_finds_setup_missing_leaves_a_trace() {
    let mut settings = local_settings();
    settings["connectors"] = json!([]);
    let (engine, _fake, dir) = engine_with("needs-event", settings);
    engine
        .create(&json!({ "name": "Tell", "steps": [{ "id": "t", "name": "Tell", "kind": "action", "run": "slack.postMessage", "params": {} }],
            "triggers": [{ "id": "g", "kind": "git", "provider": "github", "events": ["push"] }] }))
        .await
        .unwrap();
    let runs = engine.dispatch_event(&push(1)).await;
    assert_eq!(runs[0]["status"], "cancelled");
    assert!(runs[0]["message"].as_str().unwrap().contains("finish setting"));
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_run_that_stops_for_a_known_reason_says_which_in_plain_words() {
    let (engine, fake, dir) = engine_with("reasons", local_settings());
    let make = |kind: &str, run: &str| json!({ "name": "N", "steps": [{ "id": "s", "name": "Tell me", "kind": kind, "run": run, "params": {} }] });
    let wf = engine.create(&make("action", "slack.postMessage")).await.unwrap();
    fake.action_results
        .lock()
        .unwrap()
        .push_back(json!({ "output": "Slack postMessage failed: token_revoked", "isError": true }));
    let run = engine.run(wf["id"].as_str().unwrap()).await.unwrap();
    assert_eq!(run["reason"]["kind"], "signIn");
    assert_eq!(run["message"], "\"Tell me\" is signed out of Slack. Sign in again to carry on.");

    // An older Hypergate, with no check and its old words.
    let wf = engine.create(&make("shell", GMAIL_RUN)).await.unwrap();
    let old = "hypergate: /api/credentials/resolve failed (403): not permitted: gmail";
    fake.shell_results.lock().unwrap().extend([
        json!({ "error": "Command failed (exit code 2)", "code": 2, "stderr": "unexpected argument '--check'" }),
        json!({ "error": "Command failed (exit code 1)", "code": 1, "stderr": old }),
    ]);
    let run = engine.run(wf["id"].as_str().unwrap()).await.unwrap();
    assert_eq!(run["reason"]["kind"], "setup");
    assert!(!run["message"].as_str().unwrap().contains("403"));
    // The raw text stays on the step, for the details.
    assert!(run["steps"][0]["output"].as_str().unwrap().contains("403"));

    // Anything else keeps its own words and has no reason.
    let wf = engine.create(&make("shell", "npm test")).await.unwrap();
    fake.shell_results
        .lock()
        .unwrap()
        .push_back(json!({ "error": "Command failed (exit code 1)", "code": 1, "stderr": "1 failing" }));
    let run = engine.run(wf["id"].as_str().unwrap()).await.unwrap();
    assert!(run.get("reason").is_none());
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(start_paused = true)]
async fn a_step_that_may_retry_waits_for_the_network() {
    let (engine, fake, dir) = engine_with("network", local_settings());
    let wf = engine
        .create(&json!({ "name": "N", "steps": [{ "id": "s", "name": "S", "kind": "shell", "run": "curl x", "retries": 1 }] }))
        .await
        .unwrap();
    fake.shell_results
        .lock()
        .unwrap()
        .push_back(json!({ "error": "x", "code": 6, "stderr": "curl: (6) Could not resolve host: x" }));
    let before = tokio::time::Instant::now();
    let run = engine.run(wf["id"].as_str().unwrap()).await.unwrap();
    assert_eq!(run["status"], "success");
    assert!(before.elapsed().as_secs() >= 60);
    assert!(run.get("retryAt").is_none());
    let _ = std::fs::remove_dir_all(&dir);
}

/* ------------------- a step that waits for a yes (#5806) ------------------- */

/// Draft, ask, send: the folder holds the file it shows.
async fn asking(name: &str) -> (Arc<Workflows>, Arc<Fake>, std::path::PathBuf, String) {
    let (engine, fake, dir) = engine_with(name, json!({}));
    std::fs::create_dir_all(dir.join("folder")).unwrap();
    std::fs::write(dir.join("folder/a.pdf"), "one").unwrap();
    let mut settings = local_settings();
    settings["workspaces"] = json!([{ "id": "w", "path": dir.join("folder").to_string_lossy() }]);
    settings["connectorAccounts"] =
        json!([{ "id": "g", "account": "me@x.com", "products": { "gmail": { "on": true, "compose": true } } }]);
    *fake.settings.lock().unwrap() = settings;
    fake.shell_results
        .lock()
        .unwrap()
        .push_back(json!({ "stdout": "Dear Sam", "stderr": "hypergate run: injecting 1 credential(s) into `make`" }));
    let wf = engine
        .create(&json!({ "name": "Invoice", "steps": [
            { "id": "draft", "name": "Draft", "kind": "shell", "run": "make" },
            { "id": "ask", "name": "Ask", "kind": "approve", "run": "{{steps.draft.output}}", "files": ["a.pdf"], "editable": true },
            { "id": "send", "name": "Send", "kind": "action", "run": "gmail.sendDraft", "params": { "draftId": "d1" }, "retries": 3 },
            { "id": "done", "name": "Done", "kind": "shell", "run": "log" },
        ], "triggers": [{ "id": "t", "kind": "schedule", "intervalMs": 1000 }] }))
        .await
        .unwrap();
    let id = wf["id"].as_str().unwrap().to_string();
    (engine, fake, dir, id)
}

fn say(run: &Value, yes: bool) -> Value {
    json!({ "runId": run["id"], "hash": run["approval"]["hash"], "yes": yes })
}

async fn settled(engine: &Arc<Workflows>, id: &Value) -> Value {
    for _ in 0..400 {
        let run = engine.runs(None).into_iter().find(|r| r["id"] == *id).unwrap();
        if run["status"] != "running" {
            return run;
        }
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    panic!("the run never settled");
}

#[tokio::test]
async fn a_waiting_run_holds_nothing_survives_a_restart_and_sends_once() {
    let (engine, fake, dir, id) = asking("ask-restart").await;
    let run = engine.run(&id).await.unwrap();
    assert_eq!(run["status"], "waiting", "{run}");
    assert_eq!(run["approval"]["text"], "Dear Sam");
    assert_eq!(run["approval"]["files"][0]["name"], "a.pdf");
    assert!(run.get("endedAt").is_none());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let paused = std::fs::metadata(dir.join("workflow-paused.json")).unwrap();
        assert_eq!(paused.permissions().mode() & 0o777, 0o600);
    }
    // Nothing is sent, no model turn was taken, and the call has returned.
    assert!(fake.actions.lock().unwrap().is_empty() && fake.turns.lock().unwrap().is_empty());
    // Neither the schedule nor Run starts another beside it.
    assert!(engine.due(1e12).is_empty());
    assert_eq!(engine.run(&id).await.unwrap()["id"], run["id"]);
    assert_eq!(engine.runs(None).len(), 1);

    let clock = fake.clone();
    let ids = Arc::new(|| "later".to_string());
    let again = Workflows::new(&dir, fake.clone(), Arc::new(move || *clock.now.lock().unwrap()), ids);
    again.reconcile();
    assert_eq!(again.runs(None)[0]["status"], "waiting");
    let mut yes = say(&run, true);
    yes["text"] = json!("Dear Samantha");
    assert_eq!(again.answer(&yes)["ok"], true);
    let run = settled(&again, &run["id"]).await;
    assert_eq!(run["status"], "success", "{run}");
    assert_eq!(run["approval"]["text"], "Dear Samantha");
    assert_eq!(fake.actions.lock().unwrap().len(), 1);
    assert_eq!(fake.shells.lock().unwrap().len(), 2, "the steps before it did not run again");
    assert_eq!(std::fs::read_to_string(dir.join("workflow-paused.json")).unwrap().trim(), "{}");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn the_first_of_two_answers_wins() {
    let (engine, fake, dir, id) = asking("ask-two").await;
    let run = engine.run(&id).await.unwrap();
    let (a, b) = (engine.clone(), engine.clone());
    let (yes, no) = (say(&run, true), say(&run, false));
    let (x, y) = tokio::join!(tokio::spawn(async move { a.answer(&yes) }), tokio::spawn(async move { b.answer(&no) }));
    let (x, y) = (x.unwrap(), y.unwrap());
    assert!(x["ok"] != y["ok"], "{x} {y}");
    let lost = if x["ok"] == true { &y } else { &x };
    assert_eq!(lost["why"], "answered");
    let run = settled(&engine, &run["id"]).await;
    let sent = fake.actions.lock().unwrap().len();
    assert_eq!(
        (sent, run["status"].as_str().unwrap()),
        if x["ok"] == true { (1, "success") } else { (0, "cancelled") }
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_file_changed_before_or_after_the_yes_asks_again() {
    let (engine, fake, dir, id) = asking("ask-changed").await;
    let run = engine.run(&id).await.unwrap();
    std::fs::write(dir.join("folder/a.pdf"), "two").unwrap();
    let said = engine.answer(&say(&run, true));
    assert_eq!((said["ok"].clone(), said["why"].clone()), (json!(false), json!("changed")));
    let next = &said["run"];
    assert_eq!((next["status"].clone(), next["approval"]["changed"].clone()), (json!("waiting"), json!(true)));
    assert_ne!(next["approval"]["hash"], run["approval"]["hash"]);
    // The old question's yes is worth nothing.
    assert_eq!(engine.answer(&say(&run, true))["why"], "changed");
    assert!(fake.actions.lock().unwrap().is_empty());
    // And a no needs no file.
    std::fs::remove_file(dir.join("folder/a.pdf")).unwrap();
    assert_eq!(engine.answer(&say(next, false))["ok"], true);
    let run = settled(&engine, &run["id"]).await;
    assert_eq!(run["status"], "cancelled");
    assert!(run["message"].as_str().unwrap().contains("not now"), "{run}");
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn no_answer_is_never_a_yes() {
    let (engine, fake, dir, id) = asking("ask-late").await;
    let run = engine.run(&id).await.unwrap();
    *fake.now.lock().unwrap() = run["approval"]["expiresAt"].as_f64().unwrap();
    assert_eq!(engine.answer(&say(&run, true))["why"], "expired");
    let run = engine.runs(None)[0].clone();
    assert_eq!(run["status"], "cancelled");
    assert!(run["message"].as_str().unwrap().contains("Nobody answered"));
    assert!(fake.actions.lock().unwrap().is_empty());
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn one_yes_is_for_one_sending_and_a_failed_one_is_not_repeated() {
    let (engine, fake, dir, id) = asking("ask-once").await;
    let steps = json!([
        { "id": "ask", "name": "Ask", "kind": "approve", "run": "Send it?" },
        { "id": "send", "name": "Send", "kind": "action", "run": "gmail.sendDraft", "params": { "draftId": "d1" }, "retries": 3, "continueOnError": true },
        { "id": "more", "name": "Send more", "kind": "action", "run": "gmail.sendDraft", "params": { "draftId": "d2" } },
    ]);
    engine.update(&id, &json!({ "steps": steps }));
    fake.action_results.lock().unwrap().push_back(json!({ "output": "timed out", "isError": true }));
    let run = engine.run(&id).await.unwrap();
    assert_eq!(engine.answer(&say(&run, true))["ok"], true);
    let run = settled(&engine, &run["id"]).await;
    assert_eq!(fake.actions.lock().unwrap().len(), 1);
    assert_eq!(run["status"], "failure");
    assert!(run["message"].as_str().unwrap().contains("asks you first"), "{run}");
    let _ = std::fs::remove_dir_all(&dir);
}

/* ----------------------- when it keeps failing (#5816) ----------------------- */

/// An automation with one command, started by a push.
async fn on_push(name: &str, extra: Value) -> (Arc<Workflows>, Arc<Fake>, std::path::PathBuf, String) {
    let (engine, fake, dir) = engine_with(name, local_settings());
    let mut wf = json!({ "name": "Build", "steps": [{ "id": "b", "name": "Build it", "kind": "shell", "run": "make" }],
        "triggers": [{ "id": "g", "kind": "git", "provider": "github", "events": ["push"] }] });
    wf.as_object_mut().unwrap().extend(extra.as_object().cloned().unwrap());
    let id = engine.create(&wf).await.unwrap()["id"].as_str().unwrap().to_string();
    (engine, fake, dir, id)
}

/// One push whose command ends with `result`, a second after the last.
async fn pushed(engine: &Arc<Workflows>, fake: &Fake, result: Value) -> Vec<Value> {
    *fake.now.lock().unwrap() += 1_000.0;
    fake.shell_results.lock().unwrap().push_back(result);
    engine.dispatch_event(&push(1)).await
}

fn broken() -> Value {
    json!({ "error": "Command failed (exit code 2)", "code": 2, "stderr": "no rule to make target" })
}

#[tokio::test]
async fn an_automation_that_keeps_failing_pauses_itself_once() {
    let (engine, fake, dir, id) = on_push("autopause", json!({})).await;
    for n in 1..=2 {
        let run = pushed(&engine, &fake, broken()).await[0].clone();
        assert_eq!((&run["failStreak"], run.get("pausedIt")), (&json!(n), None));
        assert_eq!(engine.list()[0]["enabled"], true);
    }
    let changed = engine.list()[0]["updatedAt"].clone();
    // The count is on disk: a restart does not forget it.
    let clock = fake.clone();
    let ids = Arc::new(Mutex::new(100u32));
    let engine = Workflows::new(
        &dir,
        fake.clone(),
        Arc::new(move || *clock.now.lock().unwrap()),
        Arc::new(move || {
            let mut n = ids.lock().unwrap();
            *n += 1;
            format!("id-{n}")
        }),
    );
    let run = pushed(&engine, &fake, broken()).await[0].clone();
    assert_eq!(run["pausedIt"], true);
    let wf = engine.list()[0].clone();
    assert_eq!(wf["enabled"], false);
    assert_eq!(wf["autoPaused"], json!({ "at": 4000, "failures": 3, "since": 2000, "runId": run["id"] }));
    assert_eq!(wf["updatedAt"], changed, "a fix proposed before the pause can still be kept");
    assert!(pushed(&engine, &fake, broken()).await.is_empty(), "paused: the next push starts nothing");
    // A person's Run still works, counts for nothing and turns nothing on.
    fake.shell_results.lock().unwrap().clear();
    fake.shell_results.lock().unwrap().push_back(broken());
    let run = engine.run(&id).await.unwrap();
    assert_eq!((run["status"].as_str(), run.get("failStreak"), run.get("pausedIt")), (Some("failure"), None, None));
    assert_eq!(engine.run(&id).await.unwrap()["status"], "success");
    assert_eq!(engine.list()[0]["enabled"], false);
    assert_eq!(engine.list()[0]["autoPaused"], wf["autoPaused"], "said once, and still said");
    // On again: a fresh count.
    let on = engine.update(&id, &json!({ "enabled": true })).unwrap();
    assert!(on.get("autoPaused").is_none());
    assert_eq!(pushed(&engine, &fake, broken()).await[0]["failStreak"], 1);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn only_failures_of_the_automation_itself_count() {
    let (engine, fake, dir, id) = on_push("autopause-counts", json!({})).await;
    let offline = json!({ "error": "failed", "code": 6, "stderr": "curl: (6) Could not resolve host: x" });
    let signed_out =
        json!({ "error": "failed", "code": 78, "stderr": "hypergate: needs-setup id=gmail name=\"Gmail\"" });
    let count = || engine.list()[0].pointer("/failStreak/count").cloned();
    for _ in 0..2 {
        pushed(&engine, &fake, broken()).await;
    }
    for known in [&offline, &signed_out, &offline, &signed_out] {
        let run = pushed(&engine, &fake, known.clone()).await[0].clone();
        assert_eq!((run["status"].as_str(), run.get("failStreak")), (Some("failure"), None), "{run}");
        assert_eq!(count(), Some(json!(2)), "it neither counts nor starts the count again");
        engine.route("workflow:checkSetup", &[json!(id)]).await.unwrap();
    }
    assert_eq!(engine.list()[0]["enabled"], true);
    // One that passed starts the count again, and so does a change to its steps.
    pushed(&engine, &fake, json!({ "stdout": "ok" })).await;
    assert_eq!(count(), None);
    pushed(&engine, &fake, broken()).await;
    let steps = json!([{ "id": "b", "name": "Build it", "kind": "shell", "run": "make all" }]);
    engine.update(&id, &json!({ "steps": steps })).unwrap();
    assert_eq!(count(), None);
    // No client can write the engine's own marks.
    let wf = engine.update(&id, &json!({ "autoPaused": { "at": 1 }, "failStreak": { "count": 9 } })).unwrap();
    assert!(wf.get("autoPaused").is_none() && wf.get("failStreak").is_none());
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_no_an_expiry_and_a_cancel_are_not_failures() {
    for how in ["no", "expiry", "cancel"] {
        let (engine, fake, dir, _) = on_push(
            &format!("autopause-{how}"),
            json!({ "steps": [{ "id": "a", "name": "Ask", "kind": "approve", "run": "Go?" }] }),
        )
        .await;
        for _ in 0..4 {
            *fake.now.lock().unwrap() += 1_000.0;
            let run = engine.dispatch_event(&push(1)).await[0].clone();
            assert_eq!(run["status"], "waiting");
            match how {
                "no" => {
                    engine.answer(&say(&run, false));
                }
                "expiry" => engine.expire_waiting(f64::MAX),
                _ => engine.cancel(run["id"].as_str().unwrap()),
            }
            assert_eq!(settled(&engine, &run["id"]).await["status"], "cancelled");
        }
        let wf = engine.list()[0].clone();
        assert!(wf["enabled"] == true && wf.get("failStreak").is_none(), "{how}: {wf}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[tokio::test]
async fn looking_into_a_stop_makes_one_chat_that_is_held_to_that_automation() {
    let (engine, fake, dir, id) = on_push("look", json!({ "localModelOnly": true })).await;
    let out = json!({ "error": "Command failed (exit code 2)", "stdout": "connecting\nlogin --password hunter22x\nno such table" });
    let run = pushed(&engine, &fake, out).await[0].clone();
    // Local only, and the default model is a cloud one: refused, never sent there.
    let e = engine.look(run["id"].as_str().unwrap()).await.unwrap_err();
    assert!(e.contains("local models only"), "{e}");
    engine.update(&id, &json!({ "providerId": "local", "modelId": "qwen" })).unwrap();
    let looked = engine.look(run["id"].as_str().unwrap()).await.unwrap();
    let text = looked["output"].as_str().unwrap();
    assert!(text.contains("no such table") && text.contains("exit code 2") && !text.contains("hunter22x"), "{text}");
    let sid = looked["sessionId"].as_str().unwrap();
    let (_, fields) = fake.fields.lock().unwrap()[sid].clone();
    assert_eq!(fields["automationFix"], json!({ "workflowId": id, "runId": run["id"] }));
    assert_eq!((&fields["offline"], &fields["providerId"]), (&json!(true), &json!("local")));
    assert_eq!(fields["mode"], "ask");
    // Pressed again: the same chat, with nothing to send.
    assert_eq!(engine.look(run["id"].as_str().unwrap()).await.unwrap(), json!({ "sessionId": sid }));
    assert!(fake.turns.lock().unwrap().is_empty(), "looking starts no turn by itself");
    assert_eq!(engine.runs(None).len(), 1, "and never runs the automation");
    // Only a run that failed can be looked into.
    let ok = pushed(&engine, &fake, json!({})).await[0].clone();
    assert!(engine.look(ok["id"].as_str().unwrap()).await.is_err());
    let _ = std::fs::remove_dir_all(&dir);
}

/// Every way the engine can fail a run, as the page gets it. The page's test
/// (`AutomationRunNotes.test.tsx`) reads the same file and says each in plain
/// words. A new failure in workflows.rs that is not here fails this test.
#[tokio::test]
async fn every_failure_the_engine_makes_is_one_the_page_can_say() {
    let step = |kind: &str, run: &str| json!({ "id": "x", "name": "Do it", "kind": kind, "run": run });
    let with = |mut s: Value, extra: Value| {
        s.as_object_mut().unwrap().extend(extra.as_object().cloned().unwrap());
        s
    };
    let shell = |r: Value| (vec![step("shell", "make")], json!({}), json!({ "shell": r }));
    let agent = |r: Value| (vec![step("prompt", "Look")], json!({}), json!({ "reply": r }));
    let loops = with(step("shell", "make"), json!({ "onSuccess": { "goto": "step", "stepId": "x" } }));
    let lost = with(step("shell", "make"), json!({ "onSuccess": { "goto": "step", "stepId": "gone" } }));
    // An untrusted pull request's checkout, where commands and questions are refused.
    let pr = json!({ "prCheckout": true, "event": "pr" });
    type Case = (&'static str, (Vec<Value>, Value, Value));
    let cases: Vec<Case> = vec![
        ("command", shell(broken())),
        ("time out", shell(json!({ "error": "x", "killed": true }))),
        ("network", shell(json!({ "error": "x", "stderr": "curl: (6) Could not resolve host: x" }))),
        (
            "setup",
            shell(json!({ "error": "x", "code": 78, "stderr": "hypergate: needs-setup id=gmail name=\"Gmail\"" })),
        ),
        (
            "access",
            shell(json!({ "error": "x", "code": 77, "stderr": "hypergate: needs-access id=gmail name=\"Gmail\"" })),
        ),
        ("circles", (vec![loops], json!({}), json!({}))),
        ("lost step", (vec![lost], json!({}), json!({}))),
        ("action", (vec![step("action", "slack.postMessage")], json!({}), json!({ "action": "channel_not_found" }))),
        ("signed out", (vec![step("action", "slack.postMessage")], json!({}), json!({ "action": "invalid_auth" }))),
        (
            "late setup",
            (
                vec![step("shell", "make"), with(step("action", "slack.postMessage"), json!({ "id": "y" }))],
                json!({}),
                json!({ "disconnect": true }),
            ),
        ),
        ("unknown action", (vec![step("action", "nope.nope")], json!({}), json!({}))),
        ("sends unasked", (vec![step("action", "gmail.sendDraft")], json!({ "gmail": true }), json!({}))),
        (
            "cannot ask",
            (vec![with(step("approve", "Go?"), json!({ "files": ["not-there.pdf"] }))], json!({}), json!({})),
        ),
        ("cannot ask in a checkout", (vec![step("approve", "Go?")], pr.clone(), json!({}))),
        ("untrusted", (vec![step("shell", "make")], pr, json!({}))),
        (
            "no checkout",
            (vec![step("shell", "make")], json!({ "prCheckout": true, "event": "pr", "noCheckout": true }), json!({})),
        ),
        (
            "no model",
            (
                vec![step("shell", "make"), with(step("prompt", "Look"), json!({ "id": "y" }))],
                json!({}),
                json!({ "noModel": true }),
            ),
        ),
        ("cloud model", (vec![step("prompt", "Look")], json!({ "localModelOnly": true }), json!({}))),
        ("no skill", (vec![step("skill", "gone")], json!({}), json!({}))),
        ("empty", (vec![step("prompt", "  ")], json!({}), json!({}))),
        ("no answer", agent(json!({ "reply": "" }))),
        ("model error", agent(json!({ "throws": "HTTP 500: upstream" }))),
        ("turn error", agent(json!({ "reply": "", "event": "context window exceeded" }))),
        ("said fail", agent(json!({ "reply": "It is broken.\n⟦FAIL⟧" }))),
        ("nested gone", (vec![step("workflow", "gone")], json!({}), json!({}))),
        ("nested itself", (vec![step("workflow", "id-1")], json!({}), json!({}))),
        ("unknown kind", (vec![step("mystery", "x")], json!({}), json!({}))),
    ];
    let mut got = Vec::new();
    for (name, (steps, how, prime)) in cases {
        let mut settings = local_settings();
        if how["gmail"] == true {
            settings["connectorAccounts"] =
                json!([{ "id": "a", "account": "me@x.com", "products": { "gmail": { "on": true, "compose": true } } }]);
        }
        let (engine, fake, dir) = engine_with(&format!("problems-{}", name.replace(' ', "-")), settings.clone());
        let triggers = json!([{ "id": "g", "kind": "connector", "connector": "github", "event": "pr_opened" },
            { "id": "p", "kind": "git", "provider": "github", "events": ["push"] }]);
        let mut wf = json!({ "name": "Build", "steps": steps, "triggers": triggers });
        for k in ["localModelOnly", "prCheckout"] {
            wf[k] = how[k].clone();
        }
        engine.create(&wf).await.unwrap();
        if let Some(r) = prime.get("shell") {
            fake.shell_results.lock().unwrap().push_back(r.clone());
        }
        if let Some(r) = prime.get("reply") {
            fake.replies.lock().unwrap().push_back(r.clone());
        }
        if let Some(why) = prime["action"].as_str() {
            let out = json!({ "output": format!("Slack postMessage failed: {why}"), "isError": true });
            fake.action_results.lock().unwrap().push_back(out);
        }
        if how["noCheckout"] == true {
            *fake.checkout_error.lock().unwrap() = Some("fatal: couldn't find remote ref".into());
        }
        let event = if how["event"] == "pr" { pr_event("NONE", true) } else { push(1) };
        // Taken away after the look at its setup, while the first step runs.
        let late = prime["disconnect"] == true || prime["noModel"] == true;
        let run = if late {
            let gate = Arc::new(tokio::sync::Semaphore::new(0));
            *fake.hold.lock().unwrap() = Some(gate.clone());
            let going = send(&engine, event);
            settle().await;
            settings["connectors"] = json!([]);
            settings["defaultModelId"] = Value::Null;
            *fake.settings.lock().unwrap() = settings;
            gate.add_permits(10);
            going.await.unwrap()[0].clone()
        } else {
            engine.dispatch_event(&event).await[0].clone()
        };
        assert_eq!(run["status"], "failure", "{name}: {run}");
        got.push(json!({ "case": name, "steps": steps, "run": run }));
        let _ = std::fs::remove_dir_all(&dir);
    }
    // Automations that start one another, deeper than they may.
    let (engine, _fake, dir) = engine_with("problems-deep", local_settings());
    let mut top = step("shell", "make");
    for _ in 0..rules::MAX_WORKFLOW_DEPTH + 3 {
        let made = engine.create(&json!({ "name": "Build", "steps": [top] })).await.unwrap();
        top = step("workflow", made["id"].as_str().unwrap());
    }
    let id = top["run"].as_str().unwrap().to_string();
    engine.run(&id).await.unwrap();
    let deep = engine.runs(None).into_iter().find(|r| r["message"].as_str().is_some_and(|m| m.contains("no deeper")));
    got.push(json!({ "case": "too deep", "steps": [top], "run": deep.unwrap() }));
    let _ = std::fs::remove_dir_all(&dir);

    // The two that no step makes: a full line, and a quit in the middle of one.
    let (engine, fake, dir) = engine_with("problems-line", local_settings());
    let wf = json!({ "name": "Build", "steps": [step("shell", "make")], "triggers": [{ "id": "p", "kind": "git", "provider": "github", "events": ["push"] }] });
    engine.create(&wf).await.unwrap();
    *fake.hold.lock().unwrap() = Some(Arc::new(tokio::sync::Semaphore::new(0)));
    let mut waiting = Vec::new();
    for _ in 0..51 {
        waiting.push(send(&engine, push(1)));
        settle().await;
    }
    let full = engine.dispatch_event(&push(1)).await[0].clone();
    got.push(json!({ "case": "full line", "steps": wf["steps"], "run": full }));
    for w in waiting {
        w.abort();
    }
    // An older build left its waiting runs without their events, so they cannot resume.
    std::fs::remove_file(dir.join("workflow-events.json")).unwrap();
    engine.reconcile();
    for (name, started) in [("quit in the middle", true), ("quit before", false)] {
        let mut runs = engine.runs(None);
        runs.reverse();
        let run = runs
            .into_iter()
            .find(|r| r["reason"]["kind"] == "interrupted" && r["steps"].as_array().unwrap().is_empty() != started);
        got.push(json!({ "case": name, "steps": wf["steps"], "run": run.unwrap() }));
    }
    let _ = std::fs::remove_dir_all(&dir);

    // Nothing the engine writes itself is missing from the list.
    let source = include_str!("../src/workflows.rs");
    let all = json!(got).to_string();
    let made = regress::Regex::new(
        r#"(?:fail\(|Outcome::new\(\s*"failure",\s*Some\()\s*&?(?:format!\(\s*)?"((?:[^"\\]|\\.)*)""#,
    )
    .unwrap();
    let mut seen = 0;
    for m in made.find_iter(source) {
        let text = &source[m.group(1).unwrap()];
        let part = text.split(['{', '}', '"', '\\']).max_by_key(|p| p.len()).unwrap().trim();
        seen += 1;
        assert!(all.contains(part), "no case makes this failure: {text}");
    }
    assert!(seen >= 14, "the search above no longer finds the engine's failures: {seen}");
    let kinds = ["setup", "signIn", "network", "circles", "busy", "interrupted"];
    for g in &got {
        let kind = g.pointer("/run/reason/kind").and_then(Value::as_str);
        assert!(kind.is_none_or(|k| kinds.contains(&k)), "{g}");
    }
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/run-problems.json");
    if std::env::var_os("WRITE_RUN_PROBLEMS").is_some() {
        std::fs::write(&path, format!("{}\n", serde_json::to_string_pretty(&got).unwrap())).unwrap();
    }
    assert_eq!(json!(got), golden("run-problems.json"), "WRITE_RUN_PROBLEMS=1 writes it again");
}

/// A shell automation on one connector trigger, polled as `id`.
async fn watch(engine: &Arc<Workflows>, id: &str, trigger: Value) {
    let mut t = json!({ "id": id, "kind": "connector" });
    for (k, v) in trigger.as_object().unwrap() {
        t[k] = v.clone();
    }

    engine
        .create(&json!({
            "name": id,
            "workspaceId": "w",
            "steps": [{ "id": "s", "name": "S", "kind": "shell", "run": format!("run {id}") }],
            "triggers": [t],
        }))
        .await
        .unwrap();
}

fn connected() -> Value {
    let mut s = local_settings();
    s["connectors"] = json!([
        { "kind": "github", "connected": true, "token": "t" },
        { "kind": "slack", "connected": true, "token": "x" },
    ]);
    s
}

fn one_event(event: &str) -> Value {
    json!({ "events": [{ "id": "e1", "cursor": 2_000, "event": event, "payload": { "number": 42 } }], "nextCursor": 2_000 })
}

#[tokio::test]
async fn a_polled_event_starts_only_automations_for_its_repo() {
    let (engine, fake, dir) = engine_with("repo-match", connected());
    let pr = |repo: &str| json!({ "connector": "github", "event": "pr_opened", "repo": repo, "pollIntervalMs": 0 });
    watch(&engine, "a", pr("o/a")).await;
    watch(&engine, "b", pr("o/b")).await;

    // Only o/a's poll finds something.
    let none = json!({ "events": [], "nextCursor": 1_000 });
    fake.poll_results.lock().unwrap().extend([one_event("pr_opened"), none]);
    engine.tick_listeners().await;

    assert_eq!(fake.polls.lock().unwrap().len(), 2);
    assert_eq!(commands(&fake), ["run a"]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_polled_message_starts_only_automations_for_its_channel() {
    let (engine, fake, dir) = engine_with("channel-match", connected());
    let message = |c: &str| json!({ "connector": "slack", "event": "message", "channel": c, "pollIntervalMs": 0 });
    watch(&engine, "builds", message("#builds")).await;
    watch(&engine, "ops", message("#ops")).await;

    let none = json!({ "events": [], "nextCursor": 1_000 });
    fake.poll_results.lock().unwrap().extend([one_event("message"), none]);
    engine.tick_listeners().await;

    assert_eq!(fake.polls.lock().unwrap().len(), 2);
    assert_eq!(commands(&fake), ["run builds"]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_sent_event_matches_its_repo_in_any_case_and_needs_one_when_the_trigger_names_it() {
    let (engine, fake, dir) = engine_with("repo-sent", connected());
    watch(&engine, "named", json!({ "connector": "github", "event": "pr_opened", "repo": " Alice/App " })).await;
    watch(&engine, "any", json!({ "connector": "github", "event": "pr_opened" })).await;

    let started = |repo: Value| {
        let (engine, fake) = (engine.clone(), fake.clone());
        async move {
            fake.shells.lock().unwrap().clear();
            engine
                .dispatch_event(
                    &json!({ "kind": "connector", "connector": "github", "event": "pr_opened", "repo": repo }),
                )
                .await;
            let mut c = commands(&fake);
            c.sort();
            c
        }
    };
    assert_eq!(started(json!("alice/app")).await, ["run any", "run named"]);
    assert_eq!(started(json!("alice/other")).await, ["run any"]);
    assert_eq!(started(Value::Null).await, ["run any"]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn two_automations_on_one_repo_each_run_once() {
    let (engine, fake, dir) = engine_with("poll-once", connected());
    let pr = || json!({ "connector": "github", "event": "pr_opened", "repo": "o/r", "pollIntervalMs": 0 });
    watch(&engine, "a", pr()).await;
    watch(&engine, "b", pr()).await;

    // Both polls find the same event.
    fake.poll_results.lock().unwrap().extend([one_event("pr_opened"), one_event("pr_opened")]);
    engine.tick_listeners().await;

    assert_eq!(fake.polls.lock().unwrap().len(), 2);
    assert_eq!(commands(&fake), ["run a", "run b"]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_polled_event_does_not_start_an_any_repo_automation_it_was_not_polled_for() {
    let (engine, fake, dir) = engine_with("poll-any", connected());
    watch(&engine, "named", json!({ "connector": "github", "event": "pr_opened", "repo": "o/a", "pollIntervalMs": 0 }))
        .await;
    watch(&engine, "any", json!({ "connector": "github", "event": "pr_opened", "pollIntervalMs": 0 })).await;

    let none = json!({ "events": [], "nextCursor": 1_000 });
    fake.poll_results.lock().unwrap().extend([one_event("pr_opened"), none]);
    engine.tick_listeners().await;

    assert_eq!(commands(&fake), ["run named"]);
    let _ = std::fs::remove_dir_all(&dir);
}
