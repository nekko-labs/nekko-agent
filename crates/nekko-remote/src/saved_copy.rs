//! What a connected computer keeps of a chat for when the other one is away
//! (#5097). The computer that has the chat trims it before sending
//! (`session:get [id, { copy: true }]`), and the one keeping it applies the same
//! rules again, since an older version sends the chat untrimmed.

use serde_json::{Value, json};

/// The most of one chat's messages a saved copy holds.
pub const MAX_CHAT_BYTES: usize = 4 * 1024 * 1024;

/// How many messages were left out for the copy's size.
pub const EARLIER: &str = "savedCopyEarlier";

/// Whether a `session:get` asks for a copy to keep.
pub fn asked(args: &Value) -> bool {
    args.get(1).and_then(|o| o.get("copy")) == Some(&Value::Bool(true))
}

/// The reply to one that does: what a computer reads of the chat, trimmed. With
/// no message that fits, the chat without messages, which is not kept.
pub fn reply(session: Value) -> Value {
    let mut view = crate::phone::computer_session_view(session);
    if let Some(copy) = slimmed(&view) {
        return copy;
    }
    if let Some(o) = view.as_object_mut() {
        o.insert("messages".into(), json!([]));
    }
    view
}

/// A transcript without its photos and screenshots (a message keeps how many it
/// had, `imageCount`), its newest messages only when it is over the per-chat
/// limit. None when not even the newest message fits.
pub fn slimmed(session: &Value) -> Option<Value> {
    let mut copy = session.clone();
    let obj = copy.as_object_mut()?;
    for key in ["queue", "recentClientMessageIds"] {
        obj.remove(key);
    }
    let messages = obj.get_mut("messages").and_then(Value::as_array_mut)?;
    for m in messages.iter_mut() {
        let Some(m) = m.as_object_mut() else { continue };
        let mut count = 0;
        if let Some(images) = m.remove("images") {
            count += images.as_array().map_or(0, Vec::len);
        }
        if let Some(tr) = m.get_mut("toolResult").and_then(Value::as_object_mut)
            && let Some(images) = tr.remove("images")
        {
            count += images.as_array().map_or(0, Vec::len);
        }
        if count > 0 {
            m.insert("imageCount".into(), json!(count));
        }
    }
    if messages.is_empty() {
        return None;
    }
    let sizes: Vec<usize> = messages.iter().map(|m| serde_json::to_vec(m).map_or(0, |b| b.len())).collect();
    let mut kept = 0usize;
    let mut first = messages.len();
    for (i, size) in sizes.iter().enumerate().rev() {
        if kept + size > MAX_CHAT_BYTES {
            break;
        }
        kept += size;
        first = i;
    }
    if first == messages.len() {
        return None;
    }
    if first > 0 {
        messages.drain(..first);
        let before = obj.get(EARLIER).and_then(Value::as_u64).unwrap_or(0);
        obj.insert(EARLIER.into(), json!(before + first as u64));
    }
    Some(copy)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_copy_is_trimmed_before_it_is_sent() {
        let text = "x".repeat(MAX_CHAT_BYTES / 3);
        let messages: Vec<Value> =
            (0..5).map(|i| json!({ "id": format!("m{i}"), "content": text, "images": ["nekko-blob:a"] })).collect();
        let copy = reply(json!({ "id": "s1", "queue": [], "messages": messages }));
        assert!(serde_json::to_vec(&copy).unwrap().len() <= MAX_CHAT_BYTES + 1024);
        assert_eq!(copy["messages"].as_array().unwrap().len(), 2);
        assert_eq!(copy["messages"][1]["id"], "m4");
        assert_eq!(copy["messages"][1]["imageCount"], 1);
        assert!(copy["messages"][1].get("images").is_none());
        assert_eq!(copy[EARLIER], 3);
        assert_eq!(slimmed(&copy).unwrap(), copy, "trimming it again changes nothing");
    }

    #[test]
    fn a_chat_whose_newest_message_is_too_big_is_sent_without_messages() {
        let copy = reply(json!({ "id": "s1", "messages": [{ "id": "m", "content": "x".repeat(MAX_CHAT_BYTES + 1) }] }));
        assert_eq!(copy, json!({ "id": "s1", "messages": [] }));
        assert_eq!(reply(Value::Null), Value::Null);
    }
}
