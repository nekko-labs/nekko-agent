//! The session writes the UI makes directly, ported from `sessions.ts`:
//! create, delete, and the small patches (options, workspaces, attachments,
//! the spec link, truncating for edit-and-resend, the run queue).
//!
//! Each is a read-modify-write of one file, saved the way `saveSession` saves:
//! `updatedAt` set to now, `JSON.stringify(s, null, 2)` layout, written to a
//! temp name and renamed over the file, so a reader only ever sees a whole
//! chat. Where a TS patch assigns `undefined` the key is removed here, since
//! that is what `JSON.stringify` leaves behind.

use crate::client_ids::{client_message_id_of, has_client_message_id, remember_client_message_ids};
use crate::{Meta, SessionStore, valid_id};
use nekko_js as js;
use serde_json::{Map, Value, json};
use std::path::Path;
use std::sync::Mutex;

/// The fields `setSessionOptions` takes (its `Pick<Session, ...>`).
pub(crate) const OPTION_KEYS: &[&str] = &[
    "title",
    "turnFailure",
    "pinned",
    "tags",
    "chatGroup",
    "order",
    "mode",
    "disabledTools",
    "effort",
    "disabledMcpServers",
    "disabledConnectors",
    "memory",
    "guidance",
    "readOtherChats",
    "toolApproach",
    "savedModeId",
    "orchestrate",
    "orchestrationMode",
    "offline",
    "cloudOnly",
    "incognito",
    "syncOff",
    "executionMode",
    "gitIsolation",
    "autoModel",
    "autoQuality",
    "autoProviderSwitch",
    "approachSkills",
    "savedPromptIds",
    "fusionPrimary",
    "thinking",
    "providerId",
    "modelId",
    "plan",
    "chatType",
    "imageParams",
    "voiceParams",
    "configurationsOpen",
    "interpret",
    "archivedAt",
    "privacy",
    "allowedMcpTools",
    "knownRecipients",
    "automationAnswers",
];

/// What Move to profile drops from a chat (spec/platform/profiles.md,
/// "Crossing over is the user's act only"): its folders and checkouts, which
/// are the old profile's, and its connector and MCP choices. The user adds
/// them again in the new profile; an Undo puts them back.
pub const MOVE_DROPS: &[&str] = &[
    "workspaceId",
    "supportingWorkspaceIds",
    "attachedPaths",
    "gitWorktrees",
    "specLinked",
    "disabledConnectors",
    "disabledMcpServers",
    "allowedMcpTools",
    "knownRecipients",
];

/// The most skills or saved prompts one chat can pick.
pub(crate) const MAX_PICKED: usize = 50;

/// A per-chat pick list (`approachSkills`, `savedPromptIds`): at most `MAX_PICKED`
/// names, none empty, none repeated.
pub(crate) fn check_name_list(key: &str, v: &Value) -> Result<(), String> {
    let Some(list) = v.as_array() else { return Err(format!("{key} must be a list of names")) };
    if list.len() > MAX_PICKED {
        return Err(format!("{key} can hold at most {MAX_PICKED} items"));
    }
    let mut seen = std::collections::HashSet::new();
    for item in list {
        match item.as_str() {
            Some(name) if !name.trim().is_empty() => {
                if !seen.insert(name) {
                    return Err(format!("{key} lists \"{name}\" twice"));
                }
            }
            _ => return Err(format!("{key} must be a list of names")),
        }
    }
    Ok(())
}

/// `STARTER_MODES` (packages/shared/src/saved-modes.ts): the saved modes until
/// the user saves their own. The sessions golden test checks it is the TS list.
pub const STARTER_MODES: &str = r#"[
  { "id": "cloud", "name": "Cloud only", "icon": "cloud", "options": { "executionMode": "worktree", "mode": "guardrails", "offline": false, "incognito": false, "disabledTools": [], "models": "cloud" } },
  { "id": "fusion", "name": "Fusion", "icon": "route", "options": { "executionMode": "worktree", "mode": "guardrails", "offline": false, "incognito": false, "disabledTools": [], "models": "fusion" } },
  { "id": "local", "name": "Local only", "icon": "laptop", "options": { "executionMode": "worktree", "mode": "guardrails", "offline": true, "incognito": false, "disabledTools": [], "models": "local" } },
  { "id": "risky-business", "name": "Risky business", "icon": "box", "options": { "executionMode": "sandbox", "mode": "ask", "offline": true, "incognito": false, "disabledTools": [] } }
]"#;

/// `getExecutionMode(session)`: its own, else unified when Git isolation is off.
pub fn execution_mode(session: Option<&Map<String, Value>>) -> Value {
    match session.and_then(|s| s.get("executionMode")).filter(|v| !v.is_null()) {
        Some(m) => m.clone(),
        None if session.and_then(|s| s.get("gitIsolation")) == Some(&json!(false)) => json!("unified"),
        None => json!("worktree"),
    }
}

/// `defaultSavedMode(settings)`: the mode new chats start in, when the user picked one.
fn default_saved_mode(settings: &Value) -> Option<Value> {
    let id = settings.get("defaultSavedModeId").filter(|v| js::truthy(Some(v)))?;
    let starter: Value = serde_json::from_str(STARTER_MODES).unwrap_or(json!([]));
    let modes = match settings.get("savedModes") {
        None | Some(Value::Null) => starter,
        Some(m) => m.clone(),
    };
    modes.as_array()?.iter().find(|m| m.get("id") == Some(id)).cloned()
}

/// An object being built the way JavaScript builds one: a key set to
/// `undefined` keeps its place (a later value lands there) but is left out
/// when it is saved, as `JSON.stringify` leaves it out.
struct JsObject {
    map: Map<String, Value>,
    undefined: std::collections::HashSet<String>,
}

impl JsObject {
    fn new() -> Self {
        Self { map: Map::new(), undefined: Default::default() }
    }

    /// `o[key] = value`, `value` `None` for `undefined`.
    fn set(&mut self, key: &str, value: Option<Value>) {
        match value {
            Some(v) => {
                self.undefined.remove(key);
                self.map.insert(key.into(), v);
            }
            None => {
                self.undefined.insert(key.into());
                self.map.entry(key.to_string()).or_insert(Value::Null);
            }
        }
    }

    fn get(&self, key: &str) -> Option<&Value> {
        if self.undefined.contains(key) { None } else { self.map.get(key) }
    }

    /// What `JSON.stringify` keeps.
    fn into_map(mut self) -> Map<String, Value> {
        self.map.retain(|k, _| !self.undefined.contains(k));
        self.map
    }
}

fn valid_strategy(value: &Value) -> bool {
    matches!(value.as_str(), Some("solo" | "balanced" | "swarm"))
}

/// `Object.assign(s, sessionPatchForMode(options))`.
fn apply_mode(s: &mut JsObject, options: &Value) {
    // A saved mode written before work modes were retired carries `workMode`: the mode just loses it (only a chat or a phone patch turns it into skills).
    let mut migrated = options.clone();
    if let Some(o) = migrated.as_object_mut() {
        nekko_js::work_modes::drop_work_mode(o);
    }
    let get = |k: &str| migrated.get(k).cloned();
    let exec = get("executionMode");
    s.set("executionMode", exec.clone());
    s.set("gitIsolation", Some(json!(exec.as_ref().and_then(Value::as_str) == Some("worktree"))));
    s.set("mode", get("mode"));
    s.set("offline", get("offline"));
    s.set("incognito", get("incognito"));
    s.set("disabledTools", Some(get("disabledTools").filter(Value::is_array).unwrap_or(json!([]))));
    for k in ["effort", "disabledMcpServers", "disabledConnectors", "memory", "guidance", "approachSkills"] {
        if let Some(v) = get(k).filter(|v| js::truthy(Some(v))) {
            s.set(k, Some(v));
        }
    }
    if let Some(v) = get("orchestrationMode").filter(valid_strategy) {
        s.set("orchestrationMode", Some(v));
    }
    // `modelScopePatch`: a new chat has no model yet, so nothing is held back.
    match get("models").as_ref().and_then(Value::as_str) {
        Some("cloud") => s.set("cloudOnly", Some(json!(true))),
        Some("fusion") => {
            s.set("cloudOnly", Some(json!(false)));
            s.set("autoModel", Some(json!(true)));
            s.set("autoProviderSwitch", Some(json!(true)));
        }
        Some("local") => s.set("cloudOnly", Some(json!(false))),
        _ => {}
    }
    if let Some(v) = get("toolApproach").filter(|v| js::truthy(Some(v))) {
        s.set("toolApproach", Some(v));
    }
}

/// What a running turn's save takes from disk rather than from memory
/// (`USER_FIELDS` in sessions.ts): the user may change them mid-turn.
pub(crate) const USER_FIELDS: &[&str] = &[
    "pinned",
    "pinChangedAt",
    "tags",
    "chatGroup",
    "order",
    "mode",
    "disabledTools",
    "effort",
    "disabledMcpServers",
    "disabledConnectors",
    "memory",
    "guidance",
    "readOtherChats",
    "toolApproach",
    "savedModeId",
    "orchestrate",
    "orchestrationMode",
    "offline",
    "cloudOnly",
    "incognito",
    "syncOff",
    "executionMode",
    "gitIsolation",
    "sandbox",
    "autoModel",
    "autoQuality",
    "autoProviderSwitch",
    "approachSkills",
    "savedPromptIds",
    "fusionPrimary",
    "thinking",
    "chatType",
    "imageParams",
    "voiceParams",
    "configurationsOpen",
    "interpret",
    "workspaceId",
    "supportingWorkspaceIds",
    "attachedPaths",
    "specLinked",
    "queue",
    "archivedAt",
    "archiveChangedAt",
    "privacy",
    "connectivityNotices",
    "allowedMcpTools",
    "knownRecipients",
    "automationAnswers",
    "profileId",
    "chatProject",
];

/// A queued prompt's text, when text is all it is.
fn plain_text(item: &Value) -> Option<&str> {
    let carried = |k: &str| item.get(k).is_some_and(|v| v.as_array().map_or(!v.is_null(), |a| !a.is_empty()));
    let text = item.as_str().or_else(|| item.get("text").and_then(Value::as_str))?;
    (!text.trim().is_empty() && !carried("images") && !carried("videos") && !carried("skill")).then_some(text)
}

/// `queueItemPayload`: a queued prompt as `{ text, images?, skill? }`.
fn queue_payload(item: &Value) -> Value {
    match item {
        Value::String(s) => json!({ "text": s }),
        other => other.clone(),
    }
}

/// `queueItemsEqual`: the same payload, as `JSON.stringify` prints it.
fn queue_items_equal(a: &Value, b: &Value) -> bool {
    js::stringify(&queue_payload(a)) == js::stringify(&queue_payload(b))
}

/// [`merge_disk`] for a summary: what a deferred save would take from the
/// chat on disk, put into the summary made from the chat in memory.
pub(crate) fn keep_user_fields(summary: &mut Value, disk: &Value) {
    let (Some(target), Some(disk)) = (summary.as_object_mut(), disk.as_object()) else { return };
    for key in USER_FIELDS {
        match disk.get(*key) {
            Some(v) => {
                target.insert((*key).into(), v.clone());
            }
            None => {
                target.shift_remove(*key);
            }
        }
    }
    if disk.get("titleAuto") == Some(&Value::Bool(false)) {
        target.insert("title".into(), disk.get("title").cloned().unwrap_or(Value::Null));
        target.insert("titleAuto".into(), json!(false));
    }
    if let Some(outcome) = disk.get("spawnOutcome") {
        target.insert("spawnOutcome".into(), outcome.clone());
    }
}

/// What `saveTurnSession` takes from the chat on disk into the one a turn
/// holds (see [`SessionStore::save_turn`]).
fn merge_disk(target: &mut Map<String, Value>, disk: &Meta, queued: Option<(usize, &Value)>) -> Result<(), String> {
    for key in USER_FIELDS {
        match disk.get(key) {
            Some(v) => {
                target.insert((*key).into(), v.clone());
            }
            None => {
                target.shift_remove(*key);
            }
        }
    }
    if disk.get("titleAuto") == Some(&Value::Bool(false)) {
        target.insert("title".into(), disk.get("title").cloned().unwrap_or(Value::Null));
        target.insert("titleAuto".into(), json!(false));
    }
    // The parent records the original delegation after the child settles.
    // A child chat's own later turn must not overwrite that metadata.
    if let Some(outcome) = disk.get("spawnOutcome") {
        target.insert("spawnOutcome".into(), outcome.clone());
    }
    // Ids a phone queued with meanwhile stay remembered beside this turn's own.
    if disk.get("clientMessageIds").and_then(Value::as_array).is_some_and(|a| !a.is_empty()) {
        let mine: Vec<String> = target
            .get("clientMessageIds")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
            .unwrap_or_default();
        let ids = remember_client_message_ids(disk.get("clientMessageIds"), &mine);
        target.insert("clientMessageIds".into(), ids);
    }
    if let Some((index, item)) = queued {
        let queue = disk.get("queue").and_then(Value::as_array).cloned().unwrap_or_default();
        match queue.get(index) {
            Some(on_disk) if queue_items_equal(on_disk, item) => {}
            _ => return Err("Queued prompt changed before it could start.".into()),
        }
        let rest: Vec<Value> = queue.into_iter().enumerate().filter(|(i, _)| *i != index).map(|(_, v)| v).collect();
        target.insert("queue".into(), Value::Array(rest));
    }
    Ok(())
}

const DAY_MS: i64 = 24 * 60 * 60 * 1000;

fn is_archived(s: &Value) -> bool {
    s.get("archivedAt").and_then(Value::as_f64).is_some_and(|at| at > 0.0)
}

fn base36(mut n: u64) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut out = Vec::new();
    loop {
        out.push(DIGITS[(n % 36) as usize]);
        n /= 36;
        if n == 0 {
            break;
        }
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

fn base64url(bytes: &[u8]) -> String {
    const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        for i in 0..=chunk.len() {
            out.push(A[((n >> (18 - 6 * i)) & 63) as usize] as char);
        }
    }
    out
}

const OWNER_ONLY: nekko_js::fs::AtomicWrite =
    nekko_js::fs::AtomicWrite { mode: nekko_js::fs::Mode::Private, fsync: false, create_dir: false };

/// Write whole or not at all, as `writeAtomic` in sessions.ts does. Not
/// flushed to disk: this is every save of a chat, and a crash costs at most
/// the last one. Only the user may read it, like their settings: a chat
/// holds whatever was said and read in it.
fn write_atomic(file: &Path, text: &str) -> std::io::Result<()> {
    nekko_js::fs::atomic_write(file, text.as_bytes(), OWNER_ONLY)
}

/// [`write_atomic`] for a blob's bytes.
pub(crate) fn write_atomic_bytes(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    nekko_js::fs::atomic_write(file, bytes, OWNER_ONLY)
}

/// A chat as its file holds it: compact JSON with its pictures moved beside it.
fn chat_text(dir: &Path, fields: &Map<String, Value>, messages: Option<&[Value]>) -> Result<String, String> {
    let blobs = crate::blobs::dir(dir);
    serde_json::to_string(&crate::blobs::MovedChat { fields, messages, dir: &blobs }).map_err(|e| e.to_string())
}

// Inject the timezone for deterministic parity tests without process-global TZ.
fn clear_cutoff<T: chrono::TimeZone>(zone: &T, now_ms: i64, scope: &str) -> f64 {
    use chrono::Datelike;
    let now = zone.timestamp_millis_opt(now_ms).single().unwrap();
    let today = resolve_local(zone, now.date_naive().and_hms_opt(0, 0, 0).unwrap());
    // JS resolves setHours first, then setDate retains the resolved clock.
    let boundary = if scope == "month" { today.naive_local().with_day(1).unwrap() } else { today.naive_local() };
    resolve_local(zone, boundary).timestamp_millis() as f64
}

/// Whether `updatedAt` belongs to one of Settings' completed-history ranges.
/// Recent ranges include their boundary; "older" ranges are strictly before it.
fn history_range_matches<T: chrono::TimeZone>(
    zone: &T,
    now_ms: i64,
    range: &str,
    updated: f64,
) -> Result<bool, String> {
    let now = zone.timestamp_millis_opt(now_ms).single().ok_or("invalid current time")?;
    let (cutoff, older) = match range {
        "today" => {
            let midnight = resolve_local(zone, now.date_naive().and_hms_opt(0, 0, 0).unwrap());
            (midnight.timestamp_millis() as f64, false)
        }
        "last-week" => ((now_ms - 7 * DAY_MS) as f64, false),
        "older-2-weeks" => ((now_ms - 14 * DAY_MS) as f64, true),
        "older-1-month" => (
            resolve_local(
                zone,
                now.naive_local()
                    .checked_sub_months(chrono::Months::new(1))
                    .ok_or("could not calculate one month ago")?,
            )
            .timestamp_millis() as f64,
            true,
        ),
        "older-6-months" => (
            resolve_local(
                zone,
                now.naive_local()
                    .checked_sub_months(chrono::Months::new(6))
                    .ok_or("could not calculate six months ago")?,
            )
            .timestamp_millis() as f64,
            true,
        ),
        _ => return Err("Invalid history range".into()),
    };
    Ok(if older { updated < cutoff } else { updated >= cutoff })
}

fn resolve_local<T: chrono::TimeZone>(zone: &T, local: chrono::NaiveDateTime) -> chrono::DateTime<T> {
    use chrono::Offset;
    if let Some(time) = zone.from_local_datetime(&local).earliest() {
        return time;
    }
    // Date shifts by the gap duration, rather than rounding to its end.
    let mut before = local;
    let before_offset = loop {
        before -= chrono::Duration::minutes(1);
        if let Some(time) = zone.from_local_datetime(&before).earliest() {
            break time.offset().fix().local_minus_utc();
        }
    };
    let mut after = local;
    let after_offset = loop {
        after += chrono::Duration::minutes(1);
        if let Some(time) = zone.from_local_datetime(&after).earliest() {
            break time.offset().fix().local_minus_utc();
        }
    };
    zone.from_local_datetime(&(local + chrono::Duration::seconds(i64::from(after_offset - before_offset))))
        .earliest()
        .unwrap()
}

#[cfg(test)]
#[path = "../tests/timezone/cutoff.rs"]
mod timezone_cutoff;

/// What a caller hears when it tries to send to, queue on or cut an imported chat.
pub const IMPORTED_READ_ONLY: &str = "This chat was imported and is read-only. Continue it in a new chat to reply.";

/// The id an imported chat is filed under: its source's time, then a hash of provider + account +
/// source chat id, so the same source chat always lands in the same file.
fn imported_id(provider: &str, account: &str, external_id: &str, created_at: u64) -> String {
    // Length-prefixed, so ("ab", "c") and ("a", "bc") never share an id.
    let mut hash = <sha2::Sha256 as sha2::Digest>::new();
    for part in [provider, account, external_id] {
        sha2::Digest::update(&mut hash, (part.len() as u64).to_be_bytes());
        sha2::Digest::update(&mut hash, part.as_bytes());
    }
    let digest = sha2::Digest::finalize(hash);

    format!("s_{}_{}", base36(created_at), base64url(&digest[..12]))
}

/// What undoing an import did.
#[derive(Debug, PartialEq, Eq)]
pub struct ImportUndo {
    pub removed: usize,
    /// Chats of the batch left in place because they were changed after the import.
    pub kept: usize,
}

impl SessionStore {
    fn path(&self, id: &str) -> std::path::PathBuf {
        self.dir.join(format!("{id}.json"))
    }

    /// `saveSession`. Compact JSON: a chat file is rewritten on every save, and
    /// indentation made it about a fifth bigger for nobody to read.
    fn save(&self, s: &mut Map<String, Value>) -> Result<(), String> {
        s.insert("updatedAt".into(), json!(nekko_js::now_ms()));
        let id = s
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| valid_id(id))
            .ok_or("a session without a valid id")?
            .to_string();
        if ["incognito", "syncOff"].iter().any(|k| nekko_js::truthy(s.get(*k))) {
            self.discard_composer_payload(&id)?;
        }
        if nekko_js::truthy(s.get("incognito")) {
            self.remove_review(&id)?;
            // Its transcript is held in memory, never written (#4767): the
            // file keeps the one it had, whatever `s` carries.
            let (kept, receipts) = self.file_transcript(&id);
            let live = s.remove("clientMessageIds");
            if let Some(ids) = receipts {
                s.insert("clientMessageIds".into(), ids);
            }
            let text = chat_text(&self.dir, s, Some(&kept));
            s.remove("clientMessageIds");
            if let Some(ids) = live {
                s.insert("clientMessageIds".into(), ids);
            }
            self.write_text(&id, &text?)?;
        } else {
            // Incognito was turned off: the transcript held for it is the chat's now.
            if let Some((held, receipts)) = self.release_incognito(&id) {
                if let Some(ids) = receipts {
                    s.insert("clientMessageIds".into(), ids);
                }
                s.insert("messages".into(), held);
            }
            self.write_text(&id, &chat_text(&self.dir, s, None)?)?;
        }
        self.note_meta_fields(s);
        Ok(())
    }

    fn write_text(&self, id: &str, text: &str) -> Result<(), String> {
        std::fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        let written = write_atomic(&self.path(id), text).map_err(|e| format!("could not save the chat: {e}"));
        self.touched(id);
        written
    }

    /// Read, change, save; `None` when there is no such chat. Writes to one
    /// chat are serialized, so two UI patches never lose one another.
    fn patch(&self, id: &str, change: impl FnOnce(&mut Map<String, Value>) -> bool) -> Result<Option<Value>, String> {
        self.with_chat(id, || {
            let Some(Value::Object(mut s)) = self.get_raw(id) else { return Ok(None) };
            if change(&mut s) {
                self.save(&mut s)?;
            }
            Ok(Some(Value::Object(s)))
        })
    }

    /// `saveTurnSession(s, queued)`: save a chat a running turn holds in
    /// memory, keeping whatever the user changed on disk since: the fields in
    /// [`USER_FIELDS`] as they are on disk, and the title when the user named
    /// the chat (`titleAuto === false`). With `queued`, the queue entry the
    /// turn runs is claimed in the same write, or the save fails if the queue
    /// changed meanwhile. `s` is updated to what was written.
    pub fn save_turn(&self, s: &mut Value, queued: Option<(usize, &Value)>) -> Result<(), String> {
        let Value::Object(target) = s else { return Err("a session that is not an object".into()) };
        let id = target.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
        self.with_chat(&id, || {
            // Only the user's fields are read back, so the transcript on disk is skipped.
            match self.meta_raw(&id) {
                Some(disk) => merge_disk(target, &disk, queued)?,
                None if queued.is_some() => return Err("Session not found.".into()),
                None => {}
            }
            self.save(target)
        })
    }

    /// [`save_turn`](Self::save_turn) (no queue entry) for a chat a running
    /// turn shares behind `session`'s lock, which is held only to merge in
    /// what the user changed and to copy out the fields around the
    /// transcript, never while the file is serialized or written. With
    /// `messages`, that transcript is written and then becomes the chat's
    /// (moved in, not copied); without, the chat's own is copied out.
    pub fn save_turn_shared(&self, session: &Mutex<Value>, messages: Option<Vec<Value>>) -> Result<(), String> {
        let lock = || session.lock().unwrap_or_else(|e| e.into_inner());
        let id = lock().get("id").and_then(Value::as_str).unwrap_or_default().to_string();
        let result = self.with_chat(&id, || {
            let disk = self.meta_raw(&id);
            let head = {
                let mut s = lock();
                let Value::Object(target) = &mut *s else { return Err("a session that is not an object".into()) };
                if let Some(disk) = &disk {
                    merge_disk(target, disk, None)?;
                }
                target.insert("updatedAt".into(), json!(nekko_js::now_ms()));
                if !target.get("id").and_then(Value::as_str).is_some_and(valid_id) {
                    return Err("a session without a valid id".into());
                }
                match &messages {
                    // The transcript's place, kept empty: filled in as it is written.
                    Some(_) => target
                        .iter()
                        .map(|(k, v)| (k.clone(), if k == "messages" { Value::Null } else { v.clone() }))
                        .collect::<Map<String, Value>>(),
                    None => target.clone(),
                }
            };
            // Only a turn that started outside Incognito saves here (an incognito
            // turn's chat is held, never written), so it keeps saving its reply
            // when Incognito is turned on meanwhile; that stops the next turn's.
            if nekko_js::truthy(head.get("incognito")) {
                self.remove_review(&id)?;
            } else {
                // Nothing held for the chat is newer than this turn's transcript.
                self.release_incognito(&id);
            }
            self.write_text(&id, &chat_text(&self.dir, &head, messages.as_deref())?)?;
            self.note_meta_fields(&head);
            Ok(())
        });
        if let Some(m) = messages
            && let Some(obj) = lock().as_object_mut()
        {
            obj.insert("messages".into(), Value::Array(m));
        }
        result
    }

    /// `createSession(workspaceId)`.
    /// A chat with no settings to read (tests, a store used alone).
    pub fn create(&self, workspace_id: Option<&str>) -> Result<Value, String> {
        self.create_with(workspace_id, None, None, &json!({}))
    }

    /// `createSession(workspaceId, parentSessionId, supportingWorkspaceIds)`:
    /// a top-level chat takes the settings' execution mode, Git management
    /// and default saved mode; a sub-agent's chat inherits its parent's
    /// checkout. Key order as the TS literal and `Object.assign` leave it.
    pub fn create_with(
        &self,
        workspace_id: Option<&str>,
        parent_id: Option<&str>,
        supporting: Option<&Value>,
        settings: &Value,
    ) -> Result<Value, String> {
        self.create_with_mode_defaults(workspace_id, parent_id, supporting, settings, false)
    }

    /// UI creation reads authoritative settings, not a renderer's cached mode.
    pub fn create_with_mode_defaults(
        &self,
        workspace_id: Option<&str>,
        parent_id: Option<&str>,
        supporting: Option<&Value>,
        settings: &Value,
        snapshot: bool,
    ) -> Result<Value, String> {
        self.save_new_chat(self.new_chat(workspace_id, parent_id, supporting, settings, snapshot)?)
    }

    /// Record the origin before the first save, so even a concurrent list sees it.
    pub fn create_api_chat(&self, workspace_id: Option<&str>, settings: &Value) -> Result<Value, String> {
        let mut chat = self.new_chat(workspace_id, None, None, settings, true)?;
        chat.insert("apiCreated".into(), json!(true));
        self.save_new_chat(chat)
    }

    fn save_new_chat(&self, mut s: Map<String, Value>) -> Result<Value, String> {
        let id = s.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
        self.with_chat(&id, || self.save(&mut s))?;
        Ok(Value::Object(s))
    }

    /// The chat [`Self::create_with_mode_defaults`] saves, not yet written.
    fn new_chat(
        &self,
        workspace_id: Option<&str>,
        parent_id: Option<&str>,
        supporting: Option<&Value>,
        settings: &Value,
        snapshot: bool,
    ) -> Result<Map<String, Value>, String> {
        let now = nekko_js::now_ms();
        let mut rand = [0u8; 6];
        getrandom::fill(&mut rand).map_err(|e| e.to_string())?;
        let parent = parent_id.and_then(|p| self.get(p)).and_then(|p| p.as_object().cloned());
        let mut s = JsObject::new();
        s.set("id", Some(json!(format!("s_{}_{}", base36(now), base64url(&rand)))));
        s.set("title", Some(json!(if parent_id.is_some() { "Sub-agent" } else { "New chat" })));
        s.set("workspaceId", workspace_id.map(|w| json!(w)));
        s.set(
            "executionMode",
            if parent_id.is_some() {
                Some(execution_mode(parent.as_ref()))
            } else {
                settings.get("defaultExecutionMode").cloned()
            },
        );
        let isolation = if parent_id.is_some() {
            parent
                .as_ref()
                .and_then(|p| p.get("gitIsolation"))
                .filter(|v| !v.is_null())
                .cloned()
                .unwrap_or(json!(false))
        } else {
            json!(settings.pointer("/gitManagement/mode").and_then(Value::as_str) != Some("shared"))
        };
        s.set("gitIsolation", Some(isolation));
        s.set(
            "gitWorktrees",
            if parent_id.is_some() { parent.as_ref().and_then(|p| p.get("gitWorktrees")).cloned() } else { None },
        );
        s.set("supportingWorkspaceIds", supporting.filter(|v| v.as_array().is_some_and(|a| !a.is_empty())).cloned());
        s.set("parentSessionId", parent_id.map(|p| json!(p)));
        if parent.as_ref().and_then(|p| p.get("apiCreated")) == Some(&Value::Bool(true)) {
            s.set("apiCreated", Some(json!(true)));
        }
        // A chat belongs to one profile for life: a sub-agent takes its parent's, a top-level chat the active one.
        let profile = match parent_id {
            Some(_) => parent.as_ref().and_then(|p| p.get("profileId")).filter(|v| v.is_string()).cloned(),
            None => settings.get("activeProfileId").filter(|v| v.as_str().is_some_and(|s| !s.is_empty())).cloned(),
        };
        s.set("profileId", profile);
        s.set("messages", Some(json!([])));
        s.set("createdAt", Some(json!(now)));
        s.set("updatedAt", Some(json!(now)));
        // A top-level chat starts in the user's default saved mode, when they set one.
        if parent_id.is_none()
            && let Some(start) = default_saved_mode(settings)
        {
            apply_mode(&mut s, start.get("options").unwrap_or(&Value::Null));
            // The chat is named by the mode it started in, not by whichever mode its settings match.
            s.set("savedModeId", start.get("id").cloned());
            if s.get("executionMode").and_then(Value::as_str) == Some("sandbox") {
                s.set("mode", Some(json!("ask")));
            }
            // Incognito is a choice for one chat: a new chat never starts in it,
            // even from a saved mode that recorded it.
            if nekko_js::truthy(s.get("incognito")) {
                s.set("incognito", Some(json!(false)));
            }
        }
        if snapshot && parent_id.is_none() {
            if let Some(defaults) = settings.get("defaultSessionOptions").and_then(Value::as_object) {
                // Not `approachSkills`: a new chat starts with none unless an applied saved mode sets them.
                for key in [
                    "executionMode",
                    "gitIsolation",
                    "mode",
                    "offline",
                    "cloudOnly",
                    "disabledTools",
                    "effort",
                    "disabledMcpServers",
                    "disabledConnectors",
                    "memory",
                    "guidance",
                    "toolApproach",
                    "autoModel",
                    "autoProviderSwitch",
                ] {
                    if let Some(value) = defaults.get(key).filter(|v| !v.is_null()) {
                        s.set(key, Some(value.clone()));
                    }
                }
            }
            // New chats start on Fusion (#4527) unless the defaults say otherwise: turning Fusion
            // off in a chat records `autoModel: false` there. An offline chat stays on its model.
            if s.get("autoModel").is_none() && !nekko_js::truthy(s.get("offline")) {
                s.set("autoModel", Some(json!(true)));
                s.set("autoProviderSwitch", Some(json!(true)));
            }
            // Pin fallback values so later default changes never retune this chat.
            if s.get("effort").is_none() {
                s.set(
                    "effort",
                    Some(settings.get("effort").filter(|v| !v.is_null()).cloned().unwrap_or(json!("normal"))),
                );
            }
            if s.get("mode").is_none() {
                s.set(
                    "mode",
                    Some(
                        settings
                            .get("defaultChatMode")
                            .filter(|v| !v.is_null())
                            .cloned()
                            .unwrap_or(json!("guardrails")),
                    ),
                );
            }
            if s.get("executionMode").and_then(Value::as_str) == Some("sandbox") {
                s.set("mode", Some(json!("ask")));
                s.set("gitIsolation", Some(json!(false)));
            }
        }
        Ok(s.into_map())
    }

    /// `Object.assign(session, fields); saveSession(session)`, for a service
    /// that makes a chat of its own (a task's title, `taskId`, model). `None`
    /// when there is no such chat.
    pub fn assign(&self, id: &str, fields: &[(&str, Value)]) -> Result<Option<Value>, String> {
        self.patch(id, |s| {
            for (k, v) in fields {
                s.insert((*k).to_string(), v.clone());
            }
            true
        })
    }

    /// Connectivity notices are display-only metadata, never model messages.
    /// Serialized with turn checkpoints and retained by `merge_disk`.
    pub fn connectivity_notice(&self, id: &str, notice: Value) -> Result<bool, String> {
        let mut written = false;
        self.update_if(id, |s| {
            if nekko_js::truthy(s.get("archivedAt")) || nekko_js::truthy(s.get("incognito")) {
                return Ok(false);
            }
            let notices = s.entry("connectivityNotices").or_insert_with(|| json!([]));
            let Some(notices) = notices.as_array_mut() else { return Ok(false) };
            if notices.iter().any(|n| n.get("id") == notice.get("id")) {
                return Ok(false);
            }
            notices.push(notice);
            if notices.len() > 100 {
                notices.drain(..notices.len() - 100);
            }
            written = true;
            Ok(true)
        })?;
        Ok(written)
    }

    /// Read, check and change, then save, under the store's write lock, so
    /// nothing lands between the check and the write: `change` refuses with
    /// an error, or says whether it changed anything. `None` when there is
    /// no such chat.
    pub fn update_if(
        &self,
        id: &str,
        change: impl FnOnce(&mut Map<String, Value>) -> Result<bool, String>,
    ) -> Result<Option<Value>, String> {
        let mut refused = None;
        let out = self.patch(id, |s| match change(s) {
            Ok(changed) => changed,
            Err(e) => {
                refused = Some(e);
                false
            }
        })?;
        match refused {
            Some(e) => Err(e),
            None => Ok(out),
        }
    }

    /// Admit against the live transcript and choose storage under the same chat lock.
    pub fn admit_picture(
        &self,
        id: &str,
        change: impl FnOnce(&mut Value) -> Result<bool, String>,
    ) -> Result<Option<Value>, String> {
        self.with_chat(id, || {
            let Some(mut chat) = self.get_raw(id) else { return Ok(None) };
            let private = nekko_js::truthy(chat.get("incognito"));
            if private {
                chat = self.with_held(id, chat);
            }
            if change(&mut chat)? {
                if private {
                    self.hold_incognito(&std::sync::Arc::new(std::sync::Mutex::new(chat.clone())));
                } else {
                    self.save(chat.as_object_mut().ok_or("Invalid picture chat")?)?;
                }
            }
            Ok(Some(chat))
        })
    }

    /// `saveSession(s)`: write the chat as it is (no merge with the disk), `s` updated to what was written.
    pub fn save_whole(&self, s: &mut Value) -> Result<(), String> {
        let Value::Object(target) = s else { return Err("a session that is not an object".into()) };
        let id = target.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
        self.with_chat(&id, || self.save(target))
    }

    /// Write a chat exactly as given, `updatedAt` included: a chat that arrived
    /// through end-to-end encrypted sync keeps the time it was last changed
    /// on the device that changed it. Atomic, like every other write.
    pub fn put_synced(&self, s: &Value) -> Result<(), String> {
        let id = s.get("id").and_then(Value::as_str).filter(|id| valid_id(id)).ok_or("a session without a valid id")?;
        self.with_chat(id, || {
            std::fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
            let fields = s.as_object().ok_or("a session that is not an object")?;
            if crate::composer_draft::private(s) {
                self.discard_composer_payload(id)?;
            }
            let text = chat_text(&self.dir, fields, None)?;
            let written = write_atomic(&self.path(id), &text).map_err(|e| format!("could not save the chat: {e}"));
            self.touched(id);
            if written.is_ok() {
                self.note_meta_fields(fields);
            }
            written
        })
    }

    /// The file an imported chat becomes, and its id.
    ///
    /// `source` is the chat's `imported` record (provider, account, externalId, format, batchId,
    /// importedAt); `chat` carries the title, messages and the source's own createdAt/updatedAt.
    /// The id is derived from provider + account + externalId, so the same source chat always
    /// lands in the same file, on every computer of the account. Imported chats sync like any chat
    /// (#2259, Q7): another computer and the phones get a read-only copy, and undo's delete goes
    /// to them too.
    fn imported_record(source: &Value, chat: &Value) -> Result<(String, Map<String, Value>), String> {
        let text = |k: &str| source.get(k).and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty());
        let provider = text("provider").ok_or("an import without a provider")?;
        let external = text("externalId").ok_or("an import without a source chat id")?;
        let account = text("account").unwrap_or_default();
        let created = chat.get("createdAt").and_then(Value::as_u64).ok_or("an imported chat without a time")?;

        let id = imported_id(provider, account, external, created);

        let mut s = Map::new();
        s.insert("id".into(), json!(id));
        s.insert(
            "title".into(),
            chat.get("title").filter(|t| t.is_string()).cloned().unwrap_or_else(|| json!("Imported chat")),
        );
        s.insert(
            "messages".into(),
            chat.get("messages").filter(|m| m.is_array()).cloned().unwrap_or_else(|| json!([])),
        );
        s.insert("createdAt".into(), json!(created));
        // Never later than the import itself: undo tells an untouched chat by this time, and a
        // source that dates a chat in the future must not make it look changed here.
        let imported_at = source.get("importedAt").and_then(Value::as_u64).unwrap_or(u64::MAX);
        let updated = chat.get("updatedAt").and_then(Value::as_u64).unwrap_or(created).min(imported_at);
        s.insert("updatedAt".into(), json!(updated));
        s.insert("imported".into(), source.clone());

        Ok((id, s))
    }

    /// Stage a chat brought in from another provider's export in `staging`, a batch's own folder
    /// beside the chats, and say which chat it becomes. A staged chat is in no list, no search and
    /// no sync until [`Self::apply_staged`] moves it in. `None` when the chat is here already or
    /// staged already (an export that lists it twice).
    pub fn stage_imported(&self, staging: &Path, source: &Value, chat: &Value) -> Result<Option<String>, String> {
        let (id, s) = Self::imported_record(source, chat)?;
        let staged = staging.join(format!("{id}.json"));
        if self.path(&id).exists() || staged.exists() {
            return Ok(None);
        }

        std::fs::create_dir_all(staging).map_err(|e| format!("could not stage the chat: {e}"))?;
        let text = chat_text(&self.dir, &s, None)?;
        write_atomic(&staged, &text).map_err(|e| format!("could not stage the chat: {e}"))?;
        Ok(Some(id))
    }

    /// Move a staged batch's chats in, each by a rename on the same disk, and say how many came
    /// in. A chat that arrived here meanwhile (another import of the same file) is left as it is.
    pub fn apply_staged(&self, staging: &Path) -> Result<usize, String> {
        let Ok(entries) = std::fs::read_dir(staging) else { return Ok(0) };
        std::fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        let mut moved = 0;

        for entry in entries.flatten() {
            let staged = entry.path();
            let Some(id) = staged.file_stem().and_then(|s| s.to_str()).filter(|id| valid_id(id)).map(str::to_string)
            else {
                continue;
            };

            let fields = std::fs::read_to_string(&staged)
                .ok()
                .and_then(|t| serde_json::from_str::<Value>(&t).ok())
                .and_then(|v| v.as_object().cloned())
                .ok_or_else(|| format!("could not read the staged chat {id}"))?;

            let came_in = self.with_chat(&id, || {
                if self.path(&id).exists() {
                    std::fs::remove_file(&staged).ok();
                    return Ok(false);
                }
                let renamed =
                    std::fs::rename(&staged, self.path(&id)).map_err(|e| format!("could not save the chat: {e}"));
                self.touched(&id);
                renamed?;
                self.note_meta_fields(&fields);
                Ok::<_, String>(true)
            })?;
            moved += usize::from(came_in);
        }

        Ok(moved)
    }

    /// Whether a chat was imported from another provider's export: read-only history.
    pub fn is_imported(&self, id: &str) -> bool {
        self.meta(id).is_some_and(|m| m.get("imported").is_some_and(Value::is_object))
    }

    /// Refuse a change that would turn imported history into something else: a cut transcript, or
    /// a prompt waiting to be sent with it.
    fn keep_imported_as_it_is(&self, id: &str) -> Result<(), String> {
        if self.is_imported(id) { Err(IMPORTED_READ_ONLY.into()) } else { Ok(()) }
    }

    /// Whether this source chat was imported before and is still here. Trimmed as an import trims.
    pub fn has_imported(&self, provider: &str, account: &str, external_id: &str, created_at: u64) -> bool {
        self.path(&imported_id(provider.trim(), account.trim(), external_id.trim(), created_at)).exists()
    }

    /// Undo one import: remove the chats that batch wrote, except any changed since or synced
    /// from another computer. Chats continued from an imported one are chats made here and are
    /// never touched.
    pub fn remove_imported_batch(
        &self,
        batch_id: &str,
        before_delete: impl Fn(&str) -> Result<(), String>,
    ) -> Result<ImportUndo, String> {
        let mut undo = ImportUndo { removed: 0, kept: 0 };
        if batch_id.is_empty() {
            return Ok(undo);
        }

        let listed: Vec<String> = self
            .summaries()
            .iter()
            .filter(|chat| {
                chat.get("imported").and_then(|s| s.get("batchId")).and_then(Value::as_str) == Some(batch_id)
            })
            .filter_map(|chat| chat.get("id").and_then(Value::as_str).map(str::to_string))
            .collect();

        for id in &listed {
            // Decided under the chat's lock from the file as it stands: a pull may have put
            // another computer's copy in place since the list was read.
            let removed = self.with_chat(id, || {
                let Some(meta) = self.meta_raw(id) else { return Ok(None) };
                let Some(source) =
                    meta.get("imported").filter(|s| s.get("batchId").and_then(Value::as_str) == Some(batch_id))
                else {
                    return Ok(None);
                };
                // A copy synced from another computer names it as home (`nekko_cloud::records::home_of`):
                // only that computer undoes it.
                let home = meta.get("home").and_then(|h| h.get("deviceId")).and_then(Value::as_str);
                if home.is_some_and(|d| !d.is_empty()) {
                    return Ok(None);
                }
                // Every write stamps `updatedAt` with the time it was made, and an import writes the
                // source's own (earlier) time: a later stamp means the chat was changed here since.
                let imported_at = source.get("importedAt").and_then(Value::as_f64).unwrap_or(0.0);
                if meta.get("updatedAt").and_then(Value::as_f64).unwrap_or(f64::NAN) > imported_at {
                    return Ok(Some(false));
                }

                before_delete(id)?;
                self.delete_held(id)?;
                Ok::<_, String>(Some(true))
            })?;
            match removed {
                Some(true) => undo.removed += 1,
                Some(false) => undo.kept += 1,
                None => {}
            }
        }

        Ok(undo)
    }

    /// `deleteSession`.
    pub fn delete(&self, id: &str) -> Result<(), String> {
        if !valid_id(id) {
            return Ok(());
        }
        self.with_chat(id, || self.delete_held(id))
    }

    /// Untouched-chat sweeps have a potentially stale view of the draft flag.
    /// Check and delete under the same lock as composer writes, including descendants.
    pub fn delete_tree_without_composer_draft(
        &self,
        id: &str,
        before_delete: impl Fn(&str) -> Result<(), String>,
    ) -> Result<Vec<String>, String> {
        if !valid_id(id) {
            return Err("Invalid chat id.".into());
        }
        self.flush_all();
        let _all = self.all.write().unwrap_or_else(|e| e.into_inner());
        let chats = crate::chat_and_descendants(id, &self.summaries());
        if chats.iter().any(|chat| self.has_composer_draft(chat)) {
            return Err("composer-draft-present: The chat has an unsent composer draft.".into());
        }
        for chat in chats.iter().rev().filter(|chat| valid_id(chat)) {
            before_delete(chat)?;
            self.delete_held(chat)?;
        }
        Ok(chats)
    }

    /// [`delete`](Self::delete) for a caller already inside the chat's lock.
    fn delete_held(&self, id: &str) -> Result<(), String> {
        self.remove_review(id)?;
        self.remove_composer_draft(id)?;
        let removed = match std::fs::remove_file(self.path(id)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        };
        self.touched(id);
        self.forget_meta_fields(id);
        self.release_incognito(id);
        removed
    }

    /// Move to profile, the chat's half (spec/platform/profiles.md): chat
    /// `id` names `profile` from now on, and the fields in [`MOVE_DROPS`] are
    /// taken off it, returned as they were (the Undo's `restore`). `restore`,
    /// when given, is put back afterwards: only [`MOVE_DROPS`] keys are read
    /// from it. `None` when there is no such chat. The only write that
    /// changes `profileId` after a chat is made; `setSessionOptions` cannot.
    pub fn reassign(
        &self,
        id: &str,
        profile: &str,
        drop: bool,
        restore: Option<&Map<String, Value>>,
    ) -> Result<Option<Map<String, Value>>, String> {
        if !valid_id(id) {
            return Ok(None);
        }
        let mut dropped = Map::new();
        let saved = self.patch(id, |s| {
            s.insert("profileId".into(), json!(profile));
            if drop {
                for k in MOVE_DROPS {
                    if let Some(v) = s.shift_remove(*k) {
                        dropped.insert((*k).to_string(), v);
                    }
                }
            }
            for (k, v) in restore.into_iter().flatten() {
                if MOVE_DROPS.contains(&k.as_str()) && !v.is_null() {
                    s.insert(k.clone(), v.clone());
                }
            }
            true
        })?;
        Ok(saved.map(|_| dropped))
    }

    /// Chat `id`'s file was moved out of this store's folder (to another
    /// profile's): forget what is held of it, so it reads as no chat here.
    pub fn released(&self, id: &str) {
        self.discard_deferred(id);
        self.touched(id);
        self.forget_meta_fields(id);
        self.finder.lock().unwrap_or_else(|e| e.into_inner()).forget(id);
    }

    /// Chat `id`'s file was put in this store's folder from outside (another
    /// profile's): list it from now on, and let its `session_meta` events carry its fields.
    pub fn adopted(&self, id: &str) {
        self.touched(id);
        if let Some(Value::Object(s)) = self.get_raw(id) {
            self.note_meta_fields(&s);
        }
    }

    /// `clearSessions`: local calendar boundaries, inclusive on updatedAt.
    pub fn clear(&self, scope: &str) -> Result<usize, String> {
        self.clear_with(scope, |_| Ok(()))
    }

    /// Coordinate host-owned sidecars before removing selected sessions.
    pub fn clear_with(&self, scope: &str, before_delete: impl Fn(&str) -> Result<(), String>) -> Result<usize, String> {
        let cutoff = clear_cutoff(&chrono::Local, chrono::Local::now().timestamp_millis(), scope);
        self.clear_since_with(scope == "all", cutoff, before_delete)
    }

    /// Explicit cutoff for parity fixtures; production computes it locally.
    pub fn clear_since(&self, all: bool, cutoff: f64) -> Result<usize, String> {
        self.clear_since_with(all, cutoff, |_| Ok(()))
    }

    fn clear_since_with(
        &self,
        all: bool,
        cutoff: f64,
        before_delete: impl Fn(&str) -> Result<(), String>,
    ) -> Result<usize, String> {
        // Every chat's writes held; the transcripts are not needed to choose.
        self.flush_all();
        let _all = self.all.write().unwrap_or_else(|e| e.into_inner());
        let mut count = 0;
        for session in self.list_meta_raw() {
            let updated = js::to_number(session.get("updatedAt"));
            if !all
                && !matches!(
                    updated.partial_cmp(&cutoff),
                    Some(std::cmp::Ordering::Equal | std::cmp::Ordering::Greater)
                )
            {
                continue;
            }
            let id = session
                .get("id")
                .and_then(Value::as_str)
                .filter(|id| valid_id(id))
                .ok_or("a session without a valid id")?;
            before_delete(id)?;
            self.delete_held(id)?;

            count += 1;
        }
        Ok(count)
    }

    /// Total chat-owned storage: every regular session JSON and command-log
    /// sidecar, including active chats. The count remains completed chats only.
    /// Symlinks and unrelated files in the sessions folder are not charged.
    pub fn history_usage(&self) -> (u64, usize) {
        let (bytes, _, count) = self.history_usage_impl(true);
        (bytes, count)
    }

    /// Storage settings need bytes (total and pictures), not a completed-chat count.
    /// That lets a measurement skip opening and parsing every transcript.
    pub fn history_bytes(&self) -> (u64, u64) {
        let (bytes, pictures, _) = self.history_usage_impl(false);
        (bytes, pictures)
    }

    fn history_usage_impl(&self, count: bool) -> (u64, u64, usize) {
        let _all = self.all.read().unwrap_or_else(|e| e.into_inner());
        let Ok(entries) = std::fs::read_dir(&self.dir) else { return (0, 0, 0) };
        let mut bytes = 0_u64;
        let mut completed_count = 0_usize;
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = std::fs::symlink_metadata(&path) else { continue };
            if !meta.file_type().is_file() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|name| name.to_str()) else { continue };
            if let Some(id) = name.strip_suffix(".json").filter(|id| valid_id(id)) {
                bytes = bytes.saturating_add(meta.len());
                if count
                    && Self::read(&path)
                        .filter(is_archived)
                        .is_some_and(|session| session.get("id").and_then(Value::as_str) == Some(id))
                {
                    completed_count += 1;
                }
            } else if name.strip_suffix(".commands.log").is_some_and(valid_id) {
                bytes = bytes.saturating_add(meta.len());
            }
        }
        // The chats' pictures, kept beside them (blobs.rs).
        let mut pictures = 0_u64;
        for entry in std::fs::read_dir(crate::blobs::dir(&self.dir)).into_iter().flatten().flatten() {
            if crate::blobs::valid_name(&entry.file_name().to_string_lossy())
                && let Ok(meta) = std::fs::symlink_metadata(entry.path())
                && meta.file_type().is_file()
            {
                pictures = pictures.saturating_add(meta.len());
            }
        }
        (bytes.saturating_add(pictures), pictures, completed_count)
    }

    /// Delete archived chats selected by their `updatedAt`, coordinating the
    /// same host-owned sidecar cleanup as explicit delete and legacy clear.
    /// Protected chats are skipped, for example while a turn is running.
    pub fn clear_history_with(
        &self,
        range: &str,
        protected: impl Fn(&str) -> bool,
        before_delete: impl Fn(&str) -> Result<(), String>,
    ) -> Result<usize, String> {
        self.clear_history_at_with(
            &chrono::Local,
            chrono::Local::now().timestamp_millis(),
            range,
            protected,
            before_delete,
        )
    }

    fn clear_history_at_with<T: chrono::TimeZone>(
        &self,
        zone: &T,
        now_ms: i64,
        range: &str,
        protected: impl Fn(&str) -> bool,
        before_delete: impl Fn(&str) -> Result<(), String>,
    ) -> Result<usize, String> {
        // Validate even when the store is empty.
        history_range_matches(zone, now_ms, range, now_ms as f64)?;
        self.flush_all();
        let _all = self.all.write().unwrap_or_else(|e| e.into_inner());
        let mut count = 0;
        for session in self.list_meta_raw() {
            if !is_archived(&session) {
                continue;
            }
            let Some(updated) = session.get("updatedAt").and_then(Value::as_f64) else { continue };
            if !history_range_matches(zone, now_ms, range, updated)? {
                continue;
            }
            let Some(id) = session.get("id").and_then(Value::as_str).filter(|id| valid_id(id)) else { continue };
            if protected(id) {
                continue;
            }
            before_delete(id)?;
            self.delete_held(id)?;
            count += 1;
        }
        Ok(count)
    }

    /// Compatibility no-op: completed history is retained indefinitely.
    pub fn purge_archived_with(
        &self,
        _now: f64,
        _before_delete: impl Fn(&str) -> Result<(), String>,
    ) -> Result<usize, String> {
        Ok(0)
    }

    /// Compatibility no-op at the current time.
    pub fn purge_archived(&self, before_delete: impl Fn(&str) -> Result<(), String>) -> Result<usize, String> {
        self.purge_archived_with(nekko_js::now_ms() as f64, before_delete)
    }

    /// `forkSession(id, beforeMessageId)`: a new chat holding `id`'s
    /// conversation before `before_message_id` (all of it when that is absent
    /// or not found), with the same folders, brain and options. The source is
    /// not touched. `None` when there is no such chat.
    ///
    /// Keys land where `createSession`'s object literal and the assignments
    /// after it put them, since the file must match the TS byte for byte.
    /// The settings defaults `createSession` reads (`executionMode`,
    /// `gitIsolation`) are always overwritten from the source, so the fork
    /// needs no settings.
    pub fn fork(&self, id: &str, before_message_id: &Value) -> Result<Option<Value>, String> {
        self.with_chat(id, || self.fork_held(id, before_message_id))
    }

    /// [`Self::fork`] of a chat that did not start on this computer (a copy synced from another one, or
    /// an import): the transcript and what protects it, in a chat that otherwise starts as a new one here
    /// does. The source's folders, provider, model, configuration, tools and servers name things on its own
    /// computer, so none of them come along. `folders` are this computer's, the main one first.
    pub fn fork_here(
        &self,
        id: &str,
        before_message_id: &Value,
        folders: &[String],
        settings: &Value,
    ) -> Result<Option<Value>, String> {
        let Some(copy) = self.with_chat(id, || self.fork_fields(id, before_message_id))? else { return Ok(None) };
        let supporting = folders.get(1..).map(|rest| json!(rest));
        let mut s = self.new_chat(folders.first().map(String::as_str), None, supporting.as_ref(), settings, true)?;
        for key in ["title", "titleAuto", "messages", "chatType", "privacy"] {
            if let Some(v) = copy.get(key) {
                s.insert(key.into(), v.clone());
            }
        }
        // What protects the transcript stays with it; this computer's own stricter choice does too.
        for key in ["offline", "cloudOnly", "incognito", "syncOff"] {
            if js::truthy(copy.get(key)) {
                s.insert(key.into(), json!(true));
            }
        }
        if copy.get("readOtherChats") == Some(&json!(false)) {
            s.insert("readOtherChats".into(), json!(false));
        }
        // An offline chat stays on its model: Fusion could move it to a cloud one.
        if js::truthy(s.get("offline")) {
            s.insert("cloudOnly".into(), json!(false));
        }
        if js::truthy(copy.get("offline")) {
            s.insert("autoModel".into(), json!(false));
            s.insert("autoProviderSwitch".into(), json!(false));
        }
        let id = s.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
        self.with_chat(&id, || self.save(&mut s))?;
        Ok(Some(Value::Object(s)))
    }

    fn fork_held(&self, id: &str, before_message_id: &Value) -> Result<Option<Value>, String> {
        let Some(mut s) = self.fork_fields(id, before_message_id)? else { return Ok(None) };
        self.save(&mut s)?;
        Ok(Some(Value::Object(s)))
    }

    /// The chat [`Self::fork`] saves, not yet written.
    fn fork_fields(&self, id: &str, before_message_id: &Value) -> Result<Option<Map<String, Value>>, String> {
        let Some(src) = self.get_raw(id) else { return Ok(None) };
        let Some(src) = src.as_object() else { return Ok(None) };
        let messages = src.get("messages");
        // `beforeMessageId ? findIndex(m => m.id === beforeMessageId) : -1`.
        let cut =
            if js::truthy(Some(before_message_id)) && !before_message_id.is_object() && !before_message_id.is_array() {
                messages
                    .and_then(Value::as_array)
                    .and_then(|list| list.iter().position(|m| m.get("id") == Some(before_message_id)))
            } else {
                None
            };
        let now = nekko_js::now_ms();
        let mut rand = [0u8; 6];
        getrandom::fill(&mut rand).map_err(|e| e.to_string())?;
        let mut s = Map::new();
        s.insert("id".into(), json!(format!("s_{}_{}", base36(now), base64url(&rand))));
        s.insert("title".into(), json!("New chat"));
        if let Some(w) = src.get("workspaceId") {
            s.insert("workspaceId".into(), w.clone());
        }
        // getExecutionMode(src): `executionMode ?? (gitIsolation === false ? 'unified' : 'worktree')`.
        let mode = match src.get("executionMode") {
            Some(m) if !m.is_null() => m.clone(),
            _ if src.get("gitIsolation") == Some(&json!(false)) => json!("unified"),
            _ => json!("worktree"),
        };
        let sandbox = mode == json!("sandbox");
        let isolated = mode == json!("worktree");
        s.insert("executionMode".into(), mode);
        s.insert("gitIsolation".into(), json!(isolated));
        // `supportingWorkspaceIds?.length ? ids : undefined`.
        if let Some(ids) = src.get("supportingWorkspaceIds") {
            let has_length = match ids {
                Value::Array(a) => !a.is_empty(),
                Value::String(t) => !t.is_empty(),
                _ => false,
            };
            if has_length {
                s.insert("supportingWorkspaceIds".into(), ids.clone());
            }
        }
        let kept = match (messages, cut) {
            (Some(Value::Array(list)), Some(i)) => Some(Value::Array(list[..i].to_vec())),
            (Some(m), _) => Some(m.clone()),
            (None, _) => None,
        };
        // Present in the literal; `structuredClone(undefined)` leaves it out.
        s.insert("messages".into(), Value::Null);
        s.insert("createdAt".into(), json!(now));
        s.insert("updatedAt".into(), json!(now));
        if sandbox {
            s.insert("mode".into(), json!("ask"));
        }
        s.insert(
            "title".into(),
            json!(format!("{} (split)", src.get("title").map_or("undefined".into(), js::display))),
        );
        s.insert("titleAuto".into(), json!(false));
        match kept {
            Some(m) => {
                s.insert("messages".into(), m);
            }
            None => {
                s.shift_remove("messages");
            }
        }
        for key in [
            "providerId",
            "modelId",
            "autoModel",
            "autoQuality",
            "mode",
            "thinking",
            "chatType",
            "imageParams",
            "voiceParams",
            "configurationsOpen",
            "voiceParams",
            "attachedPaths",
            "disabledTools",
            "effort",
            "disabledMcpServers",
            "disabledConnectors",
            "memory",
            "guidance",
            "readOtherChats",
            "toolApproach",
            "savedModeId",
            "orchestrationMode",
            // A fork carries the transcript, so it keeps what protects it.
            "offline",
            "cloudOnly",
            "privacy",
            "incognito",
            "syncOff",
            "profileId",
        ] {
            if let Some(v) = src.get(key) {
                s.insert(key.into(), v.clone());
            }
        }
        if sandbox {
            s.insert("mode".into(), json!("ask"));
        }
        Ok(Some(s))
    }

    /// `setSessionOptions`.
    /// `setSessionOptions(id, patch)`: the options it names, and the
    /// execution mode only in an empty, idle chat (a sandbox chat always asks).
    ///
    /// Archiving a chat archives its sub-agents with it, at the same time, so
    /// none of them is left behind as a chat of its own. Restoring it restores
    /// the sub-agents archived with it, not one archived on its own before.
    pub fn set_options(&self, id: &str, patch: &Value) -> Result<Option<Value>, String> {
        if patch.get("archivedAt").is_none() {
            return self.set_own_options(id, patch);
        }
        let result = self.set_archive_options(id, patch);
        if matches!(&result, Ok(Some(_))) {
            let notify = self.archive_notifier.lock().unwrap_or_else(|e| e.into_inner()).clone();
            if let Some(notify) = notify {
                notify();
            }
        }
        result
    }

    fn set_archive_options(&self, id: &str, patch: &Value) -> Result<Option<Value>, String> {
        let archived = |v: Option<&Value>| v.filter(|v| js::truthy(Some(v))).cloned();
        let before = self.meta(id).and_then(|m| archived(m.get("archivedAt")));
        let Some(saved) = self.set_own_options(id, patch)? else { return Ok(None) };
        let after = archived(saved.get("archivedAt"));
        let summaries = self.summaries();
        let field = |kid: &str, key: &str| {
            summaries
                .iter()
                .find(|s| s.get("id").and_then(Value::as_str) == Some(kid))
                .and_then(|s| s.get(key))
                .cloned()
        };
        // Parents come before their sub-agents here, so a restore only goes
        // down through the ones that came back with this chat.
        let mut restored = std::collections::HashSet::from([id.to_string()]);
        for kid in crate::chat_and_descendants(id, &summaries).iter().skip(1) {
            let theirs = archived(field(kid, "archivedAt").as_ref());
            let next = match (&after, &theirs) {
                (Some(at), None) => at.clone(),
                (None, Some(t)) if before.as_ref() == Some(t) => {
                    let parent = field(kid, "parentSessionId");
                    if !parent.as_ref().and_then(Value::as_str).is_some_and(|p| restored.contains(p)) {
                        continue;
                    }
                    restored.insert(kid.clone());
                    Value::Null
                }
                _ => continue,
            };
            self.set_own_options(kid, &json!({ "archivedAt": next }))?;
        }
        Ok(Some(saved))
    }

    fn set_own_options(&self, id: &str, patch: &Value) -> Result<Option<Value>, String> {
        let patch = patch.as_object().cloned().unwrap_or_default();
        if let Some(m) = patch.get("executionMode")
            && !matches!(m.as_str(), Some("sandbox" | "worktree" | "unified"))
        {
            return Err("Invalid execution mode".into());
        }
        if patch.get("orchestrationMode").is_some_and(|v| !valid_strategy(v)) {
            return Err("Invalid orchestration mode".into());
        }
        if patch.get("orchestrate").is_some_and(|v| !v.is_boolean()) {
            return Err("Orchestrate must be on or off".into());
        }
        if patch.get("automationAnswers").is_some_and(|v| !v.is_object()) {
            return Err("The answers to drafted automations must be listed by call".into());
        }
        for key in ["approachSkills", "savedPromptIds"] {
            if let Some(v) = patch.get(key) {
                check_name_list(key, v)?;
            }
        }
        if patch.get("interpret").is_some_and(|v| !v.is_null() && !nekko_js::interpret::is_pair(v)) {
            return Err("Pick two different languages to translate between".into());
        }
        if patch.contains_key("sandbox") {
            return Err("Sandbox setup requires the setup route".into());
        }
        self.update_if(id, |s| {
            let current = execution_mode(Some(s));
            let next = match patch.get("executionMode") {
                Some(m) => m.clone(),
                None if s.get("executionMode").and_then(Value::as_str) == Some("sandbox") => json!("sandbox"),
                None => match patch.get("gitIsolation") {
                    Some(g) => json!(if js::truthy(Some(g)) { "worktree" } else { "unified" }),
                    None => current.clone(),
                },
            };
            let busy = js::truthy(s.get("activeRun"))
                || s.get("messages").and_then(Value::as_array).is_some_and(|m| !m.is_empty())
                || js::truthy(s.get("sandbox"));
            if next != current && busy {
                return Err("Execution mode can only change in an empty, idle chat. Create a new chat.".into());
            }
            if next == "sandbox" {
                s.insert("mode".into(), json!("ask"));
                s.shift_remove("gitWorktrees");
            }
            let mode_patch = patch.contains_key("executionMode") || patch.contains_key("gitIsolation");
            let set_mode = |s: &mut Map<String, Value>| {
                s.insert("executionMode".into(), next.clone());
                s.insert("gitIsolation".into(), json!(next == "worktree"));
            };
            if mode_patch {
                set_mode(s);
            }
            // A client that still sets `workMode` (an older phone) gets the retired mode's skills added to the
            // chat's; `default` changes nothing. The merged list holds to the same limits as one sent whole.
            let mut patch = patch.clone();
            nekko_js::work_modes::migrate_patch(&mut patch, s.get("approachSkills"));
            if let Some(v) = patch.get("approachSkills") {
                check_name_list("approachSkills", v)?;
            }
            // An explicit choice replaces the old opt-in playbook. Legacy
            // clients cannot override a native chat's No subagents choice.
            if patch.contains_key("orchestrationMode") || s.contains_key("orchestrationMode") {
                patch.shift_remove("orchestrate");
                s.shift_remove("orchestrate");
            }
            // Stage controls own only the fields edited, never another window's settings.
            if let Some(fields) = patch.shift_remove("imageFields") {
                let fields = fields.as_object().ok_or("Invalid picture settings")?;
                let params = s.entry("imageParams").or_insert_with(|| json!({}));
                let params = params.as_object_mut().ok_or("Invalid picture settings")?;
                for (key, value) in fields {
                    match key.as_str() {
                        "videoFrames" | "modelId" if value.is_null() => {
                            params.shift_remove(key);
                            continue;
                        }
                        "modelId" if value.is_string() => {}
                        "steps" | "cfgScale" | "seed" if value.is_number() => {}
                        "width" | "height" | "videoFrames"
                            if value.as_u64().is_some_and(|v| (1..=16384).contains(&v)) => {}
                        _ => return Err("Invalid picture setting".into()),
                    }
                    params.insert(key.clone(), value.clone());
                }
            }
            // A decoded first frame owns only the shape, not a stale window's model or length.
            if let Some(shape) = patch.shift_remove("imageShape") {
                let params = s.entry("imageParams").or_insert_with(|| json!({}));
                let params = params.as_object_mut().ok_or("Invalid image settings")?;
                for key in ["width", "height"] {
                    let value = shape[key].as_u64().filter(|v| (1..=16384).contains(v)).ok_or("Invalid image shape")?;
                    params.insert(key.into(), json!(value));
                }
            }
            // Only the options this signature names: the patch arrives over the wire.
            for (k, v) in &patch {
                // Added to the ones there: a phone and the computer may answer different cards at once (#5804).
                if k == "automationAnswers"
                    && let (Some(new), Some(Value::Object(kept))) = (v.as_object(), s.get_mut(k))
                {
                    kept.extend(new.iter().map(|(call, a)| (call.clone(), a.clone())));
                    continue;
                }
                if OPTION_KEYS.contains(&k.as_str()) {
                    let mut v = v.clone();
                    // A phone does not know a clip's length, so one it leaves out is kept; null takes it away.
                    if k == "imageParams"
                        && let Some(new) = v.as_object_mut()
                    {
                        let kept = s.get(k).and_then(|p| p.get("videoFrames")).cloned();
                        if let Some(frames) = new.shift_remove("videoFrames").or(kept).filter(|f| !f.is_null()) {
                            new.insert("videoFrames".into(), frames);
                        }
                    }
                    s.insert(k.clone(), v);
                }
            }
            if mode_patch {
                set_mode(s);
            }
            if execution_mode(Some(s)) == "sandbox" {
                s.insert("mode".into(), json!("ask"));
            }
            // A title the user typed is theirs; the auto-title pass may not overwrite it.
            if patch.contains_key("title") {
                s.insert("titleAuto".into(), json!(false));
            }
            // Record when the pin changed so the per-device pins record can carry the right
            // timestamp for LWW merge across devices (decision 0139).
            if patch.contains_key("pinned") {
                s.insert("pinChangedAt".into(), json!(nekko_js::now_ms()));
            }
            // Archive and restore are independent decisions, not the age of the transcript.
            // Keep a clock even for null (restore), and advance it on same-millisecond changes.
            if patch.contains_key("archivedAt") {
                let previous = s.get("archiveChangedAt").and_then(Value::as_f64).unwrap_or(0.0);
                let at = (nekko_js::now_ms() as f64).max(previous + 1.0);
                s.insert("archiveChangedAt".into(), json!(at));
            }
            Ok(true)
        })
    }

    /// Apply a pin decision that arrived from the cross-device pins merge (decision 0139).
    /// Sets `pinned` and `pinChangedAt` to the merge-winning values on one of this computer's own
    /// chats. Saving bumps `updatedAt`, so the chat record goes up again carrying the pin. (A copy
    /// of another computer's chat is written with `put_synced` instead, keeping its `updatedAt`.)
    /// Returns the updated chat value, or `None` when the chat does not exist.
    pub fn apply_synced_pin(&self, id: &str, pinned: bool, pin_changed_at: f64) -> Result<Option<Value>, String> {
        self.update_if(id, |s| {
            let cur = s.get("pinned").and_then(Value::as_bool).unwrap_or(false);
            let cur_at = s.get("pinChangedAt").and_then(Value::as_f64).unwrap_or(0.0);
            if cur == pinned && (cur_at - pin_changed_at).abs() < 1.0 {
                return Ok(false);
            }
            s.insert("pinned".into(), json!(pinned));
            s.insert("pinChangedAt".into(), json!(pin_changed_at));
            Ok(true)
        })
    }

    /// What chat admission saves after it provisions a worktree chat's
    /// checkouts (`saveSession` of the chat with its new `gitWorktrees`),
    /// written over the chat as it is on disk now.
    pub fn set_git_worktrees(&self, id: &str, worktrees: &Value) -> Result<Option<Value>, String> {
        self.patch(id, |s| {
            s.insert("gitWorktrees".into(), worktrees.clone());
            true
        })
    }

    /// The repository the chat was found to work in (`workspace:chatProject`),
    /// kept on the chat without moving its `updatedAt`: finding it is not a
    /// change the user made, so the chat keeps its place in every list.
    pub fn set_chat_project(&self, id: &str, project: &Value) -> Result<(), String> {
        self.with_chat(id, || {
            let Some(Value::Object(mut s)) = self.get_raw(id) else { return Ok(()) };
            if project.is_null() {
                s.remove("chatProject");
            } else {
                s.insert("chatProject".into(), project.clone());
            }
            self.write_text(id, &chat_text(&self.dir, &s, None)?)?;
            self.note_meta_fields(&s);
            Ok(())
        })
    }

    /// `setContextPrefs`: the chat's include and pin choices, as given.
    pub fn set_context_prefs(&self, id: &str, prefs: &Value) -> Result<Option<Value>, String> {
        self.patch(id, |s| {
            s.insert("contextPrefs".into(), prefs.clone());
            true
        })
    }

    /// `configureSandbox`'s change to the chat (execution-router.ts): only an
    /// empty, idle, unconfigured chat becomes a sandbox chat, pinned to a
    /// digest image and to the folders it has now, in ask mode and without
    /// worktrees. The image check is the router's (`^\S+@sha256:[a-f0-9]{64}$`).
    pub fn configure_sandbox(&self, id: &str, image: &str, identity: &str, now: f64) -> Result<Value, String> {
        let mut failure: Option<&str> = None;
        let pinned = image.rsplit_once("@sha256:").is_some_and(|(name, digest)| {
            !name.is_empty()
                && !name.chars().any(char::is_whitespace)
                && digest.len() == 64
                && digest.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        });
        let out = self.patch(id, |s| {
            let has_messages = s.get("messages").and_then(Value::as_array).is_some_and(|m| !m.is_empty());
            if js::truthy(s.get("activeRun")) || js::truthy(s.get("sandbox")) || has_messages {
                failure = Some("Sandbox setup is immutable and requires an empty, idle, unconfigured session");
                return false;
            }
            if !pinned {
                failure = Some("A digest-pinned, already installed Linux image is required");
                return false;
            }
            let mut ids: Vec<Value> = Vec::new();
            if let Some(w) = s.get("workspaceId").filter(|w| js::truthy(Some(w))) {
                ids.push(w.clone());
            }
            for w in s.get("supportingWorkspaceIds").and_then(Value::as_array).cloned().unwrap_or_default() {
                if js::truthy(Some(&w)) && !ids.contains(&w) {
                    ids.push(w);
                }
            }
            s.insert("executionMode".into(), json!("sandbox"));
            s.insert("gitIsolation".into(), json!(false));
            // A whole millisecond count is written as an integer, as JSON.stringify does.
            let at =
                if now.fract() == 0.0 && now.abs() < 9_007_199_254_740_992.0 { json!(now as i64) } else { json!(now) };
            let mut sandbox =
                json!({ "image": image, "identity": identity, "configuredAt": at, "sourceWorkspaceIds": ids });
            // Repositories that are not on this computer go into the sandbox itself (#2561).
            if let Some(repos) = s.get("sandboxRepos").filter(|r| r.as_array().is_some_and(|a| !a.is_empty())) {
                sandbox["sourceRepos"] = repos.clone();
            }
            s.insert("sandbox".into(), sandbox);
            s.insert("mode".into(), json!("ask"));
            s.shift_remove("gitWorktrees");
            true
        })?;
        if let Some(e) = failure {
            return Err(e.into());
        }
        out.ok_or_else(|| "Session not found".to_string())
    }

    /// A sandbox chat's repositories that live only in its sandbox (#2561):
    /// set before the sandbox is made, frozen into its identity after.
    pub fn set_sandbox_repos(&self, id: &str, repos: &Value) -> Result<Value, String> {
        let mut failure = None;
        let out = self.patch(id, |s| {
            if js::truthy(s.get("sandbox")) {
                failure = Some(
                    "This sandbox is already set up with its folders. Start a new sandbox chat to add a repository.",
                );
                return false;
            }
            if repos.as_array().is_some_and(|a| !a.is_empty()) {
                s.insert("sandboxRepos".into(), repos.clone());
            } else {
                s.shift_remove("sandboxRepos");
            }
            true
        })?;
        if let Some(e) = failure {
            return Err(e.into());
        }
        out.ok_or_else(|| "Session not found".to_string())
    }

    /// `setSessionWorkspace`.
    pub fn set_workspace(&self, id: &str, workspace_id: Option<&str>) -> Result<Option<Value>, String> {
        self.patch(id, |s| {
            match workspace_id {
                Some(w) => s.insert("workspaceId".into(), json!(w)),
                None => s.shift_remove("workspaceId"),
            };
            if let Some(Value::Array(sup)) = s.get("supportingWorkspaceIds").cloned()
                && !sup.is_empty()
            {
                let kept: Vec<Value> = sup.into_iter().filter(|w| w.as_str() != workspace_id).collect();
                if kept.is_empty() {
                    s.shift_remove("supportingWorkspaceIds");
                } else {
                    s.insert("supportingWorkspaceIds".into(), Value::Array(kept));
                }
            }
            true
        })
    }

    /// `setSpecMethodology(sessionId, id)`: `id` already resolved to a known
    /// methodology. `None` when there is no such chat.
    pub fn set_spec_methodology(&self, id: &str, methodology: &Value) -> Result<Option<Value>, String> {
        let methodology = methodology.clone();
        self.patch(id, |s| {
            s.insert("specMethodology".into(), methodology);
            true
        })
    }

    /// What `removeWorkspace` in host.ts does to a chat using a folder whose
    /// access is revoked: the primary cleared when it is that folder, the
    /// folder dropped from the supporting list (an emptied list stays `[]`).
    /// `None` when there is no such chat.
    pub fn revoke_workspace(&self, id: &str, workspace_id: &str) -> Result<Option<Value>, String> {
        self.patch(id, |s| {
            if s.get("workspaceId").and_then(Value::as_str) == Some(workspace_id) {
                s.shift_remove("workspaceId");
            }
            if let Some(Value::Array(sup)) = s.get("supportingWorkspaceIds").cloned() {
                let kept: Vec<Value> = sup.into_iter().filter(|w| w.as_str() != Some(workspace_id)).collect();
                s.insert("supportingWorkspaceIds".into(), Value::Array(kept));
            }
            true
        })
    }

    /// `setSessionSupportingWorkspaces`: unique, non-empty, never the primary.
    pub fn set_supporting(&self, id: &str, ids: &Value) -> Result<Option<Value>, String> {
        let wanted: Vec<String> =
            ids.as_array().into_iter().flatten().filter_map(|v| v.as_str()).map(str::to_string).collect();
        self.patch(id, |s| {
            let primary = s.get("workspaceId").and_then(Value::as_str).map(str::to_string);
            let mut next: Vec<String> = Vec::new();
            for w in wanted {
                if !w.is_empty() && Some(&w) != primary.as_ref() && !next.contains(&w) {
                    next.push(w);
                }
            }
            if next.is_empty() {
                s.shift_remove("supportingWorkspaceIds");
            } else {
                s.insert("supportingWorkspaceIds".into(), json!(next));
            }
            true
        })
    }

    /// `setSessionAttachments`.
    pub fn set_attachments(&self, id: &str, paths: &Value) -> Result<Option<Value>, String> {
        let paths = paths.clone();
        self.patch(id, |s| {
            s.insert("attachedPaths".into(), paths);
            true
        })
    }

    /// `setSpecLinked`.
    pub fn set_spec_linked(&self, id: &str, linked: &Value) -> Result<Option<Value>, String> {
        let linked = linked.clone();
        self.patch(id, |s| {
            s.insert("specLinked".into(), linked);
            true
        })
    }

    /// `truncateSession`: drop a message and everything after it.
    pub fn truncate(&self, id: &str, message_id: &Value) -> Result<Option<Value>, String> {
        self.keep_imported_as_it_is(id)?;
        let message_id = message_id.clone();
        self.patch(id, |s| {
            if let Some(Value::Array(messages)) = s.get_mut("messages")
                && let Some(i) = messages.iter().position(|m| m.get("id") == Some(&message_id))
            {
                messages.truncate(i);
            }
            true
        })
    }

    /// `queuePrompt`: a blank prompt changes nothing and is not saved.
    pub fn queue(&self, id: &str, input: &Value) -> Result<Option<Value>, String> {
        self.keep_imported_as_it_is(id)?;
        // A resend of a prompt this chat already took (a phone's outbox) changes nothing.
        let client_id = client_message_id_of(input.get("clientMessageId")).map(str::to_string);
        let item = match input {
            Value::String(text) => {
                let text = js::trim(text).to_string();
                if text.is_empty() { None } else { Some(json!(text)) }
            }
            Value::Object(obj) => {
                let text = obj.get("text").and_then(Value::as_str).map(js::trim).unwrap_or_default().to_string();
                let images: Vec<Value> = obj
                    .get("images")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter(|v| matches!(v.as_str(), Some(s) if !s.is_empty())).cloned().collect())
                    .unwrap_or_default();
                let skill = obj.get("skill").cloned();
                if text.is_empty() && images.is_empty() && skill.is_none() {
                    None
                } else if images.is_empty() && skill.is_none() {
                    Some(json!(text))
                } else {
                    let mut out = serde_json::Map::new();
                    out.insert("text".into(), json!(text));
                    if !images.is_empty() {
                        out.insert("images".into(), Value::Array(images));
                    }
                    if let Some(skill) = skill {
                        out.insert("skill".into(), skill);
                    }
                    Some(Value::Object(out))
                }
            }
            _ => None,
        };
        self.patch(id, |s| {
            if has_client_message_id(s.get("clientMessageIds"), client_id.as_deref()) {
                return false;
            }
            let Some(item) = item.clone() else { return false };
            let mut q = s.get("queue").and_then(Value::as_array).cloned().unwrap_or_default();
            q.push(item);
            s.insert("queue".into(), Value::Array(q));
            if let Some(cid) = &client_id {
                let ids = remember_client_message_ids(s.get("clientMessageIds"), std::slice::from_ref(cid));
                s.insert("clientMessageIds".into(), ids);
            }
            true
        })
    }

    /// `dequeuePrompt`: a chat with no queue comes back unchanged and unsaved.
    pub fn dequeue(&self, id: &str, index: &Value) -> Result<Option<Value>, String> {
        let index = index.as_f64();
        self.patch(id, |s| {
            let Some(Value::Array(q)) = s.get("queue").cloned() else { return false };
            let kept: Vec<Value> =
                q.into_iter().enumerate().filter(|(i, _)| Some(*i as f64) != index).map(|(_, v)| v).collect();
            s.insert("queue".into(), Value::Array(kept));
            true
        })
    }

    /// The messages an agent can read at its next step: the queue's head, up to
    /// the first with photos or a skill, which waits for a turn of its own so
    /// nothing overtakes it. Taken off the queue, so none runs twice.
    pub fn take_queued_text(&self, id: &str) -> Result<Vec<String>, String> {
        let waiting = |s: &Map<String, Value>| s.get("queue").and_then(Value::as_array).is_some_and(|q| !q.is_empty());
        if !self.meta(id).is_some_and(|m| waiting(&m.fields)) {
            return Ok(Vec::new());
        }
        let mut taken = Vec::new();
        self.patch(id, |s| {
            let q = s.get("queue").and_then(Value::as_array).cloned().unwrap_or_default();
            taken = q.iter().map_while(plain_text).map(str::to_string).collect();
            s.insert("queue".into(), Value::Array(q[taken.len()..].to_vec()));
            !taken.is_empty()
        })?;
        Ok(taken)
    }

    /// `editQueuedPrompt`: change or remove the queued prompt at `index`, only
    /// while it still shows the text the editor saw (`edit.expect`). A missing
    /// `text`, or a blank one with no photos, removes it; a skill's prompt can
    /// only be removed. A stale edit changes nothing and is an error.
    pub fn edit_queued(&self, id: &str, index: &Value, edit: &Value) -> Result<Option<Value>, String> {
        let stale = || "That queued prompt already started or changed.".to_string();
        let index = index.as_f64().filter(|i| i.fract() == 0.0 && *i >= 0.0).map(|i| i as usize);
        let expect = edit.get("expect").and_then(Value::as_str).map(str::to_string);
        let text = edit.get("text").and_then(Value::as_str).map(|t| js::trim(t).to_string());
        let mut failure: Option<String> = None;
        let out = self.patch(id, |s| {
            let q = s.get("queue").and_then(Value::as_array).cloned().unwrap_or_default();
            let Some((i, item)) = index.and_then(|i| q.get(i).map(|item| (i, item.clone()))) else {
                failure = Some(stale());
                return false;
            };
            let shown = item.as_str().or_else(|| item.get("text").and_then(Value::as_str));
            if expect.is_none() || shown != expect.as_deref() {
                failure = Some(stale());
                return false;
            }
            let count = |k: &str| item.get(k).and_then(Value::as_array).map_or(0, Vec::len);
            let photos = count("images") + count("videos");
            if text.is_some() && item.is_object() && item.get("skill").is_some_and(|v| !v.is_null()) {
                failure = Some("A skill’s queued prompt can only be removed.".into());
                return false;
            }
            let next: Vec<Value> = match &text {
                Some(t) if !t.is_empty() || photos > 0 => q
                    .into_iter()
                    .enumerate()
                    .map(|(j, v)| {
                        if j != i {
                            return v;
                        }
                        match v {
                            Value::Object(mut o) => {
                                o.insert("text".into(), json!(t));
                                Value::Object(o)
                            }
                            _ => json!(t),
                        }
                    })
                    .collect(),
                _ => q.into_iter().enumerate().filter(|(j, _)| *j != i).map(|(_, v)| v).collect(),
            };
            s.insert("queue".into(), Value::Array(next));
            true
        })?;
        match failure {
            Some(e) => Err(e),
            None => Ok(out),
        }
    }

    /// `applyAutoTitle(id, title)`: land a generated title, unless the user
    /// named the chat meanwhile (`titleAuto` no longer `true`). Landing it also
    /// ends generation. `Ok(true)` when it was written.
    pub fn set_auto_title(&self, id: &str, title: &str) -> Result<bool, String> {
        let mut landed = false;
        self.patch(id, |s| {
            if s.get("titleAuto") != Some(&Value::Bool(true)) {
                return false;
            }
            s.insert("title".into(), json!(title));
            s.insert("titleAuto".into(), json!(false));
            landed = true;
            true
        })?;
        Ok(landed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_configurations_panel_state_is_a_session_option_the_store_keeps() {
        assert!(OPTION_KEYS.contains(&"configurationsOpen"));
        assert!(USER_FIELDS.contains(&"configurationsOpen"));
        let dir = std::env::temp_dir().join(format!("nekko-config-open-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let s = SessionStore::new(&dir);
        let id = s.create(None).unwrap()["id"].as_str().unwrap().to_string();
        let saved = s.set_options(&id, &json!({ "chatType": "voice", "configurationsOpen": false })).unwrap().unwrap();
        assert_eq!(saved["configurationsOpen"], false);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn pick_lists_reject_empty_repeated_and_too_many() {
        assert!(check_name_list("approachSkills", &json!([])).is_ok());
        assert!(check_name_list("approachSkills", &json!(["a", "b"])).is_ok());
        assert!(check_name_list("approachSkills", &json!(["a", ""])).is_err());
        assert!(check_name_list("approachSkills", &json!(["a", "  "])).is_err());
        assert!(check_name_list("approachSkills", &json!(["a", "a"])).unwrap_err().contains("twice"));
        assert!(check_name_list("savedPromptIds", &json!(["a", 1])).is_err());
        assert!(check_name_list("savedPromptIds", &json!("a")).is_err());
        let fifty: Vec<String> = (0..MAX_PICKED).map(|i| format!("p{i}")).collect();
        assert!(check_name_list("savedPromptIds", &json!(fifty)).is_ok());
        let over: Vec<String> = (0..=MAX_PICKED).map(|i| format!("p{i}")).collect();
        assert!(check_name_list("savedPromptIds", &json!(over)).unwrap_err().contains("at most 50"));
    }

    fn import_fixture() -> (Value, Value) {
        let source = json!({
            "provider": "grok", "account": "acct-1", "externalId": "conv-1",
            "format": "grok-export-2026-11", "batchId": "b1", "importedAt": 1_795_000_000_000u64
        });
        let chat = json!({
            "title": "Bread hydration",
            "createdAt": 1_790_000_000_000u64,
            "updatedAt": 1_790_000_060_000u64,
            "messages": [
                {"id": "m1", "role": "user", "content": "What hydration?", "createdAt": 1_790_000_000_000u64},
                {"id": "m2", "role": "assistant", "content": "About 70 percent.", "createdAt": 1_790_000_060_000u64}
            ]
        });
        (source, chat)
    }

    impl SessionStore {
        /// One imported chat staged and applied on its own, as a batch of one.
        fn put_imported(&self, source: &Value, chat: &Value) -> Result<Option<String>, String> {
            let staging = self.dir.with_file_name(format!("staging-{}", nekko_js::now_ms()));
            let staged = self.stage_imported(&staging, source, chat);
            let applied = staged.as_ref().map_or(Ok(0), |_| self.apply_staged(&staging));
            std::fs::remove_dir_all(&staging).ok();
            match (staged?, applied?) {
                (Some(id), 1) => Ok(Some(id)),
                _ => Ok(None),
            }
        }
    }

    #[test]
    fn a_staged_chat_stays_out_of_the_list_until_its_batch_is_applied() {
        let dir = std::env::temp_dir().join(format!("nekko-import-staged-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = SessionStore::new(&dir);
        let (source, chat) = import_fixture();
        let (first, second) = (dir.join("staging-1"), dir.join("staging-2"));

        let id = store.stage_imported(&first, &source, &chat).unwrap().expect("staged");

        assert!(store.summaries().is_empty(), "staged is not in the list");
        assert!(store.get(&id).is_none());
        assert_eq!(store.stage_imported(&first, &source, &chat).unwrap(), None, "listed twice in one export");
        assert_eq!(store.stage_imported(&second, &source, &chat).unwrap(), Some(id.clone()), "another batch");

        assert_eq!(store.apply_staged(&first).unwrap(), 1);

        assert_eq!(store.summaries().len(), 1);
        assert_eq!(store.get(&id).unwrap()["imported"], source);
        assert_eq!(std::fs::read_dir(&first).unwrap().count(), 0, "nothing left staged");
        assert_eq!(store.apply_staged(&second).unwrap(), 0, "here already: the first batch's copy stays");
        assert_eq!(store.stage_imported(&first, &source, &chat).unwrap(), None, "here already");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn an_imported_chat_keeps_its_source_and_times_and_syncs_like_any_chat() {
        let dir = std::env::temp_dir().join(format!("nekko-import-put-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = SessionStore::new(&dir);
        let (source, chat) = import_fixture();

        let id = store.put_imported(&source, &chat).unwrap().expect("a new chat");

        assert!(valid_id(&id));
        let saved = store.get(&id).unwrap();
        assert_eq!(saved["imported"], source);
        assert_eq!(saved["title"], "Bread hydration");
        assert_eq!(saved["createdAt"], 1_790_000_000_000u64);
        assert_eq!(saved["updatedAt"], 1_790_000_060_000u64, "the source's time, not now");
        assert!(saved.get("syncOff").is_none(), "synced like any chat (#2259, Q7)");
        assert_eq!(saved["messages"], chat["messages"]);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn importing_the_same_source_chat_twice_writes_it_once() {
        let dir = std::env::temp_dir().join(format!("nekko-import-twice-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = SessionStore::new(&dir);
        let (source, chat) = import_fixture();
        let first = store.put_imported(&source, &chat).unwrap();
        let mut later = source.clone();
        later["batchId"] = json!("b2");

        assert_eq!(store.put_imported(&later, &chat).unwrap(), None);

        assert_eq!(store.summaries().len(), 1);
        assert_eq!(store.get(&first.unwrap()).unwrap()["imported"]["batchId"], "b1", "the first import is untouched");
        let mut other_account = source.clone();
        other_account["account"] = json!("acct-2");
        assert!(store.put_imported(&other_account, &chat).unwrap().is_some(), "another account's chat is its own chat");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_source_chat_is_known_once_it_has_been_imported() {
        let dir = std::env::temp_dir().join(format!("nekko-import-known-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = SessionStore::new(&dir);
        let (source, chat) = import_fixture();
        let created = chat["createdAt"].as_u64().unwrap();

        assert!(!store.has_imported("grok", "acct-1", "conv-1", created));

        store.put_imported(&source, &chat).unwrap();

        assert!(store.has_imported("grok", "acct-1", "conv-1", created));
        assert!(store.has_imported(" grok", "acct-1 ", " conv-1 ", created), "trimmed as the import trims them");
        assert!(!store.has_imported("grok", "acct-2", "conv-1", created), "another account's chat");
        assert!(!store.has_imported("grok", "acct-1", "conv-2", created));
        assert!(!store.has_imported("chatgpt", "acct-1", "conv-1", created));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn an_import_without_a_source_id_is_refused() {
        let dir = std::env::temp_dir().join(format!("nekko-import-bad-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = SessionStore::new(&dir);
        let (mut source, chat) = import_fixture();
        source["externalId"] = json!("");

        assert!(store.put_imported(&source, &chat).is_err());

        assert!(store.summaries().is_empty());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_chat_saved_with_a_work_mode_reads_as_its_skills_and_stays_that_way() {
        let dir = std::env::temp_dir().join(format!("nekko-workmode-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = SessionStore::new(&dir);
        let id = store.create(None).unwrap()["id"].as_str().unwrap().to_string();
        // A file as an older build wrote it.
        let path = dir.join("sessions").join(format!("{id}.json"));
        let mut raw: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        raw["workMode"] = json!("better-review");
        raw["approachSkills"] = json!(["review", "mine"]);
        std::fs::write(&path, serde_json::to_vec(&raw).unwrap()).unwrap();
        let read = SessionStore::new(&dir).get(&id).unwrap();
        assert!(read.get("workMode").is_none());
        assert_eq!(read["approachSkills"], json!(["review", "mine", "security-review"]));
        // Any save writes the migrated chat back, and reading it again changes nothing.
        let saved = store.set_options(&id, &json!({ "title": "x" })).unwrap().unwrap();
        assert_eq!(saved["approachSkills"], read["approachSkills"]);
        let on_disk: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert!(on_disk.get("workMode").is_none());
        assert_eq!(store.get(&id).unwrap()["approachSkills"], read["approachSkills"]);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn an_older_client_setting_a_work_mode_adds_its_skills_and_default_changes_nothing() {
        let dir = std::env::temp_dir().join(format!("nekko-workmode-patch-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = SessionStore::new(&dir);
        let id = store.create(None).unwrap()["id"].as_str().unwrap().to_string();
        store.set_options(&id, &json!({ "approachSkills": ["mine"] })).unwrap();
        let saved = store.set_options(&id, &json!({ "workMode": "best-output" })).unwrap().unwrap();
        assert_eq!(saved["approachSkills"], json!(["mine", "plan"]));
        assert!(saved.get("workMode").is_none());
        let again = store.set_options(&id, &json!({ "workMode": "best-output" })).unwrap().unwrap();
        assert_eq!(again["approachSkills"], json!(["mine", "plan"]), "twice adds nothing");
        let off = store.set_options(&id, &json!({ "workMode": "default" })).unwrap().unwrap();
        assert_eq!(off["approachSkills"], json!(["mine", "plan"]), "default is a no-op");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_new_chat_from_a_saved_mode_drops_its_work_mode_and_ignores_default_skills() {
        let dir = std::env::temp_dir().join(format!("nekko-workmode-new-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = SessionStore::new(&dir);
        let base = json!({ "executionMode": "worktree", "mode": "guardrails", "offline": false, "incognito": false, "disabledTools": [] });
        let with = |extra: Value| {
            let mut o = base.clone();
            for (k, v) in extra.as_object().unwrap() {
                o[k] = v.clone();
            }
            o
        };
        let mode = |options: Value| json!({ "defaultSavedModeId": "m", "savedModes": [{ "id": "m", "name": "M", "icon": "bolt", "options": options }] });
        // A work mode in a saved mode is ignored, not turned into skills.
        let chat = store
            .create_with_mode_defaults(None, None, None, &mode(with(json!({ "workMode": "better-review" }))), false)
            .unwrap();
        assert!(chat.get("approachSkills").is_none());
        assert!(chat.get("workMode").is_none());
        // A saved mode that lists skills sets them.
        let chat = store
            .create_with_mode_defaults(None, None, None, &mode(with(json!({ "approachSkills": ["plan"] }))), false)
            .unwrap();
        assert_eq!(chat["approachSkills"], json!(["plan"]));
        // The new-chat defaults' skills are ignored: a new chat starts with none.
        let mut settings = mode(with(json!({})));
        settings["defaultSessionOptions"] = json!({ "approachSkills": ["from-defaults"], "workMode": "design" });
        let chat = store.create_with_mode_defaults(None, None, None, &settings, true).unwrap();
        assert!(chat.get("approachSkills").is_none());
        assert!(chat.get("workMode").is_none());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn picked_skills_and_saved_prompts_are_saved_and_read_back() {
        let dir = std::env::temp_dir().join(format!("nekko-picks-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = SessionStore::new(&dir);
        let id = store.create(None).unwrap()["id"].as_str().unwrap().to_string();
        let saved = store
            .set_options(&id, &json!({ "approachSkills": ["nyaa"], "savedPromptIds": ["p1", "p2"] }))
            .unwrap()
            .unwrap();
        assert_eq!(saved["savedPromptIds"], json!(["p1", "p2"]));
        let read = store.get(&id).unwrap();
        assert_eq!(read["approachSkills"], json!(["nyaa"]));
        assert_eq!(read["savedPromptIds"], json!(["p1", "p2"]));
        assert!(store.set_options(&id, &json!({ "savedPromptIds": ["p1", "p1"] })).is_err());
        assert_eq!(store.get(&id).unwrap()["savedPromptIds"], json!(["p1", "p2"]), "a refused write changes nothing");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn answers_to_drafted_automations_add_up() {
        let dir = std::env::temp_dir().join(format!("nekko-answers-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = SessionStore::new(&dir);
        let id = store.create(None).unwrap()["id"].as_str().unwrap().to_string();
        let on = json!({ "did": "on", "workflowId": "wf" });
        store.set_options(&id, &json!({ "automationAnswers": { "a": on } })).unwrap();
        let saved = store.set_options(&id, &json!({ "automationAnswers": { "b": { "did": "dismissed" } } })).unwrap();
        assert_eq!(saved.unwrap()["automationAnswers"], json!({ "a": on, "b": { "did": "dismissed" } }));
        let saved = store.set_options(&id, &json!({ "automationAnswers": { "b": on } })).unwrap();
        assert_eq!(saved.unwrap()["automationAnswers"], json!({ "a": on, "b": on }));
        assert!(store.set_options(&id, &json!({ "automationAnswers": null })).is_err());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn undoing_an_import_removes_that_batch_and_keeps_what_was_touched_since() {
        let dir = std::env::temp_dir().join(format!("nekko-import-undo-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = SessionStore::new(&dir);
        let (source, chat) = import_fixture();
        let with = |external: &str, batch: &str| {
            let mut s = source.clone();
            s["externalId"] = json!(external);
            s["batchId"] = json!(batch);
            s
        };
        let untouched = store.put_imported(&with("c1", "b1"), &chat).unwrap().unwrap();
        let renamed = store.put_imported(&with("c2", "b1"), &chat).unwrap().unwrap();
        let other_batch = store.put_imported(&with("c3", "b2"), &chat).unwrap().unwrap();
        let own = store.create(None).unwrap()["id"].as_str().unwrap().to_string();
        let fork = store.fork(&untouched, &Value::Null).unwrap().unwrap()["id"].as_str().unwrap().to_string();
        store.set_options(&renamed, &json!({ "title": "My name for it" })).unwrap();

        let undone = store.remove_imported_batch("b1", |_| Ok(())).unwrap();

        assert_eq!(undone, ImportUndo { removed: 1, kept: 1 });
        assert!(store.get(&untouched).is_none());
        assert_eq!(store.get(&renamed).unwrap()["title"], "My name for it", "a chat changed since the import stays");
        for id in [&other_batch, &own, &fork] {
            assert!(store.get(id).is_some(), "{id}");
        }
        assert_eq!(store.remove_imported_batch("", |_| Ok(())).unwrap(), ImportUndo { removed: 0, kept: 0 });
        assert_eq!(store.summaries().len(), 4);
        std::fs::remove_dir_all(dir).ok();
    }

    /// A copy synced from another computer names its home there: only that computer undoes it.
    #[test]
    fn undo_leaves_another_computers_imported_chats() {
        let dir = std::env::temp_dir().join(format!("nekko-import-undo-home-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = SessionStore::new(&dir);
        let (source, chat) = import_fixture();
        let id = store.put_imported(&source, &chat).unwrap().unwrap();
        let mut copy = store.get(&id).unwrap();
        copy["home"] = json!({ "deviceId": "dev-a", "device": "Desk" });
        store.put_synced(&copy).unwrap();

        assert_eq!(store.remove_imported_batch("b1", |_| Ok(())).unwrap(), ImportUndo { removed: 0, kept: 0 });

        assert!(store.get(&id).is_some());
        std::fs::remove_dir_all(dir).ok();
    }

    /// A pull can put another computer's copy in place after the list was read: undo decides from
    /// the file as it stands when it deletes.
    #[test]
    fn undo_decides_from_the_chat_as_it_is_when_it_deletes() {
        let dir = std::env::temp_dir().join(format!("nekko-import-undo-late-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = SessionStore::new(&dir);
        let (source, chat) = import_fixture();
        let id = store.put_imported(&source, &chat).unwrap().unwrap();
        assert_eq!(store.summaries().len(), 1);
        let mut copy = store.get(&id).unwrap();
        copy["home"] = json!({ "deviceId": "dev-a", "device": "Desk" });
        std::fs::write(store.path(&id), copy.to_string()).unwrap(); // the listing hasn't seen it

        assert_eq!(store.remove_imported_batch("b1", |_| Ok(())).unwrap(), ImportUndo { removed: 0, kept: 0 });

        assert!(store.get(&id).is_some());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_chat_dated_in_the_future_by_its_export_can_still_be_undone() {
        let dir = std::env::temp_dir().join(format!("nekko-import-future-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = SessionStore::new(&dir);
        let (source, mut chat) = import_fixture();
        chat["updatedAt"] = json!(4_102_444_800_000u64); // 2100-01-01
        let id = store.put_imported(&source, &chat).unwrap().unwrap();

        assert_eq!(store.get(&id).unwrap()["updatedAt"], source["importedAt"], "never later than the import itself");

        assert_eq!(store.remove_imported_batch("b1", |_| Ok(())).unwrap(), ImportUndo { removed: 1, kept: 0 });
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn nothing_a_client_may_set_takes_the_imported_mark_off_a_chat() {
        let dir = std::env::temp_dir().join(format!("nekko-import-mark-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = SessionStore::new(&dir);
        let (source, chat) = import_fixture();
        let id = store.put_imported(&source, &chat).unwrap().unwrap();

        for patch in
            [json!({ "imported": null }), json!({ "imported": false, "title": "Renamed" }), json!({ "imported": {} })]
        {
            store.set_options(&id, &patch).unwrap();
        }

        let saved = store.get(&id).unwrap();
        assert_eq!(saved["imported"], source, "the mark is not an option");
        assert_eq!(saved["title"], "Renamed", "renaming is still the person's to do");
        assert!(store.is_imported(&id));
        assert!(store.queue(&id, &json!("later")).is_err());
        assert!(store.truncate(&id, &json!("m2")).is_err());
        assert_eq!(store.get(&id).unwrap()["messages"], chat["messages"]);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn continuing_an_imported_chat_makes_an_ordinary_chat() {
        let dir = std::env::temp_dir().join(format!("nekko-import-fork-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = SessionStore::new(&dir);
        let (source, chat) = import_fixture();
        let id = store.put_imported(&source, &chat).unwrap().unwrap();

        let fork = store.fork(&id, &Value::Null).unwrap().expect("a fork");

        assert!(fork.get("imported").is_none(), "the copy is a chat made here");
        assert!(fork.get("syncOff").is_none());
        assert_eq!(fork["messages"].as_array().unwrap().len(), 2);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn the_next_step_takes_the_queues_plain_head_and_nothing_past_a_photo() {
        let dir = std::env::temp_dir().join(format!("nekko-take-queued-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = SessionStore::new(&dir);
        let id = store.create(None).unwrap()["id"].as_str().unwrap().to_string();
        assert!(store.take_queued_text(&id).unwrap().is_empty());
        let photo = json!({ "text": "see this", "images": ["data:x"] });
        store.assign(&id, &[("queue", json!(["one", { "text": "two" }, photo.clone(), "after the photo"]))]).unwrap();
        assert_eq!(store.take_queued_text(&id).unwrap(), ["one", "two"]);
        assert_eq!(store.get(&id).unwrap()["queue"], json!([photo, "after the photo"]));
        assert!(store.take_queued_text(&id).unwrap().is_empty(), "the photo holds its place");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn archiving_a_chat_archives_its_sub_agents_and_restoring_brings_back_only_those() {
        let dir = std::env::temp_dir().join(format!("nekko-archive-kids-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = SessionStore::new(&dir);
        let new = |parent: Option<&str>| {
            store.create_with(None, parent, None, &json!({})).unwrap()["id"].as_str().unwrap().to_string()
        };
        let root = new(None);
        let kid = new(Some(&root));
        let grandkid = new(Some(&kid));
        let alone = new(Some(&root));
        let alones_kid = new(Some(&alone));
        let other = new(None);
        let at = |id: &str| store.meta(id).unwrap().get("archivedAt").cloned().unwrap_or(Value::Null);

        // A sub-agent archived on its own first, with its own sub-agent.
        store.set_options(&alone, &json!({ "archivedAt": 5 })).unwrap();
        assert_eq!((at(&alone), at(&alones_kid)), (json!(5), json!(5)));

        store.set_options(&root, &json!({ "archivedAt": 9 })).unwrap();
        for id in [&root, &kid, &grandkid] {
            assert_eq!(at(id), json!(9), "{id} goes with its parent");
        }
        assert_eq!((at(&alone), at(&alones_kid)), (json!(5), json!(5)), "already archived keeps its time");
        assert_eq!(at(&other), Value::Null);

        store.set_options(&root, &json!({ "archivedAt": null })).unwrap();
        for id in [&root, &kid, &grandkid] {
            assert_eq!(at(id), Value::Null, "{id} comes back with its parent");
        }
        assert_eq!((at(&alone), at(&alones_kid)), (json!(5), json!(5)), "archived on its own stays archived");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn sync_off_is_a_chat_option_a_turn_keeps_and_a_fork_carries() {
        let dir = std::env::temp_dir().join(format!("nekko-sync-off-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = SessionStore::new(&dir);
        let mut session = store.create(None).unwrap();
        let id = session["id"].as_str().unwrap().to_string();
        session["messages"] =
            json!([{"id":"u1","role":"user","content":"hi"},{"id":"a1","role":"assistant","content":"hello"}]);
        store.save_turn(&mut session, None).unwrap();
        assert_eq!(store.set_options(&id, &json!({"syncOff": true})).unwrap().unwrap()["syncOff"], json!(true));
        // A turn that started before the switch saves without undoing it.
        store.save_turn(&mut session, None).unwrap();
        assert_eq!(store.get(&id).unwrap()["syncOff"], json!(true));
        let fork = store.fork(&id, &json!("a1")).unwrap().unwrap();
        assert_eq!(fork["syncOff"], json!(true));
        std::fs::remove_dir_all(dir).ok();
    }

    /// #4767: an incognito chat's transcript is held in memory, read back by
    /// every read of the chat, and never written by any save, until Incognito
    /// is turned off.
    #[test]
    fn an_incognito_transcript_is_held_in_memory_and_never_written() {
        let dir = std::env::temp_dir().join(format!("nekko-incognito-held-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = SessionStore::new(&dir);
        let mut session = store.create(None).unwrap();
        let id = session["id"].as_str().unwrap().to_string();
        let file = || std::fs::read_to_string(dir.join("sessions").join(format!("{id}.json"))).unwrap();
        session["messages"] = json!([{"id":"u0","role":"user","content":"saved before"}]);
        store.save_turn(&mut session, None).unwrap();
        store.set_options(&id, &json!({"incognito": true})).unwrap();

        // A running turn's chat, held: every read of the chat sees its transcript.
        let mut running = store.get(&id).unwrap();
        running["messages"] = json!([
            {"id":"u0","role":"user","content":"saved before"},
            {"id":"u1","role":"user","content":"private prompt"},
        ]);
        let running = std::sync::Arc::new(Mutex::new(running));
        store.hold_incognito(&running);
        assert_eq!(store.get(&id).unwrap()["messages"][1]["content"], "private prompt");
        assert_eq!(store.get_refs(&id).unwrap()["messages"][1]["content"], "private prompt");

        // A checkpoint changes the held chat (nekkod's `checkpoint`); a queued
        // prompt's claim and every other save write no transcript: the file keeps its own.
        let reply = json!([
            {"id":"u0","role":"user","content":"saved before"},
            {"id":"u1","role":"user","content":"private prompt"},
            {"id":"a1","role":"assistant","content":"private reply"},
        ]);
        running.lock().unwrap()["messages"] = reply.clone();
        assert_eq!(store.get(&id).unwrap()["messages"], reply, "the turn's checkpoint is what reads find");
        let mut whole = store.get(&id).unwrap();
        store.save_whole(&mut whole).unwrap();
        store.queue(&id, &json!("queued prompt")).unwrap();
        let mut copy = store.get(&id).unwrap();
        let item = copy["queue"][0].clone();
        store.save_turn(&mut copy, Some((0, &item))).unwrap();
        for text in ["private prompt", "private reply"] {
            assert!(!file().contains(text), "{text} was written: {}", file());
        }
        assert!(file().contains("saved before"), "the transcript saved before Incognito stays: {}", file());
        assert_eq!(store.get(&id).unwrap()["queue"], json!([]), "the claim was written");
        assert_eq!(store.get(&id).unwrap()["messages"], reply);

        // Incognito off: the held transcript is the chat's, written from then on.
        store.set_options(&id, &json!({"incognito": false})).unwrap();
        assert!(file().contains("private reply"), "{}", file());
        assert_eq!(store.held_transcript(&id), None);
        assert_eq!(store.get(&id).unwrap()["messages"], reply);

        // Deleting the chat drops what is held for it.
        store.set_options(&id, &json!({"incognito": true})).unwrap();
        store.hold_incognito(&running);
        store.delete(&id).unwrap();
        assert_eq!(store.held_transcript(&id), None);
        assert!(store.get(&id).is_none());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_turn_save_keeps_the_skills_of_a_chat_that_still_has_a_work_mode_on_disk() {
        let dir = std::env::temp_dir().join(format!("nekko-work-mode-turn-save-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = SessionStore::new(&dir);
        let mut session = store.create(None).unwrap();
        let id = session["id"].as_str().unwrap().to_string();
        // The file as an older build wrote it: a mode, no skills.
        let path = dir.join("sessions").join(format!("{id}.json"));
        let mut raw: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        raw["workMode"] = json!("best-output");
        std::fs::write(&path, serde_json::to_vec(&raw).unwrap()).unwrap();
        session["messages"] = json!([{"id":"u1","role":"user","content":"hi"}]);
        store.save_turn(&mut session, None).unwrap();
        for chat in [store.get(&id).unwrap(), store.meta(&id).unwrap().into_value()] {
            assert_eq!(chat["approachSkills"], json!(["plan"]));
            assert!(chat.get("workMode").is_none());
        }
        assert_eq!(session["approachSkills"], json!(["plan"]));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn connectivity_notices_survive_checkpoints_without_entering_model_messages() {
        let dir = std::env::temp_dir().join(format!("nekko-connectivity-store-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = SessionStore::new(&dir);
        let mut session = store.create(None).unwrap();
        let id = session["id"].as_str().unwrap().to_string();
        let notice = json!({"id":"n1", "kind":"lost", "createdAt":1, "content":"Lost"});
        assert!(store.connectivity_notice(&id, notice.clone()).unwrap());
        assert!(!store.connectivity_notice(&id, notice.clone()).unwrap());
        session["messages"] = json!([{"id":"a1","role":"assistant","content":"saved work"}]);
        store.save_turn(&mut session, None).unwrap();
        let saved = store.get(&id).unwrap();
        assert_eq!(saved["connectivityNotices"], json!([notice]));
        assert_eq!(saved["messages"], session["messages"]);
        store.assign(&id, &[("incognito", json!(true))]).unwrap();
        assert!(!store.connectivity_notice(&id, json!({"id":"private"})).unwrap());
        store.assign(&id, &[("incognito", json!(false)), ("archivedAt", json!(1))]).unwrap();
        assert!(!store.connectivity_notice(&id, json!({"id":"stale"})).unwrap());
        std::fs::remove_dir_all(dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn chat_files_are_for_their_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("nekko-chat-mode-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = SessionStore::new(&dir);
        let id = store.create(None).unwrap()["id"].as_str().unwrap().to_string();
        let file = dir.join("sessions").join(format!("{id}.json"));
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_generated_title_lands_only_while_the_app_may_name_the_chat() {
        let dir = std::env::temp_dir().join(format!("nekko-autotitle-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = SessionStore::new(&dir);
        let id = store.create(None).unwrap()["id"].as_str().unwrap().to_string();
        assert!(!store.set_auto_title(&id, "Too soon").unwrap(), "no titleAuto yet: the placeholder is not the app's");
        let mut s = store.get(&id).unwrap();
        s["title"] = json!("Fix the bug");
        s["titleAuto"] = json!(true);
        store.save_turn(&mut s, None).unwrap();
        assert!(store.set_auto_title(&id, "Login form fix").unwrap());
        let saved = store.get(&id).unwrap();
        assert_eq!((saved["title"].as_str(), saved["titleAuto"].as_bool()), (Some("Login form fix"), Some(false)));
        let keys: Vec<&String> = saved.as_object().unwrap().keys().collect();
        assert!(keys.iter().position(|k| *k == "title") < keys.iter().position(|k| *k == "titleAuto"));
        assert!(!store.set_auto_title(&id, "Again").unwrap(), "landing a title ends generation");
        assert!(!store.set_auto_title("s_missing", "x").unwrap());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn ids_look_like_the_ts_ones() {
        assert_eq!(base36(0), "0");
        assert_eq!(base36(1_790_782_518_274), "muo9oagy");
        assert_eq!(base64url(&[0xfb, 0xff, 0xbf, 0x00, 0x10, 0x83]), "-_-_ABCD");
    }

    #[test]
    fn history_ranges_use_local_midnight_fixed_days_and_calendar_months() {
        use chrono::TimeZone;
        let zone = chrono_tz::America::New_York;
        let now = zone.with_ymd_and_hms(2026, 3, 31, 15, 0, 0).single().unwrap().timestamp_millis();
        let at =
            |y, m, d, h, min| zone.with_ymd_and_hms(y, m, d, h, min, 0).single().unwrap().timestamp_millis() as f64;

        assert!(history_range_matches(&zone, now, "today", at(2026, 3, 31, 0, 0)).unwrap());
        assert!(!history_range_matches(&zone, now, "today", at(2026, 3, 30, 23, 59)).unwrap());
        assert!(history_range_matches(&zone, now, "last-week", (now - 7 * DAY_MS) as f64).unwrap());
        assert!(!history_range_matches(&zone, now, "last-week", (now - 7 * DAY_MS - 1) as f64).unwrap());
        assert!(!history_range_matches(&zone, now, "older-2-weeks", (now - 14 * DAY_MS) as f64).unwrap());
        assert!(history_range_matches(&zone, now, "older-2-weeks", (now - 14 * DAY_MS - 1) as f64).unwrap());
        assert!(!history_range_matches(&zone, now, "older-1-month", at(2026, 2, 28, 15, 0)).unwrap());
        assert!(history_range_matches(&zone, now, "older-1-month", at(2026, 2, 28, 14, 59)).unwrap());
        assert!(!history_range_matches(&zone, now, "older-6-months", at(2025, 9, 30, 15, 0)).unwrap());
        assert!(history_range_matches(&zone, now, "older-6-months", at(2025, 9, 30, 14, 59)).unwrap());
        assert!(history_range_matches(&zone, now, "unknown", 0.0).is_err());
    }

    #[test]
    fn history_month_ranges_resolve_ambiguous_and_missing_local_times() {
        use chrono::TimeZone;
        let zone = chrono_tz::America::New_York;

        // One month earlier lands in the repeated 01:30 during the fall-back.
        let ambiguous_now = zone.with_ymd_and_hms(2025, 12, 2, 1, 30, 0).single().unwrap().timestamp_millis();
        let first_0130 = zone.with_ymd_and_hms(2025, 11, 2, 1, 30, 0).earliest().unwrap().timestamp_millis() as f64;
        assert!(!history_range_matches(&zone, ambiguous_now, "older-1-month", first_0130).unwrap());
        assert!(history_range_matches(&zone, ambiguous_now, "older-1-month", first_0130 - 1.0).unwrap());

        // One month earlier lands in the missing 02:30 during the spring-forward.
        let gap_now = zone.with_ymd_and_hms(2026, 4, 8, 2, 30, 0).single().unwrap().timestamp_millis();
        let shifted_0330 = zone.with_ymd_and_hms(2026, 3, 8, 3, 30, 0).single().unwrap().timestamp_millis() as f64;
        assert!(!history_range_matches(&zone, gap_now, "older-1-month", shifted_0330).unwrap());
        assert!(history_range_matches(&zone, gap_now, "older-1-month", shifted_0330 - 1.0).unwrap());
    }

    #[test]
    fn history_clear_only_removes_unprotected_archived_chats_in_the_selected_updated_range() {
        let dir = std::env::temp_dir().join(format!("nekko-history-clear-{}", std::process::id()));
        let sessions = dir.join("sessions");
        std::fs::create_dir_all(&sessions).unwrap();
        let now = 1_800_000_000_000_i64;
        for (id, updated, archived) in [
            ("s_recent", now - DAY_MS, true),
            ("s_old", now - 20 * DAY_MS, true),
            ("s_busy", now - 20 * DAY_MS, true),
            ("s_live", now - 20 * DAY_MS, false),
        ] {
            let mut chat = json!({ "id": id, "updatedAt": updated, "messages": [] });
            if archived {
                chat["archivedAt"] = json!(1);
            }
            std::fs::write(sessions.join(format!("{id}.json")), chat.to_string()).unwrap();
        }
        let store = SessionStore::new(&dir);
        let seen = Mutex::new(Vec::new());
        let removed = store
            .clear_history_at_with(
                &chrono::Utc,
                now,
                "older-2-weeks",
                |id| id == "s_busy",
                |id| {
                    seen.lock().unwrap().push(id.to_string());
                    Ok(())
                },
            )
            .unwrap();
        assert_eq!(removed, 1);
        assert_eq!(*seen.lock().unwrap(), vec!["s_old"]);
        assert!(!sessions.join("s_old.json").exists());
        assert!(sessions.join("s_busy.json").exists());
        assert!(sessions.join("s_recent.json").exists());
        assert!(sessions.join("s_live.json").exists());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn history_usage_counts_all_chat_files_but_only_completed_chats() {
        let dir = std::env::temp_dir().join(format!("nekko-history-usage-{}", std::process::id()));
        let sessions = dir.join("sessions");
        std::fs::create_dir_all(&sessions).unwrap();
        let archived = br#"{"id":"s_done","updatedAt":1,"archivedAt":1,"messages":[]}"#;
        let live = br#"{"id":"s_live","updatedAt":1,"messages":[]}"#;
        let done_log = b"completed command output\n";
        let live_log = b"active command output\n";
        let orphan_log = b"orphaned command output\n";
        let unrelated = b"not chat storage";
        std::fs::write(sessions.join("s_done.json"), archived).unwrap();
        std::fs::write(sessions.join("s_done.commands.log"), done_log).unwrap();
        std::fs::write(sessions.join("s_live.json"), live).unwrap();
        std::fs::write(sessions.join("s_live.commands.log"), live_log).unwrap();
        std::fs::write(sessions.join("s_orphan.commands.log"), orphan_log).unwrap();
        std::fs::write(sessions.join("other.txt"), unrelated).unwrap();
        let bytes = archived.len() + live.len() + done_log.len() + live_log.len() + orphan_log.len();
        let store = SessionStore::new(&dir);
        assert_eq!(store.history_usage(), (bytes as u64, 1));
        assert_eq!(store.history_bytes().0, bytes as u64);
        std::fs::remove_dir_all(dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn history_usage_does_not_follow_symlinks() {
        use std::os::unix::fs::symlink;
        let dir = std::env::temp_dir().join(format!("nekko-history-symlink-{}", std::process::id()));
        let sessions = dir.join("sessions");
        std::fs::create_dir_all(&sessions).unwrap();
        let outside = dir.join("outside.json");
        std::fs::write(&outside, br#"{"id":"s_link","updatedAt":1,"archivedAt":1,"messages":[]}"#).unwrap();
        symlink(&outside, sessions.join("s_link.json")).unwrap();
        let regular = br#"{"id":"s_done","updatedAt":1,"archivedAt":1,"messages":[]}"#;
        std::fs::write(sessions.join("s_done.json"), regular).unwrap();
        symlink(&outside, sessions.join("s_done.commands.log")).unwrap();
        assert_eq!(SessionStore::new(&dir).history_usage(), (regular.len() as u64, 1));
        std::fs::remove_dir_all(dir).ok();
    }
}
