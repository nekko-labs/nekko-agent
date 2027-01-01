//! `chat:send`, admitted by the daemon (PF14): a chat turn starts without
//! waiting on the TS host.
//!
//! A port of `admitTurn` and `buildDaemonTurn` (chat.ts): the provider and
//! chat checks, a worktree chat's checkouts and their setup command
//! (`worktrees.rs`), the offline and endpoint checks, the decision runner,
//! the provider resolved with a fresh token (`providers.rs`), and the
//! `chat:turn` spec, which `turns.rs` then drives, along with the queued
//! prompts after it; `chat:send` answers once the chain is done, as the host's
//! `sendChat` did.
//!
//! Connector and workspace-index snippets, a setup command's output (the
//! chat's agent terminal, agent_logs.rs), tool hooks and what follows a turn
//! (turns.rs) are all this daemon's. A sandbox chat is admitted here too (its
//! setup checked, ask mode, only its copied folders, no host context, MCP,
//! decision runner, hooks or sub-agents) and its turn runs every tool in the
//! daemon's container for it (sandbox.rs).

use crate::routes::Ctx;
use nekko_loop::Cancel;
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// `runWorktreeSetup`'s limit.
const SETUP_LIMIT: Duration = Duration::from_secs(15 * 60);

/// What the daemon keeps for admission: the chats being prepared, and the
/// compactions (compaction.rs), which refuse a turn while they run.
pub struct Admission {
    pending: Mutex<HashMap<String, Cancel>>,
    /// The chats whose queued prompt is being started at once (`chat:interruptQueued`).
    interrupting: Arc<Mutex<HashSet<String>>>,
    /// `sessionId` and `clientMessageId` of each `chat:send` still running here, so a resend meanwhile is a repeat.
    sending: Arc<Mutex<HashSet<String>>>,
    /// How many `chat:send`s a person started (not an automation) are being
    /// admitted or driven here: someone is using the computer (`activity:state`).
    attended: Arc<std::sync::atomic::AtomicUsize>,
    /// Those of them on a model on this computer: what a low-priority
    /// background turn steps aside for (background.rs).
    attended_local: Arc<std::sync::atomic::AtomicUsize>,
    compactions: Arc<crate::compaction::Compactions>,
    /// The desktop app's host lets the agent drive a browser; the Local Web UI's does not.
    pub allow_browser_control: bool,
}

impl Admission {
    pub fn new(compactions: Arc<crate::compaction::Compactions>, allow_browser_control: bool) -> Arc<Self> {
        Arc::new(Admission {
            pending: Mutex::default(),
            interrupting: Arc::default(),
            sending: Arc::default(),
            attended: Arc::default(),
            attended_local: Arc::default(),
            compactions,
            allow_browser_control,
        })
    }

    fn interrupting(&self, id: &str) -> bool {
        self.interrupting.lock().unwrap_or_else(|e| e.into_inner()).contains(id)
    }

    /// Mark the chat as starting a queued prompt until the guard drops.
    fn begin_interrupt(&self, id: &str) -> InterruptGuard {
        self.interrupting.lock().unwrap_or_else(|e| e.into_inner()).insert(id.to_string());
        InterruptGuard { set: self.interrupting.clone(), id: id.to_string() }
    }

    /// Mark a `chat:send` with this `clientMessageId` as running until the
    /// guard drops; `None` when one with the same id already runs.
    fn begin_sending(&self, session_id: &str, client_id: &str) -> Option<InterruptGuard> {
        let key = format!("{session_id}\n{client_id}");
        let fresh = self.sending.lock().unwrap_or_else(|e| e.into_inner()).insert(key.clone());
        fresh.then(|| InterruptGuard { set: self.sending.clone(), id: key })
    }

    /// Count a person's `chat:send` until the guard drops.
    fn begin_attended(&self) -> AttendedGuard {
        self.attended.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        AttendedGuard(self.attended.clone())
    }

    fn begin_attended_local(&self) -> AttendedGuard {
        self.attended_local.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        AttendedGuard(self.attended_local.clone())
    }

    /// Whether a chat a person started is replying here on a local model.
    pub fn attended_local_running(&self) -> bool {
        self.attended_local.load(std::sync::atomic::Ordering::Relaxed) > 0
    }

    /// Whether a chat a person started is replying here.
    pub fn attended_running(&self) -> bool {
        self.attended.load(std::sync::atomic::Ordering::Relaxed) > 0
    }

    /// Whether a `chat:send` for this chat is being admitted or driven here.
    pub fn is_admitting(&self, id: &str) -> bool {
        self.pending.lock().unwrap_or_else(|e| e.into_inner()).contains_key(id)
    }

    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    pub(crate) fn any_admitting(&self) -> bool {
        !self.pending.lock().unwrap_or_else(|e| e.into_inner()).is_empty()
    }

    fn begin(self: &Arc<Self>, id: &str) -> Result<AdmissionGuard, String> {
        let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        if pending.contains_key(id) {
            return Err("A reply is already being prepared or running in this chat.".into());
        }
        let cancel = Cancel::default();
        pending.insert(id.into(), cancel.clone());
        Ok(AdmissionGuard { admission: self.clone(), id: id.into(), cancel })
    }

    fn cancellation(&self, id: &str) -> Option<Cancel> {
        self.pending.lock().unwrap_or_else(|e| e.into_inner()).get(id).cloned()
    }

    pub fn abort(&self, id: &str) {
        if let Some(cancel) = self.cancellation(id) {
            cancel.cancel();
        }
    }

    fn is_compacting(&self, id: &str) -> bool {
        self.compactions.is_compacting(id)
    }
}

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or_default()
}

struct InterruptGuard {
    set: Arc<Mutex<HashSet<String>>>,
    id: String,
}
impl Drop for InterruptGuard {
    fn drop(&mut self) {
        self.set.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.id);
    }
}

struct AttendedGuard(Arc<std::sync::atomic::AtomicUsize>);
impl Drop for AttendedGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, std::sync::atomic::Ordering::Relaxed);
    }
}

struct AdmissionGuard {
    admission: Arc<Admission>,
    id: String,
    cancel: Cancel,
}
impl Drop for AdmissionGuard {
    fn drop(&mut self) {
        self.admission.pending.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.id);
    }
}

async fn stopped(ctx: &Ctx, session_id: &str) -> Result<Admit, String> {
    emit(ctx, json!({ "type": "done", "sessionId": session_id, "aborted": true })).await;
    Ok(Admit::Ended)
}

/// Tell the UI (and the phone relay) what happened.
async fn emit(ctx: &Ctx, event: Value) {
    ctx.hub.publish("agent:event", event, false);
}

async fn fail(ctx: &Ctx, session_id: &str, message: &str) -> Result<Value, String> {
    emit(ctx, json!({ "type": "error", "sessionId": session_id, "message": message })).await;
    Ok(Value::Null)
}

/// `newTurnId()`, marked `turn_d`: a turn this daemon admitted, whose queue it runs on.
pub(crate) fn daemon_turn_id() -> String {
    let mut b = [0u8; 4];
    let _ = getrandom::fill(&mut b);
    let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("turn_d{}_{hex}", radix36(nekko_oauth::now_ms() as u64))
}

fn radix36(mut n: u64) -> String {
    const D: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut out = Vec::new();
    loop {
        out.push(D[(n % 36) as usize]);
        n /= 36;
        if n == 0 {
            break;
        }
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

const LOCAL_KINDS: &[&str] = &["llamacpp", "ollama", "lmstudio", "vllm"];

/// `isLocalProvider`.
fn is_local(kind: &str) -> bool {
    LOCAL_KINDS.contains(&kind)
}

/// Who caused this admitted turn. A subagent wins over unattended because its
/// parent, not a person or workflow, started that persisted child chat.
fn turn_actor(session: &Value, opts: &Value) -> &'static str {
    if session.get("parentSessionId").is_some_and(|parent| !parent.is_null()) {
        "subagent"
    } else if crate::claude_policy::is_unattended(opts) {
        "automation"
    } else {
        "user"
    }
}

/// A cloud-only chat asked to run on a model server on this machine.
pub(crate) const CLOUD_ONLY_REFUSAL: &str =
    "This chat runs on cloud models only. Pick a cloud model, or turn Cloud only off in the Mode panel.";

/// `providerEndpoint` and `offlineProviderAllowed`, shared with the workflow engine (nekko-turn).
pub(crate) use nekko_turn::providers::{cloud_provider_allowed, offline_provider_allowed, provider_endpoint};

/// Whether a turn may run on this provider: one with a valid endpoint, or an
/// external agent (Claude Agent, an agent app over ACP), which runs the user's
/// own copy of the app and has no URL at all.
pub(crate) fn turn_provider_allowed(provider: &Value) -> bool {
    nekko_agent::is_external_agent_kind(s(provider, "kind")) || provider_endpoint(provider).is_some()
}

fn effort_name(e: &nekko_agent::EffortLevel) -> &str {
    e.as_str()
}

/// `EFFORT_TEMPERATURE`.
fn effort_temperature(e: &nekko_agent::EffortLevel) -> f64 {
    use nekko_agent::EffortLevel::*;
    match e {
        Low => 0.2,
        Medium => 0.5,
        Normal => 0.7,
        High | Xhigh | Max => 1.0,
        // Native API-only levels do not define a sampling temperature.
        Custom(_) => 0.7,
    }
}

pub fn platform() -> &'static str {
    if cfg!(windows) {
        "win32"
    } else if cfg!(target_os = "macos") {
        "darwin"
    } else {
        "linux"
    }
}

/// `{ ...pick }` of the keys present, as `JSON.stringify` keeps them.
fn pick(v: &Value, keys: &[&str]) -> Value {
    let mut out = Map::new();
    for k in keys {
        if let Some(x) = v.get(*k) {
            out.insert((*k).into(), x.clone());
        }
    }
    Value::Object(out)
}

/// `hostProviderConfig`: `managedCachePrompt` only for the engine this app serves.
pub(crate) fn host_provider_config(ctx: &Ctx, config: &Value) -> Value {
    let mut out = config.as_object().cloned().unwrap_or_default();
    out.shift_remove("managedCachePrompt");
    let managed = ctx.engine.router.serving().map(|c| format!("http://127.0.0.1:{}/v1", c.port));
    if managed.is_some_and(|m| {
        s(config, "kind") == "llamacpp" && config.get("baseUrl").and_then(Value::as_str) == Some(m.as_str())
    }) {
        out.insert("managedCachePrompt".into(), json!(true));
    }
    Value::Object(out)
}

/// Thinking is on unless this is our local model with an explicit Expert override.
/// Legacy per-chat flags are deliberately not an input, including after Auto routing.
fn effective_thinking(provider: &Value, model: &Value) -> bool {
    !(s(provider, "kind") == "llamacpp"
        && provider.get("managedCachePrompt") == Some(&json!(true))
        && s(model, "format") != "mlx"
        && model.pointer("/preset/thinking") == Some(&json!(false)))
}

/// `/[a-z0-9_]{4,}/g` over the lowercased prompt: whether the index has anything to search for.
fn has_index_words(text: &str) -> bool {
    let lower = text.to_lowercase();
    let mut run = 0;
    for c in lower.chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' {
            run += 1;
            if run >= 4 {
                return true;
            }
        } else {
            run = 0;
        }
    }
    false
}

/// What admitting a turn came to.
enum Admit {
    /// It cannot run; the chat was told why.
    Ended,
    /// The `chat:turn` spec to drive.
    Spec(Value),
}

async fn ended(ctx: &Ctx, session_id: &str, message: &str) -> Result<Admit, String> {
    // A refusal here leaves nothing in the chat or its audit (the turn never
    // began), so the log is the only trace of why a prompt was not taken.
    eprintln!("nekkod: chat {session_id} refused a turn before it began: {message}");
    fail(ctx, session_id, message).await?;
    Ok(Admit::Ended)
}

/// A `spawn_agent` child's turn (`admitTurn` then `buildDaemonTurn`, in the
/// parent's `spawn` callback): admitted like any chat's, never with the
/// browser. `None` when it cannot start; its chat was told why.
pub async fn admit_child(
    ctx: &Ctx,
    opts: Value,
    provider: &Value,
    parent_effort: Option<&str>,
) -> Result<Option<Value>, String> {
    let adm = ctx.admission.clone();
    let pending = adm.begin(s(&opts, "sessionId"))?;
    match admit(ctx, &adm, opts, None, false, &pending.cancel, Some((provider, parent_effort))).await? {
        Admit::Spec(mut spec) => {
            spec["allowBrowserControl"] = json!(false);
            Ok(Some(spec))
        }
        Admit::Ended => Ok(None),
    }
}

/// A Claude Code sub-agent's chat is a copy to watch: Claude Code holds the real one.
const SUBAGENT_READ_ONLY: &str = "This subagent runs inside its parent chat. Send your message there.";

/// `chat:send`.
pub async fn send(ctx: &Ctx, adm: &Arc<Admission>, args: Vec<Value>) -> Result<Value, String> {
    let opts = args.first().cloned().unwrap_or(Value::Null);
    // A resend of a prompt this chat already took (a phone's outbox after a
    // dropped connection) starts no second turn: it resolves at once, where
    // the first send resolves when its turn ends (host.ts `sendChat`).
    let client_id = nekko_store::client_ids::client_message_id_of(opts.get("clientMessageId")).map(str::to_string);
    let _sending = match &client_id {
        Some(cid) => match adm.begin_sending(s(&opts, "sessionId"), cid) {
            Some(guard) => Some(guard),
            None => return Ok(Value::Null),
        },
        None => None,
    };
    if let Some(cid) = &client_id {
        let store = ctx.sessions_of(s(&opts, "sessionId"));
        let id = s(&opts, "sessionId").to_string();
        let session = tokio::task::spawn_blocking(move || store.get(&id)).await.map_err(|e| e.to_string())?;
        let ids = session.as_ref().and_then(|v| v.get("clientMessageIds"));
        if nekko_store::client_ids::has_client_message_id(ids, Some(cid)) {
            return Ok(Value::Null);
        }
    }
    if adm.interrupting(s(&opts, "sessionId")) {
        return Err("A queued prompt is already starting.".into());
    }
    send_with(ctx, adm, opts, None).await
}

/// The computer a chat synced from another computer belongs to, or `None` for this computer's
/// own chats (their files name no home: nekko-cloud strips it from this computer's records).
async fn synced_home(ctx: &Ctx, session_id: &str) -> Option<String> {
    let store = ctx.sessions_of(session_id);
    let id = session_id.to_string();
    let meta = tokio::task::spawn_blocking(move || store.meta(&id)).await.ok()??;
    let home = meta.get("home")?;
    home.get("deviceId").and_then(Value::as_str).filter(|id| !id.is_empty())?;
    let device = home.get("device").and_then(Value::as_str).filter(|d| !d.trim().is_empty());
    Some(device.unwrap_or("another computer").to_string())
}

/// Whether a chat was imported from another provider's export (#2259): read-only history.
async fn imported(ctx: &Ctx, session_id: &str) -> bool {
    let store = ctx.sessions_of(session_id);
    let id = session_id.to_string();
    tokio::task::spawn_blocking(move || store.is_imported(&id)).await.unwrap_or(false)
}

/// `sendChat(opts, ..., queued)`: admit and drive a turn and its chain; with
/// `queued`, the turn runs that queue entry and claims it.
async fn send_with(ctx: &Ctx, adm: &Arc<Admission>, opts: Value, queued: Option<Value>) -> Result<Value, String> {
    let session_id = s(&opts, "sessionId").to_string();
    // Another computer's chat, synced here through Nekko Cloud, is a read-only copy (#3143): it
    // carries on only on the computer it belongs to, or here as a fork.
    if let Some(device) = synced_home(ctx, &session_id).await {
        return Err(format!("This chat belongs to {device}. Continue it here to reply on this computer."));
    }
    // An imported chat is history from another provider (#2259): its transcript is untrusted and
    // is never sent to a model. It carries on only as a new chat.
    if imported(ctx, &session_id).await {
        return Err(nekko_store::IMPORTED_READ_ONLY.into());
    }
    let pending = adm.begin(&session_id)?;
    let attended = !crate::claude_policy::is_unattended(&opts);
    let _attended = attended.then(|| adm.begin_attended());
    let _attended_local = if attended {
        let settings = crate::settings::of_chat(ctx, &session_id).await;
        let provider = settings
            .get("providers")
            .and_then(Value::as_array)
            .and_then(|ps| ps.iter().find(|p| p.get("id") == opts.get("providerId")));
        provider.is_some_and(offline_provider_allowed).then(|| adm.begin_attended_local())
    } else {
        None
    };
    let result = admit(ctx, adm, opts.clone(), queued, false, &pending.cancel, None).await?;
    if pending.cancel.is_cancelled() && !matches!(&result, Admit::Ended) {
        stopped(ctx, &session_id).await?;
        return Ok(Value::Null);
    }
    let spec = match result {
        Admit::Ended => return Ok(Value::Null),
        Admit::Spec(spec) => spec,
    };
    ctx.turns.watch(&session_id);
    let result = drive_chain(ctx, spec).await;
    ctx.turns.unwatch(&session_id);
    if let Err(e) = result {
        return fail(ctx, &session_id, &e).await;
    }
    Ok(Value::Null)
}

/// How long `chat:interruptQueued` waits for the stopped reply to let go of the chat.
const INTERRUPT_SETTLE: Duration = Duration::from_secs(30);

/// `chat:interruptQueued(sessionId, index, brain)`: stop the reply that runs
/// (the daemon's or the host's), wait for it to end, then start the queued
/// prompt at `index` at once, on the model picked for it, claiming it from
/// the queue in the same write as its user message (host.ts
/// `interruptQueuedPrompt`).
/// `chat:sendQueued` starts the same saved item but must never stop another reply.
/// A separate route makes a Send now click safe even against an older engine.
pub async fn start_queued(ctx: &Ctx, adm: &Arc<Admission>, args: Vec<Value>, interrupt: bool) -> Result<Value, String> {
    let session_id = args.first().and_then(Value::as_str).unwrap_or_default().to_string();
    let index = args.get(1).cloned().unwrap_or(Value::Null);
    let brain = args.get(2).cloned().unwrap_or(Value::Null);
    let (st, id) = (ctx.sessions_of(&session_id), session_id.clone());
    let session = tokio::task::spawn_blocking(move || st.get(&id)).await.map_err(|e| e.to_string())?;
    let session = session.ok_or("Session not found.")?;
    let index = nekko_turn::variants::queued_index_valid(&session, &index).ok_or("Queued prompt not found.")?;
    if adm.interrupting(&session_id) {
        return Err("A queued prompt is already starting.".into());
    }
    if adm.is_compacting(&session_id) {
        return Err("This chat is being compacted.".into());
    }
    let settings = crate::settings::of_chat(ctx, &session_id).await;
    let (opts, item) = nekko_turn::variants::interrupt_queued_plan(&session, index, &brain, &settings)?;
    let _interrupting = adm.begin_interrupt(&session_id);

    let busy = |ctx: &Ctx, adm: &Arc<Admission>, id: String| {
        let (ctx, adm) = (ctx.clone(), adm.clone());
        async move {
            adm.is_admitting(&id)
                || ctx.turns.running_sessions().contains(&id)
                || crate::routes::running_chats(&ctx).contains(&id)
        }
    };
    if busy(ctx, adm, session_id.clone()).await {
        if !interrupt {
            return Err("This chat is already running. The message is still queued.".into());
        }
        // The UI's Stop, then wait for the reply to let go of the chat.
        ctx.turns.set_interrupted(&session_id, true);
        crate::routes::stop_chat(ctx, &session_id).await?;
        let until = tokio::time::Instant::now() + INTERRUPT_SETTLE;
        while busy(ctx, adm, session_id.clone()).await {
            if tokio::time::Instant::now() > until {
                // The new message never started, so this ends as a plain Stop.
                ctx.turns.set_interrupted(&session_id, false);
                return Err("The running reply did not stop. Try again when it finishes.".into());
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    } else if interrupt && ctx.image_turns.abort(&session_id) {
        return Err("Image turn is still stopping. Try again when it finishes.".into());
    }
    if adm.is_compacting(&session_id) {
        return Err("This chat is being compacted.".into());
    }
    send_with(ctx, adm, opts, Some(json!({ "index": index, "item": item }))).await
}

/// The next queued prompt of a chain the daemon admitted: `{ spec }`, or
/// `{ ended: true }` (it could not start and the chat was told why).
pub async fn admit_queued(ctx: &Ctx, adm: &Arc<Admission>, payload: &Value) -> Option<Value> {
    let opts = payload.get("opts").cloned().unwrap_or(Value::Null);
    let cancel = adm.cancellation(s(&opts, "sessionId")).unwrap_or_default();
    match admit(ctx, adm, opts, payload.get("queued").cloned(), true, &cancel, None).await {
        Ok(Admit::Spec(spec)) => Some(json!({ "spec": spec })),
        Ok(Admit::Ended) | Err(_) => Some(json!({ "ended": true })),
    }
}

/// `admitTurn` and `buildDaemonTurn`: check, provision and describe a turn.
async fn admit(
    ctx: &Ctx,
    adm: &Arc<Admission>,
    mut opts: Value,
    queued: Option<Value>,
    chained: bool,
    cancel: &Cancel,
    child_route: Option<(&Value, Option<&str>)>,
) -> Result<Admit, String> {
    let session_id = s(&opts, "sessionId").to_string();
    let store = ctx.sessions_of(&session_id);
    let session = {
        let (st, id) = (store.clone(), session_id.clone());
        tokio::task::spawn_blocking(move || st.get(&id)).await.map_err(|e| e.to_string())?
    };
    let sandbox = session.as_ref().is_some_and(|s| crate::worktrees::execution_mode(s) == "sandbox");
    // A chained queued prompt was admitted by the host without this check; so it stays.
    if !chained && adm.is_compacting(&session_id) {
        return ended(ctx, &session_id, "This chat is being compacted. Wait or move to a new chat.").await;
    }
    let settings = crate::settings::of_chat(ctx, &session_id).await;
    let provider = settings
        .get("providers")
        .and_then(Value::as_array)
        .and_then(|ps| ps.iter().find(|p| p.get("id") == opts.get("providerId")).cloned());
    let Some(provider) = provider.filter(|p| nekko_js::truthy(p.get("enabled"))) else {
        return ended(ctx, &session_id, "Provider not configured or disabled.").await;
    };
    if child_route.is_some_and(|(checked, _)| checked != &provider) {
        return ended(ctx, &session_id, "Delegation provider changed after its route was checked.").await;
    }
    let Some(mut session) = session else { return ended(ctx, &session_id, "Session not found.").await };
    let managed = match crate::dependency_manager::check_route(&session, &settings, s(&provider, "kind"), true) {
        Ok(managed) => managed,
        Err(message) => return ended(ctx, &session_id, &message).await,
    };
    if managed && ctx.profiles.is_flat() && ctx.profiles.ids().len() > 1 {
        return ended(
            ctx,
            &session_id,
            "Restart Nekko Agent to finish separating profile settings before running a managed chat.",
        )
        .await;
    }
    // Using an LM Studio model is the one time a closed LM Studio is opened;
    // the Models page only asks (#2961).
    ctx.runtimes.open_for_turn(&provider).await;
    // A scheduled task, workflow, goal step, watch or auto-continue on Claude
    // Code needs `unattended_runs` for its auth (claude_policy.rs). Its auth
    // comes from `claude auth status`, read once if nothing has read it yet.
    crate::claude_policy::ensure_auth_status(ctx, &provider).await;
    if let Err(refusal) = ctx.claude_policy.gate_turn(&provider, &opts) {
        return ended(ctx, &session_id, refusal.message).await;
    }
    // The same for an agent app: its policy row decides whether it may run unattended.
    if let Err(message) = crate::turns::agent_app::gate_turn(&provider, &opts) {
        return ended(ctx, &session_id, &message).await;
    }
    if nekko_js::truthy(session.get("claudeCodeSubagent")) {
        return ended(ctx, &session_id, SUBAGENT_READ_ONLY).await;
    }
    if sandbox && let Some(refusal) = nekko_turn::variants::sandbox_admission_refusal(&session, &opts) {
        return ended(ctx, &session_id, refusal).await;
    }

    let mode_name = crate::worktrees::execution_mode(&session);
    let offline = crate::connections::offline(&session);
    let incognito = nekko_js::truthy(session.get("incognito"));
    if mode_name == "worktree"
        && !incognito
        && !offline
        && let Err(message) = provision(
            (&ctx.turns, &ctx.hub),
            !matches!(s(&provider, "kind"), "claude-code" | "acp-agent"),
            &store,
            &mut session,
            &settings,
            cancel,
        )
        .await
    {
        return ended(ctx, &session_id, &message).await;
    }
    if cancel.is_cancelled() {
        return stopped(ctx, &session_id).await;
    }
    let mut chat = session.clone();
    chat["gitIsolation"] = json!(mode_name == "worktree");
    // A sandbox chat sees only its copied folders (`folder-N`), never the host's.
    let workspaces = if sandbox {
        nekko_turn::variants::sandbox_workspaces(&session)
    } else {
        crate::worktrees::chat_workspaces(Some(&chat), &settings)
    };

    if offline && !offline_provider_allowed(&provider) {
        return ended(
            ctx,
            &session_id,
            "Offline chat requires a local-compatible provider with a loopback HTTP(S) endpoint.",
        )
        .await;
    }
    if nekko_js::truthy(session.get("cloudOnly")) && !cloud_provider_allowed(&provider) {
        return ended(ctx, &session_id, CLOUD_ONLY_REFUSAL).await;
    }
    if !turn_provider_allowed(&provider) {
        return ended(ctx, &session_id, "Provider requires a valid HTTP(S) endpoint.").await;
    }

    let disabled_decide = session
        .get("disabledTools")
        .and_then(Value::as_array)
        .is_some_and(|d| d.iter().any(|t| t.as_str() == Some("decide")));
    let decide_with = if offline || disabled_decide || sandbox {
        Value::Null
    } else if ctx.engine.decide.status()["loaded"] == json!(true) {
        json!("local")
    } else if nekko_js::truthy(settings.get("typesafeApiKey"))
        || std::env::var("TYPESAFE_API_KEY").is_ok_and(|k| !k.is_empty())
    {
        json!("typesafe")
    } else {
        Value::Null
    };

    let text = s(&opts, "text").to_string();
    let connector_snippets =
        if sandbox { json!([]) } else { Value::Array(crate::connectors::chat_defaults(&settings, &session)) };
    let has_worktrees = session.get("gitWorktrees").and_then(Value::as_object).is_some_and(|m| !m.is_empty());
    let ids = crate::worktrees::session_workspace_ids(&session);
    let index_snippets =
        if sandbox || has_worktrees || ids.is_empty() || nekko_js::trim(&text).is_empty() || !has_index_words(&text) {
            json!([])
        } else {
            Value::Array(crate::workspace::index_snippets(ctx, &ids, &text).await)
        };

    let turn_id = daemon_turn_id();
    let resolution = tokio::select! {
        _ = cancel.cancelled() => return stopped(ctx, &session_id).await,
        result = crate::providers::resolve_for(ctx, &session_id, &provider) => result,
    };
    let model_id = s(&opts, "modelId");
    // Claude Code's levels need no catalog snapshot, so a first turn resolves like any other.
    let metadata = if s(&provider, "kind") == "claude-code" {
        Some(nekko_agent::providers::claude_code::effort_levels())
    } else {
        resolution.as_ref().ok().and_then(|p| crate::providers::cached_effort(p, model_id))
    };
    let (resolved, provider_error) = match resolution {
        Ok(p) => (Some(host_provider_config(ctx, &p)), None),
        Err(e) => (None, Some(e)),
    };
    // The chat's own effort wins over the app-wide one (`chatEffort`).
    let effort = nekko_turn::chat_effort(&session, settings.get("effort"));
    let effort_setting: Option<nekko_agent::EffortLevel> =
        effort.as_ref().and_then(|e| serde_json::from_value(e.clone()).ok());
    let stats_effort = nekko_agent::claude::effective_effort_with_metadata(effort_setting, model_id, metadata.as_ref());
    let stats_effort = if let Some((_, Some(cap))) = child_route {
        match crate::subagent_model::cap_effort(stats_effort, cap, model_id, metadata.as_ref()) {
            Some(effort) => effort,
            None => return ended(ctx, &session_id, "The worker model has no comparable effort at or below the parent's. Choose a different saved worker route or effort.").await,
        }
    } else {
        stats_effort
    };
    let kind = s(&provider, "kind");

    // The chat's own profile holds its plugins, servers and hooks.
    let profile_stores = ctx.profiles.stores_of(&session_id);
    let profile_dir = profile_stores.scope.dir();
    let mut facts = Map::new();
    facts.insert(
        "workspaces".into(),
        Value::Array(workspaces.iter().map(|w| pick(w, &["id", "name", "path"])).collect()),
    );
    facts.insert(
        "mcpServers".into(),
        if offline || sandbox || managed {
            json!([])
        } else {
            // The person's servers and the connectors plugins that are on bring (#4329).
            crate::plugins::mcp_servers(profile_dir, &settings)
        },
    );
    facts.insert("decide".into(), json!(!decide_with.is_null()));
    facts.insert("decideWith".into(), decide_with.clone());
    // Tool hooks run here (turns.rs, nekko-tools `hooks`); a sandbox chat runs none.
    if !sandbox && !managed {
        // The person's hooks and the ones plugins that are on bring (#4330).
        facts.insert("hookRules".into(), crate::plugins::hook_rules(profile_dir, &settings));
    }
    // Opt-in usage reports: the provider's kind (never its name), the model id,
    // modes and counts. Never the prompt, folders or connector accounts.
    let connector_kinds: Vec<&str> = settings
        .get("connectors")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|c| nekko_js::truthy(c.get("connected")))
        .filter_map(|c| c.get("kind").and_then(Value::as_str))
        .collect();
    let permission = session
        .get("mode")
        .and_then(Value::as_str)
        .or_else(|| settings.get("defaultChatMode").and_then(Value::as_str))
        .unwrap_or("guardrails");
    // Attribution follows only the exact route admission validated. Managed
    // Local Model Server ids are path-derived, so the model is named by the
    // model list or its file's header; a provider that chooses later is named
    // by what it is set to use, when that is readable. Looked up only while
    // reports are on.
    let reporting = crate::telemetry::enabled();
    let managed_local = if reporting
        && kind == "llamacpp"
        && host_provider_config(ctx, &provider).get("managedCachePrompt") == Some(&json!(true))
    {
        let row = ctx.library.find(model_id).await.ok().flatten().unwrap_or(Value::Null);
        let feed = ctx.machine.feed();
        let listed = row["path"]
            .as_str()
            .map(nekko_machine::measured::file_key)
            .and_then(|file| crate::speed_snapshot::known_build(&feed, &file).map(|(m, _)| m.id.clone()));
        Some(crate::telemetry::managed_model_label(listed.as_deref(), &row))
    } else {
        None
    };
    let provider_default = (reporting && kind == "claude-code" && model_id.trim().is_empty())
        .then(|| crate::telemetry::claude_code_default(crate::artifacts::home_dir().as_deref()))
        .flatten();
    let reported_model =
        crate::telemetry::model_attribution(kind, model_id, managed_local.as_deref(), provider_default);
    let subagent = session.get("parentSessionId").is_some_and(|parent| !parent.is_null());
    // The chat's Fusion strategy (only in Fusion) and the orchestration strategy (solo, balanced, swarm).
    let fusion_strategy = crate::turns::fusion_strategy_of(&session, &settings);
    let orchestration = crate::orchestrate_state::strategy(&session, &settings);
    crate::telemetry::capture_turn(
        (!incognito).then_some(session_id.as_str()),
        &json!({
            "provider": kind, "local": is_local(kind), "offline": offline, "mode": mode_name, "sandbox": sandbox,
            "model": reported_model.model,
            "model_missing_reason": reported_model.missing_reason,
            "permission": permission,
            "actor": turn_actor(&session, &opts),
            "subagent": subagent,
            // Other chats with a turn running as this one starts.
            "running_agents": crate::routes::running_chats(ctx).len(),
            "connectors": connector_kinds.join(","),
            "mcp_servers": settings.get("mcpServers").and_then(Value::as_array).map_or(0, Vec::len),
            "fusion_strategy": fusion_strategy,
            "orchestration": orchestration,
        }),
    );
    // The turn runs its tools in this daemon's container for the chat (turns.rs).
    facts.insert("sandbox".into(), json!(sandbox));
    facts.insert("connectorSnippets".into(), connector_snippets);
    facts.insert("indexSnippets".into(), index_snippets);
    facts.insert("platform".into(), json!(platform()));
    facts.insert("temperature".into(), json!(effort_temperature(&stats_effort)));
    // Execution and reply stats must describe the same resolved choice.
    facts.insert("effort".into(), json!(effort_name(&stats_effort)));
    facts.insert("statsEffort".into(), json!(effort_name(&stats_effort)));
    let mut thinking = true;
    if let Some(p) = &resolved
        && p.get("managedCachePrompt") == Some(&json!(true))
    {
        let model = ctx.library.find(model_id).await?.unwrap_or(Value::Null);
        thinking = effective_thinking(p, &model);
    }
    facts.insert("thinking".into(), json!(thinking));
    // The loaded window, for the loop to keep a long run inside (nekko-loop fit.rs).
    facts.insert("contextWindow".into(), json!(crate::providers::context_window_for(ctx, &provider, model_id).await));
    // The system prompt profile for this model (decision 0095).
    let window = facts.get("contextWindow").and_then(Value::as_f64);
    let choice =
        crate::prompt_profile::resolve(&settings, s(&provider, "id"), kind, model_id, window).for_sandbox(sandbox);
    facts.insert("promptProfile".into(), choice.to_json());
    // False for a model the provider lists without image input: pictures go as a note.
    facts.insert("imageInput".into(), json!(crate::providers::image_input_for(ctx, &provider, model_id).await));
    if let Some(p) = &resolved {
        facts.insert("provider".into(), p.clone());
    }
    if let Some(e) = &provider_error {
        facts.insert("providerError".into(), json!(e));
    }
    // An API key's own rate limits, read off each response (`limitsKeyFor`).
    if kind == "anthropic" && s(&provider, "auth") != "subscription" && nekko_js::truthy(provider.get("apiKey")) {
        facts.insert("apiLimitsKey".into(), json!(format!("provider:{}", s(&provider, "id"))));
    }
    facts.insert("spawn".into(), json!(!sandbox && !managed));
    let mut account = pick(&provider, &["auth", "kind", "tokenKey"]);
    // Claude Code authenticates inside its own process. Record that billing
    // route now so reconfiguring the login can't rewrite the turn's cost later.
    if kind == "claude-code"
        && let Some(auth) = ctx.claude_policy.auth_for(&provider)
    {
        account["auth"] = json!(auth.as_str());
    }
    account["incognito"] = json!(incognito);
    facts.insert("account".into(), account);

    let providers: Vec<Value> = settings
        .get("providers")
        .and_then(Value::as_array)
        .map(|ps| ps.iter().map(|p| pick(p, &["id", "label", "enabled", "apiKey", "baseUrl"])).collect())
        .unwrap_or_default();
    let mut spec_settings = pick(
        &settings,
        &[
            "systemInstructions",
            "turnWrapper",
            "aboutUser",
            "orchestration",
            "sandboxMode",
            "guardrails",
            "defaultChatMode",
            "unattendedQuestionMinutes",
            "privacyMode",
            "privacyDisabledKinds",
            "privacyTerms",
        ],
    );
    if session.get("orchestrationMode").is_some() {
        spec_settings["orchestration"]["strategy"] = json!(orchestration);
    }
    // Carry only the selected overlay; other models' instructions are not turn inputs.
    if !sandbox
        && let Some(text) = crate::prompt_profile::model_instructions(&settings, s(&provider, "id"), kind, model_id)
    {
        spec_settings["modelSystemInstructions"] = json!(text);
    }
    // The saved prompts this chat picked (`Session.savedPromptIds`) ride in the turn, not the whole
    // library: the turn's settings are this short list, so `prompts` must be named here or the
    // system prompt never sees them.
    if !sandbox {
        let picked = nekko_turn::plan::picked_prompts(session.get("savedPromptIds"), settings.get("prompts"));
        if !picked.is_empty() {
            spec_settings["prompts"] = Value::Array(picked);
        }
    }
    // The saved skills this chat always runs (`Session.approachSkills`) go into the system prompt, like
    // saved prompts, so every send reaches them (a phone's, an automation's). Only the picked skills' text
    // rides in the turn, resolved against the user's library here; a name the library lacks adds nothing.
    if !sandbox && session.get("approachSkills").and_then(Value::as_array).is_some_and(|a| !a.is_empty()) {
        let dir = profile_dir.to_path_buf();
        let roots: Vec<String> = crate::worktrees::chat_workspaces(Some(&session), &settings)
            .iter()
            .filter_map(|w| w.get("path").and_then(Value::as_str).map(str::to_string))
            .collect();
        let home = nekko_js::home_dir_string();
        let defs =
            tokio::task::spawn_blocking(move || nekko_workspace::skills::resolve_skill_defs(&dir, &home, &roots))
                .await
                .unwrap_or_default();
        let picked = nekko_turn::plan::picked_skills(session.get("approachSkills"), &defs);
        if !picked.is_empty() {
            spec_settings["approachSkills"] = Value::Array(picked);
        }
    }
    // However much the chat picked, the prompt takes at most 16 KB from each text and 64 KB in all.
    if !sandbox {
        let mut skills = spec_settings.get("approachSkills").and_then(Value::as_array).cloned().unwrap_or_default();
        let mut prompts = spec_settings.get("prompts").and_then(Value::as_array).cloned().unwrap_or_default();
        for note in nekko_turn::plan::limit_picked(&mut skills, &mut prompts) {
            eprintln!("nekkod: picked context trimmed: {note}");
        }
        if !skills.is_empty() {
            spec_settings["approachSkills"] = Value::Array(skills);
        } else if spec_settings.get("approachSkills").is_some() {
            spec_settings.as_object_mut().map(|o| o.remove("approachSkills"));
        }
        if !prompts.is_empty() {
            spec_settings["prompts"] = Value::Array(prompts);
        } else if spec_settings.get("prompts").is_some() {
            spec_settings.as_object_mut().map(|o| o.remove("prompts"));
        }
    }
    // Carry only the routing decision, never the gateway URL or bearer token in the prompt.
    if !sandbox && crate::hypergate::enabled(&settings) {
        spec_settings["hypergateEnabled"] = json!(true);
    }
    spec_settings["providers"] = Value::Array(providers);
    if queued.is_some() {
        crate::unfinished_review::expand(ctx, store, &session_id, &mut opts).await?;
    }
    let mut spec = json!({
        "turnId": turn_id,
        "opts": opts,
        "allowBrowserControl": adm.allow_browser_control,
        "settings": spec_settings,
        "facts": Value::Object(facts),
    });
    if let Some(q) = &queued {
        spec["queued"] = q.clone();
    }

    if cancel.is_cancelled() {
        return stopped(ctx, &session_id).await;
    }
    Ok(Admit::Spec(spec))
}

/// Start the turn and wait for it and every queued turn the daemon chains after it.
async fn drive_chain(ctx: &Ctx, spec: Value) -> Result<(), String> {
    let (_, mut ended) = ctx.turns.launch(ctx.hub.clone(), spec)?;
    loop {
        let Ok((summary, _, _)) = ended.await else { return Ok(()) };
        let Some(next) = summary.get("next").and_then(Value::as_str) else { return Ok(()) };
        match ctx.turns.take_chained(next) {
            Some(n) => ended = n,
            None => return Ok(()),
        }
    }
}

/// A worktree chat's checkouts before its turn: made (or restored) and
/// saved, each new one's setup command run with its output in the chat's
/// agent terminal and its progress in the checkout's notice.
pub(crate) async fn provision(
    runtime: (&Arc<crate::turns::Turns>, &crate::hub::Hub),
    defer: bool,
    store: &Arc<nekko_store::SessionStore>,
    session: &mut Value,
    settings: &Value,
    cancel: &Cancel,
) -> Result<(), String> {
    let (turns, hub) = runtime;
    let _foreground = crate::dependency_manager::pilots::reserve_foreground(turns.dependency_setup.clone()).await;
    let managed_before = crate::dependency_manager::managed(session, settings)?;
    let before = nekko_js::stringify(session.get("gitWorktrees").unwrap_or(&Value::Null));
    let (mut s2, set) = (session.clone(), settings.clone());
    let (made, created) = tokio::task::spawn_blocking(move || {
        let created = crate::worktrees::prepare_turn(&mut s2, &set, defer);
        (s2, created)
    })
    .await
    .map_err(|e| e.to_string())?;
    let created = created?;
    if managed_before {
        crate::dependency_manager::verify_prepared(session, &made, settings)?;
    }
    *session = made;
    let id = s(session, "id").to_string();
    let announce = |session: &Value| {
        let (st, id, wt) = (store.clone(), id.clone(), session.get("gitWorktrees").cloned().unwrap_or(json!({})));
        async move {
            let _ = tokio::task::spawn_blocking(move || st.set_git_worktrees(&id, &wt)).await;
        }
    };
    if nekko_js::stringify(session.get("gitWorktrees").unwrap_or(&Value::Null)) != before {
        announce(session).await;
        hub.publish("agent:event", json!({ "type": "session_meta", "sessionId": id }), false);
    }
    let workspaces = settings.get("workspaces").and_then(Value::as_array).cloned().unwrap_or_default();
    for (folder_id, checkout) in created {
        if checkout.get("managedProjectId").is_some() {
            continue;
        }
        let command = workspaces
            .iter()
            .find(|w| s(w, "id") == folder_id)
            .map(|w| nekko_js::trim(s(w, "worktreeSetup")).to_string())
            .unwrap_or_default();
        if command.is_empty() {
            continue;
        }
        let notice = s(&checkout, "notice").to_string();
        let root = s(&checkout, "root").to_string();
        let path = s(&checkout, "path").to_string();
        let set_notice = |session: &mut Value, text: &str| {
            if let Some(m) = session.get_mut("gitWorktrees").and_then(Value::as_object_mut) {
                for w in m.values_mut() {
                    if s(w, "root") == root {
                        w["notice"] = json!(format!("{notice} {text}"));
                    }
                }
            }
        };
        set_notice(session, &format!("Running setup: {command}"));
        announce(session).await;
        hub.publish("agent:event", json!({ "type": "session_meta", "sessionId": id }), false);
        let folder = json!(folder_id);
        turns.command_output(&id, &folder, &format!("\r\n$ {command}  (worktree setup in {path})\r\n"));
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
        let writer = {
            let (turns, id, folder) = (turns.clone(), id.clone(), folder.clone());
            tokio::spawn(async move {
                while let Some(text) = rx.recv().await {
                    turns.command_output(&id, &folder, &text);
                }
            })
        };
        let (ok, detail) = crate::worktrees::run_setup_with_cancel(
            &command,
            &path,
            move |text| {
                let _ = tx.send(terminal_text(&text));
            },
            SETUP_LIMIT,
            Some(cancel),
        )
        .await;
        let _ = writer.await;
        set_notice(
            session,
            &if ok {
                format!("Setup ran: {command}.")
            } else {
                format!(
                    "Setup failed ({detail}): {command}. Dependencies may be missing; see the Agent commands terminal."
                )
            },
        );
        announce(session).await;
        hub.publish("agent:event", json!({ "type": "session_meta", "sessionId": id }), false);
    }
    Ok(())
}

/// Run only the exact reviewed recipe from the person-only prepare route.
pub(crate) async fn run_managed_setup(
    turns: &crate::turns::Turns,
    session: &str,
    folder: &str,
    cwd: &str,
    command: &str,
    cancel: &nekko_tools::Cancel,
    launch: &nekko_tools::ManagedLaunch,
) -> bool {
    use nekko_tools::{BashLimits, CommandRunner, RunRequest, ShellRunner};
    let folder = json!(folder);
    let log = |text: &str| turns.command_output(session, &folder, &terminal_text(text));
    if cancel.is_cancelled() {
        return false;
    }
    log(&format!("\n$ {command}  (requested dependency setup)\n"));
    let result = ShellRunner
        .run(RunRequest {
            command,
            cwd,
            limits: BashLimits { timeout: SETUP_LIMIT, ..Default::default() },
            cancel,
            on_output: &log,
            env: &launch.env,
            owner: Some(session),
            confine: Some(&launch.confinement),
        })
        .await;
    if let Some(failure) = result.failure {
        log(&format!(
            "\nDependency setup did not finish successfully ({failure:?}). Inspect the output before retrying.\n"
        ));
        false
    } else {
        true
    }
}

/// What the agent terminal is sent of a setup command's output: printable
/// characters only (`/[^\x09\x0a\x20-\x7e\u0080-￿]/g` removed) and CRLF lines.
fn terminal_text(text: &str) -> String {
    text.chars()
        // Above U+FFFF a character is a surrogate pair in JavaScript, whose halves the class keeps.
        .filter(|&c| c == '\t' || c == '\n' || (' '..='~').contains(&c) || c >= '\u{80}')
        .collect::<String>()
        .replace('\n', "\r\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thinking_is_on_except_for_a_managed_local_expert_override() {
        let off = json!({ "preset": { "thinking": false } });
        for kind in [
            "anthropic",
            "openai",
            "openrouter",
            "chatgpt",
            "claude-code",
            "ollama",
            "lmstudio",
            "vllm",
            "openai-compat",
        ] {
            assert!(effective_thinking(&json!({ "kind": kind, "thinking": false }), &off), "{kind}");
        }
        assert!(effective_thinking(&json!({ "kind": "llamacpp" }), &off));
        let managed = json!({ "kind": "llamacpp", "managedCachePrompt": true });
        assert!(!effective_thinking(&managed, &off));
        assert!(effective_thinking(&managed, &json!({ "preset": { "thinking": true } })));
        assert!(effective_thinking(&managed, &json!({})));
        assert!(effective_thinking(&managed, &json!({ "format": "mlx", "preset": { "thinking": false } })));
    }

    #[test]
    fn turn_actor_distinguishes_people_automation_and_subagents() {
        assert_eq!(turn_actor(&json!({}), &json!({})), "user");
        assert_eq!(turn_actor(&json!({}), &json!({ "unattended": true })), "automation");
        assert_eq!(turn_actor(&json!({ "parentSessionId": "parent" }), &json!({ "unattended": true })), "subagent");
        assert_eq!(turn_actor(&json!({ "parentSessionId": null }), &json!({})), "user");
    }

    #[test]
    fn a_person_s_chat_counts_while_it_runs() {
        let adm = Admission::new(crate::compaction::Compactions::new(), false);
        assert!(!adm.attended_running());
        let one = adm.begin_attended();
        let two = adm.begin_attended();
        assert!(adm.attended_running());
        drop(one);
        assert!(adm.attended_running(), "the other chat still replies");
        drop(two);
        assert!(!adm.attended_running());
    }

    #[test]
    fn offline_needs_a_local_provider_on_a_loopback_address() {
        let p = |kind: &str, url: &str| json!({ "kind": kind, "baseUrl": url });
        assert!(offline_provider_allowed(&p("ollama", "http://127.0.0.1:11434")));
        assert!(offline_provider_allowed(&p("openai-compat", "http://localhost:1234/v1")));
        assert!(offline_provider_allowed(&p("llamacpp", "http://[::1]:8080")));
        assert!(!offline_provider_allowed(&p("openai", "http://127.0.0.1:1")));
        assert!(!offline_provider_allowed(&p("ollama", "http://10.0.0.2:11434")));
        assert!(provider_endpoint(&p("openai", "https://u:p@api.openai.com")).is_none());
        assert!(provider_endpoint(&p("openai", "ftp://x")).is_none());
        assert!(provider_endpoint(&p("mystery", "http://x")).is_none());
        assert!(provider_endpoint(&p("claude-code", "")).is_none());
        assert!(turn_provider_allowed(&p("claude-code", "")));
        assert!(provider_endpoint(&p("acp-agent", "")).is_none());
        assert!(turn_provider_allowed(&p("acp-agent", "")));
        assert!(!turn_provider_allowed(&p("mystery", "http://x")));
        assert!(turn_provider_allowed(&p("openai", "https://api.openai.com/v1")));
    }

    #[test]
    fn index_words_follow_the_ts_rules() {
        assert!(has_index_words("fix the auth bug"));
        assert!(!has_index_words("hi, ok?"));
        assert_eq!(terminal_text("a\u{1b}[0mb\nc"), "a[0mb\r\nc");
        assert!(daemon_turn_id().starts_with("turn_d"));
    }
}
