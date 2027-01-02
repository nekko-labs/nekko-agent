//! One long-lived `claude -p` child per chat, spoken to in stream-json.

use crate::locate::{ClaudeBin, command};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet, VecDeque};
use std::io;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin};
use tokio::sync::{Notify, mpsc, oneshot};

/// How many stderr lines are kept for an exit's error message.
const STDERR_TAIL: usize = 40;

/// How often to poll Claude Code for running task output.
const POLL_INTERVAL: std::time::Duration = std::time::Duration::from_secs(1);

static REQUEST_SEQ: AtomicU64 = AtomicU64::new(0);

/// A pending control request from the UI (stop_task or background_tasks),
/// waiting to be sent to Claude Code.
#[derive(Debug)]
pub enum PendingControl {
    StopTask { tool_use_id: String },
    BackgroundTask { tool_use_id: String },
}

/// The control requests waiting for a child. Whoever reads the child, a turn or
/// the idle watch between turns, sends each as it comes.
#[derive(Debug, Default)]
pub struct Controls {
    queue: Mutex<VecDeque<PendingControl>>,
    added: Notify,
}

impl Controls {
    pub fn push(&self, ctrl: PendingControl) {
        self.queue.lock().unwrap_or_else(|e| e.into_inner()).push_back(ctrl);
        self.added.notify_one();
    }

    fn take(&self) -> Vec<PendingControl> {
        self.queue.lock().unwrap_or_else(|e| e.into_inner()).drain(..).collect()
    }
}

/// A background task that waits on something outside the chat ([`is_watcher`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Watcher {
    /// The call that started it, which is how it is stopped ([`PendingControl::StopTask`]).
    pub id: String,
    /// What Claude Code calls it; empty when it gave no description.
    pub name: String,
    /// When it was started, ms since the epoch.
    pub started_at: u64,
}

/// A shell command Claude Code runs in the background for the chat.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BackgroundCommand {
    /// The call that started it.
    pub id: String,
    /// What Claude Code calls it; empty when it gave no description.
    pub name: String,
    /// When it was started, ms since the epoch.
    pub started_at: u64,
    /// The time limit the call asked for.
    pub timeout_ms: Option<u64>,
    /// The file it writes to, once Claude Code said so.
    pub output: Option<String>,
}

/// The background commands a child runs now, readable without the child.
pub type BackgroundCommands = std::sync::Arc<Mutex<Vec<BackgroundCommand>>>;

/// The file a background command writes to, from the result of the call that
/// started it ("Command running in background with ID: b1. Output is being
/// written to: /tmp/.../b1.output. You will ..."), and whether the text is that
/// sentence and not some other tool's output that holds one.
fn output_file(result: &Value) -> Option<(String, bool)> {
    let text = match &result["content"] {
        Value::String(s) => s.clone(),
        Value::Array(blocks) => blocks.iter().filter_map(|b| b["text"].as_str()).collect(),
        _ => return None,
    };
    let (_, rest) = text.split_once("written to: ")?;
    let end = rest.find(".output")? + ".output".len();
    let own = text.starts_with("Command ") && text.contains("background");
    Some((rest[..end].to_string(), own)).filter(|(p, _)| !p.contains('\n'))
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
    /// Leave no trace of the conversation with Claude Code (an incognito
    /// chat): no transcript on disk, and its auto-memory neither read nor
    /// written. Nothing can resume such a session once its process ends.
    pub private: bool,
    /// Run on the user's own Claude Code settings only, without the folder's
    /// (`folder_settings`). Its `CLAUDE.md` and rules, which are only text,
    /// still reach Claude Code.
    pub own_settings_only: bool,
    /// Text added after Claude Code's own system prompt with its documented
    /// `--append-system-prompt`, where the Claude policy allows it
    /// (`context_note`). Claude Code's prompt is never replaced.
    pub append_system_prompt: Option<String>,
}

/// Claude Code's switch for its auto-memory, set for a private launch.
const NO_AUTO_MEMORY_ENV: &str = "CLAUDE_CODE_DISABLE_AUTO_MEMORY";

/// Has Claude Code read `CLAUDE.md` from `--add-dir` folders (2.1.20 on; an
/// older one goes without the folder's instructions).
const ADD_DIR_MEMORY_ENV: &str = "CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD";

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
    // Every Claude Code Nekko accepts (MIN_VERSION) takes it. With --resume it
    // reads the saved conversation and adds nothing to it.
    if spec.private {
        a.push("--no-session-persistence".into());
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
    // The folder's settings, `.mcp.json`, skills and agents go with the
    // `project` source, and so would its `CLAUDE.md`: naming the folder as an
    // extra directory brings back that text and nothing that runs.
    if spec.own_settings_only {
        a.extend(["--setting-sources".into(), "user".into()]);
        a.extend(["--add-dir".into(), spec.cwd.to_string_lossy().into_owned()]);
    }
    for dir in &spec.add_dirs {
        a.extend(["--add-dir".into(), dir.to_string_lossy().into_owned()]);
    }
    if let Some(note) = spec.append_system_prompt.as_deref().map(one_line).filter(|n| !n.is_empty()) {
        a.extend(["--append-system-prompt".into(), note]);
    }
    a
}

/// The note on one line, with no character Windows' `cmd.exe` would read
/// itself: an npm install runs Claude Code through a `claude.cmd` shim.
fn one_line(note: &str) -> String {
    note.chars()
        .map(|c| match c {
            '"' => '\'',
            '%' => ' ',
            c if c.is_control() => ' ',
            c => c,
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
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

/// Switch the live session's model (`None`: back to Claude Code's default).
pub fn set_model_request(model: Option<&str>) -> Value {
    json!({ "subtype": "set_model", "model": model })
}

/// Switch the live session's effort (`None`: back to what it was launched with).
pub fn set_effort_request(effort: Option<&str>) -> Value {
    json!({ "subtype": "apply_flag_settings", "settings": { "effortLevel": effort } })
}

/// Switch the live session's permission mode.
pub fn set_permission_mode_request(mode: PermissionMode) -> Value {
    json!({ "subtype": "set_permission_mode", "mode": mode.flag() })
}

/// Declining a control request Claude Code sent.
pub fn control_error_line(request_id: &str, error: &str) -> Value {
    json!({ "type": "control_response", "response": { "subtype": "error", "request_id": request_id, "error": error } })
}

/// Answering a control request Claude Code sent (for `can_use_tool`, the
/// decision: `{ behavior: "allow", updatedInput }` or `{ behavior: "deny", message }`).
pub fn control_success_line(request_id: &str, response: Value) -> Value {
    json!({ "type": "control_response", "response": { "subtype": "success", "request_id": request_id, "response": response } })
}

/// The `--permission-prompt-tool` value that sends permission prompts to the
/// host on stdout as `can_use_tool` control requests (what the Agent SDK passes).
pub const STDIO_PROMPTS: &str = "stdio";

type WriteJob = (Vec<u8>, oneshot::Sender<io::Result<()>>);

/// The child's stdin, shared: the turn writes messages and interrupts, and a
/// permission answered later (a person took minutes) is written from its own
/// task. One task owns the pipe, so lines never interleave.
#[derive(Clone)]
pub struct LineWriter {
    tx: mpsc::UnboundedSender<WriteJob>,
    closed: Arc<AtomicBool>,
}

impl LineWriter {
    fn new(mut stdin: Option<ChildStdin>) -> Self {
        let (tx, mut rx) = mpsc::unbounded_channel::<WriteJob>();
        tokio::spawn(async move {
            while let Some((bytes, ack)) = rx.recv().await {
                let result = match stdin.as_mut() {
                    Some(pipe) => match pipe.write_all(&bytes).await {
                        Ok(()) => pipe.flush().await,
                        Err(e) => Err(e),
                    },
                    None => Err(io::Error::new(io::ErrorKind::BrokenPipe, "stdin closed")),
                };
                let _ = ack.send(result);
            }
        });
        Self { tx, closed: Arc::new(AtomicBool::new(false)) }
    }

    /// Write one stream-json line and wait until it is in the pipe.
    pub async fn write(&self, line: &Value) -> io::Result<()> {
        let broken = || io::Error::new(io::ErrorKind::BrokenPipe, "stdin closed");
        if self.closed.load(Ordering::SeqCst) {
            return Err(broken());
        }
        let mut bytes = serde_json::to_vec(line).map_err(io::Error::other)?;
        bytes.push(b'\n');
        let (ack, done) = oneshot::channel();
        self.tx.send((bytes, ack)).map_err(|_| broken())?;
        done.await.unwrap_or_else(|_| Err(broken()))
    }

    /// Queue one line without waiting for it to reach the pipe. Nothing
    /// yields, so a caller whose future may be dropped (the turn's `recv`)
    /// can never send a line without recording that it did. Lines keep their
    /// order with [`LineWriter::write`].
    pub fn queue(&self, line: &Value) -> io::Result<()> {
        let broken = || io::Error::new(io::ErrorKind::BrokenPipe, "stdin closed");
        if self.closed.load(Ordering::SeqCst) {
            return Err(broken());
        }
        let mut bytes = serde_json::to_vec(line).map_err(io::Error::other)?;
        bytes.push(b'\n');
        let (ack, _) = oneshot::channel();
        self.tx.send((bytes, ack)).map_err(|_| broken())
    }

    fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
    }
}

/// A permission prompt's answer, worked out by the host (it may wait on a person).
pub type Answer = std::pin::Pin<Box<dyn std::future::Future<Output = Value> + Send>>;

/// Callback type for background-task count, watcher and item changes.
type BackgroundCallback = Box<dyn Fn(usize, &[Watcher], &[serde_json::Value]) + Send + Sync>;
/// Told two ids about a shell task: (tool_use_id, chunk) or (tool_use_id, task_id).
type TaskCallback = Box<dyn Fn(&str, &str) + Send + Sync>;

/// What a `get_task_output` reply adds to what was already published: `output`
/// is the last (at most 8 KiB) of `total` bytes the command wrote, and `seen`
/// bytes went out before. `None` when nothing is new. When more is new than the
/// window holds, the window is all that can be shown; a cut through a UTF-8
/// character moves to the next character.
pub fn new_output(output: &str, total: u64, seen: u64) -> Option<&str> {
    let fresh = total.saturating_sub(seen);
    if fresh == 0 || output.is_empty() {
        return None;
    }
    let mut start = output.len().saturating_sub(usize::try_from(fresh).unwrap_or(usize::MAX));
    while !output.is_char_boundary(start) {
        start += 1;
    }
    Some(&output[start..]).filter(|chunk| !chunk.is_empty())
}

/// A running `claude -p` child.
pub struct Session {
    child: Child,
    pid: Option<u32>,
    stdin: LineWriter,
    /// Permission prompts still being answered, by control `request_id`: a
    /// `control_cancel_request` from Claude Code drops the answer.
    answers: Arc<Mutex<HashMap<String, tokio::task::AbortHandle>>>,
    lines: mpsc::UnboundedReceiver<String>,
    /// Lines read but left for [`recv`](crate::Transport::recv), oldest
    /// first: the one [`Session::readable`] looked at, and any that came
    /// while [`Session::control`] waited for its answer.
    held: VecDeque<String>,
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
    /// The chat's own background commands, until they end.
    pub commands: BackgroundCommands,
    /// The background watchers ([`is_watcher`]), oldest first, until they end.
    watchers: Vec<Watcher>,
    /// Tasks this session asked Claude Code to stop, by `task_id`: no turn follows the news that they did.
    stopping: HashSet<String>,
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
    /// How many bytes of each tool_use_id's output were already published
    /// (`get_task_output`'s `total_bytes`), so a poll publishes only what is new
    /// even after the 8 KiB window it returns has rolled.
    poll_tails: std::collections::HashMap<String, u64>,
    /// Outstanding stop_task / background_tasks requests, whose acknowledgements
    /// are bookkeeping no turn needs to see.
    control_pending: HashSet<String>,
    /// Claude Code shell tasks a tool call started and that still run:
    /// task_id to tool_use_id. Kept apart from `task_meta`, which
    /// `background_tasks_changed` replaces whole and which never lists a
    /// foreground command.
    shell_tasks: HashMap<String, String>,
    /// Called with (tool_use_id, chunk) when new task output arrives via polling.
    task_output_cb: Option<TaskCallback>,
    /// Called with (tool_use_id, task_id) when a `task_started` event arrives.
    on_task_started: Option<TaskCallback>,
    /// Pending stop_task / background_tasks requests from the UI.
    pub pending_controls: Arc<Controls>,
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
        if spec.own_settings_only {
            cmd.env(ADD_DIR_MEMORY_ENV, "1");
        }
        if spec.private {
            cmd.env(NO_AUTO_MEMORY_ENV, "1");
        }
        let mut child = cmd.spawn()?;
        let pid = child.id();
        let stdin = LineWriter::new(child.stdin.take());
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
                    // Logged for any model newer than this Claude Code, which runs it all the same: never why it ended.
                    if line.starts_with("[claude-code:unrecognized_model]") {
                        continue;
                    }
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
            answers: Arc::new(Mutex::new(HashMap::new())),
            lines,
            held: VecDeque::new(),
            background: 0,
            commands: BackgroundCommands::default(),
            task_order: Vec::new(),
            task_meta: HashMap::new(),
            last_progress_at: None,
            items_epoch: 0,
            watchers: Vec::new(),
            stopping: HashSet::new(),
            reported: (0, 0, 0),
            on_background: None,
            reports_commands: false,
            stderr,
            claude_session_id,
            spec,
            poll_next: None,
            poll_pending: std::collections::HashMap::new(),
            poll_tails: std::collections::HashMap::new(),
            control_pending: HashSet::new(),
            shell_tasks: HashMap::new(),
            task_output_cb: None,
            on_task_started: None,
            pending_controls: Arc::default(),
        })
    }

    /// Wait for the next stdout line without taking it; false once the
    /// process is gone. Cancel-safe, as the channel's receive is. Sends the
    /// control requests that come meanwhile, and keeps their answers to itself.
    pub async fn readable(&mut self) -> bool {
        if !self.held.is_empty() {
            return true;
        }
        let controls = self.pending_controls.clone();
        loop {
            self.send_controls();
            let line = tokio::select! {
                biased;
                line = self.lines.recv() => line,
                _ = controls.added.notified() => continue,
            };
            let Some(line) = line else { return false };
            self.note(&line);
            if self.handle_poll_response(&line) || self.stopped_as_asked(&line) {
                continue;
            }
            self.held.push_back(line);
            return true;
        }
    }

    /// Whether `line` says a task this session stopped is over. Claude Code
    /// starts no turn for one, unlike for a task that finished by itself, so
    /// between turns the line must not wake the chat.
    fn stopped_as_asked(&mut self, line: &str) -> bool {
        if self.stopping.is_empty() || !line.contains("task_notification") {
            return false;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else { return false };
        v["subtype"] == "task_notification"
            && v["task_id"].as_str().is_some_and(|id| self.stopping.remove(id))
            && matches!(v["status"].as_str(), Some("stopped" | "killed"))
    }

    /// Consume passive output without waking a turn, but forward any plan usage.
    pub fn skip_passive(&mut self, report_usage: impl FnOnce(Value)) -> bool {
        let Some(line) = self.held.front().filter(|l| is_passive(l)) else { return false };
        if let Ok(event) = serde_json::from_str::<Value>(line.trim())
            && event["type"] == "rate_limit_event"
        {
            report_usage(event);
        }
        self.held.pop_front();
        true
    }

    /// Whether Claude Code has background tasks (shell commands, sub-agents)
    /// still running: ending the process would end them too.
    pub fn has_background_tasks(&self) -> bool {
        self.background > 0
    }

    /// Hear the number of background tasks, and which of them are watchers,
    /// each time either changes, and none when the child ends with some still
    /// counted (they end with it).
    pub fn on_background_change(
        &mut self,
        f: impl Fn(usize, &[Watcher], &[serde_json::Value]) + Send + Sync + 'static,
    ) {
        self.on_background = Some(Box::new(f));
    }

    /// Keep [`Session::commands`] current from a line that may start one, say
    /// where it writes or end it. A sub-agent's are left out: nothing but the
    /// sub-agent reads them.
    fn note_commands(&mut self, line: &str) {
        let starts = line.contains("run_in_background");
        if !starts && !line.contains("written to: ") {
            return;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else { return };
        if v["parent_tool_use_id"].is_string() {
            return;
        }
        let mut commands = self.commands.lock().unwrap_or_else(|e| e.into_inner());
        for b in v.pointer("/message/content").and_then(Value::as_array).into_iter().flatten() {
            if b["type"] == "tool_use"
                && b.pointer("/input/run_in_background") == Some(&Value::Bool(true))
                && b.pointer("/input/command").is_some()
                && let Some(id) = b["id"].as_str()
                && !commands.iter().any(|c| c.id == id)
            {
                commands.push(BackgroundCommand {
                    id: id.to_string(),
                    name: b
                        .pointer("/input/description")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .trim()
                        .to_string(),
                    started_at: now_ms(),
                    timeout_ms: b.pointer("/input/timeout").and_then(Value::as_u64),
                    output: None,
                });
            } else if b["type"] == "tool_result"
                && let Some(id) = b["tool_use_id"].as_str()
                && let Some((output, moved)) = output_file(b)
            {
                match commands.iter_mut().find(|c| c.id == id) {
                    Some(c) => c.output = Some(output),
                    // A command the person moved to the background while it ran.
                    None if moved => commands.push(BackgroundCommand {
                        id: id.to_string(),
                        name: String::new(),
                        started_at: now_ms(),
                        timeout_ms: None,
                        output: Some(output),
                    }),
                    None => {}
                }
            }
        }
    }

    fn end_command(&self, id: &str) {
        self.commands.lock().unwrap_or_else(|e| e.into_inner()).retain(|c| c.id != id);
    }

    fn note(&mut self, line: &str) {
        self.note_commands(line);
        // A prompt Claude Code withdrew, between turns as well as in one.
        if line.contains("\"control_cancel_request\"")
            && let Ok(v) = serde_json::from_str::<Value>(line)
            && v.get("type").and_then(Value::as_str) == Some("control_cancel_request")
            && let Some(id) = v.get("request_id").and_then(Value::as_str)
        {
            self.drop_answer(id);
            return;
        }
        const NOTED: &[&str] = &[
            "background_tasks_changed",
            "task_notification",
            "task_started",
            "task_progress",
            "task_updated",
            "run_in_background",
            "\"Monitor\"",
        ];
        // A foreground command can end with only its tool_result: stop polling it.
        if !self.shell_tasks.is_empty()
            && line.contains("\"tool_result\"")
            && let Ok(v) = serde_json::from_str::<Value>(line)
        {
            let blocks = v.pointer("/message/content").and_then(Value::as_array);
            let done: Vec<String> = blocks
                .into_iter()
                .flatten()
                .filter(|b| b["type"] == "tool_result")
                .filter_map(|b| b["tool_use_id"].as_str().map(str::to_string))
                .collect();
            for uid in done {
                self.end_shell_task(&uid);
            }
        }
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
                // A shell or Monitor task a tool call started: poll its output.
                // A sub-agent's task (subagent_type) has none to read.
                if let Some(tool_use_id) = v.get("tool_use_id").and_then(Value::as_str)
                    && v.get("subagent_type").is_none()
                    && !task_id.is_empty()
                {
                    self.shell_tasks.insert(task_id.clone(), tool_use_id.to_string());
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
                // The task ended: stop polling it.
                let task_id = v["task_id"].as_str().unwrap_or("").to_string();
                if let Some(uid) = self.shell_tasks.get(&task_id).cloned() {
                    self.end_command(&uid);
                    self.watchers.retain(|w| w.id != uid);
                    self.end_shell_task(&uid);
                }
                // If the event carries tool_use_id directly, also clean up watchers.
                if let Some(uid) = v.get("tool_use_id").and_then(Value::as_str) {
                    self.end_command(uid);
                    self.watchers.retain(|w| w.id != uid);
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
                    if let Some(id) = call.get("id").and_then(Value::as_str)
                        && !self.watchers.iter().any(|w| w.id == id)
                    {
                        let name = call.pointer("/input/description").and_then(Value::as_str).unwrap_or_default();
                        self.watchers.push(Watcher {
                            id: id.to_string(),
                            name: name.trim().to_string(),
                            started_at: now_ms(),
                        });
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
            self.commands.lock().unwrap_or_else(|e| e.into_inner()).clear();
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
            f(now.0, &self.watchers[..now.1], &items);
        }
    }

    /// The spawned process's id (on Windows the `cmd` shim), while it runs.
    pub fn pid(&self) -> Option<u32> {
        self.pid
    }

    /// Whether the child is still running.
    pub fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    /// End the child and everything it started (on Windows the spawned
    /// process is the `cmd` shim; Claude Code is its child).
    pub fn kill_tree(&mut self) {
        self.stdin.close();
        self.drop_answers();
        if let Some(pid) = self.pid.take() {
            kill_tree(pid);
        }
        let _ = self.child.start_kill();
    }

    /// The `task_id` Claude Code assigned to the shell task started by the
    /// tool call with `tool_use_id`, if that task is still running.
    pub fn task_id_for_call(&self, tool_use_id: &str) -> Option<&str> {
        self.shell_tasks.iter().find(|(_, uid)| uid.as_str() == tool_use_id).map(|(task_id, _)| task_id.as_str())
    }

    /// Forget a shell task's polling state (it ended, or its call has its
    /// result), and stop the poll timer once none is left.
    fn end_shell_task(&mut self, tool_use_id: &str) {
        self.shell_tasks.retain(|_, uid| uid != tool_use_id);
        self.poll_tails.remove(tool_use_id);
        self.poll_pending.retain(|_, p| p.tool_use_id != tool_use_id);
        if self.shell_tasks.is_empty() {
            self.poll_next = None;
        }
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
        if self.control_pending.remove(req_id) {
            return true;
        }
        let Some(poll) = self.poll_pending.remove(req_id) else { return false };
        // Claude Code puts the payload under `response.response`:
        // `{ output, total_bytes, truncated }` (an error reply has none).
        let payload = resp.get("response").unwrap_or(&Value::Null);
        let output = payload.get("output").and_then(Value::as_str).unwrap_or_default();
        let total = payload.get("total_bytes").and_then(Value::as_u64).unwrap_or(output.len() as u64);
        let seen = self.poll_tails.get(&poll.tool_use_id).copied().unwrap_or(0);
        if let Some(chunk) = new_output(output, total, seen)
            && let Some(cb) = &self.task_output_cb
        {
            cb(&poll.tool_use_id, chunk);
        }
        self.poll_tails.insert(poll.tool_use_id, total.max(seen));
        true
    }

    /// Answer the control request `request_id` once `answer` settles, from a
    /// task of its own, so a prompt waiting on a person never holds up the
    /// stream (or outlives the turn that saw it: a background sub-agent may
    /// ask near a turn's end).
    pub fn answer_later(&mut self, request_id: String, answer: Answer) {
        let (writer, answers, id) = (self.stdin.clone(), self.answers.clone(), request_id.clone());
        // Held while the task starts, so it cannot remove its entry before it is in.
        let mut pending = self.answers.lock().unwrap_or_else(|e| e.into_inner());
        let task = tokio::spawn(async move {
            let response = answer.await;
            answers.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
            let _ = writer.write(&control_success_line(&id, response)).await;
        });
        pending.insert(request_id, task.abort_handle());
    }

    /// Send a control request (`set_model`, `set_permission_mode`) between
    /// turns and wait up to `within` for Claude Code's answer: `Ok` with its
    /// payload, `Err` with why not. Every other line that comes meanwhile is
    /// kept, in order, for the next turn to read.
    pub async fn control(&mut self, request: Value, within: std::time::Duration) -> Result<Value, String> {
        let id = format!("nekko-{}", REQUEST_SEQ.fetch_add(1, Ordering::Relaxed) + 1);
        let line = json!({ "type": "control_request", "request_id": id, "request": request });
        self.stdin.write(&line).await.map_err(|e| format!("Claude Code is not taking input ({e})."))?;
        let deadline = tokio::time::Instant::now() + within;
        loop {
            let line = match tokio::time::timeout_at(deadline, self.lines.recv()).await {
                Ok(Some(line)) => line,
                Ok(None) => return Err("Claude Code exited.".into()),
                Err(_) => return Err("Claude Code did not answer in time.".into()),
            };
            self.note(&line);
            if self.handle_poll_response(&line) {
                continue;
            }
            if let Ok(v) = serde_json::from_str::<Value>(&line)
                && v.get("type").and_then(Value::as_str) == Some("control_response")
                && v.pointer("/response/request_id").and_then(Value::as_str) == Some(id.as_str())
            {
                let r = &v["response"];
                return match r.get("subtype").and_then(Value::as_str) {
                    Some("success") => Ok(r.get("response").cloned().unwrap_or(Value::Null)),
                    _ => Err(r.get("error").and_then(Value::as_str).unwrap_or("Claude Code refused it.").to_string()),
                };
            }
            self.held.push_back(line);
        }
    }

    /// How many permission prompts are still being answered.
    pub fn answers_pending(&self) -> usize {
        self.answers.lock().unwrap_or_else(|e| e.into_inner()).len()
    }

    /// Stop answering one prompt: Claude Code withdrew it.
    fn drop_answer(&self, request_id: &str) {
        if let Some(task) = self.answers.lock().unwrap_or_else(|e| e.into_inner()).remove(request_id) {
            task.abort();
        }
    }

    fn drop_answers(&self) {
        for (_, task) in self.answers.lock().unwrap_or_else(|e| e.into_inner()).drain() {
            task.abort();
        }
    }

    /// Send the stop_task / background_tasks requests the UI made. Lines are
    /// queued, not awaited, as in [`Session::try_send_task_polls`].
    fn send_controls(&mut self) {
        for ctrl in self.pending_controls.take() {
            let req_id = format!("ctrl-{}", REQUEST_SEQ.fetch_add(1, Ordering::Relaxed) + 1);
            let line = match &ctrl {
                PendingControl::StopTask { tool_use_id } => {
                    let task_id = self.task_id_for_call(tool_use_id).map(str::to_string);
                    task_id.map(|task_id| {
                        let line = Self::stop_task_line(&task_id, &req_id);
                        self.stopping.insert(task_id);
                        line
                    })
                }
                PendingControl::BackgroundTask { tool_use_id } => {
                    Some(Self::background_tasks_line(&req_id, Some(tool_use_id)))
                }
            };
            if let Some(line) = line
                && self.stdin.queue(&line).is_ok()
            {
                self.control_pending.insert(req_id);
            }
        }
    }

    /// Send `get_task_output` for each running task with no outstanding poll.
    /// Lines are queued, not awaited: this runs inside `recv`, whose future
    /// the turn drops on every tick, and a poll sent but not recorded would
    /// have its answer (the last output) ignored.
    fn try_send_task_polls(&mut self) {
        let outstanding: std::collections::HashSet<&str> =
            self.poll_pending.values().map(|p| p.tool_use_id.as_str()).collect();
        // Every running shell task with no poll outstanding.
        let tasks_to_poll: Vec<(String, String)> = self
            .shell_tasks
            .iter()
            .filter(|(_, uid)| !outstanding.contains(uid.as_str()))
            .map(|(task_id, uid)| (uid.clone(), task_id.clone()))
            .collect();
        for (tool_use_id, task_id) in tasks_to_poll {
            let req_id = format!("poll-{}", REQUEST_SEQ.fetch_add(1, Ordering::Relaxed) + 1);
            let line = Self::get_task_output_line(&task_id, &req_id);
            if self.stdin.queue(&line).is_err() {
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
        self.commands.lock().unwrap_or_else(|e| e.into_inner()).clear();
        self.set_background(0);
    }
}

impl crate::turn::Transport for Session {
    async fn send(&mut self, line: Value) -> io::Result<()> {
        self.stdin.write(&line).await
    }

    fn answer_later(&mut self, request_id: String, answer: Answer) {
        Session::answer_later(self, request_id, answer);
    }

    fn cancel_answer(&mut self, request_id: &str) {
        self.drop_answer(request_id);
    }

    async fn recv(&mut self) -> Option<String> {
        if let Some(line) = self.held.pop_front() {
            return Some(line);
        }
        let controls = self.pending_controls.clone();
        loop {
            self.send_controls();
            // Fire pending polls when the interval expires.
            let now = tokio::time::Instant::now();
            if self.poll_next.is_some_and(|t| now >= t) {
                self.try_send_task_polls();
            }
            let next = self.poll_next;
            let line = tokio::select! {
                biased;
                line = self.lines.recv() => line,
                _ = controls.added.notified() => continue,
                _ = tokio::time::sleep_until(next.unwrap_or(now)), if next.is_some() => continue,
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
        // A withdrawn prompt: the session drops its answer as it reads the line.
        Some("command_lifecycle" | "rate_limit_event" | "control_cancel_request") => true,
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

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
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

    #[test]
    fn task_output_polls_publish_only_new_bytes_even_after_the_window_rolls() {
        // First read, then growth inside the window.
        assert_eq!(new_output("abc", 3, 0), Some("abc"));
        assert_eq!(new_output("abcdef", 6, 3), Some("def"));
        assert_eq!(new_output("abcdef", 6, 6), None);
        // A rolled 8 KiB window: only the last `total - seen` bytes are new,
        // not the whole window again.
        let window = "x".repeat(8192 - 4) + "tail";
        assert_eq!(new_output(&window, 20_000, 19_996), Some("tail"));
        // More new output than the window holds: the window is all there is.
        assert_eq!(new_output("window", 50_000, 10), Some("window"));
        // A cut through a character moves to the next one.
        assert_eq!(new_output("aé!", 4, 2), Some("!"));
        assert_eq!(new_output("", 10, 0), None);
    }

    fn spec(session: SessionStart) -> LaunchSpec {
        LaunchSpec {
            bin: ClaudeBin { path: "claude".into(), version: "2.1.284".into() },
            cwd: ".".into(),
            session,
            model: Some("opus".into()),
            effort: None,
            permission_mode: PermissionMode::AcceptEdits,
            mcp_config: Some("C:/data/harness/s1.mcp.json".into()),
            permission_prompt_tool: Some(STDIO_PROMPTS.into()),
            add_dirs: vec!["D:/other".into()],
            config_dir: None,
            env: Vec::new(),
            private: false,
            own_settings_only: false,
            append_system_prompt: None,
        }
    }

    #[test]
    fn leaves_the_folders_settings_out_but_keeps_its_instructions() {
        let mut s = spec(SessionStart::New("u".into()));
        assert!(!launch_args(&s).contains(&"--setting-sources".to_string()));
        s.own_settings_only = true;
        let a = launch_args(&s);
        assert!(a.windows(2).any(|w| w == ["--setting-sources", "user"]));
        assert!(a.windows(2).any(|w| w == ["--add-dir", "."]));
        assert!(a.windows(2).any(|w| w == ["--add-dir", "D:/other"]));
    }

    #[test]
    fn appends_to_claude_codes_prompt_only_when_asked_and_never_replaces_it() {
        let mut s = spec(SessionStart::New("u".into()));
        assert!(!launch_args(&s).contains(&"--append-system-prompt".to_string()));
        s.append_system_prompt = Some("Line one.\n\nSay \"hi\" at 100%.".into());
        let a = launch_args(&s);
        let at = a.iter().position(|x| x == "--append-system-prompt").expect("flag");
        assert_eq!(a[at + 1], "Line one. Say 'hi' at 100 .");
        assert!(!a.iter().any(|x| x == "--system-prompt"));
        s.append_system_prompt = Some("  \n ".into());
        assert!(!launch_args(&s).contains(&"--append-system-prompt".to_string()));
    }

    #[test]
    fn a_private_launch_saves_nothing() {
        let saved = |s: &LaunchSpec| !launch_args(s).contains(&"--no-session-persistence".to_string());
        for start in [SessionStart::New("u".into()), SessionStart::Resume("u".into())] {
            let mut s = spec(start);
            assert!(saved(&s));
            s.private = true;
            assert!(!saved(&s));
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
                "stdio",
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
    /// (`--append-system-prompt` adds to Claude Code's prompt, and only when
    /// the launch asks for it: see the test above.)
    #[test]
    fn never_passes_a_forbidden_flag() {
        for mode in [PermissionMode::Default, PermissionMode::AcceptEdits, PermissionMode::Plan] {
            let mut s = spec(SessionStart::New("u".into()));
            s.permission_mode = mode;
            s.append_system_prompt = Some("note".into());
            let args = launch_args(&s);
            assert!(!args.iter().any(|x| x == "--system-prompt" || x == "--system-prompt-file"));
            let a = args.join(" ");
            for bad in ["--bare", "--dangerously-skip-permissions", "bypassPermissions"] {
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
    fn a_background_commands_file_is_read_from_its_result() {
        let said = "Command running in background with ID: b1. Output is being written to: /tmp/a b/tasks/b1.output. You will be notified.";
        let want = Some(("/tmp/a b/tasks/b1.output".to_string(), true));
        assert_eq!(output_file(&json!({ "content": said })), want);
        assert_eq!(output_file(&json!({ "content": [{ "type": "text", "text": said }] })), want);
        // Another tool's output that holds the sentence starts nothing.
        assert_eq!(output_file(&json!({ "content": format!("log: {said}") })).map(|(_, own)| own), Some(false));
        assert_eq!(output_file(&json!({ "content": "Monitor started" })), None);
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
