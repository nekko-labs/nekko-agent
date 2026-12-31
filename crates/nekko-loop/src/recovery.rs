//! A turn-local, provider-only view of the transcript for lightweight recovery.

use std::collections::HashSet;

use serde_json::{Value, json};

use crate::history::{
    as_seen_by_chat_model, latest_compaction_index, window_history, with_turn_context, without_images,
};
use crate::resume::repair_interrupted_history;

// Count serialized UTF-8 bytes, a conservative bound on the number of text
// characters. Include message fields and separators, not just `content`.
const PRIOR_BUDGET: usize = 32_000 - 1; // Remaining array bracket after per-message separators.
const CLIPPED: &str = "\n[Omitted for lightweight recovery]";

pub(crate) fn model_message(m: &Value, blind: bool) -> Value {
    let m = with_turn_context(&as_seen_by_chat_model(m));
    if blind { without_images(&m) } else { m }
}

fn role(m: &Value) -> &str {
    m["role"].as_str().unwrap_or_default()
}

fn cost(m: &Value) -> usize {
    m.to_string().len() + 1
}

fn prefix_len(text: &str, mut capacity: usize) -> usize {
    for (i, c) in text.char_indices() {
        let bytes = match c {
            '"' | '\\' | '\n' | '\r' | '\t' | '\u{8}' | '\u{c}' => 2,
            '\0'..='\u{1f}' => 6,
            _ => c.len_utf8(),
        };
        if bytes > capacity {
            return i;
        }
        capacity -= bytes;
    }
    text.len()
}

fn clip(text: &str, capacity: usize) -> String {
    // `capacity` is the space inside the JSON string quotes, including escapes.
    let end = prefix_len(text, capacity);
    if end == text.len() || capacity <= CLIPPED.len() {
        return text[..end].to_owned();
    }
    let end = prefix_len(text, capacity - CLIPPED.len() - 1); // The marker's newline is escaped.
    format!("{}{CLIPPED}", &text[..end])
}

fn latest_prompt(m: &Value, blind: bool) -> Value {
    let mut framed = model_message(m, blind);
    if cost(&framed) <= PRIOR_BUDGET {
        return framed;
    }
    // Saved context and metadata must not crowd out the actual request.
    framed = json!({ "role": "user", "content": "" });
    if let Some(id) = m.get("id").and_then(Value::as_str).filter(|id| id.len() <= 128) {
        framed["id"] = json!(id);
    }
    framed["content"] = json!(clip(m["content"].as_str().unwrap_or_default(), PRIOR_BUDGET - cost(&framed)));
    framed
}

fn groups(history: &[Value]) -> Vec<&[Value]> {
    let mut groups = Vec::new();
    let mut rest = history;
    while let Some((first, tail)) = rest.split_first() {
        let end = 1 + tail.iter().take_while(|m| role(m) == "tool").count();
        let group = &rest[..end];
        rest = &rest[end..];
        match role(first) {
            "user" => groups.push(&group[..1]),
            "assistant" if paired(group) => groups.push(group),
            // No saved system messages, summaries, or orphan results.
            _ => {}
        }
    }
    groups
}

fn paired(group: &[Value]) -> bool {
    let mut ids = HashSet::new();
    for call in group[0]["toolCalls"].as_array().into_iter().flatten() {
        let Some(id) = call["id"].as_str() else { return false };
        if !ids.insert(id) {
            return false;
        }
    }
    group[1..].iter().all(|m| m["toolResult"]["toolCallId"].as_str().is_some_and(|id| ids.remove(id))) && ids.is_empty()
}

fn recent_group(group: &[Value], blind: bool, left: usize) -> Option<Vec<Value>> {
    let mut messages: Vec<_> = group.iter().map(|m| model_message(m, blind)).collect();
    // Provider-specific carry is opaque replay state, not historical text.
    messages[0].as_object_mut()?.remove("carry");
    if messages.iter().map(cost).sum::<usize>() <= left {
        return Some(messages);
    }
    // If the whole batch cannot fit, keep its identities and inputs intact and
    // clip only the display text. Never split a call from any of its results.
    let mut texts = Vec::with_capacity(messages.len());
    for m in &mut messages {
        let field = if role(m) == "tool" {
            m["toolResult"].as_object_mut()?.remove("images");
            &mut m["toolResult"]["output"]
        } else {
            &mut m["content"]
        };
        texts.push(std::mem::replace(field, json!("")));
    }
    let room = left.checked_sub(messages.iter().map(cost).sum())?;
    for (m, text) in messages.iter_mut().zip(&texts) {
        let field = if role(m) == "tool" { &mut m["toolResult"]["output"] } else { &mut m["content"] };
        *field = json!(clip(text.as_str().unwrap_or_default(), room / texts.len()));
    }
    Some(messages)
}

pub(crate) fn prior_messages(history: &[Value], turns: Option<f64>, blind: bool) -> Vec<Value> {
    // Respect the existing compaction boundary without replaying its summary
    // as a synthetic user message or reopening the old prefix it replaced.
    let start = latest_compaction_index(history).map_or(0, |i| i + 1);
    let mut repaired = window_history(&history[start..], turns).to_vec();
    repair_interrupted_history(&mut repaired);
    let groups = groups(&repaired);
    let Some(prompt) = groups.iter().rposition(|g| role(&g[0]) == "user") else { return Vec::new() };
    let request = latest_prompt(&groups[prompt][0], blind);
    let mut left = PRIOR_BUDGET - cost(&request);
    let mut recent = Vec::new();
    for group in groups[prompt + 1..].iter().rev() {
        if let Some(messages) = recent_group(group, blind, left) {
            left -= messages.iter().map(cost).sum::<usize>();
            recent.push(messages);
        }
    }
    let mut earlier = Vec::new();
    let mut end = prompt;
    // Only keep older work together with its own user turn.
    while let Some(start) = groups[..end].iter().rposition(|g| role(&g[0]) == "user") {
        let mut messages = vec![model_message(&groups[start][0], blind)];
        let mut size = cost(&messages[0]);
        if size > left {
            break;
        }
        for group in &groups[start + 1..end] {
            let Some(batch) = recent_group(group, blind, left - size) else { break };
            size += batch.iter().map(cost).sum::<usize>();
            messages.extend(batch);
        }
        left -= size;
        earlier.push(messages);
        end = start;
    }
    let mut out: Vec<_> = earlier.into_iter().rev().flatten().collect();
    out.push(request);
    out.extend(recent.into_iter().rev().flatten());
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saved_context_does_not_displace_the_latest_request() {
        let history = vec![json!({
            "role": "user", "content": "the actual request", "turnContext": "old context".repeat(5_000),
        })];
        assert_eq!(prior_messages(&history, None, false), vec![json!({"role":"user", "content":"the actual request"})]);
    }

    #[test]
    fn prior_limit_includes_json_fields_escapes_and_array_brackets() {
        let history = vec![json!({ "role": "user", "id": "request", "content": "\n\"🦀x".repeat(10_000) })];
        let prior = prior_messages(&history, None, false);
        let bytes = serde_json::to_vec(&prior).unwrap().len();
        assert!(bytes <= 32_000);
        assert!(32_000 - bytes < 4, "unused capacity exceeds the next UTF-8 character");
        assert_eq!(prior[0]["id"], "request");
        let content = prior[0]["content"].as_str().unwrap();
        assert!(content.len() < bytes);
        assert!(content.ends_with(CLIPPED));
    }

    #[test]
    fn oversized_unicode_prompt_is_clipped_and_orphans_are_dropped() {
        let history = vec![
            json!({ "role":"user", "content": format!("start {}", "🦀\n\"".repeat(20_000)) }),
            json!({ "role":"tool", "toolResult":{"toolCallId":"orphan", "output":"do not include"} }),
        ];
        let prior = prior_messages(&history, None, false);
        assert_eq!(prior.len(), 1);
        assert!(cost(&prior[0]) <= PRIOR_BUDGET);
        let content = prior[0]["content"].as_str().unwrap();
        assert!(content.starts_with("start 🦀"));
        assert!(content.ends_with(CLIPPED));
    }
}
