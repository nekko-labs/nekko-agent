//! A separate, opt-in Storage cleanup. A cache name alone never proves ownership.
use serde_json::{Value, json};

pub(super) async fn route(ctx: &crate::routes::Ctx, request: Option<&Value>) -> Result<Value, String> {
    let request = request.cloned().unwrap_or_default();
    match request["action"].as_str() {
        Some("available") => return Ok(json!(cfg!(target_os = "macos"))),
        #[cfg(target_os = "macos")]
        Some("preview" | "clean") => {
            let permit = mac::SLOT.try_acquire().map_err(|_| "A build output check is already running.")?;
            let settings = crate::settings::current(ctx).await;
            let ctx = ctx.clone();
            return tokio::task::spawn_blocking(move || {
                let _permit = permit;
                mac::run(&ctx, &settings, &request)
            })
            .await
            .map_err(|e| e.to_string())?;
        }
        _ => {}
    }
    let _ = ctx;
    Err("Build output cleanup is unavailable or the request is invalid.".into())
}

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use crate::worktrees::{Candidate, candidates, git_no_locks};
    use sha2::{Digest, Sha256};
    use std::ffi::CString;
    use std::fs::{self, File, Metadata, OpenOptions};
    use std::io::{self, Read};
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    pub(super) static SLOT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    static PREVIEW: Mutex<Option<Preview>> = Mutex::new(None);
    const CACHE: &str = "target/debug/incremental";
    const TAG: &[u8] =
        b"Signature: 8a477f597d28d172789f06886806bc55\n# This file is a cache directory tag created by cargo.\n";
    const BIN: [&str; 3] = ["dep-graph.bin", "query-cache.bin", "work-products.bin"];
    const STALE: &str = "This preview is no longer current. Check build output again.";
    const LIMIT: usize = 20_000;

    struct Preview {
        at: Instant,
        rows: Vec<(String, [u8; 32])>,
    }
    #[derive(Debug, Eq, PartialEq)]
    struct Stamp([u64; 8]);
    impl Stamp {
        fn of(m: &Metadata) -> Self {
            Self([
                m.dev(),
                m.ino(),
                m.len(),
                m.mode().into(),
                m.mtime() as u64,
                m.mtime_nsec() as u64,
                m.ctime() as u64,
                m.ctime_nsec() as u64,
            ])
        }
        fn hash(&self, hash: &mut Sha256) {
            for value in self.0 {
                hash.update(value.to_le_bytes());
            }
        }
    }
    struct Item {
        parent: PathBuf,
        dir: Stamp,
        name: String,
        file: Stamp,
        bytes: u64,
    }
    struct Checked {
        fingerprint: [u8; 32],
        files: Vec<Item>,
        checkout: File,
        index: Stamp,
        _lock: File,
    }

    fn unknown() -> io::Error {
        io::Error::other("Output ownership could not be verified.")
    }
    fn uid() -> u32 {
        unsafe { libc::geteuid() }
    }
    fn owned_on_volume(m: &Metadata, device: u64) -> bool {
        m.uid() == uid() && m.dev() == device && m.mode() & 0o022 == 0
    }
    fn owned(m: &Metadata, device: u64, dir: bool) -> bool {
        owned_on_volume(m, device) && if dir { m.is_dir() } else { m.is_file() && m.nlink() == 1 }
    }
    fn open_dir(path: &Path) -> io::Result<File> {
        OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY).open(path)
    }
    // Every step below the checkout is opened relative to its pinned parent, never through a symlink.
    fn at(parent: &File, name: &str, flags: i32) -> io::Result<File> {
        let name = CString::new(name)?;
        // SAFETY: parent stays open, name is NUL-terminated, and neither O_CREAT nor O_TMPFILE is used.
        let fd = unsafe {
            libc::openat(
                parent.as_raw_fd(),
                name.as_ptr(),
                flags | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK,
            )
        };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: openat returned a new owned descriptor.
        Ok(unsafe { File::from_raw_fd(fd) })
    }
    fn descend(root: &File, path: &Path, dev: u64) -> io::Result<File> {
        let mut dir = root.try_clone()?;
        for part in path.components() {
            let std::path::Component::Normal(name) = part else { return Err(unknown()) };
            dir = at(&dir, name.to_str().ok_or_else(unknown)?, libc::O_DIRECTORY)?;
            if !owned(&dir.metadata()?, dev, true) {
                return Err(unknown());
            }
        }
        Ok(dir)
    }

    fn git_proof(c: &Candidate) -> Option<Stamp> {
        let git = |args: &[&str]| git_no_locks(&c.root, args).ok();
        let gitdir = PathBuf::from(git(&["rev-parse", "--absolute-git-dir"])?);
        let index_stamp = || {
            if gitdir.join("index.lock").symlink_metadata().err()?.kind() != io::ErrorKind::NotFound {
                return None;
            }
            let m = gitdir.join("index").symlink_metadata().ok()?;
            owned(&m, m.dev(), false).then(|| Stamp::of(&m))
        };
        let index = index_stamp()?;
        if git(&["rev-parse", "--show-toplevel"]).as_deref() != Some(&c.root)
            || git(&["rev-parse", "HEAD"]).as_deref() != Some(&c.listed_head)
            || git(&["ls-files", "--error-unmatch", "--", "Cargo.toml"])?.as_str() != "Cargo.toml"
            || !git(&["ls-files", "--", ":(icase)target"])?.is_empty()
            || git(&["ls-tree", "--name-only", "HEAD"])?.lines().any(|name| name.eq_ignore_ascii_case("target"))
            || git(&["check-ignore", "--", CACHE]).as_deref() != Some(CACHE)
        {
            return None;
        }
        (index_stamp()? == index).then_some(index)
    }

    fn inspect(c: &Candidate) -> Option<Checked> {
        let root = Path::new(&c.root);
        if c.locked.is_some() || c.root.bytes().any(|b| b.is_ascii_control()) || fs::canonicalize(root).ok()? != root {
            return None;
        }
        let checkout = open_dir(root).ok()?;
        let m = checkout.metadata().ok()?;
        let dev = m.dev();
        if !owned(&m, dev, true) {
            return None;
        }
        let target = descend(&checkout, Path::new("target"), dev).ok()?;
        let tag = at(&target, "CACHEDIR.TAG", 0).ok()?;
        let mut signature = vec![0; TAG.len()];
        if !owned(&tag.metadata().ok()?, dev, false) || (&tag).read_exact(&mut signature).is_err() || signature != TAG {
            return None;
        }
        let debug = descend(&target, Path::new("debug"), dev).ok()?;
        let lock = at(&debug, ".cargo-lock", 0).ok()?;
        // SAFETY: an existing Cargo build lock, held only while inspecting or deleting.
        if !owned(&lock.metadata().ok()?, dev, false)
            || unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0
        {
            return None;
        }
        let index = git_proof(c)?;
        let mut hash = Sha256::new();
        hash.update(c.root.as_bytes());
        hash.update(c.listed_head.as_bytes());
        hash.update(c.branch.as_deref().unwrap_or_default().as_bytes());
        Stamp::of(&m).hash(&mut hash);
        index.hash(&mut hash);
        Stamp::of(&tag.metadata().ok()?).hash(&mut hash);
        Stamp::of(&lock.metadata().ok()?).hash(&mut hash);
        let files = inventory(root, &checkout, dev, &mut hash).ok()?;
        (!files.is_empty()).then(|| Checked {
            fingerprint: hash.finalize().into(),
            files,
            checkout,
            index,
            _lock: lock,
        })
    }

    fn base36(s: &str) -> bool {
        !s.is_empty() && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
    }
    fn generation(s: &str) -> bool {
        let parts: Vec<_> = s.split('-').collect();
        matches!(parts.as_slice(), ["s", stamp, nonce, hash] if base36(stamp) && base36(nonce) && hash.len() == 25 && base36(hash))
    }
    fn entries(path: &Path, count: &mut usize) -> io::Result<Vec<String>> {
        let mut names = Vec::new();
        for entry in fs::read_dir(path)? {
            *count += 1;
            if *count > LIMIT {
                return Err(unknown());
            }
            names.push(entry?.file_name().into_string().map_err(|_| unknown())?);
        }
        names.sort_unstable();
        Ok(names)
    }
    fn inventory(root: &Path, checkout: &File, dev: u64, hash: &mut Sha256) -> io::Result<Vec<Item>> {
        let mut files = Vec::new();
        let mut count = 0;
        let cache = Path::new(CACHE);
        let incremental = descend(checkout, cache, dev)?;
        Stamp::of(&incremental.metadata()?).hash(hash);
        for krate in entries(&root.join(cache), &mut count)? {
            let Some((name, disambiguator)) = krate.rsplit_once('-') else { return Err(unknown()) };
            if name.is_empty()
                || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                || !base36(disambiguator)
            {
                return Err(unknown());
            }
            let crate_path = cache.join(krate);
            let crate_dir = descend(checkout, &crate_path, dev)?;
            Stamp::of(&crate_dir.metadata()?).hash(hash);
            for entry in entries(&root.join(&crate_path), &mut count)? {
                if let Some(stem) = entry.strip_suffix(".lock") {
                    let parts: Vec<_> = stem.split('-').collect();
                    if !matches!(parts.as_slice(), ["s", stamp, nonce] if base36(stamp) && base36(nonce))
                        || !owned(&at(&crate_dir, &entry, 0)?.metadata()?, dev, false)
                    {
                        return Err(unknown());
                    }
                    continue;
                }
                if !generation(&entry) {
                    return Err(unknown());
                }
                let parent = crate_path.join(&entry);
                let dir = descend(checkout, &parent, dev)?;
                let names = entries(&root.join(&parent), &mut count)?;
                if names.is_empty() {
                    continue;
                } // Empty generations from a prior cleanup.
                if !BIN.iter().all(|n| names.iter().any(|x| x == n)) {
                    return Err(unknown());
                }
                let stamp = Stamp::of(&dir.metadata()?);
                hash.update(parent.as_os_str().as_encoded_bytes());
                stamp.hash(hash);
                for name in names {
                    let mut file = at(&dir, &name, 0)?;
                    let m = file.metadata()?;
                    if !owned_on_volume(&m, dev) || !m.is_file() || m.nlink() == 0 {
                        return Err(unknown());
                    }
                    let mut magic = [0; 4];
                    file.read_exact(&mut magic)?;
                    let object = name.strip_suffix(".o").is_some_and(|stem| stem.len() >= 20 && base36(stem))
                        && matches!(magic, [0xcf, 0xfa, 0xed, 0xfe] | [0xce, 0xfa, 0xed, 0xfe]);
                    let recognized = if BIN.contains(&name.as_str()) {
                        &magic == b"RSIC"
                    } else if name == "metadata.rmeta" {
                        &magic == b"rust"
                    } else {
                        object
                    };
                    if !recognized {
                        return Err(unknown());
                    }
                    let file = Stamp::of(&m);
                    hash.update(name.as_bytes());
                    file.hash(hash);
                    // rustc may hard-link Mach-O objects into deps. Keep both names
                    // and never count that storage; other shared files remain unsafe.
                    if m.nlink() != 1 {
                        if !object {
                            return Err(unknown());
                        }
                        continue;
                    }
                    files.push(Item {
                        parent: parent.clone(),
                        dir: Stamp(stamp.0),
                        name,
                        file,
                        bytes: m.blocks().saturating_mul(512),
                    });
                }
            }
        }
        Ok(files)
    }

    // NUL-delimited lsof fields: includes cwd, executable and open files. A broken probe is not a quiet checkout.
    fn process_paths() -> Result<Vec<String>, String> {
        let (status, stdout, stderr) = crate::worktrees::run(
            "/usr/sbin/lsof",
            &["-nP", "-a", "-u", &uid().to_string(), "-F0pn"],
            "/",
            None,
            Duration::from_secs(8),
        )?;
        let own = format!("p{}", std::process::id());
        let mut paths = Vec::new();
        let (mut seen, mut ours) = (false, false);
        for field in stdout.split(|byte| *byte == 0) {
            let field = field.strip_prefix(b"\n").unwrap_or(field);
            if field.starts_with(b"p") {
                ours = field == own.as_bytes();
                seen |= ours;
            } else if !ours && field.starts_with(b"n/") {
                paths.push(String::from_utf8_lossy(&field[1..]).to_lowercase());
            }
        }
        if status != 0 || !stderr.is_empty() || !seen || paths.is_empty() || uid() == 0 {
            return Err("Could not check which programs are using worktrees. Nothing was cleaned.".into());
        }
        if let Ok(cwd) = std::env::current_dir() {
            paths.push(cwd.to_string_lossy().to_lowercase());
        }
        Ok(paths)
    }
    fn in_use(ctx: &crate::routes::Ctx, root: &str, paths: &[String]) -> bool {
        let lower = root.to_lowercase();
        if paths.iter().any(|p| p == &lower || p.strip_prefix(&lower).is_some_and(|p| p.starts_with('/'))) {
            return true;
        }
        let running = crate::routes::running_chats(ctx);
        crate::worktrees::every_chat_meta(&ctx.profiles.each()).iter().any(|chat| {
            let id = crate::worktrees::s(chat, "id");
            (running.iter().any(|r| r == id) || ctx.admission.is_admitting(id))
                && chat["gitWorktrees"].as_object().is_some_and(|trees| {
                    trees.values().any(|w| crate::worktrees::norm(crate::worktrees::s(w, "root")) == root)
                })
        })
    }

    fn clean(root: &Path, checkout: &File, files: &[Item]) -> (usize, u64) {
        let Ok(m) = checkout.metadata() else { return (0, 0) };
        if fs::canonicalize(root).as_deref().ok() != Some(root)
            || !open_dir(root).and_then(|f| f.metadata()).is_ok_and(|current| Stamp::of(&current) == Stamp::of(&m))
        {
            return (0, 0);
        }
        let (mut done, mut freed) = (0, 0u64);
        let mut parents = std::collections::BTreeMap::new();
        // Pin and validate every parent and file before touching the first file.
        for item in files {
            if !parents.contains_key(&item.parent) {
                let Ok(dir) = descend(checkout, &item.parent, m.dev()) else { return (0, 0) };
                if !dir.metadata().is_ok_and(|m| Stamp::of(&m) == item.dir) {
                    return (0, 0);
                }
                parents.insert(item.parent.clone(), dir);
            }
            if !at(&parents[&item.parent], &item.name, 0)
                .and_then(|f| f.metadata())
                .is_ok_and(|file| owned(&file, m.dev(), false) && Stamp::of(&file) == item.file)
            {
                return (0, 0);
            }
        }
        for item in files {
            let dir = &parents[&item.parent];
            let Ok(current) = descend(checkout, &item.parent, m.dev()).and_then(|f| f.metadata()) else { break };
            if current.ino() != item.dir.0[1]
                || !at(dir, &item.name, 0)
                    .and_then(|f| f.metadata())
                    .is_ok_and(|file| owned(&file, m.dev(), false) && Stamp::of(&file) == item.file)
            {
                break;
            }
            let Ok(name) = CString::new(item.name.as_str()) else { break };
            // SAFETY: a pinned parent and a checked single leaf name. No directory or symlink traversal.
            if unsafe { libc::unlinkat(dir.as_raw_fd(), name.as_ptr(), 0) } != 0 {
                break;
            }
            done += 1;
            freed = freed.saturating_add(item.bytes);
        }
        (done, freed)
    }

    pub(super) fn run(ctx: &crate::routes::Ctx, settings: &Value, request: &Value) -> Result<Value, String> {
        if ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]
            .iter()
            .any(|k| std::env::var_os(k).is_some())
        {
            return Err("Could not verify the checkout's Git state.".into());
        }
        let mut state = PREVIEW.lock().map_err(|_| STALE)?;
        if request["action"] == "preview" {
            *state = None;
            let paths = process_paths()?;
            let (mut offered, mut rows) = (Vec::new(), Vec::new());
            let mut kept = 0;
            for c in candidates(settings, &|_| None) {
                if !Path::new(&c.root).join(CACHE).exists() {
                    continue;
                }
                let checked = (!in_use(ctx, &c.root, &paths)).then(|| inspect(&c)).flatten();
                if let Some(checked) = checked {
                    let mut random = [0u8; 16];
                    getrandom::fill(&mut random).map_err(|_| "Could not create a confirmation.")?;
                    let token: String = random.iter().map(|b| format!("{b:02x}")).collect();
                    rows.push((token.clone(), checked.fingerprint));
                    let bytes = checked.files.iter().fold(0u64, |acc, i| acc.saturating_add(i.bytes));
                    offered.push(json!({ "root": c.root, "path": CACHE, "bytes": bytes, "token": token }));
                } else {
                    kept += 1;
                }
            }
            *state = Some(Preview { at: Instant::now(), rows });
            return Ok(json!({ "offered": offered, "kept": kept }));
        }
        let root = request["root"].as_str().ok_or(STALE)?;
        let token = request["token"].as_str().ok_or(STALE)?;
        let preview = state.take().filter(|p| p.at.elapsed() < Duration::from_secs(120)).ok_or(STALE)?;
        let (_, fingerprint) = preview.rows.into_iter().find(|(t, _)| t == token).ok_or(STALE)?;
        drop(state);
        let c = candidates(settings, &|_| None).into_iter().find(|c| c.root == root).ok_or(STALE)?;
        let checked = inspect(&c).filter(|c| c.fingerprint == fingerprint).ok_or(STALE)?;
        if in_use(ctx, root, &process_paths()?) {
            return Err("A program or chat is using this checkout. Nothing was cleaned.".into());
        }
        // Recheck Git after the potentially slow process probe, before the first unlink.
        if git_proof(&c).as_ref() != Some(&checked.index) {
            return Err(STALE.into());
        }
        let (files, freed) = clean(Path::new(root), &checked.checkout, &checked.files);
        Ok(json!({ "files": files, "freed": freed, "complete": files == checked.files.len() }))
    }
}
