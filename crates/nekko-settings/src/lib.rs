//! `settings.json`, owned by the engine daemon.
//!
//! The daemon is the file's single writer: the UI's `settings:get`,
//! `settings:update` and `settings:reset` land here, and the TS host sends its
//! own writes here too instead of touching the file. This is a port of the TS
//! host's `store.ts` (`getSettings`, `saveSettings`, `resetSettings`) down to
//! JavaScript's object spread, property order and `JSON.stringify` output, so
//! the file and every value handed back are byte for byte what the TS store
//! produced. `tests/golden.rs` holds it to a frozen record of the deleted TS
//! functions; packages/shared's `engine-data.golden.test.ts` keeps the accents
//! in the embedded defaults current.
//!
//! One thing differs from the TS store: the [`SECRETS`] (API keys and tokens)
//! live in the OS keystore when there is one, and settings.json leaves them
//! out (decision 0046). Every value handed back still carries them.
//!
//! Profiles (spec/platform/profiles.md) split the file in two: the
//! [`MACHINE_KEYS`] stay in `<data>/settings.json` and every other key goes to
//! `profiles/<id>/settings.json`. [`SettingsStore::split`] keeps one view over
//! both, reads merge them and a save writes each key to the file that owns
//! it, each file with its own keystore. Pointed at one folder twice it is the
//! flat store, byte for byte. Every profile's store shares one
//! [`MachineSettings`] ([`SettingsStore::over`]), so the machine's keys have
//! one copy and one lock.

use nekko_vault::Vault;
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, Weak};

/// What the TS host starts from: `defaultSettings()`, `DEFAULT_ACCENT` and
/// `LEGACY_ACCENTS`, written by the TS golden test.
const DEFAULTS: &str = include_str!("defaults.json");

struct Defaults {
    settings: Map<String, Value>,
    accent: String,
    legacy_accents: Vec<String>,
}

fn embedded() -> &'static Defaults {
    static D: OnceLock<Defaults> = OnceLock::new();
    D.get_or_init(|| {
        let v: Value = serde_json::from_str(DEFAULTS).unwrap_or(Value::Null);
        Defaults {
            settings: v.get("defaults").and_then(Value::as_object).cloned().unwrap_or_default(),
            accent: v.get("defaultAccent").and_then(Value::as_str).unwrap_or_default().to_string(),
            legacy_accents: v
                .get("legacyAccents")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
                .unwrap_or_default(),
        }
    })
}

/// `defaultSettings()`: the settings of a new install.
pub fn defaults() -> Map<String, Value> {
    embedded().settings.clone()
}

fn default_of(key: &str) -> Value {
    embedded().settings.get(key).cloned().unwrap_or(Value::Null)
}

/// The settings a file's text yields, as `getSettings` reads it: the
/// defaults with the file's keys spread over them, array fields normalized,
/// retired keys dropped and a legacy accent migrated. Anything `getSettings`
/// would throw on (bad JSON, an accent that is not a string) yields the
/// defaults, as its `catch` does.
pub fn from_text(text: &str) -> Map<String, Value> {
    parse(text).unwrap_or_else(defaults)
}

fn parse(text: &str) -> Option<Map<String, Value>> {
    let parsed: Value = serde_json::from_str(text).ok()?;
    normalize(&parsed)
}

/// What `getSettings` makes of a parsed file: see [`from_text`].
fn normalize(parsed: &Value) -> Option<Map<String, Value>> {
    let mut s = defaults();
    nekko_js::spread_into(&mut s, parsed);
    let not_array = |s: &Map<String, Value>, k: &str| !s.get(k).is_some_and(Value::is_array);
    for key in ["providers", "workspaces", "connectors", "favoriteModels", "mcpServers"] {
        if not_array(&s, key) {
            s.insert(key.into(), Value::Array(Vec::new()));
        }
    }
    if not_array(&s, "guardrails") || s.get("guardrails").and_then(Value::as_array).is_some_and(Vec::is_empty) {
        s.insert("guardrails".into(), default_of("guardrails"));
    }
    if not_array(&s, "prompts") {
        s.insert("prompts".into(), default_of("prompts"));
    }
    // Work modes are retired: a saved mode's or the defaults' mode is dropped (a chat's becomes skills).
    nekko_js::work_modes::migrate_settings(&mut s);
    // Settings that no longer exist: a saved value must not linger in the file.
    for retired in ["maxSteps", "maxOutputTokens", "promptCaching", "trayFarewellEnabled", "terminal"] {
        s.shift_remove(retired);
    }
    // `settings.accent && LEGACY_ACCENTS.includes(settings.accent.toLowerCase())`:
    // any truthy accent that is not a string has no toLowerCase, so it throws.
    if nekko_js::truthy(s.get("accent")) {
        let accent = s.get("accent").and_then(Value::as_str)?;
        let d = embedded();
        if d.legacy_accents.iter().any(|l| *l == accent.to_lowercase()) {
            s.insert("accent".into(), Value::String(d.accent.clone()));
        }
    }
    if s.contains_key("autoResumeOnInternetRestore") {
        s.insert(
            "autoResumeOnInternetRestore".into(),
            json!(s.get("autoResumeOnInternetRestore") == Some(&Value::Bool(true))),
        );
    }
    Some(s)
}

/// A thrown TypeError, worded as V8 words it.
fn read_prop_error(base: &Value, prop: &str) -> String {
    let what = if base.is_null() { "null" } else { "undefined" };
    format!("Cannot read properties of {what} (reading '{prop}')")
}

/// `folderPathKey`: a folder path's comparable form. No trailing separator
/// (except a drive root's), one separator kind and case-folded where the
/// filesystem ignores case (a Windows drive path or a UNC share).
pub fn folder_path_key(p: &str) -> String {
    let raw = nekko_js::trim(p);
    let b = raw.as_bytes();
    let drive = b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':';
    let windows = (drive && (b.len() == 2 || b[2] == b'\\' || b[2] == b'/')) || raw.starts_with("\\\\");
    let sep = |c: char| c == '\\' || c == '/';
    let trimmed = if windows && drive && raw[2..].chars().all(sep) {
        format!("{}\\", &raw[..2])
    } else {
        strip_trailing_separators(raw).to_string()
    };
    if windows { trimmed.replace('/', "\\").to_lowercase() } else { trimmed }
}

/// `raw.replace(/(?<=.)[\\/]+$/, '')`: the leftmost start inside the trailing
/// run of separators that has a character before it other than a line
/// terminator (`.` does not match those).
fn strip_trailing_separators(raw: &str) -> &str {
    let run_start = raw.trim_end_matches(['\\', '/']).len();
    if run_start == raw.len() {
        return raw;
    }
    // Separators are one byte, so every index in the run is a char boundary.
    for start in run_start..raw.len() {
        if let Some(prev) = raw[..start].chars().next_back()
            && !nekko_js::is_line_terminator(prev)
        {
            return &raw[..start];
        }
    }
    raw
}

/// `uniqueFolders(folders).folders`, with its throws: one entry per folder
/// path, later duplicates dropped, order otherwise kept. A value that is not
/// iterable, an entry that is null or has no string `path`, are errors, as
/// they are in JavaScript.
pub fn unique_folders(folders: &Value) -> Result<Vec<Value>, String> {
    let items: Vec<Value> = match folders {
        Value::Array(a) => a.clone(),
        // `for…of` over a string yields its characters, whose `path` is undefined.
        Value::String(s) => s.chars().map(|c| Value::String(c.to_string())).collect(),
        Value::Object(_) => return Err("folders is not iterable".into()),
        other => return Err(format!("folders is not iterable (cannot read property {})", nekko_js::display(other))),
    };
    let mut seen: Vec<(String, Value)> = Vec::new();
    let mut out = Vec::new();
    for f in items {
        if f.is_null() {
            return Err(read_prop_error(&f, "path"));
        }
        let path = match f.get("path") {
            Some(Value::String(p)) => p.clone(),
            _ => return Err("f.path.trim is not a function".into()),
        };
        let key = folder_path_key(&path);
        let kept = seen.iter().find(|(k, _)| *k == key).map(|(_, id)| id.clone());
        if nekko_js::truthy(kept.as_ref()) {
            continue;
        }
        let id = f.get("id").cloned().unwrap_or(Value::Null);
        match seen.iter_mut().find(|(k, _)| *k == key) {
            Some(slot) => slot.1 = id,
            None => seen.push((key, id)),
        }
        out.push(f);
    }
    Ok(out)
}

/// Profile-owned records written only by the daemon's project service.
pub const DEPENDENCY_PROJECTS: &str = "dependencyProjects";

/// The unambiguous saved path for an id. A changed path or duplicate id cannot
/// inherit a project's membership through a generic workspace edit.
pub fn saved_workspace_path<'a>(settings: &'a Map<String, Value>, id: &str) -> Option<&'a str> {
    if id.is_empty() {
        return None;
    }
    let mut matches = settings.get("workspaces")?.as_array()?.iter().filter(|w| w["id"].as_str() == Some(id));
    let folder = matches.next()?;
    if matches.next().is_some() {
        return None;
    }
    folder["path"].as_str().filter(|p| std::path::Path::new(p).is_absolute())
}

/// `{ ...current, ...patch }` with `patch.workspaces` de-duplicated, or the
/// error `saveSettings` throws (before anything is cached or written).
pub fn merge(current: &Map<String, Value>, patch: &Value) -> Result<Map<String, Value>, String> {
    if patch.get(DEPENDENCY_PROJECTS).is_some() {
        return Err("Repository projects are managed in Settings > Git > Repository projects.".into());
    }
    let mut next = current.clone();
    nekko_js::spread_into(&mut next, patch);
    if patch.is_null() {
        return Err(read_prop_error(patch, "workspaces"));
    }
    if let Some(ws) = patch.as_object().and_then(|p| p.get("workspaces"))
        && nekko_js::truthy(Some(ws))
    {
        next.insert("workspaces".into(), Value::Array(unique_folders(ws)?));
    }
    // Merge Mode changes under this store's write lock. Independent windows
    // send only changed fields, so an old renderer cannot erase another choice.
    if let Some(fields) = patch.get("defaultSessionOptions").and_then(Value::as_object) {
        let mut defaults = if patch.get("defaultSavedModeId").is_some() {
            Map::new()
        } else {
            current.get("defaultSessionOptions").and_then(Value::as_object).cloned().unwrap_or_default()
        };
        for (key, value) in fields {
            if key == "effort" && value.is_null() {
                // "Use the app default" must also override a starred mode's effort.
                let effort =
                    next.get("effort").filter(|v| !v.is_null()).cloned().unwrap_or(Value::String("normal".into()));
                defaults.insert(key.clone(), effort);
            } else if value.is_null() {
                defaults.shift_remove(key);
            } else {
                defaults.insert(key.clone(), value.clone());
            }
        }
        next.insert("defaultSessionOptions".into(), Value::Object(defaults));
    }
    // An explicit new starred mode replaces the last-used bundle.
    if patch.get("defaultSavedModeId").is_some() && !patch["defaultSessionOptions"].is_object() {
        next.shift_remove("defaultSessionOptions");
    }
    for (setting, field) in
        [("effort", "effort"), ("defaultChatMode", "mode"), ("defaultExecutionMode", "executionMode")]
    {
        if let Some(value) = patch.get(setting)
            && let Some(defaults) = next.get_mut("defaultSessionOptions").and_then(Value::as_object_mut)
        {
            defaults.insert(field.into(), value.clone());
            if field == "executionMode" {
                defaults.insert("gitIsolation".into(), Value::Bool(value.as_str() == Some("worktree")));
            }
        }
    }
    if next.contains_key("autoResumeOnInternetRestore") {
        next.insert(
            "autoResumeOnInternetRestore".into(),
            json!(next.get("autoResumeOnInternetRestore") == Some(&Value::Bool(true))),
        );
    }
    Ok(next)
}

/// The secrets in the settings (`SECRET_FIELDS` in packages/shared's
/// settings.ts, which a backup leaves out), as (list, id field, secret field): a list's
/// entries are told apart by their id (a connector by its kind). An empty
/// list name means the top level, an empty id field an object (`a.b` is the
/// object `b` inside `a`).
pub const SECRETS: &[(&str, &str, &str)] = &[
    ("providers", "id", "apiKey"),
    ("connectors", "kind", "token"),
    ("mcpServers", "id", "token"),
    ("", "", "hfToken"),
    ("", "", "typesafeApiKey"),
    ("engine", "", "apiKey"),
    ("apiServer", "", "token"),
    ("apiTokens", "id", "token"),
    ("messaging.telegram", "", "botToken"),
];

/// The top-level settings that belong to this computer rather than to a
/// profile (spec/platform/profiles.md, "On disk"): they stay in
/// `<data>/settings.json` while every other key, known or not, moves to
/// `profiles/<id>/settings.json`. `MACHINE_SETTINGS_KEYS` in
/// packages/shared/src/settings.ts is the same list; a test checks they match.
pub const MACHINE_KEYS: &[&str] = &[
    // The engine, Model Server and the hardware they run on.
    "engine",
    "engineBinPath",
    "hfToken",
    "decisionModelDirs",
    "monitors",
    "lowMemoryAction",
    "lowMemoryCloseApps",
    "voice",
    "installForFiles",
    "simulatorAutoShutdownMinutes",
    "simulatorLimit",
    "buildAutoStopMinutes",
    "defaultShellPath",
    // The network switch, the API server, reports and this computer as other devices see it.
    "connections",
    "apiServer",
    "apiTokens",
    "telemetry",
    "machineName",
    "machineIcon",
    "phoneChanges",
    "quitFromPhone",
    "manageServiceFromPhone",
    "keepAwakeWhileAgentsRun",
    "automationIdleMinutes",
    // Updates.
    "updates",
    "autoUpdate",
    "autoUpdatePrompted",
    // The desktop's window, tray and the wall every profile shares.
    "desktopCloseBehavior",
    "trayCloseHintSeen",
    "commandWall",
    // Setup, developer switches and the profile registry.
    "onboarding",
    "userEmail",
    "userEmailPending",
    "experimental",
    "developer",
    "profiles",
    "activeProfileId",
];

/// Whether a top-level settings key lives in the machine's file.
pub fn is_machine_key(key: &str) -> bool {
    MACHINE_KEYS.contains(&key)
}

/// The settings split by file: (the [`MACHINE_KEYS`], everything else), each
/// in the order it had.
pub fn split_keys(s: &Map<String, Value>) -> (Map<String, Value>, Map<String, Value>) {
    let mut machine = Map::new();
    let mut profile = Map::new();
    for (k, v) in s {
        let to = if is_machine_key(k) { &mut machine } else { &mut profile };
        to.insert(k.clone(), v.clone());
    }
    (machine, profile)
}

/// The top-level settings key a [`SECRETS`] entry sits under.
fn top_key<'a>(list: &'a str, field: &'a str) -> &'a str {
    if list.is_empty() { field } else { list.split('.').next().unwrap_or(list) }
}

/// Call `f(name, holder, field)` for every place a secret can sit, named for
/// the keystore (`providers.<id>.apiKey`, `hfToken`), whose top-level key
/// `owns` accepts.
fn each_secret(
    s: &mut Map<String, Value>,
    owns: impl Fn(&str) -> bool,
    mut f: impl FnMut(String, &mut Map<String, Value>, &str),
) {
    for &(list, id, field) in SECRETS {
        if !owns(top_key(list, field)) {
            continue;
        }
        if list.is_empty() {
            f(field.to_string(), s, field);
        } else if id.is_empty() {
            let mut keys = list.split('.');
            let top = keys.next().and_then(|k| s.get_mut(k));
            if let Some(o) = keys.fold(top, |o, k| o?.get_mut(k)).and_then(Value::as_object_mut) {
                f(format!("{list}.{field}"), o, field);
            }
        } else {
            for o in
                s.get_mut(list).and_then(Value::as_array_mut).into_iter().flatten().filter_map(Value::as_object_mut)
            {
                if let Some(key) = o.get(id).and_then(Value::as_str).filter(|k| !k.is_empty()) {
                    f(format!("{list}.{key}.{field}"), o, field);
                }
            }
        }
    }
}

/// One settings file of a store, and the keystore its secrets go to.
struct SettingsFile {
    path: PathBuf,
    /// The keys this file holds: `None` every key (the flat layout), `Some(true)`
    /// the [`MACHINE_KEYS`], `Some(false)` every other key.
    machine: Option<bool>,
    /// Where the secrets go; `None` keeps them in the file (0600), for a
    /// computer without a keystore.
    vault: Option<Box<dyn Vault>>,
    /// The secrets the vault holds, by name, as saved. Locked only under `cache`.
    vaulted: Mutex<HashMap<String, String>>,
}

impl SettingsFile {
    fn new(dir: PathBuf, machine: Option<bool>, vault: Option<Box<dyn Vault>>) -> Self {
        SettingsFile { path: dir.join("settings.json"), machine, vault, vaulted: Mutex::new(HashMap::new()) }
    }

    fn owns(&self, key: &str) -> bool {
        self.machine.is_none_or(|m| m == is_machine_key(key))
    }

    /// The keys of `s` this file holds, in their order.
    fn part(&self, s: &Map<String, Value>) -> Map<String, Value> {
        s.iter().filter(|(k, _)| self.owns(k)).map(|(k, v)| (k.clone(), v.clone())).collect()
    }

    fn vaulted(&self) -> std::sync::MutexGuard<'_, HashMap<String, String>> {
        self.vaulted.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Put back into `s` each of this file's secrets the file leaves out and the vault has.
    fn fill(&self, vault: &dyn Vault, vaulted: &mut HashMap<String, String>, s: &mut Map<String, Value>) {
        each_secret(
            s,
            |k| self.owns(k),
            |name, o, field| {
                if !o.contains_key(field)
                    && let Some(v) = nekko_vault::get(vault, &name)
                {
                    o.insert(field.into(), Value::String(v.clone()));
                    vaulted.insert(name, v);
                }
            },
        );
    }

    /// Save every secret in `s` to the vault (one already there as it is is
    /// left alone), forget the ones `s` no longer has, and return what
    /// the file keeps: `s` without each secret the vault read back.
    fn stash(
        &self,
        vault: &dyn Vault,
        vaulted: &mut HashMap<String, String>,
        s: &Map<String, Value>,
    ) -> Map<String, Value> {
        let mut disk = s.clone();
        let mut now: HashMap<String, String> = HashMap::new();
        each_secret(
            &mut disk,
            |k| self.owns(k),
            |name, o, field| {
                let Some(v) = o.get(field).and_then(Value::as_str).filter(|v| !v.is_empty()).map(str::to_string) else {
                    return;
                };
                match now.get(&name) {
                    // Two entries with one id: the first holds the vault item, this one stays in the file.
                    Some(first) if *first != v => return,
                    Some(_) => {}
                    None if vaulted.get(&name) == Some(&v) || nekko_vault::put(vault, &name, &v) => {
                        now.insert(name, v);
                    }
                    None => return,
                }
                o.shift_remove(field);
            },
        );
        for gone in vaulted.keys().filter(|k| !now.contains_key(*k)) {
            nekko_vault::delete(vault, gone);
        }
        *vaulted = now;
        disk
    }
}

/// The machine's settings file, shared by every profile's store over it: one
/// copy of its keys in memory and one lock, so a save through any profile
/// works on the newest machine keys and never writes back an older copy. A
/// change through one store re-reads into the others and reaches their
/// subscribers.
pub struct MachineSettings {
    file: SettingsFile,
    state: Mutex<MachineState>,
    /// The stores over this file ([`SettingsStore::over`]), told when it changes.
    stores: Mutex<Vec<Weak<SettingsStore>>>,
}

#[derive(Default)]
struct MachineState {
    /// The machine's keys, read on first use, as last saved.
    part: Option<Arc<Map<String, Value>>>,
    /// Bumped on every save, so a store knows its merged view is out of date.
    version: u64,
}

impl MachineSettings {
    /// `<dir>/settings.json`, holding the [`MACHINE_KEYS`], its secrets in `vault`.
    pub fn new(dir: impl Into<PathBuf>, vault: Option<Box<dyn Vault>>) -> Arc<Self> {
        Arc::new(MachineSettings {
            file: SettingsFile::new(dir.into(), Some(true), vault),
            state: Mutex::default(),
            stores: Mutex::default(),
        })
    }

    pub fn path(&self) -> &Path {
        &self.file.path
    }

    fn state(&self) -> std::sync::MutexGuard<'_, MachineState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The machine's keys, read (and its secrets moved to the vault) on first
    /// use. Each store's lock is taken before this one, never after.
    fn part(&self, st: &mut MachineState) -> Arc<Map<String, Value>> {
        if let Some(part) = &st.part {
            return part.clone();
        }
        let f = &self.file;
        let file = read_own(f).unwrap_or_default();
        let mut s = file.clone();
        if let Some(vault) = f.vault.as_deref().filter(|_| f.path.exists()) {
            let mut vaulted = f.vaulted();
            f.fill(vault, &mut vaulted, &mut s);
            let disk = f.stash(vault, &mut vaulted, &s);
            if disk != file {
                let _ = write_json_atomic(&f.path, &Value::Object(disk));
            }
        }
        // As a merged view holds them: the defaults under the file's keys, so
        // a save compares like with like and another store's view built on
        // these keys has every default.
        let part = Arc::new(f.part(&normalize(&Value::Object(s)).unwrap_or_else(defaults)));
        st.part = Some(part.clone());
        part
    }

    /// Tell every other store over this file that it changed.
    fn notify(&self, from: &SettingsStore) {
        let stores: Vec<Arc<SettingsStore>> = {
            let mut list = self.stores.lock().unwrap_or_else(|e| e.into_inner());
            list.retain(|w| w.strong_count() > 0);
            list.iter().filter_map(Weak::upgrade).collect()
        };
        for store in stores.iter().filter(|s| !std::ptr::eq(Arc::as_ptr(s), from)) {
            store.machine_changed();
        }
    }
}

/// A file's own keys (the others ignored), or `None` when it is missing,
/// unreadable, not JSON or not an object.
fn read_own(f: &SettingsFile) -> Option<Map<String, Value>> {
    if !f.path.exists() {
        return None;
    }
    ensure_private(&f.path);
    let bytes = std::fs::read(&f.path).ok()?;
    match serde_json::from_str::<Value>(&String::from_utf8_lossy(&bytes)).ok()? {
        Value::Object(o) => Some(o.into_iter().filter(|(k, _)| f.owns(k)).collect()),
        _ => None,
    }
}

/// What a store holds in memory: its merged view, and the machine file's
/// version it was merged with.
#[derive(Default)]
struct Cache {
    value: Option<Arc<Value>>,
    machine_version: u64,
}

/// The settings of one data directory, or of one profile over the machine's
/// settings: cached after the first read, saved on every change, with every
/// change also published to subscribers.
pub struct SettingsStore {
    /// The flat file, or the profile's in a split store.
    files: Vec<SettingsFile>,
    /// The machine's file in a split store, shared with the other profiles' stores.
    machine: Option<Arc<MachineSettings>>,
    /// Always an object; shared, so a reader that only looks need not copy it.
    cache: Mutex<Cache>,
    changed: tokio::sync::watch::Sender<Value>,
}

impl SettingsStore {
    /// A store that keeps its secrets in settings.json.
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self::with_vault(dir, None)
    }

    /// A store whose secrets live in `vault`.
    pub fn with_vault(dir: impl Into<PathBuf>, vault: Option<Box<dyn Vault>>) -> Self {
        Self::of(vec![SettingsFile::new(dir.into(), None, vault)], None)
    }

    /// One view over two files: `<machine_dir>/settings.json` holds the
    /// [`MACHINE_KEYS`], its secrets in `machine_vault`, and
    /// `<profile_dir>/settings.json` every other key, its secrets in
    /// `profile_vault`. A read merges the two; a save writes each key to its
    /// own file, and leaves a file whose keys did not change alone. A key
    /// found in the other file is ignored, and gone after that file's next
    /// save: moving a flat file's keys over is the migration's job.
    ///
    /// When both folders are the same this is [`with_vault`](Self::with_vault)
    /// with `machine_vault`, today's flat layout. Several profiles over one
    /// machine file share it through [`over`](Self::over) instead.
    pub fn split(
        machine_dir: impl Into<PathBuf>,
        machine_vault: Option<Box<dyn Vault>>,
        profile_dir: impl Into<PathBuf>,
        profile_vault: Option<Box<dyn Vault>>,
    ) -> Self {
        let (machine_dir, profile_dir) = (machine_dir.into(), profile_dir.into());
        if same_dir(&machine_dir, &profile_dir) {
            return Self::with_vault(machine_dir, machine_vault);
        }
        let machine = MachineSettings::new(machine_dir, machine_vault);
        Self::of(vec![SettingsFile::new(profile_dir, Some(false), profile_vault)], Some(machine))
    }

    /// A profile's store over `machine`, the machine file every profile's
    /// store shares: a machine key saved through one is what every other
    /// reads next, and their subscribers hear it. `profile_dir` must not be
    /// the machine's folder (that is the flat layout: [`split`](Self::split)).
    pub fn over(
        machine: Arc<MachineSettings>,
        profile_dir: impl Into<PathBuf>,
        profile_vault: Option<Box<dyn Vault>>,
    ) -> Arc<Self> {
        let store = Arc::new(Self::of(
            vec![SettingsFile::new(profile_dir.into(), Some(false), profile_vault)],
            Some(machine.clone()),
        ));
        machine.stores.lock().unwrap_or_else(|e| e.into_inner()).push(Arc::downgrade(&store));
        store
    }

    fn of(files: Vec<SettingsFile>, machine: Option<Arc<MachineSettings>>) -> Self {
        SettingsStore { files, machine, cache: Mutex::default(), changed: tokio::sync::watch::Sender::new(Value::Null) }
    }

    /// The flat settings.json, or the machine's in a split store.
    pub fn path(&self) -> &Path {
        match &self.machine {
            Some(m) => m.path(),
            None => &self.files[0].path,
        }
    }

    /// The profile's settings.json in a split store; `None` in the flat layout.
    pub fn profile_path(&self) -> Option<&Path> {
        self.machine.as_ref().map(|_| self.files[0].path.as_path())
    }

    pub fn is_split(&self) -> bool {
        self.machine.is_some()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Cache> {
        self.cache.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The settings as the files hold them now, without the keystore's
    /// secrets, and without filling (or reading) the cache: for a startup
    /// step that must not pin the settings in memory before anything else has
    /// looked. In the flat layout, [`from_text`] of the file (the defaults
    /// when there is none).
    pub fn read_files(&self) -> Map<String, Value> {
        match &self.machine {
            None => match std::fs::read(self.path()) {
                Ok(bytes) => from_text(&String::from_utf8_lossy(&bytes)),
                Err(_) => defaults(),
            },
            Some(machine) => {
                let mut merged = read_own(&machine.file).unwrap_or_default();
                nekko_js::spread_into(&mut merged, &Value::Object(read_own(&self.files[0]).unwrap_or_default()));
                normalize(&Value::Object(merged)).unwrap_or_else(defaults)
            }
        }
    }

    /// The secret kept in the keystore as `name` (`messaging.telegram.botToken`),
    /// for a reader of [`read_files`](Self::read_files): like it, this leaves
    /// the cache and the files alone. `None` when it is still in the file, or
    /// there is no keystore.
    pub fn kept_secret(&self, name: &str) -> Option<String> {
        let file = std::iter::once(&self.files[0])
            .chain(self.machine.as_ref().map(|m| &m.file))
            .find(|f| f.owns(name.split('.').next().unwrap_or(name)))?;
        nekko_vault::get(file.vault.as_deref()?, name)
    }

    fn load(&self) -> Map<String, Value> {
        let flat = &self.files[0];
        if !flat.path.exists() {
            return defaults();
        }
        ensure_private(&flat.path);
        let file = match std::fs::read(&flat.path) {
            Ok(bytes) => from_text(&String::from_utf8_lossy(&bytes)),
            Err(_) => return defaults(),
        };
        let Some(vault) = flat.vault.as_deref() else { return file };
        // Secrets the file leaves out come back from the vault.
        let mut s = file.clone();
        let mut vaulted = flat.vaulted();
        flat.fill(vault, &mut vaulted, &mut s);
        // Secrets the file still holds (an older build's, or a save the vault
        // refused) move to the vault, and leave the file once read back.
        let disk = flat.stash(vault, &mut vaulted, &s);
        if disk != file {
            let _ = write_json_atomic(&flat.path, &Value::Object(disk));
        }
        s
    }

    /// [`load`](Self::load) of the profile's file over the machine's keys:
    /// its vault fills in and takes over its secrets, as the flat store does.
    fn load_split(&self, machine: &Map<String, Value>) -> Map<String, Value> {
        let f = &self.files[0];
        let own = read_own(f);
        let present = own.is_some() || f.path.exists();
        let mut merged = machine.clone();
        nekko_js::spread_into(&mut merged, &Value::Object(own.unwrap_or_default()));
        let file = normalize(&Value::Object(merged)).unwrap_or_else(defaults);
        let mut s = file.clone();
        if let Some(vault) = f.vault.as_deref().filter(|_| present) {
            let mut vaulted = f.vaulted();
            f.fill(vault, &mut vaulted, &mut s);
            let disk = f.stash(vault, &mut vaulted, &f.part(&s));
            if disk != f.part(&file) {
                let _ = write_json_atomic(&f.path, &Value::Object(disk));
            }
        }
        s
    }

    /// The merged view, read on first use; in a split store brought up to the
    /// machine file's newest keys (with `st`, the machine's lock, held).
    fn current_with(&self, cache: &mut Cache, st: Option<&mut MachineState>) -> Arc<Value> {
        let (Some(machine), Some(st)) = (&self.machine, st) else {
            return cache.value.get_or_insert_with(|| Arc::new(Value::Object(self.load()))).clone();
        };
        let part = machine.part(st);
        match &cache.value {
            None => cache.value = Some(Arc::new(Value::Object(self.load_split(&part)))),
            Some(old) if cache.machine_version != st.version => {
                // The machine's keys as saved now, then this profile's own.
                let mut view = (*part).clone();
                for (k, v) in old.as_object().into_iter().flatten().filter(|(k, _)| self.files[0].owns(k)) {
                    view.insert(k.clone(), v.clone());
                }
                cache.value = Some(Arc::new(Value::Object(view)));
            }
            Some(_) => {}
        }
        cache.machine_version = st.version;
        cache.value.clone().unwrap_or_default()
    }

    fn current(&self, cache: &mut Cache) -> Arc<Value> {
        match &self.machine {
            Some(machine) => self.current_with(cache, Some(&mut machine.state())),
            None => self.current_with(cache, None),
        }
    }

    /// `getSettings()`.
    pub fn get(&self) -> Value {
        (*self.shared()).clone()
    }

    /// [`get`](Self::get) without the copy, for a reader that only looks.
    pub fn shared(&self) -> Arc<Value> {
        let mut cache = self.lock();
        self.current(&mut cache)
    }

    /// `saveSettings(patch)`: the new settings, or what it would throw.
    pub fn update(&self, patch: &Value) -> Result<Value, String> {
        self.update_checked(patch, None)
    }

    /// Run `f` on the newest view with this store's lock and, in a split
    /// store, the machine file's held, so nothing another profile saves in
    /// between is lost; then tell the other stores when the machine's keys
    /// changed.
    fn change<T>(
        &self,
        f: impl FnOnce(&Self, &mut Cache, Option<&mut MachineState>, Arc<Value>) -> Result<(T, bool), String>,
    ) -> Result<T, String> {
        let (out, machine_changed) = {
            let mut cache = self.lock();
            match &self.machine {
                Some(machine) => {
                    let mut st = machine.state();
                    let now = self.current_with(&mut cache, Some(&mut st));
                    f(self, &mut cache, Some(&mut st), now)?
                }
                None => {
                    let now = self.current_with(&mut cache, None);
                    f(self, &mut cache, None, now)?
                }
            }
        };
        if machine_changed && let Some(machine) = &self.machine {
            machine.notify(self);
        }
        Ok(out)
    }

    pub fn update_phone_allocation(&self, patch: &Value) -> Result<Value, String> {
        self.change(|me, cache, st, current| {
            if current["experimental"]["fleet"] != true {
                return Err("Fleet is turned off on this computer.".into());
            }
            let next = merge(current.as_object().unwrap_or(&Map::new()), patch)?;
            me.commit_with(cache, st, next, Write::Changed)
        })
    }

    /// The prompt editor can reject a stale replacement after another window or sync added entries.
    pub fn update_checked(&self, patch: &Value, expected_prompts: Option<&Vec<Value>>) -> Result<Value, String> {
        self.change(|me, cache, st, current| {
            if let Some(expected) = expected_prompts {
                let matches = match current.get("prompts") {
                    None => expected.is_empty(),
                    Some(Value::Array(existing)) => existing == expected,
                    _ => false,
                };
                if !matches {
                    return Err("Saved prompts changed. Try saving again.".into());
                }
            }
            let next = merge(current.as_object().unwrap_or(&Map::new()), patch)?;
            me.commit_with(cache, st, next, Write::Changed)
        })
    }

    /// Update just the saved prompt list under the settings lock. A refusal or
    /// identical list leaves the file alone.
    pub fn edit_prompts(&self, f: impl FnOnce(&mut Vec<Value>) -> bool) -> Result<bool, String> {
        self.edit_list("prompts", Vec::new(), f)
    }

    /// Set one key to `next` (None clears it) only while it still holds
    /// `expected` (None: unset or null), through the same merge a save uses.
    /// False, and the file left alone, when it changed since it was read.
    pub fn compare_set_key(&self, key: &str, expected: Option<&Value>, next: Option<&Value>) -> Result<bool, String> {
        self.change(|me, cache, st, current| {
            if current.get(key).filter(|v| !v.is_null()) != expected {
                return Ok((false, false));
            }
            let mut patch = Map::new();
            patch.insert(key.into(), next.cloned().unwrap_or(Value::Null));
            let next = merge(current.as_object().unwrap_or(&Map::new()), &Value::Object(patch))?;
            let (_, machine_changed) = me.commit_with(cache, st, next, Write::Changed)?;
            Ok((true, machine_changed))
        })
    }

    /// Update one list setting under the settings lock; `unset` is what the
    /// list holds while the key is absent or null (saved modes start as the starters).
    pub fn edit_list(
        &self,
        key: &str,
        unset: Vec<Value>,
        f: impl FnOnce(&mut Vec<Value>) -> bool,
    ) -> Result<bool, String> {
        self.change(|me, cache, st, current| {
            let mut list = match current.get(key) {
                None | Some(Value::Null) => unset,
                Some(Value::Array(list)) => list.clone(),
                Some(_) => return Ok((false, false)),
            };
            if !f(&mut list) {
                return Ok((false, false));
            }
            let mut next = current.as_object().cloned().unwrap_or_default();
            next.insert(key.into(), Value::Array(list));
            let (_, machine_changed) = me.commit_with(cache, st, next, Write::Changed)?;
            Ok((true, machine_changed))
        })
    }

    /// Validate against the same saved-folder and project snapshot we append to.
    /// Not a channel: only the daemon's project service supplies this validator.
    pub fn append_dependency_project(
        &self,
        validate: impl FnOnce(&Map<String, Value>) -> Result<Value, String>,
    ) -> Result<Value, String> {
        self.change(|me, cache, st, current| {
            let mut next = current.as_object().cloned().unwrap_or_default();
            let project = validate(&next)?;
            let records = next.entry(DEPENDENCY_PROJECTS).or_insert_with(|| Value::Array(Vec::new()));
            let records = records.as_array_mut().ok_or("Saved repository projects could not be read.")?;
            records.push(project.clone());
            // A failed settings write must not enable a project in memory.
            let result = me.commit_with(cache, st, next, Write::Changed);
            if result.is_err() {
                cache.value = Some(current);
            }
            let (_, machine_changed) = result?;
            Ok((project, machine_changed))
        })
    }

    /// `resetSettings()`. The vault's secrets go too. In a split store only
    /// this profile's settings and secrets go back to the defaults: the
    /// machine's file (this computer's settings, the profile list, the
    /// switches) is every profile's, and resets only with
    /// [`reset_all`](Self::reset_all).
    pub fn reset(&self) -> Result<Value, String> {
        self.change(|me, cache, st, current| {
            let (mut next, write) = match &me.machine {
                Some(machine) => {
                    // The machine's keys as they are, then the profile's defaults.
                    let mut next = machine.file.part(current.as_object().unwrap_or(&Map::new()));
                    next.extend(me.files[0].part(&defaults()));
                    (next, Write::Profile)
                }
                None => (defaults(), Write::All),
            };
            // Projects are user data, not preferences. Revoked folders lose
            // membership at commit, but a settings reset cannot delete a project.
            if let Some(projects) = current.get(DEPENDENCY_PROJECTS) {
                next.insert(DEPENDENCY_PROJECTS.into(), projects.clone());
            }
            me.commit_with(cache, st, next, write)
        })
    }

    /// `resetSettings()` of everything: in a split store the machine's file
    /// and its secrets too, which every other profile's store then reads.
    pub fn reset_all(&self) -> Result<Value, String> {
        self.change(|me, cache, st, _| me.commit_with(cache, st, defaults(), Write::All))
    }

    /// Cache, then write, as the TS store does (a failed write leaves the new
    /// value cached and reports the error). The flat file is written every
    /// time; a split store writes a file only when its keys changed, or as
    /// `write` says. Answers the new settings and whether the machine's keys
    /// changed.
    fn commit_with(
        &self,
        cache: &mut Cache,
        st: Option<&mut MachineState>,
        mut next: Map<String, Value>,
        write: Write,
    ) -> Result<(Value, bool), String> {
        let before = cache.value.clone();
        let before = before.as_deref().and_then(Value::as_object);
        if let Some(before) = before
            && before.get("workspaces") != next.get("workspaces")
            && let Some(mut projects) = next.get(DEPENDENCY_PROJECTS).and_then(Value::as_array).cloned()
        {
            for project in &mut projects {
                if let Some(ids) = project.get_mut("workspaceIds").and_then(Value::as_array_mut) {
                    ids.retain(|id| {
                        id.as_str().is_some_and(|id| {
                            saved_workspace_path(before, id)
                                .is_some_and(|path| saved_workspace_path(&next, id) == Some(path))
                        })
                    });
                }
            }
            next.insert(DEPENDENCY_PROJECTS.into(), Value::Array(projects));
        }
        let mut writes = Vec::new();
        let mut machine_changed = false;
        if let (Some(machine), Some(st)) = (&self.machine, st) {
            let f = &machine.file;
            let mine = f.part(&next);
            let now = machine.part(st);
            if write == Write::All || *now != mine {
                let disk = match f.vault.as_deref() {
                    Some(vault) => f.stash(vault, &mut f.vaulted(), &mine),
                    None => mine.clone(),
                };
                writes.push((f.path.clone(), Value::Object(disk)));
                st.part = Some(Arc::new(mine));
                st.version += 1;
                machine_changed = true;
            }
            cache.machine_version = st.version;
        }
        for f in &self.files {
            let mine = f.part(&next);
            if f.machine.is_some() && write == Write::Changed && before.is_some_and(|b| f.part(b) == mine) {
                continue;
            }
            let disk = match f.vault.as_deref() {
                Some(vault) => f.stash(vault, &mut f.vaulted(), &mine),
                None => mine,
            };
            writes.push((f.path.clone(), Value::Object(disk)));
        }
        let value = Value::Object(next);
        cache.value = Some(Arc::new(value.clone()));
        let mut failed = None;
        for (path, disk) in writes {
            if let Err(e) = write_json_atomic(&path, &disk) {
                failed.get_or_insert(e.to_string());
            }
        }
        if let Some(e) = failed {
            return Err(e);
        }
        self.changed.send_replace(value.clone());
        Ok((value, machine_changed))
    }

    /// The machine's file changed through another profile's store: take its
    /// keys now and tell this store's subscribers. A store nobody has read yet
    /// waits for its first read.
    fn machine_changed(&self) {
        let mut cache = self.lock();
        if cache.value.is_none() {
            return;
        }
        let now = self.current(&mut cache);
        self.changed.send_replace((*now).clone());
    }

    /// Every saved change from now on. The receiver starts at the current
    /// settings, so a reader that applies them at once (`connections`,
    /// `telemetry`) never sees `null` before the first save.
    pub fn subscribe(&self) -> tokio::sync::watch::Receiver<Value> {
        let mut cache = self.lock();
        if self.changed.borrow().is_null() {
            let now = self.current(&mut cache);
            self.changed.send_replace((*now).clone());
        }
        self.changed.subscribe()
    }
}

/// Which files a save writes.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Write {
    /// Those whose keys changed (the flat file always).
    Changed,
    /// The profile's file (and the machine's if its keys changed).
    Profile,
    /// Every file, whatever changed.
    All,
}

#[cfg(unix)]
fn ensure_private(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
fn ensure_private(_path: &Path) {}

/// Whether two folders are one: the same path, or the same folder once both resolve.
fn same_dir(a: &Path, b: &Path) -> bool {
    a == b || matches!((std::fs::canonicalize(a), std::fs::canonicalize(b)), (Ok(x), Ok(y)) if x == y)
}

/// `writeJsonAtomic`: `JSON.stringify(value, null, 2)` to a private temp file
/// beside the target, flushed to disk, then renamed over it.
pub fn write_json_atomic(path: &Path, value: &Value) -> std::io::Result<()> {
    let text = nekko_js::stringify_pretty(value, "  ");
    nekko_js::fs::atomic_write(path, text.as_bytes(), nekko_js::fs::AtomicWrite::PRIVATE)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_settings_file_with_work_modes_loads_without_them() {
        let text = json!({
            "savedModes": [{ "id": "o", "name": "Default \"optimized\"", "icon": "bolt", "options": { "mode": "guardrails", "workMode": "better-review" } }],
            "defaultSessionOptions": { "workMode": "design", "effort": "low" }
        })
        .to_string();
        let s = from_text(&text);
        // Dropped, not converted: Default "optimized" gains no skills.
        assert_eq!(s["savedModes"][0]["options"], json!({ "mode": "guardrails" }));
        assert_eq!(s["defaultSessionOptions"], json!({ "effort": "low" }));
        // Loading what was loaded changes nothing.
        let again = from_text(&Value::Object(s.clone()).to_string());
        assert_eq!(again, s);
    }

    #[test]
    fn retired_settings_are_dropped_on_load() {
        let s = from_text(
            r#"{"promptCaching":false,"maxOutputTokens":512,"trayFarewellEnabled":false,"terminal":{"renderer":"ghostty"},"defaultShellPath":"/bin/zsh"}"#,
        );
        for gone in ["promptCaching", "maxOutputTokens", "trayFarewellEnabled", "terminal"] {
            assert!(!s.contains_key(gone), "{gone} is still there");
        }
        assert_eq!(s["defaultShellPath"], "/bin/zsh");
    }

    #[test]
    fn folder_keys_match_the_ts_rules() {
        assert_eq!(folder_path_key("C:\\code\\"), "c:\\code");
        assert_eq!(folder_path_key("c:/code"), "c:\\code");
        assert_eq!(folder_path_key("D:"), "d:\\");
        assert_eq!(folder_path_key("d:\\\\"), "d:\\");
        assert_eq!(folder_path_key("/home/A/"), "/home/A");
        assert_eq!(folder_path_key("///"), "/");
        assert_eq!(folder_path_key("/"), "/");
        assert_eq!(folder_path_key("x\n//"), "x\n/");
        assert_eq!(folder_path_key("x\n/"), "x\n/");
    }

    #[test]
    fn machine_keys_match_the_shared_list() {
        let ts = include_str!("../../../packages/shared/src/settings.ts").replace("\r\n", "\n");
        let list = ts
            .split("export const MACHINE_SETTINGS_KEYS = [")
            .nth(1)
            .and_then(|rest| rest.split("] as const").next())
            .expect("MACHINE_SETTINGS_KEYS in settings.ts");
        let named: Vec<&str> = list.split('\'').skip(1).step_by(2).collect();
        assert_eq!(named, MACHINE_KEYS, "MACHINE_SETTINGS_KEYS (settings.ts) and MACHINE_KEYS differ");
    }

    #[test]
    fn secrets_match_the_shared_list() {
        let ts = include_str!("../../../packages/shared/src/settings.ts").replace("\r\n", "\n");
        let list = ts
            .split("export const SECRET_FIELDS")
            .nth(1)
            .and_then(|rest| rest.split("= [").nth(1))
            .and_then(|rest| rest.split("];").next())
            .expect("SECRET_FIELDS in settings.ts");
        let named: Vec<&str> = list.split('\'').skip(1).step_by(2).collect();
        let ours: Vec<&str> = SECRETS.iter().flat_map(|(l, id, f)| [*l, *id, *f]).collect();
        assert_eq!(named, ours, "SECRET_FIELDS (settings.ts) and SECRETS differ");
    }

    #[test]
    fn each_secret_sits_in_the_file_its_key_names() {
        let machine: Vec<&str> = SECRETS.iter().map(|(l, _, f)| top_key(l, f)).filter(|k| is_machine_key(k)).collect();
        // The Model Server's key, the API server's tokens (its own and those minted per profile) and the
        // model-download token are this computer's;
        // model accounts, connectors, MCP servers and messaging channels are the profile's.
        assert_eq!(machine, ["hfToken", "engine", "apiServer", "apiTokens"]);
        let (m, p) = split_keys(&defaults());
        assert!(m.keys().all(|k| is_machine_key(k)) && p.keys().all(|k| !is_machine_key(k)));
        assert_eq!(m.len() + p.len(), defaults().len());
    }

    #[test]
    fn a_store_round_trips_through_its_file() {
        let dir = std::env::temp_dir().join(format!("nekko-settings-{}", nekko_js::uuid()));
        let store = SettingsStore::new(&dir);
        let rx = store.subscribe();
        assert_eq!(store.get()["theme"], "system");
        store.update(&json!({ "theme": "dark" })).unwrap();
        assert_eq!(rx.borrow()["theme"], "dark");
        assert!(store.update(&Value::Null).is_err());
        assert_eq!(SettingsStore::new(&dir).get()["theme"], "dark");
        store.reset().unwrap();
        assert_eq!(SettingsStore::new(&dir).get()["theme"], "system");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_new_subscriber_starts_at_the_saved_settings() {
        let dir = std::env::temp_dir().join(format!("nekko-settings-{}", nekko_js::uuid()));
        SettingsStore::new(&dir).update(&json!({ "connections": { "allOff": true } })).unwrap();
        // A fresh process: nothing saved yet in it.
        let store = SettingsStore::new(&dir);
        let mut rx = store.subscribe();
        assert_eq!(rx.borrow_and_update()["connections"]["allOff"], true);
        assert!(!rx.has_changed().unwrap(), "starting at the saved value is not a change");
        store.update(&json!({ "theme": "dark" })).unwrap();
        assert!(rx.has_changed().unwrap());
        assert_eq!(store.subscribe().borrow()["theme"], "dark");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod chat_defaults_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn clearing_effort_uses_app_default_even_with_a_starred_mode() {
        let current = json!({ "effort": "low", "defaultSavedModeId": "custom",
            "defaultSessionOptions": { "effort": "max", "memory": "off" } });
        let next =
            merge(current.as_object().unwrap(), &json!({ "defaultSessionOptions": { "effort": null } })).unwrap();
        assert_eq!(next["defaultSessionOptions"], json!({ "effort": "low", "memory": "off" }));
    }

    #[test]
    fn unstar_clears_overrides_and_new_manual_choices_merge_afterwards() {
        let current = json!({ "defaultSavedModeId": "fusion", "defaultSessionOptions": { "memory": "off" } });
        let next = merge(current.as_object().unwrap(), &json!({ "defaultSavedModeId": null })).unwrap();
        assert!(next.get("defaultSessionOptions").is_none());
        assert!(next["defaultSavedModeId"].is_null());
        let next = merge(&next, &json!({ "defaultSessionOptions": { "memory": "project", "mode": "ask" } })).unwrap();
        let next = merge(&next, &json!({ "defaultSessionOptions": { "memory": null, "mode": "yolo" } })).unwrap();
        assert_eq!(next["defaultSessionOptions"], json!({ "mode": "yolo" }));
    }

    #[test]
    fn phone_allocation_checks_fleet_when_committing() {
        let dir = std::env::temp_dir().join(format!("nekko-settings-fleet-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let store = SettingsStore::new(dir.clone());
        store.update(&json!({"experimental":{"fleet":true}})).unwrap();
        let patch = json!({"fleetAllocation":{"hosts":{}}});
        store.update_phone_allocation(&patch).unwrap();
        store.update(&json!({"experimental":{"fleet":false}})).unwrap();
        assert!(store.update_phone_allocation(&patch).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn independent_windows_merge_choices_and_restart_keeps_them() {
        let dir = std::env::temp_dir().join(format!("nekko-settings-chat-defaults-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let store = Arc::new(SettingsStore::new(dir.clone()));
        let a = store.clone();
        let b = store.clone();
        let a = std::thread::spawn(move || a.update(&json!({ "defaultSessionOptions": { "effort": "max" } })).unwrap());
        let b = std::thread::spawn(move || {
            b.update(&json!({ "defaultSessionOptions": { "mode": "ask", "memory": "off" } })).unwrap()
        });
        a.join().unwrap();
        b.join().unwrap();
        let reopened = SettingsStore::new(dir.clone());
        assert_eq!(reopened.get()["defaultSessionOptions"], json!({ "effort": "max", "mode": "ask", "memory": "off" }));
        let cleared = reopened.update(&json!({ "defaultSessionOptions": { "effort": null } })).unwrap();
        assert_eq!(cleared["defaultSessionOptions"], json!({ "mode": "ask", "memory": "off", "effort": "normal" }));
        let explicit = reopened.update(&json!({ "effort": "low", "defaultChatMode": "guardrails" })).unwrap();
        assert_eq!(
            explicit["defaultSessionOptions"],
            json!({ "mode": "guardrails", "memory": "off", "effort": "low" })
        );
        let starred = reopened.update(&json!({ "defaultSavedModeId": "fusion" })).unwrap();
        assert!(starred.get("defaultSessionOptions").is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[cfg(test)]
mod secret_tests {
    use super::*;
    use nekko_vault::FileVault;
    use serde_json::json;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("nekko-settings-secrets-{name}-{}", nekko_js::uuid()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn keystore(d: &Path) -> Option<Box<dyn Vault>> {
        Some(Box::new(FileVault::new(d.join("keystore.json"))))
    }

    fn on_disk(d: &Path) -> String {
        std::fs::read_to_string(d.join("settings.json")).unwrap()
    }

    const OLD: &str = r#"{"theme":"dark","hfToken":"hf_x","providers":[{"id":"p1","kind":"openai","apiKey":"sk-1"},{"id":"p2","kind":"ollama"}],"apiServer":{"enabled":true,"token":"t0"}}"#;

    #[test]
    fn an_older_file_moves_its_secrets_to_the_keystore_on_first_read() {
        let d = dir("migrate");
        std::fs::write(d.join("settings.json"), OLD).unwrap();
        let store = SettingsStore::with_vault(&d, keystore(&d));
        let s = store.get();
        assert_eq!((s["providers"][0]["apiKey"].clone(), s["hfToken"].clone()), (json!("sk-1"), json!("hf_x")));
        assert_eq!(s["apiServer"]["token"], "t0");
        let file = on_disk(&d);
        assert!(!file.contains("sk-1") && !file.contains("hf_x") && !file.contains("t0"), "{file}");
        assert!(file.contains("\"p1\"") && file.contains("\"dark\""));
        let vault = FileVault::new(d.join("keystore.json"));
        assert_eq!(vault.get("providers.p1.apiKey").as_deref(), Some("sk-1"));
        // A restart reads them back from the keystore, and changes nothing.
        let again = SettingsStore::with_vault(&d, keystore(&d)).get();
        assert_eq!(again, s);
        assert_eq!(on_disk(&d), file);
        let _ = std::fs::remove_dir_all(d);
    }

    /// A computer whose other keys moved long ago: the bot token, added to the list later, moves too.
    #[test]
    fn a_telegram_bot_token_left_in_the_file_moves_to_the_keystore() {
        let d = dir("telegram");
        std::fs::write(
            d.join("settings.json"),
            r#"{"messaging":{"telegram":{"enabled":true,"botToken":"123:abc","allowedChatIds":["42"]}},"providers":[{"id":"p1"}]}"#,
        )
        .unwrap();
        let vault = FileVault::new(d.join("keystore.json"));
        vault.set("providers.p1.apiKey", "sk-1").unwrap();
        let s = SettingsStore::with_vault(&d, keystore(&d)).get();
        assert_eq!(s["messaging"]["telegram"]["botToken"], "123:abc", "the bridge still reads it");
        assert_eq!(s["providers"][0]["apiKey"], "sk-1");
        assert!(!on_disk(&d).contains("123:abc") && on_disk(&d).contains("\"42\""), "{}", on_disk(&d));
        assert_eq!(vault.get("messaging.telegram.botToken").as_deref(), Some("123:abc"));
        let unread = SettingsStore::with_vault(&d, keystore(&d));
        assert!(unread.read_files()["messaging"]["telegram"].get("botToken").is_none());
        assert_eq!(unread.kept_secret("messaging.telegram.botToken").as_deref(), Some("123:abc"));
        assert_eq!(unread.kept_secret("messaging.telegram.other"), None);
        // A restart reads it back; clearing it in the app deletes it from the keystore.
        let store = SettingsStore::with_vault(&d, keystore(&d));
        assert_eq!(store.get(), s);
        store.update(&json!({ "messaging": { "telegram": { "enabled": false, "allowedChatIds": ["42"] } } })).unwrap();
        assert_eq!(vault.get("messaging.telegram.botToken"), None);
        // Settings with no messaging, or a damaged one, have no such secret.
        store.update(&json!({ "messaging": { "telegram": "x" } })).unwrap();
        store.update(&json!({ "messaging": null })).unwrap();
        let _ = std::fs::remove_dir_all(d);
    }

    /// A keystore that will not save.
    struct Locked;
    impl Vault for Locked {
        fn get(&self, _: &str) -> Option<String> {
            None
        }
        fn set(&self, _: &str, _: &str) -> Result<(), String> {
            Err("locked".into())
        }
        fn delete(&self, _: &str) {}
        fn kind(&self) -> &'static str {
            "locked"
        }
    }

    #[test]
    fn a_keystore_that_will_not_save_leaves_every_key_in_the_file() {
        let d = dir("locked");
        std::fs::write(d.join("settings.json"), OLD).unwrap();
        let store = SettingsStore::with_vault(&d, Some(Box::new(Locked)));
        assert_eq!(store.get()["providers"][0]["apiKey"], "sk-1");
        assert_eq!(on_disk(&d), OLD, "nothing rewritten");
        store.update(&json!({ "theme": "light" })).unwrap();
        let file = on_disk(&d);
        assert!(file.contains("sk-1") && file.contains("hf_x"), "{file}");
        assert_eq!(SettingsStore::with_vault(&d, Some(Box::new(Locked))).get()["hfToken"], "hf_x");
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn saves_keep_keys_out_of_the_file_and_removed_keys_leave_the_keystore() {
        let d = dir("saves");
        let store = SettingsStore::with_vault(&d, keystore(&d));
        let p = |key: Option<&str>| {
            let mut p = json!({ "id": "p1", "kind": "openai", "enabled": true });
            if let Some(k) = key {
                p["apiKey"] = json!(k);
            }
            json!({ "providers": [p], "connectors": [{ "kind": "github", "token": "ghp_1" }] })
        };
        store.update(&p(Some("sk-a"))).unwrap();
        store.update(&json!({ "theme": "dark" })).unwrap();
        store.update(&p(Some("sk-b"))).unwrap();
        assert!(
            !on_disk(&d).contains("sk-a") && !on_disk(&d).contains("sk-b") && !on_disk(&d).contains("ghp_1"),
            "{}",
            on_disk(&d)
        );
        let vault = FileVault::new(d.join("keystore.json"));
        assert_eq!(vault.get("providers.p1.apiKey").as_deref(), Some("sk-b"));
        assert_eq!(vault.get("connectors.github.token").as_deref(), Some("ghp_1"));
        let reopened = SettingsStore::with_vault(&d, keystore(&d));
        assert_eq!(reopened.get()["providers"][0]["apiKey"], "sk-b");
        reopened.update(&p(None)).unwrap();
        assert_eq!(vault.get("providers.p1.apiKey"), None);
        assert!(SettingsStore::with_vault(&d, keystore(&d)).get()["providers"][0].get("apiKey").is_none());
        // A reset deletes them all, read first if nothing was yet.
        SettingsStore::with_vault(&d, keystore(&d)).reset().unwrap();
        assert_eq!(std::fs::read_to_string(d.join("keystore.json")).unwrap().trim(), "{}");
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn two_entries_with_one_id_keep_both_keys() {
        let d = dir("dupes");
        let store = SettingsStore::with_vault(&d, keystore(&d));
        let both = json!({ "providers": [{ "id": "p", "apiKey": "a" }, { "id": "p", "apiKey": "b" }] });
        store.update(&both).unwrap();
        let again = SettingsStore::with_vault(&d, keystore(&d)).get();
        assert_eq!(
            (again["providers"][0]["apiKey"].clone(), again["providers"][1]["apiKey"].clone()),
            (json!("a"), json!("b"))
        );
        let _ = std::fs::remove_dir_all(d);
    }
}
