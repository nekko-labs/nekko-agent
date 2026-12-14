//! Two profiles on one computer, each signed in to its own Nekko account
//! (decision 0131): two `Cloud`s, each with its own folder, vault, chats and
//! Relay account channel. Against stub APIs and a stub Relay on loopback.

use super::*;
use crate::vault::{FileVault, Vault};
use futures_util::{SinkExt, StreamExt};
use std::sync::atomic::Ordering;
use tokio_tungstenite::tungstenite::Message;

/// What a stub Nekko Cloud for one account saw.
#[derive(Default)]
struct Seen {
    paths: Vec<String>,
    ended_sessions: usize,
}

/// A stub Nekko Cloud for account `account` on key epoch 1. A sign-in with any
/// access token answers this account; `/v1/sync/pull` answers `pull` once.
async fn api(account: &'static str, pull: Option<Value>) -> (String, Arc<Mutex<Seen>>) {
    let seen = Arc::new(Mutex::new(Seen::default()));
    let pull = Arc::new(Mutex::new(pull));
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let log = seen.clone();
    let app = axum::Router::new().fallback(move |req: axum::extract::Request| {
        let (log, pull) = (log.clone(), pull.clone());
        async move {
            let path = req.uri().path().to_string();
            let delete = req.method() == axum::http::Method::DELETE;
            {
                let mut log = lock(&log);
                log.paths.push(path.clone());
                if delete && path == "/v1/auth/session" {
                    log.ended_sessions += 1;
                }
            }
            let me = json!({ "id": account, "email": format!("{account}@example.com"), "plan": "pro", "canSync": true, "features": { "cloud-relay": true } });
            let answer = match path.as_str() {
                "/v1/auth/session" if !delete => json!({ "token": format!("nk_{account}"), "account": me }),
                "/v1/auth/me" => json!({ "account": me }),
                "/v1/sync/state" => json!({ "currentKeyId": 1, "device": "dev-1", "devices": [] }),
                "/v1/sync/pull" => lock(&pull).take().unwrap_or(json!({ "objects": [], "next": 1, "more": false })),
                // The stub Relay reads the account from the ticket.
                "/v1/relay/ticket" => json!({ "ticket": format!("nkr1.{account}"), "renewAfterSeconds": 3600 }),
                _ => json!({}),
            };
            axum::response::Response::builder()
                .header("content-type", "application/json")
                .body(axum::body::Body::from(answer.to_string()))
                .unwrap()
        }
    });
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, seen)
}

/// The open account channels: the account each one is for, and its outbox.
type Sockets = Arc<Mutex<Vec<(String, tokio::sync::mpsc::UnboundedSender<String>)>>>;

/// A stub Relay: one account channel per ticket's account; `nudge` reaches
/// only the sockets of the account it names.
struct Relay {
    url: String,
    sockets: Sockets,
}

impl Relay {
    async fn start() -> Relay {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let sockets: Sockets = Arc::default();
        let held = sockets.clone();
        tokio::spawn(async move {
            while let Ok((tcp, _)) = listener.accept().await {
                let held = held.clone();
                tokio::spawn(async move {
                    let Ok(ws) = tokio_tungstenite::accept_async(tcp).await else { return };
                    let (mut sink, mut stream) = ws.split();
                    let Some(Ok(Message::Text(auth))) = stream.next().await else { return };
                    let auth: Value = serde_json::from_str(auth.as_str()).unwrap_or_default();
                    let Some(account) = auth["access"].as_str().and_then(|t| t.strip_prefix("nkr1.")) else { return };
                    let account = account.to_string();
                    let ready = json!({ "type": "ready", "dev": format!("{account}-computer"), "devices": [] });
                    if sink.send(Message::text(ready.to_string())).await.is_err() {
                        return;
                    }
                    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
                    lock(&held).push((account, tx));
                    loop {
                        tokio::select! {
                            out = rx.recv() => match out {
                                Some(text) => if sink.send(Message::text(text)).await.is_err() { return },
                                None => return,
                            },
                            msg = stream.next() => if !matches!(msg, Some(Ok(_))) { return },
                        }
                    }
                });
            }
        });
        Relay { url, sockets }
    }

    fn connected(&self, account: &str) -> bool {
        lock(&self.sockets).iter().any(|(a, _)| a == account)
    }

    fn nudge(&self, account: &str, topic: &str) {
        for (a, tx) in lock(&self.sockets).iter() {
            if a == account {
                let _ = tx.send(json!({ "type": "nudge", "topic": topic, "from": "phone" }).to_string());
            }
        }
    }
}

/// A profile's Nekko Cloud: `<profile>/cloud`, its own vault and chats.
fn profile(dir: &std::path::Path, api_url: String) -> (Arc<Cloud>, Arc<SessionStore>) {
    let cloud_dir = dir.join("cloud");
    std::fs::create_dir_all(&cloud_dir).unwrap();
    let sessions = Arc::new(SessionStore::new(dir));
    let cloud = Cloud::new(Options {
        dir: cloud_dir.clone(),
        api_url,
        device_label: "Test PC".into(),
        sessions: sessions.clone(),
        vault: Box::new(FileVault::new(cloud_dir.join("secrets.json"))),
        publish: Arc::new(|_| {}),
        busy: Arc::new(|_| false),
    });
    cloud.nudge_window_ms.store(0, Ordering::SeqCst);
    (cloud, sessions)
}

/// The same profile, already syncing at epoch 1 under `account` with `ring`.
fn synced(dir: &std::path::Path, api_url: String, account: &str, ring: &Keyring) -> (Arc<Cloud>, Arc<SessionStore>) {
    let cloud_dir = dir.join("cloud");
    std::fs::create_dir_all(&cloud_dir).unwrap();
    let state = json!({
        "account": { "id": account, "email": "x@example.com", "plan": "pro", "canSync": true, "cloudRelay": true },
        "enabled": true, "deviceId": "dev-1", "keyId": 1
    });
    std::fs::write(cloud_dir.join("state.json"), state.to_string()).unwrap();
    let vault = FileVault::new(cloud_dir.join("secrets.json"));
    vault.set("token", &format!("nk_{account}")).unwrap();
    vault.set("keyring:1", &b64_encode(&ring.to_bytes())).unwrap();
    profile(dir, api_url)
}

/// A chat sealed for `account`'s epoch 1, as `/v1/sync/pull` hands it out.
fn sealed_chat(ring: &Keyring, account: &str, id: &str, text: &str) -> Value {
    let chat = json!({ "id": id, "title": text, "messages": [{ "role": "user", "content": text }], "createdAt": 1.0, "updatedAt": 2.0 });
    let plain = json!({ "chat": chat }).to_string();
    let oid = object_id(ring, records::CHAT, id).unwrap();
    let blob = seal_record(ring, account, 1, records::CHAT, &oid, 1, plain.as_bytes()).unwrap();
    json!({ "objects": [{ "collection": "chat", "objectId": oid, "revision": 1, "keyId": 1, "blob": blob, "seq": 1 }], "next": 1, "more": false })
}

async fn until(what: &str, ok: impl Fn() -> bool) {
    for _ in 0..500 {
        if ok() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("timed out waiting for {what}");
}

fn pulls(seen: &Mutex<Seen>) -> usize {
    lock(seen).paths.iter().filter(|p| *p == "/v1/sync/pull").count()
}

#[tokio::test]
async fn a_nudge_for_one_profile_s_account_pulls_into_that_profile_only() {
    let (home_ring, work_ring) = (Keyring::generate(), Keyring::generate());
    let (home_dir, work_dir) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (home_url, home_seen) = api("u_home", None).await;
    let (work_url, work_seen) =
        api("u_work", Some(sealed_chat(&work_ring, "u_work", "s_from_work_phone", "work only"))).await;
    let (home, home_chats) = synced(home_dir.path(), home_url, "u_home", &home_ring);
    let (work, work_chats) = synced(work_dir.path(), work_url, "u_work", &work_ring);
    let relay = Relay::start().await;
    home.start_relay_channel(relay.url.clone());
    work.start_relay_channel(relay.url.clone());
    // Each profile's channel is its own account's: the ticket comes from its own sign-in.
    until("both account channels", || relay.connected("u_home") && relay.connected("u_work")).await;
    until("both ready", || home.relay.connected() && work.relay.connected()).await;
    // A channel coming up pulls once: let those settle first.
    until("the first pulls", || pulls(&home_seen) >= 1 && pulls(&work_seen) >= 1).await;
    tokio::time::sleep(Duration::from_millis(150)).await;
    let home_before = pulls(&home_seen);

    relay.nudge("u_work", "sync");
    until("the work chat", || work_chats.get("s_from_work_phone").is_some()).await;
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert!(home_chats.get("s_from_work_phone").is_none(), "the Work account's chat never reaches Home");
    assert_eq!(pulls(&home_seen), home_before, "Home's account was not nudged: Home did not pull");
    assert!(!lock(&home_seen).paths.iter().any(|p| p.contains("u_work")));
    assert!(std::fs::read_dir(home_dir.path().join("sessions")).map_or(true, |d| d.count() == 0));
}

#[tokio::test]
async fn a_sign_in_the_guard_refuses_keeps_nothing_and_ends_its_session() {
    let (dir_a, dir_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (url, seen) = api("u_shared", None).await;
    let (a, _) = profile(dir_a.path(), url.clone());
    let (b, _) = profile(dir_b.path(), url);
    // As the daemon wires it: an account another profile is signed in to is refused.
    let clouds: Arc<Mutex<Vec<std::sync::Weak<Cloud>>>> = Arc::default();
    for (cloud, me) in [(&a, 0usize), (&b, 1usize)] {
        let clouds = clouds.clone();
        cloud.set_account_guard(Arc::new(move |account: &str| {
            let others: Vec<Arc<Cloud>> =
                lock(&clouds).iter().enumerate().filter(|(i, _)| *i != me).filter_map(|(_, c)| c.upgrade()).collect();
            if others.iter().any(|c| c.signed_in_as().as_deref() == Some(account)) {
                return Err("another profile".into());
            }
            Ok(Box::new(()))
        }));
    }
    *lock(&clouds) = vec![Arc::downgrade(&a), Arc::downgrade(&b)];

    let status = a.finish_sign_in("access-a").await.unwrap();
    assert_eq!(status["signedIn"], true, "{status}");
    assert_eq!(a.signed_in_as().as_deref(), Some("u_shared"));
    let ended = lock(&seen).ended_sessions;

    let refused = b.finish_sign_in("access-b").await.unwrap_err();
    assert_eq!(refused, "another profile");
    assert_eq!(b.signed_in_as(), None);
    assert!(b.vault.get("token").is_none(), "no token is kept");
    assert!(lock(&b.state).account.is_none(), "no account is kept");
    assert_eq!(lock(&seen).ended_sessions, ended + 1, "the session it made is ended");
    assert_eq!(a.signed_in_as().as_deref(), Some("u_shared"), "the first profile keeps its sign-in");

    // Signed out there, the same account can sign in here.
    a.route("cloud:signOut", &[]).await.unwrap();
    assert_eq!(a.signed_in_as(), None, "signed out, the account is remembered but not in use");
    b.finish_sign_in("access-b").await.unwrap();
    assert_eq!(b.signed_in_as().as_deref(), Some("u_shared"));
}
