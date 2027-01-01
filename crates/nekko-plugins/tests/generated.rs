//! The committed schema and TypeScript types are what the crate generates, and
//! the schema's patterns agree with the reader's checks.
//!
//! After changing the crate, refresh them with
//! `UPDATE_GOLDEN=1 cargo test -p nekko-plugins --test generated`.

use nekko_plugins::{
    SCHEMA_PATH, TYPESCRIPT_PATH, is_host, is_part_id, is_plugin_id, is_semver, safe_package_path, schema, typescript,
};
use std::path::PathBuf;

fn repo(rel: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..").join(rel)
}

fn current(rel: &str, want: &str) {
    let path = repo(rel);
    if std::env::var("UPDATE_GOLDEN").is_ok_and(|v| v == "1") {
        std::fs::write(&path, want).unwrap();
        return;
    }
    // A Windows checkout with core.autocrlf (CI's runners) has CRLF line ends.
    let have = std::fs::read_to_string(&path).unwrap_or_default().replace("\r\n", "\n");
    assert!(
        have == want,
        "{rel} is out of date: run `UPDATE_GOLDEN=1 cargo test -p nekko-plugins --test generated` and commit it"
    );
}

#[test]
fn the_committed_schema_is_current() {
    let mut text = serde_json::to_string_pretty(&schema()).unwrap();
    text.push('\n');
    current(SCHEMA_PATH, &text);
}

#[test]
fn the_committed_typescript_is_current() {
    current(TYPESCRIPT_PATH, &typescript());
}

fn pattern(pointer: &str) -> regress::Regex {
    let s = schema();
    let p = s.pointer(pointer).and_then(|v| v.as_str()).unwrap_or_else(|| panic!("no pattern at {pointer}"));
    regress::Regex::new(p).unwrap()
}

fn agree(pointer: &str, check: fn(&str) -> bool, samples: &[&str]) {
    let re = pattern(pointer);
    for s in samples {
        assert_eq!(re.find(s).is_some(), check(s), "{pointer} and the reader disagree on {s:?}");
    }
}

#[test]
fn schema_patterns_agree_with_the_reader() {
    agree(
        "/properties/id/pattern",
        is_plugin_id,
        &["com.example.x", "io.x-y", "com", "Com.x", "com..x", "com.x.", "a_b.c", "a1.b-2.c"],
    );
    agree("/$defs/partId/pattern", is_part_id, &["panel", "panel.main-2", "-p", "P", "a", "p_q"]);
    agree(
        "/properties/version/pattern",
        is_semver,
        &["1.2.0", "1.2.0-beta.1", "1.2.0+b.5", "1.2", "v1.2.0", "1.2.0-", "1.2.0-a_b"],
    );
    agree(
        "/properties/network/properties/hosts/items/pattern",
        is_host,
        &[
            "api.example.com",
            "api.example.com:8443",
            "localhost",
            "API.example.com",
            "a.b:",
            "10.0.0.1",
            "10.0.0.1:80",
            "1password.com",
            "printer.local",
            "nas.home.arpa:8080",
            "db.internal",
            "local.example.com",
        ],
    );
    agree(
        "/$defs/path/pattern",
        safe_package_path,
        &["panel.html", "a/b.js", "x", "../x", "a/../x", "/x", "C:/x", "a\\b", "a/./b", "a//b", "a/", ".", ".."],
    );
}
