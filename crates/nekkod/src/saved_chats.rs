//! A saved copy of each connected computer's recent chats (#5097), so a chat of a
//! computer that is offline still opens here: read, and carried on from another
//! computer. The phones keep the same kind of copy (`SavedTranscripts`).
//!
//! One folder per computer, `computers/<id>/chats/`, beside its `seen.json`, so
//! forgetting the computer deletes them. `index.json` lists what is kept; each
//! chat is a `<hash>.json` holding the transcript as the computer last sent it.
//!
//! What is kept: at most [`MAX_CHATS`] chats and [`MAX_BYTES`] per computer, the
//! least recently saved or opened out first; a chat over [`MAX_CHAT_BYTES`]
//! keeps its newest messages and counts the rest. Never an incognito chat, never
//! a photo or a screenshot (only how many a message had).

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

pub const MAX_CHATS: usize = 30;
pub const MAX_BYTES: u64 = 30 * 1024 * 1024;
pub const MAX_CHAT_BYTES: usize = 4 * 1024 * 1024;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Entry {
    /// The chat's id as this computer shows it (`@<computer>:<raw>`).
    id: String,
    /// The chat's own `updatedAt`, as saved.
    updated_at: f64,
    /// When the copy was written or last opened, ms since the epoch.
    touched: u64,
    bytes: u64,
}

#[derive(Serialize, Deserialize, Default)]
struct Index {
    version: u32,
    chats: Vec<Entry>,
}

const VERSION: u32 = 1;

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

fn file_name(id: &str) -> String {
    let digest = Sha256::digest(id.as_bytes());
    let hex: String = digest.iter().take(12).map(|b| format!("{b:02x}")).collect();
    format!("{hex}.json")
}

/// The saved copies of one computer's chats.
pub struct SavedChats {
    dir: PathBuf,
}

impl SavedChats {
    pub fn new(computer_dir: &Path) -> Self {
        Self { dir: computer_dir.join("chats") }
    }

    fn index_path(&self) -> PathBuf {
        self.dir.join("index.json")
    }

    fn index(&self) -> Index {
        std::fs::read(self.index_path())
            .ok()
            .and_then(|b| serde_json::from_slice::<Index>(&b).ok())
            .filter(|i| i.version == VERSION)
            .unwrap_or(Index { version: VERSION, chats: Vec::new() })
    }

    fn write_index(&self, index: &Index) {
        let _ = std::fs::create_dir_all(&self.dir);
        if let Ok(v) = serde_json::to_value(index) {
            let _ = nekko_remote::service::write_json_atomic(&self.index_path(), &v);
        }
    }

    /// The `updatedAt` of the saved copy of `id`, if there is one.
    pub fn updated_at(&self, id: &str) -> Option<f64> {
        self.index().chats.into_iter().find(|e| e.id == id).map(|e| e.updated_at)
    }

    /// Save `session` (a transcript as `session:get` answered it). An incognito
    /// chat, or one with nothing to show, is not saved, and drops an older copy.
    pub fn save(&self, session: &Value) {
        let Some(id) = session.get("id").and_then(Value::as_str) else { return };
        if session.get("incognito") == Some(&Value::Bool(true)) {
            self.drop_chat(id);
            return;
        }
        let Some(copy) = slimmed(session) else {
            self.drop_chat(id);
            return;
        };
        let Ok(bytes) = serde_json::to_vec(&copy) else { return };
        let updated_at = session.get("updatedAt").and_then(Value::as_f64).unwrap_or(0.0);
        let mut index = self.index();
        let unchanged =
            index.chats.iter().any(|e| e.id == id && e.updated_at == updated_at && e.bytes == bytes.len() as u64);
        let _ = std::fs::create_dir_all(&self.dir);
        if !unchanged && nekko_remote::service::write_json_atomic(&self.dir.join(file_name(id)), &copy).is_err() {
            return;
        }
        index.chats.retain(|e| e.id != id);
        index.chats.push(Entry { id: id.to_string(), updated_at, touched: now_ms(), bytes: bytes.len() as u64 });
        self.evict(&mut index, id);
        self.write_index(&index);
    }

    /// The saved copy of `id`, marked `savedCopy: { at }` (when it was saved, ms).
    /// Opening it counts as a use, so it is evicted last.
    pub fn load(&self, id: &str) -> Option<Value> {
        let mut index = self.index();
        let entry = index.chats.iter_mut().find(|e| e.id == id)?;
        let mut copy: Value = serde_json::from_slice(&std::fs::read(self.dir.join(file_name(id))).ok()?).ok()?;
        let saved_at = std::fs::metadata(self.dir.join(file_name(id)))
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(entry.touched, |d| d.as_millis() as u64);
        entry.touched = now_ms();
        self.write_index(&index);
        let earlier = copy.get("savedCopyEarlier").and_then(Value::as_u64).unwrap_or(0);
        if let Some(o) = copy.as_object_mut() {
            o.remove("savedCopyEarlier");
            let mut mark = json!({ "at": saved_at });
            if earlier > 0 {
                mark["earlier"] = json!(earlier);
            }
            o.insert("savedCopy".into(), mark);
        }
        Some(copy)
    }

    pub fn drop_chat(&self, id: &str) {
        let mut index = self.index();
        if !index.chats.iter().any(|e| e.id == id) {
            return;
        }
        index.chats.retain(|e| e.id != id);
        let _ = std::fs::remove_file(self.dir.join(file_name(id)));
        self.write_index(&index);
    }

    /// Drop the copies of chats the computer no longer lists (deleted there).
    pub fn keep_only(&self, listed: &[&str]) {
        let mut index = self.index();
        let before = index.chats.len();
        index.chats.retain(|e| {
            let keep = listed.contains(&e.id.as_str());
            if !keep {
                let _ = std::fs::remove_file(self.dir.join(file_name(&e.id)));
            }
            keep
        });
        if index.chats.len() != before {
            self.write_index(&index);
        }
    }

    fn evict(&self, index: &mut Index, keep: &str) {
        index.chats.sort_by_key(|e| e.touched);
        loop {
            let total: u64 = index.chats.iter().map(|e| e.bytes).sum();
            if index.chats.len() <= MAX_CHATS && total <= MAX_BYTES {
                return;
            }
            let Some(pos) = index.chats.iter().position(|e| e.id != keep) else { return };
            let gone = index.chats.remove(pos);
            let _ = std::fs::remove_file(self.dir.join(file_name(&gone.id)));
        }
    }
}

/// A transcript without its photos and screenshots (a message keeps how many it
/// had, `imageCount`), its newest messages only when it is over the per-chat
/// limit. None when not even the newest message fits.
fn slimmed(session: &Value) -> Option<Value> {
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
        obj.insert("savedCopyEarlier".into(), json!(first));
    }
    Some(copy)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chat(id: &str, updated: f64, text: &str) -> Value {
        json!({ "id": id, "title": "T", "updatedAt": updated, "messages": [
            { "id": "m1", "role": "user", "content": text, "images": ["data:image/png;base64,AAAA"] },
            { "id": "m2", "role": "assistant", "content": "reply", "toolResult": { "output": "x", "images": ["a", "b"] } },
        ]})
    }

    #[test]
    fn a_saved_chat_opens_marked_as_a_copy_without_its_images() {
        let dir = tempfile::tempdir().unwrap();
        let s = SavedChats::new(dir.path());
        s.save(&chat("@mac:s1", 10.0, "hi"));
        let copy = s.load("@mac:s1").unwrap();
        assert!(copy["savedCopy"]["at"].as_u64().unwrap() > 0);
        assert_eq!(copy["messages"][0]["content"], "hi");
        assert!(copy["messages"][0].get("images").is_none());
        assert_eq!(copy["messages"][0]["imageCount"], 1);
        assert_eq!(copy["messages"][1]["imageCount"], 2);
        assert!(copy["messages"][1]["toolResult"].get("images").is_none());
        assert_eq!(s.updated_at("@mac:s1"), Some(10.0));
    }

    #[test]
    fn an_incognito_chat_is_never_kept_and_drops_an_older_copy() {
        let dir = tempfile::tempdir().unwrap();
        let s = SavedChats::new(dir.path());
        s.save(&chat("@mac:s1", 1.0, "hi"));
        let mut secret = chat("@mac:s1", 2.0, "secret");
        secret["incognito"] = json!(true);
        s.save(&secret);
        assert!(s.load("@mac:s1").is_none());
        let files = std::fs::read_dir(dir.path().join("chats")).unwrap().count();
        assert_eq!(files, 1, "only the index is left");
    }

    #[test]
    fn the_least_recently_used_go_first_past_the_chat_limit() {
        let dir = tempfile::tempdir().unwrap();
        let s = SavedChats::new(dir.path());
        for i in 0..MAX_CHATS + 2 {
            s.save(&chat(&format!("@mac:s{i}"), i as f64, "hi"));
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        assert!(s.load("@mac:s0").is_none());
        assert!(s.load("@mac:s1").is_none());
        assert!(s.load(&format!("@mac:s{}", MAX_CHATS + 1)).is_some());
    }

    #[test]
    fn a_long_chat_keeps_its_newest_messages_and_counts_the_rest() {
        let dir = tempfile::tempdir().unwrap();
        let s = SavedChats::new(dir.path());
        let big = "x".repeat(MAX_CHAT_BYTES / 3);
        let msgs: Vec<Value> =
            (0..5).map(|i| json!({ "id": format!("m{i}"), "role": "user", "content": big })).collect();
        s.save(&json!({ "id": "@mac:long", "updatedAt": 1, "messages": msgs }));
        let copy = s.load("@mac:long").unwrap();
        let kept = copy["messages"].as_array().unwrap();
        assert_eq!(kept.len(), 2);
        assert_eq!(kept.last().unwrap()["id"], "m4");
        assert_eq!(copy["savedCopy"]["earlier"], 3);
    }

    #[test]
    fn chats_the_computer_no_longer_lists_lose_their_copy() {
        let dir = tempfile::tempdir().unwrap();
        let s = SavedChats::new(dir.path());
        s.save(&chat("@mac:a", 1.0, "a"));
        s.save(&chat("@mac:b", 1.0, "b"));
        s.keep_only(&["@mac:b"]);
        assert!(s.load("@mac:a").is_none());
        assert!(s.load("@mac:b").is_some());
    }
}
