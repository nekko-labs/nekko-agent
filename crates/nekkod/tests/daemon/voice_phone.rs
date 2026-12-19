//! Voice chats for phones: a turn never takes a path, the clip is the chat's own upload, results come by piece.
use crate::common::*;

#[tokio::test(flavor = "multi_thread")]
async fn a_voice_turn_reads_only_the_chats_own_uploads_and_results_come_in_pieces() {
    let root = tempfile::tempdir().unwrap();
    let data = root.path();
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let secret = data.join("elsewhere.mp4");
    std::fs::write(&secret, b"not for phones").unwrap();
    let audio = "data:audio/mp4;base64,aGVsbG8gd29ybGQ="; // "hello world"
    let chat = json!({"id": "s_voice", "chatType": "voice", "title": "New chat",
        "attachedPaths": [secret.to_string_lossy()],
        "messages": [
            {"id": "u1", "role": "user", "content": "x"},
            {"id": "a1", "role": "assistant", "content": "", "audio": [{"src": audio, "mime": "audio/mp4", "name": "a.m4a"}],
             "voiceOver": {"path": "/etc/passwd", "files": []}}]});
    std::fs::write(data.join("sessions/s_voice.json"), chat.to_string()).unwrap();
    let d = start_with(data);

    // Shapes the phone gate refuses are refused by the computer too, before anything runs.
    for req in [
        json!({"sessionId": "s_voice", "task": "edit", "path": secret.to_string_lossy(), "params": {}}),
        json!({"sessionId": "s_voice", "task": "dance", "params": {}}),
        json!({"sessionId": "s_voice", "task": "narrate", "prompt": "", "params": {}}),
    ] {
        let (_, body) = post(d.port, "chat:voiceTurn", json!([req]), Some(TOKEN)).await;
        assert!(body["error"].as_str().is_some_and(|s| s.starts_with("Invalid voice request:")), "{body}");
    }
    // A file attached from elsewhere on the computer is not a phone's upload.
    let (_, body) =
        post(d.port, "chat:voiceTurn", json!([{"sessionId": "s_voice", "task": "edit", "params": {}}]), Some(TOKEN))
            .await;
    assert_eq!(body["error"], "Attach a recording or a video from your phone first.");

    // An earlier upload is named by its file name; a name that is not this chat's own upload is refused, and so is
    // a name Narrate cannot read as words.
    for (task, name) in [("edit", "elsewhere.mp4"), ("edit", "nope.m4a"), ("narrate", "elsewhere.md")] {
        let (_, body) = post(
            d.port,
            "chat:voiceTurn",
            json!([{"sessionId": "s_voice", "task": task, "attachment": name, "params": {}}]),
            Some(TOKEN),
        )
        .await;
        assert_eq!(body["error"], "That file is not attached to this chat.", "{task} {name}: {body}");
    }
    let (_, body) = post(
        d.port,
        "chat:voiceTurn",
        json!([{"sessionId": "s_voice", "task": "narrate", "attachment": "talk.m4a"}]),
        Some(TOKEN),
    )
    .await;
    assert!(body["error"].as_str().is_some_and(|s| s.starts_with("Invalid voice request: attachment")), "{body}");
    let (_, body) = post(
        d.port,
        "chat:voiceTurn",
        json!([{"sessionId": "s_voice", "task": "edit", "attachment": "../elsewhere.mp4"}]),
        Some(TOKEN),
    )
    .await;
    assert!(body["error"].as_str().is_some_and(|s| s.starts_with("Invalid voice request: attachment")), "{body}");

    // A reply's inline file, in pieces; anything it does not hold is refused.
    let (_, piece) = post(d.port, "voice:resultFetch", json!(["s_voice", "a1", "audio", 0, 0]), Some(TOKEN)).await;
    assert_eq!(piece["total"], 11);
    assert_eq!(piece["done"], true);
    assert_eq!(piece["chunk"], "aGVsbG8gd29ybGQ=");
    for args in [
        json!(["s_voice", "a1", "audio", 1, 0]),
        json!(["s_voice", "u1", "audio", 0, 0]),
        json!(["s_voice", "a1", "saved", 0, 0]),
        json!(["s_other", "a1", "audio", 0, 0]),
    ] {
        let (_, body) = post(d.port, "voice:resultFetch", args.clone(), Some(TOKEN)).await;
        assert!(body["error"].is_string(), "{args}: {body}");
    }

    let (_, options) = post(d.port, "voice:phoneOptions", json!([]), Some(TOKEN)).await;
    assert!(options["voices"].is_array() && options["ready"].is_object(), "{options}");
    assert!(options.get("consent").is_none());
    drop(d);
}
