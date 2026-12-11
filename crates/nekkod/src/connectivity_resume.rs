//! Carrying an agent app's reply on by itself when the internet comes back
//! (#1179, spec/chat/internet-recovery.md).
//!
//! A native model call waits inside its own request and repeats that same call
//! (connectivity.rs). A Claude Agent chat cannot: Claude Code owns its request
//! and gives up after its own retries, so the reply ends interrupted. Continue
//! then sends it a short "carry on" message (turns.rs `CONTINUE_AFTER_LOST`),
//! which is a new request to the provider.
//!
//! With Settings › Automatically resume after internet restoration on when the
//! reply was cut off, the turn marks its failure `autoContinue`. The monitor
//! tells this module when the internet is back for a chat whose reply already
//! ended (within its 30-minute window); this sends Continue for it, once, if
//! the chat still ends on that interruption and the setting is still on.
//!
//! Nobody presses anything, so the turn is `unattended`: on a Claude plan the
//! Claude policy's unattended-runs row has to allow it (claude_policy.rs).
//! Dismiss, a new turn, Stop, archiving and turning the setting off all retire it.

use crate::routes::Ctx;
use serde_json::{Value, json};

/// Hook the monitor up at boot.
pub fn start(ctx: &Ctx) {
    let c = ctx.clone();
    ctx.turns.connectivity().on_restored(std::sync::Arc::new(move |id: String| {
        let ctx = c.clone();
        tokio::spawn(async move { fire(&ctx, &id).await });
    }));
}

/// Whether this chat should be continued now: it still ends on the
/// interruption the internet caused, marked for automatic Continue, and can
/// take a turn.
pub fn due(session: &Value, setting_on: bool) -> bool {
    let t = |k: &str| nekko_js::truthy(session.get(k));
    let Some(obj) = session.as_object() else { return false };
    setting_on
        && crate::turns::lost_reply_ends(obj)
        && session.pointer("/turnFailure/autoContinue") == Some(&Value::Bool(true))
        && t("providerId")
        && t("modelId")
        && !t("archivedAt")
        && !t("activeRun")
        && !t("offline")
        && !t("incognito")
}

fn running(ctx: &Ctx, id: &str) -> bool {
    ctx.compactions.is_compacting(id)
        || ctx.admission.is_admitting(id)
        || crate::routes::running_chats(ctx).iter().any(|r| r == id)
}

async fn fire(ctx: &Ctx, id: &str) {
    let (store, sid) = (ctx.sessions_of(id), id.to_string());
    let Some(session) = tokio::task::spawn_blocking(move || store.get(&sid)).await.ok().flatten() else { return };
    let on = ctx.turns.auto_resume_on(id).await;
    if !due(&session, on) || running(ctx, id) {
        return;
    }
    // Spent whatever happens next: a second loss leaves a plain Continue, never a loop.
    let mut failure = session["turnFailure"].clone();
    if let Some(f) = failure.as_object_mut() {
        f.remove("autoContinue");
    }
    let (store, sid) = (ctx.sessions_of(id), id.to_string());
    let _ = tokio::task::spawn_blocking(move || store.set_options(&sid, &json!({ "turnFailure": failure }))).await;
    let notice = crate::connectivity::notice(
        "resuming",
        "Automatically continuing after the internet came back: the agent gets a new message asking it to carry on. This is a new request to the provider and may incur charges.",
    );
    let incognito = false; // `due` refuses incognito chats.
    let sink = ctx.turns.connectivity_sink(&ctx.sessions_of(id), &ctx.hub, id, incognito);
    sink(notice).await;
    // As the chat's Continue sends it (turns.rs reads the saved interruption).
    let opts = json!({
        "sessionId": id,
        "providerId": session.get("providerId"),
        "modelId": session.get("modelId"),
        "text": "",
        "resume": true,
        "unattended": true,
    });
    if let Err(e) = crate::routes::route(ctx, "chat:send", vec![opts]).await {
        ctx.hub.publish(
            "agent:event",
            json!({ "type": "error", "sessionId": id, "message": format!("The internet came back, but the chat could not continue: {e}") }),
            false,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chat() -> Value {
        json!({
            "id": "s1", "providerId": "p", "modelId": "m",
            "messages": [{ "id": "u1" }, { "id": "a1" }],
            "turnFailure": { "message": crate::connectivity::LOST, "afterMessageId": "a1", "autoContinue": true },
        })
    }

    #[test]
    fn continues_a_marked_interruption_while_the_setting_is_on() {
        assert!(due(&chat(), true));
        assert!(!due(&chat(), false), "turning the setting off retires it");
    }

    #[test]
    fn is_not_due_once_anything_retired_it() {
        let with = |k: &str, v: Value| {
            let mut c = chat();
            c[k] = v;
            c
        };
        // Dismissed, or a new turn started (both drop the failure).
        assert!(!due(&with("turnFailure", Value::Null), true));
        assert!(!due(&with("messages", json!([{ "id": "u1" }, { "id": "a1" }, { "id": "u2" }])), true));
        assert!(!due(&with("activeRun", json!({ "startedAt": 1 })), true));
        assert!(!due(&with("archivedAt", json!(1)), true));
        assert!(!due(&with("offline", json!(true)), true));
        assert!(!due(&with("incognito", json!(true)), true));
        // Not marked: opted out when it was cut off, or already continued once.
        assert!(!due(
            &with("turnFailure", json!({ "message": crate::connectivity::LOST, "afterMessageId": "a1" })),
            true
        ));
        // Another failure.
        assert!(!due(
            &with("turnFailure", json!({ "message": "HTTP 500", "afterMessageId": "a1", "autoContinue": true })),
            true
        ));
    }
}
