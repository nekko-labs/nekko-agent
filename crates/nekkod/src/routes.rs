//! Channel routing: every channel the daemon serves, and `unknown channel`
//! for any other.

pub mod callers;
pub mod inventory;
#[cfg(test)]
mod inventory_tests;

use crate::hub::Hub;
pub use callers::Caller;
use nekko_store::chat_and_descendants;
use nekko_term::{
    CreateSpec, Registry, RegistryEvent, TAIL_DEFAULT, TAIL_MAX, TerminalViewer, UpdatePatch, detect_shells,
    resolve_shell,
};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;

type ProtectedSession = Arc<dyn Fn(&str) -> bool + Send + Sync>;

#[derive(Clone)]
pub struct Ctx {
    /// The profiles and each one's stores (profiles/): a chat's chats, pending
    /// changes, settings and logs are reached through its profile
    /// ([`crate::profiles::Profiles::stores_of`]), what the user asks of the app
    /// itself through the active one, and what has to see every profile
    /// iterates [`crate::profiles::Profiles::each`]. One store set, the data
    /// folder's, until profiles get folders of their own.
    pub profiles: Arc<crate::profiles::Profiles>,
    pub storage: Arc<crate::storage::Inventory>,
    pub idle_scans: Arc<crate::worktrees::IdleScans>,
    /// This computer's part of the data folder.
    pub machine_dir: crate::profiles::MachineDir,
    pub terminals: Arc<Registry>,
    pub hub: Hub,
    pub engine: Arc<crate::engine::Engine>,
    /// Whole chat turns (`chat:turn`) and the input they wait on.
    pub turns: Arc<crate::turns::Turns>,
    /// Usage, reply and limit accounting (`usage:summary`, `limits:*`).
    /// Nekko Voice (`voice:*`).
    pub voice: Arc<crate::voice::Voice>,
    pub voice_packs: Arc<crate::voice_packs::VoicePacks>,
    /// Reading scans and photos (`ocr:*`).
    pub ocr: Arc<crate::ocr::Ocr>,
    /// Sign-in and tokens.json (`oauth:*`).
    /// `chat:send` admitted here.
    pub admission: Arc<crate::admission::Admission>,
    /// The model catalog (with the settings store, for the Hugging Face token).
    pub catalog: Arc<nekko_engine::catalog::Catalog>,
    /// Phone remote access (`remote:*`) and the relay agent.
    pub remote: Arc<crate::remote::Remote>,
    /// This computer's Model Server, for connected computers (`model:*`).
    pub tunnel: Arc<crate::model_tunnel::Tunnel>,
    /// Settings → Security and the step-up check on the desktop's and the
    /// Local Web UI's guarded calls (`security:*`, SK-4/SK-5). Reached from the
    /// wire only (wire.rs), never through `route`, so a phone cannot call it.
    pub security: Arc<crate::security::Security>,
    /// GPU and system stats, the readiness advisor, the hardware profile and model
    /// recommendations (`gpu:stats`, `system:stats`, `machine:*`).
    pub machine: Arc<nekko_machine::Machine>,
    /// CI runners (`runner:*`).
    #[cfg(unix)]
    pub runners: Arc<crate::runner::Runners>,
    /// The experimental resource-queue client.
    pub resource_queue: Arc<crate::resource_queue::ResourceQueue>,
    /// Sandbox chats' containers (sandbox.rs).
    pub sandboxes: Arc<crate::sandbox::Sandboxes>,
    /// The runtime control plane.
    pub runtimes: Arc<nekko_engine::runtimes::Runtimes>,
    /// The model library and its folders (`engine:models`...).
    pub library: Arc<crate::library::Library>,
    /// Model downloads (`engine:downloadModel`...).
    pub downloads: Arc<crate::downloads::ModelDownloads>,
    /// The runtime installers (`engine:install`...).
    pub installs: Arc<crate::installs::Installs>,
    /// The model server's policy (`engine:status`...).
    pub server: Arc<crate::model_server::Server>,
    /// Chats being compacted (`chat:compact`).
    pub compactions: Arc<crate::compaction::Compactions>,
    /// Image-generation turns (`chat:generateImage`), with the model server.
    pub image_turns: Arc<crate::image_turns::ImageTurns>,
    /// What `app:info` reports, and the desktop bridge `workspace:add` opens the picker through.
    pub app: Arc<AppCtx>,
    /// The catalog refresh checks (`updates:check`) and their scheduler.
    pub update_checks: Arc<crate::small_services::UpdateChecks>,
    /// The Claude policy: the shipped table, a verified signed override, and
    /// the dev-only preview (`claude:*`, and the gates the Claude paths call).
    pub claude_policy: Arc<crate::claude_policy::ClaudePolicyStore>,
    /// A signed model list newer than the bundled one, verified and handed to
    /// `machine` (`machine:recommendations` reads it there).
    pub model_feed: Arc<crate::model_feed::ModelFeedStore>,
    /// The messaging bridges (`messaging:status`).
    pub messaging: Arc<crate::messaging::Messaging>,
    /// What Electron main used to answer (dialogs, shell, microphone, updater), for the desktop app.
    pub native: Option<Arc<crate::native::Native>>,
    /// What the TS desktop backend used to serve (the local API server, CLI install, the
    /// webhook listener, the local relay, network visibility), for the desktop app.
    pub desktop: Option<Arc<crate::desktop::Desktop>>,
    /// Git panel: open PRs/MRs, threads, merge actions, and hygiene (`gitPanel:*`).
    pub git_panel: Arc<crate::git_panel::GitPanel>,
    /// Which handler answers each channel ([`Table`]).
    pub routes: Arc<Table>,
}

impl Ctx {
    /// The chats of the profile chat `id` belongs to: where a route acting on
    /// that chat reads and writes it.
    pub fn sessions_of(&self, id: &str) -> Arc<nekko_store::SessionStore> {
        self.profiles.stores_of(id).sessions.clone()
    }

    /// The active profile's chats: for what the user asks of the app outside
    /// any chat (a new chat, an import).
    pub fn active_sessions(&self) -> Arc<nekko_store::SessionStore> {
        self.profiles.active_stores().1.sessions.clone()
    }

    /// The active profile's accounts: usage and limits read outside any chat.
    pub fn active_accounts(&self) -> Arc<crate::accounts::Accounts> {
        self.profiles.active_stores().1.accounts.clone()
    }

    /// The active profile's connector accounts: what the Connectors page signs in to and reads through.
    pub fn active_connector_accounts(&self) -> Arc<crate::connector_accounts::ConnectorAccounts> {
        self.profiles.active_stores().1.connector_accounts.clone()
    }

    /// The active profile's sign-ins: what Settings signs in and out of.
    pub fn active_oauth(&self) -> Arc<crate::oauth::OAuth> {
        self.profiles.active_stores().1.oauth.clone()
    }
}

/// The app around the daemon: its facts and the desktop bridge.
#[derive(Default)]
pub struct AppCtx {
    pub facts: crate::small_services::AppFacts,
    /// `(url, token)` of Electron main's bridge (`config.browserBridge`).
    pub bridge: Option<(String, String)>,
    /// Where the decision models' release is (`config.decisionModelsUrl`); absent, the pinned one.
    pub decision_models_url: Option<String>,
}

/// Terminals whose ids start with this are the read-only agent command logs
/// (agent_logs.rs); everything else is a daemon pty.
const AGENT_PREFIX: &str = "agent_";

fn arg(args: &[Value], i: usize) -> &Value {
    args.get(i).unwrap_or(&Value::Null)
}

fn str_arg(args: &[Value], i: usize) -> Option<&str> {
    arg(args, i).as_str()
}

fn is_agent(id: &str) -> bool {
    id.starts_with(AGENT_PREFIX)
}

/// The active profile's MCP servers: what Settings > MCP servers shows and syncs.
pub fn active_mcp(ctx: &Ctx) -> Arc<crate::mcp::Mcp> {
    ctx.profiles.active_stores().1.mcp.clone()
}

/// The command logs of the profile whose chat an `agent_<chat id>` terminal shows.
fn agent_logs_of(ctx: &Ctx, terminal: &str) -> Arc<crate::agent_logs::AgentLogs> {
    ctx.profiles.stores_of(terminal.strip_prefix(AGENT_PREFIX).unwrap_or(terminal)).agent_logs.clone()
}

/// A channel's reply, still to be awaited.
pub type Reply<'a> = Pin<Box<dyn Future<Output = Result<Value, String>> + Send + 'a>>;

/// What answers a channel: called with the context, the channel's name and its arguments.
pub type Handler = for<'a> fn(&'a Ctx, &'a str, Vec<Value>) -> Reply<'a>;

/// A [`Handler`] from a body that may use `ctx`, `channel` and `args` and
/// `return` early, as a match arm of the old router did.
macro_rules! handler {
    (|$ctx:ident, $channel:ident, $args:ident| $body:expr) => {{
        #[allow(unused_variables, unused_mut)]
        fn handle<'a>($ctx: &'a Ctx, $channel: &'a str, mut $args: Vec<Value>) -> Reply<'a> {
            Box::pin(async move { $body })
        }
        handle as Handler
    }};
}

/// Register a module that owns both its channel list and its async route.
macro_rules! register_routes {
    ($table:ident, $module:ident) => {
        $table.add(
            crate::$module::CHANNELS,
            handler!(|ctx, channel, args| crate::$module::route(ctx, channel, &args).await),
        );
    };
}

/// Every channel the daemon serves, and its handler: built once at startup
/// from the services that exist, so a call is one hash lookup instead of a
/// walk down a long match. Each channel is registered once.
pub struct Table {
    handlers: HashMap<&'static str, Handler>,
    /// Channels registered twice: always empty (a unit test holds it so).
    twice: Vec<&'static str>,
}

impl Table {
    /// The first registration of a channel wins, as the first matching arm
    /// of the old router's match did; a second is recorded in `twice`.
    fn add(&mut self, channels: &[&'static str], h: Handler) {
        for c in channels {
            match self.handlers.entry(c) {
                std::collections::hash_map::Entry::Occupied(_) => self.twice.push(c),
                std::collections::hash_map::Entry::Vacant(v) => {
                    v.insert(h);
                }
            }
        }
    }

    pub fn get(&self, channel: &str) -> Option<Handler> {
        self.handlers.get(channel).copied()
    }

    /// The table for a daemon with these optional services: `native` (the
    /// desktop app's Electron-main channels, `Ctx::native`) and `desktop` (the
    /// desktop backend's, `Ctx::desktop`).
    pub fn new(native: bool, desktop: bool) -> Table {
        let mut t = Table { handlers: HashMap::new(), twice: Vec::new() };
        t.add(
            &["session:create"],
            // `session:create(workspaceId, { profileId })`: in that profile, else the active one.
            handler!(|ctx, channel, args| {
                let options = arg(&args, 1);
                let expected = options.get("expectedProfile").and_then(Value::as_str);
                if expected.is_some_and(|id| id != ctx.profiles.active()) {
                    return Err("fleet-profile-changed".into());
                }
                let profile = expected.or_else(|| options.get("profileId").and_then(Value::as_str));
                create_session_in(ctx, profile, arg(&args, 0).as_str(), None, None, arg(&args, 2) == true).await
            }),
        );
        register_routes!(t, folder_trust);
        t.add(&["claude:policy"], handler!(|ctx, channel, args| Ok(ctx.claude_policy.status())));
        t.add(
            &["claude:capability"],
            handler!(|ctx, channel, args| crate::claude_policy::capability_route(ctx, &args).await),
        );
        t.add(
            &["claude:planUsage"],
            handler!(|ctx, channel, args| crate::claude_policy::plan_usage_route(ctx, &args).await),
        );
        t.add(&["claude:backgroundTasks"], handler!(|ctx, channel, args| Ok(ctx.turns.harness.background_tasks())));
        // The agent apps this computer can run in a chat over ACP, and whether each is installed.
        t.add(&["acp:apps"], handler!(|ctx, channel, args| Ok(crate::turns::agent_app::list_apps())));
        // Whether an app is signed in, by its own answer to `session/new` (the Google AI plan setup).
        t.add(
            &["acp:signIn"],
            handler!(|ctx, channel, args| Ok(crate::turns::agent_app::sign_in_status(
                arg(&args, 0).as_str().unwrap_or("")
            )
            .await)),
        );
        t.add(
            &["claude:codeStatus"],
            handler!(|ctx, channel, args| crate::claude_policy::code_status_route(ctx, &args).await),
        );
        t.add(
            &["daemon:info"],
            handler!(|ctx, channel, args| Ok(json!({
                "app": "nekkod",
                "version": crate::config::VERSION,
                "pid": std::process::id(),
            }))),
        );
        t.add(
            &["terminals:list"],
            handler!(|ctx, channel, args| {
                // `{ sessionId }` narrows it to one chat's terminals and its agent log.
                let only = arg(&args, 0).get("sessionId").and_then(Value::as_str);
                let mut native = ctx.terminals.list();
                // Every profile's: the terminals panel shows every chat's, as the wall does.
                let mut agent: Vec<Value> = ctx.profiles.each().iter().flat_map(|s| s.agent_logs.list()).collect();
                if let Some(sid) = only {
                    native.retain(|t| t.session_id.as_deref() == Some(sid));
                    agent.retain(|t| t.get("agentSessionId").and_then(Value::as_str) == Some(sid));
                }
                let mut all = serde_json::to_value(native).unwrap_or(json!([]));
                if let Value::Array(list) = &mut all {
                    list.extend(agent);
                }
                Ok(all)
            }),
        );
        t.add(
            &["terminals:list:native"],
            handler!(|ctx, channel, args| Ok(serde_json::to_value(ctx.terminals.list()).unwrap_or(json!([])))),
        );
        t.add(
            &["terminal:shells"],
            handler!(|ctx, channel, args| Ok(serde_json::to_value(detect_shells()).unwrap_or(json!([])))),
        );
        t.add(&["terminal:create"], handler!(|ctx, channel, args| create_terminal(ctx, arg(&args, 0)).await));
        t.add(
            &["terminal:snapshot", "terminal:tail"],
            handler!(|ctx, channel, args| {
                let id = str_arg(&args, 0).unwrap_or_default().to_string();
                let max = tail_bytes(channel, &args);
                if is_agent(&id) {
                    // A window's card asks for a few lines (`maxBytes`): only that much of the log is read.
                    let read = if channel == "terminal:snapshot" { max } else { None };
                    let snap = agent_logs_of(ctx, &id).snapshot_tail(&id, read).await?;
                    return Ok(match max {
                        Some(max) => cap_buffer(snap, max),
                        None => snap,
                    });
                }
                Ok(native_snapshot(&ctx.terminals, &id, max))
            }),
        );
        t.add(
            &[
                "terminal:update",
                "terminal:write",
                "terminal:resize",
                "terminal:run",
                "terminal:signal",
                "terminal:close",
            ],
            handler!(|ctx, channel, args| {
                let id = str_arg(&args, 0).unwrap_or_default().to_string();
                if is_agent(&id) {
                    return agent_logs_of(ctx, &id).route(channel, &id, &args).await;
                }
                terminal_op(ctx, channel, &id, &args)
            }),
        );
        t.add(
            &["terminal:attach"],
            handler!(|ctx, channel, args| attach_viewer(
                &ctx.terminals,
                str_arg(&args, 0).unwrap_or_default(),
                arg(&args, 1)
            )),
        );
        t.add(
            &["terminal:detach"],
            handler!(|ctx, channel, args| detach_viewer(
                &ctx.terminals,
                str_arg(&args, 0),
                str_arg(&args, 1).unwrap_or_default()
            )),
        );
        t.add(
            &["ssh:hosts"],
            handler!(|ctx, channel, args| {
                let home = nekko_js::home_dir().ok_or("No home folder to read ~/.ssh/config from.")?;
                let hosts = tokio::task::spawn_blocking(move || nekko_term::read_ssh_hosts(&home))
                    .await
                    .map_err(|e| e.to_string())?;
                Ok(serde_json::to_value(hosts).unwrap_or(json!([])))
            }),
        );
        t.add(
            &["ssh:open"],
            handler!(|ctx, channel, args| open_ssh(ctx, str_arg(&args, 0).unwrap_or_default(), arg(&args, 1)).await),
        );
        t.add(&["chat:turn"], handler!(|ctx, channel, args| ctx.turns.start(ctx.hub.clone(), arg(&args, 0).clone())));
        t.add(
            &["turn:abort"],
            handler!(|ctx, channel, args| Ok(json!(ctx.turns.abort(str_arg(&args, 0).unwrap_or_default())))),
        );
        t.add(
            &["turn:alive"],
            handler!(|ctx, channel, args| Ok(json!(ctx.turns.is_running(str_arg(&args, 0).unwrap_or_default())))),
        );
        // The chats whose turn runs here.
        t.add(&["turn:running"], handler!(|ctx, channel, args| Ok(json!(ctx.turns.running_sessions()))));
        t.add(
            &["turn:steer"],
            handler!(|ctx, channel, args| Ok(json!(
                ctx.turns.steer(str_arg(&args, 0).unwrap_or_default(), arg(&args, 1).clone())
            ))),
        );
        t.add(&["turn:pending"], handler!(|ctx, channel, args| Ok(ctx.turns.pending.snapshot())));
        t.add(
            &["turn:approve"],
            handler!(|ctx, channel, args| Ok(json!(ctx.turns.pending.approve(
                str_arg(&args, 0).unwrap_or_default(),
                str_arg(&args, 1).unwrap_or_default(),
                arg(&args, 2) == &json!(true)
            )))),
        );
        t.add(
            &["turn:answer"],
            handler!(|ctx, channel, args| Ok(json!(ctx.turns.pending.answer(
                str_arg(&args, 0).unwrap_or_default(),
                str_arg(&args, 1).unwrap_or_default(),
                arg(&args, 2).clone()
            )))),
        );
        // The UI's side of pending input: answered here when a daemon turn
        // waits on it, otherwise by the host (an in-process turn's).
        t.add(
            &["tool:approve"],
            handler!(|ctx, channel, args| {
                let (sid, cid) = (str_arg(&args, 0).unwrap_or_default(), str_arg(&args, 1).unwrap_or_default());
                // Who answered, for the chat's audit trail: the phone gate and
                // the messaging bridges say so in a fourth argument; the UI on
                // this computer sends none.
                let mut by = match arg(&args, 3) {
                    Value::Object(o) if o.get("via").is_some_and(Value::is_string) => Value::Object(o.clone()),
                    _ => json!({ "via": "this computer" }),
                };
                // A reason for saying no to a web task's prompt is one of a
                // fixed few; anything else is dropped, never passed on.
                if let Some(o) = by.as_object_mut()
                    && o.get("reason").is_some_and(|r| r.as_str().and_then(nekko_web::web_task::decline_note).is_none())
                {
                    o.remove("reason");
                }
                // "Allow all this session" / "Always allow all" from this computer's
                // prompt also switch the chat's folder boundary off, before the turn
                // resumes; the scope is a fourth string argument.
                let approved = arg(&args, 2) == &json!(true);
                let allow_all = matches!(arg(&args, 3).as_str(), Some("session" | "always"));
                if approved && allow_all && ctx.turns.pending.is_waiting(sid, cid) {
                    ctx.turns.allow_outside_folders(sid);
                }
                ctx.turns.pending.approve_by(sid, cid, approved, by);
                Ok(Value::Null)
            }),
        );
        // The chat's audit trail (crate::audit): what the agent did and who allowed it.
        t.add(
            &["audit:read"],
            handler!(|ctx, channel, args| {
                let id = str_arg(&args, 0).unwrap_or_default().to_string();
                // The trail is kept in the chat's profile.
                let scope = ctx.profiles.stores_of(&id).scope.clone();
                let trail = tokio::task::spawn_blocking(move || crate::audit::read(scope.dir(), &id))
                    .await
                    .map_err(|e| e.to_string())?;
                let mut trail = trail;
                // Who answered by name: the registry's current name, never stored in the trail.
                if let Ok(devices) = ctx.remote.route("remote:devices", &[]).await {
                    crate::audit::name_devices(&mut trail, &devices);
                }
                Ok(Value::Array(trail))
            }),
        );
        t.add(
            &["chat:answer"],
            handler!(|ctx, channel, args| {
                let (sid, cid) = (str_arg(&args, 0).unwrap_or_default(), str_arg(&args, 1).unwrap_or_default());
                let accepted = ctx.turns.pending.answer(sid, cid, arg(&args, 2).clone());
                // Only clients requesting an acknowledgement expect a boolean. Older clients expect null.
                Ok(if arg(&args, 3) == &Value::Bool(true) { json!(accepted) } else { Value::Null })
            }),
        );
        // #2594: the chat's secret box. The value goes into the chat's secrets
        // here and nowhere else (no event, log, audit or chat file); the
        // waiting `request_secret` call only hears that it was given. A null
        // value is Skip. Not a phone or paired-computer channel.
        t.add(
            &["chat:provideSecret"],
            handler!(|ctx, channel, args| {
                let (sid, cid) = (str_arg(&args, 0).unwrap_or_default(), str_arg(&args, 1).unwrap_or_default());
                let Some(name) = ctx.turns.pending.secret_name(sid, cid) else {
                    return Ok(json!(false));
                };
                let provided = match arg(&args, 2).as_str() {
                    Some(value) => {
                        ctx.turns.secrets.for_chat(sid).set(&name, value)?;
                        true
                    }
                    None => false,
                };
                Ok(json!(ctx.turns.pending.resolve_secret(sid, cid, provided)))
            }),
        );
        t.add(
            &["chat:pending"],
            handler!(|ctx, channel, args| Ok(merge_pending(json!({}), ctx.turns.pending.snapshot()))),
        );
        t.add(&["chat:running"], handler!(|ctx, channel, args| Ok(json!(running_chats(ctx)))));
        t.add(
            &["chat:subscriptionLoad"],
            handler!(|ctx, channel, args| {
                let exclude = str_arg(&args, 0).unwrap_or_default();
                let stores = ctx.profiles.active_stores().1;
                Ok(json!(ctx.turns.subscription_load(&stores, exclude)))
            }),
        );
        t.add(&["chat:activity"], handler!(|ctx, channel, args| Ok(chat_activity(ctx))));
        t.add(
            crate::model_tunnel::CHANNELS,
            handler!(|ctx, channel, args| ctx.tunnel.clone().route(ctx, channel, &args).await),
        );
        // A callable form of the replay a window's socket gets when it starts
        // showing a chat, for a paired computer that has no such socket.
        t.add(
            &["agent:replay"],
            handler!(|ctx, channel, args| {
                let id: std::sync::Arc<str> = str_arg(&args, 0).unwrap_or_default().into();
                let frame = ctx.hub.replay(&[id]).into_iter().next();
                let frame = frame.and_then(|(_, _, text)| serde_json::from_str::<Value>(&text).ok());
                Ok(frame.map_or(Value::Null, |mut f| f["payload"].take()))
            }),
        );
        t.add(
            &["chat:steer"],
            handler!(|ctx, channel, args| {
                let sid = str_arg(&args, 0).unwrap_or_default().to_string();
                let content = nekko_js::trim(str_arg(&args, 1).unwrap_or_default()).to_string();
                if !content.is_empty() && ctx.turns.steer(&sid, crate::turns::Turns::steering_message(&content)) {
                    let store = ctx.sessions_of(&sid);
                    return tokio::task::spawn_blocking(move || store.get(&sid).unwrap_or(Value::Null))
                        .await
                        .map_err(|e| e.to_string());
                }
                // Nothing running to steer: the text waits for after the turn, as `steerChat` queued it.
                let store = ctx.sessions_of(&sid);
                if content.is_empty() {
                    return tokio::task::spawn_blocking(move || store.get(&sid).unwrap_or(Value::Null))
                        .await
                        .map_err(|e| e.to_string());
                }
                tokio::task::spawn_blocking(move || {
                    store.queue(&sid, &json!(content)).map(|s| s.unwrap_or(Value::Null))
                })
                .await
                .map_err(|e| e.to_string())?
            }),
        );
        t.add(
            &["chat:task-stop"],
            handler!(|ctx, channel, args| {
                let session_id = str_arg(&args, 0).unwrap_or_default().to_string();
                let tool_use_id = str_arg(&args, 1).unwrap_or_default().to_string();
                ctx.turns.stop_task(&session_id, &tool_use_id);
                Ok(Value::Null)
            }),
        );
        t.add(
            &["chat:task-background"],
            handler!(|ctx, channel, args| {
                let session_id = str_arg(&args, 0).unwrap_or_default().to_string();
                let tool_use_id = str_arg(&args, 1).unwrap_or_default().to_string();
                ctx.turns.background_task(&session_id, &tool_use_id);
                Ok(Value::Null)
            }),
        );
        // Stop the chat's turn, image turn and dev servers at once.
        t.add(
            &["chat:abort"],
            handler!(|ctx, channel, args| stop_chat(ctx, str_arg(&args, 0).unwrap_or_default()).await),
        );
        t.add(
            &["changes:list"],
            handler!(|ctx, channel, args| {
                let (changes, id) = (
                    ctx.profiles.stores_of(str_arg(&args, 0).unwrap_or_default()).changes.clone(),
                    str_arg(&args, 0).unwrap_or_default().to_string(),
                );
                let list = tokio::task::spawn_blocking(move || changes.list_changes(&id))
                    .await
                    .map_err(|e| e.to_string())??;
                Ok(serde_json::to_value(list).unwrap_or(json!([])))
            }),
        );
        t.add(
            &["changes:accept"],
            handler!(|ctx, channel, args| {
                let changes = ctx.profiles.stores_of(str_arg(&args, 0).unwrap_or_default()).changes.clone();
                let id = str_arg(&args, 0).unwrap_or_default().to_string();
                let path = str_arg(&args, 1).unwrap_or_default().to_string();
                tokio::task::spawn_blocking(move || changes.accept_change(&id, &path))
                    .await
                    .map_err(|e| e.to_string())??;
                Ok(Value::Null)
            }),
        );
        t.add(
            &["changes:acceptAll"],
            handler!(|ctx, channel, args| {
                let changes = ctx.profiles.stores_of(str_arg(&args, 0).unwrap_or_default()).changes.clone();
                let id = str_arg(&args, 0).unwrap_or_default().to_string();
                tokio::task::spawn_blocking(move || changes.accept_all(&id)).await.map_err(|e| e.to_string())??;
                Ok(Value::Null)
            }),
        );
        // The host snapshots a file here before its own tool executor writes it.
        t.add(
            &["changes:record"],
            handler!(|ctx, channel, args| {
                let changes = ctx.profiles.stores_of(str_arg(&args, 0).unwrap_or_default()).changes.clone();
                let (id, path) = (
                    str_arg(&args, 0).unwrap_or_default().to_string(),
                    str_arg(&args, 1).unwrap_or_default().to_string(),
                );
                tokio::task::spawn_blocking(move || changes.record_original(&id, &path))
                    .await
                    .map_err(|e| e.to_string())??;
                Ok(Value::Null)
            }),
        );
        // The list a client sends, plus the connectors plugins that are on bring, so a sync never stops those.
        t.add(
            &["mcp:sync"],
            handler!(|ctx, channel, args| {
                let configs = crate::plugins::mcp_servers(
                    ctx.profiles.active_stores().1.scope.dir(),
                    &json!({ "mcpServers": arg(&args, 0) }),
                );
                Ok(active_mcp(ctx).sync(&configs).await)
            }),
        );
        t.add(
            &["mcp:hypergate"],
            handler!(|ctx, channel, args| {
                let base = crate::hypergate::base(crate::hypergate::port_arg(arg(&args, 0)), |k| std::env::var(k).ok());
                Ok(crate::hypergate::detect(&base).await.map_or(Value::Null, Value::Object))
            }),
        );
        // The Connectors page's Hypergate check: is it on this computer, and is it up?
        t.add(
            &["mcp:hypergate:check"],
            handler!(|ctx, channel, args| {
                let base = crate::hypergate::base(crate::hypergate::port_arg(arg(&args, 0)), |k| std::env::var(k).ok());
                let info = crate::hypergate::detect(&base).await;
                let cli = tokio::task::spawn_blocking(|| {
                    crate::hypergate::find_cli(|k| std::env::var(k).ok(), |p| p.is_file())
                })
                .await
                .map_err(|e| e.to_string())?;
                // A daemon that answers is installed, even run from a checkout with no CLI found.
                Ok(json!({
                    "installed": info.is_some() || cli.is_some(),
                    "info": info.map_or(Value::Null, Value::Object),
                }))
            }),
        );
        // Start an installed Hypergate and wait for it to answer (null: it did not).
        t.add(
            &["mcp:hypergate:start"],
            handler!(|ctx, channel, args| {
                let base = crate::hypergate::base(crate::hypergate::port_arg(arg(&args, 0)), |k| std::env::var(k).ok());
                if let Some(info) = crate::hypergate::detect(&base).await {
                    return Ok(Value::Object(info));
                }
                let cli = crate::hypergate::find_cli(|k| std::env::var(k).ok(), |p| p.is_file())
                    .ok_or("Hypergate is not installed on this computer.")?;
                crate::hypergate::start(&cli)?;
                let up = crate::hypergate::wait_until_up(&base, std::time::Duration::from_secs(20)).await;
                Ok(up.map_or(Value::Null, Value::Object))
            }),
        );
        // Ask Hypergate to run a sign-in (npm, GitHub) as this install's agent:
        // it raises its window with the prompt and grants the result back here.
        t.add(
            &["mcp:hypergate:login"],
            handler!(|ctx, channel, args| {
                let service = str_arg(&args, 0).unwrap_or_default().to_string();
                let reason = str_arg(&args, 1).map(str::to_string);
                let settings = crate::settings::current(ctx).await;
                let (origin, token) = crate::hypergate::saved_entry(&settings)
                    .ok_or("Connect Hypergate on the Connectors page first.")?;
                let base = origin.unwrap_or_else(|| crate::hypergate::base(None, |k| std::env::var(k).ok()));
                crate::hypergate::file_login(&base, &token, &service, reason.as_deref()).await
            }),
        );
        // Probe and claim a token here, save the entry, and run the server list.
        t.add(
            &["mcp:hypergate:connect"],
            handler!(|ctx, channel, args| {
                let base = crate::hypergate::base(crate::hypergate::port_arg(arg(&args, 0)), |k| std::env::var(k).ok());
                let Some(info) = crate::hypergate::resolve(&base).await else { return Ok(Value::Null) };
                let info = Value::Object(info);
                let configured =
                    crate::settings::current(ctx).await.get("mcpServers").and_then(Value::as_array).cloned();
                let list = crate::hypergate::with_hypergate(&configured.unwrap_or_default(), &info);
                let saved = crate::settings::update(ctx, json!({ "mcpServers": list })).await?;
                active_mcp(ctx)
                    .sync(&crate::plugins::mcp_servers(ctx.profiles.active_stores().1.scope.dir(), &saved))
                    .await;
                Ok(info)
            }),
        );
        t.add(
            &["mcp:call"],
            handler!(|ctx, channel, args| {
                // A chat's call runs on its own profile's servers; the app's own on the active profile's.
                let mcp = match str_arg(&args, 1).filter(|id| !id.is_empty()) {
                    Some(id) => ctx.profiles.stores_of(id).mcp.clone(),
                    None => active_mcp(ctx),
                };
                Ok(mcp.call(arg(&args, 0)).await)
            }),
        );
        // Internal: a `spawn_agent` call checked, its child made and its turn admitted (spawn.rs).
        t.add(
            &["turn:spawnPrepare"],
            handler!(|ctx, channel, args| Ok(crate::spawn::prepare(ctx, arg(&args, 0)).await)),
        );
        t.add(
            &["turn:delegationTargets"],
            handler!(|ctx, channel, args| Ok(json!(crate::spawn::discover(ctx, arg(&args, 0)).await?))),
        );
        // Internal: one PR's live state, for an agent watch's snapshot (watches.rs).
        t.add(
            &["watch:prInfo"],
            handler!(|ctx, channel, args| Ok(crate::workspace::pr_info(
                ctx,
                str_arg(&args, 0).unwrap_or_default(),
                str_arg(&args, 1)
            )
            .await)),
        );
        // `mcpStatus`: sync the configured servers here, then report them.
        t.add(
            &["mcp:status"],
            handler!(|ctx, channel, args| {
                let settings = crate::settings::current(ctx).await;
                let configs = crate::plugins::mcp_servers(ctx.profiles.active_stores().1.scope.dir(), &settings);
                let snapshot = active_mcp(ctx).sync(&configs).await;
                Ok(crate::mcp::status(&configs, &snapshot))
            }),
        );
        t.add(&["provider:complete"], handler!(|ctx, channel, args| crate::sideband::complete(arg(&args, 0)).await));
        t.add(
            crate::accounts::CHANNELS,
            handler!(|ctx, channel, args| match crate::claude_policy::limits_key_provider(channel, &args) {
                Some(id) => crate::claude_policy::plan_usage_limits(ctx, id).await,
                None => ctx.active_accounts().route(channel, &args).await,
            }),
        );
        t.add(
            crate::decisions::CHANNELS,
            handler!(|ctx, channel, args| {
                crate::decisions::route(ctx, ctx.machine_dir.dir(), channel, &args).await
            }),
        );
        t.add(crate::context::CHANNELS, handler!(|ctx, channel, args| crate::context::route(ctx, channel, args).await));
        register_routes!(t, cloud_media);
        register_routes!(t, side);
        register_routes!(t, secure_run);
        register_routes!(t, privacy);
        t.add(
            &[crate::dependency_manager::CHANNEL],
            handler!(|ctx, channel, args| crate::dependency_manager::route(ctx, &args).await),
        );
        t.add(&["chat:send"], handler!(|ctx, channel, args| crate::admission::send(ctx, &ctx.admission, args).await));
        t.add(
            &["chat:interruptQueued"],
            handler!(|ctx, channel, args| crate::admission::start_queued(ctx, &ctx.admission, args, true).await),
        );
        t.add(
            &["chat:sendQueued"],
            handler!(|ctx, channel, args| crate::admission::start_queued(ctx, &ctx.admission, args, false).await),
        );
        t.add(
            crate::compaction::CHANNELS,
            handler!(|ctx, channel, args| ctx.compactions.clone().route(ctx, channel, &args).await),
        );
        t.add(&["chat:localClipFrame"], handler!(|ctx, channel, args| Ok(Value::Bool(true))));
        t.add(&["chat:photoFields"], handler!(|ctx, channel, args| Ok(Value::Bool(true))));
        t.add(&["chat:photoReceipts"], handler!(|ctx, channel, args| Ok(Value::Bool(true))));
        t.add(
            &["chat:generateImage"],
            handler!(|ctx, channel, args| {
                if args.len() != 1 {
                    return Err("Invalid image request: expected one request object".into());
                }
                ctx.image_turns.generate(ctx, arg(&args, 0)).await
            }),
        );
        t.add(
            crate::voice_turns::CHANNELS,
            handler!(|ctx, channel, args| crate::voice_turns::route(ctx, channel, &args).await),
        );
        t.add(
            crate::voice_phone::CHANNELS,
            handler!(|ctx, channel, args| crate::voice_phone::route(ctx, channel, &args).await),
        );
        t.add(
            crate::voice_redo::CHANNELS,
            handler!(|ctx, channel, args| crate::voice_redo::route(ctx, channel, &args).await),
        );
        t.add(
            crate::voice_transcribe::CHANNELS,
            handler!(|ctx, channel, args| crate::voice_transcribe::route(ctx, channel, &args).await),
        );
        t.add(
            crate::voice_convert::CHANNELS,
            handler!(|ctx, channel, args| crate::voice_convert::route(ctx, channel, &args).await),
        );
        t.add(
            crate::voice_edit::CHANNELS,
            handler!(|ctx, channel, args| crate::voice_edit::route(ctx, channel, &args).await),
        );
        t.add(
            crate::voice_over_redo::CHANNELS,
            handler!(|ctx, channel, args| crate::voice_over_redo::route(ctx, channel, &args).await),
        );
        t.add(
            crate::voice_over::CHANNELS,
            handler!(|ctx, channel, args| crate::voice_over::route(ctx, channel, &args).await),
        );
        register_routes!(t, storage_runners);
        register_routes!(t, storage_devtools);
        register_routes!(t, storage_footprints);
        register_routes!(t, storage);
        register_routes!(t, worktrees);
        register_routes!(t, providers);
        t.add(crate::oauth::CHANNELS, handler!(|ctx, channel, args| ctx.active_oauth().route(channel, &args).await));
        t.add(
            crate::connector_accounts::CHANNELS,
            handler!(|ctx, channel, args| ctx.active_connector_accounts().route(channel, &args).await),
        );
        t.add(
            crate::model_server::CHANNELS,
            handler!(|ctx, channel, args| ctx.server.clone().route(channel, &args).await),
        );
        register_routes!(t, agent_apps);
        register_routes!(t, app_config);
        t.add(
            crate::installs::CHANNELS,
            handler!(|ctx, channel, args| ctx.installs.clone().route(channel, &args).await),
        );
        t.add(
            crate::downloads::CHANNELS,
            handler!(|ctx, channel, args| ctx.downloads.clone().route(channel, &args).await),
        );
        t.add(
            crate::library::CHANNELS,
            handler!(|ctx, channel, args| {
                if channel == "engine:modelSetup" {
                    return ctx.library.model_setup(&args, ctx.server.status().await).await;
                }
                // A loaded model's file is open in its server, and Windows will not
                // delete an open file (os error 32), so it is unloaded first.
                if channel == "engine:deleteModel" {
                    let id = args.first().map(nekko_js::display).unwrap_or_default();
                    if ctx.server.model.loaded_ids().contains(&id)
                        && let Ok(Some(model)) = ctx.library.find(&id).await
                        && nekko_engine::library::can_delete(&model, args.get(1).and_then(Value::as_str))
                    {
                        ctx.server.model.unload(&id).await;
                    }
                }
                let id = args.first().map(nekko_js::display).unwrap_or_default();
                let checkpoint = channel == "engine:deleteModel"
                    && matches!(ctx.library.find(&id).await, Ok(Some(m)) if m["format"] == "safetensors");
                let out = ctx.library.clone().route(channel, &args).await;
                if checkpoint && matches!(&out, Ok(v) if v["ok"] == true) {
                    ctx.installs.forget_airllm_layers(&id);
                }
                out
            }),
        );
        t.add(
            crate::catalog::CHANNELS,
            handler!(|ctx, channel, args| crate::catalog::route(&ctx.catalog, &ctx.library, channel, &args).await),
        );
        t.add(
            crate::catalog::CHECK_CHANNELS,
            handler!(|ctx, _channel, args| crate::catalog::route_checks(&ctx.catalog, &ctx.library, &args).await),
        );
        register_routes!(t, tooling);
        // Elsewhere runner:* falls through to the unknown-channel reply.
        #[cfg(unix)]
        t.add(crate::runner::CHANNELS, handler!(|ctx, channel, args| ctx.runners.route(channel, &args).await));
        #[cfg(unix)]
        t.add(
            crate::runner::github_setup::CHANNELS,
            handler!(|ctx, channel, args| ctx.runners.route(channel, &args).await),
        );
        #[cfg(unix)]
        t.add(
            crate::runner::image::CHANNELS,
            handler!(|ctx, channel, args| ctx.runners.image_route(channel, &args).await),
        );
        #[cfg(unix)]
        t.add(
            crate::runner::linux_image::CHANNELS,
            handler!(|ctx, channel, _args| ctx.runners.linux_image_route(channel).await),
        );
        t.add(crate::telemetry::CHANNELS, handler!(|ctx, channel, args| crate::telemetry::route(channel, &args).await));
        t.add(
            crate::connections::CHANNELS,
            handler!(|ctx, channel, args| crate::connections::route(Some(&ctx.machine_dir), channel, &args).await),
        );
        t.add(crate::support::CHANNELS, handler!(|ctx, channel, _args| crate::support::route(ctx, channel).await));
        register_routes!(t, feedback);
        // An `agent_watch` call outside a turn.
        t.add(
            &["watch:tool"],
            handler!(|ctx, channel, args| {
                let id = str_arg(&args, 0).unwrap_or_default();
                ctx.profiles
                    .stores_of(id)
                    .watches
                    .tool(id, arg(&args, 1))
                    .await
                    .map(Value::String)
                    .or_else(|e| Ok(json!({ "error": e })))
            }),
        );
        t.add(
            &["session:nextWatch"],
            handler!(|ctx, channel, args| {
                let id = str_arg(&args, 0).unwrap_or_default();
                Ok(ctx.profiles.stores_of(id).watches.next_wake_at(id))
            }),
        );
        t.add(
            &["session:cancelWatch"],
            handler!(|ctx, channel, args| {
                let id = str_arg(&args, 0).unwrap_or_default();
                let watch = str_arg(&args, 1).unwrap_or_default();
                match ctx.turns.stop_background_watcher(id, watch) {
                    Some(true) => return Ok(Value::Null),
                    Some(false) => return Err("Claude Code is no longer running for this chat".into()),
                    None => {}
                }
                ctx.profiles.stores_of(id).watches.tool(id, &json!({ "action": "cancel", "id": watch })).await?;
                Ok(Value::Null)
            }),
        );
        t.add(
            &["session:watches"],
            handler!(|ctx, channel, args| {
                let id = str_arg(&args, 0).unwrap_or_default();
                let mut views = ctx.profiles.stores_of(id).watches.views(id);
                if let Some(all) = views.as_array_mut() {
                    all.extend(ctx.turns.harness.background_watcher_views(id));
                }
                Ok(views)
            }),
        );
        if native {
            t.add(
                crate::native::CHANNELS,
                handler!(|ctx, channel, args| match &ctx.native {
                    Some(native) => native.route(ctx, channel, &args).await,
                    None => Err(format!("unknown channel {channel}")),
                }),
            );
        }
        if desktop {
            t.add(
                crate::desktop::CHANNELS,
                handler!(|ctx, channel, args| match &ctx.desktop {
                    Some(desktop) => desktop.route(ctx, channel, &args).await,
                    None => Err(format!("unknown channel {channel}")),
                }),
            );
        }
        register_routes!(t, service_management);
        register_routes!(t, small_services);
        t.add(
            crate::sandbox::CHANNELS,
            handler!(|ctx, channel, args| ctx.sandboxes.clone().route(ctx, channel, &args).await),
        );
        t.add(
            crate::projects::CHANNELS,
            handler!(|ctx, channel, args| crate::projects::route(ctx, channel, &args).await),
        );
        t.add(
            crate::settings::CHANNELS,
            handler!(|ctx, channel, args| crate::settings::serve(ctx, channel, &args).await),
        );
        t.add(
            crate::settings::SHARED_FOLDER_CHANNELS,
            handler!(|ctx, channel, args| crate::settings::shared_folders(ctx, channel, &args).await),
        );
        t.add(
            crate::profiles::channels::CHANNELS,
            handler!(|ctx, channel, args| crate::profiles::channels::route(ctx, channel, &args).await),
        );
        t.add(
            nekko_cloud::CHANNELS,
            handler!(|ctx, channel, args| {
                let stores = ctx.profiles.active_stores().1;
                let result = stores.cloud.route(channel, &args).await;
                if channel == "fleet:list" && result.is_ok() {
                    let _ = tokio::task::spawn_blocking(move || stores.computers.refresh_account_twins(&stores.cloud))
                        .await;
                }
                result
            }),
        );
        t.add(crate::ocr::CHANNELS, handler!(|ctx, channel, args| ctx.ocr.route(channel, &args).await));
        t.add(crate::voice::CHANNELS, handler!(|ctx, channel, args| ctx.voice.route(channel, &args).await));
        t.add(
            crate::voice_vocab::CHANNELS,
            handler!(|ctx, channel, args| crate::voice_vocab::route(ctx, channel, &args).await),
        );
        t.add(crate::voice_packs::CHANNELS, handler!(|ctx, channel, args| ctx.voice_packs.route(channel, &args).await));
        // What the agent linked in a chat, for a phone (#1095).
        register_routes!(t, artifacts);
        {
            let h = handler!(|ctx, channel, args| crate::workspace::route(ctx, channel, &args).await);
            t.add(crate::workspace::CHANNELS, h);
            t.add(crate::workspace::DATA_CHANNELS, h);
        }
        register_routes!(t, logs);
        {
            let h = handler!(|ctx, channel, args| {
                // The Tasks and Workflows screens show the active profile's.
                ctx.profiles.active_stores().1.automation.route(channel, &args).await
            });
            t.add(crate::automation::TASK_CHANNELS, h);
            t.add(crate::automation::WORKFLOW_CHANNELS, h);
            t.add(crate::automation::TRAINING_CHANNELS, h);
            t.add(&[crate::automation::TRAINING_TOOL], h);
        }
        register_routes!(t, connectors);
        register_routes!(t, repos);
        register_routes!(t, saved_modes);
        register_routes!(t, todos);
        register_routes!(t, media_configurations);
        t.add(crate::remote::CHANNELS, handler!(|ctx, channel, args| ctx.remote.route(channel, &args).await));
        t.add(crate::messaging::CHANNELS, handler!(|ctx, channel, args| ctx.messaging.route(channel)));
        t.add(
            crate::runtimes::CHANNELS,
            handler!(|ctx, channel, args| crate::runtimes::route(ctx, &ctx.runtimes, channel, &args).await),
        );
        t.add(&[crate::machine::SUMMARY], handler!(|ctx, channel, args| Ok(crate::machine::summary(ctx).await)));
        t.add(
            crate::machine::CHANNELS,
            handler!(|ctx, channel, args| {
                crate::machine::route(&ctx.machine, Some(&ctx.library), channel, &args).await
            }),
        );
        register_routes!(t, customizations);
        register_routes!(t, notebook);
        register_routes!(t, plugins);
        register_routes!(t, activity);
        register_routes!(t, fleet_allocation);
        register_routes!(t, fleet_setup);
        register_routes!(t, processes);
        t.add(crate::servers::CHANNELS, handler!(|ctx, channel, args| crate::servers::route(channel, &args).await));
        t.add(
            crate::simulators::CHANNELS,
            handler!(|ctx, channel, args| crate::simulators::route(channel, &args).await),
        );
        t.add(crate::background::CHANNELS, handler!(|ctx, channel, args| Ok(ctx.turns.background_state())));
        t.add(&["resource:queue"], handler!(|ctx, channel, args| ctx.resource_queue.route(&args).await));
        t.add(
            SESSION_CHANNELS,
            handler!(|ctx, channel, args| {
                // An import files ChatGPT chats under an account; which ChatGPT accounts are
                // signed in here is read from settings and the stored tokens (#2259, Q8).
                if matches!(channel, "sessions:previewImport" | "sessions:import") {
                    let settings = crate::settings::current(ctx).await;
                    let oauth = ctx.active_oauth();
                    let connected = crate::import::connected_chatgpt(&settings, |key| oauth.stored(key));
                    // Imported chats go to the active profile, as a new chat does.
                    let (store, request, channel) = (ctx.active_sessions(), arg(&args, 0).clone(), channel.to_string());
                    return tokio::task::spawn_blocking(move || match channel.as_str() {
                        "sessions:import" => crate::import::import(&store, &request, &connected),
                        _ => crate::import::preview(&store, &request, &connected),
                    })
                    .await
                    .map_err(|e| e.to_string())?;
                }
                // A sweep never stops or deletes a chat whose host has a draft, even
                // if the window's cached summary predates the most recent draft write.
                if channel == "session:delete" && args.len() > 1 {
                    let id = str_arg(&args, 0).ok_or("Invalid chat id.")?.to_string();
                    if args.len() != 2 || args[1] != json!({ "onlyIfNoComposerDraft": true }) {
                        return Err("Invalid delete options.".into());
                    }
                    let stores = ctx.profiles.stores_of(&id);
                    let deleting = tokio::task::spawn_blocking(move || {
                        let data = stores.sessions.dir().parent().unwrap_or_else(|| std::path::Path::new(""));
                        stores.sessions.delete_tree_without_composer_draft(&id, |id| {
                            crate::audit::delete(data, id);
                            remove_chat_data(data, id);
                            // Its temp folder and saved tool outputs (#5400); only when the chat goes.
                            nekko_tools::procenv::remove_chat_scratch(data, id);
                            delete_agent_log(Some(&stores.agent_logs), id)
                        })
                    })
                    .await
                    .map_err(|e| e.to_string())??;
                    close_children(ctx, &deleting).await;
                    for id in &deleting {
                        ctx.turns.secrets.forget(id);
                        ctx.turns.secure_runs.forget(id);
                    }
                    stop_chats(ctx, &deleting).await?;
                    return Ok(Value::Null);
                }
                // A deleted chat's sub-agents go with it (session_op), found
                // now, while their parent is still there to find them by.
                let deleting = match args.first().and_then(Value::as_str) {
                    Some(id) if channel == "session:delete" => chat_tree(ctx, id).await,
                    _ => Vec::new(),
                };
                // A deleted Claude Agent chat's Claude Code child goes with it.
                close_children(ctx, &deleting).await;
                for id in &deleting {
                    ctx.turns.secrets.forget(id);
                    ctx.turns.secure_runs.forget(id);
                }
                let closing = channel == "session:delete"
                    || (channel == "session:setOptions"
                        && arg(&args, 1).get("archivedAt").is_some_and(|v| !v.is_null()));
                let id = str_arg(&args, 0).unwrap_or_default().to_string();
                // Not while a sub-agent below it is still working: archiving would stop it.
                if closing && channel == "session:setOptions" {
                    let (store, root, busy) = (ctx.sessions_of(&id), id.clone(), busy_chats(ctx));
                    let kids = tokio::task::spawn_blocking(move || working_subagents(&root, &store.summaries(), &busy))
                        .await
                        .map_err(|e| e.to_string())?;
                    if !kids.is_empty() {
                        return Err(subagents_working_message(&kids));
                    }
                }
                // Continue at the limit's reset, or not any more (limit_resume.rs).
                let failure_changed = channel == "session:setOptions" && arg(&args, 1).get("turnFailure").is_some();
                let protected: Option<ProtectedSession> = if channel == "sessions:clearHistory" {
                    let (turns, image_turns, admission) =
                        (ctx.turns.clone(), ctx.image_turns.clone(), ctx.admission.clone());
                    Some(Arc::new(move |id| {
                        turns.running_sessions().iter().any(|running| running == id)
                            || image_turns.running_sessions().iter().any(|running| running == id)
                            || admission.is_admitting(id)
                    }))
                } else {
                    None
                };
                let receipt = channel == "session:setOptions" && arg(&args, 1).get("reviewedReply").is_some();
                // An answered automation card (#5804) is not listed, but every open copy of the chat shows it.
                let relisted = channel == "session:setOptions"
                    && LISTED_OPTIONS.iter().chain(&["automationAnswers"]).any(|k| arg(&args, 1).get(*k).is_some());
                let result = match channel {
                    "session:fork" if from_elsewhere(ctx, &id).await => fork_here(ctx, &id, &args).await?,
                    _ => session_ops(ctx, protected, channel, args).await?,
                };
                // Whoever asked (this window, a phone, another computer), every list showing the chat follows.
                if (receipt && result == Value::Bool(true)) || (relisted && result.is_object()) {
                    ctx.hub.publish("agent:event", json!({ "type": "session_meta", "sessionId": id }), false);
                }
                if matches!(channel, "chat:queue" | "chat:dequeue" | "chat:editQueued") && !result.is_null() {
                    ctx.hub.publish("agent:event", json!({ "type": "session_meta", "sessionId": id }), false);
                }
                if failure_changed {
                    crate::limit_resume::follow(ctx, &id, &result);
                }
                if !deleting.is_empty() {
                    stop_chats(ctx, &deleting).await?;
                } else if closing {
                    // An archived chat's Claude Code child and agent-app process
                    // end with it, and its sub-agents' (archived along), once
                    // their turns are stopped, rather than idling to the reap.
                    // Restoring it resumes the conversation (`--resume`).
                    let tree = chat_tree(ctx, &id).await;
                    stop_chats(ctx, &tree).await?;
                    close_children(ctx, &tree).await;
                }
                Ok(result)
            }),
        );
        {
            let h = handler!(|ctx, channel, args| match crate::engine::route(&ctx.engine, channel, &args).await {
                Some(r) => r,
                None => Err(format!("unknown channel {channel}")),
            });
            t.add(crate::engine::CHANNELS, h);
            t.add(crate::decide::CHANNELS, h);
        }
        t.add(
            crate::remote_image::CHANNELS,
            handler!(|ctx, channel, args| match crate::remote_image::route(ctx, channel, &args).await {
                Some(r) => r,
                None => Err(format!("unknown channel {channel}")),
            }),
        );
        t.add(
            crate::skill_ranking::CHANNELS,
            handler!(|ctx, channel, args| crate::skill_ranking::route(ctx, channel, &args).await),
        );
        t.add(
            crate::skill_sources::CHANNELS,
            handler!(|ctx, channel, args| match crate::skill_sources::route(ctx, channel, &args).await {
                Some(r) => r,
                None => Err(format!("unknown channel {channel}")),
            }),
        );
        // The Local Web UI's GitHub review (repository_review.rs).
        t.add(
            &["repository:review"],
            handler!(|ctx, channel, args| crate::repository_review::review(ctx, arg(&args, 0)).await),
        );
        // Git panel: PR/MR list, threads, merge, hygiene and cleanup (`gitPanel:*`).
        t.add(
            crate::git_panel::CHANNELS,
            handler!(|ctx, channel, args| ctx.git_panel.route(ctx, channel, &args).await),
        );
        debug_assert!(t.twice.is_empty(), "channels registered twice: {:?}", t.twice);
        t
    }
}

/// Answer one call from the daemon's own services ([`Caller::Daemon`]).
pub async fn route(ctx: &Ctx, channel: &str, args: Vec<Value>) -> Result<Value, String> {
    route_as(ctx, &Caller::Daemon, channel, args).await
}

/// Answer one call from `caller`: a caller bound to one profile is checked
/// and runs on that profile's view, and its reply is narrowed to it
/// (callers.rs); then the checks every caller gets, then the handler.
pub async fn route_as(ctx: &Ctx, caller: &Caller, channel: &str, mut args: Vec<Value>) -> Result<Value, String> {
    scope_summary_args(caller, channel, &mut args);
    admit_dependency_preparation(caller, channel)?;
    if crate::projects::CHANNELS.contains(&channel) && !matches!(caller, Caller::Window | Caller::LocalWebUi) {
        return Err(format!("{channel} is only available in the app."));
    }
    // The window, the Local Web UI and the CLI were checked where they can be
    // asked to confirm (wire.rs).
    if matches!(caller, Caller::ApiToken { .. }) && crate::security::action_of(channel).is_some() {
        let (security, ch) = (ctx.security.clone(), channel.to_string());
        tokio::task::spawn_blocking(move || security.refuse_unattended(&ch)).await.map_err(|e| e.to_string())??;
    }
    if matches!(caller, Caller::Phone) && channel == "fleet:setAllocation" {
        crate::fleet_allocation::admit_phone(ctx).await?;
        args.resize(1, Value::Null);
        args.push(json!(true));
    }
    let bound = callers::admit(ctx, caller, channel, &mut args)?;
    if channel == "session:create" {
        // The third argument is internal. Never take origin from a client.
        args.resize(2, Value::Null);
        args.push(json!(matches!(caller, Caller::ApiToken { .. })));
    }
    match bound {
        // Paired computers arrive as Phone after their device gate. They can
        // change the reset time, not author a failure. Dismiss (null) is a clear.
        None if matches!(caller, Caller::Phone)
            && channel == "session:setOptions"
            && arg(&args, 1).get("turnFailure").is_some_and(|f| !f.is_null()) =>
        {
            let id = str_arg(&args, 0).ok_or("Missing chat id")?;
            crate::limit_resume::set_remote(ctx, id, args[1]["turnFailure"].clone()).await
        }
        None => {
            let mut out = route_unchecked(ctx, channel, args).await?;
            if matches!(channel, "sessions:list" | "sessions:summaries")
                && matches!(caller, Caller::Window | Caller::LocalWebUi | Caller::Phone)
                && let Some(rows) = out.as_array_mut()
            {
                rows.retain(|row| row.get("apiCreated") != Some(&Value::Bool(true)));
            }
            // What waits on a phone matches its list: a chat it cannot show never counts.
            if channel == "chat:pending"
                && matches!(caller, Caller::Phone)
                && let Some(waits) = out.as_object_mut()
            {
                waits.retain(|_, w| w.get("apiCreated") != Some(&Value::Bool(true)));
            }
            // The app's list leaves these chats out, so their waits bring the name (#6333).
            if channel == "chat:pending"
                && matches!(caller, Caller::Window | Caller::LocalWebUi)
                && let Some(waits) = out.as_object_mut()
            {
                for (id, wait) in waits.iter_mut().filter(|(_, w)| w.get("apiCreated") == Some(&Value::Bool(true))) {
                    if let Some(title) =
                        ctx.profiles.stores_of(id).sessions.summary(id).and_then(|s| s.get("title").cloned())
                    {
                        wait["title"] = title;
                    }
                }
            }
            Ok(out)
        }
        Some(bound) => {
            let out = route_unchecked(&bound, channel, args).await?;
            Ok(callers::redact(ctx, caller, channel, out))
        }
    }
}

fn admit_dependency_preparation(caller: &Caller, channel: &str) -> Result<(), String> {
    if channel == crate::dependency_manager::CHANNEL && !matches!(caller, Caller::Window | Caller::LocalWebUi) {
        return Err("Dependency preparation requires an authenticated local app request.".into());
    }
    Ok(())
}

// Save scope changes behind a revocation guard. By the time handlers mutate
// a checkout or its saved policy, running commands have already been signaled
// and a concurrent Run cannot claim an approval for the old scope.
async fn dependency_scope_change<'a>(
    ctx: &'a Ctx,
    channel: &str,
    args: &[Value],
) -> Option<crate::dependency_manager::ScopeChange<'a>> {
    let states = &ctx.turns.dependency_setup;
    let changed = match channel {
        "settings:update"
            if ["workspaces", "providers", "connections"].iter().any(|k| arg(args, 0).get(*k).is_some()) =>
        {
            None
        }
        "settings:reset"
        | "profiles:resolveSharedFolder"
        | "dependencyProjects:create"
        | "storage:removeWorktrees"
        | "chatWorktrees:remove" => None,
        "session:delete" | "session:setOptions"
            if channel == "session:delete" || arg(args, 1).get("archivedAt").is_some() =>
        {
            Some(chat_tree(ctx, str_arg(args, 0)?).await)
        }
        "session:setOptions" if crate::dependency_manager::changes_session_scope(arg(args, 1)) => {
            Some(vec![str_arg(args, 0)?.to_owned()])
        }
        "session:setWorkspace" | "session:setSupportingWorkspaces" => Some(vec![str_arg(args, 0)?.to_owned()]),
        _ => return None,
    };
    Some(states.change(changed))
}

/// Only the desktop socket can opt in to final-reply excerpts. The relay already
/// drops summary arguments from phones and paired computers at its own gate.
fn scope_summary_args(caller: &Caller, channel: &str, args: &mut Vec<Value>) {
    if channel == "sessions:summaries" && !matches!(caller, Caller::Window) {
        args.truncate(1);
    }
}

/// The checks every caller gets, then the channel's handler.
async fn route_unchecked(ctx: &Ctx, channel: &str, args: Vec<Value>) -> Result<Value, String> {
    let _foreground = crate::dependency_manager::pilots::foreground(ctx, channel, &args).await;
    if channel == "session:setOptions"
        && ["executionMode", "gitIsolation"].iter().any(|key| arg(&args, 1).get(*key).is_some())
    {
        let id = str_arg(&args, 0).unwrap_or_default();
        let busy = ctx.turns.running_sessions().iter().any(|s| s == id) || ctx.admission.is_admitting(id);
        if busy {
            return Err("Wait for the current reply to finish before changing this chat's Git isolation.".into());
        }
    }
    if matches!(channel, "terminal:create" | "mcp:call" | "ssh:open") {
        // `ssh:open(alias, opts)` carries its options second.
        let opts = arg(&args, if channel == "ssh:open" { 1 } else { 0 });
        if opts.get("executionMode").and_then(Value::as_str) == Some("sandbox") {
            return Err(format!("{channel} cannot execute sandbox work natively; use the host container router"));
        }
        let session_id = opts
            .get("sessionId")
            .and_then(Value::as_str)
            .or_else(|| if channel == "mcp:call" { str_arg(&args, 1) } else { None });
        if let Some(id) = session_id {
            let (store, sid) = (ctx.sessions_of(id), id.to_string());
            // Only the chat's own fields are read: its transcript is skipped, off the async workers.
            let session = tokio::task::spawn_blocking(move || store.meta(&sid))
                .await
                .map_err(|e| e.to_string())?
                .ok_or("Session not found")?;
            if session.get("id").and_then(Value::as_str) != Some(id) || !session.messages_array {
                return Err("Cannot verify session execution mode: session not found".into());
            }
            if session.get("executionMode").and_then(Value::as_str) == Some("sandbox") {
                return Err(format!("{channel} is unsupported for sandbox sessions; use the host container router"));
            }
        }
    }
    let _scope_change = dependency_scope_change(ctx, channel, &args).await;
    match ctx.routes.get(channel) {
        Some(handler) => handler(ctx, channel, args).await,
        None => Err(format!("unknown channel {channel}")),
    }
}

/// `chat:abort`: stop the daemon's turn at once (and its image turn and its
/// admission) and the chat's dev servers.
pub async fn stop_chat(ctx: &Ctx, session_id: &str) -> Result<Value, String> {
    // Include detached delegated descendants: their parent turn may already have ended.
    // Found from the cached summaries, off the async threads: reading every chat
    // file here (list_meta) made Close and Archive wait seconds on a big folder (#3120).
    stop_chats(ctx, &chat_tree(ctx, session_id).await).await
}

/// A chat and its sub-agents at any depth, from the cached summaries.
async fn chat_tree(ctx: &Ctx, session_id: &str) -> Vec<String> {
    // Sub-agents are in their parent's profile.
    let (store, root) = (ctx.sessions_of(session_id), session_id.to_string());
    tokio::task::spawn_blocking(move || chat_and_descendants(&root, &store.summaries()))
        .await
        .unwrap_or_else(|_| vec![session_id.to_string()])
}

/// [`stop_chat`] for chats already found.
async fn stop_chats(ctx: &Ctx, ids: &[String]) -> Result<Value, String> {
    for id in ids {
        ctx.admission.abort(id);
        ctx.turns.dependency_setup.cancel_session(id);
        ctx.image_turns.abort(id);
        ctx.turns.abort_session(id);
        ctx.turns.processes.kill_session(id);
        ctx.profiles.stores_of(id).watches.cancel_session(id).await?;
    }
    Ok(Value::Null)
}

/// End the chats' Claude Code children and agent-app processes (a delete or
/// an archive). Each waits for its chat's turn, if one is still unwinding.
async fn close_children(ctx: &Ctx, ids: &[String]) {
    for id in ids {
        ctx.turns.harness.close(id).await;
        ctx.turns.agent_apps.close(id).await;
    }
}

///The chats with a turn (or an image turn) running.
pub fn running_chats(ctx: &Ctx) -> Vec<String> {
    let mut ids: Vec<String> = Vec::new();
    for id in ctx.turns.running_sessions().into_iter().chain(ctx.image_turns.running_sessions()) {
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    ids
}

/// At startup: archive the sub-agents an archive left live under their parent
/// before archiving took sub-agents along (#3958), at their parent's time, so
/// restoring the parent brings them back with it. Returns how many it archived.
pub fn archive_orphaned_subagents(store: &nekko_store::SessionStore) -> usize {
    let chats = store.summaries();
    let at = |c: &Value| c.get("archivedAt").filter(|v| nekko_js::truthy(Some(v))).cloned();
    let by_id: HashMap<&str, &Value> =
        chats.iter().filter_map(|c| Some((c.get("id").and_then(Value::as_str)?, c))).collect();
    let mut done: HashSet<String> = HashSet::new();
    for chat in &chats {
        let Some(id) = chat.get("id").and_then(Value::as_str) else { continue };
        let parent = chat.get("parentSessionId").and_then(Value::as_str).and_then(|p| by_id.get(p));
        let Some(parent_at) = parent.and_then(|p| at(p)) else { continue };
        if at(chat).is_some() || done.contains(id) {
            continue;
        }
        // It and everything still live below it, at its parent's time.
        for kid in chat_and_descendants(id, &chats) {
            if by_id.get(kid.as_str()).is_none_or(|c| at(c).is_some()) || !done.insert(kid.clone()) {
                continue;
            }
            if let Err(e) = store.set_options(&kid, &json!({ "archivedAt": parent_at })) {
                eprintln!("nekkod: could not archive sub-agent {kid} with its archived parent: {e}");
                done.remove(&kid);
            }
        }
    }
    done.len()
}

/// The chats at work: a turn or image turn running, or waiting on an answer.
fn busy_chats(ctx: &Ctx) -> HashSet<String> {
    let mut busy: HashSet<String> = running_chats(ctx).into_iter().collect();
    busy.extend(ctx.turns.pending.snapshot().as_object().into_iter().flat_map(|m| m.keys().cloned()));
    busy
}

/// The chat options that decide where a chat sits in a list and how it reads there. A change to one
/// is announced (`session_meta`), so other windows and connected computers don't keep the old row.
pub(crate) const LISTED_OPTIONS: &[&str] = &["title", "pinned", "archivedAt", "tags", "chatGroup", "order"];

/// The sub-agents below `root`, at any depth, still working and not archived,
/// as (id, title). Archiving a chat takes its sub-agents with it and stops
/// them, so a chat with any cannot be archived until they finish.
pub fn working_subagents(root: &str, chats: &[Value], busy: &HashSet<String>) -> Vec<(String, String)> {
    let by_id: HashMap<&str, &Value> =
        chats.iter().filter_map(|c| Some((c.get("id").and_then(Value::as_str)?, c))).collect();
    chat_and_descendants(root, chats)
        .into_iter()
        .skip(1)
        .filter(|id| busy.contains(id))
        .filter_map(|id| {
            let chat = by_id.get(id.as_str())?;
            if nekko_js::truthy(chat.get("archivedAt")) {
                return None;
            }
            let title = chat.get("title").and_then(Value::as_str).unwrap_or_default().to_string();
            Some((id, title))
        })
        .collect()
}

/// Why a chat with [`working_subagents`] was not archived; the desktop's
/// popup says the same (`subagentsWorkingMessage`).
pub fn subagents_working_message(kids: &[(String, String)]) -> String {
    let named: Vec<String> =
        kids.iter().map(|(_, t)| format!("\"{}\"", if t.is_empty() { "Sub-agent" } else { t })).collect();
    if named.len() == 1 {
        format!(
            "The sub-agent {} is still working. It must complete its work before you can archive this chat.",
            named[0]
        )
    } else {
        format!(
            "{} sub-agents are still working: {}. They must complete their work before you can archive this chat.",
            named.len(),
            named.join(", ")
        )
    }
}

/// `chat:activity`: how many chats are working, by where they are in the
/// agent loop, as the Agent board groups them (`statusGroupOf` in
/// agentPanelView.ts). The `npm run dev` status line reads it every second, so
/// it touches no chat files.
pub fn chat_activity(ctx: &Ctx) -> Value {
    let waiting = ctx.turns.pending.snapshot();
    let waiting: HashSet<&str> =
        waiting.as_object().map(|m| m.keys().map(String::as_str).collect()).unwrap_or_default();
    activity_counts(&ctx.turns.running_phases(), &waiting, &ctx.image_turns.running_sessions())
}

/// [`chat_activity`] from what is running: a chat waiting on an answer or an
/// approval needs input; one checking or landing its work is verifying;
/// anything else working (reading, editing, making a picture, a turn that has
/// only just started) is building.
fn activity_counts(turns: &[(String, Option<&str>)], waiting: &HashSet<&str>, images: &[String]) -> Value {
    let (mut building, mut verifying, mut input) = (0, 0, 0);
    let mut seen: HashSet<&str> = HashSet::new();
    for (id, phase) in turns {
        if !seen.insert(id) {
            continue;
        }
        match phase {
            _ if waiting.contains(id.as_str()) => input += 1,
            Some("verifying" | "shipping") => verifying += 1,
            _ => building += 1,
        }
    }
    building += images.iter().filter(|id| seen.insert(id)).count();
    json!({ "building": building, "verifying": verifying, "input": input })
}

/// Merge the host's pending input with the daemon's, the daemon's winning
/// field by field (`mergePending` in daemon-turn.ts).
fn merge_pending(host: Value, daemon: Value) -> Value {
    let mut out = host.as_object().cloned().unwrap_or_default();
    for (id, p) in daemon.as_object().cloned().unwrap_or_default() {
        let mut entry = match out.get(&id) {
            Some(Value::Object(m)) => m.clone(),
            _ => {
                let mut m = serde_json::Map::new();
                m.insert("sessionId".into(), json!(id));
                m
            }
        };
        for (k, v) in p.as_object().cloned().unwrap_or_default() {
            if !v.is_null() {
                entry.insert(k, v);
            }
        }
        out.insert(id, Value::Object(entry));
    }
    Value::Object(out)
}

fn terminal_op(ctx: &Ctx, channel: &str, id: &str, args: &[Value]) -> Result<Value, String> {
    let reg = &ctx.terminals;
    match channel {
        "terminal:update" => {
            let patch = arg(args, 1);
            reg.update(
                id,
                UpdatePatch {
                    workspace_id: patch.get("workspaceId").map(|v| v.as_str().map(str::to_string)),
                    order: patch.get("order").and_then(Value::as_f64),
                    title: patch.get("title").and_then(Value::as_str).map(str::to_string),
                },
            );
            Ok(Value::Null)
        }
        "terminal:write" => {
            if let Some(data) = str_arg(args, 1) {
                reg.write(id, data.as_bytes());
            }
            Ok(Value::Null)
        }
        "terminal:resize" => {
            let cols = arg(args, 1).as_u64().unwrap_or(80).min(u16::MAX as u64) as u16;
            let rows = arg(args, 2).as_u64().unwrap_or(24).min(u16::MAX as u64) as u16;
            reg.resize(id, cols, rows);
            Ok(Value::Null)
        }
        "terminal:run" => {
            if let Some(cmd) = str_arg(args, 1) {
                reg.run(id, cmd);
            }
            Ok(Value::Null)
        }
        "terminal:signal" => {
            reg.interrupt(id);
            Ok(Value::Null)
        }
        "terminal:close" => {
            reg.close(id);
            Ok(Value::Null)
        }
        _ => Err(format!("unknown channel {channel}")),
    }
}

/// Where a new terminal starts: the explicit directory, else the project's,
/// else the first project's, else home. Needs the user's settings, which the
/// TS host still owns.
fn resolve_cwd(settings: &Value, workspace_id: Option<&str>, cwd: Option<&str>) -> PathBuf {
    if let Some(c) = cwd.filter(|c| Path::new(c).is_dir()) {
        return c.into();
    }
    let workspaces = settings.get("workspaces").and_then(Value::as_array).cloned().unwrap_or_default();
    let path_of = |w: &Value| w.get("path").and_then(Value::as_str).map(str::to_string);
    if let Some(id) = workspace_id
        && let Some(p) = workspaces
            .iter()
            .find(|w| w.get("id").and_then(Value::as_str) == Some(id))
            .and_then(path_of)
            .filter(|p| Path::new(p).is_dir())
    {
        return p.into();
    }
    if let Some(p) = workspaces.first().and_then(path_of).filter(|p| Path::new(p).is_dir()) {
        return p.into();
    }
    nekko_js::home_dir().unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| ".".into()))
}

/// The scroll-back cap a snapshot call asks for: `terminal:tail(id, maxBytes?)`
/// always caps (64 KB unless named, never over `TAIL_MAX`),
/// `terminal:snapshot(id, { maxBytes })` only when asked.
fn tail_bytes(channel: &str, args: &[Value]) -> Option<usize> {
    if channel == "terminal:tail" {
        let asked = arg(args, 1).as_u64().map(|n| n as usize).unwrap_or(TAIL_DEFAULT);
        return Some(asked.min(TAIL_MAX));
    }
    arg(args, 1).get("maxBytes").and_then(Value::as_u64).map(|n| n as usize)
}

/// `{ info, buffer, cols, rows }` for a daemon pty, the buffer capped to its
/// last `max` bytes (with `truncated` and `totalBytes`) when asked.
fn native_snapshot(reg: &Registry, id: &str, max: Option<usize>) -> Value {
    let (s, total) = match max {
        Some(max) => match reg.tail(id, max) {
            Some((s, total)) => (s, Some(total)),
            None => return Value::Null,
        },
        None => match reg.snapshot(id) {
            Some(s) => (s, None),
            None => return Value::Null,
        },
    };
    let mut out = json!({
        "info": s.info,
        "buffer": String::from_utf8_lossy(&s.buffer),
        "cols": s.cols,
        "rows": s.rows,
    });
    if let Some(total) = total {
        out["truncated"] = json!(s.buffer.len() < total);
        out["totalBytes"] = json!(total);
    }
    out
}

/// Cap an already-built snapshot's `buffer` (an agent log's) the same way.
fn cap_buffer(mut snap: Value, max: usize) -> Value {
    let Some(buffer) = snap.get("buffer").and_then(Value::as_str) else { return snap };
    let bytes = buffer.as_bytes();
    let cut = nekko_term::tail_cut(bytes, max);
    // `tail_cut` never starts inside a UTF-8 character.
    let tail = String::from_utf8_lossy(&bytes[cut..]).into_owned();
    let total = bytes.len();
    snap["truncated"] = json!(cut > 0);
    snap["totalBytes"] = json!(total);
    snap["buffer"] = json!(tail);
    snap
}

/// `terminal:attach(id, { id, kind?, name? })`: a remote viewer (a phone)
/// is watching this terminal. Returns the terminal's viewers.
fn attach_viewer(reg: &Registry, id: &str, viewer: &Value) -> Result<Value, String> {
    if is_agent(id) {
        return Err("Agent command logs do not track viewers.".into());
    }
    let viewer_id =
        viewer.get("id").and_then(Value::as_str).filter(|v| !v.is_empty()).ok_or("A viewer needs an id.")?;
    let kind = viewer.get("kind").and_then(Value::as_str).filter(|k| !k.is_empty()).unwrap_or("phone");
    let name = viewer.get("name").and_then(Value::as_str).map(|n| n.chars().take(80).collect::<String>());
    let viewers = reg.attach_viewer(id, TerminalViewer::new(viewer_id, kind, name)).ok_or("Terminal not found")?;
    Ok(serde_json::to_value(viewers).unwrap_or(json!([])))
}

/// `terminal:detach(id, viewerId)`: the viewer left that terminal; returns its
/// viewers. `terminal:detach(null, viewerId)`: it left every terminal (its
/// connection dropped); returns the ids it was attached to.
fn detach_viewer(reg: &Registry, id: Option<&str>, viewer_id: &str) -> Result<Value, String> {
    if viewer_id.is_empty() {
        return Err("A viewer needs an id.".into());
    }
    match id {
        Some(id) => {
            let viewers = reg.detach_viewer(id, viewer_id).ok_or("Terminal not found")?;
            Ok(serde_json::to_value(viewers).unwrap_or(json!([])))
        }
        None => Ok(json!(reg.detach_viewer_everywhere(viewer_id))),
    }
}

/// `ssh:open(alias, { cols, rows, sessionId?, workspaceId? })`: a terminal
/// running the system `ssh` to a host alias from `~/.ssh/config`. The alias
/// must be one the config lists; it is passed as its own argument.
async fn open_ssh(ctx: &Ctx, alias: &str, opts: &Value) -> Result<Value, String> {
    let home = nekko_js::home_dir().ok_or("No home folder to read ~/.ssh/config from.")?;
    let alias = alias.to_string();
    let found = tokio::task::spawn_blocking(move || {
        let hosts = nekko_term::read_ssh_hosts(&home);
        nekko_term::ssh_shell(&hosts, &alias, nekko_term::find_ssh().as_deref()).map(|shell| (shell, home))
    })
    .await
    .map_err(|e| e.to_string())?;
    let (shell, home) = found?;
    let s = |k: &str| opts.get(k).and_then(Value::as_str).map(str::to_string);
    let spec = CreateSpec {
        title: Some(shell.label.clone()),
        workspace_id: s("workspaceId"),
        session_id: s("sessionId"),
        cwd: home,
        shell,
        cols: dim(opts, "cols", 80),
        rows: dim(opts, "rows", 24),
        env: Vec::new(),
    };
    Ok(serde_json::to_value(ctx.terminals.create(spec)).unwrap_or(Value::Null))
}

fn dim(opts: &Value, key: &str, default: u16) -> u16 {
    opts.get(key).and_then(Value::as_u64).map(|n| n.clamp(1, 1000) as u16).unwrap_or(default)
}

async fn create_terminal(ctx: &Ctx, opts: &Value) -> Result<Value, String> {
    let settings = crate::settings::current(ctx).await;
    let s = |k: &str| opts.get(k).and_then(Value::as_str);
    let cwd = resolve_cwd(&settings, s("workspaceId"), s("cwd"));
    if cwd.to_str().is_some_and(crate::dependency_manager::reserved_cwd) {
        return Err("The interactive terminal has no managed dependency launch path. Use built-in chat tools for this checkout.".into());
    }
    let shell = resolve_shell(s("shell"), settings.get("defaultShellPath").and_then(Value::as_str));
    // `claudeAccount`: a terminal for signing in to a second Claude Code
    // account, so a `claude` typed there uses that account's folder. Only a
    // checked account name is accepted, never a path or other variables.
    let mut env = match nekko_harness::account_config_dir(s("claudeAccount"))? {
        Some(dir) => vec![("CLAUDE_CONFIG_DIR".to_string(), dir.to_string_lossy().into_owned())],
        None => Vec::new(),
    };
    // `agentEnv`: an agent app opened on Nekko's models gets the Model Server's
    // address and key as variables of this one terminal, never written to a file.
    if let Some(wanted) = opts.get("agentEnv") {
        env.extend(crate::agent_apps::terminal_env(ctx, wanted).await?);
    }
    let spec = CreateSpec {
        title: s("title").map(str::to_string),
        workspace_id: s("workspaceId").map(str::to_string),
        session_id: s("sessionId").map(str::to_string),
        cwd,
        shell,
        cols: dim(opts, "cols", 80),
        rows: dim(opts, "rows", 24),
        env,
    };
    Ok(serde_json::to_value(ctx.terminals.create(spec)).unwrap_or(Value::Null))
}

/// Mirror the registry's events onto the JSON bus as `terminal:event`.
pub fn forward_terminal_events(ctx: &Ctx) {
    let mut rx = ctx.terminals.events();
    let hub = ctx.hub.clone();
    tokio::spawn(async move {
        loop {
            match rx.recv().await {
                Ok(RegistryEvent::Data { id, text }) => {
                    hub.publish("terminal:event", json!({ "type": "data", "terminalId": id, "data": text }), true)
                }
                Ok(RegistryEvent::Exit { id, code }) => {
                    hub.publish("terminal:event", json!({ "type": "exit", "terminalId": id, "code": code }), false)
                }
                Ok(RegistryEvent::Viewers { id, viewers }) => {
                    hub.publish("terminal:viewers", json!({ "terminalId": id, "viewers": viewers }), false)
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(_) => break,
            }
        }
    });
}

/// Most chats one `sessions:finderText` call answers for.
const FINDER_TEXT_MAX: usize = 200;

/// The channels `nekko-store` serves when the daemon knows the data dir.
/// Running-turn checkpoints still stay with the TS host (PF14).
const SESSION_CHANNELS: &[&str] = &[
    "sessions:summaries",
    "sessions:finderText",
    "sessions:list",
    "sessions:clear",
    "sessions:clearHistory",
    "sessions:historyUsage",
    "sessions:purgeArchived",
    "sessions:previewImport",
    "sessions:import",
    "sessions:undoImport",
    "sessions:importBatches",
    "session:get",
    "session:getComposerDraft",
    "session:setComposerDraft",
    "session:blob",
    "session:page",
    "session:toolOutput",
    "session:photo",
    "session:images",
    "session:delete",
    "session:setOptions",
    "session:setWorkspace",
    "session:setSupportingWorkspaces",
    "session:setAttachments",
    "session:truncate",
    "session:fork",
    "spec:setLinked",
    "chat:queue",
    "chat:dequeue",
    "chat:editQueued",
];

/// `createSession(workspaceId, parentSessionId, supportingWorkspaceIds)` with
/// the host's check that the folder is one of the user's (`Workspace not
/// found`): the settings' execution mode, Git management and default saved
/// mode for a top-level chat, the parent's checkout for a sub-agent's.
pub async fn create_session(
    ctx: &Ctx,
    workspace_id: Option<&str>,
    parent_id: Option<&str>,
    supporting: Option<Value>,
) -> Result<Value, String> {
    create_session_in(ctx, None, workspace_id, parent_id, supporting, false).await
}

/// [`create_session`] in `profile` when it is one of the profiles: a
/// scheduled task's or a workflow's run chat, made in its creator's profile
/// whichever is active. A sub-agent is always made in its parent's profile,
/// any other chat in the active one.
pub async fn create_session_in(
    ctx: &Ctx,
    profile: Option<&str>,
    workspace_id: Option<&str>,
    parent_id: Option<&str>,
    supporting: Option<Value>,
    api_created: bool,
) -> Result<Value, String> {
    // Else the active one, named here: a caller bound to one profile has its
    // own "active" profile, which the settings' `activeProfileId` is not.
    let active = ctx.profiles.active();
    let profile = profile.filter(|p| ctx.profiles.ids().iter().any(|id| id == p)).or(Some(active.as_str()));
    let (store, settings) = match (parent_id, profile) {
        (Some(parent), _) => (ctx.sessions_of(parent), crate::settings::of_chat(ctx, parent).await),
        (None, Some(p)) => {
            let mut settings = crate::settings::current_for(ctx, p).await;
            // The store stamps a top-level chat with `activeProfileId`: this one's.
            if let Some(s) = settings.as_object_mut() {
                s.insert("activeProfileId".into(), json!(p));
            }
            (ctx.profiles.stores(p).sessions.clone(), settings)
        }
        (None, None) => (ctx.active_sessions(), crate::settings::current(ctx).await),
    };
    if let Some(w) = workspace_id.filter(|w| !w.is_empty()) {
        let known = settings
            .get("workspaces")
            .and_then(Value::as_array)
            .is_some_and(|ws| ws.iter().any(|f| f.get("id").and_then(Value::as_str) == Some(w)));
        if !known {
            return Err("Workspace not found".into());
        }
    }
    let (w, p) = (workspace_id.map(str::to_string), parent_id.map(str::to_string));
    tokio::task::spawn_blocking(move || {
        if api_created {
            store.create_api_chat(w.as_deref(), &settings)
        } else {
            store.create_with_mode_defaults(w.as_deref(), p.as_deref(), supporting.as_ref(), &settings, true)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The folders new chats start with that are still saved here, the main one first
/// (`settings.defaultWorkspaceIds`, the starred ones; a repository's clone is a saved folder too).
pub fn default_folders(settings: &Value) -> Vec<String> {
    let saved = settings.get("workspaces").and_then(Value::as_array);
    let known = |id: &str| saved.is_some_and(|ws| ws.iter().any(|f| f.get("id").and_then(Value::as_str) == Some(id)));
    let mut out: Vec<String> = Vec::new();
    for id in settings.get("defaultWorkspaceIds").and_then(Value::as_array).into_iter().flatten() {
        if let Some(id) = id.as_str().filter(|id| known(id))
            && !out.iter().any(|x| x == id)
        {
            out.push(id.to_string());
        }
    }
    out
}

/// Whether a chat started somewhere else: a copy synced from another computer, or an import.
async fn from_elsewhere(ctx: &Ctx, id: &str) -> bool {
    let (store, id) = (ctx.sessions_of(id), id.to_string());
    tokio::task::spawn_blocking(move || {
        store.meta(&id).is_some_and(|m| {
            m.get("home").and_then(|h| h.get("deviceId")).and_then(Value::as_str).is_some_and(|d| !d.is_empty())
                || m.get("imported").is_some_and(Value::is_object)
        })
    })
    .await
    .unwrap_or(false)
}

/// Continue here (#5848): a chat from another computer carried on in a new one that starts as any new chat
/// here does. Its folders, model and configuration were that computer's and mean nothing on this one.
async fn fork_here(ctx: &Ctx, id: &str, args: &[Value]) -> Result<Value, String> {
    let (profile, stores) = ctx.profiles.locate(id);
    let mut settings = crate::settings::of_chat(ctx, id).await;
    // The store stamps a top-level chat with `activeProfileId`: the copy stays in its source's profile.
    if let Some(s) = settings.as_object_mut() {
        s.insert("activeProfileId".into(), json!(profile));
    }
    let folders = default_folders(&settings);
    let (id, before) = (id.to_string(), arg(args, 1).clone());
    tokio::task::spawn_blocking(move || stores.sessions.fork_here(&id, &before, &folders, &settings))
        .await
        .map_err(|e| e.to_string())?
        .map(|s| s.unwrap_or(Value::Null))
}

/// A chat's plugin chat data (its file in every plugin's chats folder, #5069) and
/// the copies of the files it showed (kept_files.rs) go with the chat when it is deleted or turned incognito. A failure is logged, never
/// a reason to keep the chat.
fn remove_chat_data(data: &Path, chat: &str) {
    if let Err(e) = nekko_plugins::chat_store::remove_chat_everywhere(data, chat) {
        eprintln!("nekkod: could not remove the plugin chat data of {chat}: {e}");
    }
    crate::kept_files::forget(data, chat);
}

/// `deleteAgentLog` for a chat being removed, from a blocking caller.
pub fn delete_agent_log(logs: Option<&crate::agent_logs::AgentLogs>, id: &str) -> Result<(), String> {
    match logs {
        Some(logs) => logs.delete_blocking(id),
        None => Ok(()),
    }
}

/// The session channels across the profiles: one chat's in the profile that
/// holds it; a listing, a clear or a usage total over every profile's chats
/// (the mixed wall lists them all), added up, the newest first.
async fn session_ops(
    ctx: &Ctx,
    protected: Option<ProtectedSession>,
    channel: &str,
    args: Vec<Value>,
) -> Result<Value, String> {
    let op = |stores: Arc<crate::profiles::ProfileStores>, args: Vec<Value>| {
        session_op(
            stores.sessions.clone(),
            Some(stores.agent_logs.clone()),
            Some(stores.watches.clone()),
            Some(ctx.turns.harness.clone()),
            protected.clone(),
            channel,
            args,
        )
    };
    if !EVERY_PROFILE_SESSION_CHANNELS.contains(&channel) {
        let stores = ctx.profiles.stores_of(str_arg(&args, 0).unwrap_or_default());
        return op(stores, args).await;
    }
    let mut sets = ctx.profiles.each().into_iter();
    let first = op(sets.next().expect("one profile at least"), args.clone()).await?;
    let mut merged = first;
    for stores in sets {
        merged = merge_session_results(merged, op(stores, args.clone()).await?);
    }
    Ok(merged)
}

/// The session channels that act on every chat rather than one.
const EVERY_PROFILE_SESSION_CHANNELS: &[&str] = &[
    "sessions:summaries",
    "sessions:list",
    "sessions:finderText",
    "sessions:clear",
    "sessions:clearHistory",
    "sessions:historyUsage",
    "sessions:purgeArchived",
    "sessions:importBatches",
    "sessions:undoImport",
    // Named by a picture, not a chat.
    "session:blob",
];

/// Two profiles' answers to one of [`EVERY_PROFILE_SESSION_CHANNELS`] as one:
/// lists joined newest first, counts and usage added, maps joined (a found
/// chat over a null).
fn merge_session_results(a: Value, b: Value) -> Value {
    match (a, b) {
        (Value::Array(mut a), Value::Array(b)) => {
            a.extend(b);
            let at = |v: &Value| v.get("updatedAt").and_then(Value::as_f64).unwrap_or(0.0);
            a.sort_by(|x, y| at(y).total_cmp(&at(x)));
            Value::Array(a)
        }
        (Value::Number(a), Value::Number(b)) => add(&a, &b),
        (Value::Object(mut a), Value::Object(b)) => {
            for (k, v) in b {
                match (a.get(&k), &v) {
                    (Some(Value::Number(x)), Value::Number(y)) => {
                        let sum = add(x, y);
                        a.insert(k, sum);
                    }
                    (Some(old), Value::Null) if !old.is_null() => {}
                    _ => {
                        a.insert(k, v);
                    }
                }
            }
            Value::Object(a)
        }
        (a, Value::Null) => a,
        (_, b) => b,
    }
}

fn add(a: &serde_json::Number, b: &serde_json::Number) -> Value {
    match (a.as_u64(), b.as_u64()) {
        (Some(a), Some(b)) => json!(a + b),
        _ => json!(a.as_f64().unwrap_or(0.0) + b.as_f64().unwrap_or(0.0)),
    }
}

/// Session reads and the UI's own writes, off the async threads: a listing
/// reads every changed chat file, and one image chat can be tens of megabytes.
async fn session_op(
    store: Arc<nekko_store::SessionStore>,
    logs: Option<Arc<crate::agent_logs::AgentLogs>>,
    watches: Option<Arc<crate::watches::Watches>>,
    harness: Option<Arc<crate::harness::Harness>>,
    protected: Option<ProtectedSession>,
    channel: &str,
    args: Vec<Value>,
) -> Result<Value, String> {
    let channel = channel.to_string();
    tokio::task::spawn_blocking(move || {
        let id = str_arg(&args, 0).unwrap_or_default();
        // A chat's agent log and audit trail go with it.
        // The store keeps `<profile>/sessions`; the trail is `<profile>/audit`.
        let data = store.dir().parent().map(std::path::Path::to_path_buf).unwrap_or_default();
        let delete_log = |id: &str| {
            crate::audit::delete(&data, id);
            remove_chat_data(&data, id);
            nekko_tools::procenv::remove_chat_scratch(&data, id);
            delete_agent_log(logs.as_deref(), id)
        };
        let or_null = |r: Result<Option<Value>, String>| r.map(|v| v.unwrap_or(Value::Null));
        match channel.as_str() {
            "sessions:summaries" | "sessions:list" => {
                let mut sessions = match channel.as_str() {
                    "sessions:summaries" if arg(&args, 1).as_bool() == Some(true) => {
                        store.summaries_with_reply_follow_ups()
                    }
                    "sessions:summaries" => store.summaries(),
                    _ => store.list(),
                };
                // One watch-file read per listing, not per chat. A due or pending
                // delivery is still active until the scheduler finishes it.
                let mut counts = std::collections::HashMap::<String, usize>::new();
                for watch in watches.as_ref().and_then(|w| w.list(None).ok()).unwrap_or_default() {
                    if watch.get("status").and_then(Value::as_str) == Some("active")
                        && let Some(id) = watch.get("sessionId").and_then(Value::as_str)
                    {
                        *counts.entry(id.to_string()).or_default() += 1;
                    }
                }
                let watchers = harness.as_ref().map(|h| h.background_watchers()).unwrap_or_default();
                for session in &mut sessions {
                    let id = session.get("id").and_then(Value::as_str);
                    let count = id.and_then(|id| counts.get(id)).copied().unwrap_or(0);
                    let has_draft = id.is_some_and(|id| store.has_composer_draft(id));
                    let watching = id.and_then(|id| watchers.get(id)).copied().unwrap_or(0);
                    if let Some(obj) = session.as_object_mut() {
                        obj.insert("activeWatchCount".into(), json!(count));
                        obj.insert("backgroundWatchCount".into(), json!(watching));
                        if has_draft {
                            obj.insert("hasComposerDraft".into(), json!(true));
                        }
                    }
                }
                if channel == "sessions:summaries" {
                    store.annotate_reviews(&mut sessions, arg(&args, 0));
                }
                Ok(Value::Array(sessions))
            }
            // The chat finder's index: each asked chat's text without pictures,
            // reasoning or tool output, kept per file version (nekko-store's finder).
            "sessions:finderText" => {
                let mut out = serde_json::Map::new();
                for id in arg(&args, 0).as_array().into_iter().flatten().filter_map(Value::as_str).take(FINDER_TEXT_MAX)
                {
                    out.insert(id.to_string(), store.finder_text(id).map_or(Value::Null, |v| (*v).clone()));
                }
                Ok(Value::Object(out))
            }
            "sessions:clear" => store.clear_with(id, delete_log).map(|n| json!(n)),
            "sessions:clearHistory" => store
                .clear_history_with(id, |id| protected.as_ref().is_some_and(|protected| protected(id)), delete_log)
                .map(|n| json!(n)),
            "sessions:historyUsage" => {
                let (bytes, count) = store.history_usage();
                Ok(json!({ "bytes": bytes, "count": count }))
            }
            "sessions:purgeArchived" => store.purge_archived(delete_log).map(|n| json!(n)),
            "sessions:undoImport" => crate::import::undo(&store, id, delete_log),
            "sessions:importBatches" => Ok(crate::import::batches(&store)),
            // `session:get(id, { pictures: 'refs' })`: the window's opt-in to keep
            // `nekko-blob:` references where pictures are (decision 0072, `session:blob`).
            // Every other caller, the phones, CLI and MCP included, gets data URLs as ever.
            "session:get" if arg(&args, 1).get("pictures").and_then(Value::as_str) == Some("refs") => {
                if arg(&args, 1).get("photoReceipts") == Some(&Value::Bool(true)) {
                    return Ok(json!({"clientMessageIds":store.photo_receipt_ids(id).unwrap_or_else(|| json!([]))}));
                }
                if arg(&args, 1).get("photoSettings") == Some(&Value::Bool(true)) {
                    return Ok(store.meta(id).map_or(
                        Value::Null,
                        |meta| json!({"chatType":meta.get("chatType"),"imageParams":meta.get("imageParams")}),
                    ));
                }
                Ok(store.get_refs(id).unwrap_or(Value::Null))
            }
            "session:get" => Ok(store.get(id).unwrap_or(Value::Null)),
            "session:getComposerDraft" if args.len() == 1 => store.composer_draft(id),
            "session:setComposerDraft" if args.len() == 3 => {
                let revision = str_arg(&args, 1).ok_or("Invalid composer draft revision.")?;
                store.set_composer_draft(id, revision, &args[2]).map(|revision| json!({ "revision": revision }))
            }
            "session:getComposerDraft" | "session:setComposerDraft" => Err("Invalid composer draft arguments.".into()),
            // `session:blob(name)`: one picture a `pictures: 'refs'` chat named (the bare name or the
            // `nekko-blob:` reference), as a data URL, or null when it is not on this computer.
            "session:blob" => {
                Ok(str_arg(&args, 0).and_then(|name| store.blob_data_url(name)).map_or(Value::Null, Value::String))
            }
            // Only the page's own photos are read from disk. A tool's screenshots stay references: no reader of a page
            // is sent them.
            "session:page" => {
                let chat = store.get_refs(id).unwrap_or(Value::Null);
                let mut page = nekko_remote::phone::message_page(chat, arg(&args, 1).as_str(), arg(&args, 2).as_f64())?;
                // A paired viewer must negotiate with the owner, not its own daemon.
                if arg(&args, 1).is_null()
                    && let Some(obj) = page.as_object_mut()
                {
                    obj.insert("photoFieldsSupported".into(), Value::Bool(true));
                }
                let messages = page.get_mut("messages").and_then(Value::as_array_mut).into_iter().flatten();
                for photo in messages.filter_map(|m| m.get_mut("images").and_then(Value::as_array_mut)).flatten() {
                    if let Some(name) = photo.as_str().filter(|p| p.starts_with("nekko-blob:")) {
                        *photo = store.blob_data_url(name).map_or(json!(""), Value::String);
                    }
                }
                Ok(page)
            }
            "session:toolOutput" => {
                let offset = arg(&args, 2).as_u64().and_then(|n| usize::try_from(n).ok()).unwrap_or(0);
                let chat = store.get_refs(id).unwrap_or(Value::Null);
                Ok(nekko_remote::phone::tool_output(&chat, str_arg(&args, 1).unwrap_or_default(), offset))
            }
            // User photos and generated assistant images are stored inline in `images`.
            // Only this exact message/index is readable. Never resolve an attachment path or URL.
            "session:photo" => Ok(match (store.get(id), str_arg(&args, 1), arg(&args, 2).as_u64()) {
                (Some(session), Some(message), Some(index)) => usize::try_from(index)
                    .ok()
                    .map(|index| nekko_remote::phone_image::photo(&session, message, index))
                    .unwrap_or(Value::Null),
                _ => Value::Null,
            }),
            "session:images" => Ok(Value::Array(store.images(id, arg(&args, 1).as_f64().unwrap_or(1.0)))),
            // A deleted chat takes its sub-agents, at any depth, with it. Deepest
            // first, so a delete that stops part way never leaves one without its parent.
            "session:delete" => {
                for chat in chat_and_descendants(id, &store.summaries()).iter().rev() {
                    delete_log(chat)?;
                    store.delete(chat)?;
                }
                Ok(Value::Null)
            }
            // The execution-mode rules and the sandbox refusal are the store's (`setSessionOptions`).
            "session:setOptions" => {
                if let Some(reply) = arg(&args, 1).get("reviewedReply") {
                    return store.review_reply(id, reply).map(Value::Bool);
                }
                let out = or_null(store.set_options(id, arg(&args, 1)));
                // An incognito chat keeps no plugin chat data (#5069): turning it on removes what it had.
                if out.is_ok() && store.get(id).and_then(|s| s.get("incognito").and_then(Value::as_bool)) == Some(true)
                {
                    remove_chat_data(&data, id);
                }
                out
            }
            "session:setWorkspace" => or_null(store.set_workspace(id, str_arg(&args, 1))),
            "session:setSupportingWorkspaces" => or_null(store.set_supporting(id, arg(&args, 1))),
            "session:setAttachments" => or_null(store.set_attachments(id, arg(&args, 1))),
            "session:truncate" => or_null(store.truncate(id, arg(&args, 1))),
            "session:fork" => or_null(store.fork(id, arg(&args, 1))),
            "spec:setLinked" => or_null(store.set_spec_linked(id, arg(&args, 1))),
            "chat:queue" => or_null(store.queue(id, arg(&args, 1))),
            "chat:dequeue" => or_null(store.dequeue(id, arg(&args, 1))),
            "chat:editQueued" => or_null(store.edit_queued(id, arg(&args, 1), arg(&args, 2))),
            other => Err(format!("{other} is not a session channel")),
        }
    })
    .await
    .map_err(|e| format!("session call failed: {e}"))?
}

#[cfg(test)]
mod tests {
    #[test]
    fn dependency_preparation_is_only_admitted_for_local_app_callers() {
        let channel = crate::dependency_manager::CHANNEL;
        for caller in [Caller::Window, Caller::LocalWebUi] {
            assert!(admit_dependency_preparation(&caller, channel).is_ok());
        }
        for caller in [
            Caller::Daemon,
            Caller::Phone,
            Caller::Cli { profile: "p".into() },
            Caller::ApiToken { profile: "p".into() },
            Caller::HarnessBridge { profile: "p".into(), chat: "s".into() },
            Caller::Agent { profile: "p".into(), chat: "s".into() },
        ] {
            assert!(admit_dependency_preparation(&caller, channel).is_err(), "{caller:?}");
            assert!(admit_dependency_preparation(&caller, "session:get").is_ok());
        }
    }

    use super::*;

    #[test]
    fn startup_archives_sub_agents_left_live_under_an_archived_parent() {
        let tmp = tempfile::tempdir().unwrap();
        let store = nekko_store::SessionStore::new(tmp.path());
        std::fs::create_dir_all(store.dir()).unwrap();
        for chat in [
            json!({ "id": "s_root", "archivedAt": 100 }),
            json!({ "id": "s_kid", "parentSessionId": "s_root" }),
            json!({ "id": "s_grandkid", "parentSessionId": "s_kid" }),
            json!({ "id": "s_own", "parentSessionId": "s_root", "archivedAt": 5 }),
            json!({ "id": "s_live" }),
            json!({ "id": "s_live_kid", "parentSessionId": "s_live" }),
        ] {
            let mut chat = chat;
            chat["updatedAt"] = json!(1);
            chat["messages"] = json!([]);
            let path = store.dir().join(format!("{}.json", chat["id"].as_str().unwrap()));
            std::fs::write(path, chat.to_string()).unwrap();
        }
        assert_eq!(archive_orphaned_subagents(&store), 2);
        let at = |id: &str| store.meta(id).unwrap().get("archivedAt").cloned().unwrap_or(Value::Null);
        assert_eq!((at("s_kid"), at("s_grandkid")), (json!(100), json!(100)));
        assert_eq!(at("s_own"), json!(5));
        assert_eq!((at("s_live"), at("s_live_kid")), (Value::Null, Value::Null));
        assert_eq!(archive_orphaned_subagents(&store), 0, "nothing left to do the next time");
        // Restoring the parent brings them back with it (#3958).
        store.set_options("s_root", &json!({ "archivedAt": null })).unwrap();
        assert_eq!((at("s_kid"), at("s_grandkid"), at("s_own")), (Value::Null, Value::Null, json!(5)));
    }

    #[test]
    fn every_profile_s_answers_merge_into_one() {
        let lists = merge_session_results(
            json!([{ "id": "a", "updatedAt": 3 }, { "id": "b", "updatedAt": 1 }]),
            json!([{ "id": "c", "updatedAt": 2 }]),
        );
        let ids: Vec<&str> = lists.as_array().unwrap().iter().filter_map(|c| c["id"].as_str()).collect();
        assert_eq!(ids, ["a", "c", "b"], "newest first across profiles");
        assert_eq!(merge_session_results(json!(2), json!(3)), json!(5));
        assert_eq!(
            merge_session_results(json!({ "bytes": 10, "count": 1 }), json!({ "bytes": 5, "count": 2 })),
            json!({ "bytes": 15, "count": 3 })
        );
        assert_eq!(
            merge_session_results(json!({ "s1": { "t": 1 }, "s2": null }), json!({ "s1": null, "s2": { "t": 2 } })),
            json!({ "s1": { "t": 1 }, "s2": { "t": 2 } }),
            "a chat's finder text from the profile that holds it"
        );
        assert_eq!(merge_session_results(json!("data:x"), Value::Null), json!("data:x"));
    }

    #[test]
    fn a_chat_with_a_sub_agent_still_working_names_it_and_cannot_be_archived() {
        let chats = [
            json!({ "id": "root", "title": "Parent" }),
            json!({ "id": "kid", "parentSessionId": "root", "title": "Fix the build" }),
            json!({ "id": "grandkid", "parentSessionId": "kid", "title": "" }),
            json!({ "id": "done", "parentSessionId": "root", "title": "Finished" }),
            json!({ "id": "gone", "parentSessionId": "root", "title": "Archived", "archivedAt": 5 }),
            json!({ "id": "other", "title": "Someone else" }),
        ];
        let busy = |ids: &[&str]| ids.iter().map(|s| s.to_string()).collect::<HashSet<_>>();
        // The chat itself running, an archived sub-agent or an unrelated chat do not count.
        assert!(working_subagents("root", &chats, &busy(&["root", "gone", "other"])).is_empty());
        let kids = working_subagents("root", &chats, &busy(&["grandkid"]));
        assert_eq!(kids, [("grandkid".to_string(), String::new())]);
        assert_eq!(
            subagents_working_message(&kids),
            "The sub-agent \"Sub-agent\" is still working. It must complete its work before you can archive this chat."
        );
        let kids = working_subagents("root", &chats, &busy(&["kid", "grandkid"]));
        assert_eq!(
            subagents_working_message(&kids),
            "2 sub-agents are still working: \"Fix the build\", \"Sub-agent\". They must complete their work before you can archive this chat."
        );
    }

    #[test]
    fn stopping_a_chat_reaches_every_sub_agent_below_it_and_nothing_else() {
        let chats = [
            json!({ "id": "grandchild", "parentSessionId": "child" }),
            json!({ "id": "root" }),
            json!({ "id": "child", "parentSessionId": "root" }),
            json!({ "id": "sibling", "parentSessionId": "root" }),
            json!({ "id": "other", "parentSessionId": "elsewhere" }),
            json!({ "id": "loop", "parentSessionId": "root" }),
            json!({ "id": "root", "parentSessionId": "loop" }),
        ];
        assert_eq!(chat_and_descendants("root", &chats), ["root", "child", "sibling", "loop", "grandchild"]);
        assert_eq!(chat_and_descendants("alone", &chats), ["alone"]);
    }

    #[test]
    fn activity_counts_working_chats_by_phase() {
        let turns = vec![
            ("a".to_string(), Some("building")),
            ("b".to_string(), Some("verifying")),
            ("c".to_string(), Some("shipping")),
            ("d".to_string(), Some("verifying")),
            ("e".to_string(), Some("exploring")),
            ("f".to_string(), None),
            ("a".to_string(), Some("building")),
        ];
        let waiting: HashSet<&str> = ["d"].into_iter().collect();
        let images = vec!["g".to_string(), "a".to_string()];
        assert_eq!(activity_counts(&turns, &waiting, &images), json!({ "building": 4, "verifying": 2, "input": 1 }));
        assert_eq!(activity_counts(&[], &HashSet::new(), &[]), json!({ "building": 0, "verifying": 0, "input": 0 }));
    }

    #[tokio::test]
    async fn a_phone_queue_is_visible_on_initial_desktop_hydration() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Arc::new(nekko_store::SessionStore::new(tmp.path()));
        let id = store.create(None).unwrap()["id"].clone();
        let args = vec![id, json!({ "text": "Follow up", "clientMessageId": "phone-1" })];
        session_op(store, None, None, None, None, "chat:queue", args).await.unwrap();

        let reopened = Arc::new(nekko_store::SessionStore::new(tmp.path()));
        let listed = session_op(reopened, None, None, None, None, "sessions:summaries", vec![]).await.unwrap();
        assert_eq!(listed[0]["queue"], json!(["Follow up"]));
    }

    #[tokio::test]
    async fn only_desktop_summaries_with_an_explicit_second_true_include_reply_follow_ups() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Arc::new(nekko_store::SessionStore::new(tmp.path()));
        let mut chat = store.create(None).unwrap();
        chat["messages"] = json!([
            {"id": "a1", "role": "assistant", "content": "Next step: Review the example.", "createdAt": 10}
        ]);
        store.save_whole(&mut chat).unwrap();

        let list = |caller: Caller, channel: &'static str, mut args: Vec<Value>| {
            scope_summary_args(&caller, channel, &mut args);
            session_op(store.clone(), None, None, None, None, channel, args)
        };
        let rows = list(Caller::Window, "sessions:summaries", vec![Value::Null, json!(true)]).await.unwrap();
        assert_eq!(rows[0]["replyFollowUps"], json!([{ "kind": "suggestion", "text": "Review the example." }]));
        assert!(rows[0].get("messages").is_none());
        for args in [vec![], vec![json!(true)], vec![Value::Null, json!(false)], vec![Value::Null, json!("true")]] {
            let rows = list(Caller::Window, "sessions:summaries", args).await.unwrap();
            assert!(rows[0].get("replyFollowUps").is_none());
        }
        for caller in [Caller::Phone, Caller::LocalWebUi, Caller::Daemon, Caller::ApiToken { profile: "p1".into() }] {
            let rows = list(caller, "sessions:summaries", vec![Value::Null, json!(true)]).await.unwrap();
            assert!(rows[0].get("replyFollowUps").is_none());
        }
        let full = list(Caller::Window, "sessions:list", vec![Value::Null, json!(true)]).await.unwrap();
        assert_eq!(full[0]["messages"], chat["messages"]);
        assert!(full[0].get("replyFollowUps").is_none());
    }

    #[tokio::test]
    async fn phone_transport_drops_the_summary_opt_in_before_dispatch() {
        let run: nekko_remote::socket::Dispatcher = Arc::new(|channel, args| {
            Box::pin(async move {
                assert_eq!(channel, "sessions:summaries");
                assert_eq!(args, json!([]));
                Ok(json!([{ "id": "s1" }]))
            })
        });
        let rows = nekko_remote::phone::call(&run, "sessions:summaries".into(), json!([null, true])).await.unwrap();
        assert_eq!(rows, json!([{ "id": "s1" }]));
    }

    #[tokio::test]
    async fn session_listings_count_only_active_watches_and_preserve_phone_summaries() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Arc::new(nekko_store::SessionStore::new(tmp.path()));
        std::fs::create_dir_all(store.dir()).unwrap();
        for (id, updated) in [("s1", 1), ("s2", 2), ("s3", 3)] {
            let session = json!({ "id": id, "title": id, "updatedAt": updated, "workspaceId": "w1",
                "archivedAt": 42, "activeWatchCount": 99,
                "messages": [{ "role": "assistant", "content": "reply", "createdAt": 1 }] });
            std::fs::write(store.dir().join(format!("{id}.json")), session.to_string()).unwrap();
        }
        let path = tmp.path().join("agent-watches.json");
        std::fs::write(&path, json!([
            { "sessionId": "s1", "status": "active", "kind": "timer", "deadlineAt": 9999999999999_u64, "prompt": "private continuation" },
            { "sessionId": "s1", "status": "active", "kind": "pr", "deadlineAt": 0 },
            { "sessionId": "s1", "status": "active", "pending": true, "deadlineAt": 0, "failures": 2, "lastError": "private error" },
            { "sessionId": "s1", "status": "done" },
            { "sessionId": "s1", "status": "cancelled", "pending": true },
            { "sessionId": "s1", "status": "error" },
            { "sessionId": "s2", "status": "active" },
            { "sessionId": "s3", "status": "done" },
            { "sessionId": "missing", "status": "active" },
            { "status": "active" },
            { "sessionId": "s1" }
        ]).to_string()).unwrap();
        let watches =
            crate::watches::Watches::new(&crate::profiles::ProfileScope::flat(tmp.path()), store.clone(), Hub::new());
        let harness = crate::harness::Harness::new();
        let watcher = |id: &str| nekko_harness::Watcher { id: id.into(), name: "CI".into(), started_at: 7 };
        harness.note_background("s3", 3, &[watcher("t1"), watcher("t2")]);
        assert!(harness.has_background_watcher("s3", "t2") && !harness.has_background_watcher("s2", "t2"));
        let views = harness.background_watcher_views("s3");
        assert_eq!(views.len(), 2);
        assert_eq!(
            (&views[0]["id"], &views[0]["kind"], &views[0]["startedAt"]),
            (&json!("t1"), &json!("background"), &json!(7))
        );
        for channel in ["sessions:list", "sessions:summaries"] {
            let got =
                session_op(store.clone(), None, Some(watches.clone()), Some(harness.clone()), None, channel, vec![])
                    .await
                    .unwrap();
            let rows = got.as_array().unwrap();
            assert_eq!(rows.iter().map(|s| s["id"].as_str().unwrap()).collect::<Vec<_>>(), ["s3", "s2", "s1"]);
            assert_eq!(rows.iter().map(|s| s["activeWatchCount"].as_u64().unwrap()).collect::<Vec<_>>(), [0, 1, 3]);
            assert_eq!(rows.iter().map(|s| s["backgroundWatchCount"].as_u64().unwrap()).collect::<Vec<_>>(), [2, 0, 0]);
            let mut expected = if channel == "sessions:list" { store.list() } else { store.summaries() };
            for ((session, count), tasks) in expected.iter_mut().zip([0, 1, 3]).zip([2, 0, 0]) {
                session["activeWatchCount"] = json!(count);
                session["backgroundWatchCount"] = json!(tasks);
            }
            assert_eq!(got, json!(expected), "all other metadata and transcript behavior stays unchanged");
            if channel == "sessions:summaries" {
                assert!(nekko_remote::phone::screen(channel, &[]).is_ok());
                let phone = nekko_remote::phone::redact(channel, got.clone());
                // #3914: the phone view drops the fields no phone reads from the list (`summaryOmit`) and
                // keeps every other summary field exactly as the computer sends it.
                let omit = &nekko_remote::phone::policy().summary_omit;
                assert!(omit.iter().any(|k| k == "latestReply"));
                let mut kept = got.clone();
                for row in kept.as_array_mut().unwrap() {
                    assert!(row.get("recentTurns").is_none(), "no list carries turn text any more");
                    for k in omit {
                        row.as_object_mut().unwrap().remove(k);
                    }
                }
                assert_eq!(phone, kept);
                for row in phone.as_array().unwrap() {
                    assert!(row.get("messages").is_none());
                    assert!(row.get("prompt").is_none());
                    assert!(row.get("lastError").is_none());
                }
                assert!(!phone.to_string().contains("private"));
            }
        }
        // Counts are live even when the session summaries came from the cache.
        std::fs::write(path, "[]").unwrap();
        harness.note_background("s3", 0, &[]);
        let got =
            session_op(store, None, Some(watches), Some(harness), None, "sessions:summaries", vec![]).await.unwrap();
        assert!(got.as_array().unwrap().iter().all(|s| s["activeWatchCount"] == 0 && s["backgroundWatchCount"] == 0));
    }

    #[tokio::test]
    async fn session_listings_default_watch_counts_to_zero_when_unavailable() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Arc::new(nekko_store::SessionStore::new(tmp.path()));
        store.create(None).unwrap();
        let watches =
            crate::watches::Watches::new(&crate::profiles::ProfileScope::flat(tmp.path()), store.clone(), Hub::new());
        for state in [None, Some("not json")] {
            if let Some(state) = state {
                std::fs::write(tmp.path().join("agent-watches.json"), state).unwrap();
            }
            for channel in ["sessions:list", "sessions:summaries"] {
                for watches in [None, Some(watches.clone())] {
                    let got = session_op(store.clone(), None, watches, None, None, channel, vec![]).await.unwrap();
                    assert_eq!(got[0]["activeWatchCount"], 0);
                    assert_eq!(got[0]["backgroundWatchCount"], 0);
                }
            }
        }
    }

    #[tokio::test]
    async fn deleting_a_chat_deletes_its_sub_agents_at_any_depth() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Arc::new(nekko_store::SessionStore::new(tmp.path()));
        std::fs::create_dir_all(store.dir()).unwrap();
        for chat in [
            json!({ "id": "s_root" }),
            json!({ "id": "s_kid", "parentSessionId": "s_root" }),
            json!({ "id": "s_grandkid", "parentSessionId": "s_kid", "archivedAt": 5 }),
            json!({ "id": "s_other" }),
            json!({ "id": "s_other_kid", "parentSessionId": "s_other" }),
        ] {
            let mut chat = chat;
            chat["updatedAt"] = json!(1);
            chat["messages"] = json!([]);
            let path = store.dir().join(format!("{}.json", chat["id"].as_str().unwrap()));
            std::fs::write(path, chat.to_string()).unwrap();
        }
        let got = session_op(store.clone(), None, None, None, None, "session:delete", vec![json!("s_root")]).await;
        assert_eq!(got, Ok(Value::Null));
        let exists = |id: &str| store.dir().join(format!("{id}.json")).exists();
        assert!(!exists("s_root") && !exists("s_kid") && !exists("s_grandkid"));
        assert!(exists("s_other") && exists("s_other_kid"), "other chats and their sub-agents stay");
        // Deleting a sub-agent leaves its parent.
        session_op(store.clone(), None, None, None, None, "session:delete", vec![json!("s_other_kid")]).await.unwrap();
        assert!(exists("s_other") && !exists("s_other_kid"));
    }

    #[tokio::test]
    async fn deleting_or_going_incognito_removes_the_chats_plugin_chat_data() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Arc::new(nekko_store::SessionStore::new(tmp.path()));
        std::fs::create_dir_all(store.dir()).unwrap();
        for id in ["s_gone", "s_private", "s_kept"] {
            let chat = json!({ "id": id, "updatedAt": 1, "messages": [] });
            std::fs::write(store.dir().join(format!("{id}.json")), chat.to_string()).unwrap();
        }
        // A plugin's chat files for each chat, in two plugins.
        let chats = |plugin: &str| tmp.path().join("plugins").join(plugin).join("data").join("chats");
        for plugin in ["com.example.notes", "com.example.other"] {
            std::fs::create_dir_all(chats(plugin)).unwrap();
            for id in ["s_gone", "s_private", "s_kept"] {
                std::fs::write(chats(plugin).join(format!("{id}.json")), b"{\"n\":1}").unwrap();
            }
        }
        session_op(store.clone(), None, None, None, None, "session:delete", vec![json!("s_gone")]).await.unwrap();
        session_op(
            store.clone(),
            None,
            None,
            None,
            None,
            "session:setOptions",
            vec![json!("s_private"), json!({ "incognito": true })],
        )
        .await
        .unwrap();
        for plugin in ["com.example.notes", "com.example.other"] {
            assert!(!chats(plugin).join("s_gone.json").exists(), "a deleted chat's chat data is removed");
            assert!(!chats(plugin).join("s_private.json").exists(), "an incognito chat keeps no chat data");
            assert!(chats(plugin).join("s_kept.json").exists(), "another chat's chat data is kept");
        }
    }

    #[tokio::test]
    async fn clear_history_skips_a_protected_running_chat() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Arc::new(nekko_store::SessionStore::new(tmp.path()));
        std::fs::create_dir_all(store.dir()).unwrap();
        for id in ["s_busy", "s_idle"] {
            let session = json!({ "id": id, "updatedAt": 1, "archivedAt": 1, "messages": [] });
            std::fs::write(store.dir().join(format!("{id}.json")), session.to_string()).unwrap();
        }
        let protected: ProtectedSession = Arc::new(|id| id == "s_busy");
        let removed = session_op(
            store.clone(),
            None,
            None,
            None,
            Some(protected),
            "sessions:clearHistory",
            vec![json!("older-2-weeks")],
        )
        .await
        .unwrap();
        assert_eq!(removed, json!(1));
        assert!(store.dir().join("s_busy.json").exists());
        assert!(!store.dir().join("s_idle.json").exists());
    }

    #[test]
    fn cwd_prefers_the_explicit_directory_then_the_project() {
        let tmp = std::env::temp_dir();
        let t = tmp.to_string_lossy().to_string();
        let settings = json!({ "workspaces": [{ "id": "w1", "path": t }] });
        assert_eq!(resolve_cwd(&settings, None, Some(&t)), tmp);
        assert_eq!(resolve_cwd(&settings, Some("w1"), Some("/no/such/dir")), tmp);
        assert_eq!(resolve_cwd(&settings, Some("missing"), None), tmp);
    }

    #[test]
    fn pending_input_merges_with_the_daemons_winning() {
        let host = json!({ "s1": { "sessionId": "s1", "question": { "callId": "q" } }, "s2": { "sessionId": "s2", "approval": { "x": 1 } } });
        let daemon = json!({ "s1": { "sessionId": "s1", "approval": { "y": 2 } }, "s3": { "sessionId": "s3", "question": { "callId": "z" } } });
        let merged = merge_pending(host, daemon);
        assert_eq!(merged["s1"], json!({ "sessionId": "s1", "question": { "callId": "q" }, "approval": { "y": 2 } }));
        assert_eq!(merged["s2"]["approval"], json!({ "x": 1 }));
        assert_eq!(merged["s3"]["question"]["callId"], "z");
    }

    #[test]
    fn tail_sizes_default_cap_and_stay_optional_for_snapshots() {
        assert_eq!(tail_bytes("terminal:tail", &[json!("t")]), Some(TAIL_DEFAULT));
        assert_eq!(tail_bytes("terminal:tail", &[json!("t"), json!(1000)]), Some(1000));
        assert_eq!(tail_bytes("terminal:tail", &[json!("t"), json!(100_000_000)]), Some(TAIL_MAX));
        assert_eq!(tail_bytes("terminal:snapshot", &[json!("t")]), None);
        assert_eq!(tail_bytes("terminal:snapshot", &[json!("t"), json!({ "maxBytes": 10 })]), Some(10));
    }

    #[test]
    fn an_agent_log_snapshot_is_capped_on_a_character_boundary() {
        let snap = json!({ "info": { "id": "agent_s" }, "buffer": "line one\r\nab猫cd", "cols": 80, "rows": 24 });
        let capped = cap_buffer(snap.clone(), 4);
        assert_eq!(capped["buffer"], "cd");
        assert_eq!(capped["truncated"], true);
        assert_eq!(capped["totalBytes"], "line one\r\nab猫cd".len());
        let whole = cap_buffer(snap, 1000);
        assert_eq!((whole["buffer"].clone(), whole["truncated"].clone()), (json!("line one\r\nab猫cd"), json!(false)));
    }

    #[test]
    fn viewer_calls_need_an_id_and_skip_agent_logs() {
        let reg = Registry::new();
        assert!(attach_viewer(&reg, "agent_s1", &json!({ "id": "d" })).is_err());
        assert!(attach_viewer(&reg, "term_x", &json!({})).unwrap_err().contains("needs an id"));
        assert_eq!(attach_viewer(&reg, "term_x", &json!({ "id": "d" })).unwrap_err(), "Terminal not found");
        assert!(detach_viewer(&reg, None, "").is_err());
        assert_eq!(detach_viewer(&reg, None, "d").unwrap(), json!([]));
    }

    #[test]
    fn every_channel_has_one_handler() {
        for (native, desktop) in [(false, false), (true, false), (false, true), (true, true)] {
            let t = Table::new(native, desktop);
            assert!(t.twice.is_empty(), "registered twice: {:?}", t.twice);
            assert_eq!(t.get("shell:openPath").is_some(), native);
        }
        let t = Table::new(true, true);
        // `lms:probe` is the providers' (it was the first arm to match it).
        assert!(!crate::runtimes::CHANNELS.contains(&"lms:probe"));
        assert!(crate::providers::CHANNELS.contains(&"lms:probe"));
        for c in [
            "chat:send",
            "session:create",
            "session:get",
            "decide:status",
            "infer:list",
            "image:fetch",
            "repository:review",
            "machine:summary",
            "background:state",
        ] {
            assert!(t.get(c).is_some(), "{c}");
        }
        assert!(t.get("no:such").is_none());
    }

    #[test]
    fn agent_logs_are_recognised() {
        assert!(is_agent("agent_s1"));
        assert!(!is_agent("term_abc_1"));
    }
}
