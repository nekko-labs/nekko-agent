//! Connectors owned by the daemon (PF14): `connectors:list`,
//! `connector:connect`, `connector:disconnect`, `connector:fetch`, and the
//! chat-context snippets a turn's admission gathers (`snippets`). The
//! connector configs live in `settings.json`, which the daemon writes
//! (crate::settings); the reads and posts are `nekko-connectors`'.

use crate::routes::Ctx;
use nekko_connectors::gateway;
use nekko_connectors::{Http, Net};
use serde_json::{Value, json};
use std::sync::{Arc, LazyLock};
use std::time::Duration;

pub const CHANNELS: &[&str] = &[
    "connectors:list",
    "connector:connect",
    "connector:disconnect",
    "connector:fetch",
    "connector:assigned",
    "connector:act",
    "connectors:detect",
    "connector:importCli",
    "connector:repos",
    "connector:exclude",
];

/// How long `gh` gets to print its token before the card falls back to a pasted one.
const GH_WAIT: Duration = Duration::from_secs(8);

/// Where `gh` usually is when the app's PATH misses it (an app started from
/// the Dock gets a bare PATH; the Windows installer's folder is not always on it).
const GH_CANDIDATES: &[&str] =
    &["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh", r"C:\Program Files\GitHub CLI\gh.exe"];

/// The network every connector call goes out on.
pub static NET: LazyLock<Arc<dyn Http>> = LazyLock::new(|| Arc::new(Net::default()));

fn connectors_of(settings: &Value) -> Vec<Value> {
    settings.get("connectors").and_then(Value::as_array).cloned().unwrap_or_default()
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    let arg = |i: usize| args.get(i).unwrap_or(&Value::Null);
    let kind = arg(0).clone();
    match channel {
        // The key-based entries, then each kind an account serves that has none, reported connected
        // for the answer only: nothing is written back to settings.
        "connectors:list" => {
            let settings = crate::settings::current(ctx).await;
            let mut list = connectors_of(&settings);
            list.extend(crate::connector_accounts::served_entries(&settings));
            Ok(Value::Array(list))
        }
        "connector:connect" => {
            let out = store(ctx, kind.clone(), args.get(1), args.get(2)).await;
            used(&kind, "connected", out.is_ok());
            out
        }
        // Sign-ins already on this computer a card can connect with in one
        // click: the GitHub CLI's, or a service Hypergate signs in to. Only the
        // account name leaves the daemon, never a token.
        "connectors:detect" => {
            let mut found = serde_json::Map::new();
            if let Some(token) = gh_token().await {
                found.insert("github".into(), json!({ "source": "gh", "account": github_login(&token).await }));
            }
            for src in gateway::SOURCES {
                if let Ok(account) = gateway_account(ctx, src).await {
                    found.insert(src.kind.into(), json!({ "source": "hypergate", "account": account }));
                }
            }
            Ok(Value::Object(found))
        }
        // Connect with a sign-in already on this computer. GitHub: the GitHub
        // CLI's token, read here so it never crosses into the UI. A kind
        // Hypergate serves (Floop): no token at all; reads go through the gateway.
        "connector:importCli" => {
            if let Some(src) = kind.as_str().and_then(gateway::source) {
                let account = gateway_account(ctx, src).await?;
                let settings = json!({ "via": gateway::VIA_HYPERGATE, "account": account });
                let out = store(ctx, kind.clone(), None, Some(&settings)).await;
                used(&kind, "connected", out.is_ok());
                return out;
            }
            if kind.as_str() != Some("github") {
                return Err("Only GitHub can use a command-line sign-in.".into());
            }
            let token = gh_token().await.ok_or(
                "The GitHub CLI is not signed in on this computer. Run `gh auth login`, or create a token instead.",
            )?;
            // Marked so the row can say where the sign-in came from (`connectorVia`).
            let settings = json!({ "via": "gh" });
            let out = store(ctx, kind.clone(), Some(&json!(token)), Some(&settings)).await;
            used(&kind, "connected", out.is_ok());
            out
        }
        "connector:disconnect" => {
            let connectors: Vec<Value> = connectors_of(&crate::settings::current(ctx).await)
                .into_iter()
                .filter(|c| c.get("kind") != Some(&kind))
                .collect();
            let next = crate::settings::update(ctx, json!({ "connectors": connectors })).await?;
            used(&kind, "disconnected", true);
            Ok(next.get("connectors").cloned().unwrap_or(json!([])))
        }
        "connector:fetch" => {
            let settings = crate::settings::current(ctx).await;
            let query = args.get(1).and_then(Value::as_str);
            let out = read_all(ctx, &settings, kind.as_str().unwrap_or(""), query).await;
            used(&kind, "read", out.is_ok());
            out
        }
        "connector:assigned" => {
            let settings = crate::settings::current(ctx).await;
            let out = assigned_all(ctx, &settings, kind.as_str().unwrap_or("")).await;
            used(&kind, "read", out.is_ok());
            out
        }
        "connector:act" => {
            let settings = crate::settings::current(ctx).await;
            let action = arg(2).as_str().unwrap_or("");
            let id = arg(1).as_str().unwrap_or("");
            let out = act(ctx, &settings, kind.as_str().unwrap_or(""), id, action, arg(3).as_str().unwrap_or("")).await;
            match action {
                "done" => used(&kind, "marked_done", out.is_ok()),
                "comment" => used(&kind, "commented", out.is_ok()),
                _ => {}
            }
            out
        }
        // Every repository a git connector reaches, the removed ones too, so
        // the card can group them and bring a removed one back (#2562).
        "connector:repos" => {
            let kind = kind.as_str().unwrap_or("");
            let mine: Vec<Value> =
                connectors_of(&crate::settings::current(ctx).await).into_iter().filter(|c| c["kind"] == kind).collect();
            if nekko_connectors::repos::connected(&mine).is_empty() {
                return Err("Connector not connected".into());
            }
            let api =
                std::env::var("NEKKO_GITHUB_API_URL").unwrap_or_else(|_| nekko_connectors::repos::GITHUB_API.into());
            Ok(nekko_connectors::repos::list_reachable(NET.as_ref(), &api, &mine).await)
        }
        "connector:exclude" => exclude(ctx, &kind, arg(1)).await,
        other => Err(format!("unknown channel {other}")),
    }
}

/// Report a connector's use (`connector_used`), when reports are on. Only a
/// kind shaped like the catalog's words is named; anything else is not sent.
fn used(kind: &Value, action: &str, ok: bool) {
    let Some(kind) = kind.as_str().filter(|k| catalog_word(k)) else { return };
    crate::telemetry::capture(
        "connector_used",
        &json!({ "kind": kind, "action": action, "result": if ok { "ok" } else { "failed" } }),
    );
}

/// A connector kind as the catalog spells them: a short lowercase word.
fn catalog_word(kind: &str) -> bool {
    (1..=24).contains(&kind.len()) && kind.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// The key-based entry for `kind`, as `connector:fetch` reads it: connected (a
/// Teams webhook lives in settings, so a token is not the gate).
fn keyed_entry(settings: &Value, kind: &str) -> Option<Value> {
    connectors_of(settings).into_iter().find(|c| c["kind"] == kind && nekko_js::truthy(c.get("connected")))
}

/// Every account with `kind` on, then the key-based entry if there is one, as
/// `fetch_entry` takes them. An account whose sign-in could not be read is an error.
async fn entries_for(ctx: &Ctx, settings: &Value, kind: &str) -> Vec<Result<Value, String>> {
    let mut entries: Vec<Result<Value, String>> = ctx.active_connector_accounts().read_entries(kind).await;
    if let Some(cfg) = keyed_entry(settings, kind) {
        // A key-based Discord entry is a bot token: it reads the servers' messages, and the
        // accounts' selections choose which servers (0183: a Discord account alone lists servers).
        if kind == "discord" && entries.iter().any(Result::is_ok) {
            entries.retain(Result::is_err);
        }
        entries.push(Ok(json!({
            "kind": kind,
            "connected": true,
            "token": cfg.get("token").filter(|t| !t.is_null()).map(nekko_js::display).unwrap_or_default(),
            "settings": cfg.get("settings").cloned().unwrap_or(Value::Null),
        })));
    }
    entries
}

/// Every account with `kind` on, and the key-based entry if there is one, read
/// at once. Items from an account carry its name in their subtitle. One that
/// fails adds nothing while another succeeds; if all fail, the first error.
async fn read_all(ctx: &Ctx, settings: &Value, kind: &str, query: Option<&str>) -> Result<Value, String> {
    let accounts = ctx.active_connector_accounts();
    let entries = entries_for(ctx, settings, kind).await;
    if entries.is_empty() {
        return Err("Connector not connected".into());
    }
    let reads = entries.into_iter().map(|e| async move {
        match e {
            Ok(entry) => {
                let account = entry.get("accountId").and_then(Value::as_str).map(str::to_string);
                let res = if gateway::via_gateway(&entry) {
                    gateway_read(ctx, kind, query).await.map(|(_, items)| Value::Array(items))
                } else {
                    nekko_connectors::fetch_entry(NET.as_ref(), &entry, query).await
                };
                (account, res)
            }
            Err(e) => (None, Err(e)),
        }
    });
    let (mut items, mut first_err) = (Vec::new(), None);
    let mut any_ok = false;
    for (account, res) in futures_util::future::join_all(reads).await {
        match res {
            Ok(Value::Array(list)) => {
                any_ok = true;
                items.extend(list);
            }
            Ok(other) => {
                any_ok = true;
                items.push(other);
            }
            Err(e) => {
                // The service refused the token it just renewed: the sign-in is gone.
                if let Some(id) = account.filter(|_| e.ends_with(" 401")) {
                    accounts.note_refused(&id).await;
                }
                first_err = first_err.or(Some(e));
            }
        }
    }
    match (any_ok, first_err) {
        (false, Some(e)) => Err(e),
        _ => Ok(Value::Array(items)),
    }
}

/// Next up's read (`connector:assigned`): `{ me: [names], items }`, the open
/// tasks assigned to each connected account of `kind` itself, with due dates
/// and status where the tool has them. Fails only when every entry does.
async fn assigned_all(ctx: &Ctx, settings: &Value, kind: &str) -> Result<Value, String> {
    let accounts = ctx.active_connector_accounts();
    let entries = entries_for(ctx, settings, kind).await;
    if entries.is_empty() {
        return Err("Connector not connected".into());
    }
    let reads = entries.into_iter().map(|e| async move {
        match e {
            Ok(entry) => {
                let account = entry.get("accountId").and_then(Value::as_str).map(str::to_string);
                let res = if gateway::via_gateway(&entry) {
                    gateway_read(ctx, kind, None).await.map(|(me, items)| json!({ "me": me, "items": items }))
                } else {
                    nekko_connectors::my_tasks::assigned_entry(NET.as_ref(), &entry).await
                };
                (account, res)
            }
            Err(e) => (None, Err(e)),
        }
    });
    let (mut me, mut items, mut first_err, mut any_ok) = (Vec::<Value>::new(), Vec::new(), None, false);
    for (account, res) in futures_util::future::join_all(reads).await {
        match res {
            Ok(got) => {
                any_ok = true;
                if let Some(name) = got.get("me").filter(|n| n.is_string() && !me.contains(n)) {
                    me.push(name.clone());
                }
                items.extend(got.get("items").and_then(Value::as_array).cloned().unwrap_or_default());
            }
            Err(e) => {
                if let Some(id) = account.filter(|_| e.ends_with(" 401")) {
                    accounts.note_refused(&id).await;
                }
                first_err = first_err.or(Some(e));
            }
        }
    }
    match (any_ok, first_err) {
        (false, Some(e)) => Err(e),
        _ => Ok(json!({ "me": me, "items": items })),
    }
}

/// Next up's write-back (`connector:act`): marks a task done or comments on it.
/// Only for a tool in `WRITABLE` the person turned write-back on for in Next up
/// (`nextUp.writeBack`); the key-based entry is used first, then an account.
async fn act(ctx: &Ctx, settings: &Value, kind: &str, id: &str, action: &str, text: &str) -> Result<Value, String> {
    let act = nekko_connectors::my_tasks::Act::parse(action).ok_or("Next up can only mark a task done or comment.")?;
    if !nekko_connectors::my_tasks::WRITABLE.contains(&kind) {
        return Err("Next up can't update this tool.".into());
    }
    let on = settings
        .pointer("/nextUp/writeBack")
        .and_then(Value::as_array)
        .is_some_and(|l| l.iter().any(|k| k.as_str() == Some(kind)));
    if !on {
        return Err("Turn on updates for this tool in Next up's menu first.".into());
    }
    let entry = entries_for(ctx, settings, kind)
        .await
        .into_iter()
        .rev()
        .find_map(Result::ok)
        .ok_or("Connector not connected")?;
    if gateway::via_gateway(&entry) {
        gateway_act(ctx, kind, id, act, text).await?;
    } else {
        nekko_connectors::my_tasks::act_entry(NET.as_ref(), &entry, id, act, text).await?;
    }
    Ok(json!({ "ok": true }))
}

/// Calls `<server>__<tool>` on the paired Hypergate gateway, through the
/// active profile's MCP client, and returns its text. The gateway holds the
/// service's sign-in, so no token passes through here. The Connections
/// switch's connectors connection covers it like any other connector read.
async fn gateway_call(ctx: &Ctx, src: &gateway::GatewaySource, tool: &str, input: Value) -> Result<String, String> {
    if !nekko_net::allowed("connectors") {
        return Err(nekko_net::blocked_message("connectors"));
    }
    let settings = crate::settings::current(ctx).await;
    if !crate::hypergate::enabled(&settings) {
        return Err("Connect Hypergate on the Connectors page first.".into());
    }
    let mcp = crate::routes::active_mcp(ctx);
    let tools =
        |snap: &Value| snap["servers"][crate::hypergate::ENTRY_ID]["tools"].as_array().cloned().unwrap_or_default();
    let mut snap = mcp.snapshot();
    if snap["servers"][crate::hypergate::ENTRY_ID]["connected"] != json!(true) {
        // Not started yet in this run, or it failed while Hypergate was down: start it afresh.
        mcp.forget(crate::hypergate::ENTRY_ID);
        let configs = crate::plugins::mcp_servers(ctx.profiles.active_stores().1.scope.dir(), &settings);
        snap = mcp.sync(&configs).await;
    }
    if snap["servers"][crate::hypergate::ENTRY_ID]["connected"] != json!(true) {
        return Err("Hypergate is not running. Start it on the Connectors page.".into());
    }
    if !gateway::serves(src, &tools(&snap)) {
        return Err(format!("Hypergate doesn't serve {}. Add it in Hypergate, then connect again.", src.label));
    }
    let name = format!("mcp__{}__{}", crate::hypergate::ENTRY_ID, gateway::tool(src, tool));
    let out = mcp.call(&json!({ "id": "connector", "name": name, "input": input })).await;
    let text = out["output"].as_str().unwrap_or_default().to_string();
    if out["isError"] == json!(true) {
        return Err(if text.is_empty() { "Hypergate could not read it.".into() } else { text });
    }
    Ok(text)
}

/// Who the gateway's sign-in for `src` is ("Philip"), or "" when it does not say.
async fn gateway_account(ctx: &Ctx, src: &gateway::GatewaySource) -> Result<String, String> {
    let who = gateway_call(ctx, src, src.whoami, json!({})).await?;
    Ok(gateway::floop_whoami(&who).0.unwrap_or_default())
}

/// A gateway-read connector's open tasks, and whose they are.
async fn gateway_read(ctx: &Ctx, kind: &str, query: Option<&str>) -> Result<(Option<String>, Vec<Value>), String> {
    let src = gateway::source(kind).ok_or("This connector can't be read through Hypergate.")?;
    let (who, list) = futures_util::future::join(
        gateway_call(ctx, src, src.whoami, json!({})),
        gateway_call(ctx, src, src.list, gateway::list_args(query)),
    )
    .await;
    let (me, site) = who.map(|w| gateway::floop_whoami(&w)).unwrap_or((None, None));
    Ok((me, gateway::floop_items(&list?, site.as_deref())))
}

/// Next up's write-back through the gateway: the service's own done and note tools.
async fn gateway_act(
    ctx: &Ctx,
    kind: &str,
    id: &str,
    act: nekko_connectors::my_tasks::Act,
    text: &str,
) -> Result<(), String> {
    let src = gateway::source(kind).ok_or("This connector can't be updated through Hypergate.")?;
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit()) {
        return Err("That isn't a Floop task.".into());
    }
    let text = text.trim();
    let (tool, input) = match act {
        nekko_connectors::my_tasks::Act::Done if text.is_empty() => (src.done, json!({ "number": id })),
        nekko_connectors::my_tasks::Act::Done => (src.done, json!({ "number": id, "note": text })),
        nekko_connectors::my_tasks::Act::Comment if text.is_empty() => return Err("Write the comment first.".into()),
        nekko_connectors::my_tasks::Act::Comment => (src.note, json!({ "number": id, "note": text })),
    };
    gateway_call(ctx, src, tool, input).await.map(|_| ())
}

/// Up to five resources from every connected connector, key-based or through an
/// account, as chat-context snippets. A connector that fails adds nothing.
// The chat-context call site (TS `collectConnectorSnippets`) does not call the daemon yet.
#[allow(dead_code)]
pub async fn snippets(ctx: &Ctx, query: Option<&str>) -> Vec<Value> {
    let settings = crate::settings::current(ctx).await;
    let accounts = ctx.active_connector_accounts();
    let mut entries: Vec<Value> = connectors_of(&settings);
    for kind in crate::connector_accounts::served_kinds(&settings) {
        entries.extend(accounts.read_entries(&kind).await.into_iter().flatten());
    }
    nekko_connectors::snippets(NET.as_ref(), &entries, query, Duration::from_secs(10)).await
}

/// The repositories and owners a git connector's user removed from what the
/// app offers and reads (#2562), saved in the connector's settings. Only
/// these two lists change, so the token and where it is sent never do.
async fn exclude(ctx: &Ctx, kind: &Value, choice: &Value) -> Result<Value, String> {
    if !matches!(kind.as_str(), Some("github" | "gitlab")) {
        return Err("Only GitHub and GitLab have repositories to choose.".into());
    }
    let names = |key: &str| -> Result<Value, String> {
        let list = choice.get(key).and_then(Value::as_array).ok_or(format!("{key} must be a list of names."))?;
        let mut out: Vec<String> = Vec::new();
        for v in list {
            let name = v.as_str().map(str::trim).filter(|n| !n.is_empty() && n.len() <= 300);
            let name = name.ok_or(format!("{key} must be a list of names."))?.to_lowercase();
            if !out.contains(&name) {
                out.push(name);
            }
        }
        Ok(json!(out))
    };
    let (repos, owners) = (names("excludedRepos")?, names("excludedOwners")?);
    let mut connectors = connectors_of(&crate::settings::current(ctx).await);
    let entry = connectors.iter_mut().find(|c| c.get("kind") == Some(kind)).ok_or("Connector not connected")?;
    if !entry.get("settings").is_some_and(Value::is_object) {
        entry["settings"] = json!({});
    }
    entry["settings"]["excludedRepos"] = repos;
    entry["settings"]["excludedOwners"] = owners;
    let next = crate::settings::update(ctx, json!({ "connectors": connectors })).await?;
    Ok(next.get("connectors").cloned().unwrap_or(json!([])))
}

/// Saves `{ kind, connected: true, token, settings, connectedAt }` in place of
/// any earlier entry for the kind, absent fields left out.
async fn store(ctx: &Ctx, kind: Value, token: Option<&Value>, settings: Option<&Value>) -> Result<Value, String> {
    let mut connectors: Vec<Value> = connectors_of(&crate::settings::current(ctx).await)
        .into_iter()
        .filter(|c| c.get("kind") != Some(&kind))
        .collect();
    let mut entry = serde_json::Map::new();
    entry.insert("kind".into(), kind);
    entry.insert("connected".into(), json!(true));
    if let Some(t) = token {
        entry.insert("token".into(), t.clone());
    }
    if let Some(s) = settings {
        entry.insert("settings".into(), s.clone());
    }
    entry.insert("connectedAt".into(), nekko_connectors::js::num(nekko_js::now_ms_f64()));
    connectors.push(Value::Object(entry));
    let next = crate::settings::update(ctx, json!({ "connectors": connectors })).await?;
    Ok(next.get("connectors").cloned().unwrap_or(json!([])))
}

/// `gh auth token` for github.com, or `None` when gh is missing, signed out
/// or slow. `NEKKO_GH_PATH` points at a specific gh, as the runner setup does.
async fn gh_token() -> Option<String> {
    let gh = std::env::var("NEKKO_GH_PATH")
        .ok()
        .or_else(|| GH_CANDIDATES.iter().find(|p| std::path::Path::new(p).is_file()).map(|p| p.to_string()))
        .unwrap_or_else(|| "gh".into());
    let mut cmd = tokio::process::Command::new(gh);
    cmd.args(["auth", "token", "--hostname", "github.com"])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: no console flash.
    let out = tokio::time::timeout(GH_WAIT, cmd.output()).await.ok()?.ok()?;
    if !out.status.success() {
        return None;
    }
    plausible_token(&String::from_utf8_lossy(&out.stdout))
}

/// The first line of gh's answer, if it reads as a GitHub token. A gh that
/// prints a notice or nothing at all must not be taken for a sign-in.
fn plausible_token(stdout: &str) -> Option<String> {
    let t = stdout.lines().next()?.trim();
    let known = ["gho_", "ghp_", "ghu_", "ghs_", "github_pat_"].iter().any(|p| t.starts_with(p));
    (known && t.len() >= 20 && t.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')).then(|| t.to_string())
}

/// The account a GitHub token belongs to, or "" if GitHub does not say (the
/// card then reads "Use your GitHub CLI sign-in" without a name). Goes out on
/// the connectors connection, so the Connections switch covers it.
async fn github_login(token: &str) -> String {
    let auth = format!("Bearer {token}");
    let headers =
        [("Authorization", auth.as_str()), ("Accept", "application/vnd.github+json"), ("User-Agent", "nekko-agent")];
    let req = nekko_connectors::Request::get("https://api.github.com/user", &headers);
    match NET.send(req).await {
        Ok(res) if res.ok() => serde_json::from_str::<Value>(&res.body)
            .ok()
            .and_then(|v| v.get("login").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_default(),
        _ => String::new(),
    }
}

/// Static, user-reviewed copies only. Deliberately has no prompt, HTTP client or cache.
/// Once the first user turn is saved, history carries its context; never re-attach it.
pub fn chat_defaults(settings: &Value, session: &Value) -> Vec<Value> {
    if !session.is_object()
        || crate::connections::offline(session)
        || crate::worktrees::execution_mode(session) == "sandbox"
        || nekko_js::truthy(session.get("incognito"))
        || session["messages"].as_array().is_some_and(|ms| ms.iter().any(|m| m["role"] == "user"))
    {
        return vec![];
    }
    let Some(saved) = settings["connectorChatDefaults"].as_array() else {
        return vec![];
    };
    let mut all = connectors_of(settings);
    all.extend(crate::connector_accounts::served_entries(settings));
    let active = nekko_turn::chat_connectors(all, session);
    let mut out: Vec<Value> = Vec::new();
    for item in saved {
        let (Some(origin), Some(id), Some(label), Some(body)) =
            (item["origin"].as_str(), item["id"].as_str(), item["label"].as_str(), item["body"].as_str())
        else {
            continue;
        };
        if id.trim().is_empty()
            || label.trim().is_empty()
            || !active.iter().any(|c| c["connected"] == true && c["kind"] == origin)
            || out.iter().filter(|x| x["origin"] == origin).count() >= 5
            || out.iter().any(|x| x["origin"] == origin && x["id"] == id)
        {
            continue;
        }
        out.push(json!({"origin":origin,"id":id,"label":label.chars().take(160).collect::<String>(),"body":body.chars().take(1000).collect::<String>()}));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{catalog_word, chat_defaults, plausible_token};
    use serde_json::json;

    #[test]
    fn only_catalog_words_are_reported_as_connector_kinds() {
        for k in ["linear", "gdrive", "ms-teams", "floop"] {
            assert!(catalog_word(k), "{k}");
        }
        for k in ["", "Linear", "https://x.y", "a b", "acme.atlassian.net", "x".repeat(25).as_str()] {
            assert!(!catalog_word(k), "{k}");
        }
    }

    #[test]
    fn connector_context_is_opt_in_and_once_only() {
        let mut s = json!({"connectors":[{"kind":"github","connected":true,"token":"not-a-real-token"}]});
        assert!(chat_defaults(&s, &json!({})).is_empty());
        let snapshot = json!({"origin":"github","id":"1","label":"Guide","body":"Reviewed text"});
        s["connectorChatDefaults"] = json!([snapshot, snapshot]);
        assert_eq!(chat_defaults(&s, &json!({})), vec![snapshot]);
        for chat in [
            json!({"messages":[{"role":"user","content":"hello!"}]}),
            json!({"disabledConnectors":["github"]}),
            json!({"incognito":true}),
            json!({"offline":true}),
            json!(null),
        ] {
            assert!(chat_defaults(&s, &chat).is_empty(), "{chat}");
        }
        s["connectors"][0]["connected"] = json!(false);
        assert!(chat_defaults(&s, &json!({})).is_empty());
    }

    #[test]
    fn a_kind_an_account_serves_can_carry_chat_defaults() {
        let s = json!({
            "connectorAccounts": [{ "id": "a", "products": { "gmail": { "on": true }, "gcal": { "on": false } } }],
            "connectorChatDefaults": [
                { "origin": "gmail", "id": "1", "label": "Invoice", "body": "Reviewed" },
                { "origin": "gcal", "id": "2", "label": "Standup", "body": "Reviewed" },
            ],
        });
        let got = chat_defaults(&s, &json!({}));
        assert_eq!(got.len(), 1);
        assert_eq!(got[0]["origin"], "gmail");
        assert!(chat_defaults(&s, &json!({ "disabledConnectors": ["gmail"] })).is_empty());
    }

    #[test]
    fn only_a_github_token_counts_as_a_cli_sign_in() {
        let tok = "gho_0123456789abcdefABCDEF0123456789abcd";
        assert_eq!(plausible_token(&format!("{tok}\n")).as_deref(), Some(tok));
        assert_eq!(
            plausible_token("github_pat_11ABCDEFG0123456789_abcdefghij\r\n").as_deref(),
            Some("github_pat_11ABCDEFG0123456789_abcdefghij")
        );
        assert_eq!(plausible_token(""), None);
        assert_eq!(plausible_token("no oauth token found for github.com"), None);
        assert_eq!(plausible_token("gho_short"), None);
        assert_eq!(plausible_token("gho_0123456789abcdef 0123456789"), None);
    }
}
