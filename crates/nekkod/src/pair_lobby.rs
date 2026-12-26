//! Pairing a computer found on this network, with no link to paste (CC8,
//! decision 0123; `reports/phone-discovery-pairing-proposal.md`, option C).
//!
//! While *Make a link* is open, the computer that lets others in (the host)
//! joins a one-off room on its relay, the **lobby**, and names it in its
//! network advert. A computer that picks it from *On this network* (the
//! joiner) joins the same room. The joiner first commits to its one-use P-256
//! key (a hash, not the key), the host answers with its own, and only then does
//! the joiner reveal the key it committed to. Both screens show a 6-digit code
//! made from the lobby and both keys. Only when
//! the owner checks the codes match and taps **Pair** on the host does the
//! host seal the very link it would have shown, under the key the exchange
//! made, and send it. The joiner then pairs with it as if it had been pasted.
//!
//! The lobby is an ordinary relay room: its credential is public (it is in
//! the advert), so anyone on the network can join it. What keeps a stranger,
//! a neighbour or a dishonest relay out is the comparison: a swapped key gives
//! different codes on the two screens, and nothing is sent until the owner
//! approves. Neither side can pick its key after seeing the other's, so six
//! digits are enough: whoever stands between them gets one blind guess in a
//! million. That holds only while a lobby takes one exchange, so any joiner that
//! starts one and doesn't finish it closes the lobby.
//!
//! Version 1 swapped the keys with no commitment. It is refused, never fallen
//! back to: both sides say which computer to update.

use futures_util::{Sink, SinkExt, Stream, StreamExt};
use nekko_remote::e2e::{self, Ephemeral, Key};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::future::Future;
use std::time::Duration;
use tokio_tungstenite::tungstenite::Message;

/// Bound into the code and the key, so neither can be reused elsewhere.
pub const LABEL: &str = "nekko-pair-v2";
const COMMIT_LABEL: &str = "nekko-pair-commit-v2";
const VERSION: u64 = 2;
/// How long a lobby stays open: the life of the link it carries.
pub const TTL: Duration = Duration::from_secs(10 * 60);
/// How long either side waits for the other program's next step. Nobody is
/// asked anything until the keys are swapped, so a silent peer is an older
/// version or gone.
const STEP_LIMIT: Duration = if cfg!(test) { Duration::from_secs(4) } else { Duration::from_secs(15) };

const HOST_OUTDATED: &str = "The other computer didn't answer. It may run an older version of Nekko Agent: update it there, then try again, or paste its link here.";
const JOINER_OUTDATED: &str =
    "The computer that tried to connect runs an older version of Nekko Agent. Update it there, then make a new link.";
const OUTDATED: &str =
    "The two computers run different versions of Nekko Agent. Update both, then try again, or paste the link here.";
const UNFINISHED: &str = "The other computer didn't finish connecting. Make a new link and try again.";

/// The code both screens show, `"482 913"`: SHA-256 over the label, the lobby
/// and both public keys (host first), its first four bytes taken mod 10^6.
/// The keys are fixed-length base64 and the lobby fixed-length hex, so the
/// joined input reads one way only.
pub fn code(lobby: &str, host_pub: &str, joiner_pub: &str) -> String {
    let h = Sha256::new()
        .chain_update(LABEL)
        .chain_update(lobby)
        .chain_update(host_pub)
        .chain_update(joiner_pub)
        .finalize();
    let n = u32::from_be_bytes([h[0], h[1], h[2], h[3]]) % 1_000_000;
    format!("{:03} {:03}", n / 1000, n % 1000)
}

/// What the joiner sends before its key: SHA-256 over the label, the lobby, the
/// key and a random nonce, hex. The nonce is fixed-length, so the joined input
/// reads one way only.
fn commitment(lobby: &str, joiner_pub: &str, nonce: &str) -> String {
    let h = Sha256::new()
        .chain_update(COMMIT_LABEL)
        .chain_update(lobby)
        .chain_update(joiner_pub)
        .chain_update(nonce)
        .finalize();
    hex(&h)
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|b| format!("{b:02x}")).collect()
}

fn random_hex<const N: usize>() -> String {
    let mut b = [0u8; N];
    (nekko_remote::hello::os_random())(&mut b);
    hex(&b)
}

fn is_hex64(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn session(eph: &Ephemeral, theirs: &str, lobby: &str) -> Option<Key> {
    eph.session_key(theirs, &format!("{LABEL}:{lobby}"))
}

fn text(m: Message) -> Option<String> {
    match m {
        Message::Text(t) => Some(t.to_string()),
        _ => None,
    }
}

/// A frame of ours: `{"t": ..}`, else nothing (relay notices, junk).
fn ours(s: &str) -> Option<Value> {
    serde_json::from_str::<Value>(s).ok().filter(|v| v.get("t").and_then(Value::as_str).is_some())
}

/// A joiner's frame as the host's socket hears it: which client, and what it said.
fn from_client(s: &str) -> Option<(String, Value)> {
    let frame = serde_json::from_str::<Value>(s).ok().filter(|f| f["type"] == "c")?;
    Some((frame["cid"].as_str()?.to_string(), ours(frame["data"].as_str()?)?))
}

/// The relay says client `cid` is gone.
fn left(s: &str, cid: &str) -> bool {
    serde_json::from_str::<Value>(s).is_ok_and(|f| f["type"] == "client-close" && f["cid"] == cid)
}

/// The host's side, on its agent socket. Answers the first joiner's commitment
/// with its key, checks the key the joiner then reveals, and asks the owner
/// with `ask(name, code)`. The socket keeps being read meanwhile (a joiner that
/// leaves cancels the question). Approved, `link` goes out sealed. True when it
/// was sent. The first joiner is the only one: it may see the host's key and
/// leave, and a second try for it would be a second guess at the code.
pub async fn host<S, A>(
    mut ws: S,
    lobby: &str,
    link: &Value,
    ask: impl FnOnce(String, String) -> A,
) -> Result<bool, String>
where
    S: Stream<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Sink<Message> + Unpin,
    A: Future<Output = bool>,
{
    let closed = || "The relay closed the lobby.".to_string();
    let to = |cid: &str, data: Value| {
        Message::text(json!({ "type": "d", "cid": cid, "data": data.to_string() }).to_string())
    };
    let (cid, name, commit) = loop {
        let Some(m) = ws.next().await else { return Err(closed()) };
        let Some((cid, hi)) = m.ok().and_then(text).as_deref().and_then(from_client) else { continue };
        let current = match hi["t"].as_str().unwrap_or_default() {
            "commit" => hi["v"].as_u64() == Some(VERSION),
            // Version 1's greeting, with the key in the open.
            "hi" => false,
            _ => continue,
        };
        if !current {
            let _ = ws.send(to(&cid, json!({ "t": "no", "why": "version" }))).await;
            let _ = ws.close().await;
            return Err(JOINER_OUTDATED.into());
        }
        let Some(commit) = hi["c"].as_str().filter(|c| is_hex64(c)) else { continue };
        let name: String = hi["name"].as_str().unwrap_or("A computer").chars().take(60).collect();
        break (cid, name, commit.to_string());
    };
    let eph = Ephemeral::new(&nekko_remote::hello::os_random());
    ws.send(to(&cid, json!({ "t": "key", "v": VERSION, "pub": eph.public }))).await.map_err(|_| closed())?;
    let reveal = async {
        loop {
            let Some(m) = ws.next().await else { return Err(closed()) };
            let Some(t) = m.ok().and_then(text) else { continue };
            if left(&t, &cid) {
                return Err(UNFINISHED.to_string());
            }
            if let Some((_, frame)) = from_client(&t).filter(|(c, f)| *c == cid && f["t"] == "reveal") {
                return Ok(frame);
            }
        }
    };
    let reveal = tokio::time::timeout(STEP_LIMIT, reveal).await.unwrap_or_else(|_| Err(UNFINISHED.into()))?;
    let (theirs, nonce) = (reveal["pub"].as_str().unwrap_or_default(), reveal["nonce"].as_str().unwrap_or_default());
    let key = (is_hex64(nonce) && commitment(lobby, theirs, nonce) == commit)
        .then(|| session(&eph, theirs, lobby))
        .flatten()
        .ok_or(UNFINISHED)?;
    let shown = code(lobby, &eph.public, theirs);
    let ask = ask(name, shown);
    tokio::pin!(ask);
    let yes = loop {
        tokio::select! {
            yes = &mut ask => break yes,
            m = ws.next() => match m.map(|m| m.ok().and_then(text)) {
                None => return Err(closed()),
                Some(Some(t)) if left(&t, &cid) => return Err("The other computer left before it was paired.".into()),
                _ => {}
            },
        }
    };
    let answer = if yes {
        json!({ "t": "link", "box": e2e::seal_with_iv(&key, link, e2e::random_iv()) })
    } else {
        json!({ "t": "no" })
    };
    ws.send(to(&cid, answer)).await.map_err(|_| closed())?;
    let _ = ws.close().await;
    Ok(yes)
}

/// The joiner's side, on its client socket. Commits to its key as `name`,
/// reveals it once the host's key is in (the first one: a later one is never
/// taken), calls `shown(code)`, and returns the link the host sealed when its
/// owner approved.
pub async fn join<S>(mut ws: S, lobby: &str, name: &str, shown: impl FnOnce(String)) -> Result<Value, String>
where
    S: Stream<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Sink<Message> + Unpin,
{
    let gone = || "The other computer closed its lobby. Make a new link there and try again.".to_string();
    let refused = |frame: &Value| match frame["why"].as_str() {
        Some("version") => OUTDATED.to_string(),
        _ => "The other computer didn't pair.".to_string(),
    };
    let eph = Ephemeral::new(&nekko_remote::hello::os_random());
    let nonce = random_hex::<32>();
    let commit =
        json!({ "t": "commit", "v": VERSION, "name": name, "c": commitment(lobby, &eph.public, &nonce) }).to_string();
    ws.send(Message::text(commit)).await.map_err(|_| gone())?;
    let answer = async {
        loop {
            let Some(m) = ws.next().await else { return Err(gone()) };
            let Some(frame) = m.ok().and_then(text).as_deref().and_then(ours) else { continue };
            match frame["t"].as_str() {
                Some("key") if frame["v"].as_u64() == Some(VERSION) => return Ok(frame),
                Some("key" | "hi") => return Err(OUTDATED.to_string()),
                Some("no") => return Err(refused(&frame)),
                _ => {}
            }
        }
    };
    let answer = tokio::time::timeout(STEP_LIMIT, answer).await.unwrap_or_else(|_| Err(HOST_OUTDATED.into()))?;
    let theirs = answer["pub"].as_str().unwrap_or_default();
    let key = session(&eph, theirs, lobby).ok_or("The other computer sent a key that isn't one.")?;
    ws.send(Message::text(json!({ "t": "reveal", "pub": eph.public, "nonce": nonce }).to_string()))
        .await
        .map_err(|_| gone())?;
    shown(code(lobby, theirs, &eph.public));
    while let Some(m) = ws.next().await {
        let Some(frame) = m.ok().and_then(text).as_deref().and_then(ours) else { continue };
        match frame["t"].as_str() {
            Some("link") => {
                return e2e::open(&key, frame["box"].as_str().unwrap_or_default())
                    .ok_or_else(|| "The link didn't open. Make a new link on the other computer.".to_string());
            }
            Some("no") => return Err(refused(&frame)),
            _ => {}
        }
    }
    Err(gone())
}

/// A lobby room id: 16 random bytes, hex. It is the room and its credential.
pub fn new_lobby() -> String {
    random_hex::<16>()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use tokio::net::TcpListener;

    #[test]
    fn the_code_is_six_digits_and_moves_with_either_key() {
        let c = code("aa", "host", "joiner");
        assert!(c.len() == 7 && c.as_bytes()[3] == b' ' && c.replace(' ', "").bytes().all(|b| b.is_ascii_digit()));
        assert_eq!(c, code("aa", "host", "joiner"));
        // A relay that swaps either key shows different codes on the two screens.
        assert_ne!(c, code("aa", "mallory", "joiner"));
        assert_ne!(c, code("aa", "host", "mallory"));
        assert_ne!(c, code("bb", "host", "joiner"));
    }

    /// A stand-in relay that only moves frames, as the real one does: the
    /// agent hears `{type:'c'}` and `client-close`, and its `{type:'d'}` reaches the client as is.
    #[allow(clippy::result_large_err)] // tungstenite's handshake callback type
    async fn relay() -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            type Tx = tokio::sync::mpsc::UnboundedSender<Message>;
            let agent: Arc<Mutex<Option<Tx>>> = Arc::default();
            let client: Arc<Mutex<Option<Tx>>> = Arc::default();
            loop {
                let (tcp, _) = listener.accept().await.unwrap();
                let (agent, client) = (agent.clone(), client.clone());
                tokio::spawn(async move {
                    let mut role = String::new();
                    let ws = tokio_tungstenite::accept_hdr_async(
                        tcp,
                        |req: &tokio_tungstenite::tungstenite::handshake::server::Request, res| {
                            role = req.uri().query().unwrap_or_default().to_string();
                            Ok(res)
                        },
                    )
                    .await
                    .unwrap();
                    let is_agent = role.contains("role=agent");
                    let (mut sink, mut stream) = ws.split();
                    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Message>();
                    *if is_agent { agent.lock() } else { client.lock() }.unwrap() = Some(tx);
                    tokio::spawn(async move {
                        while let Some(m) = rx.recv().await {
                            let _ = sink.send(m).await;
                        }
                    });
                    while let Some(Ok(Message::Text(t))) = stream.next().await {
                        if is_agent {
                            let v: Value = serde_json::from_str(&t).unwrap();
                            if let Some(c) = client.lock().unwrap().as_ref() {
                                let _ = c.send(Message::text(v["data"].as_str().unwrap().to_string()));
                            }
                        } else if let Some(a) = agent.lock().unwrap().as_ref() {
                            let _ = a.send(Message::text(
                                json!({ "type": "c", "cid": "c1", "data": t.to_string() }).to_string(),
                            ));
                        }
                    }
                    if !is_agent && let Some(a) = agent.lock().unwrap().as_ref() {
                        let _ = a.send(Message::text(json!({ "type": "client-close", "cid": "c1" }).to_string()));
                    }
                });
            }
        });
        format!("ws://{addr}")
    }

    async fn dial(
        url: String,
    ) -> tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>> {
        tokio_tungstenite::connect_async(url).await.unwrap().0
    }

    async fn exchange(approve: bool) -> (Result<bool, String>, Result<Value, String>, String, String) {
        let relay = relay().await;
        let lobby = new_lobby();
        let link =
            json!({ "relayUrl": "wss://relay.example", "room": "r1", "key": "k", "pair": "ABCD2345", "hostKey": "h" });
        let agent = dial(format!("{relay}/relay?role=agent&room={lobby}")).await;
        let (asked, seen) = (Arc::new(Mutex::new(String::new())), Arc::new(Mutex::new(String::new())));
        let (asked2, seen2) = (asked.clone(), seen.clone());
        let (l1, link1) = (lobby.clone(), link.clone());
        let host = tokio::spawn(async move {
            host(agent, &l1, &link1, |name, code| {
                *asked2.lock().unwrap() = format!("{name} {code}");
                async move { approve }
            })
            .await
        });
        tokio::time::sleep(Duration::from_millis(50)).await;
        let client = dial(format!("{relay}/relay?role=client&room={lobby}")).await;
        let joined = join(client, &lobby, "MacBook", move |c| *seen2.lock().unwrap() = c).await;
        let hosted = host.await.unwrap();
        let (asked, seen) = (asked.lock().unwrap().clone(), seen.lock().unwrap().clone());
        (hosted, joined, asked, seen)
    }

    #[tokio::test]
    async fn an_approved_exchange_hands_over_the_link_after_both_show_one_code() {
        let (hosted, joined, asked, seen) = exchange(true).await;
        assert_eq!(hosted, Ok(true));
        assert_eq!(asked, format!("MacBook {seen}"), "the host is asked with the joiner's name and the same code");
        assert_eq!(joined.unwrap()["pair"], "ABCD2345");
    }

    #[tokio::test]
    async fn a_declined_exchange_sends_nothing() {
        let (hosted, joined, _, _) = exchange(false).await;
        assert_eq!(hosted, Ok(false));
        assert_eq!(joined.unwrap_err(), "The other computer didn't pair.");
    }

    type Ws = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

    async fn say(ws: &mut Ws, v: Value) {
        ws.send(Message::text(v.to_string())).await.unwrap();
    }

    async fn hear(ws: &mut Ws) -> Value {
        let m = tokio::time::timeout(Duration::from_secs(30), ws.next()).await.expect("a frame").unwrap().unwrap();
        serde_json::from_str(&text(m).unwrap()).unwrap()
    }

    /// A host in a lobby, a hand-driven client beside it, and how often the owner was asked.
    async fn hosting() -> (tokio::task::JoinHandle<Result<bool, String>>, Ws, String, Arc<Mutex<Vec<String>>>) {
        let relay = relay().await;
        let lobby = new_lobby();
        let agent = dial(format!("{relay}/relay?role=agent&room={lobby}")).await;
        let asked: Arc<Mutex<Vec<String>>> = Arc::default();
        let (asks, l) = (asked.clone(), lobby.clone());
        let host = tokio::spawn(async move {
            host(agent, &l, &json!({ "pair": "ABCD2345" }), |_, code| {
                asks.lock().unwrap().push(code);
                async { true }
            })
            .await
        });
        tokio::time::sleep(Duration::from_millis(50)).await;
        let client = dial(format!("{relay}/relay?role=client&room={lobby}")).await;
        (host, client, lobby, asked)
    }

    #[tokio::test]
    async fn a_joiner_that_reveals_another_key_than_it_committed_to_is_never_asked_about() {
        let (host, mut client, lobby, asked) = hosting().await;
        let random = nekko_remote::hello::os_random();
        let (first, second) = (Ephemeral::new(&random), Ephemeral::new(&random));
        let nonce = random_hex::<32>();
        let c = commitment(&lobby, &first.public, &nonce);
        say(&mut client, json!({ "t": "commit", "v": 2, "name": "MacBook", "c": c })).await;
        assert_eq!(hear(&mut client).await["t"], "key");
        say(&mut client, json!({ "t": "reveal", "pub": second.public, "nonce": nonce })).await;
        assert_eq!(host.await.unwrap(), Err(UNFINISHED.into()));
        assert!(asked.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_joiner_that_leaves_or_stalls_after_the_hosts_key_ends_the_lobby() {
        for leaves in [true, false] {
            let (host, mut client, _, asked) = hosting().await;
            say(&mut client, json!({ "t": "commit", "v": 2, "name": "MacBook", "c": "ab".repeat(32) })).await;
            assert_eq!(hear(&mut client).await["t"], "key");
            if leaves {
                client.close(None).await.unwrap();
            } else {
                // A second commitment is not a second try.
                say(&mut client, json!({ "t": "commit", "v": 2, "name": "MacBook", "c": "cd".repeat(32) })).await;
            }
            assert_eq!(host.await.unwrap(), Err(UNFINISHED.into()));
            assert!(asked.lock().unwrap().is_empty());
        }
    }

    #[tokio::test]
    async fn an_older_joiner_is_refused_and_the_host_says_what_to_update() {
        let (host, mut client, _, asked) = hosting().await;
        let eph = Ephemeral::new(&nekko_remote::hello::os_random());
        say(&mut client, json!({ "t": "hi", "name": "MacBook", "pub": eph.public })).await;
        assert_eq!(hear(&mut client).await["t"], "no", "no key goes back");
        assert_eq!(host.await.unwrap(), Err(JOINER_OUTDATED.into()));
        assert!(asked.lock().unwrap().is_empty());
    }

    /// A joiner, and the host's end of its lobby driven by hand.
    async fn joining() -> (tokio::task::JoinHandle<Result<Value, String>>, Ws, String, Arc<Mutex<Vec<String>>>) {
        let relay = relay().await;
        let lobby = new_lobby();
        let agent = dial(format!("{relay}/relay?role=agent&room={lobby}")).await;
        tokio::time::sleep(Duration::from_millis(50)).await;
        let client = dial(format!("{relay}/relay?role=client&room={lobby}")).await;
        let seen: Arc<Mutex<Vec<String>>> = Arc::default();
        let (codes, l) = (seen.clone(), lobby.clone());
        let joined =
            tokio::spawn(async move { join(client, &l, "MacBook", move |c| codes.lock().unwrap().push(c)).await });
        (joined, agent, lobby, seen)
    }

    async fn answer(ws: &mut Ws, v: Value) {
        say(ws, json!({ "type": "d", "cid": "c1", "data": v.to_string() })).await;
    }

    #[tokio::test]
    async fn the_joiner_keeps_its_key_back_until_the_hosts_is_fixed() {
        let (joined, mut agent, lobby, seen) = joining().await;
        let (_, commit) = from_client(&hear(&mut agent).await.to_string()).unwrap();
        assert_eq!(commit["t"], "commit");
        assert!(commit.get("pub").is_none(), "{commit}");
        let random = nekko_remote::hello::os_random();
        let (first, later) = (Ephemeral::new(&random), Ephemeral::new(&random));
        answer(&mut agent, json!({ "t": "key", "v": 2, "pub": first.public })).await;
        let (_, reveal) = from_client(&hear(&mut agent).await.to_string()).unwrap();
        let (theirs, nonce) = (reveal["pub"].as_str().unwrap(), reveal["nonce"].as_str().unwrap());
        assert_eq!(commit["c"], commitment(&lobby, theirs, nonce));
        // A key sent after the reveal changes neither the code nor the session.
        answer(&mut agent, json!({ "t": "key", "v": 2, "pub": later.public })).await;
        let swapped = session(&later, theirs, &lobby).unwrap();
        let link = e2e::seal_with_iv(&swapped, &json!({ "pair": "X" }), e2e::random_iv());
        answer(&mut agent, json!({ "t": "link", "box": link })).await;
        assert!(joined.await.unwrap().unwrap_err().starts_with("The link didn't open."));
        assert_eq!(*seen.lock().unwrap(), [code(&lobby, &first.public, theirs)]);
    }

    #[tokio::test]
    async fn an_older_or_silent_host_gets_no_key_and_the_joiner_says_what_to_update() {
        for (says, want) in [(true, OUTDATED), (false, HOST_OUTDATED)] {
            let (joined, mut agent, _, seen) = joining().await;
            hear(&mut agent).await;
            if says {
                let eph = Ephemeral::new(&nekko_remote::hello::os_random());
                answer(&mut agent, json!({ "t": "hi", "pub": eph.public })).await;
            }
            assert_eq!(joined.await.unwrap(), Err(want.into()));
            assert!(seen.lock().unwrap().is_empty());
        }
    }
}
