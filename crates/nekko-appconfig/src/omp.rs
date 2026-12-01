//! Oh My Pi's adapter. Its models file is `~/.omp/agent/models.yml`
//! (`PI_CODING_AGENT_DIR` moves the folder; an existing `models.yaml` is read
//! too): `providers.<id>` with `baseUrl`, `api: openai-completions`, `apiKey`
//! (or `auth: none`) and a `models` list of `{ id, name?, contextWindow? }`
//! (docs: github.com/can1357/oh-my-pi docs/models.md, read 2026-12-01). An
//! `apiKey` is read as an environment variable's name first, then as the
//! key itself, so a key that is also a set variable's name would be misread;
//! one that starts with `!` runs as a command and is refused.
//!
//! The default model lives in `config.yml` (`modelRoles`), a different file
//! that this leaves alone: the models appear in Oh My Pi's model picker.

use crate::common::{PROVIDER_ID, ServerRequest, at};
use crate::{Adapter, Document, Edit, Env, Proposal, Restore, yaml};
use serde_json::{Map, Value, json};
use std::path::PathBuf;

pub struct OhMyPi;

fn p(leaf: &'static str) -> [&'static str; 3] {
    ["providers", PROVIDER_ID, leaf]
}

impl Adapter for OhMyPi {
    fn id(&self) -> &'static str {
        "oh-my-pi"
    }

    fn label(&self) -> &'static str {
        "Oh My Pi"
    }

    fn actions(&self) -> &'static [&'static str] {
        &["use-nekko"]
    }

    fn config_path(&self, env: &Env) -> PathBuf {
        let dir =
            env.var("PI_CODING_AGENT_DIR").map_or_else(|| env.home.join(".omp").join("agent"), |d| env.expand(&d));
        let yml = dir.join("models.yml");
        let yaml = dir.join("models.yaml");
        if !yml.exists() && yaml.exists() { yaml } else { yml }
    }

    fn empty(&self) -> &'static str {
        ""
    }

    fn parse(&self, text: &str) -> Result<Box<dyn Document>, String> {
        Ok(Box::new(yaml::Doc::parse(text)?))
    }

    fn propose(&self, action: &str, request: &Value, _current: &Value) -> Result<Proposal, String> {
        if action != "use-nekko" {
            return Err(format!("Oh My Pi has no action called {action}."));
        }
        let req = ServerRequest::parse("Oh My Pi", request)?;
        if req.api_key.as_deref().is_some_and(|k| k.starts_with('!')) {
            return Err(
                "The Model Server's key starts with !, which Oh My Pi would run as a command. Nothing was written."
                    .into(),
            );
        }
        let models: Vec<Value> = req
            .models
            .iter()
            .map(|m| {
                let mut o = Map::new();
                o.insert("id".into(), json!(m.id));
                o.insert("name".into(), json!(m.name));
                if let Some(w) = m.context_window {
                    o.insert("contextWindow".into(), json!(w));
                }
                Value::Object(o)
            })
            .collect();
        let mut edits = vec![
            Edit::set(&p("baseUrl"), json!(req.base_url), Restore::Always),
            Edit::set(&p("api"), json!("openai-completions"), Restore::Always),
        ];
        match &req.api_key {
            Some(k) => {
                edits.push(Edit::set(&p("apiKey"), json!(k), Restore::Always));
                edits.push(Edit::remove(&p("auth"), Restore::Always));
            }
            None => {
                edits.push(Edit::set(&p("auth"), json!("none"), Restore::Always));
                edits.push(Edit::remove(&p("apiKey"), Restore::Always));
            }
        }
        edits.push(Edit::set(&p("models"), Value::Array(models), Restore::Always));
        let summary = vec![
            format!(
                "Add or update the \"{PROVIDER_ID}\" provider (providers.{PROVIDER_ID}) pointing at {} with {}.",
                req.base_url,
                req.count_words()
            ),
            match req.api_key {
                Some(_) => "It uses the Model Server's API key.".into(),
                None => "The Model Server has no key, so the provider is set to auth: none.".into(),
            },
            "Pick the model in Oh My Pi's model picker; its default model is set elsewhere and is left alone. Nothing else in the file changes.".into(),
        ];
        Ok(Proposal { edits, secrets: req.secrets(), summary })
    }

    fn facts(&self, current: &Value) -> Value {
        json!({ "providerPresent": at(current, &["providers", PROVIDER_ID]).is_some() })
    }
}
