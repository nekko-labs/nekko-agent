//! What acquiring a model fetches, as plans the download queue runs: one
//! quantization of a catalog model, the companion files a model on disk is
//! missing, an image model's text encoders and VAE; and what a finished
//! download sets up (the GPU-first preset). Ports of the engine facade's
//! `modelDownloadPlan`, `sourceRepoFor`, `companionsPlan`,
//! `imageCompanionsPlan`, `finishedModelJobs`, `downloadedModel` and
//! `gpuFirstPreset`, and of `image-companions.ts`, held to them by
//! `tests/golden/downloads.json`.

use crate::capacity::{self, AutoFitInput, Hardware, PlanOptions};
use crate::catalog::hf_file_url;
use crate::folders::companions_dir;
use crate::library::{default_context_tokens, model_facts_for, model_modality};
use crate::{js_round, num};
use nekko_tools::nodefs;
use nekko_tools::path::native as path;
use regress::Regex;
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::sync::OnceLock;

fn re(pattern: &str, flags: &str) -> Regex {
    Regex::with_flags(pattern, flags).expect("a valid built-in pattern")
}

fn test(r: &Regex, s: &str) -> bool {
    r.find(s).is_some()
}

/// A string field, or `""` as a template literal prints `undefined`/`null`...
/// only where the TS would print the value itself.
fn text(v: Option<&Value>) -> String {
    v.map(nekko_js::display).unwrap_or_else(|| "undefined".into())
}

fn last_segment(file: &str) -> &str {
    file.rsplit('/').next().unwrap_or(file)
}

/// `{ ok: false, message }`.
pub fn refusal(message: impl Into<String>) -> Value {
    json!({ "ok": false, "message": message.into() })
}

/* ------------------------------------------------------- catalog models */

/// The downloads one quantization of a catalog model takes (`modelDownloadPlan`):
/// `{ ok, message, main, extras, verifyGguf }`, or a refusal.
pub fn model_download_plan(
    model: &Value,
    model_id: &str,
    quant_label: &str,
    models_dir: &str,
    landed: &dyn Fn(&str) -> bool,
) -> Value {
    let quants = model.get("quants").and_then(Value::as_array);
    let quant = quants
        .and_then(|q| q.iter().find(|q| q.get("label").and_then(Value::as_str) == Some(quant_label)))
        .or_else(|| quants.and_then(|q| q.first()));
    let (Some(_), Some(quant)) = (model.as_object(), quant) else {
        return refusal("That model is no longer published.");
    };
    let name = text(model.get("name"));
    let label = text(quant.get("label"));
    let file = text(quant.get("file"));
    let folder = quant.get("format").and_then(Value::as_str).filter(|f| matches!(*f, "mlx" | "safetensors"));
    let mlx = folder.is_some();
    let kind = if let Some(folder) = folder {
        folder
    } else {
        let tags: Vec<String> = model
            .get("tags")
            .and_then(Value::as_array)
            .map(|t| t.iter().map(|x| if x.is_null() { String::new() } else { nekko_js::display(x) }).collect())
            .unwrap_or_default();
        let pipeline = model.get("pipelineTag").filter(|p| !p.is_null()).map(nekko_js::display).unwrap_or_default();
        model_modality(None, Some(&format!("{name} {model_id} {} {pipeline} {file}", tags.join(" "))), false, None)
    };
    let repo_dir = model_id.replacen('/', "_", 1);
    let dest_for = |f: &str| path::join(&[models_dir, kind, &repo_dir, last_segment(f)]);
    let job_id = format!("model:{model_id}:{label}");
    let group_label = format!("{name} · {label}");
    let main = json!({
        "id": job_id,
        "kind": "model",
        "label": group_label,
        "target": model_id,
        "url": hf_file_url(model_id, &file),
        "dest": dest_for(&file),
        "group": job_id,
        "groupLabel": group_label,
        "file": file,
    });
    let mut extras = Vec::new();
    for extra in quant.get("extraFiles").and_then(Value::as_array).into_iter().flatten() {
        let extra = nekko_js::display(extra);
        let dest = dest_for(&extra);
        // Sidecars are shared across quants; one already on disk is not fetched again.
        if landed(&dest) {
            continue;
        }
        extras.push(json!({
            "id": format!("{job_id}:{extra}"),
            "kind": "model",
            "label": format!("{name} · {}", last_segment(&extra)),
            "target": model_id,
            "url": hf_file_url(model_id, &extra),
            "dest": dest,
            "group": job_id,
            "groupLabel": group_label,
            "file": extra,
        }));
    }
    let mut message = format!("Downloading {name} ({label}).");
    if kind == "image"
        && let Some(set) = image_companion_set_for(&json!({ "name": name, "path": main["dest"] }))
    {
        if set["manualSetup"] == true {
            message = format!("Downloading {name} ({label}) weights only. Supporting files must be set up separately.");
        } else if set["files"].as_array().is_some_and(|files| files.iter().any(|f| f.get("licenseUrl").is_some())) {
            message = format!("Downloading {name} ({label}) with its text encoder and compact decoder.");
        }
    }
    json!({
        "ok": true,
        "message": message,
        "main": main,
        "extras": extras,
        "verifyGguf": !mlx,
    })
}

/// Which Hugging Face repo a library model came from, guessed from its id (`sourceRepoFor`).
pub fn source_repo_for(model: &Value) -> Option<String> {
    if let Some(repo) = nekko_js::truthy_str(model.get("sourceRepo")) {
        return Some(repo.to_string());
    }
    let id = model.get("id").map(nekko_js::display).unwrap_or_default();
    let segs: Vec<&str> = id.split('/').collect();
    let folder = model.get("folderId").filter(|f| nekko_js::truthy(Some(f)));
    let primary = |f: &Value| f.as_str() == Some(crate::library::PRIMARY_FOLDER_ID);
    if folder.is_some_and(|f| !primary(f)) && segs.len() >= 3 {
        return Some(format!("{}/{}", segs[1], segs[2]));
    }
    if folder.is_none_or(primary) && segs.len() >= 2 {
        let dir: Vec<u16> = segs[0].encode_utf16().collect();
        if let Some(i) = dir.iter().position(|u| *u == u16::from(b'_'))
            && i > 0
            && i < dir.len() - 1
        {
            return Some(format!(
                "{}/{}",
                String::from_utf16_lossy(&dir[..i]),
                String::from_utf16_lossy(&dir[i + 1..])
            ));
        }
    }
    None
}

/// The companion files to fetch for a model on disk (`companionsPlan`), given
/// what its repo ships (`found`, `null` when the repo could not be read).
pub fn companions_plan(
    model: &Value,
    repo: &str,
    found: &Value,
    models_dir: &str,
    landed: &dyn Fn(&str) -> bool,
) -> Value {
    let name = text(model.get("name"));
    if found.is_null() {
        return json!({
            "ok": false,
            "message": format!("Could not read the {repo} repo on Hugging Face. It may be private or renamed."),
            "requests": [],
        });
    }
    let mut wanted: Vec<String> = Vec::new();
    if let Some(p) = found.get("projector").filter(|p| nekko_js::truthy(Some(p))) {
        wanted.push(nekko_js::display(p));
    }
    for s in found.get("sidecars").and_then(Value::as_array).into_iter().flatten() {
        if nekko_js::truthy(Some(s)) {
            wanted.push(nekko_js::display(s));
        }
    }
    if wanted.is_empty() {
        return json!({ "ok": true, "message": format!("{repo} ships no companion files for {name}."), "requests": [] });
    }
    let id = text(model.get("id"));
    let model_path = text(model.get("path"));
    let model_dir = path::dirname(&model_path);
    let dest_dir = if model.get("managed") == Some(&Value::Bool(false)) {
        companions_dir(models_dir, &id)
    } else {
        model_dir.clone()
    };
    let mut requests = Vec::new();
    for file in wanted {
        let file_name = last_segment(&file).to_string();
        let dest = path::join(&[&dest_dir, &file_name]);
        // A file already beside the weights counts even when the destination is the companions dir.
        let beside = path::join(&[&model_dir, &file_name]);
        if landed(&dest) || (dest != beside && landed(&beside)) {
            continue;
        }
        requests.push(json!({
            "id": format!("companions:{id}:{file}"),
            "kind": "model",
            "label": format!("{name} · {file_name}"),
            "target": id,
            "url": hf_file_url(repo, &file),
            "dest": dest,
            "group": format!("companions:{id}"),
            "groupLabel": format!("{name} · companion files"),
            "file": file,
        }));
    }
    let queued = requests.len();
    let message = if queued > 0 {
        format!("Fetching {queued} companion file{} for {name} from {repo}.", if queued == 1 { "" } else { "s" })
    } else {
        format!("{name} already has every companion file {repo} ships.")
    };
    json!({ "ok": true, "message": message, "requests": requests })
}

/* ------------------------------------------------------ image companions */

/// The image companion sets (`IMAGE_COMPANION_SETS`), in the TS shape.
pub fn image_companion_sets() -> &'static Vec<Value> {
    static SETS: OnceLock<Vec<Value>> = OnceLock::new();
    SETS.get_or_init(|| {
        let flux2_vae = json!({ "role": "vae", "repo": "Comfy-Org/flux2-dev", "file": "split_files/vae/flux2-vae.safetensors", "saveAs": "vae-flux2.safetensors", "bytes": 336_213_556u64 });
        let sd3 = "Comfy-Org/stable-diffusion-3.5-fp8";
        let clip_l = json!({ "role": "clip_l", "repo": sd3, "file": "text_encoders/clip_l.safetensors", "saveAs": "clip_l.safetensors", "bytes": 246_144_152u64 });
        let t5 = json!({ "role": "t5xxl", "repo": sd3, "file": "text_encoders/t5xxl_fp8_e4m3fn.safetensors", "saveAs": "t5xxl_fp8_e4m3fn.safetensors", "bytes": 4_893_934_904u64 });
        // Qwen Image and Qwen Image Edit share the VAE and the Qwen2.5-VL encoder;
        // editing adds the encoder's vision half (sd.cpp docs/qwen_image_edit.md).
        let qwen_vae = json!({ "role": "vae", "repo": "Comfy-Org/Qwen-Image", "file": "split_files/vae/qwen_image_vae.safetensors", "saveAs": "vae-qwen-image.safetensors", "bytes": 253_806_246u64 });
        let qwen_vl = "mradermacher/Qwen2.5-VL-7B-Instruct-GGUF";
        let qwen_llm = json!({ "role": "llm", "repo": qwen_vl, "file": "Qwen2.5-VL-7B-Instruct.Q4_K_M.gguf", "saveAs": "llm-qwen2.5-vl-7b-instruct-q4_k_m.gguf", "bytes": 4_683_072_512u64 });
        // Flow shift and the euler sampler are what sd.cpp documents for every Qwen Image model.
        let qwen_args = json!(["--flow-shift", "3", "--sampling-method", "euler"]);
        vec![
            json!({
                "id": "flux2-klein-9b", "label": "FLUX.2 klein 9B", "defaults": { "steps": 4, "cfgScale": 1 },
                "files": [flux2_vae, { "role": "llm", "repo": "unsloth/Qwen3-8B-GGUF", "file": "Qwen3-8B-Q4_K_M.gguf", "saveAs": "llm-qwen3-8b-q4_k_m.gguf", "bytes": 5_027_784_512u64 }],
                "capabilities": ["create", "edit"],
            }),
            json!({
                "id": "flux2-klein-4b", "label": "FLUX.2 klein 4B", "defaults": { "steps": 4, "cfgScale": 1 },
                "files": [flux2_vae, { "role": "llm", "repo": "unsloth/Qwen3-4B-GGUF", "file": "Qwen3-4B-Q4_K_M.gguf", "saveAs": "llm-qwen3-4b-q4_k_m.gguf", "bytes": 2_497_281_312u64 }],
                "capabilities": ["create", "edit"],
            }),
            json!({
                // Turbo's 8-step schedule; the base model is given its own below.
                "id": "z-image", "label": "Z-Image", "defaults": { "steps": 8, "cfgScale": 1 },
                "files": [
                    // FLUX.1's autoencoder, from Comfy-Org's ungated copy (BFL's own repo is gated).
                    { "role": "vae", "repo": "Comfy-Org/Z-Image-Turbo", "file": "split_files/vae/ae.safetensors", "saveAs": "vae-z-image.safetensors", "bytes": 335_304_388u64 },
                    { "role": "llm", "repo": "unsloth/Qwen3-4B-Instruct-2507-GGUF", "file": "Qwen3-4B-Instruct-2507-Q4_K_M.gguf", "saveAs": "llm-qwen3-4b-instruct-2507-q4_k_m.gguf", "bytes": 2_497_281_120u64 },
                ],
                "capabilities": ["create"],
            }),
            json!({
                "id": "qwen-image-edit", "label": "Qwen Image Edit", "defaults": { "steps": 20, "cfgScale": 2.5 },
                "files": [
                    qwen_vae,
                    qwen_llm,
                    { "role": "llm_vision", "repo": qwen_vl, "file": "Qwen2.5-VL-7B-Instruct.mmproj-Q8_0.gguf", "saveAs": "llm_vision-qwen2.5-vl-7b-instruct-q8_0.gguf", "bytes": 853_119_712u64 },
                ],
                "capabilities": ["edit"],
                "launchArgs": qwen_args,
            }),
            json!({
                // Text or a first frame to a short clip; sd.cpp docs/wan.md (TI2V 5B has its own VAE).
                "id": "wan2.2-ti2v-5b", "label": "Wan 2.2 TI2V 5B", "defaults": { "steps": 20, "cfgScale": 6 },
                "files": [
                    { "role": "vae", "repo": "Comfy-Org/Wan-2.2", "file": "split_files/vae/wan2.2_vae.safetensors", "saveAs": "vae-wan2.2.safetensors", "bytes": 1_409_400_960u64 },
                    { "role": "t5xxl", "repo": "city96/umt5-xxl-encoder-gguf", "file": "umt5-xxl-encoder-Q8_0.gguf", "saveAs": "t5xxl-umt5-xxl-q8_0.gguf", "bytes": 6_043_068_256u64 },
                ],
                "capabilities": ["video"],
                "launchArgs": ["--flow-shift", "3", "--sampling-method", "euler"],
            }),
            json!({
                "id": "qwen-image", "label": "Qwen Image", "defaults": { "steps": 20, "cfgScale": 2.5 },
                "files": [qwen_vae, qwen_llm],
                "capabilities": ["create"],
                "launchArgs": qwen_args,
            }),
            json!({
                "id": "sd3", "label": "Stable Diffusion 3.5", "defaults": { "steps": 28, "cfgScale": 4.5 },
                "files": [
                    clip_l,
                    { "role": "clip_g", "repo": sd3, "file": "text_encoders/clip_g.safetensors", "saveAs": "clip_g.safetensors", "bytes": 1_389_382_176u64 },
                    t5,
                    {
                        "role": "vae", "repo": "stabilityai/stable-diffusion-3.5-large", "file": "vae/diffusion_pytorch_model.safetensors", "saveAs": "vae-sd3.safetensors", "bytes": 167_666_902u64, "gated": true,
                        "fallback": { "role": "taesd", "repo": "madebyollin/taesd3", "file": "diffusion_pytorch_model.safetensors", "saveAs": "taesd-sd3.safetensors", "bytes": 9_848_636u64 },
                    },
                ],
                "capabilities": ["create"],
            }),
            json!({
                "id": "flux1", "label": "FLUX.1", "defaults": { "steps": 20, "cfgScale": 1 },
                "files": [
                    clip_l,
                    t5,
                    {
                        "role": "vae", "repo": "black-forest-labs/FLUX.1-schnell", "file": "ae.safetensors", "saveAs": "vae-flux1.safetensors", "bytes": 335_304_388u64, "gated": true,
                        "fallback": { "role": "taesd", "repo": "madebyollin/taef1", "file": "diffusion_pytorch_model.safetensors", "saveAs": "taesd-flux1.safetensors", "bytes": 9_848_636u64 },
                    },
                ],
                "capabilities": ["create"],
            }),
        ]
    })
}

/// A split model can declare required files without authorizing an automatic
/// download. Manual packages deliberately have no remote source or shared cache key.
fn manual_image_set(id: &str, label: &str, encoder: &str, vae: &str, steps: u32, cfg: f64) -> Value {
    json!({
        "id": id, "label": label, "manualSetup": true,
        "files": [{ "role": "llm", "name": encoder }, { "role": "vae", "name": vae }],
        "defaults": { "steps": steps, "cfgScale": cfg }, "capabilities": ["create"],
    })
}

/// Which set a model belongs to, from its architecture, name and path (`imageCompanionSetFor`).
pub fn image_companion_set_for(model: &Value) -> Option<Value> {
    let arch = model.get("architecture").filter(|a| !a.is_null());
    let joined = format!(
        "{} {} {}",
        arch.map(nekko_js::display).unwrap_or_default(),
        text(model.get("name")),
        text(model.get("path"))
    );
    let text = nekko_js::slice16(&joined, 1024).to_lowercase();
    let by_id = |id: &str| image_companion_sets().iter().find(|s| s["id"] == id).cloned();
    // Wan 2.2 TI2V 5B only: the other Wan models need the 2.1 VAE (and some a CLIP vision encoder).
    static WAN_TI2V: OnceLock<Regex> = OnceLock::new();
    if test(WAN_TI2V.get_or_init(|| re(r"wan[-_ .]?2[._]?2.*ti2v.*5b", "")), &text) {
        return by_id("wan2.2-ti2v-5b");
    }
    static QWEN: OnceLock<Regex> = OnceLock::new();
    if test(QWEN.get_or_init(|| re(r"qwen[-_ ]?image", "")), &text) {
        // 2.1 does not use the original Qwen Image components, even if they are already cached.
        static TWO_ONE: OnceLock<Regex> = OnceLock::new();
        if test(TWO_ONE.get_or_init(|| re(r"qwen[-_ ]?image[-_ .]?2[._-]1(?!\d)", "")), &text) {
            let turbo = text.contains("turbo");
            return Some(json!({
                "id": "qwen-image-2.1", "label": "Qwen Image 2.1",
                "defaults": { "steps": if turbo { 8 } else { 20 }, "cfgScale": if turbo { 1.0 } else { 6.0 } },
                "capabilities": ["create"],
                "launchArgs": if turbo { json!(["--sampling-method", "euler", "--sigmas", "qwen-image-2.1-turbo"]) } else { json!(["--sampling-method", "euler"]) },
                "files": [
                    { "role": "llm", "repo": "Qwen/Qwen3-VL-8B-Instruct-GGUF", "file": "Qwen3VL-8B-Instruct-Q4_K_M.gguf", "saveAs": "llm-qwen3vl-8b-instruct-q4_k_m.gguf", "bytes": 5_027_784_800u64, "revision": "f982a07559d4a2f6c8744d840bf6fccab30eea96", "sha256": "67d1659bfe71b89d50b45a4ad1a9e5b997e5bb16ce5da66a6a6167abd569e9e2" },
                    { "role": "vae", "repo": "Comfy-Org/Qwen-Image-2.1", "file": "vae/qwen_image_2.1_vae_bf16.safetensors", "saveAs": "vae-qwen-image-2.1.safetensors", "bytes": 675_509_688u64, "revision": "aacf31a6d48e707f352ecba714cee0680da3479b", "sha256": "bb21f7473051e1ac368515dd3f2e15cd44d7a11748ee8823e1ddca3e4876b7c9",
                      "licenseUrl": "https://huggingface.co/Qwen/Qwen-Image-2.1/blob/main/LICENSE",
                      "fallback": { "role": "taesd", "repo": "madebyollin/taeqi2_1", "file": "taeqi2_1.safetensors", "saveAs": "taesd-qwen-image-2.1.safetensors", "bytes": 30_591_264u64, "revision": "5d62f11fee0068b4df7bd699ddab685e32174010", "sha256": "6578b31cc5e336233a2c842eba61b56425bbcac97c7088705f7c7db93291887e" } }
                ],
            }));
        }
        static EDIT: OnceLock<Regex> = OnceLock::new();
        if test(EDIT.get_or_init(|| re(r"qwen[-_ ]?image[-_ ]?edit", "")), &text) {
            let mut edit = by_id("qwen-image-edit")?;
            // 2511 edits badly without its zero-conditioning switch (sd.cpp docs/qwen_image_edit.md).
            if text.contains("2511") {
                let args = edit["launchArgs"].as_array_mut()?;
                args.extend([json!("--model-args"), json!("qwen_image_zero_cond_t=true")]);
            }
            return Some(edit);
        }
        return by_id("qwen-image");
    }
    static Z_IMAGE: OnceLock<Regex> = OnceLock::new();
    if test(Z_IMAGE.get_or_init(|| re(r"(?:^|[^a-z0-9])z[-_ ]?image", "")), &text) {
        let mut z = by_id("z-image")?;
        if !text.contains("turbo") {
            // The undistilled base model wants a full schedule and real guidance.
            z["defaults"] = json!({ "steps": 20, "cfgScale": 5 });
        }
        return Some(z);
    }
    static FLUX2: OnceLock<Regex> = OnceLock::new();
    let flux2 = FLUX2.get_or_init(|| re(r"flux[._ -]?2", ""));
    if test(flux2, &text) && text.contains("klein") {
        static FOUR: OnceLock<Regex> = OnceLock::new();
        let four = FOUR.get_or_init(|| re(r"\b4b\b|[-_]4b[-_.]", ""));
        return by_id(if test(four, &text) { "flux2-klein-4b" } else { "flux2-klein-9b" });
    }
    // Do not guess the encoder for unrecognized FLUX.2 variants.
    static FLUX2_DEV: OnceLock<Regex> = OnceLock::new();
    if test(FLUX2_DEV.get_or_init(|| re(r"flux[._ -]?2[._ -]+dev\b", "")), &text) {
        return Some(manual_image_set(
            "flux2-dev",
            "FLUX.2 dev",
            "Mistral Small 3.2 24B text encoder",
            "FLUX.2 VAE",
            20,
            1.0,
        ));
    }
    if test(flux2, &text) {
        return None;
    }
    static SD3: OnceLock<Regex> = OnceLock::new();
    if arch.and_then(Value::as_str) == Some("sd3") || test(SD3.get_or_init(|| re(r"sd3|stable.diffusion.3", "")), &text)
    {
        return by_id("sd3");
    }
    static FLUX1: OnceLock<Regex> = OnceLock::new();
    if arch.and_then(Value::as_str) == Some("flux") || test(FLUX1.get_or_init(|| re(r"flux[._ -]?1", "")), &text) {
        let mut flux1 = by_id("flux1")?;
        // schnell is the 4-step distillation; dev wants the full schedule.
        if text.contains("schnell") {
            flux1["defaults"] = json!({ "steps": 4, "cfgScale": 1 });
        }
        return Some(flux1);
    }
    None
}

/// `<models>/.companions/image`.
pub fn image_companions_dir(models_dir: &str) -> String {
    path::join(&[models_dir, ".companions", "image"])
}

fn present(p: &str) -> bool {
    std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.len() > 0)
}

/// What a model's set has on disk (`imageCompanionStatus`), or `null`.
pub fn image_companion_status(model: &Value, dir: &str, beside: &Map<String, Value>, has_token: bool) -> Value {
    let Some(set) = image_companion_set_for(model) else { return Value::Null };
    let preset = model
        .get("preset")
        .and_then(|p| p.get("diffusion"))
        .filter(|d| !d.is_null())
        .cloned()
        .unwrap_or_else(|| json!({}));
    let mut files = Vec::new();
    let mut official_decoder = None;
    for f in set["files"].as_array().into_iter().flatten() {
        let role = text(f.get("role"));
        if set["manualSetup"] == true {
            let found = preset
                .get(&role)
                .and_then(Value::as_str)
                .filter(|p| !p.is_empty())
                .or_else(|| beside.get(&role).and_then(Value::as_str))
                .filter(|p| present(p));
            let mut line = json!({ "role": role, "name": f["name"] });
            if let Some(p) = found {
                line["path"] = json!(p);
            }
            files.push(line);
            continue;
        }
        let own = preset.get(&role).filter(|v| !v.is_null()).or_else(|| beside.get(&role)).filter(|v| !v.is_null());
        let shared = path::join(&[dir, &text(f.get("saveAs"))]);
        let fallback = f.get("fallback").map(|fb| path::join(&[dir, &text(fb.get("saveAs"))]));
        let own_path = own.filter(|o| nekko_js::truthy(Some(o))).map(nekko_js::display);
        let mut found = match own_path {
            Some(o) if present(&o) => Some(o),
            _ if present(&shared) => Some(shared.clone()),
            _ => fallback.clone().filter(|fb| present(fb)),
        };
        let mut local_compact = false;
        if let Some(license) = f.get("licenseUrl")
            && (found.is_none() || found == fallback)
        {
            official_decoder = Some(json!({ "licenseUrl": license, "bytes": f["bytes"] }));
            let local = preset.get("taesd").filter(|v| !v.is_null()).or_else(|| beside.get("taesd"));
            if let Some(p) = local.and_then(Value::as_str).filter(|p| present(p)) {
                local_compact = true;
                found = Some(p.to_string());
            }
        }
        // Without a token a gated file cannot be fetched: report what will be.
        let gated = f.get("gated") == Some(&Value::Bool(true));
        let fetches = if (gated && !has_token || f.get("licenseUrl").is_some()) && f.get("fallback").is_some() {
            &f["fallback"]
        } else {
            f
        };
        let fetches_self = std::ptr::eq(fetches, f);
        let mut o = Map::new();
        o.insert("role".into(), json!(role));
        o.insert("source".into(), json!(format!("{}/{}", text(fetches.get("repo")), text(fetches.get("file")))));
        o.insert("bytes".into(), fetches.get("bytes").cloned().unwrap_or(Value::Null));
        o.insert("gated".into(), json!(fetches_self && gated));
        if let Some(p) = &found {
            o.insert("path".into(), json!(p));
        }
        let using = match &found {
            Some(p) => local_compact || fallback.as_deref() == Some(p.as_str()),
            None => !fetches_self,
        };
        o.insert("usingFallback".into(), json!(using));
        files.push(Value::Object(o));
    }
    let missing: f64 = files.iter().filter(|f| f.get("path").is_none()).filter_map(|f| f["bytes"].as_f64()).sum();
    json!({
        "setId": set["id"],
        "label": set["label"],
        "ready": files.iter().all(|f| f.get("path").is_some()),
        "files": files,
        "missingBytes": num(missing),
        "defaults": set["defaults"],
        "capabilities": set["capabilities"],
    })
    .as_object()
    .map(|o| {
        // The TS key order: setId, label, files, ready, missingBytes, defaults, then capabilities.
        let mut out = Map::new();
        for k in ["setId", "label", "files", "ready", "missingBytes", "defaults", "capabilities"] {
            out.insert(k.into(), o[k].clone());
        }
        if set["manualSetup"] == true {
            out.insert("manualSetup".into(), json!(true));
        }
        if let Some(official) = official_decoder {
            out.insert("officialDecoder".into(), official);
        }
        Value::Object(out)
    })
    .unwrap_or(Value::Null)
}

pub fn missing_manual_image_files(status: &Value) -> Vec<String> {
    status["files"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|f| f.get("path").is_none())
        .map(|f| text(f.get("name")))
        .collect()
}

pub fn manual_image_setup_message(set: &Value, missing: &[String]) -> String {
    format!(
        "{} needs manual setup: add {} and set their paths in image settings.",
        text(set.get("label")),
        missing.join(" and ")
    )
}

/// Beside-the-weights files, found as sd.cpp users lay them out (`companionsBeside`).
pub fn companions_beside(model: &Value, dirs: &[String]) -> Map<String, Value> {
    static ROLES: OnceLock<Vec<(&'static str, Regex)>> = OnceLock::new();
    let roles = ROLES.get_or_init(|| {
        ["clip_l", "clip_g", "t5xxl", "vae", "llm", "llm_vision", "taesd"]
            .into_iter()
            .map(|role| {
                // `llm_vision-…` also starts with `llm_`: the text encoder must not claim it.
                let not_vision = if role == "llm" { "(?![_-]?vision)" } else { "" };
                (role, re(&format!("^{}[_.-]{not_vision}", role.replacen('_', "[_-]", 1)), "i"))
            })
            .collect()
    });
    static EXT: OnceLock<Regex> = OnceLock::new();
    let ext = EXT.get_or_init(|| re(r"\.(gguf|safetensors|sft)$", "i"));
    let mut found = Map::new();
    let first = path::dirname(&text(model.get("path")));
    for d in std::iter::once(&first).chain(dirs) {
        let names: Vec<String> =
            nodefs::read_dir(d).map(|e| e.into_iter().map(|e| e.name).collect()).unwrap_or_default();
        for (role, pattern) in roles {
            if found.contains_key(*role) {
                continue;
            }
            if let Some(file) = names.iter().find(|f| test(pattern, f) && test(ext, f)) {
                found.insert((*role).into(), json!(path::join(&[d, file])));
            }
        }
    }
    found
}

/// The text encoders and VAE to fetch for an image model (`imageCompanionsPlan`).
pub fn image_companions_plan(model: &Value, status: &Value, token: Option<&str>, models_dir: &str) -> Value {
    image_companions_plan_with_consent(model, status, token, models_dir, false)
}

pub fn image_companions_plan_with_consent(
    model: &Value,
    status: &Value,
    token: Option<&str>,
    models_dir: &str,
    accept_official: bool,
) -> Value {
    let name = text(model.get("name"));
    let (Some(set), false) = (image_companion_set_for(model), status.is_null()) else {
        return json!({
            "ok": false,
            "message": format!("No known text encoders for {name}. Set their paths in its image settings."),
            "requests": [],
        });
    };
    if set["manualSetup"] == true && status["ready"] != true {
        let missing = missing_manual_image_files(status);
        return json!({ "ok": false, "message": manual_image_setup_message(&set, &missing), "requests": [] });
    }
    let dir = image_companions_dir(models_dir);
    let label = text(set.get("label"));
    let id = text(model.get("id"));
    let mut requests = Vec::new();
    let mut bytes = 0.0;
    let mut stood_in = String::new();
    for (i, file) in set["files"].as_array().into_iter().flatten().enumerate() {
        let license_choice = file.get("licenseUrl").is_some();
        let upgrade = license_choice && accept_official && status["officialDecoder"].is_object();
        if !upgrade && status["files"].get(i).and_then(|f| f.get("path")).is_some_and(|p| nekko_js::truthy(Some(p))) {
            continue;
        }
        let gated = file.get("gated") == Some(&Value::Bool(true));
        let has_token = token.is_some_and(|t| !t.is_empty());
        let pick = if (gated && !has_token || license_choice && !upgrade) && file.get("fallback").is_some() {
            &file["fallback"]
        } else {
            file
        };
        let own = std::ptr::eq(pick, file);
        if !own && license_choice {
            stood_in = " Includes the compact decoder; the official VAE is optional in image settings.".to_string();
        } else if !own {
            stood_in = format!(
                " Its VAE needs a Hugging Face token with the {} license accepted, so the small TAESD decoder stands in (slightly softer detail).",
                text(file.get("repo"))
            );
        }
        let mut r = Map::new();
        r.insert("id".into(), json!(format!("image-companions:{}", text(pick.get("saveAs")))));
        r.insert("kind".into(), json!("model"));
        r.insert("label".into(), json!(format!("{label} · {}", text(pick.get("role")))));
        r.insert("target".into(), json!(id));
        r.insert("url".into(), json!(hf_file_url(&text(pick.get("repo")), &text(pick.get("file")))));
        if let Some(revision) = pick["revision"].as_str() {
            r["url"] = json!(text(r.get("url")).replacen("/resolve/main/", &format!("/resolve/{revision}/"), 1));
            r.insert("sha256".into(), pick["sha256"].clone());
            r.insert("bytes".into(), pick["bytes"].clone());
        }
        r.insert("dest".into(), json!(path::join(&[&dir, &text(pick.get("saveAs"))])));
        r.insert("group".into(), json!(format!("image-companions:{id}")));
        r.insert("groupLabel".into(), json!(format!("{label} · text encoders and VAE")));
        r.insert("file".into(), pick.get("file").cloned().unwrap_or(Value::Null));
        r.insert("role".into(), pick.get("role").cloned().unwrap_or(Value::Null));
        if own && gated && has_token {
            r.insert("headers".into(), json!({ "Authorization": format!("Bearer {}", token.unwrap_or_default()) }));
        }
        requests.push(Value::Object(r));
        bytes += pick.get("bytes").and_then(Value::as_f64).unwrap_or(0.0);
    }
    let queued = requests.len();
    if queued == 0 {
        return json!({ "ok": true, "message": format!("{name} already has its text encoders and VAE."), "requests": requests });
    }
    json!({
        "ok": true,
        "message": format!(
            "Fetching {queued} file{} ({} GB) for {label}.{stood_in}",
            if queued == 1 { "" } else { "s" },
            nekko_js::to_fixed_unsigned_zero(bytes / 1e9, 1)
        ),
        "requests": requests,
    })
}

/* ------------------------------------------------- after a download lands */

/// The model jobs that have just finished (`finishedModelJobs`): main files
/// only, each once. `seen` carries every job's last state between calls.
pub fn finished_model_jobs(jobs: &[Value], seen: &mut HashMap<String, String>) -> Vec<Value> {
    let id_of = |j: &Value| j.get("id").map(nekko_js::display).unwrap_or_default();
    let present: std::collections::HashSet<String> = jobs.iter().map(id_of).collect();
    seen.retain(|id, _| present.contains(id));
    let finished = jobs
        .iter()
        .filter(|j| {
            j.get("kind").and_then(Value::as_str) == Some("model")
                && j.get("state").and_then(Value::as_str) == Some("done")
                && seen.get(&id_of(j)).map(String::as_str) != Some("done")
                // `model:<repo>:<quant>` is three segments; a companion's id appends the file.
                && id_of(j).split(':').count() == 3
                && nekko_js::truthy(j.get("dest"))
        })
        .cloned()
        .collect();
    for j in jobs {
        seen.insert(id_of(j), j.get("state").map(nekko_js::display).unwrap_or_default());
    }
    finished
}

/// The models whose fetched projector just landed, by library id. Reads
/// `seen` before [`finished_model_jobs`] brings it up to date.
pub fn finished_projectors(jobs: &[Value], seen: &HashMap<String, String>) -> Vec<String> {
    let str_of = |j: &Value, k: &str| j.get(k).map(nekko_js::display).unwrap_or_default();
    jobs.iter()
        .filter(|j| {
            is_projector_job(j)
                && str_of(j, "state") == "done"
                && seen.get(&str_of(j, "id")).map(String::as_str) != Some("done")
        })
        .map(|j| str_of(j, "target"))
        .collect()
}

/// Whether a job fetches the projector of a model already in the library.
pub fn is_projector_job(job: &Value) -> bool {
    let id = job.get("id").and_then(Value::as_str).unwrap_or_default();
    id.starts_with("companions:") && last_segment(id).to_lowercase().contains("mmproj")
}

/// Model download groups whose ALL jobs just became done: `(group_id, first_shard_dest)`.
///
/// A group is identified by the `group` field shared by all its jobs. The
/// main job (`id == group`, 3-segment id) carries the first shard's `dest`.
/// A group is finished when every model job in it is `done` and at least one
/// of them has a non-empty `dest` (the main shard path).
///
/// `seen_groups` tracks each group's last completion state so a group is
/// reported exactly once per done→not-done→done cycle.
pub fn finished_model_groups(jobs: &[Value], seen_groups: &mut HashMap<String, bool>) -> Vec<(String, String)> {
    // group_id → (all_done, first_shard_dest)
    let mut groups: HashMap<String, (bool, String)> = HashMap::new();
    for j in jobs {
        let kind = j.get("kind").and_then(Value::as_str).unwrap_or_default();
        if kind != "model" {
            continue;
        }
        let group = j.get("group").and_then(Value::as_str).unwrap_or_default();
        if group.is_empty() {
            continue;
        }
        let state = j.get("state").and_then(Value::as_str).unwrap_or_default();
        let id = j.get("id").and_then(Value::as_str).unwrap_or_default();
        let dest = j.get("dest").and_then(Value::as_str).unwrap_or_default();

        let entry = groups.entry(group.to_string()).or_insert((true, String::new()));
        if state != "done" {
            entry.0 = false;
        }
        // The main job (id == group, 3 colon-separated segments) holds the first shard.
        if id == group && id.split(':').count() == 3 && !dest.is_empty() {
            entry.1 = dest.to_string();
        }
    }

    // Drop groups no longer in the job list (dismissed / removed).
    seen_groups.retain(|id, _| groups.contains_key(id));

    let mut result = Vec::new();
    for (group_id, (all_done, first_dest)) in &groups {
        let was_done = seen_groups.get(group_id).copied().unwrap_or(false);
        seen_groups.insert(group_id.clone(), *all_done);
        if *all_done && !was_done && !first_dest.is_empty() {
            result.push((group_id.clone(), first_dest.clone()));
        }
    }
    result
}

/// The library row a finished download created, matched on where it landed (`downloadedModel`).
pub fn downloaded_model(list: &[Value], job: &Value) -> Option<Value> {
    let dest = path::resolve(&[&text(job.get("dest"))]);
    let parent = path::resolve(&[&path::dirname(&dest)]);
    list.iter()
        .find(|m| {
            let p = path::resolve(&[&text(m.get("path"))]);
            p == dest || p == parent
        })
        .cloned()
}

/// The preset a fresh download starts with (`gpuFirstPreset`): the planner's
/// best full-GPU answer; nothing without a GPU, or when the planner cannot
/// read the model or says it cannot run at all.
pub fn gpu_first_preset(model: &Value, hw: Option<&Hardware>, overhead_floor: f64) -> Option<Value> {
    let hw = hw.filter(|h| !h.devices.is_empty())?;
    let facts = model_facts_for(model);
    let result = capacity::auto_fit(&AutoFitInput {
        facts: &facts,
        hardware: hw,
        budget_fraction: 0.9,
        parallel_slots: None,
        max_context_tokens: Some(default_context_tokens(model.get("maxContext").and_then(Value::as_f64))),
        options: PlanOptions { overhead_floor: Some(overhead_floor), siblings: Vec::new() },
        engine_kv: true,
    });
    let verdict = result["plan"]["verdict"].as_str().unwrap_or_default();
    if verdict == "unknown" || verdict == "wont-load" {
        return None;
    }
    let req = &result["request"];
    let layers = model.get("layers").filter(|l| !l.is_null()).or_else(|| result["plan"].get("totalLayers")).cloned();
    let mut preset = Map::new();
    preset.insert("contextTokens".into(), req["contextTokens"].clone());
    preset.insert("kvCacheDtype".into(), req["kvCacheDtype"].clone());
    preset.insert("parallelSlots".into(), req["parallelSlots"].clone());
    if let Some(l) = layers {
        let fraction = req["gpuLayerFraction"].as_f64().unwrap_or(f64::NAN);
        preset.insert("gpuLayers".into(), num(js_round(nekko_js::to_number(Some(&l)) * fraction)));
    }
    preset.insert("budgetFraction".into(), json!(0.9));
    Some(Value::Object(preset))
}

/// The planner's own keys in a [`gpu_first_preset`].
const PLANNED_KEYS: [&str; 4] = ["contextTokens", "kvCacheDtype", "parallelSlots", "gpuLayers"];

/// A download's first preset planned again for an engine that now defaults to
/// an f16 KV cache (CUDA, #3825), or `None` to leave it.
///
/// Only a preset nobody has changed: [`gpu_first_preset`] alone saves
/// `budgetFraction` (the load drawer saves its settings without it), and one
/// written before the change names q8_0. It is replaced only when the planner
/// now picks f16 for it, and only the planner's keys change, so anything else
/// saved beside them (a draft model, thinking) is kept.
pub fn replanned_preset(model: &Value, hw: Option<&Hardware>, overhead_floor: f64) -> Option<Value> {
    if crate::capacity::engine_kv_default() != "f16" {
        return None;
    }
    let preset = model.get("preset").and_then(Value::as_object)?;
    if preset.get("budgetFraction").is_none() || preset.get("kvCacheDtype").and_then(Value::as_str) != Some("q8_0") {
        return None;
    }
    let next = gpu_first_preset(model, hw, overhead_floor)?;
    if next["kvCacheDtype"] != "f16" {
        return None;
    }
    let mut merged = preset.clone();
    for k in PLANNED_KEYS {
        match next.get(k) {
            Some(v) => merged.insert(k.into(), v.clone()),
            None => merged.remove(k),
        };
    }
    Some(Value::Object(merged))
}
