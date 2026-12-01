//! OpenCode's adapter. Its config is `~/.config/opencode/opencode.json` (or
//! `.jsonc`; `OPENCODE_CONFIG` names another file), JSON with comments. A custom
//! OpenAI-compatible provider under the V1 schema is
//! `provider.<id> = { npm: "@ai-sdk/openai-compatible", name, options: { baseURL, apiKey },
//! models: { <id>: { name } } }`, and `model: "<provider>/<model>"` picks the default
//! (docs: opencode.ai/v1/docs/providers and /v1/docs/config, read 2026-12-01).
//!
//! OpenCode V2 renamed the key to `providers` and reshaped its entries
//! (opencode.ai/docs/migrate-v1). The docs name no command that tells the
//! versions apart and show two spellings of V2's package for OpenAI-compatible
//! servers, so this adapter writes V1 only and refuses a config that already
//! uses `providers`.

use crate::common::{PROVIDER_ID, ServerRequest, at};
use crate::{Adapter, Edit, Env, Proposal, Restore};
use serde_json::{Map, Value, json};
use std::path::PathBuf;

pub struct OpenCode;

fn p(rest: &[&'static str]) -> Vec<&'static str> {
    let mut path = vec!["provider", PROVIDER_ID];
    path.extend_from_slice(rest);
    path
}

impl Adapter for OpenCode {
    fn id(&self) -> &'static str {
        "opencode"
    }

    fn label(&self) -> &'static str {
        "OpenCode"
    }

    fn actions(&self) -> &'static [&'static str] {
        &["use-nekko"]
    }

    fn config_path(&self, env: &Env) -> PathBuf {
        if let Some(file) = env.var("OPENCODE_CONFIG") {
            return env.expand(&file);
        }
        let dir = env.home.join(".config").join("opencode");
        let json = dir.join("opencode.json");
        let jsonc = dir.join("opencode.jsonc");
        if !json.exists() && jsonc.exists() { jsonc } else { json }
    }

    fn propose(&self, action: &str, request: &Value, current: &Value) -> Result<Proposal, String> {
        if action != "use-nekko" {
            return Err(format!("OpenCode has no action called {action}."));
        }
        if at(current, &["providers"]).is_some() && at(current, &["provider"]).is_none() {
            return Err("This config uses OpenCode V2's \"providers\" key. Nekko only writes OpenCode V1's \"provider\" schema so far, so nothing was written.".into());
        }
        let req = ServerRequest::parse("OpenCode", request)?;
        let mut models = Map::new();
        for m in &req.models {
            models.insert(m.id.clone(), json!({ "name": m.name }));
        }
        let mut edits = vec![
            Edit::set(&p(&["npm"]), json!("@ai-sdk/openai-compatible"), Restore::Always),
            Edit::set(&p(&["name"]), json!("Nekko"), Restore::Always),
            Edit::set(&p(&["options", "baseURL"]), json!(req.base_url), Restore::Always),
        ];
        match &req.api_key {
            Some(k) => edits.push(Edit::set(&p(&["options", "apiKey"]), json!(k), Restore::Always)),
            None => edits.push(Edit::remove(&p(&["options", "apiKey"]), Restore::Always)),
        }
        edits.push(Edit::set(&p(&["models"]), Value::Object(models), Restore::Always));
        let mut summary = vec![format!(
            "Add or update the \"{PROVIDER_ID}\" provider (provider.{PROVIDER_ID}) pointing at {} with {}.",
            req.base_url,
            req.count_words()
        )];
        summary.push(match req.api_key {
            Some(_) => "It uses the Model Server's API key.".into(),
            None => "The Model Server has no key, so none is written.".into(),
        });
        if req.make_default {
            let reference = format!("{PROVIDER_ID}/{}", req.default_id());
            let was = at(current, &["model"]).and_then(Value::as_str);
            edits.push(Edit::set(&["model"], json!(reference), Restore::IfUnchanged));
            summary.push(match was {
                Some(was) => format!("Make {reference} OpenCode's default model (it was {was})."),
                None => format!("Make {reference} OpenCode's default model."),
            });
        }
        summary.push("This is OpenCode V1's config schema. Nothing else in the file changes.".into());
        Ok(Proposal { edits, secrets: req.secrets(), summary })
    }

    fn facts(&self, current: &Value) -> Value {
        json!({ "providerPresent": at(current, &["provider", PROVIDER_ID]).is_some(), "v2": at(current, &["providers"]).is_some() })
    }
}
