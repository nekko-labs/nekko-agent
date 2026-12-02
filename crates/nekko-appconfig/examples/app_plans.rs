//! Prints the plans the Agent apps evidence fixture shows
//! (`apps/desktop/scripts/agent-apps-fixture.tsx`), made by each app's real
//! writer over a scratch config, so the pictures show real diffs:
//!
//! ```text
//! cargo run -q -p nekko-appconfig --example app_plans > apps/desktop/scripts/agent-apps-plans.json
//! ```
//!
//! Touches only a temporary folder.

use nekko_appconfig::{
    Adapter, Env, codex::Codex, droid::Droid, hermes::Hermes, omp::OhMyPi, opencode::OpenCode, pi::Pi, plan, qwen::Qwen,
};
use serde_json::{Value, json};

struct Case {
    adapter: &'static dyn Adapter,
    id: &'static str,
    file: &'static str,
    before: &'static str,
    make_default: bool,
}

const CASES: &[Case] = &[
    Case {
        adapter: &Codex,
        id: "codex",
        file: ".codex/config.toml",
        before: "# Codex\nmodel = \"gpt-5\"\nmodel_provider = \"openai\"\n\n[model_providers.work]\nname = \"Work proxy\"\nbase_url = \"https://llm.example.test/v1\"\nenv_key = \"WORK_KEY\"\nwire_api = \"responses\"\n\n[projects.\"/code/nekko-agent\"]\ntrust_level = \"trusted\"\n",
        make_default: true,
    },
    Case {
        adapter: &OpenCode,
        id: "opencode",
        file: ".config/opencode/opencode.json",
        before: "{\n  // OpenCode\n  \"$schema\": \"https://opencode.ai/config.json\",\n  \"model\": \"anthropic/claude-sonnet-4\",\n  \"provider\": {\n    \"work\": { \"npm\": \"@ai-sdk/openai-compatible\", \"options\": { \"baseURL\": \"https://llm.example.test/v1\" } }\n  }\n}\n",
        make_default: true,
    },
    Case {
        adapter: &Hermes,
        id: "hermes",
        file: ".hermes/config.yaml",
        before: "# Hermes\nmodel:\n  default: claude-sonnet-4  # my pick\n  provider: anthropic\n\ntoolsets:\n  - web\n  - terminal\nagent:\n  max_turns: 60\n",
        make_default: false,
    },
    Case {
        adapter: &Droid,
        id: "droid",
        file: ".factory/settings.json",
        before: "{\n  \"model\": \"claude-opus\",\n  \"customModels\": [\n    { \"model\": \"work\", \"displayName\": \"Work\", \"baseUrl\": \"https://llm.example.test/v1\", \"provider\": \"generic-chat-completion-api\" }\n  ]\n}\n",
        make_default: false,
    },
    Case {
        adapter: &Pi,
        id: "pi",
        file: ".pi/agent/models.json",
        before: "{\n  \"providers\": {\n    \"ollama\": { \"baseUrl\": \"http://localhost:11434/v1\", \"api\": \"openai-completions\", \"apiKey\": \"ollama\", \"models\": [{ \"id\": \"llama3\" }] }\n  }\n}\n",
        make_default: false,
    },
    Case {
        adapter: &OhMyPi,
        id: "oh-my-pi",
        file: ".omp/agent/models.yml",
        before: "# Oh My Pi models\nproviders:\n  local:\n    baseUrl: http://localhost:8000/v1\n    api: openai-completions\n    models:\n      - id: llama3\n",
        make_default: false,
    },
    Case {
        adapter: &Qwen,
        id: "qwen-code",
        file: ".qwen/settings.json",
        before: "{\n  \"modelProviders\": {\n    \"openai\": [\n      { \"id\": \"work\", \"name\": \"Work\", \"envKey\": \"WORK_KEY\", \"baseUrl\": \"https://llm.example.test/v1\" }\n    ]\n  },\n  \"model\": { \"name\": \"work\" }\n}\n",
        make_default: true,
    },
];

fn main() {
    let dir = std::env::temp_dir().join(format!("nekko-app-plans-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let home = dir.join("home");
    let env = Env::with(&home, &[]);
    let mut out = serde_json::Map::new();
    for case in CASES {
        let file = home.join(case.file);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, case.before).unwrap();
        let request = json!({
            "baseUrl": "http://127.0.0.1:11500/v1",
            "apiKey": "nekko-sk-7f3a9c1e5d2b4a68",
            "models": [
                { "id": "qwen3-8b-q4_k_m", "name": "Qwen3 8B", "contextWindow": 32768 },
                { "id": "gemma-4-e4b", "name": "Gemma 4 E4B", "contextWindow": 131072 },
            ],
            "makeDefault": case.make_default,
            "defaultModel": "qwen3-8b-q4_k_m",
        });
        let planned = plan(case.adapter, &env, &dir.join("app-config"), "use-nekko", &request).expect("plans");
        let mut shown: Value = planned.to_json();
        // The scratch folder is not what a person would see.
        shown["file"] = json!(format!("C:\\Users\\you\\{}", case.file.replace('/', "\\")));
        out.insert(case.id.to_string(), shown);
    }
    let _ = std::fs::remove_dir_all(&dir);
    println!("{}", serde_json::to_string_pretty(&Value::Object(out)).unwrap());
}
