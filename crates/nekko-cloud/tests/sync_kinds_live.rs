//! Chats turned off on one computer (#3089), against the local Nekko Cloud dev
//! stack: nothing of it goes up or comes down while off, and turning it back on
//! brings what arrived meanwhile. Skipped unless `NEKKO_CLOUD_ITEST_URL` is set:
//!
//!   cd apps/nekko-agent-api && DEV_CODE=123456 npm run dev:local
//!   NEKKO_CLOUD_ITEST_URL=http://127.0.0.1:4330 cargo test -p nekko-cloud --test sync_kinds_live -- --nocapture

use nekko_cloud::reusable::{Item, Store};
use nekko_cloud::vault::FileVault;
use nekko_cloud::{Cloud, Options};
use nekko_store::SessionStore;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::Mutex;

const CODE: &str = "123456";

struct Device {
    cloud: Arc<Cloud>,
    store: Arc<SessionStore>,
    _dir: tempfile::TempDir,
}

fn device(url: &str, label: &str) -> Device {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(SessionStore::new(dir.path()));
    let cloud = Cloud::new(Options {
        dir: dir.path().join("cloud"),
        api_url: url.into(),
        device_label: label.into(),
        sessions: store.clone(),
        vault: Box::new(FileVault::new(dir.path().join("cloud").join("secrets.json"))),
        publish: Arc::new(|_| {}),
        busy: Arc::new(|_| false),
    });
    Device { cloud, store, _dir: dir }
}

async fn call(d: &Device, channel: &str, args: Value) -> Result<Value, String> {
    d.cloud.route(channel, args.as_array().unwrap()).await
}

async fn sign_in(d: &Device, email: &str) {
    call(d, "cloud:sendCode", json!([email])).await.unwrap();
    let s = call(d, "cloud:verifyCode", json!([email, CODE])).await.unwrap();
    assert!(s["signedIn"] == true, "sign-in didn't finish");
}

fn chat(id: &str, text: &str, updated: f64) -> Value {
    json!({ "id": id, "title": id, "messages": [{ "role": "user", "content": text }], "createdAt": 1.0, "updatedAt": updated })
}

#[derive(Default)]
struct Reusable(Mutex<BTreeMap<String, Item>>);

impl Store for Reusable {
    fn snapshot(&self) -> Result<BTreeMap<String, Item>, String> {
        Ok(self.0.lock().unwrap().clone())
    }
    fn compare_set(&self, id: &str, expected: Option<&Item>, next: Option<&Item>) -> Result<bool, String> {
        let mut map = self.0.lock().unwrap();
        if map.get(id) != expected {
            return Ok(false);
        }
        if let Some(item) = next {
            map.insert(id.into(), item.clone());
        } else {
            map.remove(id);
        }
        Ok(true)
    }
}

#[tokio::test]
async fn two_computers_opt_in_to_saved_prompts_and_personal_skills() {
    let Ok(url) = std::env::var("NEKKO_CLOUD_ITEST_URL") else { return };
    let email = format!("reusable-itest-{}@example.com", std::process::id());
    let (a, b) = (device(&url, "Desk"), device(&url, "Laptop"));
    let (desk, laptop) = (Arc::new(Reusable::default()), Arc::new(Reusable::default()));
    a.cloud.attach_reusable(desk.clone());
    b.cloud.attach_reusable(laptop.clone());
    let prompt = |id: &str, body: &str| Item::Prompt { id: id.into(), name: "Prompt".into(), body: body.into() };
    let p = prompt("p1", "private prompt text");
    let existing = prompt("p2", "saved on laptop before opting in");
    let skill = Item::Skill { name: "my-skill".into(), template: "private skill text".into() };
    desk.compare_set(&p.key(), None, Some(&p)).unwrap();
    desk.compare_set(&skill.key(), None, Some(&skill)).unwrap();
    laptop.compare_set(&existing.key(), None, Some(&existing)).unwrap();
    sign_in(&a, &email).await;
    let recovery = call(&a, "sync:turnOn", json!([])).await.unwrap()["recoveryKey"].as_str().unwrap().to_owned();
    sign_in(&b, &email).await;
    call(&b, "sync:restore", json!([recovery])).await.unwrap();
    assert_eq!(a.cloud.status()["sync"]["kinds"]["reusable"], false);
    call(&a, "sync:now", json!([])).await.unwrap();
    call(&b, "sync:setKind", json!(["reusable", true])).await.unwrap();
    call(&b, "sync:now", json!([])).await.unwrap();
    assert_eq!(laptop.snapshot().unwrap().len(), 1);
    call(&a, "sync:now", json!([])).await.unwrap();
    assert!(!desk.snapshot().unwrap().contains_key(&existing.key()));
    call(&a, "sync:setKind", json!(["reusable", true])).await.unwrap();
    call(&a, "sync:now", json!([])).await.unwrap();
    call(&b, "sync:now", json!([])).await.unwrap();
    assert_eq!(laptop.snapshot().unwrap(), desk.snapshot().unwrap());
    assert_eq!(laptop.snapshot().unwrap().len(), 3);
    assert!(b.cloud.status()["sync"]["reusableVersion"].as_u64().unwrap() >= 2);
    call(&b, "sync:setKind", json!(["reusable", false])).await.unwrap();
    let updated = prompt("p1", "edited on desk");
    desk.compare_set(&p.key(), Some(&p), Some(&updated)).unwrap();
    desk.compare_set(&skill.key(), Some(&skill), None).unwrap();
    call(&a, "sync:now", json!([])).await.unwrap();
    call(&b, "sync:now", json!([])).await.unwrap();
    assert_eq!(laptop.snapshot().unwrap().get(&p.key()), Some(&p));
    assert!(laptop.snapshot().unwrap().contains_key(&skill.key()));
    call(&b, "sync:setKind", json!(["reusable", true])).await.unwrap();
    call(&b, "sync:now", json!([])).await.unwrap();
    let got = laptop.snapshot().unwrap();
    assert_eq!(got.get(&updated.key()), Some(&updated));
    assert_eq!(got.get(&existing.key()), Some(&existing));
    assert!(!got.contains_key(&skill.key()));
}

#[tokio::test]
async fn configurations_converge_without_losing_offline_edits() {
    let Ok(url) = std::env::var("NEKKO_CLOUD_ITEST_URL") else { return };
    let email = format!("config-{}@example.com", std::process::id());
    let (a, b) = (device(&url, "Desk"), device(&url, "Laptop"));
    let (desk, laptop) = (Arc::new(Reusable::default()), Arc::new(Reusable::default()));
    a.cloud.attach_reusable(desk.clone());
    b.cloud.attach_reusable(laptop.clone());
    let mode = |name: &str| Item::Mode {
        id: "focus".into(),
        name: name.into(),
        icon: "bolt".into(),
        options: json!({"effort":"high"}),
    };
    let workflow = Item::Workflow { options: json!({"mode":"raw","retry":false}) };
    assert!(!Item::Workflow { options: json!({"path":"local"}) }.valid());
    desk.compare_set("mode:focus", None, Some(&mode("A"))).unwrap();
    laptop.compare_set("mode:focus", None, Some(&mode("B"))).unwrap();
    desk.compare_set(&workflow.key(), None, Some(&workflow)).unwrap();
    sign_in(&a, &email).await;
    let recovery = call(&a, "sync:turnOn", json!([])).await.unwrap()["recoveryKey"].clone();
    let mut first = chat("s_1_cfg", "first", 10.0);
    first["effort"] = json!("high");
    a.store.put_synced(&first).unwrap();
    call(&a, "sync:setKind", json!(["reusable", true])).await.unwrap();
    call(&a, "sync:now", json!([])).await.unwrap();
    sign_in(&b, &email).await;
    call(&b, "sync:restore", json!([recovery])).await.unwrap();
    call(&b, "sync:setKind", json!(["reusable", true])).await.unwrap();
    for d in [&b, &a, &b, &a] {
        call(d, "sync:now", json!([])).await.unwrap();
    }
    let both = desk.snapshot().unwrap();
    assert_eq!(both, laptop.snapshot().unwrap());
    assert_eq!(both.len(), 3);
    assert_eq!(both.get(&workflow.key()), Some(&workflow));
    assert!(both.values().any(|v| matches!(v,Item::Mode{name,..} if name=="A (conflict)")));
    assert_eq!(b.store.get("s_1_cfg").unwrap()["effort"], "high");
    first["effort"] = json!("low");
    first["updatedAt"] = json!(20.0);
    a.store.put_synced(&first).unwrap();
    for d in [&a, &b] {
        call(d, "sync:now", json!([])).await.unwrap();
    }
    assert_eq!(b.store.get("s_1_cfg").unwrap()["effort"], "low");
    assert_eq!(both, laptop.snapshot().unwrap());
    assert!(laptop.compare_set("mode:focus", Some(&mode("B")), None).unwrap());
    for d in [&b, &a] {
        call(d, "sync:now", json!([])).await.unwrap();
    }
    assert!(!desk.snapshot().unwrap().contains_key("mode:focus"));
}

fn text(d: &Device, id: &str) -> Option<String> {
    d.store.get(id).map(|c| c["messages"][0]["content"].as_str().unwrap_or("").to_string())
}

#[tokio::test]
async fn chats_off_on_one_computer_holds_both_ways_and_back_on_catches_up() {
    let Ok(url) = std::env::var("NEKKO_CLOUD_ITEST_URL") else {
        eprintln!("NEKKO_CLOUD_ITEST_URL not set; skipping");
        return;
    };
    let email = format!("kinds-itest-{}@example.com", std::process::id());
    let (a, b) = (device(&url, "Desk"), device(&url, "Laptop"));

    // A syncs a chat; B joins with the recovery key and has it.
    sign_in(&a, &email).await;
    let recovery = call(&a, "sync:turnOn", json!([])).await.unwrap()["recoveryKey"].as_str().unwrap().to_string();
    a.store.put_synced(&chat("s_1_aaa", "first", 10.0)).unwrap();
    call(&a, "sync:now", json!([])).await.unwrap();
    sign_in(&b, &email).await;
    call(&b, "sync:restore", json!([recovery])).await.unwrap();
    assert_eq!(text(&b, "s_1_aaa").as_deref(), Some("first"));
    let s = b.cloud.status();
    assert_eq!(s["sync"]["kinds"], json!({ "chats": true, "library": true }));

    // B turns Chats off. An unknown kind is refused.
    assert!(call(&b, "sync:setKind", json!(["photos", false])).await.is_err());
    let off = call(&b, "sync:setKind", json!(["chats", false])).await.unwrap();
    assert_eq!(off["sync"]["kinds"]["chats"], false);
    assert_eq!(off["sync"]["kinds"]["library"], true);

    // While off: A's new chat and edit don't reach B, and B's new chat doesn't reach A.
    a.store.put_synced(&chat("s_1_aaa", "edited on A", 20.0)).unwrap();
    a.store.put_synced(&chat("s_2_bbb", "new on A", 21.0)).unwrap();
    call(&a, "sync:now", json!([])).await.unwrap();
    b.store.put_synced(&chat("s_3_ccc", "new on B", 22.0)).unwrap();
    call(&b, "sync:now", json!([])).await.unwrap();
    assert!(b.cloud.status()["sync"]["phase"] == "idle", "B isn't idle with Chats off");
    assert_eq!(text(&b, "s_1_aaa").as_deref(), Some("first"));
    assert!(b.store.get("s_2_bbb").is_none(), "a chat came down while Chats was off");
    call(&a, "sync:now", json!([])).await.unwrap();
    assert!(a.store.get("s_3_ccc").is_none(), "a chat went up while Chats was off");

    // Back on: B pulls what it passed over and pushes what it kept.
    let on = call(&b, "sync:setKind", json!(["chats", true])).await.unwrap();
    assert_eq!(on["sync"]["kinds"]["chats"], true);
    call(&b, "sync:now", json!([])).await.unwrap();
    assert_eq!(text(&b, "s_1_aaa").as_deref(), Some("edited on A"));
    assert_eq!(text(&b, "s_2_bbb").as_deref(), Some("new on A"));
    call(&a, "sync:now", json!([])).await.unwrap();
    assert_eq!(text(&a, "s_3_ccc").as_deref(), Some("new on B"));
}
