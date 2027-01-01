//! The data-branch feeds the Marketplace reads from `data/skills-index` of
//! `nekko-labs/nekko-agent`, each with its `.sha256` sidecar, written by the
//! daily job (scripts/skills-ranking.mjs):
//!
//! - the Trending ranking, `skills-index.json` (#5150, this module);
//! - the default GitHub shelves, `skills-shelves.json` (skill_shelves.rs).
//!
//! Both go through the same code here: fetched only when the Marketplace asks,
//! at most every 7 days (or now with `refresh`). Nothing runs at start or in
//! the background.
//!
//! - Each download is checked against the sidecar's SHA-256 of its exact bytes,
//!   then must parse. A bad or unreadable download keeps the last good copy.
//! - The last good copy of each feed is kept in the data directory and served offline.
//!
//! The ranking result is `{ ranking, fetchedAt, stale, reason? }`, `ranking`
//! being the `{ schema, generatedAt, rankings }` object (unknown keys dropped).
//! The shelves result has the same shape with `index`. `ranking` (or `index`)
//! is `null` when there is no good copy. `stale` is true unless the copy was
//! verified in this call or is still fresh. `reason` is one of `off`, `blocked`,
//! `unreachable`, `bad-hash`, `bad-file`, `too-large`.

use crate::routes::Ctx;
use nekko_net::Error as NetError;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const CHANNELS: &[&str] = &["skills:ranking"];

/// Where the data-branch files are. One constant, so it can change in one place.
pub const DATA_BASE: &str = "https://raw.githubusercontent.com/nekko-labs/nekko-agent/data/skills-index";
/// The connection `nekko_net` names both downloads by (Settings > Connections).
const CONNECTION: &str = "skill-ranking";
const MAX_INDEX_BYTES: usize = 2 * 1024 * 1024;
const MAX_SIDECAR_BYTES: usize = 256;
const REFRESH: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const TIMEOUT: Duration = Duration::from_secs(15);
const PERIODS: [&str; 3] = ["week", "month", "year"];

/// One data-branch file the app reads: its name, the name of its kept copy, the
/// key its answer uses, and how its text is checked.
pub struct Feed {
    pub file: &'static str,
    pub cache: &'static str,
    pub key: &'static str,
    pub parse: fn(&str) -> Result<Value, &'static str>,
}

/// The Trending ranking (`skills:ranking`).
pub const RANKING: Feed =
    Feed { file: "skills-index.json", cache: "skill-ranking.json", key: "ranking", parse: parse_index };

pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

/// `skills:ranking(refresh?)` for the active profile's data directory.
pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    if !CHANNELS.contains(&channel) {
        return Err(format!("unknown channel {channel}"));
    }
    let dir = ctx.profiles.active_stores().1.scope.dir().to_path_buf();
    let settings = crate::settings::current(ctx).await;
    let enabled = settings.get("skillRanking").and_then(Value::as_bool).unwrap_or(true);
    let refresh = args.first().and_then(Value::as_bool).unwrap_or(false);
    Ok(load(&dir, DATA_BASE, enabled, refresh).await)
}

/// The ranking as clients see it: the kept copy while fresh, else fetched from `base`.
pub async fn load(dir: &Path, base: &str, enabled: bool, refresh: bool) -> Value {
    load_feed(dir, base, &RANKING, enabled, refresh).await
}

/// Any feed as clients see it: the kept copy while fresh, else fetched from `base`.
pub(crate) async fn load_feed(dir: &Path, base: &str, feed: &Feed, enabled: bool, refresh: bool) -> Value {
    let kept = read_cache(dir, feed.cache);
    if !enabled {
        return answer(feed, kept, Some("off"));
    }
    let fresh = kept.as_ref().is_some_and(|(_, at)| now_ms() - at < REFRESH.as_millis() as i64);
    if fresh && !refresh {
        return answer(feed, kept, None);
    }
    match fetch_feed(base, feed).await {
        Ok((text, parsed)) => {
            let at = now_ms();
            // A failed write only costs the offline copy; the download is still good.
            let _ = write_cache(dir, feed.cache, &text, at);
            let mut out = json!({ "fetchedAt": at, "stale": false });
            out[feed.key] = parsed;
            out
        }
        Err(reason) => answer(feed, kept, Some(reason)),
    }
}

/// What to show when the download was not used: the kept copy, marked stale, or nothing.
fn answer(feed: &Feed, kept: Option<(String, i64)>, reason: Option<&str>) -> Value {
    let good = kept.and_then(|(text, at)| (feed.parse)(&text).ok().map(|p| (p, at)));
    let stale = reason.is_some() || good.is_none();
    let (data, fetched) = match good {
        Some((p, at)) => (p, json!(at)),
        None => (Value::Null, Value::Null),
    };
    let mut out = json!({ "fetchedAt": fetched, "stale": stale });
    out[feed.key] = data;
    if let Some(r) = reason {
        out["reason"] = json!(r);
    }
    out
}

/// Downloads a feed's file and its sidecar; the text is returned only if its hash matches and it parses.
pub(crate) async fn fetch_feed(base: &str, feed: &Feed) -> Result<(String, Value), &'static str> {
    use std::fmt::Write as _;
    let base = base.trim_end_matches('/');
    let body = fetch(&format!("{base}/{}", feed.file), MAX_INDEX_BYTES).await?;
    let sidecar = fetch(&format!("{base}/{}.sha256", feed.file), MAX_SIDECAR_BYTES).await?;
    let mut hex = String::new();
    for b in Sha256::digest(&body) {
        let _ = write!(hex, "{b:02x}");
    }
    let want = std::str::from_utf8(&sidecar).map_err(|_| "bad-hash")?.trim();
    if want != hex {
        return Err("bad-hash");
    }
    let text = String::from_utf8(body).map_err(|_| "bad-file")?;
    let parsed = (feed.parse)(&text)?;
    Ok((text, parsed))
}

/// Schema 1 with the three period arrays. Unknown keys are dropped.
fn parse_index(text: &str) -> Result<Value, &'static str> {
    let v: Value = serde_json::from_str(text).map_err(|_| "bad-file")?;
    if v.get("schema").and_then(Value::as_u64) != Some(1) {
        return Err("bad-file");
    }
    let all = v.get("rankings").and_then(Value::as_object).ok_or("bad-file")?;
    let mut rankings = serde_json::Map::new();
    for p in PERIODS {
        let list = all.get(p).filter(|x| x.is_array()).ok_or("bad-file")?;
        rankings.insert(p.into(), list.clone());
    }
    Ok(json!({
        "schema": 1,
        "generatedAt": v.get("generatedAt").cloned().unwrap_or(Value::Null),
        "rankings": rankings,
    }))
}

/// A GET through the connection switch, with a size limit. Redirects are not followed.
async fn fetch(url: &str, max: usize) -> Result<Vec<u8>, &'static str> {
    let client = reqwest::Client::builder()
        .timeout(TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .build()
        .map_err(|_| "unreachable")?;
    let mut res = nekko_net::send(CONNECTION, client.get(url)).await.map_err(|e| match e {
        NetError::Blocked(_) => "blocked",
        NetError::Http(_) => "unreachable",
    })?;
    if !res.status().is_success() {
        return Err("unreachable");
    }
    if res.content_length().is_some_and(|n| n as usize > max) {
        return Err("too-large");
    }
    let mut out = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| "unreachable")? {
        out.extend_from_slice(&chunk);
        if out.len() > max {
            return Err("too-large");
        }
    }
    Ok(out)
}

/// The kept text of a feed and when it was fetched.
fn read_cache(dir: &Path, file: &str) -> Option<(String, i64)> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(cache_path(dir, file)).ok()?).ok()?;
    Some((v["text"].as_str()?.to_string(), v["fetchedAt"].as_i64()?))
}

/// Writes a feed's kept copy atomically: a temporary file, then a rename.
fn write_cache(dir: &Path, file: &str, text: &str, at: i64) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!("{file}.tmp-{}", std::process::id()));
    std::fs::write(&tmp, json!({ "fetchedAt": at, "text": text }).to_string()).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, cache_path(dir, file)).map_err(|e| e.to_string())
}

fn cache_path(dir: &Path, file: &str) -> PathBuf {
    dir.join(file)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use axum::extract::State;
    use axum::http::{StatusCode, Uri};
    use std::collections::HashMap;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn index_text(week: &str) -> String {
        format!(
            r#"{{"schema":1,"generatedAt":"2026-12-16T06:00:00Z","extra":true,"rankings":{{"week":[{week}],"month":[],"year":[]}}}}"#
        )
    }

    pub(crate) fn sha_hex(bytes: &[u8]) -> String {
        Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
    }

    pub(crate) type Hits = Arc<AtomicUsize>;

    /// A loopback host answering `routes` by path (404 otherwise) and counting every request.
    pub(crate) async fn host(routes: Vec<(String, String)>) -> (String, Hits, tokio::task::JoinHandle<()>) {
        let map: Arc<HashMap<String, String>> = Arc::new(routes.into_iter().collect());
        let hits: Hits = Arc::new(AtomicUsize::new(0));
        let app = axum::Router::new()
            .fallback(|State((m, n)): State<(Arc<HashMap<String, String>>, Hits)>, uri: Uri| async move {
                n.fetch_add(1, Ordering::SeqCst);
                match m.get(uri.path()) {
                    Some(b) => (StatusCode::OK, b.clone()),
                    None => (StatusCode::NOT_FOUND, String::new()),
                }
            })
            .with_state((map, hits.clone()));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://127.0.0.1:{}/data/skills-index", listener.local_addr().unwrap().port());
        (base, hits, tokio::spawn(async move { axum::serve(listener, app).await.unwrap() }))
    }

    /// A feed's file and its sidecar, served at `/data/skills-index/...`.
    pub(crate) fn served(file: &str, body: &str, sidecar: &str) -> Vec<(String, String)> {
        vec![
            (format!("/data/skills-index/{file}"), body.to_string()),
            (format!("/data/skills-index/{file}.sha256"), sidecar.to_string()),
        ]
    }

    pub(crate) fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("nekkod-skill-feed-{name}-{}", now_ms()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn keep(dir: &Path, text: &str, at: i64) {
        write_cache(dir, RANKING.cache, text, at).unwrap();
    }

    #[tokio::test]
    async fn a_fresh_copy_is_returned_without_the_network() {
        let (base, hits, server) = host(vec![]).await;
        let d = dir("fresh");
        let good = index_text(
            r#"{"repo":"o/a","url":"https://github.com/o/a","description":null,"stars":5,"gained":2,"license":"MIT"}"#,
        );
        keep(&d, &good, now_ms() - 60_000);

        let out = load(&d, &base, true, false).await;
        assert_eq!(out["stale"], false, "{out}");
        assert_eq!(out["ranking"]["rankings"]["week"][0]["repo"], "o/a");
        assert!(out["ranking"].get("extra").is_none(), "unknown keys are dropped: {out}");
        assert_eq!(hits.load(Ordering::SeqCst), 0, "a fresh copy costs no request");
        let _ = std::fs::remove_dir_all(&d);
        server.abort();
    }

    #[tokio::test]
    async fn a_bad_hash_keeps_the_last_good_copy() {
        let new = index_text(r#"{"repo":"o/new"}"#);
        let (base, hits, server) = host(served(RANKING.file, &new, &"0".repeat(64))).await;
        let d = dir("badhash");
        let old = index_text(r#"{"repo":"o/old"}"#);
        keep(&d, &old, now_ms() - REFRESH.as_millis() as i64 - 60_000);

        let out = load(&d, &base, true, false).await;
        assert_eq!(out["stale"], true, "{out}");
        assert_eq!(out["reason"], "bad-hash");
        assert_eq!(out["ranking"]["rankings"]["week"][0]["repo"], "o/old", "{out}");
        assert_eq!(hits.load(Ordering::SeqCst), 2, "the index and its sidecar were asked for");
        assert_eq!(read_cache(&d, RANKING.cache).unwrap().0, old, "the kept copy is untouched");

        // A file that hashes right but is not schema 1 is refused the same way.
        let v2 = new.replace("\"schema\":1", "\"schema\":2");
        let (base, _, server2) = host(served(RANKING.file, &v2, &sha_hex(v2.as_bytes()))).await;
        let out = load(&d, &base, true, true).await;
        assert_eq!(out["reason"], "bad-file", "{out}");
        assert_eq!(out["ranking"]["rankings"]["week"][0]["repo"], "o/old");
        let _ = std::fs::remove_dir_all(&d);
        server.abort();
        server2.abort();
    }

    #[tokio::test]
    async fn a_valid_download_replaces_the_kept_copy() {
        let new = index_text(r#"{"repo":"o/new"}"#);
        let (base, _, server) = host(served(RANKING.file, &new, &format!("{}\n", sha_hex(new.as_bytes())))).await;
        let d = dir("valid");
        keep(&d, &index_text(r#"{"repo":"o/old"}"#), now_ms() - REFRESH.as_millis() as i64 - 60_000);

        let out = load(&d, &base, true, false).await;
        assert_eq!(out["stale"], false, "{out}");
        assert!(out.get("reason").is_none(), "{out}");
        assert_eq!(out["ranking"]["rankings"]["week"][0]["repo"], "o/new");
        assert_eq!(read_cache(&d, RANKING.cache).unwrap().0, new, "the new copy is kept for offline use");

        // Now fresh: the next call is served from the kept copy.
        let (dead, hits, server2) = host(vec![]).await;
        let again = load(&d, &dead, true, false).await;
        assert_eq!(again["ranking"]["rankings"]["week"][0]["repo"], "o/new");
        assert_eq!(hits.load(Ordering::SeqCst), 0);
        let _ = std::fs::remove_dir_all(&d);
        server.abort();
        server2.abort();
    }

    #[tokio::test]
    async fn the_switch_off_makes_no_request() {
        let new = index_text(r#"{"repo":"o/new"}"#);
        let (base, hits, server) = host(served(RANKING.file, &new, &sha_hex(new.as_bytes()))).await;

        // Off with no copy: an empty result, and nothing asked for.
        let empty = dir("off-empty");
        let out = load(&empty, &base, false, true).await;
        assert_eq!(out["ranking"], Value::Null);
        assert_eq!(out["reason"], "off");
        assert_eq!(hits.load(Ordering::SeqCst), 0);

        // Off with an old copy: the copy, marked stale, still nothing asked for.
        let d = dir("off-kept");
        keep(&d, &index_text(r#"{"repo":"o/old"}"#), now_ms() - REFRESH.as_millis() as i64 - 60_000);
        let out = load(&d, &base, false, true).await;
        assert_eq!(out["stale"], true, "{out}");
        assert_eq!(out["reason"], "off");
        assert_eq!(out["ranking"]["rankings"]["week"][0]["repo"], "o/old");
        assert_eq!(hits.load(Ordering::SeqCst), 0, "no request while the switch is off");
        let _ = std::fs::remove_dir_all(&d);
        let _ = std::fs::remove_dir_all(&empty);
        server.abort();
    }
}
