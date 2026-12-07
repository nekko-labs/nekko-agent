//! The estimator's own answers for the Ways to run evidence fixture
//! (`apps/desktop/scripts/run-options-fixture.tsx`): an RTX 5090 and an RTX 4090
//! machine, a model page of three Qwen3.8-27B builds, the bandwidth scale from
//! the 5090 benchmarks to the 4090, and the 5090's recommendations. Written to
//! the file `DUMP` names; the sandbox reads it from `NEKKO_SPEEDS`:
//!
//! ```text
//! DUMP=<file> cargo test -p nekko-machine --test speed_fixture -- --ignored
//! ```
use nekko_machine::measured::LocalSpeeds;
use nekko_machine::profile::{Cpu, EngineBuild, Gpu, HardwareProfile};
use nekko_machine::speed::BuildsQuery;
use nekko_machine::{bundled_feed, estimate_builds, recommend};

fn machine(gpu: &str, vram_gib: f64) -> HardwareProfile {
    HardwareProfile {
        format: 2,
        probed_at: 0,
        platform: "win32".into(),
        arch: "x64".into(),
        release: "10.0.26100".into(),
        cpu: Cpu { model: None, cores: 32, physical_cores: Some(16), memory_bandwidth_g_bps: Some(128.0) },
        ram_bytes: 48.0 * 1024f64.powi(3),
        unified: false,
        gpus: vec![Gpu { name: gpu.into(), vram_bytes: vram_gib * 1024f64.powi(3), cores: None }],
        backends: vec!["cuda".into(), "vulkan".into()],
        engine: Some(EngineBuild { backend: "cuda".into(), version: Some("b12969".into()) }),
        disk_free_bytes: None,
    }
}

#[test]
#[ignore]
fn write_the_evidence_fixtures_speeds() {
    let q: BuildsQuery = serde_json::from_value(serde_json::json!({
        "repo": "lmstudio-community/Qwen3.8-27B-GGUF", "name": "Qwen3.8-27B",
        "builds": [
            { "file": "Qwen3.8-27B-Q4_K_M.gguf", "quant": "Q4_K_M", "sizeBytes": 16810714336u64 },
            { "file": "Qwen3.8-27B-Q6_K.gguf", "quant": "Q6_K", "sizeBytes": 22430999776u64 },
            { "file": "Qwen3.8-27B-Q8_0.gguf", "quant": "Q8_0", "sizeBytes": 29050000000u64 }
        ]
    }))
    .unwrap();
    let feed = bundled_feed();
    let local = LocalSpeeds::default();
    let m5090 = machine("NVIDIA GeForce RTX 5090", 31.8);
    let m4090 = machine("NVIDIA GeForce RTX 4090", 24.0);
    let measured = vec![("NVIDIA GeForce RTX 5090".to_string(), Some(32.0))];
    let out = serde_json::json!({
        "speeds5090": estimate_builds(&m5090, feed, &local, &q),
        "speeds4090": estimate_builds(&m4090, feed, &local, &q),
        "scale4090": nekko_machine::recommend::speed_scales(&m4090, feed, &measured),
        "room5090": nekko_machine::recommend::gpu_room(&m5090, feed),
        "room4090": nekko_machine::recommend::gpu_room(&m4090, feed),
        "recs5090": recommend(&m5090, feed, &local),
    });
    std::fs::write(std::env::var("DUMP").unwrap(), serde_json::to_string_pretty(&out).unwrap()).unwrap();
}
