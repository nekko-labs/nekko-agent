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

/// Installing from the Marketplace makes a plugin (#5462), beside a whole row an older app can read.
#[test]
fn installing_a_marketplace_skill_makes_a_plugin_and_removing_it_takes_both() {
    let data = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap().keep().to_string_lossy().into_owned();
    let dir = data.path();
    let store = nekko_plugins::Store::new(dir);
    let commit = "0123456789abcdef0123456789abcdef01234567";
    let skill = |name: &str, level: &str, contents: serde_json::Value| {
        serde_json::json!({ "id": format!("gh-o-r-{name}"), "name": name, "description": "Cats", "level": level, "contents": contents, "template": "t", "instructions": "Convene.",
            "markdown": format!("---\nname: {name}\ndescription: Cats\n---\nConvene the cats."), "remote": { "repo": "o/r", "ref": "main", "path": format!("skills/{name}"), "commit": commit } })
    };
    let nekko = serde_json::json!("nekko-agent");
    let install = |s: &serde_json::Value| skills::install(dir, &home, &s["id"], Some(&nekko), Some(s)).unwrap();
    let named = |list: Vec<serde_json::Value>, name: &str| -> Vec<serde_json::Value> {
        list.into_iter().filter(|s| s["name"] == name).collect()
    };

    let nyaa = skill("nyaa", "mod", serde_json::json!({}));
    let row = install(&nyaa)["installed"][0].clone();
    assert_eq!((&row["plugin"], &row["enabled"]), (&serde_json::json!("skill.o.r.nyaa"), &serde_json::json!(true)));
    assert_eq!(row["skill"]["markdown"], nyaa["markdown"], "an older app still finds the skill in its row");
    let saved = std::fs::read_to_string(dir.join("skills.json")).unwrap();
    assert!(!saved.contains("\"enabled\""), "on and off is the plugin's to keep: {saved}");
    let source = store.list().unwrap()[0].source.clone().unwrap();
    assert_eq!((source.commit.as_str(), source.path.as_deref()), (commit, Some("skills/nyaa")));

    // Listed once everywhere, as a Marketplace skill, under the name people type.
    let run = named(skills::runnable_skills(dir, &home, &[]), "nyaa");
    assert_eq!((run.len(), &run[0]["source"]), (1, &serde_json::json!("marketplace")));
    let text = run[0]["template"].as_str().unwrap();
    assert!(text.contains("the nyaa skill from the Marketplace (o/r), not from the user"), "{text}");
    let step = named(skills::resolve_skill_defs(dir, &home, &[]), "nyaa");
    assert_eq!((step.len(), &step[0]["source"]), (1, &serde_json::json!("installed")));
    assert_eq!(step[0]["id"], nyaa["id"], "an automation's step saved this id");
    assert_eq!(install(&nyaa)["message"], "Already installed.");

    // Off, it is gone from every list and still a row.
    store.set_enabled("skill.o.r.nyaa", false).unwrap();
    assert!(named(skills::runnable_skills(dir, &home, &[]), "nyaa").is_empty());
    assert_eq!(skills::list_installed(dir)[0]["enabled"], false);

    // A script needs the person's yes, and then has a folder the agent can run it from.
    let mut full = skill("notes", "full", serde_json::json!({ "run.sh": "echo hi" }));
    assert_eq!(install(&full)["ok"], false);
    assert_eq!(store.list().unwrap().len(), 1, "a refused skill leaves nothing");
    full["acceptFullAccess"] = serde_json::json!(true);
    assert_eq!(install(&full)["ok"], true);
    let dir_of =
        named(skills::external_skills(dir, &home, &[]), "notes")[0]["origin"]["dir"].as_str().unwrap().to_string();
    assert!(std::path::Path::new(&dir_of).join("run.sh").is_file());

    // Removing takes both, from either side.
    assert_eq!(skills::uninstall(dir, &nyaa["id"], Some(&nekko)).unwrap().len(), 1);
    assert_eq!(store.list().unwrap().len(), 1);
    store.remove("skill.o.r.notes").unwrap();
    // Without its plugin (a copied profile), the row still runs on its own.
    assert_eq!(skills::list_installed(dir)[0].get("plugin"), None);
    assert_eq!(named(skills::runnable_skills(dir, &home, &[]), "notes").len(), 1);
    skills::forget_plugin(dir, "skill.o.r.notes").unwrap();
    assert!(skills::list_installed(dir).is_empty());

    // Your own skill, and a copy in another app, stay as they were.
    let mine = serde_json::json!({ "id": "custom:tidy", "name": "tidy", "author": "You", "template": "Tidy.", "instructions": "" });
    assert_eq!(install(&mine)["installed"][0].get("plugin"), None);
    let claude = serde_json::json!("claude");
    skills::install(dir, &home, &nyaa["id"], Some(&claude), Some(&nyaa)).unwrap();
    assert!(store.list().unwrap().is_empty());
}

/// The skills installed before they were plugins (#5462), in a list shaped like a real one from October:
/// the app's older name as target, no level, no repository but in the address, and some with no text left.
#[test]
fn installed_skills_move_to_plugins_and_nothing_is_lost() {
    use serde_json::{Value, json};
    let data = tempfile::tempdir().unwrap();
    let dir = data.path();
    let home = tempfile::tempdir().unwrap().keep().to_string_lossy().into_owned();
    let store = nekko_plugins::Store::new(dir);
    let vaizer = |name: &str| {
        json!({ "skillId": format!("vaizer-{name}"), "target": "agent-nekko", "installedAt": 1, "skill": {
            "id": format!("vaizer-{name}"), "name": name, "description": format!("Short {name}"), "author": "Nekko Labs", "source": "vaizer", "template": "t", "instructions": "Do it.",
            "markdown": format!("---\nname: {name}\ndescription: A long text for the agent\n---\nDo {name}."), "url": format!("https://github.com/nekko-labs/vaizer/tree/main/plugins/vaizer/skills/{name}") } })
    };
    let with = |mut r: Value, id: &str, extra: Value| {
        r["skillId"] = json!(id);
        r["skill"]["id"] = json!(id);
        for (k, v) in extra.as_object().unwrap() {
            if k == "level" { r[k] = v.clone() } else { r["skill"][k] = v.clone() }
        }
        r
    };
    let other = |name: &str| json!({ "url": "https://example.com/x", "name": name, "remote": { "repo": "o/r", "ref": "main", "path": name } });
    let mut asked = other("asked");
    asked["contents"] = json!({ "run.sh": "x" });
    asked["level"] = json!("full");
    let mut never_asked = other("never");
    never_asked["contents"] = json!({ "run.sh": "x" });
    let before = json!([
        vaizer("nyaa"),
        { "skillId": "agent-nekko-changelog", "target": "agent-nekko", "installedAt": 1 },
        vaizer("resume-checker"),
        with(vaizer("x"), "custom:mine", json!({ "name": "mine", "author": "You", "url": null })),
        with(vaizer("asked"), "gh-asked", asked),
        with(vaizer("never"), "gh-never", never_asked),
        with(vaizer("nowhere"), "nowhere", json!({ "url": "https://example.com/x" })),
        with(vaizer("empty"), "empty", json!({ "markdown": "---\nname: empty\n---\n", "url": "https://github.com/o/r/tree/main/empty" })),
        with(vaizer("nyaa"), "gh-o-nyaa", json!({ "remote": { "repo": "a/other", "ref": "main", "path": "nyaa" } })),
    ]);
    std::fs::write(dir.join("skills.json"), before.to_string()).unwrap();
    let on_disk =
        || -> Vec<Value> { serde_json::from_slice(&std::fs::read(dir.join("skills.json")).unwrap()).unwrap() };
    let runs = || -> Vec<(String, String)> {
        let list = skills::resolve_skill_defs(dir, &home, &[]);
        let ours = list.iter().filter(|s| s["source"] == "installed");
        let mut out: Vec<_> =
            ours.map(|s| (s["name"].to_string(), format!("{} {}", s["id"], s["description"]))).collect();
        out.sort();
        out
    };
    let ran = runs();

    assert_eq!(skills::move_installs_to_plugins(dir).unwrap(), ["nyaa", "resume-checker", "asked", "nyaa"]);
    let plugins: Vec<_> = store.list().unwrap().into_iter().map(|p| (p.id, p.enabled)).collect();
    let want = [
        "skill.a.other.nyaa",
        "skill.nekko-labs.vaizer.nyaa",
        "skill.nekko-labs.vaizer.resume-checker",
        "skill.o.r.asked",
    ];
    assert_eq!(plugins, want.map(|id| (id.to_string(), true)));

    // Every row is there, the same but for its plugin: that is what an older app reads.
    let after = on_disk();
    let bare: Vec<Value> = after
        .iter()
        .cloned()
        .map(|mut r| {
            r.as_object_mut().unwrap().remove("plugin");
            r
        })
        .collect();
    assert_eq!(Value::Array(bare), before);
    assert_eq!(
        after.iter().map(|r| r["plugin"].is_string()).collect::<Vec<_>>(),
        [true, false, true, false, true, false, false, false, true]
    );
    assert_eq!(
        serde_json::from_slice::<Value>(&std::fs::read(dir.join("skills.before-plugins.json")).unwrap()).unwrap(),
        before
    );

    // What ran still runs, by the same names and ids. The second `nyaa`, which the first hid, can be used now.
    let now = runs();
    assert!(ran.iter().all(|s| now.contains(s)), "{ran:?} {now:?}");
    assert_eq!(now.len(), ran.len() + 1);
    assert!(
        now.contains(&("\"nyaa\"".into(), "\"vaizer-nyaa\" \"Short nyaa\"".into())),
        "the first installed keeps the name: {now:?}"
    );

    // Again: nothing to do. Off stays off.
    store.set_enabled(want[1], false).unwrap();
    assert!(skills::move_installs_to_plugins(dir).unwrap().is_empty());
    assert!(!store.list().unwrap()[1].enabled);

    // Stopped after the plugin was written and before its row was: the row is marked, and nothing is written twice.
    let mut half = on_disk();
    half[2].as_object_mut().unwrap().remove("plugin");
    std::fs::write(dir.join("skills.json"), Value::Array(half).to_string()).unwrap();
    assert_eq!(skills::move_installs_to_plugins(dir).unwrap(), ["resume-checker"]);
    assert_eq!((on_disk(), store.list().unwrap().len()), (after.clone(), 4));

    // A copied profile has the rows and no plugins: they are made again.
    let copy = tempfile::tempdir().unwrap();
    std::fs::copy(dir.join("skills.json"), copy.path().join("skills.json")).unwrap();
    assert_eq!(skills::move_installs_to_plugins(copy.path()).unwrap().len(), 4);

    // The same skill added again from the Marketplace shares the plugin, and one Remove takes both.
    let mut again = after[0]["skill"].clone();
    again["id"] = json!("gh-nekko-labs-vaizer-nyaa");
    again["remote"] = json!({ "repo": "nekko-labs/vaizer", "ref": "main", "path": "plugins/vaizer/skills/nyaa" });
    let nekko = json!("nekko-agent");
    assert_eq!(skills::install(dir, &home, &again["id"], Some(&nekko), Some(&again)).unwrap()["ok"], true);
    assert_eq!(store.list().unwrap().len(), 4);
    assert_eq!(skills::uninstall(dir, &again["id"], Some(&nekko)).unwrap().len(), 8);
    assert_eq!(store.list().unwrap().len(), 3);

    // A damaged list is left for the person, not taken for an empty one.
    std::fs::write(dir.join("skills.json"), "[{").unwrap();
    assert!(skills::move_installs_to_plugins(dir).is_err());
    assert_eq!(std::fs::read_to_string(dir.join("skills.json")).unwrap(), "[{");
    assert_eq!(store.list().unwrap().len(), 3);
}
