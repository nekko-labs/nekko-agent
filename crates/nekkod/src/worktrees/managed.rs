//! External placement for opted-in repository groups. The ledger lives beside Git's
//! administrative files, never in the checkout. A journal entry alone does not
//! prove ownership: only a finished receipt with both Git pointers and filesystem
//! identities matching can authorize using or removing an existing directory.

use super::{file_identity, git, git_ok, math_random, s, worktree_name};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

const PREFIX: &str = ".nekko-managed-worktrees-v1-";
const LEDGER: &str = "nekko-managed-worktrees-v1";
const UNKNOWN: &str =
    "Managed worktree ownership could not be verified. Keep the files and inspect the checkout in Git.";

pub(super) fn project<'a>(settings: &'a Value, workspace: &str) -> Result<Option<&'a str>, String> {
    let mut group = None;
    for entry in settings.get("dependencyProjects").and_then(Value::as_array).into_iter().flatten() {
        if !entry
            .get("workspaceIds")
            .and_then(Value::as_array)
            .is_some_and(|ids| ids.iter().any(|id| id.as_str() == Some(workspace)))
        {
            continue;
        }
        let id = s(entry, "id");
        if id.trim().is_empty()
            || entry.get("name").and_then(Value::as_str).is_none()
            || s(entry, "boundary") != "group"
            || !matches!(s(entry, "reuse"), "private" | "project")
            || group.replace(id).is_some()
        {
            return Err("This saved workspace needs exactly one valid dependency project group.".into());
        }
    }
    Ok(group)
}

pub(super) fn reserved(root: &str) -> bool {
    Path::new(root).components().any(|part| part.as_os_str().to_string_lossy().to_ascii_lowercase().starts_with(PREFIX))
}

fn key(value: Value) -> String {
    format!("{:x}", Sha256::digest(value.to_string()))
}

fn text(path: &Path) -> Result<&str, String> {
    path.to_str().ok_or_else(|| "Managed worktree paths must be valid UTF-8.".into())
}

fn fs_error(e: io::Error) -> String {
    format!("Managed worktree storage: {e}")
}

fn metadata(path: &Path) -> Result<Option<Metadata>, String> {
    match fs::symlink_metadata(path) {
        Ok(m) => Ok(Some(m)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(fs_error(e)),
    }
}

fn directory(path: &Path) -> Result<(), String> {
    if metadata(path)?.is_some_and(|m| m.is_dir()) && fs::canonicalize(path).map_err(fs_error)? == path {
        return Ok(());
    }
    Err(format!("Unsafe managed worktree directory: {}", path.display()))
}

fn canonical(path: &str) -> Result<PathBuf, String> {
    let path = fs::canonicalize(path).map_err(fs_error)?;
    // Git's text API cannot unambiguously report these paths.
    if text(&path)?.contains(['\n', '\r']) || text(&path)?.trim_end() != text(&path)? {
        return Err("Unsupported managed worktree path.".into());
    }
    Ok(path)
}

fn guard_ancestors(parent: &Path) -> Result<(), String> {
    for ancestor in parent.ancestors() {
        directory(ancestor)?;
        for marker in ["node_modules", ".pnp.cjs", ".pnp.js", ".pnp.loader.mjs"] {
            // Even a dangling link or junction is not an empty dependency path.
            if metadata(&ancestor.join(marker))?.is_some() {
                return Err(format!(
                    "Managed placement would inherit dependencies from {}.",
                    ancestor.join(marker).display()
                ));
            }
        }
    }
    Ok(())
}

fn same_volume(a: &Path, b: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if fs::metadata(a).map_err(fs_error)?.dev() == fs::metadata(b).map_err(fs_error)?.dev() {
            return Ok(());
        }
        Err("Managed worktrees must be on the same volume as the repository.".into())
    }
    #[cfg(not(unix))]
    {
        let _ = (a, b);
        Err("External managed worktrees are not supported on this platform yet.".into())
    }
}

fn load(path: &Path) -> Result<Option<Value>, String> {
    let Some(meta) = metadata(path)? else { return Ok(None) };
    if !meta.is_file() || meta.len() > 65536 {
        return Err(UNKNOWN.into());
    }
    let mut data = Vec::new();
    File::open(path).map_err(fs_error)?.take(65537).read_to_end(&mut data).map_err(fs_error)?;
    serde_json::from_slice(&data).map(Some).map_err(|_| UNKNOWN.into())
}

fn publish(path: &Path, value: &Value) -> Result<(), String> {
    let parent = path.parent().ok_or(UNKNOWN)?;
    directory(parent)?;
    let mut staged = tempfile::NamedTempFile::new_in(parent).map_err(fs_error)?;
    staged.write_all(value.to_string().as_bytes()).map_err(fs_error)?;
    staged.as_file().sync_all().map_err(fs_error)?;
    staged.persist_noclobber(path).map_err(|e| fs_error(e.error))?;
    Ok(())
}

fn create_private_dir(path: &Path) -> io::Result<()> {
    #[cfg_attr(not(unix), allow(unused_mut))]
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path)
}

fn common_dir(source: &str) -> Result<PathBuf, String> {
    let common = git(source, &["rev-parse", "--path-format=absolute", "--git-common-dir"]).map_err(|e| e.message)?;
    canonical(&common)
}

fn git_paths(source: &str) -> Result<Vec<String>, String> {
    let (code, out, err) =
        super::run("git", &["worktree", "list", "--porcelain", "-z"], source, None, super::GIT_TIMEOUT)?;
    if code != 0 {
        return Err(format!("Could not read Git worktrees: {}", String::from_utf8_lossy(&err)));
    }
    let paths = String::from_utf8(out).map_err(|_| "Cannot verify Git worktree paths.".to_string())?;
    Ok(paths.split('\0').filter_map(|line| line.strip_prefix("worktree ").map(str::to_owned)).collect())
}

fn footprint(common: &Path, root: &Path) -> Result<Value, String> {
    directory(root)?;
    let gitfile = root.join(".git");
    let marker = file_identity(&gitfile, false).ok_or(UNKNOWN)?;
    let gitdir_text = read_pointer(&gitfile)?;
    let gitdir = root.join(gitdir_text.strip_prefix("gitdir: ").ok_or(UNKNOWN)?);
    let gitdir = fs::canonicalize(gitdir).map_err(fs_error)?;
    let admins = common.join("worktrees");
    directory(&admins)?;
    if gitdir.parent() != Some(admins.as_path()) {
        return Err(UNKNOWN.into());
    }
    directory(&gitdir)?;
    let backlink = gitdir.join("gitdir");
    if gitdir.join(read_pointer(&backlink)?) != gitfile {
        // Git can write a relative backlink when extensions.relativeWorktrees is enabled.
        if fs::canonicalize(gitdir.join(read_pointer(&backlink)?)).map_err(fs_error)? != gitfile {
            return Err(UNKNOWN.into());
        }
    }
    if fs::canonicalize(gitdir.join(read_pointer(&gitdir.join("commondir"))?)).map_err(fs_error)? != common {
        return Err(UNKNOWN.into());
    }
    Ok(json!([file_identity(root, true).ok_or(UNKNOWN)?, marker, gitdir, file_identity(&gitdir, true).ok_or(UNKNOWN)?]))
}

fn read_pointer(path: &Path) -> Result<String, String> {
    let Some(meta) = metadata(path)? else { return Err(UNKNOWN.into()) };
    if !meta.is_file() || meta.len() > 8192 {
        return Err(UNKNOWN.into());
    }
    let mut data = String::new();
    File::open(path).map_err(fs_error)?.take(8193).read_to_string(&mut data).map_err(fs_error)?;
    Ok(data.trim_end_matches(['\n', '\r']).to_string())
}

fn verify_home(home: &Path, proof: &Value) -> Result<(), String> {
    directory(home)?;
    if file_identity(home, true).ok_or(UNKNOWN)? != proof["identity"] {
        return Err(UNKNOWN.into());
    }
    Ok(())
}

fn home_proof(ledger: &Path, home: &Path) -> PathBuf {
    ledger.join(format!("home-{}", key(json!(home))))
}

fn receipt_path(ledger: &Path, root: &Path) -> PathBuf {
    ledger.join(format!("checkout-{}", key(json!(root))))
}

fn lock(ledger: &Path) -> Result<File, String> {
    match create_private_dir(ledger) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(fs_error(e)),
    }
    directory(ledger)?;
    let path = ledger.join("lock");
    if metadata(&path)?.is_some_and(|m| !m.is_file()) {
        return Err(UNKNOWN.into());
    }
    let mut open = OpenOptions::new();
    open.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        open.custom_flags(libc::O_NOFOLLOW).mode(0o600);
    }
    let file = open.open(&path).map_err(fs_error)?;
    file.lock().map_err(fs_error)?;
    directory(ledger)?;
    Ok(file)
}

pub(super) struct Placement {
    common: PathBuf,
    ledger: PathBuf,
    home: PathBuf,
    primary: PathBuf,
    _lock: File,
}

impl Placement {
    pub(super) fn open(source: &str, group: &str, profile: &str, fresh: bool) -> Result<Self, String> {
        Self::open_with_lock(source, group, profile, fresh, lock)
    }

    fn open_with_lock(
        source: &str,
        group: &str,
        profile: &str,
        fresh: bool,
        acquire: impl FnOnce(&Path) -> Result<File, String>,
    ) -> Result<Self, String> {
        if !cfg!(unix) {
            return Err("External managed worktrees are not supported on this platform yet.".into());
        }
        let common = common_dir(source)?;
        let paths = git_paths(source)?;
        let primary = canonical(paths.first().ok_or("Could not determine the primary Git checkout.")?)?;
        let parent = primary.parent().ok_or("The primary Git checkout has no parent directory.")?;
        let home = parent.join(format!("{PREFIX}{}", key(json!([common, profile, group]))));
        let source = canonical(source)?;
        if home.starts_with(&source)
            || source.starts_with(&home)
            || home.starts_with(&primary)
            || reserved(text(&source)?)
        {
            return Err("Managed placement overlaps a source checkout.".into());
        }
        same_volume(&common, parent)?;
        same_volume(&source, parent)?;
        same_volume(&primary, parent)?;
        guard_ancestors(parent)?;
        let ledger = common.join(LEDGER);
        if !fresh {
            directory(&ledger)?;
        }
        let _lock = acquire(&ledger)?;
        let placement = Self { common, ledger, home, primary, _lock };
        let proof = home_proof(&placement.ledger, &placement.home);
        match load(&proof)? {
            Some(proof) => verify_home(&placement.home, &proof)?,
            None if fresh && metadata(&placement.home)?.is_none() => {
                create_private_dir(&placement.home).map_err(fs_error)?;
                let identity = file_identity(&placement.home, true).ok_or(UNKNOWN)?;
                publish(&proof, &json!({"identity": identity}))?;
            }
            None => return Err(UNKNOWN.into()),
        }
        placement.validate_home()?;
        Ok(placement)
    }

    fn validate_home(&self) -> Result<(), String> {
        directory(&self.ledger)?;
        let admins = self.common.join("worktrees");
        if metadata(&admins)?.is_some() {
            directory(&admins)?;
        }
        verify_home(&self.home, &load(&home_proof(&self.ledger, &self.home))?.ok_or(UNKNOWN)?)?;
        same_volume(&self.common, &self.home)?;
        same_volume(&self.primary, &self.home)?;
        guard_ancestors(&self.home)
    }

    fn target<'a>(&self, root: &'a str) -> Result<&'a Path, String> {
        let path = Path::new(root);
        if path.parent() != Some(self.home.as_path()) || path.file_name().is_none() {
            return Err(UNKNOWN.into());
        }
        Ok(path)
    }

    fn receipt(&self, root: &str, branch: &str) -> Result<Value, String> {
        let path = self.target(root)?;
        let receipt = load(&receipt_path(&self.ledger, path))?.ok_or(UNKNOWN)?;
        if receipt.pointer("/checkout/branch").and_then(Value::as_str) != Some(branch) {
            return Err(UNKNOWN.into());
        }
        Ok(receipt)
    }

    // `false` is a missing owned checkout, not an unrecognized or replaced one.
    pub(super) fn present(&self, session: &Value, source: &str, saved: &Value) -> Result<bool, String> {
        self.validate_home()?;
        let root = s(saved, "root");
        let receipt = self.receipt(root, s(saved, "branch"))?;
        let owner = s(&receipt, "session");
        let inherited = owner != s(session, "id");
        if owner.is_empty() || (inherited && owner != s(session, "parentSessionId")) {
            return Err(UNKNOWN.into());
        }
        let path = self.target(root)?;
        if metadata(path)?.is_none() {
            return if inherited {
                Err("The parent chat's managed checkout was removed. Resume the parent chat to recover it first."
                    .into())
            } else {
                Ok(false)
            };
        }
        verify_checkout(&self.common, path, &receipt)?;
        if !git_paths(source)?.iter().any(|p| p == root) {
            return Err(UNKNOWN.into());
        }
        Ok(true)
    }

    pub(super) fn provision(
        &self,
        session: &Value,
        source: &str,
        previous: Option<&Value>,
        stacked: bool,
        defer: bool,
        build: impl FnOnce(&str, &str) -> Result<Value, String>,
    ) -> Result<(Value, bool), String> {
        self.validate_home()?;
        let session_id = s(session, "id");
        if session_id.is_empty() {
            return Err("Managed placement requires a saved chat ID.".into());
        }
        let plan_id = key(json!([self.home, session_id, previous.map(|w| s(w, "root"))]));
        let plan_path = self.ledger.join(format!("plan-{plan_id}"));
        let plan = match load(&plan_path)? {
            Some(plan) => plan,
            None => {
                let paths = git_paths(source)?;
                let (root, branch) = {
                    let taken = |n: &str| {
                        let n = format!("{n}-{}", &plan_id[..12]);
                        let target = self.home.join(&n);
                        !matches!(metadata(&target), Ok(None))
                            || paths.iter().any(|p| Path::new(p) == target)
                            || !matches!(load(&receipt_path(&self.ledger, &target)), Ok(None))
                            || git_ok(source, &["show-ref", "--verify", "--quiet", &format!("refs/heads/nekko/{n}")])
                    };
                    let name = format!("{}-{}", worktree_name(session, &taken, &mut math_random), &plan_id[..12]);
                    let branch = if stacked && let Some(previous) = previous {
                        s(previous, "branch").to_string()
                    } else {
                        format!("nekko/{name}")
                    };
                    (text(&self.home.join(&name))?.to_string(), branch)
                };
                let plan = json!({"root": root, "branch": branch});
                publish(&plan_path, &plan)?;
                plan
            }
        };
        let (root, branch) = (s(&plan, "root"), s(&plan, "branch"));
        let target = self.target(root)?;
        let checkout_path = receipt_path(&self.ledger, target);
        let prior = load(&checkout_path)?;
        if let Some(receipt) = prior.as_ref().filter(|r| s(r, "plan") == plan_id) {
            verify_checkout(&self.common, target, receipt)?;
            if !git_paths(source)?.iter().any(|p| p == root) {
                return Err(UNKNOWN.into());
            }
            return Ok((receipt["checkout"].clone(), true));
        }
        if metadata(target)?.is_some() {
            return Err("Managed checkout preparation was interrupted or its destination is already occupied. No existing files were changed.".into());
        }
        if defer {
            return Ok((plan, false));
        }
        let paths = git_paths(source)?;
        if paths.iter().any(|path| Path::new(path) == target) || prior.is_some() {
            return Err(UNKNOWN.into());
        }
        if let Some(previous) = previous.filter(|_| stacked) {
            if !git_ok(source, &["show-ref", "--verify", "--quiet", &format!("refs/heads/{branch}")]) {
                return Err("This stacked chat's branch was deleted. Start a new stacked chat; it cannot safely resume from HEAD.".into());
            }
            // Remove only the missing, owned registration, not every stale checkout in the repository.
            let old = s(previous, "root");
            if paths.iter().any(|path| path == old) {
                let receipt = self.receipt(old, branch)?;
                if s(&receipt, "session") != session_id {
                    return Err(UNKNOWN.into());
                }
                let old_path = self.target(old)?;
                verify_missing_registration(&self.common, old_path, &receipt)?;
                if metadata(old_path)?.is_some() {
                    return Err(UNKNOWN.into());
                }
                git(source, &["worktree", "remove", old]).map_err(|e| e.message)?;
            }
        } else if git_ok(source, &["show-ref", "--verify", "--quiet", &format!("refs/heads/{branch}")]) {
            return Err(UNKNOWN.into());
        }
        self.validate_home()?;
        if metadata(target)?.is_some() {
            return Err(UNKNOWN.into());
        }
        let checkout = build(root, branch)?;
        self.validate_home()?;
        let identity = footprint(&self.common, target)?;
        let receipt = json!({"plan": plan_id, "session": session_id, "checkout": checkout, "identity": identity});
        publish(&checkout_path, &receipt)?;
        Ok((checkout, true))
    }
}

fn verify_missing_registration(common: &Path, target: &Path, receipt: &Value) -> Result<(), String> {
    let dir = Path::new(receipt.pointer("/identity/2").and_then(Value::as_str).ok_or(UNKNOWN)?);
    let admins = common.join("worktrees");
    directory(&admins)?;
    if dir.parent() != Some(admins.as_path()) || file_identity(dir, true).ok_or(UNKNOWN)? != receipt["identity"][3] {
        return Err(UNKNOWN.into());
    }
    // For a missing checkout canonicalization is not possible; never accept an
    // ambiguous relative backlink for a deletion.
    if Path::new(&read_pointer(&dir.join("gitdir"))?) != target.join(".git") {
        return Err(UNKNOWN.into());
    }
    Ok(())
}

fn verify_checkout(common: &Path, root: &Path, receipt: &Value) -> Result<(), String> {
    if receipt.pointer("/checkout/root").and_then(Value::as_str) != Some(text(root)?)
        || footprint(common, root)? != receipt["identity"]
    {
        return Err(UNKNOWN.into());
    }
    Ok(())
}

/// Same owner, placement proof, and Git footprint used by restore. No create
/// or repair is permitted from a shell launch.
pub(crate) fn verify_launch(session: &Value, row: &Value) -> Result<(), String> {
    let source = s(row, "sourceRoot");
    let placement = Placement::open(source, s(row, "managedProjectId"), s(session, "profileId"), false)?;
    if !placement.present(session, source, row)? {
        return Err(UNKNOWN.into());
    }
    Ok(())
}

/// Inventory and deletion do not create or repair metadata. An older or foreign
/// Git registration in a reserved path is not enough to authorize operations.
pub(super) fn owned(common: &str, root: &str) -> Result<(), String> {
    let common = canonical(common)?;
    let ledger = common.join(LEDGER);
    directory(&ledger)?;
    let path = Path::new(root);
    let home = path.parent().ok_or(UNKNOWN)?;
    if !home.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with(PREFIX)) {
        return Err(UNKNOWN.into());
    }
    verify_home(home, &load(&home_proof(&ledger, home))?.ok_or(UNKNOWN)?)?;
    let receipt = load(&receipt_path(&ledger, path))?.ok_or(UNKNOWN)?;
    verify_checkout(&common, path, &receipt)
}

pub(super) fn lock_owned(common: &str, root: &str) -> Result<File, String> {
    let common = canonical(common)?;
    let ledger = common.join(LEDGER);
    directory(&ledger)?;
    let lock = lock(&ledger)?;
    owned(text(&common)?, root)?;
    Ok(lock)
}

/// A pilot's read-only reservation on the existing placement ledger. Reuse
/// this proof for revalidation rather than waiting on the lock it already holds.
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
pub(crate) struct PilotReservation(Placement);

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
impl PilotReservation {
    pub(crate) fn open(session: &Value, row: &Value) -> Result<Self, String> {
        let try_existing = |ledger: &Path| {
            let path = ledger.join("lock");
            if !metadata(&path)?.is_some_and(|m| m.is_file()) {
                return Err(UNKNOWN.into());
            }
            use std::os::unix::fs::OpenOptionsExt;
            let file = OpenOptions::new()
                .read(true)
                .write(true)
                .custom_flags(libc::O_NOFOLLOW)
                .open(path)
                .map_err(fs_error)?;
            file.try_lock().map_err(|_| UNKNOWN.to_owned())?;
            Ok(file)
        };
        Placement::open_with_lock(
            s(row, "sourceRoot"),
            s(row, "managedProjectId"),
            s(session, "profileId"),
            false,
            try_existing,
        )
        .map(Self)
    }

    pub(crate) fn verify(&self, session: &Value, row: &Value) -> Result<(), String> {
        let source = s(row, "sourceRoot");
        if common_dir(source)? != self.0.common || !self.0.present(session, source, row)? {
            return Err(UNKNOWN.into());
        }
        Ok(())
    }
}

/// The source may be selected through an alias, but the checked-out subfolder
/// itself must never redirect execution to another directory.
pub(super) fn workspace_path(root: &str, sub: &str, present: bool) -> Result<String, String> {
    let mut path = PathBuf::from(root);
    for component in Path::new(sub).components() {
        let std::path::Component::Normal(part) = component else { return Err(UNKNOWN.into()) };
        if part == ".git" {
            return Err(UNKNOWN.into());
        }
        path.push(part);
        if present {
            directory(&path)?;
        }
    }
    Ok(text(&path)?.to_string())
}

/// Copy configured ignored inputs without following symlinks or copying an
/// install. A directory listed by an include can hide a nested dependency tree.
pub(super) fn copy_include(source: &str, target: &str, relative: &str) -> Result<bool, String> {
    let source = canonical(source)?;
    let target = Path::new(target);
    directory(target)?;
    let relative = Path::new(relative);
    let mut from = source;
    let mut to = target.to_path_buf();
    let parts: Vec<_> = relative.components().collect();
    if parts.is_empty() {
        return Err(UNKNOWN.into());
    }
    for (i, part) in parts.iter().enumerate() {
        let std::path::Component::Normal(part) = part else { return Err(UNKNOWN.into()) };
        check_include_name(part)?;
        from.push(part);
        to.push(part);
        if i + 1 != parts.len() {
            directory(&from)?;
            ensure_include_dir(&to)?;
        }
    }
    if metadata(&to)?.is_some() {
        return Ok(false);
    }
    copy_input(&from, &to)?;
    Ok(true)
}

fn check_include_name(name: &std::ffi::OsStr) -> Result<(), String> {
    if matches!(
        name.to_string_lossy().to_ascii_lowercase().as_str(),
        ".git" | "node_modules" | ".pnp.cjs" | ".pnp.js" | ".pnp.loader.mjs"
    ) {
        return Err("A managed .worktreeinclude cannot copy Git metadata or a dependency install.".into());
    }
    Ok(())
}

fn ensure_include_dir(path: &Path) -> Result<(), String> {
    match fs::create_dir(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => directory(path),
        Err(e) => Err(fs_error(e)),
    }
}

fn copy_input(from: &Path, to: &Path) -> Result<(), String> {
    let meta = metadata(from)?.ok_or(UNKNOWN)?;
    if meta.is_dir() {
        directory(from)?;
        ensure_include_dir(to)?;
        for item in fs::read_dir(from).map_err(fs_error)? {
            let item = item.map_err(fs_error)?;
            let name = item.file_name();
            check_include_name(&name)?;
            copy_input(&item.path(), &to.join(name))?;
        }
    } else if meta.is_file() {
        let mut open = OpenOptions::new();
        open.read(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            open.custom_flags(libc::O_NOFOLLOW);
        }
        let mut input = open.open(from).map_err(fs_error)?;
        let mut output = OpenOptions::new().write(true).create_new(true).open(to).map_err(fs_error)?;
        io::copy(&mut input, &mut output).map_err(fs_error)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            output.set_permissions(fs::Permissions::from_mode(meta.permissions().mode() & 0o777)).map_err(fs_error)?;
        }
    } else {
        return Err("A managed .worktreeinclude cannot copy symbolic links or special files.".into());
    }
    Ok(())
}

#[cfg(all(test, unix))]
#[path = "managed_tests.rs"]
mod tests;
