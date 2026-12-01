//! What every app's `use-nekko` action takes: the Model Server's address, its
//! key when it has one, and the chat models it lists. The daemon builds this
//! (`app_config.rs`), each adapter turns it into its own app's keys.

use serde_json::Value;

pub const PROVIDER_ID: &str = "nekko";

/// One model the Model Server lists.
#[derive(Debug, Clone, PartialEq)]
pub struct Model {
    pub id: String,
    pub name: String,
    pub context_window: Option<u64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ServerRequest {
    /// The OpenAI-compatible address, `http://127.0.0.1:11500/v1`.
    pub base_url: String,
    pub api_key: Option<String>,
    pub models: Vec<Model>,
    pub make_default: bool,
    default_model: Option<String>,
}

impl ServerRequest {
    /// `request`: `{ baseUrl, apiKey?, models: [{ id, name?, contextWindow? }], makeDefault?, defaultModel? }`.
    /// `label` names the app in the refusals.
    pub fn parse(label: &str, request: &Value) -> Result<ServerRequest, String> {
        let base_url = request
            .get("baseUrl")
            .and_then(Value::as_str)
            .map(|u| u.trim().trim_end_matches('/').to_string())
            .filter(|u| !u.is_empty())
            .ok_or_else(|| format!("Nekko's Model Server has no address to give {label}."))?;
        let models: Vec<Model> = request
            .get("models")
            .and_then(Value::as_array)
            .map(|rows| {
                rows.iter()
                    .filter_map(|row| {
                        let id = row.get("id").and_then(Value::as_str).filter(|i| !i.is_empty())?;
                        let name = row.get("name").and_then(Value::as_str).filter(|n| !n.is_empty()).unwrap_or(id);
                        Some(Model {
                            id: id.to_string(),
                            name: name.to_string(),
                            context_window: row.get("contextWindow").and_then(Value::as_u64).filter(|w| *w > 0),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        if models.is_empty() {
            return Err(format!(
                "Nekko's Model Server lists no models yet, so {label} would have nothing to use. Add or load a model first."
            ));
        }
        Ok(ServerRequest {
            base_url,
            api_key: request
                .get("apiKey")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|k| !k.is_empty())
                .map(str::to_string),
            models,
            make_default: request.get("makeDefault").and_then(Value::as_bool) == Some(true),
            default_model: request.get("defaultModel").and_then(Value::as_str).map(str::to_string),
        })
    }

    /// The model to make the app's default: the one asked for, else the first.
    pub fn default_id(&self) -> &str {
        self.default_model
            .as_deref()
            .and_then(|want| self.models.iter().find(|m| m.id == want))
            .unwrap_or(&self.models[0])
            .id
            .as_str()
    }

    pub fn secrets(&self) -> Vec<String> {
        self.api_key.iter().cloned().collect()
    }

    pub fn count_words(&self) -> String {
        format!("{} model{}", self.models.len(), if self.models.len() == 1 { "" } else { "s" })
    }
}

/// `at(current, ["a", "b"])`: a value inside the current config.
pub fn at<'a>(current: &'a Value, path: &[&str]) -> Option<&'a Value> {
    path.iter().try_fold(current, |v, k| v.get(*k))
}
