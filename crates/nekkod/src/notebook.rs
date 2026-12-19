//! Next up's own to-dos and notes (#5366), kept by the daemon in the profile's
//! `notebook.json` so every window, a paired phone and (with sync on) the
//! person's other computers see one list.
//!
//! `notebook:get` answers `{ todos, notes }`. `notebook:update` takes a list of
//! changes, each `{ op: "put", item }` (an `nekko_cloud::reusable::Item` of kind
//! `todo` or `note`, added or replaced by id) or `{ op: "remove", kind, id }`,
//! and answers the whole notebook. Every change, local or from sync, is
//! announced as `notebook:changed` with the notebook.

use crate::routes::Ctx;
use nekko_cloud::reusable::Item;
use nekko_js::fs::{AtomicWrite, atomic_write};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub const CHANNELS: &[&str] = &["notebook:get", "notebook:update"];

/// The event every window and phone follows the notebook by.
pub const CHANGED: &str = "notebook:changed";

/// The most to-dos, and the most notes, one notebook keeps.
pub const MAX_ITEMS: usize = 2_000;
/// The most changes one `notebook:update` call carries.
const MAX_OPS: usize = 2_000;

/// One read-change-write at a time, for the app and sync alike.
static LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Book {
    pub todos: Vec<Item>,
    pub notes: Vec<Item>,
}

fn file(dir: &Path) -> PathBuf {
    dir.join("notebook.json")
}

fn items(v: &Value, kind: &str) -> Vec<Item> {
    let mut seen = std::collections::HashSet::new();
    v.as_array()
        .map(|list| {
            list.iter()
                .filter_map(|entry| {
                    let mut entry = entry.clone();
                    entry.as_object_mut()?.insert("kind".into(), kind.into());
                    serde_json::from_value::<Item>(entry).ok()
                })
                .filter(|item| item.valid() && seen.insert(item.key()))
                .take(MAX_ITEMS)
                .collect()
        })
        .unwrap_or_default()
}

/// The notebook as saved. A missing file is an empty notebook; a file that
/// does not parse is an error, so nothing writes over what it could not read.
fn read(dir: &Path) -> Result<Book, String> {
    let raw = match std::fs::read(file(dir)) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Book::default()),
        Err(_) => return Err("Could not read your to-dos and notes.".into()),
    };
    let v: Value = serde_json::from_slice(&raw).map_err(|_| "Could not read your to-dos and notes.")?;
    Ok(Book { todos: items(&v["todos"], "todo"), notes: items(&v["notes"], "note") })
}

fn plain(item: &Item) -> Value {
    let mut v = serde_json::to_value(item).unwrap_or_default();
    if let Some(o) = v.as_object_mut() {
        o.remove("kind");
    }
    v
}

/// The notebook as the app and phones read it.
pub fn view(book: &Book) -> Value {
    json!({
        "todos": book.todos.iter().map(plain).collect::<Vec<_>>(),
        "notes": book.notes.iter().map(plain).collect::<Vec<_>>(),
    })
}

fn write(dir: &Path, book: &Book) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(&view(book)).map_err(|e| e.to_string())?;
    atomic_write(&file(dir), &bytes, AtomicWrite::PRIVATE).map_err(|_| "Could not save your to-dos and notes.".into())
}

pub fn load(dir: &Path) -> Result<Book, String> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    read(dir)
}

/// Change the notebook under the lock; `f` answers whether it changed anything.
pub fn edit(dir: &Path, f: impl FnOnce(&mut Book) -> bool) -> Result<Option<Book>, String> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut book = read(dir)?;
    if !f(&mut book) {
        return Ok(None);
    }
    write(dir, &book)?;
    Ok(Some(book))
}

impl Book {
    fn list(&mut self, key: &str) -> Option<&mut Vec<Item>> {
        if key.starts_with("todo:") {
            Some(&mut self.todos)
        } else if key.starts_with("note:") {
            Some(&mut self.notes)
        } else {
            None
        }
    }

    pub fn get(&self, key: &str) -> Option<&Item> {
        self.todos.iter().chain(&self.notes).find(|i| i.key() == key)
    }

    /// Add or replace `item` by id. False when the list is full or the item is not a to-do or note.
    pub fn put(&mut self, item: Item) -> bool {
        if !item.valid() {
            return false;
        }
        let key = item.key();
        let Some(list) = self.list(&key) else { return false };
        match list.iter().position(|i| i.key() == key) {
            Some(i) if list[i] == item => false,
            Some(i) => {
                list[i] = item;
                true
            }
            None if list.len() < MAX_ITEMS => {
                list.push(item);
                true
            }
            None => false,
        }
    }

    pub fn remove(&mut self, key: &str) -> bool {
        let Some(list) = self.list(key) else { return false };
        let before = list.len();
        list.retain(|i| i.key() != key);
        list.len() != before
    }
}

fn apply(book: &mut Book, ops: &[Value]) -> Result<bool, String> {
    let mut changed = false;
    for op in ops {
        match op["op"].as_str() {
            Some("put") => {
                let item: Item =
                    serde_json::from_value(op["item"].clone()).map_err(|_| "That to-do or note is not valid.")?;
                if !matches!(item, Item::Todo { .. } | Item::Note { .. }) || !item.valid() {
                    return Err("That to-do or note is not valid.".into());
                }
                changed |= book.put(item);
            }
            Some("remove") => {
                let (Some(kind @ ("todo" | "note")), Some(id)) = (op["kind"].as_str(), op["id"].as_str()) else {
                    return Err("Say which to-do or note to remove.".into());
                };
                changed |= book.remove(&format!("{kind}:{id}"));
            }
            _ => return Err("Each change is a put or a remove.".into()),
        }
    }
    Ok(changed)
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(f).await.map_err(|e| e.to_string())
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    let (_, stores) = ctx.profiles.active_stores();
    let dir = stores.scope.dir().to_path_buf();
    match channel {
        "notebook:get" => Ok(view(&blocking(move || load(&dir)).await??)),
        // [[{ op: "put", item } | { op: "remove", kind, id }, ...]]
        "notebook:update" => {
            let ops = args.first().and_then(Value::as_array).cloned().ok_or("give the changes as a list")?;
            if ops.len() > MAX_OPS {
                return Err("Too many changes at once.".into());
            }
            let mut failed = None;
            let edited = blocking(move || {
                let r = edit(&dir, |book| match apply(book, &ops) {
                    Ok(changed) => changed,
                    Err(e) => {
                        failed = Some(e);
                        false
                    }
                });
                (r, failed)
            })
            .await?;
            if let Some(e) = edited.1 {
                return Err(e);
            }
            match edited.0? {
                Some(book) => {
                    let doc = view(&book);
                    ctx.hub.publish(CHANGED, doc.clone(), false);
                    Ok(doc)
                }
                None => {
                    let (_, stores) = ctx.profiles.active_stores();
                    let dir = stores.scope.dir().to_path_buf();
                    Ok(view(&blocking(move || load(&dir)).await??))
                }
            }
        }
        other => Err(format!("{other} is not a notebook channel")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn todo(id: &str, text: &str) -> Item {
        Item::Todo { id: id.into(), text: text.into(), done: false, created_at: 1, done_at: None }
    }

    #[test]
    fn puts_and_removes_keep_one_entry_per_id_and_refuse_bad_changes() {
        let dir = tempfile::tempdir().unwrap();
        let ops = vec![
            json!({"op": "put", "item": {"kind": "todo", "id": "a", "text": "First", "done": false, "createdAt": 1}}),
            json!({"op": "put", "item": {"kind": "note", "id": "n", "text": "Hi", "createdAt": 1, "updatedAt": 2}}),
            json!({"op": "put", "item": {"kind": "todo", "id": "a", "text": "First, edited", "done": true, "createdAt": 1, "doneAt": 5}}),
        ];
        let book = edit(dir.path(), |b| apply(b, &ops).unwrap()).unwrap().unwrap();
        assert_eq!(
            view(&book)["todos"],
            json!([{"id": "a", "text": "First, edited", "done": true, "createdAt": 1, "doneAt": 5}])
        );
        assert_eq!(load(dir.path()).unwrap(), book);
        let mut b = book.clone();
        assert!(
            apply(
                &mut b,
                &[json!({"op": "put", "item": {"kind": "mode", "id": "x", "name": "X", "icon": "x", "options": {}}})]
            )
            .is_err()
        );
        assert!(apply(&mut b, &[json!({"op": "put", "item": {"kind": "todo", "id": "../x", "text": "x", "done": false, "createdAt": 1}})]).is_err());
        assert!(apply(&mut b, &[json!({"op": "remove", "kind": "prompt", "id": "a"})]).is_err());
        assert!(apply(&mut b, &[json!({"op": "remove", "kind": "note", "id": "n"})]).unwrap());
        assert!(!apply(&mut b, &[json!({"op": "remove", "kind": "note", "id": "n"})]).unwrap());
        assert!(b.notes.is_empty());
    }

    #[test]
    fn a_broken_file_is_never_written_over_and_a_full_list_takes_no_more() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(file(dir.path()), "not json").unwrap();
        assert!(edit(dir.path(), |b| b.put(todo("a", "x"))).is_err());
        assert_eq!(std::fs::read_to_string(file(dir.path())).unwrap(), "not json");
        let mut b = Book::default();
        for i in 0..MAX_ITEMS {
            assert!(b.put(todo(&format!("t{i}"), "x")));
        }
        assert!(!b.put(todo("one-more", "x")));
        assert!(b.put(todo("t0", "changed")));
    }
}
