//! `providerEndpoint` and `offlineProviderAllowed` (shared/models.ts): which
//! providers a turn may call, and which are local servers on this machine.
//! Offline chats and local-only workflows run only on the latter.

use serde_json::Value;

const LOCAL_KINDS: &[&str] = &["llamacpp", "ollama", "lmstudio", "vllm"];

fn kind(provider: &Value) -> &str {
    provider.get("kind").and_then(Value::as_str).unwrap_or("")
}

/// `isLocalProvider(kind)`.
pub fn is_local_kind(kind: &str) -> bool {
    LOCAL_KINDS.contains(&kind)
}

/// `providerEndpoint`: a provider's URL when it is one a turn may call.
pub fn provider_endpoint(provider: &Value) -> Option<url::Url> {
    let kind = kind(provider);
    if !is_local_kind(kind)
        && !["anthropic", "bedrock", "vertex", "foundry", "openai", "openrouter", "chatgpt", "openai-compat"]
            .contains(&kind)
    {
        return None;
    }
    let url = url::Url::parse(provider.get("baseUrl").and_then(Value::as_str)?).ok()?;
    (matches!(url.scheme(), "http" | "https") && url.username().is_empty() && url.password().is_none()).then_some(url)
}

/// `offlineProviderAllowed`: a local kind (or openai-compat) on a loopback address.
pub fn offline_provider_allowed(provider: &Value) -> bool {
    // Loopback here, but the requests go to another machine.
    if provider.get("computerId").is_some_and(|c| !c.is_null()) {
        return false;
    }
    let Some(url) = provider_endpoint(provider) else { return false };
    let kind = kind(provider);
    let host = url.host_str().unwrap_or_default();
    let loop_v4 = host.strip_prefix("127.").is_some_and(|rest| {
        let parts: Vec<&str> = rest.split('.').collect();
        parts.len() == 3 && parts.iter().all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
    });
    (is_local_kind(kind) || kind == "openai-compat") && (host == "localhost" || host == "[::1]" || loop_v4)
}

/// `cloudProviderAllowed`: what a cloud-only chat may run on. A local kind is
/// refused wherever it listens; openai-compat only on a loopback address.
pub fn cloud_provider_allowed(provider: &Value) -> bool {
    !is_local_kind(kind(provider)) && !offline_provider_allowed(provider)
}

/// Whether the model runs on a local runtime rather than a hosted API: a local
/// kind (the Local Model Server is `llamacpp`) wherever it listens, or a
/// connected computer's Model Server (`computerId`, tunnelled through
/// loopback). These read a long prompt slowly, so a turn on one starts in code
/// mode (#4764). A generic OpenAI-compatible server is not counted even on
/// loopback: it may as well be a proxy to a hosted model.
pub fn runs_a_local_model(provider: &Value) -> bool {
    is_local_kind(kind(provider)) || provider.get("computerId").and_then(Value::as_str).is_some_and(|c| !c.is_empty())
}

/// How one turn reaches its tools (`Session.toolApproach`, #4764).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToolApproach {
    /// The chat chose the tool list.
    List,
    /// The chat chose code mode.
    Code,
    /// The chat chose nothing and its model is local: code mode.
    LocalDefault,
    /// The chat chose nothing and its model is hosted: the tool list.
    ListDefault,
}

impl ToolApproach {
    pub fn code(self) -> bool {
        matches!(self, Self::Code | Self::LocalDefault)
    }
}

/// The chat's own `toolApproach` when it set one (`list` or `code`, kept as it
/// is whatever the model), else code mode on a local model and the tool list
/// on a hosted one. Claude Code, agent apps and sandboxes are the caller's to
/// rule out: they never run code mode whatever this says.
pub fn tool_approach(session: &Value, provider: Option<&Value>) -> ToolApproach {
    match session.get("toolApproach").and_then(Value::as_str) {
        Some("code") => ToolApproach::Code,
        Some("list") => ToolApproach::List,
        _ if provider.is_some_and(runs_a_local_model) => ToolApproach::LocalDefault,
        _ => ToolApproach::ListDefault,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_connected_model_server_is_not_local_though_its_address_is() {
        let p =
            json!({ "kind": "openai-compat", "baseUrl": "http://127.0.0.1:5000/gomi/v1", "computerId": "gomi1234" });
        assert!(!offline_provider_allowed(&p), "its requests leave this computer");
        assert!(cloud_provider_allowed(&p));
    }

    #[test]
    fn local_means_a_local_kind_on_loopback() {
        let p = |k: &str, u: &str| json!({ "kind": k, "baseUrl": u });
        assert!(offline_provider_allowed(&p("ollama", "http://127.0.0.1:11434")));
        assert!(offline_provider_allowed(&p("openai-compat", "http://localhost:1234/v1")));
        assert!(offline_provider_allowed(&p("llamacpp", "http://[::1]:8080")));
        assert!(!offline_provider_allowed(&p("anthropic", "https://api.anthropic.com")));
        assert!(!offline_provider_allowed(&p("ollama", "http://10.0.0.2:11434")));
        assert!(!offline_provider_allowed(&p("openai", "http://127.0.0.1:1")));
    }

    #[test]
    fn a_local_model_is_any_model_server_this_chat_reaches() {
        let p = |k: &str, u: &str| json!({ "kind": k, "baseUrl": u });
        // The managed engine, other runtimes, wherever they listen.
        assert!(runs_a_local_model(&p("llamacpp", "http://127.0.0.1:8080/v1")));
        assert!(runs_a_local_model(&p("ollama", "http://10.0.0.2:11434")));
        assert!(runs_a_local_model(&p("lmstudio", "http://localhost:1234/v1")));
        assert!(runs_a_local_model(&p("vllm", "http://gpu-box:8000/v1")));
        // A connected computer's Model Server.
        let tunnelled =
            json!({ "kind": "openai-compat", "baseUrl": "http://127.0.0.1:5000/gomi/v1", "computerId": "gomi1234" });
        assert!(runs_a_local_model(&tunnelled));
        // A compatible server could be a proxy to a hosted model, wherever it listens.
        assert!(!runs_a_local_model(&p("openai-compat", "http://127.0.0.1:1234/v1")));
        assert!(!runs_a_local_model(&p("openai-compat", "https://gateway.example.com/v1")));
        // Hosted APIs and Claude Code are not.
        assert!(!runs_a_local_model(&p("anthropic", "https://api.anthropic.com")));
        assert!(!runs_a_local_model(&p("chatgpt", "https://chatgpt.com/backend-api/codex")));
        assert!(!runs_a_local_model(&json!({ "kind": "claude-code" })));
    }

    #[test]
    fn a_chat_that_chose_keeps_its_choice_and_one_that_did_not_follows_its_model() {
        let local = json!({ "kind": "llamacpp", "baseUrl": "http://127.0.0.1:8080/v1" });
        let hosted = json!({ "kind": "anthropic", "baseUrl": "https://api.anthropic.com" });
        let chat = |approach: Value| json!({ "id": "s", "toolApproach": approach });
        for provider in [Some(&local), Some(&hosted), None] {
            assert_eq!(tool_approach(&chat(json!("list")), provider), ToolApproach::List, "explicit list stays");
            assert_eq!(tool_approach(&chat(json!("code")), provider), ToolApproach::Code, "explicit code stays");
        }
        for unset in [json!({ "id": "s" }), chat(Value::Null), chat(json!("")), chat(json!("auto"))] {
            assert_eq!(tool_approach(&unset, Some(&local)), ToolApproach::LocalDefault);
            assert_eq!(tool_approach(&unset, Some(&hosted)), ToolApproach::ListDefault);
            assert_eq!(tool_approach(&unset, None), ToolApproach::ListDefault, "no provider resolved");
        }
        assert!(ToolApproach::LocalDefault.code() && ToolApproach::Code.code());
        assert!(!ToolApproach::List.code() && !ToolApproach::ListDefault.code());
    }

    #[test]
    fn cloud_means_not_a_model_server_on_this_machine() {
        let p = |k: &str, u: &str| json!({ "kind": k, "baseUrl": u });
        assert!(cloud_provider_allowed(&p("anthropic", "https://api.anthropic.com")));
        assert!(cloud_provider_allowed(&p("openai-compat", "https://gateway.example.com/v1")));
        assert!(!cloud_provider_allowed(&p("ollama", "http://10.0.0.2:11434")));
        assert!(!cloud_provider_allowed(&p("openai-compat", "http://127.0.0.1:1234/v1")));
    }
}
