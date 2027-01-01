//! Managed dependency launch policy. A repository group is not a security domain.
//! These checks authorize only the daemon's managed shell path, not other host tools.

use nekko_tools::{Confinement, ManagedShell};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs::{self, Metadata};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub(crate) mod pilots;
#[cfg(target_os = "macos")]
mod project_cache;

pub const CHANNEL: &str = "chat:prepareDependencies";
const PREFIX: &str = ".nekko-managed-worktrees-v1-";
const UNAVAILABLE: &str =
    "Managed dependencies require a supported, daemon-owned worktree. No host cache fallback was used.";
const MEMBERSHIP: &str = "The saved workspace does not have one valid dependency project group.";

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or_default()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Project<'a> {
    id: &'a str,
    reuse: bool,
}

fn safe_id(id: &str) -> bool {
    id.strip_prefix("dp_")
        .is_some_and(|v| v.len() == 32 && v.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
}

fn project<'a>(settings: &'a Value, workspace: &str) -> Result<Option<Project<'a>>, String> {
    let Some(entries) = settings.get("dependencyProjects") else { return Ok(None) };
    let entries = entries.as_array().ok_or(MEMBERSHIP)?;
    let mut result = None;
    for row in entries {
        let ids = row.get("workspaceIds").and_then(Value::as_array).ok_or(MEMBERSHIP)?;
        if !ids.iter().any(|id| id.as_str() == Some(workspace)) {
            continue;
        }
        let id = s(row, "id");
        let reuse = s(row, "reuse");
        if !safe_id(id)
            || s(row, "name").trim().is_empty()
            || s(row, "boundary") != "group"
            || !matches!(reuse, "private" | "project")
            || entries.iter().filter(|r| s(r, "id") == id).count() != 1
            || ids.iter().any(|id| id.as_str().is_none_or(str::is_empty))
            || ids.iter().enumerate().any(|(i, id)| ids[..i].contains(id))
            || result.is_some()
        {
            return Err(MEMBERSHIP.into());
        }
        result = Some(Project { id, reuse: reuse == "project" });
    }
    Ok(result)
}

fn opted_in(session: &Value, id: &str, settings: &Value) -> Result<bool, String> {
    let group = project(settings, id)?;
    if let Some(checkout) = session.get("gitWorktrees").and_then(|m| m.get(id)) {
        if let Some(marker) = checkout.get("managedProjectId") {
            return match group {
                Some(group) if marker.as_str() == Some(group.id) => Ok(true),
                _ => Err(MEMBERSHIP.into()),
            };
        }
        // Existing ordinary checkouts are not upgraded in place. A reserved
        // path without its marker is not a valid legacy checkout.
        return if ["root", "path"].iter().any(|k| reserved(Path::new(s(checkout, k)))) {
            Err(UNAVAILABLE.into())
        } else {
            Ok(false)
        };
    }
    Ok(group.is_some())
}

fn managed_project<'a>(session: &Value, settings: &'a Value) -> Result<Option<&'a str>, String> {
    let mut managed = None;
    let mut legacy = false;
    for id in crate::worktrees::session_workspace_ids(session) {
        if !opted_in(session, &id, settings)? {
            legacy = true;
            continue;
        }
        let group = project(settings, &id)?.ok_or(MEMBERSHIP)?;
        if settings.as_object().and_then(|s| nekko_settings::saved_workspace_path(s, &id)).is_none() {
            return Err(MEMBERSHIP.into());
        }
        if managed.replace(group.id).is_some_and(|previous| previous != group.id) {
            return Err("Use separate chats for folders in different dependency projects. No setup was started.".into());
        }
    }
    if managed.is_some() && legacy {
        return Err("Use separate chats for managed and legacy folders. No setup was started.".into());
    }
    Ok(managed)
}

pub fn managed(session: &Value, settings: &Value) -> Result<bool, String> {
    Ok(managed_project(session, settings)?.is_some())
}

pub fn check_route(session: &Value, settings: &Value, provider: &str, admitted: bool) -> Result<bool, String> {
    if !managed(session, settings)? {
        return Ok(false);
    }
    if !admitted
        || matches!(provider, "claude-code" | "acp-agent")
        || crate::worktrees::execution_mode(session) != "worktree"
        || nekko_js::truthy(session.get("incognito"))
        || crate::connections::offline(session)
    {
        return Err("This route does not support managed dependency worktrees. Use a local daemon worktree with built-in tools.".into());
    }
    require_runner()?;
    Ok(true)
}

fn require_runner() -> Result<(), String> {
    if matches!(nekko_tools::confinement_support(), nekko_tools::ConfinementSupport::Seatbelt) {
        Ok(())
    } else {
        Err(UNAVAILABLE.into())
    }
}

fn reserved(path: &Path) -> bool {
    path.components().any(|c| c.as_os_str().to_string_lossy().to_ascii_lowercase().starts_with(PREFIX))
}

pub fn reserved_cwd(cwd: &str) -> bool {
    reserved(Path::new(cwd)) || fs::canonicalize(cwd).is_ok_and(|p| reserved(&p))
}

pub fn verify_prepared(before: &Value, session: &Value, settings: &Value) -> Result<(), String> {
    managed(before, settings)?;
    managed(session, settings)?;
    for id in crate::worktrees::session_workspace_ids(session) {
        if opted_in(before, &id, settings)? && session["gitWorktrees"][&id].get("managedProjectId").is_none() {
            return Err(UNAVAILABLE.into());
        }
    }
    Ok(())
}

fn digest(value: &Value) -> String {
    format!("{:x}", Sha256::digest(value.to_string()))
}

fn text(path: &Path) -> Result<&str, String> {
    path.to_str().filter(|p| !p.chars().any(char::is_control)).ok_or_else(|| UNAVAILABLE.into())
}

fn canonical(path: impl AsRef<Path>) -> Result<PathBuf, String> {
    fs::canonicalize(path).map_err(|_| UNAVAILABLE.into())
}

fn stat(path: &Path) -> Result<Option<Metadata>, String> {
    match fs::symlink_metadata(path) {
        Ok(m) => Ok(Some(m)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(UNAVAILABLE.into()),
    }
}

fn identity(path: &Path) -> Result<Value, String> {
    let m = stat(path)?.filter(Metadata::is_dir).ok_or(UNAVAILABLE)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let created = m.created().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok());
        Ok(json!([m.dev(), m.ino(), m.uid(), created]))
    }
    #[cfg(not(unix))]
    {
        let _ = m;
        Err(UNAVAILABLE.into())
    }
}

fn safe_dir(path: &Path) -> Result<(), String> {
    if stat(path)?.is_none() {
        #[cfg(unix)]
        let made = {
            use std::os::unix::fs::DirBuilderExt;
            fs::DirBuilder::new().mode(0o700).create(path)
        };
        #[cfg(not(unix))]
        let made = fs::create_dir(path);
        if let Err(e) = made
            && e.kind() != std::io::ErrorKind::AlreadyExists
        {
            return Err(UNAVAILABLE.into());
        }
    }
    if !stat(path)?.is_some_and(|m| m.is_dir()) || canonical(path)? != path {
        return Err(UNAVAILABLE.into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let m = fs::metadata(path).map_err(|_| UNAVAILABLE)?;
        // SAFETY: geteuid has no arguments and returns the current process uid.
        if m.uid() != unsafe { libc::geteuid() } || m.mode() & 0o077 != 0 {
            return Err(UNAVAILABLE.into());
        }
    }
    Ok(())
}

fn without_markers(path: &Path, names: &[&str]) -> Result<(), String> {
    for name in names {
        if stat(&path.join(name))?.is_some() {
            return Err("Managed dependency settings or ancestor dependencies would override this checkout. Remove the override or use a legacy checkout.".into());
        }
    }
    Ok(())
}

fn git(path: &Path, args: &[&str]) -> Result<String, String> {
    crate::worktrees::git(text(path)?, args).map_err(|_| UNAVAILABLE.into())
}

#[derive(Debug)]
struct Checkout {
    root: PathBuf,
    cwd: PathBuf,
    source: PathBuf,
    project: String,
    key: String,
    project_reuse: bool,
    #[cfg(target_os = "macos")]
    principal: u32,
    #[cfg(target_os = "macos")]
    profile: PathBuf,
    #[cfg(target_os = "macos")]
    repo: Value,
    #[cfg(target_os = "macos")]
    branch: String,
    #[cfg(target_os = "macos")]
    stacked: bool,
}

fn resolve(session: &Value, settings: &Value, profile_dir: &Path, id: &str) -> Result<Checkout, String> {
    resolve_with(session, settings, profile_dir, id, crate::worktrees::managed::verify_launch)
}

fn resolve_with(
    session: &Value,
    settings: &Value,
    profile_dir: &Path,
    id: &str,
    verify: impl FnOnce(&Value, &Value) -> Result<(), String>,
) -> Result<Checkout, String> {
    if !crate::worktrees::session_workspace_ids(session).iter().any(|w| w == id) || !opted_in(session, id, settings)? {
        return Err(UNAVAILABLE.into());
    }
    let project = project(settings, id)?.ok_or(MEMBERSHIP)?;
    if managed_project(session, settings)? != Some(project.id) {
        return Err(MEMBERSHIP.into());
    }
    let row = &session["gitWorktrees"][id];
    if row.get("followUpFrom").is_some() {
        return Err("Open the restored checkout with a read-only project tool, then review its saved setup.".into());
    }
    if s(row, "managedProjectId") != project.id {
        return Err(UNAVAILABLE.into());
    }
    verify(session, row)?;
    let (root, cwd, source) =
        (canonical(s(row, "root"))?, canonical(s(row, "path"))?, canonical(s(row, "sourceRoot"))?);
    let configured = settings["workspaces"].as_array().ok_or(MEMBERSHIP)?;
    let mut saved = configured.iter().filter(|r| s(r, "id") == id);
    let saved_path = canonical(s(saved.next().ok_or(MEMBERSHIP)?, "path"))?;
    if saved.next().is_some()
        || root == source
        || root.starts_with(&source)
        || source.starts_with(&root)
        || !reserved(&root)
        || Path::new(s(row, "root")) != root
        || Path::new(s(row, "path")) != cwd
        || saved_path.strip_prefix(&source).ok().and_then(|rel| root.join(rel).eq(&cwd).then_some(())).is_none()
    {
        return Err(UNAVAILABLE.into());
    }
    let common = |dir: &Path| -> Result<PathBuf, String> {
        let common = git(dir, &["rev-parse", "--git-common-dir"])?;
        canonical(dir.join(common))
    };
    let common_dir = common(&source)?;
    let admin = canonical(root.join(git(&root, &["rev-parse", "--git-dir"])?))?;
    let repo = json!([text(&common_dir)?, identity(&common_dir)?]);
    let scope = canonical(profile_dir)?;
    let checkout = json!([
        text(&scope)?,
        s(session, "profileId"),
        project.id,
        repo,
        text(&root)?,
        identity(&root)?,
        identity(&admin)?
    ]);
    Ok(Checkout {
        root,
        cwd,
        source,
        project: project.id.into(),
        key: digest(&checkout),
        project_reuse: project.reuse,
        // SAFETY: geteuid takes no arguments and returns the daemon's local principal.
        #[cfg(target_os = "macos")]
        principal: unsafe { libc::geteuid() },
        #[cfg(target_os = "macos")]
        profile: scope,
        #[cfg(target_os = "macos")]
        repo,
        #[cfg(target_os = "macos")]
        branch: format!("refs/heads/{}", s(row, "branch")),
        #[cfg(target_os = "macos")]
        stacked: session.get("gitStackParent").is_some_and(|p| !p.is_null()),
    })
}

struct Launch {
    managed: nekko_tools::ManagedLaunch,
    #[cfg(target_os = "macos")]
    project_cache: Option<(project_cache::Input, PathBuf)>,
}

fn launch(
    checkout: &Checkout,
    command_cwd: &Path,
    profile_dir: &Path,
    deny: &nekko_tools::DenySet,
    states: &SetupStates,
) -> Result<Launch, String> {
    require_runner()?;
    // Inspect the actual cwd's ancestor chain (Cargo reads ancestor config;
    // npm/pnpm can pick up other project configuration there too).
    let host_home = std::env::var_os("HOME").map(PathBuf::from).filter(|p| p.is_absolute());
    let host_home_real = host_home.as_ref().and_then(|p| canonical(p).ok());
    for ancestor in command_cwd.ancestors() {
        without_markers(
            ancestor,
            &[".pnpmfile.cjs", "pnpmfile.cjs", "uv.toml", ".cargo/config", ".cargo/config.toml"],
        )?;
        // npm's explicitly disabled user config is not a project override.
        if host_home_real.as_deref() != Some(ancestor) {
            without_markers(ancestor, &[".npmrc"])?;
        }
        if ancestor.starts_with(&checkout.root) {
            for name in ["node_modules", ".venv", "target", ".pnp.cjs", ".pnp.js", ".pnp.loader.mjs"] {
                let path = ancestor.join(name);
                if stat(&path)?.is_some_and(|m| !m.is_dir()) {
                    return Err("Managed dependency outputs cannot use redirected paths.".into());
                }
            }
        }
    }
    let scope = canonical(profile_dir)?;
    let base = scope.join("dependency-cache");
    let version = base.join("v1");
    #[cfg(target_os = "macos")]
    let input = project_cache::Input::resolve(checkout, command_cwd);
    #[cfg(target_os = "macos")]
    let (private, key) = match &input {
        Some(input) => (version.join("project-copies"), digest(&json!([checkout.key, input.key()]))),
        None => (version.join("private"), checkout.key.clone()),
    };
    #[cfg(not(target_os = "macos"))]
    let (private, key) = {
        let _ = states;
        (version.join("private"), checkout.key.clone())
    };
    let root = private.join(key);
    let home = root.join("home");
    let tmp = root.join("tmp");
    for p in [&base, &version, &private, &root, &home, &tmp] {
        safe_dir(p)?;
    }
    for path in ["npm", "pnpm", "uv", "pip", "cargo", "xdg-cache", "xdg-config", "xdg-data", "xdg-state"] {
        safe_dir(&root.join(path))?;
    }
    // Cargo has no independent source-cache root: never share its home/config.
    // Refuse persisted Cargo config even in an otherwise private cache.
    without_markers(&root.join("cargo"), &["config", "config.toml", "credentials", "credentials.toml"])?;
    // npm rejects loading the same configuration pathname twice. The second
    // disabled source must be distinct and outside both writable roots.
    const NPM_GLOBAL_CONFIG: &str = "/private/var/empty/nekko-managed-npmrc";
    if stat(Path::new(NPM_GLOBAL_CONFIG))?.is_some() {
        return Err(UNAVAILABLE.into());
    }
    let mut env = Vec::new();
    for (k, p) in [
        ("HOME", home),
        ("TMPDIR", tmp.clone()),
        ("TMP", tmp.clone()),
        ("TEMP", tmp),
        ("XDG_CACHE_HOME", root.join("xdg-cache")),
        ("XDG_CONFIG_HOME", root.join("xdg-config")),
        ("XDG_DATA_HOME", root.join("xdg-data")),
        ("XDG_STATE_HOME", root.join("xdg-state")),
        ("npm_config_cache", root.join("npm")),
        ("npm_config_store_dir", root.join("pnpm")),
        ("npm_config_prefix", checkout.root.join(".nekko-dependencies/npm-prefix")),
        ("UV_CACHE_DIR", root.join("uv")),
        ("UV_TOOL_DIR", checkout.root.join(".nekko-dependencies/uv-tools")),
        ("UV_PYTHON_INSTALL_DIR", checkout.root.join(".nekko-dependencies/uv-python")),
        ("PIP_CACHE_DIR", root.join("pip")),
        ("PYTHONUSERBASE", checkout.root.join(".nekko-dependencies/python-user")),
        ("UV_PROJECT_ENVIRONMENT", checkout.cwd.join(".venv")),
        ("CARGO_HOME", root.join("cargo")),
        ("CARGO_TARGET_DIR", checkout.root.join("target")),
        ("CARGO_BUILD_BUILD_DIR", checkout.root.join("target")),
        ("CARGO_INSTALL_ROOT", checkout.root.join(".nekko-dependencies/cargo-install")),
    ] {
        env.push((k.to_string(), Some(text(&p)?.to_owned())));
    }
    for (k, v) in [
        ("npm_config_userconfig", "/dev/null"),
        ("npm_config_globalconfig", NPM_GLOBAL_CONFIG),
        ("npm_config_registry", "https://registry.npmjs.org/"),
        ("npm_config_offline", "true"),
        ("npm_config_audit", "false"),
        ("npm_config_ignore_scripts", "true"),
        ("npm_config_package_import_method", "copy"),
        ("npm_config_enable_global_virtual_store", "false"),
        ("PIP_CONFIG_FILE", "/dev/null"),
        ("PIP_NO_INDEX", "1"),
        ("PIP_REQUIRE_VIRTUALENV", "1"),
        ("PIP_ONLY_BINARY", ":all:"),
        ("PIP_DISABLE_PIP_VERSION_CHECK", "1"),
        ("PYTHONNOUSERSITE", "1"),
        ("UV_NO_CONFIG", "1"),
        ("UV_OFFLINE", "1"),
        ("UV_LINK_MODE", "copy"),
        ("UV_NO_BUILD", "1"),
        ("UV_PYTHON_DOWNLOADS", "never"),
        ("CARGO_NET_OFFLINE", "true"),
    ] {
        env.push((k.into(), Some(v.into())));
    }
    let paths = std::env::var_os("PATH").unwrap_or_default();
    let paths = std::env::split_paths(&paths).filter(|p| {
        p.is_absolute()
            && p.is_dir()
            && !reserved(p)
            && !p.starts_with(&checkout.root)
            && !p.starts_with(&checkout.source)
            && canonical(p)
                .is_ok_and(|p| !reserved(&p) && !p.starts_with(&checkout.root) && !p.starts_with(&checkout.source))
    });
    let paths = std::env::join_paths(paths.chain([PathBuf::from("/usr/bin"), PathBuf::from("/bin")]))
        .map_err(|_| UNAVAILABLE)?;
    env.push(("PATH".into(), Some(paths.into_string().map_err(|_| UNAVAILABLE)?)));
    // Use a normal installed rustup toolchain without inheriting a compiler server,
    // registry auth, an arbitrary RUSTUP_HOME or a changed default toolchain.
    if let Some(host) = host_home {
        env.push(("RUSTUP_HOME".into(), Some(text(&host.join(".rustup"))?.to_owned())));
    }
    let confinement = Confinement::from_deny(deny).with_managed_shell(ManagedShell::new(
        text(&checkout.root)?,
        text(&base)?,
        text(&root)?,
    )?)?;
    #[cfg(target_os = "macos")]
    let project_cache = input.map(|input| {
        let npm = root.join("npm");
        let _ = input.import(&states.caches, checkout, &npm);
        (input, npm)
    });
    Ok(Launch {
        managed: nekko_tools::ManagedLaunch { env, confinement },
        #[cfg(target_os = "macos")]
        project_cache,
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Status {
    Pending,
    Running,
    Ready,
    Canceled,
    Failed,
}

impl Status {
    fn name(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Running => "running",
            Self::Ready => "ready",
            Self::Canceled => "canceled",
            Self::Failed => "failed",
        }
    }
}

#[derive(Default)]
pub struct SetupStates {
    registry: Mutex<Registry>,
    nonce: std::sync::OnceLock<[u8; 16]>,
    #[cfg(target_os = "macos")]
    caches: project_cache::Stores,
    pub(crate) pilots: pilots::Jobs,
}

#[derive(Default)]
struct Registry {
    jobs: HashMap<String, State>,
    global: Version,
    sessions: HashMap<String, Version>,
    pilot_requests: HashMap<String, usize>,
}

#[derive(Default)]
struct Version {
    epoch: u64,
    changing: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Epoch(u64, u64);

const CHANGED: &str = "Saved dependency setup or its permissions changed. Review the current recipe before proceeding.";

impl Registry {
    fn epoch(&self, sid: &str) -> Result<Epoch, String> {
        let session = self.sessions.get(sid);
        if self.global.changing != 0 || session.is_some_and(|v| v.changing != 0) {
            return Err(CHANGED.into());
        }
        Ok(Epoch(self.global.epoch, session.map_or(0, |v| v.epoch)))
    }
}

struct State {
    profile: String,
    session: String,
    workspace: String,
    approval: String,
    recipe: String,
    status: Status,
    cancel: nekko_tools::Cancel,
    done: nekko_tools::Cancel,
}

pub(crate) struct ScopeChange<'a> {
    states: &'a SetupStates,
    sessions: Option<Vec<String>>,
    done: Vec<nekko_tools::Cancel>,
}

impl ScopeChange<'_> {
    pub(crate) async fn drain(&self) {
        for done in &self.done {
            done.cancelled().await;
        }
    }
}

impl Drop for ScopeChange<'_> {
    fn drop(&mut self) {
        let mut reg = self.states.lock();
        match &self.sessions {
            None => reg.global.changing -= 1,
            Some(ids) => {
                for id in ids {
                    reg.sessions.get_mut(id).expect("registered scope change").changing -= 1;
                }
            }
        }
    }
}

struct PilotRequest<'a>(&'a SetupStates, &'a str);

impl Drop for PilotRequest<'_> {
    fn drop(&mut self) {
        let mut reg = self.0.lock();
        if let Some(count) = reg.pilot_requests.get_mut(self.1) {
            *count -= 1;
            if *count == 0 {
                reg.pilot_requests.remove(self.1);
            }
        }
    }
}

impl SetupStates {
    fn lock(&self) -> std::sync::MutexGuard<'_, Registry> {
        self.registry.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn notice_pilot<'a>(&'a self, sid: &'a str) -> Result<PilotRequest<'a>, String> {
        let mut reg = self.lock();
        reg.epoch(sid)?;
        *reg.pilot_requests.entry(sid.into()).or_default() += 1;
        Ok(PilotRequest(self, sid))
    }

    /// Invalidate reviews before any write and refuse new setup until it finishes.
    /// Don’t wait on a worker under the registry lock: it needs the lock to finish.
    pub(crate) fn change(&self, sessions: Option<Vec<String>>) -> ScopeChange<'_> {
        self.change_scope(sessions, false).expect("revocation does not refuse running jobs")
    }

    /// A move must not carry a chat (or one of its descendants) out from under a worker.
    pub(crate) fn move_scope(&self, sessions: Vec<String>) -> Result<ScopeChange<'_>, String> {
        self.change_scope(Some(sessions), true)
    }

    fn change_scope(&self, sessions: Option<Vec<String>>, moving: bool) -> Result<ScopeChange<'_>, String> {
        let mut reg = self.lock();
        let mut done = Vec::new();
        if moving && sessions.as_ref().is_some_and(|ids| ids.iter().any(|id| reg.pilot_requests.contains_key(id))) {
            return Err("Wait for dependency setup to finish before moving this chat.".into());
        }
        for state in reg.jobs.values() {
            if state.status != Status::Running || sessions.as_ref().is_some_and(|ids| !ids.contains(&state.session)) {
                continue;
            }
            if moving {
                return Err("Wait for dependency setup to finish before moving this chat.".into());
            }
            state.cancel.cancel();
            done.push(state.done.clone());
        }
        let advance = |v: &mut Version| {
            v.epoch += 1;
            v.changing += 1;
        };
        match &sessions {
            None => advance(&mut reg.global),
            Some(ids) => {
                for id in ids {
                    advance(reg.sessions.entry(id.clone()).or_default());
                }
            }
        }
        Ok(ScopeChange { states: self, sessions, done })
    }

    fn status(&self, key: &str, recipe: &str) -> Status {
        self.lock()
            .jobs
            .get(key)
            .filter(|s| s.recipe == recipe || s.status == Status::Running)
            .map_or(Status::Pending, |s| s.status)
    }

    fn begin(&self, key: &str, binding: &Binding, epoch: Epoch) -> Result<Result<SetupRun<'_>, Status>, String> {
        let mut reg = self.lock();
        if reg.epoch(&binding.session)? != epoch {
            return Err(CHANGED.into());
        }
        if let Some(s) = reg.jobs.get(key)
            && (s.status == Status::Running || (s.recipe == binding.recipe && s.status == Status::Ready))
        {
            return Ok(Err(s.status));
        }
        let cancel = nekko_tools::Cancel::new();
        reg.jobs.insert(
            key.into(),
            State {
                profile: binding.profile.clone(),
                session: binding.session.clone(),
                workspace: binding.workspace.clone(),
                approval: binding.approval.clone(),
                recipe: binding.recipe.clone(),
                status: Status::Running,
                cancel: cancel.clone(),
                done: nekko_tools::Cancel::new(),
            },
        );
        Ok(Ok(SetupRun { states: self, key: key.into(), cancel, finished: false }))
    }

    pub fn cancel_session(&self, session: &str) {
        self.pilots.cancel_session(session);
        for s in self.lock().jobs.values() {
            if s.session == session && s.status == Status::Running {
                s.cancel.cancel();
            }
        }
    }

    fn cancel(&self, profile: &str, sid: &str, wid: &str, approval: &str) -> bool {
        let reg = self.lock();
        if let Some(s) = reg.jobs.values().find(|s| {
            s.status == Status::Running
                && s.profile == profile
                && s.session == sid
                && s.workspace == wid
                && s.approval == approval
        }) {
            s.cancel.cancel();
            return true;
        }
        false
    }
}

struct Binding {
    profile: String,
    session: String,
    workspace: String,
    approval: String,
    recipe: String,
}

fn approval_id(
    nonce: &[u8; 16],
    epoch: Epoch,
    profile: &str,
    sid: &str,
    wid: &str,
    recipe: &str,
    scope: &Value,
) -> String {
    digest(&json!(["saved-dependency-setup-v1", nonce, epoch.0, epoch.1, profile, sid, wid, recipe, scope]))
}

struct SetupRun<'a> {
    states: &'a SetupStates,
    key: String,
    cancel: nekko_tools::Cancel,
    finished: bool,
}
impl SetupRun<'_> {
    fn finish(&mut self, ok: bool) -> Status {
        let mut reg = self.states.lock();
        let s = reg.jobs.get_mut(&self.key).expect("running setup remains registered");
        s.status = if self.cancel.is_cancelled() {
            Status::Canceled
        } else if ok {
            Status::Ready
        } else {
            Status::Failed
        };
        self.finished = true;
        s.done.cancel();
        s.status
    }
}
impl Drop for SetupRun<'_> {
    fn drop(&mut self) {
        if !self.finished {
            self.cancel.cancel();
            self.finish(false);
        }
    }
}

struct Recipe {
    id: String,
    steps: Vec<(String, PathBuf, String)>,
    head: String,
}
fn recipe(checkout: &Checkout, session: &Value, settings: &Value) -> Result<Recipe, String> {
    let mut steps = Vec::new();
    let mut seen = HashSet::new();
    for id in crate::worktrees::session_workspace_ids(session) {
        let row = &session["gitWorktrees"][&id];
        if Path::new(s(row, "root")) != checkout.root {
            continue;
        }
        if s(row, "managedProjectId") != checkout.project || !opted_in(session, &id, settings)? {
            return Err(MEMBERSHIP.into());
        }
        let command = settings["workspaces"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|w| s(w, "id") == id)
            .map(|w| s(w, "worktreeSetup").trim())
            .unwrap_or_default();
        if !command.is_empty() {
            let path = canonical(s(row, "path"))?;
            if !path.starts_with(&checkout.root) {
                return Err(UNAVAILABLE.into());
            }
            if seen.insert((path.clone(), command)) {
                steps.push((id, path, command.to_owned()));
            }
        }
    }
    let head = git(&checkout.root, &["rev-parse", "HEAD"])?;
    Ok(Recipe { id: digest(&json!([checkout.key, checkout.project_reuse, head, steps])), steps, head })
}

/// Called after shell guardrail/approval checks, for the actual working directory.
pub fn for_command(
    session: &Value,
    settings: &Value,
    profile_dir: &Path,
    states: &SetupStates,
    cwd: &str,
    required: bool,
    deny: &nekko_tools::DenySet,
) -> Result<Option<nekko_tools::ManagedLaunch>, String> {
    if !managed(session, settings)? {
        if reserved_cwd(cwd) {
            return Err(UNAVAILABLE.into());
        }
        return Ok(None);
    }
    let cwd = canonical(cwd)?;
    let mut selected = None;
    for id in crate::worktrees::session_workspace_ids(session) {
        if !opted_in(session, &id, settings)? {
            continue;
        }
        let row = &session["gitWorktrees"][&id];
        let path = Path::new(s(row, "path"));
        if !path.as_os_str().is_empty() && cwd.starts_with(path) {
            let depth = path.components().count();
            if selected.as_ref().is_none_or(|(_, best)| depth > *best) {
                selected = Some((id, depth));
            }
        }
    }
    if let Some((id, _)) = selected {
        let checkout = resolve(session, settings, profile_dir, &id)?;
        if !cwd.starts_with(&checkout.cwd) {
            return Err(UNAVAILABLE.into());
        }
        if required {
            let recipe = recipe(&checkout, session, settings)?;
            if !recipe.steps.is_empty() && states.status(&checkout.key, &recipe.id) != Status::Ready {
                return Err("Saved dependency setup has not succeeded for this checkout and revision. Ask the user to prepare dependencies, then retry.".into());
            }
        }
        return launch(&checkout, &cwd, profile_dir, deny, states).map(|launch| Some(launch.managed));
    }
    Err("Choose a saved managed workspace in this chat for the shell command.".into())
}

const SESSION_SCOPE: &[&str] = &[
    "profileId",
    "workspaceId",
    "supportingWorkspaceIds",
    "gitWorktrees",
    "gitStackParent",
    "executionMode",
    "gitIsolation",
    "offline",
    "incognito",
    "archivedAt",
    "providerId",
    "provider",
];

pub(crate) fn changes_session_scope(options: &Value) -> bool {
    SESSION_SCOPE.iter().any(|key| options.get(*key).is_some())
}

fn provider<'a>(session: &'a Value, settings: &'a Value) -> &'a str {
    let id = s(session, "providerId");
    settings["providers"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|p| !id.is_empty() && s(p, "id") == id)
        .map_or(s(session, "provider"), |p| s(p, "kind"))
}

struct Review {
    session: Value,
    settings: std::sync::Arc<Value>,
    deny: nekko_tools::DenySet,
    scope: Value,
}

fn review(
    ctx: &crate::routes::Ctx,
    profile: &str,
    sid: &str,
    stores: &crate::profiles::ProfileStores,
) -> Result<Review, String> {
    if ctx.profiles.active() != profile || !ctx.profiles.holds(profile, sid) {
        return Err("Open this chat's profile to manage its dependency setup.".into());
    }
    if ctx.profiles.is_flat() && ctx.profiles.ids().len() > 1 {
        return Err("Restart Nekko Agent to finish separating profile settings before preparing dependencies.".into());
    }
    let session = stores.sessions.meta(sid).filter(|m| m.messages_array).ok_or("Session not found.")?.into_value();
    let settings = stores.settings.store.shared();
    if s(&session, "id") != sid
        || nekko_js::truthy(session.get("archivedAt"))
        || !check_route(&session, &settings, provider(&session, &settings), true)?
    {
        return Err(UNAVAILABLE.into());
    }
    let deny = ctx.profiles.deny_for(profile);
    let folders = crate::worktrees::session_workspace_ids(&session);
    let workspaces = settings["workspaces"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|row| folders.iter().any(|id| id == s(row, "id")))
        .map(|row| json!([row["id"], row["path"], row["worktreeSetup"]]))
        .collect::<Vec<_>>();
    let scope = json!([
        SESSION_SCOPE.iter().map(|key| &session[*key]).collect::<Vec<_>>(),
        folders.iter().map(|id| project(&settings, id).ok().flatten().map(|g| (g.id, g.reuse))).collect::<Vec<_>>(),
        workspaces,
        provider(&session, &settings),
        deny.roots().map(|r| (&r.root, &r.owner)).collect::<Vec<_>>()
    ]);
    Ok(Review { session, settings, deny, scope })
}

// Keep polling the runner after revocation so its cancellation path reaps the
// process group. Dropping the runner future is not a substitute for cleanup.
async fn while_authorized<T, F: std::future::Future<Output = bool>>(
    work: impl std::future::Future<Output = T>,
    cancel: &nekko_tools::Cancel,
    mut current: impl FnMut() -> F,
) -> T {
    let mut work = std::pin::pin!(work);
    loop {
        tokio::select! {
            result = &mut work => return result,
            _ = cancel.cancelled() => return work.await,
            _ = tokio::time::sleep(std::time::Duration::from_millis(250)) => {
                let authorized = tokio::select! {
                    result = &mut work => return result,
                    _ = cancel.cancelled() => return work.await,
                    authorized = current() => authorized,
                };
                if !authorized {
                    cancel.cancel();
                    return work.await;
                }
            }
        }
    }
}

pub async fn route(ctx: &crate::routes::Ctx, args: &[Value]) -> Result<Value, String> {
    let [input] = args else { return Err("Dependency preparation needs one request.".into()) };
    let (sid, id, action) = (s(input, "sessionId"), s(input, "workspaceId"), s(input, "action"));
    let states = &ctx.turns.dependency_setup;
    if pilots::pilot_action(CHANNEL, args) {
        let _pilot = if action == "pilot" { Some(states.notice_pilot(sid)?) } else { None };
        return pilots::route(ctx, input).await;
    }
    let storage = matches!(action, "storage" | "clearIdle" | "setBudget");
    if !(storage || matches!(action, "status" | "run" | "cancel")) || !nekko_store::valid_id(sid) {
        return Err("Choose a valid chat, workspace and dependency setup action.".into());
    }
    let (profile, stores) = ctx.profiles.active_stores();
    if action == "cancel" && ctx.profiles.holds(&profile, sid) && pilots::cancel(ctx, &profile, sid, id, input) {
        return Ok(json!({"status": "canceling", "recipeId": s(input, "recipeId")}));
    }
    let epoch = states.lock().epoch(sid)?;
    let data = stores.scope.dir();
    let Review { session, settings, deny, scope } = review(ctx, &profile, sid, &stores)?;
    let checkout = resolve(&session, &settings, data, id)?;
    if storage {
        #[cfg(target_os = "macos")]
        {
            let states = states.clone();
            let input = input.clone();
            let sid = sid.to_owned();
            return tokio::task::spawn_blocking(move || {
                if states.lock().epoch(&sid)? != epoch {
                    return Err(CHANGED.into());
                }
                states.caches.action(&checkout, &input)
            })
            .await
            .map_err(|_| UNAVAILABLE.to_owned())?;
        }
        #[cfg(not(target_os = "macos"))]
        return Err(UNAVAILABLE.into());
    }
    let recipe = recipe(&checkout, &session, &settings)?;
    #[cfg(target_os = "macos")]
    let uses_project = project_cache::Input::resolve(&checkout, &checkout.cwd).is_some();
    #[cfg(not(target_os = "macos"))]
    let uses_project = false;
    let nonce = match states.nonce.get() {
        Some(nonce) => nonce,
        None => {
            let mut nonce = [0; 16];
            getrandom::fill(&mut nonce).map_err(|_| UNAVAILABLE)?;
            states.nonce.get_or_init(|| nonce)
        }
    };
    let binding = Binding {
        profile: profile.clone(),
        session: sid.into(),
        workspace: id.into(),
        recipe: recipe.id.clone(),
        approval: approval_id(nonce, epoch, &profile, sid, id, &recipe.id, &scope),
    };
    let show = |status: Status| {
        json!({ "status": status.name(), "recipeId": binding.approval,
        "reuse": if uses_project { "project" } else { "private" }, "projectReusePending": false,
        "steps": recipe.steps.iter().map(|(id, cwd, command)| json!({"workspaceId": id, "cwd": cwd, "command": command})).collect::<Vec<_>>() })
    };
    if states.lock().epoch(sid)? != epoch {
        return Err(CHANGED.into());
    }
    if recipe.steps.is_empty() {
        return Ok(show(Status::Ready));
    }
    if action == "status" {
        return Ok(show(states.status(&checkout.key, &recipe.id)));
    }
    if s(input, "recipeId") != binding.approval {
        return Err(CHANGED.into());
    }
    if action == "cancel" {
        states.cancel(&profile, sid, id, &binding.approval);
        return Ok(show(states.status(&checkout.key, &recipe.id)));
    }
    if input.get("confirm") != Some(&Value::Bool(true)) {
        return Err("Confirm the reviewed saved dependency setup before running it.".into());
    }
    let mut run = match states.begin(&checkout.key, &binding, epoch)? {
        Ok(r) => r,
        Err(status) => return Ok(show(status)),
    };
    // Route writes revoke immediately. Also re-read the authorization during
    // the command for changes outside those routes (e.g. a sync or Git write).
    let current = |full: bool| {
        let (ctx, profile, sid, stores, id, scope, deny, key, root, head, recipe_id) = (
            ctx.clone(),
            profile.clone(),
            sid.to_owned(),
            stores.clone(),
            id.to_owned(),
            scope.clone(),
            deny.clone(),
            checkout.key.clone(),
            checkout.root.clone(),
            recipe.head.clone(),
            recipe.id.clone(),
        );
        async move {
            tokio::task::spawn_blocking(move || {
                let Ok(live) = review(&ctx, &profile, &sid, &stores) else { return false };
                if live.scope != scope || live.deny != deny {
                    return false;
                }
                if !full {
                    return git(&root, &["rev-parse", "HEAD"]).is_ok_and(|current| current == head);
                }
                resolve(&live.session, &live.settings, stores.scope.dir(), &id).is_ok_and(|live_checkout| {
                    live_checkout.key == key
                        && self::recipe(&live_checkout, &live.session, &live.settings).is_ok_and(|r| r.id == recipe_id)
                })
            })
            .await
            .unwrap_or(false)
        }
    };
    for (folder, cwd, command) in &recipe.steps {
        if run.cancel.is_cancelled() || !current(true).await {
            run.cancel.cancel();
            return Ok(show(run.finish(false)));
        }
        let launch = {
            let (session, settings, data, folder, cwd, deny, states) = (
                session.clone(),
                settings.clone(),
                data.to_path_buf(),
                folder.clone(),
                cwd.clone(),
                deny.clone(),
                states.clone(),
            );
            tokio::task::spawn_blocking(move || {
                let step = resolve(&session, &settings, &data, &folder)?;
                launch(&step, &cwd, &data, &deny, &states)
            })
            .await
            .map_err(|_| UNAVAILABLE.to_owned())??
        };
        let ok = while_authorized(
            crate::admission::run_managed_setup(
                &ctx.turns,
                sid,
                folder,
                text(cwd)?,
                command,
                &run.cancel,
                &launch.managed,
            ),
            &run.cancel,
            || current(false),
        )
        .await;
        if !ok || run.cancel.is_cancelled() {
            return Ok(show(run.finish(false)));
        }
        if !current(true).await {
            run.cancel.cancel();
            return Ok(show(run.finish(false)));
        }
        #[cfg(target_os = "macos")]
        if let Some((input, npm)) = launch.project_cache {
            let (profiles, stores, states, sid, folder, profile, cwd, cancel) = (
                ctx.profiles.clone(),
                stores.clone(),
                states.clone(),
                sid.to_owned(),
                folder.clone(),
                profile.clone(),
                cwd.clone(),
                run.cancel.clone(),
            );
            // A detached child can only write the checkout-local npm cache. The
            // daemon copies and verifies exact committed bytes, never the mutable tree.
            tokio::task::spawn_blocking(move || {
                if cancel.is_cancelled() || profiles.active_stores().0 != profile {
                    return;
                }
                let Some(latest) = stores.sessions.get(&sid) else { return };
                let current = stores.settings.store.get();
                let Ok(step) = resolve(&latest, &current, stores.scope.dir(), &folder) else { return };
                if project_cache::Input::resolve(&step, &cwd).as_ref() == Some(&input) {
                    let _ = input.publish(&states.caches, &step, &npm, || {
                        !cancel.is_cancelled()
                            && profiles.active_stores().0 == profile
                            && stores.settings.store.get() == current
                            && stores.sessions.get(&sid).is_some_and(|live| {
                                live["gitWorktrees"] == latest["gitWorktrees"]
                                    && !nekko_js::truthy(live.get("incognito"))
                                    && !crate::connections::offline(&live)
                            })
                    });
                }
            })
            .await
            .map_err(|_| UNAVAILABLE.to_owned())?;
        }
    }
    if !run.cancel.is_cancelled() && !current(true).await {
        run.cancel.cancel();
    }
    Ok(show(run.finish(true)))
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "dp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const B: &str = "dp_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    fn group(id: &str, reuse: &str) -> Value {
        json!({"id": id, "name": "Same name", "boundary": "group", "reuse": reuse, "workspaceIds": ["saved"]})
    }

    #[test]
    fn membership_is_by_saved_id_and_fails_closed() {
        let settings = json!({"dependencyProjects": [group(A, "private")], "workspaces": [{"id":"saved", "path": std::env::temp_dir()}]});
        assert_eq!(project(&settings, "saved"), Ok(Some(Project { id: A, reuse: false })));
        assert_eq!(project(&settings, "other"), Ok(None));
        let session = json!({"workspaceId": "saved", "dependencyProjectId": B});
        assert_eq!(managed(&session, &settings), Ok(true));
        for value in [
            json!(null),
            json!([group(A, "private"), group(B, "private")]),
            json!([group("../../outside", "private")]),
            json!([group(A, "anything")]),
            json!([{"id": A, "name": "Name", "boundary": "separateDomain", "reuse": "private", "workspaceIds": ["saved"]}]),
        ] {
            assert!(managed(&session, &json!({"dependencyProjects": value})).is_err());
        }
        let marker = json!({"workspaceId": "saved", "gitWorktrees": {"saved": {"managedProjectId": B}}});
        assert!(managed(&marker, &settings).is_err());
        let legacy = json!({"workspaceId": "saved", "gitWorktrees": {"saved": {"root": "/tmp/legacy"}}});
        assert_eq!(managed(&legacy, &settings), Ok(false));
        assert!(verify_prepared(&session, &legacy, &settings).is_err());
        assert!(check_route(&session, &settings, "claude-code", true).is_err());
        assert!(check_route(&session, &settings, "anthropic", false).is_err());
    }

    #[test]
    fn rejects_mixed_or_wrong_membership_even_before_worktree_creation() {
        let session = json!({"workspaceId":"saved", "supportingWorkspaceIds":["other"]});
        let mut settings = json!({"dependencyProjects": [group(A, "private"), group(B, "project")],
            "workspaces":[{"id":"saved","path": std::env::temp_dir()}, {"id":"other","path": std::env::temp_dir()}]});
        settings["dependencyProjects"][1]["workspaceIds"] = json!(["other"]);
        assert!(managed(&session, &settings).unwrap_err().contains("different dependency projects"));
        settings["dependencyProjects"] = json!([group(A, "private")]);
        assert!(managed(&session, &settings).unwrap_err().contains("managed and legacy"));
        settings["dependencyProjects"][0]["workspaceIds"] = json!(["saved", "other"]);
        assert_eq!(managed(&session, &settings), Ok(true));
        let mut wrong = session.clone();
        wrong["gitWorktrees"]["other"]["managedProjectId"] = json!(B);
        assert!(managed(&wrong, &settings).is_err());
        settings["workspaces"][1]["id"] = json!("missing");
        assert!(managed(&session, &settings).is_err());
    }

    #[tokio::test]
    async fn scope_revocation_blocks_admission_and_move_until_cleanup() {
        let states = SetupStates::default();
        let epoch = states.lock().epoch("s1").unwrap();
        let binding = binding("s1", "old");
        let mut run = states.begin("checkout", &binding, epoch).unwrap().ok().unwrap();
        let mut other = begin_test(&states, "sibling-checkout", "old", "s2").ok().unwrap();
        assert!(states.move_scope(vec!["parent".into(), "s1".into()]).is_err());
        assert!(!states.cancel("other", "s1", "saved", "reviewed"));
        assert!(!states.cancel("profile", "unrelated", "saved", "reviewed"));
        assert!(!other.cancel.is_cancelled());
        assert!(!states.cancel("profile", "s1", "wrong", "reviewed"));
        assert!(!states.cancel("profile", "s1", "saved", "stale"));
        assert!(!run.cancel.is_cancelled());

        let changed = states.change(Some(vec!["s1".into()]));
        assert!(run.cancel.is_cancelled());
        assert!(states.move_scope(vec!["s1".into()]).is_err());
        assert!(states.begin("checkout", &binding, epoch).is_err());
        assert_eq!(run.finish(true), Status::Canceled);
        changed.drain().await;
        drop(changed);
        let revised = states.lock().epoch("s1").unwrap();
        assert_ne!(revised, epoch);
        assert!(states.begin("checkout", &binding, epoch).is_err());
        let moved = states.move_scope(vec!["s1".into()]).unwrap();
        assert!(states.notice_pilot("s1").is_err());
        drop(moved);
        let pilot = states.notice_pilot("s1").unwrap();
        assert!(states.move_scope(vec!["s1".into()]).is_err());
        drop(pilot);
        let switched = states.change(None);
        assert!(other.cancel.is_cancelled());
        assert_eq!(other.finish(true), Status::Canceled);
        switched.drain().await;
    }

    #[test]
    fn approval_is_bound_to_daemon_profile_chat_workspace_recipe_and_scope() {
        let scope = json!(["managed settings"]);
        let mut nonce = [0; 16];
        let mut other_nonce = [0; 16];
        getrandom::fill(&mut nonce).unwrap();
        getrandom::fill(&mut other_nonce).unwrap();
        let epoch = Epoch(2, 3);
        let original = approval_id(&nonce, epoch, "profile", "chat", "saved", "recipe", &scope);
        for changed in [
            approval_id(&other_nonce, epoch, "profile", "chat", "saved", "recipe", &scope),
            approval_id(&nonce, Epoch(3, 3), "profile", "chat", "saved", "recipe", &scope),
            approval_id(&nonce, Epoch(2, 4), "profile", "chat", "saved", "recipe", &scope),
            approval_id(&nonce, epoch, "other", "chat", "saved", "recipe", &scope),
            approval_id(&nonce, epoch, "profile", "other", "saved", "recipe", &scope),
            approval_id(&nonce, epoch, "profile", "chat", "other", "recipe", &scope),
            approval_id(&nonce, epoch, "profile", "chat", "saved", "other", &scope),
            approval_id(&nonce, epoch, "profile", "chat", "saved", "recipe", &json!(["changed settings"])),
        ] {
            assert_ne!(changed, original);
        }
    }

    #[tokio::test]
    async fn live_scope_loss_cancels_and_awaits_runner() {
        let cancel = nekko_tools::Cancel::new();
        let output = tokio::time::timeout(
            std::time::Duration::from_secs(2),
            while_authorized(
                async {
                    cancel.cancelled().await;
                    "worker reaped"
                },
                &cancel,
                async || false,
            ),
        )
        .await
        .unwrap();
        assert_eq!(output, "worker reaped");
    }

    fn binding(sid: &str, recipe: &str) -> Binding {
        Binding {
            profile: "profile".into(),
            session: sid.into(),
            workspace: "saved".into(),
            recipe: recipe.into(),
            approval: "reviewed".into(),
        }
    }

    fn begin_test<'a>(states: &'a SetupStates, key: &str, recipe: &str, sid: &str) -> Result<SetupRun<'a>, Status> {
        let epoch = states.lock().epoch(sid).unwrap();
        states.begin(key, &binding(sid, recipe), epoch).unwrap()
    }

    #[test]
    fn setup_deduplication_failure_cancel_retry_and_revision_change() {
        let states = SetupStates::default();
        assert_eq!(states.status("checkout", "old"), Status::Pending);
        let mut run = begin_test(&states, "checkout", "old", "s1").ok().unwrap();
        assert_eq!(begin_test(&states, "checkout", "new", "s2").err(), Some(Status::Running));
        assert_eq!(run.finish(false), Status::Failed);
        let mut retry = begin_test(&states, "checkout", "old", "s1").ok().unwrap();
        states.cancel_session("other");
        assert!(!retry.cancel.is_cancelled());
        states.cancel_session("s1");
        assert_eq!(retry.finish(true), Status::Canceled);
        let mut retry = begin_test(&states, "checkout", "old", "s1").ok().unwrap();
        assert_eq!(retry.finish(true), Status::Ready);
        assert_eq!(begin_test(&states, "checkout", "old", "s1").err(), Some(Status::Ready));
        assert_eq!(states.status("checkout", "new"), Status::Pending);
        assert_eq!(states.status("another", "old"), Status::Pending);
        drop(begin_test(&states, "checkout", "new", "s1").ok().unwrap());
        assert_eq!(states.status("checkout", "new"), Status::Canceled);
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn managed_checkout_uses_offline_private_shell_without_starting_optional_setup() {
        use nekko_tools::{BashLimits, CommandRunner, RunRequest, ShellRunner};
        let temp = tempfile::tempdir_in("/private/tmp").unwrap();
        let top = canonical(temp.path()).unwrap();
        let source = top.join("repo");
        let data = top.join("profile");
        fs::create_dir(&source).unwrap();
        fs::create_dir(&data).unwrap();
        git(&source, &["init"]).unwrap();
        git(
            &source,
            &[
                "-c",
                "user.email=fixture@example.test",
                "-c",
                "user.name=Fixture",
                "commit",
                "--allow-empty",
                "-m",
                "base",
            ],
        )
        .unwrap();
        let settings = json!({"dependencyProjects": [group(A, "project")], "workspaces": [{
            "id": "saved", "path": source, "worktreeSetup": "touch did-run-setup"
        }]});
        let make = |id| {
            let mut chat = json!({"id": id, "profileId": "fixture", "gitIsolation": true, "workspaceId": "saved"});
            let before = chat.clone();
            assert_eq!(crate::worktrees::prepare_turn(&mut chat, &settings, true).unwrap().len(), 1);
            verify_prepared(&before, &chat, &settings).unwrap();
            chat
        };
        let first = make("fixture-one");
        let second = make("fixture-two");
        let deny = nekko_tools::DenySet::default();
        let states = SetupStates::default();
        let checkout = resolve(&first, &settings, &data, "saved").unwrap();
        let other = resolve(&second, &settings, &data, "saved").unwrap();
        assert_ne!(checkout.key, other.key);
        assert!(project_cache::Input::resolve(&checkout, &checkout.cwd).is_none());
        assert!(!data.join("dependency-cache").exists());
        assert!(!checkout.root.join("did-run-setup").exists());
        let cwd = text(&checkout.cwd).unwrap();
        assert!(for_command(&first, &settings, &data, &states, cwd, true, &deny).is_err());
        assert!(!data.join("dependency-cache").exists());
        let private = for_command(&first, &settings, &data, &states, cwd, false, &deny).unwrap().unwrap();
        let other_private = launch(&other, &other.cwd, &data, &deny, &states).unwrap().managed;
        let env = |launch: &nekko_tools::ManagedLaunch, key: &str| {
            launch.env.iter().find(|(k, _)| k == key).unwrap().1.clone().unwrap()
        };
        for key in ["npm_config_cache", "npm_config_store_dir", "UV_CACHE_DIR", "PIP_CACHE_DIR", "CARGO_HOME"] {
            assert_ne!(env(&private, key), env(&other_private, key));
        }
        let outside = top.join("host-canary");
        fs::write(&outside, "untouched").unwrap();
        let neighbor = PathBuf::from(env(&other_private, "npm_config_cache")).join("neighbor-canary");
        fs::write(&neighbor, "neighbor").unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let cancel = nekko_tools::Cancel::new();
        let run = |command: String| {
            let private = &private;
            let cancel = &cancel;
            async move {
                ShellRunner
                    .run(RunRequest {
                        command: &command,
                        cwd,
                        limits: BashLimits::default(),
                        cancel,
                        on_output: &|_| {},
                        env: &private.env,
                        owner: None,
                        confine: Some(&private.confinement),
                    })
                    .await
            }
        };
        let result = run(format!(
            "set -eu; test -z \"${{RUSTC_WRAPPER:-}}${{NODE_PATH:-}}${{PIP_INDEX_URL:-}}\"; \
             test \"$npm_config_ignore_scripts\" = true; test \"$UV_LINK_MODE\" = copy; \
             (echo overwritten > '{}') && exit 4; cat '{}' && exit 5; \
             /usr/bin/curl -s --max-time 1 'http://{}' && exit 6; \
             test ! -e did-run-setup; touch local-output; touch \"$npm_config_cache/self\"",
            outside.display(),
            neighbor.display(),
            address
        ))
        .await;
        assert!(result.failure.is_none(), "{:?}: {}", result.failure, result.stderr);
        assert!(
            result.stderr.contains("Operation not permitted") || result.stderr.contains("Permission denied"),
            "{}",
            result.stderr
        );
        assert!(checkout.root.join("local-output").exists());
        assert_eq!(fs::read_to_string(&outside).unwrap(), "untouched");
        listener.set_nonblocking(true).unwrap();
        assert_eq!(listener.accept().unwrap_err().kind(), std::io::ErrorKind::WouldBlock);
        let recipe = recipe(&checkout, &first, &settings).unwrap();
        let mut job = begin_test(&states, &checkout.key, &recipe.id, "fixture-one").ok().unwrap();
        assert!(run(recipe.steps[0].2.clone()).await.failure.is_none());
        assert_eq!(job.finish(true), Status::Ready);
        assert!(checkout.root.join("did-run-setup").exists());
        assert!(for_command(&first, &settings, &data, &states, cwd, true, &deny).unwrap().is_some());
        assert!(!other.root.join("did-run-setup").exists());
        fs::write(checkout.root.join(".npmrc"), "cache=/var/tmp/host-cache").unwrap();
        assert!(for_command(&first, &settings, &data, &states, cwd, false, &deny).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn cache_storage_refuses_existing_alias_and_nonprivate_directories() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let dir = tempfile::tempdir().unwrap();
        let root = canonical(dir.path()).unwrap();
        let good = root.join("good");
        safe_dir(&good).unwrap();
        assert_eq!(fs::metadata(&good).unwrap().permissions().mode() & 0o777, 0o700);
        let alias = root.join("alias");
        symlink(&good, &alias).unwrap();
        assert!(safe_dir(&alias).is_err());
        fs::set_permissions(&good, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(safe_dir(&good).is_err());
    }
}
