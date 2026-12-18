//! Per-chat plugin storage (#5069): scoping, ids, limits, removal and disabling.

use nekko_plugins::chat_store::{ChatCode, MAX_CHAT_BYTES, MAX_KEYS, MAX_VALUE_BYTES, is_chat_id, is_chat_key};
use nekko_plugins::{Outcome, Package, Store, read_package};
use serde_json::json;
use std::io::{Cursor, Write};
#[cfg(unix)]
use std::os::unix::fs::{symlink as symlink_dir, symlink as symlink_file};
#[cfg(windows)]
use std::os::windows::fs::{symlink_dir, symlink_file};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use zip::write::SimpleFileOptions;

fn scratch() -> PathBuf {
    static N: AtomicUsize = AtomicUsize::new(0);
    let dir = std::env::temp_dir().join(format!(
        "nekko-chat-store-{}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::SeqCst)
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// A Style plugin (no code, so it needs no sandbox to install), with `id`.
fn package(id: &str) -> Package {
    let manifest = format!(
        r##"{{ "format": 2, "kind": "plugin", "id": "{id}", "name": "Notes", "version": "1.0.0", "contributes": {{ "themes": [{{ "id": "calm", "label": "Calm", "mode": "light", "accent": "#5a2352", "accent2": "#8a4a7f" }}] }} }}"##
    );
    let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
    w.start_file("nekko.json", SimpleFileOptions::default()).unwrap();
    w.write_all(manifest.as_bytes()).unwrap();
    w.start_file("themes/calm.json", SimpleFileOptions::default()).unwrap();
    w.write_all(b"{}").unwrap();
    read_package(Cursor::new(w.finish().unwrap().into_inner()), &[]).unwrap()
}

/// A store with each of `ids` installed (approving its fingerprint, as the person would).
fn installed_all(ids: &[&str]) -> (Store, PathBuf) {
    let dir = scratch();
    let store = Store::new(&dir);
    for id in ids {
        let pkg = package(id);
        let Outcome::NeedsApproval { inspection } = store.install(&pkg, None).unwrap() else {
            panic!("expected approval")
        };
        store.install(&pkg, Some(&inspection.fingerprint)).unwrap();
    }
    (store, dir)
}

fn installed(id: &str) -> (Store, PathBuf) {
    installed_all(&[id])
}

const PLUGIN: &str = "com.example.notes";
const OTHER: &str = "com.example.other";

#[test]
fn a_value_is_kept_per_chat_and_per_plugin() {
    let (store, _dir) = installed_all(&[PLUGIN, OTHER]);
    store.chat_set(PLUGIN, "chatA", "counter", json!(3)).unwrap();
    assert_eq!(store.chat_get(PLUGIN, "chatA", "counter").unwrap(), json!(3));
    // Another chat sees nothing of it.
    assert_eq!(store.chat_get(PLUGIN, "chatB", "counter").unwrap(), json!(null));
    assert_eq!(store.chat_keys(PLUGIN, "chatB").unwrap(), Vec::<String>::new());
    // Another plugin's folder is its own: the same chat id holds nothing of it.
    assert_eq!(store.chat_get(OTHER, "chatA", "counter").unwrap(), json!(null));
    assert_ne!(store.data_dir_of(PLUGIN), store.data_dir_of(OTHER));
}

#[test]
fn keys_are_listed_sorted_and_a_null_value_deletes_one() {
    let (store, _dir) = installed(PLUGIN);
    store.chat_set(PLUGIN, "chatA", "b", json!("two")).unwrap();
    store.chat_set(PLUGIN, "chatA", "a", json!({ "n": 1 })).unwrap();
    assert_eq!(store.chat_keys(PLUGIN, "chatA").unwrap(), vec!["a", "b"]);
    store.chat_set(PLUGIN, "chatA", "a", json!(null)).unwrap();
    assert_eq!(store.chat_keys(PLUGIN, "chatA").unwrap(), vec!["b"]);
    store.chat_delete(PLUGIN, "chatA", "b").unwrap();
    assert_eq!(store.chat_keys(PLUGIN, "chatA").unwrap(), Vec::<String>::new());
    // Deleting a missing key is not an error.
    store.chat_delete(PLUGIN, "chatA", "missing").unwrap();
}

#[test]
fn a_chat_id_that_could_be_a_path_is_refused() {
    let (store, _dir) = installed(PLUGIN);
    for bad in ["", "../x", "a/b", "a\\b", "a.b", "..", ".", "x y", &"c".repeat(65)] {
        assert!(store.chat_set(PLUGIN, bad, "k", json!(1)).is_err(), "{bad:?} must be refused");
        assert!(store.chat_get(PLUGIN, bad, "k").is_err(), "{bad:?} must be refused");
    }
    assert!(!store.data_dir_of(PLUGIN).join("x.json").exists());
    assert!(is_chat_id("chat-A_1") && !is_chat_id("chat.A"));
}

#[test]
fn a_key_is_checked_like_a_mods_storage_key() {
    let (store, _dir) = installed(PLUGIN);
    assert!(store.chat_set(PLUGIN, "chatA", "../escape", json!(1)).is_err());
    assert!(store.chat_set(PLUGIN, "chatA", "", json!(1)).is_err());
    assert!(store.chat_set(PLUGIN, "chatA", &"k".repeat(65), json!(1)).is_err());
    assert!(store.chat_get(PLUGIN, "chatA", "a/b").is_err());
    assert!(is_chat_key("notes.v1") && !is_chat_key("a b"));
}

#[test]
fn an_unknown_plugin_and_a_plugin_that_is_off_get_nothing() {
    let (store, _dir) = installed(PLUGIN);
    assert!(store.chat_set("com.example.missing", "chatA", "k", json!(1)).is_err());
    assert!(store.chat_set("../etc", "chatA", "k", json!(1)).is_err());
    store.chat_set(PLUGIN, "chatA", "k", json!(1)).unwrap();
    store.set_enabled(PLUGIN, false).unwrap();
    assert!(store.chat_get(PLUGIN, "chatA", "k").is_err(), "a plugin that is off is refused");
    assert!(store.chat_set(PLUGIN, "chatA", "k", json!(2)).is_err());
}

#[test]
fn a_value_over_the_limit_is_refused_and_nothing_is_written() {
    let (store, _dir) = installed(PLUGIN);
    let big = json!("x".repeat(MAX_VALUE_BYTES));
    assert_eq!(store.chat_set(PLUGIN, "chatA", "big", big).unwrap_err().message, "that value is too large");
    assert_eq!(store.chat_keys(PLUGIN, "chatA").unwrap(), Vec::<String>::new());
}

#[test]
fn a_chat_holds_at_most_its_key_and_byte_limits() {
    let (store, _dir) = installed(PLUGIN);
    for i in 0..MAX_KEYS {
        store.chat_set(PLUGIN, "chatA", &format!("k{i}"), json!(i)).unwrap();
    }
    assert_eq!(
        store.chat_set(PLUGIN, "chatA", "one-more", json!(1)).unwrap_err().message,
        "this chat holds too many keys"
    );
    // Replacing an existing key is still allowed at the limit.
    store.chat_set(PLUGIN, "chatA", "k0", json!("again")).unwrap();

    // Values that each fit, together under one chat's byte limit (1 MB), are kept...
    let (store, _dir) = installed(OTHER);
    for i in 0..10 {
        store.chat_set(OTHER, "chatB", &format!("v{i}"), json!("y".repeat(MAX_VALUE_BYTES - 1000))).unwrap();
    }
    // ...and more than that in one chat is refused.
    let mut refused = false;
    for i in 10..40 {
        let v = json!("y".repeat(MAX_VALUE_BYTES - 1000));
        if let Err(e) = store.chat_set(OTHER, "chatB", &format!("v{i}"), v) {
            assert_eq!(e.message, "this chat's data is too large");
            refused = true;
            break;
        }
    }
    assert!(refused, "a chat over {MAX_CHAT_BYTES} bytes must be refused");
    assert_eq!(MAX_CHAT_BYTES, 1024 * 1024);
}

#[cfg(unix)]
#[test]
fn chat_files_and_their_folder_are_private_to_the_owner() {
    use std::os::unix::fs::PermissionsExt;
    let (store, _dir) = installed(PLUGIN);
    store.chat_set(PLUGIN, "chatA", "counter", json!(3)).unwrap();
    let chats = store.data_dir_of(PLUGIN).join("chats");
    let file = chats.join("chatA.json");
    assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
    assert_eq!(std::fs::metadata(&chats).unwrap().permissions().mode() & 0o777, 0o700);
    assert!(!chats.join(".chatA.json.tmp").exists(), "the temporary file is renamed away");
    // A rewrite keeps the mode.
    store.chat_set(PLUGIN, "chatA", "counter", json!(4)).unwrap();
    assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
}

#[test]
fn two_threads_writing_different_keys_to_one_chat_lose_neither() {
    let (store, _dir) = installed(PLUGIN);
    std::thread::scope(|s| {
        for prefix in ["a", "b"] {
            let store = &store;
            s.spawn(move || {
                for i in 0..40 {
                    store.chat_set(PLUGIN, "chatA", &format!("{prefix}{i}"), json!(i)).unwrap();
                }
            });
        }
    });
    let keys = store.chat_keys(PLUGIN, "chatA").unwrap();
    assert_eq!(keys.len(), 80, "every key from both threads survives: {keys:?}");
}

#[test]
fn deleting_a_chat_removes_its_chat_file_in_every_plugin_and_keeps_the_others() {
    let (store, dir) = installed_all(&[PLUGIN, OTHER]);
    for plugin in [PLUGIN, OTHER] {
        store.chat_set(plugin, "chatA", "counter", json!(3)).unwrap();
        store.chat_set(plugin, "chatB", "counter", json!(5)).unwrap();
    }
    nekko_plugins::chat_store::remove_chat_everywhere(&dir, "chatA").unwrap();
    for plugin in [PLUGIN, OTHER] {
        assert_eq!(store.chat_get(plugin, "chatA", "counter").unwrap(), json!(null), "chat A is gone");
        assert_eq!(store.chat_get(plugin, "chatB", "counter").unwrap(), json!(5), "chat B is kept");
    }
    // Nothing left to remove: a no-op, and a bad chat id is too.
    nekko_plugins::chat_store::remove_chat_everywhere(&dir, "chatA").unwrap();
    nekko_plugins::chat_store::remove_chat_everywhere(&dir, "../chatB").unwrap();
    nekko_plugins::chat_store::remove_chat_everywhere(&scratch(), "chatA").unwrap();
    assert_eq!(store.chat_get(PLUGIN, "chatB", "counter").unwrap(), json!(5));
}

#[cfg(unix)]
#[test]
fn removing_a_chat_refuses_a_symlinked_chat_file_and_leaves_it_alone() {
    let (store, dir) = installed(PLUGIN);
    let outside = dir.join("outside.json");
    std::fs::write(&outside, b"{}").unwrap();
    let chats = store.data_dir_of(PLUGIN).join("chats");
    std::fs::create_dir_all(&chats).unwrap();
    symlink_file(&outside, chats.join("chatA.json")).unwrap();
    assert!(nekko_plugins::chat_store::remove_chat_everywhere(&dir, "chatA").is_err());
    assert!(outside.is_file(), "the link's target is never touched");
}

#[test]
fn removing_a_plugin_deletes_its_chat_data_and_turning_it_off_keeps_it() {
    let (store, _dir) = installed(PLUGIN);
    store.chat_set(PLUGIN, "chatA", "counter", json!(3)).unwrap();
    store.set_enabled(PLUGIN, false).unwrap();
    store.set_enabled(PLUGIN, true).unwrap();
    assert_eq!(store.chat_get(PLUGIN, "chatA", "counter").unwrap(), json!(3), "turning it off keeps its data");

    let folder = store.data_dir_of(PLUGIN).join("chats");
    assert!(folder.join("chatA.json").is_file());
    store.remove(PLUGIN).unwrap();
    assert!(!store.data_dir_of(PLUGIN).exists(), "removal deletes the data folder with the plugin");
    assert!(store.chat_get(PLUGIN, "chatA", "counter").is_err());
}

#[test]
fn a_symlink_in_the_chat_folder_is_refused() {
    let (store, dir) = installed(PLUGIN);
    let outside = dir.join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    let chats = store.data_dir_of(PLUGIN).join("chats");
    std::fs::create_dir_all(store.data_dir_of(PLUGIN)).unwrap();
    symlink_dir(&outside, &chats).unwrap();
    assert!(store.chat_set(PLUGIN, "chatA", "k", json!(1)).is_err());
    assert!(std::fs::read_dir(&outside).unwrap().next().is_none(), "nothing is written through the link");
}

/// Each failure names a stable code beside its message (#5109): a plugin can tell a full
/// chat from a too-large value, a bad key, a missing plugin and a refused link.
#[test]
fn a_full_chat_is_full_by_its_key_count_and_by_its_bytes() {
    let (store, _dir) = installed(PLUGIN);
    for i in 0..MAX_KEYS {
        store.chat_set(PLUGIN, "chatA", &format!("k{i}"), json!(i)).unwrap();
    }
    let err = store.chat_set(PLUGIN, "chatA", "one-more", json!(1)).unwrap_err();
    assert_eq!((err.code, err.message.as_str()), (ChatCode::Full, "this chat holds too many keys"));

    // Values of 60 KB each fit one by one, but a chat holds at most 1 MB: the byte cap is `full` too.
    let (store, _dir) = installed(OTHER);
    let mut failure = None;
    for i in 0..20 {
        if let Err(e) = store.chat_set(OTHER, "chatA", &format!("v{i}"), json!("x".repeat(60 * 1024))) {
            failure = Some(e);
            break;
        }
    }
    let err = failure.expect("the chat's byte cap is reached");
    assert_eq!((err.code, err.message.as_str()), (ChatCode::Full, "this chat's data is too large"));
}

#[test]
fn a_full_plugin_is_full_across_its_chats() {
    let (store, _dir) = installed(PLUGIN);
    let mut failure = None;
    // 18 chats of about 1 MB each is more than the plugin's 16 MB, though each chat fits.
    'chats: for c in 0..18 {
        for i in 0..16 {
            let chat = format!("chat{c}");
            if let Err(e) = store.chat_set(PLUGIN, &chat, &format!("v{i}"), json!("x".repeat(60 * 1024))) {
                failure = Some(e);
                break 'chats;
            }
        }
    }
    let err = failure.expect("the plugin's byte cap is reached");
    assert_eq!((err.code, err.message.as_str()), (ChatCode::Full, "this plugin's chat data is too large"));
}

#[test]
fn a_value_over_the_limit_is_too_large() {
    let (store, _dir) = installed(PLUGIN);
    let err = store.chat_set(PLUGIN, "chatA", "big", json!("x".repeat(MAX_VALUE_BYTES))).unwrap_err();
    assert_eq!((err.code, err.message.as_str()), (ChatCode::TooLarge, "that value is too large"));
}

#[test]
fn a_bad_chat_id_or_key_is_bad_key() {
    let (store, _dir) = installed(PLUGIN);
    let chat = store.chat_get(PLUGIN, "../chatA", "counter").unwrap_err();
    assert_eq!(chat.code, ChatCode::BadKey);
    let key = store.chat_get(PLUGIN, "chatA", "a/b").unwrap_err();
    assert_eq!((key.code, key.message.as_str()), (ChatCode::BadKey, "bad key"));
    assert_eq!(store.chat_set(PLUGIN, "chatA", "", json!(1)).unwrap_err().code, ChatCode::BadKey);
    assert_eq!(store.chat_delete(PLUGIN, "chatA", "a b").unwrap_err().code, ChatCode::BadKey);
}

#[test]
fn a_missing_plugin_or_one_that_is_off_is_not_installed() {
    let (store, _dir) = installed(PLUGIN);
    let missing = store.chat_keys(OTHER, "chatA").unwrap_err();
    assert_eq!((missing.code, missing.message.as_str()), (ChatCode::NotInstalled, "that plugin is not installed"));
    store.set_enabled(PLUGIN, false).unwrap();
    let off = store.chat_get(PLUGIN, "chatA", "counter").unwrap_err();
    assert_eq!((off.code, off.message.as_str()), (ChatCode::NotInstalled, "that plugin is off"));
}

#[test]
fn a_symlinked_chat_folder_or_chat_file_is_link() {
    let (store, dir) = installed(PLUGIN);
    let outside = dir.join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::create_dir_all(store.data_dir_of(PLUGIN)).unwrap();
    let chats = store.data_dir_of(PLUGIN).join("chats");
    symlink_dir(&outside, &chats).unwrap();
    let err = store.chat_set(PLUGIN, "chatA", "k", json!(1)).unwrap_err();
    assert_eq!((err.code, err.message.as_str()), (ChatCode::Link, "the plugin's chat data is not a plain folder"));

    // A symlinked chat file is refused on read too.
    let (store, dir) = installed(OTHER);
    let outside = dir.join("target.json");
    std::fs::write(&outside, b"{\"k\":1}").unwrap();
    let chats = store.data_dir_of(OTHER).join("chats");
    std::fs::create_dir_all(&chats).unwrap();
    symlink_file(&outside, chats.join("chatA.json")).unwrap();
    assert_eq!(store.chat_get(OTHER, "chatA", "k").unwrap_err().code, ChatCode::Link);
}

#[test]
fn damaged_chat_data_and_other_failures_are_other() {
    let (store, _dir) = installed(PLUGIN);
    let chats = store.data_dir_of(PLUGIN).join("chats");
    std::fs::create_dir_all(&chats).unwrap();
    std::fs::write(chats.join("chatA.json"), b"not json").unwrap();
    let err = store.chat_get(PLUGIN, "chatA", "counter").unwrap_err();
    assert_eq!(err.code, ChatCode::Other);
}

#[test]
fn every_code_has_one_wire_name() {
    let names: Vec<&str> = ChatCode::ALL.iter().map(|c| c.as_str()).collect();
    assert_eq!(names, ["full", "too_large", "bad_key", "not_installed", "link", "other"]);
}
