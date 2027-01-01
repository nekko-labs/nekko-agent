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

/// The time ffmpeg reports for decoding one kind of stream of `file` to nowhere.
fn stream_seconds(ffmpeg: &str, file: &Path, only: &str) -> f64 {
    let o = std::process::Command::new(ffmpeg)
        .args(["-hide_banner", "-nostdin", "-i"])
        .arg(file)
        .args([only, "-f", "null", "-"])
        .output()
        .unwrap();
    let err = String::from_utf8_lossy(&o.stderr).into_owned();
    let t = err.rsplit("time=").next().unwrap().split_whitespace().next().unwrap().to_string();
    let p: Vec<f64> = t.split(':').map(|x| x.parse().unwrap()).collect();
    p[0] * 3600.0 + p[1] * 60.0 + p[2]
}

/// The words the timing model hears in a WAV, through the program the Transcribe pack ships.
fn heard_words(src: &Path, wav: &Path) -> Vec<String> {
    let bin = src.join("sherpa-onnx-v2.0.4-osx-arm64-shared/bin/sherpa-onnx-offline");
    let m = src.join("sherpa-onnx-nemo-ctc-en-conformer-small");
    let o = std::process::Command::new(bin)
        .arg(format!("--nemo-ctc-model={}", m.join("model.int8.onnx").display()))
        .arg(format!("--tokens={}", m.join("tokens.txt").display()))
        .arg(wav)
        .output()
        .unwrap();
    let text = format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr));
    let json = text.lines().find(|l| l.starts_with('{')).expect("the timing model printed no result");
    let v: Value = serde_json::from_str(json).unwrap();
    v["text"].as_str().unwrap().split_whitespace().map(str::to_string).collect()
}

/// "Remove ums and uhs" end to end with the real packs, on macOS (it records with `say`):
/// `NEKKO_FFMPEG` and `NEKKO_TRANSCRIBE_DIR` as for the Transcribe test.
#[cfg(target_os = "macos")]
#[tokio::test(flavor = "multi_thread")]
async fn edit_cuts_the_ums_and_uhs_from_a_recording_and_from_a_video() {
    let (Some(ffmpeg), Some(src)) =
        (std::env::var("NEKKO_FFMPEG").ok(), std::env::var_os("NEKKO_TRANSCRIBE_DIR").map(std::path::PathBuf::from))
    else {
        eprintln!("skipped: NEKKO_FFMPEG and NEKKO_TRANSCRIBE_DIR are not set");
        return;
    };
    let root = data_dir(json!({"engine": {"modelFolders": []}, "voice": {"ffmpegPath": ffmpeg}}));
    let pack = root.path().join("voice-packs/transcribe");
    for dir in ["runtime", "whisper", "segmentation", "timing"] {
        std::fs::create_dir_all(pack.join(dir)).unwrap();
    }
    let link = |from: &str, to: std::path::PathBuf| std::os::unix::fs::symlink(src.join(from), to).unwrap();
    link("sherpa-onnx-v2.0.4-osx-arm64-shared", pack.join("runtime/sherpa-onnx-v2.0.4-osx-arm64-shared"));
    link("sherpa-onnx-whisper-base", pack.join("whisper/sherpa-onnx-whisper-base"));
    link("sherpa-onnx-pyannote-segmentation-3-0", pack.join("segmentation/sherpa-onnx-pyannote-segmentation-3-0"));
    link("sherpa-onnx-nemo-ctc-en-conformer-small", pack.join("timing/sherpa-onnx-nemo-ctc-en-conformer-small"));
    link("silero_vad.onnx", pack.join("silero_vad.onnx"));
    link("wespeaker_en_voxceleb_CAM++.onnx", pack.join("speaker-embedding.onnx"));
    std::fs::write(pack.join("pack.json"), json!({"version": crate::transcribe::PACK_VERSION}).to_string()).unwrap();

    let media = tempfile::tempdir().unwrap();
    let aiff = media.path().join("said.aiff");
    let said = std::process::Command::new("say")
        .args(["-v", "Samantha", "-o"])
        .arg(&aiff)
        .arg("So, um, this is, uh, a test of the system. And, erm, we continue, hmm, to talk.")
        .status()
        .unwrap();
    assert!(said.success());
    let wav = media.path().join("said.wav");
    let made = std::process::Command::new(&ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-y", "-i"])
        .arg(&aiff)
        .args(["-ar", "22050", "-ac", "1"])
        .arg(&wav)
        .status()
        .unwrap();
    assert!(made.success());
    let before_words = heard_words(&src, &wav);
    let fillers =
        |w: &[String]| w.iter().filter(|x| ["um", "uh", "ah", "erm", "er", "hmm"].contains(&x.as_str())).count();
    assert!(fillers(&before_words) >= 2, "the recording has fillers to find: {before_words:?}");
    let d = start_with(root.path());

    let params =
        json!({ "removeFillers": true, "denoise": false, "shortenPauses": false, "loudness": "none", "format": "wav" });
    chat(root.path(), "s_f", &[&wav]);
    let (_, body) =
        post(d.port, "chat:editRecording", json!([{ "sessionId": "s_f", "path": wav, "params": params }]), Some(TOKEN))
            .await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, saved) = post(d.port, "session:get", json!(["s_f"]), Some(TOKEN)).await;
    let reply = &saved["messages"][1];
    assert!(reply.get("error").is_none(), "{reply}");
    let e = &reply["edited"];
    assert_eq!(e["steps"], json!(["fillers"]), "{e}");
    let cut = e["fillers"].as_u64().unwrap();
    assert!(cut >= 2, "{e}");
    let (b, a) = (e["beforeSeconds"].as_f64().unwrap(), e["afterSeconds"].as_f64().unwrap());
    assert!(a < b - 0.4 && a > b - 3.0, "shorter, not gutted: {e}");
    let out = media.path().join("said-edited.wav");
    std::fs::write(&out, decode_data(reply["audio"][0]["src"].as_str().unwrap())).unwrap();
    let after_words = heard_words(&src, &out);
    assert!(
        fillers(&after_words) < fillers(&before_words),
        "fewer fillers after: before {before_words:?}, after {after_words:?}"
    );
    assert!(
        after_words.len() + 2 >= before_words.len() - fillers(&before_words),
        "the real words stay: {after_words:?}"
    );
    eprintln!("before: {before_words:?}\nafter: {after_words:?}\n{b} s -> {a} s, {cut} cut");

    // A video: the picture loses the same time as the sound, so they stay together.
    let mp4 = media.path().join("clip.mp4");
    let made = std::process::Command::new(&ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=s=320x240:r=25", "-i"])
        .arg(&wav)
        .args(["-shortest", "-c:v", "mpeg4", "-c:a", "aac"])
        .arg(&mp4)
        .status()
        .unwrap();
    assert!(made.success());
    chat(root.path(), "s_v", &[&mp4]);
    let params = json!({ "removeFillers": true, "denoise": false, "shortenPauses": false, "loudness": "none" });
    let (_, body) =
        post(d.port, "chat:editRecording", json!([{ "sessionId": "s_v", "path": mp4, "params": params }]), Some(TOKEN))
            .await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, saved) = post(d.port, "session:get", json!(["s_v"]), Some(TOKEN)).await;
    let reply = &saved["messages"][1];
    assert!(reply.get("error").is_none(), "{reply}");
    let e = &reply["edited"];
    assert_eq!((e["video"].clone(), e["format"].clone()), (json!(true), json!("mp4")), "{e}");
    assert!(e["encoder"].is_string() && e["fillers"].as_u64().unwrap() >= 2, "{e}");
    let video = media.path().join("clip-edited.mp4");
    std::fs::write(&video, decode_data(reply["audio"][0]["src"].as_str().unwrap())).unwrap();
    let (pic, snd) = (stream_seconds(&ffmpeg, &video, "-an"), stream_seconds(&ffmpeg, &video, "-vn"));
    assert!((pic - snd).abs() < 0.12, "picture {pic} s and sound {snd} s stay together");
    assert!(snd < b - 0.4, "and are shorter than the {b} s original: {snd}");
}

fn decode_data(src: &str) -> Vec<u8> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.decode(src.rsplit(',').next().unwrap()).unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn removing_ums_without_the_speech_models_is_refused_before_anything_is_saved() {
    // Any program that is there stands in for ffmpeg: nothing runs it here.
    let program = if cfg!(windows) { r"C:\Windows\System32\where.exe" } else { "/bin/echo" };
    let root = data_dir(json!({"engine": {"modelFolders": []}, "voice": {"ffmpegPath": program}}));
    let file = root.path().join("take.wav");
    std::fs::write(&file, b"RIFF").unwrap();
    chat(root.path(), "s_m", &[&file]);
    let d = start_with(root.path());
    let (_, b) = post(
        d.port,
        "chat:editRecording",
        json!([{ "sessionId": "s_m", "path": file, "params": { "removeFillers": true } }]),
        Some(TOKEN),
    )
    .await;
    assert!(b["error"].as_str().is_some_and(|s| s.contains("Removing ums and uhs needs")), "{b}");
    let (_, saved) = post(d.port, "session:get", json!(["s_m"]), Some(TOKEN)).await;
    assert_eq!(saved["messages"].as_array().map(Vec::len), Some(0));
}

/// Shortening pauses on a video cuts picture and sound together (`NEKKO_FFMPEG`): a 10 s
/// clip with a 4 s pause comes back about 3 s shorter, and its picture and sound are as long as each other.
#[tokio::test(flavor = "multi_thread")]
async fn edit_shortens_the_pauses_of_a_video_without_the_picture_drifting_from_the_sound() {
    let Some(ffmpeg) = std::env::var("NEKKO_FFMPEG").ok() else {
        eprintln!("skipped: NEKKO_FFMPEG is not set");
        return;
    };
    let root = data_dir(json!({"engine": {"modelFolders": []}, "voice": {"ffmpegPath": ffmpeg}}));
    let media = tempfile::tempdir().unwrap();
    let wav = media.path().join("talk.wav");
    make_noisy_recording(&ffmpeg, &wav);
    let mp4 = media.path().join("talk.mp4");
    let made = std::process::Command::new(&ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=s=320x240:r=25", "-i"])
        .arg(&wav)
        .args(["-shortest", "-c:v", "mpeg4", "-c:a", "aac"])
        .arg(&mp4)
        .status()
        .unwrap();
    assert!(made.success());
    chat(root.path(), "s_p", &[&mp4]);
    let d = start_with(root.path());
    let params = json!({ "denoise": false, "shortenPauses": true, "maxPause": 1, "loudness": "none" });
    let (_, body) =
        post(d.port, "chat:editRecording", json!([{ "sessionId": "s_p", "path": mp4, "params": params }]), Some(TOKEN))
            .await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, saved) = post(d.port, "session:get", json!(["s_p"]), Some(TOKEN)).await;
    let reply = &saved["messages"][1];
    assert!(reply.get("error").is_none(), "{reply}");
    let e = &reply["edited"];
    assert_eq!(e["steps"], json!(["pauses"]), "{e}");
    assert!(e["encoder"].is_string(), "the picture was cut, so it was re-encoded: {e}");
    let video = media.path().join("talk-edited.mp4");
    std::fs::write(&video, decode_data(reply["audio"][0]["src"].as_str().unwrap())).unwrap();
    let (pic, snd) = (stream_seconds(&ffmpeg, &video, "-an"), stream_seconds(&ffmpeg, &video, "-vn"));
    eprintln!("picture {pic} s, sound {snd} s");
    assert!((pic - snd).abs() < 0.12, "picture {pic} s and sound {snd} s stay together");
    assert!(snd < 8.0 && snd > 5.5, "the 4 s pause is cut to about 1 s: {snd}");
}
