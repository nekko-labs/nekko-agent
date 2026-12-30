//! Two devices of one account and one look, against a stub of the account's profile.

use super::*;
use crate::vault::{FileVault, Vault};
use crate::{Options, SessionStore};
use std::sync::Mutex;

#[derive(Default)]
struct Mine(Mutex<Option<Value>>);

impl Store for Mine {
    fn get(&self) -> Option<Value> {
        lock(&self.0).clone()
    }
    fn compare_set(&self, expected: Option<&Value>, next: &Value) -> Result<bool, String> {
        let mut mine = lock(&self.0);
        if mine.as_ref() != expected || !next.is_object() {
            return Ok(false);
        }
        *mine = Some(next.clone());
        Ok(true)
    }
}

/// The account's look and number, and how often its profile was asked for.
#[derive(Default)]
struct Account {
    look: Value,
    rev: u64,
    calls: usize,
}

async fn api(keeps_looks: bool) -> (String, Arc<Mutex<Account>>) {
    let account = Arc::new(Mutex::new(Account::default()));
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let shared = account.clone();
    let app = axum::Router::new().fallback(move |req: axum::extract::Request| {
        let shared = shared.clone();
        async move {
            let path = req.uri().path().to_string();
            let put = req.method() == axum::http::Method::PUT;
            let body = axum::body::to_bytes(req.into_body(), 1 << 20).await.unwrap();
            let mut a = lock(&shared);
            let answer = match path.as_str() {
                "/v1/auth/me" => {
                    let mut me = json!({ "id": "u1", "email": "a@b.c", "plan": "free", "canSync": false });
                    if keeps_looks {
                        me["lookRev"] = json!(a.rev);
                    }
                    json!({ "account": me })
                }
                PATH => {
                    a.calls += 1;
                    if put {
                        a.look = serde_json::from_slice::<Value>(&body).unwrap()["look"].clone();
                        a.rev += 1;
                    }
                    json!({ "look": a.look, "lookRev": a.rev })
                }
                _ => json!({}),
            };
            axum::Json(answer)
        }
    });
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, account)
}

fn device(url: &str, mine: Option<Value>) -> (Arc<Cloud>, Arc<Mine>, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let at = dir.path().join("cloud");
    std::fs::create_dir_all(&at).unwrap();
    let state = json!({ "account": { "id": "u1", "email": "a@b.c", "plan": "free", "canSync": false } });
    std::fs::write(at.join("state.json"), state.to_string()).unwrap();
    FileVault::new(at.join("secrets.json")).set("token", "nk_test").unwrap();
    let cloud = Cloud::new(Options {
        dir: at.clone(),
        api_url: url.into(),
        device_label: "Test".into(),
        sessions: Arc::new(SessionStore::new(dir.path())),
        vault: Box::new(FileVault::new(at.join("secrets.json"))),
        publish: Arc::new(|_| {}),
        busy: Arc::new(|_| false),
    });
    let store = Arc::new(Mine(Mutex::new(mine)));
    cloud.attach_look(store.clone());
    (cloud, store, dir)
}

fn cat(id: &str) -> Value {
    json!({ "name": "Personal", "color": 0, "icon": { "kind": "cat", "id": id } })
}

#[tokio::test]
async fn one_look_on_every_device_of_the_account_on_any_plan() {
    let (url, account) = api(true).await;
    let (desk, desk_look, _a) = device(&url, Some(cat("sumi")));
    let (laptop, laptop_look, _b) = device(&url, Some(cat("yuzu")));
    let (fresh, fresh_look, _c) = device(&url, None);

    // The first device with a look gives it; one that signs in later takes it, its own included.
    desk.refresh().await.unwrap();
    laptop.refresh().await.unwrap();
    fresh.refresh().await.unwrap();
    assert_eq!(lock(&account).look, cat("sumi"));
    assert_eq!(laptop_look.get(), Some(cat("sumi")));
    assert_eq!(fresh_look.get(), Some(cat("sumi")));
    assert_eq!(laptop.status()["sync"]["prefsVersion"], 1, "its window reads the settings again");

    // Changed on any device, it changes on all of them.
    *lock(&laptop_look.0) = Some(cat("tora"));
    assert!(laptop.look_waits() && !desk.look_waits());
    laptop.refresh().await.unwrap();
    desk.refresh().await.unwrap();
    assert_eq!(desk_look.get(), Some(cat("tora")));

    // With nothing new, only the account is read: the look may hold a picture.
    let before = lock(&account).calls;
    desk.refresh().await.unwrap();
    laptop.refresh().await.unwrap();
    assert_eq!(lock(&account).calls, before);
}

#[tokio::test]
async fn a_nekko_cloud_without_looks_changes_nothing() {
    let (url, account) = api(false).await;
    let (desk, look, _a) = device(&url, Some(cat("sumi")));
    desk.refresh().await.unwrap();
    assert_eq!((lock(&account).calls, look.get()), (0, Some(cat("sumi"))));
}

#[test]
fn a_look_nobody_chose_is_never_given() {
    assert_eq!(decide(None, 0, None), Step::Nothing);
    assert_eq!(decide(None, 0, Some(&"mine".into())), Step::Send);
    assert_eq!(decide(None, 2, Some(&"mine".into())), Step::Read, "signing in takes the account's");
    assert_eq!(decide(Some(&(2, "a".into())), 3, Some(&"a".into())), Step::Read);
    assert_eq!(decide(Some(&(2, "a".into())), 3, Some(&"b".into())), Step::Send, "the newest change wins");
}
