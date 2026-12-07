//! The hardware profile (`machine:profile`): what this machine is, as the
//! model recommendations need it, kept in `<data>/machine-profile.json` so
//! the Models page can answer before a fresh probe (`nvidia-smi`,
//! `vulkaninfo`) finishes.
//!
//! It records what the machine *has*, not what is free right now: totals,
//! never the free figures the fit planner reads per load. A saved profile is
//! reused for a week, and probed again sooner when the installed engine build
//! changes or the caller asks.

use crate::probe::{Machine, engine_record, run_ok};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Duration;

const FILE: &str = "machine-profile.json";
/// 2 (2026-12-05): physical cores and RAM bandwidth, for the speed estimates.
const FORMAT: u32 = 2;
const MAX_AGE: Duration = Duration::from_secs(7 * 24 * 3600);

/// One GPU, as the probe found it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Gpu {
    pub name: String,
    /// Total memory on the card; on Apple Silicon, the shared pool.
    pub vram_bytes: f64,
    /// GPU core count, where the OS reports one (Apple Silicon): it separates
    /// variants that share a name but not a memory bus.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cores: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cpu {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Logical processors.
    pub cores: usize,
    /// Physical cores, what prompt processing on the CPU scales with.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub physical_cores: Option<usize>,
    /// Peak system-memory bandwidth from the memory's own speed and width
    /// ([`ram_bandwidth_from_cim`]); read on Windows only for now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memory_bandwidth_g_bps: Option<f64>,
}

/// The engine build installed, from its record.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineBuild {
    pub backend: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareProfile {
    pub format: u32,
    /// When the probe ran, in ms since the epoch.
    pub probed_at: u64,
    pub platform: String,
    pub arch: String,
    pub release: String,
    pub cpu: Cpu,
    pub ram_bytes: f64,
    /// One memory pool for CPU and GPU (Apple Silicon).
    pub unified: bool,
    pub gpus: Vec<Gpu>,
    /// Compute backends the machine can run (`cuda`, `vulkan`, `metal`, `cpu`).
    pub backends: Vec<String>,
    pub engine: Option<EngineBuild>,
    /// Free space where models are stored; read fresh on every answer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disk_free_bytes: Option<f64>,
}

/// `"gpu-core-count" = 40` from `ioreg -c IOAccelerator`.
pub fn ioreg_gpu_cores(stdout: &str) -> Option<u32> {
    let at = stdout.find("\"gpu-core-count\"")?;
    let rest = stdout[at..].split_once('=')?.1.trim_start();
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    digits.parse().ok()
}

/// The widest memory bus a desktop has: two 64-bit channels, however many
/// modules share them. Workstations with more channels are under-counted,
/// never over (an estimate should under-promise).
const MAX_BUS_BITS: f64 = 128.0;

/// Peak RAM bandwidth in GB/s from `Win32_PhysicalMemory` lines of
/// `ConfiguredClockSpeed|Speed|DataWidth`: the slowest module's transfer rate
/// (MT/s) times the bus width the modules make, up to [`MAX_BUS_BITS`].
/// Two DDR5-8000 modules: 8000 x 128 / 8 = 128 GB/s.
pub fn ram_bandwidth_from_cim(stdout: &str) -> Option<f64> {
    let (mut mts, mut bits) = (f64::INFINITY, 0.0);
    for line in stdout.lines().map(str::trim).filter(|l| !l.is_empty()) {
        let f: Vec<f64> = line.split('|').map(|x| x.trim().parse().unwrap_or(0.0)).collect();
        let rate = match f.as_slice() {
            [configured, ..] if *configured > 0.0 => *configured,
            [_, speed, ..] if *speed > 0.0 => *speed,
            _ => continue,
        };
        mts = mts.min(rate);
        bits += f.get(2).copied().filter(|w| *w > 0.0).unwrap_or(64.0);
    }
    (bits > 0.0).then(|| (mts * bits.min(MAX_BUS_BITS) / 8.0 / 1000.0).round())
}

/// This machine's RAM bandwidth, where the OS says what the memory is.
async fn ram_bandwidth() -> Option<f64> {
    if !cfg!(windows) {
        return None;
    }
    let script = r#"Get-CimInstance Win32_PhysicalMemory | ForEach-Object { "$($_.ConfiguredClockSpeed)|$($_.Speed)|$($_.DataWidth)" }"#;
    let out = run_ok("powershell.exe", &["-NoProfile", "-NonInteractive", "-Command", script], Duration::from_secs(8))
        .await?;
    ram_bandwidth_from_cim(&out)
}

/// The installed engine's build, from `<data>/engine/engine.json`.
pub fn engine_build(data_dir: Option<&Path>) -> Option<EngineBuild> {
    let record = engine_record(data_dir?)?;
    let backend = record.get("backend")?.as_str()?.to_string();
    let version = record.get("version").and_then(|v| v.as_str()).map(str::to_string);
    Some(EngineBuild { backend, version })
}

/// A saved profile still describes this machine: recent, same format, same engine build.
pub fn still_current(saved: &HardwareProfile, engine: &Option<EngineBuild>, now: u64) -> bool {
    saved.format == FORMAT
        && now.saturating_sub(saved.probed_at) < MAX_AGE.as_millis() as u64
        && saved.engine == *engine
}

fn write_atomic(path: &Path, text: &str) -> std::io::Result<()> {
    nekko_js::fs::atomic_write(path, text.as_bytes(), Default::default())
}

impl Machine {
    fn profile_path(&self) -> Option<PathBuf> {
        self.data_dir().map(|d| d.join(FILE))
    }

    /// `machine:profile`: the saved profile while it is current, else a fresh
    /// probe, saved for next time. `refresh` always probes.
    pub async fn profile(&self, refresh: bool) -> HardwareProfile {
        let engine = engine_build(self.data_dir());
        let disk_free = match self.data_dir().map(Path::to_path_buf) {
            Some(dir) => tokio::task::spawn_blocking(move || crate::probe::disk_free(&dir)).await.ok().flatten(),
            None => None,
        };
        let path = self.profile_path();
        if !refresh
            && let Some(saved) = path
                .as_ref()
                .and_then(|p| std::fs::read(p).ok())
                .and_then(|b| serde_json::from_slice::<HardwareProfile>(&b).ok())
            && still_current(&saved, &engine, nekko_js::now_ms())
        {
            return HardwareProfile { disk_free_bytes: disk_free, ..saved };
        }
        let mut profile = self.probe_profile(engine).await;
        profile.disk_free_bytes = disk_free;
        if let Some(p) = path
            && let Ok(text) = serde_json::to_string_pretty(&profile)
        {
            // Best-effort: a profile that cannot be saved is still the answer.
            let _ = write_atomic(&p, &text);
        }
        profile
    }

    async fn probe_profile(&self, engine: Option<EngineBuild>) -> HardwareProfile {
        let facts = self.facts().await;
        let (cpu_model, cpu_cores) = {
            let sys = sysinfo::System::new_with_specifics(
                sysinfo::RefreshKind::nothing().with_cpu(sysinfo::CpuRefreshKind::nothing()),
            );
            let model = sys.cpus().first().map(|c| nekko_js::trim(c.brand()).to_string()).filter(|m| !m.is_empty());
            (model, sys.cpus().len())
        };
        let physical_cores = sysinfo::System::physical_core_count();
        let memory_bandwidth_g_bps = ram_bandwidth().await;
        let apple_cores = if cfg!(target_os = "macos") {
            run_ok("ioreg", &["-r", "-d", "1", "-w", "0", "-c", "IOAccelerator"], Duration::from_secs(4))
                .await
                .as_deref()
                .and_then(ioreg_gpu_cores)
        } else {
            None
        };
        HardwareProfile {
            format: FORMAT,
            probed_at: nekko_js::now_ms(),
            platform: facts.platform,
            arch: facts.arch,
            release: facts.release,
            cpu: Cpu { model: cpu_model, cores: cpu_cores, physical_cores, memory_bandwidth_g_bps },
            ram_bytes: facts.ram_total,
            unified: facts.unified,
            gpus: facts
                .devices
                .into_iter()
                .map(|d| Gpu {
                    name: d.name,
                    vram_bytes: d.total_bytes,
                    cores: if facts.unified { apple_cores } else { None },
                })
                .collect(),
            backends: facts.backends,
            engine,
            disk_free_bytes: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(probed_at: u64, engine: Option<EngineBuild>) -> HardwareProfile {
        HardwareProfile {
            format: FORMAT,
            probed_at,
            platform: "win32".into(),
            arch: "x64".into(),
            release: "10.0.26100".into(),
            cpu: Cpu { model: None, cores: 16, physical_cores: None, memory_bandwidth_g_bps: None },
            ram_bytes: 64.0 * 1024.0 * 1024.0 * 1024.0,
            unified: false,
            gpus: vec![],
            backends: vec!["cuda".into(), "vulkan".into()],
            engine,
            disk_free_bytes: None,
        }
    }

    #[test]
    fn ram_bandwidth_is_the_slowest_module_over_at_most_two_channels() {
        // Two DDR5 modules rated 5600, running at 8000 (EXPO).
        assert_eq!(ram_bandwidth_from_cim("8000|5600|64\r\n8000|5600|64\r\n"), Some(128.0));
        // Four modules still share two channels; the slowest sets the pace.
        assert_eq!(ram_bandwidth_from_cim("3200|3200|64\n3200|3200|64\n2933|3200|64\n3200|3200|64"), Some(47.0));
        // No configured speed: the rated one. LPDDR5X reports narrow modules.
        assert_eq!(ram_bandwidth_from_cim("0|6400|64"), Some(51.0));
        assert_eq!(ram_bandwidth_from_cim(&"7500|7500|16\n".repeat(8)), Some(120.0));
        assert_eq!(ram_bandwidth_from_cim(""), None);
        assert_eq!(ram_bandwidth_from_cim("0|0|64"), None);
    }

    #[test]
    fn reads_the_gpu_core_count() {
        let out = "+-o AGXAcceleratorG17X  <class AGXAcceleratorG17X>\n    {\n      \"model\" = \"Apple M5 Max\"\n      \"gpu-core-count\" = 40\n    }";
        assert_eq!(ioreg_gpu_cores(out), Some(40));
        assert_eq!(ioreg_gpu_cores("\"model\" = \"Apple M1\""), None);
    }

    #[test]
    fn a_saved_profile_is_reused_until_it_ages_or_the_engine_changes() {
        let cuda = Some(EngineBuild { backend: "cuda".into(), version: Some("b11224".into()) });
        let day = 24 * 3600 * 1000;
        let saved = profile(10 * day, cuda.clone());
        assert!(still_current(&saved, &cuda, 12 * day));
        assert!(!still_current(&saved, &cuda, 18 * day), "a week old");
        let vulkan = Some(EngineBuild { backend: "vulkan".into(), version: Some("b11224".into()) });
        assert!(!still_current(&saved, &vulkan, 11 * day), "another build");
        assert!(!still_current(&saved, &None, 11 * day), "engine removed");
        assert!(!still_current(&HardwareProfile { format: 0, ..saved }, &cuda, 11 * day), "an older format");
    }

    #[test]
    fn round_trips_as_camel_case_json() {
        let p = HardwareProfile {
            gpus: vec![Gpu { name: "NVIDIA GeForce RTX 5090".into(), vram_bytes: 34_359_738_368.0, cores: None }],
            ..profile(1, None)
        };
        let v = serde_json::to_value(&p).unwrap();
        assert_eq!(v["gpus"][0]["vramBytes"], serde_json::json!(34_359_738_368.0));
        assert!(v["gpus"][0].get("cores").is_none());
        assert_eq!(serde_json::from_value::<HardwareProfile>(v).unwrap(), p);
    }
}
