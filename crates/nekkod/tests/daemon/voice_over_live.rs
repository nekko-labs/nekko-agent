//! Voice over's Write it and Translate against a real chat model.
//!
//! Skipped unless everything below is set, so CI never calls a provider:
//!
//! - `NEKKO_LIVE_MODEL`: the model id to ask (for example a small Claude model).
//! - `NEKKO_LIVE_KEY_VAR`: the NAME of the environment variable that holds the provider's key (default
//!   `ANTHROPIC_API_KEY`). Run the test through the credential manager so the variable is injected into this
//!   process, for example `hypergate run --agent claude-code -- cargo test -p nekkod --test daemon voice_over_live`.
//! - `NEKKO_LIVE_KIND` (default `anthropic`) and optionally `NEKKO_LIVE_BASE_URL`.
//! - `NEKKO_FFMPEG`, and `NEKKO_VOICEOVER_DIR` (the unpacked sherpa-onnx runtime, Kokoro and the Transcribe models,
//!   as for the other Voice over tests), because Translate and the timed Write it read a video's speech.
//!
//! The key is read from the environment at run time and handed to a throwaway daemon whose data folder is deleted
//! afterwards; it is never printed. Checks: the model answers line by line, a timed video gets one model line per
//! stretch of speech at the same times, Translate changes the words, and a silent video written from a brief alone
//! gets a script.
use crate::common::*;
use std::path::{Path, PathBuf};

fn decode(s: &str) -> Vec<u8> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.decode(s.rsplit(',').next().unwrap()).unwrap()
}

fn chat(data: &Path, id: &str, provider: &str, model: &str, attached: &[&Path]) {
    let paths: Vec<String> = attached.iter().map(|p| p.to_string_lossy().into_owned()).collect();
    let s = json!({"id": id, "chatType": "voice", "title": "New chat", "messages": [], "attachedPaths": paths,
        "providerId": provider, "modelId": model});
    std::fs::write(data.join(format!("sessions/{id}.json")), s.to_string()).unwrap();
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn write_it_and_translate_work_against_a_live_model() {
    let (Some(model), Some(ffmpeg), Some(src)) = (
        std::env::var("NEKKO_LIVE_MODEL").ok(),
        std::env::var("NEKKO_FFMPEG").ok(),
        std::env::var_os("NEKKO_VOICEOVER_DIR").map(PathBuf::from),
    ) else {
        eprintln!("skipped: NEKKO_LIVE_MODEL, NEKKO_FFMPEG and NEKKO_VOICEOVER_DIR are not set");
        return;
    };
    let key_var = std::env::var("NEKKO_LIVE_KEY_VAR").unwrap_or_else(|_| "ANTHROPIC_API_KEY".into());
    let Some(key) = std::env::var(&key_var).ok().filter(|k| !k.is_empty()) else {
        eprintln!("skipped: {key_var} is not set in this process (run through the credential manager)");
        return;
    };
    let mut provider = json!({ "id": "live", "kind": std::env::var("NEKKO_LIVE_KIND").unwrap_or_else(|_| "anthropic".into()),
        "label": "Live", "enabled": true, "apiKey": key });
    if let Ok(base) = std::env::var("NEKKO_LIVE_BASE_URL") {
        provider["baseUrl"] = json!(base);
    }
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(root.path().join("sessions")).unwrap();
    std::fs::write(
        root.path().join("settings.json"),
        json!({"engine": {"modelFolders": []}, "voice": {"ffmpegPath": ffmpeg}, "providers": [provider]}).to_string(),
    )
    .unwrap();
    crate::voice_over::install_packs(root.path(), &src, true);
    let media = tempfile::tempdir().unwrap();
    let video = media.path().join("demo.mp4");
    crate::voice_over::make_video(&ffmpeg, &video, 20, "mpeg4", true);
    let silent = media.path().join("silent.mp4");
    crate::voice_over::make_video(&ffmpeg, &silent, 12, "mpeg4", false);
    chat(root.path(), "s_seed", "live", &model, &[&video]);
    chat(root.path(), "s_write", "live", &model, &[]);
    chat(root.path(), "s_translate", "live", &model, &[]);
    chat(root.path(), "s_brief", "live", &model, &[&silent]);
    let d = start_with(root.path());

    // A video with speech to work from: Kokoro says a script over the test video.
    let script = "Welcome to the Models page. Everything that can answer, draw or speak lives here. Pick one and it is ready in the composer.";
    let seed = json!({ "script": "mine", "originalSound": "mute", "subtitles": false, "voiceId": "kokoro:af_heart" });
    let (_, body) = post(
        d.port,
        "chat:voiceOver",
        json!([{ "sessionId": "s_seed", "path": video, "prompt": script, "params": seed }]),
        Some(TOKEN),
    )
    .await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, saved) = post(d.port, "session:get", json!(["s_seed"]), Some(TOKEN)).await;
    let out = media.path().join("speech.mp4");
    std::fs::write(&out, decode(saved["messages"][1]["audio"][0]["src"].as_str().unwrap())).unwrap();
    chat(root.path(), "s_write", "live", &model, &[&out]);
    chat(root.path(), "s_translate", "live", &model, &[&out]);
    let heard = saved["messages"][1]["voiceOver"]["lines"].as_array().unwrap().len();
    assert!(heard >= 1);

    // Write it: one model line per stretch of the video's speech, at the same times.
    let params = json!({ "script": "write", "originalSound": "mute", "subtitles": true, "voiceId": "kokoro:af_heart", "transcribeLanguage": "en" });
    let (_, body) = post(
        d.port,
        "chat:voiceOver",
        json!([{ "sessionId": "s_write", "path": out, "prompt": "Make it cheerful and shorter.", "params": params }]),
        Some(TOKEN),
    )
    .await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, saved) = post(d.port, "session:get", json!(["s_write"]), Some(TOKEN)).await;
    let reply = &saved["messages"][1];
    assert!(reply.get("error").is_none(), "Write it failed against {model}: {}", reply["content"]);
    let v = &reply["voiceOver"];
    assert_eq!((v["from"].as_str(), v["timing"].as_str()), (Some("model"), Some("matched")), "{v}");
    assert!(!v["lines"].as_array().unwrap().is_empty());
    eprintln!(
        "write it lines: {}",
        v["lines"].as_array().unwrap().iter().map(|l| l["text"].as_str().unwrap()).collect::<Vec<_>>().join(" | ")
    );

    // Translate: the same stretches, in another language.
    let params = json!({ "script": "translate", "originalSound": "mute", "subtitles": true, "voiceId": "kokoro:af_heart", "transcribeLanguage": "en" });
    let (_, body) = post(
        d.port,
        "chat:voiceOver",
        json!([{ "sessionId": "s_translate", "path": out, "prompt": "Spanish", "params": params }]),
        Some(TOKEN),
    )
    .await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, saved) = post(d.port, "session:get", json!(["s_translate"]), Some(TOKEN)).await;
    let reply = &saved["messages"][1];
    assert!(reply.get("error").is_none(), "Translate failed against {model}: {}", reply["content"]);
    let lines = reply["voiceOver"]["lines"].as_array().unwrap();
    let text = lines.iter().map(|l| l["text"].as_str().unwrap()).collect::<Vec<_>>().join(" ").to_lowercase();
    assert!(!text.contains("composer") && !text.contains("welcome to the models"), "words were not translated: {text}");
    eprintln!("translate lines: {text}");

    // Write it with only a brief, over a video that has no speech.
    let params =
        json!({ "script": "write", "originalSound": "lower", "subtitles": false, "voiceId": "kokoro:af_heart" });
    let (_, body) = post(d.port, "chat:voiceOver",
        json!([{ "sessionId": "s_brief", "path": silent, "prompt": "A calm welcome to a colour test pattern.", "params": params }]), Some(TOKEN)).await;
    assert!(body.get("error").is_none(), "{body}");
    let (_, saved) = post(d.port, "session:get", json!(["s_brief"]), Some(TOKEN)).await;
    let reply = &saved["messages"][1];
    assert!(reply.get("error").is_none(), "Write it from a brief failed against {model}: {}", reply["content"]);
    assert_eq!(reply["voiceOver"]["timing"], "continuous");
}
