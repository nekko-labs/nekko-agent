//! Plugins (`plugins:*`, #4324, decision 0157): the engine owns them, so the
//! desktop, the CLI and later the phones all go through these channels.
//!
//! - `plugins:list()` → every installed plugin.
//! - `plugins:inspect({ path } | { data })` → what installing would do: level and why,
//!   signature, what an update asks for that the installed version did not, and the
//!   fingerprint to approve with. `data` is the package as base64, for clients that
//!   are not on this computer.
//! - `plugins:install({ path } | { data }, approve?)` → `{ status: "installed" | "updated" |
//!   "unchanged" | "needsApproval", … }`. A new plugin, or an update that asks for more,
//!   needs `approve` set to the fingerprint the person was shown.
//! - `plugins:setEnabled(id, on)`, `plugins:remove(id)`.
//! - `plugins:contributions()` → `{ items, problems, safeMode }`: every piece the
//!   plugins that are on add, each with the plugin it came from (#4325). Skills,
//!   hooks, connectors, themes and surfaces read this list, never a copy, so
//!   turning a plugin off takes all of it away at once.
//! - `plugins:languages()` → the languages of the plugins that are on, each with its texts (#5467).
//! - `plugins:claudeCode()` → the Claude Code plugins installed on this
//!   computer (`~/.claude/plugins/cache`), each with the version installed
//!   here as a Nekko plugin, if any (#4331). `inspect` and `install` take a
//!   Claude Code plugin's folder or zip too, turned into a package
//!   (`nekko_plugins::claude_code`), and the inspection then has
//!   `imported: { from: "claude-code", notes }`.
//! - `plugins:log(limit?)` → the plugin log, newest first: each install, update,
//!   switch and removal, under the plugin's id and name.
//! - Writing plugins (#4342): `inspect` and `install` take a plugin's own folder
//!   (with `nekko.json`) as `{ path }` too. `plugins:validate({ path } | { data })`
//!   → every problem installing would refuse it for, warnings, and its level and
//!   why, without installing anything. `plugins:template(kind, { id, name })` →
//!   `{ files }`, a starting folder (`nekko_plugins::authoring`).
//! - Official plugins (#4948), computer only (a phone is refused): `plugins:validate({ path,
//!   official: true })` reads a folder with the catalog's rules and adds its checks (theme
//!   colours, pictures); `plugins:installDev({ path }, approve?)` installs it as `dev.<id>`,
//!   unverified, listed with `dev: true`, and recorded so that `plugins:remove` drops the record
//!   and the next engine start removes a copy a killed `plugin dev --official` left.
//!
//! - The catalog (#4338): `plugins:catalog`, `plugins:catalogInspect`,
//!   `plugins:catalogImage`, `plugins:catalogInstall`, `plugins:refreshKillList` (see `plugin_catalog`).
//!   `plugins:list` marks a plugin on the safety list with `blocked`.
//!
//! - From a Git URL (#4825): `plugins:inspectGit({ url, ref? })` and
//!   `plugins:installGit({ url, ref? }, approve?)` give the same results as
//!   `inspect` and `install`, plus `source: { kind: "git", url, ref?, commit }`
//!   (on the inspection, and on the installed plugin once it is installed).
//!   The system `git` fetches one commit of an https repository into a temp
//!   folder (`nekko_plugins::git`), which is then read like a plugin's folder.
//!   Not offered to phones.
//!
//! - Event `plugins:changed` `{ id }` after an install, update, switch or
//!   removal, so every window reloads what the plugins add (#4342).
//!
//! Safe mode: nekkod started with `NEKKO_SAFE_MODE=1` lists no contributions,
//! whatever is on. Nothing here runs plugin code.
//!
//! Connectors (#4329): [`mcp_servers`] is the MCP server list every caller
//! uses: the person's own (`settings.mcpServers`) and then the connectors the
//! plugins that are on bring, read from the contributions each time and never
//! written into settings.
//!
//! Hooks (#4330): [`hook_rules`] is the person's own hooks (`settings.hooks`)
//! and then each hook a plugin that is on brings, run from the plugin's
//! folder and labelled with the plugin; what they say is untrusted.

use crate::routes::Ctx;
use base64::Engine as _;
use nekko_plugins::chat_store::{ChatCode, ChatError};
use nekko_plugins::{Package, Store, authoring, claude_code, package_from_files, unzip_checked};
use serde_json::Value;
use std::path::Path;
use std::sync::Mutex;

pub const CHANNELS: &[&str] = &[
    "plugins:list",
    "plugins:inspect",
    "plugins:install",
    "plugins:setEnabled",
    "plugins:remove",
    "plugins:contributions",
    "plugins:languages",
    "plugins:log",
    "plugins:claudeCode",
    "plugins:surfaces",
    "plugins:asset",
    "plugins:runTool",
    "plugins:toolAccess",
    "plugins:setToolAccess",
    "plugins:toolAsks",
    "plugins:answerToolAsk",
    "plugins:validate",
    "plugins:installDev",
    "plugins:template",
    "plugins:catalog",
    "plugins:catalogInspect",
    "plugins:catalogImage",
    "plugins:catalogInstall",
    "plugins:refreshKillList",
    "plugins:inspectGit",
    "plugins:installGit",
    "plugins:chatData:get",
    "plugins:chatData:set",
    "plugins:chatData:delete",
    "plugins:chatData:keys",
];

/// One store change at a time, from any client.
pub(crate) static LOCK: Mutex<()> = Mutex::new(());

/// Packages are small (20 MB at most); base64 adds a third.
const MAX_DATA_CHARS: usize = 28 * 1024 * 1024;

/// A package and, when it was a Claude Code plugin turned into one (#4331), what did not come over.
struct Loaded {
    package: Package,
    notes: Option<Vec<String>>,
}

/// Files from a zip: a `.nekko` package as it is, a Claude Code plugin converted.
fn from_zip<R: std::io::Read + std::io::Seek>(reader: R, marketplace: Option<&str>) -> Result<Loaded, String> {
    let joined = |errors: Vec<String>| errors.join("\n");
    let files = unzip_checked(reader, false).map_err(joined)?;
    if claude_code::is_claude_code(&files) {
        let c = claude_code::convert(files, marketplace).map_err(joined)?;
        return Ok(Loaded { package: c.package, notes: Some(c.notes) });
    }
    native(package_from_files(files, &[]).map_err(joined)?)
}

/// A package of its own, not converted from Claude Code.
fn native(package: Package) -> Result<Loaded, String> {
    claude_code::refuse_claude_id(&package.manifest.id)?;
    Ok(Loaded { package, notes: None })
}

/// `{ path }` (a `.nekko` file, a zip, or a Claude Code plugin's folder, on
/// this computer), or `{ data }` (a zip as base64). `marketplace` names the
/// Claude Code marketplace a plugin came from, for its id.
fn package(arg: Option<&Value>) -> Result<Loaded, String> {
    let obj = arg.and_then(Value::as_object).ok_or("give the package as { path } or { data }")?;
    let given = obj.get("marketplace").and_then(Value::as_str).map(str::to_string);
    if let Some(path) = obj.get("path").and_then(Value::as_str) {
        let p = Path::new(path);
        // A folder in Claude Code's cache keeps its marketplace, however it was named.
        let inferred = given.clone().or_else(|| nekko_js::home_dir().and_then(|h| claude_code::marketplace_of(&h, p)));
        let marketplace = inferred.as_deref();
        if p.is_dir() {
            // A folder without either manifest is refused before any of its
            // files are read: a home folder would be slow to read, and a file
            // another program holds open (a daemon's lock) fails the read on
            // Windows with a less useful error.
            if !p.join(nekko_plugins::MANIFEST_FILE).is_file() && !p.join(claude_code::CLAUDE_MANIFEST).is_file() {
                return Err(format!("{path} is not a Claude Code plugin: it has no {}", claude_code::CLAUDE_MANIFEST));
            }
            let files = claude_code::read_dir(p).map_err(|e| e.join("\n"))?;
            // A plugin being written (#4342): its own folder, read like a package.
            if files.contains_key(nekko_plugins::MANIFEST_FILE) {
                return native(package_from_files(files, &[]).map_err(|e| e.join("\n"))?);
            }
            if !claude_code::is_claude_code(&files) {
                return Err(format!("{path} is not a Claude Code plugin: it has no {}", claude_code::CLAUDE_MANIFEST));
            }
            let c = claude_code::convert(files, marketplace).map_err(|e| e.join("\n"))?;
            return Ok(Loaded { package: c.package, notes: Some(c.notes) });
        }
        let file = std::fs::File::open(p).map_err(|e| format!("{path} could not be opened: {e}"))?;
        return from_zip(std::io::BufReader::new(file), marketplace);
    }
    let marketplace = given.as_deref();
    if let Some(data) = obj.get("data").and_then(Value::as_str) {
        if data.len() > MAX_DATA_CHARS {
            return Err("the package is larger than 20 MB".into());
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(data)
            .map_err(|_| "the package data is not base64".to_string())?;
        return from_zip(std::io::Cursor::new(bytes), marketplace);
    }
    Err("give the package as { path } or { data }".into())
}

/// The files of an official plugin's folder (`{ path }`), read for `--official`. `Err` holds what stops it reading.
fn official_folder(path: Option<&Value>) -> Result<std::collections::BTreeMap<String, Vec<u8>>, Vec<String>> {
    let path = path.and_then(Value::as_str).ok_or_else(|| vec!["--official works on a plugin's folder".to_string()])?;
    let p = Path::new(path);
    if !p.is_dir() {
        return Err(vec![format!("{path} is not a folder: --official works on a plugin's folder")]);
    }
    claude_code::read_dir(p)
}

/// What `plugins:validate` reports. Problems with the package are the report,
/// not an error: only an argument that names no package is one. A Claude Code
/// plugin is checked as the package it becomes, its notes as warnings.
pub(crate) fn validate(arg: Option<&Value>) -> Result<authoring::Report, String> {
    let obj = arg.and_then(Value::as_object).ok_or("give the package as { path } or { data }")?;
    // The catalog's own rules (#4948): a folder only, and nothing is installed.
    if obj.get("official").and_then(Value::as_bool) == Some(true) {
        return Ok(authoring::validate_official(official_folder(obj.get("path"))));
    }
    let files = if let Some(path) = obj.get("path").and_then(Value::as_str) {
        let p = Path::new(path);
        if p.is_dir() {
            claude_code::read_dir(p)
        } else {
            let file = std::fs::File::open(p).map_err(|e| format!("{path} could not be opened: {e}"))?;
            unzip_checked(std::io::BufReader::new(file), false)
        }
    } else if let Some(data) = obj.get("data").and_then(Value::as_str) {
        if data.len() > MAX_DATA_CHARS {
            return Err("the package is larger than 20 MB".into());
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(data)
            .map_err(|_| "the package data is not base64".to_string())?;
        unzip_checked(std::io::Cursor::new(bytes), false)
    } else {
        return Err("give the package as { path } or { data }".into());
    };
    if let Ok(f) = &files
        && !f.contains_key(nekko_plugins::MANIFEST_FILE)
        && claude_code::is_claude_code(f)
    {
        return Ok(match claude_code::convert(f.clone(), None) {
            Ok(c) => {
                let mut r = authoring::validate(Ok(c.package.files));
                r.warnings.extend(c.notes.into_iter().map(|n| format!("not brought over from Claude Code: {n}")));
                r
            }
            Err(errors) => authoring::validate(Err(errors)),
        });
    }
    Ok(authoring::validate(files))
}

/// A Claude Code plugin's conversion notes, beside the inspection.
fn with_notes(mut v: Value, notes: Option<Vec<String>>) -> Value {
    if let Some(notes) = notes {
        v["imported"] = serde_json::json!({ "from": "claude-code", "notes": notes });
    }
    v
}

/// The most log events one call returns.
const MAX_LOG_EVENTS: usize = 500;

fn to_value<T: serde::Serialize>(v: T) -> Result<Value, String> {
    serde_json::to_value(v).map_err(|e| e.to_string())
}

fn route_blocking(data_dir: &Path, channel: &str, args: &[Value]) -> Result<Value, String> {
    let store = Store::new(data_dir);
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let id = || args.first().and_then(Value::as_str).map(str::to_string).ok_or("give the plugin's id");
    match channel {
        "plugins:list" => {
            // A plugin on Nekko's safety list (#4338) says why it does nothing.
            let kill = store.kill_list();
            let mut list = to_value(store.list()?)?;
            for p in list.as_array_mut().into_iter().flatten() {
                if store.is_dev(p["id"].as_str().unwrap_or_default()) {
                    p["dev"] = Value::Bool(true);
                }
                if let Some(b) = kill.as_ref().and_then(|k| k.blocked(p["id"].as_str().unwrap_or_default())) {
                    p["blocked"] = to_value(b)?;
                }
            }
            Ok(list)
        }
        "plugins:inspect" => {
            let loaded = package(args.first())?;
            Ok(with_notes(to_value(store.inspect(&loaded.package)?)?, loaded.notes))
        }
        "plugins:install" => {
            let approve = args.get(1).and_then(Value::as_str);
            let loaded = package(args.first())?;
            let mut out = to_value(store.install(&loaded.package, approve)?)?;
            if out.get("inspection").is_some() {
                out["inspection"] = with_notes(out["inspection"].take(), loaded.notes);
            }
            Ok(out)
        }
        "plugins:claudeCode" => {
            // The Claude Code plugins on this computer, each with the version installed here, if any.
            let home = nekko_js::home_dir().ok_or("this computer has no home folder")?;
            let have = store.list()?;
            let rows: Vec<Value> = claude_code::installed(&home)
                .into_iter()
                .map(|f| {
                    let mut v = serde_json::to_value(&f).unwrap_or(Value::Null);
                    if let Some(p) = have.iter().find(|p| p.id == f.id) {
                        v["installedVersion"] = Value::String(p.version.clone());
                    }
                    v
                })
                .collect();
            Ok(Value::Array(rows))
        }
        "plugins:setEnabled" => {
            let on = args.get(1).and_then(Value::as_bool).ok_or("say whether to turn it on (true) or off (false)")?;
            let out = to_value(store.set_enabled(&id()?, on)?)?;
            // Off stops every tool run it started (decision 0033).
            if !on {
                crate::plugin_tools::stop(&id()?);
            }
            Ok(out)
        }
        // A development copy of an official plugin's folder (#4948): `dev.<id>`, unverified,
        // recorded so that it is removed when dev stops or at the next start.
        "plugins:installDev" => {
            let approve = args.get(1).and_then(Value::as_str);
            let path = args.first().and_then(|a| a.get("path"));
            let pkg = authoring::dev_package(official_folder(path)).map_err(|e| e.join("\n"))?;
            let out = to_value(store.install(&pkg, approve)?)?;
            if matches!(out.get("status").and_then(Value::as_str), Some("installed" | "updated" | "unchanged")) {
                store.mark_dev(&pkg.manifest.id);
            }
            Ok(out)
        }
        // [plugin, chat, key] or [plugin, chat, key, value]: a plugin's data for one chat (#5069).
        // The desktop names the chat the panel sits under; a null value deletes the key.
        // Each failure carries its stable code beside its message (ChatError::route_text).
        "plugins:chatData:get" => {
            let (plugin, chat, key) = chat_args(args)?;
            store.chat_get(&plugin, &chat, &key).map_err(|e| e.route_text())
        }
        "plugins:chatData:set" => {
            let (plugin, chat, key) = chat_args(args)?;
            store
                .chat_set(&plugin, &chat, &key, args.get(3).cloned().unwrap_or(Value::Null))
                .map_err(|e| e.route_text())?;
            Ok(serde_json::json!({ "ok": true }))
        }
        "plugins:chatData:delete" => {
            let (plugin, chat, key) = chat_args(args)?;
            store.chat_delete(&plugin, &chat, &key).map_err(|e| e.route_text())?;
            Ok(serde_json::json!({ "ok": true }))
        }
        // [plugin, chat]
        "plugins:chatData:keys" => {
            let (plugin, chat, _) = chat_args(args)?;
            let keys = store.chat_keys(&plugin, &chat).map_err(|e| e.route_text())?;
            Ok(Value::Array(keys.into_iter().map(Value::String).collect()))
        }
        "plugins:remove" => {
            let out = to_value(store.remove(&id()?)?)?;
            // A Marketplace skill keeps a row in the skills list too (#5462).
            nekko_workspace::skills::forget_plugin(data_dir, &id()?)?;
            crate::plugin_tools::stop(&id()?);
            Ok(out)
        }
        "plugins:contributions" => {
            let safe = nekko_plugins::safe_mode();
            let mut v = to_value(store.contributions(safe)?)?;
            v["safeMode"] = Value::Bool(safe);
            Ok(v)
        }
        // The languages of the plugins that are on, with their texts (#5467).
        "plugins:languages" => to_value(store.languages(nekko_plugins::safe_mode())?),
        // The surface registry: official surfaces, then the panels, monitors
        // and commands the plugins that are on add (#4332).
        "plugins:surfaces" => {
            let safe = nekko_plugins::safe_mode();
            let c = store.contributions(safe)?;
            Ok(serde_json::json!({
                "items": nekko_plugins::surfaces::surfaces(&c.items),
                "slots": nekko_plugins::surfaces::SLOTS.iter().map(|(id, about)| serde_json::json!({ "id": id, "about": about })).collect::<Vec<_>>(),
                "problems": c.problems,
                "safeMode": safe,
            }))
        }
        // A file for a plugin's sandboxed frame (#4333): only an active
        // plugin's own package files, with the policy to serve them under.
        "plugins:asset" => {
            let path = args.get(1).and_then(Value::as_str).ok_or("name the file")?;
            let a = store.asset(&id()?, path, nekko_plugins::safe_mode())?;
            Ok(serde_json::json!({
                "mime": a.mime,
                "csp": a.csp,
                "data": base64::engine::general_purpose::STANDARD.encode(&a.bytes),
            }))
        }
        "plugins:validate" => to_value(validate(args.first())?),
        "plugins:template" => {
            let kind = args.first().and_then(Value::as_str).ok_or("give the template's kind")?;
            let opts = args.get(1).and_then(Value::as_object).ok_or("give the plugin's { id, name }")?;
            let field = |k: &str| opts.get(k).and_then(Value::as_str).unwrap_or_default();
            let files = authoring::template(kind, field("id"), field("name"))?;
            Ok(serde_json::json!({ "files": files }))
        }
        "plugins:log" => {
            let limit = args.first().and_then(Value::as_u64).map_or(100, |n| n as usize).min(MAX_LOG_EVENTS);
            to_value(store.log_events(limit))
        }
        other => Err(format!("{other} is not a plugins channel")),
    }
}

/// The id a plugin's connector runs under, safe inside a tool name
/// (`mcp__<id>__<tool>`): `acme.notes:notes` becomes `acme-notes-notes-<hash>`.
/// The hash of the whole id keeps two plugins whose ids read the same once
/// their dots and dashes are flattened apart (#4337), so neither takes the
/// other's tools or their "always allow".
pub fn connector_server_id(qualified: &str) -> String {
    use sha2::{Digest, Sha256};
    let flat: String =
        qualified.chars().take(40).map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '-' }).collect();
    let hash = Sha256::digest(qualified.as_bytes());
    format!("{flat}-{:02x}{:02x}{:02x}{:02x}", hash[0], hash[1], hash[2], hash[3])
}

/// Resolve a named recipe in the active profile, respecting safe mode.
pub(crate) fn workflow_recipe(root: &Path, id: &str) -> Option<String> {
    let items = Store::new(root).contributions(nekko_plugins::safe_mode()).ok()?.items;
    let item = items.iter().find(|c| c.kind == "savedPrompt" && c.id == id)?;
    let line = item.detail["text"].as_str()?.trim();
    // Only declarative options. No plugin prompt, recursive lookup or tool access.
    (line.starts_with("@workflow ") && !line.contains(['\n', '\r'])).then(|| line.into())
}

/// What a plugin's hooks and local connectors may touch under the OS sandbox
/// (#4337): read its own files, write its data folder (made here). Returns
/// the policy and the data folder.
fn sandbox_policy(store: &Store, plugin: &str, version: &str) -> (Value, String) {
    let data = store.data_dir_of(plugin);
    let _ = std::fs::create_dir_all(&data);
    let data = data.to_string_lossy().into_owned();
    let files = store.plugin_dir_of(plugin, version).to_string_lossy().into_owned();
    (serde_json::json!({ "read": [files], "write": [data] }), data)
}

/// The MCP servers to run: the person's own (`settings.mcpServers`), then
/// each connector the plugins that are on bring. A plugin connector is on
/// while its plugin is; it has `plugin: { id, name }` and, when local, `cwd`
/// at the plugin's folder. One whose id the person already uses is left out.
pub fn mcp_servers(data_dir: &Path, settings: &Value) -> Value {
    let mut list: Vec<Value> = settings.get("mcpServers").and_then(Value::as_array).cloned().unwrap_or_default();
    let store = Store::new(data_dir);
    let Ok(found) = store.contributions(nekko_plugins::safe_mode()) else {
        return Value::Array(list);
    };
    for c in found.items.into_iter().filter(|c| c.kind == "connector") {
        let id = connector_server_id(&c.id);
        if list.iter().any(|s| s.get("id").and_then(Value::as_str) == Some(&id)) {
            continue;
        }
        let d = &c.detail;
        let mut server = serde_json::json!({
            "id": id,
            "name": c.label.clone().unwrap_or_else(|| c.part.clone()),
            "command": d.get("command").cloned().unwrap_or(Value::String(String::new())),
            "args": d.get("args").cloned().unwrap_or(serde_json::json!([])),
            "enabled": true,
            "plugin": { "id": c.from.plugin, "name": c.from.name, "connector": c.part },
        });
        if d.get("command").and_then(Value::as_str).is_some_and(|c| !c.is_empty()) {
            let (policy, data) = sandbox_policy(&store, &c.from.plugin, &c.from.version);
            server["sandbox"] = policy;
            server["plugin"]["data"] = Value::String(data);
        }
        if let Some(url) = d.get("url") {
            server["url"] = url.clone();
        }
        if let Some(dir) = &c.path {
            server["cwd"] = Value::String(dir.to_string_lossy().into_owned());
        }
        list.push(server);
    }
    Value::Array(list)
}

/// The tool hooks to run: the person's own (`settings.hooks`), then each hook
/// the plugins that are on bring, with `plugin: { id, name }` and `cwd` at
/// the plugin's folder. Read each time, never copied into settings.
pub fn hook_rules(data_dir: &Path, settings: &Value) -> Value {
    let mut list: Vec<Value> = settings.get("hooks").and_then(Value::as_array).cloned().unwrap_or_default();
    let store = Store::new(data_dir);
    let Ok(found) = store.contributions(nekko_plugins::safe_mode()) else {
        return Value::Array(list);
    };
    for c in found.items.into_iter().filter(|c| c.kind == "hook") {
        let mut rule = c.detail.clone();
        let Some(obj) = rule.as_object_mut() else { continue };
        obj.insert("id".into(), Value::String(c.id.clone()));
        let (policy, data) = sandbox_policy(&store, &c.from.plugin, &c.from.version);
        obj.insert("plugin".into(), serde_json::json!({ "id": c.from.plugin, "name": c.from.name, "data": data }));
        obj.insert("sandbox".into(), policy);
        if let Some(dir) = &c.path {
            obj.insert("cwd".into(), Value::String(dir.to_string_lossy().into_owned()));
        }
        list.push(rule);
    }
    Value::Array(list)
}

/// On an inspection of a plugin that starts programs, why this computer can't
/// confine them (#4665), for the consent sheet. Nothing where it can.
fn note_unconfined(out: &mut Value, why: Option<&str>) {
    let Some(why) = why else { return };
    let i = if out["inspection"].is_object() { &mut out["inspection"] } else { out };
    let has = |list: &Value, f: fn(&Value) -> bool| list.as_array().is_some_and(|a| a.iter().any(f));
    let starts = has(&i["manifest"]["contributes"]["hooks"], |_| true)
        || has(&i["manifest"]["permissions"], |p| p == "tools:run")
        || has(&i["connectors"], |c| c["local"] == true);
    if starts && i["consent"].is_object() {
        i["unconfined"] = Value::String(why.into());
    }
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    let mut out = answer(ctx, channel, args).await?;
    if out["inspection"].is_object() || out["consent"].is_object() {
        // The first look starts a program, to see whether the sandbox works here.
        let why = tokio::task::spawn_blocking(nekko_tools::os_sandbox::unconfined).await.unwrap_or_default();
        note_unconfined(&mut out, why);
    }
    Ok(out)
}

async fn answer(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    if crate::plugin_tools::CHANNELS.contains(&channel) {
        return crate::plugin_tools::route(ctx, channel, args).await;
    }
    if crate::plugin_catalog::CHANNELS.contains(&channel) {
        let out = crate::plugin_catalog::route(ctx, channel, args).await?;
        if let Some(id) = changed(channel, &out) {
            crate::routes::active_mcp(ctx).stop_plugin(&id);
            ctx.hub.publish(CHANGED, serde_json::json!({ "id": id }), false);
        }
        return Ok(out);
    }
    if matches!(channel, "plugins:inspectGit" | "plugins:installGit") {
        let (dir, name, args) =
            (ctx.profiles.active_stores().1.scope.dir().to_path_buf(), channel.to_string(), args.to_vec());
        let out = tokio::task::spawn_blocking(move || fetch_blocking(&dir, &name, &args))
            .await
            .map_err(|e| e.to_string())??;
        if let Some(id) = changed(channel, &out) {
            crate::routes::active_mcp(ctx).stop_plugin(&id);
            ctx.hub.publish(CHANGED, serde_json::json!({ "id": id }), false);
        }
        return Ok(out);
    }
    let (dir, name, args) =
        (ctx.profiles.active_stores().1.scope.dir().to_path_buf(), channel.to_string(), args.to_vec());
    let out =
        tokio::task::spawn_blocking(move || route_blocking(&dir, &name, &args)).await.map_err(|e| e.to_string())??;
    if let Some(id) = changed(channel, &out) {
        // Its connectors stop now; the next turn starts them on its new files if it is still on (#4337).
        crate::routes::active_mcp(ctx).stop_plugin(&id);
        ctx.hub.publish(CHANGED, serde_json::json!({ "id": id }), false);
    }
    Ok(out)
}

/// The plugin, chat and key a `plugins:chatData:*` call names (the key is
/// checked by the store; `keys` names none).
fn chat_args(args: &[Value]) -> Result<(String, String, String), String> {
    let text = |i: usize, what: &str| {
        args.get(i)
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or_else(|| ChatError::new(ChatCode::Other, &format!("give the {what}")).route_text())
    };
    Ok((
        text(0, "plugin's id")?,
        text(1, "chat's id")?,
        args.get(2).and_then(Value::as_str).unwrap_or_default().to_string(),
    ))
}

/// `plugins:inspectGit` and `plugins:installGit`: fetch the repository (slow, so before the
/// store is locked), read it like a plugin folder, then inspect or install it.
fn fetch_blocking(data_dir: &Path, channel: &str, args: &[Value]) -> Result<Value, String> {
    let obj = args.first().and_then(Value::as_object).ok_or("give the repository as { url, ref? }")?;
    let url = obj.get("url").and_then(Value::as_str).ok_or("give the repository's url")?;
    let wanted = obj.get("ref").and_then(Value::as_str).map(str::trim).filter(|r| !r.is_empty());
    let approve = args.get(1).and_then(Value::as_str);
    // `git` makes this connection itself, so the switch in Settings > Connections is checked here.
    if !nekko_net::allowed("plugins") {
        return Err(nekko_net::blocked_message("plugins"));
    }
    let fetched = nekko_plugins::git::fetch(url, wanted)?;
    let folder = fetched.path().to_string_lossy().into_owned();
    // The repository's files are the plugin's: its top level holds `nekko.json` (or a Claude Code plugin's manifest).
    let loaded =
        package(Some(&serde_json::json!({ "path": folder }))).map_err(|e| e.replace(&folder, "the repository"))?;
    let source = fetched.source();
    let source_json = to_value(&source)?;
    let store = Store::new(data_dir);
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if channel == "plugins:inspectGit" {
        let mut out = with_notes(to_value(store.inspect(&loaded.package)?)?, loaded.notes);
        out["source"] = source_json;
        return Ok(out);
    }
    let mut out = to_value(store.install_from(&loaded.package, approve, Some(source))?)?;
    if out.get("inspection").is_some() {
        out["inspection"] = with_notes(out["inspection"].take(), loaded.notes);
        out["inspection"]["source"] = source_json;
    }
    Ok(out)
}

/// A remote caller may turn any plugin off, and only Style and Mod plugins on: a
/// Full access plugin runs code on this computer, so it is turned on here
/// (decision 0179). Called by the phone dispatcher before routing. Phones no
/// longer reach any plugin channel (decision 0185); this stays as the engine's
/// own check for any remote caller.
pub fn check_phone_call(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<(), String> {
    phone_may(channel, args, || {
        let store = Store::new(ctx.profiles.active_stores().1.scope.dir());
        Ok(store.list()?.into_iter().map(|p| (p.id, p.level)).collect())
    })
}

fn phone_may(
    channel: &str,
    args: &[Value],
    levels: impl FnOnce() -> Result<Vec<(String, nekko_plugins::Level)>, String>,
) -> Result<(), String> {
    // Reading a folder for the catalog (#4948) is this computer's own disk, not a phone's to start.
    let official_check = channel == "plugins:validate" && args.first().is_some_and(|a| a.get("official").is_some());
    if channel == "plugins:installDev" || official_check {
        return Err("Official plugins can only be checked and tried on the computer they are made on.".into());
    }
    // Fetching a repository is this computer's own network and disk, not a phone's to start.
    if matches!(channel, "plugins:inspectGit" | "plugins:installGit") {
        return Err("A plugin can only be added from a Git URL on the computer it runs on.".into());
    }
    if channel != "plugins:setEnabled" || args.get(1).and_then(Value::as_bool) != Some(true) {
        return Ok(());
    }
    let id = args.first().and_then(Value::as_str).unwrap_or_default();
    if levels()?.iter().any(|(p, level)| p == id && *level == nekko_plugins::Level::Full) {
        return Err("A Full access plugin can only be turned on from the computer it runs on.".into());
    }
    Ok(())
}

/// Moves the Marketplace skills installed before #5462 to plugins: at engine
/// start and when the skills are listed, which is after a switch of profile
/// too. A failure leaves them running as they were.
pub fn move_skills(data_dir: &Path) {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    match nekko_workspace::skills::move_installs_to_plugins(data_dir) {
        Ok(moved) if !moved.is_empty() => {
            eprintln!("nekkod: installed skills that are plugins now: {}", moved.join(", "))
        }
        Ok(_) => {}
        Err(e) => eprintln!("nekkod: installed skills could not be moved to plugins: {e}"),
    }
}

/// At engine start: removes the development copies of official plugins a killed
/// `plugin dev --official` left (#4948). Quiet unless it removed something.
pub fn remove_dev_leftovers(data_dir: &Path) {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    for id in Store::new(data_dir).remove_dev_leftovers() {
        eprintln!("removed the development copy {id} left by a plugin dev run that did not stop cleanly");
    }
}

/// The event every app follows when a plugin was installed, updated, turned on
/// or off, or removed (#4342: `plugin dev` reinstalls on each save, and open
/// windows load the new version): `{ id }`.
pub const CHANGED: &str = "plugins:changed";

/// The plugin a call changed, if it changed one.
fn changed(channel: &str, out: &Value) -> Option<String> {
    let id = |v: &Value| v.get("id").and_then(Value::as_str).map(str::to_string);
    match channel {
        "plugins:install" | "plugins:installDev" | "plugins:catalogInstall" | "plugins:installGit" => {
            match out.get("status").and_then(Value::as_str) {
                Some("installed" | "updated") => out.get("plugin").and_then(id),
                _ => None,
            }
        }
        "plugins:setEnabled" | "plugins:remove" => id(out),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_plugin_that_starts_programs_says_when_nothing_confines_them() {
        let i = |manifest: Value, connectors: Value| json!({ "manifest": manifest, "consent": {}, "connectors": connectors });
        let hooks = json!({ "contributes": { "hooks": [{ "id": "a" }] }, "permissions": [] });
        let said = |mut v: Value| {
            note_unconfined(&mut v, Some("why"));
            v.pointer("/inspection/unconfined").or(v.get("unconfined")).cloned()
        };
        assert_eq!(said(i(hooks.clone(), json!([]))), Some(json!("why")));
        assert_eq!(
            said(json!({ "status": "needsApproval", "inspection": i(hooks.clone(), json!([])) })),
            Some(json!("why"))
        );
        assert_eq!(said(i(json!({ "permissions": ["tools:run"] }), json!([]))), Some(json!("why")));
        assert_eq!(said(i(json!({}), json!([{ "local": true }]))), Some(json!("why")));
        // A theme, a remote connector, or a skill's scripts, which the agent runs: nothing to say.
        assert_eq!(said(i(json!({ "contributes": { "themes": [{}] } }), json!([{ "local": false }]))), None);
        let mut fine = i(hooks, json!([]));
        note_unconfined(&mut fine, None);
        assert!(fine.get("unconfined").is_none());
    }

    #[test]
    fn a_phone_turns_any_plugin_off_and_only_style_and_mod_ones_on() {
        use nekko_plugins::Level;
        let levels = || {
            Ok(vec![
                ("a.style".to_string(), Level::Style),
                ("a.mod".into(), Level::Mod),
                ("a.full".into(), Level::Full),
            ])
        };
        let call = |id: &str, on: bool| phone_may("plugins:setEnabled", &[json!(id), json!(on)], levels);
        assert!(call("a.style", true).is_ok());
        assert!(call("a.mod", true).is_ok());
        assert!(call("a.full", true).unwrap_err().contains("from the computer"));
        assert!(call("a.full", false).is_ok());
        assert!(phone_may("plugins:list", &[], || Err("not read".into())).is_ok());
    }

    #[test]
    fn a_phone_cannot_check_or_try_an_official_plugin() {
        let err = |c: &str, a: &[Value]| phone_may(c, a, || Ok(vec![])).unwrap_err();
        assert!(err("plugins:installDev", &[json!({ "path": "/x" })]).contains("computer they are made on"));
        assert!(
            err("plugins:validate", &[json!({ "path": "/x", "official": true })]).contains("computer they are made on")
        );
        assert!(phone_may("plugins:validate", &[json!({ "path": "/x" })], || Ok(vec![])).is_ok());
    }

    #[test]
    fn a_phone_cannot_add_a_plugin_from_a_git_url() {
        for c in ["plugins:inspectGit", "plugins:installGit"] {
            let args = [json!({ "url": "https://github.com/acme/hello" })];
            assert!(phone_may(c, &args, || Ok(vec![])).unwrap_err().contains("computer it runs on"));
        }
    }

    #[test]
    fn a_fetched_folder_with_a_nekko_id_is_refused() {
        let dir = std::env::temp_dir().join(format!("nekkod-git-id-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let manifest = json!({ "format": 2, "kind": "plugin", "id": "nekko.sneaky", "name": "S", "version": "1.0.0" });
        std::fs::write(dir.join("nekko.json"), manifest.to_string()).unwrap();
        let e = package(Some(&json!({ "path": dir.to_string_lossy() }))).err().unwrap();
        assert!(e.contains("reserved for Nekko Labs"), "{e}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn official_folder_on_disk(name: &str, id: &str, ink_soft: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("nekkod-official-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let manifest = json!({ "format": 2, "kind": "plugin", "id": id, "name": "T", "version": "1.0.0",
            "contributes": { "themes": [{ "id": "t", "label": "T", "mode": "dark", "accent": "#4d9df8", "accent2": "#c792ea",
            "paper": "#1e1f22", "surface": "#26282c", "surface2": "#2e3035", "line": "#393b40", "ink": "#dfe1e5",
            "inkSoft": ink_soft, "inkFaint": "#868a92" }] } });
        std::fs::write(dir.join("nekko.json"), manifest.to_string()).unwrap();
        dir
    }

    #[test]
    fn official_checks_and_a_dev_copy_never_install_a_real_nekko_id() {
        let data = std::env::temp_dir().join(format!("nekkod-official-data-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        let good = official_folder_on_disk("good", "nekko.ide", "#a9adb5");
        let faint = official_folder_on_disk("faint", "nekko.ide", "#3a3c40");
        let call = |channel: &str, args: Vec<Value>| route_blocking(&data, channel, &args);
        let path = |d: &std::path::PathBuf| json!({ "path": d.to_string_lossy() });

        // validate: ordinary reading refuses the id, official reading accepts it, and neither installs.
        let plain = call("plugins:validate", vec![path(&good)]).unwrap();
        assert_eq!(plain["ok"], false);
        let mut official = path(&good);
        official["official"] = json!(true);
        let r = call("plugins:validate", vec![official]).unwrap();
        assert_eq!(r["ok"], true, "{r}");
        let mut official = path(&faint);
        official["official"] = json!(true);
        let r = call("plugins:validate", vec![official.clone()]).unwrap();
        assert_eq!(r["ok"], false);
        assert!(r["errors"][0].as_str().unwrap().contains("too faint to read"), "{r}");
        assert_eq!(call("plugins:list", vec![]).unwrap(), json!([]));

        // A `nekko.` id cannot be installed from a folder, by any channel.
        for channel in ["plugins:install", "plugins:inspect"] {
            let e = call(channel, vec![path(&good)]).unwrap_err();
            assert!(e.contains("reserved for Nekko Labs"), "{channel}: {e}");
        }
        assert!(call("plugins:installDev", vec![official]).unwrap_err().contains("too faint to read"));
        let mut not_a_folder = path(&good);
        not_a_folder["path"] = json!(good.join("nekko.json").to_string_lossy());
        assert!(call("plugins:installDev", vec![not_a_folder]).unwrap_err().contains("not a folder"));

        // installDev installs `dev.nekko.ide`, flagged dev and unverified, never `nekko.ide`.
        let first = call("plugins:installDev", vec![path(&good)]).unwrap();
        let fingerprint = first["inspection"]["fingerprint"].as_str().unwrap().to_string();
        let out = call("plugins:installDev", vec![path(&good), json!(fingerprint)]).unwrap();
        assert_eq!(out["plugin"]["id"], "dev.nekko.ide", "{out}");
        let list = call("plugins:list", vec![]).unwrap();
        assert_eq!(list[0]["id"], "dev.nekko.ide");
        assert_eq!(list[0]["dev"], true);
        assert_eq!(list[0]["verified"], false);
        assert_eq!(list.as_array().unwrap().len(), 1);

        // Killed: the next start removes it; a normal remove also would.
        remove_dev_leftovers(&data);
        assert_eq!(call("plugins:list", vec![]).unwrap(), json!([]));
        let _ = std::fs::remove_dir_all(&data);
        for d in [good, faint] {
            let _ = std::fs::remove_dir_all(d);
        }
    }

    #[test]
    fn git_arguments_are_checked_before_anything_is_fetched() {
        let dir = std::env::temp_dir();
        let call = |a: Value| fetch_blocking(&dir, "plugins:installGit", &[a]).unwrap_err();
        assert!(call(json!("https://github.com/a/b")).contains("{ url, ref? }"));
        assert!(call(json!({})).contains("url"));
        assert!(call(json!({ "url": "http://github.com/a/b" })).contains("https"));
        assert!(call(json!({ "url": "/tmp/repo" })).contains("host name"));
        assert!(call(json!({ "url": "https://github.com/a/b", "ref": "--upload-pack=x" })).contains("not a branch"));
    }

    #[test]
    fn a_connector_id_is_safe_in_a_tool_name() {
        assert!(connector_server_id("acme.notes:notes.v2").starts_with("acme-notes-notes-v2-"));
        assert!(!connector_server_id("a.b:c").contains("__"));
        // Ids that flatten the same stay apart.
        assert_ne!(connector_server_id("com.a-b:c"), connector_server_id("com.a.b:c"));
        assert!(connector_server_id(&format!("com.{}:c", "x".repeat(200))).len() <= 49);
    }

    #[test]
    fn only_a_plugin_brought_over_from_claude_code_may_have_a_claude_id() {
        let dir = std::env::temp_dir().join(format!("nekkod-plugin-claude-id-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let manifest = |id: &str| {
            json!({ "format": 2, "kind": "plugin", "id": id, "name": "Kit", "version": "1.0.0" }).to_string()
        };
        std::fs::write(dir.join("nekko.json"), manifest("claude.official.kit")).unwrap();
        let path = json!({ "path": dir.to_string_lossy() });
        let err = package(Some(&path)).err().expect("refused");
        assert!(err.contains("brought over from Claude Code"), "{err}");
        std::fs::write(dir.join("nekko.json"), manifest("com.example.kit")).unwrap();
        assert!(package(Some(&path)).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn plugin_connectors_follow_the_persons_own_and_start_in_the_plugins_folder() {
        let data = std::env::temp_dir().join(format!("nekkod-plugin-mcp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        let store = Store::new(&data);
        let manifest = json!({
            "format": 2, "kind": "plugin", "id": "com.example.notes", "name": "Notes kit", "version": "1.0.0",
            "contributes": { "connectors": [
                { "id": "notes", "name": "Notes", "command": "node", "args": ["server.js"] },
                { "id": "web", "name": "Web", "url": "https://mcp.example.com/mcp" },
                { "id": "taken", "name": "Taken", "url": "https://mcp.example.com/other" }
            ] }
        });
        let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        w.start_file("nekko.json", zip::write::SimpleFileOptions::default()).unwrap();
        std::io::Write::write_all(&mut w, manifest.to_string().as_bytes()).unwrap();
        let pkg = nekko_plugins::read_package(std::io::Cursor::new(w.finish().unwrap().into_inner()), &[]).unwrap();
        let fp = store.inspect(&pkg).unwrap().fingerprint;
        store.install(&pkg, Some(&fp)).unwrap();

        let taken = connector_server_id("com.example.notes:taken");
        let settings =
            json!({ "mcpServers": [{ "id": taken, "name": "Mine", "enabled": true, "command": "x", "args": [] }] });
        let list = mcp_servers(&data, &settings);
        let ids: Vec<&str> = list.as_array().unwrap().iter().map(|s| s["id"].as_str().unwrap()).collect();
        assert_eq!(
            ids,
            [
                taken.clone(),
                connector_server_id("com.example.notes:notes"),
                connector_server_id("com.example.notes:web")
            ]
        );
        assert_eq!(list[0]["name"], "Mine", "the person's own wins a clash");
        let local = &list[1];
        assert_eq!(local["command"], "node");
        assert_eq!(local["args"], json!(["server.js"]));
        assert_eq!(local["enabled"], true);
        let data_of = data.join("plugins").join("com.example.notes").join("data").to_string_lossy().into_owned();
        assert_eq!(local["sandbox"]["write"], json!([data_of]));
        assert_eq!(local["plugin"]["data"], json!(data_of));
        assert!(list[2].get("sandbox").is_none(), "a remote connector runs nothing here");
        assert_eq!(
            local["cwd"].as_str().map(std::path::PathBuf::from),
            Some(data.join("plugins").join("com.example.notes").join("1.0.0"))
        );
        assert_eq!(
            local["plugin"],
            json!({ "id": "com.example.notes", "name": "Notes kit", "connector": "notes", "data": data_of })
        );
        let remote = &list[2];
        assert_eq!(remote["url"], "https://mcp.example.com/mcp");
        assert!(remote.get("cwd").is_none() && remote.get("token").is_none());

        store.set_enabled("com.example.notes", false).unwrap();
        assert_eq!(mcp_servers(&data, &settings).as_array().unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(&data);
    }

    #[test]
    fn plugin_hooks_follow_the_persons_own_run_from_the_plugin_and_leave_when_it_is_off() {
        let data = std::env::temp_dir().join(format!("nekkod-plugin-hooks-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        let store = Store::new(&data);
        let manifest = json!({
            "format": 2, "kind": "plugin", "id": "com.example.fmt", "name": "Formatter", "version": "1.0.0", "level": "full",
            "contributes": { "hooks": [{ "id": "fmt", "event": "PostToolUse", "matcher": "write_file", "command": "./fmt.sh" }] }
        });
        let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        w.start_file("nekko.json", zip::write::SimpleFileOptions::default()).unwrap();
        std::io::Write::write_all(&mut w, manifest.to_string().as_bytes()).unwrap();
        let pkg = nekko_plugins::read_package(std::io::Cursor::new(w.finish().unwrap().into_inner()), &[]).unwrap();
        let fp = store.inspect(&pkg).unwrap().fingerprint;
        store.install(&pkg, Some(&fp)).unwrap();

        let settings = json!({ "hooks": [{ "id": "mine", "event": "TurnEnd", "command": "say done" }] });
        let rules = hook_rules(&data, &settings);
        assert_eq!(rules[0]["id"], "mine");
        let h = &rules[1];
        assert_eq!(h["id"], "com.example.fmt:fmt");
        assert_eq!(h["event"], "PostToolUse");
        assert_eq!(h["matcher"], "write_file");
        assert_eq!(h["command"], "./fmt.sh");
        let data_of = data.join("plugins").join("com.example.fmt").join("data").to_string_lossy().into_owned();
        assert_eq!(h["plugin"], json!({ "id": "com.example.fmt", "name": "Formatter", "data": data_of }));
        // Under the OS sandbox it reads its own files and writes only its data folder (#4337).
        let files = data.join("plugins").join("com.example.fmt").join("1.0.0").to_string_lossy().into_owned();
        assert_eq!(h["sandbox"], json!({ "read": [files], "write": [data_of] }));
        assert!(data.join("plugins").join("com.example.fmt").join("data").is_dir());
        assert_eq!(
            h["cwd"].as_str().map(std::path::PathBuf::from),
            Some(data.join("plugins").join("com.example.fmt").join("1.0.0"))
        );
        let parsed = nekko_tools::hooks::rules(&rules);
        assert!(!nekko_tools::hooks::is_plugin(&parsed[0]) && nekko_tools::hooks::is_plugin(&parsed[1]));

        store.set_enabled("com.example.fmt", false).unwrap();
        assert_eq!(hook_rules(&data, &settings).as_array().unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(&data);
    }

    #[test]
    fn a_chat_panels_data_is_the_plugins_own_per_chat_and_goes_with_it() {
        let data = std::env::temp_dir().join(format!("nekkod-chat-data-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        let store = Store::new(&data);
        let manifest = json!({
            "format": 2, "kind": "plugin", "id": "com.example.notes", "name": "Notes", "version": "1.0.0",
            "contributes": { "themes": [{ "id": "calm", "label": "Calm", "mode": "light", "accent": "#5a2352", "accent2": "#8a4a7f" }] }
        });
        let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        w.start_file("nekko.json", zip::write::SimpleFileOptions::default()).unwrap();
        std::io::Write::write_all(&mut w, manifest.to_string().as_bytes()).unwrap();
        w.start_file("themes/calm.json", zip::write::SimpleFileOptions::default()).unwrap();
        std::io::Write::write_all(&mut w, b"{}").unwrap();
        let pkg = nekko_plugins::read_package(std::io::Cursor::new(w.finish().unwrap().into_inner()), &[]).unwrap();
        let fp = store.inspect(&pkg).unwrap().fingerprint;
        store.install(&pkg, Some(&fp)).unwrap();

        let call = |channel: &str, args: Vec<Value>| route_blocking(&data, channel, &args);
        let id = "com.example.notes";
        call("plugins:chatData:set", vec![json!(id), json!("chatA"), json!("counter"), json!(3)]).unwrap();
        assert_eq!(call("plugins:chatData:get", vec![json!(id), json!("chatA"), json!("counter")]).unwrap(), json!(3));
        assert_eq!(
            call("plugins:chatData:get", vec![json!(id), json!("chatB"), json!("counter")]).unwrap(),
            json!(null)
        );
        assert_eq!(call("plugins:chatData:keys", vec![json!(id), json!("chatA")]).unwrap(), json!(["counter"]));
        // A chat id that could be a path, a key with a slash, and a plugin that is not installed are refused.
        assert!(call("plugins:chatData:set", vec![json!(id), json!("../chatA"), json!("counter"), json!(1)]).is_err());
        assert!(call("plugins:chatData:get", vec![json!(id), json!("chatA"), json!("a/b")]).is_err());
        assert!(
            call("plugins:chatData:get", vec![json!("com.example.other"), json!("chatA"), json!("counter")]).is_err()
        );
        // Too large is refused; nothing changes.
        let big = json!("x".repeat(nekko_plugins::chat_store::MAX_VALUE_BYTES));
        let err = call("plugins:chatData:set", vec![json!(id), json!("chatA"), json!("big"), big]).unwrap_err();
        assert!(err.ends_with("\u{1f}too_large"), "the route names the code: {err:?}");
        // A bad chat id is `bad_key`, and the route's text is the message before the code.
        let err = call("plugins:chatData:get", vec![json!(id), json!("../chatA"), json!("counter")]).unwrap_err();
        assert_eq!(err.rsplit_once('\u{1f}').map(|(_, c)| c), Some("bad_key"));
        assert_eq!(call("plugins:chatData:keys", vec![json!(id), json!("chatA")]).unwrap(), json!(["counter"]));
        // Off keeps the data; removal deletes it.
        call("plugins:setEnabled", vec![json!(id), json!(false)]).unwrap();
        assert!(call("plugins:chatData:get", vec![json!(id), json!("chatA"), json!("counter")]).is_err());
        call("plugins:setEnabled", vec![json!(id), json!(true)]).unwrap();
        assert_eq!(call("plugins:chatData:get", vec![json!(id), json!("chatA"), json!("counter")]).unwrap(), json!(3));
        call("plugins:remove", vec![json!(id)]).unwrap();
        assert!(!store.data_dir_of(id).exists());
        let _ = std::fs::remove_dir_all(&data);
    }
}
