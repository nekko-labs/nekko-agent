//! Every piece a plugin adds carries the plugin it came from, and goes when the plugin goes.

use nekko_plugins::{Level, Package, Store, origin_of, read_package};
use std::io::{Cursor, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use zip::write::SimpleFileOptions;

fn scratch() -> PathBuf {
    static N: AtomicUsize = AtomicUsize::new(0);
    let dir = std::env::temp_dir().join(format!(
        "nekko-plugins-provenance-{}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::SeqCst)
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn package(id: &str, contributes: &str, files: &[(&str, &str)]) -> Package {
    let manifest = format!(
        r#"{{ "format": 2, "kind": "plugin", "id": "{id}", "name": "Kit", "version": "1.0.0", "contributes": {contributes} }}"#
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

fn install(store: &Store, pkg: &Package) {
    let fp = store.inspect(pkg).unwrap().fingerprint;
    store.install(pkg, Some(&fp)).unwrap();
}

const KIT: &str = r##"{
    "themes": [{ "id": "calm", "label": "Calm", "mode": "dark", "accent": "#c084b5", "accent2": "#c99bb3" }],
    "skills": [{ "path": "skills/review" }],
    "commands": [{ "id": "tidy", "label": "Tidy up" }],
    "hooks": [{ "id": "fmt", "event": "PostToolUse", "command": "fmt.sh" }],
    "connectors": [{ "id": "notes", "name": "Notes", "url": "https://notes.example.com/mcp" }]
}"##;

#[test]
fn each_piece_names_its_plugin_and_its_files() {
    let data = scratch();
    let store = Store::new(&data);
    install(&store, &package("com.example.kit", KIT, &[("skills/review/SKILL.md", "# Review"), ("fmt.sh", "true")]));

    let c = store.contributions(false).unwrap();
    assert!(c.problems.is_empty());
    let ids: Vec<(&str, &str)> = c.items.iter().map(|i| (i.kind, i.id.as_str())).collect();
    assert_eq!(
        ids,
        [
            ("theme", "com.example.kit:calm"),
            ("command", "com.example.kit:tidy"),
            ("skill", "com.example.kit:review"),
            ("hook", "com.example.kit:fmt"),
            ("connector", "com.example.kit:notes"),
        ]
    );
    for i in &c.items {
        assert_eq!(i.from.plugin, "com.example.kit");
        assert_eq!(i.from.level, Level::Full, "the hook makes the whole plugin Full access");
        assert_eq!(origin_of(&i.id), Some(("com.example.kit", i.part.as_str())));
    }
    let skill = c.items.iter().find(|i| i.kind == "skill").unwrap();
    assert!(skill.path.as_ref().unwrap().join("SKILL.md").is_file());
    assert!(skill.path.as_ref().unwrap().starts_with(data.join("plugins")));
}

#[test]
fn turning_a_plugin_off_removing_it_or_safe_mode_takes_everything_away() {
    let store = Store::new(&scratch());
    install(&store, &package("com.example.kit", KIT, &[("skills/review/SKILL.md", "# Review"), ("fmt.sh", "true")]));
    install(
        &store,
        &package("com.example.other", r#"{ "savedPrompts": [{ "id": "hi", "label": "Hi", "text": "Hello" }] }"#, &[]),
    );
    let plugins_of = |store: &Store, safe: bool| {
        let mut p: Vec<String> = store.contributions(safe).unwrap().items.into_iter().map(|i| i.from.plugin).collect();
        p.dedup();
        p
    };
    assert_eq!(plugins_of(&store, false), ["com.example.kit", "com.example.other"]);
    assert!(plugins_of(&store, true).is_empty(), "safe mode starts with every plugin off");

    store.set_enabled("com.example.kit", false).unwrap();
    assert_eq!(plugins_of(&store, false), ["com.example.other"]);
    store.set_enabled("com.example.kit", true).unwrap();
    store.remove("com.example.kit").unwrap();
    assert_eq!(plugins_of(&store, false), ["com.example.other"]);
}

#[test]
fn a_damaged_plugin_is_left_out_and_reported() {
    let store = Store::new(&scratch());
    install(&store, &package("com.example.kit", KIT, &[("skills/review/SKILL.md", "# Review"), ("fmt.sh", "true")]));
    let p = &store.list().unwrap()[0];
    std::fs::write(store.plugin_dir(p).join("nekko.json"), "{").unwrap();
    let c = store.contributions(false).unwrap();
    assert!(c.items.is_empty());
    assert_eq!(c.problems.len(), 1);
    assert!(c.problems[0].starts_with("com.example.kit"));
}

#[test]
fn the_plugin_log_names_the_plugin_for_each_action() {
    let store = Store::new(&scratch());
    let pkg = package("com.example.kit", KIT, &[("skills/review/SKILL.md", "# Review"), ("fmt.sh", "true")]);
    install(&store, &pkg);
    store.set_enabled("com.example.kit", false).unwrap();
    store.set_enabled("com.example.kit", false).unwrap();
    store.set_enabled("com.example.kit", true).unwrap();
    store.remove("com.example.kit").unwrap();

    let events: Vec<String> =
        store.log_events(10).into_iter().map(|e| format!("{} {} {}", e.event, e.plugin, e.name)).collect();
    assert_eq!(
        events,
        [
            "removed com.example.kit Kit",
            "enabled com.example.kit Kit",
            "disabled com.example.kit Kit",
            "installed com.example.kit Kit",
        ],
        "newest first, and switching to the same state logs nothing"
    );
    assert_eq!(store.log_events(1).len(), 1);
}
