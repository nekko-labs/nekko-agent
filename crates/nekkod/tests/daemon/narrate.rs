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
    for (from, to) in [(crate::voice_e2e::sherpa_dir(), "runtime"), ("kokoro-int8-multi-lang-v1_0", "model")] {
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

/// Redo one part with another speed, switch it between versions, and the joined
/// recording follows. Uses the computer's own voice (macOS `say`, espeak-ng);
/// without one the narration says so and there is nothing to redo.
#[tokio::test(flavor = "multi_thread")]
async fn a_part_is_redone_and_switched_between_versions() {
    let root = tempfile::tempdir().unwrap();
    let data = root.path();
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    std::fs::write(data.join("settings.json"), json!({"engine": {"modelFolders": []}}).to_string()).unwrap();
    let voice = json!({"id": "s_redo", "chatType": "voice", "title": "New chat", "messages": []});
    std::fs::write(data.join("sessions/s_redo.json"), voice.to_string()).unwrap();
    let d = start_with(data);
    let script =
        "# Intro\nHello from Nekko, this is the first part.\n\n# Close\nBye for now, and thanks for listening.";
    let params = json!({ "format": "wav", "speed": 1.0, "pauseAtHeadings": true, "voiceId": null });
    let (_, body) = post(
        d.port,
        "chat:narrate",
        json!([{ "sessionId": "s_redo", "script": script, "params": params }]),
        Some(TOKEN),
    )
    .await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, chat) = post(d.port, "session:get", json!(["s_redo"]), Some(TOKEN)).await;
    let reply = chat["messages"][1].clone();
    let has_voice = reply["spoken"]["parts"][0]["versions"].is_array();
    if !has_voice {
        assert!(reply["content"].as_str().is_some_and(|c| c.contains("no system voice")), "{reply}");
        return;
    }
    let id = reply["id"].as_str().unwrap().to_string();
    assert_eq!(reply["spoken"]["parts"][0]["version"], 1);
    let first_audio = reply["audio"][0]["src"].as_str().unwrap().len();
    let start_two = reply["spoken"]["parts"][1]["start"].as_f64().unwrap();
    assert!(start_two > 0.5, "system voices now report part starts: {start_two}");

    // A slower, reworded part 1 makes the recording longer and moves nothing before it.
    let (_, redone) = post(d.port, "chat:narrateRedo",
        json!([{ "sessionId": "s_redo", "messageId": id, "part": 0, "speed": 0.6, "text": "Hello from Nekko, this is the first part, read slowly." }]), Some(TOKEN)).await;
    assert!(redone.get("error").is_none(), "{redone}");
    assert_eq!(redone["spoken"]["parts"][0]["version"], 2);
    assert_eq!(redone["spoken"]["parts"][0]["versions"].as_array().map(Vec::len), Some(2));
    assert_eq!(redone["spoken"]["parts"][0]["text"], "Hello from Nekko, this is the first part, read slowly.");
    assert_eq!(redone["spoken"]["parts"][1]["versions"].as_array().map(Vec::len), Some(1), "other parts are untouched");
    assert!(redone["spoken"]["parts"][1]["start"].as_f64().unwrap() > start_two, "{redone}");
    assert!(redone["audio"][0]["src"].as_str().unwrap().len() > first_audio);

    // Saved in the chat, and switching back restores the first recording's length.
    let (_, chat) = post(d.port, "session:get", json!(["s_redo"]), Some(TOKEN)).await;
    assert_eq!(chat["messages"][1]["spoken"]["parts"][0]["version"], 2);
    let (_, back) = post(
        d.port,
        "chat:narrateVersion",
        json!([{ "sessionId": "s_redo", "messageId": id, "part": 0, "version": 1 }]),
        Some(TOKEN),
    )
    .await;
    assert!(back.get("error").is_none(), "{back}");
    assert_eq!(back["spoken"]["parts"][0]["version"], 1);
    assert_eq!(back["spoken"]["parts"][1]["start"].as_f64(), Some(start_two));
    assert_eq!(back["audio"][0]["src"].as_str().unwrap().len(), first_audio);
    let (_, gone) = post(
        d.port,
        "chat:narrateVersion",
        json!([{ "sessionId": "s_redo", "messageId": id, "part": 0, "version": 9 }]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(gone["error"], "That version is no longer kept.");
    let (_, bad) =
        post(d.port, "chat:narrateRedo", json!([{ "sessionId": "s_redo", "messageId": id, "part": 7 }]), Some(TOKEN))
            .await;
    assert_eq!(bad["error"], "That part is not in this reply.");

    // Redo all: every part gains a version at the new speed, keeping its words.
    let (_, all) = post(
        d.port,
        "chat:narrateRedoAll",
        json!([{ "sessionId": "s_redo", "messageId": id, "speed": 1.25 }]),
        Some(TOKEN),
    )
    .await;
    assert!(all.get("error").is_none(), "{all}");
    assert_eq!(all["spoken"]["parts"][0]["versions"].as_array().map(Vec::len), Some(3), "{all}");
    assert_eq!(all["spoken"]["parts"][1]["versions"].as_array().map(Vec::len), Some(2));
    assert_eq!(
        all["spoken"]["parts"][1]["speed"].as_f64().or(all["spoken"]["parts"][1]["versions"][1]["speed"].as_f64()),
        Some(1.25)
    );
    assert_eq!(all["spoken"]["parts"][1]["text"], "Close. Bye for now, and thanks for listening.");
}

/// A Kokoro redo with another voice, when `NEKKO_KOKORO_DIR` holds the runtime and model.
#[tokio::test(flavor = "multi_thread")]
async fn a_kokoro_part_is_redone_in_another_voice() {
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
    for (from, to) in [(crate::voice_e2e::sherpa_dir(), "runtime"), ("kokoro-int8-multi-lang-v1_0", "model")] {
        #[cfg(unix)]
        std::os::unix::fs::symlink(src.join(from), pack.join(to).join(from)).unwrap();
    }
    std::fs::write(
        pack.join("pack.json"),
        json!({"version": "sherpa-onnx v2.0.4 + kokoro-int8-multi-lang-v1_0"}).to_string(),
    )
    .unwrap();
    std::fs::write(
        data.join("sessions/s_kr.json"),
        json!({"id": "s_kr", "chatType": "voice", "title": "New chat", "messages": []}).to_string(),
    )
    .unwrap();
    let d = start_with(data);
    let script = "# Welcome\nThis guide sets up the app. It takes a minute.\n\n# Install\nDownload it and open it.";
    let params = json!({ "format": "wav", "voiceId": "kokoro:af_heart" });
    let (_, body) =
        post(d.port, "chat:narrate", json!([{ "sessionId": "s_kr", "script": script, "params": params }]), Some(TOKEN))
            .await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, chat) = post(d.port, "session:get", json!(["s_kr"]), Some(TOKEN)).await;
    let id = chat["messages"][1]["id"].as_str().unwrap().to_string();
    let (_, redone) = post(
        d.port,
        "chat:narrateRedo",
        json!([{ "sessionId": "s_kr", "messageId": id, "part": 1, "voiceId": "kokoro:bf_emma", "speed": 0.9 }]),
        Some(TOKEN),
    )
    .await;
    assert!(redone.get("error").is_none(), "{redone}");
    let v = &redone["spoken"]["parts"][1];
    assert_eq!((v["version"].clone(), v["versions"][1]["voiceId"].clone()), (json!(2), json!("kokoro:bf_emma")));
    assert_eq!(redone["spoken"]["parts"][0]["versions"].as_array().map(Vec::len), Some(1));
    assert_eq!(redone["spoken"]["parts"][0]["start"], 0.0);
}

/// Parts kept as M4A are read back through macOS's own converter when redone.
#[cfg(target_os = "macos")]
#[tokio::test(flavor = "multi_thread")]
async fn m4a_parts_are_decoded_to_join_again() {
    let root = tempfile::tempdir().unwrap();
    let data = root.path();
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    std::fs::write(data.join("settings.json"), json!({"engine": {"modelFolders": []}}).to_string()).unwrap();
    std::fs::write(
        data.join("sessions/s_m4.json"),
        json!({"id": "s_m4", "chatType": "voice", "title": "New chat", "messages": []}).to_string(),
    )
    .unwrap();
    let d = start_with(data);
    let script = "# One\nThe first part is here.\n\n# Two\nThe second part is here.";
    let (_, body) = post(
        d.port,
        "chat:narrate",
        json!([{ "sessionId": "s_m4", "script": script, "params": { "format": "m4a" } }]),
        Some(TOKEN),
    )
    .await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, chat) = post(d.port, "session:get", json!(["s_m4"]), Some(TOKEN)).await;
    let id = chat["messages"][1]["id"].as_str().unwrap().to_string();
    assert!(
        chat["messages"][1]["spoken"]["parts"][0]["versions"][0]["src"]
            .as_str()
            .unwrap()
            .starts_with("data:audio/mp4;base64,")
    );
    let (_, redone) = post(
        d.port,
        "chat:narrateRedo",
        json!([{ "sessionId": "s_m4", "messageId": id, "part": 1, "speed": 1.4 }]),
        Some(TOKEN),
    )
    .await;
    assert!(redone.get("error").is_none(), "{redone}");
    assert_eq!(redone["spoken"]["parts"][1]["version"], 2);
    assert!(redone["audio"][0]["src"].as_str().unwrap().starts_with("data:audio/mp4;base64,"));
}

/// A language picked for Narrate uses the computer's voice for it (Kokoro is English only), and a Kokoro voice for another
/// language is refused before anything is saved. macOS only: `say` has voices for Japanese and Spanish.
#[cfg(target_os = "macos")]
#[tokio::test(flavor = "multi_thread")]
async fn narrate_reads_a_picked_language_in_the_computers_voice_for_it() {
    let root = tempfile::tempdir().unwrap();
    let data = root.path();
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    std::fs::write(data.join("settings.json"), json!({"engine": {"modelFolders": []}}).to_string()).unwrap();
    let voice = json!({"id": "s_lang", "chatType": "voice", "title": "New chat", "messages": []});
    std::fs::write(data.join("sessions/s_lang.json"), voice.to_string()).unwrap();
    let d = start_with(data);

    let ask = |script: &str, params: Value| json!([{ "sessionId": "s_lang", "script": script, "params": params }]);
    let (_, body) = post(
        d.port,
        "chat:narrate",
        ask("Hello.", json!({ "voiceLanguage": "ja", "voiceId": "kokoro:af_heart" })),
        Some(TOKEN),
    )
    .await;
    assert!(body["error"].as_str().is_some_and(|e| e.contains("English only") && e.contains("Japanese")), "{body}");
    let (_, chat) = post(d.port, "session:get", json!(["s_lang"]), Some(TOKEN)).await;
    assert_eq!(chat["messages"].as_array().map(Vec::len), Some(0), "a refused request saves nothing");

    for (script, params, language) in [
        ("こんにちは。今日はいい天気ですね。", json!({ "voiceLanguage": "ja", "format": "wav" }), "ja"),
        // With the language left on "From the text", a plainly Japanese text still gets a Japanese voice.
        ("今日はいい天気ですね。", json!({ "format": "wav" }), "ja"),
        ("Hola, ¿cómo estás hoy?", json!({ "voiceLanguage": "es", "format": "wav" }), "es"),
    ] {
        let (_, body) = post(d.port, "chat:narrate", ask(script, params), Some(TOKEN)).await;
        assert!(body.get("error").is_none(), "{body}");
        let (_, chat) = post(d.port, "session:get", json!(["s_lang"]), Some(TOKEN)).await;
        let reply = chat["messages"].as_array().unwrap().last().unwrap().clone();
        let name = reply["spoken"]["voiceId"].as_str().unwrap_or_default().to_string();
        let listing = std::process::Command::new("say").args(["-v", "?"]).output().unwrap();
        let listing = String::from_utf8_lossy(&listing.stdout).into_owned();
        let locale = listing
            .lines()
            .find(|l| l.starts_with(&name))
            .and_then(|l| l.split('#').next())
            .and_then(|h| h.split_whitespace().last())
            .unwrap_or_default()
            .to_string();
        assert!(locale.starts_with(language), "{language}: spoke with {name} ({locale}): {reply}");
        assert!(reply["audio"][0]["src"].as_str().is_some_and(|s| s.len() > 1000), "{reply}");
    }
}
