//! Nekko's plugin catalog and safety list (#4338), fetched by the engine so
//! the desktop, the CLI and the phones all see the same list.
//!
//! Both live in the `plugins/` folder of `nekko-labs/nekko-agent` and are read
//! from GitHub's raw file server ([`nekko_plugins::catalog::OFFICIAL_FOLDER`]).
//! Tests point the daemon at a loopback server with the `pluginRawUrl` config.
//!
//! - `plugins:catalog(refresh?)` → `{ catalog, fetchedAt, error? }`: the
//!   catalog, fetched at most every 6 hours (or now with `refresh`), kept in
//!   `plugins/catalog-cache.json` for offline use. Each plugin carries
//!   `available` (the release this Nekko Agent installs, if any), `installed`
//!   (the version installed here) and `blocked` (why it is on the safety
//!   list). Offline, the kept copy is returned with `error`.
//! - `plugins:catalogInspect(id)` → what installing the listed release would
//!   do, like `plugins:inspect`, plus `release` (`version`, `commit`). Its
//!   files are fetched one by one at the pinned commit and checked against the
//!   catalog before anything is shown.
//! - `plugins:catalogImage(id, path)` → `{ mime, dataUrl }`: one of the
//!   plugin's listed pictures (its `preview` or one of its `screenshots`),
//!   fetched at the pinned commit, checked against the release's size and
//!   SHA-256 and kept in `plugins/catalog-images/`. Any other path is refused.
//! - `plugins:catalogInstall(id, approve?)` → like `plugins:install`, from the
//!   catalog, with the same approval rules.
//! - `plugins:refreshKillList()` → `{ generatedAt, blocked }`: fetches the
//!   safety list now. It is also fetched at start and every 6 hours (every 15
//!   minutes after a failure). A plugin on it stops at once: its tools, its
//!   connectors, everything it adds.

use crate::routes::Ctx;
use nekko_plugins::catalog::{self, Catalog, OFFICIAL_FOLDER, RAW_BASE};
use nekko_plugins::kill_list::MAX_KILL_LIST_BYTES;
use nekko_plugins::{Package, Store};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

pub const CHANNELS: &[&str] = &[
    "plugins:catalog",
    "plugins:catalogInspect",
    "plugins:catalogImage",
    "plugins:catalogInstall",
    "plugins:refreshKillList",
];

/// How old the kept catalog may be before it is fetched again, and how often the safety list is.
const REFRESH: Duration = Duration::from_secs(6 * 60 * 60);
/// How soon a failed safety list fetch is tried again.
const RETRY: Duration = Duration::from_secs(15 * 60);
/// One request's limit.
const TIMEOUT: Duration = Duration::from_secs(30);
const CACHE_FILE: &str = "catalog-cache.json";

struct Conf {
    raw: String,
    app_version: String,
}

static CONF: OnceLock<Conf> = OnceLock::new();

/// Where the raw files are (`pluginRawUrl`, tests only) and this app's version, from the daemon's config.
pub fn configure(raw: Option<String>, app_version: String) {
    let raw = raw.unwrap_or_else(|| RAW_BASE.to_string()).trim_end_matches('/').to_string();
    let _ = CONF.set(Conf { raw, app_version });
}

fn conf() -> &'static Conf {
    CONF.get_or_init(|| Conf { raw: RAW_BASE.to_string(), app_version: env!("CARGO_PKG_VERSION").to_string() })
}

fn index_url() -> String {
    format!("{}/{OFFICIAL_FOLDER}/index.json", conf().raw)
}

fn kill_list_url() -> String {
    format!("{}/{OFFICIAL_FOLDER}/kill-list.json", conf().raw)
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

fn data_dir(ctx: &Ctx) -> PathBuf {
    ctx.profiles.active_stores().1.scope.dir().to_path_buf()
}

/// A GET with a size limit. Redirects are not followed: the files live where the catalog says.
async fn fetch(url: &str, max: usize) -> Result<Vec<u8>, String> {
    let client = reqwest::Client::builder()
        .timeout(TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;
    let mut res = client.get(url).send().await.map_err(|e| format!("{url} could not be reached: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("{url} answered {}", res.status()));
    }
    if res.content_length().is_some_and(|n| n as usize > max) {
        return Err(format!("{url} is larger than expected"));
    }
    let mut out = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|e| format!("{url} could not be read: {e}"))? {
        out.extend_from_slice(&chunk);
        if out.len() > max {
            return Err(format!("{url} is larger than expected"));
        }
    }
    Ok(out)
}

/// The kept catalog text and when it was fetched.
fn read_cache(dir: &Path) -> Option<(String, i64)> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(plugins_dir(dir).join(CACHE_FILE)).ok()?).ok()?;
    Some((v["text"].as_str()?.to_string(), v["fetchedAt"].as_i64()?))
}

fn write_cache(dir: &Path, text: &str, at: i64) -> Result<(), String> {
    let folder = plugins_dir(dir);
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let tmp = folder.join(format!("{CACHE_FILE}.tmp-{}", std::process::id()));
    std::fs::write(&tmp, json!({ "fetchedAt": at, "text": text }).to_string()).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, folder.join(CACHE_FILE)).map_err(|e| e.to_string())
}

fn plugins_dir(dir: &Path) -> PathBuf {
    dir.join("plugins")
}

/// The catalog: the kept copy while fresh, else fetched. Offline, the kept copy and why it is old.
async fn load(dir: &Path, refresh: bool) -> Result<(Catalog, i64, Option<String>), String> {
    let kept = read_cache(dir);
    let fresh = kept.as_ref().is_some_and(|(_, at)| now_ms() - at < REFRESH.as_millis() as i64);
    let mut error = None;
    if refresh || !fresh {
        match fetch(&index_url(), catalog::MAX_CATALOG_BYTES).await.and_then(|b| {
            let text = String::from_utf8(b).map_err(|_| "the catalog is not UTF-8 text".to_string())?;
            let parsed = catalog::parse_catalog(&text, true)?;
            Ok((text, parsed))
        }) {
            Ok((text, parsed)) => {
                let at = now_ms();
                let _ = write_cache(dir, &text, at);
                return Ok((parsed, at, None));
            }
            Err(e) => error = Some(e),
        }
    }
    let Some((text, at)) = kept else {
        return Err(error.unwrap_or_else(|| "the plugin catalog could not be read".into()));
    };
    Ok((catalog::parse_catalog(&text, true)?, at, error))
}

/// The catalog as clients see it: each plugin with what this computer has and can install.
fn listing(catalog: &Catalog, store: &Store) -> Result<Value, String> {
    let installed = store.list()?;
    let mut v = serde_json::to_value(catalog).map_err(|e| e.to_string())?;
    let kill = store.kill_list();
    for (entry, out) in catalog.plugins.iter().zip(v["plugins"].as_array_mut().into_iter().flatten()) {
        if let Some(r) = entry.release_for(&conf().app_version) {
            out["available"] = json!({ "version": r.version, "level": r.level, "commit": r.commit });
        }
        if let Some(p) = installed.iter().find(|p| p.id == entry.id) {
            out["installed"] = json!(p.version);
        }
        if let Some(b) = kill.as_ref().and_then(|k| k.blocked(&entry.id)) {
            out["blocked"] = serde_json::to_value(b).unwrap_or(Value::Null);
        }
    }
    Ok(v)
}

/// The listed release of `id` this Nekko Agent installs, fetched and checked.
async fn fetch_release(dir: &Path, id: &str) -> Result<(Package, Value), String> {
    let (catalog, _, _) = load(dir, false).await?;
    let entry = catalog.entry(id).ok_or_else(|| format!("{id} is not in Nekko's plugin catalog"))?;
    let release = entry.release_for(&conf().app_version).ok_or_else(|| {
        let min = entry.releases.last().and_then(|r| r.minimum_nekko.clone()).unwrap_or_default();
        format!("{id} needs a newer Nekko Agent ({min} or later)")
    })?;
    if let Some(b) = Store::new(dir).blocked(id) {
        return Err(format!("{id} is on Nekko's plugin safety list: {}", b.reason));
    }
    let mut files = BTreeMap::new();
    for f in &release.files {
        let url = catalog::file_url_at(&conf().raw, entry, release, &f.path);
        files.insert(f.path.clone(), fetch(&url, f.size as usize).await?);
    }
    let pkg = catalog::verify_release(entry, release, files, true, &[]).map_err(|e| e.join("\n"))?;
    Ok((pkg, json!({ "version": release.version, "commit": release.commit })))
}

/// One listed picture of `id` as a data URL: from the kept copy when its bytes are still the listed ones,
/// else fetched at the pinned commit and checked.
async fn catalog_image(dir: &Path, id: &str, path: &str) -> Result<Value, String> {
    use base64::Engine as _;
    use sha2::{Digest, Sha256};
    let (catalog, _, _) = load(dir, false).await?;
    let entry = catalog.entry(id).ok_or_else(|| format!("{id} is not in Nekko's plugin catalog"))?;
    let file = entry.image(path).ok_or_else(|| format!("{path} is not a picture {id} lists"))?;
    let mime = catalog::image_mime(path).ok_or("not a png, jpeg or webp")?;
    let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
    // The file name is the listed digest (64 hex digits from the catalog reader), so it can't leave the folder.
    let kept = plugins_dir(dir).join("catalog-images").join(&file.sha256);
    let bytes = match std::fs::read(&kept) {
        Ok(b) if hex(&Sha256::digest(&b)) == file.sha256 => b,
        _ => {
            let release = &entry.releases[0];
            let url = catalog::file_url_at(&conf().raw, entry, release, path);
            let b = fetch(&url, file.size as usize).await?;
            if b.len() as u64 != file.size || hex(&Sha256::digest(&b)) != file.sha256 {
                return Err(format!("{path} is not the file the catalog lists"));
            }
            if let Some(folder) = kept.parent() {
                let _ = std::fs::create_dir_all(folder);
                let _ = std::fs::write(&kept, &b);
            }
            b
        }
    };
    let data = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(json!({ "mime": mime, "dataUrl": format!("data:{mime};base64,{data}") }))
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    let dir = data_dir(ctx);
    match channel {
        "plugins:catalog" => {
            let refresh = args.first().and_then(Value::as_bool).unwrap_or(false);
            let (catalog, at, error) = load(&dir, refresh).await?;
            let catalog = blocking(dir, move |store| listing(&catalog, store)).await?;
            let mut out = json!({ "catalog": catalog, "fetchedAt": at });
            if let Some(e) = error {
                out["error"] = json!(e);
            }
            Ok(out)
        }
        "plugins:catalogImage" => {
            let path = args.get(1).and_then(Value::as_str).ok_or("name the picture")?;
            catalog_image(&dir, &id(args)?, path).await
        }
        "plugins:catalogInspect" => {
            let id = id(args)?;
            let (pkg, release) = fetch_release(&dir, &id).await?;
            let mut out = blocking(dir, move |store| to_value(store.inspect(&pkg)?)).await?;
            out["release"] = release;
            Ok(out)
        }
        "plugins:catalogInstall" => {
            let id = id(args)?;
            let approve = args.get(1).and_then(Value::as_str).map(str::to_string);
            let (pkg, release) = fetch_release(&dir, &id).await?;
            let mut out = blocking(dir, move |store| to_value(store.install(&pkg, approve.as_deref())?)).await?;
            if let Some(i) = out.get_mut("inspection") {
                i["release"] = release;
            }
            Ok(out)
        }
        "plugins:refreshKillList" => refresh_kill_list(ctx).await,
        _ => Err(format!("unknown channel {channel}")),
    }
}

fn id(args: &[Value]) -> Result<String, String> {
    args.first().and_then(Value::as_str).map(str::to_string).ok_or_else(|| "give the plugin's id".into())
}

fn to_value<T: serde::Serialize>(v: T) -> Result<Value, String> {
    serde_json::to_value(v).map_err(|e| e.to_string())
}

/// Runs `f` on the store, one store change at a time like every `plugins:*` call.
async fn blocking<T: Send + 'static>(
    dir: PathBuf,
    f: impl FnOnce(&Store) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(move || {
        let _guard = crate::plugins::LOCK.lock().unwrap_or_else(|e| e.into_inner());
        f(&Store::new(&dir))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Fetches the safety list and keeps it; stops every installed plugin it newly names.
pub async fn refresh_kill_list(ctx: &Ctx) -> Result<Value, String> {
    let bytes = fetch(&kill_list_url(), MAX_KILL_LIST_BYTES).await?;
    let text = String::from_utf8(bytes).map_err(|_| "the plugin safety list is not UTF-8 text".to_string())?;
    let dir = data_dir(ctx);
    let (list, changed) = blocking(dir, move |store| {
        let before = store.kill_list();
        let list = store.keep_kill_list(&text, now_ms())?;
        let was = |id: &str| before.as_ref().is_some_and(|k| k.blocked(id).is_some());
        let changed: Vec<String> =
            store.list()?.into_iter().map(|p| p.id).filter(|id| was(id) != list.blocked(id).is_some()).collect();
        Ok((list, changed))
    })
    .await?;
    for id in &changed {
        if list.blocked(id).is_some() {
            crate::plugin_tools::stop(id);
        }
        crate::routes::active_mcp(ctx).stop_plugin(id);
        ctx.hub.publish(crate::plugins::CHANGED, json!({ "id": id }), false);
    }
    Ok(json!({ "generatedAt": list.generated_at, "blocked": list.plugins.len() }))
}

/// Fetches the safety list in the background, once.
pub fn refresh_soon(ctx: Ctx) {
    tokio::spawn(async move {
        let _ = refresh_kill_list(&ctx).await;
    });
}

/// Fetches the safety list at start and every 6 hours.
pub fn start(ctx: Ctx) {
    tokio::spawn(async move {
        loop {
            let wait = match refresh_kill_list(&ctx).await {
                Ok(_) => REFRESH,
                // Offline or unreachable: the kept list stays in force.
                Err(_) => RETRY,
            };
            tokio::time::sleep(wait).await;
        }
    });
}
