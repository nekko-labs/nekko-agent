//! AirLLM as a runtime: pinned `uv` (a tracked download job) makes a Python
//! under the engine folder and installs pinned `airllm` (with PyTorch) into
//! it. AirLLM has no server of its own, so the model server runs
//! `airllm_server.py` in that Python. It streams a model one layer at a time
//! from disk, so a model far bigger than the graphics card fits, slowly.
//! Decision 0129.

use crate::download::{After, Downloads, Signal};
use crate::mlx::MlxIo;
use nekko_tools::path::native as path;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

/// Pinned so an install is reproducible.
pub const AIRLLM_VERSION: &str = "4.0.1";
const SCRIPT: &str = include_str!("airllm_server.py");
const SCRIPT_NAME: &str = "nekko_airllm_server.py";
/// Written last, so a half-finished install is never taken for one.
const MARKER: &str = "installed.json";

/// Where AirLLM runs: an Apple Silicon Mac (MLX), or Linux and Windows on x64
/// (PyTorch, CUDA on an NVIDIA card, the CPU otherwise).
pub fn supported(platform: &str, arch: &str) -> bool {
    crate::uv::asset(platform, arch).is_some()
}

/// On a Mac AirLLM runs only Llama-style models; elsewhere any causal LM.
pub fn runs_architecture(platform: &str, model_type: Option<&str>) -> Result<(), String> {
    if platform == "darwin" && !matches!(model_type, Some("llama" | "mistral")) {
        return Err("AirLLM on a Mac runs Llama and Mistral-style models only.".into());
    }
    Ok(())
}

/// The synthetic build AirLLM has.
pub fn airllm_build(platform: &str, arch: &str) -> Value {
    let mac = platform == "darwin";
    json!({
        "id": "airllm",
        "platform": platform,
        "arch": arch,
        "backend": if mac { "metal" } else { "cuda" },
        "label": "AirLLM (layer streaming)",
        "requires": if mac {
            "An Apple Silicon Mac. Runs Llama and Mistral-style models."
        } else {
            "An NVIDIA graphics card (it runs on the CPU otherwise, far slower)."
        },
        "assetPattern": "airllm",
    })
}

/// A file-system-safe folder name for a model's split layers.
pub fn layer_key(model_id: &str) -> String {
    model_id.chars().map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') { c } else { '_' }).collect()
}

/// The disk a first load needs for the split, by compression (weights only shrink).
pub fn split_bytes(size: f64, compression: &str) -> f64 {
    size * match compression {
        "4bit" => 0.3,
        "8bit" => 0.55,
        _ => 1.0,
    }
}

pub struct AirLlmRuntime {
    /// `<engine>/airllm`.
    pub dir: String,
    pub platform: String,
    pub arch: String,
    pub io: Arc<dyn MlxIo>,
    pub downloads: Downloads,
    last_error: Mutex<Option<String>>,
}

fn is_file(p: &str) -> bool {
    std::fs::metadata(p).is_ok_and(|m| m.is_file())
}

impl AirLlmRuntime {
    pub fn new(dir: String, platform: String, arch: String, io: Arc<dyn MlxIo>, downloads: Downloads) -> Arc<Self> {
        Arc::new(Self { dir, platform, arch, io, downloads, last_error: Mutex::new(None) })
    }

    pub fn supported(&self) -> bool {
        supported(&self.platform, &self.arch)
    }

    fn mac(&self) -> bool {
        self.platform == "darwin"
    }

    fn python(&self) -> String {
        if self.platform == "win32" {
            path::join(&[&self.dir, "venv", "Scripts", "python.exe"])
        } else {
            path::join(&[&self.dir, "venv", "bin", "python"])
        }
    }

    fn installed(&self) -> bool {
        self.supported() && is_file(&path::join(&[&self.dir, MARKER]))
    }

    /// The Python that runs the server; managed installs only.
    pub fn bin_path(&self) -> Option<String> {
        self.installed().then(|| self.python())
    }

    /// The server script, rewritten when this build's copy differs, so an app
    /// update reaches an install made by an older one.
    pub fn script_path(&self) -> Result<String, String> {
        let p = path::join(&[&self.dir, SCRIPT_NAME]);
        if std::fs::read_to_string(&p).ok().as_deref() != Some(SCRIPT) {
            std::fs::write(&p, SCRIPT).map_err(|e| format!("Could not write the AirLLM server script: {e}"))?;
        }
        Ok(p)
    }

    /// Where every model's split layers live; removed with the runtime.
    pub fn layers_dir(&self) -> String {
        path::join(&[&self.dir, "layers"])
    }

    pub fn detect(&self) -> Value {
        if !self.supported() {
            return json!({
                "available": [],
                "reason": "AirLLM runs on Apple Silicon Macs, and on x64 Windows and Linux.",
            });
        }
        let build = airllm_build(&self.platform, &self.arch);
        if self.installed() {
            return json!({
                "binPath": self.python(),
                "source": "managed",
                "version": format!("airllm {AIRLLM_VERSION}"),
                "available": [build],
                "recommended": build,
            });
        }
        let reason = self.last_error.lock().unwrap().clone().unwrap_or_else(|| "AirLLM is not installed yet.".into());
        json!({ "available": [build], "recommended": build, "reason": reason })
    }

    pub fn preview(&self) -> Value {
        let Some(asset) = crate::uv::asset(&self.platform, &self.arch) else { return Value::Null };
        let uv: u64 = 17 * 1024 * 1024;
        // PyTorch is most of it: the CUDA wheels are a couple of gigabytes.
        let total: u64 = if self.mac() { 600 } else { 2600 } * 1024 * 1024;
        json!({
            "runtime": "airllm",
            "version": format!("airllm {AIRLLM_VERSION} (uv {})", crate::uv::UV_VERSION),
            "build": airllm_build(&self.platform, &self.arch),
            "sizeBytes": total,
            "files": [
                { "name": asset, "sizeBytes": uv },
                { "name": format!("Python, PyTorch and airllm {AIRLLM_VERSION}"), "sizeBytes": total - uv },
            ],
        })
    }

    /// Download uv as a tracked job, then have it install AirLLM.
    pub async fn install(self: &Arc<Self>) -> Value {
        let Some(asset) = crate::uv::asset(&self.platform, &self.arch) else {
            return json!({ "ok": false, "message": "AirLLM runs on Apple Silicon Macs, and on x64 Windows and Linux." });
        };
        if self.installed() {
            return json!({ "ok": true, "message": "AirLLM is already installed." });
        }
        let asset = match crate::uv::release_asset(self.io.as_ref(), asset).await {
            Ok(asset) => asset,
            Err(message) => return json!({ "ok": false, "message": message }),
        };
        let uv_dir = path::join(&[&self.dir, "uv"]);
        if let Err(e) = nekko_tools::nodefs::mkdir_p(&uv_dir) {
            return json!({ "ok": false, "message": e });
        }
        *self.last_error.lock().unwrap() = None;
        let me = self.clone();
        let after: After = Arc::new(move |file: String, signal: Signal| {
            let me = me.clone();
            Box::pin(async move {
                match me.finish(&file, &signal).await {
                    Ok(()) => None,
                    Err(e) => {
                        let message = format!("AirLLM install failed: {e}");
                        *me.last_error.lock().unwrap() = Some(message.clone());
                        Some(message)
                    }
                }
            })
        });
        let job = crate::uv::start(
            &self.downloads,
            &asset,
            &uv_dir,
            crate::uv::Job {
                id: "engine:airllm:airllm".into(),
                label: format!("AirLLM (airllm {AIRLLM_VERSION})"),
                target: "airllm".into(),
            },
            after,
        );
        json!({ "ok": true, "message": "Installing AirLLM.", "jobId": job["id"] })
    }

    /// Unpack uv, make the Python, install AirLLM into it, and write the script.
    async fn finish(&self, file: &str, signal: &Signal) -> Result<(), String> {
        let aborted = || if signal.aborted() { Err("This operation was aborted".to_string()) } else { Ok(()) };
        aborted()?;
        let uv_dir = path::join(&[&self.dir, "uv"]);
        let uv = crate::uv::unpack(self.io.as_ref(), file, &uv_dir, &self.platform).await?;
        let s = |x: &str| x.to_string();
        // Everything uv writes stays under the engine folder.
        let env: Vec<(String, String)> = [
            ("UV_PYTHON_INSTALL_DIR", path::join(&[&self.dir, "python"])),
            ("UV_CACHE_DIR", path::join(&[&self.dir, "cache"])),
            ("UV_NO_MODIFY_PATH", s("1")),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v))
        .collect();
        aborted()?;
        // uv reaches PyPI, its Python mirror and PyTorch's index itself; the switch still applies.
        let hosts: &[&str] = if self.mac() { &["pypi.org"] } else { &["pypi.org", "download.pytorch.org"] };
        for host in hosts {
            nekko_net::check("models", host)?;
        }
        let venv = path::join(&[&self.dir, "venv"]);
        self.io.exec(uv.clone(), vec![s("venv"), s("--python"), s("3.12"), venv], env.clone()).await?;
        aborted()?;
        let mut args = vec![s("pip"), s("install"), s("--python"), self.python()];
        if self.mac() {
            args.extend([format!("airllm=={AIRLLM_VERSION}"), s("mlx")]);
        } else {
            // The PyTorch build that matches this machine's NVIDIA driver, or the CPU one.
            args.extend([s("--torch-backend"), s("auto"), format!("airllm=={AIRLLM_VERSION}"), s("bitsandbytes")]);
        }
        let installed = self.io.exec(uv, args, env).await;
        for host in hosts {
            let ev = nekko_net::Event::new("connect").host(*host);
            nekko_net::record("models", if let Err(e) = &installed { ev.error(e) } else { ev });
        }
        installed?;
        if !is_file(&self.python()) {
            return Err("AirLLM installed but its Python was not where uv puts it.".into());
        }
        self.script_path()?;
        // The package cache is only for installing; it is most of the bytes.
        let _ = std::fs::remove_dir_all(path::join(&[&self.dir, "cache"]));
        std::fs::write(path::join(&[&self.dir, MARKER]), json!({ "airllm": AIRLLM_VERSION }).to_string())
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn uninstall(&self) -> Value {
        // A half-finished install is removed too: it can hold gigabytes.
        if !std::path::Path::new(&self.dir).exists() {
            return json!({ "ok": false, "message": "AirLLM is not installed here." });
        }
        let _ = std::fs::remove_dir_all(&self.dir);
        json!({ "ok": true, "message": "Removed AirLLM and its prepared layers. Models are kept." })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runs_where_uv_is_published_and_only_llama_style_on_a_mac() {
        assert!(supported("darwin", "arm64") && supported("linux", "x64") && supported("win32", "x64"));
        assert!(!supported("darwin", "x64") && !supported("linux", "arm64"));
        assert!(runs_architecture("darwin", Some("llama")).is_ok());
        assert!(runs_architecture("darwin", Some("qwen3")).is_err());
        assert!(runs_architecture("linux", Some("qwen3")).is_ok());
        assert_eq!(airllm_build("win32", "x64")["backend"], "cuda");
        assert_eq!(airllm_build("darwin", "arm64")["backend"], "metal");
    }

    #[test]
    fn layer_folders_are_safe_names_and_compression_needs_less_disk() {
        assert_eq!(layer_key("hf:meta-llama/Llama-3.1-70B"), "hf_meta-llama_Llama-3.1-70B");
        assert!(split_bytes(100.0, "4bit") < split_bytes(100.0, "8bit"));
        assert_eq!(split_bytes(100.0, "none"), 100.0);
    }

    /// The server script's own checks (message flattening, tool-call parsing),
    /// where a Python is on PATH.
    #[test]
    fn the_server_script_passes_its_self_test() {
        let dir = std::env::temp_dir().join(format!("airllm-script-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join(SCRIPT_NAME);
        std::fs::write(&script, SCRIPT).unwrap();
        let Ok(out) = std::process::Command::new("python3").arg("-I").arg(&script).arg("--self-test").output() else {
            return;
        };
        std::fs::remove_dir_all(&dir).ok();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    }
}
