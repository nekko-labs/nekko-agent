//! The person's to-dos and notes (spec/agents/to-dos-and-reminders.md): the
//! Next up panel's lists, the agent's `todos` tool, and the reminders they
//! set. The daemon is the single writer of `todos.json` in the profile's
//! folder, so a to-do an agent adds shows in the panel at once, and a
//! reminder fires on time whether or not the panel (or any window) is open.
//!
//! - **Order** is the order of the lists: siblings show in the order they are
//!   stored, so moving one is moving it in the list.
//! - **Nesting** is `parentId`, at most [`MAX_DEPTH`] levels; a to-do whose
//!   parent is gone (or that would loop) moves to the top level.
//! - **Due** is a day (`YYYY-MM-DD`); **a reminder** is a moment (`remindAt`,
//!   ms). When a reminder's moment comes the daemon publishes
//!   [`REMINDER_EVENT`] once (`remindedAt` remembers it), and the desktop app
//!   turns it into a notification.
//! - **Repeat**: checking off a repeating to-do moves it to its next time
//!   instead (its sub-to-dos open again); one left open rolls on to its next
//!   time when that comes, and reminds again.
//!
//! The panel saves whole lists against a revision (`todos:save`): a save based
//! on an older revision is refused with the current lists, and the panel
//! applies its change again on them, so an agent's to-do added meanwhile is
//! never lost. What the daemon owns (`remindedAt`, `lastDoneAt`, `createdAt`,
//! `fromChat`) is kept from its own copy, whatever a save says.

use chrono::{DateTime, Datelike, Local, Months, NaiveDate, NaiveDateTime, TimeZone};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub const CHANNELS: &[&str] = &["todos:get", "todos:save", "todos:import"];
/// Every change: the whole book, for the panel.
pub const UPDATED_EVENT: &str = "todos:updated";
/// A reminder's moment came: `{ id, title, body }`, for the desktop app's notification.
pub const REMINDER_EVENT: &str = "todos:reminder";
pub const FILE: &str = "todos.json";

/// Levels of nesting: a to-do, its sub-to-do, and one more.
pub const MAX_DEPTH: usize = 3;
pub const MAX_TODOS: usize = 2000;
pub const MAX_NOTES: usize = 2000;
pub const MAX_TODO_CHARS: usize = 2000;
pub const MAX_NOTE_CHARS: usize = 20_000;
const TICK: Duration = Duration::from_secs(15);

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Every {
    Day,
    /// Monday to Friday.
    Weekday,
    Week,
    Month,
    Year,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct Repeat {
    pub every: Every,
    /// Every this many days, weeks, months or years (1 to 99). Ignored for weekdays.
    #[serde(default = "one")]
    pub interval: u32,
}

fn one() -> u32 {
    1
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Todo {
    pub id: String,
    pub text: String,
    #[serde(default)]
    pub done: bool,
    #[serde(default)]
    pub created_at: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub done_at: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    /// The day it is due, `YYYY-MM-DD`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub due: Option<String>,
    /// When to remind, ms since the epoch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remind_at: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repeat: Option<Repeat>,
    /// The `remindAt` last told (daemon-owned).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reminded_at: Option<f64>,
    /// When a repeating one was last checked off (daemon-owned).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_done_at: Option<f64>,
    /// The chat whose agent added it (daemon-owned).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_chat: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub id: String,
    pub text: String,
    #[serde(default)]
    pub created_at: f64,
    #[serde(default)]
    pub updated_at: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Book {
    #[serde(default)]
    pub rev: u64,
    #[serde(default)]
    pub todos: Vec<Todo>,
    #[serde(default)]
    pub notes: Vec<Note>,
    /// The panel's old browser-storage lists were brought in (or there were none).
    #[serde(default)]
    pub imported: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub notebook_imported: bool,
    // Sync applies records independently; keep their positions until the rest arrive.
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub sync_positions: HashMap<String, usize>,
    #[serde(skip)]
    pub phone_undo: PhoneUndo,
}

pub fn now_ms() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64)
}

pub fn new_id() -> String {
    let n = now_ms() as u64;
    let r: u64 = rand_u64();
    format!("{}{}", radix36(n), &radix36(r)[..6.min(radix36(r).len())])
}

fn rand_u64() -> u64 {
    let mut b = [0u8; 8];
    let _ = getrandom::fill(&mut b);
    u64::from_le_bytes(b) | (1 << 40)
}

fn radix36(mut n: u64) -> String {
    const D: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut out = Vec::new();
    loop {
        out.push(D[(n % 36) as usize]);
        n /= 36;
        if n == 0 {
            break;
        }
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

/* ---------- dates ---------- */

fn local(ms: f64) -> Option<DateTime<Local>> {
    Local.timestamp_millis_opt(ms as i64).single()
}

fn at_local(naive: NaiveDateTime) -> Option<DateTime<Local>> {
    Local.from_local_datetime(&naive).earliest()
}

pub fn parse_day(s: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d").ok()
}

/// One step of a repeat from a local moment.
fn step(from: NaiveDateTime, repeat: Repeat) -> Option<NaiveDateTime> {
    let n = repeat.interval.clamp(1, 99);
    match repeat.every {
        Every::Day => from.checked_add_signed(chrono::Duration::days(n.into())),
        Every::Week => from.checked_add_signed(chrono::Duration::days(7 * i64::from(n))),
        Every::Month => from.checked_add_months(Months::new(n)),
        Every::Year => from.checked_add_months(Months::new(12 * n)),
        Every::Weekday => {
            let mut next = from.checked_add_signed(chrono::Duration::days(1))?;
            while next.weekday().number_from_monday() > 5 {
                next = next.checked_add_signed(chrono::Duration::days(1))?;
            }
            Some(next)
        }
    }
}

/// The local moment a to-do's repeat counts from: its reminder, else its due day's start.
fn anchor(t: &Todo) -> Option<NaiveDateTime> {
    if let Some(ms) = t.remind_at {
        return local(ms).map(|d| d.naive_local());
    }
    parse_day(t.due.as_deref()?)?.and_hms_opt(0, 0, 0)
}

/// Moves `t` to `next`: its reminder to that moment, its due day to that day.
fn set_time(t: &mut Todo, next: NaiveDateTime) {
    if t.remind_at.is_some() {
        t.remind_at = at_local(next).map(|d| d.timestamp_millis() as f64);
    }
    if t.due.is_some() || t.remind_at.is_some() {
        t.due = Some(next.date().format("%Y-%m-%d").to_string());
    }
}

/// The first time of `t`'s repeat after `now`, at least one step on from where it is.
fn next_after(t: &Todo, repeat: Repeat, now: f64) -> Option<NaiveDateTime> {
    let now = local(now)?.naive_local();
    let mut next = step(anchor(t)?, repeat)?;
    for _ in 0..5000 {
        if next > now {
            return Some(next);
        }
        next = step(next, repeat)?;
    }
    None
}

/// The newest time of `t`'s repeat at or before `now`, when it has moved past its own.
fn latest_due(t: &Todo, repeat: Repeat, now: f64) -> Option<NaiveDateTime> {
    let now = local(now)?.naive_local();
    let mut at = anchor(t)?;
    let mut moved = false;
    for _ in 0..5000 {
        let next = step(at, repeat)?;
        if next > now {
            return moved.then_some(at);
        }
        at = next;
        moved = true;
    }
    None
}

/// A reminder's moment in words for a person or a model: "Mon 21 Dec 09:00".
pub fn moment_words(ms: f64) -> String {
    local(ms).map(|d| d.format("%a %-d %b %Y %H:%M").to_string()).unwrap_or_default()
}

pub fn repeat_words(r: Repeat) -> String {
    let n = r.interval.clamp(1, 99);
    let unit = match r.every {
        Every::Weekday => return "every weekday".into(),
        Every::Day => "day",
        Every::Week => "week",
        Every::Month => "month",
        Every::Year => "year",
    };
    if n == 1 { format!("every {unit}") } else { format!("every {n} {unit}s") }
}

/* ---------- the rules ---------- */

/// Checks off `id`: a repeating one moves to its next time (and its
/// sub-to-dos open again); any other is done with its open sub-to-dos.
pub(crate) fn complete(book: &mut Book, id: &str, now: f64) {
    let Some(i) = book.todos.iter().position(|t| t.id == id) else { return };
    let repeat = book.todos[i].repeat;
    let below = descendants(&book.todos, id);
    match repeat.and_then(|r| next_after(&book.todos[i], r, now)) {
        Some(next) => {
            let t = &mut book.todos[i];
            set_time(t, next);
            t.done = false;
            t.done_at = None;
            t.reminded_at = None;
            t.last_done_at = Some(now);
            for t in book.todos.iter_mut().filter(|t| below.contains(&t.id)) {
                t.done = false;
                t.done_at = None;
            }
        }
        None => {
            for t in book.todos.iter_mut().filter(|t| t.id == id || (below.contains(&t.id) && !t.done)) {
                t.done = true;
                t.done_at = Some(now);
            }
        }
    }
}

pub(crate) fn descendants(todos: &[Todo], id: &str) -> HashSet<String> {
    let mut out = HashSet::new();
    let mut frontier = vec![id.to_string()];
    while let Some(p) = frontier.pop() {
        for t in todos.iter().filter(|t| t.parent_id.as_deref() == Some(p.as_str())) {
            if out.insert(t.id.clone()) {
                frontier.push(t.id.clone());
            }
        }
    }
    out
}

fn clip(s: &str, max: usize) -> String {
    s.trim().chars().take(max).collect()
}

/// Makes a book safe to keep: trimmed and bounded text, no empty or duplicate
/// ids, real days and repeats, parents that exist without loops or more than
/// [`MAX_DEPTH`] levels.
pub(crate) fn normalize(book: &mut Book) {
    let mut seen = HashSet::new();
    book.todos.retain_mut(|t| {
        t.text = clip(&t.text, MAX_TODO_CHARS);
        if let Some(d) = &t.due
            && parse_day(d).is_none()
        {
            t.due = None;
        }
        if t.remind_at.is_some_and(|v| !v.is_finite() || v <= 0.0) {
            t.remind_at = None;
        }
        if let Some(r) = &mut t.repeat {
            r.interval = r.interval.clamp(1, 99);
            if t.remind_at.is_none() && t.due.is_none() {
                t.repeat = None;
            }
        }
        if !t.done {
            t.done_at = None;
        }
        !t.id.is_empty() && !t.text.is_empty() && seen.insert(t.id.clone())
    });
    book.todos.truncate(MAX_TODOS);
    let ids: HashSet<String> = book.todos.iter().map(|t| t.id.clone()).collect();
    let parent: HashMap<String, Option<String>> =
        book.todos.iter().map(|t| (t.id.clone(), t.parent_id.clone().filter(|p| ids.contains(p)))).collect();
    let depth = |id: &str| -> Option<usize> {
        let (mut at, mut d) = (id.to_string(), 1usize);
        let mut path = HashSet::new();
        while let Some(Some(p)) = parent.get(&at) {
            if !path.insert(at.clone()) {
                return None;
            }
            at = p.clone();
            d += 1;
        }
        Some(d)
    };
    let fixes: Vec<(String, Option<String>)> = book
        .todos
        .iter()
        .map(|t| {
            let keep = parent.get(&t.id).cloned().flatten();
            match depth(&t.id) {
                Some(d) if d <= MAX_DEPTH => (t.id.clone(), keep),
                _ => (t.id.clone(), None),
            }
        })
        .collect();
    for (t, (_, p)) in book.todos.iter_mut().zip(fixes) {
        t.parent_id = p;
    }
    let mut seen = HashSet::new();
    book.notes.retain_mut(|n| {
        n.text = n.text.trim().chars().take(MAX_NOTE_CHARS).collect();
        !n.id.is_empty() && !n.text.is_empty() && seen.insert(n.id.clone())
    });
    book.notes.truncate(MAX_NOTES);
}

/// A save from the panel over `before`: the daemon's own fields kept, a
/// changed reminder told again, a to-do checked off here run through
/// [`complete`].
pub(crate) fn merge(before: &Book, mut next: Book, now: f64) -> Book {
    let old: HashMap<&str, &Todo> = before.todos.iter().map(|t| (t.id.as_str(), t)).collect();
    let mut checked = Vec::new();
    for t in &mut next.todos {
        match old.get(t.id.as_str()) {
            Some(o) => {
                t.created_at = o.created_at;
                t.last_done_at = o.last_done_at;
                t.from_chat = o.from_chat.clone();
                t.reminded_at = if t.remind_at == o.remind_at { o.reminded_at } else { None };
                if t.done && !o.done {
                    checked.push(t.id.clone());
                    t.done = false;
                }
            }
            None => {
                t.reminded_at = None;
                t.last_done_at = None;
                if t.created_at <= 0.0 {
                    t.created_at = now;
                }
            }
        }
    }
    let notes: HashMap<&str, &Note> = before.notes.iter().map(|n| (n.id.as_str(), n)).collect();
    for n in &mut next.notes {
        if let Some(o) = notes.get(n.id.as_str()) {
            n.created_at = o.created_at;
            if n.text.trim() != o.text {
                n.updated_at = now;
            } else {
                n.updated_at = o.updated_at;
            }
        } else if n.created_at <= 0.0 {
            n.created_at = now;
            n.updated_at = now;
        }
    }
    normalize(&mut next);
    for id in checked {
        complete(&mut next, &id, now);
    }
    next.imported = before.imported || next.imported;
    next.notebook_imported = before.notebook_imported;
    next.sync_positions.clone_from(&before.sync_positions);
    next.phone_undo.clone_from(&before.phone_undo);
    next
}

/// What is due to be told at `now`: the reminders whose moment came and were
/// not told, and repeating ones that rolled on to a newer time. Marks them told.
fn due_reminders(book: &mut Book, now: f64) -> Vec<Todo> {
    let mut out = Vec::new();
    for t in book.todos.iter_mut().filter(|t| !t.done) {
        let Some(at) = t.remind_at else { continue };
        if at > now {
            continue;
        }
        if t.reminded_at != Some(at) {
            t.reminded_at = Some(at);
            out.push(t.clone());
        } else if let Some(r) = t.repeat
            && let Some(latest) = latest_due(t, r, now)
        {
            set_time(t, latest);
            t.reminded_at = t.remind_at;
            out.push(t.clone());
        }
    }
    out
}

/// A notice for a reminder: the to-do as its title, and when and how often.
pub fn reminder_payload(t: &Todo, parent: Option<&str>) -> Value {
    let mut body = Vec::new();
    if let Some(p) = parent {
        body.push(format!("In {p}"));
    }
    if let Some(r) = t.repeat {
        body.push(capitalize(&repeat_words(r)));
    }
    json!({
        "id": t.id,
        "remindAt": t.remind_at,
        "title": clip(&t.text, 120),
        "body": if body.is_empty() { "Reminder from your to-dos".to_string() } else { body.join(" · ") },
    })
}

fn capitalize(s: &str) -> String {
    let mut c = s.chars();
    c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
}

/// Imports missing ids without evicting existing items or silently dropping overflow.
pub(crate) fn append_missing(book: &mut Book, old: Book) -> Result<(), String> {
    let mut have: HashSet<String> = book.todos.iter().map(|t| t.id.clone()).collect();
    book.todos.extend(old.todos.into_iter().filter(|t| have.insert(t.id.clone())));
    let mut have: HashSet<String> = book.notes.iter().map(|n| n.id.clone()).collect();
    book.notes.extend(old.notes.into_iter().filter(|n| have.insert(n.id.clone())));
    if book.todos.len() > MAX_TODOS || book.notes.len() > MAX_NOTES {
        return Err("There is not enough room to import all of your to-dos and notes.".into());
    }
    Ok(())
}

/* ---------- the store ---------- */

type PhoneUndo = HashMap<String, (f64, Vec<(usize, Todo)>)>;

pub struct Todos {
    path: PathBuf,
    book: Mutex<Result<Book, String>>,
    hub: crate::hub::Hub,
    is_active: Box<dyn Fn() -> bool + Send + Sync>,
    now: Arc<dyn Fn() -> f64 + Send + Sync>,
}

impl Todos {
    #[cfg(test)]
    pub fn new(scope_dir: &Path, hub: crate::hub::Hub) -> Arc<Self> {
        Self::with(scope_dir.join(FILE), hub, Arc::new(now_ms))
    }

    #[cfg(test)]
    pub fn with(path: PathBuf, hub: crate::hub::Hub, now: Arc<dyn Fn() -> f64 + Send + Sync>) -> Arc<Self> {
        Self::open(path, hub, now, Box::new(|| true))
    }

    pub fn for_profile(
        scope: &crate::profiles::ProfileScope,
        hub: crate::hub::Hub,
        settings: Arc<nekko_settings::SettingsStore>,
    ) -> Arc<Self> {
        let id = scope.id().map(str::to_string);
        Self::open(
            scope.join(FILE),
            hub,
            Arc::new(now_ms),
            Box::new(move || id.as_deref().is_none_or(|id| crate::profiles::active_of(&settings.shared()) == id)),
        )
    }

    fn open(
        path: PathBuf,
        hub: crate::hub::Hub,
        now: Arc<dyn Fn() -> f64 + Send + Sync>,
        is_active: Box<dyn Fn() -> bool + Send + Sync>,
    ) -> Arc<Self> {
        let book = (|| {
            let mut book: Book = match std::fs::read(&path) {
                Ok(raw) => serde_json::from_slice(&raw).map_err(|e| e.to_string())?,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Book::default(),
                Err(e) => return Err(e.to_string()),
            };
            if !book.notebook_imported {
                let mut migrated = book.clone();
                match crate::notebook::import_legacy(&path, &mut migrated) {
                    Ok(true) => match Self::persist(&path, &migrated) {
                        Ok(()) => book = migrated,
                        Err(e) => eprintln!("nekkod: could not migrate Next up: {e}"),
                    },
                    Ok(false) => {}
                    Err(e) => eprintln!("nekkod: could not migrate Next up: {e}"),
                }
            }
            for (kind, ids) in [
                ("todo", book.todos.iter().map(|row| &row.id).collect::<Vec<_>>()),
                ("note", book.notes.iter().map(|row| &row.id).collect::<Vec<_>>()),
            ] {
                for (index, id) in ids.into_iter().enumerate() {
                    book.sync_positions.entry(format!("{kind}:{id}")).or_insert(index);
                }
            }
            Ok(book)
        })();
        Arc::new(Self { path, book: Mutex::new(book), hub, now, is_active })
    }

    pub fn read(&self) -> Result<Book, String> {
        self.book.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn get(&self) -> Book {
        self.read().unwrap_or_default()
    }

    fn transact<T>(
        &self,
        local: bool,
        f: impl FnOnce(&mut Book, f64) -> Result<T, String>,
    ) -> Result<(T, Book), String> {
        let mut current = self.book.lock().unwrap_or_else(|e| e.into_inner());
        let before = current.as_ref().map_err(Clone::clone)?;
        let mut next = before.clone();
        let out = f(&mut next, (self.now)())?;
        if local {
            for (kind, old, new) in [
                (
                    "todo",
                    before.todos.iter().map(|t| &t.id).collect::<Vec<_>>(),
                    next.todos.iter().map(|t| &t.id).collect::<Vec<_>>(),
                ),
                (
                    "note",
                    before.notes.iter().map(|n| &n.id).collect::<Vec<_>>(),
                    next.notes.iter().map(|n| &n.id).collect::<Vec<_>>(),
                ),
            ] {
                if old != new {
                    let prefix = format!("{kind}:");
                    next.sync_positions.retain(|key, _| !key.starts_with(&prefix));
                    next.sync_positions.extend(new.into_iter().enumerate().map(|(i, id)| (format!("{kind}:{id}"), i)));
                }
            }
        }
        if &next != before {
            next.rev = before.rev + 1;
            Self::persist(&self.path, &next)?;
            let phone_changed = next.todos != before.todos || next.notes != before.notes;
            *current = Ok(next.clone());
            if (self.is_active)() {
                self.hub.publish(UPDATED_EVENT, json!(next), false);
                if phone_changed {
                    self.hub.publish(crate::notebook::CHANGED, crate::notebook::view(&next), false);
                }
            }
        }
        Ok((out, next))
    }

    pub fn edit(&self, f: impl FnOnce(&mut Book, f64) -> Result<(), String>) -> Result<Book, String> {
        self.transact(true, f).map(|(_, book)| book)
    }

    pub fn edit_from_sync(&self, f: impl FnOnce(&mut Book) -> bool) -> Result<bool, String> {
        self.transact(false, |book, _| Ok(f(book))).map(|(applied, _)| applied)
    }

    fn change<T>(&self, f: impl FnOnce(&mut Book, f64) -> T) -> Result<T, String> {
        self.transact(true, |book, now| Ok(f(book, now))).map(|(out, _)| out)
    }

    fn persist(path: &Path, book: &Book) -> Result<(), String> {
        let bytes = serde_json::to_vec(book).map_err(|e| e.to_string())?;
        nekko_js::fs::atomic_write(path, &bytes, nekko_js::fs::AtomicWrite::PRIVATE).map_err(|e| e.to_string())
    }

    /// The panel's save: refused with the current book when based on an older one.
    pub fn save(&self, input: &Value) -> Value {
        let rev = input.get("rev").and_then(Value::as_u64);
        let Ok(next) = serde_json::from_value::<Book>(input.clone()) else {
            return json!({ "error": "Not a to-do list." });
        };
        match self.transact(true, |book, now| {
            if rev != Some(book.rev) {
                return Ok(false);
            }
            let rev = book.rev;
            *book = merge(book, next, now);
            book.rev = rev;
            Ok(true)
        }) {
            Ok((true, book)) => json!({"book": book}),
            Ok((false, book)) => json!({"conflict": true, "book": book}),
            Err(error) => json!({"error": error}),
        }
    }

    /// The panel's old browser-storage lists, brought in once.
    pub fn import(&self, input: &Value) -> Value {
        let Ok(mut old) = serde_json::from_value::<Book>(input.clone()) else {
            return json!({"error": "Not a to-do list."});
        };
        old.notes.sort_by(|a, b| b.updated_at.total_cmp(&a.updated_at));
        match self.edit(|book, now| {
            if book.imported {
                return Ok(());
            }
            let mut merged = book.clone();
            append_missing(&mut merged, old)?;
            *book = merge(book, merged, now);
            book.imported = true;
            Ok(())
        }) {
            Ok(book) => json!({"book": book}),
            Err(error) => json!({"error": error}),
        }
    }

    /// Delete everything: an empty book in memory, told to every window. The
    /// file goes with the rest; nothing is written until something is added.
    pub fn forget(&self) {
        let mut current = self.book.lock().unwrap_or_else(|e| e.into_inner());
        // Past the old one, so a panel still holding it can't save it back.
        let rev = current.as_ref().map_or(0, |b| b.rev) + 1;
        let empty = Book { rev, imported: true, notebook_imported: true, ..Book::default() };
        *current = Ok(empty.clone());
        if (self.is_active)() {
            self.hub.publish(UPDATED_EVENT, json!(empty), false);
            self.hub.publish(crate::notebook::CHANGED, crate::notebook::view(&empty), false);
        }
    }

    /// One scheduler step: tells every reminder whose moment came.
    pub fn tick(&self) -> Vec<Value> {
        let told = self
            .change(|book, now| {
                let due = due_reminders(book, now);
                let text: HashMap<String, String> = book.todos.iter().map(|t| (t.id.clone(), t.text.clone())).collect();
                due.iter()
                    .map(|t| reminder_payload(t, t.parent_id.as_ref().and_then(|p| text.get(p)).map(String::as_str)))
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        for p in &told {
            self.hub.publish(REMINDER_EVENT, p.clone(), false);
        }
        told
    }

    pub fn start(self: &Arc<Self>) {
        let me = self.clone();
        tokio::spawn(async move {
            let mut every = tokio::time::interval(TICK);
            loop {
                every.tick().await;
                let me = me.clone();
                let _ = tokio::task::spawn_blocking(move || me.tick()).await;
            }
        });
    }

    /* ---------- the agent's tool ---------- */

    /// The `todos` tool: add, list, update, complete or delete.
    pub fn tool(&self, session_id: &str, input: &Value) -> Result<String, String> {
        let action = input.get("action").and_then(Value::as_str).unwrap_or("list");
        match action {
            "list" => {
                self.read()?;
                Ok(self.list_text(input.get("include_done") == Some(&Value::Bool(true))))
            }
            "add" => {
                let text =
                    input.get("text").and_then(Value::as_str).map(|s| clip(s, MAX_TODO_CHARS)).unwrap_or_default();
                if text.is_empty() {
                    return Err("text is required".into());
                }
                let now = (self.now)();
                let mut t = Todo {
                    id: new_id(),
                    text,
                    created_at: now,
                    from_chat: Some(session_id.to_string()),
                    ..Default::default()
                };
                apply_fields(&mut t, input, now)?;
                if let Some(p) = input.get("parent_id").and_then(Value::as_str) {
                    if !self.get().todos.iter().any(|x| x.id == p) {
                        return Err(format!("No to-do has the id {p}."));
                    }
                    t.parent_id = Some(p.to_string());
                }
                let id = t.id.clone();
                let added = self.change(|book, _| {
                    // A sub-to-do goes after its parent's last one; any other at the end.
                    let at = match &t.parent_id {
                        Some(p) => {
                            let below = descendants(&book.todos, p);
                            book.todos
                                .iter()
                                .rposition(|x| x.id == *p || below.contains(&x.id))
                                .map_or(book.todos.len(), |i| i + 1)
                        }
                        None => book.todos.len(),
                    };
                    book.todos.insert(at, t);
                    normalize(book);
                    book.todos.iter().find(|x| x.id == id).cloned()
                })?;
                let t = added.ok_or("The to-do could not be added.")?;
                Ok(format!("Added to the user's to-dos in Next up: {}", line(&t)))
            }
            "update" | "complete" | "delete" => {
                let id = input.get("id").and_then(Value::as_str).ok_or("id is required")?.to_string();
                let found =
                    self.get().todos.into_iter().find(|t| t.id == id).ok_or(format!("No to-do has the id {id}."))?;
                match action {
                    "delete" => {
                        let n = self.change(|book, _| {
                            let gone = descendants(&book.todos, &id);
                            let before = book.todos.len();
                            book.todos.retain(|t| t.id != id && !gone.contains(&t.id));
                            before - book.todos.len()
                        })?;
                        Ok(format!(
                            "Deleted \"{}\"{}.",
                            found.text,
                            if n > 1 { format!(" and its {} sub-to-dos", n - 1) } else { String::new() }
                        ))
                    }
                    "complete" => {
                        let t = self.change(|book, now| {
                            complete(book, &id, now);
                            book.todos.iter().find(|t| t.id == id).cloned()
                        })?;
                        Ok(match t {
                            Some(t) if !t.done => format!("Checked off for this time; it repeats: {}", line(&t)),
                            _ => format!("Checked off \"{}\".", found.text),
                        })
                    }
                    _ => {
                        let (t, _) = self.transact(true, |book, now| {
                            let x = book.todos.iter_mut().find(|x| x.id == id).ok_or("No such to-do.")?;
                            let before_reminder = x.remind_at;
                            if let Some(text) = input.get("text").and_then(Value::as_str) {
                                let text = clip(text, MAX_TODO_CHARS);
                                if !text.is_empty() {
                                    x.text = text;
                                }
                            }
                            apply_fields(x, input, now)?;
                            if x.remind_at != before_reminder {
                                x.reminded_at = None;
                            }
                            normalize(book);
                            Ok(book.todos.iter().find(|x| x.id == id).cloned())
                        })?;
                        Ok(format!("Updated: {}", t.as_ref().map(line).unwrap_or_default()))
                    }
                }
            }
            other => Err(format!("Unknown action {other}: use add, list, update, complete or delete.")),
        }
    }

    fn list_text(&self, include_done: bool) -> String {
        let book = self.get();
        let shown: Vec<&Todo> = book.todos.iter().filter(|t| include_done || !t.done).collect();
        if shown.is_empty() {
            return if include_done { "The user has no to-dos.".into() } else { "The user has no open to-dos.".into() };
        }
        let ids: HashSet<&str> = shown.iter().map(|t| t.id.as_str()).collect();
        let mut out = vec![format!("It is {} now. The user's to-dos, in their order:", moment_words((self.now)()))];
        fn walk(out: &mut Vec<String>, all: &[&Todo], ids: &HashSet<&str>, parent: Option<&str>, depth: usize) {
            for t in all.iter().filter(|t| {
                t.parent_id.as_deref() == parent
                    || (depth == 0 && t.parent_id.as_deref().is_some_and(|p| !ids.contains(p)))
            }) {
                out.push(format!("{}- {}", "  ".repeat(depth), line(t)));
                walk(out, all, ids, Some(&t.id), depth + 1);
            }
        }
        walk(&mut out, &shown, &ids, None, 0);
        out.join("\n")
    }
}

/// One to-do as the tool tells it: id, text, and its time, reminder and repeat.
fn line(t: &Todo) -> String {
    let mut bits = vec![format!("[{}] {}", t.id, t.text)];
    if t.done {
        bits.push("(done)".into());
    }
    if let Some(d) = &t.due {
        bits.push(format!("due {d}"));
    }
    if let Some(at) = t.remind_at {
        bits.push(format!("remind {}", moment_words(at)));
    }
    if let Some(r) = t.repeat {
        bits.push(repeat_words(r));
    }
    bits.join(", ")
}

/// A local moment the model wrote: `2026-12-21T09:00`, with seconds, a space
/// or an offset (`Z`, `+09:00`).
pub fn parse_moment(s: &str) -> Option<f64> {
    let s = s.trim();
    if let Ok(d) = DateTime::parse_from_rfc3339(s) {
        return Some(d.timestamp_millis() as f64);
    }
    for f in ["%Y-%m-%dT%H:%M:%S", "%Y-%m-%dT%H:%M", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"] {
        if let Ok(n) = NaiveDateTime::parse_from_str(s, f) {
            return at_local(n).map(|d| d.timestamp_millis() as f64);
        }
    }
    None
}

fn parse_repeat(v: &Value) -> Result<Option<Repeat>, String> {
    let every = match v.as_str() {
        None | Some("" | "none" | "never") => return Ok(None),
        Some("daily" | "day") => Every::Day,
        Some("weekdays" | "weekday") => Every::Weekday,
        Some("weekly" | "week") => Every::Week,
        Some("monthly" | "month") => Every::Month,
        Some("yearly" | "year") => Every::Year,
        Some(other) => {
            return Err(format!("repeat must be daily, weekdays, weekly, monthly, yearly or none, not {other}"));
        }
    };
    Ok(Some(Repeat { every, interval: 1 }))
}

/// The tool's `due`, `remind_at`, `remind_in_minutes`, `repeat` and `every`
/// onto a to-do. An empty string clears a field.
fn apply_fields(t: &mut Todo, input: &Value, now: f64) -> Result<(), String> {
    if let Some(d) = input.get("due").and_then(Value::as_str) {
        t.due = match d.trim() {
            "" => None,
            d => Some(
                parse_day(d).ok_or(format!("due must be a day as YYYY-MM-DD, not {d}"))?.format("%Y-%m-%d").to_string(),
            ),
        };
    }
    if let Some(m) = input.get("remind_in_minutes").and_then(Value::as_f64) {
        if !(1.0..=525_600.0).contains(&m) {
            return Err("remind_in_minutes must be from 1 to 525600".into());
        }
        t.remind_at = Some((now + m * 60_000.0).round());
    } else if let Some(s) = input.get("remind_at").and_then(Value::as_str) {
        t.remind_at = match s.trim() {
            "" => None,
            s => Some(
                parse_moment(s)
                    .ok_or(format!("remind_at must be a local date and time like 2026-12-21T09:00, not {s}"))?,
            ),
        };
    }
    if let Some(at) = t.remind_at
        && t.due.is_none()
        && let Some(d) = local(at)
    {
        t.due = Some(d.date_naive().format("%Y-%m-%d").to_string());
    }
    if let Some(r) = input.get("repeat") {
        t.repeat = parse_repeat(r)?;
    }
    if let (Some(r), Some(n)) = (&mut t.repeat, input.get("every").and_then(Value::as_u64)) {
        r.interval = n.clamp(1, 99) as u32;
    }
    if t.repeat.is_some() && t.due.is_none() && t.remind_at.is_none() {
        // A repeat needs a time to count from: today.
        t.due = local(now).map(|d| d.date_naive().format("%Y-%m-%d").to_string());
    }
    Ok(())
}

pub async fn route(ctx: &crate::routes::Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    let todos = ctx.profiles.active_stores().1.todos.clone();
    let arg = args.first().cloned().unwrap_or(Value::Null);
    let kind = channel_kind(channel);
    tokio::task::spawn_blocking(move || match kind {
        Some("get") => Ok(json!(todos.read()?)),
        Some("save") => Ok(todos.save(&arg)),
        Some("import") => Ok(todos.import(&arg)),
        _ => Err("unknown to-dos channel".to_string()),
    })
    .await
    .map_err(|e| e.to_string())?
}

fn channel_kind(channel: &str) -> Option<&'static str> {
    match channel {
        "todos:get" => Some("get"),
        "todos:save" => Some("save"),
        "todos:import" => Some("import"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    fn ms(y: i32, mo: u32, d: u32, h: u32, mi: u32) -> f64 {
        at_local(NaiveDate::from_ymd_opt(y, mo, d).unwrap().and_hms_opt(h, mi, 0).unwrap()).unwrap().timestamp_millis()
            as f64
    }

    fn todo(id: &str, text: &str) -> Todo {
        Todo { id: id.into(), text: text.into(), created_at: 1.0, ..Default::default() }
    }

    struct Rig {
        _dir: tempfile::TempDir,
        todos: Arc<Todos>,
        clock: Arc<AtomicU64>,
        hub: crate::hub::Hub,
    }

    fn rig(at: f64) -> Rig {
        let dir = tempfile::tempdir().unwrap();
        let clock = Arc::new(AtomicU64::new(at as u64));
        let c = clock.clone();
        let hub = crate::hub::Hub::new();
        let todos = Todos::with(dir.path().join(FILE), hub.clone(), Arc::new(move || c.load(Ordering::SeqCst) as f64));
        Rig { _dir: dir, todos, clock, hub }
    }

    #[test]
    fn a_daily_reminder_checked_off_moves_to_tomorrow_and_opens_its_sub_to_dos() {
        let now = ms(2026, 12, 20, 10, 0);
        let mut book = Book::default();
        let mut t = todo("a", "Vitamins");
        t.remind_at = Some(ms(2026, 12, 20, 9, 0));
        t.due = Some("2026-12-20".into());
        t.repeat = Some(Repeat { every: Every::Day, interval: 1 });
        t.reminded_at = t.remind_at;
        let mut sub = todo("b", "With water");
        sub.parent_id = Some("a".into());
        sub.done = true;
        book.todos = vec![t, sub];
        complete(&mut book, "a", now);
        let a = &book.todos[0];
        assert!(!a.done);
        assert_eq!(a.remind_at, Some(ms(2026, 12, 21, 9, 0)));
        assert_eq!(a.due.as_deref(), Some("2026-12-21"));
        assert_eq!(a.reminded_at, None);
        assert_eq!(a.last_done_at, Some(now));
        assert!(!book.todos[1].done, "its sub-to-dos open again");
    }

    #[test]
    fn checking_off_early_counts_for_the_coming_time_and_overdue_skips_to_the_next_future_one() {
        let mut t = todo("a", "Rent");
        t.due = Some("2027-01-01".into());
        t.repeat = Some(Repeat { every: Every::Month, interval: 1 });
        let mut book = Book { todos: vec![t.clone()], ..Default::default() };
        complete(&mut book, "a", ms(2026, 12, 30, 12, 0));
        assert_eq!(book.todos[0].due.as_deref(), Some("2027-02-01"));
        let mut book = Book { todos: vec![t], ..Default::default() };
        complete(&mut book, "a", ms(2027, 3, 15, 12, 0));
        assert_eq!(book.todos[0].due.as_deref(), Some("2027-04-01"));
    }

    #[test]
    fn weekdays_skip_the_weekend_and_months_keep_to_the_month_end() {
        // Fri 2026-12-25 -> Mon 2026-12-28.
        let fri = NaiveDate::from_ymd_opt(2026, 12, 25).unwrap().and_hms_opt(9, 0, 0).unwrap();
        assert_eq!(
            step(fri, Repeat { every: Every::Weekday, interval: 1 }).unwrap().date(),
            NaiveDate::from_ymd_opt(2026, 12, 28).unwrap()
        );
        let jan31 = NaiveDate::from_ymd_opt(2027, 1, 31).unwrap().and_hms_opt(0, 0, 0).unwrap();
        assert_eq!(
            step(jan31, Repeat { every: Every::Month, interval: 1 }).unwrap().date(),
            NaiveDate::from_ymd_opt(2027, 2, 28).unwrap()
        );
        let d = NaiveDate::from_ymd_opt(2027, 1, 1).unwrap().and_hms_opt(0, 0, 0).unwrap();
        assert_eq!(
            step(d, Repeat { every: Every::Week, interval: 2 }).unwrap().date(),
            NaiveDate::from_ymd_opt(2027, 1, 15).unwrap()
        );
    }

    #[test]
    fn a_plain_to_do_checked_off_takes_its_open_sub_to_dos_with_it() {
        let mut sub = todo("b", "Sub");
        sub.parent_id = Some("a".into());
        let mut book = Book { todos: vec![todo("a", "Parent"), sub, todo("c", "Other")], ..Default::default() };
        complete(&mut book, "a", 5.0);
        assert!(book.todos[0].done && book.todos[1].done && !book.todos[2].done);
        assert_eq!(book.todos[1].done_at, Some(5.0));
    }

    #[test]
    fn a_reminder_is_told_once_and_a_repeating_one_again_when_it_rolls_on() {
        let r = rig(ms(2026, 12, 20, 8, 0));
        let mut t = todo("a", "Stand-up");
        t.remind_at = Some(ms(2026, 12, 20, 9, 0));
        t.due = Some("2026-12-20".into());
        t.repeat = Some(Repeat { every: Every::Weekday, interval: 1 });
        let mut once = todo("b", "Call mum");
        once.remind_at = Some(ms(2026, 12, 20, 9, 30));
        r.todos.save(&json!({ "rev": 0, "todos": [t, once], "notes": [] }));
        assert!(r.todos.tick().is_empty(), "nothing yet");
        r.clock.store(ms(2026, 12, 20, 10, 0) as u64, Ordering::SeqCst);
        let told = r.todos.tick();
        assert_eq!(told.len(), 2);
        assert_eq!(told[0]["title"], "Stand-up");
        assert_eq!(told[0]["body"], "Every weekday");
        assert!(r.todos.tick().is_empty(), "told once");
        // Monday 9:05 (2026-12-20 is a Sunday; the next weekday is Monday the 21st).
        r.clock.store(ms(2026, 12, 21, 9, 5) as u64, Ordering::SeqCst);
        let told = r.todos.tick();
        assert_eq!(told.len(), 1, "{told:?}");
        assert_eq!(told[0]["id"], "a");
        let a = r.todos.get().todos.into_iter().find(|t| t.id == "a").unwrap();
        assert_eq!(a.due.as_deref(), Some("2026-12-21"));
        assert_eq!(a.remind_at, Some(ms(2026, 12, 21, 9, 0)));
        let _ = &r.hub;
    }

    #[test]
    fn a_save_on_an_old_revision_is_refused_and_the_daemon_keeps_its_own_fields() {
        let r = rig(ms(2026, 12, 20, 8, 0));
        r.todos.tool("chat-1", &json!({ "action": "add", "text": "Buy milk", "remind_in_minutes": 30 })).unwrap();
        let book = r.todos.get();
        assert_eq!(book.rev, 1);
        let stale = r.todos.save(&json!({ "rev": 0, "todos": [], "notes": [] }));
        assert_eq!(stale["conflict"], true);
        assert_eq!(stale["book"]["todos"][0]["text"], "Buy milk");
        // A save that tries to change who added it and when it was told keeps the daemon's.
        let mut t = serde_json::to_value(&book.todos[0]).unwrap();
        t["fromChat"] = json!("someone-else");
        t["text"] = json!("Buy oat milk");
        let saved = r.todos.save(&json!({ "rev": 1, "todos": [t], "notes": [] }));
        assert_eq!(saved["book"]["rev"], 2);
        let t = &r.todos.get().todos[0];
        assert_eq!(t.text, "Buy oat milk");
        assert_eq!(t.from_chat.as_deref(), Some("chat-1"));
        assert!(std::fs::read_to_string(&r.todos.path).unwrap().contains("Buy oat milk"));
    }

    #[test]
    fn nesting_loops_and_deep_levels_are_flattened_and_bad_fields_dropped() {
        let mut book = Book::default();
        let mut a = todo("a", "A");
        a.parent_id = Some("b".into());
        let mut b = todo("b", "B");
        b.parent_id = Some("a".into());
        let mut c = todo("c", "C");
        c.parent_id = Some("missing".into());
        c.due = Some("tomorrow".into());
        let d1 = todo("d1", "D1");
        let mut d2 = todo("d2", "D2");
        d2.parent_id = Some("d1".into());
        let mut d3 = todo("d3", "D3");
        d3.parent_id = Some("d2".into());
        let mut d4 = todo("d4", "D4");
        d4.parent_id = Some("d3".into());
        let blank = todo("e", "   ");
        book.todos = vec![a, b, c, d1, d2, d3, d4, blank, todo("c", "dup")];
        normalize(&mut book);
        let p = |id: &str| book.todos.iter().find(|t| t.id == id).unwrap().parent_id.clone();
        assert_eq!((p("a"), p("b"), p("c")), (None, None, None));
        assert_eq!(book.todos.iter().find(|t| t.id == "c").unwrap().due, None);
        assert_eq!(p("d3").as_deref(), Some("d2"));
        assert_eq!(p("d4"), None, "a fourth level moves to the top");
        assert_eq!(book.todos.len(), 7);
    }

    #[test]
    fn the_tool_adds_sub_to_dos_after_their_siblings_and_lists_them_nested() {
        let r = rig(ms(2026, 12, 20, 8, 0));
        r.todos.tool("s", &json!({ "action": "add", "text": "Trip" })).unwrap();
        r.todos.tool("s", &json!({ "action": "add", "text": "Groceries" })).unwrap();
        let trip = r.todos.get().todos[0].id.clone();
        r.todos.tool("s", &json!({ "action": "add", "text": "Passport", "parent_id": trip })).unwrap();
        r.todos.tool("s", &json!({ "action": "add", "text": "Tickets", "parent_id": trip, "due": "2027-01-05", "repeat": "weekly", "every": 2 })).unwrap();
        let texts: Vec<String> = r.todos.get().todos.iter().map(|t| t.text.clone()).collect();
        assert_eq!(texts, ["Trip", "Passport", "Tickets", "Groceries"]);
        let list = r.todos.tool("s", &json!({ "action": "list" })).unwrap();
        assert!(list.contains("\n  - ["), "{list}");
        assert!(list.contains("Tickets, due 2027-01-05, every 2 weeks"), "{list}");
        let err = r.todos.tool("s", &json!({ "action": "add", "text": "x", "remind_at": "soon" })).unwrap_err();
        assert!(err.contains("remind_at"), "{err}");
        let out = r.todos.tool("s", &json!({ "action": "delete", "id": trip })).unwrap();
        assert!(out.contains("and its 2 sub-to-dos"), "{out}");
        assert_eq!(r.todos.get().todos.len(), 1);
    }

    #[test]
    fn a_reminder_from_the_tool_sets_its_day_and_a_changed_reminder_is_told_again() {
        let r = rig(ms(2026, 12, 20, 8, 0));
        let out =
            r.todos.tool("s", &json!({ "action": "add", "text": "Dentist", "remind_at": "2026-12-20T09:00" })).unwrap();
        assert!(out.contains("due 2026-12-20"), "{out}");
        r.clock.store(ms(2026, 12, 20, 9, 1) as u64, Ordering::SeqCst);
        assert_eq!(r.todos.tick().len(), 1);
        let id = r.todos.get().todos[0].id.clone();
        r.todos.tool("s", &json!({ "action": "update", "id": id, "remind_in_minutes": 10 })).unwrap();
        assert!(r.todos.tick().is_empty());
        r.clock.store(ms(2026, 12, 20, 9, 12) as u64, Ordering::SeqCst);
        assert_eq!(r.todos.tick().len(), 1, "the new time reminds again");
    }

    #[test]
    fn the_old_browser_lists_come_in_once_notes_newest_first() {
        let r = rig(100.0);
        let old = json!({
            "todos": [{ "id": "t1", "text": "Old to-do", "done": false, "createdAt": 5 }],
            "notes": [{ "id": "n1", "text": "older", "createdAt": 1, "updatedAt": 1 }, { "id": "n2", "text": "newer", "createdAt": 2, "updatedAt": 9 }],
        });
        r.todos.import(&old);
        let book = r.todos.get();
        assert!(book.imported);
        assert_eq!(book.notes.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(), ["n2", "n1"]);
        assert_eq!(book.todos[0].created_at, 5.0);
        r.todos.import(&json!({ "todos": [{ "id": "t2", "text": "again" }] }));
        assert_eq!(r.todos.get().todos.len(), 1, "once");
    }
}
