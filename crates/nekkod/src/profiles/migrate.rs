//! The move from the flat layout (layout 1) into a folder per profile,
//! `profiles/<id>/` (layout 2): spec/platform/profiles.md, "Migration".
//!
//! Runs at start, under the data folder's lock and after the layout guard,
//! when the folder is at layout 1 and Settings > Developer > Experimental >
//! Profiles is on (or a move already started: it is always finished). Every
//! step is idempotent and recorded in [`JOURNAL`], so a crash at any point
//! resumes at the next start. Nothing is copied but a chat's pictures (a
//! chat moving to another profile takes a copy of the ones it refers to);
//! files move by rename, on one volume.
//!
//! The steps, in order:
//!
//! 1. **Plan.** The profiles (`profiles` in settings.json, the implicit
//!    `p_personal` when there are none); the first is the *legacy* profile,
//!    which inherits everything from before profiles. Which chats belong to
//!    another profile (their `profileId`; none, or an unknown one, is the
//!    legacy profile's), and which folders (`workspaceId`,
//!    `supportingWorkspaceIds`) chats of which profiles used. Saved in the
//!    journal, so a resumed move does the same thing.
//! 2. **Layout.** `layout.json` becomes 2 before anything moves, so a build
//!    from before profiles refuses the folder from here on (its layout guard,
//!    #4564) instead of opening a half-moved one. The journal, not the
//!    layout, says the move is under way: a start that finds it resumes,
//!    whatever the layout says.
//! 3. **Folders.** `profiles/<id>/` for every profile.
//! 4. **Settings.** `settings.json` splits with `nekko_settings::split_keys`:
//!    every profile key goes to the legacy profile's `settings.json` before
//!    the machine file loses it, so no split store ever opens a file that
//!    still holds the other file's keys (it would drop them at its next save).
//!    Other profiles start with no settings of their own.
//! 5. **Secrets.** The legacy profile's settings secrets and sign-in tokens
//!    are re-keyed into its vault namespace now (read under the old name,
//!    written under the new one, read back, then the old one removed); the
//!    rest (connected computers', Nekko Cloud's) are adopted the first time
//!    they are read, which the namespace does by itself.
//! 6. **Folders by profile.** A folder only one other profile's chats used
//!    moves to that profile's settings. One used by chats of more than one
//!    profile stays with the legacy profile and is recorded in
//!    `profiles/shared-folders.json`, to be asked about once
//!    (`profiles:sharedFolders`, `profiles:resolveSharedFolder`).
//! 7. **Chats.** Each chat of another profile moves to that profile's
//!    `sessions/`, with its command log, the pictures it refers to (copied),
//!    its pending changes, pictures, attachments and audit trail.
//! 8. **Lists.** The entries of another profile in the lists every profile
//!    has its own of move to that profile's list: agent watches (by their
//!    chat), scheduled tasks and workflows (by their `profileId`).
//! 9. **Entries.** Every other [`PROFILE_ENTRIES`] name moves into the legacy
//!    profile's folder. The chat list's saved index is removed (it is rebuilt).
//! 10. **Registry.** `profiles.json`: the profiles that have folders and the
//!     legacy profile's id, which fixes the profile that adopts old secrets.
//!     Then the journal goes, last.
//!
//! A start in layout 2 then [`sweep`]s: a per-profile name an older build
//! wrote at the top of the data folder moves into the legacy profile.

use super::manifest::PROFILE_ENTRIES;
use super::registry::ids_of;
use super::scope::{MachineDir, PROFILES_DIR, ProfileScope};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::Path;

/// The move's journal, at the top of the data folder. Not `migration.json`,
/// which is the desktop app's data-folder move (packages/profile).
pub const JOURNAL: &str = "profiles-migration.json";
/// The registry: which profiles have folders, and the legacy profile.
pub const REGISTRY: &str = "profiles.json";
/// Folders chats of more than one profile used, not yet asked about (in `profiles/`).
pub const SHARED_FOLDERS: &str = "shared-folders.json";
/// The layout this module writes.
pub const LAYOUT: u64 = 2;
/// The exit code of a daemon whose start stopped because the move could not
/// go on (a file held open, a full disk): the desktop app says so and what
/// to do, instead of restarting into the same error.
pub const STOPPED_EXIT: u8 = 5;

/// What the journal holds.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub version: u32,
    /// Every profile, in the user's order.
    pub profiles: Vec<String>,
    /// The profile that inherits the data from before profiles.
    pub legacy_profile_id: String,
    /// Chats of a profile other than the legacy one: chat id to profile id.
    pub moves: BTreeMap<String, String>,
    /// Folder (workspace) id to the profiles whose chats used it.
    pub folders: BTreeMap<String, BTreeSet<String>>,
    /// The steps finished so far.
    pub done: Vec<String>,
}

/// A folder chats of more than one profile used (`profiles/shared-folders.json`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedFolder {
    pub workspace_id: String,
    pub name: String,
    pub path: String,
    /// The profiles whose chats used it, the legacy one (which keeps it until asked) first.
    pub profiles: Vec<String>,
}

/// The legacy profile and the profiles with folders, from `profiles.json`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Registry {
    pub version: u32,
    pub legacy_profile_id: String,
    pub profiles: Vec<String>,
    /// Profiles deleted since: their ids are never used again, and a folder
    /// of one found at a start (something wrote it after the delete) is removed.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub deleted: Vec<String>,
}

/// What [`run`] did.
#[derive(Debug, PartialEq)]
pub enum Outcome {
    /// Profiles is off and no move had started: the folder stays flat.
    NotWanted,
    /// The folder is in layout 2 now.
    Moved(Registry),
}

/// A test hook: stop with an error after this many steps (every rename,
/// write and copy is one), as a crash there would.
#[derive(Default)]
pub struct Hooks {
    pub fail_after: Option<usize>,
    ticks: std::cell::Cell<usize>,
}

impl Hooks {
    #[cfg(test)]
    pub fn fail_after(n: usize) -> Self {
        Self { fail_after: Some(n), ..Self::default() }
    }

    fn tick(&self) -> Result<(), String> {
        let n = self.ticks.get() + 1;
        self.ticks.set(n);
        match self.fail_after {
            Some(limit) if n > limit => Err(format!("stopped after {limit} steps (test)")),
            _ => Ok(()),
        }
    }
}

/// Whether this start moves the data folder: a move under way ([`under_way`])
/// always finishes; otherwise the folder must be flat (layout 1, checked by
/// the caller) with Profiles turned on in its settings.
pub fn wanted(machine: &MachineDir) -> bool {
    under_way(machine) || profiles_on(&read_object(&machine.dir().join("settings.json")))
}

/// Whether a move started and has not finished: its journal is there. The
/// layout is 2 by then (or about to be), so only this tells a half-moved
/// folder from a moved one.
pub fn under_way(machine: &MachineDir) -> bool {
    machine.dir().join(JOURNAL).exists()
}

fn profiles_on(settings: &Map<String, Value>) -> bool {
    settings.get("experimental").and_then(|e| e.get("profiles")) == Some(&Value::Bool(true))
}

/// Move the data folder to layout 2 when [`wanted`]; see the module docs.
pub fn run(machine: &MachineDir) -> Result<Outcome, String> {
    run_with(machine, &Hooks::default())
}

pub fn run_with(machine: &MachineDir, hooks: &Hooks) -> Result<Outcome, String> {
    let data = machine.dir();
    // Already moved, and not part way: nothing to do again.
    if crate::layout::check(data)? >= LAYOUT && !under_way(machine) {
        return read_registry(machine)
            .map(Outcome::Moved)
            .ok_or_else(|| format!("the data folder is in layout {LAYOUT} but {REGISTRY} cannot be read"));
    }
    if !wanted(machine) {
        return Ok(Outcome::NotWanted);
    }
    let mut plan = match read_journal(data)? {
        Some(plan) => plan,
        None => {
            let plan = plan(data)?;
            write_json(&data.join(JOURNAL), &serde_json::to_value(&plan).map_err(|e| e.to_string())?)?;
            hooks.tick()?;
            plan
        }
    };
    let legacy = ProfileScope::of(machine, &plan.legacy_profile_id, true);
    let profiles = plan.profiles.clone();
    let (moves, folders) = (plan.moves.clone(), plan.folders.clone());
    let legacy_id = plan.legacy_profile_id.clone();
    let mut step = |name: &str, f: &mut dyn FnMut() -> Result<(), String>| -> Result<(), String> {
        if plan.done.iter().any(|d| d == name) {
            return Ok(());
        }
        f()?;
        plan.done.push(name.to_string());
        write_json(&data.join(JOURNAL), &serde_json::to_value(&plan).map_err(|e| e.to_string())?)?;
        hooks.tick()
    };

    // Before the first change: from here on a build from before profiles
    // refuses the folder rather than open it half moved and write beside it.
    step("layout", &mut || write_json(&data.join(crate::layout::LAYOUT_FILE), &json!({ "version": LAYOUT })))?;
    step("folders", &mut || {
        for id in &profiles {
            std::fs::create_dir_all(machine.profile_dir(id)).map_err(|e| format!("profiles/{id}: {e}"))?;
        }
        Ok(())
    })?;
    step("settings", &mut || split_settings(data, legacy.dir(), hooks))?;
    step("secrets", &mut || {
        // Opening the legacy profile's stores reads each secret through its
        // namespace, which re-keys it (keys.rs, nekko_vault::ProfileVault).
        let settings = crate::settings::Settings::open(machine, &legacy, crate::hub::Hub::new());
        let _ = settings.store.get();
        // With a keystore the tokens are one item there (tokens.json is gone).
        let _ = crate::keys::tokens(machine, &legacy).load();
        Ok(())
    })?;
    step("folders-by-profile", &mut || sort_folders(machine, &legacy_id, &folders, hooks))?;
    step("chats", &mut || {
        for (chat, profile) in &moves {
            move_chat(data, &machine.profile_dir(profile), chat, hooks)?;
        }
        // A copy a stop cut short, whose chat had moved by the next start.
        for profile in &profiles {
            let blobs = nekko_store::blobs::dir(&machine.profile_dir(profile).join("sessions"));
            for entry in std::fs::read_dir(blobs).into_iter().flatten().flatten() {
                if entry.file_name().to_string_lossy().ends_with(PART) {
                    remove(&entry.path())?;
                }
            }
        }
        Ok(())
    })?;
    step("lists", &mut || split_lists(machine, &legacy_id, &profiles, &moves, hooks))?;
    step("entries", &mut || {
        remove(&data.join(nekko_store::CHAT_LIST_INDEX))?;
        for name in PROFILE_ENTRIES.iter().filter(|n| **n != "settings.json") {
            move_entry(&data.join(name), &legacy.dir().join(name), hooks)?;
        }
        Ok(())
    })?;
    let registry =
        Registry { version: 1, legacy_profile_id: legacy_id.clone(), profiles: profiles.clone(), deleted: Vec::new() };
    step("registry", &mut || write_json(&data.join(REGISTRY), &serde_json::to_value(&registry).unwrap()))?;
    remove(&data.join(JOURNAL))?;
    Ok(Outcome::Moved(registry))
}

/// Step 1: what the move will do, read from the flat folder.
fn plan(data: &Path) -> Result<Plan, String> {
    let path = data.join("settings.json");
    let settings = if path.exists() {
        let text = std::fs::read_to_string(&path).map_err(|e| format!("settings.json: {e}"))?;
        match serde_json::from_str::<Value>(&text) {
            Ok(Value::Object(o)) => o,
            // Never split a file this build cannot read: it would be lost.
            _ => return Err("settings.json is not a settings file this build can read".into()),
        }
    } else {
        Map::new()
    };
    let profiles = ids_of(&Value::Object(settings));
    for id in &profiles {
        if !nekko_cloud::vault::is_profile_id(id) {
            return Err(format!("{id:?} cannot name a profile's folder"));
        }
    }
    let legacy = profiles[0].clone();
    let mut plan =
        Plan { version: 1, profiles: profiles.clone(), legacy_profile_id: legacy.clone(), ..Plan::default() };
    for (chat, head) in chats(&data.join("sessions")) {
        let owner = head
            .profile_id
            .as_ref()
            .and_then(Value::as_str)
            .filter(|p| profiles.iter().any(|id| id == p))
            .unwrap_or(&legacy)
            .to_string();
        for folder in head.folders() {
            plan.folders.entry(folder).or_default().insert(owner.clone());
        }
        if owner != legacy {
            plan.moves.insert(chat, owner);
        }
    }
    Ok(plan)
}

/// The part of a chat file the plan reads.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChatHead {
    profile_id: Option<Value>,
    workspace_id: Option<Value>,
    supporting_workspace_ids: Option<Value>,
}

impl ChatHead {
    fn folders(&self) -> Vec<String> {
        let one = self.workspace_id.as_ref().and_then(Value::as_str).map(str::to_string);
        let more = self.supporting_workspace_ids.as_ref().and_then(Value::as_array).into_iter().flatten();
        one.into_iter().chain(more.filter_map(|v| v.as_str().map(str::to_string))).filter(|s| !s.is_empty()).collect()
    }
}

/// The chats in `sessions` (`<id>.json`), by id.
fn chats(sessions: &Path) -> Vec<(String, ChatHead)> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(sessions).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(id) = name.strip_suffix(".json") else { continue };
        if id.is_empty() || !entry.file_type().is_ok_and(|t| t.is_file()) {
            continue;
        }
        let Ok(bytes) = std::fs::read(entry.path()) else { continue };
        if let Ok(head) = serde_json::from_slice::<ChatHead>(&bytes) {
            out.push((id.to_string(), head));
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

/// Step 4. Idempotent: the profile keys still in the flat file are added to
/// (and win over) the profile file's, then the flat file keeps the machine keys.
fn split_settings(data: &Path, legacy: &Path, hooks: &Hooks) -> Result<(), String> {
    let flat = data.join("settings.json");
    if !flat.exists() {
        return Ok(());
    }
    let (machine, profile) = nekko_settings::split_keys(&read_object(&flat));
    let target = legacy.join("settings.json");
    if !profile.is_empty() {
        let mut mine = read_object(&target);
        for (k, v) in profile {
            mine.insert(k, v);
        }
        write_json(&target, &Value::Object(mine))?;
        hooks.tick()?;
    }
    write_json(&flat, &Value::Object(machine))?;
    hooks.tick()
}

/// Step 6: a folder only another profile's chats used becomes that profile's;
/// one used by chats of several profiles stays the legacy profile's and is
/// recorded to be asked about.
fn sort_folders(
    machine: &MachineDir,
    legacy: &str,
    folders: &BTreeMap<String, BTreeSet<String>>,
    hooks: &Hooks,
) -> Result<(), String> {
    let legacy_file = machine.profile_dir(legacy).join("settings.json");
    let mut shared = Vec::new();
    for (id, users) in folders {
        let Some(folder) = workspaces(&read_object(&legacy_file)).into_iter().find(|w| w["id"] == json!(id)) else {
            // Already moved (a resumed move), or no longer listed.
            continue;
        };
        if users.len() > 1 {
            let mut profiles: Vec<String> = users.iter().filter(|p| *p != legacy).cloned().collect();
            profiles.insert(0, legacy.to_string());
            shared.push(SharedFolder {
                workspace_id: id.clone(),
                name: folder["name"].as_str().unwrap_or_default().to_string(),
                path: folder["path"].as_str().unwrap_or_default().to_string(),
                profiles,
            });
            continue;
        }
        let Some(owner) = users.iter().next().filter(|p| *p != legacy) else { continue };
        // To the owner first, then out of the legacy profile: a crash between leaves it in both.
        add_workspace(&machine.profile_dir(owner).join("settings.json"), &folder)?;
        hooks.tick()?;
        let mut theirs = read_object(&legacy_file);
        let kept: Vec<Value> = workspaces(&theirs).into_iter().filter(|w| w["id"] != json!(id)).collect();
        theirs.insert("workspaces".into(), Value::Array(kept));
        write_json(&legacy_file, &Value::Object(theirs))?;
        hooks.tick()?;
    }
    let file = machine.dir().join(PROFILES_DIR).join(SHARED_FOLDERS);
    let mut pending = read_shared(&file);
    for s in shared {
        if !pending.iter().any(|p| p.workspace_id == s.workspace_id) {
            pending.push(s);
        }
    }
    if !pending.is_empty() {
        write_json(&file, &serde_json::to_value(&pending).unwrap())?;
        hooks.tick()?;
    }
    Ok(())
}

/// The lists whose entries name their profile, and how: `true` by the chat
/// (`sessionId`) an entry is for, `false` by its own `profileId`.
const LISTS: [(&str, bool); 3] = [("agent-watches.json", true), ("tasks.json", false), ("workflows.json", false)];

/// Step 8: each entry of [`LISTS`] that is another profile's goes to that
/// profile's list (added before the flat list loses it, and only once, so a
/// resumed move does it again safely); the flat list keeps the legacy
/// profile's and moves with the other entries. A list this build cannot read
/// moves whole to the legacy profile.
fn split_lists(
    machine: &MachineDir,
    legacy: &str,
    profiles: &[String],
    moves: &BTreeMap<String, String>,
    hooks: &Hooks,
) -> Result<(), String> {
    for (name, by_chat) in LISTS {
        let flat = machine.dir().join(name);
        let Some(Value::Array(all)) = std::fs::read(&flat).ok().and_then(|b| serde_json::from_slice(&b).ok()) else {
            continue;
        };
        let owner = |entry: &Value| -> String {
            let field = |k: &str| entry.get(k).and_then(Value::as_str);
            let named = if by_chat {
                field("sessionId").and_then(|chat| moves.get(chat)).map(String::as_str)
            } else {
                field("profileId").filter(|p| profiles.iter().any(|id| id == p))
            };
            named.unwrap_or(legacy).to_string()
        };
        let mut theirs: BTreeMap<String, Vec<Value>> = BTreeMap::new();
        let mut kept = Vec::new();
        for entry in all {
            match owner(&entry) {
                p if p == legacy => kept.push(entry),
                p => theirs.entry(p).or_default().push(entry),
            }
        }
        if theirs.is_empty() {
            continue;
        }
        for (profile, entries) in theirs {
            let file = machine.profile_dir(&profile).join(name);
            let mut list = match std::fs::read(&file).ok().and_then(|b| serde_json::from_slice(&b).ok()) {
                Some(Value::Array(list)) => list,
                _ => Vec::new(),
            };
            for entry in entries {
                if !list.contains(&entry) {
                    list.push(entry);
                }
            }
            write_json(&file, &Value::Array(list))?;
            hooks.tick()?;
        }
        write_json(&flat, &Value::Array(kept))?;
        hooks.tick()?;
    }
    Ok(())
}

fn workspaces(settings: &Map<String, Value>) -> Vec<Value> {
    settings.get("workspaces").and_then(Value::as_array).cloned().unwrap_or_default()
}

/// Add `folder` to the `workspaces` of the settings file `file`, unless its id is there.
fn add_workspace(file: &Path, folder: &Value) -> Result<(), String> {
    let mut s = read_object(file);
    let mut list = workspaces(&s);
    if list.iter().any(|w| w["id"] == folder["id"]) {
        return Ok(());
    }
    list.push(folder.clone());
    s.insert("workspaces".into(), Value::Array(list));
    write_json(file, &Value::Object(s))
}

fn read_shared(file: &Path) -> Vec<SharedFolder> {
    std::fs::read(file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

/// The folders chats of more than one profile used, not yet asked about.
pub fn shared_folders(machine: &MachineDir) -> Vec<SharedFolder> {
    read_shared(&machine.dir().join(PROFILES_DIR).join(SHARED_FOLDERS))
}

/// Take workspace `workspace_id` off the pending shared folders, returning
/// it (`None` when it was not pending). The caller acts on the answer
/// through the open settings stores (`profiles:resolveSharedFolder`).
pub fn take_shared_folder(machine: &MachineDir, workspace_id: &str) -> Result<Option<SharedFolder>, String> {
    let file = machine.dir().join(PROFILES_DIR).join(SHARED_FOLDERS);
    let mut pending = read_shared(&file);
    let Some(at) = pending.iter().position(|p| p.workspace_id == workspace_id) else { return Ok(None) };
    let entry = pending.remove(at);
    if pending.is_empty() { remove(&file) } else { write_json(&file, &serde_json::to_value(&pending).unwrap()) }?;
    Ok(Some(entry))
}

/// What a picture being copied is called until it is whole.
const PART: &str = ".part";

/// Step 7 for one chat: its pictures (copied, since other chats may share
/// them), its pending changes, its agent pictures and attachments, its audit
/// trail, any other file of it in `sessions/` (the command log), and the
/// chat itself last, so a resumed move still finds it.
fn move_chat(data: &Path, to: &Path, chat: &str, hooks: &Hooks) -> Result<(), String> {
    let sessions = data.join("sessions");
    let file = sessions.join(format!("{chat}.json"));
    if !file.exists() {
        return Ok(());
    }
    let text = std::fs::read_to_string(&file).unwrap_or_default();
    let blobs = nekko_store::blobs::dir(&sessions);
    for name in blob_refs(&text) {
        let (from, dest) = (blobs.join(&name), nekko_store::blobs::dir(&to.join("sessions")).join(&name));
        if from.is_file() && !dest.exists() {
            let parent = dest.parent().unwrap();
            std::fs::create_dir_all(parent).map_err(|e| format!("could not make {}: {e}", parent.display()))?;
            let part = dest.with_file_name(format!("{name}{PART}"));
            std::fs::copy(&from, &part)
                .map_err(|e| format!("could not copy {} to {}: {e}", from.display(), part.display()))?;
            rename(&part, &dest)
                .map_err(|e| format!("could not move {} to {}: {e}", part.display(), dest.display()))?;
            hooks.tick()?;
        }
    }
    move_entry(
        &data.join("changes").join(format!("{chat}.json")),
        &to.join("changes").join(format!("{chat}.json")),
        hooks,
    )?;
    for folder in ["agent-pictures", "attachments"] {
        move_entry(&data.join(folder).join(chat), &to.join(folder).join(chat), hooks)?;
    }
    // Its audit trail (`audit/<id>.jsonl` and the older `<id>.1.jsonl`), and
    // any other file of it in `sessions/` (the command log).
    let prefix = format!("{chat}.");
    for folder in ["audit", "sessions"] {
        for entry in std::fs::read_dir(data.join(folder)).into_iter().flatten().flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with(&prefix) && !(folder == "sessions" && name == format!("{chat}.json")) {
                move_entry(&entry.path(), &to.join(folder).join(&name), hooks)?;
            }
        }
    }
    move_entry(&file, &to.join("sessions").join(format!("{chat}.json")), hooks)
}

/// The picture files (`sessions/blobs/<name>`) a chat file refers to.
fn blob_refs(text: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for (at, _) in text.match_indices(nekko_store::blobs::REF) {
        let rest = &text[at + nekko_store::blobs::REF.len()..];
        let name: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '.').collect();
        if nekko_store::blobs::valid_name(&name) {
            out.insert(name);
        }
    }
    out
}

/// Move `from` to `to` by rename. Nothing to do when `from` is gone (moved
/// already). When both exist (only after an older build wrote `from` again),
/// a folder's entries move one by one into `to`, and a file stays where it
/// is, reported: the moved copy is kept.
fn move_entry(from: &Path, to: &Path, hooks: &Hooks) -> Result<(), String> {
    let Ok(meta) = std::fs::symlink_metadata(from) else { return Ok(()) };
    if !to.exists() {
        if let Some(parent) = to.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
        }
        rename(from, to).map_err(|e| format!("could not move {} to {}: {e}", from.display(), to.display()))?;
        return hooks.tick();
    }
    if meta.is_dir() && to.is_dir() {
        for entry in std::fs::read_dir(from).map_err(|e| format!("could not read {}: {e}", from.display()))?.flatten() {
            move_entry(&entry.path(), &to.join(entry.file_name()), hooks)?;
        }
        if std::fs::read_dir(from).map(|mut d| d.next().is_none()).unwrap_or(false) {
            let _ = std::fs::remove_dir(from);
        }
        return Ok(());
    }
    crate::logs::note(&format!("nekkod: {} is also in {}; left where it is", from.display(), to.display()));
    Ok(())
}

/// A rename that, on Windows, waits out a moment of sharing violation (an
/// antivirus or indexer holding the file open).
fn rename(from: &Path, to: &Path) -> io::Result<()> {
    const TRIES: u32 = 10;
    let mut attempt = 0;
    loop {
        match std::fs::rename(from, to) {
            Ok(()) => return Ok(()),
            // ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION.
            Err(e) if cfg!(windows) && matches!(e.raw_os_error(), Some(5 | 32 | 33)) && attempt + 1 < TRIES => {
                attempt += 1;
                std::thread::sleep(std::time::Duration::from_millis(50 * u64::from(attempt)));
            }
            Err(e) => return Err(e),
        }
    }
}

/// A start in layout 2: a per-profile name at the top of the data folder (an
/// older build, from before the layout guard, wrote it) moves into the legacy
/// profile's folder; one the legacy profile already has stays, reported.
/// Returns the names moved.
pub fn sweep(machine: &MachineDir, registry: &Registry) -> Vec<String> {
    let data = machine.dir();
    let legacy = machine.profile_dir(&registry.legacy_profile_id);
    let _ = remove(&data.join(nekko_store::CHAT_LIST_INDEX));
    let hooks = Hooks::default();
    let mut moved = Vec::new();
    for name in PROFILE_ENTRIES.iter().filter(|n| **n != "settings.json") {
        let from = data.join(name);
        if from.exists() {
            match move_entry(&from, &legacy.join(name), &hooks) {
                Ok(()) => moved.push(name.to_string()),
                Err(e) => crate::logs::note(&format!("nekkod: {e}")),
            }
        }
    }
    moved
}

/// Move to profile in layout 2: chat `chat`'s files, from profile folder
/// `from` to profile folder `to`, as the migration moves a chat (its
/// pictures copied, the rest renamed, the chat file last).
pub fn move_chat_between(from: &Path, to: &Path, chat: &str) -> Result<(), String> {
    if !nekko_store::valid_id(chat) {
        return Err("not a chat id".into());
    }
    move_chat(from, to, chat, &Hooks::default())
}

/// Write `profiles.json` (layout 2 only: the flat layout has none).
pub fn write_registry(machine: &MachineDir, registry: &Registry) -> Result<(), String> {
    write_json(&machine.dir().join(REGISTRY), &serde_json::to_value(registry).map_err(|e| e.to_string())?)
}

/// Remove a deleted profile's folder: every file of it, as Delete profile
/// promised. Retried while Windows reports a file in use.
pub fn remove_profile_dir(machine: &MachineDir, id: &str) -> Result<(), String> {
    if !nekko_cloud::vault::is_profile_id(id) {
        return Err(format!("{id:?} cannot name a profile's folder"));
    }
    let dir = machine.profile_dir(id);
    let mut attempt: u32 = 0;
    loop {
        match std::fs::remove_dir_all(&dir) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(_) if attempt < 10 => {
                attempt += 1;
                std::thread::sleep(std::time::Duration::from_millis(50 * u64::from(attempt)));
            }
            Err(e) => return Err(format!("could not remove {}: {e}", dir.display())),
        }
    }
}

/// A start in layout 2: the folder of a profile deleted earlier, if
/// something wrote it again after the delete, goes. Returns the ids removed.
pub fn sweep_deleted(machine: &MachineDir, registry: &Registry) -> Vec<String> {
    let mut removed = Vec::new();
    for id in &registry.deleted {
        if machine.profile_dir(id).exists() {
            match remove_profile_dir(machine, id) {
                Ok(()) => removed.push(id.clone()),
                Err(e) => crate::logs::note(&format!("nekkod: {e}")),
            }
        }
    }
    removed
}

/// `profiles.json`, or `None` when the folder has none (or it cannot be read).
pub fn read_registry(machine: &MachineDir) -> Option<Registry> {
    let bytes = std::fs::read(machine.dir().join(REGISTRY)).ok()?;
    serde_json::from_slice(&bytes).ok().filter(|r: &Registry| nekko_cloud::vault::is_profile_id(&r.legacy_profile_id))
}

fn read_journal(data: &Path) -> Result<Option<Plan>, String> {
    let path = data.join(JOURNAL);
    match std::fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|e| format!("{JOURNAL} cannot be read ({e}); the move into profiles cannot resume")),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("{JOURNAL}: {e}")),
    }
}

/// A JSON object file's fields, nothing when it is missing or not an object.
fn read_object(path: &Path) -> Map<String, Value> {
    match std::fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok()) {
        Some(Value::Object(o)) => o,
        _ => Map::new(),
    }
}

fn write_json(path: &Path, value: &Value) -> Result<(), String> {
    nekko_settings::write_json_atomic(path, value).map_err(|e| format!("{}: {e}", path.display()))
}

fn remove(path: &Path) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(format!("{}: {e}", path.display())),
        _ => Ok(()),
    }
}

#[cfg(test)]
#[path = "migrate_tests.rs"]
mod tests;
