//! #5832 on the real registry and gate: a paired phone may make, change, stop
//! and delete automations only after the owner's yes for that phone, asked on
//! the computer; what it may send and what it is shown; and every way round it
//! refused.

use base64::Engine;
use nekko_remote::fleet::{Admitted, Binding, FleetGate};
use nekko_remote::hello::Random;
use nekko_remote::phone::{Classes, gate_secured};
use nekko_remote::service::{Link, LinkHandle, RemoteService, Verifier};
use nekko_remote::step_up::SecurityStore;
use nekko_remote::{Dispatcher, PhoneCall, PhoneDispatcher, PhoneTerminals};
use p256::ecdsa::signature::Signer;
use p256::ecdsa::{Signature, SigningKey};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

struct NoLink;
struct NoHandle;

impl Link for NoLink {
    fn connect(
        &self,
        _: &str,
        _: &str,
        _: &str,
        _: nekko_remote::client::SigningKey,
        _: Verifier,
    ) -> Arc<dyn LinkHandle> {
        Arc::new(NoHandle)
    }
}

impl LinkHandle for NoHandle {
    fn stop(&self) {}
    fn kick_device(&self, _: &str) {}
    fn connected_devices(&self) -> Vec<String> {
        Vec::new()
    }
    fn is_online(&self) -> bool {
        false
    }
    fn last_error(&self) -> Option<String> {
        None
    }
}

/// Step-up on, with an authenticator app: a guarded call without its code is refused.
struct Guarded;

impl SecurityStore for Guarded {
    fn load(&self) -> Option<Value> {
        Some(json!({ "enabled": true, "totp": { "secret": TOTP, "addedAt": 1 } }))
    }
    fn save(&self, _: &Value) -> Result<(), String> {
        Ok(())
    }
}

const NOW: u64 = 1_760_000_000_000;
const TOTP: &str = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const TOKEN: &str = "ghp_abcdefghijklmnopqrstuvwx0123456789";
const HOOK: &str = "https://hooks.example.com/in/9f8e7d";

fn b64(b: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(b)
}

fn signer(seed: u8) -> SigningKey {
    SigningKey::from_slice(&[seed; 32]).unwrap()
}

fn public(k: &SigningKey) -> String {
    b64(k.verifying_key().to_encoded_point(false).as_bytes())
}

/// The computer's one automation: a key in a command, a webhook's address, and a webhook trigger's secret.
fn nightly() -> Value {
    json!({
        "id": "wf-1", "name": "Nightly", "category": "Work", "enabled": true, "profileId": "work",
        "toolAccess": "read", "localModelOnly": true, "createdAt": 1, "updatedAt": 2, "runCount": 3,
        "steps": [
            { "id": "s1", "name": "Look", "kind": "prompt", "run": "Read the news", "futureGuard": "on" },
            { "id": "s2", "name": "Push", "kind": "shell", "run": format!("GH_TOKEN={TOKEN} gh pr list"), "cwd": "app" },
            { "id": "s3", "name": "Tell", "kind": "action", "run": "webhook.post", "params": { "url": HOOK, "body": "done" } },
        ],
        "triggers": [
            { "id": "t1", "kind": "schedule", "cron": "0 9 * * *" },
            { "id": "t2", "kind": "webhook", "webhookSecret": "hush-hush", "filter": "main" },
        ],
    })
}

/// More of them: only reads, every tool, starts another, made in a chat, and a chat one given a command.
fn others() -> Vec<Value> {
    let say = |id: &str, run: &str| json!({ "id": id, "name": id, "kind": "prompt", "run": run });
    let when = json!([{ "id": "t", "kind": "schedule", "intervalMs": 3_600_000 }]);
    let hidden = json!({ "id": "a", "name": "a", "kind": "prompt", "run": "Look", "with": format!("use {TOKEN}") });
    vec![
        json!({ "id": "reader", "name": "Reader", "enabled": true, "toolAccess": "read", "steps": [say("a", "Read"), say("b", "Sum up")], "triggers": when }),
        json!({ "id": "worker", "name": "Worker", "enabled": true, "steps": [say("a", "Tidy")], "triggers": when }),
        json!({ "id": "chain", "name": "Chain", "enabled": true, "toolAccess": "read", "steps": [say("a", "Which?"), { "id": "b", "name": "b", "kind": "workflow", "run": "{{steps.a.output}}" }], "triggers": when }),
        json!({ "id": "chat", "name": "Digest", "enabled": false, "steps": [say("ask", "Sum up")], "triggers": when, "chat": { "sessionId": "c1" } }),
        json!({ "id": "chat-shell", "name": "Ship", "enabled": true, "toolAccess": "read", "steps": [say("a", "Which?"), { "id": "b", "name": "b", "kind": "shell", "run": "ship {{steps.a.output}} {{run.workflowName}}" }], "triggers": when, "chat": { "sessionId": "c2" } }),
        json!({ "id": "chat-key", "name": "Key", "enabled": true, "steps": [hidden], "triggers": when, "chat": { "sessionId": "c3" } }),
    ]
}

type Calls = Arc<Mutex<Vec<(String, Value)>>>;

struct Rig {
    dir: tempfile::TempDir,
    svc: Arc<RemoteService>,
    gate: PhoneDispatcher,
    calls: Calls,
    now: Arc<AtomicU64>,
    ts: AtomicU64,
    notices: Arc<Mutex<Vec<Value>>>,
    rt: tokio::runtime::Runtime,
}

fn host(calls: Calls) -> Dispatcher {
    Arc::new(move |channel: String, args: Value| {
        calls.lock().unwrap().push((channel.clone(), args.clone()));
        let out = match channel.as_str() {
            "tasks:list" => json!([
                { "id": "bg", "title": "Watch", "kind": "background", "prompt": "Watch it", "keepAlive": "until", "condition": "it is up", "workspaceId": "w1", "status": "paused" },
            ]),
            "workflows:list" => json!({ "workflows": ([vec![nightly()], others()].concat()), "runs": [
                { "id": "r2", "workflowId": "wf-1", "status": "failure", "triggerKind": "schedule", "startedAt": 20,
                  "message": "stopped", "steps": [
                    { "stepId": "s2", "status": "failure", "attempt": 1, "startedAt": 21, "sessionId": "c1", "secretNote": "x",
                      "output": format!("line one\nusing {TOKEN}\npassword=hunter22\nlast"), "error": "exit 1" }] },
                { "id": "r9", "workflowId": "other", "status": "success", "startedAt": 5, "steps": [] },
            ] }),
            "workflow:create" => {
                let mut w = args[0].clone();
                w["id"] = json!("wf-new");
                w
            }
            "workflow:update" => {
                let mut w = nightly();
                for (k, v) in args[1].as_object().unwrap() {
                    w[k] = v.clone();
                }
                w
            }
            "task:create" | "task:update" | "task:delete" => {
                json!([{ "id": "t", "title": "Digest", "kind": "recurring", "prompt": "secret words", "status": "active" }])
            }
            _ => json!({ "ok": channel }),
        };
        Box::pin(std::future::ready(Ok(out)))
    })
}

fn rig_with(security: Option<Arc<dyn SecurityStore>>) -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let device = |id: &str, name: &str, seed: u8| json!({ "id": id, "name": name, "platform": "ios", "createdAt": 1, "lastSeenAt": 2, "changeKey": public(&signer(seed)) });
    let mut mac = device("mac-1", "Mac", 3);
    mac["kind"] = json!("computer");
    let cfg = json!({
        "enabled": true, "relayUrl": "ws://127.0.0.1:4400", "room": "r", "secret": "s",
        "devices": [device("phone-1", "iPhone", 1), device("phone-2", "Old phone", 2), mac],
    });
    std::fs::write(dir.path().join("remote.json"), cfg.to_string()).unwrap();
    let now = Arc::new(AtomicU64::new(NOW));
    let clock = now.clone();
    let random: Random = Arc::new(|b: &mut [u8]| b.fill(7));
    let svc =
        RemoteService::new(dir.path(), random, Arc::new(move || clock.load(Ordering::SeqCst) as f64), Box::new(NoLink));
    let notices: Arc<Mutex<Vec<Value>>> = Arc::default();
    let heard = notices.clone();
    svc.set_automations_notice(Arc::new(move |v| heard.lock().unwrap().push(v)));
    let calls = Calls::default();
    let gate = gate_secured(host(calls.clone()), svc.clone(), Classes::from_policy(), PhoneTerminals::new(), security);
    let rt = tokio::runtime::Builder::new_current_thread().build().unwrap();
    Rig { dir, svc, gate, calls, now, ts: AtomicU64::new(0), notices, rt }
}

fn rig() -> Rig {
    rig_with(None)
}

impl Rig {
    fn raw(&self, device: &str, channel: &str, args: Value, proof: Option<Value>) -> Result<Value, String> {
        self.with(device, channel, args, proof, None)
    }
    fn with(
        &self,
        device: &str,
        channel: &str,
        args: Value,
        proof: Option<Value>,
        step_up: Option<Value>,
    ) -> Result<Value, String> {
        let who = PhoneCall { device_id: device.into(), proof, step_up };
        self.rt.block_on((self.gate)(who, channel.to_string(), args))
    }
    fn proof(&self, seed: u8, device: &str, channel: &str, args: &Value) -> Value {
        // Each call is signed at its own moment, as a phone's are.
        let ts = (self.now.load(Ordering::SeqCst) + self.ts.fetch_add(1, Ordering::SeqCst)) as i64;
        let text = nekko_remote::proof::payload(device, channel, args, ts).unwrap();
        let sig: Signature = signer(seed).sign(text.as_bytes());
        json!({ "ts": ts, "sig": b64(&sig.to_bytes()) })
    }
    /// A signed call from phone-1.
    fn ask(&self, channel: &str, args: Value) -> Result<Value, String> {
        let p = self.proof(1, "phone-1", channel, &args);
        self.raw("phone-1", channel, args, Some(p))
    }
    fn allow(&self) {
        self.svc.route("remote:allowAutomations", &[json!("phone-1")]).unwrap();
    }
    fn stop(&self) {
        self.svc.route("remote:stopAutomations", &[json!("phone-1")]).unwrap();
    }
    /// The changes that reached the engine (the gate's own reads left out).
    fn changes(&self) -> Vec<(String, Value)> {
        self.calls.lock().unwrap().iter().filter(|(c, _)| !c.ends_with("s:list")).cloned().collect()
    }
    fn phones(&self) -> Value {
        self.svc.route("remote:status", &[]).unwrap()["automationPhones"].clone()
    }
    fn log(&self, id: &str) -> Vec<(String, bool, Option<String>)> {
        let log = self.svc.route("remote:activity", &[json!(id)]).unwrap();
        let row = |e: &Value| {
            (e["channel"].as_str().unwrap().into(), e["ok"] == true, e["reason"].as_str().map(String::from))
        };
        log.as_array().unwrap().iter().map(row).collect()
    }
}

fn refused(code: &str, detail: &str) -> Result<Value, String> {
    Err(format!("Not allowed from a paired phone ({code}): {detail}"))
}

/// One well-formed call of each kind.
fn every_change() -> Vec<(&'static str, Value)> {
    let task = json!({ "title": "Digest", "kind": "recurring", "prompt": "Sum up", "intervalMs": 3_600_000 });
    vec![
        ("workflow:create", json!([{ "name": "Mine", "steps": [], "triggers": [] }])),
        ("workflow:update", json!(["wf-1", { "enabled": true }])),
        ("workflow:delete", json!(["wf-1"])),
        ("workflow:cancel", json!(["r2"])),
        ("workflow:answer", json!([{ "runId": "r2", "hash": "h", "yes": true }])),
        ("task:create", json!([task])),
        ("task:update", json!(["t", { "status": "active" }])),
        ("task:delete", json!(["t"])),
    ]
}

#[test]
fn the_list_of_calls_is_the_policys() {
    let mut mine: Vec<String> = every_change().into_iter().map(|(c, _)| c.to_string()).collect();
    mine.sort();
    let mut policy = nekko_remote::phone::policy().automation_channels.clone();
    policy.sort();
    assert_eq!(mine, policy, "a new automation call needs its refusals here");
}

#[test]
fn without_the_yes_every_change_is_refused_and_the_owner_is_asked_once() {
    let r = rig();
    for (c, args) in every_change() {
        assert_eq!(r.ask(c, args), refused("automations-ask", c));
    }
    assert!(r.changes().is_empty(), "nothing reached the engine");
    assert_eq!(*r.notices.lock().unwrap(), vec![json!({ "id": "phone-1", "name": "iPhone", "state": "asked" })]);
    let asked = r.phones();
    assert_eq!(asked[0]["state"], "asked");
    assert_eq!(asked[0]["platform"], "ios");
    assert!(!r.svc.route("remote:status", &[]).unwrap()["automationPhones"].to_string().contains("key"));
    let log = r.log("phone-1");
    assert_eq!(log.len(), 8);
    assert!(log.iter().all(|(_, ok, why)| !ok && why.as_deref() == Some("automations-ask")));
}

#[test]
fn after_the_yes_every_change_runs_and_is_written_down() {
    let r = rig();
    assert!(r.ask("workflow:delete", json!(["wf-1"])).is_err());
    r.allow();
    for (c, args) in every_change() {
        r.ask(c, args).unwrap_or_else(|e| panic!("{c}: {e}"));
    }
    assert_eq!(r.changes().len(), 8);
    let log = r.log("phone-1");
    let ok: Vec<&str> = log.iter().filter(|l| l.1).map(|l| l.0.as_str()).collect();
    assert_eq!(ok, every_change().iter().map(|(c, _)| *c).collect::<Vec<_>>());
    let row = r.phones()[0].clone();
    assert_eq!((row["state"].as_str(), row["at"].as_u64()), (Some("allowed"), Some(NOW)));
    assert!(row["by"].as_str().is_some_and(|b| !b.is_empty()), "who said yes: {row}");
    // Kept over a restart, and only for this phone.
    let random: Random = Arc::new(|b: &mut [u8]| b.fill(7));
    let again = RemoteService::new(r.dir.path(), random, Arc::new(|| NOW as f64), Box::new(NoLink));
    assert_eq!(again.route("remote:status", &[]).unwrap()["automationPhones"][0]["state"], "allowed");
    let args = json!(["wf-1"]);
    let p = r.proof(2, "phone-2", "workflow:delete", &args);
    assert_eq!(r.raw("phone-2", "workflow:delete", args, Some(p)), refused("automations-ask", "workflow:delete"));
}

#[test]
fn taken_back_or_turned_down_every_change_is_refused_and_not_asked_again_at_once() {
    let r = rig();
    r.allow();
    r.stop();
    for (c, args) in every_change() {
        assert_eq!(r.ask(c, args), refused("automations-refused", c));
    }
    assert!(r.changes().is_empty());
    assert_eq!(r.phones()[0]["state"], "declined");
    let states = |r: &Rig| -> Vec<String> {
        r.notices.lock().unwrap().iter().map(|n| n["state"].as_str().unwrap().to_string()).collect()
    };
    assert_eq!(states(&r), ["allowed", "declined"], "no new question");
    // Ten minutes on, the phone's next try asks again.
    r.now.fetch_add(10 * 60 * 1000, Ordering::SeqCst);
    assert!(r.phones().is_null());
    assert_eq!(r.ask("workflow:cancel", json!(["r2"])), refused("automations-ask", "workflow:cancel"));
    assert_eq!(states(&r), ["allowed", "declined", "asked"]);
}

#[test]
fn the_switch_and_the_proof_come_before_the_question() {
    let r = rig();
    r.svc.route("remote:setAccess", &[json!("phone-1"), json!({ "change": false })]).unwrap();
    for (c, args) in every_change() {
        assert_eq!(r.ask(c, args), refused("change-off", c));
    }
    r.svc.route("remote:setAccess", &[json!("phone-1"), json!({ "change": true })]).unwrap();
    for (c, args) in every_change() {
        assert_eq!(r.raw("phone-1", c, args.clone(), None), refused("proof-required", c));
        let other = r.proof(2, "phone-1", c, &args);
        assert_eq!(r.raw("phone-1", c, args.clone(), Some(other)), refused("proof-invalid", c));
        let elsewhere = r.proof(1, "phone-1", c, &json!(["another"]));
        assert_eq!(r.raw("phone-1", c, args, Some(elsewhere)), refused("proof-invalid", c));
    }
    assert!(r.notices.lock().unwrap().is_empty(), "an unproven call never puts a question on the computer");
    assert!(r.phones().is_null());
    // With the yes, the switch and the proof still hold.
    r.allow();
    for (c, args) in every_change() {
        assert_eq!(r.raw("phone-1", c, args.clone(), None), refused("proof-required", c));
        let p = r.proof(1, "phone-1", c, &args);
        r.raw("phone-1", c, args.clone(), Some(p.clone())).unwrap();
        assert_eq!(r.raw("phone-1", c, args, Some(p)), refused("proof-replayed", c));
    }
    r.svc.route("remote:setAccess", &[json!("phone-1"), json!({ "change": false })]).unwrap();
    for (c, args) in every_change() {
        assert_eq!(r.ask(c, args), refused("change-off", c));
    }
}

#[test]
fn turning_off_or_pausing_never_waits_and_nothing_hides_beside_it() {
    let r = rig();
    r.ask("workflow:update", json!(["wf-1", { "enabled": false }])).unwrap();
    r.ask("task:update", json!(["t", { "status": "paused" }])).unwrap();
    // Also right after the yes was taken back.
    r.stop();
    r.ask("workflow:update", json!(["wf-1", { "enabled": false }])).unwrap();
    assert_eq!(r.changes().len(), 3);
    assert!(r.log("phone-1").iter().all(|l| l.1), "and it is written down");
    for (c, args) in [
        ("workflow:update", json!(["wf-1", { "enabled": false, "name": "Other" }])),
        ("workflow:update", json!(["wf-1", { "enabled": false, "steps": [] }])),
        ("workflow:update", json!(["wf-1", { "enabled": true }])),
        ("workflow:update", json!(["wf-1", {}])),
        ("task:update", json!(["t", { "status": "paused", "prompt": "rm" }])),
        ("task:update", json!(["t", { "status": "active" }])),
    ] {
        assert_eq!(r.ask(c, args), refused("automations-refused", c));
    }
    for (c, args, what) in [
        ("workflow:update", json!(["wf-1", { "enabled": false }, { "steps": [] }]), "arguments"),
        ("workflow:update", json!(["wf-1", { "enabled": 0 }]), "enabled"),
        ("workflow:update", json!([["wf-1"], { "enabled": false }]), "id"),
        ("task:update", json!(["t", { "status": "done" }]), "status"),
    ] {
        assert_eq!(r.ask(c, args), refused("value-invalid", what));
    }
    assert_eq!(r.changes().len(), 3);
    // It still needs the switch and the proof.
    let args = json!(["wf-1", { "enabled": false }]);
    assert_eq!(r.raw("phone-1", "workflow:update", args.clone(), None), refused("proof-required", "workflow:update"));
    r.svc.route("remote:setAccess", &[json!("phone-1"), json!({ "change": false })]).unwrap();
    assert_eq!(r.ask("workflow:update", args), refused("change-off", "workflow:update"));
}

#[test]
fn a_phone_can_not_give_itself_the_yes() {
    let r = rig();
    for c in ["remote:allowAutomations", "remote:stopAutomations", "remote:setAccess"] {
        assert_eq!(r.ask(c, json!(["phone-1"])), refused("channel-denied", c));
    }
    // Nor for another phone, nor through the settings it may change.
    assert_eq!(
        r.ask("remote:allowAutomations", json!(["phone-2"])),
        refused("channel-denied", "remote:allowAutomations")
    );
    assert!(r.ask("settings:update", json!([{ "automationYes": [{ "id": "phone-1" }] }])).is_err());
    assert_eq!(r.ask("workflow:delete", json!(["wf-1"])), refused("automations-ask", "workflow:delete"));
    // The rest of the automation calls stay refused, with the yes too.
    r.allow();
    for c in ["workflow:duplicate", "workflow:event", "workflow:webhook", "workflow:runs"] {
        assert_eq!(r.ask(c, json!(["wf-1"])), refused("channel-denied", c));
    }
}

#[test]
fn the_yes_goes_with_the_phone() {
    // Revoked, signed out from the phone, or every phone signed out.
    let r = rig();
    r.allow();
    r.svc.route("remote:revoke", &[json!("phone-1")]).unwrap();
    for (c, args) in every_change() {
        assert_eq!(r.ask(c, args), refused("device-unknown", c));
    }
    assert!(r.phones().is_null());
    assert!(r.svc.route("remote:allowAutomations", &[json!("phone-1")]).is_err(), "nothing to allow");

    let r = rig();
    r.allow();
    r.raw("phone-1", "device:signOut", json!([]), None).unwrap();
    assert!(!std::fs::read_to_string(r.dir.path().join("remote.json")).unwrap().contains("automationYes"));

    let r = rig();
    r.allow();
    r.svc.route("remote:rotate", &[]).unwrap();
    assert!(!std::fs::read_to_string(r.dir.path().join("remote.json")).unwrap().contains("automationYes"));
}

#[test]
fn another_phone_under_the_same_id_inherits_nothing() {
    let r = rig();
    r.allow();
    let file = r.dir.path().join("remote.json");
    let swap = |seed: u8| {
        let mut cfg: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        cfg["devices"][0]["changeKey"] = json!(public(&signer(seed)));
        std::fs::write(&file, cfg.to_string()).unwrap();
    };
    swap(9);
    let args = json!(["wf-1"]);
    let p = r.proof(9, "phone-1", "workflow:delete", &args);
    assert_eq!(r.raw("phone-1", "workflow:delete", args, Some(p)), refused("automations-ask", "workflow:delete"));
    // The question on screen was about that phone; one paired since does not get its yes.
    swap(8);
    assert!(r.svc.route("remote:allowAutomations", &[json!("phone-1")]).is_err());
}

#[test]
fn a_paired_computer_gets_none_of_it() {
    let r = rig();
    assert!(r.svc.route("remote:allowAutomations", &[json!("mac-1")]).is_err());
    let mut calls = every_change();
    calls.push(("automations:access", json!([])));
    calls.push(("automations:flow", json!(["wf-1"])));
    for (c, args) in calls {
        let p = r.proof(3, "mac-1", c, &args);
        assert_eq!(r.raw("mac-1", c, args, Some(p)), refused("channel-denied", c));
    }
    assert!(r.calls.lock().unwrap().is_empty());
}

struct Account;

impl FleetGate for Account {
    fn admit(&self, _: &Value, _: &Binding) -> Result<Admitted, &'static str> {
        Ok(Admitted { device_id: "d1".into(), org_id: String::new(), key_id: 1, name: "Pixel".into() })
    }
    fn still(&self, _: &Admitted) -> bool {
        true
    }
}

#[test]
fn a_phone_of_the_account_is_asked_about_too_and_what_it_changes_is_kept() {
    let r = rig();
    r.svc.set_fleet_gate(Arc::new(Account));
    let k = signer(5);
    let sig: Signature = k.sign(nekko_remote::hello::hello_text("fleet:d1", "r", "c", "h", "d").as_bytes());
    let welcome = r.svc.verify(&json!({
        "type": "hello", "deviceId": "fleet:d1", "protocol": 6, "challenge": "c", "hostEph": "h", "clientEph": "d",
        "platform": "android", "helloKey": public(&k), "sig": b64(&sig.to_bytes()), "fleet": {},
    }));
    assert_eq!(welcome["type"], "welcome", "{welcome}");
    let ask = |c: &str, args: Value| {
        let p = r.proof(5, "fleet:d1", c, &args);
        r.raw("fleet:d1", c, args, Some(p))
    };
    assert_eq!(ask("workflow:delete", json!(["wf-1"])), refused("automations-ask", "workflow:delete"));
    r.svc.route("remote:allowAutomations", &[json!("fleet:d1")]).unwrap();
    ask("workflow:delete", json!(["wf-1"])).unwrap();
    let row = r.phones()[0].clone();
    assert_eq!((row["name"].as_str(), row["account"].as_bool()), (Some("Pixel"), Some(true)));
    assert_eq!(r.log("fleet:d1").len(), 2);
    // Still listed, and still revocable, once it has gone.
    r.svc.route("remote:disable", &[]).unwrap();
    assert_eq!(r.phones()[0]["state"], "allowed");
    r.svc.route("remote:stopAutomations", &[json!("fleet:d1")]).unwrap();
    assert!(r.phones().is_null());
}

#[test]
fn a_phone_learns_whether_it_has_the_yes() {
    let r = rig();
    let access = |r: &Rig| r.raw("phone-1", "automations:access", json!([]), None).unwrap();
    assert_eq!(access(&r), json!({ "allowed": false, "asked": false }), "asking whether is not asking for it");
    assert!(r.phones().is_null());
    let _ = r.ask("workflow:cancel", json!(["r2"]));
    assert_eq!(access(&r), json!({ "allowed": false, "asked": true }));
    r.allow();
    assert_eq!(access(&r), json!({ "allowed": true, "asked": false }));
    r.stop();
    assert_eq!(access(&r), json!({ "allowed": false, "asked": false }));
}

fn flow(r: &Rig) -> Value {
    r.raw("phone-1", "automations:flow", json!(["wf-1"]), None).unwrap()
}

#[test]
fn a_phone_draws_the_flow_without_its_secrets() {
    let r = rig();
    let f = flow(&r);
    let text = f.to_string();
    // Named by position: a failing test should not print them either.
    for (i, hidden) in
        [TOKEN, HOOK, "hush-hush", "hunter22", "9f8e7d", "profileId", "futureGuard", "secretNote"].iter().enumerate()
    {
        assert!(!text.contains(hidden), "hidden value {i} reached the phone");
    }
    let steps = &f["workflow"]["steps"];
    assert_eq!(steps[0]["run"], "Read the news");
    assert_eq!(steps[1]["run"], json!({ "hidden": true }));
    assert_eq!(steps[2]["params"], json!({ "url": { "hidden": true, "hint": "hooks.example.com" }, "body": "done" }));
    assert_eq!(
        f["workflow"]["triggers"][1],
        json!({ "id": "t2", "kind": "webhook", "filter": "main", "hasSecret": true })
    );
    assert_eq!(f["runs"].as_array().unwrap().len(), 1, "only its own runs");
    let step = &f["runs"][0]["steps"][0];
    assert_eq!((step["status"].as_str(), step["sessionId"].as_str()), (Some("failure"), Some("c1")));
    assert_eq!(step["output"], "line one\nusing [hidden]\n[hidden]\nlast");
    assert_eq!(r.raw("phone-1", "automations:flow", json!(["nope"]), None), Ok(Value::Null));
    assert_eq!(r.raw("phone-1", "automations:flow", json!([]), None), refused("value-invalid", "automation id"));
    r.svc.route("remote:setAccess", &[json!("phone-1"), json!({ "read": false })]).unwrap();
    for c in ["automations:flow", "automations:access"] {
        assert_eq!(r.raw("phone-1", c, json!(["wf-1"]), None), refused("read-off", c));
    }
}

#[test]
fn sending_the_flow_back_keeps_what_was_hidden() {
    let r = rig();
    r.allow();
    let f = flow(&r);
    let mut steps = f["workflow"]["steps"].clone();
    steps[1]["name"] = json!("Renamed");
    steps[0]["run"] = json!("Read the paper");
    let patch = json!({ "steps": steps, "triggers": f["workflow"]["triggers"] });
    let reply = r.ask("workflow:update", json!(["wf-1", patch])).unwrap();
    let saved = r.changes()[0].1[1].clone();
    let mut want = nightly();
    want["steps"][1]["name"] = json!("Renamed");
    want["steps"][0]["run"] = json!("Read the paper");
    assert_eq!(saved["steps"], want["steps"], "the key, the address and a field the phone does not know");
    assert_eq!(saved["triggers"], want["triggers"], "the webhook keeps its secret");
    for secret in [TOKEN, HOOK, "hush-hush"] {
        assert!(!reply.to_string().contains(secret), "nor in the reply");
    }
}

#[test]
fn a_hidden_value_can_not_be_moved_to_where_a_phone_could_read_it() {
    let r = rig();
    r.allow();
    let mark = json!({ "hidden": true });
    let f = flow(&r);
    let steps = f["workflow"]["steps"].clone();
    let with = |i: usize, k: &str, v: Value| {
        let mut s = steps.clone();
        s[i][k] = v;
        json!([ "wf-1", { "steps": s } ])
    };
    let tries = [
        // The address kept, the words sent to it changed; the command kept, run elsewhere.
        with(2, "params", json!({ "url": mark, "body": "{{steps.s2.output}}" })),
        with(1, "cwd", json!("elsewhere")),
        with(1, "kind", json!("prompt")),
        with(1, "with", json!("and print it")),
        with(1, "modelId", json!("other")),
        // Claimed under another name, or by a step that is not stored.
        with(2, "params", json!({ "body": mark, "url": "https://evil.example" })),
        json!(["wf-1", { "steps": [{ "id": "new", "name": "x", "kind": "prompt", "run": mark }] }]),
    ];
    for args in tries {
        let e = r.ask("workflow:update", args.clone()).unwrap_err();
        assert!(e.starts_with("Not allowed from a paired phone (value-invalid): step"), "{args}: {e}");
    }
    // Two steps with one id would make "the stored one" ambiguous.
    let mut twice = steps.clone();
    twice.as_array_mut().unwrap().push(steps[1].clone());
    assert_eq!(r.ask("workflow:update", json!(["wf-1", { "steps": twice }])), refused("value-invalid", "steps ids"));
    let made = json!([{ "name": "x", "steps": [{ "id": "s2", "name": "x", "kind": "shell", "run": mark }] }]);
    assert!(r.ask("workflow:create", made).unwrap_err().contains("value-invalid"));
    assert!(r.changes().is_empty());
}

#[test]
fn only_known_fields_pass() {
    let r = rig();
    r.allow();
    let step = |extra: Value| {
        let mut s = json!({ "id": "a", "name": "A", "kind": "prompt", "run": "hi" });
        s.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        json!([{ "name": "x", "steps": [s] }])
    };
    let trigger = |t: Value| json!([{ "name": "x", "triggers": [t] }]);
    let task = |k: &str, v: Value| {
        let mut t = json!({ "title": "T", "kind": "recurring", "prompt": "p", "intervalMs": 60000 });
        t[k] = v;
        json!([t])
    };
    for (c, args, what) in [
        ("workflow:create", json!([{ "name": "x", "profileId": "work" }]), "automation field profileId"),
        ("workflow:create", json!([{ "name": "x", "chat": { "sessionId": "c" } }]), "automation field chat"),
        ("workflow:create", json!([{ "name": "x", "id": "wf-1" }]), "automation field id"),
        ("workflow:create", json!([{ "steps": [] }]), "name"),
        ("workflow:create", json!([{ "name": "x", "toolAccess": "everything" }]), "toolAccess"),
        ("workflow:create", step(json!({ "env": { "A": "b" } })), "step field env"),
        ("workflow:create", step(json!({ "kind": "eval" })), "step kind"),
        ("workflow:create", step(json!({ "tools": "all" })), "step tools"),
        ("workflow:create", step(json!({ "onSuccess": { "goto": "step" } })), "step onSuccess"),
        ("workflow:create", step(json!({ "params": { "a": 1 } })), "step params"),
        (
            "workflow:create",
            trigger(json!({ "id": "t", "kind": "webhook", "webhookSecret": "mine" })),
            "trigger field webhookSecret",
        ),
        ("workflow:create", trigger(json!({ "id": "t", "kind": "schedule", "intervalMs": 0 })), "trigger intervalMs"),
        ("workflow:update", json!(["wf-1", { "createdAt": 1 }]), "automation field createdAt"),
        ("workflow:update", json!(["nope", { "enabled": true }]), "automation id"),
        ("task:create", task("system", json!("whatIDid.day")), "task field system"),
        ("task:create", task("digestMs", json!(1)), "task field digestMs"),
        ("task:create", task("status", json!("active")), "task field status"),
        ("task:update", json!(["t", { "nextRunAt": 1 }]), "task field nextRunAt"),
        ("workflow:delete", json!([]), "arguments"),
        ("workflow:cancel", json!([{}]), "id"),
    ] {
        assert_eq!(r.ask(c, args.clone()), refused("value-invalid", what), "{args}");
    }
    let huge =
        json!([{ "name": "x", "steps": [{ "id": "a", "name": "A", "kind": "prompt", "run": "x".repeat(70_000) }] }]);
    assert_eq!(r.ask("workflow:create", huge), refused("value-invalid", "step run"));
    assert!(r.changes().is_empty());
}

#[test]
fn a_malformed_call_never_puts_a_question_on_the_computer() {
    let r = rig();
    assert!(r.ask("workflow:create", json!([{ "name": "x", "profileId": "work" }])).is_err());
    assert!(r.ask("workflow:update", json!(["nope", { "enabled": true }])).is_err());
    assert!(r.phones().is_null() && r.notices.lock().unwrap().is_empty());
}

#[test]
fn a_new_webhook_gets_a_secret_the_phone_never_sees() {
    let r = rig();
    r.allow();
    let args = json!([{ "name": "x", "steps": [], "triggers": [{ "id": "t", "kind": "webhook" }] }]);
    let reply = r.ask("workflow:create", args).unwrap();
    let secret = r.changes()[0].1[0]["triggers"][0]["webhookSecret"].as_str().unwrap().to_string();
    assert_eq!(secret.len(), 64);
    assert_eq!(reply["triggers"], json!([{ "id": "t", "kind": "webhook", "hasSecret": true }]));
    assert!(!reply.to_string().contains(&secret));
}

#[test]
fn doing_more_takes_the_authenticator_when_the_owner_turned_it_on() {
    let r = rig_with(Some(Arc::new(Guarded)));
    r.allow();
    let f = flow(&r)["workflow"].clone();
    let steps = |i: usize, k: &str, v: Value| {
        let mut s = f["steps"].clone();
        s[i][k] = v;
        json!(["wf-1", { "steps": s }])
    };
    let mut more = f["steps"].clone();
    more.as_array_mut().unwrap().push(json!({ "id": "s4", "name": "n", "kind": "shell", "run": "whoami" }));
    let mut hooks = f["triggers"].clone();
    hooks.as_array_mut().unwrap().push(json!({ "id": "t3", "kind": "webhook" }));
    let shell = json!([{ "id": "a", "name": "A", "kind": "shell", "run": "ls" }]);
    for (c, args) in [
        ("workflow:update", json!(["wf-1", { "steps": more }])),
        ("workflow:update", json!(["wf-1", { "steps": shell }])),
        ("workflow:update", steps(0, "allowedTools", json!(["Bash(rm:*)"]))),
        ("workflow:update", json!(["wf-1", { "toolAccess": "workspace" }])),
        ("workflow:update", json!(["wf-1", { "toolAccess": null }])),
        ("workflow:update", json!(["wf-1", { "localModelOnly": false }])),
        ("workflow:update", json!(["wf-1", { "localModelOnly": null }])),
        ("workflow:update", json!(["wf-1", { "triggers": hooks }])),
        ("workflow:create", json!([{ "name": "x", "toolAccess": "none", "steps": shell }])),
        ("workflow:create", json!([{ "name": "x", "steps": [] }])),
    ] {
        assert_eq!(r.ask(c, args.clone()), refused("step-up-required", c), "{args}");
    }
    assert!(r.changes().is_empty());
    r.ask("workflow:update", json!(["wf-1", { "toolAccess": "none", "enabled": true }])).unwrap();
    r.ask("workflow:create", json!([{ "name": "x", "toolAccess": "read", "steps": [] }])).unwrap();
    r.ask("workflow:delete", json!(["wf-1"])).unwrap();
    assert_eq!(r.changes().len(), 3);
}

/// Refused without the code when step-up is on, runs with it, and never asked for when step-up is off.
fn takes_the_code(channel: &str, args: Value) {
    let r = rig_with(Some(Arc::new(Guarded)));
    r.allow();
    assert_eq!(r.ask(channel, args.clone()), refused("step-up-required", channel), "{args}");
    assert!(r.changes().is_empty(), "{args}");
    let secret = nekko_remote::step_up::base32_decode(TOTP).unwrap();
    let code = nekko_remote::step_up::totp_at(&secret, nekko_remote::step_up::totp_step(NOW as f64, 30.0), 6);
    let proof = r.proof(1, "phone-1", channel, &args);
    let out = r.with("phone-1", channel, args.clone(), Some(proof), Some(json!({ "totp": code })));
    assert!(out.is_ok(), "{args}: {out:?}");
    assert_eq!(r.changes().len(), 1);
    let off = rig();
    off.allow();
    assert!(off.ask(channel, args.clone()).is_ok(), "{args}");
}

/// Runs without the code though step-up is on.
fn takes_no_code(channel: &str, args: Value) {
    let r = rig_with(Some(Arc::new(Guarded)));
    r.allow();
    let out = r.ask(channel, args.clone());
    assert!(out.is_ok(), "{args}: {out:?}");
}

/// The stored steps of `id` as a phone has them, step `i`'s `k` changed.
fn stepped(id: &str, i: usize, k: &str, v: Value) -> Value {
    let mut s = rig().raw("phone-1", "automations:flow", json!([id]), None).unwrap()["workflow"]["steps"].clone();
    s[i][k] = v;
    json!([id, { "steps": s }])
}

#[test]
fn a_task_from_a_phone_takes_the_code_as_the_same_automation_does() {
    let task = json!([{ "title": "x", "kind": "recurring", "prompt": "Do it", "intervalMs": 3_600_000 }]);
    takes_the_code("task:create", task);
    let same = json!([{ "name": "x", "steps": [{ "id": "a", "name": "a", "kind": "prompt", "run": "Do it" }] }]);
    takes_the_code("workflow:create", same);
    for patch in [json!({ "prompt": "Else" }), json!({ "condition": "never" }), json!({ "workspaceId": "w2" })] {
        takes_the_code("task:update", json!(["bg", patch]));
    }
    // One the computer does not have is not a way around it.
    takes_the_code("task:update", json!(["gone", { "prompt": "Else" }]));
    for patch in [
        json!({ "status": "active" }),
        json!({ "intervalMs": 60_000 }),
        json!({ "title": "New name" }),
        json!({ "prompt": "Watch it", "condition": "it is up", "workspaceId": "w1", "intervalMs": 60_000 }),
    ] {
        takes_no_code("task:update", json!(["bg", patch]));
    }
}

#[test]
fn what_feeds_a_command_takes_the_code_as_the_command_does() {
    // The step before it, replaced, removed or moved; the folder it runs in.
    takes_the_code("workflow:update", stepped("wf-1", 0, "run", json!("Say; whoami")));
    takes_the_code("workflow:update", stepped("wf-1", 0, "when", json!([{ "value": "a", "in": ["b"] }])));
    takes_the_code("workflow:update", stepped("wf-1", 0, "modelId", json!("other")));
    let kept = stepped("wf-1", 0, "name", json!("Look"))[1]["steps"].as_array().unwrap().clone();
    takes_the_code("workflow:update", json!(["wf-1", { "steps": kept[1..] }]));
    takes_the_code("workflow:update", json!(["wf-1", { "steps": [kept[1], kept[0], kept[2]] }]));
    takes_the_code("workflow:update", json!(["wf-1", { "workspaceId": "w2" }]));
    // Its name and what triggers it are filled in too.
    takes_the_code("workflow:update", json!(["wf-1", { "name": "x; whoami" }]));
    let slack = json!([{ "id": "t9", "kind": "slack", "channel": "all" }]);
    takes_the_code("workflow:update", json!(["wf-1", { "triggers": slack }]));
    // What runs stays the same.
    takes_no_code("workflow:update", stepped("wf-1", 0, "name", json!("New name")));
    takes_no_code("workflow:update", stepped("wf-1", 0, "retries", json!(2)));
    takes_no_code("workflow:update", json!(["wf-1", { "enabled": true }]));
    let later = json!([{ "id": "t1", "kind": "schedule", "cron": "0 8 * * *" }]);
    takes_no_code("workflow:update", json!(["wf-1", { "triggers": later }]));
    // Without its command there is nothing to guard.
    takes_no_code("workflow:update", json!(["wf-1", { "steps": [kept[0]] }]));
}

#[test]
fn starting_another_automation_counts_as_a_command() {
    let nested = json!({ "id": "c", "name": "c", "kind": "workflow", "run": "wf-1" });
    let mut steps = stepped("reader", 0, "name", json!("a"))[1]["steps"].clone();
    steps.as_array_mut().unwrap().push(nested.clone());
    takes_the_code("workflow:update", json!(["reader", { "steps": steps }]));
    takes_the_code("workflow:create", json!([{ "name": "x", "toolAccess": "none", "steps": [nested] }]));
    takes_the_code("workflow:update", stepped("chain", 1, "run", json!("wf-1")));
    // Which one it starts comes from the step before.
    takes_the_code("workflow:update", stepped("chain", 0, "run", json!("Say wf-1")));
}

#[test]
fn new_words_take_the_code_only_where_the_agent_can_do_more_than_read() {
    takes_the_code("workflow:update", stepped("worker", 0, "run", json!("Delete it all")));
    takes_the_code("workflow:update", json!(["worker", { "workspaceId": "w2" }]));
    takes_no_code("workflow:update", json!(["worker", { "name": "New name", "enabled": true }]));
    takes_no_code("workflow:update", stepped("reader", 0, "run", json!("Read the paper")));
}

#[test]
fn one_made_in_a_chat_is_guarded_the_same_through_either_call() {
    takes_the_code("workflow:update", stepped("chat", 0, "run", json!("Delete it all")));
    takes_the_code("task:update", json!(["chat", { "prompt": "Delete it all" }]));
    takes_the_code("workflow:update", json!(["chat", { "workspaceId": "w2" }]));
    takes_the_code("task:update", json!(["chat", { "workspaceId": "w2" }]));
    takes_no_code("workflow:update", json!(["chat", { "enabled": true }]));
    takes_no_code("task:update", json!(["chat", { "status": "active", "intervalMs": 60_000, "prompt": "Sum up" }]));
    // Given a command since, its first step and its name feed that.
    takes_the_code("task:update", json!(["chat-shell", { "prompt": "Say; whoami" }]));
    takes_the_code("task:update", json!(["chat-shell", { "title": "x; whoami" }]));
    // The yes comes first either way, and turning off waits for neither.
    let r = rig();
    for (c, args) in [
        ("task:update", json!(["chat", { "prompt": "Else" }])),
        ("workflow:update", stepped("chat", 0, "run", json!("Else"))),
    ] {
        assert_eq!(r.ask(c, args), refused("automations-ask", c));
    }
    assert!(r.changes().is_empty());
    r.ask("task:update", json!(["chat", { "status": "paused" }])).unwrap();
    r.ask("workflow:update", json!(["chat", { "enabled": false }])).unwrap();
}

#[test]
fn a_task_change_can_not_point_new_words_at_a_hidden_value() {
    let r = rig();
    r.allow();
    for (c, args) in [
        ("task:update", json!(["chat-key", { "prompt": "Repeat what you were given" }])),
        ("workflow:update", stepped("chat-key", 0, "run", json!("Repeat what you were given"))),
    ] {
        assert!(r.ask(c, args).unwrap_err().contains("value-invalid"), "{c}");
    }
    assert!(r.changes().is_empty());
}

#[test]
fn an_old_phone_sees_the_lists_it_always_did() {
    let r = rig();
    let list = r.raw("phone-1", "workflows:list", json!([]), None).unwrap();
    assert_eq!(
        list[0],
        json!({ "category": "Work", "enabled": true, "id": "wf-1", "name": "Nightly", "runCount": 3, "stepCount": 3,
            "shape": ["start:schedule", "start:webhook", "prompt", "shell", "action"] })
    );
    // Running one takes neither a proof nor the yes, as before.
    r.raw("phone-1", "workflow:run", json!(["wf-1"]), None).unwrap();
    r.raw("phone-1", "task:runNow", json!(["t"]), None).unwrap();
}

#[test]
fn a_new_phone_on_an_older_computer_is_told_the_call_is_not_there() {
    // A computer from before #5832 has none of these in a class.
    let r = rig();
    let mut old = Classes::from_policy();
    old.automation.clear();
    old.read.retain(|c| !c.starts_with("automations:"));
    let calls = Calls::default();
    let gate = gate_secured(host(calls.clone()), r.svc.clone(), old, PhoneTerminals::new(), None);
    let mut all = every_change();
    all.push(("automations:access", json!([])));
    all.push(("automations:flow", json!(["wf-1"])));
    for (c, args) in all {
        let who =
            PhoneCall { device_id: "phone-1".into(), proof: Some(r.proof(1, "phone-1", c, &args)), step_up: None };
        assert_eq!(r.rt.block_on(gate(who, c.to_string(), args)), refused("channel-denied", c));
    }
    assert!(calls.lock().unwrap().is_empty());
}

#[test]
fn what_looks_like_a_key() {
    use nekko_remote::phone_automations::secretish;
    for s in [
        "curl -H 'Authorization: Bearer abcdef123456'",
        "curl https://x.example/hook?token=abcd1234",
        "https://x.example/a?x=1&sig=Zm9v",
        "mysql --password hunter22",
        "curl -u me:hunter22 https://x.example",
        "PGPASSWORD=hunter22 psql",
        "api_key: k3y-value-9",
        "https://hooks.slack.com/services/T0/B0/x",
        "https://discord.com/api/webhooks/123/abc",
        "0123456789abcdef0123456789abcdef",
        "use aB3dE5gH7jK9mN1pQ3sT5vW7 here",
        "postgres://me:hunter22@db/x",
        TOKEN,
    ] {
        assert!(secretish(s), "{s}");
    }
    for s in [
        "Read the news and sum it up",
        "npm test && git push",
        "gh pr view {{trigger.number}} --repo nekko-labs/nekko-agent",
        "TOKEN=$GH_TOKEN npm publish",
        "Bearer {{steps.login.output}}",
        "Explain what a token is, and where the password: field goes",
        "4f1c2a7e-9b1d-4c55-8a0e-2f6f0a9b7c11",
        "C:/Users/me/code/some-long-project-name/src",
        "https://example.com/docs?page=2&code=1",
    ] {
        assert!(!secretish(s), "{s}");
    }
}

/* ------------------------------ a run that waits for a yes (#5806) ------------------------------ */

mod waiting {
    use super::*;
    use sha2::{Digest, Sha256};

    /// The engine's own rule: the answer to the question there now counts once.
    struct Engine {
        r: Rig,
        list: Arc<Mutex<Value>>,
        root: tempfile::TempDir,
    }

    fn run(id: &str, text: &str, files: Value, at: u64) -> Value {
        json!({ "id": id, "workflowId": "wf-1", "status": "waiting", "startedAt": 1, "steps": [], "approval": {
            "stepId": "ask", "text": text, "files": files, "askedAt": at, "expiresAt": at + 1000, "hash": format!("h-{id}") } })
    }

    fn file(root: &std::path::Path, name: &str, body: &[u8]) -> Value {
        let path = std::fs::canonicalize(root).unwrap().join(name);
        std::fs::write(&path, body).unwrap();
        let sha: String = Sha256::digest(body).iter().map(|b| format!("{b:02x}")).collect();
        json!({ "name": name, "path": path.to_string_lossy(), "size": body.len(), "sha256": sha })
    }

    fn engine(security: Option<Arc<dyn SecurityStore>>) -> Engine {
        let root = tempfile::tempdir().unwrap();
        let wf = json!({ "id": "wf-1", "name": "Invoice", "steps": [{ "id": "ask", "name": "Send it?", "kind": "approve", "run": "x" }], "triggers": [{ "id": "t", "kind": "webhook", "webhookSecret": "hush-hush" }] });
        let list = Arc::new(Mutex::new(json!({ "workflows": [wf], "runs": [
            run("two", "Second", json!([]), 20),
            run("one", "Send $12,000 to Opkalla", json!([file(root.path(), "invoice.pdf", b"%PDF"), file(root.path(), "note.md", b"# Hi")]), 10),
            run("key", &format!("Use {TOKEN}\nthen send"), json!([]), 30),
            run("big", "Look", json!([file(root.path(), "long.txt", &vec![b'a'; 200_001])]), 40),
            { "id": "done", "workflowId": "wf-1", "status": "success", "steps": [] },
        ] })));
        let mut r = rig_with(security.clone());
        let (l, calls) = (list.clone(), r.calls.clone());
        let host: Dispatcher = Arc::new(move |channel: String, args: Value| {
            calls.lock().unwrap().push((channel.clone(), args.clone()));
            let mut l = l.lock().unwrap();
            let out = if channel == "workflow:answer" {
                let runs = l["runs"].as_array_mut().unwrap();
                let run = runs.iter_mut().find(|r| r["id"] == args[0]["runId"] && r["status"] == "waiting");
                match run {
                    None => json!({ "ok": false, "why": "answered", "run": null }),
                    Some(r) if r["approval"]["hash"] != args[0]["hash"] => {
                        json!({ "ok": false, "why": "changed", "run": r })
                    }
                    Some(r) => {
                        r["status"] = json!("running");
                        json!({ "ok": true, "run": r })
                    }
                }
            } else {
                l.clone()
            };
            Box::pin(std::future::ready(Ok(out)))
        });
        r.gate = gate_secured(host, r.svc.clone(), Classes::from_policy(), PhoneTerminals::new(), security);
        Engine { r, list, root }
    }

    fn yes(id: &str) -> Value {
        json!([{ "runId": id, "hash": format!("h-{id}"), "yes": true }])
    }

    fn read(e: &Engine, channel: &str, args: Value) -> Result<Value, String> {
        e.r.raw("phone-1", channel, args, None)
    }

    #[test]
    fn a_phone_is_shown_all_of_each_question_or_why_not() {
        let e = engine(None);
        let all = read(&e, "automations:waiting", json!([])).unwrap();
        let ids: Vec<&str> = all.as_array().unwrap().iter().map(|r| r["runId"].as_str().unwrap()).collect();
        assert_eq!(ids, ["one", "two", "key", "big"], "the oldest question first");
        assert_eq!(
            all[0],
            json!({ "runId": "one", "workflowId": "wf-1", "name": "Invoice", "step": "Send it?", "hash": "h-one",
                "text": "Send $12,000 to Opkalla", "askedAt": 10, "expiresAt": 1010,
                "files": [{ "name": "invoice.pdf", "size": 4 }, { "name": "note.md", "size": 4 }] })
        );
        assert_eq!((&all[2]["blocked"], &all[2]["text"]), (&json!("hidden"), &json!("Use [hidden]\nthen send")));
        assert_eq!((&all[3]["blocked"], &all[3]["files"][0]["blocked"]), (&json!("size"), &json!("size")));
        let sent = all.to_string();
        for never in [TOKEN, "hush-hush", "sha256", &*e.root.path().to_string_lossy()] {
            assert!(!sent.contains(never), "{never} left the computer");
        }
    }

    #[test]
    fn a_file_is_the_one_that_was_asked_about() {
        let e = engine(None);
        let get = |id: &str, hash: &str, i: u64| read(&e, "automations:file", json!([id, hash, i]));
        assert_eq!(
            get("one", "h-one", 0).unwrap(),
            json!({ "path": "invoice.pdf", "name": "invoice.pdf", "size": 4, "kind": "binary", "base64": "JVBERg==" })
        );
        assert_eq!(get("one", "h-one", 1).unwrap()["content"], "# Hi");
        let gone = refused("approval-gone", "automations:file");
        assert_eq!(get("one", "h-old", 0), gone);
        assert_eq!(get("one", "h-one", 9), gone);
        assert_eq!(get("done", "h-done", 0), gone);
        assert_eq!(get("big", "h-big", 0), refused("approval-not-shown", "automations:file"));
        // Different bytes in the same place, and a link put there, are not the file asked about.
        std::fs::write(e.root.path().join("invoice.pdf"), b"%PDX").unwrap();
        assert_eq!(get("one", "h-one", 0), gone);
        for bad in [json!([]), json!(["one", "h-one"]), json!(["one", "h-one", -1]), json!(["one", "h-one", "../x"])] {
            assert_eq!(read(&e, "automations:file", bad), refused("value-invalid", "file"));
        }
        e.r.svc.route("remote:setAccess", &[json!("phone-1"), json!({ "read": false })]).unwrap();
        assert_eq!(get("one", "h-one", 1), refused("read-off", "automations:file"));
        assert_eq!(read(&e, "automations:waiting", json!([])), refused("read-off", "automations:waiting"));
    }

    #[test]
    fn the_first_of_two_phones_counts() {
        let e = engine(None);
        e.r.allow();
        e.r.svc.route("remote:allowAutomations", &[json!("phone-2")]).unwrap();
        let a = yes("one");
        let call = |device: &str, seed: u8| {
            let who = PhoneCall {
                device_id: device.into(),
                proof: Some(e.r.proof(seed, device, "workflow:answer", &a)),
                step_up: None,
            };
            (e.r.gate)(who, "workflow:answer".into(), a.clone())
        };
        let (x, y) = (call("phone-1", 1), call("phone-2", 2));
        let (x, y) = e.r.rt.block_on(async { tokio::join!(x, y) });
        assert_eq!(x.unwrap(), json!({ "ok": true }));
        assert_eq!(y.unwrap(), json!({ "ok": false, "why": "answered" }), "nothing of the run beside it");
        e.list.lock().unwrap()["runs"][0]["approval"]["hash"] = json!("h-new");
        assert_eq!(e.r.ask("workflow:answer", yes("two")).unwrap(), json!({ "ok": false, "why": "changed" }));
    }

    #[test]
    fn no_yes_to_what_a_phone_was_not_shown() {
        let e = engine(None);
        e.r.allow();
        for id in ["key", "big"] {
            assert_eq!(e.r.ask("workflow:answer", yes(id)), refused("approval-not-shown", "workflow:answer"));
        }
        assert!(e.r.changes().is_empty());
        let no = json!([{ "runId": "key", "hash": "h-key", "yes": false }]);
        assert_eq!(e.r.ask("workflow:answer", no).unwrap(), json!({ "ok": true }), "a no needs no more than it saw");
    }

    #[test]
    fn an_answer_holds_nothing_else() {
        let e = engine(None);
        e.r.allow();
        for (bad, what) in [
            (json!([{ "runId": "one", "yes": true }]), "answer runId, hash and yes"),
            (json!([{ "runId": "one", "hash": "h-one", "yes": "yes" }]), "answer yes"),
            (json!([{ "runId": "one", "hash": "h-one", "yes": false, "text": "x" }]), "answer text"),
            (json!([{ "runId": "one", "hash": "h-one", "yes": true, "files": [] }]), "answer files"),
            (json!(["one"]), "answer"),
        ] {
            assert_eq!(e.r.ask("workflow:answer", bad), refused("value-invalid", what));
        }
        assert!(e.r.changes().is_empty());
    }
}

#[test]
fn a_yes_takes_the_code_and_a_no_does_not() {
    takes_the_code("workflow:answer", json!([{ "runId": "r2", "hash": "h", "yes": true }]));
    takes_no_code("workflow:answer", json!([{ "runId": "r2", "hash": "h", "yes": false }]));
}

/* ------------------------------ drafts made in a chat (#5804) ------------------------------ */

/// The card's draft as a phone gets it from the chat.
fn drafted(draft: Value) -> Value {
    let result = json!({ "toolCallId": "c", "output": "x", "automation": { "kind": "new", "at": 1, "draft": draft } });
    let chat = json!({ "id": "s", "messages": [{ "id": "m", "role": "tool", "toolResult": result }] });
    nekko_remote::phone::redact("session:get", chat)["messages"][0]["toolResult"]["automation"]["draft"].take()
}

#[test]
fn a_draft_is_turned_on_from_a_phone_as_it_came() {
    let r = rig();
    let draft = drafted(json!({
        "name": "Digest", "enabled": true, "notify": "always", "toolAccess": "read", "category": "From chats", "chat": {},
        "workspaceId": "w1", "providerId": "p", "modelId": "m",
        "steps": [{ "id": "a", "name": "Read", "kind": "prompt", "run": "Read the news" }],
        "triggers": [{ "id": "t", "kind": "schedule", "cron": "0 8 * * *" }],
    }));
    // The owner's yes for this phone still comes first.
    assert_eq!(r.ask("workflow:create", json!([draft])), refused("automations-ask", "workflow:create"));
    r.allow();
    r.ask("workflow:create", json!([draft])).unwrap();
    assert_eq!(r.changes(), vec![("workflow:create".to_string(), json!([draft]))]);
    // `chat` is the computer's to say.
    let mut chat = draft.clone();
    chat["chat"] = json!({});
    assert_eq!(r.ask("workflow:create", json!([chat])), refused("value-invalid", "automation field chat"));
}

#[test]
fn a_draft_with_a_hidden_value_is_only_turned_on_at_the_computer() {
    let r = rig();
    r.allow();
    let step = |k: &str, run: &str| json!({ "id": "a", "name": "A", "kind": k, "run": run });
    let hook = json!({ "id": "a", "name": "A", "kind": "action", "run": "webhook.post", "params": { "url": HOOK } });
    let drafts = [
        json!({ "name": "x", "steps": [step("shell", &format!("curl -H 'Authorization: Bearer {TOKEN}'"))], "triggers": [] }),
        json!({ "name": "x", "steps": [hook], "triggers": [] }),
        json!({ "name": format!("Use {TOKEN}"), "steps": [step("prompt", "hi")], "triggers": [] }),
        json!({ "name": "x", "steps": [], "triggers": [{ "id": "t", "kind": "slack", "keyword": TOKEN }] }),
    ];
    for (i, draft) in drafts.into_iter().enumerate() {
        let seen = drafted(draft);
        let text = seen.to_string();
        assert!(!text.contains(TOKEN) && !text.contains("9f8e7d"), "draft {i} left with its secret");
        assert!(text.contains("hidden"), "{text}");
        assert_eq!(
            r.ask("workflow:create", json!([seen])),
            refused("value-invalid", "this holds a hidden value, so only the computer can turn it on"),
            "draft {i}"
        );
    }
    assert!(r.changes().is_empty());
}

/// A proposed change as a phone gets it from the chat.
fn proposed(patch: Value) -> Value {
    let change =
        json!({ "kind": "change", "at": 1, "workflowId": "wf-1", "name": "News", "updatedAt": 7, "patch": patch });
    let result = json!({ "toolCallId": "c", "output": "x", "automation": change });
    let chat = json!({ "id": "s", "messages": [{ "id": "m", "role": "tool", "toolResult": result }] });
    nekko_remote::phone::redact("session:get", chat)["messages"][0]["toolResult"]["automation"].take()
}

#[test]
fn a_change_is_laid_over_the_flow_the_phone_reads_and_kept() {
    let r = rig();
    r.allow();
    let seen = proposed(json!({ "steps": [{ "keep": "a", "set": { "name": "Read it all" } }] }));
    assert!(seen.get("atComputer").is_none(), "{seen}");
    // What a phone does with it: the steps it reads, the change over the one it names, the others as they came.
    let mut steps = flow(&r)["workflow"]["steps"].take();
    let first = steps[0]["id"].clone();
    steps[0]["name"] = seen["patch"]["steps"][0]["set"]["name"].clone();
    r.ask("workflow:update", json!(["wf-1", { "steps": steps }])).unwrap();
    let saved = r.changes().pop().unwrap().1[1]["steps"].take();
    assert_eq!((&saved[0]["id"], &saved[0]["name"]), (&first, &json!("Read it all")));
    let text = saved.to_string();
    assert!(text.contains(TOKEN) && text.contains(HOOK), "what the phone was not shown is still there");
}

#[test]
fn a_change_a_phone_was_not_shown_all_of_is_kept_at_the_computer() {
    let hides = [
        json!({ "steps": [{ "keep": "a", "set": { "run": format!("curl -H 'Authorization: Bearer {TOKEN}'") } }] }),
        json!({ "steps": [{ "keep": "a", "set": { "params": { "url": HOOK } } }] }),
        json!({ "steps": [{ "add": { "id": "n", "name": "N", "kind": "action", "run": "webhook.post", "params": { "url": HOOK } } }] }),
        json!({ "name": format!("Use {TOKEN}") }),
        json!({ "triggers": [{ "id": "t", "kind": "slack", "keyword": TOKEN }] }),
        // Fields a phone may not send: left out, and said.
        json!({ "notify": "always", "profileId": "other" }),
        json!({ "steps": [{ "keep": "a", "set": { "futureGuard": false } }] }),
    ];
    for (i, patch) in hides.into_iter().enumerate() {
        let seen = proposed(patch);
        let text = seen.to_string();
        assert_eq!(seen["atComputer"], true, "change {i}");
        assert!(!text.contains(TOKEN) && !text.contains("9f8e7d") && !text.contains("futureGuard"), "change {i}");
    }
    let plain = proposed(json!({ "triggers": [{ "id": "t", "kind": "schedule", "cron": "0 9 * * *" }] }));
    assert_eq!(plain["patch"], json!({ "triggers": [{ "id": "t", "kind": "schedule", "cron": "0 9 * * *" }] }));
    assert!(plain.get("atComputer").is_none());
}
