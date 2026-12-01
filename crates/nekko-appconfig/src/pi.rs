//! Pi's adapter. Its models file is `~/.pi/agent/models.json` (`PI_CODING_AGENT_DIR`
//! moves the folder): `providers.<id> = { baseUrl, api: "openai-completions",
//! apiKey, models: [{ id }] }` (docs: the coding-agent package's docs/models.md,
//! read 2026-12-01). A key is a literal, `$NAME`, or `!command`, so a literal
//! key that starts with `$` or `!` is refused instead of being misread.
//!
//! Which model Pi starts with is `defaultProvider` and `defaultModel` in a
//! different file, `settings.json`. This adapter leaves that file alone: the
//! models appear in Pi's `/model` list.

use crate::common::{PROVIDER_ID, ServerRequest, at};
use crate::{Adapter, Edit, Env, Proposal, Restore};
use serde_json::{Value, json};
use std::path::PathBuf;

pub struct Pi;

fn p(leaf: &'static str) -> [&'static str; 3] {
    ["providers", PROVIDER_ID, leaf]
}

impl Adapter for Pi {
    fn id(&self) -> &'static str {
        "pi"
    }

    fn label(&self) -> &'static str {
        "Pi"
    }

    fn actions(&self) -> &'static [&'static str] {
        &["use-nekko"]
    }

    fn config_path(&self, env: &Env) -> PathBuf {
        let dir = env.var("PI_CODING_AGENT_DIR").map_or_else(|| env.home.join(".pi").join("agent"), |d| env.expand(&d));
        dir.join("models.json")
    }

    fn propose(&self, action: &str, request: &Value, _current: &Value) -> Result<Proposal, String> {
        if action != "use-nekko" {
            return Err(format!("Pi has no action called {action}."));
        }
        let req = ServerRequest::parse("Pi", request)?;
        if req.api_key.as_deref().is_some_and(|k| k.starts_with(['$', '!'])) {
            return Err("The Model Server's key starts with $ or !, which Pi would read as an environment variable or a command. Nothing was written.".into());
        }
        let models: Vec<Value> = req.models.iter().map(|m| json!({ "id": m.id })).collect();
        let edits = vec![
            Edit::set(&p("baseUrl"), json!(req.base_url), Restore::Always),
            Edit::set(&p("api"), json!("openai-completions"), Restore::Always),
            // Pi wants some apiKey for a provider with models; a server with no key ignores it.
            Edit::set(&p("apiKey"), json!(req.api_key.as_deref().unwrap_or("nekko")), Restore::Always),
            Edit::set(&p("models"), Value::Array(models), Restore::Always),
        ];
        let summary = vec![
            format!(
                "Add or update the \"{PROVIDER_ID}\" provider (providers.{PROVIDER_ID}) pointing at {} with {}.",
                req.base_url,
                req.count_words()
            ),
            match req.api_key {
                Some(_) => "It uses the Model Server's API key.".into(),
                None => "The Model Server has no key, so the key is a placeholder.".into(),
            },
            "Pick the model with /model in Pi; its default model is set elsewhere and is left alone. Nothing else in the file changes.".into(),
        ];
        Ok(Proposal { edits, secrets: req.secrets(), summary })
    }

    fn facts(&self, current: &Value) -> Value {
        json!({ "providerPresent": at(current, &["providers", PROVIDER_ID]).is_some() })
    }
}
