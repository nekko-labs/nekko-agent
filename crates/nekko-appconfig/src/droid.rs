//! Droid's adapter. Its config is `~/.factory/settings.json`. Custom models
//! are the `customModels` array: `{ model, displayName, baseUrl, apiKey,
//! provider: "generic-chat-completion-api" }` per model; `apiKey` is optional
//! (docs: docs.factory.com/cli/configuration/byok, read 2026-12-01).
//!
//! Droid's docs do not say how a custom model becomes the default, so none is
//! made: the models appear in its model picker. Nekko's entries are the ones
//! whose `displayName` starts with `Nekko: ` and whose `baseUrl` is the Model
//! Server's; every other entry stays where it is.

use crate::common::{PROVIDER_ID, ServerRequest, at};
use crate::{Adapter, Edit, Env, Proposal, Restore};
use serde_json::{Value, json};
use std::path::PathBuf;

pub struct Droid;

const PREFIX: &str = "Nekko: ";

fn is_ours(entry: &Value, base_url: &str) -> bool {
    entry.get("displayName").and_then(Value::as_str).is_some_and(|n| n.starts_with(PREFIX))
        && entry.get("baseUrl").and_then(Value::as_str) == Some(base_url)
}

impl Adapter for Droid {
    fn id(&self) -> &'static str {
        "droid"
    }

    fn label(&self) -> &'static str {
        "Droid"
    }

    fn actions(&self) -> &'static [&'static str] {
        &["use-nekko"]
    }

    fn config_path(&self, env: &Env) -> PathBuf {
        env.home.join(".factory").join("settings.json")
    }

    fn propose(&self, action: &str, request: &Value, current: &Value) -> Result<Proposal, String> {
        if action != "use-nekko" {
            return Err(format!("Droid has no action called {action}."));
        }
        let req = ServerRequest::parse("Droid", request)?;
        let existing = match at(current, &["customModels"]) {
            None | Some(Value::Null) => Vec::new(),
            Some(Value::Array(a)) => a.clone(),
            Some(_) => return Err("Droid's customModels is not a list, so Nekko left it alone.".into()),
        };
        let ours: Vec<Value> = req
            .models
            .iter()
            .map(|m| {
                let mut entry = json!({
                    "model": m.id,
                    "displayName": format!("{PREFIX}{}", m.name),
                    "baseUrl": req.base_url,
                    "provider": "generic-chat-completion-api",
                });
                if let Some(k) = &req.api_key {
                    entry["apiKey"] = json!(k);
                }
                entry
            })
            .collect();
        // Ours replace the old ones where the first of them was; the others keep their places.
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
        let summary = vec![
            format!(
                "Add {} to Droid's customModels, named \"{PREFIX}<model>\", pointing at {}. They appear in Droid's model picker.",
                req.count_words(),
                req.base_url
            ),
            match req.api_key {
                Some(_) => "They use the Model Server's API key.".into(),
                None => "The Model Server has no key, so none is written.".into(),
            },
            "Your own custom models stay as they are, and no default model is changed. Nothing else in the file changes.".into(),
        ];
        Ok(Proposal {
            edits: vec![Edit::set(&["customModels"], Value::Array(merged), Restore::IfUnchanged)],
            secrets: req.secrets(),
            summary,
        })
    }

    fn facts(&self, current: &Value) -> Value {
        let any = at(current, &["customModels"]).and_then(Value::as_array).is_some_and(|a| {
            a.iter().any(|e| e.get("displayName").and_then(Value::as_str).is_some_and(|n| n.starts_with(PREFIX)))
        });
        json!({ "providerPresent": any, "provider": PROVIDER_ID })
    }
}
