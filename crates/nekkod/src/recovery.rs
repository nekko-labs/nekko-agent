//! One unattended continuation per interrupted foreground turn. Never replay tools directly.
use crate::routes::Ctx;
use serde_json::{Value, json};

pub fn enabled(settings: &Value, id: &str) -> bool {
    settings["automaticRecovery"] == true
        || settings["recoveryChatIds"].as_array().is_some_and(|ids| ids.iter().any(|v| v == id))
}

pub fn transient(message: &str) -> bool {
    let m = message.to_ascii_lowercase();
    ![
        "quota",
        "billing",
        "unauthorized",
        "invalid api key",
        "payment required",
        "usage limit",
        "permission denied",
        "context length",
    ]
    .iter()
    .any(|s| m.contains(s))
        && (m.split_whitespace().any(|s| {
            matches!(s.trim_matches(|c: char| c.is_ascii_punctuation()), "429" | "502" | "503" | "504" | "529")
        }) || ["temporarily unavailable", "timed out", "overloaded", "rate limit", "connection reset"]
            .iter()
            .any(|s| m.contains(s))
            || m.trim_end_matches('.') == "terminated")
}

fn eligible(s: &Value, failure: &Value) -> bool {
    let last = s["messages"].as_array().and_then(|ms| ms.last());
    failure["recoveryId"].is_string()
        && s["turnFailure"] == *failure
        && failure.get("continueAt").is_none()
        && last.is_some_and(|m| m["id"].is_string() && m["id"] == failure["afterMessageId"])
        && s["messages"].as_array().is_some_and(|ms| ms.iter().any(|m| m["role"] == "user"))
        && s["queue"].as_array().is_none_or(Vec::is_empty)
        && ["providerId", "modelId"].iter().all(|k| nekko_js::truthy(s.get(k)))
        && ![
            "activeRun",
            "offline",
            "archivedAt",
            "incognito",
            "parentSessionId",
            "claudeCodeSubagent",
            "pendingApproval",
            "pendingQuestion",
        ]
        .iter()
        .any(|k| nekko_js::truthy(s.get(k)))
}

pub fn on_error(ctx: &Ctx, id: String, message: String) {
    let ctx = ctx.clone();
    tokio::spawn(async move {
        // The event reaches the hub just before end_turn saves the failure.
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        let store = ctx.sessions_of(&id);
        let sid = id.clone();
        if let Ok(Some(s)) = tokio::task::spawn_blocking(move || store.get(&sid)).await
            && s["turnFailure"]["message"] == message
            && eligible(&s, &s["turnFailure"])
        {
            schedule(&ctx, id, s["turnFailure"].clone());
        }
    });
}

pub fn schedule(ctx: &Ctx, id: String, failure: Value) {
    let ctx = ctx.clone();
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        let stores = ctx.profiles.stores_of(&id);
        let sid = id.clone();
        let saved = tokio::task::spawn_blocking(move || {
            if !enabled(&stores.settings.store.shared(), &sid) {
                return None;
            }
            stores
                .sessions
                .update_if(&sid, |obj| {
                    if !eligible(&Value::Object(obj.clone()), &failure) {
                        return Err("Recovery expired".into());
                    }
                    obj.get_mut("turnFailure").and_then(Value::as_object_mut).unwrap().remove("recoveryId");
                    Ok(true)
                })
                .ok()
                .flatten()
        })
        .await;
        let Ok(Some(s)) = saved else { return };
        if ctx.compactions.is_compacting(&id)
            || ctx.admission.is_admitting(&id)
            || crate::routes::running_chats(&ctx).contains(&id)
            || ctx.turns.pending.snapshot().get(&id).is_some()
        {
            return;
        }
        let opts = json!({"sessionId":id,"providerId":s["providerId"],"modelId":s["modelId"],"text":"","resume":true,"unattended":true});
        if let Err(e) = crate::routes::route(&ctx, "chat:send", vec![opts]).await {
            ctx.hub.publish("agent:event", json!({"type":"error", "sessionId":id,"message":e}), false);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scoped_and_temporary_only() {
        assert!(!enabled(&json!({}), "a"));
        assert!(enabled(&json!({"automaticRecovery":true}), "b"));
        let settings = json!({"recoveryChatIds":["a"]});
        assert!(enabled(&settings, "a") && !enabled(&settings, "b"));
        for m in ["HTTP 503: overloaded", "429 rate limit", "request timed out"] {
            assert!(transient(m));
        }
        for m in ["Stopped", "401", "429 quota exceeded", "permission denied"] {
            assert!(!transient(m));
        }
    }
    #[test]
    fn same_failure_only() {
        let f = json!({"afterMessageId":"m","recoveryId":"r"});
        let s = json!({"providerId":"p","modelId":"m","messages":[{"role":"user","id":"m"}],"turnFailure":f});
        assert!(eligible(&s, &f));
        for key in ["archivedAt", "activeRun", "pendingApproval", "offline", "incognito", "turnFailure"] {
            let mut changed = s.clone();
            changed[key] = json!(true);
            assert!(!eligible(&changed, &f));
        }
        assert!(!eligible(&s, &json!({"afterMessageId":"m"})));
    }
}
