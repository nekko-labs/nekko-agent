//! The chat's side of controlling other Mac apps (system_permission.rs): the
//! card, held commands, and the `request_system_permission` tool.

use super::*;
use crate::system_permission::{Asker, Gate, No, Phase};
use nekko_native::automation::App;
use nekko_tools::app_control::AppRef;
use turn::system_permission as words;

/// How long the tool waits for a person. The bridge's own request gives up at
/// five minutes, and would tell the agent Nekko cannot be reached.
const TOOL_WAIT: Duration = Duration::from_secs(270);

/// One request's cards, shown as approvals of the chat.
struct Card<'a> {
    turns: &'a Turns,
    shared: &'a Shared,
    /// The tool the card is about, and its input: a held command, or the ask itself.
    call: Value,
    reason: Option<&'a str>,
    up: Mutex<Option<String>>,
}

impl Asker for Card<'_> {
    fn ask<'a>(&'a self, phase: Phase, app: &'a App) -> Pin<Box<dyn Future<Output = bool> + Send + 'a>> {
        // Its own id: the held call's may be asked about too, by its mode.
        let id = format!("permission_{}", crate::harness::new_token());
        *lock(&self.up) = Some(id.clone());
        Box::pin(async move {
            let mut call = self.call.clone();
            call["id"] = json!(id);
            let mut detail = json!({ "kind": "control_app", "phase": phase.key(), "app": app.name });
            if let Some(reason) = self.reason {
                detail["reason"] = json!(reason);
            }
            self.turns
                .ask_approval(
                    self.shared,
                    &call,
                    &phase.sentence(&app.name),
                    &json!("medium"),
                    // In every mode: macOS would ask in every mode.
                    true,
                    Some(("systemPermission", &detail)),
                )
                .await
        })
    }

    fn settle(&self, allowed: bool) {
        if let Some(id) = lock(&self.up).take() {
            self.turns.pending.approve_by(&self.shared.session_id, &id, allowed, json!({ "via": "macOS" }));
        }
    }
}

impl Turns {
    /// Holds a command that controls Mac apps until each may be controlled.
    /// `Some` is what the agent reads instead of the command running.
    pub(super) async fn app_control_refusal(
        &self,
        shared: &Shared,
        tool: &str,
        command: &str,
        executed_by: Option<&str>,
    ) -> Option<String> {
        let gate = crate::system_permission::gate()?;
        for app in gate.needed(command).await {
            if shared.unattended.is_on() {
                return Some(words::nobody(&app.name, true));
            }
            let mut call = json!({ "name": tool, "input": { "command": command } });
            if let Some(by) = executed_by {
                call["executedBy"] = json!(by);
            }
            let card = Card { turns: self, shared, call, reason: None, up: Mutex::default() };
            if let Err(no) = gate.request(&card, &app).await {
                return Some(words::refused(&app.name, true, no == No::Macos));
            }
        }
        None
    }

    /// `request_system_permission`: what the agent reads, or why it cannot be asked.
    pub(super) async fn request_app_control(&self, shared: &Shared, input: &Value) -> Result<String, String> {
        let gate: &Gate = crate::system_permission::gate().ok_or("Only a Mac asks before one app controls another.")?;
        let (named, reason) = words::parse(input)?;
        let app = match gate.find(AppRef::Name(named.clone())).await {
            Some(app) => Some(app),
            None => gate.find(AppRef::Id(named.clone())).await,
        };
        let Some(app) = app else { return Err(words::not_installed(&named)) };
        if gate.allowed(&app).await {
            return Ok(words::allowed(&app.name));
        }
        if shared.unattended.is_on() {
            return Err(words::nobody(&app.name, false));
        }
        let call = json!({ "name": words::REQUEST_SYSTEM_PERMISSION, "input": { "app": app.name, "reason": reason } });
        let card = Card { turns: self, shared, call, reason: Some(&reason), up: Mutex::default() };
        match tokio::time::timeout(TOOL_WAIT, gate.request(&card, &app)).await {
            Ok(Ok(())) => Ok(words::allowed(&app.name)),
            Ok(Err(no)) => Err(words::refused(&app.name, false, no == No::Macos)),
            Err(_) => {
                let id = lock(&card.up).clone();
                card.settle(false);
                // The wait that says so was dropped with the timeout.
                shared.emit(json!({ "type": "approval_resolved", "sessionId": shared.session_id, "callId": id }));
                Err(words::nobody(&app.name, false))
            }
        }
    }
}
