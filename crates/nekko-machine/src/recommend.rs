//! Model recommendations (`machine:recommendations`): which model to run for
//! each task on this machine, with the speed to expect and the memory left
//! over, before anything is downloaded.
//!
//! The feed (`model-feed.json`) is built offline by `scripts/model-feed.mjs`
//! from an editorial list and the files' own headers; nothing here reaches
//! the network. For each task the candidates are tried best first, each at its
//! best quant first, and the pick is the first that fits the memory budget
//! with room to spare and is fast enough for the task.
//!
//! **Memory** is weights + KV cache + compute buffers, the planner's terms
//! (`nekko-engine`'s `capacity.rs`), with the KV cache counted layer by layer
//! as the feed records it: recurrent layers keep none, sliding-window layers
//! stop growing at their window.
//!
//! **Speed** is decode tokens/s at the start of a conversation, with the
//! average a typical reply runs at (reading its prompt, then writing) and the
//! parts of it (`speed.rs`). A figure measured on this class of hardware with
//! this file is used as is. Otherwise it is estimated from the memory bandwidth
//! (decode) and compute (prefill) the hardware table gives, with efficiencies
//! measured per backend. A backend whose efficiency is borrowed, or hardware
//! not in the table, says so; a GPU the table does not know gets no figure
//! rather than a guess.
//!
//! **Pictures** (`imageTasks`) are picked by memory alone: the weights, the
//! companion files and an allowance for working buffers, or with sd.cpp's CPU
//! offload the largest of them. No seconds-per-image figure is claimed until
//! one is measured.

use crate::measured::{LocalSpeeds, machine_key};
use crate::profile::HardwareProfile;
use crate::speed::{self, BuildsQuery, Device, Local, Reply, Speed, TYPICAL_REPLY};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const GIB: f64 = 1024.0 * 1024.0 * 1024.0;
const MIB: f64 = 1024.0 * 1024.0;

/// What the display, the driver and other programs keep on a discrete GPU.
const VRAM_RESERVE_BYTES: f64 = GIB;
/// What the OS and the user's normal apps keep of system RAM (as the readiness advisor holds back).
const RAM_RESERVE_BYTES: f64 = 4.0 * GIB;
/// A pick may use at most this share of the budget, leaving room for a longer conversation.
const PICK_SHARE: f64 = 0.9;
/// Up to this share the fit is comfortable; above it, tight.
const COMFORT_SHARE: f64 = 0.75;
/// llama.cpp's default micro-batch: a sliding-window layer holds its window plus one.
const UBATCH_TOKENS: f64 = 512.0;
/// The sequences `llama-server` serves when the engine starts a one-slot load
/// (no `--parallel`), each with its own window over one unified cache.
const AUTO_SEQUENCES: f64 = 4.0;
/// The planner's compute-buffer allowance (`estimate_overhead_bytes` in `nekko-engine`).
const OVERHEAD_FLOOR_BYTES: f64 = 256.0 * MIB;
const GRAPH_CONTEXT_CAP: f64 = 8192.0;

/* ------------------------------------------------------------------ feed */

/// The bundled feed, the one shipped with this build.
pub fn bundled_feed() -> &'static Feed {
    static F: std::sync::OnceLock<Feed> = std::sync::OnceLock::new();
    F.get_or_init(|| serde_json::from_str(include_str!("model-feed.json")).expect("the bundled model feed parses"))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Feed {
    pub format: u32,
    pub version: String,
    pub tasks: Vec<Task>,
    pub models: Vec<Model>,
    pub hardware: Hardware,
    pub calibration: BTreeMap<String, Calibration>,
    #[serde(default)]
    pub measured: Vec<Measured>,
    /// Picture tasks (create, edit), picked by memory alone.
    #[serde(default)]
    pub image_tasks: Vec<ImageTask>,
    #[serde(default)]
    pub image_models: Vec<ImageModel>,
    /// Seconds a picture or clip, measured on real hardware with the feed's own file.
    #[serde(default)]
    pub image_measured: Vec<ImageMeasured>,
}

/// A list's version, `YYYY-MM-DD.N`, in the order lists were made: the date, then the day's count.
pub fn feed_version_key(version: &str) -> (String, u32) {
    let (date, n) = version.split_once('.').unwrap_or((version, "0"));
    (date.to_string(), n.parse().unwrap_or(0))
}

/// A picture task: a diffusion model that can do `capability`, at 1024x1024.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageTask {
    pub id: String,
    pub label: String,
    /// `create` or `edit`; every candidate can do it.
    pub capability: String,
    /// Room for sd.cpp's working buffers on top of every file resident (an
    /// editorial assumption until peak memory is measured per family).
    pub compute_allowance_bytes: f64,
    /// Never picked from system RAM: on a CPU it would take hours (video).
    #[serde(default)]
    pub gpu_only: bool,
    pub candidates: Vec<String>,
}

/// A diffusion model with the companion files (text encoders, VAE) it starts with.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageModel {
    pub id: String,
    pub repo: String,
    pub name: String,
    pub owner: String,
    pub license: String,
    pub capabilities: Vec<String>,
    /// The engine's companion set the downloaded file resolves to (`acquire.rs`).
    pub companion_set: String,
    pub quants: Vec<ImageQuant>,
    pub companions: Vec<ImageCompanion>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageQuant {
    pub label: String,
    pub files: Vec<String>,
    pub size_bytes: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageCompanion {
    pub repo: String,
    pub file: String,
    pub size_bytes: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub label: String,
    pub context_tokens: f64,
    /// Below this a model is too slow for the task. Absent where decode speed
    /// is not what the task waits on (embeddings).
    pub min_tokens_per_second: Option<f64>,
    /// The task needs the model's image projector loaded beside it.
    #[serde(default)]
    pub projector: bool,
    pub candidates: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub id: String,
    pub repo: String,
    pub name: String,
    pub owner: String,
    pub max_context: Option<f64>,
    pub geometry: Geometry,
    pub kv: Kv,
    /// Present on a mixture-of-experts model.
    pub experts: Option<Experts>,
    pub quants: Vec<Quant>,
    pub projector: Option<Projector>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Geometry {
    pub layers: Option<f64>,
    pub head_dim: Option<f64>,
}

/// KV cache per token of context, f16, split by how the layers grow.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Kv {
    pub full_bytes_per_token: f64,
    #[serde(default)]
    pub swa_bytes_per_token: f64,
    #[serde(default)]
    pub sliding_window: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Experts {
    pub total: f64,
    pub used: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Quant {
    pub label: String,
    pub files: Vec<String>,
    pub size_bytes: f64,
    /// Bytes one decoded token reads: the weights less lookup tables and unrouted experts.
    pub bytes_per_token: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Projector {
    pub file: String,
    pub size_bytes: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Hardware {
    pub source: String,
    pub gpus: Vec<HardwareClass>,
    pub cpu: CpuClass,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareClass {
    pub id: String,
    #[serde(rename = "match")]
    pub matches: String,
    pub bandwidth_g_bps: f64,
    pub gpu_cores: Option<u32>,
    pub vram_gb: Option<f64>,
    /// FP32 TFLOPS at boost clock (single-issue on RDNA 3 and 4), for prefill.
    #[serde(default)]
    pub fp32_tflops: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CpuClass {
    pub id: String,
    /// Assumed when the machine's own is not read (`Cpu::memory_bandwidth_g_bps`).
    pub bandwidth_g_bps: f64,
    /// A nominal rate per physical core that prefill on the CPU is calibrated against.
    #[serde(default)]
    pub gflops_per_core: Option<f64>,
    pub note: String,
}

/// A backend's measured decode and prefill efficiencies, or the backend it
/// borrows them from (`speed.rs` says how they are used).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Calibration {
    /// The share of memory bandwidth decode reaches, beside `token_overhead_ms`.
    pub efficiency: Option<f64>,
    /// The same for mixture-of-experts models, which use bandwidth less well
    /// (routing, many small expert reads).
    pub moe_efficiency: Option<f64>,
    /// What every decoded token costs on top of its reads (kernel launches, sampling).
    #[serde(default)]
    pub token_overhead_ms: Option<f64>,
    /// Prefill operations a second over the device's FP32 TFLOPS.
    #[serde(default)]
    pub prefill_efficiency: Option<f64>,
    #[serde(default)]
    pub moe_prefill_efficiency: Option<f64>,
    pub borrowed_from: Option<String>,
    /// Where prefill comes from when decode is the backend's own but prefill is not.
    #[serde(default)]
    pub prefill_borrowed_from: Option<String>,
    /// The GPU vendors (hardware rows' prefixes) the figures were measured on;
    /// on another vendor's GPU they count as borrowed. Absent: any.
    #[serde(default)]
    pub measured_on: Option<Vec<String>>,
    /// Where `prefill_efficiency` comes from when it is not our own measurement
    /// (public results): such a figure counts as borrowed, and is named so.
    #[serde(default)]
    pub prefill_source: Option<String>,
    /// Prefill measured on part of the hardware a backend runs on, for the rows
    /// it applies to (Metal on M5 chips, whose GPU has matrix units the older ones lack).
    #[serde(default)]
    pub prefill_classes: Vec<PrefillClass>,
}

/// A prefill efficiency for the hardware rows whose id starts with `prefix`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrefillClass {
    pub prefix: String,
    pub efficiency: f64,
    #[serde(default)]
    pub moe_efficiency: Option<f64>,
}

/// A decode speed measured on real hardware with the feed's own file.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Measured {
    pub hardware: String,
    pub model: String,
    pub quant: String,
    pub tokens_per_second: f64,
    /// Prefill measured in the same run, when it was.
    #[serde(default)]
    pub prefill_tokens_per_second: Option<f64>,
    /// The engine backend it ran on, when the class runs more than one.
    #[serde(default)]
    pub backend: Option<String>,
}

/// How long one picture (or clip) took on real hardware with the feed's own
/// file, and what was asked for: time grows with the size and the steps.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageMeasured {
    pub hardware: String,
    pub model: String,
    pub quant: String,
    pub seconds: f64,
    pub width: u32,
    pub height: u32,
    pub steps: u32,
}

/* ---------------------------------------------------------------- answer */

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recommendations {
    pub feed_version: String,
    pub hardware: HardwareMatch,
    pub budget: Budget,
    pub tasks: Vec<TaskPick>,
    pub image_tasks: Vec<ImageTaskPick>,
}

/// One picture model at one quant, with everything it downloads.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageChoice {
    pub model_id: String,
    pub name: String,
    pub owner: String,
    pub repo: String,
    pub license: String,
    pub capabilities: Vec<String>,
    /// The engine's companion set; `engine:downloadImageCompanions` fetches it after the weights.
    pub companion_set: String,
    pub quant: String,
    /// The label `engine:downloadModel` takes for this quant.
    pub download_label: String,
    pub files: Vec<String>,
    pub weights_bytes: f64,
    /// Text encoders and VAE, before counting any already on disk.
    pub companion_bytes: f64,
    /// Weights and companions together.
    pub download_bytes: f64,
    /// Every file resident plus the task's compute allowance (an estimate; no speed is claimed).
    pub memory_bytes: f64,
    pub headroom_bytes: f64,
    pub placement: Placement,
    /// Fits only with sd.cpp's `--offload-to-cpu` (the model's `offloadToCpu`
    /// preset): set it when installing, or the load runs out of VRAM.
    pub offload_to_cpu: bool,
    pub fit: Fit,
    /// How long a picture (or clip) takes, when something measured it. Never estimated.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub time: Option<ImageTime>,
}

/// Seconds for one picture or clip. `measuredHere` is the median of this
/// machine's own, at the sizes and steps they were made at; `measured` is one
/// run on this class of hardware, at the size and steps given.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageTime {
    pub seconds: f64,
    pub basis: SpeedBasis,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub samples: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub steps: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageTaskPick {
    pub task: String,
    pub label: String,
    pub capability: String,
    /// The first candidate that fits, best first; `None` when none does.
    pub pick: Option<ImageChoice>,
    /// Each candidate at the quant it would be offered at, best first.
    pub options: Vec<ImageChoice>,
}

/// Which row of the hardware table this machine is, and what it runs on.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareMatch {
    /// The device the budget is measured against (`None` on a CPU-only machine).
    pub device: Option<String>,
    /// The table row, `None` for a GPU the table does not list.
    pub class_id: Option<String>,
    pub bandwidth_g_bps: Option<f64>,
    /// The bandwidth is this machine's own RAM, read rather than assumed (CPU only).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub bandwidth_probed: bool,
    /// FP32 TFLOPS, for prefill; `None` where the table has none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tflops: Option<f64>,
    pub backend: String,
    /// The memory the device has: the GPU's (unified memory on Apple Silicon), or RAM without one.
    pub memory_bytes: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Placement {
    Gpu,
    Unified,
    Cpu,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Budget {
    pub bytes: f64,
    pub placement: Placement,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Fit {
    Fits,
    Tight,
    TooBig,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SpeedBasis {
    /// The median of this machine's own recent replies with this file.
    MeasuredHere,
    /// Measured on this class of hardware with this file.
    Measured,
    /// From bandwidth, with this backend's measured efficiency.
    Estimated,
    /// From bandwidth, with an efficiency measured on another backend.
    EstimatedBorrowed,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    pub model_id: String,
    pub name: String,
    pub owner: String,
    pub repo: String,
    pub quant: String,
    /// The label `engine:downloadModel` takes for this quant: the catalog's,
    /// which drops prefixes such as `UD-` (`...-UD-Q4_K_M.gguf` is `Q4_K_M`).
    pub download_label: String,
    /// Every file to download: the weights (all shards) and the projector when the task needs it.
    pub files: Vec<String>,
    pub download_bytes: f64,
    /// Weights + KV cache at the task's context + compute buffers.
    pub memory_bytes: f64,
    /// Budget left after loading it (negative when it does not fit).
    pub headroom_bytes: f64,
    pub context_tokens: f64,
    /// The model's own longest context, when the feed records one.
    pub max_context_tokens: Option<f64>,
    /// The longest context (up to the model's own) that still fits the
    /// budget beside these weights: what the rest of the memory buys.
    pub fit_context_tokens: f64,
    pub placement: Placement,
    pub fit: Fit,
    pub speed: Option<Speed>,
    /// Slower than the task's minimum.
    pub too_slow: bool,
    /// Every quant of this model on this machine, best first, so the UI can
    /// show what each one needs. Empty inside `quants` itself.
    pub quants: Vec<QuantFit>,
}

/// One quant of a recommended model: what it needs here and how it fits.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuantFit {
    pub quant: String,
    pub download_label: String,
    /// Every file to download for this quant, as `Choice::files`.
    pub files: Vec<String>,
    pub download_bytes: f64,
    /// Weights + KV cache at the task's context + compute buffers.
    pub memory_bytes: f64,
    pub fit_context_tokens: f64,
    pub fit: Fit,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskPick {
    pub task: String,
    pub label: String,
    pub min_tokens_per_second: Option<f64>,
    pub pick: Option<Choice>,
    /// Nothing that fits is fast enough; the pick is the fastest that fits.
    pub below_target_speed: bool,
    /// Each candidate at the best quant that fits (or its smallest, when none does), best first.
    pub options: Vec<Choice>,
}

/* --------------------------------------------------------------- matching */

fn mobile(name: &str) -> bool {
    let n = name.to_lowercase();
    n.contains("laptop") || n.contains("mobile") || n.contains("max-q")
}

/// The table row a device is. A laptop part never matches a desktop row: same
/// name, narrower bus.
pub fn match_class<'a>(feed: &'a Feed, name: &str, vram_bytes: f64, cores: Option<u32>) -> Option<&'a HardwareClass> {
    if mobile(name) {
        return None;
    }
    let lower = name.to_lowercase();
    feed.hardware.gpus.iter().find(|c| {
        lower.contains(&c.matches.to_lowercase())
            && c.gpu_cores.is_none_or(|want| cores == Some(want))
            && c.vram_gb.is_none_or(|gb| (vram_bytes / GIB - gb).abs() < 1.0)
    })
}

/// The backend a recommendation runs on: the engine's when one is installed,
/// else the best this machine can run.
fn backend_of(profile: &HardwareProfile) -> String {
    if let Some(e) = &profile.engine {
        return e.backend.clone();
    }
    for b in ["cuda", "metal", "vulkan"] {
        if profile.backends.iter().any(|x| x == b) {
            return b.into();
        }
    }
    "cpu".into()
}

/* ----------------------------------------------------------------- memory */

/// KV cache bytes at `context` tokens, as the engine loads a model (one slot:
/// `llama-server`'s four unified sequences), the same figure as the engine
/// planner's `kv_cache_bytes`.
pub fn kv_bytes(kv: &Kv, context: f64) -> f64 {
    let swa_tokens =
        if kv.sliding_window > 0.0 { context.min(AUTO_SEQUENCES * kv.sliding_window + UBATCH_TOKENS) } else { context };
    kv.full_bytes_per_token * context + kv.swa_bytes_per_token * swa_tokens
}

/// The planner's compute-buffer allowance.
pub fn overhead_bytes(g: &Geometry, context: f64) -> f64 {
    let per_token = g.layers.unwrap_or(32.0) * g.head_dim.unwrap_or(128.0) * 4.0;
    OVERHEAD_FLOOR_BYTES + per_token * context.min(GRAPH_CONTEXT_CAP)
}

/// Granularity of a context that fits: whole thousands of tokens, as people read them.
const CONTEXT_STEP: f64 = 1024.0;

/// The longest context, at most `cap` tokens, whose weights + KV cache +
/// compute buffers stay within `budget`. Memory only grows with context, so a
/// binary search over whole steps finds it.
pub fn fit_context(weights: f64, model: &Model, budget: f64, cap: f64) -> f64 {
    let need = |ctx: f64| weights + kv_bytes(&model.kv, ctx) + overhead_bytes(&model.geometry, ctx);
    let steps = (cap / CONTEXT_STEP).floor();
    if steps < 1.0 || need(CONTEXT_STEP) > budget {
        return 0.0;
    }
    if need(cap) <= budget {
        return cap;
    }
    let (mut lo, mut hi) = (1.0, steps);
    while hi - lo > 1.0 {
        let mid = ((lo + hi) / 2.0).floor();
        if need(mid * CONTEXT_STEP) <= budget { lo = mid } else { hi = mid }
    }
    lo * CONTEXT_STEP
}

/// With no recorded maximum, a context that fits is counted up to this.
const UNKNOWN_MAX_CONTEXT: f64 = 131072.0;

/* -------------------------------------------------------------- evaluate */

struct Target {
    placement: Placement,
    budget: f64,
    class_id: Option<String>,
    bandwidth_g_bps: Option<f64>,
    bandwidth_probed: bool,
    tflops: Option<f64>,
    /// The backend whose efficiency speeds are estimated with.
    backend: String,
}

impl Target {
    fn device(&self) -> Device {
        Device {
            placement: self.placement,
            class_id: self.class_id.clone(),
            bandwidth_g_bps: self.bandwidth_g_bps,
            bandwidth_probed: self.bandwidth_probed,
            tflops: self.tflops,
            backend: self.backend.clone(),
            offload: None,
        }
    }
}

/// System RAM: its bandwidth read from the machine where the OS says, else the
/// table's assumption; its compute the physical cores at the table's nominal rate.
fn cpu_target(feed: &Feed, profile: &HardwareProfile) -> Target {
    let probed = profile.cpu.memory_bandwidth_g_bps.filter(|b| *b > 0.0);
    let cores = profile.cpu.physical_cores.unwrap_or(profile.cpu.cores / 2).max(1) as f64;
    Target {
        placement: Placement::Cpu,
        budget: (profile.ram_bytes - RAM_RESERVE_BYTES).max(0.0),
        class_id: Some(feed.hardware.cpu.id.clone()),
        bandwidth_g_bps: Some(probed.unwrap_or(feed.hardware.cpu.bandwidth_g_bps)),
        bandwidth_probed: probed.is_some(),
        tflops: feed.hardware.cpu.gflops_per_core.map(|g| g * cores / 1000.0),
        backend: "cpu".into(),
    }
}

/// What the GPU of this machine can give a model: the roomiest single device
/// (two cards are not pooled), or on Apple Silicon the share of the unified
/// pool macOS lets the GPU wire by default (about two thirds up to 36 GB,
/// three quarters above).
fn gpu_target(feed: &Feed, profile: &HardwareProfile, backend: &str) -> Option<(Target, String)> {
    let gpu = profile.gpus.iter().max_by(|a, b| a.vram_bytes.total_cmp(&b.vram_bytes))?;
    let class = match_class(feed, &gpu.name, gpu.vram_bytes, gpu.cores);
    let (placement, budget) = if profile.unified {
        let share = if profile.ram_bytes > 36.0 * GIB { 0.75 } else { 2.0 / 3.0 };
        (Placement::Unified, profile.ram_bytes * share)
    } else {
        (Placement::Gpu, (gpu.vram_bytes - VRAM_RESERVE_BYTES).max(0.0))
    };
    let target = Target {
        placement,
        budget,
        class_id: class.map(|c| c.id.clone()),
        bandwidth_g_bps: class.map(|c| c.bandwidth_g_bps),
        bandwidth_probed: false,
        tflops: class.and_then(|c| c.fp32_tflops),
        backend: backend.into(),
    };
    Some((target, gpu.name.clone()))
}

/// What the feed measured with this file on this class of hardware: decode, and prefill when recorded.
fn measured_on(feed: &Feed, target: &Target, model: &str, quant: &str) -> Option<(f64, Option<f64>)> {
    let class = target.class_id.as_ref()?;
    feed.measured
        .iter()
        .find(|m| {
            &m.hardware == class
                && m.model == model
                && m.quant == quant
                && m.backend.as_ref().is_none_or(|b| *b == target.backend)
        })
        .map(|m| (m.tokens_per_second, m.prefill_tokens_per_second))
}

fn speed_for(feed: &Feed, target: &Target, model: &Model, quant: &Quant, local: &Local) -> Option<Speed> {
    if quant.bytes_per_token <= 0.0 {
        return None;
    }
    let mut build = speed::feed_build(model, quant);
    build.measured = measured_on(feed, target, &model.id, &quant.label);
    speed::estimate(feed, &target.device(), &build, local, TYPICAL_REPLY)
}

fn choice(feed: &Feed, task: &Task, model: &Model, quant: &Quant, target: &Target, local: &Local) -> Choice {
    let context = model.max_context.map_or(task.context_tokens, |m| m.min(task.context_tokens));
    let projector = model.projector.as_ref().filter(|_| task.projector);
    let weights = quant.size_bytes + projector.map_or(0.0, |p| p.size_bytes);
    let memory = weights + kv_bytes(&model.kv, context) + overhead_bytes(&model.geometry, context);
    let fit = if memory <= target.budget * COMFORT_SHARE {
        Fit::Fits
    } else if memory <= target.budget * PICK_SHARE {
        Fit::Tight
    } else {
        Fit::TooBig
    };
    let speed = if task.min_tokens_per_second.is_some() { speed_for(feed, target, model, quant, local) } else { None };
    let too_slow = match (&speed, task.min_tokens_per_second) {
        (Some(s), Some(min)) => s.tokens_per_second < min,
        _ => false,
    };
    let mut files = quant.files.clone();
    files.extend(projector.map(|p| p.file.clone()));
    Choice {
        model_id: model.id.clone(),
        name: model.name.clone(),
        owner: model.owner.clone(),
        repo: model.repo.clone(),
        quant: quant.label.clone(),
        download_label: download_label(&quant.files[0]),
        files,
        download_bytes: weights,
        memory_bytes: memory.round(),
        headroom_bytes: (target.budget - memory).round(),
        context_tokens: context,
        max_context_tokens: model.max_context,
        fit_context_tokens: fit_context(
            weights,
            model,
            target.budget,
            model.max_context.unwrap_or(UNKNOWN_MAX_CONTEXT),
        ),
        placement: target.placement,
        fit,
        speed,
        too_slow,
        quants: Vec::new(),
    }
}

/// The catalog's label for a quant file (`quant_label` in `nekko-engine`'s
/// `catalog.rs`): shard suffix dropped, then the quant name ending the file
/// name, upper-cased; the bare name when there is none.
pub fn download_label(file: &str) -> String {
    let base = file.rsplit('/').next().unwrap_or(file);
    let lower = base.to_lowercase();
    let mut stem = &base[..lower.rfind(".gguf").unwrap_or(base.len())];
    // `-00001-of-00003`
    let b = stem.as_bytes();
    if b.len() > 15 && b[b.len() - 15] == b'-' && stem[stem.len() - 9..].starts_with("-of-") {
        let digits = |s: &str| s.len() == 5 && s.bytes().all(|c| c.is_ascii_digit());
        if digits(&stem[stem.len() - 14..stem.len() - 9]) && digits(&stem[stem.len() - 5..]) {
            stem = &stem[..stem.len() - 15];
        }
    }
    // The last `-`, `_` or `.` segment that names a quant, with what follows it.
    let is_quant = |tail: &str| {
        let t = tail.to_uppercase();
        let numbered = |prefix: &str| {
            t.strip_prefix(prefix).is_some_and(|r| r.starts_with(|c: char| c.is_ascii_digit()))
                && t.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
        };
        numbered("IQ") || numbered("Q") || matches!(t.as_str(), "BF16" | "F16" | "F32") || t.starts_with("MXFP4")
    };
    for (i, c) in stem.char_indices() {
        if matches!(c, '-' | '_' | '.') && is_quant(&stem[i + 1..]) {
            return stem[i + 1..].to_uppercase();
        }
    }
    stem.to_string()
}

fn tokens_per_second(o: &Choice) -> f64 {
    o.speed.as_ref().map_or(0.0, |s| s.tokens_per_second)
}

/// The quant to offer of one model, quants being listed best first: the best
/// that fits comfortably and is fast enough, else the best that fits tightly
/// and is fast enough (a smaller quant with room to spare beats a bigger one
/// at the edge), else the fastest that fits, else the smallest.
fn best_quant(all: &[Choice]) -> Option<&Choice> {
    let fast = |fit: Fit| all.iter().find(|o| o.fit == fit && !o.too_slow);
    fast(Fit::Fits)
        .or_else(|| fast(Fit::Tight))
        .or_else(|| {
            all.iter()
                .filter(|o| o.fit != Fit::TooBig)
                .max_by(|a, b| tokens_per_second(a).total_cmp(&tokens_per_second(b)))
        })
        .or_else(|| all.iter().min_by(|a, b| a.memory_bytes.total_cmp(&b.memory_bytes)))
}

/// Each candidate at the quant to offer, in the task's order.
fn options(feed: &Feed, task: &Task, target: &Target, local: &Local) -> Vec<Choice> {
    task.candidates
        .iter()
        .filter_map(|id| feed.models.iter().find(|m| &m.id == id))
        .filter(|m| !task.projector || m.projector.is_some())
        .filter_map(|m| {
            let all: Vec<Choice> = m.quants.iter().map(|q| choice(feed, task, m, q, target, local)).collect();
            best_quant(&all).cloned().map(|mut best| {
                best.quants = all
                    .iter()
                    .map(|o| QuantFit {
                        quant: o.quant.clone(),
                        download_label: o.download_label.clone(),
                        files: o.files.clone(),
                        download_bytes: o.download_bytes,
                        memory_bytes: o.memory_bytes,
                        fit_context_tokens: o.fit_context_tokens,
                        fit: o.fit,
                    })
                    .collect();
                best
            })
        })
        .collect()
}

fn choose(options: &[Choice]) -> (Option<Choice>, bool) {
    let fitting = || options.iter().filter(|o| o.fit != Fit::TooBig);
    if let Some(o) = fitting().find(|o| !o.too_slow) {
        return (Some(o.clone()), false);
    }
    let fastest = fitting().max_by(|a, b| tokens_per_second(a).total_cmp(&tokens_per_second(b)));
    (fastest.cloned(), fastest.is_some())
}

/* ------------------------------------------------------------- pictures */

fn fit_for(memory: f64, budget: f64) -> Fit {
    if memory <= budget * COMFORT_SHARE {
        Fit::Fits
    } else if memory <= budget * PICK_SHARE {
        Fit::Tight
    } else {
        Fit::TooBig
    }
}

/// One quant on one target. Every file resident is the fast way; on a
/// discrete GPU that cannot hold them all, sd.cpp's `--offload-to-cpu` keeps
/// the weights in RAM and brings each stage's into VRAM when it runs, so the
/// GPU needs the largest file plus the working buffers, and RAM needs them all.
fn image_choice(
    feed: &Feed,
    task: &ImageTask,
    model: &ImageModel,
    quant: &ImageQuant,
    target: &Target,
    ram_budget: f64,
    local: &Local,
) -> ImageChoice {
    let companions: f64 = model.companions.iter().map(|c| c.size_bytes).sum();
    let files = quant.size_bytes + companions;
    let resident = files + task.compute_allowance_bytes;
    let largest = model.companions.iter().map(|c| c.size_bytes).fold(quant.size_bytes, f64::max);
    let staged = largest + task.compute_allowance_bytes;
    let offload = target.placement == Placement::Gpu
        && fit_for(resident, target.budget) == Fit::TooBig
        && fit_for(staged, target.budget) != Fit::TooBig
        && files <= ram_budget * PICK_SHARE;
    let memory = if offload { staged } else { resident };
    ImageChoice {
        model_id: model.id.clone(),
        name: model.name.clone(),
        owner: model.owner.clone(),
        repo: model.repo.clone(),
        license: model.license.clone(),
        capabilities: model.capabilities.clone(),
        companion_set: model.companion_set.clone(),
        quant: quant.label.clone(),
        download_label: download_label(&quant.files[0]),
        files: quant.files.clone(),
        weights_bytes: quant.size_bytes,
        companion_bytes: companions,
        download_bytes: quant.size_bytes + companions,
        memory_bytes: memory.round(),
        headroom_bytes: (target.budget - memory).round(),
        placement: target.placement,
        offload_to_cpu: offload,
        fit: fit_for(memory, target.budget),
        time: image_time(feed, target, model, quant, local),
    }
}

/// This machine's own pictures with the file first, then a run on its class of hardware.
fn image_time(
    feed: &Feed,
    target: &Target,
    model: &ImageModel,
    quant: &ImageQuant,
    local: &Local,
) -> Option<ImageTime> {
    if let Some(here) = quant.files.first().and_then(|f| local.speeds.picture_seconds(f, &local.machine)) {
        return Some(ImageTime {
            seconds: here.seconds,
            basis: SpeedBasis::MeasuredHere,
            samples: Some(here.samples),
            width: None,
            height: None,
            steps: None,
        });
    }
    let class = target.class_id.as_ref()?;
    let m =
        feed.image_measured.iter().find(|m| &m.hardware == class && m.model == model.id && m.quant == quant.label)?;
    Some(ImageTime {
        seconds: m.seconds,
        basis: SpeedBasis::Measured,
        samples: None,
        width: Some(m.width),
        height: Some(m.height),
        steps: Some(m.steps),
    })
}

/// Each candidate at the quant to offer, quants being best first: one that
/// fits with every file resident (comfortably, then tightly) before one that
/// needs offloading, else the smallest.
fn image_options(feed: &Feed, task: &ImageTask, target: &Target, ram_budget: f64, local: &Local) -> Vec<ImageChoice> {
    task.candidates
        .iter()
        .filter_map(|id| feed.image_models.iter().find(|m| &m.id == id))
        .filter(|m| m.capabilities.contains(&task.capability))
        .filter_map(|m| {
            let all: Vec<ImageChoice> =
                m.quants.iter().map(|q| image_choice(feed, task, m, q, target, ram_budget, local)).collect();
            let at = |fit: Fit, offload: bool| all.iter().find(|o| o.fit == fit && o.offload_to_cpu == offload);
            at(Fit::Fits, false)
                .or_else(|| at(Fit::Tight, false))
                .or_else(|| at(Fit::Fits, true))
                .or_else(|| at(Fit::Tight, true))
                .or_else(|| all.iter().min_by(|a, b| a.memory_bytes.total_cmp(&b.memory_bytes)))
                .cloned()
        })
        .collect()
}

/// The first candidate that fits, best first. From system RAM every step runs
/// on the CPU, where time grows with the weights, so there the smallest that fits.
fn image_pick(options: &[ImageChoice]) -> Option<ImageChoice> {
    let mut fitting = options.iter().filter(|o| o.fit != Fit::TooBig);
    match options.first().map(|o| o.placement) {
        Some(Placement::Cpu) => fitting.min_by(|a, b| a.weights_bytes.total_cmp(&b.weights_bytes)).cloned(),
        _ => fitting.next().cloned(),
    }
}

/// `machine:recommendations`: a pick per task for this profile.
///
/// A quant this machine has run takes its own measured speed (`local`), in
/// what is shown and in whether it is fast enough for the task.
pub fn recommend(profile: &HardwareProfile, feed: &Feed, local: &LocalSpeeds) -> Recommendations {
    let local = Local { speeds: local, machine: machine_key(profile) };
    let backend = backend_of(profile);
    let gpu = if backend == "cpu" { None } else { gpu_target(feed, profile, &backend) };
    let cpu = cpu_target(feed, profile);
    let main = gpu.as_ref().map_or(&cpu, |(t, _)| t);

    let tasks = feed
        .tasks
        .iter()
        .map(|task| {
            let mut opts = options(feed, task, main, &local);
            let (mut pick, mut slow) = choose(&opts);
            // A discrete GPU too small for every candidate: what runs on the CPU instead.
            if pick.is_none() && main.placement == Placement::Gpu {
                opts = options(feed, task, &cpu, &local);
                (pick, slow) = choose(&opts);
            }
            TaskPick {
                task: task.id.clone(),
                label: task.label.clone(),
                min_tokens_per_second: task.min_tokens_per_second,
                pick,
                below_target_speed: slow,
                options: opts,
            }
        })
        .collect();

    let image_tasks = feed
        .image_tasks
        .iter()
        .map(|task| {
            let mut options = image_options(feed, task, main, cpu.budget, &local);
            let mut pick = image_pick(&options).filter(|p| !(task.gpu_only && p.placement == Placement::Cpu));
            // A discrete GPU too small for every candidate, even offloading: what runs from system RAM instead.
            if pick.is_none() && main.placement == Placement::Gpu && !task.gpu_only {
                options = image_options(feed, task, &cpu, cpu.budget, &local);
                pick = image_pick(&options);
            }
            ImageTaskPick {
                task: task.id.clone(),
                label: task.label.clone(),
                capability: task.capability.clone(),
                pick,
                options,
            }
        })
        .collect();

    Recommendations {
        feed_version: feed.version.clone(),
        hardware: hardware_match(profile, main, gpu.as_ref().map(|(_, name)| name.clone())),
        budget: Budget { bytes: main.budget.round(), placement: main.placement },
        tasks,
        image_tasks,
    }
}

fn hardware_match(profile: &HardwareProfile, main: &Target, device: Option<String>) -> HardwareMatch {
    HardwareMatch {
        device,
        class_id: main.class_id.clone(),
        bandwidth_g_bps: main.bandwidth_g_bps,
        bandwidth_probed: main.bandwidth_probed,
        tflops: main.tflops,
        backend: main.backend.clone(),
        memory_bytes: match main.placement {
            Placement::Gpu => profile.gpus.iter().map(|g| g.vram_bytes).fold(0.0, f64::max),
            Placement::Unified | Placement::Cpu => profile.ram_bytes,
        },
    }
}

/// `bench:results`' `speedScale`: for each GPU a benchmark ran on (its name
/// and memory in GB), this machine's memory bandwidth over that GPU's, so a
/// figure measured there can be scaled to here. Decode, which these runs are
/// mostly made of, moves with bandwidth. Left out: a GPU of this machine's own
/// class (its figure is exact), and either card missing from the table.
pub fn speed_scales(
    profile: &HardwareProfile,
    feed: &Feed,
    measured: &[(String, Option<f64>)],
) -> BTreeMap<String, f64> {
    let Some(gpu) = profile.gpus.iter().max_by(|a, b| a.vram_bytes.total_cmp(&b.vram_bytes)) else {
        return BTreeMap::new();
    };
    let Some(here) = match_class(feed, &gpu.name, gpu.vram_bytes, gpu.cores) else { return BTreeMap::new() };
    measured
        .iter()
        .filter_map(|(name, vram_gb)| {
            let there = match_class(feed, name, vram_gb.map_or(0.0, |g| g * GIB), None)?;
            (there.id != here.id)
                .then(|| (name.clone(), (here.bandwidth_g_bps / there.bandwidth_g_bps * 1000.0).round() / 1000.0))
        })
        .collect()
}

/// `machine:speedEstimates`' answer.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildEstimates {
    pub hardware: HardwareMatch,
    pub reply: Reply,
    /// By the builds' `file`; a build with nothing to estimate from is absent.
    pub estimates: BTreeMap<String, Speed>,
}

/// What a discrete GPU's budget keeps beside the weights for a typical reply's
/// KV cache and the compute buffers: a tenth of it and 1 GiB. Not the download
/// chips' rule, which keeps room for long conversations: a speed is for a
/// typical reply, and llama.cpp offloads only the layers that do not fit.
fn gpu_weights_room(budget: f64) -> f64 {
    (budget * 0.9 - GIB).max(0.0)
}

/// `bench:results`' `gpuRoomBytes`: what a model's weights may take on this
/// machine's GPU beside a typical reply's context. `None` without a GPU.
pub fn gpu_room(profile: &HardwareProfile, feed: &Feed) -> Option<f64> {
    let backend = backend_of(profile);
    if backend == "cpu" {
        return None;
    }
    gpu_target(feed, profile, &backend).map(|(t, _)| gpu_weights_room(t.budget).round())
}

/// `machine:speedEstimates`: how fast each build on a model's page runs here.
///
/// A build runs on the GPU when it fits there beside a typical reply's
/// context ([`gpu_weights_room`]); a bigger one is split as llama.cpp loads
/// it, the layers that do not fit left in system RAM and read from there.
pub fn estimate_builds(
    profile: &HardwareProfile,
    feed: &Feed,
    local: &LocalSpeeds,
    query: &BuildsQuery,
) -> BuildEstimates {
    let local = Local { speeds: local, machine: machine_key(profile) };
    let backend = backend_of(profile);
    let gpu = if backend == "cpu" { None } else { gpu_target(feed, profile, &backend) };
    let cpu = cpu_target(feed, profile);
    let main = gpu.as_ref().map_or(&cpu, |(t, _)| t);
    let estimates = query
        .builds
        .iter()
        .filter_map(|b| {
            let mut build = speed::build_of(feed, &query.repo, &query.name, &b.file, &b.quant, b.size_bytes)?;
            let mut device = main.device();
            let room = gpu_weights_room(main.budget);
            if main.placement == Placement::Gpu && b.size_bytes > room {
                device.offload = Some(((1.0 - room / b.size_bytes).clamp(0.0, 1.0), Box::new(cpu.device())));
            }
            let target = main;
            if build.source == speed::BuildSource::Feed
                && let Some((m, q)) = feed
                    .models
                    .iter()
                    .filter(|m| m.repo.eq_ignore_ascii_case(&query.repo))
                    .find_map(|m| m.quants.iter().find(|q| q.files.first() == build.file.as_ref()).map(|q| (m, q)))
            {
                build.measured = measured_on(feed, target, &m.id, &q.label);
            }
            speed::estimate(feed, &device, &build, &local, TYPICAL_REPLY).map(|s| (b.file.clone(), s))
        })
        .collect();
    BuildEstimates {
        hardware: hardware_match(profile, main, gpu.as_ref().map(|(_, name)| name.clone())),
        reply: TYPICAL_REPLY,
        estimates,
    }
}
