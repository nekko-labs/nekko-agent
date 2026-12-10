use super::*;
use crate::FileVault;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

const A: &str = "p_0123456789ab";
const B: &str = "p_ba9876543210";
const FIRST: &str = "p_personal";

/// An in-memory keystore that can refuse or corrupt writes, counting reads.
#[derive(Default)]
struct Mem {
    map: Mutex<BTreeMap<String, String>>,
    reads: AtomicUsize,
    corrupt: AtomicBool,
    refuse: AtomicBool,
}

impl Mem {
    fn with(items: &[(&str, &str)]) -> Arc<Mem> {
        let mem = Arc::new(Mem::default());
        for (k, v) in items {
            mem.map.lock().unwrap().insert(k.to_string(), v.to_string());
        }
        mem
    }
    fn keys(&self) -> Vec<String> {
        self.map.lock().unwrap().keys().cloned().collect()
    }
    fn raw(&self, name: &str) -> Option<String> {
        self.map.lock().unwrap().get(name).cloned()
    }
}

impl Vault for Mem {
    fn get(&self, name: &str) -> Option<String> {
        self.reads.fetch_add(1, Ordering::SeqCst);
        self.raw(name)
    }
    fn set(&self, name: &str, value: &str) -> Result<(), String> {
        if self.refuse.load(Ordering::SeqCst) {
            return Err("locked".into());
        }
        let value = if self.corrupt.load(Ordering::SeqCst) { format!("{value}~") } else { value.to_string() };
        self.map.lock().unwrap().insert(name.into(), value);
        Ok(())
    }
    fn delete(&self, name: &str) {
        self.map.lock().unwrap().remove(name);
    }
    fn kind(&self) -> &'static str {
        "memory"
    }
    fn names(&self, prefix: &str) -> Result<Vec<String>, String> {
        Ok(self.keys().into_iter().filter(|n| n.starts_with(prefix)).collect())
    }
}

fn profile(inner: &Arc<Mem>, id: &str, adopt_legacy: bool) -> ProfileVault {
    ProfileVault::new(inner.clone(), id, adopt_legacy).unwrap()
}

#[test]
fn profile_ids_have_no_dot_so_namespaces_never_overlap() {
    for id in [A, FIRST, "p_a", "p_a-b_c"] {
        assert!(is_profile_id(id), "{id}");
    }
    for id in ["", "p_", "personal", "p_a.b", "p_a#1", "p_a b", "P_abc", "p_é"] {
        assert!(!is_profile_id(id), "{id}");
        assert!(ProfileVault::new(Mem::with(&[]), id, false).is_err(), "{id}");
    }
}

#[test]
fn each_profile_reads_and_writes_its_own_prefixed_names() {
    let inner = Mem::with(&[]);
    let (a, b) = (profile(&inner, A, false), profile(&inner, B, false));
    a.set("token", "a-secret").unwrap();
    b.set("token", "b-secret").unwrap();
    assert_eq!(inner.keys(), [format!("{A}.token"), format!("{B}.token")]);
    assert_eq!(a.get("token").as_deref(), Some("a-secret"));
    assert_eq!(b.get("token").as_deref(), Some("b-secret"));
    a.delete("token");
    assert_eq!(a.get("token"), None);
    assert_eq!(b.get("token").as_deref(), Some("b-secret"));
    assert_eq!(a.kind(), "memory");
    assert_eq!(b.names("").unwrap(), ["token"]);
    assert_eq!(a.profile(), A);
}

#[test]
fn a_profile_id_that_starts_another_ones_sees_none_of_its_items() {
    let inner = Mem::with(&[]);
    let short = profile(&inner, "p_ab", false);
    let long = profile(&inner, "p_abc", false);
    long.set("token", "long").unwrap();
    assert_eq!(short.get("token"), None);
    assert_eq!(short.names("").unwrap(), Vec::<String>::new());
    assert_eq!(delete_profile_namespace(&*inner, "p_ab"), Ok(0));
    assert_eq!(long.get("token").as_deref(), Some("long"));
}

#[test]
fn other_profiles_never_see_or_touch_legacy_items() {
    let inner = Mem::with(&[("token", "legacy")]);
    let b = profile(&inner, B, false);
    assert_eq!(b.get("token"), None);
    b.set("token", "b").unwrap();
    b.delete("token");
    assert_eq!(inner.raw("token").as_deref(), Some("legacy"));
    assert_eq!(inner.keys(), ["token"]);
}

#[test]
fn the_first_profile_adopts_a_legacy_item_once() {
    let inner = Mem::with(&[("token", "legacy"), ("device-key", "dk")]);
    let first = profile(&inner, FIRST, true);
    assert_eq!(first.get("token").as_deref(), Some("legacy"));
    assert_eq!(inner.raw("token"), None);
    assert_eq!(inner.raw("p_personal.token").as_deref(), Some("legacy"));
    let reads = inner.reads.load(Ordering::SeqCst);
    assert_eq!(first.get("token").as_deref(), Some("legacy"));
    assert_eq!(inner.reads.load(Ordering::SeqCst), reads + 1, "an adopted name reads only its new item");
    // A name with no legacy item is looked up there once per process.
    assert_eq!(first.get("missing"), None);
    let reads = inner.reads.load(Ordering::SeqCst);
    assert_eq!(first.get("missing"), None);
    assert_eq!(inner.reads.load(Ordering::SeqCst), reads + 2, "the namespace, then the lock's recheck");
    // Untouched names stay legacy until read.
    assert_eq!(inner.raw("device-key").as_deref(), Some("dk"));
    // Another handle for the first profile finds what was adopted.
    assert_eq!(profile(&inner, FIRST, true).get("token").as_deref(), Some("legacy"));
}

#[test]
fn a_failed_or_corrupt_copy_keeps_the_legacy_item_and_still_returns_it() {
    for corrupt in [true, false] {
        let inner = Mem::with(&[("token", "legacy")]);
        inner.corrupt.store(corrupt, Ordering::SeqCst);
        inner.refuse.store(!corrupt, Ordering::SeqCst);
        let first = profile(&inner, FIRST, true);
        for _ in 0..2 {
            assert_eq!(first.get("token").as_deref(), Some("legacy"));
        }
        assert_eq!(inner.keys(), ["token"], "no half-written copy, the old item kept (corrupt: {corrupt})");
        // Once the keystore writes properly again, the next read adopts it.
        inner.corrupt.store(false, Ordering::SeqCst);
        inner.refuse.store(false, Ordering::SeqCst);
        assert_eq!(first.get("token").as_deref(), Some("legacy"));
        assert_eq!(inner.keys(), ["p_personal.token"]);
    }
}

#[test]
fn a_changed_or_deleted_secret_never_comes_back_from_its_legacy_item() {
    let inner = Mem::with(&[("key", "old"), ("other", "old")]);
    let first = profile(&inner, FIRST, true);
    first.set("key", "new").unwrap();
    assert_eq!(inner.raw("key"), None);
    first.delete("key");
    assert_eq!(first.get("key"), None);
    // A legacy item whose adoption failed goes with a delete too.
    inner.corrupt.store(true, Ordering::SeqCst);
    assert_eq!(first.get("other").as_deref(), Some("old"));
    inner.corrupt.store(false, Ordering::SeqCst);
    first.delete("other");
    assert_eq!(first.get("other"), None);
    assert!(inner.keys().is_empty());
}

#[test]
fn long_values_split_into_pieces_inside_the_namespace() {
    let inner = Mem::with(&[]);
    let legacy = "é".repeat(crate::PIECE * 2 + 5);
    assert!(crate::put(&*inner, "tokens", &legacy));
    assert_eq!(inner.keys(), ["tokens", "tokens#1", "tokens#2"]);
    let first = profile(&inner, FIRST, true);
    assert_eq!(crate::get(&first, "tokens").as_deref(), Some(legacy.as_str()));
    assert_eq!(inner.keys(), ["p_personal.tokens", "p_personal.tokens#1", "p_personal.tokens#2"]);

    let b = profile(&inner, B, false);
    assert!(crate::put(&b, "tokens", &legacy));
    assert_eq!(b.names("tokens").unwrap(), ["tokens", "tokens#1", "tokens#2"]);
    assert!(crate::put(&b, "tokens", "short"));
    assert_eq!(b.names("").unwrap(), ["tokens"]);
    assert_eq!(crate::get(&first, "tokens").as_deref(), Some(legacy.as_str()));
}

#[test]
fn a_shorter_save_over_unadopted_legacy_pieces_leaves_no_stale_tail() {
    let inner = Mem::with(&[]);
    assert!(crate::put(&*inner, "tokens", &"x".repeat(crate::PIECE * 2 + 1)));
    let first = profile(&inner, FIRST, true);
    assert!(crate::put(&first, "tokens", "short"));
    assert_eq!(crate::get(&first, "tokens").as_deref(), Some("short"));
    assert_eq!(inner.keys(), ["p_personal.tokens"]);
}

#[test]
fn deleting_a_namespace_leaves_other_profiles_and_legacy_items() {
    let inner = Mem::with(&[("token", "legacy"), ("providers.openai.apiKey", "sk")]);
    let (a, b) = (profile(&inner, A, false), profile(&inner, B, false));
    assert!(crate::put(&a, "tokens", &"x".repeat(crate::PIECE + 1)));
    a.set("token", "a").unwrap();
    b.set("token", "b").unwrap();
    assert_eq!(delete_profile_namespace(&*inner, A), Ok(3));
    assert_eq!(a.get("token"), None);
    assert_eq!(crate::get(&a, "tokens"), None);
    assert_eq!(b.get("token").as_deref(), Some("b"));
    assert_eq!(inner.keys(), ["p_ba9876543210.token", "providers.openai.apiKey", "token"]);
    assert_eq!(delete_profile_namespace(&*inner, A), Ok(0));
    assert!(delete_profile_namespace(&*inner, "personal").is_err());
}

#[test]
fn deleting_a_namespace_reports_items_it_could_not_remove_or_list() {
    struct Stuck(Mem);
    impl Vault for Stuck {
        fn get(&self, name: &str) -> Option<String> {
            self.0.get(name)
        }
        fn set(&self, name: &str, value: &str) -> Result<(), String> {
            self.0.set(name, value)
        }
        fn delete(&self, _: &str) {}
        fn kind(&self) -> &'static str {
            "stuck"
        }
        fn names(&self, prefix: &str) -> Result<Vec<String>, String> {
            self.0.names(prefix)
        }
    }
    let stuck = Stuck(Mem::default());
    stuck.set(&format!("{A}.token"), "a").unwrap();
    assert!(delete_profile_namespace(&stuck, A).unwrap_err().contains("could not remove 1"));

    /// A vault that never learned to list its items.
    struct Unlisted;
    impl Vault for Unlisted {
        fn get(&self, _: &str) -> Option<String> {
            None
        }
        fn set(&self, _: &str, _: &str) -> Result<(), String> {
            Ok(())
        }
        fn delete(&self, _: &str) {}
        fn kind(&self) -> &'static str {
            "unlisted"
        }
    }
    assert!(delete_profile_namespace(&Unlisted, A).is_err());
}

#[test]
fn concurrent_reads_adopt_a_legacy_item_once() {
    let inner = Mem::with(&[("token", "legacy")]);
    let first = Arc::new(profile(&inner, FIRST, true));
    std::thread::scope(|s| {
        for _ in 0..8 {
            let first = first.clone();
            s.spawn(move || assert_eq!(first.get("token").as_deref(), Some("legacy")));
        }
    });
    assert_eq!(inner.keys(), ["p_personal.token"]);
}

#[test]
fn a_file_vault_lists_and_deletes_a_namespace_in_one_write() {
    let dir = tempfile::tempdir().unwrap();
    let file: Arc<dyn Vault> = Arc::new(FileVault::new(dir.path().join("secrets.json")));
    file.set("token", "legacy").unwrap();
    let (a, first) =
        (ProfileVault::new(file.clone(), A, false).unwrap(), ProfileVault::new(file.clone(), FIRST, true).unwrap());
    assert!(crate::put(&a, "tokens", &"y".repeat(crate::PIECE + 1)));
    assert_eq!(first.get("token").as_deref(), Some("legacy"));
    assert_eq!(file.names(&format!("{A}.")).unwrap(), [format!("{A}.tokens"), format!("{A}.tokens#1")]);
    assert_eq!(delete_profile_namespace(&*file, A), Ok(2));
    assert_eq!(file.names("").unwrap(), ["p_personal.token"]);
    file.delete_all(&["p_personal.token".into(), "absent".into()]);
    assert!(file.names("").unwrap().is_empty());
}

/// The real Credential Manager, under a throwaway service no Nekko Agent
/// build uses and profile ids of its own, removed on the way out. Ignored by
/// default: CI runners may have no credential store for their logon session.
/// Run it with `cargo test -p nekko-vault -- --ignored credential_manager`.
#[cfg(windows)]
#[test]
#[ignore = "writes disposable items to this account's Windows Credential Manager"]
fn credential_manager_lists_and_deletes_one_namespace() {
    let run = format!(
        "{}{}",
        std::process::id(),
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
    );
    let service = format!("dev.nekkolabs.nekko-vault-test.{run}");
    let other_service = format!("{service}-other");
    let (a, b) = (format!("p_t{run}a"), format!("p_t{run}b"));
    let vault: Arc<dyn Vault> = Arc::new(crate::KeychainVault { service: service.clone() });
    let other = crate::KeychainVault { service: other_service.clone() };

    struct Cleanup(Vec<(String, String)>);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            for (service, name) in &self.0 {
                if let Ok(e) = keyring::Entry::new(service, name) {
                    let _ = e.delete_credential();
                }
            }
        }
    }
    let mut names = vec![format!("{a}.token"), format!("{b}.token"), format!("{run}legacy")];
    names.extend((0..3).map(|i| crate::piece(&format!("{a}.tokens"), i)));
    let mut cleanup: Vec<(String, String)> = names.iter().map(|n| (service.clone(), n.clone())).collect();
    cleanup.push((other_service.clone(), format!("{a}.token")));
    let _cleanup = Cleanup(cleanup);

    let pa = ProfileVault::new(vault.clone(), &a, false).unwrap();
    let pb = ProfileVault::new(vault.clone(), &b, false).unwrap();
    vault.set(&format!("{run}legacy"), "synthetic legacy").unwrap();
    pa.set("token", "synthetic a").unwrap();
    pb.set("token", "synthetic b").unwrap();
    assert!(crate::put(&pa, "tokens", &"z".repeat(crate::PIECE * 2 + 1)));
    other.set(&format!("{a}.token"), "another service's").unwrap();

    let mut listed = pa.names("").unwrap();
    listed.sort();
    assert_eq!(listed, ["token", "tokens", "tokens#1", "tokens#2"]);
    assert!(vault.names("").is_err(), "never lists the whole store");
    assert_eq!(delete_profile_namespace(&*vault, &a), Ok(4));
    assert_eq!(pa.get("token"), None);
    assert_eq!(crate::get(&pa, "tokens"), None);
    assert_eq!(pb.get("token").as_deref(), Some("synthetic b"));
    assert_eq!(vault.get(&format!("{run}legacy")).as_deref(), Some("synthetic legacy"));
    assert_eq!(other.get(&format!("{a}.token")).as_deref(), Some("another service's"));
    drop(_cleanup);
    assert_eq!(vault.names(&format!("p_t{run}")), Ok(Vec::new()), "the test leaves nothing behind");
    assert_eq!(other.names(&format!("p_t{run}")), Ok(Vec::new()));
    assert_eq!(vault.get(&format!("{run}legacy")), None);
}
