use super::*;
use std::collections::BTreeMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

/// An in-memory vault that counts saves; `racer` stands in for a second
/// creator whose key lands in place of ours.
#[derive(Default)]
struct FakeVault {
    items: Mutex<BTreeMap<String, String>>,
    sets: AtomicUsize,
    refuse: bool,
    racer: Option<String>,
}

impl Vault for FakeVault {
    fn get(&self, name: &str) -> Option<String> {
        self.items.lock().unwrap().get(name).cloned()
    }
    fn set(&self, name: &str, value: &str) -> std::result::Result<(), String> {
        if self.refuse {
            return Err("locked".into());
        }
        self.sets.fetch_add(1, Ordering::SeqCst);
        let value = self.racer.clone().unwrap_or_else(|| value.to_string());
        self.items.lock().unwrap().insert(name.into(), value);
        Ok(())
    }
    fn delete(&self, name: &str) {
        self.items.lock().unwrap().remove(name);
    }
    fn kind(&self) -> &'static str {
        "fake"
    }
}

fn sealer() -> Sealer {
    Sealer::open_or_create(&FakeVault::default()).unwrap()
}

/// Bytes that look like nothing in particular, `len` long.
fn data(len: usize) -> Vec<u8> {
    (0..len).map(|i| (i * 31 % 251) as u8).collect()
}

const SECRET: &[u8] = b"canary-7f3a: the profile B secret";

#[test]
fn round_trips_every_size_around_a_chunk() {
    let s = sealer();
    for len in [0, 1, 100, CHUNK - 1, CHUNK, CHUNK + 1, 2 * CHUNK, 3 * CHUNK + 17] {
        let plain = data(len);
        let sealed = s.seal("sessions/a.json", &plain);
        assert!(is_sealed(&sealed));
        let chunks = len.div_ceil(CHUNK).max(1);
        assert_eq!(sealed.len(), HEADER_LEN + len + chunks * TAG_LEN, "len {len}");
        assert_eq!(s.open("sessions/a.json", &sealed).unwrap(), plain, "len {len}");
    }
}

#[test]
fn the_ciphertext_does_not_contain_the_plaintext_and_differs_per_write() {
    let s = sealer();
    let a = s.seal("memory/n.md", SECRET);
    let b = s.seal("memory/n.md", SECRET);
    assert_ne!(a, b);
    assert!(!a.windows(SECRET.len()).any(|w| w == SECRET));
}

#[test]
fn streaming_matches_the_in_memory_format() {
    let s = sealer();
    for len in [0, 5, CHUNK, CHUNK + 1, 2 * CHUNK + 3] {
        let plain = data(len);
        let mut sealed = Vec::new();
        // A reader that hands out a few bytes at a time.
        let mut reader = io::BufReader::with_capacity(7, &plain[..]);
        assert_eq!(s.seal_stream("x", &mut reader, &mut sealed).unwrap(), len as u64);
        assert_eq!(s.open("x", &sealed).unwrap(), plain);
        let mut out = Vec::new();
        assert_eq!(s.open_stream("x", &mut &s.seal("x", &plain)[..], &mut out).unwrap(), len as u64);
        assert_eq!(out, plain);
    }
}

#[test]
fn a_flipped_byte_anywhere_fails_cleanly() {
    let s = sealer();
    let sealed = s.seal("settings.json", &data(CHUNK + 50));
    let spots = [0, 4, 5, 12, 13, 44, HEADER_LEN, HEADER_LEN + 1000, HEADER_LEN + CHUNK + 3, sealed.len() - 1];
    for at in spots {
        let mut bad = sealed.clone();
        bad[at] ^= 0x01;
        let err = s.open("settings.json", &bad).unwrap_err();
        let expected = match at {
            0..4 => matches!(err, Error::NotSealed),
            4 => matches!(err, Error::UnsupportedVersion(0)),
            5..13 => matches!(err, Error::WrongKey),
            _ => matches!(err, Error::Unauthentic),
        };
        assert!(expected, "byte {at}: {err:?}");
        let mut out = Vec::new();
        assert!(s.open_stream("settings.json", &mut &bad[..], &mut out).is_err(), "stream, byte {at}");
    }
}

#[test]
fn a_file_opened_under_another_label_fails() {
    let s = sealer();
    let a = s.seal("sessions/a.json", b"chat a");
    let b = s.seal("sessions/b.json", b"chat b");
    assert!(matches!(s.open("sessions/b.json", &a), Err(Error::Unauthentic)));
    assert!(matches!(s.open("sessions/a.json", &b), Err(Error::Unauthentic)));
    // The label is length-prefixed, so splitting it differently does not collide.
    let c = s.seal("ab", b"x");
    assert!(matches!(s.open("a", &c), Err(Error::Unauthentic)));
}

#[test]
fn chunks_cannot_be_swapped_between_files_or_reordered() {
    let s = sealer();
    let a = s.seal("f", &data(2 * CHUNK + 10));
    let b = s.seal("f", &data(2 * CHUNK + 10));
    let full = CHUNK + TAG_LEN;
    // Chunk 1 of `b` in `a`.
    let mut mixed = a.clone();
    mixed[HEADER_LEN + full..HEADER_LEN + 2 * full].copy_from_slice(&b[HEADER_LEN + full..HEADER_LEN + 2 * full]);
    assert!(matches!(s.open("f", &mixed), Err(Error::Unauthentic)));
    // Chunks 0 and 1 of `a` swapped.
    let mut swapped = a.clone();
    let (c0, c1) = (a[HEADER_LEN..HEADER_LEN + full].to_vec(), a[HEADER_LEN + full..HEADER_LEN + 2 * full].to_vec());
    swapped[HEADER_LEN..HEADER_LEN + full].copy_from_slice(&c1);
    swapped[HEADER_LEN + full..HEADER_LEN + 2 * full].copy_from_slice(&c0);
    assert!(matches!(s.open("f", &swapped), Err(Error::Unauthentic)));
}

#[test]
fn truncated_or_extended_files_fail() {
    let s = sealer();
    let sealed = s.seal("f", &data(2 * CHUNK + 10));
    let full = CHUNK + TAG_LEN;
    let cuts = [
        0,
        3,
        4,
        5,
        12,
        HEADER_LEN - 1,
        HEADER_LEN,
        HEADER_LEN + 15,
        HEADER_LEN + full,     // a clean cut after chunk 0
        HEADER_LEN + 2 * full, // after chunk 1
        sealed.len() - 1,
    ];
    for cut in cuts {
        let err = s.open("f", &sealed[..cut]).unwrap_err();
        assert!(matches!(err, Error::NotSealed | Error::Unauthentic), "cut at {cut}: {err:?}");
        let mut out = Vec::new();
        assert!(s.open_stream("f", &mut &sealed[..cut], &mut out).is_err(), "stream, cut at {cut}");
    }
    let mut longer = sealed.clone();
    longer.extend_from_slice(&[0; TAG_LEN]);
    assert!(matches!(s.open("f", &longer), Err(Error::Unauthentic)));
    // An empty file's single final chunk cannot be dropped either.
    let empty = s.seal("f", b"");
    assert!(matches!(s.open("f", &empty[..HEADER_LEN]), Err(Error::Unauthentic)));
}

#[test]
fn a_different_key_is_told_apart_from_damage() {
    let a = sealer();
    let b = sealer();
    let sealed = a.seal("f", SECRET);
    let err = b.open("f", &sealed).unwrap_err();
    assert!(matches!(err, Error::WrongKey));
    assert!(err.to_string().contains("this profile's data key is missing or was replaced"));
    // A forged header carrying b's key id still fails authentication.
    let mut forged = sealed.clone();
    forged[5..13].copy_from_slice(&b.key_id);
    assert!(matches!(b.open("f", &forged), Err(Error::Unauthentic)));
}

#[test]
fn errors_never_carry_plaintext() {
    let s = sealer();
    let mut sealed = s.seal("f", SECRET);
    let last = sealed.len() - 1;
    sealed[last] ^= 1;
    let err = s.open("f", &sealed).unwrap_err();
    let shown = format!("{err} {err:?}");
    assert!(!shown.contains("canary"), "{shown}");
    assert!(!format!("{s:?}").contains(&B64.encode(s.key.0)));
}

#[test]
fn a_new_version_is_refused_not_passed_through() {
    let s = sealer();
    let mut sealed = s.seal("f", b"x");
    sealed[4] = 2;
    assert!(matches!(s.open("f", &sealed), Err(Error::UnsupportedVersion(2))));
}

#[test]
fn plain_files_pass_through_and_sealed_files_open() {
    let dir = tempfile::tempdir().unwrap();
    let s = sealer();
    let plain = dir.path().join("settings.json");
    std::fs::write(&plain, br#"{"theme":"dusk"}"#).unwrap();
    let (bytes, stored) = s.read_file_with_state(&plain, "settings.json").unwrap();
    assert_eq!((bytes.as_slice(), stored), (&br#"{"theme":"dusk"}"#[..], Stored::Plain));
    // Empty and non-UTF-8 plain files too.
    std::fs::write(&plain, b"").unwrap();
    assert_eq!(s.read_file(&plain, "settings.json").unwrap(), b"");
    std::fs::write(&plain, [0x89, b'P', b'N', b'G']).unwrap();
    assert_eq!(s.read_file(&plain, "settings.json").unwrap(), [0x89, b'P', b'N', b'G']);

    s.write_file_atomic(&plain, "settings.json", SECRET).unwrap();
    let raw = std::fs::read(&plain).unwrap();
    assert!(is_sealed(&raw));
    assert_eq!(s.read_file_with_state(&plain, "settings.json").unwrap(), (SECRET.to_vec(), Stored::Sealed));
    // `open` itself never passes plain bytes through.
    assert!(matches!(s.open("settings.json", br#"{"a":1}"#), Err(Error::NotSealed)));
    let missing = s.read_file(&dir.path().join("nope.json"), "nope.json").unwrap_err();
    assert!(matches!(&missing, Error::Io { source, .. } if source.kind() == io::ErrorKind::NotFound));
}

fn leftovers(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> =
        std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    names
}

/// A reader that yields `good` bytes, then fails.
struct Failing {
    good: usize,
}

impl Read for Failing {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.good == 0 {
            return Err(io::Error::other("disk went away"));
        }
        let n = buf.len().min(self.good);
        buf[..n].fill(b'z');
        self.good -= n;
        Ok(n)
    }
}

#[test]
fn a_failed_write_leaves_the_old_file_and_no_partial_one() {
    let dir = tempfile::tempdir().unwrap();
    let s = sealer();
    let path = dir.path().join("sessions").join("a.json");
    s.write_file_atomic(&path, "sessions/a.json", b"old chat").unwrap();
    let before = std::fs::read(&path).unwrap();
    // Fails after more than a chunk has been sealed into the temp file.
    let err = s.write_file_atomic_from(&path, "sessions/a.json", &mut Failing { good: CHUNK + 10 }).unwrap_err();
    assert!(err.to_string().contains("disk went away"));
    assert_eq!(std::fs::read(&path).unwrap(), before);
    assert_eq!(leftovers(path.parent().unwrap()), ["a.json"]);
    assert_eq!(s.read_file(&path, "sessions/a.json").unwrap(), b"old chat");

    // A rename that cannot happen (a folder in the way) leaves nothing either.
    let blocked = dir.path().join("blocked");
    std::fs::create_dir(&blocked).unwrap();
    std::fs::write(blocked.join("inside"), b"keep").unwrap();
    assert!(s.write_file_atomic(&blocked, "blocked", b"x").is_err());
    assert_eq!(leftovers(dir.path()), ["blocked", "sessions"]);
    assert_eq!(leftovers(&blocked), ["inside"]);
}

#[test]
fn a_large_write_streams_and_reads_back() {
    let dir = tempfile::tempdir().unwrap();
    let s = sealer();
    let path = dir.path().join("big.json");
    let plain = data(5 * CHUNK + 123);
    s.write_file_atomic_from(&path, "big.json", &mut &plain[..]).unwrap();
    assert_eq!(s.read_file(&path, "big.json").unwrap(), plain);
    assert_eq!(leftovers(dir.path()), ["big.json"]);
}

#[cfg(unix)]
#[test]
fn sealed_files_are_owner_only() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("f");
    sealer().write_file_atomic(&path, "f", b"x").unwrap();
    assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
}

#[test]
fn the_key_is_made_once_and_reused() {
    let vault = FakeVault::default();
    let first = Sealer::open_or_create(&vault).unwrap();
    let sealed = first.seal("f", SECRET);
    let second = Sealer::open_or_create(&vault).unwrap();
    let third = Sealer::open_existing(&vault).unwrap();
    assert_eq!(vault.sets.load(Ordering::SeqCst), 1);
    assert_eq!(second.open("f", &sealed).unwrap(), SECRET);
    assert_eq!(third.open("f", &sealed).unwrap(), SECRET);
    let stored = vault.get(KEY_NAME).unwrap();
    assert_eq!(B64.decode(&stored).unwrap().len(), 32);
}

#[test]
fn a_missing_key_is_a_clear_error() {
    let vault = FakeVault::default();
    let err = Sealer::open_existing(&vault).unwrap_err();
    assert!(matches!(err, Error::MissingKey));
    assert_eq!(err.to_string(), "this profile's data key is missing");
    assert_eq!(vault.sets.load(Ordering::SeqCst), 0);

    // A key lost after sealing: a new one opens nothing, and says why.
    let sealed = Sealer::open_or_create(&vault).unwrap().seal("f", SECRET);
    vault.delete(KEY_NAME);
    let replaced = Sealer::open_or_create(&vault).unwrap();
    assert!(matches!(replaced.open("f", &sealed), Err(Error::WrongKey)));
}

#[test]
fn an_unreadable_key_is_never_replaced() {
    let vault = FakeVault::default();
    vault.items.lock().unwrap().insert(KEY_NAME.into(), "not a key".into());
    assert!(matches!(Sealer::open_or_create(&vault), Err(Error::KeyUnreadable)));
    vault.items.lock().unwrap().insert(KEY_NAME.into(), B64.encode([7u8; 16]));
    assert!(matches!(Sealer::open_or_create(&vault), Err(Error::KeyUnreadable)));
    assert_eq!(vault.sets.load(Ordering::SeqCst), 0);
    assert_eq!(vault.get(KEY_NAME).unwrap(), B64.encode([7u8; 16]));
}

#[test]
fn a_vault_that_refuses_the_key_is_an_error() {
    let vault = FakeVault { refuse: true, ..Default::default() };
    let err = Sealer::open_or_create(&vault).unwrap_err();
    assert!(matches!(err, Error::Vault(_)));
    assert!(err.to_string().contains("locked"));
}

#[test]
fn a_racing_creator_s_key_is_the_one_used() {
    let theirs = Sealer::from_key(DataKey([9; 32]));
    let vault = FakeVault { racer: Some(B64.encode([9u8; 32])), ..Default::default() };
    let ours = Sealer::open_or_create(&vault).unwrap();
    assert_eq!(ours.open("f", &theirs.seal("f", SECRET)).unwrap(), SECRET);
}
