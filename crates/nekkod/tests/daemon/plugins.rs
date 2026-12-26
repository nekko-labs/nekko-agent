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
async fn a_language_pack_gives_its_texts_while_it_is_on() {
    let root = std::env::temp_dir().join(format!("nekkod-language-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let d = start_with(&root);
    let pack = |texts: &str| {
        let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let manifest = json!({ "format": 2, "kind": "plugin", "id": "com.example.italian", "name": "Italian", "version": "1.0.0",
            "contributes": { "languages": [{ "id": "it", "label": "Italiano", "file": "it.json" }] } });
        for (name, body) in [("nekko.json", manifest.to_string()), ("it.json", texts.to_string())] {
            w.start_file(name, SimpleFileOptions::default()).unwrap();
            w.write_all(body.as_bytes()).unwrap();
        }
        json!({ "data": base64::engine::general_purpose::STANDARD.encode(w.finish().unwrap().into_inner()) })
    };
    let (code, out) = post(d.port, "plugins:inspect", json!([pack(r#"{"{n} left":"finito"}"#)]), Some(TOKEN)).await;
    assert_ne!(code, 200);
    assert!(out.to_string().contains("it.json: \\\"{n} left\\\" must keep the same {blanks}"), "{out}");

    let good = pack(r#"{"Installed":"Installati"}"#);
    let (_, i) = post(d.port, "plugins:inspect", json!([good]), Some(TOKEN)).await;
    assert_eq!(
        (&i["manifest"]["level"], &i["consent"]["adds"]),
        (&json!("style"), &json!(["A language for the app: Italiano"])),
        "{i}"
    );
    let (_, out) = post(d.port, "plugins:install", json!([good, i["fingerprint"].clone()]), Some(TOKEN)).await;
    assert_eq!(out["status"], "installed", "{out}");
    let (_, l) = post(d.port, "plugins:languages", json!([]), Some(TOKEN)).await;
    assert_eq!((&l[0]["id"], &l[0]["texts"]["Installed"]), (&json!("it"), &json!("Installati")), "{l}");
    post(d.port, "plugins:setEnabled", json!(["com.example.italian", false]), Some(TOKEN)).await;
    assert_eq!(post(d.port, "plugins:languages", json!([]), Some(TOKEN)).await.1, json!([]));
    drop(d);
    let _ = std::fs::remove_dir_all(&root);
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
    assert_eq!(inspection["showsLevel"], true, "{inspection}");
    assert_eq!(inspection["manifest"]["level"], "full", "{inspection}");
    assert_eq!(inspection["connectors"], json!([{ "id": "notes", "name": "Notes", "local": true }]));
    let fingerprint = inspection["fingerprint"].clone();
    let (_, out) = post(d.port, "plugins:install", json!([pkg, fingerprint]), Some(TOKEN)).await;
    assert_eq!(out["status"], "installed", "{out}");
    assert_eq!(out["plugin"]["connectors"][0]["local"], true);

    let (code, rows) = post(d.port, "mcp:status", json!([]), Some(TOKEN)).await;
    assert_eq!(code, 200, "{rows}");
    assert_eq!(rows[0]["id"], "mine");
    let id = rows[1]["id"].as_str().unwrap_or_default();
    assert!(id.starts_with("com-example-notes-notes-") && id.len() == 32, "{rows}");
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

/// A plugin's hook runs around the turn's tool calls from the plugin's
/// folder, is labelled with the plugin, and its output counts as outside
/// text (#4330).
#[tokio::test(flavor = "multi_thread")]
async fn a_plugins_hook_runs_in_a_turn_and_its_words_are_untrusted() {
    let session = json!({
        "id": "s_plugin_hook", "title": "Named", "mode": "ask", "workspaceId": "w1", "messages": [], "createdAt": 1, "updatedAt": 1
    });
    let rig = turn_rig("plugin-hooks", session);
    let cmd =
        if cfg!(windows) { "echo from %NEKKO_PLUGIN_ID%" } else { "echo from $NEKKO_PLUGIN_ID in $(basename $(pwd))" };
    let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
    w.start_file("nekko.json", SimpleFileOptions::default()).unwrap();
    let manifest = json!({
        "format": 2, "kind": "plugin", "id": "com.example.hooky", "name": "Hooky", "version": "1.0.0", "level": "full",
        "contributes": { "hooks": [{ "id": "note", "event": "PostToolUse", "name": "note", "matcher": "read_file", "command": cmd }] }
    });
    w.write_all(manifest.to_string().as_bytes()).unwrap();
    let pkg = json!({ "data": base64::engine::general_purpose::STANDARD.encode(w.finish().unwrap().into_inner()) });
    let (_, inspection) = post(rig.d.port, "plugins:inspect", json!([pkg]), Some(TOKEN)).await;
    assert_eq!(inspection["manifest"]["level"], "full", "{inspection}");
    assert_eq!(
        inspection["consent"]["runs"],
        json!([format!("Runs {cmd} after the agent uses a tool, only for read_file")])
    );
    let (_, out) = post(rig.d.port, "plugins:install", json!([pkg, inspection["fingerprint"]]), Some(TOKEN)).await;
    assert_eq!(out["status"], "installed", "{out}");

    let model =
        scripted_model(vec![call_tool("c_read", "read_file", json!({ "path": "app.ts" })), say_text("done")]).await;
    let mut spec = turn_spec(&rig, &model, "turn_ph", "s_plugin_hook", json!({}));
    spec["facts"]["hookRules"] = json!([]);
    let (status, _) = post(rig.d.port, "chat:turn", json!([spec]), Some(TOKEN)).await;
    assert_eq!(status, 200);
    let (_, end) = turn_record(&rig, "turn_ph", "s_plugin_hook").await;
    assert_eq!(end["stop"], "complete", "{end}");
    let saved = saved_session(&rig, "s_plugin_hook");
    let result = saved["messages"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["role"] == "tool" && m["toolResult"]["toolCallId"] == "c_read")
        .unwrap()["toolResult"]
        .clone();
    let text = result["output"].as_str().unwrap();
    assert!(text.contains("pineapple"), "{text}");
    let expected = if cfg!(windows) {
        "[hook note from Hooky]: from com.example.hooky".to_string()
    } else {
        "[hook note from Hooky]: from com.example.hooky in 1.0.0".to_string()
    };
    assert!(text.contains(&expected), "runs from the plugin's folder, named after it: {text}");
    assert_eq!(result["untrusted"], true, "kept, so a reopened chat stays tainted: {result}");
}

/// A Claude Code plugin's folder installs as a Nekko plugin (#4331): the
/// inspection says what did not come over, and its skill, connector and hook
/// are listed like any plugin's.
#[tokio::test(flavor = "multi_thread")]
async fn a_claude_code_plugin_folder_installs_as_a_nekko_plugin() {
    let root = std::env::temp_dir().join(format!("nekkod-claude-plugin-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let plugin = root.join("dev-kit");
    for (p, text) in [
        (
            ".claude-plugin/plugin.json",
            r#"{ "name": "dev-kit", "version": "1.0.0", "author": { "name": "Example Labs" } }"#,
        ),
        ("commands/commit.md", "---\ndescription: Write a commit message\n---\nWrite one.\n"),
        (".mcp.json", r#"{ "notes": { "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/server.js"] } }"#),
        (
            "hooks/hooks.json",
            r#"{ "hooks": { "PreToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "./guard.sh" }] }], "Notification": [] } }"#,
        ),
        ("agents/a.md", "x"),
    ] {
        let path = plugin.join(p);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
    let data = root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    let d = start_with(&data);
    let pkg = json!({ "path": plugin.to_string_lossy() });

    let (code, inspection) = post(d.port, "plugins:inspect", json!([pkg]), Some(TOKEN)).await;
    assert_eq!(code, 200, "{inspection}");
    assert_eq!(inspection["manifest"]["id"], "claude.dev-kit");
    assert_eq!(inspection["manifest"]["level"], "full");
    assert_eq!(inspection["connectors"][0]["local"], true);
    assert_eq!(
        inspection["imported"]["notes"],
        json!([
            "Left out its Notification hooks: Nekko has no such moment",
            "Left out its agents: Nekko has no Claude Code subagents yet"
        ])
    );
    assert!(
        inspection["consent"]["runs"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r == "Runs ./guard.sh before the agent uses a tool, only for bash"),
        "{inspection}"
    );

    let (_, out) = post(d.port, "plugins:install", json!([pkg]), Some(TOKEN)).await;
    assert_eq!(out["status"], "needsApproval");
    assert!(out["inspection"]["imported"].is_object(), "{out}");
    let (_, out) = post(d.port, "plugins:install", json!([pkg, inspection["fingerprint"]]), Some(TOKEN)).await;
    assert_eq!(out["status"], "installed", "{out}");

    let (_, c) = post(d.port, "plugins:contributions", json!([]), Some(TOKEN)).await;
    let ids: Vec<&str> = c["items"].as_array().unwrap().iter().map(|i| i["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["claude.dev-kit:commit", "claude.dev-kit:pretooluse-1", "claude.dev-kit:notes"]);
    let hook = c["items"].as_array().unwrap().iter().find(|i| i["kind"] == "hook").unwrap();
    assert_eq!(hook["detail"]["stdin"], "claude-code");

    let (code, out) = post(d.port, "plugins:inspect", json!([{ "path": root.to_string_lossy() }]), Some(TOKEN)).await;
    assert_ne!(code, 200);
    assert!(out.to_string().contains("is not a Claude Code plugin"), "{out}");
    drop(d);
    let _ = std::fs::remove_dir_all(&root);
}

/// The surface registry lists the official surfaces, then a plugin's panels,
/// monitors and commands while it is on (#4332).
#[tokio::test(flavor = "multi_thread")]
async fn a_plugins_panels_monitors_and_commands_join_the_surface_registry() {
    let root = std::env::temp_dir().join(format!("nekkod-plugin-surfaces-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let d = start_with(&root);

    let (_, reg) = post(d.port, "plugins:surfaces", json!([]), Some(TOKEN)).await;
    let items = reg["items"].as_array().unwrap();
    assert_eq!(items[0]["id"], "view.command", "{reg}");
    assert!(items.iter().all(|e| e.get("from").is_none()), "only official surfaces before any plugin");
    assert!(reg["slots"].as_array().unwrap().iter().any(|s| s["id"] == "board.pane"));
    let official = items.len();

    let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
    w.start_file("nekko.json", SimpleFileOptions::default()).unwrap();
    let manifest = json!({
        "format": 2, "kind": "plugin", "id": "com.example.gpu", "name": "GPU wall", "version": "1.0.0",
        "contributes": {
            "panels": [{ "id": "wall", "label": "GPU wall", "slots": ["board.pane", "main"], "entry": "panel.html" }],
            "monitors": [{ "id": "temp", "label": "GPU heat", "slots": ["dock.monitors"], "entry": "temp.html" }],
            "statusItems": [{ "id": "load", "label": "GPU load", "slots": ["statusbar.end"], "entry": "load.html" }],
            "commands": [{ "id": "refresh", "label": "Refresh GPUs" }]
        }
    });
    w.write_all(manifest.to_string().as_bytes()).unwrap();
    for f in ["panel.html", "temp.html", "load.html"] {
        w.start_file(f, SimpleFileOptions::default()).unwrap();
        w.write_all(b"<p>gpu</p>").unwrap();
    }
    let pkg = json!({ "data": base64::engine::general_purpose::STANDARD.encode(w.finish().unwrap().into_inner()) });
    let (_, inspection) = post(d.port, "plugins:inspect", json!([pkg]), Some(TOKEN)).await;
    let (_, out) = post(d.port, "plugins:install", json!([pkg, inspection["fingerprint"].clone()]), Some(TOKEN)).await;
    assert_eq!(out["status"], "installed", "{out}");

    let (_, reg) = post(d.port, "plugins:surfaces", json!([]), Some(TOKEN)).await;
    let items = reg["items"].as_array().unwrap();
    let added: Vec<(&str, &str)> =
        items[official..].iter().map(|e| (e["id"].as_str().unwrap(), e["kind"].as_str().unwrap())).collect();
    assert_eq!(
        added,
        [
            ("com.example.gpu:wall", "panel"),
            ("com.example.gpu:temp", "monitor"),
            ("com.example.gpu:load", "statusitem"),
            ("com.example.gpu:refresh", "command")
        ]
    );
    assert_eq!(items[official]["slots"], json!(["board.pane", "main"]));
    assert_eq!(items[official]["from"]["plugin"], "com.example.gpu");
    assert!(items[official]["path"].as_str().unwrap().ends_with("panel.html"));
    assert_eq!(items[official + 3]["slots"], json!(["palette"]));

    // The frame's files come from the engine, only for an active plugin (#4333).
    let (_, page) = post(d.port, "plugins:asset", json!(["com.example.gpu", "panel.html"]), Some(TOKEN)).await;
    assert_eq!(page["mime"], "text/html; charset=utf-8", "{page}");
    assert_eq!(page["data"], base64::engine::general_purpose::STANDARD.encode(b"<p>gpu</p>"));
    assert!(page["csp"].as_str().unwrap().contains("connect-src 'none'"));
    let (code, _) = post(d.port, "plugins:asset", json!(["com.example.gpu", "nekko.json"]), Some(TOKEN)).await;
    assert_ne!(code, 200, "the manifest is never served");

    post(d.port, "plugins:setEnabled", json!(["com.example.gpu", false]), Some(TOKEN)).await;
    let (_, reg) = post(d.port, "plugins:surfaces", json!([]), Some(TOKEN)).await;
    assert_eq!(reg["items"].as_array().unwrap().len(), official, "off takes its surfaces away");
    let (code, _) = post(d.port, "plugins:asset", json!(["com.example.gpu", "panel.html"]), Some(TOKEN)).await;
    assert_ne!(code, 200, "an off plugin serves nothing");
    drop(d);
    let _ = std::fs::remove_dir_all(&root);
}

fn tools_plugin() -> Value {
    let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
    w.start_file("nekko.json", SimpleFileOptions::default()).unwrap();
    let manifest = json!({
        "format": 2, "kind": "plugin", "id": "com.example.runner", "name": "Runner", "version": "1.0.0",
        "permissions": ["tools:run"]
    });
    w.write_all(manifest.to_string().as_bytes()).unwrap();
    json!({ "data": base64::engine::general_purpose::STANDARD.encode(w.finish().unwrap().into_inner()) })
}

/// tools:run with the plugin as the actor (decision 0033, #4334): only in the
/// folders the person picked, asking first, logged, and stopped when off.
#[tokio::test(flavor = "multi_thread")]
async fn a_plugin_runs_tools_only_where_and_when_the_person_allows() {
    let root = std::env::temp_dir().join(format!("nekkod-plugin-tools-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let work = std::env::temp_dir().join(format!("nekkod-plugin-tools-work-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&work);
    std::fs::create_dir_all(&work).unwrap();
    std::fs::write(work.join("notes.txt"), "hello from the folder").unwrap();
    std::fs::write(work.join(".env"), "TOKEN=secret").unwrap();
    std::fs::create_dir_all(&root).unwrap();
    // A home that is not the runner's: on Windows the temp folder sits under the real
    // home's AppData, which a plugin may not be given.
    let home = std::env::temp_dir().join(format!("nekkod-plugin-tools-home-{}", std::process::id()));
    std::fs::create_dir_all(&home).unwrap();
    let home_var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    let d = start_with_env(&root, json!({}), &[(home_var, Some(home.to_str().unwrap()))]);
    let id = "com.example.runner";

    let pkg = tools_plugin();
    let (_, inspection) = post(d.port, "plugins:inspect", json!([pkg]), Some(TOKEN)).await;
    assert_eq!(inspection["manifest"]["level"], "full", "{inspection}");
    let (_, out) = post(d.port, "plugins:install", json!([pkg, inspection["fingerprint"].clone()]), Some(TOKEN)).await;
    assert_eq!(out["status"], "installed", "{out}");

    let read = json!([id, { "tool": "read_file", "input": { "path": "notes.txt" } }]);
    let (code, out) = post(d.port, "plugins:runTool", read.clone(), Some(TOKEN)).await;
    assert_ne!(code, 200);
    assert!(out.to_string().contains("Pick the folders Runner may use"), "{out}");

    let (_, access) = post(d.port, "plugins:toolAccess", json!([id]), Some(TOKEN)).await;
    assert_eq!(access, json!({ "folders": [], "policy": "ask" }), "starts at Ask with no folders");
    let (code, set) = post(
        d.port,
        "plugins:setToolAccess",
        json!([id, { "folders": [work.to_string_lossy()], "policy": "guardrails" }]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(code, 200, "{set}");

    let (_, out) = post(d.port, "plugins:runTool", read.clone(), Some(TOKEN)).await;
    assert_eq!(out["isError"], false, "{out}");
    assert!(out["output"].as_str().unwrap().contains("hello from the folder"), "{out}");

    let (_, out) =
        post(d.port, "plugins:runTool", json!([id, { "tool": "read_file", "input": { "path": ".env" } }]), Some(TOKEN))
            .await;
    assert_eq!(out["isError"], true);
    assert!(out["output"].as_str().unwrap().contains("credentials"), "{out}");

    let outside = std::env::temp_dir().join("nekkod-plugin-tools-outside.txt");
    std::fs::write(&outside, "outside").unwrap();
    let (_, out) = post(
        d.port,
        "plugins:runTool",
        json!([id, { "tool": "read_file", "input": { "path": outside.to_string_lossy() } }]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(out["isError"], true, "a path outside its folders is refused, not asked: {out}");

    let (code, _) =
        post(d.port, "plugins:runTool", json!([id, { "tool": "mcp_call", "input": {} }]), Some(TOKEN)).await;
    assert_ne!(code, 200, "only the runnable tools");

    // Under Guardrails a command still asks: its reach is read from its words.
    let port = d.port;
    let bash = json!([id, { "tool": "bash", "input": { "command": "echo ran-by-plugin" } }]);
    let run = tokio::spawn(async move { post(port, "plugins:runTool", bash, Some(TOKEN)).await });
    let ask = loop {
        let (_, asks) = post(d.port, "plugins:toolAsks", json!([]), Some(TOKEN)).await;
        if let Some(a) = asks.as_array().and_then(|a| a.first()).cloned() {
            break a;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    };
    assert_eq!(ask["tool"], "bash");
    post(d.port, "plugins:answerToolAsk", json!([ask["id"], true]), Some(TOKEN)).await;
    let (_, out) = run.await.unwrap();
    assert_eq!(out["isError"], false, "{out}");
    assert!(out["output"].as_str().unwrap().contains("ran-by-plugin"), "{out}");

    // On macOS the command runs in the OS sandbox: Nekko's data folder can't
    // be read, and nothing outside the picked folders written (#4337).
    if std::path::Path::new("/usr/bin/sandbox-exec").exists() {
        let outside = std::env::current_dir().unwrap().join(format!("plugin-sbx-{}", std::process::id()));
        // Paths the jail's reading of the words can't see: the sandbox must catch them.
        let hidden = |p: String| {
            use base64::Engine as _;
            format!("\"$(echo {} | base64 -d)\"", base64::engine::general_purpose::STANDARD.encode(p))
        };
        let state = format!("{}/plugins/state.json", std::fs::canonicalize(&root).unwrap().display());
        let line = format!(
            "cat {} || echo read-refused; echo x > {} || echo write-refused; echo x > in.txt && echo in-ok",
            hidden(state),
            hidden(outside.display().to_string())
        );
        let bash = json!([id, { "tool": "bash", "input": { "command": line } }]);
        let run = tokio::spawn(async move { post(port, "plugins:runTool", bash, Some(TOKEN)).await });
        let ask = loop {
            let (_, asks) = post(d.port, "plugins:toolAsks", json!([]), Some(TOKEN)).await;
            if let Some(a) = asks.as_array().and_then(|a| a.first()).cloned() {
                break a;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        };
        post(d.port, "plugins:answerToolAsk", json!([ask["id"], true]), Some(TOKEN)).await;
        let (_, out) = run.await.unwrap();
        let text = out["output"].as_str().unwrap_or_default();
        assert!(text.contains("read-refused") && !text.contains("com.example.runner"), "{out}");
        assert!(text.contains("write-refused") && !outside.exists(), "{out}");
        assert!(text.contains("in-ok") && work.join("in.txt").exists(), "{out}");
    }

    // Ask: the run waits for the person; no means it never runs.
    post(
        d.port,
        "plugins:setToolAccess",
        json!([id, { "folders": [work.to_string_lossy()], "policy": "ask" }]),
        Some(TOKEN),
    )
    .await;
    let write = json!([id, { "tool": "write_file", "input": { "path": "made.txt", "content": "x" } }]);
    let run = tokio::spawn(async move { post(port, "plugins:runTool", write, Some(TOKEN)).await });
    let ask = loop {
        let (_, asks) = post(d.port, "plugins:toolAsks", json!([]), Some(TOKEN)).await;
        if let Some(a) = asks.as_array().and_then(|a| a.first()).cloned() {
            break a;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    };
    assert_eq!(ask["plugin"], id);
    assert_eq!(ask["tool"], "write_file");
    // One question at a time: a second run is refused while this one waits.
    let (_, out) = post(
        d.port,
        "plugins:runTool",
        json!([id, { "tool": "read_file", "input": { "path": "notes.txt" } }]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(out["isError"], true, "{out}");
    assert!(out["output"].as_str().unwrap().contains("still waiting"), "{out}");
    let (_, asks) = post(d.port, "plugins:toolAsks", json!([]), Some(TOKEN)).await;
    assert_eq!(asks.as_array().unwrap().len(), 1, "{asks}");
    post(d.port, "plugins:answerToolAsk", json!([ask["id"], false]), Some(TOKEN)).await;
    let (_, out) = run.await.unwrap();
    assert_eq!(out["output"], "The person said no", "{out}");
    assert!(!work.join("made.txt").exists());

    // Turning it off says no to a waiting question.
    let write = json!([id, { "tool": "write_file", "input": { "path": "made.txt", "content": "x" } }]);
    let run = tokio::spawn(async move { post(port, "plugins:runTool", write, Some(TOKEN)).await });
    loop {
        let (_, asks) = post(d.port, "plugins:toolAsks", json!([]), Some(TOKEN)).await;
        if !asks.as_array().unwrap().is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    post(d.port, "plugins:setEnabled", json!([id, false]), Some(TOKEN)).await;
    let (_, out) = run.await.unwrap();
    assert_eq!(out["isError"], true, "{out}");
    assert!(!work.join("made.txt").exists());
    let (code, _) = post(d.port, "plugins:runTool", read, Some(TOKEN)).await;
    assert_ne!(code, 200, "an off plugin runs nothing");

    let (_, log) = post(d.port, "plugins:log", json!([]), Some(TOKEN)).await;
    let runs: Vec<&Value> = log.as_array().unwrap().iter().filter(|e| e["event"] == "toolRun").collect();
    assert!(runs.len() >= 4, "{log}");
    assert!(runs.iter().all(|e| e["name"] == "Runner"));
    assert!(root.join("audit/plugin-com-example-runner.jsonl").exists());
    drop(d);
    let _ = std::fs::remove_dir_all(&root);
    let _ = std::fs::remove_dir_all(&work);
}

/// One customizations document (#4335): pieces in customizations.json, the
/// theme in settings.json, and an export that installs back as a Style plugin.
#[tokio::test(flavor = "multi_thread")]
async fn customizations_are_one_document_that_exports_as_a_style_plugin() {
    let root = std::env::temp_dir().join(format!("nekkod-customizations-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let d = start_with(&root);

    let (_, doc) = post(d.port, "customizations:get", json!([]), Some(TOKEN)).await;
    assert_eq!(doc["format"], 1);
    assert!(doc["pieces"].is_null(), "nothing saved yet, so a desktop carries its own over: {doc}");

    let (code, doc) = post(
        d.port,
        "customizations:update",
        json!([{ "pieces": { "model": "hide", "cost": "show", "Nope": "show" }, "theme": { "preset": "midnight", "accent": "#6b4eff" }, "deviceOnly": ["theme", "secrets"] }]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(code, 200, "{doc}");
    assert_eq!(doc["pieces"], json!({ "cost": "show", "model": "hide" }));
    assert_eq!(doc["theme"]["preset"], "midnight");
    assert_eq!(doc["deviceOnly"], json!(["theme"]));
    let (_, settings) = post(d.port, "settings:get", json!([]), Some(TOKEN)).await;
    assert_eq!(settings["themePreset"], "midnight", "the theme stays where the app reads it");
    assert!(root.join("customizations.json").exists());

    let theme = json!({ "mode": "dark", "accent": "#6b4eff", "accent2": "#00c2a8", "paper": "#0b0c14" });
    let (code, out) =
        post(d.port, "plugins:exportStyle", json!([{ "name": "Desk setup", "theme": theme }]), Some(TOKEN)).await;
    assert_eq!(code, 200, "{out}");
    assert_eq!(out["id"], "local.desk-setup");
    assert_eq!(out["fileName"], "desk-setup.nekko");

    let pkg = json!({ "data": out["data"] });
    let (_, inspection) = post(d.port, "plugins:inspect", json!([pkg]), Some(TOKEN)).await;
    assert_eq!(inspection["manifest"]["level"], "style", "{inspection}");
    let (_, installed) =
        post(d.port, "plugins:install", json!([pkg, inspection["fingerprint"].clone()]), Some(TOKEN)).await;
    assert_eq!(installed["status"], "installed", "{installed}");
    let (_, c) = post(d.port, "plugins:contributions", json!([]), Some(TOKEN)).await;
    let kinds: Vec<&str> = c["items"].as_array().unwrap().iter().filter_map(|i| i["kind"].as_str()).collect();
    assert!(kinds.contains(&"pieces") && kinds.contains(&"theme"), "{c}");

    // One saved prompt, shared the same way (#5463): read in full before it installs, then listed.
    let prompt = json!([{ "name": "Weekly summary", "text": "Summarise the week.\nKeep it short." }]);
    let (code, out) = post(d.port, "plugins:exportPrompt", prompt, Some(TOKEN)).await;
    assert_eq!((code, &out["fileName"]), (200, &json!("prompt-weekly-summary.nekko")), "{out}");
    let pkg = json!({ "data": out["data"] });
    let (_, i) = post(d.port, "plugins:inspect", json!([pkg]), Some(TOKEN)).await;
    assert_eq!(i["consent"]["prompts"][0]["text"], "Summarise the week.\nKeep it short.", "{i}");
    let (_, installed) = post(d.port, "plugins:install", json!([pkg, i["fingerprint"].clone()]), Some(TOKEN)).await;
    assert_eq!(installed["status"], "installed", "{installed}");
    let (_, c) = post(d.port, "plugins:contributions", json!([]), Some(TOKEN)).await;
    let shared = c["items"].as_array().unwrap().iter().find(|i| i["kind"] == "savedPrompt").unwrap();
    assert_eq!(shared["id"], "local.prompt-weekly-summary:prompt");
    drop(d);
    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_plugin_starts_from_a_template_is_validated_and_installs_from_its_folder() {
    let root = std::env::temp_dir().join(format!("nekkod-plugin-authoring-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let d = start_with(&root);
    let changes = record_channel(d.port, "plugins:changed");

    let (code, out) =
        post(d.port, "plugins:template", json!(["panel", { "id": "com.example.hello", "name": "Hello" }]), Some(TOKEN))
            .await;
    assert_eq!(code, 200, "{out}");
    let folder = root.join("work/hello");
    for (path, text) in out["files"].as_object().unwrap() {
        let at = folder.join(path);
        std::fs::create_dir_all(at.parent().unwrap()).unwrap();
        std::fs::write(at, text.as_str().unwrap()).unwrap();
    }
    let pkg = json!({ "path": folder.to_string_lossy() });

    let (_, report) = post(d.port, "plugins:validate", json!([pkg]), Some(TOKEN)).await;
    assert_eq!(report["ok"], true, "{report}");
    assert_eq!(report["manifest"]["level"], "mod");
    assert_eq!(report["levelReasons"][0]["because"], "panels");
    assert_eq!(report["files"], 6);

    // A mistake is reported, not thrown, and nothing is installed.
    std::fs::write(
        folder.join("nekko.json"),
        r#"{ "format": 2, "kind": "plugin", "id": "Bad Id", "name": "X", "version": "1" }"#,
    )
    .unwrap();
    let (code, report) = post(d.port, "plugins:validate", json!([pkg]), Some(TOKEN)).await;
    assert_eq!(code, 200);
    assert_eq!(report["ok"], false);
    let errors = report["errors"].to_string();
    assert!(errors.contains("reverse-DNS") && errors.contains("semver"), "{errors}");

    // Its own folder inspects and installs like a package.
    let (_, out) =
        post(d.port, "plugins:template", json!(["theme", { "id": "com.example.dusk", "name": "Dusk" }]), Some(TOKEN))
            .await;
    let dusk = root.join("work/dusk");
    std::fs::create_dir_all(&dusk).unwrap();
    for (path, text) in out["files"].as_object().unwrap() {
        std::fs::write(dusk.join(path), text.as_str().unwrap()).unwrap();
    }
    let pkg = json!({ "path": dusk.to_string_lossy() });
    let (_, inspection) = post(d.port, "plugins:inspect", json!([pkg]), Some(TOKEN)).await;
    assert_eq!(inspection["manifest"]["level"], "style", "{inspection}");
    let fingerprint = inspection["fingerprint"].as_str().unwrap().to_string();
    let (_, out) = post(d.port, "plugins:install", json!([pkg, fingerprint]), Some(TOKEN)).await;
    assert_eq!(out["status"], "installed", "{out}");
    // Every app hears it, so open windows load the new version (#4342); validating says nothing.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while changes.lock().unwrap().is_empty() && std::time::Instant::now() < deadline {
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert_eq!(*changes.lock().unwrap(), vec![json!({ "id": "com.example.dusk" })]);
    let (_, again) = post(d.port, "plugins:install", json!([pkg]), Some(TOKEN)).await;
    assert_eq!(again["status"], "unchanged", "{again}");

    let (code, err) =
        post(d.port, "plugins:template", json!(["widget", { "id": "com.example.x", "name": "X" }]), Some(TOKEN)).await;
    assert_ne!(code, 200);
    assert!(err.to_string().contains("no \\\"widget\\\" template"), "{err}");
}

/// A stand-in for GitHub's raw file server: Nekko's catalog and safety list at
/// `main`, and one plugin's files at a pinned commit (#4338).
async fn raw_server(
    files: std::collections::BTreeMap<String, Vec<u8>>,
) -> (String, std::sync::Arc<std::sync::Mutex<String>>) {
    use sha2::{Digest, Sha256};
    let hex = |b: &[u8]| Sha256::digest(b).iter().map(|x| format!("{x:02x}")).collect::<String>();
    let commit = "c".repeat(40);
    let listed: Vec<Value> =
        files.iter().map(|(p, b)| json!({ "path": p, "sha256": hex(b), "size": b.len() })).collect();
    let mut listing = String::from("nekko-signatures 1\n");
    for (p, b) in &files {
        listing.push_str(&format!("{}  {p}\n", hex(b)));
    }
    let index = json!({ "catalogVersion": 1, "name": "Nekko plugins", "owner": "nekko-labs", "plugins": [{
        "id": "nekko.calm", "source": { "repo": "nekko-labs/nekko-agent", "path": "plugins/calm" },
        "description": "A calm theme", "categories": ["themes"],
        "featured": true, "added": "2026-12-01", "license": "MIT", "preview": "preview.png",
        "releases": [{ "version": "1.0.0", "commit": commit, "contentHash": hex(listing.as_bytes()),
            "level": "style", "permissions": [], "files": listed }] }] });
    let kill = std::sync::Arc::new(std::sync::Mutex::new(
        json!({ "version": 1, "generatedAt": "2026-12-01T00:00:00Z", "plugins": [] }).to_string(),
    ));
    let (k, files) = (kill.clone(), std::sync::Arc::new(files));
    let app = axum::Router::new().fallback(move |uri: axum::http::Uri| {
        let (k, files, index, commit) = (k.clone(), files.clone(), index.clone(), commit.clone());
        async move {
            let path = uri.path();
            let main = "/nekko-labs/nekko-agent/main/plugins/";
            let pinned = format!("/nekko-labs/nekko-agent/{commit}/plugins/calm/");
            let body = if path == format!("{main}index.json") {
                Some(index.to_string().into_bytes())
            } else if path == format!("{main}kill-list.json") {
                Some(k.lock().unwrap().clone().into_bytes())
            } else {
                path.strip_prefix(&pinned).and_then(|f| files.get(f).cloned())
            };
            match body {
                Some(b) => (axum::http::StatusCode::OK, b),
                None => (axum::http::StatusCode::NOT_FOUND, Vec::new()),
            }
        }
    });
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://127.0.0.1:{}", l.local_addr().unwrap().port());
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    (url, kill)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_plugin_installs_from_nekkos_catalog_and_the_safety_list_stops_it() {
    let root = std::env::temp_dir().join(format!("nekkod-plugin-catalog-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let manifest = json!({ "format": 2, "kind": "plugin", "id": "nekko.calm", "name": "Calm", "version": "1.0.0",
        "contributes": { "themes": [{ "id": "calm", "label": "Calm", "mode": "light", "accent": "#5a2352", "accent2": "#8a4a7f" }] } });
    let picture = b"\x89PNG fake picture".to_vec();
    let files =
        [("nekko.json".to_string(), manifest.to_string().into_bytes()), ("preview.png".to_string(), picture.clone())]
            .into();
    let (raw, kill) = raw_server(files).await;
    let d = start_with_config(&root, json!({ "pluginRawUrl": raw, "appVersion": "0.10.1004" }));

    let (code, out) = post(d.port, "plugins:catalog", json!([]), Some(TOKEN)).await;
    assert_eq!(code, 200, "{out}");
    let listed = &out["catalog"]["plugins"][0];
    assert_eq!(listed["id"], "nekko.calm");
    assert_eq!(listed["available"]["version"], "1.0.0");
    assert!(listed.get("installed").is_none());
    assert_eq!((listed["featured"].clone(), listed["added"].clone()), (json!(true), json!("2026-12-01")));
    assert_eq!((listed["license"].clone(), listed["preview"].clone()), (json!("MIT"), json!("preview.png")));

    // The picture reaches clients as a data URL, checked against the release; only listed pictures do.
    let (code, img) = post(d.port, "plugins:catalogImage", json!(["nekko.calm", "preview.png"]), Some(TOKEN)).await;
    assert_eq!(code, 200, "{img}");
    assert_eq!(img["mime"], "image/png");
    let want = format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(&picture));
    assert_eq!(img["dataUrl"], json!(want));
    for other in ["nekko.json", "../kill-list.json"] {
        let (code, _) = post(d.port, "plugins:catalogImage", json!(["nekko.calm", other]), Some(TOKEN)).await;
        assert_ne!(code, 200, "{other} is not a listed picture");
    }

    let (code, inspection) = post(d.port, "plugins:catalogInspect", json!(["nekko.calm"]), Some(TOKEN)).await;
    assert_eq!(code, 200, "{inspection}");
    assert_eq!(inspection["release"]["commit"], "c".repeat(40));
    let (_, out) = post(d.port, "plugins:catalogInstall", json!(["nekko.calm"]), Some(TOKEN)).await;
    assert_eq!(out["status"], "needsApproval", "nothing installs unseen");
    let (_, out) =
        post(d.port, "plugins:catalogInstall", json!(["nekko.calm", inspection["fingerprint"]]), Some(TOKEN)).await;
    assert_eq!(out["status"], "installed", "{out}");
    let (_, out) = post(d.port, "plugins:catalog", json!([]), Some(TOKEN)).await;
    assert_eq!(out["catalog"]["plugins"][0]["installed"], "1.0.0");
    let (_, contributions) = post(d.port, "plugins:contributions", json!([]), Some(TOKEN)).await;
    assert_eq!(contributions["items"].as_array().unwrap().len(), 1);

    // Nekko takes it down: it stays installed, adds nothing, and says why.
    *kill.lock().unwrap() = json!({ "version": 1, "generatedAt": "2026-12-02T00:00:00Z",
        "plugins": [{ "id": "nekko.calm", "reason": "Broken colours" }] })
    .to_string();
    let (code, out) = post(d.port, "plugins:refreshKillList", json!([]), Some(TOKEN)).await;
    assert_eq!(code, 200, "{out}");
    let (_, contributions) = post(d.port, "plugins:contributions", json!([]), Some(TOKEN)).await;
    assert!(contributions["items"].as_array().unwrap().is_empty());
    let (_, list) = post(d.port, "plugins:list", json!([]), Some(TOKEN)).await;
    assert_eq!(list[0]["blocked"]["reason"], "Broken colours");
    let (code, _) = post(d.port, "plugins:catalogInspect", json!(["nekko.calm"]), Some(TOKEN)).await;
    assert_ne!(code, 200, "a plugin on the list can't be installed again");

    // An older list can't undo it.
    *kill.lock().unwrap() = json!({ "version": 1, "generatedAt": "2026-12-01T00:00:00Z", "plugins": [] }).to_string();
    let (code, _) = post(d.port, "plugins:refreshKillList", json!([]), Some(TOKEN)).await;
    assert_ne!(code, 200);
    let (_, list) = post(d.port, "plugins:list", json!([]), Some(TOKEN)).await;
    assert_eq!(list[0]["blocked"]["reason"], "Broken colours");
    drop(d);
    let _ = std::fs::remove_dir_all(&root);
}

/// Nekko Cloud's part of install counts (#4931): a count to show, and what apps send.
async fn counts_server() -> (String, std::sync::Arc<std::sync::Mutex<Vec<Value>>>) {
    let sent = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let s = sent.clone();
    let app = axum::Router::new()
        .route("/v1/plugins/counts", axum::routing::get(|| async { axum::Json(json!({ "nekko.calm": 1234 })) }))
        .route(
            "/v1/plugins/installs",
            axum::routing::post(move |axum::Json(body): axum::Json<Value>| async move {
                s.lock().unwrap().push(body);
                axum::http::StatusCode::ACCEPTED
            }),
        );
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://127.0.0.1:{}", l.local_addr().unwrap().port());
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    (url, sent)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_catalog_install_is_counted_only_while_reports_are_on() {
    let manifest = json!({ "format": 2, "kind": "plugin", "id": "nekko.calm", "name": "Calm", "version": "1.0.0",
        "contributes": { "themes": [{ "id": "calm", "label": "Calm", "mode": "light", "accent": "#5a2352", "accent2": "#8a4a7f" }] } });
    for reports in [false, true] {
        let root = std::env::temp_dir().join(format!("nekkod-plugin-counts-{reports}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let (raw, _) = raw_server([("nekko.json".to_string(), manifest.to_string().into_bytes())].into()).await;
        let (counts, sent) = counts_server().await;
        let conf = json!({ "pluginRawUrl": raw, "pluginCountsUrl": counts, "appVersion": "0.10.1004" });
        let d = start_with_config(&root, conf);
        let telemetry = json!({ "telemetry": { "enabled": reports, "installId": "secret-install-id" } });
        post(d.port, "settings:update", json!([telemetry]), Some(TOKEN)).await;

        let (_, out) = post(d.port, "plugins:catalog", json!([]), Some(TOKEN)).await;
        assert_eq!(out["catalog"]["plugins"][0]["installs"], 1234, "{out}");
        let (_, inspection) = post(d.port, "plugins:catalogInspect", json!(["nekko.calm"]), Some(TOKEN)).await;
        let args = json!(["nekko.calm", inspection["fingerprint"]]);
        let (_, out) = post(d.port, "plugins:catalogInstall", args.clone(), Some(TOKEN)).await;
        assert_eq!(out["status"], "installed", "{out}");
        // The same version again is not another install.
        post(d.port, "plugins:catalogInstall", args, Some(TOKEN)).await;
        for _ in 0..40 {
            if reports && !sent.lock().unwrap().is_empty() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        let sent = sent.lock().unwrap().clone();
        assert_eq!(sent.len(), usize::from(reports), "{sent:?}");
        for body in &sent {
            let keys: Vec<&String> = body.as_object().unwrap().keys().collect();
            assert_eq!(keys, ["id", "receipt"], "nothing about the person or the computer");
            assert_eq!(body["id"], "nekko.calm");
            assert_eq!(body["receipt"].as_str().unwrap().len(), 36);
        }
        drop(d);
        let _ = std::fs::remove_dir_all(&root);
    }
}

/// A raw file server with Nekko's catalog (empty) and a community one that lists one theme (#4704).
async fn community_server(listed_by: &'static str) -> String {
    let manifest = json!({ "format": 2, "kind": "plugin", "id": "com.example.dawn", "name": "Dawn", "version": "1.0.0",
        "contributes": { "themes": [{ "id": "dawn", "label": "Dawn", "mode": "light", "accent": "#5a2352", "accent2": "#8a4a7f" }] } })
    .to_string()
    .into_bytes();
    let commit = "d".repeat(40);
    let files = std::collections::BTreeMap::from([("nekko.json".to_string(), manifest.clone())]);
    let release = nekko_plugins::catalog::release_of(files, &commit).unwrap();
    let index = |plugins: Value| {
        json!({ "catalogVersion": 1, "name": "Plugins", "owner": "nekko-labs", "plugins": plugins }).to_string()
    };
    let own = index(json!([]));
    let community = index(json!([{ "id": "com.example.dawn", "author": listed_by, "source": { "repo": "ada/dawn" },
        "categories": ["themes"], "releases": [release] }]));
    let app = axum::Router::new().fallback(move |uri: axum::http::Uri| {
        let body = match uri.path() {
            "/nekko-labs/nekko-agent/main/plugins/index.json" => Some(own.clone().into_bytes()),
            "/community/main/index.json" => Some(community.clone().into_bytes()),
            p if p == format!("/ada/dawn/{commit}/nekko.json") => Some(manifest.clone()),
            _ => None,
        };
        async move { body.map_or((axum::http::StatusCode::NOT_FOUND, Vec::new()), |b| (axum::http::StatusCode::OK, b)) }
    });
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://127.0.0.1:{}", l.local_addr().unwrap().port());
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    url
}

#[tokio::test(flavor = "multi_thread")]
async fn a_community_plugin_says_who_made_it_and_only_its_owner_can_list_it() {
    for (listed_by, folder) in [("ada", Some("community/main")), ("mallory", Some("community/main")), ("ada", None)] {
        let root = std::env::temp_dir().join(format!(
            "nekkod-community-{listed_by}-{}-{}",
            folder.is_some(),
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let raw = community_server(listed_by).await;
        let d = start_with_config(
            &root,
            json!({ "pluginRawUrl": raw, "pluginCommunityFolder": folder, "appVersion": "0.12.0" }),
        );
        let (_, out) = post(d.port, "plugins:catalog", json!([]), Some(TOKEN)).await;
        let plugins = out["catalog"]["plugins"].as_array().unwrap().clone();
        let (code, inspection) = post(d.port, "plugins:catalogInspect", json!(["com.example.dawn"]), Some(TOKEN)).await;
        if listed_by == "ada" && folder.is_some() {
            assert_eq!((plugins[0]["community"].clone(), plugins[0]["author"].clone()), (json!(true), json!("ada")));
            assert_eq!(
                inspection["release"]["community"],
                json!({ "author": "ada", "repo": "ada/dawn" }),
                "{inspection}"
            );
            let args = json!(["com.example.dawn", inspection["fingerprint"]]);
            let (_, out) = post(d.port, "plugins:catalogInstall", args, Some(TOKEN)).await;
            assert_eq!(out["status"], "installed", "{out}");
        } else {
            // Someone else's repository, or no community catalog yet: it isn't there at all.
            assert!(plugins.is_empty(), "{plugins:?}");
            assert_ne!(code, 200);
        }
        drop(d);
        let _ = std::fs::remove_dir_all(&root);
    }
}
