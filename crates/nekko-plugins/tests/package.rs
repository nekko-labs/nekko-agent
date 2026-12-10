//! Reading whole `.nekko` zips, built in memory, including hostile ones.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use nekko_plugins::{Level, SigningKey, VerifyingKey, listing, read_package, sign_listing};
use std::collections::BTreeMap;
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;

fn zip_of(files: &[(&str, &[u8])]) -> Vec<u8> {
    let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (path, bytes) in files {
        w.start_file(*path, SimpleFileOptions::default()).unwrap();
        w.write_all(bytes).unwrap();
    }
    w.finish().unwrap().into_inner()
}

const CALM: &str = r##"{ "format": 2, "kind": "plugin", "id": "com.example.calm", "name": "Calm", "version": "1.0.0",
  "contributes": { "themes": [{ "id": "calm", "label": "Calm", "mode": "light", "accent": "#5a2352", "accent2": "#8a4a7f" }] } }"##;

#[test]
fn a_good_package_reads_with_its_level() {
    let p = read_package(Cursor::new(zip_of(&[("nekko.json", CALM.as_bytes()), ("themes/calm.json", b"{}")])), &[])
        .unwrap();
    assert_eq!(p.manifest.id, "com.example.calm");
    assert_eq!(p.manifest.level, Level::Style);
    assert_eq!(p.files.len(), 2);
    assert!(!p.signature.verified);
    assert_eq!(p.signature.reason.as_deref(), Some("no SIGNATURES file"));
}

#[test]
fn a_signed_package_is_verified() {
    let key = SigningKey::from_slice(&[9u8; 32]).unwrap();
    let mut files: BTreeMap<String, Vec<u8>> =
        [("nekko.json", CALM.as_bytes()), ("themes/calm.json", b"{}".as_slice())]
            .iter()
            .map(|(p, b)| (p.to_string(), b.to_vec()))
            .collect();
    let sigs = sign_listing(&listing(&files), "nekko-2026", &key).unwrap();
    files.insert("SIGNATURES".into(), sigs.into_bytes());
    let pairs: Vec<(&str, &[u8])> = files.iter().map(|(p, b)| (p.as_str(), b.as_slice())).collect();
    let trusted = vec![("nekko-2026".to_string(), *key.verifying_key())];
    let p = read_package(Cursor::new(zip_of(&pairs)), &trusted).unwrap();
    assert!(p.signature.verified);
    assert_eq!(p.signature.key_id.as_deref(), Some("nekko-2026"));
}

#[test]
fn packages_signed_by_the_typescript_signer_still_verify() {
    let fixture: serde_json::Value = serde_json::from_str(include_str!("golden/signed-by-webcrypto.json")).unwrap();
    let key = VerifyingKey::from_sec1_bytes(&B64.decode(fixture["publicKeySec1"].as_str().unwrap()).unwrap()).unwrap();
    let files: std::collections::BTreeMap<String, Vec<u8>> = fixture["files"]
        .as_object()
        .unwrap()
        .iter()
        .map(|(p, b)| (p.clone(), B64.decode(b.as_str().unwrap()).unwrap()))
        .collect();
    let trusted = vec![(fixture["keyId"].as_str().unwrap().to_string(), key)];
    // The signature only: the fixture's manifest predates themes having colours (#4327).
    let v = nekko_plugins::verify(&files, &trusted);
    assert!(v.verified, "{v:?}");
}

#[test]
fn hostile_and_broken_packages_are_refused() {
    assert_eq!(read_package(Cursor::new(b"not a zip".to_vec()), &[]).unwrap_err(), ["this file is not a zip archive"]);

    let escape = zip_of(&[("nekko.json", CALM.as_bytes()), ("../outside.txt", b"x")]);
    assert_eq!(
        read_package(Cursor::new(escape), &[]).unwrap_err(),
        ["../outside.txt is not a path inside the package"]
    );

    let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
    w.start_file("nekko.json", SimpleFileOptions::default()).unwrap();
    w.write_all(CALM.as_bytes()).unwrap();
    w.add_symlink("link", "/etc/passwd", SimpleFileOptions::default()).unwrap();
    let link = w.finish().unwrap().into_inner();
    assert_eq!(read_package(Cursor::new(link), &[]).unwrap_err(), ["link is a link, which packages may not contain"]);

    let no_manifest = zip_of(&[("README.md", b"hi")]);
    assert_eq!(read_package(Cursor::new(no_manifest), &[]).unwrap_err(), ["nekko.json is missing"]);

    let style_with_code = zip_of(&[("nekko.json", CALM.as_bytes()), ("run.js", b"evil()")]);
    assert_eq!(
        read_package(Cursor::new(style_with_code), &[]).unwrap_err(),
        ["run.js is code, which a Style plugin may not contain"]
    );
}

#[test]
fn a_package_over_the_size_limit_is_refused_while_reading() {
    // Compresses to almost nothing, so only the read itself can catch it.
    let big = vec![0u8; 21 * 1024 * 1024];
    let bomb = zip_of(&[("nekko.json", CALM.as_bytes()), ("zeros.bin", &big)]);
    assert!(bomb.len() < 1024 * 1024);
    assert_eq!(read_package(Cursor::new(bomb), &[]).unwrap_err(), ["the package is larger than 20 MB"]);
}

#[test]
fn manifest_text_with_control_or_direction_characters_is_refused() {
    let manifest = |name: &str| {
        serde_json::json!({ "format": 2, "kind": "plugin", "id": "com.example.calm", "version": "1.0.0", "name": name, "description": "Two\nlines" })
            .to_string()
    };
    for bad in ["Calm\u{202e}txt.exe", "Calm\u{1b}[2J", "Calm\u{85}", "Calm\u{200b}"] {
        let errors = nekko_plugins::parse_manifest(&manifest(bad)).unwrap_err();
        assert!(
            errors.iter().any(|e| e.contains("\"name\" holds a control or direction character")),
            "{bad:?}: {errors:?}"
        );
    }
    assert!(nekko_plugins::parse_manifest(&manifest("Café — 日本")).is_ok());
}
