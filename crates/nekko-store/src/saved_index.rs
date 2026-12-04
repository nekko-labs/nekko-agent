//! The chat list's index ([`crate::Index`]), kept on disk between launches.
//!
//! Without it, the first listing of every launch read and summarized every
//! chat file: 1.1 GB and four seconds on a folder of 1,700 chats (#4132). With
//! it, a launch reads only the files whose mtime or size changed since the
//! index was saved, the same rule the in-memory index already follows.
//!
//! The file is `chat-list.index` in the data folder, beside `sessions/` rather
//! than in it, so nothing that walks the chat files (the store, or anything
//! reading every file in `sessions/` as a chat) meets it. It is only ever a
//! cache. A missing, unreadable or outdated one (another build's summaries, see
//! [`fingerprint`]) is ignored and the list is built from the chat files as
//! before. Clearing the app's data removes it (`WIPE_OWNED` in nekkod).

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime};

/// The index's file name in the data folder.
pub const FILE: &str = "chat-list.index";

/// Where the index of the chats in `dir` (`<data>/sessions`) is kept: `<data>/chat-list.index`.
pub fn path(dir: &Path) -> PathBuf {
    dir.parent().unwrap_or(dir).join(FILE)
}

/// Bumped when the file's own layout changes.
const FORMAT: u32 = 1;

/// What the saved summaries were made by: the summary code and this build's
/// version. A change to how a summary is made (summary.rs and what it calls)
/// changes this, and the index is rebuilt rather than serve old summaries.
pub fn fingerprint() -> &'static str {
    static PRINT: OnceLock<String> = OnceLock::new();
    PRINT.get_or_init(|| {
        let mut h = Sha256::new();
        h.update(FORMAT.to_le_bytes());
        h.update(env!("CARGO_PKG_VERSION"));
        for src in [
            include_str!("summary.rs"),
            include_str!("phase.rs"),
            include_str!("pr.rs"),
            include_str!("../../nekko-js/src/lib.rs"),
        ] {
            h.update((src.len() as u64).to_le_bytes());
            h.update(src);
        }
        h.finalize().iter().map(|b| format!("{b:02x}")).collect()
    })
}

/// One chat file as the index last saw it.
#[derive(Serialize, Deserialize)]
pub struct Saved {
    /// mtime, nanoseconds since the Unix epoch.
    pub mtime: u64,
    pub size: u64,
    pub summary: Option<Value>,
}

#[derive(Serialize, Deserialize)]
struct File {
    fingerprint: String,
    /// By file name inside the chats folder.
    entries: BTreeMap<String, Saved>,
}

pub fn mtime_ns(t: SystemTime) -> u64 {
    t.duration_since(SystemTime::UNIX_EPOCH).map_or(0, |d| d.as_nanos() as u64)
}

pub fn from_ns(ns: u64) -> SystemTime {
    SystemTime::UNIX_EPOCH + Duration::from_nanos(ns)
}

/// The saved entries, by full path; empty when there is no usable index.
pub fn load(dir: &Path) -> BTreeMap<PathBuf, Saved> {
    let Ok(bytes) = std::fs::read(path(dir)) else { return BTreeMap::new() };
    match serde_json::from_slice::<File>(&bytes) {
        Ok(f) if f.fingerprint == fingerprint() => f
            .entries
            .into_iter()
            // A name that is not a plain file name in this folder is not ours.
            .filter(|(name, _)| Path::new(name).file_name().is_some_and(|n| n == name.as_str()))
            .map(|(name, e)| (dir.join(name), e))
            .collect(),
        _ => BTreeMap::new(),
    }
}

/// The index as bytes to save, from `(file name, mtime, size, summary)`.
pub fn encode<'a>(entries: impl Iterator<Item = (String, SystemTime, u64, Option<&'a Value>)>) -> Vec<u8> {
    #[derive(Serialize)]
    struct Out<'a> {
        mtime: u64,
        size: u64,
        summary: Option<&'a Value>,
    }
    #[derive(Serialize)]
    struct OutFile<'a> {
        fingerprint: &'a str,
        entries: BTreeMap<String, Out<'a>>,
    }
    let entries =
        entries.map(|(name, mtime, size, summary)| (name, Out { mtime: mtime_ns(mtime), size, summary })).collect();
    serde_json::to_vec(&OutFile { fingerprint: fingerprint(), entries }).unwrap_or_default()
}

/// Write the index (to a temporary name, then renamed into place). A failure
/// only costs the next launch a full read.
pub fn save(dir: &Path, bytes: &[u8]) {
    if bytes.is_empty() || !dir.is_dir() {
        return;
    }
    let file = path(dir);
    let written = file
        .parent()
        .map_or(Ok(()), std::fs::create_dir_all)
        .and_then(|()| crate::write::write_atomic_bytes(&file, bytes));
    if let Err(e) = written {
        eprintln!("nekko-store: could not save the chat list index: {e}");
    }
}
