//! Session storage for the engine daemon, ported from
//! `packages/host/src/sessions.ts`.
//!
//! Chats live one JSON file each in `<data>/sessions/<id>.json`. The daemon
//! is their only writer: the UI's own writes (`write.rs`) and a running
//! turn's checkpoints (`save_turn`) both go through this store, which
//! serializes the writes to each chat (one lock per chat; clearing or purging
//! many chats takes them all).
//!
//! Every file is written to a temp name and renamed into place, so a reader
//! never sees half a file.

pub mod blobs;
pub mod client_ids;
mod composer_draft;
pub mod finder;
pub mod meta;
mod meta_event;
mod phase;
pub mod pr;
mod reply_review;
mod review;
mod saved_index;
mod summary;
mod write;
pub use review::ReviewScope;

pub use meta::Meta;

pub use phase::loop_phase;
use summary::REPLY_FOLLOW_UPS;
pub use summary::summarize;
/// The chat list's saved index, a file in the data folder (saved_index.rs).
pub const CHAT_LIST_INDEX: &str = saved_index::FILE;
pub use write::{IMPORTED_READ_ONLY, ImportUndo, MOVE_DROPS, STARTER_MODES, execution_mode};

use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant, SystemTime};

/// How long the in-memory chat list is trusted before every chat file is
/// looked at again, for a file changed by something other than the daemon
/// (a sync tool, a person with an editor). The daemon's own writes, deletes
/// and renames never wait for it: they mark their chat to be read again.
pub const RESCAN_EVERY: Duration = Duration::from_secs(30);

/// `root` first, then every chat below it by `parentSessionId`, at any depth.
pub fn chat_and_descendants(root: &str, chats: &[Value]) -> Vec<String> {
    let mut children: HashMap<&str, Vec<&str>> = HashMap::new();
    for chat in chats {
        if let (Some(parent), Some(id)) =
            (chat.get("parentSessionId").and_then(Value::as_str), chat.get("id").and_then(Value::as_str))
        {
            children.entry(parent).or_default().push(id);
        }
    }
    let mut ids = vec![root.to_string()];
    let mut seen: HashSet<String> = ids.iter().cloned().collect();
    let mut next = 0;
    while next < ids.len() {
        let below = children.get(ids[next].as_str()).cloned().unwrap_or_default();
        for id in below {
            if seen.insert(id.to_string()) {
                ids.push(id.to_string());
            }
        }
        next += 1;
    }
    ids
}

/// One chat file as the list last saw it.
struct Entry {
    mtime: SystemTime,
    size: u64,
    /// `None` for a file that is not a chat (half written, or not JSON): it is
    /// not read again until its mtime or size changes. Includes desktop-only preview text.
    summary: Option<Value>,
}

/// The chat list, kept between calls: each chat's summary valid while the file
/// stands as it did, the same rule `listSessionSummaries` uses.
#[derive(Default)]
struct Index {
    /// By path, so the list comes out in the same order every time.
    entries: BTreeMap<PathBuf, Entry>,
    /// Files this store wrote, deleted or renamed since the last look.
    dirty: HashSet<PathBuf>,
    /// When every file was last looked at (`None`: never).
    scanned: Option<Instant>,
    /// The summary of a chat with a deferred save, made from its memory:
    /// `(save generation, disk mtime, disk size)` it was made for, and it.
    overlays: HashMap<String, ((u64, SystemTime, u64), Value)>,
    /// The saved index ([`saved_index`]) has been read in (or found missing).
    loaded: bool,
    /// It held entries: this launch starts from what the last one saved.
    saved: bool,
    /// Entries changed since the index was last saved.
    unsaved: bool,
    /// When the index was last saved by this run.
    saved_at: Option<Instant>,
}

/// How often, at most, the index is saved while chats keep changing. A launch
/// after a save this old re-reads only the chats changed since, so a longer
/// gap only costs those reads.
const SAVE_EVERY: Duration = Duration::from_secs(60);

/// A running turn's chat held for a later save.
struct Deferred {
    session: Arc<Mutex<Value>>,
    /// Counts the holds: a new one makes the in-memory chat newer.
    generation: u64,
    /// When it was last held (ms), the `updatedAt` its summary shows meanwhile.
    held_at: f64,
}

pub struct SessionStore {
    dir: PathBuf,
    /// The chat list, see [`Index`].
    index: Mutex<Index>,
    reviews: Mutex<Option<reply_review::Reviews>>,
    rescan: Duration,
    /// Held for reading across each read-modify-write of one chat (with
    /// that chat's own lock), and for writing by the writes that walk every
    /// chat (clearing, purging).
    all: RwLock<()>,
    /// One lock per chat a write is in progress on, so a long save of one
    /// chat never holds up another's. Dropped when nobody holds it.
    chats: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    /// Running turns' chats whose newest state is in memory but not yet on
    /// disk ([`defer_turn_save`](Self::defer_turn_save)). Every read and
    /// every write of a chat here writes its pending save first, so nothing
    /// ever reads a chat older than the turn has made it.
    deferred: Mutex<HashMap<String, Deferred>>,
    /// Incognito chats' transcripts, which are never written (#4767): the
    /// chat of each one's latest turn, kept after the turn ends until the
    /// engine stops, the chat is deleted or Incognito is turned off. Reads of
    /// the chat take their `messages` from here.
    incognito: Mutex<HashMap<String, Arc<Mutex<Value>>>>,
    holds: std::sync::atomic::AtomicU64,
    /// Each chat's finder view, valid while its file stands as it did ([`finder`]).
    finder: Mutex<finder::ViewCache>,
    /// The small fields a `session_meta` event carries, as of each chat's last
    /// write here ([`meta_event`]).
    meta_fields: Mutex<HashMap<String, Value>>,
    /// A local archive/restore was saved (including its descendants). Remote merges do not notify.
    archive_notifier: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
}

/// Session ids are `s_<time>_<random>` (base36 and base64url). Anything else
/// is refused rather than joined into a path.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn strip_reply_follow_ups(row: &mut Value) {
    if let Some(fields) = row.as_object_mut() {
        fields.shift_remove(REPLY_FOLLOW_UPS);
    }
}

fn updated_at(v: &Value) -> f64 {
    v.get("updatedAt").and_then(Value::as_f64).unwrap_or(f64::NAN)
}

/// Newest first, as `b.updatedAt - a.updatedAt` sorts: a missing value
/// compares equal, and the sort is stable.
fn newest_first(list: &mut [Value]) {
    list.sort_by(|a, b| updated_at(b).partial_cmp(&updated_at(a)).unwrap_or(std::cmp::Ordering::Equal));
}

impl Index {
    /// Bring the list up to date: every file looked at when it is due (or
    /// never was), and always the files this store wrote since.
    fn sync(&mut self, dir: &Path, rescan: Duration) {
        self.load_saved(dir);
        if self.scanned.is_none_or(|at| at.elapsed() >= rescan) {
            self.scan(dir);
            return;
        }
        for path in std::mem::take(&mut self.dirty) {
            self.refresh(&path, true);
        }
    }

    /// What the last run saved ([`saved_index`]), once: a scan then reads only
    /// the files changed since. Whether there was a usable saved index.
    fn load_saved(&mut self, dir: &Path) -> bool {
        if !self.loaded {
            self.loaded = true;
            for (path, e) in saved_index::load(dir) {
                self.saved = true;
                self.entries.entry(path).or_insert(Entry {
                    mtime: saved_index::from_ns(e.mtime),
                    size: e.size,
                    summary: e.summary,
                });
            }
        }
        self.saved
    }

    /// Look at every chat file: read the ones that changed, forget the ones gone.
    fn scan(&mut self, dir: &Path) {
        self.dirty.clear();
        let found = files(dir);
        let present: HashSet<&PathBuf> = found.iter().map(|(p, _)| p).collect();
        let before = self.entries.len();
        self.entries.retain(|k, _| present.contains(k));
        self.unsaved |= self.entries.len() != before;
        for (path, meta) in &found {
            self.load(path, meta, false);
        }
        self.scanned = Some(Instant::now());
    }

    /// Look at one file. `force` reads it even if its mtime and size are as before.
    fn refresh(&mut self, path: &Path, force: bool) {
        match std::fs::metadata(path) {
            Ok(meta) if meta.is_file() => self.load(path, &meta, force),
            _ => {
                self.unsaved |= self.entries.remove(path).is_some();
            }
        }
        self.dirty.remove(path);
    }

    /// The index to save, when it changed and the last save is old enough
    /// (`now` saves regardless of age). Encoded under the lock, written after.
    fn take_save(&mut self, dir: &Path, now: bool) -> Option<Vec<u8>> {
        if !self.unsaved || (!now && self.saved_at.is_some_and(|at| at.elapsed() < SAVE_EVERY)) {
            return None;
        }
        self.unsaved = false;
        self.saved_at = Some(Instant::now());
        let entries = self
            .entries
            .iter()
            .filter(|(p, _)| p.parent() == Some(dir))
            .filter_map(|(p, e)| Some((p.file_name()?.to_str()?.to_string(), e.mtime, e.size, e.summary.as_ref())));
        Some(saved_index::encode(entries))
    }

    fn load(&mut self, path: &Path, meta: &std::fs::Metadata, force: bool) {
        let (mtime, size) = (meta.modified().unwrap_or(SystemTime::UNIX_EPOCH), meta.len());
        if !force && self.entries.get(path).is_some_and(|e| e.mtime == mtime && e.size == size) {
            return;
        }
        // Pictures are only counted here: never read back from their files.
        let summary = std::fs::read(path)
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .as_ref()
            .and_then(summary::summarize_with_reply_follow_ups);
        self.entries.insert(path.to_path_buf(), Entry { mtime, size, summary });
        self.unsaved = true;
    }
}

/// Every chat file in `dir`, with its metadata (one `stat` each, following
/// links as `is_file` does).
fn files(dir: &Path) -> Vec<(PathBuf, std::fs::Metadata)> {
    let Ok(rd) = std::fs::read_dir(dir) else { return Vec::new() };
    rd.filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .filter_map(|p| {
            let meta = std::fs::metadata(&p).ok()?;
            meta.is_file().then_some((p, meta))
        })
        .collect()
}

impl SessionStore {
    pub fn new(data_dir: impl AsRef<Path>) -> Self {
        Self {
            dir: data_dir.as_ref().join("sessions"),
            index: Mutex::new(Index::default()),
            reviews: Mutex::default(),
            rescan: RESCAN_EVERY,
            holds: std::sync::atomic::AtomicU64::new(0),
            meta_fields: Mutex::new(HashMap::new()),
            archive_notifier: Mutex::new(None),
            all: RwLock::new(()),
            chats: Mutex::new(HashMap::new()),
            deferred: Mutex::new(HashMap::new()),
            incognito: Mutex::new(HashMap::new()),
            finder: Mutex::new(finder::ViewCache::default()),
        }
    }

    /// Called once after a local archive/restore and its cascade, so the host can sync it promptly.
    pub fn set_archive_notifier(&self, notify: impl Fn() + Send + Sync + 'static) {
        *self.archive_notifier.lock().unwrap_or_else(|e| e.into_inner()) = Some(Arc::new(notify));
    }

    /// Look at every chat file again after `every` instead of [`RESCAN_EVERY`].
    pub fn with_rescan_every(mut self, every: Duration) -> Self {
        self.rescan = every;
        self
    }

    /// Chat `id`'s file was written, deleted or renamed here: read it again
    /// at the next listing.
    pub(crate) fn touched(&self, id: &str) {
        let path = self.dir.join(format!("{id}.json"));
        self.index.lock().unwrap_or_else(|e| e.into_inner()).dirty.insert(path);
    }

    /// Run `f` with chat `id`'s writes held: no other write to that chat, and
    /// no clear or purge, lands meanwhile. Not reentrant.
    pub(crate) fn with_chat<R>(&self, id: &str, f: impl FnOnce() -> R) -> R {
        // Before any lock is taken: a pending turn save lands first, and a
        // flush (which writes under this same chat lock) never runs inside it.
        let _ = self.flush(id);
        let _all = self.all.read().unwrap_or_else(|e| e.into_inner());
        let lock = self.chats.lock().unwrap_or_else(|e| e.into_inner()).entry(id.to_string()).or_default().clone();
        let out = {
            let _chat = lock.lock().unwrap_or_else(|e| e.into_inner());
            f()
        };
        let mut chats = self.chats.lock().unwrap_or_else(|e| e.into_inner());
        // The map and this call hold it: nobody else waits on it.
        if Arc::strong_count(&lock) == 2 {
            chats.remove(id);
        }
        out
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// A picture kept beside the chats (`<sha256>.<ext>`, see blobs.rs) is here.
    pub fn has_blob(&self, name: &str) -> bool {
        blobs::valid_name(name) && blobs::dir(&self.dir).join(name).is_file()
    }

    /// A picture's bytes, by its blob name.
    pub fn blob(&self, name: &str) -> Option<Vec<u8>> {
        if !blobs::valid_name(name) {
            return None;
        }
        std::fs::read(blobs::dir(&self.dir).join(name)).ok()
    }

    /// A picture as a data URL, by its blob name (or the `nekko-blob:<name>`
    /// reference holding it); `None` for a name this store never writes or a
    /// file that is not there.
    pub fn blob_data_url(&self, name: &str) -> Option<String> {
        let name = name.strip_prefix(blobs::REF).unwrap_or(name);
        blobs::load(&blobs::dir(&self.dir), &format!("{}{name}", blobs::REF))
    }

    /// Move the pictures of a live `tool_result` event (`result.images`, data
    /// URLs of 4 KB or more) beside the chats and leave `nekko-blob:<name>`
    /// references in the event, so the frame the hub keeps and sends every
    /// socket is a few hundred bytes, not megabytes. The chat read back through
    /// the store has the pictures as data URLs as ever. Returns how many moved.
    pub fn shed_event_images(&self, images: &mut [Value]) -> usize {
        let dir = blobs::dir(&self.dir);
        let mut moved = 0;
        for image in images {
            if let Some(url) = image.as_str()
                && url.starts_with("data:")
                && let Some(reference) = blobs::store_inline(&dir, url)
            {
                *image = Value::String(reference);
                moved += 1;
            }
        }
        moved
    }

    /// Keep a picture beside the chats, as a chat's `nekko-blob:<name>` will look for it. Refused
    /// unless the bytes hash to the name, so nothing else can be written there under it.
    pub fn put_blob(&self, name: &str, bytes: &[u8]) -> Result<(), String> {
        if !blobs::matches(name, bytes) {
            return Err("a picture that is not what its name says".into());
        }
        let dir = blobs::dir(&self.dir);
        let path = dir.join(name);
        if path.is_file() {
            return Ok(());
        }
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        write::write_atomic_bytes(&path, bytes).map_err(|e| e.to_string())
    }

    fn files(&self) -> Vec<(PathBuf, std::fs::Metadata)> {
        files(&self.dir)
    }

    /// A chat file, with the pictures kept beside it put back (blobs.rs).
    fn read(path: &Path) -> Option<Value> {
        Self::read_as(path, true)
    }

    /// A chat file; `restore` puts the pictures back as data URLs, otherwise
    /// they stay the `nekko-blob:` references the file holds.
    fn read_as(path: &Path, restore: bool) -> Option<Value> {
        let bytes = std::fs::read(path).ok()?;
        let mut chat: Value = serde_json::from_slice(&bytes).ok()?;
        if restore
            && memchr::memmem::find(&bytes, blobs::REF.as_bytes()).is_some()
            && let Some(dir) = path.parent()
        {
            blobs::restore(&mut chat, &blobs::dir(dir));
        }
        // A chat saved while work modes existed: its mode becomes its skills (nekko-js `work_modes`).
        nekko_js::work_modes::migrate_session(&mut chat);
        Some(chat)
    }

    /// Remove the picture files no chat refers to any more and that are
    /// older than `min_age` (younger ones may belong to a save in flight).
    /// Returns how many were removed.
    pub fn gc_blobs(&self, min_age: std::time::Duration) -> usize {
        let blob_dir = blobs::dir(&self.dir);
        let Ok(entries) = std::fs::read_dir(&blob_dir) else { return 0 };
        self.flush_all();
        let mut used = HashSet::new();
        for (path, _) in self.files() {
            if let Ok(bytes) = std::fs::read(&path) {
                blobs::references(&bytes, &mut used);
            }
        }
        let mut removed = 0;
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if !blobs::valid_name(&name) || used.contains(&name) {
                continue;
            }
            let old = entry.metadata().ok().and_then(|m| m.modified().ok()).and_then(|t| t.elapsed().ok());
            if old.is_some_and(|age| age >= min_age) && std::fs::remove_file(entry.path()).is_ok() {
                removed += 1;
            }
        }
        removed
    }

    /// Hold a running turn's save of `session` (with `messages` as its
    /// transcript, moved in now) until [`flush`](Self::flush). A turn
    /// checkpoints on every step and tool result, and each save rewrites the
    /// whole chat file (megabytes in a long chat); deferred, the saves within
    /// a short window become one. Anything that reads or writes the chat here
    /// writes it first.
    pub fn defer_turn_save(&self, session: &Arc<Mutex<Value>>, messages: Option<Vec<Value>>) {
        let id = {
            let mut s = session.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(m) = messages
                && let Some(obj) = s.as_object_mut()
            {
                obj.insert("messages".into(), Value::Array(m));
            }
            s.get("id").and_then(Value::as_str).unwrap_or_default().to_string()
        };
        if valid_id(&id) {
            let generation = self.holds.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
            let held = Deferred { session: session.clone(), generation, held_at: nekko_js::now_ms() as f64 };
            self.deferred.lock().unwrap_or_else(|e| e.into_inner()).insert(id, held);
        }
    }

    /// Write chat `id`'s deferred turn save, if it has one.
    pub fn flush(&self, id: &str) -> Result<(), String> {
        let pending = self.deferred.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
        match pending {
            Some(held) => self.save_turn_shared(&held.session, None),
            None => Ok(()),
        }
    }

    /// Write every deferred turn save (before a full listing, and at shutdown).
    pub fn flush_all(&self) {
        let ids: Vec<String> = self.deferred.lock().unwrap_or_else(|e| e.into_inner()).keys().cloned().collect();
        for id in ids {
            if let Err(e) = self.flush(&id) {
                eprintln!("nekko-store: could not save chat {id}: {e}");
            }
        }
    }

    /// Drop chat `id`'s deferred turn save, for a caller about to save the
    /// same chat with a newer transcript.
    pub fn discard_deferred(&self, id: &str) {
        self.deferred.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
    }

    /// Whether chat `id` has a deferred turn save waiting.
    pub fn has_deferred(&self, id: &str) -> bool {
        self.deferred.lock().unwrap_or_else(|e| e.into_inner()).contains_key(id)
    }

    /// Hold an incognito chat's transcript in memory, never written: from now
    /// on every read of the chat takes its `messages` from `session` (a
    /// running turn's chat, so each checkpoint shows at once). #4767: before,
    /// nothing kept it, so a window reloading the chat and the next turn both
    /// found only the file, which never had it.
    pub fn hold_incognito(&self, session: &Arc<Mutex<Value>>) {
        let id = session
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        if valid_id(&id) {
            self.incognito.lock().unwrap_or_else(|e| e.into_inner()).insert(id, session.clone());
        }
    }

    /// The transcript held for incognito chat `id`, if there is one.
    pub fn held_transcript(&self, id: &str) -> Option<Value> {
        let held = self.incognito.lock().unwrap_or_else(|e| e.into_inner()).get(id).cloned()?;
        held.lock().unwrap_or_else(|e| e.into_inner()).get("messages").cloned()
    }

    /// Receipt checks need neither message bodies nor their picture blobs.
    pub fn photo_receipt_ids(&self, id: &str) -> Option<Value> {
        let held = self.incognito.lock().unwrap_or_else(|e| e.into_inner()).get(id).cloned();
        if let Some(session) = held
            && let Some(ids) = session.lock().unwrap_or_else(|e| e.into_inner()).get("clientMessageIds")
        {
            return Some(ids.clone());
        }
        self.meta(id)?.fields.remove("clientMessageIds")
    }

    /// Release the held transcript and its admission receipts together.
    pub(crate) fn release_incognito(&self, id: &str) -> Option<(Value, Option<Value>)> {
        let held = self.incognito.lock().unwrap_or_else(|e| e.into_inner()).remove(id)?;
        let held = held.lock().unwrap_or_else(|e| e.into_inner());
        Some((held.get("messages")?.clone(), held.get("clientMessageIds").cloned()))
    }

    /// A chat read from its file, with the transcript held for it in place of the file's.
    fn with_held(&self, id: &str, mut chat: Value) -> Value {
        // Snapshot receipts with their prompts, without holding the registry lock.
        let held = self.incognito.lock().unwrap_or_else(|e| e.into_inner()).get(id).cloned();
        if let (Some(held), Some(obj)) = (held, chat.as_object_mut()) {
            let held = held.lock().unwrap_or_else(|e| e.into_inner());
            for key in ["messages", "clientMessageIds"] {
                if let Some(value) = held.get(key) {
                    obj.insert(key.into(), value.clone());
                }
            }
        }
        chat
    }

    /// `getSession`: the whole chat, or `None` when there is no such (readable) chat.
    /// An incognito chat's transcript is the one held in memory ([`hold_incognito`](Self::hold_incognito)).
    pub fn get(&self, id: &str) -> Option<Value> {
        let _ = self.flush(id);
        self.get_raw(id).map(|chat| self.with_held(id, chat))
    }

    /// [`get`](Self::get) with the chat's pictures left as the `nekko-blob:<name>`
    /// references the file holds (a picture under 4 KB, or one that would not
    /// move, is still inline). The window opts into this for `session:get`:
    /// it fetches each picture it draws with [`blob_data_url`](Self::blob_data_url).
    /// Nothing that sends the chat to a model, exports, syncs or forwards it
    /// may use this: they want [`get`](Self::get).
    pub fn get_refs(&self, id: &str) -> Option<Value> {
        let _ = self.flush(id);
        if !valid_id(id) {
            return None;
        }
        Self::read_as(&self.dir.join(format!("{id}.json")), false).map(|chat| self.with_held(id, chat))
    }

    /// Preserve the pre-Incognito transcript and receipts together on disk.
    pub(crate) fn file_transcript(&self, id: &str) -> (Vec<Value>, Option<Value>) {
        if valid_id(id)
            && let Some(Value::Object(mut chat)) = Self::read_as(&self.dir.join(format!("{id}.json")), false)
        {
            let messages = match chat.remove("messages") {
                Some(Value::Array(messages)) => messages,
                _ => Vec::new(),
            };
            return (messages, chat.remove("clientMessageIds"));
        }
        (Vec::new(), None)
    }

    /// [`get`](Self::get) as the file stands, for a caller already inside the chat's lock.
    pub(crate) fn get_raw(&self, id: &str) -> Option<Value> {
        if !valid_id(id) {
            return None;
        }
        Self::read(&self.dir.join(format!("{id}.json")))
    }

    /// A chat's searchable text only (see [`finder`]): user and assistant
    /// messages without pictures, reasoning or tool output, and the file-naming
    /// arguments of its tool calls. Kept per chat while the file's mtime and
    /// size are unchanged, so asking again reads no file. `None` for no such
    /// chat, or one the finder cannot read.
    pub fn finder_text(&self, id: &str) -> Option<Arc<Value>> {
        if !valid_id(id) {
            return None;
        }
        let _ = self.flush(id);
        let path = self.dir.join(format!("{id}.json"));
        let lock = || self.finder.lock().unwrap_or_else(|e| e.into_inner());
        let Some(meta) = std::fs::metadata(&path).ok().filter(|m| m.is_file()) else {
            lock().forget(id);
            return None;
        };
        let stamp = (meta.modified().unwrap_or(SystemTime::UNIX_EPOCH), meta.len());
        if let Some(hit) = lock().get(id, stamp) {
            return Some(hit);
        }
        let view = Arc::new(finder::text_view(&std::fs::read(&path).ok()?)?);
        lock().put(id, stamp, view.clone());
        Some(view)
    }

    /// A chat without its transcript (see [`meta`]), or `None` when there is
    /// no such (readable) chat. Much cheaper than [`get`](Self::get) for a
    /// long chat.
    pub fn meta(&self, id: &str) -> Option<Meta> {
        let _ = self.flush(id);
        self.meta_raw(id)
    }

    /// [`meta`](Self::meta) as the file stands, for a caller already inside the chat's lock.
    pub(crate) fn meta_raw(&self, id: &str) -> Option<Meta> {
        if !valid_id(id) {
            return None;
        }
        meta::parse(&std::fs::read(self.dir.join(format!("{id}.json"))).ok()?).map(Self::migrated)
    }

    /// A chat saved while work modes existed reads the same here as in [`read_as`](Self::read_as):
    /// its mode becomes its skills, so a save that takes `approachSkills` from disk keeps them.
    fn migrated(mut meta: Meta) -> Meta {
        nekko_js::work_modes::migrate_options(&mut meta.fields);
        meta
    }

    /// `listSessions`: every chat with its transcript, newest first.
    pub fn list(&self) -> Vec<Value> {
        self.flush_all();
        let mut all: Vec<Value> = self.files().iter().filter_map(|(p, _)| Self::read(p)).collect();
        newest_first(&mut all);
        all
    }

    /// Every chat without its transcript, newest first.
    pub fn list_meta(&self) -> Vec<Value> {
        self.flush_all();
        self.list_meta_raw()
    }

    /// [`list_meta`](Self::list_meta) as the files stand, for a caller holding every chat's lock.
    pub(crate) fn list_meta_raw(&self) -> Vec<Value> {
        let mut all: Vec<Value> = self
            .files()
            .iter()
            .filter_map(|(p, _)| meta::parse(&std::fs::read(p).ok()?))
            .map(|m| Self::migrated(m).into_value())
            .collect();
        newest_first(&mut all);
        all
    }

    /// [`list`](Self::list), but only the chats whose file contains `needle`
    /// anywhere: the rest are searched as bytes and never parsed. A chat that
    /// has the key `"activeRun"`, say, has to contain that text.
    pub fn list_containing(&self, needle: &str) -> Vec<Value> {
        self.flush_all();
        let finder = memchr::memmem::Finder::new(needle.as_bytes());
        let mut all: Vec<Value> = self
            .files()
            .iter()
            .filter_map(|(p, _)| {
                let bytes = std::fs::read(p).ok()?;
                finder.find(&bytes)?;
                serde_json::from_slice(&bytes).ok()
            })
            .collect();
        newest_first(&mut all);
        all
    }

    /// `listSessionSummaries`: every chat without its transcript, newest
    /// first. Reads no chat file that has not changed, and does not write the
    /// deferred turn saves: a running chat's summary is made from its memory
    /// instead (what its save would have written), so a listing after every
    /// event no longer defeats the save debounce.
    ///
    /// The file list is kept: a call looks at no file but the ones this store
    /// wrote since the last, and at every file again once per
    /// [`RESCAN_EVERY`], for a chat changed from outside.
    pub fn summaries(&self) -> Vec<Value> {
        self.list_summaries(false)
    }

    /// The desktop's opt-in list, including cached final-reply excerpts.
    pub fn summaries_with_reply_follow_ups(&self) -> Vec<Value> {
        self.list_summaries(true)
    }

    fn list_summaries(&self, include_reply_follow_ups: bool) -> Vec<Value> {
        let mut index = self.index.lock().unwrap_or_else(|e| e.into_inner());
        index.sync(&self.dir, self.rescan);
        let overlays = self.overlays(&mut index);
        let mut out: Vec<Value> =
            index.entries.iter().filter_map(|(path, e)| overlays.get(path).or(e.summary.as_ref()).cloned()).collect();
        let listed: HashSet<&PathBuf> = index.entries.keys().collect();
        // A chat held before its file was ever listed.
        out.extend(overlays.iter().filter(|(p, _)| !listed.contains(p)).map(|(_, v)| v.clone()));
        let save = index.take_save(&self.dir, false);
        drop(index);
        if let Some(bytes) = save {
            saved_index::save(&self.dir, &bytes);
        }
        if !include_reply_follow_ups {
            out.iter_mut().for_each(strip_reply_follow_ups);
        }
        newest_first(&mut out);
        // After the cache, which keeps each chat's own PRs: a chat also lists its sub-agents'.
        pr::roll_up_child_pr_urls(&mut out);
        out
    }

    /// One chat's summary, as [`summaries`](Self::summaries) lists it (its
    /// sub-agents' PRs included), without looking at any other chat file: only
    /// this file is checked, the rest of the list is as it was kept. `None`
    /// when there is no such (readable) chat.
    pub fn summary(&self, id: &str) -> Option<Value> {
        if !valid_id(id) {
            return None;
        }
        let path = self.dir.join(format!("{id}.json"));
        let mut index = self.index.lock().unwrap_or_else(|e| e.into_inner());
        if index.scanned.is_none() {
            index.sync(&self.dir, self.rescan);
        }
        index.refresh(&path, false);
        let overlays = self.overlays(&mut index);
        let mut own = overlays.get(&path).or(index.entries.get(&path).and_then(|e| e.summary.as_ref())).cloned()?;
        let below = {
            let all: Vec<&Value> =
                index.entries.iter().filter_map(|(p, e)| overlays.get(p).or(e.summary.as_ref())).collect();
            pr::child_pr_urls(id, &all)
        };
        let save = index.take_save(&self.dir, false);
        drop(index);
        if let Some(bytes) = save {
            saved_index::save(&self.dir, &bytes);
        }
        if !below.is_empty() {
            let mut urls: Vec<String> =
                serde_json::from_value(own.get("prUrls").cloned().unwrap_or_default()).unwrap_or_default();
            for u in below {
                if !urls.contains(&u) {
                    urls.push(u);
                }
            }
            own["prUrls"] = urls.into();
        }
        strip_reply_follow_ups(&mut own);
        Some(own)
    }

    /// The chats whose top-level `key` is truthy, newest first, each as its
    /// top-level fields (its summary; the whole chat for a file the index holds
    /// no summary for), found from the chat list's index: a launch reads only
    /// the chat files changed since the index was saved, plus those few files,
    /// to check them. Replaces [`list_containing`](Self::list_containing) at
    /// launch, which read every chat file before the daemon could answer (#4132).
    ///
    /// With no saved index yet (a first launch, or a build whose summaries
    /// differ), building one would summarize every chat, several times slower
    /// than searching the files' bytes: then it searches them as before, and
    /// the index is built by the first listing instead.
    pub fn with_field(&self, key: &str) -> Vec<Value> {
        if key == REPLY_FOLLOW_UPS {
            return Vec::new();
        }
        let mut index = self.index.lock().unwrap_or_else(|e| e.into_inner());
        if !index.load_saved(&self.dir) && index.scanned.is_none() {
            drop(index);
            let mut found = self.list_containing(&format!("\"{key}\""));
            found.retain(|chat| nekko_js::truthy(chat.get(key)));
            found.iter_mut().for_each(strip_reply_follow_ups);
            return found;
        }
        drop(index);
        self.flush_all();
        let mut index = self.index.lock().unwrap_or_else(|e| e.into_inner());
        index.sync(&self.dir, self.rescan);
        let unsummarized: Vec<PathBuf> =
            index.entries.iter().filter(|(_, e)| e.summary.is_none()).map(|(p, _)| p.clone()).collect();
        let mut hits: Vec<Value> = index
            .entries
            .values()
            .filter_map(|e| e.summary.as_ref())
            .filter(|s| nekko_js::truthy(s.get(key)))
            .cloned()
            .collect();
        let save = index.take_save(&self.dir, false);
        drop(index);
        if let Some(bytes) = save {
            saved_index::save(&self.dir, &bytes);
        }
        let needle = format!("\"{key}\"");
        let finder = memchr::memmem::Finder::new(needle.as_bytes());
        hits.extend(unsummarized.iter().filter_map(|p| {
            let bytes = std::fs::read(p).ok()?;
            finder.find(&bytes)?;
            let chat: Value = serde_json::from_slice(&bytes).ok()?;
            nekko_js::truthy(chat.get(key)).then_some(chat)
        }));
        newest_first(&mut hits);
        hits.iter_mut().for_each(strip_reply_follow_ups);
        hits
    }

    /// Save the chat list's index now if it changed since its last save (at shutdown).
    pub fn save_index(&self) {
        let save = self.index.lock().unwrap_or_else(|e| e.into_inner()).take_save(&self.dir, true);
        if let Some(bytes) = save {
            saved_index::save(&self.dir, &bytes);
        }
    }

    /// The summaries of the chats with a deferred save, made from what they
    /// hold in memory, by file. What a flush would have written: the
    /// fields the user changed (on disk) stay, `updatedAt` is when it was held.
    fn overlays(&self, index: &mut Index) -> HashMap<PathBuf, Value> {
        let held: Vec<(String, Arc<Mutex<Value>>, u64, f64)> = self
            .deferred
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .map(|(id, d)| (id.clone(), d.session.clone(), d.generation, d.held_at))
            .collect();
        index.overlays.retain(|id, _| held.iter().any(|h| &h.0 == id));
        let mut out = HashMap::new();
        for (id, session, generation, held_at) in held {
            let path = self.dir.join(format!("{id}.json"));
            let disk = index.entries.get(&path);
            let key = (generation, disk.map_or(SystemTime::UNIX_EPOCH, |e| e.mtime), disk.map_or(0, |e| e.size));
            if let Some((made_for, v)) = index.overlays.get(&id)
                && *made_for == key
            {
                out.insert(path, v.clone());
                continue;
            }
            let session = session.lock().unwrap_or_else(|e| e.into_inner());
            let Some(mut v) = summarize(&session) else { continue };
            if let Some(disk) = disk.and_then(|e| e.summary.as_ref()) {
                write::keep_user_fields(&mut v, disk);
            }
            summary::add_reply_follow_ups(&mut v, &session);
            let newest = updated_at(&v).max(held_at);
            v["updatedAt"] = json!(newest);
            index.overlays.insert(id, (key, v.clone()));
            out.insert(path, v);
        }
        out
    }

    /// `sessionImages` (image-chat.ts): the newest `limit` generated pictures, newest last.
    pub fn images(&self, id: &str, limit: f64) -> Vec<Value> {
        let Some(s) = self.get(id) else { return Vec::new() };
        let cap = if limit.is_finite() { (limit.floor() as i64).clamp(1, 12) as usize } else { 1 };
        let mut out = Vec::new();
        for m in s.get("messages").and_then(Value::as_array).into_iter().flatten().rev() {
            if out.len() >= cap {
                break;
            }
            let generated = m.get("generated").is_some_and(|g| !g.is_null() && g != &Value::Bool(false));
            let first = m.get("images").and_then(Value::as_array).and_then(|a| a.first());
            if m.get("role").and_then(Value::as_str) == Some("assistant")
                && generated
                && let Some(src) = first
            {
                out.push(json!({ "messageId": m.get("id").cloned().unwrap_or(Value::Null), "src": src }));
            }
        }
        out.reverse();
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (SessionStore, PathBuf) {
        let dir = std::env::temp_dir().join(format!("nekko-store-{}-{}", std::process::id(), rand_suffix()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        (SessionStore::new(&dir), dir)
    }

    /// Unique per test: tests run in parallel, and on Windows two of them can
    /// read the same clock tick, share a folder, and delete it under each other.
    fn rand_suffix() -> String {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        format!("{n}-{}", SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_nanos())
    }

    #[test]
    fn reply_review_migrates_and_survives_reopening_without_touching_chat_order() {
        use serde_json::json;
        let (s, dir) = store();
        let save = |id: &str| {
            let chat = json!({"id":"s_one","updatedAt":250,"messages":[{"role":"assistant","id":id,"createdAt":200,"content":"hi"}]});
            std::fs::write(dir.join("sessions/s_one.json"), chat.to_string()).unwrap();
        };
        save("a");
        let pending = |store: &SessionStore, migration: Value| {
            let mut rows = vec![store.summary("s_one").unwrap()];
            store.annotate_reviews(&mut rows, &migration);
            assert_eq!(rows[0]["updatedAt"], 250);
            rows[0]["latestReply"]["needsReview"].clone()
        };
        assert_eq!(pending(&s, json!({"start":100,"seen":{"s_one":[200,"a"]}})), false);
        save("b_longer");
        let s = SessionStore::new(&dir);
        assert_eq!(pending(&s, json!({"start":300})), true);
        assert!(!s.review_reply("s_one", &json!({"at":200,"id":"a"})).unwrap());
        assert!(s.review_reply("s_one", &json!({"at":200,"id":"b_longer"})).unwrap());
        assert_eq!(pending(&SessionStore::new(&dir), Value::Null), false);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn refuses_ids_that_are_not_ids() {
        let (s, dir) = store();
        std::fs::write(dir.join("secret.json"), "{}").unwrap();
        assert!(s.get("../secret").is_none());
        assert!(!valid_id("a/b") && !valid_id("") && valid_id("s_muoasmpg_wUCI2bj5"));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn lists_newest_first_skips_broken_files_and_refreshes_changed_ones() {
        // Every call looks at every file: the files below are changed from outside.
        let (s, dir) = store();
        let s = s.with_rescan_every(Duration::ZERO);
        let write = |id: &str, updated: u64, text: &str| {
            let v = json!({ "id": id, "title": id, "updatedAt": updated, "messages": [{ "id": "u", "role": "user", "content": text, "createdAt": 1 }] });
            std::fs::write(dir.join("sessions").join(format!("{id}.json")), serde_json::to_vec_pretty(&v).unwrap())
                .unwrap();
        };
        write("s_a", 1, "first");
        write("s_b", 2, "second");
        std::fs::write(dir.join("sessions").join("s_c.json"), "{ half a fi").unwrap();
        std::fs::write(dir.join("sessions").join("s_d.json.123.tmp"), "{}").unwrap();
        let ids: Vec<String> = s.summaries().iter().map(|v| v["id"].as_str().unwrap().to_string()).collect();
        assert_eq!(ids, ["s_b", "s_a"]);
        write("s_a", 3, "changed, and longer");
        let first = &s.summaries()[0];
        assert_eq!(first["id"], "s_a");
        assert_eq!(first["firstUserText"], "changed, and longer");
        assert!(first.get("messages").is_none());
        assert_eq!(s.list().len(), 2);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn the_kept_list_follows_own_writes_at_once_and_outside_changes_on_the_rescan() {
        let (s, dir) = store();
        let id = |v: &Value| v["id"].as_str().unwrap().to_string();
        let a = id(&s.create(None).unwrap());
        assert_eq!(s.summaries().len(), 1);
        // Own writes, deletes and creates show at once.
        let b = id(&s.create(None).unwrap());
        s.set_options(&a, &json!({ "title": "renamed" })).unwrap();
        let listed = s.summaries();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed.iter().find(|v| v["id"] == a.as_str()).unwrap()["title"], "renamed");
        s.delete(&b).unwrap();
        assert_eq!(s.summaries().len(), 1);
        // A file changed from outside is not looked at until the next rescan.
        let outside = dir.join("sessions").join("s_outside.json");
        std::fs::write(&outside, json!({ "id": "s_outside", "updatedAt": 1, "messages": [] }).to_string()).unwrap();
        assert_eq!(s.summaries().len(), 1);
        assert!(s.summary("s_outside").is_some(), "one chat is always checked on its own file");
        let s = s.with_rescan_every(Duration::ZERO);
        assert_eq!(s.summaries().len(), 2);
        std::fs::remove_file(&outside).unwrap();
        assert_eq!(s.summaries().len(), 1);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_single_summary_equals_the_listed_one_and_never_flushes() {
        let (s, dir) = store();
        let write = |id: &str, parent: Option<&str>, updated: u64, url: &str| {
            let mut v = json!({ "id": id, "title": id, "updatedAt": updated, "messages": [
                { "id": "u", "role": "user", "content": "do it", "createdAt": 1 },
                { "id": "a", "role": "assistant", "content": "", "toolCalls": [{ "id": format!("t_{id}"), "name": "PowerShell", "input": { "command": "gh pr create --fill" } }] },
                { "id": "r", "role": "tool", "toolResult": { "toolCallId": format!("t_{id}"), "output": url } },
            ] });
            if let Some(p) = parent {
                v["parentSessionId"] = json!(p);
            }
            std::fs::write(dir.join("sessions").join(format!("{id}.json")), serde_json::to_vec(&v).unwrap()).unwrap();
        };
        let url = |n: u32| format!("https://github.com/o/r/pull/{n}");
        write("s_parent", None, 1, &url(1));
        write("s_child", Some("s_parent"), 2, &url(2));
        write("s_grandchild", Some("s_child"), 3, &url(3));
        write("s_other", None, 4, &url(4));
        let listed = s.summaries();
        for id in ["s_parent", "s_child", "s_grandchild", "s_other"] {
            let want = listed.iter().find(|v| v["id"] == id).unwrap();
            let mut got = s.summary(id).unwrap();
            let sorted = |v: &mut Value| {
                let mut u: Vec<String> = serde_json::from_value(v["prUrls"].clone()).unwrap();
                u.sort();
                v["prUrls"] = json!(u);
            };
            let mut want = want.clone();
            sorted(&mut want);
            sorted(&mut got);
            assert_eq!(&got, &want, "{id}");
        }
        assert_eq!(s.summary("s_parent").unwrap()["prUrls"], json!([url(1), url(3), url(2)]), "newest chat first");
        assert!(s.summary("../s_parent").is_none() && s.summary("s_none").is_none());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_chat_summary_lists_the_prs_its_sub_agent_chats_created() {
        let (s, dir) = store();
        // A Claude Code sub-agent's child chat, as subagents.rs saves it: its own transcript, `parentSessionId` set.
        let write = |id: &str, parent: Option<&str>, updated: u64, url: &str, failed: bool| {
            let mut v = json!({ "id": id, "title": id, "updatedAt": updated, "messages": [
                { "id": "u", "role": "user", "content": "do it", "createdAt": 1 },
                { "id": "a", "role": "assistant", "content": "", "toolCalls": [{ "id": format!("t_{id}"), "name": "PowerShell", "input": { "command": "$u = gh pr create --fill; $u" } }] },
                { "id": "r", "role": "tool", "toolResult": { "toolCallId": format!("t_{id}"), "output": url, "isError": failed } },
            ] });
            if let Some(p) = parent {
                v["parentSessionId"] = json!(p);
            }
            std::fs::write(dir.join("sessions").join(format!("{id}.json")), serde_json::to_vec_pretty(&v).unwrap())
                .unwrap();
        };
        let url = |n: u32| format!("https://github.com/o/r/pull/{n}");
        write("s_parent", None, 1, "no PR here", false);
        write("s_child", Some("s_parent"), 2, &url(2), false);
        write("s_failed", Some("s_parent"), 3, &url(3), true);
        write("s_grandchild", Some("s_child"), 4, &url(4), false);
        // Sub-agents' PRs follow the chat's own in list order (newest chat first); the chip sorts them itself.
        let by_id = |id: &str| {
            let mut urls: Vec<String> =
                serde_json::from_value(s.summaries().into_iter().find(|v| v["id"] == id).unwrap()["prUrls"].clone())
                    .unwrap();
            urls.sort();
            json!(urls)
        };
        assert_eq!(by_id("s_parent"), json!([url(2), url(4)]));
        assert_eq!(by_id("s_child"), json!([url(2), url(4)]));
        assert_eq!(by_id("s_failed"), json!([]));
        assert_eq!(by_id("s_grandchild"), json!([url(4)]));
        // The cache keeps each chat's own PRs: a second read does not add them twice.
        assert_eq!(by_id("s_parent"), json!([url(2), url(4)]));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_write_to_one_chat_does_not_wait_for_another_and_its_lock_goes_after() {
        let (s, dir) = store();
        let s = Arc::new(s);
        let a = s.create(None).unwrap()["id"].as_str().unwrap().to_string();
        let b = s.create(None).unwrap()["id"].as_str().unwrap().to_string();
        s.with_chat(&a, || {
            let (s, b) = (s.clone(), b.clone());
            std::thread::spawn(move || s.set_options(&b, &json!({ "title": "while a is held" })).unwrap())
                .join()
                .unwrap();
        });
        assert_eq!(s.get(&b).unwrap()["title"], "while a is held");
        assert!(s.chats.lock().unwrap().is_empty());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn lists_only_the_chats_containing_a_needle_and_meta_skips_the_transcript() {
        let (s, dir) = store();
        let write = |id: &str, extra: Value| {
            let mut v =
                json!({ "id": id, "updatedAt": 1, "messages": [{ "id": "u", "role": "user", "content": "hi" }] });
            v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            std::fs::write(dir.join("sessions").join(format!("{id}.json")), serde_json::to_vec_pretty(&v).unwrap())
                .unwrap();
        };
        write("s_a", json!({ "activeRun": { "startedAt": 1 } }));
        write("s_b", json!({}));
        let found: Vec<Value> = s.list_containing("\"activeRun\"").iter().map(|v| v["id"].clone()).collect();
        assert_eq!(found, [json!("s_a")]);
        let meta = s.meta("s_a").unwrap();
        assert!(meta.messages_array && meta.get("messages").is_none() && meta.get("activeRun").is_some());
        assert_eq!(s.list_meta().len(), 2);
        assert!(s.meta("../s_a").is_none() && s.meta("s_none").is_none());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn completion_survives_summary_refresh_and_restore() {
        let (s, dir) = store();
        let chat = s.create(None).unwrap();
        let id = chat["id"].as_str().unwrap();
        assert!(s.summaries()[0].get("archivedAt").is_none());
        let completed = s.set_options(id, &json!({ "archivedAt": 123 })).unwrap().unwrap();
        assert_eq!(completed["archivedAt"], 123);
        assert_eq!(s.summaries()[0]["archivedAt"], 123);
        assert_eq!(SessionStore::new(&dir).summaries()[0]["archivedAt"], 123);
        s.set_options(id, &json!({ "archivedAt": null })).unwrap();
        assert!(s.summaries()[0]["archivedAt"].is_null());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_live_events_pictures_move_beside_the_chats_and_come_back_in_the_saved_chat() {
        use base64::Engine;
        let (s, dir) = store();
        let png =
            format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(vec![7u8; 8192]));
        let small = "data:image/png;base64,AAAA".to_string();
        let mut images = vec![json!(png), json!(small), json!("not a data url")];
        assert_eq!(s.shed_event_images(&mut images), 1);
        let reference = images[0].as_str().unwrap().to_string();
        assert!(reference.starts_with("nekko-blob:") && reference.len() < 100, "{reference}");
        assert_eq!(images[1], json!(small));
        assert_eq!(images[2], json!("not a data url"));
        assert!(s.has_blob(reference.strip_prefix("nekko-blob:").unwrap()));
        // The checkpoint that saves the same picture finds its file and the chat reads back whole.
        let mut chat = s.create(None).unwrap();
        chat["messages"] =
            json!([{ "id": "r", "role": "tool", "toolResult": { "toolCallId": "t", "output": "", "images": [png] } }]);
        s.save_whole(&mut chat).unwrap();
        assert_eq!(s.get(chat["id"].as_str().unwrap()).unwrap()["messages"][0]["toolResult"]["images"][0], json!(png));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn collects_generated_images_newest_last() {
        let (s, dir) = store();
        let g = json!({ "modelId": "m", "width": 8, "height": 8, "steps": 1, "cfgScale": 1, "seed": 1, "ms": 1 });
        let v = json!({ "id": "s_i", "updatedAt": 1, "messages": [
            { "id": "a1", "role": "assistant", "content": "", "images": ["data:1"], "generated": g },
            { "id": "u", "role": "user", "content": "x", "images": ["data:attached"] },
            { "id": "a2", "role": "assistant", "content": "", "images": ["data:2"], "generated": g },
        ] });
        std::fs::write(dir.join("sessions").join("s_i.json"), v.to_string()).unwrap();
        assert_eq!(
            s.images("s_i", 4.0),
            vec![json!({ "messageId": "a1", "src": "data:1" }), json!({ "messageId": "a2", "src": "data:2" })]
        );
        assert_eq!(s.images("s_i", 1.0).len(), 1);
        std::fs::remove_dir_all(dir).ok();
    }

    /// A chat file as the index tests write it: `text` is its first prompt.
    fn put_chat(dir: &Path, id: &str, updated: u64, text: &str, extra: Value) -> PathBuf {
        let mut v = json!({ "id": id, "title": id, "updatedAt": updated, "messages": [{ "id": "u", "role": "user", "content": text, "createdAt": 1 }] });
        if let (Some(v), Value::Object(extra)) = (v.as_object_mut(), extra) {
            v.extend(extra);
        }
        let path = dir.join("sessions").join(format!("{id}.json"));
        std::fs::write(&path, serde_json::to_vec(&v).unwrap()).unwrap();
        path
    }

    /// Rewrite a chat file with other bytes of the same length and the same
    /// mtime: only a launch that trusted the saved index still sees the old text.
    fn swap_in_place(path: &Path, from: &str, to: &str) {
        assert_eq!(from.len(), to.len());
        let mtime = std::fs::metadata(path).unwrap().modified().unwrap();
        let text = std::fs::read_to_string(path).unwrap().replace(from, to);
        std::fs::write(path, text).unwrap();
        std::fs::File::options().write(true).open(path).unwrap().set_modified(mtime).unwrap();
    }

    fn first_prompt(s: &SessionStore, id: &str) -> Value {
        s.summaries().into_iter().find(|v| v["id"] == id).unwrap()["firstUserText"].clone()
    }

    #[test]
    fn the_chat_list_index_is_saved_and_a_restart_reads_only_changed_chats() {
        let (s, dir) = store();
        let kept = put_chat(&dir, "s_kept", 1, "kept text", json!({}));
        put_chat(&dir, "s_changed", 2, "old text", json!({}));
        put_chat(&dir, "s_gone", 3, "gone", json!({}));
        assert_eq!(s.summaries().len(), 3);
        // The first listing saved it (nothing was saved before), and it is never listed as a chat.
        let index = saved_index::path(&dir.join("sessions"));
        assert!(index.is_file());
        assert_eq!(s.summaries().len(), 3);
        assert_eq!(s.list().len(), 3);
        assert_eq!(s.list_meta().len(), 3);
        drop(s);

        // While it was not running: one chat rewritten in place (same size and mtime),
        // one changed, one deleted, one added.
        swap_in_place(&kept, "kept text", "KEPT TEXT");
        put_chat(&dir, "s_changed", 2, "new, longer text", json!({}));
        std::fs::remove_file(dir.join("sessions").join("s_gone.json")).unwrap();
        put_chat(&dir, "s_new", 4, "new chat", json!({}));

        let s = SessionStore::new(&dir);
        assert_eq!(first_prompt(&s, "s_kept"), "kept text", "an unchanged file is not read again");
        assert_eq!(first_prompt(&s, "s_changed"), "new, longer text", "a changed file is");
        let ids: Vec<Value> = s.summaries().iter().map(|v| v["id"].clone()).collect();
        assert_eq!(ids, [json!("s_new"), json!("s_changed"), json!("s_kept")]);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn reply_follow_ups_use_the_saved_index_but_stay_out_of_default_views() {
        let (s, dir) = store();
        let put = |text: &str| {
            let lead = "Previous context. ".repeat(20);
            put_chat(
                &dir,
                "s_review",
                1,
                "prompt",
                json!({
                    "pinned": true,
                    "replyFollowUps": [{ "kind": "suggestion", "text": "Injected metadata" }],
                    "messages": [{"id": "a1", "role": "assistant", "content": format!("{lead}\nNext step: {text}")}]
                }),
            )
        };
        let path = put("Review the example.");
        assert_eq!(s.with_field("pinned").len(), 1);
        assert!(s.with_field("pinned")[0].get(REPLY_FOLLOW_UPS).is_none(), "cold field search");
        let default_rows = s.summaries(); // The default list still builds the whole local cache.
        assert_eq!(default_rows.len(), 1);
        assert!(default_rows[0].get(REPLY_FOLLOW_UPS).is_none());
        assert!(!default_rows[0]["lastReplyText"].as_str().unwrap().contains("Review the example."));
        let desktop_rows = s.summaries_with_reply_follow_ups();
        assert_eq!(desktop_rows[0][REPLY_FOLLOW_UPS], json!([{ "kind": "suggestion", "text": "Review the example." }]));
        drop(s);

        swap_in_place(&path, "Review the example.", "REVIEW THE EXAMPLE.");
        let s = SessionStore::new(&dir);
        assert_eq!(
            s.summaries_with_reply_follow_ups(),
            desktop_rows,
            "unchanged fingerprints reuse the cached excerpts"
        );
        assert_eq!(s.summaries(), default_rows);
        assert_eq!(s.summary("s_review"), Some(default_rows[0].clone()));
        assert_eq!(s.with_field("pinned"), default_rows);
        assert!(s.with_field(REPLY_FOLLOW_UPS).is_empty());
        drop(s);

        put("Review the new, longer example.");
        let s = SessionStore::new(&dir);
        assert_eq!(
            s.summaries_with_reply_follow_ups()[0][REPLY_FOLLOW_UPS],
            json!([{ "kind": "suggestion", "text": "Review the new, longer example." }])
        );
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn an_index_from_other_summary_code_or_unreadable_is_rebuilt() {
        let (s, dir) = store();
        let kept = put_chat(&dir, "s_kept", 1, "kept text", json!({}));
        s.summaries();
        drop(s);
        swap_in_place(&kept, "kept text", "KEPT TEXT");
        let index = saved_index::path(&dir.join("sessions"));
        let saved = std::fs::read_to_string(&index).unwrap();
        // Another build's summaries.
        std::fs::write(&index, saved.replace(saved_index::fingerprint(), "another-build")).unwrap();
        assert_eq!(first_prompt(&SessionStore::new(&dir), "s_kept"), "KEPT TEXT");
        // Not an index at all.
        std::fs::write(&index, "{ half an ind").unwrap();
        assert_eq!(first_prompt(&SessionStore::new(&dir), "s_kept"), "KEPT TEXT");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn chats_with_a_field_come_from_the_index_and_files_it_could_not_summarize() {
        let (s, dir) = store();
        put_chat(&dir, "s_run", 2, "x", json!({ "activeRun": { "id": "r" } }));
        put_chat(&dir, "s_old", 1, "x", json!({ "activeRun": { "id": "r" } }));
        put_chat(&dir, "s_idle", 3, "x", json!({ "activeRun": null }));
        // No transcript, so no summary: still found, read from its file.
        std::fs::write(
            dir.join("sessions").join("s_bare.json"),
            json!({ "id": "s_bare", "updatedAt": 4, "activeRun": true }).to_string(),
        )
        .unwrap();
        std::fs::write(dir.join("sessions").join("s_broken.json"), "{ \"activeRun\": tr").unwrap();
        let ids =
            |s: &SessionStore| -> Vec<Value> { s.with_field("activeRun").iter().map(|v| v["id"].clone()).collect() };
        // No saved index yet: the files' bytes are searched, as before it.
        assert_eq!(ids(&s), [json!("s_bare"), json!("s_run"), json!("s_old")]);
        assert!(s.with_field("activeRun")[1].get("messages").is_some(), "read from its file");
        assert!(!saved_index::path(&dir.join("sessions")).exists(), "the search builds no index");
        // The first listing builds and saves it; from then on it answers.
        s.summaries();
        assert_eq!(ids(&s), [json!("s_bare"), json!("s_run"), json!("s_old")]);
        assert!(s.with_field("activeRun")[1].get("messages").is_none(), "a summary, not the whole chat");
        s.save_index();
        drop(s);
        // After a restart, from the saved index, with a mid-reply chat finished meanwhile.
        put_chat(&dir, "s_old", 1, "x", json!({}));
        assert_eq!(ids(&SessionStore::new(&dir)), [json!("s_bare"), json!("s_run")]);
        std::fs::remove_dir_all(dir).ok();
    }
}
