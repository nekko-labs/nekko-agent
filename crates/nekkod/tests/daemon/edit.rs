//! `chat:editRecording`: a voice chat's attached recording cleaned up with ffmpeg.
use crate::common::*;
use std::path::Path;

fn chat(data: &Path, id: &str, attached: &[&Path]) {
    let paths: Vec<String> = attached.iter().map(|p| p.to_string_lossy().into_owned()).collect();
    let s = json!({"id": id, "chatType": "voice", "title": "New chat", "messages": [], "attachedPaths": paths});
    std::fs::write(data.join(format!("sessions/{id}.json")), s.to_string()).unwrap();
}

fn data_dir(settings: Value) -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(root.path().join("sessions")).unwrap();
    std::fs::write(root.path().join("settings.json"), settings.to_string()).unwrap();
    root
}

#[tokio::test(flavor = "multi_thread")]
async fn edit_refuses_bad_requests_without_saving_anything() {
    let root = data_dir(json!({"engine": {"modelFolders": []}, "voice": {"ffmpegPath": "/nonexistent/ffmpeg"}}));
    let file = root.path().join("take.wav");
    std::fs::write(&file, b"RIFF").unwrap();
    chat(root.path(), "s_e", &[&file]);
    std::fs::write(
        root.path().join("sessions/s_t.json"),
        json!({"id": "s_t", "chatType": "multimodal", "title": "x", "messages": []}).to_string(),
    )
    .unwrap();
    let d = start_with(root.path());
    let ask = |id: &str, path: &str| json!([{ "sessionId": id, "path": path }]);

    let (_, b) = post(d.port, "chat:editRecording", json!([]), Some(TOKEN)).await;
    assert!(b["error"].as_str().is_some_and(|s| s.starts_with("Invalid edit request")), "{b}");
    let (_, b) = post(d.port, "chat:editRecording", ask("s_e", " "), Some(TOKEN)).await;
    assert_eq!(b["error"], "Attach a recording (audio or video) to edit.");
    let (_, b) = post(d.port, "chat:editRecording", ask("s_t", "/x.wav"), Some(TOKEN)).await;
    assert_eq!(b["error"], "Choose a voice chat before editing a recording.");
    let (_, b) = post(d.port, "chat:editRecording", ask("s_e", "/etc/hosts"), Some(TOKEN)).await;
    assert_eq!(b["error"], "Attach the recording to this chat first.");
    let (_, chat) = post(d.port, "session:get", json!(["s_e"]), Some(TOKEN)).await;
    assert_eq!(chat["messages"].as_array().map(Vec::len), Some(0), "a refused request saves nothing");
}

#[tokio::test(flavor = "multi_thread")]
async fn edit_says_where_to_get_ffmpeg_when_there_is_none() {
    // No setting and (on CI) nothing on the PATH is not assumed: an empty PATH-free
    // check is only meaningful when the engine finds none, so assert the wording on that branch.
    let root = data_dir(json!({"engine": {"modelFolders": []}}));
    let file = root.path().join("take.wav");
    std::fs::write(&file, b"RIFF").unwrap();
    chat(root.path(), "s_n", &[&file]);
    let d = start_with(root.path());
    let (_, packs) = post(d.port, "voice:packs", json!([]), Some(TOKEN)).await;
    let (_, b) = post(d.port, "chat:editRecording", json!([{ "sessionId": "s_n", "path": file }]), Some(TOKEN)).await;
    if packs["ffmpeg"].is_null() || packs["ffmpeg"]["source"].is_null() {
        assert!(b["error"].as_str().is_some_and(|s| s.contains("Settings > Voice downloads")), "{b}");
    }
}

fn make_noisy_recording(ffmpeg: &str, out: &Path) {
    let ok = std::process::Command::new(ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=f=300:d=3", "-f", "lavfi", "-i"])
        .args(["anullsrc=r=44100:cl=mono", "-f", "lavfi", "-i", "sine=f=300:d=3", "-f", "lavfi", "-i"])
        .args(["anoisesrc=d=10:a=0.004:r=44100", "-filter_complex"])
        .arg("[1:a]atrim=duration=4[s];[0:a][s][2:a]concat=n=3:v=0:a=1,volume=0.4[t];[t][3:a]amix=inputs=2:duration=first:normalize=0[o]")
        .args(["-map", "[o]", "-ar", "44100"])
        .arg(out)
        .status()
        .unwrap()
        .success();
    assert!(ok, "could not make the test recording");
}

/// With an ffmpeg chosen in Settings (here the one `NEKKO_FFMPEG` names), a quiet,
/// noisy recording with a long pause comes back shorter and at the loudness target.
#[tokio::test(flavor = "multi_thread")]
async fn edit_shortens_pauses_and_evens_out_loudness_through_the_chosen_ffmpeg() {
    let Some(ffmpeg) = std::env::var("NEKKO_FFMPEG").ok() else {
        eprintln!("skipped: NEKKO_FFMPEG is not set");
        return;
    };
    let root = data_dir(json!({"engine": {"modelFolders": []}, "voice": {"ffmpegPath": ffmpeg}}));
    let media = tempfile::tempdir().unwrap();
    let wav = media.path().join("episode-raw.wav");
    make_noisy_recording(&ffmpeg, &wav);
    chat(root.path(), "s_ok", &[&wav]);
    let d = start_with(root.path());

    let params = json!({ "format": "wav", "noiseStrength": "medium", "maxPause": 1, "loudness": "podcast" });
    let (_, body) = post(
        d.port,
        "chat:editRecording",
        json!([{ "sessionId": "s_ok", "path": wav, "params": params }]),
        Some(TOKEN),
    )
    .await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, saved) = post(d.port, "session:get", json!(["s_ok"]), Some(TOKEN)).await;
    let messages = saved["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 2, "{saved}");
    assert_eq!(messages[0]["content"], "Edit episode-raw.wav");
    let reply = &messages[1];
    assert!(reply.get("error").is_none(), "{reply}");
    let e = &reply["edited"];
    assert_eq!(e["format"], "wav");
    assert_eq!(e["steps"], json!(["denoise", "pauses", "loudness"]));
    // 10 s in; the 4 s pause is cut to about 1 s.
    assert!((e["beforeSeconds"].as_f64().unwrap() - 10.0).abs() < 0.2, "{e}");
    let after = e["afterSeconds"].as_f64().unwrap();
    assert!(after < 8.0 && after > 5.0, "shorter, not gutted: {e}");
    let (before_i, after_i) = (e["beforeLufs"].as_f64().unwrap(), e["afterLufs"].as_f64().unwrap());
    assert!(before_i < -20.0, "the take was quiet: {e}");
    assert!((after_i + 16.0).abs() < 1.5, "normalized to -16 LUFS: {e}");
    assert!(after_i > before_i + 8.0, "and louder: {e}");
    let src = reply["audio"][0]["src"].as_str().unwrap();
    assert!(src.starts_with("data:audio/wav;base64,") && src.len() > 10_000, "{}", src.len());
    assert_eq!(reply["audio"][0]["name"], "episode-raw (edited).wav");

    // A video keeps its picture and gets the cleaned sound.
    let mp4 = media.path().join("clip.mp4");
    let made = std::process::Command::new(&ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=d=3:s=160x120:r=10", "-i"])
        .arg(&wav)
        .args(["-t", "3", "-c:v", "mpeg4", "-c:a", "aac"])
        .arg(&mp4)
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    if made {
        chat(root.path(), "s_v", &[&mp4]);
        let (_, body) = post(
            d.port,
            "chat:editRecording",
            json!([{ "sessionId": "s_v", "path": mp4, "params": { "shortenPauses": false, "loudness": "video" } }]),
            Some(TOKEN),
        )
        .await;
        assert!(body.get("error").is_none(), "{body}");
        let (_, saved) = post(d.port, "session:get", json!(["s_v"]), Some(TOKEN)).await;
        let e = &saved["messages"][1]["edited"];
        assert_eq!(e["video"], true, "{saved}");
        assert_eq!(e["format"], "mp4");
        assert_eq!(e["targetLufs"], -14.0);
        assert!(saved["messages"][1]["audio"][0]["src"].as_str().unwrap().starts_with("data:video/mp4;base64,"));
    }

    // Cuts (the mechanism the filler words will use) drop the ranges asked for.
    chat(root.path(), "s_c", &[&wav]);
    let (_, body) = post(
        d.port,
        "chat:editRecording",
        json!([{ "sessionId": "s_c", "path": wav, "cuts": [[0.0, 2.0]],
                 "params": { "denoise": false, "shortenPauses": false, "loudness": "none", "format": "wav" } }]),
        Some(TOKEN),
    )
    .await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, saved) = post(d.port, "session:get", json!(["s_c"]), Some(TOKEN)).await;
    let e = &saved["messages"][1]["edited"];
    assert!((e["afterSeconds"].as_f64().unwrap() - 8.0).abs() < 0.2, "{e}");
}
