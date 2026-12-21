//! The paired-phone projection of Next up. The profile's Todos instance owns
//! every write; the former notebook.json is only a read-only migration source.

use crate::routes::Ctx;
use crate::todos::{self, Book, Note, Todo};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;

pub const CHANNELS: &[&str] = &["notebook:get", "notebook:update"];
pub const CHANGED: &str = "notebook:changed";
const MAX_OPS: usize = 2_000;

pub fn view(book: &Book) -> Value {
    let todos = book
        .todos
        .iter()
        .map(|t| {
            let mut row = json!({"id": t.id, "text": t.text, "done": t.done, "createdAt": t.created_at as u64});
            if let Some(at) = t.done_at.filter(|_| t.done) {
                row["doneAt"] = json!(at as u64);
            }
            row
        })
        .collect::<Vec<_>>();
    let notes = book
        .notes
        .iter()
        .map(
            |n| json!({"id": n.id, "text": n.text, "createdAt": n.created_at as u64, "updatedAt": n.updated_at as u64}),
        )
        .collect::<Vec<_>>();
    json!({"todos": todos, "notes": notes})
}

#[derive(Deserialize)]
struct LegacyBook {
    todos: Vec<Todo>,
    notes: Vec<Note>,
}

pub fn import_legacy(path: &Path, book: &mut Book) -> Result<bool, String> {
    let raw = match std::fs::read(path.with_file_name("notebook.json")) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e.to_string()),
    };
    let old: LegacyBook = serde_json::from_slice(&raw).map_err(|e| e.to_string())?;
    if old.todos.iter().any(|t| !valid_id(&t.id) || !valid_text(&t.text, 2000))
        || old.notes.iter().any(|n| !valid_id(&n.id) || !valid_text(&n.text, 20_000))
    {
        return Err("Invalid item in the legacy notebook; the original was kept.".into());
    }
    todos::append_missing(book, Book { todos: old.todos, notes: old.notes, ..Book::default() })?;
    book.notebook_imported = true;
    book.rev += 1;
    Ok(true)
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && id.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
}

fn valid_text(text: &str, size: usize) -> bool {
    !text.trim().is_empty() && text.len() <= size
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", rename_all_fields = "camelCase", deny_unknown_fields)]
enum Put {
    Todo { id: String, text: Option<String>, done: Option<bool>, created_at: Option<u64>, done_at: Option<u64> },
    Note { id: String, text: Option<String>, created_at: Option<u64>, updated_at: Option<u64> },
}

fn apply(book: &mut Book, ops: &[Value], now: f64) -> Result<(), String> {
    let bad = "That to-do or note is not valid.";
    book.phone_undo.retain(|_, (until, _)| *until >= now);
    for op in ops {
        match op["op"].as_str() {
            Some("put") => match serde_json::from_value::<Put>(op["item"].clone()).map_err(|_| bad)? {
                Put::Todo { id, text, done, created_at, done_at } => {
                    if !valid_id(&id) || text.as_ref().is_some_and(|t| !valid_text(t, 2000)) {
                        return Err(bad.into());
                    }
                    if !book.todos.iter().any(|t| t.id == id)
                        && let Some((_, rows)) = book.phone_undo.remove(&id)
                    {
                        let missing = rows
                            .into_iter()
                            .filter(|(_, t)| !book.todos.iter().any(|x| x.id == t.id))
                            .collect::<Vec<_>>();
                        if book.todos.len() + missing.len() > todos::MAX_TODOS {
                            return Err("There is not enough room to restore this to-do.".into());
                        }
                        for (i, row) in missing {
                            book.todos.insert(i.min(book.todos.len()), row);
                        }
                    }
                    if let Some(t) = book.todos.iter_mut().find(|t| t.id == id) {
                        if let Some(text) = text {
                            // A phone can echo a byte-limited version of a longer desktop row.
                            set_text(&mut t.text, text, 2000);
                        }
                        if done == Some(false) {
                            t.done = false;
                            t.done_at = None;
                        } else if done == Some(true)
                            && !t.done
                            && !t.last_done_at.zip(done_at).is_some_and(|(last, at)| at as f64 <= last)
                        {
                            todos::complete(book, &id, now);
                        }
                    } else {
                        let text = text.ok_or(bad)?;
                        if book.todos.len() >= todos::MAX_TODOS {
                            return Err("The to-do list is full.".into());
                        }
                        book.todos.push(Todo {
                            id,
                            text: text.trim().into(),
                            done: done.unwrap_or(false),
                            created_at: created_at.map_or(now, |v| v as f64),
                            done_at: done.unwrap_or(false).then(|| done_at.map_or(now, |v| v as f64)),
                            ..Todo::default()
                        });
                    }
                }
                Put::Note { id, text, created_at, updated_at } => {
                    if !valid_id(&id) || text.as_ref().is_some_and(|t| !valid_text(t, 20_000)) {
                        return Err(bad.into());
                    }
                    if let Some(n) = book.notes.iter_mut().find(|n| n.id == id) {
                        if let Some(text) = text
                            && set_text(&mut n.text, text, 20_000)
                        {
                            n.updated_at = now;
                        }
                    } else {
                        let text = text.ok_or(bad)?;
                        if book.notes.len() >= todos::MAX_NOTES {
                            return Err("The notes list is full.".into());
                        }
                        let created_at = created_at.map_or(now, |v| v as f64);
                        book.notes.push(Note {
                            id,
                            text: text.trim().into(),
                            created_at,
                            updated_at: updated_at.map_or(created_at, |v| v as f64),
                        });
                    }
                }
            },
            Some("remove") => {
                let id = op["id"].as_str().filter(|id| valid_id(id)).ok_or(bad)?;
                match op["kind"].as_str() {
                    Some("todo") => {
                        let below = todos::descendants(&book.todos, id);
                        let mut gone = Vec::new();
                        let mut i = 0;
                        book.todos.retain(|t| {
                            let keep = t.id != id && !below.contains(&t.id);
                            if !keep {
                                gone.push((i, t.clone()));
                            }
                            i += 1;
                            keep
                        });
                        if !gone.is_empty() {
                            if book.phone_undo.len() >= 64
                                && let Some(oldest) = book
                                    .phone_undo
                                    .iter()
                                    .min_by(|a, b| a.1.0.total_cmp(&b.1.0))
                                    .map(|(id, _)| id.clone())
                            {
                                book.phone_undo.remove(&oldest);
                            }
                            // Both phones Undo by re-putting the flat parent. Restore
                            // its desktop fields and subtree during the Undo window.
                            book.phone_undo.insert(id.into(), (now + 15_000.0, gone));
                        }
                    }
                    Some("note") => book.notes.retain(|n| n.id != id),
                    _ => return Err(bad.into()),
                }
            }
            _ => return Err("Each change is a put or a remove.".into()),
        }
    }
    Ok(())
}

fn set_text(current: &mut String, raw: String, limit: usize) -> bool {
    if current.len() > limit
        && current
            .strip_prefix(&raw)
            .and_then(|rest| rest.chars().next())
            .is_some_and(|c| raw.len() + c.len_utf8() > limit)
    {
        return false;
    }
    let text = raw.trim();
    if current == text {
        return false;
    }
    *current = text.into();
    true
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    let store = ctx.profiles.active_stores().1.todos.clone();
    match channel {
        "notebook:get" => Ok(view(&store.read()?)),
        "notebook:update" => {
            let ops = args.first().and_then(Value::as_array).cloned().ok_or("give the changes as a list")?;
            if ops.len() > MAX_OPS {
                return Err("Too many changes at once.".into());
            }
            tokio::task::spawn_blocking(move || store.edit(|book, now| apply(book, &ops, now)).map(|b| view(&b)))
                .await
                .map_err(|e| e.to_string())?
        }
        other => Err(format!("{other} is not a notebook channel")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{hub::Hub, todos::Todos};

    #[test]
    fn both_phone_shapes_and_partial_edits_keep_desktop_fields() {
        let dir = tempfile::tempdir().unwrap();
        let store = Todos::new(dir.path(), Hub::new());
        let saved = store.save(&json!({"rev":0,"todos":[
            {"id":"parent","text":"Checklist","due":"2099-01-01","repeat":{"every":"day"},"remindAt":4073630400000_u64},
            {"id":"child","text":"Step","parentId":"parent","createdAt":5}
        ]}));
        assert!(saved.get("book").is_some(), "{saved}");
        store.tool("chat", &json!({"action":"add","text":"Agent added"})).unwrap();
        let edit = |ops: &[Value]| store.edit(|b, now| apply(b, ops, now));
        let book = edit(&[
            json!({"op":"put","item":{"kind":"todo","id":"child","text":"Phone edit","done":false,"createdAt":5}}),
            json!({"op":"put","item":{"kind":"todo","id":"parent","text":"Renamed"}}),
            json!({"op":"put","item":{"kind":"note","id":"note","text":"Phone note","createdAt":1,"updatedAt":2}}),
        ])
        .unwrap();
        assert_eq!(&book.todos[0].text, "Renamed");
        assert_eq!(book.todos[0].remind_at, Some(4073630400000.0));
        assert!(book.todos[0].repeat.is_some());
        assert_eq!(book.todos[1].parent_id.as_deref(), Some("parent"));
        assert_eq!(book.todos[2].from_chat.as_deref(), Some("chat"));
        assert!(view(&book)["todos"][1]["createdAt"].is_u64());
        assert!(edit(&[json!({"op":"remove","kind":"todo","id":"parent"}), json!({"op":"bad"})]).is_err());
        assert_eq!(store.get(), book);
        assert_eq!(edit(&[json!({"op":"remove","kind":"todo","id":"parent"})]).unwrap().todos.len(), 1);
        let restored =
            edit(&[json!({"op":"put","item":{"kind":"todo","id":"parent","text":"Renamed","done":false}})]).unwrap();
        assert_eq!(restored.todos, book.todos);
        let rolled = edit(&[json!({"op":"put","item":{"kind":"todo","id":"parent","done":true}})]).unwrap();
        assert!(!rolled.todos[0].done);
        assert!(rolled.todos[0].last_done_at.is_some());
    }

    #[test]
    fn legacy_migration_keeps_current_rows_and_never_resurrects_deletions() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("notebook.json");
        let current = dir.path().join("todos.json");
        let raw = r#"{"todos":[{"id":"same","text":"Old"},{"id":"old","text":"Legacy"}],"notes":[]}"#;
        std::fs::write(&current, r#"{"todos":[{"id":"same","text":"Current","due":"2099-01-01"}]}"#).unwrap();
        std::fs::write(&old, raw).unwrap();
        let open = || Todos::new(dir.path(), Hub::new());
        let store = open();
        assert_eq!(store.get().todos[0].text, "Current");
        assert_eq!(store.get().todos[1].text, "Legacy");
        store.edit(|book, now| apply(book, &[json!({"op":"remove","kind":"todo","id":"old"})], now)).unwrap();
        assert_eq!(open().get().todos.len(), 1);
        assert_eq!(std::fs::read_to_string(&old).unwrap(), raw);
        std::fs::write(&current, "broken").unwrap();
        assert!(open().edit(|_, _| Ok(())).is_err());
        assert_eq!(std::fs::read_to_string(&current).unwrap(), "broken");
    }
}
