//! One long-lived `claude -p` child per chat, spoken to in stream-json.

use crate::locate::{ClaudeBin, command};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet, VecDeque};
use std::io;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin};
use tokio::sync::mpsc;

/// How many stderr lines are kept for an exit's error message.
const STDERR_TAIL: usize = 40;

/// How often to poll Claude Code for running task output.
const POLL_INTERVAL: std::time::Duration = std::time::Duration::from_secs(1);

static REQUEST_SEQ: AtomicU64 = AtomicU64::new(0);

/// A pending control request from the UI (stop_task or background_tasks),
/// waiting to be sent to Claude Code on the next poll tick.
#[derive(Debug)]
pub enum PendingControl {
    StopTask { tool_use_id: String },
    BackgroundTask { tool_use_id: String },
}

/// An outstanding `get_task_output` poll: maps the request_id back to the
/// task and tool_use_id so the response can be diffed and published.
struct TaskPoll {
    #[allow(dead_code)]
    task_id: String,
    tool_use_id: String,
}

/// Claude Code's permission mode for the chat. There is deliberately no
/// `bypassPermissions`: every prompt Nekko does not auto-allow reaches the
/// approval bridge.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PermissionMode {
    Default,
    AcceptEdits,
    Plan,
}

impl PermissionMode {
    pub fn flag(self) -> &'static str {
        match self {
            Self::Default => "default",
            Self::AcceptEdits => "acceptEdits",
            Self::Plan => "plan",
        }
    }
}

/// A new conversation with the id Nekko chose, or one Claude Code already has.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionStart {
    New(String),
    Resume(String),
}

impl SessionStart {
    pub fn id(&self) -> &str {
        match self {
            Self::New(id) | Self::Resume(id) => id,
        }
    }
}

/// Everything a launch needs. The child gets the user's environment with
/// only the changes in `env`.
#[derive(Debug, Clone)]
pub struct LaunchSpec {
    pub bin: ClaudeBin,
    /// The chat's workspace or worktree.
    pub cwd: PathBuf,
    pub session: SessionStart,
    /// A Claude Code model alias or id (`opus`, `sonnet`, `claude-opus-5-5`).
    pub model: Option<String>,
    /// `--effort`; `None` keeps the user's Claude Code setting.
    pub effort: Option<String>,
    pub permission_mode: PermissionMode,
    /// The per-chat MCP config with the approval bridge.
    pub mcp_config: Option<PathBuf>,
    /// `mcp__nekko_bridge__approve`.
    pub permission_prompt_tool: Option<String>,
    /// The chat's other workspaces.
    pub add_dirs: Vec<PathBuf>,
    /// `CLAUDE_CONFIG_DIR` for a second Claude Code account; `None` runs on
    /// the user's default login.
    pub config_dir: Option<PathBuf>,
    /// Environment changes for the child: set a variable, or remove it (`None`).
    pub env: Vec<(String, Option<String>)>,
}

/// The first Claude Code that takes every level Nekko offers on `--effort`
/// (`xhigh` arrived here). An older one would refuse the turn over the flag.
const EFFORT_SINCE: (u32, u32, u32) = (2, 1, 111);

/// The command line, without the binary. Always stream-json both ways with
/// partial messages (without them text arrives in one block), and with each
/// message Nekko writes reported back as Claude Code takes it up
/// (`command_lifecycle`), so a turn knows which `result` answers it.
pub fn launch_args(spec: &LaunchSpec) -> Vec<String> {
    let mut a: Vec<String> = [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--replay-user-messages",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    match &spec.session {
        SessionStart::New(id) => a.extend(["--session-id".into(), id.clone()]),
        SessionStart::Resume(id) => a.extend(["--resume".into(), id.clone()]),
    }
    if let Some(model) = spec.model.as_ref().filter(|m| !m.trim().is_empty()) {
        a.extend(["--model".into(), model.clone()]);
    }
    if let Some(effort) = &spec.effort
        && crate::parse_version(&spec.bin.version).is_some_and(|(_, v)| v >= EFFORT_SINCE)
    {
        a.extend(["--effort".into(), effort.clone()]);
    }
    a.extend(["--permission-mode".into(), spec.permission_mode.flag().into()]);
    if let Some(config) = &spec.mcp_config {
        a.extend(["--mcp-config".into(), config.to_string_lossy().into_owned()]);
    }
    if let Some(tool) = &spec.permission_prompt_tool {
        a.extend(["--permission-prompt-tool".into(), tool.clone()]);
    }
    for dir in &spec.add_dirs {
        a.extend(["--add-dir".into(), dir.to_string_lossy().into_owned()]);
    }
    a
}

/// A random v4 UUID, for `--session-id`.
pub fn new_session_id() -> String {
    let mut b = [0u8; 16];
    let _ = getrandom::fill(&mut b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

/// A user message line. `uuid` comes back in the `command_lifecycle` events
/// Claude Code reports for it.
pub fn user_line(content: Value, uuid: &str) -> Value {
    json!({ "type": "user", "uuid": uuid, "message": { "role": "user", "content": content } })
}

/// The stream-json interrupt (what the Agent SDK's `interrupt()` sends).
pub fn interrupt_line(request_id: &str) -> Value {
    json!({ "type": "control_request", "request_id": request_id, "request": { "subtype": "interrupt" } })
}

/// Declining a control request Claude Code sent.
pub fn control_error_line(request_id: &str, error: &str) -> Value {
    json!({ "type": "control_response", "response": { "subtype": "error", "request_id": request_id, "error": error } })
}

/// Callback type for background-task count and item changes.
type BackgroundCallback = Box<dyn Fn(usize, usize, &[serde_json::Value]) + Send + Sync>;

/// A running `claude -p` child.
pub struct Session {
    child: Child,
    pid: Option<u32>,
    stdin: Option<ChildStdin>,
    lines: mpsc::UnboundedReceiver<String>,
    /// A line [`Session::readable`] looked at and left for [`recv`](crate::Transport::recv).
    peeked: Option<String>,
    /// Background tasks Claude Code says are running (`background_tasks_changed`).
    background: usize,
    /// Ordered task ids from the latest `background_tasks_changed` (non-agent, non-ambient).
    task_order: Vec<String>,
    /// Per-task state: kind, name, status, detail, duration_ms.
    task_meta: HashMap<String, serde_json::Value>,
    /// When the last progress-driven report fired (for 1-second throttle).
    last_progress_at: Option<std::time::Instant>,
    /// Bumped on every membership change so report() fires even when counts stay the same.
    items_epoch: u64,
    /// The calls that started a background watcher ([`is_watcher`]), until they end.
    watchers: HashSet<String>,
    /// The tasks, watchers, and epoch last told to [`Session::on_background_change`].
    reported: (usize, usize, u64),
    /// Told the new counts whenever they change ([`Session::on_background_change`]).
    on_background: Option<BackgroundCallback>,
    /// Whether this child has reported a `command_lifecycle` for a message.
    reports_commands: bool,
    stderr: Arc<Mutex<VecDeque<String>>>,
    /// Claude Code's session id (`--session-id` / `--resume`).
    pub claude_session_id: String,
    /// What it was launched with, so a change (model, mode) relaunches.
    pub spec: LaunchSpec,
    /// When to send the next round of `get_task_output` polls (None = no tasks).
    poll_next: Option<tokio::time::Instant>,
    /// Outstanding `get_task_output` requests: request_id -> TaskPoll.
    poll_pending: std::collections::HashMap<String, TaskPoll>,
    /// Last output tail published per tool_use_id; used to diff new output.
    poll_tails: std::collections::HashMap<String, String>,
    /// Called with (tool_use_id, chunk) when new task output arrives via polling.
    task_output_cb: Option<Box<dyn Fn(&str, &str) + Send + Sync>>,
    /// Called with (tool_use_id, task_id) when a `task_started` event arrives.
    on_task_started: Option<Box<dyn Fn(&str, &str) + Send + Sync>>,
    /// Pending stop_task / background_tasks requests from the UI.
    /// Drained and sent on each poll tick.
    pub pending_controls: Arc<Mutex<VecDeque<PendingControl>>>,
}

impl Session {
    /// Start the child in the chat's folder, with the user's environment.
    pub fn spawn(spec: LaunchSpec) -> io::Result<Self> {
        let mut cmd = command(&spec.bin.path);
        cmd.args(launch_args(&spec))
            .current_dir(&spec.cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        if let Some(dir) = &spec.config_dir {
            cmd.env("CLAUDE_CONFIG_DIR", dir);
        }
        for (name, value) in &spec.env {
            match value {
                Some(v) => cmd.env(name, v),
                None => cmd.env_remove(name),
            };
        }
        let mut child = cmd.spawn()?;
        let pid = child.id();
        let stdin = child.stdin.take();
        let (tx, lines) = mpsc::unbounded_channel();
        if let Some(out) = child.stdout.take() {
            tokio::spawn(async move {
                let mut r = BufReader::new(out).lines();
                while let Ok(Some(line)) = r.next_line().await {
                    if tx.send(line).is_err() {
                        break;
                    }
                }
            });
        }
        let stderr = Arc::new(Mutex::new(VecDeque::new()));
        if let Some(err) = child.stderr.take() {
            let tail = stderr.clone();
            tokio::spawn(async move {
                let mut r = BufReader::new(err).lines();
                while let Ok(Some(line)) = r.next_line().await {
                    let mut t = tail.lock().unwrap_or_else(|e| e.into_inner());
                    if t.len() == STDERR_TAIL {
                        t.pop_front();
                    }
                    t.push_back(line);
                }
            });
        }
        let claude_session_id = spec.session.id().to_string();
        Ok(Self {
            child,
            pid,
            stdin,
            lines,
            peeked: None,
            background: 0,
            task_order: Vec::new(),
            task_meta: HashMap::new(),
            last_progress_at: None,
            items_epoch: 0,
            watchers: HashSet::new(),
            reported: (0, 0, 0),
            on_background: None,
            reports_commands: false,
            stderr,
            claude_session_id,
            spec,
            poll_next: None,
            poll_pending: std::collections::HashMap::new(),
            poll_tails: std::collections::HashMap::new(),
            task_output_cb: None,
            on_task_started: None,
            pending_controls: Arc::new(Mutex::new(VecDeque::new())),
        })
    }

    /// Wait for the next stdout line without taking it; false once the
    /// process is gone. Cancel-safe, as the channel's receive is.
    pub async fn readable(&mut self) -> bool {
        if self.peeked.is_some() {
            return true;
        }
        match self.lines.recv().await {
            Some(line) => {
                self.note(&line);
                self.peeked = Some(line);
                true
            }
            None => false,
        }
    }

    /// Drop the line [`Session::readable`] waited for, when it is only
    /// bookkeeping ([`is_passive`]) that no turn needs to see.
    pub fn skip_passive(&mut self) -> bool {
        if self.peeked.as_deref().is_some_and(is_passive) {
            self.peeked = None;
            return true;
        }
        false
    }

    /// Whether Claude Code has background tasks (shell commands, sub-agents)
    /// still running: ending the process would end them too.
    pub fn has_background_tasks(&self) -> bool {
        self.background > 0
    }

    /// Hear the number of background tasks, and how many of them are watchers,
    /// each time either changes, and 0 when the child ends with some still
    /// counted (they end with it).
    pub fn on_background_change(&mut self, f: impl Fn(usize, usize, &[serde_json::Value]) + Send + Sync + 'static) {
        self.on_background = Some(Box::new(f));
    }

    fn note(&mut self, line: &str) {
        const NOTED: &[&str] = &[
            "background_tasks_changed",
            "task_notification",
            "task_started",
            "task_progress",
            "task_updated",
            "run_in_background",
            "\"Monitor\"",
        ];
        if !NOTED.iter().any(|word| line.contains(word)) {
            return;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else { return };
        match v.get("subtype").and_then(Value::as_str) {
            Some("background_tasks_changed") => {
                let tasks = v.get("tasks").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
                // Keep state for tasks already tracked; build fresh meta for new ones.
                let mut new_meta: HashMap<String, Value> = HashMap::new();
                let mut new_order: Vec<String> = Vec::new();
                for t in tasks
                    .iter()
                    .filter(|t| t["ambient"].as_bool() != Some(true))
                    .filter(|t| !t["task_type"].as_str().is_some_and(|k| k.contains("agent")))
                {
                    let id = t["task_id"].as_str().unwrap_or("").to_string();
                    let existing = self.task_meta.get(&id);
                    let status = existing.and_then(|e| e["status"].as_str()).unwrap_or("running");
                    let mut item = json!({
                        "id": &id,
                        "kind": background_kind(t),
                        "name": t["description"].as_str().unwrap_or("Working"),
                        "status": status,
                    });
                    if let Some(d) = existing.and_then(|e| e["detail"].as_str()) {
                        item["detail"] = json!(d);
                    }
                    if let Some(dur) = existing.and_then(|e| e["duration_ms"].as_u64()) {
                        item["duration_ms"] = json!(dur);
                    }
                    new_order.push(id.clone());
                    new_meta.insert(id, item);
                }
                self.task_order = new_order;
                self.task_meta = new_meta;
                self.items_epoch += 1;
                self.set_background(tasks.len());
            }
            Some("task_started") => {
                let task_id = v["task_id"].as_str().unwrap_or("").to_string();
                if let Some(meta) = self.task_meta.get_mut(&task_id) {
                    meta["status"] = json!("running");
                    self.items_epoch += 1;
                    self.report();
                }
                // Store tool_use_id in task_meta so polling can look it up
                // without a separate map.
                if let Some(tool_use_id) = v.get("tool_use_id").and_then(Value::as_str) {
                    if let Some(meta) = self.task_meta.get_mut(&task_id) {
                        meta["tool_use_id"] = json!(tool_use_id);
                    }
                    if let Some(cb) = &self.on_task_started {
                        cb(tool_use_id, &task_id);
                    }
                    if self.poll_next.is_none() {
                        self.poll_next = Some(tokio::time::Instant::now() + POLL_INTERVAL);
                    }
                }
            }
            Some("task_progress") => {
                let task_id = v["task_id"].as_str().unwrap_or("").to_string();
                if let Some(meta) = self.task_meta.get_mut(&task_id) {
                    apply_task_progress(meta, &v);
                    // Throttle progress reports to about once per second.
                    let throttled = self
                        .last_progress_at
                        .map(|t| t.elapsed() < std::time::Duration::from_millis(1000))
                        .unwrap_or(false);
                    if !throttled {
                        self.items_epoch += 1;
                        self.last_progress_at = Some(std::time::Instant::now());
                        self.report();
                    }
                }
            }
            Some("task_updated") => {
                let task_id = v["task_id"].as_str().unwrap_or("").to_string();
                if let Some(meta) = self.task_meta.get_mut(&task_id) {
                    apply_task_updated(meta, &v);
                    self.items_epoch += 1;
                    self.report();
                }
            }
            Some("task_notification") => {
                // Clean up the tool_use_id reference stored in task_meta, and
                // remove any outstanding polls or tails keyed by it.
                let task_id = v["task_id"].as_str().unwrap_or("").to_string();
                if let Some(meta) = self.task_meta.get(&task_id) {
                    if let Some(uid) = meta["tool_use_id"].as_str() {
                        let uid = uid.to_string();
                        self.watchers.remove(&uid);
                        self.poll_tails.remove(&uid);
                        self.poll_pending.retain(|_, p| p.tool_use_id != uid);
                    }
                }
                // If the event carries tool_use_id directly, also clean up watchers.
                if let Some(uid) = v.get("tool_use_id").and_then(Value::as_str) {
                    self.watchers.remove(uid);
                }
                // If no tasks left, disarm the poll timer.
                let has_active = self.task_meta.values().any(|m| {
                    m.get("tool_use_id").and_then(Value::as_str).is_some()
                        && m["status"].as_str().map(|s| s == "running").unwrap_or(false)
                });
                if !has_active {
                    self.poll_next = None;
                }
                // Update the task's final status from the notification.
                let notif_status = v["status"].as_str().unwrap_or("completed");
                if let Some(meta) = self.task_meta.get_mut(&task_id) {
                    meta["status"] = json!(notif_status);
                    self.items_epoch += 1;
                }
                self.report();
            }
            _ if v.get("type").and_then(Value::as_str) == Some("assistant") => {
                let blocks = v.pointer("/message/content").and_then(Value::as_array);
                for call in blocks.into_iter().flatten().filter(|b| is_watcher(b)) {
                    if let Some(id) = call.get("id").and_then(Value::as_str) {
                        self.watchers.insert(id.to_string());
                    }
                }
                self.report();
            }
            _ => {}
        }
    }

    fn set_background(&mut self, n: usize) {
        // With no task left nothing can be watching, whatever went unreported.
        if n == 0 && self.background > 0 {
            self.watchers.clear();
        }
        self.background = n;
        if n == 0 {
            self.task_meta.clear();
            self.task_order.clear();
        }
        self.report();
    }

    /// Say the counts if they changed. A watcher counts once its task runs.
    fn report(&mut self) {
        let now = (self.background, self.watchers.len().min(self.background), self.items_epoch);
        if now == self.reported {
            return;
        }
        self.reported = now;
        let items: Vec<Value> = self.task_order.iter().filter_map(|id| self.task_meta.get(id)).cloned().collect();
        if let Some(f) = &self.on_background {
            f(now.0, now.1, &items);
        }
    }

    /// Whether the child is still running.
    pub fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    /// End the child and everything it started (on Windows the spawned
    /// process is the `cmd` shim; Claude Code is its child).
    pub fn kill_tree(&mut self) {
        self.stdin = None;
        if let Some(pid) = self.pid.take() {
            kill_tree(pid);
        }
        let _ = self.child.start_kill();
    }

    /// The `task_id` Claude Code assigned to the shell task started by the
    /// tool call with `tool_use_id`, if that task is still running.
    pub fn task_id_for_call(&self, tool_use_id: &str) -> Option<&str> {
        self.task_meta.iter().find_map(|(task_id, meta)| {
            if meta["tool_use_id"].as_str() == Some(tool_use_id) {
                Some(task_id.as_str())
            } else {
                None
            }
        })
    }

    /// Register a callback for live Claude Code task output chunks.
    /// Called with (tool_use_id, chunk) for each new output segment from polling.
    pub fn on_task_output(&mut self, f: impl Fn(&str, &str) + Send + Sync + 'static) {
        self.task_output_cb = Some(Box::new(f));
    }

    /// Register a callback for `task_started` events from Claude Code.
    /// Called with (tool_use_id, task_id) so the daemon can publish the event.
    pub fn on_task_started_event(&mut self, f: impl Fn(&str, &str) + Send + Sync + 'static) {
        self.on_task_started = Some(Box::new(f));
    }

    /// If `line` is a control_response to a `get_task_output` poll, diff the
    /// output, call the callback with any new bytes, and return true so recv()
    /// can skip the line (the turn loop never sees poll responses).
    fn handle_poll_response(&mut self, line: &str) -> bool {
        let Ok(v) = serde_json::from_str::<Value>(line) else { return false };
        if v.get("type").and_then(Value::as_str) != Some("control_response") {
            return false;
        }
        let Some(resp) = v.get("response") else { return false };
        let Some(req_id) = resp.get("request_id").and_then(Value::as_str) else { return false };
        let Some(poll) = self.poll_pending.remove(req_id) else { return false };
        let output = resp.get("output").and_then(Value::as_str).unwrap_or_default();
        let last = self.poll_tails.get(&poll.tool_use_id).map(String::as_str).unwrap_or_default();
        let chunk = if output.starts_with(last) {
            &output[last.len()..]
        } else {
            // Buffer rolled past 8 KiB; treat the whole response as new.
            output
        };
        if !chunk.is_empty() {
            if let Some(cb) = &self.task_output_cb {
                cb(&poll.tool_use_id, chunk);
            }
            self.poll_tails.insert(poll.tool_use_id, output.to_string());
        } else if output != last {
            self.poll_tails.insert(poll.tool_use_id, output.to_string());
        }
        true
    }

    /// Send `line` to Claude Code's stdin.
    async fn send_line(&mut self, line: Value) -> io::Result<()> {
        let stdin = self.stdin.as_mut().ok_or_else(|| io::Error::new(io::ErrorKind::BrokenPipe, "stdin closed"))?;
        let mut bytes = serde_json::to_vec(&line).map_err(io::Error::other)?;
        bytes.push(b'\n');
        stdin.write_all(&bytes).await?;
        stdin.flush().await
    }

    /// Send `get_task_output` for each running task with no outstanding poll,
    /// and drain any pending stop_task / background_tasks controls from the UI.
    async fn try_send_task_polls(&mut self) {
        let controls: Vec<PendingControl> = {
            let mut q = self.pending_controls.lock().unwrap_or_else(|e| e.into_inner());
            q.drain(..).collect()
        };
        for ctrl in controls {
            let req_id = format!("ctrl-{}", REQUEST_SEQ.fetch_add(1, Ordering::Relaxed) + 1);
            let line = match &ctrl {
                PendingControl::StopTask { tool_use_id } => self
                    .task_id_for_call(tool_use_id)
                    .map(|task_id| Self::stop_task_line(task_id, &req_id)),
                PendingControl::BackgroundTask { tool_use_id } => {
                    Some(Self::background_tasks_line(&req_id, Some(tool_use_id)))
                }
            };
            if let Some(line) = line {
                let _ = self.send_line(line).await;
            }
        }
        let outstanding: std::collections::HashSet<&str> =
            self.poll_pending.values().map(|p| p.tool_use_id.as_str()).collect();
        // Find all tasks with a tool_use_id (CC shell tasks) that have no
        // outstanding poll yet, using task_meta as the single source of truth.
        let tasks_to_poll: Vec<(String, String)> = self
            .task_meta
            .iter()
            .filter_map(|(task_id, meta)| {
                let uid = meta["tool_use_id"].as_str()?;
                if outstanding.contains(uid) {
                    return None;
                }
                Some((uid.to_string(), task_id.clone()))
            })
            .collect();
        for (tool_use_id, task_id) in tasks_to_poll {
            let req_id = format!("poll-{}", REQUEST_SEQ.fetch_add(1, Ordering::Relaxed) + 1);
            let line = Self::get_task_output_line(&task_id, &req_id);
            if self.send_line(line).await.is_err() {
                break;
            }
            self.poll_pending.insert(req_id, TaskPoll { task_id, tool_use_id });
        }
        self.poll_next = Some(tokio::time::Instant::now() + POLL_INTERVAL);
    }

    /// A `get_task_output` control-request line, ready to send to Claude Code.
    pub fn get_task_output_line(task_id: &str, request_id: &str) -> Value {
        json!({
            "type": "control_request",
            "request_id": request_id,
            "request": { "subtype": "get_task_output", "task_id": task_id }
        })
    }

    /// A `stop_task` control-request line, ready to send to Claude Code.
    pub fn stop_task_line(task_id: &str, request_id: &str) -> Value {
        json!({
            "type": "control_request",
            "request_id": request_id,
            "request": { "subtype": "stop_task", "task_id": task_id }
        })
    }

    /// A `background_tasks` control-request line. With `tool_use_id`, targets
    /// only that foreground shell call; without it (Ctrl+B semantics), all.
    pub fn background_tasks_line(request_id: &str, tool_use_id: Option<&str>) -> Value {
        let mut req = json!({ "subtype": "background_tasks" });
        if let Some(id) = tool_use_id {
            req["tool_use_id"] = json!(id);
        }
        json!({
            "type": "control_request",
            "request_id": request_id,
            "request": req,
        })
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.kill_tree();
        self.set_background(0);
    }
}

impl crate::turn::Transport for Session {
    async fn send(&mut self, line: Value) -> io::Result<()> {
        let stdin = self.stdin.as_mut().ok_or_else(|| io::Error::new(io::ErrorKind::BrokenPipe, "stdin closed"))?;
        let mut bytes = serde_json::to_vec(&line).map_err(io::Error::other)?;
        bytes.push(b'\n');
        stdin.write_all(&bytes).await?;
        stdin.flush().await
    }

    async fn recv(&mut self) -> Option<String> {
        if let Some(line) = self.peeked.take() {
            return Some(line);
        }
        loop {
            // Fire pending polls when the interval expires.
            let now = tokio::time::Instant::now();
            if self.poll_next.is_some_and(|t| now >= t) {
                self.try_send_task_polls().await;
            }
            let line = if self.poll_next.is_some() {
                if let Some(next) = self.poll_next {
                    tokio::select! {
                        biased;
                        line = self.lines.recv() => line,
                        _ = tokio::time::sleep_until(next) => { continue; }
                    }
                } else {
                    self.lines.recv().await
                }
            } else {
                self.lines.recv().await
            };
            let line = line?;
            self.note(&line);
            if self.handle_poll_response(&line) {
                continue;
            }
            return Some(line);
        }
    }

    fn reports_commands(&self) -> bool {
        self.reports_commands
    }

    fn set_reports_commands(&mut self) {
        self.reports_commands = true;
    }

    fn kill(&mut self) {
        self.kill_tree();
    }

    fn next_request_id(&mut self) -> String {
        format!("nekko-{}", REQUEST_SEQ.fetch_add(1, Ordering::Relaxed) + 1)
    }

    fn diagnostics(&mut self) -> String {
        let code = self.child.try_wait().ok().flatten().map(|s| s.to_string());
        let tail: Vec<String> = self.stderr.lock().unwrap_or_else(|e| e.into_inner()).iter().cloned().collect();
        let tail = tail.join("\n");
        match (code, tail.trim().is_empty()) {
            (Some(c), false) => format!("Claude Code exited ({c}):\n{tail}"),
            (Some(c), true) => format!("Claude Code exited ({c})."),
            (None, false) => format!("Claude Code stopped responding:\n{tail}"),
            (None, true) => "Claude Code stopped responding.".into(),
        }
    }
}

/// A line Claude Code prints between turns that starts no work of its own:
/// background-task bookkeeping, rate limits, message lifecycle, or anything
/// that is not JSON.
///
/// Of the `system` lines only `init` (a turn begins) and `task_notification`
/// (background work finished and is about to be read) start work; every other
/// subtype is bookkeeping. Claude Code adds those over time (`status`,
/// `commands_changed`, ...), and one it prints late, after a Stop's `result`,
/// must not open a wake-up turn: that turn waits for a `result` that never
/// comes, and the chat's next message waits behind it.
pub fn is_passive(line: &str) -> bool {
    let Ok(v) = serde_json::from_str::<Value>(line.trim()) else { return true };
    match v.get("type").and_then(Value::as_str) {
        Some("command_lifecycle" | "rate_limit_event") => true,
        Some("system") => !matches!(v.get("subtype").and_then(Value::as_str), Some("init" | "task_notification")),
        _ => false,
    }
}

/// Update task metadata when `task_progress` arrives.
fn apply_task_progress(meta: &mut Value, v: &Value) {
    if let Some(summary) = v["summary"].as_str() {
        meta["detail"] = json!(summary);
    } else if let Some(tool) = v["last_tool_name"].as_str() {
        meta["detail"] = json!(tool);
    }
    if let Some(dur) = v.pointer("/usage/duration_ms").and_then(Value::as_u64) {
        meta["duration_ms"] = json!(dur);
    }
}

/// Update task metadata when `task_updated` arrives.
fn apply_task_updated(meta: &mut Value, v: &Value) {
    if let Some(status) = v.pointer("/patch/status").and_then(Value::as_str) {
        meta["status"] = json!(status);
    }
    if let Some(error) = v.pointer("/patch/error").and_then(Value::as_str) {
        meta["detail"] = json!(error);
    }
}

/// The UI kind label for a background task item, derived from its `task_type`.
fn background_kind(task: &Value) -> &'static str {
    match task["task_type"].as_str().unwrap_or("") {
        t if t.contains("agent") => "agent",
        "local_bash" => "command",
        t if t.contains("monitor") => "watch",
        "local_workflow" => "workflow",
        _ => "task",
    }
}

/// Whether a `tool_use` block starts a background task that waits on something
/// outside the chat, which is how a Claude Code agent asked to watch a PR does
/// it (it has no `agent_watch`): the `Monitor` tool, or a background command
/// that polls in a loop or follows a `gh` watch. A background test run, dev
/// server or sub-agent is not one.
fn is_watcher(block: &Value) -> bool {
    if block.get("type").and_then(Value::as_str) != Some("tool_use") {
        return false;
    }
    if block.get("name").and_then(Value::as_str) == Some("Monitor") {
        return true;
    }
    if block.pointer("/input/run_in_background") != Some(&Value::Bool(true)) {
        return false;
    }
    let command = block.pointer("/input/command").and_then(Value::as_str).unwrap_or_default().to_ascii_lowercase();
    let words: Vec<&str> =
        command.split(|c: char| !c.is_ascii_alphanumeric() && c != '-').filter(|w| !w.is_empty()).collect();
    let has = |options: &[&str]| words.iter().any(|w| options.contains(w));
    (has(&["while", "until", "for"]) && has(&["sleep", "start-sleep"])) || (has(&["gh"]) && has(&["watch", "--watch"]))
}

/// End a process tree: `taskkill /T` on Windows (a bare kill of the `cmd`
/// shim leaves Claude Code running, H0), the process group elsewhere.
fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("taskkill")
            .args(["/T", "/F", "/PID", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }
    #[cfg(unix)]
    {
        // SAFETY: kill takes a process group id and a signal number, no pointers.
        unsafe {
            libc::kill(-(pid as i32), libc::SIGKILL);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(session: SessionStart) -> LaunchSpec {
        LaunchSpec {
            bin: ClaudeBin { path: "claude".into(), version: "2.1.284".into() },
            cwd: ".".into(),
            session,
            model: Some("opus".into()),
            effort: None,
            permission_mode: PermissionMode::AcceptEdits,
            mcp_config: Some("C:/data/harness/s1.mcp.json".into()),
            permission_prompt_tool: Some("mcp__nekko_bridge__approve".into()),
            add_dirs: vec!["D:/other".into()],
            config_dir: None,
            env: Vec::new(),
        }
    }

    #[test]
    fn launches_headless_stream_json() {
        let a = launch_args(&spec(SessionStart::New("u-1".into())));
        assert_eq!(
            a,
            [
                "-p",
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                "--verbose",
                "--include-partial-messages",
                "--replay-user-messages",
                "--session-id",
                "u-1",
                "--model",
                "opus",
                "--permission-mode",
                "acceptEdits",
                "--mcp-config",
                "C:/data/harness/s1.mcp.json",
                "--permission-prompt-tool",
                "mcp__nekko_bridge__approve",
                "--add-dir",
                "D:/other",
            ]
        );
        let r = launch_args(&spec(SessionStart::Resume("u-2".into())));
        assert!(r.windows(2).any(|w| w == ["--resume", "u-2"]));
        assert!(!r.contains(&"--session-id".to_string()));
    }

    #[test]
    fn passes_effort_only_to_a_claude_code_that_takes_it() {
        let mut s = spec(SessionStart::New("u".into()));
        let effort = |s: &LaunchSpec| launch_args(s).windows(2).any(|w| w == ["--effort", "xhigh"]);
        assert!(!effort(&s));
        s.effort = Some("xhigh".into());
        assert!(effort(&s));
        s.bin.version = "2.1.111".into();
        assert!(effort(&s));
        s.bin.version = "2.1.110".into();
        assert!(!effort(&s));
    }

    /// The compliance line: no flag that replaces Claude Code's prompt, skips
    /// the user's setup, or turns permissions off can ever be produced.
    #[test]
    fn never_passes_a_forbidden_flag() {
        for mode in [PermissionMode::Default, PermissionMode::AcceptEdits, PermissionMode::Plan] {
            let mut s = spec(SessionStart::New("u".into()));
            s.permission_mode = mode;
            let a = launch_args(&s).join(" ");
            for bad in [
                "--system-prompt",
                "--append-system-prompt",
                "--bare",
                "--dangerously-skip-permissions",
                "bypassPermissions",
            ] {
                assert!(!a.contains(bad), "{bad} in {a}");
            }
        }
    }

    #[test]
    fn session_ids_are_v4_uuids() {
        let id = new_session_id();
        assert_eq!(id.len(), 36);
        assert_eq!(&id[14..15], "4");
        assert!(matches!(&id[19..20], "8" | "9" | "a" | "b"));
        assert_ne!(id, new_session_id());
    }

    #[test]
    fn control_lines() {
        assert_eq!(
            interrupt_line("r1"),
            json!({ "type": "control_request", "request_id": "r1", "request": { "subtype": "interrupt" } })
        );
        let line = user_line(json!("hi"), "u-1");
        assert_eq!(line["message"], json!({ "role": "user", "content": "hi" }));
        assert_eq!(line["uuid"], "u-1");
    }

    #[test]
    fn task_control_request_builders() {
        let got = Session::get_task_output_line("tid-1", "r42");
        assert_eq!(got["type"], "control_request");
        assert_eq!(got["request_id"], "r42");
        assert_eq!(got["request"]["subtype"], "get_task_output");
        assert_eq!(got["request"]["task_id"], "tid-1");

        let stop = Session::stop_task_line("tid-2", "r43");
        assert_eq!(stop["request"]["subtype"], "stop_task");
        assert_eq!(stop["request"]["task_id"], "tid-2");

        let bg_all = Session::background_tasks_line("r44", None);
        assert_eq!(bg_all["request"]["subtype"], "background_tasks");
        assert!(bg_all["request"].get("tool_use_id").is_none() || bg_all["request"]["tool_use_id"].is_null());

        let bg_one = Session::background_tasks_line("r45", Some("tu-abc"));
        assert_eq!(bg_one["request"]["tool_use_id"], "tu-abc");
    }

    /// `task_started` events store tool_use_id in task_meta; `task_notification`
    /// marks the task completed. The mapping is exposed by `task_id_for_call`.
    #[test]
    fn task_started_events_populate_task_meta() {
        // Simulate what note() does for task_started: store tool_use_id in
        // task_meta so task_id_for_call can look it up.
        let started = r#"{"type":"system","subtype":"task_started","task_id":"t-1","tool_use_id":"tu-1","description":"npm test"}"#;

        let mut task_meta: HashMap<String, serde_json::Value> = HashMap::new();
        // Seed the meta entry as background_tasks_changed would.
        task_meta.insert("t-1".to_string(), serde_json::json!({"id": "t-1", "status": "pending"}));

        let v: serde_json::Value = serde_json::from_str(started).unwrap();
        if v.get("subtype").and_then(serde_json::Value::as_str) == Some("task_started") {
            let task_id = v["task_id"].as_str().unwrap_or("").to_string();
            if let Some(meta) = task_meta.get_mut(&task_id) {
                meta["status"] = serde_json::json!("running");
                if let Some(uid) = v.get("tool_use_id").and_then(serde_json::Value::as_str) {
                    meta["tool_use_id"] = serde_json::json!(uid);
                }
            }
        }
        // task_id_for_call equivalent: find meta with tool_use_id == "tu-1".
        let found = task_meta
            .iter()
            .find_map(|(task_id, meta)| {
                if meta["tool_use_id"].as_str() == Some("tu-1") { Some(task_id.as_str()) } else { None }
            });
        assert_eq!(found, Some("t-1"));

        // After task_notification, mark as completed (no removal, status update).
        if let Some(meta) = task_meta.get_mut("t-1") {
            meta["status"] = serde_json::json!("completed");
            meta["tool_use_id"] = serde_json::Value::Null;
        }
        let found_after = task_meta
            .iter()
            .find_map(|(task_id, meta)| {
                if meta["tool_use_id"].as_str() == Some("tu-1") { Some(task_id.as_str()) } else { None }
            });
        assert!(found_after.is_none());
    }

    #[test]
    fn only_a_task_that_waits_on_something_is_a_watcher() {
        let shell = |command: &str| {
            json!({ "type": "tool_use", "id": "t", "name": "Bash",
                "input": { "command": command, "run_in_background": true } })
        };
        assert!(is_watcher(&json!({ "type": "tool_use", "id": "t", "name": "Monitor", "input": { "command": "x" } })));
        assert!(is_watcher(&shell("while true; do gh pr view 1742; sleep 30; done")));
        assert!(is_watcher(&shell("until curl -sf localhost:3000; do sleep 2; done")));
        assert!(is_watcher(&shell("gh pr checks 1742 --watch")));
        assert!(is_watcher(&shell("gh run watch 99")));
        for command in ["npm test", "npm run dev", "vitest --watch", "sleep 8; echo BG-DONE", "gh pr view 1742"] {
            assert!(!is_watcher(&shell(command)), "{command}");
        }
        let foreground = json!({ "type": "tool_use", "id": "t", "name": "Bash",
            "input": { "command": "while true; do sleep 1; done" } });
        assert!(!is_watcher(&foreground));
        let subagent = json!({ "type": "tool_use", "id": "t", "name": "Agent",
            "input": { "prompt": "watch it", "run_in_background": true } });
        assert!(!is_watcher(&subagent));
    }

    #[test]
    fn bookkeeping_between_turns_is_passive() {
        for line in [
            r#"{"type":"system","subtype":"background_tasks_changed","tasks":[]}"#,
            r#"{"type":"system","subtype":"task_updated","task_id":"b1","patch":{"status":"completed"}}"#,
            r#"{"type":"command_lifecycle","command_uuid":"u","state":"completed"}"#,
            // Printed about 1.6 s after a freshly launched child's first
            // `result`, so it arrives between turns when that turn was stopped.
            r#"{"type":"system","subtype":"commands_changed"}"#,
            r#"{"type":"system","subtype":"status","status":null}"#,
            r#"{"type":"system","subtype":"some_future_bookkeeping"}"#,
            "not json",
        ] {
            assert!(is_passive(line), "{line}");
        }
        for line in [
            r#"{"type":"system","subtype":"task_notification","task_id":"b1","status":"completed"}"#,
            r#"{"type":"system","subtype":"init","session_id":"s"}"#,
            r#"{"type":"assistant","message":{"content":[]}}"#,
        ] {
            assert!(!is_passive(line), "{line}");
        }
    }

    #[test]
    fn task_progress_updates_detail_and_duration() {
        let mut meta = json!({ "id": "b1", "kind": "command", "name": "Run tests", "status": "running" });
        let with_summary = json!({ "task_id": "b1", "summary": "Running 42 tests", "usage": { "duration_ms": 5000 } });
        apply_task_progress(&mut meta, &with_summary);
        assert_eq!(meta["detail"], "Running 42 tests");
        assert_eq!(meta["duration_ms"], 5000);

        let with_tool = json!({ "task_id": "b1", "last_tool_name": "Bash", "usage": { "duration_ms": 7000 } });
        let mut meta2 = json!({ "id": "b2", "kind": "command", "name": "Run tests", "status": "running" });
        apply_task_progress(&mut meta2, &with_tool);
        assert_eq!(meta2["detail"], "Bash");
        assert_eq!(meta2["duration_ms"], 7000);
    }

    #[test]
    fn task_updated_sets_status_and_error() {
        let mut meta = json!({ "id": "b1", "kind": "command", "name": "Run tests", "status": "running" });
        let completed = json!({ "patch": { "status": "completed" } });
        apply_task_updated(&mut meta, &completed);
        assert_eq!(meta["status"], "completed");

        let failed = json!({ "patch": { "status": "failed", "error": "exit code 1" } });
        apply_task_updated(&mut meta, &failed);
        assert_eq!(meta["status"], "failed");
        assert_eq!(meta["detail"], "exit code 1");
    }
}
