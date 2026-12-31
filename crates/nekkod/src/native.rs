//! The channels Electron main used to answer, now the daemon's (PF14), so
//! main is a window shell: native dialogs (`dialog:openFiles`,
//! `dialog:pickFolder`, `dialog:saveFile`, `dialog:message`), the OS shell
//! (`shell:openPath`, `shell:reveal`), the microphone permission
//! (`voice:permission`) and the updater (`update:check`, `update:download`,
//! `update:install`, with `update:event` to the UI), over `nekko-native`.
//!
//! Served only for the desktop app (`config.native`). Dialogs are owned by
//! the app's window: main reports its native handle through the bridge
//! (`{ tool: 'nativeWindow' }`) and the daemon parents the dialog to it.
//! On macOS (AppKit panels belong to their own process) and when the config
//! says `dialogs: "bridge"`, main draws them instead (`{ tool: 'dialog' }`).
//! Installing an update ends with main quitting the app (`{ tool:
//! 'quitForUpdate' }`), the one step only main can take.

use crate::config::NativeConfig;
use crate::routes::Ctx;
use nekko_native::dialogs::{self, FileOptions, MessageOptions, Parent};
use nekko_native::update::{self, Feed, Installed, Platform};
use nekko_native::{mic, semver, shell};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

pub const CHANNELS: &[&str] = &[
    "dialog:openFiles",
    "dialog:pickFolder",
    "dialog:saveFile",
    "dialog:message",
    "shell:openPath",
    "shell:reveal",
    "voice:permission",
    "update:check",
    "update:download",
    "update:install",
    "update:state",
];

/// Where the release notes are (`RELEASE_NOTES_URL`).
const NOTES_URL: &str = "https://github.com/nekko-labs/nekko-agent/releases/latest";
/// Wait before the first automatic check, as main waited.
const AUTO_CHECK_DELAY: std::time::Duration = std::time::Duration::from_secs(4);
/// Between automatic checks while the app stays open.
const AUTO_CHECK_EVERY: std::time::Duration = std::time::Duration::from_secs(6 * 60 * 60);
/// The release's "What's new" highlights, beside its feed file.
const HIGHLIGHTS_FILE: &str = "whats-new.json";
/// The largest one that is read; the real file is about 15 KB.
const HIGHLIGHTS_MAX: usize = 512 * 1024;

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// What was found and downloaded, between the three update calls.
#[derive(Default)]
struct Found {
    file: Option<update::Resolved>,
    downloaded: Option<PathBuf>,
}

pub struct Native {
    cfg: NativeConfig,
    platform: Platform,
    version: String,
    /// The `UpdateInfo` the UI sees (`update:event`'s payload).
    state: Mutex<Value>,
    found: Mutex<Found>,
    /// One check or download at a time, as electron-updater's promises were.
    busy: tokio::sync::Mutex<()>,
    remote_install_started: std::sync::atomic::AtomicBool,
    client: reqwest::Client,
}

impl Native {
    pub fn new(cfg: NativeConfig, version: Option<String>) -> Arc<Self> {
        let version = version.unwrap_or_else(|| "0.0.0".into());
        let state = json!({ "state": "idle", "currentVersion": version, "notesUrl": NOTES_URL, "edition": "desktop" });
        Arc::new(Self {
            cfg,
            platform: Platform::current(),
            version,
            state: Mutex::new(state),
            found: Mutex::default(),
            busy: tokio::sync::Mutex::new(()),
            remote_install_started: std::sync::atomic::AtomicBool::new(false),
            client: reqwest::Client::builder()
                .user_agent("nekko-agent-updater")
                .connect_timeout(std::time::Duration::from_secs(20))
                .build()
                .unwrap_or_default(),
        })
    }

    /// Dialogs drawn by main (macOS, or a test asking for no real window).
    fn dialogs_by_bridge(&self) -> bool {
        !dialogs::supported() || self.cfg.dialogs.as_deref() == Some("bridge")
    }

    // ---- update state ----

    /// `set(patch)` in update.ts: merge, then tell every window.
    fn set(&self, ctx: &Ctx, patch: Value) -> Value {
        let next = {
            let mut s = lock(&self.state);
            if let (Some(obj), Some(p)) = (s.as_object_mut(), patch.as_object()) {
                for (k, v) in p {
                    if v.is_null() {
                        obj.remove(k);
                    } else {
                        obj.insert(k.clone(), v.clone());
                    }
                }
            }
            s.clone()
        };
        ctx.hub.publish("update:event", next.clone(), false);
        next
    }

    fn current(&self) -> Value {
        lock(&self.state).clone()
    }

    fn feed(&self) -> Result<(Feed, String, Vec<String>), String> {
        if let Some(url) = &self.cfg.update_feed_url {
            return Ok((Feed::Generic { url: url.clone() }, "nekko-agent-desktop-updater".into(), Vec::new()));
        }
        let res = self.cfg.resources_path.as_deref().ok_or("No app-update.yml: the app is not packaged.")?;
        let path = std::path::Path::new(res).join("app-update.yml");
        let text = std::fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        let cfg = update::read_app_update_config(&text)?;
        Ok((cfg.feed, cfg.cache_dir_name, cfg.publisher_names))
    }

    fn installed(&self) -> Installed {
        Installed {
            exe_path: self.cfg.exe_path.clone(),
            resources_path: self.cfg.resources_path.clone(),
            app_image: self.cfg.app_image.clone(),
            app_pid: self.cfg.app_pid,
        }
    }

    fn cache_dir(&self, name: &str) -> PathBuf {
        if let Some(d) = &self.cfg.update_cache_dir {
            return PathBuf::from(d);
        }
        // electron-updater's getAppCacheDir()/<updaterCacheDirName>.
        let home = nekko_js::home_dir();
        let base = if cfg!(windows) {
            std::env::var_os("LOCALAPPDATA")
                .map(PathBuf::from)
                .or_else(|| home.map(|h| h.join("AppData").join("Local")))
        } else if cfg!(target_os = "macos") {
            home.map(|h| h.join("Library").join("Caches"))
        } else {
            std::env::var_os("XDG_CACHE_HOME").map(PathBuf::from).or_else(|| home.map(|h| h.join(".cache")))
        };
        base.unwrap_or_else(std::env::temp_dir).join(name)
    }

    async fn fetch_text(&self, url: &url::Url, accept: &str) -> Result<String, String> {
        let res = nekko_net::send("updates", self.client.get(url.clone()).header("Accept", accept))
            .await
            .map_err(|e| e.to_string())?;
        let status = res.status();
        let body = res.text().await.map_err(|e| e.to_string())?;
        if !status.is_success() {
            return Err(format!("HttpError: {} \"{url}\"", status.as_u16()));
        }
        Ok(body)
    }

    /// The body's exact bytes, for checking a signature over them.
    async fn fetch_bytes(&self, url: &url::Url, accept: &str) -> Result<Vec<u8>, String> {
        let res = nekko_net::send("updates", self.client.get(url.clone()).header("Accept", accept))
            .await
            .map_err(|e| e.to_string())?;
        let status = res.status();
        let body = res.bytes().await.map_err(|e| e.to_string())?;
        if !status.is_success() {
            return Err(format!("HttpError: {} \"{url}\"", status.as_u16()));
        }
        Ok(body.to_vec())
    }

    /// Find the latest release's feed and the file this machine would download,
    /// and the feed file's URL (the release's other files sit beside it).
    /// The nightly channel's tag: the highest published version tag in the
    /// releases list, prerelease or not. `None` when the list cannot be read
    /// (the unauthenticated API allows 60 calls an hour per address), and the
    /// check falls back to the stable release.
    async fn nightly_tag(&self, owner: &str, repo: &str, host: &str) -> Option<String> {
        let api = update::github_api_base(host);
        let url = url::Url::parse(&format!("{api}/repos/{owner}/{repo}/releases?per_page=30")).ok()?;
        match self.fetch_text(&url, "application/vnd.github+json").await {
            Ok(body) => update::pick_release_tag(&serde_json::from_str::<Value>(&body).ok()?),
            Err(e) => {
                eprintln!("nekkod: nightly releases not readable ({e}); checking the stable release instead");
                None
            }
        }
    }

    /// The newest non-prerelease app release from the releases list, for when
    /// `/releases/latest` points at something else.
    async fn stable_tag(&self, owner: &str, repo: &str, host: &str) -> Option<String> {
        let api = update::github_api_base(host);
        let url = url::Url::parse(&format!("{api}/repos/{owner}/{repo}/releases?per_page=30")).ok()?;
        let body = self.fetch_text(&url, "application/vnd.github+json").await.ok()?;
        update::pick_stable_tag(&serde_json::from_str::<Value>(&body).ok()?)
    }

    async fn latest(&self, ctx: &Ctx) -> Result<(update::UpdateInfo, update::Resolved, url::Url), String> {
        let (feed, _, _) = self.feed()?;
        let arch = update::current_arch();
        let channel = update::channel_file(self.platform, arch);
        let release_channel = {
            let s = crate::settings::current(ctx).await;
            update::Channel::from_setting(s.pointer("/updates/channel").and_then(Value::as_str))
        };
        let (tag, feed_url) = match &feed {
            Feed::GitHub { owner, repo, host } => {
                let nightly = match release_channel {
                    update::Channel::Nightly => self.nightly_tag(owner, repo, host).await,
                    update::Channel::Stable => None,
                };
                let tag = match nightly {
                    Some(tag) => tag,
                    None => {
                        // GitHub answers /releases/latest with the tag as JSON (no API rate limit).
                        let latest = url::Url::parse(&format!("{host}/{owner}/{repo}/releases/latest"))
                            .map_err(|e| e.to_string())?;
                        let body = self.fetch_text(&latest, "application/json").await.map_err(|e| {
                            format!("Unable to find latest version on GitHub ({latest}), please ensure a production release exists: {e}")
                        })?;
                        let latest_tag = serde_json::from_str::<Value>(&body)
                            .ok()
                            .and_then(|v| v.get("tag_name").and_then(Value::as_str).map(str::to_string))
                            .ok_or("No published versions on GitHub")?;
                        if update::is_version_tag(&latest_tag) {
                            latest_tag
                        } else {
                            // A helper package took GitHub's latest mark: find the newest app release instead.
                            self.stable_tag(owner, repo, host).await.ok_or_else(|| {
                                format!("GitHub's latest release ({latest_tag}) is not an app release, and the release list could not be read")
                            })?
                        }
                    }
                };
                let url = url::Url::parse(&format!("{host}/{owner}/{repo}/releases/download/{tag}/{channel}"))
                    .map_err(|e| e.to_string())?;
                (tag, url)
            }
            Feed::Generic { url } => {
                let base = url::Url::parse(&if url.ends_with('/') { url.clone() } else { format!("{url}/") })
                    .map_err(|e| e.to_string())?;
                (String::new(), base.join(&channel).map_err(|e| e.to_string())?)
            }
        };
        let bytes = self.fetch_bytes(&feed_url, "*/*").await.map_err(|e| {
            if e.contains(" 404 ") {
                format!("Cannot find {channel} in the latest release artifacts ({feed_url}): {e}")
            } else {
                e
            }
        })?;
        // The feed's exact bytes are checked against the release key before
        // anything in them is read. With the placeholder key there is no
        // signature to fetch, as before (docs/signing.md).
        let key = nekko_native::release_key::RELEASE_SIGNING_KEY;
        if !nekko_native::release_key::is_placeholder(&key) {
            let sig = self.fetch_bytes(&update::signature_url(&feed_url), "*/*").await.ok();
            update::verify_feed(&key, &channel, &bytes, sig.as_deref())?;
        }
        let text = String::from_utf8_lossy(&bytes);
        let info = update::parse_update_info(text.trim_start_matches('\u{feff}'), &channel)?;
        let files = update::resolve_files(&feed, &tag, &info)?;
        let file = update::pick_download(&files, self.platform, arch, update::linux_package(&self.installed()))?;
        Ok((info, file, feed_url))
    }

    /// `checkForUpdates()`. A `quiet` check is one nobody asked for: it leaves
    /// a finished download alone, and says nothing about looking or failing, so
    /// being offline at launch is not an error in the title bar.
    pub async fn check(&self, ctx: &Ctx, quiet: bool) -> Value {
        if !self.cfg.is_packaged && self.cfg.update_feed_url.is_none() {
            return self.set(ctx, json!({ "state": "none", "message": "Updates are available in the installed app." }));
        }
        let Ok(_busy) = self.busy.try_lock() else { return self.current() };
        if quiet && self.current()["state"] == "downloaded" {
            return self.current();
        }
        if !quiet {
            self.set(ctx, json!({ "state": "checking", "version": null, "percent": null, "message": null }));
        }
        let result = async {
            let current = semver::parse(&self.version)
                .ok_or_else(|| format!("App version is not a valid semver version: \"{}\"", self.version))?;
            let (info, file, feed_url) = self.latest(ctx).await?;
            self.fetch_claude_policy(ctx, &feed_url).await;
            self.fetch_model_feed(ctx, &feed_url).await;
            let available = semver::is_update_available(&current, &info.version)?;
            let highlights = if available { self.fetch_highlights(&feed_url, &info.version).await } else { None };
            Ok::<_, String>((info, file, available, highlights))
        }
        .await;
        match result {
            Ok((info, file, true, highlights)) => {
                let mut found = lock(&self.found);
                if found.file.as_ref().map(|f| &f.url) != Some(&file.url) {
                    found.downloaded = None;
                }
                found.file = Some(file);
                drop(found);
                self.set(
                    ctx,
                    json!({
                        "state": "available", "version": info.version, "percent": null, "message": null,
                        "releaseDate": info.release_date, "highlights": highlights,
                    }),
                )
            }
            Ok((_, _, false, _)) => self.set(
                ctx,
                json!({ "state": "none", "version": null, "percent": null, "message": null, "releaseDate": null, "highlights": null }),
            ),
            Err(e) if quiet => {
                eprintln!("nekkod: automatic update check failed: {e}");
                self.current()
            }
            Err(e) => self.set(ctx, json!({ "state": "error", "message": e })),
        }
    }

    /// What the releases this app has missed brought, from the highlights file
    /// beside the release's feed file, for the update prompt. Checked against
    /// the release key like the feed itself. Best effort: without it the
    /// update is offered with no highlights.
    async fn fetch_highlights(&self, feed_url: &url::Url, offered: &str) -> Option<Value> {
        let url = feed_url.join(HIGHLIGHTS_FILE).ok()?;
        let bytes = self.fetch_bytes(&url, "application/json").await.ok()?;
        if bytes.len() > HIGHLIGHTS_MAX {
            eprintln!("nekkod: highlights from {url} not used: too large");
            return None;
        }
        let key = nekko_native::release_key::RELEASE_SIGNING_KEY;
        if !nekko_native::release_key::is_placeholder(&key) {
            let sig = self.fetch_bytes(&update::signature_url(&url), "*/*").await.ok();
            if let Err(e) = update::verify_feed(&key, HIGHLIGHTS_FILE, &bytes, sig.as_deref()) {
                eprintln!("nekkod: highlights not used: {e}");
                return None;
            }
        }
        update::missed_highlights(&serde_json::from_slice(&bytes).ok()?, &self.version, offered)
    }

    /// The release's signed `claude-policy.json`, beside its feed file, when it
    /// has one: nekkod verifies it with the release key and applies it
    /// (claude_policy.rs). Best effort: a release without one, or one that does
    /// not verify, leaves the policy as it is.
    async fn fetch_claude_policy(&self, ctx: &Ctx, feed_url: &url::Url) {
        let Ok(url) = feed_url.join(crate::claude_policy::FEED_FILE) else { return };
        let Ok(text) = self.fetch_text(&url, "application/json").await else { return };
        match serde_json::from_str::<Value>(&text) {
            Ok(doc) => {
                if let Err(e) = ctx.claude_policy.apply_signed(&doc) {
                    eprintln!("nekkod: claude policy from {url} not applied: {e}");
                }
            }
            Err(e) => eprintln!("nekkod: claude policy from {url} is not JSON: {e}"),
        }
    }

    /// The release's signed `model-feed.json`, beside its feed file, when it
    /// has one: nekkod verifies it with the release key and recommends from it
    /// (model_feed.rs). Best effort: a release without one, or one that does
    /// not verify or is not newer, leaves the list as it is.
    async fn fetch_model_feed(&self, ctx: &Ctx, feed_url: &url::Url) {
        let Ok(url) = feed_url.join(crate::model_feed::FEED_FILE) else { return };
        let Ok(text) = self.fetch_text(&url, "application/json").await else { return };
        match serde_json::from_str::<Value>(&text) {
            Ok(doc) => {
                if let Err(e) = ctx.model_feed.apply_signed(&doc) {
                    eprintln!("nekkod: model list from {url} not used: {e}");
                }
            }
            Err(e) => eprintln!("nekkod: model list from {url} is not JSON: {e}"),
        }
    }

    /// `downloadUpdate()`: only once an update is available.
    pub async fn download(&self, ctx: &Ctx) -> Value {
        if self.current()["state"] != "available" {
            return self.current();
        }
        let Some(file) = lock(&self.found).file.clone() else { return self.current() };
        let Ok(_busy) = self.busy.try_lock() else { return self.current() };
        let version = self.current()["version"].clone();
        self.set(ctx, json!({ "state": "downloading", "percent": 0 }));
        let cache_name = self.feed().map(|f| f.1).unwrap_or_else(|_| "nekko-agent-desktop-updater".into());
        let ext = update::download_ext(self.platform, update::linux_package(&self.installed()));
        let dest = self.cache_dir(&cache_name).join("pending").join(update::cache_file_name(&file, ext));
        let progress = |pct: u8| {
            // Every whole percent, as electron-updater's `download-progress`.
            self.set(ctx, json!({ "state": "downloading", "percent": pct }));
        };
        match update::download(&self.client, &file, &dest, progress).await {
            Ok(()) => {
                lock(&self.found).downloaded = Some(dest);
                self.set(ctx, json!({ "state": "downloaded", "version": version, "percent": 100, "message": null }))
            }
            Err(e) => self.set(ctx, json!({ "state": "error", "message": e })),
        }
    }

    /// Host support only. Permission is checked separately by the phone gate.
    pub(crate) fn remote_update_problem(&self) -> Option<&'static str> {
        if !self.cfg.is_packaged && self.cfg.update_feed_url.is_none() {
            Some("app-not-packaged")
        } else if self.feed().is_err() {
            Some("update-feed-unavailable")
        } else {
            None
        }
    }

    pub(crate) fn remote_install_pending(&self) -> bool {
        self.remote_install_started.load(std::sync::atomic::Ordering::SeqCst)
    }

    pub(crate) fn remote_install_problem(&self) -> Option<&'static str> {
        if self.remote_install_pending() {
            return Some("install-already-requested");
        }
        if lock(&self.found).file.as_ref().is_some_and(|f| f.info.is_admin_rights_required) {
            return Some("interactive-admin-install");
        }
        let installed = self.installed();
        if !self.cfg.is_packaged || installed.app_pid.is_none_or(|p| p == 0) || installed.exe_path.is_empty() {
            return Some("packaged-install-required");
        }
        let linux = update::linux_package(&installed);
        // A package-manager update may need interactive authentication. Never
        // quit a remotely managed app in anticipation of that prompt.
        if self.platform == Platform::Linux && linux == update::LinuxPackage::Deb {
            return Some("interactive-package-install");
        }
        update::install_plan(self.platform, linux, &installed, std::path::Path::new("update"), false)
            .err()
            .map(|_| "install-layout-unsupported")
    }

    pub(crate) async fn remote_install(&self, ctx: &Ctx) -> Result<Value, String> {
        let _busy = self.busy.try_lock().map_err(|_| "service-busy: updater operation in progress")?;
        if let Some(reason) = self.remote_install_problem() {
            return Err(format!("service-unsupported: {reason}"));
        }
        if self.current().get("state").and_then(Value::as_str) != Some("downloaded") {
            return Err("service-not-ready: download an update first".into());
        }
        if self.remote_install_started.swap(true, std::sync::atomic::Ordering::SeqCst) {
            return Err("service-busy: install already requested; inspect the host before retrying".into());
        }
        // Reserve Electron's lock before any installer can launch, so a
        // concurrently accepted restart cannot race this handoff.
        crate::service_management::prepare_install(ctx).await?;
        // A failed handoff may already have spawned the installer. Do not
        // launch it twice; local inspection or a new host process is required.
        self.install(ctx).await
    }

    /// `quitAndInstall()`: start the installer (detached, outliving the app),
    /// then have main quit. Errors when nothing is downloaded.
    pub async fn install(&self, ctx: &Ctx) -> Result<Value, String> {
        let (file, downloaded) = {
            let f = lock(&self.found);
            (f.file.clone(), f.downloaded.clone())
        };
        let (Some(file), Some(downloaded)) = (file, downloaded) else {
            let e = "No update filepath provided, can't quit and install".to_string();
            self.set(ctx, json!({ "state": "error", "message": e }));
            return Err(e);
        };
        let installed = self.installed();
        let publishers = self.feed().map(|f| f.2).unwrap_or_default();
        let linux = update::linux_package(&installed);
        let plan =
            update::install_plan(self.platform, linux, &installed, &downloaded, file.info.is_admin_rights_required)?;
        let path = downloaded.clone();
        let running = std::path::PathBuf::from(&installed.exe_path);
        tokio::task::spawn_blocking(move || {
            update::verify_publisher(&path, &publishers)?;
            update::verify_same_signer(&path, &running)
        })
        .await
        .map_err(|e| e.to_string())??;
        let work = downloaded.parent().map(std::path::Path::to_path_buf).unwrap_or_else(std::env::temp_dir);
        update::launch(&plan, &work)?;
        // Main quits through its own path (stopping the engine cleanly); the
        // installer waits for the app's files to be free, as NSIS's does.
        let _ = crate::native::bridge(ctx, json!({ "tool": "quitForUpdate" })).await;
        Ok(json!({ "installing": true, "plan": plan }))
    }

    /// The automatic checks, when the user turned on app update checks: 4 s
    /// after start, as main used to, then every few hours, for the people who
    /// leave the app open for days.
    pub fn start(self: &Arc<Self>, ctx: Ctx) {
        let me = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(AUTO_CHECK_DELAY).await;
            loop {
                let s = crate::settings::current(&ctx).await;
                let app = s
                    .pointer("/updates/app")
                    .and_then(Value::as_bool)
                    .or_else(|| s.get("autoUpdate").and_then(Value::as_bool));
                if app == Some(true) {
                    me.check(&ctx, true).await;
                }
                tokio::time::sleep(AUTO_CHECK_EVERY).await;
            }
        });
    }

    // ---- dialogs ----

    /// The app window to own a dialog, from main.
    async fn parent(&self, ctx: &Ctx) -> Option<Parent> {
        let v = bridge(ctx, json!({ "tool": "nativeWindow" })).await.ok()?;
        let handle = v.get("handle").and_then(Value::as_str)?;
        handle.parse::<u64>().ok().filter(|h| *h != 0).map(Parent)
    }

    async fn via_bridge(&self, ctx: &Ctx, kind: &str, options: &Value) -> Result<Value, String> {
        let v = bridge(ctx, json!({ "tool": "dialog", "kind": kind, "options": options })).await?;
        Ok(v.get("result").cloned().unwrap_or(Value::Null))
    }

    pub async fn open_files(&self, ctx: &Ctx, options: &Value) -> Result<Value, String> {
        let mut o = options.clone();
        if !o.is_object() {
            o = json!({ "multiple": true });
        }
        if self.dialogs_by_bridge() {
            return self.via_bridge(ctx, "openFiles", &o).await;
        }
        let parent = self.parent(ctx).await;
        Ok(json!(dialogs::open_files(parent, FileOptions::from_value(&o)).await?))
    }

    pub async fn pick_folder(&self, ctx: &Ctx, options: &Value) -> Result<Option<String>, String> {
        if self.dialogs_by_bridge() {
            let v = self.via_bridge(ctx, "pickFolder", options).await?;
            return Ok(v.as_str().filter(|p| !p.is_empty()).map(str::to_string));
        }
        let parent = self.parent(ctx).await;
        dialogs::pick_folder(parent, FileOptions::from_value(options)).await
    }

    async fn save_file(&self, ctx: &Ctx, options: &Value) -> Result<Value, String> {
        if self.dialogs_by_bridge() {
            return self.via_bridge(ctx, "saveFile", options).await;
        }
        let parent = self.parent(ctx).await;
        Ok(json!(dialogs::save_file(parent, FileOptions::from_value(options)).await?))
    }

    async fn message(&self, ctx: &Ctx, options: &Value) -> Result<Value, String> {
        let o = MessageOptions::from_value(options)?;
        if self.dialogs_by_bridge() {
            return self.via_bridge(ctx, "message", options).await;
        }
        let parent = self.parent(ctx).await;
        Ok(json!({ "response": dialogs::message(parent, o).await? }))
    }

    pub async fn route(&self, ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
        let arg = |i: usize| args.get(i).cloned().unwrap_or(Value::Null);
        match channel {
            "dialog:openFiles" => self.open_files(ctx, &arg(0)).await,
            "dialog:pickFolder" => Ok(json!(self.pick_folder(ctx, &arg(0)).await?)),
            "dialog:saveFile" => self.save_file(ctx, &arg(0)).await,
            "dialog:message" => self.message(ctx, &arg(0)).await,
            "shell:openPath" => shell::open_path(&nekko_js::display(&arg(0))).map(|()| Value::Null),
            "shell:reveal" => shell::reveal(&nekko_js::display(&arg(0))).map(|()| Value::Null),
            "voice:permission" => {
                let action = mic::Action::parse(&arg(0))?;
                let platform = crate::admission::platform();
                // A prompt can wait on the user; keep it off the runtime threads.
                tokio::task::spawn_blocking(move || mic::permission(action, platform)).await.map_err(|e| e.to_string())
            }
            "update:check" => Ok(self.check(ctx, arg(0)["quiet"] == true).await),
            "update:download" => Ok(self.download(ctx).await),
            "update:install" => self.install(ctx).await,
            "update:state" => Ok(self.current()),
            other => Err(format!("{other} is not a native channel")),
        }
    }
}

/// One request to Electron main's bridge (the agent browser bridge, which
/// main serves with the same bearer token).
pub async fn bridge(ctx: &Ctx, body: Value) -> Result<Value, String> {
    let Some((url, token)) = &ctx.app.bridge else { return Err("The desktop app is not connected.".into()) };
    let res = reqwest::Client::builder()
        .no_proxy()
        .build()
        .unwrap_or_default()
        .post(url)
        .header("Authorization", format!("Bearer {token}"))
        .json(&body)
        .send()
        .await
        .map_err(|_| "The desktop app is not connected.".to_string())?;
    let ok = res.status().is_success();
    let v: Value = res.json().await.unwrap_or(Value::Null);
    if !ok {
        return Err(v
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("The desktop app refused the request.")
            .to_string());
    }
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_installs_refuse_interactive_or_unrelaunchable_layouts() {
        let mut owned = Native::new(
            NativeConfig { is_packaged: true, exe_path: "app".into(), app_pid: Some(42), ..Default::default() },
            None,
        );
        let native = Arc::get_mut(&mut owned).unwrap();
        native.platform = Platform::Windows;
        assert_eq!(native.remote_install_problem(), None);
        native.cfg.app_pid = None;
        assert_eq!(native.remote_install_problem(), Some("packaged-install-required"));
        native.cfg.app_pid = Some(42);
        native.platform = Platform::Mac;
        assert_eq!(native.remote_install_problem(), Some("install-layout-unsupported"));
        native.cfg.exe_path = "/Applications/Nekko Agent.app/Contents/MacOS/Nekko Agent".into();
        assert_eq!(native.remote_install_problem(), None);
        native.platform = Platform::Linux;
        native.cfg.app_image = Some("relative.AppImage".into());
        assert_eq!(native.remote_install_problem(), Some("install-layout-unsupported"));
        native.cfg.app_image = Some(std::env::temp_dir().join("Nekko.AppImage").to_string_lossy().into_owned());
        assert_eq!(native.remote_install_problem(), None);
        let resources = tempfile::tempdir().unwrap();
        std::fs::write(resources.path().join("package-type"), "deb").unwrap();
        native.cfg.app_image = None;
        native.cfg.resources_path = Some(resources.path().to_string_lossy().into_owned());
        assert_eq!(native.remote_install_problem(), Some("interactive-package-install"));
        lock(&native.found).file = Some(update::Resolved {
            url: "https://example.invalid/update.exe".parse().unwrap(),
            info: serde_json::from_value(json!({ "url": "update.exe", "isAdminRightsRequired": true })).unwrap(),
        });
        assert_eq!(native.remote_install_problem(), Some("interactive-admin-install"));
        native.remote_install_started.store(true, std::sync::atomic::Ordering::SeqCst);
        assert_eq!(native.remote_install_problem(), Some("install-already-requested"));
    }

    #[test]
    fn every_channel_main_answered_is_listed() {
        for c in [
            "dialog:openFiles",
            "shell:openPath",
            "voice:permission",
            "update:check",
            "update:download",
            "update:install",
        ] {
            assert!(CHANNELS.contains(&c), "{c}");
        }
    }
}
