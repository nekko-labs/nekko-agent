//! `turnTools`, `turnSystemPrompt` and `routingPrompt` (turn-plan.ts), with
//! `getStrategy` and `orchestrationPromptHint` (shared/orchestration.ts).

use crate::catalog::{catalog, name};
use crate::truthy;
use nekko_context::{PromptContext, Workspace, build_system_prompt};
use nekko_js as js;
use serde_json::Value;
use std::collections::HashSet;

/// `getStrategy(id)`: the named strategy, else the second (balanced).
fn strategy(id: Option<&Value>) -> &'static Value {
    let all = &catalog().strategies;
    all.iter().find(|s| id.is_some_and(|id| s.get("id") == Some(id))).unwrap_or(&all[1])
}

/// Whether the orchestration strategy offers sub-agents (`getStrategy(...).allowsSpawn`).
pub fn allows_spawn(orchestration: Option<&Value>) -> bool {
    let o = match orchestration {
        Some(o) if !o.is_null() => o,
        _ => &catalog().default_orchestration,
    };
    strategy(o.get("strategy")).get("allowsSpawn") == Some(&Value::Bool(true))
}

/// `turnCanAsk`: nobody reads a sub-agent, an automation, a workflow run or a goal run.
pub fn turn_can_ask(session: &Value) -> bool {
    !truthy(session, "parentSessionId")
        && !truthy(session, "taskId")
        && !truthy(session, "trainingRunId")
        && !truthy(session, "workflowRunId")
}

/// `turnTools(input)`: the tools a (non-sandbox) turn offers, in order. `input`
/// is the TS `TurnToolInput`: `session`, `offline`, `orchestration`,
/// `allowBrowserControl`, `mcpTools`, `decide`, `noTools`, and the daemon's
/// own `media` and `video` (this computer has a picture / video model ready)
/// `simulators` (it can run iOS simulators or Android emulators) and
/// `systemPermissions` (it is a Mac, which asks before one app controls another).
pub fn turn_tools(input: &Value) -> Vec<Value> {
    let offline = truthy(input, "offline");
    let c = catalog();
    // A tools-off turn reads untrusted text: nothing that acts is offered.
    if truthy(input, "noTools") {
        return vec![c.update_plan.clone()];
    }
    let session = input.get("session").unwrap_or(&Value::Null);
    let allow_spawn = allows_spawn(input.get("orchestration"));
    let can_ask = turn_can_ask(session);
    let incognito = truthy(session, "incognito");
    let training = truthy(session, "trainingRunId");
    let parent = truthy(session, "parentSessionId");
    let mut disabled: HashSet<String> = session
        .get("disabledTools")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
        .unwrap_or_default();
    if !allow_spawn || disabled.contains("spawn_agent") || incognito {
        disabled.insert("delegation_targets".into());
    }
    if !allow_spawn {
        disabled.insert("spawn_agent".into());
    }
    if !truthy(input, "allowBrowserControl") || !can_ask {
        disabled.insert("browser".into());
        disabled.insert("capture".into());
    }
    let mcp = crate::scope::chat_mcp_tools(
        input.get("mcpTools").and_then(Value::as_array).cloned().unwrap_or_default(),
        session,
    );
    let watch = (!incognito && !training).then(|| c.agent_watch.clone());
    // Blocking the internet keeps the local tools and drops those that reach a
    // network (`toolAllowedOffline`, shared/tool-categories.ts).
    let mut tools: Vec<Value> = c
        .builtin
        .iter()
        .cloned()
        .chain(mcp)
        .chain(watch)
        .filter(|t| !disabled.contains(name(t)))
        .filter(|t| !offline || tool_allowed_offline(name(t)))
        .collect();
    if session.get("orchestrate") == Some(&Value::Bool(true))
        && !incognito
        && let Some(spawn) = tools.iter_mut().find(|t| name(t) == "spawn_agent")
    {
        spawn["parameters"]["properties"]["capability"] = serde_json::json!({
            "type": "string",
            "enum": ["small", "medium", "large"],
            "description": "Optional worker capability. Omit provider_id and model_id when using it. Saved routing choices take priority."
        });
    }
    tools.push(c.update_plan.clone());
    if session.get("titleAuto") != Some(&Value::Bool(false)) && !parent {
        tools.push(c.set_chat_title.clone());
    }
    if !incognito && !parent && !training && !disabled.contains("complete_session") {
        tools.push(c.complete_session.clone());
    }
    if !parent
        && !training
        && !disabled.contains("remember")
        && nekko_context::MemoryScope::of_session(session).global()
    {
        tools.push(remember_tool());
    }
    // Read-only, so offered wherever the chat reads memory at all; offered
    // whether or not notes exist yet, so the tool list (part of the cached
    // prompt prefix) does not change when the first note is saved.
    if !parent
        && !training
        && !disabled.contains(RECALL_MEMORY)
        && nekko_context::MemoryScope::of_session(session).project()
    {
        tools.push(recall_memory_tool());
    }
    // Read-only and local: the person's other chats, while this chat may read them.
    if reads_other_chats(session) {
        for tool in [search_chats_tool(), read_chat_tool()] {
            if !disabled.contains(name(&tool)) {
                tools.push(tool);
            }
        }
    }
    // The person's to-dos, and so their reminders: their own chats only.
    if offers_todos(session) && !disabled.contains(TODOS) {
        tools.push(todos_tool());
    }
    // Drafts only: the person turns one on, on the card the chat shows (#5804).
    if truthy(input, "automations") && crate::automation_tool::offers_automations(session) {
        let tool = crate::automation_tool::propose_automation_tool();
        if !disabled.contains(name(&tool)) {
            tools.push(tool);
        }
    }
    // Read-only and local: the agent checks a plugin it is writing (#4342).
    if !training && !disabled.contains(VALIDATE_PLUGIN) {
        tools.push(validate_plugin_tool());
    }
    // Only on a computer that has simulators, so no other chat pays for it.
    if truthy(input, "simulators") && !training && !disabled.contains(SIMULATOR) {
        tools.push(simulator_tool());
    }
    if training {
        tools.push(c.report_experiment.clone());
        tools.push(c.report_artifact.clone());
    }
    if can_ask && !disabled.contains(name(&c.ask_user)) {
        tools.push(c.ask_user.clone());
    }
    // #2594: the user gives a secret the agent's commands use and it never sees.
    if can_ask && !disabled.contains(crate::secret::REQUEST_SECRET) {
        tools.push(crate::secret::request_secret_tool());
    }
    // Only on a Mac, where controlling another app needs the person's word.
    if truthy(input, "systemPermissions")
        && can_ask
        && !disabled.contains(crate::system_permission::REQUEST_SYSTEM_PERMISSION)
    {
        tools.push(crate::system_permission::tool());
    }
    if truthy(input, "decide") && !offline && !disabled.contains(name(&c.decide)) {
        tools.push(c.decide.clone());
    }
    // Local picture models: nothing leaves the computer, so offline keeps them.
    if truthy(input, "media") && !training {
        tools.extend(c.media.iter().filter(|t| !disabled.contains(name(t))).cloned());
    }
    // A clip wakes the chat later through a watch, which an incognito or
    // offline chat cannot be woken by.
    if truthy(input, "video") && !training && !incognito && !offline && !disabled.contains(name(&c.video)) {
        tools.push(c.video.clone());
    }
    if crate::automation_tool::fixes(session).is_some() {
        tools.retain(|t| crate::automation_tool::allowed_in_a_fix(name(t)));
    }
    tools
}

/// Tools whose presence or schema depends on the one chat or turn: incognito
/// (and the chat's memory setting) drops the memory, watch, completion and
/// delegation tools, a named chat drops the title tool, Orchestrate reshapes
/// `spawn_agent`, a sub-agent or a window without browser control drops
/// `browser` and `capture`.
const PER_CHAT_TOOLS: &[&str] = &[
    "remember",
    "recall_memory",
    "search_chats",
    "read_chat",
    "todos",
    crate::automation_tool::PROPOSE_AUTOMATION,
    "browser",
    "capture",
    "delegation_targets",
    "spawn_agent",
    "agent_watch",
    "set_chat_title",
    "complete_session",
    "generate_video",
    "report_experiment",
    "report_artifact",
];

/// Tools that come and go with this computer's state (a decision model or a
/// picture model loaded), the same for every chat at that moment.
const MACHINE_TOOLS: &[&str] = &[SIMULATOR, "decide", "generate_image", "edit_image", "media_models"];

/// How likely a tool is to differ between two chats' requests: 0 never (the
/// built-in tools and the chat tools every chat gets), 1 with the MCP servers
/// that are connected (and `run_code`, whose index lists them), 2 with this
/// computer's models, 3 from one chat to the next.
fn prefix_rank(tool: &Value) -> u8 {
    let n = name(tool);
    if PER_CHAT_TOOLS.contains(&n) {
        3
    } else if MACHINE_TOOLS.contains(&n) {
        2
    } else if n.starts_with("mcp__") || n == "run_code" {
        1
    } else {
        0
    }
}

/// Orders a turn's tools so the ones every chat shares come first (#4764).
///
/// A local model's prompt cache reuses only the longest prefix a new request
/// shares with the one before, and most chat templates (Qwen's among them)
/// render the tool list ahead of the system prompt. Tools that differ between
/// two chats in the middle of the list would make every new chat read the rest
/// of it again. So: the static tools in catalog order, then the MCP tools
/// sorted by name (a server's own order and the order servers connect in are
/// not ours to rely on), then those this computer's state decides, then the
/// per-chat ones. Tool order carries no meaning for the model.
pub fn cache_order(tools: &mut [Value]) {
    tools.sort_by(|a, b| {
        let (ra, rb) = (prefix_rank(a), prefix_rank(b));
        ra.cmp(&rb).then_with(|| {
            let mcp = |t: &Value| name(t).starts_with("mcp__");
            if ra == 1 && mcp(a) && mcp(b) {
                name(a).cmp(name(b))
            } else if ra == 1 {
                // `run_code` after the MCP tools it indexes.
                mcp(b).cmp(&mcp(a))
            } else {
                std::cmp::Ordering::Equal
            }
        })
    });
}

/// The simulator reservation tool's name.
pub const SIMULATOR: &str = "simulator";

/// `simulator`: one iOS simulator or Android emulator for this chat alone.
/// `SIMULATOR_TOOL` (apps/cli/src/bridge.ts) is the same tool for Claude Code.
fn simulator_tool() -> Value {
    serde_json::json!({
        "name": SIMULATOR,
        "description": "Reserve an iOS simulator or Android emulator on this computer for this chat alone, already started. Use it before testing a phone app instead of starting or picking a device yourself. reserve waits its turn when the computer runs as many as it allows, and answers with the id to name in every command. screenshot shows you its screen, in dark mode or with the largest text if you ask: use it to look at each screen you test. release gives the device back, removes your app and shuts it down: call it as soon as you finish testing.",
        "parameters": {
            "type": "object",
            "properties": {
                "action": { "type": "string", "enum": ["reserve", "screenshot", "release"] },
                "platform": { "type": "string", "enum": ["ios", "android"], "description": "For reserve." },
                "model": { "type": "string", "description": "For reserve, optional: a model such as \"iPhone 17 Pro\" or \"iPad Air\". Default: a current iPhone, or any Android device." },
                "clean": { "type": "boolean", "description": "For reserve, optional: erase the iOS device first. Slower; only when leftovers could change the result." },
                "appearance": { "type": "string", "enum": ["light", "dark"], "description": "For screenshot, optional: switch the device to this first. It stays." },
                "text_size": { "type": "string", "enum": ["normal", "largest"], "description": "For screenshot, optional: switch the device to this first. It stays." },
                "id": { "type": "string", "description": "For screenshot and release, optional: which device, by the id reserve gave. Default: all this chat reserved." }
            },
            "required": ["action"],
            "additionalProperties": false
        }
    })
}

/// The plugin check's name (#4342).
pub const VALIDATE_PLUGIN: &str = "validate_plugin";

/// `validate_plugin`: what installing a Nekko plugin folder or `.nekko` file
/// would refuse, and its level, so an agent writing one checks its own work.
fn validate_plugin_tool() -> Value {
    serde_json::json!({
        "name": VALIDATE_PLUGIN,
        "description": "Check a Nekko plugin (a folder with nekko.json, or a .nekko file) the way installing it would: returns ok, every problem that stops it installing, warnings worth fixing, and its level (style, mod or full) with the reasons. Installs nothing. Use it after each change while writing a plugin, until ok is true.",
        "parameters": {
            "type": "object",
            "properties": {
                "path": { "type": "string", "description": "The plugin's folder (holding nekko.json) or a .nekko file." }
            },
            "required": ["path"],
            "additionalProperties": false
        }
    })
}

/// The other-chats search tool's name.
pub const SEARCH_CHATS: &str = "search_chats";
/// The other-chats reading tool's name.
pub const READ_CHAT: &str = "read_chat";

/// Whether a chat's turns may read the person's other chats: on unless the
/// chat switched it off (`readOtherChats: false`), and never while incognito.
/// Incognito does not change the saved choice, so turning incognito off brings
/// it back. Sub-agents and training runs read only what they were handed.
pub fn reads_other_chats(session: &Value) -> bool {
    session.get("readOtherChats") != Some(&Value::Bool(false))
        && !truthy(session, "incognito")
        && !truthy(session, "parentSessionId")
        && !truthy(session, "trainingRunId")
}

/// `search_chats`: the person's other saved chats that use some words.
fn search_chats_tool() -> Value {
    serde_json::json!({
        "name": SEARCH_CHATS,
        "description": "Search the user's other saved chats on this computer by keywords, for something discussed, decided or made in an earlier conversation. Returns the best matching chats, newest first among equals, each with its id, title, last update and a line that matches. Read one with read_chat. Search with a few distinctive words; nothing found means no chat uses those words, so try others before saying it was never discussed.",
        "parameters": {
            "type": "object",
            "properties": {
                "query": { "type": "string", "description": "Keywords to search for, e.g. \"staging deploy\" or \"logo colours\"." }
            },
            "required": ["query"],
            "additionalProperties": false
        }
    })
}

/// `read_chat`: one of the person's other chats, as text.
fn read_chat_tool() -> Value {
    serde_json::json!({
        "name": READ_CHAT,
        "description": "Read one of the user's other saved chats by its id (from search_chats): the user's and assistant's messages, oldest first, without tool output or pictures. A long chat comes in parts; the result says which message to start from for the next part.",
        "parameters": {
            "type": "object",
            "properties": {
                "id": { "type": "string", "description": "The chat's id, as search_chats gave it." },
                "from": { "type": "integer", "minimum": 0, "description": "The message to start from (0 is the first). Leave out to start at the beginning." }
            },
            "required": ["id"],
            "additionalProperties": false
        }
    })
}

/// The to-dos and reminders tool's name (crates/nekkod/src/todos.rs runs it).
pub const TODOS: &str = "todos";

/// Whether a chat's agent gets the `todos` tool: the person's own chats only,
/// never incognito, a sub-agent, an automation, a workflow run or a goal run.
pub fn offers_todos(session: &Value) -> bool {
    turn_can_ask(session) && !truthy(session, "incognito")
}

/// `todos`: the person's to-do list in Next up, which is also how a reminder is set.
fn todos_tool() -> Value {
    serde_json::json!({
        "name": TODOS,
        "description": "The user's own to-do list (the To-dos tab of Next up), which is also how to set a reminder. When the user asks to be reminded of something, add a to-do with remind_at or remind_in_minutes: at that moment this computer notifies them, and with repeat it reminds again each time (checking it off moves it to the next time). Use it too when they ask to put something on their list, see it, change it, tick it off or remove it. Times are the user's local time. list gives ids; a to-do can nest under a parent_id.",
        "parameters": {
            "type": "object",
            "properties": {
                "action": { "type": "string", "enum": ["add", "list", "update", "complete", "delete"], "description": "add a to-do or reminder; list the open ones (include_done for all); update, complete or delete one by id." },
                "id": { "type": "string", "description": "The to-do's id, from list or add (update, complete, delete)." },
                "text": { "type": "string", "description": "What to do or be reminded of, short, as the user would write it on their list (add, update)." },
                "parent_id": { "type": "string", "description": "Add it under this to-do (add)." },
                "due": { "type": "string", "description": "The day it is due, YYYY-MM-DD. An empty string clears it." },
                "remind_at": { "type": "string", "description": "When to notify the user, local time, e.g. 2026-12-21T09:00. An empty string clears it." },
                "remind_in_minutes": { "type": "number", "description": "Instead of remind_at: notify this many minutes from now." },
                "repeat": { "type": "string", "enum": ["none", "daily", "weekdays", "weekly", "monthly", "yearly"], "description": "Repeat from its reminder or due day; none stops it repeating." },
                "every": { "type": "integer", "minimum": 1, "maximum": 99, "description": "With repeat: every this many days, weeks, months or years (2 with weekly is every other week)." },
                "include_done": { "type": "boolean", "description": "With list: include the checked-off ones." }
            },
            "required": ["action"],
            "additionalProperties": false
        }
    })
}

/// The memory search tool's name.
pub const RECALL_MEMORY: &str = "recall_memory";

/// The `recall_memory` tool: the model searches the user's memory notes in
/// its own words, for what the automatic recall on the message missed (#3276).
fn recall_memory_tool() -> Value {
    serde_json::json!({
        "name": RECALL_MEMORY,
        "description": "Search the user's long-term memory notes. Notes about the topic of a message are usually added to it already (\"# Memory recalled: <title>\"); call this when you need something about the user that is not in your context, for example their setup, people, projects or past decisions. Search with a few distinctive keywords, and try the words a note would use (notes are often written in English, whatever language the user writes in). Returns at most a few notes, a long one cut to the parts that match; nothing found means no note uses those words, so try other keywords, and do not guess.",
        "parameters": {
            "type": "object",
            "properties": {
                "query": { "type": "string", "description": "Keywords to search for, e.g. \"editor IDE\" or \"deploy staging\"." }
            },
            "required": ["query"],
            "additionalProperties": false
        }
    })
}

/// The `remember` tool: the agent saves what it learns about the user as a
/// global memory note. Offered only where the chat reads global memory, so
/// incognito and memory-off chats never write it.
fn remember_tool() -> Value {
    serde_json::json!({
        "name": "remember",
        "description": "Save something you learned about the user to long-term memory so future chats know it: who they are, their preferences, how they like to work, people and projects they mention. Save durable facts only, never secrets, credentials or things that only matter to this chat. One fact per note with a short title; to correct a note, reuse its exact title (shown as \"# Memory: <title>\" or \"# Memory recalled: <title>\" in your context) and it is replaced. Set always to true only for what applies to every conversation (their name, the language or tone they want, standing preferences): those stay in every chat. Other notes are recalled when a message is about them. The user sees a card each time you save.",
        "parameters": {
            "type": "object",
            "properties": {
                "title": { "type": "string", "description": "Short name for the fact, e.g. \"Preferred name\"." },
                "body": { "type": "string", "description": "The fact, in a sentence or two of plain language." },
                "always": { "type": "boolean", "description": "Keep this note in every chat (identity, language, standing preferences). Leave out for facts that matter only when their topic comes up." }
            },
            "required": ["title", "body"],
            "additionalProperties": false
        }
    })
}

/// `toolAllowedOffline(name)`: not an online or MCP tool, and not an agent
/// tool that can route to a cloud provider. The table is the catalog's copy of
/// `TOOL_CATEGORY_OF` and `OFFLINE_BLOCKED_AGENT_TOOLS`.
fn tool_allowed_offline(tool: &str) -> bool {
    let c = catalog();
    if tool.starts_with("mcp__") {
        return false;
    }
    // Unclassified tools are refused offline, as in the TS.
    let Some(category) = c.tool_categories.get(tool).and_then(Value::as_str) else { return false };
    category != "online" && category != "mcp" && !c.offline_blocked.iter().any(|b| b == tool)
}

/// `value.replace(/https?:\/\/\S+/gi, '[redacted]')`.
fn redact_urls(value: &str) -> String {
    let chars: Vec<char> = value.chars().collect();
    let mut out = String::with_capacity(value.len());
    let mut i = 0;
    let at = |i: usize, word: &str| -> bool {
        word.chars().enumerate().all(|(k, w)| chars.get(i + k).is_some_and(|c| c.eq_ignore_ascii_case(&w)))
    };
    while i < chars.len() {
        if at(i, "http") {
            let mut j = i + 4;
            if chars.get(j).is_some_and(|c| c.eq_ignore_ascii_case(&'s')) && at(j + 1, "://") {
                j += 1;
            }
            if at(j, "://") {
                let start = j + 3;
                let mut end = start;
                while end < chars.len() && !js::is_js_space(chars[end]) {
                    end += 1;
                }
                if end > start {
                    out.push_str("[redacted]");
                    i = end;
                    continue;
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

/// The sub-agent model preference (`orchestration.subagentModel`), unset
/// being `auto`. Mirrors `SubagentModelChoice` in packages/shared.
pub fn subagent_preference(orchestration: Option<&Value>) -> &'static str {
    match orchestration.and_then(|o| o.get("subagentModel")).and_then(Value::as_str) {
        Some("auto-same-provider") => "auto-same-provider",
        Some("auto-local") => "auto-local",
        Some("inherit") => "inherit",
        _ => "auto",
    }
}

fn subagent_preference_text(orchestration: Option<&Value>) -> &'static str {
    match subagent_preference(orchestration) {
        "auto-same-provider" => "a lighter model than this chat's, on this chat's provider",
        "auto-local" => "in Fusion, a local model when set up; otherwise a lighter model on this chat's provider",
        "inherit" => "this chat's own provider and model",
        _ => "a lighter model than this chat's, chosen by Nekko",
    }
}

/// `routingPrompt(providers, orchestration)`: ids and labels only, secrets and URLs redacted.
pub fn routing_prompt(providers: &[Value], orchestration: Option<&Value>) -> String {
    let secrets: Vec<&str> = providers
        .iter()
        .flat_map(|p| [p.get("apiKey"), p.get("baseUrl")])
        .filter_map(|v| v.and_then(Value::as_str))
        .filter(|s| !s.is_empty())
        .collect();
    let safe = |value: &str| -> String {
        let mut v = value.to_string();
        for secret in &secrets {
            v = v.replace(secret, "[redacted]");
        }
        redact_urls(&v)
    };
    let field = |p: &Value, k: &str| p.get(k).map(js::display).unwrap_or_else(|| "undefined".into());
    let enabled: Vec<Value> = providers
        .iter()
        .filter(|p| js::truthy(p.get("enabled")))
        .map(|p| serde_json::json!({ "id": safe(&field(p, "id")), "label": safe(&field(p, "label")) }))
        .collect();
    let route = orchestration.and_then(|o| o.get("delegationRoute")).filter(|v| !v.is_null()).unwrap_or(&Value::Null);
    [
        "Sub-agent routing: enabled configured providers (IDs and labels only):".to_string(),
        js::stringify(&Value::Array(enabled)),
        format!(
            "Omit provider_id and model_id to use the user's sub-agent model preference: {}. An explicit provider change requires an explicit exact model ID for that provider.",
            subagent_preference_text(orchestration)
        ),
        "Use delegation_targets to discover exact chat-model IDs on the intended provider before explicit delegation; never guess. If discovery fails, report the blocker or ask the user, not a different provider. Explicit and user-configured default routes are validated before creating a child.".into(),
        format!("Subagent capability target: {}. Automatic picks never exceed the parent tier.", orchestration.and_then(|o| o.get("subagentTier")).and_then(Value::as_str).unwrap_or("smaller")),
        format!(
            "User-selected delegation default: {}. When set, omitted routing arguments use this route, not the parent. Explicit arguments override it.",
            safe(&js::stringify(route))
        ),
        "Only Fusion (both autoModel and autoProviderSwitch enabled on this chat) allows changing provider, including explicit targets and saved routes. Auto alone stays on the chat provider. There is no fallback to another provider or model on failure. Keep sensitive work on the intended provider; do not switch to a cloud provider to bypass a local failure. Incognito delegation is unavailable because child sessions are persisted.".into(),
    ]
    .join("\n")
}

/// `orchestrationPromptHint(o)`.
fn orchestration_hint(o: &Value) -> String {
    let strat = strategy(o.get("strategy"));
    let hint = strat.get("promptHint").and_then(Value::as_str).unwrap_or_default();
    if strat.get("allowsSpawn") != Some(&Value::Bool(true)) || hint.is_empty() {
        return String::new();
    }
    let shown = |k: &str| o.get(k).map(js::display).unwrap_or_else(|| "undefined".into());
    let one = o.get("maxDepth").and_then(Value::as_f64) == Some(1.0);
    format!(
        "{hint} Keep concurrent sub-agents to about {} at a time, and don't nest deeper than {} level{}.",
        shown("maxParallel"),
        shown("maxDepth"),
        if one { "" } else { "s" }
    )
}

/// `turnSystemPrompt(input)`. `input` is the TS `TurnPromptInput`:
/// `workspaces`, `tools`, `settings`, `sandbox`, `executionMode`,
/// `worktreeNotices`, `contextBlock`, `platform`.
/// ` (repository github:owner/name)` for a folder cloned from a git provider
/// (#2404), so the model can match "the app repo" to its folder; else empty.
pub fn repo_suffix(workspace: &Value) -> String {
    let repo = &workspace["repo"];
    match (repo["provider"].as_str(), repo["fullName"].as_str()) {
        (Some(p), Some(full)) if !full.is_empty() => format!(" (repository {p}:{full})"),
        _ => String::new(),
    }
}

/// Applies to the agent's use of tools, not to ordinary local git operations.
pub const HYPERGATE_GITHUB: &str = "GitHub access for this chat goes through Hypergate, starting with the first read. Use its GitHub tools if offered. Treat repository examples such as `gh issue list` as shorthand, not permission to run bare gh. For CLI access, use Hypergate's clis_list and credentials_list; run `hypergate run --agent nekko-agent --with <allowed-github-credential-id> -- <reported-gh-path> ...`. For a GitHub fetch or push, use HTTPS with the scoped gh credential helper, not the SSH remote or a cached login. Local git status, diff and commits need no gateway. If the gateway or grant is unavailable, report it and request access in Hypergate; do not try a direct API call, sign in separately, or retrieve a raw token.";

/// Every other login while paired (#5299): Fly, Vercel, cloud CLIs and API keys come from the
/// vault too, so the agent never hands the user a sign-in command to run.
pub const HYPERGATE_LOGINS: &str = "Other CLI logins and API keys (Fly, Vercel, Supabase, Cloudflare, Docker, model providers and the like) also come from Hypergate's vault. Before a command that needs one, check credentials_list and run it as `hypergate run --agent nekko-agent --with <credential-id> -- <command> ...`. Never sign a CLI in (`fly auth login`, `vercel login`, ...), and never ask the user to run a sign-in command or paste a token. When a sign-in is needed for npm or GitHub, call login_request with that service and a short reason: Hypergate opens its window with a prompt that installs what is missing and runs the sign-in, so tell the user to finish it there and continue once they say it is done. Never store an npm publish token anywhere: releases publish from CI through npm trusted publishing (OIDC), and a package's first version uses the npm session Hypergate holds after that sign-in, through `hypergate run --agent nekko-agent -- npm publish ...` and then `npm trust ...` the same way. If Hypergate offers no login_request tool, ask the user for their own interactive `npm login` with 2FA instead. If the credential exists but is not allowed, call credential_request and give the user its URL. If Hypergate has none for that service, ask the user to add it in Hypergate's Credentials (name the service, for example Fly) and allow it for Nekko Agent, then continue once they say it is there.";

pub fn turn_system_prompt(input: &Value) -> String {
    let c = catalog();
    let settings = input.get("settings").unwrap_or(&Value::Null);
    let sandbox = truthy(input, "sandbox");
    let tool_names: Vec<&str> =
        input.get("tools").and_then(Value::as_array).map(|a| a.iter().map(name).collect()).unwrap_or_default();
    let has = |n: &str| tool_names.contains(&n);
    let workspaces: Vec<Workspace> = input
        .get("workspaces")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .map(|w| Workspace {
                    name: format!(
                        "{}{}",
                        w.get("name").map(js::display).unwrap_or_else(|| "undefined".into()),
                        repo_suffix(w)
                    ),
                    path: w.get("path").map(js::display).unwrap_or_else(|| "undefined".into()),
                })
                .collect()
        })
        .unwrap_or_default();
    let str_of = |k: &str| settings.get(k).and_then(Value::as_str);
    let own = if sandbox { Some(c.sandbox_instructions.as_str()) } else { str_of("systemInstructions") };
    let watch = has("agent_watch").then_some(c.agent_watch_instructions.as_str());
    // A chat that looks into a stopped automation is told so even where it has no
    // tool to draft with (another agent's app): it then says the fix in words.
    let automations = if input.get("automationFix").is_some_and(Value::is_object) {
        Some(crate::automation_tool::FIX_INSTRUCTIONS)
    } else {
        has(crate::automation_tool::PROPOSE_AUTOMATION).then_some(crate::automation_tool::AUTOMATION_INSTRUCTIONS)
    };
    // The saved prompts this chat picked (`Session.savedPromptIds`), in the order picked;
    // an id that no longer names a saved prompt adds nothing.
    // A sandbox chat reads nothing of the user's own text, as with `systemInstructions`.
    let saved_prompts = if sandbox {
        String::new()
    } else {
        saved_prompt_bodies(input.get("savedPromptIds"), settings.get("prompts")).join("\n\n")
    };
    // The saved skills this chat always runs (`Session.approachSkills`), resolved to their text by the
    // daemon when it admits the turn, in the order picked; a sandbox chat gets none, like saved prompts.
    let approach_skills =
        if sandbox { String::new() } else { skill_texts(settings.get("approachSkills")).join("\n\n") };
    let tracking = if sandbox { String::new() } else { work_tracking(settings) };
    let paired = !sandbox && settings["hypergateEnabled"].as_bool() == Some(true);
    let github = paired.then_some(HYPERGATE_GITHUB);
    let logins = paired.then_some(HYPERGATE_LOGINS);
    let instructions = [
        own,
        watch,
        automations,
        Some(approach_skills.as_str()),
        Some(saved_prompts.as_str()),
        Some(tracking.as_str()),
        github,
        logins,
    ]
    .into_iter()
    .flatten()
    .filter(|s| !s.is_empty())
    .collect::<Vec<_>>()
    .join("\n\n");
    let wrapper = if sandbox {
        c.default_turn_wrapper.as_str()
    } else {
        match settings.get("turnWrapper") {
            Some(Value::String(s)) => s.as_str(),
            _ => c.default_turn_wrapper.as_str(),
        }
    };
    let about = if sandbox { None } else { str_of("aboutUser") };
    let checkout = if sandbox {
        "This chat executes in an isolated container on copied folders, not a host checkout.".to_string()
    } else if input.get("executionMode").and_then(Value::as_str) == Some("unified") {
        "This chat uses the project\u{2019}s current Git branch, including local changes.".to_string()
    } else {
        input
            .get("worktreeNotices")
            .and_then(Value::as_array)
            .map(|a| a.iter().map(js::display).collect::<Vec<_>>().join("\n"))
            .unwrap_or_default()
    };
    let hint = if has("spawn_agent") {
        let orchestration = match settings.get("orchestration") {
            Some(o) if !o.is_null() => o,
            _ => &c.default_orchestration,
        };
        let providers = settings.get("providers").and_then(Value::as_array).cloned().unwrap_or_default();
        format!(
            "{}\n\n{}",
            orchestration_hint(orchestration),
            routing_prompt(&providers, settings.get("orchestration").filter(|v| !v.is_null()))
        )
    } else {
        String::new()
    };
    let block = input.get("contextBlock").and_then(Value::as_str).unwrap_or_default();
    let platform = input.get("platform").and_then(Value::as_str).unwrap_or_default();
    build_system_prompt(&PromptContext {
        workspaces: &workspaces,
        context_block: block,
        platform,
        orchestration_hint: &hint,
        can_ask: has(name(&c.ask_user)),
        can_plan: has(name(&c.update_plan)),
        system_instructions: Some(&instructions),
        model_instructions: if sandbox { None } else { str_of("modelSystemInstructions") },
        turn_wrapper: Some(wrapper),
        about_user: about,
        checkout_notice: Some(&checkout),
        // Absent (or `auto`, unresolved): the full prompt, as before profiles.
        optimized: input["optimizedPrompt"] == true,
        profile: input
            .get("promptProfile")
            .and_then(Value::as_str)
            .and_then(nekko_context::PromptProfile::parse)
            .unwrap_or_default(),
    })
}

/// The most bytes one picked skill template or saved prompt body adds to the system prompt.
pub const MAX_PICKED_TEXT: usize = 16 * 1024;
/// The most bytes all of a chat's picked skills and prompts add together.
pub const MAX_PICKED_TOTAL: usize = 64 * 1024;
/// What a cut text ends with.
pub const CUT_MARKER: &str = "\n[Cut here: this text was longer than the limit.]";

/// `text` cut to at most `max` bytes (at a character boundary) with [`CUT_MARKER`] after it, or as it is.
pub fn cap_text(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_string();
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{CUT_MARKER}", text[..end].trim_end())
}

/// Hold a chat's picked skills (`template`) and then its saved prompts (`body`), in pick order, to
/// [`MAX_PICKED_TEXT`] each and [`MAX_PICKED_TOTAL`] together: a longer text is cut with a marker, and
/// one that no longer fits at all is dropped. Returns a line for each cut, for the log.
pub fn limit_picked(skills: &mut Vec<Value>, prompts: &mut Vec<Value>) -> Vec<String> {
    let mut notes = Vec::new();
    let mut used = 0usize;
    for (items, field, kind) in [(skills, "template", "skill"), (prompts, "body", "saved prompt")] {
        let mut kept = Vec::with_capacity(items.len());
        for mut item in std::mem::take(items) {
            let name = item.get("name").and_then(Value::as_str).unwrap_or("?").to_string();
            let text = item.get(field).and_then(Value::as_str).unwrap_or_default().to_string();
            let room = MAX_PICKED_TOTAL.saturating_sub(used).min(MAX_PICKED_TEXT);
            if room == 0 {
                notes.push(format!("{kind} \"{name}\" left out: the picked texts are over {MAX_PICKED_TOTAL} bytes"));
                continue;
            }
            let capped = cap_text(&text, room);
            if capped.len() != text.len() {
                notes.push(format!("{kind} \"{name}\" cut from {} to {room} bytes", text.len()));
            }
            used += capped.len().min(room);
            item[field] = Value::String(capped);
            kept.push(item);
        }
        *items = kept;
    }
    notes
}

/// The skills a chat picked by name (`Session.approachSkills`), as `{ name, template }`, in the order
/// picked and each once. `defs` is the user's skill library (name, template, kind); a name it lacks,
/// a goal skill and a skill with no template are skipped.
pub fn picked_skills(names: Option<&Value>, defs: &[Value]) -> Vec<Value> {
    let Some(names) = names.and_then(Value::as_array) else { return Vec::new() };
    let mut out: Vec<Value> = Vec::new();
    for name in names.iter().filter_map(Value::as_str) {
        if out.iter().any(|s| s.get("name").and_then(Value::as_str) == Some(name)) {
            continue;
        }
        let def = defs.iter().find(|d| d.get("name").and_then(Value::as_str) == Some(name));
        let template = def
            .filter(|d| d.get("kind").and_then(Value::as_str) != Some("goal"))
            .and_then(|d| d.get("template"))
            .and_then(Value::as_str)
            .map(str::trim_end)
            .filter(|t| !t.trim().is_empty());
        if let Some(template) = template {
            out.push(serde_json::json!({ "name": name, "template": template }));
        }
    }
    out
}

/// The text of the skills [`picked_skills`] resolved, in order, each template once.
fn skill_texts(skills: Option<&Value>) -> Vec<&str> {
    let mut out: Vec<&str> = Vec::new();
    for t in skills
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|s| s.get("template"))
        .filter_map(Value::as_str)
    {
        if !t.trim().is_empty() && !out.contains(&t) {
            out.push(t);
        }
    }
    out
}

/// The saved prompts (`AppSettings.prompts`) whose ids a chat picked, whole, in the
/// order picked and each once. Unknown ids are skipped.
pub fn picked_prompts(ids: Option<&Value>, prompts: Option<&Value>) -> Vec<Value> {
    let (Some(ids), Some(prompts)) = (ids.and_then(Value::as_array), prompts.and_then(Value::as_array)) else {
        return Vec::new();
    };
    let mut out: Vec<Value> = Vec::new();
    for id in ids.iter().filter_map(Value::as_str) {
        if out.iter().any(|p| p.get("id").and_then(Value::as_str) == Some(id)) {
            continue;
        }
        if let Some(p) = prompts.iter().find(|p| p.get("id").and_then(Value::as_str) == Some(id)) {
            out.push(p.clone());
        }
    }
    out
}

/// The bodies of the saved prompts (`AppSettings.prompts`) whose ids a chat
/// picked, in the order picked and each once. Unknown ids and blank bodies are skipped.
pub fn saved_prompt_bodies<'a>(ids: Option<&Value>, prompts: Option<&'a Value>) -> Vec<&'a str> {
    let (Some(ids), Some(prompts)) = (ids.and_then(Value::as_array), prompts.and_then(Value::as_array)) else {
        return Vec::new();
    };
    let mut seen: Vec<&str> = Vec::new();
    let mut out = Vec::new();
    for id in ids.iter().filter_map(Value::as_str) {
        if seen.contains(&id) {
            continue;
        }
        seen.push(id);
        let body = prompts
            .iter()
            .find(|p| p.get("id").and_then(Value::as_str) == Some(id))
            .and_then(|p| p.get("body"))
            .and_then(Value::as_str);
        if let Some(body) = body.map(str::trim).filter(|b| !b.is_empty()) {
            out.push(body);
        }
    }
    out
}

/// The work tracking preferences from Settings > Project management and Pull
/// requests, one line per explicit choice. Unset choices add nothing, so the
/// prompt's defaults apply: file and link an issue, ask before including.
pub fn work_tracking(settings: &Value) -> String {
    let pick = |group: &str, key: &str, on: &str, off: &str| -> Option<String> {
        match settings.pointer(&format!("/{group}/{key}")) {
            Some(Value::Bool(true)) if !on.is_empty() => Some(format!("- {on}")),
            Some(Value::Bool(false)) => Some(format!("- {off}")),
            _ => None,
        }
    };
    let lines: Vec<String> = [
        pick(
            "projectManagement",
            "createIssue",
            "",
            "Do not file an issue for each change; link an existing issue only when the user names one.",
        ),
        pick(
            "projectManagement",
            "includePrompt",
            "Include the user's prompt in new issues.",
            "Leave the user's prompt out of issues.",
        ),
        pick(
            "projectManagement",
            "includeScreenshots",
            "Include relevant user-sent screenshots in new issues.",
            "Leave user-sent screenshots out of issues.",
        ),
        pick(
            "projectManagement",
            "includeContext",
            "Include other relevant chat context (attachments, logs, a short summary) in new issues.",
            "Leave other chat context out of issues.",
        ),
        pick("pullRequests", "linkIssue", "", "Do not link PRs to issues."),
        pick(
            "pullRequests",
            "includePrompt",
            "Include the user's prompt in PR descriptions.",
            "Leave the user's prompt out of PR descriptions.",
        ),
        pick(
            "pullRequests",
            "includeScreenshots",
            "Include relevant user-sent screenshots in PR descriptions.",
            "Leave user-sent screenshots out of PR descriptions.",
        ),
    ]
    .into_iter()
    .flatten()
    .collect();
    if lines.is_empty() {
        return String::new();
    }
    format!(
        "Work tracking preferences (Settings > Project management and Pull requests; they override the defaults):\n{}",
        lines.join("\n")
    )
}

/// `hostToolApproval(name, mode, sandboxMode)`: whether a tool the turn runs
/// indirectly (a sub-agent, an MCP call) asks the user first, and the reason
/// the prompt shows. `None` when it runs without asking.
pub fn host_tool_approval(name: &str, mode: Option<&str>, sandbox_mode: Option<&str>) -> Option<String> {
    let indirect = name == "spawn_agent" || name.starts_with("mcp__");
    if !indirect || (mode != Some("ask") && sandbox_mode != Some("ask-everything")) {
        return None;
    }
    Some(if name == "spawn_agent" { "Delegate work to a sub-agent".into() } else { format!("Call {name}") })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_urls_like_the_regex() {
        assert_eq!(redact_urls("see https://a.b/c d"), "see [redacted] d");
        assert_eq!(redact_urls("HTTP://X and http:// alone"), "[redacted] and http:// alone");
        assert_eq!(redact_urls("httpss://x"), "httpss://x");
        assert_eq!(redact_urls("(http://x.y/z)"), "([redacted]");
    }

    #[test]
    fn picked_texts_are_held_to_the_size_limits() {
        let big = |n: usize| "x".repeat(n);
        let mut skills = vec![
            serde_json::json!({ "name": "long", "template": big(MAX_PICKED_TEXT + 100) }),
            serde_json::json!({ "name": "short", "template": "Make a plan." }),
        ];
        let mut prompts = vec![serde_json::json!({ "id": "p", "name": "P", "body": "Be brief." })];
        let notes = limit_picked(&mut skills, &mut prompts);
        assert_eq!(notes.len(), 1);
        let long = skills[0]["template"].as_str().unwrap();
        assert!(long.ends_with(CUT_MARKER) && long.len() <= MAX_PICKED_TEXT + CUT_MARKER.len());
        assert_eq!(skills[1]["template"], "Make a plan.");
        assert_eq!(prompts[0]["body"], "Be brief.");

        // Together they stop at the total: four full-size texts fill it, the next is dropped.
        let mut many: Vec<Value> =
            (0..5).map(|i| serde_json::json!({ "name": format!("s{i}"), "template": big(MAX_PICKED_TEXT) })).collect();
        let mut more = vec![serde_json::json!({ "id": "p", "name": "P", "body": "Be brief." })];
        let notes = limit_picked(&mut many, &mut more);
        assert_eq!(many.len(), 4);
        assert!(more.is_empty(), "nothing fits after the total");
        assert_eq!(notes.len(), 2);
        let total: usize = many.iter().map(|m| m["template"].as_str().unwrap().len()).sum();
        assert!(total <= MAX_PICKED_TOTAL);

        // A cut never splits a character.
        let accents = "é".repeat(MAX_PICKED_TEXT);
        assert!(std::str::from_utf8(cap_text(&accents, MAX_PICKED_TEXT).as_bytes()).is_ok());
        assert_eq!(cap_text("short", 10), "short");
    }

    #[test]
    fn picked_skills_reach_the_system_prompt_once_and_in_order() {
        let defs = serde_json::json!([
            { "name": "review", "template": "Review the change.\n\n", "kind": "prompt" },
            { "name": "plan", "template": "Make a plan.", "kind": "prompt" },
            { "name": "goal", "template": "/goal ", "kind": "goal" },
            { "name": "empty", "template": "  " }
        ]);
        let defs = defs.as_array().unwrap().clone();
        let picked =
            picked_skills(Some(&serde_json::json!(["plan", "gone", "review", "plan", "goal", "empty"])), &defs);
        assert_eq!(
            picked,
            vec![
                serde_json::json!({ "name": "plan", "template": "Make a plan." }),
                serde_json::json!({ "name": "review", "template": "Review the change." }),
            ]
        );
        let prompt = |sandbox: bool| {
            turn_system_prompt(&serde_json::json!({ "settings": { "approachSkills": picked }, "sandbox": sandbox }))
        };
        let text = prompt(false);
        assert_eq!(text.matches("Make a plan.").count(), 1);
        assert_eq!(text.matches("Review the change.").count(), 1);
        assert!(text.find("Make a plan.") < text.find("Review the change."), "in the order picked");
        assert!(!prompt(true).contains("Make a plan."), "a Sandbox chat gets none");
        assert!(!turn_system_prompt(&serde_json::json!({})).contains("Make a plan."));
        assert!(picked_skills(None, &defs).is_empty());
    }

    #[test]
    fn picked_saved_prompts_reach_the_system_prompt() {
        let prompts =
            serde_json::json!([{"id":"a","name":"A","body":"Be brief."},{"id":"b","name":"B","body":"Cite sources."}]);
        let picked = picked_prompts(Some(&serde_json::json!(["b", "b", "gone"])), Some(&prompts));
        assert_eq!(picked.len(), 1);
        let turn = |sandbox: bool| {
            turn_system_prompt(&serde_json::json!({
                "settings": { "prompts": picked }, "savedPromptIds": ["b"], "sandbox": sandbox,
            }))
        };
        assert!(turn(false).contains("Cite sources."));
        assert!(!turn(false).contains("Be brief."));
        assert!(!turn(true).contains("Cite sources."));
    }

    #[test]
    fn saved_prompts_follow_the_chat_s_picks() {
        let prompts = serde_json::json!([{"id":"a","name":"A","body":" Be brief. "},{"id":"b","name":"B","body":"Cite sources."},{"id":"c","name":"C","body":"  "}]);
        let ids = serde_json::json!(["b", "gone", "a", "b", "c"]);
        assert_eq!(saved_prompt_bodies(Some(&ids), Some(&prompts)), vec!["Cite sources.", "Be brief."]);
        assert!(saved_prompt_bodies(None, Some(&prompts)).is_empty());
        assert!(saved_prompt_bodies(Some(&ids), None).is_empty());
    }

    #[test]
    fn work_tracking_states_only_explicit_choices() {
        assert_eq!(work_tracking(&serde_json::json!({})), "");
        // Defaults spelled out add nothing: the prompt already files and links issues.
        let on =
            serde_json::json!({ "projectManagement": { "createIssue": true }, "pullRequests": { "linkIssue": true } });
        assert_eq!(work_tracking(&on), "");
        let t = work_tracking(&serde_json::json!({
            "projectManagement": { "createIssue": false, "includePrompt": true, "includeScreenshots": false },
            "pullRequests": { "includeScreenshots": true },
        }));
        assert!(t.starts_with("Work tracking preferences"));
        assert!(t.contains("- Do not file an issue for each change"));
        assert!(t.contains("- Include the user's prompt in new issues."));
        assert!(t.contains("- Leave user-sent screenshots out of issues."));
        assert!(t.contains("- Include relevant user-sent screenshots in PR descriptions."));
        assert!(!t.contains("chat context"));
        let turn = turn_system_prompt(&serde_json::json!({ "settings": { "pullRequests": { "linkIssue": false } } }));
        assert!(turn.contains("- Do not link PRs to issues."));
    }

    #[test]
    fn paired_github_guidance_precedes_any_tool_result() {
        for profile in ["small", "medium", "large"] {
            let mut input = serde_json::json!({ "promptProfile": profile, "tools": [], "settings": {} });
            assert!(!turn_system_prompt(&input).contains(HYPERGATE_GITHUB));
            input["settings"]["hypergateEnabled"] = serde_json::json!(true);
            let paired = turn_system_prompt(&input);
            assert!(paired.contains("hypergate run --agent nekko-agent --with <allowed-github-credential-id>"));
            assert!(!paired.contains("gh auth login"));
            assert!(paired.contains(HYPERGATE_LOGINS));
            input["sandbox"] = serde_json::json!(true);
            assert!(!turn_system_prompt(&input).contains(HYPERGATE_GITHUB));
            assert!(!turn_system_prompt(&input).contains(HYPERGATE_LOGINS));
        }
    }

    #[test]
    fn exact_model_guidance_adds_one_section_without_changing_any_other_directive() {
        let model_section = "Model-specific guidance (does not override other instructions):\nUse short headings.\n";
        let c = catalog();
        for profile in ["small", "medium", "large"] {
            let mut input = serde_json::json!({
                "promptProfile": profile,
                "tools": [c.ask_user, c.update_plan, { "function": { "name": "agent_watch" } }],
                "settings": {
                    "systemInstructions": "Keep test reports.",
                    "turnWrapper": "Check the result.",
                    "pullRequests": { "linkIssue": false }
                },
                "contextBlock": "Always read the project guide."
            });
            let ordinary = turn_system_prompt(&input);
            input["settings"]["modelSystemInstructions"] = serde_json::json!(" Use short headings. ");
            let composed = turn_system_prompt(&input);
            assert_eq!(composed.matches(model_section).count(), 1);
            assert_eq!(composed.replace(model_section, ""), ordinary);
            assert!(composed.contains("Keep test reports."));
            assert!(composed.contains("Do not link PRs to issues."));
            assert!(composed.contains("Server instructions for this user turn:\nCheck the result."));
            assert!(composed.contains("Always read the project guide."));
            input["sandbox"] = serde_json::json!(true);
            assert!(!turn_system_prompt(&input).contains("Use short headings."));
        }
    }

    #[test]
    fn delegation_guidance_matches_the_leads_role() {
        let prompt = |strategy: &str| {
            let orchestration = serde_json::json!({"strategy":strategy, "maxDepth":2,"maxParallel":3});
            let tools = turn_tools(&serde_json::json!({"orchestration":orchestration}));
            turn_system_prompt(&serde_json::json!({"tools":tools,"settings":{"orchestration":orchestration}}))
        };
        assert!(prompt("balanced").contains("Prefer delegating work"));
        let swarm = prompt("swarm");
        assert!(swarm.contains("Only coordinate"));
        assert!(swarm.contains("about 3 at a time"));
        assert!(!prompt("solo").contains("Delegation:"));
        let failure = crate::delegate::delegation_failure("call", "route unavailable", true);
        let result: serde_json::Value = serde_json::from_str(failure["output"].as_str().unwrap()).unwrap();
        assert!(result["recovery"].as_str().unwrap().contains("Do not take over"));
        assert_eq!(result["fallbackUsed"], false);
    }

    fn names(input: serde_json::Value) -> Vec<String> {
        turn_tools(&input).iter().map(|t| name(t).to_string()).collect()
    }

    fn ordered(input: serde_json::Value) -> Vec<String> {
        let mut tools = turn_tools(&input);
        cache_order(&mut tools);
        tools.iter().map(|t| name(t).to_string()).collect()
    }

    #[test]
    fn tools_every_chat_shares_come_first_and_mcp_tools_in_name_order() {
        let mcp = |n: &str| serde_json::json!({ "name": format!("mcp__{n}"), "description": n, "parameters": {} });
        // Unsorted, as servers list them and connect.
        let servers = serde_json::json!([mcp("zeta__write"), mcp("alpha__read"), mcp("zeta__list")]);
        let input = |session: serde_json::Value| serde_json::json!({ "session": session, "mcpTools": servers, "allowBrowserControl": true, "decide": true, "media": true, "video": true });
        let plain = ordered(input(serde_json::json!({ "id": "a", "titleAuto": true })));
        let hidden = ordered(input(serde_json::json!({ "id": "b", "titleAuto": true, "incognito": true })));
        let named = ordered(input(serde_json::json!({ "id": "c", "titleAuto": false, "orchestrate": true })));
        let at = |list: &[String], n: &str| list.iter().position(|t| t == n).unwrap_or_else(|| panic!("{n}: {list:?}"));
        // The static tools keep the catalog's order, then MCP sorted, then this
        // computer's, then the per-chat ones.
        assert_eq!(plain[0], "read_file");
        let mcp_names: Vec<&String> = plain.iter().filter(|t| t.starts_with("mcp__")).collect();
        assert_eq!(mcp_names, ["mcp__alpha__read", "mcp__zeta__list", "mcp__zeta__write"]);
        for (before, after) in [
            ("bash", "mcp__alpha__read"),
            ("update_plan", "mcp__alpha__read"),
            ("ask_user", "mcp__alpha__read"),
            ("mcp__zeta__write", "decide"),
            ("generate_image", "browser"),
            ("decide", "spawn_agent"),
        ] {
            assert!(at(&plain, before) < at(&plain, after), "{before} before {after}: {plain:?}");
        }
        // Three chats that differ in incognito, title and Orchestrate share
        // everything up to the per-chat tools.
        let shared = at(&plain, "browser");
        assert!(PER_CHAT_TOOLS.contains(&plain[shared].as_str()));
        assert_eq!(plain[..shared], hidden[..shared], "{plain:?}\n{hidden:?}");
        assert_eq!(plain[..shared], named[..shared], "{plain:?}\n{named:?}");
        assert_ne!(plain, hidden, "the chats do differ, at the end");
        // Ordering twice changes nothing.
        let mut tools = turn_tools(&input(serde_json::json!({ "id": "a" })));
        cache_order(&mut tools);
        let once = tools.clone();
        cache_order(&mut tools);
        assert_eq!(tools, once);
    }

    #[test]
    fn spawn_capability_schema_is_optional_and_scoped_to_orchestrate() {
        let spawn = |input| turn_tools(&input).into_iter().find(|t| name(t) == "spawn_agent");
        let plain = spawn(serde_json::json!({})).unwrap();
        assert!(plain["parameters"]["properties"].get("capability").is_none());
        for flag in [serde_json::json!(false), serde_json::json!("true")] {
            assert_eq!(spawn(serde_json::json!({"session":{"orchestrate":flag}})), Some(plain.clone()));
        }
        let mut offered = spawn(serde_json::json!({"session":{"orchestrate":true}})).unwrap();
        let capability = offered["parameters"]["properties"].as_object_mut().unwrap().remove("capability").unwrap();
        assert_eq!(capability["enum"], serde_json::json!(["small", "medium", "large"]));
        assert_eq!(offered, plain, "nothing else about the spawn tool changes");
        assert!(spawn(serde_json::json!({"session":{"orchestrate":true}, "noTools":true})).is_none());
        assert!(spawn(serde_json::json!({"session":{"orchestrate":true}, "offline":true})).is_none());
        assert!(
            spawn(serde_json::json!({"session":{"orchestrate":true}, "orchestration":{"strategy":"solo"}})).is_none()
        );
    }

    #[test]
    fn picture_tools_come_only_with_a_ready_picture_model() {
        let session = serde_json::json!({ "id": "s" });
        let without = names(serde_json::json!({ "session": session }));
        assert!(!without.iter().any(|n| n == "generate_image"), "{without:?}");
        let with = names(serde_json::json!({ "session": session, "media": true }));
        for tool in ["generate_image", "edit_image", "media_models"] {
            assert!(with.iter().any(|n| n == tool), "{tool}: {with:?}");
        }
        // Local models: an offline chat keeps them.
        let offline = names(serde_json::json!({ "session": session, "media": true, "offline": true }));
        assert!(offline.iter().any(|n| n == "generate_image"), "{offline:?}");
        // The chat's own tool switches still apply.
        let off = serde_json::json!({ "id": "s", "disabledTools": ["edit_image"] });
        let some = names(serde_json::json!({ "session": off, "media": true }));
        assert!(some.iter().any(|n| n == "generate_image") && !some.iter().any(|n| n == "edit_image"), "{some:?}");
        // The clip tool comes with a ready video model, never in incognito.
        let clip = names(serde_json::json!({ "session": session, "video": true }));
        assert!(clip.iter().any(|n| n == "generate_video") && !clip.iter().any(|n| n == "generate_image"), "{clip:?}");
        let hidden = serde_json::json!({ "id": "s", "incognito": true });
        assert!(!names(serde_json::json!({ "session": hidden, "video": true })).iter().any(|n| n == "generate_video"));
        assert!(
            !names(serde_json::json!({ "session": session, "video": true, "offline": true }))
                .iter()
                .any(|n| n == "generate_video")
        );
        // A tools-off turn gets none.
        assert!(
            !names(serde_json::json!({ "session": session, "media": true, "noTools": true }))
                .iter()
                .any(|n| n == "generate_image")
        );
    }
}
