//! The Edit task of Voice chats: `chat:editRecording` cleans up an attached
//! recording (audio or video) with the ffmpeg Voice runs as a separate program
//! (`voice_packs::ffmpeg`): reduce noise (`afftdn`), shorten long pauses
//! (`silenceremove`), even out loudness (`loudnorm`, measured first, then
//! applied linearly) and an optional high-pass. Only filters the LGPL builds
//! ship are used, and the build is asked (`-filters`) before a step is run.
//!
//! A video keeps its picture untouched (`-c:v copy`) and gets the new sound;
//! an audio file is written in the asked file type. The reply is the edited
//! file with a before and after line (length, loudness).
//!
//! Cuts (`[start, end]` ranges to drop) close up through `aselect`. "Remove ums
//! and uhs" fills them: the recording is transcribed with word times
//! (`voice_words`), each "um" and "uh" becomes a short cut, and the cuts are
//! snapped to quiet samples so a join does not click. A video loses the same
//! frames as its sound loses time, which needs the picture re-encoded (the
//! build's H.264 encoder, hardware first); with no cuts the picture is copied.

use crate::routes::Ctx;
use crate::voice_packs::Ffmpeg;
use base64::Engine;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};

pub const CHANNELS: &[&str] = &["chat:editRecording"];

/// The largest recording Edit takes, and the longest (two passes over it run
/// on this computer, and the result is kept in the chat).
pub(crate) const MAX_INPUT_BYTES: u64 = 2 * 1024 * 1024 * 1024;
pub(crate) const MAX_SECONDS: f64 = 6.0 * 3600.0;
/// The largest edited file kept in a chat (it is stored with the messages).
const MAX_OUTPUT_BYTES: u64 = 96 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Strength {
    Light,
    Medium,
    Strong,
}

impl Strength {
    fn parse(s: Option<&str>) -> Strength {
        match s {
            Some("light") => Strength::Light,
            Some("strong") => Strength::Strong,
            _ => Strength::Medium,
        }
    }
    /// afftdn's noise reduction in dB.
    fn db(self) -> u32 {
        match self {
            Strength::Light => 8,
            Strength::Medium => 14,
            Strength::Strong => 22,
        }
    }
    fn word(self) -> &'static str {
        match self {
            Strength::Light => "light",
            Strength::Medium => "medium",
            Strength::Strong => "strong",
        }
    }
}

/// Which steps one edit runs, from the chat's Edit settings.
#[derive(Debug, Clone, PartialEq)]
pub struct Plan {
    pub denoise: Option<Strength>,
    /// Pauses longer than this many seconds are cut down to about it (silenceremove
    /// waits this long before cutting and keeps none after).
    pub max_pause: Option<f64>,
    pub high_pass: bool,
    /// The loudness target in LUFS (podcast -16, video -14).
    pub loudness: Option<f64>,
    /// Ranges (seconds) to drop, in ascending order.
    pub cuts: Vec<(f64, f64)>,
    /// Remove "um" and "uh": the cuts for them are found from a transcript before the edit runs.
    pub fillers: bool,
    /// The file type asked for an audio file: mp3, wav or m4a.
    pub format: String,
}

const TRUE_PEAK: f64 = -1.5;
const LRA: f64 = 11.0;

impl Plan {
    pub fn from_params(params: &Value, cuts: Vec<(f64, f64)>) -> Plan {
        let on = |k: &str, d: bool| params.get(k).and_then(Value::as_bool).unwrap_or(d);
        let denoise = on("denoise", true).then(|| Strength::parse(params.get("noiseStrength").and_then(Value::as_str)));
        let max_pause = on("shortenPauses", true)
            .then(|| params.get("maxPause").and_then(Value::as_f64).unwrap_or(1.0).clamp(0.3, 5.0));
        let loudness = match params.get("loudness").and_then(Value::as_str) {
            Some("none") => None,
            Some("video") => Some(-14.0),
            _ => Some(-16.0),
        };
        let format = match params.get("format").and_then(Value::as_str) {
            Some(f @ ("wav" | "m4a")) => f.to_string(),
            _ => "mp3".to_string(),
        };
        Plan {
            denoise,
            max_pause,
            high_pass: on("highPass", false),
            loudness,
            cuts,
            fillers: on("removeFillers", false),
            format,
        }
    }

    pub fn is_empty(&self) -> bool {
        !self.fillers && !self.has_work()
    }

    /// Whether any step other than looking for fillers is left to run.
    pub fn has_work(&self) -> bool {
        self.denoise.is_some()
            || self.max_pause.is_some()
            || self.high_pass
            || self.loudness.is_some()
            || !self.cuts.is_empty()
    }

    /// The steps by name, for the reply's chips.
    pub fn steps(&self) -> Vec<&'static str> {
        let mut s = Vec::new();
        if self.fillers {
            s.push("fillers");
        } else if !self.cuts.is_empty() {
            s.push("cuts");
        }
        if self.high_pass {
            s.push("highpass");
        }
        if self.denoise.is_some() {
            s.push("denoise");
        }
        if self.max_pause.is_some() {
            s.push("pauses");
        }
        if self.loudness.is_some() {
            s.push("loudness");
        }
        s
    }

    /// The filters a build must have for this plan.
    pub fn required_filters(&self) -> Vec<&'static str> {
        let mut f = Vec::new();
        if !self.cuts.is_empty() {
            f.extend(["aselect", "asetpts", "asetnsamples"]);
        }
        if self.high_pass {
            f.push("highpass");
        }
        if self.denoise.is_some() {
            f.push("afftdn");
        }
        if self.max_pause.is_some() {
            f.push("silenceremove");
        }
        if self.loudness.is_some() {
            f.extend(["loudnorm", "aresample"]);
        }
        f
    }

    /// The rumble and noise filters, which run before pauses are looked for.
    pub fn tone_chain(&self) -> Vec<String> {
        let mut c = Vec::new();
        if self.high_pass {
            c.push("highpass=f=80".to_string());
        }
        if let Some(s) = self.denoise {
            c.push(format!("afftdn=nr={}:nf=-40:tn=1", s.db()));
        }
        c
    }

    /// The filters before the loudness step, in the order they run: cuts, high-pass
    /// (so rumble does not feed the denoiser), noise, then pauses (once the noise
    /// floor is down, so the silence threshold is reliable).
    pub fn chain(&self) -> Vec<String> {
        let mut c = Vec::new();
        if !self.cuts.is_empty() {
            c.push(cut_filter(&self.cuts));
        }
        c.extend(self.tone_chain());
        if let Some(p) = self.max_pause {
            c.push(format!("silenceremove=stop_periods=-1:stop_duration={p}:stop_threshold=-45dB:stop_silence=0"));
        }
        c
    }
}

/// The quiet stretches `silencedetect` reported in ffmpeg's log, as `[start, end]`
/// seconds; one still open at the end of the file runs to `total`.
pub fn parse_silences(log: &str, total: f64) -> Vec<(f64, f64)> {
    let value = |line: &str, key: &str| -> Option<f64> {
        let rest = line.split(key).nth(1)?;
        rest.split_whitespace().next()?.parse().ok()
    };
    let mut out = Vec::new();
    let mut open: Option<f64> = None;
    for line in log.lines() {
        if let Some(s) = value(line, "silence_start:") {
            open = Some(s.max(0.0));
        } else if let Some(e) = value(line, "silence_end:")
            && let Some(s) = open.take()
        {
            out.push((s, e));
        }
    }
    if let Some(s) = open {
        out.push((s, total));
    }
    out
}

/// A pause stays up to `keep` seconds: what is left of each quiet stretch longer
/// than that, but the last moment before the next sound, is cut. Shorter quiet
/// stretches and cuts under 0.1 s are left alone. This is `silenceremove` for a
/// video, where the picture has to lose exactly what the sound loses.
pub fn pause_cuts(silences: &[(f64, f64)], keep: f64) -> Vec<(f64, f64)> {
    const LEAD: f64 = 0.05;
    silences.iter().map(|&(s, e)| (s + keep, e - LEAD)).filter(|(a, b)| b - a >= 0.1).collect()
}

fn num(x: f64) -> String {
    let s = format!("{x:.3}");
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

/// `aselect` dropping every `[start, end]` range, and a clock that closes the gaps.
/// `aselect` decides per frame, so the sound is first cut into frames of 64
/// samples (4 ms at 16 kHz, 1.5 ms at 44.1 kHz) to land a cut where it was asked.
pub fn cut_filter(cuts: &[(f64, f64)]) -> String {
    let between: Vec<String> = cuts.iter().map(|(a, b)| format!("between(t,{},{})", num(*a), num(*b))).collect();
    format!("asetnsamples=n=64:p=0,aselect='not({})',asetpts=N/SR/TB", between.join("+"))
}

/// The picture's side of the same cuts: whole frames dropped (`cuts` are on the
/// frame grid already, see `voice_words::on_frames`) and a clock that closes the gaps.
pub fn picture_cut_filter(cuts: &[(f64, f64)], fps: f64) -> String {
    let half = 0.5 / fps;
    let between: Vec<String> =
        cuts.iter().map(|(a, b)| format!("between(t,{},{})", num(a - half), num(b - half))).collect();
    format!("select='not({})',setpts=N/FRAME_RATE/TB", between.join("+"))
}

/// What loudnorm measured (the `input_*` fields of its JSON).
#[derive(Debug, Clone, PartialEq)]
pub struct Measured {
    pub input_i: f64,
    pub input_tp: f64,
    pub input_lra: f64,
    pub input_thresh: f64,
    pub output_i: Option<f64>,
    pub offset: f64,
}

/// The JSON loudnorm prints at the end of a run (its values are strings).
pub fn parse_loudnorm(stderr: &str) -> Option<Measured> {
    let start = stderr.rfind('{')?;
    let end = stderr[start..].find('}')? + start;
    let v: Value = serde_json::from_str(&stderr[start..=end]).ok()?;
    let f = |k: &str| {
        v.get(k)
            .and_then(|x| x.as_str().map(str::to_string).or_else(|| x.as_f64().map(|n| n.to_string())))
            .and_then(|s| s.parse::<f64>().ok())
    };
    Some(Measured {
        input_i: f("input_i")?,
        input_tp: f("input_tp")?,
        input_lra: f("input_lra")?,
        input_thresh: f("input_thresh")?,
        output_i: f("output_i"),
        offset: f("target_offset").unwrap_or(0.0),
    })
}

/// loudnorm measuring only (`measured` None), or applying a measurement linearly.
pub fn loudnorm(target: f64, measured: Option<&Measured>) -> String {
    let base = format!("loudnorm=I={}:TP={TRUE_PEAK}:LRA={LRA}", num(target));
    match measured {
        None => format!("{base}:print_format=json"),
        Some(m) => format!(
            "{base}:measured_I={}:measured_TP={}:measured_LRA={}:measured_thresh={}:offset={}:linear=true:print_format=json",
            num(m.input_i),
            num(m.input_tp),
            num(m.input_lra),
            num(m.input_thresh),
            num(m.offset)
        ),
    }
}

/// The `-af` graph: the plan's chain then `tail` (a loudnorm and the resample
/// loudnorm needs, since it works at a high rate internally).
pub fn graph(plan: &Plan, tail: &[String]) -> String {
    let mut parts = plan.chain();
    parts.extend(tail.iter().cloned());
    parts.join(",")
}

/// What `ffmpeg -i file` says about a recording.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Probe {
    pub seconds: Option<f64>,
    pub audio: bool,
    pub video: bool,
    /// The picture's frame rate, as the first picture stream states it.
    pub fps: Option<f64>,
}

pub fn parse_probe(stderr: &str) -> Probe {
    let mut p = Probe::default();
    for line in stderr.lines() {
        let line = line.trim();
        if let Some(rest) = line.strip_prefix("Duration:") {
            let clock = rest.trim().split(',').next().unwrap_or("");
            let parts: Vec<f64> = clock.split(':').filter_map(|x| x.parse().ok()).collect();
            if parts.len() == 3 {
                p.seconds = Some(parts[0] * 3600.0 + parts[1] * 60.0 + parts[2]);
            }
        } else if line.starts_with("Stream #") {
            if line.contains(": Audio:") {
                p.audio = true;
            } else if line.contains(": Video:") && !line.contains("attached pic") {
                if !p.video {
                    p.fps = line
                        .split(", ")
                        .find_map(|part| part.trim().strip_suffix(" fps"))
                        .and_then(|n| n.trim().parse().ok())
                        .filter(|f: &f64| *f > 0.0);
                }
                p.video = true;
            }
        }
    }
    p
}

/// The progress point (seconds) from one `-progress` line.
pub fn progress_seconds(line: &str) -> Option<f64> {
    let us = line.strip_prefix("out_time_us=").or_else(|| line.strip_prefix("out_time_ms="))?;
    us.trim().parse::<f64>().ok().filter(|v| *v >= 0.0).map(|v| v / 1e6)
}

/// A clock: `1:10`, or `1:02:10` from an hour.
pub fn clock(secs: f64) -> String {
    let s = secs.max(0.0).round() as u64;
    if s >= 3600 {
        format!("{}:{:02}:{:02}", s / 3600, s % 3600 / 60, s % 60)
    } else {
        format!("{}:{:02}", s / 60, s % 60)
    }
}

/// The needed filters a build does not list in `ffmpeg -filters`.
pub fn missing_filters(listing: &str, needed: &[&'static str]) -> Vec<&'static str> {
    let has = |name: &str| listing.lines().any(|l| l.split_whitespace().nth(1) == Some(name));
    needed.iter().copied().filter(|n| !has(n)).collect()
}

fn step_name(filter: &str) -> &'static str {
    match filter {
        "afftdn" => "noise reduction",
        "silenceremove" => "pause shortening",
        "loudnorm" | "aresample" => "loudness",
        "highpass" => "high-pass",
        "silencedetect" => "pause finding",
        _ => "cutting",
    }
}

/// The audio encoder for the asked file type, as the build allows: LAME for
/// MP3, AudioToolbox or ffmpeg AAC for M4A, PCM for WAV. A type the build
/// cannot write falls back (M4A to MP3 to WAV). Returns the args and the type.
pub fn audio_codec(asked: &str, encoders: &str) -> (Vec<&'static str>, &'static str) {
    let has = |name: &str| encoders.lines().any(|l| l.split_whitespace().nth(1) == Some(name));
    let m4a = if has("aac_at") {
        Some(vec!["-c:a", "aac_at", "-b:a", "160k", "-movflags", "+faststart"])
    } else if has("aac") {
        Some(vec!["-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart"])
    } else {
        None
    };
    let mp3 = has("libmp3lame").then(|| vec!["-c:a", "libmp3lame", "-b:a", "160k"]);
    match (asked, m4a, mp3) {
        ("m4a", Some(args), _) => (args, "m4a"),
        ("m4a" | "mp3", _, Some(args)) => (args, "mp3"),
        _ => (vec!["-c:a", "pcm_s16le"], "wav"),
    }
}

/// The H.264 encoder for a picture that has to be re-encoded, with its settings:
/// hardware first, then x264, then OpenH264 (`voice_packs::pick_h264`).
pub fn picture_encoder(encoders: &str) -> Result<(Vec<String>, &'static str), String> {
    let enc = crate::voice_packs::pick_h264(encoders).ok_or(
        "Cutting a video re-encodes its picture and this ffmpeg has no H.264 encoder. Pick a fuller ffmpeg in Settings > Voice downloads.",
    )?;
    let mut a: Vec<String> = vec!["-c:v".into(), enc.into()];
    let rest: &[&str] = match enc {
        "libx264" => &["-crf", "20", "-preset", "medium"],
        _ => &["-b:v", "8M"],
    };
    a.extend(rest.iter().map(|s| s.to_string()));
    a.extend(["-pix_fmt", "yuv420p"].map(String::from));
    Ok((a, enc))
}

/// The container and AAC args for a video: the input's own for MP4 and MOV,
/// Matroska for the rest (it holds any copied picture).
pub fn video_container(input: &Path, encoders: &str) -> Option<(&'static str, Vec<&'static str>)> {
    let has = |name: &str| encoders.lines().any(|l| l.split_whitespace().nth(1) == Some(name));
    let aac = if has("aac_at") {
        "aac_at"
    } else if has("aac") {
        "aac"
    } else {
        return None;
    };
    let ext = input.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let container = match ext.as_str() {
        "mp4" | "m4v" => "mp4",
        "mov" => "mov",
        _ => "mkv",
    };
    let mut args = vec!["-c:a", aac, "-b:a", "160k"];
    if container != "mkv" {
        args.extend(["-movflags", "+faststart"]);
    }
    Some((container, args))
}

fn p(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

const QUIET: [&str; 7] = ["-hide_banner", "-nostdin", "-nostats", "-y", "-progress", "pipe:1", "-i"];

/// A measuring pass: the plan's chain then loudnorm, audio only, to nowhere.
pub fn measure_args(input: &Path, graph: &str) -> Vec<String> {
    let mut a: Vec<String> = QUIET.map(String::from).to_vec();
    a.push(p(input));
    a.extend(["-vn", "-sn", "-map", "0:a:0", "-af"].map(String::from));
    a.push(graph.to_string());
    a.extend(["-f", "null", "-"].map(String::from));
    a
}

/// The writing pass. A video copies its picture (`video` is true) and keeps
/// only the first sound track; `codec` holds the encoder args.
pub fn apply_args(input: &Path, out: &Path, graph: &str, video: bool, codec: &[&str]) -> Vec<String> {
    let mut a: Vec<String> = QUIET.map(String::from).to_vec();
    a.push(p(input));
    if video {
        a.extend(["-map", "0:v:0", "-c:v", "copy", "-map", "0:a:0"].map(String::from));
    } else {
        a.extend(["-vn", "-map", "0:a:0", "-map_metadata", "-1"].map(String::from));
    }
    if !graph.is_empty() {
        a.extend(["-af".to_string(), graph.to_string()]);
    }
    a.extend(codec.iter().map(|s| s.to_string()));
    a.push(p(out));
    a
}

/// The writing pass for a video that loses parts: the picture is cut and
/// re-encoded (`picture` holds the encoder args), the sound goes through `graph`.
pub fn apply_cut_video_args(
    input: &Path,
    out: &Path,
    graph: &str,
    picture_cuts: &str,
    picture: &[String],
    codec: &[&str],
) -> Vec<String> {
    let mut a: Vec<String> = QUIET.map(String::from).to_vec();
    a.push(p(input));
    a.extend(["-filter_complex".to_string(), format!("[0:v:0]{picture_cuts}[v];[0:a:0]{graph}[a]")]);
    a.extend(["-map", "[v]", "-map", "[a]", "-map_metadata", "-1"].map(String::from));
    a.extend(picture.iter().cloned());
    a.extend(codec.iter().map(|s| s.to_string()));
    a.push(p(out));
    a
}

fn command(bin: &Path) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(bin);
    cmd.kill_on_drop(true).stdin(Stdio::null());
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Run ffmpeg with `-progress pipe:1`, telling `on_secs` how far it is.
/// Dropping the future kills it. Returns its stderr (where loudnorm's JSON is).
pub(crate) async fn run_ffmpeg(
    bin: &Path,
    args: &[String],
    on_secs: &(dyn Fn(f64) + Send + Sync),
) -> Result<String, String> {
    let mut cmd = command(bin);
    cmd.args(args).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("ffmpeg could not start: {e}"))?;
    let mut err = child.stderr.take().ok_or("ffmpeg has no output")?;
    let stderr = tokio::spawn(async move {
        let mut buf = Vec::new();
        let _ = err.read_to_end(&mut buf).await;
        String::from_utf8_lossy(&buf).into_owned()
    });
    let out = child.stdout.take().ok_or("ffmpeg has no output")?;
    let mut lines = BufReader::new(out).lines();
    let mut last = -1.0f64;
    while let Ok(Some(line)) = lines.next_line().await {
        if let Some(s) = progress_seconds(&line)
            && (s - last).abs() >= 1.0
        {
            last = s;
            on_secs(s);
        }
    }
    let status = child.wait().await.map_err(|e| e.to_string())?;
    let stderr = stderr.await.unwrap_or_default();
    if status.success() {
        Ok(stderr)
    } else {
        let line = stderr.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("no reason given");
        Err(format!("ffmpeg stopped: {}", line.trim()))
    }
}

/// ffmpeg's text for `args` (a probe: `-i file` alone ends with a non-zero
/// status and is not an error).
pub(crate) async fn text_of(bin: &Path, args: &[&str]) -> Result<String, String> {
    let o = command(bin).args(args).output().await.map_err(|e| format!("ffmpeg could not start: {e}"))?;
    Ok(format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr)))
}

/// One finished edit.
pub struct Edited {
    pub bytes: Vec<u8>,
    pub format: &'static str,
    pub video: bool,
    pub before_secs: f64,
    pub after_secs: f64,
    pub before_lufs: Option<f64>,
    pub after_lufs: Option<f64>,
    pub target: Option<f64>,
    pub asked_format: String,
    /// How many ums and uhs were cut, when they were looked for.
    pub fillers: Option<usize>,
    /// The picture's encoder when it had to be re-encoded.
    pub encoder: Option<&'static str>,
}

/// Run the plan on `input`: probe, measure loudness, then write.
pub async fn edit(
    ffmpeg: &Ffmpeg,
    input: &Path,
    plan: &Plan,
    on_label: &(dyn Fn(String) + Send + Sync),
) -> Result<Edited, String> {
    let bin = &ffmpeg.bin;
    let name = input.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let probe = parse_probe(&text_of(bin, &["-hide_banner", "-i", &p(input)]).await?);
    if !probe.audio {
        return Err(format!("{name} has no sound to clean up."));
    }
    let total = probe.seconds.ok_or_else(|| format!("{name} is not a recording ffmpeg can read."))?;
    if total > MAX_SECONDS {
        return Err(format!(
            "{name} is {} long. Edit takes recordings up to {} hours; trim it first.",
            clock(total),
            MAX_SECONDS / 3600.0
        ));
    }
    let filters = text_of(bin, &["-hide_banner", "-filters"]).await?;
    // `silenceremove` shortens the sound only, which would leave a video's picture behind:
    // for a video the long pauses are found first and cut from picture and sound together.
    let paused;
    let plan = match plan.max_pause {
        Some(keep) if probe.video => {
            if let Some(m) = missing_filters(&filters, &["silencedetect"]).first() {
                return Err(format!(
                    "This ffmpeg has no {} filter ({m}). Pick a fuller ffmpeg in Settings > Voice downloads.",
                    step_name(m)
                ));
            }
            let mut watch = plan.tone_chain();
            // `silenceremove` judges a 20 ms RMS at -45 dB; `silencedetect` judges single samples,
            // and noise peaks about 10 dB over its RMS, so the same room tone needs -36 dB here.
            watch.push(format!("silencedetect=noise=-36dB:d={keep}"));
            let looking = |s: f64| on_label(format!("Finding long pauses {} of {}…", clock(s), clock(total)));
            let log = run_ffmpeg(bin, &measure_args(input, &watch.join(",")), &looking).await?;
            let pauses = pause_cuts(&parse_silences(&log, total), keep);
            let cuts = crate::voice_words::merge(plan.cuts.iter().copied().chain(pauses).collect(), 0.0);
            paused = Plan { max_pause: None, cuts, ..plan.clone() };
            &paused
        }
        _ => plan,
    };
    // A video loses the same frames as its sound loses time: cut edges go onto the frame grid.
    let framed;
    let mut picture_fps = None;
    let plan = if probe.video && !plan.cuts.is_empty() {
        let fps = probe.fps.ok_or("Cutting parts out of a video needs its frame rate, which ffmpeg did not report.")?;
        picture_fps = Some(fps);
        framed = Plan { cuts: crate::voice_words::on_frames(&plan.cuts, fps), ..plan.clone() };
        &framed
    } else {
        plan
    };
    if let Some(m) = missing_filters(&filters, &plan.required_filters()).first() {
        return Err(format!(
            "This ffmpeg has no {} filter ({m}). Pick a fuller ffmpeg in Settings > Voice downloads.",
            step_name(m)
        ));
    }
    let encoders = text_of(bin, &["-hide_banner", "-encoders"]).await?;
    let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    let (codec, format): (Vec<&str>, &'static str) = if probe.video {
        let (container, args) = video_container(input, &encoders).ok_or(
            "This ffmpeg cannot write AAC sound for a video. Pick a fuller ffmpeg in Settings > Voice downloads.",
        )?;
        (args, container)
    } else {
        audio_codec(&plan.format, &encoders)
    };
    let out = dir.path().join(format!("edited.{format}"));
    let mut encoder = None;
    let mut picture: Vec<String> = Vec::new();
    if picture_fps.is_some() {
        let (args, name) = picture_encoder(&encoders)?;
        picture = args;
        encoder = Some(name);
    }

    let mut tail: Vec<String> = Vec::new();
    let (mut before, mut after) = (None, None);
    if let Some(target) = plan.loudness {
        let measuring = |s: f64| on_label(format!("Measuring {} of {}…", clock(s), clock(total)));
        // Pass 1: how loud the cleaned sound is, which the apply pass corrects linearly.
        let stderr = run_ffmpeg(bin, &measure_args(input, &graph(plan, &[loudnorm(target, None)])), &measuring).await?;
        let m = parse_loudnorm(&stderr).ok_or("ffmpeg did not report a loudness for that recording.")?;
        if !m.input_i.is_finite() {
            return Err("That recording is silent, so there is no loudness to even out.".into());
        }
        before = Some(m.input_i);
        // The loudness of the original, when noise and pauses change what was measured.
        if !plan.chain().is_empty() {
            let bare = Plan { denoise: None, max_pause: None, high_pass: false, cuts: Vec::new(), ..plan.clone() };
            if let Ok(s) =
                run_ffmpeg(bin, &measure_args(input, &graph(&bare, &[loudnorm(target, None)])), &|_| {}).await
                && let Some(o) = parse_loudnorm(&s)
                && o.input_i.is_finite()
            {
                before = Some(o.input_i);
            }
        }
        tail.push(loudnorm(target, Some(&m)));
        // loudnorm works at a high rate internally; bring it back down.
        tail.push(format!("aresample={}", if probe.video { 48000 } else { 44100 }));
    }
    let g = graph(plan, &tail);
    let cleaning = |s: f64| {
        on_label(format!(
            "{} {} of {}…",
            if encoder.is_some() { "Cutting and re-encoding" } else { "Cleaning up" },
            clock(s),
            clock(total)
        ))
    };
    let args = match picture_fps {
        Some(fps) => apply_cut_video_args(input, &out, &g, &picture_cut_filter(&plan.cuts, fps), &picture, &codec),
        None => apply_args(input, &out, &g, probe.video, &codec),
    };
    let stderr = run_ffmpeg(bin, &args, &cleaning).await?;
    if plan.loudness.is_some() {
        after = parse_loudnorm(&stderr).and_then(|m| m.output_i).filter(|v| v.is_finite());
    }
    let size = std::fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
    if size == 0 {
        return Err("ffmpeg wrote no file.".into());
    }
    if size > MAX_OUTPUT_BYTES {
        return Err(format!(
            "The edited file is {} MB, more than a chat keeps ({} MB). Edit a shorter part.",
            size / 1_000_000,
            MAX_OUTPUT_BYTES / 1_000_000
        ));
    }
    let after_secs = parse_probe(&text_of(bin, &["-hide_banner", "-i", &p(&out)]).await?).seconds.unwrap_or(total);
    let bytes = std::fs::read(&out).map_err(|e| e.to_string())?;
    Ok(Edited {
        bytes,
        format,
        video: probe.video,
        before_secs: total,
        after_secs,
        before_lufs: before,
        after_lufs: after,
        target: plan.loudness,
        asked_format: plan.format.clone(),
        fillers: None,
        encoder,
    })
}

fn mime_of(format: &str, video: bool) -> &'static str {
    match (format, video) {
        ("mp3", _) => "audio/mpeg",
        ("wav", _) => "audio/wav",
        ("mkv", _) => "video/x-matroska",
        ("mov", _) => "video/quicktime",
        (_, true) => "video/mp4",
        _ => "audio/mp4",
    }
}

fn round1(x: f64) -> f64 {
    (x * 10.0).round() / 10.0
}

/// The assistant message for a finished edit.
pub fn edited_reply(source: &str, plan: &Plan, e: &Edited, ms: u64, now: u64) -> Value {
    let mime = mime_of(e.format, e.video);
    let src = format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(&e.bytes));
    let stem =
        Path::new(source).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "recording".into());
    json!({
        "id": format!("msg_{}", crate::voice_turns::base36(now + 1)),
        "role": "assistant",
        "content": "",
        "audio": [{ "src": src, "mime": mime, "name": format!("{stem} (edited).{}", e.format) }],
        "edited": {
            "task": "edit",
            "source": source,
            "steps": plan.steps(),
            "noise": plan.denoise.map(Strength::word),
            "maxPause": plan.max_pause,
            "format": e.format,
            "askedFormat": e.asked_format,
            "video": e.video,
            "fillers": e.fillers,
            "encoder": e.encoder,
            "beforeSeconds": round1(e.before_secs),
            "afterSeconds": round1(e.after_secs),
            "beforeLufs": e.before_lufs.map(round1),
            "afterLufs": e.after_lufs.map(round1),
            "targetLufs": e.target,
            "ms": ms,
        },
        "createdAt": now,
    })
}

fn failure(stopped: bool, message: &str, now: u64) -> Value {
    let content = if stopped {
        "Stopped before the edit finished.".to_string()
    } else {
        format!("The recording could not be edited: {message}")
    };
    let mut m = json!({
        "id": format!("msg_{}", crate::voice_turns::base36(now + 1)),
        "role": "assistant",
        "content": content,
        "createdAt": now,
    });
    if !stopped {
        m["error"] = json!(true);
    }
    m
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    match channel {
        "chat:editRecording" => {
            if args.len() != 1 {
                return Err("Invalid edit request: expected one request object".into());
            }
            edit_turn(ctx, &args[0]).await
        }
        _ => Err(format!("unknown channel {channel}")),
    }
}

/// Cut ranges from a request: sorted, overlaps merged, each a `[start, end]`.
pub fn cuts_of(v: Option<&Value>) -> Result<Vec<(f64, f64)>, String> {
    let Some(list) = v.and_then(Value::as_array) else { return Ok(Vec::new()) };
    let mut out: Vec<(f64, f64)> = Vec::new();
    for item in list {
        let pair = item.as_array().filter(|a| a.len() == 2).and_then(|a| Some((a[0].as_f64()?, a[1].as_f64()?)));
        let (a, b) = pair.ok_or("Each cut is a [start, end] pair of seconds.")?;
        if !(a >= 0.0 && b > a) {
            return Err("A cut must end after it starts.".into());
        }
        out.push((a, b));
    }
    out.sort_by(|x, y| x.0.total_cmp(&y.0));
    let mut merged: Vec<(f64, f64)> = Vec::new();
    for c in out {
        match merged.last_mut() {
            Some(last) if c.0 <= last.1 => last.1 = last.1.max(c.1),
            _ => merged.push(c),
        }
    }
    Ok(merged)
}

/// The cuts for every "um" and "uh" in `file`, and how many there are:
/// transcribe it with word times, then cut each filler that was heard.
async fn find_fillers(
    kit: &crate::voice_transcribe::Kit,
    ffmpeg: &Ffmpeg,
    file: &Path,
    on_label: &(dyn Fn(String) + Send + Sync),
) -> Result<(Vec<(f64, f64)>, usize), String> {
    use crate::voice_transcribe as vt;
    let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    on_label("Reading the recording\u{2026}".into());
    let (wav, duration) = vt::decode(file, dir.path(), Some(ffmpeg)).await?;
    let opts =
        vt::Options { language: None, speakers: false, speaker_count: None, timestamps: false, files: vt::Files::Both };
    let t = match vt::transcribe_wav(kit, &wav, duration, &opts, on_label).await {
        Ok(t) => t,
        Err(e) if e.starts_with("No speech") => return Ok((Vec::new(), 0)),
        Err(e) => return Err(e),
    };
    let pcm = tokio::task::spawn_blocking(move || {
        std::fs::read(wav).map_err(|e| e.to_string()).and_then(|b| crate::voice_turns::read_wav(&b))
    })
    .await
    .ok()
    .and_then(Result::ok);
    Ok(crate::voice_words::filler_cuts_counted(&t.words, pcm.as_ref()))
}

/// `chat:editRecording({ sessionId, path, prompt?, params, cuts? })`.
pub async fn edit_turn(ctx: &Ctx, opts: &Value) -> Result<Value, String> {
    let session_id = opts.get("sessionId").and_then(Value::as_str).unwrap_or_default().to_string();
    let path = opts.get("path").and_then(Value::as_str).unwrap_or_default().trim().to_string();
    if path.is_empty() {
        return Err("Attach a recording (audio or video) to edit.".into());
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
        return Err("Choose a voice chat before editing a recording.".into());
    }
    if crate::worktrees::execution_mode(&session) == "sandbox" {
        return Err("Editing is unsupported in sandbox sessions. No host fallback.".into());
    }
    // Only a file attached to this chat is read: the engine is reachable from other apps.
    let attached = session
        .get("attachedPaths")
        .and_then(Value::as_array)
        .is_some_and(|l| l.iter().any(|x| x.as_str() == Some(path.as_str())));
    if !attached {
        return Err("Attach the recording to this chat first.".into());
    }
    let file = PathBuf::from(&path);
    let meta = std::fs::metadata(&file).map_err(|_| format!("{path} is not there any more. Attach it again."))?;
    if !meta.is_file() {
        return Err("Attach a recording file, not a folder.".into());
    }
    if meta.len() > MAX_INPUT_BYTES {
        return Err(format!(
            "That file is {} MB. Edit takes recordings up to {} MB.",
            meta.len() / 1_000_000,
            MAX_INPUT_BYTES / 1_000_000
        ));
    }
    let Some(ffmpeg) = ctx.voice_packs.ffmpeg() else {
        return Err("Edit needs ffmpeg and this computer has none. Get it in Settings > Voice downloads.".into());
    };
    let params = opts.get("params").cloned().unwrap_or(json!({}));
    let plan = Plan::from_params(&params, cuts_of(opts.get("cuts"))?);
    if plan.is_empty() {
        return Err("Turn on at least one step to edit with.".into());
    }
    let kit = if plan.fillers { crate::voice_transcribe::kit(&ctx.voice_packs) } else { None };
    if plan.fillers && kit.is_none() {
        return Err("Removing ums and uhs needs Transcribe\u{2019}s speech models. Get them in this chat\u{2019}s Configurations or in Settings \u{203A} Voice downloads, or turn that step off.".into());
    }
    let Some((cancel, _running)) = ctx.image_turns.claim(&session_id) else {
        fail("This chat is already making something.");
        return Ok(Value::Null);
    };
    let name = file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "recording".into());
    let typed = opts.get("prompt").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
    let content = match typed {
        Some(t) => format!("{t}\n\n{name}"),
        None => format!("Edit {name}"),
    };
    let now = nekko_js::now_ms();
    let user = json!({
        "id": format!("msg_{}", crate::voice_turns::base36(now)),
        "role": "user",
        "content": content,
        "createdAt": now,
    });
    if let Some(Value::Array(list)) = session.get_mut("messages") {
        list.push(user);
    } else if let Some(obj) = session.as_object_mut() {
        obj.insert("messages".into(), json!([user]));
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
    let on_label = |label: String| {
        say(json!({ "type": "image_status", "sessionId": session_id, "stage": "generating", "label": label }));
    };
    on_label("Looking at the recording…".into());
    let started = std::time::Instant::now();
    let work = async {
        let mut plan = plan.clone();
        let mut found = None;
        if let Some(kit) = &kit {
            let (cuts, n) = find_fillers(kit, &ffmpeg, &file, &on_label).await?;
            found = Some(n);
            plan.cuts = crate::voice_words::merge(plan.cuts.iter().copied().chain(cuts).collect(), 0.0);
            if !plan.has_work() {
                return Err(format!("No ums or uhs were found in {name}, and no other step is on."));
            }
        }
        let mut e = edit(&ffmpeg, &file, &plan, &on_label).await?;
        e.fillers = found;
        Ok::<_, String>((plan, e))
    };
    let done = tokio::select! {
        r = work => Some(r),
        _ = cancel.cancelled() => None,
    };
    let stopped = done.is_none() || cancel.is_cancelled();
    let (reply, ending) = match done {
        Some(Ok((plan, e))) if !stopped => {
            let reply = edited_reply(&name, &plan, &e, started.elapsed().as_millis() as u64, nekko_js::now_ms());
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
        eprintln!("nekkod: could not save an edit: {e}");
    }
    say(ending);
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan(params: Value) -> Plan {
        Plan::from_params(&params, Vec::new())
    }

    #[test]
    fn defaults_run_every_step_the_panel_shows() {
        let p = plan(json!({}));
        assert_eq!(p.steps(), ["denoise", "pauses", "loudness"]);
        assert_eq!(
            p.chain(),
            [
                "afftdn=nr=14:nf=-40:tn=1",
                "silenceremove=stop_periods=-1:stop_duration=1:stop_threshold=-45dB:stop_silence=0"
            ]
        );
        assert_eq!(p.loudness, Some(-16.0));
    }

    #[test]
    fn each_setting_changes_its_own_filter() {
        let p = plan(json!({ "noiseStrength": "strong", "maxPause": 0.5, "highPass": true, "loudness": "video" }));
        assert_eq!(
            p.chain(),
            [
                "highpass=f=80",
                "afftdn=nr=22:nf=-40:tn=1",
                "silenceremove=stop_periods=-1:stop_duration=0.5:stop_threshold=-45dB:stop_silence=0"
            ]
        );
        assert_eq!(p.loudness, Some(-14.0));
        let light = plan(json!({ "noiseStrength": "light", "shortenPauses": false, "loudness": "none" }));
        assert_eq!(light.chain(), ["afftdn=nr=8:nf=-40:tn=1"]);
        assert_eq!(light.loudness, None);
        assert_eq!(light.steps(), ["denoise"]);
        let clamped = plan(json!({ "maxPause": 99 }));
        assert_eq!(clamped.max_pause, Some(5.0));
    }

    #[test]
    fn nothing_on_is_an_empty_plan() {
        let p = plan(json!({ "denoise": false, "shortenPauses": false, "loudness": "none" }));
        assert!(p.is_empty());
        assert!(p.required_filters().is_empty());
    }

    #[test]
    fn the_graph_ends_with_the_loudness_tail() {
        let p = plan(json!({ "shortenPauses": false }));
        let m = Measured {
            input_i: -27.3,
            input_tp: -9.1,
            input_lra: 5.2,
            input_thresh: -37.8,
            output_i: None,
            offset: 0.4,
        };
        assert_eq!(
            graph(&p, &[loudnorm(-16.0, None)]),
            "afftdn=nr=14:nf=-40:tn=1,loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json"
        );
        assert_eq!(
            loudnorm(-16.0, Some(&m)),
            "loudnorm=I=-16:TP=-1.5:LRA=11:measured_I=-27.3:measured_TP=-9.1:measured_LRA=5.2:measured_thresh=-37.8:offset=0.4:linear=true:print_format=json"
        );
        let only = plan(json!({ "denoise": false, "shortenPauses": false }));
        assert_eq!(graph(&only, &[]), "");
    }

    #[test]
    fn cuts_are_an_aselect_that_closes_the_gaps() {
        assert_eq!(
            cut_filter(&[(1.0, 2.5), (10.0, 10.25)]),
            "asetnsamples=n=64:p=0,aselect='not(between(t,1,2.5)+between(t,10,10.25))',asetpts=N/SR/TB"
        );
        let p = Plan::from_params(
            &json!({ "denoise": false, "shortenPauses": false, "loudness": "none" }),
            vec![(0.0, 120.0)],
        );
        assert_eq!(p.chain(), ["asetnsamples=n=64:p=0,aselect='not(between(t,0,120))',asetpts=N/SR/TB"]);
        assert_eq!(p.required_filters(), ["aselect", "asetpts", "asetnsamples"]);
    }

    #[test]
    fn cut_requests_are_sorted_merged_and_checked() {
        let c = cuts_of(Some(&json!([[5, 6], [1, 2], [1.5, 3]]))).unwrap();
        assert_eq!(c, [(1.0, 3.0), (5.0, 6.0)]);
        assert!(cuts_of(Some(&json!([[3, 2]]))).is_err());
        assert!(cuts_of(Some(&json!([[1]]))).is_err());
        assert_eq!(cuts_of(None).unwrap(), Vec::new());
    }

    #[test]
    fn loudnorm_json_is_read_from_the_end_of_stderr() {
        let err = "[Parsed_loudnorm_0 @ 0x1] \n{\n\t\"input_i\" : \"-27.61\",\n\t\"input_tp\" : \"-4.47\",\n\t\"input_lra\" : \"18.06\",\n\t\"input_thresh\" : \"-39.20\",\n\t\"output_i\" : \"-16.58\",\n\t\"output_tp\" : \"-1.50\",\n\t\"output_lra\" : \"7.20\",\n\t\"output_thresh\" : \"-26.84\",\n\t\"normalization_type\" : \"dynamic\",\n\t\"target_offset\" : \"0.58\"\n}\n";
        let m = parse_loudnorm(err).unwrap();
        assert_eq!((m.input_i, m.input_tp, m.input_lra, m.input_thresh), (-27.61, -4.47, 18.06, -39.20));
        assert_eq!(m.output_i, Some(-16.58));
        assert_eq!(m.offset, 0.58);
        assert!(parse_loudnorm("no json here").is_none());
        let silent = "{ \"input_i\" : \"-inf\", \"input_tp\" : \"-inf\", \"input_lra\" : \"0.00\", \"input_thresh\" : \"-70.00\", \"target_offset\" : \"inf\" }";
        assert!(!parse_loudnorm(silent).unwrap().input_i.is_finite());
    }

    #[test]
    fn probe_reads_length_and_streams() {
        let err = "Input #0, mov,mp4, from 'a.mp4':\n  Duration: 00:41:12.34, start: 0.000000, bitrate: 2000 kb/s\n  Stream #0:0[0x1](und): Video: h264, yuv420p, 1920x1080\n  Stream #0:1[0x2](und): Audio: aac, 48000 Hz, stereo\nAt least one output file must be specified\n";
        let p = parse_probe(err);
        assert_eq!(p, Probe { seconds: Some(2472.34), audio: true, video: true, fps: None });
        let fps = "  Stream #0:0[0x1](und): Video: h264 (High), yuv420p(tv), 1280x720, 3000 kb/s, 29.97 fps, 29.97 tbr, 30k tbn\n";
        assert_eq!(parse_probe(fps).fps, Some(29.97));
        let art = "  Duration: 00:03:00.00, start: 0\n  Stream #0:0: Audio: mp3, 44100 Hz\n  Stream #0:1: Video: mjpeg, 600x600 (attached pic)\n";
        assert_eq!(parse_probe(art), Probe { seconds: Some(180.0), audio: true, video: false, fps: None });
        assert_eq!(parse_probe("garbage"), Probe::default());
    }

    #[test]
    fn progress_and_clocks() {
        assert_eq!(progress_seconds("out_time_us=70000000"), Some(70.0));
        assert_eq!(progress_seconds("out_time_ms=1500000"), Some(1.5));
        assert_eq!(progress_seconds("out_time_us=N/A"), None);
        assert_eq!(progress_seconds("frame=3"), None);
        assert_eq!(format!("Cleaning up {} of {}…", clock(70.0), clock(240.0)), "Cleaning up 1:10 of 4:00…");
        assert_eq!(clock(3725.0), "1:02:05");
    }

    #[test]
    fn a_build_missing_a_filter_is_named() {
        let listing = " T.. afftdn            A->A       Denoise audio samples using FFT.\n T.. loudnorm          A->A       EBU R128 loudness normalization\n";
        assert_eq!(missing_filters(listing, &["afftdn", "silenceremove", "loudnorm"]), ["silenceremove"]);
        assert!(missing_filters(listing, &["afftdn"]).is_empty());
    }

    #[test]
    fn the_encoder_follows_the_build_and_falls_back() {
        let mac = " A....D aac                  AAC\n A....D aac_at               aac (AudioToolbox)\n A....D libmp3lame           MP3 (LAME)\n";
        assert_eq!(audio_codec("mp3", mac), (vec!["-c:a", "libmp3lame", "-b:a", "160k"], "mp3"));
        assert_eq!(audio_codec("m4a", mac).1, "m4a");
        assert_eq!(audio_codec("m4a", mac).0[1], "aac_at");
        let plain = " A....D aac                  AAC\n";
        assert_eq!(audio_codec("mp3", plain), (vec!["-c:a", "pcm_s16le"], "wav"));
        assert_eq!(audio_codec("wav", mac).1, "wav");
        assert_eq!(audio_codec("m4a", " A....D libmp3lame  MP3\n").1, "mp3");
        assert_eq!(video_container(Path::new("/a/b.MOV"), mac).unwrap().0, "mov");
        assert_eq!(video_container(Path::new("/a/b.webm"), mac).unwrap().0, "mkv");
        assert!(video_container(Path::new("/a/b.mp4"), " A....D libmp3lame  MP3\n").is_none());
    }

    #[test]
    fn a_video_keeps_its_picture_and_an_audio_file_drops_art() {
        let video = apply_args(Path::new("/in.mp4"), Path::new("/out.mp4"), "afftdn=nr=14", true, &["-c:a", "aac"]);
        let s = video.join(" ");
        assert!(s.contains("-map 0:v:0 -c:v copy -map 0:a:0"), "{s}");
        assert!(s.contains("-af afftdn=nr=14 -c:a aac /out.mp4"), "{s}");
        assert!(s.contains("-progress pipe:1"));
        let audio =
            apply_args(Path::new("/in.wav"), Path::new("/out.mp3"), "", false, &["-c:a", "libmp3lame"]).join(" ");
        assert!(audio.contains("-vn -map 0:a:0") && !audio.contains("-af") && !audio.contains("copy"), "{audio}");
        let m = measure_args(Path::new("/in.wav"), "loudnorm=I=-16").join(" ");
        assert!(m.ends_with("-af loudnorm=I=-16 -f null -"), "{m}");
    }

    #[test]
    fn the_reply_is_the_file_and_the_before_and_after() {
        let e = Edited {
            bytes: b"ID3".to_vec(),
            format: "mp3",
            video: false,
            before_secs: 2472.34,
            after_secs: 2260.04,
            before_lufs: Some(-27.61),
            after_lufs: Some(-16.04),
            target: Some(-16.0),
            asked_format: "mp3".into(),
            fillers: Some(7),
            encoder: None,
        };
        let r = edited_reply("episode-12-raw.wav", &plan(json!({})), &e, 900, 1000);
        assert!(r["audio"][0]["src"].as_str().unwrap().starts_with("data:audio/mpeg;base64,"));
        assert_eq!(r["audio"][0]["name"], "episode-12-raw (edited).mp3");
        assert_eq!(r["edited"]["steps"], json!(["denoise", "pauses", "loudness"]));
        assert_eq!(r["edited"]["fillers"], 7);
        assert_eq!(r["edited"]["beforeSeconds"], 2472.3);
        assert_eq!(r["edited"]["afterLufs"], -16.0);
        assert_eq!(r["edited"]["noise"], "medium");
    }

    #[test]
    fn removing_ums_is_a_step_that_finds_its_cuts_before_the_edit() {
        let p = Plan::from_params(
            &json!({ "removeFillers": true, "denoise": false, "shortenPauses": false, "loudness": "none" }),
            vec![],
        );
        assert!(p.fillers && !p.is_empty() && !p.has_work(), "nothing to run until fillers are found");
        let found = Plan { cuts: vec![(1.0, 1.3)], ..p.clone() };
        assert!(found.has_work());
        assert_eq!(found.steps(), ["fillers"]);
        assert_eq!(found.required_filters(), ["aselect", "asetpts", "asetnsamples"]);
        // Off unless asked: older requests do not start transcribing.
        assert!(!plan(json!({})).fillers);
        assert!(plan(json!({ "removeFillers": true })).fillers);
    }

    #[test]
    fn a_video_loses_whole_frames_where_its_sound_loses_time() {
        assert_eq!(
            picture_cut_filter(&[(1.0, 1.48), (3.0, 3.2)], 25.0),
            "select='not(between(t,0.98,1.46)+between(t,2.98,3.18))',setpts=N/FRAME_RATE/TB"
        );
        let enc =
            " V..... libx264              libx264 H.264\n V....D h264_videotoolbox    VideoToolbox H.264 Encoder\n";
        let (args, name) = picture_encoder(enc).unwrap();
        assert_eq!(name, "h264_videotoolbox");
        assert!(args.contains(&"-b:v".to_string()) && args.contains(&"yuv420p".to_string()));
        assert!(picture_encoder(" A..... aac  AAC\n").is_err());
        let a = apply_cut_video_args(
            Path::new("/i.mp4"),
            Path::new("/o.mp4"),
            "asetnsamples=n=64:p=0",
            "select=1",
            &args,
            &["-c:a", "aac"],
        );
        let fc = a.iter().position(|x| x == "-filter_complex").unwrap();
        assert_eq!(a[fc + 1], "[0:v:0]select=1[v];[0:a:0]asetnsamples=n=64:p=0[a]");
        assert!(a.windows(2).any(|w| w == ["-map", "[v]"]) && a.last().unwrap() == "/o.mp4");
    }

    #[test]
    fn long_pauses_become_cuts_that_keep_the_chosen_length() {
        let log = "[silencedetect @ 0x1] silence_start: 3.01\n[silencedetect @ 0x1] silence_end: 7.02 | silence_duration: 4.01\n[silencedetect @ 0x1] silence_start: 8\n[silencedetect @ 0x1] silence_end: 8.6 | silence_duration: 0.6\nsilence_start: 9.5\n";
        let s = parse_silences(log, 10.0);
        assert_eq!(s, vec![(3.01, 7.02), (8.0, 8.6), (9.5, 10.0)]);
        let c = pause_cuts(&s, 1.0);
        assert_eq!(c.len(), 1, "a pause not longer than the chosen length stays: {c:?}");
        assert!((c[0].0 - 4.01).abs() < 1e-9 && (c[0].1 - 6.97).abs() < 1e-9);
        assert!(pause_cuts(&[(0.0, 1.08)], 1.0).is_empty(), "under 0.1 s is not worth a cut");
        let p = Plan::from_params(&json!({ "denoise": true, "highPass": true }), vec![]);
        assert_eq!(p.tone_chain(), ["highpass=f=80", "afftdn=nr=14:nf=-40:tn=1"]);
    }
}
