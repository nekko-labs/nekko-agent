//! Qwen Code's adapter. Its config is `~/.qwen/settings.json`. Custom models
//! are `modelProviders.<authType>`, a bare array (a wrapped object is skipped
//! silently) of `{ id, name, description, envKey, baseUrl }`; the key is never
//! in the entry but in the variable `envKey` names, which the settings'
//! `env` block can hold. `security.auth.selectedType` and `model.name` choose
//! the default (docs: github.com/QwenLM/qwen-code docs/users/configuration/model-providers.md,
//! read 2026-12-01).
//!
//! Nekko's entries are the ones whose `description` is the marker below and
//! whose `baseUrl` is the Model Server's; others stay. The key goes in this
//! file's own `env.NEKKO_API_KEY`, or a placeholder when the Model Server has none.

use crate::common::{PROVIDER_ID, ServerRequest, at};
use crate::{Adapter, Edit, Env, Proposal, Restore};
use serde_json::{Value, json};
use std::path::PathBuf;

pub struct Qwen;

const MARKER: &str = "Added by Nekko Agent";
const ENV_KEY: &str = "NEKKO_API_KEY";

fn is_ours(entry: &Value, base_url: &str) -> bool {
    entry.get("description").and_then(Value::as_str) == Some(MARKER)
        && entry.get("baseUrl").and_then(Value::as_str) == Some(base_url)
}

impl Adapter for Qwen {
    fn id(&self) -> &'static str {
        "qwen-code"
    }

    fn label(&self) -> &'static str {
        "Qwen Code"
    }

    fn actions(&self) -> &'static [&'static str] {
        &["use-nekko"]
    }

    fn config_path(&self, env: &Env) -> PathBuf {
        env.home.join(".qwen").join("settings.json")
    }

    fn propose(&self, action: &str, request: &Value, current: &Value) -> Result<Proposal, String> {
        if action != "use-nekko" {
            return Err(format!("Qwen Code has no action called {action}."));
        }
        let req = ServerRequest::parse("Qwen Code", request)?;
        let existing = match at(current, &["modelProviders", "openai"]) {
            None | Some(Value::Null) => Vec::new(),
            Some(Value::Array(a)) => a.clone(),
            Some(_) => return Err("Qwen Code's modelProviders.openai is not a list, so Nekko left it alone.".into()),
        };
        let ours: Vec<Value> = req
            .models
            .iter()
            .map(|m| json!({ "id": m.id, "name": format!("Nekko: {}", m.name), "description": MARKER, "envKey": ENV_KEY, "baseUrl": req.base_url }))
            .collect();
        let mut merged = Vec::new();
        let mut placed = false;
        for entry in existing {
            if is_ours(&entry, &req.base_url) {
                if !placed {
                    merged.extend(ours.clone());
                    placed = true;
                }
            } else {
                merged.push(entry);
            }
        }
        if !placed {
            merged.extend(ours);
        }
        let key = req.api_key.clone().unwrap_or_else(|| "nekko".to_string());
        let mut edits = vec![
            Edit::set(&["modelProviders", "openai"], Value::Array(merged), Restore::IfUnchanged),
            Edit::set(&["env", ENV_KEY], json!(key), Restore::Always),
        ];
        let mut summary = vec![
            format!("Add {} to Qwen Code's modelProviders.openai, pointing at {}.", req.count_words(), req.base_url),
            match req.api_key {
                Some(_) => format!("The Model Server's API key goes in the settings' own env block as {ENV_KEY}."),
                None => format!("The Model Server has no key, so {ENV_KEY} is a placeholder."),
            },
        ];
        if req.make_default {
            let id = req.default_id();
            let was = at(current, &["model", "name"]).and_then(Value::as_str);
            edits.push(Edit::set(&["security", "auth", "selectedType"], json!("openai"), Restore::IfUnchanged));
            edits.push(Edit::set(&["model", "name"], json!(id), Restore::IfUnchanged));
            summary.push(match was {
                Some(was) => format!("Make {id} Qwen Code's model (it was {was})."),
                None => format!("Make {id} Qwen Code's model."),
            });
        }
        summary.push("Your own models stay as they are. Nothing else in the file changes.".into());
        Ok(Proposal { edits, secrets: req.secrets(), summary })
    }

    fn facts(&self, current: &Value) -> Value {
        let any = at(current, &["modelProviders", "openai"])
            .and_then(Value::as_array)
            .is_some_and(|a| a.iter().any(|e| e.get("description").and_then(Value::as_str) == Some(MARKER)));
        json!({ "providerPresent": any, "provider": PROVIDER_ID })
    }
}
