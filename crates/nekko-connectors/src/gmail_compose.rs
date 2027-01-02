//! Gmail drafts and sending for workflow actions (#6107, decision 0202): the
//! message a draft is made of, the attachments it carries, and the two calls
//! (`users.drafts.create`, `users.drafts.send`).
//!
//! This is the pure half. Whether an account may do this at all (the
//! "Save drafts and send email" switch, the `gmail.compose` grant) is decided
//! by the daemon's connector accounts before a token reaches here, and a
//! token is used for the one request it is handed to: no error message
//! carries it.

use crate::actions::Outcome;
use crate::http::{Http, Request};
use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use serde_json::{Value, json};
use std::io::Read;
use std::path::{Path, PathBuf};

pub const OPS: &[&str] = &["gmail.createDraft", "gmail.sendDraft"];

const DRAFTS: &str = "https://gmail.googleapis.com/gmail/v1/users/me/drafts";

/// All attachments of one draft together, before encoding. Gmail's message limit is 25 MB and the draft goes
/// up as JSON around a base64 copy of the message, so this stays well under it.
pub const MAX_ATTACHMENT_BYTES: u64 = 5 * 1024 * 1024;
pub const MAX_ATTACHMENTS: usize = 10;
const MAX_BODY_BYTES: usize = 1024 * 1024;
const MAX_RECIPIENTS: usize = 50;

/// Whether `op` is one of this module's.
pub fn is_op(op: &str) -> bool {
    OPS.contains(&op)
}

/// One file of a draft, read.
#[derive(Clone, Debug, PartialEq)]
pub struct Attachment {
    pub name: String,
    pub bytes: Vec<u8>,
}

/* ------------------------------ attachments ------------------------------ */

/// Reads the files `spec` names (one path per line), each inside `root` and
/// nowhere else: a relative path is taken from `root`, an absolute one must
/// already be under it, and a symlink (or `..`) that leads out is refused
/// because the path is resolved before the check. The total size is capped.
pub fn read_attachments(root: Option<&Path>, spec: &str) -> Result<Vec<Attachment>, String> {
    let paths: Vec<&str> = spec.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    if paths.is_empty() {
        return Ok(Vec::new());
    }
    let Some(root) = root else {
        return Err("Attachments need the automation to have a folder. Pick one for it, then try again.".into());
    };
    if paths.len() > MAX_ATTACHMENTS {
        return Err(format!("A draft can carry up to {MAX_ATTACHMENTS} attachments."));
    }
    let root = root.canonicalize().map_err(|_| "The automation's folder cannot be opened.".to_string())?;
    let mut out = Vec::new();
    let mut total: u64 = 0;
    for p in paths {
        if p.chars().any(char::is_control) {
            return Err("An attachment path has a control character in it.".into());
        }
        let wanted = Path::new(p);
        let joined: PathBuf = if wanted.is_absolute() { wanted.to_path_buf() } else { root.join(wanted) };
        let real = joined.canonicalize().map_err(|_| format!("Attachment \"{}\" was not found.", shown(p)))?;
        if !real.starts_with(&root) {
            return Err(format!(
                "Attachment \"{}\" is outside the automation's folder, so it was not attached.",
                shown(p)
            ));
        }
        // Before opening it: Windows refuses to open a folder, which read as "cannot be read".
        if real.is_dir() {
            return Err(format!("Attachment \"{}\" is not a file.", shown(p)));
        }
        let file = std::fs::File::open(&real).map_err(|_| format!("Attachment \"{}\" cannot be read.", shown(p)))?;
        let meta = file.metadata().map_err(|_| format!("Attachment \"{}\" cannot be read.", shown(p)))?;
        if !meta.is_file() {
            return Err(format!("Attachment \"{}\" is not a file.", shown(p)));
        }
        total = total.saturating_add(meta.len());
        if total > MAX_ATTACHMENT_BYTES {
            return Err(format!(
                "The attachments are over the {} MB a draft can carry.",
                MAX_ATTACHMENT_BYTES / (1024 * 1024)
            ));
        }
        // The size can change between the check and the read: read one byte past what is left.
        let mut bytes = Vec::new();
        file.take(MAX_ATTACHMENT_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| format!("Attachment \"{}\" cannot be read.", shown(p)))?;
        if bytes.len() as u64 > MAX_ATTACHMENT_BYTES {
            return Err(format!(
                "The attachments are over the {} MB a draft can carry.",
                MAX_ATTACHMENT_BYTES / (1024 * 1024)
            ));
        }
        let name = real.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "attachment".into());
        out.push(Attachment { name, bytes });
    }
    Ok(out)
}

/// A path as it is shown in a message: short, one line.
fn shown(p: &str) -> String {
    p.chars().take(120).collect()
}

/* ---------------------------- the message itself ---------------------------- */

fn b64_lines(bytes: &[u8]) -> String {
    let enc = STANDARD.encode(bytes);
    let mut out = String::with_capacity(enc.len() + enc.len() / 76 * 2 + 2);
    for chunk in enc.as_bytes().chunks(76) {
        out.push_str(std::str::from_utf8(chunk).unwrap_or(""));
        out.push_str("\r\n");
    }
    out
}

/// Header text for `value`: as it is when it is plain printable ASCII and short, else RFC 2047 encoded words
/// (base64, so nothing in them can end a line), folded between words. Control characters never reach a header:
/// a line break or tab in `value` becomes a space first.
fn header_text(value: &str) -> String {
    let flat: String = value.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let flat = flat.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.is_ascii() && flat.len() <= 60 {
        return flat;
    }
    // 36 bytes of text encode to 48 characters: with "Subject: " and the word markers a line stays under 78.
    let mut words: Vec<String> = Vec::new();
    let mut chunk = String::new();
    for c in flat.chars() {
        if chunk.len() + c.len_utf8() > 36 {
            words.push(format!("=?UTF-8?B?{}?=", STANDARD.encode(chunk.as_bytes())));
            chunk.clear();
        }
        chunk.push(c);
    }
    if !chunk.is_empty() {
        words.push(format!("=?UTF-8?B?{}?=", STANDARD.encode(chunk.as_bytes())));
    }
    words.join("\r\n ")
}

fn address_ok(a: &str) -> bool {
    let Some((local, domain)) = a.split_once('@') else { return false };
    let plain = |c: char| c.is_ascii_graphic() && !"<>()[]\\,;:\"@".contains(c);
    a.len() <= 254
        && !local.is_empty()
        && local.chars().all(plain)
        && !domain.is_empty()
        && !domain.starts_with('.')
        && !domain.ends_with('.')
        && domain.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
}

/// One recipient: `a@b.c` or `Name <a@b.c>`. Anything that could end the header or start another is refused.
fn recipient(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    let bad = || format!("\"{}\" is not an email address.", shown(raw));
    if raw.chars().any(char::is_control) {
        return Err(bad());
    }
    if let Some(open) = raw.rfind('<') {
        let (name, rest) = raw.split_at(open);
        let addr = rest.strip_prefix('<').and_then(|r| r.strip_suffix('>')).ok_or_else(bad)?;
        if !address_ok(addr) {
            return Err(bad());
        }
        let name = name.trim().trim_matches('"').trim();
        if name.is_empty() {
            return Ok(addr.to_string());
        }
        if name.contains(['<', '>']) {
            return Err(bad());
        }
        let shown_name = if name.is_ascii() {
            format!("\"{}\"", name.replace('\\', "\\\\").replace('"', "\\\""))
        } else {
            header_text(name)
        };
        return Ok(format!("{shown_name} <{addr}>"));
    }
    if address_ok(raw) { Ok(raw.to_string()) } else { Err(bad()) }
}

/// The recipients of a `to` field: separated by commas, semicolons or lines.
pub fn recipients(to: &str) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    for part in to.split([',', ';', '\n', '\r']) {
        if part.trim().is_empty() {
            continue;
        }
        out.push(recipient(part)?);
    }
    if out.is_empty() {
        return Err("To needs an email address.".into());
    }
    if out.len() > MAX_RECIPIENTS {
        return Err(format!("A draft can go to up to {MAX_RECIPIENTS} people."));
    }
    Ok(out)
}

fn content_type(name: &str) -> &'static str {
    match name.rsplit('.').next().map(str::to_lowercase).as_deref() {
        Some("pdf") => "application/pdf",
        Some("txt" | "log") => "text/plain",
        Some("md") => "text/markdown",
        Some("csv") => "text/csv",
        Some("html" | "htm") => "text/html",
        Some("json") => "application/json",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("zip") => "application/zip",
        Some("docx") => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        Some("xlsx") => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        Some("pptx") => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        _ => "application/octet-stream",
    }
}

/// A file name for the header: printable ASCII with the characters that mean something to a header made
/// harmless, and the real name beside it in RFC 2231 form.
fn disposition(name: &str) -> String {
    let flat: String = name.chars().filter(|c| !c.is_control()).collect();
    let flat = flat.rsplit(['/', '\\']).next().unwrap_or("").trim().to_string();
    let flat = if flat.is_empty() { "attachment".to_string() } else { flat };
    let ascii: String =
        flat.chars().map(|c| if c.is_ascii_alphanumeric() || " ._-()".contains(c) { c } else { '_' }).collect();
    let pct = crate::js::encode_uri_component(&flat);
    format!("attachment; filename=\"{ascii}\"; filename*=UTF-8''{pct}")
}

/// A boundary that is not in the message: the parts are base64, which has no `-`, so no line can equal it.
fn boundary() -> String {
    use std::hash::{BuildHasher, Hasher};
    let mut h = std::collections::hash_map::RandomState::new().build_hasher();
    h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos()));
    format!("nekko_{:016x}", h.finish())
}

/// The RFC 2822 message of a draft. `to` is checked here, so a caller passing raw text cannot add a header.
pub fn build_message(to: &str, subject: &str, body: &str, attachments: &[Attachment]) -> Result<String, String> {
    if subject.trim().is_empty() {
        return Err("Subject needs some text.".into());
    }
    if body.len() > MAX_BODY_BYTES {
        return Err("The message is too long for a draft.".into());
    }
    let to = recipients(to)?.join(", ");
    let text = body.replace("\r\n", "\n").replace('\r', "\n").replace('\n', "\r\n");
    let mut msg = String::new();
    msg.push_str("MIME-Version: 1.0\r\n");
    msg.push_str(&format!("To: {to}\r\n"));
    msg.push_str(&format!("Subject: {}\r\n", header_text(subject)));
    if attachments.is_empty() {
        msg.push_str("Content-Type: text/plain; charset=\"UTF-8\"\r\nContent-Transfer-Encoding: base64\r\n\r\n");
        msg.push_str(&b64_lines(text.as_bytes()));
        return Ok(msg);
    }
    let b = boundary();
    msg.push_str(&format!("Content-Type: multipart/mixed; boundary=\"{b}\"\r\n\r\n"));
    msg.push_str(&format!(
        "--{b}\r\nContent-Type: text/plain; charset=\"UTF-8\"\r\nContent-Transfer-Encoding: base64\r\n\r\n"
    ));
    msg.push_str(&b64_lines(text.as_bytes()));
    for a in attachments {
        msg.push_str(&format!(
            "--{b}\r\nContent-Type: {}\r\nContent-Disposition: {}\r\nContent-Transfer-Encoding: base64\r\n\r\n",
            content_type(&a.name),
            disposition(&a.name)
        ));
        msg.push_str(&b64_lines(&a.bytes));
    }
    msg.push_str(&format!("--{b}--\r\n"));
    Ok(msg)
}

/* ------------------------------- the calls ------------------------------- */

/// What Google said, in words that carry no token: its own message, short.
fn why(status: u16, body: &str, account: &str) -> String {
    match status {
        401 => format!("Google did not accept the sign-in for {account}. Reconnect it under Connectors."),
        403 => format!(
            "Google refused: {account} has not allowed saving drafts and sending email (it may have been taken back on Google's page). Turn \"Save drafts and send email\" off and on again under Connectors."
        ),
        429 => "Gmail says too many requests were made. Try again later.".into(),
        _ => {
            let said = serde_json::from_str::<Value>(body)
                .ok()
                .and_then(|j| j.pointer("/error/message").and_then(Value::as_str).map(str::to_string))
                .unwrap_or_default();
            let said: String = said.chars().filter(|c| !c.is_control()).take(200).collect();
            if said.is_empty() {
                format!("Gmail refused the request ({status}).")
            } else {
                format!("Gmail refused the request ({status}): {said}")
            }
        }
    }
}

async fn post_json(http: &dyn Http, url: &str, token: &str, body: Value) -> Result<(u16, String), String> {
    let auth = format!("Bearer {token}");
    let req = Request::post(
        url,
        &[("Authorization", auth.as_str()), ("Content-Type", "application/json"), ("Accept", "application/json")],
        Some(body.to_string()),
    );
    http.send(req).await.map(|r| (r.status, r.body)).map_err(|_| "Could not reach Gmail.".to_string())
}

/// `gmail.createDraft`: saves the draft and answers with its id (and nothing else, so `{{steps.<id>.output}}`
/// feeds `gmail.sendDraft`).
pub async fn create_draft(
    http: &dyn Http,
    token: &str,
    account: &str,
    to: &str,
    subject: &str,
    body: &str,
    attachments: &[Attachment],
) -> Outcome {
    let message = match build_message(to, subject, body, attachments) {
        Ok(m) => m,
        Err(e) => return Outcome::fail(e),
    };
    let raw = URL_SAFE_NO_PAD.encode(message.as_bytes());
    let (status, text) = match post_json(http, DRAFTS, token, json!({ "message": { "raw": raw } })).await {
        Ok(r) => r,
        Err(e) => return Outcome::fail(e),
    };
    if !(200..300).contains(&status) {
        return Outcome::fail(why(status, &text, account));
    }
    let id =
        serde_json::from_str::<Value>(&text).ok().and_then(|j| j.get("id").and_then(Value::as_str).map(str::to_string));
    match id.filter(|i| !i.is_empty()) {
        Some(id) => Outcome::ok(id),
        None => Outcome::fail("Gmail did not say which draft it saved."),
    }
}

/// A draft id as Gmail writes them: letters, digits, `_` and `-`.
pub fn draft_id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 100 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// `gmail.sendDraft`: sends exactly the draft with this id (`users.drafts.send`), nothing composed here.
pub async fn send_draft(http: &dyn Http, token: &str, account: &str, draft_id: &str) -> Outcome {
    let id = draft_id.trim();
    if id.is_empty() {
        return Outcome::fail("Draft id is required.");
    }
    if !draft_id_ok(id) {
        return Outcome::fail("That is not a Gmail draft id.");
    }
    let (status, text) = match post_json(http, &format!("{DRAFTS}/send"), token, json!({ "id": id })).await {
        Ok(r) => r,
        Err(e) => return Outcome::fail(e),
    };
    if status == 404 {
        return Outcome::fail(format!(
            "{account} has no draft with that id. It may already have been sent or deleted."
        ));
    }
    if !(200..300).contains(&status) {
        return Outcome::fail(why(status, &text, account));
    }
    let sent =
        serde_json::from_str::<Value>(&text).ok().and_then(|j| j.get("id").and_then(Value::as_str).map(str::to_string));
    Outcome::ok(match sent {
        Some(m) => format!("Sent from {account} (message {m})"),
        None => format!("Sent from {account}"),
    })
}

/// Runs one of [`OPS`] with a token the daemon has already cleared for it. `root` is the automation's folder.
pub async fn run(
    http: &dyn Http,
    op: &str,
    token: &str,
    account: &str,
    params: &Value,
    root: Option<&Path>,
) -> Outcome {
    let s = |k: &str| params.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    match op {
        "gmail.createDraft" => {
            if s("to").trim().is_empty() {
                return Outcome::fail("To is required.");
            }
            if s("subject").trim().is_empty() {
                return Outcome::fail("Subject is required.");
            }
            let spec = s("attachments");
            let root = root.map(Path::to_path_buf);
            let files = tokio::task::spawn_blocking(move || read_attachments(root.as_deref(), &spec)).await;
            let files = match files {
                Ok(Ok(f)) => f,
                Ok(Err(e)) => return Outcome::fail(e),
                Err(_) => return Outcome::fail("The attachments could not be read."),
            };
            create_draft(http, token, account, &s("to"), &s("subject"), &s("body"), &files).await
        }
        "gmail.sendDraft" => send_draft(http, token, account, &s("draftId")).await,
        other => Outcome::fail(format!("Unknown action \"{other}\". Pick one from the action list.")),
    }
}

#[cfg(test)]
mod tests;
