//! Usage reports for web tasks (spec/agents/web-tasks.md): how each prompt
//! was answered, for people who turned reports on. Philip asked for this to
//! learn whether the agent does what the person wanted, and why they say no.
//!
//! Fixed words and one count only. Never a site, an amount, a file name, a
//! folder, the goal or anything a page said: those are in the prompt's detail
//! and none of them is copied here.

use serde_json::{Map, Value, json};

const KINDS: &[&str] = &["task", "stop", "download", "sign_in"];
const STOPS: &[&str] = &["pay", "password", "send", "delete", "script", "site"];

/// Who answered, as one of a few words.
fn answered_by(by: &Value) -> &'static str {
    match by.get("via").and_then(Value::as_str) {
        Some("this computer") => "computer",
        Some("yolo") => "mode",
        Some("workflow policy") => "policy",
        Some("download rule") => "rule",
        Some(_) => "remote",
        None => "nobody",
    }
}

/// The `web_task_prompt` event for one prompt, or `None` for a detail this
/// build does not know.
pub fn row(detail: &Value, answer: &str, by: &Value) -> Option<Value> {
    let kind = detail.get("kind").and_then(Value::as_str).filter(|k| KINDS.contains(k))?;
    let mut row = Map::new();
    row.insert("kind".into(), json!(kind));
    row.insert("answer".into(), json!(answer));
    row.insert("by".into(), json!(answered_by(by)));
    match kind {
        "task" => {
            row.insert("sites".into(), json!(detail.get("sites").and_then(Value::as_array).map_or(0, Vec::len)));
        }
        "stop" => {
            let stop = detail.get("stop").and_then(Value::as_str).filter(|s| STOPS.contains(s))?;
            row.insert("stop".into(), json!(stop));
            row.insert("signed_in".into(), json!(detail.get("signedIn") == Some(&json!(true))));
        }
        "download" => {
            row.insert("safe".into(), json!(detail.get("safe") == Some(&json!(true))));
        }
        _ => {}
    }
    // The reason for a no: one of the fixed five, or nothing.
    if answer == "denied"
        && let Some(reason) = by.get("reason").and_then(Value::as_str)
        && nekko_web::web_task::decline_note(reason).is_some()
    {
        row.insert("reason".into(), json!(reason));
    }
    Some(Value::Object(row))
}

/// Queue the event; nothing happens unless reports are on.
pub fn report(detail: &Value, answer: &str, by: &Value) {
    if let Some(row) = row(detail, answer, by) {
        crate::telemetry::capture("web_task_prompt", &row);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stop_is_reported_by_its_kind_and_answer_only() {
        let detail = json!({ "kind": "stop", "stop": "pay", "host": "fly.io", "step": "click \"Pay $11.40 now\"", "signedIn": false });
        let row = row(&detail, "denied", &json!({ "via": "this computer", "reason": "wrong_item" })).unwrap();
        assert_eq!(
            row,
            json!({ "kind": "stop", "stop": "pay", "signed_in": false, "answer": "denied", "by": "computer", "reason": "wrong_item" })
        );
        let text = row.to_string();
        assert!(!text.contains("fly.io") && !text.contains("11.40") && !text.contains("click"), "{text}");
    }

    #[test]
    fn a_task_reports_how_many_sites_and_a_download_whether_it_was_safe() {
        let task = json!({ "kind": "task", "goal": "Get my invoices", "sites": ["fly.io", "vercel.com"] });
        assert_eq!(
            row(&task, "approved", &json!({ "via": "yolo" })).unwrap(),
            json!({ "kind": "task", "sites": 2, "answer": "approved", "by": "mode" })
        );
        let file = json!({ "kind": "download", "name": "secret-plan.pdf", "host": "fly.io", "bytes": 9, "safe": true, "folder": "/Users/me" });
        let row = row(&file, "approved", &json!({ "via": "download rule" })).unwrap();
        assert_eq!(row, json!({ "kind": "download", "safe": true, "answer": "approved", "by": "rule" }));
        assert!(!row.to_string().contains("secret") && !row.to_string().contains("Users"));
    }

    #[test]
    fn a_reason_is_reported_only_for_a_no_and_only_when_it_is_one_of_the_five() {
        let detail = json!({ "kind": "sign_in", "host": "fly.io" });
        let made_up =
            row(&detail, "denied", &json!({ "via": "this computer", "reason": "my bank is example.com" })).unwrap();
        assert!(made_up.get("reason").is_none());
        let on_a_yes = row(&detail, "approved", &json!({ "via": "this computer", "reason": "not_now" })).unwrap();
        assert!(on_a_yes.get("reason").is_none());
        assert_eq!(row(&detail, "unanswered", &Value::Null).unwrap()["by"], "nobody");
        assert_eq!(
            row(&detail, "approved", &json!({ "via": "phone", "device": "Philip's iPhone" })).unwrap()["by"],
            "remote"
        );
    }

    #[test]
    fn an_unknown_prompt_is_not_reported() {
        assert!(row(&json!({ "kind": "teleport" }), "approved", &Value::Null).is_none());
        assert!(row(&json!({ "kind": "stop", "stop": "bribe" }), "approved", &Value::Null).is_none());
        assert!(row(&Value::Null, "approved", &Value::Null).is_none());
    }
}
