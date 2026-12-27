//! A pulled page saves `state.json` once, however many records it brings: the file holds the whole
//! account's bookkeeping, so saving it per record made a first sync take minutes.

use super::*;
use crate::vault::{FileVault, Vault};
use std::sync::atomic::Ordering;

const ACCOUNT: &str = "u1";

/// `pages` pages of `per_page` chats each, sealed for epoch 1, as `/v1/sync/pull` hands them out.
fn pages(ring: &Keyring, pages: usize, per_page: usize, text: &str) -> Vec<Value> {
    (0..pages)
        .map(|p| {
            let objects: Vec<Value> = (0..per_page)
                .map(|i| {
                    let seq = p * per_page + i + 1;
                    let id = format!("s_pulled_{seq}");
                    let chat = json!({ "id": id, "title": id, "messages": [{ "role": "user", "content": text }], "createdAt": 1.0, "updatedAt": 2.0 });
                    let plain = json!({ "chat": chat }).to_string();
                    let oid = object_id(ring, records::CHAT, &id).unwrap();
                    let blob = seal_record(ring, ACCOUNT, 1, records::CHAT, &oid, 1, plain.as_bytes()).unwrap();
                    json!({ "collection": "chat", "objectId": oid, "revision": 1, "keyId": 1, "blob": blob, "seq": seq })
                })
                .collect();
            json!({ "objects": objects, "next": (p + 1) * per_page, "more": p + 1 < pages })
        })
        .collect()
}

/// A stub Nekko Cloud that answers each pull with the page after `since`.
async fn stub(pages: Vec<Value>, per_page: usize) -> String {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let pages = Arc::new(pages);
    let app = axum::Router::new().fallback(move |req: axum::extract::Request| {
        let pages = pages.clone();
        async move {
            let since = req
                .uri()
                .query()
                .and_then(|q| q.split('&').find_map(|p| p.strip_prefix("since=")))
                .and_then(|n| n.parse::<usize>().ok())
                .unwrap_or(0);
            let answer = match req.uri().path() {
                "/v1/sync/pull" => pages
                    .get(since / per_page)
                    .map(Value::to_string)
                    .unwrap_or_else(|| json!({ "objects": [], "next": since, "more": false }).to_string()),
                _ => "{}".into(),
            };
            axum::response::Response::builder()
                .header("content-type", "application/json")
                .body(axum::body::Body::from(answer))
                .unwrap()
        }
    });
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    url
}

/// A computer syncing at epoch 1 that already knows `known` chats.
fn synced(dir: &std::path::Path, api_url: String, ring: &Keyring, known: usize) -> Arc<Cloud> {
    let cloud_dir = dir.join("cloud");
    std::fs::create_dir_all(&cloud_dir).unwrap();
    let mut state: State = serde_json::from_value(json!({
        "account": { "id": ACCOUNT, "email": "a@b.c", "plan": "pro", "canSync": true },
        "enabled": true, "deviceId": "dev-1", "keyId": 1
    }))
    .unwrap();
    for i in 0..known {
        let hash = format!("{i:064x}");
        state.revisions.insert(hash.clone(), 1);
        state.chats.insert(
            format!("s_known_{i}"),
            Synced {
                updated_at: 1.0,
                project_key: None,
                digest: hash,
                deleted: false,
                key_id: 1,
                homed: true,
                foreign: false,
                pictured: true,
                pictures: Vec::new(),
            },
        );
    }
    state.save(&cloud_dir).unwrap();
    let vault = FileVault::new(cloud_dir.join("secrets.json"));
    vault.set("token", "nk_test").unwrap();
    vault.set("keyring:1", &b64_encode(&ring.to_bytes())).unwrap();
    Cloud::new(Options {
        dir: cloud_dir.clone(),
        api_url,
        device_label: "Test PC".into(),
        sessions: Arc::new(SessionStore::new(dir)),
        vault: Box::new(FileVault::new(cloud_dir.join("secrets.json"))),
        publish: Arc::new(|_| {}),
        busy: Arc::new(|_| false),
    })
}

fn saves(cloud: &Cloud) -> usize {
    cloud.saves.load(Ordering::SeqCst)
}

#[tokio::test]
async fn a_pulled_page_saves_once_and_leaves_everything_it_brought_on_disk() {
    let ring = Keyring::generate();
    let url = stub(pages(&ring, 2, 30, "hello"), 30).await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = synced(dir.path(), url, &ring, 0);
    let before = saves(&cloud);
    assert!(cloud.pull("nk_test").await.unwrap());
    assert_eq!(saves(&cloud) - before, 2, "one save for each of the two pages");

    let on_disk = State::load(&dir.path().join("cloud"));
    assert_eq!((on_disk.cursor, on_disk.chats.len(), on_disk.revisions.len()), (60, 60, 60));
    let chats = SessionStore::new(dir.path());
    assert!((1..=60).all(|n| chats.get(&format!("s_pulled_{n}")).is_some()), "every chat arrived");
}

#[tokio::test]
async fn a_page_pulled_again_after_a_stop_before_its_save_ends_the_same() {
    let ring = Keyring::generate();
    let url = stub(pages(&ring, 1, 20, "hello"), 20).await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = synced(dir.path(), url.clone(), &ring, 0);
    let state_file = dir.path().join("cloud").join("state.json");
    let unsaved = std::fs::read(&state_file).unwrap();
    cloud.pull("nk_test").await.unwrap();
    drop(cloud);
    // The chats were written, the state that says so was not.
    std::fs::write(&state_file, unsaved).unwrap();
    let again = Cloud::new(Options {
        dir: dir.path().join("cloud"),
        api_url: url,
        device_label: "Test PC".into(),
        sessions: Arc::new(SessionStore::new(dir.path())),
        vault: Box::new(FileVault::new(dir.path().join("cloud").join("secrets.json"))),
        publish: Arc::new(|_| {}),
        busy: Arc::new(|_| false),
    });
    again.pull("nk_test").await.unwrap();
    let on_disk = State::load(&dir.path().join("cloud"));
    assert_eq!((on_disk.cursor, on_disk.chats.len(), on_disk.revisions.len()), (20, 20, 20));
    assert_eq!(again.sessions.list().len(), 20, "no chat twice");
}

#[test]
fn held_edits_are_saved_when_the_work_fails_and_later_edits_save_at_once() {
    let ring = Keyring::generate();
    let dir = tempfile::tempdir().unwrap();
    let cloud = synced(dir.path(), "http://127.0.0.1:9".into(), &ring, 0);
    let cloud_dir = dir.path().join("cloud");
    let before = saves(&cloud);
    let failed: Result<(), String> = cloud.saving_once(|| {
        cloud.edit(|s| s.cursor = 7)?;
        assert_eq!(saves(&cloud), before, "held");
        Err("stopped".into())
    });
    assert_eq!(failed.unwrap_err(), "stopped");
    assert_eq!(State::load(&cloud_dir).cursor, 7, "what was applied before the failure is kept");
    cloud.edit(|s| s.cursor = 8).unwrap();
    assert_eq!(State::load(&cloud_dir).cursor, 8, "the hold ended with the work");
}

/// `cargo test -p nekko-cloud --release pull_speed -- --ignored --nocapture`
#[tokio::test]
#[ignore = "a measurement, not a check"]
async fn pull_speed() {
    const PAGES: usize = 3;
    let ring = Keyring::generate();
    let url = stub(pages(&ring, PAGES, 200, &"word ".repeat(2000)), 200).await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = synced(dir.path(), url, &ring, 21_000);
    let bytes = std::fs::metadata(dir.path().join("cloud").join("state.json")).unwrap().len();
    let start = Instant::now();
    cloud.pull("nk_test").await.unwrap();
    let took = start.elapsed();
    eprintln!(
        "state.json {:.1} MB, {PAGES} pages of 200 chats: {:.0} ms a page, {} saves",
        bytes as f64 / 1e6,
        took.as_secs_f64() * 1000.0 / PAGES as f64,
        saves(&cloud)
    );
}
