//! The agent-app provider (`acp-agent`): another agent app (OpenCode, Hermes,
//! Qwen Code, ...) runs these chats over ACP (nekkod drives it through
//! `nekko-acp`), so this provider has no wire. It lists one model, the app
//! itself, and refuses a direct chat: Nekko never calls a model with
//! credentials that belong to the app.

use crate::stream::{ChunkStream, Stop, spawn};
use crate::types::{ChatRequest, ModelInfo, ProviderConfig, ProviderError, TestResult};

/// The model id every agent-app chat uses unless the app offers its own.
pub const DEFAULT_MODEL: &str = "default";

/// What a direct chat on this provider answers.
pub const NOT_A_MODEL_API: &str = "Agent app chats run in the app you installed, not through a model API.";

#[derive(Clone)]
pub struct AcpAgentProvider {
    config: ProviderConfig,
}

impl AcpAgentProvider {
    pub fn new(config: ProviderConfig) -> Self {
        Self { config }
    }

    pub fn config(&self) -> &ProviderConfig {
        &self.config
    }

    /// One model, named for the app (the provider's label).
    pub async fn list_models(&self) -> Result<Vec<ModelInfo>, ProviderError> {
        let name = if self.config.label.trim().is_empty() { "Agent app" } else { self.config.label.trim() };
        Ok(vec![ModelInfo {
            id: DEFAULT_MODEL.into(),
            provider_id: self.config.id.clone(),
            name: name.into(),
            ..Default::default()
        }])
    }

    pub fn chat(&self, req: ChatRequest) -> ChunkStream {
        spawn(req.signal, |_sink| async { Err(Stop::Failed(ProviderError::new(NOT_A_MODEL_API))) })
    }

    /// Whether the app is installed is nekkod's check (`acp:apps`); there is
    /// no endpoint to test here.
    pub async fn test(&self) -> TestResult {
        TestResult::ok("This app runs in your installed copy, over ACP.")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn provider() -> AcpAgentProvider {
        AcpAgentProvider::new(
            serde_json::from_value(json!({
                "id": "oc", "kind": "acp-agent", "label": "OpenCode", "baseUrl": "", "enabled": true,
                "acpAgent": { "appId": "opencode" }
            }))
            .unwrap(),
        )
    }

    #[tokio::test]
    async fn offers_the_app_as_its_one_model() {
        let models = provider().list_models().await.unwrap();
        assert_eq!(models.len(), 1);
        assert_eq!((models[0].id.as_str(), models[0].name.as_str()), ("default", "OpenCode"));
        assert_eq!(models[0].provider_id, "oc");
    }
}
