//! The supervisor and router against a real process: this test binary re-run
//! as a fake model server (see `fake_model_server`).

use nekko_infer::{BoxFuture, Decisions, EngineRouter, Kind, Policy, ServeConfig, SpawnOutcome, SpawnSpec, Supervisor};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

const FAKE_ENV: &str = "NEKKO_INFER_FAKE_SERVER";

/// Not a test of its own: with the env var set, this process is a model
/// server on the port in its args. `/health` says "loading" for the first
/// 600 ms, then "ok"; chat completions stream five SSE chunks 100 ms apart;
/// a request for model `crash` makes it exit. A model named `timed...` ends
/// its stream with llama-server's `timings` chunk; `bench...` streams 4000
/// chunks with no pause, then `timings`.
#[test]
fn fake_model_server() {
    if std::env::var(FAKE_ENV).is_err() {
        return;
    }
    // The port rides as a second test-name filter, the one extra argument the
    // test harness accepts without complaint.
    let port: u16 = std::env::args().skip(1).find_map(|a| a.parse().ok()).unwrap();
    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async move {
        use axum::body::Body;
        use axum::response::IntoResponse;
        use axum::routing::{get, post};
        let started = Instant::now();
        let vlm = std::env::var("NEKKO_INFER_FAKE_VLM").ok();
        let expects_local_model = vlm.is_some();
        if vlm.as_deref() == Some("draft") {
            tokio::spawn(async {
                tokio::time::sleep(Duration::from_millis(800)).await;
                eprintln!("Drafter ready; speculative decoding enabled.");
            });
        }
        let app = axum::Router::new()
            .route(
                "/health",
                get(move || async move {
                    if expects_local_model {
                        return axum::Json(json!({ "status": "healthy", "model_ready": started.elapsed() >= Duration::from_millis(400) }));
                    }
                    if started.elapsed() < Duration::from_millis(600) {
                        axum::Json(json!({ "status": "loading model" }))
                    } else {
                        axum::Json(json!({ "status": "ok" }))
                    }
                }),
            )
            .route("/v1/completions", post(|axum::Json(body): axum::Json<Value>| async move { axum::Json(body) }))
            .route(
                "/v1/chat/completions",
                post(|body: axum::Json<Value>| async move {
                    if body.0["model"] == "crash" {
                        std::process::exit(3);
                    }
                    let model = body.0["model"].as_str().unwrap_or_default().to_string();
                    if model.starts_with("boom") {
                        return (
                            axum::http::StatusCode::BAD_REQUEST,
                            axum::Json(json!({ "error": { "message": "context too long", "type": "exceed_context_size_error" } })),
                        )
                            .into_response();
                    }
                    let tools = model.starts_with("tools");
                    let include_usage = body.0["stream_options"]["include_usage"] == true;
                    // A whole reply, for the translated routes (they always say `stream`). A model
                    // named `echo...` answers with the request it received, so a test can read
                    // what the router sent upstream.
                    if body.0["stream"] == false {
                        let message = if tools {
                            json!({ "role": "assistant", "content": null, "reasoning_content": "thinking",
                                "tool_calls": [{ "id": "call_9", "type": "function", "function": { "name": "ls", "arguments": "{\"path\":\"/\"}" } }] })
                        } else if model.starts_with("echo") {
                            json!({ "role": "assistant", "content": body.0.to_string() })
                        } else {
                            json!({ "role": "assistant", "content": "t0t1t2t3t4" })
                        };
                        let finish = if tools { "tool_calls" } else { "stop" };
                        return axum::Json(json!({ "choices": [{ "index": 0, "finish_reason": finish, "message": message }],
                            "usage": { "prompt_tokens": 7, "completion_tokens": 5 } }))
                        .into_response();
                    }
                    let bench = model.starts_with("bench");
                    let (tx, rx) = tokio::sync::mpsc::channel::<Result<bytes::Bytes, std::io::Error>>(8);
                    tokio::spawn(async move {
                        if tools {
                            let chunks = [
                                json!({ "choices": [{ "delta": { "reasoning_content": "thinking" } }] }),
                                json!({ "choices": [{ "delta": { "tool_calls": [{ "index": 0, "id": "call_9", "type": "function", "function": { "name": "ls", "arguments": "" } }] } }] }),
                                json!({ "choices": [{ "delta": { "tool_calls": [{ "index": 0, "function": { "arguments": "{\"path\":" } }] } }] }),
                                json!({ "choices": [{ "delta": { "tool_calls": [{ "index": 0, "function": { "arguments": "\"/\"}" } }] } }] }),
                                json!({ "choices": [{ "finish_reason": "tool_calls", "delta": {} }] }),
                                json!({ "choices": [], "usage": { "prompt_tokens": 7, "completion_tokens": 5 } }),
                            ];
                            for c in chunks {
                                if tx.send(Ok(format!("data: {c}\n\n").into())).await.is_err() {
                                    return;
                                }
                            }
                            let _ = tx.send(Ok("data: [DONE]\n\n".into())).await;
                            return;
                        }
                        for i in 0..(if bench { 4000 } else { 5 }) {
                            let chunk = format!(
                                "data: {}\n\n",
                                json!({ "choices": [{ "delta": { "content": format!("t{i}") } }] })
                            );
                            if tx.send(Ok(chunk.into())).await.is_err() {
                                return;
                            }
                            if !bench {
                                tokio::time::sleep(Duration::from_millis(100)).await;
                            }
                        }
                        if model.starts_with("timed") || bench {
                            let last = json!({ "choices": [{ "finish_reason": "stop", "delta": {} }],
                                "timings": { "prompt_n": 12, "prompt_ms": 30.0, "predicted_n": 5, "predicted_ms": 500.0 } });
                            let _ = tx.send(Ok(format!("data: {last}\n\n").into())).await;
                        }
                        if include_usage {
                            let usage = json!({ "choices": [], "usage": { "prompt_tokens": 7, "completion_tokens": 5 } });
                            let _ = tx.send(Ok(format!("data: {usage}\n\n").into())).await;
                        }
                        let _ = tx.send(Ok("data: [DONE]\n\n".into())).await;
                    });
                    let stream =
                        futures_util::stream::unfold(rx, |mut rx| async move { rx.recv().await.map(|c| (c, rx)) });
                    axum::response::Response::builder()
                        .header("content-type", "text/event-stream")
                        .body(Body::from_stream(stream))
                        .unwrap()
                        .into_response()
                }),
            );
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await.unwrap();
        println!("fake model server on {port}");
        axum::serve(listener, app).await.unwrap();
    });
}

fn spec(model: &str) -> SpawnSpec {
    SpawnSpec {
        model_id: model.into(),
        bin: std::env::current_exe().unwrap().to_string_lossy().into_owned(),
        args: vec!["--exact".into(), "fake_model_server".into(), "{port}".into(), "--nocapture".into()],
        env: [(FAKE_ENV.to_string(), "1".to_string())].into(),
        kind: Kind::Chat,
        health_path: "/health".into(),
        health_expect: Some("\"ok\"".into()),
        health_ready_log: None,
        upstream_model: None,
        budget_secs: Some(30),
        cwd: None,
        config_json: None,
    }
}

/// A policy that loads on demand by spawning the fake server.
struct Loader {
    sup: Arc<Supervisor>,
    loads: AtomicUsize,
}

impl Policy for Loader {
    fn load(&self, model: String, _image: bool) -> BoxFuture<Result<(), (u16, String)>> {
        self.loads.fetch_add(1, Ordering::SeqCst);
        let sup = self.sup.clone();
        Box::pin(async move {
            // Like the daemon's policy, which has no model by the name of a hosted one.
            if model == "unknown" || model.starts_with("claude-") || model.starts_with("gpt-") {
                return Err((404, "No model named unknown.".into()));
            }
            match sup.spawn(spec(&model)).await {
                SpawnOutcome::Ready { .. } => Ok(()),
                SpawnOutcome::Failed { message, .. } => Err((503, message)),
            }
        })
    }
    fn models(&self) -> BoxFuture<Result<Value, String>> {
        Box::pin(async { Ok(json!({ "object": "list", "data": [{ "id": "m1" }] })) })
    }
    fn model(&self, id: String) -> BoxFuture<Result<Option<Value>, String>> {
        Box::pin(async move { Ok((id == "m1").then(|| json!({ "id": "m1" }))) })
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn waits_for_ready_and_reports_the_process() {
    let sup = Arc::new(Supervisor::new());
    let t = Instant::now();
    let SpawnOutcome::Ready { port, pid } = sup.spawn(spec("m1")).await else { panic!("did not start") };
    // "loading model" for 600 ms must not count as ready.
    assert!(t.elapsed() >= Duration::from_millis(550), "ready after {:?}", t.elapsed());
    assert!(port > 0 && pid > 0);
    let list = sup.list();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].model_id, "m1");
    assert!(sup.kill("m1"));
    assert!(sup.list().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn mlx_dflash2_needs_http_readiness_and_a_loaded_draft_and_pins_requests() {
    let sup = Arc::new(Supervisor::new());
    let mut spec = spec("vlm");
    spec.health_expect = Some("\"model_ready\":true".into());
    spec.health_ready_log = Some("Drafter ready; speculative decoding enabled.".into());
    spec.upstream_model = Some("/local models/Qwen3.8-27B-4bit".into());
    spec.budget_secs = Some(2);
    spec.env.insert("NEKKO_INFER_FAKE_VLM".into(), "fallback".into());
    let SpawnOutcome::Failed { message, .. } = sup.spawn(spec.clone()).await else {
        panic!("target-only was reported ready")
    };
    assert!(message.contains("did not confirm"), "{message}");
    assert!(sup.is_empty());

    spec.env.insert("NEKKO_INFER_FAKE_VLM".into(), "draft".into());
    let started = Instant::now();
    assert!(matches!(sup.spawn(spec).await, SpawnOutcome::Ready { .. }));
    assert!(started.elapsed() >= Duration::from_millis(800));
    let loader = Arc::new(Loader { sup: sup.clone(), loads: AtomicUsize::new(0) });
    let router = EngineRouter::new(sup.clone(), loader.clone());
    router.serve(ServeConfig { port: 0, host: "127.0.0.1".into(), api_key: None, cors_origins: vec![] }).await.unwrap();
    let url = format!("http://127.0.0.1:{}/v1/completions", router.serving().unwrap().port);
    let http = reqwest::Client::new();
    for body in [json!({ "model": "vlm", "prompt": "hi" }), json!({ "prompt": "hi" })] {
        let echoed: Value =
            http.post(&url).json(&body).send().await.unwrap().error_for_status().unwrap().json().await.unwrap();
        assert_eq!(echoed, json!({ "model": "/local models/Qwen3.8-27B-4bit", "prompt": "hi" }));
    }
    let adapter = http.post(&url).json(&json!({ "model": "vlm", "adapter_path": "adapter" })).send().await.unwrap();
    assert_eq!(adapter.status(), 400);
    assert_eq!(loader.loads.load(Ordering::SeqCst), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_process_that_exits_during_load_fails_with_its_log() {
    let sup = Arc::new(Supervisor::new());
    let mut bad = spec("broken");
    bad.args = vec!["--no-such-test-filter-flag".into()];
    let SpawnOutcome::Failed { message, .. } = sup.spawn(bad).await else {
        panic!("a broken server was reported ready")
    };
    assert!(message.contains("exited"), "{message}");
    assert!(sup.list().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn streams_through_the_router_and_loads_on_demand() {
    let sup = Arc::new(Supervisor::new());
    let loader = Arc::new(Loader { sup: sup.clone(), loads: AtomicUsize::new(0) });
    let router = EngineRouter::new(sup.clone(), loader.clone());
    // Port 0: the router binds an OS-assigned port and reports it. Picking a
    // "free" port first and binding it later raced the parallel tests' fake
    // model servers for it ("Port ... is already in use").
    router
        .serve(ServeConfig { port: 0, host: "127.0.0.1".into(), api_key: Some("k".into()), cors_origins: vec![] })
        .await
        .unwrap();
    let port = router.serving().unwrap().port;
    let http = reqwest::Client::new();
    let base = format!("http://127.0.0.1:{port}");

    // Health needs no key; everything else does.
    assert_eq!(http.get(format!("{base}/health")).send().await.unwrap().status(), 200);
    assert_eq!(http.get(format!("{base}/v1/models")).send().await.unwrap().status(), 401);
    let models: Value =
        http.get(format!("{base}/v1/models")).bearer_auth("k").send().await.unwrap().json().await.unwrap();
    assert_eq!(models["data"][0]["id"], "m1");

    // Not loaded: the policy loads it, then the reply streams through.
    let started = Instant::now();
    let mut res = http
        .post(format!("{base}/v1/chat/completions"))
        .bearer_auth("k")
        .json(&json!({ "model": "m1", "stream": true, "messages": [] }))
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 200);
    let mut first_chunk_at = None;
    let mut text = String::new();
    while let Some(chunk) = res.chunk().await.unwrap() {
        first_chunk_at.get_or_insert(started.elapsed());
        text.push_str(&String::from_utf8_lossy(&chunk));
    }
    let total = started.elapsed();
    assert!(text.contains("t0") && text.contains("t4") && text.contains("[DONE]"), "{text}");
    // Streamed, not buffered: the first chunk arrived well before the end.
    assert!(total - first_chunk_at.unwrap() >= Duration::from_millis(300), "first {first_chunk_at:?} of {total:?}");
    assert_eq!(loader.loads.load(Ordering::SeqCst), 1);

    // Loaded now: no second load, and nothing counted in flight afterwards.
    let again = http
        .post(format!("{base}/v1/chat/completions"))
        .bearer_auth("k")
        .json(&json!({ "model": "m1", "messages": [] }))
        .send()
        .await
        .unwrap();
    assert_eq!(again.status(), 200);
    let _ = again.bytes().await.unwrap();
    assert_eq!(loader.loads.load(Ordering::SeqCst), 1);
    assert_eq!(sup.list()[0].active_requests, 0);

    // Unknown models get the policy's answer.
    let unknown = http
        .post(format!("{base}/v1/chat/completions"))
        .bearer_auth("k")
        .json(&json!({ "model": "unknown", "messages": [] }))
        .send()
        .await
        .unwrap();
    assert_eq!(unknown.status(), 404);

    // Image route against a chat model is refused, not proxied.
    let wrong = http
        .post(format!("{base}/v1/images/generations"))
        .bearer_auth("k")
        .json(&json!({ "model": "m1", "prompt": "cat" }))
        .send()
        .await
        .unwrap();
    assert_eq!(wrong.status(), 400);

    // Serving the same config again is a no-op, and the model keeps running.
    router
        .serve(ServeConfig { port, host: "127.0.0.1".into(), api_key: Some("k".into()), cors_origins: vec![] })
        .await
        .unwrap();
    assert_eq!(sup.list().len(), 1);
    router.stop();
    sup.kill_all();
}

/// A decision service that answers when "loaded" and echoes the question ids.
struct FakeDecisions {
    loaded: bool,
}

impl Decisions for FakeDecisions {
    fn decide(&self, body: Value) -> BoxFuture<Result<Value, (u16, String)>> {
        let loaded = self.loaded;
        Box::pin(async move {
            if !loaded {
                return Err((409, "No decision model is loaded.".into()));
            }
            let ids: Vec<String> =
                body["questions"].as_object().map(|q| q.keys().cloned().collect()).unwrap_or_default();
            Ok(
                json!({ "model": "laya", "answers": ids.iter().map(|id| (id.clone(), json!({ "type": "noul", "noul": 0.5 }))).collect::<serde_json::Map<_, _>>(), "usage": { "input_tokens": 1, "output_tokens": 0 } }),
            )
        })
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn decisions_are_answered_in_process_behind_the_same_auth_and_cors() {
    let sup = Arc::new(Supervisor::new());
    let loader = Arc::new(Loader { sup: sup.clone(), loads: AtomicUsize::new(0) });
    let http = reqwest::Client::new();
    let body = json!({ "state": "hi", "questions": { "b": { "type": "noul", "instructions": "?" }, "a": { "type": "noul", "instructions": "?" } } });
    let config = |port| ServeConfig {
        port,
        host: "127.0.0.1".into(),
        api_key: Some("k".into()),
        cors_origins: vec!["http://app.test".into()],
    };

    // No decision service at all: a clear 409, never a proxy attempt.
    let bare = EngineRouter::new(sup.clone(), loader.clone());
    bare.serve(config(0)).await.unwrap();
    let port = bare.serving().unwrap().port;
    let res =
        http.post(format!("http://127.0.0.1:{port}/v1/decisions")).bearer_auth("k").json(&body).send().await.unwrap();
    assert_eq!(res.status(), 409);
    let err: Value = res.json().await.unwrap();
    assert!(err["error"]["message"].as_str().unwrap().contains("No decision model"), "{err}");
    bare.stop();

    for loaded in [false, true] {
        let router = EngineRouter::new(sup.clone(), loader.clone()).with_decisions(Arc::new(FakeDecisions { loaded }));
        router.serve(config(0)).await.unwrap();
        let port = router.serving().unwrap().port;
        let base = format!("http://127.0.0.1:{port}");
        assert_eq!(http.post(format!("{base}/v1/decisions")).json(&body).send().await.unwrap().status(), 401);
        for path in ["/v1/decisions", "/v1/systemone"] {
            let res = http
                .post(format!("{base}{path}"))
                .bearer_auth("k")
                .header("origin", "http://app.test")
                .json(&body)
                .send()
                .await
                .unwrap();
            assert_eq!(res.headers().get("access-control-allow-origin").unwrap(), "http://app.test");
            if !loaded {
                assert_eq!(res.status(), 409);
                continue;
            }
            assert_eq!(res.status(), 200);
            let text = res.text().await.unwrap();
            // Question order survives the round trip (b before a).
            assert!(text.find("\"b\"").unwrap() < text.find("\"a\"").unwrap(), "{text}");
        }
        let get = http.get(format!("{base}/v1/decisions")).bearer_auth("k").send().await.unwrap();
        assert_eq!(get.status(), 405);
        let junk = http.post(format!("{base}/v1/decisions")).bearer_auth("k").body("nope").send().await.unwrap();
        assert_eq!(junk.status(), 400);
        router.stop();
    }
    assert_eq!(loader.loads.load(Ordering::SeqCst), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_model_server_that_dies_is_forgotten() {
    let sup = Arc::new(Supervisor::new());
    let SpawnOutcome::Ready { port, .. } = sup.spawn(spec("crash")).await else { panic!("did not start") };
    let _ = reqwest::Client::new()
        .post(format!("http://127.0.0.1:{port}/v1/chat/completions"))
        .json(&json!({ "model": "crash" }))
        .send()
        .await;
    let deadline = Instant::now() + Duration::from_secs(10);
    while !sup.list().is_empty() {
        assert!(Instant::now() < deadline, "a dead model server stayed listed");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// Collects what the router reports.
#[derive(Default)]
struct Samples(std::sync::Mutex<Vec<(String, nekko_infer::DecodeSample)>>);

impl nekko_infer::Meter for Samples {
    fn decoded(&self, model_id: String, sample: nekko_infer::DecodeSample) {
        self.0.lock().unwrap().push((model_id, sample));
    }
}

async fn serve_metered(meter: Option<Arc<Samples>>) -> (Arc<Supervisor>, EngineRouter, u16) {
    let sup = Arc::new(Supervisor::new());
    let loader = Arc::new(Loader { sup: sup.clone(), loads: AtomicUsize::new(0) });
    let mut router = EngineRouter::new(sup.clone(), loader);
    if let Some(m) = meter {
        router = router.with_meter(m);
    }
    let port = free_port();
    router.serve(ServeConfig { port, host: "127.0.0.1".into(), api_key: None, cors_origins: vec![] }).await.unwrap();
    (sup, router, port)
}

fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
}

async fn chat(port: u16, model: &str) -> String {
    reqwest::Client::new()
        .post(format!("http://127.0.0.1:{port}/v1/chat/completions"))
        .json(&json!({ "model": model, "stream": true, "messages": [] }))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn tells_the_meter_how_fast_each_reply_decoded() {
    let samples = Arc::new(Samples::default());
    let (sup, router, port) = serve_metered(Some(samples.clone())).await;
    let body = chat(port, "timed-a").await;
    // The client gets every byte, timings included, unchanged.
    assert!(body.contains("\"timings\"") && body.ends_with("data: [DONE]\n\n"), "{body}");
    let got = samples.0.lock().unwrap().clone();
    assert_eq!(got.len(), 1, "{got:?}");
    assert_eq!(got[0].0, "timed-a");
    assert_eq!(
        (got[0].1.predicted_n, got[0].1.predicted_ms, got[0].1.prompt_n, got[0].1.concurrent),
        (5.0, 500.0, 12.0, 1)
    );

    // A reply without timings is not a sample.
    chat(port, "m-plain").await;
    assert_eq!(samples.0.lock().unwrap().len(), 1);

    // Two at once on one model: each says it shared the model.
    samples.0.lock().unwrap().clear();
    let (a, b) = tokio::join!(chat(port, "timed-a"), chat(port, "timed-a"));
    assert!(a.contains("timings") && b.contains("timings"));
    let got = samples.0.lock().unwrap().clone();
    assert_eq!(got.len(), 2);
    assert!(got.iter().any(|(_, s)| s.concurrent == 2), "{got:?}");
    router.stop();
    sup.kill_all();
}

/// Throughput through the router with and without a meter, the same binary,
/// alternating runs. `cargo test -p nekko-infer --release --test router -- --ignored --nocapture meter_cost`
#[tokio::test(flavor = "multi_thread")]
#[ignore = "a measurement, not a check"]
async fn meter_cost() {
    let samples = Arc::new(Samples::default());
    let (sup_a, plain, port_a) = serve_metered(None).await;
    let (sup_b, metered, port_b) = serve_metered(Some(samples.clone())).await;
    // Load both before timing anything.
    chat(port_a, "bench-a").await;
    chat(port_b, "bench-b").await;
    let mut times: [Vec<f64>; 2] = [Vec::new(), Vec::new()];
    for _ in 0..15 {
        for (i, (port, model)) in [(port_a, "bench-a"), (port_b, "bench-b")].iter().enumerate() {
            let t = Instant::now();
            let body = chat(*port, model).await;
            times[i].push(t.elapsed().as_secs_f64() * 1000.0);
            assert!(body.len() > 200_000);
        }
    }
    let median = |v: &mut Vec<f64>| {
        v.sort_by(f64::total_cmp);
        v[v.len() / 2]
    };
    let (a, b) = (median(&mut times[0]), median(&mut times[1]));
    println!(
        "4000-chunk stream, median of 15: without meter {a:.2} ms, with meter {b:.2} ms ({:+.1}%)",
        (b - a) / a * 100.0
    );
    assert_eq!(samples.0.lock().unwrap().len(), 16);
    plain.stop();
    metered.stop();
    sup_a.kill_all();
    sup_b.kill_all();
}

/// Reads server-sent events into `(event, data)`.
fn events(text: &str) -> Vec<(String, Value)> {
    text.split("\n\n")
        .filter(|b| b.contains("data: "))
        .map(|block| {
            let event = block.lines().find_map(|l| l.strip_prefix("event: ")).unwrap_or_default().to_string();
            let data = block.lines().find_map(|l| l.strip_prefix("data: ")).unwrap();
            (event, serde_json::from_str(data).unwrap())
        })
        .collect()
}

async fn serve_compat(key: Option<&str>) -> (Arc<Supervisor>, EngineRouter, String) {
    let sup = Arc::new(Supervisor::new());
    let loader = Arc::new(Loader { sup: sup.clone(), loads: AtomicUsize::new(0) });
    let router = EngineRouter::new(sup.clone(), loader);
    router
        .serve(ServeConfig { port: 0, host: "127.0.0.1".into(), api_key: key.map(Into::into), cors_origins: vec![] })
        .await
        .unwrap();
    let base = format!("http://127.0.0.1:{}", router.serving().unwrap().port);
    (sup, router, base)
}

#[tokio::test(flavor = "multi_thread")]
async fn serves_the_anthropic_messages_api() {
    let (sup, router, base) = serve_compat(Some("k")).await;
    let http = reqwest::Client::new();
    let url = format!("{base}/v1/messages");
    let ask =
        json!({ "model": "claude-sonnet-4", "max_tokens": 50, "messages": [{ "role": "user", "content": "hi" }] });

    // Auth: Claude Code sends the key as x-api-key (ANTHROPIC_API_KEY) or a bearer token
    // (ANTHROPIC_AUTH_TOKEN); a wrong one gets Anthropic's error shape.
    let denied = http.post(&url).header("x-api-key", "nope").json(&ask).send().await.unwrap();
    assert_eq!(denied.status(), 401);
    let denied: Value = denied.json().await.unwrap();
    assert_eq!(
        (denied["type"].clone(), denied["error"]["type"].clone()),
        (json!("error"), json!("authentication_error"))
    );
    assert_eq!(http.get(&url).bearer_auth("k").send().await.unwrap().status(), 405);

    // Nothing is loaded and `claude-sonnet-4` is not a model here: say what to set.
    let none = http.post(&url).bearer_auth("k").json(&ask).send().await.unwrap();
    assert_eq!(none.status(), 404);
    let none: Value = none.json().await.unwrap();
    assert_eq!(none["error"]["type"], "not_found_error");
    assert!(none["error"]["message"].as_str().unwrap().contains("ANTHROPIC_MODEL"), "{none}");

    // A real model name loads it on demand; the unknown name then stands in for the loaded one.
    let echo = json!({ "model": "echo-a", "max_tokens": 50, "system": "Be brief.", "temperature": 0.5,
        "tools": [{ "name": "ls", "description": "List", "input_schema": { "type": "object" } }],
        "messages": [{ "role": "user", "content": "hi" }] });
    let res = http
        .post(&url)
        .header("x-api-key", "k")
        .header("anthropic-version", "2023-06-01")
        .json(&echo)
        .send()
        .await
        .unwrap();
    assert_eq!(res.status(), 200);
    let msg: Value = res.json().await.unwrap();
    assert_eq!(
        (msg["type"].clone(), msg["role"].clone(), msg["model"].clone(), msg["stop_reason"].clone()),
        (json!("message"), json!("assistant"), json!("echo-a"), json!("end_turn"))
    );
    assert_eq!(msg["usage"], json!({ "input_tokens": 7, "output_tokens": 5 }));
    let seen: Value = serde_json::from_str(msg["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(seen["model"], "echo-a");
    assert_eq!(
        seen["messages"],
        json!([{ "role": "system", "content": "Be brief." }, { "role": "user", "content": "hi" }])
    );
    assert_eq!(seen["tools"][0]["function"]["name"], "ls");
    assert_eq!(seen["temperature"], 0.5);
    assert_eq!(seen["stream"], false);

    let res = http.post(&url).bearer_auth("k").json(&ask).send().await.unwrap();
    assert_eq!(res.status(), 200);
    assert_eq!(res.headers()["x-nekko-model"], "echo-a");
    let msg: Value = res.json().await.unwrap();
    assert_eq!(msg["model"], "claude-sonnet-4");
    assert_eq!(sup.list().len(), 1);

    // Streaming: Anthropic's events, text first.
    let mut streamed = ask.clone();
    streamed["stream"] = json!(true);
    let res = http.post(&url).bearer_auth("k").json(&streamed).send().await.unwrap();
    assert!(res.headers()["content-type"].to_str().unwrap().starts_with("text/event-stream"));
    let evs = events(&res.text().await.unwrap());
    let names: Vec<&str> = evs.iter().map(|(n, _)| n.as_str()).collect();
    assert_eq!(names[..4], ["message_start", "ping", "content_block_start", "content_block_delta"]);
    assert_eq!(names[names.len() - 3..], ["content_block_stop", "message_delta", "message_stop"]);
    let text: String = evs.iter().filter_map(|(_, d)| d["delta"]["text"].as_str()).collect();
    assert_eq!(text, "t0t1t2t3t4");
    let delta = &evs[evs.len() - 2].1;
    assert_eq!(delta["usage"], json!({ "input_tokens": 7, "output_tokens": 5 }));

    // Tool use, whole and streamed.
    let mut tools = json!({ "model": "tools-a", "max_tokens": 50, "messages": [{ "role": "user", "content": "ls" }],
        "tools": [{ "name": "ls", "input_schema": { "type": "object" } }] });
    let msg: Value = http.post(&url).bearer_auth("k").json(&tools).send().await.unwrap().json().await.unwrap();
    assert_eq!(msg["stop_reason"], "tool_use");
    assert_eq!(msg["content"][0]["type"], "thinking");
    assert_eq!(
        msg["content"][1],
        json!({ "type": "tool_use", "id": "call_9", "name": "ls", "input": { "path": "/" } })
    );
    tools["stream"] = json!(true);
    let evs = events(&http.post(&url).bearer_auth("k").json(&tools).send().await.unwrap().text().await.unwrap());
    let json_parts: String = evs.iter().filter_map(|(_, d)| d["delta"]["partial_json"].as_str()).collect();
    assert_eq!(json_parts, "{\"path\":\"/\"}");
    assert_eq!(evs[evs.len() - 2].1["delta"]["stop_reason"], "tool_use");

    // The model server's own error comes back in Anthropic's shape with its status.
    let boom = http
        .post(&url)
        .bearer_auth("k")
        .json(&json!({ "model": "boom-a", "messages": [{ "role": "user", "content": "x" }] }))
        .send()
        .await
        .unwrap();
    assert_eq!(boom.status(), 400);
    let boom: Value = boom.json().await.unwrap();
    assert_eq!(
        (boom["type"].clone(), boom["error"]["type"].clone(), boom["error"]["message"].clone()),
        (json!("error"), json!("invalid_request_error"), json!("context too long"))
    );
    let bad = http.post(&url).bearer_auth("k").json(&json!({ "model": "echo-a" })).send().await.unwrap();
    assert_eq!(bad.status(), 400);

    // count_tokens needs the same key, loads nothing, and answers a number.
    let count_url = format!("{base}/v1/messages/count_tokens");
    assert_eq!(http.post(&count_url).json(&ask).send().await.unwrap().status(), 401);
    let before = sup.list().len();
    let n: Value = http.post(&count_url).bearer_auth("k").json(&ask).send().await.unwrap().json().await.unwrap();
    assert!(n["input_tokens"].as_u64().unwrap() > 0, "{n}");
    assert_eq!(sup.list().len(), before);
    router.stop();
    sup.kill_all();
}

#[tokio::test(flavor = "multi_thread")]
async fn serves_the_openai_responses_api() {
    let (sup, router, base) = serve_compat(Some("k")).await;
    let http = reqwest::Client::new();
    let url = format!("{base}/v1/responses");
    let ask = json!({ "model": "gpt-5-codex", "instructions": "You are Codex.", "input": "hi", "stream": false });

    let denied = http.post(&url).json(&ask).send().await.unwrap();
    assert_eq!(denied.status(), 401);
    let none = http.post(&url).bearer_auth("k").json(&ask).send().await.unwrap();
    assert_eq!(none.status(), 404);
    let none: Value = none.json().await.unwrap();
    assert_eq!(none["error"]["type"], "not_found_error");
    assert_eq!(http.get(&url).bearer_auth("k").send().await.unwrap().status(), 405);

    let echo = json!({ "model": "echo-a", "instructions": "You are Codex.", "stream": false, "store": false,
        "tools": [{ "type": "function", "name": "ls", "parameters": { "type": "object" } }],
        "input": [
            { "type": "message", "role": "user", "content": [{ "type": "input_text", "text": "list" }] },
            { "type": "function_call", "call_id": "c1", "name": "ls", "arguments": "{}" },
            { "type": "function_call_output", "call_id": "c1", "output": "a.txt" } ] });
    let res = http.post(&url).bearer_auth("k").json(&echo).send().await.unwrap();
    assert_eq!(res.status(), 200);
    let r: Value = res.json().await.unwrap();
    assert_eq!(
        (r["object"].clone(), r["status"].clone(), r["model"].clone()),
        (json!("response"), json!("completed"), json!("echo-a"))
    );
    assert_eq!(r["usage"]["total_tokens"], 12);
    let seen: Value = serde_json::from_str(r["output"][0]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(seen["messages"][0], json!({ "role": "system", "content": "You are Codex." }));
    assert_eq!(seen["messages"][2]["tool_calls"][0]["id"], "c1");
    assert_eq!(seen["messages"][3], json!({ "role": "tool", "tool_call_id": "c1", "content": "a.txt" }));

    // A model name this server does not have stands in for the loaded one.
    let r: Value = http.post(&url).bearer_auth("k").json(&ask).send().await.unwrap().json().await.unwrap();
    assert_eq!(r["model"], "gpt-5-codex");
    let seen: Value = serde_json::from_str(r["output"][0]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(seen["model"], "echo-a");

    // Streaming: the `response.*` events, ending in response.completed.
    let mut streamed = ask.clone();
    streamed["stream"] = json!(true);
    let evs = events(&http.post(&url).bearer_auth("k").json(&streamed).send().await.unwrap().text().await.unwrap());
    assert_eq!(evs[0].0, "response.created");
    assert_eq!(evs.last().unwrap().0, "response.completed");
    let text: String = evs
        .iter()
        .filter(|(n, _)| n == "response.output_text.delta")
        .filter_map(|(_, d)| d["delta"].as_str())
        .collect();
    assert_eq!(text, "t0t1t2t3t4");
    let done = &evs.last().unwrap().1["response"];
    assert_eq!(done["output"][0]["content"][0]["text"], "t0t1t2t3t4");
    assert_eq!(done["usage"]["output_tokens"], 5);

    // Function calls, whole and streamed.
    let mut tools = json!({ "model": "tools-a", "stream": false, "input": "ls",
        "tools": [{ "type": "function", "name": "ls", "parameters": { "type": "object" } }] });
    let r: Value = http.post(&url).bearer_auth("k").json(&tools).send().await.unwrap().json().await.unwrap();
    assert_eq!(r["output"][0]["type"], "reasoning");
    assert_eq!(
        (r["output"][1]["type"].clone(), r["output"][1]["call_id"].clone(), r["output"][1]["arguments"].clone()),
        (json!("function_call"), json!("call_9"), json!("{\"path\":\"/\"}"))
    );
    tools["stream"] = json!(true);
    let evs = events(&http.post(&url).bearer_auth("k").json(&tools).send().await.unwrap().text().await.unwrap());
    let args: String = evs
        .iter()
        .filter(|(n, _)| n == "response.function_call_arguments.delta")
        .filter_map(|(_, d)| d["delta"].as_str())
        .collect();
    assert_eq!(args, "{\"path\":\"/\"}");
    let last = &evs.last().unwrap().1["response"]["output"];
    assert_eq!(last[1]["type"], "function_call");

    // Errors: the model server's, and a request this server cannot take.
    let boom = http.post(&url).bearer_auth("k").json(&json!({ "model": "boom-a", "input": "x" })).send().await.unwrap();
    assert_eq!(boom.status(), 400);
    let boom: Value = boom.json().await.unwrap();
    assert_eq!(boom["error"]["message"], "context too long");
    let chained = http
        .post(&url)
        .bearer_auth("k")
        .json(&json!({ "model": "echo-a", "input": "x", "previous_response_id": "resp_1" }))
        .send()
        .await
        .unwrap();
    assert_eq!(chained.status(), 400);
    router.stop();
    sup.kill_all();
}

/// With no key, a page in the user's browser must not be able to use the
/// models: not under a name of its own, nor by posting to the port.
#[tokio::test(flavor = "multi_thread")]
async fn a_web_page_cannot_use_a_server_without_a_key() {
    let sup = Arc::new(Supervisor::new());
    let loader = Arc::new(Loader { sup: sup.clone(), loads: AtomicUsize::new(0) });
    let router = EngineRouter::new(sup, loader.clone());
    let config = |api_key: Option<&str>| ServeConfig {
        port: 0,
        host: "127.0.0.1".into(),
        api_key: api_key.map(str::to_string),
        cors_origins: vec!["https://listed.example".into()],
    };
    router.serve(config(None)).await.unwrap();
    let port = router.serving().unwrap().port;
    let http = reqwest::Client::new();
    let status = async |headers: &[(&str, &str)]| {
        let mut req = http.get(format!("http://127.0.0.1:{port}/v1/models"));
        for (k, v) in headers {
            req = req.header(*k, *v);
        }
        req.send().await.unwrap().status().as_u16()
    };
    for ok in [
        &[][..],
        &[("host", "localhost:1")],
        &[("host", "[::1]:1")],
        &[("host", "host.docker.internal:1")],
        &[("origin", "http://localhost:3000")],
        &[("origin", "http://[::1]:3000")],
        &[("origin", "https://listed.example")],
        &[("origin", "vscode-webview://abc")],
    ] {
        assert_eq!(status(ok).await, 200, "{ok:?}");
    }
    for bad in [
        &[("host", "page.example:1")][..],
        &[("host", "localhost.page.example")],
        &[("host", "127.0.0.1.page.example")],
        &[("origin", "https://page.example")],
        &[("origin", "http://127.0.0.1.page.example")],
        &[("origin", "null")],
    ] {
        assert_eq!(status(bad).await, 403, "{bad:?}");
    }
    let posted = http
        .post(format!("http://127.0.0.1:{port}/v1/chat/completions"))
        .header("origin", "https://page.example")
        .header("content-type", "text/plain")
        .body(r#"{"model":"m1"}"#)
        .send()
        .await
        .unwrap();
    assert_eq!(posted.status(), 403);
    assert_eq!(loader.loads.load(Ordering::SeqCst), 0, "nothing was loaded for it");

    // A key already keeps pages out, so a proxy may use any name.
    router.stop();
    router.serve(config(Some("k"))).await.unwrap();
    let port = router.serving().unwrap().port;
    let url = format!("http://127.0.0.1:{port}/v1/models");
    let res = http.get(url).header("host", "models.example").bearer_auth("k").send().await.unwrap();
    assert_eq!(res.status(), 200);
}
