//! Agent-app chats (`ProviderKind::AcpAgent`): the user's own copy of an agent
//! app (OpenCode, Hermes, Qwen Code, ...) runs the turn over ACP and nekkod is
//! the cockpit around it (nekko-acp), as it is for Claude Code.
//!
//! - One app process per chat, kept between turns and reaped after
//!   [`IDLE_REAP`] without one. The chat stores the app's session id
//!   (`acpSessionId`, with the app and folder it belongs to), so the next turn
//!   after a reap, a crash or a restart asks the app to bring the session back
//!   (`session/resume` or `session/load`) when it can.
//! - A change of app or folder starts a new process and session.
//! - What the app asks of Nekko is answered here ([`ChatHost`]): permission
//!   requests go to the chat's approvals as a Claude Code prompt does (decided
//!   by the chat's mode, a person asked when it needs one), `fs/*` is limited to
//!   the chat's folders, and `terminal/*` runs in Nekko terminals the user can see.
//! - Unattended turns (automations, watches, auto-continue) are gated in
//!   admission by the app's policy row ([`gate_turn`]).
//!
//! The turn itself (events, transcript, Stop and Steer) runs over
//! [`nekko_acp::run_turn`].

use super::*;
use nekko_acp as acp;
use std::sync::atomic::AtomicUsize;
use std::time::Instant;

/// A chat's app process is ended after this long without a turn (short, as
/// for Claude Code: a live process only saves the next turn's launch).
pub const IDLE_REAP: Duration = Duration::from_secs(5 * 60);
const REAP_EVERY: Duration = Duration::from_secs(60);
/// How long Stop waits for the app to answer `session/cancel` before its process tree is ended.
const CANCEL_GRACE: Duration = Duration::from_secs(5);

/// What a chat's app was started for: a change relaunches it.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Launched {
    app: String,
    cwd: PathBuf,
}

/// A chat's app, between and during turns.
#[derive(Default)]
pub struct Slot {
    agent: Option<acp::Agent>,
    launched: Option<Launched>,
    last_used: Option<Instant>,
    /// The mode the app started in, to go back to when plan mode ends.
    base_mode: Option<String>,
    in_plan: bool,
}

/// Every agent-app chat's process.
#[derive(Default)]
pub struct AgentApps {
    slots: Mutex<HashMap<String, Arc<tokio::sync::Mutex<Slot>>>>,
    /// The Nekko terminals an app's `terminal/*` requests run in. Set at startup.
    terminals: OnceLock<Arc<nekko_term::Registry>>,
}

impl AgentApps {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    pub fn set_terminals(&self, registry: Arc<nekko_term::Registry>) {
        let _ = self.terminals.set(registry);
    }

    /// The chat's slot for a turn, once the turn before it is over.
    pub(super) async fn take(&self, session_id: &str) -> tokio::sync::OwnedMutexGuard<Slot> {
        let slot = lock(&self.slots).entry(session_id.to_string()).or_default().clone();
        slot.lock_owned().await
    }

    /// End a chat's app (the chat was deleted or archived, or the daemon is stopping).
    pub async fn close(&self, session_id: &str) {
        let slot = lock(&self.slots).remove(session_id);
        if let Some(slot) = slot {
            slot.lock().await.agent = None;
        }
    }

    /// End every app idle longer than `max_idle`. A slot in a turn is locked and skipped.
    pub fn reap(&self, max_idle: Duration) -> usize {
        let now = Instant::now();
        let slots: Vec<(String, Arc<tokio::sync::Mutex<Slot>>)> =
            lock(&self.slots).iter().map(|(k, v)| (k.clone(), v.clone())).collect();
        let mut reaped = 0;
        for (id, slot) in slots {
            let Ok(mut s) = slot.try_lock() else { continue };
            let idle = s.last_used.is_none_or(|t| now.duration_since(t) >= max_idle);
            if s.agent.is_some() && idle {
                s.agent = None;
                reaped += 1;
            }
            if s.agent.is_none() {
                drop(s);
                lock(&self.slots).remove(&id);
            }
        }
        reaped
    }

    /// Reap idle apps every minute, for the daemon's life.
    pub fn start_reaper(self: &Arc<Self>) {
        let me = Arc::downgrade(self);
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(REAP_EVERY);
            tick.tick().await;
            loop {
                tick.tick().await;
                let Some(h) = me.upgrade() else { break };
                h.reap(IDLE_REAP);
            }
        });
    }
}

/// The catalog app a provider names (`acpAgent.appId`).
pub fn provider_app(provider: &Value) -> Option<&'static acp::AppDef> {
    acp::app(provider.pointer("/acpAgent/appId").and_then(Value::as_str)?)
}

/// The app runs on a model on this computer or network (`acpAgent.localModel`,
/// set on the Agent apps page): it does not depend on the internet.
pub fn local_model(provider: &Value) -> bool {
    provider.pointer("/acpAgent/localModel") == Some(&Value::Bool(true))
}

/// Admission's check for an unattended turn (automation, watch, auto-continue)
/// on an agent app: an app billed on a consumer plan refuses it unless the
/// provider opted in (`acpAgent.allowUnattended`, for one signed in with an
/// API key). Every turn is a person's otherwise.
pub fn gate_turn(provider: &Value, opts: &Value) -> Result<(), String> {
    if str_at(provider, "kind") != Some("acp-agent") || !crate::claude_policy::is_unattended(opts) {
        return Ok(());
    }
    let Some(app) = provider_app(provider) else {
        return Err("This provider does not name an agent app Nekko Agent knows.".into());
    };
    let opted_in = provider.pointer("/acpAgent/allowUnattended") == Some(&Value::Bool(true));
    if app.unattended == acp::Unattended::Refused && !opted_in {
        return Err(format!(
            "{} runs on a consumer plan, whose terms are written for a person using the app, so Nekko Agent does not start it on its own (scheduled tasks, watches, continuing at a limit). Send the message yourself, or turn on unattended runs for this app in its provider settings if it is signed in with an API key.",
            app.name
        ));
    }
    Ok(())
}

/// The apps `acp:apps` lists: each catalog app and whether it is installed.
pub fn list_apps() -> Value {
    let npx = acp::which("npx").is_some();
    Value::Array(
        acp::APPS
            .iter()
            .map(|a| {
                let bin = acp::which(a.bin);
                // An adapter app needs its own CLI, and `npx` to fetch the adapter.
                let installed = bin.is_some() && (!acp::uses_adapter(a) || npx);
                json!({
                    "id": a.id,
                    "name": a.name,
                    "installed": installed,
                    "path": bin.map(|p| p.to_string_lossy().into_owned()),
                    "preview": a.preview,
                    "unattended": a.unattended == acp::Unattended::Allowed,
                })
            })
            .collect(),
    )
}

/// `acp:signIn`: whether an installed app is signed in, by asking it (see
/// `nekko_acp::sign_in_state`). Answers `{ installed, signedIn, message? }`;
/// `signedIn` is null when the app could not be asked.
pub async fn sign_in_status(app_id: &str) -> Value {
    let Some(app) = acp::app(app_id) else {
        return json!({ "installed": false, "signedIn": null, "message": "Nekko does not know that app." });
    };
    if acp::which(app.bin).is_none() {
        return json!({ "installed": false, "signedIn": false });
    }
    // A folder of Nekko's own, so the probe's empty session never lands in a project's history.
    let cwd = std::env::temp_dir().join("nekko-sign-in-check");
    if let Err(e) = std::fs::create_dir_all(&cwd) {
        return json!({ "installed": true, "signedIn": null, "message": e.to_string() });
    }
    let launch = acp::Launch { command: app.command.iter().map(|s| s.to_string()).collect(), cwd, env: Vec::new() };
    match tokio::time::timeout(std::time::Duration::from_secs(60), acp::sign_in_state(app.name, launch)).await {
        Ok(acp::SignIn::SignedIn) => json!({ "installed": true, "signedIn": true }),
        Ok(acp::SignIn::SignedOut) => json!({ "installed": true, "signedIn": false }),
        Ok(acp::SignIn::Failed(e)) => json!({ "installed": true, "signedIn": null, "message": e }),
        Err(_) => {
            json!({ "installed": true, "signedIn": null, "message": format!("{} did not answer in time.", app.name) })
        }
    }
}

// ---- What the app asks of Nekko ----

struct HostInner {
    turns: Arc<Turns>,
    shared: Arc<Shared>,
    app: &'static acp::AppDef,
    cwd: PathBuf,
    roots: Vec<PathBuf>,
    terminals: Option<Arc<nekko_term::Registry>>,
    /// The terminals the app made, with the output limit it asked for.
    owned: Mutex<HashMap<String, Option<usize>>>,
    /// Commands the user allowed through a permission request that the app has
    /// not run yet: `terminal/create` spends one instead of asking again.
    execute_grants: AtomicUsize,
}

#[derive(Clone)]
struct ChatHost(Arc<HostInner>);

fn rpc_denied(message: &str) -> acp::RpcError {
    acp::RpcError::invalid_params(message)
}

/// The option the answer maps to: a one-time allow or reject (a standing
/// grant is never chosen for the user), or `cancelled` when there is none.
fn outcome(allow: bool, options: &[Value]) -> Value {
    let kinds: &[&str] = if allow { &["allow_once"] } else { &["reject_once", "reject_always"] };
    let chosen = kinds
        .iter()
        .find_map(|kind| options.iter().find(|o| str_at(o, "kind") == Some(kind)).and_then(|o| str_at(o, "optionId")));
    match chosen {
        Some(id) => json!({ "outcome": { "outcome": "selected", "optionId": id } }),
        None => json!({ "outcome": { "outcome": "cancelled" } }),
    }
}

/// Tells every client the approval is no longer waiting, whichever way the
/// request ended (answered, or dropped by Stop).
struct Resolved {
    shared: Arc<Shared>,
    call_id: String,
}

impl Drop for Resolved {
    fn drop(&mut self) {
        self.shared.emit(json!({
            "type": "approval_resolved", "sessionId": self.shared.session_id, "callId": self.call_id
        }));
    }
}

/// The Claude Code tool an ACP call stands for, with the input `decide` reads.
fn decide_input(kind: &str, call: &Value) -> (String, Value) {
    let input = call.get("input").cloned().unwrap_or_else(|| json!({}));
    match kind {
        "execute" => ("Bash".into(), json!({ "command": str_at(&input, "command").unwrap_or_default() })),
        "edit" | "delete" | "move" => {
            ("Edit".into(), json!({ "file_path": str_at(&input, "path").unwrap_or_default() }))
        }
        _ => (str_at(call, "name").unwrap_or("tool").to_string(), input),
    }
}

impl ChatHost {
    fn guardrails(&self) -> Vec<nekko_tools::GuardrailRule> {
        self.0
            .shared
            .stores
            .settings
            .store
            .get()
            .get("guardrails")
            .cloned()
            .and_then(|g| serde_json::from_value(g).ok())
            .unwrap_or_else(nekko_tools::default_guardrails)
    }

    fn audit(&self, tool: &str, input: &Value, decision: &str, by: Value) {
        self.0.shared.audit(json!({
            "type": "permission", "executedBy": self.0.app.id, "tool": tool, "decision": decision, "by": by,
            "detail": crate::audit::detail(tool, input),
        }));
    }

    /// `session/request_permission`.
    async fn permission(self, params: Value) -> Result<Value, acp::RpcError> {
        let options = params.get("options").and_then(Value::as_array).cloned().unwrap_or_default();
        let tool_call = params.get("toolCall").cloned().unwrap_or(Value::Null);
        let call = params.get("_nekkoCall").cloned().unwrap_or_else(|| {
            json!({
                "id": str_at(&tool_call, "toolCallId").unwrap_or_default(),
                "name": str_at(&tool_call, "title").unwrap_or("tool"),
                "input": tool_call.get("rawInput").cloned().unwrap_or_else(|| json!({})),
                "executedBy": self.0.app.id,
            })
        });
        let kind = str_at(&tool_call, "kind").unwrap_or("other");
        let (tool, input) = decide_input(kind, &call);
        // The protocol's answer has no room for the reason: the app is told only that it may not.
        if let Some(command) = str_at(&input, "command")
            && crate::simulators::refuse(&self.0.shared.session_id, command).await.is_some()
        {
            self.audit(&tool, &input, "denied", json!({ "via": "simulators" }));
            return Ok(outcome(false, &options));
        }
        let mode = self.0.turns.live_mode(&self.0.shared).await;
        let roots = self.roots();
        let decision = crate::harness::decide_as(self.0.app.name, &mode, &tool, &input, &self.guardrails(), &roots);
        let allow = match decision {
            crate::harness::Decision::Allow => {
                self.audit(&tool, &input, "allowed", json!({ "via": "mode" }));
                true
            }
            crate::harness::Decision::Deny(_) => {
                self.audit(&tool, &input, "denied", json!({ "via": "rule" }));
                false
            }
            crate::harness::Decision::Ask { reason, severity, folders } => {
                self.ask(&call, &reason, severity, &folders).await
            }
        };
        // The protocol's answer has no room for the reason here either.
        let allow = allow && !self.controls_a_refused_app(&tool, &input).await;
        if allow && kind == "execute" {
            self.0.execute_grants.fetch_add(1, Ordering::SeqCst);
        }
        Ok(outcome(allow, &options))
    }

    /// Whether the command controls a Mac app the person did not allow (app_control.rs).
    async fn controls_a_refused_app(&self, tool: &str, input: &Value) -> bool {
        let Some(command) = str_at(input, "command").filter(|c| !c.is_empty()) else { return false };
        let no = self.0.turns.app_control_refusal(&self.0.shared, "bash", command, Some(self.0.app.id)).await;
        if no.is_some() {
            self.audit(tool, input, "denied", json!({ "via": "system permission" }));
        }
        no.is_some()
    }

    /// The folders the chat may reach now: the settings' folders as they stand,
    /// and the paths the user allowed for the chat (`Turns::live_roots`).
    fn roots(&self) -> Vec<PathBuf> {
        self.0.turns.live_roots(&self.0.shared.session_id, &self.0.roots)
    }

    /// Allows `paths` outside the chat's folders for the rest of the chat.
    fn grant(&self, paths: &[String]) {
        lock(&self.0.turns.chat_access(&self.0.shared.session_id)).grant(paths);
    }

    /// Whether the chat's folder boundary is off: No restrictions, or "Allow all
    /// this session" for the chat (as for Claude Code chats, which have no jail).
    async fn boundary_open(&self) -> bool {
        self.0.turns.live_mode(&self.0.shared).await == "yolo"
            || lock(&self.0.turns.chat_access(&self.0.shared.session_id)).open
    }

    /// Whether a call may reach `paths`. Paths inside the chat's folders, and
    /// everything once the boundary is off, pass. Otherwise the user is asked
    /// (`request_folder_approval`: an unattended run denies it, and the workflow
    /// policy's auto list does not reach folders), and an approval grants the
    /// paths for the rest of the chat.
    async fn folder_gate(&self, paths: &[String], tool: &str, input: &Value) -> bool {
        let roots = self.roots();
        if paths.iter().all(|p| crate::harness::inside(p, &roots)) || self.boundary_open().await {
            return true;
        }
        let reason = format!("{} wants to reach {} outside this chat's folders.", self.0.app.name, paths.join(", "));
        let call = json!({
            "id": format!("folder_{}", crate::harness::new_token()), "name": tool, "input": input,
            "executedBy": self.0.app.id,
        });
        let _resolved =
            Resolved { shared: self.0.shared.clone(), call_id: str_at(&call, "id").unwrap_or_default().to_string() };
        let granted = self.0.turns.request_folder_approval(&self.0.shared, &call, &reason).await;
        if granted {
            self.grant(paths);
        }
        granted
    }

    /// `fs/read_text_file` and `fs/write_text_file`: a path outside the chat's
    /// folders is asked about first (see `folder_gate`), and so is a write to a
    /// file programs run commands from. A write may not change git configuration.
    async fn fs(&self, params: &Value, write: bool) -> Result<Value, acp::RpcError> {
        let path = str_at(params, "path").unwrap_or_default().to_string();
        let tool = if write { "write_file" } else { "read_file" };
        if !self.folder_gate(std::slice::from_ref(&path), tool, &json!({ "path": path })).await {
            return Err(rpc_denied("That path is outside this chat's folders."));
        }
        // Git configuration can name programs a later `git status` runs (decision 0010).
        let check = |p: &str| -> Result<(), String> {
            if write && nekko_tools::gitguard::touches_git_config(p) {
                return Err("Changing git configuration is not allowed from here.".into());
            }
            Ok(())
        };
        if write
            && !nekko_tools::gitguard::touches_git_config(&path)
            && let Some(why) = nekko_tools::gitguard::runs_later(&path)
            && self.0.turns.live_mode(&self.0.shared).await != "yolo"
        {
            let call = json!({
                "id": format!("write_{}", crate::harness::new_token()), "name": tool, "input": { "path": path },
                "executedBy": self.0.app.id,
            });
            let reason = format!("{} wants to change {path}: {why}.", self.0.app.name);
            if !self.ask(&call, &reason, "high", &[]).await {
                return Err(rpc_denied("The user did not allow this change."));
            }
        }
        if write { acp::write_text_file(params, &check) } else { acp::read_text_file(params, &check) }
    }

    /// The user's answer to a prompt about a call: `folders` are the paths
    /// outside the chat's folders the call reaches (`decide_as`'s `Ask`). Those
    /// go to the folder prompt, which an unattended run denies; an approval
    /// grants them for the rest of the chat. Other prompts are asked as before.
    async fn ask(&self, call: &Value, reason: &str, severity: &str, folders: &[String]) -> bool {
        let _resolved =
            Resolved { shared: self.0.shared.clone(), call_id: str_at(call, "id").unwrap_or_default().to_string() };
        if folders.is_empty() {
            return self.0.turns.ask_approval(&self.0.shared, call, reason, &json!(severity), false, None).await;
        }
        let granted = self.0.turns.request_folder_approval(&self.0.shared, call, reason).await;
        if granted {
            self.grant(folders);
        }
        granted
    }

    fn registry(&self) -> Result<&Arc<nekko_term::Registry>, acp::RpcError> {
        self.0.terminals.as_ref().ok_or_else(|| acp::RpcError::method_not_found("terminal/create"))
    }

    fn owned_terminal(&self, params: &Value) -> Result<(String, Option<usize>), acp::RpcError> {
        let id = str_at(params, "terminalId").unwrap_or_default();
        match lock(&self.0.owned).get(id) {
            Some(limit) => Ok((id.to_string(), *limit)),
            None => Err(acp::RpcError::new(acp::code::NOT_FOUND, "No such terminal.")),
        }
    }

    /// `terminal/create`: the command runs in a Nekko terminal, in the chat's
    /// folders, when the user allowed it (through the app's own permission
    /// request, or the chat's mode now).
    async fn terminal_create(self, params: Value) -> Result<Value, acp::RpcError> {
        let registry = self.registry()?.clone();
        let command = str_at(&params, "command")
            .filter(|c| !c.is_empty())
            .ok_or_else(|| acp::RpcError::invalid_params("`command` is required."))?;
        let args: Vec<String> = params
            .get("args")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
            .unwrap_or_default();
        let cwd = match str_at(&params, "cwd") {
            Some(c) => {
                if !self.folder_gate(&[c.to_string()], "bash", &json!({ "cwd": c })).await {
                    return Err(rpc_denied("`cwd` is outside this chat's folders."));
                }
                PathBuf::from(c)
            }
            None => self.0.cwd.clone(),
        };
        let env: Vec<(String, String)> = params
            .get("env")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|e| Some((str_at(e, "name")?.to_string(), str_at(e, "value")?.to_string())))
                    .collect()
            })
            .unwrap_or_default();
        let line = std::iter::once(command.to_string()).chain(args.iter().cloned()).collect::<Vec<_>>().join(" ");

        if let Some(no) = crate::simulators::refuse(&self.0.shared.session_id, &line).await {
            return Err(rpc_denied(&no));
        }
        // The user already allowed a command through the app's permission request, or the mode decides.
        let granted =
            self.0.execute_grants.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1)).is_ok();
        if !granted {
            let input = json!({ "command": line });
            let mode = self.0.turns.live_mode(&self.0.shared).await;
            let roots = self.roots();
            let decision =
                crate::harness::decide_as(self.0.app.name, &mode, "Bash", &input, &self.guardrails(), &roots);
            let allowed = match decision {
                crate::harness::Decision::Allow => true,
                crate::harness::Decision::Deny(_) => false,
                crate::harness::Decision::Ask { reason, severity, folders } => {
                    let call = json!({
                        "id": format!("terminal_{}", crate::harness::new_token()), "name": "bash", "input": input,
                        "executedBy": self.0.app.id,
                    });
                    self.ask(&call, &reason, severity, &folders).await
                }
            };
            self.audit("Bash", &input, if allowed { "allowed" } else { "denied" }, json!({ "via": "terminal" }));
            if !allowed {
                return Err(rpc_denied("The user did not allow this command."));
            }
        }
        if let Some(no) = self.0.turns.app_control_refusal(&self.0.shared, "bash", &line, Some(self.0.app.id)).await {
            return Err(rpc_denied(&no));
        }

        let path = acp::which(command).map_or_else(|| command.to_string(), |p| p.to_string_lossy().into_owned());
        let info = registry.create(nekko_term::CreateSpec {
            title: Some(format!("{}: {line}", self.0.app.name)),
            workspace_id: None,
            session_id: Some(self.0.shared.session_id.clone()),
            cwd,
            shell: nekko_term::ShellOption { id: "agent-app".into(), label: command.into(), path, args: Some(args) },
            cols: 120,
            rows: 30,
            env,
        });
        let limit = params.get("outputByteLimit").and_then(Value::as_u64).map(|l| l as usize);
        lock(&self.0.owned).insert(info.id.clone(), limit);
        Ok(json!({ "terminalId": info.id }))
    }

    fn terminal_output(&self, params: &Value) -> Result<Value, acp::RpcError> {
        let (id, limit) = self.owned_terminal(params)?;
        let snap = self
            .registry()?
            .snapshot(&id)
            .ok_or_else(|| acp::RpcError::new(acp::code::NOT_FOUND, "No such terminal."))?;
        let mut output = plain_text(&snap.buffer);
        let mut truncated = false;
        if let Some(limit) = limit
            && output.len() > limit
        {
            // Keep the end, on a character boundary.
            let mut cut = output.len() - limit;
            while !output.is_char_boundary(cut) {
                cut += 1;
            }
            output = output[cut..].to_string();
            truncated = true;
        }
        let mut out = json!({ "output": output, "truncated": truncated });
        if !snap.info.running {
            out["exitStatus"] = json!({ "exitCode": snap.info.exit_code, "signal": null });
        }
        Ok(out)
    }

    async fn terminal_wait(self, params: Value) -> Result<Value, acp::RpcError> {
        let (id, _) = self.owned_terminal(&params)?;
        let registry = self.registry()?.clone();
        loop {
            let Some(snap) = registry.snapshot(&id) else {
                return Err(acp::RpcError::new(acp::code::NOT_FOUND, "No such terminal."));
            };
            if !snap.info.running {
                return Ok(json!({ "exitCode": snap.info.exit_code, "signal": null }));
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    /// `terminal/kill`: Ctrl-C, then the terminal is closed if it ignores it.
    fn terminal_kill(&self, params: &Value) -> Result<Value, acp::RpcError> {
        let (id, _) = self.owned_terminal(params)?;
        let registry = self.registry()?.clone();
        registry.interrupt(&id);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(3)).await;
            if registry.snapshot(&id).is_some_and(|s| s.info.running) {
                registry.close(&id);
            }
        });
        Ok(json!({}))
    }

    /// `terminal/release`: a terminal still running is closed; one that has
    /// ended stays in the Terminals panel for the user to read.
    fn terminal_release(&self, params: &Value) -> Result<Value, acp::RpcError> {
        let (id, _) = self.owned_terminal(params)?;
        let registry = self.registry()?;
        if registry.snapshot(&id).is_some_and(|s| s.info.running) {
            registry.close(&id);
        }
        lock(&self.0.owned).remove(&id);
        Ok(json!({}))
    }
}

/// A terminal's bytes as the plain text an app can read: escape sequences
/// removed, line ends as `\n`.
fn plain_text(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\u{1b}' => match chars.next() {
                // CSI: parameters, then a final byte.
                Some('[') => {
                    for n in chars.by_ref() {
                        if ('\u{40}'..='\u{7e}').contains(&n) {
                            break;
                        }
                    }
                }
                // OSC: up to BEL or ST.
                Some(']') => {
                    while let Some(n) = chars.next() {
                        if n == '\u{7}' || (n == '\u{1b}' && chars.peek() == Some(&'\\')) {
                            if n != '\u{7}' {
                                chars.next();
                            }
                            break;
                        }
                    }
                }
                _ => {}
            },
            '\r' => {
                if chars.peek() != Some(&'\n') {
                    out.push('\n');
                }
            }
            c if c == '\n' || c == '\t' || !c.is_control() => out.push(c),
            _ => {}
        }
    }
    out
}

impl acp::Host for ChatHost {
    fn call(&self, method: &str, params: Value) -> acp::HostFuture {
        let me = self.clone();
        match method {
            "session/request_permission" => Box::pin(me.permission(params)),
            "fs/read_text_file" => Box::pin(async move { me.fs(&params, false).await }),
            "fs/write_text_file" => Box::pin(async move { me.fs(&params, true).await }),
            "terminal/create" => Box::pin(me.terminal_create(params)),
            "terminal/output" => Box::pin(async move { me.terminal_output(&params) }),
            "terminal/wait_for_exit" => Box::pin(me.terminal_wait(params)),
            "terminal/kill" => Box::pin(async move { me.terminal_kill(&params) }),
            "terminal/release" => Box::pin(async move { me.terminal_release(&params) }),
            other => {
                let e = acp::RpcError::method_not_found(other);
                Box::pin(async move { Err(e) })
            }
        }
    }
}

// ---- The turn ----

/// How Nekko draws an app's reply, on each message as Claude Code's design note
/// is: the app keeps its own system prompt, so this is the only place to say it.
fn chat_note() -> String {
    format!("Nekko chat note: {} {}", nekko_context::CHOICES_RULE, nekko_context::SECURE_RUN_RULE)
}

/// The prompt: the user's message, with attached files the app has not been
/// given yet first, and the chat note last (`note`: not for a slash command or a
/// message to translate).
fn prompt(user: &Value, images: bool, attachments: Option<&str>, note: bool) -> Vec<Value> {
    let mut blocks = acp::prompt_blocks(user, images);
    if let Some(block) = attachments {
        let files = format!("Files the user attached to this chat:\n\n{block}");
        let at = blocks.iter().position(|b| str_at(b, "type") == Some("text")).unwrap_or(blocks.len());
        match blocks.get_mut(at) {
            Some(b) if str_at(b, "text").is_some_and(|t| !t.trim().is_empty()) => {
                let text = str_at(b, "text").unwrap_or_default().to_string();
                b["text"] = json!(format!("{files}\n\n---\n\n{text}"));
            }
            Some(b) => b["text"] = json!(files),
            None => blocks.push(json!({ "type": "text", "text": files })),
        }
    }
    if note {
        blocks.push(json!({ "type": "text", "text": chat_note() }));
    }
    blocks
}

/// The agent's mode that stands for Nekko's plan mode, if it has one.
fn plan_mode(modes: &Value) -> Option<String> {
    modes
        .get("availableModes")?
        .as_array()?
        .iter()
        .find(|m| ["id", "name"].iter().any(|k| str_at(m, k).is_some_and(|v| v.to_ascii_lowercase().contains("plan"))))
        .and_then(|m| str_at(m, "id"))
        .map(str::to_string)
}

impl Turns {
    /// An agent-app turn: the chat's app process (started, reused or resumed)
    /// runs it, and its updates become this turn's events and transcript,
    /// checkpointed as a Nekko turn is. Stop and Steer reach it through the
    /// turn's own cancel and steering (nekko_acp::run_turn).
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn agent_app_turn(
        self: &Arc<Self>,
        hub: &Hub,
        shared: &Arc<Shared>,
        store: &Arc<SessionStore>,
        session: &Arc<Mutex<Value>>,
        incognito: bool,
        workspaces: &[Value],
        opts: &Value,
        provider: &Value,
        carry_on: Option<CarryOn>,
    ) {
        let session_id = shared.session_id.clone();
        let mut history: Vec<Value> =
            lock(session).get("messages").and_then(Value::as_array).cloned().unwrap_or_default();
        let events = shared.events.clone();
        let latest = shared.latest.clone();
        let send = |event: Value, history: &[Value]| {
            if is_checkpoint(&event) {
                *lock(&latest) = Some(history.to_vec());
            }
            let _ = events.send(Out::Loop(event, None));
        };
        let fail = |message: &str, history: &[Value]| {
            send(json!({ "type": "error", "sessionId": session_id, "message": message }), history);
        };
        let Some(user) = history.iter().rev().find(|m| str_at(m, "role") == Some("user")).cloned() else {
            return fail("There is no message to send.", &history);
        };
        let Some(app) = provider_app(provider) else {
            return fail(
                "This provider does not name an agent app this Nekko Agent knows. Choose the app again.",
                &history,
            );
        };
        let paths: Vec<PathBuf> =
            workspaces.iter().filter_map(|w| str_at(w, "path")).filter(|p| !p.is_empty()).map(PathBuf::from).collect();
        let Some((cwd, _)) = paths.split_first() else {
            return fail("An agent app chat needs a workspace folder to run in.", &history);
        };

        // One turn per chat at a time: the slot stays taken until the end.
        let mut slot = self.agent_apps.take(&session_id).await;
        let launched = Launched { app: app.id.into(), cwd: cwd.clone() };
        let reuse = slot.launched.as_ref() == Some(&launched) && slot.agent.as_mut().is_some_and(|a| a.alive());
        // Whether the app's session is the one this chat's last reply ran in.
        let mut held = reuse;
        if !reuse {
            slot.agent = None;
            let stored = {
                let s = lock(session);
                (str_at(&s, "acpApp") == Some(app.id) && str_at(&s, "acpCwd") == cwd.to_str())
                    .then(|| str_at(&s, "acpSessionId").map(str::to_string))
                    .flatten()
            };
            let launch = acp::Launch {
                command: app.command.iter().map(|s| s.to_string()).collect(),
                cwd: cwd.clone(),
                // Read-only git in the app's shell must not run programs repository configuration names.
                // What it starts names this chat, even once orphaned (owners::CHAT_ENV).
                // None of the app's own variables (`NEKKO_*`) reach the app or its shell.
                env: {
                    let mut env = nekko_tools::procenv::harness_launch_env(None);
                    env.extend(nekko_tools::gitguard::agent_git_env());
                    // Its temp folder under the profile's `scratch` (#5400).
                    env.extend(nekko_tools::procenv::chat_tmp_env(
                        shared.stores.scope.dir().to_str(),
                        Some(session_id.as_str()),
                    ));
                    env.push((nekko_tools::owners::CHAT_ENV.into(), Some(session_id.to_string())));
                    env
                },
            };
            let caps = acp::ClientCaps { fs: true, terminal: self.agent_apps.terminals.get().is_some() };
            // Starting can take a while (an adapter fetched through npx): Stop ends the wait.
            let started = tokio::select! {
                s = acp::Agent::start(app.name, launch, caps, stored.as_deref()) => s,
                _ = shared.cancel.cancelled() => Err("Stopped".to_string()),
            };
            match started {
                Ok(agent) => {
                    held = stored.as_deref() == Some(agent.session_id.as_str());
                    nekko_tools::owners::note_chat(agent.pid(), Some(&session_id), Some(app.name));
                    slot.base_mode = agent.modes.as_ref().and_then(|m| str_at(m, "currentModeId")).map(str::to_string);
                    slot.in_plan = false;
                    slot.agent = Some(agent);
                    slot.launched = Some(launched);
                }
                Err(e) => {
                    slot.launched = None;
                    return fail(&e, &history);
                }
            }
        }
        let Some(agent) = slot.agent.as_mut() else { return };

        // Saved before the turn runs, so a crash mid-turn still resumes.
        let info = json!({
            "app": app.id,
            "agent": { "name": agent.info.name, "version": agent.info.version },
            "modes": agent.modes,
            "models": agent.models,
        });
        let mut changed = false;
        if let Some(obj) = lock(session).as_object_mut() {
            let set = |obj: &mut Map<String, Value>, key: &str, value: Value| {
                if obj.get(key) != Some(&value) {
                    obj.insert(key.into(), value);
                    true
                } else {
                    false
                }
            };
            changed |= set(obj, "acpApp", json!(app.id));
            changed |= set(obj, "acpCwd", json!(cwd.to_string_lossy()));
            changed |= set(obj, "acpSessionId", json!(agent.session_id));
            changed |= set(obj, "acpInfo", info);
        }
        if changed {
            persist(store, session, incognito).await;
            shared.emit(json!({ "type": "session_meta", "sessionId": session_id }));
        }

        // A model the app offers, chosen in the picker.
        if let Some(model) = str_at(opts, "modelId") {
            let (ids, current) = agent.model_ids();
            if ids.iter().any(|m| m == model) && current.as_deref() != Some(model) {
                let _ = agent.set_model(model).await;
            }
        }
        // Nekko's plan mode is the app's own planning mode, where it has one.
        let want_plan = lock(session)
            .get("mode")
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| shared.default_mode.clone())
            .as_deref()
            == Some("plan");
        if want_plan != slot.in_plan {
            let target = if want_plan {
                slot.agent.as_ref().and_then(|a| a.modes.as_ref()).and_then(plan_mode)
            } else {
                slot.base_mode.clone()
            };
            if let (Some(target), Some(agent)) = (target, slot.agent.as_mut()) {
                if agent.set_mode(&target).await.is_ok() {
                    slot.in_plan = want_plan;
                }
            } else {
                slot.in_plan = want_plan;
            }
        }
        let Some(agent) = slot.agent.as_mut() else { return };

        // Continue after the internet cut the reply off, or a Stop: the app's session
        // already holds the prompt and every tool that finished, so it is told
        // to carry on rather than sent the prompt again (as for Claude Code).
        let carry_on = carry_on.and_then(|c| c.message(held));
        let user = match carry_on {
            Some(text) => json!({ "role": "user", "content": text }),
            None => user,
        };
        let command = str_at(&user, "content").is_some_and(|s| s.trim_start().starts_with('/'));
        let (attachments, attached_seen) = if command {
            (None, Vec::new())
        } else {
            let s = lock(session);
            claude_attachments(&s, &agent.session_id)
        };
        let framed = nekko_js::interpret::framed(&user);
        let note = !command && carry_on.is_none() && framed.is_none();
        let input = acp::TurnInput {
            prompt: prompt(framed.as_ref().unwrap_or(&user), agent.takes_images(), attachments.as_deref(), note),
            cancel: &shared.cancel,
            steering: &shared.steering,
            cancel_grace: CANCEL_GRACE,
        };
        let host: Arc<dyn acp::Host> = Arc::new(ChatHost(Arc::new(HostInner {
            turns: self.clone(),
            shared: shared.clone(),
            app,
            cwd: cwd.clone(),
            roots: paths.clone(),
            terminals: self.agent_apps.terminals.get().cloned(),
            owned: Mutex::default(),
            execute_grants: AtomicUsize::new(0),
        })));
        let mut mapper = acp::Mapper::new(session_id.clone(), app.id);
        let mut context: Option<(u64, u64)> = None;
        let mut mode_now: Option<String> = None;
        // The app makes its own requests and retries on its own: the monitor
        // only says the internet went, and names the failure if it gives up.
        // Nekko cannot see which model the app uses, so an app the person
        // marked as running on a local model is left out, as a local Nekko chat is.
        let internet = !crate::connections::offline(&lock(session)) && !local_model(provider);
        let _connectivity = if internet {
            let sink = self.connectivity_sink(store, hub, &session_id, incognito);
            Some(self.connectivity.observe(&session_id, shared.cancel.clone(), sink).await)
        } else {
            None
        };
        let exit = acp::run_turn(agent, &mut mapper, input, host, &mut |m| match m {
            acp::Mapped::Message(message) => history.push(message),
            acp::Mapped::Event(mut event) => {
                if internet && str_at(&event, "type") == Some("error") && self.connectivity.is_offline() {
                    event["message"] = json!(crate::connectivity::LOST);
                }
                send(event, &history)
            }
            acp::Mapped::Plan(steps) if !steps.is_empty() => {
                let mut s = lock(session);
                let Some(plan) = claude_code_plan(None, nekko_harness::PlanCall::Replace(steps), nekko_js::now_ms())
                else {
                    return;
                };
                if let Some(obj) = s.as_object_mut() {
                    obj.insert("agentPlan".into(), Value::Array(plan));
                    obj.insert("updatedAt".into(), json!(nekko_js::now_ms()));
                }
                drop(s);
                // After the call's checkpoint, which saves the plan with it.
                shared.emit(json!({ "type": "session_meta", "sessionId": session_id }));
            }
            acp::Mapped::Context { used, size } => context = Some((used, size)),
            acp::Mapped::Mode(id) => mode_now = Some(id),
            _ => {}
        })
        .await;

        let mut changed = false;
        if let Some((used, size)) = context
            && let Some(obj) = lock(session).as_object_mut()
        {
            obj.insert(
                "acpContext".into(),
                json!({ "used": used, "window": size, "modelId": str_at(opts, "modelId") }),
            );
            changed = true;
        }
        if let (Some(mode), Some(agent)) = (mode_now, slot.agent.as_mut())
            && let Some(modes) = agent.modes.as_mut()
        {
            modes["currentModeId"] = json!(mode);
        }
        // Remember the files this app session now holds, as for Claude Code.
        if attachments.is_some()
            && exit != acp::TurnExit::Dead
            && let Some(sid) = slot.agent.as_ref().map(|a| a.session_id.clone())
            && let Some(obj) = lock(session).as_object_mut()
        {
            obj.insert(CLAUDE_ATTACHED.into(), json!({ "session": sid, "paths": attached_seen }));
            changed = true;
        }
        if changed {
            persist(store, session, incognito).await;
        }
        if exit == acp::TurnExit::Dead {
            slot.agent = None;
            slot.launched = None;
        }
        slot.last_used = Some(Instant::now());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn sign_in_status_names_only_apps_in_the_table() {
        let unknown = sign_in_status("not-an-app").await;
        assert_eq!(unknown["installed"], json!(false));
        assert_eq!(unknown["signedIn"], Value::Null);
        // The launch is the table's, with Google's telemetry off.
        assert_eq!(acp::app("antigravity").unwrap().command, ["agy", "acp", "--disable-telemetry"]);
    }

    #[test]
    fn an_answer_picks_a_one_time_option_never_a_standing_grant() {
        let options = vec![
            json!({ "optionId": "always", "name": "Always", "kind": "allow_always" }),
            json!({ "optionId": "once", "name": "Once", "kind": "allow_once" }),
            json!({ "optionId": "no", "name": "No", "kind": "reject_once" }),
        ];
        assert_eq!(outcome(true, &options)["outcome"]["optionId"], "once");
        assert_eq!(outcome(false, &options)["outcome"]["optionId"], "no");
        // Only a standing grant on offer: the app is told the request was cancelled.
        let only_always = vec![json!({ "optionId": "always", "name": "Always", "kind": "allow_always" })];
        assert_eq!(outcome(true, &only_always)["outcome"]["outcome"], "cancelled");
    }

    #[test]
    fn unattended_turns_follow_the_apps_policy_row() {
        let unattended = json!({ "unattended": true });
        let person = json!({});
        let app = |id: &str, extra: Value| {
            let mut p = json!({ "kind": "acp-agent", "acpAgent": { "appId": id } });
            if let Some(o) = extra.as_object() {
                for (k, v) in o {
                    p["acpAgent"][k] = v.clone();
                }
            }
            p
        };
        // A person's message always goes through.
        assert!(gate_turn(&app("codex", json!({})), &person).is_ok());
        assert!(gate_turn(&app("copilot", json!({})), &person).is_ok());
        // An unattended one is refused for the consumer-plan apps, with the reason.
        let refusal = gate_turn(&app("copilot", json!({})), &unattended).unwrap_err();
        assert!(refusal.starts_with("Copilot CLI runs on a consumer plan"), "{refusal}");
        assert!(gate_turn(&app("codex", json!({})), &unattended).is_err());
        // ... unless the user opted that provider in.
        assert!(gate_turn(&app("codex", json!({ "allowUnattended": true })), &unattended).is_ok());
        // Other apps follow admission like any agent.
        assert!(gate_turn(&app("opencode", json!({})), &unattended).is_ok());
        // An unknown app never runs unattended; other providers are not this gate's.
        assert!(gate_turn(&app("nope", json!({})), &unattended).is_err());
        assert!(gate_turn(&json!({ "kind": "openai" }), &unattended).is_ok());
    }

    #[test]
    fn only_an_app_marked_local_skips_the_internet_checks() {
        let with = |acp: Value| json!({ "kind": "acp-agent", "acpAgent": acp });
        assert!(local_model(&with(json!({ "appId": "opencode", "localModel": true }))));
        assert!(!local_model(&with(json!({ "appId": "opencode" }))));
        // Strict: only a literal true, as every opt-in setting.
        for v in [json!(false), json!("true"), json!(1), Value::Null] {
            assert!(!local_model(&with(json!({ "appId": "opencode", "localModel": v }))));
        }
    }

    #[test]
    fn terminal_bytes_become_plain_text() {
        assert_eq!(plain_text(b"\x1b[32mok\x1b[0m\r\nline2\r\n\x1b]0;title\x07done"), "ok\nline2\ndone");
    }

    #[test]
    fn plan_mode_is_found_by_id_or_name() {
        let modes =
            json!({ "availableModes": [{ "id": "build", "name": "Build" }, { "id": "p", "name": "Plan mode" }] });
        assert_eq!(plan_mode(&modes).as_deref(), Some("p"));
        assert_eq!(plan_mode(&json!({ "availableModes": [{ "id": "code", "name": "Code" }] })), None);
    }

    #[test]
    fn attachments_go_before_the_message() {
        let user = json!({ "content": "look at this" });
        let blocks = prompt(&user, false, Some("# File: a.txt\nhi"), false);
        assert_eq!(blocks.len(), 1);
        assert_eq!(
            blocks[0]["text"],
            "Files the user attached to this chat:\n\n# File: a.txt\nhi\n\n---\n\nlook at this"
        );
    }

    #[test]
    fn the_chat_note_tells_the_app_about_reply_choices_after_the_message() {
        let user = json!({ "content": "tidy up" });
        let blocks = prompt(&user, false, None, true);
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0]["text"], "tidy up");
        let note = blocks[1]["text"].as_str().unwrap();
        assert!(note.starts_with("Nekko chat note: ") && note.contains(nekko_context::CHOICES_RULE), "{note}");
        // A slash command goes as typed.
        assert_eq!(prompt(&json!({ "content": "/compact" }), false, None, false).len(), 1);
    }
}
