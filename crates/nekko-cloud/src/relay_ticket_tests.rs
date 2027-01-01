//! #5117: a Relay ticket the relay refuses is dropped from the cache and a fresh one
//! dialled, long before its scheduled renewal. A real `Cloud` against a stub API that
//! counts tickets, a real relay agent wired as the daemon wires it, and a stub relay.

use super::*;
use crate::vault::{FileVault, Vault};
use futures_util::{SinkExt, StreamExt};
use std::sync::atomic::{AtomicUsize, Ordering};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;

const ROOM: &str = "a1b2c3d4e5f60718";
const REFUSED: &str = "Nekko Cloud Relay ticket refused";

/// A stub Nekko Cloud that issues `nkr1.t1`, `nkr1.t2`, ..., each to be renewed in an hour.
async fn api() -> (String, Arc<AtomicUsize>) {
    let issued = Arc::new(AtomicUsize::new(0));
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let count = issued.clone();
    let app = axum::Router::new().fallback(move |req: axum::extract::Request| {
        let count = count.clone();
        async move {
            let answer = if req.uri().path() == "/v1/relay/ticket" {
                let n = count.fetch_add(1, Ordering::SeqCst) + 1;
                json!({ "ticket": format!("nkr1.t{n}"), "renewAfterSeconds": 3600 })
            } else {
                json!({})
            };
            axum::response::Response::builder()
                .header("content-type", "application/json")
                .body(axum::body::Body::from(answer.to_string()))
                .unwrap()
        }
    });
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, issued)
}

fn signed_in(dir: &std::path::Path, api_url: String) -> Arc<Cloud> {
    let cloud_dir = dir.join("cloud");
    std::fs::create_dir_all(&cloud_dir).unwrap();
    FileVault::new(cloud_dir.join("secrets.json")).set("token", "nk_test").unwrap();
    Cloud::new(Options {
        dir: cloud_dir.clone(),
        api_url,
        device_label: "Test Mac".into(),
        sessions: Arc::new(SessionStore::new(dir)),
        vault: Box::new(FileVault::new(cloud_dir.join("secrets.json"))),
        publish: Arc::new(|_| {}),
        busy: Arc::new(|_| false),
    })
}

/// The agent's tickets, as `nekkod::fleet::relay_tickets` hands them out.
fn access(cloud: Arc<Cloud>) -> nekko_remote::socket::Access {
    Arc::new(move |refused: Option<String>| {
        let cloud = cloud.clone();
        Box::pin(async move {
            if let Some(t) = refused {
                cloud.refused_relay_ticket("agent", Some(ROOM), &t);
            }

            let (ticket, renew_after) = cloud.relay_ticket("agent", Some(ROOM)).await?;
            Ok(nekko_remote::socket::AccessTicket { ticket, renew_after })
        })
    })
}

/// One dial the stub relay saw: the ticket presented, when, and when the relay ended it.
#[derive(Debug, Clone)]
struct Dial {
    ticket: String,
    at: Instant,
    ended: Option<Instant>,
}

/// What the stub relay does with each dial, in order.
#[derive(Clone, Copy)]
enum Answer {
    /// Drop the socket with no close frame: a transport error.
    Drop,
    /// Close 4003, as the relay does for a ticket it won't take.
    Refuse,
    /// Let it in (`access-ok`), then refuse it after a moment, as after a relay restart.
    TakeThenRefuse,
    /// Let it in and hold it.
    Take,
}

async fn relay(script: Vec<Answer>) -> (String, Arc<Mutex<Vec<Dial>>>) {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("ws://{}", listener.local_addr().unwrap());
    let dials: Arc<Mutex<Vec<Dial>>> = Arc::default();
    let seen = dials.clone();
    tokio::spawn(async move {
        for answer in script {
            let Ok((tcp, _)) = listener.accept().await else { return };
            let query = Arc::new(Mutex::new(String::new()));
            let q = query.clone();
            #[allow(clippy::result_large_err)] // tungstenite requires its response type in the callback.
            let capture = move |req: &Request, res: Response| {
                *lock(&q) = req.uri().query().unwrap_or_default().to_string();
                Ok(res)
            };
            let Ok(mut ws) = tokio_tungstenite::accept_hdr_async(tcp, capture).await else { return };
            let ticket = lock(&query).split("access=").nth(1).unwrap_or_default().to_string();
            let i = {
                let mut d = lock(&seen);
                d.push(Dial { ticket, at: Instant::now(), ended: None });
                d.len() - 1
            };
            let refuse = Message::Close(Some(CloseFrame { code: CloseCode::from(4003), reason: REFUSED.into() }));
            let ok = Message::text(json!({ "type": "access-ok", "expiresAt": "2099-01-01T00:00:00.000Z" }).to_string());
            match answer {
                Answer::Drop => drop(ws),
                Answer::Refuse => {
                    ws.send(refuse).await.unwrap();
                    // Drain the close handshake so unread frames cannot reset the socket on Windows.
                    tokio::spawn(async move { while ws.next().await.is_some() {} });
                }
                Answer::TakeThenRefuse => {
                    let _ = ws.send(ok).await;
                    tokio::time::sleep(Duration::from_millis(300)).await;
                    ws.send(refuse).await.unwrap();
                    // Drain the close handshake so unread frames cannot reset the socket on Windows.
                    tokio::spawn(async move { while ws.next().await.is_some() {} });
                }
                Answer::Take => {
                    let _ = ws.send(ok).await;
                    tokio::spawn(async move { while ws.next().await.is_some() {} });
                }
            }
            lock(&seen)[i].ended = Some(Instant::now());
        }
    });
    (url, dials)
}

async fn until(what: &str, ok: impl Fn() -> bool) {
    for _ in 0..6000 {
        if ok() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("timed out waiting for {what}");
}

#[tokio::test]
async fn a_refused_cached_ticket_is_replaced_once_and_the_agent_reconnects_before_renewal() {
    let dir = tempfile::tempdir().unwrap();
    let (api_url, issued) = api().await;
    let cloud = signed_in(dir.path(), api_url);

    // An otherwise valid ticket, cached for an hour.
    let (seeded, _) = cloud.relay_ticket("agent", Some(ROOM)).await.unwrap();
    assert_eq!((seeded.as_str(), issued.load(Ordering::SeqCst)), ("nkr1.t1", 1));

    let (relay_url, dials) = relay(vec![Answer::Drop, Answer::Refuse, Answer::TakeThenRefuse, Answer::Take]).await;
    let (_events, rx) = tokio::sync::mpsc::unbounded_channel();
    let agent = nekko_remote::RelayAgent::spawn(
        &tokio::runtime::Handle::current(),
        nekko_remote::socket::Spawn {
            url: format!("{relay_url}/relay?role=agent&room={ROOM}&key=k"),
            access: Some(access(cloud.clone())),
            secret: "secret".into(),
            room: ROOM.into(),
            host_key: nekko_remote::proof::new_key(&nekko_remote::hello::os_random()),
            verify: Arc::new(|_| json!({ "type": "denied" })),
            dispatch: Arc::new(|_, _, _| Box::pin(async { Err("unused".into()) })),
            events: rx,
            terminals: nekko_remote::PhoneTerminals::new(),
            summaries: None,
            pending: None,
        },
    );

    // The room key is derived first (PBKDF2, slow in a debug build).
    until("the fourth dial", || lock(&dials).len() == 4).await;
    let d = lock(&dials).clone();
    let tickets: Vec<&str> = d.iter().map(|d| d.ticket.as_str()).collect();

    // A dropped socket keeps its ticket; the refused one is never presented again.
    assert_eq!(tickets, ["nkr1.t1", "nkr1.t1", "nkr1.t2", "nkr1.t3"]);
    assert_eq!(issued.load(Ordering::SeqCst), 3, "one fresh ticket per refusal, none for the drop");

    // The fresh ticket is dialled at the usual 2 s redial, not at renewal in an hour. After the
    // relay took it (`access-ok`), the next refusal starts over at 2 s rather than backing off.
    let gap = |i: usize| d[i].at.duration_since(d[i - 1].ended.unwrap());
    assert!(gap(2) < Duration::from_millis(3500), "first refusal: {:?}", gap(2));
    assert!(gap(3) < Duration::from_millis(3500), "after a ticket was taken: {:?}", gap(3));

    until("online", || nekko_remote::service::LinkHandle::is_online(&agent)).await;
    nekko_remote::service::LinkHandle::stop(&agent);
}

#[tokio::test]
async fn a_refusal_drops_only_the_ticket_it_names_and_caching_goes_on() {
    let dir = tempfile::tempdir().unwrap();
    let (api_url, issued) = api().await;
    let cloud = signed_in(dir.path(), api_url);
    let ticket = || cloud.relay_ticket("agent", Some(ROOM));

    assert_eq!(ticket().await.unwrap().0, "nkr1.t1");
    assert_eq!(ticket().await.unwrap().0, "nkr1.t1", "kept until renewal");

    cloud.refused_relay_ticket("agent", Some(ROOM), "nkr1.t0");
    cloud.refused_relay_ticket("agent", Some("ffffffffffffffff"), "nkr1.t1");
    assert_eq!(ticket().await.unwrap().0, "nkr1.t1", "a stale ticket or another room's");
    assert_eq!(issued.load(Ordering::SeqCst), 1);

    cloud.refused_relay_ticket("agent", Some(ROOM), "nkr1.t1");
    assert_eq!(ticket().await.unwrap().0, "nkr1.t2");
    cloud.refused_relay_ticket("agent", Some(ROOM), "nkr1.t1");
    assert_eq!(ticket().await.unwrap().0, "nkr1.t2", "a late report keeps the newer ticket");
    assert_eq!(issued.load(Ordering::SeqCst), 2);
}
