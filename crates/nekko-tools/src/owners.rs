//! Who started a process: the chat, terminal, model or connector a root
//! process was started for, so the Running monitor can say "this esbuild
//! belongs to that chat" and its descendants inherit the answer.
//!
//! Spawn sites call [`note`] with the root's pid as soon as it exists. Entries
//! are never removed here: the reader matches a pid only while a process with
//! that pid still runs and started no earlier than the note (a recycled pid
//! that started later is someone else's), and [`prune`] drops the rest.

use std::collections::HashMap;
use std::sync::Mutex;

/// Every process a chat's agent starts carries the chat's id in this
/// variable, and so does everything those start. A daemon that outlives the
/// command that started it (a Gradle or Kotlin daemon, the adb server) has no
/// noted root above it any more; its environment still names the chat.
pub const CHAT_ENV: &str = "NEKKO_CHAT_ID";
/// What a terminal's shell carries (the terminal service sets it).
pub const TERMINAL_ENV: &str = "NEKKO_TERMINAL_ID";

/// What a root process was started for.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Owner {
    /// Started by a chat's agent: its tools, its agent app (Claude Code, an
    /// ACP app) or a background process it started.
    Chat {
        #[serde(rename = "sessionId")]
        session_id: String,
        /// What the root is, when it is the agent app itself ("Claude Code").
        #[serde(skip_serializing_if = "Option::is_none")]
        app: Option<String>,
    },
    /// A terminal the user opened (not one a chat's agent opened).
    Terminal { id: String, name: String },
    /// A local model server.
    Model {
        #[serde(rename = "modelId")]
        model_id: String,
    },
    /// An MCP server.
    Connector { id: String, name: String },
}

#[derive(Debug, Clone)]
struct Entry {
    owner: Owner,
    /// Milliseconds since the epoch when the note was made.
    at: u64,
}

static ROOTS: Mutex<Option<HashMap<u32, Entry>>> = Mutex::new(None);

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/// `pid` was started for `owner`. A later note for the same pid replaces it.
pub fn note(pid: u32, owner: Owner) {
    let mut roots = ROOTS.lock().unwrap_or_else(|e| e.into_inner());
    roots.get_or_insert_with(HashMap::new).insert(pid, Entry { owner, at: now_ms() });
}

/// [`note`] for a chat's process, when there is a pid and a chat.
pub fn note_chat(pid: Option<u32>, session_id: Option<&str>, app: Option<&str>) {
    if let (Some(pid), Some(session_id)) = (pid, session_id.filter(|s| !s.is_empty())) {
        note(pid, Owner::Chat { session_id: session_id.to_string(), app: app.map(str::to_string) });
    }
}

/// Every noted root, with when it was noted (ms since the epoch).
pub fn roots() -> Vec<(u32, Owner, u64)> {
    let roots = ROOTS.lock().unwrap_or_else(|e| e.into_inner());
    roots.as_ref().map_or_else(Vec::new, |m| m.iter().map(|(pid, e)| (*pid, e.owner.clone(), e.at)).collect())
}

/// Forget the roots `alive` says are gone.
pub fn prune(alive: impl Fn(u32, u64) -> bool) {
    let mut roots = ROOTS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(m) = roots.as_mut() {
        m.retain(|pid, e| alive(*pid, e.at));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notes_replace_and_prune() {
        note(4_000_001, Owner::Model { model_id: "a".into() });
        note(4_000_001, Owner::Model { model_id: "b".into() });
        note_chat(Some(4_000_002), Some("chat-1"), Some("Claude Code"));
        note_chat(None, Some("chat-1"), None);
        note_chat(Some(4_000_003), Some(""), None);
        let got = roots();
        let find = |pid| got.iter().find(|(p, _, _)| *p == pid).map(|(_, o, _)| o.clone());
        assert_eq!(find(4_000_001), Some(Owner::Model { model_id: "b".into() }));
        assert_eq!(find(4_000_002), Some(Owner::Chat { session_id: "chat-1".into(), app: Some("Claude Code".into()) }));
        assert_eq!(find(4_000_003), None, "an empty chat id is no owner");
        prune(|pid, _| pid != 4_000_001);
        assert!(roots().iter().all(|(p, _, _)| *p != 4_000_001));
    }

    #[test]
    fn owners_serialize_for_the_window() {
        let chat = Owner::Chat { session_id: "s".into(), app: None };
        assert_eq!(serde_json::to_value(chat).unwrap(), serde_json::json!({ "kind": "chat", "sessionId": "s" }));
        let model = Owner::Model { model_id: "m".into() };
        assert_eq!(serde_json::to_value(model).unwrap(), serde_json::json!({ "kind": "model", "modelId": "m" }));
    }
}
