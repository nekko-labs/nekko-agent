//! Profiles on a paired phone (spec/platform/profiles.md, slice 4): the
//! computer's side of `golden/phone-profiles.json`. The iPhone
//! (`ProfilesTests.swift`) and Android (`ProfilesTest.kt`) protocol tests read
//! one shared fixture, which must stay identical to this file.

use nekko_remote::phone;
use serde_json::{Map, Value, json};
use std::path::Path;
use std::sync::{Arc, Mutex};

const GOLDEN: &str = include_str!("golden/phone-profiles.json");

fn golden() -> Value {
    serde_json::from_str(GOLDEN).unwrap()
}

fn copy(rel: &str) -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..").join(rel);
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

#[test]
fn the_phones_read_the_same_file() {
    let rel = "apps/ios/Protocol/Tests/NekkoProtocolTests/Fixtures/phone-profiles.json";
    assert_eq!(copy(rel), GOLDEN, "copy crates/nekko-remote/tests/golden/phone-profiles.json to {rel} as is");
}

#[test]
fn a_phone_gets_the_profiles_in_its_settings_view() {
    let g = golden();
    let mut computers = 0;
    for case in g["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let Some(settings) = case.get("settings") else { continue };
        computers += 1;
        for channel in ["settings:get", "settings:update"] {
            // The saved modes and the tone are not about profiles (their own tests); this fixture is the phone apps' copy as is.
            let mut view = phone::redact(channel, settings.clone());
            view.as_object_mut().unwrap().remove("savedModes");
            view.as_object_mut().unwrap().remove("agentTone");
            // Sent to every phone for the installed apps that still wait for it.
            assert_eq!(view["experimental"]["newAutomations"], true, "{name}");
            view["experimental"].as_object_mut().unwrap().remove("newAutomations");
            if view["experimental"] == json!({}) {
                view.as_object_mut().unwrap().remove("experimental");
            }
            assert_eq!(view, case["wire"], "{name}: {channel}");
        }
        // The chat list goes as the computer keeps it: `profileId` included, nothing filled in.
        assert_eq!(phone::redact("sessions:summaries", case["summaries"].clone()), case["summaries"], "{name}");
        // Never a secret, nor a profile's own fields beyond the four.
        let sent = case["wire"].to_string();
        assert!(!sent.contains("sk-secret") && !sent.contains("createdAt"), "{name}: {sent}");
    }
    assert!(computers >= 6);
}

/// What a phone reads, as the desktop's `profilesOf` / `profileOfChat` do: the
/// fixture's `phone` section must follow from its `wire`, so the three
/// readers are held to one answer.
#[test]
fn the_phone_section_follows_from_the_wire() {
    let g = golden();
    for case in g["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let wire = &case["wire"];
        let profiles: Vec<Value> = wire["profiles"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|p| {
                let icon = match p["icon"]["kind"].as_str() {
                    Some("cat") => json!({ "kind": "cat", "id": p["icon"]["id"] }),
                    Some("image") => json!({ "kind": "image", "dataUrl": p["icon"]["dataUrl"] }),
                    _ => Value::Null,
                };
                let color =
                    if p["color"].is_number() || p["color"].is_string() { p["color"].clone() } else { Value::Null };
                Some(json!({ "id": p["id"].as_str()?, "name": p["name"].as_str()?, "color": color, "icon": icon }))
            })
            .collect();
        let ids: Vec<&str> = profiles.iter().filter_map(|p| p["id"].as_str()).collect();
        let active = match ids.first() {
            None => Value::Null,
            Some(first) => json!(wire["activeProfileId"].as_str().filter(|a| ids.contains(a)).unwrap_or(first)),
        };
        let chats: Map<String, Value> = case["summaries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| {
                let own = s["profileId"].as_str().filter(|p| ids.contains(p));
                let of = if ids.is_empty() { Value::Null } else { json!(own.unwrap_or(ids[0])) };
                (s["id"].as_str().unwrap().to_string(), of)
            })
            .collect();
        let want = &case["phone"];
        let want_profiles: Vec<Value> = want["profiles"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| json!({ "id": p["id"], "name": p["name"], "color": p["color"], "icon": p["icon"] }))
            .collect();
        assert_eq!(profiles, want_profiles, "{name}: profiles");
        assert_eq!(active, want["active"], "{name}: active");
        assert_eq!(Value::Object(chats), want["chats"], "{name}: chats");
    }
}

#[test]
fn a_new_chat_may_name_its_profile() {
    let g = golden();
    let rt = tokio::runtime::Builder::new_current_thread().build().unwrap();
    for case in g["create"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let calls: Arc<Mutex<Vec<Value>>> = Arc::default();
        let seen = calls.clone();
        let host: nekko_remote::Dispatcher = Arc::new(move |channel: String, args: Value| {
            seen.lock().unwrap().push(json!([channel, args]));
            Box::pin(std::future::ready(Ok(json!({ "id": "s_new" }))))
        });
        let got = rt.block_on(phone::call(&host, "session:create".into(), case["args"].clone()));
        assert_eq!(got.unwrap(), json!({ "id": "s_new" }), "{name}");
        assert_eq!(*calls.lock().unwrap(), vec![json!(["session:create", case["args"]])], "{name}: passed on as sent");
    }
    for case in g["refused"].as_array().unwrap() {
        let args = case["args"].as_array().unwrap();
        let err = phone::screen("session:create", args).err().unwrap_or_else(|| panic!("allowed: {args:?}"));
        assert_eq!(err.code, case["code"].as_str().unwrap(), "{args:?}");
    }
}
