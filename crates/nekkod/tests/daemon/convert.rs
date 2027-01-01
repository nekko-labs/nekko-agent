//! Voice Convert: consent, making a voice, and `chat:convert`.
use crate::common::*;
use std::path::{Path, PathBuf};

fn data_with_chat(data: &Path, settings: serde_json::Value) {
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    std::fs::write(data.join("settings.json"), settings.to_string()).unwrap();
    let chat = json!({"id": "s_c", "chatType": "voice", "title": "New chat", "messages": []});
    std::fs::write(data.join("sessions/s_c.json"), chat.to_string()).unwrap();
}

/// Without the OpenVoice download the daemon refuses before it saves or extracts anything.
#[tokio::test(flavor = "multi_thread")]
async fn convert_and_make_a_voice_refuse_cleanly_without_the_download() {
    let root = tempfile::tempdir().unwrap();
    let data = root.path();
    data_with_chat(data, json!({"engine": {"modelFolders": []}}));
    let d = start_with(data);

    let (_, status) = post(d.port, "voice:convertVoices", json!([]), Some(TOKEN)).await;
    assert_eq!(status["openvoice"], false, "{status}");
    assert_eq!(status["voices"].as_array().map(Vec::len), Some(0));
    assert_eq!(status["consent"][0]["statement"], "This is my own voice.");

    // Consent is checked before anything else.
    let (_, body) =
        post(d.port, "voice:voiceMake", json!([{ "name": "Me", "clip": { "base64": "AAAA" } }]), Some(TOKEN)).await;
    assert!(body["error"].as_str().is_some_and(|e| e.contains("Confirm that this is your voice")), "{body}");
    let (_, body) = post(
        d.port,
        "voice:voiceMake",
        json!([{ "name": "Me", "clip": { "base64": "AAAA" }, "consent": { "basis": "own" } }]),
        Some(TOKEN),
    )
    .await;
    assert!(body["error"].as_str().is_some_and(|e| e.contains("not installed")), "{body}");
    assert!(!data.join("voice-library").exists());

    for bad in ["../x", "voice_/..", "kokoro:af_heart"] {
        let (_, body) = post(d.port, "voice:voiceDelete", json!([bad]), Some(TOKEN)).await;
        assert!(body["error"].is_string(), "{bad}: {body}");
    }
    let (_, body) =
        post(d.port, "chat:convert", json!([{ "sessionId": "s_c", "path": "/nope.wav", "params": {} }]), Some(TOKEN))
            .await;
    assert_eq!(body["error"], "Pick the voice to convert to first.");
    let params = json!({ "voiceId": "Samantha" });
    let (_, body) = post(
        d.port,
        "chat:convert",
        json!([{ "sessionId": "s_c", "path": "/nope.wav", "params": params }]),
        Some(TOKEN),
    )
    .await;
    assert!(body["error"].as_str().is_some_and(|e| e.contains("Kokoro voice or one you made")), "{body}");
    let params = json!({ "voiceId": "kokoro:af_heart" });
    let (_, body) = post(
        d.port,
        "chat:convert",
        json!([{ "sessionId": "s_c", "path": "/nope.wav", "params": params }]),
        Some(TOKEN),
    )
    .await;
    assert!(body["error"].as_str().is_some_and(|e| e.contains("not installed")), "{body}");
    let (_, chat) = post(d.port, "session:get", json!(["s_c"]), Some(TOKEN)).await;
    assert_eq!(chat["messages"].as_array().map(Vec::len), Some(0), "a refused request saves nothing");
}

fn run(program: &str, args: &[&str]) -> bool {
    std::process::Command::new(program).args(args).status().map(|s| s.success()).unwrap_or(false)
}

fn sha256_of(path: &Path) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(std::fs::read(path).unwrap()).iter().map(|b| format!("{b:02x}")).collect()
}

/// Convert end to end with the real OpenVoice runtime: `NEKKO_OPENVOICE_DIR` is the
/// installed pack folder (`<voice-packs>/openvoice`) and `NEKKO_FFMPEG` an ffmpeg. macOS
/// only (the clips come from `say`). Skipped otherwise: CI downloads nothing.
#[tokio::test(flavor = "multi_thread")]
async fn convert_changes_a_voice_with_the_real_openvoice_runtime() {
    let (Some(pack), Some(ffmpeg)) =
        (std::env::var_os("NEKKO_OPENVOICE_DIR").map(PathBuf::from), std::env::var("NEKKO_FFMPEG").ok())
    else {
        eprintln!("skipped: NEKKO_OPENVOICE_DIR and NEKKO_FFMPEG are not set");
        return;
    };
    if !cfg!(target_os = "macos") {
        eprintln!("skipped: the test clips come from macOS `say`");
        return;
    }
    let root = tempfile::tempdir().unwrap();
    let data = root.path();
    data_with_chat(data, json!({"engine": {"modelFolders": []}, "voice": {"ffmpegPath": ffmpeg}}));
    std::fs::create_dir_all(data.join("voice-packs")).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&pack, data.join("voice-packs/openvoice")).unwrap();

    // Two different voices say the same thing: the target's clip, and the recording to convert.
    let clips = tempfile::tempdir().unwrap();
    let text = "The quick brown fox jumps over the lazy dog. We are testing whether one voice can sound like another voice. Please speak clearly and keep a steady pace for the whole sentence, then pause and continue with a little more speech.";
    let p = |n: &str| clips.path().join(n).to_string_lossy().into_owned();
    assert!(run("say", &["-v", "Daniel", "-o", &p("target.m4a"), "--file-format=m4af", "--data-format=aac", text]));
    assert!(run(
        "say",
        &["-v", "Samantha", "-o", &p("talk.wav"), "--file-format=WAVE", "--data-format=LEI16@22050", text]
    ));
    let d = start_with(data);

    let (_, status) = post(d.port, "voice:convertVoices", json!([]), Some(TOKEN)).await;
    assert_eq!((status["openvoice"].as_bool(), status["ffmpeg"].as_bool()), (Some(true), Some(true)), "{status}");

    // Making a voice: consent first, then it is stored with the voice.
    let clip = json!({ "path": p("target.m4a") });
    let (_, refused) = post(d.port, "voice:voiceMake", json!([{ "name": "Daniel", "clip": clip }]), Some(TOKEN)).await;
    assert!(refused["error"].is_string(), "{refused}");
    assert!(!data.join("voice-library").exists(), "nothing was extracted without consent");
    let consent = json!({ "basis": "permission", "speaker": "A friend" });
    let (_, voice) =
        post(d.port, "voice:voiceMake", json!([{ "name": "Daniel", "clip": clip, "consent": consent }]), Some(TOKEN))
            .await;
    assert!(voice.get("error").is_none(), "{voice}");
    let id = voice["id"].as_str().unwrap().to_string();
    assert!(voice["speechSeconds"].as_f64().unwrap() > 5.0, "{voice}");
    let stored: serde_json::Value =
        serde_json::from_slice(&std::fs::read(data.join("voice-library").join(&id).join("voice.json")).unwrap())
            .unwrap();
    assert_eq!(stored["consent"]["basis"], "permission");
    assert_eq!(stored["consent"]["speaker"], "A friend");
    assert_eq!(stored["consent"]["clipSha256"], sha256_of(&clips.path().join("target.m4a")));
    assert!(stored["consent"]["statement"].as_str().unwrap().contains("permission"));
    assert!(stored["consent"]["at"].as_u64().unwrap() > 0 && stored["consent"]["confirmedBy"].is_string());
    let (_, listed) = post(d.port, "voice:convertVoices", json!([]), Some(TOKEN)).await;
    assert_eq!(listed["voices"][0]["id"], id.as_str());
    assert!(listed["voices"][0].get("clip").is_none(), "no file paths reach the app");

    // Convert a recording into it.
    let params = json!({ "voiceId": id, "format": "wav", "task": "convert" });
    let (_, body) = post(
        d.port,
        "chat:convert",
        json!([{ "sessionId": "s_c", "path": p("talk.wav"), "params": params }]),
        Some(TOKEN),
    )
    .await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, chat) = post(d.port, "session:get", json!(["s_c"]), Some(TOKEN)).await;
    let messages = chat["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 2, "{chat}");
    assert_eq!(messages[0]["content"], "Convert talk.wav to Daniel");
    let reply = &messages[1];
    assert!(reply.get("error").is_none(), "{reply}");
    assert_eq!(reply["spoken"]["convert"]["voice"], "Daniel");
    assert_eq!(reply["spoken"]["convert"]["source"], "talk.wav");
    assert_eq!(reply["spoken"]["engine"], "openvoice");
    let src = reply["audio"][0]["src"].as_str().unwrap();
    assert!(src.starts_with("data:audio/wav;base64,") && src.len() > 100_000, "{}", src.len());

    // A video keeps its picture and gets the new sound, saved beside the source.
    let video = p("clip.mp4");
    assert!(run(
        &ffmpeg,
        &[
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=blue:s=160x120:d=12:r=10",
            "-i",
            &p("talk.wav"),
            "-c:v",
            "mpeg4",
            "-c:a",
            "aac",
            "-shortest",
            &video
        ]
    ));
    let chat2 = json!({"id": "s_v", "chatType": "voice", "title": "New chat", "messages": []});
    std::fs::write(data.join("sessions/s_v.json"), chat2.to_string()).unwrap();
    let params = json!({ "voiceId": id, "format": "mp3", "task": "convert" });
    let (_, body) =
        post(d.port, "chat:convert", json!([{ "sessionId": "s_v", "path": video, "params": params }]), Some(TOKEN))
            .await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, chat) = post(d.port, "session:get", json!(["s_v"]), Some(TOKEN)).await;
    let reply = &chat["messages"][1];
    assert_eq!(reply["spoken"]["convert"]["kind"], "video", "{reply}");
    let out = reply["spoken"]["convert"]["path"].as_str().unwrap();
    assert!(out.ends_with("clip - Daniel.mp4") && Path::new(out).is_file(), "{out}");
    let probe = std::process::Command::new(&ffmpeg).args(["-hide_banner", "-i", out]).output().unwrap();
    let info = String::from_utf8_lossy(&probe.stderr);
    assert!(info.contains("Video: mpeg4") && info.contains("Audio: aac"), "{info}");

    // Rename and delete: the folder, clip, embedding and consent are gone.
    let (_, renamed) = post(d.port, "voice:voiceRename", json!([id, "Friend"]), Some(TOKEN)).await;
    assert_eq!(renamed["name"], "Friend", "{renamed}");
    let (_, body) = post(d.port, "voice:voiceDelete", json!([id]), Some(TOKEN)).await;
    assert!(body.get("error").is_none(), "{body}");
    assert!(!data.join("voice-library").join(&id).exists());
    let (_, listed) = post(d.port, "voice:convertVoices", json!([]), Some(TOKEN)).await;
    assert_eq!(listed["voices"].as_array().map(Vec::len), Some(0));
}
