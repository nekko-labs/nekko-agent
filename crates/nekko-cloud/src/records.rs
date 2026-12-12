//! What goes inside a sealed record. Nekko Cloud sees none of this.
//!
//! - `chat` (local id = the chat's id): `{ "v": 1, "chat": <the chat> }`, or a
//!   tombstone `{ "v": 1, "deleted": true, "deletedAt": ms }`. A picture in a
//!   message (`images`, `toolResult.images`) is not in the record: it stands as
//!   `nekko-blob:<sha256>.<ext>`, the name the chat store keeps it under, and
//!   travels once as its own `picture` record (#3298). Any other inline data,
//!   and a picture over [`MAX_PICTURE_BYTES`], is replaced by a short note.
//! - `picture` (local id = the chat's computer and the picture's blob name):
//!   `{ "v": 1, "home", "name", "data": <base64url> }`, or a tombstone
//!   `{ "v": 1, "deleted": true, "home", "name" }` once no chat of that computer
//!   refers to it. An opened picture must hash to its name.
//! - `account` (local id `epoch-<n>`, one per key epoch): the epoch number,
//!   the recovery key's public half and the devices this account trusts. Only
//!   a holder of that epoch's keyring can write it, so the server can't add a
//!   device or swap the recovery key that later key epochs are sealed to. A
//!   device takes a new epoch only from a device listed in the record of the
//!   epoch it holds, and only once that new epoch's record lists it too.

use nekko_store::blobs;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};

pub const CHAT: &str = "chat";
pub const ACCOUNT: &str = "account";
/// The account record's local id for a key epoch.
pub fn account_local_id(epoch: u32) -> String {
    format!("epoch-{epoch}")
}

/// The largest plaintext a chat record may be. Sealed (version, salt, Padmé frame, tag) it stays
/// under Nekko Cloud's 16 MiB object cap. Long agent sessions run to a few MB, mostly tool output.
pub const MAX_CHAT_BYTES: usize = 16_000_000;
/// Nekko Cloud's cap on one sealed object (`MAX_OBJECT_BYTES` in apps/nekko-agent-api).
pub const MAX_SEALED_BYTES: usize = 16 << 20;
/// The sealed size of a record with this much plaintext.
pub fn sealed_len(plaintext: usize) -> usize {
    // Version byte, salt, the frame (a 4-byte length, Padmé-padded, at least 256 bytes), GCM tag.
    1 + 32 + nekko_sync::padme((plaintext + 4).max(256)) + 16
}
/// A string longer than this that is a `data:` URL is a picture or a file, not text.
const INLINE_DATA_MIN: usize = 1024;
pub const IMAGE_NOTE: &str = "[picture not synced]";

/// Why a chat is not synced.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Skip {
    Incognito,
    /// The user turned sync off for this chat (`syncOff`).
    SyncOff,
    TooLarge,
}

/// Replace inline pictures and files with a note; returns how many.
pub fn strip_inline_data(v: &mut Value) -> usize {
    match v {
        Value::String(s) if s.len() > INLINE_DATA_MIN && s.starts_with("data:") => {
            *s = IMAGE_NOTE.to_string();
            1
        }
        Value::Array(a) => a.iter_mut().map(strip_inline_data).sum(),
        Value::Object(o) => o.values_mut().map(strip_inline_data).sum(),
        _ => 0,
    }
}

/// Whether a chat is synced at all: never an incognito chat, nor one the user turned sync off
/// for. Which mode a chat runs in (Local only included) doesn't matter.
pub fn excluded(chat: &Value) -> Option<Skip> {
    excluded_fields(chat.as_object()?)
}

fn excluded_fields(chat: &serde_json::Map<String, Value>) -> Option<Skip> {
    let flag = |k: &str| chat.get(k).and_then(Value::as_bool) == Some(true);
    if flag("incognito") {
        return Some(Skip::Incognito);
    }
    if flag("syncOff") {
        return Some(Skip::SyncOff);
    }
    None
}

/// The computer a chat belongs to: the one it was started on (#3143). A chat's record names it as
/// `home: { deviceId, device }`. On that computer the chat file carries no `home` (it is simply
/// this computer's); a copy pulled from another computer keeps it, which is how the app knows the
/// chat is read-only here and where it came from.
pub const HOME: &str = "home";

/// The id of the computer a chat (or a chat file) names as its home, if any.
pub fn home_of(chat: &Value) -> Option<&str> {
    chat.get(HOME)?.get("deviceId")?.as_str().filter(|id| !id.is_empty())
}

/// The fields a copy of another computer's chat keeps from this computer when a newer copy
/// arrives: how it is arranged here, which is this computer's business.
/// Pins and archives instead follow their own decision clocks.
pub const KEPT_HERE: [&str; 1] = ["order"];

pub(crate) fn preserve_copy(local: &Value, incoming: &mut Value, device_id: &str) {
    let home = home_of(incoming).unwrap_or_default();
    let keep = |clock: &str| {
        let ours = local[clock].as_f64().unwrap_or_default();
        let theirs = incoming[clock].as_f64().unwrap_or_default();
        ours > theirs || (ours > 0.0 && ours == theirs && device_id > home)
    };
    let pin = keep("pinChangedAt");
    // With two legacy copies, leave the existing device-local archive alone.
    let archive =
        keep("archiveChangedAt") || (local["archiveChangedAt"].is_null() && incoming["archiveChangedAt"].is_null());
    let Some(copy) = incoming.as_object_mut() else { return };
    for key in KEPT_HERE
        .into_iter()
        .chain(PIN_FIELDS.into_iter().filter(|_| pin))
        .chain(["archivedAt", "archiveChangedAt"].into_iter().filter(|_| archive))
    {
        if let Some(v) = local.get(key) {
            copy.insert(key.into(), v.clone());
        } else {
            copy.remove(key);
        }
    }
}

/// A chat's record as it is pushed: its plaintext and the pictures it refers to.
#[derive(Debug, Clone, PartialEq)]
pub struct ChatPlain {
    pub bytes: Vec<u8>,
    /// The computer the chat belongs to, whose `picture` records these are.
    pub home: String,
    /// Each picture the record names (`nekko-blob:<name>`) by its blob name, with its bytes when
    /// the chat held it inline. A name without bytes was a reference already: its picture is
    /// beside the chats here, or (a copy whose picture never arrived) nowhere.
    pub pictures: BTreeMap<String, Option<Vec<u8>>>,
}

/// The plaintext of a chat's record, or why it is skipped. One of this computer's chats is stamped
/// with this computer as its home; another computer's copy (re-sealed under a newer key epoch)
/// keeps the home it names. Its pictures become references to `picture` records.
pub fn chat_plaintext(chat: &Value, device_id: &str, device: &str) -> Result<ChatPlain, Skip> {
    if let Some(skip) = excluded(chat) {
        return Err(skip);
    }
    let mut c = chat.clone();
    if home_of(&c).is_none()
        && let Some(o) = c.as_object_mut()
    {
        o.insert(HOME.into(), json!({ "deviceId": device_id, "device": device }));
    }
    let home = home_of(&c).unwrap_or(device_id).to_string();
    let pictures = RefCell::new(BTreeMap::new());
    blobs::map_pictures(&mut c, |s| {
        if let Some(name) = s.strip_prefix(blobs::REF) {
            if blobs::valid_name(name) {
                pictures.borrow_mut().entry(name.to_string()).or_insert(None);
            }
            return None;
        }
        if s.len() > MAX_PICTURE_URL {
            return None; // left to the note below
        }
        let (name, bytes) = blobs::encode(s)?;
        let reference = format!("{}{name}", blobs::REF);
        pictures.borrow_mut().insert(name, Some(bytes));
        Some(reference)
    });
    // A detected project icon travels with the chat. Keep only the bounded
    // image field, not the whole object (other inline attachments stay stripped).
    let icon = c
        .pointer("/chatProject/icon/dataUrl")
        .and_then(Value::as_str)
        .filter(|s| {
            s.len() <= 24_000
                && ["png", "jpeg", "webp", "gif", "svg+xml"].iter().any(|mime| {
                    s.strip_prefix(&format!("data:image/{mime};base64,")).is_some_and(|body| {
                        use base64::Engine;
                        !body.is_empty() && base64::engine::general_purpose::STANDARD.decode(body).is_ok()
                    })
                })
        })
        .map(str::to_owned);
    strip_inline_data(&mut c);
    if let Some(slot) = c.pointer_mut("/chatProject/icon") {
        if let Some(url) = icon {
            slot["dataUrl"] = Value::String(url);
        } else {
            *slot = Value::Null;
        }
    }
    let bytes = serde_json::to_vec(&json!({ "v": 1, "chat": c })).unwrap_or_default();
    if bytes.len() > MAX_CHAT_BYTES {
        return Err(Skip::TooLarge);
    }
    Ok(ChatPlain { bytes, home, pictures: pictures.into_inner() })
}

/// The blob names of the pictures a chat refers to (`nekko-blob:<name>` in its messages).
pub fn picture_refs(chat: &Value) -> BTreeSet<String> {
    let mut c = chat.clone();
    let names = RefCell::new(BTreeSet::new());
    blobs::map_pictures(&mut c, |s| {
        if let Some(name) = s.strip_prefix(blobs::REF).filter(|n| blobs::valid_name(n)) {
            names.borrow_mut().insert(name.to_string());
        }
        None
    });
    names.into_inner()
}

pub const PICTURE: &str = "picture";

/// The largest picture synced. Base64 in the record and sealed, it stays under Nekko Cloud's
/// 16 MiB object cap. A screenshot is a few hundred KB to a few MB.
pub const MAX_PICTURE_BYTES: usize = 8_000_000;
/// A data URL longer than this holds a picture over `MAX_PICTURE_BYTES`.
const MAX_PICTURE_URL: usize = MAX_PICTURE_BYTES / 3 * 4 + 64;

/// A picture record's local id: the computer whose chats refer to it, and its blob name. Two
/// computers with the same picture keep a record each, so each removes its own.
pub fn picture_local_id(home: &str, name: &str) -> String {
    format!("{home}\n{name}")
}

pub fn picture_plaintext(home: &str, name: &str, bytes: &[u8]) -> Vec<u8> {
    serde_json::to_vec(&json!({ "v": 1, "home": home, "name": name, "data": nekko_sync::b64_encode(bytes) }))
        .unwrap_or_default()
}

pub fn picture_tombstone(home: &str, name: &str) -> Vec<u8> {
    serde_json::to_vec(&json!({ "v": 1, "deleted": true, "home": home, "name": name })).unwrap_or_default()
}

/// An opened picture record.
#[derive(Debug, Clone, PartialEq)]
pub enum PictureRecord {
    Picture { home: String, name: String, bytes: Vec<u8> },
    Deleted { home: String, name: String },
}

impl PictureRecord {
    pub fn home(&self) -> &str {
        match self {
            PictureRecord::Picture { home, .. } | PictureRecord::Deleted { home, .. } => home,
        }
    }

    pub fn name(&self) -> &str {
        match self {
            PictureRecord::Picture { name, .. } | PictureRecord::Deleted { name, .. } => name,
        }
    }

    pub fn local_id(&self) -> String {
        picture_local_id(self.home(), self.name())
    }
}

/// A picture record, refused unless its name is a blob name and (for a picture) its bytes hash to it.
pub fn parse_picture(bytes: &[u8]) -> Option<PictureRecord> {
    let v: Value = serde_json::from_slice(bytes).ok()?;
    if v.get("v").and_then(Value::as_u64) != Some(1) {
        return None;
    }
    let home = v.get("home")?.as_str().filter(|h| !h.is_empty())?.to_string();
    let name = v.get("name")?.as_str().filter(|n| blobs::valid_name(n))?.to_string();
    if v.get("deleted").and_then(Value::as_bool) == Some(true) {
        return Some(PictureRecord::Deleted { home, name });
    }
    let data = nekko_sync::b64_decode(v.get("data")?.as_str()?).ok()?;
    if data.len() > MAX_PICTURE_BYTES || !blobs::matches(&name, &data) {
        return None;
    }
    Some(PictureRecord::Picture { home, name, bytes: data })
}

pub fn tombstone(deleted_at: f64) -> Vec<u8> {
    serde_json::to_vec(&json!({ "v": 1, "deleted": true, "deletedAt": deleted_at })).unwrap_or_default()
}

pub fn digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().take(16).map(|b| format!("{b:02x}")).collect()
}

/// An opened chat record.
#[derive(Debug, Clone, PartialEq)]
pub enum ChatRecord {
    Chat(Value),
    Deleted { at: f64 },
}

pub fn parse_chat(bytes: &[u8]) -> Option<ChatRecord> {
    let v: Value = serde_json::from_slice(bytes).ok()?;
    if v.get("deleted").and_then(Value::as_bool) == Some(true) {
        return Some(ChatRecord::Deleted { at: v.get("deletedAt").and_then(Value::as_f64).unwrap_or(0.0) });
    }
    let chat = v.get("chat")?;
    chat.get("id").and_then(Value::as_str)?;
    Some(ChatRecord::Chat(chat.clone()))
}

pub fn updated_at(chat: &Value) -> f64 {
    chat.get("updatedAt").and_then(Value::as_f64).unwrap_or(0.0)
}

// --- Per-device pins records (decision 0139) ---

/// The sync collection for pins.
pub const PINS: &str = "pins";

/// A chat's pin and when it last changed: they travel together.
pub const PIN_FIELDS: [&str; 2] = ["pinned", "pinChangedAt"];

/// When a chat's pin last changed (ms), or 0 when it never did on a build that records it.
pub fn pin_changed_at(chat: &Value) -> f64 {
    chat.get("pinChangedAt").and_then(Value::as_f64).unwrap_or(0.0)
}

/// The local id for a device's pins record.
pub fn pins_local_id(device_id: &str) -> String {
    format!("pins-{device_id}")
}

/// One chat's pin decision from one device.
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(default)]
pub struct PinsEntry {
    pub pinned: bool,
    /// When this pin decision was recorded (ms since epoch). Used for LWW merge.
    pub at: f64,
}

/// A null archivedAt is an explicit restore, not an absent decision.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveEntry {
    pub archived_at: Option<f64>,
    pub at: f64,
}

impl ArchiveEntry {
    fn parse(value: &Value, clock: &str) -> Option<Self> {
        let at = value[clock].as_f64().filter(|v| *v > 0.0)?;
        let archived_at = match value.get("archivedAt")? {
            Value::Null => None,
            n => Some(n.as_f64().filter(|v| *v > 0.0)?),
        };
        Some(Self { archived_at, at })
    }
}

/// An opened pins record.
#[derive(Debug, Clone, PartialEq)]
pub struct PinsRecord {
    pub device_id: String,
    /// Per chat id.
    pub entries: BTreeMap<String, PinsEntry>,
    pub archives: BTreeMap<String, ArchiveEntry>,
}

/// Build the plaintext for this device's pins record from a map of chat-id → (pinned, at).
pub fn pins_plaintext(device_id: &str, entries: &BTreeMap<String, PinsEntry>) -> Vec<u8> {
    lifecycle_plaintext(device_id, entries, &BTreeMap::new())
}

pub fn lifecycle_plaintext(
    device_id: &str,
    entries: &BTreeMap<String, PinsEntry>,
    archives: &BTreeMap<String, ArchiveEntry>,
) -> Vec<u8> {
    let mut record = json!({ "v": 1, "deviceId": device_id, "pins": entries });
    if !archives.is_empty() {
        record["archives"] = json!(archives);
    }
    serde_json::to_vec(&record).unwrap_or_default()
}

impl PinsRecord {
    pub(crate) fn from_summaries(device_id: &str, summaries: &[Value], deleted: impl Fn(&str) -> bool) -> Self {
        let mut record = Self { device_id: device_id.into(), entries: BTreeMap::new(), archives: BTreeMap::new() };
        for s in summaries {
            let Some(id) = s["id"].as_str() else { continue };
            if deleted(id) || excluded(s).is_some() {
                continue;
            }
            if let (Some(pinned), Some(at)) = (s["pinned"].as_bool(), s["pinChangedAt"].as_f64().filter(|v| *v > 0.0)) {
                record.entries.insert(id.into(), PinsEntry { pinned, at });
            }
            if let Some(entry) = ArchiveEntry::parse(s, "archiveChangedAt") {
                record.archives.insert(id.into(), entry);
            }
        }
        record
    }
}

/// Recheck each clock against disk: a user decision may have arrived since we read the summaries.
fn changes<'a>(
    chat: &serde_json::Map<String, Value>,
    pin: Option<&'a PinsEntry>,
    archive: Option<&'a ArchiveEntry>,
) -> (Option<&'a PinsEntry>, Option<&'a ArchiveEntry>) {
    let clock = |k| chat.get(k).and_then(Value::as_f64).unwrap_or(0.0);
    let pin = pin.filter(|e| {
        e.at > clock("pinChangedAt")
            || (e.at == clock("pinChangedAt") && chat.get("pinned").and_then(Value::as_bool) != Some(e.pinned))
    });
    let archive = archive.filter(|e| {
        e.at > clock("archiveChangedAt")
            || (e.at == clock("archiveChangedAt") && chat.get("archivedAt").and_then(Value::as_f64) != e.archived_at)
    });
    (pin, archive)
}

pub(crate) fn decisions_differ(chat: &Value, pin: Option<&PinsEntry>, archive: Option<&ArchiveEntry>) -> bool {
    chat.as_object().is_some_and(|o| changes(o, pin, archive) != (None, None))
}

pub(crate) fn apply_decisions(
    chat: &mut serde_json::Map<String, Value>,
    pin: Option<&PinsEntry>,
    archive: Option<&ArchiveEntry>,
) -> bool {
    if excluded_fields(chat).is_some() {
        return false;
    }
    let (pin, archive) = changes(chat, pin, archive);
    if let Some(e) = pin {
        chat.insert("pinned".into(), json!(e.pinned));
        chat.insert("pinChangedAt".into(), json!(e.at));
    }
    if let Some(e) = archive {
        chat.insert("archivedAt".into(), json!(e.archived_at));
        chat.insert("archiveChangedAt".into(), json!(e.at));
    }
    pin.is_some() || archive.is_some()
}

/// Open a pins record. Refused if the structure is wrong or the version is not 1.
pub fn parse_pins(bytes: &[u8]) -> Option<PinsRecord> {
    let v: Value = serde_json::from_slice(bytes).ok()?;
    if v.get("v").and_then(Value::as_u64) != Some(1) {
        return None;
    }
    let device_id = v.get("deviceId")?.as_str().filter(|d| !d.is_empty())?.to_string();
    let entries = v
        .get("pins")?
        .as_object()?
        .iter()
        .filter_map(|(chat_id, e)| {
            let pinned = e.get("pinned")?.as_bool()?;
            let at = e.get("at")?.as_f64()?;
            Some((chat_id.clone(), PinsEntry { pinned, at }))
        })
        .collect();
    let archives = v["archives"]
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(id, e)| Some((id.clone(), ArchiveEntry::parse(e, "at")?)))
        .collect();
    Some(PinsRecord { device_id, entries, archives })
}

/// Merge pins from multiple devices: last-writer-wins per chat id.
/// For equal `at`, the lexicographically largest device id wins (deterministic tiebreak).
/// Returns the merged map of chat-id → (pinned, winning_at, winning_device_id).
pub fn merge_pins<'a>(records: &'a [&'a PinsRecord]) -> std::collections::BTreeMap<String, (&'a PinsEntry, &'a str)> {
    merge_decisions(records.iter().map(|r| (r.device_id.as_str(), &r.entries)), |e| e.at)
}

pub(crate) fn merge_decisions<'a, T: 'a>(
    devices: impl Iterator<Item = (&'a str, &'a BTreeMap<String, T>)>,
    at: impl Fn(&T) -> f64,
) -> BTreeMap<String, (&'a T, &'a str)> {
    let mut merged: BTreeMap<String, (&T, &str)> = BTreeMap::new();
    for (device, decisions) in devices {
        for (chat_id, entry) in decisions {
            match merged.entry(chat_id.clone()) {
                std::collections::btree_map::Entry::Occupied(mut e) => {
                    let (cur_entry, cur_dev) = *e.get();
                    let wins = (at(entry), device) > (at(cur_entry), cur_dev);
                    if wins {
                        e.insert((entry, device));
                    }
                }
                std::collections::btree_map::Entry::Vacant(e) => {
                    e.insert((entry, device));
                }
            }
        }
    }
    merged
}

/// The capability a device lists in the sealed account record once it opens deflated chat records
/// (blob version 2, decision 0124). A writer compresses only when every device lists it.
pub const CAP_DEFLATE: &str = "z1";

/// A device the account trusts, as the sealed account record lists it.
#[derive(Debug, Clone, PartialEq)]
pub struct TrustedDevice {
    pub id: String,
    pub public_key: String,
    pub label: String,
    /// What this device can do beyond the base format (`CAP_DEFLATE`). Names this build does not
    /// know are kept as they are. An older build drops them when it writes the record, which only
    /// ever turns a capability off.
    pub caps: Vec<String>,
}

impl TrustedDevice {
    pub fn can(&self, cap: &str) -> bool {
        self.caps.iter().any(|c| c == cap)
    }
}

/// The sealed account record of one key epoch.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct AccountRecord {
    pub epoch: u32,
    pub recovery_public: String,
    pub devices: Vec<TrustedDevice>,
    /// A device has sealed a deflated record for this account. A device that could not read them
    /// before it was updated pulls again from the start when it sees this (decision 0124).
    pub compressed: bool,
}

impl AccountRecord {
    pub fn to_bytes(&self) -> Vec<u8> {
        let devices: Vec<Value> = self
            .devices
            .iter()
            .map(|d| {
                let mut o = json!({ "id": d.id, "publicKey": d.public_key, "label": d.label });
                if !d.caps.is_empty() {
                    o["caps"] = json!(d.caps);
                }
                o
            })
            .collect();
        let mut v = json!({ "v": 2, "epoch": self.epoch, "recoveryPublic": self.recovery_public, "devices": devices });
        if self.compressed {
            v["compressed"] = json!(true);
        }
        serde_json::to_vec(&v).unwrap_or_default()
    }

    pub fn parse(bytes: &[u8]) -> Option<AccountRecord> {
        let v: Value = serde_json::from_slice(bytes).ok()?;
        if v.get("v").and_then(Value::as_u64) != Some(2) {
            return None;
        }
        let epoch = u32::try_from(v.get("epoch")?.as_u64()?).ok().filter(|e| *e >= 1)?;
        let devices = v
            .get("devices")?
            .as_array()?
            .iter()
            .filter_map(|d| {
                Some(TrustedDevice {
                    id: d.get("id")?.as_str()?.to_string(),
                    public_key: d.get("publicKey")?.as_str()?.to_string(),
                    label: d.get("label").and_then(Value::as_str).unwrap_or("").to_string(),
                    caps: d
                        .get("caps")
                        .and_then(Value::as_array)
                        .map(|c| c.iter().filter_map(|c| c.as_str().map(String::from)).collect())
                        .unwrap_or_default(),
                })
            })
            .collect();
        Some(AccountRecord {
            epoch,
            recovery_public: v.get("recoveryPublic")?.as_str()?.to_string(),
            devices,
            compressed: v.get("compressed").and_then(Value::as_bool) == Some(true),
        })
    }

    pub fn trusts(&self, id: &str) -> bool {
        self.devices.iter().any(|d| d.id == id)
    }

    /// The listed device with this id and public key.
    pub fn lists(&self, id: &str, public_key: &str) -> bool {
        self.devices.iter().any(|d| d.id == id && d.public_key == public_key)
    }

    /// Every device the record lists opens deflated records.
    pub fn all_read_deflate(&self) -> bool {
        !self.devices.is_empty() && self.devices.iter().all(|d| d.can(CAP_DEFLATE))
    }

    pub fn add(&mut self, d: TrustedDevice) {
        self.devices.retain(|x| x.id != d.id);
        self.devices.push(d);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_icon_survives_without_exempting_other_inline_data() {
        use base64::Engine;
        let url = format!(
            "data:image/svg+xml;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(include_bytes!("../../../.github/icon.svg"))
        );
        assert!(url.len() > INLINE_DATA_MIN);
        let chat = json!({"id":"s1", "chatProject":{"icon":{"file":".github/icon.svg","dataUrl":url}}, "other":url});
        let plain = chat_plaintext(&chat, "a", "Desk").unwrap();
        let decoded: Value = serde_json::from_slice(&plain.bytes).unwrap();
        assert_eq!(decoded["chat"]["chatProject"]["icon"]["dataUrl"], url);
        assert_eq!(decoded["chat"]["other"], IMAGE_NOTE);
    }

    #[test]
    fn pictures_travel_apart_and_text_is_kept() {
        use base64::Engine;
        let bytes = vec![7u8; 3000];
        let png = format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes));
        let (name, _) = blobs::encode(&png).unwrap();
        let other = format!("data:application/pdf;base64,{}", "A".repeat(5000));
        let kept = format!("{}{}.jpg", blobs::REF, "b".repeat(64));
        let chat = json!({ "id": "s_1", "messages": [
            { "content": "hi", "images": [png, kept] },
            { "role": "tool", "toolResult": { "output": "ok", "images": [png] } },
            { "content": "file", "attachment": other },
        ], "updatedAt": 5 });
        let plain = chat_plaintext(&chat, "dev-a", "Desk").unwrap();
        assert_eq!(plain.home, "dev-a");
        // One picture used twice travels once; a reference already made travels as itself.
        assert_eq!(plain.pictures.len(), 2);
        assert_eq!(plain.pictures[&name], Some(bytes));
        assert_eq!(plain.pictures[&format!("{}.jpg", "b".repeat(64))], None);
        let ChatRecord::Chat(back) = parse_chat(&plain.bytes).unwrap() else { panic!() };
        assert_eq!(back["messages"][0]["content"], "hi");
        let reference = format!("{}{name}", blobs::REF);
        assert_eq!(back["messages"][0]["images"][0], reference.as_str());
        assert_eq!(back["messages"][1]["toolResult"]["images"][0], reference.as_str());
        // Inline data that isn't a picture the store keeps is still left out.
        assert_eq!(back["messages"][2]["attachment"], IMAGE_NOTE);
        assert_eq!(picture_refs(&back).len(), 2);
        assert_eq!(updated_at(&back), 5.0);
        // Stamped with the computer it belongs to (#3143).
        assert_eq!(home_of(&back), Some("dev-a"));
        assert_eq!(back[HOME]["device"], "Desk");
        assert_eq!(home_of(&chat), None);
        // Another computer's copy keeps its home, and its pictures are that computer's.
        let copy = json!({ "id": "s_2", "home": { "deviceId": "dev-b", "device": "Laptop" }, "messages": [] });
        let plain = chat_plaintext(&copy, "dev-a", "Desk").unwrap();
        assert_eq!(plain.home, "dev-b");
        let ChatRecord::Chat(back) = parse_chat(&plain.bytes).unwrap() else { panic!() };
        assert_eq!(back[HOME]["device"], "Laptop");
    }

    #[test]
    fn a_picture_too_large_is_left_out() {
        let huge = format!("data:image/png;base64,{}", "A".repeat(MAX_PICTURE_URL + 4));
        let chat = json!({ "id": "s_1", "messages": [{ "images": [huge] }] });
        let plain = chat_plaintext(&chat, "dev-a", "Desk").unwrap();
        assert!(plain.pictures.is_empty());
        let ChatRecord::Chat(back) = parse_chat(&plain.bytes).unwrap() else { panic!() };
        assert_eq!(back["messages"][0]["images"][0], IMAGE_NOTE);
    }

    #[test]
    fn a_picture_record_opens_only_when_its_bytes_are_its_name() {
        let bytes = b"a picture".to_vec();
        let name = format!("{:x}.png", Sha256::digest(&bytes));
        let rec = parse_picture(&picture_plaintext("dev-a", &name, &bytes)).unwrap();
        assert_eq!(rec, PictureRecord::Picture { home: "dev-a".into(), name: name.clone(), bytes: bytes.clone() });
        assert_eq!(rec.local_id(), picture_local_id("dev-a", &name));
        let gone = parse_picture(&picture_tombstone("dev-a", &name)).unwrap();
        assert_eq!(gone, PictureRecord::Deleted { home: "dev-a".into(), name: name.clone() });
        // Other bytes under its name, a name that isn't a blob name, no computer: refused.
        assert_eq!(parse_picture(&picture_plaintext("dev-a", &name, b"something else")), None);
        assert_eq!(parse_picture(&picture_plaintext("dev-a", "../x.png", &bytes)), None);
        assert_eq!(parse_picture(&picture_plaintext("", &name, &bytes)), None);
        assert_eq!(parse_picture(br#"{"v":2}"#), None);
    }

    #[test]
    fn the_largest_picture_fits_the_server_cap_once_sealed() {
        let plain = picture_plaintext("dev-a", &format!("{}.png", "a".repeat(64)), &vec![0; MAX_PICTURE_BYTES]);
        assert!(sealed_len(plain.len()) <= MAX_SEALED_BYTES);
    }

    #[test]
    fn incognito_and_sync_off_chats_never_sync_and_local_only_mode_does() {
        assert_eq!(chat_plaintext(&json!({ "id": "a", "incognito": true }), "dev-a", "Desk"), Err(Skip::Incognito));
        assert_eq!(chat_plaintext(&json!({ "id": "a", "syncOff": true }), "dev-a", "Desk"), Err(Skip::SyncOff));
        assert!(chat_plaintext(&json!({ "id": "a", "syncOff": false }), "dev-a", "Desk").is_ok());
        assert!(
            chat_plaintext(&json!({ "id": "a", "offline": true }), "dev-a", "Desk").is_ok(),
            "the Local only mode is where models run, not whether it syncs"
        );
        let huge = json!({ "id": "a", "messages": [{ "content": "x".repeat(MAX_CHAT_BYTES) }] });
        assert_eq!(chat_plaintext(&huge, "dev-a", "Desk"), Err(Skip::TooLarge));
        let big = json!({ "id": "a", "messages": [{ "content": "x".repeat(4_500_000) }] });
        assert!(chat_plaintext(&big, "dev-a", "Desk").is_ok(), "a long agent session syncs");
    }

    #[test]
    fn the_largest_chat_fits_the_server_cap_once_sealed() {
        assert!(sealed_len(MAX_CHAT_BYTES) <= MAX_SEALED_BYTES);
        use base64::Engine;
        let kr = nekko_sync::Keyring::generate();
        let oid = nekko_sync::object_id(&kr, CHAT, "a").unwrap();
        for n in [10, 300_000, 4_500_000] {
            let blob = nekko_sync::seal_record(&kr, "acct", 1, CHAT, &oid, 1, &vec![b'x'; n]).unwrap();
            let sealed = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(blob).unwrap();
            assert_eq!(sealed.len(), sealed_len(n));
        }
    }

    #[test]
    fn tombstones_and_account_records_round_trip() {
        assert_eq!(parse_chat(&tombstone(9.0)), Some(ChatRecord::Deleted { at: 9.0 }));
        assert_eq!(parse_chat(b"{\"v\":1}"), None);
        let mut a = AccountRecord { epoch: 3, recovery_public: "rp".into(), devices: vec![], compressed: false };
        a.add(TrustedDevice { id: "d1".into(), public_key: "pk".into(), label: "Mac".into(), caps: vec![] });
        a.add(TrustedDevice { id: "d1".into(), public_key: "pk".into(), label: "Mac Studio".into(), caps: vec![] });
        let back = AccountRecord::parse(&a.to_bytes()).unwrap();
        assert_eq!(back, a);
        assert_eq!(back.devices.len(), 1);
        assert!(back.trusts("d1") && !back.trusts("d2"));
        assert!(back.lists("d1", "pk") && !back.lists("d1", "other"));
        // Capabilities and the compressed mark round trip, unknown names included; a record without
        // them (an older build wrote it) reads as none.
        let mut b = back.clone();
        b.devices[0].caps = vec![CAP_DEFLATE.into(), "future".into()];
        b.compressed = true;
        assert_eq!(AccountRecord::parse(&b.to_bytes()).unwrap(), b);
        assert!(b.all_read_deflate() && !a.all_read_deflate());
        assert!(!AccountRecord::default().all_read_deflate(), "no device listed is not everyone");
        assert!(!String::from_utf8(a.to_bytes()).unwrap().contains("caps"));
        // The old format, or an epoch of 0, is refused.
        assert_eq!(AccountRecord::parse(br#"{"v":1,"recoveryPublic":"rp","devices":[]}"#), None);
        assert_eq!(AccountRecord::parse(br#"{"v":2,"epoch":0,"recoveryPublic":"rp","devices":[]}"#), None);
    }

    #[test]
    fn archives_extend_v1_without_implying_a_restore() {
        let old = pins_plaintext("old", &BTreeMap::new());
        assert!(serde_json::from_slice::<Value>(&old).unwrap().get("archives").is_none());
        assert!(parse_pins(&old).unwrap().archives.is_empty());
        let summaries = [
            json!({"id":"archived", "archivedAt":10, "archiveChangedAt":11}),
            json!({"id":"restored", "archivedAt":null, "archiveChangedAt":12}),
            json!({"id":"unstamped", "archivedAt":13, "updatedAt":99}),
        ];
        let r = PinsRecord::from_summaries("new", &summaries, |_| false);
        let bytes = lifecycle_plaintext("new", &r.entries, &r.archives);
        let wire: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(wire["v"], 1);
        assert_eq!(wire["pins"], json!({}));
        assert_eq!(
            wire["archives"],
            json!({"archived":{"archivedAt":10.0,"at":11.0}, "restored":{"archivedAt":null,"at":12.0}})
        );
        assert_eq!(parse_pins(&bytes).unwrap(), r);
        let malformed = br#"{"v":1,"deviceId":"a","pins":{"p":{"pinned":true,"at":5}},"archives":{"bad":{"at":20},"bad-type":{"archivedAt":"unknown","at":20}}}"#;
        let r = parse_pins(malformed).unwrap();
        assert!(r.archives.is_empty());
        assert!(r.entries["p"].pinned);
    }

    #[test]
    fn exclusions_apply_to_both_decision_maps() {
        let summary = |id| json!({"id":id,"pinned":true,"pinChangedAt":1,"archivedAt":2,"archiveChangedAt":3});
        let mut private = summary("private");
        private["incognito"] = json!(true);
        let mut off = summary("off");
        off["syncOff"] = json!(true);
        let r =
            PinsRecord::from_summaries("me", &[private.clone(), off.clone(), summary("gone"), summary("ok")], |id| {
                id == "gone"
            });
        assert_eq!(r.entries.keys().collect::<Vec<_>>(), ["ok"]);
        assert_eq!(r.archives.keys().collect::<Vec<_>>(), ["ok"]);
        for mut chat in [private, off] {
            let restore = ArchiveEntry { archived_at: None, at: 20.0 };
            assert!(!apply_decisions(chat.as_object_mut().unwrap(), None, Some(&restore)));
            assert_eq!(chat["archivedAt"], 2);
        }
    }

    #[test]
    fn pin_and_archive_have_independent_winners_and_a_stable_tie_break() {
        let a = PinsRecord::from_summaries(
            "a",
            &[json!({"id":"c", "pinned":true, "pinChangedAt":50, "archivedAt":30, "archiveChangedAt":40})],
            |_| false,
        );
        let b = PinsRecord::from_summaries(
            "b",
            &[json!({"id":"c", "pinned":false, "pinChangedAt":20, "archivedAt":null, "archiveChangedAt":40})],
            |_| false,
        );
        for pair in [[&a, &b], [&b, &a]] {
            let pins = merge_pins(&pair);
            let archives = merge_decisions(pair.iter().map(|r| (r.device_id.as_str(), &r.archives)), |e| e.at);
            assert_eq!(pins["c"].1, "a");
            assert_eq!(archives["c"].1, "b");
            let mut chat = json!({"archivedAt":30,"archiveChangedAt":39,"order":8,"updatedAt":99});
            let (pin, archive) = (Some(pins["c"].0), Some(archives["c"].0));
            assert!(apply_decisions(chat.as_object_mut().unwrap(), pin, archive));
            assert_eq!(
                chat,
                json!({"archivedAt":null,"archiveChangedAt":40.0,"pinned":true,"pinChangedAt":50.0,"order":8,"updatedAt":99})
            );
            assert!(!apply_decisions(chat.as_object_mut().unwrap(), pin, archive));
            chat["archiveChangedAt"] = json!(41);
            chat["archivedAt"] = json!(41);
            assert!(!apply_decisions(chat.as_object_mut().unwrap(), pin, archive));
        }
    }

    #[test]
    fn refreshing_a_foreign_copy_preserves_pending_restore_but_takes_newer_archive() {
        let local = json!({"archivedAt":null,"archiveChangedAt":7,"order":4,"pinned":false,"pinChangedAt":2});
        let original =
            json!({"home":{"deviceId":"a"},"order":1,"updatedAt":99,"pinned":true,"pinChangedAt":3,"archivedAt":5});
        for (incoming_at, expected_at) in [(None, 7), (Some(6), 7), (Some(7), 7), (Some(8), 8)] {
            let mut incoming = original.clone();
            if let Some(at) = incoming_at {
                incoming["archiveChangedAt"] = json!(at);
            }
            preserve_copy(&local, &mut incoming, "b");
            assert_eq!(incoming["archiveChangedAt"], expected_at);
            assert_eq!(incoming["archivedAt"], if expected_at == 8 { json!(5) } else { Value::Null });
            assert_eq!(incoming["updatedAt"], 99);
            assert_eq!(incoming["pinned"], true);
            assert_eq!(incoming["order"], 4);
        }
    }

    #[test]
    fn pins_records_round_trip_and_merge_last_writer_wins() {
        use std::collections::BTreeMap;
        let mut entries_a: BTreeMap<String, PinsEntry> = BTreeMap::new();
        entries_a.insert("chat-1".into(), PinsEntry { pinned: true, at: 100.0 });
        entries_a.insert("chat-2".into(), PinsEntry { pinned: false, at: 50.0 });
        let plain_a = pins_plaintext("dev-a", &entries_a);
        let rec_a = parse_pins(&plain_a).unwrap();
        assert_eq!(rec_a.device_id, "dev-a");
        assert!(rec_a.entries["chat-1"].pinned);
        assert_eq!(rec_a.entries["chat-1"].at, 100.0);
        assert!(!rec_a.entries["chat-2"].pinned);

        // Device B pins chat-2 later, unpins chat-1 earlier.
        let mut entries_b: BTreeMap<String, PinsEntry> = BTreeMap::new();
        entries_b.insert("chat-1".into(), PinsEntry { pinned: false, at: 60.0 });
        entries_b.insert("chat-2".into(), PinsEntry { pinned: true, at: 200.0 });
        let plain_b = pins_plaintext("dev-b", &entries_b);
        let rec_b = parse_pins(&plain_b).unwrap();

        // Merge: chat-1 at=100 (dev-a) beats at=60 (dev-b); chat-2 at=200 (dev-b) beats at=50 (dev-a).
        let pair_ab = [&rec_a, &rec_b];
        let merged = merge_pins(&pair_ab);
        assert!(merged["chat-1"].0.pinned); // dev-a's pin wins
        assert!(merged["chat-2"].0.pinned); // dev-b's pin wins

        // Tie on timestamp: lexicographically larger device id wins.
        let mut entries_c: BTreeMap<String, PinsEntry> = BTreeMap::new();
        entries_c.insert("chat-3".into(), PinsEntry { pinned: true, at: 300.0 });
        let plain_c = pins_plaintext("dev-c", &entries_c);
        let rec_c = parse_pins(&plain_c).unwrap();
        let mut entries_d: BTreeMap<String, PinsEntry> = BTreeMap::new();
        entries_d.insert("chat-3".into(), PinsEntry { pinned: false, at: 300.0 });
        let plain_d = pins_plaintext("dev-d", &entries_d);
        let rec_d = parse_pins(&plain_d).unwrap();
        // dev-d > dev-c lexicographically, so dev-d's unpin wins.
        let pair_cd = [&rec_c, &rec_d];
        let tie = merge_pins(&pair_cd);
        assert!(!tie["chat-3"].0.pinned);
        assert_eq!(tie["chat-3"].1, "dev-d");

        // Tombstoned/absent chats: a chat not in the summaries is simply not applied; the record
        // still round-trips and parses, pruning happens at apply time.
        let no_entries: BTreeMap<String, PinsEntry> = BTreeMap::new();
        let empty = pins_plaintext("dev-a", &no_entries);
        assert!(parse_pins(&empty).is_some());

        // Invalid records refused.
        assert!(parse_pins(br#"{"v":2,"deviceId":"a","pins":{}}"#).is_none());
        assert!(parse_pins(br#"{"v":1,"pins":{}}"#).is_none()); // no deviceId
        assert!(parse_pins(br#"{"v":1,"deviceId":"","pins":{}}"#).is_none()); // empty deviceId
    }
}
