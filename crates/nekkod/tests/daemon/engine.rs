//! The real `nekkod` binary end to end: the local engine: model library, downloads, engine installs, the model server, image turns and decision models.

use crate::common::*;

/// A GGUF header with enough geometry for the planner (`gguf-fixture.ts`).
pub(crate) fn tiny_gguf(arch: &str, name: &str) -> Vec<u8> {
    let s = |v: &str| {
        let mut b = (v.len() as u64).to_le_bytes().to_vec();
        b.extend_from_slice(v.as_bytes());
        b
    };
    let text = |v: &str| [8u32.to_le_bytes().to_vec(), s(v)].concat();
    let int = |n: u32| [4u32.to_le_bytes(), n.to_le_bytes()].concat();
    let pairs: Vec<(String, Vec<u8>)> = vec![
        ("general.architecture".into(), text(arch)),
        ("general.name".into(), text(name)),
        ("general.file_type".into(), int(15)),
        (format!("{arch}.block_count"), int(16)),
        (format!("{arch}.attention.head_count"), int(16)),
        (format!("{arch}.attention.head_count_kv"), int(4)),
        (format!("{arch}.embedding_length"), int(1024)),
        (format!("{arch}.context_length"), int(8192)),
    ];
    let mut out = [0x4655_4747u32.to_le_bytes(), 3u32.to_le_bytes()].concat();
    out.extend(0u64.to_le_bytes());
    out.extend((pairs.len() as u64).to_le_bytes());
    for (k, v) in pairs {
        out.extend(s(&k));
        out.extend(v);
    }
    out.extend([0u8; 64]);
    out
}

#[tokio::test(flavor = "multi_thread")]
async fn serves_the_model_library_and_its_folders_itself() {
    let root = std::env::temp_dir().join(format!("nekkod-library-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let data = root.join("data");
    let home = root.join("home");
    // Our own download, and a model Ollama pulled in the (scratch) home.
    let model = data.join("models/chat/acme_tiny-gguf/tiny-q4_k_m.gguf");
    std::fs::create_dir_all(model.parent().unwrap()).unwrap();
    std::fs::write(&model, tiny_gguf("llama", "Tiny")).unwrap();
    let ollama = home.join(".ollama/models");
    std::fs::create_dir_all(ollama.join("manifests/registry.ollama.ai/library/tiny")).unwrap();
    std::fs::create_dir_all(ollama.join("blobs")).unwrap();
    std::fs::write(
        ollama.join("manifests/registry.ollama.ai/library/tiny/latest"),
        json!({ "layers": [{ "mediaType": "application/vnd.ollama.image.model", "digest": "sha256:abc" }] })
            .to_string(),
    )
    .unwrap();
    std::fs::write(ollama.join("blobs/sha256-abc"), tiny_gguf("qwen2", "Ollama Tiny")).unwrap();
    let outside = root.join("outside/loose.gguf");
    std::fs::create_dir_all(outside.parent().unwrap()).unwrap();
    std::fs::write(&outside, tiny_gguf("llama", "Loose")).unwrap();
    let h = home.to_string_lossy().to_string();
    let local = home.join("local").to_string_lossy().to_string();
    let roaming = home.join("roaming").to_string_lossy().to_string();
    let d = start_with_env(
        &data,
        json!({}),
        &[
            ("HOME", Some(&h)),
            ("USERPROFILE", Some(&h)),
            ("LOCALAPPDATA", Some(&local)),
            ("APPDATA", Some(&roaming)),
            ("OLLAMA_MODELS", None),
            ("HF_HOME", None),
            ("HUGGINGFACE_HUB_CACHE", None),
        ],
    );

    // The first read seeds the folder list with Ollama's store, saved as a setting.
    let (status, models) = post(d.port, "engine:models", json!([]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{models}");
    let settings: Value = serde_json::from_str(&std::fs::read_to_string(data.join("settings.json")).unwrap()).unwrap();
    let folders = settings["engine"]["modelFolders"].as_array().unwrap().clone();
    assert_eq!(folders.len(), 1, "{folders:?}");
    assert_eq!((folders[0]["id"].clone(), folders[0]["provider"].clone()), (json!("ollama"), json!("ollama")));
    let rows = models.as_array().unwrap();
    let ids: Vec<&str> = rows.iter().map(|m| m["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["chat/acme_tiny-gguf/tiny-q4_k_m", "ollama/tiny:latest"], "sorted by name: {rows:?}");
    let ours = &rows[0];
    assert_eq!(ours["name"], "Tiny");
    assert_eq!(ours["sourceRepo"], "acme/tiny-gguf");
    assert_eq!(
        (ours["layers"].clone(), ours["kvHeads"].clone(), ours["headDim"].clone()),
        (json!(16), json!(4), json!(64))
    );
    // Load state from the daemon's own model server (nothing loaded), the fit from this machine.
    assert_eq!(ours["loaded"], false);
    assert!(ours.get("lastLoadError").is_none());
    assert!(["full", "partial", "cpu", "wont"].contains(&ours["gpuFit"].as_str().unwrap()), "{ours}");
    assert_eq!(rows[1]["name"], "tiny:latest", "named as `ollama run` names it");
    assert_eq!(rows[1]["loaded"], false);
    assert!(rows[1].get("lastLoadError").is_none());
    assert_eq!(rows[1]["managed"], false);
    // The bare rows the TS model server reads.
    let (_, bare) = post(d.port, "engine:library", json!([]), Some(TOKEN)).await;
    assert_eq!(bare.as_array().unwrap().len(), 2);
    assert!(bare[0].get("loaded").is_none());

    let (_, report) = post(d.port, "engine:folders", json!([]), Some(TOKEN)).await;
    let counts: Vec<(Value, Value)> =
        report["folders"].as_array().unwrap().iter().map(|f| (f["id"].clone(), f["modelCount"].clone())).collect();
    assert_eq!(counts, [(json!("primary"), json!(1)), (json!("ollama"), json!(1))]);
    assert_eq!(report["suggestions"], json!([]), "the seeded folder is not suggested again");

    // Presets live in library.json, which only the daemon writes.
    let id = "chat/acme_tiny-gguf/tiny-q4_k_m";
    let (_, none) = post(d.port, "engine:saveModelPreset", json!([id, { "contextTokens": 4096 }]), Some(TOKEN)).await;
    assert_eq!(none, Value::Null);
    let index: Value =
        serde_json::from_str(&std::fs::read_to_string(data.join("models/library.json")).unwrap()).unwrap();
    assert_eq!(index["models"][id]["preset"], json!({ "contextTokens": 4096 }));

    let (_, imported) = post(d.port, "engine:importModel", json!([outside]), Some(TOKEN)).await;
    assert_eq!((imported["ok"].clone(), imported["message"].clone()), (json!(true), json!("Added Loose.")));
    let (_, refused) = post(d.port, "engine:deleteModel", json!(["ollama/tiny:latest"]), Some(TOKEN)).await;
    assert_eq!(refused["ok"], false);
    assert!(ollama.join("blobs/sha256-abc").exists(), "no confirmation must leave the blob intact");
    let (_, deleted) = post(d.port, "engine:deleteModel", json!([id]), Some(TOKEN)).await;
    assert_eq!(deleted, json!({ "ok": true, "message": "Deleted Tiny." }));
    assert!(!model.exists());

    // The autoload list and the folder list are engine settings.
    let (_, engine) = post(d.port, "engine:autoload", json!(["ollama/tiny:latest", true]), Some(TOKEN)).await;
    assert_eq!(engine["autoload"], json!(["ollama/tiny:latest"]));
    assert_eq!(engine["port"], 11500, "merged over the engine defaults");
    let (_, engine) = post(d.port, "engine:autoload", json!(["ollama/tiny:latest", true]), Some(TOKEN)).await;
    assert_eq!(engine["autoload"], json!(["ollama/tiny:latest"]), "no duplicates");
    let (_, engine) = post(d.port, "engine:autoload", json!(["ollama/tiny:latest", false]), Some(TOKEN)).await;
    assert_eq!(engine["autoload"], json!([]));
    let (_, report) =
        post(d.port, "engine:foldersSave", json!([[{ "id": "primary", "path": "/x", "enabled": true }]]), Some(TOKEN))
            .await;
    assert_eq!(report["folders"].as_array().unwrap().len(), 1, "{report}");
    assert_eq!(report["suggestions"][0]["provider"], "ollama", "removed, so suggested");
    let settings: Value = serde_json::from_str(&std::fs::read_to_string(data.join("settings.json")).unwrap()).unwrap();
    assert_eq!(settings["engine"]["modelFolders"], json!([]));
    post(
        d.port,
        "engine:foldersSave",
        json!([[{ "id": "ollama", "path": ollama, "enabled": true, "provider": "ollama" }]]),
        Some(TOKEN),
    )
    .await;
    let blob = ollama.join("blobs/sha256-abc");
    let (_, models) = post(d.port, "engine:models", json!([]), Some(TOKEN)).await;
    let model_path = models.as_array().unwrap().iter().find(|m| m["id"] == "ollama/tiny:latest").unwrap()["path"]
        .as_str()
        .unwrap()
        .to_string();
    let (_, deleted) = post(d.port, "engine:deleteModel", json!(["ollama/tiny:latest", model_path]), Some(TOKEN)).await;
    assert_eq!(deleted["ok"], true, "{deleted}");
    assert!(blob.exists(), "Ollama blob must be preserved");
    assert!(!ollama.join("manifests/registry.ollama.ai/library/tiny/latest").exists());

    drop(d);
    std::fs::remove_dir_all(root).ok();
}

/// The `Range` header (if any) of every request for the slow repo's weights.
static SLOW_RANGES: std::sync::Mutex<Vec<Option<String>>> = std::sync::Mutex::new(Vec::new());

/// A loopback Hugging Face: one GGUF repo with a projector and a tokenizer,
/// and one whose weights never finish arriving.
async fn fake_hugging_face(gguf: Vec<u8>) -> u16 {
    use axum::extract::Path;
    use axum::routing::get;
    let tree = |files: Vec<(&str, usize)>| {
        json!(
            files
                .into_iter()
                .map(|(p, s)| json!({ "type": "file", "oid": "x", "size": s, "path": p }))
                .collect::<Vec<_>>()
        )
    };
    let tiny = tree(vec![("tiny-Q4_K_M.gguf", gguf.len()), ("mmproj-F16.gguf", gguf.len()), ("tokenizer.json", 2)]);
    let slow = tree(vec![("slow-Q4_K_M.gguf", 1_000_000)]);
    let app = axum::Router::new()
        .route("/api/models/acme/tiny-GGUF", get(|| async { axum::Json(json!({ "tags": ["gguf"], "downloads": 3 })) }))
        .route("/api/models/acme/slow-GGUF", get(|| async { axum::Json(json!({ "tags": ["gguf"] })) }))
        .route("/api/models/acme/tiny-GGUF/tree/main", get(move || async move { axum::Json(tiny) }))
        .route("/api/models/acme/slow-GGUF/tree/main", get(move || async move { axum::Json(slow) }))
        .route(
            "/acme/{repo}/resolve/main/{file}",
            get(move |Path((repo, file)): Path<(String, String)>, headers: axum::http::HeaderMap| {
                let gguf = gguf.clone();
                async move {
                    use axum::response::IntoResponse;
                    if repo == "slow-GGUF" {
                        let range = headers.get("range").and_then(|v| v.to_str().ok()).map(str::to_string);
                        SLOW_RANGES.lock().unwrap().push(range);
                        // The first bytes, then nothing: a download to cancel.
                        let first = futures_util::stream::iter(vec![Ok::<_, std::io::Error>(vec![7u8; 4096])]);
                        let body = axum::body::Body::from_stream(first.chain(futures_util::stream::pending()));
                        return ([("content-length", "1000000")], body).into_response();
                    }
                    match file.as_str() {
                        "tokenizer.json" => b"{}".to_vec().into_response(),
                        _ => gguf.into_response(),
                    }
                }
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    port
}

async fn job_until(port: u16, id: &str, done: impl Fn(&Value) -> bool) -> Value {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let (_, jobs) = post(port, "engine:downloads", json!([]), Some(TOKEN)).await;
        if let Some(j) = jobs.as_array().and_then(|a| a.iter().find(|j| j["id"] == id)).filter(|j| done(j)) {
            return j.clone();
        }
        assert!(Instant::now() < deadline, "{id} never got there: {jobs}");
        tokio::time::sleep(POLL).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn downloads_models_itself_and_merges_the_hosts_jobs() {
    let root = std::env::temp_dir().join(format!("nekkod-downloads-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let data = root.join("data");
    let home = root.join("home");
    std::fs::create_dir_all(&data).unwrap();
    // No other apps' folders to seed in this home.
    std::fs::write(data.join("settings.json"), r#"{"engine":{"modelFolders":[]}}"#).unwrap();
    let hf = fake_hugging_face(tiny_gguf("llama", "Tiny")).await;
    let h = home.to_string_lossy().to_string();
    let d = start_with_env(
        &data,
        json!({ "huggingFaceUrl": format!("http://127.0.0.1:{hf}") }),
        &[("HOME", Some(&h)), ("USERPROFILE", Some(&h)), ("OLLAMA_MODELS", None), ("HF_HOME", None)],
    );
    let mut events = ws(d.port, &format!("/api/events?token={TOKEN}"), Some("null")).await.unwrap();

    // One quantization, with its projector and tokenizer, from the catalog.
    let (status, started) =
        post(d.port, "engine:downloadModel", json!(["acme/tiny-GGUF", "Q4_K_M"]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{started}");
    assert_eq!(started["ok"], true, "{started}");
    let id = started["jobId"].as_str().unwrap().to_string();
    assert_eq!(id, "model:acme/tiny-GGUF:Q4_K_M");
    let done =
        job_until(d.port, &id, |j| j["state"] != "queued" && j["state"] != "downloading" && j["state"] != "verifying")
            .await;
    assert_eq!(done["state"], "done", "{done}");
    let weights = data.join("models/chat/acme_tiny-GGUF/tiny-Q4_K_M.gguf");
    assert!(weights.exists(), "{done}");
    assert!(!data.join("models/chat/acme_tiny-GGUF/tiny-Q4_K_M.gguf.part").exists());
    for extra in ["mmproj-F16.gguf", "tokenizer.json"] {
        job_until(d.port, &format!("{id}:{extra}"), |j| j["state"] == "done").await;
        assert!(data.join("models/chat/acme_tiny-GGUF").join(extra).exists(), "{extra}");
    }
    // The UI heard about it.
    let mut heard = false;
    while let Some(ev) = next_json(&mut events, Duration::from_secs(2)).await {
        if ev["channel"] == "downloads:updated"
            && ev["payload"].as_array().is_some_and(|a| a.iter().any(|j| j["id"] == id.as_str()))
        {
            heard = true;
            break;
        }
    }
    assert!(heard, "no downloads:updated event");
    // A finished model turns on autoStart, and the library lists it as a vision model.
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let settings: Value =
            serde_json::from_str(&std::fs::read_to_string(data.join("settings.json")).unwrap()).unwrap();
        if settings["engine"]["autoStart"] == true {
            break;
        }
        assert!(Instant::now() < deadline, "autoStart was never turned on: {settings}");
        tokio::time::sleep(POLL).await;
    }
    let (_, models) = post(d.port, "engine:models", json!([]), Some(TOKEN)).await;
    let row =
        models.as_array().unwrap().iter().find(|m| m["id"] == "chat/acme_tiny-GGUF/tiny-Q4_K_M").cloned().unwrap();
    assert_eq!((row["sourceRepo"].clone(), row["modality"].clone()), (json!("acme/tiny-GGUF"), json!("vision")));

    // Its companions are already there; an image-only call answers null.
    let (_, companions) =
        post(d.port, "engine:downloadCompanions", json!(["chat/acme_tiny-GGUF/tiny-Q4_K_M"]), Some(TOKEN)).await;
    assert_eq!(companions["message"], "Tiny already has every companion file acme/tiny-GGUF ships.", "{companions}");
    let (_, image) =
        post(d.port, "engine:imageCompanions", json!(["chat/acme_tiny-GGUF/tiny-Q4_K_M"]), Some(TOKEN)).await;
    assert_eq!(image, Value::Null);
    let (_, missing) = post(d.port, "engine:downloadImageCompanions", json!(["nope"]), Some(TOKEN)).await;
    assert_eq!(missing, json!({ "ok": false, "message": "That model is not in the library." }));
    let (_, gone) = post(d.port, "engine:downloadModel", json!(["acme/missing-GGUF", "Q4_K_M"]), Some(TOKEN)).await;
    assert_eq!(gone, json!({ "ok": false, "message": "That build is no longer published." }));

    // A model download cancelled midway is discarded: no partial file, and
    // downloading it again starts from byte 0.
    let (_, slow) = post(d.port, "engine:downloadModel", json!(["acme/slow-GGUF", "Q4_K_M"]), Some(TOKEN)).await;
    let slow_id = slow["jobId"].as_str().unwrap().to_string();
    let receiving = job_until(d.port, &slow_id, |j| j["receivedBytes"].as_f64().unwrap_or(0.0) >= 4096.0).await;
    assert_eq!((receiving["state"].clone(), receiving["totalBytes"].clone()), (json!("downloading"), json!(1_000_000)));
    let (_, none) = post(d.port, "engine:cancelDownload", json!([slow_id]), Some(TOKEN)).await;
    assert_eq!(none, Value::Null);
    let cancelled = job_until(d.port, &slow_id, |j| j["state"] == "cancelled").await;
    assert_eq!(cancelled["message"], "Cancelled.");
    let slow_dir = data.join("models/chat/acme_slow-GGUF");
    assert!(!slow_dir.join("slow-Q4_K_M.gguf.part").exists(), "a cancelled model leaves no partial file");
    assert!(!slow_dir.join("slow-Q4_K_M.gguf").exists());
    assert!(!slow_dir.exists(), "nor its emptied folder");
    let (_, rows) = post(d.port, "engine:models", json!([]), Some(TOKEN)).await;
    assert!(!rows.as_array().unwrap().iter().any(|m| m["id"].as_str().unwrap_or("").contains("slow")), "{rows}");
    let (_, again) = post(d.port, "engine:downloadModel", json!(["acme/slow-GGUF", "Q4_K_M"]), Some(TOKEN)).await;
    assert_eq!(again["jobId"], slow_id.as_str(), "{again}");
    job_until(d.port, &slow_id, |j| {
        j["state"] == "downloading" && j["receivedBytes"].as_f64().unwrap_or(0.0) >= 4096.0
    })
    .await;
    assert_eq!(*SLOW_RANGES.lock().unwrap(), vec![None, None], "the second request has no Range: from byte 0");
    post(d.port, "engine:cancelDownload", json!([slow_id]), Some(TOKEN)).await;
    job_until(d.port, &slow_id, |j| j["state"] == "cancelled").await;
    post(d.port, "engine:dismissDownload", json!([slow_id]), Some(TOKEN)).await;

    // A job the host pushed joins the list. The host's queue holds nothing now
    // (the runtime installs are here), so its controls are no-ops.
    let host_job = json!({ "id": "engine:llama:b9999-cuda", "kind": "engine", "label": "llama.cpp", "target": "b9999-cuda", "state": "downloading", "receivedBytes": 1, "startedAt": 9_999_999_999_999u64 });
    let (_, none) = post(d.port, "engine:hostDownloads", json!([[host_job]]), Some(TOKEN)).await;
    assert_eq!(none, Value::Null);
    let (_, jobs) = post(d.port, "engine:downloads", json!([]), Some(TOKEN)).await;
    let ids: Vec<&str> = jobs.as_array().unwrap().iter().map(|j| j["id"].as_str().unwrap()).collect();
    assert_eq!(ids[0], "engine:llama:b9999-cuda", "newest first: {ids:?}");
    assert!(!ids.contains(&slow_id.as_str()), "dismissed: {ids:?}");
    assert!(ids.contains(&id.as_str()));
    post(d.port, "engine:cancelDownload", json!(["engine:llama:b9999-cuda"]), Some(TOKEN)).await;
    post(d.port, "engine:dismissDownload", json!(["engine:llama:b9999-cuda"]), Some(TOKEN)).await;
    drop(events);
    drop(d);
    std::fs::remove_dir_all(root).ok();
}

/// A llama.cpp release archive for this machine's CPU build, made with the
/// system's own tar (bsdtar on Windows and macOS writes zip from the name).
fn engine_archive(dir: &std::path::Path) -> (String, &'static str, Vec<u8>) {
    let (build, name, exe) = if cfg!(windows) {
        ("win-x64-cpu", "llama-b13097-bin-win-cpu-x64.zip", "llama-server.exe")
    } else if cfg!(target_os = "macos") {
        ("macos-arm64-metal", "llama-b13097-bin-macos-arm64.tar.gz", "llama-server")
    } else if cfg!(target_arch = "aarch64") {
        ("linux-arm64-cpu", "llama-b13097-bin-ubuntu-arm64.tar.gz", "llama-server")
    } else {
        ("linux-x64-cpu", "llama-b13097-bin-ubuntu-x64.tar.gz", "llama-server")
    };
    let src = dir.join("archive-src/build/bin");
    std::fs::create_dir_all(&src).unwrap();
    std::fs::write(src.join(exe), "not really llama-server").unwrap();
    let out = dir.join(name);
    let args: Vec<String> = if name.ends_with(".zip") {
        vec![
            "-a".into(),
            "-cf".into(),
            out.to_string_lossy().into(),
            "-C".into(),
            dir.join("archive-src").to_string_lossy().into(),
            "build".into(),
        ]
    } else {
        vec![
            "-czf".into(),
            out.to_string_lossy().into(),
            "-C".into(),
            dir.join("archive-src").to_string_lossy().into(),
            "build".into(),
        ]
    };
    let status = Command::new("tar").args(&args).stdin(Stdio::null()).status().expect("tar runs");
    assert!(status.success(), "tar {args:?}");
    (build.to_string(), name, std::fs::read(out).unwrap())
}

/// A loopback GitHub: the pinned llama.cpp release with one archive.
async fn fake_github(name: &'static str, archive: Vec<u8>) -> u16 {
    fake_github_inner(name, archive, 0).await
}

/// Like `fake_github` but adds `download_delay_ms` latency to the archive
/// download endpoint. Used by probe tests that need to remove the `.probe_fail`
/// marker before the engine install completes and the reprobe fires.
async fn fake_github_slow_archive(name: &'static str, archive: Vec<u8>, download_delay_ms: u64) -> u16 {
    fake_github_inner(name, archive, download_delay_ms).await
}

async fn fake_github_inner(name: &'static str, archive: Vec<u8>, download_delay_ms: u64) -> u16 {
    use axum::routing::get;
    use sha2::Digest;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let digest: String = sha2::Sha256::digest(&archive).iter().map(|b| format!("{b:02x}")).collect();
    let release = json!({
        "tag_name": "b13097",
        "assets": [{ "name": name, "browser_download_url": format!("http://127.0.0.1:{port}/dl/{name}"), "size": archive.len(), "digest": format!("sha256:{digest}") }],
    });
    let app = axum::Router::new()
        .route("/repos/ggml-org/llama.cpp/releases/tags/b13097", get(move || async move { axum::Json(release) }))
        .route(
            &format!("/dl/{name}"),
            get(move || async move {
                if download_delay_ms > 0 {
                    tokio::time::sleep(std::time::Duration::from_millis(download_delay_ms)).await;
                }
                archive
            }),
        );
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    port
}

#[tokio::test(flavor = "multi_thread")]
async fn installs_and_removes_the_engine_itself() {
    let root = std::env::temp_dir().join(format!("nekkod-installs-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let data = root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(data.join("settings.json"), r#"{"engine":{"modelFolders":[]}}"#).unwrap();
    let (build, name, archive) = engine_archive(&root);
    let gh = fake_github(name, archive).await;
    let d = start_with_env(&data, json!({ "githubApiUrl": format!("http://127.0.0.1:{gh}") }), &[]);

    let (_, preview) = post(d.port, "engine:installPreview", json!(["llama", build]), Some(TOKEN)).await;
    assert_eq!(
        (preview["version"].clone(), preview["files"][0]["name"].clone()),
        (json!("b13097"), json!(name)),
        "{preview}"
    );
    let (status, started) = post(d.port, "engine:install", json!([build, "llama"]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{started}");
    assert_eq!(started["message"], "Downloading llama.cpp b13097.", "{started}");
    let job =
        job_until(d.port, started["jobId"].as_str().unwrap(), |j| j["state"] == "done" || j["state"] == "failed").await;
    assert_eq!(job["state"], "done", "{job}");
    let exe = if cfg!(windows) { "llama-server.exe" } else { "llama-server" };
    let bin = data.join("engine").join(&build).join("build/bin").join(exe);
    assert!(bin.exists(), "unpacked: {job}");
    assert!(!data.join("engine").join(&build).join(name).exists(), "the archive is gone once unpacked");
    let record: Value =
        serde_json::from_str(&std::fs::read_to_string(data.join("engine/engine.json")).unwrap()).unwrap();
    assert_eq!((record["buildId"].clone(), record["version"].clone()), (json!(build), json!("b13097")));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&bin).unwrap().permissions().mode() & 0o777, 0o755);
    }

    let (_, detected) = post(d.port, "engine:detect", json!(["llama"]), Some(TOKEN)).await;
    assert_eq!(
        (detected["source"].clone(), detected["version"].clone()),
        (json!("managed"), json!("b13097")),
        "{detected}"
    );
    assert!(
        std::path::Path::new(detected["binPath"].as_str().unwrap())
            .ends_with(std::path::Path::new("build/bin").join(exe))
    );
    let (_, installed) = post(d.port, "engine:installedBin", json!([]), Some(TOKEN)).await;
    assert_eq!(installed, detected["binPath"]);
    let (_, installed) = post(d.port, "engine:installedBin", json!(["llama"]), Some(TOKEN)).await;
    assert_eq!(installed, detected["binPath"]);
    let (_, sd) = post(d.port, "engine:detect", json!(["diffusion"]), Some(TOKEN)).await;
    assert!(sd["available"].is_array(), "{sd}");
    // The tray's question, per runtime: the same answer `detect` gives.
    let (_, sd_bin) = post(d.port, "engine:installedBin", json!(["diffusion"]), Some(TOKEN)).await;
    assert_eq!(sd_bin, sd.get("binPath").cloned().unwrap_or(Value::Null), "{sd}");
    if !cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        let (_, mlx_bin) = post(d.port, "engine:installedBin", json!(["mlx"]), Some(TOKEN)).await;
        assert_eq!(mlx_bin, Value::Null);
    }
    let (_, mlx) = post(d.port, "engine:detect", json!(["mlx"]), Some(TOKEN)).await;
    if !cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        assert_eq!(mlx["reason"], "MLX runs on Apple Silicon Macs only.");
    }

    // The model server is asked whether it runs before files go.
    let (_, removed) = post(d.port, "engine:uninstall", json!(["llama"]), Some(TOKEN)).await;
    assert_eq!(removed, json!({ "ok": true, "message": "Removed the engine." }));
    assert!(!data.join("engine").join(&build).exists() && !data.join("engine/engine.json").exists());
    let (_, again) = post(d.port, "engine:uninstall", json!(["llama"]), Some(TOKEN)).await;
    assert_eq!(again["message"], "No managed engine is installed.");
    drop(d);
    std::fs::remove_dir_all(root).ok();
}

/// The stand-in `llama-server`, built beside this test if `cargo test` did not build examples.
pub(crate) fn fake_llama() -> std::path::PathBuf {
    let exe = format!("fake_llama_server{}", std::env::consts::EXE_SUFFIX);
    let deps = std::env::current_exe().unwrap().parent().unwrap().to_path_buf();
    let path = deps.parent().unwrap().join("examples").join(exe);
    if !path.is_file() {
        let target = deps.parent().unwrap().parent().unwrap();
        let ok = Command::new(env!("CARGO"))
            .args(["build", "-p", "nekkod", "--example", "fake_llama_server"])
            .env("CARGO_TARGET_DIR", target)
            .status()
            .unwrap()
            .success();
        assert!(ok, "the fake llama-server builds");
    }
    path
}

/// The stand-in `llama-tokenize`, built beside this test if `cargo test` did not
/// build examples. Controlled by a `<model>.probe_fail` marker file.
pub(crate) fn fake_llama_tokenize() -> std::path::PathBuf {
    let exe = format!("fake_llama_tokenize{}", std::env::consts::EXE_SUFFIX);
    let deps = std::env::current_exe().unwrap().parent().unwrap().to_path_buf();
    let path = deps.parent().unwrap().join("examples").join(exe);
    if !path.is_file() {
        let target = deps.parent().unwrap().parent().unwrap();
        let ok = Command::new(env!("CARGO"))
            .args(["build", "-p", "nekkod", "--example", "fake_llama_tokenize"])
            .env("CARGO_TARGET_DIR", target)
            .status()
            .unwrap()
            .success();
        assert!(ok, "the fake llama-tokenize builds");
    }
    path
}

/// An engine archive that also contains a fake `llama-tokenize` binary (marker-driven).
/// Returns `(build_id, archive_name, archive_bytes)`.
fn engine_archive_with_tokenize(
    dir: &std::path::Path,
    tokenize_bin: &std::path::Path,
) -> (String, &'static str, Vec<u8>) {
    let (build, name, server_exe, tokenize_exe) = if cfg!(windows) {
        ("win-x64-cpu", "llama-b13097-bin-win-cpu-x64.zip", "llama-server.exe", "llama-tokenize.exe")
    } else if cfg!(target_os = "macos") {
        ("macos-arm64-metal", "llama-b13097-bin-macos-arm64.tar.gz", "llama-server", "llama-tokenize")
    } else if cfg!(target_arch = "aarch64") {
        ("linux-arm64-cpu", "llama-b13097-bin-ubuntu-arm64.tar.gz", "llama-server", "llama-tokenize")
    } else {
        ("linux-x64-cpu", "llama-b13097-bin-ubuntu-x64.tar.gz", "llama-server", "llama-tokenize")
    };
    let src = dir.join("tok-archive-src/build/bin");
    std::fs::create_dir_all(&src).unwrap();
    std::fs::write(src.join(server_exe), "not really llama-server").unwrap();
    std::fs::copy(tokenize_bin, src.join(tokenize_exe)).unwrap();
    let out = dir.join(name);
    let args: Vec<String> = if name.ends_with(".zip") {
        vec![
            "-a".into(),
            "-cf".into(),
            out.to_string_lossy().into(),
            "-C".into(),
            dir.join("tok-archive-src").to_string_lossy().into(),
            "build".into(),
        ]
    } else {
        vec![
            "-czf".into(),
            out.to_string_lossy().into(),
            "-C".into(),
            dir.join("tok-archive-src").to_string_lossy().into(),
            "build".into(),
        ]
    };
    let status = Command::new("tar").args(&args).stdin(Stdio::null()).status().expect("tar runs");
    assert!(status.success(), "tar {args:?}");
    (build.to_string(), name, std::fs::read(out).unwrap())
}

/// Pre-seed a managed engine install with a given version and the fake binaries,
/// without going through the download queue. Returns the `binPath`.
fn seed_managed_engine(
    data_dir: &std::path::Path,
    build_id: &str,
    version: &str,
    server_bin: &std::path::Path,
    tokenize_bin: &std::path::Path,
) -> String {
    let (server_exe, tokenize_exe) =
        if cfg!(windows) { ("llama-server.exe", "llama-tokenize.exe") } else { ("llama-server", "llama-tokenize") };
    let engine_dir = data_dir.join("engine").join(build_id).join("build/bin");
    std::fs::create_dir_all(&engine_dir).unwrap();
    std::fs::copy(server_bin, engine_dir.join(server_exe)).unwrap();
    std::fs::copy(tokenize_bin, engine_dir.join(tokenize_exe)).unwrap();
    let bin_path = engine_dir.join(server_exe).to_string_lossy().into_owned();
    let record = json!({
        "buildId": build_id,
        "version": version,
        "backend": "cpu",
        "binPath": bin_path,
        "installedAt": 0.0,
    });
    let engine_meta = data_dir.join("engine");
    std::fs::create_dir_all(&engine_meta).unwrap();
    std::fs::write(engine_meta.join("engine.json"), serde_json::to_string_pretty(&record).unwrap()).unwrap();
    bin_path
}

/// Engine probe: after a model group downloads, the daemon runs `llama-tokenize`
/// against the first shard, saves the verdict, queues an engine update when the
/// engine is behind the pin, and re-probes after the update clears the block.
///
/// Layout:
/// * Fake HF serves a tiny GGUF (chat modality).
/// * Pre-seeded managed engine at version `b1` (behind the pin `b13097`).
/// * A `<model>.probe_fail` marker makes the fake tokenize exit non-zero initially.
/// * Fake GitHub serves the b13097 archive for the update.
/// * After the engine installs, the marker is removed and the re-probe passes.
#[tokio::test(flavor = "multi_thread")]
async fn probe_saves_verdict_queues_update_in_model_group_and_reprobe_clears_block() {
    let root = std::env::temp_dir().join(format!("nekkod-probe-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let data = root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(data.join("settings.json"), r#"{"engine":{"modelFolders":[]}}"#).unwrap();

    let hf = fake_hugging_face(tiny_gguf("llama", "Tiny")).await;
    let tokenize_bin = fake_llama_tokenize();

    // Build the engine archive that contains the fake llama-tokenize binary.
    let (build_id, archive_name, archive_bytes) = engine_archive_with_tokenize(&root, &tokenize_bin);
    // Use a slow-archive fake GitHub so the engine archive download gives the
    // test 500 ms to remove the .probe_fail marker before the reprobe fires.
    let gh = fake_github_slow_archive(archive_name, archive_bytes, 500).await;

    // Pre-seed the managed engine at version b1 (behind the pin b13097).
    // The probe will fire after the model downloads and find this engine.
    let fake_server = root.join(format!("fake-server{}", std::env::consts::EXE_SUFFIX));
    std::fs::write(&fake_server, b"not really llama-server").unwrap();
    seed_managed_engine(&data, &build_id, "b1", &fake_server, &tokenize_bin);

    let home = root.join("home");
    let h = home.to_string_lossy().to_string();
    let d = start_with_env(
        &data,
        json!({
            "huggingFaceUrl": format!("http://127.0.0.1:{hf}"),
            "githubApiUrl": format!("http://127.0.0.1:{gh}"),
        }),
        &[("HOME", Some(&h)), ("USERPROFILE", Some(&h)), ("OLLAMA_MODELS", None), ("HF_HOME", None)],
    );

    // Pre-create the marker BEFORE starting the download so the probe, which fires
    // as soon as all group jobs complete, always sees it.  Writing it after the
    // downloads finish races the probe fire point and makes the test non-deterministic.
    let model_path = data.join("models/chat/acme_tiny-GGUF/tiny-Q4_K_M.gguf");
    let marker_path = data.join("models/chat/acme_tiny-GGUF/tiny-Q4_K_M.gguf.probe_fail");
    std::fs::create_dir_all(model_path.parent().unwrap()).unwrap();
    std::fs::write(&marker_path, "unknown pre-tokenizer type: 'qwen4'").unwrap();

    // Download the model.
    let (status, started) =
        post(d.port, "engine:downloadModel", json!(["acme/tiny-GGUF", "Q4_K_M"]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{started}");
    assert_eq!(started["ok"], true, "{started}");
    let model_id_job = started["jobId"].as_str().unwrap().to_string();
    // e.g. "model:acme/tiny-GGUF:Q4_K_M"
    let group_id = model_id_job.clone();

    // Wait for the main model shard to land (it will trigger probe_model_group).
    let done = job_until(d.port, &model_id_job, |j| {
        j["state"] != "queued" && j["state"] != "downloading" && j["state"] != "verifying"
    })
    .await;
    assert_eq!(done["state"], "done", "model shard: {done}");

    // Wait for all companion jobs to finish too (probe fires when all are done).
    for extra in ["mmproj-F16.gguf", "tokenizer.json"] {
        job_until(d.port, &format!("{model_id_job}:{extra}"), |j| j["state"] == "done").await;
    }

    let library_path = data.join("models/library.json");
    let lib_model_id = "chat/acme_tiny-GGUF/tiny-Q4_K_M";

    // --- Step 1: wait for the engine update job to appear. ---
    // Its presence proves the initial probe ran and found verdict=false.
    // We check the job BEFORE reading the verdict because we need to know the
    // archive is still downloading (fake_github_slow_archive adds 500 ms) before
    // we safely read the initial "b1" verdict from library.json.
    let engine_job_id = format!("engine:llama:{build_id}");
    let engine_job = {
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            assert!(Instant::now() < deadline, "engine update job never appeared");
            tokio::time::sleep(Duration::from_millis(100)).await;
            let (_, jobs) = post(d.port, "engine:downloads", json!([]), Some(TOKEN)).await;
            if let Some(j) = jobs.as_array().and_then(|a| a.iter().find(|j| j["id"] == engine_job_id)) {
                break j.clone();
            }
        }
    };
    // The job must carry the model's group so it appears in the same download group.
    assert_eq!(
        engine_job["group"].as_str(),
        Some(group_id.as_str()),
        "engine update must be in the model's group: {engine_job}"
    );

    // --- Step 2: read and assert the initial verdict. ---
    // The engine archive download is still in-flight (500 ms delay), so the
    // reprobe cannot have run yet.  library.json therefore holds the initial
    // "b1" verdict written by probe_model_group.
    let verdict = {
        let raw = std::fs::read_to_string(&library_path).expect("library.json must exist");
        let lib = serde_json::from_str::<Value>(&raw).expect("library.json must be valid JSON");
        lib["models"][lib_model_id]["engineReads"].clone()
    };
    assert_eq!(verdict["ok"], false, "probe must have failed: {verdict}");
    assert_eq!(verdict["version"].as_str(), Some("b1"), "verdict version: {verdict}");
    assert!(!verdict["reason"].as_str().unwrap_or_default().is_empty(), "reason must not be empty: {verdict}");

    // --- Step 3: remove marker before the engine install completes. ---
    // The archive download has a 500 ms artificial delay; we are well within
    // that window, so the reprobe fires AFTER the marker is gone.
    let _ = std::fs::remove_file(&marker_path);

    // Wait for the engine install to complete.
    job_until(d.port, &engine_job_id, |j| j["state"] == "done" || j["state"] == "failed").await;

    // Poll for engineReads.ok=true (reprobe after engine install cleared the block).
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        assert!(Instant::now() < deadline, "engineReads never updated to ok=true after reprobe");
        tokio::time::sleep(Duration::from_millis(200)).await;
        let Ok(raw) = std::fs::read_to_string(&library_path) else { continue };
        let Ok(lib) = serde_json::from_str::<Value>(&raw) else { continue };
        let reads = &lib["models"][lib_model_id]["engineReads"];
        if reads["ok"] == true {
            // Verdict was updated with the new engine version (b13097).
            assert_ne!(reads["version"].as_str(), Some("b1"), "re-probe must use new engine version");
            break;
        }
    }

    drop(d);
    let _ = std::fs::remove_file(&model_path);
    std::fs::remove_dir_all(root).ok();
}

/// A GitHub that serves the pinned b13097 release (via `/releases/tags/b13097`)
/// and a release list whose newest usable build is b13100.  Both archives may use the
/// same bytes; the job id embeds the build_id, so the same directory is reused.
async fn fake_github_with_latest(
    pin_name: &'static str,
    pin_bytes: Vec<u8>,
    latest_name: &'static str,
    latest_bytes: Vec<u8>,
) -> u16 {
    use axum::routing::get;
    use sha2::Digest;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();

    let pin_digest: String = sha2::Sha256::digest(&pin_bytes).iter().map(|b| format!("{b:02x}")).collect();
    let latest_digest: String = sha2::Sha256::digest(&latest_bytes).iter().map(|b| format!("{b:02x}")).collect();

    let pin_release = json!({
        "tag_name": "b13097",
        "assets": [{
            "name": pin_name,
            "browser_download_url": format!("http://127.0.0.1:{port}/dl/{pin_name}"),
            "size": pin_bytes.len(),
            "digest": format!("sha256:{pin_digest}"),
        }],
    });
    let latest_release = json!({
        "tag_name": "b13100",
        "assets": [{
            "name": latest_name,
            "browser_download_url": format!("http://127.0.0.1:{port}/dl/{latest_name}"),
            "size": latest_bytes.len(),
            "digest": format!("sha256:{latest_digest}"),
        }],
    });
    // The list as GitHub orders it, newest first, with what must be passed over:
    // a non-build tag (llama.cpp's `releases/latest` has returned `v1.1.1`) and a
    // pre-release, both newer than b13100 and both carrying the asset.
    let decoy = |tag: &str, prerelease: bool| {
        let mut r = latest_release.clone();
        r["tag_name"] = json!(tag);
        r["prerelease"] = json!(prerelease);
        r
    };
    let list = json!([decoy("v1.1.1", false), decoy("b13200", true), latest_release, pin_release.clone()]);
    let app = axum::Router::new()
        .route("/repos/ggml-org/llama.cpp/releases/tags/b13097", get(move || async move { axum::Json(pin_release) }))
        .route("/repos/ggml-org/llama.cpp/releases", get(move || async move { axum::Json(list) }))
        .route(&format!("/dl/{pin_name}"), get(move || async move { pin_bytes }))
        .route(&format!("/dl/{latest_name}"), get(move || async move { latest_bytes }));
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    port
}

/// Returns the archive file name for the latest (b13100) release on this platform,
/// using the same CPU-only build variant as `engine_archive_with_tokenize`.
fn latest_archive_name() -> &'static str {
    if cfg!(windows) {
        "llama-b13100-bin-win-cpu-x64.zip"
    } else if cfg!(target_os = "macos") {
        "llama-b13100-bin-macos-arm64.tar.gz"
    } else if cfg!(target_arch = "aarch64") {
        "llama-b13100-bin-ubuntu-arm64.tar.gz"
    } else {
        "llama-b13100-bin-ubuntu-x64.tar.gz"
    }
}

/// `engine:installLatest` (at-pin flow): when a model is at the pinned engine and
/// the probe finds an incompatibility, the daemon does NOT auto-update (the engine is
/// current), but the UI offers "Get newest llama.cpp".  Calling `engine:installLatest`
/// fetches `/releases/latest`, installs the newer engine (b13100), and the reprobe
/// that follows clears the block.
///
/// Layout:
/// * Fake HF serves a tiny GGUF (chat modality).
/// * Pre-seeded managed engine at version `b13097` (at the pin; no auto-update).
/// * Fake GitHub serves b13097 (pin) + b13100 (latest).
/// * Initial probe fires after model downloads, finds the .probe_fail marker,
///   saves `{version:"b13097",ok:false}`.  No engine update job is queued.
/// * `engine:installLatest` is called.  b13100 installs and the reprobe clears.
#[tokio::test(flavor = "multi_thread")]
async fn install_tag_latest_clears_at_pin_block() {
    let root = std::env::temp_dir().join(format!("nekkod-atpin-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let data = root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(data.join("settings.json"), r#"{"engine":{"modelFolders":[]}}"#).unwrap();

    let hf = fake_hugging_face(tiny_gguf("llama", "Tiny")).await;
    let tokenize_bin = fake_llama_tokenize();

    // Build an archive for the pin (b13097) and reuse its bytes for the latest (b13100).
    let (build_id, pin_archive_name, pin_archive_bytes) = engine_archive_with_tokenize(&root, &tokenize_bin);
    let latest_name = latest_archive_name();
    let latest_bytes = pin_archive_bytes.clone(); // same fake binary, different release tag

    let gh = fake_github_with_latest(pin_archive_name, pin_archive_bytes, latest_name, latest_bytes).await;

    // Pre-seed the managed engine at version b13097 (at the pin).
    let fake_server = root.join(format!("fake-server{}", std::env::consts::EXE_SUFFIX));
    std::fs::write(&fake_server, b"not really llama-server").unwrap();
    seed_managed_engine(&data, &build_id, "b13097", &fake_server, &tokenize_bin);

    let home = root.join("home");
    let h = home.to_string_lossy().to_string();
    let d = start_with_env(
        &data,
        json!({
            "huggingFaceUrl": format!("http://127.0.0.1:{hf}"),
            "githubApiUrl": format!("http://127.0.0.1:{gh}"),
        }),
        &[("HOME", Some(&h)), ("USERPROFILE", Some(&h)), ("OLLAMA_MODELS", None), ("HF_HOME", None)],
    );

    // Pre-create the probe_fail marker so the initial probe reports ok=false.
    let model_path = data.join("models/chat/acme_tiny-GGUF/tiny-Q4_K_M.gguf");
    let marker_path = data.join("models/chat/acme_tiny-GGUF/tiny-Q4_K_M.gguf.probe_fail");
    std::fs::create_dir_all(model_path.parent().unwrap()).unwrap();
    std::fs::write(&marker_path, "unknown pre-tokenizer type: 'qwen4'").unwrap();

    // Download the model; probe fires when all jobs complete.
    let (status, started) =
        post(d.port, "engine:downloadModel", json!(["acme/tiny-GGUF", "Q4_K_M"]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{started}");
    assert_eq!(started["ok"], true, "{started}");
    let model_id_job = started["jobId"].as_str().unwrap().to_string();

    let done = job_until(d.port, &model_id_job, |j| {
        j["state"] != "queued" && j["state"] != "downloading" && j["state"] != "verifying"
    })
    .await;
    assert_eq!(done["state"], "done", "model shard: {done}");
    for extra in ["mmproj-F16.gguf", "tokenizer.json"] {
        job_until(d.port, &format!("{model_id_job}:{extra}"), |j| j["state"] == "done").await;
    }

    // Poll for the initial verdict: probe ran on b13097 engine and found it failing.
    let library_path = data.join("models/library.json");
    let lib_model_id = "chat/acme_tiny-GGUF/tiny-Q4_K_M";
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        assert!(Instant::now() < deadline, "initial engineReads never appeared");
        tokio::time::sleep(Duration::from_millis(200)).await;
        let Ok(raw) = std::fs::read_to_string(&library_path) else { continue };
        let Ok(lib) = serde_json::from_str::<Value>(&raw) else { continue };
        if let Some(reads) = lib["models"][lib_model_id].get("engineReads")
            && reads["version"] == "b13097"
            && reads["ok"] == false
        {
            break;
        }
    }

    // At-pin: no engine update job should have been queued automatically.
    let (_, jobs) = post(d.port, "engine:downloads", json!([]), Some(TOKEN)).await;
    let engine_job_id = format!("engine:llama:{build_id}");
    assert!(
        !jobs.as_array().is_some_and(|a| a.iter().any(|j| j["id"] == engine_job_id)),
        "at-pin: engine update must NOT be auto-queued: {jobs}"
    );

    // Remove the marker so the reprobe after engine:installLatest succeeds.
    let _ = std::fs::remove_file(&marker_path);

    // Call engine:installLatest: past the v1.1.1 and pre-release decoys, it installs b13100.
    let (status, res) = post(d.port, "engine:installLatest", json!(["llama"]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{res}");
    assert_eq!(res["ok"], true, "engine:installLatest: {res}");
    let install_job_id = res["jobId"].as_str().expect("jobId in response").to_string();
    assert!(install_job_id.starts_with("engine:llama:"), "unexpected job id: {install_job_id}");

    // Wait for the install job to complete.
    let install_job = job_until(d.port, &install_job_id, |j| j["state"] == "done" || j["state"] == "failed").await;
    assert_eq!(install_job["state"], "done", "engine install failed: {install_job}");

    // Assert engine.json recorded the new tag.
    let record: Value =
        serde_json::from_str(&std::fs::read_to_string(data.join("engine/engine.json")).unwrap()).unwrap();
    assert_eq!(record["version"], json!("b13100"), "engine.json must record the latest tag: {record}");

    // Poll for ok=true from the reprobe that runs after the engine install.
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        assert!(Instant::now() < deadline, "engineReads never updated to ok=true after reprobe");
        tokio::time::sleep(Duration::from_millis(200)).await;
        let Ok(raw) = std::fs::read_to_string(&library_path) else { continue };
        let Ok(lib) = serde_json::from_str::<Value>(&raw) else { continue };
        let reads = &lib["models"][lib_model_id]["engineReads"];
        if reads["ok"] == true {
            assert_eq!(reads["version"].as_str(), Some("b13100"), "reprobe must use new engine version: {reads}");
            break;
        }
    }

    drop(d);
    let _ = std::fs::remove_file(&model_path);
    std::fs::remove_dir_all(root).ok();
}

/// The Engines block's rows come with the status: every engine is listed, the
/// installed one is in use, and a choice is saved with the server's settings.
#[tokio::test(flavor = "multi_thread")]
async fn status_lists_the_engines_and_keeps_the_chosen_one() {
    let root = std::env::temp_dir().join(format!("nekkod-engines-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let data = root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(
        data.join("settings.json"),
        json!({ "engineBinPath": fake_llama(), "engine": { "port": free_port(), "modelFolders": [] } }).to_string(),
    )
    .unwrap();
    let d = start_with_env(&data, json!({}), &[]);

    let (status, s) = post(d.port, "engine:status", json!([]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{s}");
    let rows = s["engines"].as_array().unwrap();
    let mut ids: Vec<&str> = rows.iter().map(|r| r["id"].as_str().unwrap()).collect();
    ids.sort_unstable();
    assert_eq!(ids, ["airllm", "basalt", "bloomery", "flyx", "llama", "mlx", "omlx", "squid5090"], "{s}");
    let row = |id: &str| rows.iter().find(|r| r["id"] == id).unwrap();
    assert_eq!(
        (row("llama")["state"].clone(), row("llama")["installed"].clone(), row("llama")["source"].clone()),
        (json!("usable"), json!(true), json!("external")),
        "{s}"
    );
    // Whatever this machine is, an engine it cannot run or Nekko cannot start says why.
    for r in rows.iter().filter(|r| r["state"] != "usable") {
        assert!(r["reason"].as_str().is_some_and(|w| !w.is_empty()), "{r}");
        assert!(r.get("inUse").is_none() && r.get("labels").is_none(), "{r}");
    }
    assert_eq!(rows.iter().filter(|r| r["inUse"] == true).count(), 1, "{s}");
    // Basalt is a managed engine on an RTX 50 series card and says why not elsewhere. It is never ranked,
    // so it is never labelled and never in use unless the person chose it.
    let basalt = row("basalt");
    if basalt["state"] == "usable" {
        assert_eq!((basalt["runtime"].clone(), basalt["installed"].clone()), (json!("basalt"), json!(null)), "{s}");
        assert!(basalt.get("labels").is_none() && basalt.get("inUse").is_none(), "{basalt}");
        assert!(s["basaltInstall"]["available"].as_array().is_some_and(|a| !a.is_empty()), "{s}");
    } else {
        assert_eq!(basalt["reason"], "NVIDIA RTX 50 series only", "{basalt}");
    }
    assert!(s.get("basaltInstall").is_some(), "{s}");

    let (_, saved) = post(d.port, "engine:settings", json!([{ "chatEngine": "llama" }]), Some(TOKEN)).await;
    assert_eq!(saved["chatEngine"], "llama", "{saved}");
    let (_, s) = post(d.port, "engine:status", json!([]), Some(TOKEN)).await;
    assert_eq!(s["settings"]["chatEngine"], "llama");
    assert_eq!(s["engines"].as_array().unwrap().iter().find(|r| r["inUse"] == true).unwrap()["id"], "llama", "{s}");
    drop(d);
    std::fs::remove_dir_all(root).ok();
}

#[tokio::test(flavor = "multi_thread")]
async fn runs_the_model_server_itself() {
    let root = std::env::temp_dir().join(format!("nekkod-server-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let data = root.join("data");
    let model = data.join("models/chat/acme_tiny-gguf/tiny-q4_k_m.gguf");
    std::fs::create_dir_all(model.parent().unwrap()).unwrap();
    std::fs::write(&model, tiny_gguf("llama", "Tiny")).unwrap();
    let other = data.join("models/chat/acme_other-gguf/other-q4_k_m.gguf");
    std::fs::create_dir_all(other.parent().unwrap()).unwrap();
    std::fs::write(&other, tiny_gguf("qwen2", "Other")).unwrap();
    let sighted = data.join("models/acme_sees-GGUF/sees-q4_k_m.gguf");
    std::fs::create_dir_all(sighted.parent().unwrap()).unwrap();
    std::fs::write(&sighted, tiny_gguf("qwen35", "Sees")).unwrap();
    let port = free_port();
    let settings = json!({
        "engineBinPath": fake_llama(),
        "engine": { "port": port, "modelFolders": [], "maxLoaded": 1 },
    });
    std::fs::write(data.join("settings.json"), settings.to_string()).unwrap();
    let d = start_with_env(&data, json!({}), &[]);

    let (status, s) = post(d.port, "engine:status", json!([]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{s}");
    assert_eq!(
        (s["running"].clone(), s["install"]["source"].clone(), s["install"]["version"].clone()),
        (json!(false), json!("external"), json!("b4242"))
    );
    assert_eq!(s["port"], port);

    // Start: the daemon listens, and a provider entry points at the engine.
    let (_, started) = post(d.port, "engine:start", json!([]), Some(TOKEN)).await;
    assert_eq!(started, json!({ "ok": true, "message": format!("The engine is serving on port {port}.") }));
    let saved: Value = serde_json::from_str(&std::fs::read_to_string(data.join("settings.json")).unwrap()).unwrap();
    let provider = saved["providers"].as_array().unwrap().iter().find(|p| p["kind"] == "llamacpp").cloned().unwrap();
    assert_eq!(
        (provider["id"].clone(), provider["baseUrl"].clone()),
        (json!("nekko-engine"), json!(format!("http://127.0.0.1:{port}/v1")))
    );

    // A vision model without its projector says it is one file short; a text model does not.
    let (_, listed) = post(d.port, "models:list", json!(["nekko-engine"]), Some(TOKEN)).await;
    let details = |id: &str| listed.as_array().unwrap().iter().find(|m| m["id"] == id).unwrap()["details"].clone();
    let sees = details("acme_sees-GGUF/sees-q4_k_m");
    assert_eq!((sees["inputModalities"].clone(), sees["visionFile"].clone()), (json!("text"), json!("missing")));
    assert_eq!(details("chat/acme_other-gguf/other-q4_k_m")["visionFile"], Value::Null);

    // A load through the daemon's own policy, with the flags the binary knows.
    let id = "chat/acme_tiny-gguf/tiny-q4_k_m";
    let (_, loaded) = post(d.port, "engine:load", json!([id, { "contextTokens": 4096 }]), Some(TOKEN)).await;
    assert_eq!(loaded, json!({ "ok": true, "message": format!("Loaded {id}.") }), "{loaded}");
    let (_, s) = post(d.port, "engine:status", json!([]), Some(TOKEN)).await;
    assert_eq!(s["running"], true);
    assert_eq!(s["resident"][0]["id"], id);
    assert_eq!(s["resident"][0]["contextLength"], 4096);
    assert!(
        s["log"].as_array().unwrap().iter().any(|l| l
            .as_str()
            .unwrap()
            .ends_with(&format!("Loaded {id} on port {}.", ""))
            || l.as_str().unwrap().contains(&format!("Loaded {id} on port"))),
        "{s}"
    );
    let (_, models) = post(d.port, "engine:models", json!([]), Some(TOKEN)).await;
    let row = models.as_array().unwrap().iter().find(|m| m["id"] == id).cloned().unwrap();
    assert_eq!(row["loaded"], true);

    // The router serves it, and loads another on demand (evicting the first: one resident).
    let http = reqwest::Client::new();
    let list: Value =
        http.get(format!("http://127.0.0.1:{port}/v1/models")).send().await.unwrap().json().await.unwrap();
    let states: Vec<(Value, Value)> =
        list["data"].as_array().unwrap().iter().map(|m| (m["id"].clone(), m["state"].clone())).collect();
    assert!(states.contains(&(json!(id), json!("loaded"))), "{list}");
    let reply: Value = http
        .post(format!("http://127.0.0.1:{port}/v1/chat/completions"))
        .json(&json!({ "model": id, "messages": [{ "role": "user", "content": "hi" }] }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let said = reply["choices"][0]["message"]["content"].as_str().unwrap().to_string();
    assert!(
        said.contains("--ctx-size 4096") && said.contains("--cache-reuse 256") && said.contains("--spec-default"),
        "{said}"
    );
    assert!(!said.contains("--cache-ram"), "a flag the binary does not list is left out: {said}");
    let other_id = "chat/acme_other-gguf/other-q4_k_m";
    let reply: Value = http
        .post(format!("http://127.0.0.1:{port}/v1/chat/completions"))
        .json(&json!({ "model": other_id, "messages": [] }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(reply["model"], other_id, "{reply}");
    let (_, s) = post(d.port, "engine:status", json!([]), Some(TOKEN)).await;
    let resident: Vec<Value> = s["resident"].as_array().unwrap().iter().map(|r| r["id"].clone()).collect();
    assert_eq!(resident, [json!(other_id)], "{s}");

    // Residency and endpoint settings.
    let (_, ttl) = post(d.port, "engine:residentTtl", json!([other_id, 120]), Some(TOKEN)).await;
    assert_eq!(ttl, json!({ "ok": true, "message": format!("{other_id} now unloads after 120s idle.") }));
    let (_, next) = post(d.port, "engine:settings", json!([{ "apiKey": "sekret" }]), Some(TOKEN)).await;
    assert_eq!((next["apiKey"].clone(), next["port"].clone()), (json!("sekret"), json!(port)));
    let refused = http.get(format!("http://127.0.0.1:{port}/v1/models")).send().await.unwrap().status().as_u16();
    assert_eq!(refused, 401, "the listener was re-served with the key");
    let allowed = http
        .get(format!("http://127.0.0.1:{port}/v1/models"))
        .bearer_auth("sekret")
        .send()
        .await
        .unwrap()
        .status()
        .as_u16();
    assert_eq!(allowed, 200);
    let (_, image) = post(
        d.port,
        "engine:generateImage",
        json!([{ "modelId": other_id, "prompt": "x", "width": 100, "height": 512 }]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(
        image["error"],
        "Use a prompt, dimensions from 256 to 2048 in multiples of 64, 1 to 100 steps and CFG from 0 to 30.",
        "{image}"
    );
    let (_, image) = post(
        d.port,
        "engine:generateImage",
        json!([{ "modelId": other_id, "prompt": "x", "width": 512, "height": 512 }]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(image["error"], "Choose an image-generation model.", "{image}");

    let (_, unloaded) = post(d.port, "engine:unload", json!([other_id]), Some(TOKEN)).await;
    assert_eq!(unloaded["ok"], true);
    let (_, stopped) = post(d.port, "engine:stop", json!([]), Some(TOKEN)).await;
    assert_eq!(stopped, json!({ "ok": true, "message": "Stopped the engine." }));
    let (_, s) = post(d.port, "engine:status", json!([]), Some(TOKEN)).await;
    assert_eq!((s["running"].clone(), s["resident"].clone()), (json!(false), json!([])));
    assert!(http.get(format!("http://127.0.0.1:{port}/v1/models")).send().await.is_err(), "the listener is closed");
    drop(d);
    std::fs::remove_dir_all(root).ok();
}

/// The stand-in `sd-server`, built beside this test if `cargo test` did not build examples.
/// A chat's agent starts a clip (`generate_video`): the call returns at once,
/// the clip is made through the media queue and kept beside the chat, and its
/// `clip` watch holds the news that wakes the chat.
#[tokio::test(flavor = "multi_thread")]
async fn a_chats_agent_starts_a_clip_and_its_watch_gets_the_news() {
    let data = std::env::temp_dir().join(format!("nekkod-clip-tool-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let model = data.join("models/image/QuantStack_Wan2.2-TI2V-5B-GGUF/Wan2.2-TI2V-5B-Q4_K_M.gguf");
    std::fs::create_dir_all(model.parent().unwrap()).unwrap();
    std::fs::write(&model, tiny_gguf("wan2", "Wan2.2 TI2V 5B")).unwrap();
    let shared = data.join("models/.companions/image");
    std::fs::create_dir_all(&shared).unwrap();
    for f in ["vae-wan2.2.safetensors", "t5xxl-umt5-xxl-q8_0.gguf"] {
        std::fs::write(shared.join(f), "x").unwrap();
    }
    let sd_dir = data.join("engine/diffusion");
    std::fs::create_dir_all(&sd_dir).unwrap();
    std::fs::write(
        sd_dir.join("engine.json"),
        json!({ "buildId": "fake", "binPath": fake_sd(), "version": "fake" }).to_string(),
    )
    .unwrap();
    std::fs::write(
        data.join("settings.json"),
        json!({ "engineBinPath": fake_llama(), "engine": { "port": free_port(), "modelFolders": [] } }).to_string(),
    )
    .unwrap();
    let workspace = data.join("project");
    std::fs::create_dir_all(&workspace).unwrap();
    let chat = json!({ "id": "s_film", "title": "New chat", "toolApproach": "list", "workspaceId": "w1", "messages": [], "createdAt": 1, "updatedAt": 1 });
    std::fs::write(data.join("sessions/s_film.json"), chat.to_string()).unwrap();
    let d = start_with_env(&data, json!({}), &[]);
    let events = record_events(d.port);
    boot_settled(&data);
    let rig = TurnRig { data: data.clone(), workspace: workspace.clone(), d, events };

    let script = vec![
        call_tool("c_clip", "generate_video", json!({ "prompt": "waves rolling in", "path": "media/waves.webp" })),
        say_text("started it"),
    ];
    let model = scripted_model(script).await;
    let spec = turn_spec(&rig, &model, "turn_film", "s_film", json!({ "text": "Make a clip of the sea" }));
    let (status, body) = post(rig.d.port, "chat:turn", json!([spec]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let (_, end) = turn_record(&rig, "turn_film", "s_film").await;
    assert_eq!(end["stop"], "complete", "{end}");

    let first = model.requests.lock().unwrap()[0].clone();
    let tools: Vec<String> = first["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["function"]["name"].as_str().unwrap().to_string())
        .collect();
    assert!(tools.contains(&"generate_video".to_string()), "{tools:?}");
    assert!(!tools.contains(&"generate_image".to_string()), "a video model is not a picture model: {tools:?}");

    // The call answered before the clip existed.
    let saved = saved_session(&rig, "s_film");
    let result = saved["messages"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["toolResult"]["toolCallId"] == "c_clip")
        .map(|m| m["toolResult"].clone())
        .expect("the clip tool's result");
    let output = result["output"].as_str().unwrap();
    assert!(output.starts_with("Started a 832x480 clip with "), "{output}");
    assert!(output.contains("wakes this chat"), "{output}");

    // The clip lands beside the chat and in the project, and its watch holds the news.
    let news = until("the clip watch's news", Duration::from_secs(60), || {
        let path = data.join("agent-watches.json");
        async move {
            let all: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(&path).ok()?).ok()?;
            let w = all.iter().find(|w| w["kind"] == "clip" && w["sessionId"] == "s_film")?.clone();
            let text = w["pending"]
                .as_str()
                .map(str::to_string)
                .or_else(|| (w["status"] != "active").then(|| w.to_string()))?;
            Some(text)
        }
    })
    .await;
    assert!(news.starts_with("The clip is ready (Wan2.2 TI2V 5B, 832x480): "), "{news}");
    // A native path: `media\waves.webp` on Windows.
    assert!(news.replace('\\', "/").contains("media/waves.webp"), "{news}");
    let kept: Vec<_> = std::fs::read_dir(data.join("agent-pictures/s_film")).unwrap().collect();
    assert_eq!(kept.len(), 1);
    assert!(workspace.join("media/waves.webp").is_file());
    post(rig.d.port, "engine:stop", json!([]), Some(TOKEN)).await;
}

/// A stand-in OpenRouter: one picture model priced per picture, and the
/// requests it got, so a test sees the key and body that reached it.
pub(crate) async fn fake_openrouter(seen: std::sync::Arc<std::sync::Mutex<Vec<Value>>>) -> u16 {
    use axum::extract::Path;
    use axum::http::HeaderMap;
    use axum::routing::{get, post};
    let models = json!({ "data": [{ "id": "acme/pic", "name": "Acme Pic",
        "architecture": { "input_modalities": ["text", "image"], "output_modalities": ["image"] } }] });
    let endpoints = json!({ "data": { "endpoints": [{ "pricing": [{ "billable": "output_image", "unit": "image", "cost_usd": 0.03 }] }] } });
    let app = axum::Router::new()
        .route("/api/v1/images/models", get(move || async move { axum::Json(models) }))
        .route(
            "/api/v1/images/models/{*rest}",
            get(move |Path(rest): Path<String>| {
                let endpoints = endpoints.clone();
                async move { if rest == "acme/pic/endpoints" { axum::Json(endpoints) } else { axum::Json(json!({})) } }
            }),
        )
        .route(
            "/api/v1/images",
            post(move |headers: HeaderMap, axum::Json(body): axum::Json<Value>| {
                let seen = seen.clone();
                async move {
                    let auth = headers.get("authorization").and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
                    seen.lock().unwrap().push(json!({ "auth": auth, "body": body }));
                    axum::Json(json!({ "data": [{ "b64_json": "UElD", "media_type": "image/png" }], "usage": { "cost": 0.031 } }))
                }
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    port
}

/// A paid cloud picture through the user's OpenRouter provider: asked for with
/// its price even in YOLO, made with the user's key, its cost recorded, and a
/// second picture within the chat's allowance not asked again.
#[tokio::test(flavor = "multi_thread")]
async fn a_paid_cloud_picture_asks_with_its_price_even_in_yolo() {
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let or_port = fake_openrouter(seen.clone()).await;
    let chat = json!({ "id": "s_cloud", "title": "New chat", "workspaceId": "w1", "mode": "yolo", "messages": [], "createdAt": 1, "updatedAt": 1 });
    let rig = turn_rig("cloud-picture", chat);
    let openrouter = json!({ "id": "p_or", "kind": "openrouter", "label": "OpenRouter", "enabled": true,
        "baseUrl": format!("http://127.0.0.1:{or_port}/api/v1"), "apiKey": "sk-or-test" });
    let model = scripted_model(vec![
        call_tool("c_pic1", "generate_image", json!({ "prompt": "a red kite", "model": "openrouter:p_or:acme/pic" })),
        call_tool("c_pic2", "generate_image", json!({ "prompt": "a blue kite", "model": "openrouter:p_or:acme/pic" })),
        say_text("made them"),
    ])
    .await;
    let mut spec = turn_spec(&rig, &model, "turn_cloud", "s_cloud", json!({ "text": "Two kites" }));
    let scripted = spec["settings"]["providers"][0].clone();
    write_settings(&rig, json!({ "providers": [scripted.clone(), openrouter.clone()] })).await;
    spec["settings"]["providers"] = json!([scripted, openrouter]);
    let (status, body) = post(rig.d.port, "chat:turn", json!([spec]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");

    // YOLO does not wave a charge through: the first picture asks, with its price.
    let asked = wait_pending(rig.d.port, "s_cloud", "approval", "c_pic1").await;
    let reason = asked["reason"].as_str().unwrap_or_default();
    assert!(reason.contains("Make 1 picture with Acme Pic through OpenRouter for $0.030"), "{reason}");
    assert!(reason.contains("up to $1.00"), "{reason}");
    let (status, body) = post(rig.d.port, "tool:approve", json!(["s_cloud", "c_pic1", true]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let (_, end) = turn_record(&rig, "turn_cloud", "s_cloud").await;
    assert_eq!(end["stop"], "complete", "{end}");

    let saved = saved_session(&rig, "s_cloud");
    let result = |id: &str| {
        saved["messages"].as_array().unwrap().iter().find(|m| m["toolResult"]["toolCallId"] == id).unwrap()["toolResult"].clone()
    };
    for id in ["c_pic1", "c_pic2"] {
        let r = result(id);
        assert!(
            r["output"]
                .as_str()
                .unwrap()
                .starts_with("Made the picture with Acme Pic through OpenRouter (cost $0.031)."),
            "{r}"
        );
        assert_eq!(r["images"][0], "data:image/png;base64,UElD");
    }
    // The second, within the allowance, did not ask; both were charged and counted.
    assert_eq!(saved["pictureSpend"]["allowedUsd"], 1.0);
    assert!((saved["pictureSpend"]["spentUsd"].as_f64().unwrap() - 0.062).abs() < 1e-9, "{}", saved["pictureSpend"]);
    let calls = seen.lock().unwrap().clone();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0]["auth"], "Bearer sk-or-test");
    assert_eq!((calls[0]["body"]["model"].clone(), calls[0]["body"]["n"].clone()), (json!("acme/pic"), json!(1)));
    assert_eq!(calls[0]["body"]["aspect_ratio"], "1:1");
    let usage = std::fs::read_to_string(rig.data.join("usage.jsonl")).unwrap_or_default();
    let pictures = usage.lines().filter(|l| l.contains("\"kind\":\"picture\"")).count();
    assert_eq!(pictures, 2, "{usage}");
}

/// A stand-in OpenRouter for clips: Veo 3.1 priced per second, a job that is
/// done at the first look, and the bodies it was sent.
async fn fake_openrouter_video(seen: std::sync::Arc<std::sync::Mutex<Vec<Value>>>) -> u16 {
    use axum::routing::{get, post};
    let models = json!({ "data": [{ "id": "google/veo-3.1", "name": "Veo 3.1", "supported_durations": [4, 6, 8],
        "supported_resolutions": ["720p", "1080p"], "supported_frame_images": ["first_frame"], "generate_audio": true,
        "pricing_skus": { "duration_seconds_without_audio": "0.20", "duration_seconds_with_audio": "0.40" } }] });
    let app = axum::Router::new()
        .route("/api/v1/videos/models", get(move || async move { axum::Json(models) }))
        .route(
            "/api/v1/videos",
            post(move |axum::Json(body): axum::Json<Value>| {
                let seen = seen.clone();
                async move {
                    seen.lock().unwrap().push(body);
                    (axum::http::StatusCode::ACCEPTED, axum::Json(json!({ "id": "job1", "status": "pending" })))
                }
            }),
        )
        .route(
            "/api/v1/videos/job1",
            get(|| async { axum::Json(json!({ "id": "job1", "status": "completed", "usage": { "cost": 2.35 } })) }),
        )
        .route("/api/v1/videos/job1/content", get(|| async { ([("content-type", "video/mp4")], b"MP4DATA".to_vec()) }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    port
}

/// A paid cloud clip: the user picks its length and audio on a priced question
/// card, confirms the total even in YOLO, and the chat's clip watch gets the
/// clip, which is kept with its cost recorded.
#[tokio::test(flavor = "multi_thread")]
async fn a_paid_cloud_clip_is_chosen_with_prices_then_confirmed() {
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let or_port = fake_openrouter_video(seen.clone()).await;
    let chat = json!({ "id": "s_veo", "title": "New chat", "workspaceId": "w1", "mode": "yolo", "messages": [], "createdAt": 1, "updatedAt": 1 });
    let rig = turn_rig("cloud-clip", chat);
    let openrouter = json!({ "id": "p_or", "kind": "openrouter", "label": "OpenRouter", "enabled": true,
        "baseUrl": format!("http://127.0.0.1:{or_port}/api/v1"), "apiKey": "sk-or-test" });
    let model = scripted_model(vec![
        call_tool(
            "c_veo",
            "generate_video",
            json!({ "prompt": "waves at dusk", "model": "openrouter:p_or:google/veo-3.1" }),
        ),
        say_text("started"),
    ])
    .await;
    let mut spec = turn_spec(&rig, &model, "turn_veo", "s_veo", json!({ "text": "A clip of the sea" }));
    let scripted = spec["settings"]["providers"][0].clone();
    write_settings(&rig, json!({ "providers": [scripted.clone(), openrouter.clone()] })).await;
    spec["settings"]["providers"] = json!([scripted, openrouter]);
    let (status, body) = post(rig.d.port, "chat:turn", json!([spec]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");

    // First the choice, every answer priced, the cheapest suggested first.
    let card = wait_pending(rig.d.port, "s_veo", "question", "c_veo-clip").await;
    let questions = card["questions"].as_array().unwrap();
    assert_eq!(questions[0]["options"][0], json!({ "label": "4 seconds", "description": "$0.80 (suggested)" }));
    assert_eq!(questions[1]["options"][1]["label"], "With audio");
    let answers =
        json!([{ "questionId": "q1", "labels": ["6 seconds"] }, { "questionId": "q2", "labels": ["With audio"] }]);
    let (status, body) = post(rig.d.port, "chat:answer", json!(["s_veo", "c_veo-clip", answers]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    // Then the total, even in YOLO, saying it cannot be stopped.
    let asked = wait_pending(rig.d.port, "s_veo", "approval", "c_veo").await;
    let reason = asked["reason"].as_str().unwrap_or_default();
    assert!(reason.contains("Make a 6 s, with audio, 720p clip with Veo 3.1 through OpenRouter for $2.40"), "{reason}");
    assert!(reason.contains("cannot be stopped"), "{reason}");
    let (status, body) = post(rig.d.port, "tool:approve", json!(["s_veo", "c_veo", true]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let (_, end) = turn_record(&rig, "turn_veo", "s_veo").await;
    assert_eq!(end["stop"], "complete", "{end}");
    let saved = saved_session(&rig, "s_veo");
    let started = saved["messages"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["toolResult"]["toolCallId"] == "c_veo")
        .unwrap()["toolResult"]
        .clone();
    assert!(
        started["output"]
            .as_str()
            .unwrap()
            .starts_with("Started a 6 s, with audio, 720p clip with Veo 3.1 through OpenRouter ($2.40)."),
        "{started}"
    );
    let sent = seen.lock().unwrap().clone();
    assert_eq!(sent.len(), 1);
    assert_eq!(
        (
            sent[0]["model"].clone(),
            sent[0]["duration"].clone(),
            sent[0]["generate_audio"].clone(),
            sent[0]["resolution"].clone()
        ),
        (json!("google/veo-3.1"), json!(6), json!(true), json!("720p"))
    );

    // The clip arrives: kept beside the chat, its cost recorded, the watch told.
    let data = rig.data.clone();
    let news = until("the cloud clip's news", Duration::from_secs(30), || {
        let path = data.join("agent-watches.json");
        async move {
            let all: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(&path).ok()?).ok()?;
            let w = all.iter().find(|w| w["kind"] == "clip" && w["sessionId"] == "s_veo")?.clone();
            w["pending"].as_str().map(str::to_string).or_else(|| (w["status"] != "active").then(|| w.to_string()))
        }
    })
    .await;
    assert!(news.starts_with("The clip is ready (Veo 3.1, 6 s, with audio, 720p): "), "{news}");
    let kept: Vec<_> =
        std::fs::read_dir(rig.data.join("agent-pictures/s_veo")).unwrap().map(|e| e.unwrap().path()).collect();
    assert_eq!(kept.len(), 1);
    assert_eq!(std::fs::read(&kept[0]).unwrap(), b"MP4DATA");
    let usage = std::fs::read_to_string(rig.data.join("usage.jsonl")).unwrap_or_default();
    assert!(usage.lines().any(|l| l.contains("\"kind\":\"video\"") && l.contains("\"costUsd\":2.35")), "{usage}");
}

/// The desktop's clip picker confirms the total with its answers: the clip
/// starts with no second approval. The card carries every combination's price.
#[tokio::test(flavor = "multi_thread")]
async fn a_cloud_clip_confirmed_in_the_picker_needs_no_second_approval() {
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let or_port = fake_openrouter_video(seen.clone()).await;
    let chat = json!({ "id": "s_pick", "title": "New chat", "workspaceId": "w1", "mode": "yolo", "messages": [], "createdAt": 1, "updatedAt": 1 });
    let rig = turn_rig("clip-picker", chat);
    let openrouter = json!({ "id": "p_or", "kind": "openrouter", "label": "OpenRouter", "enabled": true,
        "baseUrl": format!("http://127.0.0.1:{or_port}/api/v1"), "apiKey": "sk-or-test" });
    let model = scripted_model(vec![
        call_tool("c_pick", "generate_video", json!({ "prompt": "waves", "model": "openrouter:p_or:google/veo-3.1" })),
        say_text("started"),
    ])
    .await;
    let mut spec = turn_spec(&rig, &model, "turn_pick", "s_pick", json!({ "text": "A clip" }));
    let scripted = spec["settings"]["providers"][0].clone();
    write_settings(&rig, json!({ "providers": [scripted.clone(), openrouter.clone()] })).await;
    spec["settings"]["providers"] = json!([scripted, openrouter]);
    let (status, body) = post(rig.d.port, "chat:turn", json!([spec]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let card = wait_pending(rig.d.port, "s_pick", "question", "c_pick-clip").await;
    assert_eq!(card["clip"]["model"], "Veo 3.1");
    assert_eq!(card["clip"]["prices"]["8 seconds|With audio|1080p"], json!(3.2));
    let answers = json!([{ "questionId": "q1", "labels": ["8 seconds"] }, { "questionId": "q2", "labels": ["With audio"] },
        { "questionId": "q3", "labels": ["1080p"] }, { "questionId": "total", "labels": ["3.20"] }]);
    let (status, body) = post(rig.d.port, "chat:answer", json!(["s_pick", "c_pick-clip", answers]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let (_, end) = turn_record(&rig, "turn_pick", "s_pick").await;
    assert_eq!(end["stop"], "complete", "{end}");
    let sent = seen.lock().unwrap().clone();
    assert_eq!((sent[0]["duration"].clone(), sent[0]["resolution"].clone()), (json!(8), json!("1080p")));
}

/// A stand-in OpenRouter with Recraft's vector model: an SVG that carries a script.
async fn fake_openrouter_vector(seen: std::sync::Arc<std::sync::Mutex<Vec<Value>>>) -> u16 {
    use axum::extract::Path;
    use axum::routing::{get, post};
    let models = json!({ "data": [{ "id": "recraft/recraft-v4.1-vector", "name": "Recraft V4.1 Vector",
        "architecture": { "input_modalities": ["text"], "output_modalities": ["image"] } }] });
    let endpoints = json!({ "data": { "endpoints": [{ "pricing": [{ "billable": "output_image", "unit": "image", "cost_usd": "0.08" }] }] } });
    let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" onload="steal()"><script>steal()</script><circle cx="12" cy="12" r="10" fill="#ff5a36"/></svg>"##;
    let b64 = {
        use base64::Engine as _;
        base64::engine::general_purpose::STANDARD.encode(svg)
    };
    let app = axum::Router::new()
        .route("/api/v1/images/models", get(move || async move { axum::Json(models) }))
        .route(
            "/api/v1/images/models/{*rest}",
            get(move |Path(_rest): Path<String>| {
                let endpoints = endpoints.clone();
                async move { axum::Json(endpoints) }
            }),
        )
        .route(
            "/api/v1/images",
            post(move |axum::Json(body): axum::Json<Value>| {
                let (seen, b64) = (seen.clone(), b64.clone());
                async move {
                    seen.lock().unwrap().push(body);
                    axum::Json(json!({ "data": [{ "b64_json": b64, "media_type": "image/svg+xml" }], "usage": { "cost": 0.08 } }))
                }
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    port
}

/// A vector picture: with format svg and no model the user's Recraft is used,
/// asked with its price; the SVG comes back made safe, with its code for the
/// agent and a PNG preview, and is saved in the project.
#[tokio::test(flavor = "multi_thread")]
async fn a_vector_picture_comes_from_recraft_made_safe() {
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let or_port = fake_openrouter_vector(seen.clone()).await;
    let chat = json!({ "id": "s_svg", "title": "New chat", "workspaceId": "w1", "mode": "yolo", "messages": [], "createdAt": 1, "updatedAt": 1 });
    let rig = turn_rig("vector-picture", chat);
    let openrouter = json!({ "id": "p_or", "kind": "openrouter", "label": "OpenRouter", "enabled": true,
        "baseUrl": format!("http://127.0.0.1:{or_port}/api/v1"), "apiKey": "sk-or-test" });
    let model = scripted_model(vec![
        call_tool(
            "c_logo",
            "generate_image",
            json!({ "prompt": "a round orange logo", "format": "svg", "path": "brand/logo.svg" }),
        ),
        say_text("done"),
    ])
    .await;
    let mut spec = turn_spec(&rig, &model, "turn_svg", "s_svg", json!({ "text": "A logo" }));
    let scripted = spec["settings"]["providers"][0].clone();
    write_settings(&rig, json!({ "providers": [scripted.clone(), openrouter.clone()] })).await;
    spec["settings"]["providers"] = json!([scripted, openrouter]);
    let (status, body) = post(rig.d.port, "chat:turn", json!([spec]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let asked = wait_pending(rig.d.port, "s_svg", "approval", "c_logo").await;
    let reason = asked["reason"].as_str().unwrap_or_default();
    assert!(
        reason.contains("Make 1 vector picture (SVG) with Recraft V4.1 Vector through OpenRouter for $0.080"),
        "{reason}"
    );
    let (status, body) = post(rig.d.port, "tool:approve", json!(["s_svg", "c_logo", true]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let (_, end) = turn_record(&rig, "turn_svg", "s_svg").await;
    assert_eq!(end["stop"], "complete", "{end}");

    let sent = seen.lock().unwrap().clone();
    assert_eq!(
        (sent[0]["model"].clone(), sent[0]["output_format"].clone()),
        (json!("recraft/recraft-v4.1-vector"), json!("svg"))
    );
    let saved = saved_session(&rig, "s_svg");
    let result = saved["messages"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["toolResult"]["toolCallId"] == "c_logo")
        .unwrap()["toolResult"]
        .clone();
    let output = result["output"].as_str().unwrap();
    assert!(
        output.starts_with("Made a vector picture (SVG) with Recraft V4.1 Vector through OpenRouter (cost $0.080)."),
        "{output}"
    );
    assert!(output.contains("```svg") && output.contains("<circle"), "{output}");
    assert!(!output.contains("steal"), "the script and handler are gone: {output}");
    assert!(output.contains("Saved to "), "{output}");
    assert!(
        result["images"][0].as_str().unwrap().starts_with("data:image/png;base64,"),
        "the chat shows a PNG preview"
    );
    let file = std::fs::read_to_string(rig.workspace.join("brand/logo.svg")).unwrap();
    assert!(file.contains("<circle") && !file.contains("steal"), "{file}");
}

/// A vector picture with no cloud vector model: the local picture model makes
/// a flat picture and it is traced to a safe SVG, said to be a trace.
#[tokio::test(flavor = "multi_thread")]
async fn a_vector_picture_without_recraft_is_traced_from_a_local_picture() {
    let data = std::env::temp_dir().join(format!("nekkod-trace-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let model = data.join("models/image/acme_sd/tiny-sd.gguf");
    std::fs::create_dir_all(model.parent().unwrap()).unwrap();
    std::fs::write(&model, tiny_gguf("sd1", "Tiny SD")).unwrap();
    let sd_dir = data.join("engine/diffusion");
    std::fs::create_dir_all(&sd_dir).unwrap();
    std::fs::write(
        sd_dir.join("engine.json"),
        json!({ "buildId": "fake", "binPath": fake_sd(), "version": "fake" }).to_string(),
    )
    .unwrap();
    std::fs::write(
        data.join("settings.json"),
        json!({ "engineBinPath": fake_llama(), "engine": { "port": free_port(), "modelFolders": [] } }).to_string(),
    )
    .unwrap();
    let workspace = data.join("project");
    std::fs::create_dir_all(&workspace).unwrap();
    let chat = json!({ "id": "s_trace", "title": "New chat", "workspaceId": "w1", "messages": [], "createdAt": 1, "updatedAt": 1 });
    std::fs::write(data.join("sessions/s_trace.json"), chat.to_string()).unwrap();
    let d = start_with_env(&data, json!({}), &[]);
    let events = record_events(d.port);
    boot_settled(&data);
    let rig = TurnRig { data: data.clone(), workspace: workspace.clone(), d, events };
    let script = vec![
        call_tool(
            "c_icon",
            "generate_image",
            json!({ "prompt": "a blue square icon", "format": "svg", "size": "256x256", "path": "icons/square.svg" }),
        ),
        say_text("traced"),
    ];
    let model = scripted_model(script).await;
    let spec = turn_spec(&rig, &model, "turn_trace", "s_trace", json!({ "text": "An icon" }));
    let (status, body) = post(rig.d.port, "chat:turn", json!([spec]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let (_, end) = turn_record(&rig, "turn_trace", "s_trace").await;
    assert_eq!(end["stop"], "complete", "{end}");
    let saved = saved_session(&rig, "s_trace");
    let result = saved["messages"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["toolResult"]["toolCallId"] == "c_icon")
        .unwrap()["toolResult"]
        .clone();
    let output = result["output"].as_str().unwrap();
    assert!(
        output.starts_with("Traced a vector picture (SVG) from a picture made with Tiny SD on this computer (free)."),
        "{output}"
    );
    assert!(output.contains("Recraft through the user's OpenRouter is better"), "{output}");
    assert!(output.contains("```svg\n<svg") && output.contains("<path"), "{output}");
    assert!(result["images"][0].as_str().unwrap().starts_with("data:image/png;base64,"));
    let file = std::fs::read_to_string(workspace.join("icons/square.svg")).unwrap();
    assert!(file.starts_with("<svg") && file.contains("<path"), "{file}");
    post(rig.d.port, "engine:stop", json!([]), Some(TOKEN)).await;
}

/// A chat in Fusion that names no picture model: Fusion picks one by its
/// strategy, says so in the result, and a paid pick still asks with its price.
#[tokio::test(flavor = "multi_thread")]
async fn fusion_picks_the_picture_model_and_says_why() {
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let or_port = fake_openrouter(seen.clone()).await;
    let chat = json!({ "id": "s_fuse", "title": "New chat", "workspaceId": "w1", "mode": "yolo", "autoModel": true,
        "autoProviderSwitch": true, "messages": [], "createdAt": 1, "updatedAt": 1 });
    let rig = turn_rig("fusion-picture", chat);
    let openrouter = json!({ "id": "p_or", "kind": "openrouter", "label": "OpenRouter", "enabled": true,
        "baseUrl": format!("http://127.0.0.1:{or_port}/api/v1"), "apiKey": "sk-or-test" });
    let model =
        scripted_model(vec![call_tool("c_fuse", "generate_image", json!({ "prompt": "a kite" })), say_text("made it")])
            .await;
    let mut spec = turn_spec(&rig, &model, "turn_fuse", "s_fuse", json!({ "text": "A kite" }));
    let scripted = spec["settings"]["providers"][0].clone();
    write_settings(
        &rig,
        json!({ "providers": [scripted.clone(), openrouter.clone()], "fusion": { "strategy": "quality" } }),
    )
    .await;
    spec["settings"]["providers"] = json!([scripted, openrouter]);
    let (status, body) = post(rig.d.port, "chat:turn", json!([spec]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    // The paid pick still asks, even in YOLO.
    wait_pending(rig.d.port, "s_fuse", "approval", "c_fuse").await;
    let (status, body) = post(rig.d.port, "tool:approve", json!(["s_fuse", "c_fuse", true]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let (_, end) = turn_record(&rig, "turn_fuse", "s_fuse").await;
    assert_eq!(end["stop"], "complete", "{end}");
    let saved = saved_session(&rig, "s_fuse");
    let output = saved["messages"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["toolResult"]["toolCallId"] == "c_fuse")
        .unwrap()["toolResult"]["output"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(output.starts_with("Fusion (Quality first) chose Acme Pic through OpenRouter ($0.030 a picture, asked first). Made the picture with Acme Pic"), "{output}");
}

pub(crate) fn fake_sd() -> std::path::PathBuf {
    let exe = format!("fake_sd_server{}", std::env::consts::EXE_SUFFIX);
    let deps = std::env::current_exe().unwrap().parent().unwrap().to_path_buf();
    let path = deps.parent().unwrap().join("examples").join(exe);
    if !path.is_file() {
        let target = deps.parent().unwrap().parent().unwrap();
        let ok = Command::new(env!("CARGO"))
            .args(["build", "-p", "nekkod", "--example", "fake_sd_server"])
            .env("CARGO_TARGET_DIR", target)
            .status()
            .unwrap()
            .success();
        assert!(ok, "the fake sd-server builds");
    }
    path
}

#[tokio::test(flavor = "multi_thread")]
async fn the_daemon_runs_an_image_turn_on_its_model_server() {
    let root = std::env::temp_dir().join(format!("nekkod-image-turn-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let data = root.join("data");
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    // An image model the library reads as one (its architecture), and the stand-in runtime.
    let model = data.join("models/image/acme_sd/tiny-sd.gguf");
    std::fs::create_dir_all(model.parent().unwrap()).unwrap();
    std::fs::write(&model, tiny_gguf("sd1", "Tiny SD")).unwrap();
    let sd_dir = data.join("engine/diffusion");
    std::fs::create_dir_all(&sd_dir).unwrap();
    std::fs::write(
        sd_dir.join("engine.json"),
        json!({ "buildId": "fake", "binPath": fake_sd(), "version": "fake" }).to_string(),
    )
    .unwrap();
    let port = free_port();
    std::fs::write(
        data.join("settings.json"),
        json!({ "engineBinPath": fake_llama(), "engine": { "port": port, "modelFolders": [] } }).to_string(),
    )
    .unwrap();
    let session = json!({ "id": "s_img", "title": "New chat", "chatType": "image", "messages": [], "createdAt": 1, "updatedAt": 1 });
    std::fs::write(data.join("sessions/s_img.json"), session.to_string()).unwrap();
    let other = json!({ "id": "s_img2", "title": "New chat", "chatType": "image", "messages": [], "createdAt": 1, "updatedAt": 1 });
    std::fs::write(data.join("sessions/s_img2.json"), other.to_string()).unwrap();
    let d = start_with_env(&data, json!({}), &[]);
    let (_, models) = post(d.port, "engine:models", json!([]), Some(TOKEN)).await;
    let row = models.as_array().unwrap().iter().find(|m| m["modality"] == "image").cloned().expect("an image row");
    let id = row["id"].as_str().unwrap().to_string();
    let mut events = ws(d.port, &format!("/api/events?token={TOKEN}"), Some("null")).await.unwrap();

    let params = json!({ "modelId": id, "width": 512, "height": 768, "steps": 20, "cfgScale": 4.5, "seed": 42 });
    let opts = json!({ "sessionId": "s_img", "prompt": "  a calico cat  ", "params": params });
    let (status, body) = post(d.port, "chat:generateImage", json!([opts]), Some(TOKEN)).await;
    assert_eq!((status, body.clone()), (200, Value::Null), "{body}");
    let saved: Value =
        serde_json::from_str(&std::fs::read_to_string(data.join("sessions/s_img.json")).unwrap()).unwrap();
    assert_eq!(saved["title"], "a calico cat");
    assert_eq!((saved["chatType"].clone(), saved["modelId"].clone()), (json!("image"), json!(id)));
    assert_eq!(saved["imageParams"], params);
    let messages = saved["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 2);
    assert_eq!(messages[0]["content"], "a calico cat");
    let reply = &messages[1];
    let image = reply["images"][0].as_str().unwrap_or_else(|| panic!("no image in the reply: {reply}"));
    // The stand-in drew the request it was sent: the trimmed prompt with the
    // steps, guidance and seed, and the size (`imageGenerationBody`).
    let drawn = image.strip_prefix("data:image/png;base64,").unwrap();
    let expected = "a calico cat\n<sd_cpp_extra_args>{\"sample_params\":{\"sample_steps\":20,\"guidance\":{\"txt_cfg\":4.5}},\"seed\":42}</sd_cpp_extra_args>|512x768";
    assert_eq!(drawn, fake_base64(expected.as_bytes()), "{reply}");
    assert_eq!(reply["generated"]["seed"], 42);
    assert_eq!(reply["generated"]["modelId"], json!(id));
    // How long the picture took is kept against the model's file, for the recommendations.
    let measured: Value =
        serde_json::from_str(&std::fs::read_to_string(data.join("measured-speeds.json")).unwrap()).unwrap();
    let samples = measured["pictures"]["tiny-sd.gguf"]["samples"].as_array().expect("a timed picture");
    assert!(samples.len() == 1 && samples[0].as_f64().unwrap() > 0.0, "{measured}");
    let (_, photo) = post(d.port, "session:photo", json!(["s_img", reply["id"], 0]), Some(TOKEN)).await;
    assert_eq!(photo, image, "the actual generated assistant attachment is readable without image:fetch");

    // The stages, then done: loading (the model was cold), generating.
    let mut stages = Vec::new();
    while let Some(ev) = next_json(&mut events, Duration::from_secs(2)).await {
        let p = &ev["payload"];
        if ev["channel"] == "agent:event" && p["sessionId"] == "s_img" {
            stages.push(format!("{}:{}", p["type"].as_str().unwrap(), p["label"].as_str().unwrap_or("")));
            if p["type"] == "done" {
                break;
            }
        }
    }
    assert_eq!(
        stages,
        [
            "image_status:Generating a 512×768 image",
            "image_status:Loading the image model",
            "image_status:Generating a 512×768 image",
            "done:",
        ],
        "{stages:?}"
    );

    // A seed of -1 records the one used; a stop while it draws ends the turn as stopped.
    let port2 = d.port;
    let slow = json!({ "sessionId": "s_img", "prompt": "slow fox", "params": { "modelId": id, "width": 256, "height": 256, "steps": 1, "cfgScale": 1, "seed": -1 } });
    let running = tokio::spawn(async move { post(port2, "chat:generateImage", json!([slow]), Some(TOKEN)).await });
    until("the image turn to be listed as running", Duration::from_secs(10), || async {
        let (_, running) = post(port2, "chat:running", json!([]), Some(TOKEN)).await;
        running.as_array().is_some_and(|r| r.contains(&json!("s_img"))).then_some(())
    })
    .await;
    // One picture at a time on this computer: another chat's picture waits, and says so.
    let queued = json!({ "sessionId": "s_img2", "prompt": "a red kite", "params": params });
    let waiting = tokio::spawn(async move { post(port2, "chat:generateImage", json!([queued]), Some(TOKEN)).await });
    let mut label = String::new();
    while let Some(ev) = next_json(&mut events, Duration::from_secs(10)).await {
        let p = &ev["payload"];
        if ev["channel"] == "agent:event" && p["sessionId"] == "s_img2" && p["type"] == "image_status" {
            label = p["label"].as_str().unwrap_or_default().to_string();
            if label.starts_with("Waiting") {
                break;
            }
        }
    }
    assert_eq!(label, "Waiting for another picture or clip on this computer to finish");
    assert!(!waiting.is_finished(), "the second picture waits for the first");
    let started = Instant::now();
    post(d.port, "chat:abort", json!(["s_img"]), Some(TOKEN)).await;
    let (status, _) = running.await.unwrap();
    assert_eq!(status, 200);
    assert!(started.elapsed() < Duration::from_secs(5));
    // The stop frees the queue: the waiting picture is made.
    let (status, _) = waiting.await.unwrap();
    assert_eq!(status, 200);
    assert!(started.elapsed() < Duration::from_secs(10), "it did not wait out the stopped picture");
    let saved: Value =
        serde_json::from_str(&std::fs::read_to_string(data.join("sessions/s_img2.json")).unwrap()).unwrap();
    let made = saved["messages"].as_array().unwrap().last().unwrap().clone();
    assert!(made["images"][0].as_str().is_some(), "{made}");
    let saved: Value =
        serde_json::from_str(&std::fs::read_to_string(data.join("sessions/s_img.json")).unwrap()).unwrap();
    let last = saved["messages"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(
        (last["content"].clone(), last["interrupted"].clone()),
        (json!("Stopped before the image finished."), json!(true))
    );
    let seed = saved["imageParams"]["seed"].clone();
    assert_eq!(seed, -1, "the chat keeps asking for a fresh seed");

    // Invalid input is refused before a turn or transcript write.
    let (_, refused) = post(
        d.port,
        "chat:generateImage",
        json!([{ "sessionId": "s_img", "prompt": " ", "params": params }]),
        Some(TOKEN),
    )
    .await;
    assert_eq!(refused["error"], "Invalid image request: prompt");

    // Photos to a model that cannot edit them (this one has no known set) are refused by
    // the turn itself, whichever client sent them (decision 0069): the chat is told, nothing is drawn.
    let photo = "data:image/png;base64,iVBORw0KGgo=";
    let edit = json!({ "sessionId": "s_img", "prompt": "make it blue", "params": params, "images": [photo], "size": { "width": 768, "height": 1024 } });
    let (status, body) = post(d.port, "chat:generateImage", json!([edit]), Some(TOKEN)).await;
    assert_eq!((status, body.clone()), (200, Value::Null), "{body}");
    let saved: Value =
        serde_json::from_str(&std::fs::read_to_string(data.join("sessions/s_img.json")).unwrap()).unwrap();
    let messages = saved["messages"].as_array().unwrap();
    let (asked, last) = (&messages[messages.len() - 2], messages.last().unwrap());
    assert_eq!((asked["content"].clone(), asked["images"].clone()), (json!("make it blue"), json!([photo])));
    assert_eq!(
        last["content"],
        "The image could not be generated: This model can't change photos. Choose a model that edits photos, or send the prompt without a photo.",
        "{last}"
    );
    assert_eq!(last.get("images"), None, "nothing was generated");

    // Length lives on the chat across a regular Photo send. Again and an automatic
    // edit-model switch use one-shot settings without replacing the chat's own.
    let mut kept = params.clone();
    kept["videoFrames"] = json!(81);
    let (status, body) =
        post(d.port, "session:setOptions", json!(["s_img", { "imageParams": kept }]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let (status, body) = post(d.port, "chat:generateImage", json!([opts]), Some(TOKEN)).await;
    assert_eq!((status, body.clone()), (200, Value::Null), "{body}");
    let saved_session =
        || serde_json::from_str::<Value>(&std::fs::read_to_string(data.join("sessions/s_img.json")).unwrap()).unwrap();
    assert_eq!(saved_session()["imageParams"], kept);

    let edit_model = data.join("models/image/acme_flux/flux2-klein-4b-q4_0.gguf");
    std::fs::create_dir_all(edit_model.parent().unwrap()).unwrap();
    std::fs::write(&edit_model, tiny_gguf("flux", "FLUX.2 klein 4B")).unwrap();
    let companions = data.join("models/.companions/image");
    std::fs::create_dir_all(&companions).unwrap();
    for file in ["vae-flux2.safetensors", "llm-qwen3-4b-q4_k_m.gguf"] {
        std::fs::write(companions.join(file), "x").unwrap();
    }
    let (_, models) = post(d.port, "engine:models", json!([]), Some(TOKEN)).await;
    let edit_id = &models.as_array().unwrap().iter().find(|m| m["name"] == "FLUX.2 klein 4B").unwrap()["id"];
    let mut again = opts.clone();
    again["once"] = json!(true);
    again["params"]["seed"] = json!(-1);
    let mut switched = edit.clone();
    switched["once"] = json!(true);
    switched["params"]["modelId"] = edit_id.clone();
    switched["params"]["steps"] = json!(4);
    switched["params"]["cfgScale"] = json!(1);
    for request in [again, switched] {
        let (status, body) = post(d.port, "chat:generateImage", json!([request]), Some(TOKEN)).await;
        assert_eq!((status, body.clone()), (200, Value::Null), "{body}");
        let saved = saved_session();
        let messages = saved["messages"].as_array().unwrap();
        assert_eq!(messages[messages.len() - 2]["content"], request["prompt"].as_str().unwrap().trim());
        let result = messages.last().unwrap();
        assert_eq!(result["generated"]["modelId"], request["params"]["modelId"], "{result}");
        if request.get("images").is_some() {
            assert_eq!(messages[messages.len() - 2]["images"], request["images"]);
            let drawn = result["images"][0].as_str().unwrap().strip_prefix("data:image/png;base64,").unwrap();
            let expected = format!(
                "make it blue\n<sd_cpp_extra_args>{{\"sample_params\":{{\"sample_steps\":4,\"guidance\":{{\"txt_cfg\":1}}}},\"seed\":42,\"ref_images\":[\"{photo}\"]}}</sd_cpp_extra_args>|768x1024"
            );
            assert_eq!(drawn, fake_base64(expected.as_bytes()), "{result}");
        } else {
            assert!(result["generated"]["seed"].as_u64().is_some(), "{result}");
        }
        assert_eq!(saved["imageParams"], kept);
        assert_eq!(saved["modelId"], id);
    }
    let (_, running) = post(d.port, "chat:running", json!([]), Some(TOKEN)).await;
    assert_eq!(running, json!([]));
    post(d.port, "engine:stop", json!([]), Some(TOKEN)).await;
    drop(d);
    std::fs::remove_dir_all(root).ok();
}

/// A chat's agent makes a picture with the computer's local image model
/// (`generate_image`, media_tools.rs): offered because a picture model is
/// ready, drawn through the media queue, shown in the tool's result and saved
/// in the project where the agent asked.
#[tokio::test(flavor = "multi_thread")]
async fn a_chats_agent_makes_a_picture_with_the_local_image_model() {
    let data = std::env::temp_dir().join(format!("nekkod-media-tool-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data);
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    let model = data.join("models/image/acme_sd/tiny-sd.gguf");
    std::fs::create_dir_all(model.parent().unwrap()).unwrap();
    std::fs::write(&model, tiny_gguf("sd1", "Tiny SD")).unwrap();
    let sd_dir = data.join("engine/diffusion");
    std::fs::create_dir_all(&sd_dir).unwrap();
    std::fs::write(
        sd_dir.join("engine.json"),
        json!({ "buildId": "fake", "binPath": fake_sd(), "version": "fake" }).to_string(),
    )
    .unwrap();
    std::fs::write(
        data.join("settings.json"),
        json!({ "engineBinPath": fake_llama(), "engine": { "port": free_port(), "modelFolders": [] } }).to_string(),
    )
    .unwrap();
    let workspace = data.join("project");
    std::fs::create_dir_all(&workspace).unwrap();
    let chat = json!({ "id": "s_art", "title": "New chat", "toolApproach": "list", "workspaceId": "w1", "messages": [], "createdAt": 1, "updatedAt": 1 });
    std::fs::write(data.join("sessions/s_art.json"), chat.to_string()).unwrap();
    let d = start_with_env(&data, json!({}), &[]);
    let events = record_events(d.port);
    boot_settled(&data);
    let rig = TurnRig { data: data.clone(), workspace: workspace.clone(), d, events };

    let script = vec![
        call_tool(
            "c_img",
            "generate_image",
            json!({ "prompt": "a red kite", "size": "512x512", "path": "art/kite.png" }),
        ),
        say_text("made it"),
    ];
    let model = scripted_model(script).await;
    let spec = turn_spec(&rig, &model, "turn_art", "s_art", json!({ "text": "Draw a kite for the page" }));
    let (status, body) = post(rig.d.port, "chat:turn", json!([spec]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{body}");
    let (_, end) = turn_record(&rig, "turn_art", "s_art").await;
    assert_eq!(end["stop"], "complete", "{end}");

    // Offered: a picture model is ready on this computer.
    let first = model.requests.lock().unwrap()[0].clone();
    let tools: Vec<String> = first["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["function"]["name"].as_str().unwrap().to_string())
        .collect();
    for t in ["generate_image", "edit_image", "media_models"] {
        assert!(tools.contains(&t.to_string()), "{t} missing from {tools:?}");
    }

    // The picture is the tool's result (the chat shows it, the model sees it) and a new project file.
    let saved = saved_session(&rig, "s_art");
    let result = saved["messages"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["toolResult"]["toolCallId"] == "c_img")
        .map(|m| m["toolResult"].clone())
        .expect("the picture tool's result");
    assert!(result.get("isError").is_none(), "{result}");
    let output = result["output"].as_str().unwrap();
    assert!(output.starts_with("Made the picture with Tiny SD (512x512) on this computer."), "{output}");
    assert!(output.contains("Saved to "), "{output}");
    let image = result["images"][0].as_str().expect("the picture in the result");
    let drawn = image.strip_prefix("data:image/png;base64,").unwrap();
    let file = std::fs::read(workspace.join("art/kite.png")).expect("saved in the project");
    assert_eq!(fake_base64(&file), drawn, "the saved file is the picture shown");
    let text = String::from_utf8_lossy(&file).to_string();
    assert!(text.starts_with("a red kite\n") && text.ends_with("|512x512"), "{text}");
    post(rig.d.port, "engine:stop", json!([]), Some(TOKEN)).await;
}

fn fake_base64(bytes: &[u8]) -> String {
    const T: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (b[0] as u32) << 16 | (b[1] as u32) << 8 | b[2] as u32;
        for i in 0..4 {
            out.push(if i <= chunk.len() { T[(n >> (18 - 6 * i) & 63) as usize] as char } else { '=' });
        }
    }
    out
}

/// A release of decision models on loopback: the English checkpoint's three small files as
/// published (their real bytes, so their pinned SHA-256s hold), a stand-in for everything
/// else, and counts of what was asked for. `tamper` serves a same-size `rl_agent_config.json`
/// with other bytes.
async fn fake_decision_release(tamper: bool) -> (String, std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
    use axum::extract::Path;
    use axum::routing::get;
    let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/laya-en");
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let log = seen.clone();
    let app = axum::Router::new().route(
        "/download/decision-models-v1/{asset}",
        get(move |Path(asset): Path<String>| {
            let (fixtures, log) = (fixtures.clone(), log.clone());
            async move {
                use axum::response::IntoResponse;
                log.lock().unwrap().push(asset.clone());
                let file = asset.strip_prefix("laya-en.").unwrap_or(&asset);
                match std::fs::read(fixtures.join(file)) {
                    Ok(mut bytes) => {
                        if tamper && file == "rl_agent_config.json" {
                            bytes[2] ^= 1;
                        }
                        bytes.into_response()
                    }
                    // The tokenizer and the weights: bytes that are not the published ones.
                    Err(_) => b"not the published file".to_vec().into_response(),
                }
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    (format!("http://127.0.0.1:{port}/download/decision-models-v1"), seen)
}

#[tokio::test(flavor = "multi_thread")]
async fn downloads_a_decision_model_from_its_release_through_the_queue_and_checks_every_file() {
    let root = std::env::temp_dir().join(format!("nekkod-decision-dl-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let data = root.join("data");
    let home = root.join("home");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(data.join("settings.json"), r#"{"engine":{"modelFolders":[]}}"#).unwrap();
    let h = home.to_string_lossy().to_string();
    let dir = data.join("models").join("decision").join("laya-en");

    let (release, seen) = fake_decision_release(false).await;
    let d = start_with_env(
        &data,
        json!({ "decisionModelsUrl": release }),
        &[("HOME", Some(&h)), ("USERPROFILE", Some(&h)), ("OLLAMA_MODELS", None), ("HF_HOME", None)],
    );

    let (status, started) = post(d.port, "decisions:download", json!(["laya-en", "fp16"]), Some(TOKEN)).await;
    assert_eq!(status, 200, "{started}");
    assert_eq!(started, json!({ "ok": true, "message": "Downloading Laya (English) fp16 (0.85 GB)." }));
    let settled = |j: &Value| ["done", "failed", "cancelled"].contains(&j["state"].as_str().unwrap_or_default());
    // The three small files are the published ones: checked, and renamed into place.
    for file in ["tokenizer_config.json", "rl_agent_config.json", "config.json"] {
        let job = job_until(d.port, &format!("decision:laya-en:shared:{file}"), settled).await;
        assert_eq!(job["state"], "done", "{job}");
        assert_eq!(job["group"], "decision:laya-en:fp16");
        assert_eq!(job["groupLabel"], "Laya (English) · fp16");
        let want =
            std::fs::read(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/laya-en").join(file));
        assert_eq!(std::fs::read(dir.join(file)).ok(), want.ok(), "{file}");
    }
    // The others are not: refused before they are renamed, and nothing is left behind.
    for (id, file) in [
        ("decision:laya-en:shared:tokenizer.json", "tokenizer.json"),
        ("decision:laya-en:fp16:model_fp16.onnx", "model_fp16.onnx"),
    ] {
        let job = job_until(d.port, id, settled).await;
        assert_eq!(job["state"], "failed", "{job}");
        assert_eq!(job["message"], format!("{file} is not the published size."), "{job}");
        assert!(!dir.join(file).exists() && !dir.join(format!("{file}.part")).exists(), "{file} kept");
    }
    let mut asked = seen.lock().unwrap().clone();
    asked.sort();
    assert_eq!(
        asked,
        [
            "laya-en.config.json",
            "laya-en.model_fp16.onnx",
            "laya-en.rl_agent_config.json",
            "laya-en.tokenizer.json",
            "laya-en.tokenizer_config.json"
        ]
    );
    // An incomplete export is not a model yet.
    let (_, models) = post(d.port, "decisions:models", json!([]), Some(TOKEN)).await;
    assert_eq!(models, json!([]));
    // Asked again, only what is missing is fetched.
    seen.lock().unwrap().clear();
    let (_, again) = post(d.port, "decisions:download", json!(["laya-en", "fp16"]), Some(TOKEN)).await;
    assert_eq!(again["ok"], true, "{again}");
    job_until(d.port, "decision:laya-en:fp16:model_fp16.onnx", settled).await;
    job_until(d.port, "decision:laya-en:shared:tokenizer.json", settled).await;
    let mut asked = seen.lock().unwrap().clone();
    asked.sort();
    assert_eq!(asked, ["laya-en.model_fp16.onnx", "laya-en.tokenizer.json"]);
    // The decision files are not chat models: no autoStart, nothing in the library.
    let settings: Value = serde_json::from_str(&std::fs::read_to_string(data.join("settings.json")).unwrap()).unwrap();
    assert_ne!(settings["autoStart"], true, "{settings}");
    drop(d);

    // A file of the published size with other bytes is refused by its checksum.
    let _ = std::fs::remove_dir_all(&dir);
    let (tampered, _) = fake_decision_release(true).await;
    let d = start_with_env(
        &data,
        json!({ "decisionModelsUrl": tampered }),
        &[("HOME", Some(&h)), ("USERPROFILE", Some(&h)), ("OLLAMA_MODELS", None), ("HF_HOME", None)],
    );
    post(d.port, "decisions:download", json!(["laya-en", "int8"]), Some(TOKEN)).await;
    let job = job_until(d.port, "decision:laya-en:shared:rl_agent_config.json", settled).await;
    assert_eq!(job["state"], "failed", "{job}");
    assert_eq!(job["message"], "rl_agent_config.json is not the published file (checksum mismatch).");
    assert!(!dir.join("rl_agent_config.json").exists());
    let job = job_until(d.port, "decision:laya-en:shared:config.json", settled).await;
    assert_eq!(job["state"], "done", "{job}");
    drop(d);
    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_downloaded_picture_model_fetches_its_supporting_files_itself() {
    use axum::extract::Path;
    use axum::routing::get;
    let root = std::env::temp_dir().join(format!("nekkod-image-companions-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let data = root.join("data");
    let home = root.join("home");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(data.join("settings.json"), r#"{"engine":{"modelFolders":[]}}"#).unwrap();

    // A Z-Image Turbo quant, and every other repo's files as a few bytes.
    let gguf = tiny_gguf("z-image", "Z-Image Turbo");
    let size = gguf.len();
    let app = axum::Router::new()
        .route("/api/models/acme/z-image-turbo-GGUF", get(|| async { axum::Json(json!({ "tags": ["gguf"] })) }))
        .route(
            "/api/models/acme/z-image-turbo-GGUF/tree/main",
            get(move || async move {
                axum::Json(json!([{ "type": "file", "oid": "x", "size": size, "path": "z_image_turbo-Q4_K.gguf" }]))
            }),
        )
        .route("/acme/z-image-turbo-GGUF/resolve/main/{file}", get(move || async move { gguf.clone() }))
        .route(
            "/{owner}/{repo}/resolve/main/{*file}",
            get(|Path((_o, _r, file)): Path<(String, String, String)>| async move { format!("weights of {file}") }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let hf = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let h = home.to_string_lossy().to_string();
    let d = start_with_env(
        &data,
        json!({ "huggingFaceUrl": format!("http://127.0.0.1:{hf}") }),
        &[("HOME", Some(&h)), ("USERPROFILE", Some(&h)), ("OLLAMA_MODELS", None), ("HF_HOME", None)],
    );

    let (_, started) =
        post(d.port, "engine:downloadModel", json!(["acme/z-image-turbo-GGUF", "Q4_K"]), Some(TOKEN)).await;
    assert_eq!(started["ok"], true, "{started}");
    let id = started["jobId"].as_str().unwrap().to_string();
    let done =
        job_until(d.port, &id, |j| !matches!(j["state"].as_str(), Some("queued" | "downloading" | "verifying"))).await;
    assert_eq!(done["state"], "done", "{done}");

    // Nobody asked for them: the finished download queued the VAE and the text encoder.
    for file in ["vae-z-image.safetensors", "llm-qwen3-4b-instruct-2507-q4_k_m.gguf"] {
        let job = job_until(d.port, &format!("image-companions:{file}"), |j| j["state"] == "done").await;
        assert_eq!(job["group"].as_str().map(|g| g.starts_with("image-companions:")), Some(true), "{job}");
        assert!(data.join("models/.companions/image").join(file).exists(), "{file}");
    }
    let (_, models) = post(d.port, "engine:models", json!([]), Some(TOKEN)).await;
    let row = models.as_array().unwrap().iter().find(|m| m["modality"] == "image").cloned().unwrap();
    let (_, status) = post(d.port, "engine:imageCompanions", json!([row["id"]]), Some(TOKEN)).await;
    assert_eq!((status["setId"].clone(), status["ready"].clone()), (json!("z-image"), json!(true)), "{status}");
    std::fs::remove_dir_all(&root).ok();
}

#[tokio::test(flavor = "multi_thread")]
async fn the_daemon_makes_a_clip_with_a_video_model() {
    let root = std::env::temp_dir().join(format!("nekkod-clip-turn-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let data = root.join("data");
    std::fs::create_dir_all(data.join("sessions")).unwrap();
    // A Wan 2.2 TI2V 5B quant, its VAE and text encoder in place, and the stand-in runtime.
    let model = data.join("models/image/QuantStack_Wan2.2-TI2V-5B-GGUF/Wan2.2-TI2V-5B-Q4_K_M.gguf");
    std::fs::create_dir_all(model.parent().unwrap()).unwrap();
    std::fs::write(&model, tiny_gguf("wan2", "Wan2.2 TI2V 5B")).unwrap();
    let shared = data.join("models/.companions/image");
    std::fs::create_dir_all(&shared).unwrap();
    for f in ["vae-wan2.2.safetensors", "t5xxl-umt5-xxl-q8_0.gguf"] {
        std::fs::write(shared.join(f), "x").unwrap();
    }
    let sd_dir = data.join("engine/diffusion");
    std::fs::create_dir_all(&sd_dir).unwrap();
    std::fs::write(
        sd_dir.join("engine.json"),
        json!({ "buildId": "fake", "binPath": fake_sd(), "version": "fake" }).to_string(),
    )
    .unwrap();
    let port = free_port();
    std::fs::write(
        data.join("settings.json"),
        json!({ "engineBinPath": fake_llama(), "engine": { "port": port, "modelFolders": [] } }).to_string(),
    )
    .unwrap();
    let session = json!({ "id": "s_clip", "title": "New chat", "chatType": "image", "messages": [], "createdAt": 1, "updatedAt": 1 });
    std::fs::write(data.join("sessions/s_clip.json"), session.to_string()).unwrap();
    let d = start_with_env(&data, json!({}), &[]);
    let (_, models) = post(d.port, "engine:models", json!([]), Some(TOKEN)).await;
    let id = models.as_array().unwrap().iter().find(|m| m["modality"] == "image").expect("the video model")["id"]
        .as_str()
        .unwrap()
        .to_string();
    let mut events = ws(d.port, &format!("/api/events?token={TOKEN}"), Some("null")).await.unwrap();

    // The chat's 1344x768 becomes the clip's 832x480; a photo is the first frame.
    let photo = "data:image/png;base64,AAAA";
    let params = json!({ "modelId": id, "width": 1344, "height": 768, "steps": 20, "cfgScale": 6, "seed": 5 });
    let opts = json!({ "sessionId": "s_clip", "prompt": "waves rolling in", "params": params, "images": [photo] });
    let (status, body) = post(d.port, "chat:generateImage", json!([opts]), Some(TOKEN)).await;
    assert_eq!((status, body.clone()), (200, Value::Null), "{body}");
    let saved: Value =
        serde_json::from_str(&std::fs::read_to_string(data.join("sessions/s_clip.json")).unwrap()).unwrap();
    let reply = saved["messages"].as_array().unwrap().last().unwrap().clone();
    let clip = reply["images"][0].as_str().unwrap_or_else(|| panic!("no clip in the reply: {reply}"));
    let sent = clip.strip_prefix("data:image/webp;base64,").unwrap_or_else(|| panic!("not an animated WebP: {clip}"));
    assert_eq!(sent, fake_base64(format!("waves rolling in|832x480|33@16|webp|{photo}").as_bytes()));
    assert_eq!(reply["generated"]["video"], json!({ "frames": 33, "fps": 16 }));
    assert_eq!((reply["generated"]["width"].clone(), reply["generated"]["height"].clone()), (json!(832), json!(480)));
    // The chat keeps its own size for pictures.
    assert_eq!(saved["imageParams"]["width"], 1344);

    let mut stages = Vec::new();
    while let Some(ev) = next_json(&mut events, Duration::from_secs(2)).await {
        let p = &ev["payload"];
        if ev["channel"] == "agent:event" && p["sessionId"] == "s_clip" {
            stages.push(format!("{}:{}", p["type"].as_str().unwrap(), p["label"].as_str().unwrap_or("")));
            if p["type"] == "done" {
                break;
            }
        }
    }
    assert_eq!(
        stages,
        [
            "image_status:Making a 832×480 clip",
            "image_status:Loading the video model",
            "image_status:Making a 832×480 clip",
            "image_status:Making a 832×480 clip · step 1 of 2",
            "done:",
        ],
        "{stages:?}"
    );

    // A job that completes with no clip is a failure the chat is told, not a broken picture.
    let empty = json!({ "sessionId": "s_clip", "prompt": "empty sea", "params": params });
    post(d.port, "chat:generateImage", json!([empty]), Some(TOKEN)).await;
    let saved: Value =
        serde_json::from_str(&std::fs::read_to_string(data.join("sessions/s_clip.json")).unwrap()).unwrap();
    let last = saved["messages"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(last["content"], "The image could not be generated: The video model finished without a clip.", "{last}");
    assert_eq!(last.get("images"), None, "{last}");

    // Stopping a clip cancels its job on the server.
    let port2 = d.port;
    let slow = json!({ "sessionId": "s_clip", "prompt": "slow tide", "params": params });
    let running = tokio::spawn(async move { post(port2, "chat:generateImage", json!([slow]), Some(TOKEN)).await });
    let marker = std::path::PathBuf::from(format!("{}.cancelled", model.display()));
    until("the clip to be generating", Duration::from_secs(20), || async {
        let (_, running) = post(port2, "chat:running", json!([]), Some(TOKEN)).await;
        running.as_array().is_some_and(|r| r.contains(&json!("s_clip"))).then_some(())
    })
    .await;
    tokio::time::sleep(Duration::from_millis(1500)).await;
    post(d.port, "chat:abort", json!(["s_clip"]), Some(TOKEN)).await;
    let (status, _) = running.await.unwrap();
    assert_eq!(status, 200);
    until("the job to be cancelled on the server", Duration::from_secs(10), || {
        let marker = marker.clone();
        async move { marker.is_file().then_some(()) }
    })
    .await;
    post(d.port, "engine:stop", json!([]), Some(TOKEN)).await;
    drop(d);
    std::fs::remove_dir_all(root).ok();
}
