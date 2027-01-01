//! Cloud picture models through the user's own OpenRouter provider
//! (spec/agents/media-tools-for-chat-agents.md, plan step 5). The key never
//! leaves the daemon: the agents' tools reach OpenRouter through these
//! channels, which answer with models, prices and pictures only.
//!
//! - `media:cloudModels`: the picture models of every enabled OpenRouter
//!   provider (`GET {base}/images/models`), each with its price per picture
//!   from its endpoints (`GET {base}/images/models/{id}/endpoints`). Only
//!   models priced per picture, or per megapixel (estimated at one megapixel),
//!   are listed: a paid call shows its price before it runs. Cached an hour.
//! - `media:cloudImage`: one picture (`POST {base}/images`, `n: 1`), with
//!   pictures to edit as `input_references`; answers `{ b64, mediaType, costUsd }`,
//!   the cost being OpenRouter's own `usage.cost`.

use crate::routes::Ctx;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const CHANNELS: &[&str] = &[
    "media:cloudModels",
    "media:cloudImage",
    "media:cloudVideoModels",
    "media:cloudVideoStart",
    "media:cloudVideoPoll",
    "media:cloudVideoFetch",
];

const DEFAULT_BASE: &str = "https://openrouter.ai/api/v1";

/// A client that tells OpenRouter the requests are Nekko Agent's, as chat does.
fn client() -> reqwest::Client {
    let headers = nekko_agent::providers::openai_compat::OPENROUTER_ATTRIBUTION
        .iter()
        .filter_map(|(k, v)| {
            Some((
                reqwest::header::HeaderName::from_bytes(k.as_bytes()).ok()?,
                reqwest::header::HeaderValue::from_static(v),
            ))
        })
        .collect();
    reqwest::Client::builder().default_headers(headers).build().unwrap_or_default()
}
const LIST_TTL: Duration = Duration::from_secs(60 * 60);
const LIST_TIMEOUT: Duration = Duration::from_secs(20);
const IMAGE_TIMEOUT: Duration = Duration::from_secs(5 * 60);

/// A request that got no reply from OpenRouter.
const UNREACHABLE: &str = "OpenRouter could not be reached.";
/// Said after a paid request was lost on the way: it may have arrived.
const MAY_BE_CHARGED: &str = " If it reached OpenRouter before the connection dropped, it may still be charged.";

/// Why a paid request got no reply: this computer's lost connection when the
/// probes confirm it (connectivity.rs), otherwise OpenRouter being unreachable.
async fn unreachable(ctx: &Ctx, what: &str) -> String {
    if ctx.turns.connectivity().confirm_offline().await {
        format!("{}{MAY_BE_CHARGED}", crate::connectivity::tool_lost(what))
    } else {
        UNREACHABLE.into()
    }
}

/// The id an agent names a cloud model by: `openrouter:<provider id>:<model id>`.
pub fn cloud_id(provider_id: &str, model: &str) -> String {
    format!("openrouter:{provider_id}:{model}")
}

/// `(provider id, model id)` of a cloud id.
pub fn parse_cloud_id(id: &str) -> Option<(&str, &str)> {
    let rest = id.strip_prefix("openrouter:")?;
    let (provider, model) = rest.split_once(':')?;
    (!provider.is_empty() && !model.is_empty()).then_some((provider, model))
}

/// Each provider's listed models and when they were read.
type Listed = Mutex<HashMap<String, (Instant, Vec<Value>)>>;

fn cache() -> &'static Listed {
    static CACHE: std::sync::OnceLock<Listed> = std::sync::OnceLock::new();
    CACHE.get_or_init(Mutex::default)
}

/// Every channel takes the chat it works for as `sessionId` in its first
/// argument (`{ sessionId }` for the lists): the OpenRouter providers, and
/// the key that pays, are that chat's profile's. Without one, the active
/// profile's.
pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    let req = args.first().unwrap_or(&Value::Null);
    let chat = req.get("sessionId").and_then(Value::as_str);
    match channel {
        "media:cloudModels" => Ok(Value::Array(models(ctx, chat).await)),
        "media:cloudImage" => image(ctx, chat, req).await,
        "media:cloudVideoModels" => Ok(Value::Array(video_models(ctx, chat).await)),
        "media:cloudVideoStart" => video_start(ctx, chat, req).await,
        "media:cloudVideoPoll" => video_poll(ctx, chat, req).await,
        "media:cloudVideoFetch" => video_fetch(ctx, chat, req).await,
        _ => Err(format!("unknown channel {channel}")),
    }
}

/// The enabled OpenRouter providers' ids.
async fn providers(ctx: &Ctx, chat: Option<&str>) -> Vec<String> {
    let settings = crate::settings::of_chat_or_active(ctx, chat).await;
    settings
        .get("providers")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|p| p.get("kind").and_then(Value::as_str) == Some("openrouter"))
        .filter(|p| p.get("enabled") != Some(&Value::Bool(false)))
        .filter_map(|p| p.get("id").and_then(Value::as_str).map(str::to_string))
        .collect()
}

/// A provider's base URL and key, resolved in the daemon.
async fn access(ctx: &Ctx, chat: Option<&str>, provider_id: &str) -> Result<(String, String), String> {
    let p = crate::providers::resolve_provider_in(ctx, chat, provider_id).await?;
    let base = p
        .get("baseUrl")
        .and_then(Value::as_str)
        .filter(|b| !b.trim().is_empty())
        .unwrap_or(DEFAULT_BASE)
        .trim_end_matches('/')
        .to_string();
    let key = p
        .get("apiKey")
        .and_then(Value::as_str)
        .filter(|k| !k.is_empty())
        .ok_or("This OpenRouter provider has no key.")?;
    Ok((base, key.to_string()))
}

async fn models(ctx: &Ctx, chat: Option<&str>) -> Vec<Value> {
    let mut out = Vec::new();
    for provider in providers(ctx, chat).await {
        if let Some((at, list)) = cache().lock().unwrap_or_else(|e| e.into_inner()).get(&provider).cloned()
            && at.elapsed() < LIST_TTL
        {
            out.extend(list);
            continue;
        }
        let Ok(list) = list_provider(ctx, chat, &provider).await else { continue };
        cache().lock().unwrap_or_else(|e| e.into_inner()).insert(provider.clone(), (Instant::now(), list.clone()));
        out.extend(list);
    }
    out
}

async fn list_provider(ctx: &Ctx, chat: Option<&str>, provider: &str) -> Result<Vec<Value>, String> {
    let (base, key) = access(ctx, chat, provider).await?;
    let client = client();
    let get = |url: String| {
        let (client, key) = (client.clone(), key.clone());
        async move {
            let res = client.get(url).bearer_auth(key).timeout(LIST_TIMEOUT).send().await.map_err(|e| e.to_string())?;
            if !res.status().is_success() {
                return Err(format!("OpenRouter answered HTTP {}", res.status().as_u16()));
            }
            res.json::<Value>().await.map_err(|e| e.to_string())
        }
    };
    let listed = get(format!("{base}/images/models")).await?;
    let rows: Vec<Value> = listed.get("data").and_then(Value::as_array).cloned().unwrap_or_default();
    let priced =
        futures_util::future::join_all(
            rows.iter().map(|m| {
                let id = m.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
                let get = &get;
                let base = &base;
                async move {
                    get(format!("{base}/images/models/{id}/endpoints")).await.ok().and_then(|e| price_per_picture(&e))
                }
            }),
        )
        .await;
    Ok(rows.iter().zip(priced).filter_map(|(m, price)| model_row(provider, m, price?)).collect())
}

/// A listed model as `media_models` shows it, or `None` when it makes no pictures.
pub fn model_row(provider: &str, m: &Value, (price, exact): (f64, bool)) -> Option<Value> {
    let id = m.get("id").and_then(Value::as_str)?;
    let arch = m.get("architecture").unwrap_or(&Value::Null);
    let has = |k: &str, v: &str| arch.get(k).and_then(Value::as_array).is_some_and(|a| a.iter().any(|x| x == v));
    if !has("output_modalities", "image") {
        return None;
    }
    let mut can = vec!["create"];
    if has("input_modalities", "image") {
        can.push("edit");
    }
    // Vectorization models (Recraft's vector models, Quiver) answer `output_format: svg`.
    let named = format!("{} {}", id, m.get("name").and_then(Value::as_str).unwrap_or_default()).to_lowercase();
    if ["vector", "svg", "quiver"].iter().any(|w| named.contains(w)) {
        can.push("vector");
    }
    let name = m.get("name").and_then(Value::as_str).unwrap_or(id);
    Some(json!({
        "id": cloud_id(provider, id), "name": name, "capabilities": can, "defaults": {},
        "source": "cloud", "via": "OpenRouter", "priceUsd": price, "priceExact": exact,
    }))
}

/// The lowest price of one output picture over a model's endpoints: per
/// picture (exact), else per megapixel at one megapixel (an estimate).
/// `None` when no endpoint prices pictures that way.
pub fn price_per_picture(endpoints: &Value) -> Option<(f64, bool)> {
    let mut records = Vec::new();
    collect_pricing(endpoints, &mut records, 0);
    let pick = |unit: &str| {
        records
            .iter()
            .filter(|p| p.get("billable").and_then(Value::as_str) == Some("output_image"))
            .filter(|p| p.get("unit").and_then(Value::as_str) == Some(unit))
            .filter_map(|p| p.get("cost_usd").and_then(|c| c.as_f64().or_else(|| c.as_str()?.parse().ok())))
            .filter(|c| c.is_finite() && *c >= 0.0)
            .fold(None, |m: Option<f64>, c| Some(m.map_or(c, |m| m.min(c))))
    };
    pick("image").map(|p| (p, true)).or_else(|| pick("megapixel").map(|p| (p * 1.05, false)))
}

fn collect_pricing(v: &Value, out: &mut Vec<Value>, depth: usize) {
    if depth > 6 {
        return;
    }
    match v {
        Value::Object(o) => {
            if let Some(Value::Array(p)) = o.get("pricing") {
                out.extend(p.iter().cloned());
            }
            for (k, x) in o {
                if k != "pricing" {
                    collect_pricing(x, out, depth + 1);
                }
            }
        }
        Value::Array(a) => a.iter().for_each(|x| collect_pricing(x, out, depth + 1)),
        _ => {}
    }
}

/// One picture: `{ id, prompt, aspectRatio?, images? }` in, `{ b64, mediaType, costUsd }` out.
async fn image(ctx: &Ctx, chat: Option<&str>, req: &Value) -> Result<Value, String> {
    let id = req.get("id").and_then(Value::as_str).unwrap_or_default();
    let (provider, model) = parse_cloud_id(id).ok_or("Not a cloud picture model.")?;
    if !providers(ctx, chat).await.iter().any(|p| p == provider) {
        return Err("That OpenRouter provider is not set up or is turned off.".into());
    }
    let (base, key) = access(ctx, chat, provider).await?;
    let mut body = json!({
        "model": model, "prompt": req.get("prompt").cloned().unwrap_or(Value::Null), "n": 1,
        "output_format": if req.get("format").and_then(Value::as_str) == Some("svg") { "svg" } else { "png" },
    });
    if let Some(r) = req.get("aspectRatio").and_then(Value::as_str) {
        body["aspect_ratio"] = json!(r);
    }
    let refs: Vec<Value> = req
        .get("images")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|u| json!({ "type": "image_url", "image_url": { "url": u } }))
        .collect();
    if !refs.is_empty() {
        body["input_references"] = Value::Array(refs);
    }
    let res = client().post(format!("{base}/images")).bearer_auth(key).json(&body).timeout(IMAGE_TIMEOUT).send().await;
    let Ok(res) = res else { return Err(unreachable(ctx, "the picture request").await) };
    let status = res.status();
    let answer: Value = match res.json().await {
        Ok(a) => a,
        Err(e) if e.is_decode() => return Err(e.to_string()),
        Err(_) => return Err(unreachable(ctx, "the picture request").await),
    };
    let first = answer.get("data").and_then(Value::as_array).and_then(|d| d.first());
    let Some(b64) = first.and_then(|d| d.get("b64_json")).and_then(Value::as_str).filter(|_| status.is_success())
    else {
        let why = answer.pointer("/error/message").and_then(Value::as_str).unwrap_or("no picture came back");
        return Err(format!("OpenRouter: {why} (HTTP {}).", status.as_u16()));
    };
    Ok(json!({
        "b64": b64,
        "mediaType": first.and_then(|d| d.get("media_type")).cloned().unwrap_or(json!("image/png")),
        "costUsd": answer.pointer("/usage/cost").cloned().unwrap_or(Value::Null),
    }))
}

// ---- Clips (`/videos`): a job that runs for minutes, priced per second. ----

fn video_cache() -> &'static Listed {
    static CACHE: std::sync::OnceLock<Listed> = std::sync::OnceLock::new();
    CACHE.get_or_init(Mutex::default)
}

/// The video models of every enabled OpenRouter provider (`GET {base}/videos/models`),
/// as clip choices: durations, resolutions, whether it can start from a picture,
/// and its per-second rates (`pricing_skus`). Cached an hour.
async fn video_models(ctx: &Ctx, chat: Option<&str>) -> Vec<Value> {
    let mut out = Vec::new();
    for provider in providers(ctx, chat).await {
        if let Some((at, list)) = video_cache().lock().unwrap_or_else(|e| e.into_inner()).get(&provider).cloned()
            && at.elapsed() < LIST_TTL
        {
            out.extend(list);
            continue;
        }
        let Ok((base, key)) = access(ctx, chat, &provider).await else { continue };
        let read = client().get(format!("{base}/videos/models")).bearer_auth(key).timeout(LIST_TIMEOUT).send().await;
        let Ok(res) = read else { continue };
        let Ok(listed) = res.json::<Value>().await else { continue };
        let list: Vec<Value> = listed
            .get("data")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|m| video_row(&provider, m))
            .collect();
        video_cache()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(provider.clone(), (Instant::now(), list.clone()));
        out.extend(list);
    }
    out
}

/// A listed video model as a clip choice, or `None` when it has no priced durations.
pub fn video_row(provider: &str, m: &Value) -> Option<Value> {
    let id = m.get("id").and_then(Value::as_str)?;
    let durations: Vec<u64> =
        m.get("supported_durations").and_then(Value::as_array)?.iter().filter_map(Value::as_u64).collect();
    if durations.is_empty() {
        return None;
    }
    let strings = |k: &str| -> Vec<String> {
        m.get(k).and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect()
    };
    let resolutions = strings("supported_resolutions");
    let skus = m.get("pricing_skus").cloned().unwrap_or(json!({}));
    // At least the cheapest clip must be priced, or a paid call could not show its price.
    let first = resolutions.first().map(String::as_str);
    rate_per_second(&skus, false, first).or_else(|| rate_per_second(&skus, true, first))?;
    let audio = m.get("generate_audio").is_some_and(|a| a != &Value::Bool(false))
        || skus.as_object().is_some_and(|o| o.keys().any(|k| k.contains("with_audio")));
    let frames = m.get("supported_frame_images").is_some_and(|f| match f {
        Value::Array(a) => a.iter().any(|x| x == "first_frame"),
        Value::Bool(b) => *b,
        _ => false,
    });
    Some(json!({
        "id": cloud_id(provider, id), "name": m.get("name").and_then(Value::as_str).unwrap_or(id),
        "source": "cloud", "via": "OpenRouter", "durations": durations, "resolutions": resolutions,
        "aspectRatios": strings("supported_aspect_ratios"), "audio": audio, "firstFrame": frames, "pricing": skus,
    }))
}

/// The resolution a SKU name is for (`..._1080p`, `..._4k`), or `None` for the base rate.
fn sku_resolution(name: &str) -> Option<String> {
    let lower = name.to_lowercase();
    let last = lower.rsplit(['_', '-']).next()?;
    let tagged = last.ends_with('p') && last[..last.len() - 1].chars().all(|c| c.is_ascii_digit()) && last.len() > 1
        || (last.ends_with('k') && last[..last.len() - 1].chars().all(|c| c.is_ascii_digit()) && last.len() > 1);
    tagged.then(|| last.to_string())
}

/// The price of one second of clip with or without audio at `resolution`,
/// from a model's `pricing_skus` (dollars as decimal strings): a SKU for that
/// resolution wins over the base one, and one naming the audio choice over
/// one that does not. `None` when nothing prices that clip.
pub fn rate_per_second(skus: &Value, audio: bool, resolution: Option<&str>) -> Option<f64> {
    let want_res = resolution.map(str::to_lowercase);
    let mut best: Option<(u8, f64)> = None;
    for (name, v) in skus.as_object()? {
        let Some(price) = v.as_f64().or_else(|| v.as_str()?.parse().ok()).filter(|p: &f64| p.is_finite() && *p >= 0.0)
        else {
            continue;
        };
        let lower = name.to_lowercase();
        let says_without = lower.contains("without_audio") || lower.contains("no_audio");
        let says_with = !says_without && lower.contains("with_audio");
        let audio_score = match (says_with, says_without) {
            (true, _) if audio => 2,
            (_, true) if !audio => 2,
            (false, false) => 1,
            _ => continue,
        };
        let res_score = match (sku_resolution(name), &want_res) {
            (Some(r), Some(w)) if &r == w => 2,
            (Some(_), _) => continue,
            (None, _) => 1,
        };
        let score = audio_score * 2 + res_score;
        if best.is_none_or(|(s, _)| score > s) {
            best = Some((score, price));
        }
    }
    best.map(|(_, p)| p)
}

/// Start a clip: `{ id, prompt, duration, resolution?, aspectRatio?, audio, firstFrame? }` → `{ jobId }`.
async fn video_start(ctx: &Ctx, chat: Option<&str>, req: &Value) -> Result<Value, String> {
    let id = req.get("id").and_then(Value::as_str).unwrap_or_default();
    let (provider, model) = parse_cloud_id(id).ok_or("Not a cloud video model.")?;
    if !providers(ctx, chat).await.iter().any(|p| p == provider) {
        return Err("That OpenRouter provider is not set up or is turned off.".into());
    }
    let (base, key) = access(ctx, chat, provider).await?;
    let mut body = json!({
        "model": model, "prompt": req.get("prompt").cloned().unwrap_or(Value::Null),
        "duration": req.get("duration").cloned().unwrap_or(Value::Null),
        "generate_audio": req.get("audio") == Some(&Value::Bool(true)),
    });
    for (from, to) in [("resolution", "resolution"), ("aspectRatio", "aspect_ratio")] {
        if let Some(v) = req.get(from).filter(|v| v.is_string()) {
            body[to] = v.clone();
        }
    }
    if let Some(f) = req.get("firstFrame").and_then(Value::as_str) {
        body["frame_images"] = json!([{ "type": "image_url", "image_url": { "url": f }, "frame_type": "first_frame" }]);
    }
    let res = client().post(format!("{base}/videos")).bearer_auth(key).json(&body).timeout(LIST_TIMEOUT).send().await;
    let Ok(res) = res else { return Err(unreachable(ctx, "the clip request").await) };
    let status = res.status();
    let answer: Value = match res.json().await {
        Ok(a) => a,
        Err(e) if e.is_decode() => return Err(e.to_string()),
        Err(_) => return Err(unreachable(ctx, "the clip request").await),
    };
    match answer.get("id").and_then(Value::as_str).filter(|_| status.is_success()) {
        Some(job) => Ok(json!({ "jobId": cloud_id(provider, job) })),
        None => {
            let why = answer.pointer("/error/message").and_then(Value::as_str).unwrap_or("the clip was not started");
            Err(format!("OpenRouter: {why} (HTTP {}).", status.as_u16()))
        }
    }
}

/// A clip's state: `{ jobId }` → `{ status, costUsd, error? }`.
async fn video_poll(ctx: &Ctx, chat: Option<&str>, req: &Value) -> Result<Value, String> {
    let (provider, job) =
        parse_cloud_id(req.get("jobId").and_then(Value::as_str).unwrap_or_default()).ok_or("Not a clip job.")?;
    let (base, key) = access(ctx, chat, provider).await?;
    let res = client()
        .get(format!("{base}/videos/{job}"))
        .bearer_auth(key)
        .timeout(LIST_TIMEOUT)
        .send()
        .await
        .map_err(|_| UNREACHABLE.to_string())?;
    let answer: Value = res.json().await.map_err(|e| e.to_string())?;
    Ok(json!({
        "status": answer.get("status").cloned().unwrap_or(Value::Null),
        "costUsd": answer.pointer("/usage/cost").cloned().unwrap_or(Value::Null),
        "error": answer.get("error").map(|e| e.get("message").cloned().unwrap_or(e.clone())).unwrap_or(Value::Null),
    }))
}

/// A finished clip's file: `{ jobId }` → `{ b64, mediaType }`.
async fn video_fetch(ctx: &Ctx, chat: Option<&str>, req: &Value) -> Result<Value, String> {
    use base64::Engine as _;
    let (provider, job) =
        parse_cloud_id(req.get("jobId").and_then(Value::as_str).unwrap_or_default()).ok_or("Not a clip job.")?;
    let (base, key) = access(ctx, chat, provider).await?;
    let res = client()
        .get(format!("{base}/videos/{job}/content?index=0"))
        .bearer_auth(key)
        .timeout(IMAGE_TIMEOUT)
        .send()
        .await
        .map_err(|_| UNREACHABLE.to_string())?;
    if !res.status().is_success() {
        return Err(format!("OpenRouter would not hand over the clip (HTTP {}).", res.status().as_u16()));
    }
    let media = res.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("video/mp4").to_string();
    let bytes = res.bytes().await.map_err(|e| e.to_string())?;
    Ok(json!({ "b64": base64::engine::general_purpose::STANDARD.encode(bytes), "mediaType": media }))
}

/// The common aspect ratio nearest a picture size (`1344x768` → `16:9`):
/// providers take a fixed set, not any fraction.
pub fn aspect_ratio(width: u64, height: u64) -> String {
    const RATIOS: [(u64, u64); 9] = [(1, 1), (16, 9), (9, 16), (4, 3), (3, 4), (3, 2), (2, 3), (21, 9), (9, 21)];
    let want = (width.max(1) as f64 / height.max(1) as f64).ln();
    let (w, h) = RATIOS
        .iter()
        .min_by(|a, b| {
            let d = |r: &(u64, u64)| ((r.0 as f64 / r.1 as f64).ln() - want).abs();
            d(a).total_cmp(&d(b))
        })
        .copied()
        .unwrap_or((1, 1));
    format!("{w}:{h}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_attribution_header_is_sent() {
        let names = nekko_agent::providers::openai_compat::OPENROUTER_ATTRIBUTION;
        assert!(names.iter().all(|(k, _)| reqwest::header::HeaderName::from_bytes(k.as_bytes()).is_ok()));
    }

    #[test]
    fn cloud_ids_round_trip_and_reject_anything_else() {
        let id = cloud_id("p_or", "google/gemini-3-pro-image");
        assert_eq!(id, "openrouter:p_or:google/gemini-3-pro-image");
        assert_eq!(parse_cloud_id(&id), Some(("p_or", "google/gemini-3-pro-image")));
        assert_eq!(parse_cloud_id("z-image-turbo"), None);
        assert_eq!(parse_cloud_id("openrouter::x"), None);
    }

    #[test]
    fn a_price_per_picture_wins_over_one_per_megapixel_and_tokens_list_nothing() {
        let endpoints = json!({ "data": { "endpoints": [
            { "provider": "a", "pricing": [{ "billable": "output_image", "unit": "image", "cost_usd": "0.04" }, { "billable": "input_image", "unit": "image", "cost_usd": 0.001 }] },
            { "provider": "b", "pricing": [{ "billable": "output_image", "unit": "image", "cost_usd": 0.035 }] },
        ] } });
        assert_eq!(price_per_picture(&endpoints), Some((0.035, true)));
        let mp = json!([{ "pricing": [{ "billable": "output_image", "unit": "megapixel", "cost_usd": 0.02 }] }]);
        let (p, exact) = price_per_picture(&mp).unwrap();
        assert!(!exact && (p - 0.021).abs() < 1e-9);
        let tokens = json!([{ "pricing": [{ "billable": "output_image", "unit": "token", "cost_usd": 0.00003 }] }]);
        assert_eq!(price_per_picture(&tokens), None);
    }

    #[test]
    fn a_listed_model_says_what_it_can_do_and_what_it_costs() {
        let m = json!({ "id": "google/gemini-3-pro-image", "name": "Nano Banana Pro",
            "architecture": { "input_modalities": ["text", "image"], "output_modalities": ["image", "text"] } });
        let row = model_row("p_or", &m, (0.04, true)).unwrap();
        assert_eq!(row["capabilities"], json!(["create", "edit"]));
        assert_eq!((row["source"].clone(), row["priceUsd"].clone()), (json!("cloud"), json!(0.04)));
        let text = json!({ "id": "x", "architecture": { "output_modalities": ["text"] } });
        assert!(model_row("p_or", &text, (0.01, true)).is_none());
    }

    #[test]
    fn a_clip_second_is_priced_by_its_audio_and_resolution() {
        let veo = json!({ "duration_seconds_with_audio": "0.40", "duration_seconds_with_audio_4k": "0.60",
            "duration_seconds_without_audio": "0.20", "duration_seconds_without_audio_4k": "0.40" });
        assert_eq!(rate_per_second(&veo, false, Some("720p")), Some(0.20));
        assert_eq!(rate_per_second(&veo, true, Some("1080p")), Some(0.40));
        assert_eq!(rate_per_second(&veo, false, Some("4K")), Some(0.40));
        assert_eq!(rate_per_second(&veo, true, Some("4k")), Some(0.60));
        // The guide's other naming: one rate, and a 1080p one.
        let plain = json!({ "per-video-second": "0.10", "per-video-second-1080p": "0.15" });
        assert_eq!(rate_per_second(&plain, false, Some("720p")), Some(0.10));
        assert_eq!(rate_per_second(&plain, true, Some("1080p")), Some(0.15));
        assert_eq!(rate_per_second(&json!({}), false, None), None);
    }

    #[test]
    fn a_listed_video_model_is_a_clip_choice_only_when_priced() {
        let m = json!({ "id": "google/veo-3.1", "name": "Veo 3.1", "supported_durations": [4, 6, 8],
            "supported_resolutions": ["720p", "1080p"], "supported_frame_images": ["first_frame", "last_frame"],
            "generate_audio": true, "pricing_skus": { "duration_seconds_without_audio": "0.20", "duration_seconds_with_audio": "0.40" } });
        let row = video_row("p_or", &m).unwrap();
        assert_eq!(row["id"], "openrouter:p_or:google/veo-3.1");
        assert_eq!((row["audio"].clone(), row["firstFrame"].clone()), (json!(true), json!(true)));
        assert_eq!(row["durations"], json!([4, 6, 8]));
        let unpriced = json!({ "id": "x", "supported_durations": [5], "pricing_skus": {} });
        assert!(video_row("p_or", &unpriced).is_none());
    }

    #[test]
    fn sizes_become_the_nearest_common_aspect_ratio() {
        assert_eq!(aspect_ratio(1024, 1024), "1:1");
        assert_eq!(aspect_ratio(1344, 768), "16:9");
        assert_eq!(aspect_ratio(768, 1344), "9:16");
        assert_eq!(aspect_ratio(1152, 896), "4:3");
    }
}
