//! A curated, pinned catalog of the ways to run a base model: combos of
//! model key, engine and drafter. Each entry names what to download and
//! which engine runs it.
//!
//! The benchmarks feed (`nekko-labs/nekko-bench`) carries numbers, risks and
//! picks for these combo ids, keyed by the same string. A changed feed can
//! never make Nekko download or run anything new: what to fetch and how to
//! run it is pinned here.
//!
//! Combo id format: `<model>/<engine>/<drafter>` (lowercase).
//! Model keys: `qwen3.8-27b` (more to follow).
//! Engines: `llama`, `flyx`, `basalt`, `mlx`.
//! Drafters: `none`, `mtp`, `dflash2`, `dspine`, `pack`.

use serde_json::{Value, json};

/// One downloadable asset: a single file (sha256 required) or a folder
/// (file is None, sha256 is None).
#[derive(Debug, Clone)]
pub struct Asset {
    /// Hugging Face `owner/repo`.
    pub repo: &'static str,
    /// A specific file within the repo, or None for the whole folder.
    pub file: Option<&'static str>,
    /// SHA-256 of the file, when `file` is Some. Not set for folder downloads.
    pub sha256: Option<&'static str>,
    /// Size on disk in bytes.
    pub size_bytes: u64,
}

/// One way to run a base model: the base download, optionally a drafter download,
/// the engine that runs it, and a short label for the UI.
#[derive(Debug, Clone)]
pub struct Combo {
    /// `<model>/<engine>/<drafter>`.
    pub id: &'static str,
    /// The base model key (e.g. `qwen3.8-27b`).
    pub model: &'static str,
    /// Engine that runs this combo: `llama`, `flyx`, `basalt`, or `mlx`.
    pub engine: &'static str,
    /// Drafter variant: `none`, `mtp`, `dflash2`, `dspine`, or `pack`.
    pub drafter: &'static str,
    /// Short label for display (e.g. "Base + DSpine").
    pub label: &'static str,
    /// What to download for the base model.
    pub base: Asset,
    /// What to download for the drafter, when drafter is not `none`.
    pub extra: Option<Asset>,
    /// False when the engine is not yet built (Basalt), so the combo can be
    /// declared but marked not runnable in this version of Nekko.
    pub runnable: bool,
}

// ---- Qwen3.8-27B base -------------------------------------------------------

const QWEN_GGUF_REPO: &str = "lmstudio-community/Qwen3.8-27B-GGUF";
const QWEN_GGUF_FILE: &str = "Qwen3.8-27B-Q4_K_M.gguf";
// The base GGUF is ~19.8 GB; sha256 is not pinned here because it rotates
// with quantization updates and is verified by the download queue itself.
const QWEN_GGUF_BYTES: u64 = 19_834_920_000;

// ---- DFlash2 drafter --------------------------------------------------------

use crate::drafters::{DFLASH2_REPO, DFLASH2_FILE, DFLASH2_SHA256, DFLASH2_BYTES};

const DFLASH2_BYTES_U64: u64 = DFLASH2_BYTES as u64;

// ---- DSpine drafter ---------------------------------------------------------

/// `tencent/Qwen3.8-27B-DSpine-b16` — Apache-2.0, a folder download
/// (config.json + model.safetensors), ~3.8 GB.
pub const DSPINE_REPO: &str = "tencent/Qwen3.8-27B-DSpine-b16";
/// DSpine is a folder of two files; no single-file sha256 applies.
pub const DSPINE_BYTES: u64 = 3_800_000_000;

// ---- The catalog ------------------------------------------------------------

pub const COMBOS: &[Combo] = &[
    Combo {
        id: "qwen3.8-27b/llama/none",
        model: "qwen3.8-27b",
        engine: "llama",
        drafter: "none",
        label: "Base",
        base: Asset {
            repo: QWEN_GGUF_REPO,
            file: Some(QWEN_GGUF_FILE),
            sha256: None,
            size_bytes: QWEN_GGUF_BYTES,
        },
        extra: None,
        runnable: true,
    },
    Combo {
        id: "qwen3.8-27b/llama/mtp",
        model: "qwen3.8-27b",
        engine: "llama",
        drafter: "mtp",
        label: "Base + MTP (Nekko default)",
        base: Asset {
            repo: QWEN_GGUF_REPO,
            file: Some(QWEN_GGUF_FILE),
            sha256: None,
            size_bytes: QWEN_GGUF_BYTES,
        },
        // MTP uses the model's own speculation layers: no separate download.
        extra: None,
        runnable: true,
    },
    Combo {
        id: "qwen3.8-27b/llama/dflash2",
        model: "qwen3.8-27b",
        engine: "llama",
        drafter: "dflash2",
        label: "Base + DFlash2",
        base: Asset {
            repo: QWEN_GGUF_REPO,
            file: Some(QWEN_GGUF_FILE),
            sha256: None,
            size_bytes: QWEN_GGUF_BYTES,
        },
        extra: Some(Asset {
            repo: DFLASH2_REPO,
            file: Some(DFLASH2_FILE),
            sha256: Some(DFLASH2_SHA256),
            size_bytes: DFLASH2_BYTES_U64,
        }),
        runnable: true,
    },
    Combo {
        id: "qwen3.8-27b/flyx/mtp",
        model: "qwen3.8-27b",
        engine: "flyx",
        drafter: "mtp",
        label: "Base + MTP (flyx)",
        base: Asset {
            repo: QWEN_GGUF_REPO,
            file: Some(QWEN_GGUF_FILE),
            sha256: None,
            size_bytes: QWEN_GGUF_BYTES,
        },
        extra: None,
        runnable: true,
    },
    Combo {
        id: "qwen3.8-27b/flyx/dflash2",
        model: "qwen3.8-27b",
        engine: "flyx",
        drafter: "dflash2",
        label: "Base + DFlash2 (flyx)",
        base: Asset {
            repo: QWEN_GGUF_REPO,
            file: Some(QWEN_GGUF_FILE),
            sha256: None,
            size_bytes: QWEN_GGUF_BYTES,
        },
        extra: Some(Asset {
            repo: DFLASH2_REPO,
            file: Some(DFLASH2_FILE),
            sha256: Some(DFLASH2_SHA256),
            size_bytes: DFLASH2_BYTES_U64,
        }),
        runnable: true,
    },
    Combo {
        id: "qwen3.8-27b/flyx/dspine",
        model: "qwen3.8-27b",
        engine: "flyx",
        drafter: "dspine",
        label: "Base + DSpine",
        base: Asset {
            repo: QWEN_GGUF_REPO,
            file: Some(QWEN_GGUF_FILE),
            sha256: None,
            size_bytes: QWEN_GGUF_BYTES,
        },
        extra: Some(Asset {
            repo: DSPINE_REPO,
            file: None, // folder download
            sha256: None,
            size_bytes: DSPINE_BYTES,
        }),
        runnable: true,
    },
    Combo {
        id: "qwen3.8-27b/basalt/pack",
        model: "qwen3.8-27b",
        engine: "basalt",
        drafter: "pack",
        label: "Basalt NVFP4 pack",
        base: Asset {
            // Placeholder until the Basalt pack is published (#3495).
            repo: "nekko-labs/qwen3.8-27b-basalt-pack",
            file: None,
            sha256: None,
            size_bytes: 0,
        },
        extra: None,
        // Not runnable: Basalt is not yet integrated (#3495).
        runnable: false,
    },
];

/// Returns the combos for a given model key, or all combos when `model` is None.
pub fn for_model(model: Option<&str>) -> impl Iterator<Item = &'static Combo> {
    COMBOS.iter().filter(move |c| model.is_none_or(|m| c.model == m))
}

fn asset_to_json(a: &Asset) -> Value {
    let mut v = json!({
        "repo": a.repo,
        "sizeBytes": a.size_bytes,
    });
    if let Some(file) = a.file {
        v["file"] = json!(file);
    }
    if let Some(sha256) = a.sha256 {
        v["sha256"] = json!(sha256);
    }
    v
}

/// The combo as a JSON value for the `engine:runOptions` channel.
pub fn combo_to_json(c: &Combo) -> Value {
    let mut v = json!({
        "id": c.id,
        "model": c.model,
        "engine": c.engine,
        "drafter": c.drafter,
        "label": c.label,
        "base": asset_to_json(&c.base),
        "runnable": c.runnable,
    });
    if let Some(extra) = &c.extra {
        v["extra"] = asset_to_json(extra);
    }
    v
}

/// All run options as a JSON array, optionally filtered to a model key.
pub fn list(model: Option<&str>) -> Value {
    Value::Array(for_model(model).map(combo_to_json).collect())
}
