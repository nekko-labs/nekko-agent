//! Speed estimates: how fast a model build writes (decode) and reads
//! (prefill) on this machine, and the average a typical reply runs at.
//!
//! **Decode** is bound by memory bandwidth. Every written token reads the
//! weights it uses and the conversation's KV cache, and pays a fixed cost on
//! top (kernel launches, sampling), so a token takes
//! `bytes / (efficiency x bandwidth) + overhead`. Both are fitted per backend
//! from llama-bench runs on models of three sizes; the fit is within 4% of each
//! (`feed/source.json`, `calibration`).
//!
//! **Prefill** is bound by compute: two operations per active parameter per
//! prompt token, at `prefill efficiency x FP32 TFLOPS`. The efficiency is above
//! 1 where llama.cpp runs the quantized products on tensor or integer units; it
//! is measured per backend like decode.
//!
//! **The average** is a typical reply's tokens over its whole time: reading the
//! new prompt, then writing the reply deep into the conversation. It is what a
//! person waits for, so it is the figure the app shows, with the parts as its
//! breakdown.
//!
//! A figure measured here (`measured.rs`) or on this class of hardware with the
//! same file stands in for its estimate. Unknown inputs give no figure rather
//! than a guess: a GPU outside the table, a quantization of unknown size, a
//! mixture-of-experts model whose active share is unknown.

use crate::measured::LocalSpeeds;
use crate::recommend::{Feed, Kv, Model, Placement, SpeedBasis};
use serde::{Deserialize, Serialize};

/* ------------------------------------------------------------------ reply */

/// What the average is an average over.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    /// New prompt tokens read before the first word: the user's message and a
    /// file or tool result (the conversation before it is cached).
    pub prompt_tokens: f64,
    pub reply_tokens: f64,
    /// How long the conversation already is, which slows writing a little.
    pub context_tokens: f64,
}

/// A typical reply in a chat with an agent.
pub const TYPICAL_REPLY: Reply = Reply { prompt_tokens: 1000.0, reply_tokens: 500.0, context_tokens: 8000.0 };

/* ----------------------------------------------------------------- inputs */

/// What the device a build runs on can do.
#[derive(Debug, Clone, PartialEq)]
pub struct Device {
    pub placement: Placement,
    /// The hardware table row (`None` for a GPU it does not list).
    pub class_id: Option<String>,
    pub bandwidth_g_bps: Option<f64>,
    /// System-memory bandwidth read from this machine rather than assumed.
    pub bandwidth_probed: bool,
    /// FP32 TFLOPS (the GPU's specification, or the CPU's cores at a nominal rate).
    pub tflops: Option<f64>,
    pub backend: String,
    /// A build too big for the GPU: the share of its layers left in system RAM, and that RAM.
    pub offload: Option<(f64, Box<Device>)>,
}

/// Where a build's size and shape came from, roughest last.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BuildSource {
    /// The feed's own file, read from its GGUF header.
    Feed,
    /// Another build of a model the feed knows: its shape, scaled to this file's size.
    Family,
    /// A mixture of experts sized from its name (`35B-A3B`).
    Name,
    /// A dense model sized from its file.
    Size,
}

/// A model build as the estimate needs it.
#[derive(Debug, Clone, PartialEq)]
pub struct Build {
    /// The weights file (first shard), to find this machine's measurements.
    pub file: Option<String>,
    /// Bytes one decoded token reads.
    pub bytes_per_token: f64,
    /// Parameters each token runs through, for prefill; `None` when the
    /// quantization's bits per weight are unknown.
    pub active_params: Option<f64>,
    pub moe: bool,
    /// KV cache per token of context, when the model's shape is known.
    pub kv: Option<Kv>,
    /// Decode, and prefill when recorded, measured with this file on this class of hardware.
    pub measured: Option<(f64, Option<f64>)>,
    pub source: BuildSource,
}

/// This machine's own measurements, and which machine it is.
pub struct Local<'a> {
    pub speeds: &'a LocalSpeeds,
    pub machine: String,
}

/* ---------------------------------------------------------------- answers */

/// One part of a reply's speed, with where the figure came from.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Part {
    pub tokens_per_second: f64,
    pub basis: SpeedBasis,
    /// How many replies a `measuredHere` figure is the median of.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub samples: Option<usize>,
}

/// What went into a [`Speed`], for the breakdown a person can hover.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedDetail {
    pub reply: Reply,
    /// Writing speed at the reply's point in the conversation.
    pub decode_at_context: f64,
    /// Reading speed; `None` without a compute figure for this device.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prefill: Option<Part>,
    /// Reading the prompt: the wait before the first word.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_token_seconds: Option<f64>,
    /// The whole reply, reading and writing.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply_seconds: Option<f64>,
    pub placement: Placement,
    /// The share of the build that does not fit the GPU and runs from system RAM.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu_share: Option<f64>,
    pub backend: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hardware: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bandwidth_g_bps: Option<f64>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub bandwidth_probed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tflops: Option<f64>,
    pub bytes_per_token: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_params: Option<f64>,
    pub moe: bool,
    pub build: BuildSource,
    /// The backend an efficiency was borrowed from, when one was.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub borrowed_from: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Speed {
    /// Decode tokens/s at the start of a conversation.
    pub tokens_per_second: f64,
    pub basis: SpeedBasis,
    /// How many replies a `measuredHere` figure is the median of.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub samples: Option<usize>,
    /// Reply tokens over the whole reply (reading, then writing) for
    /// `detail.reply`; `None` when reading speed is unknown.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub average_tokens_per_second: Option<f64>,
    pub detail: SpeedDetail,
}

/* ------------------------------------------------------------ calibration */

/// A backend's decode calibration, its own or borrowed.
struct DecodeCal {
    efficiency: f64,
    overhead_s: f64,
    borrowed_from: Option<String>,
}

/// The MoE-to-dense ratio of a pair of figures, from the first backend measuring both.
fn moe_ratio(feed: &Feed, pair: impl Fn(&crate::recommend::Calibration) -> Option<(f64, f64)>) -> Option<f64> {
    feed.calibration.values().find_map(|c| pair(c).map(|(moe, dense)| moe / dense))
}

/// The vendor a hardware row is (`nvidia-rtx-5090` is `nvidia`).
fn vendor_of(class_id: Option<&str>) -> Option<&str> {
    class_id.and_then(|c| c.split('-').next())
}

/// A backend's own calibration, as borrowed when it was measured only on
/// other vendors' hardware (Vulkan on an NVIDIA card says little of an AMD
/// one): `vulkan:nvidia`, which the app reads as "Vulkan on NVIDIA".
fn own_or_vendor_borrowed(backend: &str, cal: &crate::recommend::Calibration, vendor: Option<&str>) -> Option<String> {
    let list = cal.measured_on.as_ref()?;
    let here = vendor?;
    (!list.iter().any(|v| v == here)).then(|| format!("{backend}:{}", list.join("+")))
}

/// Decode efficiency and overhead for a backend. A mixture-of-experts model
/// takes the calibration's MoE efficiency, else its dense one scaled by the
/// ratio measured on another backend (and is then borrowed).
fn decode_cal(feed: &Feed, backend: &str, moe: bool, vendor: Option<&str>) -> Option<DecodeCal> {
    let own = feed.calibration.get(backend)?;
    let (cal, from) = match own.efficiency {
        Some(_) => (own, own_or_vendor_borrowed(backend, own, vendor)),
        None => {
            let from = own.borrowed_from.clone()?;
            (feed.calibration.get(&from)?, Some(from))
        }
    };
    let dense = cal.efficiency?;
    let overhead_s = cal.token_overhead_ms.unwrap_or(0.0) / 1000.0;
    if !moe {
        return Some(DecodeCal { efficiency: dense, overhead_s, borrowed_from: from });
    }
    if let Some(e) = cal.moe_efficiency {
        return Some(DecodeCal { efficiency: e, overhead_s, borrowed_from: from });
    }
    let ratio = moe_ratio(feed, |c| Some((c.moe_efficiency?, c.efficiency?)))?;
    let other = feed.calibration.iter().find(|(_, c)| c.moe_efficiency.is_some()).map(|(k, _)| k.clone());
    Some(DecodeCal { efficiency: dense * ratio, overhead_s, borrowed_from: from.or(other) })
}

/// Prefill efficiency for a backend on a hardware row, and what it was
/// borrowed from: the row's own figure (`prefillClasses`), else the backend's
/// own (borrowed when it is public results, `prefillSource`), else
/// `prefillBorrowedFrom`'s, else `borrowedFrom`'s.
fn prefill_cal(feed: &Feed, backend: &str, moe: bool, class_id: Option<&str>) -> Option<(f64, Option<String>)> {
    let own = feed.calibration.get(backend)?;
    let ratio = || {
        let r = moe_ratio(feed, |c| Some((c.moe_prefill_efficiency?, c.prefill_efficiency?)))?;
        let from = feed.calibration.iter().find(|(_, c)| c.moe_prefill_efficiency.is_some()).map(|(k, _)| k.clone());
        Some((r, from))
    };
    if let Some(row) = class_id.and_then(|id| own.prefill_classes.iter().find(|c| id.starts_with(&c.prefix))) {
        return match (moe, row.moe_efficiency) {
            (false, _) => Some((row.efficiency, None)),
            (true, Some(e)) => Some((e, None)),
            (true, None) => ratio().map(|(r, from)| (row.efficiency * r, from)),
        };
    }
    let (cal, from) = match own.prefill_efficiency {
        Some(_) => {
            (own, own.prefill_source.clone().or_else(|| own_or_vendor_borrowed(backend, own, vendor_of(class_id))))
        }
        None => {
            let from = own.prefill_borrowed_from.clone().or_else(|| own.borrowed_from.clone())?;
            (feed.calibration.get(&from)?, Some(from))
        }
    };
    let dense = cal.prefill_efficiency?;
    if !moe {
        return Some((dense, from));
    }
    if let Some(e) = cal.moe_prefill_efficiency {
        return Some((e, from));
    }
    let (r, other) = ratio()?;
    Some((dense * r, from.or(other)))
}

/* ---------------------------------------------------------------- shapes */

/// Bytes a decoded token reads from the KV cache at `context` tokens: every
/// full-attention layer's whole cache, and a sliding-window layer's window.
/// Less than the cache llama.cpp allocates (`kv_bytes`), which keeps a window
/// per sequence and a micro-batch beside it.
pub fn kv_read_bytes(kv: &Kv, context: f64) -> f64 {
    let swa = if kv.sliding_window > 0.0 { context.min(kv.sliding_window) } else { context };
    kv.full_bytes_per_token * context + kv.swa_bytes_per_token * swa
}

/// Average bits a weight takes in a quantization, as llama.cpp's mixes come
/// out in practice (`Q4_K_M` keeps some tensors at Q6_K). `None` for one this
/// table does not know.
pub fn bits_per_weight(quant: &str) -> Option<f64> {
    let q = quant.trim().to_uppercase();
    let q = q.strip_prefix("UD-").unwrap_or(&q);
    // Longest names first, so `Q4_K_M` is not read as `Q4_K`.
    const TABLE: &[(&str, f64)] = &[
        ("IQ1_S", 1.56),
        ("IQ1_M", 1.75),
        ("TQ1_0", 1.69),
        ("TQ2_0", 2.06),
        ("IQ2_XXS", 2.06),
        ("IQ2_XS", 2.31),
        ("IQ2_S", 2.5),
        ("IQ2_M", 2.7),
        ("Q2_K_XL", 3.0),
        ("Q2_K_L", 3.0),
        ("Q2_K_S", 2.7),
        ("Q2_K", 2.96),
        ("IQ3_XXS", 3.06),
        ("IQ3_XS", 3.3),
        ("IQ3_S", 3.44),
        ("IQ3_M", 3.66),
        ("Q3_K_XL", 4.3),
        ("Q3_K_S", 3.5),
        ("Q3_K_M", 3.91),
        ("Q3_K_L", 4.27),
        ("IQ4_XS", 4.25),
        ("IQ4_NL", 4.5),
        ("MXFP4", 4.25),
        ("Q4_K_XL", 4.9),
        ("Q4_K_S", 4.58),
        ("Q4_K_M", 4.85),
        ("Q4_0", 4.5),
        ("Q4_1", 5.0),
        ("Q5_K_XL", 5.8),
        ("Q5_K_S", 5.54),
        ("Q5_K_M", 5.69),
        ("Q5_0", 5.5),
        ("Q5_1", 6.0),
        ("Q6_K_XL", 6.8),
        ("Q6_K", 6.56),
        ("Q8_K_XL", 8.8),
        ("Q8_0", 8.5),
        ("BF16", 16.0),
        ("F16", 16.0),
        ("FP16", 16.0),
        ("F32", 32.0),
    ];
    TABLE.iter().filter(|(name, _)| q.starts_with(name)).max_by_key(|(name, _)| name.len()).map(|(_, b)| *b)
}

/// `(total, active)` billions of parameters from a mixture-of-experts name:
/// `Qwen3.6-35B-A3B` is 35 and 3, `30b-a3b` too.
pub fn moe_size_from_name(text: &str) -> Option<(f64, f64)> {
    let t = text.to_lowercase();
    let b = t.as_bytes();
    let number_before = |end: usize| -> Option<(f64, usize)> {
        let mut start = end;
        while start > 0 && (b[start - 1].is_ascii_digit() || b[start - 1] == b'.') {
            start -= 1;
        }
        (start < end).then(|| t[start..end].parse().ok().map(|n| (n, start))).flatten()
    };
    for (i, _) in t.match_indices("b-a").chain(t.match_indices("b_a")) {
        let Some((total, _)) = number_before(i) else { continue };
        let rest = &t[i + 3..];
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
        if !digits.is_empty()
            && rest[digits.len()..].starts_with('b')
            && let Ok(active) = digits.parse::<f64>()
            && active > 0.0
            && active < total
        {
            return Some((total, active));
        }
    }
    None
}

/// Names of mixture-of-experts families that do not say their active size.
fn known_moe(text: &str) -> bool {
    let t = text.to_lowercase();
    [
        "moe",
        "mixtral",
        "gpt-oss",
        "deepseek-v",
        "deepseek-r1",
        "kimi-k",
        "glm-4.5",
        "glm-4.6",
        "coder-next",
        "qwen3-next",
    ]
    .iter()
    .any(|m| t.contains(m))
        || {
            // `8x7B`
            let b = t.as_bytes();
            t.match_indices('x').any(|(i, _)| {
                i > 0
                    && b[i - 1].is_ascii_digit()
                    && b.get(i + 1).is_some_and(u8::is_ascii_digit)
                    && t[i..].contains('b')
            })
        }
}

/// The feed model a repository builds, by its id inside the repository's or
/// model's name (`unsloth/gpt-oss-120b-GGUF` builds `gpt-oss-120b`): the
/// longest id that matches, so `qwen3.5-9b` is not taken for `qwen3.5-0.8b`.
fn family<'a>(feed: &'a Feed, names: &[&str]) -> Option<&'a Model> {
    let norm = |s: &str| s.to_lowercase().chars().filter(char::is_ascii_alphanumeric).collect::<String>();
    let hay: Vec<String> = names.iter().map(|n| norm(n)).collect();
    feed.models
        .iter()
        .filter(|m| {
            let id = norm(&m.id);
            hay.iter().any(|h| {
                h.match_indices(&id).any(|(at, _)| !h[at + id.len()..].starts_with(|c: char| c.is_ascii_digit()))
            })
        })
        .max_by_key(|m| m.id.len())
}

fn file_name(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

/// A build from a model page: what the feed knows of it, else its family's
/// shape scaled to this file, else its name and size. `None` when its size is
/// unknown, or it is a mixture of experts whose active share is unknown.
pub fn build_of(feed: &Feed, repo: &str, name: &str, file: &str, quant: &str, size_bytes: f64) -> Option<Build> {
    // NaN too: a size that is not a positive number says nothing.
    if size_bytes.is_nan() || size_bytes <= 0.0 {
        return None;
    }
    let bpw = bits_per_weight(quant);
    let params = |bytes: f64| bpw.map(|b| bytes * 8.0 / b);
    // The feed's own file.
    for m in &feed.models {
        if !m.repo.eq_ignore_ascii_case(repo) {
            continue;
        }
        if let Some(q) = m
            .quants
            .iter()
            .find(|q| q.files.first().is_some_and(|f| file_name(f).eq_ignore_ascii_case(file_name(file))))
        {
            return Some(feed_build(m, q));
        }
    }
    if let Some(m) = family(feed, &[repo, name]) {
        // Its share of the file each token reads (experts routed, lookup tables left out), per quant alike.
        let share = m.quants.iter().map(|q| q.bytes_per_token / q.size_bytes).fold(f64::NAN, f64::max);
        if share.is_finite() && share > 0.0 {
            let bytes = size_bytes * share;
            return Some(Build {
                file: Some(file.to_string()),
                bytes_per_token: bytes,
                active_params: params(bytes),
                moe: m.experts.is_some(),
                kv: Some(m.kv.clone()),
                measured: None,
                source: BuildSource::Family,
            });
        }
    }
    let text = format!("{repo} {name} {file}");
    if let Some((total, active)) = moe_size_from_name(&text) {
        let bytes = size_bytes * active / total;
        return Some(Build {
            file: Some(file.to_string()),
            bytes_per_token: bytes,
            active_params: Some(active * 1e9),
            moe: true,
            kv: None,
            measured: None,
            source: BuildSource::Name,
        });
    }
    if known_moe(&text) {
        return None;
    }
    // A dense model reads nearly all of its file per token: the embedding table is a lookup.
    let bytes = size_bytes * DENSE_READ_SHARE;
    Some(Build {
        file: Some(file.to_string()),
        bytes_per_token: bytes,
        active_params: params(bytes),
        moe: false,
        kv: None,
        measured: None,
        source: BuildSource::Size,
    })
}

/// The share of a dense file a token reads, the middle of the feed's dense models (0.89-1.0).
const DENSE_READ_SHARE: f64 = 0.95;

/// One of the feed's own builds.
pub fn feed_build(m: &Model, q: &crate::recommend::Quant) -> Build {
    Build {
        file: q.files.first().cloned(),
        bytes_per_token: q.bytes_per_token,
        active_params: bits_per_weight(&q.label).map(|b| q.bytes_per_token * 8.0 / b),
        moe: m.experts.is_some(),
        kv: Some(m.kv.clone()),
        measured: None,
        source: BuildSource::Feed,
    }
}

/* -------------------------------------------------------------- estimate */

fn round_tps(tps: f64) -> f64 {
    if tps >= 10.0 { tps.round() } else { (tps * 10.0).round() / 10.0 }
}

/// How fast `build` runs on `device`, for `reply`. `None` when nothing is
/// known: no measurement, and no bandwidth or calibration to estimate from.
pub fn estimate(feed: &Feed, device: &Device, build: &Build, local: &Local, reply: Reply) -> Option<Speed> {
    let vendor = vendor_of(device.class_id.as_deref()).filter(|_| device.placement != Placement::Cpu);
    let cal = decode_cal(feed, &device.backend, build.moe, vendor);
    let bandwidth = device.bandwidth_g_bps.map(|g| g * 1e9);
    // Layers left in system RAM are read from there, at its own pace, one after the other.
    let offload = device.offload.as_ref().map(|(share, cpu)| (*share, cpu.as_ref()));
    let ram = offload.map(|(share, cpu)| {
        (share, decode_cal(feed, &cpu.backend, build.moe, None), cpu.bandwidth_g_bps.map(|g| g * 1e9))
    });
    // Seconds a token reads `bytes`, with this backend's efficiency and overhead.
    let seconds = |bytes: f64| -> Option<f64> {
        let c = cal.as_ref()?;
        match &ram {
            None => Some(bytes / (c.efficiency * bandwidth?) + c.overhead_s),
            Some((share, rc, rbw)) => {
                let rc = rc.as_ref()?;
                Some(
                    bytes * (1.0 - share) / (c.efficiency * bandwidth?)
                        + bytes * share / (rc.efficiency * (*rbw)?)
                        + c.overhead_s,
                )
            }
        }
    };
    let kv_at = |context: f64| build.kv.as_ref().map_or(0.0, |kv| kv_read_bytes(kv, context));
    let here = build.file.as_deref().and_then(|f| local.speeds.speed(f, &local.machine));
    // A class measurement ran with every layer on the GPU; split, it says nothing.
    let measured = build.measured.filter(|_| offload.is_none());
    // Decode at the start of a conversation, and at the reply's point in it.
    let middle = reply.context_tokens + reply.prompt_tokens + reply.reply_tokens / 2.0;
    let (decode, at_context) = if let Some(h) = here {
        // Measured in this machine's own conversations, at whatever lengths they ran.
        (
            Part { tokens_per_second: h.tokens_per_second, basis: SpeedBasis::MeasuredHere, samples: Some(h.samples) },
            h.tokens_per_second,
        )
    } else if let Some((tps, _)) = measured {
        // Measured at the start; the cache's reads are added on top.
        let extra = match (&cal, bandwidth) {
            (Some(c), Some(bw)) => kv_at(middle) / (c.efficiency * bw),
            _ => 0.0,
        };
        (Part { tokens_per_second: tps, basis: SpeedBasis::Measured, samples: None }, 1.0 / (1.0 / tps + extra))
    } else {
        let start = 1.0 / seconds(build.bytes_per_token)?;
        let at = 1.0 / seconds(build.bytes_per_token + kv_at(middle))?;
        let ram_borrowed =
            ram.as_ref().is_some_and(|(_, rc, _)| rc.as_ref().is_some_and(|c| c.borrowed_from.is_some()));
        let basis = if cal.as_ref()?.borrowed_from.is_some() || ram_borrowed {
            SpeedBasis::EstimatedBorrowed
        } else {
            SpeedBasis::Estimated
        };
        (Part { tokens_per_second: start, basis, samples: None }, at)
    };

    let prefill_cal = prefill_cal(
        feed,
        &device.backend,
        build.moe,
        device.class_id.as_deref().filter(|_| device.placement != Placement::Cpu),
    );
    // Tokens a second a device reads a prompt at, from its compute.
    let compute = |cal: &Option<(f64, Option<String>)>, tflops: Option<f64>| -> Option<f64> {
        let (eff, _) = cal.as_ref()?;
        let params = build.active_params.filter(|p| *p > 0.0)?;
        Some(eff * tflops? * 1e12 / (2.0 * params))
    };
    let ram_prefill = offload.map(|(share, cpu)| {
        let cal = self::prefill_cal(feed, &cpu.backend, build.moe, None);
        (share, compute(&cal, cpu.tflops), cal.and_then(|(_, f)| f))
    });
    let prefill = if let Some(h) = build.file.as_deref().and_then(|f| local.speeds.prefill_speed(f, &local.machine)) {
        Some(Part { tokens_per_second: h.tokens_per_second, basis: SpeedBasis::MeasuredHere, samples: Some(h.samples) })
    } else if let Some((_, Some(pp))) = measured {
        Some(Part { tokens_per_second: pp, basis: SpeedBasis::Measured, samples: None })
    } else {
        let gpu = compute(&prefill_cal, device.tflops);
        // Split, each share of the layers takes its own device's time per token.
        let tps = match (&ram_prefill, gpu) {
            (None, g) => g,
            (Some((share, Some(c), _)), Some(g)) => Some(1.0 / ((1.0 - share) / g + share / c)),
            _ => None,
        };
        let borrowed = prefill_cal.as_ref().is_some_and(|(_, f)| f.is_some())
            || ram_prefill.as_ref().is_some_and(|(_, _, f)| f.is_some());
        tps.map(|tokens_per_second| Part {
            tokens_per_second,
            basis: if borrowed { SpeedBasis::EstimatedBorrowed } else { SpeedBasis::Estimated },
            samples: None,
        })
    };

    let first = prefill.as_ref().map(|p| reply.prompt_tokens / p.tokens_per_second);
    let total = first.map(|f| f + reply.reply_tokens / at_context);
    let borrowed_from = [
        cal.as_ref().and_then(|c| c.borrowed_from.clone()).filter(|_| decode.basis == SpeedBasis::EstimatedBorrowed),
        ram.as_ref()
            .and_then(|(_, rc, _)| rc.as_ref().and_then(|c| c.borrowed_from.clone()))
            .filter(|_| decode.basis == SpeedBasis::EstimatedBorrowed),
        prefill_cal
            .and_then(|(_, f)| f)
            .filter(|_| prefill.as_ref().is_some_and(|p| p.basis == SpeedBasis::EstimatedBorrowed)),
    ]
    .into_iter()
    .flatten()
    .next();
    Some(Speed {
        tokens_per_second: if decode.basis == SpeedBasis::MeasuredHere || decode.basis == SpeedBasis::Measured {
            decode.tokens_per_second
        } else {
            decode.tokens_per_second.round()
        },
        basis: decode.basis,
        samples: decode.samples,
        average_tokens_per_second: total.map(|t| round_tps(reply.reply_tokens / t)),
        detail: SpeedDetail {
            reply,
            decode_at_context: round_tps(at_context),
            prefill: prefill.map(|p| Part { tokens_per_second: p.tokens_per_second.round(), ..p }),
            first_token_seconds: first.map(|s| (s * 100.0).round() / 100.0),
            reply_seconds: total.map(|s| (s * 10.0).round() / 10.0),
            placement: device.placement,
            cpu_share: offload.map(|(share, _)| (share * 100.0).round() / 100.0),
            backend: device.backend.clone(),
            hardware: device.class_id.clone(),
            bandwidth_g_bps: device.bandwidth_g_bps,
            bandwidth_probed: device.bandwidth_probed,
            tflops: device.tflops.map(|t| (t * 10.0).round() / 10.0),
            bytes_per_token: build.bytes_per_token.round(),
            active_params: build.active_params.map(|p| (p / 1e8).round() * 1e8),
            moe: build.moe,
            build: build.source,
            borrowed_from,
        },
    })
}

/* ----------------------------------------------------- a model page's builds */

/// One build a model page asks about (`machine:speedEstimates`).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildQuery {
    pub file: String,
    pub quant: String,
    #[serde(default)]
    pub size_bytes: f64,
}

/// `machine:speedEstimates`' argument: a repository and the builds on its page.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildsQuery {
    pub repo: String,
    #[serde(default)]
    pub name: String,
    pub builds: Vec<BuildQuery>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bits_per_weight_reads_the_longest_name_and_ignores_unsloth_prefixes() {
        assert_eq!(bits_per_weight("Q4_K_M"), Some(4.85));
        assert_eq!(bits_per_weight("UD-Q4_K_XL"), Some(4.9));
        assert_eq!(bits_per_weight("q8_0"), Some(8.5));
        assert_eq!(bits_per_weight("IQ2_XXS"), Some(2.06));
        assert_eq!(bits_per_weight("BF16"), Some(16.0));
        assert_eq!(bits_per_weight("Q4_K"), None, "no mix named");
        assert_eq!(bits_per_weight("weird"), None);
    }

    #[test]
    fn a_mixture_of_experts_is_sized_from_its_name() {
        assert_eq!(moe_size_from_name("unsloth/Qwen3.6-35B-A3B-GGUF"), Some((35.0, 3.0)));
        assert_eq!(moe_size_from_name("Qwen3-Coder-30B-A3B-Instruct-Q4_K_M.gguf"), Some((30.0, 3.0)));
        assert_eq!(moe_size_from_name("Nemotron_3_Nano_30B_A3B"), Some((30.0, 3.0)));
        assert_eq!(moe_size_from_name("nemotron-3-nano-30b_a3.5b"), Some((30.0, 3.5)));
        assert_eq!(moe_size_from_name("gemma-4-12b-it"), None);
        assert_eq!(moe_size_from_name("model-7b-a30b"), None, "active above total");
        assert!(known_moe("unsloth/gpt-oss-20b-GGUF"));
        assert!(known_moe("Mixtral-8x7B-Instruct"));
        assert!(!known_moe("gemma-4-12b-it"));
        assert!(!known_moe("Qwen3.5-4B"));
    }

    #[test]
    fn the_kv_read_counts_a_sliding_window_once() {
        let kv = Kv { full_bytes_per_token: 16384.0, swa_bytes_per_token: 327680.0, sliding_window: 1024.0 };
        assert_eq!(kv_read_bytes(&kv, 8192.0), 16384.0 * 8192.0 + 327680.0 * 1024.0);
        assert_eq!(kv_read_bytes(&kv, 512.0), (16384.0 + 327680.0) * 512.0);
    }
}
