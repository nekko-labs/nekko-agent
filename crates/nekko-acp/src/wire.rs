//! JSON-RPC 2.0 over newline-delimited JSON, the way ACP speaks it on stdio.
//!
//! One reader task turns the peer's lines into [`Inbound`] items on a single
//! ordered channel. Responses travel on it too, never on a side channel: ACP
//! requires every `session/update` before a `session/prompt` response to be
//! handled before that response, and two channels would race.
//!
//! A line that is not a JSON-RPC object (an agent's log noise, the harness
//! banner of a test binary) is kept for the exit diagnostics and otherwise
//! ignored.

use serde_json::{Value, json};
use std::collections::VecDeque;
use std::io;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::mpsc;

/// How many stray lines (stdout noise, stderr) are kept for an exit's message.
const TAIL: usize = 40;
/// The longest line read: a tool result or a diff can be large, but not without bound.
const MAX_LINE: usize = 32 * 1024 * 1024;

/// JSON-RPC's error codes, plus ACP's.
pub mod code {
    pub const PARSE: i64 = -32700;
    pub const INVALID_REQUEST: i64 = -32600;
    pub const METHOD_NOT_FOUND: i64 = -32601;
    pub const INVALID_PARAMS: i64 = -32602;
    pub const INTERNAL: i64 = -32603;
    pub const AUTH_REQUIRED: i64 = -32000;
    pub const NOT_FOUND: i64 = -32002;
}

/// A JSON-RPC error, from the agent or for it.
#[derive(Debug, Clone, PartialEq)]
pub struct RpcError {
    pub code: i64,
    pub message: String,
    pub data: Option<Value>,
}

impl RpcError {
    pub fn new(code: i64, message: impl Into<String>) -> Self {
        Self { code, message: message.into(), data: None }
    }

    pub fn invalid_params(message: impl Into<String>) -> Self {
        Self::new(code::INVALID_PARAMS, message)
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(code::INTERNAL, message)
    }

    pub fn method_not_found(method: &str) -> Self {
        Self::new(code::METHOD_NOT_FOUND, format!("Nekko Agent does not handle {method}."))
    }

    fn from_value(v: &Value) -> Self {
        Self {
            code: v.get("code").and_then(Value::as_i64).unwrap_or(code::INTERNAL),
            message: v.get("message").and_then(Value::as_str).unwrap_or("The request failed.").to_string(),
            data: v.get("data").cloned(),
        }
    }

    fn to_value(&self) -> Value {
        let mut e = json!({ "code": self.code, "message": self.message });
        if let Some(d) = &self.data {
            e["data"] = d.clone();
        }
        e
    }
}

impl std::fmt::Display for RpcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} ({})", self.message, self.code)
    }
}

/// One thing the peer sent, in the order it sent it.
#[derive(Debug, Clone, PartialEq)]
pub enum Inbound {
    /// The answer to a request this side made, by its id.
    Response {
        id: u64,
        result: Result<Value, RpcError>,
    },
    /// A request the peer made: answer it with [`Conn::respond`] under this id.
    Request {
        id: Value,
        method: String,
        params: Value,
    },
    Notification {
        method: String,
        params: Value,
    },
}

/// The stray lines kept for diagnostics, shared with the process wrapper.
pub type Tail = Arc<Mutex<VecDeque<String>>>;

pub(crate) fn push_tail(tail: &Tail, line: String) {
    let mut t = tail.lock().unwrap_or_else(|e| e.into_inner());
    if t.len() == TAIL {
        t.pop_front();
    }
    t.push_back(line);
}

/// One connection: requests and notifications out, [`Inbound`] items in.
pub struct Conn {
    out: mpsc::UnboundedSender<Value>,
    inbound: mpsc::UnboundedReceiver<Inbound>,
    next_id: u64,
    tail: Tail,
}

impl Conn {
    /// Speak over a reader and a writer (a child's stdout and stdin, or one
    /// end of a pipe in a test). Must be called inside a tokio runtime.
    pub fn new<R, W>(reader: R, writer: W, tail: Tail) -> Self
    where
        R: AsyncRead + Unpin + Send + 'static,
        W: AsyncWrite + Unpin + Send + 'static,
    {
        let (out, mut out_rx) = mpsc::unbounded_channel::<Value>();
        let (in_tx, inbound) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            let mut writer = writer;
            while let Some(v) = out_rx.recv().await {
                let mut bytes = match serde_json::to_vec(&v) {
                    Ok(b) => b,
                    Err(_) => continue,
                };
                bytes.push(b'\n');
                if writer.write_all(&bytes).await.is_err() || writer.flush().await.is_err() {
                    break;
                }
            }
        });
        let noise = tail.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(reader).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if line.len() > MAX_LINE {
                    push_tail(&noise, "(a line over the size limit was dropped)".into());
                    continue;
                }
                match parse_line(&line) {
                    Some(item) => {
                        if in_tx.send(item).is_err() {
                            break;
                        }
                    }
                    None => {
                        if !line.trim().is_empty() {
                            push_tail(&noise, line);
                        }
                    }
                }
            }
        });
        Self { out, inbound, next_id: 0, tail }
    }

    /// Make a request; its [`Inbound::Response`] carries the returned id.
    pub fn request(&mut self, method: &str, params: Value) -> io::Result<u64> {
        self.next_id += 1;
        let id = self.next_id;
        self.send(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))?;
        Ok(id)
    }

    pub fn notify(&self, method: &str, params: Value) -> io::Result<()> {
        self.send(json!({ "jsonrpc": "2.0", "method": method, "params": params }))
    }

    /// Answer a request the peer made.
    pub fn respond(&self, id: &Value, result: Result<Value, RpcError>) {
        let line = match result {
            Ok(r) => json!({ "jsonrpc": "2.0", "id": id, "result": r }),
            Err(e) => json!({ "jsonrpc": "2.0", "id": id, "error": e.to_value() }),
        };
        let _ = self.send(line);
    }

    fn send(&self, line: Value) -> io::Result<()> {
        self.out.send(line).map_err(|_| io::Error::new(io::ErrorKind::BrokenPipe, "the agent's input is closed"))
    }

    /// The next item; `None` once the peer is gone. Cancel-safe.
    pub async fn recv(&mut self) -> Option<Inbound> {
        self.inbound.recv().await
    }

    /// What the peer sent that nobody read yet, without waiting.
    pub fn try_recv(&mut self) -> Option<Inbound> {
        self.inbound.try_recv().ok()
    }

    /// Stray lines the peer printed, oldest first.
    pub fn tail(&self) -> Vec<String> {
        self.tail.lock().unwrap_or_else(|e| e.into_inner()).iter().cloned().collect()
    }
}

fn parse_line(line: &str) -> Option<Inbound> {
    let v: Value = serde_json::from_str(line.trim()).ok()?;
    if !v.is_object() {
        return None;
    }
    let method = v.get("method").and_then(Value::as_str);
    let params = v.get("params").cloned().unwrap_or(Value::Null);
    match (method, v.get("id")) {
        (Some(m), Some(id)) if !id.is_null() => {
            Some(Inbound::Request { id: id.clone(), method: m.to_string(), params })
        }
        (Some(m), _) => Some(Inbound::Notification { method: m.to_string(), params }),
        (None, Some(id)) => {
            // Our ids are numbers; an answer under any other id is not for us.
            let id = id.as_u64()?;
            let result = match v.get("error") {
                Some(e) if !e.is_null() => Err(RpcError::from_value(e)),
                _ => Ok(v.get("result").cloned().unwrap_or(Value::Null)),
            };
            Some(Inbound::Response { id, result })
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_requests_notifications_and_responses_apart() {
        let req = parse_line(r#"{"jsonrpc":"2.0","id":7,"method":"fs/read_text_file","params":{"path":"a"}}"#);
        assert_eq!(
            req,
            Some(Inbound::Request { id: json!(7), method: "fs/read_text_file".into(), params: json!({ "path": "a" }) })
        );
        // A string id is the peer's own choice and is echoed back as it came.
        let req = parse_line(r#"{"jsonrpc":"2.0","id":"x-1","method":"terminal/create"}"#);
        assert!(matches!(req, Some(Inbound::Request { id, .. }) if id == json!("x-1")));
        let note = parse_line(r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s"}}"#);
        assert_eq!(
            note,
            Some(Inbound::Notification { method: "session/update".into(), params: json!({ "sessionId": "s" }) })
        );
        let ok = parse_line(r#"{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}"#);
        assert_eq!(ok, Some(Inbound::Response { id: 3, result: Ok(json!({ "stopReason": "end_turn" })) }));
        let err = parse_line(r#"{"jsonrpc":"2.0","id":4,"error":{"code":-32000,"message":"Authentication required"}}"#);
        assert_eq!(
            err,
            Some(Inbound::Response {
                id: 4,
                result: Err(RpcError::new(code::AUTH_REQUIRED, "Authentication required"))
            })
        );
    }

    #[test]
    fn noise_is_not_a_message() {
        assert_eq!(parse_line("starting up..."), None);
        assert_eq!(parse_line("[1,2]"), None);
        assert_eq!(parse_line("{}"), None);
        assert_eq!(parse_line(""), None);
    }

    #[tokio::test]
    async fn requests_get_increasing_ids_and_keep_order() {
        let (client, agent) = tokio::io::duplex(4096);
        let (cr, cw) = tokio::io::split(client);
        let (ar, mut aw) = tokio::io::split(agent);
        let mut conn = Conn::new(cr, cw, Tail::default());
        assert_eq!(conn.request("initialize", json!({})).unwrap(), 1);
        assert_eq!(conn.request("session/new", json!({})).unwrap(), 2);
        let mut lines = BufReader::new(ar).lines();
        let first: Value = serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!((first["method"].clone(), first["id"].clone()), (json!("initialize"), json!(1)));
        // An update, then the answer: they arrive in that order.
        aw.write_all(b"noise\n{\"jsonrpc\":\"2.0\",\"method\":\"session/update\",\"params\":{}}\n{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}\n")
            .await
            .unwrap();
        assert!(matches!(conn.recv().await, Some(Inbound::Notification { .. })));
        assert!(matches!(conn.recv().await, Some(Inbound::Response { id: 1, .. })));
        assert_eq!(conn.tail(), vec!["noise".to_string()]);
        drop(aw);
        drop(lines);
        assert_eq!(conn.recv().await, None);
    }
}
