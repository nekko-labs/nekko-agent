//! `plugins:*` end to end: a package sent as data is inspected, refused
//! without approval, installed with the fingerprint shown, switched off and
//! removed, all on a data folder of its own.

use crate::common::*;
use base64::Engine as _;
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;

fn package() -> String {
    let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
    w.start_file("nekko.json", SimpleFileOptions::default()).unwrap();
    let manifest = json!({
        "format": 2, "kind": "plugin", "id": "com.example.calm", "name": "Calm", "version": "1.0.0",
        "contributes": { "skills": [{ "path": "skills/tidy" }] }
    });
    w.write_all(manifest.to_string().as_bytes()).unwrap();
    w.start_file("skills/tidy/SKILL.md", SimpleFileOptions::default()).unwrap();
    w.write_all(b"# Tidy\n").unwrap();
    base64::engine::general_purpose::STANDARD.encode(w.finish().unwrap().into_inner())
}

#[tokio::test(flavor = "multi_thread")]
async fn a_plugin_installs_only_with_its_fingerprint_and_comes_out_cleanly() {
    let root = std::env::temp_dir().join(format!("nekkod-plugins-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let d = start_with(&root);
    let pkg = json!({ "data": package() });

    let (code, inspection) = post(d.port, "plugins:inspect", json!([pkg]), Some(TOKEN)).await;
    assert_eq!(code, 200, "{inspection}");
    assert_eq!(inspection["manifest"]["level"], "mod");
    assert_eq!(inspection["levelReasons"][0]["because"], "skills");
    assert_eq!(inspection["needsApproval"], true);
    let fingerprint = inspection["fingerprint"].as_str().unwrap().to_string();

    let (_, out) = post(d.port, "plugins:install", json!([pkg]), Some(TOKEN)).await;
    assert_eq!(out["status"], "needsApproval");
    assert!(!root.join("plugins/state.json").exists(), "nothing is written without approval");

    let (code, out) = post(d.port, "plugins:install", json!([pkg, "0".repeat(64)]), Some(TOKEN)).await;
    assert_ne!(code, 200);
    assert!(out.to_string().contains("does not match"), "{out}");

    let (_, out) = post(d.port, "plugins:install", json!([pkg, fingerprint]), Some(TOKEN)).await;
    assert_eq!(out["status"], "installed", "{out}");
    assert!(root.join("plugins/com.example.calm/1.0.0/skills/tidy/SKILL.md").exists());

    let (_, c) = post(d.port, "plugins:contributions", json!([]), Some(TOKEN)).await;
    assert_eq!(c["safeMode"], false);
    assert_eq!(c["items"][0]["id"], "com.example.calm:tidy", "{c}");
    assert_eq!(c["items"][0]["kind"], "skill");
    assert_eq!(c["items"][0]["from"]["plugin"], "com.example.calm");

    let (_, out) = post(d.port, "plugins:setEnabled", json!(["com.example.calm", false]), Some(TOKEN)).await;
    assert_eq!(out["enabled"], false);
    let (_, c) = post(d.port, "plugins:contributions", json!([]), Some(TOKEN)).await;
    assert_eq!(c["items"], json!([]), "off takes every piece away");
    let (_, list) = post(d.port, "plugins:list", json!([]), Some(TOKEN)).await;
    assert_eq!(list[0]["id"], "com.example.calm");
    assert_eq!(list[0]["enabled"], false);

    let (_, _) = post(d.port, "plugins:remove", json!(["com.example.calm"]), Some(TOKEN)).await;
    let (_, list) = post(d.port, "plugins:list", json!([]), Some(TOKEN)).await;
    assert_eq!(list, json!([]));
    assert!(!root.join("plugins/com.example.calm").exists());
    let (_, log) = post(d.port, "plugins:log", json!([]), Some(TOKEN)).await;
    let events: Vec<&str> = log.as_array().unwrap().iter().map(|e| e["event"].as_str().unwrap()).collect();
    assert_eq!(events, ["removed", "disabled", "installed"]);
    assert_eq!(log[0]["plugin"], "com.example.calm");

    let (code, out) = post(d.port, "plugins:inspect", json!([{ "data": "not base64!" }]), Some(TOKEN)).await;
    assert_ne!(code, 200);
    assert!(out.to_string().contains("not base64"), "{out}");
    drop(d);
    let _ = std::fs::remove_dir_all(&root);
}
