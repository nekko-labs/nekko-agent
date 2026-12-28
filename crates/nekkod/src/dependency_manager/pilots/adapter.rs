use super::*;
use crate::{
    dependency_snapshots as node, dependency_storage as disk, dependency_warm as rust,
    worktrees::managed::PilotReservation,
};
use std::{
    collections::BTreeSet,
    io::{self, Read},
    os::unix::{
        fs::{MetadataExt, OpenOptionsExt},
        process::CommandExt,
    },
    path::Component,
    process::{Child, Command, ExitStatus, Stdio},
    time::{Duration, Instant},
};

const MIB: u64 = 1024 * 1024;
const EXPORT: u64 = 32 * MIB;
const RESERVE: u64 = 1024 * MIB;
// One operator pin per daemon. Retained Node and Rust stores have their own
// lower limits; admit conservatively for staging and copy-on-write growth.
const STAGING: u64 = 4 * 1024 * MIB;
const BUDGET: u64 = 8 * 1024 * MIB;
const LIMIT: Duration = Duration::from_secs(120);
const SELECT: &str = "Dependency pilot stopped. No broader permissions or fallback were used.";

#[derive(Clone, serde::Deserialize, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Config {
    profile: String,
    project: String,
    source: PathBuf,
    revision: String,
    node: Option<Node>,
    rust: Option<Rust>,
}

#[derive(Clone, serde::Deserialize, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Node {
    binary: PathBuf,
    npm_cli: PathBuf,
    node_version: String,
    npm_version: String,
    abi: String,
    distribution: String,
    #[serde(default)]
    libraries: Vec<PathBuf>,
    allow_seed: bool,
    allow_restore: bool,
}

#[derive(Clone, serde::Deserialize, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Rust {
    toolchain: PathBuf,
    clang: PathBuf,
    linker: PathBuf,
    sdk: PathBuf,
    sccache: PathBuf,
    build_identity: String,
}

fn config() -> Result<Config, String> {
    // Startup environment is an operator-owned control-plane pin, not a chat
    // setting or a resolver on PATH. Missing or invalid config disables pilots.
    let raw = std::env::var("NEKKO_INTERNAL_DEPENDENCY_PILOT").map_err(|_| DENIED)?;
    if raw.len() > 16_384 {
        return Err(DENIED.into());
    }
    serde_json::from_str(&raw).map_err(|_| DENIED.into())
}

fn oid(value: &str) -> bool {
    matches!(value.len(), 40 | 64) && value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn plain(path: &Path, directory: bool) -> bool {
    path.is_absolute()
        && canonical(path).as_deref() == Ok(path)
        && stat(path).is_ok_and(|m| m.is_some_and(|m| if directory { m.is_dir() } else { m.is_file() }))
}

fn stamp(path: &Path, directory: bool, deny: &nekko_tools::DenySet, forbidden: &[&Path]) -> Option<Value> {
    let name = text(path).ok()?;
    if forbidden.iter().any(|p| path.starts_with(p) || p.starts_with(path))
        || deny.reaches_into(name).is_some()
        || !plain(path, directory)
    {
        return None;
    }
    let m = fs::symlink_metadata(path).ok()?;
    let uid = unsafe { libc::geteuid() };
    // Operator provisioned tool roots, never group/world writable by another uid.
    if (m.uid() != uid && m.uid() != 0) || m.mode() & 0o022 != 0 {
        return None;
    }
    Some(json!([name, m.dev(), m.ino(), m.len(), m.ctime(), m.ctime_nsec(), m.mtime(), m.mtime_nsec()]))
}

impl Node {
    fn package(&self) -> Option<&Path> {
        self.npm_cli.parent()?.parent()
    }

    fn stamp(&self, deny: &nekko_tools::DenySet, forbidden: &[&Path]) -> Option<Value> {
        let package = self.package()?;
        if !self.npm_version.starts_with("11.")
            || self.npm_cli.file_name()?.to_str()? != "npm-cli.js"
            || self.libraries.len() > 64
            || self.distribution.is_empty()
        {
            return None;
        }
        let mut stamps = vec![
            stamp(&self.binary, false, deny, forbidden)?,
            stamp(&self.npm_cli, false, deny, forbidden)?,
            stamp(package, true, deny, forbidden)?,
        ];
        let package_json = package.join("package.json");
        stamps.push(stamp(&package_json, false, deny, forbidden)?);
        for library in &self.libraries {
            stamps.push(stamp(library, false, deny, forbidden)?);
        }
        let metadata: Value = serde_json::from_slice(&read_regular(&package_json, MIB).ok()?).ok()?;
        (s(&metadata, "name") == "npm" && s(&metadata, "version") == self.npm_version).then(|| json!(stamps))
    }

    fn toolchain<'a>(&'a self, release: &'a str, distribution: &'a str) -> node::Toolchain<'a> {
        node::Toolchain {
            node: &self.binary,
            npm_cli: &self.npm_cli,
            node_version: &self.node_version,
            npm_version: &self.npm_version,
            node_abi: &self.abi,
            platform_release: release,
            node_arch: "arm64",
            distribution,
        }
    }
}

impl Rust {
    fn stamp(&self, deny: &nekko_tools::DenySet, forbidden: &[&Path]) -> Option<Value> {
        Some(json!([
            stamp(&self.toolchain, true, deny, forbidden)?,
            stamp(&self.sdk, true, deny, forbidden)?,
            stamp(&self.toolchain.join("bin/cargo"), false, deny, forbidden)?,
            stamp(&self.toolchain.join("bin/rustc"), false, deny, forbidden)?,
            stamp(&self.clang, false, deny, forbidden)?,
            stamp(&self.linker, false, deny, forbidden)?,
            stamp(&self.sccache, false, deny, forbidden)?
        ]))
    }
    fn tools(&self, identity: String) -> rust::Tools {
        rust::Tools {
            build_identity: identity,
            rust_toolchain: self.toolchain.clone(),
            clang: self.clang.clone(),
            linker: self.linker.clone(),
            sdk: self.sdk.clone(),
            sccache: Some(self.sccache.clone()),
        }
    }
}

struct Binding {
    id: String,
    reservation: Arc<PilotReservation>,
    checkout: Checkout,
    common: PathBuf,
    repo: String,
    namespace: PathBuf,
    options: Vec<OptionId>,
    node_stamp: Option<Value>,
    rust_stamp: Option<Value>,
    release: String,
    deny: nekko_tools::DenySet,
}

fn idle(ctx: &Ctx, sid: &str) -> bool {
    !ctx.admission.attended_running()
        && !ctx.admission.any_admitting()
        && ctx.turns.running_sessions().is_empty()
        && ctx.image_turns.running_sessions().is_empty()
        && ctx.terminals.list().is_empty()
        && ctx.turns.processes.list(sid).iter().all(|p| p.exit.is_some())
}

fn binding(
    ctx: &Ctx,
    profile: &str,
    sid: &str,
    wid: &str,
    cfg: &Config,
    held: Option<&Arc<PilotReservation>>,
) -> Result<Binding, String> {
    let (active, stores) = ctx.profiles.active_stores();
    if active != profile
        || profile != cfg.profile
        || ctx.profiles.locate(sid).0 != active
        || (ctx.profiles.is_flat() && ctx.profiles.ids().len() > 1)
        || !oid(&cfg.revision)
    {
        return Err(DENIED.into());
    }
    let session = stores.sessions.get(sid).ok_or(DENIED)?;
    let settings = stores.settings.store.get();
    let group = project(&settings, wid)?.filter(|g| g.reuse && g.id == cfg.project).ok_or(DENIED)?;
    let provider = settings["providers"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|p| s(p, "id") == s(&session, "providerId"))
        .map_or(s(&session, "provider"), |p| s(p, "kind"));
    if !check_route(&session, &settings, provider, true)?
        || crate::worktrees::session_workspace_ids(&session).len() != 1
        || ["archived", "deleted", "parentSessionId", "ephemeral"].iter().any(|k| nekko_js::truthy(session.get(k)))
    {
        return Err(DENIED.into());
    }
    let data = canonical(stores.scope.dir())?;
    let deny = ctx.profiles.deny_for(profile);
    let row = &session["gitWorktrees"][wid];
    for path in [s(row, "root"), s(row, "sourceRoot"), text(&data.join("dependency-pilots-v1"))?] {
        if path.is_empty() || deny.reaches_into(path).is_some() {
            return Err(DENIED.into());
        }
    }
    let reservation = match held {
        Some(existing) => existing.clone(),
        None => Arc::new(PilotReservation::open(&session, row)?),
    };
    let checkout = resolve_with(&session, &settings, &data, wid, |s, r| reservation.verify(s, r))?;
    if checkout.source != cfg.source
        || checkout.root != checkout.cwd
        || checkout.project != group.id
        || git_pinned(&checkout.root, &["rev-parse", "--verify", "HEAD"], 256)?.strip_suffix(b"\n")
            != Some(cfg.revision.as_bytes())
    {
        return Err(DENIED.into());
    }
    let common_raw = git_pinned(&checkout.source, &["rev-parse", "--absolute-git-dir"], 4096)?;
    let common = canonical(std::str::from_utf8(&common_raw).map_err(|_| DENIED)?.trim_end_matches('\n'))?;
    if !common.starts_with(&checkout.source) || deny.reaches_into(text(&common)?).is_some() {
        return Err(DENIED.into());
    }
    without_markers(&common, &["objects/info/alternates", "objects/info/http-alternates"])?;
    without_markers(&checkout.root, &[".npmrc", ".cargo/config", ".cargo/config.toml"])?;
    let setup = recipe(&checkout, &session, &settings)?;
    let repo = digest(&json!([common, identity(&common)?]));
    let namespace = data.join("dependency-pilots-v1");
    let forbidden = [&*checkout.source, &*checkout.root, &*data];
    let node_stamp = cfg.node.as_ref().and_then(|n| n.stamp(&deny, &forbidden));
    let rust_stamp = cfg.rust.as_ref().and_then(|r| r.stamp(&deny, &forbidden));
    let release = platform_release()?;
    let mut options = Vec::new();
    if let Some(n) = cfg.node.as_ref().filter(|_| node_stamp.is_some())
        && node::eligible(&n.toolchain(&release, &n.distribution), &checkout.root)
    {
        if n.allow_restore {
            options.push(OptionId::Restore);
        }
        if n.allow_seed {
            options.push(OptionId::Seed);
        }
    }
    if rust_stamp.is_some() && ["Cargo.toml", "Cargo.lock"].iter().all(|f| plain(&checkout.root.join(f), false)) {
        options.push(OptionId::WarmRust);
    }
    let id = digest(&json!([
        "dep-pilot-v1",
        profile,
        sid,
        wid,
        cfg,
        checkout.key,
        setup.id,
        repo,
        node_stamp,
        rust_stamp,
        release,
        options,
        deny.roots().map(|r| &r.root).collect::<Vec<_>>()
    ]));
    Ok(Binding { id, reservation, checkout, common, repo, namespace, options, node_stamp, rust_stamp, release, deny })
}

fn platform_release() -> Result<String, String> {
    let mut os = std::mem::MaybeUninit::<libc::utsname>::uninit();
    if unsafe { libc::uname(os.as_mut_ptr()) } != 0 {
        return Err(DENIED.into());
    }
    let os = unsafe { os.assume_init() };
    Ok(unsafe { std::ffi::CStr::from_ptr(os.release.as_ptr()) }.to_string_lossy().into())
}

fn read_regular(path: &Path, limit: u64) -> io::Result<Vec<u8>> {
    let file = fs::OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path)?;
    let m = file.metadata()?;
    if !m.is_file() || m.nlink() != 1 || m.len() > limit || m.mode() & 0o7000 != 0 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut bytes = Vec::new();
    file.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(bytes)
}

fn git_pinned(cwd: &Path, args: &[&str], limit: u64) -> Result<Vec<u8>, String> {
    let mut command = Command::new("/usr/bin/git");
    command
        .args(["--no-replace-objects", "--no-lazy-fetch"])
        .args(args)
        .current_dir(cwd)
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped());
    let mut child = Group::start(&mut command).map_err(|_| SELECT)?;
    let out = child.0.stdout.take().ok_or(SELECT)?;
    let handle = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        out.take(limit + 1).read_to_end(&mut bytes).map(|_| bytes)
    });
    let status = child.wait(Instant::now() + Duration::from_secs(2), || true).map_err(|_| SELECT)?;
    let bytes = handle.join().map_err(|_| SELECT)?.map_err(|_| SELECT)?;
    if !status.success() || bytes.len() as u64 > limit {
        return Err(SELECT.into());
    }
    Ok(bytes)
}

/// Materialize plain blobs by object ID, not through checkout filters, Git
/// archive attributes, a copied worktree, or a caller-supplied path.
fn export(binding: &Binding, revision: &str, to: Option<&Path>, allowed: impl Fn() -> bool) -> Result<(), String> {
    let items = git_pinned(&binding.common, &["ls-tree", "-rlz", "--full-tree", revision], MIB)?;
    let mut count = 0;
    let mut bytes = 0u64;
    let mut names = BTreeSet::new();
    for row in items.strip_suffix(&[0]).ok_or(SELECT)?.split(|b| *b == 0) {
        count += 1;
        if count > 512 || !allowed() {
            return Err(SELECT.into());
        }
        let (meta, file) = std::str::from_utf8(row).map_err(|_| SELECT)?.split_once('\t').ok_or(SELECT)?;
        let fields: Vec<_> = meta.split_whitespace().collect();
        let ["100644" | "100755", "blob", object, size] = fields.as_slice() else { return Err(SELECT.into()) };
        let size: u64 = size.parse().map_err(|_| SELECT)?;
        bytes = bytes.checked_add(size.checked_add(4096).ok_or(SELECT)?).ok_or(SELECT)?;
        if bytes > EXPORT || !oid(object) || !safe_relative(file) || !names.insert(file.to_ascii_lowercase()) {
            return Err(SELECT.into());
        }
        let blob = git_pinned(&binding.common, &["cat-file", "blob", object], size)?;
        if blob.len() as u64 != size {
            return Err(SELECT.into());
        }
        if let Some(to) = to {
            let dest = to.join(file);
            fs::create_dir_all(dest.parent().ok_or(SELECT)?).map_err(|_| SELECT)?;
            use std::io::Write;
            fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(dest)
                .and_then(|mut f| f.write_all(&blob))
                .map_err(|_| SELECT)?;
        } else {
            let dest = binding.checkout.root.join(file);
            if !plain(&dest, false) || read_regular(&dest, size).ok().as_deref() != Some(&blob) {
                return Err(SELECT.into());
            }
        }
    }
    Ok(())
}

fn safe_relative(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 1024
        && name.is_ascii()
        && !name.contains(['\\', ':'])
        && !name.chars().any(char::is_control)
        && name.split('/').count() <= 32
        && name.split('/').all(|p| {
            !p.is_empty()
                && !matches!(
                    p.to_ascii_lowercase().as_str(),
                    "." | ".."
                        | ".git"
                        | ".gitmodules"
                        | ".npmrc"
                        | ".cargo"
                        | ".env"
                        | "node_modules"
                        | "target"
                        | ".venv"
                )
                && !p.to_ascii_lowercase().starts_with(".env.")
        })
        && Path::new(name).components().all(|c| matches!(c, Component::Normal(_)))
}

struct Group(Child);
impl Group {
    fn start(cmd: &mut Command) -> io::Result<Self> {
        cmd.process_group(0).spawn().map(Self)
    }
    fn wait(&mut self, deadline: Instant, allowed: impl Fn() -> bool) -> io::Result<ExitStatus> {
        loop {
            if Instant::now() >= deadline || !allowed() {
                return Err(io::ErrorKind::Interrupted.into());
            }
            if let Some(status) = self.0.try_wait()? {
                return Ok(status);
            }
            std::thread::sleep(Duration::from_millis(25));
        }
    }
}
impl Drop for Group {
    fn drop(&mut self) {
        unsafe {
            libc::kill(-(self.0.id() as i32), libc::SIGKILL);
        }
        let _ = self.0.wait();
    }
}

fn node_profile(n: &Node, stage: Option<(&Path, &Path)>) -> io::Result<String> {
    let quote = |p: &Path| {
        let name = text(p).map_err(io::Error::other)?;
        serde_json::to_string(name).map_err(io::Error::other)
    };
    let exe = quote(&n.binary)?;
    let package = quote(n.package().ok_or(io::ErrorKind::InvalidInput)?)?;
    // dyld opens the system root directory while locating the shared cache.
    // Allow only the directory itself, not a root subpath or inherited access.
    let mut profile = format!(
        r#"(version 1)(deny default)(allow sysctl-read)(allow file-read-metadata)
        (allow process-exec (literal {exe}))
        (allow file-read-data (require-all (literal "/") (vnode-type DIRECTORY)))
        (allow file-read* (literal {exe}) (subpath {package}) (subpath "/System") (subpath "/usr/lib")
          (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))
        (allow mach-lookup (global-name "com.apple.system.logger"))
        (allow file-write* (literal "/dev/null"))"#
    );
    if let Some((stage, cache)) = stage {
        profile.push_str(&format!(
            "(allow file-read* (subpath {}) (subpath {}))\n(allow file-write* (subpath {}) (subpath {}))",
            quote(stage)?,
            quote(cache)?,
            quote(&stage.join("install"))?,
            quote(&stage.join("home"))?
        ));
    }
    for library in &n.libraries {
        profile.push_str(&format!("(allow file-read* (literal {}))\n", quote(library)?));
    }
    Ok(profile)
}

fn sandboxed_node(n: &Node, policy: &str) -> Command {
    let mut command = Command::new("/usr/bin/sandbox-exec");
    command.args(["-p", policy]).arg(&n.binary).env_clear();
    // Distributions can bake in a host OpenSSL config path. The offline pilot
    // never needs that config, so use an empty one instead of granting access.
    command.env("OPENSSL_CONF", "/dev/null");
    command
}

fn verify_node(n: &Node, in_dir: &Path, allowed: &impl Fn() -> bool) -> Result<(), String> {
    if !allowed() {
        return Err(DENIED.into());
    }
    let policy = node_profile(n, None).map_err(|_| SELECT)?;
    let mut command = sandboxed_node(n, &policy);
    command
        .args(["--no-warnings", "-p", "JSON.stringify([process.version,process.versions.modules,process.arch])"])
        .current_dir(in_dir)
        .env("HOME", in_dir)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped());
    let mut child = Group::start(&mut command).map_err(|_| SELECT)?;
    let out = child.0.stdout.take().ok_or(SELECT)?;
    let handle = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        out.take(513).read_to_end(&mut bytes).map(|_| bytes)
    });
    let status = child.wait(Instant::now() + Duration::from_secs(3), allowed).map_err(|_| SELECT)?;
    let bytes = handle.join().map_err(|_| SELECT)?.map_err(|_| SELECT)?;
    if !status.success()
        || bytes.len() > 512
        || serde_json::from_slice::<Value>(&bytes).ok() != Some(json!([n.node_version, n.abi, "arm64"]))
    {
        return Err(SELECT.into());
    }
    Ok(())
}

fn run_seed(n: &Node, original: Command, cache: &Path, alive: &impl Fn() -> bool) -> io::Result<ExitStatus> {
    let cwd = original.get_current_dir().ok_or(io::ErrorKind::InvalidInput)?;
    let stage = cwd.parent().ok_or(io::ErrorKind::InvalidInput)?;
    if !plain(stage, true)
        || !plain(cwd, true)
        || cwd.file_name().and_then(|s| s.to_str()) != Some("install")
        || original.get_program() != n.binary.as_os_str()
    {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let policy = node_profile(n, Some((stage, cache)))?;
    let mut wrapped = sandboxed_node(n, &policy);
    wrapped.args(original.get_args()).current_dir(cwd).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    for (key, value) in original.get_envs() {
        if key == "OPENSSL_CONF" {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        wrapped.env(key, value.ok_or(io::ErrorKind::InvalidInput)?);
    }
    unsafe {
        wrapped.pre_exec(|| {
            libc::umask(0o022);
            libc::setpriority(libc::PRIO_PROCESS, 0, 10);
            for (resource, value) in [(libc::RLIMIT_FSIZE, 128 * MIB), (libc::RLIMIT_CPU, 45)] {
                let limit = libc::rlimit { rlim_cur: value, rlim_max: value };
                if libc::setrlimit(resource, &limit) != 0 {
                    return Err(io::Error::last_os_error());
                }
            }
            Ok(())
        });
    }
    if !alive() {
        return Err(io::ErrorKind::Interrupted.into());
    }
    let status = Group::start(&mut wrapped)?.wait(Instant::now() + Duration::from_secs(60), || {
        alive() && tree_charge(stage, 512 * MIB, 100_000, true).is_some()
    })?;
    // npm can rename temporary entries during a live sample. After the process
    // group exits, require a strict scan before handing the stage to publication.
    if tree_charge(stage, 512 * MIB, 100_000, false).is_none() {
        return Err(io::ErrorKind::Interrupted.into());
    }
    Ok(status)
}

fn charge_entry<T>(observed: io::Result<T>, live: bool) -> Option<Option<T>> {
    match observed {
        Ok(entry) => Some(Some(entry)),
        Err(e) if live && e.kind() == io::ErrorKind::NotFound => Some(None),
        Err(_) => None,
    }
}

fn tree_charge(path: &Path, max: u64, mut entries: usize, live: bool) -> Option<u64> {
    fn walk(dir: &Path, depth: u32, budget: &mut u64, entries: &mut usize, live: bool) -> Option<()> {
        if depth > 64 {
            return None;
        }
        let Some(children) = charge_entry(fs::read_dir(dir), live && depth > 0)? else { return Some(()) };
        for item in children {
            let item = item.ok()?;
            *entries = entries.checked_sub(1)?;
            *budget = budget.checked_sub(4096)?;
            let Some(m) = charge_entry(fs::symlink_metadata(item.path()), live)? else { continue };
            // Links in a verified npm inventory count as leaf entries; never
            // traverse or reclaim them. Unknown filesystem objects stop admission.
            if !(m.is_dir() || (m.is_file() && m.nlink() == 1) || m.is_symlink()) {
                return None;
            }
            *budget = budget.checked_sub(m.len().max(m.blocks().saturating_mul(512)))?;
            if m.is_dir() {
                walk(&item.path(), depth + 1, budget, entries, live)?;
            }
        }
        Some(())
    }
    let mut remaining = max;
    walk(path, 0, &mut remaining, &mut entries, live)?;
    Some(max - remaining)
}

#[derive(Clone)]
struct Authorization {
    ctx: Ctx,
    config: Arc<Config>,
    profile: String,
    sid: String,
    wid: String,
    recipe: String,
    reservation: Arc<PilotReservation>,
    deny: nekko_tools::DenySet,
    cancel: nekko_tools::Cancel,
    start: Instant,
}

impl Authorization {
    fn idle(&self) -> bool {
        !self.cancel.is_cancelled() && self.start.elapsed() < LIMIT && idle(&self.ctx, &self.sid)
    }

    fn current(&self) -> bool {
        self.idle()
            && config().as_ref() == Ok(&*self.config)
            && binding(&self.ctx, &self.profile, &self.sid, &self.wid, &self.config, Some(&self.reservation))
                .is_ok_and(|live| live.id == self.recipe && live.deny == self.deny)
            && self.idle()
    }
}

struct WarmPolicy {
    expected: rust::Request,
    authorization: Authorization,
    source: Value,
}
impl rust::Policy for WarmPolicy {
    fn approved(&self, request: &rust::Request) -> bool {
        *request == self.expected
            && self.authorization.current()
            && identity(&request.source).as_ref() == Ok(&self.source)
    }
    fn idle(&self) -> bool {
        self.authorization.idle()
    }
}

pub(super) fn route(
    ctx: &Ctx,
    request: Request,
    cancel: nekko_tools::Cancel,
    runtime: tokio::runtime::Handle,
) -> Result<Value, String> {
    let cfg = config()?;
    let profile = ctx.profiles.active_stores().0;
    let (sid, wid, run) = match request {
        Request::PilotStatus { session_id, workspace_id } => (session_id, workspace_id, None),
        Request::Pilot { session_id, workspace_id, option, recipe_id, confirm: _ } => {
            (session_id, workspace_id, Some((option, recipe_id)))
        }
    };
    let initial = binding(ctx, &profile, &sid, &wid, &cfg, None).map_err(|_| DENIED)?;
    let Some((option, recipe)) = run else { return Ok(json!({"recipeId": initial.id, "options": initial.options})) };
    if initial.id != recipe || !initial.options.contains(&option) {
        return Err(CHANGED.into());
    }
    let _job = Jobs::claim(
        ctx.turns.dependency_setup.clone(),
        Active {
            profile: profile.clone(),
            session: sid.clone(),
            workspace: wid.clone(),
            recipe: recipe.clone(),
            cancel: cancel.clone(),
            done: nekko_tools::Cancel::new(),
        },
    )?;
    let initial = initial; // Drop the reservation before signaling foreground waiters.
    let authorization = Authorization {
        ctx: ctx.clone(),
        config: Arc::new(cfg),
        profile,
        sid,
        wid,
        recipe: recipe.clone(),
        reservation: initial.reservation.clone(),
        deny: initial.deny.clone(),
        cancel: cancel.clone(),
        start: Instant::now(),
    };
    if !authorization.current() {
        return Err(DENIED.into());
    }
    let result = execute(option, &initial, &authorization, runtime);
    if cancel.is_cancelled() && result.is_err() {
        return Ok(json!({"status":"canceled", "recipeId": recipe}));
    }
    result.map(|status| json!({"status":status, "recipeId": recipe}))
}

fn execute(
    option: OptionId,
    binding: &Binding,
    auth: &Authorization,
    runtime: tokio::runtime::Handle,
) -> Result<&'static str, String> {
    let Authorization { ctx, profile, wid, config: cfg, .. } = auth;
    let profile = profile.as_str();
    let wid = wid.as_str();
    let allowed = &|| auth.current();
    let quick = &|| auth.idle();
    let Binding { namespace, checkout, repo, .. } = binding;
    safe_dir(namespace)?;
    let account = unsafe { libc::geteuid() }.to_string();
    let trust = digest(&json!(["operator-pin-v1", profile, cfg.project, repo, cfg.revision]));
    let scope_key = digest(&json!([account, profile, cfg.project, repo, "offline-public-only"]));
    // Fixed, conservative reservation for all simultaneous stages. Stores have
    // their own nonwaiting locks and caps; only the plain source export is put
    // in this slot (the install inventory can contain validated npm links).
    let store = disk::DependencyStorage::open(
        &namespace.join("reservations"),
        disk::Budget { max_bytes: BUDGET, min_free_bytes: RESERVE },
    )
    .map_err(|_| SELECT)?;
    // The namespace lock excludes other daemon admissions while charging both
    // retained stores, including older pins. Never follow a link at a root or
    // drop unknown entries to make room for this operation.
    let mut remaining = BUDGET;
    for name in ["node", "rust"] {
        let path = namespace.join(name);
        if stat(&path)?.is_some() {
            if !plain(&path, true) {
                return Err(SELECT.into());
            }
            remaining -= tree_charge(&path, remaining, 400_000, false).ok_or(SELECT)?;
        }
    }
    store.set_budget(disk::Budget { max_bytes: remaining, min_free_bytes: RESERVE }).map_err(|_| SELECT)?;
    let lease = store.reserve_write(&scope_key, STAGING + EXPORT).map_err(|_| SELECT)?;
    let slot = lease.path().map_err(|_| SELECT)?;
    let stage = tempfile::Builder::new().prefix("export-").tempdir_in(slot).map_err(|_| SELECT)?;
    let source = stage.path();
    // The APFS snapshot path is not used to certify setup. In particular, a
    // successful restore must not set SetupStates::Ready for the user's recipe.
    let result = match option {
        OptionId::Restore | OptionId::Seed => {
            let n = cfg.node.as_ref().ok_or(DENIED)?;
            verify_node(n, source, allowed)?;
            let distribution = digest(&json!([n.distribution, binding.node_stamp]));
            let tools = n.toolchain(&binding.release, &distribution);
            let scope = node::Scope {
                principal: &account,
                profile,
                domain: "local-group",
                project: &cfg.project,
                repository: repo,
                trust_epoch: &trust,
                registry_context: "npm-public-offline-scripts-disabled",
            };
            let managed = namespace.join("node");
            let context =
                node::Context { scope: &scope, toolchain: &tools, managed_root: &managed, reuse_allowed: true };
            let root = node::scope_storage_root(&managed, &scope).ok_or(DENIED)?;
            if option == OptionId::Restore {
                if !root.is_dir() {
                    return Err("No verified snapshot is available for this recipe. Nothing was installed.".into());
                }
                export(binding, &cfg.revision, None, quick)?;
                node::restore(&context, &checkout.root, allowed).map_err(snapshot_error).map(|()| "restored")
            } else {
                export(binding, &cfg.revision, Some(source), quick)?;
                if !allowed() {
                    return Err(DENIED.into());
                }
                safe_dir(&managed)?;
                safe_dir(&root)?;
                let cache = root.join("npm-cache");
                safe_dir(&cache)?;
                // No provisioning endpoint: this is an empty read-only cache
                // unless provisioned independently by the trusted operator.
                node::publish_offline_seed(&context, source, true, allowed, |cmd| run_seed(n, cmd, &cache, allowed))
                    .map_err(snapshot_error)
                    .map(|()| "seeded")
            }
        }
        OptionId::WarmRust => {
            let r = cfg.rust.as_ref().ok_or(DENIED)?;
            export(binding, &cfg.revision, Some(source), quick)?;
            if !allowed() {
                return Err(DENIED.into());
            }
            let settings = ctx.profiles.active_stores().1.settings.store.get();
            let scope = rust::Scope::for_group(
                &settings,
                rust::Membership {
                    principal: &account,
                    profile,
                    managed_project: &cfg.project,
                    workspace: wid,
                    repo,
                    trust: &trust,
                    sources: "locked-offline-no-credentials",
                },
            )
            .map_err(|_| DENIED)?;
            let request = rust::Request {
                scope,
                checkout: checkout.key.clone(),
                revision: cfg.revision.clone(),
                approval: binding.id.clone(),
                source: source.to_path_buf(),
                vendor: None,
                purpose: rust::Purpose::Warm,
                cache: rust::Cache::Local,
            };
            let policy = Arc::new(WarmPolicy {
                expected: request.clone(),
                authorization: auth.clone(),
                source: identity(source)?,
            });
            let service = rust::Service::new(
                namespace.join("rust"),
                r.tools(digest(&json!([r.build_identity, binding.rust_stamp]))),
                policy,
            );
            match runtime.block_on(service.start(request).map_err(|_| SELECT)?.wait()) {
                rust::State::Compiled { .. } if allowed() => Ok("compiled"),
                _ => Err(SELECT.into()),
            }
        }
    };
    stage.close().map_err(|_| SELECT)?;
    lease.finish().map_err(|_| SELECT)?;
    result
}

fn snapshot_error(e: node::Unavailable) -> String {
    match e {
        node::Unavailable::Missing => "No verified snapshot is available for this recipe. Nothing was installed.",
        node::Unavailable::SeedInstallFailed => {
            "The scripts-disabled offline seed did not complete. Nothing was published."
        }
        _ => SELECT,
    }
    .into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_live_child_entries_may_disappear_during_charge() {
        let temp = tempfile::tempdir().unwrap();
        let entry = temp.path().join("npm-temp");
        fs::write(&entry, b"temporary").unwrap();
        let child = fs::read_dir(temp.path()).unwrap().next().unwrap().unwrap();
        fs::remove_file(&entry).unwrap();
        assert!(matches!(charge_entry(fs::symlink_metadata(child.path()), true), Some(None)));
        assert!(charge_entry(fs::symlink_metadata(child.path()), false).is_none());
        assert!(charge_entry(Err::<(), _>(io::ErrorKind::PermissionDenied.into()), true).is_none());
        assert!(tree_charge(&entry, MIB, 100, true).is_none());
        fs::write(&entry, b"retained").unwrap();
        assert!(tree_charge(temp.path(), 4096, 100, true).is_none());
    }

    #[test]
    #[ignore = "requires the operator-pinned Node from the live npm fixture"]
    fn node_bootstrap_keeps_seed_permissions_scoped() {
        let n: Node = serde_json::from_str(&std::env::var("NEKKO_TEST_DEPENDENCY_NODE").unwrap()).unwrap();
        let temp = tempfile::tempdir_in("/private/tmp").unwrap();
        let root = canonical(temp.path()).unwrap();
        let stage = root.join("stage");
        let install = stage.join("install");
        let home = stage.join("home");
        let cache = root.join("cache");
        let checkout = root.join("checkout");
        for dir in [&stage, &install, &home, &cache, &checkout] {
            fs::create_dir(dir).unwrap();
        }
        fs::write(cache.join("input"), "cache fixture").unwrap();
        fs::write(checkout.join("input"), "checkout fixture").unwrap();
        verify_node(&n, &checkout, &|| true).unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let policy = node_profile(&n, Some((&stage, &cache))).unwrap();
        let output = sandboxed_node(&n, &policy)
            .current_dir(&install)
            .env("HOME", &home)
            .args([
                "-e",
                r#"
                const assert = require('node:assert/strict');
                const fs = require('node:fs');
                const { spawnSync } = require('node:child_process');
                const net = require('node:net');
                const [cache, checkout, port] = process.argv.slice(1);
                const denied = e => ['EACCES', 'EPERM'].includes(e.code);
                assert.equal(process.env.OPENSSL_CONF, '/dev/null');
                assert.equal(fs.readFileSync(`${cache}/input`, 'utf8'), 'cache fixture');
                fs.writeFileSync('output', 'install fixture');
                assert.throws(() => fs.writeFileSync(`${cache}/input`, 'changed'), denied);
                assert.throws(() => fs.readFileSync(`${checkout}/input`), denied);
                assert.throws(() => fs.writeFileSync(`${checkout}/output`, 'changed'), denied);
                assert.ok(denied(spawnSync('/usr/bin/true').error));
                const socket = net.connect({host: '127.0.0.1', port: Number(port)});
                socket.on('connect', () => assert.fail('loopback must stay denied'));
                socket.on('error', e => assert.ok(denied(e), String(e)));
                socket.setTimeout(2000, () => assert.fail('expected a sandbox denial'));
            "#,
                text(&cache).unwrap(),
                text(&checkout).unwrap(),
                &listener.local_addr().unwrap().port().to_string(),
            ])
            .output()
            .unwrap();
        assert!(output.status.success(), "{}: {}", output.status, String::from_utf8_lossy(&output.stderr));
        assert_eq!(fs::read_to_string(install.join("output")).unwrap(), "install fixture");
        assert_eq!(fs::read_to_string(cache.join("input")).unwrap(), "cache fixture");
        assert!(!checkout.join("output").exists());
    }
}
