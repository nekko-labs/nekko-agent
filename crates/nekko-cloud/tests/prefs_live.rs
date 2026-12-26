//! The person's look syncs between two computers (#4335), against the local
//! Nekko Cloud dev stack. Skipped unless `NEKKO_CLOUD_ITEST_URL` is set:
//!
//!   cd apps/nekko-agent-api && PORT=4337 DEV_CODE=123456 npm run dev:local
//!   NEKKO_CLOUD_ITEST_URL=http://127.0.0.1:4337 cargo test -p nekko-cloud --test prefs_live -- --nocapture

use nekko_cloud::prefs::{Snapshot, Store};
use nekko_cloud::vault::FileVault;
use nekko_cloud::{Cloud, Options};
use nekko_store::SessionStore;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

const CODE: &str = "123456";

#[derive(Default)]
struct Look(Mutex<Snapshot>, Mutex<Option<nekko_cloud::prefs::Contribution>>);

impl Look {
    fn get(&self, field: &str) -> Option<Value> {
        self.0.lock().unwrap().values.get(field).cloned()
    }
    fn set(&self, field: &str, v: Value) {
        self.0.lock().unwrap().values.insert(field.into(), v);
    }
    fn follow(&self, field: &str) {
        self.0.lock().unwrap().device_only.retain(|f| f != field);
    }
    fn pinned(&self) -> Vec<String> {
        self.0.lock().unwrap().device_only.clone()
    }
}

impl Store for Look {
    fn shares_spending(&self) -> bool {
        self.1.lock().unwrap().is_some()
    }
    fn contribution(&self) -> Option<nekko_cloud::prefs::Contribution> {
        self.1.lock().unwrap().clone()
    }
    fn snapshot(&self) -> Result<Snapshot, String> {
        Ok(self.0.lock().unwrap().clone())
    }
    fn compare_set(&self, field: &str, expected: Option<&Value>, next: Option<&Value>) -> Result<bool, String> {
        let mut s = self.0.lock().unwrap();
        if s.values.get(field) != expected {
            return Ok(false);
        }
        match next {
            Some(v) => s.values.insert(field.into(), v.clone()),
            None => s.values.remove(field),
        };
        Ok(true)
    }
    fn pin(&self, field: &str) -> Result<(), String> {
        let mut s = self.0.lock().unwrap();
        if !s.device_only.iter().any(|f| f == field) {
            s.device_only.push(field.into());
        }
        Ok(())
    }
}

struct Device {
    cloud: Arc<Cloud>,
    _dir: tempfile::TempDir,
}

fn device(url: &str, label: &str, look: Arc<Look>) -> Device {
    reopen(url, label, look, tempfile::tempdir().unwrap())
}

fn reopen(url: &str, label: &str, look: Arc<Look>, dir: tempfile::TempDir) -> Device {
    let cloud = Cloud::new(Options {
        dir: dir.path().join("cloud"),
        api_url: url.into(),
        device_label: label.into(),
        sessions: Arc::new(SessionStore::new(dir.path())),
        vault: Box::new(FileVault::new(dir.path().join("cloud").join("secrets.json"))),
        publish: Arc::new(|_| {}),
        busy: Arc::new(|_| false),
    });
    cloud.attach_prefs(look);
    Device { cloud, _dir: dir }
}

async fn call(d: &Device, channel: &str, args: Value) -> Result<Value, String> {
    d.cloud.route(channel, args.as_array().unwrap()).await
}

async fn sign_in(d: &Device, email: &str) {
    call(d, "cloud:sendCode", json!([email])).await.unwrap();
    let s = call(d, "cloud:verifyCode", json!([email, CODE])).await.unwrap();
    assert!(s["signedIn"] == true, "sign-in didn't finish");
}

#[tokio::test]
async fn a_look_follows_between_computers_and_a_joining_one_keeps_its_own() {
    let Ok(url) = std::env::var("NEKKO_CLOUD_ITEST_URL") else {
        eprintln!("NEKKO_CLOUD_ITEST_URL not set; skipping");
        return;
    };
    let email = format!("prefs-itest-{}@example.com", std::process::id());
    let (desk, laptop) = (Arc::new(Look::default()), Arc::new(Look::default()));
    let paid = |amount| {
        Some(nekko_cloud::prefs::Contribution {
            keys: Default::default(),
            month: "2026-12".into(),
            providers: std::collections::BTreeMap::from([("openai".into(), amount)]),
        })
    };
    *desk.1.lock().unwrap() = paid(3.0);
    *laptop.1.lock().unwrap() = paid(5.0);
    desk.set("spendingLimits", json!({"monthlyBudgetUsd":10}));
    desk.set("pieces", json!({ "model": "hide", "cost": "show" }));
    desk.set("theme", json!({ "mode": "dark", "preset": "midnight" }));
    // The laptop already has its own theme, and its pieces were never changed.
    laptop.set("theme", json!({ "mode": "light", "preset": "paper" }));
    let (a, b) = (device(&url, "Desk", desk.clone()), device(&url, "Laptop", laptop.clone()));

    sign_in(&a, &email).await;
    let recovery = call(&a, "sync:turnOn", json!([])).await.unwrap()["recoveryKey"].as_str().unwrap().to_owned();
    assert_eq!(a.cloud.status()["sync"]["kinds"]["prefs"], true, "on with sync");
    call(&a, "sync:now", json!([])).await.unwrap();

    // Joining: the pieces it never changed follow; its own theme is pinned, so nothing changes on its screen.
    sign_in(&b, &email).await;
    call(&b, "sync:restore", json!([recovery])).await.unwrap();
    call(&b, "sync:now", json!([])).await.unwrap();
    assert_eq!(laptop.get("pieces"), desk.get("pieces"));
    assert_eq!(laptop.get("theme"), Some(json!({ "mode": "light", "preset": "paper" })));
    assert_eq!(laptop.pinned(), vec!["theme"]);
    assert!(b.cloud.status()["sync"]["prefsVersion"].as_u64().unwrap() >= 1);

    assert_eq!(laptop.get("spendingLimits"), desk.get("spendingLimits"));
    assert_eq!(b.cloud.peer_spending("2026-12").get("openai"), Some(&3.0));
    call(&a, "sync:now", json!([])).await.unwrap();
    assert_eq!(a.cloud.peer_spending("2026-12").get("openai"), Some(&5.0));
    let tag = a.cloud.spending_tag("openai", "fake-first").unwrap();
    assert_eq!(b.cloud.spending_tag("openai", "fake-first").as_ref(), Some(&tag));
    let other = b.cloud.spending_tag("openai", "fake-second").unwrap();
    assert_ne!(tag, other);
    assert!(!tag.contains("fake-first"));
    let mut updated = paid(7.0).unwrap();
    updated.keys.insert(tag.clone(), 4.0);
    updated.keys.insert(other.clone(), 3.0);
    *laptop.1.lock().unwrap() = Some(updated);
    // A change on the laptop reaches the desk; its pinned theme doesn't.
    laptop.set("pieces", json!({ "model": "show" }));
    laptop.set("theme", json!({ "mode": "light", "preset": "sunrise" }));
    call(&b, "sync:now", json!([])).await.unwrap();
    call(&a, "sync:now", json!([])).await.unwrap();
    assert_eq!(desk.get("pieces"), Some(json!({ "model": "show" })));
    assert_eq!(desk.get("theme"), Some(json!({ "mode": "dark", "preset": "midnight" })));

    assert_eq!(a.cloud.peer_spending("2026-12").get("openai"), Some(&7.0));
    let split = a.cloud.peer_key_spending("2026-12");
    assert_eq!(split.get(&tag), Some(&4.0));
    assert_eq!(split.get(&other), Some(&3.0));
    assert!(a.cloud.peer_spending("2027-01").is_empty());
    // Close the desk while both machines accrue charges on the same key.
    let Device { cloud, _dir } = a;
    drop(cloud);
    let mut local = paid(4.0).unwrap();
    local.keys.insert(tag.clone(), 4.0);
    *desk.1.lock().unwrap() = Some(local);
    let mut remote = paid(9.0).unwrap();
    remote.keys.insert(tag.clone(), 6.0);
    remote.keys.insert(other.clone(), 3.0);
    *laptop.1.lock().unwrap() = Some(remote);
    call(&b, "sync:now", json!([])).await.unwrap();
    let a = reopen(&url, "Desk", desk.clone(), _dir);
    assert_eq!(a.cloud.peer_spending("2026-12").get("openai"), Some(&7.0));
    for _ in 0..2 {
        call(&a, "sync:now", json!([])).await.unwrap();
        call(&b, "sync:now", json!([])).await.unwrap();
        assert_eq!(a.cloud.peer_spending("2026-12").get("openai"), Some(&9.0));
        assert_eq!(b.cloud.peer_spending("2026-12").get("openai"), Some(&4.0));
        assert_eq!(a.cloud.peer_key_spending("2026-12").get(&tag), Some(&6.0));
        assert_eq!(b.cloud.peer_key_spending("2026-12").get(&tag), Some(&4.0));
    }
    *desk.1.lock().unwrap() = None;
    assert!(a.cloud.peer_spending("2026-12").is_empty());
    // The laptop follows its theme again: it takes the desk's, and the desk keeps it.
    laptop.follow("theme");
    call(&b, "sync:now", json!([])).await.unwrap();
    call(&a, "sync:now", json!([])).await.unwrap();
    assert_eq!(laptop.get("theme"), Some(json!({ "mode": "dark", "preset": "midnight" })));
    assert_eq!(desk.get("theme"), Some(json!({ "mode": "dark", "preset": "midnight" })));
    // And from then on it follows like any field.
    desk.set("theme", json!({ "mode": "dark", "preset": "ember" }));
    call(&a, "sync:now", json!([])).await.unwrap();
    call(&b, "sync:now", json!([])).await.unwrap();
    assert_eq!(laptop.get("theme"), Some(json!({ "mode": "dark", "preset": "ember" })));

    // Back to defaults on the desk: the laptop goes back too.
    desk.compare_set("pieces", desk.get("pieces").as_ref(), None).unwrap();
    call(&a, "sync:now", json!([])).await.unwrap();
    call(&b, "sync:now", json!([])).await.unwrap();
    assert_eq!(laptop.get("pieces"), None);

    // Turned off on the desk: its changes stay there.
    call(&a, "sync:setKind", json!(["prefs", false])).await.unwrap();
    desk.set("pieces", json!({ "effort": "hide" }));
    call(&a, "sync:now", json!([])).await.unwrap();
    call(&b, "sync:now", json!([])).await.unwrap();
    assert_eq!(laptop.get("pieces"), None);
}
