//! Prints the plans the visual-evidence fixture shows (`apps/desktop/scripts/openclaw-connect-fixture.tsx`),
//! made by the real writer over a scratch config, so the pictures show real diffs:
//!
//! ```text
//! cargo run -q -p nekko-appconfig --example fixture_plans > apps/desktop/scripts/openclaw-connect-plans.json
//! ```
//!
//! Touches only a temporary folder.

use nekko_appconfig::{Env, apply, openclaw::OpenClaw, plan};
use serde_json::json;

const CONFIG: &str = r#"{
  // My OpenClaw setup
  agents: {
    defaults: {
      model: { primary: "anthropic/claude-sonnet-4-5" },
    },
  },
  models: {
    mode: "merge",
    providers: {
      moonshot: { baseUrl: "https://api.moonshot.ai/v1", apiKey: "${MOONSHOT_API_KEY}" },
    },
  },
  gateway: {
    port: 18789,
    auth: { mode: "token" },
  },
}
"#;

fn main() {
    let dir = std::env::temp_dir().join(format!("nekko-fixture-plans-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let home = dir.join("home");
    let config = home.join(".openclaw").join("openclaw.json");
    std::fs::create_dir_all(config.parent().unwrap()).unwrap();
    let journals = dir.join("app-config");
    let env = Env::with(&home, &[]);
    let request = |key: Option<&str>, make_default: bool| {
        let mut r = json!({
            "baseUrl": "http://127.0.0.1:11500/v1",
            "models": [
                { "id": "qwen3-8b-q4_k_m", "name": "Qwen3 8B", "contextWindow": 32768 },
                { "id": "gemma-4-e4b", "name": "Gemma 4 E4B", "contextWindow": 131072, "vision": true },
            ],
            "makeDefault": make_default,
            "defaultModel": "qwen3-8b-q4_k_m",
        });
        if let Some(k) = key {
            r["apiKey"] = json!(k);
        }
        r
    };
    let mut out = serde_json::Map::new();

    std::fs::write(&config, CONFIG).unwrap();
    let key = Some("nekko-sk-7f3a9c1e5d2b4a68");
    out.insert(
        "useNekko".into(),
        plan(&OpenClaw, &env, &journals, "use-nekko", &request(key, true)).unwrap().to_json(),
    );
    out.insert(
        "useNekkoKeepDefault".into(),
        plan(&OpenClaw, &env, &journals, "use-nekko", &request(key, false)).unwrap().to_json(),
    );
    out.insert(
        "useNekkoNoKey".into(),
        plan(&OpenClaw, &env, &journals, "use-nekko", &request(None, false)).unwrap().to_json(),
    );
    apply(&OpenClaw, &env, &journals, "use-nekko", &request(key, true), None).unwrap();
    out.insert(
        "undoUseNekko".into(),
        plan(&OpenClaw, &env, &journals, "undo:use-nekko", &json!({})).unwrap().to_json(),
    );

    std::fs::write(&config, CONFIG).unwrap();
    out.insert(
        "enableGateway".into(),
        plan(&OpenClaw, &env, &journals, "enable-gateway", &json!({})).unwrap().to_json(),
    );
    apply(&OpenClaw, &env, &journals, "enable-gateway", &json!({}), None).unwrap();
    out.insert(
        "undoEnableGateway".into(),
        plan(&OpenClaw, &env, &journals, "undo:enable-gateway", &json!({})).unwrap().to_json(),
    );

    // The file shown to the person is the scratch one; name a plain home folder instead.
    let json = serde_json::to_string_pretty(&out).unwrap();
    let scratch = serde_json::to_string(&home.to_string_lossy()).unwrap();
    let scratch = &scratch[1..scratch.len() - 1];
    let text = json.replace(scratch, "C:\\\\Users\\\\you");
    println!("{text}");
    let _ = std::fs::remove_dir_all(&dir);
}
