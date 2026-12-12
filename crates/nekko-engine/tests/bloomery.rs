//! Bloomery as a managed runtime: which build it offers, that a download
//! whose checksum is not the pinned one is refused, and what detect and
//! uninstall report.

use futures_util::StreamExt;
use nekko_engine::BoxFuture;
use nekko_engine::bloomery::{BLOOMERY_VERSION, BloomeryRuntime};
use nekko_engine::download::{Downloads, Fetch, Reply};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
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
    let dir = std::env::temp_dir().join(format!("nekko-bloomery-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn runtime(dir: &Path, platform: &str, arch: &str, body: &[u8]) -> (Arc<BloomeryRuntime>, Downloads, Arc<Bytes>) {
    let fetch = Arc::new(Bytes { body: body.to_vec(), urls: Mutex::default() });
    let downloads = Downloads::new(fetch.clone(), Arc::new(|| 0.0), |_| {});
    let rt = BloomeryRuntime::new(dir.to_string_lossy().into_owned(), platform.into(), arch.into(), downloads.clone());
    (rt, downloads, fetch)
}

async fn settle(downloads: &Downloads, id: &str) -> Value {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        if let Some(j) = downloads.list().into_iter().find(|j| j["id"] == id)
            && matches!(j["state"].as_str(), Some("done" | "failed" | "cancelled"))
        {
            return j;
        }
        assert!(std::time::Instant::now() < deadline, "{id} timed out");
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
}

#[test]
fn it_offers_the_cuda_build_for_the_card_and_nothing_where_there_is_none() {
    let dir = scratch("preview");
    for (platform, arch, cap, build, disk) in [
        ("win32", "x64", Some(12.0), "windows-x86_64-cuda-sm120a", 98_752_128u64),
        ("win32", "x64", Some(8.6), "windows-x86_64-cuda-sm86", 96_818_816),
        ("linux", "x64", Some(12.0), "linux-x86_64-cuda-sm120a", 128_485_240),
        ("linux", "x64", Some(8.9), "linux-x86_64-cuda-sm86", 105_029_800),
        ("linux", "arm64", Some(12.1), "linux-aarch64-cuda-sm121a", 125_579_760),
    ] {
        let (rt, _, _) = runtime(&dir, platform, arch, b"");
        let p = rt.preview(cap);
        assert_eq!(p["runtime"], "bloomery");
        assert_eq!(p["version"], format!("bloomery {BLOOMERY_VERSION}"));
        assert_eq!(p["build"]["id"], build);
        assert_eq!(p["sizeBytes"], disk, "the disk it takes unpacked, not the compressed download");
        let file = p["files"][0]["name"].as_str().unwrap();
        assert!(file.starts_with(&format!("bloomery-{BLOOMERY_VERSION}-{build}")), "{file}");
        assert!(p["files"][0]["sizeBytes"].as_u64().unwrap() < disk);
    }
    for (platform, arch) in [("darwin", "arm64"), ("darwin", "x64"), ("win32", "arm64")] {
        let (rt, _, _) = runtime(&dir, platform, arch, b"");
        assert_eq!(rt.preview(Some(12.0)), Value::Null, "{platform} {arch}");
        assert_eq!(rt.detect()["available"], json!([]), "{platform} {arch}");
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_download_with_the_wrong_sha256_is_refused_and_leaves_nothing_installed() {
    let dir = scratch("sha-mismatch");
    let (rt, downloads, fetch) = runtime(&dir, "win32", "x64", b"not the bloomery release");
    let res = rt.install(Some(12.0)).await;
    assert_eq!(res["ok"], true, "{res}");
    let job = settle(&downloads, "engine:bloomery:bloomery").await;
    assert_eq!(job["state"], "failed", "{job}");
    assert!(job["message"].as_str().unwrap_or_default().contains("checksum"), "{job}");
    let urls = fetch.urls.lock().unwrap().clone();
    assert_eq!(
        urls,
        [
            "https://github.com/midagedev/bloomery/releases/download/v0.4.6/bloomery-0.4.6-windows-x86_64-cuda-sm120a.zip"
        ]
    );
    assert!(rt.bin_path().is_none());
    assert!(!dir.join("installed.json").exists());
    assert!(!dir.join("app").exists(), "nothing is unpacked from a refused download");
    assert_eq!(rt.detect()["reason"], "Bloomery is not installed yet.");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn detect_reports_a_managed_install_and_uninstall_removes_it() {
    let dir = scratch("detect");
    let (rt, _, _) = runtime(&dir, "linux", "x64", b"");
    assert!(rt.detect().get("binPath").is_none());
    // A marker without the binary is not an install.
    std::fs::write(dir.join("installed.json"), r#"{"version":"0.4.6","build":"linux-x86_64-cuda-sm86"}"#).unwrap();
    assert!(rt.bin_path().is_none());
    std::fs::create_dir_all(dir.join("app").join("bin")).unwrap();
    std::fs::write(dir.join("app").join("bin").join("bloomery-serve"), b"x").unwrap();
    let d = rt.detect();
    assert_eq!(d["source"], "managed");
    assert_eq!(d["version"], format!("bloomery {BLOOMERY_VERSION}"));
    assert_eq!(d["backend"], "cuda");
    assert_eq!(d["build"], "linux-x86_64-cuda-sm86");
    assert!(rt.bin_path().unwrap().replace('\\', "/").ends_with("app/bin/bloomery-serve"));
    assert!(rt.cache_dir().replace('\\', "/").ends_with("/cache"));
    assert_eq!(rt.uninstall()["ok"], true);
    assert!(rt.bin_path().is_none());
    assert_eq!(rt.uninstall()["ok"], false, "nothing left to remove");
    assert_eq!(rt.detect()["available"][0]["id"], BLOOMERY_VERSION);
}
