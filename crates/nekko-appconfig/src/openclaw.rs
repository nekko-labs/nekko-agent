//! OpenClaw's adapter (#3774). Its config is `openclaw.json`, JSON5, with a
//! custom provider under `models.providers.<id>` and the default model under
//! `agents.defaults.model.primary` (docs: concepts/model-providers/custom-providers).
//!
//! Two actions:
//! - `use-nekko`: add or update the `nekko` provider so OpenClaw answers with
//!   the Model Server's models, and optionally make one of them the default.
//! - `enable-gateway`: turn on the gateway's `/v1/chat/completions` endpoint,
//!   which Nekko's "OpenClaw gateway" provider needs.

use crate::{Adapter, Edit, Env, Proposal, Restore};
use serde_json::{Map, Value, json};
use std::path::PathBuf;

pub const PROVIDER_ID: &str = "nekko";
pub const GATEWAY_PORT: u16 = 18789;

pub struct OpenClaw;

impl Adapter for OpenClaw {
    fn id(&self) -> &'static str {
        "openclaw"
    }

    fn label(&self) -> &'static str {
        "OpenClaw"
    }

    fn actions(&self) -> &'static [&'static str] {
        &["use-nekko", "enable-gateway"]
    }

    /// OpenClaw's own order (docs: help/environment): `OPENCLAW_CONFIG_PATH`,
    /// then `OPENCLAW_STATE_DIR`, then the profile's folder, then `~/.openclaw`
    /// under `OPENCLAW_HOME` when that is set.
    fn config_path(&self, env: &Env) -> PathBuf {
        if let Some(p) = env.var("OPENCLAW_CONFIG_PATH") {
            return env.expand(&p);
        }
        if let Some(d) = env.var("OPENCLAW_STATE_DIR") {
            return env.expand(&d).join("openclaw.json");
        }
        let home = env.var("OPENCLAW_HOME").map_or_else(|| env.home.clone(), |h| env.expand(&h));
        match env.var("OPENCLAW_PROFILE").filter(|p| p != "default") {
            Some(profile) => home.join(format!(".openclaw-{profile}")).join("openclaw.json"),
            None => home.join(".openclaw").join("openclaw.json"),
        }
    }

    fn propose(&self, action: &str, request: &Value, current: &Value) -> Result<Proposal, String> {
        match action {
            "use-nekko" => use_nekko(request, current),
            "enable-gateway" => Ok(Proposal {
                edits: vec![Edit::set(
                    &["gateway", "http", "endpoints", "chatCompletions", "enabled"],
                    json!(true),
                    Restore::IfUnchanged,
                )],
                secrets: Vec::new(),
                summary: vec![
                    "Turn on the gateway's OpenAI-compatible chat endpoint (gateway.http.endpoints.chatCompletions.enabled).".into(),
                    "Restart the OpenClaw gateway afterwards for it to take effect.".into(),
                ],
            }),
            other => Err(format!("OpenClaw has no action called {other}.")),
        }
    }

    /// What the UI needs to set up the gateway provider. The gateway's token is never read.
    fn facts(&self, current: &Value) -> Value {
        let at = |path: &[&str]| path.iter().try_fold(current, |v, k| v.get(*k));
        let primary = match at(&["agents", "defaults", "model"]) {
            Some(Value::String(s)) => Some(s.clone()),
            Some(Value::Object(m)) => m.get("primary").and_then(Value::as_str).map(str::to_string),
            _ => None,
        };
        json!({
            "providerPresent": at(&["models", "providers", PROVIDER_ID]).is_some(),
            "providerBaseUrl": at(&["models", "providers", PROVIDER_ID, "baseUrl"]),
            "defaultModel": primary,
            "gatewayPort": at(&["gateway", "port"]).and_then(Value::as_u64).unwrap_or(GATEWAY_PORT as u64),
            "chatCompletionsEnabled": at(&["gateway", "http", "endpoints", "chatCompletions", "enabled"])
                .and_then(Value::as_bool).unwrap_or(false),
            "gatewayAuthMode": at(&["gateway", "auth", "mode"]).and_then(Value::as_str),
        })
    }
}

/// `request`: `{ baseUrl, apiKey?, models: [{ id, name?, contextWindow?, vision? }], makeDefault?, defaultModel? }`.
fn use_nekko(request: &Value, current: &Value) -> Result<Proposal, String> {
    let base_url = request.get("baseUrl").and_then(Value::as_str).filter(|u| !u.trim().is_empty());
    let Some(base_url) = base_url else { return Err("Nekko's Model Server has no address to give OpenClaw.".into()) };
    let models: Vec<Value> = request
        .get("models")
        .and_then(Value::as_array)
        .map(|rows| rows.iter().filter_map(model_entry).collect())
        .unwrap_or_default();
    if models.is_empty() {
        return Err("Nekko's Model Server lists no models yet, so OpenClaw would have nothing to use. Add or load a model first.".into());
    }
    let key = request.get("apiKey").and_then(Value::as_str).map(str::trim).filter(|k| !k.is_empty());
    fn p(leaf: &'static str) -> [&'static str; 4] {
        ["models", "providers", PROVIDER_ID, leaf]
    }

    let mut edits = vec![
        Edit::set(&p("baseUrl"), json!(base_url), Restore::Always),
        Edit::set(&p("api"), json!("openai-completions"), Restore::Always),
    ];
    // A key, or the explicit no-auth setting: never both.
    match key {
        Some(k) => {
            edits.push(Edit::set(&p("apiKey"), json!(k), Restore::Always));
            edits.push(Edit::remove(&p("auth"), Restore::Always));
        }
        None => {
            edits.push(Edit::set(&p("auth"), json!("none"), Restore::Always));
            edits.push(Edit::remove(&p("apiKey"), Restore::Always));
        }
    }
    edits.push(Edit::set(&p("models"), Value::Array(models.clone()), Restore::Always));

    let mut summary = vec![format!(
        "Add or update the \"{PROVIDER_ID}\" provider (models.providers.{PROVIDER_ID}) pointing at {base_url}, with {} model{}.",
        models.len(),
        if models.len() == 1 { "" } else { "s" }
    )];
    summary.push(match key {
        Some(_) => "It uses the Model Server's API key.".into(),
        None => "The Model Server has no key, so the provider is set to auth: \"none\".".into(),
    });

    if request.get("makeDefault").and_then(Value::as_bool) == Some(true) {
        let wanted = request.get("defaultModel").and_then(Value::as_str);
        let id = models
            .iter()
            .filter_map(|m| m.get("id").and_then(Value::as_str))
            .find(|id| Some(*id) == wanted)
            .or_else(|| models[0].get("id").and_then(Value::as_str))
            .unwrap_or_default();
        let reference = format!("{PROVIDER_ID}/{id}");
        let at = |path: &[&str]| path.iter().try_fold(current, |v, k| v.get(*k));
        // `model` may be a plain "provider/model" string; it becomes an object, which OpenClaw also reads.
        match at(&["agents", "defaults", "model"]) {
            Some(Value::String(old)) => {
                let mut o = Map::new();
                o.insert("primary".into(), json!(reference));
                edits.push(Edit::set(&["agents", "defaults", "model"], Value::Object(o), Restore::IfUnchanged));
                summary.push(format!("Make {reference} OpenClaw's default model (it was {old})."));
            }
            old => {
                edits.push(Edit::set(
                    &["agents", "defaults", "model", "primary"],
                    json!(reference),
                    Restore::IfUnchanged,
                ));
                let was = old.and_then(|m| m.get("primary")).and_then(Value::as_str);
                summary.push(match was {
                    Some(was) => format!("Make {reference} OpenClaw's default model (it was {was})."),
                    None => format!("Make {reference} OpenClaw's default model."),
                });
            }
        }
    }
    summary.push("Nothing else in the file changes.".into());
    Ok(Proposal { edits, secrets: key.map(|k| vec![k.to_string()]).unwrap_or_default(), summary })
}

fn model_entry(row: &Value) -> Option<Value> {
    let id = row.get("id").and_then(Value::as_str).filter(|i| !i.is_empty())?;
    let mut m = Map::new();
    m.insert("id".into(), json!(id));
    m.insert("name".into(), json!(row.get("name").and_then(Value::as_str).filter(|n| !n.is_empty()).unwrap_or(id)));
    if let Some(window) = row.get("contextWindow").and_then(Value::as_u64).filter(|w| *w > 0) {
        m.insert("contextWindow".into(), json!(window));
    }
    if row.get("vision").and_then(Value::as_bool) == Some(true) {
        m.insert("input".into(), json!(["text", "image"]));
    }
    Some(Value::Object(m))
}
