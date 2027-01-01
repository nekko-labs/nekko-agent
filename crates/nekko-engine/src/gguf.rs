//! A GGUF header reader, just far enough to answer the fit planner's
//! questions. A port of `packages/host/src/engine/gguf.ts`, held to it by
//! `tests/golden/library.json`.
//!
//! Format (v2/v3): a 4-byte magic, a u32 version, a u64 tensor count, a u64
//! metadata-pair count, then that many pairs of (string key, u32 type, value).
//! Keys are architecture-prefixed (`llama.block_count`), so lookups match on
//! the suffix.
//!
//! After the pairs comes the tensor table (name, dimensions, type, offset),
//! which gives the KV cache layer by layer ([`KvLayout`]) and what the weights
//! are made of ([`WeightLayout`]). A table that cannot be read leaves both
//! layouts out and changes nothing else.

use crate::capacity::{KvLayout, WeightLayout};
use crate::num;
use serde_json::{Map, Value};
use std::io::Read;

const MAGIC: u32 = 0x4655_4747;
/// Metadata sits at the front; a model whose header exceeds this is malformed.
const MAX_HEADER_BYTES: usize = 16 * 1024 * 1024;
const FIRST_READ: usize = 4 * 1024 * 1024;
const MAX_SAFE: f64 = 9_007_199_254_740_991.0;

/// What the header says, in the TS field order (`GgufMetadata`).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct GgufMetadata {
    pub architecture: Option<String>,
    pub name: Option<String>,
    pub layers: Option<f64>,
    pub kv_heads: Option<f64>,
    pub head_dim: Option<f64>,
    pub max_context: Option<f64>,
    pub quantization: Option<String>,
    pub parameter_size: Option<String>,
    pub chat_template: Option<String>,
    pub(crate) dependent_adapter: bool,
    pub(crate) lora: bool,
    pub(crate) adapter_base_repo: Option<String>,
    pub(crate) source_repo: Option<String>,
    /// The KV cache layer by layer, when the tensor table was read.
    pub kv_layout: Option<KvLayout>,
    /// Expert, feed-forward and lookup-table shares, when the tensor table was read.
    pub weight_layout: Option<WeightLayout>,
    /// The highest tensor type past llama.cpp's own ([`FIRST_SPARSE_GGML_TYPE`] and up, unsized): a
    /// fork's weight format, which stock llama.cpp refuses outright.
    pub unknown_weight_type: Option<u32>,
    /// The oldest llama.cpp build ([`ENGINE_REQUIREMENTS`]) that reads this file
    /// as its maker meant, from header keys it carries.
    pub min_engine_build: Option<u32>,
    /// Multi-token-prediction layers the model carries for drafting its own
    /// tokens (`nextn_predict_layers`, Qwen3.8 and DeepSeek-style MTP heads).
    pub mtp_layers: Option<f64>,
}

impl GgufMetadata {
    /// The object `readGgufMetadata` resolves to, as JSON prints it.
    pub fn to_value(&self) -> Value {
        let mut m = Map::new();
        let text = |m: &mut Map<String, Value>, k: &str, v: &Option<String>| {
            if let Some(v) = v {
                m.insert(k.into(), Value::String(v.clone()));
            }
        };
        let number = |m: &mut Map<String, Value>, k: &str, v: Option<f64>| {
            if let Some(v) = v {
                m.insert(k.into(), num(v));
            }
        };
        text(&mut m, "architecture", &self.architecture);
        text(&mut m, "name", &self.name);
        number(&mut m, "layers", self.layers);
        number(&mut m, "kvHeads", self.kv_heads);
        number(&mut m, "headDim", self.head_dim);
        number(&mut m, "maxContext", self.max_context);
        text(&mut m, "quantization", &self.quantization);
        text(&mut m, "parameterSize", &self.parameter_size);
        text(&mut m, "chatTemplate", &self.chat_template);
        if let Some(l) = &self.kv_layout {
            m.insert("kvLayout".into(), l.to_value());
        }
        if let Some(w) = &self.weight_layout {
            m.insert("weightLayout".into(), w.to_value());
        }
        number(&mut m, "unknownWeightType", self.unknown_weight_type.map(f64::from));
        number(&mut m, "minEngineBuild", self.min_engine_build.map(f64::from));
        Value::Object(m)
    }
}

/// `general.file_type` values, mapped to the familiar quant names.
fn file_type(n: f64) -> Option<&'static str> {
    if n.fract() != 0.0 {
        return None;
    }
    Some(match n as i64 {
        0 => "F32",
        1 => "F16",
        2 => "Q4_0",
        3 => "Q4_1",
        7 => "Q8_0",
        8 => "Q5_0",
        9 => "Q5_1",
        10 => "Q2_K",
        11 => "Q3_K_S",
        12 => "Q3_K_M",
        13 => "Q3_K_L",
        14 => "Q4_K_S",
        15 => "Q4_K_M",
        16 => "Q5_K_S",
        17 => "Q5_K_M",
        18 => "Q6_K",
        19 => "IQ2_XXS",
        20 => "IQ2_XS",
        21 => "Q2_K_S",
        22 => "IQ3_XS",
        23 => "IQ3_XXS",
        24 => "IQ1_S",
        25 => "IQ4_NL",
        26 => "IQ3_S",
        27 => "IQ3_M",
        28 => "IQ2_S",
        29 => "IQ2_M",
        30 => "IQ4_XS",
        31 => "IQ1_M",
        32 => "BF16",
        36 => "TQ1_0",
        37 => "TQ2_0",
        38 => "MXFP4",
        // `LLAMA_FTYPE_MOSTLY_*` in llama.h (b12436; unchanged at b12470, b12478, b12499, b12556 and b12670).
        39 => "NVFP4",
        40 => "Q1_0",
        41 => "Q2_0",
        42 => "F8_E4M3",
        _ => return None,
    })
}

/// Whether a repo's quantization label (`Q4_K_M`, `BF16`) names a format stock
/// llama.cpp knows: one of the `general.file_type` names above, which include
/// F32, F16 and BF16. Anything else (PrismML's `PTQ1_0` and `PQ2_0`, or a label
/// that is only a file name) may be a fork's format, so it is never offered as a
/// build the engine can run. A repo's own spelling of a standard type (`Q4_K_XL`)
/// is left out too: a missed offer costs less than a wrong one.
pub fn is_stock_quant(label: &str) -> bool {
    let upper = label.trim().to_uppercase();
    (0..64).any(|n| file_type(f64::from(n)) == Some(upper.as_str()))
}

/// llama.cpp's `GGML_TYPE_COUNT`: it refuses a file with a tensor of any type
/// at or past it ("invalid ggml type"). 44 in `ggml/include/ggml.h` up to b13097,
/// the release this app pinned before b13710, and 144 at b13710 and b13712 (the enum, `type_traits` and `ggml-common.h` are identical between the two): upstream took
/// `PTQ1_0` in at type 143, the number PrismML's fork already wrote to files
/// (ggml-org/llama.cpp#29672, first in b13302), so the enum is no longer dense.
/// Types 44 to 142 are inside the count but empty: their `type_traits` have a
/// block size of 0 and `gguf.cpp` refuses them ("invalid block size"), so a type
/// is llama.cpp's own at the pin only when [`ggml_block`] sizes it. Recheck the
/// count, the enum and the sizes in [`ggml_block`] whenever the pinned llama.cpp
/// release changes (`builds::release_pin`).
const GGML_TYPE_COUNT: u32 = 144;

/// The first type past the dense run of llama.cpp's own (0 to 43, with the removed
/// ones as holes). From here up only a type [`ggml_block`] sizes (`PTQ1_0`, 143)
/// is llama.cpp's; any other is a newer type or a fork's.
const FIRST_SPARSE_GGML_TYPE: u32 = 44;

/// Types that only a llama.cpp build of at least this number reads, whatever the
/// header keys say: `(type, first build)`. `PTQ1_0` (143) was PrismML's alone
/// until ggml-org/llama.cpp#29672; the first release tag that has it is b13302
/// (a tag before it may, too: tags are not cut for every build).
const TYPE_REQUIREMENTS: &[(u32, u32)] = &[(143, 13302)];

/// The llama.cpp release [`GGML_TYPE_COUNT`] and the sizes in [`ggml_block`] were
/// last checked against. A test ties it to `builds::release_pin`, so the automated
/// pin-bump PR fails until someone rechecks both at the new release and updates this.
pub const GGML_TYPES_CHECKED_AT: &str = "b13712";

/// From this tensor type up, a type is a fork's own range and the managed engine
/// refuses the file; between [`FIRST_SPARSE_GGML_TYPE`] and here it may only be a
/// type newer than this engine knows, so the file is let through with a warning and
/// llama.cpp decides. Upstream has added 44 types in years, and took one at 143
/// (`PTQ1_0`, sized in [`ggml_block`]), so what is left of the forks' range starts
/// here (ik_llama.cpp's lowest, Q6_0, is 133; PrismML's PQ2_0 is 142). Its Q8_0_X4 family
/// (97-99) never reaches a file, and would only warn.
pub const FORK_WEIGHT_TYPE_FLOOR: u32 = 128;

/// Header keys that only a llama.cpp build of at least this number reads
/// correctly: older builds load the file without a warning and give wrong
/// output. `(key, first build)`. PrismML's `prism.hadamard.*` keys are read from
/// b11556 on (ggml-org/llama.cpp#29600, "model : support for Prism Bonsai 2 27B").
const ENGINE_REQUIREMENTS: &[(&str, u32)] = &[("prism.hadamard.version", 11556)];

/// The quant a file name ends with (`...-Q4_K_M`, `...-PTQ1_0`, `...-BF16`), for a
/// header whose `general.file_type` we do not know.
pub fn quant_from_file_name(stem: &str) -> Option<String> {
    // A quant has underscores of its own (`Q4_K_M`), so only `-` and `.` part it from the name.
    let upper = stem.to_uppercase();
    upper.match_indices(['-', '.']).map(|(i, _)| &upper[i + 1..]).find(|s| is_quant(s)).map(str::to_string)
}

fn is_quant(s: &str) -> bool {
    matches!(s, "F32" | "F16" | "BF16" | "FP16" | "FP32" | "MXFP4" | "NVFP4") || {
        // [letters]Q<digit>[_part]*: Q4_K_M, IQ2_XS, TQ1_0, PTQ1_0.
        let Some(q) = s.find('Q') else { return false };
        s[..q].chars().all(|c| c.is_ascii_alphabetic())
            && s[q + 1..].chars().next().is_some_and(|c| c.is_ascii_digit())
            && s[q + 1..].split('_').all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric()))
    }
}

/// Read a GGUF file's metadata, or `None` when it is not a readable GGUF.
/// Never fails: a truncated download and a renamed JPEG are both "unreadable".
pub fn read_metadata(path: &str) -> Option<GgufMetadata> {
    let mut file = std::fs::File::open(path).ok()?;
    let head = read_up_to(&mut file, FIRST_READ)?;
    if head.len() < 24 {
        return None;
    }
    match parse(&head, false) {
        Parsed::Done(m) => m.map(|m| *m),
        Parsed::Truncated => {
            // A big vocabulary can push the geometry keys, or the tensor
            // table after them, past the first read.
            let mut file = std::fs::File::open(path).ok()?;
            let wide = read_up_to(&mut file, MAX_HEADER_BYTES)?;
            match parse(&wide, true) {
                Parsed::Done(m) => m.map(|m| *m),
                Parsed::Truncated => None,
            }
        }
    }
}

/// How much of a remote file to fetch for its header: [`FIRST_READ`] first, and
/// up to [`MAX_HEADER_BYTES`] when [`read_metadata_prefix`] asks for more.
pub const HEADER_FIRST_READ: usize = FIRST_READ;
pub const HEADER_MAX_READ: usize = MAX_HEADER_BYTES;

/// A header read from the first bytes of a file (fetched rather than opened).
pub enum HeaderRead {
    /// The header, or `None` when the bytes are not a readable GGUF.
    Done(Option<Box<GgufMetadata>>),
    /// The header runs past these bytes: fetch more (up to [`HEADER_MAX_READ`]).
    NeedMore,
}

/// [`read_metadata`] over the first bytes of a file. `whole`: no more bytes will
/// come, so a tensor table cut short leaves the layout out instead of asking.
pub fn read_metadata_prefix(prefix: &[u8], whole: bool) -> HeaderRead {
    if prefix.len() < 24 {
        return HeaderRead::Done(None);
    }
    match parse(prefix, whole) {
        Parsed::Done(m) => HeaderRead::Done(m),
        Parsed::Truncated if whole => HeaderRead::Done(None),
        Parsed::Truncated => HeaderRead::NeedMore,
    }
}

/// The buffer is sized once and reserved fallibly: on a machine out of
/// memory the header goes unread rather than the daemon aborting.
fn read_up_to(file: &mut std::fs::File, n: usize) -> Option<Vec<u8>> {
    let len = file.metadata().map_or(n as u64, |m| m.len());
    let mut buf = Vec::new();
    buf.try_reserve_exact(n.min(len as usize)).ok()?;
    file.take(n as u64).read_to_end(&mut buf).ok()?;
    Some(buf)
}

enum Parsed {
    Done(Option<Box<GgufMetadata>>),
    Truncated,
}

enum Stop {
    Eof,
    Bad,
}

/// A scalar or string value; arrays are skipped.
#[derive(Clone)]
enum Val {
    Num(f64),
    Str(String),
}

/// Short numeric arrays are per-layer settings (a sliding-window pattern, a
/// head count per layer); longer ones are vocabularies and are skipped.
const MAX_KEPT_ARRAY: f64 = 4096.0;

/// One `blk.N.attn_*` tensor's output width (`ne[1]`).
struct AttnTensor {
    layer: usize,
    kind: &'static str,
    width: f64,
}

/// Parse a header buffer. `last`: no longer read to come, so a tensor table
/// cut short leaves the layout out rather than asking for more.
fn parse(buf: &[u8], last: bool) -> Parsed {
    let u32_at = |at: usize| u32::from_le_bytes([buf[at], buf[at + 1], buf[at + 2], buf[at + 3]]);
    if u32_at(0) != MAGIC {
        return Parsed::Done(None);
    }
    let version = u32_at(4);
    if !(2..=3).contains(&version) {
        return Parsed::Done(None);
    }
    let mut r = Reader { buf, at: 8 };
    let mut tensors = 0.0;
    let mut arrays: Vec<(String, Vec<f64>)> = Vec::new();
    let mut adapter_marker = false;
    let mut read = |r: &mut Reader, tensors: &mut f64, arrays: &mut Vec<(String, Vec<f64>)>| {
        *tensors = r.u64()? as f64;
        let pairs = r.u64()? as f64;
        if pairs > MAX_SAFE || pairs > 100_000.0 {
            return Ok(None);
        }
        // A JavaScript Map: a repeated key keeps its first place and takes the new value.
        let mut kv: Vec<(String, Val)> = Vec::new();
        for _ in 0..pairs as u64 {
            let key = r.string()?;
            let tag = r.u32()?;
            adapter_marker |= key.starts_with("adapter.");
            if tag == 9 {
                if let Some(values) = r.array()? {
                    arrays.push((key, values));
                }
            } else if let Some(value) = r.typed(tag)? {
                match kv.iter_mut().find(|(k, _)| *k == key) {
                    Some(slot) => slot.1 = value,
                    None => kv.push((key, value)),
                }
            }
        }
        Ok(Some(kv))
    };
    let kv = match read(&mut r, &mut tensors, &mut arrays) {
        Ok(None) => return Parsed::Done(None),
        Ok(Some(kv)) => kv,
        Err(Stop::Eof) => return Parsed::Truncated,
        Err(Stop::Bad) => return Parsed::Done(None),
    };
    let mut meta = to_metadata(&kv);
    let mut attn = Vec::new();
    let mut bytes = WeightBytes::default();
    match tensor_table(&mut r, tensors, &mut attn, &mut bytes) {
        Ok(()) => {
            meta.kv_layout = kv_layout(&kv, &arrays, &attn, tensors);
            meta.weight_layout = bytes.layout(&kv);
            meta.unknown_weight_type = bytes.foreign;
            meta.min_engine_build = meta.min_engine_build.max(bytes.min_build);
        }
        Err(Stop::Eof) if !last => return Parsed::Truncated,
        // A table that cannot be read to its end (cut short at the most a header may take, or malformed) gives
        // no layout, but a tensor type past llama.cpp's own that was already read is still a fact about the file.
        Err(_) => {
            meta.unknown_weight_type = bytes.foreign;
            meta.min_engine_build = meta.min_engine_build.max(bytes.min_build);
        }
    }
    meta.dependent_adapter |= adapter_marker || bytes.adapter_tensors;
    Parsed::Done(Some(Box::new(meta)))
}

/// `(elements per block, bytes per block)` for a ggml tensor type.
fn ggml_block(kind: u32) -> Option<(f64, f64)> {
    Some(match kind {
        0 => (1.0, 4.0),     // F32
        1 => (1.0, 2.0),     // F16
        2 => (32.0, 18.0),   // Q4_0
        3 => (32.0, 20.0),   // Q4_1
        6 => (32.0, 22.0),   // Q5_0
        7 => (32.0, 24.0),   // Q5_1
        8 => (32.0, 34.0),   // Q8_0
        9 => (32.0, 36.0),   // Q8_1
        10 => (256.0, 84.0), // Q2_K
        11 => (256.0, 110.0),
        12 => (256.0, 144.0),
        13 => (256.0, 176.0),
        14 => (256.0, 210.0),
        15 => (256.0, 292.0),
        16 => (256.0, 66.0), // IQ2_XXS
        17 => (256.0, 74.0),
        18 => (256.0, 98.0),
        19 => (256.0, 50.0),
        20 => (32.0, 18.0), // IQ4_NL
        21 => (256.0, 110.0),
        22 => (256.0, 82.0),
        23 => (256.0, 136.0),
        24 => (1.0, 1.0), // I8
        25 => (1.0, 2.0),
        26 => (1.0, 4.0),
        27 => (1.0, 8.0),
        28 => (1.0, 8.0), // F64
        29 => (256.0, 56.0),
        30 => (1.0, 2.0), // BF16
        34 => (256.0, 54.0),
        35 => (256.0, 66.0),
        39 => (32.0, 17.0), // MXFP4
        // Types 40-43, from ggml-org/llama.cpp b12436 (unchanged at b12470, b12478, b12499, b12556 and b12670): `blck_size` and `type_size` in
        // `type_traits` (ggml/src/ggml.c), with the structs in ggml/src/ggml-common.h
        // (`ggml_half` is 16 bits) and ggml/include/ggml.h (`ggml_fp8_e4m3_t` is one byte).
        40 => (64.0, 36.0),  // NVFP4: QK_NVFP4 64, block_nvfp4 = 4 scale bytes + 32 of 4-bit values
        41 => (128.0, 18.0), // Q1_0: QK1_0 128, block_q1_0 = half + 16 bytes
        42 => (64.0, 18.0),  // Q2_0: QK2_0 64, block_q2_0 = half + 16 bytes
        43 => (1.0, 1.0),    // F8_E4M3
        // Type 143, from ggml-org/llama.cpp b13710 (`type_traits` in ggml/src/ggml.c, `block_ptq1_0` in
        // ggml/src/ggml-common.h): QK_PTQ1_0 128; qs 24 bytes (120 trits, 5 per byte), qh 2 bytes (8 trits,
        // 4 per byte) and one half scale.
        143 => (128.0, 28.0), // PTQ1_0
        _ => return None,
    })
}

/// Lookup tables over this size are what `--lazy-mode auto` pages from disk.
const LAZY_TABLE_BYTES: f64 = 4.0 * 1024.0 * 1024.0 * 1024.0;

/// Tensor bytes by what they are for, summed over the table.
#[derive(Default)]
struct WeightBytes {
    adapter_tensors: bool,
    total: f64,
    expert: f64,
    ffn: f64,
    table: f64,
    /// A tensor of a type we cannot size: no shares rather than wrong ones.
    unknown_type: bool,
    /// The highest tensor type llama.cpp itself does not know: the one that decides
    /// whether the file is a fork's ([`FORK_WEIGHT_TYPE_FLOOR`]) or merely newer.
    foreign: Option<u32>,
    /// The oldest llama.cpp build that reads every type seen ([`TYPE_REQUIREMENTS`]).
    min_build: Option<u32>,
}

impl WeightBytes {
    fn add(&mut self, name: &str, shape: &[f64], kind: u32) {
        let block = ggml_block(kind);
        let refused = kind >= GGML_TYPE_COUNT || (kind >= FIRST_SPARSE_GGML_TYPE && block.is_none());
        if refused && self.foreign.is_none_or(|f| kind > f) {
            self.foreign = Some(kind);
        }
        if let Some(&(_, build)) = TYPE_REQUIREMENTS.iter().find(|(t, _)| *t == kind) {
            self.min_build = self.min_build.max(Some(build));
        }
        let Some((block, size)) = block else {
            self.unknown_type = true;
            return;
        };
        let bytes = shape.iter().product::<f64>() / block * size;
        self.total += bytes;
        let tail = name.strip_prefix("blk.").and_then(|r| r.split_once('.')).map(|(_, t)| t);
        match tail {
            // llama.cpp's own `--cpu-moe` pattern: `\.ffn_(up|down|gate|gate_up)_(ch|)exps`.
            Some(t) if t.starts_with("ffn_") && (t.contains("_exps") || t.contains("_chexps")) => self.expert += bytes,
            Some(t) if ["ffn_up.", "ffn_down.", "ffn_gate.", "ffn_gate_up."].iter().any(|p| t.starts_with(p)) => {
                self.ffn += bytes
            }
            Some(_) => {}
            None if name.contains("embd")
                && (name.contains("ngram")
                    || name.contains("per_layer")
                    || (bytes >= LAZY_TABLE_BYTES && name != "token_embd.weight")) =>
            {
                self.table += bytes
            }
            None => {}
        }
    }

    /// Shares of the bytes this header lists.
    // shortcut: a split model's shares come from its first shard, which holds the
    // earliest layers; read every shard if a split MoE ever plans visibly wrong.
    fn layout(&self, kv: &[(String, Val)]) -> Option<WeightLayout> {
        if self.unknown_type || self.total <= 0.0 {
            return None;
        }
        Some(WeightLayout {
            expert_share: self.expert / self.total,
            ffn_share: self.ffn / self.total,
            table_share: self.table / self.total,
            experts: num_of(kv, "expert_count"),
            experts_used: num_of(kv, "expert_used_count"),
        })
    }
}

/// The tensor table's attention projections (`blk.N.attn_k`, `attn_v`,
/// `attn_qkv`), which layers are recurrent (`blk.N.ssm_*`), and the bytes of
/// every tensor by kind.
fn tensor_table(r: &mut Reader, count: f64, out: &mut Vec<AttnTensor>, bytes: &mut WeightBytes) -> Result<(), Stop> {
    if count > 1_000_000.0 {
        return Err(Stop::Bad);
    }
    for _ in 0..count as u64 {
        let name = r.string()?;
        let dims = r.u32()?;
        if dims > 8 {
            return Err(Stop::Bad);
        }
        let mut shape = Vec::with_capacity(dims as usize);
        for _ in 0..dims {
            shape.push(r.u64()? as f64);
        }
        let kind = r.u32()?;
        r.u64()?; // offset
        bytes.adapter_tensors |= name.ends_with(".lora_a") || name.ends_with(".lora_b");
        bytes.add(&name, &shape, kind);
        let Some(rest) = name.strip_prefix("blk.") else { continue };
        let Some((layer, tail)) = rest.split_once('.') else { continue };
        let kind = match tail {
            "attn_k.weight" => "k",
            "attn_v.weight" => "v",
            "attn_qkv.weight" => "qkv",
            "indexer.k_proj.weight" => "idx",
            t if t.starts_with("ssm_") => "ssm",
            _ => continue,
        };
        if let (Ok(layer), Some(&width)) = (layer.parse::<usize>(), shape.get(1).or(shape.first())) {
            out.push(AttnTensor { layer, kind, width });
        }
    }
    Ok(())
}

/// Every second or sixth layer slides where the file has a window but no
/// per-layer pattern (llama.cpp's `set_swa_pattern` for these architectures).
fn swa_period(arch: Option<&str>) -> Option<usize> {
    match arch? {
        "gpt-oss" | "gemma2" => Some(2),
        "gemma3" => Some(6),
        _ => None,
    }
}

/// The KV cache per token, layer by layer: a layer with no attention keeps
/// none, nor does a recurrent one (its `attn_qkv` feeds a state, not a
/// cache); the last `shared_kv_layers` reuse earlier layers' cache; a layer with
/// keys but no values tensor is counted as storing both; a fused `attn_qkv`
/// stores the KV heads' keys and values. `None` for a file with no tensors to
/// read it from (the uniform estimate stands).
fn kv_layout(
    kv: &[(String, Val)],
    arrays: &[(String, Vec<f64>)],
    attn: &[AttnTensor],
    tensors: f64,
) -> Option<KvLayout> {
    if tensors == 0.0 {
        return None;
    }
    let array = |suffix: &str| {
        let dotted = format!(".{suffix}");
        arrays.iter().find(|(k, _)| k == suffix || k.ends_with(&dotted)).map(|(_, v)| v)
    };
    let layers = num_of(kv, "block_count")? as usize;
    let shared = num_of(kv, "attention.shared_kv_layers").unwrap_or(0.0) as usize;
    let window = num_of(kv, "attention.sliding_window").unwrap_or(0.0);
    let pattern = array("attention.sliding_window_pattern");
    let period = swa_period(str_of(kv, "general.architecture").as_deref());
    let heads = num_of(kv, "attention.head_count");
    let kv_heads = |i: usize| {
        array("attention.head_count_kv")
            .and_then(|a| a.get(i).copied())
            .or(num_of(kv, "attention.head_count_kv"))
            .or(heads)
    };
    let key_len = num_of(kv, "attention.key_length").or(match (num_of(kv, "embedding_length"), heads) {
        (Some(e), Some(h)) => Some(e / h),
        _ => None,
    });
    let value_len = num_of(kv, "attention.value_length").or(key_len);
    let width = |i: usize, kind: &str| attn.iter().find(|t| t.layer == i && t.kind == kind).map(|t| t.width);
    // A sparse-attention indexer caches a key per cell on each attention layer
    // that has one, in the KV cache's type. A pooled one (Qwen4's QSA, its
    // `compress_ratios`) keeps the raw key and the pooled key side by side
    // (`indexer_kpool_row = 2` in llama.cpp's qwen4exp.cpp, b12969).
    let pool = array("attention.compress_ratios").and_then(|r| r.iter().copied().find(|x| *x > 0.0)).unwrap_or(0.0);
    let indexer_row = num_of(kv, "attention.indexer.key_length").map(|k| if pool > 0.0 { 2.0 * k } else { k });

    let mut layout = KvLayout { sliding_window: window, ..KvLayout::default() };
    for i in 0..layers.saturating_sub(shared) {
        if width(i, "ssm").is_some() {
            continue;
        }
        let per_token = match (width(i, "k"), width(i, "qkv")) {
            (Some(k), _) => k + width(i, "v").unwrap_or(k),
            (None, Some(_)) => match (kv_heads(i), key_len, value_len) {
                (Some(h), Some(kd), Some(vd)) => h * (kd + vd),
                _ => return None,
            },
            (None, None) => continue,
        };
        if let Some(row) = indexer_row
            && width(i, "idx").is_some()
        {
            layout.indexer_per_token += row;
        }
        let sliding = window > 0.0
            && match (pattern, period) {
                (Some(p), _) => p.get(i).is_some_and(|x| *x != 0.0),
                (None, Some(n)) => i % n < n - 1,
                (None, None) => false,
            };
        if sliding {
            layout.sliding_per_token += per_token;
        } else {
            layout.full_per_token += per_token;
        }
    }
    if layout.sliding_per_token == 0.0 {
        layout.sliding_window = 0.0;
    }
    if layout.indexer_per_token > 0.0 {
        layout.indexer_pool = pool;
    }
    Some(layout)
}

/// A canonical, case-sensitive Hugging Face model id. No local paths,
/// revision selectors, URL aliases, or repository-name heuristics.
pub(crate) fn repo_id(value: &str) -> Option<&str> {
    let valid = |part: &str| {
        !part.is_empty()
            && part.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
            && part.as_bytes().last().is_some_and(u8::is_ascii_alphanumeric)
            && part.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
            && !part.contains("..")
            && !part.contains("--")
    };
    let (owner, repo) = value.split_once('/')?;
    (valid(owner) && valid(repo)).then_some(value)
}

fn hf_repo_url(value: &str) -> Option<&str> {
    repo_id(value.strip_prefix("https://huggingface.co/")?.trim_end_matches('/'))
}

fn to_metadata(kv: &[(String, Val)]) -> GgufMetadata {
    let heads = num_of(kv, "attention.head_count");
    let embedding = num_of(kv, "embedding_length");
    let head_dim = num_of(kv, "attention.key_length").or(match (embedding, heads) {
        (Some(e), Some(h)) => Some(e / h),
        _ => None,
    });
    let file_type_id = num_of(kv, "general.file_type");
    let exact = |key: &str| kv.iter().find(|(k, _)| k == key).map(|(_, v)| v);
    let string = |key: &str| match exact(key) {
        Some(Val::Str(s)) => Some(s.as_str()),
        _ => None,
    };
    let lora = string("general.type") == Some("adapter") && string("adapter.type") == Some("lora");
    let single_base = matches!(exact("general.base_model.count"), None | Some(Val::Num(1.0)))
        && !kv.iter().any(|(k, _)| {
            k.strip_prefix("general.base_model.").and_then(|s| s.split_once('.')).is_some_and(|(i, _)| i != "0")
        });
    GgufMetadata {
        dependent_adapter: string("general.type") == Some("adapter"),
        lora,
        adapter_base_repo: (lora && single_base)
            .then(|| string("general.base_model.0.repo_url").and_then(hf_repo_url).map(str::to_string))
            .flatten(),
        source_repo: exact("general.source.repo_url")
            .map_or_else(|| string("general.repo_url"), |_| string("general.source.repo_url"))
            .and_then(hf_repo_url)
            .map(str::to_string),
        architecture: str_of(kv, "general.architecture"),
        name: str_of(kv, "general.name"),
        layers: num_of(kv, "block_count"),
        kv_heads: num_of(kv, "attention.head_count_kv").or(heads),
        head_dim: head_dim.filter(|d| d.is_finite() && *d != 0.0),
        max_context: num_of(kv, "context_length"),
        // A number we do not know says nothing; the library falls back to the file name.
        quantization: file_type_id.and_then(file_type).map(str::to_string),
        parameter_size: str_of(kv, "general.size_label"),
        chat_template: str_of(kv, "tokenizer.chat_template"),
        kv_layout: None,
        weight_layout: None,
        unknown_weight_type: None,
        mtp_layers: num_of(kv, "nextn_predict_layers").filter(|n| *n >= 1.0),
        min_engine_build: ENGINE_REQUIREMENTS
            .iter()
            .filter(|(key, _)| kv.iter().any(|(k, _)| k == key))
            .map(|(_, build)| *build)
            .max(),
    }
}

/// Exact key, else the first architecture-prefixed one (`llama.block_count`).
fn pick<'a>(kv: &'a [(String, Val)], suffix: &str) -> Option<&'a Val> {
    if let Some((_, v)) = kv.iter().find(|(k, _)| k == suffix) {
        return Some(v);
    }
    let dotted = format!(".{suffix}");
    kv.iter().find(|(k, _)| k.ends_with(&dotted)).map(|(_, v)| v)
}

fn num_of(kv: &[(String, Val)], suffix: &str) -> Option<f64> {
    match pick(kv, suffix) {
        Some(Val::Num(n)) if n.is_finite() && *n > 0.0 => Some(*n),
        _ => None,
    }
}

fn str_of(kv: &[(String, Val)], suffix: &str) -> Option<String> {
    match pick(kv, suffix) {
        Some(Val::Str(s)) if !s.is_empty() => Some(s.clone()),
        _ => None,
    }
}

/// A cursor over the header bytes: `Eof` means "the header is longer than
/// what was read", `Bad` means "this is not a GGUF".
struct Reader<'a> {
    buf: &'a [u8],
    at: usize,
}

impl Reader<'_> {
    fn need(&mut self, n: f64) -> Result<usize, Stop> {
        if self.at as f64 + n > self.buf.len() as f64 {
            return Err(Stop::Eof);
        }
        let start = self.at;
        self.at += n as usize;
        Ok(start)
    }

    fn bytes<const N: usize>(&mut self) -> Result<[u8; N], Stop> {
        let at = self.need(N as f64)?;
        let mut out = [0u8; N];
        out.copy_from_slice(&self.buf[at..at + N]);
        Ok(out)
    }

    fn u32(&mut self) -> Result<u32, Stop> {
        Ok(u32::from_le_bytes(self.bytes()?))
    }

    fn u64(&mut self) -> Result<u64, Stop> {
        Ok(u64::from_le_bytes(self.bytes()?))
    }

    fn string(&mut self) -> Result<String, Stop> {
        let len = self.u64()? as f64;
        // A sane key or value is never a gigabyte; treat that as corrupt.
        if len > MAX_SAFE || len > 64.0 * 1024.0 * 1024.0 {
            return Err(Stop::Bad);
        }
        let start = self.need(len)?;
        // `Buffer.toString("utf8")`: malformed sequences replaced, a BOM kept.
        Ok(String::from_utf8_lossy(&self.buf[start..start + len as usize]).into_owned())
    }

    fn typed(&mut self, tag: u32) -> Result<Option<Val>, Stop> {
        let n = |x: f64| Ok(Some(Val::Num(x)));
        match tag {
            0 | 7 => n(self.bytes::<1>()?[0] as f64),
            1 => n(i8::from_le_bytes(self.bytes()?) as f64),
            2 => n(u16::from_le_bytes(self.bytes()?) as f64),
            3 => n(i16::from_le_bytes(self.bytes()?) as f64),
            4 => n(u32::from_le_bytes(self.bytes()?) as f64),
            5 => n(i32::from_le_bytes(self.bytes()?) as f64),
            6 => n(f32::from_le_bytes(self.bytes()?) as f64),
            8 => Ok(Some(Val::Str(self.string()?))),
            10 => n(u64::from_le_bytes(self.bytes()?) as f64),
            11 => n(i64::from_le_bytes(self.bytes()?) as f64),
            12 => n(f64::from_le_bytes(self.bytes()?)),
            9 => {
                self.skip_array()?;
                Ok(None)
            }
            // An unknown type means the next pair's start is lost.
            _ => Err(Stop::Bad),
        }
    }

    /// An array: its values when it is short and numeric (booleans as 0 and 1),
    /// else skipped whole.
    fn array(&mut self) -> Result<Option<Vec<f64>>, Stop> {
        let start = self.at;
        let elem = self.u32()?;
        let count = self.u64()? as f64;
        let numeric = matches!(elem, 0..=7 | 10..=12);
        if !numeric || count > MAX_KEPT_ARRAY {
            self.at = start;
            self.skip_array()?;
            return Ok(None);
        }
        let mut out = Vec::with_capacity(count as usize);
        for _ in 0..count as u64 {
            match self.typed(elem)? {
                Some(Val::Num(n)) => out.push(n),
                _ => return Err(Stop::Bad),
            }
        }
        Ok(Some(out))
    }

    fn skip_array(&mut self) -> Result<(), Stop> {
        let elem = self.u32()?;
        let count = self.u64()? as f64;
        if count > MAX_SAFE {
            return Err(Stop::Bad);
        }
        let fixed = match elem {
            0 | 1 | 7 => Some(1.0),
            2 | 3 => Some(2.0),
            4..=6 => Some(4.0),
            10..=12 => Some(8.0),
            _ => None,
        };
        if let Some(width) = fixed {
            self.need(width * count)?;
            return Ok(());
        }
        if elem == 8 {
            for _ in 0..count as u64 {
                self.string()?;
            }
            return Ok(());
        }
        Err(Stop::Bad)
    }
}
