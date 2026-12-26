//! An ACP agent's `session/update` notifications, as Nekko's agent events
//! (`AgentEvent`, packages/shared/src/chat.ts) and transcript messages
//! (`ChatMessage`), so a chat with an agent app streams, stores, searches and
//! syncs like any other.
//!
//! | ACP update | Nekko |
//! |---|---|
//! | `agent_message_chunk` (text) | `text` |
//! | `agent_thought_chunk` (text) | `reasoning` |
//! | `tool_call` | `tool_call` (`executedBy: <app id>`), see [`call_name_input`] |
//! | `tool_call_update` to `completed` / `failed` | tool message, `tool_result` (`isError` when failed) |
//! | the text or tool step before a result | assistant message, `step` |
//! | `plan` | [`Mapped::Plan`]: the whole plan, replaced (ACP always sends all entries) |
//! | `usage_update` | [`Mapped::Context`] (what the context gauge shows) |
//! | `current_mode_update` | [`Mapped::Mode`] |
//! | `available_commands_update` | [`Mapped::Commands`] |
//! | the `session/prompt` response | [`Mapper::finish`]: `usage`, then `done` or `error` |
//! | `stopReason: cancelled` | an interrupted turn, not a failure |
//!
//! ACP is flat where Nekko's transcript has steps: an assistant message holds
//! the text and the tool calls of one step, and each result is its own tool
//! message after it. A step closes when a result arrives, or when the agent
//! starts writing again after calling tools.
//!
//! A tool call usually opens as `pending` with no input and gains it in the
//! update that follows. Nekko's live view appends one row per `tool_call`
//! event, so the event waits for the call to carry something (input, content,
//! or a status past `pending`); the saved message always has the merged call.
//!
//! Only what ACP carries is shown: an app's extras that ACP lacks are not.

use nekko_loop::{INTERRUPTED_NOTE, INTERRUPTED_TOOL_OUTPUT};
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};

/// The message a user's Stop ends the turn with, as Nekko's own loop does.
pub const USER_STOPPED: &str = "Stopped";
/// The most of a tool's output kept in the transcript.
const OUTPUT_MAX: usize = 256 * 1024;
/// The largest edit (old or new text) kept in a call's input for display.
const DIFF_MAX: usize = 64 * 1024;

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
fn new_id() -> String {
    let n = COUNTER.fetch_add(1, Ordering::Relaxed) + 1;
    format!("msg_{}_a{n}", base36(nekko_js::now_ms()))
}

fn str_at<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

/// One mapped piece of the stream, in order.
#[derive(Debug, Clone, PartialEq)]
pub enum Mapped {
    /// An `AgentEvent`, `sessionId` filled in.
    Event(Value),
    /// A finished transcript message (`ChatMessage`). Append it before the
    /// events that follow it, which may checkpoint the transcript.
    Message(Value),
    /// The agent's plan, whole, as `update_plan` steps (`{ id, title, status }`).
    Plan(Vec<Value>),
    /// How full the agent says its context is.
    Context { used: u64, size: u64 },
    /// The agent changed its mode.
    Mode(String),
    /// The slash commands the agent offers.
    Commands(Vec<Value>),
}

#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    Completed,
    /// The agent honoured `session/cancel` (`stopReason: cancelled`).
    Interrupted,
    Failed(String),
}

/// How a `session/prompt` ended.
#[derive(Debug, Clone, PartialEq)]
pub struct TurnEnd {
    pub outcome: Outcome,
    /// The turn's tokens, as a `usage` event's fields, when the agent reports them.
    pub usage: Option<Value>,
}

impl TurnEnd {
    /// From the `session/prompt` response; `app` names the app in a failure.
    pub fn from_response(result: &Value, app: &str) -> Self {
        let outcome = match str_at(result, "stopReason").unwrap_or("end_turn") {
            "end_turn" => Outcome::Completed,
            "cancelled" => Outcome::Interrupted,
            "max_tokens" => Outcome::Failed(format!("{app} stopped because the model reached its output limit.")),
            "max_turn_requests" => {
                Outcome::Failed(format!("{app} stopped because it reached its limit of model calls for one message."))
            }
            "refusal" => Outcome::Failed(format!("{app}'s model declined to continue.")),
            other => Outcome::Failed(format!("{app} ended the turn: {other}.")),
        };
        let u = result.get("usage").unwrap_or(&Value::Null);
        let n = |k: &str| u.get(k).and_then(Value::as_u64).unwrap_or(0);
        let usage = (n("inputTokens") + n("outputTokens") > 0).then(|| {
            json!({
                "inputTokens": n("inputTokens"),
                "outputTokens": n("outputTokens"),
                "cacheReadTokens": n("cachedReadTokens"),
                "cacheWriteTokens": n("cachedWriteTokens"),
            })
        });
        Self { outcome, usage }
    }
}

/// A tool call as the agent has described it so far.
struct Call {
    kind: String,
    title: String,
    raw_input: Value,
    locations: Vec<Value>,
    content: Vec<Value>,
    raw_output: Option<Value>,
    status: String,
    emitted: bool,
    finished: bool,
}

#[derive(Default)]
struct Draft {
    id: String,
    text: String,
    reasoning: String,
    calls: Vec<String>,
    created_at: u64,
}

impl Draft {
    fn is_empty(&self) -> bool {
        self.text.trim().is_empty() && self.reasoning.trim().is_empty() && self.calls.is_empty()
    }
}

/// The mapper for one Nekko turn of one chat.
pub struct Mapper {
    session_id: String,
    app_id: String,
    draft: Option<Draft>,
    calls: HashMap<String, Call>,
    /// Call ids in the order the agent opened them.
    order: Vec<String>,
    denied: HashSet<String>,
    steps: usize,
    last_message_id: Option<String>,
    error_sent: bool,
}

impl Mapper {
    /// `session_id` is the Nekko chat; `app_id` the catalog id calls are marked with.
    pub fn new(session_id: impl Into<String>, app_id: impl Into<String>) -> Self {
        Self {
            session_id: session_id.into(),
            app_id: app_id.into(),
            draft: None,
            calls: HashMap::new(),
            order: Vec::new(),
            denied: HashSet::new(),
            steps: 0,
            last_message_id: None,
            error_sent: false,
        }
    }

    /// Tool round trips so far.
    pub fn steps(&self) -> usize {
        self.steps
    }

    pub fn event(&self, kind: &str, fields: Value) -> Mapped {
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

    /// The user refused this call's permission: its result says so.
    pub fn mark_denied(&mut self, tool_call_id: &str) {
        self.denied.insert(tool_call_id.to_string());
    }

    /// The draft being assembled, started if there is none.
    fn draft(&mut self) -> &mut Draft {
        self.draft.get_or_insert_with(|| Draft { id: new_id(), created_at: nekko_js::now_ms(), ..Default::default() })
    }

    /// One `session/update`'s `update` object.
    pub fn update(&mut self, update: &Value) -> Vec<Mapped> {
        let mut out = Vec::new();
        match str_at(update, "sessionUpdate") {
            Some("agent_message_chunk") => {
                if let Some(text) = chunk_text(update).filter(|t| !t.is_empty()) {
                    // Writing again after calling tools: those calls were a step.
                    if self.draft.as_ref().is_some_and(|d| !d.calls.is_empty()) {
                        self.flush_into(false, false, &mut out);
                    }
                    self.draft().text.push_str(&text);
                    out.push(self.event("text", json!({ "delta": text })));
                }
            }
            Some("agent_thought_chunk") => {
                if let Some(text) = chunk_text(update).filter(|t| !t.is_empty()) {
                    if self.draft.as_ref().is_some_and(|d| !d.calls.is_empty()) {
                        self.flush_into(false, false, &mut out);
                    }
                    self.draft().reasoning.push_str(&text);
                    out.push(self.event("reasoning", json!({ "delta": text })));
                }
            }
            Some("tool_call") => self.tool_call(update, &mut out),
            Some("tool_call_update") => self.tool_call_update(update, &mut out),
            Some("plan") => {
                let steps: Vec<Value> = update
                    .get("entries")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(|e| str_at(e, "content").map(str::trim).filter(|c| !c.is_empty()).map(|c| (c, e)))
                    .enumerate()
                    .map(|(i, (title, e))| {
                        let status = match str_at(e, "status") {
                            Some("in_progress") => "active",
                            Some("completed") => "done",
                            _ => "pending",
                        };
                        json!({ "id": format!("acp_{}", i + 1), "title": title, "status": status })
                    })
                    .collect();
                out.push(Mapped::Plan(steps));
            }
            Some("usage_update") => {
                let size = update.get("size").and_then(Value::as_u64).unwrap_or(0);
                if size > 0 {
                    out.push(Mapped::Context { used: update.get("used").and_then(Value::as_u64).unwrap_or(0), size });
                }
            }
            Some("current_mode_update") => {
                if let Some(id) = str_at(update, "currentModeId") {
                    out.push(Mapped::Mode(id.to_string()));
                }
            }
            Some("available_commands_update") => {
                let commands = update.get("availableCommands").and_then(Value::as_array).cloned().unwrap_or_default();
                out.push(Mapped::Commands(commands));
            }
            // `user_message_chunk` echoes what Nekko sent; the rest is not for the transcript.
            _ => {}
        }
        out
    }

    fn tool_call(&mut self, u: &Value, out: &mut Vec<Mapped>) {
        let Some(id) = str_at(u, "toolCallId").filter(|i| !i.is_empty()) else { return };
        if self.calls.contains_key(id) {
            return self.tool_call_update(u, out);
        }
        // The text before a call belongs to the step the call is in.
        self.calls.insert(
            id.to_string(),
            Call {
                kind: "other".into(),
                title: String::new(),
                raw_input: Value::Null,
                locations: Vec::new(),
                content: Vec::new(),
                raw_output: None,
                status: "pending".into(),
                emitted: false,
                finished: false,
            },
        );
        self.order.push(id.to_string());
        self.draft().calls.push(id.to_string());
        self.tool_call_update(u, out);
    }

    fn tool_call_update(&mut self, u: &Value, out: &mut Vec<Mapped>) {
        let Some(id) = str_at(u, "toolCallId").filter(|i| !i.is_empty()).map(str::to_string) else { return };
        let Some(call) = self.calls.get_mut(&id) else {
            // An update for a call never announced: treat it as the announcement.
            return self.tool_call(u, out);
        };
        if call.finished {
            return;
        }
        if let Some(k) = str_at(u, "kind") {
            call.kind = k.to_string();
        }
        if let Some(t) = str_at(u, "title") {
            call.title = t.to_string();
        }
        if let Some(raw) = u.get("rawInput").filter(|r| !r.is_null()) {
            call.raw_input = raw.clone();
        }
        if let Some(l) = u.get("locations").and_then(Value::as_array) {
            call.locations = l.clone();
        }
        if let Some(c) = u.get("content").and_then(Value::as_array) {
            call.content = c.clone();
        }
        if let Some(raw) = u.get("rawOutput").filter(|r| !r.is_null()) {
            call.raw_output = Some(raw.clone());
        }
        if let Some(s) = str_at(u, "status") {
            call.status = s.to_string();
        }
        let done = matches!(call.status.as_str(), "completed" | "failed");
        let informative = !is_blank(&call.raw_input) || !call.content.is_empty() || call.status != "pending";
        if (informative || done) && !call.emitted {
            self.emit_call(&id, out);
        }
        if done {
            self.finish_call(&id, out);
        }
    }

    /// Tell Nekko's live view about a call now (it asked for permission, or
    /// the turn is ending), with what the agent has said of it so far. A
    /// permission request carries the call too, and may be all of it.
    pub fn note_call(&mut self, tool_call: &Value) -> Vec<Mapped> {
        let mut out = Vec::new();
        let Some(id) = str_at(tool_call, "toolCallId").map(str::to_string) else { return out };
        let mut update = tool_call.clone();
        // A permission request's call carries the status it is waiting in; the
        // call has not started, so it is not an outcome.
        if matches!(str_at(&update, "status"), Some("completed" | "failed")) {
            update["status"] = Value::Null;
        }
        self.tool_call(&update, &mut out);
        if self.calls.get(&id).is_some_and(|c| !c.emitted) {
            self.emit_call(&id, &mut out);
        }
        out
    }

    /// The call as Nekko's `ToolCall` (what the live event and the saved message show).
    pub fn nekko_call(&self, id: &str) -> Option<Value> {
        let c = self.calls.get(id)?;
        let (name, input) = call_name_input(c);
        Some(json!({ "id": id, "name": name, "input": input, "executedBy": self.app_id }))
    }

    fn emit_call(&mut self, id: &str, out: &mut Vec<Mapped>) {
        let Some(call) = self.nekko_call(id) else { return };
        if let Some(c) = self.calls.get_mut(id) {
            c.emitted = true;
        }
        out.push(self.event("tool_call", json!({ "call": call })));
    }

    /// The call has its outcome: close the step that asked for it, then
    /// record the result.
    fn finish_call(&mut self, id: &str, out: &mut Vec<Mapped>) {
        let Some(c) = self.calls.get_mut(id) else { return };
        if c.finished {
            return;
        }
        c.finished = true;
        let failed = c.status == "failed";
        let output = call_output(c);
        // Only the step that asked for it: text written since belongs to the next one.
        if self.draft.as_ref().is_some_and(|d| d.calls.iter().any(|c| c == id)) {
            self.flush_into(false, false, out);
        }
        let mut result = json!({ "toolCallId": id, "output": output });
        if failed {
            result["isError"] = json!(true);
        }
        if self.denied.remove(id) {
            result["denied"] = json!(true);
        }
        self.push_result(result, out);
    }

    fn push_result(&mut self, result: Value, out: &mut Vec<Mapped>) {
        out.push(Mapped::Message(json!({
            "id": new_id(),
            "role": "tool",
            "content": "",
            "toolResult": result,
            "createdAt": nekko_js::now_ms(),
        })));
        out.push(self.event("tool_result", json!({ "result": result })));
    }

    /// Close the step being assembled. `interrupted` marks a reply cut off;
    /// `note` adds the line Nekko's own loop adds to a stopped reply.
    fn flush_into(&mut self, interrupted: bool, note: bool, out: &mut Vec<Mapped>) {
        let Some(d) = self.draft.take() else { return };
        if d.is_empty() {
            return;
        }
        // A call in the step that Nekko's live view has not heard of yet.
        for id in d.calls.clone() {
            if self.calls.get(&id).is_some_and(|c| !c.emitted) {
                self.emit_call(&id, out);
            }
        }
        let mut m = Map::new();
        m.insert("id".into(), json!(d.id));
        m.insert("role".into(), json!("assistant"));
        let mut content = d.text.clone();
        if note {
            let partial = content.trim().to_string();
            content = [partial.as_str(), INTERRUPTED_NOTE]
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
        let calls: Vec<Value> = d.calls.iter().filter_map(|id| self.nekko_call(id)).collect();
        if !calls.is_empty() {
            m.insert("toolCalls".into(), Value::Array(calls.clone()));
        }
        if interrupted {
            m.insert("interrupted".into(), json!(true));
        }
        m.insert("createdAt".into(), json!(d.created_at));
        self.last_message_id = Some(d.id.clone());
        out.push(Mapped::Message(Value::Object(m)));
        if !calls.is_empty() && !interrupted {
            self.steps += 1;
            out.push(self.event("step", json!({ "messageId": d.id })));
        }
    }

    /// The process went away mid-reply (or was killed): keep what streamed,
    /// and close the calls that never got a result.
    pub fn flush(&mut self, interrupted: bool, note: bool) -> Vec<Mapped> {
        let mut out = Vec::new();
        self.flush_into(interrupted, note, &mut out);
        self.close_open_calls(interrupted, &mut out);
        out
    }

    /// A call with no result gets one, so the transcript never shows a call
    /// still running in a finished turn.
    fn close_open_calls(&mut self, interrupted: bool, out: &mut Vec<Mapped>) {
        let open: Vec<String> =
            self.order.iter().filter(|id| self.calls.get(*id).is_some_and(|c| !c.finished)).cloned().collect();
        for id in open {
            if let Some(c) = self.calls.get_mut(&id) {
                c.finished = true;
            }
            if self.calls.get(&id).is_some_and(|c| !c.emitted) {
                self.emit_call(&id, out);
            }
            let output =
                if interrupted { INTERRUPTED_TOOL_OUTPUT } else { "The app did not report a result for this call." };
            self.push_result(json!({ "toolCallId": id, "output": output, "isError": true }), out);
        }
    }

    /// The events that end the Nekko turn after the prompt's response:
    /// `usage`, then `done` or `error` (a user's Stop reads "Stopped", as in
    /// Nekko's own loop). An error already shown is not repeated.
    pub fn finish(&mut self, end: &TurnEnd) -> Vec<Mapped> {
        let mut out = Vec::new();
        let interrupted = end.outcome == Outcome::Interrupted;
        self.flush_into(interrupted, interrupted, &mut out);
        self.close_open_calls(interrupted, &mut out);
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

    /// The user's new message ended the turn: a stop, not a failure.
    pub fn interrupted_by_message(&mut self) -> Vec<Mapped> {
        if self.error_sent {
            return Vec::new();
        }
        self.error_sent = true;
        vec![self.event("error", json!({ "message": USER_STOPPED, "interruptedByMessage": true }))]
    }

    /// An error that ends the turn from outside the protocol (an exit, a kill).
    pub fn fail(&mut self, message: &str) -> Vec<Mapped> {
        if self.error_sent {
            return Vec::new();
        }
        vec![self.error(message)]
    }
}

fn is_blank(v: &Value) -> bool {
    match v {
        Value::Null => true,
        Value::Object(o) => o.is_empty(),
        Value::String(s) => s.trim().is_empty(),
        Value::Array(a) => a.is_empty(),
        _ => false,
    }
}

/// A message or thought chunk's text; images and resources are not shown.
fn chunk_text(update: &Value) -> Option<String> {
    let c = update.get("content")?;
    match str_at(c, "type") {
        Some("text") | None => str_at(c, "text").map(str::to_string),
        _ => None,
    }
}

fn first_str<'a>(v: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter().find_map(|k| v.get(*k).and_then(Value::as_str)).filter(|s| !s.is_empty())
}

/// An ACP call as a Nekko tool name and input. Kinds with a Nekko equivalent
/// take its name and its main field, so the rows read as they do for Nekko's
/// own tools (a shell command, a file read); the agent's own `rawInput` stays
/// in the input beside them, and its title as `title`.
fn call_name_input(c: &Call) -> (String, Value) {
    let mut input = match &c.raw_input {
        Value::Object(o) => o.clone(),
        Value::Null => Map::new(),
        other => {
            let mut m = Map::new();
            m.insert("input".into(), other.clone());
            m
        }
    };
    let location = c.locations.first().and_then(|l| str_at(l, "path")).map(str::to_string);
    let path = first_str(&c.raw_input, &["path", "filePath", "file_path"]).map(str::to_string).or(location);
    let mut set = |k: &str, v: Option<String>| {
        if let Some(v) = v {
            input.entry(k.to_string()).or_insert(Value::String(v));
        }
    };
    let name = match c.kind.as_str() {
        "execute" => {
            let command = match c.raw_input.get("command") {
                Some(Value::Array(a)) => Some(a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" ")),
                Some(Value::String(s)) => Some(s.clone()),
                _ => first_str(&c.raw_input, &["cmd"]).map(str::to_string),
            };
            set("command", command.filter(|s| !s.is_empty()).or_else(|| Some(c.title.clone())));
            "bash".to_string()
        }
        "read" => {
            set("path", path);
            "read_file".into()
        }
        "edit" => {
            set("path", path);
            "edit_file".into()
        }
        "delete" => {
            set("path", path);
            "delete_file".into()
        }
        "move" => {
            set("path", path);
            "move_file".into()
        }
        "search" => {
            set(
                "pattern",
                first_str(&c.raw_input, &["pattern", "query"]).map(str::to_string).or_else(|| Some(c.title.clone())),
            );
            "grep".into()
        }
        "fetch" => {
            set("url", first_str(&c.raw_input, &["url"]).map(str::to_string).or_else(|| Some(c.title.clone())));
            "fetch_url".into()
        }
        "think" | "switch_mode" => c.kind.clone(),
        _ => {
            let t = c.title.trim();
            if t.is_empty() { "tool".into() } else { t.chars().take(80).collect() }
        }
    };
    if !c.title.is_empty() {
        input.insert("title".into(), Value::String(c.title.clone()));
    }
    // What an edit changes, for the row to show.
    let diffs: Vec<Value> = c
        .content
        .iter()
        .filter(|i| str_at(i, "type") == Some("diff"))
        .map(|d| {
            let clip = |k: &str| {
                let s = str_at(d, k).unwrap_or_default();
                if s.len() > DIFF_MAX { format!("{}...", clip_at(s, DIFF_MAX)) } else { s.to_string() }
            };
            json!({ "path": str_at(d, "path").unwrap_or_default(), "oldText": clip("oldText"), "newText": clip("newText") })
        })
        .collect();
    if !diffs.is_empty() {
        input.insert("diff".into(), Value::Array(diffs));
    }
    (name, Value::Object(input))
}

/// `s` cut to at most `max` bytes on a character boundary.
fn clip_at(s: &str, max: usize) -> &str {
    let mut end = max.min(s.len());
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

/// The text of a finished call: its content, else its raw output.
fn call_output(c: &Call) -> String {
    let mut parts: Vec<String> = Vec::new();
    for item in &c.content {
        match str_at(item, "type") {
            Some("content") => {
                if let Some(t) = item.pointer("/content/text").and_then(Value::as_str) {
                    parts.push(t.to_string());
                }
            }
            Some("diff") => {
                let path = str_at(item, "path").unwrap_or_default();
                let lines = |k: &str| str_at(item, k).map_or(0, |s| s.lines().count());
                parts.push(format!("Changed {path} ({} lines before, {} after)", lines("oldText"), lines("newText")));
            }
            Some("terminal") => {
                parts.push(format!("(ran in terminal {})", str_at(item, "terminalId").unwrap_or_default()));
            }
            _ => {}
        }
    }
    let mut text = parts.join("\n");
    if text.trim().is_empty()
        && let Some(raw) = &c.raw_output
    {
        text = match raw {
            Value::String(s) => s.clone(),
            Value::Object(o) => ["output", "stdout", "text", "result"]
                .iter()
                .find_map(|k| o.get(*k).and_then(Value::as_str))
                .map_or_else(|| raw.to_string(), str::to_string),
            other => other.to_string(),
        };
    }
    if text.len() > OUTPUT_MAX {
        text = format!("{}\n[output cut]", clip_at(&text, OUTPUT_MAX));
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg(text: &str) -> Value {
        json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": text } })
    }

    fn kinds(items: &[Mapped]) -> Vec<String> {
        items
            .iter()
            .map(|i| match i {
                Mapped::Event(e) => e["type"].as_str().unwrap_or_default().to_string(),
                Mapped::Message(m) => format!("msg:{}", m["role"].as_str().unwrap_or_default()),
                Mapped::Plan(_) => "plan".into(),
                Mapped::Context { .. } => "context".into(),
                Mapped::Mode(_) => "mode".into(),
                Mapped::Commands(_) => "commands".into(),
            })
            .collect()
    }

    #[test]
    fn text_streams_and_the_turn_ends_with_done() {
        let mut m = Mapper::new("chat", "opencode");
        let mut out = m.update(&msg("Hel"));
        out.extend(m.update(&msg("lo")));
        out.extend(m.finish(&TurnEnd::from_response(&json!({ "stopReason": "end_turn" }), "OpenCode")));
        assert_eq!(kinds(&out), ["text", "text", "msg:assistant", "done"]);
        let Mapped::Message(message) = &out[2] else { panic!() };
        assert_eq!(message["content"], "Hello");
        let Mapped::Event(done) = &out[3] else { panic!() };
        assert_eq!((done["sessionId"].clone(), done["messageId"].clone()), (json!("chat"), message["id"].clone()));
    }

    #[test]
    fn a_tool_call_waits_for_its_input_then_one_row_and_one_result() {
        let mut m = Mapper::new("chat", "opencode");
        // Opens pending with nothing: no row yet.
        let open = m.update(&json!({ "sessionUpdate": "tool_call", "toolCallId": "t1", "title": "Run tests", "kind": "execute", "status": "pending" }));
        assert!(open.is_empty());
        // The input arrives: the row appears once, named for Nekko's shell tool.
        let run = m.update(&json!({
            "sessionUpdate": "tool_call_update", "toolCallId": "t1", "status": "in_progress",
            "rawInput": { "command": "cargo test" }
        }));
        assert_eq!(kinds(&run), ["tool_call"]);
        let Mapped::Event(e) = &run[0] else { panic!() };
        assert_eq!(e["call"]["name"], "bash");
        assert_eq!(e["call"]["input"]["command"], "cargo test");
        assert_eq!(e["call"]["executedBy"], "opencode");
        let done = m.update(&json!({
            "sessionUpdate": "tool_call_update", "toolCallId": "t1", "status": "completed",
            "content": [{ "type": "content", "content": { "type": "text", "text": "ok" } }]
        }));
        // The step closes before the result, and the saved call is the merged one.
        assert_eq!(kinds(&done), ["msg:assistant", "step", "msg:tool", "tool_result"]);
        let Mapped::Message(step) = &done[0] else { panic!() };
        assert_eq!(step["toolCalls"][0]["input"]["command"], "cargo test");
        let Mapped::Message(result) = &done[2] else { panic!() };
        assert_eq!(result["toolResult"], json!({ "toolCallId": "t1", "output": "ok" }));
        assert_eq!(m.steps(), 1);
    }

    #[test]
    fn a_failed_call_is_an_error_result_and_a_denied_one_says_so() {
        let mut m = Mapper::new("chat", "qwen-code");
        m.update(&json!({ "sessionUpdate": "tool_call", "toolCallId": "t1", "title": "Edit a.rs", "kind": "edit", "status": "pending",
            "locations": [{ "path": "C:/w/a.rs" }] }));
        m.mark_denied("t1");
        let out = m.update(&json!({ "sessionUpdate": "tool_call_update", "toolCallId": "t1", "status": "failed" }));
        let Some(Mapped::Message(result)) = out.iter().find(|i| matches!(i, Mapped::Message(m) if m["role"] == "tool"))
        else {
            panic!("{out:?}")
        };
        assert_eq!(result["toolResult"]["isError"], true);
        assert_eq!(result["toolResult"]["denied"], true);
        assert_eq!(m.nekko_call("t1").unwrap()["name"], "edit_file");
        assert_eq!(m.nekko_call("t1").unwrap()["input"]["path"], "C:/w/a.rs");
    }

    #[test]
    fn the_plan_replaces_the_whole_plan() {
        let mut m = Mapper::new("chat", "hermes");
        let out = m.update(&json!({ "sessionUpdate": "plan", "entries": [
            { "content": "Read the code", "priority": "high", "status": "completed" },
            { "content": "  ", "priority": "low", "status": "pending" },
            { "content": "Fix it", "priority": "high", "status": "in_progress" },
            { "content": "Test it", "priority": "medium", "status": "pending" },
        ] }));
        assert_eq!(
            out,
            vec![Mapped::Plan(vec![
                json!({ "id": "acp_1", "title": "Read the code", "status": "done" }),
                json!({ "id": "acp_2", "title": "Fix it", "status": "active" }),
                json!({ "id": "acp_3", "title": "Test it", "status": "pending" }),
            ])]
        );
    }

    #[test]
    fn a_stop_keeps_the_partial_reply_and_closes_open_calls() {
        let mut m = Mapper::new("chat", "opencode");
        m.update(&msg("Working on it"));
        m.update(&json!({ "sessionUpdate": "tool_call", "toolCallId": "t1", "title": "Run build", "kind": "execute", "status": "in_progress", "rawInput": { "command": "make" } }));
        let out = m.finish(&TurnEnd::from_response(&json!({ "stopReason": "cancelled" }), "OpenCode"));
        assert_eq!(kinds(&out), ["msg:assistant", "msg:tool", "tool_result", "error"]);
        let Mapped::Message(partial) = &out[0] else { panic!() };
        assert_eq!(partial["interrupted"], true);
        assert!(partial["content"].as_str().unwrap().starts_with("Working on it"));
        let Mapped::Event(err) = &out[3] else { panic!() };
        assert_eq!(err["message"], USER_STOPPED);
    }

    #[test]
    fn stop_reasons_other_than_end_turn() {
        let end = |r: &str| TurnEnd::from_response(&json!({ "stopReason": r }), "Pi").outcome;
        assert_eq!(end("end_turn"), Outcome::Completed);
        assert_eq!(end("cancelled"), Outcome::Interrupted);
        assert!(matches!(end("refusal"), Outcome::Failed(m) if m.starts_with("Pi's")));
        assert!(matches!(end("max_tokens"), Outcome::Failed(_)));
    }

    #[test]
    fn usage_and_context_are_read_when_reported() {
        let end = TurnEnd::from_response(
            &json!({ "stopReason": "end_turn", "usage": { "inputTokens": 12, "outputTokens": 5, "cachedReadTokens": 3 } }),
            "X",
        );
        assert_eq!(
            end.usage,
            Some(json!({ "inputTokens": 12, "outputTokens": 5, "cacheReadTokens": 3, "cacheWriteTokens": 0 }))
        );
        let mut m = Mapper::new("c", "x");
        assert_eq!(
            m.update(&json!({ "sessionUpdate": "usage_update", "used": 100, "size": 1000 })),
            vec![Mapped::Context { used: 100, size: 1000 }]
        );
        // Without a window there is nothing to gauge.
        assert!(m.update(&json!({ "sessionUpdate": "usage_update", "used": 100 })).is_empty());
    }

    #[test]
    fn calls_of_other_kinds_get_readable_names() {
        let mut m = Mapper::new("c", "x");
        m.update(&json!({ "sessionUpdate": "tool_call", "toolCallId": "a", "title": "Search the web", "kind": "other", "status": "in_progress" }));
        m.update(&json!({ "sessionUpdate": "tool_call", "toolCallId": "b", "title": "src/**/*.rs", "kind": "search", "status": "in_progress" }));
        assert_eq!(m.nekko_call("a").unwrap()["name"], "Search the web");
        assert_eq!(m.nekko_call("b").unwrap()["name"], "grep");
        assert_eq!(m.nekko_call("b").unwrap()["input"]["pattern"], "src/**/*.rs");
    }
}
