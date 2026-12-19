//! `chat:voiceOver`: a spoken script put on an attached video with ffmpeg.
use crate::common::*;
use std::path::{Path, PathBuf};

fn data_dir(settings: Value) -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(root.path().join("sessions")).unwrap();
    std::fs::write(root.path().join("settings.json"), settings.to_string()).unwrap();
    root
}

fn chat(data: &Path, id: &str, kind: &str, attached: &[&Path]) {
    let paths: Vec<String> = attached.iter().map(|p| p.to_string_lossy().into_owned()).collect();
    let s = json!({"id": id, "chatType": kind, "title": "New chat", "messages": [], "attachedPaths": paths});
    std::fs::write(data.join(format!("sessions/{id}.json")), s.to_string()).unwrap();
}

fn decode(s: &str) -> Vec<u8> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.decode(s.rsplit(',').next().unwrap()).unwrap()
}

fn probe(ffmpeg: &str, file: &Path) -> String {
    let o = std::process::Command::new(ffmpeg).args(["-hide_banner", "-i"]).arg(file).output().unwrap();
    String::from_utf8_lossy(&o.stderr).into_owned()
}

fn duration(listing: &str) -> f64 {
    let clock = listing.lines().find_map(|l| l.trim().strip_prefix("Duration: ")).unwrap().split(',').next().unwrap();
    let p: Vec<f64> = clock.split(':').map(|x| x.parse().unwrap()).collect();
    p[0] * 3600.0 + p[1] * 60.0 + p[2]
}

/// A short video with a tone for sound; `codec` is the picture's.
pub fn make_video(ffmpeg: &str, out: &Path, secs: u32, codec: &str, with_audio: bool) {
    let mut cmd = std::process::Command::new(ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i"]);
    cmd.arg(format!("testsrc=d={secs}:s=160x120:r=10"));
    if with_audio {
        cmd.args(["-f", "lavfi", "-i"]).arg(format!("sine=f=220:d={secs}"));
    }
    cmd.args(["-c:v", codec]);
    if with_audio {
        cmd.args(["-c:a", "aac"]);
    }
    assert!(cmd.arg(out).status().unwrap().success(), "could not make the test video");
}

#[tokio::test(flavor = "multi_thread")]
async fn voice_over_refuses_bad_requests_without_saving_anything() {
    let root = data_dir(json!({"engine": {"modelFolders": []}, "voice": {"ffmpegPath": "/nonexistent/ffmpeg"}}));
    let file = root.path().join("clip.mp4");
    std::fs::write(&file, b"x").unwrap();
    chat(root.path(), "s_v", "voice", &[&file]);
    chat(root.path(), "s_t", "multimodal", &[&file]);
    let d = start_with(root.path());
    let ask = |id: &str, path: &str| json!([{ "sessionId": id, "path": path, "prompt": "Hello" }]);

    let (_, b) = post(d.port, "chat:voiceOver", json!([]), Some(TOKEN)).await;
    assert!(b["error"].as_str().is_some_and(|s| s.starts_with("Invalid voice over request")), "{b}");
    let (_, b) = post(d.port, "chat:voiceOver", ask("s_v", " "), Some(TOKEN)).await;
    assert_eq!(b["error"], "Attach a video (or a recording) to put a voice over.");
    let (_, b) = post(d.port, "chat:voiceOver", ask("s_t", file.to_str().unwrap()), Some(TOKEN)).await;
    assert_eq!(b["error"], "Choose a voice chat before making a voice over.");
    let (_, b) = post(d.port, "chat:voiceOver", ask("s_v", "/etc/hosts"), Some(TOKEN)).await;
    assert_eq!(b["error"], "Attach the video to this chat first.");
    let (_, chat) = post(d.port, "session:get", json!(["s_v"]), Some(TOKEN)).await;
    assert_eq!(chat["messages"].as_array().map(Vec::len), Some(0), "a refused request saves nothing");
}

#[cfg(unix)]
pub fn install_packs(data: &Path, src: &Path, with_transcribe: bool) {
    let link = |from: PathBuf, to: PathBuf| {
        std::fs::create_dir_all(to.parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(from, to).unwrap();
    };
    let k = data.join("voice-packs/kokoro");
    link(src.join(crate::voice_e2e::sherpa_dir()), k.join("runtime").join(crate::voice_e2e::sherpa_dir()));
    link(src.join("kokoro-int8-multi-lang-v1_0"), k.join("model/kokoro-int8-multi-lang-v1_0"));
    std::fs::write(
        k.join("pack.json"),
        json!({"version": "sherpa-onnx v2.0.4 + kokoro-int8-multi-lang-v1_0"}).to_string(),
    )
    .unwrap();
    if with_transcribe {
        let t = data.join("voice-packs/transcribe");
        link(src.join(crate::voice_e2e::sherpa_dir()), t.join("runtime").join(crate::voice_e2e::sherpa_dir()));
        link(src.join("sherpa-onnx-whisper-base"), t.join("whisper/sherpa-onnx-whisper-base"));
        link(
            src.join("sherpa-onnx-pyannote-segmentation-3-0"),
            t.join("segmentation/sherpa-onnx-pyannote-segmentation-3-0"),
        );
        link(src.join("silero_vad.onnx"), t.join("silero_vad.onnx"));
        link(src.join("wespeaker_en_voxceleb_CAM++.onnx"), t.join("speaker-embedding.onnx"));
        std::fs::write(t.join("pack.json"), json!({"version": crate::transcribe::PACK_VERSION}).to_string()).unwrap();
    }
}

/// Voice over end to end with the real ffmpeg (`NEKKO_FFMPEG`), Kokoro and Transcribe
/// (`NEKKO_VOICEOVER_DIR`: a folder with the unpacked sherpa-onnx runtime, the Kokoro model and
/// the Transcribe models, as for the Narrate and Transcribe tests).
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn voice_over_speaks_a_script_on_a_video_then_reads_it_back_for_the_no_script_path() {
    let (Some(ffmpeg), Some(src)) =
        (std::env::var("NEKKO_FFMPEG").ok(), std::env::var_os("NEKKO_VOICEOVER_DIR").map(PathBuf::from))
    else {
        eprintln!("skipped: NEKKO_FFMPEG and NEKKO_VOICEOVER_DIR are not set");
        return;
    };
    let root = data_dir(json!({"engine": {"modelFolders": []}, "voice": {"ffmpegPath": ffmpeg}}));
    install_packs(root.path(), &src, true);
    let media = tempfile::tempdir().unwrap();
    let video = media.path().join("demo.mp4");
    make_video(&ffmpeg, &video, 20, "mpeg4", true);
    chat(root.path(), "s_a", "voice", &[&video]);
    let d = start_with(root.path());

    let script = "Welcome to the Models page. Everything that can answer, draw or speak lives here. Pick one and it is ready in the composer.";
    let params = json!({ "script": "mine", "originalSound": "lower", "subtitles": true, "voiceId": "kokoro:af_heart" });
    let (_, body) = post(
        d.port,
        "chat:voiceOver",
        json!([{ "sessionId": "s_a", "path": video, "prompt": script, "params": params }]),
        Some(TOKEN),
    )
    .await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, saved) = post(d.port, "session:get", json!(["s_a"]), Some(TOKEN)).await;
    let reply = &saved["messages"][1];
    assert!(reply.get("error").is_none(), "{reply}");
    let v = &reply["voiceOver"];
    assert_eq!(
        (v["engine"].as_str(), v["timing"].as_str(), v["format"].as_str()),
        (Some("kokoro"), Some("continuous"), Some("mp4"))
    );
    assert_eq!(v["original"], "lower");
    assert_eq!(v["didNotFit"], json!([]), "{v}");
    assert!((v["afterLufs"].as_f64().unwrap() + 14.0).abs() < 1.5, "normalized to -14 LUFS: {v}");
    let out = media.path().join("out.mp4");
    std::fs::write(&out, decode(reply["audio"][0]["src"].as_str().unwrap())).unwrap();
    let listing = probe(&ffmpeg, &out);
    assert!(listing.contains("Video: mpeg4"), "the picture is copied, not re-encoded: {listing}");
    assert!(listing.contains("Audio: aac") && listing.contains("Subtitle: mov_text"), "{listing}");
    assert!((duration(&listing) - 20.0).abs() < 0.5, "{listing}");
    let srt = String::from_utf8(decode(v["files"][0]["src"].as_str().unwrap())).unwrap();
    assert!(srt.starts_with("1\n00:00:00,") && srt.contains("Models page"), "{srt}");

    // The voice is in the mix: the output is not the lowered tone alone.
    let loud = std::process::Command::new(&ffmpeg)
        .args(["-hide_banner", "-nostats", "-i"])
        .arg(&out)
        .args(["-af", "silencedetect=n=-45dB:d=0.3", "-vn", "-f", "null", "-"])
        .output()
        .unwrap();
    assert!(!String::from_utf8_lossy(&loud.stderr).contains("silence_start: 0"), "starts with speech");

    // No script: the speech in the result (Kokoro's own) is transcribed and read again, each line at its own start.
    chat(root.path(), "s_b", "voice", &[&out]);
    let params = json!({ "script": "mine", "originalSound": "mute", "subtitles": true, "voiceId": "kokoro:bf_emma", "transcribeLanguage": "en" });
    let (_, body) =
        post(d.port, "chat:voiceOver", json!([{ "sessionId": "s_b", "path": out, "params": params }]), Some(TOKEN))
            .await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, saved) = post(d.port, "session:get", json!(["s_b"]), Some(TOKEN)).await;
    assert_eq!(saved["messages"][0]["content"], "Voice over out.mp4");
    let reply = &saved["messages"][1];
    assert!(reply.get("error").is_none(), "{reply}");
    let v = &reply["voiceOver"];
    assert_eq!(
        (v["from"].as_str(), v["timing"].as_str(), v["original"].as_str()),
        (Some("speech"), Some("matched"), Some("mute"))
    );
    let lines = v["lines"].as_array().unwrap();
    assert!(!lines.is_empty(), "{v}");
    let text = lines.iter().map(|l| l["text"].as_str().unwrap()).collect::<Vec<_>>().join(" ").to_lowercase();
    assert!(text.contains("models") && text.contains("composer"), "{text}");
    assert!(lines.iter().all(|l| l["tempo"].as_f64().unwrap() >= 0.85 && l["tempo"].as_f64().unwrap() <= 1.25), "{v}");
    assert!(lines[0]["start"].as_f64().unwrap() < 3.0, "the first line starts where the speech did: {v}");
}

/// A picture the container cannot hold is re-encoded with an H.264 encoder; an audio file gets a recording back.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn voice_over_reencodes_an_odd_picture_and_voices_a_recording_with_the_computers_voice_or_kokoro() {
    let (Some(ffmpeg), Some(src)) =
        (std::env::var("NEKKO_FFMPEG").ok(), std::env::var_os("NEKKO_VOICEOVER_DIR").map(PathBuf::from))
    else {
        eprintln!("skipped: NEKKO_FFMPEG and NEKKO_VOICEOVER_DIR are not set");
        return;
    };
    let root = data_dir(json!({"engine": {"modelFolders": []}, "voice": {"ffmpegPath": ffmpeg}}));
    install_packs(root.path(), &src, false);
    let media = tempfile::tempdir().unwrap();
    // A silent MP4 whose picture is MJPEG, which an MP4 here does not take as is.
    let odd = media.path().join("odd.mp4");
    make_video(&ffmpeg, &odd, 6, "mjpeg", false);
    let tone = media.path().join("tone.wav");
    assert!(
        std::process::Command::new(&ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=f=330:d=6"])
            .arg(&tone)
            .status()
            .unwrap()
            .success()
    );
    chat(root.path(), "s_o", "voice", &[&odd]);
    chat(root.path(), "s_r", "voice", &[&tone]);
    let d = start_with(root.path());
    let params = json!({ "script": "mine", "originalSound": "keep", "subtitles": false, "voiceId": "kokoro:am_michael", "format": "wav" });
    let (_, body) = post(
        d.port,
        "chat:voiceOver",
        json!([{ "sessionId": "s_o", "path": odd, "prompt": "A short line.", "params": params }]),
        Some(TOKEN),
    )
    .await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, saved) = post(d.port, "session:get", json!(["s_o"]), Some(TOKEN)).await;
    let reply = &saved["messages"][1];
    assert!(reply.get("error").is_none(), "{reply}");
    if cfg!(target_os = "macos") {
        assert_eq!(reply["voiceOver"]["encoder"], "h264_videotoolbox", "{reply}");
    }
    let out = media.path().join("odd-out.mp4");
    std::fs::write(&out, decode(reply["audio"][0]["src"].as_str().unwrap())).unwrap();
    let listing = probe(&ffmpeg, &out);
    assert!(listing.contains("Video: h264") && !listing.contains("Subtitle:"), "{listing}");

    let (_, body) = post(
        d.port,
        "chat:voiceOver",
        json!([{ "sessionId": "s_r", "path": tone, "prompt": "Over a tone.", "params": params }]),
        Some(TOKEN),
    )
    .await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, saved) = post(d.port, "session:get", json!(["s_r"]), Some(TOKEN)).await;
    let reply = &saved["messages"][1];
    assert_eq!(reply["voiceOver"]["video"], false, "{reply}");
    assert!(reply["audio"][0]["src"].as_str().unwrap().starts_with("data:audio/wav;base64,"), "{reply}");
}

/// With no voice pack, the computer's own voice (macOS `say`) says the lines.
#[cfg(target_os = "macos")]
#[tokio::test(flavor = "multi_thread")]
async fn voice_over_uses_the_computers_own_voice_when_there_is_no_pack() {
    let Some(ffmpeg) = std::env::var("NEKKO_FFMPEG").ok() else {
        eprintln!("skipped: NEKKO_FFMPEG is not set");
        return;
    };
    let root = data_dir(json!({"engine": {"modelFolders": []}, "voice": {"ffmpegPath": ffmpeg}}));
    let media = tempfile::tempdir().unwrap();
    let video = media.path().join("mute.mov");
    make_video(&ffmpeg, &video, 8, "mpeg4", false);
    chat(root.path(), "s_s", "voice", &[&video]);
    let d = start_with(root.path());
    let params = json!({ "script": "mine", "originalSound": "lower", "subtitles": true });
    let (_, body) = post(
        d.port,
        "chat:voiceOver",
        json!([{ "sessionId": "s_s", "path": video, "prompt": "This clip has no sound of its own. Now it has a voice.", "params": params }]),
        Some(TOKEN),
    )
    .await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, saved) = post(d.port, "session:get", json!(["s_s"]), Some(TOKEN)).await;
    let reply = &saved["messages"][1];
    assert!(reply.get("error").is_none(), "{reply}");
    assert_eq!(
        (reply["voiceOver"]["engine"].as_str(), reply["voiceOver"]["format"].as_str()),
        (Some("system"), Some("mov"))
    );
    let out = media.path().join("o.mov");
    std::fs::write(&out, decode(reply["audio"][0]["src"].as_str().unwrap())).unwrap();
    let listing = probe(&ffmpeg, &out);
    assert!(listing.contains("Audio: aac") && listing.contains("Subtitle: mov_text"), "{listing}");
}

/// A voice over's lines can be redone one at a time and all at once, with versions, against the same video.
async fn redo_flow(d: &Daemon, root: &Path, ffmpeg: &str, voice: Option<&str>, other: Option<&str>) {
    let media = tempfile::tempdir().unwrap();
    let video = media.path().join("demo.mp4");
    make_video(ffmpeg, &video, 20, "mpeg4", true);
    chat(root, "s_redo", "voice", &[&video]);
    let mut params = json!({ "script": "mine", "originalSound": "lower", "subtitles": true });
    if let Some(v) = voice {
        params["voiceId"] = json!(v);
    }
    let script = "Welcome to the Models page, where every model this computer can run is listed with its size and what it is good at. \
        Everything that can answer, draw or speak lives here, and each card says whether it is ready or still has to be downloaded. \
        Pick one and it is ready in the composer, so you can start your next chat with it straight away.";
    let (_, body) = post(
        d.port,
        "chat:voiceOver",
        json!([{ "sessionId": "s_redo", "path": video, "prompt": script, "params": params }]),
        Some(TOKEN),
    )
    .await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, saved) = post(d.port, "session:get", json!(["s_redo"]), Some(TOKEN)).await;
    let reply = &saved["messages"][1];
    let id = reply["id"].as_str().unwrap().to_string();
    let lines = reply["voiceOver"]["lines"].as_array().unwrap().clone();
    assert!(lines.len() >= 2, "{reply}");
    assert!(lines.iter().all(|l| l["versions"].as_array().is_some_and(|v| v.len() == 1)), "takes are kept: {reply}");
    assert_eq!(reply["voiceOver"]["sourcePath"], json!(video.to_string_lossy()));
    let first_take = lines[0]["versions"][0]["src"].clone();
    let first_end = lines[0]["end"].as_f64().unwrap();

    // Redo line 2 with new words, the other voice and a different speed.
    let mut ask = json!({ "sessionId": "s_redo", "messageId": id, "line": 1, "text": "Everything here can answer, draw or speak.", "speed": 0.9 });
    if let Some(o) = other {
        ask["voiceId"] = json!(o);
    }
    let (_, msg) = post(d.port, "chat:voiceOverRedo", json!([ask]), Some(TOKEN)).await;
    assert!(msg.get("error").is_none(), "{msg}");
    let v = &msg["voiceOver"];
    assert_eq!(v["lines"][1]["versions"].as_array().unwrap().len(), 2, "{msg}");
    assert_eq!(v["lines"][1]["version"], 2);
    assert_eq!(v["lines"][1]["text"], "Everything here can answer, draw or speak.");
    assert_eq!(v["lines"][0]["versions"][0]["src"], first_take, "the other lines' takes are untouched");
    assert_eq!(v["lines"][0]["versions"].as_array().unwrap().len(), 1);
    assert!(v["lines"][0]["end"].as_f64().unwrap() - first_end < 0.05, "line one did not move: {v}");
    let srt = String::from_utf8(decode(v["files"][0]["src"].as_str().unwrap())).unwrap();
    assert!(srt.contains("draw or speak"), "{srt}");
    let out = media.path().join("redo.mp4");
    std::fs::write(&out, decode(msg["audio"][0]["src"].as_str().unwrap())).unwrap();
    let listing = probe(ffmpeg, &out);
    assert!(listing.contains("Video: mpeg4") && listing.contains("Audio: aac"), "{listing}");
    assert!((duration(&listing) - 20.0).abs() < 0.5, "{listing}");
    // It is saved in the chat.
    let (_, saved) = post(d.port, "session:get", json!(["s_redo"]), Some(TOKEN)).await;
    assert_eq!(saved["messages"][1]["voiceOver"]["lines"][1]["version"], 2);

    // Switch back to version 1: the first words return.
    let back = json!([{ "sessionId": "s_redo", "messageId": id, "line": 1, "version": 1 }]);
    let (_, msg) = post(d.port, "chat:voiceOverVersion", back, Some(TOKEN)).await;
    assert!(msg.get("error").is_none(), "{msg}");
    assert_eq!(msg["voiceOver"]["lines"][1]["text"], lines[1]["text"]);
    assert_eq!(msg["voiceOver"]["lines"][1]["versions"].as_array().unwrap().len(), 2, "both versions are kept");

    // Redo all at a new speed: every line gains a version.
    let all = json!([{ "sessionId": "s_redo", "messageId": id, "speed": 1.1 }]);
    let (_, msg) = post(d.port, "chat:voiceOverRedoAll", all, Some(TOKEN)).await;
    assert!(msg.get("error").is_none(), "{msg}");
    let l = msg["voiceOver"]["lines"].as_array().unwrap();
    assert_eq!(l[0]["versions"].as_array().unwrap().len(), 2, "{msg}");
    assert_eq!(l[1]["versions"].as_array().unwrap().len(), 3);
    assert_eq!(msg["voiceOver"]["speed"], 1.1);
    assert!(l.iter().all(|x| x["version"].as_u64().unwrap() >= 2));

    // Bad requests change nothing.
    let (_, b) = post(
        d.port,
        "chat:voiceOverRedo",
        json!([{ "sessionId": "s_redo", "messageId": id, "line": 99 }]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(b["error"], "That line is not in this voice over.");
    let (_, b) = post(
        d.port,
        "chat:voiceOverVersion",
        json!([{ "sessionId": "s_redo", "messageId": id, "line": 0, "version": 9 }]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(b["error"], "That version is no longer kept.");
    let (_, b) = post(
        d.port,
        "chat:voiceOverRedo",
        json!([{ "sessionId": "s_redo", "messageId": "nope", "line": 0 }]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(b["error"], "That reply is no longer in the chat.");
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_voice_over_line_can_be_redone_with_kokoro_with_versions_and_redo_all() {
    let (Some(ffmpeg), Some(src)) =
        (std::env::var("NEKKO_FFMPEG").ok(), std::env::var_os("NEKKO_VOICEOVER_DIR").map(PathBuf::from))
    else {
        eprintln!("skipped: NEKKO_FFMPEG and NEKKO_VOICEOVER_DIR are not set");
        return;
    };
    let root = data_dir(json!({"engine": {"modelFolders": []}, "voice": {"ffmpegPath": ffmpeg}}));
    install_packs(root.path(), &src, false);
    let d = start_with(root.path());
    redo_flow(&d, root.path(), &ffmpeg, Some("kokoro:af_heart"), Some("kokoro:bf_emma")).await;
}

#[cfg(target_os = "macos")]
#[tokio::test(flavor = "multi_thread")]
async fn a_voice_over_line_can_be_redone_with_the_computers_own_voice() {
    let Some(ffmpeg) = std::env::var("NEKKO_FFMPEG").ok() else {
        eprintln!("skipped: NEKKO_FFMPEG is not set");
        return;
    };
    let root = data_dir(json!({"engine": {"modelFolders": []}, "voice": {"ffmpegPath": ffmpeg}}));
    let d = start_with(root.path());
    redo_flow(&d, root.path(), &ffmpeg, None, None).await;
}

/// How many pixels in the lower third of the picture at `at` seconds are bright.
#[cfg(target_os = "macos")]
fn bright_in_the_lower_third(ffmpeg: &str, video: &Path, at: &str) -> usize {
    let o = std::process::Command::new(ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-ss", at, "-i"])
        .arg(video)
        .args(["-vf", "crop=iw:ih/3:0:2*ih/3,format=gray", "-frames:v", "1", "-f", "rawvideo", "-"])
        .output()
        .unwrap();
    o.stdout.iter().filter(|b| **b > 200).count()
}

/// Burned-in subtitles with the real build that has libass (`NEKKO_FFMPEG`) and, when
/// `NEKKO_FFMPEG_NO_LIBASS` names a build without it, the fall back to the soft track.
#[cfg(target_os = "macos")]
#[tokio::test(flavor = "multi_thread")]
async fn voice_over_burns_subtitles_into_the_picture_or_says_it_cannot() {
    let Some(ffmpeg) = std::env::var("NEKKO_FFMPEG").ok() else {
        eprintln!("skipped: NEKKO_FFMPEG is not set");
        return;
    };
    // A folder name with the characters a filter string treats as special.
    let media = tempfile::Builder::new().prefix("it's [a], b;c=d: ").tempdir().unwrap();
    let video = media.path().join("black.mp4");
    assert!(
        std::process::Command::new(&ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=640x360:d=8:r=10"])
            .args(["-c:v", "mpeg4"])
            .arg(&video)
            .status()
            .unwrap()
            .success()
    );
    let run = |ffmpeg: String| {
        let video = video.clone();
        async move {
            let root = data_dir(json!({"engine": {"modelFolders": []}, "voice": {"ffmpegPath": ffmpeg}}));
            chat(root.path(), "s_b", "voice", &[&video]);
            let d = start_with(root.path());
            let params = json!({ "script": "mine", "originalSound": "lower", "subtitles": "burned" });
            let (_, body) = post(
                d.port,
                "chat:voiceOver",
                json!([{ "sessionId": "s_b", "path": video, "prompt": "Burned in words on a black picture.", "params": params }]),
                Some(TOKEN),
            )
            .await;
            assert!(body.get("error").is_none(), "{body}");
            let (_, saved) = post(d.port, "session:get", json!(["s_b"]), Some(TOKEN)).await;
            let reply = saved["messages"][1].clone();
            assert!(reply.get("error").is_none(), "{reply}");
            reply
        }
    };

    let reply = run(ffmpeg.clone()).await;
    let v = &reply["voiceOver"];
    assert_eq!((v["subtitleMode"].as_str(), v["subtitleNote"].is_null()), (Some("burned"), true), "{v}");
    assert_eq!(v["encoder"], "h264_videotoolbox", "the picture is redrawn with the hardware encoder: {v}");
    assert_eq!(v["files"][0]["format"], "srt", "the file still comes with it");
    let out = media.path().join("burned.mp4");
    std::fs::write(&out, decode(reply["audio"][0]["src"].as_str().unwrap())).unwrap();
    let listing = probe(&ffmpeg, &out);
    assert!(
        listing.contains("Video: h264") && listing.contains("Audio: aac") && !listing.contains("Subtitle:"),
        "{listing}"
    );
    assert!(bright_in_the_lower_third(&ffmpeg, &out, "0.5") > 100, "words are drawn on the black picture");
    assert_eq!(bright_in_the_lower_third(&ffmpeg, &video, "0.5"), 0, "the source has none");

    if let Ok(plain) = std::env::var("NEKKO_FFMPEG_NO_LIBASS") {
        let reply = run(plain.clone()).await;
        let v = &reply["voiceOver"];
        assert_eq!(v["subtitleMode"], "soft", "{v}");
        assert!(v["subtitleNote"].as_str().is_some_and(|n| n.contains("libass")), "{v}");
        assert_eq!(v["encoder"], json!(null), "the picture is copied: {v}");
        let out = media.path().join("soft.mp4");
        std::fs::write(&out, decode(reply["audio"][0]["src"].as_str().unwrap())).unwrap();
        assert!(probe(&plain, &out).contains("Subtitle: mov_text"));
    } else {
        eprintln!("no fall-back check: NEKKO_FFMPEG_NO_LIBASS is not set");
    }
}

/// A line redo mixes the video again: the subtitles stay burned in (and show the new words).
#[cfg(target_os = "macos")]
#[tokio::test(flavor = "multi_thread")]
async fn a_line_redo_keeps_the_subtitles_burned_in() {
    let Some(ffmpeg) = std::env::var("NEKKO_FFMPEG").ok() else {
        eprintln!("skipped: NEKKO_FFMPEG is not set");
        return;
    };
    let root = data_dir(json!({"engine": {"modelFolders": []}, "voice": {"ffmpegPath": ffmpeg}}));
    let media = tempfile::tempdir().unwrap();
    let video = media.path().join("black.mp4");
    assert!(
        std::process::Command::new(&ffmpeg)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=640x360:d=10:r=10"
            ])
            .args(["-c:v", "mpeg4"])
            .arg(&video)
            .status()
            .unwrap()
            .success()
    );
    chat(root.path(), "s_br", "voice", &[&video]);
    let d = start_with(root.path());
    let params = json!({ "script": "mine", "originalSound": "lower", "subtitles": "burned" });
    let script = "The first line is said here. The second line follows it straight away.";
    let (_, body) = post(
        d.port,
        "chat:voiceOver",
        json!([{ "sessionId": "s_br", "path": video, "prompt": script, "params": params }]),
        Some(TOKEN),
    )
    .await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, saved) = post(d.port, "session:get", json!(["s_br"]), Some(TOKEN)).await;
    let reply = &saved["messages"][1];
    assert_eq!(reply["voiceOver"]["subtitleMode"], "burned", "{reply}");
    let id = reply["id"].as_str().unwrap().to_string();
    let ask = json!({ "sessionId": "s_br", "messageId": id, "line": 0, "text": "A different line." });
    let (_, msg) = post(d.port, "chat:voiceOverRedo", json!([ask]), Some(TOKEN)).await;
    assert!(msg.get("error").is_none(), "{msg}");
    let v = &msg["voiceOver"];
    assert_eq!((v["subtitleMode"].as_str(), v["encoder"].as_str()), (Some("burned"), Some("h264_videotoolbox")), "{v}");
    let out = media.path().join("redo.mp4");
    std::fs::write(&out, decode(msg["audio"][0]["src"].as_str().unwrap())).unwrap();
    let listing = probe(&ffmpeg, &out);
    assert!(listing.contains("Video: h264") && !listing.contains("Subtitle:"), "{listing}");
    assert!(bright_in_the_lower_third(&ffmpeg, &out, "0.5") > 100, "words are still drawn after the redo");
}

/// Runs long: the choices change how a script too long for its video is fitted, and an "Ask me" reply's
/// one-tap fixes (speed up, let it run over) change it afterwards. Shorten needs the chat's model, so here
/// it says so plainly and changes nothing.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn runs_long_choices_fit_a_long_script_and_ask_me_offers_fixes() {
    let (Some(ffmpeg), Some(src)) =
        (std::env::var("NEKKO_FFMPEG").ok(), std::env::var_os("NEKKO_VOICEOVER_DIR").map(PathBuf::from))
    else {
        eprintln!("skipped: NEKKO_FFMPEG and NEKKO_VOICEOVER_DIR are not set");
        return;
    };
    let root = data_dir(json!({"engine": {"modelFolders": []}, "voice": {"ffmpegPath": ffmpeg}}));
    install_packs(root.path(), &src, false);
    let media = tempfile::tempdir().unwrap();
    let video = media.path().join("short.mp4");
    make_video(&ffmpeg, &video, 8, "mpeg4", true);
    for id in ["s_ask", "s_ask2", "s_speed", "s_over", "s_trim"] {
        chat(root.path(), id, "voice", &[&video]);
    }
    let d = start_with(root.path());
    let script = "Welcome to the Models page, where everything that can answer, draw or speak lives. Pick one and it is ready in the composer, \
                  and you can change your mind at any time without losing the chat you are in.";
    let make = |id: &'static str, runs: &'static str| {
        let params = json!({ "script": "mine", "originalSound": "mute", "subtitles": "off", "voiceId": "kokoro:af_heart", "runsLong": runs });
        let port = d.port;
        let video = video.clone();
        async move {
            let (_, body) = post(
                port,
                "chat:voiceOver",
                json!([{ "sessionId": id, "path": video, "prompt": script, "params": params }]),
                Some(TOKEN),
            )
            .await;
            assert!(body.get("error").is_none(), "{body}");
            let (_, saved) = post(port, "session:get", json!([id]), Some(TOKEN)).await;
            saved["messages"][1].clone()
        }
    };
    let tempo = |m: &Value| {
        m["voiceOver"]["lines"].as_array().unwrap().iter().map(|l| l["tempo"].as_f64().unwrap()).fold(0.0, f64::max)
    };

    let over = make("s_over", "over").await;
    let speed = make("s_speed", "speed").await;
    let ask = make("s_ask", "ask").await;
    eprintln!("over: tempo {} misfits {}", tempo(&over), over["voiceOver"]["didNotFit"]);
    eprintln!("speed: tempo {} misfits {}", tempo(&speed), speed["voiceOver"]["didNotFit"]);
    assert_eq!(over["voiceOver"]["runsLong"], "over");
    assert!(tempo(&over) <= 1.2501, "{over}");
    assert!(!over["voiceOver"]["didNotFit"].as_array().unwrap().is_empty(), "the script is too long for 8 s: {over}");
    assert!(tempo(&speed) > 1.26 && tempo(&speed) <= 1.6001, "{speed}");
    assert!(
        speed["voiceOver"]["didNotFit"].as_array().unwrap().len()
            < over["voiceOver"]["didNotFit"].as_array().unwrap().len()
            || speed["voiceOver"]["didNotFit"].as_array().unwrap().iter().all(|m| m["over"].as_f64().unwrap() < 2.0),
        "speeding up helps"
    );
    // Ask me finishes like Let it run over and keeps the choice, so the reply offers the fixes.
    assert_eq!(ask["voiceOver"]["runsLong"], "ask");
    assert!((tempo(&ask) - tempo(&over)).abs() < 1e-9);
    let id = ask["id"].as_str().unwrap().to_string();

    // Shorten needs a chat model; with none, it says so and the voice over is unchanged.
    let (_, b) = post(
        d.port,
        "chat:voiceOverFit",
        json!([{ "sessionId": "s_ask", "messageId": id, "fix": "trim" }]),
        Some(TOKEN),
    )
    .await;
    assert!(b["error"].as_str().is_some_and(|e| e.contains("chat's model")), "{b}");
    let (_, saved) = post(d.port, "session:get", json!(["s_ask"]), Some(TOKEN)).await;
    assert_eq!(saved["messages"][1]["voiceOver"]["lines"], ask["voiceOver"]["lines"]);
    let (_, b) = post(
        d.port,
        "chat:voiceOverFit",
        json!([{ "sessionId": "s_ask", "messageId": id, "fix": "bogus" }]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(b["error"], "Say how to fix it: trim, speed or over.");

    // Speed up: the lines that ran long go faster than 1.25x, the others are untouched.
    let (_, fast) = post(
        d.port,
        "chat:voiceOverFit",
        json!([{ "sessionId": "s_ask", "messageId": id, "fix": "speed" }]),
        Some(TOKEN),
    )
    .await;
    assert!(fast.get("error").is_none(), "{fast}");
    assert!(tempo(&fast) > 1.26, "{fast}");
    assert_eq!(fast["voiceOver"]["runsLong"], "ask", "the setting stays; only those lines were sped up");
    assert!(!fast["voiceOver"]["fastLines"].as_array().unwrap().is_empty(), "{fast}");
    let before: usize = ask["voiceOver"]["didNotFit"].as_array().unwrap().len();
    let after: Vec<&Value> = fast["voiceOver"]["didNotFit"].as_array().unwrap().iter().collect();
    assert!(after.len() <= before, "{fast}");

    // Let it run over: nothing is remixed; the lines leave the list.
    let second = make("s_ask2", "ask").await;
    let (id2, listed): (String, Vec<u64>) = (
        second["id"].as_str().unwrap().to_string(),
        second["voiceOver"]["didNotFit"].as_array().unwrap().iter().map(|m| m["line"].as_u64().unwrap() - 1).collect(),
    );
    assert!(!listed.is_empty(), "{second}");
    let (_, kept) = post(
        d.port,
        "chat:voiceOverFit",
        json!([{ "sessionId": "s_ask2", "messageId": id2, "fix": "over" }]),
        Some(TOKEN),
    )
    .await;
    assert!(kept.get("error").is_none(), "{kept}");
    assert_eq!(kept["voiceOver"]["accepted"], json!(listed), "{kept}");
    assert_eq!(kept["audio"], second["audio"], "the file is untouched");
    let (_, b) = post(
        d.port,
        "chat:voiceOverFit",
        json!([{ "sessionId": "s_ask2", "messageId": id2, "fix": "over" }]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(b["error"], "No line of this voice over runs long.");

    // Trim with no chat model: the voice over still comes out and the reply says why nothing was shortened.
    let trim = make("s_trim", "trim").await;
    assert_eq!(trim["voiceOver"]["runsLong"], "trim");
    assert!(trim["voiceOver"]["runsLongNote"].as_str().is_some_and(|n| n.contains("could not shorten")), "{trim}");
}
