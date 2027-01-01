//! The runner supervisor: every `TICK` it reads the Mac, stops what the gates
//! or the hard limits say must stop, boots at most one new job VM, follows
//! each VM's registration, and cleans up VMs that ended. Each slot runs one
//! job in a throwaway clone: Starting (booting, not yet online), Ready (online,
//! waiting for a job), Running, Draining (a gate failed; the job has a grace
//! period), Cleaning (stopped or stopping; its clone is deleted once the
//! helper is reaped).

use super::audit::{self, AuditLine, AuditResult, SlotEvent, Today};
use super::provider::{JobRef, Minted, Provider, ProviderError, QueuedJob, RunnerStatus};
use super::saved::{self, SavedVms, SavedWait, ready_to_save};
use super::signals::{MacState, Sense, signals_for};
use super::store::{RunnerRecord, overlaps};
use super::updates::write_atomic;
use super::vm::{CONSOLE_LOG, Memory, RunHandle, RunSpec, Stopped, Vm, reap, write_raw_seed, write_wait_disk};
use crate::awake::Awake;
use nekko_runner::{
    Decision, Guest, HostFacts, MAX_MACOS_VMS, Priority, Reason, RunnerConfig, RunnerSettings, SizeSuggestion,
    SlotLimit, Usage, blank_stats_disk, cpus_per_vm, evaluate, hold_awake, keep_idle, linux_slots_available,
    macos_slots_explained, parse_stats, recommended_runner_memory_mb, runner_memory_mb, suggest_size, vms_wanted,
    warm_slots,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::future::Future;
use std::io::Read as _;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicU64, Ordering};
use std::time::Duration;
use tokio::sync::oneshot::error::TryRecvError;

pub const TICK: Duration = Duration::from_secs(5);
/// A wall-clock jump this far past a tick means the Mac slept.
pub const WAKE_GAP_SECS: f64 = 60.0;
pub const STATUS_POLL: Duration = Duration::from_secs(15);
pub const QUEUE_POLL: Duration = Duration::from_secs(30);
/// A ready VM above what is wanted stops after this long.
pub const IDLE_READY_SECS: u64 = 180;
pub const BOOT_TIMEOUT: Duration = Duration::from_secs(600);
pub const RERUN_EVERY: Duration = Duration::from_secs(60);
pub const RERUN_FOR: Duration = Duration::from_secs(30 * 60);
/// A failed registration removal backs off from `RERUN_EVERY`, doubling up to this.
pub const REMOVE_BACKOFF_MAX: Duration = Duration::from_secs(10 * 60);
/// How long a removed record waits for its failed removals before it is handed back anyway.
pub const REMOVE_FOR: Duration = Duration::from_secs(60 * 60);
pub const MAX_START_FAILURES: u32 = 3;
/// Bounds every provider call, so a slow CI service never holds up the next
/// tick's hard limits for long.
const PROVIDER_TIMEOUT: Duration = Duration::from_secs(15);
/// How long a wake waits for killed VMs to be reaped before moving on.
const KILL_WAIT: Duration = Duration::from_secs(10);
const NO_IMAGE: &str = "No VM image yet.";
const NO_LINUX_IMAGE: &str = "No Linux image yet.";
/// The Linux golden image, beside the macOS one under `images/`.
pub const LINUX_IMAGE: &str = "linux";

/// The macOS place an image build takes from the runners. From its first VM
/// stage to its end the build wants one, and the supervisor gives it up: no new
/// VM, no refilled slot, and an idle VM stopped at once. A running job is never stopped.
#[derive(Debug, Default)]
pub struct BuildSlot {
    wants: AtomicBool,
    /// VMs the build's driver has up (`HelperVm::live`), which `count-vms` already sees.
    pub build_vms: Arc<AtomicU8>,
    /// Our macOS runner VMs as of the last tick, for the build's waiting reason.
    runner_vms: AtomicU8,
    /// Supervisor ticks begun, and the number of the last one finished.
    ticks_begun: AtomicU64,
    ticks_done: AtomicU64,
    /// `ticks_begun` when the build asked for its place. A tick already under way then may
    /// still be starting a runner VM that no count shows yet (#2384).
    asked_at: AtomicU64,
}

impl BuildSlot {
    pub fn new(build_vms: Arc<AtomicU8>) -> Self {
        Self { build_vms, ..Default::default() }
    }

    pub fn want(&self, on: bool) {
        // `wants` first: any tick that begins after `asked_at` is read sees it and starts nothing.
        let was = self.wants.swap(on, Ordering::SeqCst);
        if on && !was {
            self.asked_at.store(self.ticks_begun.load(Ordering::SeqCst), Ordering::SeqCst);
        }
    }

    /// Whether a tick that began after the build asked has finished, so its starts are in
    /// `runner_vms` and no other start is under way. With no supervisor ticking, nothing can
    /// be starting, and the build does not wait for it.
    pub fn settled(&self) -> bool {
        self.ticks_begun.load(Ordering::SeqCst) == 0
            || self.ticks_done.load(Ordering::SeqCst) > self.asked_at.load(Ordering::SeqCst)
    }

    pub(super) fn begin_tick(&self) -> u64 {
        self.ticks_begun.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub(super) fn end_tick(&self, n: u64) {
        self.ticks_done.store(n, Ordering::SeqCst);
    }

    pub fn wants(&self) -> bool {
        self.wants.load(Ordering::SeqCst)
    }

    pub fn runner_vms(&self) -> u8 {
        self.runner_vms.load(Ordering::SeqCst)
    }

    pub(super) fn set_runner_vms(&self, n: u8) {
        self.runner_vms.store(n, Ordering::SeqCst);
    }

    /// The place the build holds while none of its VMs is up, which `count-vms` cannot see.
    fn held_unused(&self) -> u8 {
        u8::from(self.wants() && self.build_vms.load(Ordering::SeqCst) == 0)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RunnerState {
    Off,
    Waiting,
    Ready,
    Running,
    Draining,
    Cleaning,
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SlotState {
    Starting,
    Ready,
    Running,
    Draining,
    Cleaning,
    /// Not for a job: a VM being warmed up and saved for the jobs to come.
    Saving,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SlotView {
    pub guest: Guest,
    pub state: SlotState,
    /// The VM's name, for `runner:liveLog`.
    pub vm: String,
    /// Started for a job the owner accepted now.
    pub boosted: bool,
    pub job: Option<JobRef>,
    /// The job's name from the runner's own console, while `job` is not found yet.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub job_name: Option<String>,
    /// Why the last lookup of the job failed, while `job` is not found yet.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lookup_error: Option<String>,
    pub since: u64,
    pub drain_ends_at: Option<u64>,
    /// Why a VM being saved is held still; empty while it is not.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub paused_why: Vec<Reason>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunnerView {
    pub config: RunnerConfig,
    pub provider: &'static str,
    pub state: RunnerState,
    pub slots: Vec<SlotView>,
    pub reasons: Vec<Reason>,
    pub available: u8,
    pub limit: Option<SlotLimit>,
    /// Linux VMs that may run now (no Apple cap; the memory macOS leaves).
    pub linux_available: u8,
    /// Why Linux slots cannot start, when they are asked for.
    pub linux_error: Option<String>,
    pub awake: bool,
    pub error: Option<String>,
    pub today: Today,
    pub host: HostView,
    /// The repos an org runner serves, for the message that connects its workflows.
    pub repos: Vec<String>,
    /// A public repo's approval is unsettled, so the daemon keeps this runner off.
    pub fork_approval_open: bool,
    /// This runner's last jobs, newest first.
    pub recent: Vec<AuditLine>,
    /// Jobs waiting for a runner with this one's labels, as last polled.
    pub queue: Vec<QueuedJob>,
    /// Why Accept now would not start a VM (the hard limits Runner first still keeps); empty when it would.
    pub accept_why: Vec<Reason>,
    /// The VM size that fits its last jobs; `None` until the Mac has been read.
    pub suggested_size: Option<SizeSuggestion>,
    /// Why Nekko Cloud refused this runner's picker presence, while `cloudPicker` is on.
    pub cloud_picker_error: Option<String>,
    /// Why there is no saved VM yet, when making one was given up, and when it is tried again.
    pub saved_vm: Option<SavedWait>,
}

/// The Mac's facts as one runner sees them, for the settings sheet.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostView {
    pub ram_mb: u64,
    pub cores: u8,
    pub recommended_memory_mb: u64,
    pub runner_memory_mb: u64,
    pub cpus_per_vm: u8,
    pub on_battery: Option<bool>,
    pub battery_pct: Option<f64>,
    pub network_id: Option<String>,
    pub network_trusted: bool,
}

impl HostView {
    fn of(m: &MacState, s: &nekko_runner::RunnerSettings) -> HostView {
        let host = HostFacts { ram_mb: m.ram_mb, cores: m.cores, other_macos_vms: 0, user_memory_mb: m.user_memory_mb };
        HostView {
            ram_mb: m.ram_mb,
            cores: m.cores,
            recommended_memory_mb: recommended_runner_memory_mb(&host),
            runner_memory_mb: runner_memory_mb(s, &host),
            cpus_per_vm: cpus_per_vm(s, &host),
            on_battery: m.power.map(|p| p.on_battery),
            battery_pct: m.power.and_then(|p| p.percent),
            network_id: m.network_id.clone(),
            network_trusted: m.network_id.as_ref().is_some_and(|id| s.trusted_networks.contains(id)),
        }
    }
}

/// Lines kept per runner for `RunnerView::recent`.
const RECENT: usize = 5;
/// How far back a runner's job usage counts toward its suggested size.
const USAGE_WINDOW_SECS: u64 = 30 * 24 * 3600;

/// Why we stopped a VM.
struct Stop {
    reasons: Vec<String>,
    /// False for `maxJobTime`: a job that ran out of time is not re-run.
    rerun: bool,
    /// Lost to a sleep rather than stopped on purpose.
    lost: bool,
    killed: bool,
}

/// How much of a console log is read for the job's name: it comes right after boot.
const CONSOLE_JOB_SCAN: u64 = 256 * 1024;
/// The longest job name taken from a console.
const CONSOLE_JOB_NAME_MAX: usize = 200;

/// The name in GitHub's runner line `<time>: Running job: <name>`. Only the first
/// complete such line counts: the job's own output comes after it and could print another.
fn console_job_name(path: &Path) -> Option<String> {
    let mut head = Vec::new();
    std::fs::File::open(path).ok()?.take(CONSOLE_JOB_SCAN).read_to_end(&mut head).ok()?;
    let text = String::from_utf8_lossy(&head);
    // The last piece may be a line still being written.
    let (complete, _) = text.rsplit_once('\n')?;
    let line = complete.split('\n').find(|l| l.contains(": Running job: "))?;
    let (_, name) = line.split_once(": Running job: ")?;
    let name: String = name.trim().chars().filter(|c| !c.is_control()).take(CONSOLE_JOB_NAME_MAX).collect();
    (!name.is_empty()).then_some(name)
}

struct Slot {
    /// The runner name, also the folder under `vms/`.
    name: String,
    guest: Guest,
    runner_id: u64,
    handle: RunHandle,
    cpus: u8,
    memory_mb: u32,
    state: SlotState,
    since: f64,
    started_at: f64,
    polled_at: f64,
    online: bool,
    /// When the provider first reported `Busy`.
    busy_since: Option<f64>,
    idle_since: Option<f64>,
    job: Option<JobRef>,
    /// The name the runner printed on the console, until the provider finds `job`.
    job_name: Option<String>,
    /// Why the last job lookup failed (auth errors go on the runner instead).
    lookup_error: Option<String>,
    drain_ends_at: Option<f64>,
    stop: Option<Stop>,
    events: Vec<SlotEvent>,
    /// Started for an accepted job: judged as if the runner were in Runner first.
    boosted: bool,
    /// The saved VM it started from.
    restored: Option<String>,
}

/// A VM on its way to being a saved one. It has no registration and never gets a job.
struct Making {
    /// Its folder under `vms/`.
    vm: String,
    /// Its name under `saved/`.
    name: String,
    handle: RunHandle,
    memory_mb: u32,
    since: f64,
    saving: bool,
    killed: bool,
    /// What it was killed for, when that was something else: its end is then not a failure.
    stopped: Option<Vec<String>>,
    /// Held still since then, and for how long before that.
    paused_at: Option<f64>,
    paused_secs: f64,
    paused_why: Vec<Reason>,
}

impl Making {
    fn kill(&mut self, stopped: Option<Vec<String>>) {
        if !self.killed {
            (self.killed, self.stopped) = (true, stopped);
            self.handle.kill();
        }
    }

    /// Holds it still while there is a `why`, and lets it go on when there is none.
    fn pause(&mut self, why: &[Reason], now: f64) {
        self.paused_why = why.to_vec();
        match (self.paused_at, why.is_empty()) {
            (None, false) => self.paused_at = Some(now),
            (Some(at), true) => {
                self.paused_secs += now - at;
                self.paused_at = None;
            }
            _ => return,
        }
        self.handle.pause(self.paused_at.is_some());
    }

    /// Saves it, paused or not. The limit counts again, so a save that hangs ends too.
    fn save(&mut self, now: f64) {
        self.saving = true;
        self.paused_why.clear();
        self.paused_secs += self.paused_at.take().map_or(0.0, |at| now - at);
        self.handle.save();
    }

    /// Seconds it has run, pauses left out.
    fn ran(&self, now: f64) -> f64 {
        self.paused_at.unwrap_or(now) - self.since - self.paused_secs
    }
}

/// What a paused VM no longer adds to: the CPU and its heat. Anything else (its memory, the battery,
/// the network) stops it.
fn pause_is_enough(why: &[Reason]) -> bool {
    why.iter().all(|r| matches!(r, Reason::UserBusy | Reason::ThermalSerious))
}

impl Slot {
    /// Keeps what a job lookup found; returns an auth error for the runner.
    /// Until the provider finds the job, the runner's console may name it.
    fn take_lookup(
        &mut self,
        found: Result<Option<JobRef>, ProviderError>,
        vms: &Path,
        runner_id: &str,
    ) -> Option<String> {
        let mut auth = None;
        match found {
            Ok(job) => {
                if job.is_some() {
                    self.job = job;
                }
                self.lookup_error = None;
            }
            Err(ProviderError::Auth(e)) => auth = Some(e),
            Err(e) => {
                eprintln!("runner {runner_id}: {e}");
                self.lookup_error = Some(e.to_string());
            }
        }
        if self.job.is_none() && self.job_name.is_none() {
            self.job_name = console_job_name(&vms.join(&self.name).join(CONSOLE_LOG));
        }
        auth
    }

    fn set_state(&mut self, state: SlotState, now: f64) {
        if self.state != state {
            self.state = state;
            self.since = now;
            self.events.push(SlotEvent { ts: now as u64, state });
        }
    }

    /// Asks the VM to shut down, or kills it; a later kill escalates a stop.
    fn halt(&mut self, now: f64, reasons: Vec<String>, kill: bool, rerun: bool) {
        if self.stop.is_none() {
            self.stop = Some(Stop { reasons, rerun, lost: false, killed: false });
            self.drain_ends_at = None;
            self.set_state(SlotState::Cleaning, now);
            if !kill {
                self.handle.request_stop();
            }
        }
        if let Some(stop) = &mut self.stop
            && kill
            && !stop.killed
        {
            stop.killed = true;
            self.handle.kill();
        }
    }
}

/// The Linux side of a runner: booted on demand only, so no warm count.
#[derive(Default)]
struct LinuxSlots {
    available: u8,
    wanted: u8,
    queued: u32,
    queue_polled_at: Option<f64>,
    queue: Vec<QueuedJob>,
    blocked: Option<String>,
}

struct Runner {
    record: RunnerRecord,
    /// No longer in the records: its VMs are stopped and it goes once they are cleaned.
    dropped: bool,
    slots: Vec<Slot>,
    making: Option<Making>,
    /// The name under `saved/` of the saved VM this runner's jobs start from, there or not.
    saved_name: Option<String>,
    /// Sticky until the record changes: auth refused, or too many failed starts.
    error: Option<String>,
    /// Re-checked every tick.
    blocked: Option<String>,
    start_failures: u32,
    /// A new VM may start (every gate passes).
    gates_pass: bool,
    /// A booted VM with no job may stay: the gates without the start-only checks.
    keep_idle: bool,
    idle_why: Vec<Reason>,
    reasons: Vec<Reason>,
    available: u8,
    limit: Option<SlotLimit>,
    wanted: u8,
    queued: u32,
    queue_polled_at: Option<f64>,
    queue: Vec<QueuedJob>,
    /// (repo, job id) the owner declined or accepted; each is dropped once the job leaves the queue.
    declined: HashSet<(String, u64)>,
    accepted: HashSet<(String, u64)>,
    /// `gates_pass` and `keep_idle` as if the runner were in Runner first, for accepted jobs.
    boost_pass: bool,
    boost_keep: bool,
    boost_why: Vec<Reason>,
    linux: LinuxSlots,
    /// After a transient mint error, no mint before this.
    mint_after: Option<f64>,
    awake: bool,
    /// Newest first, at most `RECENT`; seeded from the audit log, then pushed to.
    recent: VecDeque<AuditLine>,
    /// Finished jobs' usage with their times, oldest first; seeded like `recent`.
    usage: Vec<(u64, Usage)>,
}

impl Runner {
    fn new(record: RunnerRecord) -> Runner {
        Runner {
            record,
            dropped: false,
            slots: Vec::new(),
            making: None,
            saved_name: None,
            error: None,
            blocked: None,
            start_failures: 0,
            gates_pass: false,
            keep_idle: false,
            idle_why: Vec::new(),
            reasons: Vec::new(),
            available: 0,
            limit: None,
            wanted: 0,
            queued: 0,
            queue_polled_at: None,
            queue: Vec::new(),
            declined: HashSet::new(),
            accepted: HashSet::new(),
            boost_pass: false,
            boost_keep: false,
            boost_why: Vec::new(),
            linux: LinuxSlots::default(),
            mint_after: None,
            awake: false,
            recent: VecDeque::new(),
            usage: Vec::new(),
        }
    }

    /// VMs of `guest`, stopping ones and one being saved included: they still hold a place.
    fn of(&self, guest: Guest) -> usize {
        self.slots.iter().filter(|s| s.guest == guest).count()
            + usize::from(guest == Guest::Macos && self.making.is_some())
    }

    fn live(&self, guest: Guest) -> usize {
        self.slots.iter().filter(|s| s.guest == guest && s.stop.is_none()).count()
    }

    fn busy(&self, guest: Guest) -> u8 {
        let n = self.slots.iter().filter(|s| s.guest == guest && s.busy_since.is_some() && s.stop.is_none()).count();
        u8::try_from(n).unwrap_or(u8::MAX)
    }

    /// Fewer live VMs of `guest` than wanted, and a free place among the available ones.
    fn may_add(&self, guest: Guest, wanted: u8, available: u8) -> bool {
        self.live(guest) < usize::from(wanted) && self.of(guest) < usize::from(available)
    }

    fn note(&mut self, e: ProviderError) {
        match e {
            ProviderError::Auth(m) => self.error = Some(m),
            ProviderError::Other(m) => eprintln!("runner {}: {m}", self.record.config.id),
        }
    }

    fn state(&self) -> RunnerState {
        let has = |st: SlotState| self.slots.iter().any(|s| s.state == st);
        if !self.record.config.settings.enabled {
            RunnerState::Off
        } else if self.error.is_some() || self.blocked.is_some() {
            RunnerState::Error
        } else if has(SlotState::Draining) {
            RunnerState::Draining
        } else if has(SlotState::Running) {
            RunnerState::Running
        } else if has(SlotState::Cleaning) {
            RunnerState::Cleaning
        } else if has(SlotState::Starting) || has(SlotState::Ready) || self.gates_pass {
            RunnerState::Ready
        } else {
            RunnerState::Waiting
        }
    }
}

/// A lost or stopped job waiting to be re-run.
struct Rerun {
    record: RunnerRecord,
    job: JobRef,
    first_at: f64,
    next_at: f64,
}

/// The file a busy VM keeps in its folder, so a daemon that restarts mid-job can audit the job as
/// lost and re-run it: the VM dies with the daemon and nothing else remembers what it was doing.
const JOB_JOURNAL: &str = "job.json";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JobJournal {
    runner_id: String,
    busy_since: u64,
    job: Option<JobRef>,
    events: Vec<SlotEvent>,
}

/// A job a restart cut off, found in `vms/` at start.
struct Recovered {
    runner_id: String,
    job: JobRef,
    first_at: f64,
}

/// What the owner asked of one runner's jobs from the UI; applied on the next tick.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Ask {
    /// Start no VM for this queued job.
    Decline(String, u64),
    /// Start a VM for this queued job now, as if the runner were in Runner first.
    Accept(String, u64),
    /// Forget a decline or an accept.
    Undo(String, u64),
    /// Re-run this job once its run has finished (a cancelled one finishes within seconds).
    Rerun(JobRef),
}

/// `s` in Runner first: what Accept now judges an accepted job's VM by.
fn boosted(s: &RunnerSettings) -> RunnerSettings {
    RunnerSettings { priority: Priority::RunnerFirst, ..s.clone() }
}

/// A registration whose removal failed; a live one still accepts jobs, so it is retried.
struct Removal {
    record: RunnerRecord,
    runner_id: u64,
    name: String,
    next_at: f64,
    /// Seconds to the next try after this one fails.
    backoff: f64,
    /// The credentials were refused: wait for a reconnect (`reset`).
    held: bool,
}

pub struct Supervisor<S: Sense, V: Vm, P: Provider> {
    runners_dir: PathBuf,
    sense: S,
    vm: Result<V, String>,
    provider: P,
    awake: Box<dyn Awake>,
    host: String,
    install: String,
    runners: Vec<Runner>,
    // Queued re-runs live in memory. A restart forgets them, but not the jobs a restart itself cut off
    // (`job.json` in each busy VM's folder, read by `start`).
    reruns: Vec<Rerun>,
    // shortcut: like `reruns`, lost on a crash. A live record's are swept by `start()`; a removed
    // record is not swept after a restart (its credentials may be gone), so `shutdown` audits them.
    removals: Vec<Removal>,
    /// Jobs found cut off by a daemon restart, waiting for their runner's record to queue a re-run.
    recovered: Vec<Recovered>,
    /// (repo, job id) of every job ever queued, so each is re-run at most once.
    rerun_seen: HashSet<(String, u64)>,
    /// The wall clock and the monotonic clock at the last tick: the wall
    /// clock keeps counting through sleep, the monotonic one does not.
    last_wall: Option<(f64, tokio::time::Instant)>,
    /// Records whose stale registrations were swept (once per id).
    swept: HashSet<String>,
    /// Removed records whose VMs are all cleaned, for [`Supervisor::take_gone`].
    /// With the wall clock at removal; held while its failed removals are retried.
    gone: Vec<(RunnerRecord, f64)>,
    serial: u64,
    day_start: u64,
    today: HashMap<String, Today>,
    /// The last sample, for `views`; `None` before the first tick.
    mac: Option<MacState>,
    /// An image build is running: it holds the Mac awake too.
    building: Arc<AtomicBool>,
    build_slot: Arc<BuildSlot>,
    saved: SavedVms,
}

/// A provider call that gives up after `PROVIDER_TIMEOUT`.
async fn call<T>(f: impl Future<Output = Result<T, ProviderError>>) -> Result<T, ProviderError> {
    tokio::time::timeout(PROVIDER_TIMEOUT, f)
        .await
        .unwrap_or_else(|_| Err(ProviderError::Other("the CI service did not answer in time".into())))
}

fn reason_names(why: &[Reason]) -> Vec<String> {
    why.iter().filter_map(|r| serde_json::to_value(r).ok()?.as_str().map(str::to_owned)).collect()
}

fn why(d: &Decision) -> &[Reason] {
    match d {
        Decision::Take => &[],
        Decision::Hold { why } | Decision::Drain { why, .. } | Decision::StopNow { why } => why,
    }
}

/// Unix seconds of the local midnight starting the day `ts` falls in.
fn local_midnight(ts: u64) -> u64 {
    use chrono::{Local, TimeZone};
    Local
        .timestamp_opt(ts as i64, 0)
        .single()
        .and_then(|t| t.date_naive().and_hms_opt(0, 0, 0))
        .and_then(|d| d.and_local_timezone(Local).earliest())
        .map_or(ts - ts % 86_400, |d| d.timestamp().max(0) as u64)
}

/// This install's id (8 lowercase hex, `<runners>/install-id`), made once, so
/// our runner names never match another Mac's, even one with the same name.
/// No randomness, no id: a fixed one would collide with every other such Mac.
fn install_id(runners_dir: &Path) -> Result<String, String> {
    let path = runners_dir.join("install-id");
    if let Ok(id) = std::fs::read_to_string(&path) {
        let id = id.trim();
        if id.len() == 8 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
            return Ok(id.to_owned());
        }
    }
    let mut b = [0u8; 4];
    getrandom::fill(&mut b)
        .map_err(|e| format!("CI runners are unavailable: this Mac could not make its runner id ({e})."))?;
    let id: String = b.iter().map(|x| format!("{x:02x}")).collect();
    let saved = std::fs::create_dir_all(runners_dir).and_then(|()| write_atomic(&path, id.as_bytes()));
    if let Err(e) = saved {
        eprintln!("runner: cannot save {}: {e}", path.display());
    }
    Ok(id)
}

/// Where a record's registrations live, for a person deleting them by hand.
fn place(r: &RunnerRecord) -> String {
    match (&r.config.scope, r.gitlab()) {
        (nekko_runner::Scope::Repo { owner, repo }, None) => format!("repo {owner}/{repo}"),
        (nekko_runner::Scope::Org { org }, None) => format!("org {org}"),
        (nekko_runner::Scope::Repo { owner, repo }, Some(g)) => {
            format!("project {owner}/{repo} (id {}) at {}", g.namespace_id, g.base_url)
        }
        (nekko_runner::Scope::Org { org }, Some(g)) => format!("group {org} (id {}) at {}", g.namespace_id, g.base_url),
    }
}

/// `<host>` in runner names: lowercase `[a-z0-9-]`.
pub(super) fn name_host(host: &str) -> String {
    host.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
}

/// A new VM's folder with its blank stats disk, and the run it is for.
fn vm_files(dir: &Path, seed: &str, (cpus, memory_mb): (u8, u32)) -> Result<RunSpec, String> {
    if let Some(vms) = dir.parent() {
        std::fs::create_dir_all(vms).map_err(|e| format!("cannot make the VMs folder: {e}"))?;
    }
    // 0700: the seed carries a credential until the runner registers.
    std::fs::DirBuilder::new().mode(0o700).create(dir).map_err(|e| format!("cannot make {}: {e}", dir.display()))?;
    let stats = dir.join("stats.img");
    std::fs::write(&stats, blank_stats_disk()).map_err(|e| format!("cannot make the stats disk: {e}"))?;
    let (bundle, seed) = (dir.join(saved::BUNDLE), dir.join(seed));
    Ok(RunSpec { bundle, cpus, memory_mb, seed, stats: Some(stats), memory: Memory::Boot })
}

async fn boot_vm(vm: &impl Vm, image: &Path, dir: &Path, job: &Minted, size: (u8, u32)) -> Result<RunHandle, String> {
    let spec = vm_files(dir, "seed.iso", size)?;
    vm.write_seed(&spec.seed, job.seed_file, &job.jit_config).await?;
    vm.clone_bundle(image, &spec.bundle).await?;
    vm.start(spec).await
}

/// A job's VM from the saved one in `from`, which is only ever copied.
async fn restore_vm(vm: &impl Vm, from: &Path, dir: &Path, job: &Minted, size: (u8, u32)) -> Result<RunHandle, String> {
    let spec = vm_files(dir, "seed.img", size)?;
    vm.copy_saved(&from.join(saved::BUNDLE), &spec.bundle).await?;
    // Last, so the time in it is as fresh as can be. Not the tick's: minting may have taken a while.
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
    write_raw_seed(&spec.seed, job.seed_file, &job.jit_config, now)?;
    vm.start(RunSpec { memory: Memory::Restore(from.join(saved::MEMORY)), ..spec }).await
}

impl<S: Sense, V: Vm, P: Provider> Supervisor<S, V, P> {
    pub fn new(
        runners_dir: PathBuf,
        sense: S,
        vm: Result<V, String>,
        provider: P,
        awake: Box<dyn Awake>,
        host_name: String,
    ) -> Self {
        let install = install_id(&runners_dir);
        // Without an id nothing may start: every runner shows why.
        let vm = match &install {
            Ok(_) => vm,
            Err(e) => Err(e.clone()),
        };
        Supervisor {
            install: install.unwrap_or_default(),
            saved: SavedVms::new(&runners_dir),
            runners_dir,
            sense,
            vm,
            provider,
            awake,
            host: name_host(&host_name),
            runners: Vec::new(),
            reruns: Vec::new(),
            removals: Vec::new(),
            recovered: Vec::new(),
            rerun_seen: HashSet::new(),
            last_wall: None,
            swept: HashSet::new(),
            gone: Vec::new(),
            serial: 0,
            day_start: u64::MAX,
            today: HashMap::new(),
            building: Arc::default(),
            build_slot: Arc::default(),
            mac: None,
        }
    }

    /// `nekko-<host>-<install>-`: our runner names are this plus `<unix secs>-<n>`.
    pub(super) fn prefix(&self) -> String {
        format!("nekko-{}-{}-", self.host, self.install)
    }

    fn vms_dir(&self) -> PathBuf {
        self.runners_dir.join("vms")
    }

    /// Before the first tick: reaps what a crash or a sleep left under `vms/`,
    /// removes our stale registrations, and loads today's totals.
    pub async fn start(&mut self) {
        let lost = self.read_journals();
        if let Err(e) = reap(&self.vms_dir()).await {
            eprintln!("runner: cannot clear {}: {e}", self.vms_dir().display());
        }
        self.sweep().await;
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
        self.roll_day(now);
        for line in lost {
            self.audit(&line);
        }
    }

    /// The jobs a restart cut off: every VM folder with a journal was busy when the daemon
    /// stopped. Each becomes a `Lost` audit line, and a re-run once its runner's record is known.
    fn read_journals(&mut self) -> Vec<AuditLine> {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
        let Ok(entries) = std::fs::read_dir(self.vms_dir()) else { return Vec::new() };
        let mut found = Vec::new();
        for e in entries.filter_map(|e| e.ok()) {
            if !e.file_type().is_ok_and(|t| t.is_dir()) {
                continue;
            }
            let path = e.path().join(JOB_JOURNAL);
            let Some(j) = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice::<JobJournal>(&b).ok()) else {
                continue;
            };
            found.push(j);
        }
        found.sort_by_key(|j| j.busy_since);
        let mut lines = Vec::new();
        for j in found {
            let job = j.job.as_ref();
            lines.push(AuditLine {
                ts: now,
                runner_id: j.runner_id.clone(),
                repo: job.map(|j| j.repo.clone()),
                workflow: job.map(|j| j.workflow.clone()),
                job: job.map(|j| j.job.clone()),
                result: AuditResult::Lost,
                seconds: now.saturating_sub(j.busy_since),
                reason: vec!["daemon restarted".into()],
                usage: None,
                job_id: job.map(|j| j.job_id),
                url: job.map(|j| j.url.clone()).filter(|u| !u.is_empty()),
                pr: job.and_then(|j| j.pr.clone()),
                events: j.events,
                vm: None,
            });
            if let Some(job) = j.job {
                self.recovered.push(Recovered { runner_id: j.runner_id, job, first_at: now as f64 });
            }
        }
        lines
    }

    /// Queues the re-run of each recovered job whose runner is known.
    fn adopt_recovered(&mut self, now: f64) {
        for q in std::mem::take(&mut self.recovered) {
            let Some(r) = self.runners.iter().find(|r| r.record.config.id == q.runner_id && !r.dropped) else {
                // The records may not have loaded yet: wait, but not for ever.
                if now - q.first_at <= RERUN_FOR.as_secs_f64() {
                    self.recovered.push(q);
                }
                continue;
            };
            if r.record.config.settings.rerun_lost_jobs && self.rerun_seen.insert((q.job.repo.clone(), q.job.job_id)) {
                self.reruns.push(Rerun { record: r.record.clone(), job: q.job, first_at: now, next_at: now });
            }
        }
    }

    /// Keeps each busy VM's journal current: its job may become known late.
    fn write_journals(&self) {
        for r in &self.runners {
            for slot in &r.slots {
                let (Some(busy), None) = (slot.busy_since, &slot.stop) else { continue };
                let j = JobJournal {
                    runner_id: r.record.config.id.clone(),
                    busy_since: busy as u64,
                    job: slot.job.clone(),
                    events: slot.events.clone(),
                };
                let dir = self.vms_dir().join(&slot.name);
                if let Ok(b) = serde_json::to_vec(&j)
                    && dir.is_dir()
                    && let Err(e) = std::fs::write(dir.join(JOB_JOURNAL), b)
                {
                    eprintln!("runner: cannot write the job journal of {}: {e}", slot.name);
                }
            }
        }
    }

    /// Whether a runner whose sweep could reach `r`'s registrations has a VM out.
    fn overlaps_live(&self, r: &RunnerRecord) -> bool {
        self.runners.iter().any(|o| overlaps(&o.record, r) && !o.slots.is_empty())
    }

    /// Removes stale registrations of each record not yet swept. The prefix
    /// matches every VM of ours, so a record waits while one of ours it
    /// overlaps is live.
    async fn sweep(&mut self) {
        let prefix = self.prefix();
        for i in 0..self.runners.len() {
            let r = &self.runners[i];
            if r.dropped || self.swept.contains(&r.record.config.id) || self.overlaps_live(&r.record) {
                continue;
            }
            self.swept.insert(r.record.config.id.clone());
            if let Err(e) = call(self.provider.remove_stale(&r.record, &prefix)).await {
                eprintln!("runner {}: cannot remove stale runners: {e}", r.record.config.id);
            }
        }
    }

    /// A changed record clears its error; a dropped one's VMs are stopped and cleaned on the next tick.
    pub fn set_records(&mut self, records: Vec<RunnerRecord>) {
        for r in &mut self.runners {
            r.dropped = true;
        }
        for rec in records {
            match self.runners.iter_mut().find(|r| r.record.config.id == rec.config.id) {
                Some(r) => {
                    if r.record != rec {
                        r.error = None;
                        r.start_failures = 0;
                        r.queue_polled_at = None;
                        r.linux.queue_polled_at = None;
                    }
                    r.record = rec;
                    r.dropped = false;
                }
                None => {
                    let mut r = Runner::new(rec);
                    r.recent = audit::recent(&self.runners_dir, &r.record.config.id, RECENT).into();
                    let since = (self.wall_now() as u64).saturating_sub(USAGE_WINDOW_SECS);
                    r.usage = audit::usage(&self.runners_dir, &r.record.config.id, since);
                    self.runners.push(r);
                }
            }
        }
        self.retire();
    }

    /// Moves removed runners with no VM left to `gone`.
    fn retire(&mut self) {
        let (gone, keep): (Vec<Runner>, Vec<Runner>) = std::mem::take(&mut self.runners)
            .into_iter()
            .partition(|r| r.dropped && r.slots.is_empty() && r.making.is_none());
        self.runners = keep;
        let now = self.wall_now();
        if !gone.is_empty() && self.runners.is_empty() {
            self.saved.keep_only(&HashSet::new());
        }
        self.gone.extend(gone.into_iter().map(|r| (r.record, now)));
    }

    /// Removed runners whose VMs are all cleaned, each handed back once after
    /// its offline registrations are swept; the caller may then forget its key.
    pub async fn take_gone(&mut self) -> Vec<RunnerRecord> {
        let now = self.wall_now();
        let prefix = self.prefix();
        let mut out = Vec::new();
        for (r, since) in std::mem::take(&mut self.gone) {
            let id = &r.config.id;
            let mine = || self.removals.iter().filter(|q| &q.record.config.id == id);
            let pending = mine().next().is_some();
            // Held ones wait for a reconnect, which a removed record never gets.
            let all_held = mine().all(|q| q.held);
            let early = now < since + REMOVE_FOR.as_secs_f64();
            // GitLab's sweep deletes whatever its status; GitHub's only offline runners, so it never waits.
            let live = r.gitlab().is_some() && self.overlaps_live(&r);
            // Its credentials are forgotten once handed back: until then the retries keep going.
            if early && ((pending && !all_held) || live) {
                self.gone.push((r, since));
                continue;
            }
            if pending {
                self.abandon_removals(&r, now);
            }
            if live {
                let what = format!(
                    "stale runners named {prefix}* in {} were not swept while an overlapping runner was busy; delete them by hand",
                    place(&r)
                );
                self.not_removed(&r, now, what);
            } else if let Err(e) = call(self.provider.remove_stale(&r, &prefix)).await {
                eprintln!("runner {id}: cannot remove stale runners: {e}");
            }
            out.push(r);
        }
        out
    }

    /// Never silent: each registration left behind is logged and audited for deletion by hand.
    fn abandon_removals(&mut self, r: &RunnerRecord, now: f64) {
        let (mine, keep) = std::mem::take(&mut self.removals)
            .into_iter()
            .partition::<Vec<_>, _>(|q| q.record.config.id == r.config.id);
        self.removals = keep;
        let place = place(r);
        for q in mine {
            let what =
                format!("runner {} ({}) in {place} could not be removed; delete it by hand", q.runner_id, q.name);
            self.not_removed(r, now, what);
        }
    }

    /// Logs and audits something of `r` left registered for deletion by hand.
    fn not_removed(&mut self, r: &RunnerRecord, now: f64, what: String) {
        eprintln!("runner {}: {what}", r.config.id);
        let line = AuditLine {
            ts: now as u64,
            runner_id: r.config.id.clone(),
            repo: None,
            workflow: None,
            job: None,
            result: AuditResult::NotRemoved,
            seconds: 0,
            reason: vec![what],
            usage: None,
            job_id: None,
            url: None,
            pr: None,
            events: vec![],
            vm: None,
        };
        self.audit(&line);
    }

    /// The daemon is stopping: the failed removals of removed records are audited, since
    /// nothing retries or sweeps them after a restart.
    pub fn shutdown(&mut self) {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64());
        for (r, _) in std::mem::take(&mut self.gone) {
            self.abandon_removals(&r, now);
        }
    }

    /// The owner reconnected: a sticky error is cleared even if the record did not change.
    pub fn reset(&mut self, id: &str) {
        if let Some(r) = self.runners.iter_mut().find(|r| r.record.config.id == id) {
            r.error = None;
            r.start_failures = 0;
        }
        for q in self.removals.iter_mut().filter(|q| q.record.config.id == id) {
            q.held = false;
            q.next_at = 0.0;
            q.backoff = RERUN_EVERY.as_secs_f64();
        }
    }

    /// The records of registrations still waiting for removal: their credentials stay.
    pub fn queued_removals(&self) -> impl Iterator<Item = &RunnerRecord> {
        self.removals.iter().map(|q| &q.record)
    }

    /// The wall clock of the last tick (0 before the first).
    fn wall_now(&self) -> f64 {
        self.last_wall.map_or(0.0, |(w, _)| w)
    }

    pub fn views(&self) -> Vec<RunnerView> {
        let vm_error = self.vm.as_ref().err();
        self.runners
            .iter()
            .filter(|r| !r.dropped)
            .map(|r| RunnerView {
                config: r.record.config.clone(),
                provider: r.record.provider(),
                state: if vm_error.is_some() && r.record.config.settings.enabled {
                    RunnerState::Error
                } else {
                    r.state()
                },
                slots: r
                    .slots
                    .iter()
                    .map(|s| SlotView {
                        guest: s.guest,
                        state: s.state,
                        vm: s.name.clone(),
                        boosted: s.boosted,
                        job: s.job.clone(),
                        job_name: s.job.is_none().then(|| s.job_name.clone()).flatten(),
                        lookup_error: s.job.is_none().then(|| s.lookup_error.clone()).flatten(),
                        since: s.since as u64,
                        drain_ends_at: s.drain_ends_at.map(|t| t as u64),
                        paused_why: Vec::new(),
                    })
                    .chain(r.making.iter().map(|m| SlotView {
                        guest: Guest::Macos,
                        state: SlotState::Saving,
                        vm: m.vm.clone(),
                        boosted: false,
                        job: None,
                        job_name: None,
                        lookup_error: None,
                        since: m.since as u64,
                        drain_ends_at: None,
                        paused_why: m.paused_why.clone(),
                    }))
                    .collect(),
                reasons: r.reasons.clone(),
                available: r.available,
                limit: r.limit,
                linux_available: r.linux.available,
                linux_error: r.linux.blocked.clone(),
                awake: r.awake,
                error: vm_error.cloned().or_else(|| r.error.clone()).or_else(|| r.blocked.clone()),
                today: self.today.get(&r.record.config.id).copied().unwrap_or_default(),
                host: self.mac.as_ref().map(|m| HostView::of(m, &r.record.config.settings)).unwrap_or_default(),
                repos: r.record.repos().to_vec(),
                fork_approval_open: r.record.fork_approval_open(),
                recent: r.recent.iter().cloned().collect(),
                queue: r
                    .queue
                    .iter()
                    .chain(&r.linux.queue)
                    .map(|q| QueuedJob {
                        declined: r.declined.contains(&q.key()),
                        accepted: r.accepted.contains(&q.key()),
                        ..q.clone()
                    })
                    .collect(),
                accept_why: r.boost_why.clone(),
                cloud_picker_error: None,
                saved_vm: r
                    .saved_name
                    .as_deref()
                    .filter(|_| r.record.config.settings.enabled && r.making.is_none())
                    .and_then(|name| self.saved.wait(name)),
                suggested_size: self.mac.as_ref().map(|m| {
                    let host = HostFacts {
                        ram_mb: m.ram_mb,
                        cores: m.cores,
                        other_macos_vms: 0,
                        user_memory_mb: m.user_memory_mb,
                    };
                    let since = (self.wall_now() as u64).saturating_sub(USAGE_WINDOW_SECS);
                    let jobs: Vec<Usage> = r.usage.iter().filter(|(ts, _)| *ts >= since).map(|(_, u)| *u).collect();
                    suggest_size(&jobs, &r.record.config.settings, &host)
                }),
            })
            .collect()
    }

    /// An image build's awake hold and the macOS place it takes from the runners.
    pub fn set_building(&mut self, building: Arc<AtomicBool>, build_slot: Arc<BuildSlot>) {
        self.building = building;
        self.build_slot = build_slot;
    }

    /// The Mac as of the last tick.
    pub fn mac_state(&self) -> Option<MacState> {
        self.mac.clone()
    }

    /// Memory of every VM still running, for the owner's usual-use history.
    pub fn running_vm_mb(&self) -> u64 {
        let making = self.runners.iter().flat_map(|r| &r.making).map(|m| u64::from(m.memory_mb));
        self.runners.iter().flat_map(|r| &r.slots).map(|s| u64::from(s.memory_mb)).chain(making).sum()
    }

    fn roll_day(&mut self, now: u64) {
        let midnight = local_midnight(now);
        if midnight != self.day_start {
            self.day_start = midnight;
            self.today = audit::today(&self.runners_dir, midnight);
        }
    }

    pub async fn tick(&mut self) {
        let n = self.build_slot.begin_tick();
        self.tick_once().await;
        // After this tick's starts and clean-ups, and with no runner left too, so the build never reads a stale count.
        let our_mac = self.runners.iter().map(|r| r.of(Guest::Macos)).sum::<usize>();
        self.build_slot.set_runner_vms(u8::try_from(our_mac).unwrap_or(u8::MAX));
        self.build_slot.end_tick(n);
    }

    async fn tick_once(&mut self) {
        // 1. Read the Mac.
        let m = self.sense.sample().await;
        self.mac = Some(m.clone());
        let now = m.wall_secs;
        let mono = tokio::time::Instant::now();
        // A slow tick (a VM start can take minutes) moves both clocks alike; only a sleep moves the wall alone.
        // A manual or NTP step of the clock by more than WAKE_GAP_SECS also reads as a wake.
        let slept = self
            .last_wall
            .is_some_and(|(wall, at)| (now - wall) - mono.duration_since(at).as_secs_f64() > WAKE_GAP_SECS);
        self.last_wall = Some((now, mono));
        self.roll_day(now as u64);
        for r in &mut self.runners {
            let (s, sig) = (&r.record.config.settings, signals_for(&m, &r.record.config.settings));
            let d = evaluate(s, &sig, false);
            r.gates_pass = d == Decision::Take;
            r.reasons = why(&d).to_vec();
            let keep = keep_idle(s, &sig);
            r.keep_idle = keep == Decision::Take;
            r.idle_why = why(&keep).to_vec();
            let b = boosted(s);
            let d = evaluate(&b, &sig, false);
            r.boost_pass = d == Decision::Take;
            r.boost_why = why(&d).to_vec();
            r.boost_keep = keep_idle(&b, &sig) == Decision::Take;
        }
        if self.vm.is_err() {
            self.awake.set(false);
            return;
        }
        if slept {
            self.wake(now).await;
        } else if !self.runners.is_empty() {
            self.run(&m, now).await;
        }
        // Also with no runner left: a removed record's registrations still need removing.
        self.retry_removals(now).await;
        self.write_journals();
        self.adopt_recovered(now);
        // 7. Keep awake.
        let mut hold = false;
        for r in self.runners.iter_mut().filter(|r| !r.dropped) {
            let s = &r.record.config.settings;
            let job = r.slots.iter().any(|s| matches!(s.state, SlotState::Running | SlotState::Draining));
            r.awake = hold_awake(s.keep_awake, job, r.gates_pass || (r.keep_idle && !r.slots.is_empty()));
            hold |= r.awake;
        }
        self.awake.set(hold || self.building.load(Ordering::SeqCst));
    }

    /// The Mac slept: every VM is killed, its job audited as lost and queued
    /// for a re-run, and `vms/` reaped. Nothing starts this tick.
    async fn wake(&mut self, now: f64) {
        for slot in self.runners.iter_mut().flat_map(|r| &mut r.slots) {
            slot.halt(now, vec!["slept".into()], true, true);
            if let Some(stop) = &mut slot.stop {
                stop.lost = true;
            }
        }
        for m in self.runners.iter_mut().flat_map(|r| &mut r.making) {
            m.kill(Some(vec!["slept".into()]));
        }
        let deadline = tokio::time::Instant::now() + KILL_WAIT;
        for ri in 0..self.runners.len() {
            if let Some(mut m) = self.runners[ri].making.take() {
                match tokio::time::timeout_at(deadline, &mut m.handle.done).await {
                    Ok(done) => self.made(m, done.unwrap_or(Stopped::Signal), now).await,
                    Err(_) => self.runners[ri].making = Some(m),
                }
            }
            for slot in std::mem::take(&mut self.runners[ri].slots) {
                let mut slot = slot;
                match tokio::time::timeout_at(deadline, &mut slot.handle.done).await {
                    Ok(done) => {
                        self.finish(ri, slot, done.unwrap_or(Stopped::Error("the VM driver went away".into())), now)
                            .await
                    }
                    // Not reaped yet: cleaned by a later tick, never deleted under a live helper.
                    Err(_) => self.runners[ri].slots.push(slot),
                }
            }
        }
        if self.runners.iter().all(|r| r.slots.is_empty() && r.making.is_none())
            && let Err(e) = reap(&self.vms_dir()).await
        {
            eprintln!("runner: cannot clear {}: {e}", self.vms_dir().display());
        }
        self.retire();
    }

    /// Steps 2 to 6 of a normal tick.
    async fn run(&mut self, m: &MacState, now: f64) {
        // 2. Every macOS VM on the Mac, ours and other apps'; a failed count counts as full.
        let count = match &self.vm {
            Ok(vm) => vm.count_macos_vms().await.unwrap_or_else(|e| {
                eprintln!("runner: cannot count VMs: {e}");
                MAX_MACOS_VMS
            }),
            Err(_) => return,
        };
        // Never fewer than the macOS VMs we know of, should the helper's count miss some.
        let our_mac = self.runners.iter().map(|r| r.of(Guest::Macos)).sum::<usize>();
        let build = usize::from(self.build_slot.build_vms.load(Ordering::SeqCst));
        let count = count.max(u8::try_from(our_mac + build).unwrap_or(u8::MAX));
        let held = self.build_slot.held_unused();
        let yield_to_build = self.build_slot.wants();

        self.sweep().await;

        // 3. Stop what must stop.
        let vms = self.vms_dir();
        for r in &mut self.runners {
            if let Some(making) = &mut r.making
                && !making.saving
            {
                // A job, an image build and the Mac's owner all come before a saved VM.
                let stop = if !r.record.config.settings.enabled || r.dropped || r.error.is_some() {
                    Some(reason_names(&[Reason::Off]))
                } else if r.queued > 0 {
                    Some(vec!["job".into()])
                } else if yield_to_build {
                    Some(vec!["imageBuild".into()])
                } else {
                    (!r.keep_idle && !pause_is_enough(&r.idle_why)).then(|| reason_names(&r.idle_why))
                };
                if stop.is_some() {
                    making.kill(stop);
                } else if ready_to_save(&vms.join(&making.vm).join(CONSOLE_LOG)) {
                    making.save(now);
                } else {
                    making.pause(&r.idle_why, now);
                }
            }
            if let Some(making) = &mut r.making
                && making.ran(now) >= saved::MAKE_LIMIT.as_secs_f64()
            {
                making.kill(None);
            }
            let s = &r.record.config.settings;
            let sig = signals_for(m, s);
            let (normal, boost) = (evaluate(s, &sig, true), evaluate(&boosted(s), &sig, true));
            let max_secs = f64::from(s.max_job_minutes) * 60.0;
            let idle_why = reason_names(&r.idle_why);
            for slot in &mut r.slots {
                if r.dropped {
                    slot.halt(now, vec!["removed".into()], true, true);
                    continue;
                }
                let running = if slot.boosted { &boost } else { &normal };
                let Some(busy_since) = slot.busy_since else {
                    // No job here, so stopping loses nothing.
                    if !(if slot.boosted { r.boost_keep } else { r.keep_idle }) {
                        slot.halt(now, idle_why.clone(), true, true);
                    }
                    continue;
                };
                if slot.stop.is_some() {
                    if let Decision::StopNow { why } = running {
                        slot.halt(now, reason_names(why), true, true);
                    }
                    continue;
                }
                let left = busy_since + max_secs - now;
                if left <= 0.0 {
                    slot.halt(now, vec!["maxJobTime".into()], false, false);
                    continue;
                }
                match running {
                    Decision::Take | Decision::Hold { .. } => {
                        slot.drain_ends_at = None;
                        slot.set_state(SlotState::Running, now);
                    }
                    Decision::Drain { grace_secs, why } => {
                        let ends = *slot.drain_ends_at.get_or_insert(now + (*grace_secs as f64).min(left));
                        slot.set_state(SlotState::Draining, now);
                        if now >= ends {
                            slot.halt(now, reason_names(why), false, true);
                        }
                    }
                    Decision::StopNow { why } => slot.halt(now, reason_names(why), true, true),
                }
            }
        }

        // 4. New VMs, at most one per tick across all runners. macOS first: Linux gets the
        // memory the macOS slots leave, and never counts toward Apple's cap.
        let linux_image = self.runners_dir.join("images").join(LINUX_IMAGE);
        let mut started = false;
        let making = self.runners.iter().any(|r| r.making.is_some());
        let save_key = self.vm.as_ref().ok().and_then(Vm::save_key);
        let mut saved_wanted = HashSet::new();
        for ri in 0..self.runners.len() {
            let r = &mut self.runners[ri];
            let s = r.record.config.settings.clone();
            let ours = u8::try_from(r.of(Guest::Macos)).unwrap_or(u8::MAX);
            let host = HostFacts {
                ram_mb: m.ram_mb,
                cores: m.cores,
                other_macos_vms: count.saturating_sub(ours).saturating_add(held),
                user_memory_mb: m.user_memory_mb,
            };
            let (available, limit) = macos_slots_explained(&s, &host);
            (r.available, r.limit) = (available, limit);
            r.wanted = 0;
            r.linux.wanted = 0;
            r.linux.available = if linux_image.is_dir() { linux_slots_available(&s, &host, available) } else { 0 };
            if r.dropped {
                continue;
            }
            let image = r.record.image.clone().unwrap_or_else(|| self.runners_dir.join("images").join("default"));
            // A runner with no macOS slots needs no macOS image.
            r.blocked = (s.macos_slots > 0 && !image.is_dir()).then(|| NO_IMAGE.into());
            r.linux.blocked = (s.linux_slots > 0 && !linux_image.is_dir()).then(|| NO_LINUX_IMAGE.into());
            // The size a job's VM has while no other app runs one.
            let size = (cpus_per_vm(&s, &HostFacts { other_macos_vms: 0, ..host }), s.memory_per_vm_mb);
            let saved = save_key
                .as_deref()
                .filter(|_| s.macos_slots > 0)
                .and_then(|key| SavedVms::name(&image, size.0, size.1, key));
            saved_wanted.extend(saved.clone());
            r.saved_name.clone_from(&saved);
            if r.error.is_some() || !s.enabled {
                continue;
            }
            // Polled whenever the runner is on, so the owner sees what waits even while the mode holds it.
            let poll_due = |at: Option<f64>| at.is_none_or(|t| now - t >= QUEUE_POLL.as_secs_f64());
            if s.macos_slots == 0 || r.blocked.is_some() {
                r.queue.clear();
            } else if poll_due(r.queue_polled_at) {
                r.queue_polled_at = Some(now);
                match call(self.provider.queued(&r.record, Guest::Macos)).await {
                    Ok(q) => r.queue = q,
                    Err(e) => r.note(e),
                }
            }
            if s.linux_slots == 0 || r.linux.blocked.is_some() {
                r.linux.queue.clear();
            } else if poll_due(r.linux.queue_polled_at) {
                r.linux.queue_polled_at = Some(now);
                match call(self.provider.queued(&r.record, Guest::Linux)).await {
                    Ok(q) => r.linux.queue = q,
                    Err(e) => r.note(e),
                }
            }
            let waiting: HashSet<(String, u64)> = r.queue.iter().chain(&r.linux.queue).map(QueuedJob::key).collect();
            r.declined.retain(|k| waiting.contains(k));
            r.accepted.retain(|k| waiting.contains(k));
            let count =
                |q: &[QueuedJob], set: &HashSet<(String, u64)>| q.iter().filter(|j| set.contains(&j.key())).count();
            r.queued = u32::try_from(r.queue.len() - count(&r.queue, &r.declined)).unwrap_or(u32::MAX);
            r.linux.queued =
                u32::try_from(r.linux.queue.len() - count(&r.linux.queue, &r.declined)).unwrap_or(u32::MAX);
            let accepted_mac = u8::try_from(count(&r.queue, &r.accepted)).unwrap_or(u8::MAX);
            let accepted_linux = u8::try_from(count(&r.linux.queue, &r.accepted)).unwrap_or(u8::MAX);
            let boosting = !r.accepted.is_empty() && r.boost_keep;
            // `wanted` is kept while booted VMs may stay, so a start-only gate (memory headroom,
            // which counts our own VMs as used) never idles them out.
            if !r.keep_idle && !boosting {
                continue;
            }
            // (what the mode wants, that plus a VM beside the busy ones for each accepted job).
            let keep = r.keep_idle;
            let want = |available: u8, warm: u8, busy: u8, queued: u32, accepted: u8| {
                let normal = if keep { vms_wanted(available, warm, busy, queued) } else { busy };
                let more = if boosting { normal.max(busy.saturating_add(accepted).min(available)) } else { normal };
                (normal, more)
            };
            let mac = if r.blocked.is_none() {
                want(available, warm_slots(&s, available), r.busy(Guest::Macos), r.queued, accepted_mac)
            } else {
                (0, 0)
            };
            let linux = if r.linux.available > 0 {
                want(r.linux.available, 0, r.busy(Guest::Linux), r.linux.queued, accepted_linux)
            } else {
                (0, 0)
            };
            (r.wanted, r.linux.wanted) = (mac.1, linux.1);
            if started {
                continue;
            }
            if let Some(name) = saved
                && !making
                && !yield_to_build
                && r.gates_pass
                && r.queue.is_empty()
                && available > 0
                && r.of(Guest::Macos) == 0
                && m.host.is_some_and(|h| !h.screen_locked)
                && self.saved.may_make(&name, now)
            {
                started = true;
                self.start_making(ri, &image, size, name, now).await;
                continue;
            }
            // A kept-ready VM waits until the saved one is made, then starts from it.
            if r.mint_after.is_some_and(|t| now < t) || (r.making.is_some() && r.queued == 0 && r.linux.queued == 0) {
                continue;
            }
            // Some(boosted): by the mode's gates up to what it wants, else by the boosted gates up to the accepted jobs.
            let pick = |guest: Guest, (normal, more): (u8, u8), available: u8| {
                if r.gates_pass && r.may_add(guest, normal, available) {
                    Some(false)
                } else {
                    (boosting && r.boost_pass && r.may_add(guest, more, available)).then_some(true)
                }
            };
            let next = pick(Guest::Macos, mac, available).map(|b| (Guest::Macos, image, b)).or_else(|| {
                pick(Guest::Linux, linux, r.linux.available).map(|b| (Guest::Linux, linux_image.clone(), b))
            });
            let Some((guest, image, boost)) = next else { continue };
            started = true;
            let spec = (cpus_per_vm(&s, &host), s.memory_per_vm_mb);
            // A start can hold this tick for minutes (bounded by the provider and Vm timeouts);
            // a hard limit that appears meanwhile is acted on next tick.
            self.start_vm(ri, &image, spec, now, guest, boost).await;
        }
        if save_key.is_some() {
            self.saved.keep_only(&saved_wanted);
        }

        // 5. Follow booting and ready VMs.
        for r in &mut self.runners {
            let mut excess_mac = r.live(Guest::Macos).saturating_sub(usize::from(r.wanted));
            let mut excess_linux = r.live(Guest::Linux).saturating_sub(usize::from(r.linux.wanted));
            for slot in &mut r.slots {
                let excess = if slot.guest == Guest::Linux { &mut excess_linux } else { &mut excess_mac };
                // A running job's steps move on: ask again, as often as a booting VM's status.
                if slot.stop.is_none() && slot.busy_since.is_some() && now - slot.polled_at >= STATUS_POLL.as_secs_f64()
                {
                    slot.polled_at = now;
                    let found = match &slot.job {
                        Some(known) => call(self.provider.refresh(&r.record, slot.runner_id, &slot.name, known)).await,
                        None => call(self.provider.job(&r.record, slot.runner_id, &slot.name)).await,
                    };
                    if let Some(e) = slot.take_lookup(found, &vms, &r.record.config.id) {
                        r.error = Some(e);
                    }
                }
                if slot.stop.is_some() || slot.busy_since.is_some() {
                    continue;
                }
                if now - slot.polled_at >= STATUS_POLL.as_secs_f64() {
                    slot.polled_at = now;
                    match call(self.provider.status(&r.record, slot.runner_id)).await {
                        Ok(RunnerStatus::Busy) => {
                            r.start_failures = 0;
                            slot.busy_since = Some(now);
                            slot.idle_since = None;
                            slot.set_state(SlotState::Running, now);
                            let found = call(self.provider.job(&r.record, slot.runner_id, &slot.name)).await;
                            if let Some(e) = slot.take_lookup(found, &vms, &r.record.config.id) {
                                r.error = Some(e);
                            }
                            continue;
                        }
                        Ok(RunnerStatus::Idle) => {
                            r.start_failures = 0;
                            slot.online = true;
                            slot.set_state(SlotState::Ready, now);
                        }
                        Ok(RunnerStatus::Offline | RunnerStatus::Missing) => {}
                        Err(ProviderError::Auth(e)) => r.error = Some(e),
                        Err(e) => eprintln!("runner {}: {e}", r.record.config.id),
                    }
                }
                if !slot.online {
                    let limit = if slot.restored.is_some() { saved::ONLINE_WITHIN } else { BOOT_TIMEOUT };
                    if now - slot.started_at >= limit.as_secs_f64() {
                        slot.halt(now, vec!["bootTimeout".into()], true, true);
                    }
                } else if *excess > 0 {
                    *excess -= 1;
                    let since = *slot.idle_since.get_or_insert(now);
                    // An image build waiting for this place gets it now.
                    let for_build = yield_to_build && slot.guest == Guest::Macos;
                    if for_build || now - since >= IDLE_READY_SECS as f64 {
                        slot.halt(now, vec!["idle".into()], true, true);
                    }
                } else {
                    slot.idle_since = None;
                }
            }
        }

        // 6. Clean up VMs whose helper is reaped, then re-run lost jobs.
        for ri in 0..self.runners.len() {
            if let Some(mut m) = self.runners[ri].making.take() {
                match m.handle.done.try_recv() {
                    Ok(done) => self.made(m, done, now).await,
                    Err(TryRecvError::Closed) => {
                        self.made(m, Stopped::Error("the VM driver went away".into()), now).await;
                    }
                    Err(TryRecvError::Empty) => self.runners[ri].making = Some(m),
                }
            }
            let mut i = 0;
            while i < self.runners[ri].slots.len() {
                let done = match self.runners[ri].slots[i].handle.done.try_recv() {
                    Ok(st) => st,
                    Err(TryRecvError::Closed) => Stopped::Error("the VM driver went away".into()),
                    Err(TryRecvError::Empty) => {
                        i += 1;
                        continue;
                    }
                };
                let slot = self.runners[ri].slots.remove(i);
                self.finish(ri, slot, done, now).await;
            }
        }
        self.retire();
        self.retry_reruns(now).await;
    }

    /// Removes a registration; a failure is retried every `RERUN_EVERY` (a gone one is `Ok`).
    async fn remove(&mut self, record: RunnerRecord, runner_id: u64, name: String, now: f64) {
        let q = Removal { record, runner_id, name, next_at: 0.0, backoff: RERUN_EVERY.as_secs_f64(), held: false };
        self.try_removal(q, now).await;
    }

    /// One try; a failure is queued again: held on `Auth` (shown as the runner's
    /// error) until `reset`, else after `backoff`, which doubles up to `REMOVE_BACKOFF_MAX`.
    async fn try_removal(&mut self, mut q: Removal, now: f64) {
        let Err(e) = call(self.provider.remove(&q.record, q.runner_id)).await else { return };
        eprintln!("runner {}: cannot remove runner {} ({}): {e}", q.record.config.id, q.runner_id, q.name);
        if let ProviderError::Auth(_) = &e {
            q.held = true;
            if let Some(r) = self.runners.iter_mut().find(|r| r.record.config.id == q.record.config.id) {
                r.note(e);
            }
        } else {
            q.next_at = now + q.backoff;
            q.backoff = (q.backoff * 2.0).min(REMOVE_BACKOFF_MAX.as_secs_f64());
        }
        self.removals.push(q);
    }

    async fn retry_removals(&mut self, now: f64) {
        for q in std::mem::take(&mut self.removals) {
            if q.held || now < q.next_at {
                self.removals.push(q);
            } else {
                self.try_removal(q, now).await;
            }
        }
    }

    /// Mint, seed, clone, start. A failure removes whatever it made, the
    /// registration included, and counts toward `MAX_START_FAILURES`.
    async fn start_vm(
        &mut self,
        ri: usize,
        image: &Path,
        (cpus, memory_mb): (u8, u32),
        now: f64,
        guest: Guest,
        boosted: bool,
    ) {
        let Ok(vm) = &self.vm else { return };
        self.serial += 1;
        let name = format!("{}{}-{}", self.prefix(), now as u64, self.serial);
        let dir = self.vms_dir().join(&name);
        let record = self.runners[ri].record.clone();
        let minted = match call(self.provider.mint(&record, &name, guest)).await {
            Ok(m) => m,
            Err(ProviderError::Auth(e)) => {
                self.runners[ri].error = Some(e);
                return;
            }
            // A GitHub blip is not the Mac's fault: back off, without counting it or auditing it.
            Err(ProviderError::Other(e)) => {
                eprintln!("runner {}: cannot register a runner: {e}", record.config.id);
                self.runners[ri].mint_after = Some(now + QUEUE_POLL.as_secs_f64());
                return;
            }
        };
        let mut restored = None;
        if guest == Guest::Macos
            && !self.screen_locked()
            && let Some(saved) = vm.save_key().and_then(|key| SavedVms::name(image, cpus, memory_mb, &key))
            && let Some(from) = self.saved.find(&saved)
        {
            match restore_vm(vm, &from, &dir, &minted, (cpus, memory_mb)).await {
                Ok(handle) => restored = Some((handle, saved)),
                // The guest never ran, so the same registration is good for a normal boot.
                Err(e) => {
                    self.saved.failed(&saved, now, &e);
                    let _ = tokio::fs::remove_dir_all(&dir).await;
                }
            }
        }
        let (made, restored) = match restored {
            Some((handle, saved)) => (Ok(handle), Some(saved)),
            None => (boot_vm(vm, image, &dir, &minted, (cpus, memory_mb)).await, None),
        };
        match made {
            Ok(handle) => {
                self.runners[ri].slots.push(Slot {
                    name,
                    guest,
                    runner_id: minted.runner_id,
                    handle,
                    cpus,
                    memory_mb,
                    state: SlotState::Starting,
                    since: now,
                    started_at: now,
                    polled_at: now,
                    online: false,
                    busy_since: None,
                    idle_since: None,
                    job: None,
                    job_name: None,
                    lookup_error: None,
                    drain_ends_at: None,
                    stop: None,
                    events: vec![SlotEvent { ts: now as u64, state: SlotState::Starting }],
                    boosted,
                    restored,
                });
            }
            Err(e) => {
                if let Err(err) = tokio::fs::remove_dir_all(&dir).await
                    && err.kind() != std::io::ErrorKind::NotFound
                {
                    eprintln!("runner: cannot remove {}: {err}", dir.display());
                }
                self.remove(record, minted.runner_id, name, now).await;
                self.start_failed(ri, e, now, None);
            }
        }
    }

    /// Boots a VM that will be saved once it is warm. A failure is the saved VM's, never the
    /// runner's: jobs go on booting the normal way.
    async fn start_making(&mut self, ri: usize, image: &Path, (cpus, memory_mb): (u8, u32), name: String, now: f64) {
        let Ok(vm) = &self.vm else { return };
        self.serial += 1;
        let folder = format!("{}{}-{}", self.prefix(), now as u64, self.serial);
        let dir = self.vms_dir().join(&folder);
        let made = async {
            let spec = vm_files(&dir, "seed.img", (cpus, memory_mb))?;
            write_wait_disk(&spec.seed)?;
            vm.clone_bundle(image, &spec.bundle).await?;
            vm.prepare_to_save(&spec.bundle).await?;
            vm.start(RunSpec { memory: Memory::SaveTo(dir.join(saved::MEMORY)), ..spec }).await
        }
        .await;
        match made {
            Ok(handle) => {
                let making = Making {
                    vm: folder,
                    name,
                    handle,
                    memory_mb,
                    since: now,
                    saving: false,
                    killed: false,
                    stopped: None,
                    paused_at: None,
                    paused_secs: 0.0,
                    paused_why: Vec::new(),
                };
                self.runners[ri].making = Some(making);
            }
            Err(e) => {
                self.saved.failed(&name, now, &e);
                let _ = tokio::fs::remove_dir_all(&dir).await;
            }
        }
    }

    /// Whether macOS withholds the key that saves and restores VMs. True until the Mac was read.
    fn screen_locked(&self) -> bool {
        self.mac.as_ref().and_then(|m| m.host).is_none_or(|h| h.screen_locked)
    }

    /// The VM being made into a saved one has ended.
    async fn made(&mut self, m: Making, done: Stopped, now: f64) {
        let dir = self.vms_dir().join(&m.vm);
        match done {
            Stopped::Saved => {
                if let Err(e) = self.saved.keep(&dir, &m.name) {
                    self.saved.failed(&m.name, now, &format!("cannot keep it: {e}"));
                }
            }
            _ if m.stopped.is_some() || self.screen_locked() => {
                self.saved.stopped(&m.name, now, m.stopped.unwrap_or_else(|| vec!["screenLocked".into()]));
            }
            other => {
                let console = std::fs::read(dir.join(CONSOLE_LOG)).unwrap_or_default();
                let last = String::from_utf8_lossy(&console).trim_end().lines().last().unwrap_or_default().to_owned();
                self.saved.failed(&m.name, now, &format!("{other:?}, last console line: {last}"));
            }
        }
        if let Err(e) = tokio::fs::remove_dir_all(&dir).await
            && e.kind() != std::io::ErrorKind::NotFound
        {
            eprintln!("runner: cannot remove {}: {e}", dir.display());
        }
    }

    fn start_failed(&mut self, ri: usize, e: String, now: f64, vm: Option<String>) {
        eprintln!("runner {}: a job VM did not start: {e}", self.runners[ri].record.config.id);
        let r = &mut self.runners[ri];
        r.start_failures += 1;
        if r.start_failures >= MAX_START_FAILURES {
            r.error = Some(format!("The job VM failed to start {MAX_START_FAILURES} times in a row: {e}"));
        }
        let line = AuditLine {
            ts: now as u64,
            runner_id: r.record.config.id.clone(),
            repo: None,
            workflow: None,
            job: None,
            result: AuditResult::FailedToStart,
            seconds: 0,
            reason: vec![e],
            usage: None,
            job_id: None,
            url: None,
            pr: None,
            events: vec![],
            vm,
        };
        self.audit(&line);
    }

    fn audit(&mut self, line: &AuditLine) {
        if let Err(e) = audit::append(&self.runners_dir, line) {
            eprintln!("runner: cannot write the audit log: {e}");
        }
        // Opt-in usage reports: how a job ended and how long it took. Never the repo or workflow.
        let result = serde_json::to_value(line.result).unwrap_or_default();
        crate::telemetry::capture("runner_job", &serde_json::json!({ "result": result, "seconds": line.seconds }));
        if let Some(r) = self.runners.iter_mut().find(|r| r.record.config.id == line.runner_id) {
            r.recent.push_front(line.clone());
            r.recent.truncate(RECENT);
            if let Some(u) = line.usage {
                r.usage.push((line.ts, u));
            }
        }
        if line.ts >= self.day_start {
            self.today.entry(line.runner_id.clone()).or_default().add(line);
        }
    }

    /// A VM whose helper is reaped: delete its clone and seed, remove its
    /// registration, audit the job, and queue a re-run if it was cut short.
    async fn finish(&mut self, ri: usize, mut slot: Slot, stopped: Stopped, now: f64) {
        let record = self.runners[ri].record.clone();
        // An online VM we stopped may have taken a job since its last status poll, and a guest
        // that powered off by itself may have run one no poll saw (or whose lookup failed).
        if slot.job.is_none() && (slot.stop.is_some() || stopped == Stopped::Guest) {
            match call(self.provider.job(&record, slot.runner_id, &slot.name)).await {
                Ok(Some(job)) => {
                    slot.job = Some(job);
                    slot.busy_since.get_or_insert(slot.polled_at);
                }
                Ok(None) => {}
                Err(e) => self.runners[ri].note(e),
            }
        }
        // A guest that shut down on its own ran its one job, even if no poll saw it busy, unless its
        // runner never connected: the provider forgets a spent JIT runner but lists an unused one offline.
        let own_stop = stopped == Stopped::Guest && slot.stop.is_none();
        let never_connected = own_stop
            && !slot.online
            && slot.busy_since.is_none()
            && matches!(call(self.provider.status(&record, slot.runner_id)).await, Ok(RunnerStatus::Offline));
        let dir = self.vms_dir().join(&slot.name);
        // Read as plain bytes, never mounted: the guest wrote it. Samples before the job are a ready VM waiting.
        let usage = slot.busy_since.and_then(|from| {
            let bytes = std::fs::read(dir.join("stats.img")).ok()?;
            parse_stats(&bytes, slot.cpus, slot.memory_mb, from as u64)
        });
        // Only a VM that gets an audit line keeps its console log.
        let audited = never_connected || own_stop || slot.busy_since.is_some();
        let vm = match audited.then(|| audit::keep_vm_log(&self.runners_dir, &dir.join(CONSOLE_LOG), &slot.name)) {
            Some(Ok(true)) => Some(slot.name.clone()),
            Some(Err(e)) => {
                eprintln!("runner: cannot keep the console log of {}: {e}", slot.name);
                None
            }
            _ => None,
        };
        if let Err(e) = tokio::fs::remove_dir_all(&dir).await
            && e.kind() != std::io::ErrorKind::NotFound
        {
            eprintln!("runner: cannot remove {}: {e}", dir.display());
        }
        self.remove(record.clone(), slot.runner_id, slot.name.clone(), now).await;
        let timed_out = slot.stop.as_ref().is_some_and(|s| s.reasons == ["bootTimeout"]);
        let crashed = slot.stop.is_none() && slot.busy_since.is_none() && !own_stop;
        if let Some(saved) = &slot.restored
            && (never_connected || timed_out || (crashed && !slot.online))
        {
            self.saved.failed(saved, now, "a VM started from it never connected its runner");
        }
        if never_connected {
            self.start_failed(ri, "it powered off before its runner connected".into(), now, vm);
            return;
        }
        if slot.busy_since.is_none() && !own_stop {
            return;
        }
        let (result, reason, rerun) = match (&slot.stop, &stopped) {
            (Some(s), _) if s.lost => (AuditResult::Lost, s.reasons.clone(), s.rerun),
            (Some(s), _) => (AuditResult::Stopped, s.reasons.clone(), s.rerun),
            (None, Stopped::Guest) => (AuditResult::Finished, vec![], false),
            // `Saved` is only ever a VM being made, which has no slot.
            (None, Stopped::Signal | Stopped::Saved) => (AuditResult::Lost, vec!["signal".into()], true),
            (None, Stopped::Error(e)) => (AuditResult::Lost, vec![e.clone()], true),
        };
        let job = slot.job.as_ref();
        let line = AuditLine {
            ts: now as u64,
            runner_id: record.config.id.clone(),
            repo: job.map(|j| j.repo.clone()),
            workflow: job.map(|j| j.workflow.clone()),
            job: job.map(|j| j.job.clone()),
            result,
            seconds: (now - slot.busy_since.unwrap_or(slot.started_at)).max(0.0) as u64,
            reason,
            usage: if result == AuditResult::Finished { usage } else { None },
            job_id: job.map(|j| j.job_id),
            url: job.map(|j| j.url.clone()).filter(|u| !u.is_empty()),
            pr: job.and_then(|j| j.pr.clone()),
            events: std::mem::take(&mut slot.events),
            vm,
        };
        self.audit(&line);
        if let Some(job) = slot.job
            && rerun
            && record.config.settings.rerun_lost_jobs
            && self.rerun_seen.insert((job.repo.clone(), job.job_id))
        {
            let next_at = now + RERUN_EVERY.as_secs_f64();
            self.reruns.push(Rerun { record, job, first_at: now, next_at });
        }
    }

    /// Applies what the owner asked of runner `id`'s jobs; an unknown runner is ignored.
    pub fn ask(&mut self, id: &str, ask: Ask) {
        let now = self.wall_now();
        let Some(r) = self.runners.iter_mut().find(|r| r.record.config.id == id && !r.dropped) else { return };
        match ask {
            Ask::Decline(repo, job) => {
                r.accepted.remove(&(repo.clone(), job));
                r.declined.insert((repo, job));
            }
            Ask::Accept(repo, job) => {
                r.declined.remove(&(repo.clone(), job));
                r.accepted.insert((repo, job));
            }
            Ask::Undo(repo, job) => {
                r.declined.remove(&(repo.clone(), job));
                r.accepted.remove(&(repo, job));
            }
            // The owner's own re-run: not limited to once per job like a lost job's.
            Ask::Rerun(job) => self.reruns.push(Rerun { record: r.record.clone(), job, first_at: now, next_at: 0.0 }),
        }
    }

    /// GitHub accepts a re-run only once the run has finished, so each queued
    /// job is tried every `RERUN_EVERY` until it works or `RERUN_FOR` passes.
    async fn retry_reruns(&mut self, now: f64) {
        let mut keep = Vec::new();
        for mut q in std::mem::take(&mut self.reruns) {
            if now < q.next_at {
                keep.push(q);
                continue;
            }
            match call(self.provider.rerun(&q.record, &q.job)).await {
                Ok(()) => continue,
                Err(e) => {
                    eprintln!("runner {}: cannot re-run {} job {}: {e}", q.record.config.id, q.job.repo, q.job.job_id)
                }
            }
            q.next_at = now + RERUN_EVERY.as_secs_f64();
            if q.next_at - q.first_at <= RERUN_FOR.as_secs_f64() {
                keep.push(q);
            }
        }
        self.reruns = keep;
    }
}

#[cfg(test)]
#[path = "supervisor_tests.rs"]
mod tests;
