//! `sessions:previewImport`, `sessions:import`: bring another provider's export file in as
//! read-only chats (#2259).
//!
//! The file is one the person picked. It is read locally within `nekko-import`'s limits: no model
//! call, no network, nothing in it executed. A preview says what the file holds and writes
//! nothing. An import stages each picked chat with its source recorded in the batch's own folder
//! (`import-staging/<batch>/` beside the chats), then moves the whole batch in; a chat already
//! imported from the same source is left as it is. A batch that fails is taken back out whole, and
//! one the daemon stopped in the middle of is rolled back when it starts and listed as interrupted,
//! with the request it ran, for Retry. Nothing else is kept between calls: each reads the file again.

use nekko_import::archive::{Archive, Limits};
use nekko_workspace::memory;
use serde_json::{Value, json};
use std::path::PathBuf;

/// The archive a request names, opened within the limits, and which export it is.
fn open(request: &Value) -> Result<(Archive<std::io::BufReader<std::fs::File>>, nekko_import::Kind), String> {
    let text = |k: &str| request.get(k).and_then(Value::as_str).filter(|v| !v.is_empty());
    let path = text("path").ok_or("Choose an export file to import.")?;

    // Only an ordinary file, named in full: opening a pipe would wait for a writer that never
    // comes, and a device never ends.
    let path = std::path::Path::new(path);
    let ordinary = path.is_absolute() && std::fs::metadata(path).is_ok_and(|m| m.is_file());
    if !ordinary {
        return Err("The export file could not be opened: choose a file on this computer.".into());
    }
    let file = std::fs::File::open(path).map_err(|e| format!("The export file could not be opened: {e}"))?;
    let archive = Archive::open(std::io::BufReader::new(file), Limits::default())?;
    let kind = nekko_import::detect(&archive, text("provider"))?;

    Ok((archive, kind))
}

/// `previewImport({ path })`: the chats in the file by title, time and size, and which are already
/// here; no message text leaves the file. Saved memory comes with its text, because a memory entry
/// has to be read before it is picked. Chats are read one at a time and only their summaries kept.
/// It also says which account the chats will be filed under, or asks (`accountAsk`), with the
/// ChatGPT accounts connected here to pick from.
pub fn preview(store: &nekko_store::SessionStore, request: &Value, connected: &[Connected]) -> Result<Value, String> {
    let (mut archive, kind) = open(request)?;
    let rejected = archive.rejected().len();
    let provider = kind.provider();
    let requested = request.get("account").and_then(Value::as_str);

    let mut chats: Vec<Value> = Vec::new();
    let export = nekko_import::read_each(kind, &mut archive, &mut |account, chat| {
        let account = chosen_account(provider, account, connected, requested).unwrap_or_default();
        let account = account.as_str();
        chats.push(json!({
            "externalId": chat.external_id,
            "title": chat.title,
            "createdAt": chat.created_at,
            "updatedAt": chat.updated_at,
            "messages": chat.messages.len(),
            "alreadyImported": store.has_imported(provider, account, &chat.external_id, chat.created_at),
        }));
    })?;

    let chosen = chosen_account(provider, export.account.as_deref(), connected, requested);
    let account = chosen.as_deref().unwrap_or_default();
    let memories: Vec<Value> = export
        .memories
        .iter()
        .map(|entry| {
            json!({
                "externalId": entry.external_id,
                "title": entry.title,
                "body": entry.body,
                "updatedAt": entry.updated_at,
                "alreadyImported": memory::has(&data_dir(store), &memory::imported_id(provider, account, &entry.external_id)),
            })
        })
        .collect();

    Ok(json!({
        "provider": provider,
        "account": chosen,
        "accountEmail": export.account_email,
        "accountAsk": provider == CHATGPT && chosen.is_none(),
        "accountMatch": account_match(export.account_email.as_deref(), connected),
        "connectedAccounts": if provider == CHATGPT { connected.iter().map(Connected::to_json).collect() } else { Vec::new() },
        "chats": chats,
        "memories": memories,
        "memorySkipped": export.counts.memory_skipped,
        "empty": export.counts.empty,
        "unreadable": export.counts.unreadable,
        "repeated": export.counts.repeated,
        "rejectedEntries": rejected,
    }))
}

/// `importExport({ path, only?, memories? })` → the receipt. `only` lists the source chat ids to
/// bring in; without it every chat in the file comes in. `memories` names the saved-memory entries
/// to bring in; without it none do. Each chat is staged as it is read, so a
/// large export is never held whole, and the batch is moved in only once the whole file was read
/// and every chat staged. Anything failing on the way leaves nothing of this import behind.
/// `account` answers the preview's "Which account is this export from?" when it asked.
pub fn import(store: &nekko_store::SessionStore, request: &Value, connected: &[Connected]) -> Result<Value, String> {
    let (mut archive, kind) = open(request)?;
    let rejected = archive.rejected().len();
    let (provider, format) = (kind.provider(), kind.format());
    // A pick that is not a list is refused: read as no pick, it would bring in every chat.
    let only: Option<std::collections::HashSet<&str>> = match request.get("only") {
        None | Some(Value::Null) => None,
        Some(Value::Array(ids)) => Some(ids.iter().filter_map(Value::as_str).collect()),
        Some(_) => return Err("Choose the chats to import as a list.".into()),
    };

    let requested = request.get("account").and_then(Value::as_str);

    let (now, batch, folder) = claim_batch(store)?;
    let chats = folder.join(CHATS);
    let state = |s: &str| json!({ "state": s, "provider": provider, "importedAt": now, "request": request });
    if let Err(e) = write_state(&folder, &state(STAGING)) {
        abandon(&folder);
        return Err(e);
    }

    let (mut staged, mut duplicates) = (0, 0);
    let (mut off_branch, mut other_senders, mut missing_attachments, mut no_text) = (0, 0, 0, 0);
    let mut attachment_texts = 0;
    let mut failed: Option<String> = None;
    let read = nekko_import::read_each(kind, &mut archive, &mut |account, chat| {
        if failed.is_some() || only.as_ref().is_some_and(|ids| !ids.contains(&chat.external_id.as_str())) {
            return;
        }

        let mut source = json!({
            "provider": provider,
            "externalId": chat.external_id,
            "format": format,
            "batchId": batch,
            "importedAt": now,
        });
        match chosen_account(provider, account, connected, requested) {
            Some(account) => source["account"] = json!(account),
            None if provider == CHATGPT => {
                failed = Some(ASK_ACCOUNT.into());
                return;
            }
            None => {}
        }
        let record = json!({
            "title": chat.title,
            "createdAt": chat.created_at,
            "updatedAt": chat.updated_at,
            "messages": chat.messages,
        });

        match store.stage_imported(&chats, &source, &record) {
            Ok(Some(_)) => {
                staged += 1;
                off_branch += chat.off_branch;
                other_senders += chat.other_senders;
                missing_attachments += chat.missing_attachments;
                no_text += chat.no_text;
                attachment_texts += chat.attachment_texts;
            }
            Ok(None) => duplicates += 1,
            Err(e) => failed = Some(e),
        }
    });
    let export = match (read, failed) {
        (Ok(export), None) => export,
        (Err(e), _) | (Ok(_), Some(e)) => {
            // The file failed part-way, or a chat could not be saved: nothing of this import stays.
            abandon(&folder);
            return Err(e);
        }
    };

    if let Err(e) = write_state(&folder, &state(APPLYING)) {
        abandon(&folder);
        return Err(e);
    }
    let applied = store.apply_staged(&chats).and_then(|imported| {
        let memories = put_memories(store, request, &export, provider, &batch, now)?;
        finish(&folder).map(|()| (imported, memories))
    });
    let (imported, (memories_imported, memory_duplicates)) = match applied {
        Ok(applied) => applied,
        Err(e) => {
            // Taken back out whole, once more if it fails (a file held open a moment); if that fails
            // too, the folder still says `applying`, so the next start tries again.
            if roll_back(store, &batch, now).or_else(|_| roll_back(store, &batch, now)).is_ok() {
                abandon(&folder);
            }
            return Err(e);
        }
    };

    Ok(json!({
        "provider": provider,
        "batchId": batch,
        "memoriesImported": memories_imported,
        "memoryDuplicates": memory_duplicates,
        "imported": imported,
        // A chat another import of the same file brought in while this one was reading.
        "duplicates": duplicates + (staged - imported),
        "empty": if only.is_some() { 0 } else { export.counts.empty },
        "unreadable": if only.is_some() { 0 } else { export.counts.unreadable },
        "offBranchMessages": off_branch,
        "otherSenderMessages": other_senders,
        "missingAttachments": missing_attachments,
        "attachmentTexts": attachment_texts,
        "noTextMessages": no_text,
        "rejectedEntries": rejected,
    }))
}

const CHATGPT: &str = "chatgpt";
const ASK_ACCOUNT: &str = "Which account is this export from? Pick one, or name it.";
/// The longest account name a person may type in answer.
const ACCOUNT_CHARS: usize = 100;

/// A ChatGPT account signed in here (Sign in with ChatGPT), as its token names it.
#[derive(Debug, Clone, PartialEq)]
pub struct Connected {
    pub account_id: Option<String>,
    pub email: Option<String>,
}

impl Connected {
    fn to_json(&self) -> Value {
        json!({ "accountId": self.account_id, "email": self.email })
    }
}

/// The ChatGPT accounts signed in here: each enabled ChatGPT subscription provider's token, once.
/// `stored` reads a token by its key; only its account id and email are kept.
pub fn connected_chatgpt(settings: &Value, stored: impl Fn(&str) -> Option<Value>) -> Vec<Connected> {
    let mut found: Vec<Connected> = Vec::new();

    for provider in settings.get("providers").and_then(Value::as_array).into_iter().flatten() {
        let text = |k: &str| provider.get(k).and_then(Value::as_str).filter(|v| !v.is_empty());
        if text("kind") != Some(CHATGPT) || provider.get("enabled") == Some(&json!(false)) {
            continue;
        }
        let Some(token) = text("tokenKey").and_then(&stored) else { continue };
        let field = |k: &str| token.get(k).and_then(Value::as_str).filter(|v| !v.is_empty()).map(str::to_string);
        let account = Connected { account_id: field("accountId"), email: field("accountEmail") };
        if (account.account_id.is_some() || account.email.is_some()) && !found.contains(&account) {
            found.push(account);
        }
    }

    found
}

/// Which account an export's chats are filed under (#2259, Q8). Grok and Claude exports name their
/// own. For ChatGPT: the account `user.json` names; else the one the person named in the preview;
/// else the one ChatGPT account connected here. `None` means ask.
fn chosen_account(
    provider: &str,
    named: Option<&str>,
    connected: &[Connected],
    requested: Option<&str>,
) -> Option<String> {
    if provider != CHATGPT || named.is_some() {
        return named.map(str::to_string);
    }

    let requested = requested.map(str::trim).filter(|a| !a.is_empty() && !a.chars().any(char::is_control));
    if let Some(name) = requested {
        return Some(name.chars().take(ACCOUNT_CHARS).collect());
    }

    match connected {
        // Its account id only: an email is never written into a chat, and a chat syncs.
        [one] => one.account_id.clone(),
        _ => None,
    }
}

/// Whether the export's account is one connected here: `same`, `different`, or nothing to tell by.
fn account_match(email: Option<&str>, connected: &[Connected]) -> Option<&'static str> {
    let email = email?;
    if connected.is_empty() {
        return None;
    }
    let same = connected.iter().any(|c| c.email.as_deref().is_some_and(|e| e.eq_ignore_ascii_case(email)));

    Some(if same { "same" } else { "different" })
}

/// The picked saved-memory entries, written once the chats are in. Saved memory is never written
/// unless its entries are named: reading a file is not consent to make what it holds part of every
/// later chat. Returns (written, already here).
fn put_memories(
    store: &nekko_store::SessionStore,
    request: &Value,
    export: &nekko_import::chat::Export,
    provider: &str,
    batch: &str,
    now: u64,
) -> Result<(usize, usize), String> {
    let wanted: Vec<&str> =
        request.get("memories").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).collect();
    let account = export.account.as_deref().unwrap_or_default();
    let (mut written, mut duplicates) = (0, 0);

    for entry in export.memories.iter().filter(|m| wanted.contains(&m.external_id.as_str())) {
        let id = memory::imported_id(provider, account, &entry.external_id);
        let note = memory::ImportedNote {
            id: &id,
            provider,
            batch,
            title: &entry.title,
            body: &entry.body,
            created_at: entry.updated_at.unwrap_or(now),
            imported_at: now,
        };

        if memory::put_imported(&data_dir(store), &note)? {
            written += 1;
        } else {
            duplicates += 1;
        }
    }

    Ok((written, duplicates))
}

/// Take a batch back out whole: its chats and its memory notes, as undo does.
fn roll_back(store: &nekko_store::SessionStore, batch: &str, imported_at: u64) -> Result<(), String> {
    store.remove_imported_batch(batch, |_| Ok(()))?;
    memory::remove_imported(&data_dir(store), batch, imported_at)?;

    Ok(())
}

/// The data folder the chats live in: memory notes and staged imports are kept beside them.
fn data_dir(store: &nekko_store::SessionStore) -> PathBuf {
    store.dir().parent().map(std::path::Path::to_path_buf).unwrap_or_default()
}

/// Where imports are staged: beside the chats, so moving a batch in is a rename on the same disk.
const STAGING_DIR: &str = "import-staging";
/// A batch's staged chats, inside its folder.
const CHATS: &str = "chats";
/// What a batch's `state.json` says: still reading, moving in, or stopped and rolled back.
const STAGING: &str = "staging";
const APPLYING: &str = "applying";
const INTERRUPTED: &str = "interrupted";

fn staging_root(store: &nekko_store::SessionStore) -> PathBuf {
    data_dir(store).join(STAGING_DIR)
}

/// Whether `batch` is an id this daemon makes: `b_`, the import time in hex, and (since
/// 2026-11-30) `_` and a random hex part. Nothing else names a staging folder, so no request
/// reaches outside one.
fn valid_batch(batch: &str) -> bool {
    let hex = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_hexdigit());
    let Some(rest) = batch.strip_prefix("b_") else { return false };

    match rest.split_once('_') {
        Some((time, random)) => hex(time) && hex(random),
        None => hex(rest),
    }
}

/// The import time a batch id carries.
fn batch_time(batch: &str) -> Option<u64> {
    let rest = batch.strip_prefix("b_")?;
    u64::from_str_radix(rest.split('_').next()?, 16).ok()
}

/// A batch's staging folder, only for a batch id this daemon makes.
fn batch_folder(store: &nekko_store::SessionStore, batch: &str) -> Option<PathBuf> {
    valid_batch(batch).then(|| staging_root(store).join(batch))
}

/// A new batch: its time, its id and its staging folder. The random part keeps two batches apart
/// even when the clock repeats a millisecond or steps back, so a failing import never takes out
/// another one's chats.
fn claim_batch(store: &nekko_store::SessionStore) -> Result<(u64, String, PathBuf), String> {
    let root = staging_root(store);
    std::fs::create_dir_all(&root).map_err(|e| format!("Could not start the import: {e}"))?;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);

    loop {
        let mut random = [0u8; 4];
        getrandom::fill(&mut random).map_err(|e| format!("Could not start the import: {e}"))?;
        let batch = format!("b_{now:x}_{:08x}", u32::from_be_bytes(random));
        let folder = root.join(&batch);
        match std::fs::create_dir(&folder) {
            Ok(()) => return Ok((now, batch, folder)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("Could not start the import: {e}")),
        }
    }
}

/// A batch that came in whole: its state goes first and must go, so a folder left behind (a file
/// held open on Windows, a stop right here) never reads as an import cut short.
fn finish(folder: &std::path::Path) -> Result<(), String> {
    match std::fs::remove_file(folder.join("state.json")) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(format!("Could not finish the import: {e}")),
        _ => {}
    }
    abandon(folder);

    Ok(())
}

/// Remove a batch's folder, its state first, so whatever stays behind says nothing.
fn abandon(folder: &std::path::Path) {
    let _ = std::fs::remove_file(folder.join("state.json"));
    let _ = std::fs::remove_dir_all(folder);
}

fn write_state(folder: &std::path::Path, state: &Value) -> Result<(), String> {
    std::fs::create_dir_all(folder.join(CHATS)).map_err(|e| format!("Could not start the import: {e}"))?;
    nekko_js::fs::atomic_write(&folder.join("state.json"), state.to_string().as_bytes(), Default::default())
        .map_err(|e| format!("Could not start the import: {e}"))
}

fn read_state(folder: &std::path::Path) -> Option<Value> {
    serde_json::from_str(&std::fs::read_to_string(folder.join("state.json")).ok()?).ok()
}

/// Whether a batch's state can't be read right now although it is there (a file held open):
/// such a folder is left for the next start rather than taken for one with nothing to recover.
fn state_held(folder: &std::path::Path) -> bool {
    std::fs::read(folder.join("state.json")).is_err_and(|e| e.kind() != std::io::ErrorKind::NotFound)
}

/// At start, before any channel is served: every import the daemon stopped in the middle of is
/// taken back out (its staged chats, and any it had moved in already) and kept as interrupted, so
/// the person sees it and can retry it. Returns how many were rolled back.
pub fn recover(store: &nekko_store::SessionStore) -> usize {
    let Ok(entries) = std::fs::read_dir(staging_root(store)) else { return 0 };
    let mut rolled_back = 0;

    for entry in entries.flatten() {
        let folder = entry.path();
        let batch = entry.file_name().to_string_lossy().into_owned();
        if batch_folder(store, &batch).is_some() && state_held(&folder) {
            continue;
        }
        let Some(mut state) = read_state(&folder).filter(|_| batch_folder(store, &batch).is_some()) else {
            let _ = std::fs::remove_dir_all(&folder);
            continue;
        };

        match state.get("state").and_then(Value::as_str) {
            Some(INTERRUPTED) => continue,
            Some(APPLYING) => {
                let at = state.get("importedAt").and_then(Value::as_u64).unwrap_or_default();
                if roll_back(store, &batch, at).is_err() {
                    continue; // still `applying`: tried again at the next start
                }
            }
            _ => {}
        }
        state["state"] = json!(INTERRUPTED);
        let _ = write_state(&folder, &state);
        let _ = std::fs::remove_dir_all(folder.join(CHATS));
        rolled_back += 1;
    }

    rolled_back
}

/// `undoImport(batchId)`: take one import back out, chats and memory notes, keeping whatever was
/// changed since. A batch id is `b_` and the import's time, which is what its notes are stamped
/// with. For an interrupted import, which left nothing behind, it clears the entry.
pub fn undo(
    store: &nekko_store::SessionStore,
    batch: &str,
    before_delete: impl Fn(&str) -> Result<(), String>,
) -> Result<Value, String> {
    let chats = store.remove_imported_batch(batch, before_delete)?;
    let imported_at = batch_time(batch);
    let (memories_removed, memories_kept) = match imported_at {
        Some(at) => memory::remove_imported(&data_dir(store), batch, at)?,
        None => (0, 0),
    };
    if let Some(folder) = batch_folder(store, batch)
        && read_state(&folder).is_some_and(|s| s.get("state").and_then(Value::as_str) == Some(INTERRUPTED))
    {
        let _ = std::fs::remove_dir_all(&folder);
    }

    Ok(json!({
        "removed": chats.removed,
        "kept": chats.kept,
        "memoriesRemoved": memories_removed,
        "memoriesKept": memories_kept,
    }))
}

/// `importBatches()`: every import whose chats or notes are still here, newest first, read from
/// the chats and notes themselves so it survives a restart, plus every interrupted one (`interrupted`, `request`).
/// Each can be undone by its id.
pub fn batches(store: &nekko_store::SessionStore) -> Value {
    struct Batch {
        provider: String,
        imported_at: u64,
        chats: usize,
        memories: usize,
    }
    let mut found: std::collections::BTreeMap<String, Batch> = std::collections::BTreeMap::new();
    let at = |batch: &str| batch_time(batch).unwrap_or(0);

    for chat in store.summaries() {
        let Some(source) = chat.get("imported").filter(|s| s.is_object()) else { continue };
        // Another computer's import, synced here: that computer undoes it.
        if nekko_cloud::records::home_of(&chat).is_some() {
            continue;
        }
        let Some(batch) = source.get("batchId").and_then(Value::as_str).filter(|b| !b.is_empty()) else { continue };
        let provider = source.get("provider").and_then(Value::as_str).unwrap_or_default();
        let imported_at = source.get("importedAt").and_then(Value::as_u64).unwrap_or_else(|| at(batch));
        let entry = found.entry(batch.to_string()).or_insert(Batch {
            provider: provider.into(),
            imported_at,
            chats: 0,
            memories: 0,
        });
        entry.chats += 1;
    }
    for note in memory::list(&data_dir(store), Some(&Value::from("global")), None) {
        let tags: Vec<&str> = note["tags"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
        let Some(batch) = tags.iter().find_map(|t| t.strip_prefix("import-")) else { continue };
        let provider = tags.iter().find_map(|t| t.strip_prefix("from-")).unwrap_or_default();
        let entry = found.entry(batch.to_string()).or_insert(Batch {
            provider: provider.into(),
            imported_at: at(batch),
            chats: 0,
            memories: 0,
        });
        entry.memories += 1;
    }

    let mut list: Vec<(String, Batch, Value)> = found.into_iter().map(|(id, b)| (id, b, Value::Null)).collect();
    // Imports the daemon stopped in the middle of: nothing of them is here, Retry runs their request.
    for entry in std::fs::read_dir(staging_root(store)).into_iter().flatten().flatten() {
        let batch = entry.file_name().to_string_lossy().into_owned();
        let Some(state) = read_state(&entry.path()) else { continue };
        if batch_folder(store, &batch).is_none() || state.get("state").and_then(Value::as_str) != Some(INTERRUPTED) {
            continue;
        }
        let provider = state.get("provider").and_then(Value::as_str).unwrap_or_default().to_string();
        let imported_at = state.get("importedAt").and_then(Value::as_u64).unwrap_or_else(|| at(&batch));
        let request = state.get("request").cloned().unwrap_or(Value::Null);
        list.push((batch, Batch { provider, imported_at, chats: 0, memories: 0 }, request));
    }
    list.sort_by(|a, b| b.1.imported_at.cmp(&a.1.imported_at).then_with(|| b.0.cmp(&a.0)));
    Value::Array(
        list.into_iter()
            .map(|(id, b, request)| {
                let mut entry =
                    json!({ "batchId": id, "provider": b.provider, "importedAt": b.imported_at, "chats": b.chats, "memories": b.memories });
                if !request.is_null() {
                    entry["interrupted"] = json!(true);
                    entry["request"] = request;
                }
                entry
            })
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn connected(id: &str, email: &str) -> Connected {
        Connected { account_id: Some(id.into()), email: Some(email.into()) }
    }

    #[test]
    fn a_chatgpt_export_is_filed_under_its_own_account_then_the_named_one_then_the_one_connected() {
        let one = [connected("acc-1", "kai@example.com")];
        let two = [connected("acc-1", "kai@example.com"), connected("acc-2", "work@example.com")];

        assert_eq!(chosen_account("chatgpt", Some("user-1"), &one, Some("Work")).as_deref(), Some("user-1"));
        assert_eq!(chosen_account("chatgpt", None, &one, Some(" Work ")).as_deref(), Some("Work"));
        assert_eq!(chosen_account("chatgpt", None, &one, None).as_deref(), Some("acc-1"));
        assert_eq!(chosen_account("chatgpt", None, &two, None), None, "two connected: ask");
        let email_only = [Connected { account_id: None, email: Some("kai@example.com".into()) }];
        assert_eq!(chosen_account("chatgpt", None, &email_only, None), None, "never an email: ask");
        assert_eq!(chosen_account("chatgpt", None, &[], Some("  ")), None, "nothing: ask");
        assert_eq!(chosen_account("chatgpt", None, &[], Some(&"x".repeat(500))).unwrap().len(), ACCOUNT_CHARS);
        assert_eq!(chosen_account("grok", None, &one, Some("Work")), None, "Grok and Claude name their own");
    }

    #[test]
    fn the_preview_says_whether_the_exports_account_is_the_one_connected() {
        let one = [connected("acc-1", "Kai@Example.com")];

        assert_eq!(account_match(Some("kai@example.com"), &one), Some("same"));
        assert_eq!(account_match(Some("other@example.com"), &one), Some("different"));
        assert_eq!(account_match(Some("kai@example.com"), &[]), None);
        assert_eq!(account_match(None, &one), None);
    }

    #[test]
    fn only_enabled_chatgpt_sign_ins_count_as_connected_and_each_once() {
        let settings = json!({ "providers": [
            { "kind": "chatgpt", "tokenKey": "t1" },
            { "kind": "chatgpt", "tokenKey": "t1-again" },
            { "kind": "chatgpt", "tokenKey": "t2", "enabled": false },
            { "kind": "anthropic", "tokenKey": "t3" },
            { "kind": "chatgpt", "tokenKey": "gone" },
            { "kind": "chatgpt" }
        ]});
        let token = json!({ "accessToken": "secret", "accountId": "acc-1", "accountEmail": "kai@example.com" });
        let stored = |key: &str| (key != "gone").then(|| token.clone());

        let found = connected_chatgpt(&settings, stored);

        assert_eq!(found, [connected("acc-1", "kai@example.com")]);
        assert!(!format!("{found:?}").contains("secret"));
    }

    #[test]
    fn a_batch_id_is_its_time_and_a_random_part_and_nothing_else_is_taken_for_one() {
        assert_eq!(batch_time("b_1a2b_00ff00ff"), Some(0x1a2b));
        assert_eq!(batch_time("b_1a2b"), Some(0x1a2b), "ids made before the random part");
        assert!(valid_batch("b_1a2b_00ff00ff"));
        for bad in ["b_", "b_xyz", "b_1/..", "../b_1", "b_1_", "b_1_zz", "b__ff", "b_1_2_3", "c_1"] {
            assert!(!valid_batch(bad), "{bad}");
        }
    }

    #[test]
    fn two_batches_claimed_at_once_get_different_ids() {
        let dir = std::env::temp_dir().join(format!("nekkod-claim-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = nekko_store::SessionStore::new(&dir);

        let (_, a, _) = claim_batch(&store).unwrap();
        let (_, b, _) = claim_batch(&store).unwrap();

        assert_ne!(a, b);
        assert!(valid_batch(&a) && valid_batch(&b), "{a} {b}");
        std::fs::remove_dir_all(dir).ok();
    }

    /// Another computer's import, synced here, is not one this computer lists to undo.
    #[test]
    fn earlier_imports_leave_out_another_computers_batches() {
        let dir = std::env::temp_dir().join(format!("nekkod-batches-home-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = nekko_store::SessionStore::new(&dir);
        let chat = json!({ "title": "t", "createdAt": 1, "updatedAt": 1, "messages": [] });
        let source = |external: &str, batch: &str| json!({ "provider": "grok", "account": "a", "externalId": external, "batchId": batch, "importedAt": 2 });
        let import = |external: &str, batch: &str| {
            let folder = staging_root(&store).join(batch);
            let id = store.stage_imported(&folder, &source(external, batch), &chat).unwrap().unwrap();
            store.apply_staged(&folder).unwrap();
            id
        };
        import("c1", "b_1a_00ff00ff");
        let theirs = import("c2", "b_2b_00ff00ff");
        let mut copy = store.get(&theirs).unwrap();
        copy["home"] = json!({ "deviceId": "dev-a", "device": "Desk" });
        store.put_synced(&copy).unwrap();

        let listed = batches(&store);

        let ids: Vec<&str> = listed.as_array().unwrap().iter().filter_map(|b| b["batchId"].as_str()).collect();
        assert_eq!(ids, ["b_1a_00ff00ff"]);
        std::fs::remove_dir_all(dir).ok();
    }

    /// A batch whose state can't be read right now (a file held open on Windows) is left for the
    /// next start: deleting it would lose the only record that the batch was cut short.
    #[cfg(unix)]
    #[test]
    fn a_cut_short_batch_whose_state_cannot_be_read_now_is_left_for_the_next_start() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("nekkod-recover-held-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sessions")).unwrap();
        let store = nekko_store::SessionStore::new(&dir);
        let folder = staging_root(&store).join("b_1a_00ff00ff");
        write_state(&folder, &json!({ "state": APPLYING, "importedAt": 1 })).unwrap();
        let state = folder.join("state.json");
        std::fs::set_permissions(&state, std::fs::Permissions::from_mode(0o000)).unwrap();
        let held_out = std::fs::read_to_string(&state).is_err(); // root reads anything

        recover(&store);

        std::fs::set_permissions(&state, std::fs::Permissions::from_mode(0o644)).unwrap();
        if held_out {
            assert_eq!(read_state(&folder).unwrap()["state"], APPLYING, "still there, still applying");
        }
        let stray = staging_root(&store).join("b_2b_00ff00ff");
        std::fs::create_dir_all(stray.join(CHATS)).unwrap();
        recover(&store);
        assert!(!stray.exists(), "a folder with no state at all is removed");
        std::fs::remove_dir_all(dir).ok();
    }

    /// The state goes before the folder: if the folder can't be removed after an import finished,
    /// what is left says nothing, and the next start never mistakes it for one cut short.
    #[cfg(unix)]
    #[test]
    fn finishing_a_batch_clears_its_state_even_when_the_folder_stays() {
        use std::os::unix::fs::PermissionsExt;
        let folder = std::env::temp_dir().join(format!("nekkod-finish-{}", std::process::id()));
        write_state(&folder, &json!({ "state": APPLYING })).unwrap();
        std::fs::write(folder.join(CHATS).join("stuck.json"), "{}").unwrap();
        std::fs::set_permissions(folder.join(CHATS), std::fs::Permissions::from_mode(0o555)).unwrap();

        let finished = finish(&folder);

        std::fs::set_permissions(folder.join(CHATS), std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(finished.is_ok(), "{finished:?}");
        assert!(read_state(&folder).is_none());
        std::fs::remove_dir_all(folder).ok();
    }
}
