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

/// A plugin's connectors join the MCP list while the plugin is on (#4329), are
/// never written into settings, and leave when it is turned off.
#[tokio::test(flavor = "multi_thread")]
async fn a_plugins_connectors_join_the_mcp_list_while_it_is_on() {
    let root = std::env::temp_dir().join(format!("nekkod-plugin-connectors-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(
        root.join("settings.json"),
        json!({ "mcpServers": [{ "id": "mine", "name": "Mine", "enabled": false, "command": "nope", "args": [] }] })
            .to_string(),
    )
    .unwrap();
    let d = start_with(&root);

    let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
    w.start_file("nekko.json", SimpleFileOptions::default()).unwrap();
    let manifest = json!({
        "format": 2, "kind": "plugin", "id": "com.example.notes", "name": "Notes kit", "version": "1.0.0",
        "contributes": { "connectors": [{ "id": "notes", "name": "Notes", "command": "nekko-test-no-such-program" }] }
    });
    w.write_all(manifest.to_string().as_bytes()).unwrap();
    let pkg = json!({ "data": base64::engine::general_purpose::STANDARD.encode(w.finish().unwrap().into_inner()) });

    let (_, inspection) = post(d.port, "plugins:inspect", json!([pkg]), Some(TOKEN)).await;
    assert_eq!(inspection["showsLevel"], false, "{inspection}");
    assert_eq!(inspection["connectors"], json!([{ "id": "notes", "name": "Notes", "local": true }]));
    let fingerprint = inspection["fingerprint"].clone();
    let (_, out) = post(d.port, "plugins:install", json!([pkg, fingerprint]), Some(TOKEN)).await;
    assert_eq!(out["status"], "installed", "{out}");
    assert_eq!(out["plugin"]["connectors"][0]["local"], true);

    let (code, rows) = post(d.port, "mcp:status", json!([]), Some(TOKEN)).await;
    assert_eq!(code, 200, "{rows}");
    assert_eq!(rows[0]["id"], "mine");
    assert_eq!(rows[1]["id"], "com-example-notes-notes", "{rows}");
    assert_eq!(rows[1]["plugin"], json!({ "id": "com.example.notes", "name": "Notes kit", "connector": "notes" }));
    assert_eq!(rows[1]["connected"], false, "the program does not exist");
    let saved: Value = serde_json::from_str(&std::fs::read_to_string(root.join("settings.json")).unwrap()).unwrap();
    assert_eq!(saved["mcpServers"].as_array().unwrap().len(), 1, "never copied into settings");

    post(d.port, "plugins:setEnabled", json!(["com.example.notes", false]), Some(TOKEN)).await;
    let (_, rows) = post(d.port, "mcp:status", json!([]), Some(TOKEN)).await;
    assert_eq!(rows.as_array().unwrap().len(), 1, "off takes its connectors away: {rows}");
    drop(d);
    let _ = std::fs::remove_dir_all(&root);
}
