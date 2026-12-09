//! The daily local speed snapshot opt-in usage reports send
//! (`local_speed_snapshot`, spec/platform/opt-in-usage-and-crash-reports.md).
//!
//! Every local reply is timed and kept against the configuration it ran with
//! (`nekko-machine`'s `measured.rs`). Once a day, while reports are on, each
//! model build and configuration with replies no snapshot has carried yet
//! becomes one event: the hardware, what the model is, how it was run, how
//! fast it was, and what we estimated it would be, so the estimates' calibration
//! can be checked against real machines.
//!
//! A model is named only when it is a build the bundled model list knows (a
//! public file); any other model goes as its shape (architecture,
//! quantization, size, parameters, experts), never its name or file.

use crate::routes::Ctx;
use nekko_machine::measured::{ConfigRecord, LocalSpeeds, machine_key, median_of, quantile_of};
use nekko_machine::profile::HardwareProfile;
use nekko_machine::recommend::Feed;
use serde_json::{Map, Value, json};
use std::sync::atomic::{AtomicU64, Ordering};

/// A snapshot at most this often.
pub const EVERY_MS: u64 = 24 * 3600 * 1000;
/// Events one snapshot sends at most: the busiest configurations first.
pub const ROWS_MAX: usize = 20;
/// How often the daemon looks whether one is due.
const LOOK_EVERY_MS: u64 = 3600 * 1000;

/// Send today's snapshot if one is due and reports are on. Cheap when not due:
/// it looks at most hourly, and reads the profile and library only when
/// something changed.
pub async fn maybe_send(ctx: &Ctx) {
    static LOOKED: AtomicU64 = AtomicU64::new(0);
    let now = nekko_js::now_ms();
    if !crate::telemetry::enabled() || now.saturating_sub(LOOKED.load(Ordering::Relaxed)) < LOOK_EVERY_MS {
        return;
    }
    LOOKED.store(now, Ordering::Relaxed);
    let speeds = ctx.machine.speeds();
    let profile = ctx.machine.profile(false).await;
    let due = speeds.snapshot_due(&machine_key(&profile), now, EVERY_MS, ROWS_MAX);
    if due.is_empty() {
        return;
    }
    let library = ctx.library.list().await.unwrap_or_default();
    let feed = ctx.machine.feed();
    for (_, r) in &due {
        let row =
            library.iter().find(|m| m["path"].as_str().map(nekko_machine::measured::file_key) == Some(r.file.clone()));
        crate::telemetry::capture("local_speed_snapshot", &snapshot_row(&profile, &feed, row, r));
    }
    let keys: Vec<String> = due.into_iter().map(|(k, _)| k).collect();
    speeds.mark_reported(&keys, now);
}

/// One decimal place.
fn one(x: f64) -> f64 {
    (x * 10.0).round() / 10.0
}

/// `35B`, `30B-A3B`, `0.8B` as billions of parameters (the first number).
fn billions(text: &str) -> Option<f64> {
    let t = text.trim().to_uppercase();
    let digits: String = t.chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
    let n: f64 = digits.parse().ok()?;
    match t[digits.len()..].chars().next() {
        Some('B') => Some(n),
        Some('M') => Some(n / 1000.0),
        Some('T') => Some(n * 1000.0),
        _ => None,
    }
}

/// The feed model and quant whose file this is, by file name.
pub(crate) fn known_build<'a>(feed: &'a Feed, file: &str) -> Option<(&'a nekko_machine::recommend::Model, &'a str)> {
    feed.models.iter().find_map(|m| {
        m.quants
            .iter()
            .find(|q| q.files.first().map(|f| nekko_machine::measured::file_key(f)).as_deref() == Some(file))
            .map(|q| (m, q.label.as_str()))
    })
}

/// One configuration's event properties. Every value is a number, a boolean
/// or one of a fixed set of words, except a known model's id and architecture
/// names, which name public things.
pub fn snapshot_row(profile: &HardwareProfile, feed: &Feed, library_row: Option<&Value>, r: &ConfigRecord) -> Value {
    let mut p = Map::new();
    let mut put = |k: &str, v: Value| {
        if !v.is_null() {
            p.insert(k.into(), v);
        }
    };
    let gb = |b: f64| one(b / 1e9);

    // What the model is.
    let known = known_build(feed, &r.file);
    let quant = known
        .map(|(_, q)| q.to_string())
        .or_else(|| library_row.and_then(|m| m["quantization"].as_str()).map(str::to_string));
    let size = library_row.and_then(|m| m["sizeBytes"].as_f64()).filter(|s| *s > 0.0);
    put("model_known", json!(known.is_some()));
    if let Some((m, _)) = known {
        put("model", json!(m.id));
    }
    put("quant", json!(quant));
    if let Some(m) = library_row {
        put("architecture", m["architecture"].clone());
        put("params_b", json!(m["parameterSize"].as_str().and_then(billions)));
        let experts = m["weightLayout"]["experts"].as_f64().filter(|e| *e > 0.0);
        put("moe", json!(experts.is_some()));
        put("experts", json!(experts));
        put("experts_used", json!(m["weightLayout"]["expertsUsed"].as_f64().filter(|_| experts.is_some())));
    }
    put("size_gb", json!(size.map(gb)));

    // How it was run.
    let c = &r.config;
    put("engine", json!(c.runtime));
    put("drafter", json!(c.drafter));
    put("context_tokens", json!(c.context_tokens));
    put("sessions", json!(c.sessions));
    put("kv_cache", json!(c.kv_cache));
    put("gpu_layers", json!(c.gpu_layers));
    put("total_layers", json!(c.total_layers));
    put("cpu_moe_layers", json!(c.cpu_moe_layers));
    put("flash_attention", json!(c.flash_attention));
    put("placement", json!(c.placement));

    // How fast it was: the recent replies, and how many are new since the last snapshot.
    put("replies", json!(r.replies - r.reported));
    put("replies_total", json!(r.replies));
    put("decode_tps", json!(median_of(&r.decode).map(one)));
    put("decode_tps_p10", json!(quantile_of(&r.decode, 0.1).map(one)));
    put("decode_tps_p90", json!(quantile_of(&r.decode, 0.9).map(one)));
    put("prefill_tps", json!(median_of(&r.prefill).map(f64::round)));
    put("prefill_replies", json!(r.prefill.len()));
    put("context_depth", json!(median_of(&r.depth).map(f64::round)));
    if r.drafted > 0.0 {
        put("draft_acceptance", json!((r.accepted / r.drafted * 1000.0).round() / 1000.0));
    }

    // The machine, and what we estimated for this build on it.
    put("engine_build", json!(profile.engine.as_ref().and_then(|e| e.version.clone())));
    put("vram_gb", json!((profile.gpus.iter().map(|g| g.vram_bytes).fold(0.0, f64::max) / 1_073_741_824.0).round()));
    put("ram_bandwidth_gbps", json!(profile.cpu.memory_bandwidth_g_bps));
    put("cpu_physical_cores", json!(profile.cpu.physical_cores));
    let query = nekko_machine::speed::BuildsQuery {
        repo: known.map(|(m, _)| m.repo.clone()).unwrap_or_default(),
        name: library_row.and_then(|m| m["name"].as_str()).unwrap_or_default().to_string(),
        builds: vec![nekko_machine::speed::BuildQuery {
            file: known
                .and_then(|(m, q)| m.quants.iter().find(|x| x.label == q))
                .and_then(|q| q.files.first().cloned())
                .unwrap_or_else(|| r.file.clone()),
            quant: quant.clone().unwrap_or_default(),
            size_bytes: size
                .or(known.and_then(|(m, q)| m.quants.iter().find(|x| x.label == q)).map(|q| q.size_bytes))
                .unwrap_or(0.0),
        }],
    };
    let est = nekko_machine::estimate_builds(profile, feed, &LocalSpeeds::default(), &query);
    put("gpu_class", json!(est.hardware.class_id));
    put("backend", json!(est.hardware.backend));
    if let Some(s) = est.estimates.values().next() {
        put("est_decode_tps", json!(s.tokens_per_second));
        put("est_prefill_tps", json!(s.detail.prefill.as_ref().map(|x| x.tokens_per_second)));
        put("est_average_tps", json!(s.average_tokens_per_second));
        put("est_basis", json!(s.basis));
        put("est_cpu_share", json!(s.detail.cpu_share));
    }
    Value::Object(p)
}

#[cfg(test)]
mod tests {
    use super::*;
    use nekko_machine::measured::RunConfig;
    use nekko_machine::profile::{Cpu, EngineBuild, Gpu};

    fn profile() -> HardwareProfile {
        HardwareProfile {
            format: 2,
            probed_at: 0,
            platform: "win32".into(),
            arch: "x64".into(),
            release: String::new(),
            cpu: Cpu {
                model: Some("AMD Ryzen 9 9950X3D".into()),
                cores: 32,
                physical_cores: Some(16),
                memory_bandwidth_g_bps: Some(128.0),
            },
            ram_bytes: 48.0 * 1_073_741_824.0,
            unified: false,
            gpus: vec![Gpu { name: "NVIDIA GeForce RTX 5090".into(), vram_bytes: 32.0 * 1_073_741_824.0, cores: None }],
            backends: vec!["cuda".into()],
            engine: Some(EngineBuild { backend: "cuda".into(), version: Some("b12969".into()) }),
            disk_free_bytes: None,
        }
    }

    fn record(file: &str) -> ConfigRecord {
        ConfigRecord {
            machine: "NVIDIA GeForce RTX 5090|cuda".into(),
            file: file.into(),
            config: RunConfig {
                runtime: "llama".into(),
                drafter: "mtp".into(),
                context_tokens: Some(32768.0),
                kv_cache: Some("q8_0".into()),
                placement: Some("gpu".into()),
                ..RunConfig::default()
            },
            decode: vec![60.0, 70.0, 80.0, 75.0, 72.0],
            prefill: vec![4000.0, 4200.0],
            depth: vec![6000.0, 9000.0, 12000.0],
            drafted: 400.0,
            accepted: 300.0,
            replies: 12,
            reported: 7,
            updated_at: 1,
        }
    }

    #[test]
    fn a_known_build_is_named_with_its_speeds_settings_and_our_estimate() {
        let feed = nekko_machine::bundled_feed();
        let m = feed.models.iter().find(|m| m.id == "qwen3.6-35b-a3b").unwrap();
        let q = m.quants.iter().find(|q| q.label == "UD-Q4_K_M").unwrap();
        let file = nekko_machine::measured::file_key(&q.files[0]);
        let row = json!({ "name": "Qwen3.6-35B-A3B", "quantization": "Q4_K_M", "architecture": "qwen35moe",
            "parameterSize": "35B", "sizeBytes": q.size_bytes, "weightLayout": { "experts": 256, "expertsUsed": 8 } });
        let v = snapshot_row(&profile(), feed, Some(&row), &record(&file));
        assert_eq!(
            (v["model_known"].clone(), v["model"].clone(), v["quant"].clone()),
            (json!(true), json!("qwen3.6-35b-a3b"), json!("UD-Q4_K_M"))
        );
        assert_eq!(
            (v["engine"].clone(), v["drafter"].clone(), v["kv_cache"].clone()),
            (json!("llama"), json!("mtp"), json!("q8_0"))
        );
        assert_eq!((v["replies"].clone(), v["replies_total"].clone()), (json!(5), json!(12)));
        assert_eq!(
            (v["decode_tps"].clone(), v["prefill_tps"].clone(), v["draft_acceptance"].clone()),
            (json!(72.0), json!(4100.0), json!(0.75))
        );
        assert_eq!(
            (v["moe"].clone(), v["experts"].clone(), v["params_b"].clone()),
            (json!(true), json!(256.0), json!(35.0))
        );
        assert_eq!(
            (v["gpu_class"].clone(), v["engine_build"].clone(), v["vram_gb"].clone()),
            (json!("nvidia-rtx-5090"), json!("b12969"), json!(32.0))
        );
        // Measured on this class with CUDA, so the "estimate" is the feed's own measurement.
        assert_eq!(v["est_basis"], json!("measured"));
        assert!(v["est_decode_tps"].as_f64().unwrap() > 0.0, "{v}");
    }

    #[test]
    fn any_other_model_goes_as_its_shape_never_its_name_or_file() {
        let feed = nekko_machine::bundled_feed();
        let row = json!({ "name": "my-secret-translate", "quantization": "F16", "architecture": "gemma3",
            "parameterSize": "270M", "sizeBytes": 543_000_000.0, "path": "C:/Users/p/models/my-secret-translate-f16.gguf" });
        let v = snapshot_row(&profile(), feed, Some(&row), &record("my-secret-translate-f16.gguf"));
        let text = v.to_string();
        assert!(!text.contains("secret") && !text.contains("translate") && !text.contains("Users"), "{text}");
        assert_eq!((v["model_known"].clone(), v.get("model")), (json!(false), None));
        assert_eq!(
            (v["architecture"].clone(), v["quant"].clone(), v["params_b"].clone(), v["size_gb"].clone()),
            (json!("gemma3"), json!("F16"), json!(0.27), json!(0.5))
        );
        assert_eq!(v["moe"], json!(false));
    }

    #[test]
    fn parameter_sizes_read_as_billions() {
        assert_eq!(
            (billions("35B"), billions("30B-A3B"), billions("0.8B"), billions("270M"), billions("big")),
            (Some(35.0), Some(30.0), Some(0.8), Some(0.27), None)
        );
    }
}
