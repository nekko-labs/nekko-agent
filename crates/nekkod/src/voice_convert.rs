//! Voice Convert: change the voice in a recording to another voice, on this
//! computer, with the OpenVoice V2 tone-colour converter (MIT, the `openvoice`
//! pack, openvoice_pack.rs). Nothing leaves the machine.
//!
//! - **Voices to convert to** are Kokoro's (a short reference clip is
//!   synthesised once and its embedding cached) and the ones a person makes
//!   (`voice:voiceMake`). Making a voice needs a consent statement confirmed
//!   first; the consent (who, when, the statement's text, the clip's hash) is
//!   stored beside the voice in `<machine>/voice-library/<id>/voice.json`.
//!   Deleting a voice removes its folder: clip, embedding and consent.
//! - **A Convert turn** (`chat:convert`) decodes the attached recording or video
//!   with ffmpeg (a separate program), runs the converter in the pack's Python
//!   as a subprocess that prints JSON lines, encodes the asked file type (a video
//!   keeps its picture and gets the new sound), and replies with a line naming
//!   the source and the voice. Long recordings are converted in chunks cut at
//!   quiet points; Stop kills the converter.

use crate::openvoice_pack::OpenVoice;
use crate::routes::Ctx;
use crate::voice_packs::{Ffmpeg, VoicePacks, find_file};
use base64::Engine;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};

pub const CHANNELS: &[&str] =
    &["chat:convert", "voice:convertVoices", "voice:voiceMake", "voice:voiceRename", "voice:voiceDelete"];

/// The longest clip a voice is made from, and the longest recording converted.
const MAX_CLIP_BYTES: usize = 200 * 1024 * 1024;
const MAX_INPUT_BYTES: u64 = 8 * 1024 * 1024 * 1024;
/// A result up to this size travels inside the chat; a larger one is saved
/// beside the source and the reply points to it.
const INLINE_LIMIT: usize = 25 * 1024 * 1024;
const MAX_NAME: usize = 60;
/// What Kokoro says to make its reference clip (Aesop, public domain).
const KOKORO_PASSAGE: &str = "The North Wind and the Sun were disputing which was the stronger, when a traveller came along wrapped in a warm cloak. They agreed that the one who first succeeded in making the traveller take his cloak off should be considered stronger than the other.";

/// What a person confirms before a voice is made. The text stored with the
/// voice is this text, chosen by the daemon from the id the app sends, so a
/// record always holds the words that were shown.
pub const CONSENT: &[(&str, &str, &str)] = &[
    ("own", "own-voice-v1", "This is my own voice."),
    (
        "permission",
        "permission-v1",
        "I have the permission of the person whose voice this is to make a copy of it and use it.",
    ),
];

fn consent_of(basis: &str) -> Option<(&'static str, &'static str)> {
    CONSENT.iter().find(|(b, _, _)| *b == basis).map(|(_, id, text)| (*id, *text))
}

fn sha_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

/// A voice id is `voice_` and base-36 digits, so it can never name another folder.
pub fn valid_voice_id(id: &str) -> bool {
    id.strip_prefix("voice_").is_some_and(|r| {
        !r.is_empty() && r.len() <= 24 && r.bytes().all(|c| c.is_ascii_digit() || c.is_ascii_lowercase())
    })
}

fn clean_name(name: &str) -> Result<String, String> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        return Err("Give the voice a name.".into());
    }
    if name.chars().count() > MAX_NAME {
        return Err(format!("Keep the name under {MAX_NAME} characters."));
    }
    Ok(name)
}

/// The consent a person confirmed, as stored: who confirmed it, when, the
/// statement's own words and the clip's hash.
pub fn consent_record(
    basis: &str,
    speaker: &str,
    confirmed_by: &str,
    at: u64,
    clip_sha256: &str,
) -> Result<Value, String> {
    let (statement_id, statement) =
        consent_of(basis).ok_or("Confirm that this is your voice, or that you have the speaker's permission.")?;
    let speaker = speaker.split_whitespace().collect::<Vec<_>>().join(" ");
    if basis == "permission" && speaker.is_empty() {
        return Err("Say whose voice this is.".into());
    }
    if speaker.chars().count() > MAX_NAME {
        return Err(format!("Keep the speaker's name under {MAX_NAME} characters."));
    }
    Ok(json!({
        "basis": basis,
        "speaker": if basis == "own" { Value::Null } else { json!(speaker) },
        "confirmedBy": confirmed_by,
        "at": at,
        "statementId": statement_id,
        "statement": statement,
        "clipSha256": clip_sha256,
    }))
}

/// The computer's account name, for "who confirmed".
fn account_name() -> String {
    ["USER", "USERNAME", "LOGNAME"]
        .iter()
        .find_map(|k| std::env::var(k).ok().filter(|v| !v.trim().is_empty()))
        .unwrap_or_else(|| "unknown".into())
}

/// The voices a person made, one folder each: `voice.json` (name, clip, consent),
/// `reference.wav` (the clip as 22 kHz mono) and the embedding.
pub struct Library {
    dir: PathBuf,
}

/// Name of the embedding file for an OpenVoice version: a new pin extracts again.
fn embedding_name(version: &str) -> String {
    format!("embedding-{}.se", &sha_hex(version.as_bytes())[..8])
}

impl Library {
    pub fn new(dir: PathBuf) -> Self {
        Library { dir }
    }

    pub fn voice_dir(&self, id: &str) -> Option<PathBuf> {
        valid_voice_id(id).then(|| self.dir.join(id))
    }

    pub fn list(&self) -> Vec<Value> {
        let mut voices: Vec<Value> = std::fs::read_dir(&self.dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| valid_voice_id(&e.file_name().to_string_lossy()))
            .filter_map(|e| std::fs::read(e.path().join("voice.json")).ok())
            .filter_map(|b| serde_json::from_slice::<Value>(&b).ok())
            .collect();
        voices.sort_by_key(|v| std::cmp::Reverse(v["createdAt"].as_u64().unwrap_or(0)));
        voices
    }

    pub fn get(&self, id: &str) -> Option<Value> {
        let dir = self.voice_dir(id)?;
        serde_json::from_slice(&std::fs::read(dir.join("voice.json")).ok()?).ok()
    }

    pub fn rename(&self, id: &str, name: &str) -> Result<Value, String> {
        let name = clean_name(name)?;
        let mut voice = self.get(id).ok_or("That voice no longer exists.")?;
        voice["name"] = json!(name);
        let dir = self.voice_dir(id).ok_or("That voice no longer exists.")?;
        std::fs::write(dir.join("voice.json"), serde_json::to_vec_pretty(&voice).unwrap_or_default())
            .map_err(|e| e.to_string())?;
        Ok(voice)
    }

    /// Remove the voice: its clip, embedding and consent record.
    pub fn delete(&self, id: &str) -> Result<(), String> {
        let dir = self.voice_dir(id).ok_or("That voice no longer exists.")?;
        if !dir.is_dir() {
            return Err("That voice no longer exists.".into());
        }
        std::fs::remove_dir_all(dir).map_err(|e| format!("Could not remove the voice: {e}"))
    }

    /// Put a finished voice folder in place (`staged` holds voice.json,
    /// reference.wav and the embedding).
    pub fn adopt(&self, id: &str, staged: &Path) -> Result<(), String> {
        let dir = self.voice_dir(id).ok_or("Bad voice id.")?;
        std::fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        std::fs::rename(staged, dir).map_err(|e| e.to_string())
    }

    pub fn staging(&self, id: &str) -> PathBuf {
        self.dir.join(format!(".{id}-new"))
    }

    fn kokoro_dir(&self, key: &str) -> PathBuf {
        self.dir.join("kokoro").join(key)
    }
}

async fn exec(program: &Path, args: &[String]) -> Result<std::process::Output, String> {
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args).kill_on_drop(true).stdin(Stdio::null());
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.output().await.map_err(|e| format!("Could not run {}: {e}", program.display()))
}

fn path_arg(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

/// ffmpeg arguments that decode any recording or video's sound to 22.05 kHz mono
/// 16-bit WAV (what the converter reads), at most `limit_secs` long when given.
pub fn decode_args(input: &Path, out: &Path, limit_secs: Option<u32>) -> Vec<String> {
    let mut args: Vec<String> =
        ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i"].map(String::from).to_vec();
    args.push(path_arg(input));
    if let Some(s) = limit_secs {
        args.extend(["-t".to_string(), s.to_string()]);
    }
    args.extend(["-vn", "-map", "0:a:0", "-ac", "1", "-ar", "22050", "-c:a", "pcm_s16le"].map(String::from));
    args.push(path_arg(out));
    args
}

/// What `ffmpeg -i file` says about a file: whether it has a picture and sound,
/// and how long it runs.
#[derive(Debug, Clone, PartialEq)]
pub struct Probe {
    pub video: bool,
    pub audio: bool,
    pub seconds: Option<f64>,
}

pub fn parse_probe(stderr: &str) -> Probe {
    let mut p = Probe { video: false, audio: false, seconds: None };
    for line in stderr.lines() {
        let t = line.trim();
        if let Some(rest) = t.strip_prefix("Duration: ") {
            let clock = rest.split(',').next().unwrap_or("");
            let parts: Vec<f64> = clock.split(':').filter_map(|x| x.trim().parse().ok()).collect();
            if let [h, m, s] = parts[..] {
                p.seconds = Some(h * 3600.0 + m * 60.0 + s);
            }
        } else if t.starts_with("Stream #") {
            if t.contains(": Video:") && !t.contains("(attached pic)") {
                p.video = true;
            } else if t.contains(": Audio:") {
                p.audio = true;
            }
        }
    }
    p
}

/// The container a converted video is written in: the source's when it holds
/// AAC, else Matroska.
pub fn video_container(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
        "mp4" => "mp4",
        "m4v" => "m4v",
        "mov" => "mov",
        _ => "mkv",
    }
}

/// ffmpeg arguments that keep `video`'s picture untouched and lay `sound` (the
/// converted WAV) under it, ending with the shorter of the two.
pub fn mux_args(video: &Path, sound: &Path, out: &Path, container: &str) -> Vec<String> {
    let mut args: Vec<String> =
        ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i"].map(String::from).to_vec();
    args.push(path_arg(video));
    args.push("-i".into());
    args.push(path_arg(sound));
    args.extend(
        ["-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-shortest"]
            .map(String::from),
    );
    if matches!(container, "mp4" | "m4v" | "mov") {
        args.extend(["-movflags", "+faststart"].map(String::from));
    }
    args.push(path_arg(out));
    args
}

/// What the converter prints, one JSON object per line.
#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    Progress { stage: String, done: u64, total: u64 },
    Done(Value),
    Error(String),
}

pub fn parse_event(line: &str) -> Option<Event> {
    let v: Value = serde_json::from_str(line.trim()).ok()?;
    match v.get("event")?.as_str()? {
        "progress" => Some(Event::Progress {
            stage: v["stage"].as_str().unwrap_or("").to_string(),
            done: v["done"].as_u64().unwrap_or(0),
            total: v["total"].as_u64().unwrap_or(1).max(1),
        }),
        "done" => Some(Event::Done(v)),
        "error" => Some(Event::Error(v["message"].as_str().unwrap_or("The converter stopped.").to_string())),
        _ => None,
    }
}

/// The progress line a person reads.
pub fn progress_label(stage: &str, done: u64, total: u64) -> String {
    match (stage, total) {
        ("loading", _) => "Loading the voice model…".into(),
        (_, 1) => "Converting the voice…".into(),
        _ => format!("Converting part {} of {total}…", (done + 1).min(total)),
    }
}

/// Run the converter: `args` after the root (`embed a.wav o.se`, `convert ...`).
/// `on_event` hears each progress line; the result is the `done` object or the
/// converter's own reason. Dropping the future kills the process.
pub async fn run_converter(
    ov: &OpenVoice,
    args: &[String],
    on_event: &(dyn Fn(&Event) + Send + Sync),
) -> Result<Value, String> {
    let (program, all) = ov.command(args);
    let mut cmd = tokio::process::Command::new(&program);
    cmd.args(&all).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    for (k, _) in std::env::vars_os().filter(|(k, _)| k.to_string_lossy().to_ascii_uppercase().starts_with("PYTHON")) {
        cmd.env_remove(k);
    }
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().map_err(|e| format!("The voice converter could not start: {e}"))?;
    let stdout = child.stdout.take().ok_or("The voice converter has no output.")?;
    let mut stderr = child.stderr.take().ok_or("The voice converter has no output.")?;
    let err_task = tokio::spawn(async move {
        let mut text = String::new();
        let mut buf = vec![0u8; 4096];
        while let Ok(n) = stderr.read(&mut buf).await {
            if n == 0 {
                break;
            }
            if text.len() < 16_384 {
                text.push_str(&String::from_utf8_lossy(&buf[..n]));
            }
        }
        text
    });
    let mut lines = BufReader::new(stdout).lines();
    let (mut done, mut error) = (None, None);
    while let Ok(Some(line)) = lines.next_line().await {
        match parse_event(&line) {
            Some(Event::Done(v)) => done = Some(v),
            Some(Event::Error(e)) => error = Some(e),
            Some(ev) => on_event(&ev),
            None => {}
        }
    }
    let status = child.wait().await.map_err(|e| e.to_string())?;
    let stderr = err_task.await.unwrap_or_default();
    match (done, error) {
        (Some(v), _) if status.success() => Ok(v),
        (_, Some(e)) => Err(e),
        _ => {
            let last = stderr.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("it stopped without saying why");
            Err(format!("The voice converter stopped: {last}"))
        }
    }
}

/// Everything Convert needs besides the recording.
struct Tools {
    openvoice: OpenVoice,
    ffmpeg: Ffmpeg,
}

fn tools(packs: &VoicePacks) -> Result<Tools, String> {
    let openvoice =
        packs.openvoice().ok_or("Voice conversion is not installed. Get OpenVoice in the voice row first.")?;
    let ffmpeg = packs.ffmpeg().ok_or(
        "Convert needs ffmpeg to read recordings. Get the ffmpeg download in Settings > Voice downloads, or choose your own.",
    )?;
    Ok(Tools { openvoice, ffmpeg })
}

/// Decode `input` to the converter's WAV; `limit` caps its length in seconds.
async fn decode(ff: &Ffmpeg, input: &Path, out: &Path, limit: Option<u32>) -> Result<(), String> {
    let done = exec(&ff.bin, &decode_args(input, out, limit)).await?;
    if !done.status.success() || !out.is_file() {
        let why = String::from_utf8_lossy(&done.stderr);
        let last = why.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("");
        return Err(if last.contains("matches no streams") || last.contains("Stream map") {
            "There is no sound in that file.".into()
        } else if last.is_empty() {
            "That file could not be read as a recording.".into()
        } else {
            format!("That file could not be read as a recording: {last}")
        });
    }
    Ok(())
}

/// Learn the voice in `reference` (a 22 kHz mono WAV) into `embedding`.
async fn embed(
    ov: &OpenVoice,
    reference: &Path,
    embedding: &Path,
    on_event: &(dyn Fn(&Event) + Send + Sync),
) -> Result<f64, String> {
    let done = run_converter(ov, &["embed".into(), path_arg(reference), path_arg(embedding)], on_event).await?;
    Ok(done["speech_seconds"].as_f64().unwrap_or(0.0))
}

/// The embedding for the folder's `reference.wav`, extracted when this OpenVoice
/// version has not yet (older embeddings are removed).
async fn ensure_embedding(
    ov: &OpenVoice,
    version: &str,
    dir: &Path,
    on_event: &(dyn Fn(&Event) + Send + Sync),
) -> Result<PathBuf, String> {
    let file = dir.join(embedding_name(version));
    if file.is_file() {
        return Ok(file);
    }
    embed(ov, &dir.join("reference.wav"), &file, on_event).await?;
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let n = e.file_name().to_string_lossy().into_owned();
        if n.starts_with("embedding-") && n.ends_with(".se") && e.path() != file {
            let _ = std::fs::remove_file(e.path());
        }
    }
    Ok(file)
}

/// Synthesise Kokoro's reference clip for `key` once (22 kHz mono WAV).
async fn kokoro_reference(packs: &VoicePacks, ff: &Ffmpeg, lib: &Library, key: &str) -> Result<PathBuf, String> {
    let dir = lib.kokoro_dir(key);
    let reference = dir.join("reference.wav");
    if reference.is_file() {
        return Ok(dir);
    }
    let kokoro = packs
        .kokoro()
        .ok_or("Kokoro voices are not installed. Get them in the voice row, or pick one of your own voices.")?;
    let voice =
        crate::voice_packs::KOKORO_VOICES.iter().find(|v| v.key == key).ok_or("There is no such Kokoro voice.")?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let raw = dir.join("raw.wav");
    let mut args = kokoro.args(voice, 1.0, &raw);
    args.push(KOKORO_PASSAGE.to_string());
    let done = exec(&kokoro.bin, &args).await?;
    if !done.status.success() || !raw.is_file() {
        return Err(format!(
            "Kokoro could not speak its sample: {}",
            String::from_utf8_lossy(&done.stderr).lines().last().unwrap_or("")
        ));
    }
    decode(ff, &raw, &reference, None).await?;
    let _ = std::fs::remove_file(raw);
    Ok(dir)
}

/// What a voice id points at, ready for the converter.
struct Target {
    /// Folder holding `reference.wav` and the embeddings.
    dir: PathBuf,
    /// How the reply names it.
    name: String,
}

async fn resolve_target(
    packs: &VoicePacks,
    t: &Tools,
    lib: &Library,
    id: &str,
    on_event: &(dyn Fn(&Event) + Send + Sync),
) -> Result<(Target, PathBuf), String> {
    let version = crate::openvoice_pack::VERSION.to_string();
    if let Some(key) = id.strip_prefix("kokoro:") {
        let v =
            crate::voice_packs::KOKORO_VOICES.iter().find(|v| v.key == key).ok_or("There is no such Kokoro voice.")?;
        let dir = kokoro_reference(packs, &t.ffmpeg, lib, key).await?;
        let se = ensure_embedding(&t.openvoice, &version, &dir, on_event).await?;
        return Ok((Target { dir, name: format!("{} (Kokoro)", v.name) }, se));
    }
    let voice = lib.get(id).ok_or("That voice no longer exists. Pick another one.")?;
    let dir = lib.voice_dir(id).ok_or("That voice no longer exists. Pick another one.")?;
    let se = ensure_embedding(&t.openvoice, &version, &dir, on_event).await?;
    Ok((Target { dir, name: voice["name"].as_str().unwrap_or("your voice").to_string() }, se))
}

/// `voice:convertVoices`: the voices made here, the consent statements, and what is ready.
pub fn voices_status(packs: &VoicePacks) -> Value {
    let lib = Library::new(packs.library_dir());
    json!({
        "voices": lib.list().into_iter().map(public_voice).collect::<Vec<_>>(),
        "consent": CONSENT.iter().map(|(basis, _, text)| json!({ "basis": basis, "statement": text })).collect::<Vec<_>>(),
        "openvoice": packs.openvoice().is_some(),
        "ffmpeg": packs.ffmpeg().is_some(),
    })
}

/// A voice as the app sees it: no folder paths.
fn public_voice(v: Value) -> Value {
    json!({
        "id": v["id"], "name": v["name"], "createdAt": v["createdAt"],
        "locale": "mine", "engine": "mine",
        "speechSeconds": v["speechSeconds"],
        "consent": { "basis": v["consent"]["basis"], "speaker": v["consent"]["speaker"], "at": v["consent"]["at"], "statement": v["consent"]["statement"] },
    })
}

/// The clip's bytes and name from `{ path }` or `{ base64, name }`.
fn clip_of(opts: &Value) -> Result<(Vec<u8>, String), String> {
    let clip = opts.get("clip").ok_or("Record or choose a clip of the voice first.")?;
    if let Some(path) = clip.get("path").and_then(Value::as_str) {
        let meta = std::fs::metadata(path).map_err(|_| "That file could not be opened.".to_string())?;
        if meta.len() as usize > MAX_CLIP_BYTES {
            return Err("That clip is too large. Use a few minutes of one person speaking.".into());
        }
        let bytes = std::fs::read(path).map_err(|_| "That file could not be opened.".to_string())?;
        let name =
            Path::new(path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "clip".into());
        return Ok((bytes, name));
    }
    let data = clip.get("base64").and_then(Value::as_str).ok_or("Record or choose a clip of the voice first.")?;
    if data.len() > MAX_CLIP_BYTES * 4 / 3 + 8 {
        return Err("That clip is too large. Use a few minutes of one person speaking.".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|_| "That recording could not be read.".to_string())?;
    Ok((bytes, clip.get("name").and_then(Value::as_str).unwrap_or("recording").to_string()))
}

/// `voice:voiceMake({ name, clip, consent: { basis, speaker } })`: nothing is
/// decoded or extracted until the consent is valid.
pub async fn make_voice(packs: &VoicePacks, opts: &Value) -> Result<Value, String> {
    let name = clean_name(opts.get("name").and_then(Value::as_str).unwrap_or(""))?;
    let consent = opts.get("consent").cloned().unwrap_or(Value::Null);
    let basis = consent.get("basis").and_then(Value::as_str).unwrap_or("");
    let speaker = consent.get("speaker").and_then(Value::as_str).unwrap_or("");
    // Checked before the clip is touched: the record needs the hash, so validate with a placeholder first.
    consent_record(basis, speaker, "check", 0, "check")?;
    let t = tools(packs)?;
    let (bytes, clip_name) = clip_of(opts)?;
    if bytes.is_empty() {
        return Err("That clip is empty.".into());
    }
    let clip_sha = sha_hex(&bytes);
    let now = nekko_js::now_ms();
    let record = consent_record(basis, speaker, &account_name(), now, &clip_sha)?;
    let lib = Library::new(packs.library_dir());
    let id = format!("voice_{}", crate::voice_turns::base36(now));
    let staged = lib.staging(&id);
    let _ = std::fs::remove_dir_all(&staged);
    std::fs::create_dir_all(&staged).map_err(|e| e.to_string())?;
    let work = tempfile::tempdir().map_err(|e| e.to_string())?;
    let result = async {
        let input = work.path().join("clip.bin");
        std::fs::write(&input, &bytes).map_err(|e| e.to_string())?;
        // At most five minutes of the clip is kept: enough to learn a voice, little to store.
        decode(&t.ffmpeg, &input, &staged.join("reference.wav"), Some(300)).await?;
        let version = crate::openvoice_pack::VERSION.to_string();
        let seconds =
            embed(&t.openvoice, &staged.join("reference.wav"), &staged.join(embedding_name(&version)), &|_| {}).await?;
        let voice = json!({
            "id": id, "name": name, "createdAt": now, "speechSeconds": (seconds * 10.0).round() / 10.0,
            "clip": { "name": clip_name, "sha256": clip_sha, "bytes": bytes.len() },
            "consent": record,
        });
        std::fs::write(staged.join("voice.json"), serde_json::to_vec_pretty(&voice).unwrap_or_default())
            .map_err(|e| e.to_string())?;
        lib.adopt(&id, &staged)?;
        Ok::<Value, String>(voice)
    }
    .await;
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&staged);
    }
    result.map(public_voice)
}

fn media_kind(path: &Path) -> &'static str {
    match path.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).as_deref() {
        Some("mp4" | "mov" | "m4v" | "webm" | "mkv" | "avi") => "video",
        _ => "audio",
    }
}

/// A file name beside `source` for the converted result that does not overwrite anything.
pub fn sibling_name(source: &Path, voice: &str, ext: &str, taken: &dyn Fn(&Path) -> bool) -> PathBuf {
    let stem = source.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "recording".into());
    // Only what a file name cannot hold is replaced; `..` never survives.
    let mut safe: String =
        voice.chars().map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { '-' } else { c }).collect();
    while safe.contains("..") {
        safe = safe.replace("..", "-");
    }
    let dir = source.parent().unwrap_or(Path::new("."));
    let mut n = 1;
    loop {
        let suffix = if n == 1 { String::new() } else { format!(" {n}") };
        let candidate = dir.join(format!("{stem} - {}{suffix}.{ext}", safe.trim()));
        if !taken(&candidate) {
            return candidate;
        }
        n += 1;
    }
}

/// What a finished conversion became.
pub struct Converted {
    pub mime: &'static str,
    pub format: &'static str,
    pub kind: &'static str,
    /// The recording itself when it is small enough to live in the chat.
    pub bytes: Option<Vec<u8>>,
    /// Where it was saved when it is not inline (beside the source).
    pub path: Option<PathBuf>,
    pub seconds: Option<f64>,
    pub chunks: u64,
    pub device: String,
}

fn mime_of_ext(ext: &str) -> &'static str {
    match ext {
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        _ => "audio/mp4",
    }
}

/// The whole conversion of one file; `step` hears what is happening.
async fn convert_file(
    packs: &VoicePacks,
    source: &Path,
    voice_id: &str,
    asked: &'static str,
    step: &(dyn Fn(String) + Send + Sync),
) -> Result<(Converted, String), String> {
    let t = tools(packs)?;
    let meta =
        std::fs::metadata(source).map_err(|_| "That file could not be opened. It may have moved.".to_string())?;
    if !meta.is_file() {
        return Err("Attach a recording or a video file.".into());
    }
    if meta.len() > MAX_INPUT_BYTES {
        return Err("That file is too large to convert.".into());
    }
    let work = tempfile::tempdir().map_err(|e| e.to_string())?;
    let lib = Library::new(packs.library_dir());
    let on_event = |ev: &Event| {
        if let Event::Progress { stage, done, total } = ev {
            step(progress_label(stage, *done, *total));
        }
    };
    step("Reading the recording…".into());
    let probed =
        exec(&t.ffmpeg.bin, &["-hide_banner".into(), "-nostdin".into(), "-i".into(), path_arg(source)]).await?;
    let probe = parse_probe(&String::from_utf8_lossy(&probed.stderr));
    if !probe.audio {
        return Err("There is no sound in that file.".into());
    }
    let input = work.path().join("source.wav");
    decode(&t.ffmpeg, source, &input, None).await?;
    step("Getting the voice ready…".into());
    let (target, se) = resolve_target(packs, &t, &lib, voice_id, &on_event).await?;
    let _ = &target.dir;
    let out_wav = work.path().join("converted.wav");
    let done = run_converter(
        &t.openvoice,
        &["convert".into(), path_arg(&input), path_arg(&se), path_arg(&out_wav)],
        &on_event,
    )
    .await?;
    let seconds = done["seconds"].as_f64();
    let chunks = done["chunks"].as_u64().unwrap_or(1);
    let device = done["device"].as_str().unwrap_or("cpu").to_string();
    let wav = std::fs::read(&out_wav).map_err(|_| "The converter wrote no recording.".to_string())?;
    let ext = source.extension().map(|e| e.to_string_lossy().into_owned()).unwrap_or_default();
    let converted = if probe.video && media_kind(source) == "video" {
        step("Putting the new sound under the picture…".into());
        let container = video_container(&ext);
        let out = sibling_name(source, &target.name, container, &|p| p.exists());
        let tmp = work.path().join(format!("muxed.{container}"));
        let muxed = exec(&t.ffmpeg.bin, &mux_args(source, &out_wav, &tmp, container)).await?;
        if !muxed.status.success() || !tmp.is_file() {
            let why = String::from_utf8_lossy(&muxed.stderr);
            return Err(format!(
                "The video could not be put back together: {}",
                why.lines().last().unwrap_or("").trim()
            ));
        }
        std::fs::copy(&tmp, &out).map_err(|e| format!("Could not save the converted video: {e}"))?;
        Converted {
            mime: mime_of_ext(container),
            format: container_static(container),
            kind: "video",
            bytes: None,
            path: Some(out),
            seconds,
            chunks,
            device,
        }
    } else {
        step("Writing the file…".into());
        let (bytes, format) = crate::voice_turns::encode(&wav, asked, work.path(), Some(&t.ffmpeg)).await;
        if bytes.len() <= INLINE_LIMIT {
            Converted {
                mime: crate::voice_turns::mime_of(format),
                format,
                kind: "audio",
                bytes: Some(bytes),
                path: None,
                seconds,
                chunks,
                device,
            }
        } else {
            let out = sibling_name(source, &target.name, format, &|p| p.exists());
            std::fs::write(&out, &bytes).map_err(|e| format!("Could not save the converted recording: {e}"))?;
            Converted {
                mime: crate::voice_turns::mime_of(format),
                format,
                kind: "audio",
                bytes: None,
                path: Some(out),
                seconds,
                chunks,
                device,
            }
        }
    };
    Ok((converted, target.name))
}

fn container_static(c: &str) -> &'static str {
    match c {
        "mp4" => "mp4",
        "m4v" => "m4v",
        "mov" => "mov",
        _ => "mkv",
    }
}

/// The assistant message for a finished conversion: the recording (inline or by
/// path) and one line naming the source and the voice.
pub fn convert_reply(
    c: &Converted,
    source_name: &str,
    voice_id: &str,
    voice_name: &str,
    asked: &str,
    ms: u64,
    now: u64,
) -> Value {
    let mut m = json!({
        "id": format!("msg_{}", crate::voice_turns::base36(now + 1)),
        "role": "assistant",
        "content": "",
        "spoken": {
            "task": "convert",
            "engine": "openvoice",
            "voiceId": voice_id,
            "speed": 1,
            "format": c.format,
            "askedFormat": asked,
            "parts": [],
            "ms": ms,
            "convert": {
                "source": source_name,
                "voice": voice_name,
                "kind": c.kind,
                "path": c.path.as_ref().map(|p| p.to_string_lossy().into_owned()),
                "seconds": c.seconds,
                "chunks": c.chunks,
                "device": c.device,
            },
        },
        "createdAt": now,
    });
    if let Some(bytes) = &c.bytes {
        let src = format!("data:{};base64,{}", c.mime, base64::engine::general_purpose::STANDARD.encode(bytes));
        m["audio"] = json!([{ "src": src, "mime": c.mime, "name": format!("converted.{}", c.format) }]);
    }
    m
}

fn failure(stopped: bool, message: &str, now: u64) -> Value {
    let content = if stopped {
        "Stopped before the conversion finished.".to_string()
    } else {
        format!("The conversion could not be made: {message}")
    };
    let mut m = json!({ "id": format!("msg_{}", crate::voice_turns::base36(now + 1)), "role": "assistant", "content": content, "createdAt": now });
    if !stopped {
        m["error"] = json!(true);
    }
    m
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    let packs = &ctx.voice_packs;
    let one = |what: &str| args.first().ok_or_else(|| format!("{what}: expected a request"));
    match channel {
        "voice:convertVoices" => Ok(voices_status(packs)),
        "voice:voiceMake" => make_voice(packs, one("Making a voice")?).await,
        "voice:voiceRename" => {
            let id = args.first().and_then(Value::as_str).ok_or("Which voice?")?;
            let name = args.get(1).and_then(Value::as_str).ok_or("What should it be called?")?;
            Library::new(packs.library_dir()).rename(id, name).map(public_voice)
        }
        "voice:voiceDelete" => {
            let id = args.first().and_then(Value::as_str).ok_or("Which voice?")?;
            Library::new(packs.library_dir()).delete(id).map(|_| Value::Null)
        }
        "chat:convert" => {
            if args.len() != 1 {
                return Err("Invalid conversion request: expected one request object".into());
            }
            convert(ctx, &args[0]).await
        }
        _ => Err(format!("unknown channel {channel}")),
    }
}

/// `chat:convert({ sessionId, path, params })`.
pub async fn convert(ctx: &Ctx, opts: &Value) -> Result<Value, String> {
    let session_id = opts.get("sessionId").and_then(Value::as_str).unwrap_or_default().to_string();
    let path = opts.get("path").and_then(Value::as_str).unwrap_or_default().trim().to_string();
    if path.is_empty() {
        return Err("Attach a recording or a video to convert.".into());
    }
    let params = opts.get("params").cloned().unwrap_or(json!({}));
    let voice_id = params.get("voiceId").and_then(Value::as_str).unwrap_or_default().trim().to_string();
    if voice_id.is_empty() {
        return Err("Pick the voice to convert to first.".into());
    }
    if !voice_id.starts_with("kokoro:") && !valid_voice_id(&voice_id) {
        return Err("Convert can only change a voice into a Kokoro voice or one you made.".into());
    }
    let asked = crate::voice_turns::reading_of(&params).format;
    let say = |event: Value| ctx.hub.publish("agent:event", event, false);
    let fail = |message: &str| say(json!({ "type": "error", "sessionId": session_id, "message": message }));
    let store = ctx.sessions_of(&session_id);
    let (st, id) = (store.clone(), session_id.clone());
    let session = tokio::task::spawn_blocking(move || st.get(&id)).await.map_err(|e| e.to_string())?;
    let Some(mut session) = session else {
        fail("That chat no longer exists.");
        return Ok(Value::Null);
    };
    if session.get("chatType").and_then(Value::as_str) != Some("voice") {
        return Err("Choose a voice chat before converting.".into());
    }
    if crate::worktrees::execution_mode(&session) == "sandbox" {
        return Err("Voice conversion is unsupported in sandbox sessions. No host fallback.".into());
    }
    // Refused before anything is saved: the tools and the voice must be there.
    tools(&ctx.voice_packs)?;
    let lib = Library::new(ctx.voice_packs.library_dir());
    if valid_voice_id(&voice_id) && lib.get(&voice_id).is_none() {
        return Err("That voice no longer exists. Pick another one.".into());
    }
    let source = PathBuf::from(&path);
    if !source.is_file() {
        return Err("That file could not be opened. It may have moved.".into());
    }
    let source_name =
        source.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "recording".into());
    let Some((cancel, _running)) = ctx.image_turns.claim(&session_id) else {
        fail("This chat is already making something.");
        return Ok(Value::Null);
    };
    let now = nekko_js::now_ms();
    let asked_name = match voice_id.strip_prefix("kokoro:") {
        Some(k) => {
            crate::voice_packs::KOKORO_VOICES.iter().find(|v| v.key == k).map(|v| format!("{} (Kokoro)", v.name))
        }
        None => lib.get(&voice_id).and_then(|v| v["name"].as_str().map(str::to_string)),
    }
    .unwrap_or_else(|| "that voice".into());
    let user = json!({ "id": format!("msg_{}", crate::voice_turns::base36(now)), "role": "user",
        "content": format!("Convert {source_name} to {asked_name}"), "createdAt": now });
    if let Some(Value::Array(list)) = session.get_mut("messages") {
        list.push(user);
    } else if let Some(obj) = session.as_object_mut() {
        obj.insert("messages".into(), json!([user]));
    }
    let incognito = nekko_js::truthy(session.get("incognito"));
    let keep = |session: Value| async {
        if incognito {
            store.hold_incognito(&Arc::new(std::sync::Mutex::new(session.clone())));
            Ok(session)
        } else {
            let (st, mut s) = (store.clone(), session);
            tokio::task::spawn_blocking(move || st.save_turn(&mut s, None).map(|_| s))
                .await
                .map_err(|e| e.to_string())?
        }
    };
    session = keep(session).await?;
    let step = |label: String| {
        say(json!({ "type": "image_status", "sessionId": session_id, "stage": "generating", "label": label }))
    };
    let clock = std::time::Instant::now();
    let result = tokio::select! {
        r = convert_file(&ctx.voice_packs, &source, &voice_id, asked, &step) => Some(r),
        _ = cancel.cancelled() => None,
    };
    let stopped = result.is_none() || cancel.is_cancelled();
    let (reply, ending) = match result {
        Some(Ok((done, voice_name))) if !stopped => {
            let reply = convert_reply(
                &done,
                &source_name,
                &voice_id,
                &voice_name,
                asked,
                clock.elapsed().as_millis() as u64,
                nekko_js::now_ms(),
            );
            let id = reply["id"].clone();
            (reply, json!({ "type": "done", "sessionId": session_id, "messageId": id }))
        }
        Some(Err(e)) if !stopped => {
            (failure(false, &e, nekko_js::now_ms()), json!({ "type": "error", "sessionId": session_id, "message": e }))
        }
        _ => {
            let reply = failure(true, "", nekko_js::now_ms());
            let id = reply["id"].clone();
            (reply, json!({ "type": "done", "sessionId": session_id, "messageId": id }))
        }
    };
    if let Some(Value::Array(list)) = session.get_mut("messages") {
        list.push(reply);
    }
    if let Err(e) = keep(session).await {
        eprintln!("nekkod: could not save a conversion: {e}");
    }
    say(ending);
    Ok(Value::Null)
}

/// Where a pack folder keeps its Python, for tests that point at an unpacked pack.
#[allow(dead_code)]
pub fn python_in(root: &Path) -> Option<PathBuf> {
    find_file(&root.join("python"), crate::openvoice_pack::python_exe(), 3)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn consent_is_recorded_with_who_when_the_words_and_the_clip_hash() {
        let r = consent_record("own", "", "philip", 1234, "abc").unwrap();
        assert_eq!(r["statement"], "This is my own voice.");
        assert_eq!(r["statementId"], "own-voice-v1");
        assert_eq!(
            (r["confirmedBy"].as_str(), r["at"].as_u64(), r["clipSha256"].as_str()),
            (Some("philip"), Some(1234), Some("abc"))
        );
        assert!(r["speaker"].is_null());
        let p = consent_record("permission", "  Ada   Lovelace ", "philip", 1, "h").unwrap();
        assert_eq!(p["speaker"], "Ada Lovelace");
        assert!(p["statement"].as_str().unwrap().contains("permission"));
    }

    #[test]
    fn a_voice_cannot_be_made_without_a_valid_consent() {
        assert!(consent_record("", "", "p", 1, "h").is_err());
        assert!(consent_record("maybe", "x", "p", 1, "h").is_err());
        assert_eq!(consent_record("permission", "  ", "p", 1, "h").unwrap_err(), "Say whose voice this is.");
        assert!(consent_record("permission", &"x".repeat(100), "p", 1, "h").is_err());
    }

    #[tokio::test]
    async fn making_a_voice_stops_at_consent_before_touching_the_clip() {
        let tmp = tempfile::tempdir().unwrap();
        let packs = VoicePacks::with_catalog(tmp.path().join("voice-packs"), Arc::new(|| json!({})), vec![]);
        // No consent: refused for that reason, not for a missing runtime or clip.
        let e = make_voice(&packs, &json!({ "name": "Me", "clip": { "base64": "AAAA" } })).await.unwrap_err();
        assert!(e.contains("Confirm that this is your voice"), "{e}");
        let e = make_voice(&packs, &json!({ "name": "Me", "consent": { "basis": "permission" } })).await.unwrap_err();
        assert_eq!(e, "Say whose voice this is.");
        let e = make_voice(&packs, &json!({ "name": " ", "consent": { "basis": "own" } })).await.unwrap_err();
        assert_eq!(e, "Give the voice a name.");
        // Valid consent but no runtime: nothing is written.
        let e = make_voice(&packs, &json!({ "name": "Me", "consent": { "basis": "own" } })).await.unwrap_err();
        assert!(e.contains("not installed"), "{e}");
        assert!(!tmp.path().join("voice-library").exists());
    }

    #[test]
    fn voice_ids_cannot_name_another_folder() {
        assert!(valid_voice_id("voice_1abc9"));
        for bad in ["", "voice_", "../x", "voice_../x", "voice_A", "voice_a/b", "kokoro:af_heart", "voice_a.b"] {
            assert!(!valid_voice_id(bad), "{bad}");
        }
        let tmp = tempfile::tempdir().unwrap();
        let lib = Library::new(tmp.path().join("lib"));
        assert!(lib.voice_dir("../../etc").is_none());
        assert!(lib.delete("../x").is_err());
    }

    #[test]
    fn voices_list_rename_and_delete_with_their_files() {
        let tmp = tempfile::tempdir().unwrap();
        let lib = Library::new(tmp.path().join("lib"));
        for (id, at) in [("voice_a1", 10u64), ("voice_b2", 20)] {
            let staged = lib.staging(id);
            std::fs::create_dir_all(&staged).unwrap();
            std::fs::write(staged.join("reference.wav"), b"RIFF").unwrap();
            std::fs::write(staged.join("embedding-x.se"), b"se").unwrap();
            let consent = consent_record("own", "", "p", at, "h").unwrap();
            std::fs::write(
                staged.join("voice.json"),
                json!({ "id": id, "name": id, "createdAt": at, "consent": consent }).to_string(),
            )
            .unwrap();
            lib.adopt(id, &staged).unwrap();
        }
        let list = lib.list();
        assert_eq!(
            list.iter().map(|v| v["id"].as_str().unwrap()).collect::<Vec<_>>(),
            ["voice_b2", "voice_a1"],
            "newest first"
        );
        let renamed = lib.rename("voice_a1", "  Grandpa   Joe ").unwrap();
        assert_eq!(renamed["name"], "Grandpa Joe");
        assert_eq!(
            lib.get("voice_a1").unwrap()["consent"]["statement"],
            "This is my own voice.",
            "consent survives a rename"
        );
        assert!(lib.rename("voice_a1", "").is_err());
        assert!(lib.rename("voice_zz", "x").is_err());
        let public = public_voice(lib.get("voice_a1").unwrap());
        assert!(public.get("clip").is_none() && public["consent"]["at"] == 10);
        lib.delete("voice_a1").unwrap();
        assert!(!tmp.path().join("lib/voice_a1").exists(), "clip, embedding and consent are gone");
        assert!(lib.get("voice_a1").is_none());
        assert_eq!(lib.list().len(), 1);
        assert!(lib.delete("voice_a1").is_err());
    }

    #[test]
    fn embeddings_are_named_for_the_openvoice_version() {
        assert_ne!(embedding_name("a"), embedding_name("b"));
        assert!(embedding_name("a").starts_with("embedding-") && embedding_name("a").ends_with(".se"));
    }

    #[test]
    fn ffmpeg_arguments_decode_to_the_converter_format_and_keep_the_picture() {
        let a = decode_args(Path::new("/in/talk.mp4"), Path::new("/t/s.wav"), None);
        assert!(a.windows(2).any(|w| w == ["-ar", "22050"]) && a.windows(2).any(|w| w == ["-ac", "1"]));
        assert!(a.contains(&"-vn".to_string()) && a.last().unwrap() == "/t/s.wav" && !a.contains(&"-t".to_string()));
        assert!(
            decode_args(Path::new("/c.m4a"), Path::new("/o.wav"), Some(300)).windows(2).any(|w| w == ["-t", "300"])
        );
        let m = mux_args(Path::new("/in/talk.mp4"), Path::new("/t/c.wav"), Path::new("/t/o.mp4"), "mp4");
        assert!(
            m.windows(2).any(|w| w == ["-c:v", "copy"])
                && m.windows(2).any(|w| w == ["-map", "0:v:0"])
                && m.windows(2).any(|w| w == ["-map", "1:a:0"])
        );
        assert!(m.contains(&"+faststart".to_string()));
        assert!(
            !mux_args(Path::new("a.mkv"), Path::new("b.wav"), Path::new("o.mkv"), "mkv")
                .contains(&"+faststart".to_string())
        );
        assert_eq!((video_container("MP4"), video_container("webm"), video_container("mov")), ("mp4", "mkv", "mov"));
    }

    #[test]
    fn ffmpeg_probe_finds_picture_sound_and_length() {
        let out = "Input #0, mov,mp4, from 'a.mp4':\n  Duration: 00:01:02.50, start: 0.0, bitrate: 900 kb/s\n  Stream #0:0[0x1](und): Video: h264 (High), yuv420p, 1280x720\n  Stream #0:1[0x2](und): Audio: aac (LC), 44100 Hz, stereo\n";
        assert_eq!(parse_probe(out), Probe { video: true, audio: true, seconds: Some(62.5) });
        let cover = "  Duration: 00:00:10.00, start: 0\n  Stream #0:0: Audio: mp3, 44100 Hz\n  Stream #0:1: Video: mjpeg (Baseline), yuvj420p (attached pic)\n";
        assert_eq!(parse_probe(cover), Probe { video: false, audio: true, seconds: Some(10.0) });
        assert!(!parse_probe("Stream #0:0: Video: h264\n").audio);
    }

    #[test]
    fn converter_lines_become_events_and_labels() {
        assert_eq!(
            parse_event(r#"{"event": "progress", "stage": "converting", "done": 1, "total": 4}"#),
            Some(Event::Progress { stage: "converting".into(), done: 1, total: 4 })
        );
        assert_eq!(
            parse_event(r#"{"event":"error","message":"too little speech"}"#),
            Some(Event::Error("too little speech".into()))
        );
        assert!(matches!(parse_event(r#"{"event":"done","seconds":3.5}"#), Some(Event::Done(_))));
        assert_eq!(parse_event("Loaded checkpoint"), None);
        assert_eq!(progress_label("loading", 0, 1), "Loading the voice model…");
        assert_eq!(progress_label("converting", 0, 1), "Converting the voice…");
        assert_eq!(progress_label("converting", 1, 4), "Converting part 2 of 4…");
    }

    #[test]
    fn converted_files_never_overwrite_the_source_or_each_other() {
        let src = Path::new("/rec/talk.m4a");
        let first = sibling_name(src, "Emma (Kokoro)", "mp3", &|_| false);
        assert_eq!(first, PathBuf::from("/rec/talk - Emma (Kokoro).mp3"));
        let taken = first.clone();
        let second = sibling_name(src, "Emma (Kokoro)", "mp3", &|p| p == taken);
        assert_eq!(second, PathBuf::from("/rec/talk - Emma (Kokoro) 2.mp3"));
        assert!(!sibling_name(Path::new("/r/a/b.wav"), "../../x", "wav", &|_| false).to_string_lossy().contains(".."));
    }

    #[test]
    fn the_reply_names_the_source_and_the_voice_and_carries_the_recording() {
        let c = Converted {
            mime: "audio/wav",
            format: "wav",
            kind: "audio",
            bytes: Some(b"RIFF".to_vec()),
            path: None,
            seconds: Some(3.0),
            chunks: 1,
            device: "cpu".into(),
        };
        let m = convert_reply(&c, "talk.m4a", "kokoro:bf_emma", "Emma (Kokoro)", "mp3", 5, 1000);
        assert_eq!(m["audio"][0]["src"], "data:audio/wav;base64,UklGRg==");
        assert_eq!(m["spoken"]["task"], "convert");
        assert_eq!(m["spoken"]["convert"]["source"], "talk.m4a");
        assert_eq!(m["spoken"]["convert"]["voice"], "Emma (Kokoro)");
        let v = Converted {
            mime: "video/mp4",
            format: "mp4",
            kind: "video",
            bytes: None,
            path: Some(PathBuf::from("/r/talk - Emma.mp4")),
            seconds: None,
            chunks: 3,
            device: "mps".into(),
        };
        let m = convert_reply(&v, "talk.mp4", "voice_x", "Mine", "mp3", 5, 1000);
        assert!(m.get("audio").is_none());
        assert_eq!(m["spoken"]["convert"]["path"], "/r/talk - Emma.mp4");
        assert_eq!(failure(true, "", 1)["content"], "Stopped before the conversion finished.");
        assert_eq!(failure(false, "x", 1)["error"], true);
    }

    #[test]
    fn media_kinds_follow_the_extension() {
        assert_eq!(media_kind(Path::new("a.MP4")), "video");
        assert_eq!(media_kind(Path::new("a.m4a")), "audio");
        assert_eq!(media_kind(Path::new("a")), "audio");
    }
}
