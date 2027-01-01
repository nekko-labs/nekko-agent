//! One running agent app and its ACP session: the handshake (`initialize`,
//! then `session/new`, `session/resume` or `session/load`) and what it
//! reported (capabilities, modes, models).
//!
//! Nekko never signs an app in. When the app says it needs it
//! (`auth_required`), the message tells the user to sign in with the app
//! itself; `authenticate` is not called, since an agent-owned login may open a
//! browser or read a key, which only the user may start.

use crate::proc::{Launch, Proc};
use crate::wire::{Conn, Inbound, RpcError, code};
use serde_json::{Value, json};
use std::time::Duration;

/// The newest ACP protocol version spoken.
pub const PROTOCOL_VERSION: u64 = 1;
/// `initialize` may wait on a package manager fetching an adapter (`npx`).
const INITIALIZE_TIMEOUT: Duration = Duration::from_secs(180);
/// `session/new` and `session/load` start the app's own MCP servers.
const SESSION_TIMEOUT: Duration = Duration::from_secs(120);

/// What Nekko offers the app as a client.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ClientCaps {
    /// `fs/read_text_file` and `fs/write_text_file`.
    pub fs: bool,
    /// `terminal/*`.
    pub terminal: bool,
}

/// The app's name and version as it reports them.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct AgentInfo {
    pub name: Option<String>,
    pub version: Option<String>,
}

/// How the session came to be.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Started {
    New,
    /// The app's earlier session came back (`session/resume` or `session/load`).
    Resumed,
}

/// A running app with one open session.
pub struct Agent {
    proc: Proc,
    /// The app's name, for messages.
    pub app: String,
    pub launch: Launch,
    pub session_id: String,
    pub started: Started,
    pub caps: Value,
    pub info: AgentInfo,
    /// `modes` from `session/new`: `{ currentModeId, availableModes }`.
    pub modes: Option<Value>,
    /// `models` from `session/new` (`{ currentModelId, availableModels }`), where the app offers them.
    pub models: Option<Value>,
}

fn sign_in_message(app: &str) -> String {
    format!("{app} needs you to sign in. Open it in a terminal, sign in there, then send your message again.")
}

/// Whether an app is signed in, as it answers `session/new` itself.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SignIn {
    SignedIn,
    /// The app answered `auth_required`.
    SignedOut,
    /// It did not get that far: not installed, crashed, timed out.
    Failed(String),
}

/// Ask an app whether it is signed in, the only way ACP offers: start it and
/// open a session (`auth_required` means signed out), then end it. Nekko never
/// reads the app's login. The session is opened in `launch.cwd`, so use a
/// folder of Nekko's own, not a project: some apps list sessions per folder.
pub async fn sign_in_state(app: &str, launch: Launch) -> SignIn {
    match Agent::start(app, launch, ClientCaps { fs: false, terminal: false }, None).await {
        Ok(mut agent) => {
            agent.kill();
            SignIn::SignedIn
        }
        // The message may carry the app's stderr after it.
        Err(e) if e.starts_with(&sign_in_message(app)) => SignIn::SignedOut,
        Err(e) => SignIn::Failed(e),
    }
}

/// Send a request and wait for its answer, setting aside what arrives
/// meanwhile: updates (a session replay) are dropped, and requests the app
/// makes before there is a turn to answer them in are declined.
async fn call(conn: &mut Conn, method: &str, params: Value, timeout: Duration, app: &str) -> Result<Value, RpcError> {
    let id = conn.request(method, params).map_err(|e| RpcError::internal(e.to_string()))?;
    let wait = async {
        loop {
            match conn.recv().await {
                Some(Inbound::Response { id: got, result }) if got == id => return result,
                Some(Inbound::Response { .. } | Inbound::Notification { .. }) => {}
                Some(Inbound::Request { id, method, .. }) => conn.respond(&id, Err(decline(&method))),
                None => return Err(RpcError::internal(format!("{app} stopped before it answered {method}."))),
            }
        }
    };
    tokio::time::timeout(timeout, wait)
        .await
        .unwrap_or_else(|_| Err(RpcError::internal(format!("{app} did not answer {method} in time."))))
}

/// The answer to a request the app made outside a turn.
pub(crate) fn decline(method: &str) -> RpcError {
    RpcError::method_not_found(method)
}

/// The answer to a permission request nobody can ask about: cancelled.
pub(crate) fn cancelled_outcome() -> Value {
    json!({ "outcome": { "outcome": "cancelled" } })
}

impl Agent {
    /// Start `launch`, shake hands, and open the session: the app's earlier
    /// one (`resume`) when the app can bring it back, else a new one.
    pub async fn start(app: &str, launch: Launch, caps: ClientCaps, resume: Option<&str>) -> Result<Self, String> {
        Self::start_on(Proc::spawn(&launch)?, app, launch, caps, resume).await
    }

    /// [`Agent::start`] on a process (or connection) already made.
    pub async fn start_on(
        mut proc: Proc,
        app: &str,
        launch: Launch,
        caps: ClientCaps,
        resume: Option<&str>,
    ) -> Result<Self, String> {
        match Self::open(&mut proc, app, &launch, caps, resume).await {
            Ok((session_id, started, agent_caps, info, modes, models)) => {
                Ok(Self { proc, app: app.into(), launch, session_id, started, caps: agent_caps, info, modes, models })
            }
            Err(e) => {
                let diag = proc.diagnostics(app);
                let last = proc.last_lines(6);
                proc.kill_tree();
                // Whatever the app printed before it failed says why, when it
                // exited; the error alone does when it answered.
                Err(if proc_gone(&e) {
                    format!(
                        "{e}
{diag}"
                    )
                } else if last.trim().is_empty() {
                    e
                } else {
                    format!(
                        "{e}
{last}"
                    )
                })
            }
        }
    }

    #[allow(clippy::type_complexity)]
    async fn open(
        proc: &mut Proc,
        app: &str,
        launch: &Launch,
        caps: ClientCaps,
        resume: Option<&str>,
    ) -> Result<(String, Started, Value, AgentInfo, Option<Value>, Option<Value>), String> {
        let conn = &mut proc.conn;
        let init = call(
            conn,
            "initialize",
            json!({
                "protocolVersion": PROTOCOL_VERSION,
                "clientCapabilities": {
                    "fs": { "readTextFile": caps.fs, "writeTextFile": caps.fs },
                    "terminal": caps.terminal,
                },
                "clientInfo": { "name": "nekko-agent", "title": "Nekko Agent", "version": env!("CARGO_PKG_VERSION") },
            }),
            INITIALIZE_TIMEOUT,
            app,
        )
        .await
        .map_err(|e| format!("{app} did not start its protocol: {}", e.message))?;
        let version = init.get("protocolVersion").and_then(Value::as_u64).unwrap_or(PROTOCOL_VERSION);
        if version != PROTOCOL_VERSION {
            return Err(format!(
                "{app} speaks ACP version {version}, which this Nekko Agent does not. Update one of them."
            ));
        }
        let agent_caps = init.get("agentCapabilities").cloned().unwrap_or_else(|| json!({}));
        let info = AgentInfo {
            name: init.pointer("/agentInfo/name").and_then(Value::as_str).map(str::to_string),
            version: init.pointer("/agentInfo/version").and_then(Value::as_str).map(str::to_string),
        };
        let cwd = launch.cwd.to_string_lossy().into_owned();

        if let Some(id) = resume.filter(|s| !s.is_empty()) {
            // `session/resume` brings the session back without replaying it.
            let method = if agent_caps.pointer("/sessionCapabilities/resume").is_some_and(|v| !v.is_null()) {
                Some("session/resume")
            } else if agent_caps.get("loadSession") == Some(&Value::Bool(true)) {
                Some("session/load")
            } else {
                None
            };
            if let Some(method) = method {
                let params = json!({ "sessionId": id, "cwd": cwd, "mcpServers": [] });
                // A session the app no longer has is not an error: start a new one.
                if let Ok(r) = call(conn, method, params, SESSION_TIMEOUT, app).await {
                    let modes = r.get("modes").filter(|m| !m.is_null()).cloned();
                    let models = r.get("models").filter(|m| !m.is_null()).cloned();
                    return Ok((id.to_string(), Started::Resumed, agent_caps, info, modes, models));
                }
            }
        }
        let new = call(conn, "session/new", json!({ "cwd": cwd, "mcpServers": [] }), SESSION_TIMEOUT, app)
            .await
            .map_err(|e| {
                if e.code == code::AUTH_REQUIRED {
                    sign_in_message(app)
                } else {
                    format!("{app} could not start a session: {}", e.message)
                }
            })?;
        let id = new
            .get("sessionId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| format!("{app} did not give a session id."))?
            .to_string();
        let modes = new.get("modes").filter(|m| !m.is_null()).cloned();
        let models = new.get("models").filter(|m| !m.is_null()).cloned();
        Ok((id, Started::New, agent_caps, info, modes, models))
    }

    pub fn conn(&mut self) -> &mut Conn {
        &mut self.proc.conn
    }

    pub fn alive(&mut self) -> bool {
        self.proc.alive()
    }

    /// The app's process id, while it runs.
    pub fn pid(&self) -> Option<u32> {
        self.proc.pid()
    }

    pub fn kill(&mut self) {
        self.proc.kill_tree();
    }

    pub fn diagnostics(&mut self) -> String {
        let app = self.app.clone();
        self.proc.diagnostics(&app)
    }

    /// Whether the app takes images in a prompt.
    pub fn takes_images(&self) -> bool {
        self.caps.pointer("/promptCapabilities/image") == Some(&Value::Bool(true))
    }

    /// The ids of the models the app offers, and the current one.
    pub fn model_ids(&self) -> (Vec<String>, Option<String>) {
        let models = self.models.as_ref();
        let ids = models
            .and_then(|m| m.get("availableModels"))
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|m| m.get("modelId").and_then(Value::as_str).map(str::to_string))
            .collect();
        (ids, models.and_then(|m| m.get("currentModelId")).and_then(Value::as_str).map(str::to_string))
    }

    /// Ask the app to use model `id` (`session/set_model`). The app may not
    /// support it; the error says so.
    pub async fn set_model(&mut self, id: &str) -> Result<(), String> {
        let params = json!({ "sessionId": self.session_id, "modelId": id });
        let app = self.app.clone();
        call(&mut self.proc.conn, "session/set_model", params, Duration::from_secs(30), &app)
            .await
            .map(|_| ())
            .map_err(|e| e.message)?;
        if let Some(models) = self.models.as_mut() {
            models["currentModelId"] = json!(id);
        }
        Ok(())
    }

    /// Ask the app to switch to mode `id` (`session/set_mode`).
    pub async fn set_mode(&mut self, id: &str) -> Result<(), String> {
        let params = json!({ "sessionId": self.session_id, "modeId": id });
        let app = self.app.clone();
        call(&mut self.proc.conn, "session/set_mode", params, Duration::from_secs(30), &app)
            .await
            .map(|_| ())
            .map_err(|e| e.message)?;
        if let Some(modes) = self.modes.as_mut() {
            modes["currentModeId"] = json!(id);
        }
        Ok(())
    }

    /// [`Agent::diagnostics`] once its output has closed (it may still be exiting).
    pub async fn exit_diagnostics(&mut self) -> String {
        let app = self.app.clone();
        self.proc.diagnostics_after_exit(&app).await
    }

    /// Set aside what the app sent while no turn was running (a late update,
    /// a request nobody could answer), so it is not read as part of the next turn.
    pub(crate) fn drain_idle(&mut self) {
        while let Some(item) = self.proc.conn.try_recv() {
            if let Inbound::Request { id, method, .. } = item {
                let answer = if method == "session/request_permission" {
                    Ok(cancelled_outcome())
                } else {
                    Err(decline(&method))
                };
                self.proc.conn.respond(&id, answer);
            }
        }
    }
}

fn proc_gone(message: &str) -> bool {
    message.contains("stopped before it answered")
}
