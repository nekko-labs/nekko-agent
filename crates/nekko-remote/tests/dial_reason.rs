//! #5161: a relay the computer can't reach says why, naming the host, instead
//! of "relay disconnected (code 1006)". A socket that opened and then dropped
//! still says what it said before.
use nekko_remote::{LinkHandle, RelayAgent, Spawn, hello, proof};
use serde_json::json;
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpListener;

fn spawn(url: String) -> RelayAgent {
    let (_events, rx) = tokio::sync::mpsc::unbounded_channel();
    std::mem::forget(_events);
    RelayAgent::spawn(
        &tokio::runtime::Handle::current(),
        Spawn {
            url,
            access: None,
            secret: "secret".into(),
            room: "room".into(),
            host_key: proof::new_key(&hello::os_random()),
            verify: Arc::new(|_| json!({ "type": "denied" })),
            dispatch: Arc::new(|_, _, _| Box::pin(async { Err("unused".into()) })),
            events: rx,
            terminals: nekko_remote::PhoneTerminals::new(),
            summaries: None,
            pending: None,
        },
    )
}

/// The room key is derived first (PBKDF2, slow in a debug build), then the relay dialed.
async fn first_error(agent: &RelayAgent) -> String {
    tokio::time::timeout(Duration::from_secs(40), async {
        loop {
            if let Some(e) = agent.last_error() {
                return e;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("a reason within 40 s")
}

#[tokio::test]
async fn a_relay_name_that_does_not_resolve_is_named() {
    let agent = spawn("ws://relay.nekko.invalid/relay?role=agent&room=room&key=k".into());

    assert_eq!(first_error(&agent).await, "Can't find relay.nekko.invalid");
    assert!(!agent.is_online());
    agent.stop();
}

#[tokio::test]
async fn a_relay_that_refuses_is_named() {
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let agent = spawn(format!("ws://127.0.0.1:{port}/relay?role=agent&room=room&key=k"));

    assert_eq!(first_error(&agent).await, "127.0.0.1 refused the connection");
    agent.stop();
}

#[tokio::test]
async fn a_socket_that_opened_and_dropped_says_what_it_did_before() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let agent = spawn(format!("ws://{}/relay?role=agent&room=room&key=k", listener.local_addr().unwrap()));
    let (tcp, _) = tokio::time::timeout(Duration::from_secs(40), listener.accept()).await.unwrap().unwrap();
    let ws = tokio_tungstenite::accept_async(tcp).await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        while !agent.is_online() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();

    // Gone without a close frame, as a network drop is.
    drop(ws);

    assert_eq!(first_error(&agent).await, "relay disconnected (code 1006)");
    agent.stop();
}
