//! What an idle computer asks Nekko Cloud, against a stub API that counts calls per path: a timer
//! pass only pulls, and the account and sync state are read again on start, on a settings or
//! organizations nudge, when a pull meets a newer epoch, and every 10 minutes.

use super::*;
use crate::vault::{FileVault, Vault};
use std::collections::BTreeMap;
use std::sync::atomic::Ordering;

#[derive(Default)]
struct Calls(Mutex<BTreeMap<String, usize>>);

impl Calls {
    fn get(&self, path: &str) -> usize {
        lock(&self.0).get(path).copied().unwrap_or(0)
    }

    fn total(&self) -> usize {
        lock(&self.0).values().sum()
    }

    /// `(auth/me, sync/state, sync/pull)` so far.
    fn reads(&self) -> (usize, usize, usize) {
        (self.get("/v1/auth/me"), self.get("/v1/sync/state"), self.get("/v1/sync/pull"))
    }
}

/// A stub Nekko Cloud for a synced account on key epoch 1. `pull_answer` is what `/v1/sync/pull` says.
async fn stub(pull_answer: Arc<Mutex<Value>>) -> (String, Arc<Calls>) {
    let calls = Arc::new(Calls::default());
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let seen = calls.clone();
    let app = axum::Router::new().fallback(move |req: axum::extract::Request| {
        let (seen, pull_answer) = (seen.clone(), pull_answer.clone());
        async move {
            let path = req.uri().path().to_string();
            *lock(&seen.0).entry(path.clone()).or_default() += 1;
            let answer = match path.as_str() {
                "/v1/auth/me" => json!({ "account": { "id": "u1", "email": "a@b.c", "plan": "pro", "canSync": true,
                    "features": { "library-cloud": true } } }),
                "/v1/sync/state" => json!({ "currentKeyId": 1, "device": "dev-1", "devices": [] }),
                "/v1/sync/pull" => lock(&pull_answer).clone(),
                _ => json!({}),
            };
            axum::response::Response::builder()
                .header("content-type", "application/json")
                .body(axum::body::Body::from(answer.to_string()))
                .unwrap()
        }
    });
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, calls)
}

fn empty_pull() -> Arc<Mutex<Value>> {
    Arc::new(Mutex::new(json!({ "objects": [], "next": 0, "more": false })))
}

/// A computer with sync on at epoch 1, signed in with a token, and a keyring.
fn synced(dir: &std::path::Path, api_url: String) -> Arc<Cloud> {
    let cloud_dir = dir.join("cloud");
    std::fs::create_dir_all(&cloud_dir).unwrap();
    let state = json!({
        "account": { "id": "u1", "email": "a@b.c", "plan": "pro", "canSync": true },
        "enabled": true, "deviceId": "dev-1", "keyId": 1
    });
    std::fs::write(cloud_dir.join("state.json"), state.to_string()).unwrap();
    let vault = FileVault::new(cloud_dir.join("secrets.json"));
    vault.set("token", "nk_test").unwrap();
    vault.set("keyring:1", &b64_encode(&Keyring::generate().to_bytes())).unwrap();
    let cloud = Cloud::new(Options {
        dir: cloud_dir.clone(),
        api_url,
        device_label: "Test Mac".into(),
        sessions: Arc::new(SessionStore::new(dir)),
        vault: Box::new(FileVault::new(cloud_dir.join("secrets.json"))),
        publish: Arc::new(|_| {}),
        busy: Arc::new(|_| false),
    });
    // Nudge passes start at once in tests.
    cloud.nudge_window_ms.store(0, Ordering::SeqCst);
    cloud
}

/// Wait (briefly) for a background pass to make `n` pulls in all.
async fn pulls_reach(calls: &Calls, n: usize) {
    for _ in 0..200 {
        if calls.get("/v1/sync/pull") >= n {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    // And a moment more, for a pass that would wrongly make extra calls.
    tokio::time::sleep(Duration::from_millis(100)).await;
}

fn frame(v: Value) -> String {
    v.to_string()
}

#[tokio::test]
async fn the_first_pass_reads_in_full_and_an_idle_pass_after_it_is_one_call() {
    let (url, calls) = stub(empty_pull()).await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = synced(dir.path(), url);
    cloud.sync_quick().await.unwrap();
    assert_eq!(calls.reads(), (1, 1, 1), "on start: account, state, pull");
    let before = calls.total();
    for _ in 0..5 {
        cloud.sync_quick().await.unwrap();
    }
    assert_eq!(calls.total() - before, 5, "an idle timer pass is one call: the pull");
    assert_eq!(calls.reads(), (1, 1, 6));
}

#[tokio::test]
async fn a_user_action_reads_in_full() {
    let (url, calls) = stub(empty_pull()).await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = synced(dir.path(), url);
    cloud.sync_quick().await.unwrap();
    cloud.sync_once().await.unwrap();
    assert_eq!(calls.reads(), (2, 2, 2));
}

#[tokio::test]
async fn a_nudge_triggers_a_pull_and_nothing_else() {
    let (url, calls) = stub(empty_pull()).await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = synced(dir.path(), url);
    cloud.sync_quick().await.unwrap();
    let nudge = |topic: &str| frame(json!({ "type": "nudge", "topic": topic, "from": "phone" }));
    cloud.on_relay_frame(&nudge("sync"));
    pulls_reach(&calls, 2).await;
    assert_eq!(calls.reads(), (1, 1, 2));
    cloud.on_relay_frame(&nudge("library"));
    pulls_reach(&calls, 3).await;
    assert_eq!(calls.reads(), (1, 1, 3));
    cloud.on_relay_frame(&nudge("fleet"));
    pulls_reach(&calls, 4).await;
    assert_eq!(calls.reads(), (1, 1, 3), "a fleet nudge isn't for sync");
}

#[tokio::test]
async fn a_burst_of_nudges_is_one_pass() {
    let (url, calls) = stub(empty_pull()).await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = synced(dir.path(), url);
    cloud.sync_quick().await.unwrap();
    cloud.nudge_window_ms.store(200, Ordering::SeqCst);
    for _ in 0..8 {
        cloud.on_relay_frame(&frame(json!({ "type": "nudge", "topic": "sync", "from": "phone" })));
    }
    pulls_reach(&calls, 2).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(calls.get("/v1/sync/pull"), 2, "one pull for the first pass and one for the whole burst");
}

#[tokio::test]
async fn a_settings_or_organizations_nudge_reads_in_full() {
    for topic in ["settings", "orgs"] {
        let (url, calls) = stub(empty_pull()).await;
        let dir = tempfile::tempdir().unwrap();
        let cloud = synced(dir.path(), url);
        cloud.sync_quick().await.unwrap();
        cloud.on_relay_frame(&frame(json!({ "type": "nudge", "topic": topic, "from": "phone" })));
        pulls_reach(&calls, 2).await;
        assert_eq!(calls.reads(), (2, 2, 2), "{topic}");
        // And the want was used up: the next timer pass is a pull again.
        cloud.sync_quick().await.unwrap();
        assert_eq!(calls.reads(), (2, 2, 3), "{topic}");
    }
}

#[tokio::test]
async fn coming_back_on_the_channel_pulls_and_slows_the_timer_to_a_safety_poll() {
    let (url, calls) = stub(empty_pull()).await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = synced(dir.path(), url);
    cloud.sync_quick().await.unwrap();
    assert!(!cloud.relay.connected());
    cloud.on_relay_frame(&frame(json!({ "type": "ready", "dev": "mac", "devices": [] })));
    assert!(cloud.relay.connected());
    pulls_reach(&calls, 2).await;
    assert_eq!(calls.reads(), (1, 1, 2), "ready pulls what was nudged while the channel was down");
    assert_eq!(pace::poll_interval(cloud.relay.connected(), Duration::from_secs(60)), Duration::from_secs(300));
}

#[tokio::test]
async fn a_newer_epoch_in_a_pull_still_reads_the_account_and_state() {
    let newer = json!({ "objects": [{ "keyId": 2, "seq": 1, "collection": "chat", "objectId": "x", "revision": 1, "blob": "" }],
                        "next": 1, "more": false });
    let pull = Arc::new(Mutex::new(newer));
    let (url, calls) = stub(pull.clone()).await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = synced(dir.path(), url);
    // A full read is already done, so only the pull's own finding can cause another.
    cloud.sync_once().await.unwrap();
    let before = calls.reads();
    *lock(&pull) = json!({ "objects": [], "next": 0, "more": false });
    cloud.sync_quick().await.unwrap();
    assert_eq!(calls.reads(), (before.0, before.1, before.2 + 1), "quiet again: one call");
    *lock(&pull) = json!({ "objects": [{ "keyId": 2, "seq": 1, "collection": "chat", "objectId": "x", "revision": 1, "blob": "" }],
                           "next": 1, "more": false });
    let before = calls.reads();
    let _ = cloud.sync_quick().await;
    let after = calls.reads();
    assert!(
        after.0 > before.0 && after.1 > before.1,
        "the newer epoch sent it to read the account and state again: {before:?} {after:?}"
    );
}

#[tokio::test]
async fn the_full_read_happens_again_after_ten_minutes() {
    let (url, calls) = stub(empty_pull()).await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = synced(dir.path(), url);
    cloud.sync_quick().await.unwrap();
    cloud.sync_quick().await.unwrap();
    assert_eq!(calls.reads(), (1, 1, 2));
    // Let 11 minutes pass since the last full read.
    lock(&cloud.full_read).advance(Duration::from_secs(11 * 60));
    cloud.sync_quick().await.unwrap();
    assert_eq!(calls.reads(), (2, 2, 3));
    cloud.sync_quick().await.unwrap();
    assert_eq!(calls.reads(), (2, 2, 4), "and quiet again");
}

#[tokio::test]
async fn a_new_sign_in_reads_in_full() {
    let (url, calls) = stub(empty_pull()).await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = synced(dir.path(), url);
    cloud.sync_quick().await.unwrap();
    cloud.vault.set("token", "nk_other").unwrap();
    cloud.sync_quick().await.unwrap();
    assert_eq!(calls.reads().0, 2);
}

#[tokio::test]
async fn a_file_a_reply_made_is_sent_at_once_and_keeps_what_the_app_said_of_it() {
    let (url, calls) = stub(empty_pull()).await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = synced(dir.path(), url);
    cloud.sync_quick().await.unwrap();
    let path = dir.path().join("a-design.html").to_string_lossy().into_owned();
    std::fs::write(&path, "<h1>hi</h1>").unwrap();
    let made = |title: &str| state::LibraryFile {
        path: path.clone(),
        title: title.into(),
        kind: "design".into(),
        ..Default::default()
    };
    let before = calls.total();
    let _ = cloud.note_files(vec![made("From the app")]).await;
    assert!(calls.get("/v1/sync/push") >= 1, "sent without waiting for the timer");
    assert!(calls.total() > before);
    let _ = cloud.note_files(vec![made("From the reply")]).await;
    assert_eq!(lock(&cloud.state).library_files[&path].title, "From the app");

    // The original goes, the chat's copy doesn't: the file stays listed and is not deleted there.
    let copy = dir.path().join("kept.html");
    std::fs::copy(&path, &copy).unwrap();
    let original = std::fs::metadata(&path).unwrap().modified().unwrap();
    std::fs::File::options().write(true).open(&copy).unwrap().set_modified(original).unwrap();
    let find = copy.clone();
    cloud.set_kept_files(Arc::new(move |_| find.is_file().then(|| find.clone())));
    std::fs::remove_file(&path).unwrap();
    // As a push the service accepted leaves it.
    let at = original.duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as f64;
    let key_id = cloud.key_id();
    let sent = LibrarySynced { modified_at: at, size: 11, key_id, digest: "d".into(), ..Default::default() };
    let _ = cloud.edit(|s| {
        s.library.insert(path.clone(), sent);
    });
    let pushes = calls.get("/v1/sync/push");
    cloud.push_library("nk_token").await.unwrap();
    assert!(lock(&cloud.state).library_files.contains_key(&path));
    assert!(!lock(&cloud.state).library[&path].deleted);
    assert_eq!(calls.get("/v1/sync/push"), pushes, "the same file is not sent again");
    // The chat is deleted, and its copy with it.
    std::fs::remove_file(&copy).unwrap();
    let _ = cloud.push_library("nk_token").await;
    assert!(calls.get("/v1/sync/push") > pushes, "and now it is deleted there");
    assert!(!lock(&cloud.state).library_files.contains_key(&path));

    // Library sync off on this computer: nothing is listed and nothing is asked.
    let _ = cloud.edit(|s| {
        s.library_files.clear();
        s.enabled = false;
    });
    let before = calls.total();
    cloud.note_files(vec![made("Private")]).await.unwrap();
    assert!(lock(&cloud.state).library_files.is_empty());
    assert_eq!(calls.total(), before);
}

#[tokio::test]
async fn picker_gate_limits_rejections_but_not_withdrawal_or_a_new_session() {
    let calls = Arc::new(Calls::default());
    let seen = calls.clone();
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let app = axum::Router::new().fallback(move |req: axum::extract::Request| {
        let seen = seen.clone();
        async move {
            let key = format!("{} {}", req.method(), req.uri().path());
            let n = *lock(&seen.0).entry(key.clone()).and_modify(|n| *n += 1).or_insert(1);
            let (status, value) = match key.as_str() {
                "GET /v1/auth/me" => (200, json!({"account":{"features":{"ci-fleet":n > 1}}})),
                "PUT /v1/runners/presence" if n == 1 => (404, json!({"error":"not-found"})),
                _ => (200, json!({})),
            };
            axum::response::Response::builder()
                .status(status)
                .header("content-type", "application/json")
                .body(axum::body::Body::from(value.to_string()))
                .unwrap()
        }
    });
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let dir = tempfile::tempdir().unwrap();
    let cloud = synced(dir.path(), url);
    let beat = || cloud.runner_presence(Some(json!({"runners":[]})));
    for _ in 0..2 {
        assert!(beat().await.unwrap_err().contains("isn't available"));
    }
    assert_eq!(calls.total(), 1);
    lock(&cloud.live).picker_gate.as_mut().unwrap().0.mark("nk_test", Instant::now() - Duration::from_secs(301));
    for _ in 0..2 {
        assert!(beat().await.unwrap_err().contains("isn't available"));
    }
    assert_eq!(calls.get("PUT /v1/runners/presence"), 1);
    cloud.runner_presence(None).await.unwrap();
    assert_eq!(calls.get("DELETE /v1/runners/presence"), 1);
    cloud.vault.set("token", "nk_next").unwrap();
    beat().await.unwrap();
    beat().await.unwrap();
    assert_eq!(calls.get("GET /v1/auth/me"), 3);
    assert_eq!(calls.get("PUT /v1/runners/presence"), 3);
}
