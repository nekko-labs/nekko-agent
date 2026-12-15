//! Per-chat storage for a chat panel (#5069).
//!
//! A `chat.footer` panel keeps its data per chat in the plugin's own data
//! folder: one JSON object per chat at `<data>/plugins/<id>/data/chats/<chat>.json`.
//! The engine decides the plugin and the chat (the desktop passes the chat the
//! panel sits under), so a panel can't name another plugin's folder or chat.
//!
//! Limits, all enforced here: a chat id is 1-64 letters, digits, `_` or `-`
//! (no dots or separators); a key is 1-64 of letters, digits, `.`, `_` or `-`;
//! a value is at most [`MAX_VALUE_BYTES`] of JSON; one chat holds at most
//! [`MAX_KEYS`] keys in at most [`MAX_CHAT_BYTES`]; one plugin's chat data
//! totals at most [`MAX_PLUGIN_BYTES`]. Symlinks in the folder are refused.
//!
//! Removing a plugin deletes its data folder with the plugin ([`Store::remove`]);
//! turning it off keeps the data.

use crate::store::Store;
use serde_json::{Map, Value};
use std::path::{Path, PathBuf};

/// The most JSON one value may be.
pub const MAX_VALUE_BYTES: usize = 64 * 1024;
/// The most JSON one chat's file may be.
pub const MAX_CHAT_BYTES: usize = 256 * 1024;
/// The most keys one chat holds.
pub const MAX_KEYS: usize = 100;
/// The most chat data one plugin keeps, across all its chats.
pub const MAX_PLUGIN_BYTES: u64 = 16 * 1024 * 1024;

/// A chat id: 1-64 letters, digits, `_` or `-`. Never a path.
pub fn is_chat_id(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// A key: 1-64 letters, digits, `.`, `_` or `-` (the same rule as a mod's `storage.*` keys).
pub fn is_chat_key(key: &str) -> bool {
    (1..=64).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

impl Store {
    /// `<data>/plugins/<id>/data/chats`.
    fn chats_dir(&self, plugin: &str) -> PathBuf {
        self.data_dir_of(plugin).join("chats")
    }

    /// Checks the plugin is installed and on, and the ids are safe. Returns the chat's file.
    fn chat_file(&self, plugin: &str, chat: &str) -> Result<PathBuf, String> {
        if !crate::is_plugin_id(plugin) {
            return Err("give the plugin's id".into());
        }
        if !is_chat_id(chat) {
            return Err("that chat id is not valid".into());
        }
        let p = self.list()?.into_iter().find(|p| p.id == plugin).ok_or("that plugin is not installed")?;
        if !p.enabled {
            return Err("that plugin is off".into());
        }
        Ok(self.chats_dir(plugin).join(format!("{chat}.json")))
    }

    /// The value stored under `key` for this chat, or null.
    pub fn chat_get(&self, plugin: &str, chat: &str, key: &str) -> Result<Value, String> {
        let file = self.chat_file(plugin, chat)?;
        check_key(key)?;
        Ok(read_chat(&file)?.remove(key).unwrap_or(Value::Null))
    }

    /// The keys stored for this chat, sorted.
    pub fn chat_keys(&self, plugin: &str, chat: &str) -> Result<Vec<String>, String> {
        let file = self.chat_file(plugin, chat)?;
        let mut keys: Vec<String> = read_chat(&file)?.keys().cloned().collect();
        keys.sort();
        Ok(keys)
    }

    /// Stores `value` under `key` for this chat. A null value deletes the key.
    pub fn chat_set(&self, plugin: &str, chat: &str, key: &str, value: Value) -> Result<(), String> {
        let file = self.chat_file(plugin, chat)?;
        check_key(key)?;
        if value.is_null() {
            return self.chat_delete_file(&file, key);
        }
        if serde_json::to_vec(&value).map_err(|e| e.to_string())?.len() > MAX_VALUE_BYTES {
            return Err("that value is too large".into());
        }
        let mut map = read_chat(&file)?;
        if !map.contains_key(key) && map.len() >= MAX_KEYS {
            return Err("this chat holds too many keys".into());
        }
        map.insert(key.to_string(), value);
        let bytes = serde_json::to_vec(&Value::Object(map)).map_err(|e| e.to_string())?;
        if bytes.len() > MAX_CHAT_BYTES {
            return Err("this chat's data is too large".into());
        }
        let others = self.chat_bytes_except(plugin, &file)?;
        if others + bytes.len() as u64 > MAX_PLUGIN_BYTES {
            return Err("this plugin's chat data is too large".into());
        }
        write_chat(&file, &bytes)
    }

    /// Deletes `key` for this chat; a missing key is not an error.
    pub fn chat_delete(&self, plugin: &str, chat: &str, key: &str) -> Result<(), String> {
        let file = self.chat_file(plugin, chat)?;
        check_key(key)?;
        self.chat_delete_file(&file, key)
    }

    fn chat_delete_file(&self, file: &Path, key: &str) -> Result<(), String> {
        let mut map = read_chat(file)?;
        if map.remove(key).is_none() {
            return Ok(());
        }
        if map.is_empty() {
            return match std::fs::remove_file(file) {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(e) => Err(e.to_string()),
            };
        }
        let bytes = serde_json::to_vec(&Value::Object(map)).map_err(|e| e.to_string())?;
        write_chat(file, &bytes)
    }

    /// The bytes of every chat file of `plugin` except `skip`.
    fn chat_bytes_except(&self, plugin: &str, skip: &Path) -> Result<u64, String> {
        let dir = self.chats_dir(plugin);
        let Ok(entries) = std::fs::read_dir(&dir) else { return Ok(0) };
        let mut total = 0;
        for e in entries.flatten() {
            let path = e.path();
            if path != skip && path.extension().is_some_and(|x| x == "json") {
                total += e.metadata().map(|m| m.len()).unwrap_or(0);
            }
        }
        Ok(total)
    }
}

fn check_key(key: &str) -> Result<(), String> {
    if is_chat_key(key) { Ok(()) } else { Err("bad key".into()) }
}

/// One chat's object. A missing file is empty; a symlink or a non-object is refused.
fn read_chat(file: &Path) -> Result<Map<String, Value>, String> {
    refuse_link(file)?;
    match std::fs::read(file) {
        Ok(bytes) => match serde_json::from_slice::<Value>(&bytes) {
            Ok(Value::Object(map)) => Ok(map),
            _ => Err("this chat's stored data is damaged".into()),
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Map::new()),
        Err(e) => Err(e.to_string()),
    }
}

/// Writes through a temporary file and a rename, so a crash never leaves half a chat.
fn write_chat(file: &Path, bytes: &[u8]) -> Result<(), String> {
    let dir = file.parent().ok_or("no chats folder")?;
    refuse_link(dir)?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    refuse_link(file)?;
    let name = file.file_name().and_then(|n| n.to_str()).ok_or("no chat file")?;
    // A leading dot is never a chat id, so the temporary file can't be mistaken for one.
    let tmp = dir.join(format!(".{name}.tmp"));
    std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, file).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

/// Refuses a symlink at `path` (the folder or a chat file).
fn refuse_link(path: &Path) -> Result<(), String> {
    match std::fs::symlink_metadata(path) {
        Ok(m) if m.file_type().is_symlink() => Err("the plugin's chat data is not a plain folder".into()),
        _ => Ok(()),
    }
}
