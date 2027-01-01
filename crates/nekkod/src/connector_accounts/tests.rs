use super::*;
use nekko_connectors::http::{BoxFut, Request, Response};
use std::path::PathBuf;

type Answer = Box<dyn Fn(&Request) -> Option<(u16, String)> + Send + Sync>;

/// Answers each request from a function of it, and remembers what was asked.
struct Stub {
    log: Mutex<Vec<Request>>,
    answer: Answer,
}

impl Stub {
    fn new(answer: impl Fn(&Request) -> Option<(u16, String)> + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(Stub { log: Mutex::default(), answer: Box::new(answer) })
    }

    fn calls(&self, prefix: &str) -> Vec<Request> {
        lock(&self.log).iter().filter(|r| r.url.starts_with(prefix)).cloned().collect()
    }
}

impl Http for Stub {
    fn send(&self, req: Request) -> BoxFut<'_, Result<Response, String>> {
        Box::pin(async move {
            lock(&self.log).push(req.clone());
            match (self.answer)(&req) {
                Some((status, body)) => Ok(Response { status, body, location: None }),
                None => Err(format!("no stub for {}", req.url)),
            }
        })
    }
}

fn clients() -> Clients {
    let mut ids = HashMap::new();
    for p in ["google", "microsoft", "atlassian", "linear", "trello", "discord", "slack"] {
        ids.insert(p, format!("{p}-client"));
    }
    Clients { ids, google_secret: Some("gsecret".into()), cloud_base: "https://cloud.test".into() }
}

struct Rig {
    accounts: Arc<ConnectorAccounts>,
    settings: Arc<nekko_settings::SettingsStore>,
    dir: PathBuf,
    rx: tokio::sync::broadcast::Receiver<crate::hub::Event>,
}

impl Drop for Rig {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn rig(name: &str, http: Arc<dyn Http>, clients: Clients, sign_in: bool) -> Rig {
    let dir = std::env::temp_dir().join(format!("nekkod-connector-accounts-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let hub = Hub::new();
    let rx = hub.subscribe();
    let settings = Arc::new(nekko_settings::SettingsStore::new(&dir));
    let accounts = ConnectorAccounts::build(o::TokenStore::new(&dir), settings.clone(), hub, http, clients, sign_in);
    Rig { accounts, settings, dir, rx }
}

impl Rig {
    fn tokens(&self) -> Value {
        o::TokenStore::new(&self.dir).load()
    }

    async fn status(&mut self, session: &str) -> Value {
        loop {
            let ev =
                tokio::time::timeout(Duration::from_secs(10), self.rx.recv()).await.expect("a status in time").unwrap();
            let frame: Value = serde_json::from_str(&ev.text).unwrap();
            if frame["channel"] == "connectorAccount:status"
                && frame["payload"]["sessionId"] == session
                && frame["payload"]["state"] != "pending"
            {
                return frame["payload"].clone();
            }
        }
    }

    /// Begin, then act as the browser: land on the loopback callback with `code`.
    async fn flow(&mut self, args: Vec<Value>, code: &str) -> (Value, Value) {
        let begun = self.accounts.route("connectorAccount:begin", &args).await.unwrap();
        let session = begun["sessionId"].as_str().unwrap().to_string();
        let (state, port) = parts(&begun);
        let res = reqwest::get(format!("http://127.0.0.1:{port}/callback?code={code}&state={state}")).await.unwrap();
        let _ = res.status();
        let status = self.status(&session).await;
        (begun, status)
    }

    async fn list(&self) -> Vec<Value> {
        self.accounts.route("connectorAccounts:list", &[]).await.unwrap().as_array().unwrap().clone()
    }
}

/// The `state` and loopback port of a begun sign-in.
fn parts(begun: &Value) -> (String, u16) {
    let auth = url::Url::parse(begun["authUrl"].as_str().unwrap()).unwrap();
    let q = |k: &str| auth.query_pairs().find(|(n, _)| n == k).map(|(_, v)| v.into_owned());
    let state = q("state").or_else(|| {
        let ret = url::Url::parse(&q("return_url")?).ok()?;
        ret.query_pairs().find(|(n, _)| n == "state").map(|(_, v)| v.into_owned())
    });
    let state = state.expect("a state");
    let port = match q("redirect_uri").and_then(|r| url::Url::parse(&r).ok()).and_then(|u| u.port()) {
        Some(p) => p,
        None => state.split('.').next().unwrap().parse().unwrap(),
    };
    (state, port)
}

fn google_scope(products: &[&str]) -> String {
    let mut s = vec!["openid", "email", "profile"];
    for p in products {
        s.push(match *p {
            "gmail" => "https://www.googleapis.com/auth/gmail.readonly",
            "gdrive" => "https://www.googleapis.com/auth/drive.readonly",
            _ => "https://www.googleapis.com/auth/calendar.readonly",
        });
    }
    s.join(" ")
}

/// Google's endpoints: code `c1` and `c3` are the same person, `c2` another; `scopes` are what the consent screen granted.
fn google(scopes: &'static [&'static str]) -> Arc<Stub> {
    Stub::new(move |req| {
        let body = req.body.clone().unwrap_or_default();
        if req.url == "https://oauth2.googleapis.com/token" {
            if body.contains("grant_type=refresh_token") {
                return Some((200, json!({ "access_token": "AT-refreshed", "expires_in": 3600 }).to_string()));
            }
            let code = body.split('&').find_map(|p| p.strip_prefix("code=")).unwrap_or("");
            return Some((
                200,
                json!({ "access_token": format!("AT-{code}"), "refresh_token": format!("RT-{code}"), "expires_in": 3600, "scope": google_scope(scopes) })
                    .to_string(),
            ));
        }
        if req.url == "https://openidconnect.googleapis.com/v1/userinfo" {
            let auth = req.headers.iter().find(|(k, _)| k == "Authorization").map(|(_, v)| v.as_str()).unwrap_or("");
            let (sub, email) = if auth.ends_with("c2") { ("s2", "work@x.com") } else { ("s1", "me@x.com") };
            return Some((200, json!({ "sub": sub, "email": email, "name": "Pat" }).to_string()));
        }
        if req.url == "https://oauth2.googleapis.com/revoke" {
            return Some((200, "{}".into()));
        }
        None
    })
}

fn products_of(a: &Value) -> Value {
    a["products"].clone()
}

#[tokio::test]
async fn a_google_sign_in_is_saved_with_its_token_in_the_token_store_only() {
    let stub = google(&["gmail"]);
    let mut r = rig("google", stub.clone(), clients(), true);
    let (begun, status) = r.flow(vec![json!("google"), json!(["gmail", "gcal"])], "c1").await;
    assert_eq!(status["state"], "success", "{status}");
    assert_eq!(status["merged"], false);
    let auth = url::Url::parse(begun["authUrl"].as_str().unwrap()).unwrap();
    assert!(auth.as_str().starts_with("https://accounts.google.com/"));
    assert!(auth.query_pairs().any(|(k, v)| k == "access_type" && v == "offline"));
    // The exchange carried the verifier and the desktop client's secret, to the loopback redirect.
    let exchange = &stub.calls("https://oauth2.googleapis.com/token")[0];
    let body = exchange.body.clone().unwrap();
    assert!(
        body.contains("code_verifier=")
            && body.contains("client_secret=gsecret")
            && body.contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A"),
        "{body}"
    );

    let list = r.list().await;
    assert_eq!(list.len(), 1);
    let account = &list[0];
    assert_eq!(
        (account["provider"].clone(), account["account"].clone(), account["status"].clone()),
        (json!("google"), json!("me@x.com"), json!("ok"))
    );
    assert_eq!(account["name"], "Pat");
    // Gmail was granted; Calendar was unticked on the consent screen.
    assert_eq!(products_of(account)["gmail"], json!({ "on": true }));
    assert_eq!(products_of(account)["gcal"], json!({ "on": false, "missing": "declined" }));
    assert!(account.get("tokenKey").is_none() && account.get("token").is_none());

    // The token is in the token store; settings.json and the UI's view never hold it.
    let tokens = r.tokens();
    let key = format!("connector:{}", account["id"].as_str().unwrap());
    assert_eq!(tokens[&key]["accessToken"], "AT-c1");
    assert_eq!(tokens[&key]["refreshToken"], "RT-c1");
    let saved = std::fs::read_to_string(r.dir.join("settings.json")).unwrap();
    assert!(!saved.contains("AT-c1") && !saved.contains("RT-c1"), "settings.json must not hold a token");
    assert!(!list_text(&list).contains("AT-c1"));
    // The session is used up and its port closed.
    assert!(lock(&r.accounts.sessions).is_empty());
}

fn list_text(l: &[Value]) -> String {
    Value::Array(l.to_vec()).to_string()
}

#[tokio::test]
async fn signing_in_again_as_the_same_person_merges_the_products() {
    let mut r = rig("merge", google(&["gmail", "gdrive"]), clients(), true);
    let (_, first) = r.flow(vec![json!("google"), json!(["gmail"])], "c1").await;
    let id = first["accountId"].as_str().unwrap().to_string();
    r.accounts
        .route(
            "connectorAccount:update",
            &[json!(id), json!({ "products": { "gmail": { "selection": { "labels": ["x"] } } } })],
        )
        .await
        .unwrap();
    let (begun, second) = r.flow(vec![json!("google"), json!(["gdrive"]), json!({ "accountId": id })], "c3").await;
    assert_eq!(
        (second["state"].clone(), second["merged"].clone(), second["accountId"].clone()),
        (json!("success"), json!(true), json!(id))
    );
    // The add asked for the new scope only, with the account preselected.
    let auth = url::Url::parse(begun["authUrl"].as_str().unwrap()).unwrap();
    let q = |k: &str| auth.query_pairs().find(|(n, _)| n == k).map(|(_, v)| v.into_owned());
    assert_eq!(q("login_hint").as_deref(), Some("me@x.com"));
    assert!(q("scope").unwrap().contains("drive.readonly") && !q("scope").unwrap().contains("gmail"));
    let list = r.list().await;
    assert_eq!(list.len(), 1, "no twin");
    assert_eq!(products_of(&list[0])["gdrive"], json!({ "on": true }));
    assert_eq!(products_of(&list[0])["gmail"]["selection"], json!({ "labels": ["x"] }), "what was chosen stays");
    assert_eq!(r.tokens()[&format!("connector:{id}")]["accessToken"], "AT-c3");
}

#[tokio::test]
async fn a_second_google_account_is_a_second_entry() {
    let mut r = rig("two", google(&["gmail"]), clients(), true);
    r.flow(vec![json!("google"), json!(["gmail"])], "c1").await;
    let (_, second) = r.flow(vec![json!("google"), json!(["gmail"])], "c2").await;
    assert_eq!(second["merged"], false);
    let list = r.list().await;
    assert_eq!(list.iter().map(|a| a["account"].as_str().unwrap()).collect::<Vec<_>>(), vec!["me@x.com", "work@x.com"]);
    assert_ne!(list[0]["id"], list[1]["id"]);
}

#[tokio::test]
async fn a_callback_with_the_wrong_state_is_refused_and_the_real_one_still_works() {
    let stub = google(&["gmail"]);
    let mut r = rig("state", stub.clone(), clients(), true);
    let begun = r.accounts.route("connectorAccount:begin", &[json!("google"), json!(["gmail"])]).await.unwrap();
    let session = begun["sessionId"].as_str().unwrap().to_string();
    let (state, port) = parts(&begun);
    let bad = reqwest::get(format!("http://127.0.0.1:{port}/callback?code=c1&state=forged")).await.unwrap();
    assert_eq!(bad.status(), 400);
    let none = reqwest::get(format!("http://127.0.0.1:{port}/callback?code=c1")).await.unwrap();
    assert_eq!(none.status(), 400);
    assert!(
        stub.calls("https://oauth2.googleapis.com/token").is_empty(),
        "a code with the wrong state is never exchanged"
    );
    assert!(r.list().await.is_empty());
    let ok = reqwest::get(format!("http://127.0.0.1:{port}/callback?code=c1&state={state}")).await.unwrap();
    assert_eq!(ok.status(), 200);
    assert_eq!(r.status(&session).await["state"], "success");
}

#[tokio::test]
async fn cancelling_ends_the_session_and_says_so() {
    let mut r = rig("cancel", google(&["gmail"]), clients(), true);
    let begun = r.accounts.route("connectorAccount:begin", &[json!("google"), json!(["gmail"])]).await.unwrap();
    let session = begun["sessionId"].as_str().unwrap().to_string();
    let (state, port) = parts(&begun);
    r.accounts.route("connectorAccount:cancel", &[json!(session)]).await.unwrap();
    assert_eq!(r.status(&session).await["state"], "cancelled");
    let _ = reqwest::get(format!("http://127.0.0.1:{port}/callback?code=c1&state={state}")).await;
    assert!(r.list().await.is_empty());
}

#[tokio::test]
async fn a_service_that_denies_ends_the_session_with_its_words() {
    let mut r = rig("denied", google(&["gmail"]), clients(), true);
    let begun = r.accounts.route("connectorAccount:begin", &[json!("google"), json!(["gmail"])]).await.unwrap();
    let session = begun["sessionId"].as_str().unwrap().to_string();
    let (state, port) = parts(&begun);
    let _ = reqwest::get(format!(
        "http://127.0.0.1:{port}/callback?error=access_denied&error_description=Nope&state={state}"
    ))
    .await;
    let status = r.status(&session).await;
    assert_eq!((status["state"].clone(), status["message"].clone()), (json!("error"), json!("Nope")));
}

#[tokio::test]
async fn a_microsoft_sign_in_keeps_the_team_listing_when_messages_need_an_admin() {
    let stub = Stub::new(|req| {
        if req.url.ends_with("/oauth2/v2.0/token") {
            return Some((200, json!({
                "access_token": "AT-ms", "refresh_token": "RT-ms", "expires_in": 3600,
                "scope": "https://graph.microsoft.com/Team.ReadBasic.All https://graph.microsoft.com/Channel.ReadBasic.All https://graph.microsoft.com/Mail.Read User.Read openid"
            }).to_string()));
        }
        if req.url.starts_with("https://graph.microsoft.com/v1.0/me?") {
            return Some((200, json!({ "id": "m1", "displayName": "Mo", "mail": "mo@corp.com" }).to_string()));
        }
        if req.url.contains("/organization") {
            return Some((200, json!({ "value": [{ "displayName": "Corp" }] }).to_string()));
        }
        None
    });
    let mut r = rig("ms", stub, clients(), true);
    let (begun, status) = r.flow(vec![json!("microsoft"), json!(["outlook", "teams", "onedrive"])], "c").await;
    assert_eq!(status["state"], "success", "{status}");
    assert!(begun["authUrl"].as_str().unwrap().contains("localhost%3A"), "Microsoft's redirect is http://localhost");
    let a = &r.list().await[0];
    assert_eq!(a["workspace"], "Corp");
    assert_eq!(products_of(a)["outlook"], json!({ "on": true }));
    assert_eq!(products_of(a)["teams"], json!({ "on": true, "missing": "needs-admin" }));
    assert_eq!(products_of(a)["onedrive"], json!({ "on": false, "missing": "declined" }));
}

#[tokio::test]
async fn a_token_near_its_end_is_renewed_once_and_a_rotated_refresh_token_replaces_the_old() {
    let stub = Stub::new(|req| {
        if req.url == "https://oauth2.googleapis.com/token" {
            return Some((
                200,
                json!({ "access_token": "AT-2", "refresh_token": "RT-2", "expires_in": 3600 }).to_string(),
            ));
        }
        None
    });
    let r = rig("renew", stub.clone(), clients(), true);
    seed(
        &r,
        "a1",
        "google",
        json!({ "accessToken": "AT-1", "refreshToken": "RT-1", "expiresAt": o::now_ms() + 30_000.0 }),
    );
    let (x, y) = tokio::join!(r.accounts.fresh_token("a1"), r.accounts.fresh_token("a1"));
    assert_eq!((x.unwrap(), y.unwrap()), ("AT-2".to_string(), "AT-2".to_string()));
    assert_eq!(stub.calls("https://oauth2.googleapis.com/token").len(), 1, "one renewal for two callers");
    let body = stub.calls("https://oauth2.googleapis.com/token")[0].body.clone().unwrap();
    assert!(body.contains("refresh_token=RT-1") && body.contains("client_secret=gsecret"));
    assert_eq!(r.tokens()["connector:a1"]["refreshToken"], "RT-2");
    // Good for more than two minutes: no more requests.
    assert_eq!(r.accounts.fresh_token("a1").await.unwrap(), "AT-2");
    assert_eq!(stub.calls("https://oauth2.googleapis.com/token").len(), 1);
}

/// An account and its token, as sign-in would have left them.
fn seed(r: &Rig, id: &str, provider: &str, token: Value) {
    seed_with(r, id, provider, &format!("{id}@x.com"), json!({}), token);
}

fn seed_with(r: &Rig, id: &str, provider: &str, account: &str, products: Value, token: Value) {
    let (id, provider, account) = (id.to_string(), provider.to_string(), account.to_string());
    r.settings
        .edit_list("connectorAccounts", vec![], |l| {
            l.push(json!({ "id": id, "provider": provider, "account": account, "products": products, "connectedAt": 1, "tokenKey": format!("connector:{id}") }));
            true
        })
        .unwrap();
    let mut t = token;
    t["provider"] = json!(provider);
    o::TokenStore::new(&r.dir).set(&format!("connector:{id}"), t).unwrap();
}

#[tokio::test]
async fn a_refresh_the_service_refuses_marks_the_account_expired_or_revoked() {
    let stub = Stub::new(|req| {
        let body = req.body.clone().unwrap_or_default();
        if body.contains("refresh_token=gone") {
            return Some((
                400,
                json!({ "error": "invalid_grant", "error_description": "Token has been expired or revoked." })
                    .to_string(),
            ));
        }
        if body.contains("refresh_token=old") {
            return Some((400, json!({ "error": "invalid_grant", "error_description": "Bad Request" }).to_string()));
        }
        if body.contains("refresh_token=down") {
            return Some((503, "<html>".into()));
        }
        None
    });
    let r = rig("expired", stub.clone(), clients(), true);
    let soon = o::now_ms() + 1000.0;
    seed(&r, "old", "google", json!({ "accessToken": "A", "refreshToken": "old", "expiresAt": soon }));
    seed(&r, "gone", "google", json!({ "accessToken": "A", "refreshToken": "gone", "expiresAt": soon }));
    seed(&r, "down", "google", json!({ "accessToken": "A", "refreshToken": "down", "expiresAt": soon }));
    assert!(r.accounts.fresh_token("old").await.unwrap_err().contains("Reconnect"));
    assert!(r.accounts.fresh_token("gone").await.is_err());
    // A service that is down is not a lost sign-in.
    assert!(r.accounts.fresh_token("down").await.is_err());
    let list = r.list().await;
    let status = |id: &str| list.iter().find(|a| a["id"] == id).unwrap()["status"].clone();
    assert_eq!((status("old"), status("gone"), status("down")), (json!("expired"), json!("revoked"), json!("ok")));
    assert!(list.iter().find(|a| a["id"] == "old").unwrap()["message"].as_str().unwrap().contains("Reconnect"));
    // A known-dead sign-in is not retried on every read.
    let before = lock(&stub.log).len();
    assert!(r.accounts.fresh_token("old").await.is_err());
    assert_eq!(lock(&stub.log).len(), before);
    // A missing token reads as an error, not as ok.
    r.settings.edit_list("connectorAccounts", vec![], |l| {
        l.push(json!({ "id": "lost", "provider": "google", "account": "l@x.com", "products": {}, "connectedAt": 1, "tokenKey": "connector:lost" }));
        true
    }).unwrap();
    assert_eq!(r.list().await.last().unwrap()["status"], "error");
}

#[tokio::test]
async fn removing_an_account_forgets_its_token_and_revokes_it_at_google() {
    let stub = google(&["gmail"]);
    let mut r = rig("remove", stub.clone(), clients(), true);
    let (_, ok) = r.flow(vec![json!("google"), json!(["gmail"])], "c1").await;
    let id = ok["accountId"].as_str().unwrap().to_string();
    let left = r.accounts.route("connectorAccount:remove", &[json!(id)]).await.unwrap();
    assert_eq!(left, json!([]));
    assert!(r.tokens().get(format!("connector:{id}")).is_none());
    let revoke = stub.calls("https://oauth2.googleapis.com/revoke");
    assert_eq!(revoke.len(), 1);
    assert!(revoke[0].body.clone().unwrap().contains("token=RT-c1"));
}

#[tokio::test]
async fn trello_hands_its_fragment_token_back_to_the_listener() {
    let stub = Stub::new(|req| {
        if req.url.starts_with("https://api.trello.com/1/members/me?") {
            return Some((
                200,
                json!({ "id": "t1", "fullName": "Tre", "username": "tre", "avatarUrl": "https://img/a" }).to_string(),
            ));
        }
        None
    });
    let mut r = rig("trello", stub.clone(), clients(), true);
    let begun = r.accounts.route("connectorAccount:begin", &[json!("trello"), json!(["trello"])]).await.unwrap();
    let session = begun["sessionId"].as_str().unwrap().to_string();
    let (state, port) = parts(&begun);
    assert!(state.starts_with(&format!("{port}.")));
    let auth = url::Url::parse(begun["authUrl"].as_str().unwrap()).unwrap();
    assert!(auth.query_pairs().any(|(k, v)| k == "key" && v == "trello-client"));
    // The browser lands on /callback; the page that comes back posts the fragment.
    let page = reqwest::get(format!("http://127.0.0.1:{port}/callback?state={state}")).await.unwrap();
    assert_eq!(page.status(), 200);
    let page = page.text().await.unwrap();
    assert!(page.contains("/callback/fragment") && page.contains("location.hash"));
    let client = reqwest::Client::new();
    let post = |state: &str, fragment: &str| {
        client
            .post(format!("http://127.0.0.1:{port}/callback/fragment"))
            .body(json!({ "state": state, "fragment": fragment }).to_string())
            .send()
    };
    assert_eq!(post("forged", "#token=TT").await.unwrap().status(), 400, "state is checked here too");
    assert_eq!(post(&state, "#nothing").await.unwrap().status(), 400);
    assert!(r.list().await.is_empty());
    assert_eq!(post(&state, "#token=TT").await.unwrap().status(), 200);
    assert_eq!(r.status(&session).await["state"], "success");
    let a = &r.list().await[0];
    assert_eq!(
        (a["account"].clone(), a["name"].clone(), a["avatar"].clone()),
        (json!("tre"), json!("Tre"), json!("https://img/a/170.png"))
    );
    assert_eq!(products_of(a)["trello"], json!({ "on": true }));
    // The token never expires: no refresh, no request.
    let key = format!("connector:{}", a["id"].as_str().unwrap());
    assert!(r.tokens()[&key].get("expiresAt").is_none());
    assert_eq!(r.accounts.fresh_token(a["id"].as_str().unwrap()).await.unwrap(), "TT");
    // The identity request carried the public key and the token.
    let who = &stub.calls("https://api.trello.com/1/members/me?")[0].url;
    assert!(who.contains("key=trello-client") && who.contains("token=TT"));
}

#[tokio::test]
async fn atlassian_exchanges_and_renews_through_nekko_cloud() {
    let stub = Stub::new(|req| {
        if req.url == "https://cloud.test/v1/connector-oauth/atlassian/token" {
            let body: Value = serde_json::from_str(req.body.as_deref().unwrap()).unwrap();
            return Some(if body["grant_type"] == "refresh_token" {
                (200, json!({ "access_token": "JA-2", "refresh_token": "JR-2", "expires_in": 3600 }).to_string())
            } else {
                (200, json!({ "access_token": "JA-1", "refresh_token": "JR-1", "expires_in": 3600, "scope": "read:jira-work read:jira-user read:me offline_access" }).to_string())
            });
        }
        if req.url == "https://api.atlassian.com/me" {
            return Some((200, json!({ "account_id": "ac1", "email": "j@x.com", "name": "Jo" }).to_string()));
        }
        if req.url == "https://api.atlassian.com/oauth/token/accessible-resources" {
            return Some((
                200,
                json!([{ "id": "cloud1", "name": "acme", "url": "https://acme.atlassian.net" }]).to_string(),
            ));
        }
        None
    });
    let mut r = rig("atlassian", stub.clone(), clients(), true);
    let (begun, status) = r.flow(vec![json!("atlassian"), json!(["jira"])], "the-code").await;
    assert_eq!(status["state"], "success", "{status}");
    let auth = url::Url::parse(begun["authUrl"].as_str().unwrap()).unwrap();
    assert!(auth.query_pairs().any(|(k, v)| k == "redirect_uri" && v == "https://nekkoagent.com/auth/connect"));
    assert!(auth.query_pairs().any(|(k, v)| k == "audience" && v == "api.atlassian.com"));
    let calls = stub.calls("https://cloud.test/");
    let body: Value = serde_json::from_str(calls[0].body.as_deref().unwrap()).unwrap();
    assert_eq!(
        body,
        json!({ "grant_type": "authorization_code", "code": "the-code", "redirect_uri": "https://nekkoagent.com/auth/connect" })
    );
    assert!(stub.calls("https://api.atlassian.com/").iter().all(|c| !c.url.contains("client_secret")));
    let a = r.list().await[0].clone();
    assert_eq!((a["account"].clone(), a["workspace"].clone()), (json!("j@x.com"), json!("acme")));
    // A renewal goes to Cloud as well, with the refresh token and nothing else.
    let id = a["id"].as_str().unwrap();
    let key = format!("connector:{id}");
    let mut t = r.tokens()[&key].clone();
    t["expiresAt"] = json!(o::now_ms() + 1000.0);
    o::TokenStore::new(&r.dir).set(&key, t).unwrap();
    assert_eq!(r.accounts.fresh_token(id).await.unwrap(), "JA-2");
    let renewal: Value =
        serde_json::from_str(stub.calls("https://cloud.test/").last().unwrap().body.as_deref().unwrap()).unwrap();
    assert_eq!(renewal, json!({ "grant_type": "refresh_token", "refresh_token": "JR-1" }));
    assert_eq!(r.tokens()[&key]["refreshToken"], "JR-2");
}

#[tokio::test]
async fn sign_in_is_refused_without_a_client_id_or_in_the_web_edition() {
    let mut partial = clients();
    partial.ids.remove("linear");
    let r = rig("noid", Stub::new(|_| None), partial, true);
    let providers = r.accounts.route("connectorAccounts:providers", &[]).await.unwrap();
    let linear = providers.as_array().unwrap().iter().find(|p| p["provider"] == "linear").unwrap().clone();
    assert_eq!(
        linear,
        json!({ "provider": "linear", "signIn": false, "reason": "Sign-in with Linear is not set up in this build." })
    );
    assert_eq!(providers.as_array().unwrap().iter().filter(|p| p["signIn"] == true).count(), 6);
    assert_eq!(
        r.accounts.route("connectorAccount:begin", &[json!("linear"), json!(["linear"])]).await.unwrap_err(),
        "Sign-in with Linear is not set up in this build."
    );
    assert!(lock(&r.accounts.sessions).is_empty(), "no listener left behind");
    let web = rig("web", Stub::new(|_| None), clients(), false);
    assert!(web.accounts.route("connectorAccount:begin", &[json!("google"), json!(["gmail"])]).await.is_err());
    let providers = web.accounts.route("connectorAccounts:providers", &[]).await.unwrap();
    assert!(providers.as_array().unwrap().iter().all(|p| p["signIn"] == false));
    // Accounts still list there.
    assert_eq!(web.accounts.route("connectorAccounts:list", &[]).await.unwrap(), json!([]));
    // An unknown service, a product it does not have, and no product at all.
    for args in
        [vec![json!("myspace"), json!(["x"])], vec![json!("google"), json!(["jira"])], vec![json!("google"), json!([])]]
    {
        assert!(r.accounts.route("connectorAccount:begin", &args).await.is_err());
    }
}

#[tokio::test]
async fn update_keeps_selections_and_will_not_turn_on_what_was_declined() {
    let r = rig("update", Stub::new(|_| None), clients(), true);
    seed_with(
        &r,
        "g1",
        "google",
        "me@x.com",
        json!({ "gmail": { "on": true }, "gcal": { "on": false, "missing": "declined" } }),
        json!({ "accessToken": "A", "refreshToken": "R", "expiresAt": o::now_ms() + 3_600_000.0 }),
    );
    let out = r
        .accounts
        .route(
            "connectorAccount:update",
            &[
                json!("g1"),
                json!({ "products": { "gmail": { "on": false, "selection": { "calendars": ["a", "a", "b"] } } } }),
            ],
        )
        .await
        .unwrap();
    assert_eq!(out[0]["products"]["gmail"], json!({ "on": false, "selection": { "calendars": ["a", "b"] } }));
    let up = |patch: Value| {
        let accounts = r.accounts.clone();
        async move { accounts.route("connectorAccount:update", &[json!("g1"), patch]).await }
    };
    assert!(up(json!({ "products": { "gcal": { "on": true } } })).await.unwrap_err().contains("Reconnect"));
    assert!(up(json!({ "products": { "jira": { "on": true } } })).await.is_err());
    assert!(up(json!({ "products": { "gmail": { "selection": { "calendars": "a" } } } })).await.is_err());
    assert!(r.accounts.route("connectorAccount:update", &[json!("nope"), json!({})]).await.is_err());
    // Switched off: the account no longer serves it.
    assert!(r.accounts.read_entries("gmail").await.is_empty());
}

#[tokio::test]
async fn choices_are_live_lists_per_product() {
    let stub = Stub::new(|req| {
        let u = &req.url;
        if u.contains("calendarList") {
            return Some((200, json!({ "items": [{ "id": "primary@x", "summary": "Me", "primary": true }, { "id": "c2", "summary": "Team" }] }).to_string()));
        }
        if u.contains("accessible-resources") {
            return Some((
                200,
                json!([{ "id": "cloud1", "name": "acme", "url": "https://acme.atlassian.net" }]).to_string(),
            ));
        }
        if u.contains("/ex/jira/cloud1/rest/api/3/project/search") {
            return Some((200, json!({ "values": [{ "key": "ENG", "name": "Engineering" }] }).to_string()));
        }
        if u.contains("api.linear.app/graphql") {
            return Some((
                200,
                json!({ "data": { "teams": { "nodes": [{ "id": "t1", "name": "Core", "key": "COR" }] } } }).to_string(),
            ));
        }
        if u.contains("members/me/boards") {
            return Some((200, json!([{ "id": "b1", "name": "Roadmap", "desc": "" }]).to_string()));
        }
        if u.contains("/users/@me/guilds") {
            return Some((200, json!([{ "id": "gu1", "name": "Server", "owner": true }]).to_string()));
        }
        if u.contains("/me/joinedTeams") {
            return Some((200, json!({ "value": [{ "id": "tm1", "displayName": "Eng" }] }).to_string()));
        }
        None
    });
    let r = rig("choices", stub, clients(), true);
    let fresh = json!({ "accessToken": "A", "refreshToken": "R", "expiresAt": o::now_ms() + 3_600_000.0 });
    for (id, provider) in
        [("g", "google"), ("j", "atlassian"), ("l", "linear"), ("t", "trello"), ("d", "discord"), ("m", "microsoft")]
    {
        seed(&r, id, provider, fresh.clone());
    }
    let ask = |id: &str, product: &str, parent: Option<&str>| {
        let mut args = vec![json!(id), json!(product)];
        if let Some(p) = parent {
            args.push(json!(p));
        }
        let accounts = r.accounts.clone();
        async move { accounts.route("connectorAccount:choices", &args).await }
    };
    assert_eq!(
        ask("g", "gcal", None).await.unwrap(),
        json!([{ "id": "primary@x", "name": "Me", "detail": "Primary" }, { "id": "c2", "name": "Team" }])
    );
    assert_eq!(
        ask("j", "jira", None).await.unwrap(),
        json!([{ "id": "cloud1", "name": "acme", "detail": "acme.atlassian.net" }])
    );
    assert_eq!(
        ask("j", "jira", Some("cloud1")).await.unwrap(),
        json!([{ "id": "ENG", "name": "Engineering", "detail": "ENG", "parent": "cloud1" }])
    );
    assert_eq!(ask("l", "linear", None).await.unwrap()[0]["name"], "Core");
    assert_eq!(ask("t", "trello", None).await.unwrap()[0]["id"], "b1");
    assert_eq!(ask("d", "discord", None).await.unwrap()[0]["detail"], "Owner");
    assert_eq!(ask("m", "teams", None).await.unwrap()[0]["name"], "Eng");
    assert!(ask("g", "jira", None).await.is_err(), "a product of another service");
    assert!(ask("zz", "gcal", None).await.is_err());
}

#[tokio::test]
async fn each_account_with_a_product_on_is_read_and_labelled() {
    let stub = Stub::new(|req| {
        let auth = req.headers.iter().find(|(k, _)| k == "Authorization").map(|(_, v)| v.clone()).unwrap_or_default();
        let u = &req.url;
        if u.contains("/gmail/v1/users/me/messages?") {
            let id = if auth.ends_with("A-me") { "m1" } else { "m2" };
            return Some((200, json!({ "messages": [{ "id": id }] }).to_string()));
        }
        if u.contains("/gmail/v1/users/me/messages/") {
            return Some((200, json!({ "snippet": "hello", "payload": { "headers": [{ "name": "Subject", "value": "Invoice" }, { "name": "From", "value": "bob@x.com" }] } }).to_string()));
        }
        if u.contains("/calendar/v3/calendars/") {
            return Some((200, json!({ "items": [{ "id": "e1", "summary": "Standup", "start": { "dateTime": "2026-12-15T09:00:00Z" } }] }).to_string()));
        }
        if u.contains("graph.microsoft.com/v1.0/me/messages") {
            return Some((200, json!({ "value": [{ "id": "o1", "subject": "Hi", "from": { "emailAddress": { "name": "Ann" } }, "bodyPreview": "b" }] }).to_string()));
        }
        if u.contains("/calendarView") {
            return Some((200, json!({ "value": [{ "id": "oc1", "subject": "Review", "start": { "dateTime": "2026-12-16T10:00:00.0000000" } }] }).to_string()));
        }
        if u.contains("/me/drive/recent") {
            return Some((
                200,
                json!({ "value": [{ "id": "f1", "name": "Plan.docx", "webUrl": "https://w" }] }).to_string(),
            ));
        }
        if u.contains("/ex/jira/cloud1/rest/api/3/search/jql") {
            return Some((200, json!({ "issues": [{ "id": "1", "key": "ENG-1", "fields": { "summary": "Fix", "status": { "name": "Open" }, "issuetype": { "name": "Bug" } } }] }).to_string()));
        }
        if u.contains("accessible-resources") {
            return Some((200, json!([{ "id": "cloud1", "url": "https://acme.atlassian.net" }]).to_string()));
        }
        if u.contains("/users/@me/guilds") {
            return Some((200, json!([{ "id": "s1", "name": "A" }, { "id": "s2", "name": "B" }]).to_string()));
        }
        None
    });
    let r = rig("reads", stub.clone(), clients(), true);
    let fresh = |a: &str| json!({ "accessToken": a, "refreshToken": "R", "expiresAt": o::now_ms() + 3_600_000.0 });
    seed_with(
        &r,
        "g1",
        "google",
        "me@x.com",
        json!({ "gmail": { "on": true }, "gcal": { "on": true, "selection": { "calendars": ["team@x"] } } }),
        fresh("A-me"),
    );
    seed_with(&r, "g2", "google", "work@x.com", json!({ "gmail": { "on": true } }), fresh("A-work"));
    seed_with(&r, "g3", "google", "off@x.com", json!({ "gmail": { "on": false } }), fresh("A-off"));
    seed_with(
        &r,
        "m1",
        "microsoft",
        "me@corp.com",
        json!({ "outlook": { "on": true }, "outlookcal": { "on": true }, "onedrive": { "on": true } }),
        fresh("A-ms"),
    );
    seed_with(&r, "j1", "atlassian", "j@x.com", json!({ "jira": { "on": true } }), fresh("A-j"));
    seed_with(
        &r,
        "d1",
        "discord",
        "dd",
        json!({ "discord": { "on": true, "selection": { "servers": ["s2"] } } }),
        fresh("A-d"),
    );
    let read = |kind: &'static str, query: Option<&'static str>| {
        let accounts = r.accounts.clone();
        async move {
            let mut out = Vec::new();
            for e in accounts.read_entries(kind).await {
                out.extend(
                    nekko_connectors::fetch_entry(&*accounts.http, &e.unwrap(), query)
                        .await
                        .unwrap()
                        .as_array()
                        .unwrap()
                        .clone(),
                );
            }
            out
        }
    };
    // Gmail: both accounts with it on, none of the one that is off; each item names its account.
    let mail = read("gmail", None).await;
    assert_eq!(
        mail.iter()
            .map(|i| (i["id"].as_str().unwrap(), i["title"].as_str().unwrap(), i["subtitle"].as_str().unwrap()))
            .collect::<Vec<_>>(),
        vec![("m1", "Invoice", "me@x.com \u{b7} bob@x.com"), ("m2", "Invoice", "work@x.com \u{b7} bob@x.com")]
    );
    // Calendar: the chosen calendar, the next 14 days.
    let cal = read("gcal", None).await;
    assert_eq!(cal[0]["subtitle"], "me@x.com \u{b7} Event 2026-12-15 09:00");
    let req = &stub.calls("https://www.googleapis.com/calendar/v3/calendars/team%40x/events")[0];
    let q = url::Url::parse(&req.url).unwrap();
    let get = |k: &str| q.query_pairs().find(|(n, _)| n == k).map(|(_, v)| v.into_owned()).unwrap();
    let (from, to) = (
        nekko_connectors::js::date_ms(Some(&json!(get("timeMin")))),
        nekko_connectors::js::date_ms(Some(&json!(get("timeMax")))),
    );
    assert_eq!(to - from, 14.0 * 86_400_000.0);
    assert_eq!(get("singleEvents"), "true");
    assert_eq!(read("outlook", None).await[0]["subtitle"], "me@corp.com \u{b7} Ann");
    assert_eq!(read("outlookcal", None).await[0]["title"], "Review");
    assert_eq!(read("onedrive", None).await[0]["subtitle"], "me@corp.com \u{b7} OneDrive File");
    let jira = read("jira", None).await;
    assert_eq!(jira[0]["title"], "ENG-1 Fix");
    assert_eq!(jira[0]["url"], "https://acme.atlassian.net/browse/ENG-1");
    assert_eq!(jira[0]["subtitle"], "j@x.com \u{b7} Bug \u{b7} Open");
    // Discord with no bot token lists the chosen servers only.
    let servers = read("discord", None).await;
    assert_eq!(servers.iter().map(|s| s["title"].as_str().unwrap()).collect::<Vec<_>>(), vec!["B"]);
    // Every request carried the account's own token.
    assert!(
        stub.calls("https://gmail.googleapis.com").iter().all(|c| c
            .headers
            .iter()
            .any(|(k, v)| k == "Authorization" && (v == "Bearer A-me" || v == "Bearer A-work")))
    );
    // The snippets path reads the same entries and keeps the label.
    let mut entries = Vec::new();
    for e in r.accounts.read_entries("gmail").await {
        entries.push(e.unwrap());
    }
    let snippets = nekko_connectors::snippets(&*r.accounts.http, &entries, None, Duration::from_secs(5)).await;
    assert_eq!(snippets.len(), 2);
    assert!(snippets[0]["body"].as_str().unwrap().starts_with("me@x.com"), "{}", snippets[0]);
    assert_eq!(snippets[0]["origin"], "gmail");
    // An account whose token cannot be renewed is named in its error and the others still read.
    r.accounts
        .mark_async(
            "connector:g2",
            &o::TokenStore::new(&r.dir).get("connector:g2").unwrap(),
            "expired",
            "The sign-in has ended. Reconnect.",
        )
        .await;
    let entries = r.accounts.read_entries("gmail").await;
    assert_eq!(
        (entries[0].is_ok(), entries[1].clone().unwrap_err()),
        (true, "work@x.com: The sign-in has ended. Reconnect.".to_string())
    );
}

#[test]
fn kinds_an_account_serves_are_reported_connected_without_a_key() {
    let settings = json!({
        "connectors": [{ "kind": "linear", "connected": true, "token": "lin_api_x" }],
        "connectorAccounts": [
            { "id": "a", "products": { "gmail": { "on": true }, "gcal": { "on": false }, "linear": { "on": true } } },
            { "id": "b", "products": { "gmail": { "on": true } } },
        ],
    });
    assert_eq!(served_kinds(&settings), vec!["gmail".to_string(), "linear".to_string()]);
    // Linear has a key-based entry already; Gmail does not.
    assert_eq!(served_entries(&settings), vec![json!({ "kind": "gmail", "connected": true, "via": "accounts" })]);
    assert_eq!(served_entries(&json!({})), Vec::<Value>::new());
}

// ---- Gmail: save drafts and send email, a permission of its own (#6107) ----

const COMPOSE: &str = "https://www.googleapis.com/auth/gmail.compose";

/// Google as above, but code `cc` is a compose sign-in that was allowed, and `cd` one that was unticked.
fn google_compose() -> Arc<Stub> {
    Stub::new(move |req| {
        let body = req.body.clone().unwrap_or_default();
        if req.url == "https://oauth2.googleapis.com/token" {
            if body.contains("grant_type=refresh_token") {
                return Some((
                    200,
                    json!({ "access_token": "AT-refreshed", "expires_in": 3600, "scope": google_scope(&["gmail"]) })
                        .to_string(),
                ));
            }
            let code = body.split('&').find_map(|p| p.strip_prefix("code=")).unwrap_or("");
            let mut scope = google_scope(&["gmail"]);
            if code == "cc" {
                scope = format!("{scope} {COMPOSE}");
            }
            return Some((
                200,
                json!({ "access_token": format!("AT-{code}"), "refresh_token": format!("RT-{code}"), "expires_in": 3600, "scope": scope })
                    .to_string(),
            ));
        }
        if req.url == "https://openidconnect.googleapis.com/v1/userinfo" {
            let auth = req.headers.iter().find(|(k, _)| k == "Authorization").map(|(_, v)| v.as_str()).unwrap_or("");
            let (sub, email) = if auth.ends_with("c2") { ("s2", "work@x.com") } else { ("s1", "me@x.com") };
            return Some((200, json!({ "sub": sub, "email": email }).to_string()));
        }
        None
    })
}

async fn gmail_account(r: &mut Rig) -> String {
    let (_, s) = r.flow(vec![json!("google"), json!(["gmail"])], "c1").await;
    s["accountId"].as_str().unwrap().to_string()
}

async fn allow_compose(r: &mut Rig, id: &str, code: &str) -> (Value, Value) {
    let opts = json!({ "accountId": id, "access": "compose" });
    r.flow(vec![json!("google"), json!([]), opts], code).await
}

#[tokio::test]
async fn a_default_sign_in_is_read_only_and_an_old_account_stays_that_way() {
    let mut r = rig("compose-default", google_compose(), clients(), true);
    let (begun, _) = r.flow(vec![json!("google"), json!(["gmail"])], "c1").await;
    let auth = url::Url::parse(begun["authUrl"].as_str().unwrap()).unwrap();
    let scope = auth.query_pairs().find(|(k, _)| k == "scope").unwrap().1.into_owned();
    assert!(scope.contains("gmail.readonly") && !scope.contains("compose"), "{scope}");
    let list = r.list().await;
    assert_eq!(products_of(&list[0])["gmail"], json!({ "on": true }));
    // Nothing asked, so nothing was refused or re-consented: the gate says it can only read.
    let e = r.accounts.gmail_compose(None).await.unwrap_err();
    assert!(e.contains("me@x.com can only read email"), "{e}");
}

#[tokio::test]
async fn adding_the_permission_asks_for_that_scope_alone_on_the_same_account() {
    let mut r = rig("compose-add", google_compose(), clients(), true);
    let id = gmail_account(&mut r).await;
    let (begun, status) = allow_compose(&mut r, &id, "cc").await;
    assert_eq!((status["state"].clone(), status["merged"].clone()), (json!("success"), json!(true)), "{status}");
    let auth = url::Url::parse(begun["authUrl"].as_str().unwrap()).unwrap();
    let q = |k: &str| auth.query_pairs().find(|(n, _)| n == k).map(|(_, v)| v.into_owned());
    let scope = q("scope").unwrap();
    assert!(scope.contains(COMPOSE) && !scope.contains("readonly"), "{scope}");
    assert_eq!(q("login_hint").as_deref(), Some("me@x.com"));
    assert_eq!(q("include_granted_scopes").as_deref(), Some("true"));
    let list = r.list().await;
    assert_eq!(list.len(), 1, "no twin");
    let gmail = &products_of(&list[0])["gmail"];
    assert_eq!(
        (gmail["on"].clone(), gmail["compose"].clone(), gmail["composeGranted"].clone()),
        (json!(true), json!(true), json!(true))
    );
    // The scopes (and the token) stay in the token store, never in the settings.
    let saved = std::fs::read_to_string(r.dir.join("settings.json")).unwrap();
    assert!(!saved.contains("AT-cc") && !saved.contains("gmail.compose"), "{saved}");
    let (email, token) = r.accounts.gmail_compose(None).await.unwrap();
    assert_eq!((email.as_str(), token.as_str()), ("me@x.com", "AT-cc"));
}

#[tokio::test]
async fn turning_it_off_stops_it_at_once_and_the_grant_stays_for_turning_it_back_on() {
    let mut r = rig("compose-off", google_compose(), clients(), true);
    let id = gmail_account(&mut r).await;
    allow_compose(&mut r, &id, "cc").await;
    assert!(r.accounts.gmail_compose(None).await.is_ok());
    let off = r
        .accounts
        .route("connectorAccount:update", &[json!(id), json!({ "products": { "gmail": { "compose": false } } })])
        .await
        .unwrap();
    let gmail = &off[0]["products"]["gmail"];
    assert_eq!(
        (gmail["compose"].clone(), gmail["composeGranted"].clone(), gmail["on"].clone()),
        (json!(false), json!(true), json!(true))
    );
    let e = r.accounts.gmail_compose(None).await.unwrap_err();
    assert!(e.contains("can only read email") && e.contains("Save drafts and send email"), "{e}");
    // Google was asked for nothing: it is a switch here, and no revoke went out.
    // On again needs no sign-in while the grant is there.
    r.accounts
        .route("connectorAccount:update", &[json!(id), json!({ "products": { "gmail": { "compose": true } } })])
        .await
        .unwrap();
    assert!(r.accounts.gmail_compose(None).await.is_ok());
}

#[tokio::test]
async fn it_cannot_be_switched_on_without_googles_yes_and_unticking_leaves_the_account_reading() {
    let mut r = rig("compose-declined", google_compose(), clients(), true);
    let id = gmail_account(&mut r).await;
    let e = r
        .accounts
        .route("connectorAccount:update", &[json!(id), json!({ "products": { "gmail": { "compose": true } } })])
        .await
        .unwrap_err();
    assert!(e.contains("Google has not allowed this yet"), "{e}");
    // Unticked on Google's page: the account is saved as it was, noting the refusal.
    let (_, status) = allow_compose(&mut r, &id, "cd").await;
    assert_eq!(status["state"], "success", "{status}");
    let list = r.list().await;
    let gmail = &products_of(&list[0])["gmail"];
    assert_eq!(
        (gmail["on"].clone(), gmail["compose"].clone(), gmail["composeMissing"].clone()),
        (json!(true), json!(false), json!("declined"))
    );
    assert!(gmail.get("composeGranted").is_none());
    assert!(r.accounts.gmail_compose(None).await.unwrap_err().contains("can only read email"));
    // Reading still works: the token is the account's and the product is on.
    assert!(r.accounts.read_entries("gmail").await[0].is_ok());
}

#[tokio::test]
async fn the_permission_is_added_for_the_chosen_account_only() {
    let mut r = rig("compose-other", google_compose(), clients(), true);
    let id = gmail_account(&mut r).await;
    // The browser signed in as the other person: nothing changes and nothing is kept.
    let (_, status) = allow_compose(&mut r, &id, "c2").await;
    assert_eq!(status["state"], "error", "{status}");
    assert!(status["message"].as_str().unwrap().contains("different Google account"), "{status}");
    assert_eq!(r.list().await.len(), 1);
    assert!(!r.tokens().to_string().contains("AT-c2"));
    // Not a connected account, not Google, not Gmail-on: refused before the browser opens.
    let bad = |args: Vec<Value>| {
        let accounts = r.accounts.clone();
        async move { accounts.route("connectorAccount:begin", &args).await }
    };
    assert!(bad(vec![json!("google"), json!([]), json!({ "accountId": "nope", "access": "compose" })]).await.is_err());
    assert!(bad(vec![json!("google"), json!([]), json!({ "access": "compose" })]).await.is_err());
    assert!(bad(vec![json!("google"), json!([]), json!({ "accountId": id, "access": "write" })]).await.is_err());
}

#[tokio::test]
async fn the_gate_names_what_to_do_and_picks_among_accounts() {
    let mut r = rig("compose-gate", google_compose(), clients(), true);
    let none = r.accounts.gmail_compose(None).await.unwrap_err();
    assert!(none.starts_with("No Gmail account is connected."), "{none}");
    let a = gmail_account(&mut r).await;
    r.flow(vec![json!("google"), json!(["gmail"])], "c2").await;
    let two = r.accounts.gmail_compose(None).await.unwrap_err();
    assert!(two.contains("None of your Gmail accounts (me@x.com, work@x.com)"), "{two}");
    assert!(
        r.accounts
            .gmail_compose(Some("nobody@x.com"))
            .await
            .unwrap_err()
            .contains("No connected Gmail account matches")
    );
    allow_compose(&mut r, &a, "cc").await;
    // One account has it: it is the one, named or not; the other reads only.
    assert_eq!(r.accounts.gmail_compose(None).await.unwrap().0, "me@x.com");
    assert_eq!(r.accounts.gmail_compose(Some("ME@x.com")).await.unwrap().0, "me@x.com");
    assert!(r.accounts.gmail_compose(Some("work@x.com")).await.unwrap_err().contains("work@x.com can only read email"));
    // Turning Gmail itself off ends it too.
    r.accounts
        .route("connectorAccount:update", &[json!(a), json!({ "products": { "gmail": { "on": false } } })])
        .await
        .unwrap();
    assert!(r.accounts.gmail_compose(Some("me@x.com")).await.is_err());
}

/// Slack's endpoints. Code `c1` is mika in Nekko Labs, `c2` mika in Acme; a code ending in `-short` gets a
/// token about to end. `#builds` is Nekko Labs' channel, `#ops` Acme's.
fn slack(renewal: &'static str) -> Arc<Stub> {
    const SCOPES: &str = "channels:read,groups:read,channels:history,groups:history,search:read,chat:write";
    Stub::new(move |r| {
        let auth = r.headers.iter().find(|(k, _)| k == "Authorization").map(|(_, v)| v.clone()).unwrap_or_default();
        let acme = auth.contains("acme");
        let body = r.body.clone().unwrap_or_default();
        let answer = match r.url.split('?').next().unwrap() {
            "https://slack.com/api/oauth.v2.access" if body.contains("grant_type=refresh_token") => renewal.to_string(),
            "https://slack.com/api/oauth.v2.access" => {
                let who = if body.contains("code=c2") { "acme" } else { "labs" };
                let left = if body.contains("-short") { 30 } else { 43200 };
                json!({ "ok": true, "authed_user": { "id": "U1", "scope": SCOPES, "access_token": format!("tok-{who}"),
                    "refresh_token": format!("ref-{who}"), "expires_in": left, "token_type": "user" } })
                .to_string()
            }
            "https://slack.com/api/auth.test" => {
                let (team, id) = if acme { ("Acme", "T2") } else { ("Nekko Labs", "T1") };
                json!({ "ok": true, "team": team, "team_id": id, "user": "mika", "user_id": "U1" }).to_string()
            }
            _ if auth.contains("gone") => json!({ "ok": false, "error": "token_revoked" }).to_string(),
            "https://slack.com/api/chat.postMessage" => {
                json!({ "ok": true, "channel": "C1", "ts": "9.1" }).to_string()
            }
            "https://slack.com/api/conversations.list" => {
                let name = if acme { "ops" } else { "builds" };
                json!({ "ok": true, "channels": [{ "id": format!("C-{name}"), "name": name }] }).to_string()
            }
            "https://slack.com/api/conversations.history" => {
                json!({ "ok": true, "messages": [{ "ts": "2000.0", "text": "build failed" }] }).to_string()
            }
            "https://slack.com/api/search.messages" => {
                json!({ "ok": true, "messages": { "matches": [{ "ts": "1.1", "text": "hi", "channel": { "name": "ops" } }] } })
                    .to_string()
            }
            "https://slack.com/api/auth.revoke" => json!({ "ok": true, "revoked": true }).to_string(),
            _ => return None,
        };
        Some((200, answer))
    })
}

const RENEWED: &str =
    r#"{"ok":true,"access_token":"tok-labs-2","refresh_token":"ref-labs-2","expires_in":43200,"token_type":"user"}"#;

fn slack_args() -> Vec<Value> {
    vec![json!("slack"), json!(["slack"])]
}

fn post(text: &str) -> Value {
    json!({ "channel": "#builds", "text": text })
}

// One test: the ports are fixed, so two of these at once would take each other's.
#[tokio::test]
async fn slack_signs_in_and_automations_use_it() {
    let http = slack(RENEWED);
    let mut r = rig("slack", http.clone(), clients(), true);

    // Signing in: the registered address, the person's permissions, no secret.
    let (begun, status) = r.flow(slack_args(), "c1").await;
    assert_eq!(status["state"], "success", "{status}");
    let auth = begun["authUrl"].as_str().unwrap();
    assert!(a::SLACK_PORTS.iter().any(|p| auth.contains(&format!("localhost%3A{p}%2Fcallback"))), "{auth}");
    let sent = http.calls("https://slack.com/api/oauth.v2.access")[0].body.clone().unwrap();
    assert!(sent.contains("code_verifier=") && !sent.contains("client_secret"), "{sent}");
    let list = r.list().await;
    assert_eq!((&list[0]["account"], &list[0]["workspace"]), (&json!("Nekko Labs"), &json!("@mika")));
    assert_eq!(list[0]["products"]["slack"]["on"], true);
    assert!(!r.settings.get().to_string().contains("tok-"));

    // Posting is as the person, with the account's token; with one workspace nothing has to be named.
    let run = json!({ "run": { "workflowName": "Invoice" } });
    let out = r.accounts.slack_post(&post("done"), &run).await;
    assert_eq!(out["isError"], Value::Null, "{out}");
    let sent = &http.calls("https://slack.com/api/chat.postMessage")[0];
    assert!(sent.headers.iter().any(|(_, v)| v == "Bearer tok-labs"));

    // The same person in a second workspace is a second account, and a post must then say which.
    let (_, status) = r.flow(slack_args(), "c2").await;
    assert_eq!(status["merged"], false);
    let out = r.accounts.slack_post(&post("done"), &run).await;
    assert!(out["output"].as_str().unwrap().contains("Nekko Labs, Acme"), "{out}");
    let mut named = post("done");
    named["account"] = json!("acme");
    assert_eq!(r.accounts.slack_post(&named, &run).await["isError"], Value::Null);
    assert_eq!(http.calls("https://slack.com/api/chat.postMessage").len(), 2);
    named["account"] = json!("Other");
    assert!(r.accounts.slack_post(&named, &run).await["output"].as_str().unwrap().contains("matches"));

    // A trigger finds its channel in the workspace that has it.
    let got = r.accounts.slack_poll(&json!({ "channel": "#ops" }), 1000.0).await.unwrap();
    assert_eq!(got["events"].as_array().unwrap().len(), 1);
    assert_eq!((&got["events"][0]["id"], &got["nextCursor"]), (&json!("C-ops:2000.0"), &json!(2_000_000)));
    let none = r.accounts.slack_poll(&json!({ "channel": "#nowhere" }), 1000.0).await.unwrap_err();
    assert!(none.contains("not found"), "{none}");

    // Both are read in a chat.
    for e in r.accounts.read_entries("slack").await {
        let items = nekko_connectors::fetch_entry(http.as_ref(), &e.unwrap(), Some("in:#ops hello")).await.unwrap();
        assert!(items[0]["subtitle"].as_str().unwrap().ends_with("#ops"), "{items}");
    }

    // Slack took the sign-in away: the account says so, a post says to sign in again, the other still works.
    let labs = list[0]["id"].as_str().unwrap().to_string();
    let key = format!("connector:{labs}");
    let mut t = r.accounts.tokens.get(&key).unwrap();
    t["accessToken"] = json!("tok-gone");
    r.accounts.tokens.set(&key, t).unwrap();
    named["account"] = json!("Nekko Labs");
    let out = r.accounts.slack_post(&named, &run).await;
    let reason = nekko_automation::needs::action_reason(Some("slack"), out["output"].as_str().unwrap()).unwrap();
    assert_eq!((&reason["kind"], &reason["need"]["id"]), (&json!("signIn"), &json!("slack")));
    assert_eq!(r.list().await[0]["status"], "expired");
    assert!(r.accounts.slack_poll(&json!({ "channel": "#ops" }), 1000.0).await.is_ok());
    let out = r.accounts.slack_poll(&json!({ "channel": "#builds" }), 1000.0).await.unwrap_err();
    assert!(out.contains("Sign in again"), "{out}");

    // Signing in again repairs the same account.
    let (_, status) = r.flow(slack_args(), "c1-short").await;
    assert_eq!((&status["merged"], &status["accountId"]), (&json!(true), &json!(labs)));
    assert_eq!(r.list().await[0]["status"], "ok");

    // That token is about to end: the next use renews it and keeps the new refresh token.
    named["account"] = json!(labs);
    assert_eq!(r.accounts.slack_post(&named, &run).await["isError"], Value::Null);
    let kept = r.accounts.tokens.get(&key).unwrap();
    assert_eq!((&kept["accessToken"], &kept["refreshToken"]), (&json!("tok-labs-2"), &json!("ref-labs-2")));
    assert!(kept["scopes"].as_str().unwrap().contains("chat:write"));

    // Removing it ends the access token at Slack.
    r.accounts.route("connectorAccount:remove", &[json!(labs)]).await.unwrap();
    let ended = http.calls("https://slack.com/api/auth.revoke");
    assert!(ended[0].headers.iter().any(|(_, v)| v == "Bearer tok-labs-2"));

    // Every registered address taken: say so, and open nothing.
    let mut held = Vec::new();
    for p in a::SLACK_PORTS {
        held.extend(tokio::net::TcpListener::bind(("127.0.0.1", *p)).await.ok());
    }
    let e = r.accounts.route("connectorAccount:begin", &slack_args()).await.unwrap_err();
    assert!(e.contains("28473"), "{e}");
}
