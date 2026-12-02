pub const YIELDED: &str = "Paused while someone uses this computer";
/// A connectivity gate holds only the same model call, never tools or a new turn.
pub const INTERNET_PAUSED: &str = "Paused until internet connectivity returns";

pub fn is_yield(message: &str) -> bool {
    message == YIELDED || message == INTERNET_PAUSED
}

/// Attempts a model call gets before the reply ends as interrupted
/// (`MAX_STREAM_ATTEMPTS` in providers/errors.ts).
pub const MAX_STREAM_ATTEMPTS: u32 = 5;

/// Attempts when the network itself failed: about half an hour of waits at
/// the 30 s cap (`MAX_NETWORK_STREAM_ATTEMPTS` in providers/errors.ts).
pub const MAX_NETWORK_STREAM_ATTEMPTS: u32 = 65;

/// Statuses a second attempt usually gets past; 529 is Anthropic's "overloaded".
const TRANSIENT_STATUSES: &[u16] = &[408, 409, 425, 429, 500, 502, 503, 504, 529];

/// Whether a model-call failure is worth sending again
/// (`isTransientProviderError`). Provider errors arrive here as text, so the
/// status is read out of it ("anthropic 529: ..."), and the ways a connection
/// dies underneath a request are matched by their wording.
pub fn is_transient_error(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    if lower.contains("abort") {
        return false;
    }
    if is_network_error(message) {
        return true;
    }
    let mut digits = String::new();
    for ch in message.chars().chain(std::iter::once(' ')) {
        if ch.is_ascii_digit() {
            digits.push(ch);
            continue;
        }
        if digits.len() == 3
            && let Ok(status) = digits.parse::<u16>()
            && TRANSIENT_STATUSES.contains(&status)
        {
            return true;
        }
        digits.clear();
    }
    [
        "overloaded",
        "rate limit",
        "rate_limit",
        "ratelimit",
        "too many requests",
        "temporarily",
        "try again",
        "connection reset",
        "connection refused",
        "connection closed",
        "econnreset",
        "econnrefused",
        "etimedout",
        "epipe",
        "eai_again",
        "socket hang up",
        "premature close",
        "stream ended unexpectedly",
        "timed out",
        "timeout",
        "broken pipe",
        "fetch failed",
        "terminated",
        "network error",
        "error sending request",
        "error decoding response body",
        "stopped sending",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

/// Whether the connection itself failed (DNS, an unreachable network, a
/// dropped socket) rather than a provider that answered
/// (`isNetworkProviderError`). These get `MAX_NETWORK_STREAM_ATTEMPTS`.
pub fn is_network_error(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    if lower.contains("abort") || lower.contains("stopped sending") {
        return false;
    }
    [
        "econnreset",
        "econnrefused",
        "etimedout",
        "epipe",
        "eai_again",
        "enotfound",
        "enetunreach",
        "ehostunreach",
        "enetdown",
        "und_err_socket",
        "und_err_connect_timeout",
        "socket hang up",
        "fetch failed",
        "terminated",
        "network error",
        "premature close",
        // reqwest and the OS, as the daemon's client reports them.
        "error sending request",
        "connection reset",
        "connection refused",
        "connection closed",
        "broken pipe",
        "dns error",
        "network is unreachable",
        "no route to host",
        // `friendly_error` rewrites a failed send into "Can't reach ChatGPT
        // at …" / "Can't reach the model server at …" before it gets here.
        "can't reach",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

/// How long to wait before attempt `attempt` (1-based): 1 s doubling to a
/// 30 s cap, plus up to a second of jitter so parallel chats spread out
/// (`retryDelayMs`).
pub fn retry_delay(attempt: u32) -> Duration {
    let base = (1_000u64 << attempt.saturating_sub(1).min(5)).min(30_000);
    let jitter = (nekko_js::now_ms() % 1_000).min(base);
    Duration::from_millis(base + jitter)
}

/// What one streamed response accumulated (`Turn`).
#[derive(Default)]
struct Turn {
    phase: Option<String>,
    text: String,
    reasoning: String,
    reasoning_seconds: Option<u64>,
    calls: Vec<Value>,
    carry: Vec<Value>,
    runaway: bool,
    /// The response stopped at the output cap rather than finishing.
    output_limit: bool,
}

impl Turn {
    fn is_empty(&self) -> bool {
        js::trim(&self.text).is_empty() && js::trim(&self.reasoning).is_empty() && self.calls.is_empty()
    }
}

/// Strips `carry` from every message up to the latest user prompt, so a
/// finished turn's encrypted reasoning neither grows the session file nor
/// rides along on later requests.
fn drop_carry_before_last_prompt(history: &mut [Value]) {
    let last_user = history.iter().rposition(|m| m.get("role").and_then(Value::as_str) == Some("user"));
    for m in history.iter_mut().take(last_user.map_or(0, |i| i + 1)) {
        if let Some(o) = m.as_object_mut() {
            o.remove("carry");
        }
    }
}

fn user_nudge(content: &str) -> Value {
    json!({ "id": id("nudge"), "role": "user", "content": content, "createdAt": nekko_js::now_ms() })
}

/// `{ reasoning, reasoningSeconds }` when there is reasoning (an absent
/// duration stays absent, as `undefined` does in JSON).
fn put_reasoning(m: &mut Map<String, Value>, reasoning: String, seconds: Option<u64>) {
    m.insert("reasoning".into(), json!(reasoning));
    if let Some(s) = seconds {
        m.insert("reasoningSeconds".into(), json!(s));
    }
}

struct Loop<'o, 'a, C, T, E> {
    opts: &'o mut RunOptions<'a>,
    client: &'o C,
    tools: &'o T,
    emit: &'o mut E,
    /// Oldest bulky tool outputs this run elides from what it sends (`elided`).
    elided: usize,
    /// A context-overflow error has had its one squeeze retry (`squeezed`).
    squeezed: bool,
    /// Elidable tool outputs in the last request (`sentEligible`).
    sent_eligible: usize,
    /// The prompt overflowed on the system prompt and tool definitions rather
    /// than the conversation (a small local window): the rest of the run is
    /// sent without tools.
    toolless: bool,
    /// The last request's size in UTF-16 units, its fixed part (system prompt
    /// and tools) and its conversation, and whether it carried tools.
    sent_units: (usize, usize, bool),
}

impl<C: ModelClient, T: ToolRunner, E: FnMut(Value, &[Value]) + Send> Loop<'_, '_, C, T, E> {
    fn event(&mut self, kind: &str, fields: Value) {
        let mut e = Map::new();
        e.insert("type".into(), json!(kind));
        e.insert("sessionId".into(), json!(self.opts.session_id));
        if let Value::Object(f) = fields {
            e.extend(f);
        }
        (self.emit)(Value::Object(e), self.opts.history);
    }

    /// `stream`: one response into `turn`. `extra` is sent but never kept.
    async fn stream(&mut self, turn: &mut Turn, extra: Vec<Value>, send_tools: bool) -> Result<(), String> {
        let mut reasoning_started: Option<Instant> = None;
        let mut text_guard = RunawayGuard::default();
        let mut reasoning_guard = RunawayGuard::default();
        // Only a compacted transcript is copied; most are sent as they are.
        let compacted = latest_compaction_index(self.opts.history).map(|_| from_latest_compaction(self.opts.history));
        let sent: &[Value] = compacted.as_deref().unwrap_or(self.opts.history);
        let blind = self.opts.image_input == Some(false);
        let mut messages: Vec<Value> = window_history(sent, self.opts.max_history_turns)
            .iter()
            .map(as_seen_by_chat_model)
            .map(|m| with_turn_context(&m))
            .map(|m| if blind { without_images(&m) } else { m })
            .collect();
        messages.extend(extra);
        let tools = if send_tools && !self.toolless { self.opts.tools.clone() } else { Vec::new() };
        self.elided = elision_for(&self.opts.system, &tools, &messages, self.opts.context_window, self.elided);
        self.sent_eligible = elidable(&messages).len();
        let messages = apply_elision(messages, self.elided);
        self.sent_units =
            (prompt_units(&self.opts.system, &tools, &[]), prompt_units("", &[], &messages), !tools.is_empty());
        let req = ChatRequest {
            model: self.opts.model.clone(),
            messages,
            system: self.opts.system.clone(),
            tools,
            temperature: self.opts.temperature,
            effort: self.opts.effort.clone(),
            think: self.opts.think,
            prompt_caching: Some(self.opts.prompt_caching.unwrap_or(true)),
            max_output_tokens: self.opts.max_output_tokens,
        };
        let settle = |turn: &mut Turn, started: Option<Instant>| {
            if let Some(t) = started
                && turn.reasoning_seconds.is_none()
            {
                turn.reasoning_seconds = Some((t.elapsed().as_millis() as f64 / 1000.0).round() as u64);
            }
        };
        let mut stream = self.client.chat(req, self.opts.cancel.clone()).await?;
        loop {
            let Some(item) = stream.next().await else { break };
            let chunk = match item {
                Ok(c) => c,
                // A stream cut off for looping is not a failure to report.
                Err(_) if turn.runaway => break,
                Err(e) => return Err(e),
            };
            match chunk {
                Chunk::Phase(phase) => turn.phase = Some(phase),
                Chunk::Carry(item) => turn.carry.push(item),
                Chunk::Text(delta) => {
                    settle(turn, reasoning_started);
                    turn.text.push_str(&delta);
                    let tripped = text_guard.push(&delta);
                    self.event("text", json!({ "delta": delta }));
                    turn.runaway |= tripped;
                }
                Chunk::Reasoning(delta) => {
                    reasoning_started.get_or_insert_with(Instant::now);
                    turn.reasoning.push_str(&delta);
                    let tripped = reasoning_guard.push(&delta);
                    self.event("reasoning", json!({ "delta": delta }));
                    turn.runaway |= tripped;
                }
                Chunk::ToolCall(call) => {
                    settle(turn, reasoning_started);
                    turn.calls.push(call.clone());
                    self.event("tool_call", json!({ "call": call }));
                }
                Chunk::Usage { input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, output_ms } => {
                    let mut f = json!({ "inputTokens": num(input_tokens), "outputTokens": num(output_tokens) });
                    if let Some(tokens) = cache_read_tokens {
                        f["cacheReadTokens"] = num(tokens);
                    }
                    if let Some(tokens) = cache_write_tokens {
                        f["cacheWriteTokens"] = num(tokens);
                    }
                    if let Some(ms) = output_ms {
                        f["outputMs"] = num(ms);
                    }
                    self.event("usage", f);
                }
                Chunk::OutputLimit => turn.output_limit = true,
                Chunk::Done => {}
            }
            // Cut a degenerate stream off rather than waiting out the output cap;
            // dropping the stream closes the request.
            if turn.runaway {
                break;
            }
            if self.opts.cancel.is_cancelled() {
                return Err("This operation was aborted".into());
            }
        }
        settle(turn, reasoning_started);
        Ok(())
    }

    /// `streamWithRetry`: one model call, sent again after a transient failure
    /// (an overloaded provider, a stream that went quiet, a dropped connection).
    /// Each attempt starts `turn` over from where it stood before the call, and
    /// a `retry` event tells the UI to drop what the failed attempt showed.
    async fn stream_with_retry(&mut self, turn: &mut Turn, extra: Vec<Value>, send_tools: bool) -> Result<(), String> {
        let mut attempt: u32 = 1;
        loop {
            let before = Turn {
                phase: turn.phase.clone(),
                text: turn.text.clone(),
                reasoning: turn.reasoning.clone(),
                reasoning_seconds: turn.reasoning_seconds,
                calls: turn.calls.clone(),
                carry: turn.carry.clone(),
                runaway: turn.runaway,
                output_limit: turn.output_limit,
            };
            match self.stream(turn, extra.clone(), send_tools).await {
                Ok(()) => return Ok(()),
                Err(e) => {
