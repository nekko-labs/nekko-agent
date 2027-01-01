use super::*;
use crate::runner::egress::Egress;
use crate::runner::provider::{JobSteps, Minted, PrRef};
use crate::runner::signals::HostState;
use crate::runner::store::{GithubLink, GitlabLink, Link};
use crate::runner::vm::GITHUB_SEED;
use crate::runner::vm::Halt;
use crate::runner::vm::READY_TO_SAVE;
use nekko_cloud::vault::Vault;
use nekko_machine::activity::Power;
use nekko_runner::{KeepAwake, Pressure, Scope, Thermal};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use tokio::sync::{mpsc, oneshot};

type Log = Arc<Mutex<Vec<String>>>;

fn quiet() -> MacState {
    MacState {
        wall_secs: 1_700_000_000.0,
        idle_seconds: Some(600.0),
        user_cpu_pct: 5.0,
        power: Some(Power { on_battery: false, percent: Some(100.0), low: false }),
        host: Some(HostState {
            thermal: Thermal::Nominal,
            low_power_mode: false,
            memory: Pressure::Normal,
            screen_locked: false,
        }),
        egress: Some(Egress {
            physical: Some(("en0".into(), 4)),
            vpn_carries_default: false,
            expensive: false,
            constrained: false,
        }),
        host_nets_ok: true,
        network_id: Some("gw:1".into()),
        free_disk_gb: 200.0,
        available_memory_mb: 60_000.0,
        ram_mb: 65_536,
        cores: 12,
        user_memory_mb: Some(8000),
        security_update_overdue_days: None,
        paused_all: false,
        updates_read: true,
    }
}

fn record(id: &str, priority: Priority, slots: u8) -> RunnerRecord {
    RunnerRecord {
        config: RunnerConfig {
            id: id.into(),
            scope: Scope::Org { org: "acme".into() },
            label: "nekko-cloud-mac".into(),
            settings: RunnerSettings {
                enabled: true,
                priority,
                macos_slots: slots,
                trusted_networks: vec!["gw:1".into()],
                ..Default::default()
            },
        },
        link: Link::Github(GithubLink {
            app_id: 1,
            installation_id: 2,
            group_id: None,
            repos: vec![],
            allow_public: false,
            slug: None,
            fork_approval_open: false,
        }),
        image: None,
    }
}

/// The Mac as scripted, minus the memory of every VM still running: macOS
/// counts our own guests as used memory.
#[derive(Clone)]
struct FakeSense(Arc<Mutex<MacState>>, Arc<Mutex<VmState>>);

impl Sense for FakeSense {
    async fn sample(&self) -> MacState {
        let mut m = self.0.lock().unwrap().clone();
        let vms = self.1.lock().unwrap();
        let used: u32 = vms.done.iter().zip(&vms.mems).filter(|(d, _)| d.is_some()).map(|(_, mb)| *mb).sum();
        m.available_memory_mb -= f64::from(used);
        m
    }
}

#[derive(Default)]
struct VmState {
    root: PathBuf,
    other: u8,
    count_err: bool,
    start_fails: u32,
    /// Halts are logged but `done` waits for `finish`.
    hold_done: bool,
    done: Vec<Option<oneshot::Sender<Stopped>>>,
    /// The next `start` takes this many seconds, of paused time and of the fake wall clock.
    slow_start: Option<(u64, Arc<Mutex<MacState>>)>,
    /// Each run's memory, beside `done`.
    mems: Vec<u32>,
    /// Clones of the Linux image, and whether each run boots one (beside `done`).
    linux_bundles: HashSet<PathBuf>,
    linux: Vec<bool>,
    /// This driver can save VMs, under this key.
    save_key: Option<String>,
    restore_fails: bool,
}

#[derive(Clone)]
struct FakeVm(Arc<Mutex<VmState>>, Log);

impl FakeVm {
    fn finish(&self, run: usize, why: Stopped) {
        if let Some(tx) = self.0.lock().unwrap().done[run].take() {
            let _ = tx.send(why);
        }
    }

    fn live(&self) -> usize {
        self.0.lock().unwrap().done.iter().flatten().count()
    }

    fn rel(&self, p: &Path) -> String {
        p.strip_prefix(&self.0.lock().unwrap().root).unwrap_or(p).display().to_string()
    }
}

impl Vm for FakeVm {
    fn save_key(&self) -> Option<String> {
        self.0.lock().unwrap().save_key.clone()
    }

    async fn prepare_to_save(&self, bundle: &Path) -> Result<(), String> {
        self.1.lock().unwrap().push(format!("prepare_to_save {}", self.rel(bundle)));
        Ok(())
    }

    async fn copy_saved(&self, from: &Path, to: &Path) -> Result<(), String> {
        self.1.lock().unwrap().push("copy_saved".into());
        assert!(from.is_dir(), "{from:?}");
        std::fs::create_dir(to).map_err(|e| e.to_string())
    }

    async fn clone_bundle(&self, from: &Path, to: &Path) -> Result<(), String> {
        self.1.lock().unwrap().push(format!("clone_bundle {} {}", self.rel(from), self.rel(to)));
        if from.ends_with(LINUX_IMAGE) {
            self.0.lock().unwrap().linux_bundles.insert(to.to_path_buf());
        }
        std::fs::create_dir(to).map_err(|e| e.to_string())?;
        std::fs::write(to.join("disk.img"), b"clone").map_err(|e| e.to_string())
    }

    async fn write_seed(&self, path: &Path, file: &str, jit: &str) -> Result<(), String> {
        self.1.lock().unwrap().push(format!("write_seed {} {file}", self.rel(path)));
        std::fs::write(path, jit).map_err(|e| e.to_string())
    }

    async fn start(&self, spec: RunSpec) -> Result<RunHandle, String> {
        let how = match &spec.memory {
            Memory::Boot => "start",
            Memory::SaveTo(_) => "make",
            Memory::Restore(_) => "restore",
        };
        self.1.lock().unwrap().push(format!("{how} {} {}", spec.cpus, spec.memory_mb));
        if let Memory::Restore(from) = &spec.memory {
            assert!(from.is_file(), "{from:?}");
            let seed = std::fs::read(&spec.seed).unwrap();
            assert!(seed.starts_with(b"NEKKOSEED1 jit-config 3 "), "the job's seed is in place");
            if self.0.lock().unwrap().restore_fails {
                return Err("cannot restore the saved VM".into());
            }
        }
        let slow = self.0.lock().unwrap().slow_start.take();
        if let Some((secs, mac)) = slow {
            tokio::time::sleep(Duration::from_secs(secs)).await;
            mac.lock().unwrap().wall_secs += secs as f64;
        }
        let run = {
            let mut st = self.0.lock().unwrap();
            if st.start_fails > 0 {
                st.start_fails -= 1;
                return Err("boot failed".into());
            }
            st.done.len()
        };
        let (done_tx, done_rx) = oneshot::channel();
        let (stop_tx, mut stop_rx) = mpsc::unbounded_channel();
        {
            let mut st = self.0.lock().unwrap();
            st.done.push(Some(done_tx));
            st.mems.push(spec.memory_mb);
            let linux = st.linux_bundles.contains(&spec.bundle);
            st.linux.push(linux);
        }
        let me = self.clone();
        tokio::spawn(async move {
            while let Some(h) = stop_rx.recv().await {
                let what = match h {
                    Halt::Kill => "kill",
                    Halt::Term => "request_stop",
                    Halt::Save => "save",
                    Halt::Pause => "pause",
                    Halt::Resume => "resume",
                };
                me.1.lock().unwrap().push(format!("{what} {run}"));
                if me.0.lock().unwrap().hold_done {
                    continue;
                }
                if let (Halt::Save, Memory::SaveTo(to)) = (h, &spec.memory) {
                    std::fs::write(to, b"memory").unwrap();
                    me.finish(run, Stopped::Saved);
                }
                if !matches!(h, Halt::Pause | Halt::Resume) {
                    me.finish(run, if h == Halt::Kill { Stopped::Error("killed".into()) } else { Stopped::Signal });
                }
            }
        });
        Ok(RunHandle::new(done_rx, stop_tx))
    }

    /// `other` plus our live macOS runs: Linux guests are not counted, as the real helper does.
    async fn count_macos_vms(&self) -> Result<u8, String> {
        let st = self.0.lock().unwrap();
        let ours = st.done.iter().zip(&st.linux).filter(|(d, linux)| d.is_some() && !**linux).count() as u8;
        if st.count_err { Err("helper gone".into()) } else { Ok(st.other + ours) }
    }
}

struct ProvState {
    status: RunnerStatus,
    queued: u32,
    linux_queued: u32,
    mint: VecDeque<Result<Minted, ProviderError>>,
    rerun: VecDeque<Result<(), ProviderError>>,
    /// Scripted answers per runner id; any other remove works.
    remove: std::collections::HashMap<u64, VecDeque<Result<(), ProviderError>>>,
    /// `None`: the runner's job while `status` is `Busy`, else none (as GitHub answers).
    job: Option<Result<Option<JobRef>, ProviderError>>,
    next_id: u64,
}

#[derive(Clone)]
struct FakeProvider(Arc<Mutex<ProvState>>, Log);

fn job_ref() -> JobRef {
    JobRef {
        repo: "acme/app".into(),
        run_id: 7,
        job_id: 70,
        workflow: "ci".into(),
        job: "build".into(),
        ..Default::default()
    }
}

impl Provider for FakeProvider {
    async fn mint(&self, _: &RunnerRecord, name: &str, guest: Guest) -> Result<Minted, ProviderError> {
        let what = if guest == Guest::Linux { "mint-linux" } else { "mint" };
        self.1.lock().unwrap().push(format!("{what} {name}"));
        let mut st = self.0.lock().unwrap();
        st.next_id += 1;
        let id = st.next_id;
        st.mint.pop_front().unwrap_or(Ok(Minted { runner_id: id, seed_file: GITHUB_SEED, jit_config: "jit".into() }))
    }

    async fn status(&self, _: &RunnerRecord, _: u64) -> Result<RunnerStatus, ProviderError> {
        Ok(self.0.lock().unwrap().status)
    }

    async fn job(&self, _: &RunnerRecord, _: u64, _: &str) -> Result<Option<JobRef>, ProviderError> {
        self.1.lock().unwrap().push("job".into());
        let st = self.0.lock().unwrap();
        st.job.clone().unwrap_or(Ok((st.status == RunnerStatus::Busy).then(job_ref)))
    }

    /// `queued` jobs of acme/app (macOS) or acme/linux, ids 1 to n.
    async fn queued(&self, _: &RunnerRecord, guest: Guest) -> Result<Vec<QueuedJob>, ProviderError> {
        let st = self.0.lock().unwrap();
        let (repo, n) = if guest == Guest::Linux { ("acme/linux", st.linux_queued) } else { ("acme/app", st.queued) };
        Ok((1..=u64::from(n))
            .map(|job_id| QueuedJob {
                job: JobRef { repo: repo.into(), job_id, ..Default::default() },
                ..Default::default()
            })
            .collect())
    }

    async fn remove(&self, _: &RunnerRecord, runner_id: u64) -> Result<(), ProviderError> {
        self.1.lock().unwrap().push(format!("remove {runner_id}"));
        self.0.lock().unwrap().remove.get_mut(&runner_id).and_then(|q| q.pop_front()).unwrap_or(Ok(()))
    }

    async fn remove_stale(&self, _: &RunnerRecord, prefix: &str) -> Result<u32, ProviderError> {
        self.1.lock().unwrap().push(format!("remove_stale {prefix}"));
        Ok(0)
    }

    async fn rerun(&self, _: &RunnerRecord, _: &JobRef) -> Result<(), ProviderError> {
        self.1.lock().unwrap().push("rerun".into());
        self.0.lock().unwrap().rerun.pop_front().unwrap_or(Ok(()))
    }

    async fn cancel(&self, _: &RunnerRecord, _: &JobRef) -> Result<(), ProviderError> {
        self.1.lock().unwrap().push("cancel".into());
        Ok(())
    }
}

struct FakeAwake(Arc<Mutex<Vec<bool>>>);

impl Awake for FakeAwake {
    fn set(&self, hold: bool) {
        self.0.lock().unwrap().push(hold);
    }
}

struct H {
    dir: tempfile::TempDir,
    sense: FakeSense,
    vm: FakeVm,
    prov: FakeProvider,
    log: Log,
    awake: Arc<Mutex<Vec<bool>>>,
    sup: Supervisor<FakeSense, FakeVm, FakeProvider>,
}

fn harness_with(records: Vec<RunnerRecord>, no_vm: Option<&str>) -> H {
    let dir = tempfile::tempdir().unwrap();
    let image = dir.path().join("images").join("default");
    std::fs::create_dir_all(&image).unwrap();
    std::fs::write(image.join("disk.img"), b"golden").unwrap();
    let log: Log = Arc::default();
    let vm = FakeVm(Arc::new(Mutex::new(VmState { root: dir.path().into(), ..Default::default() })), log.clone());
    let sense = FakeSense(Arc::new(Mutex::new(quiet())), vm.0.clone());
    let prov = FakeProvider(
        Arc::new(Mutex::new(ProvState {
            status: RunnerStatus::Idle,
            queued: 0,
            linux_queued: 0,
            mint: VecDeque::new(),
            rerun: VecDeque::new(),
            remove: Default::default(),
            job: None,
            next_id: 99,
        })),
        log.clone(),
    );
    let awake = Arc::new(Mutex::new(Vec::new()));
    let backend = match no_vm {
        Some(why) => Err(why.to_owned()),
        None => Ok(vm.clone()),
    };
    let mut sup = Supervisor::new(
        dir.path().into(),
        sense.clone(),
        backend,
        prov.clone(),
        Box::new(FakeAwake(awake.clone())),
        "Mac1".into(),
    );
    sup.set_records(records);
    H { dir, sense, vm, prov, log, awake, sup }
}

fn harness(records: Vec<RunnerRecord>) -> H {
    harness_with(records, None)
}

impl H {
    /// One tick per 5 s, with the fake wall clock moving along.
    async fn tick_for(&mut self, secs: u64) {
        for _ in 0..secs / 5 {
            self.sense.0.lock().unwrap().wall_secs += 5.0;
            tokio::time::advance(TICK).await;
            self.sup.tick().await;
            // Let the fake VMs see their halts.
            for _ in 0..3 {
                tokio::task::yield_now().await;
            }
        }
    }

    fn mac(&self, f: impl FnOnce(&mut MacState)) {
        f(&mut self.sense.0.lock().unwrap());
    }

    fn status(&self, s: RunnerStatus) {
        self.prov.0.lock().unwrap().status = s;
    }

    fn queued(&self, q: u32) {
        self.prov.0.lock().unwrap().queued = q;
    }

    fn count(&self, prefix: &str) -> usize {
        self.log.lock().unwrap().iter().filter(|l| l.starts_with(prefix)).count()
    }

    fn vms(&self) -> Vec<String> {
        std::fs::read_dir(self.dir.path().join("vms"))
            .map(|d| d.map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect())
            .unwrap_or_default()
    }

    fn audit(&self) -> Vec<AuditLine> {
        std::fs::read_to_string(self.dir.path().join("audit.jsonl"))
            .unwrap_or_default()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect()
    }

    fn view(&self) -> RunnerView {
        self.sup.views().remove(0)
    }

    /// Ticks until every runner has a running job, then stops handing out more.
    async fn running(&mut self) {
        self.status(RunnerStatus::Busy);
        self.queued(1);
        for _ in 0..40 {
            self.tick_for(5).await;
            let views = self.sup.views();
            if views.iter().all(|v| v.slots.iter().any(|s| s.state == SlotState::Running)) {
                self.status(RunnerStatus::Idle);
                self.queued(0);
                return;
            }
        }
        panic!("no job started: {:?}", self.log.lock().unwrap());
    }
}

#[tokio::test(start_paused = true)]
async fn takes_a_job_when_gates_pass_and_deletes_vm_after() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.sup.start().await;
    h.tick_for(5).await;
    let log = h.log.lock().unwrap().clone();
    let name = log[1].strip_prefix("mint ").unwrap().to_owned();
    let id = std::fs::read_to_string(h.dir.path().join("install-id")).unwrap();
    assert!(name.starts_with(&format!("nekko-mac1-{id}-1700000005-")), "{name}");
    assert_eq!(
        log[1..],
        [
            format!("mint {name}"),
            format!("write_seed vms/{name}/seed.iso jit-config"),
            format!("clone_bundle images/default vms/{name}/bundle"),
            "start 10 8192".into(),
        ]
    );
    h.status(RunnerStatus::Busy);
    h.tick_for(15).await;
    assert_eq!(h.view().state, RunnerState::Running);
    assert_eq!(h.view().slots[0].job, Some(job_ref()));
    h.status(RunnerStatus::Idle);
    h.vm.finish(0, Stopped::Guest);
    h.tick_for(5).await;
    assert!(!h.vms().contains(&name));
    assert_eq!(h.count("remove 100"), 1);
    let audit = h.audit();
    assert_eq!(audit.len(), 1);
    assert_eq!((audit[0].result, audit[0].repo.as_deref()), (AuditResult::Finished, Some("acme/app")));
    assert_eq!(h.view().today.jobs, 1);
}

fn linux_record(macos: u8, linux: u8) -> RunnerRecord {
    let mut r = record("r1", Priority::RunnerFirst, macos);
    r.config.settings.linux_slots = linux;
    r.config.settings.ready_vms = Some(0);
    r
}

fn linux_image(h: &H) {
    let image = h.dir.path().join("images").join(LINUX_IMAGE);
    std::fs::create_dir_all(&image).unwrap();
    std::fs::write(image.join("disk.img"), b"linux").unwrap();
}

#[tokio::test(start_paused = true)]
async fn a_queued_linux_job_boots_a_linux_vm_outside_apples_cap() {
    let mut h = harness(vec![linux_record(2, 1)]);
    linux_image(&h);
    // Other apps hold both of Apple's macOS places.
    h.vm.0.lock().unwrap().other = 2;
    h.sup.start().await;
    h.tick_for(30).await;
    assert_eq!(h.count("mint"), 0, "nothing queued, no warm Linux VM: {:?}", h.log.lock().unwrap());
    assert_eq!((h.view().available, h.view().linux_available), (0, 1));
    h.prov.0.lock().unwrap().linux_queued = 1;
    h.tick_for(35).await;
    let log = h.log.lock().unwrap().clone();
    let name = log.iter().find_map(|l| l.strip_prefix("mint-linux ")).expect("a Linux registration").to_owned();
    assert!(log.contains(&format!("clone_bundle images/{LINUX_IMAGE} vms/{name}/bundle")), "{log:?}");
    assert_eq!(h.count("mint "), 0, "no macOS VM: {log:?}");
    assert_eq!(h.view().slots[0].guest, Guest::Linux);
    // The job takes it; a second Linux job finds the one slot full.
    h.status(RunnerStatus::Busy);
    h.tick_for(15).await;
    h.prov.0.lock().unwrap().linux_queued = 2;
    h.tick_for(60).await;
    assert_eq!(h.count("mint-linux"), 1);
}

#[tokio::test(start_paused = true)]
async fn macos_slots_come_first_and_linux_takes_what_memory_is_left() {
    // quiet(): 64 GB with 8 GB in use, a budget of six 8 GB VMs; RunnerFirst keeps both macOS slots warm.
    let mut h = harness(vec![{
        let mut r = linux_record(2, 4);
        r.config.settings.ready_vms = None;
        r
    }]);
    linux_image(&h);
    h.prov.0.lock().unwrap().linux_queued = 5;
    h.sup.start().await;
    h.tick_for(120).await;
    let v = h.view();
    let kinds: Vec<Guest> = v.slots.iter().map(|s| s.guest).collect();
    assert_eq!(kinds.iter().filter(|g| **g == Guest::Macos).count(), usize::from(v.available), "{kinds:?}");
    assert_eq!(kinds.iter().filter(|g| **g == Guest::Linux).count(), usize::from(v.linux_available), "{kinds:?}");
    assert_eq!((v.available, v.linux_available), (2, 4));
    assert_eq!(kinds[..2], [Guest::Macos, Guest::Macos], "macOS starts first");
}

#[tokio::test(start_paused = true)]
async fn linux_slots_without_a_linux_image_say_so_and_leave_macos_alone() {
    let mut h = harness(vec![linux_record(1, 2)]);
    h.prov.0.lock().unwrap().linux_queued = 1;
    h.queued(1);
    h.sup.start().await;
    h.tick_for(30).await;
    let v = h.view();
    assert_eq!(v.linux_error.as_deref(), Some("No Linux image yet."));
    assert_eq!((v.linux_available, v.error.as_deref()), (0, None));
    assert_eq!((h.count("mint "), h.count("mint-linux")), (1, 0));
}

#[tokio::test(start_paused = true)]
async fn a_linux_only_runner_needs_no_macos_image() {
    let mut h = harness(vec![linux_record(0, 1)]);
    std::fs::remove_dir_all(h.dir.path().join("images").join("default")).unwrap();
    linux_image(&h);
    h.prov.0.lock().unwrap().linux_queued = 1;
    h.sup.start().await;
    h.tick_for(30).await;
    assert_eq!(h.view().error, None);
    assert_eq!(h.count("mint-linux"), 1);
}

#[tokio::test(start_paused = true)]
async fn an_idle_linux_vm_stops_once_its_job_is_gone() {
    let mut h = harness(vec![linux_record(0, 1)]);
    linux_image(&h);
    h.prov.0.lock().unwrap().linux_queued = 1;
    h.sup.start().await;
    h.tick_for(30).await;
    assert_eq!(h.count("mint-linux"), 1);
    // Another runner took the job: this VM is online and idle, and nothing is queued.
    h.prov.0.lock().unwrap().linux_queued = 0;
    h.tick_for(60 + IDLE_READY_SECS).await;
    assert_eq!(h.count("kill"), 1, "{:?}", h.log.lock().unwrap());
}

#[tokio::test(start_paused = true)]
async fn a_finished_job_keeps_what_its_guest_used() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.sup.start().await;
    h.running().await;
    let name = h.vms().remove(0);
    let stats = h.dir.path().join("vms").join(&name).join("stats.img");
    let mut disk = std::fs::read(&stats).expect("the supervisor makes a stats disk per VM");
    assert!(disk.starts_with(nekko_runner::usage::STATS_HEADER));
    // Samples after the job started; the guest's clock is the Mac's.
    let samples = b"1800000000 50 4000 0 0\n1800000005 0 6000 0 0\n";
    disk[512..512 + samples.len()].copy_from_slice(samples);
    std::fs::write(&stats, disk).unwrap();
    h.vm.finish(0, Stopped::Guest);
    h.tick_for(5).await;
    let usage = h.audit()[0].usage.expect("a finished job carries its usage");
    assert_eq!((usage.cpus, usage.memory_mb, usage.mem_peak_mb), (10, 8192, 6000));
    let size = h.view().suggested_size.expect("the Mac has been read");
    assert_eq!((size.jobs, size.cpus, size.memory_mb), (1, 10, 8192));
}

#[tokio::test(start_paused = true)]
async fn holds_without_a_vm_when_gates_fail() {
    let mut h = harness(vec![record("r1", Priority::DoNotDisturb, 1)]);
    h.mac(|m| m.idle_seconds = Some(30.0));
    h.queued(1);
    h.tick_for(60).await;
    assert_eq!(h.count("mint"), 0);
    let v = h.view();
    assert_eq!((v.state, v.reasons), (RunnerState::Waiting, vec![Reason::UserActive]));
}

#[tokio::test(start_paused = true)]
async fn dnd_starts_on_demand_only() {
    let mut h = harness(vec![record("r1", Priority::DoNotDisturb, 1)]);
    h.tick_for(60).await;
    assert_eq!(h.count("mint"), 0);
    h.queued(1);
    h.tick_for(120).await;
    assert_eq!(h.count("mint"), 1);
}

#[tokio::test(start_paused = true)]
async fn balanced_keeps_no_vm_running() {
    let mut h = harness(vec![record("r1", Priority::Balanced, 2)]);
    h.tick_for(120).await;
    assert_eq!(h.count("start"), 0);
}

/// A runner on a driver that can save VMs.
fn saving(priority: Priority) -> H {
    let h = harness(vec![record("r1", priority, 1)]);
    h.vm.0.lock().unwrap().save_key = Some("27C1".into());
    h
}

impl H {
    fn saved(&self) -> Vec<String> {
        std::fs::read_dir(self.dir.path().join("saved"))
            .map(|d| d.map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect())
            .unwrap_or_default()
    }

    /// The guest being saved says it is warm.
    fn warm(&self) {
        let vm = self.view().slots.iter().find(|s| s.state == SlotState::Saving).unwrap().vm.clone();
        let console = self.dir.path().join("vms").join(vm).join(CONSOLE_LOG);
        std::fs::write(console, format!("2026-12-24T11:57:42Z{READY_TO_SAVE}")).unwrap();
    }

    /// Ticks until there is a saved VM.
    async fn make_saved(&mut self) {
        self.tick_for(5).await;
        self.warm();
        self.tick_for(10).await;
        assert_eq!(self.saved().len(), 1);
    }
}

#[tokio::test(start_paused = true)]
async fn an_idle_runner_saves_a_warm_vm_then_runs_nothing() {
    let mut h = saving(Priority::Balanced);
    h.tick_for(60).await;
    let slot = h.view().slots[0].clone();
    assert_eq!((slot.state, slot.guest), (SlotState::Saving, Guest::Macos));
    assert_eq!((h.count("make 6 8192"), h.count("save 0"), h.count("prepare_to_save")), (1, 0, 1));
    assert_eq!(h.sup.running_vm_mb(), 8192);
    h.warm();
    h.tick_for(600).await;
    assert_eq!((h.count("save 0"), h.count("make"), h.vm.live()), (1, 1, 0));
    assert_eq!((h.saved().len(), h.vms().len(), h.view().slots.len()), (1, 0, 0));
    assert_eq!(h.count("mint"), 0, "a saved VM is never registered");
    assert!(h.audit().is_empty());
}

#[tokio::test(start_paused = true)]
async fn each_job_starts_from_a_copy_of_the_saved_vm() {
    let mut h = saving(Priority::Balanced);
    h.make_saved().await;
    for run in 1..=2 {
        h.running().await;
        assert_eq!((h.count("restore 6 8192"), h.count("copy_saved"), h.count("start")), (run, run, 0));
        h.vm.finish(run, Stopped::Guest);
        h.tick_for(10).await;
        assert_eq!(h.saved().len(), 1, "a job never uses the saved VM up");
    }
    assert!(h.audit().iter().all(|l| l.result == AuditResult::Finished));
}

#[tokio::test(start_paused = true)]
async fn a_failed_restore_boots_the_same_job_the_normal_way() {
    let mut h = saving(Priority::Balanced);
    h.make_saved().await;
    h.vm.0.lock().unwrap().restore_fails = true;
    h.running().await;
    assert_eq!((h.count("mint"), h.count("restore"), h.count("start 6 8192")), (1, 1, 1));
    assert!(h.saved().is_empty(), "not tried again");
    assert_eq!(h.view().error, None);
    h.tick_for(35).await;
    h.vm.finish(1, Stopped::Guest);
    // Made again once, ten minutes on; a second failure ends it.
    h.tick_for(700).await;
    assert_eq!(h.count("make"), 2);
    h.warm();
    h.tick_for(10).await;
    h.running().await;
    assert_eq!((h.count("restore"), h.count("start 6 8192")), (2, 2));
    h.tick_for(35).await;
    h.vm.finish(3, Stopped::Guest);
    h.tick_for(6000).await;
    assert_eq!(h.count("make"), 2);
}

#[tokio::test(start_paused = true)]
async fn a_restored_vm_that_never_connects_is_not_restored_again() {
    let mut h = saving(Priority::Balanced);
    h.make_saved().await;
    h.status(RunnerStatus::Offline);
    h.queued(1);
    h.tick_for(215).await;
    assert_eq!((h.count("restore"), h.count("kill 1")), (1, 1));
    h.tick_for(10).await;
    assert!(h.saved().is_empty());
    assert_eq!(h.count("start"), 1, "the waiting job gets a normal boot");
}

#[tokio::test(start_paused = true)]
async fn a_waiting_job_comes_before_a_saved_vm() {
    let mut h = saving(Priority::Balanced);
    h.tick_for(5).await;
    assert_eq!(h.count("make"), 1);
    h.running().await;
    assert_eq!((h.count("kill 0"), h.count("start")), (1, 1));
    h.vm.finish(1, Stopped::Guest);
    h.tick_for(300).await;
    assert_eq!(h.count("make"), 1, "it waits before trying again");
    h.tick_for(600).await;
    assert_eq!(h.count("make"), 2);
}

#[tokio::test(start_paused = true)]
async fn a_saved_vm_is_not_made_while_the_mac_is_in_use_or_a_build_wants_it() {
    let mut h = saving(Priority::DoNotDisturb);
    h.mac(|m| m.user_cpu_pct = 90.0);
    h.tick_for(60).await;
    assert_eq!(h.count("make"), 0);
    h.mac(|m| m.user_cpu_pct = 5.0);
    h.tick_for(5).await;
    assert_eq!(h.count("make"), 1);
    h.mac(|m| m.idle_seconds = Some(1.0));
    h.tick_for(5).await;
    assert_eq!((h.count("kill 0"), h.view().slots.len()), (1, 1));
    h.tick_for(5).await;
    assert!(h.view().slots.is_empty() && h.vms().is_empty());
    assert_eq!(h.view().saved_vm.unwrap().why, ["userActive"]);

    let mut h = saving(Priority::Balanced);
    let slot = Arc::new(BuildSlot::new(Arc::default()));
    h.sup.set_building(Arc::default(), slot.clone());
    h.tick_for(5).await;
    assert_eq!(slot.runner_vms(), 1, "the build sees it");
    slot.want(true);
    h.tick_for(10).await;
    assert_eq!((h.count("kill 0"), slot.runner_vms()), (1, 0));
    h.tick_for(3600).await;
    assert_eq!(h.count("make"), 1);
}

#[tokio::test(start_paused = true)]
async fn a_vm_being_saved_is_paused_while_the_mac_is_busy() {
    let mut h = saving(Priority::Balanced);
    h.tick_for(60).await;
    h.mac(|m| m.user_cpu_pct = 90.0);
    h.tick_for(6000).await;
    let slot = h.view().slots[0].clone();
    assert_eq!((slot.state, slot.paused_why), (SlotState::Saving, vec![Reason::UserBusy]));
    assert_eq!((h.count("pause 0"), h.count("resume 0"), h.count("kill")), (1, 0, 0), "paused time is not counted");
    h.mac(|m| m.user_cpu_pct = 5.0);
    h.tick_for(60).await;
    assert!(h.view().slots[0].paused_why.is_empty());
    assert_eq!((h.count("pause 0"), h.count("resume 0")), (1, 1));
    h.warm();
    h.tick_for(10).await;
    assert_eq!((h.count("make"), h.saved().len(), h.view().saved_vm), (1, 1, None));

    // One that is warm is saved even then: that ends its work soonest.
    let mut h = saving(Priority::Balanced);
    h.tick_for(5).await;
    h.warm();
    h.mac(|m| m.user_cpu_pct = 90.0);
    h.tick_for(10).await;
    assert_eq!((h.count("pause"), h.saved().len()), (0, 1));

    // One that turns out warm once paused is saved too, and the limit counts while it is.
    let mut h = saving(Priority::Balanced);
    h.vm.0.lock().unwrap().hold_done = true;
    h.tick_for(60).await;
    h.mac(|m| m.user_cpu_pct = 90.0);
    h.tick_for(3000).await;
    h.warm();
    h.tick_for(10).await;
    assert_eq!((h.count("pause 0"), h.count("save 0"), h.count("resume 0")), (1, 1, 0));
    assert!(h.view().slots[0].paused_why.is_empty());
    h.tick_for(2400).await;
    assert_eq!(h.count("kill 0"), 1, "a save that hangs");

    // Its running time still has a limit.
    let mut h = saving(Priority::Balanced);
    h.tick_for(1200).await;
    h.mac(|m| m.user_cpu_pct = 90.0);
    h.tick_for(6000).await;
    h.mac(|m| m.user_cpu_pct = 5.0);
    h.tick_for(1190).await;
    assert_eq!(h.count("kill"), 0);
    h.tick_for(30).await;
    assert_eq!(h.count("kill 0"), 1);
    assert_eq!(h.view().saved_vm.unwrap().why, ["failed"]);
}

#[tokio::test(start_paused = true)]
async fn the_runner_says_why_it_has_no_saved_vm_and_when_it_tries_again() {
    let mut h = saving(Priority::Balanced);
    h.tick_for(5).await;
    assert_eq!(h.view().saved_vm, None, "being made");
    h.mac(|m| m.user_cpu_pct = 90.0);
    h.tick_for(5).await;
    // A paused VM keeps its memory, so tight memory stops it.
    h.mac(|m| m.host.as_mut().unwrap().memory = Pressure::Warning);
    h.tick_for(10).await;
    assert_eq!(h.count("kill 0"), 1);
    let now = h.sense.0.lock().unwrap().wall_secs as u64;
    let wait = h.view().saved_vm.unwrap();
    assert_eq!(wait.why, ["memoryWarning", "userBusy"]);
    assert!((580..=600).contains(&(wait.retry_at.unwrap() - now)), "{wait:?}");
    assert_eq!(serde_json::to_value(h.view()).unwrap()["savedVm"]["why"], json!(["memoryWarning", "userBusy"]));

    let mut h = saving(Priority::Balanced);
    h.tick_for(5).await;
    h.running().await;
    assert_eq!(h.view().saved_vm.unwrap().why, ["job"]);
}

#[tokio::test(start_paused = true)]
async fn a_vm_that_never_gets_warm_is_given_up() {
    let mut h = saving(Priority::Balanced);
    h.tick_for(2400).await;
    assert_eq!(h.count("kill 0"), 0);
    h.tick_for(10).await;
    assert_eq!(h.count("kill 0"), 1);
    h.tick_for(20_000).await;
    assert_eq!(h.count("make"), 2);
    assert!(h.saved().is_empty() && h.vms().is_empty());
    assert_eq!(h.view().saved_vm.unwrap().retry_at, None);
}

#[tokio::test(start_paused = true)]
async fn a_kept_ready_vm_starts_from_the_saved_one() {
    let mut h = saving(Priority::RunnerFirst);
    h.tick_for(60).await;
    assert_eq!((h.count("make"), h.count("mint")), (1, 0));
    h.warm();
    h.tick_for(60).await;
    assert_eq!((h.count("restore"), h.count("start")), (1, 0));
    assert_eq!(h.view().slots[0].state, SlotState::Ready);
}

#[tokio::test(start_paused = true)]
async fn a_saved_vm_goes_when_nothing_would_use_it() {
    let mut h = saving(Priority::Balanced);
    h.make_saved().await;
    let first = h.saved();
    let mut other = record("r1", Priority::Balanced, 1);
    other.config.settings.memory_per_vm_mb = 4096;
    h.sup.set_records(vec![other]);
    h.tick_for(5).await;
    assert!(h.saved().is_empty(), "wrong size now: {first:?}");
    h.warm();
    h.tick_for(10).await;
    assert_eq!(h.saved().len(), 1);
    h.sup.set_records(vec![]);
    h.tick_for(5).await;
    assert!(h.saved().is_empty(), "no runner left");
}

#[tokio::test(start_paused = true)]
async fn a_locked_mac_boots_normally_and_keeps_its_saved_vm() {
    let mut h = saving(Priority::Balanced);
    let lock = |h: &H, on| h.mac(|m| m.host.as_mut().unwrap().screen_locked = on);
    lock(&h, true);
    h.tick_for(60).await;
    assert_eq!(h.count("make"), 0, "none is made while locked");
    lock(&h, false);
    h.make_saved().await;
    lock(&h, true);
    h.running().await;
    assert_eq!((h.count("restore"), h.count("start 6 8192"), h.saved().len()), (0, 1, 1));
    lock(&h, false);
    h.vm.finish(1, Stopped::Guest);
    h.tick_for(10).await;
    h.running().await;
    assert_eq!((h.count("restore"), h.count("start 6 8192")), (1, 1));
}

#[tokio::test(start_paused = true)]
async fn a_save_the_screen_lock_refused_is_tried_again() {
    let mut h = saving(Priority::Balanced);
    for made in 1..=3 {
        h.tick_for(5).await;
        assert_eq!(h.count("make"), made);
        h.mac(|m| m.host.as_mut().unwrap().screen_locked = true);
        h.vm.finish(made - 1, Stopped::Error("cannot save the VM: permission denied".into()));
        h.tick_for(10).await;
        h.mac(|m| m.host.as_mut().unwrap().screen_locked = false);
        h.tick_for(2400).await;
    }
}

#[tokio::test(start_paused = true)]
async fn sleep_ends_a_vm_being_saved() {
    let mut h = saving(Priority::Balanced);
    h.tick_for(5).await;
    h.mac(|m| m.wall_secs += 3600.0);
    h.tick_for(5).await;
    assert!(h.count("kill 0") == 1 && h.vms().is_empty() && h.saved().is_empty());
    assert!(h.audit().is_empty());
    h.tick_for(700).await;
    assert_eq!(h.count("make"), 2);
}

#[tokio::test(start_paused = true)]
async fn drains_then_stops_after_grace() {
    let mut h = harness(vec![record("r1", Priority::DoNotDisturb, 1)]);
    h.running().await;
    h.mac(|m| m.user_cpu_pct = 80.0);
    h.tick_for(115).await;
    assert_eq!(h.count("request_stop"), 0);
    let slot = h.view().slots[0].clone();
    assert_eq!(slot.state, SlotState::Draining);
    let now = h.sense.0.lock().unwrap().wall_secs as u64;
    assert_eq!(slot.drain_ends_at, Some(now + 10));
    assert_eq!(h.view().state, RunnerState::Draining);
    h.tick_for(10).await;
    assert_eq!(h.count("request_stop"), 1);
}

#[tokio::test(start_paused = true)]
async fn drain_is_cancelled_when_gates_pass_again() {
    let mut h = harness(vec![record("r1", Priority::DoNotDisturb, 1)]);
    h.running().await;
    h.mac(|m| m.user_cpu_pct = 80.0);
    h.tick_for(60).await;
    h.mac(|m| m.user_cpu_pct = 5.0);
    h.tick_for(65).await;
    assert_eq!(h.count("request_stop"), 0);
    let slot = h.view().slots[0].clone();
    assert_eq!((slot.state, slot.drain_ends_at), (SlotState::Running, None));
}

#[tokio::test(start_paused = true)]
async fn runner_first_grace_is_capped_by_max_job_time() {
    let mut r = record("r1", Priority::RunnerFirst, 1);
    r.config.settings.max_job_minutes = 10;
    let mut h = harness(vec![r]);
    h.running().await;
    let busy_start = h.sense.0.lock().unwrap().wall_secs as u64;
    h.tick_for(540).await;
    assert_eq!(h.count("request_stop"), 0);
    h.mac(|m| m.power = Some(Power { on_battery: true, percent: Some(40.0), low: false }));
    h.tick_for(55).await;
    assert_eq!(h.count("request_stop"), 0);
    // Runner first's own grace is the whole max job time (600 s); only the cap ends it here.
    assert_eq!(h.view().slots[0].drain_ends_at, Some(busy_start + 600));
    h.tick_for(5).await;
    assert_eq!(h.count("request_stop"), 1);
}

#[tokio::test(start_paused = true)]
async fn max_job_time_stops_the_vm() {
    let mut r = record("r1", Priority::RunnerFirst, 1);
    r.config.settings.max_job_minutes = 10;
    let mut h = harness(vec![r]);
    h.running().await;
    h.tick_for(595).await;
    assert_eq!(h.count("request_stop"), 0);
    h.tick_for(10).await;
    assert_eq!(h.count("request_stop"), 1);
    h.tick_for(300).await;
    let audit = h.audit();
    assert_eq!(audit.len(), 1);
    assert_eq!((audit[0].result, audit[0].reason.clone()), (AuditResult::Stopped, vec!["maxJobTime".to_owned()]));
    assert!((600..610).contains(&audit[0].seconds), "{}", audit[0].seconds);
    assert_eq!(h.count("rerun"), 0);
}

#[tokio::test(start_paused = true)]
async fn hard_limit_stops_immediately() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.running().await;
    h.mac(|m| m.host.as_mut().unwrap().thermal = Thermal::Critical);
    h.tick_for(5).await;
    assert_eq!(h.count("kill"), 1);
    h.tick_for(5).await;
    let audit = h.audit();
    assert_eq!((audit[0].result, audit[0].reason.clone()), (AuditResult::Stopped, vec!["thermalCritical".to_owned()]));
}

#[tokio::test(start_paused = true)]
async fn disk_floor_stops_and_reaps() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.running().await;
    assert_eq!(h.vms().len(), 1);
    h.mac(|m| m.free_disk_gb = 24.0);
    h.tick_for(10).await;
    assert_eq!(h.count("kill"), 1);
    assert!(h.vms().is_empty());
    let golden = h.dir.path().join("images/default");
    assert_eq!(std::fs::read(golden.join("disk.img")).unwrap(), b"golden");
    assert_eq!(std::fs::read_dir(golden).unwrap().count(), 1);
}

#[tokio::test(start_paused = true)]
async fn pause_all_stops_every_runner() {
    let mut h = harness(vec![record("a", Priority::RunnerFirst, 1), record("b", Priority::RunnerFirst, 1)]);
    h.running().await;
    h.mac(|m| m.paused_all = true);
    h.tick_for(5).await;
    assert_eq!(h.count("kill"), 2);
}

#[tokio::test(start_paused = true)]
async fn off_stops_and_deletes_vms() {
    let mut r = record("r1", Priority::RunnerFirst, 1);
    let mut h = harness(vec![r.clone()]);
    h.running().await;
    r.config.settings.enabled = false;
    h.sup.set_records(vec![r]);
    h.tick_for(10).await;
    assert_eq!(h.count("kill"), 1);
    assert!(h.vms().is_empty());
    assert_eq!(h.view().state, RunnerState::Off);
    h.tick_for(60).await;
    assert_eq!(h.count("start"), 1);
}

#[tokio::test(start_paused = true)]
async fn removed_record_is_stopped_and_cleaned() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.running().await;
    h.sup.set_records(vec![]);
    h.tick_for(10).await;
    assert_eq!(h.count("kill"), 1);
    assert_eq!(h.count("remove 100"), 1);
    assert!(h.vms().is_empty());
    assert!(h.sup.views().is_empty());
    assert_eq!(h.sup.running_vm_mb(), 0);
}

#[tokio::test(start_paused = true)]
async fn stale_vms_are_reaped_on_start() {
    let mut h = harness(vec![record("a", Priority::RunnerFirst, 1), record("b", Priority::RunnerFirst, 1)]);
    let old = h.dir.path().join("vms/old");
    std::fs::create_dir_all(&old).unwrap();
    std::fs::write(old.join("disk.img"), b"x").unwrap();
    h.sup.start().await;
    assert!(!old.exists());
    assert_eq!(h.count("clone_bundle"), 0);
    assert_eq!(h.count("remove_stale nekko-mac1-"), 2);
    h.tick_for(5).await;
    assert_eq!(h.count("clone_bundle"), 1);
}

#[tokio::test(start_paused = true)]
async fn a_job_cut_off_by_a_restart_is_audited_lost_and_rerun() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.running().await;
    // The journal of the busy VM, as the daemon leaves it when it dies mid-job.
    let vm = h.vms().remove(0);
    let journal = h.dir.path().join("vms").join(&vm).join("job.json");
    let saved = std::fs::read(&journal).expect("a busy VM keeps a journal");
    // A restart: the old VM is gone and `start` finds its folder.
    let dir = h.dir.path().join("vms").join("old-vm");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("job.json"), saved).unwrap();
    h.sup.start().await;
    let audit = h.audit();
    let last = audit.last().unwrap();
    assert_eq!((last.result, last.reason.clone()), (AuditResult::Lost, vec!["daemon restarted".to_owned()]));
    assert!(!dir.exists());
    h.tick_for(10).await;
    assert_eq!(h.count("rerun"), 1);
}

/// A running job, then a 600 s jump of the wall clock in one tick.
async fn sleep_through_a_job(h: &mut H) {
    h.running().await;
    h.sense.0.lock().unwrap().wall_secs += 600.0;
    tokio::time::advance(TICK).await;
    h.sup.tick().await;
}

#[tokio::test(start_paused = true)]
async fn wake_after_sleep_kills_and_reaps() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    sleep_through_a_job(&mut h).await;
    let log = h.log.lock().unwrap().clone();
    let kill = log.iter().position(|l| l.starts_with("kill")).expect("killed");
    assert!(!log[kill..].iter().any(|l| l.starts_with("clone_bundle")));
    assert!(h.vms().is_empty());
    let audit = h.audit();
    assert_eq!((audit[0].result, audit[0].reason.clone()), (AuditResult::Lost, vec!["slept".to_owned()]));
    assert_eq!(h.count("rerun"), 0);
    h.tick_for(60).await;
    assert_eq!(h.count("rerun"), 1);
}

#[tokio::test(start_paused = true)]
async fn lost_job_is_rerun_once() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    let other = || Err(ProviderError::Other("run not finished".into()));
    h.prov.0.lock().unwrap().rerun = VecDeque::from([other(), other(), Ok(())]);
    sleep_through_a_job(&mut h).await;
    h.tick_for(55).await;
    assert_eq!(h.count("rerun"), 0);
    h.tick_for(5).await;
    assert_eq!(h.count("rerun"), 1);
    h.tick_for(60).await;
    assert_eq!(h.count("rerun"), 2);
    h.tick_for(60).await;
    assert_eq!(h.count("rerun"), 3);
    h.tick_for(600).await;
    assert_eq!(h.count("rerun"), 3);
}

fn fail_removes(h: &H, id: u64, errs: Vec<ProviderError>) {
    h.prov.0.lock().unwrap().remove.insert(id, errs.into_iter().map(Err).collect());
}

fn down() -> ProviderError {
    ProviderError::Other("GitLab answered 502".into())
}

/// Ticks of 5 s for `secs`, returning the seconds (from the start) at which `remove <id>` was called.
async fn remove_times(h: &mut H, id: u64, secs: u64) -> Vec<u64> {
    let tag = format!("remove {id}");
    let mut at = Vec::new();
    for t in (5..=secs).step_by(5) {
        let before = h.count(&tag);
        h.tick_for(5).await;
        if h.count(&tag) > before {
            at.push(t);
        }
    }
    at
}

#[tokio::test(start_paused = true)]
async fn a_failed_remove_backs_off_doubling_to_ten_minutes() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    fail_removes(&h, 100, (0..7).map(|_| down()).collect());
    sleep_through_a_job(&mut h).await;
    assert_eq!(h.count("remove 100"), 1);
    let at = remove_times(&mut h, 100, 4000).await;
    // 60, 120, 240, 480, then capped at 600; the 8th call works and nothing follows.
    assert_eq!(at, vec![60, 180, 420, 900, 1500, 2100, 2700]);
}

#[tokio::test(start_paused = true)]
async fn a_removed_record_is_kept_until_its_removals_work() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    fail_removes(&h, 100, vec![down(), down()]);
    sleep_through_a_job(&mut h).await;
    let swept = h.count("remove_stale");
    h.sup.set_records(vec![]);
    h.tick_for(5).await;
    assert!(h.sup.take_gone().await.is_empty(), "its runner is still registered");
    assert_eq!(h.count("remove_stale"), swept);
    h.tick_for(55).await;
    assert_eq!(h.count("remove 100"), 2);
    assert!(h.sup.take_gone().await.is_empty(), "the retry failed too");
    h.tick_for(120).await;
    assert_eq!(h.count("remove 100"), 3);
    let gone = h.sup.take_gone().await;
    assert_eq!(gone.iter().map(|r| r.config.id.as_str()).collect::<Vec<_>>(), ["r1"]);
    assert_eq!(h.count("remove_stale"), swept + 1, "swept once its queue is empty");
}

#[tokio::test(start_paused = true)]
async fn a_removal_failing_for_an_hour_is_handed_back_with_an_audit_line() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    fail_removes(&h, 100, (0..50).map(|_| down()).collect());
    sleep_through_a_job(&mut h).await;
    h.sup.set_records(vec![]);
    h.tick_for(3590).await;
    assert!(h.sup.take_gone().await.is_empty());
    h.tick_for(10).await;
    let gone = h.sup.take_gone().await;
    assert_eq!(gone.len(), 1);
    let line = h.audit().into_iter().find(|l| l.result == AuditResult::NotRemoved).expect("an audit line");
    assert_eq!(line.runner_id, "r1");
    let why = line.reason.join(" ");
    assert!(why.contains("runner 100") && why.contains("nekko-mac1-") && why.contains("acme"), "{why}");
    h.tick_for(1200).await;
    let calls = h.count("remove 100");
    h.tick_for(1200).await;
    assert_eq!(h.count("remove 100"), calls, "dropped after the hand-back");
}

#[tokio::test(start_paused = true)]
async fn an_auth_failure_holds_removals_until_reset() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    fail_removes(&h, 100, vec![ProviderError::Auth("GitLab refused this access token.".into())]);
    sleep_through_a_job(&mut h).await;
    assert_eq!(h.view().error.as_deref(), Some("GitLab refused this access token."));
    h.tick_for(1800).await;
    assert_eq!(h.count("remove 100"), 1, "held, not retried");
    h.sup.reset("r1");
    h.tick_for(5).await;
    assert_eq!(h.count("remove 100"), 2, "re-armed by reconnect");
    h.tick_for(1200).await;
    assert_eq!(h.count("remove 100"), 2);
}

#[tokio::test(start_paused = true)]
async fn never_starts_more_vms_than_the_cap() {
    let mut h = harness(vec![record("a", Priority::RunnerFirst, 2), record("b", Priority::RunnerFirst, 2)]);
    h.vm.0.lock().unwrap().other = 1;
    for _ in 0..40 {
        h.tick_for(5).await;
        assert!(h.vm.live() <= 1);
    }
    assert_eq!(h.count("start"), 1);
    assert_eq!(h.view().limit, Some(SlotLimit::OtherApps));
}

#[tokio::test(start_paused = true)]
async fn count_vms_failure_starts_nothing() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 2)]);
    h.vm.0.lock().unwrap().count_err = true;
    h.tick_for(60).await;
    assert_eq!(h.count("mint"), 0);
}

#[tokio::test(start_paused = true)]
async fn unknown_host_state_starts_nothing_and_keeps_running_jobs() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 2)]);
    h.running().await;
    let mints = h.count("mint");
    h.mac(|m| m.host = None);
    h.tick_for(120).await;
    // The job's VM (the first) keeps running; an idle warm one may stop, as it loses nothing.
    assert_eq!(h.count("kill 0"), 0);
    assert_eq!(h.count("mint"), mints);
    assert!(h.view().reasons.contains(&Reason::HostStateUnknown));
    assert!(h.view().slots.iter().any(|s| s.state == SlotState::Running));
}

#[tokio::test(start_paused = true)]
async fn cleanup_kills_before_deleting() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.running().await;
    h.vm.0.lock().unwrap().hold_done = true;
    let name = h.vms().remove(0);
    h.mac(|m| m.host.as_mut().unwrap().memory = Pressure::Critical);
    h.tick_for(15).await;
    assert_eq!(h.count("kill"), 1);
    assert!(h.vms().contains(&name), "deleted while the helper was alive");
    h.vm.finish(0, Stopped::Error("killed".into()));
    h.tick_for(5).await;
    assert!(!h.vms().contains(&name));
}

#[tokio::test(start_paused = true)]
async fn start_failures_stop_retrying_after_three() {
    let mut r = record("r1", Priority::RunnerFirst, 1);
    let mut h = harness(vec![r.clone()]);
    h.vm.0.lock().unwrap().start_fails = 3;
    h.tick_for(60).await;
    assert_eq!(h.count("clone_bundle"), 3);
    assert_eq!(h.view().state, RunnerState::Error);
    assert!(h.view().error.unwrap().contains("boot failed"));
    // Every minted registration was removed, every folder deleted.
    assert_eq!(h.count("remove "), 3);
    assert!(h.vms().is_empty());
    assert_eq!(h.audit().iter().filter(|l| l.result == AuditResult::FailedToStart).count(), 3);
    assert_eq!(h.view().today.jobs, 0);
    r.config.settings.max_job_minutes = 30;
    h.sup.set_records(vec![r]);
    h.tick_for(5).await;
    assert_eq!(h.count("clone_bundle"), 4);
    assert_ne!(h.view().state, RunnerState::Error);
}

#[tokio::test(start_paused = true)]
async fn a_guest_that_stops_before_its_runner_connects_is_a_failed_start() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.status(RunnerStatus::Offline);
    h.tick_for(20).await;
    h.vm.finish(0, Stopped::Guest);
    h.tick_for(5).await;
    let audit = h.audit();
    assert_eq!(audit.len(), 1);
    assert_eq!((audit[0].result, audit[0].repo.as_deref()), (AuditResult::FailedToStart, None));
    assert_eq!(h.view().today.jobs, 0);
    assert_eq!(h.count("remove "), 1);
    assert!(h.vms().is_empty());
}

#[tokio::test(start_paused = true)]
async fn guests_that_keep_stopping_early_stop_retrying_after_three() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.status(RunnerStatus::Offline);
    for run in 0..3 {
        h.tick_for(10).await;
        h.vm.finish(run, Stopped::Guest);
    }
    h.tick_for(60).await;
    assert_eq!(h.view().state, RunnerState::Error);
    assert_eq!(h.count("clone_bundle"), 3);
    assert!(h.view().error.unwrap().contains("powered off"));
}

#[tokio::test(start_paused = true)]
async fn a_healthy_vm_clears_the_early_stops_before_it() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.status(RunnerStatus::Offline);
    for run in 0..2 {
        h.tick_for(10).await;
        h.vm.finish(run, Stopped::Guest);
    }
    h.tick_for(10).await;
    h.status(RunnerStatus::Idle);
    h.tick_for(20).await;
    h.vm.finish(2, Stopped::Error("killed".into()));
    h.status(RunnerStatus::Offline);
    h.tick_for(10).await;
    h.vm.finish(3, Stopped::Guest);
    h.tick_for(5).await;
    assert_ne!(h.view().state, RunnerState::Error);
}

#[tokio::test(start_paused = true)]
async fn a_job_no_poll_saw_still_counts() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.status(RunnerStatus::Offline);
    h.tick_for(20).await;
    // GitHub forgets a JIT runner once its job is done.
    h.status(RunnerStatus::Missing);
    h.vm.finish(0, Stopped::Guest);
    h.tick_for(5).await;
    assert_eq!(h.audit()[0].result, AuditResult::Finished);
    assert_eq!(h.view().today.jobs, 1);
}

#[tokio::test(start_paused = true)]
async fn auth_error_marks_runner_error() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.prov.0.lock().unwrap().mint.push_back(Err(ProviderError::Auth("revoked".into())));
    h.tick_for(30).await;
    let v = h.view();
    assert_eq!((v.state, v.error.as_deref()), (RunnerState::Error, Some("revoked")));
    assert_eq!(h.count("clone_bundle"), 0);
    assert_eq!(h.count("mint"), 1);
}

#[tokio::test(start_paused = true)]
async fn missing_image_is_an_error() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    std::fs::remove_dir_all(h.dir.path().join("images/default")).unwrap();
    h.tick_for(10).await;
    let v = h.view();
    assert_eq!((v.state, v.error.as_deref()), (RunnerState::Error, Some("No VM image yet.")));
    assert_eq!(h.count("mint"), 0);
}

#[tokio::test(start_paused = true)]
async fn no_vm_support_marks_every_runner_error() {
    let why = "CI runners need a Mac with Apple silicon.";
    let mut h =
        harness_with(vec![record("a", Priority::RunnerFirst, 1), record("b", Priority::Balanced, 1)], Some(why));
    h.sup.start().await;
    h.tick_for(10).await;
    let views = h.sup.views();
    assert_eq!(views.len(), 2);
    assert!(views.iter().all(|v| v.state == RunnerState::Error && v.error.as_deref() == Some(why)));
    assert_eq!(h.count("mint"), 0);
}

#[tokio::test(start_paused = true)]
async fn keep_awake_follows_running_jobs() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.tick_for(10).await;
    assert_eq!(h.awake.lock().unwrap().last(), Some(&false));
    h.running().await;
    assert_eq!(h.awake.lock().unwrap().last(), Some(&true));
    assert!(h.view().awake);
    h.vm.finish(0, Stopped::Guest);
    h.tick_for(5).await;
    assert_eq!(h.awake.lock().unwrap().last(), Some(&false));

    let mut r = record("r1", Priority::RunnerFirst, 1);
    r.config.settings.keep_awake = KeepAwake::SystemDefault;
    let mut h = harness(vec![r]);
    h.running().await;
    h.tick_for(30).await;
    assert!(!h.awake.lock().unwrap().contains(&true));
}

#[test]
fn runner_names_use_a_safe_host() {
    assert_eq!(name_host("Philip's MacBook Pro"), "philip-s-macbook-pro");
}

#[tokio::test(start_paused = true)]
async fn views_serialize_camel_case() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.tick_for(5).await;
    let v = serde_json::to_value(h.sup.views()).unwrap();
    assert_eq!(v[0]["state"], "ready");
    assert_eq!(v[0]["slots"][0]["state"], "starting");
    assert!(v[0]["slots"][0].get("drainEndsAt").is_some());
    assert_eq!(v[0]["today"], json!({"jobs": 0, "seconds": 0}));
}

#[tokio::test(start_paused = true)]
async fn views_carry_the_repos_an_org_runner_serves() {
    let mut r = record("r1", Priority::Balanced, 1);
    let Link::Github(g) = &mut r.link else { panic!("a GitHub record") };
    g.repos = vec!["nekko-labs/app".into(), "nekko-labs/site".into()];
    let h = harness(vec![r]);
    let v = serde_json::to_value(h.sup.views()).unwrap();
    assert_eq!(v[0]["repos"], json!(["nekko-labs/app", "nekko-labs/site"]));
}

#[tokio::test(start_paused = true)]
async fn views_carry_host_facts() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    assert_eq!(h.view().host, HostView::default(), "zeros before the first sample");
    h.mac(|m| {
        m.ram_mb = 32768;
        m.cores = 12;
        m.user_memory_mb = None;
        m.power = Some(Power { on_battery: true, percent: Some(90.0), low: false });
        m.network_id = Some("gw:0a:1b:2c:3d:4e:05".into());
    });
    let mut r = record("r1", Priority::RunnerFirst, 1);
    r.config.settings.trusted_networks = vec!["gw:0a:1b:2c:3d:4e:05".into()];
    h.sup.set_records(vec![r]);
    h.tick_for(5).await;
    let h = &h.view().host;
    assert_eq!(
        (h.ram_mb, h.cores, h.recommended_memory_mb, h.runner_memory_mb, h.cpus_per_vm),
        (32768, 12, 24576, 24576, 10)
    );
    assert_eq!((h.on_battery, h.battery_pct, h.network_trusted), (Some(true), Some(90.0), true));
    assert_eq!(h.network_id.as_deref(), Some("gw:0a:1b:2c:3d:4e:05"));
}

#[tokio::test(start_paused = true)]
async fn views_carry_the_last_five_jobs() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.sup.start().await;
    for i in 0..6 {
        let line = AuditLine {
            ts: 1_700_000_000 + i,
            runner_id: "r1".into(),
            repo: None,
            workflow: None,
            job: Some(format!("j{i}")),
            result: AuditResult::Finished,
            seconds: 1,
            reason: vec![],
            usage: None,
            job_id: None,
            url: None,
            pr: None,
            events: vec![],
            vm: None,
        };
        h.sup.audit(&line);
    }
    let r = &h.view().recent;
    assert_eq!(r.len(), 5);
    assert!(r.windows(2).all(|w| w[0].ts >= w[1].ts));
    assert_eq!(r[0].job.as_deref(), Some("j5"));
}

#[tokio::test(start_paused = true)]
async fn slow_start_is_not_a_sleep() {
    let mut h = harness(vec![record("r1", Priority::Balanced, 2)]);
    h.running().await;
    h.vm.0.lock().unwrap().slow_start = Some((70, h.sense.0.clone()));
    h.queued(1);
    h.tick_for(60).await;
    assert_eq!(h.count("start"), 2, "{:?}", h.log.lock().unwrap());
    h.tick_for(30).await;
    assert_eq!(h.count("kill"), 0);
    assert!(h.audit().iter().all(|l| l.result != AuditResult::Lost));
    assert_eq!(h.view().slots[0].state, SlotState::Running);
}

#[tokio::test(start_paused = true)]
async fn mint_blips_do_not_stick_in_error() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    let blip = || Err(ProviderError::Other("GitHub said 502".into()));
    h.prov.0.lock().unwrap().mint = VecDeque::from([blip(), blip(), blip()]);
    for _ in 0..40 {
        h.tick_for(5).await;
        assert_ne!(h.view().state, RunnerState::Error);
    }
    assert_eq!(h.count("mint"), 4);
    assert_eq!(h.count("start"), 1);
    assert!(h.audit().is_empty());
}

#[tokio::test(start_paused = true)]
async fn mint_blips_back_off() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.prov.0.lock().unwrap().mint = VecDeque::from([Err(ProviderError::Other("GitHub said 502".into()))]);
    h.tick_for(25).await;
    assert_eq!(h.count("mint"), 1);
    h.tick_for(10).await;
    assert_eq!(h.count("mint"), 2);
}

#[tokio::test(start_paused = true)]
async fn job_taken_between_polls_is_audited_when_stopped() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.tick_for(20).await;
    assert_eq!(h.view().slots[0].state, SlotState::Ready);
    // GitHub hands it a job; the Mac overheats before the next status poll.
    h.prov.0.lock().unwrap().job = Some(Ok(Some(job_ref())));
    h.mac(|m| m.host.as_mut().unwrap().thermal = Thermal::Critical);
    h.tick_for(10).await;
    let audit = h.audit();
    assert_eq!(audit.len(), 1);
    assert_eq!((audit[0].result, audit[0].job.as_deref()), (AuditResult::Stopped, Some("build")));
    h.tick_for(60).await;
    assert_eq!(h.count("rerun"), 1);
}

#[tokio::test(start_paused = true)]
async fn idle_vm_stopped_without_a_job_is_not_audited() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.prov.0.lock().unwrap().job = Some(Ok(None));
    h.tick_for(20).await;
    h.mac(|m| m.host.as_mut().unwrap().thermal = Thermal::Critical);
    h.tick_for(10).await;
    assert!(h.audit().is_empty());
}

#[tokio::test(start_paused = true)]
async fn job_lookup_auth_error_marks_runner_error() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.prov.0.lock().unwrap().job = Some(Err(ProviderError::Auth("revoked".into())));
    h.status(RunnerStatus::Busy);
    h.tick_for(20).await;
    let v = h.view();
    assert_eq!((v.state, v.error.as_deref()), (RunnerState::Error, Some("revoked")));
}

#[tokio::test(start_paused = true)]
async fn missing_image_stays_visible_when_gates_fail() {
    let mut h = harness(vec![record("r1", Priority::DoNotDisturb, 1)]);
    std::fs::remove_dir_all(h.dir.path().join("images/default")).unwrap();
    h.mac(|m| m.idle_seconds = Some(30.0));
    h.tick_for(10).await;
    let v = h.view();
    assert_eq!((v.state, v.error.as_deref()), (RunnerState::Error, Some("No VM image yet.")));
}

#[tokio::test(start_paused = true)]
async fn records_added_later_get_their_stale_runners_swept_once() {
    let mut h = harness(vec![record("a", Priority::DoNotDisturb, 1)]);
    h.sup.start().await;
    assert_eq!(h.count("remove_stale"), 1);
    h.sup.set_records(vec![record("a", Priority::DoNotDisturb, 1), record("b", Priority::DoNotDisturb, 1)]);
    h.tick_for(5).await;
    assert_eq!(h.count("remove_stale"), 2);
    h.sup.set_records(vec![record("a", Priority::DoNotDisturb, 1), record("b", Priority::Balanced, 1)]);
    h.tick_for(30).await;
    assert_eq!(h.count("remove_stale"), 2);
}

#[tokio::test(start_paused = true)]
async fn a_new_record_never_sweeps_a_live_runner_of_the_same_scope() {
    let mut h = harness(vec![record("a", Priority::RunnerFirst, 1)]);
    h.sup.start().await;
    h.running().await;
    h.sup.set_records(vec![record("a", Priority::RunnerFirst, 1), record("b", Priority::DoNotDisturb, 1)]);
    h.tick_for(30).await;
    assert_eq!(h.count("remove_stale"), 1);
    h.vm.finish(0, Stopped::Guest);
    h.mac(|m| m.paused_all = true);
    h.tick_for(10).await;
    assert_eq!(h.count("remove_stale"), 2);
}

#[tokio::test(start_paused = true)]
async fn a_live_runner_is_not_swept_by_a_record_naming_its_scope_in_another_case() {
    let mut h = harness(vec![record("a", Priority::RunnerFirst, 1)]);
    h.sup.start().await;
    h.running().await;
    let mut b = record("b", Priority::DoNotDisturb, 1);
    b.config.scope = Scope::Org { org: "ACME".into() };
    h.sup.set_records(vec![record("a", Priority::RunnerFirst, 1), b]);
    h.tick_for(30).await;
    assert_eq!(h.count("remove_stale"), 1);
}

#[tokio::test(start_paused = true)]
async fn a_disabled_runner_is_off_even_without_vm_support() {
    let mut r = record("a", Priority::RunnerFirst, 1);
    r.config.settings.enabled = false;
    let h = harness_with(vec![r], Some("VM support unavailable."));
    assert_eq!(h.view().state, RunnerState::Off);
}

#[tokio::test(start_paused = true)]
async fn reconnecting_clears_an_auth_error() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.prov.0.lock().unwrap().mint.push_back(Err(ProviderError::Auth("revoked".into())));
    h.tick_for(10).await;
    assert_eq!(h.view().state, RunnerState::Error);
    h.sup.reset("r1");
    assert_eq!(h.view().error, None);
}

#[tokio::test(start_paused = true)]
async fn a_removed_runner_is_handed_back_only_once_its_vms_are_cleaned() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.sup.start().await;
    h.running().await;
    h.vm.0.lock().unwrap().hold_done = true;
    h.sup.set_records(vec![]);
    h.tick_for(10).await;
    assert!(h.sup.take_gone().await.is_empty(), "its VM is still being stopped");
    let swept = h.count("remove_stale");
    h.vm.finish(0, Stopped::Error("killed".into()));
    h.tick_for(5).await;
    let gone = h.sup.take_gone().await;
    assert_eq!(gone.iter().map(|r| r.config.id.as_str()).collect::<Vec<_>>(), ["r1"]);
    assert_eq!(h.count("remove_stale"), swept + 1, "its offline registrations are swept");
    assert!(h.sup.take_gone().await.is_empty());
}

struct Rig {
    runners: Arc<crate::runner::Runners<FakeSense, FakeVm, FakeProvider>>,
    dir: tempfile::TempDir,
    vm: FakeVm,
    log: Log,
    vault: nekko_cloud::vault::FileVault,
}

/// `Runners` over the fakes, its loop running, with `r1` saved and the app key in a file vault.
fn runners_rig(h: H) -> Rig {
    let H { dir, vm, log, sup, .. } = h;
    crate::runner::store::Store::new(dir.path()).save(&[record("r1", Priority::RunnerFirst, 1)]).unwrap();
    let secrets = dir.path().join("secrets.json");
    let vault = nekko_cloud::vault::FileVault::new(secrets.clone());
    vault.set("github-app-1", "pem").unwrap();
    let runners = crate::runner::Runners::new(
        dir.path(),
        sup,
        None,
        Arc::new(nekko_cloud::vault::FileVault::new(secrets)),
        crate::hub::Hub::new(),
        None,
        Arc::default(),
    );
    runners.spawn_loop();
    Rig { runners, dir, vm, log, vault }
}

#[tokio::test(start_paused = true)]
async fn an_image_build_holds_the_mac_awake_with_no_runner() {
    let mut h = harness(vec![]);
    let building = Arc::new(std::sync::atomic::AtomicBool::new(true));
    h.sup.set_building(building.clone(), Arc::default());
    h.tick_for(5).await;
    assert_eq!(h.awake.lock().unwrap().last(), Some(&true));
    building.store(false, std::sync::atomic::Ordering::SeqCst);
    h.tick_for(5).await;
    assert_eq!(h.awake.lock().unwrap().last(), Some(&false));
}

#[tokio::test(start_paused = true)]
async fn a_finished_build_turns_its_runner_on_in_the_chosen_mode() {
    let Rig { runners, dir, .. } = runners_rig(harness(vec![]));
    runners.route("runner:setEnabled", &[json!("r1"), json!(false)]).await.unwrap();
    runners.enable_after_build("r1", Priority::Balanced).await.unwrap();
    let saved = crate::runner::store::Store::new(dir.path()).load();
    assert!(saved[0].config.settings.enabled);
    assert_eq!(saved[0].config.settings.priority, Priority::Balanced);
    // Removed during the build: nothing to turn on, and no error.
    runners.enable_after_build("gone", Priority::Balanced).await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn a_finished_build_leaves_a_public_runner_off_until_fork_approval_is_settled() {
    let Rig { runners, dir, .. } = runners_rig(harness(vec![]));
    runners.route("runner:setEnabled", &[json!("r1"), json!(false)]).await.unwrap();
    let store = crate::runner::store::Store::new(dir.path());
    let mut records = store.load();
    let Link::Github(g) = &mut records[0].link else { panic!("a GitHub record") };
    g.fork_approval_open = true;
    store.save(&records).unwrap();
    runners.enable_after_build("r1", Priority::Balanced).await.unwrap();
    let saved = store.load();
    assert!(!saved[0].config.settings.enabled);
    assert_eq!(saved[0].config.settings.priority, Priority::Balanced);
}

/// Lets paused time run, a second at a time, until `f` holds.
async fn wait_for(what: &str, f: impl Fn() -> bool) {
    for _ in 0..600 {
        if f() {
            return;
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    panic!("never: {what}");
}

#[tokio::test(start_paused = true)]
async fn channels_never_wait_for_a_slow_tick() {
    let h = harness(vec![]);
    h.vm.0.lock().unwrap().slow_start = Some((300, h.sense.0.clone()));
    let Rig { runners, log, dir: _dir, .. } = runners_rig(h);
    // The loop is now inside a tick, booting a VM for 300 s.
    wait_for("a VM start", || log.lock().unwrap().iter().any(|l| l.starts_with("start"))).await;
    let quick = Duration::from_secs(1);
    let list = tokio::time::timeout(quick, runners.route("runner:list", &[])).await.expect("list answers at once");
    assert_eq!(list.unwrap().as_array().map(Vec::len), Some(1));
    let off = tokio::time::timeout(quick, runners.route("runner:setEnabled", &[json!("r1"), json!(false)]))
        .await
        .expect("setEnabled answers at once")
        .unwrap();
    assert_eq!(off["state"], "off");
    let listed = runners.route("runner:list", &[]).await.unwrap();
    assert_eq!(listed[0]["state"], "off", "the change shows before the tick ends");
    // Once the slow start ends, the next tick stops the VM.
    wait_for("the VM stopped", || log.lock().unwrap().iter().any(|l| l.starts_with("kill"))).await;
}

#[tokio::test(start_paused = true)]
async fn removing_keeps_the_key_until_the_runner_is_cleaned() {
    let h = harness(vec![]);
    h.vm.0.lock().unwrap().hold_done = true;
    let Rig { runners, vm, log, vault, dir: _dir } = runners_rig(h);
    wait_for("a VM start", || log.lock().unwrap().iter().any(|l| l.starts_with("start"))).await;
    assert_eq!(runners.route("runner:remove", &[json!("r1")]).await, Ok(Value::Null));
    assert_eq!(runners.route("runner:list", &[]).await, Ok(json!([])));
    wait_for("the VM killed", || log.lock().unwrap().iter().any(|l| l.starts_with("kill"))).await;
    tokio::time::sleep(Duration::from_secs(30)).await;
    assert_eq!(vault.get("github-app-1").as_deref(), Some("pem"), "kept while its VM may still deregister");
    vm.finish(0, Stopped::Error("killed".into()));
    wait_for("the key forgotten", || vault.get("github-app-1").is_none()).await;
}

#[tokio::test(start_paused = true)]
async fn a_failed_removal_keeps_the_key_until_a_retry_works() {
    let h = harness(vec![]);
    h.vm.0.lock().unwrap().hold_done = true;
    fail_removes(&h, 100, vec![down()]);
    let sense = h.sense.clone();
    let Rig { runners, vm, log, vault, dir: _dir } = runners_rig(h);
    wait_for("a VM start", || log.lock().unwrap().iter().any(|l| l.starts_with("start"))).await;
    assert_eq!(runners.route("runner:remove", &[json!("r1")]).await, Ok(Value::Null));
    wait_for("the VM killed", || log.lock().unwrap().iter().any(|l| l.starts_with("kill"))).await;
    vm.finish(0, Stopped::Error("killed".into()));
    wait_for("the failed remove", || log.lock().unwrap().iter().any(|l| l == "remove 100")).await;
    tokio::time::sleep(Duration::from_secs(30)).await;
    assert_eq!(vault.get("github-app-1").as_deref(), Some("pem"), "kept while its registration remains");
    // The rig's wall clock stands still; the retry is due a minute later on it.
    sense.0.lock().unwrap().wall_secs += 60.0;
    wait_for("the key forgotten", || vault.get("github-app-1").is_none()).await;
    assert_eq!(log.lock().unwrap().iter().filter(|l| *l == "remove 100").count(), 2);
}

#[tokio::test(start_paused = true)]
async fn reconnecting_a_scope_to_another_app_forgets_the_old_key() {
    let Rig { runners, dir, vault, .. } = runners_rig(harness(vec![]));
    let mut moved = record("new-id", Priority::RunnerFirst, 1);
    moved.link = Link::Github(GithubLink { app_id: 2, ..moved.github().unwrap().clone() });
    moved.config.scope = Scope::Org { org: "ACME".into() };
    let view = runners.save_connected(moved, None).await.unwrap();
    assert_eq!(view["config"]["id"], "r1", "the scope keeps its id");
    let saved = crate::runner::store::Store::new(dir.path()).load();
    assert_eq!(saved[0].github().unwrap().app_id, 2);
    assert_eq!(vault.get("github-app-1"), None);
}

#[tokio::test(start_paused = true)]
async fn reconnecting_turns_a_runner_off_only_for_an_open_fork_approval() {
    let Rig { runners, dir, .. } = runners_rig(harness(vec![]));
    let mut again = record("new-id", Priority::RunnerFirst, 1);
    again.config.scope = Scope::Org { org: "ACME".into() };
    // Confirm connects off so that setup can turn a new runner on. A running one must not stop for it.
    again.config.settings.enabled = false;
    runners.save_connected(again.clone(), None).await.unwrap();
    assert!(crate::runner::store::Store::new(dir.path()).load()[0].config.settings.enabled);
    again.link = Link::Github(GithubLink { fork_approval_open: true, ..again.github().unwrap().clone() });
    runners.save_connected(again.clone(), None).await.unwrap();
    assert!(!crate::runner::store::Store::new(dir.path()).load()[0].config.settings.enabled);
    // Held off stays off: a connect never turns a runner on by itself.
    again.config.settings.enabled = true;
    runners.save_connected(again, None).await.unwrap();
    assert!(!crate::runner::store::Store::new(dir.path()).load()[0].config.settings.enabled);
}

#[tokio::test(start_paused = true)]
async fn an_open_fork_approval_holds_the_runner_off_until_it_is_settled() {
    let Rig { runners, .. } = runners_rig(harness(vec![]));
    let mut held = record("r2", Priority::RunnerFirst, 1);
    held.config.scope = Scope::Repo { owner: "o".into(), repo: "public".into() };
    held.config.settings.enabled = false;
    held.link = Link::Github(GithubLink { fork_approval_open: true, ..held.github().unwrap().clone() });
    let view = runners.save_connected(held, None).await.unwrap();
    assert_eq!(view["forkApprovalOpen"], true);

    let id = serde_json::json!("r2");
    let on = serde_json::json!(true);
    let err = runners.route("runner:setEnabled", &[id.clone(), on.clone()]).await.unwrap_err();
    assert!(err.contains("Connect GitHub"), "{err}");
    let patch = serde_json::json!({ "enabled": true });
    assert!(runners.route("runner:update", &[id.clone(), patch]).await.is_err());
    // Anything else about the runner can still change.
    let tweak = serde_json::json!({ "maxJobMinutes": 60 });
    assert!(runners.route("runner:update", &[id.clone(), tweak]).await.is_ok());

    let said = serde_json::json!({ "runnerId": "r2", "confirmed": true });
    runners.route("runner:setForkApproval", &[said]).await.unwrap();
    let view = runners.route("runner:setEnabled", &[id, on]).await.unwrap();
    assert_eq!(view["config"]["settings"]["enabled"], true);
    assert_eq!(view["forkApprovalOpen"], false);
}

/// A 16 GB Mac: room for exactly one 8 GB VM, and the VM's own memory shows as used.
fn small_mac(m: &mut MacState) {
    m.ram_mb = 16_384;
    m.user_memory_mb = None;
    m.available_memory_mb = 12_000.0;
}

#[tokio::test(start_paused = true)]
async fn own_vms_do_not_fail_the_memory_gate() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.mac(small_mac);
    h.tick_for(600).await;
    assert_eq!(h.count("mint"), 1);
    assert_eq!(h.count("kill"), 0);
    assert_eq!(h.view().slots[0].state, SlotState::Ready);
    // A new VM would not fit, and the view says why.
    assert!(h.view().reasons.contains(&Reason::MemoryHeadroom));
}

#[tokio::test(start_paused = true)]
async fn a_host_state_blip_keeps_a_ready_vm() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.tick_for(30).await;
    assert_eq!(h.view().slots[0].state, SlotState::Ready);
    h.mac(|m| m.host = None);
    h.tick_for(5).await;
    h.mac(|m| m.host = quiet().host);
    h.tick_for(30).await;
    assert_eq!((h.count("kill"), h.count("mint")), (0, 1));
}

#[tokio::test(start_paused = true)]
async fn job_taken_before_the_first_poll_is_audited() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.tick_for(5).await;
    assert_eq!(h.view().slots[0].state, SlotState::Starting);
    h.prov.0.lock().unwrap().job = Some(Ok(Some(job_ref())));
    h.mac(|m| m.host.as_mut().unwrap().thermal = Thermal::Critical);
    h.tick_for(10).await;
    let audit = h.audit();
    assert_eq!((audit.len(), audit[0].result), (1, AuditResult::Stopped));
    h.tick_for(60).await;
    assert_eq!(h.count("rerun"), 1);
}

#[tokio::test(start_paused = true)]
async fn job_that_ended_between_polls_is_named_with_its_links_and_timeline() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.tick_for(5).await;
    h.status(RunnerStatus::Idle);
    h.tick_for(15).await;
    assert_eq!(h.view().slots[0].state, SlotState::Ready);
    // The job started and ended between two polls: no poll saw it busy.
    let pr = PrRef { number: 42, url: "https://github.com/acme/app/pull/42".into() };
    let job =
        JobRef { url: "https://github.com/acme/app/actions/runs/7/job/70".into(), pr: Some(pr.clone()), ..job_ref() };
    h.prov.0.lock().unwrap().job = Some(Ok(Some(job)));
    h.vm.finish(0, Stopped::Guest);
    h.tick_for(5).await;
    let a = &h.audit()[0];
    assert_eq!((a.result, a.job.as_deref(), a.job_id), (AuditResult::Finished, Some("build"), Some(70)));
    assert_eq!(
        (a.url.as_deref(), a.pr.as_ref()),
        (Some("https://github.com/acme/app/actions/runs/7/job/70"), Some(&pr))
    );
    assert_eq!(a.events.iter().map(|e| e.state).collect::<Vec<_>>(), [SlotState::Starting, SlotState::Ready]);
    assert!(a.events.iter().all(|e| e.ts <= a.ts));
}

#[tokio::test(start_paused = true)]
async fn a_finished_vm_keeps_its_console_log() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.tick_for(5).await;
    h.status(RunnerStatus::Busy);
    h.tick_for(15).await;
    let name = h.vms().pop().unwrap();
    std::fs::write(h.dir.path().join("vms").join(&name).join("console.log"), "runner exited with 0\n").unwrap();
    h.status(RunnerStatus::Idle);
    h.vm.finish(0, Stopped::Guest);
    h.tick_for(5).await;
    assert_eq!(h.audit()[0].vm.as_deref(), Some(name.as_str()));
    assert_eq!(audit::vm_log(h.dir.path(), &name).unwrap(), "runner exited with 0\n");
    assert!(!h.vms().contains(&name));
}

#[tokio::test(start_paused = true)]
async fn runner_names_carry_this_installs_id() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.sup.start().await;
    h.tick_for(5).await;
    let id = std::fs::read_to_string(h.dir.path().join("install-id")).expect("an install id");
    assert!(id.len() == 8 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)), "{id}");
    assert_eq!(h.count(&format!("remove_stale nekko-mac1-{id}-")), 1);
    assert_eq!(h.count(&format!("mint nekko-mac1-{id}-1700000005-")), 1);
    // The id is kept across restarts.
    let again = harness_with_dir(h.dir.path());
    drop(again);
    assert_eq!(std::fs::read_to_string(h.dir.path().join("install-id")).unwrap(), id);
}

/// A second supervisor on the same data folder, as after a daemon restart.
fn harness_with_dir(dir: &Path) -> Supervisor<FakeSense, FakeVm, FakeProvider> {
    let h = harness(vec![]);
    Supervisor::new(dir.into(), h.sense, Ok(h.vm), h.prov, Box::new(FakeAwake(h.awake)), "Mac1".into())
}

#[tokio::test(start_paused = true)]
async fn keys_are_kept_while_runners_json_is_unreadable() {
    use std::os::unix::fs::PermissionsExt;
    let h = harness(vec![]);
    h.vm.0.lock().unwrap().hold_done = true;
    let Rig { runners, vm, log, vault, dir } = runners_rig(h);
    wait_for("a VM start", || log.lock().unwrap().iter().any(|l| l.starts_with("start"))).await;
    assert_eq!(runners.route("runner:remove", &[json!("r1")]).await, Ok(Value::Null));
    wait_for("the VM killed", || log.lock().unwrap().iter().any(|l| l.starts_with("kill"))).await;
    let file = dir.path().join("runners.json");
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o000)).unwrap();
    if std::fs::read(&file).is_ok() {
        return; // running as root: permissions do not apply
    }
    vm.finish(0, Stopped::Error("killed".into()));
    tokio::time::sleep(Duration::from_secs(30)).await;
    assert_eq!(vault.get("github-app-1").as_deref(), Some("pem"), "kept while the saved records are unknown");
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
    wait_for("the key forgotten", || vault.get("github-app-1").is_none()).await;
}

#[tokio::test(start_paused = true)]
async fn overlapping_connects_for_one_app_keep_its_key() {
    let Rig { runners, vault, dir: _dir, .. } = runners_rig(harness(vec![]));
    let first = runners.connect_guard("github-app-1".into());
    let second = runners.connect_guard("github-app-1".into());
    drop(first);
    runners.forget_keys(&[], ["github-app-1".to_string()].into_iter());
    assert_eq!(vault.get("github-app-1").as_deref(), Some("pem"), "the second connect still needs it");
    drop(second);
    runners.forget_keys(&[], ["github-app-1".to_string()].into_iter());
    assert_eq!(vault.get("github-app-1"), None);
}

fn gitlab(id: &str, org: &str) -> RunnerRecord {
    let mut r = record(id, Priority::RunnerFirst, 1);
    r.config.scope = Scope::Org { org: org.into() };
    r.link = Link::Gitlab(GitlabLink {
        base_url: "https://gitlab.com".into(),
        namespace_id: 9,
        projects: vec![format!("{org}/app")],
        allow_public: false,
        protected_only: true,
    });
    r
}

#[test]
fn runner_views_report_configured_provider_without_jobs() {
    let gh = record("github", Priority::RunnerFirst, 1);
    let gl = gitlab("gitlab", "studio");
    let h = harness(vec![gh, gl]);
    let views = h.sup.views();
    assert_eq!(views.len(), 2);
    assert!(views.iter().all(|v| v.slots.is_empty()));
    assert_eq!(serde_json::to_value(&views[0]).unwrap()["provider"], "github");
    assert_eq!(serde_json::to_value(&views[1]).unwrap()["provider"], "gitlab");
}

#[tokio::test(start_paused = true)]
async fn gitlab_groups_on_one_instance_never_sweep_each_others_live_runners() {
    let mut h = harness(vec![gitlab("a", "g")]);
    h.sup.start().await;
    h.running().await;
    let mut dnd = gitlab("b", "g/sub");
    dnd.config.settings.priority = Priority::DoNotDisturb;
    // A GitHub org of the same name is another service: swept at once.
    let mut gh = record("c", Priority::DoNotDisturb, 1);
    gh.config.scope = Scope::Org { org: "g".into() };
    h.sup.set_records(vec![gitlab("a", "g"), dnd.clone(), gh.clone()]);
    h.tick_for(30).await;
    assert_eq!(h.count("remove_stale"), 2, "a, then c; b waits");
    h.vm.finish(0, Stopped::Guest);
    h.mac(|m| m.paused_all = true);
    h.tick_for(10).await;
    assert_eq!(h.count("remove_stale"), 3);
}

#[tokio::test(start_paused = true)]
async fn a_removed_record_waits_to_sweep_while_an_overlapping_runner_is_live() {
    let mut h = harness(vec![gitlab("a", "g"), gitlab("b", "h")]);
    h.sup.start().await;
    h.mac(|m| m.paused_all = true);
    h.tick_for(5).await;
    h.mac(|m| m.paused_all = false);
    h.sup.set_records(vec![gitlab("a", "g")]);
    h.running().await;
    let swept = h.count("remove_stale");
    h.tick_for(5).await;
    assert!(h.sup.take_gone().await.is_empty(), "a's live runner would be swept by b's");
    assert_eq!(h.count("remove_stale"), swept);
    h.vm.finish(0, Stopped::Guest);
    h.mac(|m| m.paused_all = true);
    h.tick_for(10).await;
    assert_eq!(h.sup.take_gone().await.len(), 1);
    assert_eq!(h.count("remove_stale"), swept + 1);
}

#[tokio::test(start_paused = true)]
async fn removals_all_held_on_auth_are_abandoned_at_once() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    fail_removes(&h, 100, vec![ProviderError::Auth("GitLab refused this access token.".into())]);
    sleep_through_a_job(&mut h).await;
    h.sup.set_records(vec![]);
    h.tick_for(5).await;
    let gone = h.sup.take_gone().await;
    assert_eq!(gone.len(), 1, "nothing will retry it before a reconnect, and the record is gone");
    assert!(h.audit().iter().any(|l| l.result == AuditResult::NotRemoved && l.runner_id == "r1"));
}

#[tokio::test(start_paused = true)]
async fn shutdown_audits_the_removals_left_behind() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1), record("r2", Priority::RunnerFirst, 1)]);
    fail_removes(&h, 100, (0..5).map(|_| down()).collect());
    sleep_through_a_job(&mut h).await;
    h.sup.set_records(vec![record("r2", Priority::RunnerFirst, 1)]);
    h.tick_for(5).await;
    assert!(h.sup.take_gone().await.is_empty());
    h.sup.shutdown();
    let lines: Vec<_> = h.audit().into_iter().filter(|l| l.result == AuditResult::NotRemoved).collect();
    assert_eq!(lines.len(), 1);
    assert!(lines[0].ts > 0, "stamped with the clock, not 0");
}

/// `Runners` over the fakes with one GitHub (`r1`, app 1) and one GitLab (`gl-1`, group `acme`) record.
fn mixed_rig(h: H) -> Rig {
    let rig = runners_rig(h);
    let store = crate::runner::store::Store::new(rig.dir.path());
    let mut gl = gitlab("gl-1", "acme");
    gl.config.settings.enabled = false;
    store.save(&[record("r1", Priority::RunnerFirst, 1), gl]).unwrap();
    rig.vault.set("gitlab-token-gl-1", "glpat-x").unwrap();
    rig
}

#[tokio::test(start_paused = true)]
async fn another_provider_over_the_same_scope_is_a_new_record() {
    let Rig { runners, dir, vault, .. } = mixed_rig(harness(vec![]));
    let mut gh = record("gh-new", Priority::RunnerFirst, 1);
    gh.link = Link::Github(GithubLink { app_id: 2, ..gh.github().unwrap().clone() });
    gh.config.scope = Scope::Org { org: "ACME".into() };
    // A GitHub connect over acme reuses the GitHub record, never the GitLab one.
    let view = runners.save_connected(gh, None).await.unwrap();
    assert_eq!(view["config"]["id"], "r1");
    // A GitLab connect over acme on another instance is a new record.
    let mut other = gitlab("gl-2", "acme");
    other.link =
        Link::Gitlab(GitlabLink { base_url: "https://gitlab.example.com".into(), ..other.gitlab().unwrap().clone() });
    vault.set("gitlab-token-gl-2", "glpat-y").unwrap();
    let view = runners.save_connected(other, None).await.unwrap();
    assert_eq!(view["config"]["id"], "gl-2");
    let saved = crate::runner::store::Store::new(dir.path()).load();
    let ids: Vec<&str> = saved.iter().map(|r| r.config.id.as_str()).collect();
    assert_eq!(ids, ["r1", "gl-1", "gl-2"]);
    assert_eq!(
        saved[1],
        {
            let mut g = gitlab("gl-1", "acme");
            g.config.settings.enabled = false;
            g
        },
        "untouched"
    );
    assert_eq!(vault.get("gitlab-token-gl-1").as_deref(), Some("glpat-x"));
    // A GitLab reconnect of the same instance and group keeps gl-1 and moves the new token to it.
    vault.set("gitlab-token-gl-3", "glpat-z").unwrap();
    let view = runners.save_connected(gitlab("gl-3", "acme"), None).await.unwrap();
    assert_eq!(view["config"]["id"], "gl-1");
    assert_eq!((vault.get("gitlab-token-gl-1").as_deref(), vault.get("gitlab-token-gl-3")), (Some("glpat-z"), None));
    let saved = crate::runner::store::Store::new(dir.path()).load();
    assert_eq!(saved[0].github().unwrap().app_id, 2, "the GitHub record is untouched by GitLab connects");
}

#[tokio::test(start_paused = true)]
async fn removing_a_gitlab_runner_forgets_its_token_once_handed_back() {
    let h = harness(vec![]);
    fail_removes(&h, 100, vec![down()]);
    h.vm.0.lock().unwrap().hold_done = true;
    let sense = h.sense.clone();
    let Rig { runners, vault, vm, log, dir } = runners_rig(h);
    let store = crate::runner::store::Store::new(dir.path());
    store.save(&[gitlab("gl-1", "acme")]).unwrap();
    vault.set("gitlab-token-gl-1", "glpat-x").unwrap();
    runners.route("runner:update", &[json!("gl-1"), json!({})]).await.unwrap();
    wait_for("a VM start", || log.lock().unwrap().iter().any(|l| l.starts_with("start"))).await;
    assert_eq!(runners.route("runner:remove", &[json!("gl-1")]).await, Ok(Value::Null));
    wait_for("the VM killed", || log.lock().unwrap().iter().any(|l| l.starts_with("kill"))).await;
    vm.finish(0, Stopped::Error("killed".into()));
    wait_for("the failed remove", || log.lock().unwrap().iter().any(|l| l == "remove 100")).await;
    tokio::time::sleep(Duration::from_secs(30)).await;
    assert_eq!(vault.get("gitlab-token-gl-1").as_deref(), Some("glpat-x"), "kept while its registration remains");
    sense.0.lock().unwrap().wall_secs += 60.0;
    wait_for("the token forgotten", || vault.get("gitlab-token-gl-1").is_none()).await;
}

#[tokio::test(start_paused = true)]
async fn a_removed_group_left_unswept_behind_a_busy_overlap_is_audited() {
    let mut h = harness(vec![gitlab("a", "g"), gitlab("b", "h")]);
    h.sup.start().await;
    h.mac(|m| m.paused_all = true);
    h.tick_for(5).await;
    h.mac(|m| m.paused_all = false);
    h.sup.set_records(vec![gitlab("a", "g")]);
    h.running().await;
    h.status(RunnerStatus::Busy);
    let swept = h.count("remove_stale");
    h.tick_for(3600).await;
    let gone = h.sup.take_gone().await;
    assert_eq!(gone.iter().map(|r| r.config.id.as_str()).collect::<Vec<_>>(), ["b"]);
    assert_eq!(h.count("remove_stale"), swept, "never swept over a live runner");
    let line = h.audit().into_iter().find(|l| l.result == AuditResult::NotRemoved).expect("an audit line");
    assert_eq!(line.runner_id, "b");
    let why = line.reason.join(" ");
    assert!(why.contains("group h") && why.contains("nekko-mac1-"), "{why}");
}

#[tokio::test(start_paused = true)]
async fn a_failed_gitlab_save_puts_the_previous_token_back() {
    let Rig { runners, dir, vault, .. } = mixed_rig(harness(vec![]));
    // The connect already wrote its token; then saving `runners.json` fails.
    std::fs::create_dir(dir.path().join("runners.json.tmp")).unwrap();
    vault.set("gitlab-token-gl-1", "glpat-new").unwrap();
    assert!(runners.save_gitlab(gitlab("gl-1", "acme"), None, Some("glpat-x".into())).await.is_err());
    assert_eq!(vault.get("gitlab-token-gl-1").as_deref(), Some("glpat-x"), "the reconnect's token is undone");
    // A new record's token goes.
    vault.set("gitlab-token-gl-9", "glpat-y").unwrap();
    assert!(runners.save_gitlab(gitlab("gl-9", "other"), None, None).await.is_err());
    assert_eq!(vault.get("gitlab-token-gl-9"), None);
}

#[tokio::test(start_paused = true)]
async fn a_removed_github_record_is_swept_at_once_beside_a_live_runner() {
    // GitHub's sweep removes offline runners only, so a busy one of the same scope is safe.
    let mut h = harness(vec![record("a", Priority::RunnerFirst, 1), record("b", Priority::RunnerFirst, 1)]);
    h.sup.start().await;
    h.mac(|m| m.paused_all = true);
    h.tick_for(5).await;
    h.mac(|m| m.paused_all = false);
    h.sup.set_records(vec![record("a", Priority::RunnerFirst, 1)]);
    h.running().await;
    let swept = h.count("remove_stale");
    let gone = h.sup.take_gone().await;
    assert_eq!(gone.iter().map(|r| r.config.id.as_str()).collect::<Vec<_>>(), ["b"]);
    assert_eq!(h.count("remove_stale"), swept + 1);
    assert!(h.audit().iter().all(|l| l.result != AuditResult::NotRemoved));
}

#[test]
fn install_id_is_made_once_and_a_damaged_one_replaced() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("install-id");
    std::fs::write(&path, "zz").unwrap();
    let id = install_id(dir.path()).unwrap();
    assert!(id.len() == 8 && id != "00000000" && id.bytes().all(|b| b.is_ascii_hexdigit()), "{id}");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), id);
    assert_eq!(install_id(dir.path()).unwrap(), id);
}

#[tokio::test(start_paused = true)]
async fn a_failed_save_after_a_racing_reconnect_keeps_the_old_token() {
    let Rig { runners, dir, vault, .. } = mixed_rig(harness(vec![]));
    std::fs::create_dir(dir.path().join("runners.json.tmp")).unwrap();
    vault.set("gitlab-token-gl-3", "glpat-z").unwrap();
    assert!(runners.save_connected(gitlab("gl-3", "acme"), None).await.is_err());
    assert_eq!(vault.get("gitlab-token-gl-1").as_deref(), Some("glpat-x"), "gl-1 keeps the token it had");
}

#[tokio::test(start_paused = true)]
async fn an_app_key_stays_while_a_queued_removal_needs_it() {
    let h = harness(vec![]);
    h.vm.0.lock().unwrap().hold_done = true;
    // The reconnect re-arms the removal at once (`reset`); that retry fails too.
    fail_removes(&h, 100, vec![down(), down()]);
    let sense = h.sense.clone();
    let Rig { runners, vm, log, vault, dir: _dir } = runners_rig(h);
    wait_for("a VM start", || log.lock().unwrap().iter().any(|l| l.starts_with("start"))).await;
    vm.finish(0, Stopped::Guest);
    wait_for("the failed remove", || log.lock().unwrap().iter().any(|l| l == "remove 100")).await;
    // The scope moves to app 2 while app 1's registration still waits for removal.
    let mut moved = record("new-id", Priority::RunnerFirst, 1);
    moved.link = Link::Github(GithubLink { app_id: 2, ..moved.github().unwrap().clone() });
    vault.set("github-app-2", "pem2").unwrap();
    runners.save_connected(moved, None).await.unwrap();
    tokio::time::sleep(Duration::from_secs(30)).await;
    assert_eq!(vault.get("github-app-1").as_deref(), Some("pem"), "the queued removal still signs with it");
    sense.0.lock().unwrap().wall_secs += 60.0;
    wait_for("the key forgotten", || vault.get("github-app-1").is_none()).await;
    assert_eq!(log.lock().unwrap().iter().filter(|l| *l == "remove 100").count(), 3);
}

#[tokio::test(start_paused = true)]
async fn a_declined_job_starts_no_vm_and_shows_in_the_queue() {
    let mut h = harness(vec![record("r1", Priority::DoNotDisturb, 1)]);
    h.queued(1);
    h.sup.ask("r1", Ask::Decline("acme/app".into(), 1));
    h.tick_for(120).await;
    assert_eq!(h.count("mint"), 0);
    let q = h.view().queue;
    assert_eq!((q.len(), q[0].declined, q[0].accepted), (1, true, false));
    // Undone, it is taken like any other.
    h.sup.ask("r1", Ask::Undo("acme/app".into(), 1));
    h.tick_for(60).await;
    assert_eq!(h.count("mint"), 1);
}

#[tokio::test(start_paused = true)]
async fn accept_now_starts_a_vm_the_mode_would_hold() {
    let mut h = harness(vec![record("r1", Priority::DoNotDisturb, 1)]);
    h.mac(|m| m.idle_seconds = Some(30.0));
    h.queued(1);
    h.tick_for(60).await;
    assert_eq!(h.count("mint"), 0, "Do not disturb holds while the owner types");
    assert!(h.view().accept_why.is_empty(), "Runner first would take it");
    h.sup.ask("r1", Ask::Accept("acme/app".into(), 1));
    h.tick_for(5).await;
    assert_eq!(h.count("mint"), 1);
    assert!(h.view().slots[0].boosted);
    // The job runs on though the owner gets busy, which drains Do not disturb within 120 s.
    h.status(RunnerStatus::Busy);
    h.queued(0);
    h.mac(|m| m.user_cpu_pct = 80.0);
    h.tick_for(300).await;
    assert_eq!(h.count("request_stop") + h.count("kill"), 0);
    assert_eq!(h.view().slots[0].state, SlotState::Running);
}

#[tokio::test(start_paused = true)]
async fn accept_now_starts_a_linux_vm_for_a_linux_job() {
    let mut h = harness(vec![{
        let mut r = linux_record(0, 1);
        r.config.settings.priority = Priority::DoNotDisturb;
        r
    }]);
    linux_image(&h);
    h.mac(|m| m.idle_seconds = Some(30.0));
    h.prov.0.lock().unwrap().linux_queued = 1;
    h.sup.start().await;
    h.tick_for(60).await;
    assert_eq!(h.count("mint"), 0, "Do not disturb holds while the owner types");
    assert_eq!(h.view().queue[0].job.repo, "acme/linux");
    h.sup.ask("r1", Ask::Accept("acme/linux".into(), 1));
    h.tick_for(5).await;
    assert_eq!(h.count("mint-linux"), 1, "{:?}", h.log.lock().unwrap());
    assert_eq!((h.view().slots[0].guest, h.view().slots[0].boosted), (Guest::Linux, true));
}

#[tokio::test(start_paused = true)]
async fn accept_now_keeps_the_hard_limits() {
    let mut h = harness(vec![record("r1", Priority::DoNotDisturb, 1)]);
    h.mac(|m| m.host.as_mut().unwrap().thermal = Thermal::Critical);
    h.queued(1);
    h.sup.ask("r1", Ask::Accept("acme/app".into(), 1));
    h.tick_for(60).await;
    assert_eq!(h.count("mint"), 0);
    assert_eq!(h.view().accept_why, vec![Reason::ThermalCritical]);
}

#[tokio::test(start_paused = true)]
async fn an_accept_ends_when_its_job_leaves_the_queue() {
    let mut h = harness(vec![record("r1", Priority::DoNotDisturb, 1)]);
    h.mac(|m| m.idle_seconds = Some(30.0));
    h.queued(2);
    h.sup.ask("r1", Ask::Accept("acme/app".into(), 2));
    h.queued(0);
    h.tick_for(60).await;
    assert_eq!(h.count("mint"), 0);
    assert!(h.view().queue.is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_running_job_is_asked_again_for_its_steps() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.running().await;
    h.status(RunnerStatus::Busy);
    let steps = JobSteps { done: 3, total: 8, current: Some("Build".into()) };
    h.prov.0.lock().unwrap().job = Some(Ok(Some(JobRef { steps: Some(steps.clone()), ..job_ref() })));
    h.tick_for(20).await;
    assert_eq!(h.view().slots[0].job.as_ref().and_then(|j| j.steps.clone()), Some(steps));
}

#[tokio::test(start_paused = true)]
async fn the_owners_rerun_is_sent_on_the_next_tick() {
    let mut h = harness(vec![record("r1", Priority::DoNotDisturb, 1)]);
    h.tick_for(5).await;
    h.sup.ask("r1", Ask::Rerun(job_ref()));
    h.tick_for(5).await;
    assert_eq!(h.count("rerun"), 1);
}

fn build_slot(h: &mut H) -> Arc<BuildSlot> {
    let slot = Arc::new(BuildSlot::default());
    h.sup.set_building(Arc::default(), slot.clone());
    slot
}

#[test]
fn the_build_counts_runner_vms_only_from_a_tick_begun_after_it_asked() {
    let slot = BuildSlot::default();
    slot.want(true);
    assert!(slot.settled(), "no supervisor ticks, so none can be starting a VM");
    slot.want(false);
    let first = slot.begin_tick();
    slot.end_tick(first);
    let under_way = slot.begin_tick();
    slot.want(true);
    assert!(!slot.settled());
    slot.end_tick(under_way);
    assert!(!slot.settled(), "it began before the ask, so it may have started a VM after counting");
    let next = slot.begin_tick();
    slot.want(true);
    slot.end_tick(next);
    assert!(slot.settled(), "asking again between stages keeps the first ask");
}

#[tokio::test(start_paused = true)]
async fn every_tick_settles_the_builds_count() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    let slot = build_slot(&mut h);
    h.sup.start().await;
    h.sup.tick().await;
    slot.want(true);
    assert!(!slot.settled());
    h.sup.tick().await;
    assert!(slot.settled());
}

#[tokio::test(start_paused = true)]
async fn an_image_build_takes_an_idle_vms_place_at_once() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 2)]);
    let slot = build_slot(&mut h);
    h.sup.start().await;
    h.tick_for(60).await;
    assert_eq!(h.vm.live(), 2, "both places kept ready: {:?}", h.log.lock().unwrap());
    assert_eq!(slot.runner_vms(), 2);
    let starts = h.count("start ");

    slot.want(true);
    h.tick_for(5).await;
    assert_eq!(h.vm.live(), 1, "one idle VM stops within a tick, not after {IDLE_READY_SECS} s");
    h.tick_for(60).await;
    assert_eq!(h.count("start "), starts, "none starts in its place while the build holds it");
    assert_eq!(h.view().available, 1);

    slot.want(false);
    h.tick_for(30).await;
    assert_eq!(h.vm.live(), 2, "the place comes back once the build is done");
}

#[tokio::test(start_paused = true)]
async fn an_image_build_waits_for_a_running_job_and_its_place_is_not_refilled() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    // Another app's macOS VM holds the other place.
    h.vm.0.lock().unwrap().other = 1;
    let slot = build_slot(&mut h);
    h.sup.start().await;
    h.running().await;

    slot.want(true);
    h.tick_for(30).await;
    assert_eq!(h.view().slots[0].state, SlotState::Running, "a running job is never stopped for a build");
    assert_eq!(h.count("kill") + h.count("request_stop"), 0, "{:?}", h.log.lock().unwrap());

    h.vm.finish(0, Stopped::Guest);
    h.tick_for(60).await;
    assert_eq!(h.vm.live(), 0);
    assert_eq!(h.count("start "), 1, "the finished job's place goes to the build");

    slot.want(false);
    h.tick_for(30).await;
    assert_eq!(h.count("start "), 2);
}

#[tokio::test(start_paused = true)]
async fn a_build_vm_that_is_up_is_counted_once() {
    let mut h = harness(vec![record("r1", Priority::DoNotDisturb, 2)]);
    let slot = build_slot(&mut h);
    slot.want(true);
    h.sup.start().await;
    // The build wants a place and has no VM up: one place is left.
    h.tick_for(5).await;
    assert_eq!(h.view().available, 1);
    // Its VM is up, so the helper's count has it: still one place, not none.
    h.vm.0.lock().unwrap().other = 1;
    slot.build_vms.store(1, Ordering::SeqCst);
    h.tick_for(5).await;
    assert_eq!(h.view().available, 1);
}

#[tokio::test(start_paused = true)]
async fn our_linux_vms_take_no_macos_place() {
    let mut h = harness(vec![linux_record(2, 1)]);
    // Another app's macOS VM holds one place; our Linux VM must not be taken off it.
    h.vm.0.lock().unwrap().other = 1;
    linux_image(&h);
    h.prov.0.lock().unwrap().linux_queued = 1;
    h.sup.start().await;
    h.tick_for(30).await;
    assert_eq!(h.count("mint-linux"), 1);
    assert_eq!(h.view().available, 1);
}

#[tokio::test(start_paused = true)]
async fn the_build_reads_no_runner_vms_once_the_last_runner_is_gone() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    let slot = build_slot(&mut h);
    h.sup.start().await;
    h.tick_for(30).await;
    assert_eq!(slot.runner_vms(), 1);
    h.sup.set_records(vec![]);
    h.tick_for(60).await;
    assert_eq!(h.vm.live(), 0, "{:?}", h.log.lock().unwrap());
    assert_eq!(slot.runner_vms(), 0);
}

#[tokio::test(start_paused = true)]
async fn picker_presence_names_full_repos_and_counts_only_vms_that_could_take_a_job() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 2)]);
    h.sup.start().await;
    h.tick_for(5).await;
    let mut v = h.view();
    v.repos = vec!["app".into(), "other/lib".into()];
    let row = crate::runner::picker_row(&v);
    assert_eq!(row["label"], "nekko-cloud-mac");
    assert_eq!(row["repos"], json!(["acme/app", "other/lib"]));
    assert_eq!(row["free"]["macos"], json!(v.available), "nothing is running yet");
    // A running job holds its VM.
    h.running().await;
    let busy = h.view();
    let row = crate::runner::picker_row(&busy);
    assert_eq!(row["free"]["macos"], json!(busy.available - 1));
    // A gate holding the runner, or the runner switched off, offers nothing.
    let mut held = busy.clone();
    held.reasons = vec![Reason::UserActive];
    assert_eq!(crate::runner::picker_row(&held)["free"]["macos"], 0);
    held.reasons.clear();
    held.config.settings.enabled = false;
    assert_eq!(crate::runner::picker_row(&held)["free"]["macos"], 0);
}

#[test]
fn explicit_network_approval_requires_the_fresh_router_id_and_room() {
    let id = "gw:02:11:22:33:44:55";
    let other = "gw:02:aa:bb:cc:dd:ee";
    let mut settings = RunnerSettings { trusted_networks: vec![other.into()], ..Default::default() };
    assert!(super::super::approve_network(&mut settings, id, None).is_err());
    assert!(super::super::approve_network(&mut settings, id, Some(other)).is_err());
    assert_eq!(settings.trusted_networks, [other]);
    super::super::approve_network(&mut settings, id, Some(id)).unwrap();
    super::super::approve_network(&mut settings, id, Some(id)).unwrap();
    assert_eq!(settings.trusted_networks, [other, id]);
    assert!(settings.trusted_networks_only && settings.never_on_hotspot && !settings.allow_direct_with_vpn);
    settings.trusted_networks = (0..32).map(|n| format!("gw:02:00:00:00:00:{n:02x}")).collect();
    assert!(super::super::approve_network(&mut settings, id, Some(id)).is_err());
    assert_eq!(settings.trusted_networks.len(), 32);
}

#[test]
fn console_names_the_job_from_the_runners_first_line() {
    let dir = tempfile::tempdir().unwrap();
    let log = dir.path().join(CONSOLE_LOG);
    let name = |text: &str| {
        std::fs::write(&log, text).unwrap();
        console_job_name(&log)
    };

    // Before the guest wrote anything, and before the runner took a job.
    assert_eq!(console_job_name(&log), None);
    assert_eq!(
        name("2026-11-06T06:11:02Z starting the GitHub Actions runner\n2026-11-06 06:11:05Z: Listening for Jobs\n"),
        None
    );

    // A line still being written is not read.
    assert_eq!(name("2026-11-06 06:11:07Z: Running job: protocol-and-b"), None);
    assert_eq!(name("x\n2026-11-06 06:11:07Z: Running job: protocol-and-build\r\n"), Some("protocol-and-build".into()));

    // The job's own output comes later and cannot rename it.
    assert_eq!(name("2026-11-06 06:11:07Z: Running job: build\nstep: Running job: fake\n"), Some("build".into()));

    // Control characters are dropped and the name is bounded.
    let long = "j".repeat(CONSOLE_JOB_NAME_MAX + 50);
    assert_eq!(name("t: Running job: a\u{1b}[31mb\n"), Some("a[31mb".into()));
    assert_eq!(name(&format!("t: Running job: {long}\n")).map(|n| n.len()), Some(CONSOLE_JOB_NAME_MAX));
    assert_eq!(name("t: Running job:   \n"), None);
}

#[tokio::test(start_paused = true)]
async fn a_job_the_provider_has_not_found_is_named_from_the_console() {
    let mut h = harness(vec![record("r1", Priority::RunnerFirst, 1)]);
    h.prov.0.lock().unwrap().job = Some(Ok(None));
    h.running().await;
    h.status(RunnerStatus::Busy);
    let dir = h.dir.path().join("vms").join(&h.view().slots[0].vm);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(CONSOLE_LOG), "2026-11-06 06:11:07Z: Running job: build\n").unwrap();
    h.tick_for(20).await;
    let slot = h.view().slots[0].clone();
    assert_eq!((slot.job, slot.job_name.as_deref(), slot.lookup_error), (None, Some("build"), None));

    // A failed lookup says why.
    let refused = "GitHub refused the jobs (403: API rate limit exceeded)";
    h.prov.0.lock().unwrap().job = Some(Err(ProviderError::Other(refused.into())));
    h.tick_for(20).await;
    assert_eq!(h.view().slots[0].lookup_error.as_deref(), Some(refused));

    // Once found, the provider's job replaces both.
    h.prov.0.lock().unwrap().job = None;
    h.tick_for(20).await;
    let slot = h.view().slots[0].clone();
    assert_eq!((slot.job, slot.job_name, slot.lookup_error), (Some(job_ref()), None, None));
}

/// Real VMs and real jobs, each from a saved VM (from a normal boot while the screen is locked).
///
/// `NEKKO_VM_HELPER`: a signed `nekko-vm` with `runner-image/` beside it. `NEKKO_TEST_IMAGE`: a macOS
/// runner image, only ever cloned. `NEKKO_TEST_DIR`: an empty folder on the image's volume.
/// `NEKKO_TEST_MINT`: a shell command that registers a runner named `$1` and prints its id and its
/// JIT config on two lines. `NEKKO_TEST_JOBS`: how many jobs to wait for. `NEKKO_TEST_BUSY`: seconds
/// from the start during which the Mac counts as busy, such as `20-380,700-1000`.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "boots macOS VMs and runs jobs on GitHub"]
async fn real_jobs_run_in_a_restored_vm() {
    let env = |k: &str| std::env::var(k).unwrap_or_else(|_| panic!("{k}"));
    let helper = PathBuf::from(env("NEKKO_VM_HELPER"));
    let dir = PathBuf::from(env("NEKKO_TEST_DIR"));
    let jobs: usize = env("NEKKO_TEST_JOBS").parse().unwrap();
    let busy: Vec<(f64, f64)> = std::env::var("NEKKO_TEST_BUSY")
        .iter()
        .flat_map(|b| b.split(','))
        .map(|b| b.split_once('-').map(|(a, b)| (a.parse().unwrap(), b.parse().unwrap())).unwrap())
        .collect();
    let host = Arc::new(std::sync::RwLock::new(crate::runner::hostnets::try_current().unwrap()));
    let egress = crate::runner::egress::spawn_watch(&helper);
    while egress.read().unwrap().is_none() {
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    let vm = crate::runner::vm::HelperVm::new(helper, host, egress);
    assert!(vm.save_key().is_some());
    let log: Log = Arc::default();
    let sense = FakeSense(Arc::new(Mutex::new(quiet())), Arc::default());
    let mut h = harness(vec![]);
    let mut r = record("real", Priority::Balanced, 1);
    r.config.settings.memory_per_vm_mb = 5120;
    r.config.settings.cpus_per_vm = Some(8);
    r.image = Some(PathBuf::from(env("NEKKO_TEST_IMAGE")));
    h.prov.1 = log.clone();
    let mut sup = Supervisor::new(
        dir.clone(),
        sense.clone(),
        Ok(vm),
        h.prov.clone(),
        Box::new(FakeAwake(Arc::default())),
        "check".into(),
    );
    sup.set_records(vec![r]);
    let start = std::time::Instant::now();
    let (mut done, mut minted_for, mut seen) = (0, usize::MAX, String::new());
    let say = |what: &str| println!("{:7.1} {what}", start.elapsed().as_secs_f64());
    while done < jobs {
        // Each job waits for a saved VM.
        let has_saved = std::fs::read_dir(dir.join("saved")).is_ok_and(|d| d.count() > 0);
        if minted_for != done && has_saved {
            let out = std::process::Command::new("/bin/sh")
                .args(["-c", &env("NEKKO_TEST_MINT"), "sh", &format!("nekko-check-{}-{done}", std::process::id())])
                .output()
                .unwrap();
            let out = String::from_utf8(out.stdout).unwrap();
            let (id, jit) = out.trim().split_once('\n').expect("an id and a JIT config");
            let minted = Minted { runner_id: id.parse().unwrap(), seed_file: GITHUB_SEED, jit_config: jit.into() };
            let mut p = h.prov.0.lock().unwrap();
            p.mint = VecDeque::from([Ok(minted)]);
            (p.queued, p.status) = (1, RunnerStatus::Offline);
            minted_for = done;
            say(&format!("job {done} waits"));
        }
        let ioreg = std::process::Command::new("/usr/sbin/ioreg").args(["-n", "Root", "-d1"]).output().unwrap();
        {
            let mut m = sense.0.lock().unwrap();
            m.wall_secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs_f64();
            let at = start.elapsed().as_secs_f64();
            m.user_cpu_pct = if busy.iter().any(|(a, b)| (*a..*b).contains(&at)) { 90.0 } else { 5.0 };
            m.host.as_mut().unwrap().screen_locked =
                String::from_utf8_lossy(&ioreg.stdout).contains("\"IOConsoleLocked\" = Yes");
        }
        sup.tick().await;
        for s in sup.views().remove(0).slots {
            let console = std::fs::read_to_string(dir.join("vms").join(&s.vm).join(CONSOLE_LOG)).unwrap_or_default();
            if console.contains("Listening for Jobs") {
                let mut p = h.prov.0.lock().unwrap();
                (p.queued, p.status) = (0, RunnerStatus::Busy);
            }
            let now = format!("{} {:?} {:?}", s.vm, s.state, s.paused_why);
            if now != seen {
                say(&now);
                seen = now;
            }
        }
        let finished = std::fs::read_to_string(dir.join("audit.jsonl")).unwrap_or_default().lines().count();
        if finished > done {
            say(&format!("job {done} finished"));
            done = finished;
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    let audit = std::fs::read_to_string(dir.join("audit.jsonl")).unwrap();
    println!("{audit}");
    assert!(audit.lines().all(|l| l.contains("\"result\":\"finished\"")));
}
