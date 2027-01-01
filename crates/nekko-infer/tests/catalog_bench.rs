//! Local HTTP measurement, no GPU, production service or user data required.
//! cargo test --release -p nekko-infer --test catalog_bench -- --ignored --nocapture
use nekko_infer::{BoxFuture, EngineRouter, Policy, ServeConfig, Supervisor};
use serde_json::{Value, json};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

#[derive(Default)]
struct Catalog(AtomicUsize);
impl Policy for Catalog {
    fn models(&self) -> BoxFuture<Result<Value, String>> {
        self.0.fetch_add(1, Ordering::Relaxed);
        Box::pin(async {
            // Stand in for a library read. Construct and serialize real model rows.
            tokio::time::sleep(Duration::from_millis(5)).await;
            let rows: Vec<_> =
                (0..256).map(|id| json!({"object":"model", "id":format!("model-{id}"), "loaded":false})).collect();
            Ok(json!({"object":"list", "data":rows}))
        })
    }
    fn model(&self, _: String) -> BoxFuture<Result<Option<Value>, String>> {
        unreachable!()
    }
    fn load(&self, _: String, _: bool) -> BoxFuture<Result<(), (u16, String)>> {
        unreachable!()
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "loopback benchmark"]
async fn catalog_bursts() {
    let catalog = Arc::new(Catalog::default());
    let router = EngineRouter::new(Arc::new(Supervisor::new()), catalog.clone());
    router
        .serve(ServeConfig { port: 0, host: "127.0.0.1".into(), api_key: Some("test".into()), cors_origins: vec![] })
        .await
        .unwrap();
    let url = format!("http://127.0.0.1:{}/v1/models", router.serving().unwrap().port);
    let http = reqwest::Client::builder().no_proxy().timeout(Duration::from_secs(5)).build().unwrap();
    let read = || async {
        let start = Instant::now();
        let reply = http.get(&url).bearer_auth("test").send().await.unwrap();
        assert_eq!(reply.status(), 200);
        let bytes = reply.bytes().await.unwrap();
        let us = start.elapsed().as_micros();
        (us, bytes)
    };
    let (_, expected) = read().await;
    assert_eq!(serde_json::from_slice::<Value>(&expected).unwrap()["data"].as_array().unwrap().len(), 256);
    for width in [1, 8, 32, 64] {
        let burst = || futures_util::future::join_all((0..width).map(|_| read()));
        burst().await;
        catalog.0.store(0, Ordering::Relaxed);
        let mut times = Vec::new();
        let start = Instant::now();
        for _ in 0..40 {
            for (us, bytes) in burst().await {
                assert_eq!(bytes, expected);
                times.push(us);
            }
        }
        let rps = times.len() as f64 / start.elapsed().as_secs_f64();
        times.sort_unstable();
        let p = |percent: usize| times[(times.len() * percent).div_ceil(100) - 1];
        println!(
            "width={width} requests={} reads={} p50_us={} p95_us={} p99_us={} rps={rps:.1}",
            times.len(),
            catalog.0.load(Ordering::Relaxed),
            p(50),
            p(95),
            p(99)
        );
    }
    router.stop();
}
