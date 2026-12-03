//! Basalt's install channel: what it offers, what it refuses, what it removes.

use futures_util::StreamExt;
use nekko_engine::BoxFuture;
use nekko_engine::basalt::BasaltRuntime;
use nekko_engine::download::{self, Downloads, Reply};
use nekko_engine::install::InstallIo;
use nekko_engine::mlx::MlxIo;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// A network that serves the same wrong bytes for every URL, and a machine
/// with no tools: an archive that does not match its pinned checksum must stop
/// before anything is unpacked or run.
#[derive(Default)]
struct WrongBytes {
    requests: Mutex<Vec<String>>,
    execs: Mutex<Vec<String>>,
}

impl InstallIo for WrongBytes {
    fn get(
        &self,
        url: String,
        _: Vec<(String, String)>,
        _: Option<Duration>,
    ) -> BoxFuture<Result<(u16, Vec<u8>), String>> {
        self.requests.lock().unwrap().push(url);
        Box::pin(async { Ok((200, b"not what was pinned".to_vec())) })
    }
    fn run(&self, _: String, _: Vec<String>, _: u64) -> BoxFuture<Option<String>> {
        Box::pin(async { None })
    }
}

impl MlxIo for WrongBytes {
    fn exec(&self, cmd: String, _: Vec<String>, _: Vec<(String, String)>) -> BoxFuture<Result<String, String>> {
        self.execs.lock().unwrap().push(cmd);
        Box::pin(async { Ok(String::new()) })
    }
    fn which(&self, _: String) -> BoxFuture<Option<String>> {
        Box::pin(async { None })
    }
}

impl download::Fetch for WrongBytes {
    fn get(&self, url: String, _: Vec<(String, String)>) -> BoxFuture<Result<Reply, String>> {
        self.requests.lock().unwrap().push(url);
        Box::pin(async {
            Ok(Reply {
                status: 200,
                content_length: None,
                body: Some(futures_util::stream::iter(vec![Ok(b"not what was pinned".to_vec())]).boxed()),
            })
        })
    }
}

fn scratch(name: &str) -> String {
    let dir = std::env::temp_dir().join(format!("nekko-basalt-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir.to_string_lossy().into_owned()
}

fn runtime(dir: &str, platform: &str, arch: &str) -> (Arc<BasaltRuntime>, Arc<WrongBytes>, Downloads) {
    let io = Arc::new(WrongBytes::default());
    let downloads = Downloads::new(io.clone(), Arc::new(|| 0.0), |_| {});
    (BasaltRuntime::new(dir.into(), platform.into(), arch.into(), io.clone(), downloads.clone()), io, downloads)
}

#[tokio::test]
async fn it_is_offered_on_x64_windows_and_linux_with_the_cuda_runtime_in_its_size() {
    let dir = scratch("preview");
    for (platform, archive) in [("win32", "basalt-v0.6.2-windows-x64.zip"), ("linux", "basalt-v0.6.2-linux-x64.tar.gz")]
    {
        let (rt, _, _) = runtime(&dir, platform, "x64");
        let p = rt.preview();
        assert_eq!(p["runtime"], "basalt");
        let files = p["files"].as_array().unwrap();
        assert_eq!(files.len(), 2, "{p}");
        assert_eq!(files[0]["name"], archive);
        assert!(files[1]["name"].as_str().unwrap().starts_with("cudart-llama"), "{p}");
        assert!(files[1]["name"].as_str().unwrap().contains("cuda-13"), "{p}");
        let total: u64 = files.iter().map(|f| f["sizeBytes"].as_u64().unwrap()).sum();
        assert_eq!(p["sizeBytes"].as_u64().unwrap(), total);
        assert_eq!(rt.detect()["available"].as_array().unwrap().len(), 1);
    }
    for (platform, arch) in [("darwin", "arm64"), ("linux", "arm64"), ("win32", "arm64")] {
        let (rt, _, _) = runtime(&dir, platform, arch);
        assert!(!rt.supported());
        assert_eq!(rt.preview(), Value::Null);
        assert_eq!(rt.detect()["available"], json!([]));
        assert_eq!(rt.install().await["ok"], false);
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn an_archive_that_does_not_match_its_pinned_sha256_is_refused_and_nothing_runs() {
    let dir = scratch("sha-mismatch");
    let (rt, io, downloads) = runtime(&dir, "win32", "x64");
    let started = rt.install().await;
    assert_eq!(started["ok"], true, "{started}");
    let id = started["jobId"].clone();
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    let job = loop {
        if let Some(j) = downloads
            .list()
            .into_iter()
            .find(|j| j["id"] == id && matches!(j["state"].as_str(), Some("done" | "failed" | "cancelled")))
        {
            break j;
        }
        assert!(std::time::Instant::now() < deadline, "did not settle: {:?}", downloads.list());
        tokio::time::sleep(Duration::from_millis(5)).await;
    };
    assert_eq!(job["state"], "failed", "{job}");
    assert!(job.to_string().contains("checksum did not match"), "{job}");
    assert!(io.execs.lock().unwrap().is_empty(), "nothing is unpacked or installed after a bad archive");
    assert!(rt.bin_path().is_none());
    assert!(rt.detect().get("binPath").is_none());
    assert!(!std::path::Path::new(&dir).join("installed.json").exists());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn detect_and_uninstall_follow_the_marker() {
    let dir = scratch("detect");
    let (rt, _, _) = runtime(&dir, "linux", "x64");
    assert!(rt.bin_path().is_none() && rt.app_dir().is_none());
    assert_eq!(rt.uninstall()["ok"], true, "the folder exists, so there is something to remove");
    // Uninstalled: the folder is gone, and a second uninstall says so.
    assert_eq!(rt.uninstall()["ok"], false);
    // A finished install is the marker plus the binary.
    let root = std::path::Path::new(&dir).join("basalt-v0.6.2-linux-x64").join("bin");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("basalt"), "").unwrap();
    assert!(rt.bin_path().is_none(), "no marker: a half-finished install is not an install");
    std::fs::write(std::path::Path::new(&dir).join("installed.json"), "{}").unwrap();
    let d = rt.detect();
    assert!(d["binPath"].as_str().unwrap().ends_with("basalt"), "{d}");
    assert_eq!(d["version"], "basalt 0.6.2");
    assert_eq!(d["source"], "managed");
    assert!(rt.app_dir().unwrap().ends_with("basalt-v0.6.2-linux-x64"));
    assert!(rt.cudart_dir().ends_with("cudart"));
    assert_eq!(rt.uninstall()["ok"], true);
    assert!(rt.bin_path().is_none());
}
