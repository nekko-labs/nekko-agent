//! flyx as a managed runtime: what it offers, that a download whose checksum
//! is not the pinned one is refused, and what detect and uninstall report.

use futures_util::StreamExt;
use nekko_engine::BoxFuture;
use nekko_engine::download::{Downloads, Fetch, Reply};
use nekko_engine::flyx::{FLYX_VERSION, FlyxRuntime};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

/// Answers every request with the same bytes, and remembers the urls.
struct Bytes {
    body: Vec<u8>,
    urls: Mutex<Vec<String>>,
}

impl Fetch for Bytes {
    fn get(&self, url: String, _: Vec<(String, String)>) -> BoxFuture<Result<Reply, String>> {
        self.urls.lock().unwrap().push(url);
        let body = self.body.clone();
        Box::pin(async move {
            Ok(Reply {
                status: 200,
                content_length: Some(body.len().to_string()),
                body: Some(futures_util::stream::iter(vec![Ok(body)]).boxed()),
            })
        })
    }
}

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("nekko-flyx-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn runtime(dir: &PathBuf, platform: &str, arch: &str, body: &[u8]) -> (Arc<FlyxRuntime>, Downloads, Arc<Bytes>) {
    let fetch = Arc::new(Bytes { body: body.to_vec(), urls: Mutex::default() });
    let downloads = Downloads::new(fetch.clone(), Arc::new(|| 0.0), |_| {});
    let rt = FlyxRuntime::new(dir.to_string_lossy().into_owned(), platform.into(), arch.into(), downloads.clone());
    (rt, downloads, fetch)
}

async fn settle(downloads: &Downloads, id: &str) -> Value {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        if let Some(j) = downloads.list().into_iter().find(|j| j["id"] == id) {
            if matches!(j["state"].as_str(), Some("done" | "failed" | "cancelled")) {
                return j;
            }
        }
        assert!(std::time::Instant::now() < deadline, "{id} timed out");
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
}

#[test]
fn it_is_offered_on_windows_and_linux_x64_only_with_the_pinned_download() {
    let dir = scratch("preview");
    for (platform, arch, ext) in
        [("win32", "x64", "windows-x86_64-cuda13.exe"), ("linux", "x64", "linux-x86_64-cuda13.tar.gz")]
    {
        let (rt, _, _) = runtime(&dir, platform, arch, b"");
        let p = rt.preview();
        assert_eq!(p["runtime"], "flyx");
        assert_eq!(p["version"], format!("flyx {FLYX_VERSION}"));
        let size = p["sizeBytes"].as_u64().unwrap();
        assert!((50_000_000..70_000_000).contains(&size), "a binary of about 60 MB, not a hard-coded 230: {size}");
        assert_eq!(p["files"][0]["name"], format!("flyx-{FLYX_VERSION}-{ext}"));
    }
    for (platform, arch) in [("darwin", "arm64"), ("win32", "arm64"), ("linux", "arm64")] {
        let (rt, _, _) = runtime(&dir, platform, arch, b"");
        assert_eq!(rt.preview(), Value::Null, "{platform} {arch}");
        assert_eq!(rt.detect()["available"], json!([]), "{platform} {arch}");
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_download_with_the_wrong_sha256_is_refused_and_leaves_nothing_installed() {
    let dir = scratch("sha-mismatch");
    let (rt, downloads, fetch) = runtime(&dir, "win32", "x64", b"not the flyx release");
    let res = rt.install().await;
    assert_eq!(res["ok"], true, "{res}");
    let job = settle(&downloads, "engine:flyx:flyx").await;
    assert_eq!(job["state"], "failed", "{job}");
    assert!(job["message"].as_str().unwrap_or_default().contains("checksum"), "{job}");
    let urls = fetch.urls.lock().unwrap().clone();
    assert_eq!(urls.len(), 1);
    assert!(urls[0].contains("/enwove/flyx/releases/download/v0.2.3/"), "{urls:?}");
    assert!(rt.bin_path().is_none());
    assert!(!dir.join("installed.json").exists());
    assert!(!dir.join("flyx.exe").exists(), "the refused file is not left where it would run");
    assert_eq!(rt.detect()["reason"], "flyx is not installed yet.");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn detect_reports_a_managed_install_and_uninstall_removes_it() {
    let dir = scratch("detect");
    let (rt, _, _) = runtime(&dir, "win32", "x64", b"");
    assert!(rt.detect().get("binPath").is_none());
    assert_eq!(rt.uninstall()["ok"], true, "the folder exists, so there is something to remove");
    let dir = scratch("detect-installed");
    std::fs::write(dir.join("installed.json"), "{}").unwrap();
    std::fs::write(dir.join("flyx.exe"), b"x").unwrap();
    let (rt, _, _) = runtime(&dir, "win32", "x64", b"");
    let d = rt.detect();
    assert_eq!(d["source"], "managed");
    assert_eq!(d["version"], format!("flyx {FLYX_VERSION}"));
    assert_eq!(d["backend"], "cuda");
    assert!(rt.bin_path().unwrap().ends_with("flyx.exe"));
    assert_eq!(rt.uninstall()["ok"], true);
    assert!(rt.bin_path().is_none());
    assert_eq!(rt.uninstall()["ok"], false, "nothing left to remove");
    assert_eq!(rt.detect()["available"][0]["id"], FLYX_VERSION);
}
