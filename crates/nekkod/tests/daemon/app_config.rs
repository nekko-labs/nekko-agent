//! `appconfig:*` end to end: Nekko writes its provider into OpenClaw's config,
//! shows the diff first, backs the file up, and undoes it. Everything happens in
//! a scratch folder: the daemon's home and `OPENCLAW_CONFIG_PATH` point there.

use crate::common::*;
use crate::engine::tiny_gguf;

#[tokio::test(flavor = "multi_thread")]
async fn sets_up_openclaw_from_the_model_server_and_undoes_it() {
    let root = std::env::temp_dir().join(format!("nekkod-appconfig-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let (data, home) = (root.join("data"), root.join("home"));
    let config = root.join("oc").join("openclaw.json");
    std::fs::create_dir_all(&home).unwrap();
    std::fs::create_dir_all(config.parent().unwrap()).unwrap();
    let before = "{\n  // mine\n  agents: { defaults: { model: { primary: 'anthropic/claude' } } },\n}\n";
    std::fs::write(&config, before).unwrap();
    let (h, c) = (home.to_string_lossy().to_string(), config.to_string_lossy().to_string());
    let env = [
        ("HOME", Some(h.as_str())),
        ("USERPROFILE", Some(h.as_str())),
        ("OPENCLAW_CONFIG_PATH", Some(c.as_str())),
        ("OPENCLAW_STATE_DIR", None),
        ("OPENCLAW_HOME", None),
        ("OPENCLAW_PROFILE", None),
    ];
    let key = "nekko-server-key-0123456789";
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(data.join("settings.json"), json!({ "engine": { "apiKey": key } }).to_string()).unwrap();
    let d = start_with_env(&data, json!({}), &env);

    // No models yet: said plainly, nothing written.
    let (code, err) = post(d.port, "appconfig:plan", json!(["openclaw", "use-nekko", {}]), Some(TOKEN)).await;
    assert_ne!(code, 200);
    assert!(err.to_string().contains("no models"), "{err}");
    assert_eq!(std::fs::read_to_string(&config).unwrap(), before);

    let model = data.join("models/chat/acme_tiny-gguf/tiny-q4_k_m.gguf");
    std::fs::create_dir_all(model.parent().unwrap()).unwrap();
    std::fs::write(&model, tiny_gguf("llama", "Tiny")).unwrap();

    let (_, status) = post(d.port, "appconfig:status", json!(["openclaw"]), Some(TOKEN)).await;
    assert_eq!(status["file"], json!(c));
    assert_eq!(status["modelServer"]["models"], 1);
    assert_eq!(status["modelServer"]["running"], false);

    let (code, plan) =
        post(d.port, "appconfig:plan", json!(["openclaw", "use-nekko", { "makeDefault": true }]), Some(TOKEN)).await;
    assert_eq!(code, 200, "{plan}");
    assert_eq!(plan["changed"], true);
    assert!(!plan.to_string().contains(key), "the plan must not carry the key: {plan}");
    assert!(plan["notes"][0].as_str().unwrap().contains("not running"));
    assert_eq!(std::fs::read_to_string(&config).unwrap(), before, "planning writes nothing");

    // A fingerprint of a different change is refused.
    let (code, _) =
        post(d.port, "appconfig:apply", json!(["openclaw", "use-nekko", {}, "0000000000000000"]), Some(TOKEN)).await;
    assert_ne!(code, 200);
    assert_eq!(std::fs::read_to_string(&config).unwrap(), before);

    let args = json!(["openclaw", "use-nekko", { "makeDefault": true }, plan["fingerprint"]]);
    let (code, done) = post(d.port, "appconfig:apply", args, Some(TOKEN)).await;
    assert_eq!(code, 200, "{done}");
    let backup = done["backup"].as_str().expect("a backup");
    assert_eq!(std::fs::read_to_string(backup).unwrap(), before);
    let written = std::fs::read_to_string(&config).unwrap();
    assert!(written.contains("// mine") && written.contains(key));
    let nekko = &written;
    assert!(nekko.contains("http://127.0.0.1:11500/v1") && nekko.contains("nekko/chat/acme_tiny"), "{written}");
    assert!(!home.join(".openclaw").exists(), "the real config folder is never used when a path is set");

    let (_, undone) = post(d.port, "appconfig:apply", json!(["openclaw", "undo:use-nekko"]), Some(TOKEN)).await;
    assert_eq!(undone["changed"], true, "{undone}");
    let restored = std::fs::read_to_string(&config).unwrap();
    assert!(
        restored.contains("// mine") && restored.contains("anthropic/claude") && !restored.contains("nekko"),
        "{restored}"
    );

    let (code, _) = post(d.port, "appconfig:plan", json!(["notanapp", "use-nekko", {}]), Some(TOKEN)).await;
    assert_ne!(code, 200);
    drop(d);
    let _ = std::fs::remove_dir_all(&root);
}

/// The other apps' writers go through the same channels, in their own formats:
/// Codex's TOML and Hermes's YAML, each in a scratch folder named by the app's own variable.
#[tokio::test(flavor = "multi_thread")]
async fn sets_up_codex_and_hermes_in_their_own_formats_and_undoes_both() {
    let root = std::env::temp_dir().join(format!("nekkod-appconfig-others-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let (data, home) = (root.join("data"), root.join("home"));
    let (codex_dir, hermes_dir) = (root.join("codex"), root.join("hermes"));
    for d in [&data, &home, &codex_dir, &hermes_dir] {
        std::fs::create_dir_all(d).unwrap();
    }
    let codex = codex_dir.join("config.toml");
    let hermes = hermes_dir.join("config.yaml");
    let codex_before = "# mine\nmodel = \"gpt-5\"\n";
    let hermes_before = "# mine\nmodel:\n  default: claude\n  provider: anthropic\n";
    std::fs::write(&codex, codex_before).unwrap();
    std::fs::write(&hermes, hermes_before).unwrap();
    let key = "nekko-server-key-0123456789";
    std::fs::write(data.join("settings.json"), json!({ "engine": { "apiKey": key } }).to_string()).unwrap();
    let model = data.join("models/chat/acme_tiny-gguf/tiny-q4_k_m.gguf");
    std::fs::create_dir_all(model.parent().unwrap()).unwrap();
    std::fs::write(&model, tiny_gguf("llama", "Tiny")).unwrap();
    let (h, c, y) = (
        home.to_string_lossy().to_string(),
        codex_dir.to_string_lossy().to_string(),
        hermes_dir.to_string_lossy().to_string(),
    );
    let env = [
        ("HOME", Some(h.as_str())),
        ("USERPROFILE", Some(h.as_str())),
        ("CODEX_HOME", Some(c.as_str())),
        ("HERMES_HOME", Some(y.as_str())),
    ];
    let d = start_with_env(&data, json!({}), &env);

    for (app, file, before) in [("codex", &codex, codex_before), ("hermes", &hermes, hermes_before)] {
        let (_, status) = post(d.port, "appconfig:status", json!([app]), Some(TOKEN)).await;
        assert_eq!(status["file"], json!(file.to_string_lossy()), "{app}");

        let (code, plan) = post(d.port, "appconfig:plan", json!([app, "use-nekko", {}]), Some(TOKEN)).await;
        assert_eq!(code, 200, "{app}: {plan}");
        assert!(!plan.to_string().contains(key), "{app}: the plan must not carry the key");
        assert_eq!(std::fs::read_to_string(file).unwrap(), before, "planning writes nothing");

        let args = json!([app, "use-nekko", {}, plan["fingerprint"]]);
        let (code, done) = post(d.port, "appconfig:apply", args, Some(TOKEN)).await;
        assert_eq!(code, 200, "{app}: {done}");
        assert_eq!(std::fs::read_to_string(done["backup"].as_str().unwrap()).unwrap(), before);
        let written = std::fs::read_to_string(file).unwrap();
        assert!(written.contains("# mine") && written.contains("http://127.0.0.1:11500/v1"), "{app}: {written}");

        let (_, undone) = post(d.port, "appconfig:apply", json!([app, "undo:use-nekko"]), Some(TOKEN)).await;
        assert_eq!(undone["changed"], true, "{app}: {undone}");
        assert_eq!(std::fs::read_to_string(file).unwrap(), before, "{app}: undo gives back the same file");
    }
    assert!(!home.join(".codex").exists() && !home.join(".hermes").exists(), "the real config folders are never used");
    drop(d);
    let _ = std::fs::remove_dir_all(&root);
}
