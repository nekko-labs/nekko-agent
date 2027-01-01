//! Voice chats for paired phones (spec/phone/voice-chats.md).
//!
//! A phone never names a path. `chat:voiceTurn` carries the task, the typed
//! words and the settings; for a task that works on a recording or video the
//! computer reads the newest file in this chat's own attachments folder, which
//! is where `attachment:upload` put the phone's clip, or the one the phone
//! names by its file name (`attachment`, an earlier upload of the same chat).
//! Narrate with nothing typed reads a named text or Markdown file aloud.
//! A file the person attached on the computer from elsewhere is never picked here.
//! `voice:phoneOptions` lists the voices a chat may use (names and ids only)
//! and which tasks are ready. `voice:resultFetch` hands a reply's file to the
//! phone in pieces, only a file the transcript itself holds or names.

use crate::routes::Ctx;
use base64::Engine;
use nekko_tools::path::native as path;
use serde_json::{Value, json};

pub const CHANNELS: &[&str] = &["chat:voiceTurn", "voice:phoneOptions", "voice:resultFetch"];

/// One piece of a result file (`PHONE_VOICE_POLICY.resultChunkBytes`).
const CHUNK: usize = 3 * 1024 * 1024;
/// The largest result a phone downloads (`resultMaxBytes`).
const MAX_RESULT: u64 = 200_000_000;
/// Saved results a phone may be given: media files only.
const SAVED_EXT: &[&str] = &["mp4", "m4v", "mov", "mkv", "mp3", "wav", "m4a"];

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    match channel {
        "chat:voiceTurn" => {
            if args.len() != 1 {
                return Err("Invalid voice request: expected one request object".into());
            }
            turn(ctx, &args[0]).await
        }
        "voice:phoneOptions" => options(ctx).await,
        "voice:resultFetch" => fetch(ctx, args).await,
        _ => Err(format!("unknown channel {channel}")),
    }
}

/// The attachments folder of a chat on this computer, where phone uploads land.
fn chat_attachments(ctx: &Ctx, session_id: &str) -> String {
    let dir = ctx.profiles.stores_of(session_id).scope.dir().to_string_lossy().into_owned();
    path::join(&[&dir, "attachments", &crate::remote_image::safe_session(session_id)])
}

/// The newest attached file that lives in the chat's own attachments folder.
pub fn uploaded_file(session: &Value, folder: &str) -> Option<String> {
    let prefix = format!("{}{}", folder.trim_end_matches(['/', '\\']), std::path::MAIN_SEPARATOR);
    session
        .get("attachedPaths")?
        .as_array()?
        .iter()
        .filter_map(Value::as_str)
        .rev()
        .find(|p| p.starts_with(&prefix) && !p.split(['/', '\\']).any(|c| c == ".."))
        .map(str::to_owned)
}

/// An attached file of this chat's own folder, by its file name: the newest with that name.
pub fn named_file(session: &Value, folder: &str, name: &str) -> Option<String> {
    let prefix = format!("{}{}", folder.trim_end_matches(['/', '\\']), std::path::MAIN_SEPARATOR);
    session
        .get("attachedPaths")?
        .as_array()?
        .iter()
        .filter_map(Value::as_str)
        .rev()
        .find(|p| {
            p.strip_prefix(&prefix).is_some_and(|rest| rest == name && !rest.contains(['/', '\\']))
                && !p.split(['/', '\\']).any(|c| c == "..")
        })
        .map(str::to_owned)
}

/// The most of a script file Narrate reads (the same cap as typed words, in characters).
const SCRIPT_BYTES: u64 = 400_000;

/// The words of an attached text or Markdown file, for Narrate.
fn script_of(path: &str) -> Result<String, String> {
    let meta = std::fs::metadata(path).map_err(|_| "That file is not there any more.".to_string())?;
    if !meta.is_file() || meta.len() > SCRIPT_BYTES {
        return Err("That file is too long to read aloud from a phone. Open it on the computer.".into());
    }
    let bytes = std::fs::read(path).map_err(|_| "That file could not be read.".to_string())?;
    let text = String::from_utf8_lossy(&bytes).trim().to_string();
    if text.is_empty() {
        return Err("That file has no words to read.".into());
    }
    let max = nekko_remote::phone_voice::prompt_chars();
    if nekko_js::len16(&text) > max {
        return Err(format!("That file is longer than {max} characters. Open it on the computer."));
    }
    Ok(text)
}

async fn turn(ctx: &Ctx, req: &Value) -> Result<Value, String> {
    // The phone gate checked the shape; the computer's own API gets the same strict check.
    if let Some(problem) = nekko_remote::phone_voice::request_problem(req) {
        return Err(format!("Invalid voice request: {problem}"));
    }
    let session_id = req["sessionId"].as_str().unwrap_or_default().to_string();
    let task = req["task"].as_str().unwrap_or_default().to_string();
    let store = ctx.sessions_of(&session_id);
    let id = session_id.clone();
    let session = tokio::task::spawn_blocking(move || store.get(&id)).await.map_err(|e| e.to_string())?;
    let Some(session) = session else { return Err("That chat no longer exists.".into()) };
    // The chat's saved settings, then whatever the request names over them.
    let mut params = session.get("voiceParams").cloned().filter(Value::is_object).unwrap_or_else(|| json!({}));
    if let (Some(into), Some(over)) = (params.as_object_mut(), req.get("params").and_then(Value::as_object)) {
        into.extend(over.iter().map(|(k, v)| (k.clone(), v.clone())));
    }
    params["task"] = json!(task);
    let mut prompt = req.get("prompt").and_then(Value::as_str).unwrap_or_default().to_string();
    let folder = chat_attachments(ctx, &session_id);
    let named = req.get("attachment").and_then(Value::as_str);
    if task == "narrate" {
        if prompt.trim().is_empty() {
            // Nothing typed: the attached text or Markdown file is the script, as on the computer.
            let Some(name) = named else { return Err("Invalid voice request: prompt".into()) };
            let Some(file) = named_file(&session, &folder, name) else {
                return Err("That file is not attached to this chat.".into());
            };
            let read = tokio::task::spawn_blocking(move || script_of(&file)).await.map_err(|e| e.to_string())?;
            prompt = read?;
        }
        return crate::voice_turns::narrate(
            ctx,
            &json!({ "sessionId": session_id, "script": prompt, "params": params }),
        )
        .await;
    }
    let file = match named {
        Some(name) => named_file(&session, &folder, name).ok_or("That file is not attached to this chat.")?,
        None => uploaded_file(&session, &folder).ok_or("Attach a recording or a video from your phone first.")?,
    };
    let mut opts = json!({ "sessionId": session_id, "path": file, "params": params });
    if !prompt.trim().is_empty() {
        opts["prompt"] = json!(prompt);
    }
    match task.as_str() {
        "voiceover" => crate::voice_over::voice_over_turn(ctx, &opts).await,
        "edit" => crate::voice_edit::edit_turn(ctx, &opts).await,
        "convert" => crate::voice_convert::convert(ctx, &opts).await,
        "transcribe" => crate::voice_transcribe::transcribe(ctx, &opts).await,
        _ => Err("Invalid voice request: task".into()),
    }
}

async fn options(ctx: &Ctx) -> Result<Value, String> {
    let packs = &ctx.voice_packs;
    let voices = crate::voice_turns::voices(packs).await?;
    let convert = crate::voice_convert::voices_status(packs);
    let made: Vec<Value> = convert["voices"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|v| json!({ "id": v["id"], "name": v["name"] }))
        .collect();
    let settings = crate::settings::current(ctx).await;
    Ok(json!({
        "voices": voices["voices"],
        "madeVoices": made,
        "ready": {
            "enabled": nekko_js::truthy(settings.pointer("/experimental/voice")),
            "kokoro": voices["kokoro"] == true,
            "transcribe": packs.installed("transcribe"),
            "convert": convert["openvoice"] == true && convert["ffmpeg"] == true,
            "ffmpeg": convert["ffmpeg"] == true,
        },
    }))
}

fn data_url(src: &str) -> Option<(String, Vec<u8>)> {
    let rest = src.strip_prefix("data:")?;
    let (head, body) = rest.split_once(',')?;
    let mime = head.strip_suffix(";base64")?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(body.trim()).ok()?;
    Some((mime.to_string(), bytes))
}

/// One file of a reply, by kind and index: its name, type and where its bytes are.
enum Source {
    Inline(String, Vec<u8>),
    Saved(String),
}

fn result_source(message: &Value, kind: &str, index: usize) -> Option<(String, Source)> {
    let list = match kind {
        "audio" => message.get("audio"),
        "transcript" => message.pointer("/transcript/files"),
        "voiceOver" => message.pointer("/voiceOver/files"),
        _ => None,
    };
    if kind == "saved" {
        if index != 0 {
            return None;
        }
        let p = message
            .pointer("/voiceOver/path")
            .or_else(|| message.pointer("/spoken/convert/path"))
            .and_then(Value::as_str)
            .filter(|p| !p.is_empty())?;
        let ext = std::path::Path::new(p).extension()?.to_str()?.to_ascii_lowercase();
        if !SAVED_EXT.contains(&ext.as_str()) {
            return None;
        }
        let name = std::path::Path::new(p).file_name()?.to_string_lossy().into_owned();
        return Some((name, Source::Saved(p.to_string())));
    }
    let item = list?.as_array()?.get(index)?;
    let (mime, bytes) = data_url(item.get("src")?.as_str()?)?;
    let name = item.get("name").and_then(Value::as_str).unwrap_or("result").to_string();
    Some((name, Source::Inline(mime, bytes)))
}

fn mime_of(name: &str) -> &'static str {
    match std::path::Path::new(name).extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("mp4" | "m4v") => "video/mp4",
        Some("mov") => "video/quicktime",
        Some("mkv") => "video/x-matroska",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        Some("m4a") => "audio/mp4",
        _ => "application/octet-stream",
    }
}

async fn fetch(ctx: &Ctx, args: &[Value]) -> Result<Value, String> {
    if let Some(problem) = nekko_remote::phone_voice::fetch_problem(args) {
        return Err(format!("Invalid result request: {problem}"));
    }
    let s = |i: usize| args[i].as_str().unwrap_or_default().to_string();
    let (chat, message_id, kind) = (s(0), s(1), s(2));
    let index = args[3].as_u64().unwrap_or(0) as usize;
    let offset = args[4].as_u64().unwrap_or(0);
    let store = ctx.sessions_of(&chat);
    let session = tokio::task::spawn_blocking(move || store.get(&chat)).await.map_err(|e| e.to_string())?;
    let message = session
        .as_ref()
        .and_then(|s| s["messages"].as_array())
        .and_then(|l| l.iter().find(|m| m["id"].as_str() == Some(message_id.as_str()) && m["role"] == "assistant"))
        .cloned();
    let Some(message) = message else { return Err("That reply is not in this chat.".into()) };
    let Some((name, source)) = result_source(&message, &kind, index) else {
        return Err("That file is not in this reply.".into());
    };
    let (mime, total, piece) = tokio::task::spawn_blocking(move || -> Result<(String, u64, Vec<u8>), String> {
        match source {
            Source::Inline(mime, bytes) => {
                let total = bytes.len() as u64;
                let from = (offset as usize).min(bytes.len());
                let to = (from + CHUNK).min(bytes.len());
                Ok((mime, total, bytes[from..to].to_vec()))
            }
            Source::Saved(p) => {
                use std::io::{Read as _, Seek as _, SeekFrom};
                let mut f = std::fs::File::open(&p).map_err(|_| "The saved file is not there any more.".to_string())?;
                let meta = f.metadata().map_err(|e| e.to_string())?;
                if !meta.is_file() || meta.len() > MAX_RESULT {
                    return Err("That file is too large to download to a phone. Open it on the computer.".into());
                }
                f.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
                let mut buf = Vec::new();
                f.take(CHUNK as u64).read_to_end(&mut buf).map_err(|e| e.to_string())?;
                Ok((mime_of(&p).to_string(), meta.len(), buf))
            }
        }
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(json!({
        "name": name,
        "mime": mime,
        "total": total,
        "offset": offset,
        "chunk": base64::engine::general_purpose::STANDARD.encode(&piece),
        "done": offset + piece.len() as u64 >= total,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_file_in_the_chats_own_attachments_is_picked() {
        let s = json!({ "attachedPaths": ["/Users/me/secret.mp4", "/d/attachments/s1/a.m4a", "/d/attachments/s1/../x.mp4", "/d/attachments/s10/b.m4a"] });
        let sep = std::path::MAIN_SEPARATOR;
        if sep == '/' {
            assert_eq!(uploaded_file(&s, "/d/attachments/s1").as_deref(), Some("/d/attachments/s1/a.m4a"));
        }
        assert_eq!(uploaded_file(&json!({ "attachedPaths": ["/Users/me/secret.mp4"] }), "/d/attachments/s1"), None);
        assert_eq!(uploaded_file(&json!({}), "/d/attachments/s1"), None);
    }

    #[test]
    fn a_named_file_is_found_only_in_the_chats_own_folder_by_its_exact_name() {
        if std::path::MAIN_SEPARATOR != '/' {
            return;
        }
        let s = json!({ "attachedPaths": ["/Users/me/secret.mp4", "/d/attachments/s1/a.m4a", "/d/attachments/s1/b.m4a", "/d/attachments/s1/a.m4a-2", "/d/attachments/s10/c.m4a", "/d/attachments/s1/sub/d.m4a", "/d/attachments/s1/../e.m4a"] });
        let find = |n: &str| named_file(&s, "/d/attachments/s1", n);
        assert_eq!(find("a.m4a").as_deref(), Some("/d/attachments/s1/a.m4a"));
        assert_eq!(find("b.m4a").as_deref(), Some("/d/attachments/s1/b.m4a"));
        for no in [
            "secret.mp4",
            "c.m4a",
            "d.m4a",
            "sub/d.m4a",
            "../e.m4a",
            "e.m4a",
            "a",
            "",
            "a.m4a/",
            "/d/attachments/s1/a.m4a",
        ] {
            assert_eq!(find(no), None, "{no}");
        }
    }

    #[test]
    fn a_script_file_is_read_whole_or_refused_with_a_reason() {
        let dir = tempfile::tempdir().unwrap();
        let write = |name: &str, bytes: &[u8]| {
            let p = dir.path().join(name);
            std::fs::write(&p, bytes).unwrap();
            p.to_string_lossy().into_owned()
        };
        assert_eq!(script_of(&write("a.md", b"  # Hello\n\nWorld.  \n")).unwrap(), "# Hello\n\nWorld.");
        assert!(script_of(&write("empty.txt", b" \n ")).unwrap_err().contains("no words"));
        assert!(script_of(&write("long.txt", "a".repeat(40_001).as_bytes())).unwrap_err().contains("longer than"));
        assert!(script_of(&write("huge.txt", &vec![b'a'; 400_001])).unwrap_err().contains("too long"));
        assert!(script_of(&dir.path().join("gone.md").to_string_lossy()).unwrap_err().contains("not there"));
    }

    #[test]
    fn a_reply_serves_only_files_it_holds_or_names() {
        let m = json!({ "audio": [{ "src": "data:audio/mp4;base64,aGk=", "name": "a.m4a" }],
            "voiceOver": { "path": "/v/a.mp4", "files": [] }, "spoken": { "convert": { "path": "/etc/passwd" } } });
        assert!(matches!(result_source(&m, "audio", 0), Some((n, Source::Inline(_, b))) if n == "a.m4a" && b == b"hi"));
        assert!(result_source(&m, "audio", 1).is_none());
        assert!(matches!(result_source(&m, "saved", 0), Some((_, Source::Saved(p))) if p == "/v/a.mp4"));
        assert!(result_source(&m, "saved", 1).is_none());
        let m = json!({ "spoken": { "convert": { "path": "/etc/passwd" } } });
        assert!(result_source(&m, "saved", 0).is_none(), "not a media file");
        assert!(result_source(&m, "path", 0).is_none());
    }
}
