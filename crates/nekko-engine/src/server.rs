//! The model server's policy: what to load and how, when to make room,
//! when an idle model goes, what the router is told about models it does not
//! have running, and the status the Models page reads. The processes and
//! the listening port are the daemon's ([`Daemon`]: `nekko-infer`'s
//! supervisor and router). A port of `createEngineServer` in
//! `packages/host/src/engine/server.ts` as it runs under the engine daemon,
//! held to it by `tests/golden/server.json`.

use crate::capacity::{self, FitRequest, Hardware, LaunchShape, PlanOptions, compute_fit};
use crate::launch::{
    Companions, bloomery_args, build_args, diffusion_args, effective_kv_for, explain_load_error, explicit_whole_on_gpu,
    flyx_args, is_missing_dll_exit, lora_args, missing_dll_message, mlx_args, mlx_dflash2_args, output_ceiling,
    resolve_companions, unsupported_load_reason,
};
use crate::library::{
    default_context_tokens, dependent_weights, gguf_is_dependent_now, model_facts_for, validate_lora_pair,
    validate_mlx_dflash2_pair,
};
use crate::load_check::{EngineInUse, Level, load_check};
use crate::{BoxFuture, num};
use nekko_tools::path::native as path;
use serde_json::{Map, Value, json};
use std::collections::HashSet;
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

/// GGUF architectures that flyx supports natively. Any GGUF outside this list
/// falls back to llama.cpp even when flyx is the preferred GGUF runtime.
/// Source: flyx docs/models.md at v0.2.3.
const FLYX_GGUF_ARCHES: &[&str] = &["qwen35", "qwen3", "qwen4exp", "inkling2_loop"];

/// Shared by setup and the loader so the picker doesn't offer a fallback as a native load.
pub fn flyx_reads_gguf(model: &Value) -> bool {
    model.get("architecture").and_then(Value::as_str).is_some_and(|a| FLYX_GGUF_ARCHES.contains(&a))
}

/// A cold start of a large model off a slow disk is genuinely slow.
const LOAD_BUDGET_SECS: u64 = 600;
const AIRLLM_LOAD_BUDGET_SECS: u64 = 4 * 3600;
const SWEEP_INTERVAL: Duration = Duration::from_secs(30);
const SYNC_INTERVAL: Duration = Duration::from_secs(3);
/// How long the GPU reading gets to catch up before a load is measured.
const MEASURE_SETTLE: Duration = Duration::from_millis(1500);
const LOG_LINES: usize = 200;
const LOAD_PROGRESS: Duration = Duration::from_millis(800);
/// Where the daemon fills in the port it picks (`DAEMON_PORT`).
pub const DAEMON_PORT: &str = "{port}";

/// The processes and the port (`EngineDaemon`).
pub trait Daemon: Send + Sync {
    /// Listen with this configuration: `{ ok, message }`.
    fn serve(&self, config: Value) -> BoxFuture<Value>;
    fn stop_serving(&self) -> BoxFuture<()>;
    /// Whether the router is listening.
    fn serving(&self) -> BoxFuture<bool>;
    /// `{ status: 'ready', port, pid }` or `{ status: 'failed', message, log }`.
    fn spawn(&self, spec: Value) -> BoxFuture<Value>;
    fn kill(&self, model_id: String) -> BoxFuture<bool>;
    /// The running children: `{ modelId, kind, port, pid, startedAt, lastUsedAt, activeRequests }`.
    fn list(&self) -> BoxFuture<Vec<Value>>;
}

/// An installed server binary: its path, and which engine it is (managed or the
/// user's own, and its version) for the load gate.
#[derive(Clone, Debug)]
pub struct Engine {
    pub bin: String,
    pub in_use: EngineInUse,
}

/// What the policy reads from the rest of the engine (`EngineServerDeps`).
pub trait Env: Send + Sync {
    /// The engine settings, over their defaults.
    fn settings(&self) -> Value;
    fn prompt_caching(&self) -> bool;
    /// The `llama`, `diffusion` or `mlx` server binary and where it came from, when installed.
    fn engine(&self, runtime: &'static str) -> BoxFuture<Option<Engine>>;
    /// Just the binary.
    fn bin(&self, runtime: &'static str) -> BoxFuture<Option<String>> {
        let engine = self.engine(runtime);
        Box::pin(async move { engine.await.map(|e| e.bin) })
    }
    /// Whether the installed engine can put layers on a GPU; `None` is "assume it can".
    fn gpu_capable(&self) -> BoxFuture<Option<bool>>;
    fn find_model(&self, id: String) -> BoxFuture<Option<Value>>;
    fn list_models(&self) -> BoxFuture<Vec<Value>>;
    /// A fresh GPU reading (`GpuStats`), or `None` without a probe.
    fn gpu(&self) -> BoxFuture<Option<Value>>;
    /// System memory left to allocate (bytes), for overload protection; `None`
    /// where it cannot be read.
    fn ram_headroom(&self) -> BoxFuture<Option<f64>> {
        Box::pin(async { None })
    }
    /// Whether that headroom is Windows' commit limit (RAM plus page file)
    /// rather than physical memory running out.
    fn commit_bound(&self) -> BoxFuture<bool> {
        Box::pin(async { false })
    }
    /// The flags a `llama-server` binary accepts.
    fn flags(&self, bin: String) -> BoxFuture<Arc<HashSet<String>>>;
    fn work_dir(&self) -> Option<String>;
    /// AirLLM's server script and the folder every model's split layers live in.
    fn airllm_paths(&self) -> Option<(String, String)> {
        None
    }
    /// Basalt's server binary, app directory (cwd when it runs), and cudart
    /// directory (prepended to PATH for the CUDA 13 runtime).
    fn basalt_paths(&self) -> Option<(String, String, String)> {
        None
    }
    /// The user-preferred GGUF runtime when it overrides llama.cpp: `Some("flyx")` or
    /// `Some("bloomery")` when the engine in use is that one and it is installed;
    /// `None` otherwise (use llama.cpp).
    fn preferred_gguf_runtime(&self) -> BoxFuture<Option<String>> {
        Box::pin(async { None })
    }
    /// The folder Bloomery keeps its caches in (`BLOOMERY_CACHE`), inside its own install.
    fn bloomery_cache_dir(&self) -> Option<String> {
        None
    }
    /// Free bytes on the disk that holds `dir`.
    fn disk_free(&self, dir: &str) -> Option<f64> {
        let _ = dir;
        None
    }
    fn companions_dir(&self, model_id: &str) -> Option<String>;
    fn image_companions_dir(&self) -> Option<String>;
    /// Copy the Visual C++ runtime beside a binary when Windows lacks it.
    fn vc_runtime(&self, bin_dir: &str) -> Vec<String>;
    fn now(&self) -> f64;
    /// The clock a log line starts with (`HH:MM:SS`, UTC).
    fn clock(&self) -> String;
    /// The engine started serving at this address (the daemon keeps a provider entry pointing at it).
    fn on_serving(&self, base_url: String) -> BoxFuture<()>;
    /// What one process holds in graphics memory, `(dedicated, shared)` bytes,
    /// summed over the adapters: Windows' GPU Process Memory counters. Shared
    /// is system memory the driver maps for the GPU. `None` where nothing reads it.
    fn gpu_process_memory(&self, _pid: u32) -> BoxFuture<Option<(f64, f64)>> {
        Box::pin(async { None })
    }
}

/// The share of a llama.cpp model's layers on the GPU under these params.
fn gpu_share(model: &Value, params: &Value, gpu_capable: bool) -> f64 {
    let layers = model.get("layers").and_then(Value::as_f64).filter(|l| *l != 0.0 && !l.is_nan());
    match (params.get("gpuLayers"), layers) {
        (Some(g), Some(l)) => (nekko_js::to_number(Some(g)) / l).clamp(0.0, 1.0),
        _ if gpu_capable => 1.0,
        _ => 0.0,
    }
}

/// What a load will take from free GPU memory: the planner's weights, KV
/// cache and overhead for its context (`capacity::compute_fit`), times its
/// share on the GPU. `None` when the model's facts do not say.
fn needed_bytes(model: &Value, params: &Value, share: f64) -> Option<f64> {
    let field = |k: &str| params.get(k).filter(|v| !v.is_null());
    let req = FitRequest {
        context_tokens: field("contextTokens").map_or_else(
            || default_context_tokens(model.get("maxContext").and_then(Value::as_f64)),
            |v| nekko_js::to_number(Some(v)),
        ),
        parallel_slots: field("parallelSlots").map_or(1.0, |v| nekko_js::to_number(Some(v))),
        kv_cache_dtype: crate::launch::effective_kv(params),
        gpu_layer_fraction: 1.0,
    };
    let hw = Hardware { devices: Vec::new(), unified: false, ram_total: f64::NAN, ram_free: f64::NAN };
    let plan =
        compute_fit(&model_facts_for(model), &req, &hw, &PlanOptions { overhead_floor: None, siblings: Vec::new() });
    let need = plan.required * share;
    (need.is_finite() && need > 0.0).then_some(need)
}

/// Room for sd.cpp's working buffers on top of the files: the same assumed
/// allowances the picture and clip recommendations use
/// (`computeAllowanceBytes` in `nekko-machine/feed/source.json`), until peak
/// memory is measured per family.
const IMAGE_WORKING_BYTES: f64 = 2.0 * 1024.0 * 1024.0 * 1024.0;
const VIDEO_WORKING_BYTES: f64 = 4.0 * 1024.0 * 1024.0 * 1024.0;

/// What an image or video model will take from free GPU memory: the model
/// file and its companion files (text encoder, VAE) plus the working
/// allowance; with "Offload weights to CPU" only the largest file and the
/// allowance stay on the GPU at once. `None` when the model's size is unknown.
fn image_needed_bytes(model: &Value, params: &Value) -> Option<f64> {
    let size = model.get("sizeBytes").and_then(Value::as_f64).filter(|s| *s > 0.0)?;
    let set = crate::acquire::image_companion_set_for(model);
    let files: Vec<f64> = std::iter::once(size)
        .chain(
            set.as_ref()
                .and_then(|s| s.get("files"))
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|f| f.get("bytes").and_then(Value::as_f64)),
        )
        .collect();
    let video = set
        .as_ref()
        .and_then(|s| s.get("capabilities"))
        .and_then(Value::as_array)
        .is_some_and(|c| c.iter().any(|x| x == "video"));
    let working = if video { VIDEO_WORKING_BYTES } else { IMAGE_WORKING_BYTES };
    let offload = params.get("diffusion").is_some_and(|d| nekko_js::truthy(d.get("offloadToCpu")));
    let resident = if offload { files.iter().copied().fold(0.0, f64::max) } else { files.iter().sum() };
    Some(resident + working)
}

/// "6.3 GiB", for the log.
fn gib(bytes: f64) -> String {
    format!("{:.1} GiB", bytes / 1024.0 / 1024.0 / 1024.0)
}

/// Kept resident: its own idle TTL is 0 ("Keep resident" in Model Server).
/// The global `idleTtlSeconds` of 0 does not pin anything; it only stops the sweep.
fn kept_resident(c: &Child) -> bool {
    c.params.get("ttlSeconds").is_some_and(|t| !t.is_null() && nekko_js::to_number(Some(t)) == 0.0)
}

#[derive(Clone, Debug)]
struct Child {
    params: Value,
    /// The engine it runs on (`llama`, `flyx`, `mlx`…) and the drafter it was
    /// started with ([`drafter_of`]), for the speeds measured with it. Unknown
    /// for a model the daemon found still loaded.
    runtime: Option<&'static str>,
    drafter: Option<&'static str>,
    prompt_caching: Option<bool>,
    started_at: f64,
    last_used_at: f64,
    vram_bytes: Option<f64>,
    size_bytes: f64,
    context_tokens: Option<Value>,
    total_layers: Option<Value>,
    gpu_layers: Option<Value>,
    loaded_on: Option<&'static str>,
    active_requests: f64,
    /// What the load changed or found that the person should know: a context
    /// capped to fit the GPU, or a load the driver spilled into system memory.
    warning: Option<String>,
}

#[derive(Clone, Debug)]
struct Loading {
    phase: &'static str,
    started_at: f64,
    progress: Option<f64>,
    /// Graphics memory while this load fills it, when a GPU probe answers.
    vram: Option<VramFill>,
}

/// The graphics memory a load is filling, in bytes: the card's total, what
/// was free when the load began, what is free now, and what the load is
/// expected to take. Enough for the Models page to draw it filling and to say
/// when it will not fit.
#[derive(Clone, Copy, Debug)]
struct VramFill {
    total: f64,
    before: f64,
    free: f64,
    need: f64,
}

/// Overload protection's default floor: a load stops before less than this
/// is left free, so the machine stays usable (`overloadReserveMB`).
const OVERLOAD_RESERVE_MB: f64 = 500.0;
// Machine safety is independent of the optional graphics reserve. An isolated
// test daemon can share Windows commit with another daemon's resident models.
const SYSTEM_FLOOR: f64 = 1024.0 * 1024.0 * 1024.0;

fn critical(left: Option<f64>) -> bool {
    left.is_some_and(|n| n < SYSTEM_FLOOR)
}
/// What a load must have taken before a shortage is put down to it: memory
/// that was already short when it began is someone else's doing.
const OVERLOAD_BLAME_BYTES: f64 = 128.0 * 1024.0 * 1024.0;

/// Whether a load has pushed free memory under the reserve: less than
/// `reserve` free now, and at least `OVERLOAD_BLAME_BYTES` less than when
/// the load began. Unknown readings never stop a load.
pub fn overloaded(reserve: f64, before: Option<f64>, now: Option<f64>) -> bool {
    match (before, now) {
        (Some(before), Some(now)) => now < reserve && before - now >= OVERLOAD_BLAME_BYTES,
        _ => false,
    }
}

/// Whether overload protection watches the card's memory while `runtime`
/// loads. Bloomery fills the card on purpose: it measures the free memory
/// itself, places experts to fit it with its own reserve, and refuses (exit
/// 80 or 81) when the card cannot take them. System memory is still watched.
pub fn guards_graphics_memory(runtime: &str) -> bool {
    runtime != "bloomery"
}

/// Which memory ran short, for the sentence that says so.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Overload {
    Graphics,
    System,
    /// Windows' commit limit (RAM plus page file) ran short, with RAM to spare.
    Commit,
}

/// The sentence a load stopped by overload protection ends with.
pub fn overload_message(name: &str, what: Overload, reserve: f64) -> String {
    let memory = match what {
        Overload::Graphics => "graphics memory",
        Overload::System => "system memory",
        // Fewer GPU layers would not help: on Windows graphics memory counts against commit too.
        Overload::Commit => {
            return format!(
                "Stopped loading {name}: Windows was about to run out of memory it can promise (RAM plus page file), with {} left. Graphics memory counts against it on Windows, so a model on the GPU uses it too. Close some apps or make the page file larger (Settings > System > About > Advanced system settings > Performance > Virtual memory), or turn off overload protection in the model server settings.",
                mb(reserve)
            );
        }
    };
    format!(
        "Stopped loading {name} to keep {} of {memory} free. Try a shorter context or fewer GPU layers, or turn off overload protection in the model server settings.",
        mb(reserve)
    )
}

/// "500 MB", "1.5 GB".
fn mb(bytes: f64) -> String {
    let mb = bytes / 1024.0 / 1024.0;
    if mb >= 1024.0 { format!("{:.1} GB", mb / 1024.0) } else { format!("{mb:.0} MB") }
}

/// "262,144".
fn grouped(n: f64) -> String {
    let digits = format!("{:.0}", n.max(0.0));
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// The launch the fit guard sizes, read back from the `llama-server` command line.
fn launch_shape(args: &[String], params: &Value, companions: &Companions, backend: Option<&str>) -> LaunchShape {
    let value = |flag: &str| args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1));
    let number = |flag: &str| value(flag).and_then(|v| v.parse::<f64>().ok());
    LaunchShape {
        context_tokens: number("--ctx-size").unwrap_or(0.0),
        parallel_slots: number("--parallel").unwrap_or(1.0),
        kv_cache_dtype: effective_kv_for(params, backend),
        ubatch: number("--ubatch-size").unwrap_or(0.0),
        projector_bytes: companions
            .mmproj
            .as_ref()
            .and_then(|p| std::fs::metadata(p).ok())
            .map_or(0.0, |m| m.len() as f64),
        mtp: value("--spec-type").is_some_and(|v| v.contains("draft-mtp")),
    }
}

/// What a load whose context was capped to fit the GPU says.
fn capped_message(asked: f64, ctx: f64, need: f64, free: f64, f16: bool) -> String {
    let mut s = format!(
        "Its context is {} tokens, not the {} its settings ask for: that needs about {} of graphics memory and {} is free, and on Windows the rest would spill into system memory and run several times slower.",
        grouped(ctx),
        grouped(asked),
        mb(need),
        mb(free),
    );
    if f16 {
        s.push_str(" A q8_0 KV cache holds about twice the context in the same memory.");
    }
    s
}

/// Shared GPU memory a process may hold without having spilled: llama.cpp
/// pins host buffers, which Windows counts as shared. A healthy Qwen4-35B-A3B
/// load at 262,144 tokens held 1.14 GiB of it with the card's memory to spare;
/// the spilled one at 542,720 held 7.5 GB with the card full (#4759).
const SPILL_SHARED_BYTES: f64 = 1.5 * 1024.0 * 1024.0 * 1024.0;
/// The driver only falls back to system memory once dedicated memory runs
/// out: less than this free on the card after the load reads as full.
const SPILL_FULL_FREE_BYTES: f64 = 1024.0 * 1024.0 * 1024.0;

/// Whether a load spilled into system memory: more shared GPU memory than
/// pinned buffers explain, with the card full (or no reading of it).
pub fn spilled(shared: f64, free_after: Option<f64>) -> bool {
    shared > SPILL_SHARED_BYTES && free_after.is_none_or(|f| f < SPILL_FULL_FREE_BYTES)
}

/// What a load the driver spilled into system memory says, and the fix.
fn spill_message(name: &str, shared: f64, f16: bool) -> String {
    format!(
        "{name} did not fit in graphics memory: Windows put {} of it in shared system memory, which runs several times slower. Lower its context{} and load it again.",
        mb(shared),
        if f16 { " or use a q8_0 KV cache" } else { "" }
    )
}

#[derive(Default)]
struct State {
    /// Insertion order, as the TS `Map` keeps it.
    children: Vec<(String, Child)>,
    /// The translated reason each model's last load failed, until it loads.
    errors: Vec<(String, String)>,
    // Only the most recent failed load is actionable. A new attempt invalidates it.
    pressure: Option<(String, Instant, Value)>,
    loading: Vec<(String, Loading)>,
    log: Vec<String>,
    serving: bool,
    started_at: Option<f64>,
    timers: Vec<tokio::task::JoinHandle<()>>,
    /// Each model's last few successful loads, oldest first. They outlive the
    /// unload: how long a model takes to come back is what a preload needs.
    load_times: Vec<(String, Vec<LoadTime>)>,
    /// Model files Bloomery refused as unsupported (no server of its own reads
    /// their architecture). They load on llama.cpp from then on, without
    /// asking Bloomery again, until the daemon restarts.
    bloomery_refused: HashSet<String>,
}

impl State {
    fn recent_pressure(&self) -> Option<&(String, Instant, Value)> {
        self.pressure.as_ref().filter(|(_, at, _)| at.elapsed().as_secs() < 600)
    }
}

/// How many loads per model `load_times` keeps.
const LOAD_TIMES_KEPT: usize = 8;

/// One successful load, timed on the engine clock (ms).
#[derive(Clone, Debug)]
struct LoadTime {
    /// Spawning the server until it answered health: the load itself.
    spawn_ms: f64,
    /// From the load leaving the queue, including making room.
    total_ms: f64,
    size_bytes: f64,
    at: f64,
}

fn upsert<V>(list: &mut Vec<(String, V)>, key: &str, value: V) {
    match list.iter_mut().find(|(k, _)| k == key) {
        Some(slot) => slot.1 = value,
        None => list.push((key.to_string(), value)),
    }
}

fn remove<V>(list: &mut Vec<(String, V)>, key: &str) -> Option<V> {
    let at = list.iter().position(|(k, _)| k == key)?;
    Some(list.remove(at).1)
}

fn get<'a, V>(list: &'a [(String, V)], key: &str) -> Option<&'a V> {
    list.iter().find(|(k, _)| k == key).map(|(_, v)| v)
}

fn get_mut<'a, V>(list: &'a mut [(String, V)], key: &str) -> Option<&'a mut V> {
    list.iter_mut().find(|(k, _)| k == key).map(|(_, v)| v)
}

fn text(v: Option<&Value>) -> String {
    v.map(nekko_js::display).unwrap_or_else(|| "undefined".into())
}

fn reply(ok: bool, message: impl Into<String>) -> Value {
    json!({ "ok": ok, "message": message.into() })
}

/// `a === b` for JSON values: numbers by value, everything else structurally.
fn js_eq(a: Option<&Value>, b: Option<&Value>) -> bool {
    match (a, b) {
        (Some(Value::Number(x)), Some(Value::Number(y))) => x.as_f64() == y.as_f64(),
        (Some(Value::Object(_)), _) | (Some(Value::Array(_)), _) => false,
        (x, y) => x == y,
    }
}

/// A reload with the same settings is not a reload (`sameParams`).
fn same_params(a: &Value, b: &Value) -> bool {
    const KEYS: [&str; 24] = [
        "contextTokens",
        "gpuLayers",
        "kvCacheDtype",
        "parallelSlots",
        "batchSize",
        "ubatchSize",
        "threads",
        "flashAttention",
        "mmap",
        "mlock",
        "ropeFreqBase",
        "ropeFreqScale",
        "seed",
        "speculative",
        "draftModelId",
        "adapterModelId",
        "cpuMoeLayers",
        "cpuFfnLayers",
        "moeCacheMiB",
        "kvOnGpu",
        "lazyTables",
        "threadsBatch",
        "airllmCompression",
        "engine",
    ];
    let diffusion = |v: &Value| nekko_js::stringify(v.get("diffusion").filter(|d| !d.is_null()).unwrap_or(&json!({})));
    KEYS.iter().all(|k| js_eq(a.get(*k), b.get(*k))) && diffusion(a) == diffusion(b)
}

/// Where a load lives (`placementFor`).
fn placement_for(
    model: &Value,
    params: &Value,
    gpu_capable: bool,
) -> (Option<Value>, Option<Value>, Option<&'static str>) {
    let total = model.get("layers").filter(|l| !l.is_null()).cloned();
    if model.get("format").and_then(Value::as_str) == Some("mlx") {
        return (total.clone(), total, Some("gpu"));
    }
    // AirLLM holds one layer at a time; the rest stays on disk.
    if model.get("format").and_then(Value::as_str) == Some("safetensors") {
        return (total, None, Some(if gpu_capable { "gpu" } else { "cpu" }));
    }
    if model.get("modality").and_then(Value::as_str) == Some("image") {
        let d = params.get("diffusion");
        let on = |k: &str| d.is_some_and(|d| nekko_js::truthy(d.get(k)));
        return (
            None,
            None,
            Some(if on("offloadToCpu") {
                "cpu"
            } else if on("clipOnCpu") {
                "gpu+cpu"
            } else {
                "gpu"
            }),
        );
    }
    // A Basalt pack runs on the GPU by construction, whatever llama.cpp's build here can do.
    if model.get("format").and_then(Value::as_str) == Some("basalt") {
        return (None, None, Some("gpu"));
    }
    if !gpu_capable {
        return (total, Some(json!(0)), Some("cpu"));
    }
    let gpu = params.get("gpuLayers").filter(|g| !g.is_null()).cloned().or_else(|| total.clone());
    let loaded_on = match &gpu {
        None => "gpu",
        Some(g) if nekko_js::to_number(Some(g)) <= 0.0 => "cpu",
        Some(g) if total.as_ref().is_some_and(|t| nekko_js::to_number(Some(g)) < nekko_js::to_number(Some(t))) => {
            "gpu+cpu"
        }
        Some(_) => "gpu",
    };
    (total, gpu, Some(loaded_on))
}

/// A model as the OpenAI-compatible list shows it (`modelRow`).
pub fn model_row(model: &Value, loaded: bool) -> Value {
    let mut m = Map::new();
    m.insert("id".into(), model.get("id").cloned().unwrap_or(Value::Null));
    m.insert("object".into(), json!("model"));
    m.insert("created".into(), num((nekko_js::to_number(model.get("addedAt")) / 1000.0).floor()));
    m.insert("owned_by".into(), json!("nekko-agent"));
    m.insert("state".into(), json!(if loaded { "loaded" } else { "not-loaded" }));
    for (k, from) in [("name", "name"), ("path", "path")] {
        if let Some(v) = model.get(from) {
            m.insert(k.into(), v.clone());
        }
    }
    if let Some(label) = model.get("folderProvider").and_then(Value::as_str).and_then(folder_provider_label) {
        m.insert("location".into(), json!(label));
    }
    m.insert("modality".into(), model.get("modality").filter(|v| !v.is_null()).cloned().unwrap_or(json!("chat")));
    // What the model loads with when a chat picks it: the saved load settings
    // that matter at pick time. A draft is only ever picked as a base's
    // configuration, so a picker shows the pairing on the base's row and the
    // draft's own row reads as the model it configures.
    if let Some(preset) = model.get("preset").filter(|p| !p.is_null()) {
        let mut cfg = Map::new();
        for (k, from) in [
            ("contextTokens", "contextTokens"),
            ("gpuLayers", "gpuLayers"),
            ("kvCacheDtype", "kvCacheDtype"),
            ("parallelSlots", "parallelSlots"),
            ("draftModelId", "draftModelId"),
        ] {
            if let Some(v) = preset.get(from).filter(|v| !v.is_null()) {
                cfg.insert(k.into(), v.clone());
            }
        }
        if preset.get("speculative") == Some(&Value::Bool(false)) {
            cfg.insert("speculative".into(), json!(false));
        }
        if !cfg.is_empty() {
            m.insert("config".into(), Value::Object(cfg));
        }
    }
    if let Some(inputs) = input_modalities(model) {
        m.insert("input_modalities".into(), inputs);
    }
    for (k, from) in
        [("max_context_length", "maxContext"), ("quantization", "quantization"), ("size_bytes", "sizeBytes")]
    {
        if let Some(v) = model.get(from) {
            m.insert(k.into(), v.clone());
        }
    }
    Value::Object(m)
}

/// `inputModalities` (server.ts): text always, images only with the projector;
/// nothing for rows that are not chat models.
fn input_modalities(model: &Value) -> Option<Value> {
    let modality = model.get("modality").and_then(Value::as_str).unwrap_or("chat");
    if modality != "chat" && modality != "vision" {
        return None;
    }
    Some(if model.get("hasProjector") == Some(&Value::Bool(true)) { json!(["text", "image"]) } else { json!(["text"]) })
}

/// `MODEL_FOLDER_PROVIDERS[id].label`.
fn folder_provider_label(id: &str) -> Option<&'static str> {
    Some(match id {
        "nekko" => "Nekko Agent",
        "ollama" => "Ollama",
        "lmstudio" => "LM Studio",
        "jan" => "Jan",
        "gpt4all" => "GPT4All",
        "llamacpp" => "llama.cpp",
        "huggingface" => "Hugging Face cache",
        "koboldcpp" => "KoboldCpp",
        "textgenwebui" => "Text generation web UI",
        "localai" => "LocalAI",
        "bionic" => "Bionic",
        "vllm" => "vLLM",
        _ => return None,
    })
}

/// Why a LAN bind is refused without a key (the UI shows this verbatim).
pub const LAN_NEEDS_KEY: &str = "Set an API key before making the engine reachable from your network. Without one anything on the network could use these models.";

/// The daemon's listen configuration (`{ port, host, apiKey?, corsOrigins }`)
/// from the engine settings, or the reason it must not listen. `bind: "lan"`
/// binds `0.0.0.0`, and the router only checks a Bearer token when a key is
/// set, so a LAN bind with an empty key is refused here rather than served open.
pub fn serve_config(s: &Value) -> Result<Value, String> {
    // Settings > Connections can keep the server on this computer.
    let lan = s.get("bind").and_then(Value::as_str) == Some("lan") && nekko_net::allowed("model-server-lan");
    if !lan {
        nekko_net::ask::unwant("model-server-lan");
    }
    let key = s.get("apiKey").and_then(Value::as_str).map(nekko_js::trim).filter(|k| !k.is_empty());
    if lan && key.is_none() {
        return Err(LAN_NEEDS_KEY.to_string());
    }
    // This computer only until the person has said to go on to Windows' question.
    let host = if lan && !nekko_net::ask::wait_for_ok("model-server-lan") { "0.0.0.0" } else { "127.0.0.1" };
    let mut cfg = Map::new();
    cfg.insert("port".into(), s.get("port").cloned().unwrap_or(Value::Null));
    cfg.insert("host".into(), json!(host));
    if let Some(k) = nekko_js::truthy_str(s.get("apiKey")) {
        cfg.insert("apiKey".into(), json!(k));
    }
    let cors = s.get("corsOrigins").filter(|c| !c.is_null()).map(nekko_js::display).unwrap_or_default();
    let origins: Vec<String> =
        cors.split(',').map(|o| nekko_js::trim(o).to_string()).filter(|o| !o.is_empty()).collect();
    cfg.insert("corsOrigins".into(), json!(origins));
    Ok(Value::Object(cfg))
}

/// The model server's policy over the daemon's processes.
pub struct ModelServer {
    env: Arc<dyn Env>,
    daemon: Arc<dyn Daemon>,
    state: Mutex<State>,
    /// Loads one at a time: two at once make the VRAM measurement meaningless.
    load_chain: Arc<tokio::sync::Mutex<()>>,
    /// Run the idle sweep and the residency sync on timers (off in tests).
    timers: bool,
    me: Weak<ModelServer>,
}

impl ModelServer {
    pub fn new(env: Arc<dyn Env>, daemon: Arc<dyn Daemon>, timers: bool) -> Arc<Self> {
        Arc::new_cyclic(|me| ModelServer {
            env,
            daemon,
            state: Mutex::new(State::default()),
            load_chain: Arc::new(tokio::sync::Mutex::new(())),
            timers,
            me: me.clone(),
        })
    }

    fn arc(&self) -> Arc<Self> {
        self.me.upgrade().expect("the server is alive while it runs")
    }

    fn push(&self, lines: &[String]) {
        let clock = self.env.clock();
        let mut s = self.state.lock().unwrap();
        for line in lines {
            s.log.push(format!("{clock} {line}"));
        }
        let over = s.log.len().saturating_sub(LOG_LINES);
        s.log.drain(..over);
    }

    fn say(&self, line: impl Into<String>) {
        self.push(&[line.into()]);
    }

    fn set_error(&self, id: &str, message: &str) {
        upsert(&mut self.state.lock().unwrap().errors, id, message.to_string());
    }

    fn settings_number(&self, key: &str) -> f64 {
        nekko_js::to_number(self.env.settings().get(key))
    }

    /// Overload protection's reserve in bytes, or `None` when it is off. On
    /// unless `overloadGuard` is false; the reserve is `overloadReserveMB`.
    fn overload_reserve(&self) -> Option<f64> {
        let settings = self.env.settings();
        if settings.get("overloadGuard") == Some(&Value::Bool(false)) {
            return None;
        }
        let mb = settings.get("overloadReserveMB").and_then(Value::as_f64).filter(|m| *m > 0.0);
        Some(mb.unwrap_or(OVERLOAD_RESERVE_MB) * 1024.0 * 1024.0)
    }

    /// The daemon's listen configuration from the settings, or the sentence
    /// explaining why it must not listen: a LAN bind without a key would put
    /// every route on the network for anyone to call (`serveConfig`).
    fn serve_config(&self) -> Result<Value, String> {
        serve_config(&self.env.settings())
    }

    /* ---------------------------------------------------------- lifecycle */

    /// Listen through the daemon and bring the autoload models up (`start`).
    pub async fn start(&self) -> Value {
        if self.state.lock().unwrap().serving {
            // The daemon keeps a provider entry pointing at the engine either way.
            self.env.on_serving(format!("http://127.0.0.1:{}/v1", text(self.env.settings().get("port")))).await;
            return reply(true, "The engine is already running.");
        }
        // Any managed engine is enough to listen: flyx, Bloomery or Basalt alone need no llama.cpp.
        let mut bin = None;
        for runtime in ["llama", "diffusion", "flyx", "bloomery", "basalt"] {
            if bin.is_none() {
                bin = self.env.bin(runtime).await;
            }
        }
        if bin.is_none() {
            return reply(false, "No engine is installed yet. Install one from the Models tab first.");
        }
        let cfg = match self.serve_config() {
            Ok(cfg) => cfg,
            Err(why) => return reply(false, why),
        };
        let res = self.daemon.serve(cfg.clone()).await;
        if res.get("ok") != Some(&Value::Bool(true)) {
            return res;
        }
        self.begin_serving();
        let port = text(cfg.get("port"));
        self.say(format!(
            "Engine listening on http://{}:{port}/v1 (served by the engine daemon)",
            text(cfg.get("host"))
        ));
        let me = self.arc();
        tokio::spawn(async move {
            me.adopt().await;
            me.autoload().await;
        });
        self.env.on_serving(format!("http://127.0.0.1:{port}/v1")).await;
        reply(true, format!("The engine is serving on port {port}."))
    }

    /// The models configured to come up with the engine (`autoload`).
    async fn autoload(&self) {
        let ids = self.env.settings().get("autoload").and_then(Value::as_array).cloned().unwrap_or_default();
        for id in ids {
            let id = nekko_js::display(&id);
            let Some(model) = self.env.find_model(id.clone()).await else {
                self.say(format!("Autoload skipped {id}: it is no longer in the library."));
                continue;
            };
            let preset = model.get("preset").filter(|p| !p.is_null()).cloned().unwrap_or(json!({}));
            let res = self.load(&id, preset).await;
            if res.get("ok") == Some(&Value::Bool(true)) {
                self.say(format!("Autoloaded {id}."));
            } else {
                self.say(format!("Autoload {id} failed: {}", text(res.get("message"))));
            }
        }
    }

    /// Mark the endpoint up and start following residency (`beginServing`).
    fn begin_serving(&self) {
        let now = self.env.now();
        let mut s = self.state.lock().unwrap();
        s.serving = true;
        s.started_at.get_or_insert(now);
        if self.timers && s.timers.is_empty() {
            let me = self.me.clone();
            s.timers.push(tokio::spawn(async move {
                loop {
                    tokio::time::sleep(SWEEP_INTERVAL).await;
                    let Some(me) = me.upgrade() else { return };
                    me.sweep_idle().await;
                }
            }));
            let me = self.me.clone();
            s.timers.push(tokio::spawn(async move {
                loop {
                    tokio::time::sleep(SYNC_INTERVAL).await;
                    let Some(me) = me.upgrade() else { return };
                    me.sync().await;
                }
            }));
        }
    }

    /// Read residency back from the daemon (`sync`).
    pub async fn sync(&self) {
        if !self.state.lock().unwrap().serving {
            return;
        }
        let live = self.daemon.list().await;
        let mut stopped = Vec::new();
        {
            let mut s = self.state.lock().unwrap();
            let ids: Vec<String> = s.children.iter().map(|(k, _)| k.clone()).collect();
            for id in ids {
                match live.iter().find(|c| c.get("modelId").and_then(Value::as_str) == Some(id.as_str())) {
                    None => {
                        remove(&mut s.children, &id);
                        stopped.push(format!("{id} stopped."));
                    }
                    Some(c) => {
                        let entry = get_mut(&mut s.children, &id).expect("listed");
                        entry.last_used_at = entry.last_used_at.max(nekko_js::to_number(c.get("lastUsedAt")));
                        entry.active_requests = nekko_js::to_number(c.get("activeRequests"));
                    }
                }
            }
        }
        if !stopped.is_empty() {
            self.push(&stopped);
        }
    }

    /// Take over model servers the daemon is already running (`adopt`).
    async fn adopt(&self) {
        let live = self.daemon.list().await;
        let gpu_capable = self.env.gpu_capable().await.unwrap_or(true);
        for c in live {
            let id = c.get("modelId").map(nekko_js::display).unwrap_or_default();
            if get(&self.state.lock().unwrap().children, &id).is_some() {
                continue;
            }
            let model = self.env.find_model(id.clone()).await;
            let params =
                model.as_ref().and_then(|m| m.get("preset")).filter(|p| !p.is_null()).cloned().unwrap_or(json!({}));
            let (total, gpu, on) = match &model {
                Some(m) => placement_for(m, &params, gpu_capable),
                None => (None, None, None),
            };
            let child = Child {
                params,
                runtime: None,
                drafter: None,
                prompt_caching: None,
                started_at: nekko_js::to_number(c.get("startedAt")),
                last_used_at: nekko_js::to_number(c.get("lastUsedAt")),
                vram_bytes: None,
                size_bytes: model.as_ref().and_then(|m| m.get("sizeBytes")).and_then(Value::as_f64).unwrap_or(0.0),
                context_tokens: None,
                total_layers: total,
                gpu_layers: gpu,
                loaded_on: on,
                active_requests: nekko_js::to_number(c.get("activeRequests")),
                warning: None,
            };
            upsert(&mut self.state.lock().unwrap().children, &id, child);
            self.say(format!("{id} was still loaded; carrying on with it."));
        }
    }

    /// Under a daemon that is already serving: follow it (`reattach`).
    pub async fn reattach(&self) {
        if !self.daemon.serving().await {
            return;
        }
        self.begin_serving();
        self.adopt().await;
    }

    /// Re-serve with new endpoint settings; loaded models stay (`reconfigure`).
    pub async fn reconfigure(&self) -> Value {
        if !self.state.lock().unwrap().serving {
            return reply(true, "Nothing to reconfigure.");
        }
        match self.serve_config() {
            Ok(cfg) => self.daemon.serve(cfg).await,
            Err(why) => reply(false, why),
        }
    }

    /// Unload everything and stop listening (`stop`).
    pub async fn stop(&self) -> Value {
        {
            let mut s = self.state.lock().unwrap();
            if !s.serving {
                return reply(true, "The engine was not running.");
            }
            for t in s.timers.drain(..) {
                t.abort();
            }
        }
        let ids: Vec<String> = self.state.lock().unwrap().children.iter().map(|(k, _)| k.clone()).collect();
        for id in ids {
            self.unload(&id).await;
        }
        self.daemon.stop_serving().await;
        {
            let mut s = self.state.lock().unwrap();
            s.serving = false;
            s.started_at = None;
        }
        self.say("Engine stopped.");
        reply(true, "Stopped the engine.")
    }

    /* --------------------------------------------------------- load state */

    /// Load a model, serialized against other loads (`load`).
    pub async fn load(&self, id: &str, params: Value) -> Value {
        self.queue_load(id);
        let _turn = self.load_chain.lock().await;
        self.state.lock().unwrap().pressure = None;
        self.finish_load(id, params).await
    }

    /// Keep the failure current until the caller is done acting on it.
    pub async fn lock_pressure(&self, id: &str, failure: Instant) -> Result<tokio::sync::OwnedMutexGuard<()>, String> {
        let turn = self.load_chain.clone().lock_owned().await;
        let state = self.state.lock().unwrap();
        if state.recent_pressure().is_some_and(|(model, at, _)| model == id && *at == failure) {
            Ok(turn)
        } else {
            Err("This load is no longer waiting for memory.".into())
        }
    }

    pub async fn retry_pressure(&self, id: &str, failure: Instant, params: Value) -> Result<Value, String> {
        let _turn = self.lock_pressure(id, failure).await?;
        // Consume this failure before doing any work. A failed retry may record a new one.
        self.state.lock().unwrap().pressure = None;
        if !self.is_running() {
            let started = self.start().await;
            if started["ok"] != true {
                return Ok(json!({ "ok": false, "message": started["message"] }));
            }
        }
        self.queue_load(id);
        Ok(self.finish_load(id, params).await)
    }

    fn queue_load(&self, id: &str) {
        let now = self.env.now();
        upsert(
            &mut self.state.lock().unwrap().loading,
            id,
            Loading { phase: "queued", started_at: now, progress: None, vram: None },
        );
    }

    async fn finish_load(&self, id: &str, params: Value) -> Value {
        let res = self.do_load(id, params).await;
        remove(&mut self.state.lock().unwrap().loading, id);
        res
    }

    async fn do_load(&self, id: &str, params: Value) -> Value {
        let begun = self.env.now();
        let params = if params.is_object() { params } else { json!({}) };
        if let Some(l) = get_mut(&mut self.state.lock().unwrap().loading, id) {
            l.phase = "loading";
        }
        let caching = self.env.prompt_caching();
        let existing = get(&self.state.lock().unwrap().children, id).cloned();
        if let Some(existing) = &existing
            && same_params(&existing.params, &params)
            && existing.prompt_caching == Some(caching)
        {
            let now = self.env.now();
            let mut s = self.state.lock().unwrap();
            let entry = get_mut(&mut s.children, id).expect("there");
            entry.last_used_at = now;
            // The TTL is residency policy: it applies without a reload.
            let mut p = entry.params.as_object().cloned().unwrap_or_default();
            match params.get("ttlSeconds") {
                Some(t) => {
                    p.insert("ttlSeconds".into(), t.clone());
                }
                None => {
                    p.shift_remove("ttlSeconds");
                }
            }
            entry.params = Value::Object(p);
            return reply(true, format!("{id} is already loaded."));
        }

        let Some(model) = self.env.find_model(id.to_string()).await else {
            return reply(false, format!("{id} is not in the library."));
        };
        let image = model.get("modality").and_then(Value::as_str) == Some("image");
        let airllm = model.get("format").and_then(Value::as_str) == Some("safetensors") && !is_dspine(&model);
        // Neither MLX nor AirLLM reads a GGUF: none of llama.cpp's rules apply.
        let mlx = airllm || model.get("format").and_then(Value::as_str) == Some("mlx");
        // Basalt packs: a single binary that runs on NVIDIA Blackwell via its own server.
        let basalt = model.get("format").and_then(Value::as_str) == Some("basalt");
        let reject = |message: String| {
            self.set_error(id, &message);
            reply(false, message)
        };
        if dependent_weights(&model) {
            return reject(unsupported_load_reason(&model).expect("dependent weights are not standalone"));
        }
        if !mlx && gguf_is_dependent_now(&model) {
            return reject("These weights contain an adapter, not a standalone model. Refresh the library and select a compatible base.".into());
        }
        let adapter_path = match params.get("adapterModelId") {
            None | Some(Value::Null) => None,
            Some(Value::String(adapter_id)) if !adapter_id.trim().is_empty() && adapter_id != id => {
                let Some(adapter) = self.env.find_model(adapter_id.clone()).await else {
                    return reject(format!("The selected LoRA adapter {adapter_id} is not in the library."));
                };
                match validate_lora_pair(&model, &adapter) {
                    Ok(path) => Some(path),
                    Err(e) => return reject(e),
                }
            }
            _ => return reject("Select a distinct LoRA adapter by its library ID.".into()),
        };
        let is_dflash2 = |m: &Value| m["format"] == "mlx" && m["modality"] == "draft";
        if is_dflash2(&model) || is_dspine(&model) {
            let message = unsupported_load_reason(&model).expect("draft models are not standalone");
            self.set_error(id, &message);
            return reply(false, message);
        }
        // Inspect the explicitly selected draft before choosing a runtime or
        // evicting other models. Ordinary drafts retain their old fallback.
        let draft_id = params.get("draftModelId").filter(|d| nekko_js::truthy(Some(d))).map(nekko_js::display);
        let draft = match &draft_id {
            Some(d) => self.env.find_model(d.clone()).await,
            None => None,
        };
        if params["speculative"] != false {
            if draft.as_ref().is_some_and(|d| dependent_weights(d) || gguf_is_dependent_now(d)) {
                return reject("An adapter cannot be used as a speculative draft model.".into());
            }
            if adapter_path.is_some() && draft_id.is_some() {
                return reject(
                    "LoRA pairing cannot be combined with a speculative draft. Select no draft and try again.".into(),
                );
            }
        }
        let dflash2 =
            draft.as_ref().filter(|d| is_dflash2(d)).filter(|_| params.get("speculative") != Some(&Value::Bool(false)));
        let target_path = text(model.get("path"));
        if let Some(draft) = dflash2
            && (image || !mlx || !validate_mlx_dflash2_pair(&target_path, &text(draft.get("path"))))
        {
            let message = "The selected MLX DFlash2 draft requires a matching stock Qwen3.8-27B MLX target.";
            self.set_error(id, message);
            return reply(false, message);
        }
        // flyx runs a GGUF when the person chose it as the chat engine or the
        // load's run option names it, and only for the architectures it reads.
        let run_option = run_option_combo(&params);
        // The model's own engine choice (its saved setup) wins over the run option and the global one.
        let own_engine = params.get("engine").and_then(Value::as_str);
        let preferred = match own_engine {
            Some(_) => None,
            None => self.env.preferred_gguf_runtime().await,
        };
        let requested = requested_gguf_runtime(&params, preferred.as_deref());
        let wants_flyx = requested == "flyx";
        let flyx_reads = flyx_reads_gguf(&model);
        if wants_flyx && !flyx_reads && !image && !mlx && !airllm && !basalt {
            self.say(format!("{id}: flyx does not read this GGUF architecture; loading on llama.cpp."));
        }
        let prefer_flyx = !image && !mlx && !airllm && !basalt && dflash2.is_none() && wants_flyx && flyx_reads;
        // Bloomery runs a GGUF when it is the engine in use or this model's own
        // engine. It decides for itself which files it serves: a file it
        // refused as unsupported loads on llama.cpp (see the spawn below).
        let gguf = !image && !mlx && !airllm && !basalt && dflash2.is_none();
        let wants_bloomery = gguf && requested == "bloomery";
        let bloomery_refused = wants_bloomery && self.state.lock().unwrap().bloomery_refused.contains(&target_path);
        if bloomery_refused {
            self.say(format!("{id}: Bloomery does not serve this file; loading on llama.cpp."));
        } else if wants_bloomery && adapter_path.is_some() {
            self.say(format!("{id}: Bloomery takes no LoRA adapter; loading on llama.cpp."));
        }
        let prefer_bloomery = wants_bloomery && !bloomery_refused && adapter_path.is_none();
        // A drafter goes on flyx only when the load asks for it: the run
        // option's combo or an explicit draft model. Otherwise flyx runs its
        // own default (the GGUF's MTP layer plus prompt lookup).
        let flyx_drafter = if prefer_flyx && params["speculative"] != false {
            let library = self.env.list_models().await;
            match flyx_drafter(&model, run_option.map(|c| c.drafter), draft.as_ref(), &library) {
                Ok(d) => d,
                Err(e) => return reject(e),
            }
        } else {
            None
        };
        let runtime: &'static str = if image {
            "diffusion"
        } else if dflash2.is_some() {
            "mlx-dflash2"
        } else if airllm {
            "airllm"
        } else if mlx {
            "mlx"
        } else if basalt {
            "basalt"
        } else if prefer_flyx {
            "flyx"
        } else if prefer_bloomery {
            "bloomery"
        } else {
            "llama"
        };
        let engine = self.env.engine(runtime).await;
        let Some(Engine { bin, in_use }) = engine else {
            let message = if image {
                "Install stable-diffusion.cpp from Model Server to run this image-generation model.".to_string()
            } else if dflash2.is_some() {
                "MLX DFlash2 requires an Apple Silicon Mac with mlx_vlm.server (mlx-vlm 0.8.1) on the daemon's PATH."
                    .to_string()
            } else if airllm {
                unsupported_load_reason(&model)
                    .unwrap_or_else(|| "Install AirLLM from Model Server to run this model.".into())
            } else if mlx {
                if nekko_js::truthy(model.get("mlxRunnable")) {
                    "Install MLX from Model Server to run this model.".to_string()
                } else {
                    format!("{} is an MLX model, which runs on Apple Silicon Macs only.", text(model.get("name")))
                }
            } else if basalt {
                "Basalt runs this pack and is not installed. Install it from Engines (it needs an NVIDIA RTX 50 series card).".to_string()
            } else if prefer_flyx {
                "Install flyx from Model Server to run this GGUF model.".to_string()
            } else if prefer_bloomery {
                "Install Bloomery from Engines to run this GGUF model on it.".to_string()
            } else {
                "No engine is installed.".to_string()
            };
            self.set_error(id, &message);
            return reply(false, message);
        };
        if !image && let Some(reason) = unsupported_load_reason(&model) {
            self.set_error(id, &reason);
            return reply(false, reason);
        }
        // What this engine makes of the file: the verdict the library rows carry too.
        // Bloomery reads the file itself and refuses what it cannot serve.
        if !image
            && !mlx
            && !basalt
            && !prefer_bloomery
            && let Some(check) = load_check(&model, &in_use)
        {
            if check.level == Level::Blocked {
                self.set_error(id, &check.reason);
                return reply(false, check.reason);
            }
            self.say(check.reason);
        }
        let adapter_args = if let Some(path) = &adapter_path {
            match lora_args(path, self.env.flags(bin.clone()).await.as_ref()) {
                Ok(args) => Some(args),
                Err(e) => return reject(e),
            }
        } else {
            None
        };
        if existing.is_some() {
            self.unload(id).await;
        }
        if !mlx && !basalt {
            let copied = self.env.vc_runtime(&path::dirname(&bin));
            if !copied.is_empty() {
                self.say(format!("Added the Visual C++ runtime beside the engine ({}).", copied.join(", ")));
            }
        }

        let gpu_capable = self.env.gpu_capable().await.unwrap_or(true);
        self.sync().await;
        // Make room before spending minutes on a load that would push something
        // out anyway: under the resident limit, and (a llama.cpp model whose
        // size the planner knows, with a GPU probe that reads free memory)
        // room in free GPU memory, unified memory on Apple Silicon. An image
        // or video model counts its companion files and sd.cpp's working
        // allowance. Idle models go first, least recently used first; a model
        // kept resident (its own TTL of 0) never goes.
        let need = if mlx || basalt {
            None
        } else if image {
            image_needed_bytes(&model, &params)
        } else {
            needed_bytes(&model, &params, gpu_share(&model, &params, gpu_capable))
        };
        let free = match need {
            Some(_) => self.free_vram().await,
            None => None,
        };
        let mut freed = 0.0;
        loop {
            let max = self.settings_number("maxLoaded").max(1.0);
            let (full, pinned, oldest) = {
                let s = self.state.lock().unwrap();
                let full = (s.children.len() as f64) >= max;
                let pinned = s.children.iter().any(|(_, c)| c.active_requests == 0.0 && kept_resident(c));
                let mut idle: Vec<&(String, Child)> =
                    s.children.iter().filter(|(_, c)| c.active_requests == 0.0 && !kept_resident(c)).collect();
                idle.sort_by(|a, b| {
                    a.1.last_used_at.partial_cmp(&b.1.last_used_at).unwrap_or(std::cmp::Ordering::Equal)
                });
                (full, pinned, idle.first().map(|(k, c)| (k.clone(), c.vram_bytes.unwrap_or(c.size_bytes))))
            };
            // Overload protection keeps its reserve free, so room is made for it too.
            let short = match (need, free) {
                (Some(need), Some(free)) => free + freed < need + self.overload_reserve().unwrap_or(0.0),
                _ => false,
            };
            if !full && !short {
                break;
            }
            let Some((oldest, size)) = oldest else {
                if full && pinned {
                    return reply(
                        false,
                        "Every resident model is busy or kept resident. Stop keeping one resident, or increase the resident limit.",
                    );
                }
                if full {
                    return reply(
                        false,
                        "All resident models are processing requests. Wait for one to finish or increase the resident limit.",
                    );
                }
                // Nothing left to unload: load as before, and say it may not fit.
                self.say(format!(
                    "{id} may not fit in free memory ({} needed, {} free); loading anyway.",
                    gib(need.unwrap_or(0.0)),
                    gib(free.unwrap_or(0.0) + freed)
                ));
                break;
            };
            if full {
                self.say(format!("Unloading {oldest} to make room for {id}."));
            } else {
                self.say(format!("Unloading {oldest} to free memory for {id}."));
            }
            self.unload(&oldest).await;
            freed += size;
        }

        // Stock Qwen3.8-27B on an NVIDIA engine drafts with its DFlash2 head
        // when the load names no draft and the head fits beside it (twice its
        // size: its weights and its own context).
        let mut default_head = None;
        if !image
            && !mlx
            && !airllm
            && !basalt
            && !prefer_flyx
            && !prefer_bloomery
            && adapter_path.is_none()
            && draft_id.is_none()
        {
            let library = self.env.list_models().await;
            if let Some(head) = crate::drafters::default_draft(&model, &params, in_use.backend.as_deref(), &library) {
                let room = match (need, free) {
                    (Some(need), Some(free)) => {
                        free + freed
                            >= need + 2.0 * crate::drafters::DFLASH2_BYTES + self.overload_reserve().unwrap_or(0.0)
                    }
                    _ => true,
                };
                if room {
                    self.say(format!("{id}: drafting with {} (DFlash2, the NVIDIA default).", text(head.get("name"))));
                    default_head = Some(head.clone());
                } else {
                    self.say(format!("{id}: no room beside it for the DFlash2 drafter; loading without it."));
                }
            }
        }

        // Bloomery finds a vision projector or MTP draft beside the model by itself.
        let mut companions = if image || mlx || basalt || prefer_bloomery {
            Companions::default()
        } else {
            match resolve_companions(&model, self.env.work_dir().as_deref(), self.env.companions_dir(id).as_deref()) {
                Ok(c) => c,
                Err(e) => return reply(false, e),
            }
        };

        // A draft model must be the same kind of file as its target.
        let mut draft_path = default_head.as_ref().map(|h| text(h.get("path")));
        if let Some(draft_id) = draft_id.as_ref().filter(|_| prefer_bloomery) {
            self.say(format!(
                "{id}: Bloomery drafts with the model's own MTP layer or prompt lookup; {draft_id} is not attached."
            ));
        }
        if let Some(draft_id) = draft_id.filter(|_| !prefer_flyx && !prefer_bloomery) {
            match &draft {
                Some(d) if !is_dspine(d) && (d.get("format").and_then(Value::as_str) == Some("mlx")) == mlx => {
                    draft_path = Some(text(d.get("path")));
                }
                _ => self.say(format!("Draft model {draft_id} is not usable with {id}; loading without it.")),
            }
        }

        // A llama.cpp load always names its context.
        let context =
            if image || mlx || basalt {
                params.get("contextTokens").cloned()
            } else {
                Some(
                    params.get("contextTokens").filter(|c| !c.is_null()).cloned().unwrap_or_else(|| {
                        num(default_context_tokens(model.get("maxContext").and_then(Value::as_f64)))
                    }),
                )
            };
        // AirLLM's first load of a model splits it into one file per layer:
        // about the model's size again, less when compressed.
        let mut airllm_paths = None;
        if airllm {
            let Some((script, root)) = self.env.airllm_paths() else {
                return reject("Install AirLLM from Model Server to run this model.".into());
            };
            let layers = path::join(&[&root, &crate::airllm::layer_key(id)]);
            let compression = crate::launch::airllm_compression(&params);
            let ready = std::path::Path::new(&path::join(&[&layers, &format!("{compression}.ready")])).is_file();
            let size = model.get("sizeBytes").and_then(Value::as_f64).unwrap_or(0.0);
            let need = crate::airllm::split_bytes(size, compression) * 1.05;
            if !ready
                && let Some(free) = self.env.disk_free(&root)
                && free < need
            {
                return reject(format!(
                    "Preparing {} for AirLLM splits it into layers once, which needs about {} free on the disk with the engine folder; {} is free.",
                    text(model.get("name")),
                    gib(need),
                    gib(free)
                ));
            }
            if !ready {
                self.say(format!(
                    "{id}: the first AirLLM load splits the model into layers; this can take a long time."
                ));
            }
            airllm_paths = Some((script, layers));
        }
        // Basalt needs to know its app directory (the cwd the process runs in),
        // the cudart directory (for PATH), and the pack path at spawn time.
        let mut basalt_app_dir: Option<String> = None;
        let mut basalt_cudart_dir: Option<String> = None;
        if basalt {
            let Some((_, app_dir, cudart_dir)) = self.env.basalt_paths() else {
                return reject("Basalt runs this pack and is not installed. Install it from Engines (it needs an NVIDIA RTX 50 series card).".into());
            };
            basalt_app_dir = Some(app_dir);
            basalt_cudart_dir = Some(cudart_dir);
        }
        // What the fit guard below changed, if anything: the context it capped
        // a whole-GPU llama.cpp load to, or that it handed placement to llama.cpp.
        let mut capped_context: Option<f64> = None;
        let mut llama_placed = false;
        let mut launch_note: Option<String> = None;
        let args = if let Some((script, layers)) = &airllm_paths {
            Ok(crate::launch::airllm_args(&model, DAEMON_PORT, &params, script, layers))
        } else if image {
            let mut m = model.clone();
            let mut preset = m.get("preset").and_then(Value::as_object).cloned().unwrap_or_default();
            nekko_js::spread_into(&mut preset, &params);
            m["preset"] = Value::Object(preset);
            diffusion_args(
                &m,
                DAEMON_PORT,
                self.env.companions_dir(id).as_deref(),
                self.env.image_companions_dir().as_deref(),
            )
        } else if let Some(draft) = dflash2 {
            Ok(mlx_dflash2_args(&target_path, DAEMON_PORT, &text(draft.get("path")), output_ceiling(&model, &params)))
        } else if mlx {
            Ok(mlx_args(&model, DAEMON_PORT, &params, draft_path.as_deref()))
        } else if basalt {
            // Basalt takes a JSON config file, not CLI flags for the port.
            // The supervisor writes the config and substitutes {config} in args.
            Ok(vec!["serve".to_string(), "--config".to_string(), "{config}".to_string()])
        } else if prefer_flyx {
            let drafter = flyx_drafter.as_ref().map(|(kind, path)| (*kind, path.as_str()));
            Ok(flyx_args(&model, DAEMON_PORT, &params, drafter))
        } else if prefer_bloomery {
            let context = context.as_ref().and_then(Value::as_f64).unwrap_or(crate::library::ENGINE_DEFAULT_CONTEXT);
            Ok(bloomery_args(&model, DAEMON_PORT, context))
        } else {
            let flags = self.env.flags(bin.clone()).await;
            companions.draft_model = draft_path.clone();
            companions.draft_arch =
                default_head.as_ref().or(draft.as_ref()).and_then(|d| d["architecture"].as_str()).map(str::to_string);
            let mut p = params.as_object().cloned().unwrap_or_default();
            match &context {
                Some(c) if !c.is_null() => {
                    p.insert("contextTokens".into(), c.clone());
                }
                _ => {
                    p.shift_remove("contextTokens");
                }
            }
            if adapter_args.is_some() {
                // Automatic speculation was not validated with a LoRA attached.
                p.insert("speculative".into(), Value::Bool(false));
            }
            let backend = in_use.backend.as_deref();
            let build =
                |p: &Value| build_args(&model, DAEMON_PORT, p, &companions, &|f| flags.contains(f), caching, backend);
            let mut launch = Value::Object(p);
            let mut args = build(&launch);
            // Every layer on the GPU with `--fit off` is a promise nothing in
            // llama.cpp checks: a load that does not fit is not refused, and on
            // Windows the driver quietly spills the rest into system memory
            // (#4759: 7.5 GB of a 542k-token Qwen4 load, prefill 20x slower).
            // Never launch one the planner says will not fit.
            if gpu_capable
                && explicit_whole_on_gpu(&model, &launch)
                && args.windows(2).any(|w| w[0] == "--fit" && w[1] == "off")
                && let Some(now_free) = self.free_vram().await
            {
                let free_now = now_free.max(free.unwrap_or(0.0) + freed);
                let facts = model_facts_for(&model);
                let shape = launch_shape(&args, &launch, &companions, backend);
                if let Some(need) = capacity::launch_need(&facts, &shape)
                    && !capacity::launch_fits(&need, free_now)
                {
                    let name = text(model.get("name").filter(|n| n.is_string()).or(model.get("id")));
                    let f16 = shape.kv_cache_dtype == "f16";
                    match capacity::largest_launch_context(&facts, &shape, free_now) {
                        Some(ctx) => {
                            launch["contextTokens"] = num(ctx);
                            args = build(&launch);
                            capped_context = Some(ctx);
                            launch_note = Some(capped_message(shape.context_tokens, ctx, need.total(), free_now, f16));
                        }
                        None => {
                            // Not even the smallest context fits whole: llama.cpp's
                            // own fit places the layers it can (the rest on the CPU).
                            if let Some(o) = launch.as_object_mut() {
                                o.shift_remove("gpuLayers");
                            }
                            args = build(&launch);
                            llama_placed = true;
                            launch_note = Some(format!(
                                "{name} does not fit on the GPU whole, even at {} tokens of context, so llama.cpp chose how many layers to put there; the rest run on the CPU, which is slower.",
                                grouped(capacity::LAUNCH_MIN_CONTEXT)
                            ));
                        }
                    }
                    self.say(format!(
                        "{id}: needs about {} of graphics memory at {} tokens with {} free; {}",
                        mb(need.total()),
                        grouped(shape.context_tokens),
                        mb(free_now),
                        match capped_context {
                            Some(c) => format!("loading at {} tokens instead.", grouped(c)),
                            None => "letting llama.cpp place the layers.".into(),
                        }
                    ));
                }
            }
            args.extend(adapter_args.into_iter().flatten());
            Ok(args)
        };
        let args = match args {
            Ok(a) => a,
            Err(e) => {
                self.set_error(id, &e);
                return reply(false, e);
            }
        };
        let drafter = drafter_of(
            runtime,
            &args,
            flyx_drafter.as_ref().map(|(kind, _)| *kind),
            default_head.is_some(),
            args.iter().any(|a| a == "--no-spec"),
        );

        let vram_before = self.vram().await;
        let before = vram_before.map(|(free, _)| free);
        let gpu_share = if image {
            if params.get("diffusion").is_some_and(|d| nekko_js::truthy(d.get("offloadToCpu"))) { 0.0 } else { 1.0 }
        } else {
            gpu_share(&model, &params, gpu_capable)
        };
        let size = model.get("sizeBytes").and_then(Value::as_f64).unwrap_or(0.0);
        // Progress (and the graphics memory it fills) only when the load has a
        // GPU share and a size to measure against.
        let measured_load = vram_before.filter(|_| gpu_share > 0.0 && size > 0.0);
        if let Some((free, total)) = measured_load
            && let Some(l) = get_mut(&mut self.state.lock().unwrap().loading, id)
        {
            l.vram = Some(VramFill { total, before: free, free, need: need.unwrap_or(size * gpu_share) });
        }
        let reserve = self.overload_reserve();
        let ram_before = self.env.ram_headroom().await;
        if critical(ram_before) {
            let message = "Not loaded: less than 1 GiB of system memory or Windows commit available. Unload an unused model or close other apps first.";
            self.note_pressure(id, &params);
            self.set_error(id, message);
            return reply(false, message.to_string());
        }

        let spec = json!({
            "modelId": id,
            "bin": bin,
            "args": args,
            "kind": if image { "image" } else { "chat" },
            "healthPath": if image || basalt { "/v1/models" } else { "/health" },
        });
        let mut spec = spec.as_object().cloned().unwrap_or_default();
        if basalt {
            // Basalt uses a JSON config written to a temp file; {config} in args
            // is replaced with the path, {port} inside the template becomes the port number.
            spec.insert("upstreamModel".into(), json!("basalt"));
            if let Some(app_dir) = &basalt_app_dir {
                spec.insert("cwd".into(), json!(app_dir));
                let pack_path = text(model.get("path"));
                spec.insert("configJson".into(), json!(crate::basalt::config_template(&pack_path, "basalt")));
            }
            // Prepend basalt's own cudart directory to PATH so the CUDA 13
            // runtime libraries downloaded during install are on Basalt's search path.
            if let Some(ref cudart_dir) = basalt_cudart_dir {
                let path_sep = if cfg!(windows) { ";" } else { ":" };
                let cur_path = std::env::var("PATH").unwrap_or_default();
                spec.insert("env".into(), json!({ "PATH": format!("{cudart_dir}{path_sep}{cur_path}") }));
            }
        } else if dflash2.is_some() {
            // mlx-vlm reports HTTP 200 during background preload and will
            // report model_ready even if it fell back to target-only decoding.
            spec.insert("healthExpect".into(), json!("\"model_ready\":true"));
            spec.insert("healthReadyLog".into(), json!("Drafter ready; speculative decoding enabled."));
            spec.insert("upstreamModel".into(), json!(target_path));
            spec.insert("env".into(), json!({ "HF_HUB_OFFLINE": "1" }));
        } else if !image {
            if mlx {
                // mlx_lm maps this name to its launch-time --model directory;
                // the AirLLM script answers to the same name.
                spec.insert("upstreamModel".into(), json!("default_model"));
            }
            if airllm {
                spec.insert("env".into(), json!({ "HF_HUB_OFFLINE": "1", "PYTHONUNBUFFERED": "1" }));
            }
            if prefer_bloomery {
                // A local file never reaches the hub, and Bloomery's caches stay in its own folder.
                let mut env = json!({ "HF_HUB_OFFLINE": "1" });
                if let Some(cache) = self.env.bloomery_cache_dir() {
                    env["BLOOMERY_CACHE"] = json!(cache);
                }
                spec.insert("env".into(), env);
            }
            spec.insert("healthExpect".into(), json!("\"ok\""));
        }
        // Splitting a large model into layers the first time takes far longer than any other load.
        spec.insert("budgetSecs".into(), json!(if airllm { AIRLLM_LOAD_BUDGET_SECS } else { LOAD_BUDGET_SECS }));
        let spawned_at = self.env.now();
        // The load races its watch: progress and graphics memory every tick,
        // and overload protection, which drops the spawn (killing the half
        // loaded server and releasing its memory) before the machine runs out.
        let watch = self.watch_load(
            id.to_string(),
            measured_load.map(|(free, _)| (free, size * gpu_share)),
            Some((
                reserve.unwrap_or(0.0),
                before.filter(|_| reserve.is_some() && guards_graphics_memory(runtime)),
                ram_before,
            )),
        );
        let outcome = tokio::select! {
            outcome = self.daemon.spawn(Value::Object(spec)) => outcome,
            what = watch => {
                let reserve = reserve.unwrap_or(OVERLOAD_RESERVE_MB * 1024.0 * 1024.0);
                let name = model.get("name").and_then(Value::as_str).unwrap_or(id);
                let message = if what != Overload::Graphics && reserve <= SYSTEM_FLOOR {
                    format!("Stopped loading {name}: less than 1 GiB of system memory or Windows commit available. Unload an unused model or close other apps first.")
                } else { overload_message(name, what, reserve) };
                self.note_pressure(id, &params);
                self.say(format!("Overload protection stopped loading {id}."));
                self.set_error(id, &message);
                return reply(false, message);
            }
        };
        let ready_at = self.env.now();
        if outcome.get("status").and_then(Value::as_str) != Some("ready") {
            let log: Vec<String> = outcome
                .get("log")
                .and_then(Value::as_array)
                .map(|l| l.iter().map(nekko_js::display).collect())
                .unwrap_or_default();
            self.push(&log[log.len().saturating_sub(4)..]);
            let exit = outcome.get("message").and_then(Value::as_str);
            if prefer_bloomery {
                // No Bloomery server reads this architecture: the file is
                // llama.cpp's, now and for the rest of this run.
                if crate::bloomery::refused_as_unsupported(&log) {
                    self.state.lock().unwrap().bloomery_refused.insert(target_path.clone());
                    return Box::pin(self.do_load(id, params)).await;
                }
                let message = match crate::bloomery::error_message(&log) {
                    Some(why) => format!("Bloomery could not start {}: {why}", text(model.get("name"))),
                    None => exit.unwrap_or("Bloomery did not start.").to_string(),
                };
                self.set_error(id, &message);
                return reply(false, message);
            }
            let explained = explain_load_error(&log);
            if explained.starts_with("Not enough memory") {
                self.note_pressure(id, &params);
            }
            // A quantized cache that will not start (a llama.cpp build that
            // breaks it, a backend without the kernel) must not leave the
            // model unloadable: one more try with the f16 cache (#3325). Not
            // for a failure we can name that the cache does not cause (memory,
            // a missing file or runtime): f16 would fail the same way.
            if !image && !mlx && crate::launch::effective_kv(&params) != "f16" && !is_missing_dll_exit(exit) {
                let cache_failure = log.iter().any(|l| {
                    let l = l.to_lowercase();
                    ["cache_k", "cache_v", "kv cache", "cache type", "flash_attn", "flash attention", "set_rows"]
                        .iter()
                        .any(|w| l.contains(w))
                });
                // Out of memory, even naming the cache: f16 only needs more.
                let memory = explained.starts_with("Not enough memory");
                if !memory && (explained.is_empty() || cache_failure) {
                    let kv = crate::launch::effective_kv(&params);
                    self.say(format!("{id} did not start with a {kv} KV cache; trying again with f16."));
                    let mut retry = params.as_object().cloned().unwrap_or_default();
                    retry.insert("kvCacheDtype".into(), json!("f16"));
                    let res = Box::pin(self.do_load(id, Value::Object(retry))).await;
                    if res.get("ok") == Some(&Value::Bool(true)) {
                        let message = format!(
                            "{} It runs with a full-precision (f16) KV cache: the {kv} cache did not start on this machine.",
                            res.get("message").and_then(Value::as_str).unwrap_or_default()
                        );
                        return json!({ "ok": true, "message": message.trim_start(), "kvFallback": "f16" });
                    }
                    return res;
                }
            }
            let message = if is_missing_dll_exit(exit) {
                missing_dll_message("The model server")
            } else if explained.is_empty() {
                exit.unwrap_or_default().to_string()
            } else {
                explained
            };
            self.set_error(id, &message);
            return reply(false, message);
        }
        if before.is_some() {
            tokio::time::sleep(MEASURE_SETTLE).await;
        }
        let after = self.free_vram().await;
        let measured = match (before, after) {
            (Some(b), Some(a)) if b - a > 0.0 => Some(b - a),
            _ => None,
        };
        // A load the driver spilled: its own shared GPU memory, with the card full.
        let spill = match outcome.get("pid").and_then(Value::as_u64) {
            Some(pid) if gpu_share > 0.0 && !mlx => self.env.gpu_process_memory(pid as u32).await,
            _ => None,
        }
        .and_then(|(_, shared)| spilled(shared, after).then_some(shared));
        if let Some(shared) = spill {
            let name = text(model.get("name").filter(|n| n.is_string()).or(model.get("id")));
            let f16 = !image && crate::launch::effective_kv(&params) == "f16";
            self.say(format!("{id}: {} of it is in shared system memory; the GPU is full.", mb(shared)));
            let spill_note = spill_message(&name, shared, f16);
            launch_note = Some(match launch_note {
                Some(note) => format!("{note} {spill_note}"),
                None => spill_note,
            });
        }
        let (total, mut gpu, mut on) = placement_for(&model, &params, gpu_capable);
        if llama_placed {
            // llama.cpp chose the layers; nothing here knows how many.
            (gpu, on) = (None, None);
        }
        let now = self.env.now();
        let child = Child {
            params,
            runtime: Some(runtime),
            drafter: Some(drafter),
            prompt_caching: Some(caching),
            started_at: now,
            last_used_at: now,
            vram_bytes: measured,
            size_bytes: measured.unwrap_or(size),
            context_tokens: capped_context.map(num).or(context).filter(|c| !c.is_null()),
            total_layers: total,
            gpu_layers: gpu,
            loaded_on: on,
            active_requests: 0.0,
            warning: launch_note.clone(),
        };
        let took =
            LoadTime { spawn_ms: ready_at - spawned_at, total_ms: ready_at - begun, size_bytes: size, at: ready_at };
        {
            let mut s = self.state.lock().unwrap();
            upsert(&mut s.children, id, child);
            remove(&mut s.errors, id);
            let mut times = remove(&mut s.load_times, id).unwrap_or_default();
            times.push(took);
            if times.len() > LOAD_TIMES_KEPT {
                times.remove(0);
            }
            upsert(&mut s.load_times, id, times);
        }
        self.say(format!("Loaded {id} on port {}.", text(outcome.get("port"))));
        match launch_note {
            Some(note) => {
                let mut r = reply(true, format!("Loaded {id}. {note}"));
                if let Some(ctx) = capped_context {
                    r["contextTokens"] = num(ctx);
                }
                if spill.is_some() {
                    r["spilled"] = json!(true);
                }
                r
            }
            None => reply(true, format!("Loaded {id}.")),
        }
    }

    fn note_pressure(&self, id: &str, params: &Value) {
        self.state.lock().unwrap().pressure = Some((id.to_owned(), Instant::now(), params.clone()));
    }

    /// Host only. The original parameters can include paths; only the id goes on the wire.
    pub fn recent_pressure(&self) -> Option<(String, Instant, Value)> {
        self.state.lock().unwrap().recent_pressure().cloned()
    }

    /// Free VRAM in bytes, when a GPU probe answers (`freeVramBytes`).
    pub async fn free_vram(&self) -> Option<f64> {
        self.vram().await.map(|(free, _)| free)
    }

    /// Free and total VRAM in bytes, when a GPU probe answers.
    async fn vram(&self) -> Option<(f64, f64)> {
        let gpu = self.env.gpu().await?;
        let devices = gpu.get("devices").and_then(Value::as_array).map_or(0, Vec::len);
        let mb = |k: &str| nekko_js::to_number(gpu.get(k)) * 1024.0 * 1024.0;
        (devices > 0).then(|| (mb("freeMB"), mb("totalMB")))
    }

    /// Watch a load while it runs, one tick at a time; never resolves unless
    /// overload protection trips, so it is raced against the spawn.
    ///
    /// `progress` is the free VRAM when it began and its expected share of the
    /// file: each tick records the drop against it as progress (capped under
    /// full until health agrees it is done) and the free figure for the page.
    /// `guard` is the reserve and the free VRAM and system memory when it
    /// began: a tick that finds the load has pushed either under the reserve
    /// answers which ran short.
    async fn watch_load(
        &self,
        id: String,
        progress: Option<(f64, f64)>,
        guard: Option<(f64, Option<f64>, Option<f64>)>,
    ) -> Overload {
        // Tests drive loads without a clock; the timers are their switch, as for the sweep.
        if !self.timers || (progress.is_none() && guard.is_none()) {
            return std::future::pending().await;
        }
        loop {
            tokio::time::sleep(LOAD_PROGRESS).await;
            let free = self.free_vram().await;
            if let Some(free) = free
                && let Some(entry) = get_mut(&mut self.state.lock().unwrap().loading, &id)
            {
                if let Some((before, expected)) = progress {
                    entry.progress = Some(((before - free) / expected).clamp(0.0, 0.95));
                }
                if let Some(v) = entry.vram.as_mut() {
                    v.free = free;
                }
            }
            if let Some((reserve, vram_before, ram_before)) = guard {
                if overloaded(reserve, vram_before, free) {
                    return Overload::Graphics;
                }
                let left = self.env.ram_headroom().await;
                if critical(left) || overloaded(reserve, ram_before, left) {
                    return if self.env.commit_bound().await { Overload::Commit } else { Overload::System };
                }
            }
        }
    }

    /// Stop one model's server (`unload`). A model kept resident goes only when asked.
    pub async fn unload(&self, id: &str) -> Value {
        if remove(&mut self.state.lock().unwrap().children, id).is_none() {
            return reply(false, format!("{id} is not loaded."));
        }
        self.daemon.kill(id.to_string()).await;
        self.say(format!("Unloaded {id}."));
        reply(true, format!("Unloaded {id}."))
    }

    /// Load a running model again with the settings it has, once it is not
    /// answering anything: one started before its projector was fetched runs
    /// without it, and refuses the pictures its row now says it takes.
    pub async fn reload_when_idle(&self, id: &str) {
        loop {
            self.sync().await;
            let Some(child) = get(&self.state.lock().unwrap().children, id).cloned() else { return };
            if child.active_requests == 0.0 {
                self.unload(id).await;
                self.load(id, child.params).await;
                return;
            }
            tokio::time::sleep(SYNC_INTERVAL).await;
        }
    }

    fn ttl_ms(&self, child: &Child) -> f64 {
        let ttl = child
            .params
            .get("ttlSeconds")
            .filter(|t| !t.is_null())
            .cloned()
            .unwrap_or_else(|| self.env.settings().get("idleTtlSeconds").cloned().unwrap_or(Value::Null));
        nekko_js::to_number(Some(&ttl)) * 1000.0
    }

    /// Evict anything past its TTL; 0 is "stay until told otherwise" (`sweepIdle`).
    pub async fn sweep_idle(&self) {
        self.sync().await;
        let now = self.env.now();
        let due: Vec<String> = {
            let s = self.state.lock().unwrap();
            s.children
                .iter()
                .filter(|(_, c)| {
                    let ttl = self.ttl_ms(c);
                    c.active_requests == 0.0 && ttl > 0.0 && now - c.last_used_at > ttl
                })
                .map(|(k, _)| k.clone())
                .collect()
        };
        for id in due {
            self.say(format!("{id} was idle, unloading."));
            self.unload(&id).await;
        }
    }

    /// Shut down every loaded model, kept resident or mid-reply (`unloadAll`):
    /// the person asked for the memory back because the computer ran short,
    /// and was told the agents using them stop. The server keeps listening,
    /// so the next message loads its model again. `stopped` counts the models
    /// that were answering a request.
    pub async fn unload_all(&self) -> Value {
        self.sync().await;
        let loaded: Vec<(String, f64, bool)> = {
            let s = self.state.lock().unwrap();
            s.children.iter().map(|(k, c)| (k.clone(), c.size_bytes, c.active_requests > 0.0)).collect()
        };
        let (mut freed, mut stopped) = (0.0, 0);
        let mut unloaded = Vec::new();
        for (id, size, busy) in loaded {
            if self.unload(&id).await["ok"] == true {
                freed += size;
                stopped += usize::from(busy);
                unloaded.push(id);
            }
        }
        json!({ "ok": true, "unloaded": unloaded, "freedBytes": freed, "stopped": stopped })
    }

    /// Change a resident model's idle TTL without a reload (`setResidentTtl`).
    pub fn set_resident_ttl(&self, id: &str, ttl: Option<&Value>) -> Value {
        let mut s = self.state.lock().unwrap();
        let Some(entry) = get_mut(&mut s.children, id) else {
            return reply(false, format!("{id} is not loaded."));
        };
        let mut p = entry.params.as_object().cloned().unwrap_or_default();
        match ttl {
            Some(t) => {
                p.insert("ttlSeconds".into(), t.clone());
            }
            None => {
                p.shift_remove("ttlSeconds");
            }
        }
        entry.params = Value::Object(p);
        let seconds = ttl.map_or(f64::NAN, |t| nekko_js::to_number(Some(t)));
        let message = if ttl.is_some_and(|t| nekko_js::truthy(Some(t))) && seconds > 0.0 {
            format!("{id} now unloads after {}s idle.", text(ttl))
        } else {
            format!("{id} stays loaded until you unload it.")
        };
        reply(true, message)
    }

    /// The resident models (`resident`).
    pub fn resident(&self) -> Vec<Value> {
        let s = self.state.lock().unwrap();
        s.children
            .iter()
            .map(|(id, c)| {
                let ttl = self.ttl_ms(c);
                let mut m = Map::new();
                m.insert("id".into(), json!(id));
                m.insert("sizeBytes".into(), num(c.size_bytes));
                if let Some(v) = c.vram_bytes {
                    m.insert("vramBytes".into(), num(v));
                }
                for (k, v) in [
                    ("contextLength", &c.context_tokens),
                    ("gpuLayers", &c.gpu_layers),
                    ("totalLayers", &c.total_layers),
                ] {
                    if let Some(v) = v {
                        m.insert(k.into(), v.clone());
                    }
                }
                if let Some(on) = c.loaded_on {
                    m.insert("loadedOn".into(), json!(on));
                }
                if let Some(w) = &c.warning {
                    m.insert("warning".into(), json!(w));
                }
                if let Some(r) = c.runtime {
                    m.insert("runtime".into(), json!(r));
                }
                if let Some(d) = c.drafter {
                    m.insert("drafter".into(), json!(d));
                }
                // What it was loaded with, so the load drawer can tell saved
                // settings the running copy does not use yet.
                m.insert("params".into(), c.params.clone());
                m.insert("lastUsedAt".into(), num(c.last_used_at));
                m.insert("startedAt".into(), num(c.started_at));
                if ttl > 0.0 {
                    m.insert("expiresAt".into(), num(c.last_used_at + ttl));
                }
                Value::Object(m)
            })
            .collect()
    }

    pub fn is_running(&self) -> bool {
        self.state.lock().unwrap().serving
    }

    pub fn loaded_ids(&self) -> Vec<String> {
        self.state.lock().unwrap().children.iter().map(|(k, _)| k.clone()).collect()
    }

    /// Each model's recent load times, oldest first (`engine:loadTimes`), for
    /// the model scheduler (#1462): `{ id: [{ spawnMs, totalMs, sizeBytes, at }] }`.
    pub fn load_times(&self) -> Map<String, Value> {
        let s = self.state.lock().unwrap();
        s.load_times
            .iter()
            .map(|(id, times)| {
                let list = times
                    .iter()
                    .map(|t| {
                        json!({ "spawnMs": num(t.spawn_ms), "totalMs": num(t.total_ms), "sizeBytes": num(t.size_bytes), "at": num(t.at) })
                    })
                    .collect();
                (id.clone(), Value::Array(list))
            })
            .collect()
    }

    /// The last load failure of each model (`loadErrorFor`).
    pub fn load_errors(&self) -> Map<String, Value> {
        self.state.lock().unwrap().errors.iter().map(|(k, v)| (k.clone(), json!(v))).collect()
    }

    /* ------------------------------------------------------------ router */

    /// The router asking for a model that is not running (`routerLoad`).
    pub async fn router_load(&self, requested: &str, image: bool) -> Value {
        self.sync().await;
        let Some(model) = self.env.find_model(requested.to_string()).await else {
            return json!({ "ok": false, "status": 404, "message": format!("No model named {requested}. Check /v1/models.") });
        };
        if dependent_weights(&model) {
            return json!({ "ok": false, "status": 400, "message": unsupported_load_reason(&model) });
        }
        if (model.get("modality").and_then(Value::as_str) == Some("image")) != image {
            let message = if image {
                "This endpoint needs an image-generation model."
            } else {
                "Image models use /v1/images/generations, not text inference."
            };
            return json!({ "ok": false, "status": 400, "message": message });
        }
        if get(&self.state.lock().unwrap().children, requested).is_some() {
            return json!({ "ok": true });
        }
        if !nekko_js::truthy(self.env.settings().get("jitLoad")) {
            return json!({ "ok": false, "status": 409, "message": format!("{requested} is not loaded, and load-on-demand is off.") });
        }
        let preset = model.get("preset").filter(|p| !p.is_null()).cloned().unwrap_or(json!({}));
        let res = self.load(requested, preset).await;
        if res.get("ok") == Some(&Value::Bool(true)) {
            return json!({ "ok": true });
        }
        let message = res
            .get("message")
            .filter(|m| !m.is_null())
            .map(nekko_js::display)
            .unwrap_or_else(|| format!("Couldn't load {requested}."));
        json!({ "ok": false, "status": 503, "message": message })
    }

    /// `GET /v1/models` (`routerModels`).
    pub async fn router_models(&self) -> Value {
        self.sync().await;
        let models = self.env.list_models().await;
        let loaded: HashSet<String> = self.loaded_ids().into_iter().collect();
        let data: Vec<Value> = models
            .iter()
            .filter(|m| !dependent_weights(m))
            .map(|m| model_row(m, loaded.contains(&text(m.get("id")))))
            .collect();
        json!({ "object": "list", "data": data })
    }

    /// `GET /v1/models/{id}` (`routerModel`).
    pub async fn router_model(&self, id: &str) -> Value {
        match self.env.find_model(id.to_string()).await {
            Some(m) if !dependent_weights(&m) => model_row(&m, get(&self.state.lock().unwrap().children, id).is_some()),
            _ => Value::Null,
        }
    }

    /// The server half of the engine's status (`status`).
    pub fn status(&self) -> Value {
        let resident = self.resident();
        let s = self.state.lock().unwrap();
        let mut m = Map::new();
        m.insert("running".into(), json!(s.serving));
        if let Some(t) = s.started_at {
            m.insert("startedAt".into(), num(t));
        }
        m.insert("resident".into(), json!(resident));
        let loading: Vec<Value> = s
            .loading
            .iter()
            .map(|(id, l)| {
                let mut o = Map::new();
                o.insert("id".into(), json!(id));
                o.insert("phase".into(), json!(l.phase));
                o.insert("startedAt".into(), num(l.started_at));
                if let Some(p) = l.progress {
                    o.insert("progress".into(), num(p));
                }
                if let Some(v) = l.vram {
                    o.insert(
                        "vram".into(),
                        json!({ "totalBytes": num(v.total), "beforeBytes": num(v.before), "freeBytes": num(v.free), "needBytes": num(v.need) }),
                    );
                }
                Value::Object(o)
            })
            .collect();
        m.insert("loading".into(), json!(loading));
        if let Some((id, _, _)) = s.recent_pressure() {
            m.insert("pressureModel".into(), json!(id));
        }
        m.insert("log".into(), json!(s.log[s.log.len().saturating_sub(40)..].to_vec()));
        m.insert("port".into(), self.env.settings().get("port").cloned().unwrap_or(Value::Null));
        Value::Object(m)
    }
}

/// A DSpine drafter folder: listed as a safetensors folder of `draft` modality.
fn is_dspine(m: &Value) -> bool {
    m.get("format").and_then(Value::as_str) == Some("safetensors")
        && m.get("modality").and_then(Value::as_str) == Some("draft")
}

/// The catalog combo a load's `runOption` preset key names, if it is one.
fn run_option_combo(params: &Value) -> Option<&'static crate::run_options::Combo> {
    let id = params.get("runOption").and_then(Value::as_str)?;
    crate::run_options::COMBOS.iter().find(|c| c.id == id)
}

/// GGUF engine preference before model compatibility and runtime fallback.
/// Shared by the setup editor and loader.
pub fn requested_gguf_runtime(params: &Value, preferred: Option<&str>) -> &'static str {
    let run_option = run_option_combo(params);
    match params.get("engine").and_then(Value::as_str) {
        Some("flyx") => "flyx",
        Some("bloomery") => "bloomery",
        Some(_) => "llama",
        None if run_option.is_some_and(|c| c.engine == "flyx") || preferred == Some("flyx") => "flyx",
        None if run_option.is_none() && preferred == Some("bloomery") => "bloomery",
        None => "llama",
    }
}

/// A DSpine drafter is made for one target: a Qwen-family architecture with
/// the block count the drafter was trained against (`num_target_layers`; a
/// conversion that kept the MTP layer counts one more).
fn dspine_fits(drafter: &Value, target: &Value) -> Result<(), String> {
    let name = text(drafter.get("name"));
    let arch = target.get("architecture").and_then(Value::as_str).unwrap_or("");
    if !matches!(arch, "qwen35" | "qwen3" | "qwen4exp") {
        return Err(format!("{name} is a DSpine drafter for Qwen models; this model's architecture is {arch:?}."));
    }
    let want = drafter.get("draftTargetLayers").and_then(Value::as_f64);
    let layers = target.get("layers").and_then(Value::as_f64);
    let (Some(want), Some(layers)) = (want, layers) else {
        return Err(format!("Cannot confirm that {name} was made for {}.", text(target.get("name"))));
    };
    let mtp = target.get("mtpLayers").and_then(Value::as_f64).unwrap_or(0.0);
    if layers != want && layers - mtp != want {
        return Err(format!(
            "{name} was made for a model with {want} blocks; {} has {layers}.",
            text(target.get("name"))
        ));
    }
    Ok(())
}

/// The speculative drafter a load runs with, as the speeds measured with it
/// name it: `none`, `ngram` (llama.cpp's `--spec-default` lookup), `mtp` (the
/// model's own MTP head, with n-gram beside it), `dflash2` (a DFlash2 head:
/// the NVIDIA default for Qwen3.8-27B, or MLX's), `dspine` (flyx), `draft` (a
/// separate draft model), or `default` (flyx's own choice). Read from the
/// arguments the engine was started with, so it is what actually ran.
pub fn drafter_of(
    runtime: &str,
    args: &[String],
    flyx: Option<&'static str>,
    dflash2_head: bool,
    off: bool,
) -> &'static str {
    let has = |flag: &str| args.iter().any(|a| a == flag);
    let spec_type = args.iter().position(|a| a == "--spec-type").and_then(|i| args.get(i + 1));
    match runtime {
        "mlx-dflash2" => "dflash2",
        "mlx" if has("--draft-model") => "draft",
        "flyx" if off => "none",
        "flyx" => flyx.unwrap_or("default"),
        // Bloomery attaches the file's MTP layer or prompt lookup itself.
        "bloomery" => "default",
        "llama" if dflash2_head && has("--spec-draft-model") => "dflash2",
        "llama" if spec_type.is_some_and(|t| t.contains("draft-mtp")) => {
            if has("--spec-draft-model") {
                "draft"
            } else {
                "mtp"
            }
        }
        "llama" if has("--spec-draft-model") || has("--model-draft") || has("-md") => "draft",
        "llama" if has("--spec-default") => "ngram",
        _ => "none",
    }
}

/// The drafter flyx is asked to attach: `(kind, path)`, or none for flyx's
/// own default. `asked` is the run option's drafter; an explicit draft model
/// names its own. A drafter that does not match the target is refused.
fn flyx_drafter(
    model: &Value,
    asked: Option<&str>,
    draft: Option<&Value>,
    library: &[Value],
) -> Result<Option<(&'static str, String)>, String> {
    let kind = match (draft, asked) {
        (Some(d), _) if is_dspine(d) => Some("dspine"),
        (Some(d), _) if d.get("architecture").and_then(Value::as_str) == Some("dflash") => Some("dflash2"),
        (Some(d), _) => {
            return Err(format!("{} cannot be attached to flyx as a drafter.", text(d.get("name"))));
        }
        (None, Some(k @ ("dspine" | "dflash2"))) => Some(if k == "dspine" { "dspine" } else { "dflash2" }),
        (None, _) => None,
    };
    let target = text(model.get("name"));
    match kind {
        Some("dspine") => {
            let found = match draft {
                Some(d) => Some(d),
                None => library.iter().find(|m| is_dspine(m) && dspine_fits(m, model).is_ok()),
            };
            let Some(d) = found else {
                return Err(format!(
                    "No DSpine drafter in the library fits {target}. Download it from the model page, then load again."
                ));
            };
            dspine_fits(d, model)?;
            Ok(Some(("dspine", text(d.get("path")))))
        }
        Some(_) => {
            if !crate::drafters::stock_dflash2_target(model) {
                return Err(format!("The DFlash2 drafter is made for stock Qwen3.8-27B; {target} is not."));
            }
            let found = draft.or_else(|| library.iter().find(|m| crate::drafters::dflash2_head(m)));
            let Some(d) = found else {
                return Err(format!(
                    "No DFlash2 drafter in the library for {target}. Download it from the model page, then load again."
                ));
            };
            Ok(Some(("dflash2", text(d.get("path")))))
        }
        None => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lan_bind_needs_a_key() {
        for settings in [
            json!({ "port": 11500, "bind": "lan", "apiKey": "" }),
            json!({ "port": 11500, "bind": "lan", "apiKey": "   " }),
            json!({ "port": 11500, "bind": "lan" }),
        ] {
            assert_eq!(serve_config(&settings), Err(LAN_NEEDS_KEY.to_string()), "{settings}");
        }
    }

    #[test]
    fn lan_bind_with_a_key_serves_every_interface() {
        let s = json!({ "port": 11600, "bind": "lan", "apiKey": "k", "corsOrigins": "http://a.test, *, " });
        assert_eq!(
            serve_config(&s),
            Ok(json!({ "port": 11600, "host": "0.0.0.0", "apiKey": "k", "corsOrigins": ["http://a.test", "*"] }))
        );
    }

    const MIB: f64 = 1024.0 * 1024.0;

    #[test]
    fn overload_trips_when_the_load_pushes_free_memory_under_the_reserve() {
        let reserve = 500.0 * MIB;
        // Filled from 8 GiB free to 400 MiB: the load did it.
        assert!(overloaded(reserve, Some(8192.0 * MIB), Some(400.0 * MIB)));
        // Still above the reserve.
        assert!(!overloaded(reserve, Some(8192.0 * MIB), Some(600.0 * MIB)));
        // Already short before the load, and it has taken almost nothing yet.
        assert!(!overloaded(reserve, Some(450.0 * MIB), Some(420.0 * MIB)));
        // Already short, and the load keeps taking: it is stopped.
        assert!(overloaded(reserve, Some(450.0 * MIB), Some(300.0 * MIB)));
        // A reading that is not there never stops a load.
        assert!(!overloaded(reserve, None, Some(0.0)));
        assert!(!overloaded(reserve, Some(8192.0 * MIB), None));
    }

    #[test]
    fn bloomery_filling_the_card_is_its_plan_not_an_overload() {
        assert!(!guards_graphics_memory("bloomery"));
        for runtime in ["llama", "flyx", "mlx", "airllm", "basalt", "diffusion"] {
            assert!(guards_graphics_memory(runtime), "{runtime}");
        }
        // The load's graphics reading goes, so the guard cannot trip on the card.
        let before = Some(8192.0 * MIB).filter(|_| guards_graphics_memory("bloomery"));
        assert!(!overloaded(500.0 * MIB, before, Some(200.0 * MIB)));
    }

    #[test]
    fn emergency_floor_does_not_require_a_previous_sample_or_opt_in() {
        assert!(critical(Some(0.0)));
        assert!(critical(Some(SYSTEM_FLOOR - 1.0)));
        assert!(!critical(Some(SYSTEM_FLOOR)));
        assert!(!critical(None));
    }

    #[test]
    fn overload_message_names_the_memory_and_the_reserve() {
        assert_eq!(
            overload_message("Qwen3 8B", Overload::Graphics, 500.0 * MIB),
            "Stopped loading Qwen3 8B to keep 500 MB of graphics memory free. Try a shorter context or fewer GPU layers, or turn off overload protection in the model server settings."
        );
        assert!(overload_message("M", Overload::System, 1536.0 * MIB).contains("1.5 GB of system memory"));
        let commit = overload_message("M", Overload::Commit, 500.0 * MIB);
        assert!(commit.contains("page file") && commit.contains("500 MB left"), "{commit}");
        assert!(!commit.contains("fewer GPU layers"), "{commit}");
    }

    #[test]
    fn loopback_needs_no_key() {
        let s = json!({ "port": 11500, "bind": "local", "apiKey": "" });
        assert_eq!(serve_config(&s), Ok(json!({ "port": 11500, "host": "127.0.0.1", "corsOrigins": [] })));
        assert_eq!(serve_config(&json!({ "port": 11500 })).unwrap()["host"], "127.0.0.1");
    }
    #[test]
    fn a_load_names_the_drafter_its_arguments_start() {
        let a = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        // llama.cpp: plain n-gram lookup, the model's own MTP head, a draft model, the DFlash2 head, none.
        assert_eq!(drafter_of("llama", &a(&["-m", "x.gguf", "--spec-default"]), None, false, false), "ngram");
        assert_eq!(drafter_of("llama", &a(&["--spec-type", "draft-mtp,ngram-mod"]), None, false, false), "mtp");
        let draft = a(&["--spec-draft-model", "d.gguf", "--spec-type", "draft-mtp"]);
        assert_eq!(drafter_of("llama", &draft, None, false, false), "draft");
        assert_eq!(drafter_of("llama", &draft, None, true, false), "dflash2");
        assert_eq!(drafter_of("llama", &a(&["-m", "x.gguf"]), None, false, true), "none");
        // flyx names its own; MLX by its arguments.
        assert_eq!(drafter_of("flyx", &[], Some("dspine"), false, false), "dspine");
        assert_eq!(drafter_of("flyx", &[], None, false, false), "default");
        assert_eq!(drafter_of("flyx", &[], Some("dspine"), false, true), "none");
        assert_eq!(drafter_of("mlx-dflash2", &[], None, false, false), "dflash2");
        assert_eq!(drafter_of("mlx", &a(&["--draft-model", "d"]), None, false, false), "draft");
        assert_eq!(drafter_of("airllm", &[], None, false, false), "none");
    }
}
