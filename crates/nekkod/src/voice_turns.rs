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

fn base36(mut n: u64) -> String {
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

fn mime_of(format: &str) -> &'static str {
    if format == "wav" { "audio/wav" } else { "audio/mp4" }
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

/// Read `parts` aloud to a file; the recording's bytes and format.
async fn speak(reading: &Reading, parts: &[Part]) -> Result<(Vec<u8>, &'static str), String> {
    let os = os();
    let format = written_format(os, reading.format);
    let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    let text_file = dir.path().join("script.txt");
    let out = dir.path().join(format!("narration.{format}"));
    std::fs::write(&text_file, spoken_text(os, parts)).map_err(|e| e.to_string())?;
    let Some((program, args)) = speak_command(os, reading, &text_file, &out) else {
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
    Ok((bytes, format))
}

/// The assistant message for a finished narration.
pub fn narration_reply(bytes: &[u8], format: &str, reading: &Reading, parts: &[Part], ms: u64, now: u64) -> Value {
    let src = format!("data:{};base64,{}", mime_of(format), base64::engine::general_purpose::STANDARD.encode(bytes));
    json!({
        "id": format!("msg_{}", base36(now + 1)),
        "role": "assistant",
        "content": "",
        "audio": [{ "src": src, "mime": mime_of(format), "name": format!("narration.{format}") }],
        "spoken": {
            "task": "narrate",
            "engine": "system",
            "voiceId": reading.voice,
            "speed": reading.speed,
            "format": format,
            "askedFormat": reading.format,
            "parts": parts.iter().map(|p| json!({ "title": p.title, "text": p.text })).collect::<Vec<_>>(),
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
        "voice:systemVoices" => system_voices().await,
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
    say(json!({ "type": "image_status", "sessionId": session_id, "stage": "generating", "label": "Reading aloud…" }));
    let clock = std::time::Instant::now();
    let spoken = tokio::select! {
        r = speak(&reading, &parts) => Some(r),
        _ = cancel.cancelled() => None,
    };
    let stopped = spoken.is_none() || cancel.is_cancelled();
    let (reply, ending) = match spoken {
        Some(Ok((bytes, format))) if !stopped => {
            let reply = narration_reply(
                &bytes,
                format,
                &reading,
                &parts,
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
        let m = narration_reply(b"RIFF", "wav", &r, &parts, 12, 1000);
        assert_eq!(m["audio"][0]["src"], "data:audio/wav;base64,UklGRg==");
        assert_eq!(m["spoken"]["parts"][0]["title"], "Intro");
        assert_eq!(m["spoken"]["engine"], "system");
        assert_eq!(failure(true, "", 1)["content"], "Stopped before the narration finished.");
    }
}
