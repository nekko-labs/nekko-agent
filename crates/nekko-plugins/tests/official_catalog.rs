//! The repository's own `plugins/` folder (#4338): Nekko's official catalog and
//! safety list read cleanly, each release's files are the bytes at its commit,
//! and a listed plugin's folder still matches its newest release.

use nekko_plugins::catalog::{parse_catalog, release_of};
use nekko_plugins::kill_list::parse_kill_list;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::Command;

fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn hex(b: &[u8]) -> String {
    Sha256::digest(b).iter().map(|x| format!("{x:02x}")).collect()
}

#[test]
fn the_official_catalog_and_safety_list_read_cleanly() {
    let text = std::fs::read_to_string(repo().join("plugins/index.json")).unwrap();
    let catalog = parse_catalog(&text, true).unwrap();
    assert!(catalog.skipped.is_empty(), "plugins/index.json has entries Nekko Agent leaves out: {:?}", catalog.skipped);
    let list = std::fs::read_to_string(repo().join("plugins/kill-list.json")).unwrap();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    parse_kill_list(&list, None, now).unwrap();
}

#[test]
fn each_release_is_the_bytes_at_its_commit_and_the_folder_its_newest() {
    let text = std::fs::read_to_string(repo().join("plugins/index.json")).unwrap();
    let catalog = parse_catalog(&text, true).unwrap();
    for entry in &catalog.plugins {
        let folder = entry.source.path.clone().unwrap_or_default();
        for r in &entry.releases {
            for f in &r.files {
                let spec = format!("{}:{folder}/{}", r.commit, f.path);
                let out = Command::new("git").args(["show", &spec]).current_dir(repo()).output().unwrap();
                // A shallow clone may not have the commit; scripts/check-plugin-catalog.mjs fetches and checks it in CI.
                if !out.status.success() {
                    eprintln!("skipped {spec}: not in this clone");
                    continue;
                }
                assert_eq!(
                    (hex(&out.stdout), out.stdout.len() as u64),
                    (f.sha256.clone(), f.size),
                    "{} {}: {spec}",
                    entry.id,
                    r.version
                );
            }
        }
        // The folder as it is now must still be the newest release: change it only with a new version and release.
        let dir = repo().join(&folder);
        if dir.is_dir() {
            let files = nekko_plugins::claude_code::read_dir(&dir).unwrap();
            let now = release_of(files, &entry.releases[0].commit).unwrap();
            assert_eq!(
                now.content_hash, entry.releases[0].content_hash,
                "{folder} changed since its newest release: raise its version and list a new release (plugins/README.md)"
            );
        }
    }
}
