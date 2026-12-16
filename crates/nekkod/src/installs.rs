//! The model server's runtimes, installed from the daemon
//! (`nekko-engine::install`, `mlx` and `airllm`): `engine:install`,
//! `engine:uninstall`, `engine:installPreview`, `engine:detect` and
//! `engine:installedBin`. The daemon writes `<data>/engine`; the install
//! jobs run in the same queue as the model downloads. The model server is
//! stopped before its files are replaced, and a runtime is not uninstalled
//! under it.

use nekko_engine::airllm::AirLlmRuntime;
use nekko_engine::basalt::BasaltRuntime;
use nekko_engine::bloomery::BloomeryRuntime;
use nekko_engine::download::Downloads;
use nekko_engine::flyx::FlyxRuntime;
use nekko_engine::install::{InstallIo, Installer, SystemIo, VcOptions};
use nekko_engine::mlx::MlxRuntime;
use nekko_tools::path::native as path;
use serde_json::{Value, json};
use std::sync::Arc;

pub const CHANNELS: &[&str] = &[
    "engine:install",
    "engine:installLatest",
    "engine:uninstall",
    "engine:installPreview",
    "engine:detect",
    "engine:installedBin",
];

pub struct Installs {
    pub llama: Arc<Installer>,
    diffusion: Arc<Installer>,
    mlx: Arc<MlxRuntime>,
    airllm: Arc<AirLlmRuntime>,
    pub basalt: Arc<BasaltRuntime>,
    flyx: Arc<FlyxRuntime>,
    bloomery: Arc<BloomeryRuntime>,
    queue: Downloads,
    engine: Arc<crate::engine::Engine>,
}

pub(crate) fn platform() -> &'static str {
    if cfg!(windows) {
        "win32"
    } else if cfg!(target_os = "macos") {
        "darwin"
    } else {
        "linux"
    }
}

pub(crate) fn arch() -> &'static str {
    if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" }
}

/// This machine's platform when AirLLM runs on it.
pub fn airllm_platform() -> Option<&'static str> {
    nekko_engine::airllm::supported(platform(), arch()).then(platform)
}

/// Whether the model server is running. Before the server is set, the
/// daemon serving the engine's port says so instead.
fn server_running(engine: &crate::engine::Engine) -> bool {
    match engine.server.get() {
        Some(server) => server.is_running(),
        None => engine.router.serving().is_some(),
    }
}

impl Installs {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        data_dir: &str,
        queue: Downloads,
        settings: Arc<nekko_settings::SettingsStore>,
        machine: Arc<nekko_machine::Machine>,
        engine: Arc<crate::engine::Engine>,
        github_api: Option<String>,
    ) -> Arc<Self> {
        let io = Arc::new(SystemIo { client: reqwest::Client::new(), github_api });
        let engine_dir = path::join(&[data_dir, "engine"]);
        let gpu = {
            let machine = machine.clone();
            Arc::new(move || {
                let machine = machine.clone();
                Box::pin(async move { machine.gpu_stats().await.map(|s| s.to_value()) }) as nekko_engine::BoxFuture<_>
            })
        };
        let adapters_cache: Arc<tokio::sync::OnceCell<Vec<Value>>> = Arc::default();
        let adapters = Arc::new(move || {
            let cache = adapters_cache.clone();
            Box::pin(async move { cache.get_or_init(nekko_engine::gpu_adapters::probe).await.clone() })
                as nekko_engine::BoxFuture<_>
        });
        let external = {
            let settings = settings.clone();
            Arc::new(move || nekko_js::truthy_str(settings.get().get("engineBinPath")).map(str::to_string))
        };
        let before_replace = {
            let engine = engine.clone();
            Arc::new(move || {
                let engine = engine.clone();
                // Windows will not replace a running server's files.
                Box::pin(async move {
                    if server_running(&engine)
                        && let Some(server) = engine.server.get()
                    {
                        server.stop().await;
                    }
                }) as nekko_engine::BoxFuture<()>
            })
        };
        let vc = VcOptions {
            system_dir: None,
            runtime_dir: std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(|d| d.to_string_lossy().into_owned())),
        };
        let installer =
            |runtime: &'static str, dir: String, external: Arc<dyn Fn() -> Option<String> + Send + Sync>| {
                Installer::new(
                    runtime,
                    dir,
                    platform().into(),
                    arch().into(),
                    io.clone() as Arc<dyn InstallIo>,
                    queue.clone(),
                    gpu.clone(),
                    adapters.clone(),
                    external,
                    before_replace.clone(),
                    Arc::new(nekko_js::now_ms_f64),
                    vc.clone(),
                )
            };
        let llama = installer("llama", engine_dir.clone(), external);
        let diffusion = installer("diffusion", path::join(&[&engine_dir, "diffusion"]), Arc::new(|| None));
        let mlx = MlxRuntime::new(
            path::join(&[&engine_dir, "mlx"]),
            platform().into(),
            arch().into(),
            io.clone(),
            queue.clone(),
        );
        let airllm = AirLlmRuntime::new(
            path::join(&[&engine_dir, "airllm"]),
            platform().into(),
            arch().into(),
            io.clone(),
            queue.clone(),
        );
        let basalt = BasaltRuntime::new(
            path::join(&[&engine_dir, "basalt"]),
            platform().into(),
            arch().into(),
            io,
            queue.clone(),
        );
        let flyx =
            FlyxRuntime::new(path::join(&[&engine_dir, "flyx"]), platform().into(), arch().into(), queue.clone());
        let bloomery = BloomeryRuntime::new(
            path::join(&[&engine_dir, "bloomery"]),
            platform().into(),
            arch().into(),
            queue.clone(),
        );
        Arc::new(Self { llama, diffusion, mlx, airllm, basalt, flyx, bloomery, queue, engine })
    }

    fn installer(&self, runtime: &str) -> &Arc<Installer> {
        if runtime == "diffusion" { &self.diffusion } else { &self.llama }
    }

    /// Install the best llama.cpp for this machine and wait until it is in
    /// place. Dropping the wait cancels the download.
    pub async fn install_llama(&self) -> Result<(), String> {
        struct Stop<'a>(&'a Downloads, String);
        impl Drop for Stop<'_> {
            fn drop(&mut self) {
                if self.0.is_active(&self.1) {
                    self.0.cancel(&self.1);
                }
            }
        }
        let started = self.llama.install(None, None, None, None).await;
        let message =
            |v: &Value| v.get("message").and_then(Value::as_str).unwrap_or("The engine was not installed.").to_string();
        let Some(id) = started.get("jobId").and_then(Value::as_str) else { return Err(message(&started)) };
        let job = Stop(&self.queue, id.to_string());
        while self.queue.is_active(&job.1) {
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        }
        match self.queue.list().iter().find(|j| j["id"] == *job.1) {
            Some(j) if j["state"] != "done" => Err(message(j)),
            _ => Ok(()),
        }
    }

    pub async fn mlx_dflash2_bin_path(&self) -> Option<String> {
        self.mlx.dflash2_bin_path().await
    }

    pub fn flyx_bin_path(&self) -> Option<String> {
        self.flyx.bin_path()
    }

    pub fn bloomery_bin_path(&self) -> Option<String> {
        self.bloomery.bin_path()
    }

    /// Where Bloomery keeps its caches (`BLOOMERY_CACHE`), inside its install.
    pub fn bloomery_cache_dir(&self) -> String {
        self.bloomery.cache_dir()
    }

    /// AirLLM's server script and its layers folder, once it is installed.
    pub fn airllm_paths(&self) -> Option<(String, String)> {
        self.airllm.bin_path()?;
        Some((self.airllm.script_path().ok()?, self.airllm.layers_dir()))
    }

    /// `nvidia-smi`'s compute capability and driver version for every GPU. The
    /// first good reading is cached for the process lifetime; a failed one is
    /// not kept, so the next call asks again.
    async fn cuda_reading(&self) -> Option<String> {
        use std::sync::OnceLock;
        static CACHE: OnceLock<String> = OnceLock::new();
        if let Some(cached) = CACHE.get() {
            return Some(cached.clone());
        }
        let io = nekko_engine::install::SystemIo { client: reqwest::Client::new(), github_api: None };
        let result = nekko_engine::install::InstallIo::run(
            &io,
            "nvidia-smi".into(),
            nekko_engine::builds::CUDA_QUERY.iter().map(|s| s.to_string()).collect(),
            5000,
        )
        .await;
        if let Some(text) = result.as_ref().filter(|t| nekko_engine::builds::flyx_capable_from(Some(t)).is_some()) {
            let _ = CACHE.set(text.clone());
        }
        result
    }

    /// Whether every GPU meets flyx's floor (Ampere, compute cap >= 8.0, driver >= 580).
    pub async fn flyx_hw_ok(&self) -> Option<bool> {
        nekko_engine::builds::flyx_capable_from(self.cuda_reading().await.as_deref())
    }

    /// Whether every GPU meets Bloomery's floor (Ampere, compute cap >= 8.6, driver >= 580).
    pub async fn bloomery_hw_ok(&self) -> Option<bool> {
        nekko_engine::builds::bloomery_capable_from(self.cuda_reading().await.as_deref())
    }

    /// The lowest compute capability among the GPUs: which Bloomery build to fetch.
    async fn min_compute_cap(&self) -> Option<f64> {
        nekko_engine::builds::min_compute_cap(self.cuda_reading().await.as_deref())
    }

    /// Whether every GPU meets Basalt's floor (Blackwell, compute cap >= 12.0, driver >= 580).
    pub async fn basalt_hw_ok(&self) -> Option<bool> {
        nekko_engine::builds::basalt_capable_from(self.cuda_reading().await.as_deref())
    }

    /// Drop a deleted model's split layers: they can be as big as the model.
    pub fn forget_airllm_layers(&self, model_id: &str) {
        let dir = path::join(&[&self.airllm.layers_dir(), &nekko_engine::airllm::layer_key(model_id)]);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Basalt's binary, app directory, and CUDA runtime directory, once installed.
    /// The cudart_dir should be prepended to PATH when spawning Basalt.
    pub fn basalt_paths(&self) -> Option<(String, String, String)> {
        Some((self.basalt.bin_path()?, self.basalt.app_dir()?, self.basalt.cudart_dir()))
    }

    /// One runtime's install state (`detect`).
    pub async fn detect(&self, runtime: &str) -> Value {
        match runtime {
            "mlx" => self.mlx.detect().await,
            "airllm" => self.airllm.detect(),
            "basalt" => self.basalt.detect(),
            "flyx" => self.flyx.detect(),
            "bloomery" => self.bloomery.detect(),
            _ => self.installer(runtime).detect().await,
        }
    }

    pub async fn route(&self, channel: &str, args: &[Value]) -> Result<Value, String> {
        // `runtime = 'llama'` when left out; a build id only when one is given.
        let text = |i: usize| args.get(i).and_then(Value::as_str).filter(|s| !s.is_empty());
        Ok(match channel {
            "engine:install" => {
                let (build, runtime) = (text(0), text(1).unwrap_or("llama"));
                match runtime {
                    "mlx" => self.mlx.install().await,
                    "airllm" => self.airllm.install().await,
                    "basalt" => self.basalt.install().await,
                    "flyx" => self.flyx.install().await,
                    "bloomery" => self.bloomery.install(self.min_compute_cap().await).await,
                    _ => self.installer(runtime).install(build, None, None, None).await,
                }
            }
            "engine:installLatest" => {
                // Installs the newest published llama.cpp release (GitHub /releases/latest).
                // Used when the engine is already at the pinned release but a probe found
                // an incompatibility; the user clicks "Get newest llama.cpp".
                // Re-use the installed build variant so the latest release stays on the
                // same backend (CPU/CUDA/Vulkan/Metal) the user already has installed.
                let runtime = text(0).unwrap_or("llama");
                let installer = self.installer(runtime);
                let build_id_owned = installer.installed_build_id();
                let build_id = build_id_owned.as_deref();
                installer.install_tag("latest", build_id, None, None, None).await
            }
            "engine:installPreview" => {
                let (runtime, build) = (text(0).unwrap_or("llama"), text(1));
                match runtime {
                    "mlx" => self.mlx.preview(),
                    "airllm" => self.airllm.preview(),
                    "basalt" => self.basalt.preview(),
                    "flyx" => self.flyx.preview(),
                    "bloomery" => self.bloomery.preview(self.min_compute_cap().await),
                    _ => self.installer(runtime).preview(build).await,
                }
            }
            "engine:uninstall" => {
                let runtime = text(0).unwrap_or("llama");
                if server_running(&self.engine) {
                    return Ok(
                        json!({ "ok": false, "message": "Stop the model server before uninstalling a runtime." }),
                    );
                }
                let prefix = format!("engine:{runtime}:");
                let busy = self
                    .queue
                    .list()
                    .iter()
                    .filter_map(|j| j.get("id").and_then(Value::as_str).map(str::to_string))
                    .any(|id| id.starts_with(&prefix) && self.queue.is_active(&id));
                if busy {
                    return Ok(json!({
                        "ok": false,
                        "message": "Wait for the runtime installation to finish or cancel it before uninstalling.",
                    }));
                }
                match runtime {
                    "mlx" => self.mlx.uninstall(),
                    "airllm" => self.airllm.uninstall(),
                    "basalt" => self.basalt.uninstall(),
                    "flyx" => self.flyx.uninstall(),
                    "bloomery" => self.bloomery.uninstall(),
                    _ => self.installer(runtime).uninstall(),
                }
            }
            "engine:detect" => self.detect(text(0).unwrap_or("llama")).await,
            // Without the GPU probe, so the tray can ask every few seconds.
            "engine:installedBin" => match text(0).unwrap_or("llama") {
                "mlx" => json!(self.mlx.bin_path().await),
                "airllm" => json!(self.airllm.bin_path()),
                "basalt" => json!(self.basalt.bin_path()),
                "flyx" => json!(self.flyx.bin_path()),
                "bloomery" => json!(self.bloomery.bin_path()),
                runtime => json!(self.installer(runtime).installed_bin().await),
            },
            other => return Err(format!("{other} is not an install channel")),
        })
    }
}
