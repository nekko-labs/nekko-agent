//! The built-in engine's launch defaults follow its backend (#3825): on CUDA an
//! f16 KV cache, 2048-token batches, and the model's own MTP head drafting
//! beside the n-gram drafter; every other backend keeps the defaults it had.
//! Its own test binary: one test records a backend for the whole process.

use nekko_engine::capacity::{
    AutoFitInput, Device, Hardware, ModelFacts, PlanOptions, auto_fit, engine_kv_default_for, set_engine_backend,
};
use nekko_engine::launch::{Companions, build_args, draft_spec_type, effective_kv_for, known_flags};
use serde_json::{Value, json};

const GB: f64 = 1024.0 * 1024.0 * 1024.0;

/// A build that lists MTP and the n-gram drafter among its `--spec-type` kinds.
const HELP: &str = "--spec-default  enable default speculative decoding config\n\
--spec-draft-model FNAME\n\
--spec-type none,draft-simple,draft-mtp,draft-dflash,ngram-mod,ngram-cache\n\
                                        comma-separated list of types\n";

fn args(model: Value, params: Value, companions: &Companions, backend: Option<&str>) -> Vec<String> {
    let flags = known_flags(HELP);
    build_args(&model, "9000", &params, companions, &|f| flags.contains(f), true, backend)
}

fn has(args: &[String], pair: &[&str]) -> bool {
    args.windows(pair.len()).any(|w| w.iter().zip(pair).all(|(a, b)| a == b))
}

fn qwen() -> Value {
    json!({ "path": "/q.gguf", "id": "q", "layers": 64, "mtpLayers": 1 })
}

#[test]
fn known_flags_lists_each_spec_type() {
    let flags = known_flags(HELP);
    assert!(flags.contains("--spec-default"));
    assert!(flags.contains("--spec-type=draft-mtp"));
    assert!(flags.contains("--spec-type=ngram-mod"));
    assert!(!flags.contains("--spec-type=comma-separated"));
}

#[test]
fn cuda_runs_an_f16_cache_and_2048_token_batches() {
    let out =
        args(json!({ "path": "/g.gguf", "id": "g", "layers": 42 }), json!({}), &Companions::default(), Some("cuda"));
    assert!(!out.iter().any(|a| a == "--cache-type-k"), "{out:?}");
    assert!(has(&out, &["--batch-size", "2048"]) && has(&out, &["--ubatch-size", "2048"]), "{out:?}");
    assert!(out.iter().any(|a| a == "--spec-default"), "no MTP head: the n-gram default");
    // A named cache and named batches win.
    let named = args(
        json!({ "path": "/g.gguf", "id": "g", "layers": 42 }),
        json!({ "kvCacheDtype": "q8_0", "ubatchSize": 512 }),
        &Companions::default(),
        Some("cuda"),
    );
    assert!(has(&named, &["--cache-type-k", "q8_0"]), "{named:?}");
    assert!(has(&named, &["--ubatch-size", "512"]) && !named.iter().any(|a| a == "--batch-size"), "{named:?}");
}

#[test]
fn other_backends_keep_q8_0_and_llama_cpp_batches() {
    for backend in [Some("metal"), Some("vulkan"), None] {
        let out = args(qwen(), json!({}), &Companions::default(), backend);
        assert!(has(&out, &["--cache-type-k", "q8_0"]), "{backend:?} {out:?}");
        assert!(!out.iter().any(|a| a == "--ubatch-size"), "{backend:?} {out:?}");
        assert!(out.iter().any(|a| a == "--spec-default") && !out.iter().any(|a| a == "--spec-type"), "{out:?}");
    }
    assert_eq!(engine_kv_default_for(Some("metal")), "q8_0");
    assert_eq!(engine_kv_default_for(Some("cuda")), "f16");
    assert_eq!(effective_kv_for(&json!({ "flashAttention": false }), Some("metal")), "f16");
}

#[test]
fn an_mtp_head_drafts_with_the_n_gram_drafter_on_cuda() {
    let out = args(qwen(), json!({ "gpuLayers": 64 }), &Companions::default(), Some("cuda"));
    assert!(has(&out, &["--spec-type", "draft-mtp,ngram-mod"]), "{out:?}");
    assert!(!out.iter().any(|a| a == "--spec-default"), "{out:?}");
    // Not with part of the model on the CPU, not beside a draft model, not when speculation is off.
    let partial = args(qwen(), json!({ "gpuLayers": 40 }), &Companions::default(), Some("cuda"));
    assert!(!partial.iter().any(|a| a == "draft-mtp,ngram-mod") && partial.contains(&"--spec-default".into()));
    let draft = Companions { draft_model: Some("/d.gguf".into()), ..Companions::default() };
    let drafted = args(qwen(), json!({}), &draft, Some("cuda"));
    assert!(has(&drafted, &["--spec-draft-model", "/d.gguf"]) && !drafted.contains(&"draft-mtp,ngram-mod".into()));
    let off = args(qwen(), json!({ "speculative": false }), &Companions::default(), Some("cuda"));
    assert!(!off.iter().any(|a| a.starts_with("--spec")), "{off:?}");
    // A build that cannot draft with MTP keeps the n-gram default.
    let old = known_flags("--spec-default\n--spec-type none,draft-simple,ngram-mod\n");
    let out = build_args(&qwen(), "9000", &json!({}), &Companions::default(), &|f| old.contains(f), true, Some("cuda"));
    assert!(out.contains(&"--spec-default".into()) && !out.contains(&"draft-mtp,ngram-mod".into()), "{out:?}");
}

#[test]
fn a_gemma_assistant_drafter_runs_as_mtp_never_as_a_simple_draft() {
    assert_eq!(draft_spec_type(Some("gemma4-assistant")), "draft-mtp");
    assert_eq!(draft_spec_type(Some("dflash")), "draft-dflash");
    assert_eq!(draft_spec_type(Some("qwen3")), "draft-simple");
    let help = format!("{HELP}--spec-draft-n-max N\n");
    let flags = known_flags(&help);
    let gemma = json!({ "path": "/g.gguf", "id": "g", "layers": 42 });
    let assistant = Companions {
        draft_model: Some("/mtp.gguf".into()),
        draft_arch: Some("gemma4-assistant".into()),
        ..Companions::default()
    };
    let run =
        |params: Value, backend| build_args(&gemma, "9000", &params, &assistant, &|f| flags.contains(f), true, backend);
    let cuda = run(json!({}), Some("cuda"));
    assert!(
        has(
            &cuda,
            &["--spec-draft-model", "/mtp.gguf", "--spec-draft-ngl", "all", "--spec-type", "draft-mtp,ngram-mod"]
        ),
        "{cuda:?}"
    );
    assert!(has(&cuda, &["--spec-draft-n-max", "3"]) && !cuda.contains(&"draft-simple".into()), "{cuda:?}");
    let metal = run(json!({}), Some("metal"));
    assert!(has(&metal, &["--spec-type", "draft-mtp"]) && !metal.contains(&"draft-mtp,ngram-mod".into()), "{metal:?}");
    // A build without draft-mtp drops the drafter rather than crash on it.
    let old = known_flags("--spec-default\n--spec-draft-model FNAME\n--spec-type none,draft-simple,ngram-mod\n");
    let out = build_args(&gemma, "9000", &json!({}), &assistant, &|f| old.contains(f), true, Some("cuda"));
    assert!(out.contains(&"--spec-default".into()) && !out.iter().any(|a| a == "/mtp.gguf"), "{out:?}");
    let off = run(json!({ "speculative": false }), Some("cuda"));
    assert!(!off.iter().any(|a| a.starts_with("--spec")), "{off:?}");
}

#[test]
fn the_planner_prefers_f16_on_cuda_and_falls_back_to_q8_0() {
    // 8 GB of weights, 48 layers, 8 KV heads of 128: 64k of f16 cache is 12 GB.
    let facts = ModelFacts {
        id: "m".into(),
        weights: Some(8.0 * GB),
        layers: Some(48.0),
        kv_heads: Some(8.0),
        head_dim: Some(128.0),
        max_context: Some(65536.0),
        ..ModelFacts::default()
    };
    let gpu = |gb: f64| Hardware {
        devices: vec![Device { name: "GPU".into(), total: gb * GB, free: gb * GB }],
        unified: false,
        ram_total: 64.0 * GB,
        ram_free: 48.0 * GB,
    };
    let plan = |hw: &Hardware| {
        auto_fit(&AutoFitInput {
            facts: &facts,
            hardware: hw,
            budget_fraction: 1.0,
            parallel_slots: None,
            max_context_tokens: Some(65536.0),
            options: PlanOptions::default(),
            engine_kv: true,
        })
    };
    set_engine_backend(Some("metal"));
    assert_eq!(plan(&gpu(32.0))["request"]["kvCacheDtype"], "q8_0");
    set_engine_backend(Some("cuda"));
    let roomy = plan(&gpu(32.0));
    assert_eq!(
        (roomy["request"]["kvCacheDtype"].clone(), roomy["request"]["contextTokens"].clone()),
        (json!("f16"), json!(65536))
    );
    // Where 64k only fits at q8_0, the planner keeps the context and says so.
    let tight = plan(&gpu(20.0));
    assert_eq!(tight["request"]["kvCacheDtype"], "q8_0", "{tight}");
    assert!(tight["compromises"].to_string().contains("q8_0"), "{tight}");
    set_engine_backend(None);
}

/// llama-server's `--load-mode` help as b12658 prints it: the modes on lines below the flag.
const LOAD_HELP: &str = "-lm,   --load-mode MODE                 model loading mode (default: auto)\n\
                                        - auto: mmap, unless a device does not support it\n\
                                        - none: no special loading mode\n\
                                        - mmap: memory-map model\n\
                                        - dio: use DirectIO if available\n\
                                        \n\
                                        (env: LLAMA_ARG_LOAD_MODE)\n\
-lzm,  --lazy-mode MODE                 on-demand reading of certain tensors\n\
                                        - on: read the rows of such tensors from disk on demand\n";

#[test]
fn known_flags_lists_each_load_mode() {
    let flags = known_flags(LOAD_HELP);
    for mode in ["auto", "none", "mmap", "dio"] {
        assert!(flags.contains(&format!("--load-mode={mode}")), "{mode}");
    }
    // Lines under the next flag are its own, not load modes.
    assert!(!flags.contains("--load-mode=on"));
}

#[test]
fn a_whole_gpu_model_on_cuda_loads_with_direct_io() {
    let flags = known_flags(&format!("{HELP}{LOAD_HELP}"));
    let run = |model: Value, params: Value, backend: Option<&str>| {
        build_args(&model, "9000", &params, &Companions::default(), &|f| flags.contains(f), true, backend)
    };
    let qwen = json!({ "path": "/q.gguf", "id": "q", "layers": 64, "weightLayout": { "tableShare": 0.0 } });
    assert!(has(&run(qwen.clone(), json!({}), Some("cuda")), &["--load-mode", "dio"]));
    assert!(has(&run(qwen.clone(), json!({ "gpuLayers": 64 }), Some("cuda")), &["--load-mode", "dio"]));
    // Gemma 4 keeps per-layer embedding tables on the CPU: the mapped file stays.
    let gemma = json!({ "path": "/g.gguf", "id": "g", "layers": 42, "weightLayout": { "tableShare": 0.45 } });
    assert!(!run(gemma, json!({}), Some("cuda")).contains(&"--load-mode".to_string()));
    // Part of the model on the CPU reads from the mapping too.
    assert!(!run(qwen.clone(), json!({ "gpuLayers": 40 }), Some("cuda")).contains(&"dio".to_string()));
    assert!(!run(qwen.clone(), json!({ "cpuMoeLayers": 4 }), Some("cuda")).contains(&"dio".to_string()));
    // A chosen mmap or mlock wins.
    assert!(has(&run(qwen.clone(), json!({ "mmap": false }), Some("cuda")), &["--load-mode", "none"]));
    assert!(!run(qwen.clone(), json!({ "mmap": true }), Some("cuda")).contains(&"--load-mode".to_string()));
    assert!(has(&run(qwen.clone(), json!({ "mlock": true }), Some("cuda")), &["--load-mode", "mmap+mlock"]));
    // Other backends, and a build without direct I/O, keep the default.
    assert!(!run(qwen.clone(), json!({}), Some("metal")).contains(&"--load-mode".to_string()));
    let old = known_flags("--load-mode MODE\n   - auto: mmap\n   - none: plain\n");
    let out = build_args(&qwen, "9000", &json!({}), &Companions::default(), &|f| old.contains(f), true, Some("cuda"));
    assert!(!out.contains(&"--load-mode".to_string()), "{out:?}");
}

#[test]
fn servers_with_small_default_caps_get_the_context_as_their_ceiling() {
    use nekko_engine::launch::output_ceiling;
    // The load's context first, then the model's, then 128K.
    assert_eq!(output_ceiling(&json!({ "maxContext": 32768 }), &json!({ "contextTokens": 65536 })), 65536);
    assert_eq!(output_ceiling(&json!({ "maxContext": 32768 }), &json!({})), 32768);
    assert_eq!(output_ceiling(&json!({}), &json!({})), 131_072);
    assert_eq!(output_ceiling(&json!({ "maxContext": 0 }), &json!({ "contextTokens": null })), 131_072);
}
