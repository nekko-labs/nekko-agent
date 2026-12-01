//! Writing Nekko's entries into another app's own config file (spec
//! `spec/agents/agent-apps.md`, #3774). The same steps for every app:
//!
//! 1. **Plan.** Read the file, ask the app's [`Adapter`] which keys to set or
//!    remove, apply that to a copy of the text, and return the result with a
//!    diff. Nothing is written. A file that does not parse is refused here.
//! 2. **Apply.** Plan again, check it is the change that was reviewed, copy the
//!    file to `<file>.nekko-backup-<YYYYMMDD-HHMMSS>`, write the new text, and
//!    record in a journal what each key held before.
//! 3. **Undo.** Put each key back from the journal. A key the person changed
//!    after Nekko wrote it is left alone when the adapter says so.
//!
//! Only the keys the adapter names change, and the text around them is kept
//! (comments, quoting, indent, line endings). A change that would alter any
//! other key is refused. File IO lives here, in the daemon's layer, never in
//! the renderer. A new app is one [`Adapter`]; [`openclaw::OpenClaw`] is the
//! model.

pub mod codex;
pub mod common;
pub mod diff;
pub mod droid;
pub mod hermes;
pub mod json5;
pub mod omp;
pub mod openclaw;
pub mod opencode;
pub mod pi;
pub mod qwen;
pub mod toml;
pub mod yaml;

use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// What an adapter needs from the machine: the home folder and environment
/// variables, injectable so tests never read the real ones.
#[derive(Debug, Clone)]
pub struct Env {
    pub home: PathBuf,
    vars: HashMap<String, String>,
}

impl Env {
    /// This process's home folder and environment.
    pub fn system() -> Env {
        let home =
            std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from).unwrap_or_default();
        Env { home, vars: std::env::vars().collect() }
    }

    pub fn with(home: impl Into<PathBuf>, vars: &[(&str, &str)]) -> Env {
        Env { home: home.into(), vars: vars.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect() }
    }

    /// A variable's value, unless it is blank or the text `undefined` or `null`.
    pub fn var(&self, name: &str) -> Option<String> {
        let v = self.vars.get(name)?.trim().to_string();
        (!v.is_empty() && v != "undefined" && v != "null").then_some(v)
    }

    /// `path` with a leading `~` as this home folder.
    pub fn expand(&self, path: &str) -> PathBuf {
        match path.strip_prefix('~') {
            Some("") => self.home.clone(),
            Some(rest) if rest.starts_with(['/', '\\']) => self.home.join(&rest[1..]),
            _ => PathBuf::from(path),
        }
    }
}

/// A parsed config file. `json5::Doc` is the one implementation so far; a
/// TOML or YAML app implements this over its own editor.
pub trait Document {
    fn text(&self) -> &str;
    fn value(&self) -> Value;
    fn get(&self, path: &[String]) -> Option<Value>;
    /// The file's text with `path` set, creating the objects on the way.
    fn set(&self, path: &[String], value: &Value) -> Result<String, String>;
    /// The file's text with `path` removed.
    fn remove(&self, path: &[String]) -> Result<String, String>;
}

impl Document for json5::Doc {
    fn text(&self) -> &str {
        json5::Doc::text(self)
    }
    fn value(&self) -> Value {
        json5::Doc::value(self)
    }
    fn get(&self, path: &[String]) -> Option<Value> {
        json5::Doc::get(self, path)
    }
    fn set(&self, path: &[String], value: &Value) -> Result<String, String> {
        json5::Doc::set(self, path, value)
    }
    fn remove(&self, path: &[String]) -> Result<String, String> {
        json5::Doc::remove(self, path)
    }
}

/// Whether Undo puts a key back when the person has changed it since.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Restore {
    Always,
    /// Only while the key still holds what Nekko wrote.
    IfUnchanged,
}

/// One key to set (`value`) or remove (`None`).
#[derive(Debug, Clone, PartialEq)]
pub struct Edit {
    pub path: Vec<String>,
    pub value: Option<Value>,
    pub restore: Restore,
}

impl Edit {
    pub fn set(path: &[&str], value: Value, restore: Restore) -> Edit {
        Edit { path: path.iter().map(|s| s.to_string()).collect(), value: Some(value), restore }
    }
    pub fn remove(path: &[&str], restore: Restore) -> Edit {
        Edit { path: path.iter().map(|s| s.to_string()).collect(), value: None, restore }
    }
}

/// What an adapter wants done for one action.
#[derive(Debug, Default)]
pub struct Proposal {
    pub edits: Vec<Edit>,
    /// Values that must never be shown (a key): the diff masks them.
    pub secrets: Vec<String>,
    /// Plain sentences for the top of the dialog.
    pub summary: Vec<String>,
}

/// One app's way of being configured.
pub trait Adapter {
    fn id(&self) -> &'static str;
    fn label(&self) -> &'static str;
    /// The actions this app answers to, such as `use-nekko`.
    fn actions(&self) -> &'static [&'static str];
    /// The config file this app is reading right now.
    fn config_path(&self, env: &Env) -> PathBuf;
    /// What a new, empty config file holds.
    fn empty(&self) -> &'static str {
        "{}\n"
    }
    fn parse(&self, text: &str) -> Result<Box<dyn Document>, String> {
        Ok(Box::new(json5::Doc::parse(text)?))
    }
    /// The keys to change for `action`, given the file's current content.
    fn propose(&self, action: &str, request: &Value, current: &Value) -> Result<Proposal, String>;
    /// App facts for the UI, read from the current content. Never a credential.
    fn facts(&self, _current: &Value) -> Value {
        json!({})
    }
}

/// A change, reviewed before it is written.
#[derive(Debug)]
pub struct Plan {
    pub app: &'static str,
    pub label: &'static str,
    pub action: String,
    pub undo: bool,
    pub file: PathBuf,
    pub exists: bool,
    pub before: String,
    pub after: String,
    pub summary: Vec<String>,
    pub secrets: Vec<String>,
    entries: Vec<Entry>,
}

impl Plan {
    pub fn changed(&self) -> bool {
        self.before != self.after
    }

    /// A short check that the same change is being applied that was shown.
    pub fn fingerprint(&self) -> String {
        let mut h: u64 = 0xcbf29ce484222325;
        for b in self.file.to_string_lossy().bytes().chain(self.after.bytes()) {
            h ^= b as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
        format!("{h:016x}")
    }

    fn show(&self, line: &str) -> String {
        let mut out = line.to_string();
        for s in self.secrets.iter().filter(|s| !s.is_empty()) {
            out = out.replace(s.as_str(), "••••••••");
            // The same secret inside a JSON string, escaped.
            let escaped = Value::String(s.clone()).to_string();
            let inner = &escaped[1..escaped.len() - 1];
            if inner != s {
                out = out.replace(inner, "••••••••");
            }
        }
        out
    }

    /// What the dialog shows.
    pub fn to_json(&self) -> Value {
        json!({
            "app": self.app,
            "label": self.label,
            "action": self.action,
            "undo": self.undo,
            "file": self.file.to_string_lossy(),
            "exists": self.exists,
            "changed": self.changed(),
            "summary": self.summary,
            "backup": self.exists && self.changed(),
            "diff": diff::hunks(&self.before, &self.after, 3, &|s| self.show(s)),
            "fingerprint": self.fingerprint(),
        })
    }
}

/// What a key held before Nekko wrote it, kept so Undo can put it back.
#[derive(Debug, Clone, PartialEq)]
struct Entry {
    path: Vec<String>,
    had: bool,
    before: Value,
    /// What Nekko wrote; `None` when it removed the key.
    after: Option<Value>,
    restore: Restore,
    /// How many leading segments of `path` already existed plus one: the
    /// shortest prefix that Nekko created, which Undo prunes when it empties.
    created: usize,
}

impl Entry {
    fn to_json(&self) -> Value {
        json!({
            "path": self.path, "had": self.had, "before": self.before, "after": self.after,
            "restore": if self.restore == Restore::Always { "always" } else { "ifUnchanged" },
            "created": self.created,
        })
    }

    fn from_json(v: &Value) -> Option<Entry> {
        Some(Entry {
            path: v.get("path")?.as_array()?.iter().map(|s| s.as_str().map(str::to_string)).collect::<Option<_>>()?,
            had: v.get("had")?.as_bool()?,
            before: v.get("before").cloned().unwrap_or(Value::Null),
            after: v.get("after").filter(|a| !a.is_null()).cloned(),
            restore: if v.get("restore").and_then(Value::as_str) == Some("always") {
                Restore::Always
            } else {
                Restore::IfUnchanged
            },
            created: v.get("created").and_then(Value::as_u64).unwrap_or(0) as usize,
        })
    }
}

struct Loaded {
    path: PathBuf,
    exists: bool,
    text: String,
    doc: Box<dyn Document>,
}

fn load(adapter: &dyn Adapter, env: &Env) -> Result<Loaded, String> {
    let configured = adapter.config_path(env);
    // A config that is a link (dotfiles managers do this) is written through the link.
    let path = plain(std::fs::canonicalize(&configured).unwrap_or(configured));
    let label = adapter.label();
    let text = match std::fs::read(&path) {
        Ok(bytes) => String::from_utf8(bytes).map_err(|_| {
            format!("{label}'s config file {} is not UTF-8 text, so Nekko left it alone.", path.display())
        })?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(format!("Nekko could not read {}: {e}", path.display())),
    };
    let exists = path.exists();
    let doc = if text.trim().is_empty() {
        adapter.parse(adapter.empty())?
    } else {
        adapter.parse(&text).map_err(|e| {
            format!(
                "{label}'s config file {} does not parse ({e}). Nekko left it alone; fix or remove that line and try again.",
                path.display()
            )
        })?
    };
    if !matches!(doc.value(), Value::Object(_)) {
        return Err(format!(
            "{label}'s config file {} is not an object at the top level, so Nekko left it alone.",
            path.display()
        ));
    }
    Ok(Loaded { path, exists, text, doc })
}

/// Windows' verbatim prefix on a canonical path is noise to a person reading it.
fn plain(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy().into_owned();
    match text.strip_prefix("\\\\?\\") {
        Some(rest) if !rest.starts_with("UNC") => PathBuf::from(rest),
        _ => path,
    }
}

/// The text under a key whose name says it is a secret (`apiKey`, `token`, `password`...), for masking in a diff.
fn secret_strings(path: &[String], value: Option<&Value>) -> Vec<String> {
    let name = path.last().map(|k| k.to_lowercase()).unwrap_or_default();
    if !["key", "token", "secret", "password"].iter().any(|w| name.contains(w)) {
        return Vec::new();
    }
    match value {
        Some(Value::String(s)) if s.len() >= 4 => vec![s.clone()],
        _ => Vec::new(),
    }
}

fn dotted(path: &[String]) -> String {
    path.join(".")
}

/// `value` with `path` set (creating objects) or removed.
fn set_in(value: &mut Value, path: &[String], new: Option<&Value>) {
    let Some((first, rest)) = path.split_first() else { return };
    let Value::Object(map) = value else { return };
    if rest.is_empty() {
        match new {
            Some(n) => {
                map.insert(first.clone(), n.clone());
            }
            None => {
                map.shift_remove(first);
            }
        }
        return;
    }
    match map.get_mut(first) {
        Some(child) => set_in(child, rest, new),
        None if new.is_some() => {
            let mut child = Value::Object(Map::new());
            set_in(&mut child, rest, new);
            map.insert(first.clone(), child);
        }
        None => {}
    }
}

fn get_in<'a>(value: &'a Value, path: &[String]) -> Option<&'a Value> {
    path.iter().try_fold(value, |v, k| v.as_object()?.get(k))
}

/// Applies `edits` to the text one by one, then checks the result: it parses,
/// holds exactly what each edit says, and every other key is as it was.
fn apply_edits(adapter: &dyn Adapter, text: &str, edits: &[Edit]) -> Result<String, String> {
    let mut text = text.to_string();
    let original = adapter.parse(&text)?.value();
    let mut expected = original;
    for e in edits {
        let doc = adapter.parse(&text)?;
        text = match &e.value {
            Some(v) => doc.set(&e.path, v)?,
            None => doc.remove(&e.path)?,
        };
        set_in(&mut expected, &e.path, e.value.as_ref());
    }
    let got = adapter
        .parse(&text)
        .map_err(|e| format!("Nekko's change did not produce a readable file ({e}); nothing was written."))?;
    if got.value() != expected {
        return Err("Nekko's change would have altered more than its own keys; nothing was written.".into());
    }
    Ok(text)
}

fn journal_file(dir: &Path, app: &str, action: &str) -> PathBuf {
    dir.join(format!("{app}--{action}.json"))
}

struct Journal {
    file: String,
    backup: Option<String>,
    at: String,
    entries: Vec<Entry>,
}

fn read_journal(dir: &Path, app: &str, action: &str) -> Option<Journal> {
    let v: Value = serde_json::from_slice(&std::fs::read(journal_file(dir, app, action)).ok()?).ok()?;
    Some(Journal {
        file: v.get("file")?.as_str()?.to_string(),
        backup: v.get("backup").and_then(Value::as_str).map(str::to_string),
        at: v.get("at").and_then(Value::as_str).unwrap_or_default().to_string(),
        entries: v.get("entries")?.as_array()?.iter().filter_map(Entry::from_json).collect(),
    })
}

/// Plans `action` with `request`. Writes nothing.
pub fn plan(
    adapter: &dyn Adapter,
    env: &Env,
    journal_dir: &Path,
    action: &str,
    request: &Value,
) -> Result<Plan, String> {
    if action == "undo" {
        return Err("Say which change to undo.".into());
    }
    if let Some(done) = action.strip_prefix("undo:") {
        return plan_undo(adapter, env, journal_dir, done);
    }
    if !adapter.actions().contains(&action) {
        return Err(format!("{} has no action called {action}.", adapter.label()));
    }
    let loaded = load(adapter, env)?;
    let current = loaded.doc.value();
    let proposal = adapter.propose(action, request, &current)?;
    // A key that already holds the value needs no edit.
    let edits: Vec<Edit> = proposal
        .edits
        .into_iter()
        .filter(|e| match &e.value {
            Some(v) => get_in(&current, &e.path) != Some(v),
            None => get_in(&current, &e.path).is_some(),
        })
        .collect();
    let after = if edits.is_empty() { loaded.text.clone() } else { apply_edits(adapter, loaded.doc.text(), &edits)? };
    // The adapter's secrets, plus whatever sits under a key named like one, before or after.
    let mut secrets = proposal.secrets;
    for e in &edits {
        secrets.extend(secret_strings(&e.path, get_in(&current, &e.path)));
        secrets.extend(secret_strings(&e.path, e.value.as_ref()));
    }
    let entries = edits
        .iter()
        .map(|e| {
            let existing = get_in(&current, &e.path);
            let missing_at = (0..e.path.len()).find(|n| get_in(&current, &e.path[..=*n]).is_none());
            Entry {
                path: e.path.clone(),
                had: existing.is_some(),
                before: existing.cloned().unwrap_or(Value::Null),
                after: e.value.clone(),
                restore: e.restore,
                created: missing_at.map_or(e.path.len(), |n| n + 1),
            }
        })
        .collect();
    Ok(Plan {
        app: adapter.id(),
        label: adapter.label(),
        action: action.to_string(),
        undo: false,
        file: loaded.path,
        exists: loaded.exists,
        before: loaded.text,
        after,
        summary: proposal.summary,
        secrets,
        entries,
    })
}

fn plan_undo(adapter: &dyn Adapter, env: &Env, journal_dir: &Path, action: &str) -> Result<Plan, String> {
    let label = adapter.label();
    let Some(journal) = read_journal(journal_dir, adapter.id(), action) else {
        return Err(format!("Nekko has no change to {label}'s config to undo."));
    };
    let loaded = load(adapter, env)?;
    if journal.file != loaded.path.to_string_lossy() {
        return Err(format!(
            "Nekko made that change in {}, but {label} is now reading {}. Nothing was undone.",
            journal.file,
            loaded.path.display()
        ));
    }
    let mut text = loaded.text.clone();
    // What each step did, with the key path it was about, so a removal that took a whole object along reads as one line.
    let mut steps: Vec<(Vec<String>, String, bool)> = Vec::new();
    let mut doc_text = loaded.doc.text().to_string();
    for e in journal.entries.iter().rev() {
        let doc = adapter.parse(&doc_text)?;
        let now = doc.get(&e.path);
        let name = dotted(&e.path);
        if e.restore == Restore::IfUnchanged && now != e.after {
            steps.push((e.path.clone(), format!("Left {name} alone: it has changed since Nekko set it."), false));
            continue;
        }
        if e.had {
            if now.as_ref() != Some(&e.before) {
                doc_text = doc.set(&e.path, &e.before)?;
                steps.push((e.path.clone(), format!("Put {name} back to what it was."), false));
            }
        } else if now.is_some() {
            doc_text = doc.remove(&e.path)?;
            let mut top = e.path.len();
            // The objects Nekko made for it go too, once they are empty.
            for keep in (e.created.max(1)..e.path.len()).rev() {
                let doc = adapter.parse(&doc_text)?;
                match doc.get(&e.path[..keep]) {
                    Some(Value::Object(m)) if m.is_empty() => {
                        doc_text = doc.remove(&e.path[..keep])?;
                        top = keep;
                    }
                    _ => break,
                }
            }
            steps.push((e.path[..top].to_vec(), format!("Removed {}.", dotted(&e.path[..top])), true));
        }
    }
    let summary: Vec<String> = steps
        .iter()
        .filter(|(path, _, removal)| {
            // A key inside an object that was removed whole needs no line of its own.
            !(*removal && steps.iter().any(|(other, _, r)| *r && other.len() < path.len() && path.starts_with(other)))
        })
        .map(|(_, line, _)| line.clone())
        .collect();
    if doc_text != loaded.doc.text() {
        adapter
            .parse(&doc_text)
            .map_err(|e| format!("Undo did not produce a readable file ({e}); nothing was written."))?;
        text = doc_text;
    }
    Ok(Plan {
        app: adapter.id(),
        label,
        action: format!("undo:{action}"),
        undo: true,
        file: loaded.path,
        exists: loaded.exists,
        before: loaded.text,
        after: text,
        summary,
        secrets: journal
            .entries
            .iter()
            .flat_map(|e| {
                secret_strings(&e.path, Some(&e.before)).into_iter().chain(secret_strings(&e.path, e.after.as_ref()))
            })
            .collect(),
        entries: Vec::new(),
    })
}

/// What an apply did.
#[derive(Debug, PartialEq)]
pub struct Applied {
    pub changed: bool,
    pub file: PathBuf,
    pub backup: Option<PathBuf>,
}

impl Applied {
    pub fn to_json(&self) -> Value {
        json!({
            "ok": true, "changed": self.changed, "file": self.file.to_string_lossy(),
            "backup": self.backup.as_ref().map(|b| b.to_string_lossy().to_string()),
        })
    }
}

/// Plans again and writes it. `fingerprint` is what the dialog showed; when
/// given and different, nothing is written.
pub fn apply(
    adapter: &dyn Adapter,
    env: &Env,
    journal_dir: &Path,
    action: &str,
    request: &Value,
    fingerprint: Option<&str>,
) -> Result<Applied, String> {
    let plan = plan(adapter, env, journal_dir, action, request)?;
    if let Some(shown) = fingerprint
        && shown != plan.fingerprint()
    {
        return Err(
            "The change is no longer the one you reviewed (the file or the Model Server changed). Review it again."
                .into(),
        );
    }
    commit(&plan, journal_dir)
}

fn commit(plan: &Plan, journal_dir: &Path) -> Result<Applied, String> {
    let done_action = plan.action.strip_prefix("undo:").unwrap_or(&plan.action).to_string();
    if !plan.changed() {
        // Nothing to write; an undo with nothing left to put back still closes its journal.
        if plan.undo {
            let _ = std::fs::remove_file(journal_file(journal_dir, plan.app, &done_action));
        }
        return Ok(Applied { changed: false, file: plan.file.clone(), backup: None });
    }
    // The file must still be what was planned against.
    let now = std::fs::read_to_string(&plan.file).unwrap_or_default();
    if now != plan.before {
        return Err(format!(
            "{} changed while Nekko was preparing the edit; nothing was written. Try again.",
            plan.file.display()
        ));
    }
    let backup = if plan.exists { Some(back_up(&plan.file)?) } else { None };

    let journal = journal_file(journal_dir, plan.app, &done_action);
    if !plan.undo {
        write_journal(&journal, plan, backup.as_deref())
            .map_err(|e| format!("Nekko could not record how to undo this ({e}); nothing was written."))?;
    }
    if let Some(parent) = plan.file.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Nekko could not create {}: {e}", parent.display()))?;
    }
    if let Err(e) = write_atomic(&plan.file, &plan.after, plan.exists) {
        if !plan.undo {
            let _ = std::fs::remove_file(&journal);
        }
        return Err(format!("Nekko could not write {}: {e}", plan.file.display()));
    }
    if plan.undo {
        let _ = std::fs::remove_file(&journal);
    }
    Ok(Applied { changed: true, file: plan.file.clone(), backup })
}

/// Folds this change into the journal of an earlier one, so Undo goes back to
/// the file as it was before Nekko first touched it.
fn write_journal(path: &Path, plan: &Plan, backup: Option<&Path>) -> std::io::Result<()> {
    let mut entries: Vec<Entry> = Vec::new();
    let mut first_backup = backup.map(|b| b.to_string_lossy().to_string());
    let mut at = chrono::Local::now().to_rfc3339();
    if let Some(old) =
        path.parent().and_then(|_| std::fs::read(path).ok()).and_then(|b| serde_json::from_slice::<Value>(&b).ok())
    {
        entries = old
            .get("entries")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Entry::from_json).collect())
            .unwrap_or_default();
        if let Some(b) = old.get("backup").and_then(Value::as_str) {
            first_backup = Some(b.to_string());
        }
        if let Some(a) = old.get("at").and_then(Value::as_str) {
            at = a.to_string();
        }
    }
    for e in &plan.entries {
        match entries.iter_mut().find(|x| x.path == e.path) {
            Some(known) => known.after = e.after.clone(),
            None => entries.push(e.clone()),
        }
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let body = json!({
        "version": 1, "app": plan.app, "file": plan.file.to_string_lossy(), "backup": first_backup, "at": at,
        "entries": entries.iter().map(Entry::to_json).collect::<Vec<_>>(),
    });
    std::fs::write(path, serde_json::to_vec_pretty(&body).unwrap_or_default())
}

/// `<file>.nekko-backup-<YYYYMMDD-HHMMSS>` beside the file, never over an older one.
fn back_up(file: &Path) -> Result<PathBuf, String> {
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
    let base = format!("{}.nekko-backup-{stamp}", file.to_string_lossy());
    let mut target = PathBuf::from(&base);
    let mut n = 1;
    while target.exists() {
        n += 1;
        target = PathBuf::from(format!("{base}-{n}"));
    }
    std::fs::copy(file, &target)
        .map_err(|e| format!("Nekko could not make a backup of {}: {e}; nothing was written.", file.display()))?;
    Ok(target)
}

/// Writes next to the file and renames over it, so a crash never leaves half a config.
fn write_atomic(file: &Path, text: &str, exists: bool) -> std::io::Result<()> {
    let tmp = PathBuf::from(format!("{}.nekko-tmp", file.to_string_lossy()));
    let result = (|| {
        std::fs::write(&tmp, text)?;
        if exists {
            std::fs::set_permissions(&tmp, std::fs::metadata(file)?.permissions())?;
        } else {
            // A new config may hold a key: owner only.
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))?;
            }
        }
        std::fs::rename(&tmp, file)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

/// Where the app's config is, whether Nekko has changes in it to undo, and the
/// app's own facts, for the UI. A file that does not parse is reported, not hidden.
pub fn status(adapter: &dyn Adapter, env: &Env, journal_dir: &Path) -> Value {
    let configured = adapter.config_path(env);
    let mut out = json!({
        "app": adapter.id(), "label": adapter.label(), "file": configured.to_string_lossy(),
        "exists": configured.exists(), "actions": adapter.actions(),
    });
    match load(adapter, env) {
        Ok(l) => out["facts"] = adapter.facts(&l.doc.value()),
        Err(e) => out["error"] = json!(e),
    }
    let applied: Map<String, Value> = adapter
        .actions()
        .iter()
        .filter_map(|a| {
            let j = read_journal(journal_dir, adapter.id(), a)?;
            Some((a.to_string(), json!({ "at": j.at, "backup": j.backup, "file": j.file })))
        })
        .collect();
    out["applied"] = Value::Object(applied);
    out
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod apps_tests;
