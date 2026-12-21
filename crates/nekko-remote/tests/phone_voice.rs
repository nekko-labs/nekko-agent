//! Phone voice payload, redaction and result views: parity with the shared TS implementation.
use nekko_remote::{phone, phone_voice};
use serde_json::{Value, json};

fn cases() -> Value {
    serde_json::from_str(include_str!("golden/phone-voice.json")).unwrap()
}

#[test]
fn phone_voice_matches_ts_golden() {
    let cases = cases();
    for case in cases["requests"].as_array().unwrap() {
        assert_eq!(json!(phone_voice::request_problem(&case["input"])), case["problem"], "{case}");
        let screened = phone::screen("chat:voiceTurn", &[case["input"].clone()]);
        assert_eq!(screened.is_ok(), case["problem"].is_null(), "{case}");
        if let Err(e) = screened {
            assert_eq!(e.detail, case["problem"].as_str().unwrap());
        }
    }
    for case in cases["params"].as_array().unwrap() {
        assert_eq!(json!(phone_voice::params_problem(&case["input"])), case["problem"], "{case}");
        assert_eq!(
            phone::screen("session:setOptions", &[json!("s_voice"), json!({ "voiceParams": case["input"] })]).is_ok(),
            case["problem"].is_null(),
            "{case}"
        );
    }
    for case in cases["redo"].as_array().unwrap() {
        let channel = case["channel"].as_str().unwrap();
        let args = case["input"].as_array().unwrap();
        if phone_voice::is_redo(channel) {
            assert_eq!(json!(phone_voice::redo_problem(channel, args)), case["problem"], "{case}");
            assert_eq!(phone::screen(channel, args).is_ok(), case["problem"].is_null(), "{case}");
        } else {
            assert!(!phone::channel_allowed(channel), "{case}");
        }
    }
    for case in cases["fetches"].as_array().unwrap() {
        let args = case["input"].as_array().unwrap();
        assert_eq!(json!(phone_voice::fetch_problem(args)), case["problem"], "{case}");
        assert_eq!(phone::screen("voice:resultFetch", args).is_ok(), case["problem"].is_null(), "{case}");
    }
    for case in cases["views"].as_array().unwrap() {
        assert_eq!(phone::redact("voice:resultFetch", case["input"].clone()), case["output"], "{case}");
    }
    assert_eq!(phone::redact("voice:phoneOptions", cases["options"]["input"].clone()), cases["options"]["output"]);
    assert_eq!(phone::redact("chat:voiceTurn", json!({ "path": "/private" })), Value::Null);
    let session = json!({ "id": "s", "messages": [cases["message"]["input"].clone()] });
    assert_eq!(phone::session_view(session)["messages"][0], cases["message"]["output"]);
}

#[test]
fn phones_may_not_make_voices_install_downloads_or_set_ffmpeg() {
    for c in [
        "voice:voiceMake",
        "voice:voiceRename",
        "voice:voiceDelete",
        "voice:convertVoices",
        "voice:packs",
        "voice:packInstall",
        "voice:packCancel",
        "voice:packRemove",
        "voice:systemVoices",
        "chat:narrate",
        "chat:convert",
        "chat:voiceOver",
        "chat:editRecording",
        "chat:transcribe",
    ] {
        assert!(!phone::channel_allowed(c), "{c}");
    }
    // A voice chat is a chat type a phone may choose; settings that name a program or a path are not.
    assert!(
        phone::screen(
            "session:setOptions",
            &[json!("s"), json!({ "chatType": "voice", "voiceParams": { "task": "edit" } })]
        )
        .is_ok()
    );
    assert!(
        phone::screen("session:setOptions", &[json!("s"), json!({ "voiceParams": { "ffmpegPath": "/bin/ffmpeg" } })])
            .is_err()
    );
    assert!(phone::screen("settings:update", &[json!({ "voice": { "ffmpegPath": "/bin/ffmpeg" } })]).is_err());
}

#[test]
fn redo_and_version_channels_are_change_class_and_answer_with_the_reply_only() {
    for c in [
        "chat:narrateRedo",
        "chat:narrateRedoAll",
        "chat:narrateVersion",
        "chat:voiceOverRedo",
        "chat:voiceOverRedoAll",
        "chat:voiceOverVersion",
        "chat:voiceOverFit",
    ] {
        assert!(phone::channel_allowed(c), "{c}");
        assert!(
            phone::screen(
                c,
                &[json!({ "sessionId": "s", "messageId": "m", "part": 0, "line": 0, "version": 1, "speed": 1.5 })]
            )
            .is_err(),
            "{c}: no fraction, and no field the channel does not take"
        );
    }
    // A speed is a whole percent from the desktop's list, on the four channels that read again.
    let cases = [
        ("chat:narrateRedo", json!({ "part": 0 })),
        ("chat:narrateRedoAll", json!({})),
        ("chat:voiceOverRedo", json!({ "line": 0 })),
        ("chat:voiceOverRedoAll", json!({})),
    ];
    for (c, extra) in cases {
        let req = |pct: Value| {
            let mut v = json!({ "sessionId": "s", "messageId": "m", "speedPercent": pct });
            v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            v
        };
        for pct in [80, 90, 100, 110, 125] {
            assert!(phone::screen(c, &[req(json!(pct))]).is_ok(), "{c} {pct}");
        }
        for bad in [json!(111), json!(1.1), json!("110"), json!(null), json!(0), json!(-100)] {
            assert!(phone::screen(c, &[req(bad.clone())]).is_err(), "{c} {bad}");
        }
    }
    for c in ["chat:narrateVersion", "chat:voiceOverVersion"] {
        let v = json!({ "sessionId": "s", "messageId": "m", "version": 1, "speedPercent": 100 });
        assert!(phone::screen(c, &[v]).is_err(), "{c}: a version switch reads nothing again");
    }
    let reply = phone::redact(
        "chat:voiceOverRedo",
        json!({ "id": "m", "voiceOver": { "sourcePath": "/Users/me/v.mp4", "lines": [{ "versions": [{ "n": 1, "src": "data:audio/mp4;base64,AAAA" }] }] } }),
    );
    assert_eq!(reply, json!({ "id": "m", "voiceOver": { "lines": [{ "versions": [{ "n": 1 }] }] } }));
    assert_eq!(phone::redact("chat:narrateRedo", json!("x")), Value::Null);
}
