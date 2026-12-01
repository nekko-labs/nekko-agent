//! Each app's writer, over a scratch home: a fresh machine, a config with the
//! person's own settings and comments, an update, Undo, and a file that does
//! not parse. Nothing here touches a real app's config.

use super::*;
use crate::codex::Codex;
use crate::droid::Droid;
use crate::hermes::Hermes;
use crate::omp::OhMyPi;
use crate::opencode::OpenCode;
use crate::pi::Pi;
use crate::qwen::Qwen;
use serde_json::json;
use std::fs;

struct Sandbox<'a> {
    _dir: tempfile::TempDir,
    root: PathBuf,
    env: Env,
    adapter: &'a dyn Adapter,
}

impl<'a> Sandbox<'a> {
    fn new(adapter: &'a dyn Adapter) -> Sandbox<'a> {
        let dir = tempfile::tempdir().unwrap();
        let root = plain(fs::canonicalize(dir.path()).unwrap());
        let env = Env::with(root.join("home"), &[]);
        Sandbox { _dir: dir, root, env, adapter }
    }
    fn config(&self) -> PathBuf {
        self.adapter.config_path(&self.env)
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
        self.adapter.parse(&self.read()).unwrap().value()
    }
    fn plan(&self, request: &Value) -> Result<Plan, String> {
        plan(self.adapter, &self.env, &self.journals(), "use-nekko", request)
    }
    fn apply(&self, request: &Value) -> Result<Applied, String> {
        apply(self.adapter, &self.env, &self.journals(), "use-nekko", request, None)
    }
    fn undo(&self) -> Result<Applied, String> {
        apply(self.adapter, &self.env, &self.journals(), "undo:use-nekko", &json!({}), None)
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

const KEY: &str = "nekko-sk-7f3a9c1e5d2b4a68";

/// Every writer: a malformed file is refused with nothing written, a Model
/// Server with no models is refused, the key never shows in the diff, and an
/// unknown action is refused.
fn common(adapter: &dyn Adapter, malformed: &str) {
    let sb = Sandbox::new(adapter);
    sb.write(malformed);
    let err = sb.plan(&request(None, false)).expect_err("a file that does not parse is refused");
    assert!(err.contains("does not parse") && err.contains("left it alone"), "{err}");
    assert!(sb.apply(&request(None, false)).is_err());
    assert_eq!(sb.read(), malformed, "nothing is written");

    let sb = Sandbox::new(adapter);
    let mut none = request(None, false);
    none["models"] = json!([]);
    assert!(sb.plan(&none).err().unwrap().contains("no models"));
    assert!(!sb.config().exists());
    assert!(plan(adapter, &sb.env, &sb.journals(), "wave", &request(None, false)).is_err());

    let shown = serde_json::to_string(&sb.plan(&request(Some(KEY), true)).unwrap().to_json()).unwrap();
    assert!(!shown.contains(KEY), "the key is never in what the dialog shows: {shown}");
    assert!(shown.contains("••••••••"));
}

// ---- Codex ----

const CODEX: &str = "# my codex\nmodel = \"gpt-5\"  # the default\nmodel_provider = \"openai\"\n\n[model_providers.other]\nname = \"Other\"\nbase_url = \"https://example.test/v1\"\n\n[projects.\"/work\"]\ntrust_level = \"trusted\"\n";

#[test]
fn codex_starts_a_fresh_config_with_only_the_provider() {
    let sb = Sandbox::new(&Codex);
    assert!(sb.config().ends_with(".codex/config.toml") || sb.config().ends_with(".codex\\config.toml"));
    let done = sb.apply(&request(Some(KEY), false)).unwrap();
    assert!(done.changed && done.backup.is_none());
    assert_eq!(
        sb.value(),
        json!({ "model_providers": { "nekko": {
            "name": "Nekko", "base_url": "http://127.0.0.1:11500/v1", "wire_api": "responses", "experimental_bearer_token": KEY,
        } } })
    );
    assert!(sb.read().starts_with("[model_providers.nekko]\n"));
    sb.undo().unwrap();
    assert_eq!(sb.read().trim(), "", "undo leaves no empty tables behind");
}

#[test]
fn codex_keeps_the_persons_settings_and_comments_and_undoes_the_default() {
    let sb = Sandbox::new(&Codex);
    sb.write(CODEX);
    let done = sb.apply(&request(None, true)).unwrap();
    assert!(done.backup.is_some());
    let after = sb.read();
    for kept in
        ["# my codex", "[model_providers.other]", "base_url = \"https://example.test/v1\"", "[projects.\"/work\"]"]
    {
        assert!(after.contains(kept), "{kept} lost:\n{after}");
    }
    let v = sb.value();
    assert_eq!(v["model"], "qwen3-8b");
    assert_eq!(v["model_provider"], "nekko");
    assert_eq!(v["model_providers"]["nekko"]["wire_api"], "responses");
    assert!(v["model_providers"]["nekko"].get("experimental_bearer_token").is_none(), "no key, none written");
    sb.undo().unwrap();
    assert_eq!(sb.value(), crate::toml::Doc::parse(CODEX).unwrap().value(), "undo puts every key back");
    assert!(sb.read().contains("model = \"gpt-5\"  # the default"));
}

#[test]
fn codex_updates_its_own_provider_instead_of_adding_another() {
    let sb = Sandbox::new(&Codex);
    sb.apply(&request(Some("old-key-0123456789"), false)).unwrap();
    let mut changed = request(Some(KEY), false);
    changed["baseUrl"] = json!("http://127.0.0.1:12000/v1");
    sb.apply(&changed).unwrap();
    let v = sb.value();
    assert_eq!(v["model_providers"].as_object().unwrap().len(), 1);
    assert_eq!(v["model_providers"]["nekko"]["base_url"], "http://127.0.0.1:12000/v1");
    assert_eq!(v["model_providers"]["nekko"]["experimental_bearer_token"], KEY);
    assert_eq!(sb.read().matches("[model_providers.nekko]").count(), 1);
}

#[test]
fn codex_common_refusals() {
    common(&Codex, "model = \n[x\n");
}

#[test]
fn codex_follows_codex_home() {
    let env = Env::with("/home/me", &[("CODEX_HOME", "/data/codex")]);
    assert_eq!(Codex.config_path(&env), PathBuf::from("/data/codex/config.toml"));
}

// ---- OpenCode ----

const OPENCODE: &str = "{\n  // my opencode\n  \"$schema\": \"https://opencode.ai/config.json\",\n  \"model\": \"anthropic/claude-sonnet-4\",\n  \"provider\": {\n    \"mine\": { \"npm\": \"@ai-sdk/openai-compatible\", \"options\": { \"baseURL\": \"http://x/v1\" } } // keep\n  }\n}\n";

#[test]
fn opencode_writes_the_v1_provider_on_a_fresh_machine() {
    let sb = Sandbox::new(&OpenCode);
    sb.apply(&request(Some(KEY), false)).unwrap();
    assert_eq!(
        sb.value(),
        json!({ "provider": { "nekko": {
            "npm": "@ai-sdk/openai-compatible", "name": "Nekko",
            "options": { "baseURL": "http://127.0.0.1:11500/v1", "apiKey": KEY },
            "models": { "qwen3-8b": { "name": "Qwen3 8B" }, "gemma-vision": { "name": "gemma-vision" } },
        } } })
    );
    sb.undo().unwrap();
    assert_eq!(sb.value(), json!({}));
}

#[test]
fn opencode_keeps_comments_other_providers_and_restores_the_default() {
    let sb = Sandbox::new(&OpenCode);
    sb.write(OPENCODE);
    sb.apply(&request(None, true)).unwrap();
    let after = sb.read();
    assert!(after.contains("// my opencode") && after.contains("// keep") && after.contains("\"mine\""), "{after}");
    assert_eq!(sb.value()["model"], "nekko/qwen3-8b");
    assert!(sb.value()["provider"]["nekko"]["options"].get("apiKey").is_none());
    sb.undo().unwrap();
    assert_eq!(sb.value()["model"], "anthropic/claude-sonnet-4");
    assert!(sb.value()["provider"].get("nekko").is_none());
    assert!(sb.read().contains("// my opencode"));
}

#[test]
fn opencode_updates_in_place_and_prefers_a_jsonc_file_that_exists() {
    let sb = Sandbox::new(&OpenCode);
    let dir = sb.env.home.join(".config").join("opencode");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("opencode.jsonc"), "{ /* c */ }\n").unwrap();
    assert!(sb.config().ends_with("opencode.jsonc"));
    sb.apply(&request(None, false)).unwrap();
    sb.apply(&request(Some(KEY), false)).unwrap();
    assert_eq!(sb.value()["provider"]["nekko"]["options"]["apiKey"], KEY);
    assert_eq!(sb.read().matches("\"nekko\"").count(), 1);
    assert!(sb.read().contains("/* c */"));
}

#[test]
fn opencode_refuses_a_v2_config_and_a_file_that_does_not_parse() {
    let sb = Sandbox::new(&OpenCode);
    let v2 = "{ \"providers\": { \"x\": { \"package\": \"aisdk:@ai-sdk/openai-compatible\" } } }\n";
    sb.write(v2);
    let err = sb.plan(&request(None, false)).err().unwrap();
    assert!(err.contains("V2"), "{err}");
    assert_eq!(sb.read(), v2);
    common(&OpenCode, "{ \"provider\": { \n");
}

// ---- Hermes ----

const HERMES: &str = "# Hermes config\nmodel:\n  default: claude-sonnet  # my pick\n  provider: anthropic\n\ntoolsets:\n  - web\nagent:\n  max_turns: 60\n";

#[test]
fn hermes_writes_the_model_block_on_a_fresh_machine() {
    let sb = Sandbox::new(&Hermes);
    sb.apply(&request(Some(KEY), false)).unwrap();
    assert_eq!(
        sb.value(),
        json!({ "model": { "default": "qwen3-8b", "provider": "custom", "base_url": "http://127.0.0.1:11500/v1", "api_key": KEY } })
    );
    sb.undo().unwrap();
    assert_eq!(sb.value(), json!({}));
}

#[test]
fn hermes_changes_the_model_block_keeps_the_rest_and_undo_restores_it() {
    let sb = Sandbox::new(&Hermes);
    sb.write(HERMES);
    let done = sb.apply(&request(None, false)).unwrap();
    assert!(done.backup.is_some());
    let after = sb.read();
    assert!(
        after.contains("# Hermes config") && after.contains("toolsets:\n  - web\nagent:\n  max_turns: 60"),
        "{after}"
    );
    assert!(after.contains("default: qwen3-8b  # my pick"), "{after}");
    let v = sb.value();
    assert_eq!(v["model"]["provider"], "custom");
    assert_eq!(v["model"]["base_url"], "http://127.0.0.1:11500/v1");
    assert!(v["model"].get("api_key").is_none());
    sb.undo().unwrap();
    assert_eq!(sb.read(), HERMES, "undo gives back the same file");
}

#[test]
fn hermes_turns_the_old_one_line_model_into_a_block_and_back() {
    let sb = Sandbox::new(&Hermes);
    sb.write("model: gpt-4o\nagent:\n  max_turns: 9\n");
    sb.apply(&request(Some(KEY), false)).unwrap();
    assert_eq!(sb.value()["model"]["default"], "qwen3-8b");
    assert_eq!(sb.value()["agent"]["max_turns"], 9);
    sb.undo().unwrap();
    assert_eq!(sb.value()["model"], "gpt-4o");
}

#[test]
fn hermes_follows_hermes_home_and_refuses_what_it_cannot_read() {
    let env = Env::with("/home/me", &[("HERMES_HOME", "/data/hermes")]);
    assert_eq!(Hermes.config_path(&env), PathBuf::from("/data/hermes/config.yaml"));
    common(&Hermes, "model: [unclosed\n");
}

// ---- Droid ----

const DROID: &str = "{\n  // my droid\n  \"model\": \"claude-opus\",\n  \"customModels\": [\n    { \"model\": \"mine\", \"displayName\": \"Mine\", \"baseUrl\": \"http://x/v1\", \"provider\": \"openai\" }\n  ]\n}\n";

#[test]
fn droid_adds_its_models_and_leaves_the_persons_own() {
    let sb = Sandbox::new(&Droid);
    sb.write(DROID);
    sb.apply(&request(Some(KEY), true)).unwrap();
    let v = sb.value();
    let models = v["customModels"].as_array().unwrap();
    assert_eq!(models.len(), 3);
    assert_eq!(models[0]["displayName"], "Mine");
    assert_eq!(
        models[1],
        json!({ "model": "qwen3-8b", "displayName": "Nekko: Qwen3 8B", "baseUrl": "http://127.0.0.1:11500/v1", "provider": "generic-chat-completion-api", "apiKey": KEY })
    );
    assert_eq!(v["model"], "claude-opus", "no default model is changed");
    assert!(sb.read().contains("// my droid"));
    sb.undo().unwrap();
    assert_eq!(sb.value()["customModels"].as_array().unwrap().len(), 1);
    assert!(sb.read().contains("// my droid"));
}

#[test]
fn droid_replaces_its_own_entries_on_update_without_duplicating() {
    let sb = Sandbox::new(&Droid);
    sb.apply(&request(None, false)).unwrap();
    sb.apply(&request(Some(KEY), false)).unwrap();
    let v = sb.value();
    assert_eq!(v["customModels"].as_array().unwrap().len(), 2);
    assert_eq!(v["customModels"][0]["apiKey"], KEY);
    sb.undo().unwrap();
    assert_eq!(sb.value(), json!({}), "undo after two applies goes back to the start");
}

#[test]
fn droid_refuses_what_it_cannot_read() {
    let sb = Sandbox::new(&Droid);
    sb.write("{ \"customModels\": \"nope\" }\n");
    assert!(sb.plan(&request(None, false)).err().unwrap().contains("not a list"));
    common(&Droid, "{ \"customModels\": [ \n");
}

// ---- Pi ----

const PI: &str = "{\n  // my models\n  \"providers\": {\n    \"ollama\": { \"baseUrl\": \"http://localhost:11434/v1\", \"api\": \"openai-completions\", \"apiKey\": \"ollama\", \"models\": [{ \"id\": \"llama\" }] }\n  }\n}\n";

#[test]
fn pi_writes_models_json_keeps_other_providers_and_undoes() {
    let sb = Sandbox::new(&Pi);
    assert!(sb.config().to_string_lossy().replace('\\', "/").ends_with(".pi/agent/models.json"));
    sb.write(PI);
    sb.apply(&request(Some(KEY), false)).unwrap();
    let v = sb.value();
    assert_eq!(
        v["providers"]["nekko"],
        json!({ "baseUrl": "http://127.0.0.1:11500/v1", "api": "openai-completions", "apiKey": KEY, "models": [{ "id": "qwen3-8b" }, { "id": "gemma-vision" }] })
    );
    assert_eq!(v["providers"]["ollama"]["apiKey"], "ollama");
    assert!(sb.read().contains("// my models"));
    sb.undo().unwrap();
    assert!(sb.value()["providers"].get("nekko").is_none());
    assert_eq!(sb.value()["providers"]["ollama"]["models"][0]["id"], "llama");
}

#[test]
fn pi_uses_a_placeholder_for_a_server_with_no_key_and_refuses_a_key_it_would_misread() {
    let sb = Sandbox::new(&Pi);
    sb.apply(&request(None, false)).unwrap();
    assert_eq!(sb.value()["providers"]["nekko"]["apiKey"], "nekko");
    for bad in ["$HOME", "!rm -rf"] {
        let err = sb.plan(&request(Some(bad), false)).err().unwrap();
        assert!(err.contains("Nothing was written"), "{err}");
    }
    let env = Env::with("/home/me", &[("PI_CODING_AGENT_DIR", "/data/pi")]);
    assert_eq!(Pi.config_path(&env), PathBuf::from("/data/pi/models.json"));
    common(&Pi, "{ \"providers\": ");
}

// ---- Oh My Pi ----

const OMP: &str = "# my omp models\nproviders:\n  local:\n    baseUrl: http://localhost:8000/v1\n    api: openai-completions\n    models:\n      - id: llama\n";

#[test]
fn omp_writes_models_yml_keeps_other_providers_and_undoes_to_the_same_file() {
    let sb = Sandbox::new(&OhMyPi);
    assert!(sb.config().to_string_lossy().replace('\\', "/").ends_with(".omp/agent/models.yml"));
    sb.write(OMP);
    sb.apply(&request(Some(KEY), false)).unwrap();
    let v = sb.value();
    assert_eq!(v["providers"]["nekko"]["baseUrl"], "http://127.0.0.1:11500/v1");
    assert_eq!(v["providers"]["nekko"]["apiKey"], KEY);
    assert_eq!(
        v["providers"]["nekko"]["models"][0],
        json!({ "id": "qwen3-8b", "name": "Qwen3 8B", "contextWindow": 32768 })
    );
    assert_eq!(v["providers"]["local"]["models"][0]["id"], "llama");
    assert!(sb.read().starts_with(OMP), "everything before is untouched:\n{}", sb.read());
    sb.undo().unwrap();
    assert_eq!(sb.read(), OMP);
}

#[test]
fn omp_without_a_key_says_auth_none_and_a_key_replaces_it() {
    let sb = Sandbox::new(&OhMyPi);
    sb.apply(&request(None, false)).unwrap();
    assert_eq!(sb.value()["providers"]["nekko"]["auth"], "none");
    assert!(sb.value()["providers"]["nekko"].get("apiKey").is_none());
    sb.apply(&request(Some(KEY), false)).unwrap();
    assert_eq!(sb.value()["providers"]["nekko"]["apiKey"], KEY);
    assert!(sb.value()["providers"]["nekko"].get("auth").is_none());
    assert_eq!(sb.read().matches("nekko:").count(), 1);
    assert!(sb.plan(&request(Some("!cmd"), false)).is_err());
}

#[test]
fn omp_prefers_an_existing_yaml_file_and_refuses_what_it_cannot_read() {
    let sb = Sandbox::new(&OhMyPi);
    let dir = sb.env.home.join(".omp").join("agent");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("models.yaml"), "providers: {}\n").unwrap();
    assert!(sb.config().ends_with("models.yaml"));
    sb.apply(&request(None, false)).unwrap();
    assert!(sb.value()["providers"].get("nekko").is_some());
    common(&OhMyPi, "providers:\n\tnekko: 1\n");
}

// ---- Qwen Code ----

const QWEN: &str = "{\n  // my qwen\n  \"modelProviders\": {\n    \"openai\": [\n      { \"id\": \"mine\", \"name\": \"Mine\", \"envKey\": \"MINE_KEY\", \"baseUrl\": \"http://x/v1\" }\n    ]\n  },\n  \"model\": { \"name\": \"mine\" }\n}\n";

#[test]
fn qwen_adds_its_models_the_key_in_its_own_env_block_and_the_default_on_request() {
    let sb = Sandbox::new(&Qwen);
    sb.write(QWEN);
    sb.apply(&request(Some(KEY), true)).unwrap();
    let v = sb.value();
    let models = v["modelProviders"]["openai"].as_array().unwrap();
    assert_eq!(models.len(), 3);
    assert_eq!(models[0]["id"], "mine");
    assert_eq!(models[1]["envKey"], "NEKKO_API_KEY");
    assert_eq!(models[1]["baseUrl"], "http://127.0.0.1:11500/v1");
    assert!(models[1].get("apiKey").is_none(), "the key is never in a model entry");
    assert_eq!(v["env"]["NEKKO_API_KEY"], KEY);
    assert_eq!(v["security"]["auth"]["selectedType"], "openai");
    assert_eq!(v["model"]["name"], "qwen3-8b");
    assert!(sb.read().contains("// my qwen"));
    sb.undo().unwrap();
    let back = sb.value();
    assert_eq!(back["modelProviders"]["openai"].as_array().unwrap().len(), 1);
    assert_eq!(back["model"]["name"], "mine");
    assert!(back.get("env").is_none() && back.get("security").is_none(), "{back}");
}

#[test]
fn qwen_updates_without_duplicating_and_uses_a_placeholder_for_a_keyless_server() {
    let sb = Sandbox::new(&Qwen);
    sb.apply(&request(None, false)).unwrap();
    assert_eq!(sb.value()["env"]["NEKKO_API_KEY"], "nekko");
    sb.apply(&request(Some(KEY), false)).unwrap();
    assert_eq!(sb.value()["modelProviders"]["openai"].as_array().unwrap().len(), 2);
    assert_eq!(sb.value()["env"]["NEKKO_API_KEY"], KEY);
    sb.undo().unwrap();
    assert_eq!(sb.value(), json!({}));
}

#[test]
fn qwen_refuses_a_wrapped_provider_object_and_a_file_that_does_not_parse() {
    let sb = Sandbox::new(&Qwen);
    sb.write("{ \"modelProviders\": { \"openai\": { \"models\": [] } } }\n");
    assert!(sb.plan(&request(None, false)).err().unwrap().contains("not a list"));
    common(&Qwen, "{ \"modelProviders\": { ");
}
