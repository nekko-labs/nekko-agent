//! OpenAI's Responses API (`POST /v1/responses`) on top of chat completions, for Codex CLI.
//!
//! Stateless: the whole conversation arrives in `input` on every call (Codex sends it so, with
//! `store: false`), so there is nothing to look a `previous_response_id` up in.

use super::{ChatReply, Ctx, Emitter, Ev, Usage, copy_sampling, new_id, sse, text_of, unix_seconds, with_system};
use bytes::Bytes;
use serde_json::{Map, Value, json};

/// OpenAI's error shape.
pub(super) fn error_body(status: u16, message: &str) -> Value {
    let kind = match status {
        401 => "authentication_error",
        403 => "permission_error",
        404 => "not_found_error",
        429 => "rate_limit_error",
        s if s >= 500 => "server_error",
        _ => "invalid_request_error",
    };
    json!({ "error": { "message": message, "type": kind, "param": null, "code": null } })
}

/// The text of a message item's `content`, or the parts of it when a picture is among them.
fn message_content(content: &Value) -> Value {
    let Some(parts) = content.as_array() else { return json!(text_of(content)) };
    let mut out: Vec<Value> = Vec::new();
    for p in parts {
        match p.get("type").and_then(Value::as_str) {
            Some("input_image") | Some("image_url") => {
                let url = p.get("image_url").and_then(|u| u.as_str().or_else(|| u.get("url").and_then(Value::as_str)));
                if let Some(url) = url {
                    out.push(json!({ "type": "image_url", "image_url": { "url": url } }));
                }
            }
            Some("input_text") | Some("output_text") | Some("text") => {
                if let Some(t) = p.get("text").and_then(Value::as_str).filter(|t| !t.is_empty()) {
                    out.push(json!({ "type": "text", "text": t }));
                }
            }
            Some("refusal") => {
                if let Some(t) = p.get("refusal").and_then(Value::as_str) {
                    out.push(json!({ "type": "text", "text": t }));
                }
            }
            _ => {}
        }
    }
    if out.iter().all(|p| p["type"] == "text") {
        let text: Vec<&str> = out.iter().filter_map(|p| p["text"].as_str()).collect();
        json!(text.join("\n"))
    } else {
        Value::Array(out)
    }
}

fn function_tools(body: &Value) -> Vec<Value> {
    body.get("tools")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        // Hosted tools (web search, file search, ...) and Codex's freeform tools have nothing
        // here to run them; only function tools reach the model.
        .filter(|t| t.get("type").and_then(Value::as_str) == Some("function"))
        .filter_map(|t| {
            let name = t.get("name")?.as_str()?;
            let mut f = json!({ "name": name, "parameters": t.get("parameters").filter(|p| !p.is_null()).cloned().unwrap_or(json!({ "type": "object", "properties": {} })) });
            if let Some(d) = t.get("description").and_then(Value::as_str) {
                f["description"] = json!(d);
            }
            Some(json!({ "type": "function", "function": f }))
        })
        .collect()
}

pub(super) fn to_chat(body: &Value) -> Result<(Value, Ctx), String> {
    let obj = body.as_object().ok_or("The request body must be a JSON object.")?;
    if obj.get("previous_response_id").is_some_and(|v| !v.is_null()) {
        return Err("previous_response_id is not supported: this server keeps no responses. Send the whole conversation in input.".into());
    }
    let mut system: Vec<String> = Vec::new();
    if let Some(i) = obj.get("instructions").and_then(Value::as_str) {
        system.push(i.into());
    }
    let mut messages: Vec<Value> = Vec::new();
    match obj.get("input") {
        Some(Value::String(s)) => messages.push(json!({ "role": "user", "content": s })),
        Some(Value::Array(items)) => {
            for item in items {
                let kind = item.get("type").and_then(Value::as_str).unwrap_or(if item.get("role").is_some() {
                    "message"
                } else {
                    ""
                });
                match kind {
                    "message" => {
                        let content = item.get("content").unwrap_or(&Value::Null);
                        match item.get("role").and_then(Value::as_str) {
                            Some("system") | Some("developer") => system.push(text_of(content)),
                            Some("assistant") => {
                                messages.push(json!({ "role": "assistant", "content": text_of(content) }))
                            }
                            Some("user") => {
                                messages.push(json!({ "role": "user", "content": message_content(content) }))
                            }
                            other => return Err(format!("input: unknown role {}.", other.unwrap_or("(none)"))),
                        }
                    }
                    "function_call" => {
                        let call = json!({
                            "id": item.get("call_id").and_then(Value::as_str).unwrap_or_default(),
                            "type": "function",
                            "function": {
                                "name": item.get("name").and_then(Value::as_str).unwrap_or_default(),
                                "arguments": item.get("arguments").and_then(Value::as_str).unwrap_or("{}"),
                            },
                        });
                        // Calls made in one turn ride on the one assistant message.
                        match messages.last_mut().filter(|m| m["role"] == "assistant") {
                            Some(last) => {
                                if last.get("content").and_then(Value::as_str) == Some("") {
                                    last["content"] = Value::Null;
                                }
                                match last.get_mut("tool_calls").and_then(Value::as_array_mut) {
                                    Some(calls) => calls.push(call),
                                    None => last["tool_calls"] = json!([call]),
                                }
                            }
                            None => {
                                messages.push(json!({ "role": "assistant", "content": null, "tool_calls": [call] }))
                            }
                        }
                    }
                    "function_call_output" => messages.push(json!({
                        "role": "tool",
                        "tool_call_id": item.get("call_id").and_then(Value::as_str).unwrap_or_default(),
                        "content": text_of(item.get("output").unwrap_or(&Value::Null)),
                    })),
                    // Earlier reasoning is not replayed, and anything else (hosted tool calls)
                    // was never ours.
                    _ => {}
                }
            }
        }
        _ => return Err("input: Field required".into()),
    }
    let mut chat = Map::new();
    chat.insert("messages".into(), Value::Array(with_system(system, messages)));
    copy_sampling(
        body,
        &mut chat,
        &[
            ("max_output_tokens", "max_tokens"),
            ("temperature", "temperature"),
            ("top_p", "top_p"),
            ("parallel_tool_calls", "parallel_tool_calls"),
        ],
    );
    let tools = function_tools(body);
    if !tools.is_empty() {
        chat.insert("tools".into(), Value::Array(tools));
        match obj.get("tool_choice") {
            Some(Value::String(s)) if matches!(s.as_str(), "auto" | "none" | "required") => {
                chat.insert("tool_choice".into(), json!(s));
            }
            Some(c) if c.get("type").and_then(Value::as_str) == Some("function") => {
                if let Some(name) = c.get("name").and_then(Value::as_str) {
                    chat.insert("tool_choice".into(), json!({ "type": "function", "function": { "name": name } }));
                }
            }
            _ => {}
        }
    } else {
        chat.remove("parallel_tool_calls");
    }
    if let Some(format) = body.pointer("/text/format") {
        match format.get("type").and_then(Value::as_str) {
            Some("json_schema") => {
                chat.insert(
                    "response_format".into(),
                    json!({ "type": "json_schema", "json_schema": {
                        "name": format.get("name").and_then(Value::as_str).unwrap_or("response"),
                        "schema": format.get("schema").cloned().unwrap_or(json!({})),
                        "strict": format.get("strict").and_then(Value::as_bool).unwrap_or(false),
                    } }),
                );
            }
            Some("json_object") => {
                chat.insert("response_format".into(), json!({ "type": "json_object" }));
            }
            _ => {}
        }
    }
    let stream = obj.get("stream").and_then(Value::as_bool).unwrap_or(false);
    chat.insert("stream".into(), json!(stream));
    if stream {
        chat.insert("stream_options".into(), json!({ "include_usage": true }));
    }
    let mut echo = Map::new();
    for k in [
        "instructions",
        "tools",
        "tool_choice",
        "parallel_tool_calls",
        "temperature",
        "top_p",
        "max_output_tokens",
        "metadata",
    ] {
        if let Some(v) = obj.get(k) {
            echo.insert(k.into(), v.clone());
        }
    }
    Ok((Value::Object(chat), Ctx { model: super::Api::requested_model(body).unwrap_or_default(), echo }))
}

fn usage_json(u: Usage, reasoning_tokens: u64) -> Value {
    json!({
        "input_tokens": u.input,
        "input_tokens_details": { "cached_tokens": u.cached },
        "output_tokens": u.output,
        "output_tokens_details": { "reasoning_tokens": reasoning_tokens },
        "total_tokens": u.input + u.output,
    })
}

/// A response object, with the request's own settings repeated as OpenAI's do.
fn response_object(
    ctx: &Ctx,
    id: &str,
    created: u64,
    status: &str,
    output: Vec<Value>,
    usage: Option<Value>,
    extra: Value,
) -> Value {
    let mut r = Map::new();
    let echoed = |k: &str, default: Value| ctx.echo.get(k).cloned().unwrap_or(default);
    for (k, v) in [
        ("id", json!(id)),
        ("object", json!("response")),
        ("created_at", json!(created)),
        ("status", json!(status)),
        ("error", Value::Null),
        ("incomplete_details", Value::Null),
        ("instructions", echoed("instructions", Value::Null)),
        ("max_output_tokens", echoed("max_output_tokens", Value::Null)),
        ("model", json!(ctx.model)),
        ("output", Value::Array(output)),
        ("parallel_tool_calls", echoed("parallel_tool_calls", json!(true))),
        ("previous_response_id", Value::Null),
        ("store", json!(false)),
        ("temperature", echoed("temperature", Value::Null)),
        ("tool_choice", echoed("tool_choice", json!("auto"))),
        ("tools", echoed("tools", json!([]))),
        ("top_p", echoed("top_p", Value::Null)),
        ("metadata", echoed("metadata", json!({}))),
        ("usage", usage.unwrap_or(Value::Null)),
    ] {
        r.insert(k.into(), v);
    }
    if let Value::Object(extra) = extra {
        r.extend(extra);
    }
    Value::Object(r)
}

fn reasoning_item(id: &str, text: &str) -> Value {
    json!({ "id": id, "type": "reasoning", "summary": [{ "type": "summary_text", "text": text }] })
}

fn message_item(id: &str, text: &str) -> Value {
    json!({ "id": id, "type": "message", "status": "completed", "role": "assistant",
        "content": [{ "type": "output_text", "text": text, "annotations": [] }] })
}

fn call_item(id: &str, call_id: &str, name: &str, arguments: &str) -> Value {
    json!({ "id": id, "type": "function_call", "status": "completed", "call_id": call_id, "name": name, "arguments": arguments })
}

/// How a finished reply is told: complete, or cut short by the token limit.
fn outcome(finish: Option<&str>) -> (&'static str, Value) {
    if finish == Some("length") {
        ("incomplete", json!({ "incomplete_details": { "reason": "max_output_tokens" } }))
    } else {
        ("completed", json!({}))
    }
}

pub(super) fn reply(ctx: &Ctx, r: &ChatReply) -> Value {
    let mut output = Vec::new();
    if !r.reasoning.is_empty() {
        output.push(reasoning_item(&new_id("rs"), &r.reasoning));
    }
    if !r.text.is_empty() || r.tools.is_empty() {
        output.push(message_item(&new_id("msg"), &r.text));
    }
    for t in &r.tools {
        output.push(call_item(&new_id("fc"), &t.id, &t.name, &t.arguments));
    }
    let (status, extra) = outcome(r.finish.as_deref());
    response_object(ctx, &new_id("resp"), unix_seconds(), status, output, Some(usage_json(r.usage, 0)), extra)
}

enum Cur {
    Reasoning { id: String, text: String },
    Message { id: String, text: String },
    Tool { id: String, upstream: usize, call_id: String, name: String, args: String },
}

/// `response.created`, one `output_item.added` ... `output_item.done` run per reasoning, message
/// or function-call item, then `response.completed` (or `incomplete` / `failed`).
pub(super) struct Stream {
    ctx: Ctx,
    id: String,
    created: u64,
    seq: u64,
    started: bool,
    ended: bool,
    cur: Option<Cur>,
    output: Vec<Value>,
    finish: Option<String>,
    usage: Usage,
    reasoning_chars: usize,
}

impl Stream {
    pub(super) fn new(ctx: Ctx) -> Self {
        Stream {
            ctx,
            id: new_id("resp"),
            created: unix_seconds(),
            seq: 0,
            started: false,
            ended: false,
            cur: None,
            output: Vec::new(),
            finish: None,
            usage: Usage::default(),
            reasoning_chars: 0,
        }
    }

    fn send(&mut self, out: &mut Vec<Bytes>, kind: &str, mut data: Value) {
        data["type"] = json!(kind);
        data["sequence_number"] = json!(self.seq);
        self.seq += 1;
        out.push(sse(kind, &data));
    }

    fn snapshot(&self, status: &str) -> Value {
        response_object(&self.ctx, &self.id, self.created, status, vec![], None, json!({}))
    }

    fn start(&mut self, out: &mut Vec<Bytes>) {
        if self.started {
            return;
        }
        self.started = true;
        let r = self.snapshot("in_progress");
        self.send(out, "response.created", json!({ "response": r }));
        self.send(out, "response.in_progress", json!({ "response": r }));
    }

    fn index(&self) -> usize {
        self.output.len()
    }

    fn close(&mut self, out: &mut Vec<Bytes>) {
        let Some(cur) = self.cur.take() else { return };
        let index = self.index();
        match cur {
            Cur::Reasoning { id, text } => {
                self.send(
                    out,
                    "response.reasoning_summary_text.done",
                    json!({ "item_id": id, "output_index": index, "summary_index": 0, "text": text }),
                );
                self.send(out, "response.reasoning_summary_part.done", json!({ "item_id": id, "output_index": index, "summary_index": 0, "part": { "type": "summary_text", "text": text } }));
                let item = reasoning_item(&id, &text);
                self.send(out, "response.output_item.done", json!({ "output_index": index, "item": item }));
                self.output.push(item);
            }
            Cur::Message { id, text } => {
                self.send(
                    out,
                    "response.output_text.done",
                    json!({ "item_id": id, "output_index": index, "content_index": 0, "text": text, "logprobs": [] }),
                );
                self.send(out, "response.content_part.done", json!({ "item_id": id, "output_index": index, "content_index": 0, "part": { "type": "output_text", "text": text, "annotations": [] } }));
                let item = message_item(&id, &text);
                self.send(out, "response.output_item.done", json!({ "output_index": index, "item": item }));
                self.output.push(item);
            }
            Cur::Tool { id, call_id, name, args, .. } => {
                let args = if args.is_empty() { "{}".to_string() } else { args };
                self.send(
                    out,
                    "response.function_call_arguments.done",
                    json!({ "item_id": id, "output_index": index, "arguments": args }),
                );
                let item = call_item(&id, &call_id, &name, &args);
                self.send(out, "response.output_item.done", json!({ "output_index": index, "item": item }));
                self.output.push(item);
            }
        }
    }

    fn open_reasoning(&mut self, out: &mut Vec<Bytes>) {
        self.close(out);
        let (id, index) = (new_id("rs"), self.index());
        self.send(
            out,
            "response.output_item.added",
            json!({ "output_index": index, "item": { "id": id, "type": "reasoning", "summary": [] } }),
        );
        self.send(out, "response.reasoning_summary_part.added", json!({ "item_id": id, "output_index": index, "summary_index": 0, "part": { "type": "summary_text", "text": "" } }));
        self.cur = Some(Cur::Reasoning { id, text: String::new() });
    }

    fn open_message(&mut self, out: &mut Vec<Bytes>) {
        self.close(out);
        let (id, index) = (new_id("msg"), self.index());
        self.send(out, "response.output_item.added", json!({ "output_index": index, "item": { "id": id, "type": "message", "status": "in_progress", "role": "assistant", "content": [] } }));
        self.send(out, "response.content_part.added", json!({ "item_id": id, "output_index": index, "content_index": 0, "part": { "type": "output_text", "text": "", "annotations": [] } }));
        self.cur = Some(Cur::Message { id, text: String::new() });
    }

    fn final_event(&mut self, out: &mut Vec<Bytes>) {
        let (status, extra) = outcome(self.finish.as_deref());
        let usage = usage_json(self.usage, (self.reasoning_chars as u64).div_ceil(4).min(self.usage.output));
        let r = response_object(&self.ctx, &self.id, self.created, status, self.output.clone(), Some(usage), extra);
        self.send(
            out,
            if status == "completed" { "response.completed" } else { "response.incomplete" },
            json!({ "response": r }),
        );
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
                if !matches!(self.cur, Some(Cur::Reasoning { .. })) {
                    self.open_reasoning(out);
                }
                let index = self.index();
                self.reasoning_chars += s.len();
                if let Some(Cur::Reasoning { id, text }) = &mut self.cur {
                    text.push_str(&s);
                    let id = id.clone();
                    self.send(
                        out,
                        "response.reasoning_summary_text.delta",
                        json!({ "item_id": id, "output_index": index, "summary_index": 0, "delta": s }),
                    );
                }
            }
            Ev::Text(s) => {
                if !matches!(self.cur, Some(Cur::Message { .. })) {
                    self.open_message(out);
                }
                let index = self.index();
                if let Some(Cur::Message { id, text }) = &mut self.cur {
                    text.push_str(&s);
                    let id = id.clone();
                    self.send(
                        out,
                        "response.output_text.delta",
                        json!({ "item_id": id, "output_index": index, "content_index": 0, "delta": s, "logprobs": [] }),
                    );
                }
            }
            Ev::ToolStart { index: upstream, id: call_id, name } => {
                self.close(out);
                let (id, index) = (new_id("fc"), self.index());
                self.send(out, "response.output_item.added", json!({ "output_index": index, "item": {
                    "id": id, "type": "function_call", "status": "in_progress", "call_id": call_id, "name": name, "arguments": "" } }));
                self.cur = Some(Cur::Tool { id, upstream, call_id, name, args: String::new() });
            }
            Ev::ToolArgs { index: upstream, delta } => {
                let index = self.index();
                if let Some(Cur::Tool { id, upstream: u, args, .. }) = &mut self.cur
                    && *u == upstream
                {
                    args.push_str(&delta);
                    let id = id.clone();
                    self.send(
                        out,
                        "response.function_call_arguments.delta",
                        json!({ "item_id": id, "output_index": index, "delta": delta }),
                    );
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
        let r = response_object(
            &self.ctx,
            &self.id,
            self.created,
            "failed",
            self.output.clone(),
            None,
            json!({ "error": { "code": "server_error", "message": message } }),
        );
        self.send(out, "response.failed", json!({ "response": r }));
    }

    fn finish(&mut self, out: &mut Vec<Bytes>) {
        if self.ended {
            return;
        }
        self.ended = true;
        self.start(out);
        self.close(out);
        self.final_event(out);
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
    fn translates_instructions_a_string_input_and_sampling() {
        let c = chat(
            json!({ "model": "m", "instructions": "Be brief.", "input": "hi", "max_output_tokens": 50, "temperature": 0.3, "stream": true }),
        );
        assert_eq!(
            c["messages"],
            json!([{ "role": "system", "content": "Be brief." }, { "role": "user", "content": "hi" }])
        );
        assert_eq!(
            (c["max_tokens"].clone(), c["temperature"].clone(), c["stream"].clone()),
            (json!(50), json!(0.3), json!(true))
        );
        assert_eq!(c["stream_options"], json!({ "include_usage": true }));
    }

    #[test]
    fn translates_a_codex_style_conversation_with_tool_calls() {
        let c = chat(json!({
            "model": "m", "instructions": "You are Codex.", "stream": true, "parallel_tool_calls": true, "tool_choice": "auto",
            "tools": [
                { "type": "function", "name": "shell", "description": "Run a command", "strict": false, "parameters": { "type": "object", "properties": { "command": { "type": "array" } } } },
                { "type": "web_search" },
            ],
            "input": [
                { "type": "message", "role": "developer", "content": [{ "type": "input_text", "text": "Sandbox is on." }] },
                { "type": "message", "role": "user", "content": [{ "type": "input_text", "text": "list files" }] },
                { "type": "reasoning", "summary": [], "encrypted_content": null },
                { "type": "message", "role": "assistant", "content": [{ "type": "output_text", "text": "Sure." }] },
                { "type": "function_call", "call_id": "call_1", "name": "shell", "arguments": "{\"command\":[\"ls\"]}" },
                { "type": "function_call", "call_id": "call_2", "name": "shell", "arguments": "{\"command\":[\"pwd\"]}" },
                { "type": "function_call_output", "call_id": "call_1", "output": "a.txt" },
                { "type": "function_call_output", "call_id": "call_2", "output": "/work" },
                { "role": "user", "content": "thanks" },
            ],
        }));
        let m = c["messages"].as_array().unwrap();
        assert_eq!(m[0], json!({ "role": "system", "content": "You are Codex.\n\nSandbox is on." }));
        assert_eq!(m[1], json!({ "role": "user", "content": "list files" }));
        assert_eq!(m[2]["content"], "Sure.");
        assert_eq!(m[2]["tool_calls"].as_array().unwrap().len(), 2);
        assert_eq!(
            m[2]["tool_calls"][1],
            json!({ "id": "call_2", "type": "function", "function": { "name": "shell", "arguments": "{\"command\":[\"pwd\"]}" } })
        );
        assert_eq!(m[3], json!({ "role": "tool", "tool_call_id": "call_1", "content": "a.txt" }));
        assert_eq!(m[4], json!({ "role": "tool", "tool_call_id": "call_2", "content": "/work" }));
        assert_eq!(m[5], json!({ "role": "user", "content": "thanks" }));
        assert_eq!(c["tools"].as_array().unwrap().len(), 1);
        assert_eq!(c["tools"][0]["function"]["name"], "shell");
        assert_eq!((c["tool_choice"].clone(), c["parallel_tool_calls"].clone()), (json!("auto"), json!(true)));
    }

    #[test]
    fn a_call_with_no_text_before_it_gets_its_own_assistant_message() {
        let c = chat(json!({ "input": [
            { "type": "message", "role": "user", "content": "go" },
            { "type": "function_call", "call_id": "c", "name": "f", "arguments": "{}" } ] }));
        assert_eq!(
            c["messages"][1],
            json!({ "role": "assistant", "content": null, "tool_calls": [
            { "id": "c", "type": "function", "function": { "name": "f", "arguments": "{}" } }] })
        );
    }

    #[test]
    fn keeps_images_and_structured_output_and_named_tool_choice() {
        let c = chat(json!({
            "tools": [{ "type": "function", "name": "f", "parameters": { "type": "object" } }],
            "tool_choice": { "type": "function", "name": "f" },
            "text": { "format": { "type": "json_schema", "name": "out", "schema": { "type": "object" }, "strict": true } },
            "input": [{ "role": "user", "content": [
                { "type": "input_text", "text": "what is this" },
                { "type": "input_image", "image_url": "data:image/png;base64,AAAA" } ] }],
        }));
        assert_eq!(
            c["messages"][0]["content"][1],
            json!({ "type": "image_url", "image_url": { "url": "data:image/png;base64,AAAA" } })
        );
        assert_eq!(c["tool_choice"], json!({ "type": "function", "function": { "name": "f" } }));
        assert_eq!(c["response_format"]["json_schema"]["name"], "out");
    }

    #[test]
    fn refuses_what_it_cannot_do_in_words() {
        assert!(
            to_chat(&json!({ "input": "x", "previous_response_id": "resp_1" }))
                .unwrap_err()
                .contains("previous_response_id")
        );
        assert!(to_chat(&json!({ "model": "m" })).unwrap_err().contains("input"));
        assert!(to_chat(&json!([])).is_err());
    }

    #[test]
    fn errors_use_openais_shape() {
        assert_eq!(error_body(401, "no")["error"]["type"], "authentication_error");
        assert_eq!(error_body(404, "x")["error"]["type"], "not_found_error");
        assert_eq!(error_body(502, "x")["error"]["type"], "server_error");
        assert_eq!(error_body(400, "x")["error"]["message"], "x");
    }

    #[test]
    fn replies_with_message_tool_calls_usage_and_status() {
        let ctx = Ctx {
            model: "gpt-x".into(),
            echo: [("instructions".to_string(), json!("Be brief."))].into_iter().collect(),
        };
        let r = reply(
            &ctx,
            &ChatReply::parse(&json!({
                "choices": [{ "finish_reason": "tool_calls", "message": { "content": "On it.", "reasoning_content": "hm",
                    "tool_calls": [{ "id": "c1", "function": { "name": "shell", "arguments": "{\"command\":[\"ls\"]}" } }] } }],
                "usage": { "prompt_tokens": 20, "completion_tokens": 8, "prompt_tokens_details": { "cached_tokens": 5 } },
            })),
        );
        assert_eq!(
            (r["object"].clone(), r["status"].clone(), r["model"].clone(), r["instructions"].clone()),
            (json!("response"), json!("completed"), json!("gpt-x"), json!("Be brief."))
        );
        let out = r["output"].as_array().unwrap();
        assert_eq!(
            out.iter().map(|i| i["type"].as_str().unwrap()).collect::<Vec<_>>(),
            ["reasoning", "message", "function_call"]
        );
        assert_eq!(out[0]["summary"][0]["text"], "hm");
        assert_eq!(out[1]["content"][0], json!({ "type": "output_text", "text": "On it.", "annotations": [] }));
        assert_eq!(
            (out[2]["call_id"].clone(), out[2]["name"].clone(), out[2]["arguments"].clone()),
            (json!("c1"), json!("shell"), json!("{\"command\":[\"ls\"]}"))
        );
        assert_eq!(r["usage"]["input_tokens"], 20);
        assert_eq!(r["usage"]["input_tokens_details"]["cached_tokens"], 5);
        assert_eq!(r["usage"]["total_tokens"], 28);

        let cut = reply(
            &ctx,
            &ChatReply::parse(&json!({ "choices": [{ "finish_reason": "length", "message": { "content": "x" } }] })),
        );
        assert_eq!(
            (cut["status"].clone(), cut["incomplete_details"]["reason"].clone()),
            (json!("incomplete"), json!("max_output_tokens"))
        );
    }

    fn run(chunks: &[Value]) -> Vec<(String, Value)> {
        let mut d = ChatDecoder::default();
        let mut s = Stream::new(Ctx { model: "gpt-x".into(), echo: Map::new() });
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
    fn streams_reasoning_then_text_as_response_events() {
        let evs = run(&[
            json!({ "choices": [{ "delta": { "reasoning_content": "hm" } }] }),
            json!({ "choices": [{ "delta": { "content": "Hel" } }] }),
            json!({ "choices": [{ "delta": { "content": "lo" } }] }),
            json!({ "choices": [{ "finish_reason": "stop", "delta": {} }] }),
            json!({ "choices": [], "usage": { "prompt_tokens": 12, "completion_tokens": 6 } }),
        ]);
        assert_eq!(
            names(&evs),
            [
                "response.created",
                "response.in_progress",
                "response.output_item.added",
                "response.reasoning_summary_part.added",
                "response.reasoning_summary_text.delta",
                "response.reasoning_summary_text.done",
                "response.reasoning_summary_part.done",
                "response.output_item.done",
                "response.output_item.added",
                "response.content_part.added",
                "response.output_text.delta",
                "response.output_text.delta",
                "response.output_text.done",
                "response.content_part.done",
                "response.output_item.done",
                "response.completed",
            ]
        );
        // Sequence numbers count up from zero without a gap, and each event names its own type.
        for (i, (name, data)) in evs.iter().enumerate() {
            assert_eq!((data["sequence_number"].clone(), data["type"].clone()), (json!(i), json!(name)));
        }
        assert_eq!(evs[0].1["response"]["status"], "in_progress");
        assert_eq!(evs[10].1["delta"], "Hel");
        assert_eq!((evs[10].1["output_index"].clone(), evs[10].1["content_index"].clone()), (json!(1), json!(0)));
        assert_eq!(evs[12].1["text"], "Hello");
        let done = &evs[15].1["response"];
        assert_eq!(done["status"], "completed");
        assert_eq!(done["output"].as_array().unwrap().len(), 2);
        assert_eq!(done["output"][1]["content"][0]["text"], "Hello");
        assert_eq!(
            (done["usage"]["input_tokens"].clone(), done["usage"]["output_tokens"].clone()),
            (json!(12), json!(6))
        );
    }

    #[test]
    fn streams_function_calls_with_argument_deltas() {
        let evs = run(&[
            json!({ "choices": [{ "delta": { "tool_calls": [{ "index": 0, "id": "call_1", "function": { "name": "shell", "arguments": "" } }] } }] }),
            json!({ "choices": [{ "delta": { "tool_calls": [{ "index": 0, "function": { "arguments": "{\"command\":" } }] } }] }),
            json!({ "choices": [{ "delta": { "tool_calls": [{ "index": 0, "function": { "arguments": "[\"ls\"]}" } }] } }] }),
            json!({ "choices": [{ "finish_reason": "tool_calls", "delta": {} }] }),
        ]);
        assert_eq!(
            names(&evs),
            [
                "response.created",
                "response.in_progress",
                "response.output_item.added",
                "response.function_call_arguments.delta",
                "response.function_call_arguments.delta",
                "response.function_call_arguments.done",
                "response.output_item.done",
                "response.completed",
            ]
        );
        assert_eq!(evs[2].1["item"]["type"], "function_call");
        assert_eq!(
            (evs[2].1["item"]["call_id"].clone(), evs[2].1["item"]["name"].clone()),
            (json!("call_1"), json!("shell"))
        );
        assert_eq!(evs[5].1["arguments"], "{\"command\":[\"ls\"]}");
        assert_eq!(evs[6].1["item"]["arguments"], "{\"command\":[\"ls\"]}");
        assert_eq!(evs[7].1["response"]["output"][0]["call_id"], "call_1");
    }

    #[test]
    fn a_cut_off_reply_is_incomplete_and_a_failure_is_failed() {
        let evs = run(&[
            json!({ "choices": [{ "delta": { "content": "a" } }] }),
            json!({ "choices": [{ "finish_reason": "length", "delta": {} }] }),
        ]);
        let last = evs.last().unwrap();
        assert_eq!(last.0, "response.incomplete");
        assert_eq!(last.1["response"]["incomplete_details"]["reason"], "max_output_tokens");

        let mut s = Stream::new(Ctx::default());
        let mut out = Vec::new();
        s.ev(Ev::Text("a".into()), &mut out);
        s.error("model crashed", &mut out);
        s.finish(&mut out);
        let text: String = out.iter().map(|b| String::from_utf8_lossy(b).into_owned()).collect();
        assert!(
            text.contains("response.failed") && text.contains("model crashed") && !text.contains("response.completed"),
            "{text}"
        );
    }
}
