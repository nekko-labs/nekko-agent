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
use regress::Regex;
use serde_json::{Map, Value, json};
use std::sync::OnceLock;

/// `FIRST_PROMPT_CHARS`.
const FIRST_PROMPT_CHARS: usize = 2_000;
/// `LAST_REPLY_CHARS`.
const LAST_REPLY_CHARS: usize = 200;
const MAX_FOLLOW_UPS: usize = 3;
const FOLLOW_UP_CHARS: usize = 120;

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

// Keep the line grammar and selection rules in sync with session-summary.ts.
macro_rules! follow_up_re {
    ($pattern:literal) => {{
        static RE: OnceLock<Regex> = OnceLock::new();
        RE.get_or_init(|| Regex::with_flags($pattern, "i").expect("follow-up pattern compiles"))
    }};
}

fn group<'a>(m: &regress::Match, line: &'a str, i: usize) -> Option<&'a str> {
    m.group(i).map(|r| &line[r])
}

type FollowUp = (&'static str, String);

fn add_follow_up(items: &mut Vec<FollowUp>, kind: &'static str, line: &str) {
    let text = js::trim(line);
    let bold = follow_up_re!(r"^(?:\*\*|__)(.*)(?:\*\*|__)$").find(text);
    let text = js::fold_space(js::trim(bold.as_ref().and_then(|m| group(m, text, 1)).unwrap_or(text)));
    let empty = follow_up_re!(
        r"^(?:none\b|n\/?a[.!]?$|not (?:applicable|blocked)\b|nothing\b|no (?:next steps?|(?:known )?blockers?|follow[- ]ups?|action needed|work remaining|(?:remaining|unfinished|pending) (?:work|tasks?)|further (?:work|action|steps?))\b|all (?:done|complete)\b)"
    );
    if text.is_empty() || text.starts_with(['`', '<', '>']) || empty.find(&text).is_some() {
        return;
    }
    let item = (kind, js::cap(&text, FOLLOW_UP_CHARS));
    if items.len() < MAX_FOLLOW_UPS && !items.contains(&item) {
        items.push(item);
    }
}

fn final_reply_follow_ups(session: &Value, messages: &[Value]) -> Vec<FollowUp> {
    if ["archivedAt", "activeRun"].iter().any(|key| session.get(key).is_some_and(|v| !v.is_null())) {
        return vec![];
    }
    let has_compaction = |m: &Value| js::truthy(m.get("compaction"));
    // Do not fall back past a new prompt, tool call/result or interrupted reply.
    let Some(reply) = messages.iter().rev().find(|m| role(m) != "system" || has_compaction(m)) else {
        return vec![];
    };
    let failed_after = session.get("turnFailure").and_then(|m| m.get("afterMessageId"));
    if role(reply) != "assistant"
        || str_field(reply, "phase") == "commentary"
        || js::truthy(reply.get("interrupted"))
        || reply.get("toolCalls").and_then(Value::as_array).is_some_and(|a| !a.is_empty())
        || has_compaction(reply)
        || (failed_after.is_some() && failed_after == reply.get("id"))
    {
        return vec![];
    }

    let header_re = follow_up_re!(
        r"^(?:(unfinished work / release blockers|(?:remaining|unfinished)(?: work| tasks?)?|work remaining|still to do|blocked(?: on)?|(?:release )?blockers?)|(?:optional )?next step(?:s|\(s\))?|what['’]s next|suggested next steps?|follow[- ]ups?|choices|options)[ \t]*(?:(?:[:?\u2013\u2014]| -)(.*))?$"
    );
    let bold_lead = follow_up_re!(r"^(?:\*\*|__)([^*_]+)(?:\*\*|__)");
    let heading_re = follow_up_re!(r"^#{1,6}[ \t]+");
    let list_item = follow_up_re!(r"^(?:[-*+]|[0-9]{1,3}[.)])[ \t]+(?:\[([ xX])\][ \t]+)?");
    let fence_re = follow_up_re!(r"^(`{3,}|~{3,})(.*)$");
    let offer_prefix = follow_up_re!(
        r"(^|[.!?][ \t]+)(?:if you(?:['’]d like| want| prefer),?[ \t]+i can|i can also|(?:would you like|want) me to|let me know if you(?:['’]d like| want) me to)[ \t]."
    );
    let indented = follow_up_re!(r"^(?: {4}| {0,3}\t)");
    let mut items = Vec::new();
    let mut section = None;
    let mut allow_prose = false;
    let mut fence: Option<(&str, Option<Vec<FollowUp>>)> = None;
    for raw in str_field(reply, "content").split(js::is_line_terminator) {
        if indented.find(raw).is_some() {
            continue;
        }
        let line = js::trim(raw);
        if line.is_empty() {
            continue;
        }
        let marker = fence_re.find(line);
        let item = list_item.find(line);
        if let Some((open, choices)) = &mut fence {
            if marker.as_ref().is_some_and(|m| {
                group(m, line, 1).unwrap().starts_with(*open) && js::trim(group(m, line, 2).unwrap()).is_empty()
            }) {
                for (kind, text) in choices.take().unwrap_or_default() {
                    add_follow_up(&mut items, kind, &text);
                }
                fence = None;
            } else if let (Some(choices), Some(item)) = (choices, item) {
                add_follow_up(choices, "suggestion", &line[item.range().end..]);
            }
        } else if let Some(marker) = marker {
            let choices = js::trim(group(&marker, line, 2).unwrap()).eq_ignore_ascii_case("choices");
            fence = Some((group(&marker, line, 1).unwrap(), choices.then(Vec::new)));
            section = None;
        } else if !matches!(item.as_ref().and_then(|m| group(m, line, 1)), Some("x" | "X")) {
            let body = &line[item.as_ref().map_or(0, |m| m.range().end)..];
            if body.starts_with(['`', '<', '>']) {
                if item.is_none() {
                    section = None;
                }
                continue;
            }
            let heading = &body[heading_re.find(body).map_or(0, |m| m.range().end)..];
            let unbolded;
            let heading = if let Some(m) = bold_lead.find(heading) {
                unbolded = format!("{}{}", group(&m, heading, 1).unwrap(), &heading[m.range().end..]);
                &unbolded
            } else {
                heading
            };
            if let Some(header) = header_re.find(heading) {
                let kind = if header.group(1).is_some() { "unfinished" } else { "suggestion" };
                section = Some(kind);
                let inline = group(&header, heading, 2).filter(|s| !s.is_empty());
                allow_prose = inline.is_none();
                if let Some(text) = inline {
                    add_follow_up(&mut items, kind, text);
                }
            } else {
                if let Some(boundary) = offer_prefix.find(heading).and_then(|m| m.group(1)) {
                    add_follow_up(&mut items, "suggestion", &heading[boundary.end..]);
                } else if let Some(kind) = section.filter(|_| item.is_some() || (allow_prose && heading == body)) {
                    add_follow_up(&mut items, kind, body);
                }
                if item.is_none() {
                    section = None;
                }
                allow_prose = false;
            }
        }
        if items.len() >= MAX_FOLLOW_UPS {
            break;
        }
    }
    items
}

pub(crate) const REPLY_FOLLOW_UPS: &str = "replyFollowUps";

/// The local chat-list cache also keeps bounded excerpts from the final reply.
pub(crate) fn summarize_with_reply_follow_ups(session: &Value) -> Option<Value> {
    let mut row = summarize(session)?;
    add_reply_follow_ups(&mut row, session);
    Some(row)
}

/// Use the summary's effective metadata (including user fields from disk for a deferred save).
pub(crate) fn add_reply_follow_ups(row: &mut Value, session: &Value) {
    let Some(messages) = session.get("messages").and_then(Value::as_array) else { return };
    let items = final_reply_follow_ups(row, messages);
    if !items.is_empty() {
        let items: Vec<_> = items.into_iter().map(|(kind, text)| json!({ "kind": kind, "text": text })).collect();
        row[REPLY_FOLLOW_UPS] = json!(items);
    }
}

/// `summarizeSession`. `None` where the TS function would throw (no
/// transcript array), which the TS lister also skips.
pub fn summarize(session: &Value) -> Option<Value> {
    let obj = session.as_object()?;
    let messages = obj.get("messages")?.as_array()?;
    let mut out = Map::new();
    for (k, v) in obj {
        if !matches!(k.as_str(), "messages" | REPLY_FOLLOW_UPS) {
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
    fn local_follow_ups_match_typescript() {
        let cases: Vec<Value> =
            serde_json::from_str(include_str!("../../../packages/shared/src/session-summary-follow-ups.fixtures.json"))
                .unwrap();
        for case in cases {
            let session = &case["session"];
            let shared = summarize(session).unwrap();
            assert!(shared.get("replyFollowUps").is_none(), "{}", case["name"]);
            let local = summarize_with_reply_follow_ups(session).unwrap();
            assert_eq!(local.get("replyFollowUps"), case.get("expected"), "{}", case["name"]);
        }
    }

    #[test]
    fn local_follow_up_text_is_capped_at_a_character_boundary() {
        let prefix = "a".repeat(119);
        let session =
            json!({"messages": [{"id": "a1", "role": "assistant", "content": format!("Next step: {prefix}🙂 extra")}]});
        let local = summarize_with_reply_follow_ups(&session).unwrap();
        assert_eq!(local["replyFollowUps"], json!([{ "kind": "suggestion", "text": format!("{prefix}…") }]));
    }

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
