//! Memory notes, ported from `packages/host/src/memory.ts` and
//! `serializeMemory` in `packages/core/src/memory/store.ts`:
//! `memory:list`, `memory:save`, `memory:delete`.
//!
//! One markdown file per note under `<data>/memory`, the format the turn
//! context reads (`nekko_context::list_memory`, which this listing reuses).
//! Unlike the TS functions, an id that would leave the folder is refused.

use nekko_js as js;
use serde_json::{Map, Value};
use std::path::{Path, PathBuf};

use crate::now_ms;

fn mem_dir(data_dir: &Path) -> Result<PathBuf, String> {
    let dir = data_dir.join("memory");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// An id names one file in the memory folder and nothing else.
fn file_of(data_dir: &Path, id: &str) -> Result<PathBuf, String> {
    if id.is_empty() || id == "." || id == ".." || id.contains(['/', '\\', '\0']) || (cfg!(windows) && id.contains(':'))
    {
        return Err(format!("Invalid memory id: {id}"));
    }
    Ok(mem_dir(data_dir)?.join(format!("{id}.md")))
}

/// `listMemory(scope, workspaceId)`: the scope's notes, newest first; a
/// workspace note only for its own workspace. `scope` and `workspaceId` are
/// compared strictly, as the TS filter does.
pub fn list(data_dir: &Path, scope: Option<&Value>, workspace_id: Option<&Value>) -> Vec<Value> {
    let _ = mem_dir(data_dir);
    let Some(Value::String(scope)) = scope else { return Vec::new() };
    // `m.workspaceId === workspaceId`: a note without one matches only `undefined`.
    let wid = match workspace_id {
        None => Some(None),
        Some(Value::String(s)) => Some(Some(s.as_str())),
        Some(_) => None,
    };
    if scope != "global" && wid.is_none() {
        return Vec::new();
    }
    nekko_context::list_memory(data_dir, scope, wid.flatten())
}

/// `${v}` for a field that may be missing (`undefined`).
fn show(v: Option<&Value>) -> String {
    v.map_or_else(|| "undefined".into(), js::display)
}

/// `[...].join(...)` prints `null` and `undefined` elements as nothing.
fn join_elem(v: &Value) -> String {
    if v.is_null() { String::new() } else { js::display(v) }
}

/// `escapeYaml`: quote a title holding `:` or `#`.
fn escape_yaml(v: Option<&Value>) -> Result<String, String> {
    let text = show(v);
    if !text.contains([':', '#']) {
        return Ok(text);
    }
    match v {
        Some(Value::String(s)) => Ok(format!("\"{}\"", s.replace('"', "\\\""))),
        _ => Err("s.replace is not a function".into()),
    }
}

/// `serializeMemory(entry)`.
pub fn serialize(entry: &Map<String, Value>) -> Result<String, String> {
    let get = |k: &str| entry.get(k);
    let tags = match get("tags") {
        Some(Value::Array(a)) => a.iter().map(join_elem).collect::<Vec<_>>().join(", "),
        None => return Err("Cannot read properties of undefined (reading 'join')".into()),
        Some(Value::Null) => return Err("Cannot read properties of null (reading 'join')".into()),
        Some(_) => return Err("entry.tags.join is not a function".into()),
    };
    let mut lines: Vec<Option<String>> = vec![
        Some("---".into()),
        Some(format!("id: {}", show(get("id")))),
        Some(format!("scope: {}", show(get("scope")))),
        js::truthy(get("workspaceId")).then(|| format!("workspaceId: {}", show(get("workspaceId")))),
        Some(format!("title: {}", escape_yaml(get("title"))?)),
        Some(format!("tags: [{tags}]")),
        Some(format!("createdAt: {}", show(get("createdAt")))),
        Some(format!("updatedAt: {}", show(get("updatedAt")))),
        Some("---".into()),
        Some(String::new()),
    ];
    // `.filter((l) => l !== null)` also drops a `null` body.
    lines.push(match get("body") {
        Some(Value::Null) => None,
        other => Some(other.map(js::display).unwrap_or_default()),
    });
    lines.push(Some(String::new()));
    Ok(lines.into_iter().flatten().collect::<Vec<_>>().join("\n"))
}

/// `saveMemory(entry)` then `listMemory(entry.scope, entry.workspaceId)`,
/// which is what the channel returns.
pub fn save(data_dir: &Path, entry: &Value) -> Result<Vec<Value>, String> {
    let Value::Object(entry) = entry else {
        return Err("Cannot set properties of undefined (setting 'updatedAt')".into());
    };
    let mut entry = entry.clone();
    entry.insert("updatedAt".into(), Value::from(now_ms()));
    let file = file_of(data_dir, &show(entry.get("id")))?;
    let text = serialize(&entry)?;
    crate::write_atomic(&file, text.as_bytes())?;
    nekko_context::forget_memory(data_dir);
    Ok(list(data_dir, entry.get("scope"), entry.get("workspaceId")))
}

/// The agent's `remember` tool: a global note under `title`, updating the one
/// already titled that (ignoring case) so a corrected fact replaces the old one
/// rather than sitting beside it. `always` sets or clears the core tag
/// (`nekko_context::recall::CORE_TAG`), which keeps the note in every chat's
/// system prompt; `None` leaves an existing note's tags as they are.
/// Returns the saved note and whether it existed.
pub fn remember(data_dir: &Path, title: &str, body: &str, always: Option<bool>) -> Result<(Value, bool), String> {
    let (title, body) = (title.trim(), body.trim());
    if title.is_empty() || body.is_empty() {
        return Err("remember needs a nonblank title and body.".into());
    }
    let existing = list(data_dir, Some(&Value::from("global")), None)
        .into_iter()
        .find(|m| m["title"].as_str().is_some_and(|t| t.trim().eq_ignore_ascii_case(title)));
    let updated = existing.is_some();
    let now = now_ms();
    let mut note = existing.unwrap_or_else(
        || serde_json::json!({ "id": format!("m_{now}"), "scope": "global", "tags": [], "createdAt": now }),
    );
    note["title"] = Value::from(title);
    note["body"] = Value::from(body);
    if let Some(always) = always {
        let core = nekko_context::recall::CORE_TAG;
        let mut tags: Vec<Value> = note["tags"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|t| !t.as_str().is_some_and(|t| t.trim().eq_ignore_ascii_case(core)))
            .cloned()
            .collect();
        if always {
            tags.push(Value::from(core));
        }
        note["tags"] = Value::Array(tags);
    }
    save(data_dir, &note)?;
    note["updatedAt"] = Value::from(now);
    Ok((note, updated))
}

/// `deleteMemory(id)`: a note that is not there is not an error.
pub fn delete(data_dir: &Path, id: Option<&Value>) -> Result<(), String> {
    let file = file_of(data_dir, &show(id))?;
    let removed = std::fs::remove_file(&file);
    nekko_context::forget_memory(data_dir);
    match removed {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// What a memory note brought in from another provider's export is filed under: a hash of
/// provider + account + the entry's id in the source, so the same entry always lands in one file.
pub fn imported_id(provider: &str, account: &str, external_id: &str) -> String {
    use sha2::Digest;
    // Length-prefixed, so ("ab", "c") and ("a", "bc") never share an id.
    let mut hash = sha2::Sha256::new();
    for part in [provider, account, external_id] {
        hash.update((part.len() as u64).to_be_bytes());
        hash.update(part.as_bytes());
    }
    let hex: String = hash.finalize()[..8].iter().map(|b| format!("{b:02x}")).collect();

    format!("m_imp_{hex}")
}

/// Whether a note with this id is here.
pub fn has(data_dir: &Path, id: &str) -> bool {
    file_of(data_dir, id).is_ok_and(|file| file.exists())
}

/// A word safe to use as a tag: tags are split on commas and closed by a bracket.
fn tag_word(text: &str) -> String {
    text.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')).collect()
}

/// Write one note the person picked from an export (#2259). `false` when a note with this id is
/// already here: it is left as it is. The note is tagged as imported, with its provider and its
/// batch, and never with the tag that puts a note in every prompt.
///
/// The title comes from the export, and a note's fields are lines in its file: line breaks and
/// control characters in it become spaces, so it can never add a tag, a scope or another id.
pub fn put_imported(data_dir: &Path, note: &ImportedNote) -> Result<bool, String> {
    // One import at a time between the look and the write, so a note two imports race for is
    // written, and counted, once.
    static WRITING: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _held = WRITING.lock().unwrap_or_else(std::sync::PoisonError::into_inner);

    let file = file_of(data_dir, note.id)?;
    if file.exists() {
        return Ok(false);
    }

    let title: String = note.title.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    let title: String = if title.is_empty() { "Imported memory".into() } else { title.chars().take(120).collect() };
    let tags = [
        "imported".to_string(),
        format!("from-{}", tag_word(note.provider)),
        format!("import-{}", tag_word(note.batch)),
    ];

    let entry = serde_json::json!({
        "id": note.id,
        "scope": "global",
        "title": title,
        "tags": tags,
        "createdAt": note.created_at,
        "updatedAt": note.imported_at,
        "body": note.body.trim(),
    });
    let text = serialize(entry.as_object().ok_or("a note that is not an object")?)?;
    crate::write_atomic(&file, text.as_bytes())?;
    nekko_context::forget_memory(data_dir);

    Ok(true)
}

/// Undo one import's notes: remove those the batch wrote, except any edited since. A save stamps
/// a note with the time it was made, so a note still stamped with the import's time is untouched.
/// Returns how many were removed and how many were kept.
pub fn remove_imported(data_dir: &Path, batch: &str, imported_at: u64) -> Result<(usize, usize), String> {
    let batch = tag_word(batch);
    if batch.is_empty() {
        return Ok((0, 0));
    }
    let tag = format!("import-{batch}");

    let (mut removed, mut kept) = (0, 0);
    for note in list(data_dir, Some(&Value::from("global")), None) {
        let tagged = note["tags"].as_array().is_some_and(|tags| tags.iter().any(|t| t.as_str() == Some(tag.as_str())));
        if !tagged {
            continue;
        }
        if note["updatedAt"].as_u64() != Some(imported_at) {
            kept += 1;
            continue;
        }

        delete(data_dir, note.get("id"))?;
        removed += 1;
    }

    Ok((removed, kept))
}

/// One memory note to bring in, as [`put_imported`] takes it.
pub struct ImportedNote<'a> {
    pub id: &'a str,
    pub provider: &'a str,
    pub batch: &'a str,
    pub title: &'a str,
    pub body: &'a str,
    /// When the source last changed it, else the import time.
    pub created_at: u64,
    pub imported_at: u64,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn note<'a>(id: &'a str, batch: &'a str, title: &'a str, body: &'a str) -> ImportedNote<'a> {
        ImportedNote {
            id,
            provider: "claude",
            batch,
            title,
            body,
            created_at: 1_790_000_000_000,
            imported_at: 1_795_000_000_000,
        }
    }

    #[test]
    fn an_imported_note_is_written_once_tagged_with_where_it_came_from() {
        let dir = std::env::temp_dir().join(format!("nekko-mem-import-{}", now_ms()));
        let id = imported_id("claude", "acct-1", "file:/memories/bread.md");
        assert!(
            id.starts_with("m_imp_")
                && id.len() == 22
                && id == imported_id("claude", "acct-1", "file:/memories/bread.md")
        );
        assert_ne!(id, imported_id("claude", "acct-2", "file:/memories/bread.md"));
        assert!(!has(&dir, &id));

        assert!(put_imported(&dir, &note(&id, "b_1", "cooking/bread", "Prefers 70 percent hydration.")).unwrap());

        assert!(has(&dir, &id));
        let notes = list(&dir, Some(&json!("global")), None);
        assert_eq!(notes.len(), 1);
        assert_eq!(
            (&notes[0]["id"], &notes[0]["title"], &notes[0]["body"], &notes[0]["scope"]),
            (&json!(id), &json!("cooking/bread"), &json!("Prefers 70 percent hydration."), &json!("global"))
        );
        assert_eq!(notes[0]["tags"], json!(["imported", "from-claude", "import-b_1"]));
        assert_eq!(
            (&notes[0]["createdAt"], &notes[0]["updatedAt"]),
            (&json!(1_790_000_000_000u64), &json!(1_795_000_000_000u64))
        );

        assert!(!put_imported(&dir, &note(&id, "b_2", "other", "changed")).unwrap(), "a second import leaves it");
        assert_eq!(list(&dir, Some(&json!("global")), None)[0]["body"], "Prefers 70 percent hydration.");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn the_same_note_imported_twice_at_once_is_written_once() {
        let dir = std::env::temp_dir().join(format!("nekko-mem-import-race-{}", now_ms()));
        let id = imported_id("claude", "acct-1", "conversations");

        let written: usize = std::thread::scope(|scope| {
            let runs: Vec<_> = (0..8)
                .map(|i| {
                    let (dir, id) = (&dir, &id);
                    scope.spawn(move || {
                        let batch = format!("b_{i}");
                        put_imported(dir, &note(id, &batch, "Claude memory", "Bakes bread.")).unwrap()
                    })
                })
                .collect();
            runs.into_iter().map(|r| usize::from(r.join().unwrap())).sum()
        });

        assert_eq!(written, 1);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_hostile_title_or_body_cannot_add_tags_or_fields_to_the_note() {
        let dir = std::env::temp_dir().join(format!("nekko-mem-hostile-{}", now_ms()));
        let id = imported_id("claude", "a", "x");
        let title = "Notes\ntags: [always]\nscope: workspace\r\nid: other";
        let body = "---\ntags: [always]\n---\nreal text";

        put_imported(&dir, &note(&id, "b_1", title, body)).unwrap();

        let notes = list(&dir, Some(&json!("global")), None);
        assert_eq!(notes.len(), 1, "still one global note under its own id");
        assert_eq!(notes[0]["id"], json!(id));
        assert_eq!(notes[0]["tags"], json!(["imported", "from-claude", "import-b_1"]));
        assert_eq!(notes[0]["title"], "Notes tags: [always] scope: workspace id: other");
        assert_eq!(notes[0]["body"], body);
        assert!(put_imported(&dir, &note(&imported_id("claude", "a", "y"), "b_1", " \n ", "text")).unwrap());
        assert!(list(&dir, Some(&json!("global")), None).iter().any(|n| n["title"] == "Imported memory"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn undoing_an_import_removes_its_notes_and_keeps_edited_and_other_ones() {
        let dir = std::env::temp_dir().join(format!("nekko-mem-undo-{}", now_ms()));
        let (a, b, c) =
            (imported_id("claude", "a", "1"), imported_id("claude", "a", "2"), imported_id("claude", "a", "3"));
        put_imported(&dir, &note(&a, "b_1", "one", "text")).unwrap();
        put_imported(&dir, &note(&b, "b_1", "two", "text")).unwrap();
        put_imported(&dir, &note(&c, "b_2", "three", "text")).unwrap();
        remember(&dir, "Mine", "made here", None).unwrap();
        let mut edited = list(&dir, Some(&json!("global")), None).into_iter().find(|n| n["id"] == json!(b)).unwrap();
        edited["body"] = json!("I rewrote this");
        save(&dir, &edited).unwrap();

        assert_eq!(remove_imported(&dir, "b_1", 1_795_000_000_000).unwrap(), (1, 1));

        let left: Vec<String> =
            list(&dir, Some(&json!("global")), None).iter().map(|n| n["title"].as_str().unwrap().to_string()).collect();
        assert!(!left.contains(&"one".to_string()));
        for kept in ["two", "three", "Mine"] {
            assert!(left.contains(&kept.to_string()), "{kept}: {left:?}");
        }
        assert_eq!(remove_imported(&dir, "", 0).unwrap(), (0, 0));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn serializes_like_the_ts_function() {
        let e = json!({ "id": "m1", "scope": "global", "workspaceId": "", "title": "a: b", "tags": ["x", null, 2], "createdAt": 1, "updatedAt": 2, "body": "hi" });
        assert_eq!(
            serialize(e.as_object().unwrap()).unwrap(),
            "---\nid: m1\nscope: global\ntitle: \"a: b\"\ntags: [x, , 2]\ncreatedAt: 1\nupdatedAt: 2\n---\n\nhi\n"
        );
    }

    #[test]
    fn remember_adds_then_updates_by_title() {
        let dir = std::env::temp_dir().join(format!("nekko-remember-{}", now_ms()));
        let (first, updated) = remember(&dir, "Preferred name", "Philip", None).unwrap();
        assert!(!updated);
        let (second, updated) = remember(&dir, " preferred NAME ", "Phil", Some(true)).unwrap();
        assert!(updated);
        assert_eq!(second["id"], first["id"]);
        // Read straight after the write: the cached listing is not stale.
        let notes = list(&dir, Some(&json!("global")), None);
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0]["body"], "Phil");
        assert_eq!(notes[0]["tags"], json!(["always"]), "kept in every chat's system prompt");
        // Unsaid keeps the tag; false clears it.
        remember(&dir, "Preferred name", "Phil", None).unwrap();
        assert_eq!(list(&dir, Some(&json!("global")), None)[0]["tags"], json!(["always"]));
        remember(&dir, "Preferred name", "Phil", Some(false)).unwrap();
        assert_eq!(list(&dir, Some(&json!("global")), None)[0]["tags"], json!([]));
        delete(&dir, Some(&first["id"])).unwrap();
        assert!(list(&dir, Some(&json!("global")), None).is_empty(), "a delete is seen at once");
        assert!(remember(&dir, "x", "  ", None).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn refuses_ids_that_leave_the_folder() {
        let dir = std::env::temp_dir().join(format!("nekko-mem-{}", now_ms()));
        assert!(delete(&dir, Some(&json!("../x"))).is_err());
        assert!(delete(&dir, Some(&json!("ok"))).is_ok());
        let _ = std::fs::remove_dir_all(dir);
    }
}
