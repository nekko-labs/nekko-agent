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
    for case in cases["saves"].as_array().unwrap() {
        let args = case["input"].as_array().unwrap();
        assert_eq!(json!(phone_media::save_problem(args)), case["problem"], "{case}");
        assert_eq!(phone::screen(phone_media::SAVE, args).is_ok(), case["problem"].is_null(), "{case}");
    }
    for case in cases["defaults"].as_array().unwrap() {
        let args = case["input"].as_array().unwrap();
        assert_eq!(json!(phone_media::set_default_problem(args)), case["problem"], "{case}");
        assert_eq!(phone::screen(phone_media::SET_DEFAULT, args).is_ok(), case["problem"].is_null(), "{case}");
    }
    for case in cases["deletes"].as_array().unwrap() {
        let args = case["input"].as_array().unwrap();
        assert_eq!(json!(phone_media::delete_problem(args)), case["problem"], "{case}");
        assert_eq!(phone::screen(phone_media::DELETE, args).is_ok(), case["problem"].is_null(), "{case}");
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
fn a_phone_writes_the_saved_list_only_through_its_own_signed_channels() {
    assert!(phone::channel_allowed("mediaConfigurations:apply"));
    for c in ["mediaConfigurations:save", "mediaConfigurations:setDefault", "mediaConfigurations:delete"] {
        assert!(phone::channel_allowed(c), "{c}");
        assert_eq!(phone::Classes::from_policy().of(c), Some(phone::Class::Change), "{c}");
    }
    let settings = json!({
        "mediaConfigurations": [{ "id": "warm", "name": "Warm", "mode": "voice", "params": { "speed": 1.25, "path": "/x" } }],
        "defaultMediaConfigurations": { "voice": "warm" }, "providers": [{ "apiKey": "sk-secret" }]
    });
    for c in ["mediaConfigurations:save", "mediaConfigurations:setDefault", "mediaConfigurations:delete"] {
        let out = phone::redact(c, settings.clone());
        assert_eq!(
            out,
            json!({ "mediaConfigurations": [{ "id": "warm", "name": "Warm", "mode": "voice", "params": { "speed": 1.25 } }],
                    "defaultMediaConfigurations": { "voice": "warm" } }),
            "{c}"
        );
        assert_eq!(
            phone::redact(c, Value::Null),
            json!({ "mediaConfigurations": [], "defaultMediaConfigurations": {} })
        );
    }
    for patch in [json!({ "mediaConfigurations": [] }), json!({ "defaultMediaConfigurations": { "voice": "a" } })] {
        assert!(phone::screen("settings:update", std::slice::from_ref(&patch)).is_err(), "{patch}");
    }
    assert!(phone::screen("session:setOptions", &[json!("s"), json!({ "configurationsOpen": true })]).is_ok());
    assert!(phone::screen("session:setOptions", &[json!("s"), json!({ "configurationsOpen": "yes" })]).is_err());
}
