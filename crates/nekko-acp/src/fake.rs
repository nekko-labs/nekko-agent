//! A scripted ACP agent for tests (feature `fake-agent`): this crate's own and
//! nekkod's, which run a test binary as the agent app (`main`), or serve over
//! an in-memory pipe (`serve`).
//!
//! It answers `initialize`, `session/new`, `session/load` and
//! `session/prompt`, and behaves by what the prompt says:
//!
//! | Prompt | The agent |
//! |---|---|
//! | `hello` (anything else) | streams `You said: hello` in two chunks, ends the turn |
//! | `think` | a thought chunk, then a reply |
//! | `plan` | sends a plan of three steps, then moves it along |
//! | `tool` | a `tool_call` for `rm -rf build` (execute), asks permission, runs it on approval and says so, or reports it failed when refused |
//! | `ask` | asks permission and waits; ends `cancelled` when the client cancels it |
//! | `slow` | streams a chunk, then waits for `session/cancel` and ends `cancelled` |
//! | `hang` | streams a chunk, then ignores `session/cancel` for good |
//! | `read <path>` | asks the client for `fs/read_text_file` and says what came back |
//! | `write <path> <text>` | asks the client for `fs/write_text_file` |
//! | `term <command...>` | `terminal/create`, `wait_for_exit`, `output`, `release`, and says the output |
//! | `exit` | exits mid-turn |
//!
//! Environment: `FAKE_ACP_LOG=<file>` appends one line per request received
//! (`method {params}`), `FAKE_ACP_NO_LOAD=1` leaves out `loadSession`,
//! `FAKE_ACP_AUTH=1` answers `session/new` with `auth_required`.

use crate::wire::{Conn, Inbound, RpcError, Tail, code};
use serde_json::{Value, json};
use std::io::Write;
use tokio::io::{AsyncRead, AsyncWrite};

fn env_on(name: &str) -> bool {
    std::env::var(name).is_ok_and(|v| !v.is_empty() && v != "0")
}

fn log(line: &str) {
    if let Some(path) = std::env::var_os("FAKE_ACP_LOG")
        && let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path)
    {
        let _ = writeln!(f, "{line}");
    }
}

/// Run as the agent over this process's stdin and stdout.
pub async fn main() {
    // A test binary's own harness may have printed a line before this runs.
    println!();
    serve(tokio::io::stdin(), tokio::io::stdout()).await;
}

fn update(session: &str, u: Value) -> Value {
    json!({ "sessionId": session, "update": u })
}

fn text_chunk(kind: &str, text: &str) -> Value {
    json!({ "sessionUpdate": kind, "content": { "type": "text", "text": text } })
}

struct Fake {
    conn: Conn,
    session: String,
    cancelled: bool,
}

impl Fake {
    fn notify(&self, u: Value) {
        let _ = self.conn.notify("session/update", update(&self.session, u));
    }

    /// Ask the client something and wait for the answer, noting a cancel that comes meanwhile.
    async fn ask(&mut self, method: &str, params: Value) -> Result<Value, RpcError> {
        let id = self.conn.request(method, params).expect("client is there");
        loop {
            match self.conn.recv().await {
                Some(Inbound::Response { id: got, result }) if got == id => return result,
                Some(Inbound::Notification { method, .. }) if method == "session/cancel" => self.cancelled = true,
                Some(_) => {}
                None => std::process::exit(0),
            }
        }
    }

    /// Wait for `session/cancel`.
    async fn until_cancelled(&mut self) {
        while !self.cancelled {
            match self.conn.recv().await {
                Some(Inbound::Notification { method, .. }) if method == "session/cancel" => self.cancelled = true,
                Some(_) => {}
                None => std::process::exit(0),
            }
        }
    }

    async fn permission(&mut self, id: &str, title: &str, kind: &str, input: Value) -> Value {
        let params = json!({
            "sessionId": self.session,
            "toolCall": { "toolCallId": id, "title": title, "kind": kind, "status": "pending", "rawInput": input },
            "options": [
                { "optionId": "allow", "name": "Allow once", "kind": "allow_once" },
                { "optionId": "always", "name": "Always allow", "kind": "allow_always" },
                { "optionId": "reject", "name": "Reject", "kind": "reject_once" },
            ],
        });
        match self.ask("session/request_permission", params).await {
            Ok(r) => r,
            Err(_) => json!({ "outcome": { "outcome": "cancelled" } }),
        }
    }

    async fn prompt(&mut self, text: &str) -> Value {
        self.cancelled = false;
        let end = |reason: &str| json!({ "stopReason": reason });
        let word = text.split_whitespace().next().unwrap_or_default();
        let rest = text.split_once(char::is_whitespace).map_or("", |(_, r)| r.trim());
        match word {
            "think" => {
                self.notify(text_chunk("agent_thought_chunk", "Considering it."));
                self.notify(text_chunk("agent_message_chunk", "Thought done."));
            }
            "plan" => {
                let plan = |a: &str, b: &str, c: &str| {
                    json!({ "sessionUpdate": "plan", "entries": [
                        { "content": "Read the code", "priority": "high", "status": a },
                        { "content": "Make the change", "priority": "high", "status": b },
                        { "content": "Run the tests", "priority": "medium", "status": c },
                    ] })
                };
                self.notify(plan("in_progress", "pending", "pending"));
                self.notify(plan("completed", "in_progress", "pending"));
                self.notify(text_chunk("agent_message_chunk", "Planned."));
            }
            "tool" => {
                self.notify(text_chunk("agent_message_chunk", "Running it."));
                self.notify(json!({ "sessionUpdate": "tool_call", "toolCallId": "call-1", "title": "Remove the build folder", "kind": "execute", "status": "pending" }));
                let outcome = self
                    .permission("call-1", "Remove the build folder", "execute", json!({ "command": "rm -rf build" }))
                    .await;
                let allowed =
                    outcome.pointer("/outcome/optionId").and_then(Value::as_str).is_some_and(|o| o != "reject");
                if self.cancelled || outcome.pointer("/outcome/outcome") == Some(&json!("cancelled")) {
                    return end("cancelled");
                }
                if allowed {
                    self.notify(json!({ "sessionUpdate": "tool_call_update", "toolCallId": "call-1", "status": "in_progress", "rawInput": { "command": "rm -rf build" } }));
                    self.notify(
                        json!({ "sessionUpdate": "tool_call_update", "toolCallId": "call-1", "status": "completed",
                        "content": [{ "type": "content", "content": { "type": "text", "text": "removed" } }] }),
                    );
                    self.notify(text_chunk("agent_message_chunk", "It removed it."));
                } else {
                    self.notify(
                        json!({ "sessionUpdate": "tool_call_update", "toolCallId": "call-1", "status": "failed" }),
                    );
                    self.notify(text_chunk("agent_message_chunk", "The command was refused."));
                }
            }
            "ask" => {
                self.notify(json!({ "sessionUpdate": "tool_call", "toolCallId": "call-2", "title": "Delete the build folder", "kind": "delete", "status": "pending", "locations": [{ "path": "build" }] }));
                let outcome =
                    self.permission("call-2", "Delete the build folder", "delete", json!({ "path": "build" })).await;
                if self.cancelled || outcome.pointer("/outcome/outcome") == Some(&json!("cancelled")) {
                    return end("cancelled");
                }
                self.notify(text_chunk("agent_message_chunk", "Answered."));
            }
            "slow" => {
                self.notify(text_chunk("agent_message_chunk", "Starting a long job."));
                self.notify(json!({ "sessionUpdate": "tool_call", "toolCallId": "call-3", "title": "Long job", "kind": "execute", "status": "in_progress", "rawInput": { "command": "sleep 99" } }));
                self.until_cancelled().await;
                return end("cancelled");
            }
            "hang" => {
                self.notify(text_chunk("agent_message_chunk", "Stuck."));
                std::future::pending::<()>().await;
            }
            "read" => {
                let r = self.ask("fs/read_text_file", json!({ "sessionId": self.session, "path": rest })).await;
                let said = match r {
                    Ok(v) => format!("Read: {}", v["content"].as_str().unwrap_or_default()),
                    Err(e) => format!("Refused: {}", e.message),
                };
                self.notify(text_chunk("agent_message_chunk", &said));
            }
            "write" => {
                let (path, body) = rest.split_once(' ').unwrap_or((rest, ""));
                let r = self
                    .ask("fs/write_text_file", json!({ "sessionId": self.session, "path": path, "content": body }))
                    .await;
                let said = match r {
                    Ok(_) => "Wrote.".to_string(),
                    Err(e) => format!("Refused: {}", e.message),
                };
                self.notify(text_chunk("agent_message_chunk", &said));
            }
            "term" => {
                let mut parts = rest.split_whitespace();
                let command = parts.next().unwrap_or_default();
                let args: Vec<&str> = parts.collect();
                let made = self
                    .ask("terminal/create", json!({ "sessionId": self.session, "command": command, "args": args }))
                    .await;
                let said = match made {
                    Err(e) => format!("Refused: {}", e.message),
                    Ok(v) => {
                        let tid = v["terminalId"].as_str().unwrap_or_default().to_string();
                        let p = json!({ "sessionId": self.session, "terminalId": tid });
                        let exit = self.ask("terminal/wait_for_exit", p.clone()).await.unwrap_or(Value::Null);
                        let out = self.ask("terminal/output", p.clone()).await.unwrap_or(Value::Null);
                        let _ = self.ask("terminal/release", p).await;
                        format!("Exit {}: {}", exit["exitCode"], out["output"].as_str().unwrap_or_default().trim())
                    }
                };
                self.notify(text_chunk("agent_message_chunk", &said));
            }
            "exit" => std::process::exit(3),
            _ => {
                self.notify(text_chunk("agent_message_chunk", "You said: "));
                self.notify(text_chunk("agent_message_chunk", text));
            }
        }
        if self.cancelled {
            end("cancelled")
        } else {
            // Token usage rides on the response, as ACP's usage extension has it.
            json!({ "stopReason": "end_turn", "usage": { "inputTokens": 12, "outputTokens": 5, "totalTokens": 17 } })
        }
    }
}

/// Serve as the agent over a reader and a writer until the client is gone.
pub async fn serve<R, W>(reader: R, writer: W)
where
    R: AsyncRead + Unpin + Send + 'static,
    W: AsyncWrite + Unpin + Send + 'static,
{
    let mut fake = Fake { conn: Conn::new(reader, writer, Tail::default()), session: String::new(), cancelled: false };
    while let Some(item) = fake.conn.recv().await {
        let Inbound::Request { id, method, params } = item else { continue };
        log(&format!("{method} {params}"));
        let answer: Result<Value, RpcError> = match method.as_str() {
            "initialize" => Ok(json!({
                "protocolVersion": 1,
                "agentCapabilities": {
                    "loadSession": !env_on("FAKE_ACP_NO_LOAD"),
                    "promptCapabilities": { "image": true },
                },
                "agentInfo": { "name": "fake-acp-agent", "version": "0.0.1" },
                "authMethods": [],
            })),
            "session/new" if env_on("FAKE_ACP_AUTH") => {
                Err(RpcError::new(code::AUTH_REQUIRED, "Authentication required"))
            }
            "session/new" => {
                fake.session = format!("fake-{}", std::process::id());
                Ok(json!({
                    "sessionId": fake.session,
                    "modes": { "currentModeId": "build", "availableModes": [
                        { "id": "build", "name": "Build" }, { "id": "plan", "name": "Plan" } ] },
                    "models": { "currentModelId": "fast", "availableModels": [
                        { "modelId": "fast", "name": "Fast" }, { "modelId": "deep", "name": "Deep" } ] },
                }))
            }
            "session/load" => {
                let wanted = params["sessionId"].as_str().unwrap_or_default().to_string();
                if !wanted.starts_with("fake-") {
                    Err(RpcError::new(code::NOT_FOUND, "No such session"))
                } else {
                    fake.session = wanted;
                    // A load replays the conversation: Nekko must not show it again.
                    fake.notify(text_chunk("user_message_chunk", "an earlier question"));
                    fake.notify(text_chunk("agent_message_chunk", "an earlier answer"));
                    Ok(json!({}))
                }
            }
            "session/set_mode" | "session/set_model" => Ok(json!({})),
            "session/prompt" => {
                let text: String = params["prompt"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|b| b["text"].as_str())
                    // Nekko's chat note rides after the message (nekkod agent_app.rs); the script answers what was typed.
                    .filter(|t| !t.starts_with("Nekko chat note: "))
                    .collect::<Vec<_>>()
                    .join("\n");
                Ok(fake.prompt(text.trim()).await)
            }
            other => Err(RpcError::method_not_found(other)),
        };
        fake.conn.respond(&id, answer);
    }
}
