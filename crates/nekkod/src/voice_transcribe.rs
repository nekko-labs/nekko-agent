//! Transcribe, the Voice chat task that turns a recording or a video into a
//! transcript with timestamps and, optionally, who spoke.
//!
//! `chat:transcribe` decodes the attachment to 16 kHz mono WAV (a WAV in this
//! process, anything else through ffmpeg, or macOS's afconvert for audio),
//! finds the speech with Silero VAD and reads each stretch with Whisper (both
//! run by sherpa-onnx's `sherpa-onnx-vad-with-offline-asr`), and, when asked,
//! labels the speakers with sherpa-onnx's offline speaker diarization
//! (pyannote segmentation 3.0 and a WeSpeaker CAM++ embedding). Everything
//! comes from the `transcribe` voice pack (voice_packs.rs) and runs on this
//! computer. The reply carries the transcript, TXT and SRT files, and the
//! structured segments (start, end, text, speaker) for Voice over and Edit.

use crate::routes::Ctx;
use crate::voice_packs::{Pack, PackFile, VoicePacks, find_file};
use base64::Engine;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tokio::io::AsyncReadExt;

pub const CHANNELS: &[&str] = &["chat:transcribe"];

const SHERPA_BASE: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download";

/// The model directory inside the Whisper archive.
const WHISPER_DIR: &str = "sherpa-onnx-whisper-base";
const SEGMENTATION_DIR: &str = "sherpa-onnx-pyannote-segmentation-3-0";
/// The English word-timing model (see `voice_words`).
const TIMING_DIR: &str = "sherpa-onnx-nemo-ctc-en-conformer-small";

const NOTICE: &str = "Transcribe uses sherpa-onnx (k2-fsa, Apache-2.0); Whisper base (OpenAI, MIT); Silero VAD (Silero Team, MIT); pyannote segmentation 3.0 (CNRS, MIT; sherpa-onnx's export); the WeSpeaker CAM++ VoxCeleb speaker embedding (WeSpeaker, Apache-2.0 code; the model follows the VoxCeleb dataset's CC BY 4.0 licence, attribution to the WeSpeaker authors and the VoxCeleb dataset); and the NVIDIA NeMo Conformer CTC small English model that times words (NVIDIA, CC BY 4.0, exported by sherpa-onnx).";

/// The `transcribe` pack for `os`/`arch`: the sherpa-onnx runtime and the four
/// models, each pinned by size and sha256 (checked against the k2-fsa releases).
pub fn pack(os: &str, arch: &str) -> Option<Pack> {
    let (asset, size, sha256) = crate::voice_packs::sherpa_runtime(os, arch)?;
    let file = |url: String, size: u64, sha256: &'static str, unpack: bool, name: &'static str| PackFile {
        url,
        size,
        sha256,
        unpack,
        name,
    };
    Some(Pack {
        id: "transcribe",
        label: "Transcribe (speech, words and speakers)",
        version: "sherpa-onnx v2.0.4 + whisper-base + silero-vad + pyannote-segmentation-3-0 + wespeaker-campp + nemo-ctc-en-conformer-small",
        licence: "MIT, Apache-2.0, CC BY 4.0",
        notice: NOTICE,
        files: vec![
            file(format!("{SHERPA_BASE}/{}/{asset}", crate::voice_packs::SHERPA), size, sha256, true, "runtime"),
            file(
                format!("{SHERPA_BASE}/asr-models/{WHISPER_DIR}.tar.bz2"),
                207_557_382,
                "911b2083efd7c0dca2ac3b358b75222660dc09fb716d64fbfc417ba6c99ff3de",
                true,
                "whisper",
            ),
            file(
                format!("{SHERPA_BASE}/asr-models/silero_vad.onnx"),
                643_854,
                "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6",
                false,
                "silero_vad.onnx",
            ),
            file(
                format!("{SHERPA_BASE}/speaker-segmentation-models/{SEGMENTATION_DIR}.tar.bz2"),
                6_958_444,
                "24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488",
                true,
                "segmentation",
            ),
            file(
                format!("{SHERPA_BASE}/speaker-recongition-models/wespeaker_en_voxceleb_CAM++.onnx"),
                29_281_675,
                "00eddc01af58afef93d870df1138e41711619b4b7c1c505b48106ee003daa833",
                false,
                "speaker-embedding.onnx",
            ),
            file(
                format!("{SHERPA_BASE}/asr-models/{TIMING_DIR}.tar.bz2"),
                76_482_338,
                "83dcb462aece5bef4e8072c267419389f0b8d1f91152d8851765f284ff664caa",
                true,
                "timing",
            ),
        ],
    })
}

/// An installed transcribe pack: the two programs and the model files.
#[derive(Debug, Clone)]
pub struct Kit {
    pub asr: PathBuf,
    pub diarize: PathBuf,
    pub whisper: PathBuf,
    pub vad: PathBuf,
    pub segmentation: PathBuf,
    pub embedding: PathBuf,
    /// The word-timing model; `None` leaves words spread within each stretch.
    pub timing: Option<Timing>,
}

/// The English word-timing model and the program that runs it.
#[derive(Debug, Clone)]
pub struct Timing {
    pub offline: PathBuf,
    pub model: PathBuf,
    pub tokens: PathBuf,
}

pub fn kit(packs: &VoicePacks) -> Option<Kit> {
    if !packs.installed("transcribe") {
        return None;
    }
    let root = packs.dir_of("transcribe");
    let exe = |name: &str| if cfg!(windows) { format!("{name}.exe") } else { name.to_string() };
    let runtime = root.join("runtime");
    let kit = Kit {
        asr: find_file(&runtime, &exe("sherpa-onnx-vad-with-offline-asr"), 4)?,
        diarize: find_file(&runtime, &exe("sherpa-onnx-offline-speaker-diarization"), 4)?,
        whisper: root.join("whisper").join(WHISPER_DIR),
        vad: root.join("silero_vad.onnx"),
        segmentation: root.join("segmentation").join(SEGMENTATION_DIR).join("model.int8.onnx"),
        embedding: root.join("speaker-embedding.onnx"),
        timing: timing_of(&root, &runtime, &exe("sherpa-onnx-offline")),
    };
    let ready = kit.vad.is_file()
        && kit.embedding.is_file()
        && kit.segmentation.is_file()
        && kit.whisper.join("base-tokens.txt").is_file();
    ready.then_some(kit)
}

fn timing_of(root: &Path, runtime: &Path, program: &str) -> Option<Timing> {
    let dir = root.join("timing").join(TIMING_DIR);
    let timing = Timing {
        offline: find_file(runtime, program, 4)?,
        model: dir.join("model.int8.onnx"),
        tokens: dir.join("tokens.txt"),
    };
    (timing.model.is_file() && timing.tokens.is_file()).then_some(timing)
}

fn threads() -> usize {
    std::thread::available_parallelism().map(|n| n.get().clamp(2, 8)).unwrap_or(4)
}

impl Kit {
    /// `sherpa-onnx-vad-with-offline-asr` on `wav`; `language` is a Whisper code, or `None` to detect it.
    pub fn asr_args(&self, language: Option<&str>, wav: &Path) -> Vec<String> {
        let w = |f: &str| self.whisper.join(f).to_string_lossy().into_owned();
        vec![
            format!("--silero-vad-model={}", self.vad.to_string_lossy()),
            format!("--tokens={}", w("base-tokens.txt")),
            format!("--whisper-encoder={}", w("base-encoder.int8.onnx")),
            format!("--whisper-decoder={}", w("base-decoder.int8.onnx")),
            format!("--whisper-language={}", language.unwrap_or("")),
            format!("--num-threads={}", threads()),
            wav.to_string_lossy().into_owned(),
        ]
    }

    /// The diarization run: a known speaker count, else a clustering threshold.
    pub fn diarize_args(&self, speakers: Option<u8>, wav: &Path) -> Vec<String> {
        let cluster = match speakers {
            Some(n) => format!("--clustering.num-clusters={n}"),
            None => format!("--clustering.cluster-threshold={AUTO_THRESHOLD}"),
        };
        vec![
            cluster,
            format!("--segmentation.pyannote-model={}", self.segmentation.to_string_lossy()),
            format!("--embedding.model={}", self.embedding.to_string_lossy()),
            format!("--segmentation.num-threads={}", threads()),
            format!("--embedding.num-threads={}", threads()),
            wav.to_string_lossy().into_owned(),
        ]
    }
}

/// How alike two voices must be to count as one speaker when the count is not given.
const AUTO_THRESHOLD: f64 = 0.8;

// ---------------------------------------------------------------- options

/// Which files the reply offers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Files {
    Both,
    Txt,
    Srt,
}

/// A Transcribe chat's settings (`VoiceChatParams`).
#[derive(Debug, Clone, PartialEq)]
pub struct Options {
    /// A Whisper language code, or `None` to detect it.
    pub language: Option<String>,
    pub speakers: bool,
    /// 2 to 6, or `None` to find out.
    pub speaker_count: Option<u8>,
    pub timestamps: bool,
    pub files: Files,
}

pub fn options_of(params: &Value) -> Options {
    let language = params
        .get("transcribeLanguage")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|l| (2..=3).contains(&l.len()) && l.bytes().all(|b| b.is_ascii_lowercase()))
        .map(str::to_string);
    let flag = |k: &str| params.get(k).and_then(Value::as_bool).unwrap_or(true);
    let speaker_count =
        params.get("speakerCount").and_then(Value::as_u64).filter(|n| (2..=6).contains(n)).map(|n| n as u8);
    let files = match params.get("transcriptFiles").and_then(Value::as_str) {
        Some("txt") => Files::Txt,
        Some("srt") => Files::Srt,
        _ => Files::Both,
    };
    Options { language, speakers: flag("speakers"), speaker_count, timestamps: flag("timestamps"), files }
}

// -------------------------------------------------------------- transcript

#[derive(Debug, Clone, PartialEq)]
pub struct Segment {
    pub start: f64,
    pub end: f64,
    pub text: String,
    pub speaker: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Turn {
    pub start: f64,
    pub end: f64,
    pub speaker: String,
}

/// One line of the speech recognizer: `0.358 -- 16.300: words`.
pub fn parse_asr_line(line: &str) -> Option<(f64, f64, String)> {
    let (start, rest) = line.trim().split_once(" -- ")?;
    let (end, text) = rest.split_once(": ")?;
    let text = text.trim();
    (!text.is_empty()).then(|| Some((start.trim().parse().ok()?, end.trim().parse().ok()?, text.to_string())))?
}

/// One line of the diarizer: `0.031 -- 0.368 speaker_01`.
pub fn parse_turn_line(line: &str) -> Option<Turn> {
    let (start, rest) = line.trim().split_once(" -- ")?;
    let (end, speaker) = rest.split_once(' ')?;
    let speaker = speaker.trim();
    speaker.starts_with("speaker_").then(|| {
        Some(Turn { start: start.trim().parse().ok()?, end: end.trim().parse().ok()?, speaker: speaker.to_string() })
    })?
}

/// `progress 37.50%`, as a fraction.
pub fn parse_progress(line: &str) -> Option<f64> {
    let pct = line.trim().strip_prefix("progress ")?.strip_suffix('%')?;
    pct.trim().parse::<f64>().ok().map(|p| (p / 100.0).clamp(0.0, 1.0))
}

/// Sentences, each with its trailing space-separated punctuation, in order.
fn sentences(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let chars: Vec<char> = text.chars().collect();
    for (i, c) in chars.iter().enumerate() {
        cur.push(*c);
        let ends =
            matches!(c, '.' | '!' | '?' | '。' | '！' | '？') && chars.get(i + 1).is_none_or(|n| n.is_whitespace());
        if ends {
            out.push(std::mem::take(&mut cur).trim().to_string());
        }
    }
    if !cur.trim().is_empty() {
        out.push(cur.trim().to_string());
    }
    out.retain(|s| !s.is_empty());
    out
}

/// Turn a recognized stretch into segments with speakers. The speaker at each
/// tenth of a second is whoever's turn began last; short runs fold into their
/// neighbour; a stretch with two real speakers is split at sentence ends in
/// proportion to the time each held.
pub fn assign_speakers(seg: &Segment, turns: &[Turn]) -> Vec<Segment> {
    const TICK: f64 = 0.1;
    const MIN_RUN: f64 = 1.5;
    let ticks = (((seg.end - seg.start) / TICK).ceil() as usize).max(1);
    let who_at = |t: f64| -> Option<&str> {
        turns
            .iter()
            .filter(|u| u.start <= t && t < u.end)
            .max_by(|a, b| a.start.total_cmp(&b.start))
            .map(|u| u.speaker.as_str())
    };
    let mut labels: Vec<Option<&str>> = (0..ticks).map(|i| who_at(seg.start + (i as f64 + 0.5) * TICK)).collect();
    // Between turns the previous speaker keeps the floor; before the first, the next one has it.
    let mut last = labels.iter().flatten().next().copied();
    for l in labels.iter_mut() {
        match l {
            Some(s) => last = Some(s),
            None => *l = last,
        }
    }
    let nearest = || {
        turns
            .iter()
            .min_by(|a, b| {
                let d = |u: &Turn| (u.start - seg.start).abs().min((u.end - seg.start).abs());
                d(a).total_cmp(&d(b))
            })
            .map(|u| u.speaker.as_str())
    };
    if labels.iter().all(Option::is_none) {
        return vec![Segment { speaker: nearest().map(str::to_string), ..seg.clone() }];
    }
    // Runs of one speaker, as (speaker, first tick, ticks).
    let mut runs: Vec<(&str, usize, usize)> = Vec::new();
    for (i, l) in labels.iter().enumerate() {
        let s = l.unwrap_or("");
        match runs.last_mut() {
            Some(r) if r.0 == s => r.2 += 1,
            _ => runs.push((s, i, 1)),
        }
    }
    let min_ticks = (MIN_RUN / TICK) as usize;
    while runs.len() > 1 {
        let Some(short) = runs.iter().position(|r| r.2 < min_ticks) else { break };
        let into = if short == 0 { 1 } else { short - 1 };
        let moved = runs[short].2;
        runs[into].2 += moved;
        if into > short {
            runs[into].1 = runs[short].1;
        }
        runs.remove(short);
        // Neighbours of the removed run may now be one speaker.
        let mut i = 1;
        while i < runs.len() {
            if runs[i].0 == runs[i - 1].0 {
                runs[i - 1].2 += runs[i].2;
                runs.remove(i);
            } else {
                i += 1;
            }
        }
    }
    let one = |speaker: &str| Segment { speaker: Some(speaker.to_string()), ..seg.clone() };
    let parts = sentences(&seg.text);
    if runs.len() == 1 || parts.len() < runs.len() {
        // Whoever held the floor longest speaks it all.
        let mut held: Vec<(&str, usize)> = Vec::new();
        for (s, _, n) in &runs {
            match held.iter_mut().find(|h| h.0 == *s) {
                Some(h) => h.1 += n,
                None => held.push((s, *n)),
            }
        }
        let top = held.iter().max_by_key(|h| h.1).map(|h| h.0).unwrap_or("");
        return vec![one(top)];
    }
    let total_chars: usize = parts.iter().map(|p| p.chars().count()).sum::<usize>().max(1);
    let span = seg.end - seg.start;
    let run_of = |t: f64| -> usize {
        let tick = (((t - seg.start) / TICK) as usize).min(ticks - 1);
        runs.iter().position(|r| tick < r.1 + r.2).unwrap_or(runs.len() - 1)
    };
    let mut out: Vec<Segment> = Vec::new();
    let mut seen = 0usize;
    for p in &parts {
        let len = p.chars().count();
        let from = seg.start + span * seen as f64 / total_chars as f64;
        let to = seg.start + span * (seen + len) as f64 / total_chars as f64;
        seen += len;
        let speaker = runs[run_of((from + to) / 2.0)].0;
        match out.last_mut() {
            Some(prev) if prev.speaker.as_deref() == Some(speaker) => {
                prev.text.push(' ');
                prev.text.push_str(p);
                prev.end = to;
            }
            _ => out.push(Segment { start: from, end: to, text: p.clone(), speaker: Some(speaker.to_string()) }),
        }
    }
    out
}

/// Rename the diarizer's `speaker_NN` to `Speaker 1`, `Speaker 2`, in the order they first speak.
pub fn name_speakers(segments: &mut [Segment]) -> usize {
    let mut order: Vec<String> = Vec::new();
    for s in segments.iter_mut() {
        if let Some(id) = s.speaker.take() {
            let n = match order.iter().position(|o| *o == id) {
                Some(i) => i + 1,
                None => {
                    order.push(id);
                    order.len()
                }
            };
            s.speaker = Some(format!("Speaker {n}"));
        }
    }
    order.len()
}

/// A paragraph: consecutive segments by the same speaker that follow one another closely.
#[derive(Debug, Clone, PartialEq)]
pub struct Paragraph {
    pub start: f64,
    pub end: f64,
    pub speaker: Option<String>,
    pub text: String,
}

pub fn paragraphs(segments: &[Segment]) -> Vec<Paragraph> {
    const GAP: f64 = 3.0;
    const MAX_SECS: f64 = 60.0;
    const MAX_CHARS: usize = 900;
    let mut out: Vec<Paragraph> = Vec::new();
    for s in segments {
        match out.last_mut() {
            Some(p)
                if p.speaker == s.speaker
                    && s.start - p.end <= GAP
                    && s.end - p.start <= MAX_SECS
                    && p.text.len() + s.text.len() < MAX_CHARS =>
            {
                p.text.push(' ');
                p.text.push_str(&s.text);
                p.end = s.end;
            }
            _ => out.push(Paragraph { start: s.start, end: s.end, speaker: s.speaker.clone(), text: s.text.clone() }),
        }
    }
    out
}

/// `H:MM:SS` style used in the transcript: `00:01:05`.
pub fn hms(secs: f64) -> String {
    let t = secs.max(0.0).floor() as u64;
    format!("{:02}:{:02}:{:02}", t / 3600, t / 60 % 60, t % 60)
}

/// `m:ss` for progress labels, `h:mm:ss` from an hour.
pub fn clock(secs: f64) -> String {
    let t = secs.max(0.0).floor() as u64;
    if t >= 3600 {
        format!("{}:{:02}:{:02}", t / 3600, t / 60 % 60, t % 60)
    } else {
        format!("{}:{:02}", t / 60, t % 60)
    }
}

/// The transcript as text: one paragraph per line, `[00:00:04] Speaker 1: words`.
pub fn to_txt(paras: &[Paragraph], timestamps: bool) -> String {
    let mut out = String::new();
    for p in paras {
        let mut line = String::new();
        if timestamps {
            line.push_str(&format!("[{}] ", hms(p.start)));
        }
        if let Some(s) = &p.speaker {
            line.push_str(s);
            line.push_str(": ");
        }
        line.push_str(&p.text);
        out.push_str(&line);
        out.push_str("\n\n");
    }
    out.trim_end().to_string() + "\n"
}

/// `00:00:04,500`.
pub fn srt_time(secs: f64) -> String {
    let ms = (secs.max(0.0) * 1000.0).round() as u64;
    format!("{:02}:{:02}:{:02},{:03}", ms / 3_600_000, ms / 60_000 % 60, ms / 1000 % 60, ms % 1000)
}

/// Split `text` into pieces of at most `max` characters at spaces.
fn chunk_words(text: &str, max: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for sentence in sentences(text) {
        for word in sentence.split_whitespace() {
            match out.last_mut() {
                Some(cur)
                    if cur.chars().count() + 1 + word.chars().count() <= max && !cur.ends_with(['.', '!', '?']) =>
                {
                    cur.push(' ');
                    cur.push_str(word);
                }
                _ => out.push(word.to_string()),
            }
        }
    }
    out
}

/// Subtitles: each segment cut into cues of at most 84 characters, timed in proportion to their length.
pub fn to_srt(segments: &[Segment], with_speakers: bool) -> String {
    let mut out = String::new();
    let mut n = 0;
    for s in segments {
        let pieces = chunk_words(&s.text, 84);
        let total: usize = pieces.iter().map(|p| p.chars().count()).sum::<usize>().max(1);
        let mut seen = 0;
        for (i, p) in pieces.iter().enumerate() {
            let len = p.chars().count();
            let from = s.start + (s.end - s.start) * seen as f64 / total as f64;
            let to = s.start + (s.end - s.start) * (seen + len) as f64 / total as f64;
            seen += len;
            n += 1;
            let who = match (&s.speaker, with_speakers, i) {
                (Some(w), true, 0) => format!("{w}: "),
                _ => String::new(),
            };
            out.push_str(&format!("{n}\n{} --> {}\n{who}{p}\n\n", srt_time(from), srt_time(to)));
        }
    }
    out
}

// ---------------------------------------------------------------- audio in

/// Mono 16 kHz from any 16-bit PCM (linear interpolation; speech does not need better).
pub fn to_mono_16k(pcm: &crate::voice_turns::Pcm) -> crate::voice_turns::Pcm {
    let ch = pcm.channels.max(1) as usize;
    let mono: Vec<f32> =
        pcm.samples.chunks_exact(ch).map(|f| f.iter().map(|&s| f32::from(s)).sum::<f32>() / ch as f32).collect();
    let samples = if pcm.rate == 16_000 || pcm.rate == 0 {
        mono.iter().map(|&s| s.round() as i16).collect()
    } else {
        let step = f64::from(pcm.rate) / 16_000.0;
        let n = (mono.len() as f64 / step).floor() as usize;
        (0..n)
            .map(|i| {
                let at = i as f64 * step;
                let (a, frac) = (at.floor() as usize, (at - at.floor()) as f32);
                let b = (a + 1).min(mono.len() - 1);
                (mono[a] * (1.0 - frac) + mono[b] * frac).round() as i16
            })
            .collect()
    };
    crate::voice_turns::Pcm { rate: 16_000, channels: 1, samples }
}

/// The ffmpeg arguments that turn any audio or video into 16 kHz mono WAV.
pub fn ffmpeg_decode_args(input: &Path, out: &Path) -> Vec<String> {
    let mut args: Vec<String> =
        ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i"].map(String::from).to_vec();
    args.push(input.to_string_lossy().into_owned());
    args.extend(
        ["-vn", "-map_metadata", "-1", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-f", "wav"].map(String::from),
    );
    args.push(out.to_string_lossy().into_owned());
    args
}

const NEEDS_FFMPEG: &str =
    "Transcribe needs ffmpeg to read this file. Get it in Settings › Voice downloads, or choose your own there.";

/// WAV larger than this is not read into memory here; ffmpeg streams it.
const MAX_INLINE_WAV: u64 = 512 * 1024 * 1024;

fn is_wav(path: &Path) -> bool {
    use std::io::Read;
    let mut head = [0u8; 12];
    std::fs::File::open(path).and_then(|mut f| f.read_exact(&mut head)).is_ok()
        && &head[0..4] == b"RIFF"
        && &head[8..12] == b"WAVE"
}

/// Whether this computer can read `path` at all, answered before the turn starts.
pub(crate) fn readable(path: &Path, ffmpeg: bool) -> Result<(), String> {
    let meta = std::fs::metadata(path).map_err(|_| format!("Could not open {}.", path.display()))?;
    if !meta.is_file() {
        return Err(format!("{} is not a file.", path.display()));
    }
    let inline = is_wav(path) && meta.len() <= MAX_INLINE_WAV;
    if inline || ffmpeg || cfg!(target_os = "macos") { Ok(()) } else { Err(NEEDS_FFMPEG.into()) }
}

/// 16 kHz mono WAV of `input`, written to `dir/audio.wav`; its length in seconds.
pub(crate) async fn decode(
    input: &Path,
    dir: &Path,
    ffmpeg: Option<&crate::voice_packs::Ffmpeg>,
) -> Result<(PathBuf, f64), String> {
    let out = dir.join("audio.wav");
    let finish = |out: PathBuf| -> Result<(PathBuf, f64), String> {
        let bytes = std::fs::read(&out).map_err(|e| e.to_string())?;
        let pcm = crate::voice_turns::read_wav(&bytes)
            .map_err(|_| "That file has no audio this app can read.".to_string())?;
        let secs = pcm.samples.len() as f64 / (f64::from(pcm.rate.max(1)) * f64::from(pcm.channels.max(1)));
        if secs < 0.5 {
            return Err("There is no sound in that file.".into());
        }
        // Whatever wrote it, the engine gets plain mono 16 kHz PCM (afconvert writes the extensible header).
        std::fs::write(&out, crate::voice_turns::write_wav(&to_mono_16k(&pcm))).map_err(|e| e.to_string())?;
        Ok((out, secs))
    };
    if is_wav(input) && std::fs::metadata(input).map(|m| m.len()).unwrap_or(u64::MAX) <= MAX_INLINE_WAV {
        let (from, to) = (input.to_path_buf(), out.clone());
        let done = tokio::task::spawn_blocking(move || -> Result<(), String> {
            let pcm = crate::voice_turns::read_wav(&std::fs::read(from).map_err(|e| e.to_string())?)?;
            std::fs::write(to, crate::voice_turns::write_wav(&to_mono_16k(&pcm))).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| e.to_string())?;
        if done.is_ok() {
            return finish(out);
        }
    }
    if let Some(ff) = ffmpeg {
        let o = quiet(&ff.bin.to_string_lossy(), &ffmpeg_decode_args(input, &out)).await?;
        if !o.status.success() {
            let why = String::from_utf8_lossy(&o.stderr);
            let why = why.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("it stopped without a message");
            return Err(format!("ffmpeg could not read that file: {why}"));
        }
        return finish(out);
    }
    if cfg!(target_os = "macos") {
        let args: Vec<String> = vec![
            "-f".into(),
            "WAVE".into(),
            "-d".into(),
            "LEI16@16000".into(),
            "-c".into(),
            "1".into(),
            input.to_string_lossy().into_owned(),
            out.to_string_lossy().into_owned(),
        ];
        if quiet("afconvert", &args).await.is_ok_and(|o| o.status.success()) {
            return finish(out);
        }
    }
    Err(NEEDS_FFMPEG.into())
}

async fn quiet(program: &str, args: &[String]) -> Result<std::process::Output, String> {
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args).stdin(std::process::Stdio::null()).kill_on_drop(true);
    hide(&mut cmd);
    cmd.output().await.map_err(|e| format!("Could not run {program}: {e}"))
}

fn hide(cmd: &mut tokio::process::Command) {
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    crate::procgroup::on_child_spawn(cmd);
}

// ----------------------------------------------------------------- running

/// Run a sherpa-onnx program, handing each line it prints (either stream; `\r`
/// ends a line too, as progress bars use it) to `on_line`.
pub(crate) async fn run_lines(bin: &Path, args: &[String], mut on_line: impl FnMut(&str)) -> Result<(), String> {
    let mut cmd = tokio::process::Command::new(bin);
    cmd.args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    hide(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| format!("Could not run {}: {e}", bin.display()))?;
    let (mut out, mut err) = (child.stdout.take().expect("piped"), child.stderr.take().expect("piped"));
    let (mut pending_out, mut pending_err) = (Vec::new(), Vec::new());
    let (mut buf_out, mut buf_err) = ([0u8; 4096], [0u8; 4096]);
    let (mut open_out, mut open_err) = (true, true);
    let mut tail: Vec<String> = Vec::new();
    let mut take = |pending: &mut Vec<u8>, chunk: &[u8], on_line: &mut dyn FnMut(&str)| {
        for &b in chunk {
            if b == b'\n' || b == b'\r' {
                if !pending.is_empty() {
                    let line = String::from_utf8_lossy(pending).into_owned();
                    on_line(&line);
                    if line.contains("rror") || line.contains("ailed") {
                        tail.push(line);
                    }
                    pending.clear();
                }
            } else {
                pending.push(b);
            }
        }
    };
    while open_out || open_err {
        tokio::select! {
            n = out.read(&mut buf_out), if open_out => match n {
                Ok(0) | Err(_) => open_out = false,
                Ok(n) => take(&mut pending_out, &buf_out[..n], &mut on_line),
            },
            n = err.read(&mut buf_err), if open_err => match n {
                Ok(0) | Err(_) => open_err = false,
                Ok(n) => take(&mut pending_err, &buf_err[..n], &mut on_line),
            },
        }
    }
    take(&mut pending_out, b"\n", &mut on_line);
    take(&mut pending_err, b"\n", &mut on_line);
    let status = child.wait().await.map_err(|e| e.to_string())?;
    if status.success() {
        Ok(())
    } else {
        let why = tail.last().map(|l| l.rsplit(':').next().unwrap_or(l).trim().to_string()).unwrap_or_default();
        Err(if why.is_empty() {
            "The speech engine stopped without a result.".into()
        } else {
            format!("The speech engine stopped: {why}")
        })
    }
}

/// Everything the transcription produced.
pub struct Transcript {
    pub segments: Vec<Segment>,
    pub paragraphs: Vec<Paragraph>,
    pub speakers: usize,
    pub duration: f64,
    /// Every word with its time (fillers Whisper left out included), by time.
    pub words: Vec<crate::voice_words::Word>,
}

/// Read `wav` (`duration` seconds long): speech first, then who spoke when asked.
pub async fn transcribe_wav(
    kit: &Kit,
    wav: &Path,
    duration: f64,
    opts: &Options,
    on_status: &(dyn Fn(String) + Send + Sync),
) -> Result<Transcript, String> {
    let mut found: Vec<Segment> = Vec::new();
    on_status(format!("Transcribing 0:00 of {}…", clock(duration)));
    run_lines(&kit.asr, &kit.asr_args(opts.language.as_deref(), wav), |line| {
        if let Some((start, end, text)) = parse_asr_line(line) {
            on_status(format!("Transcribing {} of {}…", clock(end.min(duration)), clock(duration)));
            found.push(Segment { start, end, text, speaker: None });
        }
    })
    .await?;
    if found.is_empty() {
        return Err("No speech was found in that recording.".into());
    }
    let spoken = found.clone();
    let mut speakers = 0;
    if opts.speakers {
        on_status("Finding who is speaking…".into());
        let mut turns: Vec<Turn> = Vec::new();
        run_lines(&kit.diarize, &kit.diarize_args(opts.speaker_count, wav), |line| {
            if let Some(t) = parse_turn_line(line) {
                turns.push(t);
            } else if let Some(p) = parse_progress(line) {
                on_status(format!("Finding who is speaking… {}%", (p * 100.0).round() as u32));
            }
        })
        .await?;
        if !turns.is_empty() {
            found = found.iter().flat_map(|s| assign_speakers(s, &turns)).collect();
            speakers = name_speakers(&mut found);
        }
    }
    let words = crate::voice_words::time_words(kit, wav, &spoken, opts, on_status).await;
    let paragraphs = paragraphs(&found);
    Ok(Transcript { segments: found, paragraphs, speakers, duration, words })
}

// ------------------------------------------------------------------- reply

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

fn data_url(mime: &str, text: &str) -> String {
    format!("data:{mime};charset=utf-8;base64,{}", base64::engine::general_purpose::STANDARD.encode(text))
}

/// The file's name without its folder or extension.
fn stem(path: &Path) -> String {
    path.file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "transcript".into())
}

/// The words of each segment: a word goes to the segment holding its middle, or the nearest one.
fn assign_words<'a>(
    segments: &[Segment],
    words: &'a [crate::voice_words::Word],
) -> Vec<Vec<&'a crate::voice_words::Word>> {
    let mut out = vec![Vec::new(); segments.len()];
    for w in words {
        let mid = (w.start + w.end) / 2.0;
        let gap = |s: &Segment| {
            if mid < s.start {
                s.start - mid
            } else if mid > s.end {
                mid - s.end
            } else {
                0.0
            }
        };
        if let Some((k, _)) = segments.iter().enumerate().min_by(|a, b| gap(a.1).total_cmp(&gap(b.1))) {
            out[k].push(w);
        }
    }
    out
}

/// The assistant message for a finished transcription.
pub fn reply(t: &Transcript, opts: &Options, source: &Path, ms: u64, now: u64) -> Value {
    let named = t.speakers > 0;
    let txt = to_txt(&t.paragraphs, opts.timestamps);
    let name = stem(source);
    let mut files = Vec::new();
    if opts.files != Files::Srt {
        files.push(json!({ "format": "txt", "name": format!("{name}.txt"), "mime": "text/plain", "src": data_url("text/plain", &txt) }));
    }
    if opts.files != Files::Txt {
        let srt = to_srt(&t.segments, named);
        files.push(json!({ "format": "srt", "name": format!("{name}.srt"), "mime": "application/x-subrip", "src": data_url("application/x-subrip", &srt) }));
    }
    let by_segment = assign_words(&t.segments, &t.words);
    let seg = |(i, s): (usize, &Segment)| {
        let mut o = json!({ "start": round2(s.start), "end": round2(s.end), "text": s.text });
        if let Some(w) = &s.speaker {
            o["speaker"] = json!(w);
        }
        let mine: Vec<Value> = by_segment[i]
            .iter()
            .map(|w| {
                let mut o = json!({ "start": round2(w.start), "end": round2(w.end), "text": w.text });
                if w.filler {
                    o["filler"] = json!(true);
                }
                if w.approx {
                    o["approx"] = json!(true);
                }
                o
            })
            .collect();
        if !mine.is_empty() {
            o["words"] = json!(mine);
        }
        o
    };
    let para = |p: &Paragraph| {
        let mut o = json!({ "start": round2(p.start), "end": round2(p.end), "text": p.text });
        if let Some(w) = &p.speaker {
            o["speaker"] = json!(w);
        }
        o
    };
    json!({
        "id": format!("msg_{}", crate::voice_turns::base36(now + 1)),
        "role": "assistant",
        "content": txt.trim_end(),
        "transcript": {
            "task": "transcribe",
            "engine": "whisper-base",
            "source": source.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
            "language": opts.language,
            "duration": round2(t.duration),
            "speakers": t.speakers,
            "timestamps": opts.timestamps,
            "wordTiming": if t.words.iter().any(|w| !w.approx) { "heard" } else { "estimated" },
            "segments": t.segments.iter().enumerate().map(seg).collect::<Vec<_>>(),
            "paragraphs": t.paragraphs.iter().map(para).collect::<Vec<_>>(),
            "files": files,
            "ms": ms,
        },
        "createdAt": now,
    })
}

fn failure(stopped: bool, message: &str, now: u64) -> Value {
    let content = if stopped {
        "Stopped before the transcript was finished.".to_string()
    } else {
        format!("The transcript could not be made: {message}")
    };
    let mut m = json!({ "id": format!("msg_{}", crate::voice_turns::base36(now + 1)), "role": "assistant", "content": content, "createdAt": now });
    if !stopped {
        m["error"] = json!(true);
    }
    m
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    match channel {
        "chat:transcribe" => {
            if args.len() != 1 {
                return Err("Invalid transcription request: expected one request object".into());
            }
            transcribe(ctx, &args[0]).await
        }
        _ => Err(format!("unknown channel {channel}")),
    }
}

/// `chat:transcribe({ sessionId, path, params })`.
pub async fn transcribe(ctx: &Ctx, request: &Value) -> Result<Value, String> {
    let session_id = request.get("sessionId").and_then(Value::as_str).unwrap_or_default().to_string();
    let path = PathBuf::from(request.get("path").and_then(Value::as_str).unwrap_or_default().trim());
    if path.as_os_str().is_empty() || !path.is_absolute() {
        return Err("Attach a recording or a video to transcribe.".into());
    }
    let opts = options_of(request.get("params").unwrap_or(&Value::Null));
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
        return Err("Choose a voice chat before transcribing.".into());
    }
    if crate::worktrees::execution_mode(&session) == "sandbox" {
        return Err("Transcribing is unsupported in sandbox sessions. No host fallback.".into());
    }
    let Some(kit) = kit(&ctx.voice_packs) else {
        return Err("Transcribe needs its speech models. Get them in this chat's Configurations or in Settings › Voice downloads.".into());
    };
    let ffmpeg = ctx.voice_packs.ffmpeg();
    readable(&path, ffmpeg.is_some())?;
    let Some((cancel, _running)) = ctx.image_turns.claim(&session_id) else {
        fail("This chat is already making something.");
        return Ok(Value::Null);
    };
    let now = nekko_js::now_ms();
    let file_name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let user = json!({ "id": format!("msg_{}", crate::voice_turns::base36(now)), "role": "user", "content": format!("Transcribe {file_name}"), "createdAt": now });
    match session.get_mut("messages") {
        Some(Value::Array(list)) => list.push(user),
        _ => {
            if let Some(obj) = session.as_object_mut() {
                obj.insert("messages".into(), json!([user]));
            }
        }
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
    let status = |label: String| {
        say(json!({ "type": "image_status", "sessionId": session_id, "stage": "generating", "label": label }))
    };
    status("Reading the recording…".into());
    let clock_start = std::time::Instant::now();
    let work = async {
        let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
        let (wav, duration) = decode(&path, dir.path(), ffmpeg.as_ref()).await?;
        transcribe_wav(&kit, &wav, duration, &opts, &status).await
    };
    let done = tokio::select! {
        r = work => Some(r),
        _ = cancel.cancelled() => None,
    };
    let stopped = done.is_none() || cancel.is_cancelled();
    let (message, ending) = match done {
        Some(Ok(t)) if !stopped => {
            let message = reply(&t, &opts, &path, clock_start.elapsed().as_millis() as u64, nekko_js::now_ms());
            let id = message["id"].clone();
            (message, json!({ "type": "done", "sessionId": session_id, "messageId": id }))
        }
        Some(Err(e)) if !stopped => {
            (failure(false, &e, nekko_js::now_ms()), json!({ "type": "error", "sessionId": session_id, "message": e }))
        }
        _ => {
            let message = failure(true, "", nekko_js::now_ms());
            let id = message["id"].clone();
            (message, json!({ "type": "done", "sessionId": session_id, "messageId": id }))
        }
    };
    if let Some(Value::Array(list)) = session.get_mut("messages") {
        list.push(message);
    }
    if let Err(e) = keep(session).await {
        eprintln!("nekkod: could not save a transcript: {e}");
    }
    say(ending);
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seg(start: f64, end: f64, text: &str) -> Segment {
        Segment { start, end, text: text.into(), speaker: None }
    }
    fn turn(start: f64, end: f64, who: &str) -> Turn {
        Turn { start, end, speaker: who.into() }
    }

    #[test]
    fn the_models_are_pinned_from_k2_fsa_with_their_checked_sizes_and_hashes() {
        for (os, arch) in [("macos", "aarch64"), ("windows", "x86_64"), ("linux", "x86_64"), ("linux", "aarch64")] {
            let p = pack(os, arch).expect(os);
            assert_eq!(p.files.len(), 6);
            assert!(
                p.files
                    .iter()
                    .all(|f| f.sha256.len() == 64 && f.url.starts_with("https://github.com/k2-fsa/sherpa-onnx/"))
            );
        }
        assert!(pack("macos", "x86_64").is_none(), "no Intel Mac runtime is pinned");
        let p = pack("macos", "aarch64").unwrap();
        let by = |n: &str| p.files.iter().find(|f| f.name == n).unwrap();
        assert_eq!(by("timing").size, 76_482_338);
        assert!(by("timing").unpack && by("timing").url.ends_with("sherpa-onnx-nemo-ctc-en-conformer-small.tar.bz2"));
        assert_eq!(by("segmentation").size, 6_958_444);
        assert_eq!(by("segmentation").sha256, "24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488");
        assert!(by("speaker-embedding.onnx").url.ends_with("wespeaker_en_voxceleb_CAM++.onnx"));
        assert_eq!(
            by("speaker-embedding.onnx").sha256,
            "00eddc01af58afef93d870df1138e41711619b4b7c1c505b48106ee003daa833"
        );
        assert!(!by("speaker-embedding.onnx").unpack && by("whisper").unpack);
        assert!(p.notice.contains("CC BY 4.0") && p.licence.contains("CC BY 4.0"));
    }

    #[test]
    fn settings_read_with_defaults_and_refuse_odd_values() {
        let o = options_of(&json!({}));
        assert_eq!(
            o,
            Options { language: None, speakers: true, speaker_count: None, timestamps: true, files: Files::Both }
        );
        let o = options_of(
            &json!({ "transcribeLanguage": "de", "speakers": false, "speakerCount": 3, "timestamps": false, "transcriptFiles": "srt" }),
        );
        assert_eq!(o.language.as_deref(), Some("de"));
        assert!(!o.speakers && !o.timestamps);
        assert_eq!((o.speaker_count, o.files), (Some(3), Files::Srt));
        let o = options_of(&json!({ "transcribeLanguage": "auto", "speakerCount": 9 }));
        assert_eq!((o.language, o.speaker_count), (None, None));
        assert_eq!(options_of(&json!({ "transcribeLanguage": "--x=1" })).language, None);
    }

    #[test]
    fn program_arguments_follow_the_settings() {
        let k = Kit {
            asr: "asr".into(),
            diarize: "d".into(),
            whisper: "/m/whisper".into(),
            vad: "/m/vad.onnx".into(),
            segmentation: "/m/seg.onnx".into(),
            embedding: "/m/emb.onnx".into(),
            timing: None,
        };
        let a = k.asr_args(Some("fr"), Path::new("/a.wav"));
        assert!(a.contains(&"--whisper-language=fr".to_string()) && a.last().unwrap() == "/a.wav");
        assert!(k.asr_args(None, Path::new("/a.wav")).contains(&"--whisper-language=".to_string()));
        assert!(k.diarize_args(Some(4), Path::new("/a.wav")).contains(&"--clustering.num-clusters=4".to_string()));
        assert!(
            k.diarize_args(None, Path::new("/a.wav")).iter().any(|a| a.starts_with("--clustering.cluster-threshold="))
        );
    }

    #[test]
    fn engine_lines_parse() {
        assert_eq!(
            parse_asr_line("0.358 -- 16.300: And you worked, right?"),
            Some((0.358, 16.3, "And you worked, right?".into()))
        );
        assert_eq!(parse_asr_line("Elapsed seconds: 4.262 s"), None);
        assert_eq!(parse_asr_line("1.0 -- 2.0: "), None);
        assert_eq!(parse_turn_line("0.875 -- 2.731 speaker_01"), Some(turn(0.875, 2.731, "speaker_01")));
        assert_eq!(parse_turn_line("0.1 -- 0.2 something"), None);
        assert_eq!(parse_progress("progress 37.50%"), Some(0.375));
        assert_eq!(parse_progress("Started"), None);
    }

    #[test]
    fn subtitles_are_timed_and_cut_to_a_readable_length() {
        assert_eq!(srt_time(4.5), "00:00:04,500");
        assert_eq!(srt_time(3725.04), "01:02:05,040");
        let mut s = seg(1.0, 3.0, "Hello there.");
        s.speaker = Some("Speaker 1".into());
        assert_eq!(to_srt(&[s.clone()], true), "1\n00:00:01,000 --> 00:00:03,000\nSpeaker 1: Hello there.\n\n");
        assert_eq!(to_srt(&[s], false), "1\n00:00:01,000 --> 00:00:03,000\nHello there.\n\n");
        let long = seg(0.0, 20.0, &"word ".repeat(40));
        let srt = to_srt(&[long], false);
        let cues: Vec<&str> = srt.trim_end().split("\n\n").collect();
        assert!(cues.len() >= 3, "{srt}");
        for cue in &cues {
            let text = cue.lines().nth(2).unwrap();
            assert!(text.chars().count() <= 84, "{text}");
        }
        assert!(srt.contains("--> 00:00:20,000"), "the last cue ends where the segment does");
    }

    #[test]
    fn a_segment_with_one_speaker_takes_that_speaker() {
        let out = assign_speakers(&seg(0.0, 6.0, "Hello. How are you?"), &[turn(0.0, 6.5, "speaker_00")]);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].speaker.as_deref(), Some("speaker_00"));
        assert_eq!(out[0].text, "Hello. How are you?");
    }

    #[test]
    fn a_segment_spanning_two_speakers_splits_at_a_sentence() {
        let turns = [turn(0.0, 5.0, "speaker_01"), turn(5.0, 10.0, "speaker_00")];
        let out = assign_speakers(&seg(0.0, 10.0, "First thing said here. Second thing said there."), &turns);
        assert_eq!(out.len(), 2, "{out:?}");
        assert_eq!((out[0].speaker.as_deref(), out[0].text.as_str()), (Some("speaker_01"), "First thing said here."));
        assert_eq!((out[1].speaker.as_deref(), out[1].text.as_str()), (Some("speaker_00"), "Second thing said there."));
        assert!(out[0].end <= out[1].start + 1e-9 && out[1].end <= 10.0 + 1e-9);
    }

    #[test]
    fn a_short_interjection_and_a_text_without_sentences_do_not_split() {
        // A one second "yeah" inside a long turn folds into the long turn.
        let turns = [turn(0.0, 10.0, "speaker_00"), turn(4.0, 5.0, "speaker_01")];
        let out = assign_speakers(&seg(0.0, 10.0, "One. Two. Three. Four."), &turns);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].speaker.as_deref(), Some("speaker_00"));
        // Two real speakers but one run-on sentence: the longer holder keeps all of it.
        let turns = [turn(0.0, 3.0, "speaker_01"), turn(3.0, 10.0, "speaker_00")];
        let out = assign_speakers(&seg(0.0, 10.0, "no stops in this whole thing"), &turns);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].speaker.as_deref(), Some("speaker_00"));
    }

    #[test]
    fn speech_outside_every_turn_takes_the_nearest_speaker() {
        let out =
            assign_speakers(&seg(20.0, 22.0, "Late."), &[turn(0.0, 5.0, "speaker_00"), turn(9.0, 12.0, "speaker_01")]);
        assert_eq!(out[0].speaker.as_deref(), Some("speaker_01"));
    }

    #[test]
    fn speakers_are_named_in_the_order_they_first_speak() {
        let mut segs = vec![seg(0.0, 1.0, "a"), seg(1.0, 2.0, "b"), seg(2.0, 3.0, "c")];
        segs[0].speaker = Some("speaker_01".into());
        segs[1].speaker = Some("speaker_00".into());
        segs[2].speaker = Some("speaker_01".into());
        assert_eq!(name_speakers(&mut segs), 2);
        let names: Vec<_> = segs.iter().map(|s| s.speaker.clone().unwrap()).collect();
        assert_eq!(names, ["Speaker 1", "Speaker 2", "Speaker 1"]);
    }

    #[test]
    fn paragraphs_merge_one_speaker_and_break_on_a_change_or_a_long_gap() {
        let mut segs =
            vec![seg(0.0, 4.0, "One."), seg(4.5, 8.0, "Two."), seg(8.5, 9.0, "Three."), seg(20.0, 22.0, "Four.")];
        for s in &mut segs[..2] {
            s.speaker = Some("Speaker 1".into());
        }
        for s in &mut segs[2..] {
            s.speaker = Some("Speaker 2".into());
        }
        segs[3].speaker = Some("Speaker 2".into());
        let p = paragraphs(&segs);
        assert_eq!(p.len(), 3, "{p:?}");
        assert_eq!((p[0].text.as_str(), p[0].start, p[0].end), ("One. Two.", 0.0, 8.0));
        assert_eq!(p[1].text, "Three.");
        assert_eq!(p[2].start, 20.0, "a gap over three seconds starts a new paragraph");
        // No speakers: they all read as one speaker's text until the gap.
        let plain = paragraphs(&[seg(0.0, 2.0, "A."), seg(2.5, 4.0, "B.")]);
        assert_eq!(plain.len(), 1);
    }

    #[test]
    fn the_text_file_shows_time_and_speaker_when_asked() {
        let p = vec![
            Paragraph { start: 4.0, end: 8.0, speaker: Some("Speaker 1".into()), text: "Let's start.".into() },
            Paragraph { start: 65.2, end: 70.0, speaker: Some("Speaker 2".into()), text: "Sure.".into() },
        ];
        assert_eq!(to_txt(&p, true), "[00:00:04] Speaker 1: Let's start.\n\n[00:01:05] Speaker 2: Sure.\n");
        assert_eq!(to_txt(&p, false), "Speaker 1: Let's start.\n\nSpeaker 2: Sure.\n");
        assert_eq!(clock(150.0), "2:30");
        assert_eq!(clock(3725.0), "1:02:05");
    }

    #[test]
    fn audio_becomes_mono_16k() {
        use crate::voice_turns::Pcm;
        // One second of 48 kHz stereo.
        let stereo = Pcm {
            rate: 48_000,
            channels: 2,
            samples: (0..96_000).map(|i| if i % 2 == 0 { 1000 } else { 3000 }).collect(),
        };
        let out = to_mono_16k(&stereo);
        assert_eq!((out.rate, out.channels, out.samples.len()), (16_000, 1, 16_000));
        assert!(out.samples.iter().all(|&s| s == 2000));
        let same = Pcm { rate: 16_000, channels: 1, samples: vec![1, 2, 3] };
        assert_eq!(to_mono_16k(&same), same);
        let args = ffmpeg_decode_args(Path::new("/in.mp4"), Path::new("/out.wav"));
        assert!(args.windows(2).any(|w| w == ["-ar", "16000"]) && args.windows(2).any(|w| w == ["-ac", "1"]));
        assert!(args.contains(&"-vn".to_string()) && args.last().unwrap() == "/out.wav");
    }

    #[test]
    fn the_reply_carries_the_transcript_files_and_segments() {
        let mut a = seg(4.0, 8.0, "Let's start.");
        a.speaker = Some("Speaker 1".into());
        let segments = vec![a];
        let words = vec![
            crate::voice_words::Word { start: 4.2, end: 4.6, text: "Let's".into(), filler: false, approx: false },
            crate::voice_words::Word { start: 5.0, end: 5.3, text: "um".into(), filler: true, approx: true },
        ];
        let t = Transcript { paragraphs: paragraphs(&segments), segments, speakers: 1, duration: 12.0, words };
        let opts = options_of(&json!({}));
        let r = reply(&t, &opts, Path::new("/x/Team sync.mp4"), 1500, 10);
        assert_eq!(r["content"], "[00:00:04] Speaker 1: Let's start.");
        assert_eq!(r["transcript"]["segments"][0]["speaker"], "Speaker 1");
        let w = &r["transcript"]["segments"][0]["words"];
        assert_eq!((w[0]["text"].as_str(), w[0]["start"].as_f64()), (Some("Let's"), Some(4.2)));
        assert!(w[0].get("approx").is_none() && w[1]["filler"] == true && w[1]["approx"] == true);
        assert_eq!(r["transcript"]["wordTiming"], "heard");
        assert_eq!(r["transcript"]["files"][0]["name"], "Team sync.txt");
        assert_eq!(r["transcript"]["files"][1]["name"], "Team sync.srt");
        assert!(
            r["transcript"]["files"][1]["src"]
                .as_str()
                .unwrap()
                .starts_with("data:application/x-subrip;charset=utf-8;base64,")
        );
        let only_txt = reply(&t, &options_of(&json!({ "transcriptFiles": "txt" })), Path::new("/a.wav"), 1, 10);
        assert_eq!(only_txt["transcript"]["files"].as_array().map(Vec::len), Some(1));
    }
}
