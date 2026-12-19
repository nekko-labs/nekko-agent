//! Redo per line of a voice over, with versions (spec/chat/chat-modes-and-configurations.md).
//!
//! A voice over keeps each line's own recording, at its natural pace, beside
//! the finished file: `voiceOver.lines[i].versions` (each: its words, voice,
//! speed, `natural` seconds and the take, encoded M4A where an encoder exists)
//! and `version`, the one in the mix. Redoing a line speaks only that line
//! again (words, voice and speed can change) and adds a version; switching
//! makes another one the active one. Either way the lines are placed again from
//! their natural lengths, so a longer line pushes the next one later as it did
//! the first time, every line is fitted at its place, and the file is mixed
//! with the original again (the picture is copied or re-encoded as before).
//! Redo all speaks every line again with one voice and speed.
//!
//! Storage: a take is the line at its natural pace, never the fitted one, so a
//! changed neighbour never means stretching a stretched clip, and an untouched
//! line's stored audio is decoded, never re-encoded. A reply with lines holds
//! its output plus about one compact take per line and version, under the same
//! 96 MB cap as Narrate's parts (`voice_redo::trim_versions` drops the oldest
//! inactive versions first). A first voice over that would not fit keeps no
//! takes (no Redo, nothing else changes).
//!
//! Channels: `chat:voiceOverRedo`, `chat:voiceOverRedoAll` and
//! `chat:voiceOverVersion`, desktop only like `chat:voiceOver`: they read the
//! video on this computer.

use crate::routes::Ctx;
use crate::voice_over::{Line, Made, Settings, Stored, settings_of};
use crate::voice_packs::Ffmpeg;
use crate::voice_redo::{
    MAX_REPLY_AUDIO, active, data_bytes, data_url, decode_audio, reply_audio_bytes, sub, trim_versions,
};
use crate::voice_turns::{Pcm, encode, mime_of, resample, speakable, write_wav};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

pub const CHANNELS: &[&str] =
    &["chat:voiceOverRedo", "chat:voiceOverRedoAll", "chat:voiceOverVersion", "chat:voiceOverFit"];

/// The longest line's words a redo may be given, in characters.
const MAX_LINE_TEXT: usize = 2_000;
/// Takes are spoken and kept at this rate (the mix works on mono 24 kHz).
const RATE: u32 = 24_000;

fn voice_id_of(engine: &str, voice: Option<&str>) -> Option<String> {
    match (engine, voice) {
        ("kokoro", None) => Some(crate::voice_packs::DEFAULT_KOKORO.to_string()),
        (_, v) => v.map(str::to_string),
    }
}

/// A first voice over's lines as version 1 each (their own take, encoded), and
/// where the source is, when the whole reply fits under the cap. Without them
/// the reply simply has no Redo.
pub async fn keep_takes(reply: &mut Value, made: &Made, s: &Settings, ffmpeg: &Ffmpeg, source: &Path) {
    let Ok(dir) = tempfile::tempdir() else { return };
    let mut takes = Vec::with_capacity(made.clips.len());
    for (i, clip) in made.clips.iter().enumerate() {
        let (bytes, format) = encode(&write_wav(clip), "m4a", &sub(dir.path(), &format!("l{i}")), Some(ffmpeg)).await;
        takes.push((bytes, format));
    }
    if takes.len() != made.lines.len() {
        return;
    }
    let voice = crate::voice_over::voice_id_of(made, s);
    let at = reply["createdAt"].clone();
    let Some(lines) = reply["voiceOver"]["lines"].as_array_mut() else { return };
    for ((line, (bytes, format)), clip) in lines.iter_mut().zip(takes).zip(&made.clips) {
        line["version"] = json!(1);
        line["versions"] = json!([{
            "n": 1, "text": line["text"], "voiceId": voice, "speed": s.speed, "engine": made.engine,
            "src": data_url(&bytes, format), "mime": mime_of(format), "at": at,
            "natural": crate::voice_over::round2(crate::voice_over::seconds_of(clip)),
        }]);
    }
    if reply_audio_bytes(reply) > MAX_REPLY_AUDIO {
        if let Some(lines) = reply["voiceOver"]["lines"].as_array_mut() {
            for line in lines {
                if let Some(o) = line.as_object_mut() {
                    o.remove("versions");
                    o.remove("version");
                }
            }
        }
        return;
    }
    reply["voiceOver"]["sourcePath"] = json!(source.to_string_lossy());
}

/// A kept take as samples at the mix's rate.
async fn decode_take(version: &Value, dir: &Path, ffmpeg: &Ffmpeg) -> Result<Pcm, String> {
    let bytes = version["src"].as_str().and_then(data_bytes).ok_or("A kept line recording could not be read.")?;
    let pcm = decode_audio(&bytes, version["mime"].as_str().unwrap_or("audio/wav"), dir, Some(ffmpeg)).await?;
    Ok(resample(&pcm, RATE))
}

/// The lines as they are now: each one's words from its active version, and when it should start.
pub fn lines_of(meta: &Value) -> Vec<Line> {
    meta["lines"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|l| {
            let text = active(l).and_then(|v| v["text"].as_str()).or(l["text"].as_str()).unwrap_or_default();
            let want = l["want"].as_array().and_then(|w| Some((w.first()?.as_f64()?, w.get(1)?.as_f64()?)));
            Line { want, text: text.to_string() }
        })
        .collect()
}

/// The settings a voice over was made with, back from what its reply recorded.
fn settings_from(meta: &Value) -> Settings {
    // A burn this ffmpeg could not do was recorded as soft with a note: ask for the burn again.
    let subtitles = if meta["subtitleNote"].is_string() {
        json!("burned")
    } else {
        meta.get("subtitleMode").cloned().unwrap_or_else(|| meta["subtitles"].clone())
    };
    settings_of(&json!({
        "script": meta["words"], "originalSound": meta["original"], "subtitles": subtitles,
        "speed": meta["speed"], "voiceId": meta["voiceId"], "format": meta["format"],
        "runsLong": meta["runsLong"], "fastLines": meta["fastLines"], "voiceLanguage": meta["language"],
    }))
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    if args.len() != 1 {
        return Err("Invalid request: expected one request object".into());
    }
    match channel {
        "chat:voiceOverRedo" => change(ctx, &args[0], Change::Redo).await,
        "chat:voiceOverRedoAll" => change(ctx, &args[0], Change::RedoAll).await,
        "chat:voiceOverVersion" => change(ctx, &args[0], Change::Version).await,
        "chat:voiceOverFit" => change(ctx, &args[0], Change::Fit).await,
        _ => Err(format!("unknown channel {channel}")),
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Change {
    Redo,
    RedoAll,
    Version,
    /// A fix for lines that run long (`fix`: `trim`, `speed` or `over`), from an "Ask me" reply.
    Fit,
}

fn is_output_path(p: &Path, source: &Path, format: &str) -> bool {
    p.parent() == source.parent()
        && p.extension().and_then(|e| e.to_str()) == Some(format)
        && p.file_stem().zip(source.file_stem()).is_some_and(|(a, b)| {
            let stem = a.to_string_lossy();
            let prefix = format!("{} - voice over", b.to_string_lossy());
            stem.strip_prefix(&prefix).is_some_and(|suffix| {
                suffix.is_empty()
                    || suffix
                        .strip_prefix(' ')
                        .is_some_and(|n| n.parse::<u32>().is_ok_and(|number| number >= 2 && number.to_string() == n))
            })
        })
}

/// Write the finished file: in the chat when small, else beside the source (over the earlier redo's file when there is one).
fn keep_file(made: &Made, source: &Path, earlier: Option<&str>) -> Result<Stored, String> {
    let size = std::fs::metadata(&made.file).map(|m| m.len()).unwrap_or(0) as usize;
    if size <= crate::voice_over::INLINE_LIMIT {
        return Ok(Stored { bytes: Some(std::fs::read(&made.file).map_err(|e| e.to_string())?), path: None });
    }
    // Only a file this voice over wrote beside its source is written over: a chat's saved path is never trusted further.
    let ours = earlier.map(PathBuf::from).filter(|p| is_output_path(p, source, made.format));
    let out =
        ours.unwrap_or_else(|| crate::voice_convert::sibling_name(source, "voice over", made.format, &|p| p.exists()));
    std::fs::copy(&made.file, &out).map_err(|e| format!("Could not save the voice-over next to the original: {e}"))?;
    Ok(Stored { bytes: None, path: Some(out) })
}

/// `chat:voiceOverRedo({ sessionId, messageId, line, voiceId?, speed?, text? })`,
/// `chat:voiceOverRedoAll({ sessionId, messageId, voiceId?, speed? })` and
/// `chat:voiceOverVersion({ sessionId, messageId, line, version })`. Each answers
/// with the updated message.
async fn change(ctx: &Ctx, opts: &Value, what: Change) -> Result<Value, String> {
    let session_id = opts.get("sessionId").and_then(Value::as_str).unwrap_or_default().to_string();
    let message_id = opts.get("messageId").and_then(Value::as_str).unwrap_or_default().to_string();
    let line = match what {
        Change::RedoAll | Change::Fit => 0,
        _ => opts.get("line").and_then(Value::as_u64).ok_or("Say which line.")? as usize,
    };
    let store = ctx.sessions_of(&session_id);
    let (st, id) = (store.clone(), session_id.clone());
    let mut session = tokio::task::spawn_blocking(move || st.get(&id))
        .await
        .map_err(|e| e.to_string())?
        .ok_or("That chat no longer exists.")?;
    if session.get("chatType").and_then(Value::as_str) != Some("voice") {
        return Err("Choose a voice chat first.".into());
    }
    if crate::worktrees::execution_mode(&session) == "sandbox" {
        return Err("Voice over is unsupported in sandbox sessions. No host fallback.".into());
    }
    let index = session["messages"]
        .as_array()
        .and_then(|l| l.iter().position(|m| m["id"] == message_id.as_str()))
        .ok_or("That reply is no longer in the chat.")?;
    let mut message = session["messages"][index].clone();
    if message["voiceOver"].is_null() {
        return Err("That reply is not a voice over.".into());
    }
    let kept = |l: &Value| l["versions"].as_array().is_some_and(|v| !v.is_empty());
    let count = message["voiceOver"]["lines"].as_array().map_or(0, Vec::len);
    if count == 0 || !message["voiceOver"]["lines"].as_array().is_some_and(|l| l.iter().all(kept)) {
        return Err("This voice over was made before lines kept their own recordings, so a line cannot be redone. Make it again to get one that can.".into());
    }
    if !matches!(what, Change::RedoAll | Change::Fit) && line >= count {
        return Err("That line is not in this voice over.".into());
    }
    let meta = message["voiceOver"].clone();
    // The lines that run long (0-based): those the reply lists, narrowed to `lines` when given.
    let long: Vec<usize> = if what == Change::Fit {
        let asked: Option<Vec<u64>> =
            opts.get("lines").and_then(Value::as_array).map(|l| l.iter().filter_map(Value::as_u64).collect());
        let accepted: Vec<u64> = meta["accepted"].as_array().into_iter().flatten().filter_map(Value::as_u64).collect();
        meta["didNotFit"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|m| m["line"].as_u64().and_then(|n| n.checked_sub(1)))
            .filter(|n| *n < count as u64)
            .filter(|n| !accepted.contains(n) && asked.as_ref().is_none_or(|a| a.contains(n)))
            .map(|n| n as usize)
            .collect()
    } else {
        Vec::new()
    };
    let fix = opts.get("fix").and_then(Value::as_str).unwrap_or_default();
    if what == Change::Fit {
        if !matches!(fix, "trim" | "speed" | "over") {
            return Err("Say how to fix it: trim, speed or over.".into());
        }
        if long.is_empty() {
            return Err("No line of this voice over runs long.".into());
        }
    }
    // Letting a line run over changes nothing in the file: it is only taken off the list.
    if what == Change::Fit && fix == "over" {
        let mut accepted: Vec<Value> = meta["accepted"].as_array().cloned().unwrap_or_default();
        accepted.extend(long.iter().map(|n| json!(n)));
        message["voiceOver"]["accepted"] = json!(accepted);
        session["messages"][index] = message.clone();
        if nekko_js::truthy(session.get("incognito")) {
            store.hold_incognito(&Arc::new(Mutex::new(session)));
        } else {
            let st = store.clone();
            tokio::task::spawn_blocking(move || st.save_turn(&mut session, None))
                .await
                .map_err(|e| e.to_string())??;
        }
        return Ok(message);
    }
    let source = PathBuf::from(meta["sourcePath"].as_str().ok_or("This voice over does not know its video any more.")?);
    // Only a file attached to this chat is read, as when it was made.
    let attached = session
        .get("attachedPaths")
        .and_then(Value::as_array)
        .is_some_and(|l| l.iter().any(|x| x.as_str().map(Path::new) == Some(source.as_path())));
    if !attached {
        return Err("Attach the video to this chat again first.".into());
    }
    if !source.is_file() {
        return Err(format!("{} is not there any more. Attach it again.", source.display()));
    }
    let Some(ffmpeg) = ctx.voice_packs.ffmpeg() else {
        return Err("Voice over needs ffmpeg and this computer has none. Get it in Settings > Voice downloads.".into());
    };
    let Some((cancel, _running)) = ctx.image_turns.claim(&session_id) else {
        return Err("This chat is already making something.".into());
    };
    let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    let now = nekko_js::now_ms();
    let mut settings = settings_from(&meta);
    // The voice and speed asked for: absent keeps each line's own; a voice key that is present (null for the default) is a choice.
    let asked_voice = opts.get("voiceId").map(|v| v.as_str().filter(|s| !s.trim().is_empty()).map(str::to_string));
    let asked_speed = opts.get("speed").and_then(Value::as_f64).filter(|s| s.is_finite()).map(|s| s.clamp(0.5, 2.0));
    let mut fresh: Vec<(usize, Pcm)> = Vec::new();
    match what {
        Change::Version => {
            let want = opts.get("version").and_then(Value::as_u64).ok_or("Say which version.")?;
            let has = message["voiceOver"]["lines"][line]["versions"]
                .as_array()
                .is_some_and(|l| l.iter().any(|v| v["n"].as_u64() == Some(want)));
            if !has {
                return Err("That version is no longer kept.".into());
            }
            message["voiceOver"]["lines"][line]["version"] = json!(want);
        }
        Change::Redo | Change::RedoAll | Change::Fit => {
            // Speed up only lets those lines go faster; Shorten asks the chat's model for shorter words and speaks them.
            let mut shorter: Vec<(usize, String)> = Vec::new();
            if what == Change::Fit && fix == "speed" {
                settings.fast_lines.extend(long.iter().copied());
            }
            if what == Change::Fit && fix == "trim" {
                let mut texts: Vec<String> = Vec::new();
                let mut shares = Vec::new();
                for &i in &long {
                    let l = &message["voiceOver"]["lines"][i];
                    let on = active(l).ok_or("This line has no recording kept.")?;
                    let (len, over) = (
                        l["end"].as_f64().unwrap_or(0.0) - l["start"].as_f64().unwrap_or(0.0),
                        meta["didNotFit"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .find(|m| m["line"].as_u64() == Some(i as u64 + 1))
                            .and_then(|m| m["over"].as_f64())
                            .unwrap_or(0.0),
                    );
                    texts.push(on["text"].as_str().unwrap_or_default().to_string());
                    shares.push(crate::voice_over::keep_share(
                        on["natural"].as_f64().unwrap_or(len),
                        len,
                        over,
                        settings.cap(i),
                    ));
                }
                let refs: Vec<&str> = texts.iter().map(String::as_str).collect();
                let words = tokio::select! {
                    r = crate::voice_over::shorten(ctx, &session, &session_id, &refs, &shares) => r,
                    _ = cancel.cancelled() => Err("Stopped before the lines were shortened.".to_string()),
                }?;
                shorter = long.iter().copied().zip(words).collect();
            }
            let targets: Vec<usize> = match what {
                Change::RedoAll => (0..count).collect(),
                Change::Fit => shorter.iter().map(|(i, _)| *i).collect(),
                _ => vec![line],
            };
            for &at in &targets {
                let current = message["voiceOver"]["lines"][at].clone();
                let on = active(&current).cloned().ok_or("This line has no recording kept.")?;
                let typed = if what == Change::Redo { opts.get("text").and_then(Value::as_str) } else { None };
                let text = match typed.map(str::trim).filter(|t| !t.is_empty()) {
                    _ if what == Change::Fit => {
                        shorter.iter().find(|(i, _)| *i == at).map(|(_, w)| w.clone()).unwrap_or_default()
                    }
                    Some(t) if t.chars().count() > MAX_LINE_TEXT => {
                        return Err(format!("That line is too long to redo (over {MAX_LINE_TEXT} characters)."));
                    }
                    Some(t) => speakable(t, false, false).into_iter().map(|p| p.text).collect::<Vec<_>>().join(" "),
                    None => on["text"].as_str().unwrap_or_default().to_string(),
                };
                if text.trim().is_empty() {
                    return Err("There is nothing to read aloud in that line.".into());
                }
                let line_settings = Settings {
                    voice: match &asked_voice {
                        Some(v) => v.clone(),
                        None => on["voiceId"].as_str().map(str::to_string),
                    },
                    speed: asked_speed.unwrap_or_else(|| on["speed"].as_f64().unwrap_or(settings.speed)),
                    ..settings.clone()
                };
                let speaker = crate::voice_over::Speaker::new(&ctx.voice_packs, &ffmpeg, &line_settings, dir.path())?;
                let pcm = tokio::select! {
                    r = speaker.say(&text, at) => r,
                    _ = cancel.cancelled() => Err("Stopped before the line was read again.".to_string()),
                }?;
                let (bytes, format) =
                    encode(&write_wav(&pcm), "m4a", &sub(dir.path(), &format!("k{at}")), Some(&ffmpeg)).await;
                let n = current["versions"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|v| v["n"].as_u64())
                    .max()
                    .unwrap_or(0)
                    + 1;
                let version = json!({
                    "n": n, "text": text,
                    "voiceId": voice_id_of(speaker.engine(), line_settings.voice.as_deref()),
                    "speed": line_settings.speed, "engine": speaker.engine(),
                    "src": data_url(&bytes, format), "mime": mime_of(format), "at": now,
                    "natural": crate::voice_over::round2(crate::voice_over::seconds_of(&pcm)),
                });
                let slot = &mut message["voiceOver"]["lines"][at];
                if let Some(list) = slot["versions"].as_array_mut() {
                    list.push(version);
                }
                slot["version"] = json!(n);
                fresh.push((at, pcm));
            }
            if what == Change::RedoAll {
                // The whole voice over now speaks in the voice and at the speed chosen.
                if let Some(v) = &asked_voice {
                    settings.voice.clone_from(v);
                }
                if let Some(sp) = asked_speed {
                    settings.speed = sp;
                }
            }
        }
    }

    // Put every line back in place from its natural length and mix again.
    let rebuilt = async {
        let name = source.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "video".into());
        let listing =
            crate::voice_edit::text_of(&ffmpeg.bin, &["-hide_banner", "-i", &crate::voice_over::path_str(&source)])
                .await?;
        let probe = crate::voice_edit::parse_probe(&listing);
        let codec = crate::voice_over::video_codec(&listing);
        let plan = crate::voice_over::plan(&ffmpeg, &source, &probe, codec.as_deref(), &settings).await?;
        let lines = lines_of(&message["voiceOver"]);
        let mut clips = Vec::with_capacity(lines.len());
        for i in 0..lines.len() {
            if let Some((_, pcm)) = fresh.iter().find(|(at, _)| *at == i) {
                clips.push(resample(pcm, RATE));
                continue;
            }
            let version = active(&message["voiceOver"]["lines"][i]).ok_or("This line has no recording kept.")?;
            let tag = sub(dir.path(), &format!("d{i}"));
            clips.push(decode_take(version, &tag, &ffmpeg).await?);
        }
        let engine = if message["voiceOver"]["engine"].as_str() == Some("kokoro") { "kokoro" } else { "system" };
        let work = tempfile::tempdir().map_err(|e| e.to_string())?;
        let made =
            crate::voice_over::mix(&ffmpeg, &source, &plan, lines, clips, &settings, engine, work, &|_| {}).await?;
        let stored = keep_file(&made, &source, meta["path"].as_str())?;
        Ok::<_, String>((name, made, stored))
    };
    let (name, made, stored) = tokio::select! {
        r = rebuilt => r,
        _ = cancel.cancelled() => Err("Stopped before the voice over was mixed again.".to_string()),
    }?;

    let from = crate::voice_over::From::of(meta["from"].as_str().unwrap_or("speech"));
    let mut fresh_reply =
        crate::voice_over::reply(&name, &made, &stored, &settings, from, meta["ms"].as_u64().unwrap_or(0), now);
    // The new mix replaces the old one's numbers; what the voice over was made with stays unless Redo all changed it.
    let mut voice_over = fresh_reply["voiceOver"].take();
    voice_over["sourcePath"] = meta["sourcePath"].clone();
    voice_over["source"] = meta["source"].clone();
    // What the person decided about lines running long is kept through a mix.
    if let Some(accepted) = meta["accepted"].as_array() {
        // A changed take needs a fresh decision if it still runs long.
        let retained: Vec<Value> = accepted
            .iter()
            .filter(|v| {
                let Some(i) = v.as_u64().map(|n| n as usize) else { return false };
                match what {
                    Change::RedoAll => false,
                    Change::Redo | Change::Version => i != line,
                    Change::Fit => !long.contains(&i),
                }
            })
            .cloned()
            .collect();
        voice_over["accepted"] = json!(retained);
    }
    if what != Change::RedoAll {
        for key in ["engine", "voiceId", "speed"] {
            voice_over[key] = meta[key].clone();
        }
    }
    if let Some(lines) = voice_over["lines"].as_array_mut() {
        for (i, l) in lines.iter_mut().enumerate() {
            let old = &message["voiceOver"]["lines"][i];
            l["versions"] = old["versions"].clone();
            l["version"] = old["version"].clone();
        }
    }
    message["voiceOver"] = voice_over;
    match fresh_reply.get_mut("audio").map(Value::take) {
        Some(audio) if !audio.is_null() => message["audio"] = audio,
        _ => {
            if let Some(o) = message.as_object_mut() {
                o.remove("audio");
            }
        }
    }
    if !trim_versions(&mut message) {
        return Err("This reply's recordings are too large to keep another version. Switch to a version you want and make the voice over again.".into());
    }
    session["messages"][index] = message.clone();
    let incognito = nekko_js::truthy(session.get("incognito"));
    if incognito {
        store.hold_incognito(&Arc::new(Mutex::new(session)));
    } else {
        let st = store.clone();
        tokio::task::spawn_blocking(move || st.save_turn(&mut session, None)).await.map_err(|e| e.to_string())??;
    }
    Ok(message)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meta() -> Value {
        let v =
            |n: u64, text: &str| json!({ "n": n, "text": text, "speed": 1.0, "src": "", "mime": "audio/wav", "at": n });
        json!({
            "words": "write", "original": "keep", "subtitles": false, "speed": 1.1, "voiceId": "kokoro:af_heart", "format": "m4a",
            "lines": [
                { "text": "One.", "want": [1.0, 2.5], "version": 2, "versions": [v(1, "One."), v(2, "One again.")] },
                { "text": "Two.", "versions": [v(1, "Two.")] },
            ],
        })
    }

    #[test]
    fn lines_take_their_words_from_the_active_version_and_keep_their_wanted_times() {
        let lines = lines_of(&meta());
        assert_eq!(lines[0], Line { want: Some((1.0, 2.5)), text: "One again.".into() });
        assert_eq!(lines[1], Line { want: None, text: "Two.".into() });
    }

    #[test]
    fn a_voice_over_is_made_again_with_the_settings_it_recorded() {
        let s = settings_from(&meta());
        assert_eq!(s.words, crate::voice_over::Words::Write);
        assert_eq!(s.original, crate::voice_over::Original::Keep);
        assert_eq!(s.subtitles, crate::voice_over::Subtitles::Off);
        // Burned in is kept, and a burn that fell back is asked for again; older replies have the old flag only.
        let with = |extra: Value| {
            let mut m = meta();
            for (k, v) in extra.as_object().unwrap() {
                m[k] = v.clone();
            }
            settings_from(&m).subtitles
        };
        assert_eq!(with(json!({ "subtitles": true, "subtitleMode": "burned" })), crate::voice_over::Subtitles::Burned);
        assert_eq!(
            with(json!({ "subtitles": true, "subtitleMode": "soft", "subtitleNote": "no libass" })),
            crate::voice_over::Subtitles::Burned
        );
        assert_eq!(with(json!({ "subtitles": true })), crate::voice_over::Subtitles::Soft);
        assert_eq!(s.speed, 1.1);
        assert_eq!(s.voice.as_deref(), Some("kokoro:af_heart"));
        assert_eq!(s.format, "m4a");
    }

    #[test]
    fn the_default_voice_is_named_for_the_engine_that_spoke() {
        assert_eq!(voice_id_of("kokoro", None).as_deref(), Some("kokoro:af_heart"));
        assert_eq!(voice_id_of("system", None), None);
        assert_eq!(voice_id_of("system", Some("Samantha")).as_deref(), Some("Samantha"));
    }

    #[test]
    fn the_cap_counts_a_voice_overs_line_versions_and_drops_the_oldest_inactive_first() {
        let big = format!("data:audio/wav;base64,{}", "A".repeat(MAX_REPLY_AUDIO / 2 * 4 / 3));
        let take = |n: u64| json!({ "n": n, "text": "x", "src": big, "mime": "audio/wav", "at": n });
        let mut m = json!({ "voiceOver": { "lines": [{ "text": "x", "version": 3, "versions": [take(1), take(2), take(3)] }] } });
        assert!(reply_audio_bytes(&m) > MAX_REPLY_AUDIO);
        assert!(trim_versions(&mut m));
        let kept: Vec<u64> = m["voiceOver"]["lines"][0]["versions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["n"].as_u64().unwrap())
            .collect();
        assert!(kept.contains(&3) && !kept.contains(&1), "{kept:?}");
    }

    #[test]
    fn a_big_result_is_written_only_over_a_file_this_voice_over_made_beside_its_source() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("talk.mp4");
        assert!(is_output_path(&dir.path().join("talk - voice over.mp4"), &source, "mp4"));
        assert!(is_output_path(&dir.path().join("talk - voice over 2.mp4"), &source, "mp4"));
        for path in [
            "talk.mp4",
            "talk-notes.mp4",
            "talk - voice over 02.mp4",
            "talk - voice over.mov",
            "other/talk - voice over.mp4",
        ] {
            assert!(!is_output_path(&dir.path().join(path), &source, "mp4"), "{path}");
        }
    }
}
