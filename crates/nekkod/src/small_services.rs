//! The small services the daemon took over last (PF14 A4): stacked pull
//! requests (`pr:continueStack`, `pr:linkStack`, `nekko-workspace`'s
//! `stacks`), wiping the user's data (`data:wipe`), the app's version
//! (`app:info`), the folder picker (`workspace:add`), and the catalog
//! refresh checks (`updates:check` and their scheduler, a port of
//! `packages/host/src/update-checks.ts`), and the MCP entries other agent
//! tools hold (`integrations:*`, `nekko-workspace`'s `integrations`).
//! `session:watches` is in `watches.rs`.

use crate::routes::Ctx;
use futures_util::future::BoxFuture;
use nekko_workspace::integrations;
use nekko_workspace::stacks::{self, StackHost};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// The channels served here.
pub const CHANNELS: &[&str] = &[
    "pr:continueStack",
    "pr:linkStack",
    "data:wipe",
    "app:info",
    // SK-3: only through the phone gate, behind the desktop's `quitFromPhone` switch.
    "app:quit",
    "updates:check",
    "workspace:add",
    "integrations:detect",
    "integrations:install",
    "integrations:snippet",
    // Internal: the desktop app re-points the entries this app wrote
    // when its server's address or token changes.
    "integrations:refresh",
];

/// How often scheduled checks run (`INTERVAL_MS`).
const INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);
/// Let startup settle before the first check (`START_DELAY_MS`).
const START_DELAY: Duration = Duration::from_secs(8);

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn arg(args: &[Value], i: usize) -> &Value {
    args.get(i).unwrap_or(&Value::Null)
}

fn text(args: &[Value], i: usize) -> String {
    nekko_js::display(arg(args, i))
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    match channel {
        "pr:continueStack" => {
            let host = DaemonStacks::new(ctx).await;
            stacks::continue_stack(&host, &text(args, 0), &text(args, 1)).await
        }
        "pr:linkStack" => {
            let host = DaemonStacks::new(ctx).await;
            Ok(stacks::link_stack(&host, &text(args, 0), &text(args, 1)).await)
        }
        "data:wipe" => wipe(ctx, arg(args, 0)).await,
        "app:info" => {
            let mut info = app_info(&ctx.app.facts);
            let settings = crate::settings::current(ctx).await;
            let system_name = crate::host_name::friendly_host_name();
            info["computerName"] = json!(computer_name(&settings, &system_name));
            info["systemName"] = json!(system_name);
            info["machineIcon"] = settings.get("machineIcon").cloned().unwrap_or(Value::Null);
            info["sharesModels"] = json!(crate::model_tunnel::sharing(&settings));
            let on = crate::settings::current(ctx).await.get("quitFromPhone") == Some(&Value::Bool(true));
            info["quitFromPhone"] = json!(on);
            Ok(info)
        }
        "app:quit" => Ok(quit(ctx)),
        "updates:check" => {
            ctx.update_checks.run(ctx, true).await;
            Ok(Value::Null)
        }
        "workspace:add" => add_folder(ctx).await,
        "integrations:detect" => {
            let home = nekko_js::home_dir_string();
            blocking(move || Ok(integrations::detect(&home))).await
        }
        "integrations:install" | "integrations:snippet" | "integrations:refresh" => {
            // `integrations:refresh` takes only the target.
            let at = usize::from(channel != "integrations:refresh");
            let (home, tool, target) =
                (nekko_js::home_dir_string(), arg(args, 0).clone(), subagent_target(ctx, arg(args, at)).await);
            match channel {
                "integrations:install" => blocking(move || integrations::install(&home, &tool, &target)).await,
                "integrations:snippet" => Ok(integrations::snippet(&tool, &target)),
                _ => blocking(move || refresh_all(&home, &target)).await,
            }
        }
        other => Err(format!("{other} is not a small-service channel")),
    }
}

// ---- integrations:* ----

async fn blocking(f: impl FnOnce() -> Result<Value, String> + Send + 'static) -> Result<Value, String> {
    tokio::task::spawn_blocking(f).await.map_err(|e| format!("integrations call failed: {e}"))?
}

/// How a written MCP entry should reach this app. The caller's target when it
/// gives one; otherwise the desktop app's (desktop.rs: the local server's
/// address and token and the CLI launcher, which the renderer never holds),
/// and the portable `npx` form where there is none (the web edition).
async fn subagent_target(ctx: &Ctx, given: &Value) -> Value {
    if given.is_object() {
        return given.clone();
    }
    match &ctx.desktop {
        Some(desktop) => desktop.target(ctx).await,
        None => json!({}),
    }
}

/// `refreshLocalAccess`'s loop: every tool that already carries an entry,
/// re-pointed when this app wrote it. A config someone else broke is skipped,
/// as the TS loop's `catch` skipped it. The ids rewritten.
pub(crate) fn refresh_all(home: &str, target: &Value) -> Result<Value, String> {
    let tools = integrations::detect(home);
    let mut done = Vec::new();
    for tool in tools.as_array().into_iter().flatten() {
        if tool["installed"] != json!(true) {
            continue;
        }
        if let Ok(true) = integrations::refresh(home, &tool["id"], target) {
            done.push(tool["id"].clone());
        }
    }
    Ok(Value::Array(done))
}

// ---- app:info ----

/// The app facts `app:info` reports: the desktop app's version (its launch
/// config) or the Local Web UI's (`NEKKO_VERSION`), and which edition.
#[derive(Clone, Debug, Default)]
pub struct AppFacts {
    pub version: Option<String>,
    pub edition: Option<String>,
}

/// `appInfo()`: `{ version, platform, edition }`, as Electron main (desktop)
/// or the Local Web UI's host answered it.
pub fn app_info(facts: &AppFacts) -> Value {
    let version = facts
        .version
        .clone()
        .or_else(|| option_env!("NEKKO_BUILD_VERSION").map(str::to_string))
        .or_else(source_release)
        .or_else(|| std::env::var("NEKKO_VERSION").ok())
        .unwrap_or_else(|| "0.0.0".into());
    // The command line's engine answers as `web`: a phone paired with `nekko-agent computer serve`
    // knows only the two. Usage reports read the fact itself (telemetry.rs).
    let edition = if facts.edition.as_deref() == Some("desktop") { "desktop" } else { "web" };
    let hostname = crate::host_name::raw_host_name();
    // Support, not readiness: an installed model and a working local runtime are still required.
    json!({ "version": version, "platform": crate::admission::platform(), "edition": edition, "hostname": hostname,
        "capabilities": { "imageGeneration": true } })
}

/// The newest release a Nekko Agent checkout contains, when this engine was
/// built from one (`target/release/nekkod` run by the Local Web UI or the CLI
/// from source, or `cargo run`). The desktop app resolves its own version the
/// same way (`apps/desktop/src/main/appVersion.ts`) and passes it in; without
/// this, a source run reports the manifests' version, which only moves when a
/// release bumps it, so usage reports grouped source runs under an old release.
/// None for an installed engine, or one inside some other repository.
fn source_release() -> Option<String> {
    static RELEASE: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    RELEASE
        .get_or_init(|| newest_release(&crate::worktrees::git(source_checkout()?, &["tag", "--merged", "HEAD"]).ok()?))
        .clone()
}

/// The Nekko Agent checkout this engine was built in, when it runs from one:
/// the desktop app, Local Web UI or CLI run from source, or `cargo run`. None
/// for an installed engine, or one inside some other repository.
fn source_checkout() -> Option<&'static str> {
    static TOP: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    TOP.get_or_init(|| {
        let exe = std::env::current_exe().ok()?;
        let dir = exe.parent()?.to_str()?;
        let top = crate::worktrees::git(dir, &["rev-parse", "--show-toplevel"]).ok()?;
        std::path::Path::new(&top).join("crates/nekkod/Cargo.toml").is_file().then_some(top)
    })
    .as_deref()
}

/// How this engine was built, as usage reports carry it (`build`): `source`
/// for a run from a Nekko Agent checkout, else `release`. People who run the
/// app from source are often real users, so this identifies them rather than
/// hiding them (Philip, 2026-12-07).
pub fn build_kind() -> &'static str {
    if source_checkout().is_some() { "source" } else { "release" }
}

/// The newest release tag (`v0.10.1024`, or a line's short `v0.10`) as a plain
/// version. Nightlies, prereleases and evidence tags are not releases. A short
/// tag names its line's first release: `v0.10` is `0.10.1000`, `v0.9` is `0.9.0`.
pub(crate) fn newest_release(tags: &str) -> Option<String> {
    let parts = tags
        .lines()
        .filter_map(|tag| {
            let parts: Vec<u64> =
                tag.trim().strip_prefix('v')?.split('.').map(|p| p.parse().ok()).collect::<Option<_>>()?;
            (2..=3).contains(&parts.len()).then_some(parts)
        })
        .max_by_key(|p| (p[0], p[1], p.get(2).copied().unwrap_or(0)))?;
    Some(match parts.as_slice() {
        [major, minor, patch] => format!("{major}.{minor}.{patch}"),
        [major, minor] => format!("{major}.{minor}.{}", if *minor >= 10 { 1000 } else { 0 }),
        _ => return None,
    })
}

/// Names are display-only, never a computer's identity or a trust decision.
pub(crate) fn computer_name(settings: &Value, hostname: &str) -> String {
    settings
        .get("machineName")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .unwrap_or(hostname)
        .chars()
        .take(40)
        .collect()
}

// ---- app:quit ----

/// Asked to stop without a signal: `app:quit` from a phone (SK-3) when there
/// is no desktop app to quit through. `main` selects on it beside the signals.
pub static QUIT: tokio::sync::Notify = tokio::sync::Notify::const_new();

/// `app:quit`: the app's normal quit, a moment after the reply has gone. The
/// desktop app quits through its own path (stopping this daemon as on any
/// quit); headless (the Local Web UI) the daemon shuts itself down. The phone
/// gate checks `quitFromPhone` first; the desktop never calls this channel.
fn quit(ctx: &Ctx) -> Value {
    let ctx = ctx.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(300)).await;
        let via_app = ctx.app.bridge.is_some() && crate::native::bridge(&ctx, json!({ "tool": "quit" })).await.is_ok();
        if !via_app {
            QUIT.notify_one();
        }
    });
    json!({ "quitting": true })
}

// ---- workspace:add ----

/// `workspace:add`: the native folder picker where there is one (the desktop
/// app, through Electron main), adding the chosen folder; headless (the web
/// edition, a cancelled picker) the saved folders.
async fn add_folder(ctx: &Ctx) -> Result<Value, String> {
    match pick_folder(ctx).await? {
        Some(path) => crate::workspace::add_folder(ctx, Some(&json!(path))).await,
        None => Ok(crate::settings::current(ctx).await.get("workspaces").cloned().unwrap_or(json!([]))),
    }
}

/// The native folder picker, or `None` without one. The daemon draws it
/// itself, owned by the app window (native.rs); an app that launched the
/// daemon without `native` (an older desktop main) still answers the bridge's
/// `pickFolder`.
pub async fn pick_folder(ctx: &Ctx) -> Result<Option<String>, String> {
    if let Some(native) = &ctx.native {
        return native.pick_folder(ctx, &Value::Null).await;
    }
    let Some(bridge) = &ctx.app.bridge else { return Ok(None) };
    // No time limit: the user may take a while to choose.
    let res = reqwest::Client::builder()
        .no_proxy()
        .build()
        .unwrap_or_default()
        .post(&bridge.0)
        .header("Authorization", format!("Bearer {}", bridge.1))
        .header("Content-Type", "application/json")
        .body(r#"{"tool":"pickFolder"}"#)
        .send()
        .await
        .map_err(|_| "The folder picker is not available.".to_string())?;
    let ok = res.status().is_success();
    let body: Value = res.json().await.unwrap_or(Value::Null);
    if !ok {
        // An older desktop app's bridge does not know the request: no picker.
        return Ok(None);
    }
    Ok(body.get("path").and_then(Value::as_str).filter(|p| !p.is_empty()).map(str::to_string))
}

// ---- data:wipe ----

/// What a wipe deletes at the top of the data directory: only names the
/// engine or the desktop app create there, never anything else, since the
/// data folder can be one the user chose (`NEKKO_DATA_DIR`, a Docker volume)
/// with their own files beside ours. [`EMPTIED`] are cleared in place and
/// [`KEPT`] stay, each with its reason. A test in profiles/manifest.rs fails
/// for a name that is in none of these lists.
pub const WIPE_OWNED: &[&str] = &[
    // The chat list's saved index, beside the chats wiped above.
    nekko_store::CHAT_LIST_INDEX,
    // What belongs to chats beside their transcripts: which replies were
    // looked at, what each chat was allowed and did, pictures its agent made,
    // files it opened from links, imports and commands' working files.
    "reply-review.json",
    "changes",
    "audit",
    "agent-pictures",
    "linked-files",
    crate::kept_files::FOLDER,
    "import-staging",
    "scratch",
    "dependency-cache",
    // Sign-ins, keys and remote access.
    "tokens.json",
    nekko_harness::TrustedFolders::FILE,
    // A dev build's stand-ins for the OS keystore (keys.rs).
    "settings-keystore.json",
    "tokens-keystore.json",
    "computers-keystore.json",
    "cloud",
    "computers",
    "computers.json",
    "computers-secrets.json",
    "secrets.json",
    "remote.json",
    "remote-activity.json",
    "remote-hello-keys.json",
    "local-relay.json",
    "security.json",
    "provider-seal.key",
    "network-visibility.json",
    "network-ask.json",
    "messaging-state.json",
    // Automation.
    "tasks.json",
    nekko_automation::one_list::BACKUP,
    "workflows.json",
    "workflow-runs.json",
    "workflow-cursors.json",
    "workflow-events.json",
    "workflow-paused.json",
    "workflow-checkouts",
    "training.json",
    "dojo.json",
    "agent-watches.json",
    "resource-queue.json",
    // What the user made, used and saw.
    "todos.json",
    "notebook.json",
    "customizations.json",
    // Voices a person made, with the recordings and consent behind them.
    "voice-library",
    "attachments",
    "backups",
    "comments.json",
    "design.json",
    "fonts",
    "harness",
    "sandboxes",
    "skills.json",
    "skills.before-plugins.json",
    "skill-sources.json",
    "skill-ranking.json",
    "skill-shelves.json",
    // Every plugin, with its settings and what it saved (notes for each chat, #5078).
    "plugins",
    // A cache the removed Vaizer shelf left behind: nothing writes it now, reset still clears it.
    "vaizer.json",
    "benchmarks.json",
    "usage.jsonl",
    "replies.jsonl",
    "quota-history.jsonl",
    // About this computer and the window.
    "machine-profile.json",
    "measured-speeds.json",
    "recommendations-seen.json",
    "runtime-calibration.json",
    "claude-policy.json",
    "window-state.json",
    "display-windows.json",
    "migration.json",
    // Which chat used which simulator, and the headers of models looked at.
    "simulators.json",
    // The apps macOS lets Nekko Agent control.
    "system-permissions.json",
    "catalog",
    // Files older builds wrote.
    "audit.jsonl",
    "memory.json",
    "watches.json",
    "keystore.json",
    "agent-browser",
];

/// Folders older builds used, with names a person could well have given their
/// own: deleted inside a profile's folder, which is only ours, and left alone
/// when the data folder is not split into profiles.
pub const OLD_NAMES: &[&str] = &["skills", "commands", "subagents", "images"];

/// Cleared in place by [`wipe_files`] and [`wipe`]: the folder or file itself stays.
#[cfg(test)]
pub const EMPTIED: &[&str] = &["sessions", "memory", "logs", "settings.json", "desktop"];

/// What the desktop app's window keeps on disk of people's files, besides the
/// agent browser's folder: Library's pictures of them, and copies of shared ones.
const WINDOW_FOLDERS: &[&str] = &["library-thumbs", "shared-with-you"];

/// What a wipe leaves, and why. The dialog tells people about the ones that matter to them.
#[cfg(test)]
pub const KEPT: &[(&str, &str)] = &[
    ("profiles.json", "the ids of the profiles, no names; the engine needs it to find the folders"),
    ("profiles", "the profiles' folders, each cleared inside"),
    ("layout.json", "the data folder's version, so an older app does not misread it"),
    ("profiles-migration.json", "whether the move to profiles finished"),
    ("keystore-scope.json", "where this folder's entries are in the OS keystore; without it they could not be found"),
    ("nekkod.lock", "held by the running engine"),
    ("run", "used by the running engine"),
    ("cli-link.json", "how the CLI finds the running engine"),
    ("project-identity", "a random number that tells this computer's checkouts from another's"),
    ("model-feed.signed.json", "Nekko's public list of recommended models"),
    ("app-config", "what Undo needs to put other apps' settings back; the dialog says so"),
    ("runners", "CI runners, removed in Automations; the dialog says so"),
    ("bin", "an older build's programs"),
    ("runtime", "an older build's programs"),
    ("install-id", "an older build's name for the runners' id"),
    ("vms", "an older build's runners"),
    ("runners.json", "an older build's runners"),
    ("updates.json", "an older build's runner updates"),
];

/// Downloads: large and not personal, so deleted only when the user ticks
/// "Also delete downloaded models" (models, engine runtimes, voice models).
pub const DOWNLOADS: &[&str] = &["models", "engine", "voice", "voice-packs", "ocr"];

/// `wipeAllData({ models })`: everything this app keeps about the user, from
/// this computer. Running work stops first so nothing writes back what was
/// deleted (turns, compactions, image turns, the agent's processes, phone
/// remote access). Then: every chat with its command log, memory notes,
/// usage and reply logs, limit snapshots, sign-ins (`tokens.json` or the OS keystore), automation
/// tasks and workflows, remote access and paired phones, linked computers and
/// their keys, Nekko Cloud's token and keys (the session is ended too), the
/// keys in the OS keystore, logs, backups, the agent browser's files, and
/// the rest of [`WIPE_OWNED`]; with `models`, the [`DOWNLOADS`] too.
/// Settings go back to their defaults. What is also held in memory is
/// forgotten first, and the files are cleared a second time at the end, so
/// nothing that was still stopping leaves some of it behind. One thing that
/// can't be deleted doesn't keep the rest: it is named in the error.
async fn wipe(ctx: &Ctx, opts: &Value) -> Result<Value, String> {
    let models = opts.get("models").and_then(Value::as_bool) == Some(true);
    let machine = ctx.machine_dir.clone();
    // Stop what could write a chat back: turns, their admission, compactions,
    // image turns, and the processes the agent started.
    for id in crate::routes::running_chats(ctx) {
        let _ = crate::routes::stop_chat(ctx, &id).await;
        ctx.compactions.cancel(&id);
    }
    ctx.turns.processes.kill_all();
    // Phones lose the connection before their pairing goes.
    let _ = ctx.remote.route("remote:disable", &[]).await;
    if models {
        // The model and speech servers run from the files about to go.
        let _ = crate::runtimes::route(ctx, &ctx.runtimes, "runtime:stop", &[json!("nekko-engine"), json!(true)]).await;
    }
    // Keys in the OS keystore: linked computers', Nekko Cloud's and the
    // sign-ins (the settings' own go with the reset below).
    let mut failed: Vec<String> = Vec::new();
    for stores in ctx.profiles.each() {
        failed.extend(stores.computers.forget_all().await.err());
        failed.extend(stores.cloud.sign_out_and_forget().await.err());
    }
    ctx.messaging.forget();
    crate::simulators::forget();
    // Every profile's sign-ins, chats, files and settings.
    let sets = ctx.profiles.each();
    for stores in &sets {
        let (scope, at) = (stores.scope.clone(), machine.clone());
        failed.extend(
            tokio::task::spawn_blocking(move || crate::keys::tokens(&at, &scope).clear())
                .await
                .map_err(|e| e.to_string())
                .and_then(|r| r)
                .err(),
        );
        // Chats, each command log first (a failure there keeps that chat).
        let (store, logs) = (stores.sessions.clone(), stores.agent_logs.clone());
        let done = tokio::task::spawn_blocking(move || {
            let done = store.clear_with("all", |id| logs.delete_blocking(id));
            store.forget_reviews();
            done
        })
        .await
        .map_err(|e| e.to_string())
        .and_then(|r| r);
        failed.extend(done.err());
        stores.todos.forget();
        let scope = stores.scope.clone();
        let plugins = tokio::task::spawn_blocking(move || {
            nekko_plugins::Store::new(scope.dir())
                .list()
                .map(|l| l.into_iter().map(|p| p.id).collect::<Vec<_>>())
                .unwrap_or_default()
        })
        .await
        .unwrap_or_default();
        // What a plugin runs stops first, or it could write its data back.
        for id in &plugins {
            crate::plugin_tools::stop(id);
            stores.mcp.stop_plugin(id);
        }
        // Counted at the end, when what was still stopping has let go.
        let _ = clear_files(stores, &machine, models).await;
        for id in plugins {
            ctx.hub.publish(crate::plugins::CHANGED, json!({ "id": id }), false);
        }
        stores.changes.clear_memory();
    }
    nekko_net::clear();
    for stores in &sets {
        stores.accounts.clear(None);
    }
    // Each profile's settings, then the machine's file every profile shares
    // (`settings:reset` alone leaves it, so one profile's reset is not every one's).
    for stores in &sets {
        failed.extend(crate::settings::route(&stores.settings, "settings:reset", &[]).await.err());
    }
    failed.extend(crate::settings::reset_all(&crate::settings::machine(ctx)).await.err());
    for stores in &sets {
        failed.extend(clear_files(stores, &machine, models).await.err());
    }
    // Nekko's plugin safety list was kept with the plugins: fetch it again, for whatever is installed next.
    crate::plugin_catalog::refresh_soon(ctx.clone());
    let next = crate::settings::current(ctx).await;
    if failed.is_empty() {
        return Ok(next);
    }
    failed.dedup();
    Err(format!("the rest was deleted, but not this: {}", failed.join("; ")))
}

/// [`wipe_files`] off the async threads, while nothing can install or change a plugin.
async fn clear_files(
    stores: &crate::profiles::ProfileStores,
    machine: &crate::profiles::MachineDir,
    models: bool,
) -> Result<(), String> {
    let (scope, machine) = (stores.scope.clone(), machine.clone());
    tokio::task::spawn_blocking(move || {
        let _plugins = crate::plugins::LOCK.lock().unwrap_or_else(|e| e.into_inner());
        wipe_files(&scope, &machine, models)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The files a wipe removes from the profile and the machine level (see
/// [`wipe`]): everything in `memory/` (the folder itself stays) and whatever
/// chat files the store left in `sessions/` (command logs of deleted chats),
/// every log (the live ones emptied in place, as their writers hold them open;
/// rotated ones deleted), what the window keeps of people's files
/// ([`WINDOW_FOLDERS`]), [`WIPE_OWNED`] and, with `models`, the [`DOWNLOADS`],
/// each where profiles/manifest.rs puts it. Nothing else in the data folder is
/// touched. It goes on past what can't be deleted, and names it at the end.
pub fn wipe_files(
    scope: &crate::profiles::ProfileScope,
    machine: &crate::profiles::MachineDir,
    models: bool,
) -> Result<(), String> {
    let mut failed: Vec<String> = Vec::new();
    let mut remove = |path: &std::path::Path| {
        let gone = if path.is_dir() && !path.is_symlink() {
            std::fs::remove_dir_all(path)
        } else {
            std::fs::remove_file(path)
        };
        match gone {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => failed.push(format!("{} ({e})", path.display())),
            _ => {}
        }
    };
    let entries = |dir: &std::path::Path| -> Vec<std::path::PathBuf> {
        std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).collect()
    };
    let mem = scope.join("memory");
    let kept_folder = std::fs::create_dir_all(&mem);
    entries(&mem).iter().chain(&entries(&scope.join("sessions"))).for_each(|p| remove(p));
    remove(&machine.join("desktop").join("agent-browser"));
    // These folders stay: the running window writes into them.
    for folder in WINDOW_FOLDERS {
        entries(&machine.join("desktop").join(folder)).iter().for_each(|p| remove(p));
    }
    let downloads: &[&str] = if models { DOWNLOADS } else { &[] };
    // Without profiles the data folder can hold the person's own folders by these names.
    let old: &[&str] = if scope.id().is_some() { OLD_NAMES } else { &[] };
    for name in WIPE_OWNED.iter().chain(downloads).chain(old) {
        match machine.locate(scope, name) {
            Some(path) => remove(&path),
            None => debug_assert!(false, "{name} is not in profiles/manifest.rs"),
        }
    }
    failed.extend(kept_folder.err().map(|e| e.to_string()));
    failed.extend(crate::logs::clear_dir(&machine.join("logs")).err().map(|e| e.to_string()));
    if failed.is_empty() { Ok(()) } else { Err(failed.join("; ")) }
}

// ---- the PR-stack host ----

/// The stack logic's outside world in the daemon: chats from the store,
/// folders from the settings, git without a window, GitHub through `gh` or the
/// REST API, new chats from the router (`session:create`, which keeps the
/// host's defaults).
struct DaemonStacks<'a> {
    ctx: &'a Ctx,
    settings: Value,
    token: Option<String>,
}

impl<'a> DaemonStacks<'a> {
    async fn new(ctx: &'a Ctx) -> Self {
        let settings = crate::settings::current(ctx).await;
        let token = crate::workspace::github_token(&settings);
        DaemonStacks { ctx, settings, token }
    }
}

/// `execFileSync`'s error message for a failed git: Node's "Command failed: ..." plus stderr.
fn git_error(args: &[String], stderr: &str) -> String {
    let mut msg = format!("Command failed: git {}", args.join(" "));
    if !stderr.is_empty() {
        msg.push('\n');
        msg.push_str(stderr);
    }
    msg
}

impl StackHost for DaemonStacks<'_> {
    fn session(&self, id: &str) -> Option<Value> {
        self.ctx.sessions_of(id).get(id)
    }

    fn workspaces(&self) -> Vec<Value> {
        self.settings.get("workspaces").and_then(Value::as_array).cloned().unwrap_or_default()
    }

    fn git<'b>(&'b self, cwd: &'b str, args: &'b [String]) -> BoxFuture<'b, Result<String, String>> {
        Box::pin(async move {
            let refs: Vec<&str> = args.iter().map(String::as_str).collect();
            let out = nekko_workspace::proc::run("git", &refs, Duration::from_secs(30), Some(cwd), 1024 * 1024).await;
            if out.ok { Ok(out.stdout) } else { Err(git_error(args, &out.stderr)) }
        })
    }

    fn fetch<'b>(&'b self, cwd: &'b str, args: &'b [String]) -> BoxFuture<'b, bool> {
        Box::pin(async move {
            let refs: Vec<&str> = args.iter().map(String::as_str).collect();
            nekko_workspace::proc::run("git", &refs, Duration::from_secs(30), Some(cwd), 8 * 1024 * 1024).await.ok
        })
    }

    fn request<'b>(&'b self, path: &'b str, body: Option<&'b [Value]>) -> BoxFuture<'b, Result<Value, String>> {
        Box::pin(async move {
            crate::workspace::active(self.ctx).prs().stack_request(path, body, self.token.as_deref()).await
        })
    }

    fn refresh<'b>(&'b self, url: &'b str) -> BoxFuture<'b, Value> {
        Box::pin(async move { crate::workspace::active(self.ctx).prs().refresh_info(url, self.token.as_deref()).await })
    }

    fn create<'b>(&'b self, workspace_id: &'b str) -> BoxFuture<'b, Result<Value, String>> {
        // With the chat defaults (execution mode, Git isolation, saved mode), as `session:create` makes it.
        Box::pin(async move { crate::routes::create_session(self.ctx, Some(workspace_id), None, None).await })
    }

    fn save<'b>(&'b self, session: &'b mut Value) -> BoxFuture<'b, Result<(), String>> {
        Box::pin(async move {
            let store = self.ctx.sessions_of(session.get("id").and_then(Value::as_str).unwrap_or_default());
            let mut s = session.clone();
            let saved = tokio::task::spawn_blocking(move || store.save_whole(&mut s).map(|()| s))
                .await
                .map_err(|e| e.to_string())??;
            *session = saved;
            Ok(())
        })
    }
}

// ---- updates:check ----

/// What the update checks need from outside: the settings, a provider's
/// model list, and where changes are told.
/// [`DaemonSide`] is the real one; the golden replay scripts it.
pub trait UpdateHost: Send + Sync {
    fn settings<'a>(&'a self) -> BoxFuture<'a, Value>;
    /// `listModels(id)`: the model ids, or `None` when the call failed or the
    /// provider fell back to its shipped catalog (that is no news either).
    fn list_models<'a>(&'a self, provider_id: &'a str) -> BoxFuture<'a, Option<Vec<String>>>;
    fn emit(&self, channel: &str, payload: Value);
}

/// The scheduler's memory: last-seen model ids per provider. The first
/// observation seeds without an event.
#[derive(Default)]
pub struct UpdateChecks {
    model_sigs: Mutex<HashMap<String, String>>,
}

/// `updateChecks(settings)`: the effective `modelLists` toggle (on by default).
fn model_lists_on(settings: &Value) -> bool {
    match settings.get("updates").and_then(|u| u.get("modelLists")) {
        None | Some(Value::Null) => true,
        Some(v) => nekko_js::truthy(Some(v)),
    }
}

impl UpdateChecks {
    pub fn new() -> Arc<Self> {
        Arc::default()
    }

    /// `tick(manual)`: the model-list check, when its toggle leaves it on (or
    /// always, when manual).
    pub async fn tick(&self, host: &dyn UpdateHost, manual: bool) {
        let settings = host.settings().await;
        if manual || model_lists_on(&settings) {
            self.check_models(host, &settings).await;
        }
    }

    async fn check_models(&self, host: &dyn UpdateHost, settings: &Value) {
        let providers = settings.get("providers").and_then(Value::as_array).cloned().unwrap_or_default();
        for p in providers.iter().filter(|p| nekko_js::truthy(p.get("enabled"))) {
            let id = nekko_js::display(p.get("id").unwrap_or(&Value::Null));
            // An empty list reads as a failure: never snapshot it.
            let Some(mut ids) = host.list_models(&id).await.filter(|l| !l.is_empty()) else { continue };
            ids.sort();
            let sig = ids.join("\n");
            let prev = lock(&self.model_sigs).insert(id.clone(), sig.clone());
            if prev.is_some_and(|prev| prev != sig) {
                host.emit("models:updated", json!({ "providerId": p.get("id").cloned().unwrap_or(Value::Null) }));
            }
        }
    }

    /// `updates:check` and the scheduled tick, in the daemon.
    pub async fn run(&self, ctx: &Ctx, manual: bool) {
        self.tick(&DaemonSide { ctx }, manual).await;
    }

    /// The scheduler: the first check 8 s after start, then every six hours.
    pub fn start(self: &Arc<Self>, ctx: Ctx) {
        let me = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(START_DELAY).await;
            let mut every = tokio::time::interval(INTERVAL);
            loop {
                every.tick().await;
                me.run(&ctx, false).await;
            }
        });
    }
}

/// The daemon's own: its settings, its providers, and the UI's events (and the
/// host's listeners, for the phone).
struct DaemonSide<'a> {
    ctx: &'a Ctx,
}

impl UpdateHost for DaemonSide<'_> {
    fn settings<'a>(&'a self) -> BoxFuture<'a, Value> {
        Box::pin(crate::settings::current(self.ctx))
    }

    fn list_models<'a>(&'a self, provider_id: &'a str) -> BoxFuture<'a, Option<Vec<String>>> {
        Box::pin(async move {
            let models = crate::providers::listed_models_fresh(self.ctx, provider_id).await.ok()?;
            if models.iter().any(|m| m.fallback) {
                return None;
            }
            Some(models.into_iter().map(|m| m.id).collect())
        })
    }

    fn emit(&self, channel: &str, payload: Value) {
        self.ctx.hub.publish(channel, payload, false);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profiles::{MachineDir, ProfileScope};
    use std::path::Path;

    fn golden() -> Value {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/small-services.json");
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    #[test]
    fn watch_views_match_the_ts_host() {
        let dir = std::env::temp_dir().join(format!("nekkod-watch-views-{}", std::process::id()));
        for case in golden()["watchViews"].as_array().unwrap() {
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            if let Some(file) = case["file"].as_str() {
                std::fs::write(dir.join("agent-watches.json"), file).unwrap();
            }
            let views = crate::watches::views_of(&dir.join("agent-watches.json"), case["sessionId"].as_str().unwrap());
            assert_eq!(nekko_js::stringify(&views), nekko_js::stringify(&case["views"]), "{}", case["name"]);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Every file under `dir` as the golden's tree records it.
    fn tree(dir: &Path) -> Value {
        fn walk(root: &Path, d: &Path, out: &mut Vec<(String, String)>) {
            let mut names: Vec<_> = std::fs::read_dir(d).unwrap().flatten().map(|e| e.path()).collect();
            names.sort();
            for p in names {
                let rel = p.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
                if p.is_dir() {
                    out.push((format!("{rel}/"), String::new()));
                    walk(root, &p, out);
                } else {
                    let text =
                        if rel == "settings.json" { "<settings>".into() } else { std::fs::read_to_string(&p).unwrap() };
                    out.push((rel, text));
                }
            }
        }
        let mut out = Vec::new();
        walk(dir, dir, &mut out);
        // `readdirSync(...).sort()` in the TS is code-unit order per folder.
        Value::Object(out.into_iter().map(|(k, v)| (k, json!(v))).collect())
    }

    #[test]
    fn wipe_removes_orphaned_review_originals() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(tmp.path().join("changes")).unwrap();
        std::fs::write(tmp.path().join("changes/orphan.json"), "private original").unwrap();
        wipe_files(&ProfileScope::flat(tmp.path()), &MachineDir::new(tmp.path()), false).unwrap();
        assert!(!tmp.path().join("changes").exists());
    }

    /// Runs that wait for a yes hold an event and what earlier steps returned (#6133).
    #[test]
    fn a_wipe_removes_the_runs_that_wait_for_a_yes() {
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("workflow-paused.json");
        std::fs::write(&file, "{\"r1\":{\"event\":\"private\"}}").unwrap();
        wipe_files(&ProfileScope::flat(tmp.path()), &MachineDir::new(tmp.path()), false).unwrap();
        assert!(!file.exists());
    }

    /// One thing that can't be deleted is named, and doesn't keep the rest.
    #[cfg(unix)]
    #[test]
    fn a_wipe_goes_on_past_what_it_cannot_delete() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let write = |p: &str| {
            std::fs::create_dir_all(tmp.path().join(p).parent().unwrap()).unwrap();
            std::fs::write(tmp.path().join(p), "private").unwrap();
        };
        for p in ["audit/s_a.jsonl", "todos.json", "voice-library/v1/voice.json", "logs/app.log.1"] {
            write(p);
        }
        let mode = |m| std::fs::set_permissions(tmp.path().join("audit"), std::fs::Permissions::from_mode(m)).unwrap();
        mode(0o555);
        let said = wipe_files(&ProfileScope::flat(tmp.path()), &MachineDir::new(tmp.path()), false);
        mode(0o755);
        // Running as root, nothing is refused.
        if let Err(e) = &said {
            assert!(e.contains("audit") && !e.contains("todos"), "{e}");
        }
        assert!(!tmp.path().join("todos.json").exists());
        assert!(!tmp.path().join("voice-library").exists());
        assert!(!tmp.path().join("logs/app.log.1").exists());
    }

    /// Without profiles, a folder named like one an older build used can be the person's own.
    #[test]
    fn a_wipe_leaves_a_folder_that_may_be_the_persons_own() {
        let tmp = tempfile::tempdir().unwrap();
        let machine = MachineDir::new(tmp.path());
        let scope = ProfileScope::of(&machine, "p_work", false);
        for dir in [tmp.path(), scope.dir()] {
            std::fs::create_dir_all(dir.join("images")).unwrap();
        }
        wipe_files(&ProfileScope::flat(tmp.path()), &machine, false).unwrap();
        wipe_files(&scope, &machine, false).unwrap();
        assert!(tmp.path().join("images").exists() && !scope.dir().join("images").exists());
    }

    #[test]
    fn wipes_leave_what_the_ts_wipe_leaves() {
        for (i, case) in golden()["wipes"].as_array().unwrap().iter().enumerate() {
            let dir = std::env::temp_dir().join(format!("nekkod-wipe-{}-{i}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            for (p, text) in case["files"].as_object().unwrap() {
                let file = dir.join(p);
                std::fs::create_dir_all(file.parent().unwrap()).unwrap();
                std::fs::write(file, text.as_str().unwrap()).unwrap();
            }
            // The order `wipe` runs: chats (and their logs), the files, settings.
            let store = nekko_store::SessionStore::new(&dir);
            store
                .clear_with("all", |id| {
                    let _ = std::fs::remove_file(dir.join("sessions").join(format!("{id}.commands.log")));
                    Ok(())
                })
                .unwrap();
            std::fs::create_dir_all(dir.join("sessions")).unwrap();
            wipe_files(&ProfileScope::flat(&dir), &MachineDir::new(&dir), case["models"].as_bool() == Some(true))
                .unwrap();
            let next = nekko_settings::SettingsStore::new(&dir).reset().unwrap();
            assert_eq!(next, Value::Object(nekko_settings::defaults()));
            assert_eq!(tree(&dir), case["after"], "{}", case["name"]);
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    /// The update-check scripts: what each step lists and emits.
    struct Script {
        step: Mutex<Value>,
        listed: Mutex<Vec<String>>,
        emitted: Mutex<Vec<Value>>,
    }

    fn base_providers() -> Value {
        json!([
            { "id": "cg", "kind": "chatgpt", "label": "ChatGPT", "baseUrl": "https://chatgpt.com/backend-api", "enabled": true },
            { "id": "off", "kind": "openai", "label": "Off", "baseUrl": "https://api.openai.com/v1", "enabled": false },
            { "id": "lm", "kind": "lmstudio", "label": "LM", "baseUrl": "http://127.0.0.1:1234/v1", "enabled": true },
        ])
    }

    impl UpdateHost for Script {
        fn settings<'a>(&'a self) -> BoxFuture<'a, Value> {
            Box::pin(async move {
                let step = lock(&self.step).clone();
                let mut s = json!({ "providers": base_providers() });
                for (k, v) in step.get("settings").and_then(Value::as_object).cloned().unwrap_or_default() {
                    s[k] = v;
                }
                s
            })
        }
        fn list_models<'a>(&'a self, id: &'a str) -> BoxFuture<'a, Option<Vec<String>>> {
            Box::pin(async move {
                lock(&self.listed).push(id.into());
                match lock(&self.step).get("models").and_then(|m| m.get(id)) {
                    Some(Value::Null) => None,
                    Some(Value::Array(ids)) => Some(ids.iter().map(nekko_js::display).collect()),
                    _ => Some(Vec::new()),
                }
            })
        }
        fn emit(&self, channel: &str, payload: Value) {
            // The TS names the events by their IpcEvents key.
            let name = match channel {
                "models:updated" => "modelsUpdated",
                other => other,
            };
            lock(&self.emitted).push(json!({ "channel": name, "payload": payload }));
        }
    }

    #[tokio::test]
    async fn update_checks_match_the_ts_service() {
        for script in golden()["updateChecks"].as_array().unwrap() {
            let checks = UpdateChecks::new();
            let host = Script { step: Mutex::new(Value::Null), listed: Mutex::default(), emitted: Mutex::default() };
            for want in script["steps"].as_array().unwrap() {
                *lock(&host.step) = want.clone();
                lock(&host.listed).clear();
                lock(&host.emitted).clear();
                checks.tick(&host, want["run"] == "now").await;
                let mut got = want.as_object().unwrap().clone();
                got.insert("listed".into(), json!(lock(&host.listed).clone()));
                got.insert("emitted".into(), json!(lock(&host.emitted).clone()));
                assert_eq!(
                    nekko_js::stringify(&Value::Object(got)),
                    nekko_js::stringify(want),
                    "{} / {}",
                    script["name"],
                    want
                );
            }
        }
    }

    #[test]
    fn computer_name_defaults_to_hostname_and_accepts_a_bounded_override() {
        assert_eq!(computer_name(&json!({}), "Studio Mac"), "Studio Mac");
        assert_eq!(computer_name(&json!({"machineName": "  "}), "Studio Mac"), "Studio Mac");
        assert_eq!(computer_name(&json!({"machineName": "  My studio  "}), "host"), "My studio");
        assert_eq!(computer_name(&json!({"machineName": "x".repeat(80)}), "host").len(), 40);
    }

    #[test]
    fn app_info_names_the_edition_and_platform() {
        let desktop = app_info(&AppFacts { version: Some("1.2.3".into()), edition: Some("desktop".into()) });
        assert_eq!(
            desktop,
            json!({
                "version": "1.2.3",
                "platform": crate::admission::platform(),
                "edition": "desktop",
                "hostname": desktop["hostname"],
                "capabilities": { "imageGeneration": true },
            })
        );
        assert_eq!(app_info(&AppFacts::default())["edition"], "web");
        assert_eq!(app_info(&AppFacts { version: None, edition: Some("cli".into()) })["edition"], "web");
    }

    #[test]
    fn a_source_build_reports_the_newest_release_its_checkout_contains() {
        let tags = "v0.8.2\nv0.10.1017\nv0.10\nv0.10.1024\nv0.10.1024-rc.1\nnightly-2026-12-06\nv0.10.1011-dev.15\nevidence/4250\nv0.9";
        assert_eq!(newest_release(tags).as_deref(), Some("0.10.1024"));
        assert_eq!(
            newest_release("v0.10\nv0.9.4").as_deref(),
            Some("0.10.1000"),
            "a short tag is its line's first release"
        );
        assert_eq!(newest_release("v0.9").as_deref(), Some("0.9.0"));
        assert_eq!(newest_release("nightly\nv1\nv1.2.3.4\n"), None, "no release tags");
        // This test binary sits in the checkout's target folder: a source build.
        assert_eq!(build_kind(), "source");
        // The desktop app passes the version it resolved itself; it is kept.
        assert_eq!(app_info(&AppFacts { version: Some("0.9.3".into()), edition: None })["version"], "0.9.3");
    }
}
