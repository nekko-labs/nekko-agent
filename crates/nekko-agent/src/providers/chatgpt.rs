//! ChatGPT-plan models through the Codex backend: the Responses API over SSE
//! at `{baseUrl}/codex/responses`. A port of `chatgpt.ts`.
//!
//! Only usable with a subscription token. The OAuth sign-in and refresh stay
//! in the TS host, which passes the fresh access token as `config.api_key`
//! and the ChatGPT account id as `config.account_id`.

use super::{CATALOG_TIMEOUT, Io, friendly_error};
use crate::http::HttpRequest;
use crate::js;
use crate::sse::SseParser;
use crate::stream::{ChunkStream, DecodeClock, Sink, Stop, spawn};
use crate::types::*;
use serde_json::{Map, Value, json};

/// The backend filters the catalog by the Codex CLI version a client reports;
/// stale versions can get a truncated catalog. Pin a confirmed stable release;
/// see scripts/codex-catalog-version.test.mjs for the phone parity check.
const CODEX_CLIENT_VERSION: &str = "0.177.3";

/// Required for Responses-API streaming on the Codex backend.
const RESPONSES_BETA: &str = "responses=experimental";
/// What the first-party Codex CLI sends.
const ORIGINATOR: &str = "codex_cli_rs";

/// Stable host error for an unusable ChatGPT credential, also used for chat failures.
pub const SIGN_IN_REQUIRED: &str = "ChatGPT sign-in expired or was rejected. Sign in again.";
const CATALOG_UNAVAILABLE: &str = "ChatGPT's model catalog is unavailable. Check your connection, then retry.";

fn credential_rejected(status: u16, body: &str) -> bool {
    status == 401
        || (status == 403
            && serde_json::from_str::<Value>(body).ok().is_some_and(|body| {
                matches!(
                    body.pointer("/error/code").or_else(|| body.get("code")).and_then(Value::as_str),
                    Some("token_expired" | "token_invalidated" | "invalid_token" | "token_revoked")
                )
            }))
}

fn response_error(status: u16, text: &str) -> ProviderError {
    let message = if credential_rejected(status, text) {
        SIGN_IN_REQUIRED.into()
    } else {
        format!("chatgpt {status}: {}", js::slice16(text, 200))
    };
    ProviderError::http(status, message)
}

#[derive(Clone)]
pub struct ChatGptProvider {
    config: ProviderConfig,
    io: Io,
    /// One per provider instance (about one agent run): scopes a conversation
    /// for the backend's caching.
    session_id: String,
}

impl ChatGptProvider {
    pub fn new(config: ProviderConfig, io: Io) -> Self {
        Self { config, io, session_id: uuid_v4() }
    }

    pub fn config(&self) -> &ProviderConfig {
        &self.config
    }

    pub fn session_id(&self) -> &str {
        &self.session_id
    }

    fn base(&self) -> &str {
        js::trim(&self.config.base_url).trim_end_matches('/')
    }

    /// Fails without an account id: the backend 401s without it, and a clear
    /// sign-in-again error beats a cryptic upstream rejection.
    fn headers(&self) -> Result<Vec<(String, String)>, ProviderError> {
        let account = self.config.account_id.as_deref().filter(|a| !a.is_empty());
        let account = account.ok_or_else(|| ProviderError::new(SIGN_IN_REQUIRED))?;
        let key = self
            .config
            .api_key
            .as_deref()
            .filter(|k| !k.is_empty())
            .ok_or_else(|| ProviderError::new(SIGN_IN_REQUIRED))?;
        Ok(vec![
            ("Content-Type".into(), "application/json".into()),
            ("Authorization".into(), format!("Bearer {key}")),
            ("chatgpt-account-id".into(), account.into()),
            ("OpenAI-Beta".into(), RESPONSES_BETA.into()),
            ("originator".into(), ORIGINATOR.into()),
            ("session_id".into(), self.session_id.clone()),
        ])
    }

    /// The request `chat` sends.
    pub fn chat_request(&self, req: &ChatRequest) -> Result<HttpRequest, ProviderError> {
        let mut body = Map::new();
        body.insert("model".into(), json!(req.model));
        if let Some(system) = &req.system {
            body.insert("instructions".into(), json!(system));
        }
        body.insert("input".into(), Value::Array(to_response_items(req)));
        if let Some(tools) = &req.tools {
            let tools = tools
                .iter()
                .map(|t| {
                    let mut tool = json!({ "type": "function", "name": t.name, "description": t.description, "parameters": t.parameters });
                    // Responses can default to strict schemas and require optional fields.
                    // In ask_user, absent fields must stay absent, particularly option actions.
                    if t.name == "ask_user" {
                        tool["strict"] = json!(false);
                    }
                    tool
                })
                .collect();
            body.insert("tools".into(), Value::Array(tools));
        }
        body.insert("stream".into(), json!(true));
        body.insert("store".into(), json!(false));
        // With `store: false` the reasoning is gone after each call unless it
        // comes back encrypted and is replayed (see `to_response_items`).
        body.insert("include".into(), json!(["reasoning.encrypted_content"]));
        // The Codex backend accepts only the Codex CLI's request shape:
        // `temperature` and `max_output_tokens` are not in it and fail the
        // whole request with a 400 ("Unsupported parameter"), so the effort
        // setting goes out as `reasoning.effort` instead and this provider
        // sends no output cap. `normal` means the model's own default, so no
        // rung is sent for it. Explicit API values must not be clamped by model-id guesses.
        let mut reasoning = Map::new();
        if let Some(effort) =
            req.effort.as_ref().filter(|e| **e != EffortLevel::Normal && !e.as_str().trim().is_empty())
        {
            reasoning.insert("effort".into(), json!(effort.as_str()));
        }
        // Cloud reasoning stays on, including for callers carrying a legacy off flag.
        reasoning.insert("summary".into(), json!("auto"));
        if !reasoning.is_empty() {
            body.insert("reasoning".into(), Value::Object(reasoning));
        }
        Ok(HttpRequest::post(format!("{}/codex/responses", self.base()), self.headers()?, Value::Object(body)))
    }

    pub fn chat(&self, req: ChatRequest) -> ChunkStream {
        let me = self.clone();
        spawn(req.signal.clone(), move |sink| async move { me.run(req, sink).await })
    }

    async fn run(self, req: ChatRequest, sink: Sink) -> Result<(), Stop> {
        let http = self.chat_request(&req)?;
        let mut res = match sink.send(&*self.io.transport, &http).await? {
            Ok(res) => res,
            Err(e) => {
                let reach = || format!("Can't reach ChatGPT at {}. Check the network connection.", self.base());
                return Err(ProviderError::new(friendly_error(&e.message, reach)).into());
            }
        };
        // Before the status check: a 429's headers carry the limit that was hit.
        if let Some(hook) = &req.on_headers {
            hook(&res.headers);
        }
        if !res.ok() {
            let text = if res.status == 401 { String::new() } else { sink.text(&mut res).await? };
            return Err(response_error(res.status, &text).into());
        }

        // From the first generated delta to the event that reports usage.
        let mut decode = DecodeClock::new(self.io.clock.clone());
        let mut sse = SseParser::default();
        // The last event that moved the response on; keep-alives do not count.
        let stall = crate::http::stream_stall();
        let mut progress_at = tokio::time::Instant::now();
        // Whether any event arrived, so a body cut off part-way is told from an empty one.
        let mut started = false;
        loop {
            let next = sink.read(&mut res);
            let read = match stall {
                Some(limit) => match tokio::time::timeout_at(progress_at + limit, next).await {
                    Ok(read) => read?,
                    Err(_) => {
                        return Err(ProviderError::new(format!(
                            "ChatGPT stopped sending: no progress for {} s",
                            limit.as_secs()
                        ))
                        .into());
                    }
                },
                None => next.await?,
            };
            let Some(bytes) = read else {
                // The body ended with neither `response.completed` nor
                // `[DONE]` after the response had started: the server dropped
                // the stream part-way. Fail so the loop asks again instead of
                // keeping a truncated step. An empty body ends as it always has.
                if started {
                    return Err(
                        ProviderError::new("ChatGPT stream ended unexpectedly before the response completed").into()
                    );
                }
                break;
            };
            let batch = sse.feed(&bytes);
            for data in &batch.data {
                let Ok(ev) = serde_json::from_str::<Value>(data) else { continue };
                let kind = ev.get("type").and_then(Value::as_str);
                started = true;
                if is_progress(kind) {
                    progress_at = tokio::time::Instant::now();
                }
                match kind {
                    // The model has started generating an item (hidden
                    // reasoning, a tool call): time it from here, or a step
                    // with no visible text measures as instant.
                    Some("response.output_item.added" | "response.function_call_arguments.delta") => decode.mark(),
                    Some("response.output_text.delta") => {
                        if let Some(d) = js::truthy_str(ev.get("delta")) {
                            decode.mark();
                            sink.emit(ProviderChunk::Text { delta: d.to_string() }).await?;
                        }
                    }
                    Some("response.reasoning_summary_text.delta") => {
                        if let Some(d) = js::truthy_str(ev.get("delta")) {
                            decode.mark();
                            sink.emit(ProviderChunk::Reasoning { delta: d.to_string() }).await?;
                        }
                    }
                    Some("response.output_item.done") => {
                        let item = ev.get("item");
                        if item.and_then(|i| i.get("type")).and_then(Value::as_str) == Some("message")
                            && let Some(phase @ ("commentary" | "final_answer")) =
                                item.and_then(|i| i.get("phase")).and_then(Value::as_str)
                        {
                            sink.emit(ProviderChunk::Phase { phase: phase.to_string() }).await?;
                        }
                        if item.and_then(|i| i.get("type")).and_then(Value::as_str) == Some("reasoning")
                            && let Some(item) = item.filter(|i| i.get("encrypted_content").is_some())
                        {
                            sink.emit(ProviderChunk::Carry { item: item.clone() }).await?;
                        }
                        if item.and_then(|i| i.get("type")).and_then(Value::as_str) == Some("function_call") {
                            decode.mark();
                            let item = item.unwrap_or(&Value::Null);
                            let id = js::coalesce(item.get("call_id"), item.get("id")).map(js::display);
                            let args = item.get("arguments").and_then(Value::as_str).unwrap_or("");
                            let call = ToolCall {
                                id: id.unwrap_or_default(),
                                name: item.get("name").map(js::display).unwrap_or_default(),
                                input: js::safe_parse(args),
                            };
                            sink.emit(ProviderChunk::ToolCall { call }).await?;
                        }
                    }
                    // `incomplete`: hit the output cap (or another length
                    // stop). Keep what streamed, and end the same way.
                    Some("response.completed" | "response.incomplete") => {
                        decode.stop();
                        if let Some(usage) = ev.pointer("/response/usage").filter(|u| js::truthy(Some(u))) {
                            let (input_tokens, cache_read_tokens, cache_write_tokens) =
                                super::prompt_caching::usage(usage, "input_tokens");
                            sink.emit(ProviderChunk::Usage {
                                cost_usd: None,
                                input_tokens,
                                cache_read_tokens,
                                cache_write_tokens,
                                output_tokens: usage.get("output_tokens").and_then(Value::as_u64).unwrap_or(0),
                                output_ms: decode.elapsed(),
                            })
                            .await?;
                        }
                        return sink.emit(ProviderChunk::Done).await;
                    }
                    Some("response.failed" | "error") => {
                        let message =
                            [ev.pointer("/response/error/message"), ev.pointer("/error/message"), ev.get("message")]
                                .into_iter()
                                .find(|v| !js::nullish(*v))
                                .flatten()
                                .map(js::display)
                                .unwrap_or_else(|| "unknown error".into());
                        return Err(ProviderError::new(format!("chatgpt response failed: {message}")).into());
                    }
                    _ => {}
                }
            }
            if batch.done {
                break;
            }
        }
        sink.emit(ProviderChunk::Done).await
    }

    /// Headers for the catalog GET: same subscription auth as chat, but no
    /// `OpenAI-Beta`/`session_id`, which are Responses-API concerns. None when
    /// the sign-in is incomplete; a catalog cannot be fetched without it.
    fn catalog_headers(&self) -> Option<Vec<(String, String)>> {
        let key = self.config.api_key.as_deref().filter(|k| !k.is_empty())?;
        let account = self.config.account_id.as_deref().filter(|a| !a.is_empty())?;
        Some(vec![
            ("Accept".into(), "application/json".into()),
            ("Authorization".into(), format!("Bearer {key}")),
            ("chatgpt-account-id".into(), account.into()),
            ("originator".into(), ORIGINATOR.into()),
        ])
    }

    /// The request `fetch_catalog` sends: `GET {base}/codex/models`, the same
    /// route the Codex CLI's models manager reads.
    fn catalog_request(&self) -> Option<HttpRequest> {
        Some(HttpRequest::get(
            format!("{}/codex/models?client_version={CODEX_CLIENT_VERSION}", self.base()),
            self.catalog_headers()?,
        ))
    }

    /// The live subscription catalog. The backend filters it by the
    /// `client_version` we report, the account's plan, and active rollouts, so
    /// the answer is exactly the set this sign-in can run — including models
    /// that did not exist when this build shipped. An auth refusal survives the
    /// catalog lookup; transport, shape and timeout failures are unavailable.
    async fn fetch_catalog(&self) -> Result<Vec<ModelInfo>, ProviderError> {
        let unavailable = || ProviderError::new(CATALOG_UNAVAILABLE);
        let req = self.catalog_request().ok_or_else(|| ProviderError::new(SIGN_IN_REQUIRED))?;
        let fetch = async {
            let mut res = self.io.transport.send(&req).await.map_err(|_| unavailable())?;
            if res.status == 401 {
                return Err(ProviderError::http(401, SIGN_IN_REQUIRED));
            }
            let status = res.status;
            let ok = res.ok();
            let text = res.text().await;
            if !ok {
                return Err(if credential_rejected(status, &text) {
                    ProviderError::http(status, SIGN_IN_REQUIRED)
                } else {
                    unavailable()
                });
            }
            Ok(text)
        };
        let text = tokio::time::timeout(CATALOG_TIMEOUT, fetch).await.map_err(|_| unavailable())??;
        let json: Value = serde_json::from_str(&text).map_err(|_| unavailable())?;
        let rows = json.get("models").and_then(Value::as_array).ok_or_else(unavailable)?;
        let mut scored: Vec<(i64, usize, ModelInfo)> = rows
            .iter()
            .enumerate()
            .filter_map(|(order, m)| {
                let id = js::coalesce(m.get("slug"), m.get("id")).filter(|v| js::truthy(Some(v))).map(js::display)?;
                // The picker list is authoritative for what this account may
                // run; hidden or unpicked entries stay out of ours.
                if m.get("visibility").and_then(Value::as_str).is_some_and(|v| v != "list") {
                    return None;
                }
                if m.get("show_in_picker").and_then(Value::as_bool) == Some(false) {
                    return None;
                }
                let name = js::coalesce(m.get("display_name"), m.get("name"))
                    .filter(|v| js::truthy(Some(v)))
                    .map(js::display)
                    .unwrap_or_else(|| id.clone());
                let ctx = js::coalesce(m.get("context_window"), m.get("max_context_window")).and_then(Value::as_u64);
                let priority = m.get("priority").and_then(Value::as_i64).unwrap_or(i64::MAX);
                Some((
                    priority,
                    order,
                    ModelInfo {
                        id,
                        provider_id: self.config.id.clone(),
                        name,
                        context_length: ctx,
                        effort: super::effort::codex(m),
                        ..Default::default()
                    },
                ))
            })
            .collect();
        scored.sort_by_key(|(priority, order, _)| (*priority, *order));
        let models: Vec<ModelInfo> = scored.into_iter().map(|(_, _, m)| m).collect();
        if models.is_empty() { Err(unavailable()) } else { Ok(models) }
    }

    /// `test()`: a real check, the catalog route, which needs the same auth
    /// and account as chat.
    pub async fn test(&self) -> TestResult {
        let Some(req) = self.catalog_request() else { return TestResult::fail(SIGN_IN_REQUIRED) };
        let mut res = match self.io.transport.send(&req).await {
            Ok(res) => res,
            Err(e) => {
                let reach = || format!("Can't reach ChatGPT at {}. Check the network connection.", self.base());
                return TestResult::fail(friendly_error(&e.message, reach));
            }
        };
        if !res.ok() {
            let text = if res.status == 401 { String::new() } else { res.text().await };
            return TestResult::fail(response_error(res.status, &text).message);
        }
        TestResult::ok("Signed in with a ChatGPT subscription")
    }

    pub async fn list_models(&self) -> Result<Vec<ModelInfo>, ProviderError> {
        let mut all = self.fetch_catalog().await?;
        let custom = self.config.custom_model_id.as_deref().map(js::trim).filter(|c| !c.is_empty());
        if let Some(custom) = custom
            && !all.iter().any(|m| m.id == custom)
        {
            all.push(ModelInfo {
                id: custom.to_string(),
                provider_id: self.config.id.clone(),
                name: format!("{custom} (custom)"),
                // An arbitrary custom id has no known window; do not invent 128k.
                context_length: None,
                ..Default::default()
            });
        }
        Ok(all)
    }
}

/// Map normalized chat history onto Responses API input items. A `system`
/// message in history is covered by `instructions` and dropped here.
/// Whether an event moves the response on. Lifecycle pings and keep-alives
/// arrive while a stalled response produces nothing, so they do not count;
/// every other event (an item, a delta, a part) does.
fn is_progress(kind: Option<&str>) -> bool {
    !matches!(kind, None | Some("response.created" | "response.in_progress" | "response.queued" | "keepalive" | "ping"))
}

fn to_response_items(req: &ChatRequest) -> Vec<Value> {
    let mut out = Vec::new();
    for m in &crate::types::with_tool_images(&req.messages) {
        if let (Role::Tool, Some(r)) = (m.role, &m.tool_result) {
            out.push(json!({ "type": "function_call_output", "call_id": r.tool_call_id, "output": r.output }));
        } else if m.role == Role::Assistant {
            // Encrypted reasoning comes back before the message it led to, and
            // only to the model that wrote it.
            if let Some(carry) =
                m.extra.get("carry").filter(|c| c.get("model").and_then(Value::as_str) == Some(req.model.as_str()))
            {
                out.extend(carry.get("items").and_then(Value::as_array).into_iter().flatten().cloned());
            }
            if !m.content.is_empty() {
                out.push(json!({
                    "type": "message",
                    "role": "assistant",
                    "phase": m.extra.get("phase").and_then(Value::as_str).unwrap_or(if m.tool_calls.as_ref().is_some_and(|c| !c.is_empty()) { "commentary" } else { "final_answer" }),
                    "content": [{ "type": "output_text", "text": m.content }],
                }));
            }
            for c in m.tool_calls.iter().flatten() {
                out.push(json!({
                    "type": "function_call",
                    "call_id": c.id,
                    "name": c.name,
                    "arguments": js::stringify(&c.input),
                }));
            }
        } else if m.role == Role::User {
            let mut content = vec![json!({ "type": "input_text", "text": m.content })];
            for url in m.images.iter().flatten() {
                content.push(json!({ "type": "input_image", "image_url": url }));
            }
            out.push(json!({ "type": "message", "role": "user", "content": content }));
        }
    }
    out
}

/// A random (version 4) UUID, as `crypto.randomUUID()` makes.
fn uuid_v4() -> String {
    let mut b = [0u8; 16];
    // Without entropy the id is still unique enough for a cache scope.
    if getrandom::fill(&mut b).is_err() {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
        b = nanos.to_le_bytes();
    }
    b[6] = (b[6] & 0x0F) | 0x40;
    b[8] = (b[8] & 0x3F) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    #[test]
    fn ask_user_opts_out_of_implicit_strict_schema_on_the_wire() {
        let config = serde_json::from_value(json!({
            "id": "p", "kind": "chatgpt", "baseUrl": "https://example.test", "accountId": "account", "apiKey": "token"
        }))
        .unwrap();
        let provider = super::ChatGptProvider::new(config, super::Io::default());
        let schema = json!({ "type": "object", "properties": { "optional": { "type": "string" } } });
        let req = super::ChatRequest {
            model: "gpt-6.2-astra".into(),
            tools: Some(
                serde_json::from_value(json!([
                    { "name": "ask_user", "description": "Ask", "parameters": schema },
                    { "name": "another_tool", "description": "Other", "parameters": schema }
                ]))
                .unwrap(),
            ),
            ..Default::default()
        };
        let body = provider.chat_request(&req).unwrap().body.unwrap();
        assert_eq!(body["tools"][0]["strict"], false);
        assert_eq!(body["tools"][0]["parameters"], schema);
        assert!(body["tools"][1].get("strict").is_none());
    }

    #[test]
    fn resolved_catalog_default_and_future_rung_reach_the_wire_exactly() {
        use crate::types::{ChatRequest, EffortLevel, ModelEffort};
        let config = serde_json::from_value(json!({
            "id":"p", "kind":"chatgpt", "baseUrl":"https://example.test", "accountId":"account", "apiKey":"token"
        }))
        .unwrap();
        let provider = super::ChatGptProvider::new(config, super::Io::default());
        let metadata: ModelEffort = serde_json::from_value(json!({
            "levels":[{"effort":"medium"}, {"effort":"ultra"}], "default":"medium"
        }))
        .unwrap();
        for (saved, expected) in [("unsupported", "medium"), ("normal", "medium"), ("ultra", "ultra")] {
            let saved = serde_json::from_value(json!(saved)).unwrap();
            let effort = crate::claude::effective_effort_with_metadata(Some(saved), "gpt-5", Some(&metadata));
            let req = ChatRequest { model: "gpt-5".into(), effort: Some(effort), ..Default::default() };
            let body = provider.chat_request(&req).unwrap().body.unwrap();
            assert_eq!(body["reasoning"]["effort"], expected);
        }
        let req = ChatRequest { model: "gpt-5".into(), effort: Some(EffortLevel::Normal), ..Default::default() };
        let body = provider.chat_request(&req).unwrap().body.unwrap();
        assert!(body.pointer("/reasoning/effort").is_none());
    }

    fn items(model: &str) -> Vec<serde_json::Value> {
        let req: crate::types::ChatRequest = serde_json::from_value(json!({
            "model": model,
            "messages": [
                { "id": "u", "role": "user", "content": "go", "createdAt": 1 },
                { "id": "a", "role": "assistant", "content": "", "createdAt": 2,
                  "toolCalls": [{ "id": "c", "name": "bash", "input": {} }],
                  "carry": { "model": "gpt-6.1-sol", "items": [{ "type": "reasoning", "encrypted_content": "x" }] } },
            ],
        }))
        .unwrap();
        super::to_response_items(&req)
    }

    #[test]
    fn replays_encrypted_reasoning_before_the_call_it_led_to() {
        let kinds: Vec<_> = items("gpt-6.1-sol").iter().map(|i| i["type"].as_str().unwrap().to_string()).collect();
        assert_eq!(kinds, ["message", "reasoning", "function_call"]);
    }

    #[test]
    fn keeps_reasoning_from_another_model_out() {
        assert!(items("gpt-6-luna").iter().all(|i| i["type"] != "reasoning"));
    }

    #[test]
    fn makes_v4_uuids() {
        let id = super::uuid_v4();
        assert_eq!(id.len(), 36);
        assert_eq!(&id[14..15], "4");
        assert!(matches!(&id[19..20], "8" | "9" | "a" | "b"));
        assert_ne!(id, super::uuid_v4());
    }
}
