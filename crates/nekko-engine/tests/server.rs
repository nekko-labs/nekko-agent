//! Replays the frozen TS model-server golden set (`golden/server.json`): the
//! same command lines, companion files, load-failure sentences and image
//! requests, and the same policy over the same scripted daemon: what loads,
//! what is evicted and when, what the router hears and what status reads.

use nekko_engine::BoxFuture;
use nekko_engine::launch::{self, Companions};
use nekko_engine::load_check::EngineInUse;
use nekko_engine::server::{Daemon, Engine, Env, ModelServer};
use serde_json::{Map, Value, json};
use std::collections::HashSet;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

fn golden() -> Value {
    serde_json::from_str(include_str!("golden/server.json")).unwrap()
}

fn norm(root: &str, v: &Value) -> Value {
    match v {
        // A path inside an embedded JSON string (Basalt's config) has its Windows
        // backslashes escaped, so fold that spelling of the root too.
        Value::String(s) => Value::String(
            s.replace(&root.replace('\\', "\\\\"), "<root>")
                .replace(root, "<root>")
                .replace("\\\\", "/")
                .replace('\\', "/"),
        ),
        Value::Array(a) => Value::Array(a.iter().map(|x| norm(root, x)).collect()),
        Value::Object(m) => Value::Object(m.iter().map(|(k, x)| (k.clone(), norm(root, x))).collect()),
        other => other.clone(),
    }
}

fn denorm(root: &str, v: &Value) -> Value {
    match v {
        Value::String(s) => Value::String(s.replace("<root>", root)),
        Value::Array(a) => Value::Array(a.iter().map(|x| denorm(root, x)).collect()),
        Value::Object(m) => Value::Object(m.iter().map(|(k, x)| (k.clone(), denorm(root, x))).collect()),
        other => other.clone(),
    }
}

fn scratch(name: &str) -> String {
    let dir = std::env::temp_dir().join(format!("local-model-server-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir.to_string_lossy().into_owned()
}

fn write_files(root: &str, files: &Value) {
    for (rel, text) in files.as_object().unwrap() {
        let p = Path::new(root).join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text.as_str().unwrap()).unwrap();
    }
}

fn join(parts: &[&str]) -> String {
    nekko_tools::path::native::join(parts)
}

fn companions_of(v: Option<&Value>) -> Companions {
    let s = |k: &str| v.and_then(|v| v.get(k)).and_then(Value::as_str).map(str::to_string);
    Companions {
        mmproj: s("mmproj"),
        chat_template_file: s("chatTemplateFile"),
        draft_model: s("draftModel"),
        draft_arch: None,
    }
}

#[test]
fn launches_models_as_the_host_does() {
    let g = golden();
    let root = scratch("pure");
    write_files(&root, &g["files"]);
    for c in g["args"].as_array().unwrap() {
        let flags: HashSet<String> = g["flagSets"][c["flags"].as_str().unwrap()]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| f.as_str().unwrap().to_string())
            .collect();
        let model = denorm(&root, &c["model"]);
        let companions = companions_of(Some(&denorm(&root, c.get("companions").unwrap_or(&Value::Null))));
        let caching = c.get("caching").and_then(Value::as_bool).unwrap_or(true);
        let out =
            launch::build_args(&model, "{port}", &c["params"], &companions, &|f| flags.contains(f), caching, None);
        assert_eq!(norm(&root, &json!(out)), c["out"], "{c}");
    }
    for c in g["explained"].as_array().unwrap() {
        let log: Vec<String> = c["log"].as_array().unwrap().iter().map(|l| l.as_str().unwrap().to_string()).collect();
        assert_eq!(launch::explain_load_error(&log), c["out"].as_str().unwrap(), "{c}");
    }
    let asked: Vec<&str> = g["asked"].as_array().unwrap().iter().map(|a| a.as_str().unwrap()).collect();
    for c in g["help"].as_array().unwrap() {
        let known = launch::known_flags(c["text"].as_str().unwrap());
        let out: Vec<bool> = asked.iter().map(|f| known.contains(*f)).collect();
        assert_eq!(json!(out), c["out"], "{c}");
    }
    for c in g["unsupported"].as_array().unwrap() {
        assert_eq!(json!(launch::unsupported_load_reason(&c["model"])), c["out"], "{c}");
    }
    for c in g["dll"].as_array().unwrap() {
        assert_eq!(json!(launch::is_missing_dll_exit(c["message"].as_str())), c["out"], "{c}");
    }
    assert_eq!(launch::missing_dll_message("The model server"), g["dllMessages"][0].as_str().unwrap());
    assert_eq!(launch::missing_dll_message("The image server"), g["dllMessages"][1].as_str().unwrap());
    for c in g["images"].as_array().unwrap() {
        let out = match launch::image_generation_body(&c["request"]) {
            Ok(body) => json!({ "body": body }),
            Err(problem) => json!({ "problem": problem }),
        };
        assert_eq!(nekko_js::stringify(&out), c["out"].as_str().unwrap(), "{}", c["request"]);
    }
    for c in g["memory"].as_array().unwrap() {
        let gpu = (!c["gpu"].is_null()).then(|| &c["gpu"]);
        assert_eq!(launch::engine_memory(gpu, c["total"].as_f64().unwrap()), c["out"], "{c}");
    }
    for c in g["reserves"].as_array().unwrap() {
        assert_eq!(json!(launch::reserves_endpoint(&c["patch"])), c["out"], "{c}");
    }
    let templates = join(&[&root, "engine", "templates"]);
    for (i, c) in g["companions"].as_array().unwrap().iter().enumerate() {
        let model = denorm(&root, &g["models"][i]);
        let dir = join(&[&root, "models", ".companions", c["id"].as_str().unwrap()]);
        let out = match launch::resolve_companions(&model, Some(&templates), Some(&dir)) {
            Ok(c) => c.to_value(),
            Err(e) => json!({ "error": e }),
        };
        assert_eq!(norm(&root, &out), c["out"], "{}", c["id"]);
    }
    let sd = denorm(&root, g["models"].as_array().unwrap().iter().find(|m| m["id"] == "sd").unwrap());
    for c in g["diffusion"].as_array().unwrap() {
        let out = if c["preset"] == "flux" {
            let flux = denorm(
                &root,
                &json!({ "id": "flux", "name": "FLUX.1 dev", "path": "<root>/models/flux1-dev.gguf", "sizeBytes": 4_000_000_000u64, "layers": 32, "maxContext": 32768, "addedAt": 1_600_000_000_123u64, "modality": "image" }),
            );
            launch::diffusion_args(&flux, "1234", None, Some(&join(&[&root, "models", ".companions", "image"])))
        } else {
            let mut model = sd.clone();
            if !c["preset"].is_null() {
                model["preset"] = json!({ "diffusion": denorm(&root, &c["preset"]) });
            }
            launch::diffusion_args(
                &model,
                "{port}",
                Some(&join(&[&root, "models", ".companions", "sd"])),
                Some(&join(&[&root, "models", ".companions", "image"])),
            )
        };
        let out = match out {
            Ok(a) => json!(a),
            Err(e) => json!({ "error": e }),
        };
        assert_eq!(norm(&root, &out), c["out"], "{}", c["preset"]);
    }
    let mlx_model = denorm(&root, &g["models"][6]);
    for c in g["mlx"].as_array().unwrap() {
        let draft = c["draft"].as_str().map(|d| d.replace("<root>", &root));
        let out = launch::mlx_args(&mlx_model, "9000", &c["params"], draft.as_deref());
        assert_eq!(norm(&root, &json!(out)), c["out"], "{c}");
    }
    std::fs::remove_dir_all(&root).ok();
}

/* --------------------------------------------------------- the scripted run */

struct Fake {
    case: Value,
    root: String,
    clock: Mutex<f64>,
    landed: Mutex<bool>,
    settings: Mutex<Value>,
    models: Vec<Value>,
    flags: Arc<HashSet<String>>,
    children: Mutex<Vec<Value>>,
    calls: Mutex<Vec<Value>>,
    serving: Mutex<bool>,
    spawns: Mutex<Map<String, Value>>,
    n: Mutex<u64>,
}

impl Fake {
    fn now(&self) -> f64 {
        *self.clock.lock().unwrap()
    }
}

impl Daemon for Fake {
    fn serve(&self, config: Value) -> BoxFuture<Value> {
        self.calls.lock().unwrap().push(norm(&self.root, &json!({ "serve": config })));
        let res = self.case.get("serve").cloned().unwrap_or_else(|| {
            json!({ "ok": true, "message": format!("Listening on {}:{}", nekko_js::display(&config["host"]), nekko_js::display(&config["port"])) })
        });
        if res["ok"] == true {
            *self.serving.lock().unwrap() = true;
        }
        Box::pin(async move { res })
    }
    fn stop_serving(&self) -> BoxFuture<()> {
        self.calls.lock().unwrap().push(json!({ "stopServing": true }));
        *self.serving.lock().unwrap() = false;
        Box::pin(async {})
    }
    fn serving(&self) -> BoxFuture<bool> {
        let s = *self.serving.lock().unwrap();
        Box::pin(async move { s })
    }
    fn spawn(&self, spec: Value) -> BoxFuture<Value> {
        self.calls.lock().unwrap().push(norm(&self.root, &json!({ "spawn": spec })));
        let id = spec["modelId"].as_str().unwrap().to_string();
        let next = {
            let mut spawns = self.spawns.lock().unwrap();
            spawns
                .get_mut(&id)
                .and_then(|q| q.as_array_mut())
                .and_then(|q| if q.is_empty() { None } else { Some(q.remove(0)) })
        };
        let out = match next {
            Some(Value::Object(f)) => json!({ "status": "failed", "message": f["message"], "log": f["log"] }),
            _ => {
                let n = {
                    let mut n = self.n.lock().unwrap();
                    *n += 1;
                    *n
                };
                *self.landed.lock().unwrap() = true;
                let now = self.now();
                let c = json!({ "modelId": id, "kind": spec["kind"], "port": 40000 + n, "pid": 1000 + n, "startedAt": now, "lastUsedAt": now, "activeRequests": 0 });
                let mut children = self.children.lock().unwrap();
                children.retain(|x| x["modelId"] != id.as_str());
                children.push(c);
                json!({ "status": "ready", "port": 40000 + n, "pid": 1000 + n })
            }
        };
        Box::pin(async move { out })
    }
    fn kill(&self, model_id: String) -> BoxFuture<bool> {
        self.calls.lock().unwrap().push(json!({ "kill": model_id }));
        let mut children = self.children.lock().unwrap();
        let before = children.len();
        children.retain(|x| x["modelId"] != model_id.as_str());
        let killed = children.len() < before;
        Box::pin(async move { killed })
    }
    fn list(&self) -> BoxFuture<Vec<Value>> {
        let l = self.children.lock().unwrap().clone();
        Box::pin(async move { l })
    }
}

impl Env for Fake {
    fn settings(&self) -> Value {
        self.settings.lock().unwrap().clone()
    }
    fn prompt_caching(&self) -> bool {
        self.case.get("promptCaching").and_then(Value::as_bool).unwrap_or(true)
    }
    fn engine(&self, runtime: &'static str) -> BoxFuture<Option<Engine>> {
        let file = match runtime {
            "diffusion" => "sd-server.exe",
            "mlx" => "mlx_lm.server",
            "mlx-dflash2" => "mlx_vlm.server",
            "airllm" => "python",
            "basalt" => "basalt.exe",
            "flyx" => "flyx.exe",
            "bloomery" => "bloomery-serve.exe",
            _ => "llama-server.exe",
        };
        let on = self.case.get("bins").and_then(|b| b.get(runtime)) == Some(&Value::Bool(true));
        // `engine: { source, version }` says which llama.cpp this is; a managed engine of unknown version otherwise.
        let install = self.case.get("engine").cloned().unwrap_or_else(|| json!({ "source": "managed" }));
        let p = on.then(|| {
            let bin = join(&[&self.root, "engine", file]);
            let mut install = install;
            install["binPath"] = json!(bin);
            Engine { bin, in_use: EngineInUse::from_install(&install) }
        });
        Box::pin(async move { p })
    }
    fn gpu_capable(&self) -> BoxFuture<Option<bool>> {
        let c = Some(self.case.get("gpuCapable").and_then(Value::as_bool).unwrap_or(true));
        Box::pin(async move { c })
    }
    fn find_model(&self, id: String) -> BoxFuture<Option<Value>> {
        let m = self.models.iter().find(|m| m["id"] == id.as_str()).cloned();
        Box::pin(async move { m })
    }
    fn list_models(&self) -> BoxFuture<Vec<Value>> {
        let m = self.models.clone();
        Box::pin(async move { m })
    }
    fn gpu(&self) -> BoxFuture<Option<Value>> {
        let g = self.case.get("gpu").filter(|g| !g.is_null()).map(|g| {
            let free = if *self.landed.lock().unwrap() { &g["after"] } else { &g["before"] };
            json!({ "source": "nvidia-smi", "devices": [{ "name": "GPU", "memoryTotalMB": 24000, "memoryUsedMB": 0, "memoryFreeMB": 0 }], "totalMB": 24000, "usedMB": 0, "freeMB": free })
        });
        Box::pin(async move { g })
    }
    fn ram_headroom(&self) -> BoxFuture<Option<f64>> {
        let bytes = self.case["ramHeadroomBytes"].as_f64();
        Box::pin(async move { bytes })
    }
    fn flags(&self, _: String) -> BoxFuture<Arc<HashSet<String>>> {
        let f = self.flags.clone();
        Box::pin(async move { f })
    }
    fn work_dir(&self) -> Option<String> {
        Some(join(&[&self.root, "engine", "templates"]))
    }
    fn airllm_paths(&self) -> Option<(String, String)> {
        let dir = join(&[&self.root, "engine", "airllm"]);
        (self.case["bins"]["airllm"] == true).then(|| (join(&[&dir, "server.py"]), join(&[&dir, "layers"])))
    }
    fn basalt_paths(&self) -> Option<(String, String, String)> {
        let dir = join(&[&self.root, "engine", "basalt"]);
        (self.case["bins"]["basalt"] == true)
            .then(|| (join(&[&dir, "bin", "basalt.exe"]), dir.clone(), join(&[&dir, "cudart"])))
    }
    fn preferred_gguf_runtime(&self) -> BoxFuture<Option<String>> {
        let flyx = self.case["preferFlyx"] == true && self.case["bins"]["flyx"] == true;
        let bloomery = self.case["preferBloomery"] == true && self.case["bins"]["bloomery"] == true;
        let preferred = if flyx { Some("flyx".to_string()) } else { bloomery.then(|| "bloomery".to_string()) };
        Box::pin(async move { preferred })
    }
    fn bloomery_cache_dir(&self) -> Option<String> {
        Some(join(&[&self.root, "engine", "bloomery", "cache"]))
    }
    fn disk_free(&self, _: &str) -> Option<f64> {
        self.case.get("diskFree").and_then(Value::as_f64)
    }
    fn companions_dir(&self, id: &str) -> Option<String> {
        let key: String = id.chars().map(|c| if c.is_ascii_alphanumeric() || c == '_' { c } else { '_' }).collect();
        Some(join(&[&self.root, "models", ".companions", &key]))
    }
    fn image_companions_dir(&self) -> Option<String> {
        Some(join(&[&self.root, "models", ".companions", "image"]))
    }
    fn vc_runtime(&self, _: &str) -> Vec<String> {
        Vec::new()
    }
    fn now(&self) -> f64 {
        Fake::now(self)
    }
    fn clock(&self) -> String {
        "00:00:00".into()
    }
    fn on_serving(&self, _: String) -> BoxFuture<()> {
        Box::pin(async {})
    }
    /// `gpuProcess: [dedicated, shared]` in the case, in bytes.
    fn gpu_process_memory(&self, _: u32) -> BoxFuture<Option<(f64, f64)>> {
        let m = self.case.get("gpuProcess").and_then(|g| Some((g[0].as_f64()?, g[1].as_f64()?)));
        Box::pin(async move { m })
    }
}

fn unclock(v: Value) -> Value {
    match v {
        Value::Object(mut m) if m.get("log").is_some_and(Value::is_array) => {
            let log: Vec<Value> = m["log"]
                .as_array()
                .unwrap()
                .iter()
                .map(|l| {
                    let s = l.as_str().unwrap();
                    json!(s.get(9..).filter(|_| s.as_bytes().get(8) == Some(&b' ')).unwrap_or(s))
                })
                .collect();
            m.insert("log".into(), json!(log));
            Value::Object(m)
        }
        other => other,
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn runs_the_model_server_as_the_host_does() {
    let g = golden();
    let now = g["now"].as_f64().unwrap();
    for case in g["scenarios"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let slug: String = name.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
        let root = scratch(&slug);
        write_files(&root, &g["files"]);
        let mut settings = json!({ "port": 11500, "bind": "local", "autoStart": false, "jitLoad": true, "idleTtlSeconds": 900, "maxLoaded": 2 });
        for (k, v) in case.get("settings").and_then(Value::as_object).cloned().unwrap_or_default() {
            settings[k] = v;
        }
        let mut children = Vec::new();
        let mut n = 0u64;
        for a in case.get("attached").and_then(Value::as_array).cloned().unwrap_or_default() {
            n += 1;
            children.push(json!({ "modelId": a["modelId"], "kind": a["kind"], "port": 40000 + n, "pid": 1000 + n, "startedAt": now - 60_000.0, "lastUsedAt": a["lastUsedAt"], "activeRequests": a["activeRequests"] }));
        }
        let fake = Arc::new(Fake {
            case: case.clone(),
            root: root.clone(),
            clock: Mutex::new(now),
            landed: Mutex::new(false),
            settings: Mutex::new(settings),
            models: denorm(&root, &case["models"]).as_array().unwrap().clone(),
            flags: Arc::new(
                g["flagSets"][case.get("flags").and_then(Value::as_str).unwrap_or("none")]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|f| f.as_str().unwrap().to_string())
                    .collect(),
            ),
            serving: Mutex::new(case.get("attached").is_some()),
            children: Mutex::new(children),
            calls: Mutex::default(),
            spawns: Mutex::new(case.get("spawn").and_then(Value::as_object).cloned().unwrap_or_default()),
            n: Mutex::new(n),
        });
        let server = ModelServer::new(fake.clone(), fake.clone(), false);
        let mut outs = Vec::new();
        for op in case["ops"].as_array().unwrap() {
            let id = op.get("id").and_then(Value::as_str).unwrap_or_default();
            let out = match op["op"].as_str().unwrap() {
                "status" => unclock(server.status()),
                "resident" => json!(server.resident()),
                "start" => server.start().await,
                "stop" => server.stop().await,
                "reconfigure" => server.reconfigure().await,
                "reattach" => {
                    server.reattach().await;
                    Value::Null
                }
                "load" => server.load(id, op["params"].clone()).await,
                "unload" => server.unload(id).await,
                "ttl" => server.set_resident_ttl(id, op.get("ttl")),
                "routerLoad" => server.router_load(id, op["image"].as_bool().unwrap()).await,
                "routerModels" => server.router_models().await,
                "routerModel" => server.router_model(id).await,
                "sync" => {
                    server.sync().await;
                    Value::Null
                }
                "sweep" => {
                    server.sweep_idle().await;
                    Value::Null
                }
                "advance" => {
                    *fake.clock.lock().unwrap() += op["ms"].as_f64().unwrap();
                    Value::Null
                }
                "setSettings" => {
                    let mut s = fake.settings.lock().unwrap();
                    for (k, v) in op["settings"].as_object().unwrap() {
                        s[k] = v.clone();
                    }
                    Value::Null
                }
                "touch" => {
                    let clock = fake.now();
                    if let Some(c) = fake.children.lock().unwrap().iter_mut().find(|c| c["modelId"] == id) {
                        c["lastUsedAt"] = json!(clock);
                        c["activeRequests"] = op["activeRequests"].clone();
                    }
                    Value::Null
                }
                "crash" => {
                    fake.children.lock().unwrap().retain(|c| c["modelId"] != id);
                    Value::Null
                }
                "settle" => {
                    tokio::time::sleep(Duration::from_millis(30)).await;
                    for _ in 0..500 {
                        if server.status()["loading"].as_array().is_none_or(Vec::is_empty) {
                            break;
                        }
                        tokio::time::sleep(Duration::from_millis(10)).await;
                    }
                    tokio::time::sleep(Duration::from_millis(30)).await;
                    Value::Null
                }
                other => panic!("op {other}"),
            };
            outs.push(nekko_js::stringify(&norm(&root, &out)));
        }
        let want: Vec<String> =
            case["result"]["outs"].as_array().unwrap().iter().map(|o| o.as_str().unwrap().to_string()).collect();
        for (i, (got, want)) in outs.iter().zip(&want).enumerate() {
            assert_eq!(got, want, "{name}: op {i} {}", case["ops"][i]);
        }
        assert_eq!(outs.len(), want.len());
        // The TS run stops the server before it reads the calls.
        server.stop().await;
        let calls = fake.calls.lock().unwrap().clone();
        let want_calls = case["result"]["calls"].as_array().unwrap();
        for (i, (got, want)) in calls.iter().zip(want_calls).enumerate() {
            assert_eq!(got, want, "{name}: call {i}");
        }
        assert_eq!(calls.len(), want_calls.len(), "calls of {name}: {calls:?}");
        let dir = join(&[&root, "engine", "templates"]);
        let mut templates = Map::new();
        if let Ok(rd) = std::fs::read_dir(&dir) {
            let mut names: Vec<String> =
                rd.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().into_owned()).collect();
            names.sort();
            for n in names {
                templates.insert(n.clone(), json!(std::fs::read_to_string(Path::new(&dir).join(&n)).unwrap()));
            }
        }
        assert_eq!(Value::Object(templates), case["result"]["templates"], "templates of {name}");
        std::fs::remove_dir_all(&root).ok();
    }
}

/* ------------------------------------------- residency: pins and free memory */

/// A scripted engine for the residency rules: llama.cpp installed, these
/// models, and a GPU probe that always reads `free_mb` free.
fn residency_rig(name: &str, models: Value, settings: Value, free_mb: Option<f64>) -> (Arc<Fake>, Arc<ModelServer>) {
    let g = golden();
    let root = scratch(name);
    write_files(&root, &g["files"]);
    let mut s = json!({ "port": 11500, "bind": "local", "autoStart": false, "jitLoad": true, "idleTtlSeconds": 900, "maxLoaded": 2 });
    for (k, v) in settings.as_object().unwrap() {
        s[k] = v.clone();
    }
    let gpu = free_mb.map_or(Value::Null, |f| json!({ "before": f, "after": f }));
    let fake = Arc::new(Fake {
        case: json!({ "bins": { "llama": true, "diffusion": true }, "gpu": gpu }),
        root: root.clone(),
        clock: Mutex::new(1_700_000_000_000.0),
        landed: Mutex::new(false),
        settings: Mutex::new(s),
        models: denorm(&root, &models).as_array().unwrap().clone(),
        flags: Arc::new(HashSet::new()),
        serving: Mutex::new(true),
        children: Mutex::default(),
        calls: Mutex::default(),
        spawns: Mutex::default(),
        n: Mutex::new(0),
    });
    let server = ModelServer::new(fake.clone(), fake.clone(), false);
    (fake, server)
}

/// A chat model the planner can size: `gb` of weights, 36 layers, 8 KV heads
/// of 128, at 8k context (about 1.2 GB of f16 KV cache).
fn sized(id: &str, gb: f64) -> Value {
    json!({ "id": id, "name": id, "path": "<root>/models/chat/qwen/qwen.gguf", "sizeBytes": gb * 1e9, "layers": 36,
        "kvHeads": 8, "headDim": 128, "maxContext": 32768, "addedAt": 1_600_000_000_123u64, "architecture": "qwen3",
        "preset": { "contextTokens": 8192 } })
}

fn kills(fake: &Fake) -> Vec<String> {
    fake.calls.lock().unwrap().iter().filter_map(|c| c["kill"].as_str().map(str::to_string)).collect()
}

fn advance(fake: &Fake, ms: f64) {
    *fake.clock.lock().unwrap() += ms;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_model_kept_resident_is_never_unloaded_to_make_room() {
    let models = json!([sized("kept", 2.0), sized("b", 2.0), sized("c", 2.0)]);
    let (fake, server) = residency_rig("pinned", models, json!({ "maxLoaded": 2 }), None);
    assert_eq!(server.load("kept", json!({})).await["ok"], true);
    assert_eq!(server.set_resident_ttl("kept", Some(&json!(0)))["ok"], true);
    advance(&fake, 1000.0);
    assert_eq!(server.load("b", json!({})).await["ok"], true);
    advance(&fake, 1000.0);
    // "kept" is the least recently used, but it is pinned: "b" goes instead.
    assert_eq!(server.load("c", json!({})).await["ok"], true);
    assert_eq!(kills(&fake), vec!["b".to_string()]);
    let resident: Vec<String> = server.resident().iter().map(|r| r["id"].as_str().unwrap().to_string()).collect();
    assert!(resident.contains(&"kept".to_string()) && resident.contains(&"c".to_string()), "{resident:?}");

    // With every other slot pinned too, the load is refused and says why.
    assert_eq!(server.set_resident_ttl("c", Some(&json!(0)))["ok"], true);
    let refused = server.load("b", json!({})).await;
    assert_eq!(refused["ok"], false);
    assert!(refused["message"].as_str().unwrap().contains("kept resident"), "{refused}");
}

#[tokio::test(flavor = "multi_thread")]
async fn load_times_are_kept_per_model_across_unloads() {
    let models = json!([sized("a", 2.0), sized("b", 2.0)]);
    let (fake, server) = residency_rig("load-times", models, json!({}), None);
    assert!(server.load_times().is_empty());
    assert_eq!(server.load("a", json!({})).await["ok"], true);
    assert_eq!(server.unload("a").await["ok"], true);
    advance(&fake, 5000.0);
    assert_eq!(server.load("a", json!({})).await["ok"], true);
    assert_eq!(server.load("b", json!({})).await["ok"], true);

    let times = server.load_times();
    let a = times["a"].as_array().unwrap();
    assert_eq!(a.len(), 2, "the unload keeps the first: {a:?}");
    assert_eq!(a[1]["at"].as_f64().unwrap() - a[0]["at"].as_f64().unwrap(), 5000.0);
    assert_eq!(a[0]["sizeBytes"].as_f64(), Some(2e9));
    assert!(
        a.iter().all(|t| t["spawnMs"].as_f64().unwrap() >= 0.0
            && t["totalMs"].as_f64().unwrap() >= t["spawnMs"].as_f64().unwrap())
    );
    assert_eq!(times["b"].as_array().unwrap().len(), 1);

    // Only the last few are kept.
    for _ in 0..10 {
        server.unload("a").await;
        server.load("a", json!({})).await;
    }
    assert_eq!(server.load_times()["a"].as_array().unwrap().len(), 8);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_model_that_needs_the_memory_unloads_idle_ones_first() {
    // 10,000 MB free on the GPU; each small model needs about 3.3 GB, the big one about 21 GB.
    let models = json!([sized("small1", 2.0), sized("small2", 2.0), sized("big", 20.0)]);
    let (fake, server) = residency_rig("memory", models, json!({ "maxLoaded": 4 }), Some(10_000.0));
    assert_eq!(server.load("small1", json!({})).await["ok"], true);
    advance(&fake, 1000.0);
    assert_eq!(server.load("small2", json!({})).await["ok"], true);
    assert!(kills(&fake).is_empty(), "under the limit and both fit: nothing goes");
    advance(&fake, 1000.0);
    // The big one does not fit: the idle ones go, oldest first, and it loads
    // anyway once nothing is left to unload, saying so.
    assert_eq!(server.load("big", json!({})).await["ok"], true);
    assert_eq!(kills(&fake), vec!["small1".to_string(), "small2".to_string()]);
    let log = server.status()["log"].to_string();
    assert!(log.contains("Unloading small1 to free memory for big."), "{log}");
    assert!(log.contains("big may not fit in free memory"), "{log}");
}

/// A Z-Image Turbo file of `gb`: its companion set adds the FLUX.1 VAE and a
/// Qwen3 4B encoder (about 2.8 GB) and sd.cpp's 2 GiB working allowance.
fn picture(id: &str, gb: f64) -> Value {
    json!({ "id": id, "name": "Z-Image Turbo", "path": "<root>/models/image/z_image_turbo-Q4_K.gguf", "sizeBytes": gb * 1e9,
        "addedAt": 1_600_000_000_123u64, "modality": "image" })
}

/// Z-Image's companion files, downloaded, so its load can start.
fn with_picture_companions(fake: &Fake) {
    let dir = join(&[&fake.root, "models", ".companions", "image"]);
    std::fs::create_dir_all(&dir).unwrap();
    for f in ["vae-z-image.safetensors", "llm-qwen3-4b-instruct-2507-q4_k_m.gguf"] {
        std::fs::write(join(&[&dir, f]), b"x").unwrap();
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_picture_model_counts_its_companions_and_makes_room_like_a_chat_model() {
    // 6,000 MB free with the chat model loaded: the 3 GB picture file and the
    // working allowance alone (5.1 GB) would fit, but with its companions
    // (about 8 GB in all) it does not.
    let models = json!([sized("chat", 2.0), picture("zimage", 3.0)]);
    let (fake, server) = residency_rig("picture-memory", models, json!({ "maxLoaded": 4 }), Some(6_000.0));
    with_picture_companions(&fake);
    assert_eq!(server.load("chat", json!({})).await["ok"], true);
    advance(&fake, 1000.0);
    assert_eq!(server.load("zimage", json!({})).await["ok"], true);
    assert_eq!(kills(&fake), vec!["chat".to_string()], "the idle chat model makes room");
    let log = server.status()["log"].to_string();
    assert!(log.contains("Unloading chat to free memory for zimage."), "{log}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_picture_model_that_fits_leaves_the_chat_model_loaded() {
    let models = json!([sized("chat", 2.0), picture("zimage", 3.0)]);
    let (fake, server) = residency_rig("picture-fits", models, json!({ "maxLoaded": 4 }), Some(40_000.0));
    with_picture_companions(&fake);
    assert_eq!(server.load("chat", json!({})).await["ok"], true);
    let r = server.load("zimage", json!({})).await;
    assert_eq!(r["ok"], true, "{r}");
    assert!(kills(&fake).is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn without_a_gpu_reading_only_the_resident_limit_counts() {
    let models = json!([sized("small1", 2.0), sized("big", 20.0)]);
    let (fake, server) = residency_rig("no-gpu", models, json!({ "maxLoaded": 4 }), None);
    assert_eq!(server.load("small1", json!({})).await["ok"], true);
    assert_eq!(server.load("big", json!({})).await["ok"], true);
    assert!(kills(&fake).is_empty());
}

#[tokio::test]
async fn a_loaded_model_picks_up_its_fetched_projector_after_the_reply_in_progress() {
    let (fake, server) = engine_rig(
        "projector-reload",
        json!({ "source": "managed" }),
        json!([{ "id": "qwen", "name": "Qwen3.8-27B", "path": "<root>/own/qwen.gguf", "architecture": "qwen35", "modality": "vision" }]),
    );
    server.reattach().await;
    let own = Path::new(&fake.root).join("own");
    std::fs::create_dir_all(&own).unwrap();
    let params = json!({ "contextTokens": 8192 });
    assert_eq!(server.load("qwen", params.clone()).await["ok"], true);
    assert!(!spawn_args(&fake)[0].contains(&"--mmproj".to_string()));
    std::fs::write(own.join("mmproj-qwen.gguf"), "x").unwrap();

    fake.children.lock().unwrap()[0]["activeRequests"] = json!(1);
    let reload = tokio::spawn({
        let server = server.clone();
        async move { server.reload_when_idle("qwen").await }
    });
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    assert!(kills(&fake).is_empty(), "the reply in progress is not cut off");
    fake.children.lock().unwrap()[0]["activeRequests"] = json!(0);
    reload.await.unwrap();

    let args = spawn_args(&fake);
    assert_eq!(args.len(), 2);
    assert!(args[1].contains(&"--mmproj".to_string()), "{args:?}");
    assert_eq!(server.resident()[0]["params"], params, "it keeps its settings");
    // Not loaded: nothing to reload.
    server.unload("qwen").await;
    server.reload_when_idle("qwen").await;
    assert_eq!(spawned(&fake), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn unloading_all_shuts_down_every_model_even_one_kept_resident() {
    let models = json!([sized("kept", 2.0), sized("b", 3.0)]);
    let (fake, server) = residency_rig("release", models, json!({ "maxLoaded": 4 }), None);
    assert_eq!(server.load("kept", json!({})).await["ok"], true);
    assert_eq!(server.set_resident_ttl("kept", Some(&json!(0)))["ok"], true);
    assert_eq!(server.load("b", json!({})).await["ok"], true);
    let r = server.unload_all().await;
    assert_eq!(r["unloaded"], json!(["kept", "b"]), "{r}");
    assert_eq!(r["freedBytes"], json!(5e9));
    assert_eq!(r["stopped"], json!(0));
    assert_eq!(kills(&fake), vec!["kept".to_string(), "b".to_string()]);
    assert!(server.loaded_ids().is_empty());
}

/* ----------------------------------------- the load gate: what the engine in use can run */

/// A scripted engine of this kind (`{ source, version }`, as `detect` reports it) and these models.
fn engine_rig(name: &str, engine: Value, models: Value) -> (Arc<Fake>, Arc<ModelServer>) {
    engine_rig_with_flags(name, engine, models, &[])
}

fn engine_rig_with_flags(name: &str, engine: Value, models: Value, flags: &[&str]) -> (Arc<Fake>, Arc<ModelServer>) {
    let g = golden();
    let root = scratch(name);
    write_files(&root, &g["files"]);
    let fake = Arc::new(Fake {
        case: json!({ "bins": { "llama": true }, "engine": engine }),
        root: root.clone(),
        clock: Mutex::new(1_700_000_000_000.0),
        landed: Mutex::new(false),
        settings: Mutex::new(
            json!({ "port": 11500, "bind": "local", "autoStart": false, "jitLoad": true, "idleTtlSeconds": 900, "maxLoaded": 2 }),
        ),
        models: denorm(&root, &models).as_array().unwrap().clone(),
        flags: Arc::new(flags.iter().map(|f| (*f).to_string()).collect()),
        serving: Mutex::new(true),
        children: Mutex::default(),
        calls: Mutex::default(),
        spawns: Mutex::default(),
        n: Mutex::new(0),
    });
    let server = ModelServer::new(fake.clone(), fake.clone(), false);
    (fake, server)
}

fn spawned(fake: &Fake) -> usize {
    fake.calls.lock().unwrap().iter().filter(|c| c.get("spawn").is_some()).count()
}

fn low_memory_rig(name: &str) -> (Arc<Fake>, Arc<ModelServer>) {
    let (mut fake, server) =
        engine_rig(name, json!({ "source": "managed" }), json!([{ "id": "m", "path": "<root>/m.gguf" }]));
    drop(server);
    Arc::get_mut(&mut fake).unwrap().case["ramHeadroomBytes"] = json!((1 << 30) - 1);
    let server = ModelServer::new(fake.clone(), fake.clone(), false);
    (fake, server)
}

#[tokio::test]
async fn hard_memory_floor_exposes_the_failed_model_in_status() {
    let (fake, server) = low_memory_rig("hard-memory-floor");
    let result = server.load("m", json!({ "contextTokens": 4096 })).await;
    assert_eq!(result["ok"], false, "{result}");
    assert!(result["message"].as_str().unwrap().contains("less than 1 GiB"), "{result}");
    assert_eq!(spawned(&fake), 0);
    assert_eq!(server.status()["pressureModel"], "m");
}

#[tokio::test]
async fn pressure_action_holds_off_load_invalidation_and_refuses_a_stale_failure() {
    let (_, server) = low_memory_rig("pressure-action");
    server.load("m", json!({})).await;
    let (_, failure, _) = server.recent_pressure().unwrap();
    let turn = server.lock_pressure("m", failure).await.unwrap();
    let mut newer = std::pin::pin!(server.load("missing", json!({})));
    tokio::select! {
        biased;
        _ = &mut newer => panic!("a newer load ran while a recovery action held the lock"),
        _ = std::future::ready(()) => {}
    }
    assert_eq!(server.status()["pressureModel"], "m");
    drop(turn);
    newer.await;
    assert!(server.status().get("pressureModel").is_none());
    assert!(server.lock_pressure("m", failure).await.is_err());
    assert!(server.retry_pressure("m", failure, json!({ "contextTokens": 2048 })).await.is_err());
}

#[tokio::test]
async fn only_one_retry_can_use_a_pressure_failure() {
    let (_, server) = low_memory_rig("pressure-retry");
    assert_eq!(server.start().await["ok"], true);
    server.load("m", json!({ "contextTokens": 4096 })).await;
    let (_, failure, _) = server.recent_pressure().unwrap();
    let (first, second) = tokio::join!(
        server.retry_pressure("m", failure, json!({ "contextTokens": 2048 })),
        server.retry_pressure("m", failure, json!({ "contextTokens": 1024 })),
    );
    let result = first.unwrap();
    assert_eq!(result["ok"], false, "{result}");
    assert!(second.is_err());
    let (_, renewed, params) = server.recent_pressure().unwrap();
    assert_ne!(renewed, failure);
    assert_eq!(params["contextTokens"], 2048);
}

#[tokio::test(flavor = "multi_thread")]
async fn gguf_dflash_head_uses_the_verified_llama_args_only_when_selected() {
    let models = json!([
        { "id": "target", "path": "<root>/target.gguf", "architecture": "qwen35" },
        { "id": "head", "path": "<root>/renamed.gguf", "architecture": "dflash" },
        { "id": "small", "path": "<root>/small.gguf", "architecture": "qwen35" },
    ]);
    let flags = ["--spec-default", "--spec-draft-model", "--spec-draft-ngl", "--spec-type", "--spec-draft-n-max"];
    let (fake, server) =
        engine_rig_with_flags("gguf-dflash", json!({ "source": "managed", "version": "b12503" }), models, &flags);
    let standalone = server.load("head", json!({})).await;
    assert_eq!(standalone["ok"], false, "{standalone}");
    assert!(standalone["message"].as_str().unwrap().contains("not on its own"), "{standalone}");
    assert_eq!(spawned(&fake), 0);

    for (params, expected) in [
        (json!({}), vec!["--spec-default"]),
        (
            json!({ "draftModelId": "head" }),
            vec![
                "--spec-default",
                "--spec-draft-model",
                "<root>/renamed.gguf",
                "--spec-draft-ngl",
                "all",
                "--spec-type",
                "draft-dflash",
                "--spec-draft-n-max",
                "7",
            ],
        ),
        (
            json!({ "draftModelId": "small" }),
            vec![
                "--spec-default",
                "--spec-draft-model",
                "<root>/small.gguf",
                "--spec-draft-ngl",
                "all",
                "--spec-type",
                "draft-simple",
            ],
        ),
        (json!({ "draftModelId": "head", "speculative": false }), vec![]),
    ] {
        let loaded = server.load("target", params.clone()).await;
        assert_eq!(loaded["ok"], true, "{loaded}");
        let calls = fake.calls.lock().unwrap();
        let spawn = calls.iter().rev().find_map(|c| c.get("spawn")).unwrap();
        let args: Vec<_> = spawn["args"].as_array().unwrap().iter().map(|arg| arg.as_str().unwrap()).collect();
        let first = args.iter().position(|a| a.starts_with("--spec-")).unwrap_or(args.len());
        assert_eq!(&args[first..], expected, "{params}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn stock_qwen_drafts_with_its_dflash2_head_by_default_on_cuda_only() {
    let models = json!([
        { "id": "target", "name": "Qwen3.8-27B", "path": "<root>/target.gguf", "architecture": "qwen35", "layers": 64 },
        { "id": "tune", "name": "Qwen3.8-27B-abliterated", "path": "<root>/tune.gguf", "architecture": "qwen35", "layers": 64 },
        { "id": "head", "name": "Qwen3.8-27B-DFlash2", "path": "<root>/head.gguf", "architecture": "dflash" },
    ]);
    let flags = ["--spec-default", "--spec-draft-model", "--spec-draft-ngl", "--spec-type", "--spec-draft-n-max"];
    let dflash = vec![
        "--spec-default",
        "--spec-draft-model",
        "<root>/head.gguf",
        "--spec-draft-ngl",
        "all",
        "--spec-type",
        "draft-dflash",
        "--spec-draft-n-max",
        "7",
    ];
    let spec_args = |fake: &Fake| {
        let calls = fake.calls.lock().unwrap();
        let spawn = calls.iter().rev().find_map(|c| c.get("spawn")).unwrap();
        let args: Vec<String> =
            spawn["args"].as_array().unwrap().iter().map(|arg| arg.as_str().unwrap().to_string()).collect();
        let first = args.iter().position(|a| a.starts_with("--spec-")).unwrap_or(args.len());
        args[first..].to_vec()
    };
    let cuda = json!({ "source": "managed", "version": "b12658", "backend": "cuda" });
    let (fake, server) = engine_rig_with_flags("dflash2-default", cuda, models.clone(), &flags);
    for (id, params, expected) in [
        ("target", json!({}), dflash.clone()),
        // An explicit None, speculation off, or part of the model on the CPU: no head.
        ("target", json!({ "draftModelId": "" }), vec!["--spec-default"]),
        ("target", json!({ "speculative": false }), vec![]),
        ("target", json!({ "gpuLayers": 40 }), vec!["--spec-default"]),
        // A fine-tune of the same architecture is not the head's target.
        ("tune", json!({}), vec!["--spec-default"]),
    ] {
        let loaded = server.load(id, params.clone()).await;
        assert_eq!(loaded["ok"], true, "{loaded}");
        assert_eq!(spec_args(&fake), expected, "{id} {params}");
    }
    let metal = json!({ "source": "managed", "version": "b12658", "backend": "metal" });
    let (fake, server) = engine_rig_with_flags("dflash2-default-metal", metal, models, &flags);
    assert_eq!(server.load("target", json!({})).await["ok"], true);
    assert_eq!(spec_args(&fake), vec!["--spec-default"], "not on Metal");
}

/// PrismML's 1-bit build (tensor type 143, hadamard header) and a build of known types with the hadamard header.
fn prism_models() -> Value {
    let mut ptq1 = sized("ptq1", 6.0);
    ptq1["unknownWeightType"] = json!(143);
    ptq1["minEngineBuild"] = json!(11556);
    let mut q2 = sized("q2", 7.0);
    q2["minEngineBuild"] = json!(11556);
    json!([ptq1, q2, sized("plain", 2.0)])
}

#[tokio::test(flavor = "multi_thread")]
async fn the_gate_refuses_what_a_managed_engine_cannot_run_before_anything_spawns() {
    let managed = json!({ "source": "managed", "version": "b11224" });
    let (fake, server) = engine_rig("gate-managed", managed, prism_models());
    // An unknown weight format, even though the old engine is also too old.
    let r = server.load("ptq1", json!({})).await;
    assert_eq!(r["ok"], false, "{r}");
    assert!(r["message"].as_str().unwrap().contains("tensor type 143"), "{r}");
    // Too old for the hadamard header: update, not "wrong format".
    let r = server.load("q2", json!({})).await;
    assert_eq!(r["ok"], false, "{r}");
    let why = r["message"].as_str().unwrap();
    assert!(why.contains("b11556") && why.contains("b11224") && why.contains("Update the engine"), "{why}");
    assert_eq!(spawned(&fake), 0, "llama-server never started");
    // The refusal is kept as the model's last error, as the Models page and phones read it.
    let errors = server.load_errors();
    assert!(errors["q2"].as_str().unwrap().contains("too old"), "{errors:?}");
    // An ordinary model still loads.
    assert_eq!(server.load("plain", json!({})).await["ok"], true);
    assert_eq!(spawned(&fake), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_managed_engine_that_is_current_still_refuses_the_unknown_format_but_runs_the_rest() {
    let managed = json!({ "source": "managed", "version": "b12436" });
    let (fake, server) = engine_rig("gate-current", managed, prism_models());
    assert_eq!(server.load("ptq1", json!({})).await["ok"], false);
    assert_eq!(server.load("q2", json!({})).await["ok"], true);
    assert_eq!(spawned(&fake), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_external_engine_of_unknown_version_is_warned_about_and_let_try() {
    let external = json!({ "source": "external" });
    let (fake, server) = engine_rig("gate-external", external, prism_models());
    for id in ["ptq1", "q2"] {
        let r = server.load(id, json!({})).await;
        assert_eq!(r["ok"], true, "{id}: {r}");
    }
    assert_eq!(spawned(&fake), 2);
    let log = server.status()["log"].to_string();
    assert!(log.contains("tensor type 143") && log.contains("could not be read"), "the warnings are in the log: {log}");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_external_engine_is_never_refused_whatever_version_it_reports() {
    // A PrismML build reads these files whatever its own number says, so an old-looking one only gets a warning.
    let external = json!({ "source": "external", "version": "b11224" });
    let (fake, server) = engine_rig("gate-external-old", external, prism_models());
    for id in ["ptq1", "q2"] {
        assert_eq!(server.load(id, json!({})).await["ok"], true, "{id}");
    }
    assert_eq!(spawned(&fake), 2);
    let log = server.status()["log"].to_string();
    assert!(log.contains("reports b11224") && log.contains("update it"), "the warning is in the log: {log}");
    let current = json!({ "source": "external", "version": "b12436" });
    let (fake, server) = engine_rig("gate-external-new", current, prism_models());
    // Fork or not, a current external engine is the user's to try; llama.cpp's own error would surface.
    for id in ["ptq1", "q2"] {
        assert_eq!(server.load(id, json!({})).await["ok"], true, "{id}");
    }
    assert_eq!(spawned(&fake), 2);
}

fn queue_failure(fake: &Fake, id: &str, line: &str) {
    fake.spawns.lock().unwrap().insert(id.into(), json!([{ "message": "exited with code 1", "log": [line] }]));
}

fn spawn_args(fake: &Fake) -> Vec<Vec<String>> {
    fake.calls
        .lock()
        .unwrap()
        .iter()
        .filter_map(|c| c["spawn"]["args"].as_array())
        .map(|a| a.iter().map(|x| x.as_str().unwrap_or_default().to_string()).collect())
        .collect()
}

/* --------------------------------------- #4759: whole-GPU loads that do not fit */

/// llama.cpp with `--fit`, a GPU reading `before` MiB free when the load starts
/// and `after` once it runs, and the engine process's `(dedicated, shared)`.
fn fit_rig(
    name: &str,
    models: Value,
    before: f64,
    after: f64,
    process: Option<[f64; 2]>,
) -> (Arc<Fake>, Arc<ModelServer>) {
    let g = golden();
    let root = scratch(name);
    write_files(&root, &g["files"]);
    let fake = Arc::new(Fake {
        case: json!({ "bins": { "llama": true }, "gpu": { "before": before, "after": after }, "gpuProcess": process }),
        root: root.clone(),
        clock: Mutex::new(1_700_000_000_000.0),
        landed: Mutex::new(false),
        settings: Mutex::new(
            json!({ "port": 11500, "bind": "local", "autoStart": false, "jitLoad": true, "idleTtlSeconds": 900, "maxLoaded": 2 }),
        ),
        models: denorm(&root, &models).as_array().unwrap().clone(),
        flags: Arc::new(["--fit".to_string()].into_iter().collect()),
        serving: Mutex::new(true),
        children: Mutex::default(),
        calls: Mutex::default(),
        spawns: Mutex::default(),
        n: Mutex::new(0),
    });
    let server = ModelServer::new(fake.clone(), fake.clone(), false);
    (fake, server)
}

/// Qwen4-35B-A3B UD-IQ2_XXS as the library lists it.
fn qwen4() -> Value {
    json!([{ "id": "q4", "name": "Qwen4-35B-A3B", "path": "<root>/models/chat/qwen/qwen.gguf", "sizeBytes": 11_876_524_128u64,
        "layers": 41, "kvHeads": 2, "headDim": 256, "maxContext": 1_048_576, "architecture": "qwen4exp",
        "kvLayout": { "fullPerToken": 11264, "indexerPerToken": 2816, "indexerPool": 4 }, "addedAt": 1_600_000_000_123u64 }])
}

/// The issue's saved preset: 542,720 tokens, f16, every layer on the GPU.
fn the_preset() -> Value {
    json!({ "contextTokens": 542_720, "kvCacheDtype": "f16", "parallelSlots": 1, "gpuLayers": 41, "mmap": false })
}

fn arg(args: &[String], flag: &str) -> Option<String> {
    args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1).cloned())
}

#[tokio::test(flavor = "multi_thread")]
async fn a_whole_gpu_load_that_does_not_fit_is_capped_to_the_context_that_does() {
    let (fake, server) = fit_rig("fit-cap", qwen4(), 20_000.0, 1_000.0, None);
    let r = server.load("q4", the_preset()).await;
    assert_eq!(r["ok"], true, "{r}");
    let args = spawn_args(&fake);
    assert_eq!(args.len(), 1);
    let ctx: f64 = arg(&args[0], "--ctx-size").unwrap().parse().unwrap();
    assert!((4096.0..542_720.0).contains(&ctx) && ctx % 256.0 == 0.0, "{ctx}");
    // Still our placement, at a context the planner says fits.
    assert_eq!(arg(&args[0], "--fit").as_deref(), Some("off"));
    assert_eq!(arg(&args[0], "--n-gpu-layers").as_deref(), Some("999"));
    // The person hears what changed, in the reply and on the running model.
    assert_eq!(r["contextTokens"].as_f64(), Some(ctx), "{r}");
    let message = r["message"].as_str().unwrap();
    assert!(message.contains("not the 542,720 its settings ask for"), "{message}");
    assert!(message.contains("q8_0 KV cache"), "an f16 cache gets the other fix: {message}");
    let resident = &server.resident()[0];
    assert_eq!(resident["contextLength"].as_f64(), Some(ctx), "{resident}");
    assert_eq!(resident["params"]["contextTokens"], 542_720, "the saved settings stay as they were");
    assert!(resident["warning"].as_str().unwrap().contains("542,720"), "{resident}");
    assert!(server.status()["log"].to_string().contains("loading at"), "{}", server.status()["log"]);

    // The same settings with room for them load as asked, with nothing to say.
    let (fake, server) = fit_rig("fit-room", qwen4(), 40_000.0, 10_000.0, None);
    let r = server.load("q4", the_preset()).await;
    assert_eq!(r["message"], "Loaded q4.", "{r}");
    assert_eq!(arg(&spawn_args(&fake)[0], "--ctx-size").as_deref(), Some("542720"));
    assert!(server.resident()[0].get("warning").is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_whole_gpu_load_that_fits_at_no_context_hands_placement_to_llama_cpp() {
    // 8,000 MiB free: the weights alone do not fit.
    let (fake, server) = fit_rig("fit-fallback", qwen4(), 8_000.0, 500.0, None);
    let r = server.load("q4", the_preset()).await;
    assert_eq!(r["ok"], true, "{r}");
    let args = &spawn_args(&fake)[0];
    assert!(!args.iter().any(|a| a == "--fit" || a == "--n-gpu-layers"), "llama.cpp's own fit places it: {args:?}");
    assert_eq!(arg(args, "--ctx-size").as_deref(), Some("542720"));
    assert!(r["message"].as_str().unwrap().contains("llama.cpp chose how many layers"), "{r}");
    let resident = &server.resident()[0];
    assert!(resident.get("loadedOn").is_none() && resident.get("gpuLayers").is_none(), "{resident}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_load_the_driver_spilled_into_system_memory_says_so_with_the_fix() {
    let models = json!([sized("m", 2.0)]);
    // 7.5 GB in shared memory with the card full: spilled.
    let (_, server) = fit_rig("spill", models.clone(), 20_000.0, 300.0, Some([8e9, 7.5e9]));
    let r = server.load("m", json!({ "gpuLayers": 36, "kvCacheDtype": "f16" })).await;
    assert_eq!(r["ok"], true, "{r}");
    assert_eq!(r["spilled"], true, "{r}");
    let message = r["message"].as_str().unwrap();
    assert!(message.contains("7.0 GB of it in shared system memory"), "{message}");
    assert!(message.contains("Lower its context or use a q8_0 KV cache"), "{message}");
    assert!(server.resident()[0]["warning"].as_str().unwrap().contains("shared system memory"));

    // Pinned host buffers alone (1.14 GiB on the healthy Qwen4 load), or shared
    // memory with the card's own to spare: not a spill.
    for (after, shared, name) in [(300.0, 1.2e9, "spill-pinned"), (6_000.0, 7.5e9, "spill-room")] {
        let (_, server) = fit_rig(name, models.clone(), 20_000.0, after, Some([8e9, shared]));
        let r = server.load("m", json!({ "gpuLayers": 36 })).await;
        assert_eq!(r["message"], "Loaded m.", "{name}: {r}");
    }
}

/// #3325: a load that names no KV type runs with q8_0; when that cache will
/// not start (here the f8 abort llama.cpp b12470 hits on Metal), the engine
/// tries once more with f16 and says so, rather than leaving the model
/// unloadable.
#[tokio::test(flavor = "multi_thread")]
async fn a_quantized_cache_that_will_not_start_falls_back_to_f16() {
    let (fake, server) = residency_rig("kv-fallback", json!([sized("m", 2.0)]), json!({}), None);
    queue_failure(
        &fake,
        "m",
        "ggml-backend.cpp:1358: pre-allocated tensor (cache_k_l0 (view)) in a buffer (MTL0) that cannot run the operation (SET_ROWS)",
    );
    let r = server.load("m", json!({})).await;
    assert_eq!(r["ok"], true, "{r}");
    assert_eq!(r["kvFallback"], "f16", "{r}");
    assert!(r["message"].as_str().unwrap().contains("full-precision (f16) KV cache"), "{r}");
    let args = spawn_args(&fake);
    assert_eq!(args.len(), 2, "{args:?}");
    assert!(args[0].windows(2).any(|w| w == ["--cache-type-k", "q8_0"]), "first try, the default: {:?}", args[0]);
    assert!(!args[1].iter().any(|a| a == "--cache-type-k"), "the retry runs f16: {:?}", args[1]);
}

/// Out of memory, or a load that already asked for f16: no second try, since
/// the f16 cache is the bigger one and would fail the same way.
#[tokio::test(flavor = "multi_thread")]
async fn a_failure_the_cache_does_not_cause_is_not_retried() {
    let (fake, server) = residency_rig("kv-no-fallback", json!([sized("m", 2.0)]), json!({}), None);
    queue_failure(&fake, "m", "llama_kv_cache: failed to allocate KV cache buffer of 2448 MiB");
    let r = server.load("m", json!({})).await;
    assert_eq!(r["ok"], false, "{r}");
    assert!(r["message"].as_str().unwrap().starts_with("Not enough memory"), "{r}");
    assert_eq!(spawn_args(&fake).len(), 1);
    queue_failure(&fake, "m", "something unexplained went wrong");
    let r = server.load("m", json!({ "kvCacheDtype": "f16" })).await;
    assert_eq!(r["ok"], false, "{r}");
    assert_eq!(spawn_args(&fake).len(), 2, "one more spawn, no retry");
}

fn mlx_dflash2_rig(name: &str, external: bool, target_dir: &str) -> (Arc<Fake>, Arc<ModelServer>) {
    let (mut fake, server) = engine_rig(
        name,
        json!({ "source": "external" }),
        json!([
            { "id": "target", "name": "Target", "path": format!("<root>/{target_dir}"), "format": "mlx", "mlxRunnable": true, "modality": "vision" },
            { "id": "head", "name": "Head", "path": "<root>/head", "format": "mlx", "mlxRunnable": true, "modality": "draft" },
            { "id": "ordinary", "name": "Ordinary", "path": "<root>/ordinary", "format": "mlx", "mlxRunnable": true },
        ]),
    );
    drop(server);
    Arc::get_mut(&mut fake).unwrap().case["bins"] = json!({ "mlx": true, "mlx-dflash2": external });
    write_files(
        &fake.root,
        &json!({
            format!("{target_dir}/config.json"): json!({
                "model_type": "qwen3_5", "vision_config": {}, "text_config": {
                    "hidden_size": 5120, "num_hidden_layers": 64, "vocab_size": 248320
                }
            }).to_string(),
            "head/config.json": json!({
                "model_type": "qwen3", "architectures": ["DFlash2DraftModel"],
                "hidden_size": 5120, "num_target_layers": 64, "vocab_size": 248320,
                "dflash_config": { "block_size": 8, "conv_group_size": 16, "conv_kernel_size": 2,
                    "mask_token_id": 248070, "selector_rank": 256, "selector_top_k": 16,
                    "target_layer_ids": [5, 19, 33, 47, 61] }
            }).to_string(),
        }),
    );
    let server = ModelServer::new(fake.clone(), fake.clone(), false);
    (fake, server)
}

#[tokio::test]
async fn mlx_dflash2_requires_explicit_selection_and_uses_the_vlm_contract() {
    let (fake, server) = mlx_dflash2_rig("dflash2-pair", true, "mlx-community_Qwen3.8-27B-4bit");
    for params in [
        json!({}),
        json!({"draftModelId":"head","speculative":false}),
        json!({"draftModelId":"ordinary"}),
        json!({"draftModelId":"head"}),
    ] {
        let result = server.load("target", params).await;
        assert_eq!(result["ok"], true, "{result}");
    }
    let calls = fake.calls.lock().unwrap();
    let specs: Vec<_> = calls.iter().filter_map(|c| c.get("spawn")).collect();
    assert_eq!(specs.len(), 4);
    for spec in &specs[..3] {
        assert_eq!(spec["bin"], "<root>/engine/mlx_lm.server");
        assert_eq!(spec["healthExpect"], "\"ok\"");
        assert_eq!(spec["upstreamModel"], "default_model");
    }
    assert_eq!(specs[0]["args"], specs[1]["args"]);
    assert_eq!(
        &specs[2]["args"].as_array().unwrap()[8..],
        &[json!("--draft-model"), json!("<root>/ordinary"), json!("--num-draft-tokens"), json!("3")]
    );
    assert_eq!(specs[3]["bin"], "<root>/engine/mlx_vlm.server");
    assert_eq!(
        specs[3]["args"],
        json!([
            "--model",
            "<root>/mlx-community_Qwen3.8-27B-4bit",
            "--host",
            "127.0.0.1",
            "--port",
            "{port}",
            "--draft-model",
            "<root>/head",
            "--draft-kind",
            "dflash",
            "--max-tokens",
            "131072"
        ])
    );
    assert_eq!(specs[3]["upstreamModel"], "<root>/mlx-community_Qwen3.8-27B-4bit");
    assert_eq!(specs[3]["healthPath"], "/health");
    assert_eq!(specs[3]["healthExpect"], "\"model_ready\":true");
    assert_eq!(specs[3]["healthReadyLog"], "Drafter ready; speculative decoding enabled.");
}

#[tokio::test]
async fn mlx_dflash2_fails_closed_without_a_runtime_or_matching_config() {
    for (name, runtime, target_dir, reason) in [
        ("dflash2-no-runtime", false, "Qwen3.8-27B-MLX-8bit", "mlx_vlm.server"),
        ("dflash2-wrong-target", true, "Qwen3.5-27B-4bit", "matching stock Qwen3.8-27B"),
        ("dflash2-wrong-shape", true, "Qwen3.8-27B-4bit", "matching stock Qwen3.8-27B"),
    ] {
        let (fake, server) = mlx_dflash2_rig(name, runtime, target_dir);
        if name == "dflash2-wrong-shape" {
            let path = join(&[&fake.root, "head", "config.json"]);
            let mut config: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
            config["num_target_layers"] = json!(32);
            std::fs::write(path, config.to_string()).unwrap();
        }
        let result = server.load("target", json!({ "draftModelId": "head" })).await;
        assert_eq!(result["ok"], false, "{result}");
        assert!(result["message"].as_str().unwrap().contains(reason), "{result}");
        let standalone = server.load("head", json!({})).await;
        assert_eq!(standalone["ok"], false, "{standalone}");
        assert!(standalone["message"].as_str().unwrap().contains("not on its own"), "{standalone}");
        assert_eq!(spawned(&fake), 0);
    }
}

/// Synthetic GGUF headers exercise real library discovery and load validation
/// without downloading model weights or running an inference process.
fn write_lora_fixture(dir: &Path, name: &str, fields: &[(&str, &str)]) {
    let mut data = b"GGUF".to_vec();
    data.extend(3u32.to_le_bytes());
    data.extend(0u64.to_le_bytes());
    data.extend((fields.len() as u64).to_le_bytes());
    for (key, value) in fields {
        data.extend((key.len() as u64).to_le_bytes());
        data.extend(key.as_bytes());
        data.extend(8u32.to_le_bytes());
        data.extend((value.len() as u64).to_le_bytes());
        data.extend(value.as_bytes());
    }
    std::fs::write(dir.join(name), data).unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn lora_selection_loads_the_base_and_never_silently_falls_back() {
    let dir = scratch("lora-files");
    let p = Path::new(&dir);
    let arch = ("general.architecture", "llama");
    let source = ("general.source.repo_url", "https://huggingface.co/Owner/Base");
    let dependency = ("general.base_model.0.repo_url", "https://huggingface.co/Owner/Base");
    let adapter = [("general.type", "adapter"), ("adapter.type", "lora"), arch, dependency];
    write_lora_fixture(p, "base.gguf", &[arch, source]);
    write_lora_fixture(p, "other.gguf", &[arch, (source.0, "https://huggingface.co/Owner/Base-Chat")]);
    write_lora_fixture(p, "unproven.gguf", &[arch, ("general.name", "Owner/Base")]);
    write_lora_fixture(p, "a space.gguf", &adapter);
    write_lora_fixture(p, "comma,part.gguf", &adapter);
    write_lora_fixture(p, "unknown.gguf", &adapter[..3]);
    let mut wrong_arch = adapter;
    wrong_arch[2].1 = "qwen3";
    write_lora_fixture(p, "wrong-arch.gguf", &wrong_arch);
    let mlx = p.join("mlx-adapter");
    std::fs::create_dir(&mlx).unwrap();
    std::fs::write(mlx.join("adapters.safetensors"), b"fixture").unwrap();
    std::fs::write(
        mlx.join("adapter_config.json"),
        r#"{"fine_tune_type":"lora","base_model_name_or_path":"Owner/Base"}"#,
    )
    .unwrap();
    let cfg = nekko_engine::library::LibraryConfig {
        models_dir: dir.clone(),
        folders: vec![],
        mlx_runnable: true,
        airllm: None,
        now: 1.0,
    };
    let models = json!(nekko_engine::library::list(&cfg).unwrap());
    assert_eq!(
        models.as_array().unwrap().iter().find(|m| m["id"] == "a space").unwrap()["companion"],
        json!({"kind":"lora", "baseRepo":"Owner/Base"})
    );
    let engine = json!({ "source": "managed", "version": "b12556" });
    let (unsupported, no_lora) = engine_rig("lora-no-flag", engine.clone(), models.clone());
    let picked = json!({ "adapterModelId": "a space", "kvCacheDtype": "f16" });
    let result = no_lora.load("base", picked.clone()).await;
    assert_eq!(result["ok"], false, "{result}");
    assert!(result["message"].as_str().unwrap().contains("does not support --lora"));
    assert_eq!(spawned(&unsupported), 0);

    let (fake, server) = engine_rig_with_flags("lora-load", engine, models, &["--lora", "--spec-default"]);
    assert_eq!(server.router_load("a space", false).await["status"], 400);
    assert!(server.router_models().await["data"].as_array().unwrap().iter().all(|m| m["id"] != "a space"));
    for (base, params, expected) in [
        ("a space", json!({}), "cannot run on its own"),
        ("mlx-adapter", json!({}), "cannot run on its own"),
        ("base", json!({"adapterModelId": "mlx-adapter"}), "only for GGUF"),
        ("base", json!({"adapterModelId": 1}), "library ID"),
        ("base", json!({"adapterModelId": "base"}), "library ID"),
        ("base", json!({"adapterModelId": "missing"}), "not in the library"),
        ("base", json!({"adapterModelId": "unknown"}), "Cannot verify"),
        ("base", json!({"adapterModelId": "wrong-arch"}), "architectures do not match"),
        ("base", json!({"adapterModelId": "comma,part"}), "cannot be passed safely"),
        ("base", json!({"draftModelId": "a space"}), "cannot be used as a speculative draft"),
        ("base", json!({"adapterModelId": "a space", "draftModelId": "other"}), "cannot be combined"),
        ("unproven", picked.clone(), "Cannot verify"),
        ("other", picked.clone(), "exact base repository"),
    ] {
        let result = server.load(base, params).await;
        assert_eq!(result["ok"], false, "{result}");
        assert!(result["message"].as_str().unwrap().contains(expected), "{result}");
    }
    assert_eq!(spawned(&fake), 0);
    assert_eq!(server.load("base", json!({})).await["ok"], true);
    assert_eq!(server.load("base", json!({"adapterModelId":"missing"})).await["ok"], false);
    assert_eq!(server.loaded_ids(), ["base"]);
    assert_eq!(spawned(&fake), 1);
    assert_eq!(server.load("base", picked.clone()).await["ok"], true);
    assert_eq!(server.load("base", picked.clone()).await["ok"], true);
    assert_eq!(spawned(&fake), 2);
    assert_eq!(server.resident()[0]["params"], picked);
    {
        let calls = fake.calls.lock().unwrap();
        let spawn = calls.iter().rev().find_map(|c| c.get("spawn")).unwrap();
        let args = spawn["args"].as_array().unwrap();
        let normalized = |flag| -> String {
            let i = args.iter().position(|a| a == flag).unwrap();
            args[i + 1].as_str().unwrap().replace('\\', "/")
        };
        assert!(normalized("--model").ends_with("/base.gguf"));
        assert!(normalized("--lora").ends_with("/a space.gguf"));
        assert!(!args.contains(&json!("--spec-default")));
        assert_eq!(spawn["modelId"], "base");
    }
    assert_eq!(server.load("base", json!({"adapterModelId":null})).await["ok"], true);
    assert_eq!(spawned(&fake), 3);
    std::fs::remove_dir_all(dir).unwrap();
}

fn airllm_rig(name: &str, disk_free: f64) -> (Arc<Fake>, Arc<ModelServer>) {
    let (mut fake, server) = engine_rig(
        name,
        json!({ "source": "managed" }),
        json!([
            { "id": "llama70", "name": "Llama 70B", "path": "<root>/meta-llama_Llama-3.1-70B", "format": "safetensors",
              "airllmRunnable": true, "modality": "chat", "sizeBytes": 140.0e9, "maxContext": 131072, "layers": 80 },
            { "id": "qwen", "name": "Qwen", "path": "<root>/qwen", "format": "safetensors", "airllmRunnable": false,
              "airllmNote": "AirLLM on a Mac runs Llama and Mistral-style models only.", "modality": "chat" },
        ]),
    );
    drop(server);
    Arc::get_mut(&mut fake).unwrap().case["bins"] = json!({ "airllm": true });
    Arc::get_mut(&mut fake).unwrap().case["diskFree"] = json!(disk_free);
    let server = ModelServer::new(fake.clone(), fake.clone(), false);
    (fake, server)
}

#[tokio::test]
async fn airllm_loads_run_the_script_with_a_layer_folder_of_their_own() {
    let (fake, server) = airllm_rig("airllm-load", 500.0e9);
    let result = server.load("llama70", json!({ "airllmCompression": "4bit" })).await;
    assert_eq!(result["ok"], true, "{result}");
    let calls = fake.calls.lock().unwrap();
    let spec = calls.iter().find_map(|c| c.get("spawn")).unwrap();
    assert_eq!(spec["bin"], "<root>/engine/python");
    assert_eq!(
        spec["args"],
        json!([
            "<root>/engine/airllm/server.py",
            "--model",
            "<root>/meta-llama_Llama-3.1-70B",
            "--host",
            "127.0.0.1",
            "--port",
            "{port}",
            "--layers",
            "<root>/engine/airllm/layers/llama70",
            "--compression",
            "4bit",
            "--context",
            "8192"
        ])
    );
    assert_eq!(spec["upstreamModel"], "default_model");
    assert_eq!(spec["healthExpect"], "\"ok\"");
    assert_eq!(spec["env"]["HF_HUB_OFFLINE"], "1");
    assert!(spec["budgetSecs"].as_u64().unwrap() > 600, "a first split outlasts the usual load budget");
}

#[tokio::test]
async fn airllm_refuses_a_split_the_disk_cannot_hold_and_a_model_it_cannot_run() {
    let (fake, server) = airllm_rig("airllm-refusals", 40.0e9);
    let full = server.load("llama70", json!({})).await;
    assert_eq!(full["ok"], false);
    assert!(full["message"].as_str().unwrap().contains("needs about"), "{full}");
    // 4-bit layers need about a third of the disk.
    assert_eq!(server.load("llama70", json!({ "airllmCompression": "4bit" })).await["ok"], false);
    let wrong = server.load("qwen", json!({})).await;
    assert_eq!(wrong["message"], "AirLLM on a Mac runs Llama and Mistral-style models only.");
    assert_eq!(spawned(&fake), 0);
}

/// A library with the stock Qwen3.8-27B GGUF, a Llama GGUF, and two DSpine
/// drafter folders: one made for Qwen3.8-27B (64 blocks, 5120 wide), one not.
fn flyx_rig(name: &str, prefer: bool) -> (Arc<Fake>, Arc<ModelServer>) {
    let (mut fake, server) = engine_rig(
        name,
        json!({ "source": "managed" }),
        json!([
            { "id": "qwen", "name": "Qwen3.8-27B", "path": "<root>/qwen.gguf", "architecture": "qwen35",
              "layers": 64, "modality": "chat", "readable": true },
            { "id": "llama", "name": "Llama 3 8B", "path": "<root>/llama.gguf", "architecture": "llama",
              "layers": 32, "modality": "chat", "readable": true },
            { "id": "dspine", "name": "Qwen3.8-27B-DSpine-b16", "path": "<root>/dspine", "format": "safetensors",
              "modality": "draft", "draftTargetLayers": 64 },
            { "id": "dspine-8b", "name": "Qwen3-8B-DSpine-b16", "path": "<root>/dspine-8b", "format": "safetensors",
              "modality": "draft", "draftTargetLayers": 36 },
        ]),
    );
    drop(server);
    let f = Arc::get_mut(&mut fake).unwrap();
    f.case["bins"] = json!({ "llama": true, "flyx": true });
    f.case["preferFlyx"] = json!(prefer);
    let server = ModelServer::new(fake.clone(), fake.clone(), false);
    (fake, server)
}

/// A library with a Qwen3.6 MoE GGUF and a Gemma GGUF (an architecture no
/// Bloomery server reads), llama.cpp and Bloomery installed.
fn bloomery_rig(name: &str, prefer: bool) -> (Arc<Fake>, Arc<ModelServer>) {
    let (mut fake, server) = engine_rig(
        name,
        json!({ "source": "managed" }),
        json!([
            { "id": "qwen", "name": "Qwen3.6-35B-A3B", "path": "<root>/qwen.gguf", "architecture": "qwen35moe",
              "layers": 40, "modality": "chat", "readable": true, "maxContext": 262144 },
            { "id": "gemma", "name": "Gemma 4 12B", "path": "<root>/gemma.gguf", "architecture": "gemma4",
              "layers": 48, "modality": "chat", "readable": true },
            { "id": "draft", "name": "Qwen3 0.6B", "path": "<root>/draft.gguf", "architecture": "qwen3",
              "layers": 28, "modality": "chat", "readable": true },
        ]),
    );
    drop(server);
    let f = Arc::get_mut(&mut fake).unwrap();
    f.case["bins"] = json!({ "llama": true, "bloomery": true });
    f.case["preferBloomery"] = json!(prefer);
    let server = ModelServer::new(fake.clone(), fake.clone(), false);
    (fake, server)
}

fn bin_of(spec: &Value) -> String {
    spec["bin"].as_str().unwrap().replace('\\', "/").rsplit('/').next().unwrap().to_string()
}

#[tokio::test]
async fn a_gguf_loads_on_bloomery_when_it_is_the_engine_in_use_with_a_named_context_and_its_own_cache() {
    let (fake, server) = bloomery_rig("bloomery-not-chosen", false);
    assert_eq!(server.load("qwen", json!({})).await["ok"], true);
    assert_eq!(bin_of(&last_spawn(&fake)), "llama-server.exe");

    let (fake, server) = bloomery_rig("bloomery-chosen", true);
    let r = server.load("qwen", json!({})).await;
    assert_eq!(r["ok"], true, "{r}");
    let spec = last_spawn(&fake);
    assert_eq!(bin_of(&spec), "bloomery-serve.exe", "{spec}");
    assert_eq!(
        spec["args"],
        json!(["-m", "<root>/qwen.gguf", "--host", "127.0.0.1", "--port", "{port}", "--ctx-size", "65536"]),
        "the context is always named, capped as llama.cpp's is"
    );
    assert_eq!(spec["healthPath"], "/health");
    assert_eq!(spec["env"]["HF_HUB_OFFLINE"], "1");
    assert_eq!(spec["env"]["BLOOMERY_CACHE"], "<root>/engine/bloomery/cache");
    // A context the person chose is passed as it is.
    assert_eq!(server.load("qwen", json!({ "contextTokens": 16384 })).await["ok"], true);
    let args = last_spawn(&fake)["args"].clone();
    assert_eq!(args[7], "16384");
    // This model's own engine wins over the engine in use, either way.
    assert_eq!(server.load("qwen", json!({ "engine": "llama" })).await["ok"], true);
    assert_eq!(bin_of(&last_spawn(&fake)), "llama-server.exe");
    let (fake, server) = bloomery_rig("bloomery-own-engine", false);
    assert_eq!(server.load("qwen", json!({ "engine": "bloomery" })).await["ok"], true);
    assert_eq!(bin_of(&last_spawn(&fake)), "bloomery-serve.exe");
}

#[tokio::test]
async fn a_file_bloomery_refuses_as_unsupported_loads_on_llama_cpp_and_is_not_offered_to_it_again() {
    let (fake, server) = bloomery_rig("bloomery-refused", true);
    let refusal = r#"{"schema":"bloomery.event/1","event":"error","exit":65,"code":"unsupported","message":"gemma.gguf is a gemma4 file, which no seat serves"}"#;
    fake.spawns
        .lock()
        .unwrap()
        .insert("gemma".into(), json!([{ "message": "The model server exited (exit code: 65).", "log": [refusal] }]));
    let r = server.load("gemma", json!({})).await;
    assert_eq!(r["ok"], true, "{r}");
    let bins: Vec<String> = fake.calls.lock().unwrap().iter().filter_map(|c| c.get("spawn")).map(bin_of).collect();
    assert_eq!(bins, ["bloomery-serve.exe", "llama-server.exe"]);
    let log = server.status()["log"].to_string();
    assert!(log.contains("Bloomery does not serve this file; loading on llama.cpp."), "{log}");
    // The next load goes straight to llama.cpp.
    server.unload("gemma").await;
    assert_eq!(server.load("gemma", json!({})).await["ok"], true);
    assert_eq!(bin_of(&last_spawn(&fake)), "llama-server.exe");
    assert_eq!(spawned(&fake), 3);
}

#[tokio::test]
async fn any_other_bloomery_failure_is_reported_in_its_own_words_and_not_retried() {
    let (fake, server) = bloomery_rig("bloomery-failed", true);
    let crash = r#"{"schema":"bloomery.event/1","event":"error","exit":1,"code":"refused","message":"DriverError(208, \"resource already mapped\")"}"#;
    fake.spawns
        .lock()
        .unwrap()
        .insert("qwen".into(), json!([{ "message": "The model server exited (exit code: 1).", "log": [crash] }]));
    let r = server.load("qwen", json!({})).await;
    assert_eq!(r["ok"], false);
    assert_eq!(r["message"], "Bloomery could not start Qwen3.6-35B-A3B: DriverError(208, \"resource already mapped\")");
    assert_eq!(spawned(&fake), 1, "no f16 retry and no llama.cpp fallback for a real failure");
}

#[tokio::test]
async fn a_lora_or_a_draft_model_is_not_handed_to_bloomery() {
    let (fake, server) = bloomery_rig("bloomery-draft", true);
    let r = server.load("qwen", json!({ "draftModelId": "draft" })).await;
    assert_eq!(r["ok"], true, "{r}");
    let spec = last_spawn(&fake);
    assert_eq!(bin_of(&spec), "bloomery-serve.exe");
    assert!(!spec["args"].to_string().contains("draft.gguf"), "{spec}");
    assert!(server.status()["log"].to_string().contains("Bloomery drafts with the model's own MTP layer"));
}

fn last_spawn(fake: &Fake) -> Value {
    fake.calls.lock().unwrap().iter().rev().find_map(|c| c.get("spawn").cloned()).unwrap()
}

#[tokio::test]
async fn a_gguf_loads_on_flyx_only_when_it_is_chosen_and_flyx_reads_the_architecture() {
    // Not chosen: llama.cpp, whatever is installed.
    let (fake, server) = flyx_rig("flyx-not-chosen", false);
    assert_eq!(server.load("qwen", json!({})).await["ok"], true);
    assert!(last_spawn(&fake)["bin"].as_str().unwrap().ends_with("llama-server.exe"));
    // Chosen: flyx for a Qwen3.5-family GGUF, with its own default drafting (no drafter flags).
    let (fake, server) = flyx_rig("flyx-chosen", true);
    assert_eq!(server.load("qwen", json!({ "contextTokens": 16384 })).await["ok"], true);
    let spec = last_spawn(&fake);
    assert!(spec["bin"].as_str().unwrap().ends_with("flyx.exe"), "{spec}");
    let args = spec["args"].as_array().unwrap();
    assert_eq!(args[0], "serve");
    assert!(args.contains(&json!("--ctx")) && args.contains(&json!("16384")), "{spec}");
    assert!(!args.contains(&json!("--drafter")), "no drafter unless one is asked for: {spec}");
    assert!(!args.contains(&json!("--no-spec")), "Auto keeps flyx speculation enabled: {spec}");
    // Chosen, but a GGUF flyx does not read: it loads on llama.cpp.
    assert_eq!(server.load("llama", json!({})).await["ok"], true);
    let spec = last_spawn(&fake);
    assert!(spec["bin"].as_str().unwrap().ends_with("llama-server.exe"), "{spec}");
}

#[tokio::test]
async fn gguf_launch_args_honor_only_the_selected_runtime_controls() {
    let (fake, server) = flyx_rig("flyx-spec-off", true);
    let r = server
        .load(
            "qwen",
            json!({
                "engine":"flyx", "runOption":"qwen3.8-27b/flyx/dspine", "speculative":false,
                "contextTokens":8192, "parallelSlots":4, "gpuLayers":7
            }),
        )
        .await;
    assert_eq!(r["ok"], true, "{r}");
    let spec = last_spawn(&fake);
    assert_eq!(bin_of(&spec), "flyx.exe");
    assert_eq!(
        spec["args"],
        json!([
            "serve",
            "<root>/qwen.gguf",
            "--host",
            "127.0.0.1",
            "--port",
            "{port}",
            "--ctx",
            "8192",
            "--sessions",
            "1",
            "--name",
            "qwen",
            "--no-browser",
            "--no-spec"
        ])
    );

    let (fake, server) = bloomery_rig("bloomery-setup-args", true);
    let r =
        server.load("qwen", json!({"contextTokens":8192,"parallelSlots":4,"gpuLayers":7,"speculative":false})).await;
    assert_eq!(r["ok"], true, "{r}");
    let spec = last_spawn(&fake);
    assert_eq!(bin_of(&spec), "bloomery-serve.exe");
    assert_eq!(
        spec["args"],
        json!(["-m", "<root>/qwen.gguf", "--host", "127.0.0.1", "--port", "{port}", "--ctx-size", "8192"])
    );

    let r = server
        .load(
            "qwen",
            json!({"engine":"llama","contextTokens":8192,"parallelSlots":2,"gpuLayers":0,"speculative":false}),
        )
        .await;
    assert_eq!(r["ok"], true, "{r}");
    let spec = last_spawn(&fake);
    assert_eq!(bin_of(&spec), "llama-server.exe");
    let args = spec["args"].as_array().unwrap();
    assert!(args.windows(2).any(|pair| pair == ["--parallel", "2"]), "{spec}");
    assert!(args.windows(2).any(|pair| pair == ["--n-gpu-layers", "0"]), "{spec}");
    assert!(!args.iter().any(|arg| arg.as_str().unwrap().starts_with("--spec")), "{spec}");
}

#[tokio::test]
async fn flyx_attaches_a_dspine_drafter_only_when_asked_for_and_only_to_its_target() {
    let (fake, server) = flyx_rig("flyx-dspine", true);
    // The run option's combo asks for it: the library's drafter is attached.
    let r = server.load("qwen", json!({ "runOption": "qwen3.8-27b/flyx/dspine" })).await;
    assert_eq!(r["ok"], true, "{r}");
    let args = last_spawn(&fake)["args"].as_array().unwrap().clone();
    let i = args.iter().position(|a| a == "--drafter").expect("--drafter");
    assert_eq!(args[i + 1], "dspine");
    assert!(args[args.iter().position(|a| a == "--drafter-file").unwrap() + 1].as_str().unwrap().ends_with("/dspine"));
    // An explicit draft model is attached the same way.
    let r = server.load("qwen", json!({ "draftModelId": "dspine", "contextTokens": 8192 })).await;
    assert_eq!(r["ok"], true, "{r}");
    assert!(last_spawn(&fake)["args"].as_array().unwrap().contains(&json!("--drafter")));
    // A drafter made for another model is refused, and nothing is spawned for it.
    let before = spawned(&fake);
    let r = server.load("qwen", json!({ "draftModelId": "dspine-8b", "contextTokens": 4096 })).await;
    assert_eq!(r["ok"], false, "{r}");
    assert!(r["message"].as_str().unwrap().contains("36 blocks"), "{r}");
    assert_eq!(spawned(&fake), before);
    // A combo that needs the drafter fails with a reason when the library has none that fits.
    let (fake2, server2) = flyx_rig("flyx-no-fit", true);
    let r = server2.load("llama", json!({ "runOption": "qwen3.8-27b/flyx/dspine" })).await;
    assert_eq!(r["ok"], true, "a GGUF flyx does not read still loads on llama.cpp: {r}");
    assert!(last_spawn(&fake2)["bin"].as_str().unwrap().ends_with("llama-server.exe"));
    let r = server2.load("qwen", json!({ "runOption": "qwen3.8-27b/flyx/dflash2" })).await;
    assert_eq!(r["ok"], false, "{r}");
    assert!(r["message"].as_str().unwrap().contains("DFlash2"), "{r}");
    // A DSpine folder is never a model of its own, whatever the engine.
    let r = server.load("dspine", json!({})).await;
    assert_eq!(r["ok"], false, "{r}");
    assert!(r["message"].as_str().unwrap().contains("not on its own"), "{r}");
}

#[tokio::test]
async fn flyx_runs_its_own_default_without_a_drafter_and_llama_never_gets_a_dspine_folder() {
    let (fake, server) = flyx_rig("flyx-default", true);
    assert_eq!(server.load("qwen", json!({ "runOption": "qwen3.8-27b/flyx/mtp" })).await["ok"], true);
    assert!(!last_spawn(&fake)["args"].as_array().unwrap().contains(&json!("--drafter")));
    // llama.cpp is the engine here; the DSpine folder must not become `--model-draft`.
    let (fake3, server3) = flyx_rig("flyx-llama-draft", false);
    assert_eq!(server3.load("qwen", json!({ "draftModelId": "dspine" })).await["ok"], true);
    let args = last_spawn(&fake3)["args"].to_string();
    assert!(!args.contains("dspine"), "{args}");
}

fn basalt_rig(name: &str, installed: bool) -> (Arc<Fake>, Arc<ModelServer>) {
    let (mut fake, server) = engine_rig(
        name,
        json!({ "source": "managed" }),
        json!([
            { "id": "pack", "name": "Qwen3.8-27B-QUASAR-NVFP4", "path": "<root>/models/Qwen3.8-27B-QUASAR-NVFP4.basalt", "format": "basalt",
              "readable": false, "modality": "chat", "sizeBytes": 21.1e9 },
            { "id": "gguf", "name": "Qwen3.8-27B", "path": "<root>/models/Qwen3.8-27B.gguf", "architecture": "qwen35", "modality": "chat" },
        ]),
    );
    drop(server);
    Arc::get_mut(&mut fake).unwrap().case["bins"] = json!({ "llama": true, "basalt": installed });
    Arc::get_mut(&mut fake).unwrap().case["gpuCapable"] = json!(false);
    let server = ModelServer::new(fake.clone(), fake.clone(), false);
    (fake, server)
}

#[tokio::test]
async fn a_basalt_pack_loads_on_basalt_by_its_format_with_its_own_config_cwd_and_path() {
    let (fake, server) = basalt_rig("basalt-load", true);
    let result = server.load("pack", json!({})).await;
    assert_eq!(result["ok"], true, "{result}");
    let calls = fake.calls.lock().unwrap();
    let spec = calls.iter().find_map(|c| c.get("spawn")).unwrap();
    // The recorded spawn has the scratch root folded to <root> and separators to "/".
    assert_eq!(spec["bin"], "<root>/engine/basalt.exe");
    assert_eq!(spec["args"], json!(["serve", "--config", "{config}"]));
    assert_eq!(spec["cwd"], "<root>/engine/basalt");
    // Health is /v1/models and the router names the one model Basalt advertises.
    assert_eq!(spec["healthPath"], "/v1/models");
    assert_eq!(spec["upstreamModel"], "basalt");
    // The config names the pack and takes the port as a bare number once the supervisor fills it in.
    let config: Value = serde_json::from_str(&spec["configJson"].as_str().unwrap().replace("{port}", "40123")).unwrap();
    let pack = config["models"][0]["model"].as_str().unwrap().replace('\\', "/");
    assert_eq!(pack, "<root>/models/Qwen3.8-27B-QUASAR-NVFP4.basalt");
    assert_eq!(config["models"][0]["alias"], "basalt");
    assert_eq!(config["server"]["port"], 40123);
    assert_eq!(config["server"]["host"], "127.0.0.1");
    // Basalt's own CUDA 13 runtime comes first on PATH, ahead of whatever the daemon inherited.
    let path = spec["env"]["PATH"].as_str().unwrap();
    assert!(path.starts_with("<root>/engine/basalt/cudart"), "{path}");
    // It is resident on the GPU even where llama.cpp has no GPU build installed.
    assert_eq!(server.resident()[0]["loadedOn"], "gpu");
    // No llama.cpp flags, drafter or companion rode along.
    assert!(!spec["args"].to_string().contains("--model"));
    drop(calls);
    assert_eq!(spawned(&fake), 1);
}

#[tokio::test]
async fn a_gguf_stays_on_llama_cpp_even_with_basalt_installed_and_a_pack_without_basalt_is_refused() {
    let (fake, server) = basalt_rig("basalt-split", true);
    assert_eq!(server.load("gguf", json!({})).await["ok"], true);
    {
        let calls = fake.calls.lock().unwrap();
        let spec = calls.iter().find_map(|c| c.get("spawn")).unwrap();
        assert!(spec["bin"].as_str().unwrap().contains("llama-server"), "{spec}");
        assert!(spec.get("cwd").is_none() && spec.get("configJson").is_none(), "{spec}");
    }
    let (fake, server) = basalt_rig("basalt-missing", false);
    let refused = server.load("pack", json!({})).await;
    assert_eq!(refused["ok"], false);
    assert!(refused["message"].as_str().unwrap().contains("Basalt"), "{refused}");
    assert_eq!(spawned(&fake), 0);
}

#[tokio::test]
async fn the_server_starts_with_only_basalt_installed_and_says_so_with_nothing() {
    let (mut fake, server) = engine_rig("basalt-start", json!({ "source": "managed" }), json!([]));
    drop(server);
    Arc::get_mut(&mut fake).unwrap().case["bins"] = json!({ "basalt": true });
    *fake.serving.lock().unwrap() = false;
    let server = ModelServer::new(fake.clone(), fake.clone(), false);
    assert_eq!(server.start().await["ok"], true);
    let (mut none, server) = engine_rig("basalt-start-none", json!({ "source": "managed" }), json!([]));
    drop(server);
    Arc::get_mut(&mut none).unwrap().case["bins"] = json!({});
    *none.serving.lock().unwrap() = false;
    let server = ModelServer::new(none.clone(), none.clone(), false);
    let refused = server.start().await;
    assert_eq!(refused["ok"], false);
    assert!(refused["message"].as_str().unwrap().contains("No engine is installed yet"), "{refused}");
}
