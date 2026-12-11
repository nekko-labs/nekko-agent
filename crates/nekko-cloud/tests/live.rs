//! Three devices against a real Nekko Cloud API: the local dev stack
//! (`apps/nekko-agent-api`: `DEV_CODE=123456 npm run dev:local`, PGlite and a
//! fake Supabase Auth). Skipped unless `NEKKO_CLOUD_ITEST_URL` is set:
//!
//!   NEKKO_CLOUD_ITEST_URL=http://127.0.0.1:4330 cargo test -p nekko-cloud --test live -- --nocapture

use nekko_cloud::vault::FileVault;
use nekko_cloud::{Cloud, Options};
use nekko_store::SessionStore;
use serde_json::{Value, json};
use std::sync::Arc;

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
    // Fixed messages only: the status can hold the join code, so it is never printed.
    assert!(s["signedIn"] == true, "sign-in didn't finish");
}

fn chat(id: &str, title: &str, text: &str, updated: f64) -> Value {
    json!({ "id": id, "title": title, "messages": [{ "role": "user", "content": text }], "createdAt": 1.0, "updatedAt": updated })
}

fn token(d: &Device) -> String {
    let secrets: Value =
        serde_json::from_str(&std::fs::read_to_string(d._dir.path().join("cloud/secrets.json")).unwrap()).unwrap();
    secrets["token"].as_str().unwrap().to_string()
}

async fn raw_pull(url: &str, d: &Device) -> Vec<Value> {
    let page: Value = reqwest::Client::new()
        .get(format!("{url}/v1/sync/pull?limit=500"))
        .bearer_auth(token(d))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    page["objects"].as_array().unwrap().clone()
}

fn phase(d: &Device) -> String {
    d.cloud.status()["sync"]["phase"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn foreign_archive_and_home_restore_sync_without_moving_the_transcript() {
    let Ok(url) = std::env::var("NEKKO_CLOUD_ITEST_URL") else { return };
    let email = format!("archive-{}@example.com", std::process::id());
    let (mac, win) = (device(&url, "Mac"), device(&url, "Windows"));
    sign_in(&mac, &email).await;
    let on = call(&mac, "sync:turnOn", json!([])).await.unwrap();
    let key = on["recoveryKey"].clone();
    call(&mac, "sync:confirmRecoveryKey", json!([key])).await.unwrap();
    let id = "s_archive_pair";
    mac.store.put_synced(&chat(id, "Disposable", "Mac transcript", 10.0)).unwrap();
    mac.cloud.sync_once().await.unwrap();
    sign_in(&win, &email).await;
    call(&win, "sync:restore", json!([key])).await.unwrap();
    win.cloud.sync_once().await.unwrap();
    win.store.set_options(id, &json!({"archivedAt": 123})).unwrap().unwrap();
    win.cloud.sync_quick().await.unwrap();
    // A metadata-only push must qualify for the same Relay notification as a chat push.
    assert!(win.cloud.status()["sync"]["pushed"].as_u64().unwrap_or(0) > 0);
    mac.cloud.sync_quick().await.unwrap();
    assert_eq!(mac.store.get(id).unwrap()["archivedAt"].as_f64(), Some(123.0));
    mac.store.set_options(id, &json!({"archivedAt": null})).unwrap().unwrap();
    mac.cloud.sync_quick().await.unwrap();
    win.cloud.sync_quick().await.unwrap();
    for d in [&mac, &win] {
        let saved = d.store.get(id).unwrap();
        assert!(saved["archivedAt"].is_null());
        assert_eq!(saved["messages"][0]["content"], "Mac transcript");
    }
    assert_eq!(win.store.get(id).unwrap()["home"]["device"], "Mac");
    assert!(mac.store.get(id).unwrap().get("home").is_none());
}

#[tokio::test]
async fn three_devices_sync_end_to_end() {
    let Ok(url) = std::env::var("NEKKO_CLOUD_ITEST_URL") else {
        eprintln!("NEKKO_CLOUD_ITEST_URL not set; skipping");
        return;
    };
    let email = format!("itest-{}@example.com", std::process::id());
    let (a, b, c) = (device(&url, "Desk"), device(&url, "Laptop"), device(&url, "Studio"));

    // A turns sync on: the recovery key appears once, and typing it back confirms it.
    sign_in(&a, &email).await;
    assert_eq!(phase(&a), "off");
    let on = call(&a, "sync:turnOn", json!([])).await.unwrap();
    let recovery = on["recoveryKey"].as_str().unwrap().to_string();
    assert_eq!(recovery.len(), 65);
    assert!(
        call(
            &a,
            "sync:confirmRecoveryKey",
            json!(["AAAAA-AAAAA-AAAAA-AAAAA-AAAAA-AAAAA-AAAAA-AAAAA-AAAAA-AAAAA-AAAAA"])
        )
        .await
        .is_err()
    );
    assert_eq!(
        call(&a, "sync:confirmRecoveryKey", json!([recovery.to_lowercase()])).await.unwrap()["sync"]["recoveryConfirmed"],
        true
    );

    // A chat with a secret in it, and an incognito one that must never leave.
    a.store.put_synced(&chat("s_1_aaa", "Trip to Kyoto", "the hotel code is 4471", 10.0)).unwrap();
    a.store
        .put_synced(
            &json!({ "id": "s_2_bbb", "title": "Private", "incognito": true, "messages": [], "updatedAt": 11.0 }),
        )
        .unwrap();
    call(&a, "sync:now", json!([])).await.unwrap();
    let s = a.cloud.status();
    assert!(s["sync"]["phase"] == "idle", "A isn't up to date");
    assert_eq!(s["sync"]["skipped"]["incognito"], 1);

    // The server holds ciphertext only.
    let token_a = std::fs::read_to_string(a._dir.path().join("cloud/secrets.json")).unwrap();
    let token_a: Value = serde_json::from_str(&token_a).unwrap();
    let raw = reqwest::Client::new()
        .get(format!("{url}/v1/sync/pull"))
        .bearer_auth(token_a["token"].as_str().unwrap())
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    for leak in ["Kyoto", "4471", "s_1_aaa", "Private", "Desk"] {
        assert!(!raw.contains(leak), "the server saw {leak}");
    }

    // B: the account already syncs, so B joins with the recovery key and gets the chat.
    sign_in(&b, &email).await;
    assert!(call(&b, "sync:turnOn", json!([])).await.unwrap_err().starts_with("needs-join"));
    assert_eq!(phase(&b), "needs-join");
    assert!(
        call(&b, "sync:restore", json!(["00000-00000-00000-00000-00000-00000-00000-00000-00000-00000-00000"]))
            .await
            .is_err()
    );
    call(&b, "sync:restore", json!([recovery])).await.unwrap();
    assert_eq!(b.store.get("s_1_aaa").unwrap()["messages"][0]["content"], "the hotel code is 4471");
    assert!(b.store.get("s_2_bbb").is_none(), "incognito never syncs");

    // Each chat belongs to the computer it started on (#3143): B's copy names Desk, A's own file names nobody.
    assert_eq!(b.store.get("s_1_aaa").unwrap()["home"]["device"], "Desk");
    assert!(a.store.get("s_1_aaa").unwrap().get("home").is_none());

    // B never writes A's chat, even when its copy changes here.
    let mut tampered = b.store.get("s_1_aaa").unwrap();
    tampered["messages"][0]["content"] = json!("changed on B");
    tampered["updatedAt"] = json!(15.0);
    b.store.put_synced(&tampered).unwrap();
    // A real pin has its own merge clock; a raw legacy flag makes no decision.
    b.store.set_options("s_1_aaa", &json!({"pinned": true})).unwrap().unwrap();
    call(&b, "sync:now", json!([])).await.unwrap();
    call(&a, "sync:now", json!([])).await.unwrap();
    assert_eq!(a.store.get("s_1_aaa").unwrap()["messages"][0]["content"], "the hotel code is 4471");

    // A carries on; B takes A's copy and keeps how B arranged it (pinned).
    a.store.put_synced(&chat("s_1_aaa", "Trip to Kyoto", "booked the ryokan", 20.0)).unwrap();
    call(&a, "sync:now", json!([])).await.unwrap();
    call(&b, "sync:now", json!([])).await.unwrap();
    let copy = b.store.get("s_1_aaa").unwrap();
    assert_eq!(copy["messages"][0]["content"], "booked the ryokan");
    assert_eq!(copy["pinned"], true);
    assert_eq!(copy["home"]["device"], "Desk");

    // B's own chat shows on A as B's.
    b.store.put_synced(&chat("s_4_ddd", "Laptop notes", "started on B", 21.0)).unwrap();
    call(&b, "sync:now", json!([])).await.unwrap();
    call(&a, "sync:now", json!([])).await.unwrap();
    assert_eq!(a.store.get("s_4_ddd").unwrap()["home"]["device"], "Laptop");
    assert!(b.store.get("s_4_ddd").unwrap().get("home").is_none());

    // C asks to join and shows a code; A approves it by typing that code.
    sign_in(&c, &email).await;
    let join = call(&c, "sync:requestJoin", json!([])).await.unwrap();
    let code = join["joinCode"].as_str().unwrap().to_string();
    assert_eq!(code.len(), 19);
    call(&c, "sync:now", json!([])).await.unwrap();
    assert_eq!(phase(&c), "awaiting-approval");
    assert_eq!(c.cloud.status()["sync"]["joinCode"], code.as_str());
    call(&a, "cloud:refresh", json!([])).await.unwrap();
    let devices = a.cloud.status()["sync"]["devices"].as_array().unwrap().clone();
    let pending = devices.iter().find(|d| d["trusted"] == false).unwrap().clone();
    assert_eq!(pending["askedToJoin"], true);
    // A wrong code is refused, and nothing is wrapped to C.
    let wrong = call(&a, "sync:approve", json!([pending["id"], "0000-0000-0000-0000"])).await.unwrap_err();
    assert!(wrong.contains("doesn't match"), "{wrong}");
    call(&c, "sync:now", json!([])).await.unwrap();
    assert_eq!(phase(&c), "awaiting-approval");
    call(&a, "sync:approve", json!([pending["id"], code.to_lowercase()])).await.unwrap();
    call(&c, "sync:now", json!([])).await.unwrap();
    assert!(phase(&c) == "idle", "C isn't up to date after approval");
    assert_eq!(c.store.get("s_1_aaa").unwrap()["messages"][0]["content"], "booked the ryokan");
    assert!(c.cloud.status()["sync"]["joinCode"].is_null(), "the code is forgotten once used");

    // A removes B: a new key epoch, wrapped to A and C only, and everything sealed again under it.
    call(&a, "cloud:refresh", json!([])).await.unwrap();
    let b_id = a.cloud.status()["sync"]["devices"].as_array().unwrap().iter().find(|d| d["label"] == "Laptop").unwrap()
        ["id"]
        .clone();
    let after = call(&a, "sync:revoke", json!([b_id])).await.unwrap();
    assert_eq!(after["sync"]["keyEpoch"], 2);
    let chats: Vec<Value> = raw_pull(&url, &a).await.into_iter().filter(|o| o["collection"] == "chat").collect();
    assert!(!chats.is_empty() && chats.iter().all(|o| o["keyId"] == 2), "every chat was sealed again under epoch 2");
    a.store.put_synced(&chat("s_3_ccc", "After revoke", "B must not read this", 30.0)).unwrap();
    call(&a, "sync:now", json!([])).await.unwrap();
    assert!(call(&b, "sync:now", json!([])).await.is_err(), "B is signed out of sync");
    assert!(b.store.get("s_3_ccc").is_none());
    call(&c, "sync:now", json!([])).await.unwrap();
    assert_eq!(c.cloud.status()["sync"]["keyEpoch"], 2);
    assert_eq!(c.store.get("s_3_ccc").unwrap()["messages"][0]["content"], "B must not read this");

    // C removes its copy of A's chat: only C forgets it, and A's next change doesn't bring it back.
    c.store.delete("s_3_ccc").unwrap();
    call(&c, "sync:now", json!([])).await.unwrap();
    a.store.put_synced(&chat("s_3_ccc", "After revoke", "still on A", 31.0)).unwrap();
    call(&a, "sync:now", json!([])).await.unwrap();
    call(&c, "sync:now", json!([])).await.unwrap();
    assert!(c.store.get("s_3_ccc").is_none());
    assert_eq!(a.store.get("s_3_ccc").unwrap()["messages"][0]["content"], "still on A");

    // A deletes a chat; C's copy goes too.
    a.store.delete("s_1_aaa").unwrap();
    call(&a, "sync:now", json!([])).await.unwrap();
    call(&c, "sync:now", json!([])).await.unwrap();
    assert!(c.store.get("s_1_aaa").is_none());

    // The recovery key still opens the newest epoch (it was sealed to its public half).
    let d = device(&url, "New laptop");
    sign_in(&d, &email).await;
    call(&d, "sync:restore", json!([recovery])).await.unwrap();
    assert_eq!(d.store.get("s_3_ccc").unwrap()["title"], "After revoke");
    // A removed computer's chat was carried into the new key epoch, still naming it (#3143).
    assert_eq!(d.store.get("s_4_ddd").unwrap()["home"]["device"], "Laptop");

    // Delete everything synced.
    call(&a, "sync:deleteAll", json!([])).await.unwrap();
    assert_eq!(phase(&a), "off");
}

/// One imported chat, staged and moved in as an import does it.
fn import(d: &Device, batch: &str) -> String {
    let source = json!({ "provider": "grok", "account": "acct-1", "externalId": "conv-1",
        "format": "grok-export-2026-11", "batchId": batch, "importedAt": 1_795_000_000_000u64 });
    let chat = json!({ "title": "Bread hydration", "createdAt": 1_790_000_000_000u64, "updatedAt": 1_790_000_060_000u64,
        "messages": [{ "id": "m1", "role": "user", "content": "What hydration?" }] });
    let staging = d._dir.path().join("import-staging").join(batch);
    let id = d.store.stage_imported(&staging, &source, &chat).unwrap().expect("staged");
    assert_eq!(d.store.apply_staged(&staging).unwrap(), 1);
    id
}

/// #2259 (Q7): imported chats sync like any chat. The other computer gets a copy that names its
/// home and keeps `imported`, so it is read-only there twice over. The same export imported on
/// both computers files each chat under the same id: the first computer's copy wins, and undo on
/// the second leaves it. Undo on the first takes the copy off the second too.
#[tokio::test]
async fn imported_chats_sync_read_only_and_the_first_import_of_a_chat_wins() {
    let Ok(url) = std::env::var("NEKKO_CLOUD_ITEST_URL") else {
        eprintln!("NEKKO_CLOUD_ITEST_URL not set; skipping");
        return;
    };
    let email = format!("itest-import-{}@example.com", std::process::id());
    let (a, b) = (device(&url, "Desk"), device(&url, "Laptop"));

    sign_in(&a, &email).await;
    let recovery = call(&a, "sync:turnOn", json!([])).await.unwrap()["recoveryKey"].as_str().unwrap().to_string();
    call(&a, "sync:confirmRecoveryKey", json!([recovery])).await.unwrap();
    let id = import(&a, "b_1");
    call(&a, "sync:now", json!([])).await.unwrap();
    assert!(a.cloud.status()["sync"]["skipped"].get("syncOff").is_none(), "an imported chat is not skipped");

    // B imported the same export before it joined: same id, its own batch.
    assert_eq!(import(&b, "b_2"), id);
    sign_in(&b, &email).await;
    call(&b, "sync:restore", json!([recovery])).await.unwrap();

    let copy = b.store.get(&id).unwrap();
    assert_eq!(copy["home"]["device"], "Desk", "A's copy wins");
    assert_eq!(copy["imported"]["batchId"], "b_1");
    assert_eq!(copy["imported"]["provider"], "grok");
    assert_eq!(b.store.remove_imported_batch("b_2", |_| Ok(())).unwrap().removed, 0, "B's undo leaves A's copy");
    // B can't undo A's import either: asking for it deletes nothing, here or on A.
    assert_eq!(b.store.remove_imported_batch("b_1", |_| Ok(())).unwrap().removed, 0, "B can't undo A's batch");
    assert!(b.store.get(&id).is_some());
    call(&b, "sync:now", json!([])).await.unwrap();
    call(&a, "sync:now", json!([])).await.unwrap();
    assert!(a.store.get(&id).is_some(), "A keeps its import");

    assert_eq!(a.store.remove_imported_batch("b_1", |_| Ok(())).unwrap().removed, 1);
    call(&a, "sync:now", json!([])).await.unwrap();
    call(&b, "sync:now", json!([])).await.unwrap();
    assert!(b.store.get(&id).is_none(), "A's undo reaches B");

    call(&a, "sync:deleteAll", json!([])).await.unwrap();
}
