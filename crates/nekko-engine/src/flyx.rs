//! flyx as a managed runtime: a single-binary NVIDIA inference server for GGUFs.
//! NVIDIA RTX 30 series and newer only. Apache-2.0.
//! Pinned to v0.2.3: https://github.com/enwove/flyx/releases/tag/v0.2.3

use crate::download::{After, Downloads, Request, Signal, Verify};
use nekko_tools::path::native as path;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

pub const FLYX_VERSION: &str = "0.2.3";

const WIN_URL: &str =
    "https://github.com/enwove/flyx/releases/download/v0.2.3/flyx-0.2.3-windows-x86_64-cuda13.exe";
const WIN_SHA256: &str = "0c44479ffd8d230848cfd2380fe640d611e05996f4d8676dce40c784a035799c";
const WIN_BYTES: u64 = 59_979_776;

const LINUX_URL: &str =
    "https://github.com/enwove/flyx/releases/download/v0.2.3/flyx-0.2.3-linux-x86_64-cuda13.tar.gz";
const LINUX_SHA256: &str = "89664b10000913bfc1fb98a84735eecde28ee0685908dd957851902a35cfc730";
const LINUX_BYTES: u64 = 54_736_671;

const MARKER: &str = "installed.json";

pub struct FlyxRuntime {
    pub dir: String,
    pub platform: String,
    pub arch: String,
    pub downloads: Downloads,
    last_error: Mutex<Option<String>>,
}

fn is_file(p: &str) -> bool {
    std::fs::metadata(p).is_ok_and(|m| m.is_file())
}

impl FlyxRuntime {
    pub fn new(dir: String, platform: String, arch: String, downloads: Downloads) -> Arc<Self> {
        Arc::new(Self { dir, platform, arch, downloads, last_error: Mutex::new(None) })
    }

    pub fn supported(&self) -> bool {
        (self.platform == "win32" || self.platform == "linux") && self.arch == "x64"
    }

    fn bin_name(&self) -> &'static str {
        if self.platform == "win32" { "flyx.exe" } else { "flyx" }
    }

    fn managed_bin(&self) -> String {
        path::join(&[&self.dir, self.bin_name()])
    }

    fn installed(&self) -> bool {
        self.supported() && is_file(&path::join(&[&self.dir, MARKER]))
    }

    pub fn bin_path(&self) -> Option<String> {
        self.installed().then(|| self.managed_bin())
    }

    pub fn detect(&self) -> Value {
        if !self.supported() {
            return json!({
                "available": [],
                "reason": "flyx runs on Windows and Linux on x64 with an NVIDIA RTX 30 series or newer.",
            });
        }
        if self.installed() {
            return json!({
                "binPath": self.managed_bin(),
                "source": "managed",
                "backend": "cuda",
                "version": format!("flyx {FLYX_VERSION}"),
                "available": [{ "id": FLYX_VERSION }],
            });
        }
        let reason = self.last_error.lock().unwrap().clone()
            .unwrap_or_else(|| "flyx is not installed yet.".into());
        json!({ "available": [{ "id": FLYX_VERSION }], "reason": reason })
    }

    pub fn preview(&self) -> Value {
        if !self.supported() {
            return Value::Null;
        }
        let (url, bytes) = if self.platform == "win32" { (WIN_URL, WIN_BYTES) } else { (LINUX_URL, LINUX_BYTES) };
        let file = url.rsplit('/').next().unwrap_or("flyx").to_string();
        json!({
            "runtime": "flyx",
            "version": format!("flyx {FLYX_VERSION}"),
            "sizeBytes": bytes,
            "files": [{ "name": file, "sizeBytes": bytes }],
        })
    }

    pub async fn install(self: &Arc<Self>) -> Value {
        if !self.supported() {
            return json!({ "ok": false, "message": "flyx runs on Windows and Linux on x64." });
        }
        if self.installed() {
            return json!({ "ok": true, "message": "flyx is already installed." });
        }
        let win = self.platform == "win32";
        let (url, expected_sha, _bytes) =
            if win { (WIN_URL, WIN_SHA256, WIN_BYTES) } else { (LINUX_URL, LINUX_SHA256, LINUX_BYTES) };
        if let Err(e) = nekko_tools::nodefs::mkdir_p(&self.dir) {
            return json!({ "ok": false, "message": e });
        }
        // Windows: binary lands directly at dest. Linux: tar.gz lands at dest, extracted in `after`.
        let dest =
            if win { path::join(&[&self.dir, "flyx.exe"]) } else { path::join(&[&self.dir, "flyx-linux.tar.gz"]) };
        *self.last_error.lock().unwrap() = None;

        let sha = expected_sha.to_string();
        let verify: Verify = Arc::new(move |file: String| {
            let sha = sha.clone();
            Box::pin(async move {
                let actual =
                    tokio::task::spawn_blocking(move || crate::install::sha256_file(&file)).await.ok().flatten();
                (actual.as_deref() != Some(sha.as_str()))
                    .then(|| "flyx download checksum did not match.".into())
            })
        });

        let me = self.clone();
        let after: After = Arc::new(move |file: String, signal: Signal| {
            let me = me.clone();
            Box::pin(async move {
                if signal.aborted() {
                    return Some("Aborted".into());
                }
                if me.platform == "linux" {
                    let dir = me.dir.clone();
                    if let Some(err) =
                        tokio::task::spawn_blocking(move || finish_linux(&file, &dir)).await.ok().flatten()
                    {
                        let message = format!("flyx install failed: {err}");
                        *me.last_error.lock().unwrap() = Some(message.clone());
                        return Some(message);
                    }
                }
                std::fs::write(
                    path::join(&[&me.dir, MARKER]),
                    json!({ "version": FLYX_VERSION }).to_string(),
                )
                .map_err(|e| {
                    let m = format!("Could not write flyx marker: {e}");
                    *me.last_error.lock().unwrap() = Some(m.clone());
                    m
                })
                .err()
            })
        });

        let req = Request {
            id: "engine:flyx:flyx".into(),
            kind: "engine".into(),
            label: format!("flyx {FLYX_VERSION}"),
            target: "flyx".into(),
            url: url.into(),
            dest,
            verify: Some(verify),
            after: Some(after),
            ..Request::default()
        };
        let job = self.downloads.start(req);
        json!({ "ok": true, "message": "Installing flyx.", "jobId": job["id"] })
    }

    pub fn uninstall(&self) -> Value {
        if !std::path::Path::new(&self.dir).exists() {
            return json!({ "ok": false, "message": "flyx is not installed here." });
        }
        let _ = std::fs::remove_dir_all(&self.dir);
        json!({ "ok": true, "message": "Removed flyx." })
    }
}

/// Extract the Linux tar.gz, find the `flyx` binary, and place it in `dir`.
fn finish_linux(archive: &str, dir: &str) -> Option<String> {
    let tmp = path::join(&[dir, "extract_tmp"]);
    let _ = std::fs::remove_dir_all(&tmp);
    if let Err(e) = std::fs::create_dir_all(&tmp) {
        return Some(format!("Could not create extraction directory: {e}"));
    }
    let out = std::process::Command::new("tar").args(["xzf", archive, "-C", &tmp]).output();
    let _ = std::fs::remove_file(archive);
    match out {
        Err(e) => return Some(format!("tar extraction failed: {e}")),
        Ok(o) if !o.status.success() => {
            return Some(format!("tar extraction failed: {}", String::from_utf8_lossy(&o.stderr)))
        }
        Ok(_) => {}
    }
    let Some(bin_src) = find_binary(&tmp, "flyx") else {
        return Some("Could not find the flyx binary in the archive.".into());
    };
    let bin_dst = path::join(&[dir, "flyx"]);
    if let Err(e) = std::fs::rename(&bin_src, &bin_dst) {
        return Some(format!("Could not place flyx binary: {e}"));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&bin_dst, std::fs::Permissions::from_mode(0o755));
    }
    let _ = std::fs::remove_dir_all(&tmp);
    None
}

/// Walk a directory tree and return the path of the first file named `name`.
fn find_binary(dir: &str, name: &str) -> Option<String> {
    let entries = std::fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Some(found) = find_binary(&path.to_string_lossy(), name) {
                return Some(found);
            }
        } else if path.file_name().and_then(|n| n.to_str()) == Some(name) {
            return Some(path.to_string_lossy().into_owned());
        }
    }
    None
}
