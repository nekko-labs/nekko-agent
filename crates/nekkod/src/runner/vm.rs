//! Job VMs through the `nekko-vm` helper: cloning the golden bundle, the
//! read-only seed image that carries a job's JIT config, running a VM with
//! the userspace NAT (`net.rs`) as its only network, and reaping what a
//! crash or a sleep left under `vms/`.

use super::egress::Egress;
use super::guest_disk::{BOOT_SCRIPT, detach_leftovers, overwrite_in_place, with_data_volume};
use super::lan;
use super::net::{self, NetConfig};
use nekko_runner::HostNets;
use serde_json::Value;
use sha2::Digest as _;
use std::ffi::OsString;
use std::future::Future;
use std::io;
use std::net::{SocketAddr, TcpListener};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, RwLock};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, BufReader, Lines};
use tokio::process::{Child, ChildStdout};
use tokio::sync::{mpsc, oneshot};

/// Beside a job VM's bundle: what the guest wrote to its serial console (`nekko-vm run --console`).
pub const CONSOLE_LOG: &str = "console.log";

/// One VM run: the clone to boot, the job's seed image and, for a job, the raw
/// stats disk its guest writes usage samples to.
#[derive(Debug, Clone, PartialEq)]
pub struct RunSpec {
    pub bundle: PathBuf,
    pub cpus: u8,
    pub memory_mb: u32,
    pub seed: PathBuf,
    pub stats: Option<PathBuf>,
    pub memory: Memory,
}

/// Where a VM's memory comes from and goes.
#[derive(Debug, Clone, Default, PartialEq)]
pub enum Memory {
    /// A normal boot.
    #[default]
    Boot,
    /// A normal boot that [`Halt::Save`] ends by writing the memory here.
    SaveTo(PathBuf),
    /// Starts from a memory file `SaveTo` wrote. The bundle must be a copy of the one it was
    /// saved with, made by [`Vm::copy_saved`].
    Restore(PathBuf),
}

/// One image-build VM (decision 0038): never a job. The only way to give a VM a
/// path in from the host, through [`HelperVm::start_build`].
#[derive(Debug)]
pub struct BuildSpec {
    pub bundle: PathBuf,
    pub cpus: u8,
    pub memory_mb: u32,
    /// The admin to create at first boot, and the file holding its password
    /// (the helper deletes it). macOS 27 hosts and guests only.
    pub first_boot: Option<(String, PathBuf)>,
    /// Forwarded to the guest's port 22.
    pub ssh_port_listener: TcpListener,
}

/// A job VM's network: the filtered NAT and nothing else (decision 0022).
pub fn job_net_config(dns_upstream: Vec<SocketAddr>) -> NetConfig {
    NetConfig { dns_upstream, ..Default::default() }
}

/// The `*.app` around `xcode-select -p`; `None` for the Command Line Tools.
pub fn xcode_source(developer_dir: &str) -> Option<PathBuf> {
    Path::new(developer_dir.trim()).ancestors().find(|p| p.extension().is_some_and(|e| e == "app")).map(PathBuf::from)
}

/// The `tar -s` value that lands `app` as `Xcode.app`, for a beta or a renamed
/// Xcode; `None` when it already has that name. `provision.sh` and every
/// workflow expect `/Applications/Xcode.app`.
pub fn tar_rename_arg(app: &Path) -> Option<String> {
    let name = app.file_name()?.to_str()?;
    if name == "Xcode.app" {
        return None;
    }
    let mut escaped = String::new();
    for c in name.chars() {
        if r".[]*^$\/".contains(c) {
            escaped.push('\\');
        }
        escaped.push(c);
    }
    Some(format!("/^{escaped}/Xcode.app/"))
}

/// Why a VM stopped: the helper's `reason`. A helper that exits without a
/// `stopped` line is `Error`.
#[derive(Debug, Clone, PartialEq)]
pub enum Stopped {
    Guest,
    Signal,
    /// Its memory is written; the bundle is as the guest left it.
    Saved,
    Error(String),
}

/// What the supervisor asks of a running VM.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Halt {
    /// SIGTERM: the helper asks the guest to shut down; SIGKILL after the grace.
    Term,
    Kill,
    /// SIGUSR1: write the memory to [`Memory::SaveTo`]'s file and exit.
    Save,
    /// SIGUSR2 and SIGCONT, for a [`Memory::SaveTo`] VM: hold it still, using no CPU, and let it go on.
    Pause,
    Resume,
}

/// A running VM. `done` resolves only after the helper is reaped and its NAT
/// has ended, so a clone may be deleted once it does. Dropping the handle
/// kills the VM.
pub struct RunHandle {
    pub done: oneshot::Receiver<Stopped>,
    stop: mpsc::UnboundedSender<Halt>,
}

impl RunHandle {
    pub fn new(done: oneshot::Receiver<Stopped>, stop: mpsc::UnboundedSender<Halt>) -> Self {
        Self { done, stop }
    }

    /// SIGTERM now, SIGKILL after the driver's stop grace.
    pub fn request_stop(&self) {
        let _ = self.stop.send(Halt::Term);
    }

    pub fn kill(&self) {
        let _ = self.stop.send(Halt::Kill);
    }

    pub fn save(&self) {
        let _ = self.stop.send(Halt::Save);
    }

    pub fn pause(&self, on: bool) {
        let _ = self.stop.send(if on { Halt::Pause } else { Halt::Resume });
    }
}

/// The seed file a GitHub runner reads (the encoded JIT config).
pub const GITHUB_SEED: &str = "jit-config";
/// The seed file a GitLab runner reads (its `config.toml`).
pub const GITLAB_SEED: &str = "gitlab-runner.toml";

/// A seed file name is one plain name: nothing that walks out of the seed folder.
fn seed_name_ok(file: &str) -> bool {
    (1..=64).contains(&file.len())
        && file.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'.' || b == b'-')
        && file != "."
        && file != ".."
}

/// The size of the raw disk a VM to be saved boots with, and of each job's seed that takes its
/// place: a restored VM must find the disk it was saved with. A header block, a block of random
/// bytes, then the seed file (`nekko-runner-boot.sh` reads both).
const RAW_SEED_BYTES: usize = 18 * 4096;
const RAW_SEED_FILE_MAX: usize = 16 * 4096;
/// The line the guest logs once it is warm and waiting (`nekko-runner-boot.sh`).
pub const READY_TO_SAVE: &str = " ready to be saved\n";

/// The disk that tells a guest it is to be saved.
pub fn write_wait_disk(path: &Path) -> Result<(), String> {
    let mut b = b"NEKKOWAIT1\n".to_vec();
    b.resize(RAW_SEED_BYTES, 0);
    write_private(path, &b)
}

/// A job's seed for a restored VM, with the time and fresh random bytes: the guest's clock and
/// random state are both those of the save.
pub fn write_raw_seed(path: &Path, file: &str, contents: &str, unix_secs: u64) -> Result<(), String> {
    if !seed_name_ok(file) || contents.is_empty() || contents.len() > RAW_SEED_FILE_MAX {
        return Err(format!("{file:?} cannot be a seed file"));
    }
    let mut b = format!("NEKKOSEED1 {file} {} {unix_secs}\n", contents.len()).into_bytes();
    b.resize(RAW_SEED_BYTES, 0);
    getrandom::fill(&mut b[4096..4096 + 256]).map_err(|e| format!("cannot make random bytes: {e}"))?;
    b[8192..8192 + contents.len()].copy_from_slice(contents.as_bytes());
    write_private(path, &b)
}

fn write_private(path: &Path, bytes: &[u8]) -> Result<(), String> {
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .and_then(|mut f| io::Write::write_all(&mut f, bytes))
        .map_err(|e| format!("cannot write {}: {e}", path.display()))
}

/// The VM backend the supervisor drives; tests swap in a fake.
pub trait Vm: Send + Sync + 'static {
    /// What a saved VM depends on besides its image and size: it is only good while this stays the
    /// same. `None` when this driver cannot save VMs.
    fn save_key(&self) -> Option<String>;
    /// Gives a clone of an image this version's boot script, which knows how to be saved.
    fn prepare_to_save(&self, bundle: &Path) -> impl Future<Output = Result<(), String>> + Send;
    /// [`Self::clone_bundle`] for a saved VM's bundle, keeping the network address it was saved with.
    fn copy_saved(&self, from: &Path, to: &Path) -> impl Future<Output = Result<(), String>> + Send;
    fn clone_bundle(&self, from: &Path, to: &Path) -> impl Future<Output = Result<(), String>> + Send;
    /// A read-only image at `path` holding only `file` with `contents`.
    fn write_seed(&self, path: &Path, file: &str, contents: &str) -> impl Future<Output = Result<(), String>> + Send;
    fn start(&self, spec: RunSpec) -> impl Future<Output = Result<RunHandle, String>> + Send;
    /// macOS guests running on this Mac, any app's: what Apple's cap of two counts.
    fn count_macos_vms(&self) -> impl Future<Output = Result<u8, String>> + Send;
}

/// The real backend: the `nekko-vm` helper.
pub struct HelperVm {
    pub helper: PathBuf,
    pub host: Arc<RwLock<HostNets>>,
    pub egress: Arc<RwLock<Option<Egress>>>,
    /// SIGTERM to SIGKILL (30 s; the helper itself gives the guest 20 s).
    pub stop_grace: Duration,
    /// From spawning the helper to its `started` line (60 s).
    pub start_timeout: Duration,
    /// Limits on the one-shot calls, so a wedged helper or tool never stalls
    /// the supervisor's tick: `clone` 120 s, the seed's `hdiutil` 30 s,
    /// `count-vms` 10 s, `scutil --dns` 10 s.
    pub clone_timeout: Duration,
    pub seed_timeout: Duration,
    pub count_timeout: Duration,
    pub scutil_timeout: Duration,
    /// VMs this driver has up, from spawning the helper until it is reaped.
    pub live: Arc<AtomicU8>,
    save_key: Option<String>,
}

/// The guest's boot script, staged beside the helper.
fn boot_script(helper: &Path) -> PathBuf {
    helper.with_file_name("runner-image").join(BOOT_SCRIPT.0)
}

/// macOS refuses a file saved by another build of it, and a VM saved with another boot script may
/// not speak this one's seed. `None` before macOS 14, which cannot save VMs.
fn save_key(helper: &Path) -> Option<String> {
    let sw_vers = |flag| {
        let out = std::process::Command::new("/usr/bin/sw_vers").arg(flag).output().ok()?;
        Some(String::from_utf8_lossy(&out.stdout).trim().to_owned())
    };
    if super::updates::os_major(&sw_vers("-productVersion")?) < 14 {
        return None;
    }
    let build = sw_vers("-buildVersion")?;
    let script = std::fs::read(boot_script(helper)).ok()?;
    Some(format!("{build} {:x}", sha2::Sha256::digest(&script)))
}

/// One VM up on a [`HelperVm`], counted in its `live` until dropped.
pub(super) struct Live(Arc<AtomicU8>);

impl Live {
    pub(super) fn up(count: &Arc<AtomicU8>) -> Self {
        count.fetch_add(1, Ordering::SeqCst);
        Self(count.clone())
    }
}

impl Drop for Live {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

impl HelperVm {
    /// The driver with the production limits.
    pub fn new(helper: PathBuf, host: Arc<RwLock<HostNets>>, egress: Arc<RwLock<Option<Egress>>>) -> Self {
        Self {
            save_key: save_key(&helper),
            helper,
            host,
            egress,
            stop_grace: Duration::from_secs(30),
            start_timeout: Duration::from_secs(60),
            clone_timeout: Duration::from_secs(120),
            seed_timeout: Duration::from_secs(30),
            count_timeout: Duration::from_secs(10),
            scutil_timeout: Duration::from_secs(10),
            live: Arc::default(),
        }
    }

    /// `helper <args>` within `limit`, its stdout as one JSON value.
    pub(super) async fn call(&self, args: &[&std::ffi::OsStr], limit: Duration) -> Result<Value, String> {
        let mut cmd = tokio::process::Command::new(&self.helper);
        cmd.args(args);
        let out = output_within(cmd, limit, "nekko-vm").await?;
        let text = String::from_utf8_lossy(&out.stdout);
        serde_json::from_str(text.trim()).map_err(|_| format!("nekko-vm said: {}", text.trim()))
    }

    /// An image-build VM, with `spec`'s listener forwarded to the guest's SSH.
    /// Inherent on purpose: code generic over [`Vm`], which is all job code, cannot reach it.
    pub async fn start_build(&self, spec: BuildSpec) -> Result<RunHandle, String> {
        let mut args = run_args(&spec.bundle, spec.cpus, spec.memory_mb);
        if let Some((user, password_file)) = spec.first_boot {
            args.extend([
                "--first-boot-user".into(),
                user.into(),
                "--first-boot-password-file".into(),
                password_file.into(),
            ]);
        }
        let cfg = NetConfig {
            dns_upstream: self.dns().await?,
            forward: Some((spec.ssh_port_listener, 22)),
            ..Default::default()
        };
        self.boot(args, cfg).await
    }

    /// The resolvers for the NAT, read for the physical interface.
    async fn dns(&self) -> Result<Vec<SocketAddr>, String> {
        let physical = self.egress.read().ok().and_then(|e| e.as_ref()?.physical.as_ref().map(|p| p.1));
        let index = physical.ok_or("no physical network interface; the job VM would have no network")?;
        // Unreadable resolvers fall back to FALLBACK_DNS, so a failure here is not fatal.
        let mut scutil = tokio::process::Command::new("scutil");
        scutil.arg("--dns");
        let scutil = output_within(scutil, self.scutil_timeout, "scutil")
            .await
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
            .unwrap_or_default();
        let host = self.host.read().map_err(|_| "the host networks are unreadable")?;
        Ok(lan::dns_upstreams(&scutil, index, &host))
    }

    /// Spawns `nekko-vm <args>` with the NAT on fd 3 and waits for `started`.
    /// Everything fallible happens before the helper exists, so no early
    /// return leaves a VM running.
    async fn boot(&self, args: Vec<OsString>, cfg: NetConfig) -> Result<RunHandle, String> {
        let err = |e: io::Error| format!("cannot make the VM's network socket: {e}");
        let (vm_end, nat_end) = std::os::unix::net::UnixDatagram::pair().map_err(err)?;
        net::widen_buffers(&vm_end).map_err(err)?;
        nat_end.set_nonblocking(true).map_err(err)?;
        let nat_end = tokio::net::UnixDatagram::from_std(nat_end).map_err(err)?;

        let vm_fd = vm_end.as_raw_fd();
        let mut cmd = std::process::Command::new(&self.helper);
        cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
        // SAFETY: only async-signal-safe calls between fork and exec.
        unsafe {
            cmd.pre_exec(move || {
                // dup2 clears close-on-exec on the copy; if the fd is already 3, clear it by hand.
                let rc = if vm_fd == 3 { libc::fcntl(3, libc::F_SETFD, 0) } else { libc::dup2(vm_fd, 3) };
                if rc < 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
            });
        }
        let mut cmd = tokio::process::Command::from(cmd);
        cmd.kill_on_drop(true);
        let mut child = spawn_retrying_busy(&mut cmd).await.map_err(|e| format!("cannot run nekko-vm: {e}"))?;
        // Counted from here: the VM may be up before its `started` line.
        let live = Live::up(&self.live);
        drop(vm_end);
        let Some(out) = child.stdout.take() else {
            let _ = child.kill().await;
            return Err("nekko-vm has no output".into());
        };
        let mut lines = BufReader::new(out).lines();
        let started = tokio::time::timeout(self.start_timeout, async {
            while let Ok(Some(line)) = lines.next_line().await {
                match event(&line) {
                    Some(Event::Started) => return Ok(()),
                    Some(Event::Stopped(why)) => return Err(format!("the VM did not start: {why:?}")),
                    None => {}
                }
            }
            Err("nekko-vm exited before the VM started".to_owned())
        })
        .await
        .unwrap_or_else(|_| Err(format!("the VM did not start within {} s", self.start_timeout.as_secs())));
        if let Err(e) = started {
            let _ = child.kill().await;
            return Err(e);
        }

        let (done_tx, done_rx) = oneshot::channel();
        let (stop_tx, stop_rx) = mpsc::unbounded_channel();
        let nat = net::serve(nat_end, self.host.clone(), self.egress.clone(), cfg);
        let grace = self.stop_grace;
        tokio::spawn(async move {
            let (tx, rx) = oneshot::channel();
            supervise(child, lines, nat, stop_rx, grace, tx).await;
            // Uncounted before `done` fires, so whoever awaits it sees the VM gone.
            drop(live);
            if let Ok(why) = rx.await {
                let _ = done_tx.send(why);
            }
        });
        Ok(RunHandle::new(done_rx, stop_tx))
    }
}

/// `nekko-vm run`'s common flags. fd 3 is the NAT socket `HelperVm::boot` hands over.
fn run_args(bundle: &Path, cpus: u8, memory_mb: u32) -> Vec<OsString> {
    let mut args: Vec<OsString> = vec!["run".into(), "--bundle".into(), bundle.into()];
    args.extend(["--cpus".into(), cpus.to_string().into(), "--memory-mb".into(), memory_mb.to_string().into()]);
    args.extend(["--net-fd".into(), "3".into()]);
    args
}

/// Spawn `cmd`, retrying a few times when exec fails with ETXTBSY.
///
/// On Linux, exec of a file fails with ETXTBSY while any process holds it open for writing. A
/// helper that was written moments ago (an install, or a test fixture) can be held that way by a
/// child that another thread forked between our `open` and `close`: the child keeps the writable
/// descriptor until its own exec closes it. The window is microseconds, so a short bounded retry
/// on this one error is exact; every other error, and the last ETXTBSY, is returned as is.
pub(super) async fn spawn_retrying_busy(cmd: &mut tokio::process::Command) -> io::Result<Child> {
    const TRIES: u32 = 20;
    let mut tries = 1;
    loop {
        match cmd.spawn() {
            Err(e) if e.raw_os_error() == Some(libc::ETXTBSY) && tries < TRIES => {
                tries += 1;
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            r => return r,
        }
    }
}

/// Runs `cmd` to completion within `limit`. On a timeout the child is killed
/// and reaped before the error returns, so nothing is left running.
pub(super) async fn output_within(
    mut cmd: tokio::process::Command,
    limit: Duration,
    what: &str,
) -> Result<std::process::Output, String> {
    use tokio::io::AsyncReadExt;
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    let mut child = spawn_retrying_busy(&mut cmd).await.map_err(|e| format!("cannot run {what}: {e}"))?;
    let (mut out, mut err) = (child.stdout.take(), child.stderr.take());
    let run = async {
        let (mut o, mut e) = (vec![], vec![]);
        let read_o = async {
            if let Some(p) = &mut out {
                let _ = p.read_to_end(&mut o).await;
            }
        };
        let read_e = async {
            if let Some(p) = &mut err {
                let _ = p.read_to_end(&mut e).await;
            }
        };
        let (status, (), ()) = tokio::join!(child.wait(), read_o, read_e);
        status.map(|status| std::process::Output { status, stdout: o, stderr: e })
    };
    match tokio::time::timeout(limit, run).await {
        Ok(r) => r.map_err(|e| format!("{what} failed: {e}")),
        Err(_) => {
            let _ = child.kill().await;
            Err(format!("{what} did not finish within {} s", limit.as_secs_f32()))
        }
    }
}

impl HelperVm {
    async fn clone_to(&self, from: &Path, to: &Path, keep_mac: bool) -> Result<(), String> {
        // An existing target is never ours to touch: refuse before the helper runs.
        if std::fs::symlink_metadata(to).is_ok() {
            return Err(format!("{} already exists", to.display()));
        }
        let mut args = vec!["clone".as_ref(), "--from".as_ref(), from.as_os_str(), "--to".as_ref(), to.as_os_str()];
        if keep_mac {
            args.push("--keep-mac".as_ref());
        }
        let r =
            self.call(&args, self.clone_timeout).await.and_then(|v| match (v["ok"].as_bool(), v["error"].as_str()) {
                (Some(true), _) => Ok(()),
                (_, Some(e)) => Err(e.to_owned()),
                _ => Err(format!("nekko-vm clone said: {v}")),
            });
        // `to` was absent, and vm ids are unique to this daemon, so anything there now is this
        // call's partial clone (a helper killed mid-clone leaves one).
        if r.is_err() {
            match std::fs::symlink_metadata(to) {
                Ok(m) if m.is_dir() => drop(std::fs::remove_dir_all(to)),
                Ok(_) => drop(std::fs::remove_file(to)),
                Err(_) => {}
            }
        }
        r
    }
}

impl Vm for HelperVm {
    fn save_key(&self) -> Option<String> {
        self.save_key.clone()
    }

    async fn prepare_to_save(&self, bundle: &Path) -> Result<(), String> {
        let script =
            std::fs::read(boot_script(&self.helper)).map_err(|e| format!("cannot read the boot script: {e}"))?;
        let mounts = bundle.with_file_name("mnt");
        with_data_volume(&mounts, bundle, |root| {
            let at = root.join(BOOT_SCRIPT.1);
            if !at.is_file() {
                return Err("this image has no Nekko boot script".to_owned());
            }
            overwrite_in_place(&at, &script).map_err(|e| format!("cannot write the boot script: {e}"))
        })
        .await?
    }

    async fn copy_saved(&self, from: &Path, to: &Path) -> Result<(), String> {
        self.clone_to(from, to, true).await
    }

    async fn clone_bundle(&self, from: &Path, to: &Path) -> Result<(), String> {
        self.clone_to(from, to, false).await
    }

    async fn write_seed(&self, path: &Path, file: &str, contents: &str) -> Result<(), String> {
        if !seed_name_ok(file) {
            return Err(format!("{file:?} is not a seed file name"));
        }
        let parent = path.parent().ok_or("the seed path has no folder")?;
        let nonce: u64 = rand_u64();
        let dir = parent.join(format!(".seed-{nonce:016x}"));
        // 0700 and created here, never reused: the config is a credential until the runner registers.
        std::fs::DirBuilder::new().mode(0o700).create(&dir).map_err(|e| format!("cannot make the seed folder: {e}"))?;
        let r = async {
            std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(dir.join(file))
                .and_then(|mut f| io::Write::write_all(&mut f, contents.as_bytes()))
                .map_err(|e| format!("cannot write the runner config: {e}"))?;
            let mut cmd = tokio::process::Command::new("hdiutil");
            cmd.args(["makehybrid", "-iso", "-joliet", "-default-volume-name", "NEKKOSEED", "-o"]).arg(path).arg(&dir);
            let out = output_within(cmd, self.seed_timeout, "hdiutil").await?;
            if out.status.success() {
                // makehybrid honours the umask; the image holds the credential.
                std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
                    .map_err(|e| format!("cannot make the seed image private: {e}"))
            } else {
                Err(format!("hdiutil makehybrid failed: {}", String::from_utf8_lossy(&out.stderr).trim()))
            }
        }
        .await;
        let _ = std::fs::remove_dir_all(&dir);
        r
    }

    async fn start(&self, spec: RunSpec) -> Result<RunHandle, String> {
        let mut args = run_args(&spec.bundle, spec.cpus, spec.memory_mb);
        let console = spec.bundle.with_file_name(CONSOLE_LOG);
        args.extend(["--seed".into(), spec.seed.into(), "--console".into(), console.into()]);
        if let Some(stats) = spec.stats {
            args.extend(["--stats".into(), stats.into()]);
        }
        match spec.memory {
            Memory::Boot => {}
            Memory::SaveTo(to) => args.extend(["--save-to".into(), to.into()]),
            Memory::Restore(from) => args.extend(["--restore".into(), from.into()]),
        }
        self.boot(args, job_net_config(self.dns().await?)).await
    }

    async fn count_macos_vms(&self) -> Result<u8, String> {
        let v = self.call(&["count-vms".as_ref()], self.count_timeout).await?;
        // A helper from before `macos` counts every VM, Linux ones too.
        let n = v["macos"].as_u64().or_else(|| v["count"].as_u64());
        n.and_then(|n| u8::try_from(n).ok()).ok_or_else(|| format!("nekko-vm count-vms said: {v}"))
    }
}

enum Event {
    Started,
    Stopped(Stopped),
}

/// One line of `nekko-vm run`.
fn event(line: &str) -> Option<Event> {
    let v: Value = serde_json::from_str(line).ok()?;
    match v["event"].as_str()? {
        "started" => Some(Event::Started),
        "stopped" => Some(Event::Stopped(match v["reason"].as_str() {
            Some("guest") => Stopped::Guest,
            Some("signal") => Stopped::Signal,
            Some("saved") => Stopped::Saved,
            _ => Stopped::Error(v["detail"].as_str().unwrap_or("").to_owned()),
        })),
        _ => None,
    }
}

/// Runs the NAT beside the helper until the helper is reaped, handling stop
/// requests; then ends the NAT and reports why the VM stopped.
async fn supervise(
    mut child: Child,
    mut lines: Lines<BufReader<ChildStdout>>,
    nat: impl Future<Output = io::Result<()>>,
    mut stop: mpsc::UnboundedReceiver<Halt>,
    grace: Duration,
    done: oneshot::Sender<Stopped>,
) {
    let pid = child.id().map(|p| p as libc::pid_t);
    // Boxed, not pinned on the stack, so it can be dropped before `done` fires.
    let mut nat = Box::pin(nat);
    let (mut why, mut killed, mut nat_ended, mut out_open) = (None, false, false, true);
    let mut deadline: Option<tokio::time::Instant> = None;
    let mut nat_failed: Option<String> = None;
    loop {
        tokio::select! {
            _ = child.wait() => break,
            line = lines.next_line(), if out_open => match line {
                Ok(Some(l)) => if let Some(Event::Stopped(s)) = event(&l) { why = Some(s) },
                _ => out_open = false,
            },
            // The NAT stays up through SIGTERM's grace: closing it would pull the guest's plug.
            r = &mut nat, if !nat_ended => {
                nat_ended = true;
                // A VM with no network would hang its job to the max job time: stop it now.
                if let Err(e) = r {
                    eprintln!("nekkod: a job VM's network failed, stopping the VM: {e}");
                    nat_failed = Some(format!("the VM's network failed: {e}"));
                    killed = true;
                    let _ = child.start_kill();
                }
            }
            h = stop.recv(), if !killed => match h {
                Some(Halt::Term) if deadline.is_none() => {
                    if let Some(pid) = pid {
                        // SAFETY: signalling our own child, which is not reaped yet.
                        unsafe { libc::kill(pid, libc::SIGTERM) };
                    }
                    deadline = Some(tokio::time::Instant::now() + grace);
                }
                Some(Halt::Term) => {}
                Some(h @ (Halt::Save | Halt::Pause | Halt::Resume)) => if let Some(pid) = pid {
                    let signal = match h {
                        Halt::Pause => libc::SIGUSR2,
                        Halt::Resume => libc::SIGCONT,
                        _ => libc::SIGUSR1,
                    };
                    // SAFETY: signalling our own child, which is not reaped yet.
                    unsafe { libc::kill(pid, signal) };
                },
                // A dropped handle can never stop the VM, so it is killed now.
                Some(Halt::Kill) | None => { killed = true; let _ = child.start_kill(); }
            },
            _ = tokio::time::sleep_until(deadline.unwrap_or_else(tokio::time::Instant::now)), if deadline.is_some() && !killed => {
                killed = true;
                let _ = child.start_kill();
            }
        }
    }
    // A `stopped` line still in the pipe; bounded, as a stray grandchild could hold it open.
    let _ = tokio::time::timeout(Duration::from_millis(500), async {
        while out_open && let Ok(Some(l)) = lines.next_line().await {
            if let Some(Event::Stopped(s)) = event(&l) {
                why = Some(s);
            }
        }
    })
    .await;
    // The helper is reaped; dropping the NAT here ends it before `done` fires.
    drop(nat);
    let why = nat_failed.map(Stopped::Error).or(why).unwrap_or_else(|| {
        Stopped::Error(if killed { "killed".into() } else { "nekko-vm exited without a reason".into() })
    });
    let _ = done.send(why);
}

/// Removes every entry under `vms_dir`, keeping the folder itself; symlinks
/// are removed, never followed. A missing folder has nothing to reap.
pub async fn reap(vms_dir: &Path) -> io::Result<u32> {
    let dir = vms_dir.to_path_buf();
    // A quit while a boot script was being written leaves the disk mounted under its VM's folder.
    for e in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
        detach_leftovers(&e.path().join("mnt")).await;
    }
    tokio::task::spawn_blocking(move || {
        match std::fs::symlink_metadata(&dir) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(0),
            Err(e) => return Err(e),
            Ok(m) if !m.is_dir() => return Err(io::Error::other(format!("{} is not a folder", dir.display()))),
            Ok(_) => {}
        }
        let (mut removed, mut failed) = (0, None);
        for entry in std::fs::read_dir(&dir)? {
            let r = entry.and_then(|e| {
                let path = e.path();
                // file_type does not follow symlinks; remove_dir_all does not follow them inside either.
                if e.file_type()?.is_dir() { std::fs::remove_dir_all(path) } else { std::fs::remove_file(path) }
            });
            match r {
                Ok(()) => removed += 1,
                Err(e) => failed = Some(e),
            }
        }
        failed.map_or(Ok(removed), Err)
    })
    .await
    .map_err(io::Error::other)?
}

pub(super) fn rand_u64() -> u64 {
    let mut b = [0u8; 8];
    let _ = getrandom::fill(&mut b);
    u64::from_le_bytes(b)
}

#[cfg(test)]
#[path = "vm_tests.rs"]
mod tests;
