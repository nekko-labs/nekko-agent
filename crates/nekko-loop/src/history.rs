//! What of the transcript a model is sent: `windowHistory` and
//! `asSeenByChatModel` (packages/core/src/agent/loop.ts).

use nekko_js as js;
use serde_json::Value;

/// The last `turns` user-turn groups, cut on a user message so a tool call is
/// never split from its result. Unlimited when `turns` is `None` or under 1.
pub fn window_history(history: &[Value], turns: Option<f64>) -> &[Value] {
    let Some(turns) = turns.filter(|t| *t >= 1.0) else { return history };
    let users: Vec<usize> = history
        .iter()
        .enumerate()
        .filter(|(_, m)| m.get("role").and_then(Value::as_str) == Some("user"))
        .map(|(i, _)| i)
        .collect();
    // `userIdx.length <= turns`, and `userIdx[length - turns]` indexes with a
    // number, so a fractional limit reads nothing and keeps the whole history.
    if (users.len() as f64) <= turns || turns.fract() != 0.0 {
        return history;
    }
    &history[users[users.len() - turns as usize]..]
}

/// The heading of the context that rides on a user message.
pub const TURN_CONTEXT_HEADING: &str = "Additional context provided with this message:";

/// A user message as the model is sent it: the context saved with it
/// (`turnContext`, what changes from turn to turn, kept out of the system
/// prompt so its prefix stays cached) goes first, under a heading. The same
/// saved text is sent on every later turn, so the transcript's bytes never move.
/// A message sent while the chat translates is framed first (`nekko_js::interpret`).
pub fn with_turn_context(m: &Value) -> Value {
    let framed = js::interpret::framed(m);
    let m = framed.as_ref().unwrap_or(m);
    let Some(context) = m.get("turnContext").and_then(Value::as_str).filter(|c| !c.trim().is_empty()) else {
        return m.clone();
    };
    if m.get("role").and_then(Value::as_str) != Some("user") {
        return m.clone();
    }
    let mut out = m.clone();
    let Some(o) = out.as_object_mut() else { return out };
    o.remove("turnContext");
    let text = o.get("content").and_then(Value::as_str).unwrap_or_default();
    let joined = if text.is_empty() {
        format!("{TURN_CONTEXT_HEADING}\n\n{context}")
    } else {
        format!("{TURN_CONTEXT_HEADING}\n\n{context}\n\n---\n\n{text}")
    };
    o.insert("content".into(), Value::String(joined));
    out
}

/// A message as the model is sent it when it carries documents' text from an imported chat
/// (`attachments`, #4097): each one after the words typed, under its file name. Plain text; the
/// transcript keeps them apart, so what the person typed stays as they typed it.
pub fn with_attachments(m: &Value) -> Value {
    let Some(list) = m.get("attachments").and_then(Value::as_array).filter(|a| !a.is_empty()) else {
        return m.clone();
    };
    let mut parts: Vec<String> = Vec::with_capacity(list.len() + 1);
    let content = m.get("content").and_then(Value::as_str).unwrap_or_default();
    if !content.is_empty() {
        parts.push(content.to_string());
    }
    for a in list {
        let name = a.get("name").and_then(Value::as_str).unwrap_or_default();
        let text = a.get("text").and_then(Value::as_str).unwrap_or_default();
        parts.push(format!("[Attached file: {name}]\n{text}"));
    }

    let mut out = m.clone();
    let Some(o) = out.as_object_mut() else { return out };
    o.remove("attachments");
    o.insert("content".into(), Value::String(parts.join("\n\n")));
    out
}

/// A picture-only reply from an image chat, as one line a chat model can read.
pub fn as_seen_by_chat_model(m: &Value) -> Value {
    let generated = m.get("generated").filter(|g| js::truthy(Some(g)));
    let content = m.get("content").and_then(Value::as_str).unwrap_or("");
    if m.get("role").and_then(Value::as_str) != Some("assistant")
        || generated.is_none()
        || !js::trim(content).is_empty()
    {
        return m.clone();
    }
    let g = generated.expect("checked");
    let text = |k: &str| match g.get(k) {
        Some(Value::String(s)) => s.clone(),
        Some(v) => js::stringify(v),
        None => "undefined".into(),
    };
    let model = g.get("modelId").and_then(Value::as_str).unwrap_or("").rsplit('/').next().unwrap_or("").to_string();
    let mut out = m.clone();
    out["content"] = Value::String(format!(
        "[Generated a {}×{} image with {model}, seed {}.]",
        text("width"),
        text("height"),
        text("seed")
    ));
    out
}

/// `withoutImages` (providers/media.ts): a message as a model that cannot see
/// is sent it, its pictures replaced by one line saying they were left out.
pub fn without_images(m: &Value) -> Value {
    let role = m.get("role").and_then(Value::as_str);
    let count = |v: Option<&Value>| v.and_then(Value::as_array).map_or(0, Vec::len);
    let plural = |n: usize| if n == 1 { "" } else { "s" };
    let join = |text: &str, note: String| if text.is_empty() { note } else { format!("{text}\n\n{note}") };
    if role == Some("user") {
        let n = count(m.get("images"));
        if n > 0 {
            let mut out = m.clone();
            let obj = out.as_object_mut().expect("a message is an object");
            obj.remove("images");
            let content = m.get("content").and_then(Value::as_str).unwrap_or("");
            let note = format!(
                "[{n} image attachment{} omitted: this model does not accept image input. Tell the user if the images matter to the task.]",
                plural(n)
            );
            obj.insert("content".into(), Value::String(join(content, note)));
            return out;
        }
    }
    if role == Some("tool")
        && let Some(result) = m.get("toolResult")
    {
        let n = count(result.get("images"));
        if n > 0 {
            let mut r = result.clone();
            let obj = r.as_object_mut().expect("a tool result is an object");
            obj.remove("images");
            let output = result.get("output").and_then(Value::as_str).unwrap_or("");
            let note = format!("[{n} screenshot{} omitted: this model does not accept image input.]", plural(n));
            obj.insert("output".into(), Value::String(join(output, note)));
            let mut out = m.clone();
            out["toolResult"] = r;
            return out;
        }
    }
    m.clone()
}

/// `COMPACTION_PREAMBLE` (context.ts).
pub const COMPACTION_PREAMBLE: &str = "Summary of the earlier conversation, compacted to save context:";

/// `latestCompactionIndex` (context.ts): the last message marked `compaction`.
pub fn latest_compaction_index(history: &[Value]) -> Option<usize> {
    history.iter().rposition(|m| js::truthy(m.get("compaction")))
}

/// `fromLatestCompaction` (loop.ts): the latest compaction summary and what
/// follows it, the summary folded into the next user message (or a user
/// message of its own), so the history still opens on a user turn.
pub fn from_latest_compaction(history: &[Value]) -> Vec<Value> {
    let Some(at) = latest_compaction_index(history) else { return history.to_vec() };
    let marker = &history[at];
    let summary = format!("{COMPACTION_PREAMBLE}\n\n{}", marker.get("content").and_then(Value::as_str).unwrap_or(""));
    let rest = &history[at + 1..];
    let mut out = Vec::with_capacity(rest.len() + 1);
    match rest.first() {
        Some(first) if first.get("role").and_then(Value::as_str) == Some("user") => {
            let mut merged = first.clone();
            let content = first.get("content").and_then(Value::as_str).unwrap_or("");
            merged["content"] = Value::String(format!("{summary}\n\n---\n\n{content}"));
            out.push(merged);
            out.extend_from_slice(&rest[1..]);
        }
        _ => {
            let mut m = serde_json::Map::new();
            m.insert("id".into(), marker.get("id").cloned().unwrap_or(Value::Null));
            m.insert("role".into(), Value::String("user".into()));
            m.insert("content".into(), Value::String(summary));
            m.insert("createdAt".into(), marker.get("createdAt").cloned().unwrap_or(Value::Null));
            out.push(Value::Object(m));
            out.extend_from_slice(rest);
        }
    }
    out
}

#[cfg(test)]
mod turn_context_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn saved_context_goes_before_the_user_text_and_nowhere_else() {
        let m = json!({ "id": "m1", "role": "user", "content": "fix it", "turnContext": "# File: a.rs\nfn a() {}" });
        let sent = with_turn_context(&m);
        assert_eq!(
            sent["content"],
            "Additional context provided with this message:\n\n# File: a.rs\nfn a() {}\n\n---\n\nfix it"
        );
        assert!(sent.get("turnContext").is_none());
        assert_eq!(with_turn_context(&sent), sent, "applied once, it is stable");
        let plain = json!({ "role": "user", "content": "hi" });
        assert_eq!(with_turn_context(&plain), plain);
        let said =
            json!({ "role": "user", "content": "hi", "turnContext": "ctx", "interpret": { "a": "en", "b": "ja" } });
        let text = with_turn_context(&said)["content"].as_str().unwrap().to_string();
        assert!(text.starts_with(TURN_CONTEXT_HEADING) && text.ends_with("<said>\nhi\n</said>"), "{text}");
        let assistant = json!({ "role": "assistant", "content": "ok", "turnContext": "x" });
        assert_eq!(with_turn_context(&assistant), assistant);
        let picture = json!({ "role": "user", "images": ["a.png"], "turnContext": "ctx" });
        assert_eq!(with_turn_context(&picture)["content"], "Additional context provided with this message:\n\nctx");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn an_attachments_text_reaches_the_model_after_the_message_under_its_name() {
        let m = json!({ "id": "m1", "role": "user", "content": "Summarise this.", "createdAt": 1,
            "attachments": [{ "name": "notes.txt", "text": "abc" }, { "name": "Pasted text", "text": "typed" }] });

        let sent = with_attachments(&m);

        assert_eq!(
            sent,
            json!({ "id": "m1", "role": "user", "createdAt": 1,
                "content": "Summarise this.\n\n[Attached file: notes.txt]\nabc\n\n[Attached file: Pasted text]\ntyped" })
        );
    }

    #[test]
    fn a_message_that_is_only_an_attachment_sends_just_the_attachment() {
        let m = json!({ "role": "user", "content": "", "attachments": [{ "name": "a.md", "text": "# A" }] });

        assert_eq!(with_attachments(&m)["content"], "[Attached file: a.md]\n# A");
    }

    #[test]
    fn a_message_without_attachments_is_sent_as_it_is() {
        let m = json!({ "role": "user", "content": "Hi", "attachments": [] });
        let odd = json!({ "role": "user", "content": "Hi", "attachments": "not a list" });

        assert_eq!(with_attachments(&m), m);
        assert_eq!(with_attachments(&odd), odd);
    }
}
