//! Redo per part, with versions (spec/chat/chat-modes-and-configurations.md).
//!
//! A narration keeps each part's own recording beside the joined file, as
//! `spoken.parts[i].versions` (each version: its words, voice, speed and the
//! part's audio, encoded in the reply's file type). Redoing a part reads only
//! that part again, adds a version and makes it the active one; switching a
//! part between versions makes another one active. Either way the joined
//! recording is rebuilt from every part's active version, the other parts'
//! audio untouched, and the part starts are recomputed.
//!
//! Storage trade-off: per-part audio is a second copy of what the joined file
//! holds, so a reply with parts costs about twice its recording, plus one part
//! of audio per extra version. The whole reply stays under the same 96 MB a
//! chat keeps with its messages (edits use it too): a reply that would not fit
//! keeps no parts (no Redo, said on the reply), and a redo that would not fit
//! drops the oldest versions that are not active first, or is refused.
//!
//! Channels: `chat:narrateRedo` and `chat:narrateVersion`. Neither is open to a
//! phone: like `chat:narrate` they act on this computer's voices.

use crate::routes::Ctx;
use crate::voice_turns::{
    Pcm, Reading, encode, engine_for, join_parts, kokoro_take, mime_of, read_wav, reading_of, resample,
    speak_system_take, speakable, write_wav,
};
use base64::Engine;
use serde_json::{Value, json};
use std::path::Path;
use std::sync::{Arc, Mutex};

pub const CHANNELS: &[&str] = &["chat:narrateRedo", "chat:narrateRedoAll", "chat:narrateVersion"];

/// What one reply may hold in audio (the joined file plus every part's versions), in bytes.
pub const MAX_REPLY_AUDIO: usize = 96 * 1024 * 1024;
/// The longest part's words a redo may be given, in characters.
const MAX_PART_TEXT: usize = 8_000;

/// A fresh folder under `dir` (the encoders write their working files into one).
pub(crate) fn sub(dir: &Path, name: &str) -> std::path::PathBuf {
    let d = dir.join(name);
    let _ = std::fs::create_dir_all(&d);
    d
}

pub(crate) fn data_url(bytes: &[u8], format: &str) -> String {
    format!("data:{};base64,{}", mime_of(format), base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// The bytes inside a `data:` URL, whatever its type.
pub fn data_bytes(src: &str) -> Option<Vec<u8>> {
    let (_, body) = src.split_once(";base64,")?;
    base64::engine::general_purpose::STANDARD.decode(body).ok()
}

/// The lists of versioned items a reply can hold: a narration's parts, a voice over's lines.
const VERSIONED: [&str; 2] = ["/spoken/parts", "/voiceOver/lines"];

/// A reply's audio in bytes: the joined file and every version of every part or line.
pub fn reply_audio_bytes(message: &Value) -> usize {
    let size = |src: Option<&str>| src.map_or(0, |s| s.len() / 4 * 3);
    let joined = size(message.pointer("/audio/0/src").and_then(Value::as_str));
    let kept: usize = VERSIONED
        .iter()
        .filter_map(|at| message.pointer(at).and_then(Value::as_array))
        .flatten()
        .flat_map(|p| p["versions"].as_array().into_iter().flatten())
        .map(|v| size(v["src"].as_str()))
        .sum();
    joined + kept
}

/// A first narration's parts as version 1 each (their own recording, encoded
/// in the reply's file type), when the whole reply fits under the cap.
pub async fn keep_parts(
    reply: &mut Value,
    spoken: &crate::voice_turns::Spoken,
    reading: &Reading,
    ffmpeg: Option<&crate::voice_packs::Ffmpeg>,
) {
    let Ok(dir) = tempfile::tempdir() else { return };
    let mut audio = Vec::new();
    for (i, take) in spoken.takes.iter().enumerate() {
        let (bytes, format) =
            encode(&write_wav(take), reading.format_static(), &sub(dir.path(), &format!("v{i}")), ffmpeg).await;
        audio.push((bytes, format));
    }
    let total: usize = audio.iter().map(|(b, _)| b.len()).sum::<usize>() * 4 / 3 + spoken.bytes.len() * 4 / 3;
    if audio.len() != spoken.takes.len() || total > MAX_REPLY_AUDIO {
        return;
    }
    let voice = reply["spoken"]["voiceId"].clone();
    let speed = reply["spoken"]["speed"].clone();
    let engine = reply["spoken"]["engine"].clone();
    let at = reply["createdAt"].clone();
    if let Some(parts) = reply["spoken"]["parts"].as_array_mut() {
        for (part, (bytes, format)) in parts.iter_mut().zip(audio) {
            part["versions"] = json!([{
                "n": 1, "text": part["text"], "voiceId": voice, "speed": speed, "engine": engine,
                "src": data_url(&bytes, format), "mime": mime_of(format), "at": at,
            }]);
            part["version"] = json!(1);
        }
    }
}

impl Reading {
    /// The asked-for file type as a static string (`reading_of` only makes these three).
    pub fn format_static(&self) -> &'static str {
        self.format
    }
}

/// A part's recording as samples: WAV as is, anything else through ffmpeg or
/// (on macOS) `afconvert`, which are what encoded it.
pub async fn decode_audio(
    bytes: &[u8],
    mime: &str,
    dir: &Path,
    ffmpeg: Option<&crate::voice_packs::Ffmpeg>,
) -> Result<Pcm, String> {
    if mime == "audio/wav" {
        return read_wav(bytes);
    }
    let ext = if mime == "audio/mpeg" { "mp3" } else { "m4a" };
    let (src, dst) = (dir.join(format!("in.{ext}")), dir.join("out.wav"));
    std::fs::write(&src, bytes).map_err(|e| e.to_string())?;
    let p = |x: &Path| x.to_string_lossy().into_owned();
    let tried = if let Some(ff) = ffmpeg {
        let args: Vec<String> = ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i"]
            .into_iter()
            .map(String::from)
            .chain([p(&src), "-vn".into(), "-acodec".into(), "pcm_s16le".into(), p(&dst)])
            .collect();
        tokio::process::Command::new(&ff.bin)
            .args(&args)
            .kill_on_drop(true)
            .stdin(std::process::Stdio::null())
            .output()
            .await
            .ok()
    } else if cfg!(target_os = "macos") {
        let args =
            ["-f", "WAVE", "-d", "LEI16"].map(String::from).into_iter().chain([p(&src), p(&dst)]).collect::<Vec<_>>();
        tokio::process::Command::new("afconvert")
            .args(&args)
            .kill_on_drop(true)
            .stdin(std::process::Stdio::null())
            .output()
            .await
            .ok()
    } else {
        None
    };
    match tried {
        Some(o) if o.status.success() => read_wav(&std::fs::read(&dst).map_err(|e| e.to_string())?),
        _ => Err("Redo needs ffmpeg (Settings > Voice downloads) to read the parts kept earlier.".into()),
    }
}

/// The active version of a part: the one `version` names, else the last.
pub(crate) fn active(part: &Value) -> Option<&Value> {
    let versions = part["versions"].as_array()?;
    let n = part["version"].as_u64();
    versions.iter().find(|v| v["n"].as_u64() == n).or_else(|| versions.last())
}

/// Rebuild the joined recording from every part's active version (`fresh`
/// holds samples already in hand, by part index, so they are not decoded
/// again) and write it, with the part starts, into the message.
async fn rejoin(
    message: &mut Value,
    fresh: &[(usize, Pcm)],
    dir: &Path,
    ffmpeg: Option<&crate::voice_packs::Ffmpeg>,
) -> Result<(), String> {
    let asked = match message["spoken"]["askedFormat"].as_str() {
        Some("wav") => "wav",
        Some("m4a") => "m4a",
        _ => "mp3",
    };
    let count = message["spoken"]["parts"].as_array().map_or(0, Vec::len);
    let mut takes: Vec<Pcm> = Vec::with_capacity(count);
    for i in 0..count {
        if let Some((_, pcm)) = fresh.iter().find(|(at, _)| *at == i) {
            takes.push(pcm.clone());
            continue;
        }
        let part = &message["spoken"]["parts"][i];
        let v = active(part).ok_or("This part has no recording kept.")?;
        let bytes = v["src"].as_str().and_then(data_bytes).ok_or("A kept part recording could not be read.")?;
        let tag = dir.join(format!("d{i}"));
        std::fs::create_dir_all(&tag).map_err(|e| e.to_string())?;
        takes.push(decode_audio(&bytes, v["mime"].as_str().unwrap_or("audio/wav"), &tag, ffmpeg).await?);
    }
    // Voices differ in sample rate (Kokoro 24 kHz, the computer's about 22 kHz): bring every part to the first one's.
    let rate = takes.first().map_or(22_050, |t| t.rate);
    let takes: Vec<Pcm> = takes.into_iter().map(|t| resample(&t, rate)).collect();
    let (joined, starts) = join_parts(&takes)?;
    let (bytes, format) = encode(&write_wav(&joined), asked, &sub(dir, "joined"), ffmpeg).await;
    if bytes.len() * 4 / 3 > MAX_REPLY_AUDIO {
        return Err("That recording is too long to keep in the chat.".into());
    }
    message["audio"] =
        json!([{ "src": data_url(&bytes, format), "mime": mime_of(format), "name": format!("narration.{format}") }]);
    message["spoken"]["format"] = json!(format);
    for (i, at) in starts.iter().enumerate() {
        message["spoken"]["parts"][i]["start"] = json!((at * 100.0).round() / 100.0);
        // The part's words follow the version that is active.
        if let Some(text) = active(&message["spoken"]["parts"][i]).map(|v| v["text"].clone()) {
            message["spoken"]["parts"][i]["text"] = text;
        }
    }
    Ok(())
}

/// Drop the oldest versions that are not active until the reply fits the cap.
pub fn trim_versions(message: &mut Value) -> bool {
    while reply_audio_bytes(message) > MAX_REPLY_AUDIO {
        let mut oldest: Option<(&str, usize, usize, u64)> = None;
        for at in VERSIONED {
            for (i, part) in message.pointer(at).and_then(Value::as_array).into_iter().flatten().enumerate() {
                let on = part["version"].as_u64();
                for (j, v) in part["versions"].as_array().into_iter().flatten().enumerate() {
                    let (n, when) = (v["n"].as_u64(), v["at"].as_u64().unwrap_or(0));
                    if n != on && oldest.is_none_or(|(_, _, _, t)| when < t) {
                        oldest = Some((at, i, j, when));
                    }
                }
            }
        }
        let Some((at, i, j, _)) = oldest else { return false };
        if let Some(list) = message.pointer_mut(&format!("{at}/{i}/versions")).and_then(Value::as_array_mut) {
            list.remove(j);
        }
    }
    true
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    if args.len() != 1 {
        return Err("Invalid request: expected one request object".into());
    }
    match channel {
        "chat:narrateRedo" => change(ctx, &args[0], Change::Redo).await,
        "chat:narrateRedoAll" => change(ctx, &args[0], Change::RedoAll).await,
        "chat:narrateVersion" => change(ctx, &args[0], Change::Version).await,
        _ => Err(format!("unknown channel {channel}")),
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Change {
    Redo,
    RedoAll,
    Version,
}

/// `chat:narrateRedo({ sessionId, messageId, part, voiceId?, speed?, speedPercent?, text? })`
/// reads one part again and makes it the active version;
/// `chat:narrateVersion({ sessionId, messageId, part, version })` makes an
/// earlier version active; `chat:narrateRedoAll({ sessionId, messageId, voiceId?, speed?, speedPercent? })` reads every part
/// again with the voice and speed given (each part's words as they are now). All answer with the updated message.
async fn change(ctx: &Ctx, opts: &Value, what: Change) -> Result<Value, String> {
    let session_id = opts.get("sessionId").and_then(Value::as_str).unwrap_or_default().to_string();
    let message_id = opts.get("messageId").and_then(Value::as_str).unwrap_or_default().to_string();
    let part = match what {
        Change::RedoAll => 0,
        _ => opts.get("part").and_then(Value::as_u64).ok_or("Say which part.")? as usize,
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
    let index = session["messages"]
        .as_array()
        .and_then(|l| l.iter().position(|m| m["id"] == message_id.as_str()))
        .ok_or("That reply is no longer in the chat.")?;
    let mut message = session["messages"][index].clone();
    let current = message["spoken"]["parts"].get(part).cloned().ok_or("That part is not in this reply.")?;
    let kept = |p: &Value| p["versions"].as_array().is_some_and(|v| !v.is_empty());
    let all_kept = message["spoken"]["parts"].as_array().is_some_and(|l| l.iter().all(kept));
    if !(if what == Change::RedoAll { all_kept } else { kept(&current) }) {
        return Err("This reply was made before parts kept their own recordings, so a part cannot be redone. Read the script again to get a reply that can.".into());
    }
    let Some((cancel, _running)) = ctx.image_turns.claim(&session_id) else {
        return Err("This chat is already making something.".into());
    };
    let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    let ffmpeg = ctx.voice_packs.ffmpeg();
    let mut fresh: Vec<(usize, Pcm)> = Vec::new();
    let now = nekko_js::now_ms();
    if what != Change::Version {
        let targets: Vec<usize> = if what == Change::RedoAll {
            (0..message["spoken"]["parts"].as_array().map_or(0, Vec::len)).collect()
        } else {
            vec![part]
        };
        for &part in &targets {
            let current = message["spoken"]["parts"][part].clone();
            let on = active(&current).cloned().ok_or("This part has no recording kept.")?;
            // A voice key that is present (even null) is the person's choice; absent keeps the part's own.
            let voice = match opts.get("voiceId") {
                Some(Value::String(v)) if !v.trim().is_empty() => Some(v.clone()),
                Some(_) => None,
                None => on["voiceId"].as_str().map(str::to_string),
            };
            let speed = asked_speed(opts).unwrap_or_else(|| on["speed"].as_f64().unwrap_or(1.0).clamp(0.5, 2.0));
            // Redo all keeps each part's words; one part can be given new ones.
            let typed = if what == Change::Redo { opts.get("text").and_then(Value::as_str) } else { None };
            let text = match typed.map(str::trim).filter(|t| !t.is_empty()) {
                Some(t) if t.chars().count() > MAX_PART_TEXT => {
                    return Err(format!("That part is too long to redo (over {MAX_PART_TEXT} characters)."));
                }
                Some(t) => speakable(t, false, false).into_iter().map(|p| p.text).collect::<Vec<_>>().join(" "),
                None => on["text"].as_str().unwrap_or_default().to_string(),
            };
            if text.trim().is_empty() {
                return Err("There is nothing to read aloud in that part.".into());
            }
            let asked = reading_of(&json!({ "format": message["spoken"]["askedFormat"] })).format;
            let reading = Reading { voice: voice.clone(), speed, format: asked, skip_code: false, by_heading: false };
            let kokoro = ctx.voice_packs.kokoro();
            let engine = engine_for(reading.voice.as_deref(), kokoro.is_some())?;
            let tag = format!("redo{part}");
            let made = tokio::select! {
                r = async {
                    match engine {
                        Some(v) => kokoro_take(kokoro.as_ref().expect("checked"), v, speed, &text, dir.path(), &tag).await,
                        None => speak_system_take(&reading, &text, dir.path(), &tag).await,
                    }
                } => r,
                _ = cancel.cancelled() => Err("Stopped before the part was read again.".to_string()),
            }?;
            let kept_format = on["mime"].as_str().map_or("wav", |m| match m {
                "audio/mpeg" => "mp3",
                "audio/mp4" => "m4a",
                _ => "wav",
            });
            let (bytes, format) = encode(
                &write_wav(&made),
                static_format(kept_format),
                &sub(dir.path(), &format!("part{part}")),
                ffmpeg.as_ref(),
            )
            .await;
            let resolved = match (&voice, engine) {
                (None, Some(v)) => Some(format!("kokoro:{}", v.key)),
                (v, _) => v.clone(),
            };
            let n =
                current["versions"].as_array().into_iter().flatten().filter_map(|v| v["n"].as_u64()).max().unwrap_or(0)
                    + 1;
            let version = json!({
                "n": n, "text": text, "voiceId": resolved, "speed": speed,
                "engine": if engine.is_some() { "kokoro" } else { "system" },
                "src": data_url(&bytes, format), "mime": mime_of(format), "at": now,
            });
            let slot = &mut message["spoken"]["parts"][part];
            if let Some(list) = slot["versions"].as_array_mut() {
                list.push(version);
            }
            slot["version"] = json!(n);
            fresh.push((part, made));
        }
    } else {
        let want = opts.get("version").and_then(Value::as_u64).ok_or("Say which version.")?;
        if !current["versions"].as_array().is_some_and(|l| l.iter().any(|v| v["n"].as_u64() == Some(want))) {
            return Err("That version is no longer kept.".into());
        }
        message["spoken"]["parts"][part]["version"] = json!(want);
    }
    let rebuilt = tokio::select! {
        r = rejoin(&mut message, &fresh, dir.path(), ffmpeg.as_ref()) => r,
        _ = cancel.cancelled() => Err("Stopped before the recording was joined.".to_string()),
    };
    rebuilt?;
    if !trim_versions(&mut message) {
        return Err("This reply's recording is too large to keep another version. Switch to a version you want and read the script again.".into());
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

/// The speed a redo asks for: `speed` (the desktop), or `speedPercent` (a paired phone, whose signed request has no
/// fractions: 80, 90, 100, 110 or 125, which the gate has checked) divided by 100. Absent when neither is given.
pub(crate) fn asked_speed(opts: &Value) -> Option<f64> {
    opts.get("speed")
        .and_then(Value::as_f64)
        .or_else(|| opts.get("speedPercent").and_then(Value::as_f64).map(|p| p / 100.0))
        .filter(|s| s.is_finite())
        .map(|s| s.clamp(0.5, 2.0))
}

pub(crate) fn static_format(f: &str) -> &'static str {
    match f {
        "mp3" => "mp3",
        "m4a" => "m4a",
        _ => "wav",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_phones_whole_percent_is_the_speed_the_desktop_would_ask_for() {
        for (percent, speed) in [(80, 0.8), (90, 0.9), (100, 1.0), (110, 1.1), (125, 1.25)] {
            assert_eq!(asked_speed(&json!({ "speedPercent": percent })), Some(speed), "{percent}");
        }
        assert_eq!(asked_speed(&json!({ "speed": 1.25 })), Some(1.25));
        assert_eq!(asked_speed(&json!({ "speed": 1.5, "speedPercent": 80 })), Some(1.5), "the desktop's own key wins");
        assert_eq!(asked_speed(&json!({})), None, "absent keeps the part's own");
        assert_eq!(asked_speed(&json!({ "speedPercent": 5000 })), Some(2.0), "never outside the engine's range");
    }

    fn pcm(rate: u32, n: usize, v: i16) -> Pcm {
        Pcm { rate, channels: 1, samples: vec![v; n] }
    }

    fn reply(parts: &[(&str, usize)], with_audio: bool) -> Value {
        let list: Vec<Value> = parts
            .iter()
            .map(|(text, n)| {
                let src = data_url(&write_wav(&pcm(1000, *n, 5)), "wav");
                json!({ "title": null, "text": text, "version": 1, "versions": [
                    { "n": 1, "text": text, "speed": 1.0, "src": src, "mime": "audio/wav", "at": 1 } ] })
            })
            .collect();
        json!({ "id": "m", "audio": if with_audio { json!([{ "src": data_url(b"x", "wav") }]) } else { json!([]) },
                "spoken": { "askedFormat": "wav", "format": "wav", "parts": list } })
    }

    #[tokio::test]
    async fn rejoining_keeps_the_other_parts_audio_and_moves_the_starts() {
        let dir = tempfile::tempdir().unwrap();
        let mut m = reply(&[("One.", 500), ("Two.", 500), ("Three.", 500)], true);
        // Redo part 2 with a take twice as long, as a second version.
        let longer = pcm(1000, 1000, 9);
        m["spoken"]["parts"][1]["versions"].as_array_mut().unwrap().push(json!({
            "n": 2, "text": "Two again.", "speed": 1.0, "src": data_url(&write_wav(&longer), "wav"), "mime": "audio/wav", "at": 2 }));
        m["spoken"]["parts"][1]["version"] = json!(2);
        rejoin(&mut m, &[(1, longer.clone())], dir.path(), None).await.unwrap();
        let src = m["audio"][0]["src"].as_str().unwrap();
        let joined = read_wav(&data_bytes(src).unwrap()).unwrap();
        // 500 + 700 gap + 1000 + 700 gap + 500.
        assert_eq!(joined.samples.len(), 500 + 700 + 1000 + 700 + 500);
        assert!(joined.samples[..500].iter().all(|s| *s == 5), "part one is untouched");
        assert!(joined.samples[1200..2200].iter().all(|s| *s == 9), "part two is the new take");
        assert!(joined.samples[2900..].iter().all(|s| *s == 5), "part three is untouched");
        let starts: Vec<f64> = (0..3).map(|i| m["spoken"]["parts"][i]["start"].as_f64().unwrap()).collect();
        assert_eq!(starts, vec![0.0, 1.2, 2.9]);
        assert_eq!(m["spoken"]["parts"][1]["text"], "Two again.");
        // Switching back to version 1 (nothing fresh: decoded from the kept audio) restores the first join.
        m["spoken"]["parts"][1]["version"] = json!(1);
        rejoin(&mut m, &[], dir.path(), None).await.unwrap();
        let back = read_wav(&data_bytes(m["audio"][0]["src"].as_str().unwrap()).unwrap()).unwrap();
        assert_eq!(back.samples.len(), 500 + 700 + 500 + 700 + 500);
        assert_eq!(m["spoken"]["parts"][2]["start"].as_f64(), Some(2.4));
        assert_eq!(m["spoken"]["parts"][1]["text"], "Two.");
        // Both versions are still there.
        assert_eq!(m["spoken"]["parts"][1]["versions"].as_array().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn a_part_in_another_voice_joins_at_the_first_parts_sample_rate() {
        let dir = tempfile::tempdir().unwrap();
        let mut m = reply(&[("One.", 1000), ("Two.", 1000)], true);
        let other = pcm(2000, 2000, 7);
        rejoin(&mut m, &[(1, other)], dir.path(), None).await.unwrap();
        let joined = read_wav(&data_bytes(m["audio"][0]["src"].as_str().unwrap()).unwrap()).unwrap();
        assert_eq!(joined.rate, 1000);
        assert_eq!(joined.samples.len(), 1000 + 700 + 1000);
    }

    #[test]
    fn the_cap_drops_the_oldest_inactive_versions_and_never_the_active_one() {
        let mut m = reply(&[("One.", 10)], true);
        assert!(reply_audio_bytes(&m) > 0);
        let big = "A".repeat(MAX_REPLY_AUDIO / 2 * 4 / 3);
        for n in 2..=4u64 {
            m["spoken"]["parts"][0]["versions"].as_array_mut().unwrap().push(json!({ "n": n, "text": "x", "src": format!("data:audio/wav;base64,{big}"), "mime": "audio/wav", "at": n }));
        }
        m["spoken"]["parts"][0]["version"] = json!(4);
        assert!(reply_audio_bytes(&m) > MAX_REPLY_AUDIO);
        assert!(trim_versions(&mut m));
        let kept: Vec<u64> =
            m["spoken"]["parts"][0]["versions"].as_array().unwrap().iter().map(|v| v["n"].as_u64().unwrap()).collect();
        assert!(kept.contains(&4) && !kept.contains(&1), "{kept:?}");
        assert!(reply_audio_bytes(&m) <= MAX_REPLY_AUDIO);
        // An active version alone that is too big cannot be made to fit.
        let mut huge = reply(&[("One.", 10)], true);
        let giant = "A".repeat(MAX_REPLY_AUDIO * 4 / 3 + 8);
        huge["spoken"]["parts"][0]["versions"][0]["src"] = json!(format!("data:audio/wav;base64,{giant}"));
        assert!(!trim_versions(&mut huge));
    }

    #[test]
    fn the_active_version_is_the_one_named_else_the_last() {
        let part = json!({ "version": 1, "versions": [{ "n": 1, "text": "a" }, { "n": 2, "text": "b" }] });
        assert_eq!(active(&part).unwrap()["text"], "a");
        let part = json!({ "versions": [{ "n": 1, "text": "a" }, { "n": 2, "text": "b" }] });
        assert_eq!(active(&part).unwrap()["text"], "b");
        assert!(active(&json!({})).is_none());
    }

    #[tokio::test]
    async fn encoded_parts_need_ffmpeg_or_the_mac_converter_to_be_read_again() {
        let dir = tempfile::tempdir().unwrap();
        if !cfg!(target_os = "macos") {
            let err = decode_audio(b"not audio", "audio/mp4", dir.path(), None).await.unwrap_err();
            assert!(err.contains("ffmpeg"), "{err}");
        }
        let wav = write_wav(&pcm(1000, 10, 3));
        assert_eq!(decode_audio(&wav, "audio/wav", dir.path(), None).await.unwrap().samples.len(), 10);
    }
}
