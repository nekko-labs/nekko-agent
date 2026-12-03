//! Benchmarks feed from `nekko-labs/nekko-bench`, mirroring the Vaizer
//! catalog pattern in `skills.rs`: no network without `refresh`, falls back
//! to a file cache then a bundled snapshot, validates schema and size.
//!
//! URL: `https://raw.githubusercontent.com/nekko-labs/nekko-bench/main/results/index.json`
//! Cache: `<data>/benchmarks.json`
//! Schema: `"nekko-bench/results/1"`
//! Size limit: 512 KB

use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// The feed URL in `nekko-labs/nekko-bench`.
const FEED_URL: &str =
    "https://raw.githubusercontent.com/nekko-labs/nekko-bench/main/results/index.json";

/// Required `schema` field value.
const SCHEMA: &str = "nekko-bench/results/1";

/// Maximum accepted feed size in bytes (512 KB).
const MAX_BYTES: usize = 512 * 1024;

/// Network timeout.
const TIMEOUT: Duration = Duration::from_secs(6);

/// Minimum interval between live fetches (6 hours).
pub const REFRESH_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);

/// The bundled snapshot embedded at compile time.
const SNAPSHOT_JSON: &str = include_str!("benchmarks-snapshot.json");

/// Convert a GPU display name to the lowercase slug used as a hardware class.
///
/// "NVIDIA GeForce RTX 5090" -> "nvidia-rtx-5090"
/// "Apple M5 Max"            -> "apple-m5-max"
pub fn hardware_class_of(gpu_name: &str) -> String {
    // Strip common marketing qualifiers that the feed's class slugs omit.
    static STRIP: std::sync::OnceLock<regress::Regex> = std::sync::OnceLock::new();
    let re = STRIP.get_or_init(|| {
        regress::Regex::with_flags(r"\b(geforce|radeon)\b", "i").expect("valid built-in regex")
    });
    let lower = gpu_name.to_ascii_lowercase();
    // Replace each match with nothing.
    let mut result = String::with_capacity(lower.len());
    let mut at = 0;
    for m in re.find_iter(&lower) {
        result.push_str(&lower[at..m.range().start]);
        at = m.range().end;
    }
    result.push_str(&lower[at..]);
    // Collapse non-alnum runs to '-' and trim leading/trailing.
    let slug: String = result
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect::<String>()
        .split('-')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    slug
}

fn cache_path(data_dir: &Path) -> PathBuf {
    data_dir.join("benchmarks.json")
}

/// Parse and validate a raw JSON value as a feed document.
/// Returns `None` when the schema field is wrong or the JSON is not an object.
fn validate_feed(raw: Value) -> Option<Value> {
    let obj = raw.as_object()?;
    if obj.get("schema").and_then(Value::as_str) != Some(SCHEMA) {
        return None;
    }
    Some(raw)
}

/// Read and validate the cache file. Returns `None` on any error.
fn read_cache(data_dir: &Path) -> Option<Value> {
    let bytes = std::fs::read(cache_path(data_dir)).ok()?;
    let raw: Value = serde_json::from_slice(&bytes).ok()?;
    let mut feed = validate_feed(raw)?;
    feed.as_object_mut()?.insert("source".into(), json!("cached"));
    Some(feed)
}

/// Parse and return the bundled snapshot. Panics in debug if the snapshot
/// is malformed (would be caught during development).
fn snapshot() -> Value {
    let mut v: Value = serde_json::from_str(SNAPSHOT_JSON).expect("benchmarks-snapshot.json is valid JSON");
    v.as_object_mut().map(|o| o.insert("source".into(), json!("bundled")));
    v
}

/// The benchmarks feed client.
pub struct Benchmarks {
    http: reqwest::Client,
}

impl Default for Benchmarks {
    fn default() -> Self {
        Self { http: reqwest::Client::builder().timeout(TIMEOUT).build().unwrap_or_default() }
    }
}

impl Benchmarks {
    /// `getBenchmarksFeed(data_dir, refresh)`: offline-first; no network call
    /// without `refresh`.
    ///
    /// Returns a JSON object with `source` set to `"live"`, `"cached"` or
    /// `"bundled"`, plus `fetchedAt` (ms) for live and cached results.
    pub async fn feed(&self, data_dir: &Path, refresh: bool) -> Value {
        let fallback = || read_cache(data_dir).unwrap_or_else(snapshot);
        if !refresh {
            return fallback();
        }
        self.fetch_live(data_dir, fallback).await
    }

    async fn fetch_live(&self, data_dir: &Path, fallback: impl FnOnce() -> Value) -> Value {
        let res = match nekko_net::send("benchmarks", self.http.get(FEED_URL)).await {
            Ok(r) => r,
            Err(_) => return fallback(),
        };
        if !res.status().is_success() {
            return fallback();
        }
        // Enforce size limit before parsing.
        let bytes = match res.bytes().await {
            Ok(b) => b,
            Err(_) => return fallback(),
        };
        if bytes.len() > MAX_BYTES {
            return fallback();
        }
        let raw: Value = match serde_json::from_slice(&bytes) {
            Ok(v) => v,
            Err(_) => return fallback(),
        };
        let Some(mut feed) = validate_feed(raw) else {
            return fallback();
        };
        let now = nekko_js::now_ms();
        let obj = feed.as_object_mut().expect("validate_feed returns object");
        obj.insert("source".into(), json!("live"));
        obj.insert("fetchedAt".into(), json!(now));
        // Atomic cache write; fall back to the stale cache on failure.
        let _ = crate::write_atomic(&cache_path(data_dir), &bytes);
        feed
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn hardware_class_nvidia() {
        assert_eq!(hardware_class_of("NVIDIA GeForce RTX 5090"), "nvidia-rtx-5090");
        assert_eq!(hardware_class_of("NVIDIA GeForce RTX 4090"), "nvidia-rtx-4090");
        assert_eq!(hardware_class_of("NVIDIA RTX 4000 Ada"), "nvidia-rtx-4000-ada");
    }

    #[test]
    fn hardware_class_apple() {
        assert_eq!(hardware_class_of("Apple M5 Max"), "apple-m5-max");
        assert_eq!(hardware_class_of("Apple M4 Pro"), "apple-m4-pro");
    }

    #[test]
    fn hardware_class_amd() {
        // Radeon stripped.
        assert_eq!(hardware_class_of("AMD Radeon RX 7900 XTX"), "amd-rx-7900-xtx");
    }

    #[test]
    fn hardware_class_intel() {
        assert_eq!(hardware_class_of("Intel Arc A770"), "intel-arc-a770");
    }

    #[test]
    fn snapshot_is_valid() {
        let s = snapshot();
        assert_eq!(s["schema"], "nekko-bench/results/1");
        assert!(s["results"].as_array().is_some_and(|a| !a.is_empty()));
        assert!(s["picks"].as_array().is_some_and(|a| !a.is_empty()));
    }

    #[test]
    fn validate_rejects_wrong_schema() {
        let bad = json!({ "schema": "other/1", "models": {}, "combos": {}, "results": [], "picks": [] });
        assert!(validate_feed(bad).is_none());
    }

    #[test]
    fn validate_accepts_correct_schema() {
        let good = json!({
            "schema": "nekko-bench/results/1",
            "generatedAt": "2026-12-03T00:00:00Z",
            "models": {},
            "combos": {},
            "results": [],
            "picks": []
        });
        assert!(validate_feed(good).is_some());
    }

    #[test]
    fn read_cache_returns_none_for_missing_file() {
        let dir = std::env::temp_dir().join("nekko-bench-test-missing-cache-99991");
        let _ = std::fs::remove_dir_all(&dir);
        assert!(read_cache(&dir).is_none());
    }

    #[test]
    fn read_cache_validates_schema() {
        let dir = std::env::temp_dir().join("nekko-bench-test-bad-schema-99992");
        let _ = std::fs::create_dir_all(&dir);
        let bad = json!({ "schema": "wrong", "results": [] });
        std::fs::write(dir.join("benchmarks.json"), bad.to_string()).unwrap();
        assert!(read_cache(&dir).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn blocked_connection_returns_fallback() {
        // With the connection blocked, fetch_live must return the snapshot.
        nekko_net::configure(&json!({ "allOff": false, "blocked": ["benchmarks"] }));
        let dir = std::env::temp_dir().join("nekko-bench-test-blocked-99993");
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::create_dir_all(&dir);
        let b = Benchmarks::default();
        let result = b.feed(&dir, true).await;
        assert_eq!(result["schema"], "nekko-bench/results/1");
        // No network: source is bundled (no cache file).
        assert_eq!(result["source"], "bundled");
        let _ = std::fs::remove_dir_all(&dir);
        // Reset network state.
        nekko_net::configure(&json!({ "allOff": false, "blocked": [] }));
    }

    #[test]
    fn cross_language_hardware_class_vectors() {
        // These vectors are shared with the TS tests in benchmarks.test.ts.
        let cases = [
            ("NVIDIA GeForce RTX 5090", "nvidia-rtx-5090"),
            ("Apple M5 Max", "apple-m5-max"),
            ("AMD Radeon RX 7900 XTX", "amd-rx-7900-xtx"),
            ("Intel Arc A770", "intel-arc-a770"),
        ];
        for (input, expected) in cases {
            assert_eq!(hardware_class_of(input), expected, "input: {input}");
        }
    }
}
