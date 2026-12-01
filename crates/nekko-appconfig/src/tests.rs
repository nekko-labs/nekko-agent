use super::*;
use crate::openclaw::OpenClaw;
use serde_json::json;
use std::fs;

struct Sandbox {
    _dir: tempfile::TempDir,
    root: PathBuf,
    env: Env,
}

impl Sandbox {
    fn new() -> Sandbox {
        let dir = tempfile::tempdir().unwrap();
        let root = plain(fs::canonicalize(dir.path()).unwrap());
        let env = Env::with(root.join("home"), &[]);
        Sandbox { _dir: dir, root, env }
    }
    fn config(&self) -> PathBuf {
        self.env.home.join(".openclaw").join("openclaw.json")
    }
    fn journals(&self) -> PathBuf {
        self.root.join("app-config")
    }
    fn write(&self, text: &str) {
        fs::create_dir_all(self.config().parent().unwrap()).unwrap();
        fs::write(self.config(), text).unwrap();
    }
    fn read(&self) -> String {
        fs::read_to_string(self.config()).unwrap()
    }
    fn value(&self) -> Value {
        json5::Doc::parse(&self.read()).unwrap().value()
    }
    fn plan(&self, action: &str, request: &Value) -> Result<Plan, String> {
        plan(&OpenClaw, &self.env, &self.journals(), action, request)
    }
    fn apply(&self, action: &str, request: &Value) -> Result<Applied, String> {
        apply(&OpenClaw, &self.env, &self.journals(), action, request, None)
    }
    fn undo(&self, action: &str) -> Result<Applied, String> {
        apply(&OpenClaw, &self.env, &self.journals(), &format!("undo:{action}"), &json!({}), None)
    }
    fn backups(&self) -> Vec<PathBuf> {
        let mut found: Vec<PathBuf> = fs::read_dir(self.config().parent().unwrap())
            .map(|d| d.flatten().map(|e| e.path()).filter(|p| p.to_string_lossy().contains(".nekko-backup-")).collect())
            .unwrap_or_default();
        found.sort();
        found
    }
}

fn request(key: Option<&str>, default: bool) -> Value {
    let mut r = json!({
        "baseUrl": "http://127.0.0.1:11500/v1",
        "models": [
            { "id": "qwen3-8b", "name": "Qwen3 8B", "contextWindow": 32768 },
            { "id": "gemma-vision", "vision": true },
        ],
        "makeDefault": default,
        "defaultModel": "qwen3-8b",
    });
    if let Some(k) = key {
        r["apiKey"] = json!(k);
    }
    r
}

#[test]
fn a_fresh_machine_gets_a_new_file_with_only_the_provider() {
    let sb = Sandbox::new();
    let plan = sb.plan("use-nekko", &request(None, false)).unwrap();
    assert!(!plan.exists && plan.changed());
    assert!(!sb.config().exists(), "planning writes nothing");

    let done = sb.apply("use-nekko", &request(None, false)).unwrap();
    assert!(done.changed && done.backup.is_none());
    assert_eq!(
        sb.value(),
        json!({ "models": { "providers": { "nekko": {
            "baseUrl": "http://127.0.0.1:11500/v1",
            "api": "openai-completions",
            "auth": "none",
            "models": [
                { "id": "qwen3-8b", "name": "Qwen3 8B", "contextWindow": 32768 },
                { "id": "gemma-vision", "name": "gemma-vision", "input": ["text", "image"] },
            ],
        } } } })
    );
}

#[test]
fn other_providers_defaults_and_comments_stay_exactly_as_they_were() {
    let sb = Sandbox::new();
    let before = "{\n  // my setup\n  agents: {\n    defaults: { model: { primary: 'anthropic/claude', fallbacks: ['openai/gpt'] } },\n  },\n  models: {\n    mode: 'merge',\n    providers: {\n      moonshot: { baseUrl: 'https://api.moonshot.ai/v1', apiKey: '${MOONSHOT_API_KEY}' }, // keep\n    },\n  },\n  gateway: { port: 18789 },\n}\n";
    sb.write(before);
    sb.apply("use-nekko", &request(None, false)).unwrap();
    let after = sb.read();
    for kept in [
        "// my setup",
        "moonshot: { baseUrl: 'https://api.moonshot.ai/v1', apiKey: '${MOONSHOT_API_KEY}' }, // keep",
        "mode: 'merge'",
        "gateway: { port: 18789 }",
    ] {
        assert!(after.contains(kept), "{kept} lost:\n{after}");
    }
    let mut expected = json5::Doc::parse(before).unwrap().value();
    expected["models"]["providers"]["nekko"] = sb.value()["models"]["providers"]["nekko"].clone();
    assert_eq!(sb.value(), expected);
    assert_eq!(sb.value()["agents"]["defaults"]["model"]["primary"], "anthropic/claude");
}

#[test]
fn a_backup_is_written_beside_the_file_before_it_changes() {
    let sb = Sandbox::new();
    let before = "{ agents: { defaults: {} } }\n";
    sb.write(before);
    let done = sb.apply("use-nekko", &request(None, false)).unwrap();
    let backup = done.backup.expect("a backup");
    assert_eq!(backup.parent(), sb.config().parent());
    let name = backup.file_name().unwrap().to_string_lossy().to_string();
    let stamp = name.strip_prefix("openclaw.json.nekko-backup-").unwrap();
    assert!(
        stamp.len() == 15 && stamp.as_bytes()[8] == b'-' && stamp.replace('-', "").bytes().all(|b| b.is_ascii_digit()),
        "{name}"
    );
    assert_eq!(fs::read_to_string(&backup).unwrap(), before);
    assert_ne!(sb.read(), before);
}

#[test]
fn an_existing_nekko_provider_is_updated_and_its_other_settings_kept() {
    let sb = Sandbox::new();
    sb.write("{\n  models: { providers: { nekko: {\n    baseUrl: 'http://127.0.0.1:9/v1', // old port\n    api: 'openai-completions',\n    apiKey: 'old-key',\n    headers: { 'x-team': 'a' },\n    models: [{ id: 'gone' }],\n  } } },\n}\n");
    sb.apply("use-nekko", &request(None, false)).unwrap();
    let nekko = &sb.value()["models"]["providers"]["nekko"];
    assert_eq!(nekko["baseUrl"], "http://127.0.0.1:11500/v1");
    assert_eq!(nekko["auth"], "none");
    assert!(nekko.get("apiKey").is_none(), "the old key must not linger next to auth none");
    assert_eq!(nekko["headers"], json!({ "x-team": "a" }));
    assert_eq!(nekko["models"][0]["id"], "qwen3-8b");
    assert_eq!(nekko["models"].as_array().unwrap().len(), 2);
    assert!(sb.read().contains("// old port"), "comments inside the provider stay");
}

#[test]
fn a_key_is_written_but_never_shown_in_the_diff() {
    let sb = Sandbox::new();
    let key = "sk-nekko-very-secret-123";
    let plan = sb.plan("use-nekko", &request(Some(key), false)).unwrap();
    let shown = plan.to_json().to_string();
    assert!(!shown.contains(key), "the diff leaked the key: {shown}");
    assert!(shown.contains("••••••••"));
    assert!(plan.after.contains(key), "the file itself gets the real key");
    sb.apply("use-nekko", &request(Some(key), false)).unwrap();
    let nekko = &sb.value()["models"]["providers"]["nekko"];
    assert_eq!(nekko["apiKey"], key);
    assert!(nekko.get("auth").is_none());
}

#[test]
fn the_default_model_is_set_only_when_asked_and_a_string_default_becomes_an_object() {
    let sb = Sandbox::new();
    sb.write("{ agents: { defaults: { model: 'anthropic/claude' } } }");
    sb.apply("use-nekko", &request(None, false)).unwrap();
    assert_eq!(sb.value()["agents"]["defaults"]["model"], "anthropic/claude");

    sb.apply("use-nekko", &request(None, true)).unwrap();
    assert_eq!(sb.value()["agents"]["defaults"]["model"], json!({ "primary": "nekko/qwen3-8b" }));

    let fresh = Sandbox::new();
    fresh.apply("use-nekko", &request(None, true)).unwrap();
    assert_eq!(fresh.value()["agents"]["defaults"]["model"]["primary"], "nekko/qwen3-8b");
}

#[test]
fn undo_removes_the_provider_and_restores_the_old_default() {
    let sb = Sandbox::new();
    let before = "{\n  // mine\n  agents: { defaults: { model: { primary: 'anthropic/claude' } } },\n  models: { providers: { other: { baseUrl: 'x' } } },\n}\n";
    sb.write(before);
    sb.apply("use-nekko", &request(Some("k"), true)).unwrap();
    assert_eq!(sb.value()["agents"]["defaults"]["model"]["primary"], "nekko/qwen3-8b");

    let undone = sb.undo("use-nekko").unwrap();
    assert!(undone.changed);
    assert_eq!(sb.value(), json5::Doc::parse(before).unwrap().value());
    assert!(sb.read().contains("// mine"));
    assert!(!sb.journals().join("openclaw--use-nekko.json").exists(), "the journal closes");
    assert!(sb.undo("use-nekko").is_err(), "nothing left to undo");
}

#[test]
fn undo_on_a_fresh_file_leaves_no_empty_objects_behind() {
    let sb = Sandbox::new();
    sb.apply("use-nekko", &request(None, true)).unwrap();
    sb.undo("use-nekko").unwrap();
    assert_eq!(sb.value(), json!({}));
}

#[test]
fn undo_after_two_applies_goes_back_to_before_the_first() {
    let sb = Sandbox::new();
    sb.write("{ agents: { defaults: { model: { primary: 'anthropic/claude' } } } }");
    sb.apply("use-nekko", &request(None, true)).unwrap();
    let mut second = request(Some("newkey"), true);
    second["defaultModel"] = json!("gemma-vision");
    sb.apply("use-nekko", &second).unwrap();
    assert_eq!(sb.value()["agents"]["defaults"]["model"]["primary"], "nekko/gemma-vision");
    sb.undo("use-nekko").unwrap();
    assert_eq!(sb.value(), json!({ "agents": { "defaults": { "model": { "primary": "anthropic/claude" } } } }));
}

#[test]
fn undo_leaves_a_default_the_person_changed_since() {
    let sb = Sandbox::new();
    sb.write("{ agents: { defaults: { model: { primary: 'anthropic/claude' } } } }");
    sb.apply("use-nekko", &request(None, true)).unwrap();
    let edited = sb.read().replace("nekko/qwen3-8b", "openai/gpt");
    sb.write(&edited);
    let plan = sb.plan("undo:use-nekko", &json!({})).unwrap();
    assert!(
        plan.summary.iter().any(|s| s.contains("agents.defaults.model.primary") && s.contains("alone")),
        "{:?}",
        plan.summary
    );
    sb.undo("use-nekko").unwrap();
    assert_eq!(sb.value()["agents"]["defaults"]["model"]["primary"], "openai/gpt");
    assert!(sb.value().get("models").is_none(), "the provider still goes");
}

#[test]
fn a_file_that_does_not_parse_is_refused_and_left_alone() {
    let sb = Sandbox::new();
    let broken = "{\n  models: {\n    providers: { x: 1 \n  }\n";
    sb.write(broken);
    let err = sb.plan("use-nekko", &request(None, false)).unwrap_err();
    assert!(err.contains("does not parse") && err.contains("line"), "{err}");
    assert!(sb.apply("use-nekko", &request(None, false)).is_err());
    assert_eq!(sb.read(), broken);
    assert!(sb.backups().is_empty() && !sb.journals().exists(), "no backup or journal for a refused write");

    for not_an_object in ["[1, 2]", "'text'"] {
        sb.write(not_an_object);
        assert!(sb.apply("use-nekko", &request(None, false)).is_err());
        assert_eq!(sb.read(), not_an_object);
    }
    sb.write("{ models: 'oops' }");
    assert!(sb.apply("use-nekko", &request(None, false)).unwrap_err().contains("not an object"));
    assert_eq!(sb.read(), "{ models: 'oops' }");
}

#[test]
fn a_server_with_no_models_says_so_and_writes_nothing() {
    let sb = Sandbox::new();
    let mut r = request(None, false);
    r["models"] = json!([]);
    let err = sb.apply("use-nekko", &r).unwrap_err();
    assert!(err.contains("no models"), "{err}");
    assert!(!sb.config().exists());
}

#[test]
fn applying_the_same_change_twice_writes_nothing_the_second_time() {
    let sb = Sandbox::new();
    sb.write("{}");
    sb.apply("use-nekko", &request(None, false)).unwrap();
    let backups = sb.backups().len();
    let again = sb.apply("use-nekko", &request(None, false)).unwrap();
    assert!(!again.changed && again.backup.is_none());
    assert_eq!(sb.backups().len(), backups);
}

#[test]
fn a_changed_fingerprint_stops_the_write() {
    let sb = Sandbox::new();
    let shown = sb.plan("use-nekko", &request(None, false)).unwrap().fingerprint();
    let err = apply(&OpenClaw, &sb.env, &sb.journals(), "use-nekko", &request(Some("different"), false), Some(&shown))
        .unwrap_err();
    assert!(err.contains("no longer the one you reviewed"));
    assert!(!sb.config().exists());
    assert!(apply(&OpenClaw, &sb.env, &sb.journals(), "use-nekko", &request(None, false), Some(&shown)).is_ok());
}

#[test]
fn enabling_the_gateway_endpoint_sets_one_key_and_undoes_on_its_own() {
    let sb = Sandbox::new();
    sb.write("{\n  gateway: {\n    port: 19000,\n    http: { endpoints: { chatCompletions: { enabled: false } } },\n  },\n}\n");
    let status = status(&OpenClaw, &sb.env, &sb.journals());
    assert_eq!(status["facts"]["gatewayPort"], 19000);
    assert_eq!(status["facts"]["chatCompletionsEnabled"], false);

    sb.apply("use-nekko", &request(None, false)).unwrap();
    sb.apply("enable-gateway", &json!({})).unwrap();
    assert_eq!(sb.value()["gateway"]["http"]["endpoints"]["chatCompletions"]["enabled"], true);
    assert_eq!(sb.value()["gateway"]["port"], 19000);

    sb.undo("enable-gateway").unwrap();
    assert_eq!(sb.value()["gateway"]["http"]["endpoints"]["chatCompletions"]["enabled"], false);
    assert!(sb.value()["models"]["providers"]["nekko"].is_object(), "the model-server change is its own undo");
}

#[test]
fn status_reports_the_file_what_nekko_changed_and_never_a_token() {
    let sb = Sandbox::new();
    sb.write("{ gateway: { auth: { mode: 'token', token: 'gw-secret' } } }");
    let s = status(&OpenClaw, &sb.env, &sb.journals());
    assert_eq!(s["exists"], true);
    assert_eq!(s["facts"]["gatewayAuthMode"], "token");
    assert!(!s.to_string().contains("gw-secret"));
    assert_eq!(s["applied"], json!({}));
    sb.apply("use-nekko", &request(None, false)).unwrap();
    let s = status(&OpenClaw, &sb.env, &sb.journals());
    assert_eq!(s["facts"]["providerPresent"], true);
    assert!(s["applied"]["use-nekko"]["backup"].is_string());

    sb.write("{ nope");
    assert!(status(&OpenClaw, &sb.env, &sb.journals())["error"].as_str().unwrap().contains("does not parse"));
}

#[test]
fn finds_the_config_the_way_openclaw_does() {
    let home = PathBuf::from("/home/me");
    let path = |vars: &[(&str, &str)]| OpenClaw.config_path(&Env::with(&home, vars));
    assert_eq!(path(&[]), home.join(".openclaw").join("openclaw.json"));
    assert_eq!(path(&[("OPENCLAW_STATE_DIR", "/srv/oc")]), PathBuf::from("/srv/oc").join("openclaw.json"));
    assert_eq!(
        path(&[("OPENCLAW_STATE_DIR", "/srv/oc"), ("OPENCLAW_CONFIG_PATH", "/etc/oc.json")]),
        PathBuf::from("/etc/oc.json")
    );
    assert_eq!(path(&[("OPENCLAW_STATE_DIR", "~/state")]), home.join("state").join("openclaw.json"));
    assert_eq!(path(&[("OPENCLAW_PROFILE", "work")]), home.join(".openclaw-work").join("openclaw.json"));
    assert_eq!(path(&[("OPENCLAW_PROFILE", "default")]), home.join(".openclaw").join("openclaw.json"));
    assert_eq!(path(&[("OPENCLAW_HOME", "/svc")]), PathBuf::from("/svc").join(".openclaw").join("openclaw.json"));
    // Blank and literal "undefined" values count as unset.
    assert_eq!(
        path(&[("OPENCLAW_CONFIG_PATH", "  "), ("OPENCLAW_STATE_DIR", "undefined")]),
        home.join(".openclaw").join("openclaw.json")
    );
}

#[test]
fn an_empty_existing_file_is_filled_in_and_backed_up() {
    let sb = Sandbox::new();
    sb.write("\n");
    let done = sb.apply("use-nekko", &request(None, false)).unwrap();
    assert!(done.backup.is_some());
    assert!(sb.value()["models"]["providers"]["nekko"].is_object());
}

#[test]
fn an_unknown_action_is_refused() {
    let sb = Sandbox::new();
    assert!(sb.plan("rm-rf", &json!({})).is_err());
    assert!(sb.plan("undo", &json!({})).is_err());
}

#[test]
fn no_diff_shows_a_key_not_even_an_old_one_or_an_undo() {
    let sb = Sandbox::new();
    sb.write("{ models: { providers: { nekko: { apiKey: 'old-secret-key-1', baseUrl: 'x' } } } }");
    let shown = |p: &Plan| p.to_json().to_string();
    let plan = sb.plan("use-nekko", &request(Some("new-secret-key-2"), false)).unwrap();
    assert!(plan.before.contains("old-secret-key-1") && plan.after.contains("new-secret-key-2"));
    for secret in ["old-secret-key-1", "new-secret-key-2"] {
        assert!(!shown(&plan).contains(secret), "{secret} leaked into the diff");
    }
    sb.apply("use-nekko", &request(Some("new-secret-key-2"), false)).unwrap();
    let undo = sb.plan("undo:use-nekko", &json!({})).unwrap();
    for secret in ["old-secret-key-1", "new-secret-key-2"] {
        assert!(!shown(&undo).contains(secret), "{secret} leaked into the undo diff");
    }
    sb.undo("use-nekko").unwrap();
    assert!(sb.read().contains("old-secret-key-1"), "the old key itself is restored");
}

#[test]
fn undo_says_what_it_removes_in_a_line_per_thing() {
    let sb = Sandbox::new();
    sb.write("{ agents: { defaults: { model: 'anthropic/claude' } } }");
    sb.apply("use-nekko", &request(Some("a-key-value"), true)).unwrap();
    let plan = sb.plan("undo:use-nekko", &json!({})).unwrap();
    assert_eq!(
        plan.summary,
        ["Put agents.defaults.model back to what it was.", "Removed models."],
        "{:?}",
        plan.summary
    );
}
