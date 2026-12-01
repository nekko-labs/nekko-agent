//! Codex CLI's adapter. Its config is `~/.codex/config.toml` (`CODEX_HOME`
//! moves the folder), TOML. A custom provider is `[model_providers.<id>]` with
//! `name`, `base_url` (with `/v1`) and `wire_api = "responses"`, the only wire
//! API Codex still takes; `model_provider` and `model` at the top pick it
//! (docs: learn.chatgpt.com/docs/config-file/config-advanced and config-reference,
//! read 2026-12-01).
//!
//! The key: Codex reads a provider's key from the environment variable named
//! by `env_key`, or from `experimental_bearer_token`, which its docs call
//! discouraged. Nekko writes the token into this one file when the Model Server
//! has a key, because a terminal Nekko did not start would not hold the variable,
//! and says so in the dialog. With no key it writes neither.

use crate::common::{PROVIDER_ID, ServerRequest, at};
use crate::{Adapter, Document, Edit, Env, Proposal, Restore, toml};
use serde_json::{Value, json};
use std::path::PathBuf;

pub struct Codex;

fn p(leaf: &'static str) -> [&'static str; 3] {
    ["model_providers", PROVIDER_ID, leaf]
}

impl Adapter for Codex {
    fn id(&self) -> &'static str {
        "codex"
    }

    fn label(&self) -> &'static str {
        "Codex CLI"
    }

    fn actions(&self) -> &'static [&'static str] {
        &["use-nekko"]
    }

    fn config_path(&self, env: &Env) -> PathBuf {
        let home = env.var("CODEX_HOME").map_or_else(|| env.home.join(".codex"), |h| env.expand(&h));
        home.join("config.toml")
    }

    fn empty(&self) -> &'static str {
        ""
    }

    fn parse(&self, text: &str) -> Result<Box<dyn Document>, String> {
        Ok(Box::new(toml::Doc::parse(text)?))
    }

    fn propose(&self, action: &str, request: &Value, current: &Value) -> Result<Proposal, String> {
        if action != "use-nekko" {
            return Err(format!("Codex CLI has no action called {action}."));
        }
        let req = ServerRequest::parse("Codex", request)?;
        let mut edits = vec![
            Edit::set(&p("name"), json!("Nekko"), Restore::Always),
            Edit::set(&p("base_url"), json!(req.base_url), Restore::Always),
            Edit::set(&p("wire_api"), json!("responses"), Restore::Always),
        ];
        let mut summary = vec![format!(
            "Add or update the \"{PROVIDER_ID}\" provider ([model_providers.{PROVIDER_ID}]) pointing at {} with the Responses API.",
            req.base_url
        )];
        match &req.api_key {
            Some(k) => {
                edits.push(Edit::set(&p("experimental_bearer_token"), json!(k), Restore::Always));
                edits.push(Edit::remove(&p("env_key"), Restore::Always));
                summary.push(
                    "It uses the Model Server's key as the provider's bearer token. Codex calls that option experimental and prefers an environment variable, but a terminal Nekko did not start would not have one."
                        .into(),
                );
            }
            None => {
                edits.push(Edit::remove(&p("experimental_bearer_token"), Restore::Always));
                edits.push(Edit::remove(&p("env_key"), Restore::Always));
                summary.push("The Model Server has no key, so none is written.".into());
            }
        }
        if req.make_default {
            let id = req.default_id();
            let was = at(current, &["model"]).and_then(Value::as_str);
            edits.push(Edit::set(&["model_provider"], json!(PROVIDER_ID), Restore::IfUnchanged));
            edits.push(Edit::set(&["model"], json!(id), Restore::IfUnchanged));
            summary.push(match was {
                Some(was) => format!("Make {id} on Nekko Codex's default model (it was {was})."),
                None => format!("Make {id} on Nekko Codex's default model."),
            });
        } else {
            summary.push(format!("Run it with `codex -c model_provider={PROVIDER_ID}`, or turn on the default below."));
        }
        summary.push("Nothing else in the file changes.".into());
        Ok(Proposal { edits, secrets: req.secrets(), summary })
    }

    fn facts(&self, current: &Value) -> Value {
        json!({ "providerPresent": at(current, &["model_providers", PROVIDER_ID]).is_some() })
    }
}
