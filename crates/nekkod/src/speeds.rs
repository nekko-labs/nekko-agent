//! Decode and prefill speeds measured here: the engine router's meter hears how
//! fast each local reply read its prompt and decoded, and the sample is kept against the model file and this
//! machine (`nekko-machine`'s `measured.rs`), where the recommendations read it.
//!
//! Nothing happens on the reply's path: the router reports after the last
//! byte went out, and the lookup and the write run on a task of their own.

use crate::library::Library;
use nekko_infer::{DecodeSample, Meter};
use nekko_machine::measured::{ReplyTimings, RunConfig};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

/// The router's meter, live once the daemon has a library to resolve model ids against.
#[derive(Default)]
pub struct SpeedMeter {
    pub sink: OnceLock<Arc<Speeds>>,
}

impl Meter for SpeedMeter {
    fn decoded(&self, model_id: String, sample: DecodeSample) {
        if let Some(speeds) = self.sink.get().cloned() {
            tokio::spawn(async move { speeds.record(model_id, sample).await });
        }
    }
}

pub struct Speeds {
    machine: Arc<nekko_machine::Machine>,
    library: Arc<Library>,
    /// The model server, for what a model was started with (its `resident` row).
    server: Arc<std::sync::OnceLock<Arc<nekko_engine::server::ModelServer>>>,
    /// Model id to its file, filled from the library on a miss.
    paths: Mutex<HashMap<String, String>>,
}

impl Speeds {
    pub fn new(
        machine: Arc<nekko_machine::Machine>,
        library: Arc<Library>,
        server: Arc<std::sync::OnceLock<Arc<nekko_engine::server::ModelServer>>>,
    ) -> Arc<Self> {
        Arc::new(Self { machine, library, server, paths: Mutex::default() })
    }

    /// What `model_id` runs with now, from the server's resident row; `None`
    /// when it is not resident here (an external server's model).
    fn config_of(&self, model_id: &str) -> Option<RunConfig> {
        let server = self.server.get()?;
        let row = server.resident().into_iter().find(|r| r.get("id").and_then(Value::as_str) == Some(model_id))?;
        Some(run_config(&row))
    }

    async fn path_of(&self, id: &str) -> Option<String> {
        if let Some(p) = self.paths.lock().unwrap().get(id) {
            return Some(p.clone());
        }
        let rows = self.library.list().await.ok()?;
        let mut paths = self.paths.lock().unwrap();
        for row in rows {
            if let (Some(id), Some(path)) =
                (row.get("id").and_then(|v| v.as_str()), row.get("path").and_then(|v| v.as_str()))
            {
                paths.insert(id.to_string(), path.to_string());
            }
        }
        paths.get(id).cloned()
    }

    async fn record(&self, model_id: String, s: DecodeSample) {
        // A model the library does not know (an external server's name) has no file to keep it against.
        if let Some(path) = self.path_of(&model_id).await {
            let alone = s.concurrent <= 1;
            self.machine.record_decode(&path, s.predicted_n, s.predicted_ms, alone).await;
            self.machine.record_prefill(&path, s.prompt_n, s.prompt_ms, alone).await;
            if let Some(config) = self.config_of(&model_id) {
                let t = ReplyTimings {
                    predicted_n: s.predicted_n,
                    predicted_ms: s.predicted_ms,
                    prompt_n: s.prompt_n,
                    prompt_ms: s.prompt_ms,
                    cache_n: s.cache_n,
                    draft_n: s.draft_n,
                    draft_accepted: s.draft_accepted,
                };
                self.machine.record_reply(&path, &config, &t, alone).await;
            }
        }
    }
}

/// A resident row as the configuration its speeds are kept under: the engine
/// and drafter it was started with and the load settings that move speed.
pub fn run_config(row: &Value) -> RunConfig {
    let p = &row["params"];
    let num = |v: &Value| v.as_f64().filter(|n| n.is_finite());
    let text = |v: &Value| match v {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    };
    let gpu = num(&row["gpuLayers"]);
    let total = num(&row["totalLayers"]);
    let placement = match row["loadedOn"].as_str() {
        Some("gpu") if gpu.zip(total).is_some_and(|(g, t)| g < t) => Some("split".to_string()),
        other => other.map(str::to_string),
    };
    RunConfig {
        runtime: row["runtime"].as_str().unwrap_or("unknown").to_string(),
        drafter: row["drafter"].as_str().unwrap_or("unknown").to_string(),
        context_tokens: num(&row["contextLength"]).or_else(|| num(&p["contextTokens"])),
        sessions: num(&p["parallelSlots"]),
        kv_cache: text(&p["kvCacheDtype"]),
        gpu_layers: gpu,
        total_layers: total,
        cpu_moe_layers: num(&p["cpuMoeLayers"]).filter(|n| *n > 0.0),
        flash_attention: text(&p["flashAttention"]),
        placement,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_resident_row_becomes_the_configuration_speeds_are_kept_under() {
        let row = json!({
            "id": "m", "runtime": "llama", "drafter": "mtp", "loadedOn": "gpu", "contextLength": 32768,
            "gpuLayers": 40, "totalLayers": 65,
            "params": { "parallelSlots": 2, "kvCacheDtype": "q8_0", "cpuMoeLayers": 0, "flashAttention": "on", "seed": 7 }
        });
        let c = run_config(&row);
        assert_eq!((c.runtime.as_str(), c.drafter.as_str()), ("llama", "mtp"));
        assert_eq!((c.context_tokens, c.sessions, c.kv_cache.as_deref()), (Some(32768.0), Some(2.0), Some("q8_0")));
        assert_eq!(
            (c.cpu_moe_layers, c.flash_attention.as_deref(), c.placement.as_deref()),
            (None, Some("on"), Some("split"))
        );
        // A model the daemon found still loaded has no engine or drafter on record.
        let found = run_config(&json!({ "id": "m", "loadedOn": "cpu", "params": {} }));
        assert_eq!(
            (found.runtime.as_str(), found.drafter.as_str(), found.placement.as_deref()),
            ("unknown", "unknown", Some("cpu"))
        );
    }
}
