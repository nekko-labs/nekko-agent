//! The Agent apps page's daemon side (#3775): which agent apps are installed,
//! and the environment a terminal gets when an app is opened on Nekko's models.
//!
//! - `agentapps:detect` takes `[{ id, bin }]` from the catalog and answers
//!   `[{ id, installed, path?, version? }]`. It only looks for the binary and
//!   runs `<bin> --version`; it never installs, updates or signs in.
//! - [`terminal_env`] turns the catalog's env templates (`{baseUrl}`,
//!   `{baseUrlRoot}`, `{apiKey}`, `{model}`) into variables for one terminal
//!   (`terminal:create` with `agentEnv`). The Model Server's key goes into that
//!   terminal's environment and nowhere else: not a file, not the renderer.

use crate::app_config::model_server_view;
use crate::routes::Ctx;
use nekko_harness::{SearchEnv, detect_app, valid_bin_name};
use serde_json::{Value, json};

pub const CHANNELS: &[&str] = &["agentapps:detect"];

/// How many apps are probed at once: each probe starts the app's own binary.
const MAX_APPS: usize = 32;

pub async fn route(_ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    match channel {
        "agentapps:detect" => detect(args.first().unwrap_or(&Value::Null)).await,
        other => Err(format!("{other} is not an agent-apps channel")),
    }
}

async fn detect(apps: &Value) -> Result<Value, String> {
    let rows = apps.as_array().ok_or("agentapps:detect takes a list of apps")?;
    let env = SearchEnv::system();
    let mut probes = Vec::new();
    for row in rows.iter().take(MAX_APPS) {
        let id = row.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
        let bin = row.get("bin").and_then(Value::as_str).unwrap_or_default().to_string();
        let env = env.clone();
        probes.push(tokio::spawn(async move {
            let found = if valid_bin_name(&bin) { detect_app(&bin, &env).await } else { None };
            match found {
                Some(d) => json!({
                    "id": id, "installed": true,
                    "path": d.path.to_string_lossy(), "version": d.version,
                }),
                None => json!({ "id": id, "installed": false }),
            }
        }));
    }
    let mut out = Vec::new();
    for probe in probes {
        out.push(probe.await.map_err(|e| e.to_string())?);
    }
    Ok(Value::Array(out))
}

/// What an env template may be filled with.
pub struct EnvValues {
    /// `http://127.0.0.1:11500/v1`
    pub base_url: String,
    pub api_key: String,
    pub model: String,
}

impl EnvValues {
    fn fill(&self, template: &str) -> String {
        template
            .replace("{baseUrlRoot}", self.base_url.trim_end_matches('/').trim_end_matches("/v1"))
            .replace("{baseUrl}", &self.base_url)
            .replace("{apiKey}", &self.api_key)
            .replace("{model}", &self.model)
    }
}

/// A variable name Nekko will set for an agent app: the vendors' own prefixes
/// only, so a request can never set `PATH` or `NODE_OPTIONS`.
fn allowed_var(name: &str) -> bool {
    ["ANTHROPIC_", "COPILOT_"].iter().any(|p| name.starts_with(p))
        && name.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
}

/// `vars` is `{ NAME: template }` from the catalog; the result is `(NAME, value)`.
pub fn expand_env(vars: &Value, values: &EnvValues) -> Result<Vec<(String, String)>, String> {
    let map = vars.as_object().ok_or("The environment to set must be an object.")?;
    let mut out = Vec::new();
    for (name, template) in map {
        if !allowed_var(name) {
            return Err(format!("Nekko does not set {name} for an agent app."));
        }
        let template = template.as_str().ok_or_else(|| format!("{name} must be text."))?;
        let value = values.fill(template);
        if value.contains(['\n', '\r', '\0']) {
            return Err(format!("{name} would hold more than one line."));
        }
        out.push((name.clone(), value));
    }
    Ok(out)
}

/// The environment for a terminal that opens an agent app on Nekko's models.
/// `wanted` is `{ vars: { NAME: template }, model?: string }`.
pub async fn terminal_env(ctx: &Ctx, wanted: &Value) -> Result<Vec<(String, String)>, String> {
    let view = model_server_view(ctx, &Value::Null).await;
    if view.models == 0 {
        return Err("Nekko's Model Server has no models yet. Download or load a model first.".into());
    }
    let request = &view.request;
    let text = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).map(str::to_string);
    let asked = text(wanted, "model");
    let models: Vec<String> = request
        .get("models")
        .and_then(Value::as_array)
        .map(|m| m.iter().filter_map(|m| text(m, "id")).collect())
        .unwrap_or_default();
    let model = asked.filter(|m| models.contains(m)).or_else(|| models.first().cloned()).unwrap_or_default();
    let values = EnvValues {
        base_url: text(request, "baseUrl").unwrap_or_default(),
        // Apps refuse an empty key, and a server without one accepts any.
        api_key: text(request, "apiKey").unwrap_or_else(|| "nekko-local".to_string()),
        model,
    };
    expand_env(wanted.get("vars").unwrap_or(&Value::Null), &values)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn values() -> EnvValues {
        EnvValues { base_url: "http://127.0.0.1:11500/v1".into(), api_key: "sk-secret".into(), model: "qwen3".into() }
    }

    #[test]
    fn fills_claude_codes_variables_with_the_address_without_v1() {
        let vars = json!({
            "ANTHROPIC_BASE_URL": "{baseUrlRoot}", "ANTHROPIC_AUTH_TOKEN": "{apiKey}", "ANTHROPIC_MODEL": "{model}",
        });
        let mut got = expand_env(&vars, &values()).unwrap();
        got.sort();
        assert_eq!(
            got,
            vec![
                ("ANTHROPIC_AUTH_TOKEN".into(), "sk-secret".into()),
                ("ANTHROPIC_BASE_URL".into(), "http://127.0.0.1:11500".into()),
                ("ANTHROPIC_MODEL".into(), "qwen3".into()),
            ]
        );
    }

    #[test]
    fn fills_copilots_variables_with_v1_and_keeps_plain_values() {
        let vars = json!({
            "COPILOT_PROVIDER_TYPE": "openai", "COPILOT_PROVIDER_BASE_URL": "{baseUrl}",
            "COPILOT_PROVIDER_API_KEY": "{apiKey}", "COPILOT_MODEL": "{model}",
        });
        let got: std::collections::HashMap<_, _> = expand_env(&vars, &values()).unwrap().into_iter().collect();
        assert_eq!(got["COPILOT_PROVIDER_TYPE"], "openai");
        assert_eq!(got["COPILOT_PROVIDER_BASE_URL"], "http://127.0.0.1:11500/v1");
        assert_eq!(got["COPILOT_PROVIDER_API_KEY"], "sk-secret");
        assert_eq!(got["COPILOT_MODEL"], "qwen3");
    }

    #[test]
    fn refuses_a_variable_that_is_not_an_agent_apps_own() {
        for name in ["PATH", "NODE_OPTIONS", "anthropic_base_url", "ANTHROPIC_BASE URL", "XANTHROPIC_"] {
            assert!(expand_env(&json!({ name: "x" }), &values()).is_err(), "{name}");
        }
        assert!(expand_env(&json!(["a"]), &values()).is_err());
        assert!(expand_env(&json!({ "COPILOT_MODEL": 3 }), &values()).is_err());
    }

    #[test]
    fn refuses_a_value_with_a_line_break() {
        let mut v = values();
        v.api_key = "a\nb".into();
        assert!(expand_env(&json!({ "COPILOT_PROVIDER_API_KEY": "{apiKey}" }), &v).is_err());
    }

    #[tokio::test]
    async fn detect_answers_every_row_and_ignores_a_bad_name() {
        let got = detect(&json!([{ "id": "nothing", "bin": "nekko-no-such-app-xyz" }, { "id": "bad", "bin": "../x" }]))
            .await
            .unwrap();
        assert_eq!(got, json!([{ "id": "nothing", "installed": false }, { "id": "bad", "installed": false }]));
        assert!(detect(&json!("x")).await.is_err());
    }
}
