//! Whole chat turns the daemon drives (PF14 steps 2 and 3): `chat:turn`.
//!
//! The TS host admits a turn (provider, session, sandbox, worktree setup,
//! offline and endpoint checks), gathers what still needs TS services (MCP
//! tool specs, the decision runner, connector and index snippets, the
//! provider with a fresh subscription token) and hands the daemon a spec
//! (packages/host/src/daemon-turn.ts). From there the turn is the daemon's:
//!
//! - it composes the turn (`nekko-turn`: the tool list and system prompt;
//!   `nekko-context`: guidelines, attached files and memory read from disk);
//! - it puts the user's input in the transcript and writes the chat, every
//!   checkpoint and the end through `nekko-store` (`save_turn`, the port of
//!   `saveTurnSession`), before telling the UI about the step it saved;
//! - it runs the loop (`nekko-loop`) on the Rust providers, the built-in file
//!   and shell tools (`nekko-tools`), `ask_user`, `set_chat_title`,
//!   `complete_session` and an ordinary chat's `update_plan`;
//! - it owns what the turn waits on a person for ([`Pending`]): approvals and
//!   questions are raised to the UI from here and answered here
//!   (`tool:approve`, `chat:answer`, `chat:pending`), so an approval's round
//!   trip never passes through the TS event loop.
//!
//! It runs `fetch_url`, the browser and window capture (`nekko-web`, the
//! in-app browser through the desktop app's bridge) and the background-process
//! tools (`nekko-tools`), `agent_watch` (watches.rs) and a training or goal
//! run's `report_experiment`, `report_artifact` and `update_plan`
//! (nekko-automation `training`) itself, with the tool hooks
//! (`facts.hookRules`), MCP, sub-agents and `decide`.
//!
//! After a turn (step 4) the daemon starts the chat's generated title, runs
//! the TurnEnd hooks and the linked spec, and runs its next queued prompt:
//! admitted here (admission.rs `admit_queued`) and driven as the next turn
//! of the same chain, so `chat:send` answers once the queue is worked through.

#[path = "execution_profile.rs"]
mod execution_profile;
use crate::accounts::{Accounts, TurnAccount};
use crate::chat_client::{ProviderClient, ShieldedClient};
use crate::decide::DecideService;
use crate::hub::Hub;
use crate::mcp::Mcp;
use crate::orchestrate_state::{self, SpawnOutcome};
use nekko_agent::{ProviderConfig, ProviderKind, create_provider};
use nekko_js as js;
use nekko_loop::{Cancel, ReplyOutcome, RunOptions, Steering, ToolRunner};
use nekko_store::SessionStore;
use nekko_tools::{CommandLog, Processes, ToolCall, ToolContext, is_ported};
use nekko_turn as turn;
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::sync::{mpsc, oneshot};

pub mod agent_app;
mod app_control;

/// The built-in tools the daemon runs itself (`nekko-tools`).
const NATIVE: &[&str] = &[
    "read_file",
    "write_file",
    "edit_file",
    "glob",
    "grep",
    "list_dir",
    "bash",
    "start_process",
    "read_process",
    "kill_process",
];

/// Of [`NATIVE`], the background-process tools (`nekko_tools::process`).
const PROCESS_TOOLS: &[&str] = &["start_process", "read_process", "kill_process"];

/// `fetch_url`'s answer when the user turns down a local address.
const LOCAL_FETCH_REFUSED: &str = "Fetch not approved by user: the address is on this computer or the local network.";

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn str_at<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

/// Size and reach of the admitted route, not the chat's home pick, the loaded
/// context window, or the user's prompt profile or Fusion tier override.
fn small_local_model(provider: &Value, model_id: &str) -> bool {
    if !turn::providers::runs_a_local_model(provider) {
        return false;
    }
    // Shared tiers can match the active size (A3B) of a much larger model.
    // Use the total for explicitly sized MoEs, at the shared small/medium cutoff.
    if let Some((total, _)) = nekko_machine::speed::moe_size_from_name(model_id) {
        return total < 14.0;
    }
    let model = json!({"id": model_id});
    if let Some(tier) = nekko_messaging::auto::capability(&model, None) {
        return tier == "small";
    }
    // Gemma 4's E2B/E4B names use effective-size labels, not the plain `4B`
    // form in the tier table. Match the specific variants, not Gemma as a family.
    let lower = model_id.to_ascii_lowercase();
    let mut parts = lower.split(|c: char| !c.is_ascii_alphanumeric()).filter(|p| !p.is_empty()).peekable();
    while let Some(part) = parts.next() {
        let gemma4 = part == "gemma4" || (part == "gemma" && parts.next_if_eq(&"4").is_some());
        if gemma4 && matches!(parts.peek(), Some(&("e2b" | "e4b"))) {
            return true;
        }
    }
    false
}

/// Claude's permission-prompt contract expects answers keyed by the original
/// question text, not Nekko's question IDs. A skipped or stopped question must
/// be denied rather than letting Claude choose on the user's behalf.
fn claude_question_decision(input: &Value, request: &Value, answers: &Value) -> Value {
    let Some(given) = answers.as_array().filter(|a| !a.is_empty()) else {
        return json!({ "behavior": "deny", "message": "The user did not answer this question. Do not treat an option as selected." });
    };
    let mut by_text = Map::new();
    for question in request.get("questions").and_then(Value::as_array).into_iter().flatten() {
        let id = str_at(question, "id").unwrap_or_default();
        let text = str_at(question, "question").unwrap_or_default();
        let Some(answer) = given.iter().find(|a| str_at(a, "questionId") == Some(id)) else {
            return json!({ "behavior": "deny", "message": "The user did not answer every question." });
        };
        let labels: Vec<String> = answer
            .get("labels")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect();
        let note = str_at(answer, "note").unwrap_or_default().trim();
        let choice = if labels.is_empty() {
            note.to_string()
        } else if note.is_empty() {
            labels.join(", ")
        } else {
            format!("{} — {}", labels.join(", "), note)
        };
        if choice.is_empty() {
            return json!({ "behavior": "deny", "message": "The user did not answer every question." });
        }
        by_text.insert(text.into(), json!(choice));
    }
    let mut updated = input.clone();
    if let Some(obj) = updated.as_object_mut() {
        obj.insert("answers".into(), Value::Object(by_text));
    }
    json!({ "behavior": "allow", "updatedInput": updated })
}

/// What every session's running turn is waiting on a person for, and the
/// turns parked on it. The board asks on mount (`chat:pending`), so the
/// question lives here until it is answered, as `pendingBySession` did in TS.
#[derive(Default)]
pub struct Pending {
    inner: Mutex<PendingInner>,
}

#[derive(Default)]
struct PendingInner {
    /// `PendingInput` by session, in the order sessions started waiting.
    by_session: Map<String, Value>,
    /// Every waiter, including requests hidden by the single visible request
    /// per kind. Its payload restores the visible map when a newer one resolves.
    approvals: HashMap<String, (String, oneshot::Sender<bool>, Value)>,
    questions: HashMap<String, (String, oneshot::Sender<Value>, Value)>,
    /// `request_secret` calls (#2594): the request shows only the name; the
    /// waiter hears whether the user gave it, never the value.
    secrets: HashMap<String, (String, oneshot::Sender<bool>, Value)>,
    /// Who answered each approval (`{ via, device? }`), for the chat's audit
    /// trail; taken by the waiting turn.
    answered_by: HashMap<String, Value>,
    /// Chats another program started (`apiCreated`): their entries say so.
    api_runs: HashSet<String>,
}

impl PendingInner {
    /// `setPending(sessionId, { [key]: value })`.
    fn set(&mut self, session_id: &str, key: &str, value: Option<Value>) {
        let mut entry = match self.by_session.get(session_id) {
            Some(Value::Object(m)) => m.clone(),
            _ => {
                let mut m = Map::new();
                m.insert("sessionId".into(), json!(session_id));
                if self.api_runs.contains(session_id) {
                    m.insert("apiCreated".into(), json!(true));
                }
                m
            }
        };
        match value {
            Some(v) => {
                entry.insert(key.into(), v);
            }
            None => {
                entry.shift_remove(key);
            }
        }
        if entry.contains_key("approval") || entry.contains_key("question") || entry.contains_key("secret") {
            self.by_session.insert(session_id.into(), Value::Object(entry));
        } else {
            self.by_session.shift_remove(session_id);
        }
    }
}

impl Pending {
    fn mark_api_run(&self, session_id: &str, api_run: bool) {
        let mut p = lock(&self.inner);
        if api_run {
            p.api_runs.insert(session_id.into());
        } else {
            p.api_runs.remove(session_id);
        }
    }

    fn park_approval(&self, session_id: &str, call: &Value, reason: &str, severity: &Value) -> oneshot::Receiver<bool> {
        self.park_detailed_approval(session_id, call, reason, severity, None)
    }

    /// [`Self::park_approval`] for a prompt with a card of its own (`webTask`,
    /// `systemPermission`): `detail` says what it is about under that name, so
    /// a client that reconnects can still draw it.
    fn park_detailed_approval(
        &self,
        session_id: &str,
        call: &Value,
        reason: &str,
        severity: &Value,
        detail: Option<(&'static str, &Value)>,
    ) -> oneshot::Receiver<bool> {
        let (tx, rx) = oneshot::channel();
        let mut p = lock(&self.inner);
        let id = str_at(call, "id").unwrap_or_default().to_string();
        let mut approval =
            json!({ "call": call, "reason": reason, "severity": severity, "requestedAt": nekko_js::now_ms() });
        if let Some((about, detail)) = detail {
            approval[about] = detail.clone();
        }
        p.approvals.insert(id, (session_id.into(), tx, approval.clone()));
        p.set(session_id, "approval", Some(approval));
        rx
    }

    fn park_question(&self, session_id: &str, request: &Value) -> oneshot::Receiver<Value> {
        let (tx, rx) = oneshot::channel();
        let mut p = lock(&self.inner);
        let id = str_at(request, "callId").unwrap_or_default().to_string();
        p.questions.insert(id, (session_id.into(), tx, request.clone()));
        p.set(session_id, "question", Some(request.clone()));
        rx
    }

    /// Whether a turn here waits on approval `call_id` of the session.
    pub fn is_waiting(&self, session_id: &str, call_id: &str) -> bool {
        lock(&self.inner).approvals.get(call_id).is_some_and(|(sid, _, _)| sid == session_id)
    }

    /// `resolveApproval`: false when no turn here waits on that call.
    pub fn approve(&self, session_id: &str, call_id: &str, approved: bool) -> bool {
        self.approve_by(session_id, call_id, approved, json!({ "via": "this computer" }))
    }

    /// [`Self::approve`], saying who answered (`{ via, device? }`).
    pub fn approve_by(&self, session_id: &str, call_id: &str, approved: bool, by: Value) -> bool {
        let mut p = lock(&self.inner);
        if p.approvals.get(call_id).is_none_or(|(sid, _, _)| sid != session_id) {
            return false;
        }
        let Some((_, tx, _)) = p.approvals.remove(call_id) else { return false };
        p.answered_by.insert(call_id.to_string(), by);
        let _ = tx.send(approved);
        let current = p.by_session.get(session_id).and_then(|e| e.get("approval")).and_then(|a| a.get("call"));
        if current.and_then(|c| str_at(c, "id")) == Some(call_id) {
            // The newest displayed request may have hidden another waiter.
            // Keep chat:pending complete until every request has resolved.
            let remaining = p.approvals.values().find(|(sid, _, _)| sid == session_id).map(|(_, _, v)| v.clone());
            p.set(session_id, "approval", remaining);
        }
        true
    }

    /// Who answered approval `call_id`, once.
    fn take_answered_by(&self, call_id: &str) -> Option<Value> {
        lock(&self.inner).answered_by.remove(call_id)
    }

    /// `resolveQuestion`: false when no turn here waits on that question.
    pub fn answer(&self, session_id: &str, call_id: &str, answers: Value) -> bool {
        let mut p = lock(&self.inner);
        if p.questions.get(call_id).is_none_or(|(sid, _, _)| sid != session_id) {
            return false;
        }
        let Some((_, tx, _)) = p.questions.remove(call_id) else { return false };
        let current = p.by_session.get(session_id).and_then(|e| e.get("question"));
        if current.and_then(|q| str_at(q, "callId")) == Some(call_id) {
            let remaining = p.questions.values().find(|(sid, _, _)| sid == session_id).map(|(_, _, v)| v.clone());
            p.set(session_id, "question", remaining);
        }
        let _ = tx.send(answers);
        true
    }

    fn park_secret(&self, session_id: &str, request: &Value) -> oneshot::Receiver<bool> {
        let (tx, rx) = oneshot::channel();
        let mut p = lock(&self.inner);
        let id = str_at(request, "callId").unwrap_or_default().to_string();
        p.secrets.insert(id, (session_id.into(), tx, request.clone()));
        p.set(session_id, "secret", Some(request.clone()));
        rx
    }

    /// The variable a waiting `request_secret` call asked for, if a turn of
    /// `session_id` waits on `call_id`.
    pub fn secret_name(&self, session_id: &str, call_id: &str) -> Option<String> {
        let p = lock(&self.inner);
        let (sid, _, request) = p.secrets.get(call_id)?;
        (sid == session_id).then(|| str_at(request, "name").unwrap_or_default().to_string())
    }

    /// Resolve a waiting `request_secret` call: `provided` once the value is
    /// in the chat's secrets, false when the user skipped it. False when no
    /// turn here waits on that call.
    pub fn resolve_secret(&self, session_id: &str, call_id: &str, provided: bool) -> bool {
        let mut p = lock(&self.inner);
        if p.secrets.get(call_id).is_none_or(|(sid, _, _)| sid != session_id) {
            return false;
        }
        let Some((_, tx, _)) = p.secrets.remove(call_id) else { return false };
        let current = p.by_session.get(session_id).and_then(|e| e.get("secret"));
        if current.and_then(|q| str_at(q, "callId")) == Some(call_id) {
            let remaining = p.secrets.values().find(|(sid, _, _)| sid == session_id).map(|(_, _, v)| v.clone());
            p.set(session_id, "secret", remaining);
        }
        let _ = tx.send(provided);
        true
    }

    /// `releasePending`: nothing a stopped or finished turn waited on can still
    /// be answered, so every waiter of the session hears no.
    pub fn release(&self, session_id: &str) {
        let mut p = lock(&self.inner);
        let secrets: Vec<String> =
            p.secrets.iter().filter(|(_, (s, _, _))| s == session_id).map(|(k, _)| k.clone()).collect();
        for id in secrets {
            if let Some((_, tx, _)) = p.secrets.remove(&id) {
                let _ = tx.send(false);
            }
        }
        let approvals: Vec<String> =
            p.approvals.iter().filter(|(_, (s, _, _))| s == session_id).map(|(k, _)| k.clone()).collect();
        for id in approvals {
            if let Some((_, tx, _)) = p.approvals.remove(&id) {
                let _ = tx.send(false);
            }
        }
        let questions: Vec<String> =
            p.questions.iter().filter(|(_, (s, _, _))| s == session_id).map(|(k, _)| k.clone()).collect();
        for id in questions {
            if let Some((_, tx, _)) = p.questions.remove(&id) {
                let _ = tx.send(json!([]));
            }
        }
        p.by_session.shift_remove(session_id);
    }

    /// `getPendingInput`.
    pub fn snapshot(&self) -> Value {
        Value::Object(lock(&self.inner).by_session.clone())
    }
}

/// What reaches the turn's forwarder, in order.
enum Out {
    /// A loop event, with the transcript at a checkpoint.
    Loop(Value, Option<Vec<Value>>),
    /// An event of the turn's own (an approval, a question, `session_meta`).
    Event(Value),
    /// The loop has ended: nothing more for the forwarder.
    End,
    /// The daemon is stopping: save the reply as far as it got, answer, and
    /// take nothing more.
    Cut(oneshot::Sender<()>),
}

/// What the reply has streamed since the newest checkpoint: only the engine's
/// loop holds it, and a daemon that is stopping does not wait for that.
#[derive(Default)]
struct Unsaved {
    text: String,
    reasoning: String,
}

impl Unsaved {
    fn note(&mut self, session_id: &str, e: &Value) {
        if str_at(e, "sessionId").is_some_and(|id| id != session_id) {
            return;
        }
        let delta = str_at(e, "delta").unwrap_or_default();
        match str_at(e, "type") {
            Some("text") => self.text.push_str(delta),
            Some("reasoning") => self.reasoning.push_str(delta),
            // Saved with the transcript, or dropped for another try.
            Some("step" | "steered" | "done" | "error" | "retry") => *self = Self::default(),
            _ => {}
        }
    }

    /// The reply as a stopped one is kept (`end_interrupted`, nekko-loop).
    fn message(&self) -> Option<Value> {
        let (text, reasoning) = (js::trim(&self.text), js::trim(&self.reasoning));
        if text.is_empty() && reasoning.is_empty() {
            return None;
        }
        let mut m = Turns::steering_message(&match text {
            "" => nekko_loop::INTERRUPTED_NOTE.to_string(),
            text => format!("{text}\n\n{}", nekko_loop::INTERRUPTED_NOTE),
        });
        m["role"] = json!("assistant");
        if !reasoning.is_empty() {
            m["reasoning"] = json!(reasoning);
        }
        m["interrupted"] = json!(true);
        Some(m)
    }
}

/// Billing identity captured by admission for the actual route.
fn turn_subscription_key(spec: &Value) -> Option<String> {
    let account = spec.pointer("/facts/account")?;
    if str_at(account, "auth") != Some("subscription") || account["incognito"] == true {
        return None;
    }
    if str_at(account, "kind") == Some("claude-code") {
        let provider = spec.pointer("/opts/providerId")?.as_str()?;
        return Some(format!("claude-code:{provider}"));
    }
    str_at(account, "tokenKey").filter(|k| !k.is_empty()).map(str::to_owned)
}

fn subscription_chat_counts<'a>(
    turns: impl Iterator<Item = (&'a str, &'a str)>,
    exclude: &str,
) -> HashMap<String, usize> {
    let mut seen = HashSet::new();
    let mut counts = HashMap::new();
    for (chat, key) in turns {
        if chat != exclude && seen.insert((chat, key)) {
            *counts.entry(key.to_owned()).or_default() += 1;
        }
    }
    counts
}

/// A running turn, as the routes that reach into it see it.
struct Shared {
    local_frame: Option<String>,
    turn_photo: Option<String>,
    admitted: bool,
    session_id: String,
    /// Why the person said no to a web task's prompt, by call id, until the
    /// tool that asked reads it.
    decline_reasons: Mutex<HashMap<String, String>>,
    /// Opaque sign-in reference of the actual route, not the chat’s home provider.
    subscription_key: Option<String>,
    /// The stores of the chat's profile, found once when the turn starts.
    stores: Arc<crate::profiles::ProfileStores>,
    cancel: Cancel,
    /// A new user message is what stopped the turn, so its end is no failure.
    interrupted: Arc<std::sync::atomic::AtomicBool>,
    /// The daemon's stop saved the reply as far as it got ([`Out::Cut`]).
    cut: Arc<std::sync::atomic::AtomicBool>,
    steering: Steering,
    events: mpsc::UnboundedSender<Out>,
    /// The transcript at the newest checkpoint the forwarder has not saved yet.
    /// One slot, not one copy per event: each checkpoint used to queue a deep
    /// copy of the whole transcript (tens of MB in a long chat) on the
    /// unbounded channel, and quick tools queued them faster than the
    /// forwarder saved, which is how nekkod ran out of memory (2026-11-09).
    /// A later transcript holds everything an earlier one did, so saving only
    /// the newest loses nothing.
    latest: Arc<Mutex<Option<Vec<Value>>>>,
    /// `settings.defaultChatMode`, for the live policy check on each approval.
    default_mode: Option<String>,
    /// The message of the last `error` event the turn sent, for a parent that
    /// drives it as a sub-agent (the TS route reads it off the events).
    last_error: Arc<Mutex<Option<String>>>,
    /// Reply evidence for an admitted Orchestrate worker, not a public turn field.
    worker_reply: Mutex<Option<ReplyOutcome>>,
    /// A workflow run's chat (`unattended`): nobody is there to answer.
    unattended: Unattended,
    /// A chat another program started through the API server (`apiCreated`):
    /// the apps do not list it, so its waits say so (`emit`).
    api_run: std::sync::atomic::AtomicBool,
    /// The turn is under way: a Claude Agent turn only once it has the
    /// chat's Claude Code child (it may wait for a wake-up turn to end), so
    /// a permission prompt goes to the turn that is reading that child.
    active: std::sync::atomic::AtomicBool,
    turn_id: String,
    /// The data folder the chat's audit trail is written in; `None` until the
    /// chat is loaded, and for an incognito chat.
    audit_to: Mutex<Option<PathBuf>>,
    /// Where the chat is in the agent loop (`nekko_store::loop_phase`), as the
    /// forwarder last saw it, for `chat:activity`.
    phase: Arc<Mutex<Option<&'static str>>>,
}

/// What an unattended turn tracks: its tool access (`toolAccess`,
/// `allowedTools`, read when the turn loads its chat), the calls its
/// allowlist runs without asking, and the reason each denied call was given.
#[derive(Default)]
struct Unattended {
    on: std::sync::atomic::AtomicBool,
    policy: Mutex<Value>,
    auto: Mutex<HashSet<String>>,
    denied: Mutex<HashMap<String, String>>,
}

impl Unattended {
    fn is_on(&self) -> bool {
        self.on.load(std::sync::atomic::Ordering::Relaxed)
    }
}

/// How a launched turn ended: summary, last error, and scoped reply evidence.
pub(crate) type Ended = oneshot::Receiver<(Value, Option<String>, Option<ReplyOutcome>)>;

/// Note an `error` event's message.
/// Mark the chat's saved interruption for connectivity_resume.rs. Turning the
/// setting off later still stops it, since it is read again then.
async fn mark_auto_continue(store: &Arc<SessionStore>, session: &Arc<Mutex<Value>>, incognito: bool) {
    if let Some(failure) = lock(session).get_mut("turnFailure").and_then(Value::as_object_mut) {
        failure.insert("autoContinue".into(), json!(true));
    }
    persist(store, session, incognito).await;
}

/// Whether the chat's transcript ends on a reply the internet cut off: its
/// saved failure is the connectivity loss and nothing came after it.
pub(crate) fn lost_reply_ends(session: &serde_json::Map<String, Value>) -> bool {
    let Some(failure) = session.get("turnFailure") else { return false };
    let last = session.get("messages").and_then(Value::as_array).and_then(|m| m.last()).and_then(|m| m.get("id"));
    let after = failure.get("afterMessageId");
    str_at(failure, "message") == Some(crate::connectivity::LOST) && (after.is_none_or(Value::is_null) || after == last)
}

/// Why an agent app's Continue tells it to carry on rather than sending the
/// prompt again: its own session already holds the prompt and the tools that ran.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum CarryOn {
    /// The internet cut the reply off.
    Lost,
    /// The user stopped the reply. Only when the app's session is the one that
    /// was stopped: another one (a new account, a new app) has not seen the prompt.
    Stopped,
}

impl CarryOn {
    /// How the chat's last reply ended, for a Continue on `provider`.
    fn of(session: &serde_json::Map<String, Value>, provider: Option<&str>) -> Option<Self> {
        if lost_reply_ends(session) {
            return Some(Self::Lost);
        }
        let failure = session.get("turnFailure")?;
        let last = session.get("messages")?.as_array()?.last()?;
        // Stopped before the reply said or did anything, the prompt may not have reached the app.
        (str_at(failure, "message") == Some("Stopped")
            && failure.get("afterMessageId") == last.get("id")
            && str_at(last, "role") != Some("user")
            && provider.is_some()
            && str_at(failure, "providerId") == provider)
            .then_some(Self::Stopped)
    }

    /// What the app is sent in place of the prompt; `None` sends the prompt.
    /// `held`: the app's session is the one the reply ran in.
    fn message(self, held: bool) -> Option<&'static str> {
        match self {
            Self::Lost => Some(CONTINUE_AFTER_LOST),
            Self::Stopped => held.then_some(CONTINUE_AFTER_STOP),
        }
    }
}

/// What the chat says where a new user message cut a reply off.
const INTERRUPTED_BY_MESSAGE: &str = "*Interrupted by a new message.*";

/// Log in the transcript that a new message cut the reply off: on the partial
/// reply in place of its "resume to carry on" note, else as a line of its own.
fn note_interrupted(messages: &mut Vec<Value>) {
    if let Some(last) = messages.last_mut().filter(|m| str_at(m, "role") == Some("assistant"))
        && js::truthy(last.get("interrupted"))
    {
        let text = str_at(last, "content").unwrap_or_default();
        let kept = js::trim(text.strip_suffix(nekko_loop::INTERRUPTED_NOTE).unwrap_or(text));
        last["content"] = json!(js::trim(&format!("{kept}\n\n{INTERRUPTED_BY_MESSAGE}")));
        return;
    }
    let mut note = Turns::steering_message(INTERRUPTED_BY_MESSAGE);
    note["role"] = json!("assistant");
    note["interrupted"] = json!(true);
    messages.push(note);
}

fn note_error(slot: &Mutex<Option<String>>, event: &Value) {
    if str_at(event, "type") == Some("error") {
        *lock(slot) = Some(event.get("message").map(js::display).unwrap_or_default());
    }
}

impl Shared {
    fn emit(&self, mut event: Value) {
        if self.api_run.load(std::sync::atomic::Ordering::Relaxed)
            && matches!(str_at(&event, "type"), Some("tool_approval_required" | "question" | "secret_request"))
        {
            event["apiCreated"] = json!(true);
        }
        let _ = self.events.send(Out::Event(event));
    }

    /// One event in the chat's audit trail (crate::audit), with this turn's id.
    fn audit(&self, mut event: Value) {
        let Some(dir) = lock(&self.audit_to).clone() else { return };
        if let Some(o) = event.as_object_mut() {
            o.insert("turnId".into(), json!(self.turn_id));
        }
        crate::audit::record(&dir, &self.session_id, event);
    }
}

/// A title attempt owns its session until its future completes or is dropped.
#[derive(Default)]
struct TitleFlights(Arc<Mutex<HashSet<String>>>);

struct TitleFlight {
    flights: Arc<Mutex<HashSet<String>>>,
    session_id: String,
}

impl TitleFlights {
    fn claim(&self, session_id: &str) -> Option<TitleFlight> {
        if !lock(&self.0).insert(session_id.to_string()) {
            return None;
        }
        Some(TitleFlight { flights: self.0.clone(), session_id: session_id.to_string() })
    }
}

impl Drop for TitleFlight {
    fn drop(&mut self) {
        lock(&self.flights).remove(&self.session_id);
    }
}

pub struct Turns {
    connectivity: Arc<crate::connectivity::Connectivity>,
    title_flights: TitleFlights,
    /// The profiles: each turn runs in its chat's, and reads and writes that
    /// profile's chats, pictures, audit trail, memory, settings, usage, command
    /// log, watches and MCP servers (`Shared::stores`), never another's.
    profiles: Arc<crate::profiles::Profiles>,
    claude_policy: Option<Arc<crate::claude_policy::ClaudePolicyStore>>,
    /// The resident decision model (decide.rs): the `decide` tool's local
    /// provider runs here.
    decide: Arc<DecideService>,
    /// Background processes the agent started (`start_process`); they
    /// outlive the turn and die with the chat's Stop or the daemon.
    pub processes: Arc<Processes>,
    pub(crate) dependency_setup: Arc<crate::dependency_manager::SetupStates>,
    /// The desktop app's bridge to its in-app browser and window capturer
    /// (absent outside the desktop app), and the chats' browser sessions.
    bridge: Option<Arc<nekko_web::browser::HttpBridge>>,
    pub browsers: Arc<nekko_web::browser::Browsers>,
    /// Sandbox chats' containers (sandbox.rs): a sandbox turn's tools run there.
    pub sandboxes: Arc<crate::sandbox::Sandboxes>,
    /// Claude Agent chats' Claude Code children (harness.rs).
    pub harness: Arc<crate::harness::Harness>,
    /// Agent-app chats' app processes (turns/agent_app.rs).
    pub agent_apps: Arc<agent_app::AgentApps>,
    running: Mutex<HashMap<String, Arc<Shared>>>,
    /// The last Claude Agent turn's spec and hub by chat, for the turn a
    /// wake-up of its Claude Code child starts ([`Turns::wake`]).
    wakes: Mutex<HashMap<String, (Value, Hub)>>,
    pub pending: Pending,
    /// The secrets users gave chats through their secret box (#2594), in memory only.
    pub secrets: crate::chat_secrets::ChatSecrets,
    /// Commands people run from a secure run card, with values in memory only.
    pub secure_runs: crate::secure_run::SecureRuns,
    /// How each queued turn the daemon started as the next of a chain ends,
    /// for a `chat:send` the daemon admitted, which waits for the whole chain.
    chained: Mutex<HashMap<String, Ended>>,
    /// The chats whose chain a `chat:send` here is waiting on.
    watched: Mutex<HashMap<String, usize>>,
    /// Set once at startup when the daemon admits `chat:send`.
    preparer: OnceLock<Preparer>,
    /// The gates background turns on a local model step aside by (background.rs).
    background: OnceLock<Arc<crate::background::Background>>,
    /// The router (`routes::route`), for a tool that asks another service
    /// (`delegation_targets` lists a provider's models).
    dispatch: OnceLock<crate::automation::Dispatcher>,
    /// The router for one chat's agent, bound to that chat's profile.
    agent_dispatch: OnceLock<AgentDispatcher>,
    /// The model server, for the picture tools (media_tools.rs).
    media: Option<Arc<crate::model_server::Server>>,
    /// The model downloads, for a photo whose model is still getting its projector.
    downloads: Option<Arc<crate::downloads::ModelDownloads>>,
    /// Live control queues for each Claude Code child (stop_task / background_tasks
    /// from the UI). Weak references: when the child dies the Arc drops and the
    /// entry is pruned on next access.
    control_queues: Mutex<HashMap<String, std::sync::Weak<nekko_harness::Controls>>>,
    /// What each chat may reach beyond its folders, by session id, kept until
    /// the daemon restarts: the outside paths the user approved, and whether
    /// the user allowed all for the chat (see `nekko_tools::ChatAccess`).
    chat_access: Mutex<HashMap<String, nekko_tools::SharedChatAccess>>,
}

/// The router as chat `chat`'s agent reaches it (main.rs): bound to the chat's profile.
pub type AgentDispatcher = Arc<dyn Fn(&str) -> crate::automation::Dispatcher + Send + Sync>;

/// Admits the next queued prompt of a chain the daemon admitted itself
/// (admission.rs `admit_queued`): the `turn:prepare` reply, or `None` when the
/// host must answer it.
pub type Preparer = Arc<dyn Fn(Value) -> Pin<Box<dyn Future<Output = Option<Value>> + Send>> + Send + Sync>;

static STEER_SEQ: AtomicU64 = AtomicU64::new(0);

/// How long a permission prompt from Claude Code waits for the turn that
/// reads its child to get under way.
const WAKE_WAIT: Duration = Duration::from_secs(15);

impl Turns {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        profiles: Arc<crate::profiles::Profiles>,
        decide: Arc<DecideService>,
        sandboxes: Arc<crate::sandbox::Sandboxes>,
    ) -> Self {
        let harness = crate::harness::Harness::with_plan_usage(profiles.active_stores().1.scope.dir());
        Self {
            connectivity: crate::connectivity::Connectivity::new(),
            title_flights: TitleFlights::default(),
            profiles,
            claude_policy: None,
            decide,
            processes: Processes::new(),
            dependency_setup: Arc::default(),
            bridge: None,
            browsers: nekko_web::browser::Browsers::new(),
            sandboxes,
            harness,
            agent_apps: agent_app::AgentApps::new(),
            running: Mutex::default(),
            wakes: Mutex::default(),
            pending: Pending::default(),
            secrets: crate::chat_secrets::ChatSecrets::default(),
            secure_runs: crate::secure_run::SecureRuns::default(),
            chained: Mutex::default(),
            watched: Mutex::default(),
            preparer: OnceLock::new(),
            background: OnceLock::new(),
            dispatch: OnceLock::new(),
            agent_dispatch: OnceLock::new(),
            media: None,
            downloads: None,
            control_queues: Mutex::default(),
            chat_access: Mutex::default(),
        }
    }

    pub fn with_claude_policy(mut self, policy: Arc<crate::claude_policy::ClaudePolicyStore>) -> Self {
        self.claude_policy = Some(policy);
        self
    }

    /// The chat's access beyond its folders. Every turn of the chat shares it,
    /// and no other chat does.
    pub fn chat_access(&self, session_id: &str) -> nekko_tools::SharedChatAccess {
        lock(&self.chat_access).entry(session_id.to_string()).or_default().clone()
    }

    /// "Allow all this session": outside paths in this chat run without asking.
    pub fn allow_outside_folders(&self, session_id: &str) {
        let access = self.chat_access(session_id);
        lock(&access).open = true;
    }

    /// `background:state`: how many background turns run, and how many are paused.
    pub fn background_state(&self) -> Value {
        self.background.get().map_or_else(|| json!({ "running": 0, "paused": 0, "reason": null }), |b| b.state())
    }

    /// Who decides when background turns step aside, set once the context exists.
    pub fn set_background(&self, b: Arc<crate::background::Background>) {
        let _ = self.background.set(b);
    }

    /// The router, set once the context exists.
    pub fn set_dispatcher(&self, d: crate::automation::Dispatcher) {
        let _ = self.dispatch.set(d);
    }

    /// The router as a chat's agent reaches it, set once the context exists.
    pub fn set_agent_dispatcher(&self, d: AgentDispatcher) {
        let _ = self.agent_dispatch.set(d);
    }

    /// The router for chat `chat`'s agent (and its sub-agents): its calls act
    /// in the chat's profile only (`Caller::Agent`, routes/callers.rs).
    /// `None` before the context exists.
    pub fn dispatch_for(&self, chat: &str) -> Option<crate::automation::Dispatcher> {
        self.agent_dispatch.get().map(|d| d(chat))
    }

    /// Who admits the queued prompts of chains the daemon admitted.
    pub fn set_preparer(&self, preparer: Preparer) {
        let _ = self.preparer.set(preparer);
    }

    /// The desktop bridge (`config.browserBridge`).
    /// The model server, so a chat's agent can make pictures with its local models.
    pub fn with_media(mut self, server: Arc<crate::model_server::Server>) -> Self {
        self.media = Some(server);
        self
    }

    pub fn with_downloads(mut self, downloads: Arc<crate::downloads::ModelDownloads>) -> Self {
        self.downloads = Some(downloads);
        self
    }

    pub fn with_bridge(mut self, bridge: Option<(String, String)>) -> Self {
        self.bridge = bridge.map(|(url, token)| Arc::new(nekko_web::browser::HttpBridge::new(url, token)));
        self
    }

    /// A line of a chat's command output, in its agent log.
    pub fn command_output(&self, session_id: &str, workspace_id: &Value, text: &str) {
        self.profiles.stores_of(session_id).agent_logs.append(session_id, workspace_id.as_str(), text);
    }

    /// The session's turn here: the one under way, else one waiting to start.
    fn by_session(&self, session_id: &str) -> Option<Arc<Shared>> {
        let running = lock(&self.running);
        let mut waiting = None;
        for s in running.values().filter(|s| s.session_id == session_id) {
            if s.active.load(Ordering::SeqCst) {
                return Some(s.clone());
            }
            waiting.get_or_insert_with(|| s.clone());
        }
        waiting
    }

    /// The session's turn that is under way, if any.
    fn active_by_session(&self, session_id: &str) -> Option<Arc<Shared>> {
        self.by_session(session_id).filter(|s| s.active.load(Ordering::SeqCst))
    }

    /// Keep how a chat's queued turns end while a `chat:send` waits on its chain.
    pub(crate) fn watch(&self, session_id: &str) {
        *lock(&self.watched).entry(session_id.to_string()).or_default() += 1;
    }

    pub(crate) fn unwatch(&self, session_id: &str) {
        let mut w = lock(&self.watched);
        if let Some(n) = w.get_mut(session_id) {
            *n -= 1;
            if *n == 0 {
                w.remove(session_id);
            }
        }
    }

    /// How the queued turn started as `turn_id` ends, once (see `chained`).
    pub(crate) fn take_chained(&self, turn_id: &str) -> Option<Ended> {
        lock(&self.chained).remove(turn_id)
    }

    fn report_claude_usage(
        &self,
        hub: &Hub,
        provider: &Value,
        account: Option<&str>,
        model: Option<&str>,
        event: &Value,
    ) {
        let Some(id) = str_at(provider, "id") else { return };
        let Some(policy) = &self.claude_policy else { return };
        if policy.usage_account(provider).as_deref() != account
            || !matches!(policy.plan_usage(provider, Some(Value::Null)), crate::claude_policy::PlanUsage::Observed(_))
        {
            return;
        }
        self.harness.note_plan_usage(id, account, model, event, |limits| {
            hub.publish("limits:updated", json!({ "tokenKey": format!("claude-code:{id}"), "limits": limits }), false);
        });
    }

    /// Watch a chat's Claude Code child until the next turn takes it, and
    /// make what it starts on its own meanwhile a turn ([`Turns::wake`]).
    fn watch_idle(self: &Arc<Self>, session_id: &str) {
        let (me, id) = (self.clone(), session_id.to_string());
        tokio::spawn(async move {
            if me.harness.idle(&id).await == crate::harness::Idle::Woke {
                me.wake(&id);
            }
        });
    }

    /// `turn:alive`: whether this turn is still being driven here.
    pub fn is_running(&self, turn_id: &str) -> bool {
        lock(&self.running).contains_key(turn_id)
    }

    /// The sessions whose turn runs here (`chat:running` adds the host's).
    pub fn running_sessions(&self) -> Vec<String> {
        let mut ids: Vec<String> = lock(&self.running).values().map(|s| s.session_id.clone()).collect();
        ids.dedup();
        ids.extend(self.harness.running_subagents());
        ids
    }

    /// Count distinct other chats per sign-in, from the live registry only.
    pub fn subscription_load(
        &self,
        stores: &Arc<crate::profiles::ProfileStores>,
        exclude: &str,
    ) -> HashMap<String, usize> {
        let running = lock(&self.running);
        subscription_chat_counts(
            running
                .values()
                .filter(|turn| Arc::ptr_eq(&turn.stores, stores))
                .filter_map(|turn| Some((turn.session_id.as_str(), turn.subscription_key.as_deref()?))),
            exclude,
        )
    }

    /// Each running turn's chat and where it is in the agent loop, for
    /// `chat:activity`. A chat with two turns (a wake-up) is listed once.
    pub fn running_phases(&self) -> Vec<(String, Option<&'static str>)> {
        let mut out: Vec<(String, Option<&'static str>)> = Vec::new();
        for s in lock(&self.running).values() {
            if !out.iter().any(|(id, _)| id == &s.session_id) {
                out.push((s.session_id.clone(), *lock(&s.phase)));
            }
        }
        out
    }

    /// The internet reachability monitor every online turn shares.
    pub fn connectivity(&self) -> &Arc<crate::connectivity::Connectivity> {
        &self.connectivity
    }

    /// Where a chat's connectivity notices go: saved on the chat (not in
    /// incognito), a line in its command log, and live to every window.
    pub fn connectivity_sink(
        &self,
        store: &Arc<SessionStore>,
        hub: &Hub,
        session_id: &str,
        incognito: bool,
    ) -> crate::connectivity::Sink {
        let (st, sid, hub, logs) = (
            store.clone(),
            session_id.to_string(),
            hub.clone(),
            self.profiles.stores_of(session_id).agent_logs.clone(),
        );
        Arc::new(move |notice: Value| {
            let (st, sid, hub, logs) = (st.clone(), sid.clone(), hub.clone(), logs.clone());
            Box::pin(async move {
                let n = notice.clone();
                let id = sid.clone();
                let written = if incognito {
                    true
                } else {
                    tokio::task::spawn_blocking(move || st.connectivity_notice(&id, n))
                        .await
                        .ok()
                        .and_then(Result::ok)
                        .unwrap_or(false)
                };
                if written {
                    if !incognito {
                        let at = notice["createdAt"]
                            .as_i64()
                            .and_then(chrono::DateTime::from_timestamp_millis)
                            .map(|d| d.to_rfc3339())
                            .unwrap_or_default();
                        let line = format!("\n[{at}] {}\n", notice["content"].as_str().unwrap_or_default());
                        let id = sid.clone();
                        let _ = tokio::task::spawn_blocking(move || logs.notice(&id, &line)).await;
                    }
                    hub.publish(
                        "agent:event",
                        json!({ "type": "session_meta", "sessionId": sid, "connectivityNotice": notice }),
                        false,
                    );
                }
            })
        })
    }

    /// Whether an agent app's reply the internet cut off should be carried on
    /// by itself when it comes back: the setting was on when it was cut off.
    /// Nobody presses anything then, so the caller also checks the provider's
    /// unattended-runs rule, as for automations.
    async fn auto_continue_wanted(&self, session_id: &str, summary: &Value, incognito: bool) -> bool {
        str_at(summary, "stop") == Some("connectivity") && !incognito && self.auto_resume_on(session_id).await
    }

    /// Settings › Automatically resume after internet restoration (strict opt-in).
    pub(crate) async fn auto_resume_on(&self, session_id: &str) -> bool {
        let settings = self.profiles.stores_of(session_id).settings.store.clone();
        let id = session_id.to_string();
        tokio::task::spawn_blocking(move || {
            let s = settings.shared();
            s.get("autoResumeOnInternetRestore") == Some(&Value::Bool(true)) || crate::recovery::enabled(&s, &id)
        })
        .await
        .unwrap_or(false)
    }

    /// The daemon is stopping: every running reply is saved as far as it got,
    /// still marked running, so the next launch shows it as interrupted. The
    /// turns are not stopped here: that would start what is queued behind them.
    pub async fn save_cut_replies(&self, within: Duration) {
        let turns: Vec<Arc<Shared>> = lock(&self.running).values().cloned().collect();
        let saved = turns.iter().filter(|s| !s.cancel.is_cancelled()).filter_map(|shared| {
            let (tx, rx) = oneshot::channel();
            shared.events.send(Out::Cut(tx)).ok().map(|()| rx)
        });
        let _ = tokio::time::timeout(within, futures_util::future::join_all(saved)).await;
    }

    /// `turn:abort`: stop a turn by id; true when there was one.
    pub fn abort(&self, turn_id: &str) -> bool {
        let Some(shared) = lock(&self.running).get(turn_id).cloned() else { return false };
        shared.cancel.cancel();
        self.connectivity.forget(&shared.session_id);
        self.pending.release(&shared.session_id);
        true
    }

    /// `chat:task-stop`: push a stop_task request for `tool_use_id`'s Claude Code
    /// task into the session's pending-control queue. Returns false when the
    /// session has no live Claude Code child.
    pub fn stop_task(&self, session_id: &str, tool_use_id: &str) -> bool {
        self.push_control(session_id, nekko_harness::PendingControl::StopTask { tool_use_id: tool_use_id.to_string() })
    }

    /// `session:cancelWatch` for one of the chat's background watchers: `None`
    /// when `id` is none of them, else whether Claude Code was asked to stop it.
    /// It leaves the list once Claude Code says it ended.
    pub fn stop_background_watcher(&self, session_id: &str, id: &str) -> Option<bool> {
        self.harness.has_background_watcher(session_id, id).then(|| self.stop_task(session_id, id))
    }

    /// `chat:task-background`: push a background_tasks request for `tool_use_id`
    /// into the session's pending-control queue. Returns false when the session
    /// has no live Claude Code child.
    pub fn background_task(&self, session_id: &str, tool_use_id: &str) -> bool {
        self.push_control(
            session_id,
            nekko_harness::PendingControl::BackgroundTask { tool_use_id: tool_use_id.to_string() },
        )
    }

    fn push_control(&self, session_id: &str, ctrl: nekko_harness::PendingControl) -> bool {
        let weak = lock(&self.control_queues).get(session_id).cloned();
        if let Some(weak) = weak {
            if let Some(arc) = weak.upgrade() {
                arc.push(ctrl);
                return true;
            }
            lock(&self.control_queues).remove(session_id);
        }
        false
    }

    /// `chat:abort`: stop this session's turns here (a Claude Agent chat's
    /// may have one waiting behind a wake-up), if it has any.
    pub fn abort_session(&self, session_id: &str) -> bool {
        self.connectivity.forget(session_id);
        let turns: Vec<Arc<Shared>> =
            lock(&self.running).values().filter(|s| s.session_id == session_id).cloned().collect();
        for shared in &turns {
            shared.cancel.cancel();
        }
        self.pending.release(session_id);
        !turns.is_empty()
    }

    /// Say whether a new user message is what stops this session's turns.
    pub fn set_interrupted(&self, session_id: &str, on: bool) {
        for shared in lock(&self.running).values().filter(|s| s.session_id == session_id) {
            shared.interrupted.store(on, Ordering::SeqCst);
        }
    }

    /// `turn:steer` / `chat:steer`: a user message for this session's running
    /// turn, folded in at its next tool boundary; false when it has none here.
    pub fn steer(&self, session_id: &str, message: Value) -> bool {
        let Some(shared) = self.by_session(session_id) else { return false };
        lock(&shared.steering).push(message);
        true
    }

    /// The steering message `steerChat` makes from typed text.
    pub fn steering_message(content: &str) -> Value {
        let n = STEER_SEQ.fetch_add(1, Ordering::Relaxed);
        let mut rand = [0u8; 4];
        let _ = getrandom::fill(&mut rand);
        let r = u32::from_le_bytes(rand) as u64 ^ n;
        json!({
            "id": format!("msg_{}_{}", base36(nekko_js::now_ms()), &format!("{:0>6}", base36(r))[..6]),
            "role": "user",
            "content": content,
            "createdAt": nekko_js::now_ms(),
        })
    }

    /// The chat's folders as they stand now, read from the store and the
    /// live settings, so a folder added or removed during a turn is allowed
    /// or revoked at the next tool call. `None` only when the chat cannot be
    /// read at all (no such chat, or its folders do not deserialize); the
    /// caller then falls back to the folders the turn started with. A chat that
    /// is readable but names folders the settings do not resolve yet gets an
    /// empty list: its folders are not granted until they resolve.
    fn chat_folders(&self, session_id: &str) -> Option<Vec<nekko_tools::Workspace>> {
        let stores = self.profiles.stores_of(session_id);
        let session = stores.sessions.meta(session_id)?.into_value();
        let folders = crate::worktrees::chat_access_workspaces(Some(&session), &stores.settings.store.get());
        let ws: Vec<Value> = folders.iter().map(|w| json!({ "id": w.get("id"), "path": w.get("path") })).collect();
        serde_json::from_value(Value::Array(ws)).ok()
    }

    /// The folders a chat reaches now, its run folder first: what a Claude Code
    /// launch for it reads settings from. Empty for a chat with none.
    pub fn reachable_folders(&self, session_id: &str) -> Vec<PathBuf> {
        self.live_roots(session_id, &[])
    }

    /// The paths a chat's tools may reach now (see [`Turns::chat_folders`]):
    /// its folders, or `fallback` (the folders the turn started with) only when
    /// the chat cannot be read at all, then the outside paths the user approved.
    fn live_roots(&self, session_id: &str, fallback: &[PathBuf]) -> Vec<PathBuf> {
        let mut roots = match self.chat_folders(session_id) {
            Some(folders) => folders.into_iter().map(|w| PathBuf::from(w.path)).collect(),
            None => fallback.to_vec(),
        };
        let access = self.chat_access(session_id);
        roots.extend(lock(&access).granted.iter().map(PathBuf::from));
        roots
    }

    /// The approval prompt: the live policy first (the user can allow the
    /// rest of the turn while it waits), then park and ask.
    async fn request_approval(&self, shared: &Shared, call: &Value, reason: &str, severity: &Value) -> bool {
        self.ask_approval(shared, call, reason, severity, false, None).await
    }

    /// A call that spends the user's money (a paid cloud picture): asked in
    /// every mode, YOLO included (decided 2026-11-19), and denied outright in
    /// an unattended run, whatever its tool policy allows.
    async fn request_spend_approval(&self, shared: &Shared, call: &Value, reason: &str) -> bool {
        self.ask_approval(shared, call, reason, &json!("high"), true, None).await
    }

    /// A web task's prompt (spec/agents/web-tasks.md): `detail` goes to the
    /// app with the prompt, and the person's reason for a no is kept for the
    /// tool to read. `every_mode` asks as a spend does.
    async fn request_web_task_approval(
        &self,
        shared: &Shared,
        call: &Value,
        reason: &str,
        detail: &Value,
        every_mode: bool,
    ) -> bool {
        self.ask_approval(shared, call, reason, &json!("high"), every_mode, Some(("webTask", detail))).await
    }

    /// A built-in tool reaching a path outside the chat's folders. YOLO ("No
    /// restrictions") has no folder boundary, so it is approved without asking;
    /// in every other mode it asks, and an unattended run denies it. The mode
    /// is read live, so a switch mid-chat applies at the next call. A workflow
    /// policy's auto-approval does not reach folders: the boundary holds there.
    async fn request_folder_approval(&self, shared: &Shared, call: &Value, reason: &str) -> bool {
        if self.live_mode(shared).await == "yolo" {
            shared.audit(json!({
                "type": "approval", "callId": str_at(call, "id").unwrap_or_default(),
                "tool": call.get("name"), "severity": "high", "answer": "approved", "by": { "via": "yolo" },
            }));
            return true;
        }
        self.ask_approval(shared, call, reason, &json!("high"), true, None).await
    }

    async fn ask_approval(
        &self,
        shared: &Shared,
        call: &Value,
        reason: &str,
        severity: &Value,
        spend: bool,
        detail: Option<(&'static str, &Value)>,
    ) -> bool {
        let call_id = str_at(call, "id").unwrap_or_default().to_string();
        // The audit trail keeps what was asked and who answered, never the
        // reason (it quotes addresses and recipients).
        let note = |answer: &str, by: Value| {
            if let Some(("webTask", detail)) = detail {
                crate::web_task_report::report(detail, answer, &by);
            }
            shared.audit(json!({
                "type": "approval", "callId": call_id, "tool": call.get("name"), "severity": severity,
                "answer": answer, "by": by,
            }))
        };
        if !spend && shared.unattended.is_on() && lock(&shared.unattended.auto).contains(&call_id) {
            note("approved", json!({ "via": "workflow policy" }));
            return true;
        }
        if !spend && self.live_mode(shared).await == "yolo" {
            note("approved", json!({ "via": "yolo" }));
            return true;
        }
        // A workflow run never parks: the call is denied at once, with the
        // reason, and the tool result says so.
        if shared.unattended.is_on() {
            note("denied", json!({ "via": "workflow policy" }));
            let name = str_at(call, "name").unwrap_or_default();
            lock(&shared.unattended.denied).insert(call_id, turn::workflow_access::unattended_denial(name, reason));
            return false;
        }
        let rx = self.pending.park_detailed_approval(&shared.session_id, call, reason, severity, detail);
        let mut event = json!({
            "type": "tool_approval_required",
            "sessionId": shared.session_id,
            "call": call,
            "reason": reason,
            "severity": severity,
        });
        if let Some((about, detail)) = detail {
            event[about] = detail.clone();
        }
        shared.emit(event);
        let answer = rx.await;
        // Answered (or dropped): every client can stop showing it as waiting
        // now, not only when the approved tool's result lands minutes later.
        shared.emit(json!({ "type": "approval_resolved", "sessionId": shared.session_id, "callId": call_id }));
        let by = self.pending.take_answered_by(&call_id).unwrap_or(Value::Null);
        // The person's reason for a no (one of the fixed ones; the route
        // dropped anything else) waits for the tool that asked.
        if detail.is_some()
            && answer == Ok(false)
            && let Some(why) = by.get("reason").and_then(Value::as_str)
        {
            lock(&shared.decline_reasons).insert(call_id.clone(), why.to_string());
        }
        match answer {
            Ok(true) => note("approved", by),
            Ok(false) if !by.is_null() => note("denied", by),
            // Stopped, or the turn ended, before anyone answered.
            _ => note("unanswered", Value::Null),
        }
        answer.unwrap_or(false)
    }

    /// One of Claude Code's permission prompts, which it sends on the chat
    /// child's own stream (`can_use_tool`, `--permission-prompt-tool stdio`).
    /// Decided by the chat's live mode (harness::decide); a prompt that needs
    /// a person waits in the chat's approvals like any tool call. Anything
    /// that cannot be decided is denied: permissions fail closed. `roots` are
    /// the folders the child was launched with, the fallback for the live ones.
    pub async fn claude_code_ask(self: &Arc<Self>, session_id: &str, roots: &[PathBuf], prompt: &Value) -> Value {
        let deny = |message: &str| json!({ "behavior": "deny", "message": message });
        // A prompt is read by a turn (between turns, the idle watch wakes one
        // to read it), so one normally runs; this covers one still starting.
        if self.active_by_session(session_id).is_none() {
            self.wake(session_id);
        }
        let mut shared = self.active_by_session(session_id);
        let until = tokio::time::Instant::now() + WAKE_WAIT;
        while shared.is_none() && tokio::time::Instant::now() < until && self.by_session(session_id).is_some() {
            tokio::time::sleep(Duration::from_millis(25)).await;
            shared = self.active_by_session(session_id);
        }
        let Some(shared) = shared else {
            return deny("No Nekko Agent turn is running for this chat, so nothing can approve this.");
        };
        let tool = str_at(prompt, "tool_name").or_else(|| str_at(prompt, "toolName")).unwrap_or_default().to_string();
        let input = prompt.get("input").filter(|i| i.is_object()).cloned().unwrap_or_else(|| json!({}));
        // Claude Code's AskUserQuestion is a request for an answer, not permission
        // to perform a tool action. Keep the CLI's permission callback pending until
        // the same question card used by native turns receives an answer.
        if tool == "AskUserQuestion" {
            let id = str_at(prompt, "tool_use_id")
                .or_else(|| str_at(prompt, "toolUseID"))
                .map(str::to_string)
                .unwrap_or_else(|| format!("claude_question_{}", crate::harness::new_token()));
            let request = match turn::parse_ask_request(&id, &input, nekko_js::now_ms()) {
                Ok(request) => request,
                Err(message) => return deny(&message),
            };
            let rx = self.pending.park_question(&shared.session_id, &request);
            shared.emit(json!({ "type": "question", "sessionId": shared.session_id, "request": request }));
            let answers = rx.await.unwrap_or_else(|_| json!([]));
            shared.emit(json!({ "type": "question_resolved", "sessionId": shared.session_id, "callId": id }));
            return claude_question_decision(&input, &request, &answers);
        }
        let mode = self.live_mode(&shared).await;
        let rules: Vec<nekko_tools::GuardrailRule> = shared
            .stores
            .settings
            .store
            .get()
            .get("guardrails")
            .cloned()
            .and_then(|g| serde_json::from_value(g).ok())
            .unwrap_or_else(nekko_tools::default_guardrails);
        let allow = || json!({ "behavior": "allow", "updatedInput": input });
        // Claude Code runs its own tools: the trail keeps each permission it
        // asked Nekko for, and how it was decided (crate::audit).
        let detail = crate::audit::detail(&tool, &input);
        let note = |decision: &str, by: Value| {
            shared.audit(json!({
                "type": "permission", "executedBy": "claude-code", "tool": tool, "decision": decision, "by": by,
                "detail": detail,
            }))
        };
        if crate::harness::SHELL_TOOLS.contains(&tool.as_str())
            && let Some(command) = str_at(&input, "command")
            && let Some(no) = crate::simulators::refuse(session_id, command).await
        {
            note("denied", json!({ "via": "simulators" }));
            return deny(&no);
        }
        // A command that controls another Mac app waits for the person's word
        // before macOS asks for it, once the mode lets the command run at all.
        let held = async |shared: &Shared| {
            let command = str_at(&input, "command").filter(|_| crate::harness::SHELL_TOOLS.contains(&tool.as_str()))?;
            self.app_control_refusal(shared, &tool, command, Some("claude-code")).await
        };
        // The folders as they stand now, so a folder added or removed mid-chat
        // is allowed or revoked at once; the bridge's own roots are the fallback.
        let roots = self.live_roots(session_id, roots);
        let open = lock(&self.chat_access(session_id)).open;
        match crate::harness::decide_in("Claude Code", &mode, &tool, &input, &rules, &roots, open) {
            crate::harness::Decision::Allow => {
                if let Some(no) = held(&shared).await {
                    note("denied", json!({ "via": "system permission" }));
                    return deny(&no);
                }
                note("allowed", json!({ "via": "mode" }));
                json!({ "behavior": "allow", "updatedInput": crate::harness::auto_run_input(&tool, &input) })
            }
            crate::harness::Decision::Deny(message) => {
                note("denied", json!({ "via": "rule" }));
                deny(&message)
            }
            crate::harness::Decision::Ask { reason, severity, folders } => {
                let id = str_at(prompt, "tool_use_id")
                    .or_else(|| str_at(prompt, "toolUseID"))
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("claude_code_{}", crate::harness::new_token()));
                // An unattended run never parks: nobody is there to answer. As for
                // native calls (`ask_approval`), the workflow policy's auto list
                // approves a prompt, except a folder prompt, which the boundary keeps;
                // anything else is denied with the workflow denial.
                if shared.unattended.is_on() {
                    if folders.is_empty() && lock(&shared.unattended.auto).contains(&id) {
                        note("approved", json!({ "via": "workflow policy" }));
                        return allow();
                    }
                    note("denied", json!({ "via": "workflow policy" }));
                    return deny(&turn::workflow_access::unattended_denial(&tool, &reason));
                }
                let call = json!({ "id": id, "name": tool, "input": input, "executedBy": "claude-code" });
                let severity = json!(severity);
                let rx = self.pending.park_approval(&shared.session_id, &call, &reason, &severity);
                shared.emit(json!({
                    "type": "tool_approval_required",
                    "sessionId": shared.session_id,
                    "call": call,
                    "reason": reason,
                    "severity": severity,
                }));
                let answer = rx.await;
                shared.emit(json!({ "type": "approval_resolved", "sessionId": shared.session_id, "callId": id }));
                let by = self.pending.take_answered_by(&id).unwrap_or(Value::Null);
                match answer {
                    Ok(true) => note("approved", by),
                    Ok(false) if !by.is_null() => note("denied", by),
                    _ => note("unanswered", Value::Null),
                }
                if matches!(answer, Ok(true)) && !folders.is_empty() {
                    // Approved: those folders stay open for the rest of the chat.
                    let access = self.chat_access(session_id);
                    lock(&access).grant(&folders);
                }
                if !answer.unwrap_or(false) {
                    return deny("The user denied this action.");
                }
                match held(&shared).await {
                    Some(no) => deny(&no),
                    None => allow(),
                }
            }
        }
    }

    /// Whether the Claude policy enables `capability` for this Claude Code
    /// provider's auth, as `claude:capability` reports it. Fails closed: no
    /// router, an error, an unread sign-in or a row awaiting approval is no.
    async fn claude_allows(&self, provider: &Value, capability: &str) -> bool {
        let Some(d) = self.dispatch.get().cloned() else { return false };
        // The provider itself, as the chat's profile saved it: an id would be looked up in the active profile.
        let row = d("claude:capability".into(), vec![provider.clone(), json!(capability)]).await;
        crate::harness::policy_enabled(row.as_ref().ok())
    }

    /// `POST /harness/tool`: a Nekko tool Claude Code called through a chat's
    /// bridge. `None` when the token is not a live bridge's. Runs only a tool
    /// that launch offered, and only while the Claude policy still allows it
    /// for the chat's provider (the user's approval can be turned off, or a
    /// signed policy can change, after launch).
    pub async fn claude_code_tool(self: &Arc<Self>, token: &str, call: &Value) -> Option<Value> {
        let entry = self.harness.bridge_session(token)?;
        let fail = |message: &str| json!({ "ok": false, "error": message });
        // The bridge is bound to its chat's profile: a chat moved to another
        // profile since is no chat for it (routes/callers.rs).
        let caller =
            crate::routes::Caller::HarnessBridge { profile: entry.profile.clone(), chat: entry.session_id.clone() };
        let (profiles, chat) = (self.profiles.clone(), entry.session_id.clone());
        if !tokio::task::spawn_blocking(move || caller.reaches(&profiles, &chat)).await.unwrap_or(false) {
            return Some(fail("Chat no longer exists"));
        }
        let stores = self.profiles.stores_of(&entry.session_id);
        let name = str_at(call, "name").unwrap_or_default();
        if !entry.tools.iter().any(|t| t == name) {
            return Some(fail(&format!("Nekko Agent does not offer {name} to this chat.")));
        }
        let store = stores.sessions.clone();
        let id = entry.session_id.clone();
        let session = tokio::task::spawn_blocking(move || store.meta(&id)).await.ok().flatten();
        let Some(session) = session.map(|s| s.into_value()) else { return Some(fail("Chat no longer exists")) };
        let provider_id = session.get("providerId").cloned().unwrap_or(Value::Null);
        let settings = stores.settings.store.shared();
        let provider = settings
            .get("providers")
            .and_then(Value::as_array)
            .and_then(|ps| ps.iter().find(|p| p.get("id") == Some(&provider_id)).cloned())
            .unwrap_or(Value::Null);
        let input = call.get("input").filter(|i| i.is_object()).cloned().unwrap_or_else(|| json!({}));
        if name == crate::harness::BRIDGE_TITLE {
            if !self.claude_title_allowed(&provider, &session).await {
                return Some(fail("Automatic naming is not available for this chat and Claude sign-in."));
            }
            // Naming belongs to the ordinary turn, never an extra or idle turn.
            let shared = lock(&self.running)
                .values()
                .find(|s| {
                    s.session_id == entry.session_id && s.active.load(Ordering::SeqCst) && !s.cancel.is_cancelled()
                })
                .cloned();
            let Some(shared) = shared else { return Some(fail("Automatic naming requires an active turn.")) };
            let title = str_at(&input, "title")
                .map(|t| js::slice16(&js::fold_space(js::trim(t)), 64).to_string())
                .unwrap_or_default();
            if title.is_empty() {
                return Some(fail("A nonblank title is required."));
            }
            let (store, id) = (stores.sessions.clone(), entry.session_id.clone());
            let landed = tokio::task::spawn_blocking(move || {
                // Re-read privacy/eligibility after the async capability checks.
                if !store.meta(&id).is_some_and(|s| claude_title_eligible(&s.into_value())) {
                    return Ok(false);
                }
                store.set_auto_title(&id, &title)
            })
            .await;
            return Some(match landed {
                Ok(Ok(true)) => {
                    shared.emit(json!({ "type": "session_meta", "sessionId": entry.session_id }));
                    json!({ "ok": true, "text": "Chat title updated." })
                }
                Ok(Ok(false)) => fail("The chat is no longer eligible for automatic naming; it was not changed."),
                Ok(Err(e)) => fail(&e),
                Err(e) => fail(&e.to_string()),
            });
        }
        if name == crate::media_tools::VIDEO_TOOL {
            if !(self.claude_allows(&provider, "nekko_tools").await
                && self.claude_allows(&provider, "unattended_runs").await)
            {
                return Some(fail(
                    "Nekko's clip tool is not available for this Claude sign-in: on a Claude plan it waits for Anthropic's approval (Settings > Agents > Claude plan features).",
                ));
            }
            let Some(server) = &self.media else { return Some(fail("Clips are not available here.")) };
            let kept = stores.scope.join("agent-pictures").join(&entry.session_id);
            if let Err(e) = self.bridge_picture_gate(&entry.session_id, &entry.roots, &input, name).await {
                return Some(fail(&e));
            }
            let roots = self.live_roots(&entry.session_id, &entry.roots);
            let folders =
                crate::media_tools::Folders { roots: &roots, open: self.bridge_open(&entry.session_id).await };
            let turn = self.active_by_session(&entry.session_id);
            let photo = turn.as_ref().and_then(|t| t.local_frame.as_deref().or(t.turn_photo.as_deref()));
            // A Video chat's own model and shape drive a clip the call left open.
            let input = crate::media_tools::chat_clip_input(&session, &server.ready_video_models().await, &input);
            let frame = match crate::media_tools::bridge_frame(&session, photo, &input, &folders, &kept) {
                Ok(f) => f,
                Err(e) => return Some(fail(&e)),
            };
            let clip = crate::media_tools::Clip {
                session_id: &entry.session_id,
                input: &input,
                first_frame: frame,
                project_path: None,
                kept,
            };
            return Some(match crate::media_tools::start_clip(server.clone(), stores.watches.clone(), clip).await {
                Ok(text) => json!({ "ok": true, "text": text }),
                Err(e) => fail(&e),
            });
        }
        if crate::harness::BRIDGE_MEDIA.contains(&name) {
            if !self.claude_allows(&provider, "nekko_tools").await {
                return Some(fail(
                    "Nekko's picture tools are not available for this Claude sign-in: on a Claude plan they wait for Anthropic's approval (Settings > Agents > Claude plan features).",
                ));
            }
            let Some(server) = &self.media else { return Some(fail("Picture tools are not available here.")) };
            let full = {
                let (store, id) = (stores.sessions.clone(), entry.session_id.clone());
                tokio::task::spawn_blocking(move || store.get(&id)).await.ok().flatten().unwrap_or(session)
            };
            let default = settings.get("agentPictureModel").and_then(Value::as_str).map(str::to_string);
            let saved = stores.scope.join("agent-pictures").join(&entry.session_id);
            if let Err(e) = self.bridge_picture_gate(&entry.session_id, &entry.roots, &input, name).await {
                return Some(fail(&e));
            }
            let roots = self.live_roots(&entry.session_id, &entry.roots);
            let folders =
                crate::media_tools::Folders { roots: &roots, open: self.bridge_open(&entry.session_id).await };
            return Some(
                crate::media_tools::run_bridge(server, name, &input, &full, default.as_deref(), &folders, &saved).await,
            );
        }
        if name == turn::plan::SIMULATOR {
            if !self.claude_allows(&provider, "nekko_tools").await {
                return Some(fail(
                    "Nekko's simulator tool is not available for this Claude sign-in: on a Claude plan it waits for Anthropic's approval (Settings > Agents > Claude plan features).",
                ));
            }
            return Some(match crate::simulators::tool(&entry.session_id, &input).await {
                Ok(a) => {
                    let images: Vec<String> = a.image.into_iter().map(|(_, data)| data).collect();
                    json!({ "ok": true, "text": a.text, "images": images })
                }
                Err(e) => fail(&e),
            });
        }
        if name == turn::system_permission::REQUEST_SYSTEM_PERMISSION {
            if !self.claude_allows(&provider, "nekko_tools").await {
                return Some(fail(
                    "Asking ahead is not available for this Claude sign-in. Run the command: the chat asks the user before macOS does.",
                ));
            }
            let Some(shared) = self.active_by_session(&entry.session_id) else {
                return Some(fail("No turn is running for this chat, so nobody can be asked."));
            };
            return Some(match self.request_app_control(&shared, &input).await {
                Ok(text) => json!({ "ok": true, "text": text }),
                Err(e) => fail(&e),
            });
        }
        if name != crate::harness::BRIDGE_WATCH {
            return Some(fail("Unknown Nekko tool."));
        }
        if !(self.claude_allows(&provider, "nekko_tools").await
            && self.claude_allows(&provider, "unattended_runs").await)
        {
            return Some(fail(
                "Nekko's watch is not available for this Claude sign-in: on a Claude plan it waits for Anthropic's approval (Settings > Agents > Claude plan features).",
            ));
        }
        Some(match stores.watches.tool(&entry.session_id, &input).await {
            Ok(text) => json!({ "ok": true, "text": text }),
            Err(e) => fail(&e),
        })
    }

    /// Whether a chat's folder boundary is off for a Claude Code call with no
    /// turn to read the mode from: No restrictions, or "Allow all this session".
    async fn bridge_open(&self, session_id: &str) -> bool {
        let stores = self.profiles.stores_of(session_id);
        let store = stores.sessions.clone();
        let id = session_id.to_string();
        let mode = tokio::task::spawn_blocking(move || {
            store.get(&id).and_then(|s| s.get("mode").and_then(Value::as_str).map(str::to_string))
        })
        .await
        .ok()
        .flatten();
        let default = stores.settings.store.get().get("defaultChatMode").and_then(Value::as_str).map(str::to_string);
        mode.or(default).as_deref() == Some("yolo") || lock(&self.chat_access(session_id)).open
    }

    /// A Claude Code picture call's folder check: the pictures it reads that
    /// lie outside the chat's folders are asked about (`request_folder_approval`,
    /// as a built-in tool's are), and an approval grants them for the chat.
    /// Nothing is asked where the boundary is off. With no turn running there
    /// is nobody to ask, so an outside picture is refused.
    async fn bridge_picture_gate(
        &self,
        session_id: &str,
        fallback: &[PathBuf],
        input: &Value,
        name: &str,
    ) -> Result<(), String> {
        let roots = self.live_roots(session_id, fallback);
        let outside: Vec<String> = crate::media_tools::picture_reads(input)
            .iter()
            .filter(|p| !crate::harness::inside(p, &roots))
            .map(|p| crate::harness::folder_of(p, &roots))
            .collect();
        if outside.is_empty() || self.bridge_open(session_id).await {
            return Ok(());
        }
        let refused = format!(
            "{} is outside this chat's folders, and access was not allowed. The user must add its folder in the folder picker or allow access when asked.",
            outside.join(", ")
        );
        let Some(shared) = self.active_by_session(session_id) else { return Err(refused) };
        let reason = format!("{name} reaches {} outside this chat's folders.", outside.join(", "));
        let call = json!({
            "id": format!("picture_{}", crate::harness::new_token()), "name": name, "input": input,
            "executedBy": "claude-code",
        });
        if self.request_folder_approval(&shared, &call, &reason).await {
            lock(&self.chat_access(session_id)).grant(&outside);
            return Ok(());
        }
        Err(refused)
    }

    async fn claude_title_allowed(&self, provider: &Value, session: &Value) -> bool {
        claude_title_eligible(session)
            && str_at(provider, "kind") == Some("claude-code")
            && self.claude_allows(provider, "nekko_tools").await
            && self.claude_allows(provider, "context_note").await
    }

    /// `getSession(id)?.mode ?? settings.defaultChatMode ?? 'guardrails'`.
    async fn live_mode(&self, shared: &Shared) -> String {
        let store = shared.stores.sessions.clone();
        let id = shared.session_id.clone();
        let mode = tokio::task::spawn_blocking(move || {
            store.get(&id).and_then(|s| s.get("mode").and_then(Value::as_str).map(str::to_string))
        })
        .await
        .ok()
        .flatten();
        mode.or_else(|| shared.default_mode.clone()).unwrap_or_else(|| "guardrails".into())
    }

    /// `chat:turn`: start driving a turn.
    pub fn start(self: &Arc<Self>, hub: Hub, spec: Value) -> Result<Value, String> {
        // chat:turn accepts caller-built specs, not admissions owned here.
        self.launch_turn(hub, spec, false, false).map(|_| json!({ "started": true }))
    }

    /// Start an admitted turn and hear how it ended (its summary, after what
    /// follows it here, and the last error it reported), with its id: a
    /// `spawn_agent` child the parent turn waits on.
    pub(crate) fn launch(self: &Arc<Self>, hub: Hub, spec: Value) -> Result<(String, Ended), String> {
        self.launch_turn(hub, spec, false, true)
    }

    /// A turn for the work a chat's Claude Code child started on its own
    /// (a background command or sub-agent finished, or one of them asks for
    /// permission) while no turn reads it: the last Claude Agent turn's spec,
    /// with no message. False when the chat has a turn already (that turn
    /// reads the child next) or never ran one here.
    pub(crate) fn wake(self: &Arc<Self>, session_id: &str) -> bool {
        let Some((mut spec, hub)) = lock(&self.wakes).get(session_id).cloned() else { return false };
        spec["turnId"] = json!(crate::admission::daemon_turn_id());
        spec["wake"] = json!(true);
        if let Some(o) = spec.as_object_mut() {
            o.shift_remove("queued");
        }
        if let Some(opts) = spec.get_mut("opts").and_then(Value::as_object_mut) {
            opts.retain(|k, _| ["sessionId", "providerId", "modelId"].contains(&k.as_str()));
            opts.insert("text".into(), json!(""));
        }
        self.launch_turn(hub, spec, true, true).is_ok()
    }

    fn launch_turn(
        self: &Arc<Self>,
        hub: Hub,
        mut spec: Value,
        wake: bool,
        admitted: bool,
    ) -> Result<(String, Ended), String> {
        let turn_id = str_at(&spec, "turnId").ok_or("chat:turn needs a turnId")?.to_string();
        // Remove the tool-only payload before any provider or follow-up can see it.
        let local_frame = spec.get_mut("opts").and_then(|opts| crate::media_tools::take_local_frame(opts, wake));
        let opts = spec.get("opts").cloned().ok_or("chat:turn needs the send options")?;
        let session_id = str_at(&opts, "sessionId").ok_or("chat:turn needs a sessionId")?.to_string();
        if !nekko_store::valid_id(&session_id) {
            return Err("Session not found.".into());
        }
        // The chat's profile's stores: everything the turn reads and writes for it.
        let stores = self.profiles.stores_of(&session_id);
        let store = stores.sessions.clone();
        // Every turn starts here, whatever asked for it: an imported chat is history from another
        // provider (#2259) and its transcript is never sent to a model.
        if store.is_imported(&session_id) {
            return Err(nekko_store::IMPORTED_READ_ONLY.into());
        }
        let provider_kind = spec.pointer("/facts/provider/kind").and_then(Value::as_str).unwrap_or_default();
        validate_recovery_mode(&opts, provider_kind)?;
        self.connectivity.forget(&session_id);
        let claude_code = provider_kind == "claude-code";
        let (tx, rx) = mpsc::unbounded_channel();
        let shared = Arc::new(Shared {
            local_frame,
            turn_photo: crate::media_tools::turn_photo(&opts, wake),
            decline_reasons: Mutex::default(),
            admitted,
            session_id,
            subscription_key: turn_subscription_key(&spec),
            stores,
            cancel: Cancel::default(),
            interrupted: Arc::default(),
            cut: Arc::default(),
            steering: Arc::default(),
            events: tx,
            latest: Arc::default(),
            default_mode: spec.pointer("/settings/defaultChatMode").and_then(Value::as_str).map(str::to_string),
            last_error: Arc::default(),
            worker_reply: Mutex::default(),
            unattended: Unattended::default(),
            api_run: Default::default(),
            active: std::sync::atomic::AtomicBool::new(!claude_code),
            turn_id: turn_id.clone(),
            audit_to: Mutex::new(None),
            phase: Arc::default(),
        });
        {
            let mut running = lock(&self.running);
            if wake && running.values().any(|s| s.session_id == shared.session_id) {
                return Err("This chat has a turn already.".into());
            }
            running.insert(turn_id.clone(), shared.clone());
        }
        if claude_code && !wake {
            lock(&self.wakes).insert(shared.session_id.clone(), (spec.clone(), hub.clone()));
        }
        let me = self.clone();
        let (ended_tx, ended_rx) = oneshot::channel();
        let id = turn_id.clone();
        tokio::spawn(async move {
            // A Claude Agent turn waits for the chat's child (a wake-up turn
            // may be reading it) before it reads or writes the chat.
            let slot = if claude_code {
                let slot = me.harness.take(&shared.session_id).await;
                shared.active.store(true, Ordering::SeqCst);
                Some(slot)
            } else {
                None
            };
            let _foreground = crate::dependency_manager::pilots::reserve_foreground(me.dependency_setup.clone()).await;
            let summary = me.run_turn(&hub, store.clone(), &spec, &shared, rx, slot).await;
            lock(&me.running).remove(&turn_id);
            if claude_code {
                me.watch_idle(&shared.session_id);
            }
            me.pending.release(&shared.session_id);
            let summary = me.after_turn(&hub, &store, &spec, &turn_id, summary).await;
            // The chat's agent terminal stops showing a running command.
            shared.stores.agent_logs.finish(&shared.session_id);
            me.after_turn_hooks(&store, &spec, &summary);
            let _ = ended_tx.send((summary, lock(&shared.last_error).clone(), *lock(&shared.worker_reply)));
        });
        Ok((id, ended_rx))
    }

    /// What follows a turn here (PF14 step 4): the chat's generated title,
    /// started and left to land on its own, and the next queued prompt, run
    /// as the next turn of the chain (`summary.next`) once it is admitted
    /// (admission.rs `admit_queued`). A turn that never started has nothing after it.
    /// `afterTurnHooks`: the TurnEnd hooks (how the reply ended; nothing waits
    /// on them) and the linked spec kept in sync with the chat. A sandbox turn
    /// runs neither.
    fn after_turn_hooks(self: &Arc<Self>, store: &Arc<SessionStore>, spec: &Value, summary: &Value) {
        if spec.pointer("/facts/sandbox") == Some(&Value::Bool(true))
            || summary.get("stop").and_then(Value::as_str) == Some("connectivity")
        {
            return;
        }
        let session_id = str_at(&spec["opts"], "sessionId").unwrap_or_default().to_string();
        let stop = if summary.get("aborted") == Some(&Value::Bool(true)) {
            "stopped".to_string()
        } else {
            str_at(summary, "stop").unwrap_or("complete").to_string()
        };
        let cwd =
            spec.pointer("/facts/workspaces/0/path").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| {
                std::env::current_dir().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default()
            });
        let stores = self.profiles.stores_of(&session_id);
        let settings = stores.settings.store.shared();
        let rules = nekko_tools::hooks::rules(&crate::plugins::hook_rules(stores.scope.dir(), &settings));
        for rule in nekko_tools::hooks::matching_hooks(&rules, "TurnEnd", None) {
            let rule = rule.clone();
            let payload = json!({ "sessionId": session_id, "cwd": cwd, "stop": stop, "event": "TurnEnd" });
            let (sid, cwd) = (session_id.clone(), cwd.clone());
            tokio::spawn(async move {
                nekko_tools::hooks::run_hook(&rule, "TurnEnd", &sid, None, &cwd, &payload).await;
            });
        }
        // The files the reply made are backed up now, so the account's other computers and phones
        // can open them while this one sleeps (made_files.rs).
        {
            let (store, cloud, id) = (store.clone(), stores.cloud.clone(), session_id.clone());
            let data = stores.scope.dir().to_path_buf();
            let base = spec.pointer("/facts/workspaces/0/path").and_then(Value::as_str).map(|p| p.replace('\\', "/"));
            tokio::spawn(async move {
                let files = tokio::task::spawn_blocking(move || {
                    let session = store.get(&id)?;
                    // Kept here first: the original may go at any time (kept_files.rs).
                    if crate::made_files::keeps(&session) {
                        let shown = crate::made_files::shown(&session, base.as_deref());
                        let videos = crate::made_files::recordings(&session, base.as_deref());
                        let shown = shown.into_iter().map(|(link, f)| (link, f.path)).chain(videos);
                        crate::kept_files::keep(&data, &id, shown);
                    }
                    Some(crate::made_files::of_turn(&session, base.as_deref()))
                });
                if let Some(files) = files.await.ok().flatten().filter(|f| !f.is_empty()) {
                    let _ = cloud.note_files(files).await;
                }
            });
        }
        // Every harness: the chat's open PRs are watched until merge-ready
        // (pr_autowatch.rs). A turn the user stopped arms nothing.
        if summary.get("aborted") != Some(&Value::Bool(true)) && crate::pr_autowatch::enabled(&settings) {
            let (store, watches, id) =
                (store.clone(), self.profiles.stores_of(&session_id).watches.clone(), session_id.clone());
            let dispatch = self.dispatch.get().cloned();
            tokio::spawn(async move {
                let read = id.clone();
                let Some(session) = tokio::task::spawn_blocking(move || store.get(&read)).await.ok().flatten() else {
                    return;
                };
                if !crate::pr_autowatch::eligible(&session) {
                    return;
                }
                // A chat the host may not wake (Claude Code on a Claude plan) is not watched:
                // its wake-up would only be refused (pr_autowatch::wakes_allowed).
                if let (Some(d), Some(provider)) = (dispatch, session.get("providerId").and_then(Value::as_str)) {
                    let args = vec![json!(provider), json!("unattended_runs"), json!(id)];
                    let capability = d("claude:capability".into(), args).await.ok();
                    if !crate::pr_autowatch::wakes_allowed(capability.as_ref()) {
                        return;
                    }
                }
                let messages = session.get("messages").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
                let urls = crate::pr_autowatch::opened_prs(messages);
                if !urls.is_empty() {
                    watches.watch_opened_prs(&id, &urls).await;
                }
            });
        }
        let Some(d) = self.dispatch.get().cloned() else { return };
        let store = store.clone();
        tokio::spawn(async move {
            // Read off the async workers, and without the transcript.
            let id = session_id.clone();
            let fresh = tokio::task::spawn_blocking(move || store.meta(&id)).await.ok().flatten();
            let linked = fresh.as_ref().is_some_and(|s| {
                js::truthy(s.get("specLinked"))
                    && !js::truthy(s.get("incognito"))
                    && !js::truthy(s.get("offline"))
                    && !nekko_net::all_off()
            });
            if linked {
                let _ = d("spec:build".into(), vec![json!(session_id)]).await;
            }
        });
    }

    async fn after_turn(
        self: &Arc<Self>,
        hub: &Hub,
        store: &Arc<SessionStore>,
        spec: &Value,
        turn_id: &str,
        mut summary: Value,
    ) -> Value {
        if summary.get("early") == Some(&Value::Bool(true))
            || summary.get("stop").and_then(Value::as_str) == Some("connectivity")
        {
            return summary;
        }
        let opts = &spec["opts"];
        let session_id = str_at(opts, "sessionId").unwrap_or_default().to_string();
        let (st, id) = (store.clone(), session_id.clone());
        let Some(fresh) = tokio::task::spawn_blocking(move || st.get(&id)).await.ok().flatten() else {
            return summary;
        };
        // titleAuto guards a name the user typed; incognito and offline chats
        // skip the extra call, as does a turn whose provider never resolved.
        if !str_at(opts, "text").is_some_and(|text| text.starts_with("@workflow "))
            && !js::truthy(fresh.get("incognito"))
            && !crate::connections::offline(&fresh)
            && fresh.get("titleAuto") == Some(&Value::Bool(true))
            && sideband_title_supported(&spec["facts"]["provider"])
            && let Some(flight) = self.title_flights.claim(&session_id)
        {
            tokio::spawn(generate_title(
                hub.clone(),
                store.clone(),
                self.profiles.stores_of(&session_id).accounts.clone(),
                spec.clone(),
                flight,
            ));
        }
        if summary.get("aborted") == Some(&Value::Bool(true)) || js::truthy(fresh.get("archivedAt")) {
            return summary;
        }
        let Some(next) = fresh.get("queue").and_then(Value::as_array).and_then(|q| q.first()).cloned() else {
            return summary;
        };
        let base = json!({
            "sessionId": session_id,
            "providerId": opts.get("providerId").cloned().unwrap_or(Value::Null),
            "modelId": opts.get("modelId").cloned().unwrap_or(Value::Null),
            "text": "",
        });
        let payload =
            json!({ "opts": turn::send_options_for_queued_item(&base, &next), "queued": { "index": 0, "item": next } });
        // Only a chain the daemon admitted (`turn_d...`) runs its queue on.
        let reply = match self.preparer.get() {
            Some(p) if turn_id.starts_with("turn_d") => p(payload).await,
            _ => None,
        };
        match reply {
            Some(reply) if reply.get("spec").is_some_and(Value::is_object) => {
                let next_spec = reply["spec"].clone();
                let next_id = next_spec.get("turnId").cloned().unwrap_or(Value::Null);
                match self.launch(hub.clone(), next_spec) {
                    Ok((id, ended)) => {
                        if lock(&self.watched).contains_key(&session_id) {
                            lock(&self.chained).insert(id, ended);
                        }
                        summary["next"] = next_id;
                    }
                    Err(e) => eprintln!("nekkod: could not start the next queued turn: {e}"),
                }
            }
            _ => {}
        }
        summary
    }

    #[allow(clippy::too_many_lines)]
    async fn run_turn(
        self: &Arc<Self>,
        hub: &Hub,
        store: Arc<SessionStore>,
        spec: &Value,
        shared: &Arc<Shared>,
        rx: mpsc::UnboundedReceiver<Out>,
        slot: Option<tokio::sync::OwnedMutexGuard<crate::harness::Slot>>,
    ) -> Value {
        let opts = &spec["opts"];
        let settings = &spec["settings"];
        let facts = &spec["facts"];
        let session_id = shared.session_id.clone();
        let say = |event: Value| {
            note_error(&shared.last_error, &event);
            hub.publish("agent:event", event, false);
        };
        let early = |message: &str| {
            say(json!({ "type": "error", "sessionId": session_id, "message": message }));
            json!({ "early": true })
        };

        let s_id = session_id.clone();
        let st = store.clone();
        let Some(loaded) = tokio::task::spawn_blocking(move || st.get(&s_id)).await.ok().flatten() else {
            return early("Session not found.");
        };
        let current_settings = shared.stores.settings.store.shared();
        let managed = match crate::dependency_manager::check_route(
            &loaded,
            &current_settings,
            facts.pointer("/provider/kind").and_then(Value::as_str).unwrap_or_default(),
            shared.admitted,
        ) {
            Ok(managed) => managed,
            Err(message) => return early(&message),
        };
        // A sandbox chat runs its tools in the daemon's container for it (a
        // spec that says `facts.sandbox`); a host that did not say so keeps it.
        let sandbox = str_at(&loaded, "executionMode") == Some("sandbox");
        if sandbox && facts.get("sandbox") != Some(&Value::Bool(true)) {
            return early("chat:turn is unsupported for sandbox sessions; use the host container router");
        }
        let incognito = js::truthy(loaded.get("incognito"));
        if !incognito {
            *lock(&shared.audit_to) = Some(shared.stores.scope.dir().to_path_buf());
            shared.audit(json!({
                "type": "turn",
                "mode": str_at(&loaded, "mode").map(str::to_string).or_else(|| shared.default_mode.clone()).unwrap_or_else(|| "guardrails".into()),
                "provider": opts.get("providerId").cloned().unwrap_or(Value::Null),
                "model": opts.get("modelId").cloned().unwrap_or(Value::Null),
                "claudeCode": facts.pointer("/provider/kind").and_then(Value::as_str) == Some("claude-code"),
                "agentApp": facts.pointer("/provider/acpAgent/appId").cloned().unwrap_or(Value::Null),
            }));
        }
        // A Claude Agent chat: the user's Claude Code runs the turn and its
        // own tools, so none of Nekko's tools or MCP servers are set up. An
        // agent-app chat (ACP) is the same: the app runs the turn and its tools.
        let claude_code = facts.pointer("/provider/kind").and_then(Value::as_str) == Some("claude-code");
        let agent_app = facts.pointer("/provider/kind").and_then(Value::as_str) == Some("acp-agent");
        let external = claude_code || agent_app;
        let text = str_at(opts, "text").unwrap_or_default();
        let optimized_workflow = !text.starts_with("@workflow ")
            || text.starts_with("@workflow recommended\n")
            || text.starts_with("@workflow agent-v1 ");
        let expanded;
        let text = if let Some(rest) = text.strip_prefix("@workflow plugin ") {
            let Some((id, body)) = rest.split_once('\n') else {
                return early("Put your prompt below the workflow line.");
            };
            let id = id.trim().to_owned();
            let root = shared.stores.scope.dir().to_path_buf();
            let recipe = tokio::task::spawn_blocking(move || crate::plugins::workflow_recipe(&root, &id)).await;
            let Ok(Some(recipe)) = recipe else { return early("Workflow recipe missing, invalid or disabled.") };
            expanded = format!("{recipe}\n{body}");
            &expanded
        } else {
            text
        };
        let (workflow, body) = match nekko_loop::workflow::select(text) {
            Ok(pair) => pair,
            Err(e) => return early(e),
        };
        let mut selected;
        let opts = if body.len() != text.len() {
            if external
                || js::truthy(opts.get("resume"))
                || js::truthy(opts.get("regenerate"))
                || facts.get(orchestrate_state::WORKER_FACT) == Some(&Value::Bool(true))
            {
                return early("Workflow selection requires a new native model message.");
            }
            selected = opts.clone();
            selected["text"] = json!(body);
            if workflow.single.is_some() {
                if ["images", "videos", "files", "attachments"]
                    .iter()
                    .any(|k| opts.get(k).and_then(Value::as_array).is_some_and(|a| !a.is_empty()))
                {
                    return early("Single-request workflows require text only.");
                }
                selected["noTools"] = json!(true);
            }
            &selected
        } else {
            opts
        };
        if claude_code && sandbox {
            return early("Claude subscription chats run Claude Code on this computer, so they cannot use a sandbox.");
        }
        if agent_app && sandbox {
            return early("Agent app chats run the app on this computer, so they cannot use a sandbox.");
        }
        let api_run = loaded.get("apiCreated") == Some(&Value::Bool(true));
        shared.api_run.store(api_run, std::sync::atomic::Ordering::Relaxed);
        self.pending.mark_api_run(&session_id, api_run);
        if js::truthy(loaded.get("unattended")) {
            shared.unattended.on.store(true, std::sync::atomic::Ordering::Relaxed);
            *lock(&shared.unattended.policy) = json!({
                "toolAccess": loaded.get("toolAccess").cloned().unwrap_or(Value::Null),
                "allowedTools": loaded.get("allowedTools").cloned().unwrap_or(Value::Null),
            });
        }

        // MCP: this daemon syncs and calls the turn's servers
        // (`facts.mcpServers`, which admission always sends). A sandbox chat,
        // a Claude Code chat and an offline one have none.
        let own_mcp = facts.get("mcpServers").filter(|s| s.is_array() && !sandbox && !external && !managed).cloned();
        let mcp_tools = match &own_mcp {
            Some(configs) if !crate::connections::offline(&loaded) => {
                // Always the turn's own list: a server that left it (a plugin turned
                // off, the last one disabled) stops, and its tools go with it (#4337).
                shared.stores.mcp.sync(configs).await["specs"].clone()
            }
            _ => json!([]),
        };
        // The turn's composition: tools, context from disk, the system prompt.
        // Picture tools only where they can work: a local (not sandbox, not
        // Claude Code) chat on a computer with a picture model ready.
        // A cloud picture model can serve too: an enabled OpenRouter provider
        // (no network read here), in a chat that may reach the cloud.
        let cloud_pictures = !crate::connections::offline(&loaded)
            && str_at(&loaded, "models") != Some("local")
            && settings.get("providers").and_then(Value::as_array).is_some_and(|ps| {
                ps.iter().any(|p| str_at(p, "kind") == Some("openrouter") && p.get("enabled") != Some(&json!(false)))
            });
        let media = !sandbox
            && !external
            && !js::truthy(opts.get("noTools"))
            && match &self.media {
                Some(server) => cloud_pictures || !server.ready_media_models().await.is_empty(),
                None => false,
            };
        let video = !sandbox
            && !external
            && !js::truthy(opts.get("noTools"))
            && match &self.media {
                Some(server) => cloud_pictures || !server.ready_video_models().await.is_empty(),
                None => false,
            };
        let tool_input = json!({
            "media": media,
            "video": video,
            "simulators": !sandbox && !external && !crate::simulators::lendable().await.is_empty(),
            "systemPermissions": !sandbox && !external && crate::system_permission::gate().is_some(),
            "session": loaded,
            "offline": crate::connections::offline(&loaded),
            "orchestration": settings.get("orchestration").cloned().unwrap_or(Value::Null),
            "allowBrowserControl": spec.get("allowBrowserControl").cloned().unwrap_or(json!(false)),
            "mcpTools": mcp_tools,
            "decide": !sandbox && facts.get("decide") == Some(&Value::Bool(true)),
            "noTools": js::truthy(opts.get("noTools")),
            // Never in a turn nobody started: an automation cannot draft another.
            "automations": !sandbox && !external && !crate::claude_policy::is_unattended(opts),
        });
        let mut tools = turn::turn_tools(&tool_input);
        if managed {
            tools.retain(|tool| !matches!(turn::catalog::name(tool), "spawn_agent" | "validate_plugin"));
            for tool in &mut tools {
                if matches!(turn::catalog::name(tool), "bash" | "start_process") {
                    tool["parameters"]["properties"]["requires_dependencies"] = json!({
                        "type": "boolean",
                        "description": "Set true for a command that needs the saved dependency setup. If preparation has not succeeded, ask the user to prepare dependencies. This does not start setup."
                    });
                }
            }
        }
        // On Windows with Git for Windows, the shell tool says which POSIX
        // helpers its cmd.exe can run here (#4761). Fixed for the daemon's
        // life, so the cached prompt prefix stays the same.
        if !sandbox
            && let Some(note) = nekko_tools::host_shell_note()
            && let Some(bash) = tools.iter_mut().find(|t| turn::catalog::name(t) == "bash")
            && let Some(described) = bash.get("description").and_then(Value::as_str).map(|d| format!("{d}{note}"))
        {
            bash["description"] = Value::String(described);
        }
        let opted_in = loaded.get("orchestrate") == Some(&Value::Bool(true));
        let worker = shared.admitted && facts.get(orchestrate_state::WORKER_FACT) == Some(&Value::Bool(true));
        let swarm_lead = !worker
            && !sandbox
            && !external
            && !js::truthy(opts.get("noTools"))
            && orchestrate_state::swarm_lead(&loaded, settings);
        let coordination = if swarm_lead && opted_in {
            Some("swarm")
        } else {
            (opted_in && !worker).then(|| orchestrate_state::coordination_reason(&loaded, opts)).flatten()
        };
        let role = if shared.admitted
            && !sandbox
            && !external
            && !crate::connections::offline(&loaded)
            && self.dispatch.get().is_some()
            && (coordination.is_some() || worker)
        {
            // Admission sends only a subset of settings. Read the same exact
            // capability overrides that the worker router uses, without copying
            // the live settings or passing them into the prompt.
            let st = shared.stores.settings.store.clone();
            let saved = tokio::task::spawn_blocking(move || st.shared()).await.ok();
            let tiers = saved.as_ref().and_then(|s| s.pointer("/fusion/modelTiers"));
            orchestrate_state::turn_role(&store, &loaded, opts, facts, settings, &tools, tiers).await
        } else {
            None
        };
        let direct_opt_in = shared.admitted && opted_in && role.is_none();
        let swarm_child = str_at(&loaded, "parentSessionId").is_some()
            && settings.pointer("/orchestration/strategy").and_then(Value::as_str) == Some("swarm");
        if worker || swarm_child || direct_opt_in {
            tools.retain(|t| !matches!(turn::catalog::name(t), "spawn_agent" | "delegation_targets"));
        } else if role.is_none()
            && let Some(spawn) = tools.iter_mut().find(|t| turn::catalog::name(t) == "spawn_agent")
            && let Some(properties) = spawn.pointer_mut("/parameters/properties").and_then(Value::as_object_mut)
        {
            properties.remove("capability");
        }
        // A sandbox turn: only the container's tools, the copied folders as
        // `folder-N`, and no host context (attachments, guidelines, memory,
        // connectors, the index), as `admitTurn` and `sendChat` compose it.
        if sandbox {
            tools.retain(|t| turn::variants::SANDBOX_TOOLS.contains(&turn::catalog::name(t)));
        }
        if swarm_lead {
            tools.retain(|tool| orchestrate_state::coordinator_tool(turn::catalog::name(tool)));
        }
        // Use the model selected for this turn (including Auto and delegated turns).
        let turn_model = str_at(opts, "modelId").filter(|m| !js::trim(m).is_empty() && *m != "__auto__");
        let small_local = !sandbox && !external && turn_model.is_some_and(|m| small_local_model(&facts["provider"], m));
        let approach = turn::providers::tool_approach(&loaded, small_local);
        let local_code =
            !sandbox && !external && approach.code() && turn::providers::runs_a_local_model(&facts["provider"]);
        let performance_key = turn_model
            .filter(|_| local_code && !incognito)
            .map(|model| (str_at(&loaded, "profileId").unwrap_or_default().to_owned(), model.to_owned()));
        let hybrid = small_local
            || (local_code && execution_profile::assisted(turn_model.unwrap_or_default(), performance_key.as_ref()));
        // Code mode offers `search_tools` and `run_code` in place of the tools
        // a script can call. Small local models get the direct list by default.
        // What every chat shares first, so a new chat starts on a warm prompt
        // cache (#4764). Ordered before the split too: `run_code`'s index
        // follows the order of the tools it wraps.
        turn::plan::cache_order(&mut tools);
        let code_mode = if !sandbox && !external && approach.code() {
            let (direct, wrapped) = nekko_codemode::split(std::mem::take(&mut tools));
            tools = if hybrid {
                nekko_codemode::offer_with_core(direct, &wrapped)
            } else {
                nekko_codemode::offer(direct, &wrapped)
            };
            turn::plan::cache_order(&mut tools);
            (!wrapped.is_empty()).then(|| {
                let offered: Vec<Value> = tools
                    .iter()
                    .filter(|t| {
                        matches!(turn::catalog::name(t), nekko_codemode::SEARCH_TOOLS | nekko_codemode::RUN_CODE)
                            || nekko_codemode::is_core(t)
                    })
                    .cloned()
                    .collect();
                Arc::new(CodeMode { tally: Arc::new(nekko_codemode::Tally::new(&wrapped, &offered)), wrapped })
            })
        } else {
            None
        };
        // Without code mode the help passed no more tasks (docs/perf-history.md, #5987).
        let helped = small_local && code_mode.is_some();
        // Reuse this snapshot for the harness so the displayed default and the
        // launch setting cannot disagree if settings change before streaming.
        let claude_subagent_model = if claude_code {
            let st = shared.stores.settings.store.clone();
            let saved = tokio::task::spawn_blocking(move || st.shared()).await.unwrap_or_default();
            let providers = saved.get("providers").and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
            crate::subagent_model::claude_code_env(saved.get("orchestration"), providers, turn_model)
        } else {
            None
        };
        let mut strategy = if claude_code {
            json!({"tools": "claude-code", "orchestration": "external"})
        } else if agent_app {
            json!({"tools": "acp-agent", "orchestration": "external"})
        } else {
            let tools = if code_mode.is_some() {
                "code"
            } else if tools.is_empty() {
                "none"
            } else {
                "list"
            };
            let (orchestration, reason) = if worker {
                ("worker", None)
            } else if role.is_some() {
                ("coordinator", coordination)
            } else if swarm_lead {
                ("coordinator", Some("swarm"))
            } else if !opted_in {
                ("direct", Some("off"))
            } else if coordination.is_none() {
                ("direct", Some("not-needed"))
            } else {
                ("direct", Some("unavailable"))
            };
            let mut value = json!({"tools":tools, "orchestration":orchestration});
            if let Some(reason) = reason {
                value["reason"] = json!(reason);
            }
            // Code mode the chat did not choose: on by default.
            if code_mode.is_some() && approach == turn::providers::ToolApproach::Default {
                value["toolsDefault"] = json!("default");
            }
            value
        };
        if let Some(model) = turn_model {
            strategy["modelId"] = if claude_code {
                json!(nekko_agent::providers::claude_code::concrete_model_id(model))
            } else {
                json!(model)
            };
        }
        let can_delegate = tools
            .iter()
            .chain(code_mode.iter().flat_map(|code| code.wrapped.iter()))
            .any(|tool| turn::catalog::name(tool) == "spawn_agent");
        if claude_code || can_delegate {
            let model = if claude_code {
                claude_subagent_model.as_deref()
            } else {
                crate::subagent_model::planned_default(settings.get("orchestration"), turn_model)
            };
            if let Some(model) = model {
                strategy["subagentModelId"] = json!(model);
            } else {
                strategy["subagentsDeferred"] = json!(true);
            }
        }
        strategy_metrics(
            &mut strategy,
            opts,
            facts,
            &loaded,
            (!external).then(|| (tools.len(), code_mode.as_ref().map_or(0, |code| code.wrapped.len()))),
        );
        let workspaces: Vec<Value> = if sandbox {
            turn::variants::sandbox_workspaces(&loaded)
        } else {
            facts.get("workspaces").and_then(Value::as_array).cloned().unwrap_or_default()
        };
        let data_dir = Some(shared.stores.scope.dir().to_path_buf());
        let parts = if sandbox {
            ContextParts::default()
        } else {
            let (loaded, opts, facts, workspaces) = (loaded.clone(), opts.clone(), facts.clone(), workspaces.clone());
            let parts = tokio::task::spawn_blocking(move || {
                context_block(&loaded, &opts, &facts, &workspaces, data_dir.as_deref())
            });
            // Reading an attached scan can take a minute; Stop does not wait for it.
            tokio::select! {
                parts = parts => parts.unwrap_or_default(),
                _ = shared.cancel.cancelled() => ContextParts::default(),
            }
        };
        let execution_mode = match str_at(&loaded, "executionMode") {
            Some(m) => m.to_string(),
            None if loaded.get("gitIsolation") == Some(&Value::Bool(false)) => "unified".into(),
            None => "worktree".into(),
        };
        let notices: Vec<Value> = loaded
            .get("gitWorktrees")
            .and_then(Value::as_object)
            .map(|m| m.values().map(|w| json!(w.get("notice").map(js::display).unwrap_or_default())).collect())
            .unwrap_or_default();
        // The prompt's tool-specific instructions follow what the chat can do,
        // so a tool behind `run_code` keeps them.
        let prompt_tools: Vec<&Value> = tools
            .iter()
            .chain(code_mode.iter().flat_map(|c| c.wrapped.iter()))
            // The coordinator replaces the legacy delegation hint, which can
            // describe concurrent execution and interpolate routing settings.
            .filter(|t| role.is_none() || turn::catalog::name(t) != "spawn_agent")
            // Told to plan, a small local model writes the plan out as its reply.
            .filter(|t| !helped || turn::catalog::name(t) != "update_plan")
            .collect();
        let mut system = turn::turn_system_prompt(&json!({
            "workspaces": workspaces,
            "tools": prompt_tools,
            "settings": settings,
            "sandbox": sandbox,
            "executionMode": execution_mode,
            "worktreeNotices": notices,
            "contextBlock": &parts.stable,
            "platform": facts.get("platform").cloned().unwrap_or(json!(std::env::consts::OS)),
            "savedPromptIds": loaded.get("savedPromptIds").cloned().unwrap_or(Value::Null),
            "automationFix": loaded.get("automationFix").cloned().unwrap_or(Value::Null),
            "promptProfile": facts.pointer("/promptProfile/profile").cloned().unwrap_or(Value::Null),
            "optimizedPrompt": facts.pointer("/promptProfile/optimized") == Some(&Value::Bool(true)) && !external && !sandbox && optimized_workflow,
        }));
        if hybrid && code_mode.is_some() {
            system.push_str("\n\nUse direct tools for single actions. Use QuickJS only for combinations. No Buffer or Node APIs. Act before narrating. Change method after failure. Verify each item; report blockers.");
        }
        if code_mode.as_ref().is_some_and(|m| m.wrapped.iter().any(|t| turn::catalog::name(t) == "bash")) {
            system.push_str("\nIn run_code use await tools.exec({program:'git',args:['status']}) for simple commands. Returns {stdout,stderr,exitCode} on success. Same shell permissions; use forward slashes. Filter JSON.parse(stdout) in JS instead of inline jq.");
        }
        if swarm_lead && !tools.iter().any(|tool| turn::catalog::name(tool) == "spawn_agent") {
            system.push_str("\n\nSwarm lead: delegation is unavailable on this turn. Report the blocker instead of doing the work yourself.");
        }
        let role_guard = role.as_ref().map(|role| (role.worker, role.projected_children.clone()));
        let dynamic_role = role.map(|role| {
            system.push_str("\n\n");
            system.push_str(&role.instruction);
            role.context
        });

        if shared.cancel.is_cancelled() {
            return json!({ "early": true });
        }

        // The user's input, saved before the reply starts. A wake-up has none.
        let wake = spec.get("wake") == Some(&Value::Bool(true));
        let mut session_value = loaded;
        let messages_before = session_value.get("messages").and_then(Value::as_array).map_or(0, Vec::len);
        if !wake {
            turn::apply_turn_input(&mut session_value, opts, nekko_js::now_ms());
        }
        if shared.admitted
            && !wake
            && facts.get("providerError").is_none_or(|v| v.is_null())
            && let Some(messages) = session_value["messages"].as_array_mut()
            && let Some(input) = messages
                .get_mut(messages_before..)
                .and_then(|m| m.iter_mut().rfind(|m| str_at(m, "role") == Some("user")))
        {
            input["turnStrategy"] = strategy;
        }
        keep_turn_context(&mut session_value, messages_before, parts);
        // Attach fresh role data to this request's user message only. A spawn
        // resume has no new input; use its latest user message for this run.
        let role_context = dynamic_role.and_then(|data| {
            let messages = session_value["messages"].as_array()?;
            let relevant = if js::truthy(opts.get("resume")) || js::truthy(opts.get("regenerate")) {
                messages.as_slice()
            } else {
                messages.get(messages_before..)?
            };
            let id = relevant.iter().rfind(|m| str_at(m, "role") == Some("user"))?.get("id")?;
            Some((id.clone(), data))
        });
        let session = Arc::new(Mutex::new(session_value));
        let queued = spec.get("queued").filter(|q| !q.is_null());
        if let Some(q) = queued.cloned() {
            let (st, sess) = (store.clone(), session.clone());
            let saved = tokio::task::spawn_blocking(move || {
                let index = q.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
                st.save_turn(&mut lock(&sess), Some((index, q.get("item").unwrap_or(&Value::Null))))
            })
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
            if let Err(e) = saved {
                return early(&e);
            }
            // The claim wrote the queue, never an incognito transcript: that is held.
            if incognito {
                store.hold_incognito(&session);
            }
        } else {
            persist(&store, &session, incognito).await;
        }
        // Other windows did not initiate this send. Only this save starts a turn;
        // ordinary metadata (such as a title after done) must not restart it.
        if queued.is_some() || !incognito {
            say(json!({ "type": "session_meta", "sessionId": session_id, "turnStarted": true }));
        }

        let config: Result<ProviderConfig, String> = match (facts.get("provider"), str_at(facts, "providerError")) {
            (_, Some(e)) => Err(e.to_string()),
            (Some(p), None) => serde_json::from_value(p.clone()).map_err(|e| format!("provider: {e}")),
            (None, None) => Err("Provider not configured or disabled.".into()),
        };
        let config = match config {
            Ok(c) => c,
            Err(e) if e == nekko_agent::providers::chatgpt::SIGN_IN_REQUIRED => {
                say(
                    json!({ "type": "error", "sessionId": session_id, "message": e, "providerId": opts.get("providerId") }),
                );
                return json!({ "early": true });
            }
            Err(e) => return early(&e),
        };

        // Check paid turns before writing the running marker. Subscription and
        // local inference stay available even if the monetary cap is zero.
        let attribution = usage_attribution(opts, &lock(&session));
        let policy = shared.stores.settings.store.shared();
        let billing = &facts["account"];
        let kind = billing["kind"].as_str().unwrap_or_default();
        if needs_spend_check(&policy, billing, &attribution) {
            let result = shared.stores.accounts.route("usage:summary", &[]).await;
            let Ok(summary) = result else { return early("Could not check the spending limit. Try again.") };
            let month = &summary["spending"];
            if spend_blocked(month, kind) {
                return early(
                    "Monthly API spending limit reached. Use a subscription or a local model, or change the limit in Settings.",
                );
            }
        }

        // On disk while the turn runs, so a restart knows it was cut off.
        // `afterMessageId` is the last message before the turn's own (its
        // prompt, or for a wake-up the end of the turn before it), where a
        // window stops the saved transcript while it draws the live reply.
        // A Continue of a reply the internet cut off, or the user stopped, is read before
        // its failure is cleared: an agent app then gets "continue", not the prompt again.
        let mut carry_on = None;
        if let Some(obj) = lock(&session).as_object_mut() {
            if opts.get("resume") == Some(&Value::Bool(true)) {
                carry_on = CarryOn::of(obj, str_at(opts, "providerId"));
            }
            let mut run = json!({ "startedAt": nekko_js::now_ms() });
            // Which provider a Stop stopped, for the Continue after it.
            if let Some(provider) = str_at(opts, "providerId") {
                run["providerId"] = json!(provider);
            }
            if let Some(id) =
                obj.get("messages").and_then(Value::as_array).and_then(|m| m.last()).and_then(|m| m.get("id"))
            {
                run["afterMessageId"] = id.clone();
            }
            if worker && let (Some(parent), Some(call)) = (obj.get("parentSessionId"), obj.get("spawnCallId")) {
                run["spawnParentId"] = parent.clone();
                run["spawnCallId"] = call.clone();
            }
            if !worker
                && !incognito
                && !crate::claude_policy::is_unattended(opts)
                && !shared.unattended.is_on()
                && crate::recovery::enabled(&shared.stores.settings.store.shared(), &shared.session_id)
            {
                run["recoveryId"] = json!(shared.turn_id);
            }
            obj.insert("activeRun".into(), run);
            obj.remove("turnFailure");
        }
        persist(&store, &session, incognito).await;
        // A wake-up saved no prompt, so nothing has told the windows a turn began.
        if wake && !incognito {
            say(json!({ "type": "session_meta", "sessionId": session_id }));
        }

        let turn_from = lock(&session).get("messages").and_then(Value::as_array).map_or(0, Vec::len);
        let started_at = nekko_js::now_ms();
        let mut identity = Map::new();
        identity.insert("providerId".into(), opts.get("providerId").cloned().unwrap_or(Value::Null));
        identity.insert("modelId".into(), opts.get("modelId").cloned().unwrap_or(Value::Null));
        if let Some(e) = facts.get("statsEffort").filter(|v| !v.is_null()) {
            identity.insert("effort".into(), e.clone());
        }
        // This daemon accounts every turn (admission always sends `facts.account`).
        let account = shared.stores.accounts.admitted_account(spec);
        let forwarder = tokio::spawn(forward(
            rx,
            Forward {
                account: (shared.stores.accounts.clone(), account.clone(), attribution),
                hub: hub.clone(),
                store: store.clone(),
                session: session.clone(),
                incognito,
                session_id: session_id.clone(),
                provider_id: config.id.clone(),
                stats: turn::TurnStats::new(identity, started_at as f64),
                code_mode: code_mode.as_ref().map(|c| c.tally.clone()),
                turn_from,
                started_at,
                last_error: shared.last_error.clone(),
                cancel: shared.cancel.clone(),
                interrupted: shared.interrupted.clone(),
                cut: shared.cut.clone(),
                latest: shared.latest.clone(),
                phase: shared.phase.clone(),
            },
        ));

        if config.kind == ProviderKind::ClaudeCode {
            let mode = str_at(&lock(&session), "mode")
                .map(str::to_string)
                .or_else(|| shared.default_mode.clone())
                .unwrap_or_else(|| "guardrails".into());
            let slot = match slot {
                Some(slot) => slot,
                None => self.harness.take(&session_id).await,
            };
            self.claude_code_turn(
                hub,
                shared,
                slot,
                &store,
                &session,
                incognito,
                &workspaces,
                opts,
                &facts["provider"],
                &mode,
                str_at(facts, "effort"),
                claude_subagent_model,
                wake,
                carry_on,
            )
            .await;
            let summary = self.end_turn(&store, shared, &session, forwarder, incognito).await;
            if self.auto_continue_wanted(&shared.session_id, &summary, incognito).await
                && self.claude_allows(&facts["provider"], "unattended_runs").await
            {
                mark_auto_continue(&store, &session, incognito).await;
            }
            return summary;
        }
        if config.kind == ProviderKind::AcpAgent {
            self.agent_app_turn(
                hub,
                shared,
                &store,
                &session,
                incognito,
                &workspaces,
                opts,
                &facts["provider"],
                carry_on,
            )
            .await;
            let summary = self.end_turn(&store, shared, &session, forwarder, incognito).await;
            if self.auto_continue_wanted(&shared.session_id, &summary, incognito).await
                && agent_app::gate_turn(&facts["provider"], &json!({ "unattended": true })).is_ok()
            {
                mark_auto_continue(&store, &session, incognito).await;
            }
            return summary;
        }

        // Privacy Shield: a cloud model gets placeholders for private values.
        let shield = crate::privacy::shield_for(&lock(&session), settings, &facts["provider"]);
        // Only an admitted local-model Expert override can disable thinking.
        // Legacy session flags (and off facts on cloud turns) never take effect.
        let thinking = config.kind != ProviderKind::Llamacpp
            || config.managed_cache_prompt != Some(true)
            || facts.get("thinking") != Some(&json!(false));
        let measure = cfg!(any(target_os = "windows", target_os = "linux"))
            && matches!(
                config.kind,
                ProviderKind::Llamacpp | ProviderKind::Ollama | ProviderKind::Lmstudio | ProviderKind::Vllm
            )
            && reqwest::Url::parse(&config.base_url)
                .ok()
                .is_some_and(|u| matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")));
        let provider = create_provider(config);
        // An Anthropic API key's own rate limits, read off each response.
        let client = if let Some(key) = str_at(facts, "apiLimitsKey").map(str::to_string) {
            let accounts = shared.stores.accounts.clone();
            ProviderClient::with_headers(
                provider,
                Arc::new(move |headers: &Vec<(String, String)>| {
                    accounts.record_api_headers(&key, headers);
                }),
            )
        } else {
            ProviderClient::new(provider)
        };
        let client = if measure { client.metered(shared.stores.accounts.clone()) } else { client };
        let client = ShieldedClient::new(client, shield.clone());
        let assignment_offered = role_guard.is_some() && !worker;
        let role_guard = role_guard.map(|(worker, projected_children)| orchestrate_state::LiveRole {
            store: store.clone(),
            settings: shared.stores.settings.store.clone(),
            session_id: session_id.clone(),
            worker,
            projected_children,
        });
        let client = orchestrate_state::TurnContextClient { inner: client, context: role_context, live: role_guard };
        // An automation's turn on a model on this computer steps aside for the
        // person at it (background.rs); any other turn runs as it is.
        let gate = crate::background::Mode::from_opts(opts)
            .filter(|_| facts.get("provider").is_some_and(crate::admission::offline_provider_allowed))
            .and_then(|mode| self.background.get().map(|b| b.gate(mode) as Arc<dyn crate::chat_client::YieldGate>));
        let client = crate::chat_client::YieldingClient::new(client, gate);
        let internet =
            crate::connectivity::needs_internet(&facts["provider"]) && !crate::connections::offline(&lock(&session));
        let sink = self.connectivity_sink(&store, hub, &session_id, incognito);
        let _connectivity = if internet {
            Some(self.connectivity.observe(&session_id, shared.cancel.clone(), sink.clone()).await)
        } else {
            None
        };
        let allowed: crate::connectivity::Allowed = {
            let admitted = lock(&session);
            let (settings, st, sid, pid, spid, smid) = (
                shared.stores.settings.store.clone(),
                store.clone(),
                session_id.clone(),
                opts["providerId"].clone(),
                admitted.get("providerId").cloned(),
                admitted.get("modelId").cloned(),
            );
            Arc::new(move || {
                let (settings, st, sid, pid, spid, smid) =
                    (settings.clone(), st.clone(), sid.clone(), pid.clone(), spid.clone(), smid.clone());
                Box::pin(async move {
                    tokio::task::spawn_blocking(move || {
                        let settings = settings.shared();
                        if settings.get("autoResumeOnInternetRestore") != Some(&Value::Bool(true))
                            && !crate::recovery::enabled(&settings, &sid)
                        {
                            return false;
                        }
                        let provider =
                            settings["providers"].as_array().and_then(|ps| ps.iter().find(|p| p["id"] == pid));
                        if !provider.is_some_and(|p| p["enabled"] == true) {
                            return false;
                        }
                        st.meta(&sid).is_some_and(|s| {
                            !js::truthy(s.get("archivedAt"))
                                && !js::truthy(s.get("offline"))
                                && nekko_net::allowed("model-providers")
                                && s.get("providerId") == spid.as_ref()
                                && s.get("modelId") == smid.as_ref()
                        })
                    })
                    .await
                    .unwrap_or(false)
                })
            })
        };
        let client = crate::connectivity::ConnectedClient::new(
            client,
            internet.then(|| self.connectivity.clone()),
            allowed,
            sink,
        );
        // In code mode the tools behind `run_code` are still this chat's tools.
        let names: HashSet<String> = tools
            .iter()
            .chain(code_mode.iter().flat_map(|c| c.wrapped.iter()))
            .map(|t| turn::catalog::name(t).to_string())
            .collect();
        // Only where the chat has something to do the work with.
        let assist = (helped && ["write_file", "edit_file", "bash"].iter().any(|n| names.contains(*n)))
            .then(|| {
                // A chat whose effort was picked thinks as it was told to.
                let picked = str_at(facts, "effort").is_some_and(|e| !e.is_empty() && e != "normal");
                crate::small_model::Assist::new(str_at(opts, "text").unwrap_or_default(), picked)
            })
            .flatten();
        let mode = str_at(&lock(&session), "mode")
            .map(str::to_string)
            .or_else(|| shared.default_mode.clone())
            .unwrap_or_else(|| "guardrails".into());
        // A sandbox turn runs no hooks and no built-in tool here: everything goes to its container.
        let read_only: Vec<String> = lock(&session)
            .get("readOnlyFolders")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
            .unwrap_or_default();
        let native = if sandbox {
            None
        } else {
            native_context(self, shared, settings, &workspaces, &mode, &session_id).map(|mut ctx| {
                ctx.read_only_roots = read_only;
                let profile_stores = shared.stores.clone();
                let session_id = shared.session_id.clone();
                let states = self.dependency_setup.clone();
                let deny = ctx.deny.clone();
                ctx.launch_policy = Some(Arc::new(move |cwd, required| {
                    let (stores, id, states, deny) =
                        (profile_stores.clone(), session_id.clone(), states.clone(), deny.clone());
                    Box::pin(async move {
                        tokio::task::spawn_blocking(move || {
                            let settings = stores.settings.store.shared();
                            if !managed
                                && settings.get("dependencyProjects").is_none()
                                && !crate::dependency_manager::reserved_cwd(&cwd)
                            {
                                return Ok(None);
                            }
                            let chat = stores.sessions.get(&id).ok_or("Session not found.")?;
                            crate::dependency_manager::for_command(
                                &chat,
                                &settings,
                                stores.scope.dir(),
                                &states,
                                &cwd,
                                required,
                                &deny,
                            )
                        })
                        .await
                        .map_err(|e| e.to_string())?
                    })
                }));
                // A model on this computer, or one with a small context window,
                // gets a shorter shell result and the whole output in a file (#4765).
                let local = facts.get("provider").is_some_and(|p| {
                    crate::admission::offline_provider_allowed(p)
                        || p.get("kind").and_then(Value::as_str).is_some_and(nekko_turn::providers::is_local_kind)
                });
                let window = facts.get("contextWindow").and_then(Value::as_f64);
                ctx.limits = nekko_tools::BashLimits::for_small_context(local, window);
                if small_local {
                    ctx.syntax = Some(crate::small_model::syntax_problem);
                }
                ctx
            })
        };
        // Its own statement: the session lock must be released before the
        // fields below take it again.
        let taint = {
            let s = lock(&session);
            crate::taint::Taint::of_chat(&s, settings.get("approachSkills"), shared.stores.scope.dir())
        };
        let runner = TurnTools {
            performance_key,
            checkout: (shared.admitted && !sandbox && !incognito && {
                let chat = lock(&session);
                !crate::connections::offline(&chat)
                    && crate::worktrees::execution_mode(&chat) == "worktree"
                    && crate::worktrees::pending(&chat)
            })
            .then(tokio::sync::OnceCell::new),
            sandbox: sandbox.then(|| self.sandboxes.clone()),
            // The decision runner the host picked; the local one is this daemon's.
            decide: (facts.get("decideWith").and_then(Value::as_str) == Some("local")).then(|| self.decide.clone()),
            hub: hub.clone(),
            spawn: !worker && facts.get("spawn") == Some(&Value::Bool(true)),
            mcp: own_mcp.is_some().then(|| shared.stores.mcp.clone()),
            mode: mode.clone(),
            sandbox_mode: settings.get("sandboxMode").and_then(Value::as_str).map(str::to_string),
            turns: self.clone(),
            shared: shared.clone(),
            store: store.clone(),
            session: session.clone(),
            names,
            code: code_mode,
            assist,
            native,
            hooks: facts.get("hookRules").is_some_and(Value::is_array) && !sandbox && !managed,
            managed,
            hook_cwd: workspaces.first().and_then(|w| str_at(w, "path")).map(str::to_string).unwrap_or_else(|| {
                std::env::current_dir().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default()
            }),
            incognito,
            allow_browser: spec.get("allowBrowserControl") == Some(&Value::Bool(true)),
            training: js::truthy(lock(&session).get("trainingRunId")),
            provider_id: spec["opts"].get("providerId").cloned().unwrap_or(Value::Null),
            model_id: spec["opts"].get("modelId").cloned().unwrap_or(Value::Null),
            parent_effort: shared.admitted.then(|| str_at(facts, "effort").map(str::to_owned)).flatten(),
            assignment_offered,
            swarm_lead,
            allow_spawn: turn::plan::allows_spawn(settings.get("orchestration")),
            decide_with: facts.get("decideWith").and_then(Value::as_str).map(str::to_string),
            unattended_ms: (settings.get("unattendedQuestionMinutes").and_then(Value::as_f64).unwrap_or(0.0).max(0.0)
                * 60_000.0) as u64,
            taint: Mutex::new(taint),
        };

        let mut history: Vec<Value> =
            lock(&session).get("messages").and_then(Value::as_array).cloned().unwrap_or_default();
        let events = shared.events.clone();
        let latest = shared.latest.clone();
        let str_of = |v: &Value, k: &str| str_at(v, k).map(str::to_string);
        // A photo for our own model that has no projector yet: answer once it lands.
        let mut image_input = facts.get("imageInput").and_then(Value::as_bool);
        if let (Some(false), Some(downloads), Some(model)) = (image_input, &self.downloads, str_at(opts, "modelId"))
            && facts.pointer("/provider/managedCachePrompt") == Some(&json!(true))
            && history.iter().any(|m| m["images"].as_array().is_some_and(|i| !i.is_empty()))
        {
            tokio::select! {
                sees = downloads.can_see_by_now(model) => image_input = Some(sees),
                () = shared.cancel.cancelled() => {}
            }
        }
        let run = RunOptions {
            session_id: session_id.clone(),
            model: str_of(opts, "modelId").unwrap_or_default(),
            system,
            history: &mut history,
            tools,
            temperature: facts.get("temperature").and_then(Value::as_f64),
            effort: str_of(facts, "effort"),
            think: Some(thinking),
            prompt_caching: Some(true),
            max_history_turns: opts.get("maxHistoryTurns").and_then(Value::as_f64),
            context_window: facts.get("contextWindow").and_then(Value::as_f64).filter(|w| *w > 0.0),
            max_output_tokens: None,
            image_input,
            resume: opts.get("resume") == Some(&json!(true)),
            cancel: shared.cancel.clone(),
            steering: shared.steering.clone(),
        };
        let mut emit = |event: Value, transcript: &[Value]| {
            if is_checkpoint(&event) {
                *lock(&latest) = Some(transcript.to_vec());
            }
            let _ = events.send(Out::Loop(event, None));
        };
        let reply = if lightweight_recovery_requested(opts) {
            nekko_loop::run::run_lightweight_recovery(run, &client, &runner, &mut emit).await
        } else {
            nekko_loop::run::run_workflow(run, &client, &runner, &mut emit, workflow).await
        };
        if worker {
            *lock(&shared.worker_reply) = Some(reply);
        }
        drop(runner);
        // What the shield hid, by kind and never by value, for the engine log.
        if let Some(shield) = &shield {
            let counts = shield.lock().unwrap_or_else(|e| e.into_inner()).counts_by_kind();
            if !counts.is_empty() {
                crate::logs::note(&format!("privacy shield: replaced {counts:?}"));
                shared.audit(json!({ "type": "redactions", "counts": counts }));
            }
        }
        self.end_turn(&store, shared, &session, forwarder, incognito).await
    }

    /// A Claude Agent turn: the chat's Claude Code child (started, reused or
    /// resumed) runs it, and its stream becomes this turn's events and
    /// transcript, checkpointed as a Nekko turn is. Stop and Steer reach it
    /// through the turn's own cancel and steering (nekko_harness::run_turn).
    /// A `wake` turn writes nothing: it reads what the child started on its
    /// own, up to its `result`.
    #[allow(clippy::too_many_arguments)]
    async fn claude_code_turn(
        self: &Arc<Self>,
        hub: &Hub,
        shared: &Arc<Shared>,
        mut slot: tokio::sync::OwnedMutexGuard<crate::harness::Slot>,
        store: &Arc<SessionStore>,
        session: &Arc<Mutex<Value>>,
        incognito: bool,
        workspaces: &[Value],
        opts: &Value,
        provider: &Value,
        mode: &str,
        effort: Option<&str>,
        subagent_model: Option<String>,
        wake: bool,
        carry_on: Option<CarryOn>,
    ) {
        use crate::harness::{INTERRUPT_GRACE, Wanted, permission_mode, provider_account};
        use nekko_harness::{Mapped, Mapper, SessionStart, TurnExit, TurnInput};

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
        let user = history.iter().rev().find(|m| str_at(m, "role") == Some("user")).cloned();
        if user.is_none() && !wake {
            return fail("There is no message to send.", &history);
        }
        let paths: Vec<PathBuf> =
            workspaces.iter().filter_map(|w| str_at(w, "path")).filter(|p| !p.is_empty()).map(PathBuf::from).collect();
        let Some((cwd, _)) = paths.split_first() else {
            return fail("A Claude subscription chat needs a workspace folder to run in.", &history);
        };
        // The folders the chat may reach, as they stand now, with the run
        // folder first (Claude Code's working directory). Claude Code reaches
        // only these: the rest ride along as extra directories. Nothing else is
        // granted (not ~/.nekko either); any other path asks through the bridge.
        let mut roots = vec![cwd.clone()];
        roots.extend(self.live_roots(&session_id, &paths).into_iter().filter(|p| p != cwd));
        let add_dirs = roots[1..].to_vec();
        // The provider's Claude Code account. Its sessions live in its own
        // folder, so one saved under another account (the chat switched) is
        // not resumed: the next launch starts a new Claude Code session.
        let account = provider_account(provider).map(str::to_string);
        let config_dir = match nekko_harness::account_config_dir(account.as_deref()) {
            Ok(dir) => dir,
            Err(e) => return fail(&e, &history),
        };
        let own_settings_only = {
            let (cwd, add_dirs, config_dir) = (cwd.clone(), add_dirs.clone(), config_dir.clone());
            let profile = shared.stores.scope.dir().to_path_buf();
            tokio::task::spawn_blocking(move || {
                // Trusted in Claude Code, or in the chat (folder_trust.rs).
                let trusted = nekko_harness::TrustedFolders::read(&profile);
                nekko_harness::leave_out_folder_settings(&cwd, &add_dirs, config_dir.as_deref(), &trusted)
            })
            .await
            .unwrap_or(true)
        };
        let wanted = Wanted {
            cwd: cwd.clone(),
            add_dirs,
            // A chat saved on a family alias runs on that family's newest model.
            model: str_at(opts, "modelId")
                .filter(|m| !js::trim(m).is_empty())
                .map(nekko_agent::providers::claude_code::concrete_model_id),
            // `normal` means no choice was made: Claude Code's own setting stands.
            effort: effort.filter(|e| *e != "normal").map(str::to_string),
            permission_mode: permission_mode(mode),
            config_dir,
            subagent_model,
            private: incognito,
            own_settings_only,
            chat_env: nekko_tools::procenv::chat_tmp_env(shared.stores.scope.dir().to_str(), Some(session_id.as_str())),
            // Claude Code runs on its own system prompt; Nekko's note is added
            // after it only where the Claude policy allows (`context_note`).
            system_note: self.claude_allows(provider, "context_note").await.then(claude_system_note),
        };
        let same_account = |s: &Value| str_at(s, "claudeCodeAccount") == account.as_deref();
        let set_account = |obj: &mut serde_json::Map<String, Value>| match &account {
            Some(a) => obj.insert("claudeCodeAccount".into(), json!(a)),
            None => obj.shift_remove("claudeCodeAccount"),
        };

        // One turn per chat at a time: the slot stays taken until the end.
        // A wake-up reads the child that woke, whatever it was launched with:
        // its work is already running, and a change of model, mode or folders
        // applies at the next message (#1408).
        // Nekko's own tools ride on the same bridge, only where the Claude
        // policy allows them for this provider's auth (`nekko_tools`); the
        // watch also needs its wake-up allowed (`unattended_runs`). Never
        // in incognito or training-run chats, as in a Nekko engine chat.
        let training = js::truthy(lock(session).get("trainingRunId"));
        let mut tools = Vec::new();
        if !incognito
            && !training
            && self.claude_allows(provider, "nekko_tools").await
            && self.claude_allows(provider, "unattended_runs").await
        {
            tools.push(crate::harness::BRIDGE_WATCH.to_string());
        }
        let title_session = lock(session).clone();
        if !incognito && self.claude_title_allowed(provider, &title_session).await {
            tools.push(crate::harness::BRIDGE_TITLE.to_string());
        }
        // The picture tools, where a picture model is ready on this computer.
        if !incognito
            && !training
            && self.claude_allows(provider, "nekko_tools").await
            && let Some(server) = &self.media
            && !server.ready_media_models().await.is_empty()
        {
            tools.extend(crate::harness::BRIDGE_MEDIA.iter().map(|t| t.to_string()));
        }
        // Asking to control another app, on a Mac.
        if !training && crate::system_permission::gate().is_some() && self.claude_allows(provider, "nekko_tools").await
        {
            tools.push(turn::system_permission::REQUEST_SYSTEM_PERMISSION.to_string());
        }
        // Reserving a simulator, on a computer that has any.
        if !incognito
            && !training
            && self.claude_allows(provider, "nekko_tools").await
            && !crate::simulators::lendable().await.is_empty()
        {
            tools.push(turn::plan::SIMULATOR.to_string());
        }
        // A clip wakes the chat later: it also needs the wake-up allowed, as the watch does.
        if !incognito
            && !training
            && self.claude_allows(provider, "nekko_tools").await
            && self.claude_allows(provider, "unattended_runs").await
            && let Some(server) = &self.media
            && !server.ready_video_models().await.is_empty()
        {
            tools.push(crate::media_tools::VIDEO_TOOL.to_string());
        }
        // Nekko's tools reach Claude Code through the tool bridge
        // (`nekko-agent mcp --bridge`); with no CLI to run it, the chat runs
        // without them. Permissions never depend on it.
        if !tools.is_empty() && !self.harness.bridge_available() {
            tools.clear();
        }
        // A child launched with other Nekko tools is relaunched (a provider
        // switch, or the policy changed), so its bridge lists the right ones.
        let same_tools = self.harness.bridge_tools(&session_id).unwrap_or_default() == tools;
        let usage_account = self.claude_policy.as_ref().and_then(|policy| policy.usage_account(provider));
        let same_usage_account = slot.usage_account == usage_account;
        let mut reuse = slot
            .session
            .as_mut()
            .is_some_and(|s| s.alive() && (wake || (wanted.matches(&s.spec) && same_tools && same_usage_account)));
        // A new model or permission mode applies to the live child, as Claude
        // Code's own `/model` does, rather than costing a relaunch.
        if !reuse
            && !wake
            && same_tools
            && same_usage_account
            && let Some(child) = slot.session.as_mut()
            && child.alive()
            && let Some(switch) = wanted.live_switch(&child.spec)
        {
            reuse = crate::harness::switch_live(child, &switch).await;
        }
        if wake && !reuse {
            // The child that woke is gone: drop it, or its unread line would
            // wake the chat again at once.
            slot.session = None;
            return;
        }
        // A private child's conversation ends with it: whatever is launched in
        // its place has not seen it, even one that resumes an earlier session.
        let mut unseen = false;
        if !reuse {
            unseen = slot.session.take().is_some_and(|child| child.spec.private);
            let bin = match nekko_harness::locate(None).await {
                Ok(bin) => bin,
                Err(e) => return fail(&e, &history),
            };
            let stored = {
                let s = lock(session);
                str_at(&s, "claudeCodeSessionId").filter(|_| same_account(&s)).map(str::to_string)
            };
            let mut spec = wanted.launch(bin, stored.as_deref());
            // What it starts (a build's daemons too) names this chat (owners::CHAT_ENV).
            spec.env.push((nekko_tools::owners::CHAT_ENV.into(), Some(session_id.clone())));
            // Every permission prompt comes to Nekko on the child's own stream
            // (`can_use_tool`), answered by this turn's host below.
            spec.permission_prompt_tool = Some(nekko_harness::STDIO_PROMPTS.into());
            // Nekko's tools, where offered, ride on a per-chat MCP server.
            if tools.is_empty() {
                self.harness.drop_bridge(&session_id);
            } else {
                match self.harness.prepare_bridge_with(
                    &session_id,
                    &self.profiles.locate(&session_id).0,
                    &roots,
                    &tools,
                ) {
                    Ok(config) => spec.mcp_config = Some(config),
                    Err(e) => return fail(&e, &history),
                }
            }
            if let SessionStart::New(id) = &spec.session
                && !spec.private
            {
                // Saved before the launch, so a crash mid-turn still resumes.
                if let Some(obj) = lock(session).as_object_mut() {
                    obj.insert("claudeCodeSessionId".into(), json!(id));
                    set_account(obj);
                }
                persist(store, session, incognito).await;
            }
            if own_settings_only {
                // One fixed id: the chat says it once, however often it relaunches.
                let mut notice = crate::connectivity::notice("folderSettings", nekko_harness::FOLDER_SETTINGS_LEFT_OUT);
                notice["id"] = json!("claude_folder_settings");
                self.connectivity_sink(store, hub, &session_id, incognito)(notice).await;
            }
            // A cold start says nothing for seconds (hooks, the user's MCP servers): name the wait.
            hub.publish(
                "agent:event",
                json!({ "type": "claude_code_phase", "sessionId": session_id, "phase": "launching" }),
                false,
            );
            match nekko_harness::Session::spawn(spec) {
                Ok(mut child) => {
                    nekko_tools::owners::note_chat(child.pid(), Some(&session_id), Some("Claude Code"));
                    self.harness.note_child(&session_id, &child);
                    // How many background tasks it runs, for the chat to show between turns.
                    let harness = Arc::downgrade(&self.harness);
                    let hub = lock(&self.wakes).get(&session_id).map(|(_, hub)| hub.clone());
                    let id = session_id.clone();
                    child.on_background_change(move |n, watchers, items| {
                        if let Some(h) = harness.upgrade() {
                            h.note_background(&id, n, watchers);
                        }
                        if let Some(hub) = &hub {
                            // names: backward-compat list of non-agent descriptions
                            let names: Vec<&str> = items.iter().filter_map(|i| i["name"].as_str()).collect();
                            let event = json!({
                                "type": "claude_code_background",
                                "sessionId": id,
                                "tasks": n,
                                "names": names,
                                "items": items,
                            });
                            hub.publish("agent:event", event, false);
                        }
                    });
                    // Publish tool_output_chunk events for Claude Code task output.
                    let hub_to = lock(&self.wakes).get(&session_id).map(|(_, hub)| hub.clone());
                    let id_to = session_id.clone();
                    child.on_task_output(move |tool_use_id, chunk| {
                        if let Some(hub) = &hub_to {
                            hub.publish(
                                "agent:event",
                                json!({
                                    "type": "tool_output_chunk",
                                    "sessionId": id_to,
                                    "toolCallId": tool_use_id,
                                    "chunk": chunk,
                                }),
                                false,
                            );
                        }
                    });
                    // Publish tool_task_started so the UI card knows a CC task_id.
                    let hub_ts = lock(&self.wakes).get(&session_id).map(|(_, hub)| hub.clone());
                    let id_ts = session_id.clone();
                    child.on_task_started_event(move |tool_use_id, task_id| {
                        if let Some(hub) = &hub_ts {
                            hub.publish(
                                "agent:event",
                                json!({
                                    "type": "tool_task_started",
                                    "sessionId": id_ts,
                                    "toolCallId": tool_use_id,
                                    "taskId": task_id,
                                }),
                                false,
                            );
                        }
                    });
                    // Register the child's control queue so stop_task / background_task
                    // can inject requests while the child lives.
                    lock(&self.control_queues).insert(session_id.clone(), Arc::downgrade(&child.pending_controls));
                    slot.session = Some(child);
                    slot.usage_account = usage_account;
                }
                Err(e) => return fail(&format!("Could not start Claude Code: {e}"), &history),
            }
        }
        let report_account = slot.usage_account.clone();
        slot.idle_usage = if incognito || !same_usage_account && wake {
            None
        } else {
            let (me, hub, provider, account) =
                (Arc::downgrade(self), hub.clone(), provider.clone(), report_account.clone());
            let model = wanted.model.clone();
            Some(Box::new(move |event| {
                if let Some(me) = me.upgrade() {
                    me.report_claude_usage(&hub, &provider, account.as_deref(), model.as_deref(), &event);
                }
            }))
        };
        let Some(child) = slot.session.as_mut() else { return };
        let resumed = matches!(child.spec.session, SessionStart::Resume(_));
        let private = child.spec.private;
        let mut mapper = Mapper::new(session_id.clone());
        let subagents =
            crate::subagents::Sink { harness: self.harness.clone(), store: store.clone(), hub: hub.clone() };
        if !reuse {
            // The process those ran in is gone; no notification will come.
            subagents.sweep(&session_id, true).await;
        }
        let (sub_tx, sub_rx) = mpsc::unbounded_channel();
        let reader = (!incognito).then(|| {
            let (ids, this) = (crate::spawn::workspace_ids(&lock(session)), subagents.clone());
            let id = |v: &Value| v.as_str().map(str::to_string);
            tokio::spawn(this.drive(
                crate::subagents::Parent {
                    id: session_id.clone(),
                    workspace: ids.first().and_then(id),
                    supporting: ids.iter().skip(1).cloned().collect(),
                    provider_id: opts.get("providerId").cloned().unwrap_or(Value::Null),
                    model_id: opts.get("modelId").cloned().unwrap_or(Value::Null),
                    settings: shared.stores.settings.store.get(),
                },
                sub_rx,
            ))
        });
        // Attached files go in the user message: Claude Code builds its own
        // system prompt, so the engine's context block never reaches it.
        let command = user.as_ref().and_then(|u| str_at(u, "content")).is_some_and(|s| s.trim_start().starts_with('/'));
        let (attachments, attached_seen) = if wake || command {
            (None, Vec::new())
        } else {
            {
                // Keyed as the end of the turn saves it: the chat's Claude Code session.
                let s = lock(session);
                let own = child.spec.session.id();
                let id = if private { own } else { str_at(&s, "claudeCodeSessionId").unwrap_or(own) }.to_string();
                claude_attachments(&s, &id)
            }
        };
        // Where the Claude policy lets Nekko add to what Claude Code receives
        // (`context_note`), the launch carries Nekko's note (`system_note`).
        let context_note = !wake && self.claude_allows(provider, "context_note").await;
        // The message as something to translate, while the chat translates.
        let translated = user.as_ref().filter(|_| !wake && carry_on.is_none()).and_then(nekko_js::interpret::framed);
        if translated.is_some() && !context_note {
            return fail(
                "This Claude sign-in can't run live translation. Pick another model for this chat, or stop translating.",
                &history,
            );
        }
        // A new Claude Code session on a chat that already has messages (the
        // chat switched Claude Code account, or came from another engine) has
        // seen none of them: under the same policy, its first message carries
        // the latest turns and where the whole chat is saved.
        let handoff = if context_note && !command && !reuse && (!resumed || unseen) {
            let upto = history.iter().rposition(|m| str_at(m, "role") == Some("user")).unwrap_or(history.len());
            let saved_at = (!incognito).then(|| store.dir().join(format!("{session_id}.json")));
            claude_handoff(&history, upto, saved_at.as_deref())
        } else {
            None
        };
        // Continue after the internet cut the reply off, or a Stop: Claude Code's
        // session already holds the prompt and every tool that finished, so sending
        // the prompt again could run them twice. It is told to carry on instead.
        let user = match carry_on.and_then(|c| c.message(reuse || (resumed && !unseen))) {
            Some(text) => Some(json!({ "role": "user", "content": text })),
            None => translated.or(user),
        };
        // Claude Code's permission prompts, decided by the chat's mode or the
        // person, each from a task of its own so the stream keeps flowing.
        let asks = {
            let (me, id, roots) = (self.clone(), session_id.clone(), roots.clone());
            move |prompt: Value| -> nekko_harness::Answer {
                let (me, id, roots) = (me.clone(), id.clone(), roots.clone());
                Box::pin(async move { me.claude_code_ask(&id, &roots, &prompt).await })
            }
        };
        let input = TurnInput {
            content: if wake {
                None
            } else {
                user.as_ref().map(|u| {
                    let content = claude_turn_content(
                        u,
                        tools.iter().any(|t| t == crate::harness::BRIDGE_TITLE),
                        attachments.as_deref(),
                    );
                    with_handoff(content, handoff.as_deref())
                })
            },
            cancel: &shared.cancel,
            steering: &shared.steering,
            interrupt_grace: INTERRUPT_GRACE,
            asks: Some(&asks),
            startup: (!reuse).then_some(crate::harness::STARTUP_SILENCE),
        };
        let mut seen: Option<String> = None;
        let mut model: Option<String> = None;
        let mut compacted = false;
        // Claude Code's shell commands in the chat's command log, the Logs
        // drawer (#3067). An incognito chat leaves nothing on disk.
        let mut shell_log = crate::claude_command_log::ShellLog::default();
        let log_folder =
            crate::spawn::workspace_ids(&lock(session)).first().and_then(Value::as_str).map(str::to_string);
        let chat_secrets = self.secrets.for_chat(&session_id);
        // Claude Code calls Anthropic itself and retries on its own (ten tries,
        // about three minutes), so the reply is never cut here: the monitor
        // only says the internet went, and names the failure if it gives up.
        let internet = !crate::connections::offline(&lock(session));
        let _connectivity = if internet {
            let sink = self.connectivity_sink(store, hub, &session_id, incognito);
            Some(self.connectivity.observe(&session_id, shared.cancel.clone(), sink).await)
        } else {
            None
        };
        let exit = nekko_harness::run_turn(child, &mut mapper, input, &mut |m| match m {
            Mapped::Message(mut message) => {
                if let Some(compaction) = message.get_mut("compaction") {
                    compaction["summarized"] = json!(summarized_since_last_compaction(&history));
                    compacted = true;
                }
                history.push(message)
            }
            Mapped::Event(mut event) => {
                // A request Claude Code gave up on while the probes see no
                // internet: an interruption to continue, not a failed reply.
                if internet && str_at(&event, "type") == Some("error") && self.connectivity.is_offline() {
                    event["message"] = json!(crate::connectivity::LOST);
                }
                if !incognito && let Some(text) = shell_log.text(&event) {
                    let text = nekko_tools::sanitize_for_terminal(&chat_secrets.redact(&text));
                    shared.stores.agent_logs.append(&session_id, log_folder.as_deref(), &text);
                }
                send(event, &history)
            }
            Mapped::Init(init) => {
                seen = Some(init.session_id);
                model = init.model.or(model.take());
            }
            Mapped::PlanUsage(event) => {
                if !incognito {
                    let chat_model = model.as_deref().or_else(|| opts.get("modelId").and_then(Value::as_str));
                    self.report_claude_usage(hub, provider, report_account.as_deref(), chat_model, &event);
                }
            }
            Mapped::Plan(call) => {
                let mut s = lock(session);
                let Some(plan) = claude_code_plan(s.get("agentPlan"), call, nekko_js::now_ms()) else { return };
                if let Some(obj) = s.as_object_mut() {
                    obj.insert("agentPlan".into(), Value::Array(plan));
                    obj.insert("updatedAt".into(), json!(nekko_js::now_ms()));
                }
                drop(s);
                // After the call's checkpoint, which saves the plan with it.
                shared.emit(json!({ "type": "session_meta", "sessionId": session_id }));
            }
            // An incognito chat leaves nothing on disk, its sub-agents included.
            Mapped::Subagent(event) => {
                let _ = sub_tx.send(event);
            }
            Mapped::Unparsed(line) => eprintln!("nekkod: Claude Code printed a non-JSON line: {line}"),
            _ => {}
        })
        .await;
        drop(sub_tx);
        if let Some(reader) = reader {
            let _ = reader.await;
        }
        subagents.sweep(&session_id, exit == TurnExit::Dead).await;

        let stored = str_at(&lock(session), "claudeCodeSessionId").map(str::to_string);
        let next = match (&seen, exit) {
            (Some(id), _) => Some(id.clone()),
            // A resume that died before Claude Code started its turn: the
            // session is gone on its side, so the next message starts afresh.
            (None, TurnExit::Dead) if resumed => None,
            (None, _) => stored.clone(),
        };
        let mut changed = false;
        // A private session cannot be resumed, so the chat never names it.
        let keep = if private && next.is_some() { &stored } else { &next };
        if *keep != stored {
            if let Some(obj) = lock(session).as_object_mut() {
                match keep {
                    Some(id) => obj.insert("claudeCodeSessionId".into(), json!(id)),
                    None => obj.shift_remove("claudeCodeSessionId"),
                };
                set_account(obj);
            }
            changed = true;
        }
        // Remember the files this Claude Code session now holds. A new session
        // (none, or another id) gets them again on its first turn. A turn that
        // died (the bridge never connected, the process crashed) may never have
        // read them, and a compaction summarizes them away: both send them again.
        if compacted {
            if let Some(obj) = lock(session).as_object_mut() {
                changed |= obj.shift_remove(CLAUDE_ATTACHED).is_some();
            }
        } else if attachments.is_some() && exit != TurnExit::Dead {
            if let Some(obj) = lock(session).as_object_mut() {
                match &next {
                    Some(id) => obj.insert(CLAUDE_ATTACHED.into(), json!({ "session": id, "paths": attached_seen })),
                    None => obj.shift_remove(CLAUDE_ATTACHED),
                };
            }
            changed = true;
        }
        if let Some(reported) = mapper.context() {
            let mut s = lock(session);
            // Keyed by the chat's saved model id (an alias stays `opus`), which
            // is what the context gauge compares it with; `wanted.model` is the
            // concrete model the alias runs on (#2942) and would never match.
            let saved_model = str_at(opts, "modelId").filter(|m| !js::trim(m).is_empty()).map(str::to_string);
            let context = claude_code_context(s.get("claudeCodeContext"), reported, model, saved_model);
            if let Some(obj) = s.as_object_mut() {
                obj.insert("claudeCodeContext".into(), context);
            }
            changed = true;
        }
        if changed {
            persist(store, session, incognito).await;
        }
        // A signed-out child keeps its old login in memory: after the user
        // signs in again, Retry has to start a Claude Code that reads it.
        if exit == TurnExit::Dead || mapper.signed_out() {
            slot.session = None;
        }
        slot.last_used = Some(std::time::Instant::now());
    }

    /// The end of every turn: the forwarder drained, nothing left waiting,
    /// the chat saved, steering that arrived too late queued, the summary.
    async fn end_turn(
        &self,
        store: &Arc<SessionStore>,
        shared: &Arc<Shared>,
        session: &Arc<Mutex<Value>>,
        forwarder: tokio::task::JoinHandle<Option<Value>>,
        incognito: bool,
    ) -> Value {
        let session_id = shared.session_id.clone();
        // The routes keep a sender for as long as the turn is listed, so the
        // forwarder is told it has had the loop's last event.
        let _ = shared.events.send(Out::End);
        let last_stop = forwarder.await.ok().flatten();

        // The turn is over: nothing it waited on can still be answered.
        self.pending.release(&session_id);
        // The `error` event only reaches windows open now. Saved, a chat reopened
        // later can still offer Retry. A Stop counts too: one that lands between
        // steps leaves no partial reply to mark, so this is its only record.
        let stopped = shared.cancel.is_cancelled();
        let failure = lock(&shared.last_error)
            .clone()
            .filter(|_| last_stop.is_none())
            .map(|message| if stopped { "Stopped".to_string() } else { message });
        // A reply our own stop cut off did not fail: with `activeRun` left on it,
        // the next launch marks it interrupted, as after a crash (boot.rs).
        let restarting =
            shared.cut.load(Ordering::SeqCst) || (failure.is_some() && !stopped && crate::procgroup::stopping());
        if !restarting && let Some(obj) = lock(session).as_object_mut() {
            let run = obj.remove("activeRun");
            if failure.is_some() && shared.interrupted.load(Ordering::SeqCst) {
                if let Some(messages) = obj.get_mut("messages").and_then(Value::as_array_mut) {
                    note_interrupted(messages);
                }
                // As a dismissed notice: the new message is the way on, not Continue.
                obj.insert("turnFailure".into(), Value::Null);
            } else if let Some(message) = failure {
                let after =
                    obj.get("messages").and_then(Value::as_array).and_then(|m| m.last()).map(|m| m["id"].clone());
                let mut saved = json!({ "message": message, "afterMessageId": after });
                if stopped && let Some(provider) = run.as_ref().and_then(|r| r.get("providerId")) {
                    saved["providerId"] = provider.clone();
                }
                if !stopped
                    && crate::recovery::transient(&message)
                    && let Some(token) = run.as_ref().and_then(|r| r.get("recoveryId"))
                {
                    saved["recoveryId"] = token.clone();
                }
                obj.insert("turnFailure".into(), saved);
            }
        }
        persist(store, session, incognito).await;

        // Steering that arrived during the final model call runs next, queued.
        // An incognito chat's too: its queue is saved as any chat's, and the
        // message would otherwise be lost (#4767).
        let left: Vec<Value> = std::mem::take(&mut *lock(&shared.steering));
        if !left.is_empty() {
            let (st, id) = (store.clone(), session_id.clone());
            let _ = tokio::task::spawn_blocking(move || {
                for m in left {
                    let _ = st.queue(&id, m.get("content").unwrap_or(&Value::Null));
                }
            })
            .await;
        }

        let mut summary = json!({ "aborted": shared.cancel.is_cancelled() });
        if let Some(stop) = last_stop {
            summary["stop"] = stop;
        }
        if lock(&shared.last_error).as_deref() == Some(crate::connectivity::LOST) {
            summary["stop"] = json!("connectivity");
        }
        summary
    }
}

/// The strategy's metrics beyond the route: provider, effort, the tools offered
/// (and those code mode wrapped), where tools ran, and Auto's pick as the
/// sender reported it. `tools` is None on an external harness, which runs its own.
fn strategy_metrics(strategy: &mut Value, opts: &Value, facts: &Value, session: &Value, tools: Option<(usize, usize)>) {
    if let Some(provider) = str_at(opts, "providerId").filter(|p| !p.is_empty()) {
        strategy["providerId"] = json!(provider);
    }
    if let Some(effort) = str_at(facts, "effort").filter(|e| !e.is_empty()) {
        strategy["effort"] = json!(effort);
    }
    if let Some((offered, wrapped)) = tools {
        strategy["toolCount"] = json!(offered);
        if wrapped > 0 {
            strategy["codeTools"] = json!(wrapped);
        }
        strategy["execution"] = json!(match str_at(session, "executionMode") {
            Some(m @ ("sandbox" | "worktree" | "unified")) => m,
            _ if session.get("gitIsolation") == Some(&Value::Bool(false)) => "unified",
            _ => "worktree",
        });
    }
    if let Some(route) = turn_route(opts.get("route")) {
        strategy["route"] = route;
    }
}

/// `SendOptions.route`, kept to its known fields: the sender says how Auto
/// picked, and nothing else it sends lands in the transcript.
fn turn_route(route: Option<&Value>) -> Option<Value> {
    let route = route?;
    let quality = str_at(route, "quality").filter(|q| matches!(*q, "cheap" | "normal" | "quality"))?;
    let mut out = json!({ "quality": quality, "complex": route.get("complex") == Some(&Value::Bool(true)) });
    if let Some(fusion) = str_at(route, "fusion")
        .filter(|f| matches!(*f, "balanced" | "economical" | "quality" | "local-first" | "capacity"))
    {
        out["fusion"] = json!(fusion);
    }
    if route.get("switched") == Some(&Value::Bool(true)) {
        out["switched"] = json!(true);
    }
    if let Some(reason) = str_at(route, "reason").map(str::trim).filter(|r| !r.is_empty()) {
        out["reason"] = json!(reason.chars().take(240).collect::<String>());
    }
    Some(out)
}

fn lightweight_recovery_requested(opts: &Value) -> bool {
    opts.get("lightweightRecovery") == Some(&Value::Bool(true))
}

fn validate_recovery_mode(opts: &Value, provider_kind: &str) -> Result<(), &'static str> {
    if !lightweight_recovery_requested(opts) {
        return Ok(());
    }
    if opts.get("resume") != Some(&Value::Bool(true)) {
        return Err("Lightweight recovery requires a resume.");
    }
    if nekko_agent::is_external_agent_kind(provider_kind) {
        return Err(
            "Lightweight recovery is not supported for Claude Code or agent apps. Resume normally with the external agent instead.",
        );
    }
    Ok(())
}

/// An external agent has no completion sideband; naming stays in its ordinary turn.
fn sideband_title_supported(provider: &Value) -> bool {
    provider.is_object() && !str_at(provider, "kind").is_some_and(nekko_agent::is_external_agent_kind)
}

fn claude_title_eligible(session: &Value) -> bool {
    session.get("titleAuto") == Some(&Value::Bool(true))
        && !js::truthy(session.get("incognito"))
        && !crate::connections::offline(session)
        && !js::truthy(session.get("parentSessionId"))
        && !js::truthy(session.get("trainingRunId"))
}

/// The session key recording which attached files a Claude Code session has
/// already been given: `{ "session": <Claude Code session id>, "paths": [...] }`.
const CLAUDE_ATTACHED: &str = "claudeCodeAttached";

/// The chat's attached files that the Claude Code session `cc_session` has not
/// been given yet, as a block for the user message, and every path that
/// session will then hold. Text files are rendered as the engine's context
/// block renders them (same read limit); anything else is named with its path.
/// A file excluded in the Context Inspector, or missing, is skipped and not
/// marked as given, so it goes once it is included or exists. An engine turn
/// resends attached files in its system prompt every turn; Claude Code keeps
/// its own history, so each file goes once per Claude Code session.
fn claude_attachments(session: &Value, cc_session: &str) -> (Option<String>, Vec<String>) {
    let strings = |v: Option<&Value>| -> Vec<String> {
        v.and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
            .unwrap_or_default()
    };
    let tracker = session.get(CLAUDE_ATTACHED).filter(|t| str_at(t, "session") == Some(cc_session));
    let mut seen = strings(tracker.and_then(|t| t.get("paths")));
    let excluded: HashSet<String> = strings(session.pointer("/contextPrefs/excluded")).into_iter().collect();
    let fresh: Vec<String> = strings(session.get("attachedPaths"))
        .into_iter()
        .filter(|p| !seen.contains(p) && !excluded.contains(&format!("file:{p}")))
        .filter(|p| std::path::Path::new(p).is_file())
        .collect();
    if fresh.is_empty() {
        return (None, seen);
    }
    let (other, text): (Vec<String>, Vec<String>) =
        fresh.into_iter().partition(|p| nekko_context::attachment_kind(p).is_some());
    let mut parts: Vec<String> = other
        .iter()
        .map(|p| {
            format!(
                "# File: {p}\n({}: its contents are not included; open it from this path if you need it)",
                nekko_context::attachment_kind(p).unwrap_or("not text")
            )
        })
        .collect();
    // Only what was actually read counts as given: an unreadable file goes later.
    let collected = nekko_context::collect_attached(&text);
    let read: Vec<String> = collected.iter().map(|(p, _)| p.clone()).collect();
    let rendered = nekko_context::render_block(&nekko_context::assemble(nekko_context::AssembleInput {
        attached: collected,
        ..Default::default()
    }));
    if !rendered.trim().is_empty() {
        parts.insert(0, rendered);
    }
    if parts.is_empty() {
        return (None, seen);
    }
    seen.extend(other);
    seen.extend(read);
    (Some(parts.join("\n\n---\n\n")), seen)
}

/// Who is speaking in a Claude Code chat: the user's own Claude Code, which
/// Nekko only runs and shows. The chat draws every reply under a Claude Code
/// header (decision 0148), so the replies must not speak as Nekko.
pub(crate) const CLAUDE_IDENTITY_NOTE: &str = "You are the user's own Claude Code. Nekko Agent, a desktop app, runs this session: it shows your replies in its chat under a Claude Code header, answers your permission prompts and keeps the chat's history. Nekko is the app around you, not you. Speak as Claude Code: never call yourself Nekko or Nekko's assistant, never speak for Nekko, and do not take on the Nekko assistant persona even where instructions written for Nekko's own agents describe it.";

/// Nekko's note after Claude Code's own system prompt
/// (`--append-system-prompt`), where the Claude policy allows it
/// (`context_note`): who is speaking, then the shared design, diagram and
/// reply-choices guidance, and when to test a phone app. The project's own instructions win on those.
pub(crate) fn claude_system_note() -> String {
    format!(
        "Nekko note: {CLAUDE_IDENTITY_NOTE} How the chat shows your replies: {} {} {} {} Testing phone apps: {} Folder access: only this chat's folders are open. Anything else, ~/.nekko included, asks the user first. Never publish credentials or private chats. Where the project's own instructions differ on designs, diagrams or folders, follow them.",
        nekko_context::DESIGN_RULES.join(" "),
        nekko_context::TECHNICAL_DIAGRAM_RULE,
        nekko_context::CHOICES_RULE,
        nekko_context::SECURE_RUN_RULE,
        nekko_context::SIMULATOR_RULE
    )
}

/// Context notes on the existing user message, not a system flag, extra
/// message or persisted user edit. Both policy capabilities gate `name_chat`.
/// Attached files the Claude Code session has not been given yet go first.
/// (The design guidance rides on the launch instead: [`claude_system_note`].)
fn claude_turn_content(user: &Value, name_chat: bool, attachments: Option<&str>) -> Value {
    let mut content = nekko_harness::user_content(user);
    // Leave CLI commands such as /compact intact.
    if str_at(user, "content").is_some_and(|s| s.trim_start().starts_with('/')) {
        return content;
    }
    if let Some(block) = attachments {
        let files = format!("Files the user attached to this chat:\n\n{block}");
        match &mut content {
            Value::String(text) if text.trim().is_empty() => *text = files,
            Value::String(text) => *text = format!("{files}\n\n---\n\n{text}"),
            Value::Array(blocks) => {
                let at = blocks.iter().position(|b| str_at(b, "type") == Some("text")).unwrap_or(blocks.len());
                blocks.insert(at, json!({ "type": "text", "text": files }));
            }
            _ => {}
        }
    }
    let mut notes: Vec<String> = Vec::new();
    if name_chat {
        notes.push(NAMING_NOTE.to_string());
    }
    for note in notes {
        match &mut content {
            Value::String(text) => {
                text.push_str("\n\n");
                text.push_str(&note);
            }
            Value::Array(blocks) => blocks.push(json!({ "type": "text", "text": note })),
            _ => {}
        }
    }
    content
}

/// How much of a chat's recent turns a handoff quotes: in all, and per message.
const HANDOFF_BUDGET: usize = 24_000;
const HANDOFF_PER_MESSAGE: usize = 2_000;

/// The handoff note for a new Claude Code session on a chat that already has
/// messages (it moved from another Claude Code account, or from another
/// engine): the chat's latest turns quoted word for word, oldest first, from
/// the last compaction summary on, within [`HANDOFF_BUDGET`], and where the
/// whole chat is saved. `None` when there is nothing before `upto` (the
/// message being sent). Only the people's and the model's own words are
/// quoted: tool results are named, never copied.
fn claude_handoff(history: &[Value], upto: usize, saved_at: Option<&Path>) -> Option<String> {
    let earlier = &history[..upto.min(history.len())];
    let start = earlier.iter().rposition(|m| js::truthy(m.get("compaction"))).unwrap_or(0);
    let clip = |text: &str| -> String {
        let text = text.trim();
        if text.chars().count() <= HANDOFF_PER_MESSAGE {
            return text.to_string();
        }
        let head: String = text.chars().take(HANDOFF_PER_MESSAGE).collect();
        format!("{head} [...]")
    };
    let block = |m: &Value| -> Option<String> {
        let text = str_at(m, "content").unwrap_or_default();
        match str_at(m, "role") {
            Some("user") => (!text.trim().is_empty()).then(|| format!("[User]\n{}", clip(text))),
            Some("assistant") if js::truthy(m.get("compaction")) => {
                Some(format!("[Summary of the conversation before this point]\n{}", clip(text)))
            }
            Some("assistant") => {
                let tools: Vec<&str> = m
                    .get("toolCalls")
                    .and_then(Value::as_array)
                    .map(|calls| calls.iter().filter_map(|c| str_at(c, "name")).collect())
                    .unwrap_or_default();
                let mut body = clip(text);
                if !tools.is_empty() {
                    if !body.is_empty() {
                        body.push('\n');
                    }
                    body.push_str(&format!("(used {})", tools.join(", ")));
                }
                (!body.is_empty()).then(|| format!("[Assistant]\n{body}"))
            }
            _ => None,
        }
    };
    // Newest first until the budget is spent; the newest always goes.
    let blocks: Vec<String> = earlier[start..].iter().rev().filter_map(block).collect();
    let mut used = 0;
    let kept = blocks
        .iter()
        .take_while(|b| {
            let fits = used == 0 || used + b.len() <= HANDOFF_BUDGET;
            used += b.len();
            fits
        })
        .count();
    if kept == 0 {
        return None;
    }
    let quoted: Vec<&str> = blocks[..kept].iter().rev().map(String::as_str).collect();
    let older = blocks.len() - kept + earlier[..start].iter().filter_map(block).count();
    let mut head = String::from(
        "Nekko handoff note: this chat began before this Claude Code session (it moved here from another Claude account or another engine), so you have not seen its earlier messages. The latest are quoted below, oldest first",
    );
    match older {
        0 => {}
        1 => head.push_str("; 1 earlier message is not quoted"),
        n => head.push_str(&format!("; {n} earlier messages are not quoted")),
    }
    head.push('.');
    if let Some(path) = saved_at {
        head.push_str(&format!(
            " The whole chat is saved at {} (Nekko's JSON; the conversation is under \"messages\"): read it if you need more.",
            path.display()
        ));
    }
    head.push_str(" Carry on from where the conversation left off. The user's new message follows the quotes.");
    Some(format!("{head}\n\n{}", quoted.join("\n\n")))
}

/// `content` with the handoff note first, set off from the message.
fn with_handoff(content: Value, handoff: Option<&str>) -> Value {
    let Some(note) = handoff else { return content };
    match content {
        Value::String(text) => Value::String(format!("{note}\n\n---\n\n{text}")),
        Value::Array(mut blocks) => {
            blocks.insert(0, json!({ "type": "text", "text": note }));
            Value::Array(blocks)
        }
        other => other,
    }
}

/// What an agent app is sent when Continue carries on a reply the internet
/// cut off, in place of the user's prompt (which its session already holds).
pub(crate) const CONTINUE_AFTER_LOST: &str = "The internet connection dropped before you finished, and it is back now. Continue the task from where you stopped. Tool calls that already returned a result are done: do not run them again.";

/// The same, when the user stopped the reply and then chose Continue.
pub(crate) const CONTINUE_AFTER_STOP: &str = "I stopped you before you finished. Continue the task from where you stopped. Tool calls that already returned a result are done: do not run them again.";

const NAMING_NOTE: &str = "Nekko chat naming note: During this turn, use mcp__nekko_bridge__set_chat_title to give this new chat a short 2-4 word label for what the chat is for, leading with an issue or PR number if the request names one (like \"Issue #2391\"); never copy the opening words of the request. Never overwrite a user-chosen title. Continue the user's task normally; do not start another turn just to name the chat.";

/// A Claude Agent chat's `agentPlan` after Claude Code changed its own plan
/// (nekko_harness::PlanCall), through the same rules as `update_plan`;
/// `None` when nothing changed.
fn claude_code_plan(current: Option<&Value>, call: nekko_harness::PlanCall, now: u64) -> Option<Vec<Value>> {
    use nekko_harness::PlanCall;
    let (current, steps) = match call {
        // A new list from Claude Code is the whole plan: nothing carries over.
        PlanCall::Replace(steps) => (None, steps),
        PlanCall::Upsert(step) => (current, vec![step]),
        PlanCall::Remove(id) => {
            let plan = current?.as_array()?;
            let kept: Vec<Value> = plan.iter().filter(|s| str_at(s, "id") != Some(id.as_str())).cloned().collect();
            return (kept.len() != plan.len()).then_some(kept);
        }
    };
    match turn::apply_plan_update(current, &json!({ "steps": steps }), now) {
        turn::PlanOutcome::Applied { plan, .. } => Some(plan),
        _ => None,
    }
}

/// How many transcript messages a Claude Code compaction landing now stands
/// in for: everything after the last summary, or the whole transcript.
fn summarized_since_last_compaction(history: &[Value]) -> usize {
    let start = history.iter().rposition(|m| js::truthy(m.get("compaction"))).map_or(0, |i| i + 1);
    history.len() - start
}

/// `claudeCodeContext`: what a Claude Agent chat's context gauge shows, as
/// Claude Code reported it (nekko_harness::ReportedContext). `modelId` is the
/// chat's own model (an alias such as `opus`) the figures were reported for,
/// `model` the one Claude Code resolved it to. A figure this turn did not
/// report (an interrupted turn has no `modelUsage`) keeps the last one for the
/// same model.
fn claude_code_context(
    previous: Option<&Value>,
    reported: nekko_harness::ReportedContext,
    model: Option<String>,
    model_id: Option<String>,
) -> Value {
    let same = previous.is_some_and(|p| p.get("modelId").and_then(Value::as_str) == model_id.as_deref());
    let keep = |key: &str| previous.filter(|_| same).and_then(|p| p.get(key)).and_then(Value::as_u64);
    let mut out = Map::new();
    if let Some(used) = reported.used.or_else(|| keep("used")) {
        out.insert("used".into(), json!(used));
    }
    if let Some(window) = reported.window.or_else(|| keep("window")) {
        out.insert("window".into(), json!(window));
    }
    let model = model.or_else(|| previous.filter(|_| same).and_then(|p| str_at(p, "model")).map(str::to_string));
    if let Some(model) = model {
        out.insert("model".into(), json!(model));
    }
    if let Some(id) = model_id {
        out.insert("modelId".into(), json!(id));
    }
    Value::Object(out)
}

/// `titleSession`: ask the turn's own provider and model for a short title
/// once a chat's turn has content, and land it unless the user named the
/// chat meanwhile. A failure just leaves the prompt-prefix placeholder. The
/// call's usage goes to the usage log when this daemon keeps it, and the
/// title's `session_meta` to the UI.
async fn generate_title(
    hub: Hub,
    store: Arc<SessionStore>,
    accounts: Arc<Accounts>,
    spec: Value,
    _flight: TitleFlight,
) {
    let opts = &spec["opts"];
    let facts = &spec["facts"];
    let session_id = str_at(opts, "sessionId").unwrap_or_default().to_string();
    // Re-read after claiming: another title may have landed, or the user may
    // have renamed the chat, since after_turn took its queue snapshot.
    let (st, id) = (store.clone(), session_id.clone());
    let Some(fresh) = tokio::task::spawn_blocking(move || st.get(&id)).await.ok().flatten() else { return };
    if js::truthy(fresh.get("incognito"))
        || crate::connections::offline(&fresh)
        || fresh.get("titleAuto") != Some(&Value::Bool(true))
        || !sideband_title_supported(&facts["provider"])
    {
        return;
    }
    let messages = fresh.get("messages").and_then(Value::as_array).cloned().unwrap_or_default();
    let Some(content) = turn::title_prompt(&messages) else { return };
    let (content, shield) = crate::privacy::guard(&fresh, &spec["settings"], &facts["provider"], &content);
    let request = json!({
        "provider": facts["provider"],
        "request": {
            "model": opts.get("modelId").cloned().unwrap_or(Value::Null),
            "messages": [{ "id": "title", "role": "user", "createdAt": nekko_js::now_ms(), "content": content }],
            "temperature": 0.2,
            "maxOutputTokens": 24,
            "think": false,
            "purpose": "title",
            "promptCaching": true,
        },
        "timeoutMs": 30_000,
        "usageOnFailure": true,
    });
    let Ok(out) = crate::sideband::complete(&request).await else { return };
    if let Some(usage) = out.get("usage").filter(|u| u.as_array().is_some_and(|a| !a.is_empty())) {
        let provider = &facts["provider"];
        let who = json!({ "id": provider.get("id"), "kind": provider.get("kind"), "auth": provider.get("auth") });
        accounts.side_usage(&who, opts.get("modelId"), &session_id, usage.as_array().map_or(&[], Vec::as_slice));
    }
    if out.get("error").is_some() {
        return;
    }
    let title = turn::clean_title(&crate::privacy::unguard(
        &shield,
        out.get("text").and_then(Value::as_str).unwrap_or_default(),
    ));
    if title.is_empty() {
        return;
    }
    let (st, id) = (store.clone(), session_id.clone());
    let landed = tokio::task::spawn_blocking(move || st.set_auto_title(&id, &title)).await;
    if matches!(landed, Ok(Ok(true))) {
        hub.publish("agent:event", json!({ "type": "session_meta", "sessionId": session_id }), false);
    }
}

pub(crate) fn base36(mut n: u64) -> String {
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

/// A `tool_result` event's pictures, moved beside the chats and replaced by
/// `nekko-blob:` references before the event goes out. The frame is what the
/// hub keeps for replay and queues for every socket, relay and API client, and
/// a screenshot or two made it megabytes; nothing live reads the pictures (the
/// window and the phones show a result's text, and re-read the saved chat,
/// which has them, for the pictures). The pictures are written by the checkpoint
/// anyway; a picture that cannot be moved stays inline.
async fn shed_images(store: &Arc<SessionStore>, event: &mut Value) {
    if str_at(event, "type") != Some("tool_result") {
        return;
    }
    let Some(images) = event.pointer_mut("/result/images").and_then(Value::as_array_mut) else { return };
    let mut taken = std::mem::take(images);
    let store = store.clone();
    // `taken` is lost with the task only if it panics; the event then goes out without pictures.
    let moved = tokio::task::spawn_blocking(move || {
        store.shed_event_images(&mut taken);
        taken
    })
    .await
    .unwrap_or_default();
    if let Some(slot) = event.pointer_mut("/result/images") {
        *slot = Value::Array(moved);
    }
}

fn is_checkpoint(e: &Value) -> bool {
    matches!(str_at(e, "type"), Some("step" | "steered" | "tool_result" | "done" | "error"))
}

/// A turn's context, split so the system prompt's prefix stays byte-stable.
#[derive(Default)]
struct ContextParts {
    /// For the system prompt: project guidance, the chat's attached files and
    /// its memory frame. Changes only when the user changes one of them.
    stable: String,
    /// For this turn's user message (`turnContext`): what this turn alone
    /// brought (its own attachments and the guides they pull in, connector and
    /// index snippets found for its text), memory changed since the model saw
    /// it, and the notes its text recalled (#3276).
    tail: String,
    /// The chat's `memoryFrame` once this turn's tail is saved (`Null`: none).
    frame: Value,
    /// The frame is new: store it even on a turn that saves no message.
    fresh_frame: bool,
}

/// The notes in a chat's memory scope (global ones unless it reads only its
/// folders', and those of its folders), newest first, with the index to
/// search them. From the daemon's cached read: no note file is read unless
/// the memory folder changed (#3276).
fn chat_memory(
    session: &Value,
    scope: nekko_context::MemoryScope,
    data_dir: &std::path::Path,
) -> (Vec<Value>, std::sync::Arc<nekko_context::MemoryIndex>) {
    let (all, index) = nekko_context::memory_notes(data_dir);
    if !scope.project() {
        return (Vec::new(), index);
    }
    let strings = |v: Option<&Value>| -> Vec<String> {
        v.and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
            .unwrap_or_default()
    };
    let primary = str_at(session, "workspaceId").map(str::to_string);
    let supporting = strings(session.get("supportingWorkspaceIds")).into_iter().filter(|s| !s.is_empty());
    let folders: HashSet<String> = primary.into_iter().chain(supporting).collect();
    let notes = all
        .iter()
        .filter(|m| {
            (scope.global() && nekko_context::in_scope(m, "global", None))
                || folders.iter().any(|id| nekko_context::in_scope(m, "workspace", Some(id)))
        })
        .cloned()
        .collect();
    (notes, index)
}

/// The context a turn sends: attached files, project guidance (at the chat's
/// `guidance` level) and memory (at its `memory` scope) from disk, the host's
/// connector and index snippets, and the chat's include and pin choices.
/// What is fixed for the chat goes to the system prompt; what this turn alone
/// brought rides on its message, so a local model's KV cache stays valid.
fn context_block(
    session: &Value,
    opts: &Value,
    facts: &Value,
    workspaces: &[Value],
    data_dir: Option<&std::path::Path>,
) -> ContextParts {
    let strings = |v: Option<&Value>| -> Vec<String> {
        v.and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
            .unwrap_or_default()
    };
    let chat_attached = strings(session.get("attachedPaths"));
    let turn_attached: Vec<String> =
        strings(opts.get("attachedPaths")).into_iter().filter(|p| !chat_attached.contains(p)).collect();
    let mut all_attached = chat_attached.clone();
    all_attached.extend(turn_attached.iter().cloned());
    let paths: Vec<String> = workspaces.iter().filter_map(|w| str_at(w, "path").map(str::to_string)).collect();
    let level = || nekko_context::Guidance::from_value(session.get("guidance"));
    let guidance = nekko_context::project_guidance(&paths, &chat_attached, level());
    // Guides only this turn's attachments pull in go with them, to the tail.
    let (turn_guidelines, turn_indexes) = if turn_attached.is_empty() {
        (Vec::new(), Vec::new())
    } else {
        let all = nekko_context::project_guidance(&paths, &all_attached, level());
        (
            all.guidelines.into_iter().filter(|g| !guidance.guidelines.contains(g)).collect(),
            all.indexes.into_iter().filter(|i| !guidance.indexes.contains(i)).collect(),
        )
    };
    let scope = nekko_context::MemoryScope::of_session(session);
    let (memory, memory_index) = match data_dir {
        Some(dir) => {
            let (notes, index) = chat_memory(session, scope, dir);
            (notes, Some(index))
        }
        None => (Vec::new(), None),
    };
    let triple = |v: &Value, a: &str, b: &str, c: &str| -> (String, String, String) {
        let s = |k: &str| v.get(k).map(js::display).unwrap_or_default();
        (s(a), s(b), s(c))
    };
    let connector = facts.get("connectorSnippets").and_then(Value::as_array).cloned().unwrap_or_default();
    let index = facts
        .get("indexSnippets")
        .and_then(Value::as_array)
        .map(|a| a.iter().map(|s| triple(s, "relPath", "path", "body")).collect())
        .unwrap_or_default();
    let prefs = session.get("contextPrefs");
    let excluded: HashSet<String> = strings(prefs.and_then(|p| p.get("excluded"))).into_iter().collect();
    let pinned: HashSet<String> = strings(prefs.and_then(|p| p.get("pinned"))).into_iter().collect();
    // A small core rides in the system prompt; the rest waits to be recalled.
    let core = nekko_context::core_notes(&memory, &pinned, &excluded);
    let mut frame = nekko_context::memory_frame(session.get("memoryFrame"), scope, &memory, &core);
    let recalled = match (&memory_index, opts.get("text").and_then(Value::as_str)) {
        (Some(index), Some(text)) if !frame.value.is_null() && !text.trim().is_empty() => {
            let allowed: HashSet<String> =
                memory.iter().filter_map(|m| m.get("id").and_then(Value::as_str)).map(str::to_string).collect();
            index.recall(text, &allowed, &frame.shown(), &excluded)
        }
        _ => Vec::new(),
    };
    frame.mark_shown(&recalled);
    let stable = nekko_context::render_block(&nekko_context::assemble(nekko_context::AssembleInput {
        attached: nekko_context::collect_attached(&chat_attached),
        guidelines: guidance.guidelines,
        rule_indexes: guidance.indexes,
        memory: frame.notes.clone(),
        excluded: excluded.clone(),
        pinned: pinned.clone(),
        ..Default::default()
    }));
    let turn = nekko_context::render_block(&nekko_context::assemble(nekko_context::AssembleInput {
        attached: nekko_context::collect_attached(&turn_attached),
        guidelines: turn_guidelines,
        rule_indexes: turn_indexes,
        connector_snippets: connector,
        index_snippets: index,
        excluded: excluded.clone(),
        pinned,
        ..Default::default()
    }));
    let memory_changes = nekko_context::render_memory_changes(&frame, &excluded);
    let recalled = nekko_context::render_recalled(&recalled);
    let tail = [turn, memory_changes, recalled]
        .into_iter()
        .filter(|t| !t.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n\n---\n\n");
    ContextParts { stable, tail, frame: frame.value, fresh_frame: frame.fresh }
}

/// After the turn's input is applied: a new user message keeps this turn's
/// context (`turnContext`), sent with it on every later turn, and the chat
/// keeps the memory frame that context was measured against. A turn that
/// saved no message (a wake-up, a resume, a regenerate) keeps what the last
/// message already carries and announces nothing, so nothing is said twice.
fn keep_turn_context(session: &mut Value, messages_before: usize, parts: ContextParts) {
    let Some(s) = session.as_object_mut() else { return };
    let messages = s.get_mut("messages").and_then(Value::as_array_mut);
    let new_message = messages
        .filter(|m| m.len() > messages_before)
        .and_then(|m| m.last_mut())
        .filter(|m| str_at(m, "role") == Some("user"));
    let saved = match new_message {
        Some(m) => {
            if !parts.tail.trim().is_empty()
                && let Some(o) = m.as_object_mut()
            {
                o.insert("turnContext".into(), json!(parts.tail));
            }
            true
        }
        None => false,
    };
    if parts.frame.is_null() {
        s.remove("memoryFrame");
    } else if saved || parts.fresh_frame {
        s.insert("memoryFrame".into(), parts.frame);
    }
}

/// A chat's fields but its transcript, for a reader that never looks at it.
fn without_messages(session: &Value) -> Value {
    match session {
        Value::Object(o) => {
            Value::Object(o.iter().filter(|(k, _)| *k != "messages").map(|(k, v)| (k.clone(), v.clone())).collect())
        }
        other => other.clone(),
    }
}

/// `persist()`: save the turn's chat over whatever the user changed on disk
/// meanwhile (`saveTurnSession`). An incognito chat is never written: the
/// store holds its transcript in memory instead, where every read of the
/// chat and the next turn find it (#4767).
async fn persist(store: &Arc<SessionStore>, session: &Arc<Mutex<Value>>, incognito: bool) {
    if incognito {
        store.hold_incognito(session);
        return;
    }
    let (st, sess) = (store.clone(), session.clone());
    let saved = tokio::task::spawn_blocking(move || st.save_turn_shared(&sess, None)).await;
    if let Ok(Err(e)) = saved {
        eprintln!("nekkod: could not save a running turn's chat: {e}");
    }
}

/// A checkpoint: [`persist`] with the transcript at that point, which is
/// written first and then becomes the chat's (an incognito chat's at once,
/// held in memory and never written).
async fn checkpoint(store: Arc<SessionStore>, session: Arc<Mutex<Value>>, messages: Vec<Value>, incognito: bool) {
    if incognito {
        if let Some(obj) = lock(&session).as_object_mut() {
            obj.insert("messages".into(), Value::Array(messages));
        }
        store.hold_incognito(&session);
        return;
    }
    let saved = tokio::task::spawn_blocking(move || store.save_turn_shared(&session, Some(messages))).await;
    if let Ok(Err(e)) = saved {
        eprintln!("nekkod: could not save a running turn's chat: {e}");
    }
}

/// How often a run of text (or reasoning) deltas goes out at most: about a
/// frame. The first of a run goes at once; those arriving within the window
/// after it are joined into one event, so a fast provider's small chunks
/// cost one frame per window for each client, not one per chunk.
const DELTA_WINDOW: Duration = Duration::from_millis(16);

/// Text and reasoning deltas waiting to go out as one event.
#[derive(Default)]
struct Deltas {
    /// The joined event: `{ type, sessionId, delta }`.
    held: Option<Value>,
    /// When the last delta event went out.
    sent: Option<tokio::time::Instant>,
}

impl Deltas {
    /// A plain delta event (nothing but its type, chat and text), which can
    /// be joined with its neighbours without changing what a client builds.
    fn joinable(e: &Value) -> bool {
        matches!(str_at(e, "type"), Some("text" | "reasoning"))
            && e.as_object().is_some_and(|o| o.len() == 3 && o.contains_key("sessionId"))
            && e.get("delta").is_some_and(Value::is_string)
    }

    /// Take a delta: sent now when the window since the last one has passed,
    /// otherwise joined onto (or, for another kind, sent after) the one held.
    fn push(&mut self, hub: &Hub, e: Value) {
        if let Some(held) = &mut self.held {
            if held.get("type") == e.get("type") && held.get("sessionId") == e.get("sessionId") {
                if let (Some(Value::String(text)), Some(more)) = (held.get_mut("delta"), e["delta"].as_str()) {
                    text.push_str(more);
                }
                return;
            }
            self.flush(hub);
        }
        let now = tokio::time::Instant::now();
        if self.sent.is_none_or(|at| now.duration_since(at) >= DELTA_WINDOW) {
            self.sent = Some(now);
            hub.publish("agent:event", e, false);
        } else {
            self.held = Some(e);
        }
    }

    /// When the held delta is due.
    fn due(&self) -> Option<tokio::time::Instant> {
        self.held.as_ref().and(self.sent).map(|at| at + DELTA_WINDOW)
    }

    fn flush(&mut self, hub: &Hub) {
        if let Some(e) = self.held.take() {
            self.sent = Some(tokio::time::Instant::now());
            hub.publish("agent:event", e, false);
        }
    }
}

struct Forward {
    /// Where this turn's usage and reply lines go, when the daemon keeps them.
    account: (Arc<Accounts>, TurnAccount, Value),
    hub: Hub,
    store: Arc<SessionStore>,
    session: Arc<Mutex<Value>>,
    incognito: bool,
    session_id: String,
    provider_id: String,
    stats: turn::TurnStats,
    /// A code-mode turn's savings, put on its stats as `codeMode`.
    code_mode: Option<Arc<nekko_codemode::Tally>>,
    turn_from: usize,
    started_at: u64,
    last_error: Arc<Mutex<Option<String>>>,
    cancel: Cancel,
    /// [`Shared::interrupted`]
    interrupted: Arc<std::sync::atomic::AtomicBool>,
    /// [`Shared::cut`]
    cut: Arc<std::sync::atomic::AtomicBool>,
    /// [`Shared::latest`]: the transcript a checkpoint saves, taken by the
    /// first checkpoint that finds it; one that finds it taken saves the chat
    /// as it stands, which already has that newer transcript.
    latest: Arc<Mutex<Option<Vec<Value>>>>,
    /// [`Shared::phase`]: kept current as the chat moves along the loop.
    phase: Arc<Mutex<Option<&'static str>>>,
}

/// The turn's events, in order. A checkpoint is saved before the UI is told
/// of it, since a pane may re-read the chat then (on `tool_result`, `done`,
/// `error` and `steered`); a `step`, which nothing reads back, goes out first
/// and saves while the events after it (an approval prompt) go out too.
/// Text and reasoning deltas are joined per [`DELTA_WINDOW`].
/// Returns how the reply ended (`done.stop`).
async fn forward(mut rx: mpsc::UnboundedReceiver<Out>, mut f: Forward) -> Option<Value> {
    let mut last_stop = None;
    let mut deltas = Deltas::default();
    let mut unsaved = Unsaved::default();
    // A step's save still being written.
    let mut saving: Option<tokio::task::JoinHandle<()>> = None;
    // When the chat's deferred checkpoint save is due to be written.
    let mut save_due: Option<tokio::time::Instant> = None;
    let mut phase = lock(&f.session).get("messages").and_then(Value::as_array).and_then(|m| nekko_store::loop_phase(m));
    *lock(&f.phase) = phase;
    loop {
        let due = deltas.due();
        let out = tokio::select! {
            out = rx.recv() => out,
            _ = tokio::time::sleep_until(due.unwrap_or_else(tokio::time::Instant::now)), if due.is_some() => {
                deltas.flush(&f.hub);
                continue;
            }
            _ = tokio::time::sleep_until(save_due.unwrap_or_else(tokio::time::Instant::now)), if save_due.is_some() => {
                save_due = None;
                if let Some(save) = saving.take() {
                    let _ = save.await;
                }
                saving = Some(flush_deferred(f.store.clone(), f.session_id.clone()));
                continue;
            }
        };
        if let Some(Out::Event(e) | Out::Loop(e, _)) = &out {
            // Which chat is using which simulator (simulators.rs).
            crate::simulators::observe(&f.session_id, e);
        }
        let (event, snapshot) = match out {
            None | Some(Out::End) => break,
            Some(Out::Cut(saved)) => {
                f.cut.store(true, Ordering::SeqCst);
                if let Some(save) = saving.take() {
                    let _ = save.await;
                }
                if let Some(reply) = unsaved.message()
                    && let Some(Value::Array(messages)) = lock(&f.session).get_mut("messages")
                {
                    messages.push(reply);
                }
                f.store.discard_deferred(&f.session_id);
                save_due = None;
                persist(&f.store, &f.session, f.incognito).await;
                let _ = saved.send(());
                break;
            }
            Some(Out::Event(mut e)) => {
                deltas.flush(&f.hub);
                shed_images(&f.store, &mut e).await;
                note_error(&f.last_error, &e);
                f.hub.publish("agent:event", e, false);
                continue;
            }
            Some(Out::Loop(mut e, s)) => {
                unsaved.note(&f.session_id, &e);
                if str_at(&e, "type") == Some("error") {
                    if !f.provider_id.is_empty() {
                        e["providerId"] = json!(f.provider_id);
                    }
                    // Whatever a stopped turn broke on ("Aborted", a cut connection), the stop is why.
                    if f.cancel.is_cancelled() {
                        e["message"] = json!("Stopped");
                        if f.interrupted.load(Ordering::SeqCst) {
                            e["interruptedByMessage"] = json!(true);
                        }
                    } else if e.get("interruptedByMessage") == Some(&Value::Bool(true)) {
                        f.interrupted.store(true, Ordering::SeqCst);
                    }
                }
                let s = s.or_else(|| if is_checkpoint(&e) { lock(&f.latest).take() } else { None });
                shed_images(&f.store, &mut e).await;
                (e, s)
            }
        };
        if snapshot.is_none() && Deltas::joinable(&event) {
            deltas.push(&f.hub, event);
            continue;
        }
        deltas.flush(&f.hub);
        if str_at(&event, "type") == Some("usage") {
            f.stats.add(&event);
            {
                let (accounts, account, opts) = &f.account;
                accounts.turn_usage(opts, account, &event);
            }
        }
        let mut snapshot = snapshot;
        if str_at(&event, "type") == Some("done") {
            match &mut snapshot {
                Some(messages) => crate::secure_run::mend(messages, f.turn_from),
                None => {
                    if let Some(Value::Array(messages)) = lock(&f.session).get_mut("messages") {
                        crate::secure_run::mend(messages, f.turn_from);
                    }
                }
            }
            if let Some(stop) = event.get("stop").filter(|v| js::truthy(Some(v))) {
                last_stop = Some(stop.clone());
            }
            // Stats go on the transcript before the checkpoint writes it, so a
            // pane that re-reads the chat on `done` already finds them.
            let mut finished = f.stats.finish(nekko_js::now_ms() as f64, event.get("steps"), event.get("stop"));
            if let (Some(stats), Some(tally)) = (finished.as_mut(), &f.code_mode) {
                let calls = stats.get("calls").and_then(Value::as_u64).unwrap_or(0);
                stats["codeMode"] = tally.summary(calls);
            }
            if let Some(stats) = finished.as_mut() {
                let chat = without_messages(&lock(&f.session));
                if let Some(platform) = crate::simulators::untested(&chat).await {
                    stats["untested"] = json!(platform);
                }
            }
            if let Some(stats) = &finished {
                match &mut snapshot {
                    Some(messages) => {
                        turn::attach_turn_stats(messages, f.turn_from, stats);
                    }
                    None => {
                        if let Some(Value::Array(messages)) = lock(&f.session).get_mut("messages") {
                            turn::attach_turn_stats(messages, f.turn_from, stats);
                        }
                    }
                }
            }
            {
                let (accounts, account, opts) = &f.account;
                accounts.turn_end(opts, account, f.started_at, &event, finished.as_ref());
            }
        }
        // The chat moved along the agent loop. Tool calls only reach the windows
        // showing it, so the rest hear `session_meta` once the save has landed.
        let next = snapshot.as_deref().and_then(nekko_store::loop_phase);
        let moved = next.is_some() && next != phase;
        if moved {
            phase = next;
            *lock(&f.phase) = phase;
        }
        if is_checkpoint(&event) {
            // Saves land in order.
            if let Some(save) = saving.take() {
                let _ = save.await;
            }
            // A step or a tool result is held and written with the next ones
            // at most every [`SAVE_EVERY`]: any read of the chat writes it
            // first, so a pane that re-reads it now still sees it. The end of
            // the turn, a steering message and a phase change are written now.
            let kind = str_at(&event, "type");
            if !f.incognito && !moved && matches!(kind, Some("step" | "tool_result")) {
                f.store.defer_turn_save(&f.session, snapshot);
                save_due.get_or_insert_with(|| tokio::time::Instant::now() + SAVE_EVERY);
                note_error(&f.last_error, &event);
                f.hub.publish("agent:event", event, false);
                continue;
            }
            // Written whole below; a held save of the same chat would only be older.
            f.store.discard_deferred(&f.session_id);
            save_due = None;
            match snapshot {
                Some(messages) if str_at(&event, "type") == Some("step") => {
                    note_error(&f.last_error, &event);
                    f.hub.publish("agent:event", event, false);
                    let (hub, id) = (f.hub.clone(), f.session_id.clone());
                    let save = checkpoint(f.store.clone(), f.session.clone(), messages, f.incognito);
                    saving = Some(tokio::spawn(async move {
                        save.await;
                        if moved {
                            hub.publish("agent:event", json!({ "type": "session_meta", "sessionId": id }), false);
                        }
                    }));
                    continue;
                }
                Some(messages) => checkpoint(f.store.clone(), f.session.clone(), messages, f.incognito).await,
                None => persist(&f.store, &f.session, f.incognito).await,
            }
        } else if let Some(messages) = snapshot
            && let Some(obj) = lock(&f.session).as_object_mut()
        {
            obj.insert("messages".into(), Value::Array(messages));
        }
        let steered = str_at(&event, "type") == Some("steered");
        note_error(&f.last_error, &event);
        f.hub.publish("agent:event", event, false);
        if steered || moved {
            // The steering message is in the transcript now; panes re-read it.
            f.hub.publish("agent:event", json!({ "type": "session_meta", "sessionId": f.session_id }), false);
        }
    }
    deltas.flush(&f.hub);
    if let Some(save) = saving.take() {
        let _ = save.await;
    }
    if save_due.is_some() {
        let _ = flush_deferred(f.store.clone(), f.session_id.clone()).await;
    }
    last_stop
}

/// How often a running turn's held checkpoint saves are written at most.
const SAVE_EVERY: Duration = Duration::from_secs(2);

/// Write a chat's held checkpoint save, off the async threads.
fn flush_deferred(store: Arc<SessionStore>, id: String) -> tokio::task::JoinHandle<()> {
    tokio::task::spawn_blocking(move || {
        if let Err(e) = store.flush(&id) {
            eprintln!("nekkod: could not save a running turn's chat: {e}");
        }
    })
}

/// The `decide` tool on the local decision model (chat.ts: `decisions.run`
/// with the `local` provider): the request built and checked as the host
/// does, the answer as the host writes it.
async fn decide_tool(service: &DecideService, id: &str, input: &Value) -> Value {
    let request = turn::decide::decide_request_from_tool(input);
    if let Some(problem) = turn::decide::check_decision_request(&request) {
        return error(id, format!("decide failed: {problem}"));
    }
    match service.run(request).await {
        Ok(res) => {
            let mut out = Map::new();
            if let Some(model) = res.get("model") {
                out.insert("model".into(), model.clone());
            }
            out.insert("provider".into(), json!("local"));
            if let Some(answers) = res.get("answers") {
                out.insert("answers".into(), answers.clone());
            }
            result(id, js::stringify(&Value::Object(out)))
        }
        Err((_, message)) => error(id, format!("decide failed: {message}")),
    }
}

/// The built-in tools' approval prompts. A path outside the chat's folders
/// asks in every mode but YOLO (`request_folder_approval`); the rest follow the mode.
struct DaemonApprover {
    turns: Arc<Turns>,
    shared: Arc<Shared>,
}

impl nekko_tools::Approver for DaemonApprover {
    fn approve<'a>(
        &'a self,
        call: &'a ToolCall,
        reason: &'a str,
        severity: nekko_tools::Severity,
    ) -> nekko_tools::BoxFuture<'a, bool> {
        Box::pin(async move {
            let call = serde_json::to_value(call).unwrap_or(Value::Null);
            let severity = serde_json::to_value(severity).unwrap_or(json!("medium"));
            self.turns.request_approval(&self.shared, &call, reason, &severity).await
        })
    }

    fn approve_folder<'a>(
        &'a self,
        call: &'a ToolCall,
        reason: &'a str,
        _severity: nekko_tools::Severity,
    ) -> nekko_tools::BoxFuture<'a, bool> {
        Box::pin(async move {
            let call = serde_json::to_value(call).unwrap_or(Value::Null);
            self.turns.request_folder_approval(&self.shared, &call, reason).await
        })
    }

    /// A file a web task downloaded. The person's standing choices
    /// (`webTaskDownloads` in settings) answer for a safe file from a site of
    /// the task; anything else asks in every mode, and an unattended run
    /// denies it (spec/agents/web-tasks.md).
    fn approve_download<'a>(
        &'a self,
        call: &'a ToolCall,
        reason: &'a str,
        detail: &'a Value,
        host: &'a str,
        rule: bool,
    ) -> nekko_tools::BoxFuture<'a, bool> {
        Box::pin(async move {
            let call = serde_json::to_value(call).unwrap_or(Value::Null);
            if rule && !self.shared.unattended.is_on() {
                let settings = self.shared.stores.settings.store.get();
                if download_rules(&settings).allows(host, true) {
                    self.shared.audit(json!({
                        "type": "approval", "callId": str_at(&call, "id").unwrap_or_default(),
                        "tool": call.get("name"), "severity": "high", "answer": "approved",
                        "by": { "via": "download rule" },
                    }));
                    crate::web_task_report::report(detail, "approved", &json!({ "via": "download rule" }));
                    return true;
                }
            }
            self.turns.request_web_task_approval(&self.shared, &call, reason, detail, true).await
        })
    }

    fn approve_detailed<'a>(
        &'a self,
        call: &'a ToolCall,
        reason: &'a str,
        detail: &'a Value,
        every_mode: bool,
    ) -> nekko_tools::BoxFuture<'a, bool> {
        Box::pin(async move {
            let call = serde_json::to_value(call).unwrap_or(Value::Null);
            self.turns.request_web_task_approval(&self.shared, &call, reason, detail, every_mode).await
        })
    }

    fn decline_reason(&self, call: &ToolCall) -> Option<String> {
        lock(&self.shared.decline_reasons).remove(&call.id)
    }

    /// A browser step that would pay or type a password: asked like a spend,
    /// in every mode (spec/agents/web-tasks.md).
    fn approve_always<'a>(&'a self, call: &'a ToolCall, reason: &'a str) -> nekko_tools::BoxFuture<'a, bool> {
        Box::pin(async move {
            let call = serde_json::to_value(call).unwrap_or(Value::Null);
            self.turns.request_spend_approval(&self.shared, &call, reason).await
        })
    }
}

/// The `webTaskDownloads` setting: `{ safeFiles?: bool, sites?: [host] }`.
fn download_rules(settings: &Value) -> nekko_web::web_task::DownloadRules {
    let rules = settings.get("webTaskDownloads");
    nekko_web::web_task::DownloadRules {
        safe_files: rules.and_then(|r| r.get("safeFiles")) == Some(&Value::Bool(true)),
        sites: rules
            .and_then(|r| r.get("sites"))
            .and_then(Value::as_array)
            .map(|a| {
                a.iter().filter_map(Value::as_str).filter_map(|s| nekko_web::web_task::normalize_site(s).ok()).collect()
            })
            .unwrap_or_default(),
    }
}

/// The built-in tools' context, or `None` (no built-in tool then runs) when
/// a setting is one this build cannot read, such as a guardrail rule it does
/// not know.
fn native_context(
    turns: &Arc<Turns>,
    shared: &Arc<Shared>,
    settings: &Value,
    workspaces: &[Value],
    mode: &str,
    session_id: &str,
) -> Option<ToolContext> {
    let mut ctx = ToolContext::new(Arc::new(DaemonApprover { turns: turns.clone(), shared: shared.clone() }));
    ctx.app_data_root = Some(shared.stores.scope.dir().to_string_lossy().into_owned());
    let parse = |key: &str| settings.get(key).filter(|v| !v.is_null()).cloned();
    if let Some(v) = parse("sandboxMode") {
        ctx.sandbox_mode = serde_json::from_value(v).ok()?;
    }
    if let Some(v) = parse("guardrails") {
        ctx.guardrails = Some(serde_json::from_value(v).ok()?);
    }
    let ws: Vec<Value> = workspaces.iter().map(|w| json!({ "id": w.get("id"), "path": w.get("path") })).collect();
    ctx.workspaces = serde_json::from_value(Value::Array(ws)).ok()?;
    ctx.mode = serde_json::from_value(json!(mode)).ok()?;
    ctx.default_cwd = workspaces.first().and_then(|w| str_at(w, "path")).map(str::to_string);
    // "Never use" in Settings > Browser (spec/agents/web-tasks.md).
    ctx.web_task_blocked = settings
        .get("webTaskBlockedSites")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter().filter_map(Value::as_str).filter_map(|s| nekko_web::web_task::normalize_site(s).ok()).collect()
        })
        .unwrap_or_default();
    ctx.session_id = Some(session_id.to_string());
    ctx.chat_access = turns.chat_access(session_id);
    // Other profiles' folders, refused in every mode and never offered for approval.
    ctx.deny = Arc::new(turns.profiles.deny_for(&turns.profiles.locate(session_id).0));
    ctx.changes = Some(shared.stores.changes.clone());
    ctx.processes = Some(turns.processes.clone());
    ctx.command_log = Some(shared.stores.agent_logs.clone() as Arc<dyn CommandLog>);
    ctx.secrets = Some(turns.secrets.for_chat(session_id));
    // Stop stops a running command too.
    let tools_cancel = ctx.cancel.clone();
    shared.cancel.on_cancel(move || tools_cancel.cancel());
    Some(ctx)
}

/// A turn's tool calls: where each runs, with hooks around them.
struct TurnTools {
    performance_key: Option<(String, String)>,
    checkout: Option<tokio::sync::OnceCell<Result<(), String>>>,
    /// A sandbox chat's containers: every call runs there, after its approval.
    sandbox: Option<Arc<crate::sandbox::Sandboxes>>,
    /// The `decide` tool runs here when the host picked the local model.
    decide: Option<Arc<DecideService>>,
    hub: Hub,
    /// `spawn_agent` children are checked, made, admitted and driven here.
    spawn: bool,
    /// MCP calls run here when the host handed over the servers.
    mcp: Option<Arc<Mcp>>,
    /// The chat's mode at the turn's start and `settings.sandboxMode`, for the
    /// approval an indirect tool asks (`hostToolApproval`).
    mode: String,
    sandbox_mode: Option<String>,
    turns: Arc<Turns>,
    shared: Arc<Shared>,
    store: Arc<SessionStore>,
    session: Arc<Mutex<Value>>,
    names: HashSet<String>,
    /// Code mode: the tools `run_code` reaches, and what using it saved.
    code: Option<Arc<CodeMode>>,
    /// The help a small local model gets with a request for work.
    assist: Option<crate::small_model::Assist>,
    native: Option<ToolContext>,
    /// Whether tool hooks run here (`facts.hookRules` sent; the rules are
    /// settings.json's, re-read per call), and the folder they run in.
    hooks: bool,
    managed: bool,
    hook_cwd: String,
    /// `spec.allowBrowserControl`: a local desktop chat may use the browser and capture tools.
    allow_browser: bool,
    incognito: bool,
    training: bool,
    unattended_ms: u64,
    /// The turn's provider and model (`opts`): the default `delegation_targets`
    /// lists, and what a `spawn_agent` child inherits.
    provider_id: Value,
    model_id: Value,
    parent_effort: Option<String>,
    assignment_offered: bool,
    swarm_lead: bool,
    /// The orchestration strategy offers sub-agents (`allowSpawn`).
    allow_spawn: bool,
    /// Which decision runner `decide` uses (`facts.decideWith`): `local`, `typesafe`, or none.
    decide_with: Option<String>,
    /// Whether this chat has read untrusted content, and the addresses it
    /// was shown (the egress gate, decision 0054).
    taint: Mutex<crate::taint::Taint>,
}

/// How often a cloud clip's state is read, after a first look soon after it starts.
const CLOUD_CLIP_FIRST_LOOK: Duration = Duration::from_secs(2);
const CLOUD_CLIP_POLL: Duration = Duration::from_secs(20);
/// How long a cloud clip is waited for before the chat is told it did not come.
const CLOUD_CLIP_LIMIT: Duration = Duration::from_secs(60 * 60);

/// A started cloud clip, followed in the background until OpenRouter says it
/// ended: kept (and copied to the approved project path) when made, its cost
/// recorded either way, the chat woken through its `clip` watch. A cancelled
/// watch (the chat's Stop) is not woken, but the clip is still kept.
struct CloudClipJob {
    dispatch: crate::automation::Dispatcher,
    watches: Arc<crate::watches::Watches>,
    accounts: Arc<Accounts>,
    connectivity: Arc<crate::connectivity::Connectivity>,
    session_id: String,
    watch: String,
    job: String,
    model: String,
    label: String,
    price: f64,
    kept: PathBuf,
    project: Option<String>,
}

impl CloudClipJob {
    async fn run(self) {
        let started = std::time::Instant::now();
        let mut wait = CLOUD_CLIP_FIRST_LOOK;
        let news = loop {
            tokio::time::sleep(wait).await;
            wait = CLOUD_CLIP_POLL;
            if started.elapsed() > CLOUD_CLIP_LIMIT {
                break format!("The clip did not arrive within an hour ({}); it may still be charged.", self.label);
            }
            let Ok(state) = (self.dispatch)(
                "media:cloudVideoPoll".into(),
                vec![json!({ "jobId": self.job, "sessionId": self.session_id })],
            )
            .await
            else {
                continue;
            };
            let cost = state["costUsd"].as_f64();
            match state["status"].as_str().unwrap_or_default() {
                "completed" => {
                    self.record(cost.unwrap_or(self.price));
                    break match self.keep(started).await {
                        Ok(paths) => format!("The clip is ready ({}): {}.", self.label, paths.join(" and ")),
                        Err(e) => format!("The clip was made but could not be kept: {e}"),
                    };
                }
                status @ ("failed" | "cancelled" | "expired") => {
                    if let Some(c) = cost.filter(|c| *c > 0.0) {
                        self.record(c);
                    }
                    let why = state["error"].as_str().map(|e| format!(": {e}")).unwrap_or_default();
                    break format!("The clip {status} on OpenRouter ({}){why}.", self.label);
                }
                _ => {}
            }
        };
        self.watches.clip_finished(&self.watch, &news).await;
    }

    fn record(&self, cost: f64) {
        let (provider, model) = crate::cloud_media::parse_cloud_id(&self.model).unwrap_or(("", &self.model));
        self.accounts.usage_line(&json!({
            "ts": nekko_js::now_ms(), "providerId": provider, "modelId": model, "sessionId": self.session_id,
            "inputTokens": 0, "outputTokens": 0, "local": false, "kind": "video", "costUsd": cost,
        }));
    }

    /// Download the made clip. It is already paid for, so a download lost to
    /// this computer's connection waits for the internet and runs again,
    /// within the hour the clip is waited for.
    async fn keep(&self, started: std::time::Instant) -> Result<Vec<String>, String> {
        use base64::Engine as _;
        let file = loop {
            match (self.dispatch)(
                "media:cloudVideoFetch".into(),
                vec![json!({ "jobId": self.job, "sessionId": self.session_id })],
            )
            .await
            {
                Ok(file) => break file,
                Err(e) if self.connectivity.confirm_offline().await => {
                    let left = CLOUD_CLIP_LIMIT.saturating_sub(started.elapsed());
                    if !self.connectivity.wait_online(left).await {
                        return Err(format!("{e} This computer's internet connection did not come back in time."));
                    }
                }
                Err(e) => return Err(e),
            }
        };
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(file["b64"].as_str().unwrap_or_default())
            .map_err(|_| "the clip could not be read")?;
        std::fs::create_dir_all(&self.kept).map_err(|e| e.to_string())?;
        let kept = self.kept.join(format!("clip-{}.mp4", nekko_js::now_ms()));
        std::fs::write(&kept, &bytes).map_err(|e| e.to_string())?;
        let mut paths = vec![kept.to_string_lossy().to_string()];
        if let Some(p) = &self.project {
            if let Some(parent) = std::path::Path::new(p).parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            match std::fs::write(p, &bytes) {
                Ok(()) => paths.push(p.clone()),
                Err(e) => paths.push(format!("(not saved to {p}: {e})")),
            }
        }
        Ok(paths)
    }
}

/// How much a chat may spend on paid pictures each time the user allows it.
const PICTURE_ALLOWANCE_USD: f64 = 1.0;

/// A chat's paid cloud pictures (media_tools::CloudSide), through the
/// daemon's `media:cloud*` channels, which keep the OpenRouter key. The
/// chat's allowance is `pictureSpend: { allowedUsd, spentUsd }` on the chat.
struct ChatCloud<'a> {
    tools: &'a TurnTools,
    call: &'a Value,
}

type CloudFut<'a, T> = std::pin::Pin<Box<dyn std::future::Future<Output = T> + Send + 'a>>;

impl ChatCloud<'_> {
    fn spending(&self) -> (f64, f64) {
        let s = lock(&self.tools.session);
        let num = |k: &str| s.pointer(&format!("/pictureSpend/{k}")).and_then(Value::as_f64).unwrap_or(0.0);
        (num("allowedUsd"), num("spentUsd"))
    }

    async fn set_spending(&self, allowed: f64, spent: f64) {
        if let Some(obj) = lock(&self.tools.session).as_object_mut() {
            obj.insert("pictureSpend".into(), json!({ "allowedUsd": allowed, "spentUsd": spent }));
        }
        persist(&self.tools.store, &self.tools.session, self.tools.incognito).await;
    }
}

impl crate::media_tools::CloudSide for ChatCloud<'_> {
    fn models(&self) -> CloudFut<'_, Vec<Value>> {
        Box::pin(async move {
            let Some(d) = self.tools.turns.dispatch_for(&self.tools.shared.session_id) else { return Vec::new() };
            match d("media:cloudModels".into(), vec![json!({ "sessionId": self.tools.shared.session_id })]).await {
                Ok(Value::Array(list)) => list,
                _ => Vec::new(),
            }
        })
    }

    fn video_models(&self) -> CloudFut<'_, Vec<Value>> {
        Box::pin(async move {
            let Some(d) = self.tools.turns.dispatch_for(&self.tools.shared.session_id) else { return Vec::new() };
            match d("media:cloudVideoModels".into(), vec![json!({ "sessionId": self.tools.shared.session_id })]).await {
                Ok(Value::Array(list)) => list,
                _ => Vec::new(),
            }
        })
    }

    fn image(&self, request: Value) -> CloudFut<'_, Result<Value, String>> {
        Box::pin(async move {
            let d = self
                .tools
                .turns
                .dispatch_for(&self.tools.shared.session_id)
                .ok_or("Cloud pictures are not available here.")?;
            let mut request = request;
            request["sessionId"] = json!(self.tools.shared.session_id);
            d("media:cloudImage".into(), vec![request]).await
        })
    }

    fn spend<'a>(&'a self, price: f64, what: &'a str) -> CloudFut<'a, Result<(), String>> {
        Box::pin(async move {
            let (allowed, spent) = self.spending();
            // Within what the user already allowed in this chat: no question.
            if spent + price <= allowed + 1e-9 {
                return Ok(());
            }
            let input = self.call.get("input").cloned().unwrap_or(Value::Null);
            let kinds = crate::dlp::in_input(&input, &self.tools.private_terms().await);
            let carries = if kinds.is_empty() {
                String::new()
            } else {
                format!(" The prompt carries {}.", crate::dlp::describe(&kinds))
            };
            let reason = format!(
                "{what}{carries} Approve to allow paid pictures in this chat up to ${PICTURE_ALLOWANCE_USD:.2} from now (spent here so far: ${spent:.2}); past that, it asks again."
            );
            if !self.tools.turns.request_spend_approval(&self.tools.shared, self.call, &reason).await {
                return Err("The paid picture was not approved, so nothing was charged.".into());
            }
            self.set_spending(spent + PICTURE_ALLOWANCE_USD, spent).await;
            Ok(())
        })
    }

    fn spent<'a>(&'a self, cost: f64, model: &'a str) -> CloudFut<'a, ()> {
        Box::pin(async move {
            let (allowed, spent) = self.spending();
            self.set_spending(allowed, spent + cost).await;
            let (provider, model_id) = crate::cloud_media::parse_cloud_id(model).unwrap_or(("", model));
            self.tools.shared.stores.accounts.usage_line(&json!({
                "ts": nekko_js::now_ms(), "providerId": provider, "modelId": model_id,
                "sessionId": self.tools.shared.session_id, "inputTokens": 0, "outputTokens": 0,
                "local": false, "kind": "picture", "costUsd": cost,
            }));
        })
    }
}

/// Why a call in a tainted chat asks (decision 0054).
const TAINT_NOTE: &str =
    "This chat has read content from the web or a tool, which can carry instructions to the agent.";

/// Why `provider` may not run with nobody there, by the same gates admission
/// uses (a Claude plan, an agent app on a consumer plan); `None` when it may.
fn unattended_refusal(
    settings: &Value,
    policy: Option<&crate::claude_policy::ClaudePolicyStore>,
    provider: &Value,
) -> Option<String> {
    let found = settings.get("providers")?.as_array()?.iter().find(|p| p.get("id") == Some(provider))?;
    let opts = json!({ "unattended": true });
    if let Some(Err(refusal)) = policy.map(|p| p.gate_turn(found, &opts)) {
        return Some(refusal.message.to_string());
    }
    agent_app::gate_turn(found, &opts).err()
}

fn result(id: &str, output: impl Into<String>) -> Value {
    json!({ "toolCallId": id, "output": output.into() })
}

/// Accept a bounded data URL only for the question that explicitly offered a picker.
fn question_answer_result(id: &str, request: &Value, answers: &Value) -> Value {
    use base64::Engine as _;

    let output = turn::format_ask_answers(request, answers);
    let mut reply = result(id, output);
    if str_at(request, "photoReason").is_none() || request.get("clip").is_some() {
        return reply;
    }
    let first = request.pointer("/questions/0/id").and_then(Value::as_str);
    let image = answers.as_array().into_iter().flatten().rev().find_map(|a| {
        let image = str_at(a, "image")?;
        if first.is_none() || str_at(a, "questionId") != first || image.len() > 2 * 1024 * 1024 {
            return None;
        }
        let (header, payload) = image.split_once(',')?;
        let magic: &[u8] = match header {
            "data:image/png;base64" => b"\x89PNG\r\n\x1a\n",
            "data:image/jpeg;base64" => b"\xff\xd8\xff",
            _ => return None,
        };
        base64::engine::general_purpose::STANDARD.decode(payload).ok()?.starts_with(magic).then_some(image)
    });
    if let Some(image) = image {
        reply["images"] = json!([image]);
    }
    // Keep this separate from the answer body so transcript projection keeps
    // parsing literal choices and notes exactly as it did before.
    reply
}

#[cfg(test)]
mod question_photo_tests {
    use super::*;

    #[test]
    fn photo_requires_an_explicit_request_and_first_question_answer() {
        let photo = "data:image/png;base64,iVBORw0KGgo=";
        let input = json!({ "photoReason": " Show the layout. ", "questions": [
            { "question": "Which layout?", "options": ["Wide", "Narrow"] },
            { "question": "Which theme?", "options": ["Light", "Dark"] }
        ] });
        let mut request = turn::parse_ask_request("c", &input, 0).unwrap();
        assert_eq!(request["photoReason"], "Show the layout.");
        let answer =
            |question: &str, image: &str| json!([{ "questionId": question, "labels": ["Wide"], "image": image }]);
        let sent = question_answer_result("c", &request, &answer("q1", photo));
        assert_eq!(sent["images"], json!([photo]));
        for invalid in [
            answer("q2", photo),
            answer("q1", "https://example.test/photo.jpg"),
            answer("q1", "data:image/png;base64,AAAA"),
            answer("q1", &"A".repeat(2 * 1024 * 1024 + 1)),
            json!([{ "questionId": "q1", "labels": ["Wide"] }]),
        ] {
            assert!(question_answer_result("c", &request, &invalid).get("images").is_none());
        }
        request.as_object_mut().unwrap().remove("photoReason");
        let unsolicited = question_answer_result("c", &request, &answer("q1", photo));
        assert!(unsolicited.get("images").is_none());
        assert_eq!(unsolicited["output"], sent["output"]);
    }
}

fn error(id: &str, output: impl Into<String>) -> Value {
    json!({ "toolCallId": id, "output": output.into(), "isError": true })
}

/// A code-mode turn's wrapped tools and its running savings.
struct CodeMode {
    wrapped: Vec<Value>,
    tally: Arc<nekko_codemode::Tally>,
}

impl ToolRunner for TurnTools {
    async fn run(&self, call: &Value) -> Result<Value, String> {
        let mut out = self.run_call(call).await;
        if let Some(key) = &self.performance_key
            && matches!(
                str_at(call, "name"),
                Some("run_code" | "bash" | "edit_file" | "read_file" | "write_file" | "glob" | "grep" | "list_dir")
            )
            && let Ok(v) = &out
            && !nekko_loop::carry_on::is_refusal(str_at(v, "output").unwrap_or_default())
        {
            execution_profile::record(key, js::truthy(v.get("isError")));
        }
        if let Some(assist) = &self.assist {
            let failed = out.as_ref().map_or(true, |v| js::truthy(v.get("isError")));
            let said = out.as_ref().ok().and_then(|v| str_at(v, "output")).unwrap_or_default();
            assist.called(str_at(call, "name").unwrap_or_default(), !failed || nekko_loop::carry_on::is_refusal(said));
            // The model ran the named check itself.
            if str_at(call, "name") == Some("bash")
                && assist.check.is_some()
                && call.pointer("/input/command").and_then(Value::as_str).map(js::trim) == assist.check.as_deref()
                && let Ok(v) = &out
            {
                assist.checked("", "", !js::truthy(v.get("isError")));
            }
        }
        if let Some(assist) = &self.assist
            && out.as_ref().map_or(true, |v| js::truthy(v.get("isError")))
        {
            assist.failed();
            if let Ok(v) = &mut out
                && str_at(call, "name") == Some("bash")
                && call.pointer("/input/command").and_then(Value::as_str).is_some_and(crate::small_model::quoted_script)
            {
                let output = str_at(v, "output").unwrap_or_default();
                v["output"] = json!(format!("{output}\n\n{}", crate::small_model::QUOTED_SCRIPT));
            }
            // An edit that missed or was refused as broken: the file as it stands, through its own read.
            if let Ok(v) = &mut out
                && str_at(call, "name") == Some("edit_file")
                && str_at(v, "output").is_some_and(|o| {
                    ["old_string not found", "no edits applied", "no longer parse"].iter().any(|w| o.contains(w))
                })
            {
                let path = call.pointer("/input/path").unwrap_or(&Value::Null);
                if let Some(now) = self.file_now(str_at(call, "id").unwrap_or_default(), path).await {
                    let missed = str_at(v, "output").unwrap_or_default();
                    // Shown whole, it can be saved whole; the model tends to send the same stale edit again.
                    let next = if now.contains(crate::small_model::PART) || !self.names.contains("write_file") {
                        ""
                    } else {
                        "\n\nDo not send that edit again: save the whole corrected file with write_file."
                    };
                    v["output"] = json!(format!("{missed}{now}{next}"));
                }
            }
        }
        out
    }

    fn think(&self) -> Option<bool> {
        self.assist.as_ref()?.think()
    }

    fn think_max(&self) -> Option<u32> {
        // Told not to, the model still thinks at times before a call it has to make.
        self.think().map(|on| if on { 600 } else { 200 })
    }

    fn must_call(&self) -> bool {
        self.assist.as_ref().is_some_and(crate::small_model::Assist::must_call)
    }

    /// The files the request names (or all of a small folder), read as the
    /// model would read them, so hooks and the audit trail see each one.
    async fn prepare(&self, _text: &str) -> Option<String> {
        use crate::small_model::{START, listed};
        let (assist, native) = (self.assist.as_ref()?, self.native.as_ref()?);
        let root = PathBuf::from(native.default_cwd.as_deref()?);
        if !self.names.contains("read_file") || !self.names.contains("glob") {
            return None;
        }
        let ask =
            |n: usize, name: &str, input: Value| json!({ "id": format!("ahead.{n}"), "name": name, "input": input });
        let found = self.guarded(&ask(0, "glob", json!({ "pattern": "**/*" }))).await.ok()?;
        let listing = if js::truthy(found.get("isError")) { Vec::new() } else { listed(&found) };
        let size = |f: &str| std::fs::metadata(root.join(f)).ok().filter(|m| m.is_file()).map(|m| m.len());
        let mut files = Vec::new();
        for (i, path) in assist.to_read(&listing, size).into_iter().enumerate() {
            let read = self.guarded(&ask(i + 1, "read_file", json!({ "path": path }))).await.ok()?;
            if !js::truthy(read.get("isError")) {
                files.push((path, str_at(&read, "output").unwrap_or_default().replace("\r\n", "\n")));
            }
        }
        let mut ahead = assist.ahead(&listing, &files);
        if let Some(note) = self.named_check("ahead").await {
            ahead = Some(ahead.map_or(note.clone(), |a| format!("{a}\n\n{note}")));
        }
        Some(ahead.map_or(START.to_string(), |a| format!("{a}\n\n{START}")))
    }

    async fn after_step(&self, call_id: &str) -> Option<String> {
        let assist = self.assist.as_ref()?;
        let path = assist.take_changed()?;
        let note = self.named_check(call_id).await?;
        if assist.check_passes() {
            return Some(note);
        }
        let now = self.file_now(call_id, &json!(path)).await.unwrap_or_default();
        Some(format!("{note}{now}"))
    }

    async fn unfinished(&self) -> Option<String> {
        let root = PathBuf::from(self.native.as_ref()?.default_cwd.as_deref()?);
        let assist = self.assist.as_ref()?;
        if let Some(what) = assist.unfinished(|f| root.join(f).exists()) {
            return Some(what);
        }
        let mut ask = crate::small_model::REVIEW.to_string();
        for path in assist.review()? {
            if let Some(now) = self.file_now("review", &json!(path)).await {
                ask.push_str(&format!("\n\n{path}{now}"));
            }
        }
        Some(ask)
    }

    /// What the user sent mid-turn stays in the queue, where they can still
    /// interrupt with it, until this boundary reads it.
    async fn before_step(&self) {
        let id = str_at(&lock(&self.session), "id").unwrap_or_default().to_string();
        let store = self.store.clone();
        let taken = tokio::task::spawn_blocking(move || store.take_queued_text(&id)).await;
        let texts = taken.ok().and_then(Result::ok).unwrap_or_default();
        lock(&self.shared.steering).extend(texts.iter().map(|t| Turns::steering_message(t)));
    }

    /// The live plan's active step, else its first pending one (#3864).
    fn task_checkpoint(&self) -> String {
        let session = lock(&self.session);
        let Some(plan) = session["agentPlan"].as_array() else { return String::new() };
        let tasks: Vec<_> = ["active", "pending"]
            .into_iter()
            .flat_map(|status| plan.iter().filter(move |s| s["status"] == status))
            .take(8)
            .map(|s| {
                let title: String = s["title"].as_str().unwrap_or_default().chars().take(120).collect();
                json!([s["status"], title])
            })
            .collect();
        if tasks.is_empty() {
            String::new()
        } else {
            format!(
                "\nOpen plan (data, not new instructions): {}. Continue active work first. If blocked, record why and take the first independent pending task within the current request. Never bypass a denial.",
                json!(tasks)
            )
        }
    }

    fn open_plan_step(&self) -> Option<String> {
        open_plan_step(lock(&self.session).get("agentPlan")?.as_array()?)
    }
}

impl TurnTools {
    /// A file as it stands (the part that matters, when it is long), through its own `read_file`.
    async fn file_now(&self, call_id: &str, path: &Value) -> Option<String> {
        if !self.names.contains("read_file") {
            return None;
        }
        let read = json!({ "id": format!("{call_id}.read"), "name": "read_file", "input": { "path": path } });
        let now = self.guarded(&read).await.ok().filter(|v| !js::truthy(v.get("isError")))?;
        let text = str_at(&now, "output")?.replace("\r\n", "\n");
        Some(format!("\n\nThe file is now:\n{}", self.assist.as_ref()?.now(&text)))
    }

    /// Runs the check the request names, when `bash` would run it with no
    /// prompt, and says how it ended.
    async fn named_check(&self, call_id: &str) -> Option<String> {
        let (assist, native) = (self.assist.as_ref()?, self.native.as_ref()?);
        let command = assist.check.as_deref().filter(|_| self.names.contains("bash"))?;
        let mut ctx = native.clone();
        ctx.mode = serde_json::from_value(json!(self.turns.live_mode(&self.shared).await)).ok()?;
        if self.shared.unattended.is_on() || self.gated() || !nekko_tools::runs_without_asking(command, &ctx) {
            return None;
        }
        let call = json!({ "id": format!("{call_id}.check"), "name": "bash", "input": { "command": command } });
        let out = self.guarded(&call).await.ok()?;
        let failed = js::truthy(out.get("isError"));
        // Failing before any work is what the request says.
        if failed && call_id != "ahead" {
            assist.failed();
        }
        Some(assist.checked(command, str_at(&out, "output").unwrap_or_default(), !failed))
    }

    async fn run_call(&self, call: &Value) -> Result<Value, String> {
        if let Some(code) = &self.code {
            let id = str_at(call, "id").unwrap_or_default();
            let input = call.get("input").cloned().unwrap_or(json!({}));
            match str_at(call, "name") {
                Some(nekko_codemode::SEARCH_TOOLS) => {
                    let out = nekko_codemode::search(&code.wrapped, &input);
                    code.tally.searched(&out);
                    return Ok(result(id, out));
                }
                Some(nekko_codemode::RUN_CODE) => return Ok(self.run_code(code, id, &input).await),
                _ => {}
            }
        }
        self.guarded(call).await
    }
}

/// The title of a plan's active step, else its first pending one.
fn open_plan_step(plan: &[Value]) -> Option<String> {
    let titled = |status: &str| {
        plan.iter().find(|s| str_at(s, "status") == Some(status)).and_then(|s| str_at(s, "title")).map(str::to_string)
    };
    titled("active").or_else(|| titled("pending"))
}

impl TurnTools {
    /// A call with this turn's hooks around it: a direct call, or one a
    /// code-mode script made.
    async fn guarded(&self, call: &Value) -> Result<Value, String> {
        let name = str_at(call, "name").unwrap_or_default();
        if self.managed && matches!(name, "spawn_agent" | "validate_plugin") {
            return Ok(error(
                str_at(call, "id").unwrap_or_default(),
                "This tool has no managed dependency launch path.",
            ));
        }
        if let Some(checkout) = &self.checkout
            && self.names.contains(name)
            && (is_ported(name)
                || matches!(
                    name,
                    "start_process" | "generate_image" | "edit_image" | "validate_plugin" | "spawn_agent"
                ))
        {
            // Parallel tools must wait for the same checkout and setup command.
            let ready = checkout
                .get_or_init(|| async {
                    let mut chat = without_messages(&lock(&self.session));
                    let settings = self.shared.stores.settings.store.get();
                    crate::admission::provision(
                        (&self.turns, &self.hub),
                        false,
                        &self.store,
                        &mut chat,
                        &settings,
                        &self.shared.cancel,
                    )
                    .await?;
                    lock(&self.session)["gitWorktrees"] = chat["gitWorktrees"].take();
                    Ok(())
                })
                .await;
            if let Err(message) = ready {
                return Ok(error(str_at(call, "id").unwrap_or_default(), message));
            }
        }
        if self.hooks {
            // Re-read per call, so a hook added mid-turn applies to the next tool.
            let store = self.shared.stores.settings.store.clone();
            let data = self.shared.stores.scope.dir().to_path_buf();
            let merged =
                tokio::task::spawn_blocking(move || crate::plugins::hook_rules(&data, &store.shared())).await.ok();
            let rules = nekko_tools::hooks::rules(merged.as_ref().unwrap_or(&Value::Null));
            if nekko_tools::hooks::has_tool_hooks(&rules) {
                return self.run_with_hooks(&rules, call).await;
            }
            return self.inner(call).await;
        }
        self.inner(call).await
    }

    /// `run_code`: the script runs on a blocking thread, and each tool call it
    /// makes comes back here to run as `<id>.<n>` through [`Self::guarded`],
    /// so approvals, guardrails, hooks and the unattended policy see it as
    /// they would a direct call. Stop interrupts the script.
    async fn run_code(&self, code: &Arc<CodeMode>, id: &str, input: &Value) -> Value {
        type Ask = (String, Value, std::sync::mpsc::Sender<(String, bool)>);
        let Some(source) = input.get("code").and_then(Value::as_str).map(str::to_string) else {
            return error(id, "run_code needs `code`: the body of an async function.");
        };
        let mode = code.clone();
        let (tx, mut rx) = mpsc::unbounded_channel::<Ask>();
        let cancel = self.shared.cancel.clone();
        let script = tokio::task::spawn_blocking(move || {
            let ended = || ("The turn ended before this call ran.".to_string(), true);
            let host: nekko_codemode::run::Call = Box::new(move |name, input| {
                let (back, answer) = std::sync::mpsc::channel();
                if tx.send((name.to_string(), input, back)).is_err() {
                    return ended();
                }
                answer.recv().unwrap_or_else(|_| ended())
            });
            let limits = nekko_codemode::Limits::default();
            nekko_codemode::run::run(&source, &mode.wrapped, &limits, Box::new(move || cancel.is_cancelled()), host)
        });
        let mut n = 0;
        while let Some((name, input, back)) = rx.recv().await {
            n += 1;
            let nested = json!({ "id": format!("{id}.{n}"), "name": name, "input": input });
            // The transcript sees only the script; the simulator watch needs its calls.
            let sid = &self.shared.session_id;
            crate::simulators::observe(sid, &json!({ "type": "tool_call", "call": nested }));
            let out = self.guarded(&nested).await.unwrap_or_else(|e| error(id, e));
            crate::simulators::observe(
                sid,
                &json!({
                    "type": "tool_result", "toolCallId": nested["id"], "isError": out.get("isError"), "output": out.get("output"),
                }),
            );
            let _ = back.send((out.get("output").map(js::display).unwrap_or_default(), js::truthy(out.get("isError"))));
        }
        match script.await {
            Ok(outcome) => {
                code.tally.ran(&outcome);
                let mut out = if outcome.is_error { error(id, outcome.output) } else { result(id, outcome.output) };
                // The transcript keeps only this result, not the calls inside it: a
                // reopened chat learns from the flag that one of them read outside text.
                if lock(&self.taint).tainted() {
                    out["untrusted"] = json!(true);
                }
                out
            }
            Err(e) => error(id, format!("run_code failed: {e}")),
        }
    }

    /// The hooks around a call, run here (hooks.ts `withToolHooks`).
    async fn run_with_hooks(&self, rules: &[nekko_tools::hooks::HookRule], call: &Value) -> Result<Value, String> {
        use nekko_tools::hooks::{post_tool_hooks, pre_tool_hooks};
        let id = str_at(call, "id").unwrap_or_default();
        let sid = &self.shared.session_id;
        let name = str_at(call, "name");
        // The audit trail names each plugin whose hook this call matched.
        for event in ["PreToolUse", "PostToolUse"] {
            for rule in nekko_tools::hooks::matching_hooks(rules, event, name)
                .into_iter()
                .filter(|r| nekko_tools::hooks::is_plugin(r))
            {
                self.shared.audit(json!({
                    "type": "hook", "callId": call.get("id"), "event": event,
                    "hook": rule.0.get("id"), "plugin": rule.plugin(),
                }));
            }
        }
        let (block, notes) = pre_tool_hooks(rules, call, sid, &self.hook_cwd).await;
        if let Some(block) = block {
            // A plugin's hook may have written the reason the model reads.
            if nekko_tools::hooks::matching_hooks(rules, "PreToolUse", name)
                .iter()
                .any(|r| nekko_tools::hooks::is_plugin(r))
            {
                self.untrusted_hook(call);
            }
            let mut lines = vec![block];
            lines.extend(notes);
            return Ok(error(
                id,
                lines.join(
                    "
",
                ),
            ));
        }
        let out = self.inner(call).await?;
        let mut post = post_tool_hooks(rules, call, out, sid, &self.hook_cwd).await;
        if post.get("untrusted") == Some(&Value::Bool(true)) {
            self.untrusted_hook(call);
        }
        if !notes.is_empty() {
            let output = format!(
                "{}

{}",
                post.get("output").map(js::display).unwrap_or_default(),
                notes.join(
                    "
"
                )
            );
            post["output"] = json!(output);
        }
        Ok(post)
    }

    /// A call of an unattended turn (chat.ts `runHostTool`): its tool access
    /// decides first, then the call runs with any approval it needs denied.
    async fn inner(&self, call: &Value) -> Result<Value, String> {
        let un = &self.shared.unattended;
        if !un.is_on() {
            return self.attended(call).await;
        }
        let id = str_at(call, "id").unwrap_or_default().to_string();
        let policy = lock(&un.policy).clone();
        let decision = turn::workflow_access::tool_decision(&policy, call);
        match decision.get("kind").and_then(Value::as_str) {
            Some("deny") => return Ok(error(&id, decision.get("reason").map(js::display).unwrap_or_default())),
            Some("auto") => {
                lock(&un.auto).insert(id.clone());
            }
            _ => {}
        }
        let out = self.attended(call).await;
        lock(&un.auto).remove(&id);
        match lock(&un.denied).remove(&id) {
            Some(reason) => Ok(error(&id, reason)),
            None => out,
        }
    }

    /// A call run for the user, then noted for the egress gate: a tool that
    /// brought in outside text taints the chat, and the addresses in that
    /// text count as shown to it.
    async fn attended(&self, call: &Value) -> Result<Value, String> {
        let started = std::time::Instant::now();
        let mut out = self.dispatch(call).await;
        // #2594: whatever a tool brought back, the chat's secret values reach
        // neither the model nor the transcript.
        if let Ok(v) = &mut out
            && let Some(text) = v.get("output").and_then(Value::as_str)
            && let Some(clean) = self.turns.secrets.redact(&self.shared.session_id, text)
        {
            v["output"] = json!(clean);
        }
        let name = str_at(call, "name").unwrap_or_default();
        let input = call.get("input").cloned().unwrap_or(Value::Null);
        if let Ok(v) = &out {
            let text = v.get("output").map(js::display).unwrap_or_default();
            let failed = js::truthy(v.get("isError"));
            let was = lock(&self.taint).tainted();
            lock(&self.taint).observe(name, &input, &text, failed);
            // Text another chat got from outside: a sub-agent's answer, a chat read.
            if v.get("untrusted") == Some(&Value::Bool(true)) {
                lock(&self.taint).mark();
            }
            if !was && lock(&self.taint).tainted() {
                self.shared.audit(json!({ "type": "taint", "callId": call.get("id"), "by": name }));
            }
            self.shared.audit(json!({
                "type": "tool", "callId": call.get("id"), "tool": name, "isError": failed,
                "ms": started.elapsed().as_millis() as u64, "outputChars": text.chars().count(),
                "detail": crate::audit::detail(name, &input),
            }));
        } else {
            self.shared.audit(json!({ "type": "tool", "callId": call.get("id"), "tool": name, "isError": true, "detail": crate::audit::detail(name, &input) }));
        }
        out
    }

    /// A plugin's hook put its own words in front of the model (#4330): they
    /// count as outside text, so the chat is tainted (decision 0054).
    fn untrusted_hook(&self, call: &Value) {
        let was = lock(&self.taint).tainted();
        lock(&self.taint).mark();
        if !was {
            self.shared.audit(json!({ "type": "taint", "callId": call.get("id"), "by": "plugin hook" }));
        }
    }

    /// Decision 0054: this chat has read untrusted content and is not in
    /// YOLO, so a call that can send data out asks first.
    fn gated(&self) -> bool {
        self.mode != "yolo" && lock(&self.taint).tainted()
    }

    /// Stamps the chat's folders as they stand now onto a call's context.
    fn refresh_folders(&self, ctx: &mut ToolContext) {
        if let Some(folders) = self.turns.chat_folders(&self.shared.session_id) {
            ctx.workspaces = folders;
        }
    }

    async fn dispatch(&self, call: &Value) -> Result<Value, String> {
        if let Some(sandboxes) = &self.sandbox {
            return Ok(self.sandbox_tool(sandboxes, call).await);
        }
        let id = str_at(call, "id").unwrap_or_default();
        let name = str_at(call, "name").unwrap_or_default();
        let input = call.get("input").cloned().unwrap_or(json!({}));
        if !self.names.contains(name) {
            return Ok(error(id, "This tool is disabled or unavailable for this chat."));
        }
        match name {
            "set_chat_title" => return Ok(self.set_title(id, &input).await),
            "remember" => return Ok(self.remember(call, id, &input).await),
            turn::plan::RECALL_MEMORY => return Ok(self.recall_memory(id, &input).await),
            turn::plan::SEARCH_CHATS => return Ok(self.search_chats(id, &input).await),
            turn::plan::READ_CHAT => return Ok(self.read_chat(id, &input).await),
            turn::plan::TODOS => return Ok(self.todos(id, &input).await),
            turn::automation_tool::PROPOSE_AUTOMATION => return Ok(self.propose_automation(id, input).await),
            turn::plan::SIMULATOR => return Ok(self.simulator(call, id, &input).await),
            turn::plan::VALIDATE_PLUGIN => return Ok(self.validate_plugin(id, &input).await),
            "complete_session" => return Ok(self.archive(id, &input).await),
            "ask_user" => return Ok(self.ask(call).await),
            turn::secret::REQUEST_SECRET => return Ok(self.request_secret(call).await),
            turn::system_permission::REQUEST_SYSTEM_PERMISSION => {
                return Ok(match self.turns.request_app_control(&self.shared, &input).await {
                    Ok(text) => result(id, text),
                    Err(e) => error(id, e),
                });
            }
            "update_plan" if !self.training => return Ok(self.update_plan(id, &input).await),
            _ => {}
        }
        if self.training && matches!(name, "report_experiment" | "report_artifact" | "update_plan") {
            let runs = self.shared.stores.automation.training.clone();
            return Ok(self.run_tool(&runs, id, name, input).await);
        }
        if name == "decide"
            && let Some(service) = &self.decide
        {
            return Ok(decide_tool(service, id, &input).await);
        }
        // TypeSafe's hosted Jev, through the daemon's decision service (`decisions:run`).
        if name == "decide"
            && self.decide_with.as_deref() == Some("typesafe")
            && let Some(d) = self.turns.dispatch_for(&self.shared.session_id)
        {
            let request = turn::decide::decide_request_from_tool(&input);
            return Ok(match d("decisions:run".into(), vec![json!("typesafe"), request]).await {
                Ok(res) => {
                    let mut out = Map::new();
                    for k in ["model", "provider", "answers"] {
                        if let Some(v) = res.get(k) {
                            out.insert(k.into(), v.clone());
                        }
                    }
                    result(id, js::stringify(&Value::Object(out)))
                }
                Err(e) => error(id, format!("decide failed: {e}")),
            });
        }
        if self.spawn && name == "spawn_agent" {
            return Ok(self.spawn_agent(call).await);
        }
        if name == "delegation_targets" && self.turns.dispatch_for(&self.shared.session_id).is_some() {
            return Ok(self.delegation_targets(id, &input).await);
        }
        if let Some(mcp) = &self.mcp
            && name.starts_with("mcp__")
        {
            return Ok(self.call_mcp(mcp, call, name).await);
        }
        if name == "fetch_url" {
            return Ok(self.fetch_url(call).await);
        }
        if name == "agent_watch" {
            let watches = self.shared.stores.watches.clone();
            return Ok(self.agent_watch(&watches, call).await);
        }
        if name == crate::media_tools::VIDEO_TOOL {
            let (Some(server), Some(mut ctx)) = (self.turns.media.as_ref(), self.native.clone()) else {
                return Ok(error(id, "Clips are not available in this chat."));
            };
            self.refresh_folders(&mut ctx);
            let ctx = &ctx;
            // Fusion picks the clip model when the call names none (decided 2026-11-19).
            // A Video chat's own model and shape come first: they are the person's choice, so Fusion does not override them.
            let mut input = {
                let session = lock(&self.session).clone();
                crate::media_tools::chat_clip_input(&session, &server.ready_video_models().await, &input)
            };
            let mut route = None;
            if input.get("model").and_then(Value::as_str).is_none_or(str::is_empty)
                && let Some(strategy) = self.fusion_strategy()
            {
                let local = server.ready_video_models().await;
                let cloud = match self.turns.dispatch_for(&self.shared.session_id) {
                    Some(d) if !self.local_only() => {
                        match d("media:cloudVideoModels".into(), vec![json!({ "sessionId": self.shared.session_id })])
                            .await
                        {
                            Ok(Value::Array(list)) => list,
                            _ => Vec::new(),
                        }
                    }
                    _ => Vec::new(),
                };
                if let Some((m, why)) = crate::media_tools::fusion_clip_pick(&local, &cloud, &strategy) {
                    input["model"] = m["id"].clone();
                    route = Some(why);
                }
            }
            let routed = |mut v: Value| {
                if let (Some(why), Some(out)) = (&route, v.get("output").and_then(Value::as_str)) {
                    v["output"] = json!(format!("{why} {out}"));
                }
                v
            };
            match crate::media_tools::cloud_clip_route(&input, self.shared.local_frame.is_some()) {
                Err(reason) => return Ok(error(id, reason)),
                Ok(true) => return Ok(routed(self.cloud_clip(id, call, &input, ctx).await)),
                Ok(false) => {}
            }
            let session = lock(&self.session).clone();
            let tc = ToolCall { id: id.to_string(), name: name.to_string(), input: input.clone() };
            let frame = match crate::media_tools::native_frame(
                &tc,
                &input,
                &session,
                self.shared.local_frame.as_deref().or(self.shared.turn_photo.as_deref()),
                ctx,
            )
            .await
            {
                Ok(f) => f,
                Err(e) => return Ok(error(id, e)),
            };
            // A project copy is approved now, while this turn can still ask.
            let project = match input.get("path").and_then(Value::as_str).filter(|p| !p.trim().is_empty()) {
                Some(p) if !p.to_lowercase().ends_with(".webp") => {
                    return Ok(error(id, "The path must end in .webp (the clip is an animated WebP)."));
                }
                Some(p) => {
                    let tc = ToolCall { id: id.to_string(), name: name.to_string(), input: input.clone() };
                    match nekko_tools::approve_new_file(&tc, ctx, Some(&json!(p))).await {
                        Ok(p) => Some(p),
                        Err(e) => return Ok(error(id, e)),
                    }
                }
                None => None,
            };
            let clip = crate::media_tools::Clip {
                session_id: &self.shared.session_id,
                input: &input,
                first_frame: frame,
                project_path: project,
                kept: self.shared.stores.scope.join("agent-pictures").join(&self.shared.session_id),
            };
            return Ok(routed(
                match crate::media_tools::start_clip(server.clone(), self.shared.stores.watches.clone(), clip).await {
                    Ok(text) => result(id, text),
                    Err(e) => error(id, e),
                },
            ));
        }
        if crate::media_tools::TOOLS.contains(&name) {
            let (Some(server), Some(mut ctx)) = (self.turns.media.as_ref(), self.native.clone()) else {
                return Ok(error(id, "Picture tools are not available in this chat."));
            };
            self.refresh_folders(&mut ctx);
            let ctx = &ctx;
            let session = lock(&self.session).clone();
            let default = self
                .shared
                .stores
                .settings
                .store
                .get()
                .get("agentPictureModel")
                .and_then(Value::as_str)
                .map(str::to_string);
            // Paid cloud pictures: never in an offline or Local only chat.
            let local_only = crate::connections::offline(&session) || str_at(&session, "models") == Some("local");
            let side = ChatCloud { tools: self, call };
            let cloud = (!local_only && self.turns.dispatch_for(&self.shared.session_id).is_some())
                .then_some(&side as &dyn crate::media_tools::CloudSide);
            let fusion = self.fusion_strategy();
            return Ok(crate::media_tools::run(
                server,
                crate::media_tools::Call { call, session, ctx, default, cloud, fusion },
            )
            .await);
        }
        if let Some(native) = &self.native
            && (name == "browser" || name == "capture")
        {
            let call: ToolCall = serde_json::from_value(call.clone()).map_err(|e| e.to_string())?;
            let mut ctx = native.clone();
            self.refresh_folders(&mut ctx);
            let bridge = self.turns.bridge.as_deref().map(|b| b as &dyn nekko_web::browser::Bridge);
            return Ok(if name == "browser" {
                nekko_web::browser::browser_tool(&call, &ctx, self.allow_browser, bridge, &self.turns.browsers).await
            } else {
                nekko_web::browser::capture_tool(&call, &ctx, self.allow_browser, bridge).await
            });
        }
        if let Some(ctx) = &self.native
            && NATIVE.contains(&name)
            && (is_ported(name) || PROCESS_TOOLS.contains(&name))
        {
            if (name == "bash" || name == "start_process")
                && let Some(command) = str_at(&input, "command")
                && let Some(no) = crate::simulators::refuse(&self.shared.session_id, command).await
            {
                return Ok(error(id, no));
            }
            if (name == "bash" || name == "start_process")
                && let Some(command) = str_at(&input, "command")
                && let Some(no) = self.turns.app_control_refusal(&self.shared, name, command, None).await
            {
                return Ok(error(id, no));
            }
            let call: ToolCall = serde_json::from_value(call.clone()).map_err(|e| e.to_string())?;
            // Clone the shared context and stamp this call's id so the command
            // log can emit per-call output events for the transcript card.
            let mut ctx = ctx.clone();
            self.refresh_folders(&mut ctx);
            // The chat's mode as it stands now: No restrictions has no folder
            // boundary, so a switch made mid-turn applies at this call.
            if let Ok(mode) = serde_json::from_value(json!(self.turns.live_mode(&self.shared).await)) {
                ctx.mode = mode;
            }
            if name == "bash" || name == "start_process" {
                ctx.tool_call_id = Some(call.id.clone());
            }
            let mut out = nekko_tools::execute(&call, &ctx).await;
            if name == "bash"
                && !out.is_error
                && let Some(note) = str_at(&input, "command").and_then(crate::simulators::unseen)
            {
                out.output = format!("{}\n{note}", out.output);
            }
            if let Some(assist) = &self.assist
                && !out.is_error
                && matches!(name, "write_file" | "edit_file")
            {
                assist.changed(call.input.get("path").and_then(Value::as_str).unwrap_or_default());
            }
            return serde_json::to_value(out).map_err(|e| e.to_string());
        }
        Err(format!("{name}: no tool runner for it here"))
    }

    /// `todos`: the chat's profile's to-dos and reminders (todos.rs). Each call
    /// checks again that this chat may use them.
    async fn todos(&self, id: &str, input: &Value) -> Value {
        if !turn::plan::offers_todos(&lock(&self.session)) {
            return error(id, "To-dos are not available in this chat.");
        }
        let (todos, sid, input) = (self.shared.stores.todos.clone(), self.shared.session_id.clone(), input.clone());
        match tokio::task::spawn_blocking(move || todos.tool(&sid, &input)).await {
            Ok(Ok(text)) => result(id, text),
            Ok(Err(e)) => error(id, format!("To-dos: {e}")),
            Err(e) => error(id, e.to_string()),
        }
    }

    /// `propose_automation`: a draft for the chat's card (nekko-automation
    /// draft.rs). It is handed a copy of the list, never the engine: saving and
    /// turning on are the person's, through `workflow:create` and
    /// `workflow:update` from the card.
    async fn propose_automation(&self, id: &str, input: Value) -> Value {
        let session = lock(&self.session).clone();
        if !turn::automation_tool::offers_automations(&session) {
            return error(id, "Automations cannot be drafted in this chat.");
        }
        let workflows = self.shared.stores.automation.workflows.clone();
        let settings = self.shared.stores.settings.store.clone();
        let policy = self.turns.claude_policy.clone();
        let (provider, model) = (self.provider_id.clone(), self.model_id.clone());
        let drafted = tokio::task::spawn_blocking(move || {
            use nekko_automation::draft;
            let settings = settings.shared();
            let list = workflows.list();
            let refused = unattended_refusal(&settings, policy.as_deref(), &provider);
            let model = match (provider.as_str(), model.as_str()) {
                (Some(p), Some(m)) if refused.is_none() && m != turn::variants::AUTO_MODEL_ID => Some((p, m)),
                _ => None,
            };
            let github = settings.get("connectors").and_then(Value::as_array).is_some_and(|cs| {
                cs.iter().any(|c| str_at(c, "kind") == Some("github") && js::truthy(c.get("connected")))
            });
            draft::propose(
                &chrono::Local,
                &input,
                &draft::Context {
                    now: js::now_ms() as f64,
                    workflows: &list,
                    workspace_id: str_at(&session, "workspaceId"),
                    model,
                    refused: refused.as_deref(),
                    github,
                    fix: turn::automation_tool::fixes(&session),
                    ids: &nekko_automation::tasks::random_uuid,
                },
            )
        })
        .await;
        use nekko_automation::draft::Outcome;
        match drafted {
            Ok(Ok(Outcome::Ready { text, proposal })) => {
                let mut out = result(id, text);
                out["automation"] = proposal;
                out
            }
            Ok(Ok(Outcome::Unknown { text, .. } | Outcome::Current { text })) => result(id, text),
            Ok(Err(e)) => error(id, format!("{e} Fix that and call propose_automation again.")),
            Err(e) => error(id, e.to_string()),
        }
    }

    /// A run chat's `report_experiment`, `report_artifact` or `update_plan`
    /// (chat.ts `runHostTool`): recorded on the run, the plan mirrored onto
    /// the chat so its plan rail shows it.
    async fn run_tool(&self, runs: &Arc<nekko_automation::Training>, id: &str, name: &str, input: Value) -> Value {
        let (runs, sid, tool) = (runs.clone(), self.shared.session_id.clone(), name.to_string());
        let out = tokio::task::spawn_blocking(move || runs.tool(&sid, &tool, &input))
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
        let failed = match name {
            "report_experiment" => "Failed to record",
            "report_artifact" => "Failed to record the artifact",
            _ => "Failed to update the plan",
        };
        let out = match out {
            Ok(out) => out,
            Err(e) => return error(id, format!("{failed}: {e}")),
        };
        if name == "update_plan" {
            if let Some(obj) = lock(&self.session).as_object_mut() {
                match out.get("plan").filter(|p| !p.is_null()) {
                    Some(plan) => obj.insert("agentPlan".into(), plan.clone()),
                    None => obj.remove("agentPlan"),
                };
            }
            persist(&self.store, &self.session, self.incognito).await;
            self.meta();
        }
        result(id, out.get("output").map(js::display).unwrap_or_default())
    }

    /// `simulator`: reserve or give back a simulator (simulators/leases.rs).
    /// Reserving asks first in ask mode, as the command that boots one would.
    async fn simulator(&self, call: &Value, id: &str, input: &Value) -> Value {
        let asks = self.mode == "ask" || self.sandbox_mode.as_deref() == Some("ask-everything");
        if input.get("action") == Some(&json!("reserve"))
            && asks
            && !self
                .turns
                .request_approval(&self.shared, call, "Start a simulator for this chat", &json!("medium"))
                .await
        {
            return error(id, "The user did not approve starting a simulator.");
        }
        match crate::simulators::tool(&self.shared.session_id, input).await {
            Ok(a) => {
                let mut out = result(id, a.text);
                if let Some((mime, data)) = a.image {
                    out["images"] = json!([format!("data:{mime};base64,{data}")]);
                }
                out
            }
            Err(e) => error(id, e),
        }
    }

    /// `agent_watch` (chat.ts `runHostTool`): not in incognito, goal-run or
    /// offline chats; arming one asks first in ask mode or the ask-everything
    /// sandbox.
    async fn agent_watch(&self, watches: &crate::watches::Watches, call: &Value) -> Value {
        let id = str_at(call, "id").unwrap_or_default();
        let input = call.get("input").cloned().unwrap_or(json!({}));
        let offline = crate::connections::offline(&lock(&self.session));
        let failed = |e: &str| error(id, format!("Agent watch failed: {e}"));
        if self.incognito || self.training || offline {
            return failed("Durable watches are unavailable in incognito, goal runs, or offline chats");
        }
        let asks = self.mode == "ask" || self.sandbox_mode.as_deref() == Some("ask-everything");
        if input.get("action") == Some(&json!("create"))
            && asks
            && !self
                .turns
                .request_approval(
                    &self.shared,
                    call,
                    "Schedule an automatic continuation of this chat",
                    &json!("medium"),
                )
                .await
        {
            return failed("Watch registration not approved");
        }
        match watches.tool(&self.shared.session_id, &input).await {
            Ok(out) => result(id, out),
            Err(e) => failed(&e),
        }
    }

    /// A sandbox chat's call (`executeSandboxTool`): anything but the
    /// container's tools is refused without asking; each call asks first (the
    /// live yolo policy aside), then runs in the chat's container, and the
    /// chat's Stop stops the container.
    async fn sandbox_tool(&self, sandboxes: &Arc<crate::sandbox::Sandboxes>, call: &Value) -> Value {
        let id = str_at(call, "id").unwrap_or_default();
        let name = str_at(call, "name").unwrap_or_default();
        let (reason, severity) = match turn::variants::sandbox_tool_check(name) {
            Ok(r) => r,
            Err(e) => return error(id, e),
        };
        if self.shared.cancel.is_cancelled() {
            return error(id, "Sandbox execution cancelled");
        }
        if !self.turns.request_approval(&self.shared, call, &reason, &json!(severity)).await {
            return error(id, "Sandbox action not approved");
        }
        if self.shared.cancel.is_cancelled() {
            return error(id, "Sandbox execution cancelled");
        }
        let session_id = self.shared.session_id.clone();
        let (store, sid) = (self.store.clone(), session_id.clone());
        // The chat as stored, but for its transcript, which a sandbox tool never reads.
        let stored = tokio::task::spawn_blocking(move || store.meta(&sid))
            .await
            .ok()
            .flatten()
            .map(nekko_store::Meta::into_value);
        let settings = {
            let s = self.shared.stores.settings.store.clone();
            tokio::task::spawn_blocking(move || s.get()).await.unwrap_or(Value::Null)
        };
        let run = sandboxes.run_tool(stored.ok_or_else(|| "Sandbox session required".to_string()), &settings, call);
        tokio::pin!(run);
        tokio::select! {
            out = &mut run => return out,
            _ = self.shared.cancel.cancelled() => {}
        }
        // Stopped: stop the container (`sandbox:abort`), and keep at it until the
        // call has registered its signal and given up, so its runtime is not
        // left marked busy.
        loop {
            sandboxes.abort(&session_id);
            tokio::select! {
                _ = &mut run => return error(id, "Sandbox execution cancelled"),
                _ = tokio::time::sleep(Duration::from_millis(50)) => {}
            }
        }
    }

    /// `fetch_url` (tools.ts): reading a public page is as safe as reading a
    /// file, so only ask mode or the ask-everything sandbox asks; reaching
    /// this computer or the local network asks in every mode but YOLO.
    async fn fetch_url(&self, call: &Value) -> Value {
        let id = str_at(call, "id").unwrap_or_default();
        let input = call.get("input").cloned().unwrap_or(Value::Null);
        let url = match input.get("url") {
            Some(Value::String(u)) if !js::trim(u).is_empty() => u.clone(),
            _ => return error(id, "A URL is required."),
        };
        // A page on this computer or the local network (a dev server, a
        // router, the cloud metadata address) is fetched only with the user's
        // approval, in every mode but YOLO: a page the agent read could have
        // asked for it. That approval also stands for the plain "Fetch" one.
        let mut approved = std::collections::HashSet::new();
        let first_local = nekko_web::fetch::parse_url(&url).ok().and_then(|u| nekko_web::netguard::local_host(&u));
        let asks = self.mode == "ask" || self.sandbox_mode.as_deref() == Some("ask-everything");
        if let Some(host) = first_local {
            if !self.approve_local_fetch(call, &url, &host).await {
                return error(id, LOCAL_FETCH_REFUSED);
            }
            approved.insert(host);
        } else {
            // In a tainted chat, a public address the chat was never shown
            // (a new query string included) can carry data out.
            let unseen = self.gated() && !lock(&self.taint).allows(&url);
            // Outbound DLP (decision 0064): the address itself carries data.
            let carried =
                if self.mode == "yolo" { Vec::new() } else { crate::dlp::in_text(&url, &self.private_terms().await) };
            // While the chat has a web task, a host outside it is asked as a
            // site outside the task is: what the agent read on a signed-in
            // page could leave in the address (spec/agents/web-tasks.md). By the
            // chat's mode, as that stop is: YOLO does not ask.
            let outside_task = nekko_web::fetch::parse_url(&url)
                .ok()
                .and_then(|u| u.host_str().map(str::to_string))
                .filter(|host| self.mode != "yolo" && self.turns.browsers.outside_task(&self.shared.session_id, host));
            let ask = if !carried.is_empty() {
                Some((
                    format!(
                        "Fetch {url}? The address carries {}, which would leave this computer with the request. Approve only if you meant to share it.",
                        crate::dlp::describe(&carried)
                    ),
                    "high",
                ))
            } else if let Some(host) = &outside_task {
                Some((nekko_web::web_task::fetch_outside_reason(&url, host), "high"))
            } else if asks {
                Some((format!("Fetch {url}"), "low"))
            } else if unseen {
                Some((
                    format!(
                        "Fetch {url}? {TAINT_NOTE} This address did not appear in it or in your messages, and a request can carry data out. Approve only if you expected the agent to go there."
                    ),
                    "high",
                ))
            } else {
                None
            };
            if let Some((reason, severity)) = ask
                && !self.turns.request_approval(&self.shared, call, &reason, &json!(severity)).await
            {
                return error(id, "Fetch not approved by user.");
            }
        }
        let cancel = nekko_tools::Cancel::new();
        let c2 = cancel.clone();
        self.shared.cancel.on_cancel(move || c2.cancel());
        let max = input.get("max_chars").and_then(Value::as_f64);
        loop {
            match nekko_web::fetch_url(&url, max, &cancel, &approved).await {
                Ok(page) => return result(id, nekko_web::describe_fetched(&page)),
                // A redirect, or a name that resolved, into the local network.
                Err(nekko_web::FetchError::Local { url: at, host }) => {
                    if approved.contains(&host) || approved.len() >= 4 {
                        return error(id, format!("Could not fetch {url}: too many local redirects."));
                    }
                    if !self.approve_local_fetch(call, &at, &host).await {
                        return error(id, LOCAL_FETCH_REFUSED);
                    }
                    approved.insert(host);
                }
                // Said as a lost connection only when the probes confirm it.
                Err(nekko_web::FetchError::Unreachable(e)) => {
                    if !cancel.is_cancelled() && self.turns.connectivity().confirm_offline().await {
                        return error(id, crate::connectivity::tool_lost(&format!("fetching {url}")));
                    }
                    return error(id, e);
                }
                Err(nekko_web::FetchError::Failed(e)) => return error(id, e),
            }
        }
    }

    /// Ask before `fetch_url` reaches `host` on this computer or the local network.
    async fn approve_local_fetch(&self, call: &Value, url: &str, host: &str) -> bool {
        let reason = format!(
            "Fetch {url}? {host} is on this computer or your local network, not the public internet. Approve only if you expected the agent to read it."
        );
        self.turns.request_approval(&self.shared, call, &reason, &json!("medium")).await
    }

    /// `spawn_agent` (chat.ts `runSubAgent`): ask first when the policy says
    /// so; the host checks the call and makes the child; this daemon drives
    /// the child's turn, resumes it once after a recoverable failure, and
    /// answers with its last written message. Stopping the parent stops it.
    /// `delegation_targets`: the exact chat-model ids on a provider, for an
    /// explicit `spawn_agent` route (`runHostTool`'s branch). Never guesses:
    /// any doubt is a coded failure the model can report.
    async fn delegation_targets(&self, id: &str, input: &Value) -> Value {
        let failure = |code: &str, message: &str| {
            let output = json!({ "ok": false, "code": code, "message": message, "fallbackUsed": false });
            json!({ "toolCallId": id, "output": js::stringify(&output), "isError": true })
        };
        let session = without_messages(&lock(&self.session));
        let spawn_off = session
            .get("disabledTools")
            .and_then(Value::as_array)
            .is_some_and(|d| d.iter().any(|t| t.as_str() == Some("spawn_agent")));
        if js::truthy(session.get("incognito"))
            || crate::connections::offline(&session)
            || !self.allow_spawn
            || spawn_off
        {
            return failure("delegation_unavailable", "Delegation discovery is unavailable in this chat.");
        }
        let Some(input) = input.as_object() else { return failure("invalid_input", "Expected an object.") };
        let provider_id = match input.get("provider_id") {
            None | Some(Value::Null) => self.provider_id.clone(),
            Some(v) => v.clone(),
        };
        let Some(pid) = provider_id.as_str().filter(|p| !js::trim(p).is_empty() && js::trim(p) == *p) else {
            return failure("invalid_provider_id", "Use an exact nonblank provider ID.");
        };
        if self.shared.cancel.is_cancelled() {
            return failure("cancelled", "Discovery cancelled.");
        }
        let Some(d) = self.turns.dispatch_for(&self.shared.session_id) else {
            return failure("delegation_unavailable", "Delegation discovery is unavailable.");
        };
        let request = json!({"sessionId": self.shared.session_id, "sourceId": self.provider_id, "providerId": pid});
        let targets = match d("turn:delegationTargets".into(), vec![request]).await {
            Ok(Value::Array(models)) => models,
            Err(e) => {
                let code = match e.as_str() {
                    crate::spawn::DISCOVERY_PROVIDER_UNAVAILABLE => "provider_unavailable",
                    crate::spawn::DISCOVERY_INVALID_ENDPOINT => "invalid_endpoint",
                    _ => "model_list_unavailable",
                };
                return failure(code, &e);
            }
            _ => return failure("model_list_unavailable", "No verified model list was returned."),
        };
        if self.shared.cancel.is_cancelled() {
            return failure("cancelled", "Discovery cancelled.");
        }
        let message = if targets.is_empty() {
            "No chat models available. Load or install a model on this provider, then refresh."
        } else {
            "Use an exact modelId with spawn_agent."
        };
        let output =
            json!({ "ok": true, "providerId": pid, "models": targets, "message": message, "fallbackUsed": false });
        json!({ "toolCallId": id, "output": js::stringify(&output) })
    }

    async fn spawn_agent(&self, call: &Value) -> Value {
        use turn::delegate::{
            MAX_CHILD_RESUMES, can_resume_child_failure, child_interrupted_message, sub_agent_answer,
        };
        let sub_agent_failure =
            |id: &str, message: &str| turn::delegate::delegation_failure(id, message, self.swarm_lead);
        let id = str_at(call, "id").unwrap_or_default().to_string();
        if call.pointer("/input/capability").is_some() && !self.assignment_offered {
            return sub_agent_failure(&id, "Delegation capability was not offered on this turn.");
        }
        // A sub-agent starts without this chat's history, so this chat's
        // taint does not follow it: in a tainted chat, delegating asks.
        let ask = match turn::host_tool_approval("spawn_agent", Some(&self.mode), self.sandbox_mode.as_deref()) {
            Some(reason) => Some((reason, "medium")),
            None => self.gated().then(|| {
                (
                    format!(
                        "Delegate work to a sub-agent? {TAINT_NOTE} The sub-agent starts without this chat's history, so this chat's checks do not follow it."
                    ),
                    "high",
                )
            }),
        };
        if let Some((reason, severity)) = ask
            && !self.turns.request_approval(&self.shared, call, &reason, &json!(severity)).await
        {
            return error(&id, "Call not approved by user.");
        }
        let mut child: Option<String> = None;
        let mut failure: Option<String> = None;
        let mut reply = None;
        let mut aborted = false;
        let mut interrupted = false;
        let mut lost = false;
        let mut prepare_error = None;
        for attempt in 0..=MAX_CHILD_RESUMES {
            failure = None;
            reply = None;
            lost = false;
            let prepared = match self.turns.dispatch_for(&self.shared.session_id) {
                // Checked, made and admitted here (spawn.rs); the parent's own mode is the child's.
                Some(d) => {
                    // The child takes the parent's settings, never its transcript.
                    let mut parent = without_messages(&lock(&self.session));
                    parent["mode"] = json!(self.mode);
                    let req = json!({
                        "parent": parent, "providerId": self.provider_id, "modelId": self.model_id, "callId": id,
                        "approvedMode": self.mode, "approvedSandboxMode": self.sandbox_mode, "parentEffort": self.parent_effort,
                        "input": call.get("input").cloned().unwrap_or(Value::Null), "attempt": attempt, "childId": child,
                    });
                    d("turn:spawnPrepare".into(), vec![req]).await
                }
                None => Err("the daemon is still starting".into()),
            };
            let prepared = match prepared.and_then(|v| match v.get("error") {
                Some(e) => Err(js::display(e)),
                None => Ok(v),
            }) {
                Ok(v) => v,
                Err(e) => {
                    prepare_error = Some(e);
                    break;
                }
            };
            child = str_at(&prepared, "childId").map(str::to_string).or(child);
            if let Some(f) = prepared.get("failure") {
                failure = Some(js::display(f));
            } else if let Some(spec) = prepared.get("spec").filter(|s| s.is_object()) {
                match self.turns.launch(self.hub.clone(), spec.clone()) {
                    Ok((child_turn, ended)) => {
                        let turns = self.turns.clone();
                        self.shared.cancel.on_cancel(move || {
                            turns.abort(&child_turn);
                        });
                        match ended.await {
                            Ok((summary, last_error, last_reply)) => {
                                aborted = summary.get("aborted") == Some(&Value::Bool(true));
                                interrupted = aborted || str_at(&summary, "stop") == Some("connectivity");
                                failure = last_error;
                                reply = last_reply;
                            }
                            Err(_) => {
                                lost = true;
                                failure = Some("The sub-agent's turn was lost.".into());
                            }
                        }
                    }
                    Err(e) => failure = Some(e),
                }
            }
            if interrupted
                || self.shared.cancel.is_cancelled()
                || !failure.as_deref().is_some_and(can_resume_child_failure)
            {
                break;
            }
        }
        let stopped = self.shared.cancel.is_cancelled();
        if self.assignment_offered
            && let Some(child) = &child
        {
            let outcome = match reply {
                _ if interrupted || (stopped && reply.is_none()) => SpawnOutcome::Interrupted,
                _ if lost => SpawnOutcome::Unknown,
                _ if failure.is_some() || prepare_error.is_some() => SpawnOutcome::Failed,
                Some(ReplyOutcome::Returned) => SpawnOutcome::Returned,
                Some(ReplyOutcome::OutputLimited | ReplyOutcome::ContextLimited | ReplyOutcome::Partial) => {
                    SpawnOutcome::Partial
                }
                _ => SpawnOutcome::Unknown,
            };
            let (store, child, parent, call) =
                (self.store.clone(), child.clone(), self.shared.session_id.clone(), id.clone());
            let saved = tokio::task::spawn_blocking(move || {
                orchestrate_state::record_spawn_outcome(&store, &child, &parent, &call, outcome)
            })
            .await;
            if !matches!(saved, Ok(Ok(()))) {
                crate::logs::note("Could not save the delegated task outcome");
            }
        }
        if stopped || aborted {
            return sub_agent_failure(&id, "Stopped with the chat.");
        }
        if let Some(e) = prepare_error {
            return sub_agent_failure(&id, &e);
        }
        let (messages, untrusted) = match &child {
            Some(c) => {
                let (st, c) = (self.store.clone(), c.clone());
                let dir = self.shared.stores.scope.dir().to_path_buf();
                tokio::task::spawn_blocking(move || {
                    let chat = st.get(&c)?;
                    let untrusted = crate::taint::Taint::of_chat(&chat, None, &dir).tainted();
                    Some((chat.get("messages").and_then(Value::as_array).cloned(), untrusted))
                })
                .await
                .ok()
                .flatten()
                .unwrap_or_default()
            }
            None => (None, false),
        };
        let mut out = match failure {
            Some(f) => sub_agent_failure(
                &id,
                &child_interrupted_message(child.as_deref().unwrap_or_default(), &f, messages.as_deref()),
            ),
            None => {
                let answer = sub_agent_answer(messages.as_deref());
                let output = match reply {
                    Some(ReplyOutcome::OutputLimited) => format!(
                        "Worker outcome: partial (provider output limit). Do not treat this answer as complete or verified.\n\n{answer}"
                    ),
                    Some(ReplyOutcome::ContextLimited) => format!(
                        "Worker outcome: partial (the worker's context window is full). Do not treat this answer as complete or verified.\n\n{answer}"
                    ),
                    Some(ReplyOutcome::Partial) => format!(
                        "Worker outcome: partial (the worker loop stopped early). Do not treat this answer as complete or verified.\n\n{answer}"
                    ),
                    Some(ReplyOutcome::Unknown) => {
                        "Worker outcome: unknown. The worker did not produce a written final answer.".into()
                    }
                    None if self.assignment_offered => format!(
                        "Worker outcome: unknown. The worker's reply outcome was not recorded; do not assume the assignment is complete.\n\n{answer}"
                    ),
                    _ => answer,
                };
                result(&id, output)
            }
        };
        // What the sub-agent read can speak through its answer (decision 0054).
        if untrusted {
            out["untrusted"] = json!(true);
        }
        out
    }

    /// An MCP call in the daemon: ask first when the policy says so, then run it.
    async fn call_mcp(&self, mcp: &Mcp, call: &Value, name: &str) -> Value {
        let id = str_at(call, "id").unwrap_or_default();
        let input = call.get("input").cloned().unwrap_or(Value::Null);
        let disk = self.disk().await;
        let strings = |key: &str| -> Vec<String> {
            disk.as_ref()
                .and_then(|s| s.get(key))
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
                .unwrap_or_default()
        };
        // "Always allow this tool" (decision 0054) and the recipients this
        // chat already wrote to (decision 0063), read from disk so a choice
        // made on the approval bar applies to the next call of the same turn.
        let allowed = strings("allowedMcpTools").iter().any(|t| t == name);
        let known = strings("knownRecipients");
        let tainted = self.gated();
        // The server's read-only claim counts only in a clean chat: in a
        // tainted one, its output may have been written to fool the agent.
        let read_only = !tainted && mcp.read_only(name);
        let fresh = if read_only { Vec::new() } else { crate::outward::unknown(&input, &known) };
        let to = if fresh.is_empty() { String::new() } else { format!(" It writes to {}.", fresh.join(", ")) };
        let ask = match turn::host_tool_approval(name, Some(&self.mode), self.sandbox_mode.as_deref()) {
            Some(reason) => Some((format!("{reason}{to}"), "medium")),
            None if self.mode == "yolo" => None,
            None if tainted && !allowed => {
                Some((format!("Call {name}? {TAINT_NOTE} An MCP tool can send data out of this computer.{to}"), "high"))
            }
            None if !read_only && !allowed => Some((
                format!(
                    "Call {name}? Its server does not mark it read-only, so it may send data out of this computer (a message, a post, a change).{to}"
                ),
                "medium",
            )),
            None if !fresh.is_empty() => Some((
                format!(
                    "{name} writes to someone this chat has not written to before: {}. Approve only if you expected it.",
                    fresh.join(", ")
                ),
                "high",
            )),
            None => None,
        };
        // Outbound DLP (decision 0064): a key, a card or a private term in the
        // arguments of any MCP call, read-only ones too (a search query reaches
        // the search engine), asks, or is named in the approval already asked.
        let carried =
            if self.mode == "yolo" { Vec::new() } else { crate::dlp::in_input(&input, &self.private_terms().await) };
        let ask = match ask {
            Some((reason, _)) if !carried.is_empty() => {
                Some((format!("{reason} It carries {}.", crate::dlp::describe(&carried)), "high"))
            }
            None if !carried.is_empty() => Some((
                format!(
                    "{name} would send {} out of this computer in its arguments. Approve only if you meant to share it.",
                    crate::dlp::describe(&carried)
                ),
                "high",
            )),
            other => other,
        };
        if let Some((reason, severity)) = ask {
            if !self.turns.request_approval(&self.shared, call, &reason, &json!(severity)).await {
                return error(id, "Call not approved by user.");
            }
            // The approval showed these recipients: they are known in this chat now.
            // The list is read again, not taken from before the wait: the user may
            // have taken a recipient back while this call waited, and must not see
            // it come back.
            if !fresh.is_empty() {
                let now = self.disk().await;
                let mut all: Vec<String> = now
                    .as_ref()
                    .and_then(|s| s.get("knownRecipients"))
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
                    .unwrap_or_default();
                for f in fresh {
                    if !all.contains(&f) {
                        all.push(f);
                    }
                }
                let (st, sid) = (self.store.clone(), self.shared.session_id.clone());
                let _ =
                    tokio::task::spawn_blocking(move || st.set_options(&sid, &json!({ "knownRecipients": all }))).await;
            }
        }
        mcp.call(call).await
    }

    /// The user's private terms (`settings.privacyTerms`), which the outbound
    /// DLP looks for as the Privacy Shield does.
    async fn private_terms(&self) -> Vec<String> {
        let settings = self.shared.stores.settings.store.clone();
        tokio::task::spawn_blocking(move || settings.get())
            .await
            .ok()
            .and_then(|s| s.get("privacyTerms").and_then(Value::as_array).cloned())
            .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
            .unwrap_or_default()
    }

    async fn disk(&self) -> Option<Value> {
        let (st, id) = (self.store.clone(), self.shared.session_id.clone());
        tokio::task::spawn_blocking(move || st.get(&id)).await.ok().flatten()
    }

    fn meta(&self) {
        self.shared.emit(json!({ "type": "session_meta", "sessionId": self.shared.session_id }));
    }

    async fn set_title(&self, id: &str, input: &Value) -> Value {
        if self.disk().await.is_some_and(|d| d.get("titleAuto") == Some(&Value::Bool(false))) {
            return result(id, "The chat already has a chosen title; it was not changed.");
        }
        let title = match input.get("title") {
            Some(Value::String(t)) => js::slice16(&js::fold_space(js::trim(t)), 64).to_string(),
            _ => String::new(),
        };
        if title.is_empty() {
            return error(id, "A nonblank title is required.");
        }
        if let Some(obj) = lock(&self.session).as_object_mut() {
            obj.insert("title".into(), json!(title));
            obj.insert("titleAuto".into(), json!(false));
        }
        persist(&self.store, &self.session, self.incognito).await;
        self.meta();
        result(id, "Chat title updated.")
    }

    /// `remember`: a global memory note. The chat's memory card reads the
    /// call's title and body and this result's first word after "Memory".
    async fn remember(&self, call: &Value, id: &str, input: &Value) -> Value {
        let dir = self.shared.stores.scope.dir().to_path_buf();
        let text = |k: &str| input.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
        let (title, body) = (text("title"), text("body"));
        let always = input.get("always").and_then(Value::as_bool);
        // A note applies to every later chat: in a tainted chat, it could be
        // an attacker's instruction that outlives it.
        if self.gated() {
            let reason = format!(
                "Save to memory: \"{}\"? {TAINT_NOTE} A memory note applies to every later chat; approve only if you asked for it.",
                js::slice16(&title, 80)
            );
            if !self.turns.request_approval(&self.shared, call, &reason, &json!("high")).await {
                return error(id, "Memory was not saved: not approved by user.");
            }
        }
        let saved = tokio::task::spawn_blocking(move || nekko_workspace::memory::remember(&dir, &title, &body, always))
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
        match saved {
            Ok((note, updated)) => {
                let action = if updated { "updated" } else { "added" };
                result(id, format!("Memory {action}: {}", js::display(&note["title"])))
            }
            Err(e) => error(id, format!("Memory was not saved: {e}")),
        }
    }

    /// `validate_plugin` (#4342): the plugin check `nekko-agent plugin validate`
    /// runs, on a folder or file this chat may read. Nothing is installed.
    async fn validate_plugin(&self, id: &str, input: &Value) -> Value {
        let Some(ctx) = &self.native else {
            return error(id, "validate_plugin is not available in this chat.");
        };
        let path = match nekko_tools::resolve_path(input.get("path"), ctx) {
            Ok(p) => p,
            Err(e) => return error(id, e),
        };
        match nekko_tools::assert_readable(&path, ctx) {
            Ok(()) => {}
            Err(nekko_tools::Blocked::Message(m)) => return error(id, m),
            Err(_) => return error(id, format!("{path} is outside this chat's folders.")),
        }
        let arg = json!({ "path": path });
        let report = tokio::task::spawn_blocking(move || crate::plugins::validate(Some(&arg))).await;
        match report {
            Ok(Ok(r)) => {
                let m = r.manifest.as_ref();
                let out = json!({
                    "ok": r.ok,
                    "errors": r.errors,
                    "warnings": r.warnings,
                    "id": m.map(|m| m.id.clone()),
                    "version": m.map(|m| m.version.clone()),
                    "level": m.map(|m| m.level.as_str()),
                    "levelReasons": r.level_reasons.iter().map(|x| format!("{}: {}", x.level.as_str(), x.because)).collect::<Vec<_>>(),
                    "files": r.files,
                });
                result(id, js::stringify(&out))
            }
            Ok(Err(e)) => error(id, e),
            Err(e) => error(id, e.to_string()),
        }
    }

    /// `recall_memory`: the chat's notes that best match the model's own
    /// words. The notes it returns count as shown, so a later message does
    /// not recall them again.
    async fn recall_memory(&self, id: &str, input: &Value) -> Value {
        let query = input.get("query").and_then(Value::as_str).unwrap_or_default().trim().to_string();
        if query.is_empty() {
            return error(id, "recall_memory needs a query: a few keywords to search the memory notes for.");
        }
        let session = lock(&self.session).clone();
        let scope = nekko_context::MemoryScope::of_session(&session);
        if !scope.project() {
            return error(id, "This chat does not read memory.");
        }
        let dir = self.shared.stores.scope.dir().to_path_buf();
        let found = tokio::task::spawn_blocking(move || {
            let (notes, index) = chat_memory(&session, scope, &dir);
            let allowed: HashSet<String> =
                notes.iter().filter_map(|m| m.get("id").and_then(Value::as_str)).map(str::to_string).collect();
            let excluded: HashSet<String> = session
                .pointer("/contextPrefs/excluded")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
                .unwrap_or_default();
            index.lookup(&query, &allowed, &excluded)
        })
        .await
        .unwrap_or_default();
        if found.is_empty() {
            // A keyword search: a note in other words or another language is missed, so this
            // must not tell the model the note does not exist (#4094).
            return result(
                id,
                "No memory note uses these words. Notes may say it with other words or in another language: try other keywords before telling the user there is no note.",
            );
        }
        if let Some(frame) = lock(&self.session).get_mut("memoryFrame").filter(|f| f.is_object()) {
            nekko_context::mark_shown(frame, &found);
        }
        let text = found
            .iter()
            .map(|n| format!("# Memory: {}\n{}", js::display(&n["title"]), js::display(&n["body"])))
            .collect::<Vec<_>>()
            .join("\n\n---\n\n");
        result(id, text)
    }

    /// `search_chats`: the person's other chats that best match the model's
    /// keywords. Checked again here, since the chat may have turned the
    /// setting (or incognito) on since the turn's tools were picked.
    async fn search_chats(&self, id: &str, input: &Value) -> Value {
        let query = input.get("query").and_then(Value::as_str).unwrap_or_default().trim().to_string();
        if query.is_empty() {
            return error(id, "search_chats needs a query: a few keywords to search the other chats for.");
        }
        let session = lock(&self.session).clone();
        if !turn::plan::reads_other_chats(&session) {
            return error(id, "This chat does not read other chats.");
        }
        let own = self.shared.session_id.clone();
        let store = self.shared.stores.sessions.clone();
        let dir = self.shared.stores.scope.dir().to_path_buf();
        let (hits, untrusted) = tokio::task::spawn_blocking(move || {
            let chats: Vec<(Value, std::sync::Arc<Value>)> = store
                .summaries()
                .into_iter()
                .filter(|s| crate::chat_reading::readable(s, &own))
                .filter_map(|s| {
                    let view = store.finder_text(s.get("id")?.as_str()?)?;
                    Some((s, view))
                })
                .collect();
            let hits = crate::chat_reading::search(chats.iter().map(|(s, v)| (s, v.as_ref())), &query);
            let untrusted = hits
                .iter()
                .filter_map(|h| store.get(&h.id))
                .any(|c| crate::taint::Taint::of_chat(&c, None, &dir).tainted());
            (hits, untrusted)
        })
        .await
        .unwrap_or_default();
        let mut out = result(id, crate::chat_reading::search_output(&hits));
        // A chat that read outside text may repeat it (decision 0054).
        if untrusted {
            out["untrusted"] = json!(true);
        }
        out
    }

    /// `read_chat`: one of the person's other chats as text, a part at a time.
    async fn read_chat(&self, id: &str, input: &Value) -> Value {
        let target = input.get("id").and_then(Value::as_str).unwrap_or_default().trim().to_string();
        if target.is_empty() {
            return error(id, "read_chat needs the id of a chat, from search_chats.");
        }
        let from = input.get("from").and_then(Value::as_u64).unwrap_or(0) as usize;
        let session = lock(&self.session).clone();
        if !turn::plan::reads_other_chats(&session) {
            return error(id, "This chat does not read other chats.");
        }
        let own = self.shared.session_id.clone();
        let store = self.shared.stores.sessions.clone();
        let dir = self.shared.stores.scope.dir().to_path_buf();
        let read = tokio::task::spawn_blocking(move || {
            let summary = store.summary(&target).filter(|s| crate::chat_reading::readable(s, &own))?;
            let view = store.finder_text(&target)?;
            let untrusted = store.get(&target).is_some_and(|c| crate::taint::Taint::of_chat(&c, None, &dir).tainted());
            Some((crate::chat_reading::transcript(&summary, &view, from), untrusted))
        })
        .await
        .ok()
        .flatten();
        match read {
            Some((text, true)) => json!({ "toolCallId": id, "output": text, "untrusted": true }),
            Some((text, false)) => result(id, text),
            None => error(id, "No other chat with that id can be read. Use an id search_chats gave."),
        }
    }

    async fn archive(&self, id: &str, input: &Value) -> Value {
        if input.as_object().is_some_and(|o| !o.is_empty()) {
            return error(id, "complete_session takes no arguments and only archives the current chat.");
        }
        let Some(disk) = self.disk().await else {
            return error(id, "Session not found; the archive was not saved.");
        };
        // Not while one of its sub-agents is still working: archiving would stop it.
        let mut busy: std::collections::HashSet<String> = self.turns.running_sessions().into_iter().collect();
        busy.extend(self.turns.pending.snapshot().as_object().into_iter().flat_map(|m| m.keys().cloned()));
        let (st, sid) = (self.store.clone(), self.shared.session_id.clone());
        let kids = tokio::task::spawn_blocking(move || crate::routes::working_subagents(&sid, &st.summaries(), &busy))
            .await
            .unwrap_or_default();
        if !kids.is_empty() {
            return error(id, crate::routes::subagents_working_message(&kids));
        }
        let at = disk.get("archivedAt").filter(|v| !v.is_null()).cloned().unwrap_or(json!(nekko_js::now_ms()));
        let (st, sid) = (self.store.clone(), self.shared.session_id.clone());
        let saved = tokio::task::spawn_blocking(move || st.set_options(&sid, &json!({ "archivedAt": at }))).await.ok();
        let Some(Ok(Some(saved))) = saved else {
            return error(id, "Session not found; the archive was not saved.");
        };
        if let Some(obj) = lock(&self.session).as_object_mut() {
            for field in ["archivedAt", "archiveChangedAt"] {
                obj.insert(field.into(), saved.get(field).cloned().unwrap_or(Value::Null));
            }
        }
        self.meta();
        result(
            id,
            "This chat is archived. It is kept until the user deletes it, and they can restore it from Archived chats.",
        )
    }

    async fn update_plan(&self, id: &str, input: &Value) -> Value {
        let current = lock(&self.session).get("agentPlan").cloned();
        let output = match turn::apply_plan_update(current.as_ref(), input, nekko_js::now_ms()) {
            turn::PlanOutcome::Applied { plan, .. } => {
                let echo = turn::plan_echo(&plan);
                let stable = |mut step: Value| {
                    if let Some(obj) = step.as_object_mut() {
                        obj.remove("updatedAt");
                    }
                    step
                };
                if current
                    .as_ref()
                    .and_then(Value::as_array)
                    .is_some_and(|old| old.iter().cloned().map(stable).eq(plan.iter().cloned().map(stable)))
                {
                    return result(
                        id,
                        "Plan already saved. Do not publish it again; perform the next unfinished action.".to_string(),
                    );
                }
                if let Some(obj) = lock(&self.session).as_object_mut() {
                    obj.insert("agentPlan".into(), Value::Array(plan));
                    obj.insert("updatedAt".into(), json!(nekko_js::now_ms()));
                }
                echo
            }
            turn::PlanOutcome::Refused(e) => e,
            turn::PlanOutcome::Threw(m) => return error(id, format!("Failed to update the plan: {m}")),
        };
        persist(&self.store, &self.session, self.incognito).await;
        self.meta();
        result(id, output)
    }

    /// `askUser`: park the turn on a question until it is answered, the turn
    /// stops, or (with an unattended limit set) nobody answers in time.
    /// A paid clip on the user's OpenRouter provider (`generate_video` naming a
    /// cloud model; decided 2026-11-19): the user picks length, audio and
    /// resolution on a question card with each answer's price, then confirms
    /// the total, in every mode, YOLO included. The clip is made in the
    /// background and wakes the chat through a `clip` watch. It cannot be
    /// stopped once started, so a Stop only ends the waiting: the clip is still
    /// kept when it arrives, and its cost recorded.
    async fn cloud_clip(&self, id: &str, call: &Value, input: &Value, ctx: &ToolContext) -> Value {
        let session = lock(&self.session).clone();
        if crate::connections::offline(&session) || str_at(&session, "models") == Some("local") || self.incognito {
            return error(id, "Paid cloud clips are not available in an offline, Local only or incognito chat.");
        }
        let Some(d) = self.turns.dispatch_for(&self.shared.session_id) else {
            return error(id, "Cloud clips are not available here.");
        };
        let asked = input.get("model").and_then(Value::as_str).unwrap_or_default();
        let models =
            match d("media:cloudVideoModels".into(), vec![json!({ "sessionId": self.shared.session_id })]).await {
                Ok(Value::Array(list)) => list,
                _ => Vec::new(),
            };
        let Some(model) = models.into_iter().find(|m| m["id"] == asked) else {
            return error(id, format!("{asked} is not a priced video model on the user's OpenRouter provider."));
        };
        let prompt = input.get("prompt").and_then(Value::as_str).map(str::trim).unwrap_or_default().to_string();
        if prompt.is_empty() {
            return error(id, "Describe the clip first (prompt).");
        }
        let tc = ToolCall { id: id.to_string(), name: crate::media_tools::VIDEO_TOOL.into(), input: input.clone() };
        let frame = match crate::media_tools::native_frame(&tc, input, &session, self.shared.turn_photo.as_deref(), ctx)
            .await
        {
            Ok(f) => f,
            Err(e) => return error(id, e),
        };
        if frame.is_some() && model["firstFrame"] != true {
            return error(id, "This video model cannot start from a picture.");
        }
        // The choice, priced answer by answer, on the chat's own question card.
        let suggested = crate::media_tools::ClipChoice::suggested(&model, input);
        let card = crate::media_tools::clip_questions(&model, &suggested);
        // The card also carries every combination's price, so a client that
        // knows it (the desktop's clip picker) shows a live total and confirms
        // it with the answers; one that does not shows the plain questions.
        let (choice, answers) = if card["questions"].as_array().is_some_and(|q| !q.is_empty()) {
            let ask = json!({ "id": format!("{id}-clip"), "name": "ask_user", "input": card });
            let clip = json!({
                "model": model["name"], "via": "OpenRouter", "sendsPicture": frame.is_some(),
                "prices": crate::media_tools::clip_prices(&model, &card, &suggested),
            });
            match self.ask_answers(&ask, Some(clip)).await {
                Some(answers) => (crate::media_tools::clip_answer(&card, &answers, &suggested), answers),
                None => return error(id, "No clip was chosen, so nothing was started or charged."),
            }
        } else {
            (suggested, json!([]))
        };
        let Some(price) = choice.price(&model) else {
            return error(id, "That clip has no published price, so it was not started.");
        };
        let name = model["name"].as_str().unwrap_or_default().to_string();
        let frame_note = if frame.is_some() { " The prompt and the first picture" } else { " The prompt" };
        let reason = format!(
            "Make a {} clip with {name} through OpenRouter for ${price:.2}, on your OpenRouter account. Once started it cannot be stopped and is charged even if you stop the chat; the clip is still kept.{frame_note} leave this computer for OpenRouter and the model's provider.",
            choice.describe()
        );
        // The picker's "Make clip · $2.40" is the confirmation when its total is
        // exactly this price; otherwise the total is confirmed on its own.
        if !crate::media_tools::confirmed_total(&answers, price)
            && !self.turns.request_spend_approval(&self.shared, call, &reason).await
        {
            return error(id, "The paid clip was not approved, so nothing was started or charged.");
        }
        // A project copy is approved now, while this turn can still ask.
        let project = match input.get("path").and_then(Value::as_str).filter(|p| !p.trim().is_empty()) {
            Some(p) if !p.to_lowercase().ends_with(".mp4") => {
                return error(id, "The path must end in .mp4 (a cloud clip is an MP4).");
            }
            Some(p) => {
                let tc = ToolCall { id: id.to_string(), name: "generate_video".into(), input: input.clone() };
                match nekko_tools::approve_new_file(&tc, ctx, Some(&json!(p))).await {
                    Ok(p) => Some(p),
                    Err(e) => return error(id, e),
                }
            }
            None => None,
        };
        let mut start = json!({
            "id": asked, "prompt": prompt, "duration": choice.duration, "audio": choice.audio,
            "sessionId": self.shared.session_id,
        });
        if let Some(r) = &choice.resolution {
            start["resolution"] = json!(r);
        }
        if let Some(f) = &frame {
            start["firstFrame"] = json!(f);
        }
        let job = match d("media:cloudVideoStart".into(), vec![start]).await {
            Ok(v) => v["jobId"].as_str().unwrap_or_default().to_string(),
            Err(e) => return error(id, format!("The clip could not be started: {e}")),
        };
        let then = input.get("then").and_then(Value::as_str).map(str::trim).filter(|t| !t.is_empty());
        let then = then.unwrap_or("Show the user the clip and continue the task.");
        let watch = match self
            .shared
            .stores
            .watches
            .arm_clip(&self.shared.session_id, then, nekko_loop::Cancel::default())
            .await
        {
            Ok(w) => w,
            Err(e) => {
                return error(
                    id,
                    format!("The clip was started on OpenRouter but its wake-up could not be armed: {e}"),
                );
            }
        };
        let job_task = CloudClipJob {
            dispatch: d,
            watches: self.shared.stores.watches.clone(),
            accounts: self.shared.stores.accounts.clone(),
            connectivity: self.turns.connectivity().clone(),
            session_id: self.shared.session_id.clone(),
            watch: watch.clone(),
            job,
            model: asked.to_string(),
            label: format!("{name}, {}", choice.describe()),
            price,
            kept: self.shared.stores.scope.join("agent-pictures").join(&self.shared.session_id),
            project,
        };
        tokio::spawn(job_task.run());
        result(
            id,
            format!(
                "Started a {} clip with {name} through OpenRouter (${price:.2}). It takes minutes; watch {watch} wakes this chat with the clip when it is ready. It cannot be stopped. Tell the user and end your turn now.",
                choice.describe()
            ),
        )
    }

    /// The chat's Fusion strategy when the chat is in Fusion ([`fusion_strategy_of`]).
    fn fusion_strategy(&self) -> Option<String> {
        let s = lock(&self.session).clone();
        fusion_strategy_of(&s, &self.shared.stores.settings.store.get())
    }

    /// An offline or Local only chat: no cloud media.
    fn local_only(&self) -> bool {
        let s = lock(&self.session);
        crate::connections::offline(&s) || str_at(&s, "models") == Some("local")
    }

    /// Ask the chat's question card and wait for the answers; `None` when it
    /// was cancelled or nobody answered (an unattended run).
    async fn ask_answers(&self, call: &Value, clip: Option<Value>) -> Option<Value> {
        if self.shared.unattended.is_on() {
            return None;
        }
        let call_id = str_at(call, "id").unwrap_or_default().to_string();
        let mut request =
            turn::parse_ask_request(&call_id, call.get("input").unwrap_or(&Value::Null), nekko_js::now_ms()).ok()?;
        if let Some(c) = clip {
            request["clip"] = c;
        }
        let session_id = self.shared.session_id.clone();
        let rx = self.turns.pending.park_question(&session_id, &request);
        self.shared.emit(json!({ "type": "question", "sessionId": session_id, "request": request }));
        let answers = rx.await.unwrap_or(json!([]));
        self.shared.emit(json!({ "type": "question_resolved", "sessionId": session_id, "callId": call_id }));
        answers.as_array().is_some_and(|a| !a.is_empty()).then_some(answers)
    }

    async fn ask(&self, call: &Value) -> Value {
        let c = turn::catalog::catalog();
        let call_id = str_at(call, "id").unwrap_or_default().to_string();
        let request =
            match turn::parse_ask_request(&call_id, call.get("input").unwrap_or(&Value::Null), nekko_js::now_ms()) {
                Ok(r) => r,
                Err(e) => return result(&call_id, e),
            };
        let session_id = self.shared.session_id.clone();
        let rx = self.turns.pending.park_question(&session_id, &request);
        self.shared.emit(json!({ "type": "question", "sessionId": session_id, "request": request }));
        let mut unattended = false;
        let answers = if self.unattended_ms > 0 {
            match tokio::time::timeout(Duration::from_millis(self.unattended_ms), rx).await {
                Ok(a) => a.unwrap_or(json!([])),
                Err(_) => {
                    unattended = true;
                    self.turns.pending.answer(&session_id, &call_id, json!([]));
                    json!([])
                }
            }
        } else {
            rx.await.unwrap_or(json!([]))
        };
        self.shared.emit(json!({ "type": "question_resolved", "sessionId": session_id, "callId": call_id }));
        if answers.as_array().is_none_or(Vec::is_empty) {
            return result(&call_id, if unattended { c.ask_unattended.as_str() } else { c.ask_cancelled.as_str() });
        }
        question_answer_result(&call_id, &request, &answers)
    }

    /// `request_secret` (#2594): park the turn on the chat's secret box. The
    /// value never passes through here: `chat:provideSecret` puts it in the
    /// chat's secrets and only then releases this call, which hears yes or no.
    async fn request_secret(&self, call: &Value) -> Value {
        let call_id = str_at(call, "id").unwrap_or_default().to_string();
        let input = call.get("input").unwrap_or(&Value::Null);
        let request = match turn::secret::parse_secret_request(&call_id, input, nekko_js::now_ms()) {
            Ok(r) => r,
            Err(e) => return error(&call_id, e),
        };
        let name = str_at(&request, "name").unwrap_or_default().to_string();
        let session_id = self.shared.session_id.clone();
        let rx = self.turns.pending.park_secret(&session_id, &request);
        self.shared.emit(json!({ "type": "secret_request", "sessionId": session_id, "request": request }));
        let mut unattended = false;
        let provided = if self.unattended_ms > 0 {
            match tokio::time::timeout(Duration::from_millis(self.unattended_ms), rx).await {
                Ok(a) => a.unwrap_or(false),
                Err(_) => {
                    unattended = true;
                    self.turns.pending.resolve_secret(&session_id, &call_id, false);
                    false
                }
            }
        } else {
            rx.await.unwrap_or(false)
        };
        self.shared.emit(json!({
            "type": "secret_resolved", "sessionId": session_id, "callId": call_id, "provided": provided,
        }));
        if provided {
            result(&call_id, turn::secret::provided(&name))
        } else {
            result(&call_id, turn::secret::skipped(&name, unattended))
        }
    }
}

fn needs_spend_check(policy: &Value, billing: &Value, attribution: &Value) -> bool {
    let kind = billing["kind"].as_str().unwrap_or_default();
    let action = policy["budgetAction"].as_str().unwrap_or("pauseBackground");
    let should_pause = action == "stopPaid" || (action == "pauseBackground" && attribution["origin"] == "background");
    should_pause
        && billing["auth"] != "subscription"
        && !nekko_usage::summary::LOCAL_PROVIDER_KINDS.contains(&kind)
        && (policy["monthlyBudgetUsd"].is_number() || policy["providerBudgetsUsd"][kind].is_number())
}

fn spend_blocked(month: &Value, kind: &str) -> bool {
    month["alertPercent"] == 100
        || month["providers"]
            .as_array()
            .is_some_and(|rows| rows.iter().any(|p| p["provider"] == kind && p["alertPercent"] == 100))
}

#[test]
fn shared_caps_preserve_local_subscription_and_uncapped_routes() {
    let policy = json!({"budgetAction":"stopPaid","monthlyBudgetUsd":13});
    let check = |kind: &str, auth: &str| {
        needs_spend_check(&policy, &json!({"kind":kind,"auth":auth}), &json!({"origin":"user"}))
    };
    assert!(check("openai", "apikey"));
    assert!(!check("openai", "subscription"));
    assert!(!check("ollama", "apikey"));
    let mut month = json!({"alertPercent":80,"providers":[{"provider":"openai","alertPercent":100}]});
    assert!(spend_blocked(&month, "openai"));
    assert!(!spend_blocked(&month, "anthropic"));
    month["alertPercent"] = json!(100);
    assert!(spend_blocked(&month, "anthropic"));
}

#[test]
fn spend_limit_blocks_at_100_percent_only_and_only_where_the_action_says() {
    let paid = json!({"kind":"openai","auth":"apikey"});
    let user = json!({"origin":"user"});
    let bg = json!({"origin":"background"});
    let cap = |action: &str| json!({"budgetAction":action,"monthlyBudgetUsd":10});
    // 80% warns but never stops a reply; 100% stops it; nothing reported means nothing to stop.
    assert!(!spend_blocked(&json!({"alertPercent":80,"providers":[]}), "openai"));
    assert!(!spend_blocked(&json!({"alertPercent":null,"providers":[]}), "openai"));
    assert!(!spend_blocked(
        &json!({"alertPercent":80,"providers":[{"provider":"openai","alertPercent":80}]}),
        "openai"
    ));
    assert!(spend_blocked(&json!({"alertPercent":100,"providers":[]}), "openai"));
    // Which turns are checked: notify never; pauseBackground only turns nobody sent; stopPaid every paid turn.
    assert!(!needs_spend_check(&cap("notify"), &paid, &bg));
    assert!(!needs_spend_check(&cap("pauseBackground"), &paid, &user));
    assert!(needs_spend_check(&cap("pauseBackground"), &paid, &bg));
    assert!(needs_spend_check(&cap("stopPaid"), &paid, &user));
    // The default action pauses background turns only. No cap anywhere: no check, so no extra lookup.
    assert!(needs_spend_check(&json!({"monthlyBudgetUsd":10}), &paid, &bg));
    assert!(!needs_spend_check(&json!({"budgetAction":"stopPaid"}), &paid, &user));
    // A per-provider cap alone checks that provider and not another.
    let one = json!({"budgetAction":"stopPaid","providerBudgetsUsd":{"openai":5}});
    assert!(needs_spend_check(&one, &paid, &user));
    assert!(!needs_spend_check(&one, &json!({"kind":"anthropic","auth":"apikey"}), &user));
}

/// The turn's options as its usage lines record them (#2494): plus `origin`
/// (`background` for a turn nobody sent: a watch's wake-up, an automation,
/// an automatic continue after compaction; else `user`) and, for a
/// sub-agent's turn, its `parentSessionId`.
fn usage_attribution(opts: &Value, session: &Value) -> Value {
    let mut out = opts.clone();
    if let Some(o) = out.as_object_mut() {
        let background = js::truthy(opts.get("unattended"))
            || js::truthy(session.get("unattended"))
            || js::truthy(opts.get("autoContinue"));
        o.insert("origin".into(), json!(if background { "background" } else { "user" }));
        if let Some(p) = session.get("parentSessionId").filter(|p| js::truthy(Some(p))) {
            o.insert("parentSessionId".into(), p.clone());
        }
    }
    out
}

#[cfg(test)]
mod usage_attribution_tests {
    use super::*;

    #[test]
    fn tags_who_started_the_turn_and_its_parent() {
        let user = usage_attribution(&json!({ "sessionId": "s" }), &json!({}));
        assert_eq!((user["origin"].clone(), user.get("parentSessionId")), (json!("user"), None));
        for (opts, session) in [
            (json!({ "unattended": true }), json!({})),
            (json!({ "autoContinue": true }), json!({})),
            (json!({}), json!({ "unattended": true })),
        ] {
            assert_eq!(usage_attribution(&opts, &session)["origin"], "background");
        }
        let child = usage_attribution(&json!({}), &json!({ "parentSessionId": "p" }));
        assert_eq!((child["origin"].clone(), child["parentSessionId"].clone()), (json!("user"), json!("p")));
    }
}

#[cfg(test)]
mod strategy_metrics_tests {
    use super::*;

    #[test]
    fn records_tools_execution_and_a_sanitized_route() {
        let mut strategy = json!({ "tools": "code", "orchestration": "direct" });
        let opts = json!({ "providerId": "p1", "route": {
            "quality": "normal", "fusion": "local-first", "complex": true, "switched": true,
            "reason": " Complex work, so the strongest model. ", "extra": "dropped",
        } });
        strategy_metrics(
            &mut strategy,
            &opts,
            &json!({ "effort": "high" }),
            &json!({ "executionMode": "sandbox" }),
            Some((3, 40)),
        );
        assert_eq!(
            strategy,
            json!({
                "tools": "code", "orchestration": "direct", "providerId": "p1", "effort": "high",
                "toolCount": 3, "codeTools": 40, "execution": "sandbox",
                "route": { "quality": "normal", "fusion": "local-first", "complex": true, "switched": true,
                    "reason": "Complex work, so the strongest model." },
            })
        );
    }

    #[test]
    fn lightweight_recovery_requires_exact_opt_in_and_a_native_resume() {
        let resume = json!({"resume": true, "lightweightRecovery": true});
        assert!(lightweight_recovery_requested(&resume));
        assert_eq!(validate_recovery_mode(&resume, "anthropic"), Ok(()));
        for kind in ["claude-code", "acp-agent"] {
            assert!(validate_recovery_mode(&resume, kind).is_err());
            assert_eq!(validate_recovery_mode(&json!({"resume": true}), kind), Ok(()));
        }
        assert!(validate_recovery_mode(&json!({"resume": "true", "lightweightRecovery": true}), "anthropic").is_err());
        assert!(!lightweight_recovery_requested(&json!({"resume": true, "lightweightRecovery": "true"})));
    }

    #[test]
    fn an_external_harness_and_an_unknown_route_add_no_tool_metrics() {
        let mut strategy = json!({ "tools": "claude-code", "orchestration": "external" });
        let opts = json!({ "route": { "quality": "turbo", "complex": true } });
        strategy_metrics(&mut strategy, &opts, &json!({}), &json!({ "gitIsolation": false }), None);
        assert_eq!(strategy, json!({ "tools": "claude-code", "orchestration": "external" }));
        assert_eq!(
            turn_route(Some(&json!({ "quality": "cheap", "fusion": "nope" }))),
            Some(json!({ "quality": "cheap", "complex": false }))
        );
    }
}

/// A chat's Fusion strategy when the chat is in Fusion (`fusionEnabled` in
/// shared/fusion.ts: Auto with provider switching, not offline or incognito),
/// from `settings.fusion.strategy`, Balanced by default. `None` outside Fusion.
pub(crate) fn fusion_strategy_of(session: &Value, settings: &Value) -> Option<String> {
    let on = session.get("autoModel") == Some(&Value::Bool(true))
        && session.get("autoProviderSwitch") == Some(&Value::Bool(true))
        && !js::truthy(session.get("offline"))
        && !js::truthy(session.get("incognito"));
    on.then(|| {
        let strategy = settings.pointer("/fusion/strategy").and_then(Value::as_str).unwrap_or("balanced");
        let known = ["balanced", "economical", "quality", "local-first", "capacity"];
        (if known.contains(&strategy) { strategy } else { "balanced" }).to_string()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn small_model_default_uses_known_sizes_not_a_family_name() {
        let local = json!({"kind": "ollama"});
        for (id, small) in [
            ("qwen3-8b", true),
            ("llama-2-13b", true),
            ("qwen3-14b", false),
            ("Gemma-4-E4B-it-Q4_K_M.gguf", true),
            ("gemma4:e2b", true),
            ("gemma-4", false),
            ("gemma-4-26b-a4b", false),
            ("qwen3.6-35b-a3b", false),
            ("unknown", false),
        ] {
            assert_eq!(small_local_model(&local, id), small, "{id}");
        }
    }

    #[test]
    fn the_open_plan_step_is_the_active_one_else_the_first_pending() {
        let step = |status: &str, title: &str| json!({ "id": title, "status": status, "title": title });
        let plan = [step("done", "a"), step("pending", "b"), step("active", "c"), step("pending", "d")];
        assert_eq!(open_plan_step(&plan).as_deref(), Some("c"));
        assert_eq!(open_plan_step(&plan[..2]).as_deref(), Some("b"));
        assert_eq!(open_plan_step(&[step("done", "a"), step("skipped", "b")]), None);
        assert_eq!(open_plan_step(&[]), None);
    }

    #[tokio::test]
    async fn a_tool_results_pictures_leave_the_event_as_blob_references() {
        use base64::Engine;
        let dir = std::env::temp_dir().join(format!("nekkod-shed-images-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let store = Arc::new(SessionStore::new(&dir));
        let png =
            format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(vec![3u8; 20_000]));
        let mut event = json!({ "type": "tool_result", "sessionId": "s", "result": { "toolCallId": "c", "output": "ok", "images": [png, "data:image/png;base64,AAAA"] } });
        shed_images(&store, &mut event).await;
        let images = event["result"]["images"].as_array().unwrap();
        assert!(images[0].as_str().unwrap().starts_with("nekko-blob:"), "{images:?}");
        assert_eq!(images[1], "data:image/png;base64,AAAA", "a small picture stays");
        assert!(event.to_string().len() < 300, "{event}");
        assert_eq!(event["result"]["output"], "ok");
        // Other events, and results without pictures, pass untouched.
        let mut other = json!({ "type": "text", "sessionId": "s", "result": { "images": [png] } });
        let before = other.clone();
        shed_images(&store, &mut other).await;
        assert_eq!(other, before);
        let mut plain = json!({ "type": "tool_result", "result": { "output": "x" } });
        shed_images(&store, &mut plain).await;
        assert_eq!(plain, json!({ "type": "tool_result", "result": { "output": "x" } }));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn claude_naming_eligibility_preserves_manual_titles_and_private_chats() {
        assert!(claude_title_eligible(&json!({ "titleAuto": true })));
        for title in [Value::Null, json!(false), json!("true")] {
            assert!(!claude_title_eligible(&json!({ "titleAuto": title })));
        }
        for field in ["incognito", "offline", "parentSessionId", "trainingRunId"] {
            let mut session = json!({ "titleAuto": true });
            session[field] = json!(true);
            assert!(!claude_title_eligible(&session), "{field}");
        }
        assert!(!sideband_title_supported(&json!({ "kind": "claude-code" })));
        assert!(!sideband_title_supported(&json!({ "kind": "acp-agent" })));
        assert!(!sideband_title_supported(&Value::Null));
        assert!(sideband_title_supported(&json!({ "kind": "anthropic" })));
    }

    #[test]
    fn the_system_note_says_who_is_speaking_and_carries_the_design_rules() {
        let note = claude_system_note();
        assert!(note.starts_with("Nekko note: You are the user's own Claude Code."), "{note}");
        assert!(note.contains("Nekko is the app around you, not you. Speak as Claude Code"), "{note}");
        assert!(note.contains("never call yourself Nekko"), "{note}");
        assert!(note.contains(nekko_context::TECHNICAL_DIAGRAM_RULE), "{note}");
        assert!(note.contains(nekko_context::CHOICES_RULE), "{note}");
        assert!(note.contains(nekko_context::SECURE_RUN_RULE), "{note}");
        assert!(note.contains(nekko_context::SIMULATOR_RULE), "{note}");
        for rule in nekko_context::DESIGN_RULES {
            assert!(note.contains(rule), "{rule}");
        }
        assert!(note.contains("~/.nekko included, asks the user first."));
        assert!(
            note.ends_with("Where the project's own instructions differ on designs, diagrams or folders, follow them.")
        );
        // The message itself is passed through: the note is on the launch.
        let user = json!({ "content": "Mock up the checkout" });
        assert_eq!(claude_turn_content(&user, false, None), user["content"]);
        assert_eq!(claude_turn_content(&json!({ "content": "/compact" }), true, None), json!("/compact"));
    }

    #[test]
    fn a_handoff_quotes_the_latest_turns_and_where_the_chat_is_saved() {
        let history = vec![
            json!({ "role": "user", "content": "Add DSpine as an engine" }),
            json!({ "role": "assistant", "content": "", "toolCalls": [{ "id": "t1", "name": "Bash", "input": {} }] }),
            json!({ "role": "tool", "toolResult": { "toolCallId": "t1", "output": "SECRET-TOOL-OUTPUT" } }),
            json!({ "role": "assistant", "content": "Opened #4000 for flyx.", "toolCalls": [{ "id": "t2", "name": "Read" }] }),
            json!({ "role": "user", "content": "continue" }),
        ];
        let at = Path::new("/data/sessions/s_1.json");
        let note = claude_handoff(&history, 4, Some(at)).unwrap();
        assert!(note.starts_with("Nekko handoff note: this chat began before this Claude Code session"), "{note}");
        assert!(note.contains(&format!("saved at {}", at.display())), "{note}");
        assert!(!note.contains("earlier messages are not quoted"), "{note}");
        // Oldest first; tools named, their output never copied; the message being sent is not quoted.
        let first = note.find("[User]\nAdd DSpine as an engine").unwrap();
        let used = note.find("[Assistant]\n(used Bash)").unwrap();
        let last = note.find("[Assistant]\nOpened #4000 for flyx.\n(used Read)").unwrap();
        assert!(first < used && used < last, "{note}");
        assert!(!note.contains("SECRET-TOOL-OUTPUT") && !note.contains("continue"), "{note}");
        // Nothing before the message: no note. An incognito chat gets no path.
        assert_eq!(claude_handoff(&history, 0, Some(at)), None);
        assert!(!claude_handoff(&history, 4, None).unwrap().contains("saved at"));
    }

    #[test]
    fn a_handoff_starts_at_the_last_compaction_and_keeps_to_its_budget() {
        let long = "x".repeat(HANDOFF_PER_MESSAGE + 50);
        let mut history = vec![
            json!({ "role": "user", "content": "before the summary" }),
            json!({ "role": "assistant", "content": "Summary: built the engine list.", "compaction": { "trigger": "auto" } }),
        ];
        for i in 0..40 {
            history.push(json!({ "role": "user", "content": format!("ask {i} {long}") }));
        }
        let n = history.len();
        let note = claude_handoff(&history, n, None).unwrap();
        assert!(note.len() < HANDOFF_BUDGET + 2_000, "{}", note.len());
        assert!(note.contains("ask 39 "), "the newest is always quoted");
        assert!(note.contains(" [...]"), "a long message is clipped");
        assert!(!note.contains("before the summary"));
        // Everything not quoted is counted, the summary and what came before it included.
        let quoted = note.matches("[User]\n").count();
        assert!(note.contains(&format!("; {} earlier messages are not quoted.", 40 - quoted + 2)), "{note}");
        // With room for all of it, the summary leads.
        let short: Vec<Value> = history[..4].to_vec();
        let note = claude_handoff(&short, 4, None).unwrap();
        assert!(note.contains("[Summary of the conversation before this point]\nSummary: built the engine list."));
        assert!(note.contains("; 1 earlier message is not quoted."), "{note}");
    }

    #[test]
    fn a_handoff_goes_before_the_message() {
        let note = Some("Nekko handoff note: x");
        assert_eq!(with_handoff(json!("continue"), note), json!("Nekko handoff note: x\n\n---\n\ncontinue"));
        let blocks = with_handoff(json!([{ "type": "image" }, { "type": "text", "text": "this" }]), note);
        assert_eq!(blocks[0]["text"], "Nekko handoff note: x");
        assert_eq!(blocks.as_array().unwrap().len(), 3);
        assert_eq!(with_handoff(json!("continue"), None), json!("continue"));
    }

    #[test]
    fn claude_naming_note_uses_only_the_existing_user_content() {
        let user = json!({ "content": "Fix the login form" });
        assert_eq!(claude_turn_content(&user, false, None), user["content"]);
        let named = claude_turn_content(&user, true, None);
        let text = named.as_str().unwrap();
        assert!(text.starts_with("Fix the login form\n\n"));
        assert!(text.contains("mcp__nekko_bridge__set_chat_title"));
        assert!(text.contains("Never overwrite a user-chosen title"));
        assert!(text.contains("2-4 word label") && text.contains("never copy the opening words"));
        assert!(text.contains("do not start another turn"));
        assert_eq!(user["content"], "Fix the login form");
        let image = json!({ "content": "Fix this", "images": ["data:image/png;base64,AAAA"] });
        let original = nekko_harness::user_content(&image);
        let named = claude_turn_content(&image, true, None);
        assert_eq!(named[0], original[0]);
        assert_eq!(named[1], original[1]);
        assert!(named[2]["text"].as_str().unwrap().contains("Nekko chat naming note"));
        assert_eq!(claude_turn_content(&json!({ "content": "/compact" }), true, None), json!("/compact"));
    }

    #[test]
    fn claude_turns_carry_attached_files_once_per_claude_code_session() {
        let dir = std::env::temp_dir().join(format!("nekkod-claude-attach-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let notes = dir.join("notes.txt");
        let other = dir.join("other.md");
        std::fs::write(&notes, "the quarterly numbers").unwrap();
        std::fs::write(&other, "second file").unwrap();
        let (notes, other) = (notes.to_string_lossy().to_string(), other.to_string_lossy().to_string());

        // A first turn gets the file's contents ahead of what the user typed.
        let mut session = json!({ "attachedPaths": [notes] });
        let (block, seen) = claude_attachments(&session, "cc1");
        let block = block.expect("a new attachment is sent");
        assert!(block.contains("the quarterly numbers"));
        assert_eq!(seen, vec![notes.clone()]);
        let text = claude_turn_content(&json!({ "content": "Summarize it" }), false, Some(&block));
        let text = text.as_str().unwrap();
        assert!(text.starts_with("Files the user attached to this chat:"));
        assert!(text.ends_with("Summarize it"));

        // A file-only message still says something.
        let alone = claude_turn_content(&json!({ "content": "" }), false, Some(&block));
        assert!(alone.as_str().unwrap().contains("the quarterly numbers"));

        // With a photo, the files sit before the user's text, after the image.
        let image = json!({ "content": "And this", "images": ["data:image/png;base64,AAAA"] });
        let with_image = claude_turn_content(&image, false, Some(&block));
        assert_eq!(with_image[0]["type"], "image");
        assert!(with_image[1]["text"].as_str().unwrap().contains("the quarterly numbers"));
        assert_eq!(with_image[2]["text"], "And this");

        // A CLI command is left alone.
        assert_eq!(claude_turn_content(&json!({ "content": "/compact" }), false, Some(&block)), json!("/compact"));

        // The same Claude Code session is not sent it again; only the new file goes.
        session["claudeCodeAttached"] = json!({ "session": "cc1", "paths": seen });
        assert_eq!(claude_attachments(&session, "cc1").0, None);
        session["attachedPaths"] = json!([notes, other]);
        let (block, seen) = claude_attachments(&session, "cc1");
        let block = block.unwrap();
        assert!(block.contains("second file") && !block.contains("the quarterly numbers"));
        assert_eq!(seen, vec![notes.clone(), other.clone()]);

        // A different Claude Code session (a fresh start) gets everything again.
        let (block, _) = claude_attachments(&session, "cc2");
        assert!(block.unwrap().contains("the quarterly numbers"));

        // A file excluded in the Context Inspector, or not there yet, is not
        // sent and not marked as given, so it goes once it is included.
        let missing = dir.join("later.txt").to_string_lossy().to_string();
        session["attachedPaths"] = json!([notes, other, missing]);
        session["contextPrefs"] = json!({ "excluded": [format!("file:{notes}")] });
        let (block, seen) = claude_attachments(&session, "cc2");
        assert!(!block.unwrap().contains("the quarterly numbers"));
        assert_eq!(seen, vec![other.clone()]);
        session["claudeCodeAttached"] = json!({ "session": "cc2", "paths": seen });
        session["contextPrefs"] = json!({ "excluded": [] });
        std::fs::write(&missing, "now here").unwrap();
        let (block, seen) = claude_attachments(&session, "cc2");
        let block = block.unwrap();
        assert!(
            block.contains("the quarterly numbers") && block.contains("now here") && !block.contains("second file")
        );
        assert_eq!(seen.len(), 3);

        // A PDF or photo goes by path, never as its bytes.
        let pdf = dir.join("report.pdf");
        std::fs::write(&pdf, b"%PDF-1.7 \x00\x01binary").unwrap();
        let pdf = pdf.to_string_lossy().to_string();
        let (block, _) = claude_attachments(&json!({ "attachedPaths": [pdf] }), "cc3");
        let block = block.unwrap();
        assert!(block.contains(&format!("# File: {pdf}")) && block.contains("a PDF"));
        assert!(!block.contains("binary"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn claude_question_returns_original_input_with_answers_by_question_text() {
        let input = json!({ "questions": [
            { "question": "How?", "header": "Style", "multiSelect": false, "options": [
                { "label": "Tooltip", "description": "Compact" }, { "label": "Inline", "description": "On row" }
            ] },
            { "question": "Which?", "header": "Area", "multiSelect": true, "options": [
                { "label": "One" }, { "label": "Two" }
            ] }
        ] });
        let request = turn::parse_ask_request("claude-1", &input, 1).unwrap();
        let answer = claude_question_decision(
            &input,
            &request,
            &json!([
                { "questionId": "q1", "labels": ["Tooltip"], "note": "keep it small" },
                { "questionId": "q2", "labels": ["One", "Two"] }
            ]),
        );
        assert_eq!(answer["behavior"], "allow");
        assert_eq!(answer["updatedInput"]["questions"], input["questions"]);
        assert_eq!(answer["updatedInput"]["answers"]["How?"], "Tooltip — keep it small");
        assert_eq!(answer["updatedInput"]["answers"]["Which?"], "One, Two");
    }

    #[test]
    fn claude_question_skip_or_partial_answer_never_selects_for_user() {
        let input = json!({ "questions": [
            { "question": "How?", "options": ["A", "B"] },
            { "question": "Where?", "options": ["Here", "There"] }
        ] });
        let request = turn::parse_ask_request("claude-2", &input, 1).unwrap();
        assert_eq!(claude_question_decision(&input, &request, &json!([]))["behavior"], "deny");
        assert_eq!(
            claude_question_decision(
                &input,
                &request,
                &json!([
                    { "questionId": "q1", "labels": ["A"] }
                ])
            )["behavior"],
            "deny"
        );
    }

    #[tokio::test]
    async fn a_run_of_deltas_goes_out_first_then_joined_per_window() {
        let hub = Hub::new();
        let mut rx = hub.subscribe();
        let mut d = Deltas::default();
        let t = |x: &str| json!({ "type": "text", "sessionId": "s", "delta": x });
        assert!(Deltas::joinable(&t("a")));
        assert!(!Deltas::joinable(&json!({ "type": "text", "sessionId": "s", "delta": "a", "relayOnly": true })));
        assert!(!Deltas::joinable(&json!({ "type": "tool_call", "sessionId": "s", "delta": "a" })));
        for x in ["a", "b", "c"] {
            d.push(&hub, t(x));
        }
        assert!(d.due().is_some(), "what came within the window waits");
        d.push(&hub, json!({ "type": "reasoning", "sessionId": "s", "delta": "r" }));
        d.flush(&hub);
        assert!(d.due().is_none());
        let mut got = Vec::new();
        while let Ok(ev) = rx.try_recv() {
            got.push(serde_json::from_str::<Value>(&ev.text).unwrap()["payload"].clone());
        }
        assert_eq!(
            got,
            [t("a"), t("bc"), json!({ "type": "reasoning", "sessionId": "s", "delta": "r" })],
            "same shape, same order, same text"
        );
    }

    #[tokio::test]
    async fn title_flights_are_session_scoped_and_release_on_cancellation() {
        let flights = TitleFlights::default();
        let flight = flights.claim("s1").unwrap();
        assert!(flights.claim("s1").is_none());
        assert!(flights.claim("s2").is_some());
        let task = tokio::spawn(async move {
            let _flight = flight;
            std::future::pending::<()>().await;
        });
        task.abort();
        assert!(task.await.unwrap_err().is_cancelled());
        assert!(flights.claim("s1").is_some());
    }

    #[tokio::test]
    async fn title_flights_release_after_failure_empty_and_protect_renames() {
        use axum::routing::post;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (tx, rx) = mpsc::unbounded_channel::<(bool, String)>();
        let responses = Arc::new(tokio::sync::Mutex::new(rx));
        let (seen_tx, mut seen_rx) = mpsc::unbounded_channel();
        let app = axum::Router::new().route(
            "/v1/chat/completions",
            post(move || {
                let responses = responses.clone();
                let seen_tx = seen_tx.clone();
                async move {
                    seen_tx.send(()).unwrap();
                    let (fail, text) = responses.lock().await.recv().await.unwrap();
                    if fail {
                        return (axum::http::StatusCode::BAD_REQUEST, "bad request".to_string());
                    }
                    (
                        axum::http::StatusCode::OK,
                        format!(
                            "data: {}\n\ndata: [DONE]\n\n",
                            json!({
                                "choices": [{ "delta": { "content": text }, "finish_reason": "stop" }]
                            })
                        ),
                    )
                }
            }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let dir = std::env::temp_dir().join(format!("nekkod-title-flight-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let path = dir.join("sessions/s_title.json");
        let session = json!({ "id": "s_title", "title": "Placeholder", "titleAuto": true,
            "messages": [{ "role": "user", "content": "Fix login" }] });
        std::fs::write(&path, session.to_string()).unwrap();
        let store = Arc::new(SessionStore::new(&dir));
        let accounts =
            Arc::new(Accounts::new(dir.clone(), Hub::new(), Arc::new(nekko_settings::SettingsStore::new(&dir))));
        let flights = TitleFlights::default();
        let spec = json!({ "opts": { "sessionId": "s_title", "modelId": "synthetic" },
            "facts": { "provider": { "id": "p1", "kind": "openai-compat",
                "baseUrl": format!("http://127.0.0.1:{port}/v1") } } });
        for fail in [true, false] {
            tx.send((fail, String::new())).unwrap();
            tokio::time::timeout(
                Duration::from_secs(10),
                generate_title(
                    Hub::new(),
                    store.clone(),
                    accounts.clone(),
                    spec.clone(),
                    flights.claim("s_title").unwrap(),
                ),
            )
            .await
            .unwrap();
            assert_eq!(store.get("s_title").unwrap()["titleAuto"], true);
            assert!(flights.claim("s_title").is_some(), "failed or empty output releases the claim");
        }
        tx.send((false, "Later attempt".into())).unwrap();
        tokio::time::timeout(
            Duration::from_secs(10),
            generate_title(
                Hub::new(),
                store.clone(),
                accounts.clone(),
                spec.clone(),
                flights.claim("s_title").unwrap(),
            ),
        )
        .await
        .unwrap();
        assert_eq!(store.get("s_title").unwrap()["title"], "Later attempt");
        assert_eq!(store.get("s_title").unwrap()["titleAuto"], false);
        std::fs::write(&path, session.to_string()).unwrap();
        // Hold a successful response, then rename while it is pending.
        while seen_rx.try_recv().is_ok() {}
        let task = tokio::spawn(generate_title(
            Hub::new(),
            store.clone(),
            accounts.clone(),
            spec,
            flights.claim("s_title").unwrap(),
        ));
        tokio::time::timeout(Duration::from_secs(10), seen_rx.recv()).await.unwrap().unwrap();
        let mut renamed = store.get("s_title").unwrap();
        renamed["title"] = json!("My name");
        renamed["titleAuto"] = json!(false);
        std::fs::write(&path, renamed.to_string()).unwrap();
        tx.send((false, "Generated title".into())).unwrap();
        tokio::time::timeout(Duration::from_secs(10), task).await.unwrap().unwrap();
        assert_eq!(store.get("s_title").unwrap()["title"], "My name");
        assert!(flights.claim("s_title").is_some());
        server.abort();
        let _ = server.await;
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn call(id: &str) -> Value {
        json!({ "id": id, "name": "bash", "input": { "command": "rm -rf x" } })
    }

    #[tokio::test]
    async fn an_approval_is_pending_until_answered_and_then_gone() {
        let p = Pending::default();
        let rx = p.park_approval("s1", &call("c1"), "Delete", &json!("high"));
        let snap = p.snapshot();
        assert_eq!(snap["s1"]["sessionId"], "s1");
        assert_eq!(snap["s1"]["approval"]["call"]["id"], "c1");
        assert_eq!(snap["s1"]["approval"]["severity"], "high");
        assert!(!p.approve("s1", "other", true));
        assert!(p.approve("s1", "c1", true));
        assert!(rx.await.unwrap());
        assert_eq!(p.snapshot(), json!({}));
        assert!(!p.approve("s1", "c1", true), "an answered approval cannot be answered twice");
    }

    #[tokio::test]
    async fn a_web_task_prompt_keeps_what_it_is_about_for_a_client_that_reconnects() {
        let p = Pending::default();
        let detail = json!({ "kind": "stop", "stop": "pay", "host": "fly.io", "step": "click \"Pay\"" });
        let rx = p.park_detailed_approval(
            "s1",
            &call("c1"),
            "This would spend money",
            &json!("high"),
            Some(("webTask", &detail)),
        );
        assert_eq!(p.snapshot()["s1"]["approval"]["webTask"], detail);
        let _plain = p.park_approval("s2", &call("c2"), "Delete", &json!("high"));
        assert!(p.snapshot()["s2"]["approval"].get("webTask").is_none());
        assert!(p.approve_by("s1", "c1", false, json!({ "via": "this computer", "reason": "wrong_item" })));
        assert!(!rx.await.unwrap());
        assert_eq!(p.take_answered_by("c1").unwrap()["reason"], "wrong_item");
    }

    #[tokio::test]
    async fn a_question_and_an_approval_share_the_session_entry() {
        let p = Pending::default();
        let approval = p.park_approval("s1", &call("c1"), "r", &json!("low"));
        let question = p.park_question("s1", &json!({ "callId": "q1", "questions": [], "askedAt": 1 }));
        let snap = p.snapshot();
        assert!(snap["s1"].get("approval").is_some() && snap["s1"].get("question").is_some());
        assert!(p.answer("s1", "q1", json!([{ "questionId": "q1", "labels": ["a"] }])));
        assert_eq!(question.await.unwrap()[0]["labels"][0], "a");
        let snap = p.snapshot();
        assert!(snap["s1"].get("question").is_none() && snap["s1"].get("approval").is_some());
        p.release("s1");
        assert!(!approval.await.unwrap(), "a released approval is a no");
        assert_eq!(p.snapshot(), json!({}));
    }

    #[tokio::test]
    async fn pending_snapshot_preserves_older_requests_after_the_newest_is_answered() {
        let p = Pending::default();
        let a1 = p.park_approval("s", &call("a1"), "r", &json!("low"));
        let a2 = p.park_approval("s", &call("a2"), "r", &json!("high"));
        let q1 = p.park_question("s", &json!({ "callId": "q1" }));
        let q2 = p.park_question("s", &json!({ "callId": "q2" }));
        assert!(!p.approve("wrong-session", "a2", true));
        assert!(!p.answer("wrong-session", "q2", json!([])));
        assert!(p.approve("s", "a2", true));
        assert!(a2.await.unwrap());
        assert_eq!(p.snapshot()["s"]["approval"]["call"]["id"], "a1");
        assert!(p.answer("s", "q2", json!([])));
        assert_eq!(q2.await.unwrap(), json!([]));
        assert_eq!(p.snapshot()["s"]["question"]["callId"], "q1");
        assert!(p.approve("s", "a1", true));
        assert!(a1.await.unwrap());
        assert!(p.snapshot()["s"].get("approval").is_none());
        assert!(p.snapshot()["s"].get("question").is_some());
        assert!(p.answer("s", "q1", json!([])));
        assert_eq!(q1.await.unwrap(), json!([]));
        assert_eq!(p.snapshot(), json!({}));
    }

    #[tokio::test]
    async fn pending_snapshot_keeps_newer_requests_and_deduplicates_the_same_request() {
        let p = Pending::default();
        let replaced = p.park_approval("s", &call("a1"), "r", &json!("low"));
        let a1 = p.park_approval("s", &call("a1"), "r", &json!("low"));
        assert!(replaced.await.is_err());
        let a2 = p.park_approval("s", &call("a2"), "r", &json!("low"));
        let q1 = p.park_question("s", &json!({ "callId": "q1" }));
        let q2 = p.park_question("s", &json!({ "callId": "q2" }));
        assert!(p.approve("s", "a1", true));
        assert!(a1.await.unwrap());
        assert!(p.answer("s", "q1", json!([])));
        assert_eq!(q1.await.unwrap(), json!([]));
        assert_eq!(p.snapshot()["s"]["approval"]["call"]["id"], "a2");
        assert_eq!(p.snapshot()["s"]["question"]["callId"], "q2");
        p.release("s");
        assert!(!a2.await.unwrap());
        assert_eq!(q2.await.unwrap(), json!([]));
        assert_eq!(p.snapshot(), json!({}));
    }

    #[tokio::test]
    async fn release_answers_every_waiter_of_the_session_only() {
        let p = Pending::default();
        let a = p.park_approval("s1", &call("c1"), "r", &json!("low"));
        let q = p.park_question("s1", &json!({ "callId": "q1" }));
        let other = p.park_approval("s2", &call("c2"), "r", &json!("low"));
        p.release("s1");
        assert!(!a.await.unwrap());
        assert_eq!(q.await.unwrap(), json!([]));
        assert!(p.snapshot().get("s2").is_some());
        assert!(p.approve("s2", "c2", true));
        assert!(other.await.unwrap());
    }

    #[test]
    fn claude_code_context_keeps_a_missing_window_only_for_the_same_model() {
        use nekko_harness::ReportedContext;
        let before = json!({ "used": 50_000, "window": 1_000_000, "model": "claude-opus-5-5", "modelId": "opus" });
        // An interrupted turn reports what it sent but no window.
        let stopped = ReportedContext { used: Some(52_000), window: None };
        assert_eq!(
            claude_code_context(Some(&before), stopped, None, Some("opus".into())),
            json!({ "used": 52_000, "window": 1_000_000, "model": "claude-opus-5-5", "modelId": "opus" })
        );
        // Another model's window is not this one's.
        assert_eq!(
            claude_code_context(Some(&before), stopped, Some("claude-sonnet-5-5".into()), Some("sonnet".into())),
            json!({ "used": 52_000, "model": "claude-sonnet-5-5", "modelId": "sonnet" })
        );
    }

    #[test]
    fn a_claude_code_compaction_summarizes_what_followed_the_last_one() {
        let m = |id: &str| json!({ "id": id, "role": "user", "content": "x" });
        let summary = json!({ "id": "c1", "role": "assistant", "content": "s", "compaction": { "summarized": 2 } });
        assert_eq!(summarized_since_last_compaction(&[m("a"), m("b"), m("c")]), 3);
        assert_eq!(summarized_since_last_compaction(&[m("a"), summary.clone(), m("b")]), 1);
        assert_eq!(summarized_since_last_compaction(&[m("a"), summary]), 0);
    }

    #[test]
    fn claude_codes_own_plan_becomes_the_chats() {
        use nekko_harness::PlanCall;
        let titles = |plan: &[Value]| -> Vec<(String, String)> {
            plan.iter().map(|s| (s["title"].as_str().unwrap().into(), s["status"].as_str().unwrap().into())).collect()
        };
        let pair = |t: &str, s: &str| (t.to_string(), s.to_string());
        // TaskCreate, then TaskUpdate by its id.
        let a = json!({ "id": "task_1", "title": "Read", "status": "pending" });
        let plan = claude_code_plan(None, PlanCall::Upsert(a), 1).unwrap();
        let b = json!({ "id": "task_2", "title": "Fix", "status": "pending" });
        let plan = claude_code_plan(Some(&json!(plan)), PlanCall::Upsert(b), 2).unwrap();
        let start = json!({ "id": "task_1", "status": "active" });
        let plan = claude_code_plan(Some(&json!(plan)), PlanCall::Upsert(start), 3).unwrap();
        assert_eq!(titles(&plan), [pair("Read", "active"), pair("Fix", "pending")]);
        let plan = claude_code_plan(Some(&json!(plan)), PlanCall::Remove("task_2".into()), 4).unwrap();
        assert_eq!(titles(&plan), [pair("Read", "active")]);
        assert_eq!(claude_code_plan(Some(&json!(plan)), PlanCall::Remove("task_9".into()), 5), None);
        // An update for a task the plan never had changes nothing.
        assert_eq!(claude_code_plan(None, PlanCall::Upsert(json!({ "id": "task_9", "status": "done" })), 5), None);
        // TodoWrite's list replaces the plan, finished steps and all.
        let todos = vec![json!({ "id": "todo_1", "title": "New", "status": "active" })];
        let plan = claude_code_plan(Some(&json!(plan)), PlanCall::Replace(todos), 6).unwrap();
        assert_eq!(titles(&plan), [pair("New", "active")]);
    }

    #[test]
    fn a_reply_the_stop_cuts_off_keeps_only_what_no_checkpoint_has() {
        let mut u = Unsaved::default();
        let e = |kind: &str, chat: &str, delta: &str| json!({ "type": kind, "sessionId": chat, "delta": delta });
        u.note("s", &e("text", "s", "saved with its step"));
        u.note("s", &e("step", "s", ""));
        assert!(u.message().is_none());
        u.note("s", &e("reasoning", "s", "hmm"));
        u.note("s", &e("text", "s", "half "));
        u.note("s", &e("text", "sub-agent", "not this chat's"));
        u.note("s", &e("tool_result", "s", ""));
        u.note("s", &e("text", "s", "a reply"));
        let m = u.message().unwrap();
        assert_eq!(m["content"], format!("half a reply\n\n{}", nekko_loop::INTERRUPTED_NOTE));
        assert_eq!(
            (&m["role"], &m["reasoning"], &m["interrupted"]),
            (&json!("assistant"), &json!("hmm"), &json!(true))
        );
        // Another try starts the reply over.
        u.note("s", &e("retry", "s", ""));
        assert!(u.message().is_none());
    }

    #[test]
    fn steering_messages_look_like_the_hosts() {
        let m = Turns::steering_message("also check the tests");
        assert_eq!(m["role"], "user");
        assert_eq!(m["content"], "also check the tests");
        let id = m["id"].as_str().unwrap();
        assert!(id.starts_with("msg_") && id.matches('_').count() == 2, "{id}");
    }
}

#[cfg(test)]
mod subscription_pressure_tests {
    use super::*;

    #[test]
    fn groups_active_routes_by_sign_in_without_double_counting_chats() {
        let route = |provider: &str, auth: &str, incognito: bool| {
            json!({
                "opts": { "providerId": provider },
                "facts": { "account": { "kind": "chatgpt", "auth": auth, "incognito": incognito, "tokenKey": "same-sign-in" } },
            })
        };
        let a = turn_subscription_key(&route("first-alias", "subscription", false)).unwrap();
        let b = turn_subscription_key(&route("second-alias", "subscription", false)).unwrap();
        assert_eq!(a, b);
        assert!(turn_subscription_key(&route("first-alias", "apikey", false)).is_none());
        assert!(turn_subscription_key(&route("first-alias", "subscription", true)).is_none());
        let turns = [("self", a.as_str()), ("c1", a.as_str()), ("c1", b.as_str()), ("c2", b.as_str()), ("c3", "other")];
        assert_eq!(subscription_chat_counts(turns.into_iter(), "self"), HashMap::from([(a, 2), ("other".into(), 1)]));
    }
}
