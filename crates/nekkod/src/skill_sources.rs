//! Skills from GitHub in the daemon: `skillSources:list`,
//! `skillSources:preview`, `skillSources:fetch` and `skillSources:search`
//! (the Marketplace's GitHub shelves, install-from-URL and search). A port of
//! packages/host/src/skill-sources.ts, with the helpers it takes from
//! `@nekko-agent/shared` (packages/shared/src/skill-sources.ts):
//! `parseGitHubLocation`, `normalizeRepo`, `remoteSkillId`, `githubTreeUrl`,
//! `githubRawUrl`, `classifyLicenseText`, `remoteCategory` and
//! `remoteToMarketSkill`. `parseSkillMarkdown` is nekko-workspace's.
//!
//! The default shelves come from the daily index (`skills-shelves.json`, see
//! skill_shelves.rs): no GitHub call per user. Shelves a person adds are listed
//! on their own, from GitHub only when the user loads or refreshes them, and
//! cached in `skill-sources.json` in the data directory afterwards. Other
//! network use: previewing a URL, searching, and installing. Unauthenticated
//! GitHub API calls are limited to 60 an hour, so a user shelf costs three
//! (repo, tree, root license) plus one per skill folder with its own LICENSE
//! file. With a GitHub token (Connectors, `GH_TOKEN`, `GITHUB_TOKEN`) the limit
//! is 5,000 and search can look inside SKILL.md files.

use crate::routes::Ctx;
use crate::skill_ranking::DATA_BASE;
use crate::skill_shelves::{self, DEFAULT_SHELVES};
use futures_util::{StreamExt, stream};
use nekko_connectors::js::encode_uri_component as enc;
use nekko_js as js;
use nekko_workspace::skills::parse_skill_markdown;
use regress::Regex;
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet, hash_map::Entry};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

pub const CHANNELS: &[&str] =
    &["skillSources:list", "skillSources:preview", "skillSources:fetch", "skillSources:search"];

/// `FETCH_TIMEOUT_MS`.
const FETCH_TIMEOUT: Duration = Duration::from_secs(10);
/// A SKILL.md larger than this is refused (same limit as imported skills).
pub const MAX_REMOTE_SKILL_BYTES: usize = 256 * 1024;
/// Most extra files one skill may install, and the most text it may carry in all.
const MAX_INSTALL_FILES: usize = 100;
const MAX_INSTALL_BYTES: usize = 1024 * 1024;
/// Skills listed per shelf, at most.
const MAX_PER_SOURCE: usize = 200;

const API_BASE: &str = "https://api.github.com";
const RAW_BASE: &str = "https://raw.githubusercontent.com";

/// Why a proprietary skill is shown but not installable (`PROPRIETARY_REASON`).
const PROPRIETARY_REASON: &str =
    "Its license reserves all rights, so Nekko Agent links to it instead of installing a copy.";

fn re(cell: &'static OnceLock<Regex>, src: &str, flags: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::with_flags(src, flags).expect("skill source pattern compiles"))
}

/// `${v}` of a field that may be missing (`undefined`).
fn tpl(v: Option<&Value>) -> String {
    v.map_or_else(|| "undefined".into(), js::display)
}

/// `${v ?? ''}`.
fn tpl_or_empty(v: Option<&Value>) -> String {
    if js::nullish(v) { String::new() } else { tpl(v) }
}

/// The TypeError reading a property of `null` / `undefined` throws.
fn read_error(of: Option<&Value>, prop: &str) -> String {
    let what = if of.is_none() { "undefined" } else { "null" };
    format!("Cannot read properties of {what} (reading '{prop}')")
}

/// A value a string method is called on: `name.method(...)` throws unless it
/// is a string.
fn as_text<'a>(v: Option<&'a Value>, name: &str, method: &str) -> Result<&'a str, String> {
    match v {
        Some(Value::String(s)) => Ok(s),
        None | Some(Value::Null) => Err(read_error(v, method)),
        Some(_) => Err(format!("{name}.{method} is not a function")),
    }
}

/// The skill-sources channels (their cache lives in the data directory);
/// `None` for any other channel.
pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Option<Result<Value, String>> {
    if !CHANNELS.contains(&channel) {
        return None;
    }
    // Settings > Skills is the active profile's.
    let dir = ctx.profiles.active_stores().1.scope.dir().to_path_buf();
    let settings = crate::settings::current(ctx).await;
    let gh = Gh::new(API_BASE, RAW_BASE, github_token(&settings, |k| std::env::var(k).ok()));
    let arg = args.first();
    // host.ts passes the preview input and the search query as `String(x ?? '')`.
    let text = || if js::nullish(arg) { String::new() } else { tpl(arg) };
    Some(match channel {
        "skillSources:list" => {
            list_skill_sources(&gh, &dir, DATA_BASE, arg.unwrap_or(&Value::Null), &skill_sources(&settings)).await
        }
        "skillSources:preview" => preview_skill_url(&gh, &text()).await,
        "skillSources:fetch" => fetch_remote_skill(&gh, arg).await,
        _ => search_skills(&gh, &text()).await,
    })
}

/// `skillSources(settings)`: `settings.skillSources`, else the defaults.
fn skill_sources(settings: &Value) -> Value {
    match settings.get("skillSources") {
        Some(v) if !v.is_null() => v.clone(),
        _ => Value::Array(
            DEFAULT_SHELVES
                .iter()
                .map(|(repo, label, path)| json!({ "repo": repo, "label": label, "path": path }))
                .collect(),
        ),
    }
}

/// `githubToken()`: a connected GitHub connector's token, else `GH_TOKEN`,
/// else `GITHUB_TOKEN`.
fn github_token(settings: &Value, env: impl Fn(&str) -> Option<String>) -> Option<String> {
    let conn = settings.get("connectors").and_then(Value::as_array).and_then(|cs| {
        cs.iter().find(|c| {
            c.get("kind").and_then(Value::as_str) == Some("github")
                && js::truthy(c.get("connected"))
                && js::truthy(c.get("token"))
        })
    });
    let non_empty = |s: String| (!s.is_empty()).then_some(s);
    conn.and_then(|c| c.get("token"))
        .map(js::display)
        .and_then(non_empty)
        .or_else(|| env("GH_TOKEN").and_then(non_empty))
        .or_else(|| env("GITHUB_TOKEN").and_then(non_empty))
}

/// `apiError(status, authed)`.
fn api_error(status: u16, authed: bool) -> String {
    match status {
        404 => "Not found on GitHub (a private repository needs a GitHub token in Connectors).".into(),
        401 => "GitHub rejected the token. Reconnect GitHub in Connectors.".into(),
        403 | 429 if authed => "GitHub rate limit reached. Try again later.".into(),
        403 | 429 => {
            "GitHub rate limit reached (60 requests an hour without a token). Connect GitHub in Connectors to raise it."
                .into()
        }
        s => format!("GitHub request failed ({s})."),
    }
}

/// What `fetch` rejects with: undici's `fetch failed`, or the timeout signal's reason.
fn fetch_error(e: nekko_net::Error) -> String {
    if e.is_blocked() {
        e.to_string()
    } else if e.is_timeout() {
        "The operation was aborted due to timeout".into()
    } else {
        "fetch failed".into()
    }
}

/// GitHub's REST API and raw file host (`ctx(deps)`'s `api` and `raw`).
/// Tests point both at a loopback server.
pub struct Gh {
    http: reqwest::Client,
    api_base: String,
    raw_base: String,
    token: Option<String>,
}

impl Gh {
    pub fn new(api_base: &str, raw_base: &str, token: Option<String>) -> Self {
        Self {
            // Node's fetch ignores proxy settings; so does this.
            http: reqwest::Client::builder().timeout(FETCH_TIMEOUT).no_proxy().build().unwrap_or_default(),
            api_base: api_base.trim_end_matches('/').into(),
            raw_base: raw_base.trim_end_matches('/').into(),
            token,
        }
    }

    /// `api(path)`: the JSON of a GitHub API call, or the error a failed one throws.
    async fn api(&self, path: &str) -> Result<Value, String> {
        let mut req = self
            .http
            .get(format!("{}/{path}", self.api_base))
            .header("Accept", "application/vnd.github+json")
            .header("User-Agent", "nekko-agent");
        if let Some(t) = &self.token {
            req = req.header("Authorization", format!("Bearer {t}"));
        }
        let res = nekko_net::send("skill-sources", req).await.map_err(fetch_error)?;
        if !res.status().is_success() {
            return Err(api_error(res.status().as_u16(), self.token.is_some()));
        }
        let text = js::decode_text(&res.bytes().await.map_err(|e| fetch_error(nekko_net::Error::Http(e)))?);
        // `res.json()`; V8's wording for an empty body, serde's otherwise.
        serde_json::from_str::<Value>(&text)
            .map(js::js_order)
            .map_err(|e| if js::trim(&text).is_empty() { "Unexpected end of JSON input".into() } else { e.to_string() })
    }

    /// `raw(githubRawUrl(repo, ref, file))`, with every caller's
    /// `.catch(() => null)`: the file's text, or `None`.
    async fn raw(&self, repo: &str, r#ref: &str, file: &str) -> Option<String> {
        let res = nekko_net::send("skill-sources", self.http.get(raw_url_at(&self.raw_base, repo, r#ref, file)))
            .await
            .ok()?;
        if !res.status().is_success() {
            return None;
        }
        Some(js::decode_text(&res.bytes().await.ok()?))
    }
}

// --- shared helpers (packages/shared/src/skill-sources.ts) ---

/// `SKILL_NAME_RE` (`/^[a-z0-9._-]+$/i`).
fn valid_skill_name(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

/// `normalizeRepo(raw)`: validate and normalise `owner/repo`.
pub fn normalize_repo(raw: &str) -> Option<String> {
    let t = js::trim(raw);
    let t = t.strip_suffix(".git").unwrap_or(t);
    let parts: Vec<&str> = t.split('/').collect();
    let part_ok = |p: &&str| {
        !p.is_empty() && p.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b)) && *p != "." && *p != ".."
    };
    (parts.len() == 2 && parts.iter().all(part_ok)).then(|| format!("{}/{}", parts[0], parts[1]))
}

/// `decodeURIComponent(s)`, throwing `URI malformed` where JavaScript does.
fn decode_uri_component(s: &str) -> Result<String, String> {
    const MALFORMED: &str = "URI malformed";
    let b = s.as_bytes();
    let digit = |c: u8| (c as char).to_digit(16).map(|d| d as u8);
    // The byte a `%XX` at `i` stands for.
    let hex = |i: usize| -> Result<u8, String> {
        match b.get(i..i + 3) {
            Some([b'%', h, l]) => match (digit(*h), digit(*l)) {
                (Some(h), Some(l)) => Ok(h * 16 + l),
                _ => Err(MALFORMED.into()),
            },
            _ => Err(MALFORMED.into()),
        }
    };
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] != b'%' {
            // Copy the whole (possibly multi-byte) character.
            let ch = s[i..].chars().next().unwrap_or_default();
            out.push(ch);
            i += ch.len_utf8();
            continue;
        }
        let first = hex(i)?;
        i += 3;
        if first < 0x80 {
            out.push(first as char);
            continue;
        }
        let n = match first {
            0xC0..=0xDF => 2,
            0xE0..=0xEF => 3,
            0xF0..=0xF7 => 4,
            _ => return Err(MALFORMED.into()),
        };
        let mut bytes = vec![first];
        for _ in 1..n {
            let c = hex(i)?;
            if c & 0xC0 != 0x80 {
                return Err(MALFORMED.into());
            }
            bytes.push(c);
            i += 3;
        }
        // Overlong forms, surrogates and code points past U+10FFFF are refused, as in JavaScript.
        out.push_str(std::str::from_utf8(&bytes).map_err(|_| MALFORMED)?);
    }
    Ok(out)
}

/// `cleanPath(p)`: a folder path inside a repo, without leading or trailing
/// slashes, refusing `..`; throws (as `decodeURIComponent` does) on a bad escape.
fn clean_path(p: &str) -> Result<Option<String>, String> {
    let parts = p.split('/').filter(|s| !s.is_empty()).map(decode_uri_component).collect::<Result<Vec<_>, _>>()?;
    if parts.iter().any(|s| s == ".." || s == "." || s.contains('\\')) {
        return Ok(None);
    }
    Ok(Some(parts.join("/")))
}

/// What a pasted GitHub location points at (`GitHubLocation`).
#[derive(Debug, PartialEq)]
pub struct GitHubLocation {
    pub repo: String,
    pub r#ref: Option<String>,
    /// Folder inside the repo ('' = root). A pasted SKILL.md path resolves to its folder.
    pub path: String,
}

/// `parseGitHubLocation(input)`: `owner/repo`, a github.com repo/tree/blob
/// URL, or a raw.githubusercontent.com SKILL.md URL. `Err` where the TS throws
/// (a malformed percent escape in the path).
pub fn parse_github_location(input: &str) -> Result<Option<GitHubLocation>, String> {
    let raw = js::trim(input);
    if raw.is_empty() {
        return Ok(None);
    }
    if let Some(short) = normalize_repo(raw).filter(|_| !raw.contains(':')) {
        return Ok(Some(GitHubLocation { repo: short, r#ref: None, path: String::new() }));
    }

    // `new URL` resolves `..` segments, which can silently turn a pasted link
    // into a different repository. Refuse dot segments (plain or encoded) first.
    let mut raw_path = raw.find("://").map_or(raw, |i| &raw[i + 3..]);
    if let Some(cut) = raw_path.find(['?', '#']) {
        raw_path = &raw_path[..cut];
    }
    const DOT: &[&str] = &[".", "..", "%2e", "%2e%2e", ".%2e", "%2e."];
    if raw_path.split('/').any(|p| DOT.contains(&p.to_lowercase().as_str())) {
        return Ok(None);
    }

    let has_scheme = raw.len() >= 7 && raw[..7].eq_ignore_ascii_case("http://")
        || raw.len() >= 8 && raw[..8].eq_ignore_ascii_case("https://");
    let full = if has_scheme { raw.to_string() } else { format!("https://{raw}") };
    let Ok(url) = url::Url::parse(&full) else { return Ok(None) };
    let seg: Vec<&str> = url.path().split('/').filter(|s| !s.is_empty()).collect();
    let strip_skill_md = |parts: &[&str]| -> String {
        let keep = match parts.last() {
            Some(l) if l.eq_ignore_ascii_case("skill.md") => &parts[..parts.len() - 1],
            _ => parts,
        };
        keep.join("/")
    };
    let host = url.host_str().unwrap_or_default();

    if host == "raw.githubusercontent.com" {
        if seg.len() < 3 {
            return Ok(None);
        }
        let repo = normalize_repo(&format!("{}/{}", seg[0], seg[1]));
        // raw URLs may carry refs/heads/<branch>.
        let mut rest = &seg[2..];
        let mut r#ref = rest[0];
        if rest[0] == "refs" && rest.get(1) == Some(&"heads") && rest.get(2).is_some() {
            r#ref = rest[2];
            rest = &rest[3..];
        } else {
            rest = &rest[1..];
        }
        let path = clean_path(&strip_skill_md(rest))?;
        return Ok(match (repo, path) {
            (Some(repo), Some(path)) => Some(GitHubLocation { repo, r#ref: Some(r#ref.into()), path }),
            _ => None,
        });
    }

    if host != "github.com" && host != "www.github.com" {
        return Ok(None);
    }
    if seg.len() < 2 {
        return Ok(None);
    }
    let Some(repo) = normalize_repo(&format!("{}/{}", seg[0], seg[1])) else { return Ok(None) };
    if seg.len() == 2 {
        return Ok(Some(GitHubLocation { repo, r#ref: None, path: String::new() }));
    }
    if (seg[2] == "tree" || seg[2] == "blob") && seg.len() > 3 {
        let path = clean_path(&strip_skill_md(&seg[4..]))?;
        return Ok(path.map(|path| GitHubLocation { repo, r#ref: Some(seg[3].into()), path }));
    }
    Ok(Some(GitHubLocation { repo, r#ref: None, path: String::new() }))
}

/// `slugify(s)`: lowercase kebab id fragment.
fn slugify(s: &str) -> String {
    s.to_lowercase()
        .split(|c: char| !c.is_ascii_lowercase() && !c.is_ascii_digit())
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join("-")
}

/// `remoteSkillId(repo, path)`: `gh-<owner>-<repo>-<folder>`.
pub fn remote_skill_id(repo: &str, path: &str) -> String {
    let folder = path.split('/').rfind(|p| !p.is_empty()).unwrap_or_default();
    let folder = slugify(folder);
    let folder = if folder.is_empty() { "root".to_string() } else { folder };
    ["gh".to_string(), slugify(&repo.replacen('/', "-", 1)), folder].join("-")
}

fn encode_parts(path: &str) -> String {
    path.split('/').map(enc).collect::<Vec<_>>().join("/")
}

/// `githubTreeUrl(repo, ref, path)`: github.com page for a folder.
pub fn github_tree_url(repo: &str, r#ref: &str, path: &str) -> String {
    let tail = if path.is_empty() { String::new() } else { format!("/{}", encode_parts(path)) };
    format!("https://github.com/{repo}/tree/{}{tail}", enc(r#ref))
}

/// `githubRawUrl(repo, ref, file)` on another raw host (tests).
fn raw_url_at(base: &str, repo: &str, r#ref: &str, file: &str) -> String {
    format!("{base}/{repo}/{}/{}", enc(r#ref), encode_parts(file))
}

/// `classifyLicenseText(text)`: `(label, proprietary)`; proprietary when it
/// reserves all rights and grants no recognised open license.
pub fn classify_license_text(text: &str) -> (&'static str, bool) {
    static OPEN: OnceLock<Regex> = OnceLock::new();
    static RESERVED: OnceLock<Regex> = OnceLock::new();
    let open = re(
        &OPEN,
        r"\b(MIT License|Apache License|BSD|Mozilla Public License|GNU (?:Affero |Lesser )?General Public License|ISC License|The Unlicense|Creative Commons|CC0|CC BY)\b|Permission is hereby granted, free of charge",
        "i",
    );
    if let Some(m) = open.find(text) {
        let t = text[m.range()].to_lowercase();
        let label = if t.contains("apache") {
            "Apache-2.0"
        } else if t.contains("mit") || t.starts_with("permission is hereby") {
            "MIT"
        } else if t.contains("bsd") {
            "BSD"
        } else if t.contains("mozilla") {
            "MPL-2.0"
        } else if t.contains("general public") {
            "GPL"
        } else if t.contains("isc") {
            "ISC"
        } else if t.contains("unlicense") {
            "Unlicense"
        } else {
            "CC"
        };
        return (label, false);
    }
    if re(&RESERVED, "all rights reserved", "i").find(text).is_some() {
        return ("proprietary", true);
    }
    ("custom", false)
}

/// `remoteCategory(name, description)`: a best guess from the skill's words.
fn remote_category(name: &str, description: &str) -> &'static str {
    static QUALITY: OnceLock<Regex> = OnceLock::new();
    static DELIVERY: OnceLock<Regex> = OnceLock::new();
    static PLANNING: OnceLock<Regex> = OnceLock::new();
    let t = format!("{name} {description}").to_lowercase();
    if re(&QUALITY, "review|debug|test|lint|security|refactor|quality|simplif|bug", "").find(&t).is_some() {
        return "Code quality";
    }
    if re(&DELIVERY, r"release|commit|deploy|ship|changelog|branch|pull request|ci\b|cd\b", "").find(&t).is_some() {
        return "Delivery";
    }
    if re(&PLANNING, "plan|research|brainstorm|design|spec|architect|idea", "").find(&t).is_some() {
        return "Research & planning";
    }
    "Automation"
}

/// The GitHub owner that publishes Nekko Labs' own skills (`nekko-labs/vaizer`).
const NEKKO_LABS_OWNER: &str = "nekko-labs";

/// Who a remote skill is credited to: Nekko Labs for our repo, else the repo owner.
fn remote_author(repo: &str) -> String {
    let owner = repo.split('/').next().unwrap_or_default();
    if owner == NEKKO_LABS_OWNER { "Nekko Labs".to_string() } else { owner.to_string() }
}

/// `remoteToMarketSkill(r, skillMd)` with the SKILL.md (so its parse), key
/// order as the TS object literal, `undefined` fields left out.
fn remote_to_market_skill(r: &Map<String, Value>, md: &str, description: Option<String>, body: String) -> Value {
    let description = description.map(Value::String).or_else(|| r.get("description").cloned());
    let name = r.get("name");
    let mut m = Map::new();
    let put = |m: &mut Map<String, Value>, k: &str, v: Option<&Value>| {
        if let Some(v) = v {
            m.insert(k.into(), v.clone());
        }
    };
    put(&mut m, "id", r.get("id"));
    put(&mut m, "name", name);
    put(&mut m, "description", description.as_ref());
    let repo = r.get("repo").map(js::display).unwrap_or_default();
    m.insert("author".into(), json!(remote_author(&repo)));
    m.insert("source".into(), json!("github"));
    let nekko = repo.split('/').next() == Some(NEKKO_LABS_OWNER);
    m.insert("tier".into(), json!(if nekko { "nekko-official" } else { "community" }));
    m.insert("category".into(), json!(remote_category(&tpl(name), &tpl(description.as_ref()))));
    put(&mut m, "url", r.get("sourceUrl"));
    put(&mut m, "stars", r.get("stars"));
    m.insert("template".into(), json!(format!("Use the {} skill. {}\n\n", tpl(name), tpl(description.as_ref()))));
    // `parsed.body || description`: the caller refused an empty body.
    m.insert("instructions".into(), json!(body));
    m.insert("markdown".into(), json!(md));
    let mut remote = Map::new();
    put(&mut remote, "repo", r.get("repo"));
    put(&mut remote, "ref", r.get("ref"));
    put(&mut remote, "path", r.get("path"));
    m.insert("remote".into(), Value::Object(remote));
    put(&mut m, "license", r.get("license"));
    put(&mut m, "blocked", r.get("blocked"));
    put(&mut m, "extraFiles", r.get("extraFiles"));
    Value::Object(m)
}

/// `p.replace(/\/?SKILL\.md$/, '')`.
fn strip_skill_md(p: &str) -> &str {
    match p.strip_suffix("SKILL.md") {
        Some(rest) => rest.strip_suffix('/').unwrap_or(rest),
        None => p,
    }
}

// --- cache ---

/// `cacheFile(dir)`: `skill-sources.json`, its directory made first.
fn cache_file(dir: &Path) -> Result<PathBuf, String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    Ok(dir.join("skill-sources.json"))
}

/// `readCache(dir)`: the cached shelves by `keyOf`, `{}` when missing or unreadable.
fn read_cache(dir: &Path) -> Map<String, Value> {
    let Ok(file) = cache_file(dir) else { return Map::new() };
    let Ok(bytes) = std::fs::read(file) else { return Map::new() };
    match serde_json::from_str::<Value>(&String::from_utf8_lossy(&bytes)).map(js::js_order) {
        Ok(Value::Object(m)) => m,
        _ => Map::new(),
    }
}

/// `writeCache(cache, dir)`: `JSON.stringify(cache, null, 2)`.
fn write_cache(cache: &Map<String, Value>, dir: &Path) -> Result<(), String> {
    let text = js::stringify_pretty(&Value::Object(cache.clone()), "  ");
    std::fs::write(cache_file(dir)?, text).map_err(|e| e.to_string())
}

/// `keyOf(source)`: `${repo}@${ref ?? ''}:${path ?? ''}`.
fn key_of(source: &Value) -> Result<String, String> {
    if source.is_null() {
        return Err(read_error(Some(source), "repo"));
    }
    Ok(format!("{}@{}:{}", tpl(source.get("repo")), tpl_or_empty(source.get("ref")), tpl_or_empty(source.get("path"))))
}

// --- listing ---

/// What `scanRepo` found.
struct Scan {
    branch: Value,
    stars: Option<Value>,
    spdx: Option<String>,
    folders: Vec<String>,
    files: HashSet<String>,
    /// Blobs the tree marks executable (mode 100755) or as symlinks (120000).
    executables: HashSet<String>,
    more: bool,
}

/// `scanRepo(c, repo, ref, under)`: repo metadata and every SKILL.md folder in
/// its tree (under `under`).
async fn scan_repo(gh: &Gh, repo: &str, r#ref: Option<&Value>, under: &Value) -> Result<Scan, String> {
    let meta = gh.api(&format!("repos/{repo}")).await?;
    if meta.is_null() {
        return Err(read_error(Some(&meta), "default_branch"));
    }
    let branch = match r#ref {
        Some(r) if js::truthy(Some(r)) => r.clone(),
        _ => {
            let b = meta.get("default_branch").filter(|b| js::truthy(Some(b)));
            json!(b.map_or_else(|| "main".to_string(), js::display))
        }
    };
    let Tree { folders, files, executables, more } = read_tree(gh, repo, &js::display(&branch), under).await?;
    let spdx = meta
        .get("license")
        .and_then(|l| l.get("spdx_id"))
        .filter(|id| js::truthy(Some(id)) && id.as_str() != Some("NOASSERTION"))
        .map(js::display);
    Ok(Scan {
        branch,
        stars: meta.get("stargazers_count").filter(|s| s.is_number()).cloned(),
        spdx,
        folders,
        files,
        executables,
        more,
    })
}

/// A repository's files at one branch or commit.
struct Tree {
    folders: Vec<String>,
    files: HashSet<String>,
    executables: HashSet<String>,
    /// The repository has skills beyond `folders`: past the cap, or in a tree too large for GitHub to send whole.
    more: bool,
}

async fn read_tree(gh: &Gh, repo: &str, at: &str, under: &Value) -> Result<Tree, String> {
    let tree = gh.api(&format!("repos/{repo}/git/trees/{}?recursive=1", enc(at))).await?;
    if tree.is_null() {
        return Err(read_error(Some(&tree), "tree"));
    }
    let entries: &[Value] = tree.get("tree").and_then(Value::as_array).map_or(&[], Vec::as_slice);
    let blobs: Vec<&str> = entries
        .iter()
        .filter(|e| e.get("type").and_then(Value::as_str) == Some("blob"))
        .filter_map(|e| e.get("path").and_then(Value::as_str))
        .collect();
    let executables: HashSet<String> = entries
        .iter()
        .filter(|e| e.get("type").and_then(Value::as_str) == Some("blob"))
        .filter(|e| matches!(e.get("mode").and_then(Value::as_str), Some("100755" | "120000")))
        .filter_map(|e| e.get("path").and_then(Value::as_str).map(str::to_string))
        .collect();
    let scoped = js::truthy(Some(under));
    let prefix = if scoped { format!("{}/", js::display(under)) } else { String::new() };
    let in_scope = |p: &str| !scoped || under.as_str() == Some(p) || p.starts_with(&prefix);
    let found = blobs
        .iter()
        .filter(|p| (**p == "SKILL.md" || p.ends_with("/SKILL.md")) && in_scope(p))
        .map(|p| strip_skill_md(p).to_string());
    let mut folders = one_per_skill(repo, found);
    let more = folders.len() > MAX_PER_SOURCE || tree.get("truncated") == Some(&Value::Bool(true));
    folders.truncate(MAX_PER_SOURCE);
    Ok(Tree { folders, files: blobs.into_iter().map(str::to_string).collect(), executables, more })
}

/// One folder per skill id, in the order first seen. Repositories keep copies of a skill for several
/// agents (`.claude/skills/x`, `.agents/skills/x`), and copies share an id, so only one can be picked or
/// installed: a folder outside the hidden directories, else the first.
fn one_per_skill(repo: &str, found: impl Iterator<Item = String>) -> Vec<String> {
    let hidden = |f: &str| f.split('/').any(|p| p.starts_with('.'));
    let mut at: HashMap<String, usize> = HashMap::new();
    let mut folders: Vec<String> = Vec::new();
    for folder in found {
        match at.entry(remote_skill_id(repo, &folder)) {
            Entry::Vacant(slot) => {
                slot.insert(folders.len());
                folders.push(folder);
            }
            Entry::Occupied(slot) => {
                let kept = &mut folders[*slot.get()];
                if hidden(kept) && !hidden(&folder) {
                    *kept = folder;
                }
            }
        }
    }
    folders
}

/// The commit a branch, tag or commit names now; `None` when GitHub doesn't say.
async fn commit_of(gh: &Gh, repo: &str, at: &str) -> Option<String> {
    let commit = gh.api(&format!("repos/{repo}/commits/{}", enc(at))).await.ok()?;
    let sha = commit.get("sha")?.as_str()?;
    (sha.len() == 40 && sha.bytes().all(|b| b.is_ascii_hexdigit())).then(|| sha.to_string())
}

/// `folderLicense(...)`: a skill folder's own LICENSE file wins over the repo's.
async fn folder_license(
    gh: &Gh,
    repo: &str,
    branch: &str,
    folder: &str,
    files: &HashSet<String>,
    repo_license: Option<&str>,
) -> (String, bool) {
    let own = ["LICENSE", "LICENSE.txt", "LICENSE.md"]
        .iter()
        .map(|f| if folder.is_empty() { (*f).to_string() } else { format!("{folder}/{f}") })
        .find(|f| files.contains(f));
    let Some(own) = own else {
        return match repo_license.filter(|l| !l.is_empty()) {
            Some(l) => (l.to_string(), false),
            None => ("none declared".into(), false),
        };
    };
    match gh.raw(repo, branch, &own).await.filter(|t| !t.is_empty()) {
        Some(text) => {
            let (label, proprietary) = classify_license_text(&text);
            (label.to_string(), proprietary)
        }
        None => (repo_license.unwrap_or("unknown").to_string(), false),
    }
}

/// One shelf as `listRepo` returns it.
struct Listing {
    skills: Vec<Value>,
    stars: Option<Value>,
    license: Option<String>,
    more: bool,
}

/// The files under a skill folder, relative to it (SKILL.md included), for the
/// file list on the Marketplace. Capped so a skill at a repo root stays small.
const MAX_FOLDER_FILES: usize = 200;
/// Code Nekko can copy as text. A skill with one of these runs code, so it is Full access.
const CODE_EXTENSIONS: &[&str] =
    &["py", "sh", "bash", "zsh", "js", "mjs", "cjs", "ts", "rb", "pl", "lua", "go", "rs", "ps1"];

/// What a skill folder holds beyond SKILL.md: its level, and the files that are not plain documents.
pub struct FolderFiles {
    /// `mod` or `full`. Full when any file runs code, is executable, or is a type Nekko does not know.
    pub level: &'static str,
    /// Files beside SKILL.md and its licence, relative to the folder.
    pub extra: Vec<String>,
    /// Extra files that cannot be copied as text (images, binaries, unknown types): the skill cannot be installed.
    pub uncopyable: Vec<String>,
}

/// The level of one skill folder, from every file under it. `folder` is '' for the repo root,
/// where the folder is the whole repository and nothing beside SKILL.md is counted (as before).
pub fn folder_files_level(folder: &str, all: &HashSet<String>, executables: &HashSet<String>) -> FolderFiles {
    let mut out = FolderFiles { level: "mod", extra: Vec::new(), uncopyable: Vec::new() };
    if folder.is_empty() {
        return out;
    }
    let dir = format!("{folder}/");
    let skill_md = format!("{folder}/SKILL.md");
    let mut paths: Vec<&String> = all.iter().filter(|f| f.starts_with(&dir) && **f != skill_md).collect();
    paths.sort();
    for full_path in paths {
        let rel = &full_path[dir.len()..];
        let name = rel.rsplit('/').next().unwrap_or(rel);
        if name == "LICENSE" || name == "LICENSE.txt" || name == "LICENSE.md" {
            continue;
        }
        let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
        let is_doc = nekko_plugins::skill_files::is_document(name);
        let is_code = CODE_EXTENSIONS.contains(&ext.as_str());
        if executables.contains(full_path) || is_code || !is_doc {
            out.level = "full";
        }
        if !is_doc && !is_code {
            out.uncopyable.push(rel.to_string());
        }
        out.extra.push(rel.to_string());
    }
    out
}

fn folder_files(all: &std::collections::HashSet<String>, folder: &str) -> Vec<String> {
    let dir = if folder.is_empty() { String::new() } else { format!("{folder}/") };
    let mut files: Vec<String> =
        all.iter().filter_map(|f| f.strip_prefix(dir.as_str())).filter(|f| !f.is_empty()).map(str::to_string).collect();
    // The blob set is unordered; sort so the list (and its cap) is the same on every read.
    files.sort();
    files.truncate(MAX_FOLDER_FILES);
    files
}

/// How many skills of one repository are read at the same time.
const READS_AT_ONCE: usize = 12;

/// `listRepo(c, source)`: one shelf's entries, in the repository's order. Names
/// and descriptions come from each SKILL.md's frontmatter, so every listed skill
/// costs one raw fetch (not counted against the API limit), a few at a time.
async fn list_repo(gh: &Gh, repo: &str, r#ref: Option<&Value>, under: &Value) -> Result<Listing, String> {
    let scan = scan_repo(gh, repo, r#ref, under).await?;
    let reads: Vec<_> = scan.folders.iter().map(|folder| list_skill(gh, repo, &scan, folder)).collect();
    let skills = stream::iter(reads).buffered(READS_AT_ONCE).filter_map(std::future::ready).collect().await;
    Ok(Listing { skills, stars: scan.stars, license: scan.spdx, more: scan.more })
}

/// One skill folder as a listing shows it; `None` when its SKILL.md cannot be read or names no valid skill.
async fn list_skill(gh: &Gh, repo: &str, scan: &Scan, folder: &str) -> Option<Value> {
    let branch = js::display(&scan.branch);
    let file = if folder.is_empty() { "SKILL.md".to_string() } else { format!("{folder}/SKILL.md") };
    let md = gh.raw(repo, &branch, &file).await.filter(|m| !m.is_empty())?;
    let (name, description, _) = parse_skill_markdown(&md);
    // `folder.split('/').pop()` is never undefined, so the repo-name fallback never runs.
    let name = name.unwrap_or_else(|| folder.rsplit('/').next().unwrap_or_default().to_string());
    if !valid_skill_name(&name) {
        return None;
    }
    let (license, proprietary) = folder_license(gh, repo, &branch, folder, &scan.files, scan.spdx.as_deref()).await;
    let ff = folder_files_level(folder, &scan.files, &scan.executables);
    let mut s = Map::new();
    s.insert("id".into(), json!(remote_skill_id(repo, folder)));
    s.insert("name".into(), json!(name));
    s.insert("description".into(), json!(description.unwrap_or_default()));
    s.insert("repo".into(), json!(repo));
    s.insert("ref".into(), scan.branch.clone());
    s.insert("path".into(), json!(folder));
    s.insert("sourceUrl".into(), json!(github_tree_url(repo, &branch, folder)));
    s.insert("license".into(), json!(license));
    if proprietary {
        s.insert("blocked".into(), json!(PROPRIETARY_REASON));
    }
    s.insert("extraFiles".into(), json!(!ff.extra.is_empty()));
    s.insert("level".into(), json!(ff.level));
    s.insert("files".into(), json!(folder_files(&scan.files, folder)));
    if let Some(stars) = &scan.stars {
        s.insert("stars".into(), stars.clone());
    }
    Some(Value::Object(s))
}

/// `listSkillSources(refresh)`: every configured shelf. A default shelf comes
/// from the daily index (`shelves_base`), one download for all of them, and
/// refreshing it refreshes that file. Any other shelf, without `refresh`, never
/// touches the network: it comes from the cache (`cached`) or is empty (`none`)
/// until the user loads it. `refresh` re-fetches either one repo (its
/// `owner/repo`) or all of them (`true`).
async fn list_skill_sources(
    gh: &Gh,
    dir: &Path,
    shelves_base: &str,
    refresh: &Value,
    sources: &Value,
) -> Result<Value, String> {
    let mut cache = read_cache(dir);
    let Some(sources) = sources.as_array() else { return Err("sources is not iterable".into()) };
    let fetch = js::truthy(Some(refresh));
    let index_refresh = fetch
        && (*refresh == Value::Bool(true)
            || (refresh.is_string()
                && sources.iter().any(|s| skill_shelves::is_default(s) && s.get("repo") == Some(refresh))));
    let index = if sources.iter().any(skill_shelves::is_default) {
        skill_shelves::load(dir, shelves_base, index_refresh).await
    } else {
        Value::Null
    };
    let mut out = Vec::new();
    let mut dirty = false;
    for source in sources {
        let key = key_of(source)?;
        if skill_shelves::is_default(source) {
            out.push(skill_shelves::listing(source, &index));
            continue;
        }
        let cached = cache.get(&key).cloned();
        let cached_field = |k: &str| cached.as_ref().and_then(|c| c.get(k)).cloned();
        let wanted = *refresh == Value::Bool(true) || (refresh.is_string() && source.get("repo") == Some(refresh));
        if wanted && fetch {
            let under = js::coalesce(source.get("path"), None).cloned().unwrap_or(json!(""));
            let mut entry = Map::new();
            let mut item = Map::new();
            item.insert("source".into(), source.clone());
            match list_repo(gh, &tpl(source.get("repo")), source.get("ref"), &under).await {
                Ok(live) => {
                    entry.insert("skills".into(), Value::Array(live.skills));
                    if let Some(s) = live.stars {
                        entry.insert("stars".into(), s);
                    }
                    if let Some(l) = live.license {
                        entry.insert("license".into(), json!(l));
                    }
                    entry.insert("fetchedAt".into(), json!(nekko_js::now_ms()));
                    cache.insert(key, Value::Object(entry.clone()));
                    dirty = true;
                    item.extend(entry);
                    item.insert("state".into(), json!("live"));
                }
                Err(e) => {
                    let skills = js::coalesce(cached_field("skills").as_ref(), None).cloned().unwrap_or(json!([]));
                    item.insert("skills".into(), skills);
                    for k in ["stars", "license", "fetchedAt"] {
                        if let Some(v) = cached_field(k) {
                            item.insert(k.into(), v);
                        }
                    }
                    item.insert("state".into(), json!("error"));
                    item.insert("error".into(), json!(e));
                }
            }
            out.push(Value::Object(item));
            continue;
        }
        let mut item = Map::new();
        item.insert("source".into(), source.clone());
        match cached.filter(|c| js::truthy(Some(c))) {
            Some(c) => {
                js::spread_into(&mut item, &c);
                item.insert("state".into(), json!("cached"));
            }
            None => {
                item.insert("skills".into(), json!([]));
                item.insert("state".into(), json!("none"));
            }
        }
        out.push(Value::Object(item));
    }
    if dirty {
        write_cache(&cache, dir)?;
    }
    Ok(Value::Array(out))
}

/// `previewSkillUrl(input)`: what a pasted URL or `owner/repo` holds, one
/// skill (a SKILL.md folder) or every skill in the repo. Nothing is installed.
async fn preview_skill_url(gh: &Gh, input: &str) -> Result<Value, String> {
    let Some(loc) = parse_github_location(input)? else {
        return Ok(json!({
            "ok": false,
            "message": "Paste a GitHub URL (github.com/owner/repo/tree/\u{2026}/skill) or owner/repo.",
            "skills": [],
        }));
    };
    let r#ref = loc.r#ref.as_ref().map(|r| json!(r));
    Ok(match list_repo(gh, &loc.repo, r#ref.as_ref(), &json!(loc.path)).await {
        Ok(l) if l.skills.is_empty() => {
            let sub = if loc.path.is_empty() { String::new() } else { format!("/{}", loc.path) };
            json!({ "ok": false, "message": format!("No SKILL.md found in {}{sub}.", loc.repo), "repo": loc.repo, "skills": [] })
        }
        Ok(l) => {
            let mut found = json!({ "ok": true, "repo": loc.repo, "skills": l.skills });
            if let Some(stars) = l.stars {
                found["stars"] = stars;
            }
            if let Some(license) = l.license {
                found["license"] = json!(license);
            }
            if l.more {
                found["more"] = json!(true);
            }
            found
        }
        Err(e) => json!({ "ok": false, "message": e, "repo": loc.repo, "skills": [] }),
    })
}

fn fetch_failed(message: &str) -> Value {
    json!({ "ok": false, "message": message })
}

/// `fetchRemoteSkill(skill)`: the verbatim SKILL.md of a GitHub skill, as a
/// marketplace skill ready for `skill:install`. Refuses proprietary and
/// oversized skills.
async fn fetch_remote_skill(gh: &Gh, skill: Option<&Value>) -> Result<Value, String> {
    let skill = match skill {
        Some(s) if !s.is_null() => s,
        other => return Err(read_error(other, "blocked")),
    };
    if let Some(blocked) = skill.get("blocked").filter(|b| js::truthy(Some(b))) {
        return Ok(json!({ "ok": false, "message": blocked }));
    }
    let Some(repo) = normalize_repo(as_text(skill.get("repo"), "raw", "trim")?) else {
        return Ok(fetch_failed("Invalid skill location."));
    };
    let path = as_text(skill.get("path"), "skill.path", "split")?;
    if path.split('/').any(|p| p == "..") {
        return Ok(fetch_failed("Invalid skill location."));
    }
    if !valid_skill_name(&tpl(skill.get("name"))) {
        return Ok(fetch_failed("Invalid skill name."));
    }
    let file = if path.is_empty() { "SKILL.md".to_string() } else { format!("{path}/SKILL.md") };
    // Everything is read at one commit, so the files belong together and the install can say which they are.
    let named = skill.get("ref").filter(|r| js::truthy(Some(r))).map_or_else(|| "HEAD".to_string(), js::display);
    let commit = commit_of(gh, &repo, &named).await;
    let at = commit.clone().unwrap_or(named);
    let Some(md) = gh.raw(&repo, &at, &file).await.filter(|m| !js::trim(m).is_empty()) else {
        return Ok(fetch_failed("Could not download SKILL.md from GitHub."));
    };
    if md.len() > MAX_REMOTE_SKILL_BYTES {
        return Ok(fetch_failed("SKILL.md is larger than 256 KB."));
    }
    let (_, description, body) = parse_skill_markdown(&md);
    if body.is_empty() {
        return Ok(fetch_failed("SKILL.md has no instructions."));
    }
    // The folder as it is on GitHub now, not as the listing saw it.
    let tree = match read_tree(gh, &repo, &at, &json!(path)).await {
        Ok(tree) => tree,
        Err(e) => return Ok(fetch_failed(&e)),
    };
    let ff = folder_files_level(path, &tree.files, &tree.executables);
    if !ff.uncopyable.is_empty() {
        return Ok(fetch_failed(&format!(
            "This skill has files Nekko Agent cannot install yet: {}.",
            ff.uncopyable.join(", ")
        )));
    }
    if ff.extra.len() > MAX_INSTALL_FILES {
        return Ok(fetch_failed("This skill has too many files to install."));
    }
    let mut contents = Map::new();
    let mut total = 0usize;
    for rel in &ff.extra {
        let Some(text) = gh.raw(&repo, &at, &format!("{path}/{rel}")).await else {
            return Ok(fetch_failed(&format!("Could not download {rel} from GitHub.")));
        };
        total += text.len();
        if text.len() > MAX_REMOTE_SKILL_BYTES || total > MAX_INSTALL_BYTES {
            return Ok(fetch_failed("This skill's files are larger than Nekko Agent installs."));
        }
        contents.insert(rel.clone(), json!(text));
    }
    // `{ ...skill, id, repo }`: the skill is an object here (anything else has no `repo`).
    let mut r = match js::js_order(skill.clone()) {
        Value::Object(m) => m,
        _ => Map::new(),
    };
    r.insert("id".into(), json!(remote_skill_id(&repo, path)));
    r.insert("repo".into(), json!(repo));
    let mut market = remote_to_market_skill(&r, &md, description, body);
    if let Value::Object(m) = &mut market {
        m.insert("level".into(), json!(ff.level));
        m.insert("contents".into(), Value::Object(contents));
        if let (Some(sha), Some(remote)) = (commit, m.get_mut("remote").and_then(Value::as_object_mut)) {
            remote.insert("commit".into(), json!(sha));
        }
    }
    Ok(json!({ "ok": true, "skill": market }))
}

/// `res.items` when it is an array, else none; a `null` body throws.
fn items_of(res: &Value) -> Result<Vec<Value>, String> {
    if res.is_null() {
        return Err(read_error(Some(res), "items"));
    }
    Ok(res.get("items").and_then(Value::as_array).cloned().unwrap_or_default())
}

/// The code-search half of `searchSkills`: one skill per SKILL.md hit, deduped by id.
fn code_hits(res: &Value) -> Result<Vec<Value>, String> {
    let mut seen = HashSet::new();
    let mut skills = Vec::new();
    for item in items_of(res)? {
        if item.is_null() {
            return Err(read_error(Some(&item), "repository"));
        }
        let repository = item.get("repository");
        let full = js::coalesce(repository.and_then(|r| r.get("full_name")), None);
        let Some(repo) = normalize_repo(&tpl_or_empty(full)) else { continue };
        let raw_path = tpl_or_empty(item.get("path"));
        let path = strip_skill_md(&raw_path).to_string();
        let id = remote_skill_id(&repo, &path);
        if !seen.insert(id.clone()) {
            continue;
        }
        let last = path.rsplit('/').next().unwrap_or_default();
        let name = if last.is_empty() { repo.split('/').nth(1).unwrap_or_default() } else { last }.to_string();
        if !valid_skill_name(&name) {
            continue;
        }
        let branch = repository.and_then(|r| r.get("default_branch")).filter(|b| !b.is_null());
        let r#ref = branch.map_or_else(|| "HEAD".to_string(), js::display);
        let url = github_tree_url(&repo, &r#ref, &path);
        skills.push(json!({
            "id": id, "name": name, "description": "", "repo": repo, "ref": r#ref, "path": path, "sourceUrl": url,
        }));
    }
    Ok(skills)
}

/// The repository-search half of `searchSkills`: one hit per valid repo.
fn repo_hits(items: &[Value]) -> Result<Vec<Value>, String> {
    let mut repos = Vec::new();
    for r in items {
        if r.is_null() {
            return Err(read_error(Some(r), "full_name"));
        }
        let Some(repo) = normalize_repo(&tpl_or_empty(r.get("full_name"))) else { continue };
        let mut hit = Map::new();
        hit.insert("repo".into(), json!(repo));
        if let Some(d) = r.get("description").filter(|d| !d.is_null()) {
            hit.insert("description".into(), d.clone());
        }
        if let Some(s) = r.get("stargazers_count").filter(|s| s.is_number()) {
            hit.insert("stars".into(), s.clone());
        }
        hit.insert("url".into(), json!(format!("https://github.com/{repo}")));
        repos.push(Value::Object(hit));
    }
    Ok(repos)
}

/// `searchSkills(query)`: with a token, code search over SKILL.md files
/// (finds individual skills). Without one GitHub refuses code search, so this
/// searches repositories that look like skill collections instead and says
/// so. Shelves already loaded are filtered by the UI, not here.
async fn search_skills(gh: &Gh, query: &str) -> Result<Value, String> {
    let trimmed = js::trim(query);
    let q = js::slice16(trimmed, 120);
    if q.is_empty() {
        return Ok(json!({ "mode": "repos", "skills": [], "repos": [] }));
    }
    // `.slice(0, 120)` through a surrogate pair leaves half of it, which
    // `encodeURIComponent` refuses.
    if js::len16(trimmed) > 120 && js::len16(q) < 120 {
        return Err("URI malformed".into());
    }
    if gh.token.is_some() {
        let res = gh.api(&format!("search/code?q={}&per_page=30", enc(&format!("{q} filename:SKILL.md")))).await?;
        return Ok(json!({
            "mode": "code",
            "skills": code_hits(&res)?,
            "repos": [],
            "note": "Open a result to read its license and instructions before installing.",
        }));
    }
    let topic = enc(&format!("{q} in:name,description,topics topic:agent-skills"));
    let res = gh.api(&format!("search/repositories?q={topic}&sort=stars&per_page=20")).await?;
    let mut items = items_of(&res)?;
    if items.is_empty() {
        let broad_q = enc(&format!("{q} skills SKILL.md in:name,description,readme"));
        let broad = gh.api(&format!("search/repositories?q={broad_q}&sort=stars&per_page=20")).await?;
        items = items_of(&broad)?;
    }
    Ok(json!({
        "mode": "repos",
        "skills": [],
        "repos": repo_hits(&items)?,
        "note": "Searching repositories. Connect GitHub in Connectors to search inside SKILL.md files.",
    }))
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_folder_of_documents_is_mod_and_any_code_or_unknown_file_is_full() {
        let set = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<HashSet<String>>();
        let none = HashSet::new();
        let docs =
            set(&["skills/a/SKILL.md", "skills/a/reference.md", "skills/a/LICENSE.txt", "skills/a/notes/tips.txt"]);
        let f = folder_files_level("skills/a", &docs, &none);
        assert_eq!(f.level, "mod");
        assert_eq!(f.extra, vec!["notes/tips.txt", "reference.md"], "SKILL.md and the licence are not extra files");
        assert!(f.uncopyable.is_empty());

        let script = set(&["skills/a/SKILL.md", "skills/a/run.py"]);
        assert_eq!(folder_files_level("skills/a", &script, &none).level, "full", "a script runs code");
        assert!(folder_files_level("skills/a", &script, &none).uncopyable.is_empty(), "a script is copied as text");

        let exec = set(&["skills/a/SKILL.md", "skills/a/tool.md"]);
        let marked = set(&["skills/a/tool.md"]);
        assert_eq!(
            folder_files_level("skills/a", &exec, &marked).level,
            "full",
            "an executable bit is code, whatever the name"
        );

        let image = set(&["skills/a/SKILL.md", "skills/a/diagram.png"]);
        let f = folder_files_level("skills/a", &image, &none);
        assert_eq!(f.level, "full");
        assert_eq!(f.uncopyable, vec!["diagram.png"], "an image cannot be copied as text");

        let other = set(&["skills/a/SKILL.md", "skills/b/run.py"]);
        assert_eq!(folder_files_level("skills/a", &other, &none).level, "mod", "files of another folder do not count");
        assert_eq!(folder_files_level("", &other, &none).level, "mod", "the repo root keeps its old rule");
    }

    use super::*;
    use std::sync::Arc;

    fn loc(repo: &str, r#ref: Option<&str>, path: &str) -> Option<GitHubLocation> {
        Some(GitHubLocation { repo: repo.into(), r#ref: r#ref.map(str::to_string), path: path.into() })
    }

    #[test]
    fn normalizes_repos() {
        assert_eq!(normalize_repo(" obra/superpowers.git ").as_deref(), Some("obra/superpowers"));
        assert_eq!(normalize_repo("a/b/c"), None);
        assert_eq!(normalize_repo("a/.."), None);
        assert_eq!(normalize_repo("a/b c"), None);
        assert_eq!(normalize_repo("a/"), None);
    }

    #[test]
    fn parses_pasted_locations() {
        let p = |s: &str| parse_github_location(s).unwrap();
        assert_eq!(p("obra/superpowers"), loc("obra/superpowers", None, ""));
        assert_eq!(p("  "), None);
        assert_eq!(p("https://github.com/anthropics/skills"), loc("anthropics/skills", None, ""));
        assert_eq!(p("github.com/anthropics/skills/issues"), loc("anthropics/skills", None, ""));
        assert_eq!(
            p("https://github.com/anthropics/skills/tree/main/skills/pdf?x=1#y"),
            loc("anthropics/skills", Some("main"), "skills/pdf")
        );
        assert_eq!(p("https://www.github.com/o/r/blob/dev/a/SKILL.md"), loc("o/r", Some("dev"), "a"));
        assert_eq!(p("https://github.com/o/r/tree/main/my%20skill"), loc("o/r", Some("main"), "my skill"));
        assert_eq!(
            p("https://raw.githubusercontent.com/o/r/refs/heads/feat/x/SKILL.md"),
            loc("o/r", Some("feat"), "x")
        );
        assert_eq!(p("https://raw.githubusercontent.com/o/r/main/skill.md"), loc("o/r", Some("main"), ""));
        assert_eq!(p("https://raw.githubusercontent.com/o/r"), None);
        // Dot segments are refused before the URL parser can resolve them.
        assert_eq!(p("https://github.com/o/r/tree/main/../../x/y"), None);
        assert_eq!(p("https://github.com/o/r/tree/main/%2E%2E/y"), None);
        assert_eq!(p("https://github.com/o/r/tree/main/a%5Cb"), None);
        assert_eq!(p("https://gitlab.com/o/r"), None);
        assert_eq!(p("https://github.com/o"), None);
        // A bad escape throws, as decodeURIComponent does.
        assert_eq!(parse_github_location("https://github.com/o/r/tree/main/%E0%A4").unwrap_err(), "URI malformed");
    }

    #[test]
    fn decodes_uri_components_like_javascript() {
        assert_eq!(decode_uri_component("a%20b%C3%A9").unwrap(), "a b\u{e9}");
        assert_eq!(decode_uri_component("caf\u{e9}").unwrap(), "caf\u{e9}");
        for bad in ["%", "%2", "%zz", "%C3", "%C3%28", "%ED%A0%80", "%C0%80"] {
            assert!(decode_uri_component(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn lists_the_files_of_a_skill_folder() {
        let all: std::collections::HashSet<String> =
            ["skills/pdf/SKILL.md", "skills/pdf/scripts/merge.py", "skills/pdf/README.md", "skills/other/x.md"]
                .map(String::from)
                .into_iter()
                .collect();
        assert_eq!(folder_files(&all, "skills/pdf"), vec!["README.md", "SKILL.md", "scripts/merge.py"]);
        assert_eq!(folder_files(&all, "").len(), 4);
        assert!(folder_files(&all, "skills/missing").is_empty());
    }

    #[test]
    fn builds_ids_and_urls() {
        assert_eq!(remote_skill_id("anthropics/skills", "skills/pdf"), "gh-anthropics-skills-pdf");
        assert_eq!(remote_skill_id("Obra/Super.Powers", ""), "gh-obra-super-powers-root");
        assert_eq!(github_tree_url("o/r", "feat/x", "a b/c"), "https://github.com/o/r/tree/feat%2Fx/a%20b/c");
        assert_eq!(github_tree_url("o/r", "main", ""), "https://github.com/o/r/tree/main");
        assert_eq!(
            raw_url_at(RAW_BASE, "o/r", "main", "a b/SKILL.md"),
            "https://raw.githubusercontent.com/o/r/main/a%20b/SKILL.md"
        );
        assert_eq!(strip_skill_md("a/b/SKILL.md"), "a/b");
        assert_eq!(strip_skill_md("SKILL.md"), "");
        assert!(valid_skill_name("my-skill_1.0") && !valid_skill_name("") && !valid_skill_name("a b"));
    }

    #[test]
    fn classifies_licenses() {
        assert_eq!(classify_license_text("Apache License\nVersion 2.0"), ("Apache-2.0", false));
        assert_eq!(classify_license_text("Permission is hereby granted, free of charge, to any"), ("MIT", false));
        assert_eq!(classify_license_text("the mit license"), ("MIT", false));
        assert_eq!(classify_license_text("GNU Lesser General Public License"), ("GPL", false));
        assert_eq!(classify_license_text("CC0 1.0"), ("CC", false));
        assert_eq!(classify_license_text("(c) Anthropic. All Rights Reserved."), ("proprietary", true));
        assert_eq!(classify_license_text("Do what you like."), ("custom", false));
        // `\b` keeps a word that merely contains BSD from counting.
        assert_eq!(classify_license_text("XBSDX all rights reserved"), ("proprietary", true));
    }

    #[test]
    fn categorizes_remote_skills() {
        assert_eq!(remote_category("code-review", ""), "Code quality");
        assert_eq!(remote_category("x", "runs ci for you"), "Delivery");
        assert_eq!(remote_category("x", "circle"), "Automation");
        assert_eq!(remote_category("brainstorming", "ideas"), "Research & planning");
    }

    #[test]
    fn credits_nekko_labs_for_our_repo() {
        assert_eq!(remote_author("nekko-labs/vaizer"), "Nekko Labs");
        assert_eq!(remote_author("anthropics/skills"), "anthropics");
    }

    #[test]
    fn picks_the_github_token() {
        let settings = json!({ "connectors": [
            { "kind": "github", "connected": false, "token": "off" },
            { "kind": "github", "connected": true, "token": "conn" },
        ]});
        let env = |k: &str| (k == "GITHUB_TOKEN").then(|| "env".to_string());
        assert_eq!(github_token(&settings, env).as_deref(), Some("conn"));
        assert_eq!(github_token(&json!({}), env).as_deref(), Some("env"));
        let gh = |k: &str| match k {
            "GH_TOKEN" => Some(String::new()),
            "GITHUB_TOKEN" => Some("second".into()),
            _ => None,
        };
        assert_eq!(github_token(&Value::Null, gh).as_deref(), Some("second"));
        assert_eq!(github_token(&Value::Null, |_: &str| None), None);
    }

    #[test]
    fn shapes_search_results() {
        let res = json!({ "items": [
            { "path": "skills/pdf/SKILL.md", "repository": { "full_name": "o/r", "default_branch": "dev" } },
            { "path": "skills/pdf/SKILL.md", "repository": { "full_name": "o/r" } },
            { "path": "SKILL.md", "repository": { "full_name": "o/solo" } },
            { "path": "x/bad name/SKILL.md", "repository": { "full_name": "o/r" } },
            { "path": "a/SKILL.md", "repository": { "full_name": "not a repo" } },
        ]});
        assert_eq!(
            js::stringify(&Value::Array(code_hits(&res).unwrap())),
            r#"[{"id":"gh-o-r-pdf","name":"pdf","description":"","repo":"o/r","ref":"dev","path":"skills/pdf","sourceUrl":"https://github.com/o/r/tree/dev/skills/pdf"},{"id":"gh-o-solo-root","name":"solo","description":"","repo":"o/solo","ref":"HEAD","path":"","sourceUrl":"https://github.com/o/solo/tree/HEAD"}]"#
        );
        let items = vec![
            json!({ "full_name": "o/r", "description": null, "stargazers_count": 5 }),
            json!({ "full_name": "o/s", "description": "d" }),
            json!({ "full_name": "bad" }),
        ];
        assert_eq!(
            js::stringify(&Value::Array(repo_hits(&items).unwrap())),
            r#"[{"repo":"o/r","stars":5,"url":"https://github.com/o/r"},{"repo":"o/s","description":"d","url":"https://github.com/o/s"}]"#
        );
        assert_eq!(code_hits(&Value::Null).unwrap_err(), "Cannot read properties of null (reading 'items')");
    }

    #[test]
    fn keys_and_defaults() {
        assert_eq!(key_of(&json!({ "repo": "o/r", "path": "skills" })).unwrap(), "o/r@:skills");
        assert_eq!(key_of(&json!({ "repo": "o/r", "ref": "v1", "path": null })).unwrap(), "o/r@v1:");
        assert!(key_of(&Value::Null).is_err());
        assert_eq!(skill_sources(&json!({}))[0]["repo"], "nekko-labs/vaizer");
        assert_eq!(skill_sources(&json!({})).as_array().unwrap().len(), 1, "only Nekko Labs ships as a default");
        assert_eq!(skill_sources(&json!({ "skillSources": [] })), json!([]));
    }

    // --- against a loopback GitHub ---

    type Routes = Arc<HashMap<String, (u16, String)>>;

    /// A GitHub whose API lives under `/api` and raw files under `/raw`,
    /// answering `routes` by path and query (404 for anything else).
    async fn github(routes: Vec<(&str, u16, String)>) -> (String, tokio::task::JoinHandle<()>) {
        use axum::extract::State;
        use axum::http::{StatusCode, Uri};
        let map: Routes = Arc::new(routes.into_iter().map(|(k, s, b)| (k.to_string(), (s, b))).collect());
        let app = axum::Router::new()
            .fallback(|State(m): State<Routes>, uri: Uri| async move {
                let key = uri.path_and_query().map(|p| p.as_str().to_string()).unwrap_or_default();
                match m.get(&key) {
                    Some((s, b)) => (StatusCode::from_u16(*s).unwrap(), b.clone()),
                    None => (StatusCode::NOT_FOUND, "{}".to_string()),
                }
            })
            .with_state(map);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        (base, tokio::spawn(async move { axum::serve(listener, app).await.unwrap() }))
    }

    fn gh_at(base: &str, token: Option<&str>) -> Gh {
        Gh::new(&format!("{base}/api"), &format!("{base}/raw"), token.map(str::to_string))
    }

    /// `o/r`: an MIT repo whose `skills/alpha` has its own proprietary
    /// LICENSE and a script, `skills/beta` names itself from its folder, and
    /// a SKILL.md outside `skills/` is out of scope.
    fn repo_routes() -> Vec<(&'static str, u16, String)> {
        let tree = json!({ "tree": [
            { "path": "skills/alpha/SKILL.md", "type": "blob" },
            { "path": "skills/alpha/LICENSE", "type": "blob" },
            { "path": "skills/alpha/scripts/run.sh", "type": "blob" },
            { "path": "skills/beta/SKILL.md", "type": "blob" },
            { "path": "other/gamma/SKILL.md", "type": "blob" },
            { "path": "skills", "type": "tree" },
        ]});
        vec![
            (
                "/api/repos/o/r",
                200,
                json!({ "default_branch": "main", "stargazers_count": 7, "license": { "spdx_id": "MIT" } }).to_string(),
            ),
            ("/api/repos/o/r/git/trees/main?recursive=1", 200, tree.to_string()),
            ("/raw/o/r/main/skills/alpha/SKILL.md", 200, "---\nname: alpha\ndescription: Does A\n---\nBody A".into()),
            ("/raw/o/r/main/skills/alpha/LICENSE", 200, "Copyright Acme. All rights reserved.".into()),
            ("/raw/o/r/main/skills/beta/SKILL.md", 200, "---\ndescription: >\n  Does\n  B\n---\nBody B".into()),
            ("/raw/o/r/main/other/gamma/SKILL.md", 200, "---\nname: gamma\n---\nG".into()),
        ]
    }

    const ALPHA: &str = r#"{"id":"gh-o-r-alpha","name":"alpha","description":"Does A","repo":"o/r","ref":"main","path":"skills/alpha","sourceUrl":"https://github.com/o/r/tree/main/skills/alpha","license":"proprietary","blocked":"Its license reserves all rights, so Nekko Agent links to it instead of installing a copy.","extraFiles":true,"level":"full","files":["LICENSE","SKILL.md","scripts/run.sh"],"stars":7}"#;
    const BETA: &str = r#"{"id":"gh-o-r-beta","name":"beta","description":"Does B","repo":"o/r","ref":"main","path":"skills/beta","sourceUrl":"https://github.com/o/r/tree/main/skills/beta","license":"MIT","extraFiles":false,"level":"mod","files":["SKILL.md"],"stars":7}"#;

    #[tokio::test]
    async fn previews_a_pasted_location() {
        let (base, server) = github(repo_routes()).await;
        let gh = gh_at(&base, None);
        let all = preview_skill_url(&gh, "https://github.com/o/r/tree/main/skills").await.unwrap();
        assert_eq!(
            js::stringify(&all),
            format!(r#"{{"ok":true,"repo":"o/r","skills":[{ALPHA},{BETA}],"stars":7,"license":"MIT"}}"#)
        );
        let none = preview_skill_url(&gh, "github.com/o/r/tree/main/nothing").await.unwrap();
        assert_eq!(
            js::stringify(&none),
            r#"{"ok":false,"message":"No SKILL.md found in o/r/nothing.","repo":"o/r","skills":[]}"#
        );
        let missing = preview_skill_url(&gh, "o/gone").await.unwrap();
        assert_eq!(
            js::stringify(&missing),
            r#"{"ok":false,"message":"Not found on GitHub (a private repository needs a GitHub token in Connectors).","repo":"o/gone","skills":[]}"#
        );
        let bad = preview_skill_url(&gh, "not a url").await.unwrap();
        assert_eq!(
            js::stringify(&bad),
            "{\"ok\":false,\"message\":\"Paste a GitHub URL (github.com/owner/repo/tree/\u{2026}/skill) or owner/repo.\",\"skills\":[]}"
        );
        server.abort();
    }

    #[test]
    fn a_skill_copied_for_several_agents_is_listed_once() {
        let found = [".agents/skills/a", ".agents/skills/b", ".claude/skills/a", "skills/b", "skills/c"];
        assert_eq!(
            one_per_skill("o/r", found.iter().map(ToString::to_string)),
            [".agents/skills/a", "skills/b", "skills/c"]
        );
    }

    #[tokio::test]
    async fn lists_the_first_skills_of_a_large_repository_in_order_and_says_there_are_more() {
        let names: Vec<String> = (0..MAX_PER_SOURCE + 5).map(|i| format!("s{i:03}")).collect();
        let blobs: Vec<Value> =
            names.iter().map(|n| json!({ "path": format!("skills/{n}/SKILL.md"), "type": "blob" })).collect();
        let files: Vec<String> = names.iter().map(|n| format!("/raw/o/big/main/skills/{n}/SKILL.md")).collect();
        let mut routes: Vec<(&str, u16, String)> = vec![
            ("/api/repos/o/big", 200, json!({ "default_branch": "main" }).to_string()),
            ("/api/repos/o/big/git/trees/main?recursive=1", 200, json!({ "tree": blobs }).to_string()),
        ];
        routes.extend(files.iter().map(|f| (f.as_str(), 200, "---\ndescription: D\n---\nB".to_string())));
        let (base, server) = github(routes).await;
        let all = preview_skill_url(&gh_at(&base, None), "o/big").await.unwrap();
        let listed: Vec<&str> = all["skills"].as_array().unwrap().iter().filter_map(|s| s["name"].as_str()).collect();
        assert_eq!(listed, names[..MAX_PER_SOURCE].iter().map(String::as_str).collect::<Vec<_>>());
        assert_eq!(all["more"], json!(true));
        server.abort();
    }

    /// A shelves base nothing is served from: user shelves never ask for it.
    const NO_INDEX: &str = "http://127.0.0.1:9/none";

    #[tokio::test]
    async fn default_shelves_come_from_the_index_and_need_no_github_call() {
        let index = r#"{"schema":1,"generatedAt":"2026-12-18T04:00:00Z","shelves":[{"repo":"nekko-labs/vaizer","label":"Nekko Labs","ref":"main","path":"plugins/vaizer/skills","stars":90,"license":"MIT","stale":false,"skills":[{"id":"gh-nekko-labs-vaizer-brainstorm","name":"brainstorm","description":"Plan first","path":"plugins/vaizer/skills/brainstorm","license":"MIT"}]}]}"#;
        let (index_base, index_hits, index_server) =
            crate::skill_ranking::tests::host(crate::skill_ranking::tests::served(
                skill_shelves::FEED.file,
                index,
                &format!("{}\n", crate::skill_ranking::tests::sha_hex(index.as_bytes())),
            ))
            .await;
        // GitHub is unreachable here: a default shelf must not need it.
        let gh = gh_at("http://127.0.0.1:9", None);
        let dir = crate::skill_ranking::tests::dir("list-default-shelves");
        let sources = json!([{ "repo": "nekko-labs/vaizer", "label": "Nekko Labs", "path": "plugins/vaizer/skills" }]);

        let out = list_skill_sources(&gh, &dir, &index_base, &Value::Null, &sources).await.unwrap();
        assert_eq!(out[0]["state"], "index", "{out}");
        assert_eq!(out[0]["skills"][0]["id"], "gh-nekko-labs-vaizer-brainstorm");
        assert_eq!(
            out[0]["skills"][0]["sourceUrl"],
            "https://github.com/nekko-labs/vaizer/tree/main/plugins/vaizer/skills/brainstorm"
        );
        assert_eq!(index_hits.load(std::sync::atomic::Ordering::SeqCst), 2, "the file and its sidecar, once");

        // Refresh on the shelf refreshes the file: still one download, not one call per shelf.
        let again = list_skill_sources(&gh, &dir, &index_base, &json!("nekko-labs/vaizer"), &sources).await.unwrap();
        assert_eq!(again[0]["state"], "index", "{again}");
        assert_eq!(index_hits.load(std::sync::atomic::Ordering::SeqCst), 4);

        let _ = std::fs::remove_dir_all(&dir);
        index_server.abort();
    }

    #[tokio::test]
    async fn lists_shelves_from_the_cache_until_refreshed() {
        let (base, server) = github(repo_routes()).await;
        let gh = gh_at(&base, None);
        let dir = std::env::temp_dir().join(format!("nekkod-skill-sources-{}", nekko_js::now_ms()));
        let sources = json!([{ "repo": "o/r", "label": "R", "path": "skills" }, { "repo": "o/gone" }]);

        let first = list_skill_sources(&gh, &dir, NO_INDEX, &Value::Null, &sources).await.unwrap();
        assert_eq!(
            js::stringify(&first),
            r#"[{"source":{"repo":"o/r","label":"R","path":"skills"},"skills":[],"state":"none"},{"source":{"repo":"o/gone"},"skills":[],"state":"none"}]"#
        );

        let live = list_skill_sources(&gh, &dir, NO_INDEX, &json!("o/r"), &sources).await.unwrap();
        assert_eq!(live[0]["state"], "live");
        assert_eq!(live[0]["license"], "MIT");
        assert_eq!(live[0]["stars"], 7);
        assert_eq!(js::stringify(&live[0]["skills"]), format!("[{ALPHA},{BETA}]"));
        assert_eq!(live[1]["state"], "none");
        let keys: Vec<&String> = live[0].as_object().unwrap().keys().collect();
        assert_eq!(keys, ["source", "skills", "stars", "license", "fetchedAt", "state"]);

        let cached = list_skill_sources(&gh, &dir, NO_INDEX, &json!(false), &sources).await.unwrap();
        assert_eq!(cached[0]["state"], "cached");
        assert_eq!(cached[0]["fetchedAt"], live[0]["fetchedAt"]);
        assert_eq!(js::stringify(&cached[0]["skills"]), format!("[{ALPHA},{BETA}]"));

        // A failed refresh keeps what was cached and says why.
        let all = list_skill_sources(&gh, &dir, NO_INDEX, &json!(true), &sources).await.unwrap();
        assert_eq!(all[0]["state"], "live");
        assert_eq!(
            js::stringify(&all[1]),
            r#"{"source":{"repo":"o/gone"},"skills":[],"state":"error","error":"Not found on GitHub (a private repository needs a GitHub token in Connectors)."}"#
        );
        let file = std::fs::read_to_string(dir.join("skill-sources.json")).unwrap();
        assert!(file.starts_with("{\n  \"o/r@:skills\": {\n    \"skills\": ["), "{file}");
        let _ = std::fs::remove_dir_all(&dir);
        server.abort();
    }

    /// A branch can move between two reads: everything comes from the one commit it named, which the install keeps.
    #[tokio::test]
    async fn fetches_a_skill_at_one_commit() {
        let sha = "0123456789abcdef0123456789abcdef01234567";
        let tree =
            r#"{"tree":[{"path":"skills/beta/SKILL.md","type":"blob"},{"path":"skills/beta/notes.md","type":"blob"}]}"#;
        let routes = vec![
            ("/api/repos/o/r/commits/main", 200, format!(r#"{{"sha":"{sha}"}}"#)),
            ("/api/repos/o/r/git/trees/0123456789abcdef0123456789abcdef01234567?recursive=1", 200, tree.to_string()),
            (
                "/raw/o/r/0123456789abcdef0123456789abcdef01234567/skills/beta/SKILL.md",
                200,
                "Body at the commit".into(),
            ),
            ("/raw/o/r/0123456789abcdef0123456789abcdef01234567/skills/beta/notes.md", 200, "Notes".into()),
            ("/raw/o/r/main/skills/beta/SKILL.md", 200, "Body that moved on".into()),
        ];
        let (base, server) = github(routes).await;
        let beta: Value = serde_json::from_str(BETA).unwrap();
        let got = fetch_remote_skill(&gh_at(&base, None), Some(&beta)).await.unwrap();
        assert_eq!(got["skill"]["markdown"], "Body at the commit", "{got}");
        assert_eq!(got["skill"]["contents"]["notes.md"], "Notes");
        assert_eq!(
            got["skill"]["remote"],
            json!({ "repo": "o/r", "ref": "main", "path": "skills/beta", "commit": sha })
        );
        server.abort();
    }

    #[tokio::test]
    async fn fetches_a_skill_for_install() {
        let mut routes = repo_routes();
        routes.push((
            "/raw/o/r/main/big/SKILL.md",
            200,
            format!("---\nname: big\n---\n{}", "x".repeat(MAX_REMOTE_SKILL_BYTES)),
        ));
        routes.push(("/raw/o/r/main/empty/SKILL.md", 200, "---\nname: empty\n---\n".into()));
        let (base, server) = github(routes).await;
        let gh = gh_at(&base, None);
        let beta: Value = serde_json::from_str(BETA).unwrap();
        let ok = fetch_remote_skill(&gh, Some(&beta)).await.unwrap();
        assert_eq!(
            js::stringify(&ok),
            r#"{"ok":true,"skill":{"id":"gh-o-r-beta","name":"beta","description":"Does B","author":"o","source":"github","tier":"community","category":"Automation","url":"https://github.com/o/r/tree/main/skills/beta","stars":7,"template":"Use the beta skill. Does B\n\n","instructions":"Body B","markdown":"---\ndescription: >\n  Does\n  B\n---\nBody B","remote":{"repo":"o/r","ref":"main","path":"skills/beta"},"license":"MIT","extraFiles":false,"level":"mod","contents":{}}}"#
        );
        let alpha: Value = serde_json::from_str(ALPHA).unwrap();
        assert_eq!(fetch_remote_skill(&gh, Some(&alpha)).await.unwrap()["message"], PROPRIETARY_REASON);
        let with = |patch: Value| {
            let mut s = beta.clone();
            js::spread_into(s.as_object_mut().unwrap(), &patch);
            s
        };
        let msg = |v: Value| v["message"].as_str().unwrap().to_string();
        assert_eq!(
            msg(fetch_remote_skill(&gh, Some(&with(json!({ "repo": "o" })))).await.unwrap()),
            "Invalid skill location."
        );
        assert_eq!(
            msg(fetch_remote_skill(&gh, Some(&with(json!({ "path": "../x" })))).await.unwrap()),
            "Invalid skill location."
        );
        assert_eq!(
            msg(fetch_remote_skill(&gh, Some(&with(json!({ "name": "a b" })))).await.unwrap()),
            "Invalid skill name."
        );
        assert_eq!(
            msg(fetch_remote_skill(&gh, Some(&with(json!({ "path": "nope" })))).await.unwrap()),
            "Could not download SKILL.md from GitHub."
        );
        assert_eq!(
            msg(fetch_remote_skill(&gh, Some(&with(json!({ "path": "big", "name": "big" })))).await.unwrap()),
            "SKILL.md is larger than 256 KB."
        );
        assert_eq!(
            msg(fetch_remote_skill(&gh, Some(&with(json!({ "path": "empty", "name": "empty" })))).await.unwrap()),
            "SKILL.md has no instructions."
        );
        assert_eq!(
            fetch_remote_skill(&gh, None).await.unwrap_err(),
            "Cannot read properties of undefined (reading 'blocked')"
        );
        assert_eq!(
            fetch_remote_skill(&gh, Some(&json!({ "repo": 5 }))).await.unwrap_err(),
            "raw.trim is not a function"
        );
        server.abort();
    }

    #[tokio::test]
    async fn searches_repositories_or_code() {
        let topic = format!(
            "/api/search/repositories?q={}&sort=stars&per_page=20",
            enc("pdf in:name,description,topics topic:agent-skills")
        );
        let broad = format!(
            "/api/search/repositories?q={}&sort=stars&per_page=20",
            enc("pdf skills SKILL.md in:name,description,readme")
        );
        let code = format!("/api/search/code?q={}&per_page=30", enc("pdf filename:SKILL.md"));
        let routes = vec![
            (topic.as_str(), 200, json!({ "items": [] }).to_string()),
            (
                broad.as_str(),
                200,
                json!({ "items": [{ "full_name": "o/r", "description": "PDFs", "stargazers_count": 3 }] }).to_string(),
            ),
            (
                code.as_str(),
                200,
                json!({ "items": [{ "path": "pdf/SKILL.md", "repository": { "full_name": "o/r" } }] }).to_string(),
            ),
        ];
        let (base, server) = github(routes).await;
        let repos = search_skills(&gh_at(&base, None), "  pdf ").await.unwrap();
        assert_eq!(
            js::stringify(&repos),
            r#"{"mode":"repos","skills":[],"repos":[{"repo":"o/r","description":"PDFs","stars":3,"url":"https://github.com/o/r"}],"note":"Searching repositories. Connect GitHub in Connectors to search inside SKILL.md files."}"#
        );
        let code = search_skills(&gh_at(&base, Some("t")), "pdf").await.unwrap();
        assert_eq!(code["mode"], "code");
        assert_eq!(code["skills"][0]["id"], "gh-o-r-pdf");
        assert_eq!(
            js::stringify(&search_skills(&gh_at(&base, None), " ").await.unwrap()),
            r#"{"mode":"repos","skills":[],"repos":[]}"#
        );
        // A rate-limited search is the error the TS throws.
        let (base2, server2) = github(vec![(code_path_for("x").as_str(), 403, "{}".into())]).await;
        assert_eq!(
            search_skills(&gh_at(&base2, Some("t")), "x").await.unwrap_err(),
            "GitHub rate limit reached. Try again later."
        );
        let long = format!("{}\u{1F600}", "a".repeat(119));
        assert_eq!(search_skills(&gh_at(&base2, None), &long).await.unwrap_err(), "URI malformed");
        server.abort();
        server2.abort();
    }

    fn code_path_for(q: &str) -> String {
        format!("/api/search/code?q={}&per_page=30", enc(&format!("{q} filename:SKILL.md")))
    }
}
