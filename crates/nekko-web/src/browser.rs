//! The `browser` and `capture` tools, ported from `controlBrowser` and
//! `captureApp` in `packages/host/src/tools.ts` and `validateBrowserInput`
//! in `packages/shared/src/browser-tool.ts`.
//!
//! Every action is asked for first (severity high), with the same prompt
//! text. Dedicated mode and window capture go to the desktop app's bridge
//! (the in-app browser and the window capturer live in Electron main, hidden
//! and unfocusable); existing mode drives the user's own Chromium on a
//! loopback DevTools port the user enabled ([`crate::cdp`], where the TS host
//! used Stagehand and Playwright), and disconnecting never closes it.
//! Screenshots travel as image attachments, never as base64 in the text.

use crate::cdp::Cdp;
use crate::web_task::{self, StopKind, TaskScope};
use nekko_js as js;
use nekko_tools::path::native;
use nekko_tools::{BoxFuture, Cancel, Severity, ToolCall, ToolContext, assert_in_jail, resolve_path};
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const BASIC: &[&str] = &["navigate", "inspect", "click", "fill", "close"];
const DEDICATED: &[&str] = &[
    "wait",
    "type",
    "press",
    "scroll",
    "extract",
    "evaluate",
    "screenshot",
    "tabs",
    "tab_new",
    "tab_switch",
    "tab_close",
    "logs",
    "snapshot",
];
const WAIT_STATES: &[&str] = &["visible", "attached", "hidden", "detached"];
const SCROLL_DIRECTIONS: &[&str] = &["up", "down", "left", "right"];
const EXTRACT_KINDS: &[&str] = &["text", "links"];
const MAX_WAIT_MS: f64 = 20_000.0;
/// The bridge request's time limit.
const BRIDGE_TIMEOUT: Duration = Duration::from_secs(30);

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn is_http_url(v: Option<&Value>) -> bool {
    v.and_then(Value::as_str).is_some_and(|s| {
        s.len() >= 7 && {
            let lower = s.get(..8).unwrap_or(s).to_ascii_lowercase();
            lower.starts_with("http://") || lower.starts_with("https://")
        }
    })
}

fn optional_string<'a>(input: &'a Value, key: &str, max: usize) -> Result<Option<&'a str>, String> {
    match input.get(key) {
        None => Ok(None),
        Some(Value::String(s)) if js::len16(s) <= max => Ok(Some(s)),
        Some(_) => Err(format!("{key} must be a string of at most {max} characters.")),
    }
}

fn finite_in(v: Option<&Value>, lo: f64, hi: f64) -> bool {
    v.and_then(Value::as_f64).is_some_and(|n| n.is_finite() && n >= lo && n <= hi)
}

fn one_of(v: Option<&Value>, set: &[&str]) -> bool {
    v.and_then(Value::as_str).is_some_and(|s| set.contains(&s))
}

/// A snapshot element ref (`@e12`), the shared `/^@e\d+$/`.
fn is_element_ref(s: &str) -> bool {
    s.strip_prefix("@e").is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// `validateBrowserInput(input)`: the action, or why the input cannot run.
pub fn validate_browser_input(input: &Value) -> Result<String, String> {
    let action = match input.get("action").and_then(Value::as_str) {
        Some(a) if BASIC.contains(&a) || DEDICATED.contains(&a) => a.to_string(),
        _ => return Err("Unsupported browser action.".into()),
    };
    let a = action.as_str();
    let selector = optional_string(input, "selector", 500)?;
    let has_selector = selector.is_some_and(|s| !s.is_empty());
    if a == "navigate" && !is_http_url(input.get("url")) {
        return Err("Only HTTP(S) pages can be opened.".into());
    }
    if a == "tab_new" && input.get("url").is_some() && !is_http_url(input.get("url")) {
        return Err("Only HTTP(S) pages can be opened.".into());
    }
    if (a == "click" || a == "fill") && !has_selector {
        return Err("A CSS selector is required.".into());
    }
    if a == "fill"
        && let Some(v) = input.get("value")
        && !matches!(v, Value::String(s) if js::len16(s) <= 10_000)
    {
        return Err("value must be a string of at most 10000 characters.".into());
    }
    if a == "type" && !matches!(input.get("text"), Some(Value::String(s)) if !s.is_empty() && js::len16(s) <= 10_000) {
        return Err("type needs text of at most 10000 characters.".into());
    }
    if a == "press"
        && !matches!(input.get("key"), Some(Value::String(k)) if (1..=50).contains(&k.len()) && k.bytes().all(|b| (0x21..=0x7e).contains(&b)))
    {
        return Err("press needs a key such as Enter, Tab, ArrowDown or Control+A.".into());
    }
    if a == "wait" {
        let text = optional_string(input, "text", 500)?;
        if !has_selector && text.is_none_or(|t| t.is_empty()) {
            return Err("wait needs a selector or text.".into());
        }
        if input.get("state").is_some() && !one_of(input.get("state"), WAIT_STATES) {
            return Err(format!("state must be one of {}.", WAIT_STATES.join(", ")));
        }
    }
    if input.get("timeout_ms").is_some() && !finite_in(input.get("timeout_ms"), 0.0, MAX_WAIT_MS) {
        return Err(format!("timeout_ms must be between 0 and {MAX_WAIT_MS}."));
    }
    if a == "scroll" {
        if input.get("direction").is_some() && !one_of(input.get("direction"), SCROLL_DIRECTIONS) {
            return Err(format!("direction must be one of {}.", SCROLL_DIRECTIONS.join(", ")));
        }
        if input.get("amount").is_some() && !finite_in(input.get("amount"), 1.0, 20_000.0) {
            return Err("amount must be between 1 and 20000 pixels.".into());
        }
    }
    if a == "extract" && input.get("what").is_some() && !one_of(input.get("what"), EXTRACT_KINDS) {
        return Err(format!("what must be one of {}.", EXTRACT_KINDS.join(", ")));
    }
    if a == "evaluate"
        && !matches!(input.get("expression"), Some(Value::String(e)) if !js::trim(e).is_empty() && js::len16(e) <= 5_000)
    {
        return Err("evaluate needs an expression of at most 5000 characters.".into());
    }
    if (a == "tab_switch" || (a == "tab_close" && input.get("tab").is_some()))
        && !input.get("tab").and_then(Value::as_f64).is_some_and(|t| t.fract() == 0.0 && (0.0..=50.0).contains(&t))
    {
        return Err("tab must be a tab index from the tabs action.".into());
    }
    if input.get("visible").is_some() && !input.get("visible").is_some_and(Value::is_boolean) {
        return Err("visible must be a boolean.".into());
    }
    let is_ref = selector.is_some_and(is_element_ref);
    if a == "snapshot" && is_ref {
        return Err("A snapshot scope is a CSS selector, not a ref.".into());
    }
    if a == "scroll" && is_ref {
        return Err("scroll takes a CSS selector; click, fill and type on a ref already scroll it into view.".into());
    }
    Ok(action)
}

/// The desktop app's bridge to its in-app browser and window capturer.
pub trait Bridge: Send + Sync {
    /// POST a request; `(ok, body)` where `ok` is the HTTP status's.
    fn post<'a>(&'a self, body: &'a Value, cancel: &'a Cancel) -> BoxFuture<'a, Result<(bool, Value), String>>;
}

/// The real bridge: `POST <url>` with the bearer token.
pub struct HttpBridge {
    url: String,
    token: String,
    client: reqwest::Client,
}

impl HttpBridge {
    pub fn new(url: String, token: String) -> Self {
        let client = reqwest::Client::builder().no_proxy().build().unwrap_or_default();
        Self { url, token, client }
    }
}

impl Bridge for HttpBridge {
    fn post<'a>(&'a self, body: &'a Value, cancel: &'a Cancel) -> BoxFuture<'a, Result<(bool, Value), String>> {
        Box::pin(async move {
            let req = self
                .client
                .post(&self.url)
                .header("Authorization", format!("Bearer {}", self.token))
                .header("Content-Type", "application/json")
                .body(js::stringify(body));
            let work = async {
                let res = req.send().await.map_err(|_| "fetch failed".to_string())?;
                let ok = res.status().is_success();
                let text = res.text().await.map_err(|_| "terminated".to_string())?;
                let v = serde_json::from_str::<Value>(&text)
                    .map_err(|e| format!("Unexpected JSON from the bridge: {e}"))?;
                Ok((ok, v))
            };
            tokio::select! {
                r = work => r,
                _ = tokio::time::sleep(BRIDGE_TIMEOUT) => Err("The operation was aborted due to timeout".into()),
                _ = cancel.cancelled() => Err("This operation was aborted".into()),
            }
        })
    }
}

/// Which chats have a browser session open, and the existing-mode
/// connections (`dedicatedBrowsers` and `browsers` in tools.ts).
#[derive(Default)]
pub struct Browsers {
    dedicated: Mutex<HashSet<String>>,
    existing: Mutex<HashMap<String, Arc<Cdp>>>,
    /// Each chat's approved web task ([`crate::web_task`]).
    tasks: Mutex<HashMap<String, TaskScope>>,
}

impl Browsers {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    /// Disconnect a chat's existing-mode browser (the browser stays open).
    pub fn forget(&self, session_id: &str) {
        lock(&self.existing).remove(session_id);
        lock(&self.dedicated).remove(session_id);
        lock(&self.tasks).remove(session_id);
    }

    /// The sites of the chat's web task, if one is approved and still in use.
    /// Reading them counts as use.
    pub fn task_sites(&self, session_id: &str) -> Option<Vec<String>> {
        let mut tasks = lock(&self.tasks);
        if tasks.get(session_id).is_some_and(TaskScope::expired) {
            tasks.remove(session_id);
        }
        let scope = tasks.get_mut(session_id)?;
        scope.last_used = std::time::Instant::now();
        Some(scope.sites.clone())
    }

    /// Whether the chat has a live web task that does not cover `host`.
    /// Looking does not count as use, so another tool asking cannot keep a
    /// task alive.
    pub fn outside_task(&self, session_id: &str, host: &str) -> bool {
        lock(&self.tasks).get(session_id).is_some_and(|scope| !scope.expired() && !scope.covers(host))
    }

    fn start_task(&self, session_id: &str, sites: Vec<String>) {
        lock(&self.tasks).insert(session_id.to_string(), TaskScope::new(sites));
    }

    /// Add a site the person approved mid-task; the task's sites afterwards.
    fn add_task_site(&self, session_id: &str, site: String) -> Option<Vec<String>> {
        let mut tasks = lock(&self.tasks);
        let scope = tasks.get_mut(session_id)?;
        scope.add(site);
        Some(scope.sites.clone())
    }
}

/// What a tool returns: `{ toolCallId, output, isError?, images? }`.
fn ok(call: &ToolCall, output: impl Into<String>) -> Value {
    json!({ "toolCallId": call.id, "output": output.into() })
}

fn err(call: &ToolCall, output: impl Into<String>) -> Value {
    json!({ "toolCallId": call.id, "output": output.into(), "isError": true })
}

fn with_image(mut v: Value, data_url: String) -> Value {
    v["images"] = json!([data_url]);
    v
}

async fn approve(call: &ToolCall, ctx: &ToolContext, reason: &str) -> bool {
    tokio::select! {
        ok = ctx.approver.approve(call, reason, Severity::High) => ok,
        _ = ctx.cancel.cancelled() => false,
    }
}

/// A web task's prompt: what it is about goes along as data, so the app can
/// draw a card. `every_mode` asks even in YOLO (paying, a password).
async fn approve_detailed(call: &ToolCall, ctx: &ToolContext, reason: &str, detail: &Value, every_mode: bool) -> bool {
    tokio::select! {
        ok = ctx.approver.approve_detailed(call, reason, detail, every_mode) => ok,
        _ = ctx.cancel.cancelled() => false,
    }
}

/// Keeping a downloaded file: the person's standing choices may answer for a
/// safe file from a site of the task, otherwise it asks in every mode.
async fn approve_download(
    call: &ToolCall,
    ctx: &ToolContext,
    reason: &str,
    detail: &Value,
    host: &str,
    rule: bool,
) -> bool {
    tokio::select! {
        ok = ctx.approver.approve_download(call, reason, detail, host, rule) => ok,
        _ = ctx.cancel.cancelled() => false,
    }
}

/// The files a step started downloading. The bridge holds each one outside
/// the person's folders; here the person (or their standing choice) decides
/// whether it is kept, and only then does it reach the chat's folder. Returns
/// what the model is told about each.
async fn settle_downloads(
    call: &ToolCall,
    ctx: &ToolContext,
    sid: &str,
    bridge: &dyn Bridge,
    browsers: &Browsers,
    sites: &[String],
    downloads: &[Value],
) -> Vec<String> {
    let folder = ctx.default_cwd.clone().or_else(|| ctx.workspaces.first().map(|w| w.path.clone()));
    let mut notes = Vec::new();
    for download in downloads.iter().take(web_task::MAX_DOWNLOADS) {
        let text = |key: &str| download.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
        let (id, host) = (text("id"), text("host"));
        if id.is_empty() {
            continue;
        }
        let name = web_task::download_name(&text("name"));
        let drop = || async {
            let _ = web_task_op(bridge, &Cancel::new(), sid, "downloadDrop", json!({ "id": id })).await;
        };
        let Some(folder) = folder.as_deref() else {
            drop().await;
            notes.push(format!("{name} was not saved: this chat has no folder to save it in."));
            continue;
        };
        let safe = web_task::safe_download(&name);
        let bytes = download.get("bytes").and_then(Value::as_u64).unwrap_or(0);
        let rule = safe && !host.is_empty() && web_task::host_in_sites(&host, sites);
        let from = if host.is_empty() { "this page" } else { &host };
        let reason = web_task::download_reason(&name, from, bytes, safe, folder);
        let detail = json!({
            "kind": "download", "name": name, "host": host, "bytes": bytes, "safe": safe, "folder": folder, "rule": rule,
        });
        if !approve_download(call, ctx, &reason, &detail, &host, rule).await {
            drop().await;
            let why = ctx.approver.decline_reason(call);
            let why = why.as_deref().and_then(web_task::decline_note).map(|n| format!(" {n}")).unwrap_or_default();
            notes.push(format!(
                "{name} was not saved: the person chose not to keep it. Do not download it again another way.{why}"
            ));
            continue;
        }
        let deadline = tokio::time::Instant::now() + web_task::DOWNLOAD_LIMIT;
        let note = loop {
            let wait = json!({ "id": id, "dir": folder, "name": name });
            match web_task_op(bridge, &ctx.cancel, sid, "downloadSave", wait).await {
                Ok(v) if v.get("done") == Some(&json!(true)) => {
                    break match v.get("path").and_then(Value::as_str) {
                        Some(path) => format!("Saved {name} to {path}."),
                        None => format!("{name} did not finish downloading; nothing was saved."),
                    };
                }
                Ok(_) if tokio::time::Instant::now() < deadline && !ctx.cancel.is_cancelled() => {
                    // A long download is use: the task does not run out meanwhile.
                    browsers.task_sites(sid);
                }
                other => {
                    drop().await;
                    break match other {
                        Err(e) => format!("{name} was not saved: {e}"),
                        Ok(_) => format!("{name} was not saved: the download took too long or was stopped."),
                    };
                }
            }
        };
        notes.push(note);
    }
    notes
}

/// A web task request to the bridge that is not a page action.
async fn web_task_op(bridge: &dyn Bridge, cancel: &Cancel, sid: &str, op: &str, extra: Value) -> Result<Value, String> {
    let mut body = extra.as_object().cloned().unwrap_or_default();
    body.insert("tool".into(), json!("webTask"));
    body.insert("op".into(), json!(op));
    body.insert("sessionId".into(), json!(sid));
    let (status_ok, result) = bridge.post(&Value::Object(body), cancel).await?;
    if status_ok {
        return Ok(result);
    }
    Err(result
        .get("error")
        .filter(|e| !e.is_null())
        .map(js::display)
        .unwrap_or_else(|| "In-app browser action failed.".into()))
}

/// `action: "sign_in"`: hand the window to the person to sign in. Asked in
/// every mode, because a password follows; the tool then waits for them to
/// close the window. Nothing reads or drives the page meanwhile.
async fn sign_in(
    call: &ToolCall,
    ctx: &ToolContext,
    sid: &str,
    bridge: Option<&dyn Bridge>,
    browsers: &Browsers,
) -> Value {
    let Some(sites) = browsers.task_sites(sid) else {
        return err(call, "Signing in is part of a web task. Declare the task first (action: task).");
    };
    let Some(bridge) = bridge else {
        return err(call, "In-app browser is unavailable. Restart the desktop app to enable it.");
    };
    let here = match web_task_op(bridge, &ctx.cancel, sid, "where", json!({ "sites": sites })).await {
        Ok(v) => v,
        Err(e) => return err(call, e),
    };
    let host = here.get("host").and_then(Value::as_str).unwrap_or_default().to_string();
    if host.is_empty() || !web_task::host_in_sites(&host, &sites) {
        return err(call, "Open the sign-in page on one of the task's sites first, then call sign_in.");
    }
    let detail = json!({ "kind": "sign_in", "host": host });
    if !approve_detailed(call, ctx, &web_task::sign_in_reason(&host), &detail, true).await {
        return err(
            call,
            "Not approved: the person chose not to sign in. Carry on with what does not need it, or ask what they would like instead.",
        );
    }
    if let Err(e) = web_task_op(bridge, &ctx.cancel, sid, "signIn", json!({ "sites": sites })).await {
        return err(call, e);
    }
    let deadline = tokio::time::Instant::now() + web_task::SIGN_IN_LIMIT;
    loop {
        match web_task_op(bridge, &ctx.cancel, sid, "signInWait", json!({})).await {
            Ok(v) if v.get("done") == Some(&json!(true)) => {
                // Signing in is use: the task does not run out while they type.
                browsers.task_sites(sid);
                return ok(
                    call,
                    format!(
                        "The person closed the sign-in window on {host}. Take a snapshot to see whether they are signed in."
                    ),
                );
            }
            Ok(_) if tokio::time::Instant::now() < deadline && !ctx.cancel.is_cancelled() => {
                browsers.task_sites(sid);
            }
            other => {
                // Stopped, timed out or failed: take the window back whatever happened.
                let _ = web_task_op(bridge, &Cancel::new(), sid, "signInEnd", json!({})).await;
                return err(call, match other {
                    Err(e) => e,
                    Ok(_) => "The sign-in window was open for 10 minutes and has been closed. Ask the person whether they want to try again.".to_string(),
                });
            }
        }
    }
}

/// `action: "sign_out"`: forget a site's sign-in, or every site's.
async fn sign_out(
    call: &ToolCall,
    ctx: &ToolContext,
    sid: &str,
    bridge: Option<&dyn Bridge>,
    browsers: &Browsers,
) -> Value {
    let site = match call.input.get("site") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => match web_task::normalize_site(s) {
            Ok(site) => Some(site),
            Err(e) => return err(call, e),
        },
        Some(_) => return err(call, "site is a host such as example.com; leave it out to sign out of every site."),
    };
    let Some(bridge) = bridge else {
        return err(call, "In-app browser is unavailable. Restart the desktop app to enable it.");
    };
    if !approve(call, ctx, &web_task::sign_out_reason(site.as_deref())).await {
        return err(call, "Sign-out not approved.");
    }
    // The bridge closes the pages that held the sign-in.
    lock(&browsers.dedicated).remove(sid);
    match web_task_op(bridge, &ctx.cancel, sid, "signOut", json!({ "site": site })).await {
        Ok(v) => ok(call, v.get("output").and_then(Value::as_str).unwrap_or("Signed out.")),
        Err(e) => err(call, e),
    }
}

/// `action: "task"`: ask once for the whole task (spec/agents/web-tasks.md).
async fn start_task(
    call: &ToolCall,
    ctx: &ToolContext,
    sid: &str,
    bridge: Option<&dyn Bridge>,
    browsers: &Browsers,
) -> Value {
    let input = &call.input;
    if input.get("mode").and_then(Value::as_str) != Some("dedicated") {
        return err(call, "A web task runs in dedicated mode (the in-app browser).");
    }
    if lock(&browsers.existing).contains_key(sid) {
        return err(call, "Close the current browser session before switching modes or ports.");
    }
    let goal = match input.get("goal") {
        Some(Value::String(g)) if !js::trim(g).is_empty() && js::len16(g) <= web_task::MAX_GOAL => {
            js::trim(g).to_string()
        }
        _ => {
            return err(
                call,
                format!(
                    "task needs a goal: one plain sentence of at most {} characters saying what you will do.",
                    web_task::MAX_GOAL
                ),
            );
        }
    };
    let raw: Option<Vec<String>> = input
        .get("sites")
        .and_then(Value::as_array)
        .and_then(|a| a.iter().map(|s| s.as_str().map(str::to_string)).collect());
    let Some(raw) = raw else {
        return err(call, "task needs sites: the hosts you will use, for example [\"example.com\"].");
    };
    let sites = match web_task::normalize_sites(&raw) {
        Ok(s) => s,
        Err(e) => return err(call, e),
    };
    for site in &sites {
        if let Some(blocked) = web_task::blocked_site(site, &ctx.web_task_blocked) {
            return err(call, web_task::blocked_reason(blocked));
        }
        if let Err(e) = nekko_net::check("web-tools", site) {
            return err(call, e);
        }
    }
    let detail = json!({ "kind": "task", "goal": goal, "sites": sites });
    if !approve_detailed(call, ctx, &web_task::task_reason(&goal, &sites), &detail, false).await {
        let why = ctx.approver.decline_reason(call);
        let why = why.as_deref().and_then(web_task::decline_note).map(|n| format!(" {n}")).unwrap_or_default();
        return err(call, format!("Web task not approved.{why}"));
    }
    // A task works in the browser that keeps sign-ins. Pages the chat had
    // open belong to its own private one: close them, nothing carries over.
    if lock(&browsers.dedicated).remove(sid)
        && let Some(bridge) = bridge
    {
        let _ = bridge.post(&json!({ "action": "close", "sessionId": sid }), &ctx.cancel).await;
    }
    browsers.start_task(sid, sites.clone());
    ok(call, web_task::task_started(&sites))
}

/// `String(v)`, for values a template literal shows.
fn show(v: Option<&Value>) -> String {
    match v {
        None => "undefined".into(),
        Some(v) => js::display(v),
    }
}

/// The approval prompt for a browser action, after its checks pass.
pub fn browser_reason(input: &Value, mode: &str, action: &str) -> String {
    let url = if action == "navigate" || action == "tab_new" {
        input.get("url").filter(|v| !v.is_null()).map(js::display).unwrap_or_default()
    } else {
        String::new()
    };
    let selector = input.get("selector").filter(|v| !v.is_null()).map(js::display).unwrap_or_default();
    let detail = match action {
        "evaluate" => format!(" {}", js::slice16(&show(input.get("expression")), 300)),
        "type" => format!(" {}", js::stringify(&json!(js::slice16(&show(input.get("text")), 120)))),
        "press" => format!(" {}", show(input.get("key"))),
        "wait" if selector.is_empty() => {
            let text = input.get("text").filter(|v| !v.is_null()).map(js::display).unwrap_or_default();
            format!(" text {}", js::stringify(&json!(text)))
        }
        "tab_switch" | "tab_close" => {
            format!(
                " {}",
                input.get("tab").filter(|v| !v.is_null()).map(js::display).unwrap_or_else(|| "current".into())
            )
        }
        _ => String::new(),
    };
    // The browser resolves and follows redirects itself, so this is only the
    // first address; the approval is the gate.
    let local = url::Url::parse(js::trim(&url)).ok().and_then(|u| crate::netguard::local_host(&u)).is_some();
    let disclosure = match action {
        "screenshot" => " Page pixels will be sent to the selected chat model for inspection.",
        "evaluate" => " The expression runs as script inside the page.",
        _ if local => " This address is on this computer or your local network, not the public internet.",
        _ => "",
    };
    let url = if url.is_empty() { url } else { format!(" {url}") };
    let selector = if selector.is_empty() { selector } else { format!(" {selector}") };
    format!("Browser {mode}: {action}{url}{selector}{detail}.{disclosure}")
}

/// The checks `controlBrowser` makes before asking: the mode, the action and
/// the port, or the error the tool returns.
pub fn browser_preflight(input: &Value) -> Result<(String, String, Option<u16>), String> {
    let mode = input.get("mode").and_then(Value::as_str);
    if input.get("visible").is_some()
        && (!input.get("visible").is_some_and(Value::is_boolean) || mode != Some("dedicated"))
    {
        return Err("visible is a boolean for dedicated mode only.".into());
    }
    let mode = match mode {
        Some(m @ ("dedicated" | "existing")) => m.to_string(),
        _ => return Err("Choose dedicated or existing browser mode.".into()),
    };
    let action = validate_browser_input(input)?;
    if mode == "existing" && DEDICATED.contains(&action.as_str()) {
        return Err(format!(
            "The {action} action needs dedicated mode (the in-app browser). Existing mode supports navigate, inspect, click, fill and close."
        ));
    }
    let port = if mode == "existing" {
        let n = match input.get("port") {
            None | Some(Value::Null) => 9222.0,
            Some(v) => js::to_number(Some(v)),
        };
        if !(n.fract() == 0.0 && (1.0..=65535.0).contains(&n)) {
            return Err("CDP port must be a local TCP port.".into());
        }
        Some(n as u16)
    } else {
        None
    };
    Ok((mode, action, port))
}

/// `controlBrowser(call, opts)`.
pub async fn browser_tool(
    call: &ToolCall,
    ctx: &ToolContext,
    allow: bool,
    bridge: Option<&dyn Bridge>,
    browsers: &Browsers,
) -> Value {
    let Some(sid) = ctx.session_id.clone().filter(|s| !s.is_empty() && allow) else {
        return err(call, "Browser control is available only in a local desktop chat.");
    };
    let input = &call.input;
    match input.get("action").and_then(Value::as_str) {
        Some("task") => return start_task(call, ctx, &sid, bridge, browsers).await,
        Some("sign_in" | "sign_out") if input.get("mode").and_then(Value::as_str) != Some("dedicated") => {
            return err(call, "Signing in and out is for dedicated mode (the in-app browser).");
        }
        Some("sign_in") => return sign_in(call, ctx, &sid, bridge, browsers).await,
        Some("sign_out") => return sign_out(call, ctx, &sid, bridge, browsers).await,
        _ => {}
    }
    let (mode, action, port) = match browser_preflight(input) {
        Ok(p) => p,
        Err(e) => return err(call, e),
    };
    // Opening a page the agent named is a web-tools connection (Settings > Connections).
    if (action == "navigate" || action == "tab_new")
        && let Some(u) = input.get("url").and_then(Value::as_str).and_then(|u| url::Url::parse(js::trim(u)).ok())
        && let Err(e) = nekko_net::check("web-tools", u.host_str().unwrap_or_default())
    {
        return err(call, e);
    }
    let existing = lock(&browsers.existing).get(&sid).cloned();
    if (mode == "existing" && lock(&browsers.dedicated).contains(&sid))
        || existing.as_ref().is_some_and(|e| mode != "existing" || Some(e.port()) != port)
    {
        return err(call, "Close the current browser session before switching modes or ports.");
    }
    // An approved web task covers its sites: no prompt for each step. Opening
    // a site outside it still asks, and adds the site when the person agrees.
    // (The bridge stops an address outside the task before anything loads.)
    let mut task = if mode == "dedicated" { browsers.task_sites(&sid) } else { None };
    if task.is_none() && !approve(call, ctx, &browser_reason(input, &mode, &action)).await {
        return err(call, "Browser action not approved.");
    }
    if mode == "dedicated" {
        let Some(bridge) = bridge else {
            return err(call, "In-app browser is unavailable. Restart the desktop app to enable it.");
        };
        if action == "close" {
            lock(&browsers.tasks).remove(&sid);
        }
        let mut body = input.as_object().cloned().unwrap_or_default();
        body.remove("confirmed");
        body.remove("sites");
        body.insert("sessionId".into(), json!(sid));
        if let Some(sites) = &task {
            body.insert("sites".into(), json!(sites));
        }
        // The bridge answers with a stop instead of acting when the step would
        // pay, type a password, send, delete, run a script or act on a site
        // outside the task. Ask, then send the step again with the stop confirmed.
        let mut confirmed: Vec<&'static str> = Vec::new();
        let (status_ok, result) = loop {
            let (status_ok, result) = match bridge.post(&Value::Object(body.clone()), &ctx.cancel).await {
                Ok(r) => r,
                Err(e) => return err(call, e),
            };
            let Some(stop) = result.get("stop").filter(|s| status_ok && s.is_object()) else {
                break (status_ok, result);
            };
            let Some(kind) = stop.get("kind").and_then(Value::as_str).and_then(StopKind::parse) else {
                return err(call, "In-app browser stopped for a reason this version does not know. Update the app.");
            };
            if confirmed.contains(&kind.as_str()) || confirmed.len() >= 3 {
                return err(call, "In-app browser did not accept the confirmation; nothing was done.");
            }
            let text = |key: &str| stop.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
            let (label, host, expression) = (text("label"), text("host"), show(input.get("expression")));
            let reason = web_task::stop_reason(
                kind,
                &action,
                js::slice16(&label, 120),
                input.get("key").and_then(Value::as_str),
                &host,
                js::slice16(&expression, 300),
            );
            // Outside a task the step itself was just approved; only what asks
            // in every mode asks again.
            // A site the kept browser is signed in to is not entered on the mode's say-so.
            let signed_in = kind == StopKind::Site && stop.get("signedIn") == Some(&json!(true));
            let reason = if signed_in { web_task::signed_in_site_reason(&host) } else { reason };
            // A site the person blocked is refused without asking.
            if kind == StopKind::Site
                && let Some(blocked) = web_task::blocked_site(&host, &ctx.web_task_blocked)
            {
                return err(call, web_task::blocked_reason(blocked));
            }
            let detail = json!({
                "kind": "stop",
                "stop": kind.as_str(),
                "host": host,
                "step": web_task::stop_step(&action, js::slice16(&label, 120), input.get("key").and_then(Value::as_str)),
                "signedIn": signed_in,
            });
            let agreed = if kind.always() || signed_in {
                approve_detailed(call, ctx, &reason, &detail, true).await
            } else if task.is_some() {
                approve_detailed(call, ctx, &reason, &detail, false).await
            } else {
                true
            };
            if !agreed {
                return err(call, web_task::declined_because(kind, ctx.approver.decline_reason(call).as_deref()));
            }
            if kind == StopKind::Site && !host.is_empty() {
                task = browsers.add_task_site(&sid, host);
                if let Some(sites) = &task {
                    body.insert("sites".into(), json!(sites));
                }
            }
            confirmed.push(kind.as_str());
            body.insert("confirmed".into(), json!(confirmed));
        };
        if status_ok {
            if action == "close" {
                lock(&browsers.dedicated).remove(&sid);
            } else {
                lock(&browsers.dedicated).insert(sid.clone());
            }
        }
        if !status_ok {
            return err(
                call,
                result
                    .get("error")
                    .filter(|e| !e.is_null())
                    .map(js::display)
                    .unwrap_or_else(|| "In-app browser action failed.".into()),
            );
        }
        let mut output = result.get("output").filter(|o| !o.is_null()).map(js::display);
        if let (Some(sites), Some(downloads)) = (&task, result.get("downloads").and_then(Value::as_array)) {
            let notes = settle_downloads(call, ctx, &sid, bridge, browsers, sites, downloads).await;
            if !notes.is_empty() {
                let before = output.take().filter(|o| !o.is_empty());
                output = Some(before.into_iter().chain(notes).collect::<Vec<_>>().join("\n"));
            }
        }
        if action == "screenshot" {
            let image = result.get("image");
            let data = image.and_then(|i| i.get("data")).and_then(Value::as_str).filter(|d| !d.is_empty());
            let mime_ok = image.and_then(|i| i.get("mime")) == Some(&json!("image/png"));
            let Some(data) = data.filter(|d| mime_ok && d.len() <= 7 * 1024 * 1024) else {
                return err(call, "In-app browser returned an invalid screenshot.");
            };
            let text = format!(
                "{}\nPixels attached to the selected model; vision support is required.",
                output.unwrap_or_else(|| "Screenshot taken.".into())
            );
            return with_image(ok(call, text), format!("data:image/png;base64,{data}"));
        }
        return ok(call, output.unwrap_or_default());
    }
    let port = port.unwrap_or(9222);
    if action == "close" {
        // Only the connection closes; the browser is the user's.
        lock(&browsers.existing).remove(&sid);
        return ok(call, "Browser session disconnected.");
    }
    let cdp = match existing.filter(|c| c.alive()) {
        Some(c) => c,
        None => match Cdp::connect(port).await {
            Ok(c) => {
                let c = Arc::new(c);
                lock(&browsers.existing).insert(sid.clone(), c.clone());
                c
            }
            Err(e) => return err(call, e),
        },
    };
    let run = async {
        let Some(page) = cdp.active_page().await? else {
            return Ok::<Value, String>(err(call, "No active browser tab. Open a page and try again."));
        };
        let selector = input.get("selector").and_then(Value::as_str).unwrap_or_default();
        match action.as_str() {
            "navigate" => page.goto(input.get("url").and_then(Value::as_str).unwrap_or_default()).await?,
            "click" => page.click(selector).await?,
            "fill" => {
                page.fill(selector, input.get("value").and_then(Value::as_str).unwrap_or_default()).await?;
                return Ok(ok(call, "Field filled."));
            }
            _ => {}
        }
        Ok(ok(call, page.read().await?))
    };
    tokio::select! {
        r = run => r.unwrap_or_else(|e| err(call, e)),
        _ = ctx.cancel.cancelled() => err(call, "Browser action cancelled."),
    }
}

/// `fs.realpathSync(p)` as a plain path (no `\\?\` prefix on Windows).
fn realpath(p: &str) -> Result<String, String> {
    let real =
        std::fs::canonicalize(p).map_err(|e| format!("{}: {e}, realpath '{p}'", nekko_tools::node_error_code(&e)))?;
    let s = real.to_string_lossy().into_owned();
    #[cfg(windows)]
    {
        if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
            return Ok(format!(r"\\{rest}"));
        }
        if let Some(rest) = s.strip_prefix(r"\\?\") {
            return Ok(rest.to_string());
        }
    }
    Ok(s)
}

fn dirname(p: &str) -> String {
    native::resolve(&[p, ".."])
}

fn outside(rel: &str) -> bool {
    rel.starts_with("..") || native::is_absolute(rel)
}

/// `Buffer.from(s, 'base64')`: lenient, as Node is (url-safe letters
/// accepted, anything else skipped, decoding stops at padding).
pub fn decode_base64(s: &str) -> Vec<u8> {
    let value = |c: u8| -> Option<u8> {
        Some(match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => return None,
        })
    };
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0u32);
    for &c in s.as_bytes() {
        if c == b'=' {
            break;
        }
        let Some(v) = value(c) else { continue };
        acc = (acc << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    out
}

fn encode_base64(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (u32::from(chunk[0]) << 16)
            | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
            | u32::from(*chunk.get(2).unwrap_or(&0));
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

/// The checks on a capture's input before any file system work.
pub fn capture_input_error(input: &Value) -> Option<&'static str> {
    if !one_of(input.get("action"), &["list", "screenshot", "record"]) {
        return Some("Choose list, screenshot, or record.");
    }
    if input.get("inspect").is_some_and(|v| !v.is_boolean()) {
        return Some("inspect must be a boolean.");
    }
    None
}

/// `captureApp(call, opts)`.
pub async fn capture_tool(call: &ToolCall, ctx: &ToolContext, allow: bool, bridge: Option<&dyn Bridge>) -> Value {
    match capture(call, ctx, allow, bridge).await {
        Ok(v) => v,
        Err(e) => err(call, e),
    }
}

async fn capture(
    call: &ToolCall,
    ctx: &ToolContext,
    allow: bool,
    bridge: Option<&dyn Bridge>,
) -> Result<Value, String> {
    let Some(sid) = ctx.session_id.clone().filter(|s| !s.is_empty() && allow) else {
        return Ok(err(call, "Window capture is available only in a local desktop chat."));
    };
    let input = &call.input;
    if let Some(e) = capture_input_error(input) {
        return Ok(err(call, e));
    }
    let action = input.get("action").and_then(Value::as_str).unwrap_or_default();
    let base = ctx
        .default_cwd
        .clone()
        .or_else(|| ctx.workspaces.first().map(|w| w.path.clone()))
        .unwrap_or_else(nekko_tools::path::process_cwd);
    let root = realpath(&base)?;
    let mut output_path: Option<String> = None;
    if action != "list" {
        if !matches!(input.get("window_id"), Some(Value::String(w)) if !w.is_empty()) {
            return Ok(err(call, "List windows and choose a window_id first."));
        }
        if !matches!(input.get("path"), Some(Value::String(p)) if !p.is_empty()) {
            return Ok(err(call, "An output path is required."));
        }
        let out = resolve_path(input.get("path"), ctx)?;
        assert_in_jail(&out, ctx)?;
        let mut parent = dirname(&out);
        while !std::path::Path::new(&parent).exists() {
            let up = dirname(&parent);
            if up == parent {
                break;
            }
            parent = up;
        }
        let actual = native::resolve(&[&realpath(&parent)?, &native::relative(&parent, &out)]);
        let rel = native::relative(&root, &actual);
        if rel.is_empty() || outside(&rel) {
            return Ok(err(call, "Capture output must be inside the chat project, without escaping through links."));
        }
        let ext = if action == "record" { ".webm" } else { ".png" };
        if !out.to_lowercase().ends_with(ext) {
            return Ok(err(call, "Use .png for screenshots or .webm for recordings."));
        }
        if std::path::Path::new(&out).exists() {
            return Ok(err(call, "Capture output already exists; choose a new path."));
        }
        if action == "record" {
            let secs = match input.get("seconds") {
                None | Some(Value::Null) => 5.0,
                Some(v) => js::to_number(Some(v)),
            };
            if !secs.is_finite() || !(1.0..=15.0).contains(&secs) {
                return Ok(err(call, "Recording duration must be 1\u{2013}15 seconds."));
            }
        }
        output_path = Some(out);
    }
    let inspect = action == "screenshot" && input.get("inspect") != Some(&Value::Bool(false));
    let window = input
        .get("window_id")
        .filter(|w| js::truthy(Some(w)))
        .map(|w| format!(" {}", js::display(w)))
        .unwrap_or_default();
    let target = output_path.as_ref().map(|p| format!(" \u{2192} {p}")).unwrap_or_default();
    let reason = format!(
        "Window capture: {action}{window}{target}. Window content may contain private information.{}",
        if inspect { " Screenshot pixels will also be sent to the selected chat model for inspection." } else { "" }
    );
    if !approve(call, ctx, &reason).await {
        return Ok(err(call, "Window capture not approved."));
    }
    if ctx.cancel.is_cancelled() {
        return Ok(err(call, "Capture cancelled."));
    }
    let Some(bridge) = bridge else {
        return Ok(err(
            call,
            "Desktop capture bridge is unavailable. Restart the desktop app; no browser fallback was used.",
        ));
    };
    let mut body = Map::new();
    body.insert("tool".into(), json!("capture"));
    body.insert("sessionId".into(), json!(sid));
    for key in ["action", "window_id", "seconds"] {
        if let Some(v) = input.get(key) {
            body.insert(key.into(), v.clone());
        }
    }
    let (status_ok, result) = bridge.post(&Value::Object(body), &ctx.cancel).await?;
    let failure = result.get("error").filter(|e| js::truthy(Some(e)));
    if !status_ok || failure.is_some() {
        return Ok(err(call, failure.map(js::display).unwrap_or_else(|| "Window capture failed.".into())));
    }
    let Some(out) = output_path else { return Ok(ok(call, js::stringify_pretty(&result, "  "))) };
    let mime = if action == "record" { "video/webm" } else { "image/png" };
    let data = result.get("data").and_then(Value::as_str).filter(|d| js::len16(d) <= 30 * 1024 * 1024);
    let Some(data) = data.filter(|_| result.get("mime") == Some(&json!(mime))) else {
        return Ok(err(call, "Desktop bridge returned invalid capture media."));
    };
    let media = decode_base64(data);
    if media.is_empty() {
        return Ok(err(call, "Desktop bridge returned empty capture media."));
    }
    if ctx.cancel.is_cancelled() {
        return Ok(err(call, "Capture cancelled."));
    }
    let dir = dirname(&out);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // Revalidate after approval and capture: a link may have changed meanwhile.
    let final_rel = native::relative(&root, &realpath(&dir)?);
    if outside(&final_rel) {
        return Ok(err(call, "Capture output directory escaped the chat project."));
    }
    {
        use std::io::Write;
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&out)
            .map_err(|e| format!("{}: {e}, open '{out}'", nekko_tools::node_error_code(&e)))?;
        f.write_all(&media).map_err(|e| e.to_string())?;
    }
    let attached = inspect && media.len() <= 5 * 1024 * 1024;
    let mut meta = result.as_object().cloned().unwrap_or_default();
    meta.shift_remove("data");
    meta.insert("path".into(), json!(out));
    meta.insert("bytes".into(), json!(media.len()));
    let inspection = if attached {
        "Pixels attached to the selected model; vision support is required. Capture alone does not prove verification."
    } else if inspect {
        "Saved, but too large for model inspection (5 MB limit). No pixels attached."
    } else {
        "Saved without model inspection."
    };
    meta.insert("inspection".into(), json!(inspection));
    let text = js::stringify_pretty(&Value::Object(meta), "  ");
    Ok(if attached {
        with_image(ok(call, text), format!("data:image/png;base64,{}", encode_base64(&media)))
    } else {
        ok(call, text)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_host_is_outside_only_a_live_task_that_does_not_name_it() {
        let browsers = Browsers::new();
        assert!(!browsers.outside_task("chat-1", "evil.example"), "no task, nothing to be outside of");
        browsers.start_task("chat-1", vec!["fly.io".into()]);
        assert!(browsers.outside_task("chat-1", "evil.example"));
        assert!(!browsers.outside_task("chat-1", "fly.io"));
        assert!(!browsers.outside_task("chat-1", "billing.fly.io"));
        assert!(!browsers.outside_task("chat-2", "evil.example"), "another chat's task does not reach this one");
        // A task left idle has ended, and asking did not keep it alive.
        let idle = std::time::Instant::now().checked_sub(web_task::IDLE).expect("the clock is past the idle limit");
        lock(&browsers.tasks).get_mut("chat-1").expect("the task").last_used = idle;
        assert!(!browsers.outside_task("chat-1", "evil.example"));
    }

    #[test]
    fn navigating_to_a_local_address_says_so_in_the_prompt() {
        let r = |url: &str| browser_reason(&json!({ "url": url }), "existing", "navigate");
        assert_eq!(r("https://example.com"), "Browser existing: navigate https://example.com.");
        for url in ["http://localhost:3000/", "http://169.254.169.254/latest/meta-data/", "http://192.168.1.1/"] {
            assert!(
                r(url).ends_with("This address is on this computer or your local network, not the public internet.")
            );
        }
    }

    #[test]
    fn base64_is_as_lenient_as_node() {
        assert_eq!(decode_base64("cG5nLWJ5dGVz"), b"png-bytes");
        assert_eq!(decode_base64("cG5n LWJ5\ndGVz"), b"png-bytes");
        assert_eq!(decode_base64("aGk="), b"hi");
        assert_eq!(decode_base64("aGk=aGk="), b"hi");
        assert_eq!(decode_base64("-_8"), vec![0xfb, 0xff]);
        assert_eq!(encode_base64(b"png-bytes"), "cG5nLWJ5dGVz");
        assert_eq!(encode_base64(b"hi"), "aGk=");
    }

    #[test]
    fn checks_browser_input_like_the_shared_validator() {
        let bad = |input: Value, msg: &str| {
            let e = browser_preflight(&input).unwrap_err();
            assert!(e.contains(msg), "{input}: {e}");
        };
        bad(json!({ "mode": "dedicated", "action": "teleport" }), "Unsupported browser action");
        bad(json!({ "mode": "dedicated", "action": "wait" }), "selector or text");
        bad(json!({ "mode": "dedicated", "action": "wait", "text": "Done", "timeout_ms": 60_000 }), "timeout_ms");
        bad(json!({ "mode": "dedicated", "action": "press", "key": "Enter Enter" }), "press needs a key");
        bad(json!({ "mode": "existing", "action": "screenshot" }), "needs dedicated mode");
        bad(json!({ "mode": "existing", "action": "inspect", "port": 70000 }), "CDP port");
        bad(json!({ "mode": "existing", "action": "inspect", "visible": true }), "visible is a boolean");
        bad(json!({ "mode": "existing", "action": "snapshot" }), "needs dedicated mode");
        bad(json!({ "mode": "dedicated", "action": "snapshot", "selector": "@e2" }), "not a ref");
        bad(json!({ "mode": "dedicated", "action": "scroll", "selector": "@e12" }), "scroll takes a CSS selector");
        for ok in [
            json!({ "mode": "dedicated", "action": "snapshot" }),
            json!({ "mode": "dedicated", "action": "snapshot", "selector": "form" }),
            json!({ "mode": "dedicated", "action": "click", "selector": "@e3" }),
            json!({ "mode": "dedicated", "action": "scroll", "selector": "@e" }),
        ] {
            assert!(browser_preflight(&ok).is_ok(), "{ok}");
        }
        assert!(is_element_ref("@e10") && !is_element_ref("@e") && !is_element_ref("e1") && !is_element_ref("@e1x"));
        assert_eq!(
            browser_preflight(&json!({ "mode": "existing", "action": "inspect" })).unwrap(),
            ("existing".into(), "inspect".into(), Some(9222))
        );
    }
}
