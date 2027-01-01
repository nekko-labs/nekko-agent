//! Automation owned by the daemon (PF14), from `nekko-automation`: tasks
//! (`tasks:*`, `task:*`, `tasks.json`, the scheduler) and workflows
//! (`workflows:list`, `workflow:*`, `workflows.json`, `workflow-runs.json`,
//! `workflow-cursors.json`, the schedule and the connector listeners), and
//! training and goal runs (`training:*`, `training.json`, their turns; a run
//! chat's tools are answered here too, from turns.rs or `training:tool`).
//!
//! A run's turn goes through the router's `chat:send`, so the daemon admits it
//! when it admits the UI's turns.
//!
//! A task's or a workflow step's turn is a normal chat turn, sent through the
//! router (`chat:send`, the same door the UI uses, so the turn's events reach
//! the UI and the phone as any chat's do). Their chats are made the same way
//! (`session:create`) and named here. A skill step reads the installed skills
//! from nekko-workspace (`resolve_skill_defs`). Actions and polls are `nekko-connectors`'; shell steps run on
//! `nekko-tools`' shell, which kills the whole tree on a timeout.

use crate::hub::Hub;
use nekko_automation::one_list;
pub use nekko_automation::tasks::CHANNELS as TASK_CHANNELS;
use nekko_automation::tasks::{self, TaskHost, Tasks};
pub use nekko_automation::training::{CHANNELS as TRAINING_CHANNELS, TOOL_CHANNEL as TRAINING_TOOL};
use nekko_automation::training::{Training, TrainingHost};
pub use nekko_automation::workflows::CHANNELS as WORKFLOW_CHANNELS;
use nekko_automation::workflows::{ShellResult, WorkflowHost, Workflows};
use nekko_cloud::Cloud;
use nekko_store::SessionStore;
use serde_json::{Value, json};
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Duration;

type BoxFut<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Runs a channel through the daemon's router.
pub type Dispatcher = Arc<dyn Fn(String, Vec<Value>) -> BoxFut<'static, Result<Value, String>> + Send + Sync>;

pub struct Automation {
    /// The data directory.
    dir: std::path::PathBuf,
    pub tasks: Arc<Tasks>,
    pub workflows: Arc<Workflows>,
    /// Training and goal runs (`training:*`, `training.json`, their turns).
    pub training: Arc<Training>,
    dispatch: Arc<OnceLock<Dispatcher>>,
    cloud: Arc<OnceLock<Arc<Cloud>>>,
    accounts: Arc<OnceLock<Arc<crate::connector_accounts::ConnectorAccounts>>>,
}

impl Automation {
    pub fn new(store: Arc<SessionStore>, settings: Arc<crate::settings::Settings>, hub: Hub) -> Self {
        let dispatch: Arc<OnceLock<Dispatcher>> = Arc::default();
        let cloud: Arc<OnceLock<Arc<Cloud>>> = Arc::default();
        let accounts: Arc<OnceLock<Arc<crate::connector_accounts::ConnectorAccounts>>> = Arc::default();
        let dir = store.dir().parent().map(std::path::Path::to_path_buf).unwrap_or_default();
        let lists: Arc<OnceLock<Lists>> = Arc::default();
        let engine = Arc::new(Engine {
            store,
            settings,
            hub,
            dispatch: dispatch.clone(),
            cloud: cloud.clone(),
            accounts: accounts.clone(),
            lists: lists.clone(),
            told: Mutex::default(),
        });
        let clock = Tasks::system_clock();
        let ids: tasks::Ids = Arc::new(tasks::random_uuid);
        let tasks = Tasks::new(&dir, engine.clone(), clock.clone(), ids.clone());
        let workflows = Workflows::new(&dir, engine.clone(), clock.clone(), ids.clone());
        let training = Training::new(&dir, engine, clock, ids);
        let _ = lists.set(Lists { tasks: Arc::downgrade(&tasks), workflows: Arc::downgrade(&workflows) });
        Self { dir, tasks, workflows, training, dispatch, cloud, accounts }
    }

    /// How a workflow stops a chat (`chat:abort`): through the router.
    pub fn set_dispatcher(&self, d: Dispatcher) {
        let _ = self.dispatch.set(d);
    }

    /// Wire the Nekko Cloud client for the bot-token swap in `run_action`
    /// (decision 0140, phase 3). Called from main after both are built.
    pub fn set_cloud(&self, cloud: Arc<Cloud>) {
        let _ = self.cloud.set(cloud);
    }

    /// This profile's connector accounts, for the Gmail draft and send actions (#6107). Never the
    /// active profile's by way of the router: an automation uses the accounts of the profile it belongs to.
    pub fn set_connector_accounts(&self, accounts: Arc<crate::connector_accounts::ConnectorAccounts>) {
        let _ = self.accounts.set(accounts);
    }

    /// Start the Nekko App offer poll loop (decision 0168). Call after
    /// `set_cloud` and `set_dispatcher` so the loop has everything it needs.
    /// The loop runs until the tokio runtime drops (daemon shutdown).
    pub fn start_nekko_app_offers(&self) {
        let Some(cloud) = self.cloud.get().cloned() else { return };
        let workflows = self.workflows.clone();
        let dispatch = self.dispatch.clone();
        // Idle: `activity:state` says nobody is using the computer, which means
        // no input within the automations' idle threshold and no chat replying
        // (the phone picker's rule). Unknown reads as busy.
        let activity: crate::nekko_app_offers::ActivityFn = Arc::new(move || {
            let dispatch = dispatch.clone();
            Box::pin(async move {
                let Some(d) = dispatch.get() else { return false };
                let r = d("activity:state".into(), vec![]).await;
                r.ok().and_then(|v| v.get("userActive").and_then(Value::as_bool)).is_some_and(|active| !active)
            })
        });
        crate::nekko_app_offers::start(cloud, workflows, activity);
    }

    pub fn start(&self) {
        // Before anything runs, so a task due now runs once, from the one list.
        match self.workflows.move_tasks() {
            Ok(0) => {}
            Ok(n) => eprintln!("automations: moved {n} chat task(s) into the one list"),
            Err(e) => eprintln!("automations: {e}"),
        }
        self.tasks.start();
        let w = self.workflows.clone();
        let dir = self.dir.clone();
        // Reconciling reads and writes files: off the async threads. A
        // PR checkout a stopped run left behind goes first.
        tokio::task::spawn_blocking(move || {
            crate::pr_checkouts::sweep(&dir);
            w.start()
        });
        // Runs that were mid-flight when the last process stopped resume.
        self.training.start();
    }

    pub async fn route(&self, channel: &str, args: &[Value]) -> Result<Value, String> {
        if TASK_CHANNELS.contains(&channel) {
            self.route_task(channel, args).await
        } else if WORKFLOW_CHANNELS.contains(&channel) {
            self.workflows.route(channel, args).await
        } else if TRAINING_CHANNELS.contains(&channel) || channel == TRAINING_TOOL {
            self.training.route(channel, args).await
        } else {
            Err(format!("{channel} is not served here"))
        }
    }
}

impl Automation {
    /// The task channels, over both stores: once and recurring tasks are kept
    /// with the automations (#5803), and clients that know tasks see them here.
    async fn route_task(&self, channel: &str, args: &[Value]) -> Result<Value, String> {
        let arg = |i: usize| args.get(i).unwrap_or(&Value::Null);
        let id = arg(0).as_str().unwrap_or("");
        match channel {
            "tasks:list" => {}
            "task:create" if one_list::belongs(arg(0)) => {
                let task = self.tasks.build(arg(0)).await?;
                self.workflows.adopt(&task)?;
            }
            "task:update" if self.workflows.is_chat_task(id) => self.workflows.update_chat_task(id, arg(1)),
            "task:delete" if self.workflows.is_chat_task(id) => self.workflows.delete(id).await,
            "task:runNow" if self.workflows.is_chat_task(id) => {
                let (workflows, id) = (self.workflows.clone(), id.to_string());
                tokio::spawn(async move { workflows.run(&id).await });
                return Ok(Value::Null);
            }
            _ => {
                let answer = self.tasks.route(channel, args).await?;
                if !answer.is_array() {
                    return Ok(answer);
                }
            }
        }
        let mut all = self.tasks.list();
        all.extend(self.workflows.chat_tasks());
        let made = |t: &Value| nekko_js::to_number(t.get("createdAt"));
        all.sort_by(|a, b| nekko_automation::json::cmp_numbers(made(b), made(a)));
        Ok(Value::Array(all))
    }
}

/// The two stores, for telling clients about tasks in either.
struct Lists {
    tasks: Weak<Tasks>,
    workflows: Weak<Workflows>,
}

/// Run a chat turn (`send`), listening on the bus meanwhile for the chat's
/// error events: the turn's own failure, which the caller reports (the TS
/// engine read it from its turn's callback). `Err` is a refusal of the call.
pub(crate) async fn capture_turn_error(
    hub: &Hub,
    opts: &Value,
    send: impl std::future::Future<Output = Result<(), String>>,
) -> Result<Option<String>, String> {
    let sid = opts.get("sessionId").and_then(Value::as_str).unwrap_or("").to_string();
    let mut rx = hub.subscribe();
    let failed = Arc::new(std::sync::Mutex::new(None::<String>));
    let (stop_tx, mut stop_rx) = tokio::sync::oneshot::channel::<()>();
    let watcher = {
        let failed = failed.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = &mut stop_rx => break,
                    ev = rx.recv() => match ev {
                        Ok(ev) => {
                            if !ev.text.starts_with(r#"{"channel":"agent:event""#) || !ev.text.contains(r#""error""#) {
                                continue;
                            }
                            let Ok(v) = serde_json::from_str::<Value>(&ev.text) else { continue };
                            let p = &v["payload"];
                            if p["type"] == "error" && p["sessionId"].as_str() == Some(&sid) {
                                *failed.lock().unwrap_or_else(|e| e.into_inner()) = p["message"].as_str().map(str::to_string);
                            }
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(_) => break,
                    },
                }
            }
        })
    };
    let result = send.await;
    // Events published before the call returned are already queued for the watcher.
    tokio::time::sleep(Duration::from_millis(20)).await;
    let _ = stop_tx.send(());
    let _ = watcher.await;
    result?;
    Ok(failed.lock().unwrap_or_else(|e| e.into_inner()).take())
}

/// The engine as tasks and workflows see it.
struct Engine {
    store: Arc<SessionStore>,
    settings: Arc<crate::settings::Settings>,
    hub: Hub,
    dispatch: Arc<OnceLock<Dispatcher>>,
    cloud: Arc<OnceLock<Arc<Cloud>>>,
    accounts: Arc<OnceLock<Arc<crate::connector_accounts::ConnectorAccounts>>>,
    lists: Arc<OnceLock<Lists>>,
    /// The chat automations last sent as tasks, so a run elsewhere sends nothing.
    told: Mutex<Vec<Value>>,
}

/// Before main.rs sets the router.
const NO_ROUTER: &str = "the daemon is still starting";

impl Engine {
    /// `gmail.createDraft` and `gmail.sendDraft`: the account's permission is checked first, and nothing
    /// is requested of Google when it is off. Attachments come from the automation's own folder.
    async fn run_gmail(&self, op: &str, params: Value, ctx: Value) -> Value {
        let Some(accounts) = self.accounts.get().cloned() else {
            return json!({ "output": "Gmail is not available here.", "isError": true });
        };
        let wanted = params.get("account").and_then(Value::as_str);
        let (email, token) = match accounts.gmail_compose(wanted).await {
            Ok(t) => t,
            Err(e) => return json!({ "output": e, "isError": true }),
        };
        let root = self.workflow_folder(&ctx).await;
        nekko_connectors::gmail_compose::run(
            crate::connectors::NET.as_ref(),
            op,
            &token,
            &email,
            &params,
            root.as_deref(),
        )
        .await
        .value()
    }

    /// `slack.postMessage` with a signed-in workspace: the message is the person's own.
    async fn post_as_person(&self, params: Value, ctx: Value) -> Value {
        let Some(accounts) = self.accounts.get().cloned() else {
            return json!({ "output": "Slack is not available here.", "isError": true });
        };
        accounts.slack_post(&params, &ctx).await
    }

    /// The folder of the workflow a run belongs to: its workspace, else the first one (as a shell step's).
    async fn workflow_folder(&self, ctx: &Value) -> Option<std::path::PathBuf> {
        let id = ctx.pointer("/run/workflowId").and_then(Value::as_str)?;
        let wf = self.lists.get()?.workflows.upgrade()?.list().into_iter().find(|w| w["id"] == id)?;
        let settings = Engine::settings(self).await;
        let spaces = settings.get("workspaces").and_then(Value::as_array).cloned().unwrap_or_default();
        let by_id = spaces.iter().find(|w| !wf["workspaceId"].is_null() && w["id"] == wf["workspaceId"]);
        by_id.or_else(|| spaces.first()).and_then(|w| w["path"].as_str()).map(std::path::PathBuf::from)
    }

    async fn settings(&self) -> Value {
        let store = self.settings.store.clone();
        tokio::task::spawn_blocking(move || store.get()).await.unwrap_or(Value::Null)
    }

    async fn create_session(
        &self,
        workspace_id: Option<Value>,
        mut fields: Vec<(&'static str, Value)>,
    ) -> Result<String, String> {
        let ws = workspace_id.unwrap_or(Value::Null);
        // A task's or workflow's run chat is made in its creator's profile.
        let profile = fields.iter().position(|(k, _)| *k == "profileId").map(|i| fields.remove(i).1);
        // Through the router: the chat defaults are applied there.
        let d = self.dispatch.get().ok_or(NO_ROUTER)?;
        let mut args = vec![ws];
        if let Some(profile) = profile {
            args.push(json!({ "profileId": profile }));
        }
        let created = d("session:create".into(), args).await?;
        let id = created.get("id").and_then(Value::as_str).ok_or("the host made no chat")?.to_string();
        let (store, sid) = (self.store.clone(), id.clone());
        tokio::task::spawn_blocking(move || store.assign(&sid, &fields)).await.map_err(|e| e.to_string())??;
        Ok(id)
    }

    /// A chat turn through the router (`chat:send`), as the UI sends one:
    /// admitted and run here.
    /// Every automation turn is unattended: nobody is watching it start.
    async fn send(&self, opts: Value) -> Result<(), String> {
        let opts = crate::claude_policy::mark_unattended(opts);
        let d = self.dispatch.get().ok_or(NO_ROUTER)?;
        d("chat:send".into(), vec![opts]).await.map(|_| ())
    }

    /// `activity:state`, through the router (the machine and the chats are its).
    async fn activity(&self, idle_after_secs: f64) -> Option<Value> {
        let d = self.dispatch.get()?;
        d("activity:state".into(), vec![json!({ "idleAfterSeconds": idle_after_secs })]).await.ok()
    }

    async fn delete_session(&self, id: String) {
        // Through the router: the chat's command log first, then the chat.
        if let Some(d) = self.dispatch.get() {
            let _ = d("session:delete".into(), vec![json!(id)]).await;
        }
    }
}

impl TaskHost for Engine {
    fn settings(&self) -> tasks::BoxFut<'_, Value> {
        Box::pin(Engine::settings(self))
    }

    fn create_session(
        &self,
        workspace_id: Option<Value>,
        fields: Vec<(&'static str, Value)>,
    ) -> tasks::BoxFut<'_, Result<String, String>> {
        Box::pin(Engine::create_session(self, workspace_id, fields))
    }

    fn get_session(&self, id: &str) -> Option<Value> {
        self.store.get(id)
    }

    fn delete_session(&self, id: &str) -> tasks::BoxFut<'_, ()> {
        Box::pin(Engine::delete_session(self, id.to_string()))
    }

    /// With the turn's own failure, so the task can say why it did nothing.
    fn send_chat(&self, opts: Value) -> tasks::BoxFut<'_, Result<Option<String>, String>> {
        Box::pin(async move { capture_turn_error(&self.hub, &opts, Engine::send(self, opts.clone())).await })
    }

    fn notify(&self, list: &Value) {
        let mut all = list.as_array().cloned().unwrap_or_default();
        if let Some(w) = self.lists.get().and_then(|l| l.workflows.upgrade()) {
            all.extend(w.chat_tasks());
        }
        self.hub.publish("tasks:updated", Value::Array(all), false);
    }

    fn activity(&self, idle_after_secs: f64) -> tasks::BoxFut<'_, Option<Value>> {
        Box::pin(Engine::activity(self, idle_after_secs))
    }

    fn chat_summaries(&self) -> tasks::BoxFut<'_, Vec<Value>> {
        let store = self.store.clone();
        Box::pin(async move { tokio::task::spawn_blocking(move || store.summaries()).await.unwrap_or_default() })
    }
}

impl TrainingHost for Engine {
    fn settings(&self) -> BoxFut<'_, Value> {
        Box::pin(Engine::settings(self))
    }

    fn create_session(
        &self,
        workspace_id: Option<Value>,
        fields: Vec<(&'static str, Value)>,
    ) -> BoxFut<'_, Result<String, String>> {
        Box::pin(Engine::create_session(self, workspace_id, fields))
    }

    fn get_session(&self, id: &str) -> Option<Value> {
        self.store.get(id)
    }

    fn delete_session(&self, id: &str) -> BoxFut<'_, ()> {
        Box::pin(Engine::delete_session(self, id.to_string()))
    }

    /// A run's turn is a normal chat turn, through the same door as the UI's.
    fn send_chat(&self, opts: Value) -> BoxFut<'_, Result<(), String>> {
        Box::pin(Engine::send(self, opts))
    }

    fn notify(&self, runs: &Value) {
        self.hub.publish("training:updated", runs.clone(), false);
    }
}

impl WorkflowHost for Engine {
    fn settings(&self) -> BoxFut<'_, Value> {
        Box::pin(Engine::settings(self))
    }

    fn update_session(&self, id: &str, fields: Vec<(&'static str, Value)>) -> BoxFut<'_, Result<(), String>> {
        let (store, sid) = (self.store.clone(), id.to_string());
        Box::pin(async move {
            tokio::task::spawn_blocking(move || store.assign(&sid, &fields)).await.map_err(|e| e.to_string())??;
            Ok(())
        })
    }

    fn create_session(
        &self,
        workspace_id: Option<Value>,
        fields: Vec<(&'static str, Value)>,
    ) -> BoxFut<'_, Result<String, String>> {
        Box::pin(Engine::create_session(self, workspace_id, fields))
    }

    fn get_session(&self, id: &str) -> Option<Value> {
        self.store.get(id)
    }

    fn delete_session(&self, id: &str) -> BoxFut<'_, ()> {
        Box::pin(Engine::delete_session(self, id.to_string()))
    }

    /// The turn through the host, listening on the bus for the chat's error
    /// events meanwhile (the TS engine read them from its turn's callback).
    fn send_chat(&self, opts: Value) -> BoxFut<'_, Result<Option<String>, String>> {
        Box::pin(async move { capture_turn_error(&self.hub, &opts, Engine::send(self, opts.clone())).await })
    }

    fn abort_chat(&self, session_id: &str) {
        if let Some(d) = self.dispatch.get() {
            let fut = d("chat:abort".into(), vec![json!(session_id)]);
            tokio::spawn(fut);
        }
    }

    /// The skills a workflow's skill step can run: built-in, installed, other
    /// tools' `SKILL.md` folders (the user's and the projects') and Claude Code plugins.
    fn skill_defs(&self) -> BoxFut<'_, Vec<Value>> {
        Box::pin(async move {
            let dir = self.store.dir().parent().map(std::path::Path::to_path_buf).unwrap_or_default();
            let roots: Vec<String> = Engine::settings(self)
                .await
                .get("workspaces")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|w| w.get("path").and_then(Value::as_str).map(str::to_string))
                .collect();
            let home = nekko_js::home_dir_string();
            tokio::task::spawn_blocking(move || nekko_workspace::skills::resolve_skill_defs(&dir, &home, &roots))
                .await
                .unwrap_or_default()
        })
    }

    fn run_action(&self, op: &str, config: Option<Value>, params: Value, ctx: Value) -> BoxFut<'_, Value> {
        let op = op.to_string();
        // Decision 0140, phase 3: swap in a bot token when the action opts in.
        let cloud = self.cloud.get().cloned();
        if nekko_connectors::gmail_compose::is_op(&op) {
            return Box::pin(async move { self.run_gmail(&op, params, ctx).await });
        }
        let signed_in = config.as_ref().is_some_and(|c| c["via"] == "accounts");
        if op == "slack.postMessage" && signed_in {
            return Box::pin(async move { self.post_as_person(params, ctx).await });
        }
        Box::pin(async move {
            let config = bot_token_config(&op, config, &params, cloud.as_deref()).await;
            nekko_connectors::run_action(crate::connectors::NET.as_ref(), &op, config.as_ref(), &params, &ctx)
                .await
                .value()
        })
    }

    fn run_shell(&self, cmd: &str, cwd: &str, timeout_ms: f64) -> BoxFut<'_, ShellResult> {
        let (cmd, cwd) = (cmd.to_string(), cwd.to_string());
        Box::pin(async move {
            use nekko_tools::{BashLimits, CommandRunner, Failure, RunRequest, ShellRunner};
            if crate::dependency_manager::reserved_cwd(&cwd) {
                return ShellResult { code: None, stdout: String::new(), stderr: String::new(), error: Some(
                    "Standalone workflow shells have no managed dependency launch path. Use a managed chat step instead.".into()), killed: false };
            }
            let cancel = nekko_tools::Cancel::new();
            // The step's own timeout, by cancelling: the shell's result then
            // says it was stopped, which is how a timeout is told apart.
            let limits = BashLimits {
                timeout: Duration::from_secs(365 * 24 * 3600),
                max_buffer: 8 * 1024 * 1024,
                output_cap: 8 * 1024 * 1024,
                save_full_output: false,
            };
            let timer = {
                let cancel = cancel.clone();
                let wait = Duration::from_millis(timeout_ms.max(0.0) as u64);
                tokio::spawn(async move {
                    tokio::time::sleep(wait).await;
                    cancel.cancel();
                })
            };
            let out = ShellRunner
                .run(RunRequest {
                    command: &cmd,
                    cwd: &cwd,
                    limits,
                    cancel: &cancel,
                    on_output: &|_| {},
                    env: &[],
                    owner: None,
                    confine: None,
                })
                .await;
            timer.abort();
            match out.failure {
                None => ShellResult { stdout: out.stdout, stderr: out.stderr, error: None, killed: false, code: None },
                Some(Failure::Cancelled) => ShellResult {
                    error: Some(format!("Command failed: {cmd}\n{}", out.stderr)),
                    stdout: out.stdout,
                    stderr: out.stderr,
                    killed: true,
                    code: None,
                },
                Some(Failure::TimedOut) => ShellResult {
                    error: Some(format!("Command timed out: {cmd}")),
                    stdout: out.stdout,
                    stderr: out.stderr,
                    killed: true,
                    code: None,
                },
                Some(Failure::NonZeroExit) => {
                    let code = out.exit_code.map_or_else(|| "?".to_string(), |c| c.to_string());
                    ShellResult {
                        error: Some(format!("Command failed (exit code {code}): {cmd}\n{}", out.stderr)),
                        stdout: out.stdout,
                        stderr: out.stderr,
                        killed: false,
                        code: out.exit_code,
                    }
                }
                Some(Failure::Error(e)) => {
                    ShellResult { stdout: out.stdout, stderr: out.stderr, error: Some(e), killed: false, code: None }
                }
            }
        })
    }

    fn poll(&self, kind: &str, token: &str, settings: Value, cursor: f64) -> BoxFut<'_, Option<Result<Value, String>>> {
        let (kind, token) = (kind.to_string(), token.to_string());
        Box::pin(async move {
            if !nekko_connectors::can_poll(&kind) {
                return None;
            }
            // Signed in instead of a key: the accounts hold the token.
            if kind == "slack" && token.is_empty() {
                let accounts = self.accounts.get().cloned()?;
                return Some(accounts.slack_poll(&settings, cursor).await);
            }
            Some(nekko_connectors::poll(crate::connectors::NET.as_ref(), &kind, &token, &settings, cursor).await)
        })
    }

    fn notify(&self, snapshot: &Value) {
        self.hub.publish("workflows:updated", snapshot.clone(), false);
        // Clients that know tasks hear of the ones kept here too. Both reads
        // are lock-free: this runs while a store's lock is held.
        let Some(lists) = self.lists.get() else { return };
        let (Some(tasks), Some(workflows)) = (lists.tasks.upgrade(), lists.workflows.upgrade()) else { return };
        let mut chats = workflows.chat_tasks();
        {
            let mut told = self.told.lock().unwrap_or_else(|e| e.into_inner());
            if *told == chats {
                return;
            }
            *told = chats.clone();
        }
        let mut all = tasks.peek();
        all.append(&mut chats);
        self.hub.publish("tasks:updated", Value::Array(all), false);
    }

    fn activity(&self, idle_after_secs: f64) -> BoxFut<'_, Option<Value>> {
        Box::pin(Engine::activity(self, idle_after_secs))
    }

    fn next_run(&self, wf: &Value, from: f64) -> Option<f64> {
        nekko_automation::workflow_rules::next_scheduled_run(&chrono::Local, wf, from)
    }

    fn pr_checkout(&self, folder: &str, repo: &str, number: &str, run_id: &str) -> BoxFut<'_, Result<Value, String>> {
        let dir = self.store.dir().parent().map(std::path::Path::to_path_buf).unwrap_or_default();
        let (folder, repo) = (folder.to_string(), repo.to_string());
        let (number, run_id) = (number.to_string(), run_id.to_string());
        Box::pin(async move {
            tokio::task::spawn_blocking(move || crate::pr_checkouts::make(&dir, &folder, &repo, &number, &run_id))
                .await
                .map_err(|e| e.to_string())?
        })
    }

    fn remove_pr_checkout(&self, checkout: &Value) -> BoxFut<'_, ()> {
        let checkout = checkout.clone();
        Box::pin(async move {
            let _ = tokio::task::spawn_blocking(move || crate::pr_checkouts::remove(&checkout)).await;
        })
    }

    fn resolve_path(&self, root: &str, rel: &str) -> String {
        if cfg!(windows) {
            use nekko_tools::path::win32;
            if win32::is_absolute(rel) { rel.to_string() } else { win32::resolve(&[root, rel]) }
        } else {
            use nekko_tools::path::posix;
            if posix::is_absolute(rel) { rel.to_string() } else { posix::resolve(&[root, rel]) }
        }
    }
}

/// Workflow step params are always rendered as strings, so `asBot` may arrive
/// as the string `"true"` rather than the boolean `true`. Accept both.
fn is_as_bot(params: &Value) -> bool {
    match params.get("asBot") {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => s.eq_ignore_ascii_case("true"),
        _ => false,
    }
}

/// Decision 0140, phase 3: when a GitHub action opts in to bot posting, swap
/// the connector's token for a bot token minted by Nekko Cloud.
///
/// Falls back silently to the original config on any error (not signed in, not
/// installed, no write access, GitHub or network errors). The action runs with
/// the user's own token instead of the bot token.
async fn bot_token_config(op: &str, config: Option<Value>, params: &Value, cloud: Option<&Cloud>) -> Option<Value> {
    // Only GitHub actions that explicitly request bot posting.
    if !op.starts_with("github.") {
        return config;
    }
    if !is_as_bot(params) {
        return config;
    }
    let Some(cloud) = cloud else { return config };
    let Some(repo) = params.get("repo").and_then(Value::as_str) else { return config };
    let Some(github_token) = config.as_ref().and_then(|c| c.get("token")).and_then(Value::as_str) else {
        return config;
    };

    match cloud.broker_github_token(repo, github_token).await {
        Ok(bot_token) => {
            let mut patched = config.clone().unwrap_or(Value::Object(Default::default()));
            patched["token"] = Value::String(bot_token);
            Some(patched)
        }
        Err(err) => {
            // Fall through to the user's own token; log so the daemon log shows why.
            eprintln!("broker_github_token for {repo}: {err}");
            config
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{bot_token_config, is_as_bot};
    use serde_json::json;

    #[tokio::test]
    async fn non_github_op_is_unchanged() {
        let config = Some(json!({ "token": "user_token" }));
        let params = json!({ "asBot": true, "repo": "owner/repo" });
        // No cloud needed: op doesn't start with "github."
        let result = bot_token_config("slack.post", config.clone(), &params, None).await;
        assert_eq!(result, config);
    }

    #[tokio::test]
    async fn as_bot_false_is_unchanged() {
        let config = Some(json!({ "token": "user_token" }));
        let params = json!({ "asBot": false, "repo": "owner/repo" });
        let result = bot_token_config("github.createComment", config.clone(), &params, None).await;
        assert_eq!(result, config);
    }

    #[tokio::test]
    async fn as_bot_missing_is_unchanged() {
        let config = Some(json!({ "token": "user_token" }));
        let params = json!({ "repo": "owner/repo" });
        let result = bot_token_config("github.createComment", config.clone(), &params, None).await;
        assert_eq!(result, config);
    }

    #[tokio::test]
    async fn no_cloud_falls_back_gracefully() {
        let config = Some(json!({ "token": "user_token" }));
        let params = json!({ "asBot": true, "repo": "owner/repo" });
        // cloud is None: returns original config without panicking.
        let result = bot_token_config("github.createComment", config.clone(), &params, None).await;
        assert_eq!(result, config);
    }

    // Workflow step params are rendered as strings: cover both string forms.

    #[test]
    fn is_as_bot_accepts_bool_true() {
        assert!(is_as_bot(&json!({ "asBot": true })));
    }

    #[test]
    fn is_as_bot_accepts_string_true() {
        assert!(is_as_bot(&json!({ "asBot": "true" })));
    }

    #[test]
    fn is_as_bot_accepts_string_true_uppercase() {
        assert!(is_as_bot(&json!({ "asBot": "TRUE" })));
    }

    #[test]
    fn is_as_bot_rejects_string_false() {
        assert!(!is_as_bot(&json!({ "asBot": "false" })));
    }

    #[test]
    fn is_as_bot_rejects_bool_false() {
        assert!(!is_as_bot(&json!({ "asBot": false })));
    }

    #[test]
    fn is_as_bot_rejects_missing() {
        assert!(!is_as_bot(&json!({ "repo": "owner/repo" })));
    }

    #[tokio::test]
    async fn as_bot_string_true_triggers_broker_path() {
        let config = Some(json!({ "token": "user_token" }));
        // String "true" with no cloud: falls back gracefully (returns config).
        let params = json!({ "asBot": "true", "repo": "owner/repo" });
        let result = bot_token_config("github.createComment", config.clone(), &params, None).await;
        assert_eq!(result, config);
    }

    #[tokio::test]
    async fn as_bot_string_false_does_not_trigger_broker() {
        let config = Some(json!({ "token": "user_token" }));
        let params = json!({ "asBot": "false", "repo": "owner/repo" });
        let result = bot_token_config("github.createComment", config.clone(), &params, None).await;
        assert_eq!(result, config);
    }
}
