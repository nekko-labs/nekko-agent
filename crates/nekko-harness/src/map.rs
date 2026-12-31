//! Claude Code's stream-json, line by line, as Nekko's agent events
//! (`AgentEvent`, packages/shared/src/chat.ts) and transcript messages
//! (`ChatMessage`), so a Claude Agent chat streams, stores, searches and
//! syncs like any other.
//!
//! | Claude Code | Nekko |
//! |---|---|
//! | `system/init` | [`Mapped::Init`] (session id, model, MCP servers) |
//! | `stream_event` `text_delta` / `thinking_delta` | `text` / `reasoning` |
//! | `assistant` text or thinking not streamed as deltas | `text` / `reasoning` |
//! | `assistant` `tool_use` | `tool_call` (`executedBy: claude-code`) |
//! | the step's last block, before its tool results | assistant message, `step` |
//! | `user` `tool_result` | tool message, `tool_result` |
//! | a main-thread `Agent` / `Task` call | `tool_call` named `spawn_agent` (the delegation row every client has), [`Subagent::Started`] |
//! | `parent_tool_use_id` set (a sub-agent's own lines) | [`Subagent::Line`], for the child chat's own mapper |
//! | the delegating call's `tool_result`, or `system/task_notification` for a background one | [`Subagent::Ended`] |
//! | `system/api_retry` | `retry` |
//! | `system/status` `compacting`, then `status: null` with `compact_result` | `claude_code_compacting` (`running`, then `done` or `failed`) |
//! | `system/hook_started`, `system/status` `requesting`, `system/thinking_tokens` | `claude_code_phase` (`hooks`, `requesting`, `thinking`), once per change |
//! | `message_delta` with `stop_reason` `end_turn` | `claude_code_phase` `finishing`: the answer is written, `result` comes after Claude Code's own post-turn summary |
//! | `system/permission_denied` | the call's `tool_result` marked `denied` |
//! | `assistant` with `is_api_error_message` | `error` |
//! | `command_lifecycle` (a message Nekko wrote, queued / started / completed), its `isReplay` echo | [`Mapped::Command`] |
//! | a main-thread `TodoWrite` / `TaskCreate` / `TaskUpdate` that succeeded | [`Mapped::Plan`], after its `tool_result` (crate::plan) |
//! | `result` | [`Mapped::End`]; then [`Mapper::finish`] gives `usage` + `done`, or `error` |
//! | main-thread `assistant` `message.usage`, `result.modelUsage[model].contextWindow` | [`TurnEnd::context`] (what the context gauge shows) |
//! | `result` `terminal_reason: aborted_*` | an interrupted turn, not a failure |
//! | `system/compact_boundary`, then the `isSynthetic` user message with the summary | a `compaction` message (the "Conversation compacted" divider); `post_tokens` becomes the context's `used` |
//!
//! With `--include-partial-messages` text arrives twice: as deltas, then as
//! the complete `assistant` block. A message whose deltas were seen is not
//! sent again; one that never streamed (an older CLI, a resumed turn) is sent
//! whole.

use crate::plan::{PLAN_TOOLS, PlanCall, plan_call};
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};

/// The message a user's Stop ends the turn with, as Nekko's own loop does.
pub const USER_STOPPED: &str = "Stopped";

/// What Claude Code says when it has no sign-in, reworded for Nekko.
const SIGNED_OUT: &str = "Claude Code is not signed in. Open a terminal, run `claude` and sign in with /login, then send your message again.";

static COUNTER: AtomicU64 = AtomicU64::new(0);

fn base36(mut n: u64) -> String {
    const D: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut out = Vec::new();
    loop {
        out.push(D[(n % 36) as usize]);
        n /= 36;
        if n == 0 {
            break;
        }
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

/// `msg_<time base36>_<counter>`, the shape Nekko's loop gives its messages.
pub(crate) fn new_id() -> String {
    let n = COUNTER.fetch_add(1, Ordering::Relaxed) + 1;
    format!("msg_{}_h{n}", base36(nekko_js::now_ms()))
}

fn str_at<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

/// The tools Claude Code delegates with: `Agent`, and `Task` on older versions.
const DELEGATION_TOOLS: [&str; 2] = ["Agent", "Task"];
/// What they are called here, so their row is the one a Nekko delegation gets.
const DELEGATE_AS: &str = "spawn_agent";
/// How Claude Code's `Agent` result begins for a sub-agent it runs in the background.
const ASYNC_LAUNCHED: &str = "Async agent launched";
/// The tool Claude Code messages a sub-agent with, waking it when it had ended.
const MESSAGE_TOOL: &str = "SendMessage";

/// A sub-agent's part of the stream. Claude Code runs it inside the chat's
/// session, so nothing else tells Nekko it exists: the daemon turns these into
/// a child chat, which every client already lists, opens and nests.
#[derive(Debug, Clone, PartialEq)]
pub enum Subagent {
    Started {
        call_id: String,
        title: String,
        task: String,
        background: bool,
    },
    /// Claude Code moved it to the background after it started: `task_started`
    /// with `is_backgrounded`, or an `Agent` result saying it launched
    /// asynchronously. That is every `Agent` call when sub-agents run in the
    /// background by default, with no `run_in_background` in the call. It
    /// outlives the turn that started it, until its `task_notification` (#2645).
    Backgrounded {
        call_id: String,
    },
    /// One of its stream-json lines, unmarked, ready for a [`Mapper`] of its own.
    Line {
        call_id: String,
        line: Value,
    },
    /// A `SendMessage` woke a sub-agent that had ended: its result names it
    /// `resumedAgentId`. From then on its lines and the notification that ends
    /// it carry `call_id`, the `SendMessage` call, not the `Agent` call that
    /// started it; `agent_id` is its name in Claude Code's own files.
    Resumed {
        call_id: String,
        agent_id: String,
        message: String,
    },
    Ended {
        call_id: String,
        outcome: Outcome,
    },
}

/// One mapped piece of the stream, in order.
#[derive(Debug, Clone, PartialEq)]
pub enum Mapped {
    /// An `AgentEvent`, `sessionId` filled in.
    Event(Value),
    /// A finished transcript message (`ChatMessage`): an assistant step, a
    /// tool result, or a steering message. Append it before the events that
    /// follow it, which may checkpoint the transcript.
    Message(Value),
    /// `system/init`: Claude Code's session, at the start of each of its turns.
    Init(Init),
    /// The answer to a control request Nekko sent.
    ControlResponse {
        request_id: String,
        error: Option<String>,
    },
    /// A control request from Claude Code: a permission prompt (`can_use_tool`,
    /// with `--permission-prompt-tool stdio`) is answered by the turn's host;
    /// anything else is declined.
    ControlRequest {
        request_id: String,
        subtype: String,
        /// The whole `request` object (`tool_name`, `input`, `tool_use_id`, ...).
        request: Value,
    },
    /// Claude Code withdrew a control request it sent (the prompt is moot:
    /// the turn was interrupted, or the sub-agent that asked ended).
    ControlCancel {
        request_id: String,
    },
    /// Where a message Nekko wrote stands (`queued`, `started`, `completed`),
    /// by the `uuid` it was written with.
    Command {
        uuid: String,
        state: String,
    },
    /// `result`: Claude Code's turn is over.
    End(TurnEnd),
    /// Plan usage Claude Code reported itself: a `rate_limit_event`, or an
    /// assistant message carrying `/usage`'s `usage_report`. The raw event,
    /// for `nekko_usage::parse_claude_code_usage`.
    PlanUsage(Value),
    /// Claude Code changed its own plan: the change, for the chat's `agentPlan`.
    Plan(PlanCall),
    Subagent(Subagent),
    /// A stdout line that was not JSON (kept for an exit's diagnostics).
    Unparsed(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Init {
    pub session_id: String,
    pub model: Option<String>,
    /// `(name, status)` of every MCP server, `connected` when it is up.
    pub mcp_servers: Vec<(String, String)>,
    pub version: Option<String>,
    /// How Claude Code is authenticated for this run (`ANTHROPIC_API_KEY`, `none`, ...).
    pub api_key_source: Option<String>,
}

impl Init {
    /// Whether the named MCP server connected.
    pub fn connected(&self, server: &str) -> bool {
        self.mcp_servers.iter().any(|(n, s)| n == server && s == "connected")
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    Completed,
    /// An interrupt (`terminal_reason: aborted_streaming` or `aborted_tools`).
    Interrupted,
    Failed(String),
}

#[derive(Debug, Clone, PartialEq)]
pub struct TurnEnd {
    pub outcome: Outcome,
    pub session_id: Option<String>,
    /// Claude Code's own estimate. Shown only for non-plan auth (policy, H5).
    pub cost_usd: Option<f64>,
    pub num_turns: Option<u64>,
    /// The turn's tokens, as a `usage` event's fields (no `type`/`sessionId`).
    pub usage: Option<Value>,
    pub terminal_reason: Option<String>,
    /// How full Claude Code's context is, as it reports it. Never summed
    /// into `usage`, which stays the turn's total over every call.
    pub context: Option<ReportedContext>,
}

/// Claude Code's context occupancy against its window, from its own figures.
///
/// `used` is the input side of the last main-thread model call: the sum of
/// `input_tokens`, `cache_read_input_tokens` and `cache_creation_input_tokens`
/// in its `assistant` event. That is everything the call sent, Claude Code's
/// system prompt and tools included, and it drops on its own once Claude Code
/// compacts.
/// `result.usage` cannot stand in for it: it sums every call of the turn, and
/// its `iterations` holds only one of them (the recorded two-call turn in
/// `permission-denied.jsonl` lists just the last). A sub-agent's calls
/// (`parent_tool_use_id` set) run in their own context and are left out.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ReportedContext {
    pub used: Option<u64>,
    /// `result.modelUsage[<the init model>].contextWindow`.
    pub window: Option<u64>,
}

/// Why an interrupt was sent: a Stop ends the Nekko turn and marks the reply
/// cut off; a Steer only makes room for the next message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopKind {
    User,
    Steer,
}

/// The assistant step being assembled from Claude Code's per-block messages.
#[derive(Default)]
struct Draft {
    claude_id: String,
    id: String,
    text: String,
    reasoning: String,
    calls: Vec<Value>,
    created_at: u64,
}

impl Draft {
    fn is_empty(&self) -> bool {
        self.text.trim().is_empty() && self.reasoning.trim().is_empty() && self.calls.is_empty()
    }
}

/// The stream-json mapper for one Nekko turn (which may span several Claude
/// Code turns when the user steers).
pub struct Mapper {
    session_id: String,
    /// Claude message ids whose text arrived as deltas.
    streamed: HashSet<String>,
    /// The top-level message the deltas belong to (`message_start`).
    streaming: Option<String>,
    draft: Option<Draft>,
    /// Tool calls Claude Code denied itself, with its reason.
    denied: HashMap<String, String>,
    steps: usize,
    last_message_id: Option<String>,
    /// An `error` event was sent for this turn already.
    error_sent: bool,
    stopping: Option<StopKind>,
    /// `system/init`'s model, the key of its `result.modelUsage` entry.
    model: Option<String>,
    /// The latest reported context, kept across the Claude Code turns a
    /// steered Nekko turn spans.
    context: ReportedContext,
    /// Main-thread plan calls waiting for their result: id to (name, input).
    planning: HashMap<String, (String, Value)>,
    /// Delegating calls waiting for their result: id to whether the sub-agent
    /// runs in the background, where that result only says it started.
    delegating: HashMap<String, bool>,
    /// `SendMessage` calls waiting for their result: id to the message sent.
    messaging: HashMap<String, String>,
    /// A `compact_boundary` whose summary message has not arrived yet: the
    /// divider's `compaction` fields, waiting for its text.
    compacted: Option<Value>,
    /// The last `claude_code_phase` said this turn.
    phase: Option<&'static str>,
    /// Claude Code refused the turn for its login (`authentication_failed`).
    signed_out: bool,
    /// The model call last metered for `call_usage`: its message id and the
    /// input, cache read, cache write and output tokens already reported.
    metered: Option<(String, [u64; 4])>,
}

/// A user message's content for stream-json: its text, and its images as
/// base64 blocks (`data:` URLs only).
pub fn user_content(message: &Value) -> Value {
    let mut blocks = Vec::new();
    for url in message.get("images").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
        let Some(rest) = url.strip_prefix("data:") else { continue };
        let Some((meta, data)) = rest.split_once(',') else { continue };
        let Some(media) = meta.strip_suffix(";base64") else { continue };
        blocks.push(json!({ "type": "image", "source": { "type": "base64", "media_type": media, "data": data } }));
    }
    let text = match message.get("content") {
        Some(Value::String(s)) => s.clone(),
        Some(v) if !v.is_null() => v.to_string(),
        _ => String::new(),
    };
    if blocks.is_empty() {
        return json!(text);
    }
    if !text.is_empty() {
        blocks.push(json!({ "type": "text", "text": text }));
    }
    Value::Array(blocks)
}

/// A tool result's content as the text Nekko shows: a string as it is, text
/// blocks joined, anything else as JSON.
fn result_text(content: Option<&Value>) -> String {
    match content {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(blocks)) => blocks
            .iter()
            .map(|b| match (str_at(b, "type"), str_at(b, "text")) {
                (Some("text"), Some(t)) => t.to_string(),
                _ => b.to_string(),
            })
            .collect::<Vec<_>>()
            .join("\n"),
        Some(v) if !v.is_null() => v.to_string(),
        _ => String::new(),
    }
}

/// The summary a compaction continues from, when `v` is the synthetic user
/// message that carries it: its text without the `<system-reminder>` blocks
/// and the preamble addressed to the model ("This session is being continued
/// ... Summary:").
fn compact_summary(v: &Value) -> Option<String> {
    if str_at(v, "type") != Some("user") || v.get("isSynthetic") != Some(&Value::Bool(true)) {
        return None;
    }
    let mut text = result_text(v.pointer("/message/content"));
    while let Some(start) = text.find("<system-reminder>") {
        let end =
            text[start..].find("</system-reminder>").map_or(text.len(), |e| start + e + "</system-reminder>".len());
        text.replace_range(start..end, "");
    }
    let body = text.split_once("\nSummary:\n").map_or(text.as_str(), |(_, rest)| rest);
    Some(body.trim().to_string())
}

fn num(v: Option<&Value>) -> u64 {
    v.and_then(Value::as_u64).unwrap_or(0)
}

/// The tokens one model call sent, from its `message.usage`; `None` when it
/// reports nothing.
fn occupancy(usage: Option<&Value>) -> Option<u64> {
    let u = usage?;
    let sent =
        num(u.get("input_tokens")) + num(u.get("cache_read_input_tokens")) + num(u.get("cache_creation_input_tokens"));
    (sent > 0).then_some(sent)
}

impl Mapper {
    pub fn new(session_id: impl Into<String>) -> Self {
        Self {
            session_id: session_id.into(),
            streamed: HashSet::new(),
            streaming: None,
            draft: None,
            denied: HashMap::new(),
            steps: 0,
            last_message_id: None,
            error_sent: false,
            stopping: None,
            model: None,
            context: ReportedContext::default(),
            planning: HashMap::new(),
            delegating: HashMap::new(),
            messaging: HashMap::new(),
            compacted: None,
            phase: None,
            signed_out: false,
            metered: None,
        }
    }

    /// What Claude Code last reported about its context this Nekko turn, if
    /// anything.
    pub fn context(&self) -> Option<ReportedContext> {
        (self.context != ReportedContext::default()).then_some(self.context)
    }

    /// Whether Claude Code refused this turn because it is signed out or its
    /// login expired. The child that said so keeps the old login in memory,
    /// so the next turn starts a fresh one that reads the new sign-in.
    pub fn signed_out(&self) -> bool {
        self.signed_out
    }

    /// Tool round trips so far.
    pub fn steps(&self) -> usize {
        self.steps
    }

    /// An interrupt is on its way: the `result` it brings is read as `kind`.
    pub fn expect_stop(&mut self, kind: StopKind) {
        self.stopping = Some(kind);
    }

    pub(crate) fn event(&self, kind: &str, fields: Value) -> Mapped {
        let mut e = Map::new();
        e.insert("type".into(), json!(kind));
        e.insert("sessionId".into(), json!(self.session_id));
        if let Value::Object(f) = fields {
            e.extend(f);
        }
        Mapped::Event(Value::Object(e))
    }

    fn error(&mut self, message: &str) -> Mapped {
        self.error_sent = true;
        self.event("error", json!({ "message": message }))
    }

    /// One stdout line.
    pub fn map_line(&mut self, line: &str) -> Vec<Mapped> {
        let line = line.trim();
        if line.is_empty() {
            return Vec::new();
        }
        match serde_json::from_str::<Value>(line) {
            Ok(v) => self.map(&v),
            Err(_) => vec![Mapped::Unparsed(line.to_string())],
        }
    }

    /// One parsed stream-json event.
    pub fn map(&mut self, v: &Value) -> Vec<Mapped> {
        let mut out = Vec::new();
        if let Some(call_id) = str_at(v, "parent_tool_use_id")
            && matches!(str_at(v, "type"), Some("stream_event" | "assistant" | "user"))
        {
            let mut line = v.clone();
            line["parent_tool_use_id"] = Value::Null;
            return vec![Mapped::Subagent(Subagent::Line { call_id: call_id.into(), line })];
        }
        if self.compacted.is_some() {
            if let Some(summary) = compact_summary(v) {
                out.extend(self.compaction_message(&summary));
                return out;
            }
            // The summary never came (an older Claude Code): the divider
            // still goes above whatever the model says next.
            if matches!(str_at(v, "type"), Some("stream_event" | "assistant" | "user" | "result")) {
                out.extend(self.compaction_message(""));
            }
        }
        match str_at(v, "type") {
            Some("system") => self.system(v, &mut out),
            Some("stream_event") => self.stream_event(v.get("event").unwrap_or(&Value::Null), &mut out),
            Some("assistant") => {
                if v.get("usage_report").is_some_and(Value::is_object) {
                    out.push(Mapped::PlanUsage(v.clone()));
                }
                self.assistant(v, &mut out)
            }
            Some("rate_limit_event") => out.push(Mapped::PlanUsage(v.clone())),
            // A message Nekko wrote, echoed as Claude Code takes it up.
            Some("user") if v.get("isReplay") == Some(&Value::Bool(true)) => out
                .push(Mapped::Command { uuid: str_at(v, "uuid").unwrap_or_default().into(), state: "started".into() }),
            Some("user") => self.user(v, &mut out),
            Some("control_response") => {
                let r = v.get("response").unwrap_or(&Value::Null);
                let error = (str_at(r, "subtype") != Some("success"))
                    .then(|| str_at(r, "error").unwrap_or("The control request failed.").to_string());
                out.push(Mapped::ControlResponse {
                    request_id: str_at(r, "request_id").unwrap_or_default().into(),
                    error,
                });
            }
            Some("control_request") => out.push(Mapped::ControlRequest {
                request_id: str_at(v, "request_id").unwrap_or_default().into(),
                subtype: v.pointer("/request/subtype").and_then(Value::as_str).unwrap_or_default().into(),
                request: v.get("request").cloned().unwrap_or(Value::Null),
            }),
            Some("control_cancel_request") => {
                out.push(Mapped::ControlCancel { request_id: str_at(v, "request_id").unwrap_or_default().into() })
            }
            Some("command_lifecycle") => out.push(Mapped::Command {
                uuid: str_at(v, "command_uuid").unwrap_or_default().into(),
                state: str_at(v, "state").unwrap_or_default().into(),
            }),
            Some("result") => self.result(v, &mut out),
            _ => {}
        }
        out
    }

    fn system(&mut self, v: &Value, out: &mut Vec<Mapped>) {
        match str_at(v, "subtype") {
            Some("init") => {
                self.streaming = None;
                if let Some(model) = str_at(v, "model") {
                    self.model = Some(model.to_string());
                }
                let mcp_servers = v
                    .get("mcp_servers")
                    .and_then(Value::as_array)
                    .map(|a| {
                        a.iter()
                            .map(|s| {
                                (
                                    str_at(s, "name").unwrap_or_default().into(),
                                    str_at(s, "status").unwrap_or_default().into(),
                                )
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                out.push(Mapped::Init(Init {
                    session_id: str_at(v, "session_id").unwrap_or_default().into(),
                    model: str_at(v, "model").map(str::to_string),
                    mcp_servers,
                    version: str_at(v, "claude_code_version").map(str::to_string),
                    api_key_source: str_at(v, "apiKeySource").map(str::to_string),
                }));
            }
            // Claude Code is compacting its context (near the window, or a
            // typed `/compact`): the chat says so while it lasts. Other
            // statuses (a permission mode change) say nothing to show.
            Some("status") if str_at(v, "status") == Some("requesting") => self.phase("requesting", out),
            Some("hook_started") => self.phase("hooks", out),
            Some("thinking_tokens") => self.phase("thinking", out),
            Some("status") => {
                let compacting = str_at(v, "status") == Some("compacting");
                let result = str_at(v, "compact_result");
                let fields = match (compacting, result) {
                    (true, _) => json!({ "state": "running" }),
                    (false, Some("success")) => json!({ "state": "done" }),
                    (false, Some(_)) => {
                        let why = str_at(v, "compact_error").filter(|e| !e.trim().is_empty());
                        json!({ "state": "failed", "error": why.unwrap_or("Claude Code could not compact the conversation.") })
                    }
                    (false, None) => return,
                };
                out.push(self.event("claude_code_compacting", fields));
            }
            Some("api_retry") => {
                // Whatever the failed call streamed is discarded and redone.
                self.draft = None;
                self.streaming = None;
                let reason = v
                    .get("error")
                    .map(|e| e.as_str().map_or_else(|| e.to_string(), str::to_string))
                    .or_else(|| v.get("error_status").map(|s| format!("HTTP {s}")))
                    .unwrap_or_else(|| "The request failed".into());
                out.push(self.event(
                    "retry",
                    json!({
                        "attempt": num(v.get("attempt")),
                        "maxAttempts": num(v.get("max_retries")),
                        "delayMs": num(v.get("retry_delay_ms")),
                        "reason": reason,
                    }),
                ));
            }
            Some("permission_denied") => {
                let id = str_at(v, "tool_use_id").unwrap_or_default().to_string();
                let reason = str_at(v, "decision_reason").or_else(|| str_at(v, "message")).unwrap_or("Denied");
                self.denied.insert(id, reason.to_string());
            }
            Some("task_started") if v.get("is_backgrounded") == Some(&Value::Bool(true)) => {
                if let Some(call_id) = str_at(v, "tool_use_id")
                    && let Some(background) = self.delegating.get_mut(call_id)
                    && !*background
                {
                    *background = true;
                    out.push(Mapped::Subagent(Subagent::Backgrounded { call_id: call_id.into() }));
                }
            }
            // Also said of background commands, which have no child to end.
            Some("task_notification") => {
                if let Some(call_id) = str_at(v, "tool_use_id") {
                    self.delegating.remove(call_id);
                    let outcome = match str_at(v, "status") {
                        Some("completed") => Outcome::Completed,
                        Some("stopped" | "killed") => Outcome::Interrupted,
                        _ => Outcome::Failed(
                            str_at(v, "summary")
                                .filter(|s| !s.is_empty())
                                .unwrap_or("The sub-agent failed.")
                                .to_string(),
                        ),
                    };
                    out.push(Mapped::Subagent(Subagent::Ended { call_id: call_id.into(), outcome }));
                }
            }
            // Claude Code compacted its context, on its own near the window
            // or for a typed `/compact`. The divider waits for the summary,
            // the next line; the gauge drops to the new size now, since a
            // `/compact` makes no model call that would report it.
            Some("compact_boundary") => {
                self.flush_into(false, false, out);
                // A second boundary before the first one's summary.
                out.extend(self.compaction_message(""));
                let meta = v.get("compact_metadata").unwrap_or(&Value::Null);
                let mut fields = json!({ "summarized": 0, "by": "claude-code" });
                if let Some(trigger) = str_at(meta, "trigger").filter(|t| matches!(*t, "auto" | "manual")) {
                    fields["trigger"] = json!(trigger);
                }
                let (before, after) = (num(meta.get("pre_tokens")), num(meta.get("post_tokens")));
                if before > 0 {
                    fields["tokensBefore"] = json!(before);
                }
                if after > 0 {
                    fields["tokensAfter"] = json!(after);
                    self.context.used = Some(after);
                }
                self.compacted = Some(fields);
            }
            _ => {}
        }
    }

    /// What Claude Code is doing while it prints no output, said once per
    /// change: `thinking_tokens` alone comes about once a second.
    fn phase(&mut self, phase: &'static str, out: &mut Vec<Mapped>) {
        if self.phase != Some(phase) {
            self.phase = Some(phase);
            out.push(self.event("claude_code_phase", json!({ "phase": phase })));
        }
    }

    /// The divider for the pending compaction, holding `summary`; nothing
    /// when none is pending. `summarized` is left at 0 for the daemon, which
    /// knows how many transcript messages the summary stands in for.
    fn compaction_message(&mut self, summary: &str) -> Option<Mapped> {
        let fields = self.compacted.take()?;
        Some(Mapped::Message(json!({
            "id": new_id(),
            "role": "assistant",
            "content": summary,
            "compaction": fields,
            "createdAt": nekko_js::now_ms(),
        })))
    }

    fn stream_event(&mut self, e: &Value, out: &mut Vec<Mapped>) {
        match str_at(e, "type") {
            Some("message_start") => {
                self.streaming = e.pointer("/message/id").and_then(Value::as_str).map(str::to_string);
            }
            Some("content_block_delta") => {
                let Some(id) = self.streaming.clone() else { return };
                let delta = e.get("delta").unwrap_or(&Value::Null);
                let (kind, text) = match str_at(delta, "type") {
                    Some("text_delta") => ("text", str_at(delta, "text")),
                    Some("thinking_delta") => ("reasoning", str_at(delta, "thinking")),
                    _ => return,
                };
                let Some(text) = text.filter(|t| !t.is_empty()) else { return };
                self.streamed.insert(id.clone());
                let draft = self.draft_for(&id, out);
                if kind == "text" {
                    draft.text.push_str(text)
                } else {
                    draft.reasoning.push_str(text)
                }
                out.push(self.event(kind, json!({ "delta": text })));
            }
            // The answer is whole, yet `result` waits a second or more on Claude Code's own summary of the turn.
            Some("message_delta") if e.pointer("/delta/stop_reason").and_then(Value::as_str) == Some("end_turn") => {
                self.phase("finishing", out)
            }
            _ => {}
        }
    }

    /// The draft for this Claude message, closing the one before it.
    fn draft_for(&mut self, claude_id: &str, out: &mut Vec<Mapped>) -> &mut Draft {
        if self.draft.as_ref().is_some_and(|d| d.claude_id != claude_id) {
            self.flush_into(false, false, out);
        }
        self.draft.get_or_insert_with(|| Draft {
            claude_id: claude_id.to_string(),
            id: new_id(),
            created_at: nekko_js::now_ms(),
            ..Default::default()
        })
    }

    /// A `call_usage` event with what this model call used since it was last
    /// metered. Claude Code repeats a call's `message.usage` on every block of
    /// it, growing the output count, so only the growth is reported: the live
    /// token rate sums these, and the turn's `usage` stays the recorded total.
    fn meter(&mut self, claude_id: &str, usage: Option<&Value>, out: &mut Vec<Mapped>) {
        let Some(u) = usage.filter(|u| u.is_object()) else { return };
        if claude_id.is_empty() {
            return;
        }
        let now = [
            num(u.get("input_tokens")),
            num(u.get("cache_read_input_tokens")),
            num(u.get("cache_creation_input_tokens")),
            num(u.get("output_tokens")),
        ];
        let before = match &self.metered {
            Some((id, seen)) if id == claude_id => *seen,
            _ => [0; 4],
        };
        let grew: Vec<u64> = now.iter().zip(before).map(|(n, b)| n.saturating_sub(b)).collect();
        self.metered = Some((claude_id.to_string(), std::array::from_fn(|i| now[i].max(before[i]))));
        if grew.iter().all(|g| *g == 0) {
            return;
        }
        out.push(self.event(
            "call_usage",
            json!({
                "inputTokens": grew[0],
                "cacheReadTokens": grew[1],
                "cacheWriteTokens": grew[2],
                "outputTokens": grew[3],
            }),
        ));
    }

    fn assistant(&mut self, v: &Value, out: &mut Vec<Mapped>) {
        let message = v.get("message").unwrap_or(&Value::Null);
        let blocks = message.get("content").and_then(Value::as_array).cloned().unwrap_or_default();
        if v.get("is_api_error_message") == Some(&Value::Bool(true)) {
            let text = blocks.iter().filter_map(|b| str_at(b, "text")).collect::<Vec<_>>().join("\n");
            let message = if str_at(v, "error") == Some("authentication_failed") {
                self.signed_out = true;
                SIGNED_OUT.to_string()
            } else if text.trim().is_empty() {
                "Claude Code's request failed.".to_string()
            } else {
                text
            };
            out.push(self.error(&message));
            return;
        }
        if let Some(used) = occupancy(message.get("usage")) {
            self.context.used = Some(used);
        }
        let claude_id = str_at(message, "id").unwrap_or_default().to_string();
        self.meter(&claude_id, message.get("usage"), out);
        let streamed = self.streamed.contains(&claude_id);
        for b in &blocks {
            match str_at(b, "type") {
                Some("text") if !streamed => {
                    let text = str_at(b, "text").unwrap_or_default();
                    if text.is_empty() {
                        continue;
                    }
                    self.draft_for(&claude_id, out).text.push_str(text);
                    out.push(self.event("text", json!({ "delta": text })));
                }
                Some("thinking") if !streamed => {
                    let text = str_at(b, "thinking").unwrap_or_default();
                    if text.is_empty() {
                        continue;
                    }
                    self.draft_for(&claude_id, out).reasoning.push_str(text);
                    out.push(self.event("reasoning", json!({ "delta": text })));
                }
                Some("tool_use") => {
                    let call = tool_call(b);
                    let name = str_at(&call, "name").unwrap_or_default();
                    if PLAN_TOOLS.contains(&name) {
                        self.planning.insert(
                            str_at(&call, "id").unwrap_or_default().into(),
                            (name.into(), call["input"].clone()),
                        );
                    }
                    self.draft_for(&claude_id, out).calls.push(call.clone());
                    out.push(self.event("tool_call", json!({ "call": call })));
                    if name == DELEGATE_AS {
                        let call_id = str_at(&call, "id").unwrap_or_default().to_string();
                        let background = call["input"].get("run_in_background") == Some(&Value::Bool(true));
                        self.delegating.insert(call_id.clone(), background);
                        let text = |key| str_at(&call["input"], key).unwrap_or_default().to_string();
                        let (title, task) = (text("title"), text("task"));
                        out.push(Mapped::Subagent(Subagent::Started { call_id, title, task, background }));
                    } else if name == MESSAGE_TOOL {
                        let message = match call["input"].get("message") {
                            Some(Value::String(s)) => s.clone(),
                            Some(v) if !v.is_null() => v.to_string(),
                            _ => String::new(),
                        };
                        self.messaging.insert(str_at(&call, "id").unwrap_or_default().into(), message);
                    }
                }
                _ => {}
            }
        }
    }

    fn user(&mut self, v: &Value, out: &mut Vec<Mapped>) {
        let Some(blocks) = v.pointer("/message/content").and_then(Value::as_array) else { return };
        for b in blocks.iter().filter(|b| str_at(b, "type") == Some("tool_result")) {
            let id = str_at(b, "tool_use_id").unwrap_or_default().to_string();
            let mut result = json!({ "toolCallId": id, "output": result_text(b.get("content")) });
            if b.get("is_error") == Some(&Value::Bool(true)) {
                result["isError"] = json!(true);
            }
            if let Some(reason) = self.denied.remove(&id) {
                result["denied"] = json!(true);
                result["deniedReason"] = json!(reason);
            }
            // The step that asked for this tool is complete: save it first.
            self.flush_into(false, false, out);
            out.push(Mapped::Message(json!({
                "id": new_id(),
                "role": "tool",
                "content": "",
                "toolResult": result,
                "createdAt": nekko_js::now_ms(),
            })));
            out.push(self.event("tool_result", json!({ "result": result })));
            // A result that only says it launched, with no `task_started` before
            // it: backgrounded all the same, and it ends at its notification.
            let launched = str_at(&result, "output").is_some_and(|o| o.trim_start().starts_with(ASYNC_LAUNCHED));
            if launched && self.delegating.get(&id) == Some(&false) {
                self.delegating.remove(&id);
                out.push(Mapped::Subagent(Subagent::Backgrounded { call_id: id.clone() }));
            } else if self.delegating.remove(&id) == Some(false) {
                let outcome = if result.get("isError").is_some() {
                    Outcome::Failed(str_at(&result, "output").unwrap_or_default().to_string())
                } else {
                    Outcome::Completed
                };
                out.push(Mapped::Subagent(Subagent::Ended { call_id: id.clone(), outcome }));
            }
            if let Some(message) = self.messaging.remove(&id)
                && result.get("isError").is_none()
                && let Some(agent_id) = resumed_agent(str_at(&result, "output").unwrap_or_default())
            {
                out.push(Mapped::Subagent(Subagent::Resumed { call_id: id.clone(), agent_id, message }));
            }
            if let Some((name, input)) = self.planning.remove(&id)
                && result.get("isError").is_none()
                && result.get("denied").is_none()
                && let Some(call) = plan_call(&name, &input, str_at(&result, "output").unwrap_or_default())
            {
                out.push(Mapped::Plan(call));
            }
        }
    }

    fn result(&mut self, v: &Value, out: &mut Vec<Mapped>) {
        let reason = str_at(v, "terminal_reason").map(str::to_string);
        let aborted = reason.as_deref().is_some_and(|r| r.starts_with("aborted"));
        let stop = self.stopping.take();
        let outcome = if aborted {
            Outcome::Interrupted
        } else if v.get("is_error") == Some(&Value::Bool(true)) {
            let errors = v.get("errors").and_then(Value::as_array).map(|a| {
                a.iter().filter_map(Value::as_str).filter(|e| !e.starts_with("[ede_diagnostic]")).collect::<Vec<_>>()
            });
            let message = str_at(v, "result")
                .filter(|r| !r.trim().is_empty())
                .map(str::to_string)
                .or_else(|| errors.filter(|e| !e.is_empty()).map(|e| e.join("\n")))
                .unwrap_or_else(|| {
                    format!("Claude Code ended the turn with an error ({}).", reason.as_deref().unwrap_or("unknown"))
                });
            Outcome::Failed(message)
        } else {
            Outcome::Completed
        };
        let interrupted = outcome == Outcome::Interrupted;
        self.flush_into(interrupted, interrupted && stop != Some(StopKind::Steer), out);
        self.streaming = None;
        let u = v.get("usage").unwrap_or(&Value::Null);
        let tokens = |k: &str| num(u.get(k));
        let usage = (tokens("input_tokens") + tokens("output_tokens") > 0).then(|| {
            json!({
                "inputTokens": tokens("input_tokens"),
                "outputTokens": tokens("output_tokens"),
                "cacheReadTokens": tokens("cache_read_input_tokens"),
                "cacheWriteTokens": tokens("cache_creation_input_tokens"),
            })
        });
        if let Some(window) = self.window(v.get("modelUsage")) {
            self.context.window = Some(window);
        }
        let context = self.context();
        out.push(Mapped::End(TurnEnd {
            outcome,
            session_id: str_at(v, "session_id").map(str::to_string),
            cost_usd: v.get("total_cost_usd").and_then(Value::as_f64),
            num_turns: v.get("num_turns").and_then(Value::as_u64),
            usage,
            terminal_reason: reason,
            context,
        }));
    }

    /// Claude Code's window for the turn's model: its `modelUsage` entry, or
    /// the only entry when none is keyed by the init model.
    fn window(&self, model_usage: Option<&Value>) -> Option<u64> {
        let entries = model_usage?.as_object()?;
        let entry = match self.model.as_deref().and_then(|m| entries.get(m)) {
            Some(e) => e,
            None if entries.len() == 1 => entries.values().next()?,
            None => return None,
        };
        entry.get("contextWindow").and_then(Value::as_u64).filter(|w| *w > 0)
    }

    /// Close the step being assembled. `interrupted` marks a reply cut off;
    /// `note` adds the line Nekko's own loop adds to a stopped reply.
    fn flush_into(&mut self, interrupted: bool, note: bool, out: &mut Vec<Mapped>) {
        let Some(d) = self.draft.take() else { return };
        if d.is_empty() {
            return;
        }
        let mut m = Map::new();
        m.insert("id".into(), json!(d.id));
        m.insert("role".into(), json!("assistant"));
        let mut content = d.text.clone();
        if note {
            let partial = content.trim().to_string();
            content = [partial.as_str(), nekko_loop::INTERRUPTED_NOTE]
                .iter()
                .filter(|s| !s.is_empty())
                .copied()
                .collect::<Vec<_>>()
                .join("\n\n");
        }
        m.insert("content".into(), json!(content));
        if !d.reasoning.is_empty() {
            m.insert("reasoning".into(), json!(d.reasoning));
        }
        if !d.calls.is_empty() {
            m.insert("toolCalls".into(), Value::Array(d.calls.clone()));
        }
        if interrupted {
            m.insert("interrupted".into(), json!(true));
        }
        m.insert("createdAt".into(), json!(d.created_at));
        self.last_message_id = Some(d.id.clone());
        out.push(Mapped::Message(Value::Object(m)));
        if !d.calls.is_empty() && !interrupted {
            self.steps += 1;
            out.push(self.event("step", json!({ "messageId": d.id })));
        }
    }

    /// The process went away mid-reply (or was killed): keep what streamed.
    pub fn flush(&mut self, interrupted: bool, note: bool) -> Vec<Mapped> {
        let mut out = Vec::new();
        self.flush_into(interrupted, note, &mut out);
        out
    }

    /// The events that end the Nekko turn after Claude Code's `result`:
    /// `usage`, then `done` or `error` (a user's Stop reads "Stopped", as in
    /// Nekko's own loop). An error already shown is not repeated.
    pub fn finish(&mut self, end: &TurnEnd) -> Vec<Mapped> {
        let mut out = Vec::new();
        if let Some(u) = &end.usage {
            out.push(self.event("usage", u.clone()));
        }
        match &end.outcome {
            Outcome::Completed => {
                let id = self.last_message_id.clone().unwrap_or_default();
                out.push(self.event("done", json!({ "messageId": id, "stop": "complete", "steps": self.steps })));
            }
            Outcome::Interrupted => out.push(self.error(USER_STOPPED)),
            Outcome::Failed(message) if !self.error_sent => {
                let message = message.clone();
                out.push(self.error(&message));
            }
            Outcome::Failed(_) => {}
        }
        out
    }

    /// The end of a sub-agent's child chat: what it had in progress, then `done` or `error`.
    pub fn close(&mut self, outcome: Outcome) -> Vec<Mapped> {
        let mut out = self.flush(outcome == Outcome::Interrupted, false);
        out.extend(self.finish(&TurnEnd {
            outcome,
            session_id: None,
            cost_usd: None,
            num_turns: None,
            usage: None,
            terminal_reason: None,
            context: None,
        }));
        out
    }

    /// The user's new message ended the turn: a stop, not a failure.
    pub fn interrupted_by_message(&mut self) -> Vec<Mapped> {
        if self.error_sent {
            return Vec::new();
        }
        self.error_sent = true;
        vec![self.event("error", json!({ "message": USER_STOPPED, "interruptedByMessage": true }))]
    }

    /// An error that ends the turn from outside the stream (an exit, a kill).
    pub fn fail(&mut self, message: &str) -> Vec<Mapped> {
        if self.error_sent {
            return Vec::new();
        }
        vec![self.error(message)]
    }
}

/// A Claude Code `tool_use` block as Nekko's `ToolCall`, marked as run by
/// Claude Code (display only: Nekko does not run it).
fn tool_call(b: &Value) -> Value {
    let mut name = str_at(b, "name").unwrap_or_default();
    let mut input = b.get("input").cloned().unwrap_or_else(|| json!({}));
    if DELEGATION_TOOLS.contains(&name) {
        name = DELEGATE_AS;
        input["title"] = json!(str_at(&input, "description").unwrap_or_default());
        input["task"] = json!(str_at(&input, "prompt").unwrap_or_default());
    }
    // Nekko's own watch, called through the bridge: shown as Nekko's
    // `agent_watch`, so every client draws its watch row and live chip.
    if name == NEKKO_WATCH_TOOL {
        name = "agent_watch";
    } else if name == "mcp__nekko_bridge__set_chat_title" {
        name = "set_chat_title";
    } else if name == "mcp__nekko_bridge__simulator" {
        name = "simulator";
    } else if name == "mcp__nekko_bridge__request_system_permission" {
        name = "request_system_permission";
    }
    json!({ "id": str_at(b, "id").unwrap_or_default(), "name": name, "input": input, "executedBy": "claude-code" })
}

/// The sub-agent a `SendMessage` result says it woke (`resumedAgentId`), when it woke one.
fn resumed_agent(output: &str) -> Option<String> {
    let v = serde_json::from_str::<Value>(output).ok()?;
    if v.get("success") == Some(&Value::Bool(false)) {
        return None;
    }
    str_at(&v, "resumedAgentId").filter(|id| !id.is_empty()).map(str::to_string)
}

/// The name Claude Code gives Nekko's watch on the approval bridge's server.
const NEKKO_WATCH_TOOL: &str = "mcp__nekko_bridge__agent_watch";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bridge_title_call_uses_nekkos_title_tool_name() {
        let input = json!({ "title": "Fix chat naming" });
        let call = tool_call(&json!({ "id": "t1", "name": "mcp__nekko_bridge__set_chat_title", "input": input }));
        assert_eq!(call["name"], "set_chat_title");
        assert_eq!(call["input"], input);
        assert_eq!(call["executedBy"], "claude-code");
    }

    #[test]
    fn user_content_is_text_or_blocks() {
        assert_eq!(user_content(&json!({ "content": "hi" })), json!("hi"));
        let with_image = json!({ "content": "look", "images": ["data:image/png;base64,AAAA", "https://x/y.png"] });
        assert_eq!(
            user_content(&with_image),
            json!([
                { "type": "image", "source": { "type": "base64", "media_type": "image/png", "data": "AAAA" } },
                { "type": "text", "text": "look" },
            ])
        );
    }

    #[test]
    fn nekkos_watch_through_the_bridge_reads_as_agent_watch() {
        let input = json!({ "action": "create", "kind": "pr", "url": "https://github.com/o/r/pull/1", "prompt": "p" });
        let call = tool_call(&json!({ "id": "t1", "name": "mcp__nekko_bridge__agent_watch", "input": input }));
        assert_eq!((call["name"].clone(), call["input"].clone()), (json!("agent_watch"), input));
        assert_eq!(call["executedBy"], "claude-code");
        // Other MCP tools keep their names.
        assert_eq!(tool_call(&json!({ "id": "t2", "name": "mcp__github__get_pr" }))["name"], "mcp__github__get_pr");
    }

    #[test]
    fn result_text_joins_blocks() {
        assert_eq!(result_text(Some(&json!("x"))), "x");
        assert_eq!(
            result_text(Some(&json!([{ "type": "text", "text": "a" }, { "type": "text", "text": "b" }]))),
            "a\nb"
        );
        assert_eq!(result_text(None), "");
    }

    #[test]
    fn a_plan_call_that_succeeded_follows_its_result() {
        let mut m = Mapper::new("s");
        let todos = json!({ "todos": [{ "content": "Fix it", "status": "in_progress", "activeForm": "Fixing" }] });
        let call = |id: &str| {
            json!({ "type": "assistant", "message": { "id": format!("m_{id}"), "content": [
                { "type": "tool_use", "id": id, "name": "TodoWrite", "input": todos } ] } })
        };
        let result = |id: &str, error: bool| {
            json!({ "type": "user", "message": { "content": [
                { "type": "tool_result", "tool_use_id": id, "content": "ok", "is_error": error } ] } })
        };
        m.map(&call("t1"));
        let out = m.map(&result("t1", false));
        assert!(matches!(out.last(), Some(Mapped::Plan(PlanCall::Replace(steps))) if steps.len() == 1));
        m.map(&call("t2"));
        assert!(
            !m.map(&result("t2", true)).iter().any(|o| matches!(o, Mapped::Plan(_))),
            "a failed call changes nothing"
        );
        // A sub-agent's plan is its own, not the chat's.
        let mut sub = call("t3");
        sub["parent_tool_use_id"] = json!("agent_1");
        m.map(&sub);
        let mut sub_result = result("t3", false);
        sub_result["parent_tool_use_id"] = json!("agent_1");
        assert!(!m.map(&sub_result).iter().any(|o| matches!(o, Mapped::Plan(_))));
    }

    #[test]
    fn claude_codes_compaction_status_is_an_event() {
        let mut m = Mapper::new("s");
        let status = |extra: Value| {
            let mut v = json!({ "type": "system", "subtype": "status", "status": null, "session_id": "x" });
            v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            v
        };
        let state = |out: Vec<Mapped>| match out.as_slice() {
            [Mapped::Event(e)] if e["type"] == "claude_code_compacting" => Some(e.clone()),
            _ => None,
        };
        // As Claude Code 2.1.319 printed them for a `/compact`.
        assert_eq!(state(m.map(&status(json!({ "status": "compacting" })))).unwrap()["state"], "running");
        assert_eq!(state(m.map(&status(json!({ "compact_result": "success" })))).unwrap()["state"], "done");
        let failed =
            state(m.map(&status(json!({ "compact_result": "failed", "compact_error": "Not enough messages" }))))
                .unwrap();
        assert_eq!((failed["state"].as_str(), failed["error"].as_str()), (Some("failed"), Some("Not enough messages")));
        let bare = state(m.map(&status(json!({ "compact_result": "failed" })))).unwrap();
        assert_eq!(bare["error"], "Claude Code could not compact the conversation.");
        // Any other status (a permission mode change) shows nothing.
        assert!(m.map(&status(json!({ "permissionMode": "plan" }))).is_empty());
    }

    #[test]
    fn says_each_quiet_phase_once_per_change() {
        let mut m = Mapper::new("s");
        let mut phases = |v: Value| -> Vec<String> {
            m.map(&v)
                .iter()
                .filter_map(|e| match e {
                    Mapped::Event(e) if e["type"] == "claude_code_phase" => e["phase"].as_str().map(str::to_string),
                    _ => None,
                })
                .collect()
        };
        // As Claude Code 2.1.319 printed them.
        let hook = json!({ "type": "system", "subtype": "hook_started", "hook_name": "SessionStart:startup", "hook_event": "SessionStart" });
        let thinking = json!({ "type": "system", "subtype": "thinking_tokens", "estimated_tokens": 50 });
        assert_eq!(phases(hook.clone()), ["hooks"]);
        assert!(phases(hook).is_empty());
        assert_eq!(phases(json!({ "type": "system", "subtype": "status", "status": "requesting" })), ["requesting"]);
        assert_eq!(phases(thinking.clone()), ["thinking"]);
        assert!(phases(thinking).is_empty());
        let stop = |reason: &str| json!({ "type": "stream_event", "event": { "type": "message_delta", "delta": { "stop_reason": reason } } });
        assert!(phases(stop("tool_use")).is_empty(), "a tool call is not the end of the answer");
        assert_eq!(phases(stop("end_turn")), ["finishing"]);
    }

    #[test]
    fn plan_usage_is_handed_up_raw() {
        let mut m = Mapper::new("s");
        let event =
            json!({ "type": "rate_limit_event", "rate_limit_info": { "status": "allowed", "utilization": 0.3 } });
        assert_eq!(m.map(&event), vec![Mapped::PlanUsage(event.clone())]);
        let report = json!({ "type": "assistant", "message": { "id": "m1", "content": [] },
            "usage_report": { "rate_limits": { "limits": [] } } });
        assert!(m.map(&report).contains(&Mapped::PlanUsage(report.clone())));
        let plain = json!({ "type": "assistant", "message": { "id": "m2", "content": [] } });
        assert!(!m.map(&plain).iter().any(|o| matches!(o, Mapped::PlanUsage(_))));
    }
}
