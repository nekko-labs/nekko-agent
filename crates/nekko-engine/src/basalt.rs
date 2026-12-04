//! Basalt as a managed engine: downloads the pinned v0.6.2 release from
//! GitHub (direct asset URL, no runtime API lookup), extracts it, and installs
//! its Python requirements via uv. Runs `.basalt` packs on NVIDIA Blackwell
//! (RTX 50 series) hardware via `basalt serve --config <json>`.
//!
//! Basalt uses CUDA 13 DLLs. During install, the pinned CUDA 13 runtime from
//! the llama.cpp b12751 companion release is downloaded into
//! `<basalt_dir>/cudart/` so Basalt never depends on llama.cpp being installed.

use crate::download::{After, Downloads, Request, Signal, Verify};
use crate::install::sha256_file;
use crate::mlx::MlxIo;
use nekko_tools::path::native as path;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

/// Pinned release for reproducible installs.
pub const BASALT_VERSION: &str = "0.6.2";
const BASALT_TAG: &str = "v0.6.2";
/// Written last, so a half-finished install is never taken for one.
const MARKER: &str = "installed.json";

struct PinnedAsset {
    url: &'static str,
    sha256: &'static str,
    size_bytes: u64,
    /// The top-level folder the archive extracts into (e.g.
    /// `basalt-v0.6.2-windows-x64`).
    folder: &'static str,
    /// Binary name inside `<folder>/bin/`.
    bin_name: &'static str,
}

fn pinned_asset(platform: &str, arch: &str) -> Option<PinnedAsset> {
    match (platform, arch) {
        ("win32", "x64") => Some(PinnedAsset {
            url: "https://github.com/jesdga95/basalt/releases/download/v0.6.2/basalt-v0.6.2-windows-x64.zip",
            sha256: "e45980cdf510930a87d23b555529834fd3aaebc4120b9d1661c141bb91742dc7",
            size_bytes: 94_944_908,
            folder: "basalt-v0.6.2-windows-x64",
            bin_name: "basalt.exe",
        }),
        ("linux", "x64") => Some(PinnedAsset {
            url: "https://github.com/jesdga95/basalt/releases/download/v0.6.2/basalt-v0.6.2-linux-x64.tar.gz",
            sha256: "38bf309e4285b467b678baa8163281decb8a411e3da6b33e52019fc113e40af6",
            size_bytes: 97_057_844,
            folder: "basalt-v0.6.2-linux-x64",
            bin_name: "basalt",
        }),
        _ => None,
    }
}

/// The CUDA 13 runtime Basalt links against: llama.cpp's cudart companion
/// asset at the pinned release tag (b12751), checked against the sha256 GitHub
/// lists for it.
struct PinnedRuntime {
    url: &'static str,
    sha256: &'static str,
    size_bytes: u64,
}

fn pinned_cudart(platform: &str, arch: &str) -> Option<PinnedRuntime> {
    match (platform, arch) {
        ("win32", "x64") => Some(PinnedRuntime {
            url: "https://github.com/ggml-org/llama.cpp/releases/download/b12751/cudart-llama-bin-win-cuda-13.5-x64.zip",
            sha256: "c2bf4cc202bfbaaa7a0b75f5082457c3811326947bb216059b72839d844e9cba",
            size_bytes: 426_314_199,
        }),
        ("linux", "x64") => Some(PinnedRuntime {
            url: "https://github.com/ggml-org/llama.cpp/releases/download/b12751/cudart-llama-b12751-bin-ubuntu-cuda-13.5-x64.tar.gz",
            sha256: "fe797954bcfb5e9de3b18a14469dbdb11bacaebca82912682b5789328dea1353",
            size_bytes: 444_078_943,
        }),
        _ => None,
    }
}

fn is_file(p: &str) -> bool {
    std::fs::metadata(p).is_ok_and(|m| m.is_file())
}

pub struct BasaltRuntime {
    /// `<engine_dir>/basalt`.
    pub dir: String,
    pub platform: String,
    pub arch: String,
    pub io: Arc<dyn MlxIo>,
    pub downloads: Downloads,
    last_error: Mutex<Option<String>>,
}

impl BasaltRuntime {
    pub fn new(dir: String, platform: String, arch: String, io: Arc<dyn MlxIo>, downloads: Downloads) -> Arc<Self> {
        Arc::new(Self { dir, platform, arch, io, downloads, last_error: Mutex::new(None) })
    }

    pub fn supported(&self) -> bool {
        pinned_asset(&self.platform, &self.arch).is_some()
    }

    fn installed(&self) -> bool {
        self.supported() && is_file(&path::join(&[&self.dir, MARKER]))
    }

    /// The archive's own `.venv`: `basalt serve` looks for exactly this folder at
    /// the archive's top directory and runs its Python server with it.
    fn venv(&self) -> String {
        path::join(&[&self.archive_root().unwrap_or_else(|| self.dir.clone()), ".venv"])
    }

    fn python(&self) -> String {
        if self.platform == "win32" {
            path::join(&[&self.venv(), "Scripts", "python.exe"])
        } else {
            path::join(&[&self.venv(), "bin", "python"])
        }
    }

    /// The directory the archive extracted into (`<dir>/<folder>/`).
    fn archive_root(&self) -> Option<String> {
        let asset = pinned_asset(&self.platform, &self.arch)?;
        Some(path::join(&[&self.dir, asset.folder]))
    }

    /// The binary inside the extracted archive, installed or not yet.
    fn bin_file(&self) -> Option<String> {
        let asset = pinned_asset(&self.platform, &self.arch)?;
        let bin = path::join(&[&self.dir, asset.folder, "bin", asset.bin_name]);
        is_file(&bin).then_some(bin)
    }

    /// The binary that serves model packs, once installed.
    pub fn bin_path(&self) -> Option<String> {
        if !self.installed() {
            return None;
        }
        self.bin_file()
    }

    /// The app root (the extracted archive top-level folder), needed as the
    /// working directory when launching Basalt.
    pub fn app_dir(&self) -> Option<String> {
        self.installed().then(|| self.archive_root()).flatten()
    }

    /// The directory holding the CUDA 13 runtime libraries downloaded during
    /// install. Prepend this to PATH when spawning Basalt.
    pub fn cudart_dir(&self) -> String {
        path::join(&[&self.dir, "cudart"])
    }

    pub fn detect(&self) -> Value {
        if !self.supported() {
            return json!({
                "available": [],
                "reason": "Basalt runs on x64 Windows and Linux.",
            });
        }
        let build = basalt_build(&self.platform, &self.arch);
        if self.installed() {
            return json!({
                "binPath": self.bin_path(),
                "appDir": self.app_dir(),
                "source": "managed",
                "version": format!("basalt {BASALT_VERSION}"),
                "available": [build],
                "recommended": build,
            });
        }
        let reason = self.last_error.lock().unwrap().clone().unwrap_or_else(|| "Basalt is not installed yet.".into());
        json!({ "available": [build], "recommended": build, "reason": reason })
    }

    pub fn preview(&self) -> Value {
        let Some(asset) = pinned_asset(&self.platform, &self.arch) else { return Value::Null };
        let name = asset.url.rsplit('/').next().unwrap_or("basalt");
        let mut files = vec![json!({ "name": name, "sizeBytes": asset.size_bytes })];
        let mut total = asset.size_bytes;
        if let Some(rt) = pinned_cudart(&self.platform, &self.arch) {
            files.push(json!({ "name": rt.url.rsplit('/').next().unwrap_or("cudart"), "sizeBytes": rt.size_bytes }));
            total += rt.size_bytes;
        }
        json!({
            "runtime": "basalt",
            "version": format!("basalt {BASALT_VERSION}"),
            "build": basalt_build(&self.platform, &self.arch),
            "sizeBytes": total,
            "files": files,
        })
    }

    /// Start the archive download; the install finishes in the `after` callback.
    pub async fn install(self: &Arc<Self>) -> Value {
        let Some(asset) = pinned_asset(&self.platform, &self.arch) else {
            return json!({ "ok": false, "message": "Basalt runs on x64 Windows and Linux only." });
        };
        if self.installed() {
            return json!({ "ok": true, "message": "Basalt is already installed." });
        }
        if let Err(e) = nekko_tools::nodefs::mkdir_p(&self.dir) {
            return json!({ "ok": false, "message": e });
        }
        *self.last_error.lock().unwrap() = None;
        let archive_name = asset.url.rsplit('/').next().unwrap_or("basalt-archive");
        let dest = path::join(&[&self.dir, archive_name]);
        let want_sha256 = asset.sha256.to_string();
        let verify: Verify = Arc::new(move |p: String| {
            let want = want_sha256.clone();
            Box::pin(async move {
                let got = tokio::task::spawn_blocking(move || sha256_file(&p)).await.ok().flatten();
                (got.as_deref() != Some(want.as_str())).then(|| "Basalt archive checksum did not match.".to_string())
            })
        });
        let me = self.clone();
        let after: After = Arc::new(move |file: String, signal: Signal| {
            let me = me.clone();
            Box::pin(async move {
                match me.finish(&file, &signal).await {
                    Ok(()) => None,
                    Err(e) => {
                        let message = format!("Basalt install failed: {e}");
                        *me.last_error.lock().unwrap() = Some(message.clone());
                        Some(message)
                    }
                }
            })
        });
        let job = self.downloads.start(Request {
            id: "engine:basalt:basalt".into(),
            kind: "engine".into(),
            label: format!("Basalt {BASALT_VERSION}"),
            target: "basalt".into(),
            url: asset.url.to_string(),
            dest,
            verify: Some(verify),
            after: Some(after),
            ..Request::default()
        });
        json!({ "ok": true, "message": "Installing Basalt.", "jobId": job["id"] })
    }

    /// Download and extract the pinned CUDA 13 runtime from the llama.cpp b12751
    /// companion release into `<basalt_dir>/cudart/`. Basalt links against
    /// cudart at runtime; keeping it in its own folder avoids a dependency on
    /// llama.cpp being installed.
    async fn install_cudart(&self, signal: &Signal) -> Result<(), String> {
        let Some(rt) = pinned_cudart(&self.platform, &self.arch) else { return Ok(()) };
        if signal.aborted() {
            return Err("This operation was aborted".to_string());
        }
        nekko_net::check("models", "github.com")?;
        let (status, body) = self.io.get(rt.url.to_string(), Vec::new(), None).await?;
        if !(200..300).contains(&status) {
            return Err(format!("cudart download failed (HTTP {status})"));
        }
        let archive_name = rt.url.rsplit('/').next().unwrap_or("cudart");
        let cudart_dir = self.cudart_dir();
        nekko_tools::nodefs::mkdir_p(&cudart_dir)?;
        let archive_path = path::join(&[&cudart_dir, archive_name]);
        std::fs::write(&archive_path, body).map_err(|e| e.to_string())?;
        let got = {
            let p = archive_path.clone();
            tokio::task::spawn_blocking(move || sha256_file(&p)).await.ok().flatten()
        };
        if got.as_deref() != Some(rt.sha256) {
            let _ = std::fs::remove_file(&archive_path);
            return Err("The CUDA runtime download did not match its checksum.".into());
        }
        self.extract(&archive_path, &cudart_dir).await
    }

    /// Extract the archive, install Python requirements via uv, write the marker.
    async fn finish(&self, file: &str, signal: &Signal) -> Result<(), String> {
        let aborted = || {
            if signal.aborted() { Err("This operation was aborted".to_string()) } else { Ok(()) }
        };
        aborted()?;
        // Extract the basalt archive to the engine directory.
        self.extract(file, &self.dir).await?;
        // Verify the binary landed where expected.
        // (The marker is written last, so ask the file, not `bin_path`.)
        if self.bin_file().is_none() {
            return Err("Basalt installed but its binary was not found. The archive may have changed layout.".into());
        }
        aborted()?;
        // Download the CUDA 13 runtime into basalt's own cudart/ directory.
        self.install_cudart(signal).await?;
        aborted()?;
        // requirements.txt is inside the extracted archive; install it via uv.
        let req_path = match self.archive_root() {
            Some(root) => path::join(&[&root, "requirements.txt"]),
            None => return Err("Basalt archive root not found after extraction.".into()),
        };
        if is_file(&req_path) {
            nekko_net::check("models", "pypi.org")?;
            let Some(uv_asset_name) = crate::uv::asset(&self.platform, &self.arch) else {
                return Err("Basalt Python requirements could not be installed: no uv build for this platform.".into());
            };
            let uv_asset = crate::uv::release_asset(self.io.as_ref(), uv_asset_name)
                .await
                .map_err(|e| format!("Could not fetch uv for Basalt requirements: {e}"))?;
            aborted()?;
            let uv_dir = path::join(&[&self.dir, "uv"]);
            nekko_tools::nodefs::mkdir_p(&uv_dir)?;
            // Download uv inline (small binary, a few MB) using the same HTTP client.
            let uv_url = uv_asset.get("browser_download_url").map(nekko_js::display).unwrap_or_default();
            let (status, body) = self.io.get(uv_url, Vec::new(), None).await?;
            if !(200..300).contains(&status) {
                return Err(format!("uv download failed (HTTP {status})"));
            }
            let uv_archive = path::join(&[&uv_dir, uv_asset_name]);
            std::fs::write(&uv_archive, body).map_err(|e| e.to_string())?;
            aborted()?;
            let uv = crate::uv::unpack(self.io.as_ref(), &uv_archive, &uv_dir, &self.platform).await?;
            let s = |x: &str| x.to_string();
            let uv_env: Vec<(String, String)> = [
                ("UV_PYTHON_INSTALL_DIR", path::join(&[&self.dir, "python"])),
                ("UV_CACHE_DIR", path::join(&[&self.dir, "cache"])),
                ("UV_NO_MODIFY_PATH", s("1")),
            ]
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect();
            let venv = self.venv();
            self.io.exec(uv.clone(), vec![s("venv"), s("--python"), s("3.12"), venv], uv_env.clone()).await?;
            aborted()?;
            self.io
                .exec(uv, vec![s("pip"), s("install"), s("--python"), self.python(), s("-r"), req_path], uv_env)
                .await?;
            // The package cache is only for installing.
            let _ = std::fs::remove_dir_all(path::join(&[&self.dir, "cache"]));
        }
        std::fs::write(
            path::join(&[&self.dir, MARKER]),
            json!({ "basalt": BASALT_VERSION, "tag": BASALT_TAG }).to_string(),
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    async fn extract(&self, archive: &str, dest: &str) -> Result<(), String> {
        nekko_tools::nodefs::mkdir_p(dest)?;
        let s = |x: &str| x.to_string();
        let attempts: Vec<(String, Vec<String>)> = if archive.ends_with(".tar.gz") || archive.ends_with(".tgz") {
            vec![(s("tar"), vec![s("-xzf"), s(archive), s("-C"), s(dest)])]
        } else {
            vec![
                (s("tar"), vec![s("-xf"), s(archive), s("-C"), s(dest)]),
                (s("unzip"), vec![s("-o"), s("-q"), s(archive), s("-d"), s(dest)]),
                (
                    s("powershell"),
                    vec![
                        s("-NoProfile"),
                        s("-Command"),
                        format!(
                            "Expand-Archive -LiteralPath '{}' -DestinationPath '{}' -Force",
                            archive.replace('\'', "''"),
                            dest.replace('\'', "''"),
                        ),
                    ],
                ),
            ]
        };
        for (cmd, args) in attempts {
            if self.io.exec(cmd, args, vec![]).await.is_ok() {
                let _ = std::fs::remove_file(archive);
                return Ok(());
            }
        }
        Err("no archive tool available (tried tar, unzip, PowerShell)".into())
    }

    pub fn uninstall(&self) -> Value {
        if !std::path::Path::new(&self.dir).exists() {
            return json!({ "ok": false, "message": "Basalt is not installed here." });
        }
        let _ = std::fs::remove_dir_all(&self.dir);
        json!({ "ok": true, "message": "Removed Basalt. Models are kept." })
    }
}

/// The synthetic build Basalt presents (used in the Engines block).
pub fn basalt_build(platform: &str, arch: &str) -> Value {
    json!({
        "id": "basalt",
        "platform": platform,
        "arch": arch,
        "backend": "cuda",
        "label": "Basalt NVFP4",
        "requires": "NVIDIA RTX 50 series (Blackwell). Runs .basalt packs.",
        "assetPattern": "basalt",
    })
}

/// The JSON config template for `basalt serve --config <file>`.
/// `{port}` is the supervisor's placeholder, substituted at spawn time as a
/// bare number so the JSON stays valid (`"port":11234`, not `"port":"11234"`).
/// The alias is what basalt advertises under `/v1/models`.
pub fn config_template(pack_path: &str, alias: &str) -> String {
    let model = serde_json::to_string(pack_path).unwrap_or_else(|_| format!("\"{pack_path}\""));
    let alias_j = serde_json::to_string(alias).unwrap_or_else(|_| format!("\"{alias}\""));
    // {port} is NOT quoted: after substitution it is a JSON integer.
    format!(
        r#"{{"version":2,"models":[{{"model":{model},"alias":{alias_j},"max-context":65536,"parallel":1}}],"server":{{"host":"127.0.0.1","port":{{port}}}}}}"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn supported_on_x64_windows_and_linux_only() {
        assert!(pinned_asset("win32", "x64").is_some());
        assert!(pinned_asset("linux", "x64").is_some());
        assert!(pinned_asset("darwin", "arm64").is_none());
        assert!(pinned_asset("linux", "arm64").is_none());
    }

    #[test]
    fn config_template_embeds_port_placeholder_as_json_number() {
        let tmpl = config_template("/path/to/model.basalt", "basalt");
        // The placeholder must not be quoted so substitution yields a JSON number.
        assert!(tmpl.contains("\"port\":{port}"));
        assert!(!tmpl.contains("\"port\":\"{port}\""));
        // Verify that substitution produces parseable JSON.
        let json_str = tmpl.replace("{port}", "11234");
        let v: serde_json::Value = serde_json::from_str(&json_str).expect("valid JSON after port substitution");
        assert_eq!(v["server"]["port"], 11234);
        assert_eq!(v["models"][0]["alias"], "basalt");
    }
}
