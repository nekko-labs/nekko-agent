//! Opening a shared file in the app (#4727): reading `GET /v1/s/<id>` goes out
//! signed in when this computer is, and without an account when it is not.

use nekko_cloud::anonymous_read;
use nekko_cloud::vault::{FileVault, Vault};
use nekko_cloud::{Cloud, Options};
use nekko_store::SessionStore;
use serde_json::json;
use std::sync::{Arc, Mutex};

const ID: &str = "AAAAAAAAAAAAAAAAAAAAAA";

/// Records `method path auth`; answers a share's sealed bytes.
async fn stub() -> (String, Arc<Mutex<Vec<String>>>) {
    let seen: Arc<Mutex<Vec<String>>> = Arc::default();
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let log = seen.clone();
    let app = axum::Router::new().fallback(move |req: axum::extract::Request| {
        let log = log.clone();
        async move {
            let auth = req.headers().get("authorization").and_then(|v| v.to_str().ok()).unwrap_or("-").to_string();
            log.lock().unwrap().push(format!("{} {} {auth}", req.method(), req.uri().path()));
            let answer = json!({ "id": ID, "revision": 3, "blob": "AQID", "access": "link", "role": "viewer" });
            axum::response::Response::builder()
                .header("content-type", "application/json")
                .body(axum::body::Body::from(answer.to_string()))
                .unwrap()
        }
    });
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, seen)
}

fn cloud(dir: &std::path::Path, api_url: String, token: Option<&str>) -> Arc<Cloud> {
    let cloud_dir = dir.join("cloud");
    std::fs::create_dir_all(&cloud_dir).unwrap();
    if let Some(token) = token {
        let state = json!({ "account": { "id": "u1", "email": "a@example.com", "plan": "free", "canSync": false } });
        std::fs::write(cloud_dir.join("state.json"), state.to_string()).unwrap();
        FileVault::new(cloud_dir.join("secrets.json")).set("token", token).unwrap();
    }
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

#[test]
fn only_reading_one_share_goes_without_a_sign_in() {
    assert!(anonymous_read("GET", &format!("/v1/s/{ID}")));
    assert!(anonymous_read("GET", "/v1/s/a-b_c0123456789xyzABCD"));
    // Writing, other routes, a share's own sub-routes and odd ids still need an account.
    assert!(anonymous_read("POST", &format!("/v1/s/{ID}/redeem")));
    assert!(!anonymous_read("POST", &format!("/v1/s/{ID}/handoff")));
    assert!(!anonymous_read("POST", &format!("/v1/s/{ID}")));
    assert!(!anonymous_read("PUT", &format!("/v1/s/{ID}")));
    assert!(!anonymous_read("GET", &format!("/v1/s/{ID}/open")));
    assert!(!anonymous_read("GET", &format!("/v1/shares/{ID}")));
    assert!(!anonymous_read("GET", "/v1/shares"));
    assert!(!anonymous_read("GET", "/v1/account"));
    assert!(!anonymous_read("GET", "/v1/s/short"));
    assert!(!anonymous_read("GET", &format!("/v1/s/{ID}A")));
    assert!(!anonymous_read("GET", "/v1/s/AAAAAAAAAAAAAAAAAAAAA."));
    assert!(!anonymous_read("GET", &format!("/v1/s/{ID}?x=1")));
}

#[tokio::test]
async fn signed_out_reads_a_share_with_no_authorization_header() {
    let (url, seen) = stub().await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = cloud(dir.path(), url, None);
    let out = cloud.route("cloud:api", &[json!("GET"), json!(format!("/v1/s/{ID}"))]).await.unwrap();
    assert_eq!(out["revision"], 3);
    assert_eq!(seen.lock().unwrap().as_slice(), [format!("GET /v1/s/{ID} -")]);
}

#[tokio::test]
async fn signed_out_still_cannot_reach_anything_else() {
    let (url, seen) = stub().await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = cloud(dir.path(), url, None);
    for (method, path) in [
        ("POST", format!("/v1/s/{ID}")),
        ("GET", format!("/v1/s/{ID}/open")),
        ("GET", format!("/v1/shares/{ID}")),
        ("GET", "/v1/account".to_string()),
    ] {
        let err = cloud.route("cloud:api", &[json!(method), json!(path)]).await.unwrap_err();
        assert_eq!(err, "Sign in to Nekko Cloud first.", "{method} {path}");
    }
    assert!(seen.lock().unwrap().is_empty());
}

#[tokio::test]
async fn signed_in_reads_a_share_as_the_account() {
    let (url, seen) = stub().await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = cloud(dir.path(), url, Some("nk_test"));
    cloud.route("cloud:api", &[json!("GET"), json!(format!("/v1/s/{ID}"))]).await.unwrap();
    assert_eq!(seen.lock().unwrap().as_slice(), [format!("GET /v1/s/{ID} Bearer nk_test")]);
}

#[tokio::test]
async fn reading_the_fleets_runners_again_does_not_list_the_organizations_again() {
    let (url, seen) = stub().await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = cloud(dir.path(), url, Some("tok"));
    for _ in 0..3 {
        assert_eq!(cloud.route("fleet:runners", &[]).await.unwrap(), json!({ "orgs": [] }));
    }
    assert_eq!(*seen.lock().unwrap(), vec!["GET /v1/orgs Bearer tok".to_string()]);
}
