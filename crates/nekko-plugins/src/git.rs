//! Fetching a plugin from a Git repository (#4825).
//!
//! The system `git` fetches one commit of the repository into a temp folder,
//! which is then read like any plugin folder and checked like any package.
//! Nothing from the repository runs: no hooks (`core.hooksPath` is empty and a
//! fresh repository has no templates), no submodules, no filters, no
//! credential helpers and no prompts; only `https` is allowed, including on
//! redirects. The fetch has a time limit and a size cap.

use crate::store::Source;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// The most a fetched repository may take on disk (its objects and files).
pub const MAX_FETCH_BYTES: u64 = 60 * 1024 * 1024;
/// How long the whole fetch may take.
pub const TIMEOUT: Duration = Duration::from_secs(90);
const MAX_REF_CHARS: usize = 200;

/// The https URL for what a person typed: `https://host/owner/repo`, or the
/// shorthand `github.com/owner/repo`. Anything else is refused, with why.
pub fn normalize_url(input: &str) -> Result<String, String> {
    let input = input.trim();
    let full = if let Some(rest) = input.strip_prefix("https://") {
        rest.to_string()
    } else if input.contains("://") || input.starts_with("git@") || input.contains(':') {
        return Err("only https:// repository URLs are supported".into());
    } else {
        input.to_string()
    };
    if full.chars().any(|c| c.is_whitespace() || c.is_control() || c == '\\') {
        return Err("the repository URL has characters a URL cannot hold".into());
    }
    let (authority, path) = full.split_once('/').unwrap_or((&full, ""));
    if authority.contains('@') {
        return Err("the repository URL may not carry a user name or password".into());
    }
    if path.contains(['?', '#']) {
        return Err("the repository URL may not have a query or fragment".into());
    }
    let (host, port) = match authority.split_once(':') {
        Some((h, p)) => (h, Some(p)),
        None => (authority, None),
    };
    if port.is_some_and(|p| p.is_empty() || p.len() > 5 || !p.bytes().all(|b| b.is_ascii_digit())) {
        return Err("the repository URL has a bad port".into());
    }
    let host = host.to_ascii_lowercase();
    let host_ok = host.contains('.')
        && host.split('.').all(|l| !l.is_empty() && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'));
    if !host_ok {
        return Err("the repository URL needs a host name, like github.com".into());
    }
    // A computer's own address or its network's is not a place plugins are published.
    let numeric = host.bytes().all(|b| b.is_ascii_digit() || b == b'.');
    if numeric || host.ends_with(".local") || host.ends_with(".internal") || host.ends_with(".localhost") {
        return Err("the repository must be on a public host name, not an address on this network".into());
    }
    let segments: Vec<&str> = path.trim_end_matches('/').split('/').collect();
    if segments.len() < 2 || segments.iter().any(|s| s.is_empty() || *s == "." || *s == "..") {
        return Err("the repository URL needs an owner and a name, like github.com/owner/repo".into());
    }
    let port = port.map(|p| format!(":{p}")).unwrap_or_default();
    Ok(format!("https://{host}{port}/{}", segments.join("/")))
}

/// A branch, tag or commit id that is safe to hand to `git fetch`.
pub fn check_ref(r: &str) -> Result<(), String> {
    let ok = !r.is_empty()
        && r.len() <= MAX_REF_CHARS
        && r.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'/' | b'-'))
        && !r.starts_with(['-', '/', '.'])
        && !r.ends_with(['/', '.'])
        && !r.contains("..")
        && !r.contains("//")
        && !r.ends_with(".lock");
    if ok { Ok(()) } else { Err(format!("\"{}\" is not a branch, tag or commit name", r.escape_debug())) }
}

/// A repository's one commit, in a temp folder that is removed when this is dropped.
#[derive(Debug)]
pub struct Fetched {
    dir: PathBuf,
    pub url: String,
    pub git_ref: Option<String>,
    pub commit: String,
}

impl Fetched {
    /// The folder holding the commit's files.
    pub fn path(&self) -> &Path {
        &self.dir
    }

    /// What the store records about where the plugin came from.
    pub fn source(&self) -> Source {
        Source::git(&self.url, self.git_ref.as_deref(), &self.commit)
    }
}

impl Drop for Fetched {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// Fetches `url` (checked by [`normalize_url`]) at `git_ref` (its default
/// branch when absent) into a temp folder.
pub fn fetch(url: &str, git_ref: Option<&str>) -> Result<Fetched, String> {
    let url = normalize_url(url)?;
    if let Some(r) = git_ref {
        check_ref(r)?;
    }
    fetch_from(&url, &url, git_ref, false)
}

/// The fetch itself. `remote` is what git is given; `url` is what is recorded.
/// `allow_file` lets tests serve a repository from a local path.
fn fetch_from(url: &str, remote: &str, git_ref: Option<&str>, allow_file: bool) -> Result<Fetched, String> {
    let dir = std::env::temp_dir().join(format!(
        "nekko-plugin-git-{}-{}",
        std::process::id(),
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos())
    ));
    std::fs::create_dir(&dir).map_err(|e| format!("a temporary folder could not be made: {e}"))?;
    // From here the folder goes away with `out`, whatever fails.
    let mut out = Fetched { dir, url: url.to_string(), git_ref: git_ref.map(str::to_string), commit: String::new() };
    let deadline = Instant::now() + TIMEOUT;
    let dest = out.dir.clone();
    let file_policy = if allow_file { "always" } else { "never" };
    let git = |args: &[&str]| run_git(&dest, file_policy, args, deadline);

    git(&["init", "--quiet", "--template="])?;
    git(&[
        "fetch",
        "--quiet",
        "--depth=1",
        "--no-tags",
        "--no-recurse-submodules",
        "--",
        remote,
        git_ref.unwrap_or("HEAD"),
    ])
    .map_err(|e| format!("the repository could not be fetched: {e}"))?;
    git(&["checkout", "--quiet", "--detach", "FETCH_HEAD"])?;
    let commit = git(&["rev-parse", "HEAD"])?;
    let commit = commit.trim();
    if commit.len() < 40 || !commit.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("git did not name the commit it fetched".into());
    }
    out.commit = commit.to_ascii_lowercase();
    Ok(out)
}

/// Runs `git` in `dir` with a config that refuses everything a repository could use to run code.
fn run_git(dir: &Path, file_policy: &str, args: &[&str], deadline: Instant) -> Result<String, String> {
    let null = if cfg!(windows) { "NUL" } else { "/dev/null" };
    let mut cmd = Command::new("git");
    cmd.arg("-C")
        .arg(dir)
        .args([
            "-c",
            &format!("core.hooksPath={null}"),
            "-c",
            "protocol.allow=never",
            "-c",
            "protocol.https.allow=always",
            "-c",
            &format!("protocol.file.allow={file_policy}"),
            "-c",
            "core.fsmonitor=false",
            "-c",
            "credential.helper=",
            "-c",
            "submodule.recurse=false",
            "-c",
            "filter.lfs.required=false",
            "-c",
            "filter.lfs.smudge=",
            "-c",
            "filter.lfs.process=",
            "-c",
            "advice.detachedHead=false",
        ])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .env("GIT_CONFIG_GLOBAL", null)
        .env("GIT_ASKPASS", "")
        .env("GIT_PAGER", "cat")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for var in
        ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_EXEC_PATH", "GIT_SSH_COMMAND"]
    {
        cmd.env_remove(var);
    }
    let mut child = cmd.spawn().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            "git is not installed on this computer".to_string()
        } else {
            format!("git could not start: {e}")
        }
    })?;
    // Both pipes are drained on threads so a chatty git never blocks on a full pipe.
    fn drain(pipe: Option<impl Read + Send + 'static>) -> std::thread::JoinHandle<Vec<u8>> {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            if let Some(mut p) = pipe {
                // Keep the first 64 KB and read on, so git is never blocked writing.
                let mut chunk = [0u8; 8192];
                while let Ok(n) = p.read(&mut chunk) {
                    if n == 0 {
                        break;
                    }
                    if buf.len() < 64 * 1024 {
                        buf.extend_from_slice(&chunk[..n]);
                    }
                }
            }
            buf
        })
    }
    let stdout = drain(child.stdout.take());
    let stderr = drain(child.stderr.take());
    let mut last_size_check = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) => {}
            Err(e) => return Err(format!("git could not be waited for: {e}")),
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("it took longer than {} seconds", TIMEOUT.as_secs()));
        }
        if last_size_check.elapsed() >= Duration::from_millis(250) {
            last_size_check = Instant::now();
            if folder_bytes(dir) > MAX_FETCH_BYTES {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("the repository is larger than {} MB", MAX_FETCH_BYTES / 1024 / 1024));
            }
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let out = String::from_utf8_lossy(&stdout.join().unwrap_or_default()).into_owned();
    let err = String::from_utf8_lossy(&stderr.join().unwrap_or_default()).into_owned();
    if status.success() {
        return Ok(out);
    }
    let first = err.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("git failed");
    Err(first.chars().take(300).collect())
}

/// The bytes of every file under `dir`; links are counted, never followed.
fn folder_bytes(dir: &Path) -> u64 {
    let mut total = 0u64;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(at) = stack.pop() {
        let Ok(list) = std::fs::read_dir(&at) else { continue };
        for e in list.flatten() {
            let Ok(meta) = e.metadata() else { continue };
            if meta.is_dir() {
                stack.push(e.path());
            } else {
                total = total.saturating_add(meta.len());
            }
        }
    }
    total
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_are_https_only_and_normalised() {
        assert_eq!(normalize_url("https://github.com/acme/hello").unwrap(), "https://github.com/acme/hello");
        assert_eq!(normalize_url("github.com/acme/hello").unwrap(), "https://github.com/acme/hello");
        assert_eq!(normalize_url("  https://GitHub.com/acme/hello/ ").unwrap(), "https://github.com/acme/hello");
        assert_eq!(normalize_url("https://GitHub.com/acme/hello.git/").unwrap(), "https://github.com/acme/hello.git");
        assert_eq!(normalize_url("https://git.example.org:8443/a/b/c").unwrap(), "https://git.example.org:8443/a/b/c");
        for bad in [
            "http://github.com/acme/hello",
            "git://github.com/acme/hello",
            "ssh://git@github.com/acme/hello",
            "git@github.com:acme/hello.git",
            "file:///tmp/repo",
            "/tmp/repo",
            "../repo",
            "https://user:pw@github.com/acme/hello",
            "https://github.com/acme/hello?x=1",
            "https://github.com/acme/hello#main",
            "https://github.com/acme",
            "https://github.com/../hello",
            "https://localhost/acme/hello",
            "https://127.0.0.1/acme/hello",
            "https://nas.local/acme/hello",
            "https://github.com/acme/hel lo",
            "https://-oops/a/b",
            "-oProxyCommand=x",
            "",
        ] {
            assert!(normalize_url(bad).is_err(), "{bad} should be refused");
        }
    }

    #[test]
    fn refs_cannot_be_options_or_paths_out() {
        for ok in ["main", "v1.2.3", "feature/x-y_z", &"a".repeat(40)] {
            assert!(check_ref(ok).is_ok(), "{ok}");
        }
        for bad in
            ["", "-x", "--upload-pack=sh", "a..b", "/abs", "a//b", ".hidden", "x.lock", "a b", "a;b", "a$(b)", "tail/"]
        {
            assert!(check_ref(bad).is_err(), "{bad:?}");
        }
        assert!(check_ref(&"a".repeat(201)).is_err());
    }

    fn git(dir: &Path, args: &[&str]) -> String {
        let out = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(["-c", "user.name=t", "-c", "user.email=t@example.org", "-c", "commit.gpgsign=false"])
            .args(args)
            .output()
            .unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    /// A repository with a post-checkout hook and a second branch, served by path.
    fn local_repo() -> (Fetched, PathBuf) {
        // `Fetched` doubles as a self-cleaning temp folder for the source repository.
        let src = Fetched {
            dir: std::env::temp_dir().join(
                format!("nekko-git-test-{}-{:?}", std::process::id(), std::thread::current().id())
                    .replace(['(', ')'], ""),
            ),
            url: String::new(),
            git_ref: None,
            commit: String::new(),
        };
        let _ = std::fs::remove_dir_all(&src.dir);
        std::fs::create_dir_all(&src.dir).unwrap();
        let p = src.dir.clone();
        git(&p, &["init", "--quiet", "--initial-branch=main"]);
        std::fs::write(p.join("nekko.json"), "{\"v\":1}").unwrap();
        git(&p, &["add", "."]);
        git(&p, &["commit", "--quiet", "-m", "one"]);
        git(&p, &["tag", "v1"]);
        std::fs::write(p.join("nekko.json"), "{\"v\":2}").unwrap();
        git(&p, &["commit", "--quiet", "-am", "two"]);
        (src, p)
    }

    #[test]
    fn fetches_a_ref_shallowly_and_cleans_up() {
        let (_src, p) = local_repo();
        let head = git(&p, &["rev-parse", "HEAD"]);
        let first = git(&p, &["rev-parse", "v1"]);
        let remote = p.to_str().unwrap();

        let latest = fetch_from("https://example.org/a/b", remote, None, true).unwrap();
        assert_eq!(latest.commit, head);
        assert_eq!(std::fs::read_to_string(latest.path().join("nekko.json")).unwrap(), "{\"v\":2}");
        assert_eq!(git(latest.path(), &["rev-list", "--count", "HEAD"]), "1", "shallow");

        let tag = fetch_from("https://example.org/a/b", remote, Some("v1"), true).unwrap();
        assert_eq!(tag.commit, first);
        assert_eq!(std::fs::read_to_string(tag.path().join("nekko.json")).unwrap(), "{\"v\":1}");
        assert_eq!(tag.source(), Source::git("https://example.org/a/b", Some("v1"), &first));

        let by_commit = fetch_from("https://example.org/a/b", remote, Some(&first), true).unwrap();
        assert_eq!(by_commit.commit, first);

        let gone = latest.path().to_path_buf();
        drop(latest);
        assert!(!gone.exists());
    }

    #[test]
    fn a_missing_ref_or_repository_is_an_error() {
        let (_src, p) = local_repo();
        let e = fetch_from("u", p.to_str().unwrap(), Some("nope"), true).unwrap_err();
        assert!(e.contains("could not be fetched"), "{e}");
        assert!(fetch_from("u", "/no/such/repo", None, true).is_err());
    }

    #[test]
    fn hooks_do_not_run_and_local_paths_are_refused_in_production() {
        let (_src, p) = local_repo();
        // Even a hook shipped in the source repository is not copied by a fetch; this checks the
        // destination never runs one: its own hooks folder is empty and hooksPath is off.
        let marker = p.join("ran");
        let hooks = p.join(".git").join("hooks");
        std::fs::write(hooks.join("post-checkout"), format!("#!/bin/sh\ntouch '{}'\n", marker.display())).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(hooks.join("post-checkout"), std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let ok = fetch_from("u", p.to_str().unwrap(), None, true).unwrap();
        assert!(!marker.exists());
        assert!(!ok.path().join("ran").exists());
        // The public entry point only takes https.
        assert!(fetch(p.to_str().unwrap(), None).is_err());
        // And a file remote is refused by git itself when the policy is "never".
        assert!(fetch_from("u", p.to_str().unwrap(), None, false).is_err());
    }
}
