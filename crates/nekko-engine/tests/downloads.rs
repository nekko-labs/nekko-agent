//! Replays the frozen TS downloads golden set (`golden/downloads.json`): the
//! queue over the same scripted server leaves the same jobs, requests and
//! files, and the plans fetch the same things, text for text.

use futures_util::StreamExt;
use nekko_engine::BoxFuture;
use nekko_engine::acquire;
use nekko_engine::capacity::Hardware;
use nekko_engine::download::{Downloads, Fetch, Reply, Request};
use nekko_engine::folders::companions_dir;
use serde_json::{Map, Value, json};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

fn golden() -> Value {
    serde_json::from_str(include_str!("golden/downloads.json")).unwrap()
}

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("nekko-dl-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn norm(root: &str, v: &Value) -> Value {
    match v {
        Value::String(s) => Value::String(s.replace(root, "<root>").replace('\\', "/")),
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

fn hex(s: &str) -> Vec<u8> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
}

fn to_hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// The TS test's scripted fetch.
struct Script {
    replies: Map<String, Value>,
    requests: Mutex<Vec<Value>>,
}

impl Fetch for Script {
    fn get(&self, url: String, headers: Vec<(String, String)>) -> BoxFuture<Result<Reply, String>> {
        let h: Map<String, Value> = headers.into_iter().map(|(k, v)| (k, json!(v))).collect();
        self.requests.lock().unwrap().push(json!({ "url": url, "headers": h }));
        let reply = self.replies.get(&url).cloned();
        Box::pin(async move {
            let Some(reply) = reply else {
                return Ok(Reply {
                    status: 404,
                    content_length: None,
                    body: Some(futures_util::stream::empty().boxed()),
                });
            };
            if reply == "throw" {
                return Err("fetch failed".into());
            }
            let chunks: Vec<Vec<u8>> = match reply.get("hex") {
                Some(h) => vec![hex(h.as_str().unwrap())],
                None => reply["chunks"]
                    .as_array()
                    .map(|c| c.iter().map(|x| x.as_str().unwrap().as_bytes().to_vec()).collect())
                    .unwrap_or_default(),
            };
            // A stream that errors from its start drops what it had queued.
            let body = match reply.get("error").and_then(Value::as_str) {
                Some(e) => futures_util::stream::iter(vec![Err(e.to_string())]).boxed(),
                None => {
                    let items = futures_util::stream::iter(chunks.into_iter().map(Ok));
                    if reply.get("hang") == Some(&Value::Bool(true)) {
                        items.chain(futures_util::stream::pending()).boxed()
                    } else {
                        items.boxed()
                    }
                }
            };
            Ok(Reply {
                status: reply["status"].as_u64().unwrap() as u16,
                content_length: reply.get("length").and_then(Value::as_str).map(str::to_string),
                body: Some(body),
            })
        })
    }
}

async fn wait_for(downloads: &Downloads, id: &str, done: impl Fn(&Value) -> bool) -> Value {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    loop {
        if let Some(j) = downloads.list().into_iter().find(|j| j["id"] == id).filter(|j| done(j)) {
            return j;
        }
        assert!(std::time::Instant::now() < deadline, "{id} timed out: {:?}", downloads.list());
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
}

/// When the fetch layer returns an error (simulating a blocked "models" connection),
/// the download job must end in a failed state and leave no file on disk.
/// `fetch_default_drafter` calls `Downloads::start`, which calls `HttpFetch::get`,
/// which calls `nekko_net::send("models", ...)` -- a blocked or all-off Connections
/// switch makes that call return Err, which propagates to a failed job here.
#[tokio::test(flavor = "multi_thread")]
async fn blocked_connection_fails_the_job_and_writes_nothing() {
    let dir = scratch("blocked");
    let root = dir.to_string_lossy().into_owned();
    let url = "https://huggingface.co/z-lab/Qwen3.8-27B-DFlash2-GGUF/resolve/2d9571f8/head.gguf?download=true";
    let script = Arc::new(Script {
        replies: std::iter::once((url.to_string(), json!("throw"))).collect(),
        requests: Mutex::default(),
    });
    let downloads = Downloads::new(script, Arc::new(move || 0.0_f64), |_| {});
    let req = Request::from_value(&json!({
        "id": "dflash2-head",
        "url": url,
        "dest": format!("{root}/head.gguf"),
    }));
    downloads.start(req);
    let job =
        wait_for(&downloads, "dflash2-head", |j| matches!(j["state"].as_str(), Some("done" | "failed" | "cancelled")))
            .await;
    assert_eq!(job["state"], "failed", "a blocked fetch must leave the job in failed state");
    assert!(
        !std::path::Path::new(&format!("{root}/head.gguf")).exists(),
        "no file must be written to disk when the fetch fails"
    );
    std::fs::remove_dir_all(dir).ok();
}

#[tokio::test(flavor = "multi_thread")]
async fn runs_the_queue_as_the_host_does() {
    let g = golden();
    let now = g["now"].as_f64().unwrap();
    for case in g["queue"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let dir = scratch(&format!("q-{}", name.replace(' ', "-")));
        let root = dir.to_string_lossy().into_owned();
        for (rel, text) in case.get("pre").and_then(Value::as_object).cloned().unwrap_or_default() {
            let p = dir.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, text.as_str().unwrap()).unwrap();
        }
        let script =
            Arc::new(Script { replies: case["replies"].as_object().unwrap().clone(), requests: Mutex::default() });
        let downloads = Downloads::new(script.clone(), Arc::new(move || now), |_| {});
        let mut outs = Vec::new();
        for op in case["ops"].as_array().unwrap() {
            let id = op.get("id").and_then(Value::as_str).unwrap_or_default();
            let out = match op["op"].as_str().unwrap() {
                "start" => {
                    let raw = denorm(&root, &op["req"]);
                    let mut req = Request::from_value(&raw);
                    req.verify =
                        (raw.get("verifyGguf") == Some(&Value::Bool(true))).then(nekko_engine::download::gguf_verify);
                    downloads.start(req)
                }
                "settle" => {
                    wait_for(&downloads, id, |j| matches!(j["state"].as_str(), Some("done" | "failed" | "cancelled")))
                        .await
                }
                "receiving" => {
                    let bytes = op["bytes"].as_f64().unwrap();
                    wait_for(&downloads, id, |j| j["receivedBytes"].as_f64().unwrap() >= bytes).await
                }
                "cancel" => {
                    downloads.cancel(id);
                    Value::Null
                }
                "dismiss" => {
                    downloads.dismiss(id);
                    Value::Null
                }
                "list" => json!(downloads.list()),
                other => panic!("op {other}"),
            };
            outs.push(nekko_js::stringify(&norm(&root, &out)));
        }
        let want: Vec<&str> = case["outs"].as_array().unwrap().iter().map(|o| o.as_str().unwrap()).collect();
        assert_eq!(outs, want, "{name}");
        let requests = std::mem::take(&mut *script.requests.lock().unwrap());
        assert_eq!(norm(&root, &json!(requests)), case["requests"], "requests of {name}");
        for (p, want) in case["files"].as_object().unwrap() {
            let real = denorm(&root, &json!(p));
            let got = std::fs::read(real.as_str().unwrap()).ok().map(|b| to_hex(&b));
            assert_eq!(json!(got), *want, "{p} after {name}");
        }
        std::fs::remove_dir_all(dir).ok();
    }
}

/// A scripted queue over `replies` (`url` to a reply), on a fixed clock.
fn queue(replies: Value) -> (Downloads, Arc<Script>) {
    let script = Arc::new(Script { replies: replies.as_object().unwrap().clone(), requests: Mutex::default() });
    (Downloads::new(script.clone(), Arc::new(|| 1.7e12), |_| {}), script)
}

fn job(id: &str, kind: &str, group: Option<&str>, url: &str, dest: &Path) -> Request {
    let mut v = json!({ "id": id, "kind": kind, "label": id, "target": "owner/repo", "url": url, "dest": dest.to_string_lossy() });
    if let Some(g) = group {
        v["group"] = json!(g);
    }
    Request::from_value(&v)
}

fn settled(j: &Value) -> bool {
    matches!(j["state"].as_str(), Some("done" | "failed" | "cancelled"))
}

/// The `Range` header of the newest request, if it had one.
fn last_range(script: &Script) -> Option<Value> {
    script.requests.lock().unwrap().last().and_then(|r| r["headers"].get("Range").cloned())
}

#[tokio::test(flavor = "multi_thread")]
async fn cancelling_a_model_group_deletes_every_job_of_it() {
    let dir = scratch("group-cancel");
    let hang = json!({ "status": 200, "length": "100", "chunks": ["first"], "hang": true });
    let (downloads, script) = queue(json!({
        "https://hf.test/main": { "status": 200, "length": "3", "chunks": ["abc"] },
        "https://hf.test/shard": hang,
        "https://hf.test/other-main": { "status": 200, "length": "3", "chunks": ["xyz"] },
        "https://hf.test/other-shard": hang,
    }));
    let (kept, empty) = (dir.join("kept"), dir.join("empty"));
    std::fs::create_dir_all(&kept).unwrap();

    // One job done and one in flight, in a folder holding an unrelated file.
    downloads.start(job("m", "model", Some("m"), "https://hf.test/main", &kept.join("main.gguf")));
    wait_for(&downloads, "m", |j| j["state"] == "done").await;
    std::fs::write(kept.join("notes.txt"), "mine").unwrap();
    downloads.start(job("m:s", "model", Some("m"), "https://hf.test/shard", &kept.join("shard.gguf")));
    wait_for(&downloads, "m:s", |j| j["receivedBytes"].as_f64().unwrap() >= 5.0).await;
    assert!(kept.join("main.gguf").exists() && kept.join("shard.gguf.part").exists());

    // Cancelling the finished one reaches the one still running.
    downloads.cancel("m");
    for id in ["m", "m:s"] {
        assert_eq!(wait_for(&downloads, id, settled).await["state"], "cancelled", "{id}");
    }
    for gone in ["main.gguf", "shard.gguf", "shard.gguf.part"] {
        assert!(!kept.join(gone).exists(), "{gone}");
    }
    assert_eq!(std::fs::read_to_string(kept.join("notes.txt")).unwrap(), "mine", "a file that was not a job");

    // A new download of it starts from byte 0.
    downloads.start(job("m:s", "model", Some("m"), "https://hf.test/shard", &kept.join("shard.gguf")));
    wait_for(&downloads, "m:s", |j| j["receivedBytes"].as_f64().unwrap() >= 5.0).await;
    assert_eq!(last_range(&script), None, "no Range: nothing to resume");
    downloads.cancel("m:s");
    wait_for(&downloads, "m:s", settled).await;

    // The other way round, and in a folder nothing else lives in: it goes too.
    downloads.start(job("o", "model", Some("o"), "https://hf.test/other-main", &empty.join("main.gguf")));
    wait_for(&downloads, "o", |j| j["state"] == "done").await;
    downloads.start(job("o:s", "model", Some("o"), "https://hf.test/other-shard", &empty.join("shard.gguf")));
    wait_for(&downloads, "o:s", |j| j["receivedBytes"].as_f64().unwrap() >= 5.0).await;
    downloads.cancel("o:s");
    for id in ["o", "o:s"] {
        assert_eq!(wait_for(&downloads, id, settled).await["state"], "cancelled", "{id}");
    }
    assert!(!empty.exists(), "the emptied model folder is removed");
    assert!(kept.exists(), "a folder with a file in it is kept");
    std::fs::remove_dir_all(dir).ok();
}

#[tokio::test(flavor = "multi_thread")]
async fn cancelling_a_model_keeps_a_sidecar_another_download_of_the_repo_relies_on() {
    let dir = scratch("shared-sidecar");
    let hang = json!({ "status": 200, "length": "100", "chunks": ["first"], "hang": true });
    let (downloads, _) = queue(json!({
        "https://hf.test/q4": { "status": 200, "length": "3", "chunks": ["abc"] },
        "https://hf.test/proj": { "status": 200, "length": "3", "chunks": ["prj"] },
        "https://hf.test/q4-shard": hang,
        "https://hf.test/q8": hang,
    }));
    let (q4, q8) = (dir.join("q4"), dir.join("q8"));
    let proj = dir.join("mmproj.gguf");

    // Q4: its main file and the projector are done, a shard is in flight.
    downloads.start(job("q4", "model", Some("q4"), "https://hf.test/q4", &q4.join("main.gguf")));
    downloads.start(job("q4:mmproj", "model", Some("q4"), "https://hf.test/proj", &proj));
    wait_for(&downloads, "q4", |j| j["state"] == "done").await;
    wait_for(&downloads, "q4:mmproj", |j| j["state"] == "done").await;
    downloads.start(job("q4:s", "model", Some("q4"), "https://hf.test/q4-shard", &q4.join("shard.gguf")));
    wait_for(&downloads, "q4:s", |j| j["receivedBytes"].as_f64().unwrap() >= 5.0).await;
    // Q8 skipped the projector (on disk), so it has no job for it.
    downloads.start(job("q8", "model", Some("q8"), "https://hf.test/q8", &q8.join("main.gguf")));
    wait_for(&downloads, "q8", |j| j["receivedBytes"].as_f64().unwrap() >= 5.0).await;

    downloads.cancel("q4");
    for id in ["q4", "q4:mmproj", "q4:s"] {
        assert_eq!(wait_for(&downloads, id, settled).await["state"], "cancelled", "{id}");
    }
    assert!(!q4.join("main.gguf").exists() && !q4.join("shard.gguf.part").exists());
    assert!(proj.exists(), "the projector Q8 relies on is kept");
    let q8_job = downloads.list().into_iter().find(|j| j["id"] == "q8").unwrap();
    assert_eq!(q8_job["state"], "downloading", "the other download is untouched");
    assert!(q8.join("main.gguf.part").exists());

    // Without another download of the repo, the same projector goes.
    downloads.cancel("q8");
    wait_for(&downloads, "q8", settled).await;
    downloads.start(job("p", "model", Some("p"), "https://hf.test/q4", &dir.join("p.gguf")));
    wait_for(&downloads, "p", |j| j["state"] == "done").await;
    downloads.start(job("p:mmproj", "model", Some("p"), "https://hf.test/proj", &proj));
    wait_for(&downloads, "p:mmproj", |j| j["state"] == "done").await;
    downloads.start(job("p:s", "model", Some("p"), "https://hf.test/q4-shard", &dir.join("p-shard.gguf")));
    wait_for(&downloads, "p:s", |j| j["receivedBytes"].as_f64().unwrap() >= 5.0).await;
    downloads.cancel("p");
    wait_for(&downloads, "p:s", settled).await;
    assert!(!proj.exists() && !dir.join("p.gguf").exists(), "nothing else uses it: deleted as before");
    std::fs::remove_dir_all(dir).ok();
}

#[tokio::test(flavor = "multi_thread")]
async fn cancelling_a_model_never_deletes_a_file_another_active_job_writes() {
    let dir = scratch("shared-dest");
    let (downloads, _) = queue(json!({
        "https://hf.test/first": { "status": 200, "length": "3", "chunks": ["abc"] },
        "https://hf.test/second": { "status": 206, "length": "100", "chunks": ["z"], "hang": true },
    }));
    let dest = dir.join("mmproj.gguf");
    let part = dir.join("mmproj.gguf.part");
    // The first download has all its bytes and sits in its (held) check.
    let release = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let gate = release.clone();
    let mut first = job("a:mmproj", "model", Some("a"), "https://hf.test/first", &dest);
    first.verify = Some(Arc::new(move |_| {
        let gate = gate.clone();
        Box::pin(async move {
            while !gate.load(std::sync::atomic::Ordering::SeqCst) {
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            }
            None
        })
    }));
    downloads.start(first);
    wait_for(&downloads, "a:mmproj", |j| j["state"] == "verifying").await;

    // A second quant planned the same file, and is cancelled.
    downloads.start(job("b:mmproj", "model", Some("b"), "https://hf.test/second", &dest));
    wait_for(&downloads, "b:mmproj", |j| j["receivedBytes"].as_f64().unwrap() >= 4.0).await;
    downloads.cancel("b:mmproj");
    assert_eq!(wait_for(&downloads, "b:mmproj", settled).await["state"], "cancelled");
    assert!(part.exists(), "the other job's .part survives");

    release.store(true, std::sync::atomic::Ordering::SeqCst);
    assert_eq!(wait_for(&downloads, "a:mmproj", settled).await["state"], "done");
    assert!(dest.exists() && !part.exists());
    std::fs::remove_dir_all(dir).ok();
}

#[tokio::test(flavor = "multi_thread")]
async fn cancelling_a_finished_model_leaves_it_alone() {
    let dir = scratch("cancel-done");
    let (downloads, _) = queue(json!({ "https://hf.test/a": { "status": 200, "length": "3", "chunks": ["abc"] } }));
    downloads.start(job("a", "model", Some("a"), "https://hf.test/a", &dir.join("a.gguf")));
    wait_for(&downloads, "a", |j| j["state"] == "done").await;
    downloads.cancel("a");
    assert_eq!(downloads.list()[0]["state"], "done");
    assert!(dir.join("a.gguf").exists());
    std::fs::remove_dir_all(dir).ok();
}

#[tokio::test(flavor = "multi_thread")]
async fn cancelling_a_queued_model_deletes_a_leftover_part() {
    let dir = scratch("queued-cancel");
    let (downloads, _) =
        queue(json!({ "https://hf.test/q": { "status": 200, "length": "100", "chunks": ["first"], "hang": true } }));
    std::fs::write(dir.join("q.gguf.part"), "old").unwrap();
    downloads.start(job("q", "model", None, "https://hf.test/q", &dir.join("q.gguf")));
    downloads.cancel("q");
    assert_eq!(wait_for(&downloads, "q", settled).await["state"], "cancelled");
    assert!(!dir.join("q.gguf.part").exists());
    std::fs::remove_dir_all(dir).ok();
}

#[tokio::test(flavor = "multi_thread")]
async fn cancelling_an_engine_download_keeps_its_part_to_resume() {
    let dir = scratch("engine-cancel");
    let (downloads, script) =
        queue(json!({ "https://hf.test/e": { "status": 206, "length": "95", "chunks": ["more"], "hang": true } }));
    std::fs::write(dir.join("e.zip.part"), "first").unwrap();
    downloads.start(job("e", "engine", None, "https://hf.test/e", &dir.join("e.zip")));
    wait_for(&downloads, "e", |j| j["receivedBytes"].as_f64().unwrap() >= 9.0).await;
    downloads.cancel("e");
    assert_eq!(wait_for(&downloads, "e", settled).await["state"], "cancelled");
    assert_eq!(std::fs::read_to_string(dir.join("e.zip.part")).unwrap(), "firstmore");
    assert_eq!(last_range(&script), Some(json!("bytes=5-")));
    downloads.start(job("e", "engine", None, "https://hf.test/e", &dir.join("e.zip")));
    wait_for(&downloads, "e", |j| j["state"] == "downloading").await;
    assert_eq!(last_range(&script), Some(json!("bytes=9-")), "an engine download resumes");
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn a_projector_that_just_landed_names_its_model_once() {
    let job = |file: &str, state: &str| json!({ "id": format!("companions:a/b:{file}"), "kind": "model", "target": "a/b", "state": state, "dest": format!("/m/{file}") });
    let mut seen = std::collections::HashMap::new();
    let mut step = |jobs: &[Value]| {
        let out = acquire::finished_projectors(jobs, &seen);
        acquire::finished_model_jobs(jobs, &mut seen);
        out
    };
    assert!(step(&[job("mmproj-m.gguf", "downloading"), job("config.json", "done")]).is_empty());
    assert_eq!(step(&[job("mmproj-m.gguf", "done")]), ["a/b"]);
    assert!(step(&[job("mmproj-m.gguf", "done")]).is_empty());
}

#[test]
fn plans_downloads_as_the_host_does() {
    let g = golden();
    let dir = scratch("plans");
    let root = dir.to_string_lossy().into_owned();
    let models = dir.join("models").to_string_lossy().into_owned();
    let landed = |set: &[&str]| {
        let set: Vec<String> = set.iter().map(|s| s.to_string()).collect();
        let root = root.clone();
        move |p: &str| set.contains(&norm(&root, &json!(p)).as_str().unwrap().to_string())
    };

    let first = landed(&["<root>/models/chat/unsloth_Qwen3-4B-GGUF/tokenizer.json"]);
    for case in g["downloadPlans"].as_array().unwrap() {
        let out = acquire::model_download_plan(
            &case["model"],
            case["id"].as_str().unwrap(),
            case["quant"].as_str().unwrap(),
            &models,
            &first,
        );
        assert_eq!(
            nekko_js::stringify(&norm(&root, &out)),
            case["out"].as_str().unwrap(),
            "{} {}",
            case["id"],
            case["quant"]
        );
    }

    for case in g["sourceRepos"].as_array().unwrap() {
        let got = acquire::source_repo_for(&denorm(&root, &case["model"]));
        assert_eq!(json!(got), case["out"], "{}", case["model"]);
    }

    let key = companions_dir(&models, "lmstudio/pub/repo/model");
    let third =
        norm(&root, &json!(Path::new(&key).join("config.json").to_string_lossy())).as_str().unwrap().to_string();
    let second = landed(&[
        "<root>/models/chat/unsloth_Qwen3-4B-GGUF/tokenizer.json",
        "<root>/lmstudio/pub/repo/mmproj-F16.gguf",
        &third,
    ]);
    for case in g["companions"].as_array().unwrap() {
        let model = denorm(&root, &case["model"]);
        let out = acquire::companions_plan(&model, case["repo"].as_str().unwrap(), &case["found"], &models, &second);
        assert_eq!(nekko_js::stringify(&norm(&root, &out)), case["out"].as_str().unwrap(), "{}", case["model"]);
    }

    for (rel, content) in g["imageFiles"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| (f, "x"))
        .chain(g["imageEmpty"].as_array().unwrap().iter().map(|f| (f, "")))
    {
        let p = dir.join(rel.as_str().unwrap());
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, content).unwrap();
    }
    let image_dir = acquire::image_companions_dir(&models);
    for case in g["images"].as_array().unwrap() {
        let model = denorm(&root, &case["model"]);
        let set = acquire::image_companion_set_for(&model).unwrap_or(Value::Null);
        assert_eq!(nekko_js::stringify(&set), case["set"].as_str().unwrap(), "set of {}", case["model"]["id"]);
        let id = model["id"].as_str().unwrap();
        let beside = acquire::companions_beside(&model, &[companions_dir(&models, id)]);
        assert_eq!(
            nekko_js::stringify(&norm(&root, &Value::Object(beside.clone()))),
            case["beside"].as_str().unwrap(),
            "beside {id}"
        );
        for s in case["statuses"].as_array().unwrap() {
            let token = s["token"].as_str();
            let status = acquire::image_companion_status(&model, &image_dir, &beside, token.is_some());
            assert_eq!(
                nekko_js::stringify(&norm(&root, &status)),
                s["status"].as_str().unwrap(),
                "status of {id} {token:?}"
            );
            let plan = acquire::image_companions_plan(&model, &status, token, &models);
            assert_eq!(nekko_js::stringify(&norm(&root, &plan)), s["plan"].as_str().unwrap(), "plan of {id} {token:?}");
        }
    }

    let mut seen = std::collections::HashMap::new();
    for case in g["finished"].as_array().unwrap() {
        let got: Vec<Value> = acquire::finished_model_jobs(case["jobs"].as_array().unwrap(), &mut seen)
            .into_iter()
            .map(|j| j["id"].clone())
            .collect();
        assert_eq!(json!(got), case["out"], "{}", case["jobs"]);
    }

    let list = vec![
        json!({ "id": "gguf", "path": Path::new(&models).join("chat/o_r/m.gguf").to_string_lossy() }),
        json!({ "id": "mlx", "path": Path::new(&models).join("mlx/o_r").to_string_lossy(), "format": "mlx" }),
    ];
    for case in g["downloaded"].as_array().unwrap() {
        let job = json!({ "dest": denorm(&root, &case["dest"]) });
        let got = acquire::downloaded_model(&list, &job).map(|m| m["id"].clone()).unwrap_or(Value::Null);
        assert_eq!(got, case["out"], "{}", case["dest"]);
    }

    for case in g["presets"].as_array().unwrap() {
        let hw = (!case["hw"].is_null()).then(|| Hardware::from_value(&case["hw"]));
        let got = acquire::gpu_first_preset(&case["model"], hw.as_ref(), case["floor"].as_f64().unwrap());
        assert_eq!(
            nekko_js::stringify(&got.unwrap_or(Value::Null)),
            case["out"].as_str().unwrap(),
            "{}",
            case["model"]
        );
    }
    std::fs::remove_dir_all(dir).ok();
}

/// Drops the first `drops` connections after four bytes each, then serves the rest.
struct Flaky {
    data: &'static [u8],
    drops: usize,
    ranges: Mutex<Vec<usize>>,
}

impl Fetch for Flaky {
    fn get(&self, _url: String, headers: Vec<(String, String)>) -> BoxFuture<Result<Reply, String>> {
        let from = headers
            .iter()
            .find(|(k, _)| k == "Range")
            .map_or(0, |(_, v)| v.trim_start_matches("bytes=").trim_end_matches('-').parse().unwrap());
        let mut ranges = self.ranges.lock().unwrap();
        ranges.push(from);
        let rest = &self.data[from..];
        let chunks = if ranges.len() <= self.drops {
            vec![Ok(rest[..4].to_vec()), Err("terminated".to_string())]
        } else {
            vec![Ok(rest.to_vec())]
        };
        let length = Some(rest.len().to_string());
        Box::pin(async move {
            Ok(Reply {
                status: if from > 0 { 206 } else { 200 },
                content_length: length,
                body: Some(futures_util::stream::iter(chunks).boxed()),
            })
        })
    }
}

/// A Wi-Fi blip part way through a 15 GB model used to end the download for good.
#[tokio::test(flavor = "multi_thread")]
async fn a_dropped_connection_resumes_where_it_stopped() {
    let dir = scratch("flaky");
    let dest = dir.join("m.gguf");
    let server = Arc::new(Flaky { data: b"abcdefghijklmnop", drops: 2, ranges: Mutex::default() });
    let downloads = Downloads::new(server.clone(), Arc::new(|| 0.0_f64), |_| {});
    downloads.start(job("m", "model", None, "https://x/m.gguf", &dest));
    let done = wait_for(&downloads, "m", settled).await;
    assert_eq!(done["state"], "done", "{done}");
    assert_eq!(std::fs::read(&dest).unwrap(), b"abcdefghijklmnop");
    assert_eq!(*server.ranges.lock().unwrap(), vec![0, 4, 8]);
}
