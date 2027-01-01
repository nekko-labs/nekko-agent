//! Installing, updating, switching and removing plugins in a scratch data folder.

use nekko_plugins::{Level, Outcome, Package, SigningKey, Store, listing, read_package, sign_listing};
use std::collections::BTreeMap;
use std::io::{Cursor, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use zip::write::SimpleFileOptions;

fn scratch() -> PathBuf {
    static N: AtomicUsize = AtomicUsize::new(0);
    let dir = std::env::temp_dir().join(format!(
        "nekko-plugins-store-{}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::SeqCst)
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn package(version: &str, extra: &str, files: &[(&str, &str)]) -> Package {
    let manifest = format!(
        r#"{{ "format": 2, "kind": "plugin", "id": "com.example.calm", "name": "Calm", "version": "{version}"{extra} }}"#
    );
    let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
    w.start_file("nekko.json", SimpleFileOptions::default()).unwrap();
    w.write_all(manifest.as_bytes()).unwrap();
    for (p, b) in files {
        w.start_file(*p, SimpleFileOptions::default()).unwrap();
        w.write_all(b.as_bytes()).unwrap();
    }
    read_package(Cursor::new(w.finish().unwrap().into_inner()), &[]).unwrap()
}

const THEME: &str = r##", "contributes": { "themes": [{ "id": "calm", "label": "Calm", "mode": "light", "accent": "#5a2352", "accent2": "#8a4a7f" }] }"##;

#[test]
fn a_new_plugin_needs_the_fingerprint_it_was_shown() {
    let store = Store::new(&scratch());
    let pkg = package("1.0.0", THEME, &[("themes/calm.json", "{}")]);

    let Outcome::NeedsApproval { inspection } = store.install(&pkg, None).unwrap() else { panic!("expected approval") };
    assert!(inspection.needs_approval);
    assert!(inspection.installed.is_none());
    assert!(store.list().unwrap().is_empty(), "nothing is written without approval");

    let wrong = "0".repeat(64);
    assert!(store.install(&pkg, Some(&wrong)).unwrap_err().contains("does not match"));

    let Outcome::Installed { plugin } = store.install(&pkg, Some(&inspection.fingerprint)).unwrap() else {
        panic!("expected installed")
    };
    assert!(plugin.enabled);
    assert_eq!(plugin.level, Level::Style);
    assert_eq!(std::fs::read_to_string(store.plugin_dir(&plugin).join("themes/calm.json")).unwrap(), "{}");
    assert_eq!(store.manifest(&plugin).unwrap().id, "com.example.calm");
    assert!(matches!(store.install(&pkg, None).unwrap(), Outcome::Unchanged { .. }));
}

#[test]
fn an_update_that_asks_for_nothing_new_installs_quietly_and_keeps_off() {
    let store = Store::new(&scratch());
    let v1 = package("1.0.0", THEME, &[]);
    let fp = store.inspect(&v1).unwrap().fingerprint;
    store.install(&v1, Some(&fp)).unwrap();
    store.set_enabled("com.example.calm", false).unwrap();

    let v2 = package("1.1.0", THEME, &[("README.md", "new")]);
    let Outcome::Updated { plugin, from } = store.install(&v2, None).unwrap() else {
        panic!("expected a quiet update")
    };
    assert_eq!(from, "1.0.0");
    assert!(!plugin.enabled, "an update keeps the person's off");
    assert!(!store.plugin_dir(&plugin).with_file_name("1.0.0").exists(), "the old version's files are gone");
}

#[test]
fn an_update_that_asks_for_more_needs_approval_again() {
    let store = Store::new(&scratch());
    let v1 = package("1.0.0", THEME, &[]);
    store.install(&v1, Some(&store.inspect(&v1).unwrap().fingerprint)).unwrap();

    let hook = r##", "contributes": { "themes": [{ "id": "calm", "label": "Calm", "mode": "light", "accent": "#5a2352", "accent2": "#8a4a7f" }],
        "hooks": [{ "id": "fmt", "event": "PostToolUse", "command": "./fmt.sh" }] }"##;
    let v2 = package("2.0.0", hook, &[]);
    let Outcome::NeedsApproval { inspection } = store.install(&v2, None).unwrap() else { panic!("expected approval") };
    assert_eq!(
        inspection.access_grows,
        ["Goes from Style to Full access", "Adds or changes what runs after the agent uses a tool: ./fmt.sh"]
    );
    assert_eq!(store.list().unwrap()[0].version, "1.0.0", "nothing changed without approval");

    store.install(&v2, Some(&inspection.fingerprint)).unwrap();
    assert_eq!(store.list().unwrap()[0].level, Level::Full);
}

const HOOK: &str =
    r##", "contributes": { "hooks": [{ "id": "fmt", "event": "PostToolUse", "command": "./fmt.sh" }] }"##;

#[test]
fn an_update_that_changes_the_code_a_full_plugin_runs_asks_again() {
    let store = Store::new(&scratch());
    let v1 = package("1.0.0", HOOK, &[("fmt.sh", "echo fmt")]);
    store.install(&v1, Some(&store.inspect(&v1).unwrap().fingerprint)).unwrap();

    // Same manifest, new script: the hook now does something else.
    let v2 = package("1.0.1", HOOK, &[("fmt.sh", "echo something else")]);
    let Outcome::NeedsApproval { inspection } = store.install(&v2, None).unwrap() else { panic!("expected approval") };
    assert_eq!(inspection.access_grows, ["Changes the code it runs on your computer"]);
    assert_eq!(store.list().unwrap()[0].version, "1.0.0");
    store.install(&v2, Some(&inspection.fingerprint)).unwrap();
    assert_eq!(store.list().unwrap()[0].version, "1.0.1");

    // A local connector counts as code too.
    let store = Store::new(&scratch());
    let conn = r#", "contributes": { "connectors": [{ "id": "notes", "name": "Notes", "command": "node", "args": ["server.js"] }] }"#;
    let v1 = package("1.0.0", conn, &[("server.js", "a")]);
    store.install(&v1, Some(&store.inspect(&v1).unwrap().fingerprint)).unwrap();
    let v2 = package("1.0.1", conn, &[("server.js", "b")]);
    assert!(store.inspect(&v2).unwrap().needs_approval);
}

/// A package signed by `key` under `key_id` (the same bytes `package` makes, plus a SIGNATURES file).
fn signed(version: &str, extra: &str, files: &[(&str, &str)], key_id: &str, key: &SigningKey) -> Package {
    let manifest = format!(
        r#"{{ "format": 2, "kind": "plugin", "id": "com.example.calm", "name": "Calm", "version": "{version}"{extra} }}"#
    );
    let mut bytes: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    bytes.insert("nekko.json".into(), manifest.into_bytes());
    for (p, b) in files {
        bytes.insert(p.to_string(), b.as_bytes().to_vec());
    }
    let sigs = sign_listing(&listing(&bytes), key_id, key).unwrap();
    bytes.insert("SIGNATURES".into(), sigs.into_bytes());
    let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (p, b) in &bytes {
        w.start_file(p.as_str(), SimpleFileOptions::default()).unwrap();
        w.write_all(b).unwrap();
    }
    let trusted = vec![(key_id.to_string(), *key.verifying_key())];
    read_package(Cursor::new(w.finish().unwrap().into_inner()), &trusted).unwrap()
}

#[test]
fn a_full_update_changing_its_code_asks_again_unless_the_same_verified_key_signed_both() {
    let key = SigningKey::from_slice(&[7u8; 32]).unwrap();
    let other = SigningKey::from_slice(&[8u8; 32]).unwrap();
    let store = Store::new(&scratch());
    let v1 = signed("1.0.0", HOOK, &[("fmt.sh", "echo fmt")], "nekko-2026", &key);
    store.install(&v1, Some(&store.inspect(&v1).unwrap().fingerprint)).unwrap();

    // The same key signs new code: the signer vouches for it, so it installs quietly.
    let same = signed("1.0.1", HOOK, &[("fmt.sh", "echo something else")], "nekko-2026", &key);
    let inspection = store.inspect(&same).unwrap();
    assert!(inspection.access_grows.is_empty(), "{:?}", inspection.access_grows);
    assert!(!inspection.needs_approval);
    store.install(&same, None).unwrap();
    assert_eq!(store.list().unwrap()[0].version, "1.0.1");

    // A different key for the same code asks again.
    let other_key = signed("1.0.2", HOOK, &[("fmt.sh", "echo a third thing")], "other-2026", &other);
    assert_eq!(store.inspect(&other_key).unwrap().access_grows, ["Changes the code it runs on your computer"]);

    // An unsigned update asks again too.
    let unsigned = package("1.0.2", HOOK, &[("fmt.sh", "echo a third thing")]);
    assert_eq!(store.inspect(&unsigned).unwrap().access_grows, ["Changes the code it runs on your computer"]);
}

#[test]
fn a_changed_hook_timeout_or_name_counts_as_more_access() {
    let store = Store::new(&scratch());
    let v1 = package("1.0.0", HOOK, &[("fmt.sh", "x")]);
    store.install(&v1, Some(&store.inspect(&v1).unwrap().fingerprint)).unwrap();
    let slower = r##", "contributes": { "hooks": [{ "id": "fmt", "event": "PostToolUse", "command": "./fmt.sh", "timeoutMs": 60000 }] }"##;
    let v2 = package("1.0.1", slower, &[("fmt.sh", "x")]);
    let grows = store.inspect(&v2).unwrap().access_grows;
    assert_eq!(grows, ["Adds or changes what runs after the agent uses a tool: ./fmt.sh"]);
}

#[test]
fn safe_mode_turns_every_plugin_off_and_remove_deletes_the_files() {
    let data = scratch();
    let store = Store::new(&data);
    let pkg = package("1.0.0", THEME, &[]);
    store.install(&pkg, Some(&store.inspect(&pkg).unwrap().fingerprint)).unwrap();
    assert_eq!(store.active(false).unwrap().len(), 1);
    assert!(store.active(true).unwrap().is_empty());

    store.remove("com.example.calm").unwrap();
    assert!(store.list().unwrap().is_empty());
    assert!(!data.join("plugins/com.example.calm").exists());
    assert!(store.remove("com.example.calm").unwrap_err().contains("not installed"));
}

#[test]
fn a_recorded_id_that_could_leave_the_folder_is_ignored() {
    let data = scratch();
    std::fs::create_dir_all(data.join("plugins")).unwrap();
    std::fs::write(
        data.join("plugins/state.json"),
        r#"{ "format": 1, "plugins": [{ "id": "../../etc", "version": "1.0.0", "level": "style", "contentHash": "x", "fingerprint": "y" }] }"#,
    )
    .unwrap();
    assert!(Store::new(&data).list().unwrap().is_empty());
}

#[test]
fn connectors_set_the_level_by_where_they_run() {
    let store = Store::new(&scratch());
    let only = package(
        "1.0.0",
        r#", "contributes": { "connectors": [
            { "id": "notes", "name": "Notes", "command": "node", "args": ["server.js"] },
            { "id": "web", "name": "Web", "url": "https://mcp.example.com/mcp" }
        ] }"#,
        &[],
    );
    let Outcome::NeedsApproval { inspection } = store.install(&only, None).unwrap() else {
        panic!("expected approval")
    };
    // A local connector runs a program, so the plugin is Full access; the remote one names its host.
    assert!(inspection.shows_level);
    assert_eq!(inspection.manifest.level, Level::Full);
    assert_eq!(inspection.connectors.len(), 2);
    assert!(inspection.connectors[0].local);
    assert_eq!(inspection.connectors[1].host.as_deref(), Some("mcp.example.com"));

    let Outcome::Installed { plugin } = store.install(&only, Some(&inspection.fingerprint)).unwrap() else {
        panic!("expected installed")
    };
    // Read back from state.json, the badges are still there.
    let listed = store.list().unwrap().remove(0);
    assert_eq!(listed, plugin);
    assert_eq!(listed.level, Level::Full);
    assert_eq!(listed.connectors.iter().filter(|c| c.local).count(), 1);

    // The local connector starts in the plugin's folder; the remote one has no folder.
    let items = store.contributions(false).unwrap().items;
    assert_eq!(items[0].path.as_deref(), Some(store.plugin_dir(&plugin).as_path()));
    assert!(items[1].path.is_none());

    // A theme beside a local connector: no "Style, safe" next to a program it runs (#4337).
    let both = package(
        "1.0.0",
        r##", "contributes": { "themes": [{ "id": "calm", "label": "Calm", "mode": "light", "accent": "#5a2352", "accent2": "#8a4a7f" }],
            "connectors": [{ "id": "notes", "name": "Notes", "command": "node" }] }"##,
        &[],
    );
    assert_eq!(store.inspect(&both).unwrap().manifest.level, Level::Full);
    // Beside a remote one, the plugin is Mod.
    let remote = package(
        "1.0.0",
        r##", "contributes": { "themes": [{ "id": "calm", "label": "Calm", "mode": "light", "accent": "#5a2352", "accent2": "#8a4a7f" }],
            "connectors": [{ "id": "web", "name": "Web", "url": "https://mcp.example.com/mcp" }] }"##,
        &[],
    );
    assert_eq!(store.inspect(&remote).unwrap().manifest.level, Level::Mod);
    let empty = store.inspect(&package("1.0.0", "", &[])).unwrap();
    assert!(empty.shows_level);
    assert_eq!(empty.manifest.level, Level::Style, "an empty plugin is Style");
}

/// A mod frame loads only its own plugin's files, while it is on (#4333).
#[test]
fn a_frame_gets_its_plugins_files_and_nothing_else() {
    let store = Store::new(&scratch());
    let extra = r#", "permissions": ["network"], "network": { "hosts": ["api.example.com"] },
        "contributes": { "panels": [{ "id": "wall", "label": "Wall", "slots": ["board.pane"], "entry": "ui/panel.html" }] }"#;
    let pkg = package("1.0.0", extra, &[("ui/panel.html", "<p>hi</p>"), ("ui/app.js", "1")]);
    let Outcome::NeedsApproval { inspection } = store.install(&pkg, None).unwrap() else { panic!() };
    store.install(&pkg, Some(&inspection.fingerprint)).unwrap();

    let page = store.asset("com.example.calm", "ui/panel.html", false).unwrap();
    assert_eq!(page.bytes, b"<p>hi</p>");
    assert_eq!(page.mime, "text/html; charset=utf-8");
    assert!(page.csp.contains("connect-src https://api.example.com;"), "{}", page.csp);
    assert!(page.csp.starts_with("default-src 'none'; script-src 'self';"));
    assert_eq!(store.asset("com.example.calm", "ui/app.js", false).unwrap().mime, "text/javascript; charset=utf-8");

    for bad in [
        "nekko.json",
        "SIGNATURES",
        "NEKKO.JSON",
        "Signatures",
        "../state.json",
        "ui/../nekko.json",
        "/etc/passwd",
        "ui",
        "missing.html",
    ] {
        assert!(store.asset("com.example.calm", bad, false).is_err(), "{bad}");
    }
    assert!(store.asset("com.example.other", "ui/panel.html", false).is_err());
    assert!(store.asset("com.example.calm", "ui/panel.html", true).is_err(), "safe mode serves nothing");
    store.set_enabled("com.example.calm", false).unwrap();
    assert!(store.asset("com.example.calm", "ui/panel.html", false).unwrap_err().contains("is not on"));
}

#[test]
fn a_plugin_without_panels_serves_no_files() {
    let store = Store::new(&scratch());
    let pkg = package("1.0.0", THEME, &[("themes/calm.json", "{}")]);
    let Outcome::NeedsApproval { inspection } = store.install(&pkg, None).unwrap() else { panic!() };
    store.install(&pkg, Some(&inspection.fingerprint)).unwrap();
    assert!(store.asset("com.example.calm", "themes/calm.json", false).unwrap_err().contains("no panels"));
}

/// A plugin that only brings a layout serves its page (#4336).
#[test]
fn a_layout_only_plugin_serves_its_page() {
    let store = Store::new(&scratch());
    let extra = r#", "contributes": { "layouts": [{ "id": "desk", "label": "Desk", "entry": "layout/index.html" }] }"#;
    let pkg = package("1.0.0", extra, &[("layout/index.html", "<p>desk</p>")]);
    let Outcome::NeedsApproval { inspection } = store.install(&pkg, None).unwrap() else { panic!() };
    store.install(&pkg, Some(&inspection.fingerprint)).unwrap();
    assert_eq!(store.asset("com.example.calm", "layout/index.html", false).unwrap().bytes, b"<p>desk</p>");
}

/// The folders a plugin's tool runs may use are the person's to pick (#4334).
#[test]
fn tool_access_takes_only_safe_existing_folders_for_a_plugin_with_tools_run() {
    use nekko_plugins::tool_access::{RunPolicy, ToolAccess};
    let data = scratch();
    let store = Store::new(&data);
    let pkg = package("1.0.0", r#", "permissions": ["tools:run"]"#, &[]);
    let Outcome::NeedsApproval { inspection } = store.install(&pkg, None).unwrap() else { panic!() };
    store.install(&pkg, Some(&inspection.fingerprint)).unwrap();
    assert_eq!(store.tool_access("com.example.calm"), ToolAccess::default(), "nothing until the person picks");
    assert_eq!(ToolAccess::default().policy, RunPolicy::Ask);

    let work = scratch();
    let set = |folders: Vec<String>| {
        store.set_tool_access("com.example.calm", &ToolAccess { folders, policy: RunPolicy::Ask }, None)
    };
    let got = set(vec![work.to_string_lossy().into(), work.to_string_lossy().into()]).unwrap();
    assert_eq!(got.folders, [std::fs::canonicalize(&work).unwrap().to_string_lossy().to_string()]);
    assert_eq!(store.tool_access("com.example.calm"), got);

    assert!(set(vec!["relative/path".into()]).unwrap_err().contains("not a full path"));
    assert!(set(vec![work.join("missing").to_string_lossy().into()]).unwrap_err().contains("does not exist"));
    assert!(set(vec![data.join("plugins").to_string_lossy().into()]).unwrap_err().contains("Nekko's own data"));

    store.remove("com.example.calm").unwrap();
    assert_eq!(store.tool_access("com.example.calm"), ToolAccess::default(), "removal drops it");
}

#[test]
fn tool_access_is_refused_without_tools_run() {
    use nekko_plugins::tool_access::ToolAccess;
    let store = Store::new(&scratch());
    let pkg = package("1.0.0", THEME, &[("themes/calm.json", "{}")]);
    let Outcome::NeedsApproval { inspection } = store.install(&pkg, None).unwrap() else { panic!() };
    store.install(&pkg, Some(&inspection.fingerprint)).unwrap();
    let access = ToolAccess { folders: vec![scratch().to_string_lossy().into()], ..Default::default() };
    assert!(store.set_tool_access("com.example.calm", &access, None).unwrap_err().contains("can't run tools"));
}

#[test]
fn going_back_a_version_or_replacing_a_local_plugin_asks_again() {
    let store = Store::new(&scratch());
    let v2 = package("2.0.0", THEME, &[]);
    store.install(&v2, Some(&store.inspect(&v2).unwrap().fingerprint)).unwrap();
    let v1 = package("1.9.0", THEME, &[("README.md", "old")]);
    assert_eq!(store.inspect(&v1).unwrap().access_grows, ["Goes back from 2.0.0 to 1.9.0"]);

    let local = |version: &str, readme: &str| {
        let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
        w.start_file("nekko.json", SimpleFileOptions::default()).unwrap();
        let m = format!(
            r#"{{ "format": 2, "kind": "plugin", "id": "local.my-setup", "name": "Mine", "version": "{version}"{THEME} }}"#
        );
        w.write_all(m.as_bytes()).unwrap();
        w.start_file("README.md", SimpleFileOptions::default()).unwrap();
        w.write_all(readme.as_bytes()).unwrap();
        read_package(Cursor::new(w.finish().unwrap().into_inner()), &[]).unwrap()
    };
    let a = local("1.0.0", "a");
    store.install(&a, Some(&store.inspect(&a).unwrap().fingerprint)).unwrap();
    let b = local("1.0.1", "b");
    assert_eq!(store.inspect(&b).unwrap().access_grows, ["Replaces a plugin made on a computer, not by a publisher"]);
}

#[test]
fn versions_compare_as_semver() {
    use nekko_plugins::is_older;
    assert!(is_older("1.9.0", "1.10.0"));
    assert!(is_older("1.0.0-beta.1", "1.0.0"));
    assert!(!is_older("1.0.0", "1.0.0+build.2"));
    assert!(!is_older("2.0.0", "1.99.99"));
}

fn installed(store: &Store, pkg: &Package) {
    let Outcome::NeedsApproval { inspection } = store.install(pkg, None).unwrap() else { panic!("expected approval") };
    assert!(matches!(store.install(pkg, Some(&inspection.fingerprint)).unwrap(), Outcome::Installed { .. }));
}

#[test]
fn the_safety_list_turns_a_plugin_off_and_back_on() {
    let store = Store::new(&scratch());
    let pkg = package("1.0.0", THEME, &[]);
    installed(&store, &pkg);
    let now = chrono_ms("2026-12-10T12:00:00Z");
    let list = |at: &str, ids: &[&str]| {
        let plugins: Vec<serde_json::Value> =
            ids.iter().map(|id| serde_json::json!({ "id": id, "reason": "Sends your files away" })).collect();
        serde_json::json!({ "version": 1, "generatedAt": at, "plugins": plugins }).to_string()
    };

    store.keep_kill_list(&list("2026-12-10T12:00:00Z", &["com.example.calm"]), now).unwrap();
    assert!(store.active(false).unwrap().is_empty(), "a listed plugin does nothing");
    assert!(store.contributions(false).unwrap().items.is_empty());
    assert_eq!(store.list().unwrap().len(), 1, "but stays installed");
    assert!(store.inspect(&pkg).unwrap_err().contains("safety list: Sends your files away"));

    // An older copy can't undo the takedown.
    assert!(store.keep_kill_list(&list("2026-12-01T00:00:00Z", &[]), now).is_err());
    assert!(store.active(false).unwrap().is_empty());

    store.keep_kill_list(&list("2026-12-11T00:00:00Z", &[]), now).unwrap();
    assert_eq!(store.active(false).unwrap().len(), 1, "off the list, it is back");
}

fn chrono_ms(at: &str) -> i64 {
    chrono::DateTime::parse_from_rfc3339(at).unwrap().timestamp_millis()
}

#[test]
fn a_nekko_plugin_installs_from_the_official_catalog_and_reads_back() {
    use nekko_plugins::catalog::{parse_catalog, verify_release};
    use sha2::{Digest, Sha256};
    let hex = |b: &[u8]| Sha256::digest(b).iter().map(|x| format!("{x:02x}")).collect::<String>();
    let manifest = THEME.replacen(
        ", ",
        r#"{ "format": 2, "kind": "plugin", "id": "nekko.calm", "name": "Calm", "version": "1.0.0", "#,
        1,
    ) + " }";
    let files: std::collections::BTreeMap<String, Vec<u8>> = [("nekko.json".to_string(), manifest.into_bytes())].into();
    let listed: Vec<serde_json::Value> =
        files.iter().map(|(p, b)| serde_json::json!({ "path": p, "sha256": hex(b), "size": b.len() })).collect();
    let index = serde_json::json!({ "catalogVersion": 1, "name": "Nekko plugins", "owner": "nekko-labs", "plugins": [{
        "id": "nekko.calm", "source": { "repo": "nekko-labs/nekko-agent", "path": "plugins/calm" },
        "releases": [{ "version": "1.0.0", "commit": "c".repeat(40), "contentHash": hex(nekko_plugins::listing(&files).as_bytes()),
            "level": "style", "permissions": [], "files": listed }] }] });
    let catalog = parse_catalog(&index.to_string(), true).unwrap();
    let entry = catalog.entry("nekko.calm").unwrap();
    let pkg = verify_release(entry, &entry.releases[0], files, true, &[]).unwrap();

    let store = Store::new(&scratch());
    installed(&store, &pkg);
    let p = &store.list().unwrap()[0];
    assert_eq!(store.manifest(p).unwrap().id, "nekko.calm");
    assert_eq!(store.active(false).unwrap().len(), 1);
}

#[test]
fn a_plugin_from_a_repository_url_remembers_where_it_came_from() {
    use nekko_plugins::Source;
    let store = Store::new(&scratch());
    let pkg = package("1.0.0", THEME, &[("themes/calm.json", "{}")]);
    let first = Source::git("https://github.com/acme/calm", Some("main"), &"a".repeat(40));

    let fp = store.inspect(&pkg).unwrap().fingerprint;
    let Outcome::Installed { plugin } = store.install_from(&pkg, Some(&fp), Some(first.clone())).unwrap() else {
        panic!("expected installed")
    };
    assert_eq!(plugin.source, Some(first.clone()));
    // It is kept across restarts, and shown as JSON for clients.
    assert_eq!(store.list().unwrap()[0].source, Some(first.clone()));
    let json = serde_json::to_value(&plugin).unwrap();
    assert_eq!(json["source"]["kind"], "git");
    assert_eq!(json["source"]["ref"], "main");
    assert_eq!(json["source"]["url"], "https://github.com/acme/calm");

    // The same bytes at a newer commit: nothing reinstalls, the place is updated.
    let moved = Source::git("https://github.com/acme/calm", Some("main"), &"b".repeat(40));
    let Outcome::Unchanged { plugin } = store.install_from(&pkg, None, Some(moved.clone())).unwrap() else {
        panic!("expected unchanged")
    };
    assert_eq!(plugin.source, Some(moved.clone()));
    assert_eq!(store.list().unwrap()[0].source, Some(moved));

    // A plugin installed any other way has no source.
    let other = Store::new(&scratch());
    let Outcome::Installed { plugin } = other.install(&pkg, Some(&fp)).unwrap() else { panic!("expected installed") };
    assert_eq!(plugin.source, None);
    assert!(serde_json::to_value(&plugin).unwrap().get("source").is_none());
}

/// A development copy of an official plugin (#4948) is removed by `remove_dev_leftovers`,
/// which the engine runs at start after a killed `plugin dev --official`.
#[test]
fn a_dev_copy_left_by_a_killed_dev_run_is_removed_at_the_next_start() {
    let manifest = r##"{"format":2,"kind":"plugin","id":"nekko.ide","name":"IDE","version":"1.0.0","contributes":{"themes":[
        {"id":"t","label":"T","mode":"dark","accent":"#4d9df8","accent2":"#c792ea","paper":"#1e1f22","surface":"#26282c",
        "surface2":"#2e3035","line":"#393b40","ink":"#dfe1e5","inkSoft":"#a9adb5","inkFaint":"#868a92"}]}}"##;
    let files = std::collections::BTreeMap::from([("nekko.json".to_string(), manifest.as_bytes().to_vec())]);
    let dev = nekko_plugins::authoring::dev_package(Ok(files)).unwrap();
    let dir = scratch();
    let store = Store::new(&dir);
    let Outcome::NeedsApproval { inspection } = store.install(&dev, None).unwrap() else { panic!("expected approval") };
    let dev_fp = inspection.fingerprint.clone();
    store.install(&dev, Some(&dev_fp)).unwrap();
    store.mark_dev("dev.nekko.ide");
    // An ordinary plugin beside it is never recorded, whatever it is asked.
    let other = package("1.0.0", THEME, &[("themes/calm.json", "{}")]);
    let Outcome::NeedsApproval { inspection } = store.install(&other, None).unwrap() else { panic!() };
    store.install(&other, Some(&inspection.fingerprint)).unwrap();
    store.mark_dev("com.example.calm");
    assert!(store.is_dev("dev.nekko.ide") && !store.is_dev("com.example.calm"));
    assert!(!store.list().unwrap().iter().find(|p| p.id == "dev.nekko.ide").unwrap().verified);

    // Killed: a new Store (a new engine) finds the record and removes the copy only.
    let restarted = Store::new(&dir);
    assert_eq!(restarted.remove_dev_leftovers(), vec!["dev.nekko.ide".to_string()]);
    let ids: Vec<String> = restarted.list().unwrap().into_iter().map(|p| p.id).collect();
    assert_eq!(ids, vec!["com.example.calm".to_string()]);
    assert!(!dir.join("plugins/dev.nekko.ide").exists());
    assert!(restarted.remove_dev_leftovers().is_empty());

    // Stopping dev removes it the normal way, which also drops the record.
    store.install(&dev, Some(&dev_fp)).unwrap();
    store.mark_dev("dev.nekko.ide");
    store.remove("dev.nekko.ide").unwrap();
    assert!(!store.is_dev("dev.nekko.ide"));
}

const SKILL: &str = r#", "contributes": { "skills": [{ "path": "skills/notes" }] }"#;
const SKILL_MD: (&str, &str) = ("skills/notes/SKILL.md", "---\ndescription: Notes\n---\nWrite notes.");

#[test]
fn a_skill_with_a_script_makes_its_plugin_full_access_and_names_the_script() {
    let store = Store::new(&scratch());
    let text = package("1.0.0", SKILL, &[SKILL_MD, ("skills/notes/ref.md", "x")]);
    let i = store.inspect(&text).unwrap();
    assert_eq!((i.manifest.level, i.consent.runs.len()), (Level::Mod, 0));
    store.install(&text, Some(&i.fingerprint)).unwrap();

    // The same skill gains a script: the manifest says nothing new, the level does.
    let run = ("skills/notes/run.sh", "echo 1");
    let v2 = package("1.1.0", SKILL, &[SKILL_MD, run]);
    let Outcome::NeedsApproval { inspection: i } = store.install(&v2, None).unwrap() else {
        panic!("expected approval")
    };
    assert_eq!(i.manifest.level, Level::Full);
    assert_eq!(i.access_grows, ["Goes from Mod to Full access"]);
    assert_eq!(i.level_reasons[0].because, "skills with scripts or other programs");
    assert_eq!(i.consent.runs, ["Its skills can have the agent run these on this computer: skills/notes/run.sh"]);
    let Outcome::Updated { plugin, .. } = store.install(&v2, Some(&i.fingerprint)).unwrap() else { panic!("updated") };
    assert_eq!(plugin.level, Level::Full);

    // From then on it is held to the Full access rule: other code asks, for its own reason.
    let v3 = package("1.2.0", SKILL, &[SKILL_MD, ("skills/notes/run.sh", "echo 2")]);
    assert_eq!(store.inspect(&v3).unwrap().access_grows, ["Changes the code it runs on your computer"]);
}

#[test]
fn a_manifest_may_not_state_a_level_below_its_skills_files() {
    let manifest = r#"{ "format": 2, "kind": "plugin", "id": "com.example.calm", "name": "Calm", "version": "1.0.0",
        "level": "mod", "contributes": { "skills": [{ "path": "skills/notes" }] } }"#;
    let files = |extra: &[(&str, &str)]| {
        let all = [("nekko.json", manifest), SKILL_MD];
        all.iter().chain(extra).map(|(p, b)| (p.to_string(), b.as_bytes().to_vec())).collect::<BTreeMap<_, _>>()
    };
    assert_eq!(nekko_plugins::package_from_files(files(&[]), &[]).unwrap().manifest.level, Level::Mod);
    let refused = nekko_plugins::package_from_files(files(&[("bin/tool", "x")]), &[]).map(|_| ()).unwrap_err();
    assert_eq!(
        refused,
        [
            "\"level\" says Mod, but this plugin has skills with scripts or other programs (bin/tool), which make it Full access"
        ]
    );
}

/// Decision 0189: a new Mod item asks, though the plugin was Mod already. A new look doesn't.
#[test]
fn an_update_that_adds_a_mod_item_asks_and_one_that_adds_a_look_does_not() {
    let store = Store::new(&scratch());
    let v1 = package("1.0.0", SKILL, &[SKILL_MD]);
    store.install(&v1, Some(&store.inspect(&v1).unwrap().fingerprint)).unwrap();

    let look = r##", "contributes": { "skills": [{ "path": "skills/notes" }],
        "savedPrompts": [{ "id": "hi", "label": "Hi", "text": "Hello" }] }"##;
    let v2 = package("1.1.0", look, &[SKILL_MD]);
    assert!(matches!(store.install(&v2, None).unwrap(), Outcome::Updated { .. }));

    let more = r##", "contributes": { "skills": [{ "path": "skills/notes" }, { "path": "skills/plan" }],
        "panels": [{ "id": "p", "label": "Board", "slots": ["main"], "entry": "p.html" }],
        "layouts": [{ "id": "l", "label": "Editor", "arrangement": "editor" }] }"##;
    let v3 = package("1.2.0", more, &[SKILL_MD, ("skills/plan/SKILL.md", "x"), ("p.html", "x")]);
    assert_eq!(
        store.inspect(&v3).unwrap().access_grows,
        ["Adds a skill the agent can follow: plan", "Adds a panel: Board", "Adds a layout: Editor"]
    );
}
