//! Settings → Storage: where Nekko's disk goes (`storage:usage`, `storage:disk`).
//! Folder walks run on blocking threads and the last result is kept, so a
//! caller gets an answer at once and never waits on a walk.

use crate::worktrees::{Candidate, InventoryScope, inventory_scope};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const CHANNELS: &[&str] = &["storage:usage", "storage:disk"];

/// Folders a build or package manager recreates; counted as build output and not walked into twice.
pub(crate) const BUILD_DIRS: &[&str] = &["node_modules", "target", ".next", "dist", "build", "DerivedData"];

/// The desktop app's browser caches, inside `<data>/desktop` (Electron's session folder).
pub const CACHE_DIRS: &[&str] = &[
    "Cache",
    "Code Cache",
    "Service Worker",
    "GPUCache",
    "DawnCache",
    "DawnGraphiteCache",
    "GraphiteDawnCache",
    "ShaderCache",
];

/// Data-folder entries another category counts (or, for `desktop`, splits).
const COUNTED_ELSEWHERE: &[&str] = &["models", "engine", "ocr", "runners", "sessions", "attachments"];

/// Every category, in the page's order; one never measured has `bytes: null`.
const CATEGORY_IDS: &[&str] = &["worktrees", "runners", "models", "history", "caches", "other"];

#[derive(Default)]
struct State {
    measured: Option<std::time::Instant>,
    measured_at: Option<f64>,
    measuring: bool,
    categories: std::collections::BTreeMap<String, Value>,
    scope: InventoryScope,
    generation: u64,
    worktrees: HashMap<String, Sample>,
}

/// The last measurement and whether one is running.
#[derive(Default)]
pub struct Storage {
    state: Mutex<State>,
}

impl Storage {
    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Start one measurement at a time per profile, keeping the last snapshot
    /// visible only for the same project configuration.
    fn begin(&self, scope: InventoryScope, refresh: bool) -> Option<u64> {
        let mut s = self.lock();
        if s.measuring || (!refresh && s.scope == scope && s.measured.is_some_and(|t| t.elapsed() < FRESH)) {
            return None;
        }
        if s.scope != scope {
            *s = State { scope, ..State::default() };
        }
        s.measuring = true;
        Some(s.generation)
    }

    fn put(&self, category: Value) {
        if let Some(id) = category["id"].as_str() {
            self.lock().categories.insert(id.to_string(), category);
        }
    }

    fn finish(&self, generation: u64, category: Value, worktrees: HashMap<String, Sample>) {
        let mut s = self.lock();
        s.measuring = false;
        if generation != s.generation {
            return; // A removal raced this walk; don't publish its now-obsolete inventory.
        }
        s.categories.insert("worktrees".into(), category);
        s.worktrees = worktrees;
        s.measured = Some(Instant::now());
        s.measured_at = Some(nekko_js::now_ms_f64());
    }

    pub(crate) fn bytes(&self, c: &Candidate) -> Option<u64> {
        let key = c.measurement_key()?;
        let s = self.lock();
        s.worktrees.get(&c.root).filter(|sample| sample.key == key).map(|sample| sample.size.0)
    }

    fn snapshot(&self, scope: InventoryScope) -> Value {
        let state = self.lock();
        let empty = State { measuring: state.measuring, ..State::default() };
        let s = if state.scope == scope { &*state } else { &empty };
        let categories: Vec<Value> = CATEGORY_IDS
            .iter()
            .map(|id| s.categories.get(*id).cloned().unwrap_or_else(|| json!({ "id": id, "bytes": null })))
            .collect();
        let sizes: HashMap<_, _> = s
            .worktrees
            .iter()
            .filter(|_| s.categories.contains_key("worktrees"))
            .map(|(root, sample)| (root, sample.size.0))
            .collect();
        json!({ "measuredAt": s.measured_at, "measuring": s.measuring, "categories": categories, "worktreeBytes": sizes })
    }
}

const PROFILE_LIMIT: usize = 8;
const SIZE_LIMIT: usize = 2048;
const FRESH: Duration = Duration::from_secs(600);
const SAMPLE_TTL: Duration = Duration::from_secs(1800);

#[derive(Clone, Copy)]
pub(crate) struct Sample {
    key: [u8; 32],
    size: (u64, u64),
    at: Instant,
}

/// In-memory only; no files or cached eligibility results. Evict the least
/// recently used idle profile, never one a route or background walk still holds.
#[derive(Default)]
pub struct Inventory(Mutex<HashMap<String, (Instant, Arc<Storage>)>>);

impl Inventory {
    fn profile(&self, profile: &str, create: bool) -> Option<Arc<Storage>> {
        let mut profiles = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((at, storage)) = profiles.get_mut(profile) {
            *at = Instant::now();
            return Some(storage.clone());
        }
        if !create {
            return None;
        }
        if profiles.len() == PROFILE_LIMIT {
            let key = profiles
                .iter()
                .filter(|(_, (_, s))| Arc::strong_count(s) == 1)
                .min_by_key(|(_, (at, _))| *at)?
                .0
                .clone();
            profiles.remove(&key);
        }
        let s = Arc::new(Storage::default());
        profiles.insert(profile.to_string(), (Instant::now(), s.clone()));
        Some(s)
    }

    pub(crate) fn cached(&self, profile: &str) -> Option<Arc<Storage>> {
        self.profile(profile, false)
    }

    pub(crate) fn invalidate_worktrees(&self) {
        let profiles = self.0.lock().unwrap_or_else(|e| e.into_inner());
        for (_, storage) in profiles.values() {
            let mut s = storage.lock();
            s.generation = s.generation.wrapping_add(1);
            s.measured = None;
            s.measured_at = None;
            s.categories.remove("worktrees");
            // Keep unchanged samples for the next walk; evict removed paths as
            // the new inventory is published. In the meantime don't serve a row
            // unless its filesystem identity still matches.
        }
    }
}

pub async fn route(ctx: &crate::routes::Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    let (profile, stores) = ctx.profiles.active_stores();
    let (data, directory) = (ctx.machine_dir.dir().to_path_buf(), stores.scope.clone());
    let d = data.clone();
    let disk = tokio::task::spawn_blocking(move || nekko_machine::probe::disk_space(&d))
        .await
        .ok()
        .flatten()
        .map_or(Value::Null, |(total, free)| json!({ "total": total, "free": free }));
    if channel == "storage:disk" {
        return Ok(disk);
    }
    let refresh = args.first().is_some_and(|a| *a == Value::Bool(true) || a["refresh"] == true);
    let settings = stores.settings.store.shared();
    let scope = inventory_scope(&settings);
    let s = ctx.storage.profile(&profile, true).ok_or("Too many profiles are measuring storage. Try again shortly.")?;
    if let Some(generation) = s.begin(scope, refresh) {
        let models = ctx.library.models_dir();
        let store = stores.sessions.clone();
        let s = s.clone();
        tokio::task::spawn_blocking(move || {
            measure(&s, generation, refresh, &directory, &data, &models, &settings, &store)
        });
    }
    let mut snap = s.snapshot(scope);
    snap["disk"] = disk;
    Ok(snap)
}

/// One walk, cheapest first, publishing each category as it finishes. Worktrees last: they hold the most files.
#[allow(clippy::too_many_arguments)]
fn measure(
    s: &Storage,
    generation: u64,
    refresh: bool,
    profile: &crate::profiles::ProfileScope,
    data: &Path,
    models_dir: &str,
    settings: &Value,
    store: &nekko_store::SessionStore,
) {
    let (sessions, pictures) = store.history_bytes();
    let history = sessions + dir_size(&profile.join("attachments"));
    s.put(json!({ "id": "history", "bytes": history, "detail": { "picturesBytes": pictures } }));
    let models = Some(Path::new(models_dir)).filter(|m| !models_dir.is_empty() && m.is_absolute());
    for c in data_categories(data, models) {
        s.put(c);
    }
    s.put(json!({ "id": "runners", "bytes": dir_size(&data.join("runners")) }));
    let roots = crate::worktrees::inventory(settings);
    let previous = if refresh { HashMap::new() } else { s.lock().worktrees.clone() };
    let sizes = crate::worktrees::parallel_map(&roots, 8, |c| measure_checkout(c, previous.get(&c.root)));
    let (mut total, mut build) = (0, 0);
    let mut samples = HashMap::new();
    for (c, (size, sample)) in roots.iter().zip(sizes) {
        total += size.0;
        build += size.1;
        if samples.len() < SIZE_LIMIT
            && let Some(sample) = sample
        {
            samples.insert(c.root.clone(), sample);
        }
    }
    let category =
        json!({ "id": "worktrees", "bytes": total, "detail": { "buildOutputBytes": build, "count": roots.len() } });
    s.finish(generation, category, samples);
}

pub(crate) fn measure_checkout(c: &Candidate, previous: Option<&Sample>) -> ((u64, u64), Option<Sample>) {
    let key = c.measurement_key();
    if let Some(sample) = previous.filter(|s| Some(s.key) == key && s.at.elapsed() < SAMPLE_TTL) {
        return (sample.size, Some(*sample));
    }
    let size = worktree_size(Path::new(&c.root));
    // Don't reuse a sample next time if its cheap fingerprint changed mid-walk.
    let sample = key.filter(|k| Some(*k) == c.measurement_key()).map(|key| Sample { key, size, at: Instant::now() });
    (size, sample)
}

/// `(total, build output)` under `p`. Never follows symlinks; unreadable folders count as 0.
fn walk(p: &Path, in_build: bool) -> (u64, u64) {
    let Ok(entries) = std::fs::read_dir(p) else { return (0, 0) };
    let (mut total, mut build) = (0u64, 0u64);
    for e in entries.flatten() {
        let Ok(kind) = e.file_type() else { continue };
        if kind.is_dir() {
            let is_build = in_build || e.file_name().to_str().is_some_and(|n| BUILD_DIRS.contains(&n));
            let (t, b) = walk(&e.path(), is_build);
            total += t;
            build += b;
        } else if kind.is_file() {
            let len = e.metadata().map(|m| m.len()).unwrap_or(0);
            total += len;
            if in_build {
                build += len;
            }
        }
    }
    (total, build)
}

/// Bytes of every regular file under `p`, never following symlinks; folders it cannot read count as 0.
pub fn dir_size(p: &Path) -> u64 {
    walk(p, false).0
}

/// `(total, build output)` bytes of a worktree.
pub fn worktree_size(root: &Path) -> (u64, u64) {
    walk(root, false)
}

/// The volume a path is on (unix), to tell a models folder on another disk.
fn device(p: &Path) -> Option<u64> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        std::fs::metadata(p).ok().map(|m| m.dev())
    }
    #[cfg(not(unix))]
    {
        let _ = p;
        None
    }
}

/// Bytes of each category measured from the data folder alone: models, caches, other.
pub fn data_categories(data: &Path, models_dir: Option<&Path>) -> Vec<Value> {
    let mut models = ["models", "engine", "ocr"].iter().map(|d| dir_size(&data.join(d))).sum::<u64>();
    let (mut elsewhere, mut elsewhere_bytes) = (false, 0);
    if let Some(m) = models_dir.filter(|m| !m.starts_with(data)) {
        let bytes = dir_size(m);
        models += bytes;
        elsewhere = device(m).is_some() && device(m) != device(data);
        if elsewhere {
            elsewhere_bytes = bytes;
        }
    }
    let (mut caches, mut other) = (0u64, 0u64);
    for e in std::fs::read_dir(data).into_iter().flatten().flatten() {
        let name = e.file_name();
        let name = name.to_string_lossy();
        if COUNTED_ELSEWHERE.contains(&name.as_ref()) {
            continue;
        }
        let Ok(kind) = e.file_type() else { continue };
        if kind.is_dir() && name == "desktop" {
            for child in std::fs::read_dir(e.path()).into_iter().flatten().flatten() {
                let Ok(kind) = child.file_type() else { continue };
                if kind.is_dir() && child.file_name().to_str().is_some_and(|n| CACHE_DIRS.contains(&n)) {
                    caches += dir_size(&child.path());
                } else if kind.is_dir() {
                    other += dir_size(&child.path());
                } else if kind.is_file() {
                    other += child.metadata().map(|m| m.len()).unwrap_or(0);
                }
            }
        } else if kind.is_dir() {
            other += dir_size(&e.path());
        } else if kind.is_file() {
            other += e.metadata().map(|m| m.len()).unwrap_or(0);
        }
    }
    vec![
        json!({ "id": "models", "bytes": models, "detail": { "elsewhere": elsewhere, "elsewhereBytes": elsewhere_bytes } }),
        json!({ "id": "caches", "bytes": caches }),
        json!({ "id": "other", "bytes": other }),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn file(p: &Path, bytes: usize) {
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, vec![0u8; bytes]).unwrap();
    }

    fn bytes_of(cats: &[Value], id: &str) -> u64 {
        cats.iter().find(|c| c["id"] == id).and_then(|c| c["bytes"].as_u64()).unwrap_or(u64::MAX)
    }

    #[test]
    fn dir_size_counts_files_and_skips_symlinks() {
        let d = tempfile::tempdir().unwrap();
        file(&d.path().join("a/b.bin"), 1000);
        file(&d.path().join("c.bin"), 24);
        let outside = tempfile::tempdir().unwrap();
        file(&outside.path().join("big.bin"), 1 << 20);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(outside.path().join("big.bin"), d.path().join("link.bin")).unwrap();
            std::os::unix::fs::symlink(outside.path(), d.path().join("linkdir")).unwrap();
        }
        assert_eq!(dir_size(d.path()), 1024);
    }

    #[cfg(unix)]
    #[test]
    fn dir_size_skips_unreadable_folders() {
        use std::os::unix::fs::PermissionsExt;
        let d = tempfile::tempdir().unwrap();
        file(&d.path().join("ok.bin"), 10);
        file(&d.path().join("locked/x.bin"), 99);
        fs::set_permissions(d.path().join("locked"), fs::Permissions::from_mode(0o000)).unwrap();
        let n = dir_size(d.path());
        fs::set_permissions(d.path().join("locked"), fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(n, 10);
    }

    #[test]
    fn worktree_build_output_counts_nested_folders_once() {
        let d = tempfile::tempdir().unwrap();
        file(&d.path().join("src/main.rs"), 100);
        file(&d.path().join("node_modules/x/index.js"), 1000);
        file(&d.path().join("node_modules/x/node_modules/y/index.js"), 500);
        file(&d.path().join("target/debug/app"), 2000);
        file(&d.path().join("apps/web/.next/cache.bin"), 300);
        assert_eq!(worktree_size(d.path()), (3900, 3800));
    }

    #[test]
    fn data_categories_do_not_double_count() {
        let d = tempfile::tempdir().unwrap();
        let data = d.path();
        file(&data.join("models/m.gguf"), 5000);
        file(&data.join("engine/mlx/lib.so"), 600);
        file(&data.join("ocr/model.gguf"), 100);
        file(&data.join("desktop/Cache/c"), 300);
        file(&data.join("desktop/Code Cache/c"), 30);
        file(&data.join("desktop/Preferences"), 3);
        file(&data.join("sessions/s_1.json"), 40);
        file(&data.join("attachments/s_1/a.png"), 60);
        file(&data.join("runners/images/default/disk.img"), 9000);
        file(&data.join("logs/a.log"), 7);
        file(&data.join("settings.json"), 1);
        let cats = data_categories(data, None);
        assert_eq!(bytes_of(&cats, "models"), 5700);
        assert_eq!(bytes_of(&cats, "caches"), 330);
        // settings, logs and the desktop folder's own files; never sessions, attachments or runners.
        assert_eq!(bytes_of(&cats, "other"), 11);
    }

    #[test]
    fn a_snapshot_answers_at_once_while_measuring() {
        let s = Storage::default();
        let (scope, other) = ([1; 32], [2; 32]);
        assert_eq!(s.snapshot(scope)["measuredAt"], Value::Null);
        let generation = s.begin(scope, false).unwrap();
        assert!(s.begin(other, true).is_none(), "a second walk never starts while one runs");
        let snap = s.snapshot(scope);
        assert_eq!(snap["measuring"], true);
        assert!(snap["categories"].as_array().unwrap().iter().all(|c| c["bytes"].is_null()));
        s.put(json!({ "id": "caches", "bytes": 5 }));
        assert_eq!(bytes_of(s.snapshot(scope)["categories"].as_array().unwrap(), "caches"), 5);
        s.finish(generation, json!({"id": "worktrees", "bytes": 0}), HashMap::new());
        assert!(s.snapshot(scope)["measuredAt"].is_number());
        assert_eq!(s.snapshot(other)["measuredAt"], Value::Null);
        assert!(s.begin(scope, false).is_none(), "fresh for 10 minutes");
        assert!(s.begin(scope, true).is_some(), "unless asked");
        assert_eq!(bytes_of(s.snapshot(scope)["categories"].as_array().unwrap(), "caches"), 5);
    }

    #[test]
    fn profile_cache_is_bounded_and_does_not_evict_held_walks() {
        let inventory = Inventory::default();
        let mut held = (0..PROFILE_LIMIT).map(|i| inventory.profile(&i.to_string(), true).unwrap()).collect::<Vec<_>>();
        held[0].put(json!({ "id": "history", "bytes": 56 }));
        assert_eq!(held[1].snapshot([0; 32])["categories"][3]["bytes"], Value::Null);
        assert!(inventory.profile("extra", true).is_none());
        drop(held.remove(0));
        assert!(inventory.profile("extra", true).is_some());
        assert!(inventory.cached("0").is_none());
        assert!(Arc::ptr_eq(&held[0], &inventory.cached("1").unwrap()));
    }

    #[test]
    fn removal_invalidates_even_a_measurement_already_in_flight() {
        let inventory = Inventory::default();
        let s = inventory.profile("one", true).unwrap();
        let generation = s.begin([1; 32], false).unwrap();
        inventory.invalidate_worktrees();
        s.finish(generation, json!({"id": "worktrees", "bytes": 42}), HashMap::new());
        let snap = s.snapshot([1; 32]);
        assert_eq!(snap["measuring"], false);
        assert_eq!(snap["categories"][0]["bytes"], Value::Null);
        assert!(s.begin([1; 32], false).is_some());
    }

    #[test]
    fn a_models_folder_outside_the_data_folder_is_added() {
        let d = tempfile::tempdir().unwrap();
        let elsewhere = tempfile::tempdir().unwrap();
        file(&d.path().join("models/a.gguf"), 10);
        file(&elsewhere.path().join("b.gguf"), 20);
        let cats = data_categories(d.path(), Some(elsewhere.path()));
        assert_eq!(bytes_of(&cats, "models"), 30);
        let models = cats.iter().find(|c| c["id"] == "models").unwrap();
        assert_eq!(models["detail"]["elsewhereBytes"], 0, "same volume: all of it is on this disk");
    }
}
