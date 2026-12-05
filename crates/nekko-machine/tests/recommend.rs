//! Model recommendations over the bundled feed, for the machines the
//! acceptance criteria name (Windows with NVIDIA, Windows with AMD on Vulkan,
//! Apple Silicon, CPU only) and the edges between them.

use nekko_machine::measured::LocalSpeeds;
use nekko_machine::profile::{Cpu, EngineBuild, Gpu, HardwareProfile};
use nekko_machine::recommend::Feed;
use nekko_machine::recommend::{
    Fit, ImageTaskPick, Placement, Recommendations, SpeedBasis, TaskPick, kv_bytes, match_class,
};
use nekko_machine::{bundled_feed, recommend};

/// A pick with nothing measured on this machine yet.
fn rec(p: &HardwareProfile, feed: &Feed) -> Recommendations {
    recommend(p, feed, &LocalSpeeds::default())
}

const GIB: f64 = 1024.0 * 1024.0 * 1024.0;

fn machine(
    platform: &str,
    ram_gib: f64,
    gpus: Vec<Gpu>,
    unified: bool,
    backends: &[&str],
    engine: Option<&str>,
) -> HardwareProfile {
    HardwareProfile {
        format: 1,
        probed_at: 0,
        platform: platform.into(),
        arch: if platform == "darwin" { "arm64" } else { "x64" }.into(),
        release: String::new(),
        cpu: Cpu { model: None, cores: 16, physical_cores: None, memory_bandwidth_g_bps: None },
        ram_bytes: ram_gib * GIB,
        unified,
        gpus,
        backends: backends.iter().map(|b| b.to_string()).collect(),
        engine: engine.map(|b| EngineBuild { backend: b.into(), version: Some("b11224".into()) }),
        disk_free_bytes: None,
    }
}

fn gpu(name: &str, vram_gib: f64) -> Gpu {
    Gpu { name: name.into(), vram_bytes: vram_gib * GIB, cores: None }
}

fn apple(name: &str, ram_gib: f64, cores: u32) -> HardwareProfile {
    let g = Gpu { name: name.into(), vram_bytes: ram_gib * GIB, cores: Some(cores) };
    machine("darwin", ram_gib, vec![g], true, &["metal", "cpu"], Some("metal"))
}

fn rtx_5090() -> HardwareProfile {
    machine("win32", 64.0, vec![gpu("NVIDIA GeForce RTX 5090", 32.0)], false, &["cuda", "vulkan", "cpu"], Some("cuda"))
}

fn rtx_4060_vulkan() -> HardwareProfile {
    machine("win32", 32.0, vec![gpu("NVIDIA GeForce RTX 4060", 8.0)], false, &["cuda", "vulkan", "cpu"], Some("vulkan"))
}

fn rx_7900_xtx() -> HardwareProfile {
    machine("win32", 32.0, vec![gpu("AMD Radeon RX 7900 XTX", 24.0)], false, &["vulkan", "cpu"], Some("vulkan"))
}

fn cpu_only() -> HardwareProfile {
    machine("win32", 16.0, vec![], false, &["cpu"], None)
}

fn task<'a>(r: &'a Recommendations, id: &str) -> &'a TaskPick {
    r.tasks.iter().find(|t| t.task == id).unwrap_or_else(|| panic!("task {id}"))
}

/// Every task answered with something that fits, each speed-gated task fast
/// enough or flagged, and a speed shown wherever the hardware is known.
fn assert_complete(r: &Recommendations, name: &str) {
    for t in &r.tasks {
        let p = t.pick.as_ref().unwrap_or_else(|| panic!("{name}: no pick for {}", t.task));
        assert_ne!(p.fit, Fit::TooBig, "{name} {}", t.task);
        assert!(p.headroom_bytes >= 0.0, "{name} {}", t.task);
        assert!(p.download_bytes > 0.0 && !p.files.is_empty(), "{name} {}", t.task);
        if let Some(min) = t.min_tokens_per_second {
            let s = p.speed.as_ref().unwrap_or_else(|| panic!("{name}: no speed for {}", t.task));
            assert!(s.tokens_per_second >= min || t.below_target_speed, "{name} {}: {s:?}", t.task);
        } else {
            assert!(p.speed.is_none(), "{name} {}: decode speed is not what {} waits on", t.task, t.task);
        }
    }
}

#[test]
fn prints_the_picks_for_review() {
    for (name, p) in [
        ("RTX 5090 / CUDA", rtx_5090()),
        ("RTX 4060 8 GB / Vulkan", rtx_4060_vulkan()),
        ("RX 7900 XTX / Vulkan", rx_7900_xtx()),
        ("M2 16 GB", apple("Apple M2", 16.0, 10)),
        ("M5 Max 128 GB", apple("Apple M5 Max", 128.0, 40)),
        ("CPU only, 16 GB", cpu_only()),
    ] {
        let r = rec(&p, bundled_feed());
        eprintln!(
            "\n{name}: {:?} budget {:.1} GiB ({:?})",
            r.hardware.class_id,
            r.budget.bytes / GIB,
            r.budget.placement
        );
        for t in &r.tasks {
            match &t.pick {
                Some(p) => eprintln!(
                    "  {:9} {:22} {:9} {:5.1} GiB  {:?}  {:?}{}",
                    t.task,
                    p.model_id,
                    p.quant,
                    p.memory_bytes / GIB,
                    p.fit,
                    p.speed.as_ref().map(|s| (s.tokens_per_second, s.basis)),
                    if t.below_target_speed { "  below target" } else { "" }
                ),
                None => eprintln!("  {:9} none", t.task),
            }
        }
    }
}

#[test]
fn windows_nvidia_runs_the_big_models_on_the_gpu() {
    let r = rec(&rtx_5090(), bundled_feed());
    assert_complete(&r, "5090");
    assert_eq!(r.hardware.class_id.as_deref(), Some("nvidia-rtx-5090"));
    assert_eq!(r.hardware.backend, "cuda");
    assert_eq!(r.budget.placement, Placement::Gpu);
    assert_eq!(r.budget.bytes, 31.0 * GIB, "32 GB less the display's share");
    let feed = bundled_feed();
    for t in &r.tasks {
        let p = t.pick.as_ref().unwrap();
        assert_eq!(p.placement, Placement::Gpu, "{}", t.task);
        if let Some(s) = &p.speed {
            // CUDA has its own dense and MoE calibrations; Qwen3.6 35B A3B was measured on this card.
            assert!(
                matches!(s.basis, SpeedBasis::Estimated | SpeedBasis::Measured),
                "{} {}: {s:?}",
                t.task,
                p.model_id
            );
            // Reading included, the average is below writing; deep in a conversation writing is no faster.
            let avg = s.average_tokens_per_second.unwrap_or_else(|| panic!("{} has no average: {s:?}", t.task));
            assert!(avg < s.tokens_per_second && s.detail.decode_at_context <= s.tokens_per_second, "{s:?}");
            assert!(s.detail.prefill.is_some() && s.detail.borrowed_from.is_none(), "{s:?}");
        }
    }
    let _ = feed;
}

#[test]
fn mixture_of_experts_models_get_their_own_efficiency() {
    let feed = bundled_feed();
    let speed = |r: &Recommendations, model: &str, quant: &str| {
        let o = r.tasks.iter().flat_map(|t| &t.options).find(|o| o.model_id == model && o.quant == quant);
        o.and_then(|o| o.speed.clone()).unwrap_or_else(|| panic!("{model} {quant}"))
    };
    let bpt = |model: &str, quant: &str| {
        let m = feed.models.iter().find(|m| m.id == model).unwrap();
        m.quants.iter().find(|q| q.label == quant).unwrap().bytes_per_token
    };
    // A token takes its bytes over efficiency x bandwidth, plus the backend's overhead.
    let decode = |eff: f64, bandwidth: f64, overhead_ms: f64, bytes: f64| {
        (1.0 / (bytes / (eff * bandwidth * 1e9) + overhead_ms / 1000.0)).round()
    };
    let cal = |b: &str| feed.calibration.get(b).unwrap();
    // Metal's MoE efficiency is measured (Qwen3.6 35B A3B at 108 tok/s on a 40-core M5 Max);
    // its Q8_0 is estimated with it.
    let m5 = rec(&apple("Apple M5 Max", 128.0, 40), feed);
    let s = speed(&m5, "qwen3.6-35b-a3b", "Q8_0");
    let metal = cal("metal");
    let want =
        decode(metal.moe_efficiency.unwrap(), 614.0, metal.token_overhead_ms.unwrap(), bpt("qwen3.6-35b-a3b", "Q8_0"));
    assert_eq!((s.tokens_per_second, s.basis), (want, SpeedBasis::Estimated));
    // CUDA measured its own MoE efficiency too.
    let cuda = rec(&rtx_5090(), feed);
    let s = speed(&cuda, "gemma-4-26b-a4b", "UD-Q4_K_M");
    let c = cal("cuda");
    let want =
        decode(c.moe_efficiency.unwrap(), 1792.0, c.token_overhead_ms.unwrap(), bpt("gemma-4-26b-a4b", "UD-Q4_K_M"));
    assert_eq!((s.tokens_per_second, s.basis), (want, SpeedBasis::Estimated));
    // The CPU has none: its dense efficiency scaled by CUDA's MoE-to-dense ratio, borrowed.
    let cpu = rec(&cpu_only(), feed);
    let s = speed(&cpu, "qwen3.6-35b-a3b", "UD-Q4_K_M");
    let own = cal("cpu");
    let eff = own.efficiency.unwrap() * c.moe_efficiency.unwrap() / c.efficiency.unwrap();
    let want = decode(eff, 50.0, own.token_overhead_ms.unwrap(), bpt("qwen3.6-35b-a3b", "UD-Q4_K_M"));
    assert_eq!((s.tokens_per_second, s.basis), (want, SpeedBasis::EstimatedBorrowed));
    assert_eq!(s.detail.borrowed_from.as_deref(), Some("cuda"));
}

#[test]
fn windows_amd_on_vulkan_says_its_speed_is_borrowed() {
    let r = rec(&rx_7900_xtx(), bundled_feed());
    assert_complete(&r, "7900 XTX");
    assert_eq!(r.hardware.class_id.as_deref(), Some("amd-rx-7900-xtx"));
    assert_eq!(r.hardware.backend, "vulkan");
    // Vulkan's figures were measured on an NVIDIA card: on an AMD one they are borrowed.
    let s = task(&r, "chat").pick.as_ref().unwrap().speed.clone().unwrap();
    assert_eq!(s.basis, SpeedBasis::EstimatedBorrowed);
    assert_eq!(s.detail.borrowed_from.as_deref(), Some("vulkan:nvidia"));
}

#[test]
fn a_small_nvidia_card_on_the_default_vulkan_build_still_gets_a_set() {
    let r = rec(&rtx_4060_vulkan(), bundled_feed());
    assert_complete(&r, "4060");
    for t in &r.tasks {
        assert!(t.pick.as_ref().unwrap().memory_bytes <= 7.0 * GIB * 0.9, "{}", t.task);
    }
    // An NVIDIA card is what Vulkan was measured on: its own figure, not a borrowed one.
    let s = task(&r, "chat").pick.as_ref().unwrap().speed.clone().unwrap();
    assert_eq!((s.basis, s.detail.borrowed_from), (SpeedBasis::Estimated, None));
}

#[test]
fn apple_silicon_budgets_the_gpu_share_of_unified_memory() {
    let small = rec(&apple("Apple M2", 16.0, 10), bundled_feed());
    assert_complete(&small, "M2 16 GB");
    assert_eq!(small.budget.placement, Placement::Unified);
    assert_eq!(small.budget.bytes, (16.0 * GIB * 2.0 / 3.0).round(), "two thirds up to 36 GB");
    assert_eq!(small.hardware.class_id.as_deref(), Some("apple-m2"));

    let big = rec(&apple("Apple M5 Max", 128.0, 40), bundled_feed());
    assert_complete(&big, "M5 Max");
    assert_eq!(big.budget.bytes, 96.0 * GIB, "three quarters above 36 GB");
    assert_eq!(big.hardware.class_id.as_deref(), Some("apple-m5-max-40"));
}

#[test]
fn a_measured_speed_is_used_as_is() {
    // Only the Q4_K_M build of Gemma 4 12B, which the feed measured on a 40-core M5 Max.
    let mut feed = bundled_feed().clone();
    for m in &mut feed.models {
        m.quants.retain(|q| q.label != "Q8_0");
    }
    let speed_of = |r: &Recommendations| {
        let o = task(r, "chat").options.iter().find(|o| o.model_id == "gemma-4-12b").unwrap();
        o.speed.clone().unwrap()
    };
    let s = speed_of(&rec(&apple("Apple M5 Max", 128.0, 40), &feed));
    assert_eq!((s.tokens_per_second, s.basis), (61.8, SpeedBasis::Measured));
    // The same file on a 32-core M5 Max is another class: estimated, never the 40-core measurement.
    let r32 = rec(&apple("Apple M5 Max", 128.0, 32), &feed);
    assert_eq!(r32.hardware.class_id.as_deref(), Some("apple-m5-max"));
    assert_eq!(speed_of(&r32).basis, SpeedBasis::Estimated);
}

#[test]
fn a_comfortable_smaller_quant_beats_a_bigger_one_at_the_edge() {
    let r = rec(&apple("Apple M5 Max", 128.0, 40), bundled_feed());
    let code = task(&r, "code").pick.as_ref().unwrap();
    assert_eq!((code.model_id.as_str(), code.quant.as_str(), code.fit), ("qwen3-coder-next", "Q4_K_M", Fit::Fits));
}

#[test]
fn when_nothing_is_fast_enough_the_pick_is_the_fastest_that_fits() {
    let r = rec(&cpu_only(), bundled_feed());
    let code = task(&r, "code");
    assert!(code.below_target_speed);
    let fastest = code
        .options
        .iter()
        .filter(|o| o.fit != Fit::TooBig)
        .map(|o| o.speed.as_ref().unwrap().tokens_per_second)
        .fold(0.0, f64::max);
    assert_eq!(code.pick.as_ref().unwrap().speed.as_ref().unwrap().tokens_per_second, fastest);
}

#[test]
fn cpu_only_runs_small_models_and_is_honest_about_speed() {
    let r = rec(&cpu_only(), bundled_feed());
    assert_complete(&r, "CPU only");
    assert_eq!(r.budget.placement, Placement::Cpu);
    assert_eq!(r.budget.bytes, 12.0 * GIB, "16 GB less the OS and apps");
    assert_eq!(r.hardware.backend, "cpu");
    // The CPU is calibrated in its own right; without a bandwidth read from the machine, 50 GB/s is assumed.
    let s = task(&r, "chat").pick.as_ref().unwrap().speed.clone().unwrap();
    assert_eq!(s.basis, SpeedBasis::Estimated);
    assert_eq!((s.detail.bandwidth_g_bps, s.detail.bandwidth_probed), (Some(50.0), false));
    // Read from the machine (two DDR5-6400 modules), the bandwidth is its own and writing is faster.
    let mut fast = cpu_only();
    fast.cpu.memory_bandwidth_g_bps = Some(102.0);
    fast.cpu.physical_cores = Some(8);
    let f = task(&rec(&fast, bundled_feed()), "chat").pick.clone().unwrap();
    let fs = f.speed.unwrap();
    assert_eq!((fs.detail.bandwidth_g_bps, fs.detail.bandwidth_probed), (Some(102.0), true));
    assert_eq!(fs.detail.tflops, Some(1.3), "8 cores at the nominal 160 GFLOPS");
    assert!(fs.average_tokens_per_second.is_some(), "{fs:?}");
}

#[test]
fn a_gpu_the_table_does_not_know_gets_no_speed_rather_than_a_guess() {
    let laptop = machine(
        "win32",
        32.0,
        vec![gpu("NVIDIA GeForce RTX 4070 Laptop GPU", 8.0)],
        false,
        &["cuda", "cpu"],
        Some("cuda"),
    );
    let r = rec(&laptop, bundled_feed());
    assert_eq!(r.hardware.class_id, None, "a laptop part is not the desktop card");
    let chat = task(&r, "chat");
    assert!(chat.pick.is_some());
    assert!(chat.options.iter().all(|o| o.speed.is_none()));
}

#[test]
fn a_gpu_too_small_for_everything_falls_back_to_the_cpu() {
    let tiny = machine("win32", 32.0, vec![gpu("NVIDIA GeForce GTX 1650", 0.5)], false, &["cuda", "cpu"], Some("cuda"));
    let r = rec(&tiny, bundled_feed());
    let chat = task(&r, "chat").pick.as_ref().unwrap();
    assert_eq!(chat.placement, Placement::Cpu);
}

#[test]
fn a_cpu_engine_build_ignores_the_gpu() {
    let p = machine("win32", 32.0, vec![gpu("NVIDIA GeForce RTX 5090", 32.0)], false, &["cuda", "cpu"], Some("cpu"));
    let r = rec(&p, bundled_feed());
    assert_eq!(r.budget.placement, Placement::Cpu);
    assert_eq!(r.hardware.backend, "cpu");
}

#[test]
fn hardware_names_match_the_most_specific_row() {
    let feed = bundled_feed();
    let id =
        |name: &str, gib: f64, cores: Option<u32>| match_class(feed, name, gib * GIB, cores).map(|c| c.id.as_str());
    assert_eq!(id("NVIDIA GeForce RTX 4070 Ti SUPER", 16.0, None), Some("nvidia-rtx-4070-ti-super"));
    assert_eq!(id("NVIDIA GeForce RTX 4070 Ti", 12.0, None), Some("nvidia-rtx-4070-ti"));
    assert_eq!(id("NVIDIA GeForce RTX 4070", 12.0, None), Some("nvidia-rtx-4070"));
    assert_eq!(id("NVIDIA GeForce RTX 3060", 12.0, None), Some("nvidia-rtx-3060-12gb"));
    assert_eq!(id("NVIDIA GeForce RTX 3060", 8.0, None), Some("nvidia-rtx-3060"));
    assert_eq!(id("AMD Radeon RX 7900 XT", 20.0, None), Some("amd-rx-7900-xt"));
    assert_eq!(id("Intel(R) Arc(TM) B580 Graphics", 12.0, None), Some("intel-arc-b580"));
    assert_eq!(id("Apple M4 Max", 64.0, Some(32)), Some("apple-m4-max"));
    assert_eq!(id("Apple M4 Max", 64.0, Some(40)), Some("apple-m4-max-40"));
    assert_eq!(id("Apple M4 Pro", 48.0, Some(20)), Some("apple-m4-pro"));
    assert_eq!(id("Apple M4", 16.0, Some(10)), Some("apple-m4"));
    assert_eq!(id("NVIDIA GeForce RTX 4090 Laptop GPU", 16.0, None), None);
    assert_eq!(id("NVIDIA RTX PRO 6000 Blackwell", 96.0, None), None);
}

#[test]
fn the_kv_cache_matches_what_llama_cpp_allocates() {
    // llama-server b11429 at 32768 context, one slot, f16 (2026-10-22):
    // Gemma 4 12B holds 512 MiB on its 8 global layers and 1440 MiB on its 40
    // sliding-window layers (4608 cells: the four sequences llama-server runs
    // when the engine passes no --parallel); Qwen3.5 4B holds 1024 MiB on its 8
    // attention layers and none on its recurrent ones.
    let feed = bundled_feed();
    let kv = |id: &str| &feed.models.iter().find(|m| m.id == id).unwrap().kv;
    assert_eq!(kv_bytes(kv("gemma-4-12b"), 32768.0), (512.0 + 1440.0) * 1024.0 * 1024.0);
    assert_eq!(kv_bytes(kv("qwen3.5-4b"), 32768.0), 1024.0 * 1024.0 * 1024.0);
}

#[test]
fn every_candidate_is_in_the_feed() {
    let feed = bundled_feed();
    assert_eq!(feed.format, 2);
    for t in &feed.tasks {
        for c in &t.candidates {
            let m = feed.models.iter().find(|m| &m.id == c).unwrap_or_else(|| panic!("{} names {c}", t.id));
            assert!(!t.projector || m.projector.is_some(), "{c} for {} needs a projector", t.id);
        }
    }
}

#[test]
fn download_labels_are_the_catalogs() {
    use nekko_machine::recommend::download_label;
    assert_eq!(download_label("Qwen3.6-35B-A3B-UD-Q4_K_M.gguf"), "Q4_K_M");
    assert_eq!(download_label("gemma-4-12b-it-Q4_K_M.gguf"), "Q4_K_M");
    assert_eq!(download_label("Qwen3-Coder-Next-Q8_0-00001-of-00003.gguf"), "Q8_0");
    assert_eq!(download_label("gpt-oss-120b-MXFP4.gguf"), "MXFP4");
    assert_eq!(download_label("bge-small-en-v1.5-f16.gguf"), "F16");
    assert_eq!(download_label("Q8_0/big-Q8_0-00001-of-00003.gguf"), "Q8_0");
    assert_eq!(download_label("weird-name.gguf"), "weird-name");
    // Every pick in the feed downloads under a label the catalog gives it.
    for m in &bundled_feed().models {
        for q in &m.quants {
            let label = download_label(&q.files[0]);
            assert!(q.label.to_uppercase().ends_with(&label), "{} {} -> {label}", m.id, q.label);
        }
    }
}

#[test]
fn speeds_measured_here_replace_the_estimate_and_move_the_pick() {
    use nekko_machine::measured::machine_key;
    let m5 = apple("Apple M5 Max", 128.0, 40);
    // Only the quant that will be measured, so the row cannot fall back to another one.
    let mut owned = bundled_feed().clone();
    owned.models.iter_mut().find(|m| m.id == "qwen3.8-27b").unwrap().quants.retain(|q| q.label == "UD-Q4_K_M");
    let feed = &owned;
    let before = rec(&m5, feed);
    let chat = task(&before, "chat").pick.clone().unwrap();
    assert_eq!(chat.model_id, "qwen3.8-27b");

    // This machine ran that file three times at about 12 tok/s: under chat's 20.
    let mut local = LocalSpeeds::default();
    for tps in [11.0, 12.0, 13.0] {
        local.add(&format!("/models/{}", chat.files[0]), &machine_key(&m5), tps, 1);
    }
    let after = recommend(&m5, feed, &local);
    let was =
        task(&after, "chat").options.iter().find(|o| o.model_id == "qwen3.8-27b" && o.quant == chat.quant).unwrap();
    let s = was.speed.clone().unwrap();
    assert_eq!((s.tokens_per_second, s.basis, s.samples), (12.0, SpeedBasis::MeasuredHere, Some(3)));
    assert!(was.too_slow);
    assert_ne!(
        task(&after, "chat").pick.as_ref().unwrap().model_id,
        "qwen3.8-27b",
        "the next candidate fast enough takes it"
    );

    // Measured on another machine: the estimate stands.
    let other = recommend(&rtx_5090(), feed, &local);
    assert_eq!(task(&other, "chat").pick.as_ref().unwrap().model_id, "qwen3.8-27b");
}

/* -------------------------------------------------------------- pictures */

fn image<'a>(r: &'a Recommendations, id: &str) -> &'a ImageTaskPick {
    r.image_tasks.iter().find(|t| t.task == id).unwrap_or_else(|| panic!("image task {id}"))
}

/// The pick for a picture task: model, quant, offloaded, placement.
fn image_pick(p: &HardwareProfile, id: &str) -> (String, String, bool, Placement) {
    let r = rec(p, bundled_feed());
    let pick = image(&r, id).pick.clone().unwrap_or_else(|| panic!("no {id} pick"));
    assert_ne!(pick.fit, Fit::TooBig);
    assert!(pick.capabilities.contains(&image(&r, id).capability), "{id}: {pick:?}");
    assert_eq!(pick.download_bytes, pick.weights_bytes + pick.companion_bytes);
    (pick.model_id, pick.quant, pick.offload_to_cpu, pick.placement)
}

fn want(model: &str, quant: &str, offload: bool, placement: Placement) -> (String, String, bool, Placement) {
    (model.into(), quant.into(), offload, placement)
}

#[test]
fn every_picture_task_is_answered_with_a_model_that_can_do_it() {
    let feed = bundled_feed();
    assert_eq!(
        feed.image_tasks.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(),
        ["imageCreate", "imageEdit", "videoCreate"]
    );
    for t in &feed.image_tasks {
        for c in &t.candidates {
            let m = feed.image_models.iter().find(|m| &m.id == c).unwrap_or_else(|| panic!("{c}"));
            assert!(m.capabilities.contains(&t.capability), "{} lists {c}", t.id);
            assert!(!m.companions.is_empty() && m.companions.iter().all(|f| f.size_bytes > 0.0), "{c}");
        }
    }
}

#[test]
fn a_picture_time_is_only_ever_one_that_was_measured() {
    use nekko_machine::measured::machine_key;
    use nekko_machine::recommend::ImageMeasured;
    let card = rtx_5090();
    let before = rec(&card, bundled_feed());
    let pick = image(&before, "imageCreate").pick.clone().unwrap();
    assert_eq!(pick.time, None, "nothing measured, nothing said");
    assert!(!serde_json::to_string(&pick).unwrap().contains("\"time\""));

    // A run on this class of hardware, at the size and steps it was made at.
    let mut owned = bundled_feed().clone();
    owned.image_measured.push(ImageMeasured {
        hardware: before.hardware.class_id.clone().unwrap(),
        model: pick.model_id.clone(),
        quant: pick.quant.clone(),
        seconds: 18.0,
        width: 1024,
        height: 1024,
        steps: 20,
    });
    let t = image(&rec(&card, &owned), "imageCreate").pick.clone().unwrap().time.unwrap();
    assert_eq!(
        (t.seconds, t.basis, t.samples, t.width, t.steps),
        (18.0, SpeedBasis::Measured, None, Some(1024), Some(20))
    );

    // Three pictures made here replace it: the median, with no size claimed.
    let mut local = LocalSpeeds::default();
    for s in [21.0, 26.0, 24.0] {
        local.add_picture(&format!("/models/image/{}", pick.files[0]), &machine_key(&card), s, 1);
    }
    let t = image(&recommend(&card, &owned, &local), "imageCreate").pick.clone().unwrap().time.unwrap();
    assert_eq!((t.seconds, t.basis, t.samples, t.width), (24.0, SpeedBasis::MeasuredHere, Some(3), None));
}

#[test]
fn a_big_nvidia_card_keeps_every_file_on_the_gpu() {
    // Q8_0 of Qwen Image would leave little room: the comfortable Q4_K_M wins.
    assert_eq!(image_pick(&rtx_5090(), "imageCreate"), want("qwen-image", "Q4_K_M", false, Placement::Gpu));
    assert_eq!(image_pick(&rtx_5090(), "imageEdit"), want("qwen-image-edit-2511", "Q4_K_M", false, Placement::Gpu));
}

#[test]
fn an_8_gb_card_runs_pictures_by_offloading_to_the_cpu_and_says_so() {
    let p = rtx_4060_vulkan();
    assert_eq!(image_pick(&p, "imageCreate"), want("z-image-turbo", "Q4_K", true, Placement::Gpu));
    // FLUX.2 klein edits too; at Q4_0 the largest stage fits with room to spare.
    assert_eq!(image_pick(&p, "imageEdit"), want("flux2-klein-4b", "Q4_0", true, Placement::Gpu));
    // Qwen Image is offered, and said not to fit, rather than left out.
    let r = rec(&p, bundled_feed());
    let qwen = image(&r, "imageCreate").options.iter().find(|o| o.model_id == "qwen-image").unwrap();
    assert_eq!(qwen.fit, Fit::TooBig);
}

#[test]
fn apple_silicon_never_offloads_one_pool_to_itself() {
    assert_eq!(
        image_pick(&apple("Apple M5 Max", 64.0, 40), "imageCreate"),
        want("qwen-image", "Q8_0", false, Placement::Unified)
    );
    let m2 = apple("Apple M2", 16.0, 10);
    assert_eq!(image_pick(&m2, "imageCreate"), want("z-image-turbo", "Q4_K", false, Placement::Unified));
    assert_eq!(image_pick(&m2, "imageEdit"), want("flux2-klein-4b", "Q4_0", false, Placement::Unified));
    let r = rec(&m2, bundled_feed());
    assert!(r.image_tasks.iter().flat_map(|t| &t.options).all(|o| !o.offload_to_cpu));
}

#[test]
fn without_a_gpu_the_smallest_picture_model_that_fits_is_picked() {
    let p = cpu_only();
    assert_eq!(image_pick(&p, "imageCreate"), want("z-image-turbo", "Q4_K", false, Placement::Cpu));
    assert_eq!(image_pick(&p, "imageEdit"), want("flux2-klein-4b", "Q8_0", false, Placement::Cpu));
}

#[test]
fn a_card_too_small_even_to_offload_falls_back_to_system_ram() {
    let p = machine("win32", 16.0, vec![gpu("NVIDIA GeForce GTX 1650", 4.0)], false, &["cuda", "cpu"], Some("cuda"));
    assert_eq!(image_pick(&p, "imageCreate"), want("z-image-turbo", "Q4_K", false, Placement::Cpu));
}

#[test]
fn video_clips_need_a_graphics_card_or_unified_memory() {
    assert_eq!(image_pick(&rtx_5090(), "videoCreate"), want("wan2.2-ti2v-5b", "Q8_0", false, Placement::Gpu));
    assert_eq!(
        image_pick(&apple("Apple M5 Max", 64.0, 40), "videoCreate"),
        want("wan2.2-ti2v-5b", "Q8_0", false, Placement::Unified)
    );
    // An 8 GB card cannot hold the text encoder even offloading, and a clip on the processor would take hours: no pick.
    for p in [rtx_4060_vulkan(), cpu_only()] {
        let r = rec(&p, bundled_feed());
        let t = image(&r, "videoCreate");
        assert!(t.pick.is_none(), "{:?}", t.pick);
        assert!(!t.options.is_empty(), "the model is still listed, said not to fit");
    }
}

/// Each pick lists every quant of its model with what it needs here, and the
/// longest context that still fits beside its weights: never below the
/// context it was picked at, never past the model's own, and shorter for a
/// bigger quant of the same model.
#[test]
fn picks_say_what_each_quant_needs_and_how_much_context_fits() {
    let r = rec(&rtx_5090(), bundled_feed());
    for t in &r.tasks {
        let p = t.pick.as_ref().unwrap();
        assert!(!p.quants.is_empty(), "{}", t.task);
        assert!(p.quants.iter().any(|q| q.quant == p.quant), "{}: the pick's own quant is listed", t.task);
        assert!(
            p.fit_context_tokens >= p.context_tokens.min(p.max_context_tokens.unwrap_or(f64::MAX)) - 1024.0,
            "{}",
            t.task
        );
        if let Some(max) = p.max_context_tokens {
            assert!(p.fit_context_tokens <= max, "{}", t.task);
        }
        for q in &p.quants {
            assert!(q.memory_bytes > q.download_bytes, "{} {}: memory counts more than the weights", t.task, q.quant);
            if q.download_bytes > p.download_bytes {
                assert!(q.fit_context_tokens <= p.fit_context_tokens, "{} {}", t.task, q.quant);
            }
        }
    }
}

/* ------------------------------------------------- a model page's builds */

fn builds(repo: &str, name: &str, list: &[(&str, &str, f64)]) -> nekko_machine::speed::BuildsQuery {
    let builds: Vec<_> = list
        .iter()
        .map(|(file, quant, gb)| serde_json::json!({ "file": file, "quant": quant, "sizeBytes": gb * 1e9 }))
        .collect();
    serde_json::from_value(serde_json::json!({ "repo": repo, "name": name, "builds": builds })).unwrap()
}

fn estimates(p: &HardwareProfile, q: &nekko_machine::speed::BuildsQuery) -> nekko_machine::BuildEstimates {
    nekko_machine::estimate_builds(p, bundled_feed(), &LocalSpeeds::default(), q)
}

#[test]
fn a_model_page_gets_the_feeds_own_figures_for_the_feeds_own_file() {
    let feed = bundled_feed();
    let m = feed.models.iter().find(|m| m.id == "qwen3.6-35b-a3b").unwrap();
    let q = m.quants.iter().find(|q| q.label == "UD-Q4_K_M").unwrap();
    let file = q.files[0].rsplit('/').next().unwrap();
    let e = estimates(&rtx_5090(), &builds(&m.repo, &m.name, &[(file, "UD-Q4_K_M", q.size_bytes / 1e9)]));
    let s = &e.estimates[file];
    // Measured on this card's class with CUDA: decode and prefill as measured.
    assert_eq!((s.tokens_per_second, s.basis), (276.6, SpeedBasis::Measured));
    assert_eq!(
        s.detail.prefill.as_ref().map(|p| (p.tokens_per_second, p.basis)),
        Some((12278.0, SpeedBasis::Measured))
    );
    assert_eq!(e.reply.reply_tokens, 500.0);
    // Another repository's build of a model the feed knows takes its shape.
    let other = estimates(
        &rtx_5090(),
        &builds("bartowski/Qwen_Qwen3.6-35B-A3B-GGUF", "Qwen3.6 35B A3B", &[("x-Q4_K_M.gguf", "Q4_K_M", 21.0)]),
    );
    let o = &other.estimates["x-Q4_K_M.gguf"];
    assert!(o.detail.moe && o.detail.build == nekko_machine::speed::BuildSource::Family, "{o:?}");
    assert!(o.detail.bytes_per_token < 21e9 * 0.15, "only the routed experts are read: {o:?}");
}

#[test]
fn a_build_the_feed_does_not_know_is_sized_from_its_name_or_file() {
    let p = rtx_5090();
    let q = builds(
        "someone/Brand-New-30B-A3B-GGUF",
        "Brand New 30B A3B",
        &[("Brand-New-30B-A3B-Q4_K_M.gguf", "Q4_K_M", 18.0)],
    );
    let s = &estimates(&p, &q).estimates["Brand-New-30B-A3B-Q4_K_M.gguf"];
    assert_eq!(s.detail.build, nekko_machine::speed::BuildSource::Name);
    assert_eq!((s.detail.bytes_per_token, s.detail.active_params), ((18e9 * 3.0 / 30.0_f64).round(), Some(3e9)));
    // A dense one: 95% of the file, and no KV cache read it could know.
    let q = builds("someone/Plain-12B-GGUF", "Plain 12B", &[("Plain-12B-Q8_0.gguf", "Q8_0", 12.5)]);
    let s = &estimates(&p, &q).estimates["Plain-12B-Q8_0.gguf"];
    assert_eq!(s.detail.build, nekko_machine::speed::BuildSource::Size);
    assert_eq!(s.detail.decode_at_context, s.tokens_per_second, "no KV term without the model's shape");
    // A mixture of experts whose name does not say its active size, and a build of no size: no figure.
    let q = builds(
        "someone/Mixtral-8x7B-GGUF",
        "Mixtral 8x7B",
        &[("Mixtral-8x7B-Q4_K_M.gguf", "Q4_K_M", 26.0), ("x.gguf", "Q4_K_M", 0.0)],
    );
    assert!(estimates(&p, &q).estimates.is_empty());
}

#[test]
fn a_build_too_big_for_the_gpu_is_split_with_system_ram_and_slower_for_it() {
    // An 8 GB card: a 12B Q4 fits, a 12B Q8 is split.
    let mut p = rtx_4060_vulkan();
    p.cpu.memory_bandwidth_g_bps = Some(96.0);
    p.cpu.physical_cores = Some(8);
    let q = builds(
        "someone/Plain-12B-GGUF",
        "Plain 12B",
        &[("Plain-12B-Q4_K_M.gguf", "Q4_K_M", 4.0), ("Plain-12B-Q8_0.gguf", "Q8_0", 12.5)],
    );
    let e = estimates(&p, &q);
    let (small, big) = (&e.estimates["Plain-12B-Q4_K_M.gguf"], &e.estimates["Plain-12B-Q8_0.gguf"]);
    assert_eq!(small.detail.cpu_share, None);
    let share = big.detail.cpu_share.unwrap();
    let room = 7.0 * GIB * 0.9 - GIB;
    assert_eq!(share, ((1.0 - room / 12.5e9) * 100.0).round() / 100.0);
    // Reading the RAM's share at its own pace: well under the card's speed for the size.
    let on_card = small.tokens_per_second * 4.0 / 12.5;
    assert!(big.tokens_per_second < on_card * 0.6, "{} against {on_card}", big.tokens_per_second);
    assert!(big.average_tokens_per_second.unwrap() < small.average_tokens_per_second.unwrap());
}

#[test]
fn macs_read_prompts_at_their_own_generations_pace() {
    // The same 8B build on each: reading speed per TFLOPS, and where it comes from.
    let q = builds("someone/Plain-8B-GGUF", "Plain 8B", &[("Plain-8B-Q4_K_M.gguf", "Q4_K_M", 5.0)]);
    let prefill = |p: &HardwareProfile| {
        let s = estimates(p, &q).estimates["Plain-8B-Q4_K_M.gguf"].clone();
        let part = s.detail.prefill.clone().unwrap();
        (part.basis, s.detail.borrowed_from, part.tokens_per_second / s.detail.tflops.unwrap())
    };
    // An M5's GPU has matrix units: its own figure, from our M5 Max run and llama.cpp's M5 rows.
    let (basis, from, m5) = prefill(&apple("Apple M5 Max", 128.0, 40));
    assert_eq!((basis, from), (SpeedBasis::Estimated, None));
    // An M2 has none: llama.cpp's public table, named as such and marked rough.
    let (basis, from, m2) = prefill(&apple("Apple M2", 16.0, 10));
    assert_eq!(basis, SpeedBasis::EstimatedBorrowed);
    assert_eq!(from.as_deref(), Some("public llama.cpp results for M1 to M4 chips"));
    assert!(m5 > 2.0 * m2, "{m5} against {m2}");
}
