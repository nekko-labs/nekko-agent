//! The Model Server's other two wire formats, translated to and from the chat completions
//! every local model already speaks.
//!
//! - [`Api::Responses`]: OpenAI's Responses API (`POST /v1/responses`), which Codex CLI needs
//!   (custom providers there must use `wire_api = "responses"`).
//! - [`Api::Messages`]: Anthropic's Messages API (`POST /v1/messages`), which Claude Code needs
//!   through `ANTHROPIC_BASE_URL`.
//!
//! Each API module turns a request into a chat completions body ([`Api::to_chat`]), and turns
//! the model's reply back, whole ([`Api::reply`]) or as it streams ([`Api::emitter`]). The parts
//! the two share live here: reading a chat completion ([`ChatReply`]), reading a chat stream
//! chunk by chunk ([`ChatDecoder`] into [`Ev`]), and the body that runs a stream through an
//! [`Emitter`] without buffering it ([`Translated`]).

mod messages;
mod responses;

use axum::body::Body;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use bytes::Bytes;
use http_body::{Body as HttpBody, Frame, SizeHint};
use serde_json::{Map, Value, json};
use std::collections::VecDeque;
use std::convert::Infallible;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::task::{Context, Poll};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Api {
    Responses,
    Messages,
    /// `POST /v1/messages/count_tokens`.
    CountTokens,
}

/// What a request left behind that its reply needs: the model name the client asked for (echoed
/// back, so a client that sent `claude-sonnet-...` sees that name), and the request fields a
/// Responses reply repeats.
#[derive(Clone, Debug, Default)]
pub(crate) struct Ctx {
    pub model: String,
    pub echo: Map<String, Value>,
}

impl Api {
    /// The API a path (without its `/v1`) belongs to.
    pub(crate) fn for_path(bare: &str) -> Option<Api> {
        match bare {
            "/responses" => Some(Api::Responses),
            "/messages" => Some(Api::Messages),
            "/messages/count_tokens" => Some(Api::CountTokens),
            _ => None,
        }
    }

    /// The model the client named, if it did.
    pub(crate) fn requested_model(body: &Value) -> Option<String> {
        body.get("model").and_then(Value::as_str).filter(|m| !m.is_empty()).map(str::to_string)
    }

    /// The request as a chat completions body, without a `model` (the router pins it).
    pub(crate) fn to_chat(self, body: &Value) -> Result<(Value, Ctx), String> {
        match self {
            Api::Responses => responses::to_chat(body),
            Api::Messages | Api::CountTokens => messages::to_chat(body),
        }
    }

    /// A whole (not streamed) chat completion, as this API's reply.
    pub(crate) fn reply(self, ctx: &Ctx, chat: &Value) -> Value {
        let reply = ChatReply::parse(chat);
        match self {
            Api::Responses => responses::reply(ctx, &reply),
            Api::Messages | Api::CountTokens => messages::reply(ctx, &reply),
        }
    }

    /// Turns chat stream events into this API's server-sent events.
    pub(crate) fn emitter(self, ctx: Ctx) -> Box<dyn Emitter> {
        match self {
            Api::Responses => Box::new(responses::Stream::new(ctx)),
            Api::Messages | Api::CountTokens => Box::new(messages::Stream::new(ctx)),
        }
    }

    /// An error in this API's own shape, so its SDK can read it.
    pub(crate) fn error(self, status: u16, message: impl Into<String>) -> Response {
        let status = StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_GATEWAY);
        let message = message.into();
        let body = match self {
            Api::Messages | Api::CountTokens => messages::error_body(status.as_u16(), &message),
            Api::Responses => responses::error_body(status.as_u16(), &message),
        };
        (status, axum::Json(body)).into_response()
    }

    /// The message inside an error the model server sent (`{"error":{"message":..}}`).
    pub(crate) fn upstream_message(body: &[u8]) -> String {
        let v: Option<Value> = serde_json::from_slice(body).ok();
        let found = v.as_ref().and_then(|v| {
            let e = v.get("error")?;
            e.get("message").or(Some(e)).and_then(Value::as_str).map(str::to_string)
        });
        found.unwrap_or_else(|| {
            let text = String::from_utf8_lossy(body);
            let text = text.trim();
            if text.is_empty() {
                "The model server returned an error.".into()
            } else {
                text.chars().take(500).collect()
            }
        })
    }
}

/// A rough token count for `count_tokens`: about four characters a token over the translated
/// request, which is close enough for the budgeting clients do with it and costs no model load.
pub(crate) fn estimate_tokens(chat: &Value) -> u64 {
    let mut chars = 0usize;
    for key in ["messages", "tools"] {
        if let Some(v) = chat.get(key) {
            chars += v.to_string().len();
        }
    }
    chars.div_ceil(4) as u64
}

/// A short unique id (`msg_...`, `resp_...`): the clock plus a counter, which is all a local
/// reply needs to tell itself apart.
pub(crate) fn new_id(prefix: &str) -> String {
    static N: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("{prefix}_{:x}{:04x}", nanos as u64, N.fetch_add(1, Ordering::Relaxed) & 0xffff)
}

pub(crate) fn unix_seconds() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// One server-sent event.
pub(crate) fn sse(event: &str, data: &Value) -> Bytes {
    Bytes::from(format!("event: {event}\ndata: {data}\n\n"))
}

/// Text out of a message or tool-result `content`: a string, or an array of `{type, text}` parts.
pub(crate) fn text_of(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts
            .iter()
            .filter_map(|p| match p {
                Value::String(s) => Some(s.as_str()),
                _ => p.get("text").and_then(Value::as_str),
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// What a chat completion's request carries over unchanged.
pub(crate) fn copy_sampling(from: &Value, to: &mut Map<String, Value>, names: &[(&str, &str)]) {
    for (from_key, to_key) in names {
        if let Some(v) = from.get(*from_key).filter(|v| !v.is_null()) {
            to.insert((*to_key).into(), v.clone());
        }
    }
}

/// Puts the system text first as one message, and leaves the rest in order: some chat templates
/// refuse a system message anywhere but the start.
pub(crate) fn with_system(system: Vec<String>, messages: Vec<Value>) -> Vec<Value> {
    let system: Vec<String> = system.into_iter().filter(|s| !s.trim().is_empty()).collect();
    let mut out = Vec::with_capacity(messages.len() + 1);
    if !system.is_empty() {
        out.push(json!({ "role": "system", "content": system.join("\n\n") }));
    }
    out.extend(messages);
    out
}

/// One function call a model made.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct ToolCall {
    pub id: String,
    pub name: String,
    /// The arguments as the model wrote them: a JSON object in a string.
    pub arguments: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Usage {
    pub input: u64,
    pub output: u64,
    pub cached: u64,
}

impl Usage {
    fn from_chat(v: &Value) -> Option<Usage> {
        if let Some(u) = v.get("usage").filter(|u| u.is_object()) {
            let n = |k: &str| u.get(k).and_then(Value::as_u64).unwrap_or(0);
            return Some(Usage {
                input: n("prompt_tokens"),
                output: n("completion_tokens"),
                cached: u.pointer("/prompt_tokens_details/cached_tokens").and_then(Value::as_u64).unwrap_or(0),
            });
        }
        // llama-server's own numbers, for a build that leaves `usage` out.
        let t = v.get("timings").filter(|t| t.is_object())?;
        let n = |k: &str| t.get(k).and_then(Value::as_f64).unwrap_or(0.0) as u64;
        Some(Usage { input: n("prompt_n") + n("cache_n"), output: n("predicted_n"), cached: n("cache_n") })
    }
}

/// A whole chat completion, reduced to what the two APIs use.
#[derive(Clone, Debug, Default)]
pub(crate) struct ChatReply {
    pub reasoning: String,
    pub text: String,
    pub tools: Vec<ToolCall>,
    pub finish: Option<String>,
    pub usage: Usage,
}

impl ChatReply {
    pub(crate) fn parse(chat: &Value) -> ChatReply {
        let mut r = ChatReply::default();
        let choice = chat.pointer("/choices/0");
        let message = choice.and_then(|c| c.get("message"));
        if let Some(m) = message {
            r.text = m.get("content").map(text_of).unwrap_or_default();
            r.reasoning = m.get("reasoning_content").and_then(Value::as_str).unwrap_or_default().to_string();
            for (i, call) in m.get("tool_calls").and_then(Value::as_array).into_iter().flatten().enumerate() {
                let f = call.get("function");
                let arguments = match f.and_then(|f| f.get("arguments")) {
                    Some(Value::String(s)) => s.clone(),
                    Some(Value::Null) | None => "{}".into(),
                    Some(other) => other.to_string(),
                };
                r.tools.push(ToolCall {
                    id: call
                        .get("id")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .unwrap_or_else(|| format!("call_{i}")),
                    name: f.and_then(|f| f.get("name")).and_then(Value::as_str).unwrap_or_default().to_string(),
                    arguments,
                });
            }
        }
        r.finish = choice.and_then(|c| c.get("finish_reason")).and_then(Value::as_str).map(str::to_string);
        r.usage = Usage::from_chat(chat).unwrap_or_default();
        r
    }
}

/// What a chat stream chunk said, in the order it said it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Ev {
    Reasoning(String),
    Text(String),
    /// A function call began; `index` is the model's own number for it.
    ToolStart {
        index: usize,
        id: String,
        name: String,
    },
    ToolArgs {
        index: usize,
        delta: String,
    },
    Finish(String),
    Usage(Usage),
}

/// Reads chat completion chunks (`choices[0].delta`) into [`Ev`]s.
#[derive(Default)]
pub(crate) struct ChatDecoder {
    seen_tools: Vec<usize>,
}

impl ChatDecoder {
    pub(crate) fn chunk(&mut self, v: &Value) -> Vec<Ev> {
        let mut out = Vec::new();
        let choice = v.pointer("/choices/0");
        if let Some(delta) = choice.and_then(|c| c.get("delta")) {
            if let Some(s) = delta.get("reasoning_content").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                out.push(Ev::Reasoning(s.into()));
            }
            if let Some(s) = delta.get("content").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                out.push(Ev::Text(s.into()));
            }
            for (k, call) in delta.get("tool_calls").and_then(Value::as_array).into_iter().flatten().enumerate() {
                let index = call.get("index").and_then(Value::as_u64).map(|i| i as usize).unwrap_or(k);
                let f = call.get("function");
                if !self.seen_tools.contains(&index) {
                    self.seen_tools.push(index);
                    let id = call.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string);
                    out.push(Ev::ToolStart {
                        index,
                        id: id.unwrap_or_else(|| new_id("call")),
                        name: f.and_then(|f| f.get("name")).and_then(Value::as_str).unwrap_or_default().into(),
                    });
                }
                if let Some(a) = f.and_then(|f| f.get("arguments")).and_then(Value::as_str).filter(|a| !a.is_empty()) {
                    out.push(Ev::ToolArgs { index, delta: a.into() });
                }
            }
        }
        if let Some(r) = choice.and_then(|c| c.get("finish_reason")).and_then(Value::as_str) {
            out.push(Ev::Finish(r.into()));
        }
        if let Some(u) = Usage::from_chat(v) {
            out.push(Ev::Usage(u));
        }
        out
    }
}

/// Writes one API's server-sent events from chat stream events.
pub(crate) trait Emitter: Send {
    fn ev(&mut self, ev: Ev, out: &mut Vec<Bytes>);
    /// The model server said something went wrong mid-stream.
    fn error(&mut self, message: &str, out: &mut Vec<Bytes>);
    /// The chat stream ended: close what is open and send the final events.
    fn finish(&mut self, out: &mut Vec<Bytes>);
}

/// A chat completions stream on its way to the client as another API's events. Nothing is held
/// back beyond the line being read, and a client that hangs up drops the upstream body with it.
pub(crate) struct Translated {
    inner: Body,
    buf: Vec<u8>,
    decoder: ChatDecoder,
    emitter: Box<dyn Emitter>,
    queue: VecDeque<Bytes>,
    done: bool,
}

impl Translated {
    pub(crate) fn new(inner: Body, emitter: Box<dyn Emitter>) -> Self {
        Translated {
            inner,
            buf: Vec::new(),
            decoder: ChatDecoder::default(),
            emitter,
            queue: VecDeque::new(),
            done: false,
        }
    }

    fn line(&mut self, line: &[u8], out: &mut Vec<Bytes>) {
        if self.done {
            return;
        }
        let Ok(line) = std::str::from_utf8(line) else { return };
        let Some(data) = line.trim_end_matches('\r').strip_prefix("data:") else { return };
        let data = data.trim();
        if data.is_empty() {
            return;
        }
        if data == "[DONE]" {
            self.end(out);
            return;
        }
        let Ok(v) = serde_json::from_str::<Value>(data) else { return };
        if let Some(e) = v.get("error").filter(|e| !e.is_null()) {
            let message = e.get("message").and_then(Value::as_str).or(e.as_str()).unwrap_or("The model server failed.");
            self.emitter.error(message, out);
            self.done = true;
            return;
        }
        for ev in self.decoder.chunk(&v) {
            self.emitter.ev(ev, out);
        }
    }

    fn end(&mut self, out: &mut Vec<Bytes>) {
        if !self.done {
            self.done = true;
            self.emitter.finish(out);
        }
    }

    fn feed(&mut self, data: &[u8], out: &mut Vec<Bytes>) {
        self.buf.extend_from_slice(data);
        while let Some(at) = self.buf.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = self.buf.drain(..=at).collect();
            self.line(&line, out);
        }
    }
}

impl HttpBody for Translated {
    type Data = Bytes;
    type Error = Infallible;

    fn poll_frame(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, Infallible>>> {
        loop {
            if let Some(b) = self.queue.pop_front() {
                return Poll::Ready(Some(Ok(Frame::data(b))));
            }
            if self.done {
                return Poll::Ready(None);
            }
            let mut out = Vec::new();
            match Pin::new(&mut self.inner).poll_frame(cx) {
                Poll::Pending => return Poll::Pending,
                Poll::Ready(Some(Ok(frame))) => {
                    if let Some(data) = frame.data_ref() {
                        self.feed(data, &mut out);
                    }
                }
                Poll::Ready(Some(Err(e))) => {
                    if !self.done {
                        self.emitter.error(&format!("The model server stopped responding: {e}"), &mut out);
                        self.done = true;
                    }
                    self.buf.clear();
                }
                Poll::Ready(None) => {
                    if !self.buf.is_empty() {
                        let rest = std::mem::take(&mut self.buf);
                        self.line(&rest, &mut out);
                    }
                    // The model server hung up without `[DONE]`: still end the reply cleanly.
                    self.end(&mut out);
                }
            }
            self.queue.extend(out);
        }
    }

    fn is_end_stream(&self) -> bool {
        self.done && self.queue.is_empty()
    }

    fn size_hint(&self) -> SizeHint {
        SizeHint::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_text_reasoning_tools_and_usage_in_order() {
        let mut d = ChatDecoder::default();
        let evs = d.chunk(&json!({ "choices": [{ "delta": { "reasoning_content": "hm", "content": "hi" } }] }));
        assert_eq!(evs, vec![Ev::Reasoning("hm".into()), Ev::Text("hi".into())]);
        let evs = d.chunk(&json!({ "choices": [{ "delta": { "tool_calls": [{ "index": 0, "id": "c1", "function": { "name": "ls", "arguments": "" } }] } }] }));
        assert_eq!(evs, vec![Ev::ToolStart { index: 0, id: "c1".into(), name: "ls".into() }]);
        let evs = d.chunk(&json!({ "choices": [{ "delta": { "tool_calls": [{ "index": 0, "function": { "arguments": "{\"a\"" } }] } }] }));
        assert_eq!(evs, vec![Ev::ToolArgs { index: 0, delta: "{\"a\"".into() }]);
        let evs = d.chunk(&json!({ "choices": [{ "finish_reason": "tool_calls", "delta": {} }], "timings": { "prompt_n": 3, "cache_n": 4, "predicted_n": 5 } }));
        assert_eq!(evs, vec![Ev::Finish("tool_calls".into()), Ev::Usage(Usage { input: 7, output: 5, cached: 4 })]);
        let evs = d.chunk(&json!({ "choices": [], "usage": { "prompt_tokens": 9, "completion_tokens": 2 } }));
        assert_eq!(evs, vec![Ev::Usage(Usage { input: 9, output: 2, cached: 0 })]);
    }

    #[test]
    fn reads_a_whole_reply() {
        let r = ChatReply::parse(&json!({
            "choices": [{ "finish_reason": "tool_calls", "message": { "content": "ok", "reasoning_content": "think",
                "tool_calls": [{ "id": "c1", "function": { "name": "ls", "arguments": "{\"p\":1}" } }] } }],
            "usage": { "prompt_tokens": 10, "completion_tokens": 4, "prompt_tokens_details": { "cached_tokens": 6 } }
        }));
        assert_eq!((r.text.as_str(), r.reasoning.as_str()), ("ok", "think"));
        assert_eq!(r.tools, vec![ToolCall { id: "c1".into(), name: "ls".into(), arguments: "{\"p\":1}".into() }]);
        assert_eq!(r.usage, Usage { input: 10, output: 4, cached: 6 });
    }

    #[test]
    fn upstream_errors_keep_their_message() {
        assert_eq!(
            Api::upstream_message(br#"{"error":{"message":"context too long","code":400}}"#),
            "context too long"
        );
        assert_eq!(Api::upstream_message(b"plain text"), "plain text");
        assert!(Api::upstream_message(b"").contains("model server"));
    }

    #[test]
    fn counts_roughly_four_characters_a_token() {
        let n = estimate_tokens(&json!({ "messages": [{ "role": "user", "content": "hello world" }] }));
        assert!((5..=20).contains(&n), "{n}");
    }
}
