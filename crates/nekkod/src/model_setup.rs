//! A paired editor sends only changed controls. Never round-trip the library row,
//! paths, opaque run options or unrelated load settings through a phone.
use nekko_engine::{
    library::dependent_weights,
    server::{flyx_reads_gguf, requested_gguf_runtime},
};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

const INVALID: &str = "Invalid model setting";
const MISSING: &str = "Model unavailable";

fn format(row: &Value) -> &str {
    row["format"].as_str().unwrap_or("gguf")
}

fn draft_fits(base: &Value, draft: &Value) -> bool {
    use nekko_engine::drafters::{dflash2_head, stock_dflash2_target};
    if base["id"] == draft["id"]
        || draft["readable"] == false
        || draft["id"].as_str().is_none_or(str::is_empty)
        || dependent_weights(draft)
        || !base["preset"]["adapterModelId"].is_null()
    {
        return false;
    }
    let arch = base["architecture"].as_str().unwrap_or_default();
    if draft["format"] == "safetensors" && draft["modality"] == "draft" {
        let n = base["layers"].as_u64().unwrap_or_default();
        return format(base) == "gguf"
            && matches!(arch, "qwen35" | "qwen3" | "qwen4exp")
            && draft["draftTargetLayers"].as_u64().is_some_and(|target| {
                target > 0
                    && (target == n || target == n.saturating_sub(base["mtpLayers"].as_u64().unwrap_or_default()))
            });
    }
    if format(base) != format(draft) || arch.is_empty() {
        return false;
    }
    if dflash2_head(draft) {
        return stock_dflash2_target(base);
    }
    if format(base) == "mlx" && draft["modality"] == "draft" {
        return false;
    }
    draft["architecture"] == format!("{arch}-assistant")
        || (draft["architecture"] == arch
            && matches!(draft["modality"].as_str(), None | Some("draft" | "chat"))
            && draft["sizeBytes"]
                .as_u64()
                .is_some_and(|n| n > 0 && n <= base["sizeBytes"].as_u64().unwrap_or_default() / 4))
}

// The draft value is a selection token, never a client-supplied file name.
fn token(id: &str) -> String {
    format!("{:x}", Sha256::digest(id.as_bytes()))
}

fn draft_runs_on(runtime: &str, draft: &Value) -> bool {
    match runtime {
        "flyx" => format(draft) == "safetensors" || nekko_engine::drafters::dflash2_head(draft),
        "llama" | "mlx" => format(draft) != "safetensors",
        _ => false,
    }
}

/// A preview is a distinct request, not a patch; older hosts reject the unknown key.
pub fn request(
    rows: &[Value],
    engines: &[Value],
    id: &str,
    input: Option<&Value>,
) -> Result<(Value, Option<Value>), String> {
    if let Some(engine) = input.and_then(|v| v.get("previewEngine")) {
        if input.and_then(Value::as_object).is_none_or(|p| p.len() != 1) {
            return Err(INVALID.into());
        }
        let (view, _) = controls(rows, engines, id, None, Some(engine))?;
        return Ok((view, None));
    }
    let (view, preset) = controls(rows, engines, id, input, None)?;
    Ok((view, input.map(|_| preset)))
}

fn controls(
    rows: &[Value],
    engines: &[Value],
    id: &str,
    patch: Option<&Value>,
    preview: Option<&Value>,
) -> Result<(Value, Value), String> {
    let base = rows
        .iter()
        .find(|r| {
            r["id"] == id
                && r["readable"] != false
                && !dependent_weights(r)
                && matches!(r["modality"].as_str(), None | Some("chat" | "vision"))
        })
        .ok_or(MISSING)?;
    let kind = format(base);
    let mut preset = base["preset"].as_object().cloned().unwrap_or_default();
    let mut fields = Vec::new();
    let mut drafts = Map::new();
    let mut choices = Map::new();
    for e in engines.iter().filter(|e| e["installed"] == true && e["state"] == "usable") {
        let Some(key) = e["id"].as_str() else { continue };
        if (key == "flyx" && !flyx_reads_gguf(base))
            || (key == "bloomery" && !base["preset"]["adapterModelId"].is_null())
        {
            continue;
        }
        if matches!(
            (kind, key),
            ("gguf", "llama" | "flyx" | "bloomery") | ("mlx", "mlx") | ("safetensors", "airllm") | ("basalt", "basalt")
        ) {
            choices.insert(key.into(), e["name"].clone());
        }
    }
    let changes = patch.map(|p| p.as_object().ok_or(INVALID)).transpose()?;
    // Resolve the patched engine first, including Auto, before building the
    // whitelist used by both the view and the rest of the patch.
    if let Some(engine) = preview.or_else(|| changes.and_then(|p| p.get("engine"))) {
        match engine.as_str() {
            Some("") => {
                preset.remove("engine");
            }
            Some(key) if choices.contains_key(key) => {
                preset.insert("engine".into(), engine.clone());
            }
            _ => return Err(INVALID.into()),
        }
    }
    let preferred = engines.iter().find(|e| e["inUse"] == true).and_then(|e| e["id"].as_str());
    let runtime = if kind == "gguf" {
        match requested_gguf_runtime(&Value::Object(preset.clone()), preferred) {
            "flyx" if flyx_reads_gguf(base) => "flyx",
            "bloomery" if base["preset"]["adapterModelId"].is_null() => "bloomery",
            // Do not advertise controls based on a possible Bloomery refusal at load time.
            _ => "llama",
        }
    } else {
        kind
    };
    fields.push(json!({"key":"engine", "choices":choices}));
    if matches!(runtime, "llama" | "flyx" | "mlx") {
        let mut options = json!({"none":"None"});
        for row in rows.iter().filter(|d| draft_fits(base, d) && draft_runs_on(runtime, d)) {
            let Some(name) = row["name"].as_str().and_then(|s| s.rsplit(['/', '\\']).next()).filter(|s| !s.is_empty())
            else {
                continue;
            };
            let key = token(row["id"].as_str().ok_or(INVALID)?);
            options[&key] = json!(name);
            drafts.insert(key, row["id"].clone());
        }
        fields.push(json!({"key":"draftModelId", "choices":options}));
    }
    if matches!(kind, "gguf" | "mlx") {
        fields.push(json!({"key":"contextTokens", "min":1,"max":base["maxContext"].as_u64().unwrap_or(1048576).clamp(1,16777216)}));
    }
    if runtime == "llama" {
        fields.push(json!({"key":"parallelSlots","min":1,"max":8}));
        fields.push(json!({"key":"gpuLayers","min":0,"max":base["layers"].as_u64().unwrap_or(999)}));
        fields.push(json!({"key":"kvCacheDtype","choices":{"f16":"f16","q8_0":"q8_0","q4_0":"q4_0"}}));
        for (key, min, max) in [
            ("threads", 1, 1024),
            ("threadsBatch", 1, 1024),
            ("batchSize", 1, 65536),
            ("ubatchSize", 1, 65536),
            ("cpuMoeLayers", 0, 999),
            ("cpuFfnLayers", 0, 999),
            ("moeCacheMiB", 0, 1048576),
            ("seed", 0, 2147483647),
        ] {
            fields.push(json!({"key":key,"min":min,"max":max}));
        }
        for key in ["flashAttention", "mmap", "mlock", "kvOnGpu", "lazyTables"] {
            fields.push(json!({"key":key,"choices":{"true":"On","false":"Off"}}));
        }
    }
    if kind != "basalt" {
        fields.push(json!({"key":"ttlSeconds","min":0,"max":31536000}));
        fields.push(json!({"key":"thinking","choices":{"true":"On","false":"Off"}}));
    }
    if let Some(changes) = changes {
        for (key, v) in changes.iter().filter(|(key, _)| key.as_str() != "engine") {
            let field = fields.iter().find(|f| f["key"] == key.as_str()).ok_or(INVALID)?;
            let text = v.as_str().ok_or(INVALID)?;
            if key == "draftModelId" {
                preset.remove("speculative");
            }
            if text.is_empty() {
                preset.remove(key);
                continue;
            }
            let value = if let Some(opts) = field["choices"].as_object() {
                if !opts.contains_key(text) {
                    return Err(INVALID.into());
                }
                match (key.as_str(), text) {
                    ("draftModelId", "none") => {
                        preset.insert("speculative".into(), json!(false));
                        json!("")
                    }
                    ("draftModelId", _) => drafts.get(text).ok_or(INVALID)?.clone(),
                    (_, "true") => json!(true),
                    (_, "false") => json!(false),
                    _ => json!(text),
                }
            } else {
                let n = text.parse::<u64>().map_err(|_| INVALID)?;
                if n < field["min"].as_u64().ok_or(INVALID)? || n > field["max"].as_u64().ok_or(INVALID)? {
                    return Err(INVALID.into());
                }
                json!(n)
            };
            preset.insert(key.clone(), value);
        }
        // Check the final pair, not the order of the two edits. An unrelated edit
        // must still work when a previously configured draft is no longer installed.
        if runtime != "bloomery"
            && (changes.contains_key("engine") || changes.contains_key("draftModelId"))
            && preset.get("speculative") != Some(&Value::Bool(false))
            && let Some(id) = preset.get("draftModelId").and_then(Value::as_str).filter(|s| !s.is_empty())
        {
            let draft = rows.iter().find(|d| d["id"] == id && draft_fits(base, d)).ok_or(INVALID)?;
            if !draft_runs_on(runtime, draft) {
                return Err(INVALID.into());
            }
        }
    }
    for field in &mut fields {
        let key = field["key"].as_str().ok_or(INVALID)?;
        let current = preset.get(key).unwrap_or(&Value::Null);
        let text = if key == "draftModelId" {
            if current == "" || preset.get("speculative") == Some(&Value::Bool(false)) {
                "none".into()
            } else {
                let selected = current.as_str().filter(|s| !s.is_empty()).map(token).unwrap_or_default();
                if preview.is_some() && !selected.is_empty() && !drafts.contains_key(&selected) {
                    field["requiresResolution"] = json!(true);
                    String::new()
                } else {
                    selected
                }
            }
        } else if let Some(s) = current.as_str() {
            if field["choices"].get(s).is_some() { s.to_owned() } else { String::new() }
        } else if current.is_boolean() || current.is_number() {
            current.to_string()
        } else {
            String::new()
        };
        field["value"] = json!(text);
    }
    Ok((json!({"fields":fields, "supportsEnginePreview":true}), Value::Object(preset)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn edit(rows: &[Value], engines: &[Value], id: &str, patch: Option<&Value>) -> Result<(Value, Value), String> {
        controls(rows, engines, id, patch, None)
    }
    #[test]
    fn engine_and_draft_must_work_together() {
        let engines = [
            json!({"id":"flyx","name":"flyx","installed":true,"state":"usable"}),
            json!({"id":"llama","name":"llama.cpp","installed":true,"state":"usable"}),
        ];
        let mut rows = [
            json!({"id":"base","architecture":"qwen3","sizeBytes":100}),
            json!({"id":"small","name":"Small","architecture":"qwen3","sizeBytes":10}),
        ];
        let draft = token("small");
        let patch = json!({"engine":"llama","draftModelId":draft});
        let (_, saved) = edit(&rows, &engines, "base", Some(&patch)).unwrap();
        rows[0]["preset"] = saved;
        assert!(edit(&rows, &engines, "base", Some(&json!({"engine":"flyx"}))).is_err());
        let reset = json!({"engine":"flyx","draftModelId":"none"});
        let (_, saved) = edit(&rows, &engines, "base", Some(&reset)).unwrap();
        assert_eq!(saved["speculative"], false);
        rows[0]["architecture"] = json!("other");
        assert!(edit(&rows, &engines, "base", Some(&reset)).is_err());
        rows[0]["architecture"] = json!("qwen3");
        rows[0]["preset"]["adapterModelId"] = json!("adapter");
        assert!(edit(&rows, &engines, "base", Some(&patch)).is_err());
        let (_, saved) = edit(&rows, &engines, "base", Some(&json!({"threads":"2"}))).unwrap();
        assert_eq!(saved["adapterModelId"], "adapter");
        rows[1]["dependentWeights"] = json!(true);
        assert!(edit(&rows, &engines, "small", None).is_err());
    }

    fn field<'a>(view: &'a Value, key: &str) -> Option<&'a Value> {
        view["fields"].as_array().unwrap().iter().find(|f| f["key"] == key)
    }

    #[test]
    fn engine_preview_is_read_only_and_keeps_patch_validation() {
        let engines = [
            json!({"id":"llama","name":"llama.cpp","installed":true,"state":"usable"}),
            json!({"id":"flyx","name":"flyx","installed":true,"state":"usable"}),
            json!({"id":"bloomery","name":"Bloomery","installed":true,"state":"usable","inUse":true}),
        ];
        let rows = [json!({"id":"base","architecture":"qwen3","preset":{"engine":"llama","parallelSlots":2}})];
        for engine in ["flyx", "bloomery", ""] {
            let (view, write) = request(&rows, &engines, "base", Some(&json!({"previewEngine":engine}))).unwrap();
            assert!(write.is_none());
            assert_eq!(field(&view, "engine").unwrap()["value"], engine);
            assert!(field(&view, "parallelSlots").is_none());
            assert!(request(&rows, &engines, "base", Some(&json!({"engine":engine,"parallelSlots":"4"}))).is_err());
            let (_, write) =
                request(&rows, &engines, "base", Some(&json!({"engine":engine,"contextTokens":"4096"}))).unwrap();
            assert_eq!(write.unwrap()["parallelSlots"], 2);
        }
        for bad in [json!({"previewEngine":"unknown"}), json!({"previewEngine":"llama","engine":"flyx"})] {
            assert!(request(&rows, &engines, "base", Some(&bad)).is_err());
        }
    }

    #[test]
    fn preview_exposes_an_explicit_clear_when_leaving_bloomery_with_a_removed_draft() {
        let engines = [
            json!({"id":"llama","name":"llama.cpp","installed":true,"state":"usable"}),
            json!({"id":"flyx","name":"flyx","installed":true,"state":"usable"}),
            json!({"id":"bloomery","name":"Bloomery","installed":true,"state":"usable"}),
        ];
        let rows = [
            json!({"id":"base","architecture":"qwen3","preset":{"engine":"bloomery","draftModelId":"/private/removed"}}),
        ];
        let (view, _) = request(&rows, &engines, "base", None).unwrap();
        assert!(field(&view, "draftModelId").is_none());
        for engine in ["llama", "flyx"] {
            let (view, write) = request(&rows, &engines, "base", Some(&json!({"previewEngine":engine}))).unwrap();
            assert!(write.is_none());
            assert!(!view.to_string().contains("/private/removed"));
            let draft = field(&view, "draftModelId").unwrap();
            assert_eq!(draft["requiresResolution"], true);
            assert_eq!(draft["value"], "");
            assert_eq!(draft["choices"], json!({"none":"None"}));
            assert!(request(&rows, &engines, "base", Some(&json!({"engine":engine}))).is_err());
            let (_, write) =
                request(&rows, &engines, "base", Some(&json!({"engine":engine,"draftModelId":"none"}))).unwrap();
            let saved = write.unwrap();
            assert_eq!(saved["engine"], engine);
            assert_eq!(saved["draftModelId"], "");
            assert_eq!(saved["speculative"], false);
        }
    }

    #[test]
    fn controls_follow_the_runtime_after_the_engine_edit() {
        let engines = [
            json!({"id":"bloomery","name":"Bloomery","installed":true,"state":"usable","inUse":true}),
            json!({"id":"flyx","name":"flyx","installed":true,"state":"usable"}),
            json!({"id":"llama","name":"llama.cpp","installed":true,"state":"usable"}),
        ];
        let mut rows =
            [json!({"id":"base","architecture":"qwen3","layers":40,"preset":{"gpuLayers":7,"parallelSlots":4}})];
        let check = |rows: &[Value], patch: Option<&Value>| edit(rows, &engines, "base", patch);
        let (bloomery, _) = check(&rows, None).unwrap();
        for key in ["parallelSlots", "gpuLayers", "draftModelId", "threads"] {
            assert!(field(&bloomery, key).is_none(), "{key}");
        }
        assert!(field(&bloomery, "contextTokens").is_some());
        assert!(check(&rows, Some(&json!({"draftModelId":"none"}))).is_err());
        let (llama, preset) =
            check(&rows, Some(&json!({"engine":"llama","gpuLayers":"0","parallelSlots":"2"}))).unwrap();
        assert_eq!(field(&llama, "gpuLayers").unwrap()["value"], "0");
        assert_eq!(field(&llama, "parallelSlots").unwrap()["value"], "2");
        rows[0]["preset"] = preset;
        for engine in ["flyx", "bloomery", ""] {
            for key in ["gpuLayers", "parallelSlots"] {
                let mut patch = json!({"engine":engine});
                patch[key] = json!("2");
                assert!(check(&rows, Some(&patch)).is_err(), "{patch}");
            }
        }
        assert!(check(&rows, Some(&json!({"engine":"bloomery","draftModelId":"none"}))).is_err());
        let (flyx, preset) = check(&rows, Some(&json!({"engine":"flyx","draftModelId":"none"}))).unwrap();
        assert!(field(&flyx, "parallelSlots").is_none());
        assert!(field(&flyx, "gpuLayers").is_none());
        assert_eq!(field(&flyx, "draftModelId").unwrap()["value"], "none");
        assert_eq!(preset["speculative"], false);
        assert_eq!(preset["gpuLayers"], 0);
        assert_eq!(preset["parallelSlots"], 2);

        rows[0]["preset"] = json!({"runOption":"qwen3.8-27b/flyx/dspine"});
        let (flyx, _) = check(&rows, None).unwrap();
        assert!(field(&flyx, "gpuLayers").is_none());
        rows[0]["architecture"] = json!("other");
        let (llama, _) = check(&rows, None).unwrap();
        assert!(field(&llama, "gpuLayers").is_some(), "unsupported architecture falls back to llama.cpp");
    }

    #[test]
    fn only_edits_advertised_fields_and_keeps_local_values_private() {
        let rows = json!([{"id":"base","architecture":"q","sizeBytes":100,"layers":40,"preset":{"gpuLayers":0,"threads":7,"runOption":"/private/option"}}, {"id":"/private/small","name":"/private/Small","sizeBytes":10,"architecture":"q"}]);
        let rows = rows.as_array().unwrap();
        let (view, _) = edit(rows, &[], "base", None).unwrap();
        assert!(!view.to_string().contains("private"));
        assert_eq!(field(&view, "gpuLayers").unwrap()["value"], "0");
        let patch = json!({"contextTokens":"4096","parallelSlots":"2","draftModelId":token("/private/small")});
        let (_, preset) = edit(rows, &[], "base", Some(&patch)).unwrap();
        assert_eq!(preset["threads"], 7);
        assert_eq!(preset["draftModelId"], "/private/small");
        assert_eq!(preset["runOption"], "/private/option");
        for bad in [
            json!({"engine":"llama"}),
            json!({"draftModelId":"/private/small"}),
            json!({"diffusion":{}}),
            json!({"parallelSlots":"0"}),
            json!({"gpuLayers":"41"}),
        ] {
            assert!(edit(rows, &[], "base", Some(&bad)).is_err());
        }
    }
}
