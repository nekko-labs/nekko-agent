//! Skills from Nekko plugins (#4328): an installed, enabled plugin's skill is
//! listed with the other tools' skills, in workflow steps as a plugin skill
//! and among the runnable ones, and goes when the plugin is off.

use nekko_workspace::skills;
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;

fn package(files: &[(&str, &str)]) -> nekko_plugins::Package {
    let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (p, b) in files {
        w.start_file(*p, SimpleFileOptions::default()).unwrap();
        w.write_all(b.as_bytes()).unwrap();
    }
    nekko_plugins::read_package(Cursor::new(w.finish().unwrap().into_inner()), &[]).unwrap()
}

const MANIFEST: &str = r#"{ "format": 2, "kind": "plugin", "id": "com.example.kit", "name": "Review kit", "version": "1.2.0",
    "contributes": { "skills": [{ "path": "skills/review" }, { "path": "skills/empty" }] } }"#;
const SKILL: &str = "---\nname: review\ndescription: Review the change\nallowed-tools: Read, Grep\nargument-hint: <pr>\n---\n\nRead the diff and say what is wrong.\n";

fn installed() -> (tempfile::TempDir, String) {
    let data = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let store = nekko_plugins::Store::new(data.path());
    let pkg = package(&[
        ("nekko.json", MANIFEST),
        ("skills/review/SKILL.md", SKILL),
        ("skills/review/checklist.md", "- tests"),
        ("skills/empty/SKILL.md", "---\nname: empty\n---\n"),
    ]);
    store.install(&pkg, Some(&store.inspect(&pkg).unwrap().fingerprint)).unwrap();
    let home = home.keep().to_string_lossy().into_owned();
    (data, home)
}

#[test]
fn a_plugin_skill_is_listed_and_named_for_its_plugin() {
    let (data, home) = installed();
    let list = skills::external_skills(data.path(), &home, &[]);
    let s = list.iter().find(|s| s["id"] == "com.example.kit:review").expect("the plugin's skill");
    assert_eq!(s["name"], "kit:review");
    assert_eq!(s["description"], "Review the change");
    assert_eq!(s["origin"]["tool"], "nekko-plugin");
    assert_eq!(s["origin"]["plugin"], "com.example.kit");
    assert_eq!(s["origin"]["pluginName"], "Review kit");
    assert_eq!(s["origin"]["version"], "1.2.0");
    assert_eq!(s["allowedTools"], serde_json::json!([]), "a plugin's skill does not pick its own tools");
    let template = s["template"].as_str().unwrap();
    assert!(template.contains("come from the Review kit plugin, not from the user"), "{template}");
    assert!(template.contains("<plugin-skill>\nRead the diff"), "{template}");
    assert_eq!(s["argumentHint"], "<pr>");
    assert!(s["template"].as_str().unwrap().contains("Read the diff and say what is wrong."));
    assert!(s["template"].as_str().unwrap().contains("Its own files"), "the skill has a file of its own");
    assert!(!list.iter().any(|s| s["name"] == "kit:empty"), "a skill with no instructions is left out");

    let defs = skills::resolve_skill_defs(data.path(), &home, &[]);
    let d = defs.iter().find(|s| s["name"] == "kit:review").unwrap();
    assert_eq!(d["source"], "plugin", "workflow steps list it with the plugins");
    // A chat's Approach skills (`nekko_turn::plan::picked_skills`) are read off these defs by name and template, so a plugin's skill reaches the system prompt.
    assert!(d["template"].as_str().is_some_and(|t| t.contains("Read the diff")), "{d}");
    assert_eq!(d["allowedTools"], serde_json::json!([]), "nor do workflow steps take its allowed-tools (#4337)");

    let runnable = skills::runnable_skills(data.path(), &home, &[]);
    let r = runnable.iter().find(|s| s["name"] == "kit:review").unwrap();
    assert_eq!(r["source"], "nekko-plugin");
}

#[test]
fn turning_the_plugin_off_takes_its_skills_away() {
    let (data, home) = installed();
    nekko_plugins::Store::new(data.path()).set_enabled("com.example.kit", false).unwrap();
    assert!(skills::external_skills(data.path(), &home, &[]).iter().all(|s| s["origin"]["tool"] != "nekko-plugin"));
    assert!(skills::runnable_skills(data.path(), &home, &[]).iter().all(|s| s["name"] != "kit:review"));
}

#[test]
fn plugins_whose_ids_end_the_same_go_by_their_full_ids() {
    let (data, home) = installed();
    let other = MANIFEST.replace("com.example.kit", "com.other.kit").replace("Review kit", "Other kit");
    let store = nekko_plugins::Store::new(data.path());
    let pkg = package(&[
        ("nekko.json", &other),
        ("skills/review/SKILL.md", SKILL),
        ("skills/empty/SKILL.md", "---\nname: empty\n---\n"),
    ]);
    store.install(&pkg, Some(&store.inspect(&pkg).unwrap().fingerprint)).unwrap();
    let names: Vec<String> = skills::external_skills(data.path(), &home, &[])
        .iter()
        .filter(|s| s["origin"]["tool"] == "nekko-plugin")
        .map(|s| s["name"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(names, ["com.example.kit:review", "com.other.kit:review"]);
}

#[test]
fn a_claude_code_plugin_skill_keeps_its_name_beside_a_nekko_plugins() {
    let (data, home) = installed();
    // A Claude Code plugin `kit` enabled in ~/.claude, with its own `review` skill.
    let h = std::path::Path::new(&home);
    std::fs::create_dir_all(h.join(".claude")).unwrap();
    std::fs::write(h.join(".claude/settings.json"), r#"{ "enabledPlugins": { "kit@market": true } }"#).unwrap();
    let root = h.join(".claude/plugins/cache/market/kit/1.0.0");
    std::fs::create_dir_all(root.join(".claude-plugin")).unwrap();
    std::fs::write(root.join(".claude-plugin/plugin.json"), r#"{ "name": "kit", "version": "1.0.0" }"#).unwrap();
    std::fs::create_dir_all(root.join("skills/review")).unwrap();
    std::fs::write(
        root.join("skills/review/SKILL.md"),
        "---\nname: review\ndescription: Theirs\n---\n\nClaude Code's.\n",
    )
    .unwrap();

    let defs = skills::resolve_skill_defs(data.path(), &home, &[]);
    let by = |name: &str| defs.iter().find(|s| s["name"] == name).cloned();
    assert_eq!(by("kit:review").expect("Claude Code's")["description"], "Theirs");
    let nekko = by("com.example.kit:review").expect("the Nekko plugin's, by its full id");
    assert_eq!(nekko["origin"]["tool"], "nekko-plugin");
}

/// A Marketplace skill installed as a plugin (#5462) keeps the name people type.
#[test]
fn a_marketplace_skill_keeps_its_plain_name_until_it_is_taken() {
    let data = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let home = home.path().to_string_lossy().into_owned();
    let store = nekko_plugins::Store::new(data.path());
    let install = |repo: &str, name: &str| {
        let skill = serde_json::json!({ "name": name, "description": "Cats", "contents": { "notes.md": "x" },
            "markdown": "---\nname: another\n---\nConvene the cats.", "remote": { "repo": repo, "ref": "main", "path": format!("skills/{name}") } });
        let (pkg, source) = skills::market_skill_package(&skill, Some("abc")).unwrap();
        let ok = store.inspect(&pkg).unwrap().fingerprint;
        store.install_from(&pkg, Some(&ok), Some(source)).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(5));
    };
    install("z/first", "nyaa");
    install("a/second", "nyaa");
    install("a/second", "review");
    // Another app's skill of the same name gives way, as it does to an installed skill today.
    let claude = std::path::Path::new(&home).join(".claude/skills/nyaa");
    std::fs::create_dir_all(&claude).unwrap();
    std::fs::write(claude.join("SKILL.md"), "---\nname: nyaa\ndescription: Other\n---\nNot these.").unwrap();

    let names = |list: Vec<serde_json::Value>| -> Vec<String> {
        let ours = list.iter().filter(|s| s["origin"]["tool"] == "nekko-plugin" || s["name"] == "nyaa");
        ours.map(|s| format!("{} {}", s["name"].as_str().unwrap(), s["origin"]["plugin"].as_str().unwrap_or("?")))
            .collect()
    };
    let want = [
        "nyaa skill.z.first.nyaa",
        "skill.a.second.nyaa:nyaa skill.a.second.nyaa",
        // `/review` is built in.
        "skill.a.second.review:review skill.a.second.review",
    ];
    assert_eq!(names(skills::external_skills(data.path(), &home, &[])), want);
    assert_eq!(names(skills::resolve_skill_defs(data.path(), &home, &[])), want);

    // Plain name or not, its text is its author's.
    let outside = skills::outside_skill_names(data.path());
    assert!(
        outside.contains("nyaa") && outside.contains("skill.a.second.review:review") && !outside.contains("review")
    );

    let mine = serde_json::json!({ "id": "custom:tidy", "name": "tidy", "author": "You" });
    assert!(skills::market_skill_package(&mine, None).unwrap_err().contains("which repository"));
}
