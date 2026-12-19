//! Narration turns in the daemon: `chat:narrate` reads a script aloud with
//! the machine's own voices (macOS `say`, Windows SAPI through PowerShell,
//! `espeak-ng` on Linux) and `voice:systemVoices` lists them.
//!
//! Like an image turn there is no agent loop: the script lands as a user
//! message and the reply is the recording, with the script by part and how it
//! was read. The turn holds the chat through `ImageTurns::claim`, so Stop
//! (`chat:abort`), the activity counts and Clear history treat it like an
//! image turn. System voices are the first engine; a downloaded one (Kokoro on
//! sherpa-onnx) can replace `speak` without changing the turn or the reply.

use crate::routes::Ctx;
use base64::Engine;
use serde_json::{Value, json};
use std::path::Path;
use std::sync::{Arc, Mutex};

pub const CHANNELS: &[&str] = &["chat:narrate", "voice:systemVoices"];

/// The longest script read in one turn, in characters.
const MAX_SCRIPT: usize = 40_000;
/// Words per minute at speed 1 (macOS `say` and espeak both default near it).
const BASE_WPM: f64 = 175.0;

pub(crate) fn base36(mut n: u64) -> String {
    const D: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut out = Vec::new();
    loop {
        out.push(D[(n % 36) as usize]);
        n /= 36;
        if n == 0 {
            break;
        }
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

/// One part of a script: the words under a heading (or before the first).
#[derive(Debug, Clone, PartialEq)]
pub struct Part {
    pub title: Option<String>,
    pub text: String,
}

/// Markdown inline marks a listener should not hear: links and pictures keep
/// their words, emphasis and code marks go.
fn plain_inline(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let chars: Vec<char> = line.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        // `![alt](url)` and `[text](url)`: keep the words in brackets.
        if (c == '[' || (c == '!' && chars.get(i + 1) == Some(&'['))) && {
            let open = if c == '!' { i + 1 } else { i };
            let close = chars[open..].iter().position(|&x| x == ']').map(|p| p + open);
            close.is_some_and(|cl| chars.get(cl + 1) == Some(&'('))
        } {
            let open = if c == '!' { i + 1 } else { i };
            let close = chars[open..].iter().position(|&x| x == ']').map(|p| p + open).unwrap_or(open);
            out.extend(&chars[open + 1..close]);
            let end = chars[close..].iter().position(|&x| x == ')').map(|p| p + close).unwrap_or(close);
            i = end + 1;
            continue;
        }
        if matches!(c, '*' | '`' | '~')
            || (c == '_'
                && (i == 0
                    || i + 1 == chars.len()
                    || !chars[i - 1].is_alphanumeric()
                    || !chars[i + 1].is_alphanumeric()))
        {
            i += 1;
            continue;
        }
        out.push(c);
        i += 1;
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// A line's block marks (quote, list bullet or number) removed.
fn strip_block(line: &str) -> &str {
    let mut s = line.trim_start();
    while let Some(rest) = s.strip_prefix('>') {
        s = rest.trim_start();
    }
    for bullet in ["- [ ] ", "- [x] ", "- ", "* ", "+ "] {
        if let Some(rest) = s.strip_prefix(bullet) {
            return rest;
        }
    }
    let digits = s.chars().take_while(char::is_ascii_digit).count();
    if digits > 0
        && let Some(rest) = s[digits..].strip_prefix(". ").or_else(|| s[digits..].strip_prefix(") "))
    {
        return rest;
    }
    s
}

/// What is read aloud from a markdown or plain-text script: code blocks left
/// out when `skip_code`, marks removed, and split into parts at headings when
/// `by_heading` (one part otherwise). Paragraphs end with a full stop so a
/// voice pauses between them.
pub fn speakable(script: &str, skip_code: bool, by_heading: bool) -> Vec<Part> {
    let mut parts = vec![Part { title: None, text: String::new() }];
    let mut fence: Option<&str> = None;
    let push = |parts: &mut Vec<Part>, words: &str| {
        let words = words.trim();
        if words.is_empty() {
            return;
        }
        let text = &mut parts.last_mut().expect("one part").text;
        if !text.is_empty() {
            text.push(' ');
        }
        text.push_str(words);
        if !words.ends_with(['.', '!', '?', ':', ';', ',']) {
            text.push('.');
        }
    };
    let mut paragraph = String::new();
    for raw in script.lines() {
        let line = raw.trim_end();
        let fence_mark = ["```", "~~~"].into_iter().find(|m| line.trim_start().starts_with(m));
        if let Some(open) = fence {
            if fence_mark == Some(open) {
                fence = None;
            } else if !skip_code {
                push(&mut parts, &plain_inline(line));
            }
            continue;
        }
        if let Some(m) = fence_mark {
            push(&mut parts, &plain_inline(&paragraph));
            paragraph.clear();
            fence = Some(m);
            continue;
        }
        let trimmed = line.trim_start();
        let level = trimmed.chars().take_while(|&c| c == '#').count();
        if (1..=6).contains(&level) && trimmed[level..].starts_with(' ') {
            push(&mut parts, &plain_inline(&paragraph));
            paragraph.clear();
            let title = plain_inline(trimmed[level..].trim().trim_end_matches('#').trim());
            if by_heading {
                if parts.last().is_some_and(|p| p.text.is_empty() && p.title.is_none()) {
                    parts.pop();
                }
                parts.push(Part { title: Some(title.clone()), text: String::new() });
            }
            push(&mut parts, &title);
            continue;
        }
        // Rules and table separators say nothing.
        if trimmed.chars().all(|c| matches!(c, '-' | '*' | '_' | '|' | ':' | ' ')) {
            push(&mut parts, &plain_inline(&paragraph));
            paragraph.clear();
            continue;
        }
        let body = strip_block(trimmed);
        let words = body.replace('|', ", ");
        // A list item is a sentence of its own.
        if body.len() != trimmed.len() && !trimmed.starts_with('>') {
            push(&mut parts, &plain_inline(&paragraph));
            paragraph.clear();
            push(&mut parts, &plain_inline(&words));
            continue;
        }
        if !paragraph.is_empty() {
            paragraph.push(' ');
        }
        paragraph.push_str(&words);
    }
    push(&mut parts, &plain_inline(&paragraph));
    parts.retain(|p| !p.text.is_empty());
    parts
}

/// The narration settings a turn reads (VoiceChatParams in chat.ts).
#[derive(Debug, Clone, PartialEq)]
pub struct Reading {
    pub voice: Option<String>,
    pub speed: f64,
    pub format: &'static str,
    pub skip_code: bool,
    pub by_heading: bool,
}

pub fn reading_of(params: &Value) -> Reading {
    let speed = params.get("speed").and_then(Value::as_f64).filter(|s| s.is_finite()).unwrap_or(1.0).clamp(0.5, 2.0);
    let format = match params.get("format").and_then(Value::as_str) {
        Some("wav") => "wav",
        Some("m4a") => "m4a",
        _ => "mp3",
    };
    Reading {
        voice: params.get("voiceId").and_then(Value::as_str).filter(|v| !v.trim().is_empty()).map(str::to_string),
        speed,
        format,
        skip_code: params.get("skipCode").and_then(Value::as_bool).unwrap_or(true),
        by_heading: params.get("pauseAtHeadings").and_then(Value::as_bool).unwrap_or(true),
    }
}

/// The file a system voice can write for the asked-for format: macOS writes
/// m4a or wav (an mp3 asked for becomes m4a), the others write wav.
pub fn written_format(os: &str, asked: &str) -> &'static str {
    match (os, asked) {
        ("macos", "wav") => "wav",
        ("macos", _) => "m4a",
        _ => "wav",
    }
}

pub(crate) fn mime_of(format: &str) -> &'static str {
    match format {
        "wav" => "audio/wav",
        "mp3" => "audio/mpeg",
        _ => "audio/mp4",
    }
}

/// The text a system voice reads: parts joined with a pause between them
/// (macOS `say` takes a silence command; the others pause at the blank line).
pub fn spoken_text(os: &str, parts: &[Part]) -> String {
    let gap = if os == "macos" { "\n\n[[slnc 700]]\n\n" } else { "\n\n" };
    parts.iter().map(|p| p.text.as_str()).collect::<Vec<_>>().join(gap)
}

/// The program and arguments that read `text_file` into `out` on `os`.
pub fn speak_command(os: &str, reading: &Reading, text_file: &Path, out: &Path) -> Option<(String, Vec<String>)> {
    let wpm = (BASE_WPM * reading.speed).round() as i64;
    let path = |p: &Path| p.to_string_lossy().into_owned();
    match os {
        "macos" => {
            let mut args = vec!["-r".into(), wpm.to_string(), "-o".into(), path(out), "-f".into(), path(text_file)];
            if written_format(os, reading.format) == "wav" {
                args.extend(["--file-format=WAVE".into(), "--data-format=LEI16@22050".into()]);
            } else {
                args.extend(["--file-format=m4af".into(), "--data-format=aac".into()]);
            }
            if let Some(v) = &reading.voice {
                args.extend(["-v".into(), v.clone()]);
            }
            Some(("say".into(), args))
        }
        "windows" => {
            // Values reach PowerShell as environment variables, never in the script text.
            let script = "Add-Type -AssemblyName System.Speech; \
                $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; \
                if ($env:NEKKO_VOICE) { $s.SelectVoice($env:NEKKO_VOICE) }; \
                $s.Rate = [int]$env:NEKKO_RATE; \
                $s.SetOutputToWaveFile($env:NEKKO_OUT); \
                $s.Speak([IO.File]::ReadAllText($env:NEKKO_TEXT)); $s.Dispose()";
            Some((
                "powershell".into(),
                vec!["-NoProfile".into(), "-NonInteractive".into(), "-Command".into(), script.into()],
            ))
        }
        "linux" => {
            let mut args = vec!["-s".into(), wpm.to_string(), "-w".into(), path(out), "-f".into(), path(text_file)];
            if let Some(v) = &reading.voice {
                args.extend(["-v".into(), v.clone()]);
            }
            Some(("espeak-ng".into(), args))
        }
        _ => None,
    }
}

/// SAPI's rate, -10 to 10, for a speed between 0.5 and 2.
pub fn sapi_rate(speed: f64) -> i64 {
    if speed >= 1.0 { ((speed - 1.0) * 10.0).round() as i64 } else { ((speed - 1.0) * 20.0).round() as i64 }
        .clamp(-10, 10)
}

/// `say -v '?'` lines: `Name   en_US    # Hello, my name is Name.`
pub fn parse_say_voices(listing: &str) -> Vec<Value> {
    listing
        .lines()
        .filter_map(|line| {
            let (head, sample) = line.split_once('#').unwrap_or((line, ""));
            let mut words: Vec<&str> = head.split_whitespace().collect();
            let locale = words.pop()?;
            if words.is_empty() || !locale.contains('_') {
                return None;
            }
            let name = words.join(" ");
            Some(json!({ "id": name, "name": name, "locale": locale.replace('_', "-"), "sample": sample.trim() }))
        })
        .collect()
}

/// `espeak-ng --voices` rows: `Pty Language Age/Gender VoiceName File Other`.
pub fn parse_espeak_voices(listing: &str) -> Vec<Value> {
    listing
        .lines()
        .skip(1)
        .filter_map(|line| {
            let cols: Vec<&str> = line.split_whitespace().collect();
            let (lang, name) = (cols.get(1)?, cols.get(3)?);
            Some(json!({ "id": lang, "name": name.replace('_', " "), "locale": lang }))
        })
        .collect()
}

fn os() -> &'static str {
    std::env::consts::OS
}

async fn run(program: &str, args: &[String], env: &[(&str, String)]) -> Result<std::process::Output, String> {
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args).kill_on_drop(true).stdin(std::process::Stdio::null());
    for (k, v) in env {
        cmd.env(k, v);
    }
    cmd.output().await.map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            format!("This computer has no system voice ({program} is missing).")
        } else {
            format!("The system voice could not start: {e}")
        }
    })
}

/// The voices the persona row offers: Kokoro's when its pack is installed,
/// then the computer's own. `kokoro` says whether the pack is there.
pub async fn voices(packs: &crate::voice_packs::VoicePacks) -> Result<Value, String> {
    let kokoro = packs.kokoro().is_some();
    let mut list: Vec<Value> = if kokoro {
        crate::voice_packs::KOKORO_VOICES
            .iter()
            .map(|v| json!({ "id": format!("kokoro:{}", v.key), "name": v.name, "locale": v.locale, "sample": v.feel, "engine": "kokoro" }))
            .collect()
    } else {
        Vec::new()
    };
    let system = system_voices().await.map(|v| v["voices"].as_array().cloned().unwrap_or_default()).unwrap_or_default();
    list.extend(system.into_iter().map(|mut v| {
        v["engine"] = json!("system");
        v
    }));
    Ok(json!({ "engine": if kokoro { "kokoro" } else { "system" }, "kokoro": kokoro, "voices": list }))
}

/// The machine's voices, for the Voice picker.
pub async fn system_voices() -> Result<Value, String> {
    let voices = match os() {
        "macos" => {
            parse_say_voices(&String::from_utf8_lossy(&run("say", &["-v".into(), "?".into()], &[]).await?.stdout))
        }
        "linux" => {
            parse_espeak_voices(&String::from_utf8_lossy(&run("espeak-ng", &["--voices".into()], &[]).await?.stdout))
        }
        "windows" => {
            let script = "Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name + '|' + $_.VoiceInfo.Culture.Name }";
            let out = run(
                "powershell",
                &["-NoProfile".into(), "-NonInteractive".into(), "-Command".into(), script.into()],
                &[],
            )
            .await?;
            String::from_utf8_lossy(&out.stdout)
                .lines()
                .filter_map(|l| l.trim().split_once('|'))
                .map(|(n, c)| json!({ "id": n, "name": n, "locale": c }))
                .collect()
        }
        _ => Vec::new(),
    };
    Ok(json!({ "engine": "system", "voices": voices }))
}

/// Which engine reads a turn: a `kokoro:` voice needs Kokoro; no voice picks
/// Kokoro when it is installed (Heart), else the computer's default voice.
pub fn engine_for(
    voice: Option<&str>,
    kokoro_installed: bool,
) -> Result<Option<&'static crate::voice_packs::KokoroVoice>, String> {
    match voice {
        Some(id) if id.starts_with("kokoro:") => {
            let v =
                crate::voice_packs::kokoro_voice(id).ok_or_else(|| format!("There is no Kokoro voice called {id}."))?;
            if kokoro_installed {
                Ok(Some(v))
            } else {
                Err("Kokoro voices are not installed. Get them in the voice row, or pick one of this computer's voices.".into())
            }
        }
        Some(_) => Ok(None),
        None if kokoro_installed => Ok(crate::voice_packs::kokoro_voice(crate::voice_packs::DEFAULT_KOKORO)),
        None => Ok(None),
    }
}

/// A part's words in pieces of at most `max` characters, split after
/// sentences (or, for one long sentence, at spaces).
pub fn chunks(text: &str, max: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut sentences = Vec::new();
    let mut start = 0;
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    for (i, &(at, c)) in chars.iter().enumerate() {
        let next_space = chars.get(i + 1).is_none_or(|&(_, n)| n.is_whitespace());
        if matches!(c, '.' | '!' | '?' | ';' | ':') && next_space {
            let end = at + c.len_utf8();
            sentences.push(text[start..end].trim().to_string());
            start = end;
        }
    }
    if start < text.len() {
        sentences.push(text[start..].trim().to_string());
    }
    for sentence in sentences.into_iter().filter(|s| !s.is_empty()) {
        let mut pieces = vec![sentence];
        if pieces[0].chars().count() > max {
            let words: Vec<String> = pieces.remove(0).split_whitespace().map(str::to_string).collect();
            let mut piece = String::new();
            for w in words {
                if !piece.is_empty() && piece.chars().count() + w.chars().count() + 1 > max {
                    pieces.push(std::mem::take(&mut piece));
                }
                if !piece.is_empty() {
                    piece.push(' ');
                }
                piece.push_str(&w);
            }
            if !piece.is_empty() {
                pieces.push(piece);
            }
        }
        for p in pieces {
            if !cur.is_empty() && cur.chars().count() + p.chars().count() + 1 > max {
                out.push(std::mem::take(&mut cur));
            }
            if !cur.is_empty() {
                cur.push(' ');
            }
            cur.push_str(&p);
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// 16-bit PCM WAV: its sample rate, channels and samples.
#[derive(Debug, Clone, PartialEq)]
pub struct Pcm {
    pub rate: u32,
    pub channels: u16,
    pub samples: Vec<i16>,
}

pub fn read_wav(bytes: &[u8]) -> Result<Pcm, String> {
    let bad = || "The voice wrote a recording this app cannot read.".to_string();
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err(bad());
    }
    let (mut rate, mut channels, mut bits, mut format) = (0u32, 0u16, 0u16, 0u16);
    let mut at = 12;
    while at + 8 <= bytes.len() {
        let id = &bytes[at..at + 4];
        let len = u32::from_le_bytes(bytes[at + 4..at + 8].try_into().map_err(|_| bad())?) as usize;
        let body = &bytes[at + 8..(at + 8 + len).min(bytes.len())];
        if id == b"fmt " && body.len() >= 16 {
            format = u16::from_le_bytes([body[0], body[1]]);
            // WAVE_FORMAT_EXTENSIBLE (afconvert writes it) names the real format in its sub-format.
            if format == 0xFFFE && body.len() >= 26 {
                format = u16::from_le_bytes([body[24], body[25]]);
            }
            channels = u16::from_le_bytes([body[2], body[3]]);
            rate = u32::from_le_bytes([body[4], body[5], body[6], body[7]]);
            bits = u16::from_le_bytes([body[14], body[15]]);
        } else if id == b"data" {
            if format != 1 || bits != 16 || channels == 0 {
                return Err(bad());
            }
            let samples = body.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
            return Ok(Pcm { rate, channels, samples });
        }
        at += 8 + len + (len & 1);
    }
    Err(bad())
}

pub fn write_wav(pcm: &Pcm) -> Vec<u8> {
    let data_len = (pcm.samples.len() * 2) as u32;
    let mut out = Vec::with_capacity(44 + data_len as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&pcm.channels.to_le_bytes());
    out.extend_from_slice(&pcm.rate.to_le_bytes());
    out.extend_from_slice(&(pcm.rate * u32::from(pcm.channels) * 2).to_le_bytes());
    out.extend_from_slice(&(pcm.channels * 2).to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    for s in &pcm.samples {
        out.extend_from_slice(&s.to_le_bytes());
    }
    out
}

/// Silence between pieces of one part, and between parts (seconds).
const PIECE_GAP: f64 = 0.25;
const PART_GAP: f64 = 0.7;

/// A part's pieces as one take, with the short pause between pieces.
pub fn join_pieces(pieces: &[Pcm]) -> Result<Pcm, String> {
    let first = pieces.first().ok_or("Nothing was recorded.")?;
    let (rate, channels) = (first.rate, first.channels);
    let mut samples = Vec::new();
    for (j, t) in pieces.iter().enumerate() {
        if t.rate != rate || t.channels != channels {
            return Err("The voice changed its sample rate mid-recording.".into());
        }
        if j > 0 {
            samples.extend(vec![0i16; (PIECE_GAP * f64::from(rate)) as usize * usize::from(channels)]);
        }
        samples.extend_from_slice(&t.samples);
    }
    Ok(Pcm { rate, channels, samples })
}

/// Parts (each one take) joined into one recording with the longer pause
/// between them. Returns the recording and where each part starts (seconds).
pub fn join_parts(parts: &[Pcm]) -> Result<(Pcm, Vec<f64>), String> {
    let first = parts.first().ok_or("Nothing was recorded.")?;
    let (rate, channels) = (first.rate, first.channels);
    let mut samples = Vec::new();
    let mut starts = Vec::new();
    for (i, part) in parts.iter().enumerate() {
        if part.rate != rate || part.channels != channels {
            return Err("The voice changed its sample rate mid-recording.".into());
        }
        if i > 0 {
            samples.extend(vec![0i16; (PART_GAP * f64::from(rate)) as usize * usize::from(channels)]);
        }
        starts.push(samples.len() as f64 / f64::from(rate) / f64::from(channels));
        samples.extend_from_slice(&part.samples);
    }
    Ok((Pcm { rate, channels, samples }, starts))
}

/// Join takes into one recording: pieces of a part close together, parts with
/// a longer pause. Returns the recording and where each part starts (seconds).
pub fn join_takes(parts: &[Vec<Pcm>]) -> Result<(Pcm, Vec<f64>), String> {
    let joined = parts.iter().filter(|p| !p.is_empty()).map(|p| join_pieces(p)).collect::<Result<Vec<_>, _>>()?;
    join_parts(&joined)
}

/// A take at another sample rate (linear interpolation, speech only), so a
/// part read by a different voice can join the others.
pub fn resample(pcm: &Pcm, rate: u32) -> Pcm {
    if pcm.rate == rate || pcm.samples.is_empty() {
        return Pcm { rate, ..pcm.clone() };
    }
    let ch = usize::from(pcm.channels.max(1));
    let frames = pcm.samples.len() / ch;
    let out_frames = ((frames as f64) * f64::from(rate) / f64::from(pcm.rate)).round().max(1.0) as usize;
    let step = f64::from(pcm.rate) / f64::from(rate);
    let mut samples = Vec::with_capacity(out_frames * ch);
    for i in 0..out_frames {
        let at = i as f64 * step;
        let (lo, frac) = (at.floor() as usize, at - at.floor());
        let hi = (lo + 1).min(frames - 1);
        let lo = lo.min(frames - 1);
        for c in 0..ch {
            let (a, b) = (f64::from(pcm.samples[lo * ch + c]), f64::from(pcm.samples[hi * ch + c]));
            samples.push((a + (b - a) * frac).round() as i16);
        }
    }
    Pcm { rate, channels: pcm.channels, samples }
}

/// What a recording became: its bytes, file type, engine, and part starts.
pub struct Spoken {
    pub bytes: Vec<u8>,
    pub format: &'static str,
    pub engine: &'static str,
    pub starts: Vec<f64>,
    /// Each part's own take, in order, before encoding: what Redo keeps beside the joined file.
    pub takes: Vec<Pcm>,
}

/// The longest piece handed to Kokoro at once (characters).
const KOKORO_PIECE: usize = 400;

/// One part's words with Kokoro, piece by piece, as one take.
pub(crate) async fn kokoro_take(
    kokoro: &crate::voice_packs::Kokoro,
    voice: &crate::voice_packs::KokoroVoice,
    speed: f64,
    text: &str,
    dir: &Path,
    tag: &str,
) -> Result<Pcm, String> {
    let mut pieces = Vec::new();
    for (j, piece) in chunks(text, KOKORO_PIECE).iter().enumerate() {
        let out = dir.join(format!("{tag}-{j}.wav"));
        let mut args = kokoro.args(voice, speed, &out);
        args.push(piece.clone());
        let mut cmd = tokio::process::Command::new(&kokoro.bin);
        cmd.args(&args).kill_on_drop(true).stdin(std::process::Stdio::null());
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let done = cmd.output().await.map_err(|e| format!("Kokoro could not start: {e}"))?;
        if !done.status.success() {
            let why = String::from_utf8_lossy(&done.stderr);
            let last = why.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("no reason given");
            return Err(format!("Kokoro stopped: {last}"));
        }
        let bytes = std::fs::read(&out).map_err(|_| "Kokoro wrote no recording.".to_string())?;
        pieces.push(read_wav(&bytes)?);
    }
    join_pieces(&pieces)
}

/// Read `parts` with Kokoro, one piece at a time; `on_part` hears which part.
async fn speak_kokoro(
    kokoro: &crate::voice_packs::Kokoro,
    voice: &crate::voice_packs::KokoroVoice,
    reading: &Reading,
    parts: &[Part],
    on_part: &(dyn Fn(usize) + Send + Sync),
    ffmpeg: Option<&crate::voice_packs::Ffmpeg>,
) -> Result<Spoken, String> {
    let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    let mut takes: Vec<Pcm> = Vec::new();
    for (i, part) in parts.iter().enumerate() {
        on_part(i);
        takes.push(kokoro_take(kokoro, voice, reading.speed, &part.text, dir.path(), &format!("p{i}")).await?);
    }
    finish(takes, reading.format, "kokoro", dir.path(), ffmpeg).await
}

/// Join each part's take into the asked-for file.
pub(crate) async fn finish(
    takes: Vec<Pcm>,
    asked: &'static str,
    engine: &'static str,
    dir: &Path,
    ffmpeg: Option<&crate::voice_packs::Ffmpeg>,
) -> Result<Spoken, String> {
    let (pcm, starts) = join_parts(&takes)?;
    let (bytes, format) = encode(&write_wav(&pcm), asked, dir, ffmpeg).await;
    Ok(Spoken { bytes, format, engine, starts, takes })
}

/// The arguments that turn `input` into the asked-for `mp3` or `m4a` at `out`,
/// given what `ffmpeg -encoders` lists: LAME for MP3; for M4A, AudioToolbox's
/// AAC where it exists, else ffmpeg's own. `None` when the build can't.
pub fn ffmpeg_audio_args(asked: &str, encoders: &str, input: &Path, out: &Path) -> Option<Vec<String>> {
    let has = |name: &str| encoders.lines().any(|l| l.split_whitespace().nth(1) == Some(name));
    let codec: &[&str] = match asked {
        "mp3" if has("libmp3lame") => &["-c:a", "libmp3lame", "-b:a", "160k"],
        "m4a" if has("aac_at") => &["-c:a", "aac_at", "-b:a", "128k", "-movflags", "+faststart"],
        "m4a" if has("aac") => &["-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart"],
        _ => return None,
    };
    let path = |p: &Path| p.to_string_lossy().into_owned();
    let mut args: Vec<String> =
        ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i"].map(String::from).to_vec();
    args.push(path(input));
    args.extend(["-vn", "-map_metadata", "-1"].map(String::from));
    args.extend(codec.iter().map(|a| a.to_string()));
    args.push(path(out));
    Some(args)
}

/// Turn the recording at `input` into the asked-for MP3 or M4A with ffmpeg;
/// `None` when there is no ffmpeg, the build lacks the encoder, or it fails.
async fn transcode(
    ffmpeg: Option<&crate::voice_packs::Ffmpeg>,
    input: &Path,
    asked: &'static str,
    dir: &Path,
) -> Option<(Vec<u8>, &'static str)> {
    let ff = ffmpeg?;
    let bin = ff.bin.to_string_lossy().into_owned();
    let listed = run(&bin, &["-hide_banner".into(), "-encoders".into()], &[]).await.ok()?;
    let out = dir.join(format!("encoded.{asked}"));
    let args = ffmpeg_audio_args(asked, &String::from_utf8_lossy(&listed.stdout), input, &out)?;
    let done = run(&bin, &args, &[]).await.ok()?;
    if !done.status.success() {
        eprintln!("ffmpeg could not write {asked}: {}", String::from_utf8_lossy(&done.stderr).trim());
        return None;
    }
    std::fs::read(&out).ok().filter(|b| !b.is_empty()).map(|b| (b, asked))
}

/// The asked-for file type: through ffmpeg when there is one (MP3 or M4A);
/// otherwise AAC in M4A through macOS's afconvert (an MP3 asked for becomes
/// M4A there) and WAV elsewhere.
pub(crate) async fn encode(
    wav: &[u8],
    asked: &'static str,
    dir: &Path,
    ffmpeg: Option<&crate::voice_packs::Ffmpeg>,
) -> (Vec<u8>, &'static str) {
    if asked == "wav" {
        return (wav.to_vec(), "wav");
    }
    let src = dir.join("joined.wav");
    if std::fs::write(&src, wav).is_err() {
        return (wav.to_vec(), "wav");
    }
    if let Some(done) = transcode(ffmpeg, &src, asked, dir).await {
        return done;
    }
    if os() != "macos" {
        return (wav.to_vec(), "wav");
    }
    let dst = dir.join("joined.m4a");
    // 128 kbps is more than afconvert allows for a mono voice at 22 kHz, so it is tried first and dropped when refused.
    for bitrate in [Some("128000"), None] {
        let mut args: Vec<String> = ["-f", "m4af", "-d", "aac"].map(String::from).to_vec();
        if let Some(b) = bitrate {
            args.extend(["-b".into(), b.into()]);
        }
        args.extend([src.to_string_lossy().into_owned(), dst.to_string_lossy().into_owned()]);
        if let Ok(o) = run("afconvert", &args, &[]).await
            && o.status.success()
            && let Ok(b) = std::fs::read(&dst)
            && !b.is_empty()
        {
            return (b, "m4a");
        }
    }
    (wav.to_vec(), "wav")
}

/// Read `parts` aloud with Kokoro when it is chosen, else the computer's voice.
async fn speak_with(
    packs: &crate::voice_packs::VoicePacks,
    reading: &Reading,
    parts: &[Part],
    on_part: &(dyn Fn(usize) + Send + Sync),
) -> Result<Spoken, String> {
    let kokoro = packs.kokoro();
    let ffmpeg = packs.ffmpeg();
    match engine_for(reading.voice.as_deref(), kokoro.is_some())? {
        Some(voice) => {
            speak_kokoro(kokoro.as_ref().expect("checked"), voice, reading, parts, on_part, ffmpeg.as_ref()).await
        }
        None => {
            let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
            let mut takes = Vec::new();
            for (i, part) in parts.iter().enumerate() {
                on_part(i);
                takes.push(speak_system_take(reading, &part.text, dir.path(), &format!("p{i}")).await?);
            }
            finish(takes, reading.format, "system", dir.path(), ffmpeg.as_ref()).await
        }
    }
}

/// Read `parts` aloud with the computer's voice to one file (what Voice over speaks each line with);
/// the recording's bytes and format.
pub(crate) async fn speak(
    reading: &Reading,
    parts: &[Part],
    ffmpeg: Option<&crate::voice_packs::Ffmpeg>,
) -> Result<(Vec<u8>, &'static str), String> {
    let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    let mut takes = Vec::new();
    for (i, part) in parts.iter().enumerate() {
        takes.push(speak_system_take(reading, &part.text, dir.path(), &format!("p{i}")).await?);
    }
    let spoken = finish(takes, reading.format, "system", dir.path(), ffmpeg).await?;
    Ok((spoken.bytes, spoken.format))
}

/// One part's words in the computer's voice, as a WAV take.
pub(crate) async fn speak_system_take(reading: &Reading, text: &str, dir: &Path, tag: &str) -> Result<Pcm, String> {
    let os = os();
    let reading = Reading { format: "wav", ..reading.clone() };
    let text_file = dir.join(format!("{tag}.txt"));
    let out = dir.join(format!("{tag}-system.wav"));
    let part = Part { title: None, text: text.to_string() };
    std::fs::write(&text_file, spoken_text(os, std::slice::from_ref(&part))).map_err(|e| e.to_string())?;
    let Some((program, args)) = speak_command(os, &reading, &text_file, &out) else {
        return Err("Narration has no system voice on this platform yet.".into());
    };
    let env = vec![
        ("NEKKO_VOICE", reading.voice.clone().unwrap_or_default()),
        ("NEKKO_RATE", sapi_rate(reading.speed).to_string()),
        ("NEKKO_OUT", out.to_string_lossy().into_owned()),
        ("NEKKO_TEXT", text_file.to_string_lossy().into_owned()),
    ];
    let done = run(&program, &args, &env).await?;
    if !done.status.success() {
        let why = String::from_utf8_lossy(&done.stderr).trim().to_string();
        return Err(if why.is_empty() { "The system voice stopped without a recording.".into() } else { why });
    }
    let bytes = std::fs::read(&out).map_err(|_| "The system voice wrote no recording.".to_string())?;
    if bytes.is_empty() {
        return Err("The system voice wrote an empty recording.".into());
    }
    read_wav(&bytes)
}

/// The assistant message for a finished narration.
pub fn narration_reply(spoken: &Spoken, reading: &Reading, parts: &[Part], ms: u64, now: u64) -> Value {
    let (bytes, format) = (&spoken.bytes, spoken.format);
    let src = format!("data:{};base64,{}", mime_of(format), base64::engine::general_purpose::STANDARD.encode(bytes));
    let voice = match (spoken.engine, reading.voice.as_deref()) {
        ("kokoro", None) => Some(crate::voice_packs::DEFAULT_KOKORO.to_string()),
        (_, v) => v.map(str::to_string),
    };
    json!({
        "id": format!("msg_{}", base36(now + 1)),
        "role": "assistant",
        "content": "",
        "audio": [{ "src": src, "mime": mime_of(format), "name": format!("narration.{format}") }],
        "spoken": {
            "task": "narrate",
            "engine": spoken.engine,
            "voiceId": voice,
            "speed": reading.speed,
            "format": format,
            "askedFormat": reading.format,
            "parts": parts.iter().enumerate().map(|(i, p)| {
                let mut part = json!({ "title": p.title, "text": p.text });
                if let Some(at) = spoken.starts.get(i) {
                    part["start"] = json!((at * 100.0).round() / 100.0);
                }
                part
            }).collect::<Vec<_>>(),
            "ms": ms,
        },
        "createdAt": now,
    })
}

fn failure(stopped: bool, message: &str, now: u64) -> Value {
    let content = if stopped {
        "Stopped before the narration finished.".to_string()
    } else {
        format!("The narration could not be made: {message}")
    };
    let mut m =
        json!({ "id": format!("msg_{}", base36(now + 1)), "role": "assistant", "content": content, "createdAt": now });
    if !stopped {
        m["error"] = json!(true);
    }
    m
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    match channel {
        "voice:systemVoices" => voices(&ctx.voice_packs).await,
        "chat:narrate" => {
            if args.len() != 1 {
                return Err("Invalid narration request: expected one request object".into());
            }
            narrate(ctx, &args[0]).await
        }
        _ => Err(format!("unknown channel {channel}")),
    }
}

/// `chat:narrate({ sessionId, script, params })`.
pub async fn narrate(ctx: &Ctx, opts: &Value) -> Result<Value, String> {
    let session_id = opts.get("sessionId").and_then(Value::as_str).unwrap_or_default().to_string();
    let script = opts.get("script").and_then(Value::as_str).unwrap_or_default().trim().to_string();
    if script.is_empty() {
        return Err("Write or attach something to read aloud.".into());
    }
    if script.chars().count() > MAX_SCRIPT {
        return Err(format!(
            "That script is too long to read in one go (over {MAX_SCRIPT} characters). Split it into parts."
        ));
    }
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
        return Err("Choose a voice chat before narrating.".into());
    }
    if crate::worktrees::execution_mode(&session) == "sandbox" {
        return Err("Narration is unsupported in sandbox sessions. No host fallback.".into());
    }
    let params = opts.get("params").cloned().unwrap_or(json!({}));
    // A language picked (or plainly written in a script) needs a voice that speaks it; Kokoro is English only.
    let language = crate::voice_language::language_of(&params, Some(&script));
    let params = crate::voice_language::resolve(&params, language.as_deref()).await?;
    let reading = reading_of(&params);
    let parts = speakable(&script, reading.skip_code, reading.by_heading);
    if parts.is_empty() {
        return Err("There is nothing to read aloud in that script.".into());
    }
    let Some((cancel, _running)) = ctx.image_turns.claim(&session_id) else {
        fail("This chat is already making something.");
        return Ok(Value::Null);
    };
    let now = nekko_js::now_ms();
    if let Some(Value::Array(list)) = session.get_mut("messages") {
        list.push(json!({ "id": format!("msg_{}", base36(now)), "role": "user", "content": script, "createdAt": now }));
    } else if let Some(obj) = session.as_object_mut() {
        obj.insert(
            "messages".into(),
            json!([{ "id": format!("msg_{}", base36(now)), "role": "user", "content": script, "createdAt": now }]),
        );
    }
    let incognito = nekko_js::truthy(session.get("incognito"));
    let keep = |session: Value| async {
        if incognito {
            store.hold_incognito(&Arc::new(Mutex::new(session.clone())));
            Ok(session)
        } else {
            let (st, mut s) = (store.clone(), session);
            tokio::task::spawn_blocking(move || st.save_turn(&mut s, None).map(|_| s))
                .await
                .map_err(|e| e.to_string())?
        }
    };
    session = keep(session).await?;
    let total = parts.len();
    let on_part = |i: usize| {
        let label =
            if total > 1 { format!("Reading part {} of {total}…", i + 1) } else { "Reading aloud…".to_string() };
        say(json!({ "type": "image_status", "sessionId": session_id, "stage": "generating", "label": label }));
    };
    let clock = std::time::Instant::now();
    let spoken = tokio::select! {
        r = speak_with(&ctx.voice_packs, &reading, &parts, &on_part) => Some(r),
        _ = cancel.cancelled() => None,
    };
    let stopped = spoken.is_none() || cancel.is_cancelled();
    let (reply, ending) = match spoken {
        Some(Ok(spoken)) if !stopped => {
            let mut reply =
                narration_reply(&spoken, &reading, &parts, clock.elapsed().as_millis() as u64, nekko_js::now_ms());
            crate::voice_redo::keep_parts(&mut reply, &spoken, &reading, ctx.voice_packs.ffmpeg().as_ref()).await;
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
        eprintln!("nekkod: could not save a narration: {e}");
    }
    say(ending);
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markdown_reads_as_parts_without_code_or_marks() {
        let md = "Intro with **bold** and a [link](https://x.y).\n\n# Setup\n\nRun this:\n\n```sh\nnpm ci\n```\n\n- first step\n- second `code` step\n\n## Done ##\nAll _set_ now";
        let parts = speakable(md, true, true);
        assert_eq!(parts.len(), 3);
        assert_eq!(parts[0], Part { title: None, text: "Intro with bold and a link.".into() });
        assert_eq!(parts[1].title.as_deref(), Some("Setup"));
        assert_eq!(parts[1].text, "Setup. Run this: first step. second code step.");
        assert_eq!(parts[2], Part { title: Some("Done".into()), text: "Done. All set now.".into() });
        assert!(speakable(md, false, true)[1].text.contains("npm ci"));
    }

    #[test]
    fn one_part_when_headings_do_not_split() {
        let parts = speakable("# A\none\n# B\ntwo", true, false);
        assert_eq!(parts, vec![Part { title: None, text: "A. one. B. two.".into() }]);
        assert!(speakable("```\nonly code\n```", true, true).is_empty());
        assert_eq!(speakable("snake_case words stay", true, true)[0].text, "snake_case words stay.");
        assert_eq!(speakable("![a chart](c.png) shows growth", true, true)[0].text, "a chart shows growth.");
    }

    #[test]
    fn readings_and_commands() {
        let r = reading_of(&json!({ "speed": 3, "format": "mp3", "voiceId": "Samantha", "skipCode": false }));
        assert_eq!((r.speed, r.format, r.skip_code, r.by_heading), (2.0, "mp3", false, true));
        assert_eq!(written_format("macos", "mp3"), "m4a");
        assert_eq!(written_format("linux", "m4a"), "wav");
        let (p, args) = speak_command("macos", &r, Path::new("/t/s.txt"), Path::new("/t/o.m4a")).unwrap();
        assert_eq!(p, "say");
        assert!(args.windows(2).any(|w| w == ["-r", "350"]));
        assert!(args.windows(2).any(|w| w == ["-v", "Samantha"]));
        assert!(args.contains(&"--file-format=m4af".to_string()));
        let (p, args) = speak_command("windows", &r, Path::new("s"), Path::new("o")).unwrap();
        assert_eq!(p, "powershell");
        assert!(!args.iter().any(|a| a.contains("Samantha")), "values travel in the environment");
        assert_eq!((sapi_rate(0.5), sapi_rate(1.0), sapi_rate(2.0)), (-10, 0, 10));
        assert!(speak_command("freebsd", &r, Path::new("s"), Path::new("o")).is_none());
        let parts = speakable("# A\none\n# B\ntwo", true, true);
        assert_eq!(spoken_text("macos", &parts), "A. one.\n\n[[slnc 700]]\n\nB. two.");
    }

    #[test]
    fn ffmpeg_audio_args_pick_the_encoder_the_build_has() {
        let (i, o) = (Path::new("/t/in.wav"), Path::new("/t/out"));
        let lgpl_mac = " A....D aac                  AAC\n A....D aac_at               aac (AudioToolbox)\n A....D libmp3lame           MP3 (LAME)\n";
        let mp3 = ffmpeg_audio_args("mp3", lgpl_mac, i, o).unwrap();
        assert!(mp3.windows(2).any(|w| w == ["-c:a", "libmp3lame"]));
        assert_eq!(mp3.last().unwrap(), "/t/out");
        assert!(ffmpeg_audio_args("m4a", lgpl_mac, i, o).unwrap().windows(2).any(|w| w == ["-c:a", "aac_at"]));
        let plain = " A....D aac                  AAC\n";
        assert!(ffmpeg_audio_args("m4a", plain, i, o).unwrap().windows(2).any(|w| w == ["-c:a", "aac"]));
        assert_eq!(ffmpeg_audio_args("mp3", plain, i, o), None);
        assert_eq!(ffmpeg_audio_args("wav", lgpl_mac, i, o), None);
        assert_eq!(mime_of("mp3"), "audio/mpeg");
    }

    #[test]
    fn voice_listings_parse() {
        let say = "Albert              en_US    # Hello! My name is Albert.\nBad News            en_US    # Hello! My name is Bad News.\nAmélie              fr_CA    # Bonjour !\n";
        let v = parse_say_voices(say);
        assert_eq!(v.len(), 3);
        assert_eq!(v[1]["name"], "Bad News");
        assert_eq!(v[2]["locale"], "fr-CA");
        let espeak = "Pty Language       Age/Gender VoiceName          File                 Other Languages\n 5  af              --/M      Afrikaans          gmw/af\n 5  en-us           --/M      English_(America)  gmw/en-US\n";
        let e = parse_espeak_voices(espeak);
        assert_eq!(e[1]["id"], "en-us");
        assert_eq!(e[1]["name"], "English (America)");
    }

    #[test]
    fn the_reply_carries_the_recording_and_script() {
        let r = reading_of(&json!({ "format": "wav" }));
        let parts = vec![Part { title: Some("Intro".into()), text: "Hello.".into() }];
        let spoken =
            Spoken { bytes: b"RIFF".to_vec(), format: "wav", engine: "system", starts: Vec::new(), takes: Vec::new() };
        let m = narration_reply(&spoken, &r, &parts, 12, 1000);
        assert_eq!(m["audio"][0]["src"], "data:audio/wav;base64,UklGRg==");
        assert_eq!(m["spoken"]["parts"][0]["title"], "Intro");
        assert_eq!(m["spoken"]["engine"], "system");
        assert_eq!(failure(true, "", 1)["content"], "Stopped before the narration finished.");
    }

    #[test]
    fn kokoro_is_chosen_by_voice_id_or_by_default_when_installed() {
        assert_eq!(engine_for(Some("kokoro:bf_emma"), true).unwrap().map(|v| v.sid), Some(21));
        assert!(engine_for(Some("kokoro:bf_emma"), false).unwrap_err().contains("not installed"));
        assert!(engine_for(Some("kokoro:nobody"), true).is_err());
        assert_eq!(engine_for(None, true).unwrap().map(|v| v.key), Some("af_heart"));
        assert!(engine_for(None, false).unwrap().is_none());
        assert!(engine_for(Some("Samantha"), true).unwrap().is_none());
    }

    #[test]
    fn chunks_split_after_sentences_and_never_exceed_the_limit() {
        let text = "One two three. Four five six! Seven eight nine? Ten.";
        assert_eq!(chunks(text, 30), vec!["One two three. Four five six!", "Seven eight nine? Ten."]);
        let long = "word ".repeat(200);
        assert!(chunks(&long, 50).iter().all(|c| c.chars().count() <= 50));
        assert_eq!(chunks(&long, 50).join(" ").split_whitespace().count(), 200);
        assert_eq!(chunks("v1.2 is out.", 400), vec!["v1.2 is out."]);
        assert!(chunks("", 10).is_empty());
    }

    #[test]
    fn wavs_round_trip_and_join_with_pauses() {
        let a = Pcm { rate: 1000, channels: 1, samples: vec![1; 500] };
        assert_eq!(read_wav(&write_wav(&a)).unwrap(), a);
        assert!(read_wav(b"nope").is_err());
        let (joined, starts) = join_takes(&[vec![a.clone(), a.clone()], vec![a.clone()]]).unwrap();
        // 500 + 250 gap + 500, then 700 gap, then 500.
        assert_eq!(joined.samples.len(), 500 + 250 + 500 + 700 + 500);
        assert_eq!(starts, vec![0.0, 1.95]);
        let other = Pcm { rate: 2000, ..a.clone() };
        assert!(join_takes(&[vec![a], vec![other]]).is_err());
    }
}
