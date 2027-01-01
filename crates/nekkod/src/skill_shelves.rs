//! The default GitHub shelves of the Marketplace, read from `skills-shelves.json`
//! on the data branch `data/skills-index` (written by scripts/skills-ranking.mjs
//! and scripts/skills-shelves-lib.mjs). A default shelf comes from that file, so
//! showing it costs no GitHub call per user: the daily job makes one repository
//! call and one tree call per shelf, once a day.
//!
//! The file is downloaded by skill_ranking's code: when the Marketplace opens, at
//! most every 6 hours, with the hash check and the kept copy. Refresh on a default
//! shelf refreshes the file. A shelf a person adds is not in it and keeps the
//! per-shelf Load in skill_sources.rs. Installing still reads the SKILL.md from GitHub.

use crate::skill_ranking::{Feed, load_feed};
use crate::skill_sources::github_tree_url;
use serde_json::{Map, Value, json};
use std::path::Path;

/// The default shelves as `(repo, label, folder)`. The same list as DEFAULT_SKILL_SOURCES
/// (packages/shared/src/skill-sources.ts) and scripts/skill-shelves.json; a test keeps them in step.
pub const DEFAULT_SHELVES: &[(&str, &str, &str)] = &[("nekko-labs/vaizer", "Nekko Labs", "plugins/vaizer/skills")];

/// `skills-shelves.json` and its kept copy. The answer is `{ index, fetchedAt, stale, reason? }`.
pub const FEED: Feed =
    Feed { file: "skills-shelves.json", cache: "skill-shelves.json", key: "index", parse: parse_shelves };

/// The shelves file as the Marketplace sees it: the kept copy while fresh, else
/// fetched from `base`. `refresh` forces a download.
pub async fn load(dir: &Path, base: &str, refresh: bool) -> Value {
    load_feed(dir, base, &FEED, true, refresh).await
}

/// Whether a configured shelf is a default one: the same repository (any case) and
/// folder, and no ref. Only those come from the file; any other shelf keeps Load.
pub fn is_default(source: &Value) -> bool {
    let repo = source.get("repo").and_then(Value::as_str).unwrap_or_default();
    let path = source.get("path").and_then(Value::as_str).unwrap_or_default();
    let has_ref = source.get("ref").and_then(Value::as_str).is_some_and(|r| !r.is_empty());
    !has_ref && DEFAULT_SHELVES.iter().any(|(r, _, p)| r.eq_ignore_ascii_case(repo) && *p == path)
}

/// Schema 1 with a `shelves` array. Each shelf is kept as the job wrote it.
fn parse_shelves(text: &str) -> Result<Value, &'static str> {
    let v: Value = serde_json::from_str(text).map_err(|_| "bad-file")?;
    if v.get("schema").and_then(Value::as_u64) != Some(1) {
        return Err("bad-file");
    }
    let shelves = v.get("shelves").and_then(Value::as_array).ok_or("bad-file")?;
    Ok(json!({
        "schema": 1,
        "generatedAt": v.get("generatedAt").cloned().unwrap_or(Value::Null),
        "shelves": shelves,
    }))
}

/// A default shelf as the listing the Marketplace shows, from `load`'s answer (no network).
/// Its state is `index`, never `none`, so no Load is offered: when the file has no
/// copy of the shelf, the listing is an `error` that says so, and Refresh asks for the file again.
pub fn listing(source: &Value, answer: &Value) -> Value {
    let mut item = Map::new();
    item.insert("source".into(), source.clone());
    let index = &answer["index"];
    let shelf = index["shelves"].as_array().and_then(|shelves| shelves.iter().find(|s| same_shelf(s, source)));
    let Some(shelf) = shelf else {
        let why = if index.is_null() {
            "The skills index has no copy yet. It appears after the next daily update."
        } else {
            "This shelf is not in the skills index yet."
        };
        item.insert("skills".into(), json!([]));
        item.insert("state".into(), json!("error"));
        item.insert("error".into(), json!(why));
        return Value::Object(item);
    };
    let skills: Vec<Value> = shelf["skills"]
        .as_array()
        .map(|list| list.iter().filter_map(|s| listed_skill(shelf, s)).collect())
        .unwrap_or_default();
    item.insert("skills".into(), Value::Array(skills));
    if let Some(stars) = shelf.get("stars").filter(|s| s.is_number()) {
        item.insert("stars".into(), stars.clone());
    }
    if let Some(license) = shelf.get("license").filter(|s| s.is_string()) {
        item.insert("license".into(), license.clone());
    }
    if let Some(at) = answer.get("fetchedAt").filter(|v| v.is_number()) {
        item.insert("fetchedAt".into(), at.clone());
    }
    // Stale: the job could not read this shelf on its last run, or the file could not be refreshed.
    let stale = shelf.get("stale").and_then(Value::as_bool).unwrap_or(false)
        || answer.get("stale").and_then(Value::as_bool).unwrap_or(false);
    item.insert("stale".into(), json!(stale));
    item.insert("state".into(), json!("index"));
    Value::Object(item)
}

fn same_shelf(shelf: &Value, source: &Value) -> bool {
    let text = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).unwrap_or_default().to_ascii_lowercase();
    text(shelf, "repo") == text(source, "repo") && text(shelf, "path") == text(source, "path")
}

/// One skill of an indexed shelf in the shape a live listing has, so install works the same.
fn listed_skill(shelf: &Value, skill: &Value) -> Option<Value> {
    let repo = shelf.get("repo")?.as_str()?;
    let r#ref = shelf.get("ref")?.as_str()?;
    let path = skill.get("path").and_then(Value::as_str).unwrap_or_default();
    let mut s = Map::new();
    s.insert("id".into(), json!(skill.get("id")?.as_str()?));
    s.insert("name".into(), json!(skill.get("name")?.as_str()?));
    s.insert("description".into(), json!(skill.get("description").and_then(Value::as_str).unwrap_or_default()));
    s.insert("repo".into(), json!(repo));
    s.insert("ref".into(), json!(r#ref));
    s.insert("path".into(), json!(path));
    s.insert("sourceUrl".into(), json!(github_tree_url(repo, r#ref, path)));
    if let Some(license) = skill.get("license").and_then(Value::as_str) {
        s.insert("license".into(), json!(license));
    }
    if let Some(blocked) = skill.get("blocked").and_then(Value::as_str) {
        s.insert("blocked".into(), json!(blocked));
    }
    if let Some(files) = skill.get("files").filter(|f| f.is_array()) {
        s.insert("files".into(), files.clone());
    }
    if let Some(extra) = skill.get("extraFiles").and_then(Value::as_bool) {
        s.insert("extraFiles".into(), json!(extra));
    }
    if let Some(stars) = shelf.get("stars").filter(|v| v.is_number()) {
        s.insert("stars".into(), stars.clone());
    }
    Some(Value::Object(s))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::skill_ranking::tests::{dir, host, served, sha_hex};
    use std::sync::atomic::Ordering;

    const SHELVES_FILE: &str = r#"{"schema":1,"generatedAt":"2026-12-18T04:00:00Z","shelves":[
        {"repo":"nekko-labs/vaizer","label":"Nekko Labs","ref":"main","path":"plugins/vaizer/skills","stars":90,"license":"MIT","stale":false,
         "skills":[
           {"id":"gh-nekko-labs-vaizer-brainstorm","name":"brainstorm","description":"Plan first","path":"plugins/vaizer/skills/brainstorm","license":"MIT"},
           {"id":"gh-nekko-labs-vaizer-locked","name":"locked","description":"No copy","path":"plugins/vaizer/skills/locked","license":"proprietary","blocked":"Its license reserves all rights, so Nekko Agent links to it instead of installing a copy."}
         ]}
    ]}"#;

    fn source(repo: &str, path: &str) -> Value {
        json!({ "repo": repo, "path": path })
    }

    #[test]
    fn the_default_list_is_the_one_the_job_reads() {
        let job: Value = serde_json::from_str(include_str!("../../../scripts/skill-shelves.json")).unwrap();
        let job: Vec<(String, String, String)> = job
            .as_array()
            .unwrap()
            .iter()
            .map(|s| {
                (
                    s["repo"].as_str().unwrap().into(),
                    s["label"].as_str().unwrap().into(),
                    s["path"].as_str().unwrap().into(),
                )
            })
            .collect();
        let daemon: Vec<(String, String, String)> =
            DEFAULT_SHELVES.iter().map(|(r, l, p)| (r.to_string(), l.to_string(), p.to_string())).collect();
        assert_eq!(
            daemon, job,
            "crates/nekkod/src/skill_shelves.rs and scripts/skill-shelves.json must list the same shelves"
        );
    }

    #[test]
    fn only_the_default_shelves_without_a_ref_are_read_from_the_file() {
        assert!(is_default(&source("Nekko-Labs/Vaizer", "plugins/vaizer/skills")));
        assert!(!is_default(&source("anthropics/skills", "skills")));
        assert!(is_default(
            &json!({ "repo": "nekko-labs/vaizer", "label": "Nekko Labs", "path": "plugins/vaizer/skills" })
        ));
        assert!(!is_default(&json!({ "repo": "nekko-labs/vaizer", "path": "skills", "ref": "dev" })));
        assert!(!is_default(&source("nekko-labs/vaizer", "other")));
        assert!(!is_default(&source("me/my-skills", "skills")));
    }

    #[test]
    fn an_indexed_shelf_lists_its_skills_with_no_load_state() {
        let answer =
            json!({ "index": parse_shelves(SHELVES_FILE).unwrap(), "fetchedAt": 1_700_000_000_000i64, "stale": false });
        let item = listing(&source("nekko-labs/vaizer", "plugins/vaizer/skills"), &answer);
        assert_eq!(item["state"], "index");
        assert_eq!(item["stars"], 90);
        assert_eq!(item["license"], "MIT");
        assert_eq!(item["stale"], false);
        let skills = item["skills"].as_array().unwrap();
        assert_eq!(skills.len(), 2);
        assert_eq!(skills[0]["id"], "gh-nekko-labs-vaizer-brainstorm");
        assert_eq!(skills[0]["repo"], "nekko-labs/vaizer");
        assert_eq!(skills[0]["ref"], "main", "install fetches SKILL.md from this ref");
        assert_eq!(skills[0]["path"], "plugins/vaizer/skills/brainstorm");
        assert_eq!(
            skills[0]["sourceUrl"],
            "https://github.com/nekko-labs/vaizer/tree/main/plugins/vaizer/skills/brainstorm"
        );
        assert_eq!(skills[0].get("blocked"), None);
        assert_eq!(
            skills[1]["blocked"],
            "Its license reserves all rights, so Nekko Agent links to it instead of installing a copy.",
            "the job's blocked reason is carried over"
        );
    }

    #[test]
    fn a_shelf_the_file_has_no_copy_of_is_an_error_not_a_load() {
        let missing = listing(
            &source("nekko-labs/vaizer", "plugins/vaizer/skills"),
            &json!({ "index": null, "fetchedAt": null, "stale": true }),
        );
        assert_eq!(missing["state"], "error");
        assert_eq!(missing["skills"], json!([]));
        let absent = listing(
            &source("nekko-labs/vaizer", "plugins/vaizer/skills/extra"),
            &json!({ "index": parse_shelves(SHELVES_FILE).unwrap(), "stale": false }),
        );
        assert_eq!(absent["state"], "error");
        assert!(absent["error"].as_str().unwrap().contains("not in the skills index"));
    }

    #[test]
    fn a_shelf_from_a_stale_copy_says_so() {
        let answer = json!({ "index": parse_shelves(SHELVES_FILE).unwrap(), "fetchedAt": 1, "stale": true, "reason": "unreachable" });
        assert_eq!(listing(&source("nekko-labs/vaizer", "plugins/vaizer/skills"), &answer)["stale"], true);
    }

    #[test]
    fn a_file_of_another_schema_or_without_shelves_is_refused() {
        assert_eq!(parse_shelves(&SHELVES_FILE.replace("\"schema\":1", "\"schema\":2")), Err("bad-file"));
        assert_eq!(parse_shelves(r#"{"schema":1}"#), Err("bad-file"));
        assert_eq!(parse_shelves("not json"), Err("bad-file"));
    }

    #[tokio::test]
    async fn a_downloaded_file_is_kept_and_served_without_the_network_while_fresh() {
        let (base, hits, server) =
            host(served(FEED.file, SHELVES_FILE, &format!("{}\n", sha_hex(SHELVES_FILE.as_bytes())))).await;
        let d = dir("shelves-valid");
        let out = load(&d, &base, false).await;
        assert_eq!(out["stale"], false, "{out}");
        assert_eq!(out["index"]["shelves"][0]["repo"], "nekko-labs/vaizer");
        assert_eq!(hits.load(Ordering::SeqCst), 2, "the file and its sidecar");

        let (dead, hits2, server2) = host(vec![]).await;
        let again = load(&d, &dead, false).await;
        assert_eq!(again["index"]["shelves"][0]["repo"], "nekko-labs/vaizer", "served from the kept copy");
        assert_eq!(hits2.load(Ordering::SeqCst), 0);
        let _ = std::fs::remove_dir_all(&d);
        server.abort();
        server2.abort();
    }

    #[tokio::test]
    async fn a_bad_hash_keeps_the_last_good_shelves() {
        let (base, _, server) = host(served(FEED.file, SHELVES_FILE, &"0".repeat(64))).await;
        let d = dir("shelves-badhash");
        let old = SHELVES_FILE.replace("nekko-labs/vaizer", "old/copy");
        write_kept(&d, &old, 1);

        let out = load(&d, &base, true).await;
        assert_eq!(out["stale"], true, "{out}");
        assert_eq!(out["reason"], "bad-hash");
        assert_eq!(out["index"]["shelves"][0]["repo"], "old/copy", "{out}");
        let _ = std::fs::remove_dir_all(&d);
        server.abort();
    }

    fn write_kept(dir: &Path, text: &str, at: i64) {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(dir.join(FEED.cache), json!({ "fetchedAt": at, "text": text }).to_string()).unwrap();
    }
}
