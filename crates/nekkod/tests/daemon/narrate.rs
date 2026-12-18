//! `chat:narrate`: a voice chat's script read aloud with the computer's own voices.
use crate::common::*;

#[tokio::test(flavor = "multi_thread")]
async fn narrate_refuses_bad_requests_and_reads_a_voice_chat_aloud() {
    let root = tempfile::tempdir().unwrap();
    let data = root.path();
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    std::fs::write(data.join("settings.json"), json!({"engine": {"modelFolders": []}}).to_string()).unwrap();
    let voice = json!({"id": "s_voice", "chatType": "voice", "title": "New chat", "messages": []});
    let text = json!({"id": "s_text", "chatType": "multimodal", "title": "New chat", "messages": []});
    std::fs::write(data.join("sessions/s_voice.json"), voice.to_string()).unwrap();
    std::fs::write(data.join("sessions/s_text.json"), text.to_string()).unwrap();
    let d = start_with(data);

    let (_, body) = post(d.port, "chat:narrate", json!([]), Some(TOKEN)).await;
    assert!(body["error"].as_str().is_some_and(|s| s.starts_with("Invalid narration request")), "{body}");
    let (_, body) =
        post(d.port, "chat:narrate", json!([{ "sessionId": "s_voice", "script": "  " }]), Some(TOKEN)).await;
    assert_eq!(body["error"], "Write or attach something to read aloud.");
    let (_, body) = post(d.port, "chat:narrate", json!([{ "sessionId": "s_text", "script": "Hi" }]), Some(TOKEN)).await;
    assert_eq!(body["error"], "Choose a voice chat before narrating.");
    let (_, body) =
        post(d.port, "chat:narrate", json!([{ "sessionId": "s_voice", "script": "```\nonly code\n```" }]), Some(TOKEN))
            .await;
    assert_eq!(body["error"], "There is nothing to read aloud in that script.");
    let (_, chat) = post(d.port, "session:get", json!(["s_voice"]), Some(TOKEN)).await;
    assert_eq!(chat["messages"].as_array().map(Vec::len), Some(0), "a refused request saves nothing");

    let script = "# Intro\nHello from **Nekko**.\n\n# Close\nBye.";
    let params = json!({ "format": "wav", "speed": 1.25, "pauseAtHeadings": true });
    let (_, body) = post(
        d.port,
        "chat:narrate",
        json!([{ "sessionId": "s_voice", "script": script, "params": params }]),
        Some(TOKEN),
    )
    .await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, chat) = post(d.port, "session:get", json!(["s_voice"]), Some(TOKEN)).await;
    let messages = chat["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 2, "{chat}");
    assert_eq!(messages[0]["role"], "user");
    assert_eq!(messages[0]["content"], script);
    let reply = &messages[1];
    let has_voice = if cfg!(target_os = "macos") { true } else { which("espeak-ng") || cfg!(windows) };
    if has_voice {
        let src = reply["audio"][0]["src"].as_str().unwrap_or_default();
        assert!(src.starts_with("data:audio/wav;base64,") && src.len() > 1000, "{reply}");
        assert_eq!(reply["spoken"]["parts"].as_array().map(Vec::len), Some(2));
        assert_eq!(reply["spoken"]["parts"][0]["text"], "Intro. Hello from Nekko.");
        assert_eq!(reply["spoken"]["speed"], 1.25);
    } else {
        // No voice on this machine: the reply says so instead of a recording.
        assert!(reply["content"].as_str().is_some_and(|c| c.contains("no system voice")), "{reply}");
    }
}

fn which(program: &str) -> bool {
    std::env::var_os("PATH").is_some_and(|paths| std::env::split_paths(&paths).any(|p| p.join(program).is_file()))
}

/// Kokoro end to end, when `NEKKO_KOKORO_DIR` holds an unpacked sherpa-onnx
/// runtime and the Kokoro model (the CI machines do not download them).
#[tokio::test(flavor = "multi_thread")]
async fn narrate_reads_with_kokoro_when_its_pack_is_installed() {
    let Some(src) = std::env::var_os("NEKKO_KOKORO_DIR").map(std::path::PathBuf::from) else {
        eprintln!("skipped: NEKKO_KOKORO_DIR is not set");
        return;
    };
    let root = tempfile::tempdir().unwrap();
    let data = root.path();
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    std::fs::write(data.join("settings.json"), json!({"engine": {"modelFolders": []}}).to_string()).unwrap();
    let pack = data.join("voice-packs/kokoro");
    std::fs::create_dir_all(pack.join("runtime")).unwrap();
    std::fs::create_dir_all(pack.join("model")).unwrap();
    for (from, to) in [("sherpa-onnx-v2.0.4-osx-arm64-shared", "runtime"), ("kokoro-int8-multi-lang-v1_0", "model")] {
        #[cfg(unix)]
        std::os::unix::fs::symlink(src.join(from), pack.join(to).join(from)).unwrap();
    }
    std::fs::write(
        pack.join("pack.json"),
        json!({"version": "sherpa-onnx v2.0.4 + kokoro-int8-multi-lang-v1_0"}).to_string(),
    )
    .unwrap();
    let voice = json!({"id": "s_k", "chatType": "voice", "title": "New chat", "messages": []});
    std::fs::write(data.join("sessions/s_k.json"), voice.to_string()).unwrap();
    let d = start_with(data);

    let (_, voices) = post(d.port, "voice:systemVoices", json!([]), Some(TOKEN)).await;
    assert_eq!(voices["kokoro"], true, "{voices}");
    assert_eq!(voices["voices"][0]["id"], "kokoro:af_heart");

    let script = "# Welcome\nThis guide sets up the app. It takes a minute.\n\n# Install\nDownload it and open it.";
    let params = json!({ "format": "wav", "voiceId": "kokoro:bf_emma", "speed": 1.1 });
    let (_, body) =
        post(d.port, "chat:narrate", json!([{ "sessionId": "s_k", "script": script, "params": params }]), Some(TOKEN))
            .await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, chat) = post(d.port, "session:get", json!(["s_k"]), Some(TOKEN)).await;
    let reply = &chat["messages"][1];
    assert_eq!(reply["spoken"]["engine"], "kokoro", "{reply}");
    assert_eq!(reply["spoken"]["voiceId"], "kokoro:bf_emma");
    assert_eq!(reply["spoken"]["parts"][0]["start"], 0.0);
    assert!(reply["spoken"]["parts"][1]["start"].as_f64().unwrap() > 1.0, "{}", reply["spoken"]);
    let src = reply["audio"][0]["src"].as_str().unwrap();
    assert!(src.starts_with("data:audio/wav;base64,") && src.len() > 50_000, "{}", src.len());
}

/// With an ffmpeg chosen in Settings (here the one `NEKKO_FFMPEG` names), an
/// MP3 asked for is an MP3. Skipped without it so CI needs no ffmpeg.
#[tokio::test]
async fn narrate_writes_mp3_through_the_chosen_ffmpeg() {
    let Some(ffmpeg) = std::env::var("NEKKO_FFMPEG").ok() else {
        eprintln!("skipped: NEKKO_FFMPEG is not set");
        return;
    };
    let root = tempfile::tempdir().unwrap();
    let data = root.path();
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let settings = json!({"engine": {"modelFolders": []}, "voice": {"ffmpegPath": ffmpeg}});
    std::fs::write(data.join("settings.json"), settings.to_string()).unwrap();
    let voice = json!({"id": "s_m", "chatType": "voice", "title": "New chat", "messages": []});
    std::fs::write(data.join("sessions/s_m.json"), voice.to_string()).unwrap();
    let d = start_with(data);

    let (_, packs) = post(d.port, "voice:packs", json!([]), Some(TOKEN)).await;
    assert_eq!(packs["ffmpeg"]["source"], "setting", "{packs}");

    let params = json!({ "format": "mp3" });
    let (_, body) = post(
        d.port,
        "chat:narrate",
        json!([{ "sessionId": "s_m", "script": "Hello there. This is a short test.", "params": params }]),
        Some(TOKEN),
    )
    .await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, chat) = post(d.port, "session:get", json!(["s_m"]), Some(TOKEN)).await;
    let reply = &chat["messages"][1];
    assert_eq!(reply["spoken"]["format"], "mp3", "{reply}");
    let src = reply["audio"][0]["src"].as_str().unwrap();
    assert!(src.starts_with("data:audio/mpeg;base64,"), "{}", &src[..40]);
}
