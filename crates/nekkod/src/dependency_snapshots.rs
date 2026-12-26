//! Experimental scripts-disabled npm dependency snapshots. This is not a sandbox
//! or a setup policy. See docs/build-storage.md for the daemon's obligations.

use std::{
    io,
    path::{Path, PathBuf},
    process::{Command, ExitStatus},
};

/// Stable daemon-resolved IDs, never values taken from a tool or an IPC request.
#[derive(serde::Serialize)]
pub(crate) struct Scope<'a> {
    pub principal: &'a str,
    pub profile: &'a str,
    pub domain: &'a str,
    pub project: &'a str,
    pub repository: &'a str,
    pub trust_epoch: &'a str,
    pub registry_context: &'a str,
}

/// From the trusted toolchain resolver, not PATH, package.json or checkout code.
/// Keep the toolchain pinned for the operation. `distribution` identifies the
/// actual managed Node/npm distribution, not just its reported versions.
#[derive(serde::Serialize)]
pub(crate) struct Toolchain<'a> {
    pub node: &'a Path,
    pub npm_cli: &'a Path,
    pub node_version: &'a str,
    pub npm_version: &'a str,
    pub node_abi: &'a str,
    pub platform_release: &'a str,
    pub node_arch: &'a str,
    pub distribution: &'a str,
}

pub(crate) struct Context<'a> {
    pub scope: &'a Scope<'a>,
    pub toolchain: &'a Toolchain<'a>,
    pub managed_root: &'a Path,
    /// True only for explicitly opted-in, trusted same-project reuse, in a
    /// supported, already authorized execution boundary.
    pub reuse_allowed: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Unavailable {
    NotAuthorized,
    Unsupported,
    UnsafeInputs,
    UnsafeStorage,
    Busy,
    Missing,
    InputsChanged,
    Corrupt,
    CloneNotPossible,
    Capacity,
    SeedInstallFailed,
    ActivationFailed,
}

/// Read-only capability discovery. Store and target suitability are checked again
/// by the requested operation, under its reservation.
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
pub(crate) fn eligible(tools: &Toolchain<'_>, checkout: &Path) -> bool {
    mac::eligible(tools, checkout)
}

/// Compute the private scope directory. A trusted provisioner creates this
/// directory (0700) and, for seeding only, its own `npm-cache` (0700).
pub(crate) fn scope_storage_root(managed_root: &Path, scope: &Scope<'_>) -> Option<PathBuf> {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        mac::scope_storage_root(managed_root, scope)
    }
    #[cfg(not(all(target_os = "macos", target_arch = "aarch64")))]
    {
        let _ = (managed_root, scope);
        None
    }
}

/// `Ok(())` means dependency files are present, NOT that setup or a build is
/// ready. On `Err`, no local install was started; the caller decides whether
/// its existing authorization permits a fresh local install. Keep the checkout
/// reserved and invisible to tools for the entire operation.
pub(crate) fn restore(
    context: &Context<'_>,
    checkout: &Path,
    still_authorized: impl Fn() -> bool,
) -> Result<(), Unavailable> {
    if !context.reuse_allowed || !still_authorized() {
        return Err(Unavailable::NotAuthorized);
    }
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        mac::restore(context, checkout, still_authorized)
    }
    #[cfg(not(all(target_os = "macos", target_arch = "aarch64")))]
    {
        let _ = checkout;
        Err(Unavailable::Unsupported)
    }
}

/// Seed only on separate explicit authorization, from a clean, trusted commit
/// export held exclusively by the daemon, never from the live checkout. The
/// caller's runner must preserve this command's arguments and cleared env,
/// enforce its boundary (including offline execution), and reap all processes
/// before returning. The module never calls that runner on restore or fallback.
pub(crate) fn publish_offline_seed(
    context: &Context<'_>,
    clean_export: &Path,
    seed_approved: bool,
    still_authorized: impl Fn() -> bool,
    run_offline: impl FnOnce(Command) -> io::Result<ExitStatus>,
) -> Result<(), Unavailable> {
    if !context.reuse_allowed || !seed_approved || !still_authorized() {
        return Err(Unavailable::NotAuthorized);
    }
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        mac::publish(context, clean_export, still_authorized, run_offline)
    }
    #[cfg(not(all(target_os = "macos", target_arch = "aarch64")))]
    {
        let _ = (clean_export, run_offline);
        Err(Unavailable::Unsupported)
    }
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
mod mac {
    use super::*;
    use base64::{
        Engine as _,
        engine::general_purpose::{STANDARD, STANDARD_NO_PAD},
    };
    use serde::{Deserialize, Serialize};
    use serde_json::Value;
    use sha2::{Digest, Sha256};
    use std::{
        collections::{BTreeMap, BTreeSet},
        ffi::CString,
        fs::{self, File, Metadata, OpenOptions},
        io::{Read, Write},
        os::{
            fd::AsRawFd,
            unix::{
                ffi::OsStrExt,
                fs::{MetadataExt, OpenOptionsExt},
                process::CommandExt,
            },
        },
        path::Component,
        process::Stdio,
        time::{Duration, SystemTime},
    };

    type Result<T> = std::result::Result<T, Unavailable>;
    const FORMAT: &str = "node-snapshots-v1";
    const ROOT: &str = "node_modules";
    const REGISTRY: &str = "https://registry.npmjs.org/";
    const FLAGS: &[&str] = &[
        "ci",
        "--offline",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        // npm can start its version notifier even for offline installs.
        "--no-update-notifier",
        "--install-strategy=hoisted",
        "--include=dev",
        "--include=optional",
        "--include=peer",
        "--global=false",
        "--registry=https://registry.npmjs.org/",
        "--logs-max=0",
    ];
    const MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;
    const MAX_ENTRIES: usize = 3;
    const MAX_AGE: Duration = Duration::from_secs(14 * 24 * 60 * 60);
    const MAX_INPUT_BYTES: u64 = 16 * 1024 * 1024;
    const MAX_PATH_DEPTH: usize = 64;
    const MAX_SOURCE_ENTRIES: usize = 300_000;

    fn invalid<T>() -> Result<T> {
        Err(Unavailable::UnsafeInputs)
    }
    fn hash(data: &[u8]) -> String {
        format!("{:x}", Sha256::digest(data))
    }
    fn uid() -> u32 {
        unsafe { libc::geteuid() }
    }
    fn overlaps(a: &Path, b: &Path) -> bool {
        a.starts_with(b) || b.starts_with(a)
    }
    fn path_stat(path: &Path) -> io::Result<Option<Metadata>> {
        match fs::symlink_metadata(path) {
            Ok(meta) => Ok(Some(meta)),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e),
        }
    }
    fn plain(path: &Path, dir: bool) -> io::Result<Metadata> {
        // Require the caller's exact physical path, not a symlink, alias or `..`.
        if !path.is_absolute() || fs::canonicalize(path)?.as_os_str() != path.as_os_str() {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let meta = fs::symlink_metadata(path)?;
        if (dir && meta.is_dir()) || (!dir && meta.is_file()) {
            Ok(meta)
        } else {
            Err(io::ErrorKind::InvalidInput.into())
        }
    }
    fn private_dir(path: &Path) -> io::Result<Metadata> {
        let meta = plain(path, true)?;
        if meta.uid() != uid() || meta.mode() & 0o7777 != 0o700 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok(meta)
    }
    fn read_regular(path: &Path, limit: u64) -> io::Result<Vec<u8>> {
        let file = open_regular(path)?;
        let mut data = Vec::new();
        file.take(limit + 1).read_to_end(&mut data)?;
        if data.len() as u64 > limit {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(data)
    }
    fn open_regular(path: &Path) -> io::Result<File> {
        let file = OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path)?;
        let m = file.metadata()?;
        if !m.is_file() || m.nlink() != 1 || m.mode() & 0o7000 != 0 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(file)
    }

    pub(super) fn scope_storage_root(managed_root: &Path, scope: &Scope<'_>) -> Option<PathBuf> {
        let ids = [
            scope.principal,
            scope.profile,
            scope.domain,
            scope.project,
            scope.repository,
            scope.trust_epoch,
            scope.registry_context,
        ];
        if ids.iter().any(|s| s.is_empty() || s.len() > 4096) {
            return None;
        }
        Some(managed_root.join(hash(&serde_json::to_vec(&(uid(), scope)).ok()?)))
    }

    fn inspect_checkout(root: &Path, seed: bool) -> Result<Metadata> {
        let meta = plain(root, true).map_err(|_| Unavailable::UnsafeInputs)?;
        if root.parent().is_none() || meta.uid() != uid() {
            return invalid();
        }
        // Only project config can affect a manifest-rooted npm install. No
        // ancestor npm config is imported into the manifest-only stage.
        for ancestor in root.ancestors().skip(1) {
            if path_stat(&ancestor.join(ROOT)).map_err(|_| Unavailable::UnsafeInputs)?.is_some() {
                return invalid();
            }
        }
        fn walk(dir: &Path, depth: usize, remaining: &mut usize, seed: bool) -> io::Result<()> {
            if depth > MAX_PATH_DEPTH {
                return Err(io::ErrorKind::InvalidData.into());
            }
            for item in fs::read_dir(dir)? {
                let item = item?;
                *remaining = remaining.checked_sub(1).ok_or(io::ErrorKind::InvalidData)?;
                let name = item.file_name();
                let kind = item.file_type()?;
                if name.eq_ignore_ascii_case(".git") && depth == 0 && !seed && !kind.is_symlink() {
                    continue;
                }
                if [ROOT, ".npmrc", "npm-shrinkwrap.json", ".git"].iter().any(|n| name.eq_ignore_ascii_case(n)) {
                    return Err(io::ErrorKind::InvalidData.into());
                }
                if kind.is_dir() {
                    walk(&item.path(), depth + 1, remaining, seed)?;
                } else if !kind.is_file() {
                    return Err(io::ErrorKind::InvalidData.into());
                }
            }
            Ok(())
        }
        let mut remaining = MAX_SOURCE_ENTRIES;
        walk(root, 0, &mut remaining, seed).map_err(|_| Unavailable::UnsafeInputs)?;
        Ok(meta)
    }

    fn safe_component(p: &str) -> bool {
        p.as_bytes().first().is_some_and(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'@'))
            && p.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.@-".contains(&b))
            && !matches!(p, "__proto__" | "constructor" | "prototype")
    }
    fn safe_path(p: &str) -> bool {
        p.split('/').count() <= MAX_PATH_DEPTH && p.split('/').all(safe_component)
    }
    fn package_name(p: &str) -> bool {
        if let Some((scope, name)) = p.split_once('/') {
            scope.strip_prefix('@').is_some_and(safe_component) && safe_component(name) && !name.contains('@')
        } else {
            safe_component(p) && !p.contains('@')
        }
    }
    fn registry_spec(s: &str) -> bool {
        let version = if let Some(alias) = s.strip_prefix("npm:") {
            let Some((name, version)) = alias.rsplit_once('@') else {
                return false;
            };
            if !package_name(name) {
                return false;
            }
            version
        } else {
            s
        };
        !version.is_empty()
            && !version.starts_with('.')
            && version.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.*^~<>=| +-".contains(&b))
    }
    fn check_specs(pkg: &Value) -> Result<()> {
        if !pkg.is_object() {
            return invalid();
        }
        for field in
            ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "requires", "overrides"]
        {
            let Some(values) = pkg.get(field) else {
                continue;
            };
            // Overrides are safe to miss rather than guess their extended npm syntax.
            if field == "overrides" {
                return invalid();
            }
            if field == "requires" && values.is_boolean() {
                continue;
            }
            let Some(values) = values.as_object() else {
                return invalid();
            };
            if values.iter().any(|(k, v)| !package_name(k) || !v.as_str().is_some_and(registry_spec)) {
                return invalid();
            }
        }
        Ok(())
    }
    fn valid_sri(s: &str) -> bool {
        let Some((algorithm, value)) = s.split_once('-') else {
            return false;
        };
        let len = match algorithm {
            "sha512" => 64,
            "sha384" => 48,
            "sha256" => 32,
            "sha1" => 20,
            _ => return false,
        };
        STANDARD.decode(value).or_else(|_| STANDARD_NO_PAD.decode(value)).is_ok_and(|digest| digest.len() == len)
    }
    fn public_tarball(s: &str) -> bool {
        let Some(tarball) = s.strip_prefix(REGISTRY) else {
            return false;
        };
        if !tarball.ends_with(".tgz") || tarball.bytes().any(|b| b <= 32 || b >= 127 || b"?#\\".contains(&b)) {
            return false;
        }
        if let Ok(url) = url::Url::parse(s) {
            url.host_str() == Some("registry.npmjs.org")
                && url.as_str() == s
                && !tarball.starts_with('/')
                && !tarball.split('/').any(|part| part.is_empty())
        } else {
            false
        }
    }
    fn allows(dep: &Value, field: &str, value: &str) -> Result<bool> {
        let Some(list) = dep.get(field) else {
            return Ok(true);
        };
        let Some(list) = list.as_array() else {
            return invalid();
        };
        let mut positive = false;
        let mut matches = false;
        let mut denies = false;
        for entry in list {
            match entry.as_str() {
                Some(s) if s.starts_with('!') => denies |= &s[1..] == value,
                Some(s) => {
                    positive = true;
                    matches |= s == value || s == "any";
                }
                None => return invalid(),
            }
        }
        Ok(!denies && (!positive || matches))
    }

    struct Plan {
        files: BTreeMap<String, Vec<u8>>,
        links: BTreeMap<PathBuf, PathBuf>,
        required: Vec<PathBuf>,
    }
    impl Plan {
        fn read(root: &Path, toolchain: &Toolchain<'_>) -> Result<Self> {
            let mut plan = Self { files: BTreeMap::new(), links: BTreeMap::new(), required: Vec::new() };
            fn input(plan: &mut Plan, root: &Path, file: &str) -> Result<Value> {
                let bytes = read_regular(&root.join(file), MAX_INPUT_BYTES).map_err(|_| Unavailable::UnsafeInputs)?;
                if plan.files.values().map(Vec::len).sum::<usize>() as u64 + bytes.len() as u64 > MAX_INPUT_BYTES {
                    return invalid();
                }
                let json = serde_json::from_slice(&bytes).map_err(|_| Unavailable::UnsafeInputs)?;
                plan.files.insert(file.into(), bytes);
                Ok(json)
            }
            let manifest = input(&mut plan, root, "package.json")?;
            let lock = input(&mut plan, root, "package-lock.json")?;
            let packages = lock.get("packages").and_then(Value::as_object).ok_or(Unavailable::UnsafeInputs)?;
            if lock.get("lockfileVersion").and_then(Value::as_u64) != Some(3) || !packages.contains_key("") {
                return invalid();
            }
            check_specs(&manifest)?;
            check_manager(&manifest, toolchain)?;
            let mut workspaces = BTreeMap::<String, String>::new();
            let mut folded = BTreeSet::new();
            if let Some(ws) = manifest.get("workspaces") {
                for dir in ws.as_array().ok_or(Unavailable::UnsafeInputs)? {
                    let dir = dir
                        .as_str()
                        .filter(|dir| safe_path(dir) && !dir.split('/').any(|p| p.eq_ignore_ascii_case(ROOT)))
                        .ok_or(Unavailable::UnsafeInputs)?;
                    if !packages.contains_key(dir)
                        || !folded.insert(dir.to_ascii_lowercase())
                        || plain(&root.join(dir), true).is_err()
                    {
                        return invalid();
                    }
                    let member = input(&mut plan, root, &format!("{dir}/package.json"))?;
                    check_specs(&member)?;
                    check_manager(&member, toolchain)?;
                    if member.get("workspaces").is_some()
                        || member.get("directories").is_some_and(|d| d.get("bin").is_some())
                    {
                        return invalid();
                    }
                    let bins: Vec<_> = match member.get("bin") {
                        None => vec![],
                        Some(v) if v.is_string() => vec![v],
                        Some(v) => v.as_object().ok_or(Unavailable::UnsafeInputs)?.values().collect(),
                    };
                    for bin in bins {
                        let bin = bin.as_str().ok_or(Unavailable::UnsafeInputs)?;
                        let bin = bin.strip_prefix("./").unwrap_or(bin);
                        if !safe_path(bin)
                            || path_stat(&root.join(dir).join(bin)).map_err(|_| Unavailable::UnsafeInputs)?.is_some()
                        {
                            return invalid();
                        }
                    }
                    let name = member
                        .get("name")
                        .and_then(Value::as_str)
                        .filter(|p| package_name(p))
                        .ok_or(Unavailable::UnsafeInputs)?;
                    if workspaces.insert(dir.into(), name.into()).is_some() {
                        return invalid();
                    }
                }
            }
            if !workspaces
                .keys()
                .map(|p| p.to_ascii_lowercase())
                .all(|p| !p.match_indices('/').any(|(at, _)| folded.contains(&p[..at])))
            {
                return invalid();
            }
            let mut seen = BTreeSet::new();
            let mut linked = BTreeSet::new();
            for (path, dep) in packages {
                check_specs(dep)?;
                if path.is_empty() || workspaces.contains_key(path) {
                    continue;
                }
                if !path.starts_with("node_modules/") || !safe_path(path) || !seen.insert(path.to_ascii_lowercase()) {
                    return invalid();
                }
                let resolved = dep.get("resolved").and_then(Value::as_str).ok_or(Unavailable::UnsafeInputs)?;
                if dep.get("link") == Some(&Value::Bool(true)) {
                    let Some(name) = workspaces.get(resolved) else {
                        return invalid();
                    };
                    if *path != format!("{ROOT}/{name}") || !linked.insert(resolved) {
                        return invalid();
                    }
                    let mut target = PathBuf::new();
                    for _ in 0..path.split('/').count() - 1 {
                        target.push("..");
                    }
                    plan.links.insert(path.into(), target.join(resolved));
                } else {
                    if dep.get("link").is_some()
                        || !public_tarball(resolved)
                        || !dep.get("integrity").and_then(Value::as_str).is_some_and(valid_sri)
                    {
                        return invalid();
                    }
                    let compatible = allows(dep, "os", "darwin")?
                        && allows(dep, "cpu", toolchain.node_arch)?
                        && allows(dep, "libc", "")?;
                    if compatible || dep.get("optional") != Some(&Value::Bool(true)) {
                        plan.required.push(path.into());
                    }
                }
            }
            if linked.len() != workspaces.len() {
                return invalid();
            }
            Ok(plan)
        }

        fn key(&self, c: &Context<'_>, volume: u64, builtin: &[u8]) -> Result<String> {
            let files: Vec<_> = self.files.iter().map(|(name, bytes)| (name, hash(bytes))).collect();
            let bytes =
                serde_json::to_vec(&(FORMAT, FLAGS, 0o022, uid(), c.scope, c.toolchain, volume, hash(builtin), files))
                    .map_err(|_| Unavailable::UnsafeInputs)?;
            Ok(hash(&bytes))
        }
    }

    pub(super) fn eligible(tools: &Toolchain<'_>, checkout: &Path) -> bool {
        local_apfs(checkout) && inspect_checkout(checkout, false).is_ok() && Plan::read(checkout, tools).is_ok()
    }

    fn check_manager(pkg: &Value, tools: &Toolchain<'_>) -> Result<()> {
        if pkg.get("devEngines").is_some()
            || pkg.get("packageManager").is_some_and(|m| m.as_str() != Some(&format!("npm@{}", tools.npm_version)))
        {
            return invalid();
        }
        Ok(())
    }

    struct Store {
        root: PathBuf,
        scope: PathBuf,
        lease: File,
        volume: u64,
    }

    impl Drop for Store {
        fn drop(&mut self) {
            // A concurrent fork can retain a duplicate until exec. Release the
            // directory lock when this operation ends, not on the last close.
            let _ = self.lease.unlock();
        }
    }

    impl Store {
        fn open(c: &Context<'_>, checkout: &Path, target: &Metadata, publish: bool) -> Result<Self> {
            let scope = scope_storage_root(c.managed_root, c.scope).ok_or(Unavailable::NotAuthorized)?;
            if overlaps(checkout, c.managed_root) || private_dir(c.managed_root).is_err() {
                return Err(Unavailable::UnsafeStorage);
            }
            let meta = private_dir(&scope).map_err(|_| Unavailable::UnsafeStorage)?;
            if meta.dev() != target.dev() || !local_apfs(&scope) {
                return Err(Unavailable::CloneNotPossible);
            }
            let root = scope.join(FORMAT);
            // Only the scope owner can create entries. Lock the directory inode;
            // the kernel releases the lease on exit, even after a crash.
            if publish {
                match fs::DirBuilder::new().mode(0o700).create(&root) {
                    Ok(()) => (),
                    Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
                    Err(_) => return Err(Unavailable::UnsafeStorage),
                }
            } else if path_stat(&root).map_err(|_| Unavailable::UnsafeStorage)?.is_none() {
                return Err(Unavailable::Missing);
            }
            if private_dir(&root).map_err(|_| Unavailable::UnsafeStorage)?.dev() != meta.dev() {
                return Err(Unavailable::UnsafeStorage);
            }
            let lease = OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY)
                .open(&root)
                .map_err(|_| Unavailable::UnsafeStorage)?;
            if unsafe { libc::flock(lease.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
                return Err(if io::Error::last_os_error().kind() == io::ErrorKind::WouldBlock {
                    Unavailable::Busy
                } else {
                    Unavailable::UnsafeStorage
                });
            }
            Ok(Self { root, scope, lease, volume: meta.dev() as u64 })
        }
        fn stage(&self, prefix: &str) -> Result<tempfile::TempDir> {
            tempfile::Builder::new().prefix(prefix).tempdir_in(&self.root).map_err(|_| Unavailable::UnsafeStorage)
        }
        fn check_capacity(&self, stage: Option<&Path>, extra: u64) -> Result<()> {
            let mut count = 1;
            let mut bytes = extra;
            for item in fs::read_dir(&self.root).map_err(|_| Unavailable::UnsafeStorage)? {
                let item = item.map_err(|_| Unavailable::UnsafeStorage)?;
                if stage.is_some_and(|path| path == item.path()) {
                    continue;
                }
                let name = item.file_name();
                let Some(name) = name.to_str().filter(|n| key_format(n)) else {
                    return Err(Unavailable::Capacity);
                };
                let data = receipt(&item.path(), name, false).map_err(|_| Unavailable::Capacity)?;
                count += 1;
                bytes += data.inventory.bytes;
                if count > MAX_ENTRIES || bytes > MAX_BYTES {
                    return Err(Unavailable::Capacity);
                }
            }
            if bytes > MAX_BYTES {
                return Err(Unavailable::Capacity);
            }
            Ok(())
        }
    }

    use std::os::unix::fs::DirBuilderExt;
    fn local_apfs(path: &Path) -> bool {
        let Ok(path) = CString::new(path.as_os_str().as_bytes()) else {
            return false;
        };
        let mut buf = std::mem::MaybeUninit::<libc::statfs>::uninit();
        if unsafe { libc::statfs(path.as_ptr(), buf.as_mut_ptr()) } != 0 {
            return false;
        }
        let info = unsafe { buf.assume_init() };
        info.f_flags & libc::MNT_LOCAL as u32 != 0
            && unsafe { std::ffi::CStr::from_ptr(info.f_fstypename.as_ptr()) }.to_bytes() == b"apfs"
    }

    fn check_tools(c: &Context<'_>, checkout: &Path) -> Result<Vec<u8>> {
        let t = c.toolchain;
        if !t.npm_version.starts_with("11.")
            || t.node_arch != "arm64"
            || [t.node_version, t.npm_version, t.node_abi, t.platform_release, t.distribution]
                .iter()
                .any(|s| s.is_empty() || s.len() > 512)
            || t.npm_cli.file_name().and_then(|n| n.to_str()) != Some("npm-cli.js")
        {
            return Err(Unavailable::Unsupported);
        }
        for p in [t.node, t.npm_cli] {
            if plain(p, false).is_err() || overlaps(p, checkout) || overlaps(p, c.managed_root) {
                return invalid();
            }
        }
        let package_dir = t.npm_cli.parent().and_then(Path::parent).ok_or(Unavailable::UnsafeInputs)?;
        let config = package_dir.join("npmrc");
        let mut builtin = Vec::new();
        if path_stat(&config).map_err(|_| Unavailable::UnsafeInputs)?.is_some() {
            builtin = read_regular(&config, 64 * 1024).map_err(|_| Unavailable::UnsafeInputs)?;
            // A managed npm distribution may set a global prefix (Homebrew
            // does). It is overridden below. Refuse every other builtin knob.
            let config = std::str::from_utf8(&builtin).map_err(|_| Unavailable::UnsafeInputs)?;
            let mut prefix = false;
            for line in config.lines().map(str::trim).filter(|line| !line.is_empty() && !line.starts_with(['#', ';'])) {
                let Some((key, val)) = line.split_once('=') else {
                    return invalid();
                };
                let val = val.trim();
                if prefix || key.trim() != "prefix" || !val.strip_prefix('/').is_some_and(safe_path) {
                    return invalid();
                }
                prefix = true;
            }
        }
        Ok(builtin)
    }

    #[derive(Debug, Deserialize, Eq, PartialEq, Serialize)]
    #[serde(deny_unknown_fields)]
    struct Inventory {
        digest: String,
        bytes: u64,
    }
    #[derive(Deserialize, Serialize)]
    #[serde(deny_unknown_fields)]
    struct Receipt {
        key: String,
        inventory: Inventory,
    }
    fn key_format(key: &str) -> bool {
        key.len() == 64 && key.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    }
    fn receipt(entry: &Path, key: &str, fresh: bool) -> Result<Receipt> {
        let meta = private_dir(entry).map_err(|_| Unavailable::Corrupt)?;
        if fresh
            && SystemTime::now()
                .duration_since(meta.modified().map_err(|_| Unavailable::Corrupt)?)
                .map_or(true, |age| age >= MAX_AGE)
        {
            return Err(Unavailable::Missing);
        }
        let receipt_path = entry.join("receipt.json");
        let info = fs::symlink_metadata(&receipt_path).map_err(|_| Unavailable::Corrupt)?;
        if info.uid() != uid() || info.mode() & 0o7777 != 0o600 {
            return Err(Unavailable::Corrupt);
        }
        let data: Receipt =
            serde_json::from_slice(&read_regular(&receipt_path, 4096).map_err(|_| Unavailable::Corrupt)?)
                .map_err(|_| Unavailable::Corrupt)?;
        if data.key != key || !key_format(&data.inventory.digest) || !(4096..=MAX_BYTES).contains(&data.inventory.bytes)
        {
            return Err(Unavailable::Corrupt);
        }
        Ok(data)
    }

    fn inventory(root: &Path, plan: &Plan) -> Result<Inventory> {
        struct Walker<'a> {
            root: &'a Path,
            plan: &'a Plan,
            digest: Sha256,
            buf: Vec<u8>,
            bytes: u64,
            volume: u64,
            dirs: BTreeSet<PathBuf>,
            links: usize,
        }
        impl Walker<'_> {
            fn field(&mut self, bytes: &[u8]) {
                self.digest.update((bytes.len() as u64).to_le_bytes());
                self.digest.update(bytes);
            }
            fn visit(&mut self, relative: &Path, depth: usize) -> Result<()> {
                use Unavailable::Corrupt;
                let path = self.root.join(relative);
                let m = fs::symlink_metadata(&path).map_err(|_| Corrupt)?;
                if depth > MAX_PATH_DEPTH
                    || m.dev() as u64 != self.volume
                    || m.uid() != uid()
                    || m.mode() & 0o7000 != 0
                    || m.mode() & 0o022 != 0 && !m.is_symlink()
                {
                    return Err(Corrupt);
                }
                self.bytes = self
                    .bytes
                    .checked_add(4096)
                    .and_then(|b| b.checked_add(if m.is_file() { m.len() } else { 0 }))
                    .filter(|b| *b <= MAX_BYTES)
                    .ok_or(Unavailable::Capacity)?;
                self.field(relative.as_os_str().as_bytes());
                self.digest.update((m.mode() & 0o777).to_le_bytes());
                if m.is_dir() {
                    self.digest.update(b"d");
                    self.dirs.insert(relative.to_owned());
                    let mut children = fs::read_dir(&path)
                        .map_err(|_| Corrupt)?
                        .map(|e| e.map(|e| e.file_name()))
                        .collect::<io::Result<Vec<_>>>()
                        .map_err(|_| Corrupt)?;
                    children.sort_unstable();
                    for child in children {
                        self.visit(&relative.join(child), depth + 1)?;
                    }
                } else if m.is_file() {
                    let mut file = open_regular(&path).map_err(|_| Corrupt)?;
                    let opened = file.metadata().map_err(|_| Corrupt)?;
                    if (opened.dev(), opened.ino(), opened.len(), opened.mode())
                        != (m.dev(), m.ino(), m.len(), m.mode())
                    {
                        return Err(Corrupt);
                    }
                    self.digest.update(b"f");
                    self.digest.update(m.len().to_le_bytes());
                    let mut remaining = m.len();
                    while remaining > 0 {
                        let n = remaining.min(self.buf.len() as u64) as usize;
                        file.read_exact(&mut self.buf[..n]).map_err(|_| Corrupt)?;
                        self.digest.update(&self.buf[..n]);
                        remaining -= n as u64;
                    }
                    if file.read(&mut self.buf[..1]).map_err(|_| Corrupt)? != 0 {
                        return Err(Corrupt);
                    }
                } else if m.is_symlink() {
                    let target = fs::read_link(&path).map_err(|_| Corrupt)?;
                    if let Some(expected) = self.plan.links.get(relative) {
                        if target.as_os_str() != expected.as_os_str() {
                            return Err(Corrupt);
                        }
                        self.links += 1;
                    } else if !safe_bin(self.root, relative, &target) {
                        return Err(Corrupt);
                    }
                    self.digest.update(b"l");
                    self.field(target.as_os_str().as_bytes());
                } else {
                    return Err(Corrupt);
                }
                Ok(())
            }
        }
        let meta = fs::symlink_metadata(root.join(ROOT)).map_err(|_| Unavailable::Corrupt)?;
        if !meta.is_dir() {
            return Err(Unavailable::Corrupt);
        }
        let mut walker = Walker {
            root,
            plan,
            digest: Sha256::new(),
            buf: vec![0; 128 * 1024],
            bytes: 4096,
            volume: meta.dev() as u64,
            dirs: BTreeSet::new(),
            links: 0,
        };
        walker.visit(Path::new(ROOT), 0)?;
        if walker.links != plan.links.len() || !plan.required.iter().all(|dir| walker.dirs.contains(dir)) {
            return Err(Unavailable::Corrupt);
        }
        Ok(Inventory { digest: format!("{:x}", walker.digest.finalize()), bytes: walker.bytes })
    }

    fn safe_bin(root: &Path, relative: &Path, target: &Path) -> bool {
        if target.is_absolute() || target.as_os_str().as_bytes().contains(&b'\\') {
            return false;
        }
        let Some(bin) = relative.parent().filter(|p| p.ends_with("node_modules/.bin")) else {
            return false;
        };
        let Some(install) = bin.parent() else {
            return false;
        };
        let mut dest = bin.to_path_buf();
        for part in target.components() {
            match part {
                Component::Normal(name) => dest.push(name),
                Component::ParentDir if dest != install => {
                    dest.pop();
                }
                _ => return false,
            }
        }
        dest != install && plain(&root.join(dest), false).is_ok()
    }

    fn raw_paths(a: &Path, b: &Path) -> io::Result<(CString, CString)> {
        Ok((CString::new(a.as_os_str().as_bytes())?, CString::new(b.as_os_str().as_bytes())?))
    }
    fn clone_install(from: &Path, to: &Path) -> Result<()> {
        let (src, dst) = raw_paths(&from.join(ROOT), &to.join(ROOT)).map_err(|_| Unavailable::CloneNotPossible)?;
        // Darwin <sys/clonefile.h>: CLONE_NOFOLLOW. APFS clones keep separate
        // inodes; no fallback to a hardlink or copy with weaker guarantees.
        const CLONE_NOFOLLOW: u32 = 1;
        if unsafe { libc::clonefile(src.as_ptr(), dst.as_ptr(), CLONE_NOFOLLOW) } != 0 {
            return Err(Unavailable::CloneNotPossible);
        }
        Ok(())
    }
    fn rename_new(from: &Path, to: &Path) -> Result<()> {
        let (src, dst) = raw_paths(from, to).map_err(|_| Unavailable::ActivationFailed)?;
        if unsafe { libc::renamex_np(src.as_ptr(), dst.as_ptr(), libc::RENAME_EXCL) } != 0 {
            return Err(Unavailable::ActivationFailed);
        }
        Ok(())
    }
    fn recheck(
        c: &Context<'_>,
        path: &Path,
        seed: bool,
        before: &Metadata,
        key: &str,
        store: &Store,
        still_authorized: &impl Fn() -> bool,
    ) -> Result<()> {
        let after = inspect_checkout(path, seed).map_err(|_| Unavailable::InputsChanged)?;
        let builtin = check_tools(c, path).map_err(|_| Unavailable::InputsChanged)?;
        if (after.dev(), after.ino()) != (before.dev(), before.ino())
            || Plan::read(path, c.toolchain).and_then(|plan| plan.key(c, store.volume, &builtin)).as_deref() != Ok(key)
        {
            return Err(Unavailable::InputsChanged);
        }
        if !still_authorized() {
            return Err(Unavailable::NotAuthorized);
        }
        Ok(())
    }

    pub(super) fn restore(c: &Context<'_>, checkout: &Path, still_authorized: impl Fn() -> bool) -> Result<()> {
        let before = inspect_checkout(checkout, false)?;
        let builtin = check_tools(c, checkout)?;
        let plan = Plan::read(checkout, c.toolchain)?;
        let store = Store::open(c, checkout, &before, false)?;
        let key = plan.key(c, store.volume, &builtin)?;
        let entry = store.root.join(&key);
        if path_stat(&entry).map_err(|_| Unavailable::UnsafeStorage)?.is_none() {
            return Err(Unavailable::Missing);
        }
        let data = receipt(&entry, &key, true)?;
        let seed = entry.join("tree");
        if private_dir(&seed).map_err(|_| Unavailable::Corrupt)?.dev() as u64 != store.volume
            || inventory(&seed, &plan)? != data.inventory
        {
            return Err(Unavailable::Corrupt);
        }
        let stage = store.stage("restore-")?;
        clone_install(&seed, stage.path())?;
        if inventory(stage.path(), &plan)? != data.inventory {
            return Err(Unavailable::Corrupt);
        }
        recheck(c, checkout, false, &before, &key, &store, &still_authorized)?;
        rename_new(&stage.path().join(ROOT), &checkout.join(ROOT))
    }

    fn npm_command(tools: &Toolchain<'_>, tree: &Path, home: &Path, cache: &Path) -> Command {
        let mut command = Command::new(tools.node);
        command
            .arg(tools.npm_cli)
            .args(FLAGS)
            .current_dir(tree)
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("LC_ALL", "C")
            .env("HOME", home)
            .env("TMPDIR", home)
            .env("npm_config_cache", cache)
            .env("npm_config_prefix", home)
            .env("npm_config_userconfig", home.join("user.npmrc"))
            .env("npm_config_globalconfig", home.join("global.npmrc"))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        // Match the keyed install policy regardless of the daemon's umask.
        // POSIX umask is async-signal-safe between fork and exec.
        unsafe {
            command.pre_exec(|| {
                libc::umask(0o022);
                Ok(())
            });
        }
        command
    }
    pub(super) fn publish(
        c: &Context<'_>,
        clean: &Path,
        still_authorized: impl Fn() -> bool,
        run_offline: impl FnOnce(Command) -> io::Result<ExitStatus>,
    ) -> Result<()> {
        let before = inspect_checkout(clean, true)?;
        let builtin = check_tools(c, clean)?;
        let plan = Plan::read(clean, c.toolchain)?;
        let store = Store::open(c, clean, &before, true)?;
        let key = plan.key(c, store.volume, &builtin)?;
        let entry = store.root.join(&key);
        if path_stat(&entry).map_err(|_| Unavailable::UnsafeStorage)?.is_some() {
            // Caller can attempt a restore; publication never replaces an entry.
            return Err(Unavailable::Capacity);
        }
        store.check_capacity(None, 0)?;
        let cache = store.scope.join("npm-cache");
        if private_dir(&cache).map_err(|_| Unavailable::UnsafeStorage)?.dev() as u64 != store.volume {
            return Err(Unavailable::UnsafeStorage);
        }
        let stage = store.stage("publish-")?;
        let install = stage.path().join("install");
        let home = stage.path().join("home");
        let sealed = stage.path().join("sealed");
        let tree = sealed.join("tree");
        let prepare = || -> io::Result<()> {
            for dir in [&install, &home, &sealed, &tree] {
                fs::DirBuilder::new().mode(0o700).create(dir)?;
            }
            for (relative, bytes) in &plan.files {
                let target = install.join(relative);
                fs::create_dir_all(target.parent().expect("manifest is below install"))?;
                fs::write(target, bytes)?;
            }
            Ok(())
        };
        prepare().map_err(|_| Unavailable::UnsafeStorage)?;
        if !still_authorized() {
            return Err(Unavailable::NotAuthorized);
        }
        if !run_offline(npm_command(c.toolchain, &install, &home, &cache)).is_ok_and(|status| status.success()) {
            return Err(Unavailable::SeedInstallFailed);
        }
        for (path, contents) in &plan.files {
            if read_regular(&install.join(path), MAX_INPUT_BYTES).as_ref().ok() != Some(contents) {
                return Err(Unavailable::SeedInstallFailed);
            }
            if path != "package.json"
                && path.ends_with("/package.json")
                && path_stat(&install.join(path).with_file_name(ROOT))
                    .map_err(|_| Unavailable::SeedInstallFailed)?
                    .is_some()
            {
                return Err(Unavailable::UnsafeInputs);
            }
        }
        let inv = inventory(&install, &plan)?;
        // Remove the staging directory from capacity accounting only logically;
        // no entry has been made visible and the lease still excludes writers.
        store.check_capacity(Some(stage.path()), inv.bytes)?;
        clone_install(&install, &tree)?;
        if inventory(&tree, &plan)? != inv {
            return Err(Unavailable::Corrupt);
        }
        let data = serde_json::to_vec(&Receipt { key: key.clone(), inventory: inv })
            .map_err(|_| Unavailable::UnsafeStorage)?;
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(sealed.join("receipt.json"))
            .map_err(|_| Unavailable::UnsafeStorage)?;
        file.write_all(&data).and_then(|()| file.sync_all()).map_err(|_| Unavailable::UnsafeStorage)?;
        recheck(c, clean, true, &before, &key, &store, &still_authorized)?;
        rename_new(&sealed, &entry)
    }

    #[cfg(test)]
    mod tests {
        include!("dependency_snapshots_tests.rs");
    }
}
