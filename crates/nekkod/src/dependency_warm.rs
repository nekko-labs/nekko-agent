//! Internal Rust dependency pilot. No wire DTOs, startup jobs or shell integration.
//! Only the daemon's authenticated policy/approval path may construct requests.

use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::watch;

#[cfg(target_os = "macos")]
mod macos;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Scope([u8; 32]);

/// Resolved by the daemon, never deserialized from a client request. The project
/// marker must come from a revalidated managed checkout, not the settings row.
pub(crate) struct Membership<'a> {
    pub principal: &'a str,
    pub profile: &'a str,
    pub managed_project: &'a str,
    pub workspace: &'a str,
    pub repo: &'a str,
    pub trust: &'a str,
    pub sources: &'a str,
}

impl Scope {
    pub(crate) fn for_group(settings: &Value, m: Membership<'_>) -> Result<Self, Stop> {
        let rows = settings.get("dependencyProjects").and_then(Value::as_array).ok_or(Stop::NotManaged)?;
        let mut matches = rows.iter().filter(|row| {
            row.get("workspaceIds")
                .and_then(Value::as_array)
                .is_some_and(|ids| ids.iter().any(|id| id.as_str() == Some(m.workspace)))
        });
        let row = matches.next().ok_or(Stop::NotManaged)?;
        let ids = row["workspaceIds"].as_array().ok_or(Stop::NotManaged)?;
        let valid_id = m
            .managed_project
            .strip_prefix("dp_")
            .is_some_and(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));
        if !valid_id
            || matches.next().is_some()
            || row["id"].as_str() != Some(m.managed_project)
            || rows.iter().filter(|r| r["id"].as_str() == Some(m.managed_project)).count() != 1
            || row["name"].as_str().is_none_or(|s| s.trim().is_empty())
            || row["boundary"].as_str() != Some("group")
            || ids.iter().enumerate().any(|(i, id)| id.as_str().is_none_or(str::is_empty) || ids[..i].contains(id))
        {
            return Err(Stop::NotManaged);
        }
        match row["reuse"].as_str() {
            Some("project") => {}
            Some("private") => return Err(Stop::Private),
            _ => return Err(Stop::NotManaged),
        }
        let parts = [m.principal, m.profile, m.managed_project, m.repo, m.trust, m.sources];
        if parts.iter().any(|id| !valid_key(id)) || !valid_key(m.workspace) {
            return Err(Stop::NotManaged);
        }
        // In addition to the UID namespace and permissions on the store. No
        // stable ID or repo path is printed in status or used as a file name.
        Ok(Self(digest("rust-group-v1", &parts)))
    }
}

fn valid_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= 1024 && !key.chars().any(char::is_control)
}

fn digest(version: &str, fields: &[&str]) -> [u8; 32] {
    let mut hash = Sha256::new();
    hash.update(version);
    for field in fields {
        hash.update((field.len() as u64).to_be_bytes());
        hash.update(field.as_bytes());
    }
    hash.finalize().into()
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Purpose {
    /// Optional, low-priority, idle-only. Requires independent cache opt-in.
    Warm,
    /// Explicit foreground compile of the same recipe, optionally unwrapped.
    Compile,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Cache {
    Off,
    Local,
}

/// The service does not open a live worktree, export Git, or fetch dependencies.
/// The daemon supplies a leased, immutable, clean revision export (no .git,
/// ignored files or credentials). The lease must survive for the entire job.
/// Optional vendored Cargo sources also come from the approved export.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Request {
    pub scope: Scope,
    pub checkout: String,
    pub revision: String,
    pub approval: String,
    pub source: PathBuf,
    pub vendor: Option<PathBuf>,
    pub purpose: Purpose,
    pub cache: Cache,
}

/// Exact native tools selected by the daemon, not PATH, a rustup shim, repo
/// config or an executable suggested by the requester. This instance is tied
/// to one pinned host toolchain and one owner-private store.
#[derive(Clone, Debug)]
pub(crate) struct Tools {
    /// Stable version identity covering the pinned compiler, SDK and linker.
    pub build_identity: String,
    pub rust_toolchain: PathBuf,
    pub clang: PathBuf,
    pub linker: PathBuf,
    pub sdk: PathBuf,
    pub sccache: Option<PathBuf>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Stop {
    NotManaged,
    Private,
    NotApproved,
    NotIdle,
    Busy,
    Unsupported,
    CacheUnavailable,
    InvalidInput,
    Storage,
    TimedOut,
    Canceled,
    CargoFailed,
    ScriptOrMacro,
    RunnerFailed,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum State {
    Starting,
    Running,
    Compiled { cache_hits: Option<u64> },
    Stopped(Stop),
}

impl State {
    fn terminal(self) -> bool {
        matches!(self, Self::Compiled { .. } | Self::Stopped(_))
    }
}

#[derive(Clone)]
pub(crate) struct Job {
    state: watch::Receiver<State>,
    canceled: Arc<AtomicBool>,
}

impl Job {
    pub(crate) fn state(&self) -> State {
        *self.state.borrow()
    }

    /// All handles for the same approved job share cancellation.
    pub(crate) fn cancel(&self) {
        self.canceled.store(true, Ordering::Release);
    }

    pub(crate) async fn wait(mut self) -> State {
        loop {
            let state = *self.state.borrow_and_update();
            if state.terminal() {
                return state;
            }
            if self.state.changed().await.is_err() {
                return State::Stopped(Stop::RunnerFailed);
            }
        }
    }
}

/// Fast, nonblocking current policy lookups. `approved` must re-resolve the
/// scope, managed checkout, snapshot lease, revision and exact one-job grant
/// (including separate compile/cache/warm consent) every time. It must not
/// merely return the approval's initial value. `idle` is the daemon's workload
/// and pressure gate, not a signal reported to other projects.
pub(crate) trait Policy: Send + Sync + 'static {
    fn approved(&self, request: &Request) -> bool;
    fn idle(&self) -> bool;
}

struct Active {
    request: Request,
    job: Job,
}

pub(crate) struct Service {
    root: PathBuf,
    tools: Tools,
    policy: Arc<dyn Policy>,
    active: Arc<Mutex<Option<Active>>>,
}

impl Service {
    /// Construction does no I/O. Use one service per daemon, with a child of
    /// its canonical, owner-controlled data directory as `root`.
    pub(crate) fn new(root: PathBuf, tools: Tools, policy: Arc<dyn Policy>) -> Self {
        Self { root, tools, policy, active: Arc::default() }
    }

    pub(crate) fn start(&self, request: Request) -> Result<Job, Stop> {
        if !valid_key(&request.checkout) || !valid_key(&request.revision) || !valid_key(&request.approval) {
            return Err(Stop::InvalidInput);
        }
        if !self.policy.approved(&request) {
            return Err(Stop::NotApproved);
        }
        #[cfg(not(target_os = "macos"))]
        return Err(Stop::Unsupported);
        #[cfg(target_os = "macos")]
        self.start_local(request)
    }

    #[cfg(target_os = "macos")]
    fn start_local(&self, request: Request) -> Result<Job, Stop> {
        if (request.purpose == Purpose::Warm && request.cache != Cache::Local)
            || (request.cache == Cache::Local && self.tools.sccache.is_none())
        {
            return Err(Stop::CacheUnavailable);
        }
        if request.purpose == Purpose::Warm && !self.policy.idle() {
            self.preempt_warm();
            return Err(Stop::NotIdle);
        }
        let mut active = self.active.lock().map_err(|_| Stop::RunnerFailed)?;
        if let Some(active) = active.as_ref() {
            if active.request == request && !active.job.canceled.load(Ordering::Acquire) {
                return Ok(active.job.clone());
            }
            if request.purpose == Purpose::Compile && active.request.purpose == Purpose::Warm {
                active.job.cancel();
            }
            // No implicit queue, replay, backoff, or cross-checkout job handle.
            return Err(Stop::Busy);
        }
        let (state, receiver) = watch::channel(State::Starting);
        let job = Job { state: receiver, canceled: Arc::default() };
        let canceled = job.canceled.clone();
        *active = Some(Active { request: request.clone(), job: job.clone() });
        let (slot, policy, root, tools) =
            (self.active.clone(), self.policy.clone(), self.root.clone(), self.tools.clone());
        let worker = std::thread::Builder::new().name("dependency-warm".into()).spawn(move || {
            // Clear the slot even if a daemon policy callback unwinds. Process
            // and directory guards in the worker are dropped before publication.
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                macos::run(&root, &tools, &*policy, &request, &canceled, &state)
            }))
            .unwrap_or(Err(Stop::RunnerFailed));
            if let Ok(mut slot) = slot.lock() {
                *slot = None;
                state.send_replace(match result {
                    Ok(cache_hits) => State::Compiled { cache_hits },
                    Err(stop) => State::Stopped(stop),
                });
            }
        });
        if worker.is_err() {
            *active = None;
            return Err(Stop::RunnerFailed);
        }
        Ok(job)
    }

    pub(crate) fn preempt_warm(&self) {
        if let Ok(active) = self.active.lock()
            && let Some(active) = active.as_ref().filter(|a| a.request.purpose == Purpose::Warm)
        {
            active.job.cancel();
        }
    }

    /// Signal the active job and give graceful daemon shutdown something to
    /// await. There are no queued jobs to restore after a restart.
    pub(crate) fn cancel_active(&self) -> Option<Job> {
        let active = self.active.lock().ok()?;
        let job = active.as_ref()?.job.clone();
        job.cancel();
        Some(job)
    }
}

impl Drop for Service {
    fn drop(&mut self) {
        self.cancel_active();
    }
}

#[cfg(test)]
mod tests;
