//! Plugin catalogs (#4338): the index that lists installable plugins, and the
//! checks that turn a listed release into a [`Package`].
//!
//! A catalog is one JSON file. Nekko's own lives in the `plugins/` folder of
//! the `nekko-labs/nekko-agent` repository ([`OFFICIAL_CATALOG_URL`]); each
//! plugin sits in its own folder there.
//!
//! ```json
//! { "catalogVersion": 1, "name": "Nekko plugins", "owner": "nekko-labs",
//!   "plugins": [ { "id": "nekko.dusk-theme",
//!     "source": { "repo": "nekko-labs/nekko-agent", "path": "plugins/dusk-theme" },
//!     "description": "…", "categories": ["themes"],
//!     "featured": true, "added": "2026-12-01", "preview": "preview.png",
//!     "screenshots": ["shots/one.png"], "license": "MIT", "homepage": "https://example.com",
//!     "releases": [ { "version": "1.0.0", "commit": "<40 hex>", "contentHash": "<64 hex>",
//!       "level": "style", "minimumNekko": "0.10.0", "name": "Dusk", "permissions": [],
//!       "files": [ { "path": "nekko.json", "sha256": "<64 hex>", "size": 312 } ] } ] } ] }
//! ```
//!
//! A release pins the exact bytes: the commit they are fetched at, every
//! file's SHA-256 and size, and `contentHash`, the SHA-256 of the same file
//! listing [`crate::content_hash`] computes. [`verify_release`] refuses
//! anything else. Files are fetched one by one from [`file_url`], so installing
//! needs no git and no download of the whole repository.
//!
//! What the catalog says is never trusted beyond the pinned bytes: the
//! manifest must agree with the listing (id, version, level, permissions).
//!
//! Only Nekko's official catalog may list `nekko.` ids, and only from a
//! repository Nekko Labs owns; any other catalog that lists one is refused
//! whole. One bad entry or release is left out on its own, and the reason is
//! kept in [`Catalog::skipped`].

use crate::checks::{is_plugin_id, is_semver, safe_package_path};
use crate::manifest::{Level, MANIFEST_FILE, MAX_PACKAGE_BYTES};
use crate::package::{MAX_ENTRIES, Package, package_from_files, package_from_official_files};
use crate::signatures::listing_of;
use crate::store::{content_hash, is_older};
use p256::ecdsa::VerifyingKey;
use serde::Serialize;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

/// The catalog format this build reads.
pub const CATALOG_VERSION: u64 = 1;
/// The account that owns Nekko's official catalog and plugins.
pub const OFFICIAL_OWNER: &str = "nekko-labs";
/// Where Nekko's official catalog is read from.
/// GitHub's raw file server, where catalogs, the safety list and plugin files are read.
pub const RAW_BASE: &str = "https://raw.githubusercontent.com";
/// The folder of Nekko's official plugins on [`RAW_BASE`], at `main`: `index.json`, `kill-list.json`.
pub const OFFICIAL_FOLDER: &str = "nekko-labs/nekko-agent/main/plugins";
pub const OFFICIAL_CATALOG_URL: &str =
    "https://raw.githubusercontent.com/nekko-labs/nekko-agent/main/plugins/index.json";
/// The folder of the community catalog on [`RAW_BASE`] (#4704), like [`OFFICIAL_FOLDER`]: its `index.json` lists plugins
/// other people made. `None` until its repository exists: then nothing asks for it.
/// It will be `Some("nekko-labs/nekko-agent-community-plugins/main")`.
pub const COMMUNITY_FOLDER: Option<&str> = None;
/// The largest catalog file read.
pub const MAX_CATALOG_BYTES: usize = 16 * 1024 * 1024;
/// The most plugins one catalog lists; later ones are left out.
pub const MAX_PLUGINS: usize = 2_048;
/// The most releases one plugin lists; later ones are left out.
pub const MAX_RELEASES: usize = 32;
/// The most categories one plugin lists; later ones are ignored.
pub const MAX_CATEGORIES: usize = 16;
/// The categories the browse page shows as tabs. Others are kept on the entry but not shown as a tab.
pub const KNOWN_CATEGORIES: &[&str] = &["themes", "languages", "panels", "skills", "connectors", "layouts"];
/// The largest preview or screenshot, in bytes; a larger one is left out.
pub const MAX_IMAGE_BYTES: u64 = 2 * 1024 * 1024;
/// The most screenshots one plugin lists; later ones are ignored.
pub const MAX_SCREENSHOTS: usize = 8;

/// A catalog as read: the plugins that passed, and why the others were left out.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub name: String,
    pub owner: String,
    /// Whether this is Nekko's official catalog, as the caller said. Never read from the file.
    pub official: bool,
    pub plugins: Vec<CatalogEntry>,
    /// One line per entry or release left out.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub skipped: Vec<String>,
}

/// One listed plugin.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogEntry {
    pub id: String,
    /// The GitHub account that listed it, which owns the repository. Always there in the community catalog,
    /// absent in Nekko's own.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    pub source: Source,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub categories: Vec<String>,
    /// Nekko picked it for the Featured row. Only ever true in the official catalog.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub featured: bool,
    /// The date it was first listed, ISO 8601 (`2026-12-01` or a full timestamp).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub added: Option<String>,
    /// The picture shown in lists: a png, jpeg or webp inside the plugin's folder, listed in the newest release.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
    /// Pictures for the plugin's page, in the same way.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub screenshots: Vec<String>,
    /// A short licence name, such as an SPDX id.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub license: Option<String>,
    /// An https link to the plugin's own page.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub homepage: Option<String>,
    /// Newest first.
    pub releases: Vec<Release>,
}

/// The image type a catalog picture's file name says, for the types Nekko shows: png, jpeg and webp.
pub fn image_mime(path: &str) -> Option<&'static str> {
    match path.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

/// What is wrong with the pictures in an official plugin's folder (#4948): every file under
/// `images/` must be a png, jpeg or webp of at most 2 MB, and there may be a `preview` and at
/// most [`MAX_SCREENSHOTS`] others. Empty when the folder has no pictures or they are fine.
pub fn picture_problems<'a>(files: impl IntoIterator<Item = (&'a str, u64)>) -> Vec<String> {
    let mut out = Vec::new();
    let mut shots = 0;
    for (path, size) in files {
        let Some(name) = path.strip_prefix("images/") else { continue };
        if image_mime(path).is_none() {
            out.push(format!("{path} is not a png, jpeg or webp, so the catalog could not show it"));
            continue;
        }
        if size > MAX_IMAGE_BYTES {
            out.push(format!(
                "{path} is {:.1} MB: a catalog picture is at most {} MB",
                size as f64 / (1024.0 * 1024.0),
                MAX_IMAGE_BYTES / (1024 * 1024)
            ));
        }
        if !name.starts_with("preview.") {
            shots += 1;
        }
    }
    if shots > MAX_SCREENSHOTS {
        out.push(format!("images/ has {shots} screenshots: a catalog page shows at most {MAX_SCREENSHOTS}"));
    }
    out
}

impl CatalogEntry {
    /// The file of the newest release that is `path`, if `path` is one of this entry's pictures.
    pub fn image(&self, path: &str) -> Option<&ReleaseFile> {
        let listed = self.preview.as_deref() == Some(path) || self.screenshots.iter().any(|s| s == path);
        listed.then(|| self.releases.first()?.files.iter().find(|f| f.path == path)).flatten()
    }
}

/// `2026-12-01`, or with a time (`2026-12-01T09:30:00Z`): the shapes of ISO 8601 a catalog uses.
fn is_iso_date(s: &str) -> bool {
    let b = s.as_bytes();
    let num = |r: std::ops::Range<usize>| {
        b.get(r)
            .filter(|d| d.iter().all(u8::is_ascii_digit))
            .and_then(|d| std::str::from_utf8(d).ok()?.parse::<u32>().ok())
    };
    let ok = matches!(
        (num(0..4), b.get(4), num(5..7), b.get(7), num(8..10)),
        (Some(_), Some(b'-'), Some(1..=12), Some(b'-'), Some(1..=31))
    );
    ok && (b.len() == 10
        || (b.len() > 11 && b[10] == b'T' && b.len() <= 40 && b[11..].iter().all(u8::is_ascii_graphic)))
}

/// An `https://` link without spaces or control characters.
fn is_https_link(s: &str) -> bool {
    s.len() <= 300 && s.len() > 8 && s.starts_with("https://") && s.bytes().all(|c| c.is_ascii_graphic())
}

/// Where a plugin's files live: a GitHub repository, and the folder in it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    /// `owner/name`.
    pub repo: String,
    /// The folder that holds `nekko.json`; absent for the repository's root.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

impl Source {
    /// The repository's owner, the plugin's publisher.
    pub fn owner(&self) -> &str {
        self.repo.split('/').next().unwrap_or_default()
    }
}

/// The exact release a catalog vouches for.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Release {
    pub version: String,
    /// The full commit the files are fetched at.
    pub commit: String,
    /// SHA-256 of the file listing, as [`crate::content_hash`] computes it.
    pub content_hash: String,
    pub level: Level,
    /// The oldest Nekko Agent that installs it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub minimum_nekko: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub permissions: Vec<String>,
    pub files: Vec<ReleaseFile>,
}

/// One file of a release.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseFile {
    pub path: String,
    pub sha256: String,
    pub size: u64,
}

/// Reads a catalog. `official` is whether it was fetched from
/// [`OFFICIAL_CATALOG_URL`]; the file can't say so itself.
///
/// The whole catalog is refused when it can't be read, is in a newer format,
/// or lists a `nekko.` id without being official. A bad entry or release is
/// left out and noted in [`Catalog::skipped`].
pub fn parse_catalog(text: &str, official: bool) -> Result<Catalog, String> {
    if text.len() > MAX_CATALOG_BYTES {
        return Err(format!("the catalog is larger than {} MB", MAX_CATALOG_BYTES / (1024 * 1024)));
    }
    let v: Value = serde_json::from_str(text).map_err(|_| "the catalog is not valid JSON".to_string())?;
    let v = v.as_object().ok_or("the catalog must be a JSON object")?;
    match v.get("catalogVersion").and_then(Value::as_u64) {
        Some(CATALOG_VERSION) => {}
        Some(n) if n > CATALOG_VERSION => {
            return Err(format!("the catalog is in format {n}: update Nekko Agent to browse it"));
        }
        _ => return Err(format!("the catalog must say \"catalogVersion\": {CATALOG_VERSION}")),
    }
    let name = short_text(v, "name", 100).ok_or("the catalog needs a \"name\"")?;
    let owner = short_text(v, "owner", 100).ok_or("the catalog needs an \"owner\"")?;
    if official && !owner.eq_ignore_ascii_case(OFFICIAL_OWNER) {
        return Err(format!("Nekko's catalog must be owned by {OFFICIAL_OWNER}"));
    }
    let list = v.get("plugins").and_then(Value::as_array).ok_or("the catalog needs a \"plugins\" list")?;
    if !official {
        // A catalog that claims Nekko's names is not partly trusted: none of it is.
        let reserved = list.iter().filter_map(|e| e.get("id")?.as_str()).find(|id| reserved_id(id));
        if let Some(id) = reserved {
            return Err(format!("the catalog lists {id}, a name only Nekko's own catalog may use"));
        }
    }

    let mut catalog = Catalog { name, owner, official, plugins: Vec::new(), skipped: Vec::new() };
    let mut seen = BTreeSet::new();
    for (i, raw) in list.iter().enumerate() {
        if catalog.plugins.len() == MAX_PLUGINS {
            catalog
                .skipped
                .push(format!("{} more plugins left out: a catalog lists at most {MAX_PLUGINS}", list.len() - i));
            break;
        }
        match entry(raw, official, &mut catalog.skipped) {
            Ok(e) if !seen.insert(e.id.clone()) => {
                catalog.skipped.push(format!("{}: listed twice; the first is kept", e.id))
            }
            Ok(e) => catalog.plugins.push(e),
            Err(why) => catalog.skipped.push(format!("{}: {why}", label(raw, i))),
        }
    }
    Ok(catalog)
}

/// Whether `id` is one of Nekko's own names.
fn reserved_id(id: &str) -> bool {
    id.to_ascii_lowercase().starts_with("nekko.")
}

fn label(raw: &Value, i: usize) -> String {
    raw.get("id").and_then(Value::as_str).map_or_else(|| format!("entry {}", i + 1), |s| s.chars().take(128).collect())
}

fn short_text(v: &Map<String, Value>, key: &str, max: usize) -> Option<String> {
    let s = v.get(key)?.as_str()?.trim();
    (!s.is_empty() && s.chars().count() <= max && !s.chars().any(char::is_control)).then(|| s.to_string())
}

fn is_hex(s: &str, len: usize) -> bool {
    s.len() == len && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// `owner/name` on GitHub: letters, digits and `-` for the owner; also `.` and `_` for the name.
fn is_repo(s: &str) -> bool {
    let Some((owner, name)) = s.split_once('/') else { return false };
    let owner_ok = !owner.is_empty()
        && owner.len() <= 39
        && !owner.starts_with('-')
        && owner.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    let name_ok = !name.is_empty()
        && name.len() <= 100
        && name != "."
        && name != ".."
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.' | '_'));
    owner_ok && name_ok
}

fn entry(raw: &Value, official: bool, skipped: &mut Vec<String>) -> Result<CatalogEntry, String> {
    let v = raw.as_object().ok_or("not a JSON object")?;
    let id = v.get("id").and_then(Value::as_str).ok_or("no \"id\"")?;
    if !is_plugin_id(id) {
        return Err("\"id\" must be reverse-DNS, like com.example.my-plugin".into());
    }
    let src = v.get("source").and_then(Value::as_object).ok_or("no \"source\"")?;
    let repo = src.get("repo").and_then(Value::as_str).ok_or("\"source\" needs a \"repo\"")?;
    if !is_repo(repo) {
        return Err("\"source.repo\" must be a GitHub owner/name".into());
    }
    let path = match src.get("path") {
        None => None,
        Some(Value::String(p)) if safe_package_path(p) => Some(p.trim_end_matches('/').to_string()),
        Some(_) => return Err("\"source.path\" must be a folder inside the repository".into()),
    };
    let source = Source { repo: repo.to_string(), path };
    // Nekko's names come only from repositories Nekko Labs owns, even in its own catalog.
    if official && reserved_id(id) && !source.owner().eq_ignore_ascii_case(OFFICIAL_OWNER) {
        return Err(format!("a nekko. plugin must come from a {OFFICIAL_OWNER} repository"));
    }
    // In the community catalog people list only what is theirs: the account that lists a plugin owns its repository.
    let author = if official {
        None
    } else {
        let author =
            v.get("author").and_then(Value::as_str).ok_or("no \"author\": the GitHub account that lists it")?;
        if !source.owner().eq_ignore_ascii_case(author) {
            return Err(format!("listed by {author}, but its repository belongs to {}", source.owner()));
        }
        Some(source.owner().to_string())
    };
    let description = short_text(v, "description", 1_000);
    let categories: Vec<String> = v
        .get("categories")
        .and_then(Value::as_array)
        .map(|a| {
            let mut out: Vec<String> = Vec::new();
            for c in a.iter().filter_map(Value::as_str) {
                let ok = !c.is_empty()
                    && c.len() <= 32
                    && c.chars().all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == '-');
                if ok && !out.iter().any(|x| x == c) && out.len() < MAX_CATEGORIES {
                    out.push(c.to_string());
                }
            }
            out
        })
        .unwrap_or_default();
    let featured = official && v.get("featured").and_then(Value::as_bool).unwrap_or(false);
    let added = v.get("added").and_then(Value::as_str).filter(|s| is_iso_date(s)).map(str::to_string);
    let license = short_text(v, "license", 64);
    let homepage = v.get("homepage").and_then(Value::as_str).filter(|s| is_https_link(s)).map(str::to_string);
    let list = v.get("releases").and_then(Value::as_array).ok_or("no \"releases\" list")?;
    let mut releases = Vec::new();
    for (i, r) in list.iter().enumerate() {
        if releases.len() == MAX_RELEASES {
            skipped.push(format!("{id}: {} older releases left out: at most {MAX_RELEASES}", list.len() - i));
            break;
        }
        match release(r) {
            Ok(r) => releases.push(r),
            Err(why) => {
                let v = r.get("version").and_then(Value::as_str).unwrap_or("?").chars().take(64).collect::<String>();
                skipped.push(format!("{id} {v}: {why}"));
            }
        }
    }
    if releases.is_empty() {
        return Err("no release this version of Nekko Agent can read".into());
    }
    // Pictures are files of the plugin like any other: only ones the newest release lists
    // (so their bytes are pinned and checked), of a type Nekko shows, and not too large.
    let mut image = |path: &str| -> Option<String> {
        let why = match releases[0].files.iter().find(|f| f.path == path) {
            None => "is not among the newest release's files",
            Some(_) if image_mime(path).is_none() => "is not a png, jpeg or webp",
            Some(f) if f.size > MAX_IMAGE_BYTES => "is larger than 2 MB",
            Some(_) => return Some(path.to_string()),
        };
        skipped.push(format!("{id}: {path} {why}, left out"));
        None
    };
    let preview = v.get("preview").and_then(Value::as_str).and_then(&mut image);
    let mut screenshots: Vec<String> = Vec::new();
    for p in v.get("screenshots").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
        if screenshots.len() < MAX_SCREENSHOTS && !screenshots.iter().any(|s| s == p) {
            screenshots.extend(image(p));
        }
    }
    Ok(CatalogEntry {
        id: id.to_string(),
        author,
        source,
        description,
        categories,
        featured,
        added,
        preview,
        screenshots,
        license,
        homepage,
        releases,
    })
}

fn release(raw: &Value) -> Result<Release, String> {
    let v = raw.as_object().ok_or("not a JSON object")?;
    let text = |k: &str| v.get(k).and_then(Value::as_str);
    let version = text("version").filter(|s| is_semver(s)).ok_or("\"version\" must be a semantic version")?;
    let commit = text("commit").filter(|s| is_hex(s, 40)).ok_or("\"commit\" must be a full commit id")?;
    let content_hash = text("contentHash").filter(|s| is_hex(s, 64)).ok_or("\"contentHash\" must be a SHA-256")?;
    let level = text("level").and_then(Level::parse).ok_or("\"level\" must be style, mod or full")?;
    let minimum_nekko = match text("minimumNekko") {
        None => None,
        Some(s) if is_semver(s) => Some(s.to_string()),
        Some(_) => return Err("\"minimumNekko\" must be a semantic version".into()),
    };
    let name = short_text(v, "name", 100);
    let mut permissions: Vec<String> = match v.get("permissions") {
        None => Vec::new(),
        Some(Value::Array(a)) => a
            .iter()
            .map(|p| p.as_str().map(str::to_string))
            .collect::<Option<_>>()
            .ok_or("\"permissions\" must be text")?,
        Some(_) => return Err("\"permissions\" must be a list".into()),
    };
    permissions.sort();
    permissions.dedup();

    let list = v.get("files").and_then(Value::as_array).ok_or("no \"files\" list")?;
    if list.len() > MAX_ENTRIES {
        return Err(format!("more than {MAX_ENTRIES} files"));
    }
    let mut files = BTreeMap::new();
    let mut total: u64 = 0;
    for f in list {
        let path = f
            .get("path")
            .and_then(Value::as_str)
            .filter(|p| safe_package_path(p))
            .ok_or("a file has an unsafe path")?;
        let sha256 =
            f.get("sha256").and_then(Value::as_str).filter(|s| is_hex(s, 64)).ok_or("a file has no SHA-256")?;
        let size = f.get("size").and_then(Value::as_u64).ok_or("a file has no size")?;
        total = total.saturating_add(size);
        // Two names macOS would treat as one file can't both be installed (#4337).
        if files.keys().any(|k: &String| k.to_lowercase() == path.to_lowercase()) {
            return Err(format!("{path} is listed twice"));
        }
        files.insert(path.to_string(), ReleaseFile { path: path.to_string(), sha256: sha256.to_string(), size });
    }
    if total > MAX_PACKAGE_BYTES {
        return Err(format!("larger than {} MB", MAX_PACKAGE_BYTES / (1024 * 1024)));
    }
    if !files.contains_key(MANIFEST_FILE) {
        return Err(format!("{MANIFEST_FILE} is not listed"));
    }
    // The listed digests must add up to the listed hash, or the release can never install.
    let listed = listing_of(files.values().map(|f| (f.path.as_str(), f.sha256.as_str())));
    if hex(&Sha256::digest(listed.as_bytes())) != content_hash {
        return Err("\"contentHash\" does not match the files listed".into());
    }
    Ok(Release {
        version: version.to_string(),
        commit: commit.to_string(),
        content_hash: content_hash.to_string(),
        level,
        minimum_nekko,
        name,
        permissions,
        files: files.into_values().collect(),
    })
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

impl Catalog {
    /// The plugin listed as `id`.
    pub fn entry(&self, id: &str) -> Option<&CatalogEntry> {
        self.plugins.iter().find(|e| e.id == id)
    }
}

impl CatalogEntry {
    /// The newest release that `app_version` installs.
    pub fn release_for(&self, app_version: &str) -> Option<&Release> {
        self.releases.iter().find(|r| r.minimum_nekko.as_deref().is_none_or(|min| !is_older(app_version, min)))
    }
}

/// Where one file of a release is fetched: the raw file at the pinned commit.
pub fn file_url(entry: &CatalogEntry, release: &Release, file: &str) -> String {
    file_url_at(RAW_BASE, entry, release, file)
}

/// [`file_url`] from another raw file server, for tests and mirrors: `base` stands for `https://raw.githubusercontent.com`.
pub fn file_url_at(base: &str, entry: &CatalogEntry, release: &Release, file: &str) -> String {
    let folder = entry.source.path.as_deref().map(|p| format!("{p}/")).unwrap_or_default();
    let path: Vec<String> = format!("{folder}{file}").split('/').map(encode_segment).collect();
    format!("{}/{}/{}/{}", base.trim_end_matches('/'), entry.source.repo, release.commit, path.join("/"))
}

fn encode_segment(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// What is wrong with a change to the community catalog, proposed by the GitHub account `login` (#4704). Empty when it
/// may merge as far as the listing goes; each new release's files are checked apart, with [`check_listed`].
///
/// People change only their own entries, and a version that was listed never gets other bytes.
pub fn review_change(base: &Catalog, head: &Catalog, login: &str) -> Vec<String> {
    let mut out: Vec<String> =
        head.skipped.iter().map(|why| format!("Nekko Agent would leave this out: {why}")).collect();
    let mine = |e: &CatalogEntry| e.author.as_deref().is_some_and(|a| a.eq_ignore_ascii_case(login));
    for old in base.plugins.iter().filter(|old| head.entry(&old.id).is_none() && !mine(old)) {
        out.push(format!("{}: only the account that listed it can remove it", old.id));
    }
    for new in &head.plugins {
        let old = base.entry(&new.id);
        if old == Some(new) {
            continue;
        }
        if !mine(new) || old.is_some_and(|o| !mine(o)) {
            out.push(format!("{}: only the account that owns {} can change it", new.id, new.source.repo));
            continue;
        }
        if !new.releases.windows(2).all(|w| is_older(&w[1].version, &w[0].version)) {
            out.push(format!("{}: list the newest release first, each version once", new.id));
        }
        let Some(old) = old else { continue };
        for r in &old.releases {
            if new.releases.iter().any(|n| n.version == r.version && n != r) {
                out.push(format!("{} {}: a listed version can't change; list a new version", new.id, r.version));
            }
        }
        if is_older(&new.releases[0].version, &old.releases[0].version) {
            out.push(format!("{}: the newest version can't go back from {}", new.id, old.releases[0].version));
        }
    }
    out
}

/// The releases of `head` that `base` doesn't list: the ones whose files a change must be checked against.
pub fn new_releases<'a>(base: &Catalog, head: &'a Catalog) -> Vec<(&'a CatalogEntry, &'a Release)> {
    let known = |e: &CatalogEntry, r: &Release| {
        base.entry(&e.id).is_some_and(|old| old.source == e.source && old.releases.contains(r))
    };
    head.plugins.iter().flat_map(|e| e.releases.iter().map(move |r| (e, r))).filter(|(e, r)| !known(e, r)).collect()
}

/// Whether the files at a listed commit are the listed release, read the way the app reads them.
pub fn check_listed(entry: &CatalogEntry, release: &Release, files: BTreeMap<String, Vec<u8>>) -> Vec<String> {
    verify_release(entry, release, files, false, &[])
        .err()
        .into_iter()
        .flatten()
        .map(|why| format!("{} {}: {why}", entry.id, release.version))
        .collect()
}

/// Turns the files fetched for `release` into a package, or says why not.
///
/// Every listed file must be there with its size and SHA-256, nothing else may
/// be, and the manifest must agree with the listing: same id, version, level
/// and permissions. `official` is whether `entry` came from Nekko's official
/// catalog; only then may the id start with `nekko.`.
pub fn verify_release(
    entry: &CatalogEntry,
    release: &Release,
    files: BTreeMap<String, Vec<u8>>,
    official: bool,
    trusted: &[(String, VerifyingKey)],
) -> Result<Package, Vec<String>> {
    let mut errors = Vec::new();
    for f in &release.files {
        match files.get(&f.path) {
            None => errors.push(format!("{} was not downloaded", f.path)),
            Some(bytes) if bytes.len() as u64 != f.size => {
                errors.push(format!("{} is not the size the catalog lists", f.path))
            }
            Some(bytes) if hex(&Sha256::digest(bytes)) != f.sha256 => {
                errors.push(format!("{} is not the file the catalog lists", f.path))
            }
            Some(_) => {}
        }
    }
    for path in files.keys() {
        if !release.files.iter().any(|f| &f.path == path) {
            errors.push(format!("{path} is not in the catalog's listing"));
        }
    }
    if !errors.is_empty() {
        return Err(errors);
    }
    let pkg = if reserved_id(&entry.id) {
        if !official {
            return Err(vec![format!("{} installs only from Nekko's own catalog", entry.id)]);
        }
        package_from_official_files(files)?
    } else {
        package_from_files(files, trusted)?
    };
    let m = &pkg.manifest;
    if m.id != entry.id {
        errors.push(format!("the plugin says it is {}, but the catalog lists {}", m.id, entry.id));
    }
    if m.version != release.version {
        errors.push(format!("the plugin is version {}, but the catalog lists {}", m.version, release.version));
    }
    if m.level != release.level {
        errors.push(format!("the plugin is {}, but the catalog lists it as {}", m.level.name(), release.level.name()));
    }
    let mut asked = m.permissions.clone();
    asked.sort();
    asked.dedup();
    if asked != release.permissions {
        errors.push("the plugin asks for other permissions than the catalog lists".into());
    }
    if content_hash(&pkg) != release.content_hash {
        errors.push("the files don't match the catalog's content hash".into());
    }
    if errors.is_empty() { Ok(pkg) } else { Err(errors) }
}

/// The release entry for a plugin's files at `commit`, as a catalog lists it:
/// what `examples/catalog_release.rs` prints and the official catalog's check
/// compares against the `plugins/` folder (#4338).
pub fn release_of(files: BTreeMap<String, Vec<u8>>, commit: &str) -> Result<Release, Vec<String>> {
    if !is_hex(commit, 40) {
        return Err(vec!["give the full commit id".into()]);
    }
    let official = files
        .get(MANIFEST_FILE)
        .and_then(|b| serde_json::from_slice::<Value>(b).ok())
        .and_then(|v| v.get("id")?.as_str().map(reserved_id))
        .unwrap_or(false);
    let listed: Vec<ReleaseFile> = files
        .iter()
        .map(|(path, bytes)| ReleaseFile {
            path: path.clone(),
            sha256: hex(&Sha256::digest(bytes)),
            size: bytes.len() as u64,
        })
        .collect();
    let pkg = if official { package_from_official_files(files)? } else { package_from_files(files, &[])? };
    let m = &pkg.manifest;
    let mut permissions = m.permissions.clone();
    permissions.sort();
    permissions.dedup();
    Ok(Release {
        version: m.version.clone(),
        commit: commit.to_string(),
        content_hash: content_hash(&pkg),
        level: m.level,
        minimum_nekko: None,
        name: Some(m.name.clone()),
        permissions,
        files: listed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sha(bytes: &[u8]) -> String {
        hex(&Sha256::digest(bytes))
    }

    fn manifest(id: &str, version: &str) -> Vec<u8> {
        serde_json::to_vec(&json!({
            "format": 2, "kind": "plugin", "id": id, "name": "Dusk", "version": version,
            "contributes": { "themes": [{ "id": "dusk", "label": "Dusk", "mode": "dark", "accent": "#C084B5", "accent2": "#c99bb3", "paper": "#0b0c14" }] }
        }))
        .unwrap()
    }

    /// A catalog release for these files, and the files.
    fn listed(id: &str, version: &str) -> (Value, BTreeMap<String, Vec<u8>>) {
        let files: BTreeMap<String, Vec<u8>> =
            [("nekko.json".to_string(), manifest(id, version)), ("README.md".to_string(), b"# Dusk\n".to_vec())].into();
        let digests: BTreeMap<&str, String> = files.iter().map(|(p, b)| (p.as_str(), sha(b))).collect();
        let hash = sha(listing_of(digests.iter().map(|(p, d)| (*p, d.as_str()))).as_bytes());
        let list: Vec<Value> =
            files.iter().map(|(p, b)| json!({ "path": p, "sha256": sha(b), "size": b.len() })).collect();
        let release = json!({ "version": version, "commit": "a".repeat(40), "contentHash": hash, "level": "style",
            "minimumNekko": "0.10.0", "name": "Dusk", "permissions": [], "files": list });
        (release, files)
    }

    fn catalog(owner: &str, plugins: Vec<Value>) -> String {
        json!({ "catalogVersion": 1, "name": "Test", "owner": owner, "plugins": plugins }).to_string()
    }

    fn plugin(id: &str, repo: &str, releases: Vec<Value>) -> Value {
        json!({ "id": id, "author": repo.split('/').next(), "source": { "repo": repo, "path": "plugins/dusk" }, "categories": ["themes", "themes", "Bad"], "releases": releases })
    }

    #[test]
    fn a_release_installs_only_its_exact_listed_bytes() {
        let (rel, files) = listed("com.example.dusk", "1.0.0");
        let c = parse_catalog(&catalog("acme", vec![plugin("com.example.dusk", "acme/plugins", vec![rel])]), false)
            .unwrap();
        assert!(c.skipped.is_empty(), "{:?}", c.skipped);
        let e = c.entry("com.example.dusk").unwrap();
        assert_eq!(e.categories, vec!["themes"]);
        let r = e.release_for("0.10.4").unwrap();
        let pkg = verify_release(e, r, files.clone(), false, &[]).unwrap();
        assert_eq!(content_hash(&pkg), r.content_hash);

        let mut changed = files.clone();
        changed.insert("README.md".into(), b"# Dusk!\n".to_vec());
        assert!(verify_release(e, r, changed, false, &[]).unwrap_err()[0].contains("size"));
        let mut same_size = files.clone();
        same_size.insert("README.md".into(), b"# Dusq\n".to_vec());
        assert!(verify_release(e, r, same_size, false, &[]).unwrap_err()[0].contains("not the file"));
        let mut extra = files.clone();
        extra.insert("run.sh".into(), b"x".to_vec());
        assert!(verify_release(e, r, extra, false, &[]).unwrap_err()[0].contains("not in the catalog"));
        let mut missing = files;
        missing.remove("README.md");
        assert!(verify_release(e, r, missing, false, &[]).unwrap_err()[0].contains("not downloaded"));
    }

    #[test]
    fn the_manifest_must_agree_with_the_listing() {
        // Listed as 2.0.0, but the files say 1.0.0.
        let (mut rel, files) = listed("com.example.dusk", "1.0.0");
        rel["version"] = json!("2.0.0");
        let c = parse_catalog(&catalog("acme", vec![plugin("com.example.dusk", "acme/plugins", vec![rel])]), false)
            .unwrap();
        let e = &c.plugins[0];
        let err = verify_release(e, &e.releases[0], files, false, &[]).unwrap_err();
        assert!(err.iter().any(|x| x.contains("version 1.0.0")), "{err:?}");

        // Listed under another id.
        let (rel, files) = listed("com.example.dusk", "1.0.0");
        let c = parse_catalog(&catalog("acme", vec![plugin("com.example.other", "acme/plugins", vec![rel])]), false)
            .unwrap();
        let e = &c.plugins[0];
        assert!(
            verify_release(e, &e.releases[0], files, false, &[]).unwrap_err()[0]
                .contains("says it is com.example.dusk")
        );
    }

    #[test]
    fn only_the_official_catalog_lists_nekko_names() {
        let (rel, files) = listed("nekko.dusk", "1.0.0");
        let text = catalog("nekko-labs", vec![plugin("nekko.dusk", "nekko-labs/nekko-agent", vec![rel.clone()])]);
        // Any other catalog that lists one is refused whole.
        assert!(parse_catalog(&text, false).unwrap_err().contains("only Nekko's own catalog"));
        let c = parse_catalog(&text, true).unwrap();
        let e = &c.plugins[0];
        let pkg = verify_release(e, &e.releases[0], files.clone(), true, &[]).unwrap();
        assert_eq!(pkg.manifest.id, "nekko.dusk");
        // Even an entry from the official catalog read as unofficial is refused.
        assert!(verify_release(e, &e.releases[0], files, false, &[]).is_err());
        // In the official catalog, from a repository Nekko Labs doesn't own: left out.
        let c =
            parse_catalog(&catalog("nekko-labs", vec![plugin("nekko.dusk", "someone/fork", vec![rel])]), true).unwrap();
        assert!(c.plugins.is_empty() && c.skipped[0].contains("nekko-labs repository"));
        // The official catalog is Nekko Labs'.
        assert!(parse_catalog(&catalog("acme", vec![]), true).is_err());
        // And a sideloaded package still can't take a nekko. id.
        assert!(crate::parse_manifest(std::str::from_utf8(&manifest("nekko.dusk", "1.0.0")).unwrap()).is_err());
    }

    #[test]
    fn bad_entries_are_left_out_one_by_one() {
        let (good, _) = listed("com.example.dusk", "1.0.0");
        let mut bad_hash = good.clone();
        bad_hash["contentHash"] = json!("b".repeat(64));
        let mut short_commit = good.clone();
        short_commit["commit"] = json!("main");
        let mut unsafe_path = good.clone();
        unsafe_path["files"][0]["path"] = json!("../escape");
        let text = catalog(
            "acme",
            vec![
                plugin("com.example.dusk", "acme/plugins", vec![bad_hash, good.clone()]),
                plugin("com.example.dusk", "acme/plugins", vec![good.clone()]),
                plugin("Not An Id", "acme/plugins", vec![good.clone()]),
                plugin("com.example.a", "not a repo", vec![good.clone()]),
                plugin("com.example.b", "acme/plugins", vec![short_commit, unsafe_path]),
                json!("text"),
            ],
        );
        let c = parse_catalog(&text, false).unwrap();
        assert_eq!(c.plugins.len(), 1);
        assert_eq!(c.plugins[0].releases.len(), 1, "the release whose hash doesn't add up is left out");
        assert_eq!(c.skipped.len(), 8, "{:?}", c.skipped);
    }

    #[test]
    fn a_whole_catalog_is_refused_only_for_what_it_says_of_itself() {
        assert!(parse_catalog("{", false).unwrap_err().contains("not valid JSON"));
        assert!(
            parse_catalog(&json!({ "catalogVersion": 2, "name": "x", "owner": "y", "plugins": [] }).to_string(), false)
                .unwrap_err()
                .contains("update Nekko Agent")
        );
        assert!(parse_catalog(&json!({ "name": "x", "owner": "y", "plugins": [] }).to_string(), false).is_err());
        assert!(parse_catalog(&"x".repeat(MAX_CATALOG_BYTES + 1), false).is_err());
    }

    #[test]
    fn the_newest_release_this_version_installs_is_picked() {
        let (new, _) = listed("com.example.dusk", "2.0.0");
        let (old, _) = listed("com.example.dusk", "1.0.0");
        let mut new = new;
        new["minimumNekko"] = json!("0.11.0");
        let c =
            parse_catalog(&catalog("acme", vec![plugin("com.example.dusk", "acme/plugins", vec![new, old])]), false)
                .unwrap();
        let e = &c.plugins[0];
        assert_eq!(e.release_for("0.10.9").unwrap().version, "1.0.0");
        assert_eq!(e.release_for("0.11.0").unwrap().version, "2.0.0");
    }

    /// `listed` with more files in the release.
    fn listed_with(extra: &[(&str, Vec<u8>)]) -> Value {
        let mut files: BTreeMap<String, Vec<u8>> =
            [("nekko.json".to_string(), manifest("com.example.dusk", "1.0.0"))].into();
        for (p, b) in extra {
            files.insert(p.to_string(), b.clone());
        }
        let digests: BTreeMap<&str, String> = files.iter().map(|(p, b)| (p.as_str(), sha(b))).collect();
        let hash = sha(listing_of(digests.iter().map(|(p, d)| (*p, d.as_str()))).as_bytes());
        let list: Vec<Value> =
            files.iter().map(|(p, b)| json!({ "path": p, "sha256": sha(b), "size": b.len() })).collect();
        json!({ "version": "1.0.0", "commit": "a".repeat(40), "contentHash": hash, "level": "style",
            "permissions": [], "files": list })
    }

    #[test]
    fn browse_fields_are_read_and_checked() {
        let rel = listed_with(&[
            ("preview.png", vec![1]),
            ("shots/one.webp", vec![2]),
            ("shots/two.JPG", vec![3]),
            ("shots/huge.png", vec![0; MAX_IMAGE_BYTES as usize + 1]),
            ("shots/anim.gif", vec![4]),
        ]);
        let mut p = plugin("com.example.dusk", "acme/plugins", vec![rel]);
        p["featured"] = json!(true);
        p["added"] = json!("2026-12-01");
        p["license"] = json!("MIT");
        p["homepage"] = json!("https://example.com/dusk");
        p["preview"] = json!("preview.png");
        p["screenshots"] = json!([
            "shots/one.webp",
            "shots/one.webp",
            "shots/two.JPG",
            "shots/huge.png",
            "shots/anim.gif",
            "nope.png"
        ]);
        let text = catalog("acme", vec![p.clone()]);

        // Featured is Nekko's pick: only the official catalog honours it.
        let c = parse_catalog(&text, false).unwrap();
        let e = &c.plugins[0];
        assert!(!e.featured);
        assert_eq!(e.added.as_deref(), Some("2026-12-01"));
        assert_eq!((e.license.as_deref(), e.homepage.as_deref()), (Some("MIT"), Some("https://example.com/dusk")));
        assert_eq!(e.preview.as_deref(), Some("preview.png"));
        assert_eq!(e.screenshots, vec!["shots/one.webp", "shots/two.JPG"]);
        assert_eq!(c.skipped.len(), 3, "{:?}", c.skipped);
        assert!(c.skipped.iter().any(|s| s.contains("shots/huge.png") && s.contains("2 MB")));
        assert!(c.skipped.iter().any(|s| s.contains("anim.gif") && s.contains("png, jpeg or webp")));
        assert!(c.skipped.iter().any(|s| s.contains("nope.png") && s.contains("newest release")));
        assert_eq!(e.image("shots/two.JPG").unwrap().size, 1);
        assert!(e.image("README.md").is_none() && e.image("shots/anim.gif").is_none());
        let v = serde_json::to_value(e).unwrap();
        assert!(v.get("featured").is_none() && v["screenshots"].as_array().unwrap().len() == 2);

        // Not an ISO date, not an https link: left out, the plugin is still listed.
        p["added"] = json!("last week");
        p["homepage"] = json!("http://example.com");
        let e = parse_catalog(&catalog("nekko-labs", vec![p.clone()]), false).unwrap().plugins.remove(0);
        assert!(e.added.is_none() && e.homepage.is_none());
        for ok in ["2026-12-01T09:30:00Z", "2026-01-31"] {
            assert!(is_iso_date(ok), "{ok}");
        }
        for bad in ["2026-13-01", "2026-12-32", "2026-12-0", "20261201", "2026-12-01 09:00", "2026-12-01T", ""] {
            assert!(!is_iso_date(bad), "{bad}");
        }
    }

    #[test]
    fn the_official_catalog_honours_featured_and_keeps_other_categories() {
        let (rel, _) = listed("nekko.dusk", "1.0.0");
        let mut p = plugin("nekko.dusk", "nekko-labs/nekko-agent", vec![rel]);
        p["featured"] = json!(true);
        p["categories"] = json!(["themes", "gadgets"]);
        let c = parse_catalog(&catalog("nekko-labs", vec![p]), true).unwrap();
        assert!(c.plugins[0].featured);
        assert_eq!(c.plugins[0].categories, vec!["themes", "gadgets"]);
        assert!(KNOWN_CATEGORIES.contains(&"themes") && !KNOWN_CATEGORIES.contains(&"gadgets"));
    }

    #[test]
    fn files_are_fetched_at_the_pinned_commit() {
        let (rel, _) = listed("com.example.dusk", "1.0.0");
        let c = parse_catalog(&catalog("acme", vec![plugin("com.example.dusk", "acme/plugins", vec![rel])]), false)
            .unwrap();
        let e = &c.plugins[0];
        assert_eq!(
            file_url(e, &e.releases[0], "skills/a b/SKILL.md"),
            format!(
                "https://raw.githubusercontent.com/acme/plugins/{}/plugins/dusk/skills/a%20b/SKILL.md",
                "a".repeat(40)
            )
        );
    }

    /// A community catalog with one plugin, listed by `author` from `repo`.
    fn community(author: Option<&str>, repo: &str, versions: &[&str]) -> Result<Catalog, String> {
        let releases: Vec<Value> = versions
            .iter()
            .map(|v| {
                let files = BTreeMap::from([("nekko.json".to_string(), manifest("com.example.dusk", v))]);
                serde_json::to_value(release_of(files, &"a".repeat(40)).unwrap()).unwrap()
            })
            .collect();
        let mut entry = json!({ "id": "com.example.dusk", "source": { "repo": repo }, "releases": releases });
        if let Some(a) = author {
            entry["author"] = json!(a);
        }
        let catalog =
            json!({ "catalogVersion": 1, "name": "Community", "owner": "nekko-labs", "plugins": [entry] }).to_string();
        parse_catalog(&catalog, false)
    }

    #[test]
    fn a_community_plugin_comes_from_the_account_that_lists_it() {
        let ok = community(Some("Ada-L"), "ada-l/dusk", &["1.0.0"]).unwrap();
        assert_eq!(ok.plugins[0].author.as_deref(), Some("ada-l"));
        for (author, why) in [(Some("bob"), "belongs to ada-l"), (None, "no \"author\"")] {
            let c = community(author, "ada-l/dusk", &["1.0.0"]).unwrap();
            assert!(c.plugins.is_empty() && c.skipped[0].contains(why), "{:?}", c.skipped);
        }
    }

    #[test]
    fn people_change_only_their_own_entries_and_never_a_listed_version() {
        let empty = Catalog { plugins: Vec::new(), ..community(Some("ada"), "ada/dusk", &["1.0.0"]).unwrap() };
        let one = community(Some("ada"), "ada/dusk", &["1.0.0"]).unwrap();
        let two = community(Some("ada"), "ada/dusk", &["1.1.0", "1.0.0"]).unwrap();
        // Ada lists, updates and removes her plugin.
        for (base, head) in [(&empty, &one), (&one, &two), (&two, &empty), (&two, &two)] {
            assert_eq!(review_change(base, head, "Ada"), Vec::<String>::new());
        }
        assert_eq!(new_releases(&one, &two).len(), 1);
        assert_eq!(new_releases(&two, &two).len(), 0);
        // Bob can do none of it.
        for (base, head) in [(&empty, &one), (&one, &two), (&two, &empty)] {
            assert_eq!(review_change(base, head, "bob").len(), 1);
        }
        // Another account can't take the id over from its own repository.
        let taken = community(Some("bob"), "bob/dusk", &["2.0.0"]).unwrap();
        assert!(review_change(&one, &taken, "bob")[0].contains("only the account that owns"));
        // Going back, a wrong order, or other bytes under a listed version.
        assert!(review_change(&two, &one, "ada")[0].contains("can't go back"));
        let disordered = community(Some("ada"), "ada/dusk", &["1.0.0", "1.1.0"]).unwrap();
        assert!(review_change(&empty, &disordered, "ada")[0].contains("newest release first"));
        let mut changed = one.clone();
        changed.plugins[0].releases[0].commit = "b".repeat(40);
        assert!(review_change(&one, &changed, "ada")[0].contains("can't change"));
    }

    #[test]
    fn a_listed_release_is_checked_against_its_files() {
        let c = community(Some("ada"), "ada/dusk", &["1.0.0"]).unwrap();
        let (e, r) = (&c.plugins[0], &c.plugins[0].releases[0]);
        let files = |v: &str| BTreeMap::from([("nekko.json".to_string(), manifest("com.example.dusk", v))]);
        assert_eq!(check_listed(e, r, files("1.0.0")), Vec::<String>::new());
        assert!(check_listed(e, r, files("1.0.1"))[0].starts_with("com.example.dusk 1.0.0: "));
    }
}
