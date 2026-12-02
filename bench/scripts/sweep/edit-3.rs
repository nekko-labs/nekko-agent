    /// The draft file's GGUF architecture, which decides how it is used:
    /// a `dflash` drafter drafts a block at a time, anything else token by token.
    pub draft_arch: Option<String>,
}

/// llama.cpp's `--spec-type` for a draft file of this architecture. DFlash and
/// DFlash 2 share `draft-dflash`: the server tells them apart from the file.
pub fn draft_spec_type(arch: Option<&str>) -> &'static str {
    if arch.is_some_and(|a| a.to_lowercase().contains("dflash")) { "draft-dflash" } else { "draft-simple" }
}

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
/// (`--spec-type none,draft-simple,draft-mtp,...`).
pub fn known_flags(help: &str) -> HashSet<String> {
    let mut known: HashSet<String> =
        regex!(r"--[a-z0-9][a-z0-9-]*", "").find_iter(help).map(|m| help[m.range()].to_string()).collect();
    for line in help.lines() {
        if let Some(kinds) = line.trim_start().strip_prefix("--spec-type ") {
            let kinds = kinds.split_whitespace().next().unwrap_or_default();
            known.extend(kinds.split(',').filter(|k| !k.is_empty()).map(|k| format!("--spec-type={k}")));
        }
    }
    known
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
    let explicit = defined(p, "gpuLayers").is_some()
        || ["cpuMoeLayers", "cpuFfnLayers"].iter().any(|k| defined(p, k).is_some())
        || p.get("kvOnGpu") == Some(&Value::Bool(false));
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
    let mmap_off = p.get("mmap") == Some(&Value::Bool(false));
    if supports("--load-mode") {
        let mode = if mmap_off {
            Some("none")
        } else if truthy(p, "mlock") {
            Some("mmap+mlock")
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
    let whole_on_gpu = !explicit
        || (defined(p, "gpuLayers").is_none_or(|g| layers > 0.0 && nekko_js::to_number(Some(g)) >= layers)
            && ["cpuMoeLayers", "cpuFfnLayers"].iter().all(|k| defined(p, k).is_none())
            && p.get("kvOnGpu") != Some(&Value::Bool(false)));
    let mtp = cuda
        && whole_on_gpu
        && mtp_layers(model) >= 1.0
        && companions.draft_model.is_none()
        && supports("--spec-type=draft-mtp")
        && supports("--spec-type=ngram-mod");
    if p.get("speculative") != Some(&Value::Bool(false)) && mtp {
        push(&mut args, "--spec-type", "draft-mtp,ngram-mod".into());
    } else if p.get("speculative") != Some(&Value::Bool(false)) && supports("--spec-default") {
        args.push("--spec-default".into());
        if let Some(draft) = &companions.draft_model
            && supports("--spec-draft-model")
