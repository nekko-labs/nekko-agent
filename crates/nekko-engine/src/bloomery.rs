//! Bloomery as a managed runtime: a Rust inference server for GGUF models
//! that splits a mixture-of-experts model across the GPU, host RAM and NVMe,
//! so it can run models larger than the card. A drop-in `llama-server`
//! (OpenAI and Anthropic APIs). NVIDIA RTX 30 series and newer, driver 580 or
//! newer. MIT.
//! Pinned to v0.4.6: https://github.com/midagedev/bloomery/releases/tag/v0.4.6
//!
//! Each release ships one CUDA build per GPU generation. The install picks it
//! from the lowest compute capability `nvidia-smi` reports, as Bloomery's own
//! installer does: `sm120a` for Blackwell (RTX 50 series, RTX PRO Blackwell),
//! `sm86` for Ampere and Ada (RTX 30 and 40 series), `sm121a` for the DGX
//! Spark's GB10 (Linux arm64). Only the server is kept: the archive's
//! quantizer is deleted after unpacking.

use crate::download::{After, Downloads, Request, Signal, Verify};
use nekko_tools::path::native as path;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

pub const BLOOMERY_VERSION: &str = "0.4.6";

const BASE_URL: &str = "https://github.com/midagedev/bloomery/releases/download/v0.4.6";

/// One release archive: the build id, its file, SHA-256 and download size,
/// and the bytes it takes on disk once unpacked (the server binary and, on
/// Windows, the Visual C++ runtime beside it).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Build {
    pub id: &'static str,
    pub file: &'static str,
    pub sha256: &'static str,
    pub bytes: u64,
    pub disk_bytes: u64,
}

const WIN_SM120A: Build = Build {
    id: "windows-x86_64-cuda-sm120a",
    file: "bloomery-0.4.6-windows-x86_64-cuda-sm120a.zip",
    sha256: "d5bd0be7ac876109e06c8c75bd954a8d560582a3507a8adb082ad8b411aaf04f",
    bytes: 35_519_544,
    disk_bytes: 98_752_128,
};
const WIN_SM86: Build = Build {
    id: "windows-x86_64-cuda-sm86",
    file: "bloomery-0.4.6-windows-x86_64-cuda-sm86.zip",
    sha256: "dc443e4eb09e357769262594599cb2a0f0e073c6ffbffa8da3343ba17a1b2b53",
    bytes: 34_867_835,
    disk_bytes: 96_818_816,
};
const LINUX_SM120A: Build = Build {
    id: "linux-x86_64-cuda-sm120a",
    file: "bloomery-0.4.6-linux-x86_64-cuda-sm120a.tar.gz",
    sha256: "e879314ab74f15512544a6e42555a38f9f9c6e75cba82bc3d70ad2e4c9368be0",
    bytes: 48_396_434,
    disk_bytes: 128_485_240,
};
const LINUX_SM86: Build = Build {
    id: "linux-x86_64-cuda-sm86",
    file: "bloomery-0.4.6-linux-x86_64-cuda-sm86.tar.gz",
    sha256: "25be69b491ddbfcc12cb7dee1e7d1e9b214da9f963dfa419a379e3d12a8e4050",
    bytes: 38_486_618,
    disk_bytes: 105_029_800,
};
const LINUX_ARM64_SM121A: Build = Build {
    id: "linux-aarch64-cuda-sm121a",
    file: "bloomery-0.4.6-linux-aarch64-cuda-sm121a.tar.gz",
    sha256: "4f31b5dc8337df0e9e84a709ddf26e1573ffa181031852160b7fc5d606643868",
    bytes: 47_513_418,
    disk_bytes: 125_579_760,
};

/// The build for this platform and the lowest compute capability among its
/// GPUs (`None` when `nvidia-smi` did not answer: the Ampere/Ada build, the
/// one Bloomery's installer falls back to). `None` where Bloomery ships no
/// CUDA build (macOS, Windows on Arm).
pub fn build_for(platform: &str, arch: &str, min_cap: Option<f64>) -> Option<Build> {
    let blackwell = min_cap.is_some_and(|c| c >= 12.0);
    match (platform, arch) {
        ("win32", "x64") => Some(if blackwell { WIN_SM120A } else { WIN_SM86 }),
        ("linux", "x64") => Some(if blackwell { LINUX_SM120A } else { LINUX_SM86 }),
        ("linux", "arm64") => Some(LINUX_ARM64_SM121A),
        _ => None,
    }
}

const MARKER: &str = "installed.json";
/// The unpacked release, beside the marker.
const APP: &str = "app";

pub struct BloomeryRuntime {
    pub dir: String,
    pub platform: String,
    pub arch: String,
    pub downloads: Downloads,
    last_error: Mutex<Option<String>>,
}

fn is_file(p: &str) -> bool {
    std::fs::metadata(p).is_ok_and(|m| m.is_file())
}

impl BloomeryRuntime {
    pub fn new(dir: String, platform: String, arch: String, downloads: Downloads) -> Arc<Self> {
        Arc::new(Self { dir, platform, arch, downloads, last_error: Mutex::new(None) })
    }

    pub fn supported(&self) -> bool {
        build_for(&self.platform, &self.arch, None).is_some()
    }

    fn bin_name(&self) -> &'static str {
        if self.platform == "win32" { "bloomery-serve.exe" } else { "bloomery-serve" }
    }

    fn managed_bin(&self) -> String {
        path::join(&[&self.dir, APP, "bin", self.bin_name()])
    }

    /// Where Bloomery keeps what it writes (its header and prompt caches),
    /// so nothing lands in the user's home folder and Uninstall removes it.
    pub fn cache_dir(&self) -> String {
        path::join(&[&self.dir, "cache"])
    }

    fn installed(&self) -> bool {
        self.supported() && is_file(&path::join(&[&self.dir, MARKER])) && is_file(&self.managed_bin())
    }

    /// The build the marker recorded at install.
    fn installed_build(&self) -> Option<String> {
        let text = std::fs::read_to_string(path::join(&[&self.dir, MARKER])).ok()?;
        serde_json::from_str::<Value>(&text).ok()?.get("build")?.as_str().map(str::to_string)
    }

    pub fn bin_path(&self) -> Option<String> {
        self.installed().then(|| self.managed_bin())
    }

    pub fn detect(&self) -> Value {
        if !self.supported() {
            return json!({
                "available": [],
                "reason": "Bloomery runs on Windows and Linux with an NVIDIA RTX 30 series or newer.",
            });
        }
        if self.installed() {
            let build = self.installed_build().unwrap_or_default();
            return json!({
                "binPath": self.managed_bin(),
                "source": "managed",
                "backend": "cuda",
                "version": format!("bloomery {BLOOMERY_VERSION}"),
                "build": build,
                "available": [{ "id": BLOOMERY_VERSION }],
            });
        }
        let reason = self.last_error.lock().unwrap().clone().unwrap_or_else(|| "Bloomery is not installed yet.".into());
        json!({ "available": [{ "id": BLOOMERY_VERSION }], "reason": reason })
    }

    /// What an install would fetch, for the confirmation: `sizeBytes` is the
    /// disk it takes once unpacked; each file is listed at its download size.
    pub fn preview(&self, min_cap: Option<f64>) -> Value {
        let Some(build) = build_for(&self.platform, &self.arch, min_cap) else {
            return Value::Null;
        };
        json!({
            "runtime": "bloomery",
            "version": format!("bloomery {BLOOMERY_VERSION}"),
            "build": { "id": build.id },
            "sizeBytes": build.disk_bytes,
            "files": [{ "name": build.file, "sizeBytes": build.bytes }],
        })
    }

    pub async fn install(self: &Arc<Self>, min_cap: Option<f64>) -> Value {
        let Some(build) = build_for(&self.platform, &self.arch, min_cap) else {
            return json!({ "ok": false, "message": "Bloomery runs on Windows and Linux with an NVIDIA GPU." });
        };
        if self.installed() {
            return json!({ "ok": true, "message": "Bloomery is already installed." });
        }
        if let Err(e) = nekko_tools::nodefs::mkdir_p(&self.dir) {
            return json!({ "ok": false, "message": e });
        }
        let dest = path::join(&[&self.dir, build.file]);
        *self.last_error.lock().unwrap() = None;

        let sha = build.sha256.to_string();
        let verify: Verify = Arc::new(move |file: String| {
            let sha = sha.clone();
            Box::pin(async move {
                let actual =
                    tokio::task::spawn_blocking(move || crate::install::sha256_file(&file)).await.ok().flatten();
                (actual.as_deref() != Some(sha.as_str())).then(|| "Bloomery download checksum did not match.".into())
            })
        });

        let me = self.clone();
        let after: After = Arc::new(move |file: String, signal: Signal| {
            let me = me.clone();
            Box::pin(async move {
                if signal.aborted() {
                    return Some("Aborted".into());
                }
                let (dir, bin) = (me.dir.clone(), me.bin_name());
                let unpacked = tokio::task::spawn_blocking(move || unpack(&file, &dir, bin)).await;
                let failed = match unpacked {
                    Ok(None) => None,
                    Ok(Some(err)) => Some(err),
                    Err(e) => Some(e.to_string()),
                };
                if let Some(err) = failed {
                    let message = format!("Bloomery install failed: {err}");
                    *me.last_error.lock().unwrap() = Some(message.clone());
                    return Some(message);
                }
                let marker = json!({ "version": BLOOMERY_VERSION, "build": build.id });
                std::fs::write(path::join(&[&me.dir, MARKER]), marker.to_string())
                    .map_err(|e| {
                        let m = format!("Could not write the Bloomery marker: {e}");
                        *me.last_error.lock().unwrap() = Some(m.clone());
                        m
                    })
                    .err()
            })
        });

        let req = Request {
            id: "engine:bloomery:bloomery".into(),
            kind: "engine".into(),
            label: format!("Bloomery {BLOOMERY_VERSION}"),
            target: "bloomery".into(),
            url: format!("{BASE_URL}/{}", build.file),
            dest,
            verify: Some(verify),
            after: Some(after),
            ..Request::default()
        };
        let job = self.downloads.start(req);
        json!({ "ok": true, "message": "Installing Bloomery.", "jobId": job["id"] })
    }

    pub fn uninstall(&self) -> Value {
        if !std::path::Path::new(&self.dir).exists() {
            return json!({ "ok": false, "message": "Bloomery is not installed here." });
        }
        let _ = std::fs::remove_dir_all(&self.dir);
        json!({ "ok": true, "message": "Removed Bloomery." })
    }
}

/// Unpack the release archive into `<dir>/app`, keeping its `bin/` folder and
/// licence and dropping the quantizer. `None` when the server binary is in place.
fn unpack(archive: &str, dir: &str, bin: &str) -> Option<String> {
    let tmp = path::join(&[dir, "extract_tmp"]);
    let app = path::join(&[dir, APP]);
    let _ = std::fs::remove_dir_all(&tmp);
    let _ = std::fs::remove_dir_all(&app);
    if let Err(e) = std::fs::create_dir_all(&tmp) {
        return Some(format!("Could not create the extraction folder: {e}"));
    }
    let result = extract(archive, &tmp);
    let _ = std::fs::remove_file(archive);
    if let Err(e) = result {
        let _ = std::fs::remove_dir_all(&tmp);
        return Some(e);
    }
    // The archive holds one folder named for the release (`bloomery-0.4.6-...`).
    let root = std::fs::read_dir(&tmp)
        .ok()
        .and_then(|entries| entries.flatten().map(|e| e.path()).find(|p| p.join("bin").join(bin).is_file()));
    let Some(root) = root else {
        let _ = std::fs::remove_dir_all(&tmp);
        return Some("Could not find bloomery-serve in the archive.".into());
    };
    if let Err(e) = std::fs::rename(&root, &app) {
        let _ = std::fs::remove_dir_all(&tmp);
        return Some(format!("Could not place Bloomery: {e}"));
    }
    let _ = std::fs::remove_dir_all(&tmp);
    for quantizer in ["bloomery-quantize", "bloomery-quantize.exe"] {
        let _ = std::fs::remove_file(path::join(&[&app, "bin", quantizer]));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path::join(&[&app, "bin", bin]), std::fs::Permissions::from_mode(0o755));
    }
    None
}

/// `tar` reads both the `.tar.gz` and (Windows 10 and later, bsdtar) the
/// `.zip`; PowerShell's Expand-Archive is the fallback for a zip.
fn extract(archive: &str, dest: &str) -> Result<(), String> {
    let gz = archive.ends_with(".tar.gz");
    let mut cmd = std::process::Command::new("tar");
    cmd.args([if gz { "-xzf" } else { "-xf" }, archive, "-C", dest]);
    no_window(&mut cmd);
    let tar = cmd.output();
    match &tar {
        Ok(o) if o.status.success() => return Ok(()),
        _ if gz => {
            return Err(match tar {
                Ok(o) => format!("tar extraction failed: {}", String::from_utf8_lossy(&o.stderr).trim()),
                Err(e) => format!("tar extraction failed: {e}"),
            });
        }
        _ => {}
    }
    let quote = |s: &str| s.replace('\'', "''");
    let mut ps = std::process::Command::new("powershell");
    ps.args([
        "-NoProfile",
        "-Command",
        &format!("Expand-Archive -LiteralPath '{}' -DestinationPath '{}' -Force", quote(archive), quote(dest)),
    ]);
    no_window(&mut ps);
    match ps.output() {
        Ok(o) if o.status.success() => Ok(()),
        Ok(o) => Err(format!("unzip failed: {}", String::from_utf8_lossy(&o.stderr).trim())),
        Err(e) => Err(format!("unzip failed: {e}")),
    }
}

fn no_window(cmd: &mut std::process::Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

/// Whether a failed Bloomery start was Bloomery refusing the file itself (no
/// seat serves its architecture, exit 65 `unsupported`), read from the
/// `error` event it prints on stdout. Any other failure (memory, the driver)
/// is a real failure, not a reason to try llama.cpp.
pub fn refused_as_unsupported(log: &[String]) -> bool {
    log.iter().any(|line| {
        line.contains("\"event\":\"error\"")
            && serde_json::from_str::<Value>(line.trim())
                .ok()
                .is_some_and(|e| e.get("code").and_then(Value::as_str) == Some("unsupported"))
    })
}

/// The message of Bloomery's `error` event, when a start printed one.
pub fn error_message(log: &[String]) -> Option<String> {
    log.iter().rev().find_map(|line| {
        let event = serde_json::from_str::<Value>(line.trim()).ok()?;
        (event.get("event").and_then(Value::as_str) == Some("error"))
            .then(|| event.get("message").and_then(Value::as_str).map(str::to_string))
            .flatten()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_build_follows_the_platform_and_the_oldest_card() {
        assert_eq!(build_for("win32", "x64", Some(12.0)).unwrap().id, "windows-x86_64-cuda-sm120a");
        assert_eq!(build_for("win32", "x64", Some(8.9)).unwrap().id, "windows-x86_64-cuda-sm86");
        assert_eq!(build_for("linux", "x64", Some(12.0)).unwrap().id, "linux-x86_64-cuda-sm120a");
        assert_eq!(build_for("linux", "x64", Some(8.6)).unwrap().id, "linux-x86_64-cuda-sm86");
        // The DGX Spark's GB10 is the only Linux arm64 build.
        assert_eq!(build_for("linux", "arm64", Some(12.1)).unwrap().id, "linux-aarch64-cuda-sm121a");
        // No reading: the Ampere/Ada build, as Bloomery's installer falls back.
        assert_eq!(build_for("win32", "x64", None).unwrap().id, "windows-x86_64-cuda-sm86");
        assert!(build_for("darwin", "arm64", Some(12.0)).is_none());
        assert!(build_for("win32", "arm64", None).is_none());
        for b in [WIN_SM120A, WIN_SM86, LINUX_SM120A, LINUX_SM86, LINUX_ARM64_SM121A] {
            assert!(b.file.contains(b.id) && b.file.contains(BLOOMERY_VERSION), "{}", b.file);
            assert_eq!(b.sha256.len(), 64);
            assert!(b.disk_bytes > b.bytes);
        }
    }

    #[test]
    fn only_an_unsupported_refusal_sends_the_model_to_llama_cpp() {
        let unsupported = vec![
            r#"{"schema":"bloomery.event/1","event":"bound","url":"http://127.0.0.1:1","phase":"loading"}"#.to_string(),
            "bloomery-serve: a first start on a new card can compile the GPU code for it".to_string(),
            r#"{"schema":"bloomery.event/1","event":"error","exit":65,"code":"unsupported","message":"x.gguf is a gemma4 file, which no seat serves"}"#.to_string(),
        ];
        assert!(refused_as_unsupported(&unsupported));
        assert_eq!(error_message(&unsupported).as_deref(), Some("x.gguf is a gemma4 file, which no seat serves"));
        let driver = vec![
            r#"{"schema":"bloomery.event/1","event":"error","exit":1,"code":"refused","message":"DriverError(208, \"resource already mapped\")"}"#.to_string(),
        ];
        assert!(!refused_as_unsupported(&driver));
        assert_eq!(error_message(&driver).as_deref(), Some("DriverError(208, \"resource already mapped\")"));
        // Text that only mentions the word is not the event.
        assert!(!refused_as_unsupported(&["the code was \"unsupported\" once".to_string()]));
        assert!(error_message(&[]).is_none());
    }

    #[test]
    fn unpacking_keeps_the_server_and_drops_the_quantizer() {
        let base = std::env::temp_dir().join(format!("nekko-bloomery-unpack-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let release = base.join("src").join("bloomery-0.4.6-linux-x86_64-cuda-sm86");
        std::fs::create_dir_all(release.join("bin")).unwrap();
        std::fs::write(release.join("bin").join("bloomery-serve"), b"server").unwrap();
        std::fs::write(release.join("bin").join("bloomery-quantize"), b"quantizer").unwrap();
        std::fs::write(release.join("LICENSE"), b"MIT").unwrap();
        let engine = base.join("engine");
        std::fs::create_dir_all(&engine).unwrap();
        let archive = engine.join("bloomery.tar.gz");
        let made = std::process::Command::new("tar")
            .arg("-czf")
            .arg(&archive)
            .arg("-C")
            .arg(base.join("src"))
            .arg("bloomery-0.4.6-linux-x86_64-cuda-sm86")
            .status()
            .unwrap();
        assert!(made.success());
        let (archive, engine_dir) = (archive.to_string_lossy().into_owned(), engine.to_string_lossy().into_owned());
        assert_eq!(unpack(&archive, &engine_dir, "bloomery-serve"), None);
        let bin = engine.join("app").join("bin");
        assert_eq!(std::fs::read(bin.join("bloomery-serve")).unwrap(), b"server");
        assert!(!bin.join("bloomery-quantize").exists());
        assert!(engine.join("app").join("LICENSE").is_file(), "the licence stays beside the binary");
        assert!(!std::path::Path::new(&archive).exists(), "the archive is removed once unpacked");
        assert!(!engine.join("extract_tmp").exists());
        // An archive without the server is refused, and leaves nothing to run.
        let empty = base.join("src").join("empty");
        std::fs::create_dir_all(&empty).unwrap();
        std::fs::write(empty.join("README.md"), b"no server here").unwrap();
        let bad = engine.join("bad.tar.gz");
        let made =
            std::process::Command::new("tar").arg("-czf").arg(&bad).arg("-C").arg(&empty).arg(".").status().unwrap();
        assert!(made.success());
        let err = unpack(&bad.to_string_lossy(), &engine_dir, "bloomery-serve").expect("refused");
        assert!(err.contains("bloomery-serve"), "{err}");
        assert!(!engine.join("app").exists());
        let _ = std::fs::remove_dir_all(&base);
    }
}
