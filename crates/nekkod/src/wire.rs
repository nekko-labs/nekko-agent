//! The loopback wire.
//!
//! - `POST /api/{channel}` with `{ "args": [...] }`: the Local Web UI's request
//!   shape, for the CLI and anything else that speaks it.
//! - `GET /api/events`: every event as a `{ channel, payload }` text frame
//!   (`?only=<channel>` for one channel, `?sessions=a,b` for those chats'
//!   agent event stream only).
//! - `GET /api/ws`: the desktop UI's socket. Requests are
//!   `{ id, channel, args }`, replies `{ id, result }` or `{ id, error }`, and
//!   events arrive on the same socket without an `id`. One socket, no per-call
//!   HTTP, and no CORS: the renderer's CSP already allows `ws:`. A
//!   `daemon:subscribe` request narrows its agent events to the chats a
//!   window shows (see `Subscription`), and `daemon:ping` is the UI's
//!   heartbeat, answered by the socket itself so a slow call never delays it.
//! - `GET /api/term/{id}`: one terminal's raw byte stream (see `term_socket`).
//!
//! Every route but `/health` needs the bearer token, from the `Authorization`
//! header or (sockets cannot set headers from a page) a `token` query
//! parameter. A request carrying an `Origin` must come from an allowed one.

use crate::hub::Scope;
use crate::routes::{Ctx, route_as};
use axum::Router;
use axum::body::to_bytes;
use axum::extract::ws::{CloseFrame, Message, Utf8Bytes, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Query, Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use futures_util::{SinkExt, StreamExt};
use nekko_term::StreamMsg;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

/// The socket's own request: which chats' agent events it takes (`Subscription`).
pub const SUBSCRIBE: &str = "daemon:subscribe";
/// The socket's heartbeat: answered `true` at once, without the router.
pub const PING: &str = "daemon:ping";
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::mpsc;

#[derive(Clone)]
pub struct App {
    pub ctx: Ctx,
    pub token: Arc<str>,
    pub origins: Arc<Vec<String>>,
}

pub fn router(app: App) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/api/events", get(events))
        .route("/api/ws", get(rpc))
        .route("/api/term/{id}", get(term))
        .route("/api/{channel}", post(call))
        .route("/harness/tool", post(harness_tool))
        .with_state(app)
}

/// Constant-time comparison, so a wrong token leaks nothing by timing.
pub fn token_eq(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn check(app: &App, headers: &HeaderMap, query: &HashMap<String, String>) -> Result<(), StatusCode> {
    if let Some(origin) = headers.get(header::ORIGIN) {
        let origin = origin.to_str().unwrap_or("");
        if !app.origins.iter().any(|o| o == origin) {
            return Err(StatusCode::FORBIDDEN);
        }
    }
    // A DNS-rebound page reaches us under its own host name; refuse it.
    if let Some(host) = headers.get(header::HOST).and_then(|h| h.to_str().ok()) {
        let name = host.rsplit_once(':').map(|(h, _)| h).unwrap_or(host);
        if !matches!(name, "127.0.0.1" | "localhost" | "[::1]") {
            return Err(StatusCode::FORBIDDEN);
        }
    }
    let bearer = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .or(query.get("token").map(String::as_str));
    match bearer {
        Some(t) if token_eq(t.trim(), &app.token) => Ok(()),
        _ => Err(StatusCode::UNAUTHORIZED),
    }
}

/// The tool bridge's caller (`nekko-agent mcp --bridge`, harness.rs):
/// loopback only, no browser origin, the chat's bridge token, and a JSON body.
/// The token is the chat's alone, never the daemon's: it is written into the
/// chat's MCP config, so it may only ever reach that chat. `Err` is the
/// response to send instead.
async fn bridge_call(headers: &HeaderMap, request: Request) -> Result<(String, Value), Response> {
    let refuse = |code: StatusCode| (code, axum::Json(json!({ "error": "unauthorized" }))).into_response();
    if headers.contains_key(header::ORIGIN) {
        return Err(refuse(StatusCode::FORBIDDEN));
    }
    if let Some(host) = headers.get(header::HOST).and_then(|h| h.to_str().ok()) {
        let name = host.rsplit_once(':').map(|(h, _)| h).unwrap_or(host);
        if !matches!(name, "127.0.0.1" | "localhost" | "[::1]") {
            return Err(refuse(StatusCode::FORBIDDEN));
        }
    }
    let Some(token) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(|t| t.trim().to_string())
    else {
        return Err(refuse(StatusCode::UNAUTHORIZED));
    };
    let Ok(body) = to_bytes(request.into_body(), CALL_BODY_LIMIT).await else {
        return Err((StatusCode::PAYLOAD_TOO_LARGE, axum::Json(json!({ "error": "body too large" }))).into_response());
    };
    let Ok(value) = serde_json::from_slice::<Value>(&body) else {
        return Err((StatusCode::BAD_REQUEST, axum::Json(json!({ "error": "body is not JSON" }))).into_response());
    };
    Ok((token, value))
}

/// `POST /harness/tool`: a Nekko tool (`agent_watch`, naming, pictures)
/// Claude Code called through the chat's bridge.
async fn harness_tool(State(app): State<App>, headers: HeaderMap, request: Request) -> Response {
    let (token, call) = match bridge_call(&headers, request).await {
        Ok(v) => v,
        Err(r) => return r,
    };
    match app.ctx.turns.claude_code_tool(&token, &call).await {
        Some(answer) => axum::Json(answer).into_response(),
        None => (StatusCode::UNAUTHORIZED, axum::Json(json!({ "error": "unauthorized" }))).into_response(),
    }
}

async fn health() -> impl IntoResponse {
    axum::Json(json!({ "ok": true, "app": "nekkod", "version": env!("CARGO_PKG_VERSION") }))
}

// An inline image expands to base64 in a transcript. The full transcript is
// needed to save checkpoints, even if the model later uses a smaller window.
// Other calls match the Local Web UI's public limit (apps/local-web-ui, 25 MB): it
// forwards every channel here, image attachments included.
const CALL_BODY_LIMIT: usize = 25 * 1024 * 1024;
const TURN_BODY_LIMIT: usize = 64 * 1024 * 1024;

/// `chat:turn` carries the user's attached images in its send options.
fn body_limit(channel: &str) -> usize {
    if channel == "chat:turn" { TURN_BODY_LIMIT } else { CALL_BODY_LIMIT }
}

#[derive(Deserialize)]
struct CallBody {
    #[serde(default)]
    args: Vec<Value>,
}

async fn call(
    State(app): State<App>,
    Path(channel): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
    request: Request,
) -> Response {
    if let Err(code) = check(&app, &headers, &query) {
        return (code, axum::Json(json!({ "error": "unauthorized" }))).into_response();
    }
    let body = match to_bytes(request.into_body(), body_limit(&channel)).await {
        Ok(body) => body,
        Err(_) => {
            return (StatusCode::PAYLOAD_TOO_LARGE, axum::Json(json!({ "error": "body too large" }))).into_response();
        }
    };
    let args = if body.is_empty() {
        Vec::new()
    } else {
        match serde_json::from_slice::<CallBody>(&body) {
            Ok(b) => b.args,
            Err(_) => {
                return (StatusCode::BAD_REQUEST, axum::Json(json!({ "error": "body is not JSON" }))).into_response();
            }
        }
    };
    let caller = match web_caller(&app.ctx, &headers, &query) {
        Ok(c) => c,
        Err(e) => return (StatusCode::BAD_REQUEST, axum::Json(json!({ "error": e }))).into_response(),
    };
    match route_from(&app.ctx, crate::security::Surface::Web, &caller, &channel, args).await {
        Ok(v) if matches!(channel.as_str(), "session:getComposerDraft" | "session:setComposerDraft") => {
            ([(axum::http::header::CACHE_CONTROL, "no-store")], axum::Json(v)).into_response()
        }
        Ok(v) => axum::Json(v).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, axum::Json(error_body(&e))).into_response(),
    }
}

/// An error reply's body: the message, plus the stable `code` when the route
/// named one (a chat store failure, see `ChatError::route_text`). Other errors
/// carry no `code`, so their replies are unchanged.
fn error_body(route_error: &str) -> Value {
    match route_error.rsplit_once(nekko_plugins::chat_store::CODE_SEPARATOR) {
        Some((message, code)) => json!({ "error": message, "code": code }),
        None => json!({ "error": route_error }),
    }
}

/// The header (or, on a socket, the query parameter `caller`) with which
/// `nekko-agent` says it is the CLI, and so binds itself to one profile.
pub const CALLER_HEADER: &str = "x-nekko-caller";
/// The profile the CLI names (`--profile <name|id>`; query `profile`).
pub const PROFILE_HEADER: &str = "x-nekko-profile";

/// Who calls `POST /api/{channel}` or `/api/events` with the daemon's token:
/// the Local Web UI, or the CLI, which names itself and is bound to the
/// profile it names (by id or name), else the active one.
fn web_caller(
    ctx: &Ctx,
    headers: &HeaderMap,
    query: &HashMap<String, String>,
) -> Result<crate::routes::Caller, String> {
    let read = |header: &str, param: &str| {
        headers.get(header).and_then(|v| v.to_str().ok()).map(str::to_string).or_else(|| query.get(param).cloned())
    };
    if read(CALLER_HEADER, "caller").as_deref() != Some("cli") {
        return Ok(crate::routes::Caller::LocalWebUi);
    }
    let profile = match read(PROFILE_HEADER, "profile").filter(|p| !p.trim().is_empty()) {
        None => ctx.profiles.active(),
        Some(named) => ctx.profiles.find(&named).ok_or_else(|| format!("No profile named \"{}\".", named.trim()))?,
    };
    Ok(crate::routes::Caller::Cli { profile })
}

/// A call from the desktop window, the Local Web UI or the CLI: the step-up
/// check first (security.rs), then Settings → Security's own channels, which
/// only the window and the Local Web UI reach, or the router.
async fn route_from(
    ctx: &Ctx,
    surface: crate::security::Surface,
    caller: &crate::routes::Caller,
    channel: &str,
    args: Vec<Value>,
) -> Result<Value, String> {
    if caller.profile().is_some() && crate::security::CHANNELS.contains(&channel) {
        return Err(format!("{channel} is only available in the app."));
    }
    if crate::computers::CHANNELS.contains(&channel) {
        // The window only: the paths an agent can reach never see another computer.
        if !matches!(surface, crate::security::Surface::Desktop) {
            return Err(format!("{channel} is only available in the desktop app."));
        }
        return crate::computers::route_profiles(&ctx.profiles, channel, &args).await;
    }
    let desktop = matches!(surface, crate::security::Surface::Desktop);
    let args = if desktop && crate::computers::any_of(&ctx.profiles) {
        match crate::federation::route(channel, &args) {
            crate::federation::Route::Local => args,
            crate::federation::Route::Remote(computer, args) => {
                // On the profile whose computer it is.
                return crate::computers::holding(&ctx.profiles, &computer).forward(&computer, channel, args).await;
            }
            crate::federation::Route::Refused(why) => return Err(why),
        }
    } else {
        args
    };
    if crate::security::CHANNELS.contains(&channel) {
        let (security, ch) = (ctx.security.clone(), channel.to_string());
        // security.json is a file: off the async workers.
        return tokio::task::spawn_blocking(move || {
            security.guard(surface, &ch)?;
            security.route(surface, &ch, &args)
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    if crate::security::action_of(channel).is_some() {
        let (security, ch) = (ctx.security.clone(), channel.to_string());
        tokio::task::spawn_blocking(move || security.guard(surface, &ch)).await.map_err(|e| e.to_string())??;
    }
    let out = route_as(ctx, caller, channel, args).await?;
    Ok(if desktop { crate::computers::merged_profiles(&ctx.profiles, channel, out) } else { out })
}

async fn events(
    State(app): State<App>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    if let Err(code) = check(&app, &headers, &query) {
        return code.into_response();
    }
    // `?only=<channel>` narrows the stream to one channel. Frames always
    // start with the channel key (see `Hub`).
    let only = query.get("only").map(|c| format!("{{\"channel\":\"{c}\""));
    // `?sessions=a,b` takes the stream of those chats only (summary events of
    // every chat still come); `?sessions=` (empty) takes no chat's stream.
    let mut subs = query.get("sessions").map_or_else(Subscription::default, |list| Subscription::of(list));
    // The CLI's socket takes its own profile's chats' agent events only
    // (routes/callers.rs), and none of the running turns' replays.
    let bound = match web_caller(&app.ctx, &headers, &query) {
        Ok(caller) => caller.profile().map(str::to_string),
        Err(_) => return StatusCode::BAD_REQUEST.into_response(),
    };
    ws.on_upgrade(move |socket| async move {
        let (mut sink, mut stream) = socket.split();
        let mut rx = app.ctx.hub.subscribe();
        let mut seen = HashMap::new();
        if bound.is_none() && !send_opening(&mut sink, &mut subs, &app.ctx.hub).await {
            return;
        }
        loop {
            tokio::select! {
                ev = rx.recv() => match ev {
                    Ok(ev) => {
                        if only.as_ref().is_some_and(|p| !ev.text.starts_with(p.as_str())) { continue }
                        if !subs.wants(&ev) { continue }
                        if let Some(p) = &bound
                            && !crate::routes::callers::event_reaches(&app.ctx.profiles, p, &ev, &mut seen)
                        {
                            continue
                        }
                        if !send_text(&mut sink, ev.text.clone()).await { break }
                    }
                    Err(RecvError::Lagged(_)) => {
                        let lagged = json!({ "channel": "daemon:lagged", "payload": null }).to_string();
                        if !send_text(&mut sink, lagged.into()).await { break }
                        // What it missed of the turns still running, right after the notice
                        // (#2269); a socket asking for one channel only has no turns to show.
                        let mut failed = false;
                        let frames = if only.is_some() || bound.is_some() { Vec::new() } else { subs.after_lag(&app.ctx.hub) };
                        for frame in frames {
                            if !send_text(&mut sink, frame).await { failed = true; break }
                        }
                        if failed { break }
                    }
                    Err(RecvError::Closed) => break,
                },
                msg = stream.next() => match msg {
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    // The one request this read-only socket takes: `daemon:subscribe`
                    // (the Local Web UI's page narrows its stream this way).
                    Some(Ok(Message::Text(text))) => {
                        let Ok(req) = serde_json::from_str::<Value>(text.as_str()) else { continue };
                        if req.get("channel").and_then(Value::as_str) != Some(SUBSCRIBE) { continue }
                        let args = req.get("args").and_then(Value::as_array).cloned().unwrap_or_default();
                        let Some((ids, all)) = subscribe_request(&args) else { continue };
                        subs.set(ids, all);
                        let mut gone = false;
                        let replays = if bound.is_some() { Vec::new() } else { subs.replays(&app.ctx.hub) };
                        for frame in replays {
                            if !send_text(&mut sink, frame).await { gone = true; break }
                        }
                        if gone { break }
                    }
                    _ => {}
                },
            }
        }
    })
}

async fn rpc(
    State(app): State<App>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    if let Err(code) = check(&app, &headers, &query) {
        return code.into_response();
    }
    let term_data = query.get("termData").is_some_and(|v| v == "1");
    let subs = query.get("sessions").map_or_else(Subscription::default, |list| Subscription::of(list));
    ws.on_upgrade(move |socket| rpc_socket(socket, app, term_data, subs))
}

/// How long one frame may take to reach a client before its socket is
/// dropped (the client reconnects and resyncs). Every event the hub keeps and
/// every reply queued for the socket waits on this send, so a client that
/// stopped reading (a frozen window, a dead connection the OS has not
/// noticed) used to hold all of it, screenshots included, without limit.
const SEND_LIMIT: std::time::Duration = std::time::Duration::from_secs(30);

/// Send one text frame within [`SEND_LIMIT`]; false when the socket is gone or too slow.
async fn send_text<S>(sink: &mut S, text: Utf8Bytes) -> bool
where
    S: futures_util::Sink<Message> + Unpin,
{
    matches!(tokio::time::timeout(SEND_LIMIT, sink.send(Message::Text(text))).await, Ok(Ok(())))
}

/// What a socket narrowed at connect (`?sessions=`) is sent first: the running
/// turns of the chats it leaves out, as their first event and the wait they
/// are in (so a window that connects mid-turn still marks them running), and
/// the replays of the chats it named. Sent after the socket subscribed to the
/// hub, so nothing falls between them. False once the socket is gone.
async fn send_opening<S>(sink: &mut S, subs: &mut Subscription, hub: &crate::hub::Hub) -> bool
where
    S: futures_util::Sink<Message> + Unpin,
{
    let mut frames: Vec<Utf8Bytes> = subs.status(hub);
    frames.extend(subs.replays(hub));
    for frame in frames {
        if !send_text(sink, frame).await {
            return false;
        }
    }
    true
}

/// Which chats' agent event stream a socket takes.
///
/// Every chat's by default, as before. Once narrowed (`daemon:subscribe` on
/// `/api/ws`, `?sessions=` on `/api/events`) the socket still gets every
/// global event and every chat's summary events (see `hub.rs`), and the
/// stream events of the chats it named only.
#[derive(Default)]
struct Subscription {
    /// `None`: every chat.
    ids: Option<HashSet<Arc<str>>>,
    /// Live events at or below this sequence number were in a replay.
    skip: HashMap<Arc<str>, u64>,
    /// Chats just added, whose running turn this socket has not been sent yet.
    added: Vec<Arc<str>>,
}

impl Subscription {
    fn of(list: &str) -> Self {
        let mut s = Self { ids: Some(HashSet::new()), ..Self::default() };
        s.set(list.split(',').map(str::trim).filter(|id| !id.is_empty()).map(Arc::from).collect(), false);
        s
    }

    /// Narrow to `ids`, or widen back to every chat (`all`).
    fn set(&mut self, ids: Vec<Arc<str>>, all: bool) {
        if all {
            self.ids = None;
            self.added.clear();
            return;
        }
        let before = self.ids.take().unwrap_or_default();
        self.added = ids.iter().filter(|id| !before.contains(*id)).cloned().collect();
        self.skip.retain(|id, _| ids.contains(id));
        self.ids = Some(ids.into_iter().collect());
    }

    /// `agent:replay` frames for the chats just added, noting what they cover.
    fn replays(&mut self, hub: &crate::hub::Hub) -> Vec<Utf8Bytes> {
        let added = std::mem::take(&mut self.added);
        hub.replay(&added)
            .into_iter()
            .map(|(id, seq, frame)| {
                self.skip.insert(id, seq);
                Utf8Bytes::from(frame)
            })
            .collect()
    }

    /// After `daemon:lagged` (#2269): the socket fell behind and the hub
    /// dropped frames it never read, so a running turn on screen may be
    /// missing text or tool calls. Every chat it shows (all of them, when not
    /// narrowed) is sent its running turn again from the start, and the live
    /// events already in that replay are skipped, as for a chat just added.
    /// Turns that ended in the gap have nothing to replay; the client asks
    /// `chat:running` for those. A narrowed socket also gets the running turns
    /// of the chats it does not show, as when it connected.
    fn after_lag(&mut self, hub: &crate::hub::Hub) -> Vec<Utf8Bytes> {
        self.added = match &self.ids {
            Some(ids) => ids.iter().cloned().collect(),
            None => hub.running(),
        };
        let mut frames = self.status(hub);
        frames.extend(self.replays(hub));
        frames
    }

    /// For a socket narrowed at connect: the running turns of the chats it
    /// does not show (see `send_opening`).
    fn status(&self, hub: &crate::hub::Hub) -> Vec<Utf8Bytes> {
        let Some(ids) = &self.ids else { return Vec::new() };
        hub.status(&|id| ids.contains(id))
    }

    fn wants(&mut self, ev: &crate::hub::Event) -> bool {
        let Scope::Session { id, seq, summary } = &ev.scope else { return true };
        let Some(ids) = &self.ids else { return true };
        if !ids.contains(id) {
            return *summary;
        }
        match self.skip.get(id) {
            Some(upto) if seq <= upto => false,
            Some(_) => {
                self.skip.remove(id);
                true
            }
            None => true,
        }
    }
}

/// `daemon:subscribe`: `[ids]` narrows the socket to those chats' streams,
/// `[null]` or `["all"]` widens it back. Answered by the socket itself.
fn subscribe_request(args: &[Value]) -> Option<(Vec<Arc<str>>, bool)> {
    match args.first() {
        None | Some(Value::Null) => Some((Vec::new(), true)),
        Some(Value::String(s)) if s == "all" => Some((Vec::new(), true)),
        Some(Value::Array(ids)) => Some((ids.iter().filter_map(Value::as_str).map(Arc::from).collect(), false)),
        _ => None,
    }
}

/// The most reply bytes one socket may have queued for its writer. A call's
/// reply (a whole chat, with its pictures) can be tens of megabytes, and the
/// writer is blocked for up to [`SEND_LIMIT`] on a client that stopped
/// reading; until it gives up every call that finishes queues another. A reply
/// that would go past this while others wait drops the socket, as a send past
/// [`SEND_LIMIT`] does (the client reconnects and asks again). A lone reply is
/// always queued, however large.
const MAX_QUEUED_BYTES: usize = 64 * 1024 * 1024;
/// Each queued reply also counts this much, so thousands of small ones are bounded too.
const REPLY_OVERHEAD: usize = 512;

/// A socket's queue of replies for its writer, bounded by [`MAX_QUEUED_BYTES`].
#[derive(Clone)]
struct Outbox {
    tx: mpsc::UnboundedSender<Out>,
    queued: Arc<std::sync::atomic::AtomicUsize>,
    /// Told when a reply did not fit: the socket is dropped.
    full: Arc<tokio::sync::Notify>,
}

impl Outbox {
    fn new() -> (Self, mpsc::UnboundedReceiver<Out>) {
        let (tx, rx) = mpsc::unbounded_channel();
        (Self { tx, queued: Arc::default(), full: Arc::default() }, rx)
    }

    /// Queue `out`; false (and the socket is told to go) when the writer is
    /// too far behind to take it.
    fn send(&self, out: Out) -> bool {
        use std::sync::atomic::Ordering::SeqCst;
        let weight = out.weight();
        let before = self.queued.fetch_add(weight, SeqCst);
        if before > 0 && before + weight > MAX_QUEUED_BYTES {
            self.queued.fetch_sub(weight, SeqCst);
            self.full.notify_one();
            return false;
        }
        self.tx.send(out).is_ok()
    }

    /// The writer took `out` off the queue.
    fn taken(&self, out: &Out) {
        self.queued.fetch_sub(out.weight(), std::sync::atomic::Ordering::SeqCst);
    }
}

enum Out {
    Reply(String),
    /// A `daemon:subscribe` request: applied by the writer, in order with the
    /// events, then answered.
    Subscribe(Value, Vec<Arc<str>>, bool),
}

impl Out {
    fn weight(&self) -> usize {
        match self {
            Out::Reply(text) => text.len() + REPLY_OVERHEAD,
            Out::Subscribe(..) => REPLY_OVERHEAD,
        }
    }
}

/// This computer's next event, or another computer's.
async fn next_event(
    local: &mut tokio::sync::broadcast::Receiver<crate::hub::Event>,
    remote: &mut tokio::sync::broadcast::Receiver<crate::hub::Event>,
) -> Result<crate::hub::Event, RecvError> {
    tokio::select! {
        ev = local.recv() => ev,
        ev = remote.recv() => ev,
    }
}

async fn rpc_socket(socket: WebSocket, app: App, term_data: bool, mut subs: Subscription) {
    let (mut sink, mut stream) = socket.split();
    let (out_tx, mut out_rx) = Outbox::new();
    let writer_box = out_tx.clone();
    let mut events = app.ctx.hub.subscribe();
    let mut remote = app.ctx.hub.subscribe_remote();
    let hub = app.ctx.hub.clone();
    let writer = tokio::spawn(async move {
        if !send_opening(&mut sink, &mut subs, &hub).await {
            return;
        }
        loop {
            tokio::select! {
                // Replies first: a caller waiting on a result beats a busy event stream.
                biased;
                reply = out_rx.recv() => match reply.inspect(|out| writer_box.taken(out)) {
                    Some(Out::Reply(text)) => if !send_text(&mut sink, text.into()).await { break },
                    Some(Out::Subscribe(id, ids, all)) => {
                        // Narrowing a socket that took every chat: the turns it
                        // leaves out are named once (as when connecting
                        // narrowed), since one that started before this window
                        // connected would otherwise only show at its end.
                        let widened = subs.ids.is_none();
                        subs.set(ids, all);
                        let status = if widened { subs.status(&hub) } else { Vec::new() };
                        let mut failed = false;
                        for frame in status.into_iter().chain(subs.replays(&hub)) {
                            if !send_text(&mut sink, frame).await { failed = true; break }
                        }
                        let reply = json!({ "id": id, "result": true }).to_string();
                        if failed || !send_text(&mut sink, reply.into()).await { break }
                    }
                    None => break,
                },
                ev = next_event(&mut events, &mut remote) => match ev {
                    Ok(ev) => {
                        if ev.term_data && !term_data { continue }
                        if !subs.wants(&ev) { continue }
                        if !send_text(&mut sink, ev.text.clone()).await { break }
                    }
                    Err(RecvError::Lagged(_)) => {
                        let lagged = json!({ "channel": "daemon:lagged", "payload": null }).to_string();
                        if !send_text(&mut sink, lagged.into()).await { break }
                        // What it missed of the turns still running, right after the notice (#2269).
                        let mut failed = false;
                        for frame in subs.after_lag(&hub) {
                            if !send_text(&mut sink, frame).await { failed = true; break }
                        }
                        if failed { break }
                    }
                    Err(RecvError::Closed) => break,
                },
            }
        }
    });

    let full = out_tx.full.clone();
    loop {
        let msg = tokio::select! {
            msg = stream.next() => match msg { Some(Ok(msg)) => msg, _ => break },
            // Replies piled up behind a client that is not reading: drop it, it reconnects.
            _ = full.notified() => break,
        };
        let text = match msg {
            Message::Text(t) => t,
            Message::Close(_) => break,
            _ => continue,
        };
        let Ok(mut req) = serde_json::from_str::<Value>(text.as_str()) else {
            continue;
        };
        let id = req.get("id").cloned().unwrap_or(Value::Null);
        let channel = req.get("channel").and_then(Value::as_str).unwrap_or_default().to_string();
        // Taken out, not copied: a call's arguments can be a whole image.
        let args = match req.get_mut("args") {
            Some(Value::Array(a)) => std::mem::take(a),
            _ => Vec::new(),
        };
        if channel == PING {
            out_tx.send(Out::Reply(json!({ "id": id, "result": true }).to_string()));
            continue;
        }
        if channel == SUBSCRIBE {
            match subscribe_request(&args) {
                Some((ids, all)) => {
                    out_tx.send(Out::Subscribe(id, ids, all));
                }
                None => {
                    let error =
                        json!({ "id": id, "error": "daemon:subscribe takes a list of chat ids, or null for all" });
                    out_tx.send(Out::Reply(error.to_string()));
                }
            }
            continue;
        }
        let ctx = app.ctx.clone();
        let tx = out_tx.clone();
        // Each call runs on its own task, so one slow channel never holds up
        // the rest of the socket.
        tokio::spawn(async move {
            let caller = crate::routes::Caller::Window;
            let reply = match route_from(&ctx, crate::security::Surface::Desktop, &caller, &channel, args).await {
                Ok(result) => json!({ "id": id, "result": result }),
                Err(error) => {
                    let mut body = error_body(&error);
                    body["id"] = json!(id);
                    body
                }
            };
            tx.send(Out::Reply(reply.to_string()));
        });
    }
    drop(out_tx);
    writer.abort();
}

async fn term(
    State(app): State<App>,
    Path(id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    if let Err(code) = check(&app, &headers, &query) {
        return code.into_response();
    }
    ws.on_upgrade(move |socket| term_socket(socket, app, id))
}

/// Client frames on a terminal stream: one opcode byte, then its payload.
const OP_INPUT: u8 = 0;
const OP_RESIZE: u8 = 1;
const OP_ACK: u8 = 2;
/// The scrollback is replayed in frames of this size.
const REPLAY_FRAME: usize = 64 * 1024;

/// One terminal, both directions.
///
/// Server to client: binary frames are output bytes; text frames are JSON
/// control messages (`hello` first, `exit` last). Client to server: binary
/// frames with an opcode (`0` input, `1` resize as two big-endian u16s, `2`
/// ack as a big-endian u32 byte count). The client acks output once it has
/// parsed it, which is what lets the daemon hold back a flood (see
/// `nekko_term::session`).
async fn term_socket(socket: WebSocket, app: App, id: String) {
    let (mut sink, mut stream) = socket.split();
    let Some(sub) = app.ctx.terminals.subscribe(&id) else {
        let _ = sink.send(Message::Close(Some(CloseFrame { code: 4404, reason: "no such terminal".into() }))).await;
        return;
    };
    let nekko_term::Subscription { mut rx, handle, snapshot, exit, cols, rows, info } = sub;

    let hello = json!({
        "type": "hello",
        "cols": cols,
        "rows": rows,
        "running": exit.is_none(),
        "replay": snapshot.len(),
        "info": info,
    });
    if sink.send(Message::Text(hello.to_string().into())).await.is_err() {
        return;
    }
    for chunk in snapshot.chunks(REPLAY_FRAME) {
        if sink.send(Message::Binary(chunk.to_vec().into())).await.is_err() {
            return;
        }
    }
    if let Some(code) = exit {
        let _ = sink.send(Message::Text(json!({ "type": "exit", "code": code }).to_string().into())).await;
        return;
    }

    let input = tokio::spawn(async move {
        while let Some(Ok(msg)) = stream.next().await {
            match msg {
                Message::Binary(b) if !b.is_empty() => match b[0] {
                    OP_INPUT => handle.write(&b[1..]),
                    OP_RESIZE if b.len() >= 5 => {
                        let cols = u16::from_be_bytes([b[1], b[2]]);
                        let rows = u16::from_be_bytes([b[3], b[4]]);
                        handle.resize(cols, rows);
                    }
                    OP_ACK if b.len() >= 5 => handle.ack(u32::from_be_bytes([b[1], b[2], b[3], b[4]]) as usize),
                    _ => {}
                },
                Message::Text(t) => handle.write(t.as_bytes()),
                Message::Close(_) => break,
                _ => {}
            }
        }
        // Dropping the handle here detaches the viewer.
    });

    while let Some(msg) = rx.recv().await {
        let sent = match msg {
            StreamMsg::Data(bytes) => sink.send(Message::Binary(bytes)).await,
            StreamMsg::Exit(code) => {
                let _ = sink.send(Message::Text(json!({ "type": "exit", "code": code }).to_string().into())).await;
                break;
            }
        };
        if sent.is_err() {
            break;
        }
    }
    input.abort();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_chat_store_error_carries_its_code_beside_the_message() {
        let coded =
            error_body(&format!("this chat holds too many keys{}full", nekko_plugins::chat_store::CODE_SEPARATOR));
        assert_eq!(coded, json!({ "error": "this chat holds too many keys", "code": "full" }));
        // Any other error is unchanged: no code key at all.
        assert_eq!(error_body("that plugin is off"), json!({ "error": "that plugin is off" }));
    }

    #[tokio::test]
    async fn a_socket_whose_writer_stopped_taking_replies_is_dropped_past_the_byte_bound() {
        let (outbox, mut rx) = Outbox::new();
        let reply = |n: usize| Out::Reply("x".repeat(n));
        // A lone reply is queued however large; the writer taking it frees its bytes.
        assert!(outbox.send(reply(MAX_QUEUED_BYTES * 2)));
        outbox.taken(&rx.recv().await.unwrap());
        // Replies queue up to the bound, then the next one is refused and the socket told to go.
        assert!(outbox.send(reply(MAX_QUEUED_BYTES / 2)));
        assert!(outbox.send(reply(MAX_QUEUED_BYTES / 4)));
        assert!(!outbox.send(reply(MAX_QUEUED_BYTES / 2)));
        tokio::time::timeout(std::time::Duration::from_secs(1), outbox.full.notified()).await.unwrap();
        // What was queued is still delivered in order; once the writer catches up, replies fit again.
        for _ in 0..2 {
            outbox.taken(&rx.recv().await.unwrap());
        }
        assert!(outbox.send(reply(10)));
        // Small replies count too, so thousands of them cannot grow without end.
        let sent = (0..MAX_QUEUED_BYTES / REPLY_OVERHEAD + 8).filter(|_| outbox.send(reply(0))).count();
        assert!(sent <= MAX_QUEUED_BYTES / REPLY_OVERHEAD, "{sent}");
    }

    /// #2269: a socket that falls a whole hub ring behind is told `daemon:lagged`,
    /// then sent the running turns of its chats again, whole, and skips the
    /// live events the replay already holds. A turn that ended in the gap is
    /// not replayed (the client asks `chat:running` for it).
    #[test]
    fn a_lagged_socket_gets_its_running_turns_again_whole() {
        use tokio::sync::broadcast::error::TryRecvError;
        let hub = crate::hub::Hub::new();
        let mut rx = hub.subscribe();
        let mut subs = Subscription::of("s1");
        let event = |e: Value| hub.publish("agent:event", e, false);
        event(json!({ "type": "text", "sessionId": "s1", "delta": "Hel" }));
        // A turn that starts and ends while this socket is not reading.
        event(json!({ "type": "text", "sessionId": "s3", "delta": "brief" }));
        event(json!({ "type": "done", "sessionId": "s3" }));
        // Another chat's turn floods the ring past what it holds.
        for _ in 0..crate::hub::HUB_FRAMES + 16 {
            event(json!({ "type": "text", "sessionId": "s2", "delta": "x" }));
        }
        event(json!({ "type": "text", "sessionId": "s1", "delta": "lo" }));
        assert!(matches!(rx.try_recv(), Err(TryRecvError::Lagged(_))), "the socket fell behind");

        let frames: Vec<Value> =
            subs.after_lag(&hub).iter().map(|f| serde_json::from_str(f.as_str()).unwrap()).collect();
        let replay = frames.iter().find(|f| f["channel"] == "agent:replay").expect("s1 is replayed");
        assert_eq!(replay["payload"]["sessionId"], "s1");
        assert_eq!(
            replay["payload"]["events"],
            json!([{ "type": "text", "sessionId": "s1", "delta": "Hello" }]),
            "whole, the dropped start included"
        );
        assert_eq!(
            frames.iter().filter(|f| f["channel"] == "agent:replay").count(),
            1,
            "s2 is not shown here; s3 ended"
        );
        // s2 runs but is not shown: it is named once, as when connecting narrowed.
        assert!(frames.iter().any(|f| f["channel"] == "agent:event" && f["payload"]["sessionId"] == "s2"));

        // The live events still queued are all in the replay, or another chat's: none is shown twice.
        let mut shown = Vec::new();
        while let Ok(ev) = rx.try_recv() {
            if subs.wants(&ev) && ev.text.contains("\"s1\"") {
                shown.push(ev.text.to_string())
            }
        }
        assert!(shown.is_empty(), "{shown:?}");
        // What comes after the replay is shown.
        event(json!({ "type": "text", "sessionId": "s1", "delta": "!" }));
        let next = rx.try_recv().unwrap();
        assert!(subs.wants(&next));
    }

    #[test]
    fn a_lagged_socket_taking_every_chat_gets_every_running_turn_again() {
        let hub = crate::hub::Hub::new();
        let _rx = hub.subscribe();
        let mut subs = Subscription::default();
        hub.publish("agent:event", json!({ "type": "text", "sessionId": "a", "delta": "1" }), false);
        hub.publish("agent:event", json!({ "type": "text", "sessionId": "b", "delta": "2" }), false);
        hub.publish("agent:event", json!({ "type": "done", "sessionId": "b" }), false);
        let replayed: Vec<String> = subs
            .after_lag(&hub)
            .iter()
            .map(|f| serde_json::from_str::<Value>(f.as_str()).unwrap())
            .filter(|f| f["channel"] == "agent:replay")
            .map(|f| f["payload"]["sessionId"].as_str().unwrap().to_owned())
            .collect();
        assert_eq!(replayed, vec!["a"]);
    }

    #[test]
    fn token_comparison_is_exact() {
        assert!(token_eq("abcdef0123456789", "abcdef0123456789"));
        assert!(!token_eq("abcdef0123456789", "abcdef012345678"));
        assert!(!token_eq("abcdef0123456789", "abcdef012345678x"));
    }

    #[tokio::test]
    async fn chat_turn_accepts_image_bodies_above_axum_default_but_other_calls_do_not() {
        assert_eq!(body_limit("chat:turn"), 64 * 1024 * 1024);
        assert_eq!(body_limit("turn:tool"), CALL_BODY_LIMIT);
        let image = axum::body::Body::from(vec![b'x'; CALL_BODY_LIMIT + 1]);
        assert!(to_bytes(image, body_limit("chat:turn")).await.is_ok());
        let image = axum::body::Body::from(vec![b'x'; CALL_BODY_LIMIT + 1]);
        assert!(to_bytes(image, body_limit("turn:tool")).await.is_err());
    }

    #[tokio::test]
    async fn chat_turn_still_rejects_oversized_bodies() {
        let body = axum::body::Body::from(vec![b'x'; TURN_BODY_LIMIT + 1]);
        assert!(to_bytes(body, body_limit("chat:turn")).await.is_err());
    }
}
