//! One Nekko turn over an ACP session: send the user's message as
//! `session/prompt`, map the updates until its response, answer what the app
//! asks of Nekko meanwhile, and handle Stop and Steer.
//!
//! - **Stop** sends `session/cancel` and answers any permission request still
//!   waiting with `cancelled`, as ACP requires. The app then ends the prompt
//!   with `stopReason: cancelled` and stays up for the next message. Only if no
//!   answer comes within the grace period is the process tree killed (the next
//!   message then starts it again and resumes its session where it can).
//! - **Steer**: ACP has no queue for a message sent mid-turn, so a steering
//!   message cancels the turn, waits for it to end, and is then sent as the
//!   next prompt, all inside the same Nekko turn.
//! - **What the app asks of Nekko** (`session/request_permission`, `fs/*`,
//!   `terminal/*`) goes to the [`Host`], each request in a task of its own so
//!   a permission waiting on a person never holds up the stream, Stop, or an
//!   `fs` read the app made meanwhile.

use crate::agent::{Agent, cancelled_outcome, decline};
use crate::map::{Mapped, Mapper, Outcome, TurnEnd, USER_STOPPED};
use crate::wire::{Inbound, RpcError, code};
use nekko_loop::{Cancel, Steering};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc;
use tokio::task::AbortHandle;
use tokio::time::Instant;

/// How often a running turn looks for steering messages and overdue cancels.
const TICK: Duration = Duration::from_millis(100);

pub type HostFuture = Pin<Box<dyn Future<Output = Result<Value, RpcError>> + Send>>;

/// What Nekko does when the app asks it something.
///
/// `method` is `session/request_permission`, `fs/read_text_file`,
/// `fs/write_text_file` or one of `terminal/create`, `terminal/output`,
/// `terminal/wait_for_exit`, `terminal/kill`, `terminal/release`. A permission
/// request's params also carry `_nekkoCall`: the call as Nekko's `ToolCall`,
/// so the approval it raises names the same call the transcript shows. The
/// future must be safe to drop: Stop drops a permission request still waiting.
pub trait Host: Send + Sync + 'static {
    fn call(&self, method: &str, params: Value) -> HostFuture;
}

pub struct TurnInput<'a> {
    /// The user's message as ACP content blocks ([`prompt_blocks`]).
    pub prompt: Vec<Value>,
    pub cancel: &'a Cancel,
    pub steering: &'a Steering,
    /// How long `session/cancel` may go unanswered before the tree is killed.
    pub cancel_grace: Duration,
}

/// How the turn ended, for the session that ran it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TurnExit {
    Completed,
    /// The user's Stop was honoured; the process is still up.
    Stopped,
    /// The app ended the turn with an error; the process is still up.
    Failed,
    /// The process is gone or was killed: start it again.
    Dead,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum StopKind {
    User,
    Steer,
}

struct Stop {
    kind: StopKind,
    deadline: Instant,
}

/// A request the app made that is being answered.
struct Pending {
    abort: AbortHandle,
    id: Value,
    /// For a permission request: the call it is about and the options offered.
    permission: Option<(String, Vec<Value>)>,
}

fn take_steering(steering: &Steering) -> Vec<Value> {
    std::mem::take(&mut *steering.lock().unwrap_or_else(|e| e.into_inner()))
}

/// Steering messages back where Nekko queues what a turn left (the turn's end).
fn give_back(steering: &Steering, mut messages: Vec<Value>) {
    if messages.is_empty() {
        return;
    }
    let mut s = steering.lock().unwrap_or_else(|e| e.into_inner());
    messages.append(&mut s);
    *s = messages;
}

/// A user message's ACP content blocks: its text, and its images as base64
/// blocks (`data:` URLs only, and only when the app takes images).
pub fn prompt_blocks(message: &Value, images: bool) -> Vec<Value> {
    let mut blocks = Vec::new();
    let text = match message.get("content") {
        Some(Value::String(s)) => s.clone(),
        Some(v) if !v.is_null() => v.to_string(),
        _ => String::new(),
    };
    if !text.is_empty() {
        blocks.push(json!({ "type": "text", "text": text }));
    }
    if images {
        for url in message.get("images").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
            let Some(rest) = url.strip_prefix("data:") else { continue };
            let Some((meta, data)) = rest.split_once(',') else { continue };
            let Some(mime) = meta.strip_suffix(";base64") else { continue };
            blocks.push(json!({ "type": "image", "data": data, "mimeType": mime }));
        }
    }
    if blocks.is_empty() {
        blocks.push(json!({ "type": "text", "text": "" }));
    }
    blocks
}

/// Several steering messages sent as one: their text joined.
fn steer_blocks(messages: &[Value], images: bool) -> Vec<Value> {
    if let [one] = messages {
        return prompt_blocks(one, images);
    }
    let text: Vec<String> = messages
        .iter()
        .map(|m| match m.get("content") {
            Some(Value::String(s)) => s.clone(),
            Some(v) if !v.is_null() => v.to_string(),
            _ => String::new(),
        })
        .collect();
    vec![json!({ "type": "text", "text": text.join("\n\n") })]
}

/// Whether the option chosen in a permission outcome was a refusal.
fn refused(outcome: &Value, options: &[Value]) -> bool {
    let chosen = outcome.pointer("/outcome/optionId").and_then(Value::as_str);
    match chosen {
        Some(id) => options
            .iter()
            .find(|o| o.get("optionId").and_then(Value::as_str) == Some(id))
            .and_then(|o| o.get("kind").and_then(Value::as_str))
            .is_some_and(|k| k.starts_with("reject")),
        None => true,
    }
}

/// Drive one Nekko turn to its end. Every mapped item goes to `emit` in order.
pub async fn run_turn(
    agent: &mut Agent,
    mapper: &mut Mapper,
    input: TurnInput<'_>,
    host: Arc<dyn Host>,
    emit: &mut (dyn FnMut(Mapped) + Send),
) -> TurnExit {
    let session = agent.session_id.clone();
    let app = agent.app.clone();
    let images = agent.takes_images();
    agent.drain_idle();

    let mut prompt_id =
        match agent.conn().request("session/prompt", json!({ "sessionId": session, "prompt": input.prompt })) {
            Ok(id) => id,
            Err(_) => {
                let why = agent.diagnostics();
                mapper.fail(&why).into_iter().for_each(&mut *emit);
                return TurnExit::Dead;
            }
        };

    let (done_tx, mut done_rx) = mpsc::unbounded_channel::<(String, Result<Value, RpcError>)>();
    let mut pending: HashMap<String, Pending> = HashMap::new();
    let mut stop: Option<Stop> = None;
    let mut steer: Vec<Value> = Vec::new();
    let mut tick = tokio::time::interval(TICK);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    // Answer every permission request still waiting as ACP asks on cancel:
    // its task is dropped (which withdraws the approval) and the app told `cancelled`.
    fn cancel_permissions(agent: &mut Agent, pending: &mut HashMap<String, Pending>) {
        let keys: Vec<String> =
            pending.iter().filter(|(_, p)| p.permission.is_some()).map(|(k, _)| k.clone()).collect();
        for k in keys {
            if let Some(p) = pending.remove(&k) {
                p.abort.abort();
                agent.conn().respond(&p.id, Ok(cancelled_outcome()));
            }
        }
    }

    macro_rules! begin_stop {
        ($kind:expr) => {{
            let kind = $kind;
            match stop.as_mut() {
                // Already cancelling: a Stop upgrades a Steer, nothing is resent.
                Some(s) => {
                    if kind == StopKind::User {
                        s.kind = StopKind::User;
                    }
                }
                None => {
                    stop = Some(Stop { kind, deadline: Instant::now() + input.cancel_grace });
                    if agent.conn().notify("session/cancel", json!({ "sessionId": session })).is_err() {
                        // Nothing can hear it: the deadline kills it.
                        if let Some(s) = stop.as_mut() {
                            s.deadline = Instant::now();
                        }
                    }
                    cancel_permissions(agent, &mut pending);
                }
            }
        }};
    }

    let exit = 'turn: loop {
        let stopping_for_user = stop.as_ref().is_some_and(|s| s.kind == StopKind::User);
        enum Next {
            Cancel,
            Inbound(Option<Inbound>),
            Done(Option<(String, Result<Value, RpcError>)>),
            Tick,
        }
        let next = tokio::select! {
            biased;
            _ = input.cancel.cancelled(), if !stopping_for_user => Next::Cancel,
            done = done_rx.recv() => Next::Done(done),
            item = agent.conn().recv() => Next::Inbound(item),
            _ = tick.tick() => Next::Tick,
        };
        match next {
            Next::Cancel => begin_stop!(StopKind::User),
            Next::Tick => {
                if stop.is_none() {
                    let more = take_steering(input.steering);
                    if !more.is_empty() {
                        steer.extend(more);
                        begin_stop!(StopKind::Steer);
                    }
                }
                if stop.as_ref().is_some_and(|s| Instant::now() >= s.deadline) {
                    // No answer to the cancel: end the tree (the fallback).
                    let kind = stop.take().map_or(StopKind::User, |s| s.kind);
                    agent.kill();
                    mapper.flush(true, kind == StopKind::User).into_iter().for_each(&mut *emit);
                    if kind == StopKind::User {
                        mapper.fail(USER_STOPPED).into_iter().for_each(&mut *emit);
                    } else {
                        give_back(input.steering, std::mem::take(&mut steer));
                        eprintln!(
                            "nekkod: {app} did not stop for a new message, so it was ended. {}",
                            agent.diagnostics()
                        );
                        mapper.interrupted_by_message().into_iter().for_each(&mut *emit);
                    }
                    break 'turn TurnExit::Dead;
                }
            }
            Next::Done(Some((key, result))) => {
                // A request answered after Stop was already answered `cancelled` is gone from the map.
                let Some(p) = pending.remove(&key) else { continue };
                if let (Some((call_id, options)), Ok(outcome)) = (&p.permission, &result)
                    && refused(outcome, options)
                {
                    mapper.mark_denied(call_id);
                }
                agent.conn().respond(&p.id, result);
            }
            Next::Done(None) => {}
            Next::Inbound(None) => {
                // The process is gone.
                let user = stopping_for_user || input.cancel.is_cancelled();
                mapper.flush(true, true).into_iter().for_each(&mut *emit);
                give_back(input.steering, std::mem::take(&mut steer));
                let why = if user { USER_STOPPED.to_string() } else { agent.exit_diagnostics().await };
                mapper.fail(&why).into_iter().for_each(&mut *emit);
                break 'turn TurnExit::Dead;
            }
            Next::Inbound(Some(Inbound::Notification { method, params })) => {
                if method == "session/update" && params.get("sessionId").and_then(Value::as_str) == Some(&session) {
                    for item in mapper.update(params.get("update").unwrap_or(&Value::Null)) {
                        emit(item);
                    }
                }
            }
            Next::Inbound(Some(Inbound::Request { id, method, mut params })) => {
                let known = method == "session/request_permission"
                    || method.starts_with("fs/")
                    || method.starts_with("terminal/");
                if !known {
                    agent.conn().respond(&id, Err(decline(&method)));
                    continue;
                }
                if params.get("sessionId").and_then(Value::as_str).is_some_and(|s| s != session) {
                    agent.conn().respond(&id, Err(RpcError::invalid_params("Not this chat's session.")));
                    continue;
                }
                let mut permission = None;
                if method == "session/request_permission" {
                    if stop.is_some() {
                        agent.conn().respond(&id, Ok(cancelled_outcome()));
                        continue;
                    }
                    let tool_call = params.get("toolCall").cloned().unwrap_or(Value::Null);
                    for item in mapper.note_call(&tool_call) {
                        emit(item);
                    }
                    let call_id = tool_call.get("toolCallId").and_then(Value::as_str).unwrap_or_default().to_string();
                    if let Some(call) = mapper.nekko_call(&call_id) {
                        params["_nekkoCall"] = call;
                    }
                    let options = params.get("options").and_then(Value::as_array).cloned().unwrap_or_default();
                    permission = Some((call_id, options));
                }
                let key = id.to_string();
                let fut = host.call(&method, params);
                let tx = done_tx.clone();
                let k = key.clone();
                let task = tokio::spawn(async move {
                    let result = fut.await;
                    let _ = tx.send((k, result));
                });
                pending.insert(key, Pending { abort: task.abort_handle(), id, permission });
            }
            Next::Inbound(Some(Inbound::Response { id, result })) if id == prompt_id => {
                let end = match result {
                    Ok(r) => TurnEnd::from_response(&r, &app),
                    Err(e) if e.code == code::AUTH_REQUIRED => TurnEnd {
                        outcome: Outcome::Failed(format!(
                            "{app} needs you to sign in. Open it in a terminal, sign in there, then send your message again."
                        )),
                        usage: None,
                    },
                    Err(e) => TurnEnd { outcome: Outcome::Failed(format!("{app}: {}", e.message)), usage: None },
                };
                let kind = stop.take().map(|s| s.kind);
                // Whatever the app still waits on is moot now.
                for (_, p) in pending.drain() {
                    p.abort.abort();
                    agent.conn().respond(&p.id, Ok(cancelled_outcome()));
                }
                let user_stop = kind == Some(StopKind::User) || input.cancel.is_cancelled();
                let failed = matches!(end.outcome, Outcome::Failed(_));
                if !user_stop && !failed {
                    steer.extend(take_steering(input.steering));
                }
                if user_stop || failed || steer.is_empty() {
                    give_back(input.steering, std::mem::take(&mut steer));
                    let mut end = end;
                    if kind == Some(StopKind::Steer) && end.outcome == Outcome::Interrupted {
                        // Steering that found nothing to send ends like any reply.
                        end.outcome = Outcome::Completed;
                    }
                    mapper.finish(&end).into_iter().for_each(&mut *emit);
                    break 'turn match end.outcome {
                        Outcome::Completed => TurnExit::Completed,
                        Outcome::Interrupted => TurnExit::Stopped,
                        Outcome::Failed(_) => TurnExit::Failed,
                    };
                }
                // Keep the tokens of the part that ran, then fold the steering in.
                mapper.flush(end.outcome == Outcome::Interrupted, false).into_iter().for_each(&mut *emit);
                if let Some(u) = &end.usage {
                    emit(mapper.event("usage", u.clone()));
                }
                let messages = std::mem::take(&mut steer);
                let blocks = steer_blocks(&messages, images);
                for m in messages {
                    let id = m.get("id").cloned().unwrap_or(Value::Null);
                    emit(Mapped::Message(m));
                    emit(mapper.event("steered", json!({ "messageId": id })));
                }
                match agent.conn().request("session/prompt", json!({ "sessionId": session, "prompt": blocks })) {
                    Ok(id) => prompt_id = id,
                    Err(_) => {
                        let why = agent.diagnostics();
                        mapper.fail(&why).into_iter().for_each(&mut *emit);
                        break 'turn TurnExit::Dead;
                    }
                }
            }
            // The answer to something else (a mode change): nothing waits on it.
            Next::Inbound(Some(Inbound::Response { .. })) => {}
        }
    };
    for (_, p) in pending.drain() {
        p.abort.abort();
    }
    exit
}
