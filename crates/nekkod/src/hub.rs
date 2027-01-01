//! The event fan-out: one serialized `{ channel, payload }` frame per event,
//! shared by every connected client.
//!
//! Agent events (`agent:event`) belong to a chat. Each is published with its
//! session, a sequence number and whether it is a summary event, so a socket
//! subscribed to some chats (`daemon:subscribe`, wire.rs) skips the other
//! chats' stream without parsing a frame. Summary events still reach every
//! socket: a turn's first event, waiting on a person (an approval, a
//! question), the first event after such a wait, the chat record changing
//! (`session_meta`, `compaction`) and the end (`done`, `error`). The sidebar,
//! the board, notifications and the sub-agent rail follow every chat from
//! those alone. The hub also keeps the events of each running turn, so a
//! socket that starts showing a chat mid-turn is sent what it missed
//! (`agent:replay`), and a window that connects mid-turn learns which chats
//! are running (`Hub::status`).

use axum::extract::ws::Utf8Bytes;
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::broadcast;

/// Who an event is for.
#[derive(Clone, Debug)]
pub enum Scope {
    /// Everyone (settings, downloads, limits, terminals, ...).
    Global,
    /// One chat's agent event.
    Session {
        id: Arc<str>,
        /// Increases with every agent event the hub publishes (all chats).
        seq: u64,
        /// Sent to sockets not subscribed to the chat too.
        summary: bool,
    },
}

#[derive(Clone, Debug)]
pub struct Event {
    /// The frame exactly as clients receive it, shared (not copied) by
    /// every socket that sends it.
    pub text: Utf8Bytes,
    /// Output of a daemon-owned terminal. The desktop UI reads that from the
    /// binary terminal stream instead, so its RPC socket skips these.
    pub term_data: bool,
    pub scope: Scope,
}

/// Where a chat's running turn stands, as far as its events tell.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Phase {
    Running,
    /// Waiting on a person (an approval or a question).
    Waiting,
}

/// A running turn's events so far.
struct Turn {
    phase: Phase,
    /// Its first event's frame: what a window that connects mid-turn is sent
    /// for a chat it does not show, to mark it running.
    /// None while the turn has only waited (resending a wait would notify again).
    first: Option<Utf8Bytes>,
    last: Instant,
    /// For replay: the events, deltas joined, and when each arrived (ms).
    /// Shared, so a replay copies them out of the lock cheaply.
    events: VecDeque<Arc<Value>>,
    at: VecDeque<u64>,
    bytes: usize,
    /// Events were dropped from the front to stay under [`REPLAY_MAX_BYTES`].
    truncated: bool,
}

/// What one chat's replay may hold. Text and reasoning deltas are joined as
/// they arrive, so this is mostly tool output; past it the oldest events go.
const REPLAY_MAX_BYTES: usize = 4 * 1024 * 1024;

/// A turn silent this long sends its next event to everyone again, so a turn
/// that died without its `done` cannot hide the next one from the sidebar.
const QUIET: Duration = Duration::from_secs(30);

/// The most running chats kept for one other computer.
const MAX_REMOTE_TURNS: usize = 256;
/// Frames each hub ring holds for its slowest socket.
pub(crate) const HUB_FRAMES: usize = 4 * 1024;

#[derive(Default)]
struct Sessions {
    seq: u64,
    turns: HashMap<Arc<str>, Turn>,
}

#[derive(Clone)]
pub struct Hub {
    tx: broadcast::Sender<Event>,
    /// Another computer's agent events. Only the desktop window's socket
    /// listens: on [`tx`](Self::tx) they would reach this computer's phones,
    /// its API server and its automation.
    remote: broadcast::Sender<Event>,
    sessions: Arc<Mutex<Sessions>>,
    /// Where a `session_meta` event gets the chat's changed fields from
    /// ([`Hub::set_meta_fields`]); unset in tests and before the store exists.
    meta_fields: Arc<OnceLock<MetaFields>>,
}

/// A chat's small record fields (title, plan, `updatedAt`, ...), read without I/O.
pub type MetaFields = Arc<dyn Fn(&str) -> Option<Value> + Send + Sync>;

impl Default for Hub {
    fn default() -> Self {
        Self::new()
    }
}

/// How an agent event type is handled (see the module comment).
#[derive(PartialEq, Eq, Clone, Copy)]
enum Kind {
    /// The turn ended: everyone hears it, its log is dropped.
    End,
    /// About the chat, not the turn's output: everyone, not kept.
    Meta,
    /// Waiting on a person: everyone, kept.
    Wait,
    /// The person answered or steered: everyone, kept.
    Resume,
    /// Output: subscribers only, but for the first of a turn or after a wait.
    Stream,
    /// Accounting enriches an existing turn, never starts or resumes one.
    Usage,
}

fn kind_of(event_type: &str) -> Kind {
    match event_type {
        "done" | "error" => Kind::End,
        "usage" | "call_usage" => Kind::Usage,
        "session_meta" | "compaction" | "claude_code_background" | "limit_reset" => Kind::Meta,
        "tool_approval_required" | "question" | "secret_request" => Kind::Wait,
        "question_resolved" | "approval_resolved" | "secret_resolved" | "steered" => Kind::Resume,
        _ => Kind::Stream,
    }
}

fn is_delta(event_type: &str) -> bool {
    event_type == "text" || event_type == "reasoning"
}

fn approx_size(v: &Value) -> usize {
    match v {
        Value::String(s) => s.len() + 2,
        Value::Array(a) => a.iter().map(approx_size).sum::<usize>() + 2,
        Value::Object(o) => o.iter().map(|(k, v)| k.len() + 3 + approx_size(v)).sum::<usize>() + 2,
        _ => 8,
    }
}

impl Hub {
    pub fn new() -> Self {
        // A frame stays in the ring until every socket has read it, and a
        // tool result's frame carries its screenshots: 16,384 of them behind
        // one slow reader could be gigabytes. A socket that falls this far
        // behind is told `daemon:lagged` and resyncs, as before.
        let (tx, _) = broadcast::channel(HUB_FRAMES);
        let (remote, _) = broadcast::channel(HUB_FRAMES);
        Self { tx, remote, sessions: Arc::default(), meta_fields: Arc::default() }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Event> {
        self.tx.subscribe()
    }

    /// For the desktop window's socket only.
    pub fn subscribe_remote(&self) -> broadcast::Receiver<Event> {
        self.remote.subscribe()
    }

    /// An agent event from another computer, its ids already qualified. A
    /// computer only gets so many running chats kept here, or one that makes
    /// up ids could grow this process without end.
    pub fn publish_remote(&self, payload: Value) {
        if let Some(id) = payload.get("sessionId").and_then(Value::as_str)
            && let Some((computer, _)) = crate::federation::split(id)
        {
            let s = self.lock();
            let mine = format!("@{computer}:");
            if !s.turns.contains_key(id) && s.turns.keys().filter(|k| k.starts_with(&mine)).count() >= MAX_REMOTE_TURNS
            {
                return;
            }
        }
        let frame: Utf8Bytes = serde_json::json!({ "channel": "agent:event", "payload": payload }).to_string().into();
        self.track_agent(frame, &payload, &self.remote);
    }

    /// Serialized with `channel` as the first key (serde_json keeps insertion
    /// order, and `channel` is written first), which `?only=` filtering relies on.
    pub fn publish(&self, channel: &str, mut payload: Value, term_data: bool) {
        if channel == "agent:event" {
            self.add_meta_fields(&mut payload);
        }
        let frame: Utf8Bytes = serde_json::json!({ "channel": channel, "payload": payload }).to_string().into();
        if channel == "agent:event" {
            self.track_agent(frame, &payload, &self.tx);
        } else {
            let _ = self.tx.send(Event { text: frame, term_data, scope: Scope::Global });
        }
    }

    /// Where `session_meta` events get their chat's fields from. Set once.
    pub fn set_meta_fields(&self, source: MetaFields) {
        let _ = self.meta_fields.set(source);
    }

    /// A `session_meta` event says the chat record changed; attach the fields
    /// that changed (`summary`: title, plan, `updatedAt`, ... as the chat now
    /// has them, `null` for a field it does not have) so a window can apply
    /// them without reading the chat list again. Additive: a listener that
    /// ignores `summary` behaves as before. Not for an event that already has one.
    fn add_meta_fields(&self, payload: &mut Value) {
        let Some(source) = self.meta_fields.get() else { return };
        if payload.get("type").and_then(Value::as_str) != Some("session_meta") || payload.get("summary").is_some() {
            return;
        }
        let Some(id) = payload.get("sessionId").and_then(Value::as_str) else { return };
        if let Some(fields) = source(id)
            && let Some(obj) = payload.as_object_mut()
        {
            obj.insert("summary".into(), fields);
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Sessions> {
        self.sessions.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// An agent event: scoped, numbered, and kept while its turn runs.
    fn track_agent(&self, text: Utf8Bytes, payload: &Value, tx: &broadcast::Sender<Event>) {
        let Some(id) = payload.get("sessionId").and_then(Value::as_str) else {
            let _ = tx.send(Event { text, term_data: false, scope: Scope::Global });
            return;
        };
        let event_type = payload.get("type").and_then(Value::as_str).unwrap_or("");
        let kind = kind_of(event_type);
        let mut s = self.lock();
        s.seq += 1;
        let seq = s.seq;
        let key: Arc<str> = s.turns.get_key_value(id).map_or_else(|| id.into(), |(k, _)| k.clone());
        let summary = match (kind, s.turns.get(id)) {
            (Kind::Usage, _) => false,
            (Kind::Stream, Some(t)) => t.phase == Phase::Waiting || t.last.elapsed() >= QUIET,
            _ => true,
        };
        match kind {
            Kind::End => {
                s.turns.remove(id);
            }
            Kind::Meta => {}
            Kind::Usage => {
                if let Some(turn) = s.turns.get_mut(id) {
                    append(turn, event_type, payload);
                }
            }
            // A steer or an answer between turns starts nothing.
            Kind::Resume if !s.turns.contains_key(id) => {}
            Kind::Wait | Kind::Resume | Kind::Stream => {
                let turn = s.turns.entry(key.clone()).or_insert_with(|| Turn {
                    phase: Phase::Running,
                    first: None,
                    last: Instant::now(),
                    events: VecDeque::new(),
                    at: VecDeque::new(),
                    bytes: 0,
                    truncated: false,
                });
                turn.last = Instant::now();
                if turn.first.is_none() && kind != Kind::Wait {
                    turn.first = Some(text.clone());
                }
                turn.phase = if kind == Kind::Wait { Phase::Waiting } else { Phase::Running };
                append(turn, event_type, payload);
            }
        }
        // Sent under the lock, so a replay taken meanwhile and the live
        // stream agree on which events came before it.
        let _ = tx.send(Event { text, term_data: false, scope: Scope::Session { id: key, seq, summary } });
    }

    /// What a socket that starts showing these chats missed of their running
    /// turns: one `agent:replay` frame per chat that has one, with the
    /// sequence number it covers (the socket skips live events up to it).
    pub fn replay(&self, ids: &[Arc<str>]) -> Vec<(Arc<str>, u64, String)> {
        // Copied out under the lock (the events are shared, so this is cheap),
        // serialized after it: a replay may be megabytes.
        let (seq, kept) = {
            let s = self.lock();
            let kept: Vec<_> = ids
                .iter()
                .filter_map(|id| {
                    let turn = s.turns.get(id)?;
                    Some((id.clone(), turn.events.clone(), turn.at.clone(), turn.truncated))
                })
                .collect();
            (s.seq, kept)
        };
        kept.into_iter()
            .map(|(id, events, at, truncated)| {
                let frame = ReplayFrame {
                    channel: "agent:replay",
                    payload: Replay {
                        session_id: &id,
                        events: events.iter().map(|e| &**e).collect(),
                        at: &at,
                        truncated,
                    },
                };
                let text = serde_json::to_string(&frame).unwrap_or_default();
                (id, seq, text)
            })
            .collect()
    }

    /// For a window that just connected: each running turn of a chat it does
    /// not show, as its first event, so it marks the chat running without
    /// that chat's stream. A wait is not resent (it would notify again); the
    /// window reads waits from `chat:pending`, as it always has at start.
    /// The chats with a turn running now.
    pub fn running(&self) -> Vec<Arc<str>> {
        self.lock().turns.keys().cloned().collect()
    }

    pub fn status(&self, except: &dyn Fn(&str) -> bool) -> Vec<Utf8Bytes> {
        self.lock().turns.iter().filter(|(id, _)| !except(id)).filter_map(|(_, t)| t.first.clone()).collect()
    }
}

/// An `agent:replay` frame, keyed as clients read it.
#[derive(Serialize)]
struct ReplayFrame<'a> {
    channel: &'static str,
    payload: Replay<'a>,
}

#[derive(Serialize)]
struct Replay<'a> {
    #[serde(rename = "sessionId")]
    session_id: &'a str,
    events: Vec<&'a Value>,
    at: &'a VecDeque<u64>,
    truncated: bool,
}

/// Keep an event for replay, joining a delta onto the one before it.
fn append(turn: &mut Turn, event_type: &str, payload: &Value) {
    if is_delta(event_type)
        && let Some(last) = turn.events.back_mut()
        && last.get("type").and_then(Value::as_str) == Some(event_type)
        && let Some(delta) = payload.get("delta").and_then(Value::as_str)
        // Copied first only while a replay still holds it.
        && let Some(Value::String(prev)) = Arc::make_mut(last).get_mut("delta")
    {
        prev.push_str(delta);
        turn.bytes += delta.len();
    } else {
        turn.bytes += approx_size(payload);
        turn.events.push_back(Arc::new(payload.clone()));
        turn.at.push_back(nekko_js::now_ms());
    }
    while turn.bytes > REPLAY_MAX_BYTES && turn.events.len() > 1 {
        let Some(dropped) = turn.events.pop_front() else { break };
        turn.at.pop_front();
        turn.bytes = turn.bytes.saturating_sub(approx_size(&dropped));
        turn.truncated = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn frames_start_with_the_channel() {
        let hub = Hub::new();
        let mut rx = hub.subscribe();
        hub.publish("terminal:event", json!({ "zeta": 1, "alpha": 2 }), false);
        let ev = rx.recv().await.unwrap();
        assert!(ev.text.starts_with(r#"{"channel":"terminal:event""#), "{}", ev.text);
        assert!(matches!(ev.scope, Scope::Global));
    }

    #[test]
    fn another_computers_events_reach_only_the_window() {
        let hub = Hub::new();
        let (mut local, mut window) = (hub.subscribe(), hub.subscribe_remote());
        hub.publish_remote(serde_json::json!({ "type": "text", "sessionId": "@gomi1234:s1", "delta": "hi" }));
        assert!(window.try_recv().is_ok());
        assert!(local.try_recv().is_err(), "phones, the API server and automation listen here");
        assert_eq!(hub.replay(&["@gomi1234:s1".into()]).len(), 1, "a window that opens it mid-turn still catches up");
    }

    #[test]
    fn a_computer_gets_only_so_many_running_chats_kept() {
        let hub = Hub::new();
        let event = |id: String| serde_json::json!({ "type": "text", "sessionId": id, "delta": "x" });
        for i in 0..MAX_REMOTE_TURNS + 50 {
            hub.publish_remote(event(format!("@hostile1:s{i}")));
        }
        assert_eq!(hub.lock().turns.len(), MAX_REMOTE_TURNS);
        // One running already carries on, and another computer has its own room.
        hub.publish_remote(event("@hostile1:s0".into()));
        hub.publish_remote(event("@gomi1234:s1".into()));
        assert_eq!(hub.lock().turns.len(), MAX_REMOTE_TURNS + 1);
    }

    #[test]
    fn usage_cannot_start_or_resurrect_a_turn() {
        for terminal in ["done", "error"] {
            let hub = Hub::new();
            let send = |kind| hub.publish("agent:event", json!({ "type": kind, "sessionId": "s1" }), false);
            send("usage");
            assert!(hub.replay(&["s1".into()]).is_empty(), "accounting is not a turn start");
            send("text");
            send("usage");
            assert_eq!(hub.lock().turns.get("s1").unwrap().events.len(), 2, "active accounting still replays");
            send("question");
            send("usage");
            assert!(hub.lock().turns.get("s1").unwrap().phase == Phase::Waiting, "accounting cannot resume a wait");
            send(terminal);
            send("usage");
            assert!(hub.replay(&["s1".into()]).is_empty(), "late accounting cannot resurrect {terminal}");
            assert!(hub.status(&|_| false).is_empty(), "no phantom running summary after {terminal}");
            send("text");
            assert_eq!(hub.lock().turns.get("s1").unwrap().events.len(), 1);
        }
    }

    fn summaries(hub: &Hub, events: &[Value]) -> Vec<bool> {
        let mut rx = hub.subscribe();
        for e in events {
            hub.publish("agent:event", e.clone(), false);
        }
        events
            .iter()
            .map(|_| match rx.try_recv().unwrap().scope {
                Scope::Session { summary, .. } => summary,
                Scope::Global => panic!("an agent event with a session is scoped"),
            })
            .collect()
    }

    #[test]
    fn a_turns_start_waits_and_end_are_summaries_and_its_stream_is_not() {
        let hub = Hub::new();
        let e = |t: &str| json!({ "type": t, "sessionId": "s1", "delta": "x" });
        let got = summaries(
            &hub,
            &[
                e("session_meta"),
                e("text"),
                e("text"),
                e("tool_call"),
                e("tool_approval_required"),
                e("tool_result"),
                e("text"),
                e("question"),
                e("question_resolved"),
                e("text"),
                e("done"),
                e("session_meta"),
                e("text"),
            ],
        );
        assert_eq!(got, [true, true, false, false, true, true, false, true, true, false, true, true, true]);
    }

    #[test]
    fn a_session_meta_event_carries_the_chats_changed_fields_when_a_source_is_set() {
        let hub = Hub::new();
        let mut rx = hub.subscribe();
        let body = |rx: &mut broadcast::Receiver<Event>| -> Value {
            let v: Value = serde_json::from_str(rx.try_recv().unwrap().text.as_str()).unwrap();
            v["payload"].clone()
        };
        hub.publish("agent:event", json!({ "type": "session_meta", "sessionId": "s1" }), false);
        assert_eq!(body(&mut rx), json!({ "type": "session_meta", "sessionId": "s1" }), "no source: as before");
        hub.set_meta_fields(Arc::new(|id| (id == "s1").then(|| json!({ "title": "T", "plan": null, "updatedAt": 5 }))));
        hub.publish(
            "agent:event",
            json!({ "type": "session_meta", "sessionId": "s1", "connectivityNotice": { "a": 1 } }),
            false,
        );
        let p = body(&mut rx);
        assert_eq!(p["summary"], json!({ "title": "T", "plan": null, "updatedAt": 5 }));
        assert_eq!(p["connectivityNotice"], json!({ "a": 1 }), "existing fields are untouched");
        hub.publish("agent:event", json!({ "type": "session_meta", "sessionId": "s2" }), false);
        assert!(body(&mut rx).get("summary").is_none(), "a chat the store has not written: the window re-reads");
        hub.publish("agent:event", json!({ "type": "done", "sessionId": "s1" }), false);
        assert!(body(&mut rx).get("summary").is_none(), "only session_meta carries it");
    }

    #[test]
    fn replays_a_running_turn_with_deltas_joined_and_forgets_it_at_the_end() {
        let hub = Hub::new();
        let _rx = hub.subscribe();
        for e in [
            json!({ "type": "text", "sessionId": "s1", "delta": "Hel" }),
            json!({ "type": "text", "sessionId": "s1", "delta": "lo" }),
            json!({ "type": "tool_call", "sessionId": "s1", "call": { "id": "c1" } }),
            json!({ "type": "text", "sessionId": "s2", "delta": "other" }),
            json!({ "type": "session_meta", "sessionId": "s1" }),
        ] {
            hub.publish("agent:event", e, false);
        }
        let ids: Vec<Arc<str>> = vec!["s1".into(), "s3".into()];
        let replay = hub.replay(&ids);
        assert_eq!(replay.len(), 1, "only a chat with a running turn replays");
        let (id, seq, frame) = &replay[0];
        assert_eq!((id.as_ref(), *seq), ("s1", 5));
        let v: Value = serde_json::from_str(frame).unwrap();
        assert_eq!(v["channel"], "agent:replay");
        assert_eq!(
            v["payload"]["events"],
            json!([
                { "type": "text", "sessionId": "s1", "delta": "Hello" },
                { "type": "tool_call", "sessionId": "s1", "call": { "id": "c1" } },
            ])
        );
        assert_eq!(v["payload"]["at"].as_array().unwrap().len(), 2);
        hub.publish("agent:event", json!({ "type": "done", "sessionId": "s1" }), false);
        assert!(hub.replay(&ids).is_empty());
    }

    #[test]
    fn a_replay_taken_is_not_changed_by_the_deltas_after_it() {
        let hub = Hub::new();
        let ids: Vec<Arc<str>> = vec!["s1".into()];
        hub.publish("agent:event", json!({ "type": "text", "sessionId": "s1", "delta": "Hel" }), false);
        let before = {
            let s = hub.lock();
            s.turns["s1"].events.clone()
        };
        hub.publish("agent:event", json!({ "type": "text", "sessionId": "s1", "delta": "lo" }), false);
        assert_eq!(before[0]["delta"], "Hel", "the copy a replay holds keeps its text");
        let (_, _, frame) = hub.replay(&ids).pop().unwrap();
        let v: Value = serde_json::from_str(&frame).unwrap();
        assert_eq!(v["payload"]["events"], json!([{ "type": "text", "sessionId": "s1", "delta": "Hello" }]));
        assert_eq!(frame.find("\"channel\""), Some(1), "the channel is the first key");
    }

    #[test]
    fn status_names_each_running_turn_by_its_first_event() {
        let hub = Hub::new();
        for e in [
            json!({ "type": "text", "sessionId": "s1", "delta": "a" }),
            json!({ "type": "text", "sessionId": "s1", "delta": "b" }),
            json!({ "type": "tool_call", "sessionId": "s2", "call": { "id": "c" } }),
            json!({ "type": "tool_approval_required", "sessionId": "s2", "call": { "id": "c" } }),
            json!({ "type": "text", "sessionId": "s3", "delta": "shown" }),
        ] {
            hub.publish("agent:event", e, false);
        }
        let mut got: Vec<String> = hub.status(&|id| id == "s3").iter().map(|t| t.to_string()).collect();
        got.sort();
        assert_eq!(got.len(), 2, "{got:?}");
        assert!(got[0].contains(r#""delta":"a""#) && got[1].contains("tool_call"));
    }

    #[test]
    fn a_long_turns_replay_drops_its_oldest_events() {
        let hub = Hub::new();
        let big = "x".repeat(1024 * 1024);
        for i in 0..6 {
            hub.publish(
                "agent:event",
                json!({ "type": "tool_result", "sessionId": "s1", "result": { "toolCallId": i.to_string(), "output": big } }),
                false,
            );
        }
        let (_, _, frame) = hub.replay(&["s1".into()]).pop().unwrap();
        let v: Value = serde_json::from_str(&frame).unwrap();
        assert_eq!(v["payload"]["truncated"], true);
        let kept = v["payload"]["events"].as_array().unwrap();
        assert_eq!(kept.len(), v["payload"]["at"].as_array().unwrap().len());
        assert!(kept.len() < 6 && kept.last().unwrap()["result"]["toolCallId"] == "5");
    }
}
