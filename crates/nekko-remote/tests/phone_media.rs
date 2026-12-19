//! Saved configurations on a phone: parity with the shared TS implementation (`phone-access-media.ts`).
use nekko_remote::{phone, phone_media};
use serde_json::{Value, json};

fn cases() -> Value {
    serde_json::from_str(include_str!("golden/phone-media.json")).unwrap()
}

#[test]
fn phone_media_matches_ts_golden() {
    let cases = cases();
    for case in cases["applies"].as_array().unwrap() {
        let args = case["input"].as_array().unwrap();
        assert_eq!(json!(phone_media::apply_problem(args)), case["problem"], "{case}");
        let screened = phone::screen("mediaConfigurations:apply", args);
        assert_eq!(screened.is_ok(), case["problem"].is_null(), "{case}");
    }
    for case in cases["views"].as_array().unwrap() {
        let out = phone::redact("settings:get", case["input"].clone());
        if case["input"].is_object() {
            assert_eq!(out.get("mediaConfigurations"), case["output"].get("mediaConfigurations"), "{case}");
            assert_eq!(
                out.get("defaultMediaConfigurations"),
                case["output"].get("defaultMediaConfigurations"),
                "{case}"
            );
        }
    }
}

#[test]
fn a_phone_applies_but_never_saves_or_deletes() {
    assert!(phone::channel_allowed("mediaConfigurations:apply"));
    for patch in [json!({ "mediaConfigurations": [] }), json!({ "defaultMediaConfigurations": { "voice": "a" } })] {
        assert!(phone::screen("settings:update", std::slice::from_ref(&patch)).is_err(), "{patch}");
    }
    assert!(phone::screen("session:setOptions", &[json!("s"), json!({ "configurationsOpen": true })]).is_ok());
    assert!(phone::screen("session:setOptions", &[json!("s"), json!({ "configurationsOpen": "yes" })]).is_err());
}
