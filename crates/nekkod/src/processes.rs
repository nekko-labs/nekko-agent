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
//! Cost: one process table read (sysinfo) per call, shared by every window
//! for [`SHARE_FOR`], and command lines read only for Nekko's own processes.
//! The window reads only while the monitor is on screen. Desktop and Local
//! Web UI only: no `processes:*` channel is in the phone's allowlist.

use crate::procgroup;
use crate::routes::Ctx;
use nekko_tools::owners::{self, Owner};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

pub const CHANNELS: &[&str] = &["processes:list", "processes:stop"];

/// One read serves every window asking within this long.
const SHARE_FOR: Duration = Duration::from_millis(1500);
/// Command lines are cut to this many characters.
const COMMAND_MAX: usize = 400;
/// A root's process may have started this long before its note (the note
/// follows the spawn; clocks round to whole seconds).
const NOTE_SLACK_MS: u64 = 2000;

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
    /// Percent of the busiest GPU engine, as Task Manager's GPU column shows it.
    pub gpu: f32,
    pub command: Option<String>,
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

/// Where a pid sits: the daemon's own tree, by owner.
pub fn build(
    procs: &[Proc],
    me: u32,
    members: &HashSet<u32>,
    roots: &[Root],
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
    let mut ordered: Vec<&Proc> = procs.iter().filter(|p| members.contains(&p.pid) || p.pid == me).collect();
    ordered.sort_by_key(|p| (p.start, p.pid));
    for p in ordered {
        let row = |root: bool| Row {
            pid: p.pid,
            name: display_name(&p.name),
            bytes: p.bytes,
            cpu: p.cpu,
            gpu: p.gpu,
            command: p.command.clone(),
            root,
            browser: browser_of(p),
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
            at = parent_of(q);
            hops += 1;
        }
        let key = (p.pid, p.start);
        let owner = match owner {
            Some((o, root)) => {
                sticky.insert(key, o.clone());
                Some((o, root))
            }
            None => sticky.get(&key).cloned().map(|o| (o, false)),
        };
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

struct Sampler {
    sys: sysinfo::System,
    gpu: nekko_machine::procstats::GpuSampler,
    sticky: HashMap<(u32, u64), Owner>,
    last: Option<(Instant, Value)>,
}

impl Sampler {
    fn new() -> Self {
        Self {
            sys: sysinfo::System::new(),
            gpu: nekko_machine::procstats::GpuSampler::new(),
            sticky: HashMap::new(),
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

fn list(extra: Vec<Root>) -> Value {
    let mut guard = lock(&SAMPLER);
    if let Some((at, value)) = guard.as_ref().and_then(|s| s.last.clone())
        && at.elapsed() < SHARE_FOR
    {
        return value;
    }
    let sampler = guard.get_or_insert_with(Sampler::new);
    let me = std::process::id();
    let mut member_set = HashSet::new();
    let mut procs = read(&mut sampler.sys, |procs| {
        member_set = members(procs, me);
        member_set.iter().copied().collect()
    });
    measure(&mut procs, me, &member_set, &mut sampler.gpu);
    let alive: HashMap<u32, u64> = procs.iter().map(|p| (p.pid, p.start)).collect();
    owners::prune(|pid, at| alive.get(&pid).is_some_and(|start| start.saturating_mul(1000) <= at + NOTE_SLACK_MS));
    let mut roots = owners::roots();
    roots.extend(extra);
    let view = build(&procs, me, &member_set, &roots, &mut sampler.sticky, DESKTOP.load(Ordering::Relaxed));
    let value = json!({ "at": nekko_js::now_ms(), "view": view });
    sampler.last = Some((Instant::now(), value.clone()));
    value
}

/// End `pid` and everything under it, if it is one of Nekko's processes and
/// not the daemon. Unix gets SIGTERM and a moment before SIGKILL.
fn stop(pid: u32) -> Result<Value, String> {
    let me = std::process::id();
    let mut guard = lock(&SAMPLER);
    let sampler = guard.get_or_insert_with(Sampler::new);
    let procs = read(&mut sampler.sys, |_| Vec::new());
    if pid == me || !members(&procs, me).contains(&pid) {
        return Err("That process is not one Nekko started.".into());
    }
    let tree = tree_of(&procs, pid);
    let sys = &sampler.sys;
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
    sampler.last = None;
    Ok(json!({ "ok": true, "stopped": stopped }))
}

/// The roots the daemon's services know of without a note: model servers,
/// and terminals (a chat's or the user's).
fn extra_roots(ctx: &Ctx) -> Vec<Root> {
    let now = nekko_js::now_ms();
    let mut roots: Vec<Root> =
        ctx.engine.supervisor.list().into_iter().map(|c| (c.pid, Owner::Model { model_id: c.model_id }, now)).collect();
    for t in ctx.terminals.list() {
        let Some(pid) = t.pid else { continue };
        let owner = match t.session_id {
            Some(session_id) => Owner::Chat { session_id, app: None },
            None => Owner::Terminal { id: t.id, name: t.title },
        };
        roots.push((pid, owner, now));
    }
    roots
}

pub async fn route(ctx: &Ctx, channel: &str, args: &[Value]) -> Result<Value, String> {
    match channel {
        "processes:list" => {
            let extra = extra_roots(ctx);
            tokio::task::spawn_blocking(move || list(extra)).await.map_err(|e| e.to_string())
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
        Proc { pid, parent: Some(parent), name: name.into(), start, bytes: mb << 20, cpu: 1.0, gpu: 0.0, command: None }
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
        let view = build(&procs, 20, &members_of(&procs), &roots, &mut HashMap::new(), true);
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
        let view = build(&procs, 20, &members_of(&procs), &roots, &mut HashMap::new(), false);
        assert!(view.groups.is_empty());
        assert!(view.window.is_none(), "no window outside the desktop app");
    }

    #[test]
    fn an_orphan_keeps_the_owner_it_was_seen_with() {
        let mut procs = tree();
        let roots = vec![(30, chat("c1", None), 200_500)];
        let mut sticky = HashMap::new();
        build(&procs, 20, &members_of(&procs), &roots, &mut sticky, false);
        // The shell and node exit; esbuild's parent is gone and its pid 33 reused by an unrelated, younger process.
        procs.retain(|p| p.pid != 32 && p.pid != 33);
        procs.push(p(33, 1, "notepad.exe", 900, 10));
        let mut members = members_of(&procs);
        members.remove(&33);
        let view = build(&procs, 20, &members, &roots, &mut sticky, false);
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
        let view = build(&procs, 20, &members_of(&procs), &roots, &mut HashMap::new(), false);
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
        let view = build(&procs, 20, &members_of(&procs), &roots, &mut HashMap::new(), true);
        let v = serde_json::to_value(&view).unwrap();
        assert_eq!(v["groups"][0]["owner"], json!({ "kind": "chat", "sessionId": "c1" }));
        assert_eq!(v["groups"][0]["app"], "Claude Code");
        assert_eq!(v["groups"][0]["count"], 5);
        assert!(v["groups"][0]["processes"][0]["bytes"].is_u64());
        assert_eq!(v["service"]["count"], 3, "the daemon, the relay and the model server nobody noted");
        assert_eq!(v["window"]["count"], 2);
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
