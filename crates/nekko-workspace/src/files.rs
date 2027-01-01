//! The in-app file explorer, viewer and editor, ported from
//! `packages/host/src/files.ts`: `file:read`, `file:write`, `dir:list`.
//!
//! These are driven by the user's own clicks, so like the TS functions they
//! are not jailed to a workspace: the user browses and edits their own files.
//! Sandbox chats never reach them (the agent's file tools are separate).

use nekko_js as js;
use nekko_tools::nodefs;
use nekko_tools::path::native as path;
use serde_json::{Value, json};
use std::io::Read;
use std::path::Path;

/// Editor read cap (1 MB): larger files load partially.
const MAX_READ: usize = 1_000_000;
/// Images and PDFs above this are not inlined.
const MAX_INLINE: u64 = 8_000_000;

pub(crate) fn image_mime(p: &str) -> Option<&'static str> {
    match path::extname(p).to_lowercase().as_str() {
        ".png" => Some("image/png"),
        ".jpg" | ".jpeg" => Some("image/jpeg"),
        ".gif" => Some("image/gif"),
        ".webp" => Some("image/webp"),
        _ => None,
    }
}

/// Does the content start the way its extension says it should?
pub(crate) fn has_signature(mime: &str, buf: &[u8]) -> bool {
    match mime {
        "image/png" => buf.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]),
        "image/jpeg" => buf.len() >= 3 && buf[0] == 255 && buf[1] == 216 && buf[2] == 255,
        "image/gif" => buf.starts_with(b"GIF87a") || buf.starts_with(b"GIF89a"),
        "image/webp" => buf.len() >= 12 && &buf[..4] == b"RIFF" && &buf[8..12] == b"WEBP",
        _ => false,
    }
}

/// The videos the app plays (`videoFile.ts` names the same ones).
fn video_mime(p: &str) -> Option<&'static str> {
    match path::extname(p).to_lowercase().as_str() {
        ".webm" => Some("video/webm"),
        ".mp4" | ".m4v" => Some("video/mp4"),
        ".mov" => Some("video/quicktime"),
        ".ogv" => Some("video/ogg"),
        _ => None,
    }
}

/// Does a video start the way its extension says it should?
fn has_video_signature(mime: &str, head: &[u8]) -> bool {
    match mime {
        "video/webm" => head.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]),
        "video/ogg" => head.starts_with(b"OggS"),
        // The first box of an MPEG-4 or QuickTime file: its size, then its kind.
        _ => {
            head.get(4..8).is_some_and(|kind| [b"ftyp", b"moov", b"mdat", b"wide", b"free"].iter().any(|k| *k == kind))
        }
    }
}

/// Whether `p` names a video on this computer. By its text alone: even asking about a path on a
/// network share would contact that computer.
pub fn names_local_video(p: &str) -> bool {
    Path::new(p).is_absolute() && !p.starts_with('\\') && !p.starts_with("//") && video_mime(p).is_some()
}

/// Whether the file at `p` is a video, by its name and its first bytes.
pub fn is_local_video(p: &str) -> bool {
    let Some(mime) = video_mime(p).filter(|_| names_local_video(p)) else { return false };
    let mut head = Vec::new();
    std::fs::metadata(p).is_ok_and(|m| m.is_file())
        && std::fs::File::open(p).is_ok_and(|f| f.take(12).read_to_end(&mut head).is_ok())
        && has_video_signature(mime, &head)
}

/// How much of a video one read returns.
const VIDEO_PART: u64 = 4_000_000;

/// A part of a local video from byte `from`, for the player in a chat: a long recording
/// arrives in steps, never as one message. `size` and `modified` come with every part, so the
/// caller can tell that the file changed between two. Only a video by name and by content.
pub fn read_video_part(p: &str, from: u64) -> Result<Value, String> {
    use std::io::{Seek, SeekFrom};
    let Some(mime) = video_mime(p).filter(|_| names_local_video(p)) else {
        return Ok(json!({ "state": "unsupported" }));
    };
    let missing = std::fs::metadata(p).map_or(true, |m| !m.is_file());
    if missing {
        return Ok(json!({ "state": "missing" }));
    }
    let fail = |e: std::io::Error| format!("{}: {}", nodefs::code_name(&e), describe(&e));
    let mut file = std::fs::File::open(p).map_err(fail)?;
    let meta = file.metadata().map_err(fail)?;
    let mut head = Vec::new();
    (&mut file).take(12).read_to_end(&mut head).map_err(fail)?;
    if !has_video_signature(mime, &head) {
        return Ok(json!({ "state": "unsupported" }));
    }
    file.seek(SeekFrom::Start(from)).map_err(fail)?;
    let mut part = Vec::new();
    file.take(VIDEO_PART).read_to_end(&mut part).map_err(fail)?;
    let modified = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok());
    Ok(json!({
        "state": "ok",
        "mime": mime,
        "size": meta.len(),
        "modified": modified.map_or(0, |d| d.as_millis() as u64),
        "bytesBase64": base64(&part),
    }))
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub(crate) fn base64(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (u32::from(chunk[0]) << 16)
            | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
            | u32::from(*chunk.get(2).unwrap_or(&0));
        out.push(B64[(n >> 18) as usize & 63] as char);
        out.push(B64[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { B64[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { B64[n as usize & 63] as char } else { '=' });
    }
    out
}

fn empty(truncated: bool, binary: bool) -> Value {
    json!({ "content": "", "truncated": truncated, "binary": binary })
}

/// `readFile(path)`: text up to 1 MB, flagged binary when it holds a NUL
/// byte; a real PNG, JPEG, GIF or WebP up to 8 MB comes back as a data URL.
/// A missing path or a directory reads as empty.
pub fn read_file(p: &str) -> Result<Value, String> {
    let Ok(meta) = std::fs::metadata(p) else { return Ok(empty(false, false)) };
    if meta.is_dir() {
        return Ok(empty(false, false));
    }
    let mime = image_mime(p);
    let pdf = path::extname(p).eq_ignore_ascii_case(".pdf");
    if (pdf || mime.is_some()) && meta.len() > MAX_INLINE {
        return Ok(empty(true, true));
    }
    // A recording can be a gigabyte, and none of it is text: the player reads it in parts.
    if video_mime(p).is_some() && meta.len() > MAX_READ as u64 {
        return Ok(empty(false, true));
    }
    let buf = std::fs::read(p).map_err(|e| format!("{}: {}, open '{p}'", nodefs::code_name(&e), describe(&e)))?;
    // PDFs can contain only ASCII. Never expose one as editable text, even if malformed.
    if pdf {
        if buf.len() as u64 > MAX_INLINE || !buf.starts_with(b"%PDF-") {
            return Ok(empty(buf.len() as u64 > MAX_INLINE, true));
        }
        return Ok(json!({
            "content": "", "binary": true, "truncated": false, "pdfBase64": base64(&buf),
        }));
    }
    if let Some(mime) = mime.filter(|m| has_signature(m, &buf)) {
        return Ok(json!({
            "content": "",
            "binary": true,
            "truncated": false,
            "imageDataUrl": format!("data:{mime};base64,{}", base64(&buf)),
        }));
    }
    let slice = &buf[..buf.len().min(MAX_READ)];
    if slice.contains(&0) {
        return Ok(empty(false, true));
    }
    Ok(json!({
        "content": String::from_utf8_lossy(slice),
        "truncated": buf.len() > MAX_READ,
        "binary": false,
    }))
}

/// Read a bounded, exact copy on explicit download, not a viewer projection.
/// Scoped callers validate the path before invoking this helper.
pub(crate) fn copy_bytes(path: &Path, limit: u64) -> std::io::Result<Value> {
    let meta = path.metadata()?;
    if !meta.is_file() {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "not a file"));
    }
    if meta.len() > limit {
        return Ok(json!({ "truncated": true }));
    }
    let file = std::fs::File::open(path)?;
    let mut buf = Vec::new();
    // Keep the cap even if the file grows after the metadata check.
    file.take(limit + 1).read_to_end(&mut buf)?;
    Ok(if buf.len() as u64 > limit {
        json!({ "truncated": true })
    } else {
        json!({ "truncated": false, "bytesBase64": base64(&buf) })
    })
}

pub fn read_file_copy(p: &str) -> Result<Value, String> {
    copy_bytes(Path::new(p), MAX_INLINE).map_err(|e| format!("{}: {}", nodefs::code_name(&e), describe(&e)))
}

/// Inline chat previews fit common cards without moving the original through IPC.
const THUMB_SIDE: u32 = 768;
const MAX_THUMB_BYTES: usize = 512_000;
const MAX_THUMB_SOURCE: u64 = 32_000_000;

/// A bounded, still WebP for a raster file. GIFs and animated WebPs retain their
/// original animation only when opened. Missing versus unsupported uses the
/// same FileContent flags as the existing explorer read.
pub fn read_image_thumbnail(p: &str) -> Result<Value, String> {
    // Match the chat card’s local-only boundary before touching the filesystem.
    if !std::path::Path::new(p).is_absolute() || p.starts_with('\\') || p.starts_with("//") || image_mime(p).is_none() {
        return Ok(empty(true, true));
    }
    let Ok(meta) = std::fs::metadata(p) else { return Ok(empty(false, false)) };
    if !meta.is_file() {
        return Ok(empty(false, false));
    }
    let Some(bytes) = make_image_preview(p, THUMB_SIDE)? else { return Ok(empty(true, true)) };
    if bytes.len() > MAX_THUMB_BYTES {
        return Ok(empty(true, true));
    }
    Ok(json!({
        "content": "",
        "binary": true,
        "truncated": false,
        "imageDataUrl": format!("data:image/webp;base64,{}", base64(&bytes)),
    }))
}

/// The same bounded decode is used to make a working copy for model inspection.
/// Leave the source alone, honor its orientation, and avoid upscaling.
pub fn make_image_preview(p: &str, side: u32) -> Result<Option<Vec<u8>>, String> {
    use image::{ImageDecoder, ImageFormat, ImageReader, Limits, imageops::FilterType};
    use std::io::{Cursor, Read};

    let Some(mime) = image_mime(p) else { return Ok(None) };
    let mut bytes = Vec::new();
    let file = std::fs::File::open(p).map_err(|e| e.to_string())?;
    if !file.metadata().map_err(|e| e.to_string())?.is_file() {
        return Ok(None);
    }
    file.take(MAX_THUMB_SOURCE + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_THUMB_SOURCE || !has_signature(mime, &bytes) {
        return Ok(None);
    }
    let Some(mut out) = (|| {
        let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format().ok()?;
        let mut limits = Limits::default();
        limits.max_image_width = Some(8_192);
        limits.max_image_height = Some(8_192);
        limits.max_alloc = Some(128 * 1024 * 1024);
        reader.limits(limits);
        let mut decoder = reader.into_decoder().ok()?;
        let (width, height) = decoder.dimensions();
        if u64::from(width) * u64::from(height) > 24_000_000 {
            return None;
        }
        let orientation = decoder.orientation().ok()?;
        let mut image = image::DynamicImage::from_decoder(decoder).ok()?;
        image.apply_orientation(orientation);
        let side = side.clamp(1, 1_600);
        let scaled = if image.width().max(image.height()) > side {
            image.resize(side, side, FilterType::Triangle)
        } else {
            image
        };
        Some(image::DynamicImage::ImageRgba8(scaled.into_rgba8()))
    })() else {
        return Ok(None);
    };
    let mut encoded = Cursor::new(Vec::new());
    out.write_to(&mut encoded, ImageFormat::WebP).map_err(|e| e.to_string())?;
    if side == THUMB_SIDE && encoded.get_ref().len() > MAX_THUMB_BYTES {
        // A noisy screenshot can still exceed the byte cap at 768px.
        out = out.resize(512, 512, FilterType::Triangle);
        encoded = Cursor::new(Vec::new());
        out.write_to(&mut encoded, ImageFormat::WebP).map_err(|e| e.to_string())?;
    }
    Ok(Some(encoded.into_inner()))
}

/// libuv's description of an error, for Node's message shape.
fn describe(e: &std::io::Error) -> &'static str {
    match nodefs::code_name(e) {
        "ENOENT" => "no such file or directory",
        "EACCES" => "permission denied",
        "EPERM" => "operation not permitted",
        "EISDIR" => "illegal operation on a directory",
        "EBUSY" => "resource busy or locked",
        _ => "i/o error",
    }
}

/// `writeFile(path, content)`: creates the parent folders first.
pub fn write_file(p: &str, content: &Value) -> Result<(), String> {
    nodefs::mkdir_p(&path::dirname(p))?;
    let Value::String(content) = content else {
        return Err(format!(
            "The \"data\" argument must be of type string or an instance of Buffer, TypedArray, or DataView. Received {}",
            received(content)
        ));
    };
    nodefs::write_utf8(p, content)
}

/// How Node's ERR_INVALID_ARG_TYPE names a value it got.
fn received(v: &Value) -> String {
    match v {
        Value::Null => "null".into(),
        Value::Bool(b) => format!("type boolean ({b})"),
        Value::Number(n) => format!("type number ({})", js::number_to_string(n.as_f64().unwrap_or(0.0))),
        Value::Array(_) => "an instance of Array".into(),
        Value::Object(_) => "an instance of Object".into(),
        Value::String(_) => "type string".into(),
    }
}

/// `listDir(path)`: folders first, then files, each by `localeCompare`. A
/// missing path lists nothing.
pub fn list_dir(p: &str) -> Result<Value, String> {
    if !nodefs::exists(p) {
        return Ok(json!([]));
    }
    let mut entries: Vec<(String, bool)> = nodefs::read_dir(p)?.into_iter().map(|e| (e.name, e.is_dir)).collect();
    entries.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| js::locale_compare(&a.0, &b.0)));
    Ok(Value::Array(
        entries
            .into_iter()
            .map(|(name, dir)| json!({ "name": name, "path": path::join(&[p, &name]), "dir": dir }))
            .collect(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_copy_is_exact_and_never_returns_a_partial_or_missing_file() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("report.pdf");
        let name = path.to_str().unwrap();
        assert!(read_file_copy(name).is_err());
        assert!(read_file_copy(d.path().to_str().unwrap()).is_err());
        let bytes = b"%PDF-1.7\0\xff";
        std::fs::write(&path, bytes).unwrap();
        assert_eq!(read_file_copy(name).unwrap(), json!({ "truncated": false, "bytesBase64": base64(bytes) }));
        std::fs::File::create(&path).unwrap().set_len(MAX_INLINE + 1).unwrap();
        assert_eq!(read_file_copy(name).unwrap(), json!({ "truncated": true }));
    }

    #[test]
    fn pdf_is_complete_or_not_returned() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sample.PDF");
        let p = path.to_str().unwrap();
        let mut bytes = b"%PDF-1.7\n\0\xff".to_vec();
        bytes.resize(MAX_READ + 1, 42);
        std::fs::write(p, &bytes).unwrap();
        let file = read_file(p).unwrap();
        assert_eq!(file["binary"], true);
        assert_eq!(file["pdfBase64"], base64(&bytes));
        std::fs::write(p, "not a PDF").unwrap();
        assert_eq!(read_file(p).unwrap(), empty(false, true));
        std::fs::File::create(p).unwrap().set_len(MAX_INLINE + 1).unwrap();
        assert_eq!(read_file(p).unwrap(), empty(true, true));
    }

    #[test]
    fn preview_is_small_and_open_reads_the_unchanged_original() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("evidence.png");
        let pixels = image::RgbaImage::from_pixel(2_000, 1_000, image::Rgba([70, 80, 90, 128]));
        pixels.save(&path).unwrap();
        let source = std::fs::read(&path).unwrap();
        let path = path.to_str().unwrap();
        let thumb = read_image_thumbnail(path).unwrap();
        let raw = make_image_preview(path, THUMB_SIDE).unwrap().unwrap();
        let decoded = image::load_from_memory(&raw).unwrap().to_rgba8();
        assert_eq!(decoded.dimensions(), (768, 384));
        assert_eq!(decoded.get_pixel(0, 0)[3], 128);
        assert_eq!(thumb["imageDataUrl"], format!("data:image/webp;base64,{}", base64(&raw)));
        let inspect = make_image_preview(path, 1_200).unwrap().unwrap();
        assert_eq!(image::load_from_memory(&inspect).unwrap().width(), 1_200);
        assert_eq!(std::fs::read(path).unwrap(), source);
        assert_eq!(read_file(path).unwrap()["imageDataUrl"], format!("data:image/png;base64,{}", base64(&source)));
    }

    #[test]
    fn a_video_arrives_in_parts() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("clip.webm");
        let p = path.to_str().unwrap();
        assert_eq!(read_video_part(p, 0).unwrap()["state"], "missing");
        let mut bytes = vec![0x1a, 0x45, 0xdf, 0xa3];
        bytes.resize(VIDEO_PART as usize + 10, 7);
        std::fs::write(&path, &bytes).unwrap();
        let first = read_video_part(p, 0).unwrap();
        assert_eq!((&first["state"], &first["mime"]), (&json!("ok"), &json!("video/webm")));
        assert_eq!(first["size"], bytes.len());
        assert_eq!(first["bytesBase64"], base64(&bytes[..VIDEO_PART as usize]));
        let rest = read_video_part(p, VIDEO_PART).unwrap();
        assert_eq!(rest["bytesBase64"], base64(&bytes[VIDEO_PART as usize..]));
        assert_eq!(rest["modified"], first["modified"]);
        assert_eq!(read_video_part(p, 99_000_000).unwrap()["bytesBase64"], "");
    }

    #[test]
    fn only_a_real_local_video_is_read() {
        let dir = tempfile::tempdir().unwrap();
        let secret = dir.path().join("secret.webm");
        std::fs::write(&secret, "API_KEY=1").unwrap();
        let text = dir.path().join("notes.txt");
        std::fs::write(&text, [0x1a, 0x45, 0xdf, 0xa3]).unwrap();
        for p in
            [secret.to_str().unwrap(), text.to_str().unwrap(), "clip.webm", "//server/clip.webm", r"\\server\clip.webm"]
        {
            assert_eq!(read_video_part(p, 0).unwrap(), json!({ "state": "unsupported" }), "{p}");
            assert!(!is_local_video(p), "{p}");
        }
        let clip = dir.path().join("clip.mov");
        std::fs::write(&clip, b"\0\0\0\x14ftypqt  ").unwrap();
        assert_eq!(read_video_part(clip.to_str().unwrap(), 0).unwrap()["mime"], "video/quicktime");
        assert!(is_local_video(clip.to_str().unwrap()));
    }

    #[test]
    fn preview_does_not_fall_back_to_original_or_touch_network_paths() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("bogus.png");
        let p = path.to_str().unwrap();
        assert_eq!(read_image_thumbnail(p).unwrap(), empty(false, false));
        std::fs::write(p, b"not an image").unwrap();
        assert_eq!(read_image_thumbnail(p).unwrap(), empty(true, true));
        for path in ["//server/share.png", r"\\server\share.png", "relative.png", "https://example.com/shot.png"] {
            assert_eq!(read_image_thumbnail(path).unwrap(), empty(true, true));
        }
    }

    #[test]
    fn encodes_base64_with_padding() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn picks_image_types_by_extension_as_node_extname_does() {
        assert_eq!(image_mime("a/b.PNG"), Some("image/png"));
        assert_eq!(image_mime("a/.png"), None);
        assert_eq!(image_mime("a/..png"), Some("image/png"));
        assert_eq!(image_mime("a/b.png.txt"), None);
    }

    #[test]
    fn rejects_content_that_is_not_text() {
        assert!(
            write_file(&std::env::temp_dir().join("nekko-unused").to_string_lossy(), &Value::Null)
                .unwrap_err()
                .ends_with("Received null")
        );
    }
}
