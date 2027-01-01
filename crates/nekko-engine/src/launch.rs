//! How a model is launched: the `llama-server`, `sd-server` and
//! `mlx_lm.server` command lines, the companion files a load finds (or a chat
//! template it extracts), the sentence a dead server's log becomes, and the
//! image request stable-diffusion.cpp takes. Ports of the pure half of
//! `packages/host/src/engine/server.ts`, `diffusion.ts`'s `diffusionArgs`,
//! `mlx.ts`'s `mlxArgs`, `vc-runtime.ts`'s messages, the shared
//! `unsupportedLoadReason`, and the engine facade's image, memory and
//! endpoint helpers, held to them by `tests/golden/server.json`.

use crate::acquire::{companions_beside, image_companion_set_for, image_companion_status};
use crate::library::model_modality;
use nekko_tools::nodefs;
use nekko_tools::path::native as path;
use regress::Regex;
use serde_json::{Map, Value, json};
use std::collections::HashSet;
use std::sync::OnceLock;

fn re(pattern: &str, flags: &str) -> Regex {
    Regex::with_flags(pattern, flags).expect("a valid built-in pattern")
}

macro_rules! regex {
    ($p:expr, $f:expr) => {{
        static R: OnceLock<Regex> = OnceLock::new();
        R.get_or_init(|| re($p, $f))
    }};
}

fn test(r: &Regex, s: &str) -> bool {
    r.find(s).is_some()
}

fn text(v: Option<&Value>) -> String {
    v.map(nekko_js::display).unwrap_or_else(|| "undefined".into())
}

fn str_of<'a>(m: &'a Value, k: &str) -> Option<&'a str> {
    m.get(k).and_then(Value::as_str)
}

/// `x !== undefined`: the key is there, `null` included.
fn defined<'a>(m: &'a Value, k: &str) -> Option<&'a Value> {
    m.get(k)
}

/// JavaScript truthiness of a field.
fn truthy(m: &Value, k: &str) -> bool {
    nekko_js::truthy(m.get(k))
}

/* ------------------------------------------------------------- llama.cpp */

/// Files a model needs beside its weights (`ModelCompanions`).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Companions {
    pub mmproj: Option<String>,
    pub chat_template_file: Option<String>,
    pub draft_model: Option<String>,
    /// The draft file's GGUF architecture, which decides how it is used:
    /// a `dflash` drafter drafts a block at a time, anything else token by token.
    pub draft_arch: Option<String>,
}

/// llama.cpp's `--spec-type` for a draft file of this architecture. DFlash and
/// DFlash 2 share `draft-dflash`: the server tells them apart from the file.
/// Google's Gemma 4 drafter (`gemma4-assistant`) reads the target's own state,
/// so it runs only as `draft-mtp`: as `draft-simple` llama.cpp aborts on load
/// ("this graph requires a state embedding", b12658 and b12900).
pub fn draft_spec_type(arch: Option<&str>) -> &'static str {
    let arch = arch.unwrap_or_default().to_lowercase();
    if arch.contains("dflash") {
        "draft-dflash"
    } else if arch.ends_with("-assistant") {
        "draft-mtp"
    } else {
        "draft-simple"
    }
}

/// How many tokens a Gemma 4 assistant drafter drafts per step: 3 beat 6 on
/// prose and chat for Gemma 4 E4B QAT (RTX 5090, b12658, `runs/opt.json` in nekko-labs/nekko-bench).
pub const MTP_DRAFT_TOKENS: &str = "3";

/// How many tokens a DFlash drafter drafts per step, as its authors run it
/// (the model card's example); llama.cpp's own default of 3 suits small
/// token-by-token drafts and wastes most of a block drafter's block.
pub const DFLASH_DRAFT_TOKENS: &str = "7";

impl Companions {
    pub fn to_value(&self) -> Value {
        let mut m = Map::new();
        if let Some(p) = &self.mmproj {
            m.insert("mmproj".into(), json!(p));
        }
        if let Some(p) = &self.chat_template_file {
            m.insert("chatTemplateFile".into(), json!(p));
        }
        if let Some(p) = &self.draft_model {
            m.insert("draftModel".into(), json!(p));
        }
        Value::Object(m)
    }
}

/// The flags a `llama-server` build accepts, read from its `--help` (`probeFlags`),
/// plus each kind of speculation its `--spec-type` lists, as `--spec-type=<kind>`
/// (`--spec-type none,draft-simple,draft-mtp,...`), and each mode its
/// `--load-mode` lists below it, as `--load-mode=<mode>` (`- dio: use DirectIO ...`).
pub fn known_flags(help: &str) -> HashSet<String> {
    let mut known: HashSet<String> =
        regex!(r"--[a-z0-9][a-z0-9-]*", "").find_iter(help).map(|m| help[m.range()].to_string()).collect();
    let mut load_modes = false;
    for line in help.lines() {
        let trimmed = line.trim_start();
        if let Some(kinds) = trimmed.strip_prefix("--spec-type ") {
            let kinds = kinds.split_whitespace().next().unwrap_or_default();
            known.extend(kinds.split(',').filter(|k| !k.is_empty()).map(|k| format!("--spec-type={k}")));
        }
        if line.contains("--load-mode ") {
            load_modes = true;
        } else if load_modes && trimmed.starts_with("- ") {
            if let Some((mode, _)) = trimmed[2..].split_once(':') {
                known.insert(format!("--load-mode={}", mode.trim()));
            }
        } else if load_modes && line.starts_with('-') {
            load_modes = false;
        }
    }
    known
}

/// The share of the weights that are tables llama.cpp keeps on the CPU and reads
/// as it goes (Gemma 4's per-layer embeddings, n-gram tables), from the library
/// row's `weightLayout`.
fn table_share(model: &Value) -> f64 {
    model.pointer("/weightLayout/tableShare").and_then(Value::as_f64).filter(|s| s.is_finite()).unwrap_or(0.0)
}

/// How many multi-token-prediction (MTP) layers the model's GGUF carries
/// (`<arch>.nextn_predict_layers`, the library row's `mtpLayers`).
fn mtp_layers(model: &Value) -> f64 {
    model.get("mtpLayers").and_then(Value::as_f64).filter(|n| n.is_finite()).unwrap_or(0.0)
}

/// llama.cpp parses --lora as a CSV list. A single library selection must
/// never be interpreted as two files, or as a different, quoted path.
pub(crate) fn lora_args(path: &str, flags: &HashSet<String>) -> Result<[String; 2], String> {
    if !flags.contains("--lora") {
        return Err("This llama.cpp runtime does not support --lora. Install or update the managed runtime.".into());
    }
    if path.contains([',', '"', '\r', '\n', '\0']) {
        return Err(
            "This adapter path cannot be passed safely to llama.cpp. Move it to a path without commas or quotes."
                .into(),
        );
    }
    Ok(["--lora".into(), path.to_string()])
}

/// The KV cache type a load runs with on the installed engine: the one it
/// names, else the engine's default for its backend
/// (`capacity::engine_kv_default`: f16 on CUDA, q8_0 elsewhere).
pub fn effective_kv(params: &Value) -> String {
    effective_kv_for(params, crate::capacity::engine_backend().as_deref())
}

/// [`effective_kv`] on an engine of this backend. With Flash Attention
/// switched off, f16: llama.cpp refuses a quantized V cache without it.
pub fn effective_kv_for(params: &Value, backend: Option<&str>) -> String {
    match params.get("kvCacheDtype").and_then(Value::as_str).filter(|s| !s.is_empty()) {
        Some(named) => named.to_string(),
        None if params.get("flashAttention") == Some(&Value::Bool(false)) => "f16".into(),
        None => crate::capacity::engine_kv_default_for(backend).into(),
    }
}

/// The load places its own layers (`gpuLayers`, the CPU splits, the KV cache
/// in RAM), so [`build_args`] turns llama.cpp's `--fit` off.
pub fn explicit_placement(params: &Value) -> bool {
    defined(params, "gpuLayers").is_some()
        || ["cpuMoeLayers", "cpuFfnLayers"].iter().any(|k| defined(params, k).is_some())
        || params.get("kvOnGpu") == Some(&Value::Bool(false))
}

/// An explicit placement that puts every layer and the KV cache on the GPU:
/// with `--fit off`, nothing in llama.cpp lowers anything when it does not fit,
/// and on Windows the driver spills the rest to system memory (#4759).
pub fn explicit_whole_on_gpu(model: &Value, params: &Value) -> bool {
    let layers = nekko_js::to_number(model.get("layers"));
    explicit_placement(params)
        && defined(params, "gpuLayers").is_none_or(|g| layers > 0.0 && nekko_js::to_number(Some(g)) >= layers)
        && ["cpuMoeLayers", "cpuFfnLayers"].iter().all(|k| defined(params, k).is_none())
        && params.get("kvOnGpu") != Some(&Value::Bool(false))
}

/// The `llama-server` command line for one load (`buildArgs`), on an engine
/// of `backend` (`None` when not known: the backend-neutral defaults).
pub fn build_args(
    model: &Value,
    port: &str,
    params: &Value,
    companions: &Companions,
    supports: &dyn Fn(&str) -> bool,
    prompt_caching: bool,
    backend: Option<&str>,
) -> Vec<String> {
    let cuda = backend == Some("cuda");
    let mut args: Vec<String> = vec![
        "--model".into(),
        text(model.get("path")),
        "--alias".into(),
        text(model.get("id")),
        "--host".into(),
        "127.0.0.1".into(),
        "--port".into(),
        port.into(),
    ];
    fn push(args: &mut Vec<String>, a: &str, v: String) {
        args.push(a.into());
        args.push(v);
    }
    if let Some(p) = &companions.mmproj {
        push(&mut args, "--mmproj", p.clone());
    }
    if let Some(p) = &companions.chat_template_file {
        push(&mut args, "--chat-template-file", p.clone());
        args.push("--jinja".into());
    }
    let p = params;
    if truthy(p, "contextTokens") {
        push(&mut args, "--ctx-size", text(p.get("contextTokens")));
    }
    let layers = nekko_js::to_number(model.get("layers"));
    if let Some(g) = defined(p, "gpuLayers") {
        // `gpuLayers` counts the model's transformer blocks, so asking for all of
        // them is a full offload here. llama.cpp counts the output layer as one
        // more and keeps it on the CPU unless asked for more layers than there
        // are blocks: `-ngl 36` on a 36-block Qwen3-8B left it there and
        // prefilled at 1531 tok/s against 2762 with it on the GPU (M5 Max,
        // llama-bench b11224). 999 rather than the count plus one, so a model
        // whose GGUF counts its blocks differently still loads whole.
        let full = g.is_number() && layers > 0.0 && nekko_js::to_number(Some(g)) >= layers;
        push(&mut args, "--n-gpu-layers", if full { "999".into() } else { nekko_js::display(g) });
    }
    let first_layers = |n: f64| (0..n as u32).map(|i| i.to_string()).collect::<Vec<_>>().join("|");
    if let Some(n) = p.get("cpuMoeLayers").and_then(Value::as_f64).filter(|n| *n >= 1.0) {
        if n >= layers && supports("--cpu-moe") {
            args.push("--cpu-moe".into());
        } else if n < layers && supports("--n-cpu-moe") {
            push(&mut args, "--n-cpu-moe", nekko_js::number_to_string(n.floor()));
        } else if n >= layers || !layers.is_finite() {
            push(&mut args, "--override-tensor", r"\.ffn_(up|down|gate|gate_up)_(ch|)exps\.=CPU".into());
        } else {
            push(
                &mut args,
                "--override-tensor",
                format!(r"blk\.({})\.ffn_(up|down|gate|gate_up)_(ch|)exps\.=CPU", first_layers(n)),
            );
        }
    }
    if let Some(n) = p.get("cpuFfnLayers").and_then(Value::as_f64).filter(|n| *n >= 1.0) {
        if supports("--n-cpu-ffn") {
            push(&mut args, "--n-cpu-ffn", nekko_js::number_to_string(n.floor()));
        } else {
            push(
                &mut args,
                "--override-tensor",
                format!(r"blk\.({})\.ffn_(up|down|gate|gate_up)\.=CPU", first_layers(n.min(layers))),
            );
        }
    }
    if let Some(mib) = p.get("moeCacheMiB").and_then(Value::as_f64).filter(|n| *n >= 1.0)
        && supports("--moe-cache-mib")
    {
        push(&mut args, "--moe-cache-mib", nekko_js::number_to_string(mib.floor()));
    }
    if p.get("kvOnGpu") == Some(&Value::Bool(false)) {
        args.push("--no-kv-offload".into());
    }
    if let Some(lazy) = p.get("lazyTables").and_then(Value::as_bool)
        && supports("--lazy-mode")
    {
        push(&mut args, "--lazy-mode", if lazy { "on" } else { "off" }.into());
    }
    // Placement we solved ourselves is passed as is: llama.cpp's `--fit`
    // (on by default) would otherwise re-place tensors behind the meter.
    let explicit = explicit_placement(p);
    if explicit && supports("--fit") {
        push(&mut args, "--fit", "off".into());
    }
    // llama-server's automatic default can admit four sequences. Match the
    // planner and UI even when a single session isn't saved explicitly.
    let slots = p.get("parallelSlots").and_then(Value::as_f64).unwrap_or(1.0).clamp(1.0, 64.0).floor();
    push(&mut args, "--parallel", nekko_js::number_to_string(slots));
    if slots > 1.0 {
        // One shared pool any session can grow into, each capped at its share.
        if supports("--kv-unified") {
            args.push("--kv-unified".into());
            if truthy(p, "contextTokens") && supports("--kv-unified-per-slot") {
                let per = (nekko_js::to_number(p.get("contextTokens")) / slots).floor();
                push(&mut args, "--kv-unified-per-slot", nekko_js::number_to_string(per));
            }
        }
    }
    for (k, flag) in [
        ("batchSize", "--batch-size"),
        ("ubatchSize", "--ubatch-size"),
        ("threads", "--threads"),
        ("threadsBatch", "--threads-batch"),
    ] {
        if truthy(p, k) {
            push(&mut args, flag, text(p.get(k)));
        }
    }
    if cuda && !truthy(p, "batchSize") && !truthy(p, "ubatchSize") {
        let n = nekko_js::number_to_string(crate::capacity::engine_ubatch_for(backend));
        push(&mut args, "--batch-size", n.clone());
        push(&mut args, "--ubatch-size", n);
    }
    let kv = effective_kv_for(p, backend);
    if kv != "f16" {
        push(&mut args, "--cache-type-k", kv.clone());
        push(&mut args, "--cache-type-v", kv);
    }
    if defined(p, "flashAttention").is_some() {
        push(&mut args, "--flash-attn", if truthy(p, "flashAttention") { "on".into() } else { "off".into() });
    }
    let whole_on_gpu = !explicit || explicit_whole_on_gpu(model, p);
    let mmap_off = p.get("mmap") == Some(&Value::Bool(false));
    // A model wholly on an NVIDIA GPU is read once, into the GPU. The default load
    // maps the file and keeps it resident anyway; direct I/O does not: Qwen3.8-27B
    // went from 15.6 to 1.6 GB of RAM and loaded in 4 s instead of 8 (RTX 5090,
    // b12658, #3875). Not when the model keeps tables on the CPU (Gemma 4's
    // per-layer embeddings, read from the mapping as it runs: direct I/O only
    // commits them twice), and not when mmap or mlock is chosen.
    let direct_io = cuda
        && whole_on_gpu
        && table_share(model) == 0.0
        && defined(p, "mmap").is_none()
        && !truthy(p, "mlock")
        && defined(p, "lazyTables").is_none()
        && supports("--load-mode=dio");
    if supports("--load-mode") {
        let mode = if mmap_off {
            Some("none")
        } else if truthy(p, "mlock") {
            Some("mmap+mlock")
        } else if direct_io {
            Some("dio")
        } else {
            None
        };
        if let Some(mode) = mode {
            push(&mut args, "--load-mode", mode.into());
        }
    } else {
        if mmap_off {
            args.push("--no-mmap".into());
        }
        if truthy(p, "mlock") {
            args.push("--mlock".into());
        }
    }
    if truthy(p, "ropeFreqBase") {
        push(&mut args, "--rope-freq-base", text(p.get("ropeFreqBase")));
    }
    if truthy(p, "ropeFreqScale") {
        push(&mut args, "--rope-freq-scale", text(p.get("ropeFreqScale")));
    }
    if let Some(seed) = defined(p, "seed") {
        push(&mut args, "--seed", nekko_js::display(seed));
    }
    // Embedding models answer /v1/embeddings only in embedding mode.
    let embedding = str_of(model, "architecture").is_some_and(|a| !a.is_empty() && test(regex!("bert|embed", "i"), a));
    if embedding {
        args.push("--embedding".into());
        return args;
    }
    if supports("--cache-reuse") {
        args.push("--cache-reuse".into());
        args.push(if prompt_caching { "256" } else { "0" }.into());
    }
    if !prompt_caching && supports("--cache-ram") {
        args.push("--cache-ram".into());
        args.push("0".into());
    }
    if supports("--no-cache-idle-slots") {
        args.push("--no-cache-idle-slots".into());
    }
    // The model's own MTP head drafts for it, with the n-gram drafter
    // `--spec-default` would add (same sizes) on top for repetitive text:
    // decode 71 -> 114 tok/s on Qwen3.8-27B, RTX 5090, b12658 (#3825). CUDA only so
    // far, with the whole model on the GPU (its draft context needs about a
    // gigabyte more), and never beside a draft model.
    let mtp = cuda
        && whole_on_gpu
        && mtp_layers(model) >= 1.0
        && companions.draft_model.is_none()
        && supports("--spec-type=draft-mtp")
        && supports("--spec-type=ngram-mod");
    let draft_kind = draft_spec_type(companions.draft_arch.as_deref());
    if p.get("speculative") != Some(&Value::Bool(false)) && mtp {
        push(&mut args, "--spec-type", "draft-mtp,ngram-mod".into());
    } else if p.get("speculative") != Some(&Value::Bool(false))
        && draft_kind == "draft-mtp"
        && let Some(draft) = &companions.draft_model
        && supports("--spec-draft-model")
        && supports("--spec-type=draft-mtp")
    {
        // A drafter that reads the target's state, with the n-gram drafter
        // beside it on CUDA: Gemma 4 E4B QAT +45% prose, +23% chat, +26% code
        // edit over the plain n-gram default (RTX 5090, b12658).
        let kinds = if cuda && supports("--spec-type=ngram-mod") { "draft-mtp,ngram-mod" } else { "draft-mtp" };
        for a in ["--spec-draft-model", draft, "--spec-draft-ngl", "all", "--spec-type", kinds] {
            args.push(a.into());
        }
        if supports("--spec-draft-n-max") {
            push(&mut args, "--spec-draft-n-max", MTP_DRAFT_TOKENS.into());
        }
    } else if p.get("speculative") != Some(&Value::Bool(false)) && supports("--spec-default") {
        args.push("--spec-default".into());
        // A state-reading drafter this build cannot run as one is left off:
        // as `draft-simple` it would crash the engine.
        if let Some(draft) = &companions.draft_model
            && supports("--spec-draft-model")
            && draft_kind != "draft-mtp"
        {
            let kind = draft_kind;
            for a in ["--spec-draft-model", draft, "--spec-draft-ngl", "all", "--spec-type", kind] {
                args.push(a.into());
            }
            if kind == "draft-dflash" && supports("--spec-draft-n-max") {
                args.push("--spec-draft-n-max".into());
                args.push(DFLASH_DRAFT_TOKENS.into());
            }
        }
    }
    args
}

/// The most a reply may run when a request names no limit, for servers whose
/// own default would cut replies short (`mlx_lm.server` 512 tokens,
/// `mlx_vlm.server` 2048): the load's context, else the model's, else 128K.
/// No reply outgrows its context, so in practice this is no limit (llama.cpp's
/// own default is none).
pub fn output_ceiling(model: &Value, params: &Value) -> u64 {
    params
        .get("contextTokens")
        .and_then(Value::as_f64)
        .or_else(|| model.get("maxContext").and_then(Value::as_f64))
        .filter(|n| n.is_finite() && *n >= 1.0)
        .map_or(DEFAULT_OUTPUT_CEILING, |n| n as u64)
}

/// [`output_ceiling`] when neither the load nor the model names a context.
const DEFAULT_OUTPUT_CEILING: u64 = 131_072;

/// `mlx_lm.server`'s arguments for one load (`mlxArgs`).
pub fn mlx_args(model: &Value, port: &str, params: &Value, draft: Option<&str>) -> Vec<String> {
    let mut args = vec![
        "--model".into(),
        text(model.get("path")),
        "--host".into(),
        "127.0.0.1".into(),
        "--port".into(),
        port.to_string(),
        "--max-tokens".into(),
        output_ceiling(model, params).to_string(),
    ];
    if let Some(d) = draft.filter(|d| !d.is_empty())
        && params.get("speculative") != Some(&Value::Bool(false))
    {
        for a in ["--draft-model", d, "--num-draft-tokens", "3"] {
            args.push(a.into());
        }
    }
    args
}

/// The AirLLM server script's arguments for one load: `script` runs in
/// AirLLM's Python, `layers` is this model's split-layer folder.
pub fn airllm_args(model: &Value, port: &str, params: &Value, script: &str, layers: &str) -> Vec<String> {
    let compression = airllm_compression(params);
    let context = params
        .get("contextTokens")
        .and_then(Value::as_f64)
        .or_else(|| model.get("maxContext").and_then(Value::as_f64).map(|m| m.min(AIRLLM_DEFAULT_CONTEXT)))
        .unwrap_or(AIRLLM_DEFAULT_CONTEXT);
    [script, "--model", &text(model.get("path")), "--host", "127.0.0.1", "--port", port, "--layers", layers]
        .into_iter()
        .map(str::to_string)
        .chain(["--compression".into(), compression.into(), "--context".into(), format!("{}", context as u64)])
        .collect()
}

/// AirLLM's prompt window when none is set: every token re-reads the model, so long prompts cost little extra.
const AIRLLM_DEFAULT_CONTEXT: f64 = 8192.0;

/// `airllmCompression`: `none`, `8bit` or `4bit`.
pub fn airllm_compression(params: &Value) -> &'static str {
    match params.get("airllmCompression").and_then(Value::as_str) {
        Some("4bit") => "4bit",
        Some("8bit") => "8bit",
        _ => "none",
    }
}

/// `mlx_vlm.server` (mlx-vlm 0.8.1): DFlash2 uses the DFlash round loop,
/// and the draft config supplies the block size (not MLX-LM's token count).
pub(crate) fn mlx_dflash2_args(target: &str, port: &str, draft: &str, max_tokens: u64) -> Vec<String> {
    ["--model", target, "--host", "127.0.0.1", "--port", port, "--draft-model", draft, "--draft-kind", "dflash"]
        .into_iter()
        .map(str::to_string)
        .chain(["--max-tokens".into(), max_tokens.to_string()])
        .collect()
}

/// The flyx inference server's command line for one load (`flyxArgs`).
/// `drafter` is `("dspine" | "dflash2", path)` when a block drafter is available.
pub(crate) fn flyx_args(model: &Value, port: &str, params: &Value, drafter: Option<(&str, &str)>) -> Vec<String> {
    let mut args = vec![
        "serve".into(),
        text(model.get("path")),
        "--host".into(),
        "127.0.0.1".into(),
        "--port".into(),
        port.into(),
    ];
    if let Some(ctx) = params.get("contextTokens").and_then(Value::as_f64).filter(|c| c.is_finite() && *c >= 1.0) {
        args.push("--ctx".into());
        args.push((ctx as u64).to_string());
    }
    args.push("--sessions".into());
    args.push("1".into());
    args.push("--name".into());
    args.push(text(model.get("id")));
    args.push("--no-browser".into());
    if params["speculative"] == false {
        args.push("--no-spec".into());
    } else if let Some((kind, path)) = drafter {
        for a in ["--drafter", kind, "--drafter-file", path] {
            args.push(a.into());
        }
    }
    args
}

/// Bloomery's command line for one load (`bloomeryArgs`). The file's
/// architecture picks Bloomery's own server for it; the placement across the
/// card, RAM and disk is Bloomery's. Only the flags every one of its servers
/// takes are passed. The context is always named: with none, Bloomery sizes
/// one up to 262,144 tokens, which its Windows build fails to map (seen on an
/// RTX 5090, 0.4.6).
pub(crate) fn bloomery_args(model: &Value, port: &str, context: f64) -> Vec<String> {
    vec![
        "-m".into(),
        text(model.get("path")),
        "--host".into(),
        "127.0.0.1".into(),
        "--port".into(),
        port.into(),
        "--ctx-size".into(),
        (context.max(1.0) as u64).to_string(),
    ]
}

/* ------------------------------------------------------------ companions */

fn exists(p: &str) -> bool {
    std::fs::metadata(p).is_ok()
}

fn names_in(dir: &str) -> Option<Vec<String>> {
    nodefs::read_dir(dir).ok().map(|e| e.into_iter().map(|e| e.name).collect())
}

/// The files a model needs beside its weights, at load time
/// (`resolveCompanions`); `Err` for a split model missing a shard.
pub fn resolve_companions(
    model: &Value,
    work_dir: Option<&str>,
    companions_dir: Option<&str>,
) -> Result<Companions, String> {
    let model_path = text(model.get("path"));
    let dir = path::dirname(&model_path);
    let file = path::basename(&model_path);
    let shard = regex!(r"-00001-of-(\d{5})\.gguf$", "i");
    if let Some(m) = shard.find(&file) {
        let digits = file[m.group(1).expect("captured")].to_string();
        let total = nekko_js::string_to_number(&digits) as u32;
        for n in 2..=total {
            let part = format!("{}-{n:05}-of-{digits}.gguf", &file[..m.start()]);
            if !exists(&path::join(&[&dir, &part])) {
                return Err(format!(
                    "{} is split into {total} files and {part} is missing. Re-download it so every piece lands.",
                    text(model.get("name"))
                ));
            }
        }
    }
    let Some(entries) = names_in(&dir) else { return Ok(Companions::default()) };
    let fetched: Vec<String> = companions_dir.and_then(names_in).unwrap_or_default();
    let is_mmproj = |e: &String| test(regex!("mmproj", "i"), e) && e.to_lowercase().ends_with(".gguf");
    let is_jinja = |e: &String| e.to_lowercase().ends_with(".jinja");
    let is_template = |e: &String| test(regex!(r"chat[-_]?template.*\.jinja$", "i"), e);

    let mut out = Companions::default();
    if let Some(p) = entries.iter().find(|e| is_mmproj(e)) {
        out.mmproj = Some(path::join(&[&dir, p]));
    } else if let (Some(p), Some(cd)) = (fetched.iter().find(|e| is_mmproj(e)), companions_dir) {
        out.mmproj = Some(path::join(&[cd, p]));
    }
    let local = entries.iter().find(|e| is_template(e)).or_else(|| entries.iter().find(|e| is_jinja(e)));
    let remote = fetched.iter().find(|e| is_template(e)).or_else(|| fetched.iter().find(|e| is_jinja(e)));
    if let Some(l) = local {
        out.chat_template_file = Some(path::join(&[&dir, l]));
    } else if let (Some(r), Some(cd)) = (remote, companions_dir) {
        out.chat_template_file = Some(path::join(&[cd, r]));
    } else if let Some(wd) = work_dir {
        out.chat_template_file = extract_template(&dir, &entries, &file, wd)
            .or_else(|| companions_dir.and_then(|cd| extract_template(cd, &fetched, &file, wd)));
    }
    Ok(out)
}

/// `chat_template` out of a repo's JSON config into a `.jinja` file (`extractTemplate`).
fn extract_template(dir: &str, entries: &[String], model_file: &str, work_dir: &str) -> Option<String> {
    for name in ["chat_template.json", "chat-template.json", "tokenizer_config.json"] {
        if !entries.iter().any(|e| e.to_lowercase() == name) {
            continue;
        }
        let Ok(bytes) = std::fs::read(path::join(&[dir, name])) else { continue };
        let Ok(parsed) = serde_json::from_str::<Value>(&String::from_utf8_lossy(&bytes)) else { continue };
        let template = match parsed.get("chat_template") {
            Some(Value::String(s)) => Some(s.clone()),
            Some(Value::Array(a)) => {
                a.iter().find_map(|t| t.get("template").and_then(Value::as_str).map(str::to_string))
            }
            _ => None,
        };
        let Some(template) = template.filter(|t| !t.is_empty()) else { continue };
        let stem = match regex!(r"\.gguf$", "i").find(model_file) {
            Some(m) => &model_file[..m.start()],
            None => model_file,
        };
        let dest = path::join(&[work_dir, &format!("{stem}.chat_template.jinja")]);
        if nodefs::mkdir_p(&path::dirname(&dest)).is_err() || std::fs::write(&dest, template).is_err() {
            continue;
        }
        return Some(dest);
    }
    None
}

/* ------------------------------------------------------ stable-diffusion */

/// The preset keys that name a companion file here. A phone may set none of them
/// (`presetPathKeys` in nekko-remote's `phone-access.json`).
pub const ROLES: [&str; 7] = ["clip_l", "clip_g", "t5xxl", "vae", "llm", "taesd", "llm_vision"];

/// `sd-server`'s arguments for one image model (`diffusionArgs`).
pub fn diffusion_args(
    model: &Value,
    port: &str,
    owned: Option<&str>,
    shared: Option<&str>,
) -> Result<Vec<String>, String> {
    let preset = model
        .get("preset")
        .and_then(|p| p.get("diffusion"))
        .filter(|d| !d.is_null())
        .cloned()
        .unwrap_or_else(|| json!({}));
    let mut paths: Map<String, Value> = Map::new();
    let beside = companions_beside(model, &owned.map(|o| vec![o.to_string()]).unwrap_or_default());
    let family = image_companion_set_for(model);
    let manual = family.as_ref().filter(|f| f["manualSetup"] == true);
    let decoder_choice = family.as_ref().is_some_and(|f| {
        f["files"].as_array().is_some_and(|files| files.iter().any(|f| f.get("licenseUrl").is_some()))
    });
    if let Some(set) = manual {
        let status = image_companion_status(model, "", &beside, false);
        let missing = crate::acquire::missing_manual_image_files(&status);
        if !missing.is_empty() {
            return Err(crate::acquire::manual_image_setup_message(set, &missing));
        }
    } else if shared.is_some() || decoder_choice {
        let status = image_companion_status(
            model,
            shared.unwrap_or_default(),
            &if decoder_choice { beside.clone() } else { Map::new() },
            false,
        );
        for f in status.get("files").and_then(Value::as_array).into_iter().flatten() {
            if let Some(p) = f.get("path").filter(|p| nekko_js::truthy(Some(p))) {
                let role = if f.get("usingFallback") == Some(&Value::Bool(true)) {
                    "taesd".to_string()
                } else {
                    text(f.get("role"))
                };
                paths.insert(role, p.clone());
            }
        }
    }
    let resolved = |r: &str| decoder_choice && matches!(r, "llm" | "vae" | "taesd");
    for (k, v) in beside {
        if !resolved(&k) {
            paths.insert(k, v);
        }
    }
    for r in ROLES.into_iter().filter(|r| !resolved(r)) {
        if let Some(v) = preset.get(r).filter(|v| v.as_str().is_some_and(|s| !s.is_empty())) {
            paths.insert(r.into(), v.clone());
        }
    }
    let standalone_off = preset.get("standalone") == Some(&Value::Bool(false));
    let mut args = vec![
        if standalone_off { "--model" } else { "--diffusion-model" }.to_string(),
        text(model.get("path")),
        "--listen-ip".into(),
        "127.0.0.1".into(),
        "--listen-port".into(),
        port.to_string(),
    ];
    if let Some(family) = family.as_ref().filter(|_| manual.is_none()) {
        let has = |r: &str| paths.get(r).is_some_and(|v| nekko_js::truthy(Some(v)));
        let missing: Vec<String> = family["files"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|f| text(f.get("role")))
            .filter(|r| !(standalone_off && r == "vae"))
            .filter(|r| !(has(r) || (r == "vae" && has("taesd"))))
            .collect();
        if !missing.is_empty() {
            return Err(format!(
                "{} ({}) is missing {}. Download them from its image panel, or set their paths in image settings.",
                text(model.get("name")),
                text(family.get("label")),
                missing.join(", ")
            ));
        }
    }
    for key in ROLES {
        let Some(p) = paths.get(key).filter(|v| nekko_js::truthy(Some(v))).map(nekko_js::display) else { continue };
        if !std::fs::metadata(&p).is_ok_and(|m| m.is_file()) {
            return Err(format!("The {key} companion file does not exist: {p}"));
        }
        args.push(format!("--{key}"));
        args.push(p);
    }
    // A family's own switches (sampler, flow shift, model args); sd-server takes
    // them as its default generation settings.
    for a in family.as_ref().and_then(|f| f["launchArgs"].as_array()).into_iter().flatten() {
        args.push(text(Some(a)));
    }
    if truthy(&preset, "offloadToCpu") {
        args.push("--offload-to-cpu".into());
    }
    if truthy(&preset, "clipOnCpu") {
        args.push("--clip-on-cpu".into());
    }
    Ok(args)
}

/* ---------------------------------------------------------------- reasons */

/// Why a model cannot be loaded here (`unsupportedLoadReason`).
pub fn unsupported_load_reason(model: &Value) -> Option<String> {
    let name = model.get("name").filter(|n| !n.is_null()).map(nekko_js::display).unwrap_or_else(|| "This model".into());
    if crate::library::dependent_weights(model) {
        return Some(format!(
            "{name} contains dependent adapter weights. It requires a compatible base model and cannot run on its own."
        ));
    }
    if str_of(model, "format") == Some("safetensors") && str_of(model, "modality") != Some("draft") {
        return (!truthy(model, "airllmRunnable")).then(|| {
            model.get("airllmNote").filter(|n| n.is_string()).map(nekko_js::display).unwrap_or_else(|| {
                format!("{name} needs AirLLM, which runs on an NVIDIA GPU (Windows or Linux) or an Apple Silicon Mac.")
            })
        });
    }
    if str_of(model, "format") == Some("mlx") && str_of(model, "modality") != Some("draft") {
        return (!truthy(model, "mlxRunnable"))
            .then(|| format!("{name} is an MLX model, which runs on Apple Silicon Macs only."));
    }
    let modality = match model.get("modality").filter(|m| !m.is_null()) {
        Some(m) => nekko_js::display(m),
        None => model_modality(
            str_of(model, "architecture"),
            str_of(model, "name"),
            truthy(model, "hasProjector"),
            model.get("readable"),
        )
        .to_string(),
    };
    match modality.as_str() {
        "image" => Some(format!(
            "{name} is an image-generation model. The llama.cpp engine cannot serve it; it runs in stable-diffusion.cpp (the runtime LM Studio uses for image models)."
        )),
        "audio" => Some(format!(
            "{name} is a speech-recognition model, which llama.cpp cannot serve. It needs a speech engine such as whisper.cpp or parakeet.cpp."
        )),
        "draft" => Some(format!(
            "{name} is a speculative-decoding draft model. It can only run attached to its full model, not on its own."
        )),
        "unknown" => Some(format!(
            "{name} is not a readable GGUF{}, so the engine cannot serve it.",
            if model.get("readable") == Some(&Value::Bool(false)) {
                " (it may be an older GGML-format file)"
            } else {
                ""
            }
        )),
        _ => None,
    }
}

/// Whether an exit message says the process could not find a DLL (`isMissingDllExit`).
pub fn is_missing_dll_exit(message: Option<&str>) -> bool {
    message.is_some_and(|m| test(regex!(r"(?:-1073741515|3221225781|0xc0000135)\b", "i"), m))
}

/// What to tell a person whose engine died that way (`missingDllMessage`).
pub fn missing_dll_message(what: &str) -> String {
    format!(
        "{what} couldn't start because Windows is missing the Microsoft Visual C++ Runtime. Reinstall Nekko Agent, or install the runtime from https://aka.ms/vs/17/release/vc_redist.x64.exe (a 25 MB installer from Microsoft; you do not need Visual Studio)."
    )
}

/// The shared library Linux could not find when it tried to start a program:
/// the program never ran, so its output says nothing about a model.
pub fn missing_library(output: &str) -> Option<&str> {
    let rest = output.split_once("error while loading shared libraries: ")?.1;
    let lib = rest.split([':', '\n', ' ']).next()?;
    (!lib.is_empty()).then_some(lib)
}

/// A dead `llama-server`'s last output as a sentence that names the fix (`explainLoadError`).
pub fn explain_load_error(log: &[String]) -> String {
    let text = log.join("\n");
    if let Some(lib) = missing_library(&text) {
        // The one a slim container or minimal install lacks.
        let how = if lib == "libgomp.so.1" { " (Debian and Ubuntu: apt-get install libgomp1)" } else { "" };
        return format!(
            "The engine can't start because this system has no {lib}. Install the package that has it{how}, then try again."
        );
    }
    let t = |p: &'static str| -> &'static Regex {
        // Each pattern compiled once, keyed by its text.
        static CACHE: OnceLock<std::sync::Mutex<std::collections::HashMap<&'static str, &'static Regex>>> =
            OnceLock::new();
        let cache = CACHE.get_or_init(Default::default);
        let mut c = cache.lock().unwrap();
        c.entry(p).or_insert_with(|| Box::leak(Box::new(re(p, "i"))))
    };
    if test(t(r"unknown (model )?arch|unsupported (model|arch)"), &text) {
        return "This engine build doesn't know this model's architecture. Update the engine under Models → Server, then try again.".into();
    }
    // A model newer than the engine can carry an architecture the build knows
    // and a tokenizer it does not (Qwen4 on b12658: `unknown pre-tokenizer type: 'qwen4'`).
    if test(t(r"unknown (pre-?)?tokenizer|unsupported (pre-?)?tokenizer"), &text) {
        return "This engine build doesn't know this model's tokenizer, so the model is newer than the engine. Update the engine under Models → Server, then try again.".into();
    }
    if test(t(r"bad magic|invalid magic|not a (valid )?gguf|gguf.*(version|format)|unsupported format"), &text) {
        return "The file isn't a GGUF this engine can read (it may be an older GGML-format model, or a different file type renamed .gguf).".into();
    }
    if test(t(r"mmproj|projector|clip model|clip_model"), &text) {
        return "This is a vision model and its projector file (mmproj-*.gguf) is missing next to the model. Fetch it from the model row, or re-download the model so the companion files come with it.".into();
    }
    if test(t(r"chat.?template|template.*not.*(supported|found)"), &text) {
        return "The model needs a chat template file and none was found. Re-download it (the template downloads with the model now) or pick a different build.".into();
    }
    if test(
        t(r"missing (required )?tensor|tensor .*missing|wrong number of tensors|check_tensor|unexpected tensor"),
        &text,
    ) {
        return "The file doesn't match what llama.cpp expects (a tensor is missing or unexpected). Re-download it, or pick a different build of the model.".into();
    }
    if test(
        t(
            r"out of memory|failed to allocate|insufficient|bad_alloc|CUDA_ERROR_OUT_OF_MEMORY|not enough (free )?memory",
        ),
        &text,
    ) {
        return "Not enough memory to load it. Lower the context size or GPU layers in the model's settings, or unload something else first.".into();
    }
    let group1 = |r: &Regex| r.find(&text).and_then(|m| m.group(1)).map(|g| text[g].to_string());
    // Open, read or missing only: llama-server ends every failed load with
    // `failed to load model '<the model>'`, whatever the cause, and that file is there.
    let missing = group1(t(r#"(?:failed|unable|cannot|could not|error)[^\n]*(?:open|read|missing)[^\n'"`]*['"`]([^'"`\n]+\.(?:gguf|jinja|json|model|txt))['"`]"#))
        .or_else(|| group1(t(r#"(?:llama_model_load|error)[^\n]*(?:open|file)[^\n'"`]*['"`]([^'"`\n]+)['"`]"#)));
    let name = missing.map(|m| path::basename(nekko_js::trim(&m))).unwrap_or_default();
    if !name.is_empty() && name != "." {
        return format!(
            "A file the model needs is missing or unreadable: {name}. Re-download the model so its companion files come with it."
        );
    }
    let err_line = log.iter().find(|l| {
        test(t(r"error loading model|failed to load|unable to load|missing tensor|create_model"), l)
            && !test(t(r"cleaning up|exiting due to"), l)
    });
    if let Some(line) = err_line {
        let strip = |s: &str, p: &'static str| match t(p).find(s) {
            Some(m) => format!("{}{}", &s[..m.start()], &s[m.end()..]),
            None => s.to_string(),
        };
        let cleaned = strip(line, r"^[\d.\s]*(?:I|W|E)\s+\S+:\s*");
        let cleaned = strip(&cleaned, r"^llama_model_load[^:]*:\s*");
        let cleaned = strip(&cleaned, r"^error loading model[:\s]*");
        let cleaned = nekko_js::trim(&cleaned).to_string();
        if cleaned.encode_utf16().count() > 8 {
            let mut chars = cleaned.chars();
            let first = chars.next().map(|c| c.to_uppercase().collect::<String>()).unwrap_or_default();
            return format!("{first}{}", chars.as_str());
        }
    }
    let noise = t(r"cleaning up before exit|exiting due to|operator\(\)");
    let substantive: Vec<&String> = log.iter().filter(|l| !test(noise, l) && !nekko_js::trim(l).is_empty()).collect();
    let pool: Vec<&String> = if substantive.is_empty() { log.iter().collect() } else { substantive };
    pool[pool.len().saturating_sub(2)..].iter().map(|s| s.as_str()).collect::<Vec<_>>().join(" ")
}

/* ----------------------------------------------------- the engine facade */

/// One image request as stable-diffusion.cpp's server takes it, or why it is
/// refused (`imageGenerationBody`).
/// At most this many pictures to edit from, as the Photo composer allows.
pub const MAX_REF_IMAGES: usize = 4;
/// Their data URLs together, under the engine router's 25 MB request limit.
const MAX_REF_BYTES: usize = 20 * 1024 * 1024;
const REF_PROBLEM: &str = "Attach up to 4 pictures to edit, each a PNG, JPEG or WebP image, 20 MB in all.";

pub fn image_generation_body(request: &Value) -> Result<String, String> {
    let problem = || {
        "Use a prompt, dimensions from 256 to 2048 in multiples of 64, 1 to 100 steps and CFG from 0 to 30.".to_string()
    };
    // A destructuring default applies to `undefined` only.
    let or = |k: &str, d: Value| request.get(k).cloned().unwrap_or(d);
    let (steps, cfg, seed) = (or("steps", json!(28)), or("cfgScale", json!(4.5)), or("seed", json!(-1)));
    let int = |v: &Value| v.as_f64().is_some_and(|f| f.is_finite() && f.fract() == 0.0);
    let prompt = request.get("prompt").and_then(Value::as_str);
    let dims_ok = ["width", "height"].iter().all(|k| {
        request.get(*k).is_some_and(|v| {
            int(v) && (256.0..=2048.0).contains(&v.as_f64().unwrap()) && v.as_f64().unwrap() % 64.0 == 0.0
        })
    });
    let ok = prompt.is_some_and(|p| !nekko_js::trim(p).is_empty() && p.encode_utf16().count() <= 20_000)
        && dims_ok
        && int(&steps)
        && (1.0..=100.0).contains(&steps.as_f64().unwrap_or(0.0))
        && cfg.as_f64().is_some_and(|c| c.is_finite() && (0.0..=30.0).contains(&c))
        && int(&seed)
        && seed.as_f64().is_some_and(|s| s.abs() <= 9_007_199_254_740_991.0 && s >= -1.0);
    if !ok {
        return Err(problem());
    }
    // Pictures to edit: sd.cpp's reference images, as data URLs (`ref_images`).
    let refs: Vec<Value> = match request.get("refImages") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(list)) => list.clone(),
        Some(_) => return Err(REF_PROBLEM.into()),
    };
    let ref_ok = refs.len() <= MAX_REF_IMAGES
        && refs.iter().all(|r| r.as_str().is_some_and(|s| s.starts_with("data:image/") && s.contains(";base64,")))
        && refs.iter().filter_map(Value::as_str).map(str::len).sum::<usize>() <= MAX_REF_BYTES;
    if !ref_ok {
        return Err(REF_PROBLEM.into());
    }
    let mut native =
        json!({ "sample_params": { "sample_steps": steps, "guidance": { "txt_cfg": cfg } }, "seed": seed });
    if !refs.is_empty() {
        native["ref_images"] = Value::Array(refs);
    }
    let extra = nekko_js::stringify(&native);
    let mut body = Map::new();
    if let Some(m) = request.get("modelId") {
        body.insert("model".into(), m.clone());
    }
    let prompt = format!("{}\n<sd_cpp_extra_args>{extra}</sd_cpp_extra_args>", prompt.unwrap_or_default());
    body.insert("prompt".into(), json!(prompt));
    body.insert("size".into(), json!(format!("{}x{}", text(request.get("width")), text(request.get("height")))));
    body.insert("n".into(), json!(1));
    body.insert("output_format".into(), json!("png"));
    Ok(nekko_js::stringify(&Value::Object(body)))
}

const CLIP_PROBLEM: &str = "A clip is 1 to 121 frames in steps of 4 (1, 5, 9 ... 121) at 1 to 60 frames a second.";

/// A short clip's pixel count: about sd.cpp's documented 832x480 for Wan.
const CLIP_AREA: f64 = 832.0 * 480.0;
/// Frames and playback rate when the request names none: sd.cpp's Wan example (about 2 s).
const CLIP_FRAMES: u64 = 33;
const CLIP_FPS: u64 = 16;

/// A clip's size: the requested shape at about [`CLIP_AREA`], in multiples of 32 from 256 to 1280.
pub fn clip_size(width: f64, height: f64) -> (u64, u64) {
    let ratio = if width > 0.0 && height > 0.0 { width / height } else { 832.0 / 480.0 };
    let snap = |n: f64| ((n / 32.0).round() * 32.0).clamp(256.0, 1280.0) as u64;
    (snap((CLIP_AREA * ratio).sqrt()), snap((CLIP_AREA / ratio).sqrt()))
}

/// `POST /sdcpp/v1/vid_gen`'s body for one clip (sd.cpp's native schema).
///
/// The request is an image request (`image_generation_body`'s fields) plus
/// optional `videoFrames` (1-121) and `fps` (1-60); a first picture to start
/// from comes as `refImages[0]` and goes as `init_image`. The clip comes back
/// as an animated WebP, which any image element plays: WebM needs an sd-server
/// built with it, and fails the request otherwise.
pub fn video_generation_body(request: &Value) -> Result<String, String> {
    // The image checks cover the prompt, steps, CFG, seed and pictures.
    let checked: Value = serde_json::from_str(&image_generation_body(request)?).map_err(|e| e.to_string())?;
    let prompt = request.get("prompt").and_then(Value::as_str).unwrap_or_default();
    let p = checked["prompt"].as_str().unwrap_or_default();
    // The last block is ours: a prompt may itself contain the tag.
    let native: Value = p
        .rfind("<sd_cpp_extra_args>")
        .and_then(|i| serde_json::from_str(&p[i + "<sd_cpp_extra_args>".len()..p.rfind("</sd_cpp_extra_args>")?]).ok())
        .unwrap_or_else(|| json!({}));
    let count = |k: &str, d: u64, max: u64| -> Result<u64, String> {
        match request.get(k) {
            None | Some(Value::Null) => Ok(d),
            Some(v) => v
                .as_f64()
                .filter(|f| f.fract() == 0.0 && *f >= 1.0 && *f <= max as f64)
                // Wan's video VAE packs 4 frames after the first: 1, 5, 9 ... 121.
                .filter(|f| k != "videoFrames" || (*f as u64) % 4 == 1)
                .map(|f| f as u64)
                .ok_or_else(|| CLIP_PROBLEM.to_string()),
        }
    };
    let frames = count("videoFrames", CLIP_FRAMES, 121)?;
    let fps = count("fps", CLIP_FPS, 60)?;
    let num = |k: &str| request.get(k).and_then(Value::as_f64).unwrap_or(0.0);
    let (width, height) = clip_size(num("width"), num("height"));
    let mut body = json!({
        "prompt": prompt,
        "width": width,
        "height": height,
        "seed": native["seed"],
        "video_frames": frames,
        "fps": fps,
        "sample_params": native["sample_params"],
        "output_format": "webp",
    });
    if let Some(first) = native.get("ref_images").and_then(Value::as_array).and_then(|r| r.first()) {
        body["init_image"] = first.clone();
    }
    Ok(nekko_js::stringify(&body))
}

/// The memory pool a model would be loaded into (`engineMemory`).
pub fn engine_memory(gpu: Option<&Value>, total_mem: f64) -> Value {
    match gpu.filter(|g| g.get("devices").and_then(Value::as_array).is_some_and(|d| !d.is_empty())) {
        Some(g) => json!({
            "budgetBytes": crate::num(nekko_js::to_number(g.get("totalMB")) * 1024.0 * 1024.0),
            "kind": if nekko_js::truthy(g.get("unified")) { "unified" } else { "vram" },
        }),
        None => json!({ "budgetBytes": crate::num(total_mem), "kind": "ram" }),
    }
}

/// Whether an engine settings change re-serves the listener (`reservesEndpoint`).
pub fn reserves_endpoint(patch: &Value) -> bool {
    ["port", "bind", "apiKey", "corsOrigins"].iter().any(|k| patch.get(*k).is_some())
}

#[cfg(test)]
mod flyx_launch_tests {
    use super::*;

    fn model(path: &str, id: &str) -> Value {
        json!({ "path": path, "id": id })
    }

    #[test]
    fn flyx_args_produces_correct_base_command() {
        let args = flyx_args(&model("/models/qwen3.gguf", "owner/qwen3/q4"), "{port}", &json!({}), None);
        assert_eq!(args[0], "serve");
        assert_eq!(args[1], "/models/qwen3.gguf");
        assert!(args.contains(&"--host".into()));
        assert!(args.contains(&"127.0.0.1".into()));
        assert!(args.contains(&"--port".into()));
        assert!(args.contains(&"{port}".into()));
        assert!(args.contains(&"--sessions".into()));
        assert!(args.contains(&"1".into()));
        assert!(args.contains(&"--name".into()));
        assert!(args.contains(&"owner/qwen3/q4".into()));
        assert!(args.contains(&"--no-browser".into()));
        assert!(!args.iter().any(|a| a == "--drafter"));
    }

    #[test]
    fn bloomery_args_name_the_file_the_loopback_port_and_the_context() {
        let args = bloomery_args(&model("/models/qwen3.6.gguf", "owner/qwen3.6/q4"), "{port}", 65_536.0);
        assert_eq!(
            args,
            ["-m", "/models/qwen3.6.gguf", "--host", "127.0.0.1", "--port", "{port}", "--ctx-size", "65536"]
        );
        // Flags only some of its servers take are never passed.
        assert!(!args.iter().any(|a| a == "--alias" || a == "--ctx" || a == "--parallel"));
    }

    #[test]
    fn flyx_args_attaches_dspine_drafter_when_given() {
        let args = flyx_args(
            &model("/models/qwen3.gguf", "owner/qwen3/q4"),
            "{port}",
            &json!({}),
            Some(("dspine", "/models/DSpine")),
        );
        let drafter_pos = args.iter().position(|a| a == "--drafter").expect("--drafter flag");
        assert_eq!(args[drafter_pos + 1], "dspine");
        let file_pos = args.iter().position(|a| a == "--drafter-file").expect("--drafter-file flag");
        assert_eq!(args[file_pos + 1], "/models/DSpine");
    }

    #[test]
    fn flyx_args_includes_context_when_set() {
        let args = flyx_args(
            &model("/models/qwen3.gguf", "owner/qwen3/q4"),
            "{port}",
            &json!({ "contextTokens": 32768 }),
            None,
        );
        let ctx_pos = args.iter().position(|a| a == "--ctx").expect("--ctx flag");
        assert_eq!(args[ctx_pos + 1], "32768");
    }
}
