//! What Nekko is running (`processes:list`) and stopping one of it
//! (`processes:stop`), for the Running monitor.
//!
//! Task Manager lists an agent's build as a bare `esbuild.exe`, with nothing
//! tying it to Nekko or to the chat that started it. The daemon knows both:
//! every process it starts is in its kill-on-close job object (Windows) or
//! found by [`procgroup::our_pids`] (Unix), and [`nekko_tools::owners`] holds
//! the chat, terminal, model or connector each root process was started for.
//! A process belongs to the nearest noted root above it; one whose parent has
//! exited keeps the owner it was last seen with.
//!
//! The answer also carries the app's own processes: the window (the desktop
//! app that started this daemon, and its helpers) and the service (this
//! daemon and what it runs for nobody in particular).
//!
//! A process whose parent has exited and that was never seen with an owner
//! (a Gradle daemon, whose client exits as the build ends, and the Kotlin
//! daemon under it) is traced by the chat its environment names
//! ([`owners::CHAT_ENV`]); a process under it takes its owner.
//!
//! Build daemons ([`crate::builds`]) carry what they are and how long they
//! have been idle; [`start_auto_stop`] ends the idle ones and
//! [`stop_build_daemons`] the rest when the daemon quits (issue #4243).
//!
//! Cost: one process table read (sysinfo) per call, shared by every window
//! for [`SHARE_FOR`], and command lines read only for Nekko's own processes.
//! Environments are read only for Nekko's processes whose parent has exited,
//! at most once per [`MARK_EVERY`] each. The window reads only while the
//! monitor is on screen; auto stop reads once a minute. Desktop and Local
//! Web UI only: no `processes:*` channel is in the phone's allowlist.

use crate::builds::{self, Build};
use crate::procgroup;
use crate::routes::Ctx;
use nekko_settings::SettingsStore;
use nekko_tools::owners::{self, Owner};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const CHANNELS: &[&str] = &["processes:list", "processes:stop"];

/// One read serves every window asking within this long.
const SHARE_FOR: Duration = Duration::from_millis(1500);
/// Command lines are cut to this many characters.
const COMMAND_MAX: usize = 400;
/// A root's process may have started this long before its note (the note
/// follows the spawn; clocks round to whole seconds).
const NOTE_SLACK_MS: u64 = 2000;
/// An orphan's environment is read again after this long: a Gradle daemon
/// takes on the environment of each build's client, so it names the chat
/// that built last.
const MARK_EVERY: Duration = Duration::from_secs(30);
/// A build daemon using less than this share of the machine (percent, all
/// cores) is idle. An idle Gradle or Kotlin daemon uses next to nothing.
const IDLE_CPU: f32 = 0.25;
/// How often auto stop looks for idle build daemons.
const AUTO_STOP_EVERY: Duration = Duration::from_secs(60);

/// Whether the daemon's parent is the desktop app, whose processes are the
/// window. The CLI, npx and Docker editions start it from something else.
static DESKTOP: AtomicBool = AtomicBool::new(false);

pub fn init(desktop: bool) {
    DESKTOP.store(desktop, Ordering::Relaxed);
}

/// One process as the snapshot holds it.
#[derive(Debug, Clone, PartialEq)]
pub struct Proc {
    pub pid: u32,
    pub parent: Option<u32>,
    pub name: String,
    /// Seconds since the epoch.
    pub start: u64,
    pub bytes: u64,
    /// Percent of the whole machine (all cores), as Task Manager shows it.
    pub cpu: f32,
    /// Percent of the GPU (Windows: of its busiest engine, as Task Manager shows it).
    pub gpu: f32,
    pub command: Option<String>,
    /// Seconds a build daemon has been idle; absent for every other process.
    pub idle: Option<u64>,
}

/// A process in the answer.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub pid: u32,
    pub name: String,
    pub bytes: u64,
    pub cpu: f32,
    #[serde(skip_serializing_if = "is_zero")]
    pub gpu: f32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    /// The process its owner was noted for (the chat's agent app, a model server).
    pub root: bool,
    /// The pid of the browser this process is part of (Chromium's renderers,
    /// GPU and network processes under its first process), when it is one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub browser: Option<u32>,
    /// What build daemon it is, when it is one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub build: Option<Build>,
    /// Seconds a build daemon has been idle (under [`IDLE_CPU`]).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub idle_secs: Option<u64>,
}

fn is_zero(n: &f32) -> bool {
    *n == 0.0
}

/// Several processes counted together.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Total {
    pub bytes: u64,
    pub cpu: f32,
    #[serde(skip_serializing_if = "is_zero")]
    pub gpu: f32,
    pub count: usize,
}

impl Total {
    fn add(&mut self, p: &Proc) {
        self.bytes += p.bytes;
        self.cpu += p.cpu;
        self.gpu += p.gpu;
        self.count += 1;
    }
}

/// Everything one owner runs.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Group {
    pub owner: Owner,
    /// What the root is, when its owner says (the chat's "Claude Code").
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
    #[serde(flatten)]
    pub total: Total,
    pub processes: Vec<Row>,
}

/// The daemon and the processes it runs for nobody in particular.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Service {
    #[serde(flatten)]
    pub total: Total,
    pub processes: Vec<Row>,
}

/// `processes:list`'s answer.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct View {
    /// The desktop window's processes; absent outside the desktop app.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window: Option<Total>,
    pub service: Service,
    /// Largest first.
    pub groups: Vec<Group>,
}

/// A root a caller knows of besides the noted ones (a model server, a
/// terminal), with when it started being that owner's.
pub type Root = (u32, Owner, u64);

/// Where a pid sits: the daemon's own tree, by owner. `marks` are the owners
/// orphans' environments name ([`owners::CHAT_ENV`]).
pub fn build(
    procs: &[Proc],
    me: u32,
    members: &HashSet<u32>,
    roots: &[Root],
    marks: &HashMap<u32, Owner>,
    sticky: &mut HashMap<(u32, u64), Owner>,
    desktop: bool,
) -> View {
    let by_pid: HashMap<u32, &Proc> = procs.iter().map(|p| (p.pid, p)).collect();
    // A parent link is trusted only when the parent is older: a pid Windows
    // reused after the real parent exited belongs to someone else.
    let parent_of =
        |p: &Proc| p.parent.and_then(|q| by_pid.get(&q).copied()).filter(|q| q.start <= p.start && q.pid != p.pid);
    let root_of = |pid: u32, start: u64| {
        roots.iter().filter(|(r, _, _)| *r == pid).find(|(_, _, at)| start.saturating_mul(1000) <= at + NOTE_SLACK_MS)
    };

    // A browser is its first process and every browser process under it.
    let browser_of = |p: &Proc| {
        if !is_browser(&p.name) {
            return None;
        }
        let mut top = p;
        let mut hops = 0;
        while let Some(q) = parent_of(top).filter(|q| is_browser(&q.name) && hops < 64) {
            top = q;
            hops += 1;
        }
        Some(top.pid)
    };

    let mut view = View::default();
    let mut groups: Vec<Group> = Vec::new();
    let mut seen: HashSet<(u32, u64)> = HashSet::new();
    // The owner each process already placed has: a parent comes before its
    // children (it is older), so a child whose root is out of reach (its
    // parent's parent exited) takes its parent's.
    let mut placed: HashMap<u32, Owner> = HashMap::new();
    let mut ordered: Vec<&Proc> = procs.iter().filter(|p| members.contains(&p.pid) || p.pid == me).collect();
    ordered.sort_by_key(|p| (p.start, p.pid));
    for p in ordered {
        let row = |root: bool| {
            let name = display_name(&p.name);
            let build = builds::recognize(&name, p.command.as_deref());
            Row {
                pid: p.pid,
                bytes: p.bytes,
                cpu: p.cpu,
                gpu: p.gpu,
                command: p.command.clone(),
                root,
                browser: browser_of(p),
                idle_secs: build.as_ref().and(p.idle),
                build,
                name,
            }
        };
        if p.pid == me {
            view.service.total.add(p);
            view.service.processes.push(row(false));
            continue;
        }
        // The nearest noted root at or above this process, below the daemon.
        let mut owner: Option<(Owner, bool)> = None;
        let mut at = Some(p);
        let mut hops = 0;
        while let Some(q) = at {
            if q.pid == me || hops > 64 {
                break;
            }
            if let Some((_, o, _)) = root_of(q.pid, q.start) {
                owner = Some((o.clone(), q.pid == p.pid));
                break;
            }
            if q.pid != p.pid
                && let Some(o) = placed.get(&q.pid)
            {
                owner = Some((o.clone(), false));
                break;
            }
            at = parent_of(q);
            hops += 1;
        }
        // Out of reach of any root: the chat its environment names, else the
        // owner it was last seen with.
        let key = (p.pid, p.start);
        let owner = match owner.or_else(|| marks.get(&p.pid).cloned().map(|o| (o, false))) {
            Some((o, root)) => {
                sticky.insert(key, o.clone());
                Some((o, root))
            }
            None => sticky.get(&key).cloned().map(|o| (o, false)),
        };
        if let Some((o, _)) = &owner {
            placed.insert(p.pid, o.clone());
        }
        seen.insert(key);
        match owner {
            Some((o, root)) => {
                let i = match groups.iter().position(|g| same_owner(&g.owner, &o)) {
                    Some(i) => i,
                    None => {
                        groups.push(Group {
                            owner: o.clone(),
                            app: None,
                            total: Total::default(),
                            processes: Vec::new(),
                        });
                        groups.len() - 1
                    }
                };
                let g = &mut groups[i];
                if let Owner::Chat { app: Some(app), .. } = &o
                    && root
                {
                    g.app.get_or_insert_with(|| app.clone());
                }
                g.total.add(p);
                g.processes.push(row(root));
            }
            None => {
                view.service.total.add(p);
                view.service.processes.push(row(false));
            }
        }
    }
    sticky.retain(|k, _| seen.contains(k));
    for g in &mut groups {
        g.processes.sort_by_key(|r| std::cmp::Reverse(r.bytes));
        // The group's owner is the chat; which app it ran is said once, beside it.
        if let Owner::Chat { app, .. } = &mut g.owner {
            *app = None;
        }
    }
    groups.sort_by_key(|g| std::cmp::Reverse(g.total.bytes));
    view.service.processes.sort_by_key(|r| std::cmp::Reverse(r.bytes));
    view.groups = groups;

    // The desktop app that started this daemon, and everything under it
    // that is not the daemon's.
    if desktop && let Some(app) = by_pid.get(&me).and_then(|d| parent_of(d)) {
        let mut window = Total::default();
        let mut frontier = vec![app.pid];
        let mut counted: HashSet<u32> = HashSet::new();
        while let Some(pid) = frontier.pop() {
            let Some(q) = by_pid.get(&pid) else { continue };
            if pid == me || members.contains(&pid) || !counted.insert(pid) {
                continue;
            }
            window.add(q);
            frontier.extend(procs.iter().filter(|c| c.parent == Some(pid) && c.start >= q.start).map(|c| c.pid));
        }
        view.window = Some(window);
    }
    view
}

/// Two notes for the same chat are one group, whichever app each named.
fn same_owner(a: &Owner, b: &Owner) -> bool {
    match (a, b) {
        (Owner::Chat { session_id: x, .. }, Owner::Chat { session_id: y, .. }) => x == y,
        _ => a == b,
    }
}

/// `esbuild.exe` reads as `esbuild`.
fn display_name(name: &str) -> String {
    let n = name.trim();
    n.strip_suffix(".exe").or_else(|| n.strip_suffix(".EXE")).unwrap_or(n).to_string()
}

/// A web browser's process: Chrome, Chromium (Playwright's too), Edge,
/// Brave, Firefox, a headless shell, and their helpers.
fn is_browser(name: &str) -> bool {
    const BROWSERS: &[&str] =
        &["chrome", "chromium", "headless_shell", "msedge", "microsoft edge", "google chrome", "brave", "firefox"];
    let n = display_name(name).to_ascii_lowercase();
    BROWSERS.iter().any(|b| n.starts_with(b))
}

/// The processes `pid` heads, children before parents, `pid` last.
pub fn tree_of(procs: &[Proc], pid: u32) -> Vec<u32> {
    let Some(head) = procs.iter().find(|p| p.pid == pid) else { return Vec::new() };
    let mut order = vec![head.pid];
    let mut i = 0;
    while i < order.len() {
        let (parent, start) = procs.iter().find(|p| p.pid == order[i]).map_or((0, 0), |p| (p.pid, p.start));
        for c in procs.iter().filter(|c| c.parent == Some(parent) && c.start >= start && c.pid != parent) {
            if !order.contains(&c.pid) {
                order.push(c.pid);
            }
        }
        i += 1;
    }
    order.reverse();
    order
}

/// What an orphan's environment names.
#[derive(Debug, Clone, PartialEq)]
enum Mark {
    Chat(String),
    Terminal(String),
}

/// The chat (or else the terminal) an environment names.
fn mark_of<S: AsRef<std::ffi::OsStr>>(env: &[S]) -> Option<Mark> {
    let value = |name: &str| {
        env.iter().find_map(|e| {
            let e = e.as_ref().to_string_lossy();
            let (k, v) = e.split_once('=')?;
            (k.eq_ignore_ascii_case(name) && !v.is_empty()).then(|| v.to_string())
        })
    };
    value(owners::CHAT_ENV).map(Mark::Chat).or_else(|| value(owners::TERMINAL_ENV).map(Mark::Terminal))
}

struct Sampler {
    sys: sysinfo::System,
    gpu: nekko_machine::procstats::GpuSampler,
    sticky: HashMap<(u32, u64), Owner>,
    /// Orphans' marks, with when each was read.
    marks: HashMap<(u32, u64), (Instant, Option<Mark>)>,
    /// When each build daemon was last busy, ms since the epoch.
    busy: HashMap<(u32, u64), u64>,
    last: Option<(Instant, Value)>,
}

impl Sampler {
    fn new() -> Self {
        Self {
            sys: sysinfo::System::new(),
            gpu: nekko_machine::procstats::GpuSampler::new(),
            sticky: HashMap::new(),
            marks: HashMap::new(),
            busy: HashMap::new(),
            last: None,
        }
    }
}

static SAMPLER: Mutex<Option<Sampler>> = Mutex::new(None);

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Read every process: parents, start times, memory and CPU, and the command
/// lines of `with_commands` (those not read before keep theirs).
fn read(sys: &mut sysinfo::System, with_commands: impl FnOnce(&[Proc]) -> Vec<u32>) -> Vec<Proc> {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, UpdateKind};
    sys.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().with_memory().with_cpu(),
    );
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get()) as f32;
    let to_procs = |sys: &sysinfo::System| -> Vec<Proc> {
        sys.processes()
            .values()
            .map(|p| Proc {
                pid: p.pid().as_u32(),
                parent: p.parent().map(|q| q.as_u32()),
                name: p.name().to_string_lossy().into_owned(),
                start: p.start_time(),
                bytes: p.memory(),
                cpu: p.cpu_usage() / cores,
                gpu: 0.0,
                command: None,
                idle: None,
            })
            .collect()
    };
    let mut procs = to_procs(sys);
    let wanted: Vec<Pid> = with_commands(&procs).into_iter().map(Pid::from_u32).collect();
    if !wanted.is_empty() {
        sys.refresh_processes_specifics(
            ProcessesToUpdate::Some(&wanted),
            false,
            ProcessRefreshKind::nothing().with_cmd(UpdateKind::OnlyIfNotSet),
        );
        for p in procs.iter_mut() {
            if let Some(sp) = sys.process(Pid::from_u32(p.pid)) {
                let cmd: Vec<String> = sp.cmd().iter().map(|a| a.to_string_lossy().into_owned()).collect();
                if !cmd.is_empty() {
                    let line = crate::logs::redact(&cmd.join(" "));
                    p.command = Some(line.chars().take(COMMAND_MAX).collect());
                }
            }
        }
    }
    procs
}

/// Nekko's processes: the job's members (Windows) or [`procgroup::our_pids`]
/// (Unix), and the daemon's descendants where neither answers.
fn members(procs: &[Proc], me: u32) -> HashSet<u32> {
    let mut set: HashSet<u32> = procgroup::our_pids().into_iter().collect();
    if set.is_empty() {
        let mut frontier = vec![me];
        while let Some(parent) = frontier.pop() {
            for p in procs.iter().filter(|p| p.parent == Some(parent)) {
                if set.insert(p.pid) {
                    frontier.push(p.pid);
                }
            }
        }
    }
    set.remove(&me);
    set
}

/// Nekko's own processes get the numbers sysinfo does not read: private
/// memory in place of the working set, so pages shared between processes
/// (the program image, shared libraries) are not counted once per process,
/// and GPU use.
fn measure(procs: &mut [Proc], me: u32, members: &HashSet<u32>, gpu: &mut nekko_machine::procstats::GpuSampler) {
    let mut ours: HashSet<u32> = members.clone();
    ours.insert(me);
    if let Some(app) = procs.iter().find(|p| p.pid == me).and_then(|p| p.parent) {
        ours.extend(tree_of(procs, app));
    }
    let private = nekko_machine::procstats::private_bytes(&ours);
    let used = gpu.sample();
    for p in procs.iter_mut().filter(|p| ours.contains(&p.pid)) {
        if let Some(&bytes) = private.get(&p.pid)
            && bytes > 0
        {
            p.bytes = bytes;
        }
        p.gpu = used.get(&p.pid).copied().unwrap_or(0.0);
    }
}

/// Every process, with command lines for Nekko's, and which are Nekko's:
/// [`members`], and (Unix) the build daemons that left the daemon's session
/// (a Gradle daemon calls `setsid`). Build daemons' idle times are brought
/// up to date.
fn snapshot(s: &mut Sampler, me: u32) -> (Vec<Proc>, HashSet<u32>) {
    let detached: HashSet<u32> = procgroup::detached_pids().into_iter().filter(|p| *p != me).collect();
    let mut base = HashSet::new();
    let mut procs = read(&mut s.sys, |procs| {
        base = members(procs, me);
        base.union(&detached).copied().collect()
    });
    let set = with_detached_builds(base, &detached, &procs);
    let now = nekko_js::now_ms();
    let mut live: HashSet<(u32, u64)> = HashSet::new();
    for p in procs.iter_mut().filter(|p| set.contains(&p.pid)) {
        if build_of(p).is_none() {
            continue;
        }
        let key = (p.pid, p.start);
        live.insert(key);
        let since = s.busy.entry(key).or_insert(now);
        if p.cpu >= IDLE_CPU {
            *since = now;
        }
        p.idle = Some(now.saturating_sub(*since) / 1000);
    }
    s.busy.retain(|k, _| live.contains(k));
    (procs, set)
}

/// Nekko's processes: `members`, and the build daemons among `detached`
/// (processes that left the daemon's session). A detached process already
/// among `members` (a terminal's shell, which a PTY puts in a session of its
/// own, where the daemon's descendants are its members) stays whatever it is.
fn with_detached_builds(mut members: HashSet<u32>, detached: &HashSet<u32>, procs: &[Proc]) -> HashSet<u32> {
    members.extend(procs.iter().filter(|p| detached.contains(&p.pid) && build_of(p).is_some()).map(|p| p.pid));
    members
}

/// What macOS runs a VM in, cut to the 31 characters a process name may hold.
const VM_PROCESS: &str = "com.apple.Virtualization.Virtua";
/// How soon after its `nekko-vm run` a VM's process starts, in seconds.
const VM_START_WITHIN: u64 = 10;

/// `members`, and the processes their VMs run in. launchd starts those, not
/// the helper, so a VM is told by starting right after a `nekko-vm run`.
/// shortcut: another app's VM started in the same seconds can be taken for
/// ours, use the responsible pid if macOS ever makes it public.
fn with_vms(mut members: HashSet<u32>, procs: &[Proc]) -> HashSet<u32> {
    let runs = |p: &Proc| p.name == "nekko-vm" && p.command.as_deref().is_some_and(|c| c.contains("nekko-vm run "));
    let mut helpers: Vec<&Proc> = procs.iter().filter(|p| members.contains(&p.pid) && runs(p)).collect();
    helpers.sort_by_key(|p| (p.start, p.pid));
    for h in helpers {
        let vm = procs
            .iter()
            .filter(|p| p.name.starts_with(VM_PROCESS) && !members.contains(&p.pid))
            .filter(|p| (h.start..=h.start + VM_START_WITHIN).contains(&p.start))
            .min_by_key(|p| (p.start, p.pid));
        members.extend(vm.map(|p| p.pid));
    }
    members
}

fn build_of(p: &Proc) -> Option<Build> {
    builds::recognize(&display_name(&p.name), p.command.as_deref())
}

/// The marks of Nekko's orphans (processes whose parent has exited), each
/// environment read at most once per [`MARK_EVERY`].
fn orphan_marks(s: &mut Sampler, procs: &[Proc], members: &HashSet<u32>) -> HashMap<u32, Mark> {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, UpdateKind};
    let by_pid: HashMap<u32, &Proc> = procs.iter().map(|p| (p.pid, p)).collect();
    // A parent younger than the child is a reused pid: the real one is gone.
    let orphan = |p: &Proc| p.parent.and_then(|q| by_pid.get(&q)).is_none_or(|q| q.start > p.start);
    let want: HashSet<(u32, u64)> =
        procs.iter().filter(|p| members.contains(&p.pid) && orphan(p)).map(|p| (p.pid, p.start)).collect();
    let stale: Vec<(u32, u64)> =
        want.iter().copied().filter(|k| s.marks.get(k).is_none_or(|(at, _)| at.elapsed() >= MARK_EVERY)).collect();
    if !stale.is_empty() {
        let pids: Vec<Pid> = stale.iter().map(|(p, _)| Pid::from_u32(*p)).collect();
        s.sys.refresh_processes_specifics(
            ProcessesToUpdate::Some(&pids),
            false,
            ProcessRefreshKind::nothing().with_environ(UpdateKind::Always),
        );
        for key in stale {
            let mark = s.sys.process(Pid::from_u32(key.0)).and_then(|sp| mark_of(sp.environ()));
            s.marks.insert(key, (Instant::now(), mark));
        }
    }
    s.marks.retain(|k, _| want.contains(k));
    s.marks.iter().filter_map(|((pid, _), (_, m))| m.clone().map(|m| (*pid, m))).collect()
}

fn list(extra: Vec<Root>, terminals: HashMap<String, Owner>) -> Value {
    let mut guard = lock(&SAMPLER);
    if let Some((at, value)) = guard.as_ref().and_then(|s| s.last.clone())
        && at.elapsed() < SHARE_FOR
    {
        return value;
    }
    let sampler = guard.get_or_insert_with(Sampler::new);
    let me = std::process::id();
    let (mut procs, member_set) = snapshot(sampler, me);
    // Only listed: `processes:stop` and auto stop never see a VM as ours to end.
    let member_set = with_vms(member_set, &procs);
    measure(&mut procs, me, &member_set, &mut sampler.gpu);
    let marks: HashMap<u32, Owner> = orphan_marks(sampler, &procs, &member_set)
        .into_iter()
        .filter_map(|(pid, m)| {
            let owner = match m {
                Mark::Chat(session_id) => Owner::Chat { session_id, app: None },
                Mark::Terminal(id) => terminals.get(&id)?.clone(),
            };
            Some((pid, owner))
        })
        .collect();
    let alive: HashMap<u32, u64> = procs.iter().map(|p| (p.pid, p.start)).collect();
    owners::prune(|pid, at| alive.get(&pid).is_some_and(|start| start.saturating_mul(1000) <= at + NOTE_SLACK_MS));
    let mut roots = owners::roots();
    roots.extend(extra);
    let view = build(&procs, me, &member_set, &roots, &marks, &mut sampler.sticky, DESKTOP.load(Ordering::Relaxed));
    let value = json!({ "at": nekko_js::now_ms(), "view": view });
    sampler.last = Some((Instant::now(), value.clone()));
    value
}

/// End `pid` and everything under it, children first. Unix gets SIGTERM and
/// a moment before SIGKILL. Returns how many were ended.
fn end_tree(sys: &sysinfo::System, procs: &[Proc], pid: u32) -> usize {
    let tree = tree_of(procs, pid);
    let find = |p: u32| sys.process(sysinfo::Pid::from_u32(p));
    #[cfg(unix)]
    {
        for p in &tree {
            if let Some(proc_) = find(*p) {
                proc_.kill_with(sysinfo::Signal::Term);
            }
        }
        std::thread::sleep(Duration::from_millis(1200));
    }
    let mut stopped = 0;
    for p in &tree {
        if let Some(proc_) = find(*p)
            && proc_.kill()
        {
            stopped += 1;
        }
    }
    stopped
}

/// End `pid` and everything under it, if it is one of Nekko's processes and
/// not the daemon.
fn stop(pid: u32) -> Result<Value, String> {
    let me = std::process::id();
    let mut guard = lock(&SAMPLER);
    let sampler = guard.get_or_insert_with(Sampler::new);
    let (procs, members) = snapshot(sampler, me);
    if pid == me || !members.contains(&pid) {
        return Err("That process is not one Nekko started.".into());
    }
    let stopped = end_tree(&sampler.sys, &procs, pid);
    sampler.last = None;
    Ok(json!({ "ok": true, "stopped": stopped }))
}

/// The build daemons to end: those `pick` takes among Nekko's, none while a
/// build client runs when `spare_builds` (its daemons are working however
/// idle they look), and none under another one picked (ending that ends them).
fn pick_builds(
    procs: &[Proc],
    members: &HashSet<u32>,
    spare_builds: bool,
    pick: impl Fn(&Proc, &Build) -> bool,
) -> Vec<(u32, String)> {
    let ours: Vec<&Proc> = procs.iter().filter(|p| members.contains(&p.pid)).collect();
    if spare_builds && ours.iter().any(|p| builds::is_build_client(p.command.as_deref())) {
        return Vec::new();
    }
    let picked: Vec<(u32, String)> = ours
        .iter()
        .filter_map(|p| {
            let b = build_of(p)?;
            (b.stoppable && pick(p, &b)).then_some((p.pid, b.label))
        })
        .collect();
    let under: HashSet<u32> =
        picked.iter().flat_map(|(pid, _)| tree_of(procs, *pid).into_iter().filter(move |p| p != pid)).collect();
    picked.into_iter().filter(|(pid, _)| !under.contains(pid)).collect()
}

/// Build daemons idle for at least `minutes`.
pub(crate) fn idle_builds(procs: &[Proc], members: &HashSet<u32>, minutes: u64) -> Vec<(u32, String)> {
    pick_builds(procs, members, true, |p, _| p.idle.is_some_and(|s| s >= minutes * 60))
}

/// One auto stop pass: refresh idle times and end what has been idle `minutes`.
fn auto_stop_tick(minutes: Option<u64>) -> usize {
    let me = std::process::id();
    let mut guard = lock(&SAMPLER);
    let sampler = guard.get_or_insert_with(Sampler::new);
    // Read even when auto stop is off, so idle times stay current for the monitor.
    let (procs, members) = snapshot(sampler, me);
    let Some(minutes) = minutes else { return 0 };
    let mut ended = 0;
    for (pid, label) in idle_builds(&procs, &members, minutes) {
        let n = end_tree(&sampler.sys, &procs, pid);
        eprintln!("nekkod: stopped the idle {label} (pid {pid}) after {minutes} min, {n} process(es)");
        ended += n;
    }
    if ended > 0 {
        sampler.last = None;
    }
    ended
}

/// Once a minute: end the build daemons idle longer than `buildAutoStopMinutes`
/// (15 by default, 0 for never).
pub fn start_auto_stop(settings: Arc<SettingsStore>) {
    // The integration test looks more often than once a minute.
    let every = std::env::var("NEKKO_BUILD_AUTO_STOP_EVERY_MS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .filter(|ms| *ms >= 100)
        .map_or(AUTO_STOP_EVERY, Duration::from_millis);
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(every).await;
            let minutes = builds::auto_stop_minutes(settings.shared().get("buildAutoStopMinutes"));
            let _ = tokio::task::spawn_blocking(move || auto_stop_tick(minutes)).await;
        }
    });
}

/// On a graceful shutdown (main.rs): end every build daemon agents started.
/// On Windows the job object would end them anyway; on macOS and Linux a
/// Gradle daemon left the daemon's session and would outlive it.
pub fn stop_build_daemons() -> usize {
    let me = std::process::id();
    let mut guard = lock(&SAMPLER);
    let sampler = guard.get_or_insert_with(Sampler::new);
    let (procs, members) = snapshot(sampler, me);
    let mut ended = 0;
    for (pid, label) in pick_builds(&procs, &members, false, |_, _| true) {
        ended += end_tree(&sampler.sys, &procs, pid);
        eprintln!("nekkod: stopped {label} (pid {pid}) on quit");
    }
    ended
}

/// The roots the daemon's services know of without a note: model servers,
/// and terminals (a chat's or the user's); and each terminal's owner by its
/// id, for what its environment names ([`owners::TERMINAL_ENV`]).
fn extra_roots(ctx: &Ctx) -> (Vec<Root>, HashMap<String, Owner>) {
    let now = nekko_js::now_ms();
    let mut roots: Vec<Root> =
        ctx.engine.supervisor.list().into_iter().map(|c| (c.pid, Owner::Model { model_id: c.model_id }, now)).collect();
    let mut terminals = HashMap::new();
    for t in ctx.terminals.list() {
        let owner = match t.session_id {
            Some(session_id) => Owner::Chat { session_id, app: None },
            None => Owner::Terminal { id: t.id.clone(), name: t.title },
        };
        if let Some(pid) = t.pid {
            roots.push((pid, owner.clone(), now));
        }
        terminals.insert(t.id, owner);
    }
    (roots, terminals)
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    match channel {
        "processes:list" => {
            let (extra, terminals) = extra_roots(ctx);
            tokio::task::spawn_blocking(move || list(extra, terminals)).await.map_err(|e| e.to_string())
        }
        "processes:stop" => {
            let pid = args
                .first()
                .and_then(|a| a.get("pid").or(Some(a)))
                .and_then(Value::as_u64)
                .ok_or("processes:stop needs a pid")?;
            let pid = u32::try_from(pid).map_err(|_| "processes:stop needs a pid".to_string())?;
            tokio::task::spawn_blocking(move || stop(pid)).await.map_err(|e| e.to_string())?
        }
        other => Err(format!("{other} is not a processes channel")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(pid: u32, parent: u32, name: &str, start: u64, mb: u64) -> Proc {
        Proc {
            pid,
            parent: Some(parent),
            name: name.into(),
            start,
            bytes: mb << 20,
            cpu: 1.0,
            gpu: 0.0,
            command: None,
            idle: None,
        }
    }

    const GRADLE: &str =
        "java -cp gradle-daemon-main-9.8.1.jar org.gradle.launcher.daemon.bootstrap.GradleDaemon 9.8.1";
    const KOTLIN: &str = "java -cp kotlin-daemon.jar org.jetbrains.kotlin.daemon.KotlinCompileDaemon";
    const CLIENT: &str = "java -classpath gradle-wrapper.jar org.gradle.wrapper.GradleWrapperMain assembleDebug";

    fn with(mut p: Proc, command: &str, idle: Option<u64>) -> Proc {
        p.command = Some(command.into());
        p.idle = idle;
        p
    }

    /// An agent's Android build after it ended: the shell and the Gradle
    /// client exited (pid 50 is gone), leaving the Gradle daemon and the
    /// Kotlin daemon it started, and an adb server whose client exited.
    fn android_leftovers() -> Vec<Proc> {
        let mut procs = tree();
        procs.push(with(p(51, 50, "java.exe", 500, 1711), GRADLE, Some(1200)));
        procs.push(with(p(52, 51, "java.exe", 501, 2336), KOTLIN, Some(1200)));
        procs.push(p(53, 52, "conhost.exe", 502, 1));
        procs.push(with(p(54, 49, "adb.exe", 503, 2), "adb -L tcp:5037 fork-server server", Some(1200)));
        procs
    }

    fn chat(id: &str, app: Option<&str>) -> Owner {
        Owner::Chat { session_id: id.into(), app: app.map(str::to_string) }
    }

    /// The tree seen on Windows: the app, the daemon, a Claude Code chat whose
    /// shell ran a script that started esbuild, a model server, the relay.
    fn tree() -> Vec<Proc> {
        vec![
            p(10, 1, "Nekko Agent.exe", 100, 170),
            p(11, 10, "Nekko Agent.exe", 101, 1500), // renderer
            p(20, 10, "nekkod.exe", 102, 440),
            p(21, 20, "Nekko Agent.exe", 103, 58), // relay: the service's
            p(30, 20, "cmd.exe", 200, 4),          // Claude Code's shim
            p(31, 30, "claude.exe", 201, 300),
            p(32, 31, "bash.exe", 300, 8),
            p(33, 32, "node.exe", 301, 90),
            p(34, 33, "esbuild.exe", 302, 688),
            p(40, 20, "llama-server.exe", 400, 900),
            p(99, 1, "Slack.exe", 50, 400),
        ]
    }

    fn members_of(procs: &[Proc]) -> HashSet<u32> {
        procs.iter().map(|p| p.pid).filter(|p| ![10, 11, 20, 99].contains(p)).collect()
    }

    #[test]
    fn processes_belong_to_the_nearest_noted_root() {
        let procs = tree();
        let roots = vec![
            (30, chat("c1", Some("Claude Code")), 200_500),
            (40, Owner::Model { model_id: "qwen".into() }, 400_000),
        ];
        let view = build(&procs, 20, &members_of(&procs), &roots, &HashMap::new(), &mut HashMap::new(), true);
        let g = &view.groups;
        assert_eq!(g.len(), 2);
        assert_eq!(g[0].owner, Owner::Chat { session_id: "c1".into(), app: None });
        assert_eq!(g[0].app.as_deref(), Some("Claude Code"));
        assert_eq!(g[0].total.count, 5);
        assert_eq!(g[0].processes[0].name, "esbuild", "largest first, .exe dropped");
        assert!(g[0].processes.iter().find(|r| r.pid == 30).unwrap().root);
        assert_eq!(g[1].owner, Owner::Model { model_id: "qwen".into() });
        // The daemon and the relay, which nobody noted, are the service.
        let service: Vec<u32> = view.service.processes.iter().map(|r| r.pid).collect();
        assert_eq!(service, vec![20, 21]);
        // The window: the app and its renderer, never the daemon's tree, never Slack.
        assert_eq!(view.window, Some(Total { bytes: (170 + 1500) << 20, cpu: 2.0, gpu: 0.0, count: 2 }));
    }

    #[test]
    fn a_recycled_pid_is_not_the_root_it_was_noted_for() {
        let procs = tree();
        // Noted for pid 40 long before llama-server (started at 400 s) existed.
        let roots = vec![(40, chat("old", None), 10_000)];
        let view = build(&procs, 20, &members_of(&procs), &roots, &HashMap::new(), &mut HashMap::new(), false);
        assert!(view.groups.is_empty());
        assert!(view.window.is_none(), "no window outside the desktop app");
    }

    #[test]
    fn an_orphan_keeps_the_owner_it_was_seen_with() {
        let mut procs = tree();
        let roots = vec![(30, chat("c1", None), 200_500)];
        let mut sticky = HashMap::new();
        build(&procs, 20, &members_of(&procs), &roots, &HashMap::new(), &mut sticky, false);
        // The shell and node exit; esbuild's parent is gone and its pid 33 reused by an unrelated, younger process.
        procs.retain(|p| p.pid != 32 && p.pid != 33);
        procs.push(p(33, 1, "notepad.exe", 900, 10));
        let mut members = members_of(&procs);
        members.remove(&33);
        let view = build(&procs, 20, &members, &roots, &HashMap::new(), &mut sticky, false);
        let c1 = view
            .groups
            .iter()
            .find(|g| matches!(&g.owner, Owner::Chat { session_id, .. } if session_id == "c1"))
            .unwrap();
        assert!(c1.processes.iter().any(|r| r.pid == 34), "esbuild is still c1's");
    }

    #[test]
    fn a_browser_is_its_first_process_and_its_helpers() {
        let mut procs = tree();
        procs.push(p(35, 33, "chrome.exe", 303, 120)); // Playwright's Chromium, started by node
        procs.push(p(36, 35, "chrome.exe", 304, 200)); // its renderer
        procs.push(p(37, 35, "chrome_crashpad_handler.exe", 304, 2));
        procs.push(p(38, 33, "git.exe", 305, 6));
        let roots = vec![(30, chat("c1", Some("Claude Code")), 200_500)];
        let view = build(&procs, 20, &members_of(&procs), &roots, &HashMap::new(), &mut HashMap::new(), false);
        let rows = &view.groups[0].processes;
        let browser = |pid: u32| rows.iter().find(|r| r.pid == pid).unwrap().browser;
        assert_eq!(browser(35), Some(35));
        assert_eq!(browser(36), Some(35));
        assert_eq!(browser(37), Some(35));
        assert_eq!(browser(38), None);
        assert_eq!(browser(33), None, "node is not part of the browser it started");
    }

    #[test]
    fn a_tree_ends_children_first() {
        let procs = tree();
        assert_eq!(tree_of(&procs, 31), vec![34, 33, 32, 31]);
        assert!(tree_of(&procs, 12345).is_empty());
    }

    #[test]
    fn the_answer_is_what_the_window_reads() {
        let procs = tree();
        let roots = vec![(30, chat("c1", Some("Claude Code")), 200_500)];
        let view = build(&procs, 20, &members_of(&procs), &roots, &HashMap::new(), &mut HashMap::new(), true);
        let v = serde_json::to_value(&view).unwrap();
        assert_eq!(v["groups"][0]["owner"], json!({ "kind": "chat", "sessionId": "c1" }));
        assert_eq!(v["groups"][0]["app"], "Claude Code");
        assert_eq!(v["groups"][0]["count"], 5);
        assert!(v["groups"][0]["processes"][0]["bytes"].is_u64());
        assert_eq!(v["service"]["count"], 3, "the daemon, the relay and the model server nobody noted");
        assert_eq!(v["window"]["count"], 2);
    }

    fn group_of(view: &View, pid: u32) -> Option<&Owner> {
        view.groups.iter().find(|g| g.processes.iter().any(|r| r.pid == pid)).map(|g| &g.owner)
    }

    #[test]
    fn an_orphaned_build_daemon_is_the_chat_its_environment_names_and_takes_what_it_started() {
        let procs = android_leftovers();
        let roots = vec![(30, chat("c1", Some("Claude Code")), 200_500)];
        // Before #4243 the Kotlin daemon, under a Gradle daemon nobody noted, counted as the service.
        let marks = HashMap::from([(51, chat("c2", None)), (54, chat("c2", None))]);
        let view = build(&procs, 20, &members_of(&procs), &roots, &marks, &mut HashMap::new(), false);
        let c2 = Owner::Chat { session_id: "c2".into(), app: None };
        assert_eq!(group_of(&view, 51), Some(&c2), "the Gradle daemon");
        assert_eq!(group_of(&view, 52), Some(&c2), "the Kotlin daemon under it, with no mark of its own");
        assert_eq!(group_of(&view, 53), Some(&c2), "and what the Kotlin daemon runs");
        assert_eq!(group_of(&view, 54), Some(&c2), "the adb server");
        assert!(view.service.processes.iter().all(|r| ![51, 52, 53, 54].contains(&r.pid)));
    }

    #[test]
    fn a_child_takes_its_parents_remembered_owner() {
        let procs = android_leftovers();
        // The Gradle daemon was seen while its client still ran under chat c1.
        let mut sticky = HashMap::from([((51, 500), chat("c1", None))]);
        let view = build(&procs, 20, &members_of(&procs), &[], &HashMap::new(), &mut sticky, false);
        let c1 = Owner::Chat { session_id: "c1".into(), app: None };
        assert_eq!(group_of(&view, 52), Some(&c1));
        assert_eq!(sticky.get(&(52, 501)), Some(&c1), "remembered in its own right too");
    }

    #[test]
    fn build_daemons_say_what_they_are_and_how_long_they_have_been_idle() {
        let procs = android_leftovers();
        let marks = HashMap::from([(51, chat("c2", None))]);
        let view = build(&procs, 20, &members_of(&procs), &[], &marks, &mut HashMap::new(), false);
        let rows: Vec<&Row> = view.groups.iter().flat_map(|g| &g.processes).collect();
        let row = |pid: u32| *rows.iter().find(|r| r.pid == pid).unwrap();
        assert_eq!(row(51).build.as_ref().map(|b| b.label.as_str()), Some("Gradle daemon 9.8.1"));
        assert_eq!(row(51).idle_secs, Some(1200));
        assert_eq!(row(53).build, None);
        assert_eq!(row(53).idle_secs, None, "only build daemons carry an idle time");
        let v = serde_json::to_value(row(52)).unwrap();
        assert_eq!(
            v["build"],
            json!({ "family": "android", "tool": "kotlin", "label": "Kotlin compile daemon", "stoppable": true })
        );
        assert_eq!(v["idleSecs"], 1200);
    }

    #[test]
    fn auto_stop_ends_idle_daemons_once_never_the_adb_server_nor_during_a_build() {
        let mut procs = android_leftovers();
        let members = members_of(&procs);
        // The Kotlin daemon is under the Gradle daemon: ending that ends it.
        assert_eq!(idle_builds(&procs, &members, 15), vec![(51, "Gradle daemon 9.8.1".to_string())]);
        assert!(idle_builds(&procs, &members, 30).is_empty(), "20 minutes idle is not 30");
        // The Gradle daemon worked a minute ago; the Kotlin daemon did not.
        procs.iter_mut().find(|p| p.pid == 51).unwrap().idle = Some(60);
        assert_eq!(idle_builds(&procs, &members, 15), vec![(52, "Kotlin compile daemon".to_string())]);
        // A build in progress: nothing is idle, however it looks.
        procs.push(with(p(60, 32, "java.exe", 600, 80), CLIENT, None));
        let members = members_of(&procs);
        assert!(idle_builds(&procs, &members, 15).is_empty());
        // Quitting ends them anyway.
        let all = pick_builds(&procs, &members, false, |_, _| true);
        assert_eq!(all.iter().map(|(p, _)| *p).collect::<Vec<_>>(), vec![51]);
    }

    #[test]
    fn only_build_daemons_join_from_outside_the_daemons_session_and_members_stay() {
        let procs = android_leftovers();
        // 51 and 52 left the session (a Gradle daemon calls setsid); so did 39, a
        // terminal's shell (a PTY gives it a session), already a member; 99 is not Nekko's.
        let mut shell = p(39, 20, "zsh", 450, 6);
        shell.command = Some("/bin/zsh -l".into());
        let procs: Vec<Proc> = procs.into_iter().chain([shell]).collect();
        let members: HashSet<u32> = [30, 31, 39].into();
        let detached: HashSet<u32> = [39, 51, 52, 99].into();
        let mut got: Vec<u32> = with_detached_builds(members, &detached, &procs).into_iter().collect();
        got.sort_unstable();
        assert_eq!(got, vec![30, 31, 39, 51, 52]);
    }

    #[test]
    fn a_vm_is_ours_when_it_starts_right_after_our_helper() {
        let vm = "com.apple.Virtualization.VirtualMachine";
        let mut procs = tree();
        procs.push(with(p(60, 20, "nekko-vm", 500, 8), "/x/nekko-vm host", None));
        procs.push(p(61, 1, vm, 501, 4000)); // another app's: only `host` had started
        procs.push(with(p(62, 20, "nekko-vm", 535, 22), "/x/nekko-vm run --bundle /b", None));
        procs.push(p(63, 1, "com.apple.Virtualization.Virtua", 535, 5120)); // the name as macOS cuts it
        procs.push(p(64, 1, "com.apple.Virtualization.AppleVirtualPlatformIdentity", 535, 5));
        procs.push(p(65, 1, vm, 536, 2000)); // one helper runs one VM
        let ours = with_vms([20, 60, 62].into(), &procs);
        assert_eq!(ours, HashSet::from([20, 60, 62, 63]));

        // Its memory is in the total, with the daemon's own processes.
        let view = build(&procs, 20, &ours, &[], &HashMap::new(), &mut HashMap::new(), false);
        assert!(view.service.processes.iter().any(|r| r.pid == 63 && r.bytes == 5120 << 20));
        assert!(view.service.total.bytes >= 5120 << 20);
    }

    #[test]
    fn a_mark_is_the_chat_else_the_terminal_its_environment_names() {
        let env = |vars: &[&str]| mark_of(&vars.iter().map(std::ffi::OsString::from).collect::<Vec<_>>());
        assert_eq!(env(&["PATH=/bin", "NEKKO_CHAT_ID=s_1"]), Some(Mark::Chat("s_1".into())));
        assert_eq!(env(&["Nekko_Chat_Id=s_2"]), Some(Mark::Chat("s_2".into())), "Windows names ignore case");
        assert_eq!(env(&["NEKKO_TERMINAL_ID=t_1"]), Some(Mark::Terminal("t_1".into())));
        assert_eq!(env(&["NEKKO_TERMINAL_ID=t_1", "NEKKO_CHAT_ID=s_3"]), Some(Mark::Chat("s_3".into())));
        assert_eq!(env(&["NEKKO_CHAT_ID=", "HOME=/x"]), None);
    }

    #[test]
    fn this_process_is_read_with_a_start_time() {
        let mut sys = sysinfo::System::new();
        let me = std::process::id();
        let procs = read(&mut sys, |_| vec![me]);
        let mine = procs.iter().find(|p| p.pid == me).expect("own process");
        assert!(mine.start > 0 && mine.bytes > 0);
        assert!(mine.command.is_some(), "own command line is read");
    }
}
