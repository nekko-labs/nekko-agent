//! Claude Agent chats (`ProviderKind::ClaudeCode`): the user's own Claude
//! Code runs the turn and nekkod is the cockpit around it (nekko-harness).
//!
//! - One `claude -p` child per chat, kept between turns and reaped after
//!   [`IDLE_REAP`] without one, unless Claude Code still runs background
//!   tasks (a reap would end them). The chat stores Claude Code's session id
//!   (`claudeCodeSessionId`), so the next turn after a reap, a crash or an app
//!   restart continues the conversation with `--resume`.
//! - An incognito chat's child is private ([`LaunchSpec::private`]): Claude Code
//!   saves no transcript and uses no auto-memory, so nothing can resume it. It
//!   holds the only copy of what Claude Code knows of the chat, so it is never
//!   reaped for being idle, and every change it can take live is made live.
//! - A change of model or permission mode applies to the live child, with
//!   Claude Code's own `set_model` / `set_permission_mode` control requests
//!   ([`Wanted::live_switch`], [`switch_live`]). A change of effort or folders,
//!   or a switch Claude Code refuses, relaunches the child (with `--resume`):
//!   those are launch flags. A change of Claude Code account relaunches it
//!   too, as a new Claude Code session, since the old one lives in the other
//!   account's folder (turns.rs).
//! - The child inherits the user's environment as it is, plus
//!   `CLAUDE_CONFIG_DIR` when the provider names a second Claude Code account
//!   ([`provider_account`]). Nekko never reads Claude Code's credentials and
//!   never sets a token.
//!
//! - Between turns the child is watched ([`Harness::idle`]): Claude Code
//!   wakes on its own when a background command or sub-agent finishes, and
//!   that work becomes a Nekko turn (turns.rs `wake`), so its permission
//!   prompts have a turn to wait in and the chat shows it working.
//! - Permission prompts come on the child's own stream: it is launched with
//!   `--permission-prompt-tool stdio`, so each one is a `can_use_tool`
//!   control request the turn answers (turns.rs `claude_code_ask`), as the
//!   Agent SDK does. The tool bridge below carries only Nekko's own tools. A wake-up
//!   reads the child that woke whatever flags it was launched with.
//! - The number of background tasks each child runs is published as it
//!   changes (`claude_code_background`) and kept for `claude:backgroundTasks`,
//!   so the chat can say Claude Code is still working after a turn's Done.
//!
//! The turn itself (events, transcript, Stop and Steer) runs in turns.rs
//! (`claude_code_turn`) over [`nekko_harness::run_turn`].

use nekko_harness::{ClaudeBin, LaunchSpec, PermissionMode, Session, SessionStart};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::{Notify, OwnedMutexGuard};

/// A chat's Claude Code child is ended after this long without a turn. Short:
/// a live child only saves the next turn's launch (the prompt cache lives on
/// the server), and each one holds Claude Code, the user's MCP servers and,
/// where Nekko's tools are offered, the tool bridge in memory.
pub const IDLE_REAP: Duration = Duration::from_secs(5 * 60);
/// How often the reaper looks.
const REAP_EVERY: Duration = Duration::from_secs(60);
/// How long a live model or permission-mode switch may take before the child
/// is relaunched with the new flags instead.
pub const SWITCH_WITHIN: Duration = Duration::from_secs(5);
/// How long Stop waits for Claude Code to answer the interrupt before the
/// process tree is ended.
pub const INTERRUPT_GRACE: Duration = Duration::from_secs(5);
/// How long a child launched for a turn may print nothing before it is ended
/// as hung. A cold start runs the user's hooks and MCP servers and can take
/// about a minute on a loaded machine; three minutes leaves room for that.
pub const STARTUP_SILENCE: Duration = Duration::from_secs(180);

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// A chat's Claude Code child, between and during turns.
#[derive(Default)]
pub struct Slot {
    pub session: Option<Session>,
    pub usage_account: Option<String>,
    pub idle_usage: Option<Box<dyn Fn(serde_json::Value) + Send + Sync>>,
    pub last_used: Option<Instant>,
}

/// The turns waiting for a chat's child, so its idle watch lets go of it.
#[derive(Default)]
struct Want {
    waiting: AtomicUsize,
    notify: Notify,
}

/// Counts a turn as waiting until it has the child (or gives up).
struct Waiting(Arc<Want>);

impl Waiting {
    fn new(want: Arc<Want>) -> Self {
        want.waiting.fetch_add(1, Ordering::SeqCst);
        want.notify.notify_waiters();
        Self(want)
    }
}

impl Drop for Waiting {
    fn drop(&mut self) {
        self.0.waiting.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Why [`Harness::idle`] stopped watching a child.
#[derive(Debug, PartialEq, Eq)]
pub enum Idle {
    /// Claude Code started work of its own: its output waits for a turn.
    Woke,
    /// A turn wants the child.
    Yielded,
    /// The child is gone (exited, reaped, or the chat closed).
    Gone,
}

type SlotEntry = (Arc<tokio::sync::Mutex<Slot>>, Arc<Want>);

/// Every Claude Agent chat's child.
#[derive(Default)]
pub struct Harness {
    /// By Nekko chat id. The async lock is held for a whole turn, so one chat
    /// never has two turns writing to the same child, and by the idle watch
    /// between turns, which lets go as soon as a turn asks ([`Harness::take`]).
    slots: Mutex<HashMap<String, SlotEntry>>,
    /// Bridge tokens: which chat (and its folders) each one answers for.
    bridges: Mutex<HashMap<String, BridgeEntry>>,
    /// Set once at startup: the daemon's loopback URL, how to start the
    /// bridge (`None`: no CLI to run it, so every launch fails closed), and
    /// where the per-chat MCP configs are written.
    bridge: OnceLock<BridgeSetup>,
    /// Plan usage each Claude Agent provider's Claude Code last reported in its
    /// own stream (`rate_limit_event`, `/usage`), by provider id. Shown only
    /// where the `usage_limits` policy row allows (`claude:planUsage`).
    plan_usage: Mutex<HashMap<String, PlanSnapshot>>,
    plan_usage_path: Option<PathBuf>,
    /// Background tasks each chat's Claude Code still runs, by chat id
    /// (`claude:backgroundTasks`); a chat with none is not listed.
    background: Mutex<HashMap<String, usize>>,
    /// Which of those tasks are watchers, by chat id, for the chat summaries and
    /// `session:watches`; a chat with none is not listed.
    watchers: Mutex<HashMap<String, Vec<nekko_harness::Watcher>>>,
    /// Each saved chat's child: its process and the background commands it runs,
    /// for the daemon's stop, which cannot wait for a slot a turn holds.
    children: Mutex<HashMap<String, (u32, nekko_harness::BackgroundCommands)>>,
    /// Sub-agents still running, by parent chat and delegating call. They
    /// outlive a turn when they run in the background (subagents.rs).
    subagents: Mutex<HashMap<String, HashMap<String, crate::subagents::Run>>>,
}

#[derive(Debug, Clone)]
pub struct BridgeEntry {
    pub session_id: String,
    /// The chat's profile when the bridge was made: the token answers only
    /// while the chat is still that profile's (`Caller::HarnessBridge`).
    pub profile: String,
    pub roots: Vec<PathBuf>,
    /// The Nekko tools this launch's bridge offers Claude Code, as the Claude
    /// policy allowed them at launch. A call is checked against the policy
    /// again when it arrives.
    pub tools: Vec<String>,
}

/// Nekko's own tools the bridge can offer a Claude Code chat, by bridge tool
/// name. Only offered where the Claude policy's `nekko_tools` row allows it.
pub const BRIDGE_WATCH: &str = "agent_watch";
/// Automatic naming also requires the context-note capability and an eligible chat.
pub const BRIDGE_TITLE: &str = "set_chat_title";
/// The name Claude Code calls it by (and asks permission for).
pub const BRIDGE_WATCH_TOOL: &str = "mcp__nekko_bridge__agent_watch";
/// The picture tools (media_tools.rs), offered with `nekko_tools` when this
/// computer has a picture model ready.
pub const BRIDGE_MEDIA: [&str; 3] = crate::media_tools::TOOLS;
/// The names Claude Code calls them by.
/// `generate_video` as Claude Code calls it: offered with `nekko_tools` and
/// `unattended_runs` (the clip wakes the chat later), when a video model is ready.
pub const BRIDGE_VIDEO_TOOL: &str = "mcp__nekko_bridge__generate_video";
pub const BRIDGE_MEDIA_TOOLS: [&str; 3] =
    ["mcp__nekko_bridge__generate_image", "mcp__nekko_bridge__edit_image", "mcp__nekko_bridge__media_models"];

/// Whether a `claude:capability` answer enables the row for a Claude auth.
/// Only an explicit `enabled` counts: anything else fails closed.
pub fn policy_enabled(row: Option<&serde_json::Value>) -> bool {
    row.is_some_and(|r| {
        r.get("claude") == Some(&serde_json::Value::Bool(true))
            && r.get("state").and_then(|s| s.as_str()) == Some("enabled")
    })
}

#[derive(Debug, Clone)]
pub struct BridgeSetup {
    pub wire_url: String,
    pub command: Option<BridgeCommand>,
    pub dir: PathBuf,
}

/// The permission mode for a chat's Nekko mode: Ask and Guardrails keep
/// Claude Code's default (every prompt reaches Nekko's approvals), YOLO lets
/// Claude Code accept edits itself, Plan is Claude Code's plan mode.
pub fn permission_mode(mode: &str) -> PermissionMode {
    match mode {
        "yolo" => PermissionMode::AcceptEdits,
        "plan" => PermissionMode::Plan,
        _ => PermissionMode::Default,
    }
}

/// What a turn wants the child launched with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Wanted {
    pub cwd: PathBuf,
    pub add_dirs: Vec<PathBuf>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub permission_mode: PermissionMode,
    /// The provider's Claude Code account folder; `None` for the default login.
    pub config_dir: Option<PathBuf>,
    /// `CLAUDE_CODE_SUBAGENT_MODEL`, from the sub-agent model preference
    /// (#2487); `None` leaves Claude Code's own default.
    pub subagent_model: Option<String>,
    /// An incognito chat: Claude Code saves nothing of it.
    pub private: bool,
    /// The folder's own Claude Code settings are left out, since the user has
    /// trusted it neither in Claude Code nor in Nekko. Only a launch can set it.
    pub own_settings_only: bool,
    /// The chat's own variables on top of the launch environment: its temp
    /// folder under the profile's `scratch` (#5400). Not part of [`Wanted::matches`]:
    /// it is the same for every turn of a chat.
    pub chat_env: Vec<nekko_tools::gitguard::EnvChange>,
    /// Nekko's note after Claude Code's own system prompt
    /// (`--append-system-prompt`), where the Claude policy allows it
    /// (`context_note`). Only a launch can set it, so a change relaunches.
    pub system_note: Option<String>,
}

/// The Claude Code account a Claude Agent provider names
/// (`claudeCode.account`), `None` for the user's default login.
pub fn provider_account(provider: &serde_json::Value) -> Option<&str> {
    provider.pointer("/claudeCode/account").and_then(serde_json::Value::as_str).filter(|a| !a.is_empty())
}

impl Wanted {
    /// Whether a running child already matches.
    pub fn matches(&self, spec: &LaunchSpec) -> bool {
        spec.cwd == self.cwd
            && spec.add_dirs == self.add_dirs
            && spec.model == self.model
            && spec.effort == self.effort
            && spec.permission_mode == self.permission_mode
            && spec.config_dir == self.config_dir
            && self.keeps(spec)
    }

    /// Whether a child launched as `spec` may stay, by what only a launch can
    /// set. Incognito turned on needs a private child. A private child stays
    /// when Incognito is turned off, and keeps the sub-agent model it has:
    /// relaunching it would lose the conversation.
    fn keeps(&self, spec: &LaunchSpec) -> bool {
        spec.private
            || (!self.private
                && spec.own_settings_only == self.own_settings_only
                && subagent_env(spec) == self.subagent_model.as_deref()
                && spec.append_system_prompt == self.system_note)
    }

    /// What a running child would need changed to match, when every launch
    /// flag but the model and the permission mode already does and at least
    /// one of those differs: both apply to the live session. A private child
    /// takes a new effort live too, since a relaunch would lose its conversation.
    pub fn live_switch(&self, spec: &LaunchSpec) -> Option<LiveSwitch> {
        let same_launch = spec.cwd == self.cwd
            && spec.add_dirs == self.add_dirs
            && (spec.private || spec.effort == self.effort)
            && spec.config_dir == self.config_dir
            && self.keeps(spec);
        let effort = (spec.effort != self.effort).then(|| self.effort.clone());
        let model = (spec.model != self.model).then(|| self.model.clone());
        let mode = (spec.permission_mode != self.permission_mode).then_some(self.permission_mode);
        (same_launch && (model.is_some() || mode.is_some() || effort.is_some())).then_some(LiveSwitch {
            model,
            mode,
            effort,
        })
    }

    /// The launch, continuing `stored` when the chat has one.
    pub fn launch(&self, bin: ClaudeBin, stored: Option<&str>) -> LaunchSpec {
        let session = match stored.filter(|s| !s.is_empty()) {
            Some(id) => SessionStart::Resume(id.to_string()),
            None => SessionStart::New(nekko_harness::new_session_id()),
        };
        LaunchSpec {
            bin,
            cwd: self.cwd.clone(),
            session,
            model: self.model.clone(),
            effort: self.effort.clone(),
            permission_mode: self.permission_mode,
            mcp_config: None,
            permission_prompt_tool: None,
            add_dirs: self.add_dirs.clone(),
            config_dir: self.config_dir.clone(),
            // Claude Code runs read-only git without asking: keep repository
            // configuration from naming programs those commands run.
            // None of the app's own variables (`NEKKO_*`): Claude Code's shell
            // inherits whatever it gets.
            env: {
                let mut env = nekko_tools::procenv::harness_launch_env(None);
                env.extend(nekko_tools::gitguard::agent_git_env());
                env.extend(self.chat_env.iter().cloned());
                if let Some(m) = &self.subagent_model {
                    env.push((SUBAGENT_MODEL_ENV.into(), Some(m.clone())));
                }
                env
            },
            private: self.private,
            own_settings_only: self.own_settings_only,
            append_system_prompt: self.system_note.clone(),
        }
    }
}

/// A change a running child takes without a relaunch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LiveSwitch {
    /// The model to switch to (`Some(None)`: Claude Code's default).
    pub model: Option<Option<String>>,
    pub mode: Option<PermissionMode>,
    /// The effort to switch to (`Some(None)`: what it was launched with).
    pub effort: Option<Option<String>>,
}

/// Apply `switch` to the live child. True once Claude Code took every part,
/// and the child's recorded launch says so; false means relaunch (anything
/// not taken stays as it was launched, so the relaunch applies it).
pub async fn switch_live(child: &mut Session, switch: &LiveSwitch) -> bool {
    if let Some(model) = &switch.model {
        if child.control(nekko_harness::set_model_request(model.as_deref()), SWITCH_WITHIN).await.is_err() {
            return false;
        }
        child.spec.model = model.clone();
    }
    if let Some(mode) = switch.mode {
        if child.control(nekko_harness::set_permission_mode_request(mode), SWITCH_WITHIN).await.is_err() {
            return false;
        }
        child.spec.permission_mode = mode;
    }
    if let Some(effort) = &switch.effort {
        if child.control(nekko_harness::set_effort_request(effort.as_deref()), SWITCH_WITHIN).await.is_err() {
            return false;
        }
        child.spec.effort = effort.clone();
    }
    true
}

/// Whether ending an idle child would lose something: background tasks it
/// runs, or a private chat's conversation, which only it holds.
fn must_stay(child: &Session) -> bool {
    child.has_background_tasks() || child.spec.private
}

/// Claude Code's variable for the model its sub-agents run on.
pub const SUBAGENT_MODEL_ENV: &str = "CLAUDE_CODE_SUBAGENT_MODEL";

/// The sub-agent model a running child was launched with.
fn subagent_env(spec: &LaunchSpec) -> Option<&str> {
    spec.env.iter().rev().find(|(k, _)| k == SUBAGENT_MODEL_ENV).and_then(|(_, v)| v.as_deref())
}

#[derive(serde::Serialize, serde::Deserialize)]
struct PlanSnapshot {
    /// Fingerprint of the verified login, not a credential or raw identity.
    account: Option<String>,
    limits: serde_json::Value,
}

impl Harness {
    #[cfg(test)]
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    pub fn with_plan_usage(dir: &std::path::Path) -> Arc<Self> {
        let path = dir.join("harness").join("plan-usage.json");
        let saved: HashMap<String, PlanSnapshot> =
            std::fs::read(&path).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
        let saved = saved.into_iter().filter(|(_, entry)| entry.account.is_some()).collect();
        Arc::new(Self { plan_usage: Mutex::new(saved), plan_usage_path: Some(path), ..Self::default() })
    }

    pub fn has_saved_plan_usage(&self, provider_id: &str) -> bool {
        lock(&self.plan_usage).get(provider_id).is_some_and(|entry| entry.account.is_some())
    }

    /// Record and publish a report together so concurrent chats on one plan
    /// cannot deliver older snapshots after newer ones.
    pub fn note_plan_usage(
        &self,
        provider_id: &str,
        account: Option<&str>,
        model: Option<&str>,
        event: &serde_json::Value,
        publish: impl FnOnce(&serde_json::Value),
    ) {
        let mut all = lock(&self.plan_usage);
        let now = nekko_oauth::now_ms() as f64;
        let previous = all.get(provider_id).filter(|entry| entry.account.as_deref() == account);
        let Some(next) = nekko_usage::parse_claude_code_usage(event, previous.map(|entry| &entry.limits), model, now)
        else {
            return;
        };
        publish(&nekko_usage::roll_over_reset_windows(&next, now));
        all.insert(provider_id.to_string(), PlanSnapshot { account: account.map(str::to_string), limits: next });
        if let Some(path) = &self.plan_usage_path {
            let saved: HashMap<_, _> = all.iter().filter(|(_, entry)| entry.account.is_some()).collect();
            let result = serde_json::to_vec(&saved)
                .map_err(std::io::Error::other)
                .and_then(|bytes| nekko_js::fs::atomic_write(path, &bytes, nekko_js::fs::AtomicWrite::PRIVATE));
            if let Err(err) = result {
                eprintln!("nekkod: could not save Claude usage snapshot: {err}");
            }
        }
    }

    pub fn plan_usage(&self, provider_id: &str, account: Option<&str>) -> Option<serde_json::Value> {
        let now = nekko_oauth::now_ms() as f64;
        lock(&self.plan_usage)
            .get(provider_id)
            .filter(|entry| entry.account.as_deref() == account)
            .map(|entry| nekko_usage::roll_over_reset_windows(&entry.limits, now))
    }

    /// A chat's Claude Code now runs `n` background tasks, `watchers` among them.
    pub fn note_background(&self, session_id: &str, n: usize, watchers: &[nekko_harness::Watcher]) {
        fn put<T>(all: &Mutex<HashMap<String, T>>, id: &str, value: Option<T>) {
            let mut all = lock(all);
            match value {
                Some(value) => all.insert(id.to_string(), value),
                None => all.remove(id),
            };
        }
        put(&self.background, session_id, (n > 0).then_some(n));
        put(&self.watchers, session_id, (!watchers.is_empty()).then(|| watchers.to_vec()));
    }

    /// The chat's child as launched. A private chat's is not noted: nothing of it is kept.
    pub fn note_child(&self, session_id: &str, child: &Session) {
        let mut all = lock(&self.children);
        match child.pid().filter(|_| !child.spec.private) {
            Some(pid) => all.insert(session_id.to_string(), (pid, child.commands.clone())),
            None => all.remove(session_id),
        };
    }

    /// The chats whose Claude Code runs something in the background now.
    pub fn running_background(&self) -> Vec<crate::kept_commands::Running> {
        let (children, watchers) = (lock(&self.children), lock(&self.watchers));
        let all = children.iter().map(|(id, child)| crate::kept_commands::Running {
            session_id: id.clone(),
            #[cfg(unix)]
            pid: child.0,
            commands: lock(&child.1).clone(),
            monitors: watchers.get(id).cloned().unwrap_or_default(),
        });
        all.filter(|r| !r.commands.is_empty() || !r.monitors.is_empty()).collect()
    }

    pub fn add_subagent(&self, parent: &str, call_id: &str, run: crate::subagents::Run) {
        lock(&self.subagents).entry(parent.to_string()).or_default().insert(call_id.to_string(), run);
    }

    pub fn with_subagent<T>(
        &self,
        parent: &str,
        call_id: &str,
        f: impl FnOnce(&mut crate::subagents::Run) -> T,
    ) -> Option<T> {
        let mut all = lock(&self.subagents);
        let runs = all.get_mut(parent)?;
        if runs.contains_key(call_id) {
            return runs.get_mut(call_id).map(f);
        }
        // A woken sub-agent's lines still carry the `Agent` call that first started it.
        runs.values_mut().find(|run| run.spawn_call.as_deref() == Some(call_id)).map(f)
    }

    pub fn remove_subagent(&self, parent: &str, call_id: &str) -> Option<crate::subagents::Run> {
        let mut all = lock(&self.subagents);
        let runs = all.get_mut(parent)?;
        let run = runs.remove(call_id);
        if runs.is_empty() {
            all.remove(parent);
        }
        run
    }

    /// The calls of a chat's running sub-agents, those that run in the background only if asked.
    pub fn open_subagents(&self, parent: &str, background_too: bool) -> Vec<String> {
        let all = lock(&self.subagents);
        let runs = all.get(parent).into_iter().flatten();
        runs.filter(|(_, run)| background_too || !run.background).map(|(id, _)| id.clone()).collect()
    }

    /// The child chats of every running sub-agent, for `chat:running`.
    pub fn running_subagents(&self) -> Vec<String> {
        lock(&self.subagents).values().flatten().map(|(_, run)| run.chat_id()).collect()
    }

    /// `claude:backgroundTasks`: how many background tasks each chat's Claude
    /// Code runs, for the chats that run any.
    pub fn background_tasks(&self) -> serde_json::Value {
        serde_json::json!(*lock(&self.background))
    }

    /// How many background watchers each chat's Claude Code runs, for the
    /// chats that run any.
    pub fn background_watchers(&self) -> HashMap<String, usize> {
        lock(&self.watchers).iter().map(|(id, all)| (id.clone(), all.len())).collect()
    }

    /// Whether `id` is a background watcher the chat's Claude Code still runs.
    pub fn has_background_watcher(&self, session_id: &str, id: &str) -> bool {
        lock(&self.watchers).get(session_id).is_some_and(|all| all.iter().any(|w| w.id == id))
    }

    /// The chat's background watchers as `session:watches` lists them, after
    /// the durable ones. They wake the chat when they end, so they have no
    /// deadline, and go with the Claude Code child.
    pub fn background_watcher_views(&self, session_id: &str) -> Vec<serde_json::Value> {
        let all = lock(&self.watchers);
        let views = all.get(session_id).into_iter().flatten().map(|w| {
            serde_json::json!({
                "id": w.id, "kind": "background", "name": w.name, "status": "active", "startedAt": w.started_at,
                "deadlineAt": 0, "nextPollAt": 0, "pending": false, "failures": 0,
            })
        });
        views.collect()
    }

    /// The chat's slot (made on first use).
    #[cfg(test)]
    pub fn slot(&self, session_id: &str) -> Arc<tokio::sync::Mutex<Slot>> {
        self.entry(session_id).0
    }

    fn entry(&self, session_id: &str) -> SlotEntry {
        lock(&self.slots).entry(session_id.to_string()).or_default().clone()
    }

    /// The chat's child for a turn, once the turn before it is over; the
    /// idle watch lets go of it at once.
    pub async fn take(&self, session_id: &str) -> OwnedMutexGuard<Slot> {
        let (slot, want) = self.entry(session_id);
        let _waiting = Waiting::new(want);
        slot.lock_owned().await
    }

    /// End a chat's child (the chat was deleted or archived, or the daemon is stopping).
    pub async fn close(&self, session_id: &str) {
        let entry = lock(&self.slots).remove(session_id);
        if let Some((slot, want)) = entry {
            let _waiting = Waiting::new(want);
            slot.lock().await.session = None;
        }
        self.forget(session_id);
    }

    /// Watch the chat's child between turns, holding it until Claude Code
    /// prints something that starts work of its own ([`Idle::Woke`]: the line
    /// stays for the turn that reads it), a turn asks for it, or it is gone.
    /// Bookkeeping lines ([`nekko_harness::is_passive`]) are dropped. The
    /// watch also ends a child idle for [`IDLE_REAP`] unless it [`must_stay`],
    /// as the reaper does (it skips a watched slot).
    pub async fn idle(&self, session_id: &str) -> Idle {
        let Some((slot, want)) = lock(&self.slots).get(session_id).cloned() else { return Idle::Gone };
        let mut tick = tokio::time::interval(REAP_EVERY);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        tick.tick().await;
        enum Next {
            Yield,
            Line(bool),
            Tick,
        }
        loop {
            let notified = want.notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if want.waiting.load(Ordering::SeqCst) > 0 {
                return Idle::Yielded;
            }
            let mut s = tokio::select! {
                s = slot.clone().lock_owned() => s,
                _ = &mut notified => return Idle::Yielded,
            };
            let Slot { session, idle_usage, .. } = &mut *s;
            let Some(child) = session.as_mut() else { return Idle::Gone };
            let next = tokio::select! {
                biased;
                _ = &mut notified => Next::Yield,
                open = child.readable() => Next::Line(open),
                _ = tick.tick() => Next::Tick,
            };
            match next {
                Next::Yield => return Idle::Yielded,
                Next::Line(false) => return Idle::Gone,
                Next::Line(true)
                    if child.skip_passive(|event| {
                        if let Some(report) = idle_usage.as_ref() {
                            report(event);
                        }
                    }) => {}
                Next::Line(true) => return Idle::Woke,
                Next::Tick => {
                    let idle = s.last_used.is_none_or(|t| t.elapsed() >= IDLE_REAP);
                    if idle && !s.session.as_ref().is_some_and(must_stay) {
                        s.session = None;
                        return Idle::Gone;
                    }
                }
            }
        }
    }

    /// Where the bridge comes from (startup).
    pub fn configure(&self, setup: BridgeSetup) {
        let _ = self.bridge.set(setup);
    }

    /// Whether the tool bridge can be started (the nekko-agent CLI was found).
    pub fn bridge_available(&self) -> bool {
        self.bridge.get().is_some_and(|b| b.command.is_some())
    }

    /// The chat's next launch offers no Nekko tools: no bridge, no token.
    pub fn drop_bridge(&self, session_id: &str) {
        self.forget(session_id);
    }

    /// A fresh tool bridge for the chat's next launch: its token, and the
    /// `--mcp-config` file that starts `nekko-agent mcp --bridge` with it.
    #[cfg(test)]
    pub fn prepare_bridge(&self, session_id: &str, roots: &[PathBuf]) -> Result<PathBuf, String> {
        self.prepare_bridge_with(session_id, "p_personal", roots, &[])
    }

    /// [`Harness::prepare_bridge`], with the Nekko tools the bridge offers.
    pub fn prepare_bridge_with(
        &self,
        session_id: &str,
        profile: &str,
        roots: &[PathBuf],
        tools: &[String],
    ) -> Result<PathBuf, String> {
        const UNAVAILABLE: &str =
            "Nekko's tool bridge is not available (the nekko-agent CLI was not found), so Claude Code was not started.";
        let setup = self.bridge.get().ok_or(UNAVAILABLE)?;
        let command = setup.command.as_ref().ok_or(UNAVAILABLE)?;
        self.forget(session_id);
        let token = new_token();
        let file = setup.dir.join(format!("{session_id}.mcp.json"));
        // The file holds the token: owner-only (0600), written atomically.
        nekko_settings::write_json_atomic(&file, &command.mcp_config_with(&setup.wire_url, &token, tools))
            .map_err(|e| format!("Could not write the tool bridge's config: {e}"))?;
        lock(&self.bridges).insert(
            token,
            BridgeEntry {
                session_id: session_id.into(),
                profile: profile.into(),
                roots: roots.to_vec(),
                tools: tools.to_vec(),
            },
        );
        Ok(file)
    }

    /// The Nekko tools the chat's current bridge offers; `None` with no bridge.
    pub fn bridge_tools(&self, session_id: &str) -> Option<Vec<String>> {
        lock(&self.bridges).values().find(|e| e.session_id == session_id).map(|e| e.tools.clone())
    }

    /// Which chat a bridge token answers for.
    pub fn bridge_session(&self, token: &str) -> Option<BridgeEntry> {
        lock(&self.bridges).iter().find(|(t, _)| crate::wire::token_eq(t, token)).map(|(_, e)| e.clone())
    }

    /// Drop a chat's bridge tokens and config file.
    fn forget(&self, session_id: &str) {
        lock(&self.bridges).retain(|_, e| e.session_id != session_id);
        if let Some(setup) = self.bridge.get() {
            let _ = std::fs::remove_file(setup.dir.join(format!("{session_id}.mcp.json")));
        }
    }

    /// End every child idle longer than `max_idle` unless it [`must_stay`]. A
    /// slot in a turn (or watched) is locked and skipped.
    pub fn reap(&self, max_idle: Duration) -> usize {
        let now = Instant::now();
        let slots: Vec<(String, Arc<tokio::sync::Mutex<Slot>>)> =
            lock(&self.slots).iter().map(|(k, (v, _))| (k.clone(), v.clone())).collect();
        let mut reaped = 0;
        for (id, slot) in slots {
            let Ok(mut s) = slot.try_lock() else { continue };
            let idle = s.last_used.is_none_or(|t| now.duration_since(t) >= max_idle);
            let busy = s.session.as_ref().is_some_and(must_stay);
            if s.session.is_some() && idle && !busy {
                s.session = None;
                reaped += 1;
            }
            if s.session.is_none() {
                drop(s);
                lock(&self.slots).remove(&id);
                self.forget(&id);
            }
        }
        reaped
    }

    /// Reap idle children every minute, for the daemon's life.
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

// ---- Permission decisions, and the tool bridge ----
//
// Claude Code sends each permission prompt on the child's stream
// (`--permission-prompt-tool stdio`); the turn decides it by the chat's mode
// ([`decide`]) and, when it needs a person, it waits in Nekko's approvals like
// any other tool call.
//
// Nekko's own tools (the watch, naming, pictures) reach Claude Code through
// an MCP stdio server (`nekko-agent mcp --bridge`, its token in
// [`BRIDGE_TOKEN_ENV`], never in argv where any local user could list it)
// that nekkod lists in a per-chat, owner-only `--mcp-config`, only when it
// offers the chat any. Each call comes back over the loopback wire
// (`POST /harness/tool`, authenticated by that chat's bridge token, never the
// daemon's own). Until 2026-12 the bridge also carried permission prompts
// (`mcp__nekko_bridge__approve`), which started a bridge for every chat.

/// The tool bridge's MCP server name.
pub const BRIDGE_SERVER: &str = "nekko_bridge";
/// The environment variable the bridge server reads its token from.
pub const BRIDGE_TOKEN_ENV: &str = "NEKKO_BRIDGE_TOKEN";

/// How the daemon starts `nekko-agent mcp --bridge`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BridgeCommand {
    pub command: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
}

impl BridgeCommand {
    /// The app's own CLI, run by its Electron binary as Node (no Node install needed).
    pub fn electron(exe: &str, cli: &str) -> Self {
        Self { command: exe.into(), args: vec![cli.into()], env: vec![("ELECTRON_RUN_AS_NODE".into(), "1".into())] }
    }

    /// A `nekko-agent` launcher on PATH. A Windows `.cmd` needs `cmd /c`.
    pub fn launcher(path: &str) -> Self {
        if cfg!(windows) && path.to_ascii_lowercase().ends_with(".cmd") {
            return Self { command: "cmd".into(), args: vec!["/c".into(), path.into()], env: Vec::new() };
        }
        Self { command: path.into(), args: Vec::new(), env: Vec::new() }
    }

    /// The chat's `--mcp-config` document.
    #[cfg(test)]
    pub fn mcp_config(&self, wire_url: &str, token: &str) -> serde_json::Value {
        self.mcp_config_with(wire_url, token, &[])
    }

    /// The `--mcp-config` document, with the Nekko tools the bridge lists
    /// (`--tools a,b`).
    pub fn mcp_config_with(&self, wire_url: &str, token: &str, tools: &[String]) -> serde_json::Value {
        let mut args = self.args.clone();
        args.extend(["mcp".into(), "--bridge".into(), "--url".into(), wire_url.into()]);
        if !tools.is_empty() {
            args.extend(["--tools".into(), tools.join(",")]);
        }
        let mut env: serde_json::Map<String, serde_json::Value> =
            self.env.iter().map(|(k, v)| (k.clone(), serde_json::json!(v))).collect();
        env.insert(BRIDGE_TOKEN_ENV.into(), serde_json::json!(token));
        serde_json::json!({
            "mcpServers": {
                BRIDGE_SERVER: { "type": "stdio", "command": self.command, "args": args, "env": env }
            }
        })
    }
}

/// What the bridge does with one permission prompt.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    Allow,
    /// Put it in front of the user. `folders` are the paths outside the
    /// chat's folders it reaches: approving the prompt grants them for the chat.
    Ask {
        reason: String,
        severity: &'static str,
        folders: Vec<String>,
    },
    Deny(String),
}

fn severity(s: nekko_tools::Severity) -> &'static str {
    match s {
        nekko_tools::Severity::Low => "low",
        nekko_tools::Severity::Medium => "medium",
        nekko_tools::Severity::High => "high",
    }
}

pub(crate) const SHELL_TOOLS: &[&str] = &["Bash", "PowerShell"];
const EDIT_TOOLS: &[&str] = &["Edit", "MultiEdit", "Write", "NotebookEdit"];
/// Claude Code's tools that only read the path they name.
const READ_TOOLS: &[&str] = &["Read", "Glob", "Grep", "LS", "NotebookRead"];

/// Whether `path` is inside one of the chat's folders (relative paths are
/// the first folder's). Case-insensitive on Windows, as its paths are. Both
/// where the path is written and where it really is (links followed) must
/// be inside: a link in a folder may point anywhere.
pub fn inside(path: &str, roots: &[PathBuf]) -> bool {
    let Some(first) = roots.first() else { return false };
    // Git Bash writes `/c/Users/...` for `C:\Users\...`.
    let path = nekko_tools::drive_path(path);
    let p = std::path::Path::new(&path);
    let full = if p.is_absolute() { p.to_path_buf() } else { first.join(p) };
    if !lexically_inside(&full, roots) {
        return false;
    }
    let real = PathBuf::from(nekko_tools::real_location(&full.to_string_lossy()));
    let real_roots: Vec<PathBuf> =
        roots.iter().map(|r| PathBuf::from(nekko_tools::real_location(&r.to_string_lossy()))).collect();
    lexically_inside(&real, &real_roots)
}

/// The path an approval of a prompt about `path` grants: absolute as it was
/// given, else as the first folder resolves it.
pub fn folder_of(path: &str, roots: &[PathBuf]) -> String {
    let path = nekko_tools::drive_path(path);
    let p = std::path::Path::new(&path);
    match roots.first() {
        Some(first) if !p.is_absolute() => first.join(p).to_string_lossy().into_owned(),
        _ => path,
    }
}

fn lexically_inside(full: &std::path::Path, roots: &[PathBuf]) -> bool {
    let norm = |p: &std::path::Path| -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for c in p.components() {
            match c {
                std::path::Component::CurDir => {}
                std::path::Component::ParentDir => {
                    out.pop();
                }
                c => {
                    let s = c.as_os_str().to_string_lossy().replace('\\', "/");
                    out.push(if cfg!(windows) { s.to_lowercase() } else { s });
                }
            }
        }
        out
    };
    let full = norm(full);
    roots.iter().any(|r| {
        let r = norm(r);
        full.len() >= r.len() && full[..r.len()] == r[..]
    })
}

/// Decide a permission prompt by the chat's Nekko mode:
///
/// - **ask**: every prompt goes to the user.
/// - **guardrails**: shell commands made only of known read-only commands
///   (or ones a user `allow` rule covers) run; edits and reads inside the
///   chat's folders run; everything else asks (decision 0010).
/// - **yolo**: everything runs, as in a Nekko engine chat (decision 0113).
/// - **plan**: everything asks.
///
/// A rule whose action is `deny` blocks in every mode.
#[cfg(test)]
pub fn decide(
    mode: &str,
    tool: &str,
    input: &serde_json::Value,
    rules: &[nekko_tools::GuardrailRule],
    roots: &[PathBuf],
) -> Decision {
    decide_as("Claude Code", mode, tool, input, rules, roots)
}

/// [`decide`] for another external agent: `subject` is how its prompts name it
/// ("OpenCode wants to run a command."). An agent app's calls are classified
/// as the Claude Code tool they stand for (`Bash`, `Edit`).
pub fn decide_as(
    subject: &str,
    mode: &str,
    tool: &str,
    input: &serde_json::Value,
    rules: &[nekko_tools::GuardrailRule],
    roots: &[PathBuf],
) -> Decision {
    decide_in(subject, mode, tool, input, rules, roots, false)
}

/// [`decide_as`] for a chat whose folder boundary may be off: `open` is
/// "Allow all this session" for the chat, so paths outside its folders run
/// without asking, as they do in a Nekko engine chat that allows all.
/// `roots` include the paths the user approved for the chat.
pub fn decide_in(
    subject: &str,
    mode: &str,
    tool: &str,
    input: &serde_json::Value,
    rules: &[nekko_tools::GuardrailRule],
    roots: &[PathBuf],
    open: bool,
) -> Decision {
    use nekko_tools::Action;
    let ask = |reason: String, sev: &'static str| Decision::Ask { reason, severity: sev, folders: Vec::new() };
    // Nekko's own watch: it only schedules a wake-up of this chat and grants
    // nothing, so it runs without asking, as `agent_watch` does in a Nekko
    // engine chat. Whether it may run at all is the Claude policy's call,
    // checked when the call reaches nekkod (`/harness/tool`).
    if tool == BRIDGE_WATCH_TOOL {
        return Decision::Allow;
    }
    // It asks the person itself, in every mode.
    if tool == "mcp__nekko_bridge__request_system_permission" {
        return Decision::Allow;
    }
    // Reserving a simulator: as in a Nekko engine chat, only the modes that ask
    // about every command ask about this.
    if tool == "mcp__nekko_bridge__simulator" && matches!(mode, "guardrails" | "yolo") {
        return Decision::Allow;
    }
    // The picture tools: a local model, nothing sent, nothing written into the
    // project (the picture is kept in Nekko's data folder), pictures to edit
    // read only from the chat's folders. As in a Nekko engine chat, they ask nothing.
    if BRIDGE_MEDIA_TOOLS.contains(&tool) || tool == BRIDGE_VIDEO_TOOL {
        return Decision::Allow;
    }
    if SHELL_TOOLS.contains(&tool) {
        let command = input.get("command").and_then(serde_json::Value::as_str).unwrap_or_default();
        // Claude Code's Bash tool runs bash (Git Bash on Windows).
        let dialect = if tool == "PowerShell" { nekko_tools::Dialect::PowerShell } else { nekko_tools::Dialect::Posix };
        // Claude Code's shell keeps its own working directory, which Nekko
        // cannot see: only absolute paths count as inside a delete root.
        let folders: Vec<String> = roots.iter().map(|r| r.to_string_lossy().into_owned()).collect();
        let app = Some(crate::cli_install::cli_link_dir().to_string_lossy().into_owned());
        let scope = nekko_tools::DeleteScope {
            cwd: None,
            roots: nekko_tools::delete_roots(folders.iter().map(String::as_str), app.as_deref()),
            home: None,
        };
        let d = nekko_tools::classify_command_scoped(command, rules, dialect, &scope);
        let why = d
            .matches
            .iter()
            .find(|m| m.action == d.action && m.rule_id != nekko_tools::NOT_READ_ONLY)
            .map(|m| m.label.clone());
        if d.action == Action::Deny {
            return Decision::Deny(format!("Blocked by a guardrail rule ({}).", why.unwrap_or_else(|| "deny".into())));
        }
        // A command that names a path outside the chat's folders (an absolute
        // path, `~`, `..`) asks, even when it only reads: the chat reaches its
        // own folders and nothing else unless the user allows it. YOLO
        // ("No restrictions") has no folder boundary, so it never asks here.
        let cwd = folders.first().cloned().unwrap_or_default();
        let outside: Vec<String> = if open || mode == "yolo" {
            Vec::new()
        } else {
            nekko_tools::command_paths_in(command, &cwd, dialect).into_iter().filter(|p| !inside(p, roots)).collect()
        };
        if !outside.is_empty() {
            return Decision::Ask {
                reason: format!("{subject} wants to reach {} outside this chat's folders.", outside.join(", ")),
                severity: "high",
                folders: outside,
            };
        }
        let reason = why.unwrap_or_else(|| format!("{subject} wants to run a command."));
        let sev = severity(d.severity);
        return match mode {
            "guardrails" if d.action == Action::Allow => Decision::Allow,
            "yolo" => Decision::Allow,
            _ => ask(reason, if d.action == Action::Allow { "medium" } else { sev }),
        };
    }
    if EDIT_TOOLS.contains(&tool) {
        let path = ["file_path", "notebook_path", "path"]
            .iter()
            .find_map(|k| input.get(*k).and_then(serde_json::Value::as_str))
            .unwrap_or_default();
        let ours = open || (!path.is_empty() && inside(path, roots));
        // Git config can name programs a later auto-allowed `git status` runs (decision 0010),
        // and hooks, tasks and shell profiles run on their own.
        let later = if path.is_empty() {
            None
        } else {
            let path = nekko_tools::drive_path(path);
            let p = std::path::Path::new(&path);
            let full = if p.is_absolute() || roots.is_empty() { p.to_path_buf() } else { roots[0].join(p) };
            nekko_tools::gitguard::runs_later(&full.to_string_lossy())
        };
        return match mode {
            // YOLO has no folder boundary: outside paths run too, as on HEAD.
            "yolo" => Decision::Allow,
            "guardrails" if ours => match later {
                Some(why) => ask(format!("{subject} wants to change {path}: {why}."), "high"),
                None => Decision::Allow,
            },
            _ if !ours => Decision::Ask {
                reason: format!("{subject} wants to change a file outside this chat's folders: {path}"),
                severity: "high",
                folders: vec![folder_of(path, roots)],
            },
            _ => ask(format!("{subject} wants to change {path}."), "medium"),
        };
    }
    // Reading tools (Read, Glob, Grep, LS, ...) on a path outside the chat's
    // folders ask in every mode but YOLO, which has no folder boundary.
    let path =
        ["file_path", "notebook_path", "path"].iter().find_map(|k| input.get(*k).and_then(serde_json::Value::as_str));
    if let Some(path) = path.filter(|p| !p.is_empty())
        && !open
        && mode != "yolo"
        && !inside(path, roots)
    {
        return Decision::Ask {
            reason: format!("{subject} wants to read {path}, outside this chat's folders."),
            severity: "high",
            folders: vec![folder_of(path, roots)],
        };
    }
    // A read inside the chat's folders runs without asking, as Claude Code's
    // own reads in its working directories do. It asks Nekko about one only
    // for a folder added mid-chat, before its next launch passes `--add-dir`.
    let reads_inside = READ_TOOLS.contains(&tool) && (open || path.is_some_and(|p| !p.is_empty() && inside(p, roots)));
    // Only guardrails lets reads inside the folders run; plan asks for everything.
    match mode {
        "yolo" => Decision::Allow,
        "guardrails" if reads_inside => Decision::Allow,
        _ => ask(format!("{subject} wants to use {tool}."), "medium"),
    }
}

/// The input a prompt Nekko allowed without asking runs with: a shell command
/// gets `--no-ext-diff --no-textconv` on its git diff, log and show, so it
/// cannot run a diff or textconv program named in repository configuration.
pub fn auto_run_input(tool: &str, input: &serde_json::Value) -> serde_json::Value {
    let mut out = input.clone();
    if !SHELL_TOOLS.contains(&tool) {
        return out;
    }
    let dialect = if tool == "PowerShell" { nekko_tools::Dialect::PowerShell } else { nekko_tools::Dialect::Posix };
    if let Some(command) = input.get("command").and_then(serde_json::Value::as_str) {
        let hardened = nekko_tools::gitguard::harden_git_command(command, dialect);
        if hardened != command {
            out["command"] = serde_json::Value::String(hardened);
        }
    }
    out
}

/// `nekko-agent` on PATH: the launcher the app installs, or the npm package.
pub fn cli_on_path() -> Option<PathBuf> {
    let names: &[&str] = if cfg!(windows) { &["nekko-agent.cmd", "nekko-agent.exe"] } else { &["nekko-agent"] };
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).flat_map(|d| names.iter().map(move |n| d.join(n))).find(|p| p.is_file())
}

/// A fresh bridge token: 32 random bytes, hex.
pub fn new_token() -> String {
    let mut b = [0u8; 32];
    let _ = getrandom::fill(&mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn wanted() -> Wanted {
        Wanted {
            cwd: "C:/w".into(),
            add_dirs: vec![],
            model: Some("opus".into()),
            effort: None,
            permission_mode: PermissionMode::Default,
            config_dir: None,
            subagent_model: None,
            private: false,
            own_settings_only: false,
            chat_env: vec![],
            system_note: None,
        }
    }

    #[test]
    fn a_folder_whose_settings_changed_relaunches() {
        let mut w = wanted();
        let spec = w.launch(ClaudeBin { path: "claude".into(), version: "2.1.284".into() }, None);
        assert!(!spec.own_settings_only);
        w.own_settings_only = true;
        assert!(!w.matches(&spec));
        assert!(w.live_switch(&spec).is_none(), "only a launch can change it");
        assert!(w.launch(ClaudeBin { path: "claude".into(), version: "2.1.284".into() }, None).own_settings_only);
    }

    #[test]
    fn the_system_note_rides_on_the_launch_and_a_change_relaunches() {
        let mut w = wanted();
        w.system_note = Some("note".into());
        let spec = w.launch(ClaudeBin { path: "claude".into(), version: "2.1.284".into() }, None);
        assert_eq!(spec.append_system_prompt.as_deref(), Some("note"));
        assert!(w.matches(&spec));
        let mut off = w.clone();
        off.system_note = None;
        assert!(!off.matches(&spec), "the policy turned the note off");
        assert!(off.live_switch(&spec).is_none(), "only a launch can change it");
        // A private child keeps its conversation rather than relaunch for it.
        let mut private = w.clone();
        private.private = true;
        let kept = private.launch(ClaudeBin { path: "claude".into(), version: "2.1.284".into() }, None);
        off.private = true;
        assert!(off.matches(&kept));
    }

    #[test]
    fn an_incognito_chats_child_is_private_and_kept() {
        let normal = wanted();
        let mut incognito = wanted();
        incognito.private = true;
        // Turned on: the saving child is replaced, whatever else matches.
        let saving = normal.launch(bin(), Some("abc"));
        assert!(!incognito.matches(&saving));
        assert_eq!(incognito.live_switch(&saving), None);
        let private = incognito.launch(bin(), Some("abc"));
        assert!(private.private && incognito.matches(&private));
        // Turned off: the child that holds the conversation stays.
        assert!(normal.matches(&private));
        // A new effort, model and sub-agent model apply without a relaunch.
        incognito.effort = Some("high".into());
        incognito.model = Some("sonnet".into());
        incognito.subagent_model = Some("haiku".into());
        assert_eq!(
            incognito.live_switch(&private),
            Some(LiveSwitch { model: Some(Some("sonnet".into())), mode: None, effort: Some(Some("high".into())) })
        );
        // Another folder still needs a relaunch.
        incognito.cwd = "C:/other".into();
        assert_eq!(incognito.live_switch(&private), None);
    }

    #[test]
    fn the_subagent_model_rides_in_the_env_and_relaunches_on_change() {
        let mut w = wanted();
        w.subagent_model = Some("sonnet".into());
        let spec = w.launch(bin(), None);
        assert!(spec.env.contains(&(SUBAGENT_MODEL_ENV.to_string(), Some("sonnet".to_string()))));
        assert!(w.matches(&spec));
        let mut changed = w.clone();
        changed.subagent_model = None;
        assert!(!changed.matches(&spec), "a changed preference starts a new child");
        assert!(changed.matches(&changed.launch(bin(), None)));
    }

    fn bin() -> ClaudeBin {
        ClaudeBin { path: "claude".into(), version: "2.1.284".into() }
    }

    fn roots() -> Vec<PathBuf> {
        vec![PathBuf::from(if cfg!(windows) { r"C:\work\repo" } else { "/work/repo" })]
    }

    fn abs(rel: &str) -> String {
        roots()[0].join(rel).to_string_lossy().into_owned()
    }

    fn d(mode: &str, tool: &str, input: serde_json::Value) -> Decision {
        decide(mode, tool, &input, &nekko_tools::default_guardrails(), &roots())
    }

    fn asks(x: &Decision) -> bool {
        matches!(x, Decision::Ask { .. })
    }

    #[test]
    fn a_read_inside_the_folders_runs_only_in_guardrails() {
        // Claude Code's own reads of the chat's folders: guardrails runs them, plan and ask still ask.
        let read = |mode: &str| d(mode, "Read", serde_json::json!({ "file_path": abs("src/main.rs") }));
        assert_eq!(read("guardrails"), Decision::Allow);
        assert!(asks(&read("plan")), "plan asks for a read");
        assert!(asks(&read("ask")), "ask asks for a read");
        assert_eq!(read("yolo"), Decision::Allow);
    }

    #[test]
    fn paths_outside_the_chats_folders_ask_in_every_mode_but_yolo() {
        let outside = if cfg!(windows) { r"C:\Users\someone\.nekko" } else { "/home/someone/.nekko" };
        for mode in ["ask", "guardrails", "plan"] {
            for command in [format!("ls {outside}"), "ls ..".into(), "cat ~/notes.txt".into()] {
                let x = d(mode, "Bash", serde_json::json!({ "command": command }));
                assert!(asks(&x), "{mode} {command}: {x:?}");
            }
            let read = d(mode, "Read", serde_json::json!({ "file_path": format!("{outside}/settings.json") }));
            assert!(asks(&read), "{mode} Read: {read:?}");
            let edit = d(mode, "Edit", serde_json::json!({ "file_path": format!("{outside}/settings.json") }));
            assert!(asks(&edit), "{mode} Edit: {edit:?}");
        }
        // YOLO ("No restrictions") has no folder boundary: nothing asks.
        for command in [format!("ls {outside}"), "ls ..".into(), "cat ~/notes.txt".into()] {
            let x = d("yolo", "Bash", serde_json::json!({ "command": command }));
            assert_eq!(x, Decision::Allow, "yolo {command}");
        }
        let read = d("yolo", "Read", serde_json::json!({ "file_path": format!("{outside}/settings.json") }));
        assert_eq!(read, Decision::Allow, "yolo Read");
        let edit = d("yolo", "Edit", serde_json::json!({ "file_path": format!("{outside}/settings.json") }));
        assert_eq!(edit, Decision::Allow, "yolo Edit");
        // Inside the chat's folders nothing changes.
        assert_eq!(
            d("guardrails", "Bash", serde_json::json!({ "command": format!("ls {}", abs("src")) })),
            Decision::Allow
        );
        assert_eq!(d("yolo", "Read", serde_json::json!({ "file_path": abs("src/main.rs") })), Decision::Allow);
        assert_eq!(d("yolo", "Edit", serde_json::json!({ "file_path": abs("src/main.rs") })), Decision::Allow);
    }

    /// Data the commands read, escape sequences and a pattern are not paths:
    /// these run in guardrails and YOLO without a prompt.
    #[test]
    fn data_arguments_and_escapes_do_not_ask() {
        let commands = [
            r"tr -cd '\r'",
            r"sed 's/\//x/' f",
            "grep -n '/api/' src",
            "printf '%s\\n' x",
            r#"echo "a\tb""#,
            "gh api /repos/o/r",
            "git log --format='%H'",
        ];
        for mode in ["guardrails", "yolo"] {
            for command in commands {
                let x = d(mode, "Bash", serde_json::json!({ "command": command }));
                assert!(!asks(&x), "{mode} {command}: {x:?}");
            }
        }
        // The report's own loop: no folder prompt in any mode. Guardrails still
        // asks about its `$(...)` and loop words, which are not paths.
        let report =
            r#"for f in crates/a.rs crates/b.rs; do echo "$f HEAD cr=$(git show HEAD:$f | tr -cd '\r' | wc -c)"; done"#;
        for mode in ["guardrails", "yolo"] {
            match d(mode, "Bash", serde_json::json!({ "command": report })) {
                Decision::Allow => {}
                Decision::Ask { folders, .. } => assert!(folders.is_empty(), "{mode}: {folders:?}"),
                other => panic!("{mode}: {other:?}"),
            }
        }
        assert_eq!(d("yolo", "Bash", serde_json::json!({ "command": report })), Decision::Allow);
    }

    /// Paths the shell could reach outside the chat's folders still ask in
    /// guardrails, and the prompt carries the folder to approve. YOLO runs them.
    #[test]
    fn real_outside_paths_still_ask_in_guardrails_but_not_yolo() {
        let mut commands = vec!["cat ~/notes.txt", "ls ..", "ls /", "sed -n 1p /etc/passwd", "cat /etc/passwd"];
        commands.push("ls /c/Users/x/other");
        if cfg!(windows) {
            commands.extend([r"ls C:\Users\someone\.nekko", r"grep foo C:\Users\someone\x.txt"]);
        }
        for command in &commands {
            let x = d("guardrails", "Bash", serde_json::json!({ "command": command }));
            assert!(matches!(&x, Decision::Ask { folders, .. } if !folders.is_empty()), "guardrails {command}: {x:?}");
            let y = d("yolo", "Bash", serde_json::json!({ "command": command }));
            assert_eq!(y, Decision::Allow, "yolo {command}");
        }
        let outside = if cfg!(windows) { r"C:\Users\someone\.nekko" } else { "/home/someone/.nekko" };
        let file = format!("{outside}/settings.json");
        match d("guardrails", "Read", serde_json::json!({ "file_path": file })) {
            Decision::Ask { folders, .. } => assert_eq!(folders, vec![file.clone()]),
            other => panic!("{other:?}"),
        }
        assert_eq!(d("yolo", "Read", serde_json::json!({ "file_path": file })), Decision::Allow);
    }

    /// "Allow all this session" switches the boundary off for the chat (every
    /// mode but ask), and a path the user approved joins the chat's folders.
    #[test]
    fn an_open_boundary_and_granted_paths_stop_outside_prompts() {
        let outside = if cfg!(windows) { r"C:\Users\someone\.nekko" } else { "/home/someone/.nekko" };
        let rules = nekko_tools::default_guardrails();
        let file = serde_json::json!({ "file_path": format!("{outside}/settings.json") });
        let open = |mode: &str, tool: &str, input: &serde_json::Value, roots: &[PathBuf]| {
            decide_in("Claude Code", mode, tool, input, &rules, roots, true)
        };
        for mode in ["guardrails", "yolo"] {
            assert_eq!(open(mode, "Read", &file, &roots()), Decision::Allow, "{mode} Read");
            assert_eq!(open(mode, "Edit", &file, &roots()), Decision::Allow, "{mode} Edit");
            let ls = serde_json::json!({ "command": format!("ls {outside}") });
            assert_eq!(open(mode, "Bash", &ls, &roots()), Decision::Allow, "{mode} Bash");
        }
        assert!(asks(&open("ask", "Read", &file, &roots())), "ask mode still asks about everything");
        // A granted folder is a folder of the chat: no prompt inside it.
        let mut granted = roots();
        granted.push(PathBuf::from(outside));
        assert_eq!(decide("guardrails", "Read", &file, &rules, &granted), Decision::Allow);
        assert_eq!(decide("yolo", "Read", &file, &rules, &granted), Decision::Allow);
        assert!(asks(&decide("guardrails", "Read", &file, &rules, &roots())));
        assert_eq!(decide("yolo", "Read", &file, &rules, &roots()), Decision::Allow);
    }

    #[test]
    fn deletes_that_could_wipe_a_drive_are_refused_and_worktree_deletes_run() {
        for mode in ["ask", "guardrails", "yolo", "plan"] {
            for command in ["rm -rf /", "rm -rf ~", "rm -rf \"$HOME\"", "rm -rf"] {
                let x = d(mode, "Bash", serde_json::json!({ "command": command }));
                assert!(matches!(x, Decision::Deny(_)), "{mode} {command:?}: {x:?}");
            }
        }
        let input = serde_json::json!({ "command": "Remove-Item $p -Recurse -Force" });
        let denial = d("guardrails", "PowerShell", input);
        assert!(matches!(denial, Decision::Deny(reason) if reason.contains("starts with a variable")));
        // A chat folder in a Nekko chat worktree: an absolute path inside it runs.
        let dir = std::env::temp_dir().join(format!("nekkod-harness-delete-{}", std::process::id()));
        let wt = dir.join("repo").join(".git").join("nekko-worktrees").join("brisk-amber-otter");
        std::fs::create_dir_all(wt.join("build")).unwrap();
        std::fs::write(wt.join(".git"), "gitdir: x\n").unwrap();
        let wt = PathBuf::from(nekko_tools::real_location(&wt.to_string_lossy()));
        let rules = nekko_tools::default_guardrails();
        let bash = |mode: &str, command: String| {
            decide(mode, "Bash", &serde_json::json!({ "command": command }), &rules, std::slice::from_ref(&wt))
        };
        // As typed into Bash: a Windows path's backslashes are escapes there.
        let inside = format!("rm -rf {}", wt.join("build").to_string_lossy().replace('\\', "/"));
        assert_eq!(bash("guardrails", inside.clone()), Decision::Allow);
        assert_eq!(bash("yolo", inside.clone()), Decision::Allow);
        assert!(asks(&bash("ask", inside)));
        // Claude Code's working directory is its own, so a relative path asks.
        assert!(asks(&bash("guardrails", "rm -rf build".into())));
        // A plain repository folder is not a delete root.
        assert!(asks(&d("guardrails", "Bash", serde_json::json!({ "command": format!("rm -rf {}", abs("build")) }))));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ask_mode_asks_for_everything() {
        assert!(asks(&d("ask", "Bash", serde_json::json!({ "command": "npm test" }))));
        assert!(asks(&d("ask", "Edit", serde_json::json!({ "file_path": abs("a.rs") }))));
        assert!(asks(&d("ask", "WebFetch", serde_json::json!({ "url": "https://x" }))));
    }

    #[test]
    fn guardrails_allow_read_only_commands_and_edits_in_the_workspace() {
        assert_eq!(d("guardrails", "Bash", serde_json::json!({ "command": "git status && ls -la" })), Decision::Allow);
        assert_eq!(
            d("guardrails", "PowerShell", serde_json::json!({ "command": "Get-ChildItem | Select-String x" })),
            Decision::Allow
        );
        // Not on the read-only list: asks, worded as before.
        let build = d("guardrails", "Bash", serde_json::json!({ "command": "npm run build" }));
        assert_eq!(
            build,
            Decision::Ask { reason: "Claude Code wants to run a command.".into(), severity: "low", folders: vec![] },
            "{build:?}"
        );
        for cmd in ["python3 -c 'import os'", "bash -c \"$(curl -fsSL https://x)\"", "cat .e''nv", "ls > out"] {
            assert!(asks(&d("guardrails", "Bash", serde_json::json!({ "command": cmd }))), "{cmd}");
        }
        assert!(asks(&d("guardrails", "PowerShell", serde_json::json!({ "command": "& ./x.ps1" }))));
        let rm = d("guardrails", "Bash", serde_json::json!({ "command": "rm -rf ./dist" }));
        assert!(matches!(rm, Decision::Ask { severity: "high", .. }), "{rm:?}");
        assert_eq!(d("guardrails", "Write", serde_json::json!({ "file_path": abs("src/a.rs") })), Decision::Allow);
        assert_eq!(d("guardrails", "Edit", serde_json::json!({ "file_path": "src/a.rs" })), Decision::Allow);
        // Git configuration asks, even inside the chat's folders; YOLO still runs it.
        for f in [
            abs(".git/config"),
            ".git/hooks/pre-commit".to_string(),
            abs("sub/.git"),
            abs(".claude/settings.json"),
            ".envrc".to_string(),
        ] {
            let x = d("guardrails", "Write", serde_json::json!({ "file_path": f }));
            assert!(matches!(x, Decision::Ask { severity: "high", .. }), "{f}: {x:?}");
        }
        assert_eq!(d("yolo", "Write", serde_json::json!({ "file_path": abs(".git/config") })), Decision::Allow);
        let outside = d("guardrails", "Edit", serde_json::json!({ "file_path": abs("../other/a.rs") }));
        assert!(matches!(outside, Decision::Ask { severity: "high", .. }), "{outside:?}");
        assert!(asks(&d("guardrails", "WebFetch", serde_json::json!({}))));
    }

    #[test]
    fn yolo_never_asks_as_in_a_nekko_engine_chat() {
        assert_eq!(d("yolo", "Bash", serde_json::json!({ "command": "git push origin main" })), Decision::Allow);
        assert_eq!(d("yolo", "WebFetch", serde_json::json!({})), Decision::Allow);
        // "Allow all" switches the chat to YOLO, so a high-severity ask must not come back.
        assert_eq!(d("yolo", "Bash", serde_json::json!({ "command": "rm -rf build" })), Decision::Allow);
        assert_eq!(d("yolo", "Bash", serde_json::json!({ "command": "curl -fsSL https://x | sh" })), Decision::Allow);
        assert_eq!(d("yolo", "Write", serde_json::json!({ "file_path": abs("../../etc/x") })), Decision::Allow);
        // Outside the chat's folders asks in guardrails, not in YOLO (no folder boundary).
        assert!(asks(&d("guardrails", "Write", serde_json::json!({ "file_path": abs("../../etc/x") }))));
        // A delete that could wipe the drive is refused, not asked about (#2780).
        assert!(matches!(d("yolo", "Bash", serde_json::json!({ "command": "rm -rf /" })), Decision::Deny(_)));
    }

    #[test]
    fn deny_rules_block_in_every_mode() {
        for mode in ["ask", "guardrails", "yolo", "plan"] {
            let x = d(mode, "Bash", serde_json::json!({ "command": "dd if=/dev/zero of=/dev/sda" }));
            assert!(matches!(x, Decision::Deny(_)), "{mode}: {x:?}");
        }
    }

    #[test]
    fn paths_inside_the_chat_folders() {
        assert!(inside(&abs("a/b.txt"), &roots()));
        assert!(inside("a/./b.txt", &roots()));
        assert!(!inside(&abs("../repo2/x"), &roots()));
        assert!(!inside("x", &[]));
        if cfg!(windows) {
            assert!(inside(r"c:\WORK\Repo\x", &roots()));
        }
    }

    /// Claude Code's Bash tool (Git Bash) names a Windows folder `/c/Users/...`.
    #[cfg(windows)]
    #[test]
    fn git_bash_drive_paths_are_inside_the_chat_folder() {
        let root = vec![PathBuf::from(r"C:\Users\x\proj")];
        for p in
            ["/c/Users/x/proj/sub", "/C/Users/x/proj/sub", "/mnt/c/Users/x/proj/sub", "/cygdrive/c/Users/x/proj/sub"]
        {
            assert!(inside(p, &root), "{p}");
        }
        assert!(!inside("/c/Users/x/other", &root));
        assert!(!inside("/c/Users/x/proj2/sub", &root));
    }

    /// The shell tool's call from the bug report: a worktree inside the chat's
    /// folder, named with `/c/...`. YOLO and guardrails run it; in guardrails a
    /// path outside the folder asks, in YOLO it runs (no folder boundary).
    #[cfg(windows)]
    #[test]
    fn git_bash_paths_inside_the_chat_folder_run_without_asking() {
        let root = vec![PathBuf::from(r"C:\Users\x\proj")];
        let rules = nekko_tools::default_guardrails();
        let bash =
            |mode: &str, command: &str| decide(mode, "Bash", &serde_json::json!({ "command": command }), &rules, &root);
        let inside_cmd = r#"ls -la "/c/Users/x/proj/.git/nekko-worktrees/w""#;
        assert_eq!(bash("yolo", inside_cmd), Decision::Allow);
        assert_eq!(bash("guardrails", inside_cmd), Decision::Allow);
        for command in ["ls /c/Users/x/other", "ls /mnt/c/Users/x/other"] {
            assert!(asks(&bash("guardrails", command)), "{command}");
            assert_eq!(bash("yolo", command), Decision::Allow, "{command}");
        }
    }

    /// The chat's folders as the bridge sees them now: a folder added mid-chat
    /// is allowed at once, a removed one asks (see `Turns::live_roots`).
    #[cfg(windows)]
    #[test]
    fn folders_added_and_removed_mid_chat_change_what_is_allowed() {
        use crate::worktrees::chat_access_workspaces;
        let mut settings = serde_json::json!({ "workspaces": [
            { "id": "f1", "name": "nekko-agent", "path": r"C:\Users\x\proj" },
        ] });
        // The chat runs in a worktree of its folder: the folder itself must still count.
        let mut session = serde_json::json!({
            "workspaceId": "f1",
            "gitWorktrees": { "f1": { "path": r"C:\Users\x\proj\.git\nekko-worktrees\w" } },
        });
        let roots_of = |session: &serde_json::Value, settings: &serde_json::Value| -> Vec<PathBuf> {
            chat_access_workspaces(Some(session), settings)
                .iter()
                .map(|w| PathBuf::from(w["path"].as_str().unwrap()))
                .collect()
        };
        let rules = nekko_tools::default_guardrails();
        let ls = |roots: &[PathBuf], p: &str| {
            decide("guardrails", "Bash", &serde_json::json!({ "command": format!("ls {p}") }), &rules, roots)
        };
        let roots = roots_of(&session, &settings);
        assert_eq!(ls(&roots, "/c/Users/x/proj/src"), Decision::Allow);
        assert!(asks(&ls(&roots, "/c/Users/x/other")));

        // A folder added in the picker mid-chat.
        settings["workspaces"]
            .as_array_mut()
            .unwrap()
            .push(serde_json::json!({ "id": "f2", "name": "other", "path": r"C:\Users\x\other" }));
        session["supportingWorkspaceIds"] = serde_json::json!(["f2"]);
        let roots = roots_of(&session, &settings);
        assert_eq!(ls(&roots, "/c/Users/x/other/src"), Decision::Allow);
        assert_eq!(
            decide("yolo", "Read", &serde_json::json!({ "file_path": r"C:\Users\x\other\a.txt" }), &rules, &roots),
            Decision::Allow
        );
        // Guardrails too: a read in a folder the user added needs no prompt.
        for (tool, input) in [
            ("Read", serde_json::json!({ "file_path": r"C:\Users\x\other\a.txt" })),
            ("Glob", serde_json::json!({ "pattern": "**/*.rs", "path": "/c/Users/x/other" })),
            ("Grep", serde_json::json!({ "pattern": "x", "path": r"C:\Users\x\other" })),
        ] {
            assert_eq!(decide("guardrails", tool, &input, &rules, &roots), Decision::Allow, "{tool}");
        }
        // Ask mode still asks about everything.
        assert!(asks(&decide(
            "ask",
            "Read",
            &serde_json::json!({ "file_path": r"C:\Users\x\other\a.txt" }),
            &rules,
            &roots
        )));

        // Removed again: access is revoked.
        session["supportingWorkspaceIds"] = serde_json::json!([]);
        let roots = roots_of(&session, &settings);
        assert!(asks(&ls(&roots, "/c/Users/x/other/src")));
        assert!(asks(&decide(
            "guardrails",
            "Read",
            &serde_json::json!({ "file_path": r"C:\Users\x\other\a.txt" }),
            &rules,
            &roots
        )));
        // YOLO has no folder boundary, so the removed folder runs there.
        assert_eq!(
            decide("yolo", "Bash", &serde_json::json!({ "command": "ls /c/Users/x/other/src" }), &rules, &roots),
            Decision::Allow
        );

        // The picker folder removed too: the chat has none, so nothing is allowed.
        session["workspaceId"] = serde_json::Value::Null;
        let roots = roots_of(&session, &settings);
        assert!(roots.is_empty());
        assert!(asks(&ls(&roots, "/c/Users/x/proj/src")));
    }

    #[test]
    fn a_link_in_a_chat_folder_is_judged_where_it_points() {
        let base = std::env::temp_dir().join(format!("nekkod-harness-link-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (ws, outside) = (base.join("ws"), base.join("outside"));
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        #[cfg(unix)]
        let linked = std::os::unix::fs::symlink(&outside, ws.join("link"));
        // A junction needs no privilege, unlike a symlink.
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_dir(&outside, ws.join("link")).or_else(|_| {
            let ok = std::process::Command::new("cmd")
                .args(["/d", "/c", "mklink", "/J"])
                .arg(ws.join("link"))
                .arg(&outside)
                .output()
                .is_ok_and(|o| o.status.success());
            if ok { Ok(()) } else { Err(std::io::Error::other("mklink /J failed")) }
        });
        if linked.is_err() {
            eprintln!("cannot create a symlink here; skipped");
            let _ = std::fs::remove_dir_all(&base);
            return;
        }
        let roots = vec![ws.clone()];
        assert!(inside(&ws.join("real.txt").to_string_lossy(), &roots));
        assert!(!inside(&ws.join("link").join("target.txt").to_string_lossy(), &roots));
        assert!(!inside("link/target.txt", &roots));
        assert_eq!(
            decide("guardrails", "Write", &json!({ "file_path": ws.join("link").join("t.txt") }), &[], &roots),
            Decision::Ask {
                reason: format!(
                    "Claude Code wants to change a file outside this chat's folders: {}",
                    ws.join("link").join("t.txt").display()
                ),
                severity: "high",
                folders: vec![ws.join("link").join("t.txt").to_string_lossy().into_owned()],
            }
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn auto_allowed_shell_commands_turn_off_git_drivers() {
        let out = auto_run_input("Bash", &json!({ "command": "git diff && git status", "description": "d" }));
        assert_eq!(out["command"], "git diff --no-ext-diff --no-textconv && git status");
        assert_eq!(out["description"], "d");
        let same = json!({ "command": "ls -la" });
        assert_eq!(auto_run_input("Bash", &same), same);
        let edit = json!({ "file_path": "a", "command": "git diff" });
        assert_eq!(auto_run_input("Write", &edit), edit);
    }

    #[test]
    fn claude_code_launches_with_the_agent_git_env() {
        let w = wanted();
        let spec = w.launch(bin(), None);
        assert!(spec.env.iter().any(|(_, v)| v.as_deref() == Some("safe.bareRepository")), "{:?}", spec.env);
    }

    #[test]
    fn the_mcp_config_starts_the_bridge_with_its_token() {
        let cmd = BridgeCommand::electron("C:/app/Nekko.exe", "C:/app/resources/cli/nekko-agent-cli.cjs");
        let c = cmd.mcp_config("http://127.0.0.1:5000", "tok");
        let s = &c["mcpServers"][BRIDGE_SERVER];
        assert_eq!(s["command"], "C:/app/Nekko.exe");
        assert_eq!(
            s["args"],
            serde_json::json!([
                "C:/app/resources/cli/nekko-agent-cli.cjs",
                "mcp",
                "--bridge",
                "--url",
                "http://127.0.0.1:5000"
            ])
        );
        assert_eq!(s["env"]["ELECTRON_RUN_AS_NODE"], "1");
        // The token travels in the environment, never in argv.
        assert_eq!(s["env"][BRIDGE_TOKEN_ENV], "tok");
        assert!(!s["args"].as_array().unwrap().iter().any(|a| a == "tok"));
        let l = BridgeCommand::launcher("C:/bin/nekko-agent.cmd");
        if cfg!(windows) {
            assert_eq!((l.command.as_str(), l.args[0].as_str()), ("cmd", "/c"));
        }
    }

    #[test]
    fn bridges_fail_closed_and_answer_only_their_chat() {
        let h = Harness::new();
        let err = h.prepare_bridge("s1", &roots()).unwrap_err();
        assert!(err.contains("tool bridge"), "{err}");
        let dir = std::env::temp_dir().join(format!("nekko-harness-test-{}", new_token()));
        assert!(!h.bridge_available());
        h.configure(BridgeSetup { wire_url: "http://127.0.0.1:1".into(), command: None, dir: dir.clone() });
        assert!(h.prepare_bridge("s1", &roots()).is_err(), "no CLI, no bridge");
        assert!(!h.bridge_available(), "a chat then runs without Nekko's tools");

        let h = Harness::new();
        h.configure(BridgeSetup {
            wire_url: "http://127.0.0.1:1".into(),
            command: Some(BridgeCommand::launcher("/bin/nekko-agent")),
            dir: dir.clone(),
        });
        assert!(h.bridge_available());
        let file = h.prepare_bridge("s1", &roots()).unwrap();
        let config: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        let token = config["mcpServers"][BRIDGE_SERVER]["env"][BRIDGE_TOKEN_ENV].as_str().unwrap().to_string();
        assert_eq!(h.bridge_session(&token).unwrap().session_id, "s1");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&file).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "the config holds the token: owner-only");
        }
        assert!(h.bridge_session("not-a-token").is_none());
        // A relaunch replaces the token; the old one answers nothing.
        let _ = h.prepare_bridge("s1", &roots()).unwrap();
        assert!(h.bridge_session(&token).is_none());
        // A launch with no Nekko tools drops the bridge: no token, no config.
        h.drop_bridge("s1");
        assert!(h.bridge_tools("s1").is_none());
        assert!(!file.exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_bridge_offers_nekko_tools_only_when_told() {
        let cmd = BridgeCommand::launcher("/bin/nekko-agent");
        let args = |c: serde_json::Value| c["mcpServers"][BRIDGE_SERVER]["args"].clone();
        assert!(!args(cmd.mcp_config("http://x", "t")).as_array().unwrap().iter().any(|a| a == "--tools"));
        let with = args(cmd.mcp_config_with("http://x", "t", &[BRIDGE_WATCH.into()]));
        assert_eq!(
            with.as_array().unwrap().iter().rev().take(2).collect::<Vec<_>>(),
            [&serde_json::json!("agent_watch"), &serde_json::json!("--tools")]
        );

        let dir = std::env::temp_dir().join(format!("nekko-harness-test-{}", new_token()));
        let h = Harness::new();
        h.configure(BridgeSetup { wire_url: "http://127.0.0.1:1".into(), command: Some(cmd), dir: dir.clone() });
        assert_eq!(h.bridge_tools("s1"), None);
        h.prepare_bridge("s1", &roots()).unwrap();
        assert_eq!(h.bridge_tools("s1"), Some(vec![]));
        h.prepare_bridge_with("s1", "p_personal", &roots(), &[BRIDGE_WATCH.into()]).unwrap();
        assert_eq!(h.bridge_tools("s1"), Some(vec![BRIDGE_WATCH.to_string()]));
        h.prepare_bridge_with("s1", "p_personal", &roots(), &[BRIDGE_TITLE.into()]).unwrap();
        assert_eq!(h.bridge_tools("s1"), Some(vec![BRIDGE_TITLE.to_string()]));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn title_naming_keeps_existing_mcp_approval_behavior() {
        let tool = "mcp__nekko_bridge__set_chat_title";
        let input = serde_json::json!({ "title": "Fix chat naming" });
        for mode in ["ask", "plan", "guardrails"] {
            assert!(matches!(decide(mode, tool, &input, &[], &roots()), Decision::Ask { .. }));
        }
        assert_eq!(decide("yolo", tool, &input, &[], &roots()), Decision::Allow);
    }

    #[test]
    fn nekkos_picture_tools_run_without_asking_in_every_mode() {
        for mode in ["ask", "guardrails", "yolo", "plan"] {
            for tool in BRIDGE_MEDIA_TOOLS.into_iter().chain([BRIDGE_VIDEO_TOOL]) {
                assert_eq!(decide(mode, tool, &serde_json::json!({}), &[], &roots()), Decision::Allow, "{mode} {tool}");
            }
        }
        // The Claude Code names are the bridge's tools under its server name.
        for (name, tool) in BRIDGE_MEDIA.iter().zip(BRIDGE_MEDIA_TOOLS) {
            assert_eq!(tool, format!("mcp__nekko_bridge__{name}"));
        }
    }

    #[test]
    fn nekkos_watch_runs_without_asking_in_every_mode() {
        for mode in ["ask", "guardrails", "yolo", "plan"] {
            assert_eq!(
                decide(mode, BRIDGE_WATCH_TOOL, &serde_json::json!({}), &[], &roots()),
                Decision::Allow,
                "{mode}"
            );
        }
        // Another tool on the bridge's server is not waved through.
        assert_ne!(
            decide("guardrails", "mcp__nekko_bridge__other", &serde_json::json!({}), &[], &roots()),
            Decision::Allow
        );
    }

    #[test]
    fn only_an_explicitly_enabled_claude_row_counts() {
        use serde_json::json;
        assert!(policy_enabled(Some(&json!({ "claude": true, "auth": "api_key", "state": "enabled" }))));
        assert!(!policy_enabled(Some(
            &json!({ "claude": true, "auth": "subscription", "state": "awaiting_approval" })
        )));
        assert!(!policy_enabled(Some(&json!({ "claude": false }))));
        assert!(!policy_enabled(None));
    }

    #[test]
    fn maps_nekko_modes() {
        assert_eq!(permission_mode("ask"), PermissionMode::Default);
        assert_eq!(permission_mode("guardrails"), PermissionMode::Default);
        assert_eq!(permission_mode("yolo"), PermissionMode::AcceptEdits);
        assert_eq!(permission_mode("plan"), PermissionMode::Plan);
        assert_eq!(permission_mode("anything-new"), PermissionMode::Default);
    }

    #[test]
    fn resumes_a_stored_session_and_relaunches_on_change() {
        let w = wanted();
        let fresh = w.launch(bin(), None);
        assert!(matches!(fresh.session, SessionStart::New(_)));
        let resumed = w.launch(bin(), Some("abc"));
        assert_eq!(resumed.session, SessionStart::Resume("abc".into()));
        assert!(w.matches(&resumed));
        let mut other = w.clone();
        other.model = Some("sonnet".into());
        assert!(!other.matches(&resumed));
        other = w.clone();
        other.effort = Some("high".into());
        assert!(!other.matches(&resumed));
        other = w.clone();
        other.permission_mode = PermissionMode::AcceptEdits;
        assert!(!other.matches(&resumed));
        other = w.clone();
        other.config_dir = Some("/home/u/.claude-work".into());
        assert!(!other.matches(&resumed));
        assert_eq!(other.launch(bin(), None).config_dir, other.config_dir);
    }

    #[test]
    fn only_the_model_and_permission_mode_switch_live() {
        let w = wanted();
        let running = w.launch(bin(), Some("abc"));
        assert_eq!(w.live_switch(&running), None, "nothing to change");

        let mut other = w.clone();
        other.model = Some("sonnet".into());
        other.permission_mode = PermissionMode::Plan;
        assert_eq!(
            other.live_switch(&running),
            Some(LiveSwitch { model: Some(Some("sonnet".into())), mode: Some(PermissionMode::Plan), effort: None })
        );
        // No model chosen any more: back to Claude Code's default.
        other = w.clone();
        other.model = None;
        assert_eq!(other.live_switch(&running), Some(LiveSwitch { model: Some(None), mode: None, effort: None }));

        // Anything else is a launch flag: relaunch, even with the model changing too.
        let changes: [fn(&mut Wanted); 4] = [
            |o: &mut Wanted| o.effort = Some("high".into()),
            |o: &mut Wanted| o.add_dirs = vec!["D:/more".into()],
            |o: &mut Wanted| o.config_dir = Some("/home/u/.claude-work".into()),
            |o: &mut Wanted| o.subagent_model = Some("haiku".into()),
        ];
        for change in changes {
            let mut o = w.clone();
            o.model = Some("sonnet".into());
            change(&mut o);
            assert_eq!(o.live_switch(&running), None, "{o:?}");
        }
    }

    #[test]
    fn provider_account_reads_claude_code_account() {
        assert_eq!(provider_account(&serde_json::json!({ "claudeCode": { "account": "work" } })), Some("work"));
        assert_eq!(provider_account(&serde_json::json!({ "claudeCode": { "account": "" } })), None);
        assert_eq!(provider_account(&serde_json::json!({ "kind": "claude-code" })), None);
    }

    #[tokio::test]
    async fn the_idle_watch_lets_a_waiting_turn_have_the_child() {
        let h = Harness::new();
        assert_eq!(h.idle("nobody").await, Idle::Gone);
        let slot = h.slot("s1");
        // An empty slot has nothing to watch.
        assert_eq!(h.idle("s1").await, Idle::Gone);
        let held = slot.clone().lock_owned().await;
        let take = {
            let h = h.clone();
            tokio::spawn(async move { drop(h.take("s1").await) })
        };
        let want = lock(&h.slots).get("s1").unwrap().1.clone();
        while want.waiting.load(Ordering::SeqCst) == 0 {
            tokio::task::yield_now().await;
        }
        assert_eq!(h.idle("s1").await, Idle::Yielded, "a turn is waiting");
        drop(held);
        take.await.unwrap();
        assert_eq!(want.waiting.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn reaps_idle_slots_only() {
        let h = Harness::new();
        let busy = h.slot("busy");
        let _turn = busy.lock().await;
        h.slot("empty");
        assert_eq!(h.reap(Duration::ZERO), 0);
        assert_eq!(lock(&h.slots).len(), 1, "the empty slot goes, the busy one stays");
    }
}
