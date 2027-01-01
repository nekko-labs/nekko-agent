//! A turn-local, provider-only view of the transcript for lightweight recovery.

use std::collections::HashSet;

use serde_json::{Value, json};

use crate::history::{
    COMPACTION_PREAMBLE, as_seen_by_chat_model, latest_compaction_index, window_history, with_attachments,
    with_turn_context, without_images,
};
use crate::resume::repair_interrupted_history;

// Count serialized UTF-8 bytes, a conservative bound on the number of text
// characters. Include message fields and separators, not just `content`.
const PRIOR_BUDGET: usize = 32_000 - 1; // Remaining array bracket after per-message separators.
const CLIPPED: &str = "\n[Omitted for lightweight recovery]";
const SUMMARY_OMITTED: &str = "[An earlier compaction summary was omitted for lightweight recovery.]";
const WORK_OMITTED: &str = "[Whole saved turns or work batches were omitted for lightweight recovery. Do not assume omitted actions did not run.]";
const WORK_SHORTENED: &str = "[Parts of saved work, such as text, screenshots or model replay state, were omitted or shortened for lightweight recovery.]";
const ATTACHMENTS_OMITTED: &str = "[Images from the latest request were omitted for lightweight recovery. Tell the user if the images matter to the task.]";
const CONTEXT_OMITTED: &str = "[Additional context from the latest request was omitted for lightweight recovery.]";
const DIVIDER: &str = "\n\n---\n\n";
// Reserve room inside the first user message for notices, even when the
// latest request fills the budget. Each newline adds an escape byte.
const DIVIDER_BYTES: usize = DIVIDER.len() + 4;
const CONTENT_BUDGET: usize =
    PRIOR_BUDGET - SUMMARY_OMITTED.len() - WORK_OMITTED.len() - WORK_SHORTENED.len() - 3 * DIVIDER_BYTES;
const NO_PROMPT: &str =
    "Lightweight recovery found no usable saved request. Choose Continue to resume normally, or send a new message.";
const IMAGE_TOO_LARGE: &str = "The image-only request is too large for Lightweight continue. Choose Continue to keep its images, or send a smaller image.";
const IMAGE_UNSUPPORTED: &str =
    "This model cannot read the image-only request. Choose a model that accepts images, or send a text description.";

fn has_images(images: &Value) -> bool {
    images
        .as_array()
        .is_some_and(|images| images.iter().any(|image| image.as_str().is_some_and(|url| !url.trim().is_empty())))
}

fn prepend(m: &mut Value, note: &str) {
    let text = m["content"].as_str().unwrap_or_default();
    m["content"] = json!(if text.is_empty() { note.to_owned() } else { format!("{note}{DIVIDER}{text}") });
}

pub(crate) fn model_message(m: &Value, blind: bool) -> Value {
    let m = with_turn_context(&as_seen_by_chat_model(m));
    // Most messages carry none: skip the copy `with_attachments` would make of each.
    let m = if m.get("attachments").is_some() { with_attachments(&m) } else { m };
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

fn latest_prompt(m: &Value, blind: bool) -> Result<Value, &'static str> {
    let text = m["content"].as_str().unwrap_or_default();
    let image_only = text.trim().is_empty() && has_images(&m["images"]);
    if image_only && blind {
        return Err(IMAGE_UNSUPPORTED);
    }
    if text.trim().is_empty() && !image_only {
        return Err(NO_PROMPT);
    }
    let framed = model_message(m, blind);
    if cost(&framed) <= CONTENT_BUDGET {
        return Ok(framed);
    }
    // Shed metadata and saved context before considering the actual request.
    let mut request = json!({ "role": "user", "content": "" });
    if let Some(id) = m.get("id").and_then(Value::as_str).filter(|id| id.len() <= 128) {
        request["id"] = json!(id);
    }
    let mut notes = Vec::new();
    if m["turnContext"].as_str().is_some_and(|c| !c.trim().is_empty()) {
        notes.push(CONTEXT_OMITTED);
    }
    let interpreted = nekko_js::interpret::framed(m);
    let text = interpreted.as_ref().and_then(|m| m["content"].as_str()).unwrap_or(if image_only { "" } else { text });
    let note_bytes = |note: &str| note.len() + DIVIDER_BYTES;
    let overhead = notes.iter().map(|note| note_bytes(note)).sum::<usize>();
    if has_images(&m["images"]) {
        if !blind {
            request["images"] = m["images"].clone();
        }
        let fits = CONTENT_BUDGET
            .checked_sub(cost(&request) + overhead)
            .is_some_and(|room| image_only || prefix_len(text, room) == text.len());
        if blind || !fits {
            if image_only {
                return Err(IMAGE_TOO_LARGE);
            }
            request.as_object_mut().expect("request is an object").remove("images");
            notes.push(ATTACHMENTS_OMITTED);
        }
    }
    let overhead: usize = notes.iter().map(|note| note_bytes(note)).sum();
    let capacity = CONTENT_BUDGET - cost(&request) - overhead;
    if interpreted.is_some() && prefix_len(text, capacity) != text.len() {
        return Err(
            "The translation request is too large for Lightweight continue. Choose Continue to keep its translation instructions, or send a shorter message.",
        );
    }
    let clipped = clip(text, capacity);
    if !image_only && clipped.strip_suffix(CLIPPED).unwrap_or(&clipped).trim().is_empty() {
        return Err(NO_PROMPT);
    }
    request["content"] = json!(clipped);
    for note in notes.into_iter().rev() {
        prepend(&mut request, note);
    }
    Ok(request)
}

fn groups(history: &[Value]) -> (Vec<&[Value]>, bool) {
    let mut groups = Vec::new();
    let mut omitted = false;
    let mut rest = history;
    while let Some((first, tail)) = rest.split_first() {
        let end = 1 + tail.iter().take_while(|m| role(m) == "tool").count();
        let group = &rest[..end];
        rest = &rest[end..];
        match role(first) {
            "user" => {
                groups.push(&group[..1]);
                omitted |= group.len() > 1;
            }
            "assistant" if paired(group) => groups.push(group),
            "assistant" | "tool" => omitted = true,
            // Never replay saved system messages as instructions.
            _ => {}
        }
    }
    (groups, omitted)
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

fn recent_group(group: &[Value], blind: bool, left: usize) -> Option<(Vec<Value>, bool)> {
    let mut messages: Vec<_> = group.iter().map(|m| model_message(m, blind)).collect();
    // Provider-specific carry is opaque replay state, not historical text.
    let removed_carry = messages[0].as_object_mut()?.remove("carry").is_some();
    if messages.iter().map(cost).sum::<usize>() <= left {
        return Some((messages, removed_carry));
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
    // An assistant-only entry with no text left is not usable on the wire.
    if group.len() == 1 && messages[0]["content"].as_str().is_none_or(|text| text.trim().is_empty()) {
        return None;
    }
    Some((messages, true))
}

pub(crate) fn prior_messages(history: &[Value], turns: Option<f64>, blind: bool) -> Result<Vec<Value>, &'static str> {
    let marker = latest_compaction_index(history);
    let tail = &history[marker.map_or(0, |i| i + 1)..];
    let window = window_history(tail, turns);
    let mut repaired = window.to_vec();
    repair_interrupted_history(&mut repaired);
    let (groups, mut omitted) = groups(&repaired);
    omitted |= window.len() < tail.len();
    let prompt = groups.iter().rposition(|g| role(&g[0]) == "user").ok_or(NO_PROMPT)?;
    let mut request = latest_prompt(&groups[prompt][0], blind)?;
    let mut left = CONTENT_BUDGET - cost(&request);
    let mut recent = Vec::new();
    let mut work_shortened = false;
    for group in groups[prompt + 1..].iter().rev() {
        if let Some((messages, shortened)) = recent_group(group, blind, left) {
            left -= messages.iter().map(cost).sum::<usize>();
            recent.push(messages);
            work_shortened |= shortened;
        } else {
            omitted = true;
        }
    }
    // A summary is background, not a replacement for a user request. Fold
    // it into the first retained user message only when it fits in full.
    let mut summary = marker.map(|i| {
        let text = history[i]["content"].as_str().unwrap_or_default();
        format!("{COMPACTION_PREAMBLE}\n\n{text}")
    });
    let mut summary_omitted = false;
    if let Some(text) = &summary {
        let size = json!(text).to_string().len() - 2 + DIVIDER_BYTES;
        if let Some(remaining) = left.checked_sub(size) {
            left = remaining;
        } else {
            summary = None;
            summary_omitted = true;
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
            let Some((batch, shortened)) = recent_group(group, blind, left - size) else {
                omitted = true;
                break;
            };
            size += batch.iter().map(cost).sum::<usize>();
            messages.extend(batch);
            work_shortened |= shortened;
        }
        left -= size;
        earlier.push(messages);
        end = start;
    }
    omitted |= end > 0;
    if omitted {
        prepend(&mut request, WORK_OMITTED);
    }
    if work_shortened {
        prepend(&mut request, WORK_SHORTENED);
    }
    if summary_omitted {
        prepend(&mut request, SUMMARY_OMITTED);
    }
    let mut out: Vec<_> = earlier.into_iter().rev().flatten().collect();
    out.push(request);
    out.extend(recent.into_iter().rev().flatten());
    if let Some(summary) = summary {
        prepend(&mut out[0], &summary);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_recovery_request_carries_an_imported_messages_attachments_too() {
        let m = json!({"role":"user", "content":"Hi", "attachments":[{"name":"a.txt","text":"abc"}]});

        assert_eq!(model_message(&m, false)["content"], "Hi\n\n[Attached file: a.txt]\nabc");
        assert!(model_message(&m, false).get("attachments").is_none());
        assert_eq!(model_message(&json!({"role":"user","content":"Hi"}), false)["content"], "Hi");
    }

    #[test]
    fn image_only_requests_survive_metadata_oversize_but_not_missing_images() {
        let image = "data:image/png;base64,AAAA";
        let history = [json!({"role":"user", "images":[image], "turnContext":"stale".repeat(8_000)})];
        let prior = prior_messages(&history, None, false).unwrap();
        assert_eq!(prior[0]["images"][0], image);
        assert_eq!(prior[0]["content"], CONTEXT_OMITTED);
        assert_eq!(prior_messages(&history, None, true), Err(IMAGE_UNSUPPORTED));
        assert_eq!(prior_messages(&[json!({"role":"user", "images":[null, " "]})], None, false), Err(NO_PROMPT));
    }

    #[test]
    fn mixed_request_marks_an_oversized_attachment() {
        let history = [json!({"role":"user", "content":"Inspect this screenshot", "images":["A".repeat(32_000)]})];
        let prior = prior_messages(&history, None, false).unwrap();
        assert!(prior[0].get("images").is_none());
        assert_eq!(prior[0]["content"], format!("{ATTACHMENTS_OMITTED}{DIVIDER}Inspect this screenshot"));
    }

    #[test]
    fn summary_fits_as_background_or_is_marked_when_too_large() {
        for size in [1, 32_000] {
            let history = [
                json!({"role":"user", "content":"archived, never reopen"}),
                json!({"role":"assistant", "compaction":true, "content":format!("summary fact {}", "字".repeat(size))}),
                json!({"role":"user", "content":"finish my request"}),
            ];
            let prior = prior_messages(&history, None, false).unwrap();
            assert_eq!(prior.len(), 1);
            assert_eq!(prior[0]["role"], "user");
            let text = prior[0]["content"].as_str().unwrap();
            assert!(text.ends_with("finish my request"));
            assert!(!text.contains("archived, never reopen"));
            assert_eq!(text.contains("summary fact"), size == 1);
            assert_eq!(text.contains(SUMMARY_OMITTED), size != 1);
            assert!(json!(prior).to_string().len() <= 32_000);
        }
    }

    #[test]
    fn oversized_tool_batch_is_marked_and_never_partly_replayed() {
        let history = [
            json!({"role":"user", "content":"finish my request"}),
            json!({"role":"assistant", "toolCalls":[
                {"id":"small", "name":"read", "input":{}},
                {"id":"huge", "name":"write", "input":{"text":"字".repeat(32_000)}}
            ]}),
            json!({"role":"tool", "toolResult":{"toolCallId":"small", "output":"first result"}}),
            json!({"role":"tool", "toolResult":{"toolCallId":"huge", "output":"second result"}}),
            json!({"role":"assistant", "content":"paused here"}),
        ];
        let prior = prior_messages(&history, None, false).unwrap();
        assert_eq!(prior.len(), 2);
        assert!(prior[0]["content"].as_str().unwrap().contains(WORK_OMITTED));
        assert_eq!(prior[1], history[4]);
    }

    #[test]
    fn clipped_screenshot_result_is_signaled_and_still_paired() {
        let history = [
            json!({"role":"user", "content":"finish my request"}),
            json!({"role":"assistant", "toolCalls":[{"id":"snap", "name":"screenshot", "input":{}}]}),
            json!({"role":"tool", "toolResult":{"toolCallId":"snap", "output":"captured", "images":["A".repeat(32_000)]}}),
        ];
        let prior = prior_messages(&history, None, false).unwrap();
        assert!(prior[0]["content"].as_str().unwrap().contains(WORK_SHORTENED));
        assert_eq!(prior.len(), 3);
        assert_eq!(prior[1]["toolCalls"], history[1]["toolCalls"]);
        assert_eq!(prior[2]["toolResult"], json!({"toolCallId":"snap", "output":"captured"}));
    }

    #[test]
    fn saved_context_does_not_displace_the_latest_request() {
        let history = vec![json!({
            "role": "user", "content": "the actual request", "turnContext": "old context".repeat(5_000),
        })];
        assert_eq!(
            prior_messages(&history, None, false).unwrap(),
            vec![json!({"role":"user", "content":format!("{CONTEXT_OMITTED}{DIVIDER}the actual request")})]
        );
    }

    #[test]
    fn prior_limit_includes_json_fields_escapes_and_array_brackets() {
        let history = vec![json!({ "role": "user", "id": "request", "content": "\n\"🦀x".repeat(10_000) })];
        let prior = prior_messages(&history, None, false).unwrap();
        let bytes = serde_json::to_vec(&prior).unwrap().len();
        assert!(bytes <= 32_000);
        assert!(CONTENT_BUDGET + 1 - bytes < 4, "unused capacity exceeds the next UTF-8 character");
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
        let prior = prior_messages(&history, None, false).unwrap();
        assert_eq!(prior.len(), 1);
        assert!(cost(&prior[0]) <= PRIOR_BUDGET);
        let content = prior[0]["content"].as_str().unwrap();
        assert!(content.contains(WORK_OMITTED));
        assert!(content.contains("start 🦀"));
        assert!(content.ends_with(CLIPPED));
    }
}
