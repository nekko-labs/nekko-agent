//! Reading the text in scans and photos: an optional model (OvisOCR3) the user
//! installs when a file needs it and removes from Models. It installs on its own
//! only once the user chose that (`installForFiles`), and nothing removes it. It
//! runs on the managed llama.cpp in a server of its own, started for the first
//! page and stopped when idle.

use crate::installs::Installs;
use nekko_docs::{Answer, Key, Pdf};
use nekko_tools::Cancel;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub const CHANNELS: &[&str] = &["ocr:status", "ocr:install", "ocr:cancel", "ocr:uninstall", "ocr:read"];

const REPO: &str = "https://huggingface.co/michalland/OvisOCR3-GGUF/resolve/7be644a312005c3a55e2c826aee985a5c93d06b2";
/// The prompt OvisOCR3 was trained with.
const PROMPT: &str = "Extract all readable content from the image in natural human reading order and output the result as a single Markdown document. Use HTML for tables.";
/// A long scan is read this far; the model is told the rest was not.
const MAX_PAGES: usize = 20;
const MAX_PHOTO: u64 = 50 * 1024 * 1024;
const MAX_TOKENS: u32 = 6000;
/// Enough of the first words to judge by.
const PROBE_TOKENS: u32 = 64;
/// Measured 2026-12-16: clear text averages above -0.04 and signs in photos
/// above -0.13; photos without text and receipts too blurred to read below -0.2.
const UNSURE: f64 = -0.18;
/// One page, on a computer without a GPU.
const PAGE_TIMEOUT: Duration = Duration::from_secs(300);
const IDLE: Duration = Duration::from_secs(120);
/// How long a message waits for an install under way before it goes on without.
const INSTALL_WAIT: Duration = Duration::from_secs(600);
const KEPT: usize = 32;

const NOTICE: &str = "Nekko Agent reads scans and photos with OvisOCR3 (ATH-MaaS), in the GGUF conversion by michalland.\nhttps://huggingface.co/ATH-MaaS/OvisOCR3\nhttps://huggingface.co/michalland/OvisOCR3-GGUF\n\nLicensed under the Apache License, Version 2.0.\nhttps://www.apache.org/licenses/LICENSE-2.0\n";

/// One file of the model, checked by its hash.
#[derive(Clone)]
pub struct Part {
    pub name: &'static str,
    pub url: String,
    pub sha256: String,
    pub bytes: u64,
}

/// Where the model comes from and what serves it; tests point both at loopback.
#[derive(Clone)]
pub struct Sources {
    pub model: Part,
    pub projector: Part,
    /// A server already running, in place of one started here.
    pub endpoint: Option<String>,
}

impl Default for Sources {
    fn default() -> Self {
        let part = |name: &'static str, sha256: &str, bytes| Part {
            name,
            url: format!("{REPO}/{name}"),
            sha256: sha256.into(),
            bytes,
        };
        Self {
            model: part(
                "OvisOCR3-Q8_0.gguf",
                "11af29712f08d7f76e6ec06e25d368cc5e25259d51d9fe6cf5ddbb9f1b894ca6",
                811_843_712,
            ),
            projector: part(
                "mmproj-OvisOCR3-F16.gguf",
                "698d199cf44ff10f99825bbd71ad9715e03a6cf7ad041c8ec1db979bfce905cd",
                204_987_136,
            ),
            endpoint: None,
        }
    }
}

#[derive(Default)]
struct State {
    installing: Option<Cancel>,
    /// The llama.cpp engine is being installed first.
    engine: bool,
    done: u64,
    error: Option<String>,
}

struct Server {
    child: tokio::process::Child,
    endpoint: String,
}

pub struct Ocr {
    dir: PathBuf,
    installs: Option<Arc<Installs>>,
    sources: Sources,
    http: reqwest::Client,
    state: Mutex<State>,
    /// The user cancelled or removed it: it installs again only when they ask.
    held: AtomicBool,
    /// The user chose to install what a file needs without being asked.
    auto: Box<dyn Fn() -> bool + Send + Sync>,
    /// Held for a whole file: one is read at a time, and uninstalling waits.
    server: tokio::sync::Mutex<Option<Server>>,
    /// What was read, in memory only, newest last.
    read: Mutex<Vec<(Key, Arc<Pdf>)>>,
    /// Bumped by every file, so a stale idle timer stands down.
    generation: AtomicU64,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Ocr {
    pub fn new(
        dir: PathBuf,
        installs: Option<Arc<Installs>>,
        sources: Sources,
        auto: impl Fn() -> bool + Send + Sync + 'static,
    ) -> Arc<Self> {
        Arc::new(Self {
            dir,
            installs,
            sources,
            http: reqwest::Client::new(),
            state: Mutex::default(),
            held: AtomicBool::new(false),
            auto: Box::new(auto),
            server: tokio::sync::Mutex::new(None),
            read: Mutex::default(),
            generation: AtomicU64::new(0),
        })
    }

    /// Let every reader of a scan or a photo use this one (`nekko_docs`).
    pub fn serve_readers(self: &Arc<Self>) {
        let (me, runtime) = (self.clone(), tokio::runtime::Handle::current());
        nekko_docs::set_recognizer(move |path| {
            let (me, path) = (me.clone(), path.to_string());
            let (tx, rx) = std::sync::mpsc::channel();
            runtime.spawn(async move {
                let _ = tx.send(me.read_for_a_turn(&path, INSTALL_WAIT).await);
            });
            rx.recv().unwrap_or_else(|_| Some(Err("Reading the text stopped.".into())))
        });
    }

    /// What a chat or an agent gets from a scan or a photo: `None` without the
    /// model. An install under way is waited for, and one starts here when the
    /// user chose that.
    async fn read_for_a_turn(self: &Arc<Self>, path: &str, wait: Duration) -> Option<Answer> {
        if !self.installed() {
            self.install_if_chosen();
            let end = tokio::time::Instant::now() + wait;
            while lock(&self.state).installing.is_some() {
                if tokio::time::Instant::now() >= end {
                    return Some(Err(
                        "The model that reads it is still downloading. Ask again once it is installed.".into()
                    ));
                }
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
            if !self.installed() {
                return None;
            }
        }
        Some(self.recognize(path).await)
    }

    /// Install without being asked, if the user chose that and has not since
    /// cancelled or removed it.
    fn install_if_chosen(self: &Arc<Self>) -> Value {
        if (self.auto)() && !self.held.load(Ordering::SeqCst) { self.start_install() } else { self.status() }
    }

    fn parts(&self) -> [&Part; 2] {
        [&self.sources.model, &self.sources.projector]
    }

    /// Both files in place. A file only gets its name once its hash matched.
    fn installed(&self) -> bool {
        self.parts().iter().all(|p| std::fs::metadata(self.dir.join(p.name)).is_ok_and(|m| m.len() == p.bytes))
    }

    pub fn status(&self) -> Value {
        let total: u64 = self.parts().iter().map(|p| p.bytes).sum();
        let state = lock(&self.state);
        let mut o = json!({
            "installed": self.installed(),
            "installing": state.installing.is_some(),
            "progress": state.done as f64 / total.max(1) as f64,
            "bytes": total,
        });
        if state.engine {
            o["engine"] = json!(true);
        }
        if let Some(e) = &state.error {
            o["error"] = json!(e);
        }
        if self.held.load(Ordering::SeqCst) {
            o["held"] = json!(true);
        }
        o
    }

    /// `ocr:install`: the user asks for it.
    pub fn install(self: &Arc<Self>) -> Value {
        self.held.store(false, Ordering::SeqCst);
        self.start_install()
    }

    /// Starts the download in the background and answers at once.
    fn start_install(self: &Arc<Self>) -> Value {
        let cancel = Cancel::default();
        {
            let mut state = lock(&self.state);
            if state.installing.is_some() || self.installed() {
                drop(state);
                return self.status();
            }
            *state = State { installing: Some(cancel.clone()), ..State::default() };
        }
        let me = self.clone();
        tokio::spawn(async move {
            let result = tokio::select! {
                r = me.run_install() => r,
                _ = cancel.cancelled() => {
                    // Someone who cancels wants the space back.
                    me.remove_files().await
                }
            };
            *lock(&me.state) = State { error: result.err(), ..State::default() };
        });
        self.status()
    }

    async fn run_install(&self) -> Result<(), String> {
        if let Some(installs) = &self.installs
            && installs.llama.installed_bin().await.is_none()
        {
            lock(&self.state).engine = true;
            installs.install_llama().await?;
            lock(&self.state).engine = false;
        }
        tokio::fs::create_dir_all(&self.dir).await.map_err(|e| e.to_string())?;
        for part in self.parts() {
            self.download(part).await?;
        }
        tokio::fs::write(self.dir.join("THIRD-PARTY-NOTICES.txt"), NOTICE).await.map_err(|e| e.to_string())
    }

    /// One file, written beside its name as it arrives and renamed once its
    /// hash matches. A dropped download goes on from where it stopped.
    async fn download(&self, part: &Part) -> Result<(), String> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let io = |e: std::io::Error| format!("Could not save the download: {e}");
        let dest = self.dir.join(part.name);
        if std::fs::metadata(&dest).is_ok_and(|m| m.len() == part.bytes) {
            lock(&self.state).done += part.bytes;
            return Ok(());
        }
        let partial = self.dir.join(format!("{}.partial", part.name));
        let mut file = tokio::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&partial)
            .await
            .map_err(io)?;
        let mut hasher = Sha256::new();
        let mut have = 0u64;
        let mut buf = vec![0u8; 1 << 20];
        loop {
            let n = file.read(&mut buf).await.map_err(io)?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
            have += n as u64;
        }
        let mut request = self.http.get(&part.url);
        if have > 0 {
            request = request.header("Range", format!("bytes={have}-"));
        }
        let base = lock(&self.state).done;
        if have < part.bytes {
            let mut response = nekko_net::send("models", request).await.map_err(|e| format!("Download failed: {e}"))?;
            if !response.status().is_success() {
                return Err(format!("Download failed ({}).", response.status().as_u16()));
            }
            if have > 0 && response.status().as_u16() != 206 {
                // The server sent the whole file again.
                file = tokio::fs::File::create(&partial).await.map_err(io)?;
                hasher = Sha256::new();
                have = 0;
            }
            while let Some(chunk) = response.chunk().await.map_err(|e| format!("The download stopped: {e}"))? {
                have += chunk.len() as u64;
                if have > part.bytes {
                    break;
                }
                hasher.update(&chunk);
                file.write_all(&chunk).await.map_err(io)?;
                lock(&self.state).done = base + have;
            }
            file.flush().await.map_err(io)?;
        }
        drop(file);
        if have < part.bytes {
            return Err("The download stopped before the end. Install again to go on.".into());
        }
        let digest: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
        if digest != part.sha256 {
            let _ = tokio::fs::remove_file(&partial).await;
            return Err("The download did not match its checksum, so it was not kept.".into());
        }
        lock(&self.state).done = base + part.bytes;
        tokio::fs::rename(&partial, &dest).await.map_err(io)
    }

    pub fn cancel(&self) {
        if let Some(c) = &lock(&self.state).installing {
            self.held.store(true, Ordering::SeqCst);
            c.cancel();
        }
    }

    async fn remove_files(&self) -> Result<(), String> {
        match tokio::fs::remove_dir_all(&self.dir).await {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("Could not remove the files: {e}")),
            _ => Ok(()),
        }
    }

    pub async fn uninstall(&self) -> Result<Value, String> {
        if lock(&self.state).installing.is_some() {
            return Err("Cancel the download first.".into());
        }
        // A file being read finishes its page count first; its server goes with the model.
        let mut server = self.server.try_lock().map_err(|_| "A file is being read. Try again in a moment.")?;
        stop(&mut server).await;
        self.remove_files().await?;
        lock(&self.read).clear();
        *lock(&self.state) = State::default();
        self.held.store(true, Ordering::SeqCst);
        Ok(self.status())
    }

    /// Stop the server, whatever it is doing: the daemon is exiting.
    pub async fn stop(&self) {
        // A page in flight holds the lock; its server ends with this process (`kill_on_drop`, the process group).
        if let Ok(mut server) = self.server.try_lock() {
            stop(&mut server).await;
        }
    }

    fn known(&self, key: &Key) -> Option<Arc<Pdf>> {
        lock(&self.read).iter().find(|(k, _)| k == key).map(|(_, pdf)| pdf.clone())
    }

    /// The text in a scan or a photo, read once while the file is unchanged.
    pub async fn recognize(self: &Arc<Self>, path: &str) -> Answer {
        let key = nekko_docs::key_of(path)?;
        if let Some(pdf) = self.known(&key) {
            return Ok(pdf);
        }
        let mut server = self.server.lock().await;
        // Whoever held the lock may have read this very file.
        if let Some(pdf) = self.known(&key) {
            return Ok(pdf);
        }
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let result = self.recognize_with(&mut server, path).await;
        drop(server);
        let me = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(IDLE).await;
            if me.generation.load(Ordering::SeqCst) == generation {
                me.stop().await;
            }
        });
        let pdf = Arc::new(result?);
        let mut read = lock(&self.read);
        if read.len() >= KEPT {
            read.remove(0);
        }
        read.push((key, pdf.clone()));
        Ok(pdf)
    }

    async fn recognize_with(&self, server: &mut Option<Server>, path: &str) -> Result<Pdf, String> {
        if !self.installed() {
            return Err("The model that reads scans and photos is not installed.".into());
        }
        let endpoint = match &self.sources.endpoint {
            Some(e) => e.clone(),
            None => self.ensure_server(server).await?,
        };
        if !nekko_docs::is_pdf(path) {
            let picture = photo(path).await?;
            let text = self.read_picture(&endpoint, &picture).await?;
            return Ok(Pdf { pages: vec![text], total: 1, recognized: true });
        }
        let blocking = |f: Box<dyn FnOnce() -> Answer + Send>| tokio::task::spawn_blocking(f);
        let p = path.to_string();
        let total = blocking(Box::new(move || nekko_docs::read_pdf(&p))).await.map_err(|e| e.to_string())??.total;
        let mut pages = Vec::new();
        for i in 0..total.min(MAX_PAGES) {
            let p = path.to_string();
            let png = tokio::task::spawn_blocking(move || nekko_docs::draw_page(&p, i))
                .await
                .map_err(|e| e.to_string())??;
            pages.push(if png.is_empty() { String::new() } else { self.read_picture(&endpoint, &png).await? });
        }
        Ok(Pdf { pages, total, recognized: true })
    }

    async fn ensure_server(&self, server: &mut Option<Server>) -> Result<String, String> {
        if let Some(s) = server.as_mut()
            && matches!(s.child.try_wait(), Ok(None))
        {
            return Ok(s.endpoint.clone());
        }
        let bin = match &self.installs {
            Some(i) => i.llama.installed_bin().await,
            None => None,
        }
        .ok_or("The model engine is not installed. Install it from Models.")?;
        let started = start_server(
            &self.http,
            &bin,
            &self.dir.join(self.sources.model.name),
            &self.dir.join(self.sources.projector.name),
        )
        .await?;
        let endpoint = started.endpoint.clone();
        *server = Some(started);
        Ok(endpoint)
    }

    /// The text in one picture; empty when there is none clear enough to trust.
    async fn read_picture(&self, endpoint: &str, png: &[u8]) -> Result<String, String> {
        use base64::Engine;
        let url = format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png));
        // The first words tell: given a picture without text, or text too blurred
        // to read, the model makes some up, and is unsure of it. The server keeps
        // the picture, so reading on costs no second look.
        let start = self.ask(endpoint, &url, PROBE_TOKENS).await?;
        let text = plain(start["message"]["content"].as_str().unwrap_or_default());
        if text.is_empty() || confidence(&start).is_some_and(|c| c < UNSURE) {
            return Ok(String::new());
        }
        if start["finish_reason"] != "length" {
            return Ok(text);
        }
        let whole = self.ask(endpoint, &url, MAX_TOKENS).await?;
        let text = plain(whole["message"]["content"].as_str().unwrap_or_default());
        Ok(if whole["finish_reason"] == "length" {
            format!("{}\n(The rest of this page was not read.)", without_loop(&text))
        } else {
            text
        })
    }

    /// The model's answer about a picture: the first choice, with each word's certainty.
    async fn ask(&self, endpoint: &str, url: &str, max_tokens: u32) -> Result<Value, String> {
        let body = json!({
            "messages": [{ "role": "user", "content": [
                { "type": "image_url", "image_url": { "url": url } },
                { "type": "text", "text": PROMPT },
            ] }],
            "temperature": 0,
            "max_tokens": max_tokens,
            "logprobs": max_tokens == PROBE_TOKENS,
        });
        let response = self
            .http
            .post(format!("{endpoint}/v1/chat/completions"))
            .json(&body)
            .timeout(PAGE_TIMEOUT)
            .send()
            .await
            .map_err(|e| if e.is_timeout() { "Reading this page took too long.".into() } else { e.to_string() })?;
        if !response.status().is_success() {
            return Err(format!("The text could not be read ({}).", response.status().as_u16()));
        }
        let mut answer: Value = response.json().await.map_err(|e| e.to_string())?;
        Ok(answer["choices"][0].take())
    }

    pub async fn route(self: &Arc<Self>, channel: &str, args: &[Value]) -> Result<Value, String> {
        match channel {
            "ocr:status" => Ok(self.status()),
            // `{ auto: true }`: a file needs it and nobody was asked.
            "ocr:install" if args.first().is_some_and(|a| a["auto"] == true) => Ok(self.install_if_chosen()),
            "ocr:install" => Ok(self.install()),
            "ocr:cancel" => {
                self.cancel();
                Ok(Value::Null)
            }
            "ocr:uninstall" => self.uninstall().await,
            // What reading an attached scan or photo gives, for its chip; never its contents.
            "ocr:read" => {
                let path = args.first().and_then(Value::as_str).unwrap_or_default();
                Ok(match self.recognize(path).await {
                    Ok(pdf) if pdf.is_scan() => json!({ "state": "scan", "pages": pdf.total }),
                    Ok(pdf) => json!({ "state": "text", "pages": pdf.total }),
                    Err(reason) => json!({ "state": "unreadable", "reason": reason }),
                })
            }
            other => Err(format!("{other} is not an OCR channel")),
        }
    }
}

/// The answer without the empty thinking block the model opens with and the
/// code fence it sometimes adds; empty when no letter or digit is left (the
/// empty table it draws for a picture without text).
fn plain(text: &str) -> String {
    let text = text.trim_start();
    let text = match text.strip_prefix("<think>").and_then(|t| t.split_once("</think>")) {
        Some((_, rest)) => rest.trim(),
        None => text.trim(),
    };
    let text = match text.strip_prefix("```markdown") {
        Some(inner) => inner.strip_suffix("```").unwrap_or(inner).trim(),
        None => text,
    };
    let mut tag = false;
    let says = text.chars().any(|c| {
        tag = (tag || c == '<') && c != '>';
        !tag && c.is_alphanumeric()
    });
    if says { text.to_string() } else { String::new() }
}

/// The mean log probability of the first words, without the thinking block and
/// blanks; `None` from a server that does not say.
fn confidence(choice: &Value) -> Option<f64> {
    let of: Vec<f64> = choice["logprobs"]["content"]
        .as_array()?
        .iter()
        .filter(|t| {
            t["token"].as_str().is_some_and(|t| !t.trim().is_empty() && !matches!(t.trim(), "<think>" | "</think>"))
        })
        .filter_map(|t| t["logprob"].as_f64())
        .take(40)
        .collect();
    (!of.is_empty()).then(|| of.iter().sum::<f64>() / of.len() as f64)
}

/// Text cut short by the limit, without what it was repeating at the end.
fn without_loop(text: &str) -> &str {
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    // The last line is cut, so the one before it is the one repeated.
    let Some(again) = lines.len().checked_sub(2).map(|i| lines[i]) else { return text };
    let times = lines[..lines.len() - 1].iter().rev().take_while(|l| **l == again).count();
    if times < 8 {
        return text;
    }
    let run = text.rfind(again).unwrap_or(text.len());
    let mut keep = &text[..run];
    while let Some(before) = keep.trim_end().strip_suffix(again) {
        keep = before;
    }
    keep.trim_end()
}

/// A photo as the model takes it: upright, no larger than a drawn page, as a PNG.
async fn photo(path: &str) -> Result<Vec<u8>, String> {
    const UNREADABLE: &str = "This photo could not be opened. Export it as JPEG or PNG and attach that.";
    let size = std::fs::metadata(path).map_err(|e| format!("Could not open the photo: {e}"))?.len();
    if size > MAX_PHOTO {
        return Err("This photo is over 50 MB.".into());
    }
    let mut bytes = tokio::fs::read(path).await.map_err(|e| format!("Could not open the photo: {e}"))?;
    let ext = Path::new(path).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if matches!(ext.as_str(), "heic" | "heif") {
        use base64::Engine;
        let engine = &base64::engine::general_purpose::STANDARD;
        let jpeg = crate::heic::normalize(&format!("data:image/heic;base64,{}", engine.encode(&bytes))).await?;
        bytes = jpeg.split_once(',').and_then(|(_, b)| engine.decode(b).ok()).ok_or(UNREADABLE)?;
    }
    tokio::task::spawn_blocking(move || {
        use image::ImageDecoder;
        let mut reader =
            image::ImageReader::new(std::io::Cursor::new(&bytes)).with_guessed_format().map_err(|_| UNREADABLE)?;
        let mut limits = image::Limits::default();
        limits.max_alloc = Some(1 << 30);
        reader.limits(limits);
        let mut decoder = reader.into_decoder().map_err(|_| UNREADABLE)?;
        let turn = decoder.orientation().unwrap_or(image::metadata::Orientation::NoTransforms);
        let mut picture = image::DynamicImage::from_decoder(decoder).map_err(|_| UNREADABLE)?;
        picture.apply_orientation(turn);
        let side = nekko_docs::DRAW_MAX_SIDE;
        if picture.width().max(picture.height()) > side {
            picture = picture.resize(side, side, image::imageops::FilterType::Triangle);
        }
        let mut png = Vec::new();
        picture
            .to_rgb8()
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .map_err(|_| UNREADABLE)?;
        Ok(png)
    })
    .await
    .map_err(|_| UNREADABLE.to_string())?
}

async fn stop(server: &mut Option<Server>) {
    if let Some(mut s) = server.take() {
        let _ = s.child.start_kill();
        let _ = s.child.wait().await;
    }
}

/// Start llama-server on a free loopback port and wait until the model is loaded.
/// llama.cpp fits it into whatever GPU memory a loaded chat model leaves.
async fn start_server(http: &reqwest::Client, bin: &str, model: &Path, projector: &Path) -> Result<Server, String> {
    let port = {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.map_err(|e| e.to_string())?;
        l.local_addr().map_err(|e| e.to_string())?.port()
    };
    let mut cmd = tokio::process::Command::new(bin);
    cmd.arg("-m").arg(model).arg("--mmproj").arg(projector);
    cmd.args(["--host", "127.0.0.1", "--port", &port.to_string()])
        .args(["-c", "16384", "-np", "1", "--cache-ram", "0", "--no-webui", "--jinja"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    crate::procgroup::on_child_spawn(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| format!("The model engine did not start: {e}"))?;
    let endpoint = format!("http://127.0.0.1:{port}");
    for _ in 0..600 {
        if !matches!(child.try_wait(), Ok(None)) {
            return Err("The model engine could not load the text reader. Update the engine from Models.".into());
        }
        let health = http.get(format!("{endpoint}/health")).timeout(Duration::from_millis(500)).send().await;
        if health.is_ok_and(|r| r.status().is_success()) {
            return Ok(Server { child, endpoint });
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    let _ = child.start_kill();
    let _ = child.wait().await;
    Err("The text reader took too long to start.".into())
}

#[cfg(test)]
#[path = "ocr_tests.rs"]
mod tests;
