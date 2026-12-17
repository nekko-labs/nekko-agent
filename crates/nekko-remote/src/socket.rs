//! The relay agent's connection: dial out to the relay, answer sealed
//! requests through a dispatcher, forward host events, and redial two seconds
//! after any drop until stopped (`connectRelayAgent`). A Nekko Cloud Relay
//! ticket the relay refuses is dropped and a fresh one asked for; refusals of
//! fresh ones back off until the relay takes one (#5117). A dial that never
//! opens says why, naming the relay host (`dial`, #5161).
//!
//! Every frame goes out through one queue in the order it was produced, so a
//! phone never sees a later token overtake an earlier one.

use crate::agent::{AgentCore, Out};
use crate::dial::Ws;
use crate::e2e;
use crate::service::{LinkHandle, Verifier};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{mpsc, watch};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;

/// Runs a host channel: the daemon's router, as the desktop and the local
/// bridges call it. A phone's calls reach it only through `phone::gate`.
pub type Dispatcher =
    Arc<dyn Fn(String, Value) -> Pin<Box<dyn Future<Output = Result<Value, String>> + Send>> + Send + Sync>;

/// Who is calling, for a welcomed phone's request: the device the HELLO
/// welcomed on that connection, and the request's signed Change proof
/// (`proof: { ts, sig }` beside `args`), when it sent one (IO-33), and its
/// step-up (`stepUp`, a FIDO2 assertion or `{ totp }`, SK-2).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct PhoneCall {
    pub device_id: String,
    pub proof: Option<Value>,
    pub step_up: Option<Value>,
}

/// Runs a welcomed phone's request (`phone::gate` over a `Dispatcher`).
pub type PhoneDispatcher =
    Arc<dyn Fn(PhoneCall, String, Value) -> Pin<Box<dyn Future<Output = Result<Value, String>> + Send>> + Send + Sync>;

/// Reads the chat list for the phone's Live Activity card (`sessions:summaries`
/// through the router, not as any one phone).
pub type Summaries = Arc<dyn Fn() -> Pin<Box<dyn Future<Output = Result<Value, String>> + Send>> + Send + Sync>;

/// Reads the daemon's entire `chat:pending` map, without phone/list clipping.
/// Missing or failed reads must never establish an empty snapshot.
pub type Pending = Arc<dyn Fn() -> Pin<Box<dyn Future<Output = Result<Value, String>> + Send>> + Send + Sync>;

/// Internal event-channel marker: the upstream hub lost events. Never forwarded
/// to phones. Producers must report broadcast lag instead of silently continuing.
pub const ATTENTION_GAP: &str = "attention:gap";
const RECONCILE: Duration = Duration::from_secs(30);
const PENDING_TIMEOUT: Duration = Duration::from_secs(5);
type PendingRead = Pin<Box<dyn Future<Output = (u64, Result<Value, String>)> + Send>>;

fn pending_read(read: &Option<Pending>, revision: u64) -> Option<PendingRead> {
    let read = read.clone()?;
    Some(Box::pin(async move {
        let result = tokio::time::timeout(PENDING_TIMEOUT, async { read().await })
            .await
            .unwrap_or_else(|_| Err("pending read timed out".into()));
        (revision, result)
    }))
}

/// Host events to forward: `(channel, payload)`.
pub type Events = mpsc::UnboundedReceiver<(String, Value)>;

const REDIAL: Duration = Duration::from_secs(2);
/// How long a dial to the relay may take before it counts as failed.
const CONNECT_LIMIT: Duration = Duration::from_secs(15);
/// How often waiting terminal output is checked against its pacing window.
const TICK: Duration = Duration::from_millis(25);

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

struct Shared {
    /// Set once the key is derived (100,000 PBKDF2 rounds, off the async threads).
    core: Mutex<Option<AgentCore>>,
    /// The open socket's outbound queue, when there is one.
    out: Mutex<Option<mpsc::UnboundedSender<String>>>,
    online: AtomicBool,
    last_error: Mutex<Option<String>>,
}

impl Shared {
    /// Send frames in order: produced and queued under the core's lock.
    fn send_all(&self, frames: Vec<String>) {
        if let Some(tx) = lock(&self.out).as_ref() {
            for f in frames {
                let _ = tx.send(f);
            }
        }
    }
}

/// A running agent; dropping it does not stop it, `stop` does.
pub struct RelayAgent {
    shared: Arc<Shared>,
    stop: watch::Sender<bool>,
}

/// The agent's URL: `<relay>/relay?role=agent&room=..&key=..[&access=..]`,
/// where `key` is [`e2e::relay_auth`] of the pairing secret, never the
/// secret itself (decision 0036).
pub fn agent_url(relay_url: &str, room: &str, secret: &str, access: Option<&str>) -> String {
    let base = relay_url.strip_suffix('/').unwrap_or(relay_url);
    let key = e2e::relay_auth(secret, room);
    // `proto` tells the relay to take push registrations only from welcomed devices.
    let mut url = format!(
        "{base}/relay?role=agent&room={}&key={}&proto={}",
        encode_uri_component(room),
        encode_uri_component(&key),
        crate::hello::PROTOCOL_VERSION
    );
    if let Some(a) = access {
        url.push_str(&format!("&access={}", encode_uri_component(a)));
    }
    url
}

/// `encodeURIComponent`.
pub fn encode_uri_component(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// A Nekko Cloud Relay ticket for this computer's room (decision 0116), from
/// the Cloud API: fetched before every dial, and again after `renew_after` to
/// renew it in place. An error is the reason the owner sees. The argument is the
/// ticket the relay just refused, if any: the source drops it (only it) before
/// answering, so a fresh one is issued (#5117).
pub type Access =
    Arc<dyn Fn(Option<String>) -> Pin<Box<dyn Future<Output = Result<AccessTicket, String>> + Send>> + Send + Sync>;

#[derive(Debug, Clone, PartialEq)]
pub struct AccessTicket {
    pub ticket: String,
    pub renew_after: Duration,
}

/// After a failed ticket (no plan, signed out), wait this long before asking again.
const ACCESS_RETRY: Duration = Duration::from_secs(60);

/// The relay's close reason (with 4003) for a ticket it would not take (`apps/relay-server`).
const TICKET_REFUSED: &str = "Nekko Cloud Relay ticket refused";
const REFUSED_FIRST: Duration = Duration::from_secs(5);
const REFUSED_LAST: Duration = Duration::from_secs(300);

/// Tickets the relay refused since it last took one (#5117).
#[derive(Debug, Default)]
struct Refusals(u32);

impl Refusals {
    /// The relay refused a ticket: how long to wait before asking for the next and dialling.
    /// The first refusal gets a fresh ticket at the usual redial; when fresh ones are refused
    /// too, 5 s, 10 s, 20 s... up to 5 min, each 20% shorter to 20% longer.
    fn refused(&mut self, unit: f64) -> Duration {
        self.0 = self.0.saturating_add(1);
        if self.0 == 1 {
            return REDIAL;
        }

        let doubled = REFUSED_FIRST.saturating_mul(1u32.checked_shl((self.0 - 2).min(16)).unwrap_or(u32::MAX));
        doubled.min(REFUSED_LAST).mul_f64(0.8 + 0.4 * unit).clamp(REFUSED_FIRST, REFUSED_LAST)
    }

    /// The relay took a ticket (`access-ok`): the next refusal starts over.
    fn accepted(&mut self) {
        self.0 = 0;
    }
}

/// A random number in `[0, 1)`.
fn unit() -> f64 {
    let mut b = [0u8; 4];
    getrandom::fill(&mut b).expect("the OS random source is available");
    u32::from_le_bytes(b) as f64 / (u32::MAX as f64 + 1.0)
}

/// The relay's `{ type:'access-ok' }`: it took this connection's ticket, or its renewal.
fn access_ok(text: &str) -> bool {
    text.contains("access-ok") && serde_json::from_str::<Value>(text).is_ok_and(|v| v["type"] == "access-ok")
}

pub struct Spawn {
    /// The agent URL ([`agent_url`]); with `access`, without its `access=`.
    pub url: String,
    /// For Nekko Cloud Relay: where its tickets come from.
    pub access: Option<Access>,
    /// The pairing secret and room the room key is derived from.
    pub secret: String,
    pub room: String,
    /// The key this computer proves itself with, which its devices pinned.
    pub host_key: crate::client::SigningKey,
    pub verify: Verifier,
    pub dispatch: PhoneDispatcher,
    pub events: Events,
    /// Phones attached to terminals, shared with the gate (`phone::gate_shared`):
    /// terminal output goes only to them, and a disconnect detaches them.
    pub terminals: Arc<crate::phone_terminal::PhoneTerminals>,
    /// The chat list for the card; without it the card shows each chat as "Chat".
    pub summaries: Option<Summaries>,
    /// Full attention source. Without it this connection remains unknown.
    pub pending: Option<Pending>,
}

impl RelayAgent {
    pub fn spawn(rt: &tokio::runtime::Handle, spec: Spawn) -> RelayAgent {
        let shared = Arc::new(Shared {
            core: Mutex::new(None),
            out: Mutex::new(None),
            online: AtomicBool::new(false),
            last_error: Mutex::new(None),
        });
        let (stop, stopped) = watch::channel(false);
        rt.spawn(run(shared.clone(), spec, stopped));
        RelayAgent { shared, stop }
    }
}

impl LinkHandle for RelayAgent {
    fn stop(&self) {
        let _ = self.stop.send(true);
    }

    fn kick_device(&self, device_id: &str) {
        let core = &mut lock(&self.shared.core);
        if let Some(core) = core.as_mut() {
            let frames = core.kick_device(device_id);
            self.shared.send_all(frames);
        }
    }

    fn disconnect_device(&self, device_id: &str) {
        let core = &mut lock(&self.shared.core);
        if let Some(core) = core.as_mut() {
            let frames = core.disconnect_device(device_id);
            self.shared.send_all(frames);
        }
    }

    fn set_reads(&self, device_id: &str, reads: bool) {
        if let Some(core) = lock(&self.shared.core).as_mut() {
            core.set_reads(device_id, reads);
        }
    }

    fn connected_devices(&self) -> Vec<String> {
        lock(&self.shared.core).as_ref().map(AgentCore::connected_devices).unwrap_or_default()
    }

    fn is_online(&self) -> bool {
        self.shared.online.load(Ordering::SeqCst)
    }

    fn last_error(&self) -> Option<String> {
        lock(&self.shared.last_error).clone()
    }
}

async fn run(shared: Arc<Shared>, spec: Spawn, mut stopped: watch::Receiver<bool>) {
    let Spawn { url, access, secret, room, host_key, verify, dispatch, mut events, terminals, summaries, pending } =
        spec;
    let host = crate::agent::Host { room: room.clone(), key: host_key };
    let derive = tokio::task::spawn_blocking(move || e2e::derive_key(&secret, &room));
    let key = tokio::select! {
        k = derive => match k { Ok(k) => k, Err(_) => return },
        _ = stopped.changed() => return,
    };
    let iv: crate::agent::IvSource = Box::new(e2e::random_iv);
    *lock(&shared.core) = Some(AgentCore::new(key, host, iv).with_terminals(terminals));
    const ID: &str = "phone-relay";
    let host = url
        .parse::<tokio_tungstenite::tungstenite::http::Uri>()
        .ok()
        .and_then(|u| u.host().map(str::to_string))
        .unwrap_or_default();
    // One "blocked" event per blocked streak, not one per redial.
    let mut blocked = false;
    let mut refusals = Refusals::default();
    // The ticket the relay last refused, handed back with the next ask so the source drops it.
    let mut refused: Option<String> = None;
    loop {
        if *stopped.borrow() {
            return;
        }
        // A ticket first, for Nekko Cloud Relay; without one there is no point dialing.
        let mut ticket: Option<AccessTicket> = None;
        let mut redial = REDIAL;
        let (code, reason) = if !nekko_net::allowed_to(ID, Some(&host)) {
            if !blocked {
                blocked = true;
                let _ = nekko_net::check(ID, &host);
            }
            (1006, nekko_net::blocked_message(ID))
        } else if let Some(Err(e)) = match &access {
            Some(get) => {
                let got = tokio::select! {
                    r = get(refused.take()) => r,
                    _ = stopped.changed() => return,
                };
                Some(got.map(|t| ticket = Some(t)))
            }
            None => None,
        } {
            redial = ACCESS_RETRY;
            (4003, e)
        } else {
            blocked = false;
            let url = match &ticket {
                Some(t) => format!("{url}&access={}", encode_uri_component(&t.ticket)),
                None => url.clone(),
            };
            // Bounded: events queue for this socket while it connects, and a
            // dial nobody answers used to hold them for as long as the OS let it.
            let connect = tokio::select! {
                r = tokio::time::timeout(CONNECT_LIMIT, crate::dial::dial(url.as_str())) => {
                    r.unwrap_or_else(|_| {
                        Err((crate::dial::Failure::TimedOut, format!("no answer in {} s", CONNECT_LIMIT.as_secs())))
                    })
                }
                _ = stopped.changed() => return,
            };
            match connect {
                Ok(ws) => {
                    nekko_net::record(ID, nekko_net::Event::new("connect").host(&host));
                    let renew = access.as_ref().zip(ticket.as_ref().map(|t| t.renew_after));
                    let (code, reason, accepted) = serve(
                        &shared,
                        ws,
                        (&verify, &dispatch),
                        (&summaries, &pending),
                        renew,
                        &mut events,
                        &mut stopped,
                    )
                    .await;

                    // Reset only when the relay said it took the ticket, never on socket open.
                    if accepted {
                        refusals.accepted();
                    }

                    // Refused, not dropped: ask for a fresh ticket, backing off if those are refused too.
                    // A transport error keeps the ticket and the count.
                    if code == 4003
                        && reason == TICKET_REFUSED
                        && let Some(t) = &ticket
                    {
                        refused = Some(t.ticket.clone());
                        redial = refusals.refused(unit());
                    }

                    let mut ev = nekko_net::Event::new("close").host(&host);
                    if code != 1000 {
                        ev = ev.error(if reason.is_empty() { format!("code {code}") } else { reason.clone() });
                    }
                    nekko_net::record(ID, ev);
                    (code, reason)
                }
                // Never opened: say why, naming the host (#5161). The log keeps the raw error.
                Err((failure, raw)) => {
                    nekko_net::record(ID, nekko_net::Event::new("connect").host(&host).error(&raw));
                    (1006, crate::dial::reason(&failure, &host))
                }
            }
        };
        shared.online.store(false, Ordering::SeqCst);
        *lock(&shared.out) = None;
        if let Some(core) = lock(&shared.core).as_mut() {
            core.reset();
        }
        *lock(&shared.last_error) =
            Some(if reason.is_empty() { format!("relay disconnected (code {code})") } else { reason });
        if *stopped.borrow() {
            return;
        }
        // Wait out the redial, dropping events: nobody is connected to hear them.
        let wait = tokio::time::sleep(redial);
        tokio::pin!(wait);
        loop {
            tokio::select! {
                _ = &mut wait => break,
                _ = stopped.changed() => return,
                e = events.recv() => if e.is_none() { return },
            }
        }
    }
}

/// One connection, until it closes or the agent stops: the close code and reason, and
/// whether the relay said it took a ticket on it (`access-ok`).
async fn serve(
    shared: &Arc<Shared>,
    ws: Ws,
    handlers: (&Verifier, &PhoneDispatcher),
    sources: (&Option<Summaries>, &Option<Pending>),
    renew: Option<(&Access, Duration)>,
    events: &mut Events,
    stopped: &mut watch::Receiver<bool>,
) -> (u16, String, bool) {
    let (verify, dispatch) = handlers;
    let (summaries, pending) = sources;
    let (mut sink, mut stream) = ws.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    *lock(&shared.out) = Some(tx);
    shared.online.store(true, Ordering::SeqCst);
    *lock(&shared.last_error) = None;
    let writer = tokio::spawn(async move {
        while let Some(text) = rx.recv().await {
            if sink.send(Message::text(text)).await.is_err() {
                break;
            }
        }
        let _ = sink.close().await;
    });
    // A fresh socket is always unknown, even if a previous connection read
    // successfully. Snapshot futures belong to this serve call and are dropped
    // on reconnect, so an old socket can never publish into its replacement.
    shared.send_all(vec![AgentCore::attention_unknown()]);
    let mut revision = 0u64;
    // AgentCore retains its legacy phase-based controls (and goldens). On the
    // production socket a phase transition cannot dismiss a whole chat: the
    // complete source must first prove that every input in that chat is gone.
    // Keep these across failed/canceled reads, but never across connections.
    let mut known_tags = BTreeSet::<String>::new();
    let mut awaiting_dismiss = BTreeSet::<String>::new();
    let mut reading = pending_read(pending, revision);
    let mut reconcile = tokio::time::interval_at(tokio::time::Instant::now() + RECONCILE, RECONCILE);
    reconcile.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    // Paced terminal output to phones waits for its window (phone_terminal::Coalescer).
    let mut tick = tokio::time::interval(TICK);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    // Nekko Cloud Relay: a fresh ticket before this one runs out, sent on the open socket.
    let renew_sleep = tokio::time::sleep(renew.map_or(Duration::from_secs(365 * 24 * 3600), |(_, after)| after));
    tokio::pin!(renew_sleep);
    let mut accepted = false;
    let result = loop {
        tokio::select! {
            // Drain queued events before accepting a read. Even a ready read
            // must not overwrite a newer input whose event is already queued.
            biased;
            _ = stopped.changed() => break (u16::from(CloseCode::Normal), String::new()),
            e = events.recv() => match e {
                Some((channel, payload)) => {
                    let gap = channel == ATTENTION_GAP;
                    if let Some(core) = lock(&shared.core).as_mut() {
                        let frames = if gap {
                            vec![AgentCore::attention_unknown()]
                        } else {
                            core.on_event(&channel, &payload)
                        };
                        let changed = gap || AgentCore::attention_changed(&channel, &payload)
                            || frames.contains(&AgentCore::attention_unknown());
                        if changed {
                            revision = revision.wrapping_add(1);
                            reading = pending_read(pending, revision);
                        }
                        let frames = frames.into_iter().filter(|frame| {
                            let Ok(control) = serde_json::from_str::<Value>(frame) else { return true };
                            if control["type"] != "dismiss" { return true; }
                            if let Some(tag) = control["tag"].as_str() {
                                awaiting_dismiss.insert(tag.to_owned());
                            }
                            false
                        }).collect();
                        shared.send_all(frames);
                        read_summaries(shared, core, summaries);
                    }
                }
                None => {
                    shared.send_all(vec![AgentCore::attention_unknown()]);
                    break (1000, String::new());
                }
            },
            result = async { reading.as_mut().expect("guarded read").await }, if reading.is_some() => {
                reading = None;
                let (read_revision, result) = result;
                if read_revision == revision
                    && let Some(core) = lock(&shared.core).as_ref()
                {
                    let frame = match result {
                        Ok(pending) => core.attention_snapshot(&pending),
                        Err(_) => AgentCore::attention_unknown(),
                    };
                    let control: Value = serde_json::from_str(&frame).expect("attention control");
                    let mut frames = vec![frame];
                    if let Some(tags) = control["tags"].as_array() {
                        let tags: BTreeSet<String> = tags.iter().filter_map(Value::as_str).map(str::to_owned).collect();
                        awaiting_dismiss.extend(known_tags.difference(&tags).cloned());
                        for tag in awaiting_dismiss.difference(&tags) {
                            frames.push(json!({ "type": "dismiss", "tag": tag }).to_string());
                        }
                        awaiting_dismiss.retain(|tag| tags.contains(tag));
                        known_tags = tags;
                    }
                    shared.send_all(frames);
                }
            },
            _ = reconcile.tick() => {
                // Archive/deletion or lost upstream frames may have no delta.
                // Withdraw first; failure or timeout cannot leave a stale total.
                shared.send_all(vec![AgentCore::attention_unknown()]);
                revision = revision.wrapping_add(1);
                reading = pending_read(pending, revision);
            },
            msg = stream.next() => match msg {
                Some(Ok(Message::Text(text))) => {
                    accepted |= access_ok(text.as_str());
                    on_text(shared, text.as_str(), verify, dispatch, summaries)
                }
                Some(Ok(Message::Binary(b))) => {
                    on_text(shared, &String::from_utf8_lossy(&b), verify, dispatch, summaries)
                }
                Some(Ok(Message::Close(frame))) => {
                    break frame.map_or((1005, String::new()), |f| (u16::from(f.code), f.reason.to_string()));
                }
                Some(Ok(_)) => {}
                Some(Err(_)) | None => break (1006, String::new()),
            },
            _ = &mut renew_sleep, if renew.is_some() => {
                let (get, after) = renew.expect("guarded");
                // A failed renewal tries again sooner; the relay closes the socket only when the ticket runs out.
                let (shared, fetch) = (shared.clone(), get(None));
                tokio::spawn(async move {
                    if let Ok(t) = fetch.await {
                        shared.send_all(vec![json!({ "type": "access", "access": t.ticket }).to_string()]);
                    }
                });
                renew_sleep.as_mut().reset(tokio::time::Instant::now() + after.min(ACCESS_RETRY * 10));
            },
            _ = tick.tick() => {
                if let Some(core) = lock(&shared.core).as_mut() {
                    let frames = core.tick();
                    shared.send_all(frames);
                    // A card that is up re-reads the chat list once a minute.
                    read_summaries(shared, core, summaries);
                }
            }
        }
    };
    // Dropping the queue lets the writer flush what is queued and close.
    *lock(&shared.out) = None;
    let mut writer = writer;
    if tokio::time::timeout(Duration::from_secs(2), &mut writer).await.is_err() {
        writer.abort();
        let _ = writer.await;
    }
    (result.0, result.1, accepted)
}

/// Reads the chat list when the card asks for it, then hands it to the core.
fn read_summaries(shared: &Arc<Shared>, core: &mut AgentCore, summaries: &Option<Summaries>) {
    let Some(read) = summaries else { return };
    if !core.wants_summaries() {
        return;
    }
    let (shared, read) = (shared.clone(), read.clone());
    tokio::spawn(async move {
        // A failed read waits for the next chat change to ask again.
        if let Ok(list) = read().await
            && let Some(core) = lock(&shared.core).as_mut()
        {
            let frames = core.set_summaries(&list);
            shared.send_all(frames);
        }
    });
}

fn on_text(
    shared: &Arc<Shared>,
    text: &str,
    verify: &Verifier,
    dispatch: &PhoneDispatcher,
    summaries: &Option<Summaries>,
) {
    let mut guard = lock(&shared.core);
    let Some(core) = guard.as_mut() else { return };
    let outs = core.on_relay(text, verify.as_ref());
    // A phone's `card:set` may want the chat list.
    read_summaries(shared, core, summaries);
    for out in outs {
        match out {
            Out::Send(f) => shared.send_all(vec![f]),
            Out::Dispatch { cid, id, device_id, channel, args, proof, step_up } => {
                let (shared, dispatch) = (shared.clone(), dispatch.clone());
                tokio::spawn(async move {
                    let result = dispatch(PhoneCall { device_id, proof, step_up }, channel, args).await;
                    if let Some(core) = lock(&shared.core).as_mut()
                        && let Some(frame) = core.reply(&cid, id, result)
                    {
                        shared.send_all(vec![frame]);
                    }
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn secs(d: Duration) -> f64 {
        d.as_secs_f64()
    }

    /// Fresh tickets refused for an hour on a fake clock, with the jitter held at its middle.
    #[test]
    fn refused_fresh_tickets_back_off_to_five_minutes_and_reset_when_one_is_taken() {
        let mut r = Refusals::default();
        let (mut clock, mut asked, mut waits) = (Duration::ZERO, 0, Vec::new());
        while clock < Duration::from_secs(3600) {
            asked += 1;
            let wait = r.refused(0.5);
            waits.push(secs(wait));
            clock += wait;
        }

        assert_eq!(waits[..10], [2.0, 5.0, 10.0, 20.0, 40.0, 80.0, 160.0, 300.0, 300.0, 300.0]);
        assert!(waits.windows(2).all(|w| w[0] <= w[1]), "never shorter");
        assert_eq!(asked, 18, "tickets asked for and dials in an hour");

        r.accepted();
        assert_eq!(r.refused(0.5), REDIAL, "a ticket the relay took starts the count over");
        assert_eq!(secs(r.refused(0.5)), 5.0);
    }

    #[test]
    fn refusal_jitter_stays_between_five_seconds_and_five_minutes() {
        let at = |n: u32, unit: f64| {
            let mut r = Refusals(n - 1);
            secs(r.refused(unit))
        };

        assert_eq!(at(1, 0.999_999), 2.0, "the first refusal redials at once with a fresh ticket");
        assert_eq!(at(2, 0.0), 5.0);
        assert_eq!(at(3, 0.0), 8.0);
        assert_eq!(at(3, 0.999_999).round(), 12.0);
        assert_eq!(at(8, 0.0), 240.0);
        assert_eq!(at(8, 0.999_999), 300.0);
        assert_eq!(at(u32::MAX, 0.5), 300.0, "no overflow");
        assert!((0.0..1.0).contains(&unit()));
    }

    #[test]
    fn only_the_relays_access_ok_counts_as_taken() {
        assert!(access_ok(r#"{"type":"access-ok","expiresAt":"2026-12-16T00:00:00.000Z"}"#));
        assert!(!access_ok(r#"{"type":"access-denied"}"#));
        assert!(!access_ok(r#"{"type":"c","cid":"1","data":"access-ok"}"#));
        assert!(!access_ok("access-ok"));
    }
}
