//! `summarizeSession` (packages/shared/src/session-summary.ts), ported.
//!
//! A summary is what every list in the app draws from: the session's own fields
//! without its transcript, plus a few facts dug out of the transcript. It must
//! equal the TS host's output exactly, because the renderer cannot tell which
//! side produced it and both sides serve it during the migration; the golden
//! test (`tests/golden.rs`) compares this against summaries the TS function
//! wrote. Each helper below names the TS function it follows.

use crate::pr::collect_session_pr_urls as pr_urls;
use nekko_js as js;
use serde_json::{Map, Value, json};

/// `FIRST_PROMPT_CHARS`.
const FIRST_PROMPT_CHARS: usize = 2_000;
/// `LAST_REPLY_CHARS`.
const LAST_REPLY_CHARS: usize = 200;

fn str_field<'a>(m: &'a Value, key: &str) -> &'a str {
    m.get(key).and_then(Value::as_str).unwrap_or("")
}

fn role(m: &Value) -> &str {
    str_field(m, "role")
}

/// `historyText` (context.ts).
fn history_text(m: &Value) -> String {
    let mut parts: Vec<String> = vec![str_field(m, "content").to_string()];
    if let Some(calls) = m.get("toolCalls").and_then(Value::as_array) {
        for call in calls {
            parts.push(str_field(call, "name").to_string());
            // `call.input !== undefined`: a stored null is still serialized.
            if let Some(input) = call.get("input") {
                parts.push(js::stringify(input));
            }
        }
    }
    let result = m.get("toolResult").and_then(|r| r.get("output")).and_then(Value::as_str).unwrap_or("");
    if !result.is_empty() {
        parts.push(result.to_string());
    }
    parts.retain(|p| !p.is_empty());
    parts.join("\n")
}

/// `estimateTranscriptTokens` (context.ts): a quarter token per UTF-16 unit,
/// counted from the latest compaction summary (`sinceCompaction`).
fn transcript_tokens(all: &[Value]) -> u64 {
    let messages = match all.iter().rposition(|m| js::truthy(m.get("compaction"))) {
        Some(at) => &all[at..],
        None => all,
    };
    if messages.is_empty() {
        return 0;
    }
    let units: usize = messages.iter().map(|m| js::len16(&history_text(m))).sum::<usize>() + messages.len() - 1;
    (units.div_ceil(4)).max(1) as u64
}

/// A JavaScript template-literal rendering of a JSON number (`${n}`).
fn num_text(v: Option<&Value>) -> String {
    match v {
        Some(Value::Number(n)) => js::stringify(&Value::Number(n.clone())),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Null) => "null".into(),
        Some(other) => js::stringify(other),
        None => "undefined".into(),
    }
}

/// `latestReplyMark`: the newest assistant message with text or a generated
/// picture, as its id, time and whether it was cut off.
fn latest_reply_mark(messages: &[Value]) -> Option<Value> {
    let m = messages.iter().rev().filter(|m| role(m) == "assistant").find(|m| {
        let has_images = m.get("images").and_then(Value::as_array).is_some_and(|a| !a.is_empty());
        !js::trim(str_field(m, "content")).is_empty() || (has_images && js::truthy(m.get("generated")))
    })?;
    let mut t = Map::new();
    for (from, to) in [("id", "id"), ("createdAt", "at")] {
        if let Some(v) = m.get(from) {
            t.insert(to.into(), v.clone());
        }
    }
    if js::truthy(m.get("interrupted")) {
        t.insert("interrupted".into(), json!(true));
    }
    Some(Value::Object(t))
}

/// `summarizeSession`. `None` where the TS function would throw (no
/// transcript array), which the TS lister also skips.
pub fn summarize(session: &Value) -> Option<Value> {
    let obj = session.as_object()?;
    let messages = obj.get("messages")?.as_array()?;
    let mut out = Map::new();
    for (k, v) in obj {
        if k != "messages" {
            out.insert(k.clone(), v.clone());
        }
    }
    let exchange = messages.iter().filter(|m| matches!(role(m), "user" | "assistant")).count();
    let first_user = messages.iter().find(|m| role(m) == "user");
    let mut last_reply = None;
    let mut last_reply_at: Option<&Value> = None;
    for m in messages.iter().rev() {
        if role(m) != "assistant" {
            continue;
        }
        if last_reply_at.is_none() {
            last_reply_at = m.get("createdAt");
        }
        if !js::trim(str_field(m, "content")).is_empty() {
            last_reply = Some(m);
            break;
        }
    }
    out.insert("messageCount".into(), json!(messages.len()));
    out.insert("exchangeCount".into(), json!(exchange));
    if let Some(u) = first_user {
        out.insert("firstUserText".into(), json!(js::cap(str_field(u, "content"), FIRST_PROMPT_CHARS)));
    }
    if let Some(r) = last_reply {
        let folded = js::fold_space(js::trim(str_field(r, "content")));
        out.insert("lastReplyText".into(), json!(js::cap(&folded, LAST_REPLY_CHARS)));
    }
    if let Some(at) = last_reply_at {
        out.insert("lastReplyAt".into(), at.clone());
    }
    out.insert("transcriptTokens".into(), json!(transcript_tokens(messages)));
    let stalled = messages.last().is_some_and(|m| role(m) == "assistant" && js::truthy(m.get("interrupted")));
    out.insert("stalled".into(), json!(stalled));
    if let Some(mark) = latest_reply_mark(messages) {
        out.insert("latestReply".into(), mark);
    }
    out.insert("prUrls".into(), json!(pr_urls(messages)));
    let images: usize = messages
        .iter()
        .filter(|m| role(m) == "assistant" && js::truthy(m.get("generated")))
        .map(|m| m.get("images").and_then(Value::as_array).map_or(0, Vec::len))
        .sum();
    out.insert("imageCount".into(), json!(images));
    if let Some(phase) = crate::phase::loop_phase(messages) {
        out.insert("phase".into(), json!(phase));
    }
    if crate::phase::wrote_git(messages) {
        out.insert("gitWrites".into(), json!(true));
    }
    Some(Value::Object(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_created_prs_attach() {
        let url = "https://github.com/o/r/pull/1";
        let messages = vec![
            serde_json::json!({"role":"assistant","content":url}),
            serde_json::json!({"toolCalls":[{"id":"c","name":"bash","input":{"command":"gh pr create"}}]}),
            serde_json::json!({"toolResult":{"toolCallId":"c","output":url}}),
        ];
        assert_eq!(pr_urls(&messages), vec![url]);
        assert!(pr_urls(&messages[..1]).is_empty());
    }
}
