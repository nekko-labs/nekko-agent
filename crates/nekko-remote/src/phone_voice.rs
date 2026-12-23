//! What a paired phone may do in a Voice chat, shared with the TS policy
//! (`packages/shared/src/phone-access-voice.ts`). Limits come from the TS
//! policy golden (`phone-access.json`), never from a phone's request.
//!
//! A phone never names a path: a recording arrives through
//! `attachment:upload` and the daemon reads the newest file in the chat's own
//! attachments. Making or deleting a voice, installing a voice download and
//! setting ffmpeg are not reachable from a phone.
use serde_json::{Map, Value, json};
use std::sync::OnceLock;

fn limits() -> &'static Value {
    static LIMITS: OnceLock<Value> = OnceLock::new();
    LIMITS.get_or_init(|| {
        serde_json::from_str::<Value>(include_str!("phone-access.json")).unwrap_or(Value::Null)["voice"].clone()
    })
}

fn list(key: &str) -> Vec<&'static str> {
    limits()[key].as_array().into_iter().flatten().filter_map(Value::as_str).collect()
}

/// The most characters of typed or attached words a Narrate turn takes (`promptChars`).
pub fn prompt_chars() -> usize {
    limits()["promptChars"].as_u64().unwrap_or(0) as usize
}

/// The settings keys a voice chat holds (`paramKeys`).
pub fn param_keys() -> Vec<&'static str> {
    list("paramKeys")
}

fn num(v: &Value) -> Option<f64> {
    v.as_f64().filter(|n| n.is_finite())
}

fn safe_integer(v: &Value) -> Option<f64> {
    num(v).filter(|n| n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0)
}

fn ascii_id(s: &str, max: usize) -> bool {
    !s.is_empty() && s.len() <= max && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// A voice id: a Kokoro id, a computer voice's name or a made voice. Never a path or a flag.
pub fn voice_id(v: &Value) -> bool {
    v.as_str().is_some_and(|s| {
        !s.is_empty()
            && nekko_js::len16(s) <= limits()["voiceIdChars"].as_u64().unwrap_or(0) as usize
            && nekko_js::trim(s) == s
            && !s.chars().any(|c| c <= '\u{1f}' || c == '\u{7f}' || c == '/' || c == '\\')
            && !s.starts_with('-')
            && s != "."
            && s != ".."
    })
}

/// A file name in the chat's own attachments (never a path).
pub fn attachment_name(v: &Value) -> bool {
    v.as_str().is_some_and(|s| {
        !s.is_empty()
            && nekko_js::len16(s) <= limits()["attachmentChars"].as_u64().unwrap_or(0) as usize
            && nekko_js::trim(s) == s
            && !s.chars().any(|c| c <= '\u{1f}' || c == '\u{7f}' || c == '/' || c == '\\')
            && s != "."
            && s != ".."
    })
}

/// Whether `name` is a text or Markdown file Narrate can read aloud.
pub fn script_file(name: &str) -> bool {
    match name.rfind('.') {
        Some(dot) if dot > 0 => {
            let ext = name[dot + 1..].to_lowercase();
            list("scriptExtensions").contains(&ext.as_str())
        }
        _ => false,
    }
}

fn language(s: &str) -> bool {
    if s == "auto" {
        return true;
    }
    let (head, tail) = match s.split_once('-') {
        Some((h, t)) => (h, Some(t)),
        None => (s, None),
    };
    (2..=3).contains(&head.len())
        && head.bytes().all(|b| b.is_ascii_lowercase())
        && tail.is_none_or(|t| (2..=4).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_alphabetic()))
}

/// The offending field of a (partial) voice settings object, or None.
pub fn params_problem(value: &Value) -> Option<String> {
    let Some(o) = value.as_object() else { return Some("voiceParams".into()) };
    let p = limits();
    let keys = list("paramKeys");
    if let Some(k) = o.keys().find(|k| !keys.contains(&k.as_str())) {
        return Some(k.clone());
    }
    if o.contains_key("task") && !o["task"].as_str().is_some_and(|t| list("tasks").contains(&t)) {
        return Some("task".into());
    }
    if o.contains_key("voiceId") && !voice_id(&o["voiceId"]) {
        return Some("voiceId".into());
    }
    for key in list("switchKeys") {
        if o.get(key).is_some_and(|v| !v.is_boolean()) {
            return Some(key.into());
        }
    }
    for (key, allowed) in p["enums"].as_object().into_iter().flatten() {
        if let Some(v) = o.get(key)
            && !v.as_str().is_some_and(|s| allowed.as_array().is_some_and(|a| a.iter().any(|x| x.as_str() == Some(s))))
        {
            return Some(key.clone());
        }
    }
    for key in ["speed", "maxPause"] {
        if let Some(v) = o.get(key) {
            let (min, max) = (p[key][0].as_f64().unwrap_or(f64::NAN), p[key][1].as_f64().unwrap_or(f64::NAN));
            if !num(v).is_some_and(|n| n >= min && n <= max) {
                return Some(key.into());
            }
        }
    }
    if let Some(v) = o.get("speakerCount") {
        let (min, max) =
            (p["speakerCount"][0].as_f64().unwrap_or(f64::NAN), p["speakerCount"][1].as_f64().unwrap_or(f64::NAN));
        if !safe_integer(v).is_some_and(|n| n >= min && n <= max && n != 1.0) {
            return Some("speakerCount".into());
        }
    }
    for key in ["transcribeLanguage", "voiceLanguage"] {
        if let Some(v) = o.get(key)
            && !v.as_str().is_some_and(language)
        {
            return Some(key.into());
        }
    }
    None
}

/// The offending field of a `chat:voiceTurn` request, or None.
pub fn request_problem(value: &Value) -> Option<String> {
    let Some(o) = value.as_object() else { return Some("voice request".into()) };
    let p = limits();
    let keys = list("requestKeys");
    if let Some(k) = o.keys().find(|k| !keys.contains(&k.as_str())) {
        return Some(k.clone());
    }
    if !o.get("sessionId").and_then(Value::as_str).is_some_and(|s| ascii_id(s, 128)) {
        return Some("sessionId".into());
    }
    let task = o.get("task").and_then(Value::as_str).filter(|t| list("tasks").contains(t));
    let Some(task) = task else { return Some("task".into()) };
    if let Some(prompt) = o.get("prompt")
        && prompt.as_str().is_none_or(|s| nekko_js::len16(s) > p["promptChars"].as_u64().unwrap_or(0) as usize)
    {
        return Some("prompt".into());
    }
    if o.contains_key("attachment") && !attachment_name(&o["attachment"]) {
        return Some("attachment".into());
    }
    if task == "narrate" {
        // Narrate reads the typed words, or, with none, an attached text or Markdown file named by its name.
        let typed = o.get("prompt").and_then(Value::as_str).is_some_and(|s| !nekko_js::trim(s).is_empty());
        if o.get("attachment").and_then(Value::as_str).is_some_and(|n| !script_file(n)) {
            return Some("attachment".into());
        }
        if !typed && !o.contains_key("attachment") {
            return Some("prompt".into());
        }
    }
    // Optional: the turn then uses the chat's saved settings.
    let params = o.get("params")?;
    if let Some(problem) = params_problem(params) {
        return Some(problem);
    }
    if params.get("task").is_some_and(|t| t.as_str() != Some(task)) {
        return Some("task".into());
    }
    None
}

/// Whether a phone may call this redo or version channel.
pub fn is_redo(channel: &str) -> bool {
    limits()["redoChannels"].get(channel).is_some()
}

/// The offending field of a redo or version request (Change class, signed), or None.
pub fn redo_problem(channel: &str, args: &[Value]) -> Option<String> {
    let p = limits();
    let Some(fields) = p["redoChannels"][channel].as_array() else { return Some("channel".into()) };
    let fields: Vec<&str> = fields.iter().filter_map(Value::as_str).collect();
    if args.len() != 1 {
        return Some("redo request".into());
    }
    let Some(o) = args[0].as_object() else { return Some("redo request".into()) };
    if let Some(k) = o.keys().find(|k| !fields.contains(&k.as_str())) {
        return Some(k.clone());
    }
    if !o.get("sessionId").and_then(Value::as_str).is_some_and(|s| ascii_id(s, 128)) {
        return Some("sessionId".into());
    }
    if !o.get("messageId").and_then(Value::as_str).is_some_and(|s| !s.is_empty() && nekko_js::len16(s) <= 128) {
        return Some("messageId".into());
    }
    let max_index = p["redoIndex"].as_f64().unwrap_or(0.0);
    for key in ["part", "line"] {
        if fields.contains(&key) && !o.get(key).and_then(safe_integer).is_some_and(|n| n >= 0.0 && n <= max_index) {
            return Some(key.into());
        }
    }
    if fields.contains(&"version") {
        let max = p["redoVersion"].as_f64().unwrap_or(0.0);
        if !o.get("version").and_then(safe_integer).is_some_and(|n| n >= 1.0 && n <= max) {
            return Some("version".into());
        }
    }
    if let Some(v) = o.get("voiceId")
        && !v.is_null()
        && !voice_id(v)
    {
        return Some("voiceId".into());
    }
    if let Some(v) = o.get("speedPercent")
        && !num(v)
            .is_some_and(|n| p["speedPercents"].as_array().is_some_and(|l| l.iter().any(|x| x.as_f64() == Some(n))))
    {
        return Some("speedPercent".into());
    }
    if let Some(v) = o.get("text")
        && !v.as_str().is_some_and(|t| {
            !nekko_js::trim(t).is_empty() && nekko_js::len16(t) <= p["redoTextChars"].as_u64().unwrap_or(0) as usize
        })
    {
        return Some("text".into());
    }
    if fields.contains(&"fix") && !o.get("fix").and_then(Value::as_str).is_some_and(|f| list("fitFixes").contains(&f)) {
        return Some("fix".into());
    }
    if let Some(v) = o.get("lines") {
        // Distinct line indexes, at least one: absent means every line the reply listed.
        let ok = v.as_array().is_some_and(|lines| {
            let mut seen = std::collections::HashSet::new();
            !lines.is_empty()
                && lines.len() as f64 <= max_index + 1.0
                && lines
                    .iter()
                    .all(|n| safe_integer(n).is_some_and(|n| n >= 0.0 && n <= max_index && seen.insert(n as u64)))
        });
        if !ok {
            return Some("lines".into());
        }
    }
    None
}

/// `voice:resultFetch(chatId, messageId, kind, index, offset)`.
pub fn fetch_problem(args: &[Value]) -> Option<String> {
    let p = limits();
    if args.len() != 5 {
        return Some("result arguments".into());
    }
    if !args[0].as_str().is_some_and(|s| ascii_id(s, 128)) {
        return Some("chat id".into());
    }
    if !args[1].as_str().is_some_and(|s| !s.is_empty() && nekko_js::len16(s) <= 128) {
        return Some("message id".into());
    }
    if !args[2].as_str().is_some_and(|k| list("resultKinds").contains(&k)) {
        return Some("kind".into());
    }
    if !safe_integer(&args[3]).is_some_and(|n| (0.0..=31.0).contains(&n)) {
        return Some("file index".into());
    }
    let max = p["resultMaxBytes"].as_f64().unwrap_or(0.0);
    if !safe_integer(&args[4]).is_some_and(|n| n >= 0.0 && n <= max) {
        return Some("offset".into());
    }
    None
}

fn text(v: &Value, max: usize) -> Option<String> {
    v.as_str().filter(|s| nekko_js::len16(s) <= max).map(str::to_owned)
}

/// `voice:phoneOptions` as a phone receives it: names and ids, which tasks are ready.
pub fn options_view(result: &Value) -> Value {
    let p = limits();
    let cap = p["voices"].as_u64().unwrap_or(0) as usize;
    let empty = Vec::new();
    let voices: Vec<Value> = result["voices"]
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .filter(|v| v.is_object())
        .take(cap)
        .filter(|v| voice_id(&v["id"]))
        .map(|v| {
            let mut out = Map::new();
            out.insert("id".into(), v["id"].clone());
            out.insert(
                "name".into(),
                json!(text(&v["name"], 120).unwrap_or_else(|| v["id"].as_str().unwrap_or("").into())),
            );
            out.insert("locale".into(), json!(text(&v["locale"], 40).unwrap_or_default()));
            out.insert("engine".into(), json!(if v["engine"] == "kokoro" { "kokoro" } else { "system" }));
            if let Some(sample) = text(&v["sample"], 200).filter(|s| !s.is_empty()) {
                out.insert("sample".into(), json!(sample));
            }
            Value::Object(out)
        })
        .collect();
    let made: Vec<Value> = result["madeVoices"]
        .as_array()
        .unwrap_or(&empty)
        .iter()
        .filter(|v| v.is_object())
        .take(cap)
        .filter(|v| voice_id(&v["id"]))
        .map(|v| json!({ "id": v["id"], "name": text(&v["name"], 120).unwrap_or_else(|| v["id"].as_str().unwrap_or("").into()) }))
        .collect();
    let mut ready = Map::new();
    for key in list("readyKeys") {
        ready.insert(key.into(), json!(result["ready"][key] == true));
    }
    json!({ "voices": voices, "madeVoices": made, "ready": ready })
}

/// One piece of a result file, or null when it is not one.
pub fn fetch_view(result: &Value) -> Value {
    let p = limits();
    let max = (p["resultChunkBytes"].as_u64().unwrap_or(0) as usize).div_ceil(3) * 4;
    let chunk = result["chunk"].as_str().unwrap_or("\u{0}");
    let body = chunk.trim_end_matches('=');
    let ok = result["chunk"].is_string()
        && chunk.len() <= max
        && chunk.len() - body.len() <= 2
        && body.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/');
    let (Some(total), Some(offset)) = (safe_integer(&result["total"]), safe_integer(&result["offset"])) else {
        return Value::Null;
    };
    if !ok {
        return Value::Null;
    }
    json!({
        "name": text(&result["name"], 255).unwrap_or_else(|| "result".into()),
        "mime": text(&result["mime"], 100).unwrap_or_else(|| "application/octet-stream".into()),
        "total": total as u64,
        "offset": offset as u64,
        "chunk": chunk,
        "done": result["done"] == true,
    })
}

fn bytes_of(src: &Value) -> u64 {
    let Some(s) = src.as_str() else { return 0 };
    let b64 = s.split_once(',').map_or("", |(_, b)| b);
    let pad = if b64.ends_with("==") {
        2
    } else if b64.ends_with('=') {
        1
    } else {
        0
    };
    ((b64.len() * 3) / 4).saturating_sub(pad) as u64
}

fn file_view(f: &Value) -> Value {
    let Some(o) = f.as_object() else { return f.clone() };
    let mut out = o.clone();
    out.remove("src");
    let bytes = o
        .get("bytes")
        .and_then(Value::as_f64)
        .filter(|n| n.fract() == 0.0)
        .unwrap_or_else(|| bytes_of(&f["src"]) as f64);
    out.insert("bytes".into(), json!(bytes as u64));
    Value::Object(out)
}

fn files_view(list: &Value) -> Option<Value> {
    list.as_array().map(|a| Value::Array(a.iter().map(file_view).collect()))
}

/// A part or line without its versions' recordings (`src`): the phone fetches audio, never takes.
fn without_takes(item: &Value) -> Value {
    match item.get("versions") {
        Some(Value::Array(versions)) if item.is_object() => {
            let versions = versions
                .iter()
                .map(|v| match v {
                    Value::Object(o) => {
                        let mut o = o.clone();
                        o.remove("src");
                        Value::Object(o)
                    }
                    v => v.clone(),
                })
                .collect();
            let mut item = item.clone();
            item["versions"] = Value::Array(versions);
            item
        }
        _ => item.clone(),
    }
}

fn without_path(o: &Map<String, Value>) -> Map<String, Value> {
    let mut out = o.clone();
    let had = out.remove("path").and_then(|p| p.as_str().map(|s| !s.is_empty())).unwrap_or(false);
    if had {
        out.insert("saved".into(), json!(true));
    }
    out
}

/// A voice reply's files without their data and without where they were saved
/// (`phoneVoiceMessage`): the phone shows a player and fetches pieces.
pub fn message(m: &mut Map<String, Value>) {
    if let Some(files) = m.get("audio").and_then(files_view) {
        m.insert("audio".into(), files);
    }
    if let Some(Value::Object(t)) = m.get("transcript")
        && let Some(files) = files_view(&t["files"])
    {
        let mut t = t.clone();
        t.insert("files".into(), files);
        m.insert("transcript".into(), Value::Object(t));
    }
    if let Some(Value::Object(v)) = m.get("voiceOver") {
        let mut v = without_path(v);
        // Neither where the result was saved nor the video it was made from leaves the computer.
        v.remove("sourcePath");
        if let Some(Value::Array(lines)) = v.get("lines") {
            let lines = lines.iter().map(without_takes).collect();
            v.insert("lines".into(), Value::Array(lines));
        }
        if let Some(files) = files_view(&v.get("files").cloned().unwrap_or(Value::Null)) {
            v.insert("files".into(), files);
        }
        m.insert("voiceOver".into(), Value::Object(v));
    }
    if let Some(Value::Object(s)) = m.get("spoken") {
        let mut s = s.clone();
        if let Some(Value::Object(c)) = s.get("convert") {
            let c = without_path(c);
            s.insert("convert".into(), Value::Object(c));
        }
        if let Some(Value::Array(parts)) = s.get("parts") {
            let parts = parts.iter().map(without_takes).collect();
            s.insert("parts".into(), Value::Array(parts));
        }
        m.insert("spoken".into(), Value::Object(s));
    }
}
