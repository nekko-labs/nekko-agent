//! The Rust settings store against the TS one.
//!
//! `golden/expected.json` is a frozen record of what the deleted TS
//! `getSettings`, `saveSettings` and `resetSettings` gave for every case in
//! `golden/cases.json` (edit it by hand per docs/runbooks/golden-fixtures.md).
//! Every returned value must match as text (key order and number format
//! included) and so must the bytes left in settings.json.
//!
//! A split store (profiles: the machine's file and the profile's) runs the
//! same cases: pointed at one folder twice it must match byte for byte, and
//! over two folders it must give the same settings with each key in its own
//! file.
//!
//! Compare settings and secrets without dumping them in assertion failures.

use nekko_settings::{MachineSettings, SettingsStore, is_machine_key};
use nekko_vault::{FileVault, Vault};
use serde_json::{Map, Value, json};
use std::path::{Path, PathBuf};

fn golden() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests").join("golden")
}

fn read(name: &str) -> Value {
    serde_json::from_str(&std::fs::read_to_string(golden().join(name)).unwrap()).unwrap()
}

fn fresh(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("nekko-settings-{name}-{}-{}", std::process::id(), nekko_js::uuid()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn run(store: &SettingsStore, op: &Value) -> Value {
    let got = match op["op"].as_str().unwrap() {
        "get" => Ok(store.get()),
        // `resetSettings()` reset the one file: in a split store that is
        // both files (`reset` alone keeps the machine's).
        "reset" if store.is_split() => store.reset_all(),
        "reset" => store.reset(),
        _ => store.update(op.get("patch").unwrap_or(&Value::Null)),
    };
    match got {
        Ok(v) => json!({ "value": nekko_js::stringify(&v) }),
        Err(_) => json!({ "error": true }),
    }
}

/// Every case through a store over one folder, as `open` makes it.
fn every_case_byte_for_byte(open: impl Fn(&Path) -> SettingsStore) {
    let cases = read("cases.json");
    let expected = read("expected.json");
    let (cases, expected) = (cases.as_array().unwrap(), expected.as_array().unwrap());
    assert_eq!(cases.len(), expected.len(), "expected.json needs an entry per case (docs/runbooks/golden-fixtures.md)");
    for (case, want) in cases.iter().zip(expected) {
        let name = case["name"].as_str().unwrap();
        assert_eq!(want["name"], case["name"]);
        let dir = fresh("golden");
        if let Some(text) = case["file"].as_str() {
            std::fs::write(dir.join("settings.json"), text).unwrap();
        }
        let store = open(&dir);
        for (j, op) in case["ops"].as_array().unwrap().iter().enumerate() {
            assert!(run(&store, op) == want["results"][j], "{name}: op {j}");
        }
        let file = std::fs::read_to_string(dir.join("settings.json")).ok();
        assert!(file.as_deref() == want["file"].as_str(), "{name}: settings.json differs");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[test]
fn every_case_matches_the_ts_store() {
    every_case_byte_for_byte(|dir| SettingsStore::new(dir));
}

#[test]
fn a_split_store_over_one_folder_is_the_flat_store() {
    every_case_byte_for_byte(|dir| {
        let store = SettingsStore::split(dir, None, dir.join("."), None);
        assert!(!store.is_split() && store.profile_path().is_none());
        store
    });
}

fn object(text: &str) -> Map<String, Value> {
    serde_json::from_str::<Value>(text).ok().and_then(|v| v.as_object().cloned()).unwrap()
}

/// The keys of a file a split store left, checked to be its own.
fn keys_in(file: &Path, machine: bool) -> Vec<String> {
    let Ok(text) = std::fs::read_to_string(file) else { return Vec::new() };
    let keys: Vec<String> = object(&text).keys().cloned().collect();
    let role = if machine { "machine" } else { "profile" };
    for (i, key) in keys.iter().enumerate() {
        assert!(is_machine_key(key) == machine, "key at index {i} does not belong in the {role} settings file");
    }
    keys
}

#[test]
fn a_split_store_gives_the_flat_settings_with_each_key_in_its_file() {
    let cases = read("cases.json");
    let expected = read("expected.json");
    let mut ran = 0;
    for (case, want) in cases.as_array().unwrap().iter().zip(expected.as_array().unwrap()) {
        let name = case["name"].as_str().unwrap();
        // A file that is not an object has no keys to split.
        let start = match case["file"].as_str() {
            None => None,
            Some(text) => match serde_json::from_str::<Value>(text) {
                Ok(Value::Object(o)) => Some(o),
                _ => continue,
            },
        };
        let (m, p) = (fresh("split-m"), fresh("split-p"));
        if let Some(o) = &start {
            let (mine, theirs) = nekko_settings::split_keys(o);
            nekko_settings::write_json_atomic(&m.join("settings.json"), &Value::Object(mine)).unwrap();
            nekko_settings::write_json_atomic(&p.join("settings.json"), &Value::Object(theirs)).unwrap();
        }
        let store = SettingsStore::split(&m, None, &p, None);
        assert!(store.is_split());
        for (j, op) in case["ops"].as_array().unwrap().iter().enumerate() {
            let (got, want) = (run(&store, op), &want["results"][j]);
            // Same settings; the order of keys outside the defaults may differ.
            let parse = |r: &Value| r["value"].as_str().map(|t| serde_json::from_str::<Value>(t).unwrap());
            assert!((parse(&got), got.get("error")) == (parse(want), want.get("error")), "{name}: op {j}");
        }
        keys_in(&m.join("settings.json"), true);
        keys_in(&p.join("settings.json"), false);
        // Read back, the two files give what the flat file gives.
        let flat = fresh("split-flat");
        if let Some(text) = want["file"].as_str() {
            std::fs::write(flat.join("settings.json"), text).unwrap();
        }
        assert!(SettingsStore::split(&m, None, &p, None).get() == SettingsStore::new(&flat).get(), "{name}: read back");
        for d in [m, p, flat] {
            let _ = std::fs::remove_dir_all(d);
        }
        ran += 1;
    }
    assert!(ran > 20, "only {ran} cases ran split");
}

#[test]
fn a_patch_lands_in_the_files_that_own_its_keys() {
    let (m, p) = (fresh("route-m"), fresh("route-p"));
    let store = SettingsStore::split(&m, None, &p, None);
    assert!(store.path() == m.join("settings.json"), "incorrect machine settings path");
    assert!(store.profile_path() == Some(p.join("settings.json").as_path()), "incorrect profile settings path");
    store.update(&json!({ "theme": "dark", "engine": { "port": 9 }, "profiles": [], "custom": 1 })).unwrap();
    let machine = keys_in(&m.join("settings.json"), true);
    let profile = keys_in(&p.join("settings.json"), false);
    assert!(machine.contains(&"engine".into()) && machine.contains(&"profiles".into()), "missing machine keys");
    assert!(profile.contains(&"theme".into()) && profile.contains(&"custom".into()), "missing profile keys");
    // A fresh store merges them.
    let back = SettingsStore::split(&m, None, &p, None).get();
    assert!(
        (back["theme"].clone(), back["engine"]["port"].clone(), back["custom"].clone())
            == (json!("dark"), json!(9), json!(1)),
        "incorrect settings after reopening the split store"
    );

    // A patch touching only the profile's keys leaves the machine's file as it is.
    std::fs::write(m.join("settings.json"), r#"{"engine":{"port":9}}"#).unwrap();
    let store = SettingsStore::split(&m, None, &p, None);
    store.update(&json!({ "theme": "light" })).unwrap();
    assert!(
        std::fs::read_to_string(m.join("settings.json")).unwrap() == r#"{"engine":{"port":9}}"#,
        "machine settings changed"
    );
    store.update(&json!({ "connections": { "allOff": true } })).unwrap();
    assert!(std::fs::read_to_string(m.join("settings.json")).unwrap().contains("allOff"));
    assert!(!std::fs::read_to_string(p.join("settings.json")).unwrap().contains("allOff"));

    // A key in the wrong file is not read, and goes with that file's next save.
    std::fs::write(m.join("settings.json"), r#"{"theme":"dark","engine":{"port":7}}"#).unwrap();
    std::fs::write(p.join("settings.json"), r#"{"theme":"light","engine":{"port":8}}"#).unwrap();
    let store = SettingsStore::split(&m, None, &p, None);
    let s = store.get();
    assert!(
        (s["theme"].clone(), s["engine"]["port"].clone()) == (json!("light"), json!(7)),
        "misplaced keys were read"
    );
    assert!(store.read_files() == s.as_object().unwrap().clone(), "raw files differ from merged settings");
    store.update(&json!({ "theme": "system" })).unwrap();
    assert!(std::fs::read_to_string(m.join("settings.json")).unwrap().contains("theme"), "an unchanged file stays");
    store.update(&json!({ "engine": { "port": 6 } })).unwrap();
    assert!(!std::fs::read_to_string(m.join("settings.json")).unwrap().contains("theme"));
    assert!(!std::fs::read_to_string(p.join("settings.json")).unwrap().contains("engine"));

    // A reset puts the profile's file back to its defaults and leaves the
    // machine's alone: every profile shares it.
    let machine_before = std::fs::read_to_string(m.join("settings.json")).unwrap();
    store.reset().unwrap();
    assert!(
        std::fs::read_to_string(m.join("settings.json")).unwrap() == machine_before,
        "reset wrote the machine file"
    );
    let back = SettingsStore::split(&m, None, &p, None).get();
    assert!(back["engine"]["port"] == json!(6), "reset dropped a machine key");
    assert!(back["theme"] == nekko_settings::defaults()["theme"], "reset kept a profile key");
    keys_in(&p.join("settings.json"), false);

    // Resetting everything writes both files back to their defaults.
    store.reset_all().unwrap();
    assert!(
        SettingsStore::split(&m, None, &p, None).get() == Value::Object(nekko_settings::defaults()),
        "reset did not restore defaults"
    );
    keys_in(&m.join("settings.json"), true);
    keys_in(&p.join("settings.json"), false);
    for d in [m, p] {
        let _ = std::fs::remove_dir_all(d);
    }
}

#[test]
fn profiles_over_one_machine_file_never_write_back_an_older_machine_key() {
    let (m, home, work) = (fresh("shared-m"), fresh("shared-home"), fresh("shared-work"));
    let machine = MachineSettings::new(&m, None);
    let a = SettingsStore::over(machine.clone(), &home, None);
    let b = SettingsStore::over(machine.clone(), &work, None);
    let mut heard = b.subscribe();
    // Saves alternating between the two profiles, each a machine key and a
    // profile key: the last machine value wins, each profile keeps its own.
    for round in 0..20 {
        let (store, other) = if round % 2 == 0 { (&a, &b) } else { (&b, &a) };
        store.update(&json!({ "engine": { "port": round }, "theme": format!("t{round}") })).unwrap();
        other.update(&json!({ "connections": { "allOff": round % 3 == 0 } })).unwrap();
        for s in [&a, &b] {
            assert!(s.get()["engine"]["port"] == json!(round), "round {round}: a store read an older machine key");
        }
        let disk: Value = serde_json::from_str(&std::fs::read_to_string(m.join("settings.json")).unwrap()).unwrap();
        assert!(disk["engine"]["port"] == json!(round), "round {round}: the machine file went back");
        assert!(disk["connections"]["allOff"] == json!(round % 3 == 0), "round {round}: lost a machine key");
    }
    assert!(a.get()["theme"] == json!("t18") && b.get()["theme"] == json!("t19"), "profiles shared a profile key");
    // The other profile's subscribers hear a machine key saved through one.
    a.update(&json!({ "engine": { "port": 99 } })).unwrap();
    assert!(heard.borrow_and_update()["engine"]["port"] == json!(99), "a subscriber missed a machine change");
    // A reset through one profile leaves the machine keys every profile reads.
    b.reset().unwrap();
    assert!(a.get()["engine"]["port"] == json!(99) && b.get()["engine"]["port"] == json!(99));
    assert!(a.get()["theme"] == json!("t18"), "a reset reached another profile");
    for d in [m, home, work] {
        let _ = std::fs::remove_dir_all(d);
    }
}

fn keystore(d: &Path) -> Option<Box<dyn Vault>> {
    Some(Box::new(FileVault::new(d.join("keystore.json"))))
}

const SECRETS: [&str; 7] = ["sk-1", "ghp_1", "mcp_1", "hf_1", "eng_1", "api_1", "bot_1"];

#[test]
fn each_file_keeps_its_secrets_in_its_own_keystore() {
    let (m, p) = (fresh("secrets-m"), fresh("secrets-p"));
    let open = || SettingsStore::split(&m, keystore(&m), &p, keystore(&p));
    let store = open();
    let patch = json!({
        "providers": [{ "id": "p1", "kind": "openai", "apiKey": "sk-1" }],
        "connectors": [{ "kind": "github", "token": "ghp_1" }],
        "mcpServers": [{ "id": "s1", "token": "mcp_1" }],
        "hfToken": "hf_1",
        "engine": { "port": 1, "apiKey": "eng_1" },
        "apiServer": { "enabled": true, "token": "api_1" },
        "messaging": { "telegram": { "enabled": true, "botToken": "bot_1" } },
    });
    let saved = store.update(&patch).unwrap();
    assert!(saved["providers"][0]["apiKey"] == "sk-1", "saved settings have the wrong provider key");
    for (role, dir) in [("machine", &m), ("profile", &p)] {
        let text = std::fs::read_to_string(dir.join("settings.json")).unwrap();
        for (i, secret) in SECRETS.iter().enumerate() {
            assert!(!text.contains(secret), "fixture secret at index {i} is in the {role} settings file");
        }
    }
    let (mv, pv) = (FileVault::new(m.join("keystore.json")), FileVault::new(p.join("keystore.json")));
    assert!(mv.get("hfToken").as_deref() == Some("hf_1"), "incorrect Hugging Face token in the machine keystore");
    assert!(mv.get("engine.apiKey").as_deref() == Some("eng_1"), "incorrect engine key in the machine keystore");
    assert!(
        mv.get("apiServer.token").as_deref() == Some("api_1"),
        "incorrect API server token in the machine keystore"
    );
    assert!(mv.get("providers.p1.apiKey").is_none(), "the machine keystore contains a profile key");
    assert!(pv.get("providers.p1.apiKey").as_deref() == Some("sk-1"), "incorrect provider key in the profile keystore");
    assert!(
        pv.get("connectors.github.token").as_deref() == Some("ghp_1"),
        "incorrect connector token in the profile keystore"
    );
    assert!(pv.get("mcpServers.s1.token").as_deref() == Some("mcp_1"), "incorrect MCP token in the profile keystore");
    assert!(
        pv.get("messaging.telegram.botToken").as_deref() == Some("bot_1"),
        "incorrect bot token in the profile keystore"
    );
    assert!(pv.get("hfToken").is_none(), "the profile keystore contains a machine key");

    // A restart reads them back from both keystores, and rewrites nothing.
    let files = || [m.join("settings.json"), p.join("settings.json")].map(|f| std::fs::read_to_string(f).unwrap());
    let before = files();
    assert!(open().get() == saved, "reopening did not restore saved settings");
    assert!(files() == before, "reopening rewrote the settings files");

    // A profile key removed leaves its keystore; the machine's keys stay.
    open().update(&json!({ "providers": [{ "id": "p1", "kind": "openai" }] })).unwrap();
    assert!(pv.get("providers.p1.apiKey").is_none(), "the removed provider key is still in the profile keystore");
    assert!(mv.get("hfToken").as_deref() == Some("hf_1"), "removing the provider key changed the machine token");

    // A reset empties the profile's keystore and keeps the machine's secrets.
    open().update(&json!({ "providers": [{ "id": "p1", "kind": "openai", "apiKey": "sk-1" }] })).unwrap();
    open().reset().unwrap();
    assert!(pv.get("providers.p1.apiKey").is_none(), "reset kept the profile key");
    assert!(mv.get("hfToken").as_deref() == Some("hf_1"), "reset deleted the machine token");
    assert!(open().get()["hfToken"] == json!("hf_1"), "reset dropped the machine token from the settings");

    // Resetting everything empties both keystores.
    open().reset_all().unwrap();
    for (role, dir) in [("machine", &m), ("profile", &p)] {
        assert!(
            std::fs::read_to_string(dir.join("keystore.json")).unwrap().trim() == "{}",
            "reset did not empty the {role} keystore"
        );
    }

    // Keys an older build left in either file move to that file's keystore on the first read.
    std::fs::write(m.join("settings.json"), r#"{"hfToken":"hf_2"}"#).unwrap();
    std::fs::write(p.join("settings.json"), r#"{"providers":[{"id":"p2","apiKey":"sk-2"}]}"#).unwrap();
    let s = open().get();
    assert!(
        (s["hfToken"].clone(), s["providers"][0]["apiKey"].clone()) == (json!("hf_2"), json!("sk-2")),
        "reading older settings did not restore the original secrets"
    );
    let [mt, pt] = files();
    assert!(!mt.contains("hf_2") && !pt.contains("sk-2"), "migrated secrets remain in settings files");
    assert!(
        (mv.get("hfToken").as_deref(), pv.get("providers.p2.apiKey").as_deref()) == (Some("hf_2"), Some("sk-2")),
        "migrated secrets are not in their respective keystores"
    );
    for d in [m, p] {
        let _ = std::fs::remove_dir_all(d);
    }
}
