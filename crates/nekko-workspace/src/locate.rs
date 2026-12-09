//! Finding a file a chat made when its folder no longer has it (`repo:locate`).
//!
//! A link in a chat names a file that was written in a git worktree, merged,
//! and then removed with the worktree, so it is in the repo's git objects and
//! in no folder. This looks, in order, in the repo's other worktrees and then
//! in git (the remote default branch as last fetched, the local default
//! branch, the newest other ref), and copies what it finds in git, together
//! with the other files of its folder, into a cache folder in the app's data
//! directory. The viewer opens that copy like any other file.
//!
//! Read only on the repo: only `rev-parse`, `ls-tree`, `cat-file`,
//! `for-each-ref` and `worktree list` run, with hooks, fsmonitor, pagers and
//! prompts off and a timeout; nothing is fetched. The only thing written is
//! the cache folder. Paths are repo-relative with no `..` and no NUL.

use crate::gitops::exec;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant, SystemTime};

/// Largest file opened from git.
pub const MAX_BLOB: u64 = 8 * 1024 * 1024;
/// Files copied from the file's folder (the file itself is always first).
pub const MAX_FOLDER_FILES: usize = 200;
/// Bytes copied from the file's folder, the file included.
pub const MAX_FOLDER_BYTES: u64 = 16 * 1024 * 1024;
/// Copies kept in the cache (one per repo and commit); the oldest used go first.
pub const MAX_ENTRIES: usize = 16;
/// Repos looked in when the path's folder is not a repo itself.
const MAX_REPOS: usize = 24;
/// Refs beyond the defaults that are searched, newest first.
const MAX_OTHER_REFS: usize = 30;
/// Folder entries read when looking for repos one level inside a folder.
const MAX_SCAN: usize = 400;
/// The whole search gives up here, whatever is left.
const DEADLINE: Duration = Duration::from_secs(12);
const CALL: Duration = Duration::from_secs(8);
/// Where made files live in a repo (the designs folder).
const DESIGNS: &str = "nekko-designs";
/// The cache folder inside the data directory.
pub const CACHE_FOLDER: &str = "linked-files";

pub struct Locator {
    git: String,
}

impl Default for Locator {
    fn default() -> Self {
        Self { git: "git".into() }
    }
}

/// The path as forward slashes, no trailing slash, a Git Bash `/c/x` as `C:/x` on Windows.
fn norm(p: &str) -> String {
    let p = p.replace('\\', "/");
    let b = p.as_bytes();
    let p = if cfg!(windows) && b.len() >= 3 && b[0] == b'/' && b[1].is_ascii_alphabetic() && b[2] == b'/' {
        format!("{}:/{}", b[1].to_ascii_uppercase() as char, &p[3..])
    } else {
        p
    };
    let t = p.trim_end_matches('/');
    if t.is_empty() { p } else { t.to_string() }
}

/// `a/./b/../c` resolved without touching the disk. None when it climbs out of its root or has control characters.
fn clean(p: &str) -> Option<String> {
    if p.chars().any(char::is_control) {
        return None;
    }
    let p = norm(p);
    let (root, rest) = match p.strip_prefix('/') {
        Some(r) => ("/".to_string(), r.to_string()),
        None if p.len() >= 2 && p.as_bytes()[1] == b':' => {
            (format!("{}/", &p[..2]), p[2..].trim_start_matches('/').to_string())
        }
        None => (String::new(), p.clone()),
    };
    let mut out: Vec<&str> = Vec::new();
    for seg in rest.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                out.pop()?;
            }
            s => out.push(s),
        }
    }
    Some(format!("{root}{}", out.join("/")))
}

/// A repo-relative path git may be asked for: no `..`, no absolute form, no NUL or control characters.
pub fn safe_rel(rel: &str) -> bool {
    let drive = rel.len() >= 2 && rel.as_bytes()[1] == b':';
    let bad = rel.is_empty()
        || rel.starts_with(['/', '\\'])
        || drive
        || rel.chars().any(char::is_control)
        || rel.split(['/', '\\']).any(|s| s == ".." || s == ".");
    !bad
}

/// A file name that is safe to create in the cache on any system.
fn safe_name(n: &str) -> bool {
    !n.is_empty()
        && n.len() <= 200
        && n != "."
        && n != ".."
        && !n.ends_with(' ')
        && !n.ends_with('.')
        && !n.chars().any(|c| c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
}

fn is_under(path: &str, root: &str) -> Option<String> {
    let (p, r) = (path.to_lowercase(), root.to_lowercase());
    let r = r.trim_end_matches('/');
    if p.len() > r.len() + 1 && p.starts_with(r) && p.as_bytes()[r.len()] == b'/' {
        Some(path[r.len() + 1..].to_string())
    } else {
        None
    }
}

/// A repo-relative path with the worktree folder it was written in taken off.
fn without_worktree(rel: &str) -> String {
    let parts: Vec<&str> = rel.split('/').collect();
    let skip = match parts.as_slice() {
        [".worktrees", _, _, ..] => 2,
        [".claude", "worktrees", _, _, ..] => 3,
        _ => 0,
    };
    parts[skip..].join("/")
}

/// The repo-relative places a file may be, best first: the same path, a made file by name in the designs
/// folder, and the path with its first folder taken off (a removed sibling checkout named it).
fn variants(rel: &str, made: bool) -> Vec<String> {
    let name = rel.rsplit('/').next().unwrap_or(rel);
    let mut v = vec![rel.to_string()];
    if made {
        v.push(format!("{DESIGNS}/{name}"));
    }
    if let Some((first, rest)) = rel.split_once('/')
        && rest.contains('/')
        && !first.eq_ignore_ascii_case(DESIGNS)
    {
        v.push(rest.to_string());
    }
    let mut seen = HashSet::new();
    v.retain(|p| safe_rel(p) && seen.insert(p.clone()));
    v
}

struct Repo {
    top: String,
    variants: Vec<String>,
}

#[derive(Default)]
struct Checked {
    repos: usize,
    worktrees: usize,
    refs: usize,
}

struct Hit {
    path: String,
    label: String,
    at: SystemTime,
}

impl Locator {
    pub fn new(git: &str) -> Self {
        Self { git: git.into() }
    }

    async fn run(&self, dir: &str, args: &[&str]) -> Option<crate::gitops::Run> {
        let mut full =
            vec!["--no-pager", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "core.pager=cat"];
        full.extend_from_slice(args);
        let r = exec(
            &self.git,
            dir,
            &full,
            &[("GIT_OPTIONAL_LOCKS", "0"), ("GIT_LITERAL_PATHSPECS", "1"), ("GIT_ASKPASS", "echo"), ("LC_ALL", "C")],
            CALL,
            4 * 1024 * 1024,
        )
        .await;
        Some(r)
    }

    async fn out(&self, dir: &str, args: &[&str]) -> Option<String> {
        let r = self.run(dir, args).await?;
        r.ok.then(|| r.stdout.trim().to_string()).filter(|s| !s.is_empty())
    }

    async fn toplevel(&self, dir: &str) -> Option<String> {
        self.out(dir, &["rev-parse", "--show-toplevel"]).await.map(|t| norm(&t))
    }

    /// `repo:locate`: `{ path, made }` in, what was found out. Never an error for a file that is simply nowhere.
    pub async fn locate(&self, cache_root: &Path, req: &Value) -> Result<Value, String> {
        let asked = req.get("path").and_then(Value::as_str).unwrap_or_default();
        let made = req.get("made").and_then(Value::as_bool).unwrap_or(false);
        if asked.is_empty() || asked.contains('\0') {
            return Err("Name the file to look for.".into());
        }
        let Some(path) = clean(asked) else { return Err("That path is not one the search will follow.".into()) };
        let started = Instant::now();
        let mut checked = Checked::default();
        let mut repos = self.repos_for(&path, made).await;
        checked.repos = repos.len();
        if repos.is_empty() {
            return Ok(not_found(&checked, None));
        }
        repos.truncate(MAX_REPOS);

        // 1. The repo's other worktrees. The newest copy wins.
        let mut best: Option<Hit> = None;
        for repo in &repos {
            for (w, label) in self.worktrees(&repo.top).await {
                if norm(&w).eq_ignore_ascii_case(&path) || !Path::new(&w).is_dir() {
                    continue;
                }
                checked.worktrees += 1;
                for v in &repo.variants {
                    let candidate = Path::new(&w).join(v);
                    let Ok(meta) = std::fs::metadata(&candidate) else { continue };
                    if !meta.is_file() || norm(&candidate.to_string_lossy()).eq_ignore_ascii_case(&path) {
                        continue;
                    }
                    let at = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
                    if best.as_ref().is_none_or(|b| at > b.at) {
                        best = Some(Hit { path: norm(&candidate.to_string_lossy()), label: label.clone(), at });
                    }
                    break;
                }
            }
        }
        if let Some(hit) = best {
            return Ok(json!({
                "found": true, "source": "worktree", "path": hit.path, "label": hit.label, "readOnly": false,
            }));
        }

        // 2. Git: the default refs of every repo first, then the newest other refs.
        let mut too_big: Option<Value> = None;
        for pass in 0..2 {
            for repo in &repos {
                for r in self.refs(&repo.top, pass == 1).await {
                    if started.elapsed() > DEADLINE {
                        return Ok(not_found(&checked, too_big));
                    }
                    checked.refs += 1;
                    let Some((rel, size)) = self.blob_at(&repo.top, &r, &repo.variants).await else { continue };
                    if size > MAX_BLOB {
                        too_big.get_or_insert(json!({ "ref": short_ref(&r), "bytes": size, "limit": MAX_BLOB }));
                        continue;
                    }
                    match self.materialize(cache_root, &repo.top, &r, &rel).await {
                        Ok(mut found) => {
                            self.prune(cache_root, &repo.top).await;
                            found["label"] = json!(format!("From {}, not in this folder yet", short_ref(&r)));
                            return Ok(found);
                        }
                        Err(e) => return Err(e),
                    }
                }
            }
        }
        Ok(not_found(&checked, too_big))
    }

    /// The repos the path may belong to: its own, or the ones one level inside the nearest folder that exists.
    async fn repos_for(&self, path: &str, made: bool) -> Vec<Repo> {
        let mut ancestor = Path::new(path).parent().map(|p| p.to_path_buf());
        while let Some(p) = &ancestor {
            if p.is_dir() {
                break;
            }
            ancestor = p.parent().map(|p| p.to_path_buf());
        }
        let Some(dir) = ancestor else { return Vec::new() };
        let dir_s = norm(&dir.to_string_lossy());
        if let Some(top) = self.toplevel(&dir_s).await {
            let Some(rel) = is_under(path, &top) else { return Vec::new() };
            let rel = without_worktree(&rel);
            return vec![Repo { top, variants: variants(&rel, made) }];
        }
        // Not a repo: the repos one level inside it, with the path as it is from here.
        let Some(rel) = is_under(path, &dir_s) else { return Vec::new() };
        let Ok(entries) = std::fs::read_dir(&dir) else { return Vec::new() };
        let mut found = Vec::new();
        for e in entries.flatten().take(MAX_SCAN) {
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with('.') || !e.path().join(".git").exists() || found.len() >= MAX_REPOS {
                continue;
            }
            let child = norm(&e.path().to_string_lossy());
            // The repo's own folder, as the path may start with it (`nekko-agent/nekko-designs/x.html`).
            let inner =
                rel.strip_prefix(&format!("{name}/")).map(without_worktree).unwrap_or_else(|| without_worktree(&rel));
            if let Some(top) = self.toplevel(&child).await {
                found.push(Repo { top, variants: variants(&inner, made) });
            }
        }
        found
    }

    /// Every worktree of the repo with a name for it: git's list, then `.worktrees/*` and `.claude/worktrees/*`.
    async fn worktrees(&self, top: &str) -> Vec<(String, String)> {
        let mut out: Vec<(String, String)> = Vec::new();
        let repo_name = top.rsplit('/').next().unwrap_or(top).to_string();
        let mut main = top.to_string();
        if let Some(list) = self.out(top, &["worktree", "list", "--porcelain"]).await {
            for (i, line) in list.lines().filter_map(|l| l.strip_prefix("worktree ")).enumerate() {
                let w = norm(line);
                if i == 0 {
                    main = w.clone();
                    out.push((w, format!("From the main checkout of {repo_name}")));
                } else {
                    let name = w.rsplit('/').next().unwrap_or(&w).to_string();
                    out.push((w, format!("From the worktree {name}")));
                }
            }
        }
        for sub in [".worktrees", ".claude/worktrees"] {
            let Ok(entries) = std::fs::read_dir(Path::new(&main).join(sub)) else { continue };
            for e in entries.flatten().take(MAX_SCAN) {
                let w = norm(&e.path().to_string_lossy());
                if e.path().is_dir() && !out.iter().any(|(o, _)| o.eq_ignore_ascii_case(&w)) {
                    let name = e.file_name().to_string_lossy().to_string();
                    out.push((w, format!("From the worktree {name}")));
                }
            }
        }
        out
    }

    /// The refs to look in: the defaults (remote as last fetched, then local), or the newest others.
    async fn refs(&self, top: &str, others: bool) -> Vec<String> {
        if others { self.other_refs(top).await } else { self.default_refs(top).await }
    }

    async fn default_refs(&self, top: &str) -> Vec<String> {
        let exists = |r: String| async move {
            self.out(top, &["rev-parse", "-q", "--verify", &format!("{r}^{{commit}}")]).await.map(|_| r)
        };
        {
            let mut out = Vec::new();
            let head = self.out(top, &["symbolic-ref", "-q", "refs/remotes/origin/HEAD"]).await;
            let default = head.as_deref().and_then(|h| h.strip_prefix("refs/remotes/origin/")).map(str::to_string);
            let mut remote = vec![];
            if let Some(h) = &head {
                remote.push(h.clone());
            }
            remote.extend(["refs/remotes/origin/main".to_string(), "refs/remotes/origin/master".to_string()]);
            for r in remote {
                if let Some(r) = exists(r).await
                    && !out.contains(&r)
                {
                    out.push(r);
                    break;
                }
            }
            let mut local = vec![];
            if let Some(d) = default {
                local.push(format!("refs/heads/{d}"));
            }
            local.extend(["refs/heads/main".to_string(), "refs/heads/master".to_string()]);
            for r in local {
                if let Some(r) = exists(r).await
                    && !out.contains(&r)
                {
                    out.push(r);
                    break;
                }
            }
            out
        }
    }

    async fn other_refs(&self, top: &str) -> Vec<String> {
        let defaults = self.default_refs(top).await;
        let listed = self
            .out(
                top,
                &[
                    "for-each-ref",
                    "--sort=-committerdate",
                    &format!("--count={}", MAX_OTHER_REFS + 4),
                    "--format=%(refname)",
                    "refs/heads",
                    "refs/remotes",
                ],
            )
            .await
            .unwrap_or_default();
        listed
            .lines()
            .filter(|r| !r.ends_with("/HEAD") && !defaults.iter().any(|d| d == r))
            .take(MAX_OTHER_REFS)
            .map(str::to_string)
            .collect()
    }

    /// The first of `variants` that is a file at `rev`: its path and size.
    async fn blob_at(&self, top: &str, rev: &str, variants: &[String]) -> Option<(String, u64)> {
        let mut args = vec!["ls-tree", "-l", "-z", rev, "--"];
        args.extend(variants.iter().map(String::as_str));
        let r = self.run(top, &args).await?;
        if !r.ok {
            return None;
        }
        let entries: Vec<(String, u64)> = r
            .stdout
            .split('\0')
            .filter_map(|e| {
                let (meta, name) = e.split_once('\t')?;
                let mut f = meta.split_whitespace();
                let (mode, kind, _sha, size) = (f.next()?, f.next()?, f.next()?, f.next()?);
                (kind == "blob" && (mode == "100644" || mode == "100755"))
                    .then(|| (name.to_string(), size.parse().unwrap_or(0)))
            })
            .collect();
        variants.iter().find_map(|v| entries.iter().find(|(n, _)| n == v).cloned())
    }

    /// Copy the file and the other files of its folder at `rev` into the cache. Returns the found-file answer.
    async fn materialize(&self, cache_root: &Path, top: &str, rev: &str, rel: &str) -> Result<Value, String> {
        let commit = self
            .out(top, &["rev-parse", &format!("{rev}^{{commit}}")])
            .await
            .ok_or("That version could not be read.")?;
        if commit.len() < 12 || !commit.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("That version could not be read.".into());
        }
        let key = hex12(&Sha256::digest(top.to_lowercase().as_bytes()));
        let base = cache_root.join(&key);
        let dest_root = base.join(&commit[..12]);
        std::fs::create_dir_all(&dest_root).map_err(|e| format!("The cache folder could not be made: {e}"))?;
        let _ = std::fs::write(base.join("repo.txt"), top);
        let (folder, file) = rel.rsplit_once('/').map_or(("", rel), |(f, n)| (f, n));
        if !rel.split('/').all(safe_name) {
            return Err("That file name cannot be opened from git on this system.".into());
        }
        // The folder's own files, the file first.
        let mut args = vec!["ls-tree", "-l", "-z", commit.as_str()];
        let dir_spec = format!("{folder}/");
        if !folder.is_empty() {
            args.extend(["--", dir_spec.as_str()]);
        }
        let r = self.run(top, &args).await.ok_or("Git could not be run.")?;
        if !r.ok {
            return Err("The folder could not be read from git.".into());
        }
        let mut files: Vec<(String, String, u64)> = Vec::new(); // name, sha, size
        for e in r.stdout.split('\0') {
            let Some((meta, name)) = e.split_once('\t') else { continue };
            let mut f = meta.split_whitespace();
            let (Some(mode), Some(kind), Some(sha), Some(size)) = (f.next(), f.next(), f.next(), f.next()) else {
                continue;
            };
            let name = if folder.is_empty() { name } else { name.strip_prefix(&dir_spec).unwrap_or(name) };
            if kind != "blob" || !(mode == "100644" || mode == "100755") || name.contains('/') || !safe_name(name) {
                continue;
            }
            files.push((name.to_string(), sha.to_string(), size.parse().unwrap_or(0)));
        }
        files.sort_by_key(|(n, _, _)| n != file);
        let (mut bytes, mut copied, mut capped) = (0u64, 0usize, false);
        let dir = dest_root.join(folder);
        std::fs::create_dir_all(&dir).map_err(|e| format!("The cache folder could not be made: {e}"))?;
        for (name, sha, size) in &files {
            let is_file = name == file;
            if !is_file && (copied >= MAX_FOLDER_FILES || bytes + size > MAX_FOLDER_BYTES || *size > MAX_BLOB) {
                capped = true;
                continue;
            }
            let target = dir.join(name);
            if !is_file_cached(&target, *size)
                && let Err(e) = self.blob_to(top, sha, &target, *size).await
            {
                // A sibling that cannot be copied is left out; the file asked for is the point.
                if is_file {
                    return Err(e);
                }
                capped = true;
                continue;
            }
            bytes += size;
            copied += 1;
        }
        // Touch the entry so eviction keeps what is used.
        let _ = std::fs::write(dest_root.join(".used"), now_marker());
        let path = norm(&dir.join(file).to_string_lossy());
        Ok(json!({
            "found": true,
            "source": "git",
            "path": path,
            "ref": short_ref(rev),
            "commit": &commit[..12],
            "repo": top,
            "readOnly": true,
            "folderFiles": copied,
            "folderCapped": capped,
        }))
    }

    /// Write one blob to `target` (beside it first, then renamed), read only.
    async fn blob_to(&self, top: &str, sha: &str, target: &Path, size: u64) -> Result<(), String> {
        if !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("That version could not be read.".into());
        }
        let tmp = target.with_extension(format!("{}.part", std::process::id()));
        let file = std::fs::File::create(&tmp).map_err(|e| format!("The cache could not be written: {e}"))?;
        let mut cmd = tokio::process::Command::new(&self.git);
        cmd.args(["--no-pager", "-c", "core.fsmonitor=false", "cat-file", "blob", sha])
            .current_dir(top)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .stdin(Stdio::null())
            .stdout(Stdio::from(file))
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let ok = match cmd.spawn() {
            Ok(mut child) => matches!(tokio::time::timeout(CALL, child.wait()).await, Ok(Ok(s)) if s.success()),
            Err(_) => false,
        };
        let written = std::fs::metadata(&tmp).map(|m| m.len()).unwrap_or(u64::MAX);
        if !ok || written != size || written > MAX_BLOB {
            let _ = std::fs::remove_file(&tmp);
            return Err("A file could not be copied out of git.".into());
        }
        if target.exists() {
            let _ = remove_tree(target);
        }
        std::fs::rename(&tmp, target).map_err(|e| format!("The cache could not be written: {e}"))?;
        if let Ok(meta) = std::fs::metadata(target) {
            let mut perms = meta.permissions();
            perms.set_readonly(true);
            let _ = std::fs::set_permissions(target, perms);
        }
        Ok(())
    }

    /// Drop copies nobody can ask for again, then the oldest beyond the cap: a copy whose repo is gone, a
    /// commit of this repo that no ref points at any more, then the oldest used.
    async fn prune(&self, cache_root: &Path, top: &str) {
        let key = hex12(&Sha256::digest(top.to_lowercase().as_bytes()));
        let tips: HashSet<String> = self
            .out(top, &["for-each-ref", "--format=%(objectname)", "refs/heads", "refs/remotes"])
            .await
            .unwrap_or_default()
            .lines()
            .map(|l| l.trim()[..l.trim().len().min(12)].to_string())
            .collect();
        let Ok(keys) = std::fs::read_dir(cache_root) else { return };
        let mut entries: Vec<(SystemTime, PathBuf)> = Vec::new();
        for k in keys.flatten() {
            let repo = std::fs::read_to_string(k.path().join("repo.txt")).unwrap_or_default();
            if !repo.is_empty() && !Path::new(&repo).exists() {
                let _ = remove_tree(&k.path());
                continue;
            }
            let Ok(commits) = std::fs::read_dir(k.path()) else { continue };
            for c in commits.flatten().filter(|c| c.path().is_dir()) {
                let name = c.file_name().to_string_lossy().to_string();
                if k.file_name().to_string_lossy() == key && !tips.is_empty() && !tips.contains(&name) {
                    let _ = remove_tree(&c.path());
                    continue;
                }
                let used = std::fs::metadata(c.path().join(".used")).or_else(|_| std::fs::metadata(c.path()));
                entries.push((used.and_then(|m| m.modified()).unwrap_or(SystemTime::UNIX_EPOCH), c.path()));
            }
        }
        if entries.len() > MAX_ENTRIES {
            entries.sort();
            for (_, p) in entries.iter().take(entries.len() - MAX_ENTRIES) {
                let _ = remove_tree(p);
            }
        }
    }
}

fn not_found(checked: &Checked, too_big: Option<Value>) -> Value {
    json!({
        "found": false,
        "checked": { "repos": checked.repos, "worktrees": checked.worktrees, "refs": checked.refs },
        "tooLarge": too_big,
    })
}

fn short_ref(r: &str) -> String {
    r.strip_prefix("refs/remotes/").or_else(|| r.strip_prefix("refs/heads/")).unwrap_or(r).to_string()
}

fn hex12(d: &[u8]) -> String {
    d.iter().take(6).map(|b| format!("{b:02x}")).collect()
}

fn now_marker() -> String {
    SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_millis().to_string()).unwrap_or_default()
}

fn is_file_cached(target: &Path, size: u64) -> bool {
    std::fs::metadata(target).is_ok_and(|m| m.is_file() && m.len() == size)
}

/// Delete a folder or file, clearing the read-only marks the cache sets (Windows will not delete them otherwise).
fn remove_tree(p: &Path) -> std::io::Result<()> {
    fn clear(p: &Path) {
        if let Ok(meta) = std::fs::symlink_metadata(p) {
            let mut perms = meta.permissions();
            #[allow(clippy::permissions_set_readonly_false)]
            perms.set_readonly(false);
            let _ = std::fs::set_permissions(p, perms);
            if meta.is_dir()
                && let Ok(rd) = std::fs::read_dir(p)
            {
                for e in rd.flatten() {
                    clear(&e.path());
                }
            }
        }
    }
    clear(p);
    if p.is_dir() { std::fs::remove_dir_all(p) } else { std::fs::remove_file(p) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_resolves_dots_and_refuses_climbing_out() {
        assert_eq!(clean("C:\\a\\b\\..\\c").as_deref(), Some("C:/a/c"));
        assert_eq!(clean("/usr/./b//c/").as_deref(), Some("/usr/b/c"));
        assert_eq!(clean("/../etc"), None);
        assert_eq!(clean("a\u{0}b"), None);
    }

    #[test]
    fn safe_rel_refuses_the_ways_out() {
        for bad in ["", "/etc/passwd", "\\x", "C:/x", "a/../b", "../b", "a/./b", "a\0b"] {
            assert!(!safe_rel(bad), "{bad:?}");
        }
        assert!(safe_rel("nekko-designs/a.html"));
    }

    #[test]
    fn worktree_folders_come_off_and_variants_are_ordered() {
        assert_eq!(without_worktree(".worktrees/x/nekko-designs/a.html"), "nekko-designs/a.html");
        assert_eq!(without_worktree(".claude/worktrees/y/apps/a.html"), "apps/a.html");
        assert_eq!(without_worktree("apps/a.html"), "apps/a.html");
        assert_eq!(variants("old/apps/a.html", true), ["old/apps/a.html", "nekko-designs/a.html", "apps/a.html"]);
        assert_eq!(variants("nekko-designs/a.html", true), ["nekko-designs/a.html"]);
    }

    #[test]
    fn names_the_cache_refuses() {
        for bad in ["", "..", "a:b", "a/b", "x.", "con*", "tab\t"] {
            assert!(!safe_name(bad), "{bad:?}");
        }
        assert!(safe_name("billing-storyboards-design.html"));
    }
}
