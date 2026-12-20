//! The Context panel, served by the daemon (PF14): `context:preview`,
//! `context:toggle` and `context:setPrefs`.
//!
//! A port of `previewContext` and `setContextPrefs` (chat.ts): the base
//! system prompt and every context item a turn would send (attached files,
//! guidelines, memory, connector snippets, the transcript since the latest
//! compaction), counted against the model's window, with the chat's include
//! and pin choices, assembled by `nekko-context` from disk. Connector
//! snippets are asked of the host only when a connector is connected, until
//! connectors move. A sandbox chat's preview is the host's (its folders are
//! the container's copies).

use crate::routes::Ctx;
use serde_json::{Value, json};
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::OnceLock;

pub const CHANNELS: &[&str] = &["context:preview", "context:toggle", "context:setPrefs", "context:promptProfiles"];

fn strings(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
        .unwrap_or_default()
}

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or_default()
}

/// `guessContextWindow` (model-capabilities.ts): a model's window from its id alone.
pub fn guess_context_window(model_id: Option<&str>) -> u64 {
    static RES: OnceLock<[regress::Regex; 4]> = OnceLock::new();
    let res = RES.get_or_init(|| {
        let re = |p: &str| regress::Regex::new(p).expect("a valid pattern");
        [
            re(r"(?:^|\/)gpt-5\.6-(?:sol|terra|luna)(?:$|[-/])"),
            re(r"(?:^|\/)gpt-5(?:-(?:mini|nano|codex))?(?:$|-\d{4}-\d{2}-\d{2}$)"),
            re(r"(?:^|\/)o[34](?:$|[-/])"),
            re(r"(?:^|\/)gpt-6\.2-astra(?:$|[-/])"),
        ]
    });
    let id = model_id.unwrap_or_default().to_lowercase();
    if id.is_empty() {
        return 128_000;
    }
    if let Some(w) = nekko_agent::claude::claude_context_window(&id) {
        return w;
    }
    // Claude Code's model aliases (a Claude Agent chat's model): each names the
    // newest model of its family, and every current one holds 1M.
    if matches!(id.as_str(), "opus" | "sonnet" | "haiku") {
        return 1_000_000;
    }
    if id.contains("claude") {
        return 200_000;
    }
    if id.contains("gemini") {
        return 1_000_000;
    }
    // The ChatGPT catalog lists this window; the live listing still wins.
    if res[3].find(&id).is_some() {
        return 1_050_000;
    }
    if res[0].find(&id).is_some() {
        return 272_000;
    }
    if res[1].find(&id).is_some() {
        return 400_000;
    }
    if id.contains("gpt-4.1") {
        return 1_047_576;
    }
    if res[2].find(&id).is_some() {
        return 200_000;
    }
    128_000
}

/// `sinceCompaction`: the latest compaction summary and what follows it.
fn since_compaction(messages: &[Value]) -> &[Value] {
    match messages.iter().rposition(|m| nekko_js::truthy(m.get("compaction"))) {
        Some(i) => &messages[i..],
        None => messages,
    }
}

/// The window Claude Code reported for a Claude Agent chat's current model
/// (`claudeCodeContext`, saved after each of its turns); `None` before the
/// first turn or once the chat's model changed, when the alias guess stands.
pub fn claude_code_window(session: Option<&Value>, model: Option<&str>) -> Option<u64> {
    let reported = session?.get("claudeCodeContext")?;
    (reported.get("modelId").and_then(Value::as_str) == model).then_some(())?;
    reported.get("window").and_then(Value::as_u64).filter(|w| *w > 0)
}

/// The window a chat's preview measures against: Claude Code's report, then
/// the window the provider's model list gave (cached by the last turn), then
/// the id's guess, so the long-chat note and the loop's elision agree.
fn preview_window(session: Option<&Value>, provider: Option<&Value>) -> u64 {
    let model = session.and_then(|s| s.get("modelId")).and_then(Value::as_str);
    claude_code_window(session, model).unwrap_or_else(|| match (provider, model) {
        (Some(p), Some(m)) => crate::providers::known_context_window(p, m),
        _ => guess_context_window(model),
    })
}

/// `previewContext(sessionId, attachedPaths)`, given what it reads.
pub fn preview(
    data_dir: &std::path::Path,
    session: Option<&Value>,
    settings: &Value,
    attached_paths: &[String],
    connector_snippets: &[Value],
    platform: &str,
) -> Value {
    let workspaces = crate::worktrees::chat_workspaces(session, settings);
    let folders: Vec<nekko_context::Workspace> = workspaces
        .iter()
        .map(|w| nekko_context::Workspace {
            name: format!("{}{}", s(w, "name"), nekko_turn::repo_suffix(w)),
            path: s(w, "path").to_string(),
        })
        .collect();
    let catalog = nekko_turn::catalog::catalog();
    let turn_wrapper = match settings.get("turnWrapper") {
        Some(Value::String(t)) => t.clone(),
        Some(v) if !v.is_null() => nekko_js::display(v),
        _ => catalog.default_turn_wrapper.clone(),
    };
    let system_instructions = [
        settings.get("systemInstructions").and_then(Value::as_str).unwrap_or_default().to_string(),
        nekko_turn::plan::work_tracking(settings),
        if crate::hypergate::enabled(settings)
            && session.is_none_or(|s| crate::worktrees::execution_mode(s) != "sandbox")
        {
            format!("{}\n\n{}", nekko_turn::plan::HYPERGATE_GITHUB, nekko_turn::plan::HYPERGATE_LOGINS)
        } else {
            String::new()
        },
    ]
    .into_iter()
    .filter(|s| !s.is_empty())
    .collect::<Vec<_>>()
    .join("\n\n");
    let provider_id = session.and_then(|s| s.get("providerId")).and_then(Value::as_str).unwrap_or_default();
    let provider = settings
        .get("providers")
        .and_then(Value::as_array)
        .and_then(|ps| ps.iter().find(|p| p.get("id").and_then(Value::as_str) == Some(provider_id)));
    let kind = provider.and_then(|p| p.get("kind")).and_then(Value::as_str).unwrap_or_default();
    let window = preview_window(session, provider);
    let model_name = session.and_then(|s| s.get("modelId")).and_then(Value::as_str).unwrap_or_default();
    let profile = crate::prompt_profile::resolve(settings, provider_id, kind, model_name, Some(window as f64))
        .for_sandbox(session.is_some_and(|s| crate::worktrees::execution_mode(s) == "sandbox"));
    let system_text = nekko_context::build_system_prompt(&nekko_context::PromptContext {
        workspaces: &folders,
        system_instructions: Some(&system_instructions),
        model_instructions: if session.is_some_and(|s| crate::worktrees::execution_mode(s) == "sandbox") {
            None
        } else {
            crate::prompt_profile::model_instructions(settings, provider_id, kind, model_name)
        },
        turn_wrapper: Some(&turn_wrapper),
        about_user: settings.get("aboutUser").and_then(Value::as_str),
        context_block: "",
        platform,
        profile: profile.profile,
        optimized: profile.optimized,
        ..Default::default()
    });
    let mut attached = strings(session.and_then(|s| s.get("attachedPaths")));
    attached.extend(attached_paths.iter().cloned());
    let paths: Vec<String> = workspaces.iter().map(|w| s(w, "path").to_string()).collect();
    let scope = session.map_or(nekko_context::MemoryScope::All, nekko_context::MemoryScope::of_session);
    let mut memory = Vec::new();
    if scope.global() {
        memory.extend(nekko_context::list_memory(data_dir, "global", None));
    }
    if scope.project() {
        for id in session.map(crate::worktrees::session_workspace_ids).unwrap_or_default() {
            memory.extend(nekko_context::list_memory(data_dir, "workspace", Some(&id)));
        }
    }
    // What the system prompt carries: the chat's frame once it has one, else
    // the core a first turn would take. Recalled notes ride on the messages
    // that asked for them, so they count in the conversation (#3276).
    let memory = match session.and_then(|s| s.get("memoryFrame")).and_then(|f| f.get("notes")).and_then(Value::as_array)
    {
        Some(notes) if scope.project() => notes.clone(),
        _ => {
            let prefs = session.and_then(|s| s.get("contextPrefs"));
            let pinned = strings(prefs.and_then(|p| p.get("pinned"))).into_iter().collect::<HashSet<_>>();
            // Switched-off notes stay listed (as excluded) so they can be switched back on.
            nekko_context::core_notes(&memory, &pinned, &HashSet::new())
        }
    };
    let guidance = nekko_context::project_guidance(
        &paths,
        &attached,
        nekko_context::Guidance::from_value(session.and_then(|s| s.get("guidance"))),
    );
    let messages = session.and_then(|s| s.get("messages")).and_then(Value::as_array).cloned().unwrap_or_default();
    // Counted as sent: once the prompt nears the window, the agent loop
    // elides the oldest bulky tool outputs from what it sends (fit.rs), so a
    // long agentic chat's stored transcript overstates what the model reads.
    let history = since_compaction(&messages);
    let elide = nekko_loop::fit::elision_for(&system_text, &[], history, Some(window as f64), 0);
    let history = nekko_loop::fit::apply_elision(history.to_vec(), elide);
    let prefs = session.and_then(|s| s.get("contextPrefs"));
    let bundle = nekko_context::assemble(nekko_context::AssembleInput {
        attached: nekko_context::collect_attached(&attached),
        guidelines: guidance.guidelines,
        rule_indexes: guidance.indexes,
        memory,
        connector_snippets: connector_snippets.to_vec(),
        index_snippets: Vec::new(),
        history: Some(&history),
        system_text: Some(&system_text),
        context_window: Some(json!(window)),
        excluded: strings(prefs.and_then(|p| p.get("excluded"))).into_iter().collect::<HashSet<_>>(),
        pinned: strings(prefs.and_then(|p| p.get("pinned"))).into_iter().collect::<HashSet<_>>(),
    });
    // The inspector draws previews; the full text stays here.
    let mut out = bundle.to_json();
    if let Some(m) = out.as_object_mut() {
        m.shift_remove("contents");
        m.insert("promptProfile".into(), profile.to_json());
    }
    out
}

pub async fn route(ctx: &Ctx, channel: &str, args: Vec<Value>) -> Result<Value, String> {
    if channel == "context:promptProfiles" {
        // The built-in text of each profile, for the read-only tabs in Settings.
        let text = |p| nekko_context::intro(p);
        return Ok(
            json!({ "small": text(nekko_context::PromptProfile::Small), "medium": text(nekko_context::PromptProfile::Medium), "large": text(nekko_context::PromptProfile::Large) }),
        );
    }
    let store = ctx.sessions_of(args.first().and_then(Value::as_str).unwrap_or_default());
    let sid = args.first().and_then(Value::as_str).unwrap_or_default().to_string();
    if channel == "context:setPrefs" {
        let prefs = args.get(1).cloned().unwrap_or(Value::Null);
        tokio::task::spawn_blocking(move || store.set_context_prefs(&sid, &prefs))
            .await
            .map_err(|e| e.to_string())??;
        return Ok(Value::Null);
    }
    let attached = if channel == "context:preview" { strings(args.get(1)) } else { Vec::new() };
    let session = {
        let (st, id) = (store.clone(), sid.clone());
        tokio::task::spawn_blocking(move || st.get(&id)).await.map_err(|e| e.to_string())?
    };
    if session.as_ref().is_some_and(|s| crate::worktrees::execution_mode(s) == "sandbox") {
        return Err(format!("{channel} is unsupported for sandbox sessions"));
    }
    let settings = crate::settings::of_chat(ctx, &sid).await;
    let connector = crate::connectors::chat_defaults(&settings, session.as_ref().unwrap_or(&Value::Null));
    // The chat's profile's saved notes and skills, never another's.
    let data_dir: PathBuf = ctx.profiles.stores_of(&sid).scope.dir().to_path_buf();
    tokio::task::spawn_blocking(move || {
        Ok(preview(&data_dir, session.as_ref(), &settings, &attached, &connector, crate::admission::platform()))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn normalize(v: &Value, root: &str) -> Value {
        match v {
            Value::String(t) => json!(t.replace(root, "<root>").replace('\\', "/")),
            Value::Array(a) => Value::Array(a.iter().map(|x| normalize(x, root)).collect()),
            Value::Object(m) => Value::Object(
                m.iter().map(|(k, x)| (k.replace(root, "<root>").replace('\\', "/"), normalize(x, root))).collect(),
            ),
            other => other.clone(),
        }
    }

    /// The same tree and cases the deleted TS `previewContext` ran;
    /// `expected.json` is a frozen record of what it gave.
    #[test]
    fn every_preview_matches_the_ts_host() {
        let golden = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/context-preview");
        let fx: Value = serde_json::from_str(&std::fs::read_to_string(golden.join("fixtures.json")).unwrap()).unwrap();
        let expected: Value =
            serde_json::from_str(&std::fs::read_to_string(golden.join("expected.json")).unwrap()).unwrap();
        // Match the host fixture: the prompt counts each absolute path.
        let outer = std::env::temp_dir().join(format!("nekkod-ctx-preview-{}", std::process::id()));
        let padding =
            127usize.checked_sub(outer.to_string_lossy().encode_utf16().count()).expect("temporary path fits fixture");
        let root_dir = outer.join("x".repeat(padding));
        assert_eq!(root_dir.to_string_lossy().encode_utf16().count(), 128);
        let _ = std::fs::remove_dir_all(&outer);
        let root = root_dir.to_string_lossy().into_owned();
        let fill = |v: &Value| -> Value {
            // Inside JSON text a backslash is written twice.
            serde_json::from_str(&v.to_string().replace("<root>", &root.replace('\\', "\\\\"))).unwrap()
        };
        for (rel, text) in fx["files"].as_object().unwrap() {
            let p = root_dir.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, text.as_str().unwrap()).unwrap();
        }
        let data = root_dir.join("data");
        let settings = nekko_settings::merge(&nekko_settings::defaults(), &fill(&fx["settings"])).unwrap();
        // Frozen TS cases measured the explicit full text. Check the new default separately below.
        let mut settings = Value::Object(settings);
        settings["promptProfiles"]["auto"] = json!(false);
        let sessions: Vec<Value> = fx["sessions"].as_array().unwrap().iter().map(fill).collect();
        for (i, c) in fx["cases"].as_array().unwrap().iter().enumerate() {
            let session = c["session"].as_str().and_then(|id| sessions.iter().find(|s| s["id"] == id));
            let attached: Vec<String> =
                fill(&c["attached"]).as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect();
            let mut shown = preview(&data, session, &settings, &attached, &[], "linux");
            // Added after the TS host: which prompt profile the turn would use.
            assert!(shown["promptProfile"]["profile"].is_string(), "case {i}");
            shown.as_object_mut().unwrap().shift_remove("promptProfile");
            let got = normalize(&shown, &root);
            assert_eq!(nekko_js::stringify(&got), nekko_js::stringify(&expected[i]), "case {i}");
        }
        let _ = std::fs::remove_dir_all(&root_dir);
    }

    /// A long agentic chat (#4182): the loop elides older bulky tool outputs
    /// from what it sends, so the preview counts the conversation the same way
    /// and measures it against the catalog's window, not a 128k id guess.
    #[test]
    fn preview_counts_the_conversation_as_the_loop_sends_it() {
        let dir = tempfile::tempdir().unwrap();
        let settings = json!({"providers": [{"id": "gpt", "kind": "chatgpt"}]});
        let output = "x".repeat(40_000);
        let mut messages = Vec::new();
        for i in 0..60 {
            messages.push(json!({"id": format!("a{i}"), "role": "assistant", "content": "",
                "toolCalls": [{"id": format!("c{i}"), "name": "read_file", "input": {"path": "big.txt"}}]}));
            messages.push(json!({"id": format!("t{i}"), "role": "tool",
                "toolResult": {"callId": format!("c{i}"), "output": output}}));
        }
        let conversation = |model: &str| {
            let session = json!({"providerId": "gpt", "modelId": model, "messages": messages});
            let shown = preview(dir.path(), Some(&session), &settings, &[], &[], "linux");
            let item = shown["items"].as_array().unwrap().iter().find(|i| i["source"] == "conversation").unwrap();
            (item["tokens"].as_u64().unwrap(), shown["contextWindow"].as_u64().unwrap())
        };
        // 60 outputs of 40,000 characters: about 600k tokens stored.
        let (sent, window) = conversation("gpt-6.2-astra");
        assert_eq!(window, 1_050_000);
        // Over 80% of 1.05M would trigger elision; 600k is under it, so all of it is sent.
        assert!(sent > 590_000, "{sent}");
        // A window the transcript overflows: elided to the loop's 60% target.
        let (sent, window) = conversation("some-local-model");
        assert_eq!(window, 128_000);
        assert!(sent <= (window as f64 * nekko_loop::fit::FIT_TARGET) as u64 + 1_000, "{sent}");
    }

    #[test]
    fn preview_counts_only_the_selected_models_instructions() {
        let dir = tempfile::tempdir().unwrap();
        let mut settings = json!({
            "providers": [{"id": "local", "kind": "ollama"}, {"id": "other", "kind": "ollama"}, {"id": "cc", "kind": "claude-code"}]
        });
        let item = |settings: &Value, provider: &str, model: &str, mode: &str| {
            let session = json!({"providerId": provider, "modelId": model, "executionMode": mode});
            let preview = preview(dir.path(), Some(&session), settings, &[], &[], "linux");
            let system = preview["items"].as_array().unwrap().iter().find(|i| i["id"] == "system:base").unwrap();
            (system["tokens"].as_u64().unwrap(), preview["promptProfile"].clone())
        };
        let base = item(&settings, "local", "m", "unified");
        settings["promptProfiles"]["modelInstructions"] = json!({
            "local::m": "Use British English in the summary.",
            "cc::m": "Do not send to the Claude harness."
        });
        let scoped = item(&settings, "local", "m", "unified");
        assert!(scoped.0 > base.0);
        assert_eq!(scoped.1, base.1);
        assert_eq!(item(&settings, "local", "m-v2", "unified"), base);
        assert_eq!(item(&settings, "other", "m", "unified"), base);
        let sandbox = item(&settings, "local", "m", "sandbox");
        let external = item(&settings, "cc", "m", "unified");
        assert_eq!(base.1["optimized"], true);
        assert_eq!(sandbox.1["optimized"], false);
        assert_eq!(external.1["optimized"], false);
        settings["promptProfiles"]["auto"] = json!(false);
        let full = item(&settings, "other", "m", "unified");
        assert!(full.0 > base.0);
        assert_eq!(sandbox.0, full.0);
        assert_eq!(external.0, full.0);
    }

    #[test]
    fn context_windows_are_guessed_as_the_ts_host_does() {
        assert_eq!(guess_context_window(None), 128_000);
        assert_eq!(guess_context_window(Some("gpt-5")), 400_000);
        assert_eq!(guess_context_window(Some("openai/gpt-5-mini")), 400_000);
        assert_eq!(guess_context_window(Some("gpt-5.6-sol")), 272_000);
        assert_eq!(guess_context_window(Some("gpt-4.1-mini")), 1_047_576);
        assert_eq!(guess_context_window(Some("o3")), 200_000);
        assert_eq!(guess_context_window(Some("gemini-3-pro")), 1_000_000);
        assert_eq!(guess_context_window(Some("some-claude-gateway")), 200_000);
        assert_eq!(guess_context_window(Some("opus")), 1_000_000);
        assert_eq!(guess_context_window(Some("Sonnet")), 1_000_000);
        assert_eq!(guess_context_window(Some("haiku")), 1_000_000);
        assert_eq!(guess_context_window(Some("my-opus")), 128_000);
        // The ChatGPT catalog's window for GPT-6.2 Astra; other GPT-6 ids stay unknown.
        assert_eq!(guess_context_window(Some("gpt-6.2-astra")), 1_050_000);
        assert_eq!(guess_context_window(Some("openai/gpt-6.2-astra")), 1_050_000);
        assert_eq!(guess_context_window(Some("gpt-6.2-sol")), 128_000);
    }

    #[test]
    fn a_claude_agent_chat_uses_the_window_claude_code_reported_for_its_model() {
        let session =
            json!({ "modelId": "opus", "claudeCodeContext": { "used": 30_000, "window": 200_000, "modelId": "opus" } });
        assert_eq!(claude_code_window(Some(&session), Some("opus")), Some(200_000));
        // Switched model, or no turn yet: the guess stands.
        assert_eq!(claude_code_window(Some(&session), Some("sonnet")), None);
        assert_eq!(claude_code_window(Some(&json!({ "modelId": "opus" })), Some("opus")), None);
    }
}
