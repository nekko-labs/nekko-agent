use super::*;
use base64::Engine;
use std::sync::atomic::AtomicUsize;

struct Rig {
    dir: PathBuf,
    ocr: Arc<Ocr>,
    /// Pages sent to the model.
    asked: Arc<AtomicUsize>,
    /// `Range` headers seen.
    ranges: Arc<Mutex<Vec<String>>>,
    /// The user chose to install what files need.
    auto: Arc<AtomicBool>,
}

impl Drop for Rig {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn sha(b: &[u8]) -> String {
    Sha256::digest(b).iter().map(|x| format!("{x:02x}")).collect()
}

const MODEL: &[u8] = b"a model of some bytes";
const PROJECTOR: &[u8] = b"a projector";

/// A loopback host with the two files, a stalled one, and a model that reads every picture the same.
async fn rig(name: &str, model_url: &str, model_hash: Option<&str>) -> Rig {
    use axum::{Json, Router, http::HeaderMap, http::StatusCode, routing::get, routing::post};
    let dir = std::env::temp_dir().join(format!("nekkod-ocr-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let asked = Arc::new(AtomicUsize::new(0));
    let ranges: Arc<Mutex<Vec<String>>> = Arc::default();
    let (count, seen) = (asked.clone(), ranges.clone());
    let app = Router::new()
        .route(
            "/model",
            get(move |headers: HeaderMap| {
                let range = headers.get("range").map(|r| r.to_str().unwrap().to_string());
                let from = range.as_deref().map_or(0, |r| r[6..r.len() - 1].parse::<usize>().unwrap());
                lock(&seen).extend(range);
                let status = if from > 0 { StatusCode::PARTIAL_CONTENT } else { StatusCode::OK };
                std::future::ready((status, MODEL[from..].to_vec()))
            }),
        )
        .route("/projector", get(|| std::future::ready(PROJECTOR.to_vec())))
        .route(
            "/stall",
            get(|| async {
                tokio::time::sleep(Duration::from_secs(60)).await;
                "late"
            }),
        )
        .route(
            "/v1/chat/completions",
            post(move |Json(body): Json<Value>| {
                count.fetch_add(1, Ordering::SeqCst);
                let picture = body["messages"][0]["content"][0]["image_url"]["url"].as_str().unwrap();
                assert!(picture.starts_with("data:image/png;base64,"), "{picture:.40}");
                // By its width, a long page (60) or a photo without text (2).
                let png = base64::engine::general_purpose::STANDARD.decode(&picture[22..]).unwrap();
                let width = image::load_from_memory(&png).unwrap().width();
                let (long, unsure) = (width == 60, width == 2);
                let probe = body["max_tokens"] == 64;
                let certainty = if unsure { -0.39 } else { -0.003 };
                std::future::ready(Json(json!({ "choices": [{
                    "finish_reason": if long && probe { "length" } else { "stop" },
                    "message": { "content": if long && !probe { "# 見積書\nthe whole page" } else { "<think>\n\n</think>\n\n領収書 ¥1,200\n" } },
                    "logprobs": { "content": [{ "token": "<think>", "logprob": -9.0 }, { "token": "領", "logprob": certainty }] },
                }] })))
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let part = |name, path: &str, bytes: &[u8], hash: Option<&str>| Part {
        name,
        url: format!("{base}{path}"),
        sha256: hash.map_or_else(|| sha(bytes), str::to_string),
        bytes: bytes.len() as u64,
    };
    let sources = Sources {
        model: part("model.gguf", model_url, MODEL, model_hash),
        projector: part("projector.gguf", "/projector", PROJECTOR, None),
        endpoint: Some(base.clone()),
    };
    let auto = Arc::new(AtomicBool::new(false));
    let chosen = auto.clone();
    let ocr = Ocr::new(dir.join("ocr"), None, sources, move || chosen.load(Ordering::SeqCst));
    Rig { ocr, dir, asked, ranges, auto }
}

async fn settle(ocr: &Arc<Ocr>) -> Value {
    for _ in 0..400 {
        let s = ocr.status();
        if s["installing"] == json!(false) {
            return s;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("install never settled");
}

#[tokio::test]
async fn installs_reads_a_photo_once_and_uninstalls() {
    let r = rig("install", "/model", None).await;
    let picture = r.dir.join("receipt.png");
    image::RgbImage::from_pixel(40, 20, image::Rgb([200, 10, 10])).save(&picture).unwrap();
    let path = picture.to_str().unwrap();
    assert!(r.ocr.recognize(path).await.unwrap_err().contains("not installed"));

    assert_eq!(r.ocr.install()["installing"], json!(true));
    let s = settle(&r.ocr).await;
    assert_eq!((s["installed"].clone(), s.get("error")), (json!(true), None), "{s}");
    assert!(r.dir.join("ocr/THIRD-PARTY-NOTICES.txt").is_file());

    for _ in 0..2 {
        let pdf = r.ocr.recognize(path).await.unwrap();
        assert_eq!((pdf.pages.as_slice(), pdf.recognized), (&["領収書 ¥1,200".to_string()][..], true));
    }
    assert_eq!(r.asked.load(Ordering::SeqCst), 1, "an unchanged file is read once");
    // The chip learns that there is text, never the text.
    assert_eq!(r.ocr.route("ocr:read", &[json!(path)]).await.unwrap(), json!({ "state": "text", "pages": 1 }));

    // Text the model is unsure of is made up, so it is no text.
    let sunset = r.dir.join("sunset.png");
    image::RgbImage::from_pixel(2, 2, image::Rgb([200, 10, 10])).save(&sunset).unwrap();
    let read = r.ocr.route("ocr:read", &[json!(sunset)]).await.unwrap();
    assert_eq!(read, json!({ "state": "scan", "pages": 1 }));
    // A page longer than the first look is read to its end.
    let page = r.dir.join("page.png");
    image::RgbImage::from_fn(60, 60, |x, y| image::Rgb([(x * y) as u8, (x * 7 + y * 13) as u8, (x ^ y) as u8]))
        .save(&page)
        .unwrap();
    assert_eq!(r.ocr.recognize(page.to_str().unwrap()).await.unwrap().pages, ["# 見積書\nthe whole page"]);

    let s = r.ocr.route("ocr:uninstall", &[]).await.unwrap();
    assert_eq!(s["installed"], json!(false));
    assert!(!r.dir.join("ocr").exists());
    assert!(r.ocr.recognize(path).await.is_err());
}

#[tokio::test]
async fn a_dropped_download_goes_on_and_a_wrong_one_is_not_kept() {
    let r = rig("resume", "/model", None).await;
    std::fs::create_dir_all(r.dir.join("ocr")).unwrap();
    std::fs::write(r.dir.join("ocr/model.gguf.partial"), &MODEL[..7]).unwrap();
    r.ocr.install();
    let s = settle(&r.ocr).await;
    assert_eq!(s["installed"], json!(true), "{s}");
    assert_eq!(*lock(&r.ranges), ["bytes=7-"]);

    let r = rig("wrong", "/model", Some("00")).await;
    r.ocr.install();
    let s = settle(&r.ocr).await;
    assert!(s["error"].as_str().unwrap().contains("checksum"), "{s}");
    assert_eq!(s["installed"], json!(false));
    assert!(!r.dir.join("ocr/model.gguf.partial").exists());
}

#[tokio::test]
async fn cancelling_leaves_nothing_behind() {
    let r = rig("cancel", "/stall", None).await;
    r.ocr.install();
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(r.ocr.uninstall().await.unwrap_err().contains("Cancel the download"));
    r.ocr.cancel();
    let s = settle(&r.ocr).await;
    assert_eq!((s["installed"].clone(), s.get("error")), (json!(false), None), "{s}");
    assert!(!r.dir.join("ocr").exists());
}

#[tokio::test]
async fn a_file_installs_it_only_when_the_user_chose_that() {
    let r = rig("auto", "/model", None).await;
    let picture = r.dir.join("receipt.png");
    image::RgbImage::from_pixel(40, 20, image::Rgb([200, 10, 10])).save(&picture).unwrap();
    let path = picture.to_str().unwrap();
    let auto = [json!({ "auto": true })];

    // Not chosen: the turn goes on without it, and so does the composer's ask.
    assert!(r.ocr.read_for_a_turn(path, INSTALL_WAIT).await.is_none());
    assert_eq!(r.ocr.route("ocr:install", &auto).await.unwrap()["installing"], json!(false));

    // Chosen: the file waits for the install and is read.
    r.auto.store(true, Ordering::SeqCst);
    let read = r.ocr.read_for_a_turn(path, INSTALL_WAIT).await.unwrap().unwrap();
    assert_eq!(read.pages, ["領収書 ¥1,200"]);

    // Removed by the user: it comes back only when they ask.
    assert_eq!(r.ocr.uninstall().await.unwrap()["held"], json!(true));
    assert!(r.ocr.read_for_a_turn(path, INSTALL_WAIT).await.is_none());
    assert_eq!(r.ocr.route("ocr:install", &auto).await.unwrap()["installing"], json!(false));
    let s = r.ocr.route("ocr:install", &[]).await.unwrap();
    assert_eq!((s["installing"].clone(), s.get("held")), (json!(true), None), "{s}");
    settle(&r.ocr).await;
}

#[tokio::test]
async fn a_message_waits_for_a_download_but_not_forever_or_past_a_cancel() {
    let r = rig("wait", "/stall", None).await;
    r.auto.store(true, Ordering::SeqCst);
    r.ocr.install();
    let late = r.ocr.read_for_a_turn("receipt.png", Duration::from_millis(100)).await.unwrap().unwrap_err();
    assert!(late.contains("still downloading"), "{late}");
    let (me, waiting) = (r.ocr.clone(), tokio::time::Instant::now());
    let turn = tokio::spawn(async move { me.read_for_a_turn("receipt.png", INSTALL_WAIT).await.is_none() });
    tokio::time::sleep(Duration::from_millis(100)).await;
    r.ocr.cancel();
    assert!(turn.await.unwrap(), "cancelled: the turn goes on without it");
    assert!(waiting.elapsed() < Duration::from_secs(20));
    // Cancelling is an answer, so it does not start again on its own.
    assert!(r.ocr.read_for_a_turn("receipt.png", INSTALL_WAIT).await.is_none());
    assert_eq!(r.ocr.status()["installing"], json!(false));
}

#[test]
fn the_thinking_block_is_dropped() {
    assert_eq!(plain("<think>\n\n</think>\n\n# 見積書\n"), "# 見積書");
    assert_eq!(plain("a <think> b"), "a <think> b");
    assert_eq!(plain("```markdown\n出口\n```"), "出口");
    assert_eq!(plain("```markdown\n|  |  |\n| :--- | :--- |\n|  |  |\n```"), "");
    assert_eq!(plain("<table><tr><td></td></tr></table>"), "");
}

#[test]
fn a_loop_at_the_end_is_dropped_and_repeats_in_a_table_are_kept() {
    let looped = format!("# 見積書\n合計 100\n\n{}## 1999", "## 1999年1月1日\n\n".repeat(40));
    assert_eq!(without_loop(&looped), "# 見積書\n合計 100");
    let table = "a\n| 0 |\n| 0 |\n| 0 |\n| 1";
    assert_eq!(without_loop(table), table);
}
