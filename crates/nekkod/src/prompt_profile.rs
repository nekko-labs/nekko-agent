//! Which system prompt profile a model gets (decision 0095): the user's
//! override for the model, else their default for its provider, else the size
//! signal Auto already uses (`nekko_messaging::auto`) plus the context window.

use nekko_context::PromptProfile;
use nekko_messaging::auto;
use serde_json::{Value, json};

/// A window under this many tokens cannot spare room for the long prompt.
pub const SMALL_WINDOW: f64 = 16_000.0;

/// Providers whose models run on this machine, or whose size is unknown
/// (an OpenAI-compatible server), so the model's own name is the only signal.
const SELF_HOSTED: &[&str] = &["llamacpp", "ollama", "lmstudio", "vllm", "openai-compat"];

pub struct Choice {
    pub profile: PromptProfile,
    /// Why, for the Context Inspector ("Small: 8k context").
    pub reason: String,
    pub optimized: bool,
}

impl Choice {
    pub fn for_sandbox(mut self, sandbox: bool) -> Self {
        if sandbox && self.optimized {
            self.optimized = false;
            self.reason = "Large: sandbox".into();
        }
        self
    }

    pub fn to_json(&self) -> Value {
        json!({ "profile": self.profile.as_str(), "reason": self.reason, "optimized": self.optimized })
    }
}

fn label(p: PromptProfile) -> &'static str {
    match p {
        PromptProfile::Small => "Small",
        PromptProfile::Medium => "Medium",
        PromptProfile::Large => "Large",
    }
}

fn window_label(w: f64) -> String {
    if w >= 1000.0 { format!("{}k", (w / 1000.0).round()) } else { format!("{w}") }
}

/// `settings.promptProfiles`: `{ "auto": false, "models": { "<providerId>::<modelId>": "small" }, "providers": { "<providerId>": "medium" } }`.
/// A value that is not small, medium or large (`auto`) counts as unset.
fn configured(settings: &Value, group: &str, key: &str) -> Option<PromptProfile> {
    settings
        .pointer(&format!("/promptProfiles/{group}"))
        .and_then(|g| g.get(key))
        .and_then(Value::as_str)
        .and_then(PromptProfile::parse)
}

/// Additions for the exact admitted route, independent of its size profile.
/// Only the first `::` separates the provider from the model (model IDs may
/// contain it). Never fall back to a provider, model family, or bare model ID.
pub fn model_instructions<'a>(
    settings: &'a Value,
    provider_id: &str,
    provider_kind: &str,
    model_id: &str,
) -> Option<&'a str> {
    if provider_id.is_empty()
        || provider_id.contains("::")
        || provider_id.ends_with(':')
        || model_id.is_empty()
        || nekko_agent::is_external_agent_kind(provider_kind)
    {
        return None;
    }
    settings
        .pointer("/promptProfiles/modelInstructions")?
        .get(format!("{provider_id}::{model_id}"))?
        .as_str()
        .map(nekko_js::trim)
        .filter(|text| !text.is_empty())
}

pub fn resolve(
    settings: &Value,
    provider_id: &str,
    provider_kind: &str,
    model_id: &str,
    context_window: Option<f64>,
) -> Choice {
    if let Some(profile) = configured(settings, "models", &format!("{provider_id}::{model_id}")) {
        return Choice { optimized: false, profile, reason: format!("{}: set for this model", label(profile)) };
    }
    if let Some(profile) = configured(settings, "providers", provider_id) {
        return Choice { optimized: false, profile, reason: format!("{}: set for this provider", label(profile)) };
    }
    if settings.pointer("/promptProfiles/auto").is_none()
        && !model_id.is_empty()
        && !matches!(provider_kind, "claude-code" | "acp-agent")
    {
        return Choice { optimized: true, profile: PromptProfile::Large, reason: "Large: Nekko Optimized".into() };
    }
    // Automatic sizing ships off (decision 0095): until the measurement in #2593
    // shows Small beats Medium, only an explicit setting changes a prompt.
    if settings.pointer("/promptProfiles/auto").and_then(Value::as_bool) != Some(true) {
        return Choice {
            optimized: false,
            profile: PromptProfile::Large,
            reason: "Large: automatic sizing is off".into(),
        };
    }
    if model_id.is_empty() {
        return Choice { optimized: false, profile: PromptProfile::Large, reason: "Large: no model chosen yet".into() };
    }
    if let Some(w) = context_window.filter(|w| *w > 0.0 && *w < SMALL_WINDOW) {
        return Choice {
            optimized: false,
            profile: PromptProfile::Small,
            reason: format!("Small: {} context", window_label(w)),
        };
    }
    let model = json!({ "id": model_id, "name": model_id, "providerId": provider_id });
    let tier = auto::tier(&model);
    let capability = auto::capability(&model, None);
    let strong = tier >= 5 || matches!(capability.as_deref(), Some("large" | "frontier"));
    let self_hosted = provider_kind.is_empty() || SELF_HOSTED.contains(&provider_kind);
    if strong {
        return Choice { optimized: false, profile: PromptProfile::Large, reason: "Large: a large model".into() };
    }
    if self_hosted && (tier <= 2 || capability.as_deref() == Some("small")) {
        return Choice { optimized: false, profile: PromptProfile::Small, reason: "Small: a small local model".into() };
    }
    // Cloud models, even the quick ones, have the window and the skill for the working rules.
    let reason = if self_hosted { "Medium: a mid-size local model" } else { "Medium: a cloud model" };
    Choice { optimized: false, profile: PromptProfile::Medium, reason: reason.into() }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn auto_pick(kind: &str, model: &str, window: Option<f64>) -> PromptProfile {
        resolve(&json!({ "promptProfiles": { "auto": true } }), "p", kind, model, window).profile
    }

    #[test]
    fn automatic_sizing_is_off_by_default() {
        for (kind, model, window) in [("llamacpp", "qwen3-8b", Some(8192.0)), ("anthropic", "claude-sonnet-4-5", None)]
        {
            for settings in [json!({}), json!({ "promptProfiles": {} }), json!({ "promptProfiles": { "auto": false } })]
            {
                let c = resolve(&settings, "p", kind, model, window);
                assert_eq!(c.profile, PromptProfile::Large);
                assert_eq!(c.optimized, settings.pointer("/promptProfiles/auto").is_none());
            }
        }
    }

    #[test]
    fn size_picks_the_profile() {
        assert_eq!(auto_pick("llamacpp", "qwen3-8b", Some(32_768.0)), PromptProfile::Small);
        assert_eq!(auto_pick("ollama", "gemma3:12b", Some(32_768.0)), PromptProfile::Small);
        assert_eq!(auto_pick("ollama", "qwen2.5-32b-instruct", Some(32_768.0)), PromptProfile::Medium);
        assert_eq!(auto_pick("llamacpp", "llama-3.3-70b", Some(32_768.0)), PromptProfile::Large);
        assert_eq!(auto_pick("anthropic", "claude-opus-4-5", Some(200_000.0)), PromptProfile::Large);
        assert_eq!(auto_pick("anthropic", "claude-sonnet-4-5", Some(200_000.0)), PromptProfile::Medium);
        assert_eq!(auto_pick("openai", "gpt-5", None), PromptProfile::Large);
    }

    #[test]
    fn quick_cloud_models_are_not_small() {
        assert_eq!(auto_pick("anthropic", "claude-haiku-4-5", Some(200_000.0)), PromptProfile::Medium);
        assert_eq!(auto_pick("openai", "gpt-4o-mini", Some(128_000.0)), PromptProfile::Medium);
    }

    #[test]
    fn a_small_window_is_small_whatever_the_model() {
        let c = resolve(&json!({ "promptProfiles": { "auto": true } }), "p", "llamacpp", "llama-3.3-70b", Some(8192.0));
        assert_eq!(c.profile, PromptProfile::Small);
        assert_eq!(c.reason, "Small: 8k context");
        assert_eq!(auto_pick("llamacpp", "llama-3.3-70b", Some(16_000.0)), PromptProfile::Large);
    }

    #[test]
    fn instructions_match_the_exact_route_only_and_never_set_the_profile() {
        let settings = serde_json::json!({"promptProfiles": {
            "auto": true,
            "providers": {"local": "medium"},
            "models": {"local::vendor/model::4b": "large"},
            "modelInstructions": {
                "local::vendor/model::4b": "  Cite file paths. \n",
                "local::blank": " \n ",
                "local::invalid": ["not text"],
                "local": "not a provider-wide overlay"
            }
        }});
        let instructions = |p, k, m| model_instructions(&settings, p, k, m);
        assert_eq!(instructions("local", "ollama", "vendor/model::4b"), Some("Cite file paths."));
        for (p, k, m) in [
            ("other", "ollama", "vendor/model::4b"),
            ("local", "ollama", "vendor/model"),
            ("local", "ollama", "Vendor/model::4b"),
            ("local::vendor/model", "ollama", "4b"),
            ("local", "ollama", "blank"),
            ("local", "ollama", "invalid"),
            ("local", "ollama", ""),
            ("", "ollama", "vendor/model::4b"),
            ("local", "claude-code", "vendor/model::4b"),
        ] {
            assert_eq!(instructions(p, k, m), None, "{p} {k} {m}");
        }
        assert_eq!(resolve(&settings, "local", "ollama", "vendor/model::4b", None).reason, "Large: set for this model");
        assert_eq!(resolve(&settings, "local", "ollama", "blank", None).reason, "Medium: set for this provider");
        let fallback = resolve(&settings, "other", "ollama", "vendor/model::4b", None);
        let mut no_overlays = settings.clone();
        no_overlays["promptProfiles"].as_object_mut().unwrap().remove("modelInstructions");
        assert_eq!(fallback.to_json(), resolve(&no_overlays, "other", "ollama", "vendor/model::4b", None).to_json());
    }

    #[test]
    fn no_model_keeps_the_full_prompt() {
        assert_eq!(auto_pick("", "", None), PromptProfile::Large);
    }

    #[test]
    fn an_unknown_local_model_is_medium() {
        assert_eq!(auto_pick("openai-compat", "mystery-model", Some(32_768.0)), PromptProfile::Medium);
    }

    #[test]
    fn overrides_win_model_before_provider() {
        let settings = json!({ "promptProfiles": {
            "models": { "p::big": "small", "p::auto-one": "auto" },
            "providers": { "p": "large" },
        } });
        // Overrides work with automatic sizing off.
        let c = resolve(&settings, "p", "anthropic", "big", Some(200_000.0));
        assert_eq!((c.profile, c.reason.as_str()), (PromptProfile::Small, "Small: set for this model"));
        let c = resolve(&settings, "p", "llamacpp", "qwen3-8b", Some(8192.0));
        assert_eq!((c.profile, c.reason.as_str()), (PromptProfile::Large, "Large: set for this provider"));
        // `auto` falls through to the provider default.
        assert_eq!(resolve(&settings, "p", "llamacpp", "auto-one", None).profile, PromptProfile::Large);
        // Another provider is untouched: automatic sizing is off, so it stays Large.
        assert_eq!(resolve(&settings, "q", "llamacpp", "qwen3-8b", Some(32_768.0)).profile, PromptProfile::Large);
    }
}
