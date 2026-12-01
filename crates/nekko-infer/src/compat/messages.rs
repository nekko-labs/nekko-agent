//! Anthropic's Messages API (`POST /v1/messages`) on top of chat completions, for Claude Code.

use super::{ChatReply, Ctx, Emitter, Ev, Usage, copy_sampling, new_id, sse, text_of, with_system};
use bytes::Bytes;
use serde_json::{Map, Value, json};

/// Anthropic's error shape, with the error type its SDK switches on.
pub(super) fn error_body(status: u16, message: &str) -> Value {
    let kind = match status {
        400 | 409 | 422 => "invalid_request_error",
        401 => "authentication_error",
        403 => "permission_error",
        404 => "not_found_error",
        413 => "request_too_large",
        429 => "rate_limit_error",
        503 | 529 => "overloaded_error",
        _ => "api_error",
    };
    json!({ "type": "error", "error": { "type": kind, "message": message } })
}

fn stop_reason(finish: Option<&str>, used_tools: bool) -> &'static str {
    match finish {
        _ if used_tools => "tool_use",
        Some("length") => "max_tokens",
        _ => "end_turn",
    }
}

/// An Anthropic image block as a chat `image_url` part.
fn image_part(block: &Value) -> Option<Value> {
    let source = block.get("source")?;
    let url = match source.get("type").and_then(Value::as_str) {
        Some("base64") => format!(
            "data:{};base64,{}",
            source.get("media_type").and_then(Value::as_str).unwrap_or("image/png"),
            source.get("data").and_then(Value::as_str)?
        ),
        Some("url") => source.get("url").and_then(Value::as_str)?.to_string(),
        _ => return None,
    };
    Some(json!({ "type": "image_url", "image_url": { "url": url } }))
}

/// One user turn: its tool results become `tool` messages (they must directly follow the
/// assistant message that asked), and what is left (text, images) one user message after them.
fn user_turn(content: &Value, out: &mut Vec<Value>) {
    let Some(blocks) = content.as_array() else {
        out.push(json!({ "role": "user", "content": text_of(content) }));
        return;
    };
    let mut parts: Vec<Value> = Vec::new();
    let mut late: Vec<Value> = Vec::new();
    for block in blocks {
        match block.get("type").and_then(Value::as_str) {
            Some("text") => {
                let t = block.get("text").and_then(Value::as_str).unwrap_or_default();
                if !t.is_empty() {
                    parts.push(json!({ "type": "text", "text": t }));
                }
            }
            Some("image") => parts.extend(image_part(block)),
            Some("tool_result") => {
                let inner = block.get("content").cloned().unwrap_or(Value::Null);
                let mut text = text_of(&inner);
                if block.get("is_error").and_then(Value::as_bool) == Some(true) {
                    text = format!("Error: {text}");
                }
                // A tool message carries text only; a picture a tool returned rides in the
                // user message after it.
                for img in inner
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|b| b.get("type").and_then(Value::as_str) == Some("image"))
                {
                    late.extend(image_part(img));
                }
                out.push(json!({
                    "role": "tool",
                    "tool_call_id": block.get("tool_use_id").and_then(Value::as_str).unwrap_or_default(),
                    "content": text,
                }));
            }
            _ => {}
        }
    }
    parts.extend(late);
    if parts.is_empty() {
        return;
    }
    if parts.iter().all(|p| p["type"] == "text") {
        let text: Vec<&str> = parts.iter().filter_map(|p| p["text"].as_str()).collect();
        out.push(json!({ "role": "user", "content": text.join("\n") }));
    } else {
        out.push(json!({ "role": "user", "content": parts }));
    }
}

fn assistant_turn(content: &Value, out: &mut Vec<Value>) {
    let Some(blocks) = content.as_array() else {
        out.push(json!({ "role": "assistant", "content": text_of(content) }));
        return;
    };
    let mut text: Vec<&str> = Vec::new();
    let mut calls: Vec<Value> = Vec::new();
    for block in blocks {
        match block.get("type").and_then(Value::as_str) {
            Some("text") => text.extend(block.get("text").and_then(Value::as_str)),
            Some("tool_use") => calls.push(json!({
                "id": block.get("id").and_then(Value::as_str).unwrap_or_default(),
                "type": "function",
                "function": {
                    "name": block.get("name").and_then(Value::as_str).unwrap_or_default(),
                    "arguments": block.get("input").cloned().unwrap_or(json!({})).to_string(),
                },
            })),
            // Earlier thinking is not replayed: chat templates drop it too.
            _ => {}
        }
    }
    let mut m = json!({ "role": "assistant", "content": if text.is_empty() && !calls.is_empty() { Value::Null } else { json!(text.join("\n")) } });
    if !calls.is_empty() {
        m["tool_calls"] = Value::Array(calls);
    }
    out.push(m);
}

/// Tools the model can call: only Anthropic's custom (client-run) tools. Its server-side tools
/// (web search, computer use) have no `input_schema` and nothing here to run them.
fn tools(body: &Value) -> Vec<Value> {
    body.get("tools")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|t| t.get("type").and_then(Value::as_str).is_none_or(|k| k == "custom"))
        .filter_map(|t| {
            let name = t.get("name")?.as_str()?;
            let mut f = json!({ "name": name, "parameters": t.get("input_schema").cloned().unwrap_or(json!({ "type": "object", "properties": {} })) });
            if let Some(d) = t.get("description").and_then(Value::as_str) {
                f["description"] = json!(d);
            }
            Some(json!({ "type": "function", "function": f }))
        })
        .collect()
}

pub(super) fn to_chat(body: &Value) -> Result<(Value, Ctx), String> {
    let obj = body.as_object().ok_or("The request body must be a JSON object.")?;
    let raw = obj.get("messages").and_then(Value::as_array).ok_or("messages: Field required")?;
    let mut system = vec![obj.get("system").map(text_of).unwrap_or_default()];
    let mut messages = Vec::new();
    for m in raw {
        let content = m.get("content").unwrap_or(&Value::Null);
        match m.get("role").and_then(Value::as_str) {
            Some("user") => user_turn(content, &mut messages),
            Some("assistant") => assistant_turn(content, &mut messages),
            // Not in Anthropic's spec, but Claude Code sends system reminders as turns of their own.
            Some("system") => system.push(text_of(content)),
            other => {
                return Err(format!("messages: role must be user or assistant, got {}.", other.unwrap_or("nothing")));
            }
        }
    }
    let mut chat = Map::new();
    chat.insert("messages".into(), Value::Array(with_system(system, messages)));
    copy_sampling(
        body,
        &mut chat,
        &[
            ("max_tokens", "max_tokens"),
            ("temperature", "temperature"),
            ("top_p", "top_p"),
            ("top_k", "top_k"),
            ("stop_sequences", "stop"),
        ],
    );
    let tools = tools(body);
    if !tools.is_empty() {
        chat.insert("tools".into(), Value::Array(tools));
        let choice = body.get("tool_choice");
        match choice.and_then(|c| c.get("type")).and_then(Value::as_str) {
            Some("any") => {
                chat.insert("tool_choice".into(), json!("required"));
            }
            Some("none") => {
                chat.insert("tool_choice".into(), json!("none"));
            }
            Some("tool") => {
                if let Some(name) = choice.and_then(|c| c.get("name")).and_then(Value::as_str) {
                    chat.insert("tool_choice".into(), json!({ "type": "function", "function": { "name": name } }));
                }
            }
            _ => {}
        }
        if choice.and_then(|c| c.get("disable_parallel_tool_use")).and_then(Value::as_bool) == Some(true) {
            chat.insert("parallel_tool_calls".into(), json!(false));
        }
    }
    let stream = body.get("stream").and_then(Value::as_bool).unwrap_or(false);
    chat.insert("stream".into(), json!(stream));
    if stream {
        chat.insert("stream_options".into(), json!({ "include_usage": true }));
    }
    let ctx = Ctx { model: super::Api::requested_model(body).unwrap_or_default(), echo: Map::new() };
    Ok((Value::Object(chat), ctx))
}

fn usage_json(u: Usage) -> Value {
    json!({ "input_tokens": u.input, "output_tokens": u.output })
}

pub(super) fn reply(ctx: &Ctx, r: &ChatReply) -> Value {
    let mut content = Vec::new();
    if !r.reasoning.is_empty() {
        content.push(json!({ "type": "thinking", "thinking": r.reasoning, "signature": "" }));
    }
    if !r.text.is_empty() {
        content.push(json!({ "type": "text", "text": r.text }));
    }
    for t in &r.tools {
        let input: Value = serde_json::from_str(&t.arguments).ok().filter(Value::is_object).unwrap_or(json!({}));
        content.push(json!({ "type": "tool_use", "id": t.id, "name": t.name, "input": input }));
    }
    json!({
        "id": new_id("msg"),
        "type": "message",
        "role": "assistant",
        "model": ctx.model,
        "content": content,
        "stop_reason": stop_reason(r.finish.as_deref(), !r.tools.is_empty()),
        "stop_sequence": null,
        "usage": usage_json(r.usage),
    })
}

#[derive(PartialEq, Clone, Copy)]
enum Open {
    Thinking,
    Text,
    Tool(usize),
}

/// `message_start`, then one `content_block_*` run per thinking, text or tool-call block, then
/// `message_delta` (stop reason, usage) and `message_stop`.
pub(super) struct Stream {
    ctx: Ctx,
    started: bool,
    ended: bool,
    open: Option<(Open, usize)>,
    next_block: usize,
    used_tools: bool,
    finish: Option<String>,
    usage: Usage,
}

impl Stream {
    pub(super) fn new(ctx: Ctx) -> Self {
        Stream {
            ctx,
            started: false,
            ended: false,
            open: None,
            next_block: 0,
            used_tools: false,
            finish: None,
            usage: Usage::default(),
        }
    }

    fn start(&mut self, out: &mut Vec<Bytes>) {
        if self.started {
            return;
        }
        self.started = true;
        out.push(sse(
            "message_start",
            &json!({ "type": "message_start", "message": {
                "id": new_id("msg"), "type": "message", "role": "assistant", "model": self.ctx.model,
                "content": [], "stop_reason": null, "stop_sequence": null,
                "usage": { "input_tokens": 0, "output_tokens": 0 },
            } }),
        ));
        out.push(sse("ping", &json!({ "type": "ping" })));
    }

    fn close(&mut self, out: &mut Vec<Bytes>) {
        if let Some((_, index)) = self.open.take() {
            out.push(sse("content_block_stop", &json!({ "type": "content_block_stop", "index": index })));
        }
    }

    fn open_block(&mut self, kind: Open, block: Value, out: &mut Vec<Bytes>) -> usize {
        self.close(out);
        let index = self.next_block;
        self.next_block += 1;
        self.open = Some((kind, index));
        out.push(sse(
            "content_block_start",
            &json!({ "type": "content_block_start", "index": index, "content_block": block }),
        ));
        index
    }

    fn delta(&self, index: usize, delta: Value, out: &mut Vec<Bytes>) {
        out.push(sse("content_block_delta", &json!({ "type": "content_block_delta", "index": index, "delta": delta })));
    }
}

impl Emitter for Stream {
    fn ev(&mut self, ev: Ev, out: &mut Vec<Bytes>) {
        if self.ended {
            return;
        }
        self.start(out);
        match ev {
            Ev::Reasoning(s) => {
                let index = match self.open {
                    Some((Open::Thinking, i)) => i,
                    _ => self.open_block(
                        Open::Thinking,
                        json!({ "type": "thinking", "thinking": "", "signature": "" }),
                        out,
                    ),
                };
                self.delta(index, json!({ "type": "thinking_delta", "thinking": s }), out);
            }
            Ev::Text(s) => {
                let index = match self.open {
                    Some((Open::Text, i)) => i,
                    _ => self.open_block(Open::Text, json!({ "type": "text", "text": "" }), out),
                };
                self.delta(index, json!({ "type": "text_delta", "text": s }), out);
            }
            Ev::ToolStart { index, id, name } => {
                self.used_tools = true;
                self.open_block(
                    Open::Tool(index),
                    json!({ "type": "tool_use", "id": id, "name": name, "input": {} }),
                    out,
                );
            }
            Ev::ToolArgs { index, delta } => {
                // llama.cpp streams one call at a time; a stray fragment for a call that is
                // not the open one has nowhere to go.
                if let Some((Open::Tool(t), block)) = self.open
                    && t == index
                {
                    self.delta(block, json!({ "type": "input_json_delta", "partial_json": delta }), out);
                }
            }
            Ev::Finish(r) => self.finish = Some(r),
            Ev::Usage(u) => self.usage = u,
        }
    }

    fn error(&mut self, message: &str, out: &mut Vec<Bytes>) {
        if self.ended {
            return;
        }
        self.ended = true;
        self.start(out);
        self.close(out);
        out.push(sse("error", &json!({ "type": "error", "error": { "type": "api_error", "message": message } })));
    }

    fn finish(&mut self, out: &mut Vec<Bytes>) {
        if self.ended {
            return;
        }
        self.ended = true;
        self.start(out);
        self.close(out);
        out.push(sse(
            "message_delta",
            &json!({ "type": "message_delta",
                "delta": { "stop_reason": stop_reason(self.finish.as_deref(), self.used_tools), "stop_sequence": null },
                "usage": usage_json(self.usage) }),
        ));
        out.push(sse("message_stop", &json!({ "type": "message_stop" })));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::compat::ChatDecoder;

    fn chat(body: Value) -> Value {
        to_chat(&body).unwrap().0
    }

    #[test]
    fn translates_system_text_and_sampling() {
        let c = chat(json!({
            "model": "claude-sonnet-4", "max_tokens": 64, "temperature": 0.2, "top_k": 5, "stop_sequences": ["END"],
            "system": [{ "type": "text", "text": "Be brief.", "cache_control": { "type": "ephemeral" } }, { "type": "text", "text": "No lists." }],
            "messages": [
                { "role": "user", "content": "hi" },
                { "role": "assistant", "content": [{ "type": "text", "text": "hello" }] },
                { "role": "user", "content": [{ "type": "text", "text": "a" }, { "type": "text", "text": "b" }] },
            ],
        }));
        assert_eq!(
            c["messages"],
            json!([
                { "role": "system", "content": "Be brief.\nNo lists." },
                { "role": "user", "content": "hi" },
                { "role": "assistant", "content": "hello" },
                { "role": "user", "content": "a\nb" },
            ])
        );
        assert_eq!(
            (c["max_tokens"].clone(), c["temperature"].clone(), c["top_k"].clone(), c["stop"].clone()),
            (json!(64), json!(0.2), json!(5), json!(["END"]))
        );
        assert_eq!(c["stream"], false);
        assert!(c.get("model").is_none());
    }

    #[test]
    fn translates_tool_use_and_results_across_turns() {
        let c = chat(json!({
            "max_tokens": 10,
            "tools": [
                { "name": "get_weather", "description": "Weather", "input_schema": { "type": "object", "properties": { "city": { "type": "string" } } } },
                { "type": "web_search_20250305", "name": "web_search" },
            ],
            "tool_choice": { "type": "any", "disable_parallel_tool_use": true },
            "messages": [
                { "role": "user", "content": "weather in Oslo?" },
                { "role": "assistant", "content": [
                    { "type": "text", "text": "Checking." },
                    { "type": "tool_use", "id": "toolu_1", "name": "get_weather", "input": { "city": "Oslo" } } ] },
                { "role": "user", "content": [
                    { "type": "tool_result", "tool_use_id": "toolu_1", "content": [{ "type": "text", "text": "3C" }] },
                    { "type": "text", "text": "and then?" } ] },
            ],
        }));
        assert_eq!(c["tools"].as_array().unwrap().len(), 1);
        assert_eq!(c["tools"][0]["function"]["name"], "get_weather");
        assert_eq!(c["tools"][0]["function"]["parameters"]["properties"]["city"]["type"], "string");
        assert_eq!((c["tool_choice"].clone(), c["parallel_tool_calls"].clone()), (json!("required"), json!(false)));
        let m = c["messages"].as_array().unwrap();
        assert_eq!(
            m[1],
            json!({ "role": "assistant", "content": "Checking.", "tool_calls": [
            { "id": "toolu_1", "type": "function", "function": { "name": "get_weather", "arguments": "{\"city\":\"Oslo\"}" } } ] })
        );
        assert_eq!(m[2], json!({ "role": "tool", "tool_call_id": "toolu_1", "content": "3C" }));
        assert_eq!(m[3], json!({ "role": "user", "content": "and then?" }));
    }

    #[test]
    fn tool_choice_by_name_and_error_results_and_images() {
        let c = chat(json!({
            "tools": [{ "name": "run", "input_schema": { "type": "object" } }],
            "tool_choice": { "type": "tool", "name": "run" },
            "messages": [
                { "role": "assistant", "content": [{ "type": "tool_use", "id": "t", "name": "run", "input": {} }] },
                { "role": "user", "content": [
                    { "type": "tool_result", "tool_use_id": "t", "is_error": true, "content": "boom" },
                    { "type": "image", "source": { "type": "base64", "media_type": "image/jpeg", "data": "AAAA" } } ] },
            ],
        }));
        assert_eq!(c["tool_choice"], json!({ "type": "function", "function": { "name": "run" } }));
        assert_eq!(c["messages"][0]["content"], Value::Null);
        assert_eq!(c["messages"][1]["content"], "Error: boom");
        assert_eq!(c["messages"][2]["content"][0]["image_url"]["url"], "data:image/jpeg;base64,AAAA");
    }

    #[test]
    fn rejects_a_bad_request_in_words() {
        assert!(to_chat(&json!({ "model": "m" })).unwrap_err().contains("messages"));
        assert!(to_chat(&json!({ "messages": [{ "role": "tool", "content": "x" }] })).unwrap_err().contains("role"));
        let c = chat(
            json!({ "system": "a", "messages": [{ "role": "user", "content": "q" }, { "role": "system", "content": "b" }] }),
        );
        assert_eq!(
            c["messages"],
            json!([{ "role": "system", "content": "a

b" }, { "role": "user", "content": "q" }])
        );
        assert!(to_chat(&json!("nope")).is_err());
    }

    #[test]
    fn replies_with_text_tools_thinking_and_stop_reasons() {
        let ctx = Ctx { model: "claude-sonnet-4".into(), echo: Map::new() };
        let r = reply(
            &ctx,
            &ChatReply::parse(&json!({
                "choices": [{ "finish_reason": "tool_calls", "message": { "content": "Checking.", "reasoning_content": "hmm",
                    "tool_calls": [{ "id": "c1", "function": { "name": "ls", "arguments": "{\"p\":\"/\"}" } }] } }],
                "usage": { "prompt_tokens": 11, "completion_tokens": 7 },
            })),
        );
        assert_eq!(r["type"], "message");
        assert_eq!(r["model"], "claude-sonnet-4");
        assert_eq!(r["stop_reason"], "tool_use");
        assert_eq!(r["usage"], json!({ "input_tokens": 11, "output_tokens": 7 }));
        assert_eq!(r["content"][0]["type"], "thinking");
        assert_eq!(r["content"][1], json!({ "type": "text", "text": "Checking." }));
        assert_eq!(r["content"][2], json!({ "type": "tool_use", "id": "c1", "name": "ls", "input": { "p": "/" } }));

        let cut = reply(
            &ctx,
            &ChatReply::parse(&json!({ "choices": [{ "finish_reason": "length", "message": { "content": "x" } }] })),
        );
        assert_eq!(cut["stop_reason"], "max_tokens");
        let done = reply(
            &ctx,
            &ChatReply::parse(&json!({ "choices": [{ "finish_reason": "stop", "message": { "content": "x" } }] })),
        );
        assert_eq!(done["stop_reason"], "end_turn");
    }

    #[test]
    fn errors_use_anthropics_shape() {
        assert_eq!(
            error_body(401, "no"),
            json!({ "type": "error", "error": { "type": "authentication_error", "message": "no" } })
        );
        assert_eq!(error_body(404, "x")["error"]["type"], "not_found_error");
        assert_eq!(error_body(500, "x")["error"]["type"], "api_error");
    }

    /// Runs chat chunks through the decoder and the emitter, returning the event names and data.
    fn run(chunks: &[Value]) -> Vec<(String, Value)> {
        let mut d = ChatDecoder::default();
        let mut s = Stream::new(Ctx { model: "claude-x".into(), echo: Map::new() });
        let mut out = Vec::new();
        for c in chunks {
            for ev in d.chunk(c) {
                s.ev(ev, &mut out);
            }
        }
        s.finish(&mut out);
        s.finish(&mut out);
        out.iter()
            .map(|b| {
                let t = String::from_utf8(b.to_vec()).unwrap();
                let (e, d) = t.trim().split_once("\ndata: ").unwrap();
                (e.trim_start_matches("event: ").to_string(), serde_json::from_str(d).unwrap())
            })
            .collect()
    }

    fn names(evs: &[(String, Value)]) -> Vec<&str> {
        evs.iter().map(|(n, _)| n.as_str()).collect()
    }

    #[test]
    fn streams_thinking_then_text_in_anthropics_event_order() {
        let evs = run(&[
            json!({ "choices": [{ "delta": { "role": "assistant", "content": null } }] }),
            json!({ "choices": [{ "delta": { "reasoning_content": "let me" } }] }),
            json!({ "choices": [{ "delta": { "reasoning_content": " see" } }] }),
            json!({ "choices": [{ "delta": { "content": "Hel" } }] }),
            json!({ "choices": [{ "delta": { "content": "lo" } }] }),
            json!({ "choices": [{ "finish_reason": "stop", "delta": {} }] }),
            json!({ "choices": [], "usage": { "prompt_tokens": 12, "completion_tokens": 6 } }),
        ]);
        assert_eq!(
            names(&evs),
            [
                "message_start",
                "ping",
                "content_block_start",
                "content_block_delta",
                "content_block_delta",
                "content_block_stop",
                "content_block_start",
                "content_block_delta",
                "content_block_delta",
                "content_block_stop",
                "message_delta",
                "message_stop",
            ]
        );
        assert_eq!(evs[0].1["message"]["model"], "claude-x");
        assert_eq!(evs[2].1["content_block"]["type"], "thinking");
        assert_eq!(evs[3].1["delta"], json!({ "type": "thinking_delta", "thinking": "let me" }));
        assert_eq!((evs[6].1["index"].clone(), evs[6].1["content_block"]["type"].clone()), (json!(1), json!("text")));
        assert_eq!(evs[8].1["delta"], json!({ "type": "text_delta", "text": "lo" }));
        assert_eq!(evs[10].1["delta"]["stop_reason"], "end_turn");
        assert_eq!(evs[10].1["usage"], json!({ "input_tokens": 12, "output_tokens": 6 }));
    }

    #[test]
    fn streams_tool_calls_as_input_json_deltas() {
        let evs = run(&[
            json!({ "choices": [{ "delta": { "content": "On it." } }] }),
            json!({ "choices": [{ "delta": { "tool_calls": [{ "index": 0, "id": "c1", "type": "function", "function": { "name": "ls", "arguments": "" } }] } }] }),
            json!({ "choices": [{ "delta": { "tool_calls": [{ "index": 0, "function": { "arguments": "{\"p\":" } }] } }] }),
            json!({ "choices": [{ "delta": { "tool_calls": [{ "index": 0, "function": { "arguments": "\"/\"}" } }] } }] }),
            json!({ "choices": [{ "delta": { "tool_calls": [{ "index": 1, "id": "c2", "function": { "name": "pwd", "arguments": "{}" } }] } }] }),
            json!({ "choices": [{ "finish_reason": "tool_calls", "delta": {} }] }),
        ]);
        assert_eq!(
            names(&evs),
            [
                "message_start",
                "ping",
                "content_block_start",
                "content_block_delta",
                "content_block_stop",
                "content_block_start",
                "content_block_delta",
                "content_block_delta",
                "content_block_stop",
                "content_block_start",
                "content_block_delta",
                "content_block_stop",
                "message_delta",
                "message_stop",
            ]
        );
        assert_eq!(evs[5].1["content_block"], json!({ "type": "tool_use", "id": "c1", "name": "ls", "input": {} }));
        assert_eq!(evs[6].1["delta"], json!({ "type": "input_json_delta", "partial_json": "{\"p\":" }));
        assert_eq!(evs[9].1["index"], 2);
        assert_eq!(evs[12].1["delta"]["stop_reason"], "tool_use");
    }

    #[test]
    fn an_empty_reply_and_a_failure_still_end_cleanly() {
        let evs = run(&[]);
        assert_eq!(names(&evs), ["message_start", "ping", "message_delta", "message_stop"]);

        let mut s = Stream::new(Ctx::default());
        let mut out = Vec::new();
        s.ev(Ev::Text("a".into()), &mut out);
        s.error("model crashed", &mut out);
        s.finish(&mut out);
        let text: String = out.iter().map(|b| String::from_utf8_lossy(b).into_owned()).collect();
        assert!(
            text.contains("event: error") && text.contains("model crashed") && !text.contains("message_stop"),
            "{text}"
        );
    }
}
