//! The engines that can run a chat model, which of them this machine can
//! use, and which one is in use. The Models page's Engines block reads this
//! list as it is; nothing is installed or started here.
//!
//! An engine is tied to the files it reads (llama.cpp reads GGUF, MLX reads
//! MLX folders), so "in use" is a preference, not a switch: the engine in use
//! takes every model it can run, and a model only another engine can run
//! still goes to that one.

use regress::Regex;
use serde_json::{Map, Value, json};
use std::sync::OnceLock;

/// What the rules read about this computer.
#[derive(Debug, Clone, Default)]
pub struct Machine {
    /// `darwin`, `win32` or `linux`.
    pub platform: String,
    /// `arm64` or `x64`.
    pub arch: String,
    /// The graphics cards' names, as the GPU probe reports them.
    pub gpus: Vec<String>,
    /// Whether every NVIDIA GPU here meets flyx's compute-cap (>= 8.0, Ampere)
    /// and driver (>= 580) requirements. `None` means nvidia-smi did not answer.
    pub flyx_hw_ok: Option<bool>,
    /// Whether every NVIDIA GPU here is Blackwell (compute cap >= 12.0) on driver >= 580,
    /// which Basalt needs. `None` means nvidia-smi did not answer.
    pub basalt_hw_ok: Option<bool>,
    /// Whether every NVIDIA GPU here is Ampere (compute cap >= 8.6) or newer on
    /// driver >= 580, which Bloomery's CUDA 13 builds need. `None` means
    /// nvidia-smi did not answer.
    pub bloomery_hw_ok: Option<bool>,
}

struct Entry {
    id: &'static str,
    name: &'static str,
    /// One line: what it is and what it runs.
    detail: &'static str,
    /// The install channel's runtime id, when Nekko installs this engine itself.
    runtime: Option<&'static str>,
    /// Whether this version of Nekko can start it. An engine that is listed
    /// but not built yet is shown, never chosen.
    built: bool,
}

/// Every engine, in the order the ones this machine cannot run are listed.
const CATALOG: [Entry; 8] = [
    Entry {
        id: "llama",
        name: "llama.cpp",
        detail: "Runs any GGUF model, on every computer.",
        runtime: Some("llama"),
        built: true,
    },
    Entry {
        id: "mlx",
        name: "MLX",
        detail: "Apple's own framework. Runs MLX models.",
        runtime: Some("mlx"),
        built: true,
    },
    Entry {
        id: "omlx",
        name: "oMLX",
        detail: "MLX with batching and a prompt cache kept on disk.",
        runtime: None,
        built: false,
    },
    Entry {
        id: "basalt",
        name: "Basalt",
        detail: "Built for RTX 50 series cards. Runs its own model packs.",
        runtime: Some("basalt"),
        built: true,
    },
    Entry {
        id: "airllm",
        name: "AirLLM",
        detail: "Reads a model too big for this computer one layer at a time. Slow, for background work.",
        runtime: Some("airllm"),
        built: true,
    },
    Entry {
        id: "flyx",
        name: "flyx",
        detail: "An NVIDIA inference engine for GGUF models. Runs on RTX 30 series and newer.",
        runtime: Some("flyx"),
        built: true,
    },
    Entry {
        id: "bloomery",
        name: "Bloomery",
        detail: "Runs mixture-of-experts GGUF models bigger than the card, across graphics memory, RAM and disk. RTX 30 series and newer.",
        runtime: Some("bloomery"),
        built: true,
    },
    Entry {
        id: "squid5090",
        name: "squid5090",
        detail: "Built for one RTX 5090. Runs Inkling 2 Mini.",
        runtime: None,
        built: false,
    },
];

/// Fastest first, on hardware that can run each.
///
/// llama.cpp above MLX is measured: as Nekko runs it, with speculative
/// decoding on, llama.cpp returned a code edit 4.6x sooner than mlx-lm and
/// decoded chat 1.6x to 6.7x faster, where plain mlx-lm is 13 to 16% ahead of
/// plain llama.cpp (`docs/benchmarks.md`, Apple M5 Max). The rest is not
/// measured by us: squid5090 leads on what it is built for and reports on its
/// one GPU family, flyx is placed ahead of llama.cpp on NVIDIA (it runs GGUF
/// inference with a streaming CUDA path), Bloomery sits between flyx and
/// llama.cpp (its own measurements put it 20% ahead of llama.cpp in decode and
/// 41% in prefill on one RTX 5090, Qwen4-35B-A3B; not measured by us), and
/// oMLX sits with MLX until it is benchmarked the same way. Basalt is in
/// neither list: it runs only its own packs, so it is never chosen for speed
/// or stability.
pub const SPEED: [&str; 6] = ["squid5090", "flyx", "bloomery", "llama", "omlx", "mlx"];

/// Most stable first: the two that have run the most models for the longest,
/// then the newer ones in the order they have settled. Bloomery (0.4, a
/// release most days, a Windows build its authors call a preview) sits after flyx.
pub const STABILITY: [&str; 6] = ["mlx", "llama", "flyx", "bloomery", "omlx", "squid5090"];

/// Engines that can be explicitly chosen via "Use" but are never picked
/// automatically for speed or stability. Basalt is format-driven (only .basalt
/// packs) and not yet benchmarked against the ranked engines.
const CHOOSABLE_NOT_RANKED: &[&str] = &["basalt"];

/// Engines that are installed and run models on request but are never picked
/// for speed or stability, and never the engine in use: AirLLM streams layers
/// from disk, so a model only it can run is loaded on it by its format.
fn is_ranked(id: &str) -> bool {
    SPEED.contains(&id)
}

/// What a listed engine says until this version of Nekko can start it.
pub const NOT_BUILT: &str = "Not in this version of Nekko yet";

fn entry(id: &str) -> Option<&'static Entry> {
    CATALOG.iter().find(|e| e.id == id)
}

/// A GeForce RTX 50 series card (5050 to 5090), an RTX PRO Blackwell
/// workstation card, or the DGX Spark's GB10: NVIDIA's Blackwell generation.
/// "RTX 5000 Ada" and "Quadro RTX 5000" are older cards and do not match.
fn is_blackwell(name: &str) -> bool {
    static RTX_50: OnceLock<Regex> = OnceLock::new();
    let rtx_50 = RTX_50.get_or_init(|| Regex::with_flags(r"rtx\s*50[5-9]0", "i").expect("a valid built-in pattern"));
    let lower = name.to_lowercase();
    rtx_50.find(name).is_some() || (lower.contains("rtx pro") && lower.contains("blackwell")) || lower.contains("gb10")
}

fn is_rtx_5090(name: &str) -> bool {
    static RTX_5090: OnceLock<Regex> = OnceLock::new();
    RTX_5090
        .get_or_init(|| Regex::with_flags(r"rtx\s*5090", "i").expect("a valid built-in pattern"))
        .find(name)
        .is_some()
}

/// An NVIDIA RTX 30 series card or newer (flyx and Bloomery require RTX 30+,
/// driver >= 580). RTX 20 series and older are not matched.
fn is_rtx_30_or_newer(name: &str) -> bool {
    static RTX_3040: OnceLock<Regex> = OnceLock::new();
    is_blackwell(name)
        || RTX_3040
            .get_or_init(|| Regex::with_flags(r"rtx\s*[34][0-9][0-9][0-9]", "i").expect("a valid built-in pattern"))
            .find(name)
            .is_some()
}

/// Why this machine cannot run an engine, as the short words its row shows
/// ("macOS only"), or `None` when it can.
pub fn unsupported_reason(id: &str, m: &Machine) -> Option<&'static str> {
    let mac = m.platform == "darwin";
    match id {
        "mlx" | "omlx" => {
            if !mac {
                Some("macOS only")
            } else if m.arch != "arm64" {
                Some("Apple Silicon only")
            } else {
                None
            }
        }
        "airllm" => (!crate::airllm::supported(&m.platform, &m.arch)).then_some("Windows, Linux or Apple Silicon only"),
        // Linux and Windows builds exist; the card is what decides.
        "basalt" => {
            if mac || !m.gpus.iter().any(|g| is_blackwell(g)) {
                Some("NVIDIA RTX 50 series only")
            } else if m.basalt_hw_ok == Some(false) {
                Some("Requires NVIDIA driver 580 or newer")
            } else {
                None
            }
        }
        "flyx" => {
            if mac || m.arch != "x64" || !m.gpus.iter().any(|g| is_rtx_30_or_newer(g)) {
                Some("NVIDIA RTX 30 series or newer")
            } else if m.flyx_hw_ok == Some(false) {
                Some("Requires NVIDIA driver 580 or newer")
            } else {
                None
            }
        }
        // CUDA builds for Windows and Linux x64, and Linux arm64 for the DGX Spark.
        // Bloomery's own Mac server is not wired into Nekko yet (`built_here`).
        "bloomery" => {
            if mac && m.arch == "arm64" {
                None
            } else if m.platform == "linux" && m.arch == "arm64" {
                (!m.gpus.iter().any(|g| g.to_lowercase().contains("gb10"))).then_some("DGX Spark only on Arm")
            } else if mac || m.arch != "x64" || !m.gpus.iter().any(|g| is_rtx_30_or_newer(g)) {
                Some("NVIDIA RTX 30 series or newer")
            } else if m.bloomery_hw_ok == Some(false) {
                Some("Requires NVIDIA driver 580 or newer")
            } else {
                None
            }
        }
        "squid5090" => {
            if mac || !m.gpus.iter().any(|g| is_rtx_5090(g)) {
                Some("NVIDIA RTX 5090 only")
            } else if m.platform != "linux" || m.arch != "x64" {
                Some("Linux only")
            } else {
                None
            }
        }
        _ => None,
    }
}

/// An engine's install on this machine, from its runtime's `detect` answer.
fn install_of<'a>(e: &Entry, installs: &'a Value) -> Option<&'a Value> {
    installs.get(e.runtime?).filter(|i| i.get("binPath").is_some_and(|p| nekko_js::truthy(Some(p))))
}

/// Whether this version of Nekko can start the engine on this machine.
/// Bloomery runs on Apple Silicon too, through its own Metal server, which
/// Nekko does not start yet: there it is listed as not in this version.
fn built_here(e: &Entry, m: &Machine) -> bool {
    e.built && !(e.id == "bloomery" && m.platform == "darwin")
}

fn usable(e: &Entry, m: &Machine) -> bool {
    built_here(e, m) && unsupported_reason(e.id, m).is_none()
}

/// The engine in use: the saved choice while this machine can run it and has
/// it; else the fastest usable engine that is installed; else, with nothing
/// installed, the fastest one Nekko can install; else llama.cpp.
///
/// A choice that is not installed (removed since, or synced from another
/// computer's settings) waits rather than leaving nothing in use.
/// Engines in CHOOSABLE_NOT_RANKED can be explicitly chosen, but are never
/// the automatic selection.
pub fn in_use(m: &Machine, installs: &Value, chosen: Option<&str>) -> &'static str {
    let ranked = || SPEED.iter().filter_map(|id| entry(id)).filter(|e| usable(e, m));
    if let Some(e) = chosen.and_then(entry).filter(|e| is_ranked(e.id) || CHOOSABLE_NOT_RANKED.contains(&e.id))
        && usable(e, m)
        && install_of(e, installs).is_some()
    {
        return e.id;
    }
    ranked()
        .find(|e| install_of(e, installs).is_some())
        .or_else(|| ranked().find(|e| e.runtime.is_some()))
        .map_or("llama", |e| e.id)
}

/// The Engines block's rows: the engines this machine can run, fastest
/// first, then the ones it cannot, each with the reason.
///
/// `installs` holds each runtime's `detect` answer under its runtime id
/// (`{ "llama": ..., "mlx": ... }`); `chosen` is the saved `chatEngine`.
pub fn list(m: &Machine, installs: &Value, chosen: Option<&str>) -> Value {
    let using = in_use(m, installs, chosen);
    let can: Vec<&Entry> = SPEED.iter().filter_map(|id| entry(id)).filter(|e| usable(e, m)).collect();
    // With one engine to pick from there is nothing to compare.
    let fastest = (can.len() > 1).then(|| can[0].id);
    let stable =
        (can.len() > 1).then(|| STABILITY.iter().find(|id| can.iter().any(|e| e.id == **id)).copied()).flatten();
    let row = |e: &Entry| {
        let mut o = Map::new();
        o.insert("id".into(), json!(e.id));
        o.insert("name".into(), json!(e.name));
        o.insert("detail".into(), json!(e.detail));
        match unsupported_reason(e.id, m) {
            Some(reason) => {
                o.insert("state".into(), json!("unsupported"));
                o.insert("reason".into(), json!(reason));
            }
            None if !built_here(e, m) => {
                o.insert("state".into(), json!("planned"));
                o.insert("reason".into(), json!(NOT_BUILT));
            }
            None => {
                o.insert("state".into(), json!("usable"));
                let labels: Vec<&str> = [(fastest, "fastest"), (stable, "stable")]
                    .into_iter()
                    .filter(|(id, _)| *id == Some(e.id))
                    .map(|(_, label)| label)
                    .collect();
                if !labels.is_empty() {
                    o.insert("labels".into(), json!(labels));
                }
                if let Some(runtime) = e.runtime {
                    o.insert("runtime".into(), json!(runtime));
                }
                if let Some(install) = install_of(e, installs) {
                    o.insert("installed".into(), json!(true));
                    for k in ["version", "source"] {
                        if let Some(v) = install.get(k).filter(|v| nekko_js::truthy(Some(v))) {
                            o.insert(k.into(), v.clone());
                        }
                    }
                }
                // Nothing installed yet: no engine is in use, only next to install.
                if e.id == using && install_of(e, installs).is_some() {
                    o.insert("inUse".into(), json!(true));
                }
            }
        }
        Value::Object(o)
    };
    let state = |e: &Entry| {
        if unsupported_reason(e.id, m).is_some() {
            2
        } else if !built_here(e, m) {
            1
        } else {
            0
        }
    };
    let mut rows: Vec<&Entry> = can.clone();
    // Usable but never ranked (AirLLM): listed right after the ranked ones.
    rows.extend(CATALOG.iter().filter(|e| !is_ranked(e.id) && usable(e, m)));
    for rank in [1, 2] {
        rows.extend(CATALOG.iter().filter(|e| state(e) == rank));
    }
    Value::Array(rows.into_iter().map(row).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn machine(platform: &str, arch: &str, gpus: &[&str]) -> Machine {
        Machine {
            platform: platform.into(),
            arch: arch.into(),
            gpus: gpus.iter().map(|g| g.to_string()).collect(),
            flyx_hw_ok: None,
            basalt_hw_ok: None,
            bloomery_hw_ok: None,
        }
    }

    fn both() -> Value {
        json!({
            "llama": { "binPath": "/e/llama-server", "version": "b12532", "source": "managed" },
            "mlx": { "binPath": "/e/mlx/bin/mlx_lm.server", "version": "mlx-lm 0.31.3", "source": "managed" },
        })
    }

    fn by_id<'a>(rows: &'a Value, id: &str) -> &'a Value {
        rows.as_array().unwrap().iter().find(|r| r["id"] == id).unwrap()
    }

    fn ids(rows: &Value) -> Vec<&str> {
        rows.as_array().unwrap().iter().map(|r| r["id"].as_str().unwrap()).collect()
    }

    #[test]
    fn an_apple_silicon_mac_runs_mlx_and_llama_and_says_why_not_the_nvidia_engines() {
        let m = machine("darwin", "arm64", &["Apple M1 Max"]);
        let rows = list(&m, &both(), None);
        assert_eq!(ids(&rows), ["llama", "mlx", "airllm", "omlx", "bloomery", "basalt", "flyx", "squid5090"]);
        assert!(by_id(&rows, "airllm").get("labels").is_none());
        assert!(by_id(&rows, "airllm").get("inUse").is_none());
        assert_eq!(by_id(&rows, "airllm")["runtime"], "airllm");
        assert_eq!(by_id(&rows, "llama")["labels"], json!(["fastest"]));
        assert_eq!(by_id(&rows, "llama")["inUse"], json!(true));
        assert_eq!(by_id(&rows, "mlx")["labels"], json!(["stable"]));
        assert_eq!(by_id(&rows, "mlx")["version"], "mlx-lm 0.31.3");
        assert!(by_id(&rows, "mlx").get("inUse").is_none());
        assert_eq!(by_id(&rows, "omlx")["state"], "planned");
        assert_eq!(by_id(&rows, "omlx")["reason"], NOT_BUILT);
        assert_eq!(by_id(&rows, "basalt")["reason"], "NVIDIA RTX 50 series only");
        assert_eq!(by_id(&rows, "flyx")["reason"], "NVIDIA RTX 30 series or newer");
        assert_eq!(by_id(&rows, "squid5090")["reason"], "NVIDIA RTX 5090 only");
        // Bloomery has a Mac server, which Nekko does not start yet.
        assert_eq!(by_id(&rows, "bloomery")["state"], "planned");
        assert_eq!(by_id(&rows, "bloomery")["reason"], NOT_BUILT);
        assert!(by_id(&rows, "bloomery").get("runtime").is_none());
    }

    #[test]
    fn an_intel_mac_and_a_pc_say_which_part_is_missing() {
        assert_eq!(unsupported_reason("mlx", &machine("darwin", "x64", &[])), Some("Apple Silicon only"));
        assert_eq!(unsupported_reason("omlx", &machine("win32", "x64", &[])), Some("macOS only"));
        let windows = machine("win32", "x64", &["NVIDIA GeForce RTX 5090"]);
        assert_eq!(unsupported_reason("squid5090", &windows), Some("Linux only"));
        assert_eq!(unsupported_reason("basalt", &windows), None);
        assert_eq!(unsupported_reason("flyx", &windows), None); // RTX 5090 (Blackwell) is flyx capable
        let linux = machine("linux", "x64", &["NVIDIA GeForce RTX 5090"]);
        assert_eq!(unsupported_reason("squid5090", &linux), None);
        assert_eq!(unsupported_reason("flyx", &linux), None);
        assert_eq!(unsupported_reason("llama", &machine("linux", "x64", &[])), None);
        // RTX 20 series is not flyx capable.
        let rtx2 = machine("win32", "x64", &["NVIDIA GeForce RTX 2080"]);
        assert_eq!(unsupported_reason("flyx", &rtx2), Some("NVIDIA RTX 30 series or newer"));
        // macOS is never flyx capable.
        assert_eq!(
            unsupported_reason("flyx", &machine("darwin", "arm64", &["Apple M4"])),
            Some("NVIDIA RTX 30 series or newer")
        );
    }

    #[test]
    fn old_driver_gives_a_specific_reason_even_on_a_capable_gpu() {
        // RTX 3080 (Ampere, compute cap 8.6) with driver 575 (< 580) → old driver.
        let m = Machine {
            platform: "win32".into(),
            arch: "x64".into(),
            gpus: vec!["NVIDIA GeForce RTX 3080".into()],
            flyx_hw_ok: Some(false),
            basalt_hw_ok: None,
            bloomery_hw_ok: None,
        };
        assert_eq!(unsupported_reason("flyx", &m), Some("Requires NVIDIA driver 580 or newer"));
        // Same GPU but driver 580 → ok.
        let m_ok = Machine { flyx_hw_ok: Some(true), ..m.clone() };
        assert_eq!(unsupported_reason("flyx", &m_ok), None);
        // nvidia-smi absent → flyx_hw_ok is None → fall through to GPU name check only.
        let m_none = Machine { flyx_hw_ok: None, ..m_ok };
        assert_eq!(unsupported_reason("flyx", &m_none), None);
    }

    #[test]
    fn basalt_on_an_old_driver_says_so_and_is_not_usable() {
        let m = Machine { basalt_hw_ok: Some(false), ..machine("win32", "x64", &["NVIDIA GeForce RTX 5090"]) };
        assert_eq!(unsupported_reason("basalt", &m), Some("Requires NVIDIA driver 580 or newer"));
        let rows = list(&m, &json!({}), None);
        let basalt = by_id(&rows, "basalt");
        assert_eq!(
            (basalt["state"].clone(), basalt["reason"].clone()),
            (json!("unsupported"), json!("Requires NVIDIA driver 580 or newer"))
        );
        assert!(basalt.get("runtime").is_none(), "no Install on a machine that cannot run it");
        // Choosing it does not help: an unusable engine is never in use.
        let installed = json!({ "basalt": { "binPath": "/e/basalt" }, "llama": { "binPath": "/e/llama" } });
        assert_eq!(in_use(&m, &installed, Some("basalt")), "llama");
        // A current driver, or no nvidia-smi answer, leaves the card name to decide.
        assert_eq!(unsupported_reason("basalt", &Machine { basalt_hw_ok: Some(true), ..m.clone() }), None);
        assert_eq!(unsupported_reason("basalt", &Machine { basalt_hw_ok: None, ..m.clone() }), None);
        // An RTX 40 series card is a Basalt "50 series only" case whatever the driver.
        assert_eq!(
            unsupported_reason(
                "basalt",
                &Machine { basalt_hw_ok: Some(true), ..machine("linux", "x64", &["NVIDIA GeForce RTX 4090"]) }
            ),
            Some("NVIDIA RTX 50 series only")
        );
    }

    #[test]
    fn blackwell_is_the_50_series_not_every_card_with_a_5_in_it() {
        for yes in [
            "NVIDIA GeForce RTX 5090",
            "NVIDIA GeForce RTX 5070 Ti",
            "GeForce RTX 5060 Ti",
            "NVIDIA GeForce RTX 5090 Laptop GPU",
            "NVIDIA RTX PRO 6000 Blackwell Workstation Edition",
            "NVIDIA GB10",
        ] {
            assert!(is_blackwell(yes), "{yes}");
        }
        for no in [
            "NVIDIA GeForce RTX 4090",
            "NVIDIA RTX 5000 Ada Generation",
            "Quadro RTX 5000",
            "AMD Radeon RX 9070",
            "card0",
        ] {
            assert!(!is_blackwell(no), "{no}");
        }
        assert!(is_rtx_5090("NVIDIA GeForce RTX 5090"));
        assert!(!is_rtx_5090("NVIDIA GeForce RTX 5080"));
    }

    #[test]
    fn one_usable_engine_gets_no_label() {
        // RTX 2080 is not flyx capable (pre-30 series), so only llama is usable here.
        let m = machine("win32", "x64", &["NVIDIA GeForce RTX 2080"]);
        let rows = list(&m, &json!({ "llama": { "binPath": "C:/e/llama-server.exe", "version": "b12532" } }), None);
        assert_eq!(ids(&rows), ["llama", "airllm", "mlx", "omlx", "basalt", "flyx", "bloomery", "squid5090"]);
        assert!(by_id(&rows, "llama").get("labels").is_none());
        assert_eq!(by_id(&rows, "llama")["inUse"], json!(true));
        assert_eq!(by_id(&rows, "mlx")["reason"], "macOS only");
        assert_eq!(by_id(&rows, "omlx")["reason"], "macOS only");
        assert_eq!(by_id(&rows, "flyx")["reason"], "NVIDIA RTX 30 series or newer");
        assert_eq!(by_id(&rows, "bloomery")["reason"], "NVIDIA RTX 30 series or newer");
    }

    #[test]
    fn bloomery_runs_on_rtx_30_and_newer_and_on_the_dgx_spark() {
        for (platform, arch, gpus) in [
            ("win32", "x64", "NVIDIA GeForce RTX 3060"),
            ("win32", "x64", "NVIDIA GeForce RTX 4090"),
            ("linux", "x64", "NVIDIA GeForce RTX 5090"),
            ("linux", "arm64", "NVIDIA GB10"),
        ] {
            assert_eq!(unsupported_reason("bloomery", &machine(platform, arch, &[gpus])), None, "{platform} {gpus}");
        }
        let cases = [
            (machine("win32", "x64", &["NVIDIA GeForce RTX 2080"]), "NVIDIA RTX 30 series or newer"),
            (machine("linux", "x64", &[]), "NVIDIA RTX 30 series or newer"),
            (machine("win32", "arm64", &["Qualcomm Adreno"]), "NVIDIA RTX 30 series or newer"),
            (machine("darwin", "x64", &["AMD Radeon Pro 5500M"]), "NVIDIA RTX 30 series or newer"),
            (machine("linux", "arm64", &["NVIDIA Jetson Orin"]), "DGX Spark only on Arm"),
            (
                Machine { bloomery_hw_ok: Some(false), ..machine("win32", "x64", &["NVIDIA GeForce RTX 4090"]) },
                "Requires NVIDIA driver 580 or newer",
            ),
        ];
        for (m, reason) in cases {
            assert_eq!(unsupported_reason("bloomery", &m), Some(reason), "{m:?}");
        }
    }

    #[test]
    fn bloomery_is_in_use_once_installed_unless_flyx_is_too_or_another_engine_is_chosen() {
        let rtx = machine("win32", "x64", &["NVIDIA GeForce RTX 4090"]);
        let llama = json!({ "binPath": "/e/llama-server", "version": "b13002", "source": "managed" });
        let bloomery = json!({ "binPath": "/e/bloomery/app/bin/bloomery-serve.exe", "version": "bloomery 0.4.6", "source": "managed" });
        let flyx = json!({ "binPath": "/e/flyx/flyx.exe", "version": "flyx 0.2.3", "source": "managed" });
        let rows = list(&rtx, &json!({ "llama": llama }), None);
        assert_eq!(ids(&rows)[..3], ["flyx", "bloomery", "llama"]);
        assert_eq!(by_id(&rows, "bloomery")["runtime"], "bloomery");
        assert!(by_id(&rows, "bloomery").get("labels").is_none(), "flyx is fastest, llama.cpp most stable");
        assert!(by_id(&rows, "bloomery").get("inUse").is_none());
        let with = json!({ "llama": llama, "bloomery": bloomery });
        assert_eq!(in_use(&rtx, &with, None), "bloomery");
        assert_eq!(by_id(&list(&rtx, &with, None), "bloomery")["inUse"], true);
        assert_eq!(by_id(&list(&rtx, &with, None), "bloomery")["version"], "bloomery 0.4.6");
        assert_eq!(in_use(&rtx, &with, Some("llama")), "llama");
        let all = json!({ "llama": llama, "bloomery": bloomery, "flyx": flyx });
        assert_eq!(in_use(&rtx, &all, None), "flyx");
        assert_eq!(in_use(&rtx, &all, Some("bloomery")), "bloomery");
        // On the DGX Spark flyx has no build, so Bloomery is the fastest there.
        let spark = machine("linux", "arm64", &["NVIDIA GB10"]);
        let rows = list(&spark, &json!({ "llama": llama }), None);
        assert_eq!(by_id(&rows, "bloomery")["labels"], json!(["fastest"]));
        assert_eq!(by_id(&rows, "llama")["labels"], json!(["stable"]));
        // On a Mac it is never in use, even chosen and installed.
        assert_eq!(in_use(&machine("darwin", "arm64", &[]), &with, Some("bloomery")), "llama");
    }

    #[test]
    fn a_saved_choice_wins_while_it_is_installed_and_waits_while_it_is_not() {
        let m = machine("darwin", "arm64", &[]);
        assert_eq!(in_use(&m, &both(), None), "llama");
        assert_eq!(in_use(&m, &both(), Some("mlx")), "mlx");
        let llama_only = json!({ "llama": { "binPath": "/e/llama-server" }, "mlx": { "available": [] } });
        // MLX was chosen and has since been removed.
        assert_eq!(in_use(&m, &llama_only, Some("mlx")), "llama");
        // With only MLX installed, it is the one in use.
        let mlx_only = json!({ "llama": { "available": [] }, "mlx": { "binPath": "/e/mlx/bin/mlx_lm.server" } });
        assert_eq!(in_use(&m, &mlx_only, None), "mlx");
        // An engine this machine cannot run, or one Nekko cannot start yet, is never in use.
        assert_eq!(in_use(&m, &both(), Some("basalt")), "llama");
        assert_eq!(in_use(&m, &both(), Some("omlx")), "llama");
        assert_eq!(in_use(&m, &both(), Some("nonsense")), "llama");
        // flyx is never in use on a Mac (NVIDIA only).
        assert_eq!(in_use(&m, &both(), Some("flyx")), "llama");
        // AirLLM is never the engine in use, even chosen and installed.
        let with_airllm =
            json!({ "llama": { "binPath": "/e/llama-server" }, "airllm": { "binPath": "/e/airllm/venv/bin/python" } });
        assert_eq!(in_use(&m, &with_airllm, Some("airllm")), "llama");
        // Basalt can be explicitly chosen on Blackwell hardware when installed.
        let blackwell = machine("linux", "x64", &["NVIDIA GeForce RTX 5090"]);
        let with_basalt = json!({
            "llama": { "binPath": "/e/llama-server" },
            "basalt": { "binPath": "/e/basalt/basalt", "appDir": "/e/basalt", "source": "managed", "version": "basalt 0.6.2" }
        });
        assert_eq!(in_use(&blackwell, &with_basalt, Some("basalt")), "basalt");
        // But basalt is never auto-selected; llama wins when no choice is set.
        assert_eq!(in_use(&blackwell, &with_basalt, None), "llama");
    }

    #[test]
    fn flyx_is_in_use_once_installed_and_never_before() {
        let rtx = machine("win32", "x64", &["NVIDIA GeForce RTX 5090"]);
        let llama = json!({ "binPath": "/e/llama-server", "version": "b12751", "source": "managed" });
        let flyx = json!({ "binPath": "/e/flyx/flyx.exe", "version": "flyx 0.2.3", "source": "managed" });
        // Only llama.cpp installed: it is in use, and flyx is offered, not in use.
        let only_llama = json!({ "llama": llama, "flyx": { "available": [{ "id": "0.2.3" }] } });
        assert_eq!(in_use(&rtx, &only_llama, None), "llama");
        let rows = list(&rtx, &only_llama, None);
        assert_eq!(by_id(&rows, "flyx")["runtime"], "flyx");
        assert!(by_id(&rows, "flyx").get("installed").is_none() && by_id(&rows, "flyx").get("inUse").is_none());
        // Both installed, nothing chosen: the faster one is in use; choosing llama.cpp wins.
        let both = json!({ "llama": llama, "flyx": flyx });
        assert_eq!(in_use(&rtx, &both, None), "flyx");
        assert_eq!(in_use(&rtx, &both, Some("llama")), "llama");
        assert_eq!(by_id(&list(&rtx, &both, None), "flyx")["inUse"], true);
    }

    #[test]
    fn with_nothing_installed_the_fastest_installable_engine_is_the_one_to_get() {
        let none = json!({ "llama": { "available": [] }, "mlx": { "available": [] } });
        // On a Mac with nothing installed, llama.cpp is the fastest to get.
        assert_eq!(in_use(&machine("darwin", "arm64", &[]), &none, None), "llama");
        // On Linux with an RTX 5090 (flyx capable) and nothing installed, flyx is fastest; Basalt is never ranked.
        assert_eq!(in_use(&machine("linux", "x64", &["NVIDIA GeForce RTX 5090"]), &none, None), "flyx");
        // On Linux with an RTX 2080 (not flyx capable), llama is fastest.
        assert_eq!(in_use(&machine("linux", "x64", &["NVIDIA GeForce RTX 2080"]), &none, None), "llama");
        let rows = list(&machine("darwin", "arm64", &[]), &none, None);
        assert_eq!(ids(&rows)[0], "llama");
        assert!(by_id(&rows, "llama").get("installed").is_none());
        assert!(rows.as_array().unwrap().iter().all(|r| r.get("inUse").is_none()));
        assert_eq!(by_id(&rows, "mlx")["runtime"], "mlx");
    }
}
