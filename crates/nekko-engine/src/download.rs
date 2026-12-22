//! The download queue behind model acquisition: resumable (`<file>.part`
//! and a `Range` request), cancellable for real, renamed into place only
//! once complete and verified. Cancelling keeps the `.part` for a resume,
//! except for a model (`kind == "model"`): that download is discarded, its
//! files deleted, and a new one starts from byte 0. A port of
//! `packages/host/src/engine/download.ts`,
//! held to it by `tests/golden/downloads.json`.

use crate::{BoxFuture, num};
use futures_util::StreamExt;
use futures_util::stream::BoxStream;
use serde_json::{Map, Value, json};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::AsyncWriteExt;

/// How often progress is published; faster is just re-rendering.
const PROGRESS_INTERVAL: Duration = Duration::from_millis(400);
/// Window for the rate estimate, in milliseconds.
const RATE_WINDOW_MS: f64 = 3000.0;

/// Waits before each reconnect after a transfer that was moving lost its
/// connection, in seconds: about five minutes in all without a new byte. Any
/// new byte starts the list again, so a long download survives many drops.
const RECONNECT_WAITS: [u64; 14] = [1, 2, 4, 8, 15, 30, 30, 30, 30, 30, 30, 30, 30, 30];
/// A connection silent this long is dead (a sleeping laptop, a changed network).
const STALLED: Duration = Duration::from_secs(60);

/// Why one connection ended early.
struct Broken {
    message: String,
    /// The network's fault, so asking again for the rest can work.
    network: bool,
    /// This connection delivered something before it broke.
    moved: bool,
}

impl From<String> for Broken {
    fn from(message: String) -> Broken {
        Broken { message, network: false, moved: false }
    }
}

/// Check the bytes before they are accepted, given the `.part` path: a
/// problem rejects the download (`DownloadRequest.verify`).
pub type Verify = Arc<dyn Fn(String) -> BoxFuture<Option<String>> + Send + Sync>;

/// Do what the download was for, given the final path, after the rename
/// (unpacking an archive): a problem fails the job and removes the file
/// (`DownloadRequest.after`).
pub type After = Arc<dyn Fn(String, Signal) -> BoxFuture<Option<String>> + Send + Sync>;

/// A job's abort signal, as an `after` hook hears it.
#[derive(Clone)]
pub struct Signal(Cancel);

impl Signal {
    pub fn aborted(&self) -> bool {
        self.0.aborted()
    }
}

/// The engine's check of a downloaded model: it must read as a GGUF.
pub fn gguf_verify() -> Verify {
    Arc::new(|path: String| {
        Box::pin(async move {
            let readable =
                tokio::task::spawn_blocking(move || crate::gguf::read_metadata(&path).is_some()).await.unwrap_or(false);
            (!readable).then(|| "The downloaded file is not a readable GGUF.".to_string())
        })
    })
}

/// One file to fetch (`DownloadRequest`).
#[derive(Clone, Default)]
pub struct Request {
    pub id: String,
    pub kind: String,
    pub label: String,
    pub target: String,
    pub url: String,
    /// Final path; the transfer writes `<dest>.part` until it succeeds.
    pub dest: String,
    pub group: Option<String>,
    pub group_label: Option<String>,
    pub file: Option<String>,
    pub role: Option<String>,
    pub headers: Vec<(String, String)>,
    pub verify: Option<Verify>,
    pub after: Option<After>,
}

impl Request {
    /// From a planned download (`PlannedDownload`, the TS shape).
    pub fn from_value(v: &Value) -> Request {
        let s = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
        Request {
            id: s("id").unwrap_or_default(),
            kind: s("kind").unwrap_or_default(),
            label: s("label").unwrap_or_default(),
            target: s("target").unwrap_or_default(),
            url: s("url").unwrap_or_default(),
            dest: s("dest").unwrap_or_default(),
            group: s("group").filter(|g| !g.is_empty()),
            group_label: s("groupLabel"),
            file: s("file").filter(|f| !f.is_empty()),
            role: s("role").filter(|r| !r.is_empty()),
            headers: v
                .get("headers")
                .and_then(Value::as_object)
                .map(|h| h.iter().map(|(k, v)| (k.clone(), nekko_js::display(v))).collect())
                .unwrap_or_default(),
            verify: None,
            after: None,
        }
    }
}

/// A body, chunk by chunk.
pub type Body = BoxStream<'static, Result<Vec<u8>, String>>;

/// One HTTP answer to a download request.
pub struct Reply {
    pub status: u16,
    pub content_length: Option<String>,
    pub body: Option<Body>,
}

/// How downloads reach the network (scripted in tests). `Err` is a request
/// that threw (`fetch failed`).
pub trait Fetch: Send + Sync {
    fn get(&self, url: String, headers: Vec<(String, String)>) -> BoxFuture<Result<Reply, String>>;
}

/// reqwest, following redirects as `fetch` does.
pub struct HttpFetch(pub reqwest::Client);

impl Fetch for HttpFetch {
    fn get(&self, url: String, headers: Vec<(String, String)>) -> BoxFuture<Result<Reply, String>> {
        let client = self.0.clone();
        Box::pin(async move {
            let mut req = client.get(&url);
            for (k, v) in headers {
                req = req.header(k, v);
            }
            // Node's fetch says only this when the request itself fails.
            let res = nekko_net::send("models", req)
                .await
                .map_err(|e| if e.is_blocked() { e.to_string() } else { "fetch failed".to_string() })?;
            let status = res.status().as_u16();
            let content_length = res.headers().get("content-length").and_then(|v| v.to_str().ok()).map(str::to_string);
            let body = futures_util::stream::unfold(Some(res), |res| async move {
                let mut res = res?;
                match res.chunk().await {
                    Ok(Some(b)) => Some((Ok(b.to_vec()), Some(res))),
                    Ok(None) => None,
                    Err(_) => Some((Err("terminated".to_string()), None)),
                }
            })
            .boxed();
            Ok(Reply { status, content_length, body: Some(body) })
        })
    }
}

/// A job's cancel switch: set once, heard by the transfer at its next chunk.
/// What the transfer does with its files after hearing it depends on the job:
/// a model's are deleted ([`Downloads::cancel`]), anything else keeps its
/// `.part` for a resume.
#[derive(Clone, Default)]
struct Cancel {
    set: Arc<AtomicBool>,
    wake: Arc<tokio::sync::Notify>,
}

impl Cancel {
    fn abort(&self) {
        self.set.store(true, Ordering::SeqCst);
        self.wake.notify_waiters();
    }

    fn aborted(&self) -> bool {
        self.set.load(Ordering::SeqCst)
    }

    async fn wait(&self) {
        loop {
            let woken = self.wake.notified();
            if self.aborted() {
                return;
            }
            woken.await;
        }
    }
}

struct Job {
    /// The `DownloadJob` the UI sees, in the TS key order.
    snap: Map<String, Value>,
    cancel: Cancel,
    rate_samples: Vec<(f64, f64)>,
}

type OnChange = Arc<dyn Fn(Vec<Value>) + Send + Sync>;

struct Inner {
    fetch: Arc<dyn Fetch>,
    now: Arc<dyn Fn() -> f64 + Send + Sync>,
    on_change: OnChange,
    /// Insertion order, as a JavaScript `Map` keeps it: a restarted id keeps its place.
    jobs: Mutex<Vec<(String, Job)>>,
    timer: Mutex<Option<tokio::task::JoinHandle<()>>>,
}

/// The queue (`createDownloads`).
#[derive(Clone)]
pub struct Downloads(Arc<Inner>);

fn state_of(m: &Map<String, Value>) -> &str {
    m.get("state").and_then(Value::as_str).unwrap_or_default()
}

fn active(state: &str) -> bool {
    matches!(state, "downloading" | "queued" | "verifying")
}

impl Downloads {
    pub fn new(
        fetch: Arc<dyn Fetch>,
        now: Arc<dyn Fn() -> f64 + Send + Sync>,
        on_change: impl Fn(Vec<Value>) + Send + Sync + 'static,
    ) -> Downloads {
        Downloads(Arc::new(Inner {
            fetch,
            now,
            on_change: Arc::new(on_change),
            jobs: Mutex::new(Vec::new()),
            timer: Mutex::new(None),
        }))
    }

    /// Every job, newest first (`list`).
    pub fn list(&self) -> Vec<Value> {
        let jobs = self.0.jobs.lock().unwrap();
        let mut out: Vec<Map<String, Value>> = jobs.iter().map(|(_, j)| j.snap.clone()).collect();
        let started = |m: &Map<String, Value>| m.get("startedAt").and_then(Value::as_f64).unwrap_or(0.0);
        out.sort_by(|a, b| started(b).partial_cmp(&started(a)).unwrap_or(std::cmp::Ordering::Equal));
        out.into_iter().map(Value::Object).collect()
    }

    pub fn is_active(&self, id: &str) -> bool {
        self.0.jobs.lock().unwrap().iter().any(|(k, j)| k == id && active(state_of(&j.snap)))
    }

    /// Coalesce notifications: a fast link would otherwise emit per chunk.
    fn notify(&self, immediate: bool) {
        let mut timer = self.0.timer.lock().unwrap();
        if immediate {
            if let Some(t) = timer.take() {
                t.abort();
            }
            drop(timer);
            (self.0.on_change)(self.list());
            return;
        }
        if timer.is_some() {
            return;
        }
        let me = self.clone();
        *timer = Some(tokio::spawn(async move {
            tokio::time::sleep(PROGRESS_INTERVAL).await;
            me.0.timer.lock().unwrap().take();
            (me.0.on_change)(me.list());
        }));
    }

    fn with_job<T>(&self, id: &str, f: impl FnOnce(&mut Job) -> T) -> Option<T> {
        let mut jobs = self.0.jobs.lock().unwrap();
        jobs.iter_mut().find(|(k, _)| k == id).map(|(_, j)| f(j))
    }

    /// Settle a job unless it was replaced or dismissed meanwhile.
    fn settle(&self, id: &str, cancel: &Cancel, state: &str, message: Option<&str>) {
        let now = (self.0.now)();
        self.with_job(id, |j| {
            if !Arc::ptr_eq(&j.cancel.set, &cancel.set) {
                return;
            }
            j.snap.insert("state".into(), json!(state));
            match message {
                Some(m) => {
                    j.snap.insert("message".into(), json!(m));
                }
                // `job.message = undefined`: the key exists, unprinted.
                None => {
                    j.snap.shift_remove("message");
                }
            }
            j.snap.insert("finishedAt".into(), num(now));
            j.snap.shift_remove("bytesPerSecond");
        });
        self.notify(true);
    }

    /// Start one download, or return the one already running under its id.
    pub fn start(&self, req: Request) -> Value {
        let cancel = Cancel::default();
        {
            let mut jobs = self.0.jobs.lock().unwrap();
            if let Some((_, existing)) = jobs.iter().find(|(k, _)| *k == req.id)
                && active(state_of(&existing.snap))
            {
                return Value::Object(existing.snap.clone());
            }
            let mut snap = Map::new();
            snap.insert("id".into(), json!(req.id));
            snap.insert("kind".into(), json!(req.kind));
            snap.insert("label".into(), json!(req.label));
            snap.insert("target".into(), json!(req.target));
            snap.insert("dest".into(), json!(req.dest));
            if let Some(g) = &req.group {
                snap.insert("group".into(), json!(g));
                if let Some(l) = &req.group_label {
                    snap.insert("groupLabel".into(), json!(l));
                }
            }
            if let Some(f) = &req.file {
                snap.insert("file".into(), json!(f));
            }
            if let Some(r) = &req.role {
                snap.insert("role".into(), json!(r));
            }
            snap.insert("state".into(), json!("queued"));
            snap.insert("receivedBytes".into(), json!(0));
            snap.insert("startedAt".into(), num((self.0.now)()));
            let job = Job { snap, cancel: cancel.clone(), rate_samples: Vec::new() };
            match jobs.iter_mut().find(|(k, _)| *k == req.id) {
                Some(slot) => slot.1 = job,
                None => jobs.push((req.id.clone(), job)),
            }
        }
        let snapshot = self.with_job(&req.id, |j| Value::Object(j.snap.clone())).unwrap_or(Value::Null);
        self.notify(true);
        let me = self.clone();
        tokio::spawn(async move {
            let id = req.id.clone();
            let landed = AtomicBool::new(false);
            // `run` has returned, so its file handle is closed: a cancelled
            // model's files can go now (Windows refuses while one is open).
            if let Err(e) = me.run(&req, &cancel, &landed).await {
                let aborted = cancel.aborted();
                if aborted && req.kind == "model" && !me.superseded(&id, &cancel) {
                    me.discard(&req, landed.load(Ordering::SeqCst)).await;
                }
                me.settle(
                    &id,
                    &cancel,
                    if aborted { "cancelled" } else { "failed" },
                    Some(if aborted { "Cancelled." } else { &e }),
                );
            }
        });
        snapshot
    }

    fn set(&self, id: &str, cancel: &Cancel, f: impl FnOnce(&mut Job)) {
        self.with_job(id, |j| {
            if Arc::ptr_eq(&j.cancel.set, &cancel.set) {
                f(j)
            }
        });
    }

    /// Whether a newer job took this id's place (restarted), which owns the
    /// paths now.
    fn superseded(&self, id: &str, cancel: &Cancel) -> bool {
        let jobs = self.0.jobs.lock().unwrap();
        jobs.iter().any(|(k, j)| k == id && !Arc::ptr_eq(&j.cancel.set, &cancel.set))
    }

    /// Delete what a cancelled model job wrote: its `<dest>.part`, and `dest`
    /// itself when the job had already renamed it in. Only those two paths,
    /// then the model's folder if that left it empty (never recursively).
    async fn discard(&self, req: &Request, landed: bool) {
        let mut paths = vec![format!("{}.part", req.dest)];
        if landed {
            paths.push(req.dest.clone());
        }
        // Another live job writing the same file (two quants that both
        // planned one shared sidecar before either landed it) keeps it.
        let shared = {
            let jobs = self.0.jobs.lock().unwrap();
            jobs.iter().any(|(k, j)| {
                *k != req.id
                    && active(state_of(&j.snap))
                    && !j.cancel.aborted()
                    && j.snap.get("dest").and_then(Value::as_str) == Some(req.dest.as_str())
            })
        };
        if shared {
            return;
        }
        for path in paths {
            note_removal(&path, tokio::fs::remove_file(&path).await);
        }
        if let Some(dir) = std::path::Path::new(&req.dest).parent() {
            let _ = tokio::fs::remove_dir(dir).await;
        }
    }

    async fn run(&self, req: &Request, cancel: &Cancel, landed: &AtomicBool) -> Result<(), String> {
        if cancel.aborted() {
            // Cancelled while queued: nothing was started, and a leftover
            // `.part` of a model is discarded by the caller.
            return Err("This operation was aborted".into());
        }
        let partial = format!("{}.part", req.dest);
        if let Some(dir) = std::path::Path::new(&req.dest).parent() {
            tokio::fs::create_dir_all(dir).await.map_err(|e| e.to_string())?;
        }
        // A lost connection resumes from the `.part` on its own. A download that never
        // moved fails at once: offline, blocked, or a server that refuses it.
        let (mut moved, mut waits) = (false, 0);
        while let Err(broken) = self.transfer(req, cancel, &partial).await {
            if broken.moved {
                (moved, waits) = (true, 0);
            }
            if cancel.aborted() || !broken.network || !moved {
                return Err(broken.message);
            }
            let Some(secs) = RECONNECT_WAITS.get(waits) else {
                return Err("The connection was lost.".into());
            };
            waits += 1;
            self.set(&req.id, cancel, |j| {
                j.snap.shift_remove("bytesPerSecond");
                j.rate_samples.clear();
            });
            self.notify(true);
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(*secs)) => {}
                _ = cancel.wait() => return Err("This operation was aborted".into()),
            }
        }

        if let Some(verify) = &req.verify {
            self.set(&req.id, cancel, |j| {
                j.snap.insert("state".into(), json!("verifying"));
            });
            self.notify(true);
            if let Some(problem) = verify(partial.clone()).await {
                // A file that failed its check is worse than none: a retry
                // must not resume onto corrupt bytes.
                let _ = tokio::fs::remove_file(&partial).await;
                return Err(problem);
            }
        }

        if cancel.aborted() {
            return Err("This operation was aborted".into());
        }
        let _ = tokio::fs::remove_file(&req.dest).await;
        tokio::fs::rename(&partial, &req.dest).await.map_err(|e| e.to_string())?;
        landed.store(true, Ordering::SeqCst);

        if let Some(after) = &req.after {
            self.set(&req.id, cancel, |j| {
                j.snap.insert("state".into(), json!("verifying"));
            });
            self.notify(true);
            let problem = after(req.dest.clone(), Signal(cancel.clone())).await;
            if cancel.aborted() {
                return Err("This operation was aborted".into());
            }
            if let Some(problem) = problem {
                let _ = tokio::fs::remove_file(&req.dest).await;
                return Err(problem);
            }
        }
        // A cancel that landed after the last check: a model must not finish.
        if req.kind == "model" && cancel.aborted() {
            return Err("This operation was aborted".into());
        }
        self.settle(&req.id, cancel, "done", None);
        Ok(())
    }

    /// One connection: asks for what `partial` does not have yet and appends it.
    async fn transfer(&self, req: &Request, cancel: &Cancel, partial: &str) -> Result<(), Broken> {
        // Resume from whatever a previous attempt managed to write.
        let already = tokio::fs::metadata(partial).await.map_or(0, |m| m.len());
        let mut headers = req.headers.clone();
        if already > 0 {
            headers.push(("Range".into(), format!("bytes={already}-")));
        }
        self.set(&req.id, cancel, |j| {
            j.snap.insert("state".into(), json!("downloading"));
            j.snap.insert("receivedBytes".into(), json!(already));
        });
        self.notify(true);

        let fetch = self.0.fetch.get(req.url.clone(), headers);
        let res = tokio::select! {
            r = fetch => r.map_err(|message| Broken { network: message == "fetch failed", message, moved: false })?,
            _ = cancel.wait() => return Err("This operation was aborted".to_string().into()),
        };
        // 206 honours the range; 200 to a range means the bytes we have are worthless.
        let resuming = res.status == 206;
        if !(200..300).contains(&res.status) {
            let network = res.status == 429 || res.status >= 500;
            let message = if res.status == 401 || res.status == 403 {
                "This file needs credentials or accepted terms on its page before it can be downloaded.".into()
            } else {
                format!("The download failed (HTTP {}).", res.status)
            };
            return Err(Broken { message, network, moved: false });
        }
        let mut received = if already > 0 && !resuming { 0.0 } else { already as f64 };
        let length = res.content_length.as_deref().map_or(f64::NAN, nekko_js::string_to_number);
        self.set(&req.id, cancel, |j| {
            j.snap.insert("receivedBytes".into(), num(received));
            if length.is_finite() && length > 0.0 {
                j.snap.insert("totalBytes".into(), num(received + length));
            }
        });
        let Some(mut body) = res.body else { return Err("The server sent no data.".to_string().into()) };

        let mut out = tokio::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .append(resuming && already > 0)
            .truncate(!(resuming && already > 0))
            .open(partial)
            .await
            .map_err(|e| e.to_string())?;
        let mut moved = false;
        loop {
            let chunk = tokio::select! {
                c = body.next() => c,
                _ = tokio::time::sleep(STALLED) => Some(Err("terminated".to_string())),
                _ = cancel.wait() => {
                    return Err("This operation was aborted".to_string().into());
                }
            };
            match chunk {
                None => break,
                Some(Err(e)) => {
                    // On disk before the size is read again for the resume.
                    out.flush().await.map_err(|e| e.to_string())?;
                    return Err(Broken { message: e, network: true, moved });
                }
                Some(Ok(bytes)) => {
                    out.write_all(&bytes).await.map_err(|e| e.to_string())?;
                    received += bytes.len() as f64;
                    moved |= !bytes.is_empty();
                    let now = (self.0.now)();
                    self.set(&req.id, cancel, |j| {
                        j.snap.insert("receivedBytes".into(), num(received));
                        sample_rate(j, now, received);
                    });
                    self.notify(false);
                }
            }
        }
        out.flush().await.map_err(|e| e.to_string())?;
        drop(out);
        Ok(())
    }

    /// Stop a download for real (`cancel`). A model download is discarded: the
    /// transfer deletes its files once it has stopped, and cancelling any job
    /// of a model's group cancels the whole group ([`Downloads::cancel_group`]),
    /// so a new download starts from byte 0. Any other kind keeps its `.part`
    /// to resume.
    pub fn cancel(&self, id: &str) {
        let model = self.with_job(id, |j| {
            (j.snap.get("kind").and_then(Value::as_str) == Some("model"))
                .then(|| j.snap.get("group").and_then(Value::as_str).map(str::to_string))
        });
        match model {
            Some(Some(Some(group))) => return self.cancel_group(&group),
            Some(Some(None)) => {
                // A model job on its own: the transfer task settles it (after
                // deleting its files), queued or not.
                self.with_job(id, |j| j.cancel.abort());
                return;
            }
            Some(None) | None => {}
        }
        let queued = self.with_job(id, |j| {
            j.cancel.abort();
            (state_of(&j.snap) == "queued").then(|| j.cancel.clone())
        });
        if let Some(Some(cancel)) = queued {
            self.settle(id, &cancel, "cancelled", Some("Cancelled."));
        }
    }

    /// Cancel every model job sharing `group`. Running and queued ones are
    /// stopped and delete their own files as they exit; a member already
    /// `done` in this same download (finished no earlier than the first
    /// still-active member started, so not an older download of the group)
    /// has its `dest` deleted and becomes `cancelled`; a failed one loses its
    /// `.part`. A group with nothing active is a finished model, left alone.
    fn cancel_group(&self, group: &str) {
        struct Member {
            id: String,
            state: String,
            dest: String,
            started: f64,
            finished: f64,
            cancel: Cancel,
        }
        let (members, other_group_uses_target): (Vec<Member>, bool) = {
            let jobs = self.0.jobs.lock().unwrap();
            let f = |m: &Map<String, Value>, k: &str| m.get(k).and_then(Value::as_f64).unwrap_or(0.0);
            let target = jobs
                .iter()
                .find(|(_, j)| {
                    j.snap.get("kind").and_then(Value::as_str) == Some("model")
                        && j.snap.get("group").and_then(Value::as_str) == Some(group)
                })
                .and_then(|(_, j)| j.snap.get("target").and_then(Value::as_str).map(str::to_string));
            // Another model of the same repo, queued, running or finished,
            // may rely on the sidecars this group fetched.
            let other_group_uses_target = target.is_some_and(|t| {
                jobs.iter().any(|(_, j)| {
                    j.snap.get("kind").and_then(Value::as_str) == Some("model")
                        && j.snap.get("target").and_then(Value::as_str) == Some(t.as_str())
                        && j.snap.get("group").and_then(Value::as_str) != Some(group)
                        && (active(state_of(&j.snap)) || state_of(&j.snap) == "done")
                })
            });
            let members = jobs
                .iter()
                .filter(|(_, j)| {
                    j.snap.get("kind").and_then(Value::as_str) == Some("model")
                        && j.snap.get("group").and_then(Value::as_str) == Some(group)
                })
                .map(|(k, j)| Member {
                    id: k.clone(),
                    state: state_of(&j.snap).to_string(),
                    dest: j.snap.get("dest").and_then(Value::as_str).unwrap_or_default().to_string(),
                    started: f(&j.snap, "startedAt"),
                    finished: f(&j.snap, "finishedAt"),
                    cancel: j.cancel.clone(),
                })
                .collect();
            (members, other_group_uses_target)
        };
        let Some(since) = members.iter().filter(|m| active(&m.state)).map(|m| m.started).reduce(f64::min) else {
            // Nothing running: a finished model, not a download.
            return;
        };
        let mut folders = Vec::new();
        for m in &members {
            if active(&m.state) {
                m.cancel.abort();
                continue;
            }
            if m.dest.is_empty() {
                continue;
            }
            let part = format!("{}.part", m.dest);
            match m.state.as_str() {
                "done" if m.finished >= since => {
                    // A finished extra file (projector, shard) stays when
                    // another download of the same repo may rely on it.
                    if !(other_group_uses_target && m.id != group) {
                        note_removal(&m.dest, std::fs::remove_file(&m.dest));
                        folders.extend(std::path::Path::new(&m.dest).parent().map(std::path::Path::to_path_buf));
                    }
                    self.settle(&m.id, &m.cancel, "cancelled", Some("Cancelled."));
                }
                "failed" => note_removal(&part, std::fs::remove_file(&part)),
                _ => {}
            }
        }
        folders.sort();
        folders.dedup();
        for dir in folders {
            // Only if empty: a folder with anything else in it is kept.
            let _ = std::fs::remove_dir(dir);
        }
    }

    /// Drop a job from the list; a running one is cancelled first (`dismiss`).
    pub fn dismiss(&self, id: &str) {
        let mut jobs = self.0.jobs.lock().unwrap();
        let Some(at) = jobs.iter().position(|(k, _)| k == id) else { return };
        let (_, job) = jobs.remove(at);
        if active(state_of(&job.snap)) {
            job.cancel.abort();
        }
        drop(jobs);
        self.notify(true);
    }
}

/// Say so when deleting a file failed for any reason but its being gone already.
fn note_removal(path: &str, result: std::io::Result<()>) {
    if let Err(e) = result
        && e.kind() != std::io::ErrorKind::NotFound
    {
        eprintln!("nekko-engine: could not delete {path} after a cancelled download: {e}");
    }
}

/// Bytes per second over the recent window, not the whole transfer.
fn sample_rate(job: &mut Job, now: f64, received: f64) {
    job.rate_samples.push((now, received));
    while job.rate_samples.len() > 1 && now - job.rate_samples[0].0 > RATE_WINDOW_MS {
        job.rate_samples.remove(0);
    }
    let (at, bytes) = job.rate_samples[0];
    let span = now - at;
    if span > 500.0 {
        job.snap.insert("bytesPerSecond".into(), num((received - bytes) * 1000.0 / span));
    }
}
