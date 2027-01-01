//! The workflow engine (`packages/host/src/workflows.ts` and `listeners.ts`).
//!
//! A run walks a workflow's steps by routing: each step says where control
//! goes on success and on failure, so a verify step can send the run back to
//! build (bounded by [`MAX_STEP_LOOPS`]). Steps are prompts, skills, nested
//! workflows, shell commands and actions; prompt and skill steps share one
//! chat for the whole run and report their outcome with a PASS/FAIL token.
//! Definitions live in `workflows.json`, run history in `workflow-runs.json`
//! (capped per workflow), connector-poll cursors in `workflow-cursors.json`,
//! the events of unfinished runs in `workflow-events.json`, where runs that wait
//! for a yes carry on from in `workflow-paused.json`; this process is their only
//! writer. Delete everything and the move to profiles know each by name
//! (nekkod `profiles/manifest.rs`).

use crate::approval;
use crate::json::{self, num};
use crate::needs;
use crate::one_list;
use crate::run_policy::{self, Gate};
use crate::skill_steps;
use crate::workflow_rules::{
    self as rules, MAX_STEP_LOOPS, MAX_WORKFLOW_DEPTH, UNCATEGORIZED, describe_event, event_context, match_workflows,
    read_step_outcome, slugify, step_outcome_instruction, without_outcome_tokens,
};
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll, Waker};
use std::time::Duration;

pub type BoxFut<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

const TICK: Duration = Duration::from_secs(15);
const RUNS_KEPT: usize = 20;
/// Events one workflow keeps waiting for the run in progress. One more is
/// refused, in the run history. A poll's events all wait, and a trigger whose
/// events would join a full line is not polled.
const MAX_QUEUED: usize = 50;
const OUTPUT_KEPT: usize = 4_000;
const DEFAULT_SHELL_TIMEOUT_SEC: f64 = 600.0;
/// How often a due automation that needs setup looks again by itself.
const SETUP_RECHECK_MS: f64 = 300_000.0;
const SETUP_CHECK_TIMEOUT_MS: f64 = 15_000.0;
/// Failed runs in a row, that nobody started by hand, after which an automation pauses itself.
const FAILURES_BEFORE_PAUSE: u64 = 3;
/// Fields only the engine writes; a client's change to one is dropped.
const ENGINE_FIELDS: &[&str] = &["failStreak", "autoPaused"];
/// Waits before a step's next try when the network was not there.
const NETWORK_WAITS_MS: &[f64] = &[60_000.0, 300_000.0, 900_000.0];
const LISTENER_TICK: Duration = Duration::from_secs(5);
/// How long until a write that runs wait for is tried again.
const SAVE_RETRY: Duration = Duration::from_secs(5);
const DEFAULT_POLL_MS: f64 = 60_000.0;
const MAX_SEEN: usize = 200;
/// How long one poll may take. It may be many requests, each with its own
/// five-minute limit.
const POLL_TIMEOUT: Duration = Duration::from_secs(120);
/// Event runs on a local model that go at once, over all workflows: they share
/// one machine. Measure before raising it.
const MAX_LOCAL_EVENT_RUNS: usize = 1;

/// The channels this engine serves.
pub const CHANNELS: &[&str] = &[
    "workflows:list",
    "workflow:create",
    "workflow:update",
    "workflow:delete",
    "workflow:duplicate",
    "workflow:run",
    "workflow:cancel",
    "workflow:runs",
    "workflow:checkSetup",
    "workflow:answer",
    "workflow:look",
    "workflow:event",
    // Internal: a webhook the host's listener authenticated by route.
    "workflow:webhook",
];

/// A shell step's result.
#[derive(Clone, Debug, Default)]
pub struct ShellResult {
    pub stdout: String,
    pub stderr: String,
    /// `exec`'s error message, when the command failed.
    pub error: Option<String>,
    /// Killed by the timeout.
    pub killed: bool,
    /// The exit code of a command that failed by itself.
    pub code: Option<i32>,
}

/// What the engine needs from the rest of the daemon.
pub trait WorkflowHost: Send + Sync + 'static {
    fn settings(&self) -> BoxFut<'_, Value>;
    /// `createSession(workspaceId)`, then the fields assigned and saved; the new chat's id.
    fn create_session(
        &self,
        workspace_id: Option<Value>,
        fields: Vec<(&'static str, Value)>,
    ) -> BoxFut<'_, Result<String, String>>;
    fn get_session(&self, id: &str) -> Option<Value>;
    /// `getSession(id)`, the fields assigned, `saveSession`: a run's chat
    /// between steps (an allowlist step's tools).
    fn update_session(&self, id: &str, fields: Vec<(&'static str, Value)>) -> BoxFut<'_, Result<(), String>>;
    fn delete_session(&self, id: &str) -> BoxFut<'_, ()>;
    /// A turn: `Ok(Some(message))` when the turn emitted an error event (the
    /// last one), `Err` when it threw.
    fn send_chat(&self, opts: Value) -> BoxFut<'_, Result<Option<String>, String>>;
    fn abort_chat(&self, session_id: &str);
    /// The installed skills a skill step can run (`{ id, name, template }`).
    fn skill_defs(&self) -> BoxFut<'_, Vec<Value>>;
    /// `runWorkflowAction(op, config, params, ctx)`: `{ output, isError? }`.
    fn run_action(&self, op: &str, config: Option<Value>, params: Value, ctx: Value) -> BoxFut<'_, Value>;
    /// `exec(cmd, { cwd, timeout })`.
    fn run_shell(&self, cmd: &str, cwd: &str, timeout_ms: f64) -> BoxFut<'_, ShellResult>;
    /// `connector.poll(token, settings, cursor)`, for a kind that has one.
    fn poll(&self, kind: &str, token: &str, settings: Value, cursor: f64) -> BoxFut<'_, Option<Result<Value, String>>>;
    /// `workflows:updated`.
    fn notify(&self, snapshot: &Value);
    /// The local time zone's next cron fire and schedule (the zone is the host's).
    fn next_run(&self, wf: &Value, from: f64) -> Option<f64>;
    /// Whether someone is using the computer (`activity:state`), judged
    /// against `idle_after_secs`; `None` when the host cannot tell.
    fn activity(&self, idle_after_secs: f64) -> BoxFut<'_, Option<Value>> {
        let _ = idle_after_secs;
        Box::pin(async { None })
    }
    /// Node's `path.isAbsolute` and `path.resolve` on this platform.
    fn resolve_path(&self, root: &str, rel: &str) -> String;
    /// A checkout of the repository holding `folder` at pull request
    /// `number`'s head, made for run `run_id` outside the user's checkout:
    /// the run chat's `gitWorktrees` record for that folder. Refused when the
    /// folder is not a clone of `repo` (`owner/name`), the event's.
    fn pr_checkout(
        &self,
        _folder: &str,
        _repo: &str,
        _number: &str,
        _run_id: &str,
    ) -> BoxFut<'_, Result<Value, String>> {
        Box::pin(async { Err("pull request checkouts are not available here".to_string()) })
    }
    /// Remove a checkout [`WorkflowHost::pr_checkout`] made.
    fn remove_pr_checkout(&self, _checkout: &Value) -> BoxFut<'_, ()> {
        Box::pin(async {})
    }
}

/// The pull request a run checked out, and whether it is trusted.
#[derive(Clone, Debug)]
struct PrRun {
    number: String,
    trusted: bool,
}

/// What an untrusted PR's step may use when the workflow sets no allowlist.
const UNTRUSTED_DEFAULT: &[&str] = &[
    "Read",
    "Grep",
    "Glob",
    "Bash(gh pr view:*)",
    "Bash(gh pr diff:*)",
    "Bash(gh pr checks:*)",
    "Bash(git diff:*)",
    "Bash(git log:*)",
    "Bash(git show:*)",
    "Bash(git status:*)",
];

/// A connector trigger's state: polling now, the ids seen, the last poll.
type Listener = (bool, Vec<String>, f64);

/// A workflow's turn: held by the run in progress, handed in order to the
/// events waiting for it, and given back however the run ends.
type Lane = Arc<tokio::sync::Semaphore>;
type Turn = tokio::sync::OwnedSemaphorePermit;

/// A trigger's claim on its poll, given back however the poll ends.
struct Polling {
    engine: Arc<Workflows>,
    trigger_id: String,
}

impl Drop for Polling {
    fn drop(&mut self) {
        let now = self.engine.now();
        if let Some(e) = lock(&self.engine.listeners).get_mut(&self.trigger_id) {
            e.0 = false;
            e.2 = now;
        }
    }
}

/// A turn still to come. Its place in line is already taken.
type Line = Pin<Box<dyn Future<Output = Option<Turn>> + Send>>;

/// A run waiting in the history, and its turn.
struct Queued {
    run_id: String,
    line: Line,
}

/// An event's place: stored and in line, its turn when it could not be stored,
/// or none (the run that says why).
enum Place {
    Turn(Turn),
    Queued(Queued),
    Over(Option<Value>),
}

/// How a run starts: afresh, or as one already waiting in the history.
enum Start {
    New,
    Queued(Queued),
}

pub type Clock = Arc<dyn Fn() -> f64 + Send + Sync>;
pub type Ids = Arc<dyn Fn() -> String + Send + Sync>;

pub struct Workflows {
    dir: PathBuf,
    host: Arc<dyn WorkflowHost>,
    clock: Clock,
    ids: Ids,
    lanes: Mutex<HashMap<String, Lane>>,
    cancelled: Mutex<HashSet<String>>,
    io: Mutex<()>,
    /// Nekko Agent is quitting ([`Workflows::stop`]). Set while holding `io`.
    stopping: AtomicBool,
    /// Connector triggers: polling flag, ids seen, last poll.
    listeners: Mutex<HashMap<String, Listener>>,
    /// The scheduler looks again at once: something may now be due.
    wake: tokio::sync::Notify,
    /// When each automation that needs setup was last looked at.
    setup_checked: Mutex<HashMap<String, f64>>,
    /// Held to change `workflow-cursors.json`, and while a poll's events join
    /// their lines, so the history lists them in the order they run. Taken
    /// before `io`, never after.
    cursors: Mutex<()>,
    /// [`MAX_LOCAL_EVENT_RUNS`].
    local_runs: Lane,
    /// Told of every change to the run history.
    runs_changed: tokio::sync::Notify,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn id_of(v: &Value) -> Option<&str> {
    v.get("id").and_then(Value::as_str)
}

fn str_field<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v.get(k).and_then(Value::as_str)
}

fn str_field_of<'a>(m: &'a Map<String, Value>, k: &str) -> Option<&'a str> {
    m.get(k).and_then(Value::as_str)
}

/// `a ?? b` over JSON values (missing and `null` both nullish).
fn nullish(a: Option<&Value>) -> Option<&Value> {
    a.filter(|v| !v.is_null())
}

/// Whether a step runs: every condition in its `when` holds. A condition is
/// `{ value, in }`: `value` is a template (`{{trigger.command}}`), rendered
/// and trimmed, and must equal one of `in`. No `when` (or an empty one) always holds.
pub fn step_applies(step: &Value, tctx: &Value) -> bool {
    let Some(conds) = step.get("when").and_then(Value::as_array) else { return true };
    conds.iter().all(|c| {
        let tpl = c.get("value").and_then(Value::as_str).unwrap_or("");
        let value = crate::templates::render_template(tpl, tctx);
        let value = value.trim();
        c.get("in").and_then(Value::as_array).is_some_and(|list| list.iter().any(|v| v.as_str() == Some(value)))
    })
}

/// Whether an event may start this workflow at all: it has steps, and
/// "Pause all automations" is off.
fn may_start(wf: &Value, kind: &str, settings: &Value) -> bool {
    wf.get("steps").and_then(Value::as_array).is_some_and(|s| !s.is_empty())
        && !rules::paused_blocks(kind, settings.get("automationsPaused"))
}

/// Whether a workflow's own model, or one of its steps', runs on this computer.
fn is_local(wf: &Value, settings: &Value) -> bool {
    let default = settings.get("defaultProviderId");
    let mut steps = wf.get("steps").and_then(Value::as_array).into_iter().flatten();
    nekko_js::truthy(wf.get("localModelOnly"))
        || run_policy::is_local_provider(settings, nullish(wf.get("providerId")).or(default))
        || steps.any(|s| run_policy::is_local_provider(settings, nullish(s.get("providerId"))))
}

/// Whether a run of this workflow may put work on a local model. Shell and
/// action steps use none.
fn uses_local_model(wf: &Value, settings: &Value) -> bool {
    let mut steps = wf.get("steps").and_then(Value::as_array).into_iter().flatten();
    steps.any(|s| !matches!(str_field(s, "kind"), Some("shell" | "action"))) && is_local(wf, settings)
}

/// The record that lets a waiting run resume, without the webhook secret that
/// matched it.
fn stored_event(run_id: &str, event: &Value) -> Value {
    let mut event = event.clone();
    if let Value::Object(e) = &mut event {
        e.shift_remove("secret");
    }
    json!({ "runId": run_id, "event": event })
}

/// `s.slice(-n)` in UTF-16 units, cut at a character boundary.
fn tail16(s: &str, n: usize) -> &str {
    let mut units = 0;
    for (i, c) in s.char_indices().rev() {
        units += c.len_utf16();
        if units > n {
            return &s[i + c.len_utf8()..];
        }
    }
    s
}

/// `s.slice(0, n)` in UTF-16 units.
fn head16(s: &str, n: usize) -> &str {
    let mut units = 0;
    for (i, c) in s.char_indices() {
        units += c.len_utf16();
        if units > n {
            return &s[..i];
        }
    }
    s
}

/// How a run ended.
struct Outcome {
    status: &'static str,
    message: Option<String>,
    reason: Option<Value>,
}

impl Outcome {
    fn new(status: &'static str, message: Option<String>) -> Self {
        Self { status, message, reason: None }
    }

    fn because(mut self, reason: Option<Value>) -> Self {
        self.reason = reason;
        self
    }
}

/// The saved, connected entry for a connector kind: the one with a key, else
/// for Slack a signed-in account, whose token the host adds (#6123).
fn connected(settings: &Value, kind: &str) -> Option<Value> {
    let list = |key: &str| settings.get(key).and_then(Value::as_array).into_iter().flatten();
    let keyed = list("connectors").find(|c| str_field(c, "kind") == Some(kind) && nekko_js::truthy(c.get("connected")));
    keyed.cloned().or_else(|| {
        let on = kind == "slack" && list("connectorAccounts").any(|a| a["products"]["slack"]["on"] == true);
        on.then(|| json!({ "kind": kind, "connected": true, "via": "accounts" }))
    })
}

/// How far a run has come. Saved while it waits for a yes, so it carries on
/// from there after a restart.
struct Progress {
    visits: HashMap<String, u32>,
    outputs: Vec<(String, String)>,
    cursor: usize,
    /// No step has run yet: the first one is told what started the run.
    first: bool,
    /// What the person said yes to. It is spent by the first step that sends.
    approved: Option<Value>,
    /// The step right after the yes has not run yet.
    fresh: bool,
}

impl Progress {
    fn start() -> Self {
        Self { visits: HashMap::new(), outputs: Vec::new(), cursor: 0, first: true, approved: None, fresh: false }
    }

    fn save(&self) -> Value {
        json!({ "visits": self.visits, "outputs": self.outputs, "cursor": self.cursor, "first": self.first })
    }

    fn load(v: &Value) -> Self {
        let visits = v["visits"].as_object().into_iter().flatten();
        let outputs = v["outputs"].as_array().into_iter().flatten();
        let text = |v: &Value| v.as_str().unwrap_or("").to_string();
        Self {
            visits: visits.map(|(k, n)| (k.clone(), n.as_u64().unwrap_or(0) as u32)).collect(),
            outputs: outputs.map(|o| (text(&o[0]), text(&o[1]))).collect(),
            cursor: v["cursor"].as_u64().unwrap_or(0) as usize,
            first: v["first"].as_bool().unwrap_or(false),
            approved: None,
            fresh: false,
        }
    }

    fn keep(&mut self, step_id: &str, output: String) {
        match self.outputs.iter_mut().find(|(k, _)| k == step_id) {
            Some(slot) => slot.1 = output,
            None => self.outputs.push((step_id.to_string(), output)),
        }
    }
}

/// A step attempt's outcome.
struct StepResult {
    ok: bool,
    output: Option<String>,
    error: Option<String>,
    session_id: Option<String>,
    /// Why it failed, when that is something known ([`needs`]).
    reason: Option<Value>,
}

impl StepResult {
    fn because(mut self, reason: Option<Value>) -> Self {
        self.reason = reason;
        self
    }

    fn fail(error: impl Into<String>) -> Self {
        Self { ok: false, output: None, error: Some(error.into()), session_id: None, reason: None }
    }
}

impl Workflows {
    pub fn new(data_dir: impl Into<PathBuf>, host: Arc<dyn WorkflowHost>, clock: Clock, ids: Ids) -> Arc<Self> {
        Arc::new(Self {
            dir: data_dir.into(),
            host,
            clock,
            ids,
            lanes: Mutex::default(),
            cancelled: Mutex::default(),
            io: Mutex::new(()),
            stopping: AtomicBool::new(false),
            listeners: Mutex::default(),
            wake: tokio::sync::Notify::new(),
            setup_checked: Mutex::default(),
            cursors: Mutex::new(()),
            local_runs: Arc::new(tokio::sync::Semaphore::new(MAX_LOCAL_EVENT_RUNS)),
            runs_changed: tokio::sync::Notify::new(),
        })
    }

    /* ------------------- automations made in a chat ------------------- */

    /// The automations made in a chat, as the tasks older clients know.
    /// Lock-free: a notification reads them while a file's lock is held.
    pub fn chat_tasks(&self) -> Vec<Value> {
        let list = self.load_workflows();
        if !list.iter().any(one_list::is_chat) {
            return Vec::new();
        }
        let (now, runs) = (self.now(), self.load_runs());
        list.iter()
            .filter(|w| one_list::is_chat(w))
            .map(|w| {
                let mut mine = runs.iter().filter(|r| r.get("workflowId") == w.get("id"));
                one_list::as_task(w, mine.next_back(), now, |from| self.host.next_run(w, from))
            })
            .collect()
    }

    /// Whether `id` is an automation made in a chat.
    pub fn is_chat_task(&self, id: &str) -> bool {
        self.load_workflows().iter().any(|w| id_of(w) == Some(id) && one_list::is_chat(w))
    }

    /// Keep a task made in a chat as an automation.
    pub fn adopt(&self, task: &Value) -> Result<(), String> {
        let _io = lock(&self.io);
        let mut list = self.load_workflows();
        list.push(one_list::from_task(task, self.now()));
        json::write_json(&self.dir.join("workflows.json"), &Value::Array(list))
            .map_err(|e| format!("could not save the automation: {e}"))?;
        self.announce();
        self.wake.notify_one();
        Ok(())
    }

    /// A client's change to one, in a task's words.
    pub fn update_chat_task(&self, id: &str, patch: &Value) {
        let wf = self.load_workflows().into_iter().find(|w| id_of(w) == Some(id));
        if let Some(wf) = wf {
            self.update(id, &one_list::patch_of(&wf, patch, self.now()));
        }
    }

    /// Bring `tasks.json`'s once and recurring tasks into the one list.
    pub fn move_tasks(&self) -> Result<usize, String> {
        let _io = lock(&self.io);
        one_list::move_tasks(&self.dir, self.now())
    }

    fn patch_workflow(&self, id: &str, change: impl FnOnce(&mut Map<String, Value>)) {
        let _io = lock(&self.io);
        let mut list = self.load_workflows();
        let Some(Value::Object(wf)) = list.iter_mut().find(|w| id_of(w) == Some(id)) else { return };
        change(wf);
        self.write_workflows(&list);
    }

    fn now(&self) -> f64 {
        (self.clock)()
    }

    fn read_list(&self, name: &str) -> Vec<Value> {
        match json::read_json(&self.dir.join(name)) {
            Some(Value::Array(a)) => a,
            _ => Vec::new(),
        }
    }

    fn load_workflows(&self) -> Vec<Value> {
        self.read_list("workflows.json")
    }

    fn load_runs(&self) -> Vec<Value> {
        self.read_list("workflow-runs.json")
    }

    /// Where each run that waits for a yes carries on from, by run id: its event
    /// and what its steps returned, so the file is owner-only.
    fn load_paused(&self) -> Map<String, Value> {
        match json::read_json(&self.dir.join("workflow-paused.json")) {
            Some(Value::Object(m)) => m,
            _ => Map::new(),
        }
    }

    fn write_paused(&self, paused: Map<String, Value>) -> bool {
        json::write_json_private(&self.dir.join("workflow-paused.json"), &Value::Object(paused)).is_ok()
    }

    fn write_workflows(&self, list: &[Value]) {
        let _ = json::write_json(&self.dir.join("workflows.json"), &Value::Array(list.to_vec()));
        self.announce();
    }

    fn write_runs(&self, runs: &[Value]) -> std::io::Result<()> {
        let wrote = json::write_json(&self.dir.join("workflow-runs.json"), &Value::Array(runs.to_vec()));
        self.prune_events(runs);
        self.runs_changed.notify_waiters();
        self.announce();
        wrote
    }

    /// The events of unfinished runs: `{ runId, event }`. Kept apart from the
    /// runs, which are sent to windows and phones. With a poll's events comes
    /// `{ triggerId, position, runIds }`, the position that poll moves its
    /// trigger to, until `workflow-cursors.json` has it.
    fn load_events(&self) -> Vec<Value> {
        self.read_list("workflow-events.json")
    }

    fn save_events(&self, events: &[Value]) -> std::io::Result<()> {
        let path = self.dir.join("workflow-events.json");
        if events.is_empty() {
            std::fs::remove_file(path)
        } else {
            json::write_json_private(&path, &Value::Array(events.to_vec()))
        }
    }

    /// An event goes when its run ends or is deleted.
    fn prune_events(&self, runs: &[Value]) {
        let mut events = self.load_events();
        let stored = events.len();

        let live: HashSet<&str> = runs
            .iter()
            .filter(|r| matches!(str_field(r, "status"), Some("queued" | "running")))
            .filter_map(id_of)
            .collect();
        events.retain(|e| match str_field(e, "runId") {
            Some(id) => live.contains(id),
            None => e.get("position").is_some(),
        });

        if events.len() != stored {
            let _ = self.save_events(&events);
        }
    }

    fn announce(&self) {
        self.host.notify(&self.snapshot());
    }

    /// `listWorkflows()`: newest first, each with its next scheduled fire.
    pub fn list(&self) -> Vec<Value> {
        let now = self.now();
        let mut list: Vec<Value> = self
            .load_workflows()
            .into_iter()
            .map(|wf| {
                let next = if nekko_js::truthy(wf.get("enabled")) { self.host.next_run(&wf, now) } else { None };
                let mut m = wf.as_object().cloned().unwrap_or_default();
                match next {
                    Some(n) => {
                        m.insert("nextRunAt".into(), num(n));
                    }
                    // `nextRunAt: undefined`: keeps its place, prints nothing.
                    None => {
                        m.shift_remove("nextRunAt");
                    }
                }
                Value::Object(m)
            })
            .collect();
        list.sort_by(|a, b| {
            json::cmp_numbers(nekko_js::to_number(b.get("updatedAt")), nekko_js::to_number(a.get("updatedAt")))
        });
        list
    }

    /// `listWorkflowRuns(workflowId)`: newest first.
    pub fn runs(&self, workflow_id: Option<&str>) -> Vec<Value> {
        let mut runs: Vec<Value> = self
            .load_runs()
            .into_iter()
            .filter(|r| workflow_id.is_none_or(|w| str_field(r, "workflowId") == Some(w)))
            .collect();
        runs.sort_by(|a, b| {
            json::cmp_numbers(nekko_js::to_number(b.get("startedAt")), nekko_js::to_number(a.get("startedAt")))
        });
        runs
    }

    pub fn snapshot(&self) -> Value {
        json!({ "workflows": self.list(), "runs": self.runs(None) })
    }

    /* ------------------------------ CRUD ------------------------------ */

    /// `createWorkflow(input)`.
    pub async fn create(&self, input: &Value) -> Result<Value, String> {
        let name =
            input.get("name").and_then(Value::as_str).ok_or("Cannot read properties of undefined (reading 'trim')")?;
        let settings = self.host.settings().await;
        let now = self.now();
        let trimmed = |k: &str| {
            input.get(k).and_then(Value::as_str).map(|s| nekko_js::trim(s).to_string()).filter(|s| !s.is_empty())
        };
        let id = (self.ids)();
        let mut wf = Map::new();
        wf.insert("id".into(), json!(id));
        wf.insert(
            "name".into(),
            json!(match nekko_js::trim(name) {
                "" => "Untitled workflow",
                t => t,
            }),
        );
        if let Some(d) = trimmed("description") {
            wf.insert("description".into(), json!(d));
        }
        wf.insert("category".into(), json!(trimmed("category").unwrap_or_else(|| UNCATEGORIZED.into())));
        wf.insert("enabled".into(), nullish(input.get("enabled")).cloned().unwrap_or(json!(true)));
        wf.insert("steps".into(), nullish(input.get("steps")).cloned().unwrap_or(json!([])));
        let triggers = match nullish(input.get("triggers")) {
            Some(t) => t.clone(),
            None => json!([{ "id": (self.ids)(), "kind": "manual" }]),
        };
        wf.insert("triggers".into(), triggers);
        let ws = match nullish(input.get("workspaceId")) {
            Some(w) => Some(w.clone()),
            None => settings
                .get("workspaces")
                .and_then(Value::as_array)
                .and_then(|a| a.first())
                .and_then(|w| w.get("id"))
                .cloned(),
        };
        if let Some(w) = ws {
            wf.insert("workspaceId".into(), w);
        }
        if let Some(p) = input.get("providerId") {
            wf.insert("providerId".into(), p.clone());
        }
        if let Some(m) = input.get("modelId") {
            wf.insert("modelId".into(), m.clone());
        }
        for k in ["notify", "templateId", "localModelOnly", "toolAccess", "prCheckout", "runPolicy"] {
            if let Some(v) = input.get(k) {
                wf.insert(k.into(), v.clone());
            }
        }
        // Made in a chat: only the mark. Its first run makes the chat; a caller
        // cannot name one, which that run would write to and limit.
        if one_list::is_chat(input) {
            wf.insert("chat".into(), json!({}));
        }
        // The workflow runs in its creator's profile, whichever is active when it fires.
        if let Some(p) = crate::json::creator_profile(input, &settings) {
            wf.insert("profileId".into(), p);
        }
        wf.insert("createdAt".into(), num(now));
        wf.insert("updatedAt".into(), num(now));
        wf.insert("runCount".into(), json!(0));
        one_list::sync_once(&mut wf);
        let wf = Value::Object(wf);
        {
            let _io = lock(&self.io);
            let mut list = self.load_workflows();
            list.push(wf.clone());
            self.write_workflows(&list);
        }
        self.wake.notify_one();
        Ok(wf)
    }

    /// `updateWorkflow(id, patch)`: `id` and `createdAt` never move.
    pub fn update(&self, id: &str, patch: &Value) -> Option<Value> {
        let _io = lock(&self.io);
        let mut list = self.load_workflows();
        let i = list.iter().position(|w| id_of(w) == Some(id))?;
        let now = self.now();
        let mut patch = patch.clone();
        if let Value::Object(p) = &mut patch {
            p.retain(|k, _| !ENGINE_FIELDS.contains(&k.as_str()));
        }
        if let Value::Object(wf) = &mut list[i] {
            let (keep_id, keep_created) = (wf.get("id").cloned(), wf.get("createdAt").cloned());
            json::assign_value(wf, &patch);
            if let Some(v) = keep_id {
                wf.insert("id".into(), v);
            }
            match keep_created {
                Some(v) => {
                    wf.insert("createdAt".into(), v);
                }
                None => {
                    wf.shift_remove("createdAt");
                }
            }
            wf.insert("updatedAt".into(), num(now));
            // Other steps may need other things; it is looked at again.
            if patch.get("steps").is_some() {
                wf.shift_remove("needs");
            }
            // Changed or turned on by a person: it starts counting again.
            if patch.get("steps").is_some() || nekko_js::truthy(patch.get("enabled")) {
                wf.shift_remove("failStreak");
            }
            if nekko_js::truthy(wf.get("enabled")) {
                wf.shift_remove("autoPaused");
            }
            // One that ended is on again, or is only cleared.
            if nekko_js::truthy(wf.get("enabled")) || wf.get("ended").is_some_and(Value::is_null) {
                wf.shift_remove("ended");
            }
            one_list::sync_once(wf);
        }
        let wf = list[i].clone();
        self.write_workflows(&list);
        self.wake.notify_one();
        Some(wf)
    }

    /// `deleteWorkflow(id)`: its runs go too, and any chat a run made that stayed empty.
    pub async fn delete(&self, id: &str) {
        let (runs, chat) = {
            let _io = lock(&self.io);
            let (gone, list): (Vec<Value>, Vec<Value>) =
                self.load_workflows().into_iter().partition(|w| id_of(w) == Some(id));
            self.write_workflows(&list);
            let chat = gone.first().and_then(|w| w.pointer("/chat/sessionId")).map(nekko_js::display);
            (self.load_runs(), chat)
        };
        // Its own chat goes only if it never produced anything.
        if let Some(sid) = chat
            && let Some(s) = self.host.get_session(&sid)
            && s.get("messages").and_then(Value::as_array).is_some_and(Vec::is_empty)
        {
            self.host.delete_session(&sid).await;
        }
        for run in runs.iter().filter(|r| str_field(r, "workflowId") == Some(id)) {
            let mut seen = Vec::new();
            for sid in
                run.get("steps").and_then(Value::as_array).into_iter().flatten().filter_map(|s| s.get("sessionId"))
            {
                if nekko_js::truthy(Some(sid)) && !seen.contains(sid) {
                    seen.push(sid.clone());
                }
            }
            for sid in seen {
                let sid = nekko_js::display(&sid);
                if let Some(s) = self.host.get_session(&sid)
                    && s.get("messages").and_then(Value::as_array).is_some_and(Vec::is_empty)
                {
                    self.host.delete_session(&sid).await;
                }
            }
        }
        // Read again: other workflows' events may have arrived meanwhile.
        let _io = lock(&self.io);
        let keep: Vec<Value> =
            self.load_runs().into_iter().filter(|r| str_field(r, "workflowId") != Some(id)).collect();
        let _ = self.write_runs(&keep);
        self.drop_paused(&keep);
    }

    /// `duplicateWorkflow(id)`: a disabled copy with fresh trigger ids.
    pub async fn duplicate(&self, id: &str) -> Result<Option<Value>, String> {
        let source = {
            let _io = lock(&self.io);
            self.load_workflows().into_iter().find(|w| id_of(w) == Some(id))
        };
        let Some(source) = source else { return Ok(None) };
        let triggers: Vec<Value> = source
            .get("triggers")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(|t| {
                let mut m = t.as_object().cloned().unwrap_or_default();
                m.insert("id".into(), json!((self.ids)()));
                Value::Object(m)
            })
            .collect();
        let mut input = Map::new();
        input.insert(
            "name".into(),
            json!(format!("{} (copy)", nekko_js::display(source.get("name").unwrap_or(&Value::Null)))),
        );
        for k in ["description", "category"] {
            if let Some(v) = source.get(k) {
                input.insert(k.into(), v.clone());
            }
        }
        input.insert("enabled".into(), json!(false));
        input.insert("steps".into(), source.get("steps").cloned().unwrap_or(json!([])));
        input.insert("triggers".into(), Value::Array(triggers));
        for k in ["workspaceId", "providerId", "modelId", "localModelOnly", "toolAccess", "prCheckout", "runPolicy"] {
            if let Some(v) = source.get(k) {
                input.insert(k.into(), v.clone());
            }
        }
        self.create(&Value::Object(input)).await.map(Some)
    }

    /* ------------------------------ runs ------------------------------ */

    /// Change a run; whether the change was saved.
    fn persist_run(&self, run_id: &str, mutate: impl FnOnce(&mut Map<String, Value>)) -> bool {
        let _io = lock(&self.io);
        let mut runs = self.load_runs();
        let Some(Value::Object(run)) = runs.iter_mut().find(|r| id_of(r) == Some(run_id)) else { return false };
        mutate(run);
        self.write_runs(&runs).is_ok()
    }

    fn append_run(&self, run: &Value) {
        let _ = self.append_runs(std::slice::from_ref(run), &[]);
    }

    /// Add runs to the history, and the events they wait with. The events go
    /// first: a run found without its event could not resume.
    fn append_runs(&self, new: &[Value], new_events: &[Value]) -> std::io::Result<()> {
        let _io = lock(&self.io);
        self.append_runs_locked(new, new_events)
    }

    /// [`Workflows::append_runs`], for a caller that holds `io`.
    fn append_runs_locked(&self, new: &[Value], new_events: &[Value]) -> std::io::Result<()> {
        if !new_events.is_empty() {
            let mut events = self.load_events();
            events.extend_from_slice(new_events);
            self.save_events(&events)?;
        }

        let mut runs = self.load_runs();
        runs.extend_from_slice(new);
        let mut drop: HashSet<String> = HashSet::new();
        for wid in new.iter().map(|r| r.get("workflowId")) {
            // A waiting run is not history yet: it neither counts nor goes.
            let mut mine: Vec<&Value> = runs
                .iter()
                .filter(|r| r.get("workflowId") == wid && str_field(r, "status") != Some("queued"))
                .collect();
            mine.sort_by(|a, b| {
                json::cmp_numbers(nekko_js::to_number(b.get("startedAt")), nekko_js::to_number(a.get("startedAt")))
            });
            drop.extend(
                mine.iter()
                    .skip(RUNS_KEPT)
                    .filter(|r| !matches!(str_field(r, "status"), Some("running" | "waiting")))
                    .filter_map(|r| id_of(r).map(str::to_string)),
            );
        }
        let kept: Vec<Value> = runs.into_iter().filter(|r| !id_of(r).is_some_and(|i| drop.contains(i))).collect();
        self.write_runs(&kept)
    }

    fn roll_up(&self, workflow_id: &str, run: &Value) {
        let _io = lock(&self.io);
        let mut list = self.load_workflows();
        let Some(Value::Object(wf)) = list.iter_mut().find(|w| id_of(w) == Some(workflow_id)) else { return };
        wf.insert("lastRunAt".into(), run.get("startedAt").cloned().unwrap_or(Value::Null));
        wf.insert("lastStatus".into(), run.get("status").cloned().unwrap_or(Value::Null));
        let count = match wf.get("runCount") {
            Some(v) if !v.is_null() => nekko_js::to_number(Some(v)),
            _ => 0.0,
        };
        wf.insert("runCount".into(), num(count + 1.0));
        let failed = str_field(run, "status") == Some("failure");
        if let Some(Value::Object(chat)) = wf.get_mut("chat") {
            chat.insert("lastResult".into(), json!(chat_result(run, failed)));
        }
        // A once automation is over after its run.
        let whole = Value::Object(wf.clone());
        if nekko_js::truthy(whole.get("enabled")) && one_list::is_spent(&whole) {
            wf.insert("enabled".into(), json!(false));
            wf.insert("ended".into(), json!(if failed { "error" } else { "done" }));
        }
        // A run that passed ends the count, whoever started it. One that a
        // person can fix by connecting or waiting leaves it as it was.
        let streak = run.get("failStreak").and_then(Value::as_u64);
        if str_field(run, "status") == Some("success") {
            wf.shift_remove("failStreak");
        } else if let Some(n) = streak {
            let since = nullish(wf.get("failStreak")).map(|s| s["since"].clone());
            let since = since.unwrap_or_else(|| run["startedAt"].clone());
            if nekko_js::truthy(run.get("pausedIt")) && nekko_js::truthy(wf.get("enabled")) {
                wf.insert("enabled".into(), json!(false));
                wf.shift_remove("failStreak");
                wf.insert(
                    "autoPaused".into(),
                    json!({ "at": num(self.now()), "failures": n, "since": since, "runId": run["id"] }),
                );
            } else {
                wf.insert("failStreak".into(), json!({ "count": n, "since": since }));
            }
        }
        self.write_workflows(&list);
    }

    /// Which failure in a row this run is, and whether it is the one that
    /// pauses the automation. `None`: it does not count. Setup, a sign-in and
    /// the network are not the automation's fault, a person who pressed Run is
    /// there to see it, and a once automation has nothing left to pause.
    fn tally(&self, workflow_id: &str, run: &Value, outcome: &Outcome) -> Option<(u64, bool)> {
        let known = outcome.reason.as_ref().is_some_and(|r| r["kind"] != "circles");
        let by_itself = rules::PAUSABLE_TRIGGER_KINDS.contains(&str_field(run, "triggerKind").unwrap_or(""));
        if outcome.status != "failure" || known || !by_itself {
            return None;
        }
        let _io = lock(&self.io);
        let wf = self.load_workflows().into_iter().find(|w| id_of(w) == Some(workflow_id))?;
        let n = wf.pointer("/failStreak/count").and_then(Value::as_u64).unwrap_or(0) + 1;
        let mut after = wf.clone();
        after["lastRunAt"] = run["startedAt"].clone();
        let on = nekko_js::truthy(wf.get("enabled")) && !one_list::is_spent(&after);
        Some((n, on && n >= FAILURES_BEFORE_PAUSE))
    }

    /// `cancelWorkflowRun(runId)`. A queued run ends here; its turn finds it so.
    pub fn cancel(&self, run_id: &str) {
        let run = {
            let _io = lock(&self.io);
            self.load_runs().into_iter().find(|r| id_of(r) == Some(run_id))
        };
        let Some(run) = run else { return };
        if str_field(&run, "status") == Some("queued") {
            self.end_queued(run_id, "Cancelled.");
            return;
        }
        if str_field(&run, "status") == Some("waiting") {
            self.end_waiting(run_id, "Cancelled.");
            return;
        }
        if str_field(&run, "status") != Some("running") {
            return;
        }
        lock(&self.cancelled).insert(run_id.to_string());
        let mut seen: Vec<String> = Vec::new();
        for sid in run.get("steps").and_then(Value::as_array).into_iter().flatten().filter_map(|s| s.get("sessionId")) {
            if nekko_js::truthy(Some(sid)) {
                let sid = nekko_js::display(sid);
                if !seen.contains(&sid) {
                    seen.push(sid);
                }
            }
        }
        for sid in &seen {
            self.host.abort_chat(sid);
        }
        let now = self.now();
        self.persist_run(run_id, |r| {
            r.insert("status".into(), json!("cancelled"));
            r.insert("endedAt".into(), num(now));
            r.insert("message".into(), json!("Cancelled."));
            if let Some(Value::Array(steps)) = r.get_mut("steps") {
                for s in steps {
                    if str_field(s, "status") == Some("running")
                        && let Value::Object(s) = s
                    {
                        s.insert("status".into(), json!("skipped"));
                        s.insert("endedAt".into(), num(now));
                    }
                }
            }
        });
    }

    /// A queued run ends without starting, saying why.
    fn end_queued(&self, run_id: &str, why: &str) {
        let now = self.now();
        self.persist_run(run_id, |r| {
            if r.get("status").and_then(Value::as_str) == Some("queued") {
                r.insert("status".into(), json!("cancelled"));
                r.insert("endedAt".into(), num(now));
                r.insert("message".into(), json!(why));
            }
        });
    }

    /* ------------------------ waiting for a yes ------------------------ */

    /// Forget where runs carry on from, once they no longer wait. Under `io`.
    fn drop_paused(&self, runs: &[Value]) {
        let mut paused = self.load_paused();
        let had = paused.len();
        paused.retain(|id, _| {
            runs.iter().any(|r| id_of(r) == Some(id.as_str()) && str_field(r, "status") == Some("waiting"))
        });
        if paused.len() != had {
            self.write_paused(paused);
        }
    }

    /// Change a run that still waits for this very question. False: it was
    /// answered, ended or asks something else now. The first answer wins here.
    fn claim_waiting(&self, run_id: &str, hash: Option<&str>, change: impl FnOnce(&mut Map<String, Value>)) -> bool {
        let _io = lock(&self.io);
        let mut runs = self.load_runs();
        let Some(Value::Object(run)) = runs.iter_mut().find(|r| id_of(r) == Some(run_id)) else { return false };
        let asked = run.get("approval").and_then(|a| a["hash"].as_str());
        if str_field_of(run, "status") != Some("waiting") || hash.is_some_and(|h| asked != Some(h)) {
            return false;
        }
        change(run);
        let _ = self.write_runs(&runs);
        true
    }

    /// The waiting step's own record ends with the wait.
    fn close_ask(run: &mut Map<String, Value>, status: &str, now: f64) {
        if let Some(Value::Object(last)) = run.get_mut("steps").and_then(Value::as_array_mut).and_then(|s| s.last_mut())
        {
            last.insert("status".into(), json!(status));
            last.insert("endedAt".into(), num(now));
        }
    }

    /// A run ends where it waited; nothing after the question runs.
    fn end_waiting(&self, run_id: &str, why: &str) {
        let now = self.now();
        let ended = self.claim_waiting(run_id, None, |r| {
            Self::close_ask(r, "skipped", now);
            r.insert("status".into(), json!("cancelled"));
            r.insert("endedAt".into(), num(now));
            r.insert("message".into(), json!(why));
        });
        if ended && let Some(run) = self.run_of(run_id) {
            {
                let _io = lock(&self.io);
                self.drop_paused(&self.load_runs());
            }
            self.roll_up(str_field(&run, "workflowId").unwrap_or(""), &run);
        }
    }

    /// No answer is never a yes: past its time, the run ends.
    pub fn expire_waiting(&self, now: f64) {
        let late: Vec<Value> = {
            let _io = lock(&self.io);
            self.load_runs()
        }
        .into_iter()
        .filter(|r| str_field(r, "status") == Some("waiting") && approval::expired(&r["approval"], now))
        .collect();
        for run in late {
            self.end_waiting(id_of(&run).unwrap_or(""), "Nobody answered in time, so it did not go on.");
        }
    }

    /// The run of this workflow that waits for a yes.
    fn waiting_run(&self, workflow_id: &str) -> Option<Value> {
        self.runs(Some(workflow_id)).into_iter().find(|r| str_field(r, "status") == Some("waiting"))
    }

    /// Stop at a step that asks: save where the run is and what it shows. The
    /// run then holds nothing: no task, no turn, no model.
    fn wait_for_yes(&self, run_id: &str, shown: &Value, resume: Value) -> Result<(), String> {
        let now = self.now();
        {
            // First, so a run that says it waits can always carry on.
            let _io = lock(&self.io);
            let mut paused = self.load_paused();
            paused.insert(run_id.to_string(), resume);
            if !self.write_paused(paused) {
                return Err("Where this run stopped could not be saved, so it did not ask.".into());
            }
        }
        self.persist_run(run_id, |r| {
            if str_field_of(r, "status") != Some("running") {
                return;
            }
            r.insert("status".into(), json!("waiting"));
            r.insert("approval".into(), shown.clone());
            if let Some(Value::Array(steps)) = r.get_mut("steps") {
                steps.push(
                    json!({ "stepId": shown["stepId"], "status": "pending", "attempt": 1, "startedAt": num(now) }),
                );
            }
        });
        Ok(())
    }

    /// `workflow:answer({ runId, hash, yes, text? })`. `ok: false` says why:
    /// `answered` (someone was first, or it ended), `expired`, or `changed`
    /// (what it asks about is different now, and it asks again).
    pub fn answer(self: &Arc<Self>, input: &Value) -> Value {
        let run_id = str_field(input, "runId").unwrap_or("").to_string();
        let said = |ok: bool, why: &str| {
            let mut out = json!({ "ok": ok, "run": self.run_of(&run_id) });
            if !ok {
                out["why"] = json!(why);
            }
            out
        };
        let Some(run) = self.run_of(&run_id).filter(|r| str_field(r, "status") == Some("waiting")) else {
            return said(false, "answered");
        };
        let now = self.now();
        let shown = &run["approval"];
        let hash = shown["hash"].as_str().unwrap_or("");
        if approval::expired(shown, now) {
            self.expire_waiting(now);
            return said(false, "expired");
        }
        // An answer to an older question is an answer to nothing.
        if str_field(input, "hash") != Some(hash) {
            return said(false, "changed");
        }
        let yes = input.get("yes") == Some(&Value::Bool(true));
        let edited = str_field(input, "text").map(nekko_js::trim).filter(|t| Some(*t) != shown["text"].as_str());
        if yes && edited.is_some_and(|t| t.is_empty() || shown["editable"] != json!(true)) {
            return said(false, "changed");
        }
        let resume = {
            let _io = lock(&self.io);
            self.load_paused().get(&run_id).cloned()
        };
        let Some(resume) = resume else {
            self.end_waiting(&run_id, "Where this run stopped is gone, so it could not go on.");
            return said(false, "answered");
        };
        if yes && !approval::unchanged(shown) {
            self.ask_again(&run_id, hash, &resume);
            return said(false, "changed");
        }
        let claimed = self.claim_waiting(&run_id, Some(hash), |r| {
            r.insert("status".into(), json!("running"));
            Self::close_ask(r, if yes { "success" } else { "skipped" }, now);
            if let Some(Value::Object(a)) = r.get_mut("approval") {
                a.insert("answer".into(), json!(if yes { "yes" } else { "no" }));
                a.insert("answeredAt".into(), num(now));
                if let Some(t) = edited.filter(|_| yes) {
                    a.insert("text".into(), json!(t));
                }
            }
        });
        if !claimed {
            return said(false, "answered");
        }
        {
            let _io = lock(&self.io);
            self.drop_paused(&self.load_runs());
        }
        let me = self.clone();
        let id = run_id.clone();
        tokio::spawn(async move { me.carry_on(&id, resume, yes).await });
        said(true, "")
    }

    /// A file it showed is different now: the same question, about what is there.
    fn ask_again(&self, run_id: &str, hash: &str, resume: &Value) {
        let Some(run) = self.run_of(run_id) else { return };
        let old = &run["approval"];
        let steps = resume["steps"].as_array().cloned().unwrap_or_default();
        let step = steps.iter().find(|s| s["id"] == old["stepId"]).cloned().unwrap_or_default();
        let files: Vec<String> = old["files"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|f| f["path"].as_str().map(str::to_string))
            .collect();
        let root = resume["root"].as_str().unwrap_or("");
        match approval::ask(&step, old["text"].as_str().unwrap_or(""), &files, root, self.now()) {
            Ok(mut next) => {
                next["changed"] = json!(true);
                self.claim_waiting(run_id, Some(hash), |r| {
                    r.insert("approval".into(), next);
                });
            }
            Err(why) => self.end_waiting(run_id, &why),
        }
    }

    /// The rest of a run after its answer, in its workflow's turn.
    async fn carry_on(self: &Arc<Self>, run_id: &str, resume: Value, yes: bool) {
        let workflow_id = resume["workflowId"].as_str().unwrap_or("").to_string();
        // Lanes are never closed.
        let Ok(_turn) = self.lane(&workflow_id).acquire_owned().await else { return };
        let Some(run) = self.run_of(run_id).filter(|r| str_field(r, "status") == Some("running")) else { return };
        let steps = resume["steps"].as_array().cloned().unwrap_or_default();
        let mut at = Progress::load(&resume["progress"]);
        let shown = run["approval"].clone();
        let step = steps.get(at.cursor).cloned().unwrap_or_default();
        let named = |t: &Value| steps.iter().position(|s| s.get("id") == t.get("stepId"));
        let go = nullish(step.get(if yes { "onSuccess" } else { "onFailure" })).cloned().unwrap_or_default();
        let next = match str_field(&go, "goto") {
            Some("step") => named(&go),
            Some("end" | "fail") => None,
            _ => yes.then_some(at.cursor + 1),
        };
        let session = resume["sessionId"].as_str().unwrap_or("").to_string();
        let outcome = match next {
            Some(i) => {
                at.keep(step["id"].as_str().unwrap_or(""), shown["text"].as_str().unwrap_or("").to_string());
                at.cursor = i;
                at.approved = yes.then_some(shown);
                at.fresh = yes;
                let event = resume.get("event").filter(|e| !e.is_null());
                self.walk(&resume["wf"], &steps, run_id, &session, event, 0, &resume["runInfo"], None, at).await
            }
            None if yes => Outcome::new("success", None),
            None => Outcome::new("cancelled", Some("You said not now, so it did not go on.".into())),
        };
        self.finish(&resume["wf"], &workflow_id, run_id, Some(&session), outcome).await;
    }

    /* ------------------------ looking into a stop ----------------------- */

    /// `workflow:look(runId)`: the chat where Nekko looks into a run that
    /// stopped, made at a person's press. `{ sessionId, output? }`: `output` is
    /// what the run said, for the first message; without it the chat was there
    /// already. The chat carries `automationFix`, which holds its tools to
    /// reading and its proposals to this one automation.
    pub async fn look(&self, run_id: &str) -> Result<Value, String> {
        let run = self.run_of(run_id).filter(|r| str_field(r, "status") == Some("failure"));
        let run = run.ok_or("That run did not stop on a problem, or is no longer in the history.")?;
        if let Some(sid) = str_field(&run, "lookedIn").filter(|sid| self.host.get_session(sid).is_some()) {
            return Ok(json!({ "sessionId": sid }));
        }
        let id = str_field(&run, "workflowId").unwrap_or("").to_string();
        let wf = {
            let _io = lock(&self.io);
            self.load_workflows().into_iter().find(|w| id_of(w) == Some(&id))
        };
        let wf = wf.ok_or("This automation no longer exists.")?;
        let name = nekko_js::display(wf.get("name").unwrap_or(&Value::Null));
        let mut fields: Vec<(&'static str, Value)> = vec![
            ("title", json!(format!("{name} \u{b7} fix"))),
            ("automationFix", json!({ "workflowId": id, "runId": run_id })),
            // An agent app has tools of its own: every one that acts asks first.
            ("mode", json!("ask")),
        ];
        if let Some(p) = wf.get("profileId").filter(|p| p.is_string()) {
            fields.push(("profileId", p.clone()));
        }
        let failed = run["steps"].as_array().into_iter().flatten().rev().find(|s| s["status"] == "failure");
        // What a local-only automation read stays on this computer here too.
        if nekko_js::truthy(wf.get("localModelOnly")) {
            let settings = self.host.settings().await;
            let steps = wf["steps"].as_array().cloned().unwrap_or_default();
            let step = failed.and_then(|f| steps.iter().find(|s| s["id"] == f["stepId"]));
            let (provider, model) = [step, Some(&wf)]
                .into_iter()
                .flatten()
                .map(|v| (v.get("providerId").cloned(), v.get("modelId").cloned()))
                .chain([(settings.get("defaultProviderId").cloned(), settings.get("defaultModelId").cloned())])
                .find(|(p, m)| {
                    let row =
                        settings["providers"].as_array().into_iter().flatten().find(|r| r.get("id") == p.as_ref());
                    nekko_js::truthy(m.as_ref()) && row.is_some_and(nekko_turn::providers::offline_provider_allowed)
                })
                .ok_or("This automation uses local models only, and there is no local model to look into it with.")?;
            fields.push(("offline", json!(true)));
            fields.extend(provider.map(|p| ("providerId", p)));
            fields.extend(model.map(|m| ("modelId", m)));
        }
        let output = failed_text(&run, failed);
        let sid = self.host.create_session(wf.get("workspaceId").cloned(), fields).await?;
        self.persist_run(run_id, |r| {
            r.insert("lookedIn".into(), json!(sid));
        });
        Ok(json!({ "sessionId": sid, "output": output }))
    }

    fn run_of(&self, run_id: &str) -> Option<Value> {
        let _io = lock(&self.io);
        self.load_runs().into_iter().find(|r| id_of(r) == Some(run_id))
    }

    fn is_queued(&self, run_id: &str) -> bool {
        self.run_of(run_id).is_some_and(|r| str_field(&r, "status") == Some("queued"))
    }

    fn is_cancelled(&self, run_id: &str) -> bool {
        lock(&self.cancelled).contains(run_id)
    }

    /// Nekko Agent is quitting: no run starts, goes on or ends from here. The
    /// quit ends what a step is running, which must not read as the step
    /// failing and hand its turn to the next event. An event that still arrives
    /// is stored. The restart sorts out what is left ([`Workflows::start`]).
    pub fn stop(&self) {
        let _io = lock(&self.io);
        self.stopping.store(true, Ordering::SeqCst);
    }

    fn is_stopping(&self) -> bool {
        self.stopping.load(Ordering::SeqCst)
    }

    /// Goes no further once Nekko Agent is quitting. The run keeps its turn.
    async fn halt_if_stopping(&self) {
        if self.is_stopping() {
            std::future::pending::<()>().await;
        }
    }

    fn lane(&self, workflow_id: &str) -> Lane {
        lock(&self.lanes)
            .entry(workflow_id.to_string())
            .or_insert_with(|| Arc::new(tokio::sync::Semaphore::new(1)))
            .clone()
    }

    /// Join a workflow's line now; the turn comes later.
    fn join_line(&self, workflow_id: &str) -> Line {
        // Unconstrained: tokio's task budget must not put off taking the place.
        let mut turn = Box::pin(tokio::task::unconstrained(self.lane(workflow_id).acquire_owned()));
        let first = turn.as_mut().poll(&mut Context::from_waker(Waker::noop()));

        Box::pin(async move {
            match first {
                Poll::Ready(turn) => turn.ok(),
                Poll::Pending => turn.await.ok(),
            }
        })
    }

    /// A queued run's turn at the local model. `None` once it is cancelled or
    /// deleted, so it does not hold up its workflow meanwhile.
    async fn local_turn(&self, run_id: &str) -> Option<Turn> {
        let mut turn = std::pin::pin!(self.local_runs.clone().acquire_owned());
        loop {
            // Made before the check, so no change falls between the two.
            let changed = self.runs_changed.notified();
            if !self.is_queued(run_id) {
                return None;
            }
            tokio::select! {
                turn = &mut turn => return turn.ok(),
                () = changed => {}
            }
        }
    }

    /// A `queued` run for an event.
    fn queued_run(&self, workflow_id: &str, trigger_kind: &Value, event: Option<&Value>) -> Value {
        let mut run = json!({ "id": (self.ids)(), "workflowId": workflow_id, "status": "queued",
            "triggerKind": trigger_kind, "startedAt": num(self.now()), "steps": [] });
        if let Some(e) = event {
            run["triggerLabel"] = json!(describe_event(e));
        }
        run
    }

    /// An event's place at its workflow: first when no run is in progress, else
    /// after the runs before it, in the order they came. It is stored as a
    /// `queued` run once the settings are read, before its setup is checked, so
    /// a quit from then on leaves it for the next start.
    async fn place(&self, wf: &Value, workflow_id: &str, trigger_kind: &Value, event: Option<&Value>) -> Place {
        // What would not start on a free workflow does not wait for one either.
        let settings = self.host.settings().await;
        if !may_start(wf, trigger_kind.as_str().unwrap_or(""), &settings) {
            return Place::Over(None);
        }

        // Joining the line and showing it happen together, with no await between.
        let free = self.lane(workflow_id).available_permits() > 0;
        let line = self.join_line(workflow_id);
        let mut run = self.queued_run(workflow_id, trigger_kind, event);
        if !free && self.waiting(workflow_id) >= MAX_QUEUED {
            run["status"] = json!("failure");
            run["endedAt"] = num(self.now());
            run["message"] = json!(format!("Not started: {MAX_QUEUED} events were already waiting for this one."));
            run["reason"] = json!({ "kind": "busy" });
            self.append_run(&run);
            return Place::Over(Some(run));
        }

        let run_id = id_of(&run).unwrap_or("").to_string();
        let stored = event.map(|e| stored_event(&run_id, e));
        if self.append_runs(&[run], stored.as_slice()).is_err() {
            // It cannot be kept, so it runs from memory. Lanes are never closed.
            return line.await.map_or(Place::Over(None), Place::Turn);
        }
        Place::Queued(Queued { run_id, line })
    }

    /// How many events wait for a workflow.
    fn waiting(&self, workflow_id: &str) -> usize {
        self.runs(Some(workflow_id)).iter().filter(|r| str_field(r, "status") == Some("queued")).count()
    }

    /// Store a queued run for each workflow these polled events start, in
    /// order, with the trigger's new `position`; each run with its event.
    /// Only the polled trigger is asked: every other one has its own poll.
    /// Nothing runs yet: the caller saves that position first. If they cannot
    /// be stored, none is accepted and the next poll brings them back.
    fn accept_polled(
        &self,
        trigger_id: &str,
        position: &Value,
        events: &[Value],
        settings: &Value,
    ) -> Result<Vec<(Value, Value)>, String> {
        // Held throughout, so a workflow deleted meanwhile gets no run.
        let _io = lock(&self.io);
        let list = self.load_workflows();
        let mut accepted = Vec::new();
        for event in events {
            for wf in rules::match_polled(&list, trigger_id, event)
                .into_iter()
                .filter(|wf| may_start(wf, "connector", settings))
            {
                let run = self.queued_run(id_of(wf).unwrap_or(""), &json!("connector"), Some(event));
                accepted.push((run, event.clone()));
            }
        }

        if !accepted.is_empty() {
            let runs: Vec<Value> = accepted.iter().map(|(run, _)| run.clone()).collect();
            let run_ids: Vec<&str> = runs.iter().filter_map(id_of).collect();
            let mut stored: Vec<Value> =
                accepted.iter().map(|(run, event)| stored_event(id_of(run).unwrap_or(""), event)).collect();
            stored.push(json!({ "triggerId": trigger_id, "position": position, "runIds": run_ids }));
            self.append_runs_locked(&runs, &stored).map_err(|e| e.to_string())?;
        }
        Ok(accepted)
    }

    /// Put a stored queued run in line, on a task of its own; it starts when
    /// its turn comes.
    fn start_queued(self: &Arc<Self>, run: &Value, event: Value) {
        let field = |k: &str| str_field(run, k).unwrap_or("").to_string();
        let (run_id, workflow_id) = (field("id"), field("workflowId"));
        let kind = run.get("triggerKind").cloned().unwrap_or(Value::Null);
        let queued = Queued { run_id, line: self.join_line(&workflow_id) };

        let me = self.clone();
        tokio::spawn(async move { me.execute(&workflow_id, kind, Some(event), 0, Start::Queued(queued)).await });
    }

    /// [`Workflows::execute`] on a task of its own, so a caller that goes away
    /// (a webhook sender's timeout, a closed window) does not stop the run.
    async fn execute_detached(self: Arc<Self>, id: String, kind: Value, event: Option<Value>) -> Option<Value> {
        tokio::spawn(async move { self.execute(&id, kind, event, 0, Start::New).await }).await.ok().flatten()
    }

    /// `dispatchWorkflowEvent(event)`: start every matching workflow, and wait
    /// for the runs to end.
    pub async fn dispatch_event(self: &Arc<Self>, event: &Value) -> Vec<Value> {
        let list = {
            let _io = lock(&self.io);
            self.load_workflows()
        };
        let ids: Vec<String> =
            match_workflows(&list, event).iter().filter_map(|w| id_of(w).map(str::to_string)).collect();
        let kind = event.get("kind").cloned().unwrap_or(json!("manual"));
        let runs = futures_join(
            ids.iter().map(|id| self.clone().execute_detached(id.clone(), kind.clone(), Some(event.clone()))),
        )
        .await;
        runs.into_iter().flatten().collect()
    }

    /// `runWorkflow(id)`: a manual start, resolving when the run ends.
    pub async fn run(self: &Arc<Self>, id: &str) -> Option<Value> {
        self.clone().execute_detached(id.to_string(), json!("manual"), None).await
    }

    /// `execute(workflowId, triggerKind, event, depth)`; `start` says whether
    /// its run already waits in the history.
    fn execute<'a>(
        self: &'a Arc<Self>,
        workflow_id: &'a str,
        trigger_kind: Value,
        event: Option<Value>,
        depth: u32,
        start: Start,
    ) -> BoxFut<'a, Option<Value>> {
        Box::pin(async move {
            let load = || {
                let _io = lock(&self.io);
                self.load_workflows().into_iter().find(|w| id_of(w) == Some(workflow_id))
            };
            let mut wf = load()?;
            // An event takes its turn first, and is then judged as of now.
            let kind = trigger_kind.as_str().unwrap_or("");
            let (mut turn, mut queued) = (None, None);
            let mut local_turn = None;
            if depth == 0 && rules::is_event_kind(kind) {
                let place = match start {
                    Start::Queued(q) => Place::Queued(q),
                    Start::New => self.place(&wf, workflow_id, &trigger_kind, event.as_ref()).await,
                };
                match place {
                    Place::Over(run) => return run,
                    Place::Turn(t) => {
                        turn = Some(t);
                        // It may have waited, and the workflow been edited or turned off.
                        wf = load()?;
                        if !nekko_js::truthy(wf.get("enabled")) {
                            return None;
                        }
                    }
                    Place::Queued(Queued { run_id, line }) => {
                        // Lanes are never closed.
                        turn = Some(line.await?);
                        self.halt_if_stopping().await;
                        // Cancelled, or deleted with its workflow, while it waited.
                        if !self.is_queued(&run_id) {
                            return self.run_of(&run_id);
                        }
                        wf = load()?;
                        queued = Some(run_id);
                    }
                }

                // Then a turn at the local model, which all workflows share.
                let settings = self.host.settings().await;
                if may_start(&wf, kind, &settings) && uses_local_model(&wf, &settings) {
                    local_turn = match &queued {
                        Some(run_id) => self.local_turn(run_id).await,
                        // Not in the history, so nobody can cancel it.
                        None => self.local_runs.clone().acquire_owned().await.ok(),
                    };
                    self.halt_if_stopping().await;
                    if local_turn.is_none() {
                        return self.run_of(queued.as_deref()?);
                    }
                }

                if let Some(run_id) = &queued {
                    // The workflow may have been edited or turned off meanwhile.
                    wf = load()?;
                    if !nekko_js::truthy(wf.get("enabled")) {
                        self.end_queued(run_id, "Cancelled: turned off while this run was waiting.");
                        return self.run_of(run_id);
                    }
                }
            }
            // One question at a time: the run that waits is the one to answer.
            if depth == 0
                && !rules::is_event_kind(kind)
                && let Some(waiting) = self.waiting_run(workflow_id)
            {
                return (kind != "schedule").then_some(waiting);
            }
            // "Pause all automations" and the run policy hold back what
            // nobody asked for just now.
            // Low priority, how long it waited, and how its turns step aside.
            let mut ran: (bool, Option<f64>, Option<&'static str>) = (false, None, None);
            if depth == 0 {
                let settings = self.host.settings().await;
                if rules::paused_blocks(kind, settings.get("automationsPaused")) {
                    let run_id = queued?;
                    self.end_queued(&run_id, "Cancelled: automations were paused while this run was waiting.");
                    return self.run_of(&run_id);
                }
                if rules::PAUSABLE_TRIGGER_KINDS.contains(&kind) {
                    let (gate, policy) = self.policy_gate(&wf, kind, &settings).await;
                    match gate {
                        // An event is never dropped: it runs, beside the user.
                        Gate::Wait if kind != "schedule" => {
                            ran = (true, None, policy.and_then(|p| run_policy::running_mode(p, true)));
                        }
                        Gate::Wait => {
                            self.mark_waiting(workflow_id, Some(self.now()));
                            return None;
                        }
                        Gate::Go { low_priority, waited_ms } => {
                            ran = (
                                low_priority,
                                waited_ms,
                                policy.and_then(|p| run_policy::running_mode(p, low_priority)),
                            );
                        }
                    }
                }
            }
            let steps: Vec<Value> = wf.get("steps").and_then(Value::as_array).cloned().unwrap_or_default();
            if steps.is_empty() {
                let run_id = queued?;
                self.end_queued(&run_id, "Cancelled: it has no steps.");
                return self.run_of(&run_id);
            }
            // Something nobody set up yet is asked for, not failed at.
            if depth == 0 && !self.set_up(&wf, workflow_id, kind).await {
                if !rules::is_event_kind(kind) {
                    return None;
                }
                // An event is never lost without a trace.
                let why = "Not started: finish setting this automation up first.";
                if let Some(run_id) = queued {
                    self.end_queued(&run_id, why);
                    return self.run_of(&run_id);
                }
                let mut run = json!({ "id": (self.ids)(), "workflowId": workflow_id, "status": "cancelled",
                    "triggerKind": trigger_kind, "startedAt": num(self.now()), "endedAt": num(self.now()),
                    "steps": [], "message": why });
                if let Some(e) = &event {
                    run["triggerLabel"] = json!(describe_event(e));
                }
                self.append_run(&run);
                return Some(run);
            }
            // One run per workflow at a time: a schedule that fires mid-run is
            // skipped, and a person's Run says it is already running.
            let turn = match turn {
                Some(t) => t,
                None => self.lane(workflow_id).try_acquire_owned().ok()?,
            };
            // Both held until the run ends.
            let _turns = (turn, local_turn);
            self.mark_waiting(workflow_id, None);
            let run_id = queued.clone().unwrap_or_else(|| (self.ids)());
            let mut run = Map::new();
            run.insert("id".into(), json!(run_id));
            run.insert("workflowId".into(), json!(workflow_id));
            run.insert("status".into(), json!("running"));
            run.insert("triggerKind".into(), trigger_kind.clone());
            if let Some(e) = &event {
                run.insert("triggerLabel".into(), json!(describe_event(e)));
            }
            run.insert("startedAt".into(), num(self.now()));
            // How the run policy let it start, for the run's row to say.
            if ran.0 {
                run.insert("lowPriority".into(), json!(true));
            }
            if let Some(waited) = ran.1 {
                run.insert("waitedMs".into(), num(waited));
            }
            run.insert("steps".into(), json!([]));
            let trigger_label = run.get("triggerLabel").cloned();
            if queued.is_some() {
                // Its steps wait until it is saved as started: a restart would
                // run them again if the history still said queued.
                loop {
                    let mut started = false;
                    let mut stopping = false;
                    let saved = self.persist_run(&run_id, |r| {
                        // Under the lock `stop` takes: after it, the run stays queued.
                        stopping = self.is_stopping();
                        started = !stopping && str_field_of(r, "status") == Some("queued");
                        if started {
                            *r = run.clone();
                        }
                    });
                    if stopping {
                        self.halt_if_stopping().await;
                    }
                    // Cancelled between its turn and its start.
                    if !started {
                        return self.run_of(&run_id);
                    }
                    if saved {
                        break;
                    }
                    tokio::time::sleep(SAVE_RETRY).await;
                }
            } else {
                {
                    // Under the lock `stop` takes: a run starts before the quit or not at all.
                    let _io = lock(&self.io);
                    if !self.is_stopping() {
                        let _ = self.append_runs_locked(&[Value::Object(run)], &[]);
                    }
                }
                self.halt_if_stopping().await;
            }

            // One chat for the whole run, so a verify step sees what build did.
            let name = nekko_js::display(wf.get("name").unwrap_or(&Value::Null));
            // One made in a chat runs in that chat, which keeps its context.
            let chat = one_list::is_chat(&wf);
            let title = if chat { name } else { format!("{name} \u{b7} run") };
            let mut fields: Vec<(&'static str, Value)> = vec![("title", json!(title))];
            if let Some(p) = wf.get("profileId").filter(|p| p.is_string()) {
                fields.push(("profileId", p.clone()));
            }
            if let Some(p) = wf.get("providerId").filter(|v| nekko_js::truthy(Some(v))) {
                fields.push(("providerId", p.clone()));
            }
            if let Some(m) = wf.get("modelId").filter(|v| nekko_js::truthy(Some(v))) {
                fields.push(("modelId", m.clone()));
            }
            // Nobody watches the run: approvals it would need are denied, it is
            // never offered ask_user, and its tools are what the workflow's
            // access allows. A local-only workflow's chat is offline.
            if chat {
                fields.push(("taskId", json!(workflow_id)));
            } else {
                fields.push(("unattended", json!(true)));
                fields.push(("workflowRunId", json!(run_id)));
            }
            let basics = fields.len();
            if nekko_js::truthy(wf.get("localModelOnly")) {
                fields.push(("offline", json!(true)));
            }
            // A PR run reviews the PR's own code in a checkout made for it.
            let pr = match (nekko_js::truthy(wf.get("prCheckout")), skill_steps::pr_number(event.as_ref())) {
                (true, Some(number)) => {
                    Some(PrRun { number, trusted: event.as_ref().is_some_and(skill_steps::pr_trusted) })
                }
                _ => None,
            };
            let untrusted = pr.as_ref().is_some_and(|p| !p.trusted);
            match wf.get("toolAccess").and_then(Value::as_str).filter(|a| !a.is_empty() && *a != "workspace") {
                Some(access) => {
                    fields.push(("toolAccess", json!(access)));
                    fields
                        .push(("disabledTools", json!(nekko_turn::workflow_access::disabled_tools(Some(access), &[]))));
                }
                // An untrusted PR never gets the workspace's tools.
                None if untrusted => {
                    let allowed = untrusted_default();
                    fields.push(("toolAccess", json!("allowlist")));
                    fields.push(("allowedTools", json!(allowed)));
                    fields.push((
                        "disabledTools",
                        json!(nekko_turn::workflow_access::disabled_tools(Some("allowlist"), &allowed)),
                    ));
                }
                None => {}
            }
            let mut checkout: Option<Value> = None;
            let mut prepared: Result<(), String> = Ok(());
            if let Some(p) = &pr {
                let settings = self.host.settings().await;
                let workspaces = settings.get("workspaces").and_then(Value::as_array).cloned().unwrap_or_default();
                let folder = workspaces
                    .iter()
                    .find(|w| nullish(wf.get("workspaceId")).is_none_or(|id| w.get("id") == Some(id)))
                    .cloned();
                prepared = match folder {
                    None => Err("this workflow has no project folder to check the pull request out from".into()),
                    Some(folder) => {
                        let path = nekko_js::display(folder.get("path").unwrap_or(&Value::Null));
                        let repo = skill_steps::pr_repo(event.as_ref());
                        match self.host.pr_checkout(&path, &repo, &p.number, &run_id).await {
                            Ok(c) => {
                                let id = nekko_js::display(folder.get("id").unwrap_or(&Value::Null));
                                let mut worktrees = Map::new();
                                worktrees.insert(id, c.clone());
                                fields.push(("executionMode", json!("worktree")));
                                fields.push(("gitIsolation", json!(true)));
                                fields.push(("gitWorktrees", Value::Object(worktrees)));
                                checkout = Some(c);
                                Ok(())
                            }
                            Err(e) => Err(format!("could not check out PR #{}: {e}", p.number)),
                        }
                    }
                };
            }
            let kept = wf
                .pointer("/chat/sessionId")
                .filter(|s| nekko_js::truthy(Some(s)))
                .map(nekko_js::display)
                .filter(|sid| self.host.get_session(sid).is_some());
            let session = match (prepared, kept) {
                (Err(e), _) => Err(e),
                (Ok(()), Some(sid)) => {
                    // The chat has its name and model; only what the automation limits is said again.
                    let limits = fields.split_off(basics);
                    match limits.is_empty() {
                        true => Ok(sid),
                        false => self.host.update_session(&sid, limits).await.map(|()| sid),
                    }
                }
                (Ok(()), None) => self.host.create_session(wf.get("workspaceId").cloned(), fields).await,
            };
            if chat && let Ok(sid) = &session {
                self.patch_workflow(workflow_id, |wf| {
                    if let Some(Value::Object(chat)) = wf.get_mut("chat") {
                        chat.insert("sessionId".into(), json!(sid));
                    }
                });
            }

            let mut run_info = Map::new();
            run_info.insert("id".into(), json!(run_id));
            run_info.insert("workflowId".into(), json!(workflow_id));
            run_info.insert("workflowName".into(), wf.get("name").cloned().unwrap_or(Value::Null));
            run_info.insert("status".into(), json!("running"));
            run_info.insert("triggerKind".into(), trigger_kind);
            if let Some(l) = trigger_label {
                run_info.insert("triggerLabel".into(), l);
            }
            if let Some(mode) = ran.2 {
                run_info.insert("background".into(), json!(mode));
            }
            let run_info = Value::Object(run_info);

            let outcome = match &session {
                Ok(sid) => {
                    self.walk(
                        &wf,
                        &steps,
                        &run_id,
                        sid,
                        event.as_ref(),
                        depth,
                        &run_info,
                        pr.as_ref(),
                        Progress::start(),
                    )
                    .await
                }
                Err(e) => {
                    self.halt_if_stopping().await;
                    Outcome::new("failure", Some(format!("Run failed: {e}"))).because(needs::network_reason(e))
                }
            };
            // The checkout goes however the run ended; the chat stays, without it.
            if let Some(c) = &checkout {
                self.host.remove_pr_checkout(c).await;
                if let Ok(sid) = &session {
                    let _ = self.host.update_session(sid, vec![("gitWorktrees", json!({}))]).await;
                }
            }
            self.finish(&wf, workflow_id, &run_id, session.as_deref().ok(), outcome).await
        })
    }

    /// Write how a run ended. One that waits for a yes has not ended.
    async fn finish(
        &self,
        wf: &Value,
        workflow_id: &str,
        run_id: &str,
        session: Option<&str>,
        outcome: Outcome,
    ) -> Option<Value> {
        lock(&self.cancelled).remove(run_id);
        if outcome.status == "waiting" {
            return self.run_of(run_id);
        }
        let tally = self.run_of(run_id).and_then(|run| self.tally(workflow_id, &run, &outcome));
        let Outcome { status, message, reason } = outcome;
        // A run whose steps were all shell commands never wrote to its chat.
        if !one_list::is_chat(wf)
            && let Some(sid) = session
            && let Some(fresh) = self.host.get_session(sid)
            && fresh.get("messages").and_then(Value::as_array).is_some_and(Vec::is_empty)
        {
            self.host.delete_session(sid).await;
        }
        let now = self.now();
        self.persist_run(run_id, |r| {
            // Cancelling already wrote the terminal state.
            if str_field_of(r, "status") != Some("running") {
                return;
            }
            r.insert("status".into(), json!(status));
            r.insert("endedAt".into(), num(now));
            match &message {
                Some(m) => {
                    r.insert("message".into(), json!(m));
                }
                None => {
                    r.shift_remove("message");
                }
            }
            put_opt(r, "reason", reason.clone());
            // On the run as well, so one notice can say it paused.
            if let Some((n, pauses)) = tally {
                r.insert("failStreak".into(), json!(n));
                if pauses {
                    r.insert("pausedIt".into(), json!(true));
                }
            }
        });
        let saved = self.run_of(run_id);
        if let Some(saved) = &saved {
            self.roll_up(workflow_id, saved);
        }
        saved
    }

    /// The run policy for a run `kind` started. A schedule is due since its
    /// slot; an event, since now.
    /// With the policy, when the host could tell whether anyone is here (the
    /// run's turns step aside by it).
    async fn policy_gate(&self, wf: &Value, kind: &str, settings: &Value) -> (Gate, Option<run_policy::Policy>) {
        let policy = run_policy::policy_of(wf, settings, is_local(wf, settings));
        if policy == run_policy::Policy::Always {
            return (Gate::Go { low_priority: false, waited_ms: None }, None);
        }
        let activity = self.host.activity(run_policy::idle_after_secs(settings)).await;
        let known = activity.is_some().then_some(policy);
        let now = self.now();
        let due = match kind {
            "schedule" => {
                let from = nullish(wf.get("lastRunAt"))
                    .or_else(|| wf.get("createdAt"))
                    .map_or(f64::NAN, |v| nekko_js::to_number(Some(v)));
                self.host.next_run(wf, from).unwrap_or(now)
            }
            _ => now,
        };
        (run_policy::gate(policy, activity.as_ref(), due, now), known)
    }

    /// Whether everything its steps use is set up. A due schedule looks again
    /// only now and then; a person's Run, an event and the screen, at once.
    async fn set_up(&self, wf: &Value, workflow_id: &str, kind: &str) -> bool {
        let known = wf.get("needs").and_then(Value::as_array).is_some_and(|n| !n.is_empty());
        let last = lock(&self.setup_checked).get(workflow_id).copied();
        if kind == "schedule" && known && last.is_some_and(|at| self.now() - at < SETUP_RECHECK_MS) {
            return false;
        }
        self.check_setup(wf, workflow_id).await.is_empty()
    }

    /// What an automation's steps still need, kept on it as `needs`.
    async fn check_setup(&self, wf: &Value, workflow_id: &str) -> Vec<Value> {
        let settings = self.host.settings().await;
        let set = |v: Option<&Value>| nekko_js::truthy(v);
        let mut found: Vec<(String, Value)> = Vec::new();
        let mut checked: HashMap<String, Option<Value>> = HashMap::new();
        for step in wf.get("steps").and_then(Value::as_array).into_iter().flatten() {
            let id = str_field(step, "id").unwrap_or("").to_string();
            let run = str_field(step, "run").unwrap_or("");
            match str_field(step, "kind") {
                Some("action") => {
                    if let Some(Some(kind)) = crate::templates::find_action(nekko_js::trim(run))
                        && connected(&settings, kind).is_none()
                    {
                        found.push((id, needs::connector(kind)));
                    } else if nekko_js::trim(run).starts_with("gmail.") {
                        let account = step.pointer("/params/account").and_then(Value::as_str);
                        found.extend(needs::gmail_compose(&settings, account).map(|n| (id, n)));
                    }
                }
                Some("prompt" | "skill") => {
                    let has = |k: &str, d: &str| set(step.get(k)) || set(wf.get(k)) || set(settings.get(d));
                    if !has("providerId", "defaultProviderId") || !has("modelId", "defaultModelId") {
                        found.push((id, needs::model()));
                    }
                }
                Some("shell") => {
                    let Some(cmd) = needs::hypergate_check(run) else { continue };
                    let miss = match checked.get(&cmd) {
                        Some(m) => m.clone(),
                        None => {
                            let (cwd, _) = self.shell_place(wf, step, &settings);
                            let r = self.host.run_shell(&cmd, &cwd, SETUP_CHECK_TIMEOUT_MS).await;
                            // Anything but a clear answer lets the run go ahead and find out.
                            let m = r.error.as_ref().and_then(|_| needs::hypergate_refusal(r.code, &r.stderr));
                            checked.insert(cmd, m.clone());
                            m
                        }
                    };
                    if let Some(n) = miss {
                        found.push((id, n));
                    }
                }
                _ => {}
            }
        }
        let left = needs::merge(found);
        lock(&self.setup_checked).insert(workflow_id.to_string(), self.now());
        self.keep_needs(workflow_id, &left);
        left
    }

    /// Written only when it changes.
    fn keep_needs(&self, workflow_id: &str, left: &[Value]) {
        let _io = lock(&self.io);
        let mut list = self.load_workflows();
        let Some(Value::Object(wf)) = list.iter_mut().find(|w| id_of(w) == Some(workflow_id)) else { return };
        if wf.get("needs").and_then(Value::as_array).map_or(&[][..], Vec::as_slice) == left {
            return;
        }
        if left.is_empty() {
            wf.shift_remove("needs");
        } else {
            wf.insert("needs".into(), json!(left));
        }
        self.write_workflows(&list);
    }

    /// Say on the workflow that a due run waits for idle (`Some`), or no
    /// longer does; written only when that changes.
    fn mark_waiting(&self, workflow_id: &str, since: Option<f64>) {
        let _io = lock(&self.io);
        let mut list = self.load_workflows();
        let Some(Value::Object(wf)) = list.iter_mut().find(|w| id_of(w) == Some(workflow_id)) else { return };
        match since {
            Some(_) if wf.get("waitingSince").is_some() => return,
            None if wf.shift_remove("waitingSince").is_none() => return,
            Some(at) => {
                wf.insert("waitingSince".into(), num(at));
            }
            None => {}
        }
        self.write_workflows(&list);
    }

    /// The step loop; the run's final status and message.
    #[allow(clippy::too_many_arguments)]
    async fn walk(
        self: &Arc<Self>,
        wf: &Value,
        steps: &[Value],
        run_id: &str,
        session_id: &str,
        event: Option<&Value>,
        depth: u32,
        run_info: &Value,
        pr: Option<&PrRun>,
        mut at: Progress,
    ) -> Outcome {
        let cancelled = || Outcome::new("cancelled", Some("Cancelled.".to_string()));
        while at.cursor < steps.len() {
            if self.is_cancelled(run_id) {
                return cancelled();
            }
            let step = &steps[at.cursor];
            let step_id = str_field(step, "id").unwrap_or("").to_string();
            let step_name = nekko_js::display(step.get("name").unwrap_or(&Value::Null));
            let seen = at.visits.get(&step_id).copied().unwrap_or(0) + 1;
            at.visits.insert(step_id.clone(), seen);
            if seen > MAX_STEP_LOOPS {
                return Outcome::new(
                    "failure",
                    Some(format!(
                        "\"{step_name}\" was reached {MAX_STEP_LOOPS} times without the run converging, so it was stopped."
                    )),
                )
                .because(Some(json!({ "kind": "circles" })));
            }
            // A step whose `when` does not hold is skipped and the run goes on in order.
            if !step_applies(step, &crate::templates::template_context(event, &at.outputs, Some(run_info))) {
                let entry = json!({ "stepId": step.get("id"), "status": "skipped", "attempt": 1, "startedAt": num(self.now()), "endedAt": num(self.now()) });
                self.persist_run(run_id, |r| {
                    if let Some(Value::Array(s)) = r.get_mut("steps") {
                        s.push(entry.clone());
                    }
                });
                at.cursor += 1;
                continue;
            }
            if str_field(step, "kind") == Some("approve") {
                match self.ask_step(wf, steps, run_id, session_id, event, depth, run_info, pr, &at).await {
                    Ok(()) => return Outcome::new("waiting", None),
                    Err(why) => return Outcome::new("failure", Some(format!("\"{step_name}\" could not ask. {why}"))),
                }
            }
            // A yes was for what was shown. Right after it, and again before
            // anything is sent, that must still be what is there.
            let sends = str_field(step, "kind") == Some("action")
                && crate::templates::action_sends(nekko_js::trim(str_field(step, "run").unwrap_or("")));
            if let Some(shown) = at.approved.as_ref().filter(|_| at.fresh || sends)
                && !approval::unchanged(shown)
                && let Some(i) = steps.iter().position(|s| s.get("id") == shown.get("stepId"))
            {
                at.approved = None;
                at.cursor = i;
                continue;
            }
            at.fresh = false;
            // One yes, one sending: the next needs its own.
            let approved = at.approved.is_some();
            if sends {
                at.approved = None;
            }
            let retries = match step.get("retries") {
                Some(v) if !v.is_null() => nekko_js::to_number(Some(v)),
                _ => 0.0,
            };
            // Never by itself twice: the first try may have been sent.
            let attempts = if sends { 1 } else { retries.max(0.0) as u64 + 1 };
            let mut result = StepResult::fail("Step did not run.");
            for attempt in 1..=attempts {
                if self.is_cancelled(run_id) {
                    return cancelled();
                }
                self.halt_if_stopping().await;
                let entry = json!({ "stepId": step.get("id"), "status": "running", "attempt": attempt, "startedAt": num(self.now()) });
                self.persist_run(run_id, |r| {
                    if let Some(Value::Array(s)) = r.get_mut("steps") {
                        s.push(entry.clone());
                    }
                });
                let tctx = crate::templates::template_context(event, &at.outputs, Some(run_info));
                result = if sends && !approved {
                    // Decision 0202: nothing goes out to other people without a yes in this run.
                    StepResult::fail("It sends something and needs a step that asks you first. Add one before it.")
                } else {
                    self.run_step(
                        wf,
                        step,
                        session_id,
                        if at.first { event } else { None },
                        event,
                        depth,
                        run_info,
                        &tctx,
                        pr,
                    )
                    .await
                };
                self.halt_if_stopping().await;
                at.first = false;
                let out = result.output.clone().or_else(|| result.error.clone()).unwrap_or_default();
                let out = without_outcome_tokens(&out);
                at.keep(&step_id, out);
                let now = self.now();
                self.persist_run(run_id, |r| {
                    let Some(Value::Array(s)) = r.get_mut("steps") else { return };
                    let Some(Value::Object(last)) = s.last_mut() else { return };
                    last.insert("status".into(), json!(if result.ok { "success" } else { "failure" }));
                    last.insert("endedAt".into(), num(now));
                    put_opt(last, "sessionId", result.session_id.as_ref().map(|s| json!(s)));
                    put_opt(last, "output", result.output.as_ref().map(|o| json!(tail16(o, OUTPUT_KEPT))));
                    put_opt(last, "error", result.error.as_ref().map(|e| json!(e)));
                });
                if result.ok {
                    break;
                }
                let offline = result.reason.as_ref().is_some_and(|r| r["kind"] == "network");
                if offline && attempt < attempts && !self.wait_for_network(run_id, attempt).await {
                    return cancelled();
                }
            }
            // A failing step with continueOnError routes as if it passed.
            let routed = if result.ok || nekko_js::truthy(step.get("continueOnError")) {
                nullish(step.get("onSuccess")).cloned().unwrap_or(json!({ "goto": "next" }))
            } else {
                nullish(step.get("onFailure")).cloned().unwrap_or(json!({ "goto": "fail" }))
            };
            match str_field(&routed, "goto") {
                Some("fail") => {
                    let why = result.error.clone().unwrap_or_else(|| "no details".into());
                    let reason = result.reason;
                    let plain = reason.as_ref().and_then(|r| needs::message(r, &step_name));
                    let message = plain.unwrap_or_else(|| format!("\"{step_name}\" failed: {why}"));
                    // Found out only now: the automation says so before its next run.
                    if let Some(n) = reason.as_ref().filter(|r| r["kind"] == "setup").and_then(|r| r.get("need")) {
                        self.keep_needs(id_of(wf).unwrap_or(""), &needs::merge(vec![(step_id, n.clone())]));
                    }
                    return Outcome::new("failure", Some(message)).because(reason);
                }
                Some("end") => break,
                Some("step") => {
                    let target = routed.get("stepId");
                    match steps.iter().position(|s| s.get("id") == target) {
                        Some(i) => {
                            at.cursor = i;
                            continue;
                        }
                        None => {
                            return Outcome::new(
                                "failure",
                                Some(format!("\"{step_name}\" routes to a step that no longer exists.")),
                            );
                        }
                    }
                }
                _ => at.cursor += 1,
            }
        }
        Outcome::new("success", None)
    }

    /// Show what a step asks about, and save the run there.
    #[allow(clippy::too_many_arguments)]
    async fn ask_step(
        &self,
        wf: &Value,
        steps: &[Value],
        run_id: &str,
        session_id: &str,
        event: Option<&Value>,
        depth: u32,
        run_info: &Value,
        pr: Option<&PrRun>,
        at: &Progress,
    ) -> Result<(), String> {
        if depth > 0 {
            return Err("It runs inside another automation, which cannot wait for it.".into());
        }
        // Its checkout is gone once the run stops.
        if pr.is_some() {
            return Err("A run in a pull request's checkout cannot wait.".into());
        }
        let step = &steps[at.cursor];
        let tctx = crate::templates::template_context(event, &at.outputs, Some(run_info));
        let text = crate::templates::render_template(str_field(step, "run").unwrap_or(""), &tctx);
        let files: Vec<String> = step["files"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(|f| nekko_js::trim(&crate::templates::render_template(f, &tctx)).to_string())
            .filter(|f| !f.is_empty())
            .collect();
        let settings = self.host.settings().await;
        let (root, _) = self.shell_place(wf, &json!({}), &settings);
        let shown = approval::ask(step, &text, &files, &root, self.now())?;
        // A webhook's secret is not needed again, so it is not written down.
        let mut event = event.cloned().unwrap_or_default();
        if let Value::Object(e) = &mut event {
            e.shift_remove("secret");
        }
        let resume = json!({ "workflowId": id_of(wf), "wf": wf, "steps": steps, "sessionId": session_id,
            "event": event, "runInfo": run_info, "root": root, "progress": at.save() });
        self.wait_for_yes(run_id, &shown, resume)
    }

    /// Wait before a step's next try, saying when it is. False: cancelled meanwhile.
    async fn wait_for_network(&self, run_id: &str, attempt: u64) -> bool {
        let i = (attempt as usize).saturating_sub(1).min(NETWORK_WAITS_MS.len() - 1);
        let mut left = NETWORK_WAITS_MS[i];
        let at = self.now() + left;
        self.persist_run(run_id, |r| {
            r.insert("retryAt".into(), num(at));
        });
        while left > 0.0 {
            if self.is_cancelled(run_id) {
                return false;
            }
            let nap = left.min(1_000.0);
            tokio::time::sleep(Duration::from_millis(nap as u64)).await;
            left -= nap;
        }
        self.persist_run(run_id, |r| {
            r.shift_remove("retryAt");
        });
        true
    }

    #[allow(clippy::too_many_arguments)]
    async fn run_step(
        self: &Arc<Self>,
        wf: &Value,
        step: &Value,
        session_id: &str,
        first_event: Option<&Value>,
        event: Option<&Value>,
        depth: u32,
        run_info: &Value,
        tctx: &Value,
        pr: Option<&PrRun>,
    ) -> StepResult {
        // The agent's tool allowlist cannot constrain an explicit shell step,
        // and a nested run starts without this PR's trust context. Neither may
        // execute repository code on behalf of an untrusted PR checkout.
        if pr.is_some_and(|p| !p.trusted) && matches!(str_field(step, "kind"), Some("shell" | "workflow")) {
            return StepResult::fail(
                "Shell and nested workflow steps cannot run for an untrusted PR. Review by reading the code instead.",
            );
        }
        let render = |k: &str| step.get(k).and_then(Value::as_str).map(|s| crate::templates::render_template(s, tctx));
        let run_text = render("run").unwrap_or_else(|| nekko_js::display(step.get("run").unwrap_or(&Value::Null)));
        match str_field(step, "kind") {
            Some("shell") => self.run_shell(wf, step, &run_text).await,
            Some("workflow") => self.run_nested(&run_text, depth).await,
            Some("action") => self.run_action(step, event, run_info, tctx).await,
            Some("prompt") | Some("skill") => {
                let background = run_info.get("background").and_then(Value::as_str).map(str::to_string);
                let inputs = AgentInputs { background, with: render("with"), args: render("args"), pr };
                self.run_agent(wf, step, &run_text, inputs, session_id, first_event).await
            }
            _ => StepResult::fail("Step did not run."),
        }
    }

    async fn run_action(&self, step: &Value, event: Option<&Value>, run_info: &Value, tctx: &Value) -> StepResult {
        let op = nekko_js::trim(&nekko_js::display(step.get("run").unwrap_or(&Value::Null))).to_string();
        let Some(connector) = crate::templates::find_action(&op) else {
            return StepResult::fail(format!(
                "Unknown action \"{}\". Pick one from the action list in the editor.",
                nekko_js::display(step.get("run").unwrap_or(&Value::Null))
            ));
        };
        let mut config = None;
        if let Some(kind) = connector {
            let settings = self.host.settings().await;
            config = connected(&settings, kind);
            if config.is_none() {
                let label = crate::templates::connector_label(kind);
                return StepResult::fail(format!(
                    "The {label} connector isn't connected. Connect it under Connectors."
                ))
                .because(Some(needs::setup_reason(needs::connector(kind))));
            }
        }
        let mut params = Map::new();
        if let Some(p) = step.get("params").and_then(Value::as_object) {
            for (k, v) in p {
                params.insert(k.clone(), json!(crate::templates::render_template(&nekko_js::display(v), tctx)));
            }
        }
        let mut ctx = Map::new();
        if let Some(e) = event {
            ctx.insert("event".into(), e.clone());
        }
        ctx.insert("run".into(), run_info.clone());
        let res = self.host.run_action(&op, config, Value::Object(params), Value::Object(ctx)).await;
        let output = res.get("output").map(nekko_js::display).unwrap_or_default();
        if nekko_js::truthy(res.get("isError")) {
            let first_line = output.split('\n').next().unwrap_or("");
            let cut = head16(first_line, 300);
            let error = if cut.is_empty() { "Action failed.".to_string() } else { cut.to_string() };
            let reason = needs::action_reason(connector, &output);
            return StepResult { ok: false, output: Some(output), error: Some(error), session_id: None, reason };
        }
        StepResult { ok: true, output: Some(output), error: None, session_id: None, reason: None }
    }

    /// Where a shell step runs, and for how many seconds at most.
    fn shell_place(&self, wf: &Value, step: &Value, settings: &Value) -> (String, f64) {
        let workspaces = settings.get("workspaces").and_then(Value::as_array).cloned().unwrap_or_default();
        let root = workspaces
            .iter()
            .find(|w| w.get("id") == wf.get("workspaceId"))
            .and_then(|w| nullish(w.get("path")))
            .or_else(|| workspaces.first().and_then(|w| nullish(w.get("path"))))
            .map(nekko_js::display)
            .unwrap_or_else(|| std::env::current_dir().map(|p| p.to_string_lossy().to_string()).unwrap_or_default());
        let cwd = match step.get("cwd").filter(|c| nekko_js::truthy(Some(c))) {
            Some(c) => self.host.resolve_path(&root, &nekko_js::display(c)),
            None => root,
        };
        let secs = match step.get("timeoutSec") {
            Some(v) if !v.is_null() => nekko_js::to_number(Some(v)),
            _ => DEFAULT_SHELL_TIMEOUT_SEC,
        };
        (cwd, secs)
    }

    async fn run_shell(&self, wf: &Value, step: &Value, cmd: &str) -> StepResult {
        let settings = self.host.settings().await;
        let (cwd, secs) = self.shell_place(wf, step, &settings);
        let timeout = json::js_max(1.0, secs) * 1000.0;
        let mut r = self.host.run_shell(cmd, &cwd, timeout).await;
        // Hypergate says which command it runs. That is not the step's answer, which later steps read word for word.
        r.stderr =
            r.stderr.lines().filter(|l| !l.starts_with("hypergate run: injecting ")).collect::<Vec<_>>().join("\n");
        let output = nekko_js::trim(
            &[r.stdout.as_str(), r.stderr.as_str()]
                .iter()
                .filter(|s| !s.is_empty())
                .copied()
                .collect::<Vec<_>>()
                .join("\n"),
        )
        .to_string();
        match r.error {
            None => StepResult { ok: true, output: Some(output), error: None, session_id: None, reason: None },
            Some(msg) => {
                let error =
                    if r.killed { format!("Timed out after {}s", nekko_js::number_to_string(secs)) } else { msg };
                let reason = needs::hypergate_refusal(r.code, &r.stderr)
                    .map(needs::setup_reason)
                    .or_else(|| needs::network_reason(&r.stderr));
                StepResult { ok: false, output: Some(output), error: Some(error), session_id: None, reason }
            }
        }
    }

    async fn run_nested(self: &Arc<Self>, target_id: &str, depth: u32) -> StepResult {
        if depth + 1 > MAX_WORKFLOW_DEPTH {
            return StepResult::fail(format!("Nested workflows go no deeper than {MAX_WORKFLOW_DEPTH} levels."));
        }
        let target = {
            let _io = lock(&self.io);
            self.load_workflows().into_iter().find(|w| str_field(w, "id") == Some(target_id))
        };
        let Some(target) = target else { return StepResult::fail("The workflow this step triggers no longer exists.") };
        let name = nekko_js::display(target.get("name").unwrap_or(&Value::Null));
        let tid = id_of(&target).unwrap_or("").to_string();
        let Some(run) = self.execute(&tid, json!("manual"), None, depth + 1, Start::New).await else {
            return StepResult::fail(format!("\"{name}\" could not start (already running, or it has no steps)."));
        };
        let status = nekko_js::display(run.get("status").unwrap_or(&Value::Null));
        let ok = status == "success";
        let error = if ok {
            None
        } else {
            Some(nullish(run.get("message")).map(nekko_js::display).unwrap_or_else(|| status.clone()))
        };
        let reason = run.get("reason").cloned();
        StepResult { ok, output: Some(format!("\"{name}\" finished: {status}")), error, session_id: None, reason }
    }

    async fn run_agent(
        &self,
        wf: &Value,
        step: &Value,
        run_text: &str,
        inputs: AgentInputs<'_>,
        session_id: &str,
        event: Option<&Value>,
    ) -> StepResult {
        let AgentInputs { background, with, args, pr } = inputs;
        let sid = || Some(session_id.to_string());
        let fail = |e: &str| StepResult {
            ok: false,
            output: None,
            error: Some(e.to_string()),
            session_id: sid(),
            reason: None,
        };
        let settings = self.host.settings().await;
        let pick = |k: &str, d: &str| {
            nullish(step.get(k)).or_else(|| nullish(wf.get(k))).or_else(|| nullish(settings.get(d))).cloned()
        };
        let provider = pick("providerId", "defaultProviderId").filter(|v| nekko_js::truthy(Some(v)));
        let model = pick("modelId", "defaultModelId").filter(|v| nekko_js::truthy(Some(v)));
        let (Some(provider), Some(model)) = (provider, model) else {
            return fail("No model configured. Pick a default provider and model in Models.")
                .because(Some(needs::setup_reason(needs::model())));
        };
        // Whichever model the step lands on is checked; a non-local one is
        // refused, never swapped for another.
        if nekko_js::truthy(wf.get("localModelOnly")) {
            let found = settings
                .get("providers")
                .and_then(Value::as_array)
                .and_then(|ps| ps.iter().find(|p| p.get("id") == Some(&provider)));
            if !found.is_some_and(nekko_turn::providers::offline_provider_allowed) {
                let label = found
                    .and_then(|p| nullish(p.get("label")))
                    .map(nekko_js::display)
                    .unwrap_or_else(|| nekko_js::display(&provider));
                return fail(&format!("This workflow uses local models only; {label} is not local."));
            }
        }
        let mut body = nekko_js::trim(run_text).to_string();
        let mut skill: Option<Value> = None;
        if str_field(step, "kind") == Some("skill") {
            let want = nekko_js::trim(run_text);
            let want = want.strip_prefix('/').unwrap_or(want).to_lowercase();
            let defs = self.host.skill_defs().await;
            let found = defs.into_iter().find(|s| {
                str_field(s, "id").is_some_and(|i| i.to_lowercase() == want)
                    || str_field(s, "name").is_some_and(|n| n.to_lowercase() == want)
            });
            let Some(found) = found else { return fail(&format!("No skill matches \"{run_text}\".")) };
            let template = nekko_js::display(found.get("template").unwrap_or(&Value::Null));
            let root = str_field(&found, "pluginRoot");
            let expanded = skill_steps::expand_skill_template(&template, args.as_deref().unwrap_or(""), root);
            body = nekko_js::trim(&expanded).to_string();
            skill = Some(found);
        }
        if body.is_empty() {
            return fail("This step has nothing to run.");
        }
        if self.host.get_session(session_id).is_some() {
            let mut fields: Vec<(&'static str, Value)> = Vec::new();
            // Under allowlist access each step offers only the tools it lists
            // (a skill step its skill's `allowed-tools` unless it lists its own);
            // an untrusted PR keeps only the reads of that list.
            if let Some(allowed) = step_allowlist(wf, step, skill.as_ref(), pr) {
                let disabled = nekko_turn::workflow_access::disabled_tools(Some("allowlist"), &allowed);
                fields.push(("toolAccess", json!("allowlist")));
                fields.push(("allowedTools", json!(allowed)));
                fields.push(("disabledTools", json!(disabled)));
            }
            // The skill's own files (references, scripts) can be read, never written.
            let folder = skill
                .as_ref()
                .and_then(|s| str_field(s, "pluginRoot").or_else(|| s.pointer("/origin/dir").and_then(Value::as_str)));
            if let Some(dir) = folder {
                fields.push(("readOnlyFolders", json!([dir])));
            }
            if !fields.is_empty()
                && let Err(e) = self.host.update_session(session_id, fields).await
            {
                return fail(&e);
            }
        }
        let can_retry = nekko_js::to_number(nullish(step.get("retries")).or(Some(&json!(0)))) > 0.0
            || nekko_js::truthy(step.get("onFailure"));
        let with = with.map(|w| nekko_js::trim(&w).to_string()).filter(|w| !w.is_empty());
        let step_name = nekko_js::display(step.get("name").unwrap_or(&Value::Null));
        // A chat's own one-step automation asks what the person asked, as they wrote it,
        // unless something other than the clock or a person started the run: then the
        // step needs to know what.
        let bare = event.is_none_or(|e| e["kind"] == "schedule")
            && one_list::is_chat(wf)
            && wf.get("steps").and_then(Value::as_array).is_some_and(|s| s.len() == 1);
        let framed = |s: String| if bare { String::new() } else { s };
        let parts = [
            framed(format!("## Workflow step: {step_name}")),
            body,
            with.map(|w| format!("### Context\n{w}")).unwrap_or_default(),
            framed(event.map(event_context).unwrap_or_default()),
            if pr.is_some_and(|p| !p.trusted) { skill_steps::UNTRUSTED_NOTE.to_string() } else { String::new() },
            framed(step_outcome_instruction(can_retry)),
        ];
        let prompt = parts.into_iter().filter(|p| !p.is_empty()).collect::<Vec<_>>().join("\n\n");
        let before = self
            .host
            .get_session(session_id)
            .and_then(|s| s.get("messages").and_then(Value::as_array).map(Vec::len))
            .unwrap_or(0);
        let mut opts = json!({ "sessionId": session_id, "providerId": provider, "modelId": model, "text": prompt });
        // A tools-off step reads text someone else wrote: no tool that acts.
        if str_field(step, "tools") == Some("none") {
            opts["noTools"] = json!(true);
        }
        if let Some(mode) = background {
            opts["background"] = json!(mode);
        }
        let failed = match self.host.send_chat(opts).await {
            Ok(f) => f,
            Err(e) => return fail(&e),
        };
        let after = self.host.get_session(session_id);
        let answer = after
            .as_ref()
            .and_then(|s| s.get("messages").and_then(Value::as_array))
            .map(|m| {
                m.iter()
                    .skip(before)
                    .rev()
                    .find(|m| {
                        str_field(m, "role") == Some("assistant")
                            && !nekko_js::trim(str_field(m, "content").unwrap_or("")).is_empty()
                    })
                    .and_then(|m| str_field(m, "content"))
                    .unwrap_or("")
                    .to_string()
            })
            .unwrap_or_default();
        if let Some(f) = failed {
            let reason = needs::network_reason(&f);
            return StepResult { ok: false, output: Some(answer), error: Some(f), session_id: sid(), reason };
        }
        if answer.is_empty() {
            return fail("The model produced no answer for this step.");
        }
        if read_step_outcome(&answer) == "fail" {
            return StepResult {
                ok: false,
                output: Some(answer),
                error: Some("The step reported failure.".into()),
                session_id: sid(),
                reason: None,
            };
        }
        StepResult { ok: true, output: Some(answer), error: None, session_id: sid(), reason: None }
    }

    /// `dispatchWebhook(slug, secret, payload)`: `Err("unauthorized")` when a
    /// webhook trigger matched the slug but not the secret.
    pub async fn dispatch_webhook(
        self: &Arc<Self>,
        slug: &str,
        secret: &str,
        payload: &Value,
    ) -> Result<Vec<Value>, String> {
        let list = {
            let _io = lock(&self.io);
            self.load_workflows()
        };
        let mut found = false;
        for wf in &list {
            if !nekko_js::truthy(wf.get("enabled")) {
                continue;
            }
            if slugify(&nekko_js::display(wf.get("name").unwrap_or(&Value::Null))) != slug {
                continue;
            }
            for t in wf.get("triggers").and_then(Value::as_array).into_iter().flatten() {
                if str_field(t, "kind") != Some("webhook") || !nekko_js::truthy(t.get("webhookSecret")) {
                    continue;
                }
                found = true;
                if constant_time_eq(&nekko_js::display(&t["webhookSecret"]), secret) {
                    let event = json!({ "kind": "webhook", "workflowId": wf.get("id"), "secret": secret, "slug": slug, "payload": payload });
                    return Ok(self.dispatch_event(&event).await);
                }
            }
        }
        if found { Err("unauthorized".into()) } else { Ok(Vec::new()) }
    }

    /* ---------------------------- schedulers --------------------------- */

    /// The workflows whose schedule is due now.
    pub fn due(&self, now: f64) -> Vec<String> {
        let list = {
            let _io = lock(&self.io);
            self.load_workflows()
        };
        let due: Vec<String> = list
            .iter()
            .filter(|wf| nekko_js::truthy(wf.get("enabled")))
            .filter(|wf| id_of(wf).is_none_or(|i| self.lane(i).available_permits() > 0))
            .filter(|wf| {
                wf.get("triggers").and_then(Value::as_array).is_some_and(|ts| {
                    ts.iter().any(|t| str_field(t, "kind") == Some("schedule") && rules::trigger_enabled(t))
                })
            })
            .filter(|wf| {
                // A schedule that came due while closed fires once, not per missed slot.
                let from = nullish(wf.get("lastRunAt"))
                    .or_else(|| wf.get("createdAt"))
                    .map_or(f64::NAN, |v| nekko_js::to_number(Some(v)));
                self.host.next_run(wf, from).is_some_and(|d| d <= now)
            })
            .filter_map(|wf| id_of(wf).map(str::to_string))
            .collect();
        // One that waits for a yes starts no other run beside it.
        due.into_iter().filter(|id| self.waiting_run(id).is_none()).collect()
    }

    /// How long until an automation with an exact time is due, at most
    /// [`TICK`], so it starts on time. A cron waits for the tick; one already
    /// due was just looked at, and is held or running.
    fn sleep_for(&self, now: f64) -> Duration {
        let exact = |wf: &Value| {
            wf.get("triggers").and_then(Value::as_array).is_some_and(|ts| {
                ts.iter().any(|t| nullish(t.get("runAt")).or_else(|| nullish(t.get("startAt"))).is_some())
            })
        };
        let list = {
            let _io = lock(&self.io);
            self.load_workflows()
        };
        let soonest = list
            .iter()
            .filter(|wf| nekko_js::truthy(wf.get("enabled")) && exact(wf))
            .filter_map(|wf| self.host.next_run(wf, now))
            .filter(|at| *at > now)
            .fold(f64::INFINITY, f64::min);
        let wait = soonest - now;
        if wait.is_finite() { Duration::from_millis(wait.ceil() as u64).min(TICK) } else { TICK }
    }

    /// Start a workflow because its schedule came due.
    pub async fn dispatch_scheduled(self: &Arc<Self>, id: &str) -> Option<Value> {
        self.execute(id, json!("schedule"), Some(json!({ "kind": "schedule" })), 0, Start::New).await
    }

    /// One scheduler tick: start every due workflow.
    pub fn tick(self: &Arc<Self>) {
        self.expire_waiting(self.now());
        for id in self.due(self.now()) {
            let me = self.clone();
            tokio::spawn(async move { me.dispatch_scheduled(&id).await });
        }
    }

    /// `reconcileWorkflowRuns()`: a run left mid-flight by a quit is written
    /// off, since its steps may already have posted. One left queued stays in
    /// line for [`Workflows::resume`], unless its event or workflow is gone.
    /// One that waits for a yes still waits.
    pub fn reconcile(&self) {
        let _io = lock(&self.io);
        let mut runs = self.load_runs();
        let events = self.load_events();

        let workflows = self.load_workflows();
        let resumes = |r: &Map<String, Value>| {
            events.iter().any(|e| e.get("runId") == r.get("id"))
                && workflows.iter().any(|w| w.get("id") == r.get("workflowId"))
        };
        let mut changed = false;
        let now = self.now();
        for run in runs.iter_mut() {
            let Value::Object(r) = run else { continue };
            let waiting = str_field_of(r, "status") == Some("queued");
            if !waiting && str_field_of(r, "status") != Some("running") {
                continue;
            }
            if waiting && resumes(r) {
                continue;
            }
            r.insert("status".into(), json!("failure"));
            if nullish(r.get("endedAt")).is_none() {
                r.insert("endedAt".into(), num(now));
            }
            let when = if waiting { "before this run could start" } else { "while this run was in progress" };
            r.insert("message".into(), json!(format!("Interrupted: Nekko Agent stopped {when}.")));
            r.insert("reason".into(), json!({ "kind": "interrupted" }));
            if let Some(Value::Array(steps)) = r.get_mut("steps") {
                for s in steps {
                    if let Value::Object(s) = s
                        && s.get("status").and_then(Value::as_str) == Some("running")
                    {
                        s.insert("status".into(), json!("skipped"));
                        s.insert("endedAt".into(), num(now));
                    }
                }
            }
            changed = true;
        }
        if changed {
            let _ = self.write_runs(&runs);
        } else {
            self.prune_events(&runs);
        }
        self.drop_paused(&runs);
    }

    /// A quit between storing polled events and saving their trigger's position
    /// leaves the old one on disk, which would bring them back. The position
    /// stored with them replaces it. One whose runs were never stored goes:
    /// the next poll brings those events back.
    fn restore_positions(&self) -> std::io::Result<()> {
        let _cursors = lock(&self.cursors);
        let _io = lock(&self.io);
        let runs = self.load_runs();
        let (positions, mut events): (Vec<Value>, Vec<Value>) =
            self.load_events().into_iter().partition(|e| e.get("position").is_some());
        if positions.is_empty() {
            return Ok(());
        }

        let mut cursors = self.load_cursors();
        let cursor_of = |position: Option<&Value>| nekko_js::to_number(position.and_then(|p| p.get("lastCursor")));
        let mut changed = false;
        for p in &positions {
            let ids = p.get("runIds").and_then(Value::as_array).cloned().unwrap_or_default();
            let stored = runs.iter().any(|r| r.get("id").is_some_and(|id| ids.contains(id)));
            let (true, Some(trigger_id), Some(position)) = (stored, str_field(p, "triggerId"), p.get("position"))
            else {
                continue;
            };
            // Only ever forward: accepting an event always moves the cursor on.
            let saved = cursors.get(trigger_id);
            if saved.is_none() || cursor_of(Some(position)) > cursor_of(saved) {
                cursors.insert(trigger_id.to_string(), position.clone());
                changed = true;
            }
        }
        if changed {
            self.save_cursors(&cursors)?;
        }

        events.retain(|e| e.get("runId").is_some());
        self.save_events(&events)
    }

    /// Forget a trigger's stored position, once `workflow-cursors.json` has it.
    /// One left behind is harmless: a restore only moves forward.
    fn forget_position(&self, trigger_id: &str) {
        let _io = lock(&self.io);
        let mut events = self.load_events();
        let stored = events.len();
        events.retain(|e| e.get("position").is_none() || str_field(e, "triggerId") != Some(trigger_id));
        if events.len() != stored {
            let _ = self.save_events(&events);
        }
    }

    /// Put the runs a quit left waiting back in line, in the order they came.
    pub fn resume(self: &Arc<Self>) {
        let (runs, events) = {
            let _io = lock(&self.io);
            (self.load_runs(), self.load_events())
        };
        for run in runs.iter().filter(|r| str_field(r, "status") == Some("queued")) {
            if let Some(e) = events.iter().find(|e| e.get("runId") == run.get("id")) {
                self.start_queued(run, e.get("event").cloned().unwrap_or(Value::Null));
            }
        }
    }

    /// Reconcile and resume, then run the schedule and the connector listeners.
    pub fn start(self: &Arc<Self>) {
        let mut restored = self.restore_positions();
        self.reconcile();

        let me = self.clone();
        tokio::spawn(async move {
            // From an old position a poll would repeat events: nothing starts before.
            while restored.is_err() {
                tokio::time::sleep(SAVE_RETRY).await;
                restored = me.restore_positions();
            }
            me.resume();

            let listeners = me.clone();
            tokio::spawn(async move {
                loop {
                    // Not awaited: a slow poll must not hold up the next tick.
                    let ticking = listeners.clone();
                    tokio::spawn(async move { ticking.tick_listeners().await });
                    tokio::time::sleep(LISTENER_TICK).await;
                }
            });
            loop {
                me.tick();
                let wait = me.sleep_for(me.now()).max(Duration::from_millis(50));
                tokio::select! {
                    _ = tokio::time::sleep(wait) => {}
                    _ = me.wake.notified() => {}
                }
            }
        });
    }

    /* ----------------------------- listeners --------------------------- */

    fn load_cursors(&self) -> Map<String, Value> {
        match json::read_json(&self.dir.join("workflow-cursors.json")) {
            Some(v) if v.get("version") == Some(&json!(1)) && v.get("cursors").is_some_and(Value::is_object) => {
                v["cursors"].as_object().cloned().unwrap_or_default()
            }
            _ => Map::new(),
        }
    }

    fn save_cursors(&self, cursors: &Map<String, Value>) -> std::io::Result<()> {
        crate::json::write_json_private(
            &self.dir.join("workflow-cursors.json"),
            &json!({ "version": 1, "cursors": cursors }),
        )
    }

    /// Save one trigger's position beside the others', for a caller that holds
    /// `cursors`. A file that is there but cannot be read fails the save, which
    /// would otherwise drop the others.
    fn save_position(&self, trigger_id: &str, position: &Value) -> std::io::Result<()> {
        match std::fs::read(self.dir.join("workflow-cursors.json")) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
        let mut cursors = self.load_cursors();
        cursors.insert(trigger_id.to_string(), position.clone());
        self.save_cursors(&cursors)
    }

    /// `tickListeners()`: poll every due, armed connector trigger, each on a
    /// task of its own. Resolves when these polls end; their runs go on.
    pub async fn tick_listeners(self: &Arc<Self>) {
        let armed: Vec<Value> = self
            .list()
            .into_iter()
            .filter(|wf| nekko_js::truthy(wf.get("enabled")))
            .flat_map(|wf| {
                let ts = wf.get("triggers").and_then(Value::as_array).cloned().unwrap_or_default();
                ts.into_iter().filter(|t| {
                    str_field(t, "kind") == Some("connector")
                        && rules::trigger_enabled(t)
                        && nekko_js::truthy(t.get("connector"))
                })
            })
            .collect();

        let polls: Vec<_> = armed
            .into_iter()
            .filter_map(|t| {
                let polling = self.claim_poll(&t)?;
                Some(tokio::spawn(async move {
                    let _ = polling.engine.poll_trigger(&t, &polling.trigger_id).await;
                }))
            })
            .collect();
        for poll in polls {
            let _ = poll.await;
        }
    }

    /// Claim a trigger's poll, if it is due and none is under way.
    fn claim_poll(self: &Arc<Self>, t: &Value) -> Option<Polling> {
        let tid = nekko_js::display(t.get("id").unwrap_or(&Value::Null));
        let interval = nullish(t.get("pollIntervalMs")).map_or(DEFAULT_POLL_MS, |v| nekko_js::to_number(Some(v)));
        let now = self.now();

        let mut listeners = lock(&self.listeners);
        let (polling, _, last) = listeners.entry(tid.clone()).or_insert_with(|| {
            let cursors = self.load_cursors();
            let rec = cursors.get(&tid);
            let seen = rec
                .and_then(|r| r.get("seenIds"))
                .and_then(Value::as_array)
                .map(|a| a.iter().map(nekko_js::display).collect())
                .unwrap_or_default();
            let last = rec.and_then(|r| r.get("lastPollAt")).map_or(0.0, |v| nekko_js::to_number(Some(v)));
            (false, seen, last)
        });
        if *polling || now - *last < interval {
            return None;
        }

        *polling = true;
        Some(Polling { engine: self.clone(), trigger_id: tid })
    }

    /// Whether a workflow this trigger's events may start already has
    /// [`MAX_QUEUED`] waiting. Polling holds off then: the provider keeps what
    /// is new, where accepting it would grow the line without end.
    fn line_is_full(&self, trigger: &Value) -> bool {
        let event = |t: &Value| str_field(t, "event").filter(|e| !e.is_empty()).map(str::to_string);
        let shares_events = |t: &Value| {
            str_field(t, "kind") == Some("connector")
                && rules::trigger_enabled(t)
                && t.get("connector") == trigger.get("connector")
                && event(t).zip(event(trigger)).is_none_or(|(a, b)| a == b)
        };
        let list = {
            let _io = lock(&self.io);
            self.load_workflows()
        };
        list.iter()
            .filter(|wf| nekko_js::truthy(wf.get("enabled")))
            .filter(|wf| wf.get("triggers").and_then(Value::as_array).is_some_and(|ts| ts.iter().any(shares_events)))
            .filter_map(id_of)
            .any(|id| self.waiting(id) >= MAX_QUEUED)
    }

    /// Poll one trigger. What is new is stored as queued runs, then the
    /// trigger's position is saved, and only then do the runs start: a quit
    /// at any point neither repeats an event nor loses one.
    async fn poll_trigger(self: &Arc<Self>, t: &Value, tid: &str) -> Result<(), String> {
        let kind = nekko_js::display(&t["connector"]);
        let settings = self.host.settings().await;
        let Some(config) = connected(&settings, &kind) else { return Ok(()) };
        let mut conn_settings = config.get("settings").and_then(Value::as_object).cloned().unwrap_or_default();
        for k in ["channel", "repo", "event", "filter", "includeDrafts"] {
            if let Some(v) = t.get(k).filter(|v| nekko_js::truthy(Some(v))) {
                conn_settings.insert(k.into(), v.clone());
            }
        }
        let now = self.now();
        // Only this poll changes this trigger's record.
        let mut rec = {
            let _cursors = lock(&self.cursors);
            let cursors = self.load_cursors();
            // Arming starts the cursor now, and it is written at once: a poll
            // whose cursor never advances (no event yet) must not re-arm at
            // "now" each time, or anything between two polls is missed.
            cursors.get(tid).cloned().unwrap_or_else(|| {
                let armed = json!({ "lastCursor": num(now), "seenIds": [], "lastPollAt": 0 });
                let _ = self.save_position(tid, &armed);
                armed
            })
        };
        let record_cursor = nekko_js::to_number(rec.get("lastCursor"));
        if self.line_is_full(t) {
            return Ok(());
        }
        // A poll that keeps more than a cursor (the GitHub PR head SHAs) gets
        // back what it returned last time.
        if let Some(state) = rec.get("pollState") {
            conn_settings.insert("pollState".into(), state.clone());
        }
        let token = nullish(config.get("token")).map(nekko_js::display).unwrap_or_default();
        // Nothing is stored until it answers, so a poll cut short is just tried again.
        let polled = self.host.poll(&kind, &token, Value::Object(conn_settings), record_cursor);
        let Some(result) = tokio::time::timeout(POLL_TIMEOUT, polled).await.map_err(|e| e.to_string())? else {
            return Ok(());
        };
        let result = result?;

        let mut advanced = false;
        let mut seen: Vec<String> = lock(&self.listeners).get(tid).map(|e| e.1.clone()).unwrap_or_default();
        // Oldest first; some connectors return the newest first.
        let mut polled = result.get("events").and_then(Value::as_array).cloned().unwrap_or_default();
        polled.sort_by(|a, b| nekko_js::to_number(a.get("cursor")).total_cmp(&nekko_js::to_number(b.get("cursor"))));
        let mut fresh: Vec<Value> = Vec::new();
        for ev in polled {
            let c = nekko_js::to_number(ev.get("cursor"));
            let eid = nekko_js::display(ev.get("id").unwrap_or(&Value::Null));
            if c <= record_cursor || seen.contains(&eid) {
                continue;
            }
            seen.push(eid);
            advanced = true;
            let mut event = Map::new();
            event.insert("kind".into(), json!("connector"));
            event.insert("connector".into(), json!(kind));
            for (k, v) in [
                ("event", ev.get("event")),
                ("channel", t.get("channel")),
                ("text", ev.get("text")),
                ("payload", ev.get("payload")),
                ("actor", ev.get("actor")),
            ] {
                if let Some(v) = v {
                    event.insert(k.into(), v.clone());
                }
            }
            if kind == "github" || kind == "gitlab" {
                let repo = t.get("repo").and_then(Value::as_str).map(nekko_js::trim).filter(|r| !r.is_empty());
                match repo {
                    Some(r) => {
                        event.insert("repo".into(), json!(r));
                    }
                    None => {
                        if let Some(src) = ev.get("source") {
                            event.insert("repo".into(), src.clone());
                        }
                    }
                }
            }
            fresh.push(Value::Object(event));
            if c > nekko_js::to_number(rec.get("lastCursor")) {
                rec["lastCursor"] = num(c);
            }
        }
        let next = nekko_js::to_number(result.get("nextCursor"));
        if next > nekko_js::to_number(rec.get("lastCursor")) {
            rec["lastCursor"] = num(next);
            advanced = true;
        }
        // Extends the record rather than replacing it: older builds read the
        // fields they know and carry this one along.
        if let Some(state) = result.get("pollState").filter(|s| !s.is_null())
            && rec.get("pollState") != Some(state)
        {
            rec["pollState"] = state.clone();
            advanced = true;
        }
        rec["lastPollAt"] = num(self.now());
        let keep: Vec<String> = seen.iter().skip(seen.len().saturating_sub(MAX_SEEN)).cloned().collect();
        rec["seenIds"] = json!(keep);

        // Accepted, saved and in line under one lock: other polls end now too.
        let accepted = {
            let _cursors = lock(&self.cursors);
            let accepted = self.accept_polled(tid, &rec, &fresh, &settings)?;
            if let Some(e) = lock(&self.listeners).get_mut(tid) {
                e.1 = seen;
            }
            if !advanced || self.start_accepted(tid, &rec, &accepted) {
                return Ok(());
            }
            accepted
        };

        // The events are safe meanwhile, and other triggers go on.
        loop {
            tokio::time::sleep(SAVE_RETRY).await;
            let _cursors = lock(&self.cursors);
            if self.start_accepted(tid, &rec, &accepted) {
                return Ok(());
            }
        }
    }

    /// Save a trigger's position, then put the runs its poll accepted in line,
    /// for a caller that holds `cursors`. Without the save nothing starts.
    fn start_accepted(self: &Arc<Self>, trigger_id: &str, position: &Value, accepted: &[(Value, Value)]) -> bool {
        if self.save_position(trigger_id, position).is_err() {
            return false;
        }
        if !accepted.is_empty() {
            self.forget_position(trigger_id);
        }
        for (run, event) in accepted {
            self.start_queued(run, event.clone());
        }
        true
    }

    /* ------------------------------- IPC ------------------------------- */

    pub async fn route(self: &Arc<Self>, channel: &str, args: &[Value]) -> Result<Value, String> {
        let arg = |i: usize| args.get(i).unwrap_or(&Value::Null);
        let id = || nekko_js::display(arg(0));
        match channel {
            "workflows:list" => Ok(self.snapshot()),
            "workflow:create" => self.create(arg(0)).await,
            "workflow:update" => Ok(self.update(&id(), arg(1)).unwrap_or(Value::Null)),
            "workflow:delete" => {
                self.delete(&id()).await;
                Ok(self.snapshot())
            }
            "workflow:duplicate" => Ok(self.duplicate(&id()).await?.unwrap_or(Value::Null)),
            "workflow:run" => Ok(self.run(&id()).await.unwrap_or(Value::Null)),
            "workflow:cancel" => {
                self.cancel(&id());
                Ok(Value::Null)
            }
            "workflow:checkSetup" => {
                let wf = {
                    let _io = lock(&self.io);
                    self.load_workflows().into_iter().find(|w| id_of(w) == Some(&id()))
                };
                let Some(wf) = wf else { return Ok(json!([])) };
                let had = wf.get("needs").is_some();
                let left = self.check_setup(&wf, &id()).await;
                // Set up now: a run that was due starts.
                if had && left.is_empty() {
                    self.wake.notify_one();
                }
                Ok(Value::Array(left))
            }
            "workflow:answer" => Ok(self.answer(arg(0))),
            "workflow:look" => self.look(&id()).await,
            "workflow:runs" => Ok(Value::Array(self.runs(arg(0).as_str()))),
            "workflow:event" => Ok(Value::Array(self.dispatch_event(arg(0)).await)),
            "workflow:webhook" => {
                self.dispatch_webhook(&id(), &nekko_js::display(arg(1)), arg(2)).await.map(Value::Array)
            }
            other => Err(format!("Unknown channel: {other}")),
        }
    }
}

/// A prompt or skill step's extra inputs.
struct AgentInputs<'a> {
    /// How the run's turns step aside for the user (`run_policy::running_mode`).
    background: Option<String>,
    with: Option<String>,
    /// Fills a skill's `$ARGUMENTS`.
    args: Option<String>,
    pr: Option<&'a PrRun>,
}

fn untrusted_default() -> Vec<String> {
    UNTRUSTED_DEFAULT.iter().map(|s| s.to_string()).collect()
}

/// The allowlist a prompt or skill step runs under, if any: the workflow's
/// allowlist access (the step's own list, else its skill's `allowed-tools`),
/// narrowed to reads on an untrusted PR, which never gets the workspace's tools.
fn step_allowlist(wf: &Value, step: &Value, skill: Option<&Value>, pr: Option<&PrRun>) -> Option<Vec<String>> {
    let strings = |v: Option<&Value>| -> Option<Vec<String>> {
        v.and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
    };
    let own = strings(step.get("allowedTools")).or_else(|| strings(skill.and_then(|s| s.get("allowedTools"))));
    let untrusted = pr.is_some_and(|p| !p.trusted);
    let narrow = nekko_turn::workflow_access::untrusted_allowlist;
    match str_field(wf, "toolAccess").filter(|a| !a.is_empty()).unwrap_or("workspace") {
        "allowlist" if untrusted => Some(narrow(&own.unwrap_or_default())),
        "allowlist" => Some(own.unwrap_or_default()),
        "workspace" if untrusted => Some(narrow(&own.filter(|o| !o.is_empty()).unwrap_or_else(untrusted_default))),
        _ => None,
    }
}

/// What a run said when it stopped, for the agent that looks into it: its end,
/// without the lines that look like they hold a key.
fn failed_text(run: &Value, failed: Option<&Value>) -> String {
    let step = |k: &str| failed.and_then(|f| str_field(f, k)).unwrap_or("");
    let mut parts: Vec<&str> = Vec::new();
    for text in [step("output"), step("error"), str_field(run, "message").unwrap_or("")] {
        if !text.is_empty() && !parts.iter().any(|p| p.contains(text)) {
            parts.push(text);
        }
    }
    let all = parts.join("\n");
    let lines = tail16(&all, OUTPUT_KEPT)
        .lines()
        .map(|l| if nekko_privacy::secretish(l) { "[hidden: it looks like it holds a key]" } else { l });
    lines.collect::<Vec<_>>().join("\n")
}

/// What a finished run says on a chat's automation: its answer, or why it failed.
fn chat_result(run: &Value, failed: bool) -> String {
    let last = run.get("steps").and_then(Value::as_array).and_then(|s| s.last());
    let step = |k: &str| last.and_then(|s| str_field(s, k));
    let said = if failed {
        format!("Run failed: {}", step("error").or_else(|| str_field(run, "message")).unwrap_or("no details"))
    } else {
        without_outcome_tokens(step("output").or_else(|| str_field(run, "message")).unwrap_or(""))
    };
    head16(&said, 400).to_string()
}

fn put_opt(m: &mut Map<String, Value>, k: &str, v: Option<Value>) {
    match v {
        Some(v) => {
            m.insert(k.into(), v);
        }
        None => {
            m.shift_remove(k);
        }
    }
}

/// Equal-length strings compared without an early exit (`timingSafeEqual`).
pub fn constant_time_eq(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// `Promise.all` over futures, in order.
async fn futures_join<F: Future<Output = Option<Value>>>(fs: impl Iterator<Item = F>) -> Vec<Option<Value>> {
    let handles: Vec<_> = fs.collect();
    let mut out = Vec::with_capacity(handles.len());
    // Started together, as Promise.all starts them: each runs to its first
    // await before the next begins, which keeps the order the TS writes in.
    let mut pinned: Vec<Pin<Box<F>>> = handles.into_iter().map(Box::pin).collect();
    let mut done: Vec<Option<Option<Value>>> = (0..pinned.len()).map(|_| None).collect();
    std::future::poll_fn(|cx| {
        for (i, f) in pinned.iter_mut().enumerate() {
            if done[i].is_none()
                && let std::task::Poll::Ready(v) = f.as_mut().poll(cx)
            {
                done[i] = Some(v);
            }
        }
        if done.iter().all(Option::is_some) { std::task::Poll::Ready(()) } else { std::task::Poll::Pending }
    })
    .await;
    for d in done {
        out.push(d.flatten());
    }
    out
}

#[cfg(test)]
mod when_tests {
    use super::step_applies;
    use serde_json::json;

    fn ctx(command: &str, is_pr: bool) -> serde_json::Value {
        let event = json!({ "kind": "connector", "event": "github_mention", "repo": "o/r", "payload": { "command": command, "is_pr": is_pr } });
        crate::templates::template_context(Some(&event), &[], None)
    }

    #[test]
    fn a_step_runs_only_when_every_condition_holds() {
        let review = json!({ "when": [{ "value": "{{trigger.command}}", "in": ["review", "approve"] }, { "value": "{{trigger.is_pr}}", "in": ["true"] }] });
        assert!(step_applies(&review, &ctx("review", true)));
        assert!(step_applies(&review, &ctx("approve", true)));
        assert!(!step_applies(&review, &ctx("review", false)));
        assert!(!step_applies(&review, &ctx("ask", true)));
        assert!(step_applies(&json!({}), &ctx("ask", true)));
        assert!(step_applies(&json!({ "when": [] }), &ctx("ask", true)));
        // A condition with no list never holds.
        assert!(!step_applies(&json!({ "when": [{ "value": "{{trigger.command}}" }] }), &ctx("ask", true)));
    }
}
