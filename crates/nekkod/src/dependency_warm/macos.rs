//! Restrict every child (including the cache server) to the fixed tools,
//! approved sources, owned writes and, when enabled, exactly one Unix socket.

use super::{Cache, Policy, Purpose, Request, State, Stop, Tools, digest, valid_key};
use serde::Deserialize;
use std::ffi::CString;
use std::fmt::Write as _;
use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io::{self, Read};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, OpenOptionsExt};
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};
use tempfile::TempDir;
use tokio::sync::watch;

const MIB: u64 = 1024 * 1024;
const TOTAL: u64 = 2048 * MIB;
const CACHE: u64 = 256 * MIB;
const SCRATCH: u64 = 512 * MIB;
const RESERVE: u64 = 1024 * MIB;
const OUTPUT: u64 = 8 * MIB;
const WALL: Duration = Duration::from_secs(120);
const POLL: Duration = Duration::from_millis(100);
const SANDBOX: &str = "/usr/bin/sandbox-exec";

fn hex(bytes: [u8; 32]) -> String {
    bytes.iter().fold(String::with_capacity(64), |mut s, b| {
        let _ = write!(s, "{b:02x}");
        s
    })
}

fn owned_dir(path: &Path) -> Result<(), Stop> {
    let m = fs::symlink_metadata(path).map_err(|_| Stop::Storage)?;
    // SAFETY: geteuid has no arguments.
    if !m.is_dir() || m.uid() != unsafe { libc::geteuid() } || m.mode() & 0o077 != 0 || !canonical(path) {
        return Err(Stop::Storage);
    }
    Ok(())
}

fn mkdir(path: &Path) -> Result<(), Stop> {
    match DirBuilder::new().mode(0o700).create(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => owned_dir(path),
        _ => Err(Stop::Storage),
    }
}

fn canonical(path: &Path) -> bool {
    path.is_absolute() && fs::canonicalize(path).is_ok_and(|p| p == path)
}

struct StoreLease(File);

impl Drop for StoreLease {
    fn drop(&mut self) {
        // A concurrent fork can hold a duplicate until exec. End the lease
        // when our worker finishes, not when the last duplicate closes.
        let _ = self.0.unlock();
    }
}

/// Refuse a different process on the same store. Never unlink the lease file.
fn lock(root: &Path) -> Result<StoreLease, Stop> {
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(root.join("lease"))
        .map_err(|_| Stop::Storage)?;
    let m = lock.metadata().map_err(|_| Stop::Storage)?;
    // SAFETY: geteuid takes no arguments; flock borrows the open FD.
    if !m.is_file() || m.uid() != unsafe { libc::geteuid() } || m.mode() & 0o077 != 0 || m.nlink() != 1 {
        return Err(Stop::Storage);
    }
    if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        return Err(Stop::Busy);
    }
    Ok(StoreLease(lock))
}

fn available(path: &Path) -> Result<u64, Stop> {
    let c = CString::new(path.as_os_str().as_encoded_bytes()).map_err(|_| Stop::Storage)?;
    // SAFETY: statvfs writes one initialized result on success.
    unsafe {
        let mut info = std::mem::MaybeUninit::<libc::statvfs>::uninit();
        if libc::statvfs(c.as_ptr(), info.as_mut_ptr()) != 0 {
            return Err(Stop::Storage);
        }
        let info = info.assume_init();
        Ok(u64::from(info.f_bavail).saturating_mul(info.f_frsize))
    }
}

fn usage(path: &Path, max: u64, check: &impl Fn() -> Result<(), Stop>) -> Result<(), Stop> {
    fn scan(
        path: &Path,
        max: u64,
        bytes: &mut u64,
        entries: &mut u32,
        depth: u8,
        check: &impl Fn() -> Result<(), Stop>,
    ) -> Result<(), Stop> {
        *entries += 1;
        if *entries > 50_000 || depth > 24 {
            return Err(Stop::Storage);
        }
        if *entries % 64 == 1 {
            check()?;
        }
        let m = match fs::symlink_metadata(path) {
            Ok(m) => m,
            Err(e) if e.kind() == io::ErrorKind::NotFound && depth > 0 => return Ok(()),
            Err(_) => return Err(Stop::Storage),
        };
        *bytes = bytes.saturating_add(m.size().max(m.blocks().saturating_mul(512)));
        if *bytes > max || (!m.is_dir() && !m.is_file()) {
            return Err(Stop::Storage);
        }
        if m.is_dir() {
            let entries_iter = match fs::read_dir(path) {
                Ok(iter) => iter,
                Err(e) if e.kind() == io::ErrorKind::NotFound && depth > 0 => return Ok(()),
                Err(_) => return Err(Stop::Storage),
            };
            for entry in entries_iter {
                scan(&entry.map_err(|_| Stop::Storage)?.path(), max, bytes, entries, depth + 1, check)?;
            }
        }
        Ok(())
    }
    scan(path, max, &mut 0, &mut 0, 0, check)
}

/// SBPL literal strings. Reject control characters and backslashes rather
/// than widening the match or interpreting socket escapes from any input.
fn quoted(path: &Path) -> Result<String, Stop> {
    let text = path.to_str().ok_or(Stop::InvalidInput)?;
    if text.contains(['\\', '"']) || text.chars().any(char::is_control) {
        return Err(Stop::InvalidInput);
    }
    Ok(format!("\"{text}\""))
}

fn validate_tools(tools: &Tools, want_local: bool) -> Result<(), Stop> {
    let cargo = tools.rust_toolchain.join("bin/cargo");
    let rustc = tools.rust_toolchain.join("bin/rustc");
    let executables = [&cargo, &rustc, &tools.clang, &tools.linker];
    if !valid_key(&tools.build_identity)
        || executables.iter().any(|p| !canonical(p) || !p.is_file())
        || !canonical(&tools.sdk)
        || !tools.sdk.is_dir()
        || !Path::new(SANDBOX).is_file()
    {
        return Err(Stop::Unsupported);
    }
    if want_local && tools.sccache.as_ref().is_none_or(|p| !canonical(p) || !p.is_file()) {
        return Err(Stop::CacheUnavailable);
    }
    Ok(())
}

struct Runner {
    profile: String,
    work: PathBuf,
    cargo: PathBuf,
    rustc: PathBuf,
    clang: PathBuf,
    sdk: PathBuf,
    sccache: Option<PathBuf>,
    socket: Option<PathBuf>,
    cache: PathBuf,
    warm: bool,
}

impl Runner {
    fn new(
        tools: &Tools,
        request: &Request,
        work: &Path,
        cache: PathBuf,
        socket: Option<PathBuf>,
    ) -> Result<Self, Stop> {
        let cargo = tools.rust_toolchain.join("bin/cargo");
        let rustc = tools.rust_toolchain.join("bin/rustc");
        let sccache = if request.cache == Cache::Local { tools.sccache.clone() } else { None };
        let executables = [&cargo, &rustc, &tools.clang, &tools.linker];
        // No generic process-exec, unrestricted Mach IPC, or IP network.
        // `cargo metadata` also refuses build scripts and proc macros before
        // compilation; process-exec is an independent backstop for scripts.
        let mut profile = String::from(
            "(version 1)(deny default)(allow process-fork)(allow sysctl-read)(allow file-read-metadata)\n\
             (allow mach-lookup (global-name \"com.apple.system.logger\"))\n\
             (allow file-read* (subpath \"/System\") (subpath \"/usr/lib\") (subpath \"/usr/share\")\n\
               (literal \"/\") (literal \"/private/etc/ssl/openssl.cnf\") (literal \"/dev/null\") (literal \"/dev/random\") (literal \"/dev/urandom\"))\n\
             (allow file-write* (literal \"/dev/null\"))\n",
        );
        for p in executables.into_iter().chain(sccache.iter()) {
            profile.push_str(&format!("(allow process-exec file-read* (literal {}))\n", quoted(p)?));
        }
        for p in [request.source.as_path(), &tools.rust_toolchain, &tools.sdk, work] {
            profile.push_str(&format!("(allow file-read* (subpath {}))\n", quoted(p)?));
        }
        for bin in [&tools.clang, &tools.linker] {
            let lib = bin.parent().and_then(Path::parent).ok_or(Stop::Unsupported)?.join("lib");
            if lib.is_dir() && canonical(&lib) {
                profile.push_str(&format!("(allow file-read* (subpath {}))\n", quoted(&lib)?));
            }
        }
        profile.push_str(&format!("(allow file-write* (subpath {}))\n", quoted(work)?));
        if let Some(socket) = &socket {
            let dir = socket.parent().ok_or(Stop::InvalidInput)?;
            profile.push_str(&format!(
                "(allow file-read* (subpath {}) (subpath {}))\n\
                 (allow file-write* (literal {}) (literal {}) (subpath {}))\n\
                 (allow network-bind network-inbound (local unix-socket (path {})))\n\
                 (allow network-outbound (remote unix-socket (path {})))\n",
                quoted(dir)?,
                quoted(&cache)?,
                quoted(socket)?,
                quoted(&socket.with_extension("sock.lock"))?,
                quoted(&cache)?,
                quoted(socket)?,
                quoted(socket)?
            ));
        }
        Ok(Self {
            profile,
            work: work.to_owned(),
            cargo,
            rustc,
            clang: tools.clang.clone(),
            sdk: tools.sdk.clone(),
            sccache,
            socket,
            cache,
            warm: request.purpose == Purpose::Warm,
        })
    }

    fn command(&self, program: &Path) -> Command {
        let mut cmd = Command::new(SANDBOX);
        cmd.args(["-p", &self.profile])
            .arg(program)
            .current_dir(&self.work)
            .env_clear()
            .env("PATH", "/usr/bin:/bin") // exec is still allowlisted by absolute executable path.
            .env("HOME", self.work.join("home"))
            .env("CARGO_HOME", self.work.join("cargo"))
            .env("CARGO_TARGET_DIR", self.work.join("target"))
            .env("CARGO_BUILD_BUILD_DIR", self.work.join("target"))
            .env("CARGO_NET_OFFLINE", "true")
            .env("CARGO_BUILD_JOBS", "1")
            .env("CARGO_TERM_COLOR", "never")
            .env("RUSTC", &self.rustc)
            .env("CARGO_ENCODED_RUSTFLAGS", format!("-C\x1flinker={}", self.clang.display()))
            .env("SDKROOT", &self.sdk)
            .env("TMPDIR", self.work.join("tmp"))
            .env("RAYON_NUM_THREADS", "1")
            .env("TOKIO_WORKER_THREADS", "2")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(test)]
        if std::env::var_os("NEKKO_RUST_WARM_TEST_LOG").is_some() {
            cmd.stderr(Stdio::inherit()).env("SCCACHE_LOG", "debug");
        }
        if let Some(socket) = &self.socket {
            cmd.env("SCCACHE_DIR", &self.cache)
                .env("SCCACHE_CACHE_SIZE", format!("{}M", CACHE / MIB))
                .env("SCCACHE_CONF", self.work.join("sccache.toml"))
                .env("SCCACHE_SERVER_UDS", socket)
                .env("SCCACHE_ALLOW_INCREMENTAL", "1")
                .env("SCCACHE_NO_DAEMON", "1");
        }
        let warm = self.warm;
        // SAFETY: only async-signal-safe libc calls in the child before exec.
        unsafe {
            cmd.process_group(0).pre_exec(move || {
                for (resource, limit) in
                    [(libc::RLIMIT_CPU, 60), (libc::RLIMIT_FSIZE, 128 * MIB), (libc::RLIMIT_CORE, 0)]
                {
                    let limit = libc::rlimit { rlim_cur: limit, rlim_max: limit };
                    if libc::setrlimit(resource, &limit) != 0 {
                        return Err(io::Error::last_os_error());
                    }
                }
                if warm && libc::setpriority(libc::PRIO_PROCESS, 0, 10) != 0 {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
        }
        cmd
    }

    fn cargo(&self, request: &Request, phase: &str) -> Result<Command, Stop> {
        let mut cmd = self.command(&self.cargo);
        cmd.args([phase, "--frozen", "--manifest-path"]).arg(request.source.join("Cargo.toml"));
        if let Some(vendor) = &request.vendor {
            let source = request.source.join(vendor);
            cmd.args(["--config", "source.crates-io.replace-with='nekko-approved-vendor'", "--config"])
                .arg(format!("source.nekko-approved-vendor.directory={}", quoted(&source)?));
        }
        Ok(cmd)
    }
}

/// Keep the group leader unreaped until after signalling the entire group.
/// This prevents reusing its PID/PGID between a successful exit and cleanup.
struct Group {
    child: Child,
    reaped: bool,
}

impl Group {
    fn start(cmd: &mut Command) -> Result<Self, Stop> {
        cmd.spawn().map(|child| Self { child, reaped: false }).map_err(|_| Stop::RunnerFailed)
    }

    fn exited(&self) -> Result<bool, Stop> {
        // SAFETY: waitid writes to a valid siginfo; WNOWAIT doesn't reap the child.
        unsafe {
            let mut info: libc::siginfo_t = std::mem::zeroed();
            if libc::waitid(libc::P_PID, self.child.id(), &mut info, libc::WEXITED | libc::WNOHANG | libc::WNOWAIT) != 0
            {
                return Err(Stop::RunnerFailed);
            }
            Ok(info.si_pid() != 0)
        }
    }

    fn kill(&self) {
        // SAFETY: the still-unreaped child leads this process group.
        unsafe { libc::kill(-(self.child.id() as i32), libc::SIGKILL) };
    }

    fn wait(mut self, watch: &mut Monitor<'_>, failure: Stop) -> Result<(), Stop> {
        loop {
            watch.tick()?;
            if self.exited()? {
                self.kill();
                let status = self.child.wait().map_err(|_| Stop::RunnerFailed)?;
                self.reaped = true;
                return if status.success() { Ok(()) } else { Err(failure) };
            }
            thread::sleep(POLL);
        }
    }
}

impl Drop for Group {
    fn drop(&mut self) {
        if !self.reaped {
            self.kill();
            let _ = self.child.wait();
        }
    }
}

struct Monitor<'a> {
    policy: &'a dyn Policy,
    request: &'a Request,
    canceled: &'a AtomicBool,
    start: Instant,
    next_scan: Instant,
    store: &'a Path,
    work: &'a Path,
    cache: Option<&'a Path>,
}

impl Monitor<'_> {
    fn allowed(&self) -> Result<(), Stop> {
        if self.canceled.load(Ordering::Acquire) {
            return Err(Stop::Canceled);
        }
        if !self.policy.approved(self.request) {
            return Err(Stop::NotApproved);
        }
        if self.request.purpose == Purpose::Warm && !self.policy.idle() {
            return Err(Stop::NotIdle);
        }
        if self.start.elapsed() >= WALL {
            return Err(Stop::TimedOut);
        }
        Ok(())
    }

    fn tick(&mut self) -> Result<(), Stop> {
        self.allowed()?;
        if Instant::now() >= self.next_scan {
            self.check_storage()?;
            self.next_scan = Instant::now() + Duration::from_millis(500);
        }
        Ok(())
    }

    fn check_storage(&self) -> Result<(), Stop> {
        if available(self.store)? < RESERVE {
            return Err(Stop::Storage);
        }
        usage(self.store, TOTAL, &|| self.allowed())?;
        usage(self.work, SCRATCH, &|| self.allowed())?;
        if let Some(cache) = self.cache {
            usage(cache, CACHE + 128 * MIB, &|| self.allowed())?;
        }
        Ok(())
    }
}

#[derive(Deserialize)]
struct Metadata {
    workspace_root: PathBuf,
    packages: Vec<Package>,
}

#[derive(Deserialize)]
struct Package {
    manifest_path: PathBuf,
    targets: Vec<Target>,
}

#[derive(Deserialize)]
struct Target {
    kind: Vec<String>,
    crate_types: Vec<String>,
    src_path: PathBuf,
}

fn scoped_file(path: &Path, root: &Path) -> bool {
    path.starts_with(root) && fs::canonicalize(path).is_ok_and(|p| p.starts_with(root) && p.is_file())
}

fn metadata(path: &Path, source: &Path) -> Result<(), Stop> {
    let mut bytes = Vec::new();
    File::open(path).and_then(|f| f.take(OUTPUT + 1).read_to_end(&mut bytes)).map_err(|_| Stop::CargoFailed)?;
    if bytes.len() as u64 > OUTPUT {
        return Err(Stop::Storage);
    }
    let metadata: Metadata = serde_json::from_slice(&bytes).map_err(|_| Stop::CargoFailed)?;
    if metadata.workspace_root != source || metadata.packages.is_empty() {
        return Err(Stop::InvalidInput);
    }
    for package in metadata.packages {
        if !scoped_file(&package.manifest_path, source) {
            return Err(Stop::InvalidInput);
        }
        for target in package.targets {
            if target
                .kind
                .iter()
                .chain(&target.crate_types)
                .any(|k| matches!(k.as_str(), "custom-build" | "proc-macro"))
            {
                return Err(Stop::ScriptOrMacro);
            }
            if !scoped_file(&target.src_path, source) {
                return Err(Stop::InvalidInput);
            }
        }
    }
    Ok(())
}

struct Scratch(PathBuf);
impl Drop for Scratch {
    fn drop(&mut self) {
        // Created exclusively by this invocation. remove_dir_all does not
        // follow symlinks. If cleanup fails a later job refuses to use it.
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(super) fn run(
    root: &Path,
    tools: &Tools,
    policy: &dyn Policy,
    request: &Request,
    canceled: &AtomicBool,
    state: &watch::Sender<State>,
) -> Result<Option<u64>, Stop> {
    let start = Instant::now();
    let allowed = || {
        if canceled.load(Ordering::Acquire) {
            Err(Stop::Canceled)
        } else if !policy.approved(request) {
            Err(Stop::NotApproved)
        } else if request.purpose == Purpose::Warm && !policy.idle() {
            Err(Stop::NotIdle)
        } else if start.elapsed() >= WALL {
            Err(Stop::TimedOut)
        } else {
            Ok(())
        }
    };
    allowed()?;
    validate_tools(tools, request.cache == Cache::Local)?;
    let parent = root.parent().filter(|p| canonical(p) && p.is_dir()).ok_or(Stop::Storage)?;
    let source = &request.source;
    if !canonical(source)
        || source.starts_with(root)
        || root.starts_with(source)
        || !scoped_file(&source.join("Cargo.toml"), source)
        || !scoped_file(&source.join("Cargo.lock"), source)
        || !matches!(fs::symlink_metadata(source.join(".git")), Err(e) if e.kind() == io::ErrorKind::NotFound)
        || request.vendor.as_ref().is_some_and(|v| {
            v.as_os_str().is_empty()
                || v.components().any(|c| !matches!(c, Component::Normal(_)))
                || !canonical(&source.join(v))
                || !source.join(v).is_dir()
        })
    {
        return Err(Stop::InvalidInput);
    }
    // Do not claim this generic recipe represents a configured project.
    reject_cargo_config(source)?;
    // Cargo discovers config starting at cwd, not the --manifest-path. Reject
    // ancestor config rather than overriding individual Cargo options.
    for dir in parent.ancestors() {
        reject_cargo_config(dir)?;
    }
    allowed()?;
    if available(parent)? < RESERVE + SCRATCH {
        return Err(Stop::Storage);
    }
    mkdir(root)?;
    owned_dir(root)?;
    let _lease = lock(root)?;
    usage(root, TOTAL - SCRATCH, &allowed)?;
    // Include the OS user even if the owner-only store is later recreated.
    // SAFETY: geteuid takes no arguments.
    let uid = unsafe { libc::geteuid() }.to_string();
    let scope = root.join(hex(digest("rust-scope-v1", &[&uid, &hex(request.scope.0)])));
    mkdir(&scope)?;
    let cache = scope.join(hex(digest("rustc-cache-v1", &[&tools.build_identity])));
    let socket_dir: Option<TempDir> = if request.cache == Cache::Local {
        mkdir(&cache)?;
        // A private, short path is needed for sockaddr_un on macOS. This
        // directory's lifetime overlaps exactly one scoped server session.
        Some(tempfile::Builder::new().prefix("nekko-rust-").tempdir_in("/private/tmp").map_err(|_| Stop::Storage)?)
    } else {
        None
    };
    let socket = socket_dir.as_ref().map(|d| d.path().join("server.sock"));
    let work = scope.join(hex(digest("checkout-v1", &[&request.checkout])));
    // Check the two managed ancestors created since the first pass too.
    reject_cargo_config(root)?;
    reject_cargo_config(&scope)?;
    DirBuilder::new().mode(0o700).create(&work).map_err(|_| Stop::Storage)?;
    let _scratch = Scratch(work.clone());
    for name in ["home", "tmp", "cargo"] {
        mkdir(&work.join(name))?;
    }
    let runner = Runner::new(tools, request, &work, cache, socket)?;
    let mut watch = Monitor {
        policy,
        request,
        canceled,
        start,
        next_scan: start,
        store: root,
        work: &work,
        cache: runner.sccache.as_ref().map(|_| runner.cache.as_path()),
    };
    let manifest = work.join("metadata.json");
    let output = File::create_new(&manifest).map_err(|_| Stop::Storage)?;
    watch.tick()?;
    state.send_replace(State::Running);
    Group::start(runner.cargo(request, "metadata")?.args(["--format-version", "1"]).stdout(output))?
        .wait(&mut watch, Stop::CargoFailed)?;
    metadata(&manifest, source)?;
    let mut build = runner.cargo(request, "test")?;
    build.args(["--no-run", "--jobs", "1"]);
    let _server = if let (Some(bin), Some(socket)) = (&runner.sccache, &runner.socket) {
        fs::write(work.join("sccache.toml"), "").map_err(|_| Stop::Storage)?;
        watch.tick()?;
        let server = Group::start(runner.command(bin).env("SCCACHE_START_SERVER", "1"))?;
        let until = Instant::now() + Duration::from_secs(5);
        loop {
            watch.tick()?;
            if server.exited()? || Instant::now() >= until {
                return Err(Stop::CacheUnavailable);
            }
            if fs::symlink_metadata(socket).is_ok_and(|m| m.file_type().is_socket())
                && UnixStream::connect(socket).is_ok()
            {
                break;
            }
            thread::sleep(POLL);
        }
        build.env("RUSTC_WRAPPER", bin);
        Some(server)
    } else {
        None
    };
    watch.tick()?;
    Group::start(&mut build)?.wait(&mut watch, Stop::CargoFailed)?;
    let hits = if let Some(bin) = &runner.sccache {
        let stats = work.join("stats.json");
        let output = File::create_new(&stats).map_err(|_| Stop::Storage)?;
        Group::start(runner.command(bin).args(["--show-stats", "--stats-format=json"]).stdout(output))?
            .wait(&mut watch, Stop::CacheUnavailable)?;
        let mut bytes = Vec::new();
        File::open(&stats)
            .and_then(|f| f.take(OUTPUT + 1).read_to_end(&mut bytes))
            .map_err(|_| Stop::CacheUnavailable)?;
        if bytes.len() as u64 > OUTPUT {
            return Err(Stop::Storage);
        }
        let stats: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| Stop::CacheUnavailable)?;
        let counts = stats
            .pointer("/stats/cache_hits/counts")
            .and_then(serde_json::Value::as_object)
            .ok_or(Stop::CacheUnavailable)?;
        Some(counts.get("Rust").and_then(serde_json::Value::as_u64).unwrap_or(0))
    } else {
        None
    };
    watch.check_storage()?;
    watch.allowed()?;
    Ok(hits)
}

fn reject_cargo_config(dir: &Path) -> Result<(), Stop> {
    for name in [".cargo/config", ".cargo/config.toml"] {
        match fs::symlink_metadata(dir.join(name)) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            _ => return Err(Stop::InvalidInput),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{TcpListener, TcpStream};
    use std::os::unix::net::UnixListener;

    #[test]
    fn storage_walk_counts_sparse_lengths_and_does_not_follow_links() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().join("sparse");
        File::create(&data).unwrap().set_len(8 * MIB).unwrap();
        assert_eq!(usage(tmp.path(), MIB, &|| Ok(())), Err(Stop::Storage));
        assert_eq!(usage(tmp.path(), 16 * MIB, &|| Ok(())), Ok(()));
        std::os::unix::fs::symlink("sparse", tmp.path().join("link")).unwrap();
        assert_eq!(usage(tmp.path(), 16 * MIB, &|| Ok(())), Err(Stop::Storage));
    }

    #[test]
    fn lock_prevents_two_writers_for_one_store_and_releases_on_drop() {
        let tmp = tempfile::tempdir().unwrap();
        let first = lock(tmp.path()).unwrap();
        // Model an unrelated concurrent fork before exec closes inherited FDs.
        let _inherited = first.0.try_clone().unwrap();
        assert!(matches!(lock(tmp.path()), Err(Stop::Busy)));
        drop(first);
        assert!(lock(tmp.path()).is_ok());
    }

    #[test]
    fn cancel_kills_a_running_grandchild_and_reaps_the_leader() {
        let tmp = tempfile::tempdir().unwrap();
        let mut cmd = Command::new("/bin/sh");
        cmd.current_dir(tmp.path())
            .process_group(0)
            .args(["-c", "/bin/sh -c 'echo $$ > grandchild; /bin/sleep 30' & wait"]);
        let group = Group::start(&mut cmd).unwrap();
        let until = Instant::now() + Duration::from_secs(3);
        let grandchild = loop {
            if let Ok(value) = fs::read_to_string(tmp.path().join("grandchild"))
                && let Ok(pid) = value.trim().parse::<i32>()
            {
                break pid;
            }
            assert!(Instant::now() < until, "grandchild did not start");
            thread::sleep(Duration::from_millis(5));
        };
        let leader = group.child.id() as i32;
        drop(group);
        let start = Instant::now();
        loop {
            // SAFETY: signal 0 only checks existence, and both PIDs came from the fixture.
            if unsafe { libc::kill(leader, 0) != 0 && libc::kill(grandchild, 0) != 0 } {
                break;
            }
            assert!(start.elapsed() < Duration::from_secs(3), "a canceled descendant survived");
            thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn seatbelt_probe_child() {
        let Some(socket) = std::env::var_os("NEKKO_WARM_PROBE_SOCKET") else { return };
        assert!(UnixStream::connect(socket).is_ok());
        assert!(TcpStream::connect(std::env::var("NEKKO_WARM_PROBE_TCP").unwrap()).is_err());
        assert!(UnixStream::connect(std::env::var_os("NEKKO_WARM_PROBE_OTHER_SOCKET").unwrap()).is_err());
        assert!(File::open(std::env::var_os("NEKKO_WARM_PROBE_AMBIENT").unwrap()).is_err());
        assert!(Command::new("/bin/sh").arg("-c").arg(":").status().is_err());
        assert!(std::env::var_os("GH_TOKEN").is_none());
        File::create_new("probe-passed").unwrap();
    }

    #[test]
    fn same_profile_blocks_tcp_ambient_files_other_sockets_and_unapproved_exec() {
        let tmp = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(tmp.path()).unwrap();
        let source = root.join("source");
        let work = root.join("scratch");
        let cache = root.join("cache");
        for dir in [&source, &work, &cache] {
            mkdir(dir).unwrap();
        }
        let socket_dir = tempfile::Builder::new().prefix("nekko-rust-test-").tempdir_in("/private/tmp").unwrap();
        let socket = socket_dir.path().join("allowed.sock");
        let other = socket_dir.path().join("denied.sock");
        let _allow = UnixListener::bind(&socket).unwrap();
        let _deny = UnixListener::bind(&other).unwrap();
        let tcp = TcpListener::bind("127.0.0.1:0").unwrap();
        let ambient = root.join("fake-credential");
        fs::write(&ambient, "synthetic canary").unwrap();
        let binary = fs::canonicalize(std::env::current_exe().unwrap()).unwrap();
        let tools = Tools {
            build_identity: "probe".into(),
            rust_toolchain: root.join("unused-rust"),
            sdk: root.join("unused-sdk"),
            clang: binary.clone(),
            linker: binary.clone(),
            sccache: Some(binary.clone()),
        };
        let request = Request { cache: Cache::Local, ..super::super::tests::request(source) };
        let runner = Runner::new(&tools, &request, &work, cache, Some(socket.clone())).unwrap();
        let name = module_path!().split_once("::").unwrap().1;
        let status = runner
            .command(&binary)
            .args(["--exact", &format!("{name}::seatbelt_probe_child")])
            .env("NEKKO_WARM_PROBE_SOCKET", socket)
            .env("NEKKO_WARM_PROBE_TCP", tcp.local_addr().unwrap().to_string())
            .env("NEKKO_WARM_PROBE_OTHER_SOCKET", other)
            .env("NEKKO_WARM_PROBE_AMBIENT", ambient)
            .status()
            .unwrap();
        assert!(status.success());
        assert!(work.join("probe-passed").is_file(), "probe was not executed");
    }
}
