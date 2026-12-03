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
/// (file is None).
#[derive(Debug, Clone)]
pub struct Asset {
    /// Hugging Face `owner/repo`.
    pub repo: &'static str,
    /// Pinned commit SHA (the full 40-hex HF revision), so the url is stable
    /// and the sha256 check is meaningful. Use `hf_file_url` with `/resolve/<revision>/`.
    pub revision: &'static str,
    /// A specific file within the repo, or None for a folder download.
    pub file: Option<&'static str>,
    /// SHA-256 (LFS oid) of the file, when `file` is Some and the file is LFS.
    /// None for folder downloads or plain-git files.
    pub sha256: Option<&'static str>,
    /// Size on disk in bytes (exact, from the LFS metadata).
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
/// Pinned HF commit (2026-08-14). The url uses this revision.
const QWEN_GGUF_REVISION: &str = "5a7da681f60570ab5b439a587e912d2e5eddb582";
const QWEN_GGUF_FILE: &str = "Qwen3.8-27B-Q4_K_M.gguf";
/// SHA-256 (LFS oid) of the pinned Q4_K_M file (16,810,714,336 bytes).
const QWEN_GGUF_SHA256: &str = "e00082f779fa385cee8c68a3ec8833a75778cc87272240b942f74e0b8243e520";
const QWEN_GGUF_BYTES: u64 = 16_810_714_336;

// ---- DFlash2 drafter --------------------------------------------------------

use crate::drafters::{DFLASH2_REPO, DFLASH2_REVISION, DFLASH2_FILE, DFLASH2_SHA256, DFLASH2_BYTES};

const DFLASH2_BYTES_U64: u64 = DFLASH2_BYTES as u64;

// ---- DSpine drafter ---------------------------------------------------------

/// DSpine drafter: Apache-2.0, folder download (config.json + model.safetensors).
pub const DSPINE_REPO: &str = "tencent/Qwen3.8-27B-DSpine-b16";
/// Pinned HF commit (2026-11-14). The download uses this revision.
pub const DSPINE_REVISION: &str = "260a6c23070ca873ff1a5f33b7119ac3f6a245ee";
/// SHA-256 (LFS oid) for model.safetensors. config.json is a plain git blob
/// (no LFS) so only model.safetensors carries a sha256 here.
pub const DSPINE_SAFETENSORS_SHA256: &str =
    "ac90f1df842ea66b23e4224f3e86624add547526f689ffe9e9c6b7a5937116b1";
pub const DSPINE_SAFETENSORS_BYTES: u64 = 4_051_831_880;
/// config.json is 2,302 bytes (plain git blob).
pub const DSPINE_CONFIG_BYTES: u64 = 2_302;
/// Total folder size: model.safetensors + config.json.
pub const DSPINE_BYTES: u64 = DSPINE_SAFETENSORS_BYTES + DSPINE_CONFIG_BYTES;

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
            revision: QWEN_GGUF_REVISION,
            file: Some(QWEN_GGUF_FILE),
            sha256: Some(QWEN_GGUF_SHA256),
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
            revision: QWEN_GGUF_REVISION,
            file: Some(QWEN_GGUF_FILE),
            sha256: Some(QWEN_GGUF_SHA256),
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
            revision: QWEN_GGUF_REVISION,
            file: Some(QWEN_GGUF_FILE),
            sha256: Some(QWEN_GGUF_SHA256),
            size_bytes: QWEN_GGUF_BYTES,
        },
        extra: Some(Asset {
            repo: DFLASH2_REPO,
            revision: DFLASH2_REVISION,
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
            revision: QWEN_GGUF_REVISION,
            file: Some(QWEN_GGUF_FILE),
            sha256: Some(QWEN_GGUF_SHA256),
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
            revision: QWEN_GGUF_REVISION,
            file: Some(QWEN_GGUF_FILE),
            sha256: Some(QWEN_GGUF_SHA256),
            size_bytes: QWEN_GGUF_BYTES,
        },
        extra: Some(Asset {
            repo: DFLASH2_REPO,
            revision: DFLASH2_REVISION,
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
            revision: QWEN_GGUF_REVISION,
            file: Some(QWEN_GGUF_FILE),
            sha256: Some(QWEN_GGUF_SHA256),
            size_bytes: QWEN_GGUF_BYTES,
        },
        extra: Some(Asset {
            repo: DSPINE_REPO,
            revision: DSPINE_REVISION,
            // Folder download: config.json (plain git, 2302 B) + model.safetensors
            // (LFS sha256: DSPINE_SAFETENSORS_SHA256, 4,051,831,880 B). The download
            // queue verifies model.safetensors by LFS sha256; config.json has no LFS
            // oid (plain git blob) so it is not verified by content hash.
            file: None,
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
            repo: "jesdga/Qwen3.8-27B-Basalt",
            revision: "10c9a90e0bf9e0809c37ae439c735647b835b74e",
            file: Some("Qwen3.8-27B-QUASAR-NVFP4.basalt"),
            sha256: Some("5ec89e71b4bd461a5abf607825d3cd99e74d2476b8ba087fd690f09a067919ba"),
            size_bytes: 21_149_505_930,
        },
        extra: None,
        runnable: true,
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
    if !a.revision.is_empty() {
        v["revision"] = json!(a.revision);
    }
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
