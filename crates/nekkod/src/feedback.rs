//! "Send feedback" (#1004): the facts the sheet may share and the quick note
//! itself, posted to Nekko Cloud's `POST /v1/feedback`
//! (`apps/nekko-agent-api/src/feedback.ts`, `spec/platform/send-feedback.md`).
//!
//! `feedback:info` is what the sheet shows and copies: app, version, OS, OS
//! version and CPU type, nothing that identifies the person or the machine.
//! While usage reports are on it also carries the install's support code
//! (`supportCode`, [`crate::telemetry::support_code`]): the same random id the
//! reports carry, so the team can find the errors behind a note.
//! `feedback:send` takes the note and whether to include those facts; the
//! daemon builds them itself, so the renderer can't add a field. An optional
//! third argument carries the sheet's screenshots, which go to
//! `POST /v1/feedback/screenshots` instead: a Nekko Cloud from before
//! screenshots answers 404 there, so the note fails loudly rather than
//! arriving without its images. An optional fourth argument says where the
//! note came from (`{ source, feature, details }`, fixed words such as
//! `next_up` and `todos`, [`origin`]), so Nekko Cloud can file it by feature
//! and keep the thumb and ticked reasons in their own column. The request carries no token, even when
//! someone is signed in to Nekko Cloud.
//!
//! `updates:join` is the setup wizard's optional email: the address (and the
//! name the person gave, if any) joins the `app` list through the same
//! `POST /v1/signups` the website's beta form uses, which stores it in Nekko
//! Cloud's Postgres and sends one confirmation email. An address that couldn't
//! be sent (offline, Nekko Cloud down or busy, the connection switched off) is
//! kept as `settings.userEmailPending` and sent again by [`start_retry`]: a
//! minute after start, then every six hours, until Nekko Cloud takes it or the
//! person changes or clears their email.
//!
//! `waitlist:join` is the Nekko Cloud sign-in's "Join the waitlist" form while
//! sign-up is waitlist-only: the address joins the `cloud` list through the
//! same `POST /v1/signups`. It goes from here rather than from the renderer,
//! whose CSP and origin the API refuses (#4985). The person is looking at the
//! form, so nothing is kept for a later try: an error is shown and they can
//! press the button again.

use crate::routes::Ctx;
use serde_json::{Map, Value, json};

/// The channels served here, with or without a data directory.
pub const CHANNELS: &[&str] = &["feedback:info", "feedback:send", "updates:join", "waitlist:join"];

/// The server's limit, in characters.
const MAX_CHARS: usize = 4000;

/// Screenshots a note may carry, and the base64 length of the largest one (5 MB).
const MAX_SCREENSHOTS: usize = 3;
const MAX_SCREENSHOT_BASE64: usize = (5 * 1024 * 1024usize).div_ceil(3) * 4;

/// Nekko Cloud's API: `NEKKO_CLOUD_URL`, or the hosted one.
pub fn cloud_url() -> String {
    std::env::var("NEKKO_CLOUD_URL")
        .ok()
        .filter(|u| !u.is_empty())
        .unwrap_or_else(|| "https://nekko-agent-api.fly.dev".into())
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    let mut facts = info(&crate::small_services::app_info(&ctx.app.facts));
    // While usage reports are on, the install's support code goes with the app
    // info, so a note can be matched to that install's error reports.
    if let Some(code) = crate::telemetry::support_code() {
        facts["supportCode"] = json!(code);
    }
    match channel {
        "feedback:info" => Ok(facts),
        "feedback:send" => {
            let message = args.first().and_then(Value::as_str).unwrap_or_default();
            let include = args.get(1).and_then(Value::as_bool).unwrap_or(false);
            let mut body = body(message, include.then_some(&facts))?;
            let shots = screenshots(args.get(2))?;
            if !shots.is_empty() {
                body["screenshots"] = Value::Array(shots);
            }
            if let Some(o) = body.as_object_mut() {
                o.extend(origin(args.get(3)));
            }
            send(&cloud_url(), &body).await
        }
        "updates:join" => {
            let email = args.first().and_then(Value::as_str).unwrap_or_default();
            let name = args.get(1).and_then(Value::as_str);
            join_and_record(ctx, &cloud_url(), email, name).await
        }
        "waitlist:join" => {
            let email = args.first().and_then(Value::as_str).unwrap_or_default();
            let marketing = args.get(1).and_then(Value::as_bool).unwrap_or(false);
            let body = waitlist_body(email, marketing, &facts["app"])?;
            join(&cloud_url(), &body).await.map_err(|e| e.message)
        }
        _ => Err(format!("unknown channel {channel}")),
    }
}

/// The sheet's app facts from `app:info` and the OS, each cut to what the server accepts.
pub(crate) fn info(app: &Value) -> Value {
    let edition = if app["edition"] == "desktop" { "desktop" } else { "web" };
    let mut out = Map::new();
    out.insert("app".into(), json!(edition));
    out.insert(
        "version".into(),
        json!(clean(app["version"].as_str().unwrap_or(""), 32).unwrap_or_else(|| "0.0.0".into())),
    );
    out.insert("os".into(), json!(clean(&os_name(), 32).unwrap_or_else(|| "unknown".into())));
    if let Some(v) = sysinfo::System::os_version().and_then(|v| clean(&v, 32)) {
        out.insert("osVersion".into(), json!(v));
    }
    if let Some(a) = clean(std::env::consts::ARCH, 16) {
        out.insert("arch".into(), json!(a));
    }
    Value::Object(out)
}

fn os_name() -> String {
    if cfg!(target_os = "macos") {
        "macOS".into()
    } else if cfg!(windows) {
        "Windows".into()
    } else {
        // The distribution ("Ubuntu"), so its version means something.
        sysinfo::System::name().unwrap_or_else(|| "Linux".into())
    }
}

/// Letters, digits, space and `._+-` only, at most `max` characters; `None` when nothing is left.
fn clean(s: &str, max: usize) -> Option<String> {
    let kept: String =
        s.chars().filter(|c| c.is_ascii_alphanumeric() || " ._+-".contains(*c)).take(max).collect::<String>();
    let kept = kept.trim();
    (!kept.is_empty()).then(|| kept.to_string())
}

fn body(message: &str, facts: Option<&Value>) -> Result<Value, String> {
    let message = message.trim();
    if message.is_empty() {
        return Err("Write a note first.".into());
    }
    if message.chars().count() > MAX_CHARS {
        return Err(format!("Keep it under {MAX_CHARS} characters."));
    }
    let mut out = json!({ "message": message });
    if let Some(f) = facts {
        out["app"] = f.clone();
    }
    Ok(out)
}

/// The privacy policy text the setup wizard links to, as the website's form sends it.
const POLICY_VERSION: &str = "2026-11-03";

/// The privacy policy text the Nekko Cloud waitlist form links to.
const WAITLIST_POLICY_VERSION: &str = "2026-12-10";

/// The address, trimmed, when it looks like one the server will take.
fn valid_email(email: &str) -> Result<&str, String> {
    let email = email.trim();
    let (local, domain) = email.split_once('@').unwrap_or_default();
    if email.len() > 320 || local.is_empty() || !domain.contains('.') || email.chars().any(char::is_whitespace) {
        return Err("Enter a valid email address.".into());
    }
    Ok(email)
}

/// The wizard's signup: only the address and the name the person typed, on the `app` list.
fn signup_body(email: &str, name: Option<&str>) -> Result<Value, String> {
    let email = valid_email(email)?;
    let mut out = json!({
        "email": email, "list": "app", "source": "/app/setup", "marketing": true, "policyVersion": POLICY_VERSION,
    });
    if let Some(name) = name.map(str::trim).filter(|n| !n.is_empty()) {
        out["name"] = json!(name.chars().take(200).collect::<String>());
    }
    Ok(out)
}

/// The Cloud waitlist signup: the address and whether product news is wanted, on the
/// `cloud` list, tagged with the app it came from (`app` is [`info`]'s `app`).
fn waitlist_body(email: &str, marketing: bool, app: &Value) -> Result<Value, String> {
    let email = valid_email(email)?;
    let source = if app == "desktop" { "app-desktop" } else { "app-web" };
    Ok(json!({
        "email": email, "list": "cloud", "source": source, "marketing": marketing, "policyVersion": WAITLIST_POLICY_VERSION,
    }))
}

/// Why a signup didn't reach Nekko Cloud, and whether sending it again later can help.
#[derive(Debug, PartialEq)]
struct JoinError {
    message: String,
    /// Offline, blocked, rate-limited or a server error: worth another try.
    /// Nekko Cloud refusing the address itself (400) is not.
    retry: bool,
}

async fn join(base: &str, body: &Value) -> Result<Value, JoinError> {
    let url = format!("{}/v1/signups", base.trim_end_matches('/'));
    let again = |message: String| JoinError { message, retry: true };
    let res = nekko_net::send("updates-email", nekko_cloud::client().post(url).json(body)).await.map_err(|e| {
        again(if e.is_blocked() {
            e.to_string()
        } else {
            "Couldn't reach Nekko Cloud. Check your connection and try again.".to_string()
        })
    })?;
    match res.status().as_u16() {
        200..=299 => Ok(json!({ "ok": true })),
        429 => Err(again("Too many tries. Try again later.".into())),
        400 => Err(JoinError {
            message: res
                .json::<Value>()
                .await
                .ok()
                .and_then(|v| v["error"].as_str().map(String::from))
                .unwrap_or_else(|| "Enter a valid email address.".into()),
            retry: false,
        }),
        status => Err(again(format!("Nekko Cloud couldn't save the address ({status}). Try again later."))),
    }
}

/// What `settings.userEmailPending` becomes after trying to send `email`:
/// kept when another try can help, cleared otherwise.
fn pending_after(email: &str, outcome: &Result<Value, JoinError>) -> Value {
    match outcome {
        Err(JoinError { retry: true, .. }) => json!(email.trim()),
        _ => Value::Null,
    }
}

/// Sends the address to Nekko Cloud and records in the settings whether it
/// still has to go, so [`start_retry`] can send it later.
async fn join_and_record(ctx: &Ctx, base: &str, email: &str, name: Option<&str>) -> Result<Value, String> {
    let body = signup_body(email, name)?;
    let outcome = join(base, &body).await;
    let pending = pending_after(email, &outcome);
    let now = crate::settings::current(ctx).await;
    if now.get("userEmailPending").unwrap_or(&Value::Null) != &pending {
        crate::settings::update(ctx, json!({ "userEmailPending": pending })).await?;
    }
    outcome.map_err(|e| if e.retry { format!("{} Nekko will try again later.", e.message) } else { e.message })
}

/// What the retry should do with the saved settings.
#[derive(Debug, PartialEq)]
enum Retry {
    Nothing,
    /// The pending address is no longer the person's email: forget it.
    Forget,
    Send {
        email: String,
        name: Option<String>,
    },
}

fn retry_for(settings: &Value) -> Retry {
    let Some(pending) = settings["userEmailPending"].as_str().map(str::trim).filter(|p| !p.is_empty()) else {
        return Retry::Nothing;
    };
    let email = settings["userEmail"].as_str().unwrap_or_default().trim();
    if !email.eq_ignore_ascii_case(pending) {
        return Retry::Forget;
    }
    let name = settings["userName"].as_str().map(str::trim).filter(|n| !n.is_empty()).map(String::from);
    Retry::Send { email: email.to_string(), name }
}

/// When the first retry runs after start, and how often after that.
const FIRST_RETRY: std::time::Duration = std::time::Duration::from_secs(60);
const RETRY_EVERY: std::time::Duration = std::time::Duration::from_secs(6 * 60 * 60);

/// Sends a setup email that didn't reach Nekko Cloud, while this daemon runs.
pub fn start_retry(ctx: Ctx) {
    tokio::spawn(async move {
        tokio::time::sleep(FIRST_RETRY).await;
        loop {
            match retry_for(&crate::settings::current(&ctx).await) {
                Retry::Nothing => {}
                Retry::Forget => {
                    let _ = crate::settings::update(&ctx, json!({ "userEmailPending": null })).await;
                }
                // Switched off in Settings > Connections: wait, rather than log a refusal every time.
                Retry::Send { .. } if !nekko_net::allowed("updates-email") => {}
                Retry::Send { email, name } => {
                    let _ = join_and_record(&ctx, &cloud_url(), &email, name.as_deref()).await;
                }
            }
            tokio::time::sleep(RETRY_EVERY).await;
        }
    });
}

/// The sheet's screenshots as `{ type, data }`: the file name stays on this
/// machine. Nekko Cloud checks the bytes are a real image; this refuses only
/// what it would refuse anyway, before uploading up to 20 MB.
/// A word Nekko Cloud files a note under: a lowercase letter, then up to 39 of
/// `a-z`, `0-9` and `_` (`FEEDBACK_ORIGIN_WORD` in packages/shared/src/feedback.ts).
fn origin_word(v: &Value) -> Option<&str> {
    let s = v.as_str()?;
    let mut chars = s.chars();
    let first_ok = chars.next().is_some_and(|c| c.is_ascii_lowercase());
    (first_ok && s.len() <= 40 && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')).then_some(s)
}

/// The most reasons a note's details carry (`FEEDBACK_MAX_REASONS`).
const MAX_REASONS: usize = 10;

/// The note's `source`, `feature` and `details` (`kind`, `rating`, `reasons`),
/// only those keys and only well-formed words; anything else is left out
/// rather than failing the note.
fn origin(v: Option<&Value>) -> Map<String, Value> {
    let mut out = Map::new();
    let Some(Value::Object(o)) = v else { return out };
    for key in ["source", "feature"] {
        if let Some(word) = o.get(key).and_then(origin_word) {
            out.insert(key.into(), json!(word));
        }
    }
    if let Some(Value::Object(d)) = o.get("details") {
        let mut details = Map::new();
        if let Some(kind) = d.get("kind").and_then(Value::as_str).filter(|k| matches!(*k, "good" | "improve")) {
            details.insert("kind".into(), json!(kind));
        }
        if let Some(rating) = d.get("rating").and_then(Value::as_str).filter(|r| matches!(*r, "up" | "down")) {
            details.insert("rating".into(), json!(rating));
        }
        if let Some(Value::Array(list)) = d.get("reasons") {
            let reasons: Vec<&str> = list.iter().filter_map(origin_word).take(MAX_REASONS).collect();
            if !reasons.is_empty() {
                details.insert("reasons".into(), json!(reasons));
            }
        }
        if !details.is_empty() {
            out.insert("details".into(), Value::Object(details));
        }
    }
    out
}

fn screenshots(v: Option<&Value>) -> Result<Vec<Value>, String> {
    let list = match v {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Array(list)) => list,
        Some(_) => return Err("Couldn't read the screenshots.".into()),
    };
    if list.len() > MAX_SCREENSHOTS {
        return Err(format!("Add up to {MAX_SCREENSHOTS} screenshots."));
    }
    list.iter()
        .map(|s| {
            let kind = s["type"].as_str().filter(|t| matches!(*t, "image/png" | "image/jpeg"));
            let data = s["data"].as_str().filter(|d| {
                !d.is_empty()
                    && d.len() <= MAX_SCREENSHOT_BASE64
                    && d.len().is_multiple_of(4)
                    && d.bytes().all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b))
            });
            match (kind, data) {
                (Some(kind), Some(data)) => Ok(json!({ "type": kind, "data": data })),
                _ => Err("Each screenshot must be a PNG or JPG of up to 5 MB.".into()),
            }
        })
        .collect()
}

async fn send(base: &str, body: &Value) -> Result<Value, String> {
    let with_shots = body.get("screenshots").is_some();
    let path = if with_shots { "/v1/feedback/screenshots" } else { "/v1/feedback" };
    let url = format!("{}{path}", base.trim_end_matches('/'));
    let mut req = nekko_cloud::client().post(url).json(body);
    if with_shots {
        // Up to 20 MB: give a slow connection longer than the client's 60 seconds.
        req = req.timeout(std::time::Duration::from_secs(300));
    }
    let res = nekko_net::send("feedback", req).await.map_err(|e| {
        if e.is_blocked() {
            e.to_string()
        } else {
            "Couldn't reach Nekko Cloud. Check your connection and try again.".to_string()
        }
    })?;
    let status = res.status().as_u16();
    if with_shots && status == 400 {
        let answer: Value = res.json().await.unwrap_or_default();
        if answer["error"] == "bad-screenshot" {
            let n = answer["index"].as_u64().map_or(String::new(), |i| format!(" {}", i + 1));
            return Err(format!("Screenshot{n} isn't a PNG or JPG Nekko Cloud can read. Remove it and try again."));
        }
    }
    match status {
        200..=299 => Ok(json!({ "ok": true })),
        429 => Err("Too many notes. Try again later.".into()),
        // A Nekko Cloud from before screenshots: it stored nothing.
        404 if with_shots => {
            Err("Nekko Cloud can't take screenshots yet. Remove them and send again, or open a GitHub issue.".into())
        }
        413 => Err("The screenshots are too big to send. Remove one and try again.".into()),
        503 if with_shots => Err("Nekko Cloud is busy with other screenshots. Try again in a minute.".into()),
        status => Err(format!("Nekko Cloud couldn't take the note ({status}). Try again, or open a GitHub issue.")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn info_names_only_the_allowed_fields() {
        let facts =
            info(&json!({ "version": "1.4.0", "platform": "darwin", "edition": "desktop", "quitFromPhone": true }));
        let keys: Vec<&str> = facts.as_object().unwrap().keys().map(String::as_str).collect();
        assert!(keys.iter().all(|k| ["app", "version", "os", "osVersion", "arch"].contains(k)), "{keys:?}");
        assert_eq!(facts["app"], "desktop");
        assert_eq!(facts["version"], "1.4.0");
        assert_eq!(facts["arch"], std::env::consts::ARCH);
        assert_eq!(info(&json!({ "version": "1.4.0", "edition": "web" }))["app"], "web");
    }

    #[test]
    fn clean_keeps_what_the_server_accepts() {
        assert_eq!(clean(" 15.1 (24B83) ", 32).as_deref(), Some("15.1 24B83"));
        assert_eq!(clean("<script>", 32).as_deref(), Some("script"));
        assert_eq!(clean("x".repeat(40).as_str(), 32).map(|s| s.len()), Some(32));
        assert_eq!(clean("()", 32), None);
    }

    #[test]
    fn the_body_has_app_info_only_when_asked() {
        let facts = json!({ "app": "web", "version": "1.0.0", "os": "Linux" });
        assert_eq!(body("  slow  ", None).unwrap(), json!({ "message": "slow" }));
        assert_eq!(body("slow", Some(&facts)).unwrap(), json!({ "message": "slow", "app": facts }));
        assert!(body("   ", None).is_err());
        assert!(body(&"🐈".repeat(MAX_CHARS), None).is_ok());
        assert!(body(&"a".repeat(MAX_CHARS + 1), None).is_err());
    }

    #[test]
    fn origin_keeps_only_well_formed_source_and_feature() {
        assert!(origin(None).is_empty());
        assert!(origin(Some(&Value::Null)).is_empty());
        let o = origin(Some(&json!({ "source": "next_up", "feature": "todos", "extra": "x" })));
        assert_eq!(Value::Object(o), json!({ "source": "next_up", "feature": "todos" }));
        let o = origin(Some(&json!({ "source": "Next Up", "feature": "my notes about Ada" })));
        assert!(o.is_empty());
        assert!(origin(Some(&json!({ "source": "a".repeat(41) }))).is_empty());
        assert!(origin(Some(&json!({ "source": "9lives" }))).is_empty());
    }

    #[test]
    fn origin_keeps_only_fixed_words_in_details() {
        let o = origin(Some(&json!({
            "source": "next_up",
            "details": { "rating": "up", "kind": "good", "reasons": ["easy", "Ada's note", 7, "looks"], "note": "hi" },
        })));
        assert_eq!(o["details"], json!({ "kind": "good", "rating": "up", "reasons": ["easy", "looks"] }));
        let o =
            origin(Some(&json!({ "source": "next_up", "details": { "rating": "meh", "reasons": ["Not A Word"] } })));
        assert!(o.get("details").is_none());
        let many: Vec<String> = (0..20).map(|i| format!("r{i}")).collect();
        let o = origin(Some(&json!({ "source": "next_up", "details": { "reasons": many } })));
        assert_eq!(o["details"]["reasons"].as_array().unwrap().len(), MAX_REASONS);
    }

    #[test]
    fn screenshots_keep_type_and_data_only() {
        let png = json!({ "name": "Ada's desktop.png", "type": "image/png", "data": "iVBORw0KGgo=" });
        assert_eq!(screenshots(None).unwrap(), Vec::<Value>::new());
        assert_eq!(screenshots(Some(&json!([]))).unwrap(), Vec::<Value>::new());
        assert_eq!(
            screenshots(Some(&json!([png.clone()]))).unwrap(),
            vec![json!({ "type": "image/png", "data": "iVBORw0KGgo=" })]
        );
        assert!(screenshots(Some(&json!([png.clone(), png.clone(), png.clone(), png]))).is_err());
        assert!(screenshots(Some(&json!([{ "type": "image/gif", "data": "R0lGOA==" }]))).is_err());
        assert!(screenshots(Some(&json!([{ "type": "image/png", "data": "not base64!" }]))).is_err());
        assert!(
            screenshots(Some(&json!([{ "type": "image/png", "data": "A".repeat(MAX_SCREENSHOT_BASE64 + 4) }])))
                .is_err()
        );
        assert!(screenshots(Some(&json!("x"))).is_err());
    }

    /// Answers one HTTP request on a local socket; gives the base URL and, later, the request it saw.
    async fn answer_once(status: &'static str, body: &'static str) -> (String, tokio::task::JoinHandle<String>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut s, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 4096];
            let n = s.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            let res = format!(
                "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            s.write_all(res.as_bytes()).await.unwrap();
            req
        });
        (base, server)
    }

    #[test]
    fn signup_sends_only_the_address_the_name_and_the_list() {
        assert_eq!(
            signup_body(" a@b.co ", Some("  Philip ")).unwrap(),
            json!({ "email": "a@b.co", "name": "Philip", "list": "app", "source": "/app/setup", "marketing": true, "policyVersion": POLICY_VERSION })
        );
        assert!(signup_body("a@b.co", Some(" ")).unwrap().get("name").is_none());
        for bad in ["", "a@b", "@b.co", "a b@c.co", "nope"] {
            assert!(signup_body(bad, None).is_err(), "{bad}");
        }
    }

    #[test]
    fn waitlist_sends_the_address_the_cloud_list_and_the_app() {
        assert_eq!(
            waitlist_body(" a@b.co ", true, &json!("desktop")).unwrap(),
            json!({ "email": "a@b.co", "list": "cloud", "source": "app-desktop", "marketing": true, "policyVersion": WAITLIST_POLICY_VERSION })
        );
        assert_eq!(waitlist_body("a@b.co", false, &json!("web")).unwrap()["source"], "app-web");
        assert_eq!(waitlist_body("a@b.co", false, &json!("web")).unwrap()["marketing"], false);
        for bad in ["", "a@b", "@b.co", "a b@c.co", "nope"] {
            assert!(waitlist_body(bad, false, &json!("desktop")).is_err(), "{bad}");
        }
    }

    #[tokio::test]
    async fn waitlist_join_posts_the_cloud_list_and_explains_failures() {
        let (base, server) = answer_once("202 Accepted", r#"{"ok":true}"#).await;
        let body = waitlist_body("a@b.co", false, &json!("desktop")).unwrap();
        assert_eq!(join(&base, &body).await.unwrap(), json!({ "ok": true }));
        let req = server.await.unwrap();
        assert!(req.starts_with("POST /v1/signups "), "{req}");
        assert!(req.contains(r#""list":"cloud""#), "{req}");
        assert!(req.contains(r#""source":"app-desktop""#), "{req}");
        assert!(!req.to_ascii_lowercase().contains("\norigin:"), "the daemon sends no browser origin: {req}");
        let (base, _server) =
            answer_once("429 Too Many Requests", r#"{"error":"Too many signups. Try again later."}"#).await;
        assert_eq!(join(&base, &body).await.unwrap_err().message, "Too many tries. Try again later.");
    }

    #[tokio::test]
    async fn join_posts_to_signups() {
        let (base, server) = answer_once("202 Accepted", r#"{"ok":true}"#).await;
        assert_eq!(join(&base, &signup_body("a@b.co", None).unwrap()).await.unwrap(), json!({ "ok": true }));
        let req = server.await.unwrap();
        assert!(req.starts_with("POST /v1/signups "), "{req}");
        assert!(req.contains(r#""list":"app""#), "{req}");
    }

    #[tokio::test]
    async fn join_retries_outages_but_not_a_refused_address() {
        let body = signup_body("a@b.co", None).unwrap();
        for (status, retry) in
            [("429 Too Many Requests", true), ("503 Service Unavailable", true), ("400 Bad Request", false)]
        {
            let (base, _server) = answer_once(status, r#"{"error":"Enter a valid email address."}"#).await;
            assert_eq!(join(&base, &body).await.unwrap_err().retry, retry, "{status}");
        }
        // Nothing listening: offline.
        let gone = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", gone.local_addr().unwrap());
        drop(gone);
        assert!(join(&base, &body).await.unwrap_err().retry);
    }

    #[test]
    fn pending_is_kept_only_while_another_try_can_help() {
        let again = || Err(JoinError { message: "offline".into(), retry: true });
        let refused = || Err(JoinError { message: "bad".into(), retry: false });
        assert_eq!(pending_after(" a@b.co ", &again()), json!("a@b.co"));
        assert_eq!(pending_after("a@b.co", &refused()), Value::Null);
        assert_eq!(pending_after("a@b.co", &Ok(json!({ "ok": true }))), Value::Null);
    }

    #[test]
    fn retry_sends_only_the_current_email() {
        assert_eq!(retry_for(&json!({})), Retry::Nothing);
        assert_eq!(retry_for(&json!({ "userEmail": "a@b.co", "userEmailPending": null })), Retry::Nothing);
        assert_eq!(retry_for(&json!({ "userEmail": "a@b.co", "userEmailPending": " " })), Retry::Nothing);
        assert_eq!(
            retry_for(&json!({ "userEmail": "A@b.co", "userEmailPending": "a@b.co", "userName": " Ada " })),
            Retry::Send { email: "A@b.co".into(), name: Some("Ada".into()) }
        );
        // Changed or cleared since: the old address is not sent.
        assert_eq!(retry_for(&json!({ "userEmail": "new@b.co", "userEmailPending": "a@b.co" })), Retry::Forget);
        assert_eq!(retry_for(&json!({ "userEmail": "", "userEmailPending": "a@b.co" })), Retry::Forget);
    }

    #[tokio::test]
    async fn screenshots_fail_loudly_on_a_cloud_without_them() {
        let (base, server) = answer_once("404 Not Found", r#"{"error":"not-found"}"#).await;
        let body = json!({ "message": "hi", "screenshots": [{ "type": "image/png", "data": "iVBORw0KGgo=" }] });
        let err = send(&base, &body).await.unwrap_err();
        assert!(err.starts_with("Nekko Cloud can't take screenshots yet."), "{err}");
        let req = server.await.unwrap();
        assert!(req.starts_with("POST /v1/feedback/screenshots "), "{req}");
    }

    #[tokio::test]
    async fn send_names_the_screenshot_nekko_cloud_refused() {
        let (base, _server) = answer_once("400 Bad Request", r#"{"error":"bad-screenshot","index":1}"#).await;
        let body = json!({ "message": "hi", "screenshots": [{ "type": "image/png", "data": "iVBORw0KGgo=" }] });
        let err = send(&base, &body).await.unwrap_err();
        assert_eq!(err, "Screenshot 2 isn't a PNG or JPG Nekko Cloud can read. Remove it and try again.");
    }

    #[tokio::test]
    async fn send_explains_a_rate_limit() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut s, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 4096];
            let n = s.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            let body = r#"{"error":"rate-limited"}"#;
            let res = format!(
                "HTTP/1.1 429 Too Many Requests\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            s.write_all(res.as_bytes()).await.unwrap();
            req
        });
        let err = send(&base, &json!({ "message": "hi" })).await.unwrap_err();
        assert_eq!(err, "Too many notes. Try again later.");
        let req = server.await.unwrap();
        assert!(req.starts_with("POST /v1/feedback "), "{req}");
        assert!(!req.to_ascii_lowercase().contains("authorization"), "{req}");
    }
}
