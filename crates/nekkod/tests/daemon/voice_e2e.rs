//! Voice on every desktop platform, from the real downloads.
//!
//! Gated on `NEKKO_VOICE_E2E=1` (about 1 GB of downloads), so normal CI skips it. It
//! installs each pack through the daemon's own installer (`voice:packInstall`, from the
//! pinned URLs), then runs every Voice task against them: Narrate (the computer's voice,
//! Kokoro, MP3 through the downloaded LGPL ffmpeg), Edit, Transcribe with speakers,
//! Voice over and Convert with OpenVoice. The `voice-e2e` workflow runs it on Windows
//! x64, Linux x64 and Linux arm64. `NEKKO_VOICE_E2E_DIR` keeps the data folder (and so
//! the installed packs) between runs; without it the folder is new each time.
//!
//! Each stage runs on its own and the test reports every failure at the end, so one
//! broken task does not hide the rest.
use crate::common::*;
use std::future::Future;
use std::path::{Path, PathBuf};

/// The sherpa-onnx runtime folder name for this platform (the pinned archive's top folder).
pub(crate) fn sherpa_dir() -> &'static str {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", _) => "sherpa-onnx-v2.0.4-osx-arm64-shared",
        ("windows", _) => "sherpa-onnx-v2.0.4-win-x64-shared-MT-Release",
        ("linux", "aarch64") => "sherpa-onnx-v2.0.4-linux-aarch64-shared-cpu",
        _ => "sherpa-onnx-v2.0.4-linux-x64-shared",
    }
}

const TWO_SPEAKERS_URL: &str =
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/2-two-speakers-en.wav";
const TWO_SPEAKERS_SHA256: &str = "ee9c33d34e8f0fda4b78277f609944a1565aa16e6e2146f4cb8f0efb0d70030b";

fn decode(src: &str) -> Vec<u8> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.decode(src.rsplit(',').next().unwrap()).unwrap()
}

fn session(data: &Path, id: &str, attached: &[&Path]) {
    let paths: Vec<String> = attached.iter().map(|p| p.to_string_lossy().into_owned()).collect();
    let s = json!({"id": id, "chatType": "voice", "title": "New chat", "messages": [], "attachedPaths": paths});
    std::fs::write(data.join(format!("sessions/{id}.json")), s.to_string()).unwrap();
}

async fn reply(port: u16, id: &str) -> Value {
    let (_, chat) = post(port, "session:get", json!([id]), Some(TOKEN)).await;
    let last = chat["messages"].as_array().and_then(|m| m.last()).cloned();
    last.unwrap_or_else(|| panic!("no messages in {chat}"))
}

/// The pack's own ffmpeg, found where the installer put it.
fn pack_ffmpeg(data: &Path) -> Option<PathBuf> {
    let exe = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
    fn walk(dir: &Path, name: &str, depth: usize) -> Option<PathBuf> {
        let mut subs = Vec::new();
        for e in std::fs::read_dir(dir).ok()?.flatten() {
            if e.path().is_dir() {
                subs.push(e.path());
            } else if e.file_name() == name {
                return Some(e.path());
            }
        }
        if depth == 0 {
            return None;
        }
        subs.sort();
        subs.iter().find_map(|d| walk(d, name, depth - 1))
    }
    walk(&data.join("voice-packs/ffmpeg/build"), exe, 4)
}

fn ffmpeg_ok(ffmpeg: &Path, args: &[&str], out: &Path) {
    let o = std::process::Command::new(ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-y"])
        .args(args)
        .arg(out)
        .output()
        .unwrap();
    assert!(o.status.success(), "ffmpeg {args:?}: {}", String::from_utf8_lossy(&o.stderr));
}

fn probe(ffmpeg: &Path, file: &Path) -> String {
    let o = std::process::Command::new(ffmpeg).args(["-hide_banner", "-i"]).arg(file).output().unwrap();
    String::from_utf8_lossy(&o.stderr).into_owned()
}

fn seconds(listing: &str) -> f64 {
    let clock = listing.lines().find_map(|l| l.trim().strip_prefix("Duration: ")).unwrap().split(',').next().unwrap();
    let p: Vec<f64> = clock.split(':').map(|x| x.parse().unwrap()).collect();
    p[0] * 3600.0 + p[1] * 60.0 + p[2]
}

/// Install `ids` through the daemon and wait until each reports installed (or an error).
async fn install(port: u16, ids: &[&str]) -> Result<(), String> {
    let (_, status) = post(port, "voice:packs", json!([]), Some(TOKEN)).await;
    let listed: Vec<&str> = status["packs"].as_array().unwrap().iter().filter_map(|p| p["id"].as_str()).collect();
    for id in ids {
        if !listed.contains(id) {
            return Err(format!("the {id} pack is not offered on this platform (offered: {listed:?})"));
        }
        let (_, body) = post(port, "voice:packInstall", json!([id]), Some(TOKEN)).await;
        if body["error"].is_string() {
            return Err(format!("{id}: {body}"));
        }
    }
    let started = Instant::now();
    loop {
        let (_, status) = post(port, "voice:packs", json!([]), Some(TOKEN)).await;
        let mut pending = Vec::new();
        for id in ids {
            let p = status["packs"].as_array().unwrap().iter().find(|p| p["id"] == *id).unwrap();
            if let Some(e) = p["error"].as_str() {
                return Err(format!("{id}: {e}"));
            }
            if p["installed"] != true {
                pending.push(format!("{id} {:.0}%", p["progress"].as_f64().unwrap_or(0.0) * 100.0));
            }
        }
        if pending.is_empty() {
            return Ok(());
        }
        if started.elapsed() > Duration::from_secs(40 * 60) {
            return Err(format!("timed out installing: {pending:?}"));
        }
        eprintln!("installing ({}s): {pending:?}", started.elapsed().as_secs());
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}

struct Rig {
    data: PathBuf,
    port: u16,
    ffmpeg: PathBuf,
    media: PathBuf,
}

async fn narrate(rig: &Rig, id: &str, script: &str, params: Value) -> Value {
    session(&rig.data, id, &[]);
    let (_, body) =
        post(rig.port, "chat:narrate", json!([{ "sessionId": id, "script": script, "params": params }]), Some(TOKEN))
            .await;
    assert!(body.get("error").is_none(), "{body}");
    reply(rig.port, id).await
}

async fn stage<F: Future<Output = ()> + Send + 'static>(failures: &mut Vec<String>, name: &str, fut: F) {
    let started = Instant::now();
    match tokio::spawn(fut).await {
        Ok(()) => eprintln!("PASS {name} ({}s)", started.elapsed().as_secs()),
        Err(e) => {
            let why = e.try_into_panic().ok().map(|p| {
                p.downcast_ref::<String>()
                    .cloned()
                    .or_else(|| p.downcast_ref::<&str>().map(|s| s.to_string()))
                    .unwrap_or_default()
            });
            eprintln!("FAIL {name} ({}s): {}", started.elapsed().as_secs(), why.clone().unwrap_or_default());
            failures.push(format!("{name}: {}", why.unwrap_or_default()));
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn voice_tasks_run_on_the_real_downloads() {
    if std::env::var("NEKKO_VOICE_E2E").as_deref() != Ok("1") {
        eprintln!("skipped: NEKKO_VOICE_E2E is not 1 (it downloads about 1 GB)");
        return;
    }
    let keep = std::env::var_os("NEKKO_VOICE_E2E_DIR").map(PathBuf::from);
    let scratch = tempfile::tempdir().unwrap();
    let data = keep.unwrap_or_else(|| scratch.path().join("data"));
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let media = scratch.path().join("media");
    std::fs::create_dir_all(&media).unwrap();
    std::fs::write(data.join("settings.json"), json!({"engine": {"modelFolders": []}}).to_string()).unwrap();
    eprintln!("platform {}/{}", std::env::consts::OS, std::env::consts::ARCH);

    let mut d = start_with(&data);
    let t = Instant::now();
    install(d.port, &["ffmpeg", "kokoro", "transcribe", "openvoice"]).await.unwrap_or_else(|e| panic!("install: {e}"));
    eprintln!("installed all packs in {}s", t.elapsed().as_secs());

    // The pack's ffmpeg is found, runs, and is the LGPL build.
    let ffmpeg = pack_ffmpeg(&data).expect("the ffmpeg pack holds an ffmpeg program");
    let version = std::process::Command::new(&ffmpeg).arg("-version").output().unwrap();
    let version = String::from_utf8_lossy(&version.stdout).into_owned();
    assert!(version.contains("ffmpeg version") && !version.contains("--enable-gpl"), "{version}");
    // A computer that already has an ffmpeg (a CI image) is used first, as it should be; to run the
    // tasks on the pack's build the setting points at it.
    let (_, packs) = post(d.port, "voice:packs", json!([]), Some(TOKEN)).await;
    eprintln!("ffmpeg the daemon picked: {}", packs["ffmpeg"]);
    assert!(packs["ffmpeg"]["path"].is_string(), "{packs}");
    let settings = json!({"engine": {"modelFolders": []}, "voice": {"ffmpegPath": ffmpeg}});
    std::fs::write(data.join("settings.json"), settings.to_string()).unwrap();
    drop(d);
    d = start_with(&data);
    let (_, packs) = post(d.port, "voice:packs", json!([]), Some(TOKEN)).await;
    assert_eq!(packs["ffmpeg"]["source"], "setting", "{packs}");

    let rig = std::sync::Arc::new(Rig { data: data.clone(), port: d.port, ffmpeg: ffmpeg.clone(), media });
    let mut failures = Vec::new();
    macro_rules! run {
        ($name:expr, $f:ident) => {{
            let r = rig.clone();
            stage(&mut failures, $name, async move { $f(&r).await }).await;
        }};
    }
    run!("narrate with the computer's voice", system_voice);
    run!("narrate with Kokoro, WAV and MP3", kokoro_narrate);
    run!("edit a recording and a video", edit);
    run!("transcribe with speakers", transcribe);
    run!("voice over a video", voice_over);
    run!("convert with OpenVoice", convert);
    drop(d);
    assert!(failures.is_empty(), "{} stage(s) failed:\n{}", failures.len(), failures.join("\n"));
}

async fn system_voice(rig: &Rig) {
    let reply = narrate(rig, "s_sys", "# Intro\nHello from Nekko.\n\n# Close\nBye.", json!({"format": "wav"})).await;
    // A runner without a system voice says so in words; one with a voice records it.
    if let Some(c) = reply["content"].as_str().filter(|c| c.contains("no system voice")) {
        eprintln!("no system voice on this machine: {c}");
        assert!(!cfg!(any(windows, target_os = "macos")), "Windows and macOS always have a voice: {reply}");
        return;
    }
    let src = reply["audio"][0]["src"].as_str().unwrap_or_default();
    assert!(src.starts_with("data:audio/wav;base64,") && src.len() > 1000, "{reply}");
    assert_eq!(reply["spoken"]["parts"].as_array().map(Vec::len), Some(2), "{reply}");
}

async fn kokoro_narrate(rig: &Rig) {
    let script = "# Welcome\nThis guide sets up the app. It takes a minute.\n\n# Install\nDownload it and open it.";
    let r = narrate(rig, "s_kw", script, json!({"format": "wav", "voiceId": "kokoro:bf_emma", "speed": 1.1})).await;
    assert_eq!(r["spoken"]["engine"], "kokoro", "{r}");
    assert!(r["spoken"]["parts"][1]["start"].as_f64().unwrap() > 1.0, "{}", r["spoken"]);
    let wav = decode(r["audio"][0]["src"].as_str().unwrap());
    assert!(wav.starts_with(b"RIFF") && wav.len() > 50_000, "{}", wav.len());

    let r = narrate(rig, "s_km", script, json!({"format": "mp3", "voiceId": "kokoro:af_heart"})).await;
    assert_eq!(r["spoken"]["format"], "mp3", "{r}");
    let src = r["audio"][0]["src"].as_str().unwrap();
    assert!(src.starts_with("data:audio/mpeg;base64,"), "{}", &src[..src.len().min(60)]);
    let mp3 = rig.media.join("narration.mp3");
    std::fs::write(&mp3, decode(src)).unwrap();
    let listing = probe(&rig.ffmpeg, &mp3);
    assert!(listing.contains("Audio: mp3") && seconds(&listing) > 3.0, "{listing}");

    // A part redone in another voice.
    let id = r["id"].as_str().unwrap().to_string();
    let (_, redone) = post(
        rig.port,
        "chat:narrateRedo",
        json!([{ "sessionId": "s_km", "messageId": id, "part": 0, "voiceId": "kokoro:am_michael" }]),
        Some(TOKEN),
    )
    .await;
    assert!(redone.get("error").is_none(), "{redone}");
    assert_eq!(redone["spoken"]["parts"][0]["version"], 2, "{redone}");
}

async fn edit(rig: &Rig) {
    let wav = rig.media.join("episode-raw.wav");
    ffmpeg_ok(
        &rig.ffmpeg,
        &[
            "-f",
            "lavfi",
            "-i",
            "sine=f=300:d=3",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=44100:cl=mono",
            "-f",
            "lavfi",
            "-i",
            "sine=f=300:d=3",
            "-f",
            "lavfi",
            "-i",
            "anoisesrc=d=10:a=0.004:r=44100",
            "-filter_complex",
            "[1:a]atrim=duration=4[s];[0:a][s][2:a]concat=n=3:v=0:a=1,volume=0.4[t];[t][3:a]amix=inputs=2:duration=first:normalize=0[o]",
            "-map",
            "[o]",
            "-ar",
            "44100",
        ],
        &wav,
    );
    session(&rig.data, "s_e", &[&wav]);
    let params = json!({ "format": "wav", "noiseStrength": "medium", "maxPause": 1, "loudness": "podcast" });
    let (_, body) = post(
        rig.port,
        "chat:editRecording",
        json!([{ "sessionId": "s_e", "path": wav, "params": params }]),
        Some(TOKEN),
    )
    .await;
    assert!(body.get("error").is_none(), "{body}");
    let r = reply(rig.port, "s_e").await;
    assert!(r.get("error").is_none(), "{r}");
    let e = &r["edited"];
    assert_eq!(e["steps"], json!(["denoise", "pauses", "loudness"]), "{e}");
    let after = e["afterSeconds"].as_f64().unwrap();
    assert!(after < 8.0 && after > 5.0, "shorter, not gutted: {e}");
    assert!((e["afterLufs"].as_f64().unwrap() + 16.0).abs() < 1.5, "normalized to -16 LUFS: {e}");

    let mp4 = rig.media.join("clip.mp4");
    ffmpeg_ok(
        &rig.ffmpeg,
        &[
            "-f",
            "lavfi",
            "-i",
            "testsrc=d=3:s=160x120:r=10",
            "-i",
            wav.to_str().unwrap(),
            "-t",
            "3",
            "-c:v",
            "mpeg4",
            "-c:a",
            "aac",
        ],
        &mp4,
    );
    session(&rig.data, "s_ev", &[&mp4]);
    let params = json!({ "shortenPauses": false, "loudness": "video" });
    let (_, body) = post(
        rig.port,
        "chat:editRecording",
        json!([{ "sessionId": "s_ev", "path": mp4, "params": params }]),
        Some(TOKEN),
    )
    .await;
    assert!(body.get("error").is_none(), "{body}");
    let r = reply(rig.port, "s_ev").await;
    assert_eq!(r["edited"]["video"], true, "{r}");
    assert!(r["audio"][0]["src"].as_str().unwrap().starts_with("data:video/mp4;base64,"));

    session(&rig.data, "s_ec", &[&wav]);
    let params = json!({ "denoise": false, "shortenPauses": false, "loudness": "none", "format": "wav" });
    let (_, body) = post(
        rig.port,
        "chat:editRecording",
        json!([{ "sessionId": "s_ec", "path": wav, "cuts": [[0.0, 2.0]], "params": params }]),
        Some(TOKEN),
    )
    .await;
    assert!(body.get("error").is_none(), "{body}");
    let r = reply(rig.port, "s_ec").await;
    assert!((r["edited"]["afterSeconds"].as_f64().unwrap() - 8.0).abs() < 0.3, "{r}");
}

/// The two-speaker sample the sherpa-onnx project publishes, fetched with `curl` and checked.
fn two_speakers(media: &Path) -> PathBuf {
    use sha2::{Digest, Sha256};
    let wav = media.join("2-two-speakers-en.wav");
    let got = std::process::Command::new("curl")
        .args(["-fsSL", "--retry", "3", "-o"])
        .arg(&wav)
        .arg(TWO_SPEAKERS_URL)
        .status()
        .expect("curl runs");
    assert!(got.success(), "could not download the two speaker sample");
    let sha: String = Sha256::digest(std::fs::read(&wav).unwrap()).iter().map(|b| format!("{b:02x}")).collect();
    assert_eq!(sha, TWO_SPEAKERS_SHA256, "the sample changed");
    wav
}

async fn transcribe(rig: &Rig) {
    let wav = two_speakers(&rig.media);
    session(&rig.data, "s_t", &[]);
    let params = json!({ "speakers": true, "speakerCount": 2, "timestamps": true, "transcriptFiles": "both", "transcribeLanguage": "en" });
    let (_, body) =
        post(rig.port, "chat:transcribe", json!([{ "sessionId": "s_t", "path": wav, "params": params }]), Some(TOKEN))
            .await;
    assert!(body.get("error").is_none(), "{body}");
    let r = reply(rig.port, "s_t").await;
    let t = &r["transcript"];
    assert_eq!(t["speakers"], 2, "{t}");
    assert!((t["duration"].as_f64().unwrap() - 34.0).abs() < 0.5, "{t}");
    let segments = t["segments"].as_array().unwrap();
    assert!(segments.len() >= 3, "{t}");
    assert!(segments.iter().all(|s| s["end"].as_f64() > s["start"].as_f64() && s["speaker"].is_string()), "{t}");
    let content = r["content"].as_str().unwrap().to_lowercase();
    assert!(
        content.contains("computer") && content.contains("speaker 1:") && content.contains("speaker 2:"),
        "{content}"
    );
    let srt = String::from_utf8(decode(t["files"][1]["src"].as_str().unwrap())).unwrap();
    assert!(srt.replace("\r\n", "\n").starts_with("1\n00:00:00,") && srt.contains(" --> "), "{srt}");

    // Compressed audio and a video go through the downloaded ffmpeg.
    let m4a = rig.media.join("talk.m4a");
    ffmpeg_ok(&rig.ffmpeg, &["-i", wav.to_str().unwrap(), "-c:a", "aac"], &m4a);
    let mp4 = rig.media.join("meeting.mp4");
    ffmpeg_ok(
        &rig.ffmpeg,
        &[
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=64x64:r=5:d=34",
            "-i",
            wav.to_str().unwrap(),
            "-c:v",
            "mpeg4",
            "-c:a",
            "aac",
            "-shortest",
        ],
        &mp4,
    );
    for (n, file) in [m4a, mp4].into_iter().enumerate() {
        let id = format!("s_tc{n}");
        session(&rig.data, &id, &[]);
        let off = json!({ "speakers": false, "timestamps": false, "transcriptFiles": "txt" });
        let (_, body) =
            post(rig.port, "chat:transcribe", json!([{ "sessionId": id, "path": file, "params": off }]), Some(TOKEN))
                .await;
        assert!(body.get("error").is_none(), "{file:?}: {body}");
        let r = reply(rig.port, &id).await;
        assert!(r["error"].is_null(), "{file:?}: {r}");
        let text = r["content"].as_str().unwrap().to_lowercase();
        assert!(text.contains("computer"), "{file:?}: {text}");
    }
}

async fn voice_over(rig: &Rig) {
    let video = rig.media.join("demo.mp4");
    ffmpeg_ok(
        &rig.ffmpeg,
        &[
            "-f",
            "lavfi",
            "-i",
            "testsrc=d=20:s=160x120:r=10",
            "-f",
            "lavfi",
            "-i",
            "sine=f=220:d=20",
            "-c:v",
            "mpeg4",
            "-c:a",
            "aac",
        ],
        &video,
    );
    session(&rig.data, "s_a", &[&video]);
    let script = "Welcome to the Models page. Everything that can answer, draw or speak lives here. Pick one and it is ready in the composer.";
    let params = json!({ "script": "mine", "originalSound": "lower", "subtitles": true, "voiceId": "kokoro:af_heart" });
    let (_, body) = post(
        rig.port,
        "chat:voiceOver",
        json!([{ "sessionId": "s_a", "path": video, "prompt": script, "params": params }]),
        Some(TOKEN),
    )
    .await;
    assert!(body.get("error").is_none(), "{body}");
    let r = reply(rig.port, "s_a").await;
    assert!(r.get("error").is_none(), "{r}");
    let v = &r["voiceOver"];
    assert_eq!(
        (v["engine"].as_str(), v["timing"].as_str(), v["format"].as_str()),
        (Some("kokoro"), Some("continuous"), Some("mp4")),
        "{v}"
    );
    assert_eq!(v["didNotFit"], json!([]), "{v}");
    assert!((v["afterLufs"].as_f64().unwrap() + 14.0).abs() < 1.5, "normalized to -14 LUFS: {v}");
    let out = rig.media.join("out.mp4");
    std::fs::write(&out, decode(r["audio"][0]["src"].as_str().unwrap())).unwrap();
    let listing = probe(&rig.ffmpeg, &out);
    assert!(listing.contains("Video: mpeg4"), "the picture is copied: {listing}");
    assert!(listing.contains("Audio: aac") && listing.contains("Subtitle: mov_text"), "{listing}");
    assert!((seconds(&listing) - 20.0).abs() < 0.5, "{listing}");
    let srt = String::from_utf8(decode(v["files"][0]["src"].as_str().unwrap())).unwrap();
    assert!(srt.contains("Models page"), "{srt}");

    // Is Kokoro's own speech intelligible to Whisper here, before it is mixed into a video?
    let said = narrate(rig, "s_kz", script, json!({"format": "wav", "voiceId": "kokoro:af_heart"})).await;
    let said_wav = rig.media.join("said.wav");
    std::fs::write(&said_wav, decode(said["audio"][0]["src"].as_str().unwrap())).unwrap();
    session(&rig.data, "s_kt", &[]);
    let off = json!({ "speakers": false, "timestamps": false, "transcriptFiles": "txt", "transcribeLanguage": "en" });
    let (_, body) = post(
        rig.port,
        "chat:transcribe",
        json!([{ "sessionId": "s_kt", "path": said_wav, "params": off }]),
        Some(TOKEN),
    )
    .await;
    assert!(body.get("error").is_none(), "{body}");
    let heard = reply(rig.port, "s_kt").await;
    eprintln!("Kokoro WAV heard as: {}", heard["content"]);
    let listing = probe(&rig.ffmpeg, &out);
    eprintln!("result file: {listing}");
    if let Some(keep) = std::env::var_os("NEKKO_VOICE_E2E_KEEP").map(PathBuf::from) {
        std::fs::create_dir_all(&keep).unwrap();
        for f in [&out, &said_wav] {
            let _ = std::fs::copy(f, keep.join(f.file_name().unwrap()));
        }
    }
    // Transcribe alone reads the result's speech, so a failure below is in Voice over's own path.
    session(&rig.data, "s_bt", &[]);
    let off = json!({ "speakers": false, "timestamps": false, "transcriptFiles": "txt", "transcribeLanguage": "en" });
    let (_, body) =
        post(rig.port, "chat:transcribe", json!([{ "sessionId": "s_bt", "path": out, "params": off }]), Some(TOKEN))
            .await;
    assert!(body.get("error").is_none(), "{body}");
    let heard = reply(rig.port, "s_bt").await;
    let loud = std::process::Command::new(&rig.ffmpeg)
        .args(["-hide_banner", "-nostats", "-i"])
        .arg(&out)
        .args(["-af", "volumedetect", "-vn", "-f", "null", "-"])
        .output()
        .unwrap();
    let loud =
        String::from_utf8_lossy(&loud.stderr).lines().filter(|l| l.contains("volume")).collect::<Vec<_>>().join("; ");
    assert!(
        heard["content"].as_str().is_some_and(|t| t.to_lowercase().contains("models")),
        "transcribe of the result: {heard} ({loud})"
    );

    // No script: read the speech in the result back, each line at its own start.
    session(&rig.data, "s_b", &[&out]);
    let params = json!({ "script": "mine", "originalSound": "mute", "subtitles": true, "voiceId": "kokoro:bf_emma", "transcribeLanguage": "en" });
    let (_, body) =
        post(rig.port, "chat:voiceOver", json!([{ "sessionId": "s_b", "path": out, "params": params }]), Some(TOKEN))
            .await;
    assert!(body.get("error").is_none(), "{body}");
    let r = reply(rig.port, "s_b").await;
    assert!(r.get("error").is_none(), "{r}");
    let v = &r["voiceOver"];
    assert_eq!((v["from"].as_str(), v["timing"].as_str()), (Some("speech"), Some("matched")), "{v}");
    let lines = v["lines"].as_array().unwrap();
    let text = lines.iter().map(|l| l["text"].as_str().unwrap()).collect::<Vec<_>>().join(" ").to_lowercase();
    assert!(text.contains("models") && text.contains("composer"), "{text}");

    // A picture the container cannot hold is converted with an H.264 encoder this machine can run.
    let odd = rig.media.join("odd.mp4");
    ffmpeg_ok(&rig.ffmpeg, &["-f", "lavfi", "-i", "testsrc=d=6:s=160x120:r=10", "-c:v", "mjpeg"], &odd);
    session(&rig.data, "s_o", &[&odd]);
    let params = json!({ "script": "mine", "originalSound": "keep", "subtitles": false, "voiceId": "kokoro:am_michael", "format": "wav" });
    let (_, body) = post(
        rig.port,
        "chat:voiceOver",
        json!([{ "sessionId": "s_o", "path": odd, "prompt": "A short line.", "params": params }]),
        Some(TOKEN),
    )
    .await;
    assert!(body.get("error").is_none(), "{body}");
    let r = reply(rig.port, "s_o").await;
    assert!(r.get("error").is_none(), "{r}");
    let converted = rig.media.join("odd-out.mp4");
    std::fs::write(&converted, decode(r["audio"][0]["src"].as_str().unwrap())).unwrap();
    let listing = probe(&rig.ffmpeg, &converted);
    assert!(listing.contains("Video: h264"), "{} {listing}", r["voiceOver"]["encoder"]);

    // A recording gets a recording back.
    let tone = rig.media.join("tone.wav");
    ffmpeg_ok(&rig.ffmpeg, &["-f", "lavfi", "-i", "sine=f=330:d=6"], &tone);
    session(&rig.data, "s_r", &[&tone]);
    let (_, body) = post(
        rig.port,
        "chat:voiceOver",
        json!([{ "sessionId": "s_r", "path": tone, "prompt": "Over a tone.", "params": params }]),
        Some(TOKEN),
    )
    .await;
    assert!(body.get("error").is_none(), "{body}");
    let r = reply(rig.port, "s_r").await;
    assert_eq!(r["voiceOver"]["video"], false, "{r}");
}

async fn convert(rig: &Rig) {
    // Two different Kokoro voices say the same thing: the target's clip, and the recording to convert.
    let text = "The quick brown fox jumps over the lazy dog. We are testing whether one voice can sound like another voice. Please speak clearly and keep a steady pace for the whole sentence, then pause and continue with a little more speech.";
    let target = narrate(rig, "s_ct", text, json!({"format": "wav", "voiceId": "kokoro:am_michael"})).await;
    let target_path = rig.media.join("target.wav");
    std::fs::write(&target_path, decode(target["audio"][0]["src"].as_str().unwrap())).unwrap();
    let source = narrate(rig, "s_cs", text, json!({"format": "wav", "voiceId": "kokoro:af_heart"})).await;
    let talk = rig.media.join("talk.wav");
    std::fs::write(&talk, decode(source["audio"][0]["src"].as_str().unwrap())).unwrap();

    let (_, status) = post(rig.port, "voice:convertVoices", json!([]), Some(TOKEN)).await;
    assert_eq!((status["openvoice"].as_bool(), status["ffmpeg"].as_bool()), (Some(true), Some(true)), "{status}");
    let consent = json!({ "basis": "permission", "speaker": "A friend" });
    let clip = json!({ "path": target_path });
    let (_, voice) = post(
        rig.port,
        "voice:voiceMake",
        json!([{ "name": "Michael", "clip": clip, "consent": consent }]),
        Some(TOKEN),
    )
    .await;
    assert!(voice.get("error").is_none(), "{voice}");
    let id = voice["id"].as_str().unwrap().to_string();

    session(&rig.data, "s_c", &[]);
    let params = json!({ "voiceId": id, "format": "wav", "task": "convert" });
    let (_, body) =
        post(rig.port, "chat:convert", json!([{ "sessionId": "s_c", "path": talk, "params": params }]), Some(TOKEN))
            .await;
    assert!(body.get("error").is_none(), "{body}");
    let r = reply(rig.port, "s_c").await;
    assert!(r.get("error").is_none(), "{r}");
    assert_eq!(r["spoken"]["engine"], "openvoice", "{r}");
    let src = r["audio"][0]["src"].as_str().unwrap();
    assert!(src.starts_with("data:audio/wav;base64,") && src.len() > 100_000, "{}", src.len());

    // A video keeps its picture and gets the new sound, saved beside the source.
    let video = rig.media.join("clip.mp4");
    ffmpeg_ok(
        &rig.ffmpeg,
        &[
            "-f",
            "lavfi",
            "-i",
            "color=c=blue:s=160x120:d=12:r=10",
            "-i",
            talk.to_str().unwrap(),
            "-c:v",
            "mpeg4",
            "-c:a",
            "aac",
            "-shortest",
        ],
        &video,
    );
    session(&rig.data, "s_cv", &[]);
    let params = json!({ "voiceId": id, "format": "mp3", "task": "convert" });
    let (_, body) =
        post(rig.port, "chat:convert", json!([{ "sessionId": "s_cv", "path": video, "params": params }]), Some(TOKEN))
            .await;
    assert!(body.get("error").is_none(), "{body}");
    let r = reply(rig.port, "s_cv").await;
    assert_eq!(r["spoken"]["convert"]["kind"], "video", "{r}");
    let out = PathBuf::from(r["spoken"]["convert"]["path"].as_str().unwrap());
    assert!(out.is_file(), "{out:?}");
    let listing = probe(&rig.ffmpeg, &out);
    assert!(listing.contains("Video: mpeg4") && listing.contains("Audio: aac"), "{listing}");

    let (_, body) = post(rig.port, "voice:voiceDelete", json!([id]), Some(TOKEN)).await;
    assert!(body.get("error").is_none(), "{body}");
}
