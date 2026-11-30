//! `sessions:previewImport`, `sessions:import`: bring another provider's export file in as
//! read-only chats (#2259).
//!
//! The file is one the person picked. It is read locally within `nekko-import`'s limits: no model
//! call, no network, nothing in it executed. A preview says what the file holds and writes
//! nothing. An import writes each picked chat off sync with its source recorded, and leaves a chat
//! already imported from the same source as it is. Nothing is kept between the two calls: each
//! reads the file again.

use nekko_import::archive::{Archive, Limits};
use serde_json::{Value, json};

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
/// here; no message text leaves the file. Chats are read one at a time and only their summaries kept.
pub fn preview(store: &nekko_store::SessionStore, request: &Value) -> Result<Value, String> {
    let (mut archive, kind) = open(request)?;
    let rejected = archive.rejected().len();
    let provider = kind.provider();

    let mut chats: Vec<Value> = Vec::new();
    let export = nekko_import::read_each(kind, &mut archive, &mut |account, chat| {
        let account = account.unwrap_or_default();
        chats.push(json!({
            "externalId": chat.external_id,
            "title": chat.title,
            "createdAt": chat.created_at,
            "updatedAt": chat.updated_at,
            "messages": chat.messages.len(),
            "alreadyImported": store.has_imported(provider, account, &chat.external_id, chat.created_at),
        }));
    })?;

    Ok(json!({
        "provider": provider,
        "account": export.account,
        "chats": chats,
        "empty": export.counts.empty,
        "unreadable": export.counts.unreadable,
        "repeated": export.counts.repeated,
        "rejectedEntries": rejected,
    }))
}

/// `importExport({ path, only? })` → the receipt. `only` lists the source chat ids to
/// bring in; without it every chat in the file comes in. Each chat is written as it is read, so a
/// large export is never held whole; if the file fails part-way, what this import wrote is taken
/// back out and the import fails as one.
pub fn import(store: &nekko_store::SessionStore, request: &Value) -> Result<Value, String> {
    let (mut archive, kind) = open(request)?;
    let rejected = archive.rejected().len();
    let (provider, format) = (kind.provider(), kind.format());
    // A pick that is not a list is refused: read as no pick, it would bring in every chat.
    let only: Option<Vec<&str>> = match request.get("only") {
        None | Some(Value::Null) => None,
        Some(Value::Array(ids)) => Some(ids.iter().filter_map(Value::as_str).collect()),
        Some(_) => return Err("Choose the chats to import as a list.".into()),
    };

    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
    let batch = format!("b_{now:x}");
    let (mut imported, mut duplicates, mut failed) = (0, 0, 0);
    let (mut off_branch, mut other_senders, mut missing_attachments, mut no_text) = (0, 0, 0, 0);
    let read = nekko_import::read_each(kind, &mut archive, &mut |account, chat| {
        if only.as_ref().is_some_and(|ids| !ids.contains(&chat.external_id.as_str())) {
            return;
        }

        let mut source = json!({
            "provider": provider,
            "externalId": chat.external_id,
            "format": format,
            "batchId": batch,
            "importedAt": now,
        });
        if let Some(account) = account {
            source["account"] = json!(account);
        }
        let record = json!({
            "title": chat.title,
            "createdAt": chat.created_at,
            "updatedAt": chat.updated_at,
            "messages": chat.messages,
        });

        match store.put_imported(&source, &record) {
            Ok(Some(_)) => {
                imported += 1;
                off_branch += chat.off_branch;
                other_senders += chat.other_senders;
                missing_attachments += chat.missing_attachments;
                no_text += chat.no_text;
            }
            Ok(None) => duplicates += 1,
            Err(_) => failed += 1,
        }
    });
    let export = match read {
        Ok(export) => export,
        Err(e) => {
            // The file failed part-way: nothing of this import stays.
            let _ = store.remove_imported_batch(&batch, |_| Ok(()));
            return Err(e);
        }
    };

    Ok(json!({
        "provider": provider,
        "batchId": batch,
        "imported": imported,
        "duplicates": duplicates,
        "failed": failed,
        "empty": if only.is_some() { 0 } else { export.counts.empty },
        "unreadable": if only.is_some() { 0 } else { export.counts.unreadable },
        "offBranchMessages": off_branch,
        "otherSenderMessages": other_senders,
        "missingAttachments": missing_attachments,
        "noTextMessages": no_text,
        "rejectedEntries": rejected,
    }))
}

/// `undoImport(batchId)`: take one import back out, keeping whatever was changed since.
pub fn undo(
    store: &nekko_store::SessionStore,
    batch: &str,
    before_delete: impl Fn(&str) -> Result<(), String>,
) -> Result<Value, String> {
    let chats = store.remove_imported_batch(batch, before_delete)?;
    Ok(json!({
        "removed": chats.removed,
        "kept": chats.kept,
    }))
}

/// `importBatches()`: every import whose chats are still here, newest first, read from the chats
/// themselves so it survives a restart. Each can be undone by its id.
pub fn batches(store: &nekko_store::SessionStore) -> Value {
    struct Batch {
        provider: String,
        imported_at: u64,
        chats: usize,
    }
    let mut found: std::collections::BTreeMap<String, Batch> = std::collections::BTreeMap::new();
    let at = |batch: &str| batch.strip_prefix("b_").and_then(|hex| u64::from_str_radix(hex, 16).ok()).unwrap_or(0);

    for chat in store.summaries() {
        let Some(source) = chat.get("imported").filter(|s| s.is_object()) else { continue };
        let Some(batch) = source.get("batchId").and_then(Value::as_str).filter(|b| !b.is_empty()) else { continue };
        let provider = source.get("provider").and_then(Value::as_str).unwrap_or_default();
        let imported_at = source.get("importedAt").and_then(Value::as_u64).unwrap_or_else(|| at(batch));
        let entry =
            found.entry(batch.to_string()).or_insert(Batch { provider: provider.into(), imported_at, chats: 0 });
        entry.chats += 1;
    }
    let mut list: Vec<(String, Batch)> = found.into_iter().collect();
    list.sort_by(|a, b| b.1.imported_at.cmp(&a.1.imported_at).then_with(|| b.0.cmp(&a.0)));
    Value::Array(
        list.into_iter()
            .map(|(id, b)| {
                json!({ "batchId": id, "provider": b.provider, "importedAt": b.imported_at, "chats": b.chats })
            })
            .collect(),
    )
}
