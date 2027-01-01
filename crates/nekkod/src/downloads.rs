//! Model downloads, served from the daemon (`nekko-engine::download` and
//! `acquire`): `engine:downloadModel`, `engine:downloadCompanions`, `engine:visionFile`,
//! `engine:imageCompanions`, `engine:downloadImageCompanions`,
//! `engine:downloads`, `engine:cancelDownload` and `engine:dismissDownload`.
//!
//! The runtime installs (llama.cpp, stable-diffusion.cpp, MLX) still run in
//! the TS engine's own queue, so the list the UI sees is both: the host
//! sends its jobs here on every change (`engine:hostDownloads`), the daemon
//! publishes the merged list (`downloads:updated`), and a cancel or dismiss
//! for one of the host's jobs goes back to it (`engine:runtime`). When a
//! model finishes, the daemon does what the host did: turn on `autoStart`
//! and save a GPU-first preset for it.

use crate::hub::Hub;
use crate::library::Library;
use nekko_engine::BoxFuture;
use nekko_engine::acquire;
use nekko_engine::catalog::Catalog;
use nekko_engine::download::{Downloads, Fetch, HttpFetch, Reply, Request};
use nekko_engine::folders::companions_dir;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

pub const CHANNELS: &[&str] = &[
    "engine:downloadModel",
    "engine:downloadCompanions",
    "engine:visionFile",
    "engine:imageCompanions",
    "engine:downloadImageCompanions",
    "engine:downloads",
    "engine:cancelDownload",
    "engine:dismissDownload",
    "engine:hostDownloads",
    "engine:downloadRunOption",
];

/// Downloads from Hugging Face wherever the config says it is (`huggingFaceUrl`).
pub struct Rebased(pub HttpFetch, pub Option<String>);

impl Fetch for Rebased {
    fn get(&self, url: String, headers: Vec<(String, String)>) -> BoxFuture<Result<Reply, String>> {
        self.0.get(crate::catalog::rebase(url, self.1.as_deref()), headers)
    }
}

pub struct ModelDownloads {
    queue: Downloads,
    library: Arc<Library>,
    catalog: Arc<Catalog>,
    hub: Hub,
    /// The host's own jobs (runtime installs), as it last sent them.
    host_jobs: Mutex<Vec<Value>>,
    /// Every job's last state, so a finished model is followed up once.
    seen: Mutex<HashMap<String, String>>,
    /// Per-group completion state, so a probe runs once per done group.
    seen_groups: Mutex<HashMap<String, bool>>,
    /// Engine job states, to detect when an install just completed.
    seen_engine: Mutex<HashMap<String, String>>,
    /// Models being loaded again with the projector that just landed. Written
    /// under `seen`, so a landed projector is always in one or the other.
    reloading: Mutex<HashSet<String>>,
    /// Models whose projector download the user cancelled: `installForFiles`
    /// does not start it again until it is asked for or the app restarts.
    held: Mutex<HashSet<String>>,
}

/// A vision model whose projector is not on disk.
fn lacks_projector(model: &Value) -> bool {
    model["modality"] == "vision" && model["hasProjector"] != true
}

fn landed(p: &str) -> bool {
    std::fs::metadata(p).is_ok_and(|m| m.len() > 0)
}

impl ModelDownloads {
    pub fn new(fetch: Arc<dyn Fetch>, library: Arc<Library>, catalog: Arc<Catalog>, hub: Hub) -> Arc<Self> {
        Arc::new_cyclic(|me: &std::sync::Weak<ModelDownloads>| {
            let me = me.clone();
            let queue = Downloads::new(fetch, Arc::new(nekko_js::now_ms_f64), move |jobs| {
                if let Some(me) = me.upgrade() {
                    me.changed(jobs);
                }
            });
            ModelDownloads {
                queue,
                library,
                catalog,
                hub,
                host_jobs: Mutex::default(),
                seen: Mutex::default(),
                seen_groups: Mutex::default(),
                seen_engine: Mutex::default(),
                reloading: Mutex::default(),
                held: Mutex::default(),
            }
        })
    }

    /// Ours and the host's, newest first.
    fn merged(&self, ours: Vec<Value>) -> Vec<Value> {
        let mut all = ours;
        all.extend(self.host_jobs.lock().unwrap().iter().cloned());
        let started = |j: &Value| j.get("startedAt").and_then(Value::as_f64).unwrap_or(0.0);
        all.sort_by(|a, b| started(b).partial_cmp(&started(a)).unwrap_or(std::cmp::Ordering::Equal));
        all
    }

    fn publish(&self, ours: Vec<Value>) {
        self.hub.publish("downloads:updated", Value::Array(self.merged(ours)), false);
    }

    /// The queue changed: tell the UI, follow up finished models, and run
    /// engine-compat probes when a whole download group lands.
    fn changed(self: &Arc<Self>, jobs: Vec<Value>) {
        let (projectors, finished) = {
            let mut seen = self.seen.lock().unwrap();
            let projectors = acquire::finished_projectors(&jobs, &seen);
            self.reloading.lock().unwrap().extend(projectors.iter().cloned());
            (projectors, acquire::finished_model_jobs(&jobs, &mut seen))
        };
        let finished_groups = acquire::finished_model_groups(&jobs, &mut self.seen_groups.lock().unwrap());
        let engine_installed = self.engine_jobs_just_done(&jobs);
        self.publish(jobs);

        for id in projectors {
            let me = self.clone();
            tokio::spawn(async move {
                me.library.reload_when_idle(&id).await;
                me.reloading.lock().unwrap().remove(&id);
            });
        }
        let me = self.clone();
        if !finished.is_empty() || !finished_groups.is_empty() || engine_installed {
            tokio::spawn(async move {
                for job in &finished {
                    if let Err(e) = me.on_model_downloaded(job).await {
                        eprintln!("nekkod: after downloading {}: {e}", job["id"]);
                    }
                }
                for (group_id, first_shard) in &finished_groups {
                    if let Err(e) = me.probe_model_group(group_id, first_shard).await {
                        eprintln!("nekkod: probe after group {group_id}: {e}");
                    }
                }
                if engine_installed {
                    me.reprobe_failing_models().await;
                }
            });
        }
    }

    /// Whether any engine install job just transitioned to `done`.
    fn engine_jobs_just_done(&self, jobs: &[Value]) -> bool {
        let mut seen = self.seen_engine.lock().unwrap();
        let present: std::collections::HashSet<String> =
            jobs.iter().filter_map(|j| j.get("id").and_then(Value::as_str).map(str::to_string)).collect();
        seen.retain(|id, _| present.contains(id));
        let mut any = false;
        for j in jobs {
            let kind = j.get("kind").and_then(Value::as_str).unwrap_or_default();
            if kind != "engine" {
                continue;
            }
            let id = j.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
            let state = j.get("state").and_then(Value::as_str).unwrap_or_default().to_string();
            let prev = seen.get(&id).map(String::as_str).unwrap_or_default();
            if state == "done" && prev != "done" {
                any = true;
            }
            seen.insert(id, state);
        }
        any
    }

    /// What finishing a model download sets up for free: the engine starts
    /// with the app from now on, and the model gets settings planned for
    /// this machine. An existing preset is a choice somebody made.
    async fn on_model_downloaded(&self, job: &Value) -> Result<(), String> {
        let engine = crate::library::engine_settings(&self.library.settings());
        if !nekko_js::truthy(engine.get("autoStart")) {
            self.library.save_engine(json!({ "autoStart": true })).await?;
        }
        let list = self.library.list().await?;
        let Some(model) = acquire::downloaded_model(&list, job) else { return Ok(()) };
        // Stock Qwen3.8-27B on an NVIDIA engine drafts with DFlash2 by default:
        // fetch the head with it.
        if nekko_engine::drafters::stock_dflash2_target(&model) {
            self.fetch_default_drafter(&list).await;
        }
        // A picture model starts only with its text encoders and VAE: fetch
        // them now, wherever the download was started from, rather than at
        // the first prompt. Files already on disk are skipped.
        if model.get("modality").and_then(Value::as_str) == Some("image")
            && acquire::image_companion_set_for(&model).is_some_and(|set| set["manualSetup"] != true)
        {
            let id = model.get("id").map(nekko_js::display).unwrap_or_default();
            self.download_image_companions(&id, false).await?;
        }
        if nekko_engine::library::folder_model(&model) || nekko_js::truthy(model.get("preset")) {
            return Ok(());
        }
        let hw = self.library.hardware().await;
        // No GPU to fill: the engine defaults already mean CPU.
        if hw.devices.is_empty() {
            return Ok(());
        }
        let (_, _, install) = self.library.host_state().await;
        let version = install.as_ref().and_then(|i| i.get("version"));
        let floor = self.library.overhead_floor(version);
        if let Some(preset) = acquire::gpu_first_preset(&model, Some(&hw), floor) {
            let id = model.get("id").map(nekko_js::display).unwrap_or_default();
            self.library.save_preset(&id, preset).await?;
        }
        Ok(())
    }

    /// Run a vocab-only probe after all jobs in a download group land, and
    /// save the verdict on the library row (`engineReads`).
    ///
    /// If the probe fails and the installed engine is behind the pinned build,
    /// queue an engine update. After the update completes, `reprobe_failing_models`
    /// runs and clears the outdated verdict.
    async fn probe_model_group(&self, group_id: &str, first_shard: &str) -> Result<(), String> {
        use nekko_engine::load_check::{EngineInUse, Source};
        use nekko_engine::probe::probe_tokenizer;

        let (_, _, install) = self.library.host_state().await;
        let Some(install) = install else { return Ok(()) };
        let engine = EngineInUse::from_install(&install);

        // Only the managed engine: external engines are the user's concern.
        if engine.source != Source::Managed {
            return Ok(());
        }
        let Some(bin_path) = install.get("binPath").and_then(Value::as_str) else { return Ok(()) };
        let Some(version) = install.get("version").and_then(Value::as_str).filter(|v| !v.is_empty()) else {
            return Ok(());
        };

        // Find the library row now, before probing, so we can check the
        // modality and get the model id. Only llama.cpp modalities are probed:
        // chat, vision, embedding, and draft (which llama.cpp serves as a speculative
        // decoding draft). Image (Stable Diffusion/FLUX), audio (Whisper/Parakeet)
        // and other runtimes do not use llama-tokenize at all.
        let list = self.library.list().await?;
        let model_row = acquire::downloaded_model(&list, &serde_json::json!({ "dest": first_shard }));
        let Some(model_row) = model_row else { return Ok(()) };

        let modality = model_row.get("modality").and_then(Value::as_str).unwrap_or_default();
        match modality {
            "chat" | "vision" | "embedding" | "draft" => {}
            _ => return Ok(()),
        }

        let model_id = model_row.get("id").and_then(Value::as_str).map(str::to_string).unwrap_or_default();
        if model_id.is_empty() {
            return Ok(());
        }

        // Look up the model's group label for the engine-update job (fix #4).
        let group_label = model_row
            .get("name")
            .and_then(Value::as_str)
            .map(|n| format!("Updating the engine for {n}"))
            .unwrap_or_else(|| "Updating the engine for this model".into());

        let shard_path = nekko_tools::path::native::resolve(&[first_shard]);
        let io = nekko_engine::install::SystemIo { client: reqwest::Client::new(), github_api: None };
        let verdict = probe_tokenizer(bin_path, &shard_path, version, &io).await;

        // No tokenize binary next to the server, or spawn/timeout failure → no verdict, skip.
        let Some(verdict) = verdict else { return Ok(()) };

        self.library.save_engine_reads(&model_id, Some(verdict.to_value())).await?;

        // If the probe failed and the engine is behind the pin, queue an update
        // as part of the model's download group so the UI shows one coherent item.
        // Re-use the installed build variant (CPU, CUDA, Metal …) by reading from
        // `outdated.buildId`, which detect() already computes from engine.json.
        // Passing `None` would let install() re-probe the hardware and pick the
        // "best" build (e.g. CUDA on a CUDA machine), but the test fake-GitHub only
        // serves the installed variant's archive — and in production we want the
        // update to stay on the same backend the user already has.
        if !verdict.ok
            && let Some(installed_version) = install.get("version").and_then(Value::as_str)
            && nekko_engine::builds::outdated_llama("llama", installed_version).is_some()
            && let Some(installs) = self.library.get_installs()
        {
            let build_id = install.get("outdated").and_then(|o| o.get("buildId")).and_then(Value::as_str);
            let result =
                installs.llama.install(build_id, Some(group_id), Some(&group_label), Some("Engine update")).await;
            crate::logs::note(&format!(
                "nekkod: engine probe failed for {model_id}, queuing engine update: {}",
                result["message"].as_str().unwrap_or_default()
            ));
        }

        Ok(())
    }

    /// After an engine install lands, re-probe every model whose `engineReads`
    /// verdict is failing. The new verdict uses the updated engine version and
    /// will clear the block if the update fixed the incompatibility.
    async fn reprobe_failing_models(&self) {
        use nekko_engine::load_check::{EngineInUse, Source};
        use nekko_engine::probe::probe_tokenizer;

        let (_, _, install) = self.library.host_state().await;
        let Some(install) = install else { return };
        let engine = EngineInUse::from_install(&install);
        if engine.source != Source::Managed {
            return;
        }
        let Some(bin_path) = install.get("binPath").and_then(Value::as_str) else { return };
        let Some(version) = install.get("version").and_then(Value::as_str).filter(|v| !v.is_empty()) else {
            return;
        };

        let Ok(list) = self.library.list().await else { return };
        let io = nekko_engine::install::SystemIo { client: reqwest::Client::new(), github_api: None };
        for row in &list {
            // Only re-probe models with a failing verdict from a different engine version.
            let reads = row.get("engineReads");
            let needs_reprobe = reads.and_then(|r| r.get("ok")).and_then(Value::as_bool) == Some(false)
                && reads.and_then(|r| r.get("version")).and_then(Value::as_str) != Some(version);
            if !needs_reprobe {
                continue;
            }
            // Only re-probe llama.cpp modalities (same set as probe_model_group).
            let modality = row.get("modality").and_then(Value::as_str).unwrap_or_default();
            if !matches!(modality, "chat" | "vision" | "embedding" | "draft") {
                continue;
            }
            let Some(path) = row.get("path").and_then(Value::as_str) else { continue };
            let id = row.get("id").map(nekko_js::display).unwrap_or_default();
            if let Some(verdict) = probe_tokenizer(bin_path, path, version, &io).await {
                let v = verdict.to_value();
                if let Err(e) = self.library.save_engine_reads(&id, Some(v)).await {
                    eprintln!("nekkod: reprobe save for {id}: {e}");
                }
            }
        }
    }

    /// Queue the DFlash2 head when this library has a stock Qwen3.8-27B and
    /// no head, on a CUDA engine. The file is checked against its published
    /// SHA-256. Returns whether it was queued.
    async fn fetch_default_drafter(&self, list: &[Value]) -> bool {
        use nekko_engine::drafters;
        // Reading the install records its backend.
        let _ = self.library.host_state().await;
        let backend = nekko_engine::capacity::engine_backend();
        if !drafters::head_wanted(list, backend.as_deref()) {
            return false;
        }
        let plan = drafters::head_download_plan(&self.library.models_dir());
        if plan["ok"] != true || self.ours(plan["main"]["id"].as_str().unwrap_or_default()) {
            return false;
        }
        let mut req = Request::from_value(&plan["main"]);
        req.verify = Some(std::sync::Arc::new(|path: String| {
            Box::pin(async move {
                let hash =
                    tokio::task::spawn_blocking(move || nekko_engine::install::sha256_file(&path)).await.ok().flatten();
                (hash.as_deref() != Some(drafters::DFLASH2_SHA256))
                    .then(|| "The DFlash2 drafter does not match its published checksum.".to_string())
            }) as nekko_engine::BoxFuture<Option<String>>
        }));
        self.queue.start(req);
        crate::logs::note("nekkod: downloading the DFlash2 drafter for Qwen3.8-27B (the NVIDIA default)");
        true
    }

    /// Once per data dir: a library that already has a stock Qwen3.8-27B gets
    /// its head on an NVIDIA engine. Recorded in the engine settings
    /// (`dflash2HeadQueued`) so a head someone deletes is not fetched again.
    pub async fn fetch_default_drafter_once(&self) {
        let engine = crate::library::engine_settings(&self.library.settings());
        if nekko_js::truthy(engine.get("dflash2HeadQueued")) {
            return;
        }
        let Ok(list) = self.library.list().await else { return };
        if self.fetch_default_drafter(&list).await {
            let _ = self.library.save_engine(json!({ "dflash2HeadQueued": true })).await;
        }
    }

    fn hf_token(&self) -> Option<String> {
        nekko_js::truthy_str(self.library.settings().get("hfToken")).map(str::to_string)
    }

    fn start(&self, planned: &Value, verify_gguf: bool) -> Value {
        let mut req = Request::from_value(planned);
        req.verify = verify_gguf.then(nekko_engine::download::gguf_verify);
        if let (Some(sha), Some(bytes)) = (planned["sha256"].as_str(), planned["bytes"].as_u64()) {
            let sha = sha.to_string();
            req.verify = Some(Arc::new(move |path: String| {
                let sha = sha.clone();
                Box::pin(async move {
                    let valid = tokio::task::spawn_blocking(move || {
                        std::fs::metadata(&path).is_ok_and(|m| m.len() == bytes)
                            && nekko_engine::install::sha256_file(&path).as_deref() == Some(&sha)
                    })
                    .await
                    .unwrap_or(false);
                    (!valid).then(|| "The supporting file did not match its published size and checksum.".to_string())
                }) as nekko_engine::BoxFuture<Option<String>>
            }));
        }
        self.queue.start(req)
    }

    /// One quantization of a catalog model (`downloadModel`).
    async fn download_model(&self, model_id: &str, quant: &str, choice: &Value) -> Value {
        let mut model = self.catalog.model(model_id).await;
        let selected = model["quants"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|q| q["label"] == quant && (choice.is_null() || q["file"] == choice["file"]))
            .cloned();
        let Some(selected) = selected else { return acquire::refusal("That build is no longer published.") };
        let dir = self.library.models_dir();
        let mut base_plan = None;
        let file = selected["file"].as_str().unwrap_or_default();
        // No library scan for an ordinary build. A detail download has already read its
        // header, but other entry points may not have, so check the selected file here.
        let facts = if matches!(selected["format"].as_str(), Some("mlx" | "safetensors")) {
            None
        } else {
            self.catalog.file_facts(model_id, file).await
        };
        let dependent = model["dependent"] == true
            || selected["dependent"] == true
            || !choice.is_null()
            || facts.as_ref().is_some_and(Catalog::facts_are_dependent);
        if dependent {
            let installed = match self.library.list().await {
                Ok(m) => m,
                Err(e) => return acquire::refusal(format!("Could not check the local base models: {e}")),
            };
            if let Some(companion) = self.catalog.companion(&model, &selected, &installed, true).await {
                if choice.is_null() {
                    return acquire::refusal("Open this companion in the catalog to choose how to download it.");
                }
                if let Some(reason) = companion["reason"].as_str() {
                    return acquire::refusal(reason);
                }
                let offered = &companion["base"];
                let accepted = &choice["base"];
                if companion["installedBase"].is_null() {
                    // A draft can come first; its base is downloaded or found later.
                    if offered.is_null() && !(companion["kind"] == "draft" && accepted.is_null()) {
                        return acquire::refusal("No compatible base build was verified.");
                    }
                    if !accepted.is_null() {
                        if offered != accepted {
                            return acquire::refusal(
                                "The compatible base download changed. Reopen the model page and check its size before downloading both.",
                            );
                        }
                        let repo = offered["repo"].as_str().unwrap_or_default();
                        let label = offered["quant"].as_str().unwrap_or_default();
                        let mut base = self.catalog.model(repo).await;
                        let build = base["quants"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .find(|q| q["label"] == label && q["file"] == offered["file"])
                            .cloned();
                        let Some(build) = build else {
                            return acquire::refusal("The compatible base build is no longer available.");
                        };
                        base["quants"] = json!([build]);
                        let plan = acquire::model_download_plan(&base, repo, label, &dir, &landed);
                        if plan["ok"] != true {
                            return plan;
                        }
                        base_plan = Some(plan);
                    }
                }
                // A GGUF adapter is one file. It must not inherit the repository's
                // projector or tokenizer (including when its filename did not say LoRA).
                if companion["kind"] == "lora" {
                    let mut selected = selected;
                    selected["extraFiles"] = json!([]);
                    model["quants"] = json!([selected]);
                } else {
                    model["quants"] = json!([selected]);
                }
            } else if !choice["base"].is_null() {
                return acquire::refusal("This build does not have a verified base download.");
            } else {
                model["quants"] = json!([selected]);
            }
        } else {
            model["quants"] = json!([selected]);
        }
        let plan = acquire::model_download_plan(&model, model_id, quant, &dir, &landed);
        if plan["ok"] != true {
            return plan;
        }
        // Plan and validate both before enqueuing either. Do not re-download a
        // compatible installed base, even if it appeared after the page opened.
        let paired = base_plan.is_some();
        let job = self.start_plan(&plan);
        if let Some(base) = base_plan {
            self.start_plan(&base);
        }
        json!({ "ok": true, "message": if paired { json!("Queued the companion and its base model.") } else { plan["message"].clone() }, "jobId": job["id"] })
    }

    fn start_plan(&self, plan: &Value) -> Value {
        let job = self.start(&plan["main"], plan["verifyGguf"] == true);
        for extra in plan["extras"].as_array().into_iter().flatten() {
            self.start(extra, false);
        }
        job
    }

    /// The files a model on disk is missing, from its repo (`downloadCompanions`).
    async fn download_companions(&self, model_id: &str) -> Result<Value, String> {
        let Some(model) = self.library.find(model_id).await? else {
            return Ok(acquire::refusal("That model is not in the library."));
        };
        let Some(repo) = acquire::source_repo_for(&model) else {
            let name = model.get("name").map(nekko_js::display).unwrap_or_default();
            return Ok(acquire::refusal(format!(
                "Cannot tell which Hugging Face repo {name} came from, so there is nowhere to fetch its companion files from."
            )));
        };
        self.held.lock().unwrap().remove(model_id);
        let found = self.catalog.companions(&repo).await;
        let plan = acquire::companions_plan(&model, &repo, &found, &self.library.models_dir(), &landed);
        for request in plan["requests"].as_array().into_iter().flatten() {
            self.start(request, false);
        }
        Ok(json!({ "ok": plan["ok"], "message": plan["message"] }))
    }

    /// The download that lets a vision model without its projector see
    /// (`visionFile`): `{ bytes, held }`, or null when there is none to fetch.
    async fn vision_file(&self, model_id: &str) -> Result<Value, String> {
        let model = self.library.find(model_id).await?;
        let Some(repo) = model.filter(lacks_projector).and_then(|m| acquire::source_repo_for(&m)) else {
            return Ok(Value::Null);
        };
        let held = self.held.lock().unwrap().contains(model_id);
        Ok(self.catalog.projector_bytes(&repo).await.map_or(Value::Null, |b| json!({ "bytes": b, "held": held })))
    }

    /// Whether `model_id`'s projector is on its way: downloading, or landed and
    /// the running model not yet loaded again with it.
    fn projector_arriving(&self, model_id: &str) -> bool {
        // The queue first: one that lands after this read still counts as downloading.
        let jobs = self.queue.list();
        let seen = self.seen.lock().unwrap();
        self.reloading.lock().unwrap().contains(model_id)
            || jobs.iter().any(|j| {
                acquire::is_projector_job(j)
                    && j["target"] == model_id
                    && match j["state"].as_str().unwrap_or_default() {
                        "done" => seen.get(j["id"].as_str().unwrap_or_default()).map(String::as_str) != Some("done"),
                        state => matches!(state, "queued" | "downloading" | "verifying"),
                    }
            })
    }

    /// For a turn with a photo on a model that could not see at admission:
    /// waits for a projector on its way, starts one when the user chose
    /// `installForFiles`, and says whether the model can see now.
    pub async fn can_see_by_now(&self, model_id: &str) -> bool {
        let model = self.library.find(model_id).await.ok().flatten();
        if model.as_ref().is_some_and(lacks_projector)
            && self.library.settings()["installForFiles"] == true
            && !self.held.lock().unwrap().contains(model_id)
            && !self.projector_arriving(model_id)
            && let Err(e) = self.download_companions(model_id).await
        {
            eprintln!("nekkod: fetching what {model_id} needs to see: {e}");
        }
        while self.projector_arriving(model_id) {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
        self.library.find(model_id).await.ok().flatten().is_some_and(|m| m["hasProjector"] == true)
    }

    /// An image model's text encoders and VAE (`imageCompanions`).
    async fn image_companions(&self, model_id: &str) -> Result<Value, String> {
        let model = self.library.find(model_id).await?;
        let Some(model) = model.filter(|m| m.get("modality").and_then(Value::as_str) == Some("image")) else {
            return Ok(Value::Null);
        };
        let dir = self.library.models_dir();
        let id = model.get("id").map(nekko_js::display).unwrap_or_default();
        let token = self.hf_token();
        tokio::task::spawn_blocking(move || {
            let beside = acquire::companions_beside(&model, &[companions_dir(&dir, &id)]);
            acquire::image_companion_status(&model, &acquire::image_companions_dir(&dir), &beside, token.is_some())
        })
        .await
        .map_err(|e| e.to_string())
    }

    /// Fetch what an image model's set lacks (`downloadImageCompanions`).
    async fn download_image_companions(&self, model_id: &str, accept_official: bool) -> Result<Value, String> {
        let Some(model) = self.library.find(model_id).await? else {
            return Ok(acquire::refusal("That model is not in the library."));
        };
        let status = self.image_companions(model_id).await?;
        let token = self.hf_token();
        let plan = acquire::image_companions_plan_with_consent(
            &model,
            &status,
            token.as_deref(),
            &self.library.models_dir(),
            accept_official,
        );
        for request in plan["requests"].as_array().into_iter().flatten() {
            self.start(request, false);
        }
        Ok(json!({ "ok": plan["ok"], "message": plan["message"] }))
    }

    /// The queue, which the runtime installs share.
    pub fn queue(&self) -> Downloads {
        self.queue.clone()
    }

    /// Cancelling `id` (a job, or any of its group) also cancels these projectors.
    fn hold_projectors(&self, id: &str) {
        let jobs = self.queue.list();
        let group = jobs.iter().find(|j| j["id"] == id).map(|j| j["group"].clone()).unwrap_or_default();
        let targets = jobs
            .iter()
            .filter(|j| acquire::is_projector_job(j) && (j["id"] == id || (!group.is_null() && j["group"] == group)))
            .filter_map(|j| j["target"].as_str().map(str::to_string));
        self.held.lock().unwrap().extend(targets);
    }

    fn ours(&self, id: &str) -> bool {
        self.queue.list().iter().any(|j| j.get("id").and_then(Value::as_str) == Some(id))
    }

    pub async fn route(self: &Arc<Self>, channel: &str, args: &[Value]) -> Result<Value, String> {
        let text = |i: usize| args.get(i).map(nekko_js::display).unwrap_or_else(|| "undefined".into());
        match channel {
            "engine:downloadModel" => {
                Ok(self.download_model(&text(0), &text(1), args.get(2).unwrap_or(&Value::Null)).await)
            }
            "engine:downloadCompanions" => self.download_companions(&text(0)).await,
            "engine:visionFile" => self.vision_file(&text(0)).await,
            "engine:imageCompanions" => {
                let status = self.image_companions(&text(0)).await?;
                // The existing UI treats a null package as custom setup. Keep
                // manual packages out of the automatic download controls.
                Ok(if status["manualSetup"] == true { Value::Null } else { status })
            }
            "engine:downloadImageCompanions" => {
                let accepted =
                    args.get(1).and_then(|v| v.get("acceptOfficialDecoderLicense")) == Some(&Value::Bool(true));
                self.download_image_companions(&text(0), accepted).await
            }
            // The host's jobs arrive pushed (`engine:hostDownloads`); with the
            // runtimes here, its queue is empty.
            "engine:downloads" => Ok(Value::Array(self.merged(self.queue.list()))),
            "engine:cancelDownload" | "engine:dismissDownload" => {
                let id = text(0);
                let cancel = channel == "engine:cancelDownload";
                // A job that is not ours is unknown (the host's queue holds nothing
                // since the runtime installs moved here): nothing to do, as before.
                // Cancelling a model discards it (and its whole group); the queue
                // deletes the files once the transfer has stopped.
                if self.ours(&id) {
                    if cancel {
                        self.hold_projectors(&id);
                        self.queue.cancel(&id);
                    } else {
                        self.queue.dismiss(&id);
                    }
                }
                Ok(Value::Null)
            }
            // The host's queue changed: merge it into what the UI sees.
            "engine:hostDownloads" => {
                *self.host_jobs.lock().unwrap() = args.first().and_then(Value::as_array).cloned().unwrap_or_default();
                self.publish(self.queue.list());
                Ok(Value::Null)
            }
            "engine:downloadRunOption" => Ok(self.download_run_option(&text(0)).await),
            other => Err(format!("{other} is not a download channel")),
        }
    }

    /// Queue the base model and drafter for a run-option combo, skipping files
    /// already on disk or already in the queue. Downloads use the pinned HF
    /// revision; sha256 and exact size are verified before the file is accepted.
    /// Returns `{ ok, message }`.
    async fn download_run_option(&self, combo_id: &str) -> Value {
        use nekko_engine::run_options::{COMBOS, DSPINE_SAFETENSORS_BYTES, DSPINE_SAFETENSORS_SHA256};

        let Some(combo) = COMBOS.iter().find(|c| c.id == combo_id) else {
            return acquire::refusal("Unknown run option.");
        };
        if !combo.runnable {
            return acquire::refusal("This option is not yet available.");
        }

        let dir = self.library.models_dir();
        let mut started = 0u32;

        // ---- Base model (always a single GGUF, pinned to its HF revision) ----
        let base = &combo.base;
        if let Some(file) = base.file {
            let model = serde_json::json!({
                "name": combo.model,
                "quants": [{ "label": "Q4_K_M", "file": file }],
            });
            let plan = acquire::model_download_plan(&model, base.repo, "Q4_K_M", &dir, &landed);
            let job_id = plan["main"]["id"].as_str().unwrap_or_default();
            if plan["ok"] == true && !self.ours(job_id) {
                let mut req = Request::from_value(&plan["main"]);
                // Pin to the exact HF commit so the sha256 is meaningful.
                if !base.revision.is_empty() {
                    req.url = format!(
                        "https://huggingface.co/{}/resolve/{}/{}?download=true",
                        base.repo, base.revision, file
                    );
                }
                // Verify exact size first (fast), then sha256 (slower but ensures integrity).
                if let Some(sha) = base.sha256 {
                    req.verify = Some(pinned_verify(sha, base.size_bytes));
                }
                self.queue.start(req);
                started += 1;
            }
        }

        // ---- Drafter (if any) ----
        if let Some(extra) = &combo.extra {
            if let Some(file) = extra.file {
                // Single-file drafter (e.g. DFlash2): pin revision, verify sha256 + size.
                let model = serde_json::json!({
                    "name": combo.drafter,
                    "quants": [{ "label": "Q4_K_M", "file": file }],
                });
                let plan = acquire::model_download_plan(&model, extra.repo, "Q4_K_M", &dir, &landed);
                let job_id = plan["main"]["id"].as_str().unwrap_or_default();
                if plan["ok"] == true && !self.ours(job_id) {
                    let mut req = Request::from_value(&plan["main"]);
                    if !extra.revision.is_empty() {
                        req.url = format!(
                            "https://huggingface.co/{}/resolve/{}/{}?download=true",
                            extra.repo, extra.revision, file
                        );
                    }
                    if let Some(sha) = extra.sha256 {
                        req.verify = Some(pinned_verify(sha, extra.size_bytes));
                    }
                    self.queue.start(req);
                    for e in plan["extras"].as_array().into_iter().flatten() {
                        self.start(e, false);
                    }
                    started += 1;
                }
            } else {
                // Folder drafter (DSpine): enumerate files via catalog, pin each URL to the
                // revision, verify model.safetensors by sha256 + exact size.
                let model = self.catalog.model(extra.repo).await;
                let quants = model.get("quants").and_then(Value::as_array).cloned().unwrap_or_default();
                let first = quants
                    .iter()
                    .find(|q| matches!(q.get("format").and_then(Value::as_str), Some("safetensors")))
                    .or_else(|| quants.first())
                    .cloned();
                match first {
                    None => return acquire::refusal(format!("Could not list files for {}.", extra.repo)),
                    Some(quant) => {
                        let label = quant.get("label").and_then(Value::as_str).unwrap_or_default().to_string();
                        let plan = acquire::model_download_plan(&model, extra.repo, &label, &dir, &landed);
                        let job_id = plan["main"]["id"].as_str().unwrap_or_default();
                        if plan["ok"] == true && !self.ours(job_id) {
                            let main_file = plan["main"]["file"].as_str().unwrap_or("").to_string();
                            let mut main_req = Request::from_value(&plan["main"]);
                            // Pin the main file (model.safetensors) to the pinned revision.
                            if !extra.revision.is_empty() && !main_file.is_empty() {
                                main_req.url = format!(
                                    "https://huggingface.co/{}/resolve/{}/{}?download=true",
                                    extra.repo, extra.revision, main_file
                                );
                            }
                            // Verify model.safetensors by LFS sha256 and exact size.
                            if main_file.ends_with("model.safetensors") {
                                main_req.verify =
                                    Some(pinned_verify(DSPINE_SAFETENSORS_SHA256, DSPINE_SAFETENSORS_BYTES));
                            }
                            self.queue.start(main_req);
                            // Pin sidecar file URLs (config.json, plain git blob; no sha256 verify).
                            for e in plan["extras"].as_array().into_iter().flatten() {
                                let extra_file = e["file"].as_str().unwrap_or("").to_string();
                                let mut req = Request::from_value(e);
                                if !extra.revision.is_empty() && !extra_file.is_empty() {
                                    req.url = format!(
                                        "https://huggingface.co/{}/resolve/{}/{}?download=true",
                                        extra.repo, extra.revision, extra_file
                                    );
                                }
                                self.queue.start(req);
                            }
                            started += 1;
                        }
                    }
                }
            }
        }

        let message = if started == 0 {
            "Files already downloaded or queued.".to_string()
        } else {
            format!("Queued {}.", combo.label)
        };
        json!({ "ok": true, "message": message })
    }
}

/// A `<file>.part` untouched this long is an abandoned download (#1035).
/// A cancelled model leaves none (its files are deleted at once, so a new
/// download starts from byte 0); what remains is a runtime install's cancel
/// or a download the app stopped on.
pub const STALE_PART: std::time::Duration = std::time::Duration::from_secs(7 * 86_400);

/// Remove `.part` files under `dir` not written for [`STALE_PART`]; the queue
/// is not kept across restarts, so only a new download of the same file would
/// have resumed one (a cancelled model's `.part` is deleted, never resumed).
/// Returns the bytes freed. Never follows a symlink.
pub fn sweep_stale_parts(dir: &std::path::Path, now: std::time::SystemTime) -> u64 {
    let mut freed = 0;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).into_iter().flatten().flatten() {
            let Ok(meta) = std::fs::symlink_metadata(e.path()) else { continue };
            if meta.is_dir() {
                stack.push(e.path());
            } else if meta.is_file()
                && e.path().extension().is_some_and(|x| x == "part")
                && meta.modified().ok().and_then(|m| now.duration_since(m).ok()).is_some_and(|age| age >= STALE_PART)
                && std::fs::remove_file(e.path()).is_ok()
            {
                freed += meta.len();
            }
        }
    }
    freed
}

/// Build a size+sha256 verify closure for a pinned asset. Used by
/// `download_run_option` for each file that has a known sha256.
/// Returns `Some(error)` when size or hash does not match.
fn pinned_verify(sha: &'static str, size_bytes: u64) -> nekko_engine::download::Verify {
    std::sync::Arc::new(move |path: String| {
        Box::pin(async move {
            if let Ok(meta) = std::fs::metadata(&path)
                && meta.len() != size_bytes
            {
                return Some(format!("Size mismatch: expected {size_bytes} B, got {} B.", meta.len()));
            }
            let hash =
                tokio::task::spawn_blocking(move || nekko_engine::install::sha256_file(&path)).await.ok().flatten();
            (hash.as_deref() != Some(sha))
                .then(|| format!("Checksum does not match the pinned value (expected sha256 {}).", &sha[..8]))
        }) as nekko_engine::BoxFuture<Option<String>>
    })
}

#[cfg(test)]
mod stale_parts_tests {
    use super::*;

    #[test]
    fn only_old_part_files_go() {
        let d = std::env::temp_dir().join(format!("nekko-parts-{}", std::process::id()));
        std::fs::create_dir_all(d.join("gguf/repo")).unwrap();
        std::fs::write(d.join("gguf/repo/a.gguf.part"), b"12345").unwrap();
        std::fs::write(d.join("gguf/repo/b.gguf"), b"model").unwrap();
        let soon = std::time::SystemTime::now() + std::time::Duration::from_secs(60);
        assert_eq!(sweep_stale_parts(&d, soon), 0, "a fresh .part stays");
        let later = std::time::SystemTime::now() + STALE_PART + std::time::Duration::from_secs(60);
        assert_eq!(sweep_stale_parts(&d, later), 5);
        assert!(!d.join("gguf/repo/a.gguf.part").exists());
        assert!(d.join("gguf/repo/b.gguf").exists(), "finished models are never touched");
        std::fs::remove_dir_all(&d).unwrap();
    }
}

#[cfg(test)]
mod run_option_verify_tests {
    use super::*;
    use nekko_engine::run_options::{COMBOS, DSPINE_SAFETENSORS_BYTES, DSPINE_SAFETENSORS_SHA256};

    /// Every runnable combo that has a single-file asset carries a non-empty revision,
    /// a sha256 and an exact size. These are the values the verify closures check.
    #[test]
    fn all_runnable_single_file_assets_have_pinned_revision_sha256_and_size() {
        for combo in COMBOS.iter().filter(|c| c.runnable) {
            for (role, asset) in [("base", &combo.base)].into_iter().chain(combo.extra.as_ref().map(|e| ("extra", e))) {
                if asset.file.is_some() {
                    // Single-file asset: must be pinned.
                    assert!(
                        !asset.revision.is_empty(),
                        "{} {role}: revision must be set for a single-file asset",
                        combo.id
                    );
                    assert!(asset.sha256.is_some(), "{} {role}: sha256 must be set for a single-file asset", combo.id);
                    assert!(asset.size_bytes > 0, "{} {role}: size_bytes must be > 0", combo.id);
                }
            }
        }
    }

    /// The DSpine folder asset carries a non-empty revision; model.safetensors
    /// has its sha256 and size in the named constants used by the verify closure.
    #[test]
    fn dspine_folder_asset_has_revision_and_safetensors_sha256_is_non_empty() {
        let dspine = COMBOS.iter().find(|c| c.id == "qwen3.8-27b/flyx/dspine").unwrap();
        let extra = dspine.extra.as_ref().unwrap();
        assert!(extra.file.is_none(), "DSpine is a folder download (file must be None)");
        assert!(!extra.revision.is_empty(), "DSpine folder asset must have a pinned revision");
        assert!(!DSPINE_SAFETENSORS_SHA256.is_empty(), "DSPINE_SAFETENSORS_SHA256 must be set");
        const { assert!(DSPINE_SAFETENSORS_BYTES > 0, "DSPINE_SAFETENSORS_BYTES must be > 0") };
    }

    /// `pinned_verify` accepts a file with the right sha256 and size.
    #[tokio::test]
    async fn pinned_verify_accepts_correct_file() {
        let d = std::env::temp_dir().join(format!("nekko-verify-ok-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let path = d.join("f.bin");
        // Write known content; sha256("hello") is the standard test vector.
        let content = b"hello";
        std::fs::write(&path, content).unwrap();
        let sha = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
        let verify = pinned_verify(sha, content.len() as u64);
        let result = verify(path.to_string_lossy().into_owned()).await;
        assert!(result.is_none(), "correct sha256+size must pass: {result:?}");
        std::fs::remove_dir_all(&d).unwrap();
    }

    /// `pinned_verify` rejects a file with the wrong size (even before hashing).
    #[tokio::test]
    async fn pinned_verify_rejects_wrong_size() {
        let d = std::env::temp_dir().join(format!("nekko-verify-sz-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let path = d.join("f.bin");
        std::fs::write(&path, b"hello").unwrap();
        let sha = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
        let verify = pinned_verify(sha, 999);
        let result = verify(path.to_string_lossy().into_owned()).await;
        assert!(result.is_some(), "wrong size must fail");
        assert!(result.unwrap().contains("Size mismatch"));
        std::fs::remove_dir_all(&d).unwrap();
    }

    /// `pinned_verify` rejects a file with the right size but wrong sha256.
    #[tokio::test]
    async fn pinned_verify_rejects_wrong_sha256() {
        let d = std::env::temp_dir().join(format!("nekko-verify-sha-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let path = d.join("f.bin");
        let content = b"hello";
        std::fs::write(&path, content).unwrap();
        let wrong_sha = "0000000000000000000000000000000000000000000000000000000000000000";
        let verify = pinned_verify(wrong_sha, content.len() as u64);
        let result = verify(path.to_string_lossy().into_owned()).await;
        assert!(result.is_some(), "wrong sha256 must fail");
        assert!(result.unwrap().contains("Checksum"));
        std::fs::remove_dir_all(&d).unwrap();
    }
}
