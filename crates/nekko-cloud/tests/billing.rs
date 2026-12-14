//! Plans and billing (#2724), the team switch (decision 0092), and the
//! generic cloud:api proxy channel (Floop #4585) against a stub Nekko Cloud.

use nekko_cloud::validate_api_path;
use nekko_cloud::vault::{FileVault, Vault};
use nekko_cloud::{Cloud, Options};
use nekko_store::SessionStore;
use serde_json::json;
use std::sync::{Arc, Mutex};

/// Records `method path body`; `/v1/auth/me` answers a team account with billing on.
async fn stub() -> (String, Arc<Mutex<Vec<String>>>) {
    let seen: Arc<Mutex<Vec<String>>> = Arc::default();
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let log = seen.clone();
    let app = axum::Router::new().fallback(move |req: axum::extract::Request| {
        let log = log.clone();
        async move {
            let (method, path) = (req.method().to_string(), req.uri().path().to_string());
            let body = axum::body::to_bytes(req.into_body(), 1 << 16).await.unwrap();
            log.lock().unwrap().push(format!("{method} {path} {}", String::from_utf8_lossy(&body)));
            let answer = match path.as_str() {
                "/v1/auth/me" => json!({ "account": { "id": "u1", "email": "philip@nekkolabs.com", "plan": "free", "canSync": false, "staff": true, "features": { "billing": true } } }),
                "/v1/sync/state" => json!({ "devices": [] }),
                "/v1/billing/checkout" => json!({ "url": "https://checkout.stripe.com/c/1" }),
                "/v1/billing/portal" => json!({ "url": "https://billing.stripe.com/p/1" }),
                "/v1/referrals/me" => json!({ "eligible": true, "code": "r-abcd2345", "link": "https://nekkoagent.com/go/r-abcd2345" }),
                "/v1/referrals/attribution" => json!({ "result": "attributed" }),
                _ => json!({ "features": { "billing": "team" } }),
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

fn signed_in(dir: &std::path::Path, api_url: String) -> Arc<Cloud> {
    let cloud_dir = dir.join("cloud");
    std::fs::create_dir_all(&cloud_dir).unwrap();
    // A state.json from before #2724: no staff or billing fields.
    let state = json!({ "account": { "id": "u1", "email": "philip@nekkolabs.com", "plan": "free", "canSync": false } });
    std::fs::write(cloud_dir.join("state.json"), state.to_string()).unwrap();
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

#[tokio::test]
async fn an_older_state_reads_as_no_team_and_no_billing_until_refreshed() {
    let (url, _) = stub().await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = signed_in(dir.path(), url);
    assert_eq!(cloud.status()["account"]["staff"], false);
    assert_eq!(cloud.status()["account"]["features"]["billing"], false);
    let status = cloud.route("cloud:refresh", &[]).await.unwrap();
    assert_eq!(status["account"]["staff"], true);
    assert_eq!(status["account"]["features"]["billing"], true);
}

#[tokio::test]
async fn billing_channels_call_the_billing_routes() {
    let (url, seen) = stub().await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = signed_in(dir.path(), url);
    let checkout = cloud.route("cloud:billingCheckout", &[json!("pro")]).await.unwrap();
    assert_eq!(checkout["url"], "https://checkout.stripe.com/c/1");
    let portal = cloud.route("cloud:billingPortal", &[]).await.unwrap();
    assert_eq!(portal["url"], "https://billing.stripe.com/p/1");
    assert_eq!(
        seen.lock().unwrap().as_slice(),
        [r#"POST /v1/billing/checkout {"plan":"pro"}"#, "POST /v1/billing/portal "]
    );
}

#[tokio::test]
async fn referral_channels_call_the_referral_routes() {
    let (url, seen) = stub().await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = signed_in(dir.path(), url);
    let mine = cloud.route("cloud:referral", &[]).await.unwrap();
    assert_eq!(mine["link"], "https://nekkoagent.com/go/r-abcd2345");
    let out = cloud.route("cloud:referralAttribute", &[json!("r-abcd2345")]).await.unwrap();
    assert_eq!(out["result"], "attributed");
    assert_eq!(
        seen.lock().unwrap().as_slice(),
        ["GET /v1/referrals/me ", r#"PUT /v1/referrals/attribution {"code":"r-abcd2345"}"#]
    );
}

#[tokio::test]
async fn checkout_carries_an_offer_code_and_interval_only_when_given() {
    let (url, seen) = stub().await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = signed_in(dir.path(), url);
    cloud.route("cloud:billingCheckout", &[json!("pro"), json!("card"), json!("year")]).await.unwrap();
    cloud.route("cloud:billingCheckout", &[json!("pro"), json!(null), json!(null)]).await.unwrap();
    assert_eq!(
        seen.lock().unwrap().as_slice(),
        [
            r#"POST /v1/billing/checkout {"plan":"pro","code":"card","interval":"year"}"#,
            r#"POST /v1/billing/checkout {"plan":"pro"}"#
        ]
    );
}

#[tokio::test]
async fn a_team_switch_refreshes_the_account_and_refuses_odd_keys() {
    let (url, seen) = stub().await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = signed_in(dir.path(), url);
    assert!(cloud.route("cloud:setTeamFeature", &[json!("../auth"), json!("on")]).await.is_err());
    assert!(seen.lock().unwrap().is_empty());
    let out = cloud.route("cloud:setTeamFeature", &[json!("billing"), json!("team")]).await.unwrap();
    assert_eq!(out["features"]["billing"], "team");
    assert_eq!(seen.lock().unwrap()[0], r#"PUT /v1/staff/features/billing {"state":"team"}"#);
    assert!(seen.lock().unwrap().iter().any(|l| l.starts_with("GET /v1/auth/me")));
    assert_eq!(cloud.status()["account"]["features"]["billing"], true);
}

// ------------------------------------------------------------------ cloud:api

#[test]
fn validate_api_path_allows_known_prefixes_and_exact_account() {
    assert!(validate_api_path("/v1/account"));
    assert!(validate_api_path("/v1/account/profile"));
    assert!(validate_api_path("/v1/account/sessions"));
    assert!(validate_api_path("/v1/account/sessions/revoke-others"));
    assert!(validate_api_path("/v1/account/closure"));
    assert!(validate_api_path("/v1/account/closure/cancel"));
    assert!(validate_api_path("/v1/account/export"));
    assert!(validate_api_path("/v1/billing/plans"));
    // Shared Library files (#4485): the app seals and sends shares through the proxy.
    assert!(validate_api_path("/v1/shares"));
    assert!(validate_api_path("/v1/shares/AAAAAAAAAAAAAAAAAAAAAA/people"));
    assert!(validate_api_path("/v1/shares/suggest?q=ai"));
    assert!(validate_api_path("/v1/s/AAAAAAAAAAAAAAAAAAAAAA"));
    assert!(!validate_api_path("/v1/s/"));
    assert!(!validate_api_path("/v1/sharesX"));
    assert!(validate_api_path("/v1/billing/checkout"));
    assert!(validate_api_path("/v1/referrals/me"));
    assert!(validate_api_path("/v1/offers/current"));
}

#[test]
fn validate_api_path_rejects_disallowed_paths() {
    // Disallowed prefixes.
    assert!(!validate_api_path("/v1/sync/state"));
    assert!(!validate_api_path("/v1/auth/me"));
    assert!(!validate_api_path("/v1/staff/features"));
    assert!(!validate_api_path("/v1/machines"));
    // No trailing slash without a suffix for account.
    assert!(!validate_api_path("/v1/account/"));
    // Security: path traversal.
    assert!(!validate_api_path("/v1/account/../auth/me"));
    // Security: double slash.
    assert!(!validate_api_path("/v1/account//profile"));
    // Security: scheme injection.
    assert!(!validate_api_path("http://evil.com/v1/account/profile"));
    assert!(!validate_api_path("/v1/account/profile?url=https://evil.com"));
    // Security: backslash.
    assert!(!validate_api_path(r"/v1/account\profile"));
    // Security: too long.
    assert!(!validate_api_path(&format!("/v1/account/{}", "x".repeat(200))));
    // Non-ASCII.
    assert!(!validate_api_path("/v1/account/\u{00e9}"));
}

#[tokio::test]
async fn cloud_api_proxies_account_routes() {
    let (url, seen) = stub().await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = signed_in(dir.path(), url);
    // GET /v1/account/profile – stub answers with the default fallback JSON.
    let res = cloud.route("cloud:api", &[json!("GET"), json!("/v1/account/profile")]).await;
    // No payload in the message: the response may carry account data.
    assert!(res.is_ok(), "cloud:api GET /v1/account/profile failed");
    assert!(seen.lock().unwrap().iter().any(|l| l.starts_with("GET /v1/account/profile")));
}

#[tokio::test]
async fn cloud_api_forwards_post_body() {
    let (url, seen) = stub().await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = signed_in(dir.path(), url);
    let body = r#"{"marketing":true}"#;
    cloud.route("cloud:api", &[json!("PUT"), json!("/v1/account/profile"), json!(body)]).await.unwrap();
    assert!(seen.lock().unwrap().iter().any(|l| l.contains(r#"{"marketing":true}"#)));
}

#[tokio::test]
async fn cloud_api_rejects_bad_method_and_bad_path() {
    let (url, _) = stub().await;
    let dir = tempfile::tempdir().unwrap();
    let cloud = signed_in(dir.path(), url);
    assert!(cloud.route("cloud:api", &[json!("PATCH"), json!("/v1/account/profile")]).await.is_err());
    assert!(cloud.route("cloud:api", &[json!("GET"), json!("/v1/sync/state")]).await.is_err());
    assert!(cloud.route("cloud:api", &[json!("GET"), json!("/v1/account/../auth/me")]).await.is_err());
}

#[tokio::test]
async fn cloud_api_requires_sign_in() {
    let dir = tempfile::tempdir().unwrap();
    let cloud_dir = dir.path().join("cloud");
    std::fs::create_dir_all(&cloud_dir).unwrap();
    let cloud = Cloud::new(Options {
        dir: cloud_dir.clone(),
        api_url: "http://localhost:1".into(),
        device_label: "Test".into(),
        sessions: Arc::new(SessionStore::new(dir.path())),
        vault: Box::new(nekko_cloud::vault::FileVault::new(cloud_dir.join("secrets.json"))),
        publish: Arc::new(|_| {}),
        busy: Arc::new(|_| false),
    });
    let err = cloud.route("cloud:api", &[json!("GET"), json!("/v1/account/profile")]).await.unwrap_err();
    assert!(err.contains("Sign in"), "expected sign-in error, got: {err}");
}
