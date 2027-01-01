//! The Voice over task of Voice chats: `chat:voiceOver` puts a spoken script on
//! an attached video (or recording) and hands it back with its picture
//! untouched.
//!
//! **Where the words come from** (the chat's Script setting):
//! - *My words*: the typed message is the script, read straight through. With
//!   nothing typed, the video's own speech is transcribed (`voice_transcribe`)
//!   and read again in the chosen voice, each line at its own start.
//! - *Write it*: the chat's model writes a script from what the video says and
//!   the typed brief, one line per spoken stretch, so it stays in step.
//! - *Translate*: the speech is transcribed and the chat's model translates it
//!   line by line (the typed message names the language; English if none).
//!
//! **Saying it**: every line is spoken with Kokoro or the computer's own voice
//! (the Narrate machinery in `voice_turns`), then placed. A timed line starts
//! where its stretch of speech started and is sped up or slowed down within
//! 0.85x to 1.25x to fit; one that still does not fit is said anyway and
//! listed in the reply. Untimed words are read in a row (sped up to 1.25x when
//! they are longer than the video, and cut off if even that is not enough).
//!
//! **Mixing**: the voice track is laid over the original sound, which is
//! lowered under it (`sidechaincompress`), muted or kept, and the result is
//! loudness-normalized in two passes like Edit (-14 LUFS for a video, -16 for a
//! recording). A video keeps its picture (`-c:v copy`) unless its codec cannot
//! go in the container, when it is re-encoded with the best H.264 encoder the
//! ffmpeg has (`voice_packs::pick_h264`). Subtitles are off, a `.srt` file, that
//! file plus a soft `mov_text` track in a video (Matroska gets `srt`), or burned
//! into the picture with the `subtitles` filter (libass): that re-encodes the
//! picture with the best H.264 encoder, and an ffmpeg without libass gets the
//! soft track instead, said on the reply.

use crate::routes::Ctx;
use crate::voice_edit::{MAX_INPUT_BYTES, MAX_SECONDS, Probe, clock, loudnorm, parse_loudnorm, parse_probe};
use crate::voice_packs::{Ffmpeg, Kokoro, KokoroVoice, VoicePacks};
use crate::voice_transcribe::{Files, Segment};
use crate::voice_turns::{Part, Pcm, Reading};
use base64::Engine;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

pub const CHANNELS: &[&str] = &["chat:voiceOver"];

/// The slowest and fastest a line is spoken to fit its place (a share of its natural pace).
pub const MIN_TEMPO: f64 = 0.85;
pub const MAX_TEMPO: f64 = 1.25;
/// Silence between untimed lines, and after a timed line before the next may start (seconds).
const LINE_GAP: f64 = 0.25;
const AFTER_LINE: f64 = 0.05;
/// A line is reported as not fitting when it runs this far past its room (seconds).
const OVER_TOLERANCE: f64 = 0.2;
/// The fastest a line that runs long is spoken when Runs long says to speed it up.
pub const FAST_TEMPO: f64 = 1.6;
/// The longest typed script, in characters (as Narrate).
const MAX_SCRIPT: usize = 40_000;
/// A result up to this size stays in the chat; a bigger one is saved beside the source.
pub(crate) const INLINE_LIMIT: usize = 25 * 1024 * 1024;
/// Lines handed to the chat's model at once.
const BATCH: usize = 30;
/// Longest piece handed to Kokoro, and to a subtitle-sized line of a typed script (characters).
const KOKORO_PIECE: usize = 400;
const TYPED_LINE: usize = 220;
/// Spoken words per second at the natural pace, for the length a written line may have.
const WORDS_PER_SECOND: f64 = 2.6;

// ---------------------------------------------------------------- settings

/// What a voice over does with a line that runs past its room (`runsLong`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunsLong {
    /// Finish as usual, then list the lines that run long with one-tap fixes in the reply.
    Ask,
    /// Speak a line that runs long up to `FAST_TEMPO` times its natural pace.
    Speed,
    /// Have the chat's model shorten the words of a line that runs long, then speak it again.
    Trim,
    /// Say it anyway: the line pushes the next one later, and is listed.
    Over,
}

impl RunsLong {
    pub fn of(v: Option<&str>) -> RunsLong {
        match v {
            Some("speed") => RunsLong::Speed,
            Some("trim") => RunsLong::Trim,
            Some("over") => RunsLong::Over,
            _ => RunsLong::Ask,
        }
    }
    pub fn word(self) -> &'static str {
        match self {
            RunsLong::Ask => "ask",
            RunsLong::Speed => "speed",
            RunsLong::Trim => "trim",
            RunsLong::Over => "over",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Words {
    Mine,
    Write,
    Translate,
}

impl Words {
    fn word(self) -> &'static str {
        match self {
            Words::Mine => "mine",
            Words::Write => "write",
            Words::Translate => "translate",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Original {
    Lower,
    Mute,
    Keep,
}

impl Original {
    fn word(self) -> &'static str {
        match self {
            Original::Lower => "lower",
            Original::Mute => "mute",
            Original::Keep => "keep",
        }
    }
}

/// What to do with the subtitles (`VoiceChatParams.subtitles`; older chats saved a boolean).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Subtitles {
    Off,
    /// A `.srt` file beside the video.
    File,
    /// The file, and a track a player can turn off.
    Soft,
    /// Drawn into the picture.
    Burned,
}

impl Subtitles {
    pub fn of(v: Option<&Value>) -> Subtitles {
        match v {
            Some(Value::Bool(false)) => Subtitles::Off,
            Some(Value::String(s)) => match s.as_str() {
                "off" => Subtitles::Off,
                "file" => Subtitles::File,
                "burned" => Subtitles::Burned,
                _ => Subtitles::Soft,
            },
            _ => Subtitles::Soft,
        }
    }
    pub fn word(self) -> &'static str {
        match self {
            Subtitles::Off => "off",
            Subtitles::File => "file",
            Subtitles::Soft => "soft",
            Subtitles::Burned => "burned",
        }
    }
}

/// A Voice over chat's settings (`VoiceChatParams`).
#[derive(Debug, Clone, PartialEq)]
pub struct Settings {
    pub words: Words,
    pub original: Original,
    pub subtitles: Subtitles,
    pub speed: f64,
    pub voice: Option<String>,
    /// The file type asked for when the source is a recording, not a video.
    pub format: &'static str,
    /// A Whisper language code for the source's speech, or `None` to detect it.
    pub language: Option<String>,
    /// What to do with a line that runs past its room.
    pub runs_long: RunsLong,
    /// Lines (0-based) that may be spoken up to `FAST_TEMPO`, one-tap fixes from an "Ask me" reply.
    pub fast_lines: Vec<usize>,
    /// The language the voice over speaks (`voiceLanguage`): Translate's target, and which voices fit.
    pub target: Option<String>,
}

impl Settings {
    /// The fastest line `i` may be spoken.
    pub fn cap(&self, i: usize) -> f64 {
        if self.runs_long == RunsLong::Speed || self.fast_lines.contains(&i) { FAST_TEMPO } else { MAX_TEMPO }
    }
}

pub fn settings_of(params: &Value) -> Settings {
    let words = match params.get("script").and_then(Value::as_str) {
        Some("mine") => Words::Mine,
        Some("translate") => Words::Translate,
        _ => Words::Write,
    };
    let original = match params.get("originalSound").and_then(Value::as_str) {
        Some("mute") => Original::Mute,
        Some("keep") => Original::Keep,
        _ => Original::Lower,
    };
    let reading = crate::voice_turns::reading_of(params);
    let language = params
        .get("transcribeLanguage")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|l| (2..=3).contains(&l.len()) && l.bytes().all(|b| b.is_ascii_lowercase()))
        .map(str::to_string);
    Settings {
        words,
        original,
        subtitles: Subtitles::of(params.get("subtitles")),
        speed: reading.speed,
        voice: reading.voice,
        format: reading.format,
        language,
        runs_long: RunsLong::of(params.get("runsLong").and_then(Value::as_str)),
        fast_lines: params
            .get("fastLines")
            .and_then(Value::as_array)
            .map(|l| l.iter().filter_map(|n| n.as_u64().map(|n| n as usize)).collect())
            .unwrap_or_default(),
        target: crate::voice_language::code_of(params),
    }
}

// ------------------------------------------------------------------- lines

/// One line of the script: when it should start and end in the video (from the
/// speech it follows), or `None` for words with no timing of their own.
#[derive(Debug, Clone, PartialEq)]
pub struct Line {
    pub want: Option<(f64, f64)>,
    pub text: String,
}

/// Typed words as lines to speak in a row: Markdown marks dropped, cut at sentences into pieces a subtitle can hold.
pub fn untimed_lines(script: &str) -> Vec<Line> {
    let parts = crate::voice_turns::speakable(script, false, false);
    parts
        .iter()
        .flat_map(|p| crate::voice_turns::chunks(&p.text, TYPED_LINE))
        .map(|text| Line { want: None, text })
        .collect()
}

pub fn timed_lines(segments: &[Segment]) -> Vec<Line> {
    segments
        .iter()
        .filter(|s| !s.text.trim().is_empty())
        .map(|s| Line { want: Some((s.start, s.end.max(s.start + 0.1))), text: s.text.trim().to_string() })
        .collect()
}

/// Where a line landed in the finished voice-over.
#[derive(Debug, Clone, PartialEq)]
pub struct Placed {
    pub start: f64,
    /// How long it is spoken, after the tempo.
    pub len: f64,
    pub tempo: f64,
    /// Seconds after its wanted start that it begins (an earlier line ran over).
    pub late: f64,
    /// Seconds it runs past the room it had (the next line's start, or the video's end).
    pub over: f64,
    /// It reaches past the end of the video, so part or all of it is lost.
    pub cut: bool,
}

impl Placed {
    pub fn end(&self) -> f64 {
        self.start + self.len
    }
    pub fn fits(&self) -> bool {
        self.over <= OVER_TOLERANCE && !self.cut
    }
}

/// Where each line goes, given how long each takes spoken at its natural pace
/// (`natural`, seconds) and the video's length. Timed lines (every line has a
/// `want`) start at their own times; untimed ones follow each other.
#[cfg(test)]
pub fn place(lines: &[Line], natural: &[f64], total: f64) -> Vec<Placed> {
    place_capped(lines, natural, total, &|_| MAX_TEMPO)
}

/// `place`, where line `i` may be sped up to `cap(i)` (at least `MAX_TEMPO`) when it would otherwise run long.
pub fn place_capped(lines: &[Line], natural: &[f64], total: f64, cap: &dyn Fn(usize) -> f64) -> Vec<Placed> {
    let timed = !lines.is_empty() && lines.iter().all(|l| l.want.is_some());
    if timed { place_timed(lines, natural, total, cap) } else { place_in_a_row(natural, total, cap) }
}

fn clamp_tempo(t: f64) -> f64 {
    t.clamp(MIN_TEMPO, MAX_TEMPO)
}

fn place_in_a_row(natural: &[f64], total: f64, cap: &dyn Fn(usize) -> f64) -> Vec<Placed> {
    let top = (0..natural.len()).map(cap).fold(MAX_TEMPO, f64::max);
    let duration = |t: f64| {
        natural
            .iter()
            .enumerate()
            .map(|(i, n)| (n + if i + 1 < natural.len() { LINE_GAP } else { 0.0 }) / t.min(cap(i).max(MAX_TEMPO)))
            .sum::<f64>()
    };
    let (mut low, mut high) = (1.0, top);
    if total > 0.0 && duration(low) > total {
        for _ in 0..40 {
            let mid = (low + high) / 2.0;
            if duration(mid) > total {
                low = mid;
            } else {
                high = mid;
            }
        }
    } else {
        high = 1.0;
    }
    let mut cursor = 0.0;
    natural
        .iter()
        .enumerate()
        .map(|(i, n)| {
            let tempo = high.min(cap(i).max(MAX_TEMPO));
            let len = n / tempo;
            let start = cursor;
            cursor += len + LINE_GAP / tempo;
            let over = (start + len - total).max(0.0);
            Placed { start, len, tempo, late: 0.0, over, cut: start + len > total + 0.05 }
        })
        .collect()
}

fn place_timed(lines: &[Line], natural: &[f64], total: f64, cap: &dyn Fn(usize) -> f64) -> Vec<Placed> {
    let mut cursor = 0.0f64;
    let mut out = Vec::with_capacity(lines.len());
    for (i, line) in lines.iter().enumerate() {
        let (s, e) = line.want.unwrap_or((0.0, 0.0));
        let nat = natural.get(i).copied().unwrap_or(0.0).max(0.01);
        let room_end = lines.get(i + 1).and_then(|n| n.want).map_or(total, |(ns, _)| ns.max(s)).max(s);
        let target = (e - s).max(0.3);
        let avail = (room_end - s).max(target);
        let mut tempo = clamp_tempo(nat / target);
        if nat / tempo > avail {
            tempo = (nat / avail).clamp(MIN_TEMPO, cap(i).max(MAX_TEMPO));
        }
        let len = nat / tempo;
        let start = s.max(cursor);
        let end = start + len;
        out.push(Placed {
            start,
            len,
            tempo,
            late: start - s,
            over: (end - room_end).max(0.0),
            cut: total > 0.0 && end > total + 0.05,
        });
        cursor = end + AFTER_LINE;
    }
    out
}

/// The voice track: every clip (already at its tempo) laid at its start on one mono recording.
pub fn assemble(clips: &[Pcm], placed: &[Placed]) -> Result<Pcm, String> {
    let first = clips.first().ok_or("There was nothing to say.")?;
    let rate = first.rate;
    let mut samples: Vec<i16> = Vec::new();
    for (clip, at) in clips.iter().zip(placed) {
        if clip.rate != rate || clip.channels != 1 {
            return Err("The voice changed its sample rate mid-recording.".into());
        }
        let from = (at.start * f64::from(rate)) as usize;
        if samples.len() < from + clip.samples.len() {
            samples.resize(from + clip.samples.len(), 0);
        }
        for (i, s) in clip.samples.iter().enumerate() {
            samples[from + i] = samples[from + i].saturating_add(*s);
        }
    }
    Ok(Pcm { rate, channels: 1, samples })
}

/// The lines as subtitles, at the times they are spoken.
pub fn srt_of(lines: &[Line], placed: &[Placed]) -> String {
    let segments: Vec<Segment> = lines
        .iter()
        .zip(placed)
        .filter(|(_, p)| !p.cut)
        .map(|(l, p)| Segment { start: p.start, end: p.end(), text: l.text.clone(), speaker: None })
        .collect();
    crate::voice_transcribe::to_srt(&segments, false)
}

// ------------------------------------------------------ the chat's model

/// `1. words` per line, in the order given; `None` unless all `n` come back (a continuation line joins the one above it).
pub fn parse_numbered(reply: &str, n: usize) -> Option<Vec<String>> {
    let mut out: Vec<Option<String>> = vec![None; n];
    let mut last: Option<usize> = None;
    for raw in reply.lines() {
        let line = raw.trim().trim_start_matches(['*', '#', '-', ' ']).trim();
        if line.is_empty() {
            continue;
        }
        let digits: String = line.chars().take_while(char::is_ascii_digit).collect();
        let rest = &line[digits.len()..];
        let numbered = !digits.is_empty() && rest.starts_with(['.', ')', ':']);
        if numbered {
            let idx: usize = digits.parse().ok()?;
            let text = rest[1..].trim().trim_matches(['*', '"', '\u{201c}', '\u{201d}']).trim().to_string();
            if idx >= 1 && idx <= n {
                out[idx - 1] = Some(text);
                last = Some(idx - 1);
            }
        } else if let Some(i) = last
            && let Some(prev) = out[i].as_mut()
        {
            prev.push(' ');
            prev.push_str(line);
        }
    }
    let all = out.into_iter().collect::<Option<Vec<_>>>()?;
    let all: Vec<String> =
        all.iter().map(|t| t.trim_matches(['*', '"', '\u{201c}', '\u{201d}', ' ']).to_string()).collect();
    all.iter().all(|t| !t.is_empty()).then_some(all)
}

fn numbered_stretches(lines: &[Line], first: usize, with_words: bool) -> String {
    lines
        .iter()
        .enumerate()
        .map(|(i, l)| {
            let (s, e) = l.want.unwrap_or((0.0, 0.0));
            if with_words {
                let words = (((e - s) * WORDS_PER_SECOND).round() as usize).max(2);
                format!("{}. [{}-{}, about {words} words] {}", first + i + 1, clock(s), clock(e), l.text)
            } else {
                format!("{}. {}", first + i + 1, l.text)
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Ask for a voice-over written to the stretches of what the video says.
pub fn write_prompt(brief: Option<&str>, lines: &[Line], first: usize, count: usize) -> String {
    let brief = brief.map(|b| format!("What the voice-over should do: {b}\n\n")).unwrap_or_default();
    format!(
        "You write the spoken voice-over for a video. {brief}Here is what the video says now, in numbered stretches with their times:\n\n{}\n\n\
         Write the new voice-over for exactly these {count} stretches. Reply with exactly {count} lines, numbered the same way ({}. to {}.), one per stretch, \
         each about as many words as its stretch says so it can be spoken in the time. Plain spoken sentences only: no stage directions, no markdown, no extra text.",
        numbered_stretches(lines, first, true),
        first + 1,
        first + count
    )
}

/// Ask for a voice-over when the video says nothing: a brief and the video's length.
pub fn brief_prompt(brief: &str, seconds: f64) -> String {
    let words = ((seconds * WORDS_PER_SECOND * 0.9).round() as usize).clamp(8, 6000);
    format!(
        "You write the spoken voice-over for a video that is {} long and has no speech of its own. What the voice-over should do: {brief}\n\n\
         Write about {words} words of plain spoken sentences in short paragraphs. No stage directions, no headings, no markdown, no extra text.",
        clock(seconds)
    )
}

#[cfg(test)]
pub fn translate_prompt(language: &str, lines: &[Line], first: usize, count: usize) -> String {
    translate_prompt_with(language, None, lines, first, count)
}

/// `translate_prompt`, with a typed note for the translation (a tone, names to keep).
pub fn translate_prompt_with(language: &str, note: Option<&str>, lines: &[Line], first: usize, count: usize) -> String {
    let note = note.map(|n| format!("A note on how to translate: {n}\n")).unwrap_or_default();
    format!(
        "Translate these numbered lines of speech into {language}. {note}Keep the meaning and a natural spoken tone, and keep each line about as long as the original. \
         Reply with exactly {count} lines, numbered the same way ({}. to {}.), and nothing else.\n\n{}",
        first + 1,
        first + count,
        numbered_stretches(lines, first, false)
    )
}

// ------------------------------------------------------------------- mixing

/// What the mix needs from the ffmpeg build, by filter.
pub fn required_filters(original: Original, has_original: bool) -> Vec<&'static str> {
    let mut f = vec!["aresample", "aformat", "apad", "atrim", "loudnorm"];
    if has_original && original != Original::Mute {
        f.push("amix");
    }
    if has_original && original == Original::Lower {
        f.extend(["asplit", "sidechaincompress"]);
    }
    f
}

const STEREO_48K: &str = "aresample=48000,aformat=channel_layouts=stereo";

/// The filter graph: the original sound (input 0) and the voice track (input 1)
/// mixed as asked, then `tail` (the loudness step), ending at `[a]`. The
/// original's length wins when it is kept; a muted track is padded or cut to the video's.
/// The voice is padded to the video's length before it drives the ducking, because
/// `sidechaincompress` ends with its shortest input and would cut the sound to the voice's length.
pub fn mix_graph(original: Original, has_original: bool, seconds: f64, tail: &str) -> String {
    let secs = format!("{seconds:.3}");
    let mix = "amix=inputs=2:duration=first:normalize=0:dropout_transition=0";
    let body = match (original, has_original) {
        (Original::Keep, true) => {
            format!("[0:a:0]{STEREO_48K}[o];[1:a]{STEREO_48K}[v];[o][v]{mix}[m]")
        }
        (Original::Lower, true) => format!(
            "[1:a]{STEREO_48K},apad=whole_dur={secs},asplit=2[v][k];[0:a:0]{STEREO_48K}[o];[o][k]sidechaincompress=threshold=0.02:ratio=10:attack=15:release=350:makeup=1[d];[d][v]{mix}[m]"
        ),
        _ => format!("[1:a]{STEREO_48K},apad=whole_dur={secs},atrim=duration={secs}[m]"),
    };
    format!("{body};[m]{tail}[a]")
}

/// The loudness step: measuring (`None`) or applying a measurement, then back to 48 kHz.
pub fn tail_of(target: f64, measured: Option<&crate::voice_edit::Measured>) -> String {
    match measured {
        None => loudnorm(target, None),
        Some(m) => format!("{},aresample=48000", loudnorm(target, Some(m))),
    }
}

/// Whether a picture of this codec can be copied into the container as is.
pub fn can_copy(codec: &str, container: &str) -> bool {
    match container {
        "mp4" => matches!(codec, "h264" | "hevc" | "mpeg4" | "av1"),
        "mov" => matches!(codec, "h264" | "hevc" | "mpeg4" | "prores" | "mjpeg"),
        _ => true,
    }
}

/// The picture's codec from `ffmpeg -i`.
pub fn video_codec(stderr: &str) -> Option<String> {
    stderr.lines().map(str::trim).find_map(|l| {
        if !l.starts_with("Stream #") || l.contains("attached pic") {
            return None;
        }
        let rest = l.split(": Video: ").nth(1)?;
        Some(rest.split([' ', ',', '(']).next()?.to_string())
    })
}

/// The video arguments: copy, or the H.264 encoder the build has when the codec cannot go in the container.
pub fn video_args(
    codec: Option<&str>,
    container: &str,
    encoders: &str,
) -> Result<(Vec<String>, Option<&'static str>), String> {
    if codec.is_none_or(|c| can_copy(c, container)) {
        return Ok((vec!["-c:v".into(), "copy".into()], None));
    }
    let enc = crate::voice_packs::pick_h264(encoders).ok_or(
        "This video's picture cannot go in an MP4 as it is, and this ffmpeg has no H.264 encoder to convert it. Pick a fuller ffmpeg in Settings > Voice downloads.",
    )?;
    Ok((h264_args(enc), Some(enc)))
}

/// The arguments that encode the picture with `enc` (one of `pick_h264`'s).
fn h264_args(enc: &str) -> Vec<String> {
    let mut a: Vec<String> = vec!["-c:v".into(), enc.into()];
    let rest: &[&str] = match enc {
        "libx264" => &["-crf", "20", "-preset", "medium"],
        _ => &["-b:v", "6M"],
    };
    a.extend(rest.iter().map(|s| s.to_string()));
    a.extend(["-pix_fmt", "yuv420p"].map(String::from));
    a
}

/// Light text with a dark outline, low in the picture: readable on any footage.
/// An SRT is laid out on a 384 x 288 grid, so the size scales with the picture.
const BURN_STYLE: &str =
    "Fontsize=18,Bold=1,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=1,Outline=2,Shadow=0,MarginV=18";

/// `s` for use as a filter option value inside a filtergraph: ffmpeg reads it twice
/// (first the option string, where `\`, `'` and `:` are special, then the graph, where
/// `\`, `'`, `[`, `]`, `,` and `;` are), so each level gets its own backslashes.
fn escape_filter(s: &str, specials: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    for c in s.chars() {
        if specials.contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// The `-vf` that burns the SRT at `srt` into the picture.
pub fn subtitles_filter(srt: &str, windows: bool) -> String {
    // Windows paths use `/` here, and the drive's colon is escaped with the rest.
    let path = if windows { srt.replace('\\', "/") } else { srt.to_string() };
    let option = |v: &str| escape_filter(v, "\\':");
    let filter = format!("subtitles=filename={}:force_style={}", option(&path), option(BURN_STYLE));
    escape_filter(&filter, "\\'[],;")
}

pub(crate) fn path_str(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

const QUIET: [&str; 6] = ["-hide_banner", "-nostdin", "-nostats", "-y", "-progress", "pipe:1"];

/// A measuring pass: the mix with the loudness step in measuring mode, to nowhere.
pub fn measure_args(input: &Path, voice: &Path, graph: &str) -> Vec<String> {
    let mut a: Vec<String> = QUIET.map(String::from).to_vec();
    for f in [input, voice] {
        a.extend(["-i".to_string(), path_str(f)]);
    }
    a.extend(["-filter_complex".to_string(), graph.to_string()]);
    a.extend(["-map", "[a]", "-f", "null", "-"].map(String::from));
    a
}

/// What the writing pass is given.
pub struct Write<'a> {
    pub input: &'a Path,
    pub voice: &'a Path,
    pub srt: Option<&'a Path>,
    /// An SRT to draw into the picture (`video` then encodes); it is not also a soft track.
    pub burn: Option<&'a Path>,
    pub out: &'a Path,
    pub graph: &'a str,
    /// The picture's arguments, or `None` for a recording (no picture).
    pub video: Option<&'a [String]>,
    pub container: &'a str,
    pub audio: &'a [&'a str],
}

pub fn write_args(w: &Write) -> Vec<String> {
    let mut a: Vec<String> = QUIET.map(String::from).to_vec();
    for f in [w.input, w.voice] {
        a.extend(["-i".to_string(), path_str(f)]);
    }
    let subs = w.srt.filter(|_| w.video.is_some());
    if let Some(srt) = subs {
        a.extend(["-i".to_string(), path_str(srt)]);
    }
    a.extend(["-filter_complex".to_string(), w.graph.to_string()]);
    match w.video {
        Some(v) => {
            a.extend(["-map", "0:v:0"].map(String::from));
            a.extend(v.iter().cloned());
            if let Some(b) = w.burn {
                a.extend(["-vf".to_string(), subtitles_filter(&path_str(b), cfg!(windows))]);
            }
        }
        None => a.extend(["-vn", "-map_metadata", "-1"].map(String::from)),
    }
    a.extend(["-map", "[a]"].map(String::from));
    a.extend(w.audio.iter().map(|s| s.to_string()));
    if subs.is_some() {
        let codec = if w.container == "mkv" { "srt" } else { "mov_text" };
        a.extend(["-map", "2:0", "-c:s", codec, "-metadata:s:s:0", "title=Voice over"].map(String::from));
    }
    a.push(path_str(w.out));
    a
}

// ------------------------------------------------------------------ speaking

/// The chosen voice, ready to say lines: Kokoro, or the computer's own.
pub(crate) struct Speaker {
    kokoro: Option<(Kokoro, &'static KokoroVoice)>,
    reading: Reading,
    ffmpeg: Ffmpeg,
    dir: PathBuf,
}

impl Speaker {
    pub(crate) fn new(packs: &VoicePacks, ffmpeg: &Ffmpeg, s: &Settings, dir: &Path) -> Result<Speaker, String> {
        let kokoro = packs.kokoro();
        let voice = crate::voice_turns::engine_for(s.voice.as_deref(), kokoro.is_some())?;
        // A system voice writes its own file type; WAV is the one every platform can.
        let reading =
            Reading { voice: s.voice.clone(), speed: s.speed, format: "wav", skip_code: false, by_heading: false };
        Ok(Speaker { kokoro: kokoro.zip(voice), reading, ffmpeg: ffmpeg.clone(), dir: dir.to_path_buf() })
    }

    pub(crate) fn engine(&self) -> &'static str {
        if self.kokoro.is_some() { "kokoro" } else { "system" }
    }

    /// One line at its natural pace, as mono 24 kHz samples.
    pub(crate) async fn say(&self, text: &str, n: usize) -> Result<Pcm, String> {
        if let Some((kokoro, voice)) = &self.kokoro {
            let mut takes = Vec::new();
            for (j, piece) in crate::voice_turns::chunks(text, KOKORO_PIECE).iter().enumerate() {
                let out = self.dir.join(format!("k{n}-{j}.wav"));
                let mut args = kokoro.args(voice, self.reading.speed, &out);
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
                takes.push(crate::voice_turns::read_wav(&bytes)?);
            }
            let (pcm, _) = crate::voice_turns::join_takes(&[takes])?;
            return Ok(pcm);
        }
        let part = Part { title: None, text: text.to_string() };
        let (bytes, format) = crate::voice_turns::speak(&self.reading, &[part], Some(&self.ffmpeg)).await?;
        let raw = self.dir.join(format!("s{n}.{format}"));
        std::fs::write(&raw, bytes).map_err(|e| e.to_string())?;
        // Whatever the system voice wrote, the mix works on mono 24 kHz PCM.
        let out = self.dir.join(format!("s{n}-24k.wav"));
        crate::voice_edit::run_ffmpeg(&self.ffmpeg.bin, &normalize_args(&raw, &out, 1.0), &|_| {}).await?;
        crate::voice_turns::read_wav(&std::fs::read(&out).map_err(|e| e.to_string())?)
    }
}

/// `pcm` spoken `tempo` times as fast (pitch kept).
async fn retempo(ffmpeg: &Ffmpeg, dir: &Path, pcm: &Pcm, tempo: f64, n: usize) -> Result<Pcm, String> {
    if (tempo - 1.0).abs() < 0.01 {
        return Ok(pcm.clone());
    }
    let (input, out) = (dir.join(format!("t{n}-in.wav")), dir.join(format!("t{n}-out.wav")));
    std::fs::write(&input, crate::voice_turns::write_wav(pcm)).map_err(|e| e.to_string())?;
    crate::voice_edit::run_ffmpeg(&ffmpeg.bin, &normalize_args(&input, &out, tempo), &|_| {}).await?;
    crate::voice_turns::read_wav(&std::fs::read(&out).map_err(|e| e.to_string())?)
}

/// Mono 24 kHz PCM from `input`, spoken `tempo` times as fast.
pub fn normalize_args(input: &Path, out: &Path, tempo: f64) -> Vec<String> {
    let mut a: Vec<String> = ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i"].map(String::from).to_vec();
    a.push(path_str(input));
    a.push("-vn".into());
    if (tempo - 1.0).abs() >= 0.01 {
        a.extend(["-af".to_string(), format!("atempo={tempo:.4}")]);
    }
    a.extend(["-ar", "24000", "-ac", "1", "-c:a", "pcm_s16le"].map(String::from));
    a.push(path_str(out));
    a
}

pub(crate) fn seconds_of(pcm: &Pcm) -> f64 {
    pcm.samples.len() as f64 / f64::from(pcm.rate.max(1)) / f64::from(pcm.channels.max(1))
}

// -------------------------------------------------------------------- make

/// One finished voice-over, held in its temporary folder until it is read or copied.
pub struct Made {
    pub file: PathBuf,
    pub format: &'static str,
    pub video: bool,
    pub seconds: f64,
    pub srt: Option<String>,
    /// What was done with the subtitles (a burn that could not be done is `Soft`).
    pub subtitles: Subtitles,
    /// Said on the reply when the subtitles are not what was asked.
    pub subtitle_note: Option<String>,
    pub lines: Vec<(Line, Placed)>,
    /// Each line at its natural pace (before it was fitted), mono 24 kHz: what a redo keeps.
    pub clips: Vec<Pcm>,
    pub engine: &'static str,
    /// The H.264 encoder used when the picture had to be converted; `None` when it was copied.
    pub encoder: Option<&'static str>,
    pub target_lufs: f64,
    pub after_lufs: Option<f64>,
    /// Said on the reply when Runs long could not do what was asked (the model did not answer).
    pub long_note: Option<String>,
    _dir: tempfile::TempDir,
}

fn step_error(what: &str, e: String) -> String {
    format!("{what}: {e}")
}

/// What a finished voice-over is written as, worked out before anything is spoken.
pub(crate) struct Plan {
    total: f64,
    has_original: bool,
    video: bool,
    target: f64,
    container: &'static str,
    audio_args: Vec<&'static str>,
    vargs: Option<Vec<String>>,
    encoder: Option<&'static str>,
    /// What is done with the subtitles (a burn this ffmpeg cannot do is `Soft`).
    subtitles: Subtitles,
    /// Said on the reply when the subtitles are not what was asked.
    subtitle_note: Option<String>,
}

/// Check the ffmpeg has what the mix and the file need, so a missing piece is named before any speaking is done.
pub(crate) async fn plan(
    ffmpeg: &Ffmpeg,
    source: &Path,
    probe: &Probe,
    codec: Option<&str>,
    s: &Settings,
) -> Result<Plan, String> {
    let bin = &ffmpeg.bin;
    let total = probe.seconds.ok_or("That file is not a recording ffmpeg can read.")?;
    let has_original = probe.audio;
    let video = probe.video;
    let target = if video { -14.0 } else { -16.0 };
    let filters = crate::voice_edit::text_of(bin, &["-hide_banner", "-filters"]).await?;
    if let Some(m) = crate::voice_edit::missing_filters(&filters, &required_filters(s.original, has_original)).first() {
        return Err(format!("This ffmpeg has no {m} filter. Pick a fuller ffmpeg in Settings > Voice downloads."));
    }
    let encoders = crate::voice_edit::text_of(bin, &["-hide_banner", "-encoders"]).await?;
    let (container, audio_args, vargs, encoder): (&'static str, Vec<&'static str>, Option<Vec<String>>, _) = if video {
        let (container, audio) = crate::voice_edit::video_container(source, &encoders).ok_or(
            "This ffmpeg cannot write AAC sound for a video. Pick a fuller ffmpeg in Settings > Voice downloads.",
        )?;
        // Only a picture that has to be converted needs an encoder that works, so only then is one tried.
        let convert = codec.is_some_and(|c| !can_copy(c, container));
        let usable =
            if convert { crate::voice_packs::runnable_encoders(bin, &encoders).await } else { encoders.clone() };
        let (v, enc) = video_args(codec, container, &usable)?;
        (container, audio, Some(v), enc)
    } else {
        let (audio, format) = crate::voice_edit::audio_codec(s.format, &encoders);
        (format, audio, None, None)
    };
    // A burn needs libass and an H.264 encoder; without them the subtitles ride as a track and the reply says so.
    let mut subtitles = if video {
        s.subtitles
    } else if s.subtitles == Subtitles::Off {
        Subtitles::Off
    } else {
        Subtitles::File
    };
    let mut subtitle_note = None;
    let (mut vargs, mut encoder) = (vargs, encoder);
    if subtitles == Subtitles::Burned {
        let has_filter = crate::voice_edit::missing_filters(&filters, &["subtitles"]).is_empty();
        match (has_filter, crate::voice_packs::pick_h264(&encoders)) {
            (true, Some(enc)) => {
                vargs = Some(h264_args(enc));
                encoder = Some(enc);
            }
            (false, _) => {
                subtitles = Subtitles::Soft;
                subtitle_note = Some("This ffmpeg cannot draw subtitles into a picture (no libass), so they are a track in the video and a .srt file instead. Pick a fuller ffmpeg in Settings > Voice downloads.".to_string());
            }
            (true, None) => {
                subtitles = Subtitles::Soft;
                subtitle_note = Some("This ffmpeg has no H.264 encoder to redraw the picture with, so the subtitles are a track in the video and a .srt file instead. Pick a fuller ffmpeg in Settings > Voice downloads.".to_string());
            }
        }
    }
    Ok(Plan { total, has_original, video, target, container, audio_args, vargs, encoder, subtitles, subtitle_note })
}

/// Say `lines` over `source` and write the result; `on_label` hears each stage.
#[allow(clippy::too_many_arguments)]
pub async fn make(
    packs: &VoicePacks,
    ffmpeg: &Ffmpeg,
    source: &Path,
    probe: &Probe,
    codec: Option<&str>,
    mut lines: Vec<Line>,
    s: &Settings,
    trim: Option<&Trimmer<'_>>,
    on_label: &(dyn Fn(String) + Send + Sync),
) -> Result<Made, String> {
    let plan = plan(ffmpeg, source, probe, codec, s).await?;
    let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    let speaker = Speaker::new(packs, ffmpeg, s, dir.path())?;
    let n = lines.len();
    let mut clips: Vec<Pcm> = Vec::with_capacity(n);
    for (i, line) in lines.iter().enumerate() {
        on_label(if n > 1 { format!("Speaking line {} of {n}…", i + 1) } else { "Speaking…".to_string() });
        clips.push(speaker.say(&line.text, i).await?);
    }
    // Runs long: Trim. Lines that would run past their room are shortened by the chat's model and spoken again, once.
    let mut long_note = None;
    if let (RunsLong::Trim, Some(trimmer)) = (s.runs_long, trim) {
        let natural: Vec<f64> = clips.iter().map(seconds_of).collect();
        let placed = place_capped(&lines, &natural, plan.total, &|i| s.cap(i));
        let asks: Vec<(usize, f64)> = placed
            .iter()
            .enumerate()
            .filter(|(_, p)| !p.fits())
            .map(|(i, p)| (i, keep_share(natural[i], p.len, p.over, s.cap(i))))
            .collect();
        if !asks.is_empty() {
            on_label(format!("Shortening {} long line{}…", asks.len(), if asks.len() == 1 { "" } else { "s" }));
            let texts: Vec<&str> = asks.iter().map(|(i, _)| lines[*i].text.as_str()).collect();
            let shares: Vec<f64> = asks.iter().map(|(_, k)| *k).collect();
            match shorten(trimmer.ctx, trimmer.session, trimmer.session_id, &texts, &shares).await {
                Ok(shorter) => {
                    for ((i, _), text) in asks.iter().zip(shorter) {
                        on_label(format!("Speaking line {} again…", i + 1));
                        clips[*i] = speaker.say(&text, *i).await?;
                        lines[*i].text = text;
                    }
                }
                Err(e) => long_note = Some(format!("Runs long could not shorten the words: {e}")),
            }
        }
    }
    let mut made = mix(ffmpeg, source, &plan, lines, clips, s, speaker.engine(), dir, on_label).await?;
    made.long_note = long_note;
    Ok(made)
}

/// What `make` needs to ask the chat's model to shorten lines.
pub struct Trimmer<'a> {
    pub ctx: &'a Ctx,
    pub session: &'a Value,
    pub session_id: &'a str,
}

/// The share of a line's words to keep so it fits: its room (`len - over`) at the fastest pace over its natural length, a little under.
pub fn keep_share(natural: f64, len: f64, over: f64, cap: f64) -> f64 {
    (((len - over).max(0.5) * cap / natural.max(0.1)) * 0.92).clamp(0.25, 0.95)
}

/// Ask for each text shortened to the given share (0 to 1) of its length, in the same language.
pub fn shorten_prompt(texts: &[&str], shares: &[f64]) -> String {
    let lines = texts
        .iter()
        .zip(shares)
        .enumerate()
        .map(|(i, (t, k))| format!("{}. [at most {}% of its length] {t}", i + 1, (k * 100.0).floor() as u32))
        .collect::<Vec<_>>()
        .join("\n");
    format!(
        "These numbered lines of a voice-over are too long for the time they have. Shorten each one to at most the share of its length shown in brackets, \
         keeping its meaning, its language and a natural spoken tone. Reply with exactly {} lines, numbered the same way (1. to {}.), and nothing else.\n\n{lines}",
        texts.len(),
        texts.len()
    )
}

/// The chat's model shortens `texts`, one reply line each.
pub(crate) async fn shorten(
    ctx: &Ctx,
    session: &Value,
    session_id: &str,
    texts: &[&str],
    shares: &[f64],
) -> Result<Vec<String>, String> {
    let mut out = Vec::with_capacity(texts.len());
    for (chunk, k) in texts.chunks(BATCH).zip(shares.chunks(BATCH)) {
        let reply = ask(ctx, session, session_id, shorten_prompt(chunk, k), 4000).await?;
        out.extend(
            parse_numbered(&reply, chunk.len()).ok_or("The chat's model did not answer line by line.".to_string())?,
        );
    }
    Ok(out)
}

/// Place `clips` (each line at its natural pace), fit each to its room, lay them over the original and write the file.
/// A redo comes here with the one clip it spoke again and the others it kept.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn mix(
    ffmpeg: &Ffmpeg,
    source: &Path,
    plan: &Plan,
    lines: Vec<Line>,
    clips: Vec<Pcm>,
    s: &Settings,
    engine: &'static str,
    dir: tempfile::TempDir,
    on_label: &(dyn Fn(String) + Send + Sync),
) -> Result<Made, String> {
    let bin = &ffmpeg.bin;
    let Plan { total, has_original, video, target, container, audio_args, vargs, encoder, subtitles, subtitle_note } =
        plan;
    let (total, has_original, video, target, container, encoder, subtitles) =
        (*total, *has_original, *video, *target, *container, *encoder, *subtitles);
    let n = lines.len();
    let natural: Vec<f64> = clips.iter().map(seconds_of).collect();
    let placed = place_capped(&lines, &natural, total, &|i| s.cap(i));
    // Each clip at the pace its place asks for.
    let mut fitted = Vec::with_capacity(n);
    for (i, (clip, at)) in clips.iter().zip(&placed).enumerate() {
        fitted.push(retempo(ffmpeg, dir.path(), clip, at.tempo, i).await?);
    }
    let track = assemble(&fitted, &placed)?;
    let voice = dir.path().join("voice.wav");
    std::fs::write(&voice, crate::voice_turns::write_wav(&track)).map_err(|e| e.to_string())?;
    let srt = (subtitles != Subtitles::Off).then(|| srt_of(&lines, &placed));
    let srt_file = match &srt {
        Some(text) if video && matches!(subtitles, Subtitles::Soft | Subtitles::Burned) => {
            let f = dir.path().join("voice-over.srt");
            std::fs::write(&f, text).map_err(|e| e.to_string())?;
            Some(f)
        }
        _ => None,
    };

    let measuring = |secs: f64| on_label(format!("Measuring loudness {} of {}…", clock(secs), clock(total)));
    let stderr = crate::voice_edit::run_ffmpeg(
        bin,
        &measure_args(source, &voice, &mix_graph(s.original, has_original, total, &tail_of(target, None))),
        &measuring,
    )
    .await
    .map_err(|e| step_error("The mix failed", e))?;
    let m = parse_loudnorm(&stderr).ok_or("ffmpeg did not report a loudness for the voice-over.")?;
    if !m.input_i.is_finite() {
        return Err("The voice-over came out silent, so there is nothing to mix.".into());
    }
    let out = dir.path().join(format!("voice-over.{container}"));
    let graph = mix_graph(s.original, has_original, total, &tail_of(target, Some(&m)));
    let mixing = |secs: f64| on_label(format!("Mixing {} of {}…", clock(secs), clock(total)));
    let stderr = crate::voice_edit::run_ffmpeg(
        bin,
        &write_args(&Write {
            input: source,
            voice: &voice,
            srt: srt_file.as_deref().filter(|_| subtitles == Subtitles::Soft),
            burn: srt_file.as_deref().filter(|_| subtitles == Subtitles::Burned),
            out: &out,
            graph: &graph,
            video: vargs.as_deref(),
            container,
            audio: audio_args,
        }),
        &mixing,
    )
    .await
    .map_err(|e| step_error("The voice-over could not be written", e))?;
    if std::fs::metadata(&out).map(|m| m.len()).unwrap_or(0) == 0 {
        return Err("ffmpeg wrote no file.".into());
    }
    let after_lufs = parse_loudnorm(&stderr).and_then(|m| m.output_i).filter(|v| v.is_finite());
    let seconds = parse_probe(&crate::voice_edit::text_of(bin, &["-hide_banner", "-i", &path_str(&out)]).await?)
        .seconds
        .unwrap_or(total);
    Ok(Made {
        file: out,
        format: container,
        video,
        seconds,
        srt,
        subtitles,
        subtitle_note: subtitle_note.clone(),
        lines: lines.into_iter().zip(placed).collect(),
        clips,
        engine,
        encoder,
        target_lufs: target,
        after_lufs,
        long_note: None,
        _dir: dir,
    })
}

// ------------------------------------------------------------------- script

/// What the script came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum From {
    /// The typed message.
    Typed,
    /// The video's own speech, read again.
    Speech,
    /// The chat's model (Write it, Translate).
    Model,
}

impl From {
    /// The word a reply records (`typed`, `speech`, `model`) back as the source.
    pub fn of(word: &str) -> From {
        match word {
            "typed" => From::Typed,
            "model" => From::Model,
            _ => From::Speech,
        }
    }

    fn word(self) -> &'static str {
        match self {
            From::Typed => "typed",
            From::Speech => "speech",
            From::Model => "model",
        }
    }
}

/// The video's speech as segments, read by the Transcribe pack.
async fn hear(
    packs: &VoicePacks,
    ffmpeg: &Ffmpeg,
    source: &Path,
    language: Option<&str>,
    on_label: &(dyn Fn(String) + Send + Sync),
) -> Result<Vec<Segment>, String> {
    let kit = crate::voice_transcribe::kit(packs).ok_or(
        "Voice over needs the speech models to read this video's words. Get them in Transcribe's settings or Settings > Voice downloads.",
    )?;
    let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    on_label("Reading the video's sound…".into());
    let (wav, duration) = crate::voice_transcribe::decode(source, dir.path(), Some(ffmpeg)).await?;
    let opts = crate::voice_transcribe::Options {
        language: language.map(str::to_string),
        speakers: false,
        speaker_count: None,
        timestamps: true,
        files: Files::Srt,
    };
    Ok(crate::voice_transcribe::transcribe_wav(&kit, &wav, duration, &opts, on_label).await?.segments)
}

const NO_SPEECH: &str = "No speech was found";

struct Script {
    lines: Vec<Line>,
    from: From,
}

/// One call to the chat's model, with a clear message when it cannot answer.
pub(crate) async fn ask(
    ctx: &Ctx,
    session: &Value,
    session_id: &str,
    prompt: String,
    tokens: u32,
) -> Result<String, String> {
    crate::side::complete_within(ctx, session, session_id, "fill", prompt, tokens, 120_000)
        .await
        .filter(|t| !t.trim().is_empty())
        .ok_or_else(|| {
            "The chat's model could not answer. Check that this chat has a model that is switched on, or choose My words as the script.".to_string()
        })
}

/// Rewrite `lines` through the chat's model, `BATCH` at a time (`make_prompt` builds each call).
async fn rewrite(
    ctx: &Ctx,
    session: &Value,
    session_id: &str,
    lines: &[Line],
    make_prompt: &(dyn Fn(&[Line], usize) -> String + Sync),
    on_label: &(dyn Fn(String) + Send + Sync),
    what: &str,
) -> Result<Vec<Line>, String> {
    let mut out = Vec::with_capacity(lines.len());
    for (b, chunk) in lines.chunks(BATCH).enumerate() {
        on_label(format!("{what} {} of {}…", b * BATCH + chunk.len(), lines.len()));
        let reply = ask(ctx, session, session_id, make_prompt(chunk, b * BATCH), 4000).await?;
        let texts = parse_numbered(&reply, chunk.len()).ok_or(
            "The chat's model did not answer line by line, so the script could not be placed. Try again, or choose My words.",
        )?;
        out.extend(chunk.iter().zip(texts).map(|(l, text)| Line { want: l.want, text }));
    }
    Ok(out)
}

#[allow(clippy::too_many_arguments)]
async fn script_for(
    ctx: &Ctx,
    session: &Value,
    session_id: &str,
    source: &Path,
    probe: &Probe,
    typed: Option<&str>,
    s: &Settings,
    ffmpeg: &Ffmpeg,
    on_label: &(dyn Fn(String) + Send + Sync),
) -> Result<Script, String> {
    let name = source.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let speech = |required: bool| async move {
        if !probe.audio {
            return if required { Err(format!("{name} has no sound to read the words from.")) } else { Ok(Vec::new()) };
        }
        match hear(&ctx.voice_packs, ffmpeg, source, s.language.as_deref(), on_label).await {
            Ok(segments) => Ok(timed_lines(&segments)),
            Err(e) if !required && (e.starts_with(NO_SPEECH) || e.contains("speech models")) => Ok(Vec::new()),
            Err(e) => Err(e),
        }
    };
    match (s.words, typed) {
        (Words::Mine, Some(text)) => {
            let lines = untimed_lines(text);
            if lines.is_empty() {
                return Err("There is nothing to read aloud in that script.".into());
            }
            Ok(Script { lines, from: From::Typed })
        }
        (Words::Mine, None) => {
            let lines = speech(true).await.map_err(|e| {
                if e.starts_with(NO_SPEECH) { format!("{e} Type the words to say, or choose Write it.") } else { e }
            })?;
            Ok(Script { lines, from: From::Speech })
        }
        (Words::Translate, _) => {
            let heard = speech(true).await?;
            // The picker names the language; a message typed with it is a note. With no pick, the message names it (English when empty).
            let (language, note) = match (&s.target, typed) {
                (Some(code), note) => (crate::voice_language::name_of(code), note),
                (None, Some(t)) => (t.to_string(), None),
                (None, None) => ("English".to_string(), None),
            };
            let language = language.as_str();
            let lines = rewrite(
                ctx,
                session,
                session_id,
                &heard,
                &|chunk, first| translate_prompt_with(language, note, chunk, first, chunk.len()),
                on_label,
                "Translating line",
            )
            .await?;
            Ok(Script { lines, from: From::Model })
        }
        (Words::Write, _) => {
            let heard = speech(false).await?;
            // With a language picked, the script is written in it.
            let in_language =
                s.target.as_deref().map(|c| format!("Write it in {}.", crate::voice_language::name_of(c)));
            let brief: Option<String> = match (typed, &in_language) {
                (Some(t), Some(l)) => Some(format!("{t} {l}")),
                (Some(t), None) => Some(t.to_string()),
                (None, l) => l.clone(),
            };
            if heard.is_empty() {
                typed.ok_or(
                    "Write it needs something to go on: say what the voice-over is about, or use a video that has speech.",
                )?;
                let brief_text = brief.clone().unwrap_or_default();
                on_label("Writing the script…".into());
                let reply = ask(
                    ctx,
                    session,
                    session_id,
                    brief_prompt(brief_text.as_str(), probe.seconds.unwrap_or(30.0)),
                    3000,
                )
                .await?;
                let lines = untimed_lines(&reply);
                if lines.is_empty() {
                    return Err("The chat's model wrote nothing to read.".into());
                }
                return Ok(Script { lines, from: From::Model });
            }
            let lines = rewrite(
                ctx,
                session,
                session_id,
                &heard,
                &|chunk, first| write_prompt(brief.as_deref(), chunk, first, chunk.len()),
                on_label,
                "Writing line",
            )
            .await?;
            Ok(Script { lines, from: From::Model })
        }
    }
}

// -------------------------------------------------------------------- reply

pub(crate) fn round2(x: f64) -> f64 {
    (x * 100.0).round() / 100.0
}

fn round1(x: f64) -> f64 {
    (x * 10.0).round() / 10.0
}

fn mime_of(format: &str, video: bool) -> &'static str {
    match (format, video) {
        ("mkv", true) => "video/x-matroska",
        ("mov", true) => "video/quicktime",
        (_, true) => "video/mp4",
        (f, false) => crate::voice_turns::mime_of(f),
    }
}

/// What a finished voice-over is stored as: bytes in the chat, or a file beside the source.
pub struct Stored {
    pub bytes: Option<Vec<u8>>,
    pub path: Option<PathBuf>,
}

pub(crate) fn voice_id_of(made: &Made, s: &Settings) -> Option<String> {
    match (made.engine, s.voice.as_deref()) {
        ("kokoro", None) => Some(crate::voice_packs::DEFAULT_KOKORO.to_string()),
        (_, v) => v.map(str::to_string),
    }
}

/// The assistant message for a finished voice-over.
pub fn reply(source: &str, made: &Made, stored: &Stored, s: &Settings, from: From, ms: u64, now: u64) -> Value {
    let stem =
        Path::new(source).file_stem().map(|x| x.to_string_lossy().into_owned()).unwrap_or_else(|| "video".into());
    let mime = mime_of(made.format, made.video);
    let lines: Vec<Value> = made
        .lines
        .iter()
        .map(|(l, p)| {
            let mut o =
                json!({ "start": round2(p.start), "end": round2(p.end()), "text": l.text, "tempo": round2(p.tempo) });
            if p.late > OVER_TOLERANCE {
                o["late"] = json!(round1(p.late));
            }
            // Where its speech was in the video: a redo places the line again from this.
            if let Some((a, b)) = l.want {
                o["want"] = json!([a, b]);
            }
            o
        })
        .collect();
    let didnt: Vec<Value> = made
        .lines
        .iter()
        .enumerate()
        .filter(|(_, (_, p))| !p.fits())
        .map(|(i, (l, p))| {
            json!({ "line": i + 1, "start": round2(p.start), "text": l.text, "over": round1(p.over.max(0.1)), "cut": p.cut })
        })
        .collect();
    let mut files = Vec::new();
    if let Some(srt) = &made.srt {
        let src = format!(
            "data:application/x-subrip;charset=utf-8;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(srt)
        );
        files.push(json!({ "format": "srt", "name": format!("{stem} (voice over).srt"), "mime": "application/x-subrip", "src": src }));
    }
    let timed = made.lines.iter().all(|(l, _)| l.want.is_some()) && !made.lines.is_empty();
    let mut m = json!({
        "id": format!("msg_{}", crate::voice_turns::base36(now + 1)),
        "role": "assistant",
        "content": "",
        "voiceOver": {
            "task": "voiceover",
            "source": source,
            "engine": made.engine,
            "voiceId": voice_id_of(made, s),
            "words": s.words.word(),
            "from": from.word(),
            "timing": if timed { "matched" } else { "continuous" },
            "original": s.original.word(),
            "subtitles": made.srt.is_some(),
            "subtitleMode": made.subtitles.word(),
            "subtitleNote": made.subtitle_note,
            "runsLong": s.runs_long.word(),
            "runsLongNote": made.long_note,
            "fastLines": s.fast_lines,
            "language": s.target,
            "speed": s.speed,
            "format": made.format,
            "video": made.video,
            "encoder": made.encoder,
            "seconds": round1(made.seconds),
            "targetLufs": made.target_lufs,
            "afterLufs": made.after_lufs.map(round1),
            "lines": lines,
            "didNotFit": didnt,
            "files": files,
            "path": stored.path.as_ref().map(|p| p.to_string_lossy().into_owned()),
            "ms": ms,
        },
        "createdAt": now,
    });
    if let Some(bytes) = &stored.bytes {
        let src = format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes));
        m["audio"] = json!([{ "src": src, "mime": mime, "name": format!("{stem} (voice over).{}", made.format) }]);
    }
    m
}

fn failure(stopped: bool, message: &str, now: u64) -> Value {
    let content = if stopped {
        "Stopped before the voice-over was finished.".to_string()
    } else {
        format!("The voice-over could not be made: {message}")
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

/// Keep a finished file in the chat, or beside the source when it is too big for one.
fn store(made: &Made, source: &Path) -> Result<Stored, String> {
    let size = std::fs::metadata(&made.file).map(|m| m.len()).unwrap_or(0) as usize;
    if size <= INLINE_LIMIT {
        return Ok(Stored { bytes: Some(std::fs::read(&made.file).map_err(|e| e.to_string())?), path: None });
    }
    let out = crate::voice_convert::sibling_name(source, "voice over", made.format, &|p| p.exists());
    std::fs::copy(&made.file, &out).map_err(|e| format!("Could not save the voice-over next to the original: {e}"))?;
    Ok(Stored { bytes: None, path: Some(out) })
}

// -------------------------------------------------------------------- turn

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    match channel {
        "chat:voiceOver" => {
            if args.len() != 1 {
                return Err("Invalid voice over request: expected one request object".into());
            }
            voice_over_turn(ctx, &args[0]).await
        }
        _ => Err(format!("unknown channel {channel}")),
    }
}

/// `chat:voiceOver({ sessionId, path, prompt?, params })`.
pub async fn voice_over_turn(ctx: &Ctx, opts: &Value) -> Result<Value, String> {
    let session_id = opts.get("sessionId").and_then(Value::as_str).unwrap_or_default().to_string();
    let path = opts.get("path").and_then(Value::as_str).unwrap_or_default().trim().to_string();
    if path.is_empty() {
        return Err("Attach a video (or a recording) to put a voice over.".into());
    }
    let typed = opts.get("prompt").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    if typed.as_deref().is_some_and(|t| t.chars().count() > MAX_SCRIPT) {
        return Err(format!("That script is too long for one voice over (over {MAX_SCRIPT} characters)."));
    }
    let say = |event: Value| ctx.hub.publish("agent:event", event, false);
    let fail = |message: &str| say(json!({ "type": "error", "sessionId": session_id, "message": message }));
    let store_of = ctx.sessions_of(&session_id);
    let (st, id) = (store_of.clone(), session_id.clone());
    let session = tokio::task::spawn_blocking(move || st.get(&id)).await.map_err(|e| e.to_string())?;
    let Some(mut session) = session else {
        fail("That chat no longer exists.");
        return Ok(Value::Null);
    };
    if session.get("chatType").and_then(Value::as_str) != Some("voice") {
        return Err("Choose a voice chat before making a voice over.".into());
    }
    if crate::worktrees::execution_mode(&session) == "sandbox" {
        return Err("Voice over is unsupported in sandbox sessions. No host fallback.".into());
    }
    // Only a file attached to this chat is read: the engine is reachable from other apps.
    let attached = session
        .get("attachedPaths")
        .and_then(Value::as_array)
        .is_some_and(|l| l.iter().any(|x| x.as_str() == Some(path.as_str())));
    if !attached {
        return Err("Attach the video to this chat first.".into());
    }
    let file = PathBuf::from(&path);
    let meta = std::fs::metadata(&file).map_err(|_| format!("{path} is not there any more. Attach it again."))?;
    if !meta.is_file() {
        return Err("Attach a video file, not a folder.".into());
    }
    if meta.len() > MAX_INPUT_BYTES {
        return Err(format!(
            "That file is {} MB. Voice over takes videos up to {} MB.",
            meta.len() / 1_000_000,
            MAX_INPUT_BYTES / 1_000_000
        ));
    }
    let Some(ffmpeg) = ctx.voice_packs.ffmpeg() else {
        return Err("Voice over needs ffmpeg and this computer has none. Get it in Settings > Voice downloads.".into());
    };
    let params = opts.get("params").cloned().unwrap_or(json!({}));
    let settings = settings_of(&params);
    // The language the voice speaks: the pick, or for Translate the language the message names, else what typed words are written in.
    let language = match settings.words {
        Words::Translate => {
            settings.target.clone().or_else(|| typed.as_deref().and_then(crate::voice_language::code_for_name))
        }
        Words::Mine => crate::voice_language::language_of(&params, typed.as_deref()),
        Words::Write => settings.target.clone(),
    };
    let settings = settings_of(&crate::voice_language::resolve(&params, language.as_deref()).await?);
    if settings.words == Words::Write && typed.is_none() && !ctx.voice_packs.installed("transcribe") {
        return Err("Write it needs the video's speech models or a few words about what to say. Type what the voice-over is about, or get the speech models in Settings > Voice downloads.".into());
    }
    let Some((cancel, _running)) = ctx.image_turns.claim(&session_id) else {
        fail("This chat is already making something.");
        return Ok(Value::Null);
    };
    let name = file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "video".into());
    let content = match &typed {
        Some(t) => format!("{t}\n\n{name}"),
        None => format!("Voice over {name}"),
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
            store_of.hold_incognito(&Arc::new(Mutex::new(session.clone())));
            Ok(session)
        } else {
            let (st, mut s) = (store_of.clone(), session);
            tokio::task::spawn_blocking(move || st.save_turn(&mut s, None).map(|_| s))
                .await
                .map_err(|e| e.to_string())?
        }
    };
    session = keep(session).await?;
    let on_label = |label: String| {
        say(json!({ "type": "image_status", "sessionId": session_id, "stage": "generating", "label": label }));
    };
    on_label("Looking at the video…".into());
    let started = std::time::Instant::now();
    let work = async {
        let listing = crate::voice_edit::text_of(&ffmpeg.bin, &["-hide_banner", "-i", &path_str(&file)]).await?;
        let probe = parse_probe(&listing);
        let total = probe.seconds.ok_or_else(|| format!("{name} is not a recording ffmpeg can read."))?;
        if !probe.audio && !probe.video {
            return Err(format!("{name} has no sound or picture to work with."));
        }
        if total > MAX_SECONDS {
            return Err(format!(
                "{name} is {} long. Voice over takes up to {} hours; trim it first.",
                clock(total),
                MAX_SECONDS / 3600.0
            ));
        }
        let script =
            script_for(ctx, &session, &session_id, &file, &probe, typed.as_deref(), &settings, &ffmpeg, &on_label)
                .await?;
        let codec = video_codec(&listing);
        let trimmer = Trimmer { ctx, session: &session, session_id: &session_id };
        let made = make(
            &ctx.voice_packs,
            &ffmpeg,
            &file,
            &probe,
            codec.as_deref(),
            script.lines,
            &settings,
            Some(&trimmer),
            &on_label,
        )
        .await?;
        let stored = store(&made, &file)?;
        Ok::<_, String>((made, stored, script.from))
    };
    let done = tokio::select! {
        r = work => Some(r),
        _ = cancel.cancelled() => None,
    };
    let stopped = done.is_none() || cancel.is_cancelled();
    let (reply, ending) = match done {
        Some(Ok((made, stored, from))) if !stopped => {
            let mut reply =
                reply(&name, &made, &stored, &settings, from, started.elapsed().as_millis() as u64, nekko_js::now_ms());
            crate::voice_over_redo::keep_takes(&mut reply, &made, &settings, &ffmpeg, &file).await;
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
        eprintln!("nekkod: could not save a voice over: {e}");
    }
    say(ending);
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(s: f64, e: f64, t: &str) -> Line {
        Line { want: Some((s, e)), text: t.into() }
    }

    #[test]
    fn settings_read_with_the_panels_defaults() {
        let d = settings_of(&json!({}));
        assert_eq!((d.words, d.original, d.subtitles), (Words::Write, Original::Lower, Subtitles::Soft));
        let s = settings_of(
            &json!({ "script": "mine", "originalSound": "mute", "subtitles": false, "speed": 1.1, "voiceId": "kokoro:bf_emma", "format": "m4a", "transcribeLanguage": "de" }),
        );
        assert_eq!((s.words, s.original, s.subtitles, s.speed), (Words::Mine, Original::Mute, Subtitles::Off, 1.1));
        // Chats saved before the choice had a switch; the four choices are strings.
        let mode = |v: Value| Subtitles::of(Some(&v));
        assert_eq!(
            (mode(json!(true)), mode(json!("file")), mode(json!("soft")), mode(json!("burned"))),
            (Subtitles::Soft, Subtitles::File, Subtitles::Soft, Subtitles::Burned)
        );
        assert_eq!(mode(json!("off")), Subtitles::Off);
        assert_eq!((s.voice.as_deref(), s.format, s.language.as_deref()), (Some("kokoro:bf_emma"), "m4a", Some("de")));
        assert_eq!(settings_of(&json!({ "script": "translate", "originalSound": "keep" })).words, Words::Translate);
        assert_eq!(settings_of(&json!({ "transcribeLanguage": "--x" })).language, None);
    }

    #[test]
    fn runs_long_is_read_with_ask_me_as_the_default() {
        let s = |v: Value| settings_of(&v);
        assert_eq!(s(json!({})).runs_long, RunsLong::Ask);
        for (word, want) in
            [("ask", RunsLong::Ask), ("speed", RunsLong::Speed), ("trim", RunsLong::Trim), ("over", RunsLong::Over)]
        {
            assert_eq!(s(json!({ "runsLong": word })).runs_long, want);
            assert_eq!(want.word(), word);
        }
        assert_eq!(s(json!({ "runsLong": "nonsense" })).runs_long, RunsLong::Ask);
        let fast = s(json!({ "runsLong": "over", "fastLines": [1, 3] }));
        assert_eq!((fast.cap(0), fast.cap(1), fast.cap(3)), (MAX_TEMPO, FAST_TEMPO, FAST_TEMPO));
        assert_eq!(s(json!({ "runsLong": "speed" })).cap(0), FAST_TEMPO);
        assert_eq!(s(json!({ "voiceLanguage": "fr" })).target.as_deref(), Some("fr"));
        assert_eq!(s(json!({ "voiceLanguage": "auto" })).target, None);
    }

    #[test]
    fn speeding_up_goes_past_the_usual_limit_only_for_a_line_that_would_run_long() {
        let lines = [line(0.0, 4.0, "a"), line(6.0, 10.0, "b")];
        // 9 s of speech in a 4 s slot with 6 s of room: 1.25x gives 7.2 s, over the room.
        let usual = place_capped(&lines, &[9.0, 2.0], 20.0, &|_| MAX_TEMPO);
        assert!(!usual[0].fits() && (usual[0].tempo - MAX_TEMPO).abs() < 1e-9, "{usual:?}");
        let fast = place_capped(&lines, &[9.0, 2.0], 20.0, &|i| if i == 0 { FAST_TEMPO } else { MAX_TEMPO });
        assert!(fast[0].fits() && fast[0].tempo > MAX_TEMPO && fast[0].tempo <= FAST_TEMPO, "{fast:?}");
        // Beyond even that it still runs long and is listed.
        let hopeless = place_capped(&lines, &[20.0, 2.0], 20.0, &|_| FAST_TEMPO);
        assert!(!hopeless[0].fits() && (hopeless[0].tempo - FAST_TEMPO).abs() < 1e-9);
        // A line that fits is never sped past the usual range.
        let ok = place_capped(&lines, &[3.0, 2.0], 20.0, &|_| FAST_TEMPO);
        assert!(ok[0].tempo <= MAX_TEMPO);
    }

    #[test]
    fn untimed_speed_permission_is_per_line() {
        let lines = [Line { want: None, text: "a".into() }, Line { want: None, text: "b".into() }];
        let placed = place_capped(&lines, &[10.0, 10.0], 10.0, &|i| if i == 0 { FAST_TEMPO } else { MAX_TEMPO });
        assert!((placed[0].tempo - FAST_TEMPO).abs() < 1e-8);
        assert!(placed[1].tempo <= MAX_TEMPO);
    }

    #[test]
    fn shortening_asks_for_a_share_of_each_lines_length() {
        // 9 s of speech with 6 s of room at the fastest usual pace: about three quarters can stay.
        let k = keep_share(9.0, 7.2, 1.2, MAX_TEMPO);
        assert!((0.7..0.8).contains(&k), "{k}");
        assert_eq!(keep_share(1.0, 5.0, 0.0, MAX_TEMPO), 0.95);
        assert_eq!(keep_share(100.0, 1.0, 0.9, MAX_TEMPO), 0.25);
        let p = shorten_prompt(&["One two three four five six.", "Seven."], &[0.5, 0.8]);
        assert!(
            p.contains("1. [at most 50% of its length] One two") && p.contains("2. [at most 80% of its length] Seven."),
            "{p}"
        );
        assert!(p.contains("exactly 2 lines") && p.contains("its language"), "{p}");
    }

    #[test]
    fn translate_names_the_picked_language_and_carries_a_typed_note() {
        let lines = [line(0.0, 3.0, "Hello there.")];
        let p = translate_prompt_with("Japanese", Some("keep the product names"), &lines, 0, 1);
        assert!(p.contains("into Japanese. A note on how to translate: keep the product names"), "{p}");
        assert!(!translate_prompt_with("Japanese", None, &lines, 0, 1).contains("A note"));
        assert_eq!(crate::voice_language::name_of("ja"), "Japanese");
    }

    #[test]
    fn typed_words_become_lines_without_markdown() {
        let l = untimed_lines("# Models\n\nThis is **the Models page**. Pick one.\n\n- fast\n- local");
        assert!(l.iter().all(|x| x.want.is_none()));
        let all = l.iter().map(|x| x.text.as_str()).collect::<Vec<_>>().join(" ");
        assert!(all.contains("This is the Models page. Pick one."), "{all}");
        assert!(!all.contains("**"));
        assert!(untimed_lines("```\ncode only\n```").iter().all(|l| l.text.contains("code")));
        assert!(untimed_lines("   ").is_empty());
    }

    #[test]
    fn a_timed_line_that_fits_is_sped_to_its_slot_within_the_limits() {
        let lines = [line(0.0, 4.0, "a"), line(10.0, 12.0, "b")];
        // 5 s of speech in a 4 s slot: 1.25x is the most, and 4 s * 1.25 = 5 s fits exactly.
        let p = place(&lines, &[5.0, 2.0], 20.0);
        assert!((p[0].tempo - 1.25).abs() < 1e-9 && (p[0].len - 4.0).abs() < 1e-9, "{p:?}");
        assert!(p[0].fits() && p[0].late == 0.0);
        // 2 s of speech in a 2 s slot is left alone; 1 s in a 4 s slot slows to 0.85x only.
        assert!((p[1].tempo - 1.0).abs() < 1e-9 && p[1].start == 10.0);
        let slow = place(&[line(0.0, 4.0, "a")], &[1.0], 20.0);
        assert_eq!(slow[0].tempo, MIN_TEMPO);
        assert!((slow[0].len - 1.0 / 0.85).abs() < 1e-9);
    }

    #[test]
    fn a_line_may_use_the_gap_before_the_next_one_before_it_is_called_too_long() {
        // 6 s of speech in a 4 s slot, but the next line starts at 8: 6 / 1.25 = 4.8 s fits before it.
        let lines = [line(0.0, 4.0, "a"), line(8.0, 10.0, "b")];
        let p = place(&lines, &[6.0, 2.0], 20.0);
        assert!((p[0].tempo - 1.25).abs() < 1e-9);
        assert!(p[0].fits(), "{p:?}");
        // A tighter next start: 6 s cannot fit before 4.5 even at 1.25x.
        let tight = [line(0.0, 4.0, "a"), line(4.5, 6.0, "b")];
        let t = place(&tight, &[6.0, 1.5], 20.0);
        assert!(!t[0].fits() && t[0].over > 0.2, "{t:?}");
        // It pushes the next line later, and that line says so.
        assert!(t[1].start > 4.5 && t[1].late > 0.0, "{t:?}");
    }

    #[test]
    fn lines_past_the_end_are_cut_and_reported() {
        let lines = [line(0.0, 3.0, "a"), line(9.0, 12.0, "b")];
        let p = place(&lines, &[3.0, 3.0], 10.0);
        assert!(p[0].fits() && !p[1].fits() && p[1].cut, "{p:?}");
    }

    #[test]
    fn untimed_lines_follow_each_other_and_speed_up_to_fit_the_video() {
        let lines: Vec<Line> = ["a", "b", "c"].iter().map(|t| Line { want: None, text: (*t).into() }).collect();
        let p = place(&lines, &[2.0, 2.0, 2.0], 60.0);
        assert_eq!(p[0].start, 0.0);
        assert!((p[1].start - 2.25).abs() < 1e-9 && p[1].tempo == 1.0);
        // 6.5 s of speech in a 6 s video: 1.083x.
        let tight = place(&lines, &[2.0, 2.0, 2.0], 6.0);
        assert!(tight[0].tempo > 1.08 && tight[0].tempo < 1.09 && tight.iter().all(Placed::fits), "{tight:?}");
        // Far too long: 1.25x at most, and what is left over is cut.
        let long = place(&lines, &[10.0, 10.0, 10.0], 12.0);
        assert!(long.iter().all(|x| x.tempo == MAX_TEMPO) && long[2].cut && !long[0].cut, "{long:?}");
        assert!(place(&[], &[], 5.0).is_empty());
    }

    #[test]
    fn the_voice_track_has_each_clip_at_its_start() {
        let clip = |v: i16, n: usize| Pcm { rate: 1000, channels: 1, samples: vec![v; n] };
        let placed = [
            Placed { start: 0.5, len: 0.2, tempo: 1.0, late: 0.0, over: 0.0, cut: false },
            Placed { start: 1.0, len: 0.1, tempo: 1.0, late: 0.0, over: 0.0, cut: false },
        ];
        let t = assemble(&[clip(7, 200), clip(9, 100)], &placed).unwrap();
        assert_eq!(t.samples.len(), 1100);
        assert_eq!((t.samples[499], t.samples[500], t.samples[699], t.samples[700], t.samples[1000]), (0, 7, 7, 0, 9));
        let other = Pcm { rate: 2000, channels: 1, samples: vec![1] };
        assert!(assemble(&[clip(1, 1), other], &placed).is_err());
        assert!(assemble(&[], &[]).is_err());
    }

    #[test]
    fn subtitles_are_timed_where_the_lines_are_spoken() {
        let lines = [line(0.0, 4.0, "Hello there."), line(10.0, 12.0, "Gone.")];
        let placed = [
            Placed { start: 0.0, len: 2.5, tempo: 1.0, late: 0.0, over: 0.0, cut: false },
            Placed { start: 11.0, len: 3.0, tempo: 1.0, late: 1.0, over: 0.0, cut: true },
        ];
        let srt = srt_of(&lines, &placed);
        assert_eq!(srt, "1\n00:00:00,000 --> 00:00:02,500\nHello there.\n\n");
    }

    #[test]
    fn numbered_replies_are_read_back_by_number() {
        let r = "Here you go:\n1. First **line**.\n2) \"Second\n   line continues.\"\n3: Third.";
        assert_eq!(
            parse_numbered(r, 3).unwrap(),
            ["First **line**.", "Second line continues.", "Third."].map(String::from)
        );
        assert!(parse_numbered("1. only one", 2).is_none());
        assert!(parse_numbered("no numbers", 1).is_none());
        assert!(parse_numbered("1. a\n2. ", 2).is_none());
        // A later batch is numbered from where it starts, and a stray number outside the batch is ignored.
        assert_eq!(parse_numbered("1. x\n9. stray\n2. y", 2).unwrap(), ["x", "y"].map(String::from));
    }

    #[test]
    fn prompts_carry_the_stretches_and_what_was_asked() {
        let lines = [line(0.0, 9.0, "This is the models page."), line(9.0, 21.0, "Voice models live elsewhere.")];
        let p = write_prompt(Some("Explain it to a first-time user"), &lines, 0, 2);
        assert!(p.contains("1. [0:00-0:09, about 23 words] This is the models page."), "{p}");
        assert!(p.contains("2. [0:09-0:21, about 31 words]") && p.contains("first-time user"), "{p}");
        assert!(p.contains("exactly 2 lines"));
        let none = write_prompt(None, &lines[..1], 30, 1);
        assert!(
            none.starts_with("You write the spoken voice-over for a video. Here is") && none.contains("31. ["),
            "{none}"
        );
        let t = translate_prompt("French", &lines, 0, 2);
        assert!(t.contains("into French") && t.contains("1. This is the models page.") && !t.contains("[0:00"), "{t}");
        assert!(
            brief_prompt("Say hello", 48.0).contains("0:48 long")
                && brief_prompt("x", 48.0).contains("about 112 words")
        );
    }

    #[test]
    fn the_mix_follows_the_original_sound_setting() {
        let tail = "loudnorm=I=-14";
        let lower = mix_graph(Original::Lower, true, 48.0, tail);
        assert!(
            lower.contains("apad=whole_dur=48.000,asplit=2[v][k]")
                && lower.contains("[o][k]sidechaincompress=threshold=0.02:ratio=10"),
            "{lower}"
        );
        assert!(
            lower.contains("[d][v]amix=inputs=2:duration=first:normalize=0") && lower.ends_with("[m]loudnorm=I=-14[a]"),
            "{lower}"
        );
        let keep = mix_graph(Original::Keep, true, 48.0, tail);
        assert!(keep.contains("[o][v]amix=inputs=2:duration=first") && !keep.contains("sidechain"), "{keep}");
        for g in [mix_graph(Original::Mute, true, 48.0, tail), mix_graph(Original::Lower, false, 48.0, tail)] {
            assert!(!g.contains("[0:a") && !g.contains("amix"), "{g}");
            assert!(g.contains("apad=whole_dur=48.000,atrim=duration=48.000[m]"), "{g}");
        }
        assert_eq!(required_filters(Original::Mute, true), ["aresample", "aformat", "apad", "atrim", "loudnorm"]);
        assert!(required_filters(Original::Lower, true).contains(&"sidechaincompress"));
        assert!(!required_filters(Original::Lower, false).contains(&"amix"));
        assert!(
            required_filters(Original::Keep, true).contains(&"amix")
                && !required_filters(Original::Keep, true).contains(&"asplit")
        );
    }

    #[test]
    fn loudness_steps_measure_then_apply() {
        assert_eq!(tail_of(-14.0, None), "loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json");
        let m = crate::voice_edit::Measured {
            input_i: -20.0,
            input_tp: -3.0,
            input_lra: 4.0,
            input_thresh: -30.0,
            output_i: None,
            offset: 0.5,
        };
        let t = tail_of(-14.0, Some(&m));
        assert!(t.contains("measured_I=-20") && t.contains("linear=true") && t.ends_with(",aresample=48000"), "{t}");
    }

    #[test]
    fn a_picture_is_copied_unless_its_codec_cannot_go_in_the_container() {
        assert!(
            can_copy("h264", "mp4") && can_copy("hevc", "mov") && !can_copy("vp9", "mp4") && can_copy("vp9", "mkv")
        );
        let mac = " V....D h264_videotoolbox    VideoToolbox H.264 Encoder\n V....D libopenh264   OpenH264\n";
        assert_eq!(video_args(Some("h264"), "mp4", mac).unwrap(), (vec!["-c:v".to_string(), "copy".into()], None));
        assert_eq!(video_args(None, "mp4", mac).unwrap().1, None);
        let (a, enc) = video_args(Some("vp9"), "mp4", mac).unwrap();
        assert_eq!(enc, Some("h264_videotoolbox"));
        assert_eq!(a.join(" "), "-c:v h264_videotoolbox -b:v 6M -pix_fmt yuv420p");
        let x264 = " V....D libx264   H.264\n V....D libopenh264   OpenH264\n";
        assert!(video_args(Some("vp9"), "mov", x264).unwrap().0.join(" ").contains("-crf 20"));
        assert!(video_args(Some("vp9"), "mp4", " A....D aac  AAC\n").is_err());
        // Matroska takes anything as it is.
        assert_eq!(video_args(Some("vp9"), "mkv", "").unwrap().1, None);
    }

    #[test]
    fn the_picture_codec_is_read_from_the_probe() {
        let err = "  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p, 1920x1080\n  Stream #0:1: Audio: aac\n";
        assert_eq!(video_codec(err).as_deref(), Some("h264"));
        let art = "  Stream #0:1: Video: mjpeg, 600x600 (attached pic)\n";
        assert_eq!(video_codec(art), None);
        assert_eq!(video_codec("  Stream #0:0: Video: vp9, yuv420p\n").as_deref(), Some("vp9"));
        assert_eq!(video_codec("nothing"), None);
    }

    #[test]
    fn a_video_keeps_its_picture_and_gets_soft_subtitles() {
        let (input, voice, srt, out) =
            (Path::new("/in.mp4"), Path::new("/v.wav"), Path::new("/s.srt"), Path::new("/o.mp4"));
        let copy = ["-c:v".to_string(), "copy".to_string()];
        let w = |container, srt, video: Option<&[String]>| {
            write_args(&Write {
                input,
                voice,
                srt,
                burn: None,
                out,
                graph: "G",
                video,
                container,
                audio: &["-c:a", "aac", "-b:a", "160k"],
            })
            .join(" ")
        };
        let a = w("mp4", Some(srt), Some(&copy));
        assert!(a.contains("-i /in.mp4 -i /v.wav -i /s.srt -filter_complex G -map 0:v:0 -c:v copy -map [a] -c:a aac -b:a 160k -map 2:0 -c:s mov_text"), "{a}");
        assert!(a.ends_with("/o.mp4") && a.contains("-progress pipe:1"), "{a}");
        assert!(w("mkv", Some(srt), Some(&copy)).contains("-c:s srt"));
        let plain = w("mp4", None, Some(&copy));
        assert!(!plain.contains("-c:s") && !plain.contains("2:0"), "{plain}");
        // A recording has no picture to hold subtitles: the SRT file is the only copy.
        let audio = w("mp3", Some(srt), None);
        assert!(
            audio.contains("-vn") && !audio.contains("0:v") && !audio.contains("-c:s") && !audio.contains("/s.srt"),
            "{audio}"
        );
        // Burned in: the picture is encoded through the subtitles filter, and there is no soft track.
        let enc = h264_args("h264_videotoolbox");
        let burned = write_args(&Write {
            input,
            voice,
            srt: None,
            burn: Some(srt),
            out,
            graph: "G",
            video: Some(&enc),
            container: "mp4",
            audio: &["-c:a", "aac"],
        })
        .join(" ");
        assert!(
            burned.contains("-map 0:v:0 -c:v h264_videotoolbox -b:v 6M -pix_fmt yuv420p -vf subtitles=filename=/s.srt:force_style=Fontsize=18\\,Bold=1")
                && !burned.contains("-c:s") && !burned.contains("2:0") && !burned.contains("-i /s.srt"),
            "{burned}"
        );
        let m = measure_args(input, voice, "G").join(" ");
        assert!(m.ends_with("-filter_complex G -map [a] -f null -"), "{m}");
    }

    #[test]
    fn a_path_in_the_subtitles_filter_survives_both_levels_of_escaping() {
        let plain = subtitles_filter("/tmp/a/voice-over.srt", false);
        assert!(
            plain.starts_with("subtitles=filename=/tmp/a/voice-over.srt:force_style=Fontsize=18\\,Bold=1\\,"),
            "{plain}"
        );
        // Space, quote, colon, comma, brackets, semicolon, equals and backslash in a folder name.
        let odd = subtitles_filter("/tmp/it's: [a],b;c=d\\e/x.srt", false);
        assert!(odd.starts_with("subtitles=filename=/tmp/it\\\\\\'s\\\\: \\[a\\]\\,b\\;c=d\\\\\\\\e/x.srt:"), "{odd}");
        // Windows: slashes, and the drive's colon escaped.
        let win = subtitles_filter("C:\\Users\\Me\\AppData\\voice-over.srt", true);
        assert!(win.starts_with("subtitles=filename=C\\\\:/Users/Me/AppData/voice-over.srt:"), "{win}");
        // No bare comma, so the graph keeps this as one filter.
        assert!(!win.replace("\\,", "").contains(','));
    }

    #[test]
    fn clips_are_brought_to_mono_24k_at_a_tempo() {
        let plain = normalize_args(Path::new("/a.m4a"), Path::new("/b.wav"), 1.0).join(" ");
        assert!(plain.contains("-ar 24000 -ac 1 -c:a pcm_s16le /b.wav") && !plain.contains("atempo"), "{plain}");
        let fast = normalize_args(Path::new("/a.wav"), Path::new("/b.wav"), 1.25).join(" ");
        assert!(fast.contains("-af atempo=1.2500"), "{fast}");
    }

    fn made(lines: Vec<(Line, Placed)>, srt: Option<&str>) -> Made {
        Made {
            file: PathBuf::from("/x"),
            format: "mp4",
            video: true,
            seconds: 48.04,
            srt: srt.map(String::from),
            subtitles: Subtitles::Soft,
            subtitle_note: None,
            lines,
            clips: Vec::new(),
            engine: "kokoro",
            encoder: None,
            target_lufs: -14.0,
            after_lufs: Some(-14.03),
            long_note: None,
            _dir: tempfile::tempdir().unwrap(),
        }
    }

    #[test]
    fn the_reply_is_the_video_the_srt_and_what_did_not_fit() {
        let ok = Placed { start: 0.0, len: 4.0, tempo: 1.25, late: 0.0, over: 0.0, cut: false };
        let long = Placed { start: 9.0, len: 7.0, tempo: 1.25, late: 1.5, over: 2.0, cut: false };
        let m = made(vec![(line(0.0, 4.0, "One."), ok), (line(9.0, 12.0, "Two."), long)], Some("1\n"));
        let s = settings_of(&json!({ "script": "mine", "originalSound": "lower" }));
        let r = reply(
            "models-page-demo.mp4",
            &m,
            &Stored { bytes: Some(b"mp4".to_vec()), path: None },
            &s,
            From::Speech,
            900,
            1000,
        );
        assert_eq!(r["audio"][0]["src"], "data:video/mp4;base64,bXA0");
        assert_eq!(r["audio"][0]["name"], "models-page-demo (voice over).mp4");
        let v = &r["voiceOver"];
        assert_eq!(
            (v["timing"].as_str(), v["from"].as_str(), v["original"].as_str()),
            (Some("matched"), Some("speech"), Some("lower"))
        );
        assert_eq!(v["voiceId"], "kokoro:af_heart");
        assert_eq!(v["didNotFit"], json!([{ "line": 2, "start": 9.0, "text": "Two.", "over": 2.0, "cut": false }]));
        assert_eq!(v["lines"][1]["late"], 1.5);
        assert!(v["lines"][0].get("late").is_none());
        assert_eq!(v["files"][0]["name"], "models-page-demo (voice over).srt");
        assert!(v["files"][0]["src"].as_str().unwrap().starts_with("data:application/x-subrip;charset=utf-8;base64,"));
        assert_eq!(v["afterLufs"], -14.0);
        assert_eq!(v["path"], Value::Null);
        // Saved beside the source: no inline file, a path instead.
        let saved = reply(
            "a.mp4",
            &m,
            &Stored { bytes: None, path: Some(PathBuf::from("/v/a - voice over.mp4")) },
            &s,
            From::Typed,
            1,
            2,
        );
        assert!(saved.get("audio").is_none() && saved["voiceOver"]["path"] == "/v/a - voice over.mp4");
        assert_eq!(failure(true, "", 1)["content"], "Stopped before the voice-over was finished.");
        assert_eq!(failure(false, "no ffmpeg", 1)["error"], true);
    }

    #[test]
    fn the_inline_limit_decides_between_the_chat_and_a_file_beside_the_source() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("clip.mp4");
        std::fs::write(&src, b"x").unwrap();
        let mut m = made(Vec::new(), None);
        m.file = dir.path().join("out.mp4");
        std::fs::write(&m.file, b"small").unwrap();
        let s = store(&m, &src).unwrap();
        assert_eq!(s.bytes.as_deref(), Some(&b"small"[..]));
        assert!(s.path.is_none());
    }
}
