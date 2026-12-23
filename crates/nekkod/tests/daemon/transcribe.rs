//! `chat:transcribe`: a recording or video turned into a transcript with speakers.
use crate::common::*;

pub(crate) const PACK_VERSION: &str = "sherpa-onnx v2.0.4 + whisper-base + silero-vad + pyannote-segmentation-3-0 + wespeaker-campp + nemo-ctc-en-conformer-small";

#[tokio::test(flavor = "multi_thread")]
async fn transcribe_refuses_what_it_cannot_do_before_saving_anything() {
    let root = tempfile::tempdir().unwrap();
    let data = root.path();
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    std::fs::write(data.join("settings.json"), json!({"engine": {"modelFolders": []}}).to_string()).unwrap();
    let voice = json!({"id": "s_v", "chatType": "voice", "title": "New chat", "messages": []});
    let text = json!({"id": "s_t", "chatType": "multimodal", "title": "New chat", "messages": []});
    std::fs::write(data.join("sessions/s_v.json"), voice.to_string()).unwrap();
    std::fs::write(data.join("sessions/s_t.json"), text.to_string()).unwrap();
    // A whole path on every system: `/x/talk.wav` isn't one on Windows.
    let talk = data.join("talk.wav");
    let d = start_with(data);

    let (_, body) = post(d.port, "chat:transcribe", json!([]), Some(TOKEN)).await;
    assert!(body["error"].as_str().is_some_and(|s| s.starts_with("Invalid transcription request")), "{body}");
    let (_, body) =
        post(d.port, "chat:transcribe", json!([{ "sessionId": "s_v", "path": "talk.wav" }]), Some(TOKEN)).await;
    assert_eq!(body["error"], "Attach a recording or a video to transcribe.");
    let (_, body) = post(d.port, "chat:transcribe", json!([{ "sessionId": "s_t", "path": talk }]), Some(TOKEN)).await;
    assert_eq!(body["error"], "Choose a voice chat before transcribing.");
    let (_, body) = post(d.port, "chat:transcribe", json!([{ "sessionId": "s_v", "path": talk }]), Some(TOKEN)).await;
    assert!(body["error"].as_str().is_some_and(|s| s.contains("Settings › Voice downloads")), "{body}");
    let (_, chat) = post(d.port, "session:get", json!(["s_v"]), Some(TOKEN)).await;
    assert_eq!(chat["messages"].as_array().map(Vec::len), Some(0), "a refused request saves nothing");

    let (_, packs) = post(d.port, "voice:packs", json!([]), Some(TOKEN)).await;
    let listed = packs["packs"].as_array().unwrap().iter().any(|p| p["id"] == "transcribe");
    assert_eq!(
        listed,
        cfg!(any(target_os = "windows", target_os = "linux", all(target_os = "macos", target_arch = "aarch64")))
    );
}

/// Transcribe end to end, when `NEKKO_TRANSCRIBE_DIR` holds the unpacked sherpa-onnx
/// runtime and models (the CI machines do not download them): a folder with
/// `sherpa-onnx-v2.0.4-osx-arm64-shared`, `sherpa-onnx-whisper-base`,
/// `sherpa-onnx-pyannote-segmentation-3-0`, `silero_vad.onnx`,
/// `wespeaker_en_voxceleb_CAM++.onnx`, `sherpa-onnx-nemo-ctc-en-conformer-small`
/// (word times) and `2-two-speakers-en.wav` (all from the
/// k2-fsa sherpa-onnx releases).
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn transcribe_reads_a_two_speaker_recording_when_its_pack_is_installed() {
    let Some(src) = std::env::var_os("NEKKO_TRANSCRIBE_DIR").map(std::path::PathBuf::from) else {
        eprintln!("skipped: NEKKO_TRANSCRIBE_DIR is not set");
        return;
    };
    let root = tempfile::tempdir().unwrap();
    let data = root.path();
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    // With `NEKKO_FFMPEG` set, compressed files and video go through that ffmpeg; without it macOS uses afconvert.
    let ffmpeg = std::env::var("NEKKO_FFMPEG").ok();
    let settings = match &ffmpeg {
        Some(f) => json!({"engine": {"modelFolders": []}, "voice": {"ffmpegPath": f}}),
        None => json!({"engine": {"modelFolders": []}}),
    };
    std::fs::write(data.join("settings.json"), settings.to_string()).unwrap();
    let pack = data.join("voice-packs/transcribe");
    for dir in ["runtime", "whisper", "segmentation", "timing"] {
        std::fs::create_dir_all(pack.join(dir)).unwrap();
    }
    let link = |from: &str, to: std::path::PathBuf| std::os::unix::fs::symlink(src.join(from), to).unwrap();
    link(crate::voice_e2e::sherpa_dir(), pack.join("runtime").join(crate::voice_e2e::sherpa_dir()));
    link("sherpa-onnx-whisper-base", pack.join("whisper/sherpa-onnx-whisper-base"));
    link("sherpa-onnx-pyannote-segmentation-3-0", pack.join("segmentation/sherpa-onnx-pyannote-segmentation-3-0"));
    link("sherpa-onnx-nemo-ctc-en-conformer-small", pack.join("timing/sherpa-onnx-nemo-ctc-en-conformer-small"));
    link("silero_vad.onnx", pack.join("silero_vad.onnx"));
    link("wespeaker_en_voxceleb_CAM++.onnx", pack.join("speaker-embedding.onnx"));
    std::fs::write(pack.join("pack.json"), json!({"version": PACK_VERSION}).to_string()).unwrap();
    let voice = json!({"id": "s_k", "chatType": "voice", "title": "New chat", "messages": []});
    std::fs::write(data.join("sessions/s_k.json"), voice.to_string()).unwrap();
    let d = start_with(data);

    let (_, packs) = post(d.port, "voice:packs", json!([]), Some(TOKEN)).await;
    let tx = packs["packs"].as_array().unwrap().iter().find(|p| p["id"] == "transcribe").unwrap();
    assert_eq!(tx["installed"], true, "{tx}");

    let wav = src.join("2-two-speakers-en.wav");
    let params = json!({ "speakers": true, "speakerCount": 2, "timestamps": true, "transcriptFiles": "both", "transcribeLanguage": "en" });
    let ask = |path: &std::path::Path| json!([{ "sessionId": "s_k", "path": path, "params": params }]);
    let (_, body) = post(d.port, "chat:transcribe", ask(&wav), Some(TOKEN)).await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, chat) = post(d.port, "session:get", json!(["s_k"]), Some(TOKEN)).await;
    let messages = chat["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 2, "{chat}");
    assert_eq!(messages[0]["content"], "Transcribe 2-two-speakers-en.wav");
    let t = &messages[1]["transcript"];
    assert_eq!(t["speakers"], 2, "{t}");
    assert!((t["duration"].as_f64().unwrap() - 34.0).abs() < 0.5, "{t}");
    let segments = t["segments"].as_array().unwrap();
    assert!(segments.len() >= 3, "{t}");
    assert!(segments.iter().all(|s| s["end"].as_f64() > s["start"].as_f64() && s["speaker"].is_string()), "{t}");
    // Every segment carries its words, each timed inside the recording and in order.
    let words: Vec<&Value> = segments.iter().flat_map(|s| s["words"].as_array().into_iter().flatten()).collect();
    assert!(words.len() > 20, "{t}");
    assert_eq!(t["wordTiming"], "heard", "{t}");
    assert!(
        words.iter().all(|w| w["end"].as_f64() >= w["start"].as_f64() && w["end"].as_f64().unwrap() <= 34.5),
        "{t}"
    );
    assert!(
        words.windows(2).all(|p| p[1]["start"].as_f64().unwrap() >= p[0]["start"].as_f64().unwrap() - 0.01),
        "in time order"
    );
    let heard = words.iter().filter(|w| w.get("approx").is_none()).count();
    assert!(
        heard * 10 >= words.len() * 7,
        "most words are timed from the sound, not spread: {heard} of {}",
        words.len()
    );
    let content = messages[1]["content"].as_str().unwrap().to_lowercase();
    assert!(
        content.contains("computer") && content.contains("speaker 1:") && content.contains("speaker 2:"),
        "{content}"
    );
    let srt = t["files"][1]["src"].as_str().unwrap();
    assert!(srt.starts_with("data:application/x-subrip;charset=utf-8;base64,"), "{srt}");
    let srt = String::from_utf8(base64_decode(srt.rsplit(',').next().unwrap())).unwrap();
    assert!(srt.starts_with("1\n00:00:00,") && srt.contains(" --> ") && srt.contains("Speaker "), "{srt}");

    // A compressed recording (macOS reads it with afconvert when no ffmpeg is chosen).
    let off = json!({ "speakers": false, "timestamps": false, "transcriptFiles": "txt" });
    let mut asked = 1;
    let mut compressed = Vec::new();
    if cfg!(target_os = "macos") {
        let m4a = data.join("talk.m4a");
        let made = std::process::Command::new("afconvert")
            .args(["-f", "m4af", "-d", "aac"])
            .arg(&wav)
            .arg(&m4a)
            .status()
            .unwrap();
        assert!(made.success());
        compressed.push(m4a);
    }
    if let Some(ff) = &ffmpeg {
        // A video: a black picture over the same recording.
        let mp4 = data.join("meeting.mp4");
        let made = std::process::Command::new(ff)
            .args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=64x64:r=5:d=34",
                "-i",
            ])
            .arg(&wav)
            .args(["-c:v", "mpeg4", "-c:a", "aac", "-shortest"])
            .arg(&mp4)
            .status()
            .unwrap();
        assert!(made.success());
        compressed.push(mp4);
    }
    for file in compressed {
        let (_, body) =
            post(d.port, "chat:transcribe", json!([{ "sessionId": "s_k", "path": file, "params": off }]), Some(TOKEN))
                .await;
        assert!(body.get("error").is_none(), "{body}");
        asked += 1;
        let (_, chat) = post(d.port, "session:get", json!(["s_k"]), Some(TOKEN)).await;
        let reply = &chat["messages"][asked * 2 - 1];
        assert!(reply["error"].is_null(), "{reply}");
        assert_eq!(reply["transcript"]["speakers"], 0, "{reply}");
        assert_eq!(reply["transcript"]["files"].as_array().map(Vec::len), Some(1));
        let text = reply["content"].as_str().unwrap().to_lowercase();
        assert!(text.contains("computer") && !text.contains('['), "{file:?}: {text}");
    }
}

fn base64_decode(s: &str) -> Vec<u8> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.decode(s).unwrap()
}

/// Transcribe with the recognizer language set, on clips made with the computer's own Spanish and Japanese voices
/// (macOS `say`). `NEKKO_VOICEOVER_DIR` holds the sherpa-onnx runtime and the Transcribe models, as for Voice over.
#[cfg(target_os = "macos")]
#[tokio::test(flavor = "multi_thread")]
async fn transcribe_reads_spanish_and_japanese_with_the_language_set() {
    let Some(src) = std::env::var_os("NEKKO_VOICEOVER_DIR").map(std::path::PathBuf::from) else {
        eprintln!("skipped: NEKKO_VOICEOVER_DIR is not set");
        return;
    };
    let root = tempfile::tempdir().unwrap();
    let data = root.path();
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    std::fs::write(data.join("settings.json"), json!({"engine": {"modelFolders": []}}).to_string()).unwrap();
    crate::voice_over::install_packs(data, &src, true);
    std::fs::write(
        data.join("sessions/s_l.json"),
        json!({"id": "s_l", "chatType": "voice", "title": "New chat", "messages": []}).to_string(),
    )
    .unwrap();
    let d = start_with(data);
    let listing = std::process::Command::new("say").args(["-v", "?"]).output().unwrap();
    let listing = String::from_utf8_lossy(&listing.stdout).into_owned();
    let voice_for = |locale: &str| {
        listing
            .lines()
            .filter_map(|l| l.split('#').next())
            .find_map(|h| h.trim_end().strip_suffix(locale).map(|n| n.trim().to_string()))
            .unwrap_or_else(|| panic!("no {locale} voice"))
    };
    for (locale, code, said, expect) in [
        ("es_ES", "es", "Buenos días. Hoy vamos a hablar de la casa y del jardín.", vec!["buenos", "hoy", "casa"]),
        ("ja_JP", "ja", "こんにちは。今日はいい天気ですね。", vec!["今日", "いい"]),
    ] {
        let wav = data.join(format!("{code}.wav"));
        let ok = std::process::Command::new("say")
            .args(["-v", &voice_for(locale), "-o"])
            .arg(&wav)
            .args(["--file-format=WAVE", "--data-format=LEI16@16000", said])
            .status()
            .unwrap();
        assert!(ok.success());
        let params =
            json!({ "speakers": false, "timestamps": false, "transcriptFiles": "txt", "transcribeLanguage": code });
        let (_, body) = post(
            d.port,
            "chat:transcribe",
            json!([{ "sessionId": "s_l", "path": wav, "params": params }]),
            Some(TOKEN),
        )
        .await;
        assert!(body.get("error").is_none(), "{body}");
        let (_, chat) = post(d.port, "session:get", json!(["s_l"]), Some(TOKEN)).await;
        let reply = chat["messages"].as_array().unwrap().last().unwrap().clone();
        let text = reply["content"].as_str().unwrap_or_default().to_lowercase();
        eprintln!("{code}: {text}");
        assert_eq!(reply["transcript"]["language"], code, "{reply}");
        assert!(expect.iter().any(|w| text.contains(w)), "{code}: {text}");
        // Only the English timing model times words, so another language's words are spread.
        assert_eq!(reply["transcript"]["wordTiming"], "estimated", "{reply}");
    }
}
