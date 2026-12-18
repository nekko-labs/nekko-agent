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
//! turning it off keeps the data. Deleting a chat, or turning it incognito, removes
//! its chat file from every plugin ([`remove_chat_everywhere`]).
//!
//! Files are private: the chats folder is 0700 and each chat file 0600 (unix).
//! Writes and deletes of one plugin's chats are serialized inside this process.

use crate::store::Store;
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

/// The most JSON one value may be.
pub const MAX_VALUE_BYTES: usize = 64 * 1024;
/// The most JSON one chat's file may be.
pub const MAX_CHAT_BYTES: usize = 1024 * 1024;
/// The most keys one chat holds.
pub const MAX_KEYS: usize = 100;
/// The most chat data one plugin keeps, across all its chats.
pub const MAX_PLUGIN_BYTES: u64 = 16 * 1024 * 1024;

/// Separates a failure's text from its code in the route's error string (nekkod's
/// wire splits them, so the code reaches the panel). A control character never
/// appears in a message.
pub const CODE_SEPARATOR: char = '\u{1f}';

/// Why a chat store call failed. Each code is stable, so a plugin can tell the
/// cases apart; the message stays the human text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChatCode {
    /// The chat's or the plugin's byte cap, or the key-count cap, is reached.
    Full,
    /// The value is over [`MAX_VALUE_BYTES`].
    TooLarge,
    /// The chat id or the key is not valid.
    BadKey,
    /// The plugin is not installed, or it is off.
    NotInstalled,
    /// The chat data is a symlink, which is refused.
    Link,
    /// Anything else.
    Other,
}

impl ChatCode {
    /// Every code, in the order the spec lists them.
    pub const ALL: [ChatCode; 6] =
        [ChatCode::Full, ChatCode::TooLarge, ChatCode::BadKey, ChatCode::NotInstalled, ChatCode::Link, ChatCode::Other];

    /// The code's wire name (`too_large`, `not_installed`, ...).
    pub fn as_str(self) -> &'static str {
        match self {
            ChatCode::Full => "full",
            ChatCode::TooLarge => "too_large",
            ChatCode::BadKey => "bad_key",
            ChatCode::NotInstalled => "not_installed",
            ChatCode::Link => "link",
            ChatCode::Other => "other",
        }
    }
}

/// A failed chat store call: its code and its human message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatError {
    pub code: ChatCode,
    pub message: String,
}

impl ChatError {
    pub fn new(code: ChatCode, message: &str) -> Self {
        Self { code, message: message.to_string() }
    }

    /// The error as a route returns it: the message, then [`CODE_SEPARATOR`] and the code.
    pub fn route_text(&self) -> String {
        format!("{}{CODE_SEPARATOR}{}", self.message, self.code.as_str())
    }
}

/// An error with no code of its own is [`ChatCode::Other`].
impl From<String> for ChatError {
    fn from(message: String) -> Self {
        Self { code: ChatCode::Other, message }
    }
}

impl fmt::Display for ChatError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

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
    fn chat_file(&self, plugin: &str, chat: &str) -> Result<PathBuf, ChatError> {
        if !crate::is_plugin_id(plugin) {
            return Err(ChatError::new(ChatCode::Other, "give the plugin's id"));
        }
        if !is_chat_id(chat) {
            return Err(ChatError::new(ChatCode::BadKey, "that chat id is not valid"));
        }
        let p = self
            .list()?
            .into_iter()
            .find(|p| p.id == plugin)
            .ok_or(ChatError::new(ChatCode::NotInstalled, "that plugin is not installed"))?;
        if !p.enabled {
            return Err(ChatError::new(ChatCode::NotInstalled, "that plugin is off"));
        }
        Ok(self.chats_dir(plugin).join(format!("{chat}.json")))
    }

    /// The value stored under `key` for this chat, or null.
    pub fn chat_get(&self, plugin: &str, chat: &str, key: &str) -> Result<Value, ChatError> {
        let file = self.chat_file(plugin, chat)?;
        check_key(key)?;
        Ok(read_chat(&file)?.remove(key).unwrap_or(Value::Null))
    }

    /// The keys stored for this chat, sorted.
    pub fn chat_keys(&self, plugin: &str, chat: &str) -> Result<Vec<String>, ChatError> {
        let file = self.chat_file(plugin, chat)?;
        let mut keys: Vec<String> = read_chat(&file)?.keys().cloned().collect();
        keys.sort();
        Ok(keys)
    }

    /// Stores `value` under `key` for this chat. A null value deletes the key.
    pub fn chat_set(&self, plugin: &str, chat: &str, key: &str, value: Value) -> Result<(), ChatError> {
        let file = self.chat_file(plugin, chat)?;
        check_key(key)?;
        let lock = plugin_lock(&self.data_dir_of(plugin));
        let _held = hold(&lock);
        if value.is_null() {
            return self.chat_delete_file(&file, key);
        }
        if serde_json::to_vec(&value).map_err(|e| e.to_string())?.len() > MAX_VALUE_BYTES {
            return Err(ChatError::new(ChatCode::TooLarge, "that value is too large"));
        }
        let mut map = read_chat(&file)?;
        if !map.contains_key(key) && map.len() >= MAX_KEYS {
            return Err(ChatError::new(ChatCode::Full, "this chat holds too many keys"));
        }
        map.insert(key.to_string(), value);
        let bytes = serde_json::to_vec(&Value::Object(map)).map_err(|e| e.to_string())?;
        if bytes.len() > MAX_CHAT_BYTES {
            return Err(ChatError::new(ChatCode::Full, "this chat's data is too large"));
        }
        let others = self.chat_bytes_except(plugin, &file)?;
        if others + bytes.len() as u64 > MAX_PLUGIN_BYTES {
            return Err(ChatError::new(ChatCode::Full, "this plugin's chat data is too large"));
        }
        write_chat(&file, &bytes)
    }

    /// Deletes `key` for this chat; a missing key is not an error.
    pub fn chat_delete(&self, plugin: &str, chat: &str, key: &str) -> Result<(), ChatError> {
        let file = self.chat_file(plugin, chat)?;
        check_key(key)?;
        let lock = plugin_lock(&self.data_dir_of(plugin));
        let _held = hold(&lock);
        self.chat_delete_file(&file, key)
    }

    fn chat_delete_file(&self, file: &Path, key: &str) -> Result<(), ChatError> {
        let mut map = read_chat(file)?;
        if map.remove(key).is_none() {
            return Ok(());
        }
        if map.is_empty() {
            return match std::fs::remove_file(file) {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(e) => Err(ChatError::from(e.to_string())),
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

fn check_key(key: &str) -> Result<(), ChatError> {
    if is_chat_key(key) { Ok(()) } else { Err(ChatError::new(ChatCode::BadKey, "bad key")) }
}

/// One chat's object. A missing file is empty; a symlink or a non-object is refused.
fn read_chat(file: &Path) -> Result<Map<String, Value>, ChatError> {
    refuse_link(file)?;
    match std::fs::read(file) {
        Ok(bytes) => match serde_json::from_slice::<Value>(&bytes) {
            Ok(Value::Object(map)) => Ok(map),
            _ => Err(ChatError::new(ChatCode::Other, "this chat's stored data is damaged")),
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Map::new()),
        Err(e) => Err(ChatError::from(e.to_string())),
    }
}

/// Writes through a temporary file and a rename, so a crash never leaves half a chat.
/// The temporary file is created 0600 (unix), so the chat is never readable by others.
fn write_chat(file: &Path, bytes: &[u8]) -> Result<(), ChatError> {
    let dir = file.parent().ok_or(ChatError::new(ChatCode::Other, "no chats folder"))?;
    refuse_link(dir)?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    set_mode(dir, 0o700)?;
    refuse_link(file)?;
    let name = file.file_name().and_then(|n| n.to_str()).ok_or(ChatError::new(ChatCode::Other, "no chat file"))?;
    // A leading dot is never a chat id, so the temporary file can't be mistaken for one.
    let tmp = dir.join(format!(".{name}.tmp"));
    let _ = std::fs::remove_file(&tmp);
    if let Err(e) = write_private(&tmp, bytes) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    std::fs::rename(&tmp, file).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        ChatError::from(e.to_string())
    })
}

/// A new file with the owner-only mode set at creation (unix), then written.
fn write_private(path: &Path, bytes: &[u8]) -> Result<(), ChatError> {
    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts.open(path).map_err(|e| e.to_string())?;
    f.write_all(bytes).map_err(|e| ChatError::from(e.to_string()))
}

/// Sets a folder's mode (unix). Other platforms keep their defaults.
fn set_mode(path: &Path, mode: u32) -> Result<(), ChatError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).map_err(|e| e.to_string())?;
    }
    #[cfg(not(unix))]
    let _ = (path, mode);
    Ok(())
}

/// The write lock of one plugin's data folder: chat writes and deletes of a plugin
/// take it, so two at once can't lose each other's keys. Process-wide, keyed by folder.
fn plugin_lock(data: &Path) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();
    LOCKS
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entry(data.to_path_buf())
        .or_default()
        .clone()
}

/// Holds `lock` until the guard is dropped (a poisoned lock is still taken).
fn hold(lock: &Mutex<()>) -> std::sync::MutexGuard<'_, ()> {
    lock.lock().unwrap_or_else(|e| e.into_inner())
}

/// Removes one chat's data from every plugin's chats folder (#5069): called when
/// the chat is deleted or turned incognito. A no-op where nothing exists. A symlink
/// at a plugin folder, the chats folder or the chat file is refused and left alone;
/// the other plugins are still cleaned, and the first refusal is returned.
pub fn remove_chat_everywhere(data_dir: &Path, chat: &str) -> Result<(), String> {
    if !is_chat_id(chat) {
        return Ok(());
    }
    let Ok(entries) = std::fs::read_dir(Store::new(data_dir).root()) else { return Ok(()) };
    let mut first_error = None;
    for entry in entries.flatten() {
        // A plugin's folder (or a symlink, refused below); the state file beside them is not one.
        if !entry.file_type().is_ok_and(|t| t.is_dir() || t.is_symlink()) {
            continue;
        }
        let plugin_dir = entry.path();
        let data = plugin_dir.join("data");
        let lock = plugin_lock(&data);
        let _held = hold(&lock);
        let file = data.join("chats").join(format!("{chat}.json"));
        let result = refuse_link(&plugin_dir)
            .and_then(|()| refuse_link(&data))
            .and_then(|()| refuse_link(&data.join("chats")))
            .and_then(|()| refuse_link(&file))
            .and_then(|()| match std::fs::remove_file(&file) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(ChatError::from(e.to_string())),
                _ => Ok(()),
            });
        if let Err(e) = result {
            first_error.get_or_insert(e.message);
        }
    }
    first_error.map_or(Ok(()), Err)
}

/// Refuses a symlink at `path` (the folder or a chat file).
fn refuse_link(path: &Path) -> Result<(), ChatError> {
    match std::fs::symlink_metadata(path) {
        Ok(m) if m.file_type().is_symlink() => {
            Err(ChatError::new(ChatCode::Link, "the plugin's chat data is not a plain folder"))
        }
        _ => Ok(()),
    }
}
