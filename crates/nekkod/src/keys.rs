//! Where the daemon's own secrets live (decision 0046): the API keys and
//! tokens in the settings, and the sign-in tokens, in the OS keystore.
//!
//! Profiles (spec/platform/profiles.md, "Vault namespaces"): a profile's
//! secrets stay in the data folder's keystore (the same service names as
//! before profiles, which are a hash of the data folder's path), each under
//! the profile's namespace (`<profileId>.<name>`, `nekko_vault::ProfileVault`).
//! In the flat layout there is no namespace and nothing changes. The profile
//! the migration made adopts the secrets stored under their old names, lazily.
//! This computer's own secrets (the Model Server's and API server's keys, the
//! Hugging Face token, CI runners' keys) stay under their old names.

use crate::profiles::{MachineDir, ProfileScope};
use nekko_cloud::vault::{FileVault, ProfileVault, Vault};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// The keystore for one part of the daemon's data, or `None` where there is
/// none (the 0600 file stays). Tests never touch the login keychain: unit
/// tests get none, and a daemon test (`NEKKO_FILE_VAULT=1`) a file stand-in.
pub fn keystore(dir: &Path, name: &str) -> Option<Box<dyn Vault>> {
    if cfg!(test) {
        return None;
    }
    if cfg!(debug_assertions) && std::env::var("NEKKO_FILE_VAULT").as_deref() == Ok("1") {
        return Some(Box::new(FileVault::new(dir.join(format!("{name}-keystore.json")))));
    }
    nekko_cloud::vault::keystore(dir, name)
}

type Shelf<K> = Mutex<HashMap<K, Option<Arc<dyn Vault>>>>;

/// The keystores opened so far, by (folder, part): one instance each, so a
/// file stand-in has one lock and a namespace one adoption lock.
static KEYSTORES: std::sync::LazyLock<Shelf<(PathBuf, String)>> = std::sync::LazyLock::new(Default::default);
/// The profiles' namespaces opened so far, by (folder, part, profile).
static NAMESPACES: std::sync::LazyLock<Shelf<(PathBuf, String, String)>> = std::sync::LazyLock::new(Default::default);

fn lock<K>(shelf: &Shelf<K>) -> std::sync::MutexGuard<'_, HashMap<K, Option<Arc<dyn Vault>>>> {
    shelf.lock().unwrap_or_else(|e| e.into_inner())
}

/// [`keystore`] of `dir`, opened once per process.
fn shared(dir: &Path, name: &str) -> Option<Arc<dyn Vault>> {
    lock(&KEYSTORES)
        .entry((dir.to_path_buf(), name.to_string()))
        .or_insert_with(|| keystore(dir, name).map(Arc::from))
        .clone()
}

/// Tests: `vault` stands in for the OS keystore of `dir`'s part `name`.
#[cfg(test)]
pub fn use_test_keystore(dir: &Path, name: &str, vault: Arc<dyn Vault>) {
    lock(&KEYSTORES).insert((dir.to_path_buf(), name.to_string()), Some(vault));
}

/// The files a dev build's keystore stand-ins (`NEKKO_FILE_VAULT`, see
/// [`keystore`]) keep outside every profile's folder, each holding every
/// profile's namespace: the settings', the sign-in tokens', the connected
/// computers' and Nekko Cloud's. No chat's tools may read them
/// (`Profiles::deny_always`); named whether or not they exist.
pub fn stand_in_files(machine: &MachineDir) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> =
        ["settings", "tokens", "computers"].iter().map(|n| machine.join(&format!("{n}-keystore.json"))).collect();
    files.push(machine.flat_path_of("cloud").join("cloud-keystore.json"));
    files
}

/// A shared vault handed out as a box.
struct Shared(Arc<dyn Vault>);

impl Vault for Shared {
    fn get(&self, name: &str) -> Option<String> {
        self.0.get(name)
    }
    fn set(&self, name: &str, value: &str) -> Result<(), String> {
        self.0.set(name, value)
    }
    fn delete(&self, name: &str) {
        self.0.delete(name)
    }
    fn kind(&self) -> &'static str {
        self.0.kind()
    }
    fn names(&self, prefix: &str) -> Result<Vec<String>, String> {
        self.0.names(prefix)
    }
    fn delete_all(&self, names: &[String]) {
        self.0.delete_all(names)
    }
}

/// This computer's keystore for part `name` of the data folder: its secrets
/// under their own names, whatever profile is active.
pub fn machine_keystore(machine: &MachineDir, name: &str) -> Option<Box<dyn Vault>> {
    shared(machine.dir(), name).map(|v| Box::new(Shared(v)) as Box<dyn Vault>)
}

/// `scope`'s keystore for part `name`, kept in the data folder's keystore
/// (see the module docs): in the flat layout the data folder's own, else
/// the profile's namespace in it. `None` where there is no keystore.
pub fn profile_keystore(machine: &MachineDir, scope: &ProfileScope, name: &str) -> Option<Box<dyn Vault>> {
    namespaced(machine.dir(), scope, name)
}

/// [`profile_keystore`] for a part whose keystore service was named after a
/// per-profile folder of the flat layout (`cloud`): the name stays the one
/// it had there, so the files can move without losing its secrets.
pub fn profile_keystore_in(
    machine: &MachineDir,
    scope: &ProfileScope,
    entry: &str,
    name: &str,
) -> Option<Box<dyn Vault>> {
    let dir = match scope.id() {
        None => scope.join(entry),
        Some(_) => machine.flat_path_of(entry),
    };
    namespaced(&dir, scope, name)
}

fn namespaced(dir: &Path, scope: &ProfileScope, name: &str) -> Option<Box<dyn Vault>> {
    let Some(id) = scope.id() else {
        return shared(dir, name).map(|v| Box::new(Shared(v)) as Box<dyn Vault>);
    };
    let key = (dir.to_path_buf(), name.to_string(), id.to_string());
    let mut namespaces = lock(&NAMESPACES);
    if let Some(v) = namespaces.get(&key) {
        return v.clone().map(|v| Box::new(Shared(v)) as Box<dyn Vault>);
    }
    let vault: Option<Arc<dyn Vault>> = match shared(dir, name) {
        Some(inner) => match ProfileVault::new(inner, id, scope.adopts_legacy()) {
            Ok(v) => Some(Arc::new(v)),
            Err(e) => {
                // A profile id that cannot name a namespace keeps its secrets in its own files.
                eprintln!("nekkod: {e}; its secrets stay in its folder");
                None
            }
        },
        None => None,
    };
    namespaces.insert(key, vault.clone());
    vault.map(|v| Box::new(Shared(v)) as Box<dyn Vault>)
}

/// Delete profile: every secret in profile `id`'s namespace, from each of
/// the data folder's keystores a profile keeps secrets in (its settings,
/// sign-in tokens, connected computers and Nekko Cloud), long values' pieces
/// included. Other profiles' items and the old names are left alone.
/// Returns how many items went.
pub fn delete_profile(machine: &MachineDir, id: &str) -> Result<usize, String> {
    let parts = [
        (machine.dir().to_path_buf(), "settings"),
        (machine.dir().to_path_buf(), "tokens"),
        (machine.dir().to_path_buf(), "computers"),
        (machine.flat_path_of("cloud"), "cloud"),
    ];
    let mut removed = 0;
    let mut failed = Vec::new();
    for (dir, name) in parts {
        let Some(vault) = shared(&dir, name) else { continue };
        match nekko_cloud::vault::delete_profile_namespace(vault.as_ref(), id) {
            Ok(n) => removed += n,
            Err(e) => failed.push(e),
        }
    }
    // A namespace opened before is not handed out again.
    lock(&NAMESPACES).retain(|(_, _, profile), _| profile != id);
    if failed.is_empty() { Ok(removed) } else { Err(failed.join("; ")) }
}

/// The sign-in tokens of `scope`: `tokens.json` in its folder, the tokens
/// themselves in its keystore.
pub fn tokens(machine: &MachineDir, scope: &ProfileScope) -> nekko_oauth::TokenStore {
    nekko_oauth::TokenStore::with_vault(scope.dir(), profile_keystore(machine, scope, "tokens"))
}

/// Tests: a keystore in memory, to stand in for the OS one ([`use_test_keystore`]).
#[cfg(test)]
#[derive(Default)]
pub struct Mem(Mutex<std::collections::BTreeMap<String, String>>);

#[cfg(test)]
impl Mem {
    /// Every item, by name.
    pub fn all(&self) -> std::collections::BTreeMap<String, String> {
        self.0.lock().unwrap().clone()
    }
}

#[cfg(test)]
impl Vault for Mem {
    fn get(&self, name: &str) -> Option<String> {
        self.0.lock().unwrap().get(name).cloned()
    }
    fn set(&self, name: &str, value: &str) -> Result<(), String> {
        self.0.lock().unwrap().insert(name.into(), value.into());
        Ok(())
    }
    fn delete(&self, name: &str) {
        self.0.lock().unwrap().remove(name);
    }
    fn kind(&self) -> &'static str {
        "memory"
    }
    fn names(&self, prefix: &str) -> Result<Vec<String>, String> {
        Ok(self.0.lock().unwrap().keys().filter(|k| k.starts_with(prefix)).cloned().collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_profile_reads_its_own_namespace_and_only_the_legacy_profile_adopts_old_names() {
        let tmp = tempfile::tempdir().unwrap();
        let machine = MachineDir::new(tmp.path());
        let inner = Arc::new(Mem::default());
        use_test_keystore(tmp.path(), "tokens", inner.clone());
        inner.set("tokens", "{\"a\":1}").unwrap();

        // The flat layout: the old names are the names.
        let flat = ProfileScope::flat(tmp.path());
        assert_eq!(profile_keystore(&machine, &flat, "tokens").unwrap().get("tokens").as_deref(), Some("{\"a\":1}"));

        let work = ProfileScope::of(&machine, "p_work", false);
        assert_eq!(profile_keystore(&machine, &work, "tokens").unwrap().get("tokens"), None, "never the old items");
        let home = ProfileScope::of(&machine, "p_home", true);
        let v = profile_keystore(&machine, &home, "tokens").unwrap();
        assert_eq!(v.get("tokens").as_deref(), Some("{\"a\":1}"));
        assert_eq!(inner.get("p_home.tokens").as_deref(), Some("{\"a\":1}"), "re-keyed into the namespace");
        assert_eq!(inner.get("tokens"), None, "and gone from the old name");
        profile_keystore(&machine, &work, "tokens").unwrap().set("tokens", "w").unwrap();
        assert_eq!(v.get("tokens").as_deref(), Some("{\"a\":1}"), "Work's write is Work's");
        assert_eq!(machine_keystore(&machine, "tokens").unwrap().get("p_work.tokens").as_deref(), Some("w"));
    }

    #[test]
    fn deleting_a_profile_removes_only_its_namespace_from_every_part() {
        let tmp = tempfile::tempdir().unwrap();
        let machine = MachineDir::new(tmp.path());
        let (settings, cloud) = (Arc::new(Mem::default()), Arc::new(Mem::default()));
        use_test_keystore(tmp.path(), "settings", settings.clone());
        use_test_keystore(&tmp.path().join("cloud"), "cloud", cloud.clone());
        for (k, v) in
            [("p_work.providers", "w"), ("p_work.providers.1", "w2"), ("p_home.providers", "h"), ("hfToken", "m")]
        {
            settings.set(k, v).unwrap();
        }
        cloud.set("p_work.token", "nk").unwrap();
        let work = ProfileScope::of(&machine, "p_work", false);
        assert!(profile_keystore(&machine, &work, "settings").is_some());
        assert_eq!(delete_profile(&machine, "p_work").unwrap(), 3);
        assert_eq!(settings.all().keys().cloned().collect::<Vec<_>>(), vec!["hfToken", "p_home.providers"]);
        assert!(cloud.all().is_empty());
        assert!(!lock(&NAMESPACES).keys().any(|(_, _, p)| p == "p_work"), "its namespace is not handed out again");
    }

    #[test]
    fn a_part_named_after_a_folder_keeps_the_folder_s_keystore_after_the_move() {
        let tmp = tempfile::tempdir().unwrap();
        let machine = MachineDir::new(tmp.path());
        let inner = Arc::new(Mem::default());
        use_test_keystore(&tmp.path().join("cloud"), "cloud", inner.clone());
        inner.set("token", "nk").unwrap();
        let flat = ProfileScope::flat(tmp.path());
        assert_eq!(profile_keystore_in(&machine, &flat, "cloud", "cloud").unwrap().get("token").as_deref(), Some("nk"));
        let home = ProfileScope::of(&machine, "p_home", true);
        assert_eq!(home.dir(), tmp.path().join("profiles").join("p_home"));
        let v = profile_keystore_in(&machine, &home, "cloud", "cloud").unwrap();
        assert_eq!(v.get("token").as_deref(), Some("nk"));
        assert_eq!(inner.get("p_home.token").as_deref(), Some("nk"));
    }
}
