//! The drafter Nekko attaches by default: z-lab's DFlash2 head for stock
//! Qwen3.8-27B, on an NVIDIA (CUDA) engine. On an RTX 5090 it took Nekko's
//! default launch from 184 to 244 tok/s on long code output (three single-file
//! websites, 257 s to 169 s, 109 kJ to 69 kJ of GPU energy;
//! `bench/runs/20261202T070247Z-website-qwen3.8-27b`).
//!
//! A load that names no draft model gets the head when it is in the library
//! and the whole model is on the GPU; choosing None in the load drawer saves
//! `draftModelId: ""`, which keeps it off. The daemon downloads the head with
//! a stock Qwen3.8-27B (and once for a library that already has one).

use crate::acquire::model_download_plan;
use serde_json::{Value, json};

/// Where the head is published. z-lab's, not incoai's: the incoai GGUFs are
/// reported broken for vision.
pub const DFLASH2_REPO: &str = "z-lab/Qwen3.8-27B-DFlash2-GGUF";
/// Pinned commit on the main branch (HF API revision, 2026-08-24).
pub const DFLASH2_REVISION: &str = "2d9571f8ce46e151f61c6499c99dee6079e1d610";
pub const DFLASH2_QUANT: &str = "Q4_K_M";
pub const DFLASH2_FILE: &str = "Qwen3.8-27B-DFlash2-Q4_K_M.gguf";
/// The published file's SHA-256 (LFS oid, 1,143,006,816 bytes).
pub const DFLASH2_SHA256: &str = "1a25c56858e1ebe93f2718ac1d49d1151f9323325c1bbfd6209370f4db131ebd";
/// The head's size, for the memory check before it is attached.
pub const DFLASH2_BYTES: f64 = 1_143_006_816.0;

fn named(row: &Value, names: &[&str]) -> bool {
    row["name"].as_str().is_some_and(|n| names.iter().any(|w| n.eq_ignore_ascii_case(w)))
}

fn gguf(row: &Value) -> bool {
    !matches!(row["format"].as_str(), Some("mlx" | "safetensors")) && row["readable"] != false
}

/// A GGUF of the original `Qwen/Qwen3.8-27B` checkpoint, by its header: the
/// name, the architecture and its 64 blocks (65 when the conversion kept the
/// MTP layer, as LM Studio's `Qwen_Qwen3.8 27B` does). A fine-tune or merge
/// keeps the architecture but not the name.
pub fn stock_dflash2_target(row: &Value) -> bool {
    let blocks = match row["layers"].as_f64() {
        Some(64.0) => true,
        Some(65.0) => row["mtpLayers"].as_f64() == Some(1.0),
        _ => false,
    };
    gguf(row)
        && row["architecture"] == "qwen35"
        && blocks
        && named(row, &["Qwen3.8-27B", "Qwen3.8 27B", "Qwen_Qwen3.8 27B", "Qwen_Qwen3.8-27B"])
}

/// The DFlash2 head for that target, by its header.
pub fn dflash2_head(row: &Value) -> bool {
    gguf(row) && row["architecture"] == "dflash" && named(row, &["Qwen3.8-27B-DFlash2", "Qwen3.8 27B-DFlash2"])
}

/// Everything on the GPU: the head's own context needs the room, and a
/// partly offloaded target gains little from it.
fn whole_on_gpu(model: &Value, params: &Value) -> bool {
    let layers = model["layers"].as_f64().unwrap_or(0.0);
    params.get("gpuLayers").is_none_or(|g| g.is_null() || g.as_f64().is_some_and(|g| layers > 0.0 && g >= layers))
        && ["cpuMoeLayers", "cpuFfnLayers"].iter().all(|k| params.get(*k).is_none_or(Value::is_null))
        && params.get("kvOnGpu") != Some(&Value::Bool(false))
}

/// The head to attach to this load by default, from the library: only on a
/// CUDA engine, for a stock target wholly on the GPU, when the load names no
/// draft (an empty `draftModelId` is an explicit None), no adapter, and
/// speculation is not off.
pub fn default_draft<'a>(
    model: &Value,
    params: &Value,
    backend: Option<&str>,
    library: &'a [Value],
) -> Option<&'a Value> {
    let unnamed = params.get("draftModelId").is_none_or(Value::is_null);
    let adapter = params.get("adapterModelId").is_some_and(|a| nekko_js::truthy(Some(a)));
    (backend == Some("cuda")
        && unnamed
        && !adapter
        && params.get("speculative") != Some(&Value::Bool(false))
        && stock_dflash2_target(model)
        && whole_on_gpu(model, params))
    .then(|| library.iter().find(|m| dflash2_head(m)))
    .flatten()
}

/// Whether this library should fetch the head: a stock target is there on a
/// CUDA engine and no head is.
pub fn head_wanted(library: &[Value], backend: Option<&str>) -> bool {
    backend == Some("cuda") && library.iter().any(stock_dflash2_target) && !library.iter().any(dflash2_head)
}

/// The head's download, planned as `acquire::model_download_plan` plans any model.
/// Downloads from the pinned revision so the sha256 check is meaningful.
pub fn head_download_plan(models_dir: &str) -> Value {
    let model = json!({
        "name": "Qwen3.8-27B-DFlash2",
        "quants": [{ "label": DFLASH2_QUANT, "file": DFLASH2_FILE }],
    });
    let mut plan = model_download_plan(&model, DFLASH2_REPO, DFLASH2_QUANT, models_dir, &|_| false);
    // Override the URL to pin the revision: the sha256 is of this exact commit's file.
    if plan["ok"] == true {
        plan["main"]["url"] = json!(format!(
            "https://huggingface.co/{DFLASH2_REPO}/resolve/{DFLASH2_REVISION}/{DFLASH2_FILE}?download=true"
        ));
    }
    plan["message"] = json!("Downloading the DFlash2 drafter for Qwen3.8-27B (1.1 GB).");
    plan
}
