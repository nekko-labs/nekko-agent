//! `sync:devices`: the Nekko Cloud page reads the device list every few seconds while
//! it is open, so a device that asks to join shows up without a Sync now (#4031).
//! One call per read, and a status published only when the list changed.

use nekko_cloud::vault::{FileVault, Vault};
use nekko_cloud::{Cloud, Options};
use nekko_store::SessionStore;
use serde_json::{Value, json};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

/// A stub Nekko Cloud: counts calls by path and answers `/v1/sync/state` with `devices`.
async fn stub(devices: Arc<Mutex<Value>>) -> (String, Arc<Mutex<Vec<String>>>) {
    stub_held(devices, Arc::new(tokio::sync::Mutex::new(()))).await
}

/// Like `stub`, but `/v1/sync/state` answers only while `hold` is free.
async fn stub_held(devices: Arc<Mutex<Value>>, hold: Arc<tokio::sync::Mutex<()>>) -> (String, Arc<Mutex<Vec<String>>>) {
    let paths = Arc::new(Mutex::new(Vec::new()));
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let seen = paths.clone();
    let app = axum::Router::new().fallback(move |req: axum::extract::Request| {
        let (seen, devices, hold) = (seen.clone(), devices.clone(), hold.clone());
        async move {
            let path = req.uri().path().to_string();
            seen.lock().unwrap().push(path.clone());
            if path == "/v1/sync/state" {
                drop(hold.lock().await);
            }

            let answer = json!({ "devices": devices.lock().unwrap().clone() });
            axum::response::Response::builder()
                .header("content-type", "application/json")
                .body(axum::body::Body::from(answer.to_string()))
                .unwrap()
        }
    });
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, paths)
}

fn signed_in(dir: &std::path::Path, api_url: String, published: Arc<AtomicUsize>) -> Arc<Cloud> {
    let cloud_dir = dir.join("cloud");
    std::fs::create_dir_all(&cloud_dir).unwrap();
    FileVault::new(cloud_dir.join("secrets.json")).set("token", "nk_test").unwrap();
    Cloud::new(Options {
        dir: cloud_dir.clone(),
        api_url,
        device_label: "Test Mac".into(),
        sessions: Arc::new(SessionStore::new(dir)),
        vault: Box::new(FileVault::new(cloud_dir.join("secrets.json"))),
        publish: Arc::new(move |_| {
            published.fetch_add(1, Ordering::SeqCst);
        }),
        busy: Arc::new(|_| false),
    })
}

fn phone(tag: Option<&str>) -> Value {
    json!({ "id": "00000000-0000-4000-8000-000000000002", "label": "iPhone", "publicKey": null, "joinTag": tag, "revokedAt": null })
}

#[tokio::test]
async fn a_device_asking_to_join_shows_up_on_the_next_read() {
    let devices = Arc::new(Mutex::new(json!([])));
    let (url, paths) = stub(devices.clone()).await;
    let published = Arc::new(AtomicUsize::new(0));
    let dir = tempfile::tempdir().unwrap();
    let cloud = signed_in(dir.path(), url, published.clone());

    let status = cloud.route("sync:devices", &[]).await.unwrap();
    assert_eq!(status["sync"]["devices"], json!([]));

    *devices.lock().unwrap() = json!([phone(Some("dGFn"))]);
    let status = cloud.route("sync:devices", &[]).await.unwrap();
    assert_eq!(status["sync"]["devices"][0]["askedToJoin"], true);
    assert_eq!(status["sync"]["devices"][0]["label"], "iPhone");

    let paths = paths.lock().unwrap().clone();
    assert_eq!(paths, vec!["/v1/sync/state", "/v1/sync/state"], "the device list only, never the account");
}

#[tokio::test]
async fn the_status_is_published_only_when_the_list_changed() {
    let devices = Arc::new(Mutex::new(json!([phone(None)])));
    let (url, _) = stub(devices.clone()).await;
    let published = Arc::new(AtomicUsize::new(0));
    let dir = tempfile::tempdir().unwrap();
    let cloud = signed_in(dir.path(), url, published.clone());

    cloud.route("sync:devices", &[]).await.unwrap();
    assert_eq!(published.load(Ordering::SeqCst), 1, "first read: the list is new");
    for _ in 0..3 {
        cloud.route("sync:devices", &[]).await.unwrap();
    }
    assert_eq!(published.load(Ordering::SeqCst), 1, "unchanged reads publish nothing");

    *devices.lock().unwrap() = json!([phone(Some("dGFn"))]);
    cloud.route("sync:devices", &[]).await.unwrap();
    assert_eq!(published.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn signed_out_it_fails_without_calling() {
    let dir = tempfile::tempdir().unwrap();
    let cloud_dir = dir.path().join("cloud");
    std::fs::create_dir_all(&cloud_dir).unwrap();
    let cloud = Cloud::new(Options {
        dir: cloud_dir.clone(),
        api_url: "http://127.0.0.1:1".into(),
        device_label: "Test Mac".into(),
        sessions: Arc::new(SessionStore::new(dir.path())),
        vault: Box::new(FileVault::new(cloud_dir.join("secrets.json"))),
        publish: Arc::new(|_| {}),
        busy: Arc::new(|_| false),
    });
    assert!(cloud.route("sync:devices", &[]).await.is_err());
}

#[tokio::test]
async fn a_read_that_lands_after_sign_out_is_dropped() {
    let devices = Arc::new(Mutex::new(json!([phone(Some("dGFn"))])));
    let hold = Arc::new(tokio::sync::Mutex::new(()));
    let held = hold.clone().lock_owned().await;
    let (url, paths) = stub_held(devices, hold).await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = signed_in(dir.path(), url, Arc::new(AtomicUsize::new(0)));

    let reading = tokio::spawn({
        let cloud = cloud.clone();
        async move { cloud.route("sync:devices", &[]).await }
    });
    while !paths.lock().unwrap().iter().any(|p| p == "/v1/sync/state") {
        tokio::task::yield_now().await;
    }

    cloud.route("cloud:signOut", &[]).await.unwrap();
    drop(held);

    assert!(reading.await.unwrap().is_err(), "the read finished after sign-out");
    assert_eq!(cloud.status()["sync"]["devices"], json!([]), "the old account's devices stay gone");
}
