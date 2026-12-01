//! Hermes Agent's adapter. Its config is `~/.hermes/config.yaml` (`HERMES_HOME`
//! moves the folder; native Windows keeps it in `%LOCALAPPDATA%\hermes`). The
//! model it uses is the `model:` block, and a custom OpenAI-compatible endpoint
//! is `provider: custom` with `default` (the model id), `base_url` and `api_key`
//! (docs: hermes-agent.nousresearch.com/docs/integrations/providers and
//! /user-guide/configuration, read 2026-12-01).
//!
//! There is no separate list of providers to add to: the `model:` block is
//! what Hermes answers with, so this changes it, and Undo puts back the keys it
//! held. A key Hermes would rather keep in `~/.hermes/.env` is written to
//! `config.yaml` instead, which its docs allow (`api_key`).

use crate::common::{ServerRequest, at};
use crate::{Adapter, Document, Edit, Env, Proposal, Restore, yaml};
use serde_json::{Map, Value, json};
use std::path::PathBuf;

pub struct Hermes;

impl Adapter for Hermes {
    fn id(&self) -> &'static str {
        "hermes"
    }

    fn label(&self) -> &'static str {
        "Hermes Agent"
    }

    fn actions(&self) -> &'static [&'static str] {
        &["use-nekko"]
    }

    fn config_path(&self, env: &Env) -> PathBuf {
        if let Some(home) = env.var("HERMES_HOME") {
            return env.expand(&home).join("config.yaml");
        }
        match env.var("LOCALAPPDATA").filter(|_| cfg!(windows)) {
            Some(local) => PathBuf::from(local).join("hermes").join("config.yaml"),
            None => env.home.join(".hermes").join("config.yaml"),
        }
    }

    fn empty(&self) -> &'static str {
        ""
    }

    fn parse(&self, text: &str) -> Result<Box<dyn Document>, String> {
        Ok(Box::new(yaml::Doc::parse(text)?))
    }

    fn propose(&self, action: &str, request: &Value, current: &Value) -> Result<Proposal, String> {
        if action != "use-nekko" {
            return Err(format!("Hermes Agent has no action called {action}."));
        }
        let req = ServerRequest::parse("Hermes", request)?;
        let id = req.default_id().to_string();
        let mut summary = vec![format!("Make Hermes answer with {id} from Nekko's Model Server ({}).", req.base_url)];
        let mut edits = Vec::new();
        match at(current, &["model"]) {
            // The old one-line form, `model: some-model`.
            Some(Value::String(old)) => {
                let mut block = Map::new();
                block.insert("default".into(), json!(id));
                block.insert("provider".into(), json!("custom"));
                block.insert("base_url".into(), json!(req.base_url));
                if let Some(k) = &req.api_key {
                    block.insert("api_key".into(), json!(k));
                }
                edits.push(Edit::set(&["model"], Value::Object(block), Restore::IfUnchanged));
                summary.push(format!("The model setting was one line ({old}); it becomes a block."));
            }
            Some(Value::Object(m)) => {
                // `model:` is accepted in place of `default:` for the model id.
                let id_key = if m.contains_key("model") && !m.contains_key("default") { "model" } else { "default" };
                edits.push(Edit::set(&["model", id_key], json!(id), Restore::Always));
                edits.push(Edit::set(&["model", "provider"], json!("custom"), Restore::Always));
                edits.push(Edit::set(&["model", "base_url"], json!(req.base_url), Restore::Always));
                match &req.api_key {
                    Some(k) => edits.push(Edit::set(&["model", "api_key"], json!(k), Restore::Always)),
                    None => edits.push(Edit::remove(&["model", "api_key"], Restore::Always)),
                }
                if let Some(was) = m.get(id_key).and_then(Value::as_str) {
                    summary.push(format!("It was {was}."));
                }
            }
            _ => {
                edits.push(Edit::set(&["model", "default"], json!(id), Restore::Always));
                edits.push(Edit::set(&["model", "provider"], json!("custom"), Restore::Always));
                edits.push(Edit::set(&["model", "base_url"], json!(req.base_url), Restore::Always));
                if let Some(k) = &req.api_key {
                    edits.push(Edit::set(&["model", "api_key"], json!(k), Restore::Always));
                }
            }
        }
        summary.push(match req.api_key {
            Some(_) => "It uses the Model Server's API key.".into(),
            None => "The Model Server has no key, so none is written.".into(),
        });
        summary.push("Undo puts the model setting back as it was. Nothing else in the file changes.".into());
        Ok(Proposal { edits, secrets: req.secrets(), summary })
    }

    fn facts(&self, current: &Value) -> Value {
        json!({ "providerPresent": at(current, &["model", "provider"]).and_then(Value::as_str) == Some("custom") })
    }
}
