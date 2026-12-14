//! The Agent apps page's daemon side (#3775): which agent apps are installed,
//! and the environment a terminal gets when an app is opened on Nekko's models.
//!
//! - `agentapps:metadata` takes `[{ id, bin }]` from the catalog and answers
//!   `[{ id, installed, path?, version? }]`. It only looks for the binary and
//!   reads metadata. Never execute even a version command here.
//! - [`terminal_env`] turns the catalog's env templates (`{baseUrl}`,
//!   `{baseUrlRoot}`, `{apiKey}`, `{model}`) into variables for one terminal
//!   (`terminal:create` with `agentEnv`). The Model Server's key goes into that
//!   terminal's environment and nowhere else: not a file, not the renderer.

use crate::app_config::model_server_view;
use crate::routes::Ctx;
use nekko_harness::{SearchEnv, detect_app, valid_bin_name};
use serde_json::{Value, json};

pub const CHANNELS: &[&str] = &["agentapps:metadata", "agentapps:detect"];

/// Bound work for older clients that still send the entire catalog.
const MAX_APPS: usize = 32;

pub async fn route(_ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    match channel {
        "agentapps:metadata" | "agentapps:detect" => detect(args.first().unwrap_or(&Value::Null)).await,
        other => Err(format!("{other} is not an agent-apps channel")),
    }
}

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};
use tokio::sync::OnceCell;

type Lookup = Arc<OnceCell<Option<nekko_harness::Detected>>>;
static PENDING: LazyLock<Mutex<HashMap<String, Lookup>>> = LazyLock::new(Mutex::default);

// Cache a snapshot across overlapping requests only. Every subsequent click
// re-resolves PATH, including negative results and replaced Store aliases.
async fn shared_lookup(
    bin: &str,
    read: impl FnOnce() -> Option<nekko_harness::Detected> + Send + 'static,
) -> Result<Option<nekko_harness::Detected>, String> {
    let lookup = {
        let mut cache = PENDING.lock().unwrap_or_else(|e| e.into_inner());
        if cache.len() >= MAX_APPS {
            cache.retain(|_, cell| Arc::strong_count(cell) > 1);
        }
        cache.entry(bin.to_owned()).or_default().clone()
    };
    let result = lookup.get_or_try_init(|| tokio::task::spawn_blocking(read)).await.cloned();
    let mut cache = PENDING.lock().unwrap_or_else(|e| e.into_inner());
    if cache.get(bin).is_some_and(|c| Arc::ptr_eq(c, &lookup)) {
        cache.remove(bin);
    }
    result.map_err(|e| e.to_string())
}

async fn detect(apps: &Value) -> Result<Value, String> {
    let rows = apps.as_array().ok_or("agentapps:metadata takes a list of apps")?;
    let mut out = Vec::new();
    for row in rows.iter().take(MAX_APPS) {
        let id = row["id"].as_str().unwrap_or_default();
        let bin = row["bin"].as_str().unwrap_or_default();
        let found = if valid_bin_name(bin) {
            let name = bin.to_owned();
            shared_lookup(bin, move || detect_app(&name, &SearchEnv::system())).await?
        } else {
            None
        };
        out.push(match found {
            Some(d) => {
                let chat = nekko_acp::app(id).is_some_and(|a| a.bin == bin && (!nekko_acp::uses_adapter(a) || nekko_acp::which("npx").is_some()));
                json!({ "id": id, "installed": true, "path": d.path.to_string_lossy(), "version": d.version, "chat": chat })
            }
            None => json!({ "id": id, "installed": false }),
        });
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
    async fn windows_share_one_check_but_refresh_gets_new_metadata() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        static READS: AtomicUsize = AtomicUsize::new(0);
        let read = || {
            READS.fetch_add(1, Ordering::SeqCst);
            None
        };
        let (a, b) = tokio::join!(shared_lookup("fixture", read), shared_lookup("fixture", read));
        assert_eq!(a.unwrap(), b.unwrap());
        assert_eq!(READS.load(Ordering::SeqCst), 1);
        shared_lookup("fixture", read).await.unwrap();
        assert_eq!(READS.load(Ordering::SeqCst), 2);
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
