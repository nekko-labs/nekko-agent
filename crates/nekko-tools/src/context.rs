//! What a tool call runs with: the call itself, the chat's policy, and the
//! hooks back into the rest of the engine (approval prompts, the agent's
//! command-log terminal, pending changes, cancellation).

use crate::bash::{BashLimits, CommandRunner, ShellRunner};
use crate::changes::ChangeTracker;
use crate::guardrails::{GuardrailRule, Severity};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// `ToolCall` from `@nekko-agent/shared`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    /// The model's arguments; read field by field with JavaScript's coercions.
    #[serde(default)]
    pub input: Value,
}

/// `ToolResult` from `@nekko-agent/shared`: `isError` is left out on success.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolResult {
    pub tool_call_id: String,
    pub output: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_error: bool,
    /// The call reached another profile's folder (the deny set's
    /// [`crate::Blocked::Denied`] with an owner). For the app's refusal row
    /// only: providers read `output`, which names neither the folder's owner
    /// nor that another profile exists.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub other_profile: Option<OtherProfile>,
}

/// Whose folder a refused call reached, and which folder (`otherProfile` on a tool result).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OtherProfile {
    pub profile_id: String,
    /// The denied folder the path is inside, as the deny set was given it.
    pub root: String,
}

impl ToolResult {
    pub fn ok(call: &ToolCall, output: impl Into<String>) -> Self {
        Self { tool_call_id: call.id.clone(), output: output.into(), is_error: false, other_profile: None }
    }

    pub fn err(call: &ToolCall, output: impl Into<String>) -> Self {
        Self { tool_call_id: call.id.clone(), output: output.into(), is_error: true, other_profile: None }
    }
}

/// `ChatMode`: how much a chat asks before its tools act. A chat with no
/// mode behaves as `guardrails`, which is also the TS default.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChatMode {
    Ask,
    #[default]
    Guardrails,
    Yolo,
}

/// `settings.sandboxMode`.
///
/// `Docker` is accepted but, as in the TS host today, runs nothing in a
/// container: it behaves as `Off`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SandboxMode {
    #[default]
    WorkspaceJail,
    AskEverything,
    Docker,
    Off,
}

/// A workspace folder from settings (`WorkspaceFolder`, the fields tools use).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Workspace {
    pub id: String,
    pub path: String,
}

/// Asks the user whether a call may proceed; resolves `true` to go ahead.
/// The daemon wires this to the renderer's approval prompt.
pub trait Approver: Send + Sync {
    fn approve<'a>(&'a self, call: &'a ToolCall, reason: &'a str, severity: Severity) -> BoxFuture<'a, bool>;

    /// Asks in every mode, YOLO included: a step that would spend the
    /// person's money or type a password for them. Defaults to
    /// [`Approver::approve`]; the daemon never skips it and denies it in an
    /// unattended run.
    fn approve_always<'a>(&'a self, call: &'a ToolCall, reason: &'a str) -> BoxFuture<'a, bool> {
        self.approve(call, reason, Severity::High)
    }

    /// Asks before a file a web task downloaded is kept. `rule` is true when
    /// the file is one the person's standing download choices may cover (a
    /// safe file from a site of the task); an approver that knows those
    /// choices may then answer without asking. Defaults to asking in every mode.
    fn approve_download<'a>(
        &'a self,
        call: &'a ToolCall,
        reason: &'a str,
        detail: &'a serde_json::Value,
        _host: &'a str,
        _rule: bool,
    ) -> BoxFuture<'a, bool> {
        self.approve_detailed(call, reason, detail, true)
    }

    /// A web task's prompt, with what it is about as data (`detail`) so the
    /// app can draw it as a card instead of a sentence. `every_mode` asks as
    /// [`Approver::approve_always`] does; otherwise the chat's mode decides.
    /// Defaults to the plain prompts, which drop the detail.
    fn approve_detailed<'a>(
        &'a self,
        call: &'a ToolCall,
        reason: &'a str,
        _detail: &'a serde_json::Value,
        every_mode: bool,
    ) -> BoxFuture<'a, bool> {
        if every_mode { self.approve_always(call, reason) } else { self.approve(call, reason, Severity::High) }
    }

    /// Why the person said no to this call's last prompt, when they gave one
    /// of the fixed reasons (`not_asked`, `wrong_item`, `do_it_myself`,
    /// `not_now`, `no_trust`). Read once.
    fn decline_reason(&self, _call: &ToolCall) -> Option<String> {
        None
    }

    /// Asks before a call reaches a path outside the chat's folders. Defaults
    /// to [`Approver::approve`], so whatever policy the approver applies to
    /// its prompts (the daemon's YOLO skip, audited) applies here too.
    fn approve_folder<'a>(&'a self, call: &'a ToolCall, reason: &'a str, severity: Severity) -> BoxFuture<'a, bool> {
        self.approve(call, reason, severity)
    }
}

struct FnApprover<F>(F);

impl<F, Fut> Approver for FnApprover<F>
where
    F: Fn(ToolCall, String, Severity) -> Fut + Send + Sync,
    Fut: Future<Output = bool> + Send + 'static,
{
    fn approve<'a>(&'a self, call: &'a ToolCall, reason: &'a str, severity: Severity) -> BoxFuture<'a, bool> {
        Box::pin((self.0)(call.clone(), reason.to_string(), severity))
    }
}

/// An [`Approver`] from an async closure over owned arguments.
pub fn approver_fn<F, Fut>(f: F) -> Arc<dyn Approver>
where
    F: Fn(ToolCall, String, Severity) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = bool> + Send + 'static,
{
    Arc::new(FnApprover(f))
}

/// Where the shell tool mirrors what it runs: the chat's "Agent commands"
/// terminal ([`agent_terminal_id`]). `data` is already sanitized and uses
/// `\r\n` line ends, ready for a terminal.
pub trait CommandLog: Send + Sync {
    fn append(&self, session_id: &str, workspace_id: Option<&str>, data: &str);
    /// Like `append`, but attributed to a specific tool call so the UI can
    /// stream output into that call's terminal card. The default is a no-op;
    /// impls that want per-call streaming override this.
    fn append_for_call(&self, _session_id: &str, _tool_call_id: &str, _data: &str) {}
}

/// The id of a chat's agent command-log terminal, `agent_<sessionId>`.
pub fn agent_terminal_id(session_id: &str) -> String {
    format!("agent_{session_id}")
}

/// A cancellation signal, cloned into whatever needs to watch it.
#[derive(Clone)]
pub struct Cancel(Arc<tokio::sync::watch::Sender<bool>>);

impl Default for Cancel {
    fn default() -> Self {
        Self(Arc::new(tokio::sync::watch::channel(false).0))
    }
}

impl Cancel {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.0.send_replace(true);
    }

    pub fn is_cancelled(&self) -> bool {
        *self.0.borrow()
    }

    /// Resolves once [`Cancel::cancel`] has been called (at once if it has).
    pub async fn cancelled(&self) {
        let mut rx = self.0.subscribe();
        // The sender lives in `self`, so this only ends by being cancelled.
        let _ = rx.wait_for(|c| *c).await;
    }
}

/// Resolved by the daemon for the final cwd, after normal command approvals.
/// A scoped launch replaces the normal env overlays, including chat secrets.
pub struct ManagedLaunch {
    pub env: Vec<crate::gitguard::EnvChange>,
    pub confinement: crate::sandbox::os::Confinement,
}

pub type LaunchPolicy =
    Arc<dyn Fn(String, bool) -> BoxFuture<'static, Result<Option<ManagedLaunch>, String>> + Send + Sync>;

/// Everything `execute` needs, the Rust side of `ToolHostOptions`.
#[derive(Clone)]
pub struct ToolContext {
    pub sandbox_mode: SandboxMode,
    /// `settings.guardrails`; `None` means the defaults, as when the setting
    /// is missing in TS.
    pub guardrails: Option<Vec<GuardrailRule>>,
    /// `settings.workspaces`, in settings order: the first is the default
    /// root for `glob`, `grep` and `bash`.
    pub workspaces: Vec<Workspace>,
    /// Relative paths resolve against this (the chat's workspace), then the
    /// first workspace, then the process directory.
    pub default_cwd: Option<String>,
    /// Sites the person told Nekko never to use in a web task (hosts; a site covers its subdomains).
    pub web_task_blocked: Vec<String>,
    /// Folders the file tools may read but never write (a workflow skill's
    /// own files), whatever the sandbox mode.
    pub read_only_roots: Vec<String>,
    /// Host-owned app folder. Its `scratch` and `attachments` folders are open to
    /// local chats, without becoming the working directory; the rest of it is
    /// outside the chat's folders. Container chats never receive this host permission.
    pub app_data_root: Option<String>,
    pub mode: ChatMode,
    /// The chat this call runs for: enables change tracking and the command log.
    pub session_id: Option<String>,
    pub approver: Arc<dyn Approver>,
    pub changes: Option<Arc<ChangeTracker>>,
    pub command_log: Option<Arc<dyn CommandLog>>,
    /// Runs `bash` commands; [`ShellRunner`] unless a caller substitutes one.
    pub runner: Arc<dyn CommandRunner>,
    pub limits: BashLimits,
    pub cancel: Cancel,
    /// Background processes (`start_process`, `read_process`, `kill_process`);
    /// those tools are unknown without it.
    pub processes: Option<Arc<crate::process::Processes>>,
    /// The chat's secrets (#2594): `bash` and `start_process` get them as
    /// environment variables, and their output has the values redacted.
    pub secrets: Option<Arc<crate::secrets::Secrets>>,
    /// The tool call that is about to run, so `bash` can emit per-call output
    /// events alongside the shared command log. Set per-call in the daemon
    /// (turns.rs) before passing the context to `execute`.
    pub tool_call_id: Option<String>,
    /// What the chat may reach beyond its folders: the outside paths the user
    /// approved and whether the boundary is off (see `sandbox::ChatAccess`).
    /// The daemon shares one per chat across its turns.
    pub chat_access: crate::sandbox::SharedChatAccess,
    /// Paths no tool may reach, in every sandbox mode and whatever the user
    /// approved: other profiles' content (`spec/platform/profiles.md`). Checked
    /// before the jail and never offered for approval. Empty by default.
    pub deny: Arc<crate::deny::DenySet>,
    /// The chat's profile's harness folder (`profiles/<id>/harness`) when
    /// that profile is not the first: `bash` and `start_process` then get
    /// `CLAUDE_CONFIG_DIR` and `CODEX_HOME` inside it
    /// ([`crate::procenv::harness_env`]). `None` keeps `~/.claude` and
    /// `~/.codex`.
    pub harness_dir: Option<String>,
    /// Commands start with only a plain environment (PATH, HOME, locale and
    /// the like), never the engine's own variables, which can hold API keys.
    /// Set for runs a plugin asks for (decision 0033).
    pub plain_env: bool,
    pub launch_policy: Option<LaunchPolicy>,
    /// Set for a small local model: a write that would leave a file that
    /// parsed no longer parsing is refused, and a CRLF file keeps its line
    /// endings.
    pub syntax: Option<SyntaxCheck>,
}

/// Why `after` breaks the file at `path`, given what it holds now (`None` for a new file).
pub type SyntaxCheck = fn(path: &str, before: Option<&str>, after: &str) -> Option<String>;

/// The variables a plain environment keeps.
pub const PLAIN_ENV: &[&str] = &[
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TERM",
    "TMPDIR",
    "TEMP",
    "TMP",
    "SYSTEMROOT",
    "COMSPEC",
    "PATHEXT",
    "WINDIR",
    "USERPROFILE",
];

/// Starts `cmd` with only the [`PLAIN_ENV`] variables of this process: what a
/// plugin's connector or hook gets (#4337), never the engine's own keys.
pub fn plain_env_command(cmd: &mut tokio::process::Command) {
    cmd.env_clear();
    for (k, v) in std::env::vars_os() {
        if k.to_str().is_some_and(|k| PLAIN_ENV.iter().any(|p| p.eq_ignore_ascii_case(k))) {
            cmd.env(k, v);
        }
    }
}

/// Removes every variable of this process but the [`PLAIN_ENV`] ones.
pub fn plain_env_changes() -> Vec<crate::gitguard::EnvChange> {
    std::env::vars_os()
        .filter_map(|(k, _)| k.into_string().ok())
        .filter(|k| !PLAIN_ENV.iter().any(|p| p.eq_ignore_ascii_case(k)))
        .map(|k| (k, None))
        .collect()
}

impl ToolContext {
    /// A context with the TS defaults: guardrails mode, workspace jail, the
    /// default rules, no workspaces, the real shell.
    pub fn new(approver: Arc<dyn Approver>) -> Self {
        Self {
            sandbox_mode: SandboxMode::default(),
            guardrails: None,
            workspaces: Vec::new(),
            default_cwd: None,
            web_task_blocked: Vec::new(),
            read_only_roots: Vec::new(),
            app_data_root: None,
            mode: ChatMode::default(),
            session_id: None,
            approver,
            changes: None,
            command_log: None,
            runner: Arc::new(ShellRunner),
            limits: BashLimits::default(),
            cancel: Cancel::new(),
            processes: None,
            secrets: None,
            tool_call_id: None,
            chat_access: Arc::default(),
            deny: Arc::default(),
            harness_dir: None,
            plain_env: false,
            launch_policy: None,
            syntax: None,
        }
    }

    pub async fn managed_launch(&self, call: &ToolCall, cwd: &str) -> Result<Option<ManagedLaunch>, String> {
        match &self.launch_policy {
            Some(policy) => policy(cwd.into(), call.input["requires_dependencies"] == Value::Bool(true)).await,
            None => Ok(None),
        }
    }

    /// The environment changes a command this chat starts gets on top of the
    /// scrubbed inherited environment: the chat's own temp folder under the
    /// app folder's `scratch` (#5400), the profile's harness folders, then
    /// the chat's secrets (which win over anything before them).
    pub fn process_env(&self) -> Vec<crate::gitguard::EnvChange> {
        let mut env = crate::procenv::chat_tmp_env(self.app_data_root.as_deref(), self.session_id.as_deref());
        env.extend(crate::procenv::harness_env(self.harness_dir.as_deref()));
        env.extend(self.secrets.as_ref().map(|s| s.env()).unwrap_or_default());
        env
    }

    /// The outside paths the user approved for this chat.
    pub fn granted_paths(&self) -> Vec<String> {
        self.chat_access.lock().map(|a| a.granted.clone()).unwrap_or_default()
    }

    /// Whether the folder boundary is off. No restrictions (`yolo`) turns the
    /// folder prompts off, but native tools stay jailed to the chat's folders
    /// while the sandbox mode is `WorkspaceJail` (HEAD's behaviour, refused
    /// without a prompt). "Allow all this session" switches the boundary off
    /// for this chat in the other modes.
    pub fn boundary_open(&self) -> bool {
        if self.mode == ChatMode::Yolo {
            return self.sandbox_mode != SandboxMode::WorkspaceJail;
        }
        self.chat_access.lock().is_ok_and(|a| a.open)
    }
}
