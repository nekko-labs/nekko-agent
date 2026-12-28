use super::*;
use std::fs;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::sync::Barrier;

const ROOM: Budget = Budget { max_bytes: 1 << 30, min_free_bytes: 0 };
const WRITE: u64 = 128 * 1024;

fn fixture() -> (tempfile::TempDir, PathBuf, DependencyStorage) {
    let temp = tempfile::tempdir().unwrap();
    let namespace = temp.path().canonicalize().unwrap().join("repo-scope");
    let store = DependencyStorage::open(&namespace, ROOM).unwrap();
    (temp, namespace, store)
}

fn seed(store: &DependencyStorage, key: &str, bytes: usize) -> PathBuf {
    let lease = store.reserve_write(key, WRITE).unwrap();
    let path = lease.path().unwrap().to_owned();
    fs::create_dir(path.join("nested")).unwrap();
    fs::write(path.join("nested/package"), vec![42; bytes]).unwrap();
    lease.finish().unwrap();
    path
}

fn last_used(store: &DependencyStorage, key: &str, age: Duration) {
    store
        .0
        .dir
        .open_control(&Key::new(key).unwrap().owner())
        .unwrap()
        .unwrap()
        .set_modified(SystemTime::now() - age)
        .unwrap();
}

#[test]
fn measures_only_owned_payloads_and_preserves_sibling_scopes() {
    let (_temp, namespace, store) = fixture();
    let sibling = DependencyStorage::open(&namespace.with_file_name("other-scope"), ROOM).unwrap();
    let other = seed(&sibling, "same", 4000);
    fs::create_dir(namespace.join("unknown.data")).unwrap();
    fs::write(namespace.join("unknown.data/keep"), b"unmanaged").unwrap();
    let path = seed(&store, "same", 1200);
    let status = store.status().unwrap();
    assert_eq!(status.usage.logical_bytes, 1200);
    assert!(status.usage.charged_bytes >= status.usage.allocated_bytes);
    assert!(status.usage.charged_bytes >= 1200);
    assert_eq!(status.idle_slots, 1);
    assert_eq!(status.unavailable_slots, 0);
    assert!(matches!(store.reserve_write("unknown", WRITE), Err(StorageError::Unsafe)));
    assert!(matches!(store.lease_existing("unknown"), Err(StorageError::Missing)));
    let eviction = store.evict_idle(Cleanup::AllIdle).unwrap();
    assert_eq!(eviction.removed_slots, 1);
    assert_eq!(eviction.removed_charge_bytes, status.usage.charged_bytes);
    assert!(!path.exists());
    assert_eq!(fs::read(namespace.join("unknown.data/keep")).unwrap(), b"unmanaged");
    assert!(other.join("nested/package").exists());
}

#[test]
fn does_not_initialize_existing_foreign_namespace_or_follow_ancestors() {
    let (_temp, namespace, store) = fixture();
    let foreign = namespace.with_file_name("foreign");
    fs::create_dir(&foreign).unwrap();
    fs::set_permissions(&foreign, fs::Permissions::from_mode(0o700)).unwrap();
    assert!(matches!(DependencyStorage::open(&foreign, ROOM), Err(StorageError::Unsafe)));
    assert_eq!(fs::read_dir(&foreign).unwrap().count(), 0);
    let via_link = namespace.with_file_name("alias");
    symlink(&foreign, &via_link).unwrap();
    assert!(DependencyStorage::open(&via_link, ROOM).is_err());
    assert!(DependencyStorage::open(&via_link.join("namespace"), ROOM).is_err());
    assert!(!foreign.join("namespace").exists());
    for bad in ["../scope", "a/b", "C:\\scope", "a.b", "", "Upper"] {
        assert!(matches!(store.reserve_write(bad, WRITE), Err(StorageError::InvalidKey)));
    }
    assert!(matches!(store.reserve_write("valid", 0), Err(StorageError::InvalidReservation)));
}

#[test]
fn simultaneous_writers_cannot_double_spend_and_clear_skips_lease() {
    let (_temp, namespace, store) = fixture();
    store.set_budget(Budget { max_bytes: WRITE + 16 * 1024, min_free_bytes: 0 }).unwrap();
    let barrier = Barrier::new(3);
    let (first, second) = std::thread::scope(|scope| {
        let a = scope.spawn(|| {
            barrier.wait();
            store.reserve_write("one", WRITE)
        });
        let b = scope.spawn(|| {
            barrier.wait();
            store.reserve_write("two", WRITE)
        });
        barrier.wait();
        (a.join().unwrap(), b.join().unwrap())
    });
    let lease = match (first, second) {
        (Ok(lease), Err(StorageError::BudgetExceeded)) | (Err(StorageError::BudgetExceeded), Ok(lease)) => lease,
        _ => panic!("the same budget was not shared by both writers"),
    };
    assert!(matches!(DependencyStorage::open(&namespace, ROOM), Err(StorageError::Busy)));
    let key = lease.key.as_ref().unwrap().0.clone();
    assert!(matches!(store.lease_existing(&key), Err(StorageError::Busy)));
    assert!(matches!(store.discard_interrupted(&key), Err(StorageError::Busy)));
    assert_eq!(store.status().unwrap().reserved_bytes, WRITE);
    assert_eq!(store.evict_idle(Cleanup::AllIdle).unwrap().removed_slots, 0);
    assert!(lease.path().unwrap().is_dir());
    drop(lease);
    assert_eq!(store.status().unwrap().reserved_bytes, 0);
    assert_eq!(store.evict_idle(Cleanup::AllIdle).unwrap().removed_slots, 1);
}

#[test]
fn pressure_uses_lru_and_age_persists_across_reopen() {
    let (_temp, namespace, store) = fixture();
    let oldest = seed(&store, "oldest", 20_000);
    let middle = seed(&store, "middle", 20_000);
    let newest = seed(&store, "newest", 20_000);
    last_used(&store, "oldest", Duration::from_secs(600));
    last_used(&store, "middle", Duration::from_secs(300));
    last_used(&store, "newest", Duration::from_secs(120));
    store.lease_existing("oldest").unwrap().finish().unwrap();
    let usage = store.status().unwrap().usage.charged_bytes;
    drop(store);
    let store = DependencyStorage::open(&namespace, Budget { max_bytes: usage - 5000, min_free_bytes: 0 }).unwrap();
    assert_eq!(store.evict_idle(Cleanup::OverBudget).unwrap().removed_slots, 1);
    assert!(!middle.exists());
    assert!(oldest.exists() && newest.exists());
    assert_eq!(store.evict_idle(Cleanup::OlderThan(Duration::from_secs(60))).unwrap().removed_slots, 1);
    assert!(!newest.exists() && oldest.exists());
}

#[test]
fn admission_reclaims_lru_but_not_its_own_payload() {
    let (_temp, _namespace, store) = fixture();
    let older = seed(&store, "older", 20_000);
    let own = seed(&store, "own", 20_000);
    last_used(&store, "own", Duration::from_secs(600));
    let charge = store.status().unwrap().usage.charged_bytes;
    store.set_budget(Budget { max_bytes: charge, min_free_bytes: 0 }).unwrap();
    assert!(matches!(store.reserve_write("own", charge), Err(StorageError::BudgetExceeded)));
    assert!(older.exists());
    let lease = store.reserve_write("own", 1024).unwrap();
    assert!(own.join("nested/package").exists());
    assert!(!older.exists());
    assert_eq!(lease.path().unwrap(), own);
}

#[test]
fn low_disk_denies_writes_and_reserves_outstanding_growth() {
    let (_temp, namespace, mut store) = fixture();
    let path = seed(&store, "only", 10);
    Arc::get_mut(&mut store.0).unwrap().available_bytes = |_| Ok(WRITE * 2);
    store.set_budget(Budget { max_bytes: ROOM.max_bytes, min_free_bytes: WRITE + 1 }).unwrap();
    assert!(matches!(store.reserve_write("only", WRITE), Err(StorageError::VolumeReserve)));
    assert!(path.exists());
    let read = store.lease_existing("only").unwrap();
    assert_eq!(fs::read_dir(namespace).unwrap().count(), 4);
    let first = store.reserve_write("one", WRITE / 2).unwrap();
    assert!(matches!(store.reserve_write("two", WRITE / 2), Err(StorageError::VolumeReserve)));
    assert_eq!(store.status().unwrap().reserved_bytes, WRITE / 2);
    first.finish().unwrap();
    read.finish().unwrap();
}

#[test]
fn refuses_symlinks_hardlinks_and_special_files_before_any_removal() {
    let (temp, _namespace, store) = fixture();
    let outside = temp.path().join("external");
    fs::write(&outside, b"keep").unwrap();
    let linked = seed(&store, "linked", 32);
    let hard = seed(&store, "hard", 64);
    let special = seed(&store, "special", 32);
    symlink(&outside, linked.join("a-link")).unwrap();
    fs::hard_link(&outside, hard.join("a-hardlink")).unwrap();
    let _socket = std::os::unix::net::UnixListener::bind(special.join("s")).unwrap();
    assert_eq!(store.status().unwrap().unavailable_slots, 3);
    assert!(matches!(store.reserve_write("new", WRITE), Err(StorageError::Unsafe)));
    for key in ["linked", "hard", "special"] {
        assert!(store.lease_existing(key).is_err());
    }
    assert_eq!(store.evict_idle(Cleanup::AllIdle).unwrap().removed_slots, 0);
    assert!(linked.join("nested/package").exists());
    assert!(hard.join("nested/package").exists());
    assert!(special.join("nested/package").exists());
    assert_eq!(fs::read(&outside).unwrap(), b"keep");
}

#[test]
fn refuses_replaced_owned_payload_and_namespace() {
    let (_temp, namespace, store) = fixture();
    let payload = seed(&store, "key", 20);
    let moved = namespace.join("moved");
    fs::rename(&payload, &moved).unwrap();
    fs::create_dir(&payload).unwrap();
    fs::set_permissions(&payload, fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(payload.join("keep"), b"replacement").unwrap();
    assert_eq!(store.status().unwrap().unavailable_slots, 1);
    assert_eq!(store.evict_idle(Cleanup::AllIdle).unwrap().removed_slots, 0);
    assert!(payload.join("keep").exists());
    assert!(moved.join("nested/package").exists());
    drop(store);
    let store = DependencyStorage::open(&namespace, ROOM).unwrap();
    fs::rename(&namespace, namespace.with_file_name("moved-scope")).unwrap();
    let replacement = DependencyStorage::open(&namespace, ROOM).unwrap();
    let new = seed(&replacement, "key", 20);
    assert!(matches!(store.evict_idle(Cleanup::AllIdle), Err(StorageError::Unsafe)));
    assert!(new.join("nested/package").exists());
}

#[test]
fn interrupted_slot_is_protected_until_supervisor_discards_it() {
    let (_temp, namespace, store) = fixture();
    let path = seed(&store, "partial", 400);
    // Model a crash after the durable marker was written; don't run Lease::drop.
    store.0.mark_active(&Key::new("partial").unwrap()).unwrap();
    drop(store);
    let store = DependencyStorage::open(&namespace, ROOM).unwrap();
    assert_eq!(store.status().unwrap().unavailable_slots, 1);
    assert!(matches!(store.lease_existing("partial"), Err(StorageError::Unsafe)));
    assert_eq!(store.evict_idle(Cleanup::AllIdle).unwrap().removed_slots, 0);
    assert!(matches!(store.reserve_write("other", WRITE), Err(StorageError::Unsafe)));
    assert!(path.is_dir());
    store.discard_interrupted("partial").unwrap();
    assert!(!path.exists());
    assert_eq!(store.status().unwrap().unavailable_slots, 0);
    assert!(store.reserve_write("partial", WRITE).is_ok());
}

#[test]
fn cancellation_can_leave_incomplete_writes_unavailable() {
    let (_temp, _namespace, store) = fixture();
    let lease = store.reserve_write("unfinished", WRITE).unwrap();
    let path = lease.path().unwrap().to_owned();
    fs::write(path.join("partial"), b"data").unwrap();
    lease.invalidate().unwrap();
    let status = store.status().unwrap();
    assert_eq!((status.active_slots, status.reserved_bytes, status.unavailable_slots), (0, 0, 1));
    assert!(matches!(store.lease_existing("unfinished"), Err(StorageError::Unsafe)));
    store.discard_interrupted("unfinished").unwrap();
    assert!(!path.exists());
}

#[test]
fn refuses_a_copied_namespace_header_and_renamed_slot_ownership() {
    let (_temp, namespace, store) = fixture();
    let foreign = namespace.with_file_name("copy");
    fs::create_dir(&foreign).unwrap();
    fs::set_permissions(&foreign, fs::Permissions::from_mode(0o700)).unwrap();
    fs::copy(namespace.join(LOCK), foreign.join(LOCK)).unwrap();
    assert!(matches!(DependencyStorage::open(&foreign, ROOM), Err(StorageError::Unsafe)));
    let path = seed(&store, "old", 1024);
    fs::rename(path, namespace.join("new.data")).unwrap();
    fs::rename(namespace.join("old.owner"), namespace.join("new.owner")).unwrap();
    assert!(matches!(store.lease_existing("new"), Err(StorageError::Unsafe)));
    assert_eq!(store.evict_idle(Cleanup::AllIdle).unwrap().removed_slots, 0);
    assert!(namespace.join("new.data/nested/package").is_file());
}

#[test]
fn eviction_rechecks_a_slot_after_selection() {
    let (temp, _namespace, store) = fixture();
    let path = seed(&store, "candidate", 20);
    let outside = temp.path().join("neighbor");
    fs::write(&outside, b"keep").unwrap();
    let state = store.0.state().unwrap();
    let snapshot = store.0.snapshot(&state).unwrap();
    assert_eq!(snapshot.idle.len(), 1);
    symlink(&outside, path.join("late-link")).unwrap();
    assert!(store.0.evict(&snapshot.idle[0]).is_err());
    assert!(path.join("nested/package").exists());
    assert_eq!(fs::read(&outside).unwrap(), b"keep");
}

#[test]
fn process_exit_preserves_interruption_marker_and_releases_namespace_lock() {
    const CHILD_NAMESPACE: &str = "NEKKOD_TEST_DEPENDENCY_STORAGE_CHILD_NAMESPACE";
    if let Some(namespace) = std::env::var_os(CHILD_NAMESPACE) {
        let store = DependencyStorage::open(Path::new(&namespace), ROOM).unwrap();
        let lease = store.reserve_write("interrupted", WRITE).unwrap();
        fs::write(lease.path().unwrap().join("partial"), b"not ready").unwrap();
        std::process::exit(27); // Do not run destructors.
    }
    let (_temp, namespace, store) = fixture();
    drop(store);
    let child = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "dependency_storage::tests::process_exit_preserves_interruption_marker_and_releases_namespace_lock",
        ])
        .env(CHILD_NAMESPACE, &namespace)
        .output()
        .unwrap();
    assert_eq!(child.status.code(), Some(27), "{}", String::from_utf8_lossy(&child.stderr));
    let store = DependencyStorage::open(&namespace, ROOM).unwrap();
    assert_eq!(store.status().unwrap().unavailable_slots, 1);
    assert!(matches!(store.lease_existing("interrupted"), Err(StorageError::Unsafe)));
    assert_eq!(store.evict_idle(Cleanup::AllIdle).unwrap().removed_slots, 0);
    store.discard_interrupted("interrupted").unwrap();
    assert_eq!(store.status().unwrap().unavailable_slots, 0);
}
