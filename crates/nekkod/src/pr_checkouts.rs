//! A workflow run's checkout of a pull request: a detached Git worktree of
//! the project's repository at the PR's head (`git fetch origin
//! pull/<n>/head`), under the profile's `workflow-checkouts/<run>`, removed when the
//! run ends. The user's checkout is never touched: the fetch lands on a ref of
//! the run's own (`refs/nekko-runs/<run>`), deleted with the worktree. A folder
//! whose `origin` is not the event's repo is refused before the fetch: its PR
//! of the same number is other code, and the run would post about it.
//!
//! The run chat gets the checkout as its `gitWorktrees` record for the folder,
//! the same record a worktree chat keeps, so its tools work in the checkout.

use crate::worktrees::{git, run, run_with_env};
use serde_json::{Value, json};
use std::path::Path;
use std::time::Duration;

/// A first fetch of a PR on a large repository can take a while.
const FETCH_TIMEOUT: Duration = Duration::from_secs(180);

/// The remote a fetch uses: the URL that was checked, whatever `origin` has become since.
const CHECKED: &str = "nekko-checked-origin";

type FetchResult = Result<(i32, Vec<u8>, Vec<u8>), String>;
type VerifiedOrigin = (String, Vec<(String, String)>);

fn checkouts_dir(profile_dir: &Path) -> std::path::PathBuf {
    profile_dir.join("workflow-checkouts")
}

fn run_ref(run_id: &str) -> String {
    format!("refs/nekko-runs/{run_id}")
}

fn safe_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 80 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Make the checkout for run `run_id` of `repo`'s PR `number` from the
/// repository holding `folder`: the chat's `gitWorktrees` record.
pub fn make(profile_dir: &Path, folder: &str, repo: &str, number: &str, run_id: &str) -> Result<Value, String> {
    make_with_fetch(profile_dir, folder, repo, number, run_id, |root, spec, env| {
        run_with_env("git", &["fetch", "--no-tags", CHECKED, spec], root, None, FETCH_TIMEOUT, env)
    })
}

fn make_with_fetch(
    profile_dir: &Path,
    folder: &str,
    repo: &str,
    number: &str,
    run_id: &str,
    fetch: impl FnOnce(&str, &str, &[(String, String)]) -> FetchResult,
) -> Result<Value, String> {
    if !safe_id(run_id) || number.is_empty() || !number.bytes().all(|b| b.is_ascii_digit()) {
        return Err("invalid pull request or run".into());
    }
    let root = git(folder, &["rev-parse", "--show-toplevel"]).map_err(|e| e.message)?;
    let reference = run_ref(run_id);
    let spec = format!("+pull/{number}/head:{reference}");
    let origin = git(&root, &["remote", "get-url", "origin"]).unwrap_or_default();
    if repo.is_empty() {
        return Err("the event does not name its repository".into());
    }
    let checked = github_origin(&origin, repo, |remote| verified_ssh(&root, remote))
        .and_then(|(host, env)| Some((host, pin_url(&root, &origin, env)?)));
    let Some((host, env)) = checked else {
        return Err(format!(
            "the project folder's origin is not {repo} on GitHub, or its SSH setup can't be checked (a custom SSH command, proxy or port). Pick a folder cloned from {repo}, or give it an HTTPS origin."
        ));
    };

    nekko_net::check("github", &host)?;
    let fetched = fetch(&root, &spec, &env);
    let ev = nekko_net::Event::new("request").host(&host);
    let failure = match &fetched {
        Ok((0, _, _)) => None,
        Ok((_, _, err)) => {
            let err = String::from_utf8_lossy(err);
            Some(format!("git fetch origin pull/{number}/head failed: {}", err.trim()))
        }
        Err(e) => Some(e.clone()),
    };
    match failure {
        None => nekko_net::record("github", ev),
        Some(e) => {
            nekko_net::record("github", ev.error(&e));
            return Err(e);
        }
    }
    let base = checkouts_dir(profile_dir);
    std::fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    let target = base.join(run_id).to_string_lossy().into_owned();
    if let Err(e) = git(&root, &["worktree", "add", "--detach", &target, &reference]) {
        let _ = git(&root, &["update-ref", "-d", &reference]);
        return Err(e.message);
    }
    let sha = git(&target, &["rev-parse", "HEAD"]).unwrap_or_default();
    // The folder may be a subfolder of its repository.
    let sub = Path::new(folder).strip_prefix(&root).map(Path::to_path_buf).unwrap_or_default();
    let path = Path::new(&target).join(sub).to_string_lossy().into_owned();
    let short: String = sha.chars().take(7).collect();
    Ok(json!({
        "path": path,
        "root": target,
        "sourceRoot": root,
        "branch": "",
        "ref": reference,
        "prNumber": number,
        "sha": sha,
        "notice": format!(
            "This run works in a checkout of pull request #{number} at {short}, made for this run and removed when it ends. The user's own checkout is not touched."
        ),
    }))
}

/// Remove a checkout [`make`] returned, and its ref. Best effort: a folder
/// Git no longer knows is deleted outright.
pub fn remove(checkout: &Value) {
    let s = |k: &str| checkout.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let (root, source, reference) = (s("root"), s("sourceRoot"), s("ref"));
    if root.is_empty() {
        return;
    }
    if !source.is_empty() {
        let _ = git(&source, &["worktree", "remove", "--force", &root]);
    }
    if Path::new(&root).exists() {
        let _ = std::fs::remove_dir_all(&root);
    }
    if !source.is_empty() {
        let _ = git(&source, &["worktree", "prune"]);
        if reference.starts_with("refs/nekko-runs/") {
            let _ = git(&source, &["update-ref", "-d", &reference]);
        }
    }
}

/// Checkouts a stopped daemon left behind: each is removed through the
/// repository its `.git` file names (no run is in flight at startup).
pub fn sweep(profile_dir: &Path) {
    let Ok(entries) = std::fs::read_dir(checkouts_dir(profile_dir)) else { return };
    for e in entries.flatten() {
        let dir = e.path();
        let run_id = e.file_name().to_string_lossy().into_owned();
        // `gitdir: <common>/worktrees/<name>`.
        let common = std::fs::read_to_string(dir.join(".git")).ok().and_then(|t| {
            let gitdir = Path::new(t.trim().strip_prefix("gitdir:")?.trim()).to_path_buf();
            Some(gitdir.parent()?.parent()?.to_path_buf())
        });
        let _ = std::fs::remove_dir_all(&dir);
        if let Some(common) = common {
            let common = common.to_string_lossy().into_owned();
            let _ = git(&common, &["worktree", "prune"]);
            if safe_id(&run_id) {
                let _ = git(&common, &["update-ref", "-d", &run_ref(&run_id)]);
            }
        }
    }
}

struct SshRemote<'a> {
    host: &'a str,
    user: Option<&'a str>,
    port: Option<u16>,
}

/// Check the owner and name before resolving an SSH destination. The returned
/// host is also used for the network gate and request record.
fn github_origin(
    url: &str,
    repo: &str,
    verify_ssh: impl FnOnce(SshRemote<'_>) -> Option<VerifiedOrigin>,
) -> Option<VerifiedOrigin> {
    let matches_repo = |path: &str| {
        let path = path.trim_matches('/');
        repo.split('/').count() == 2 && path.strip_suffix(".git").unwrap_or(path).eq_ignore_ascii_case(repo)
    };
    let (authority, port, path) = if let Some(url) = url.strip_prefix("ssh://") {
        let (authority, path) = url.split_once('/')?;
        let (authority, port) = match authority.rsplit_once(':') {
            Some((a, port)) => (a, Some(port.parse::<u16>().ok().filter(|p| *p != 0)?)),
            None => (authority, None),
        };
        (authority, port, path)
    } else if url.contains("://") {
        let u = url::Url::parse(url).ok()?;
        let host = u.host_str()?;
        return (matches!(u.scheme(), "http" | "https") && host == "github.com" && matches_repo(u.path()))
            .then(|| (host.into(), Vec::new()));
    } else {
        let (authority, path) = url.split_once(':')?;
        (authority, None, path)
    };
    let (user, host) = authority.rsplit_once('@').map_or((None, authority), |(u, h)| (Some(u), h));
    let valid = |s: &str| {
        !s.is_empty() && !s.starts_with('-') && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
    };
    if !matches_repo(path) || !valid(host) || user.is_some_and(|u| !valid(u)) {
        return None;
    }
    verify_ssh(SshRemote { host, user, port })
}

fn verified_ssh(cwd: &str, remote: SshRemote<'_>) -> Option<VerifiedOrigin> {
    // Wrappers and non-OpenSSH variants cannot be inspected with ssh -G.
    if ["GIT_SSH_COMMAND", "GIT_SSH", "GIT_SSH_VARIANT"].iter().any(|k| std::env::var_os(k).is_some()) {
        return None;
    }
    for key in ["core.sshCommand", "ssh.variant"] {
        let (code, out, _) = run("git", &["config", "--get", key], cwd, None, Duration::from_secs(10)).ok()?;
        if code != 1 || !out.is_empty() {
            return None;
        }
    }
    // Use the same executable for the probe and Git, including on Windows
    // where Git's shell can have a different search path from the daemon.
    let exe = if cfg!(windows) { "ssh.exe" } else { "ssh" };
    let ssh = std::env::split_paths(&std::env::var_os("PATH")?)
        .filter(|p| p.is_absolute())
        .map(|p| p.join(exe))
        .find(|p| p.is_file())
        .or_else(|| cfg!(windows).then(|| bundled_ssh(Path::new(&git(cwd, &["--exec-path"]).ok()?)))?)?;
    let ssh = ssh.to_str()?;
    let mut args = vec!["-G"];
    let port = remote.port.map(|p| p.to_string());
    if let Some(p) = port.as_deref() {
        args.extend(["-p", p]);
    }
    let destination = remote.user.map_or_else(|| remote.host.to_string(), |u| format!("{u}@{}", remote.host));
    args.extend(["--", &destination]);
    let (code, out, _) = run(ssh, &args, cwd, None, Duration::from_secs(10)).ok()?;
    (code == 0).then_some(())?;
    let (host, port) = github_ssh_destination(std::str::from_utf8(&out).ok()?)?;

    // Pin the checked destination for the fetch. Keep alias-specific identity
    // settings, but do not reuse an unchecked connection or proxy.
    let ssh = if cfg!(windows) { ssh.replace('\\', "/") } else { ssh.to_string() };
    let ssh = ssh.replace('\'', "'\\''");
    let command = format!(
        "'{ssh}' -o HostName={host} -o User=git -o Port={port} -o CanonicalizeHostname=no -o ProxyCommand=none -o ProxyJump=none -o ControlPath=none"
    );
    Some((host.into(), vec![("GIT_SSH_COMMAND".into(), command), ("GIT_SSH_VARIANT".into(), "ssh".into())]))
}

/// `env` with [`CHECKED`] set to `url`. It goes in the environment, as a URL
/// can hold a token and arguments show in the process list. None when a
/// `url.<base>.insteadOf` setting would send it somewhere else.
fn pin_url(cwd: &str, url: &str, mut env: Vec<(String, String)>) -> Option<Vec<(String, String)>> {
    let mut config = vec![("url", url.to_string())];
    // A proxy set for `origin` alone goes along.
    for key in ["proxy", "proxyAuthMethod"] {
        if let Ok(v) = git(cwd, &["config", "--get", &format!("remote.origin.{key}")]) {
            config.push((key, v));
        }
    }
    let at: usize = std::env::var("GIT_CONFIG_COUNT").ok().and_then(|n| n.trim().parse().ok()).unwrap_or(0);
    env.push(("GIT_CONFIG_COUNT".into(), (at + config.len()).to_string()));
    for (i, (key, value)) in config.into_iter().enumerate() {
        env.push((format!("GIT_CONFIG_KEY_{}", at + i), format!("remote.{CHECKED}.{key}")));
        env.push((format!("GIT_CONFIG_VALUE_{}", at + i), value));
    }
    let args = ["ls-remote", "--get-url", CHECKED];
    let (code, out, _) = run_with_env("git", &args, cwd, None, Duration::from_secs(10), &env).ok()?;
    (code == 0 && String::from_utf8_lossy(&out).trim() == url).then_some(env)
}

/// The SSH client Git for Windows brings, from its `git --exec-path`
/// (`<Git>/mingw64/libexec/git-core`). Git finds it with only `git.exe` on PATH.
fn bundled_ssh(exec_path: &Path) -> Option<std::path::PathBuf> {
    exec_path.ancestors().map(|p| p.join("usr").join("bin").join("ssh.exe")).find(|p| p.is_file())
}

fn github_ssh_destination(config: &str) -> Option<(&'static str, u16)> {
    let setting = |key: &str| config.lines().find_map(|line| line.strip_prefix(key).map(str::trim));
    if setting("user ") != Some("git")
        || ["proxycommand ", "proxyjump "].iter().any(|key| setting(key).is_some_and(|value| value != "none"))
    {
        return None;
    }
    let host = setting("hostname ")?;
    match setting("port ")? {
        "22" if host.eq_ignore_ascii_case("github.com") => Some(("github.com", 22)),
        "443" if host.eq_ignore_ascii_case("ssh.github.com") => Some(("ssh.github.com", 443)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn sh(dir: &Path, args: &[&str]) -> String {
        let out = Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"])
            .args(args)
            .current_dir(dir)
            .output()
            .unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn temp(tag: &str) -> std::path::PathBuf {
        let p = std::env::temp_dir().join(format!("nekko-pr-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        let canonical = std::fs::canonicalize(p).unwrap().to_string_lossy().into_owned();
        // Windows canonical paths use a verbatim prefix (`\\?\C:\...`) that Git
        // reads as a network host and refuses to clone from.
        canonical.strip_prefix(r"\\?\").unwrap_or(&canonical).into()
    }

    /// A remote with a PR ref, and the user's clone of it on main.
    fn repos(tag: &str) -> (std::path::PathBuf, std::path::PathBuf, String) {
        let base = temp(tag);
        let (remote, user) = (base.join("remote"), base.join("user"));
        std::fs::create_dir_all(&remote).unwrap();
        sh(&remote, &["init", "-q", "-b", "main"]);
        std::fs::write(remote.join("a.txt"), "main").unwrap();
        sh(&remote, &["add", "."]);
        sh(&remote, &["commit", "-q", "-m", "main"]);
        sh(&remote, &["checkout", "-q", "-b", "feature"]);
        std::fs::write(remote.join("a.txt"), "pr").unwrap();
        sh(&remote, &["commit", "-q", "-am", "pr"]);
        let pr_sha = sh(&remote, &["rev-parse", "HEAD"]);
        sh(&remote, &["update-ref", "refs/pull/7/head", &pr_sha]);
        sh(&remote, &["checkout", "-q", "main"]);
        sh(&base, &["clone", "-q", &remote.to_string_lossy(), "user"]);
        sh(&user, &["remote", "set-url", "origin", "https://github.com/O/r.git"]);
        (base, user, pr_sha)
    }

    fn local_checkout(base: &Path, user: &Path, number: &str, run_id: &str) -> Result<Value, String> {
        let remote = base.join("remote");
        make_with_fetch(&base.join("data"), &user.to_string_lossy(), "o/r", number, run_id, |root, spec, _| {
            run("git", &["fetch", "--no-tags", &remote.to_string_lossy(), spec], root, None, FETCH_TIMEOUT)
        })
    }

    #[test]
    fn a_checkout_holds_the_pr_head_and_leaves_the_users_checkout_alone() {
        let (base, user, pr_sha) = repos("make");
        let c = local_checkout(&base, &user, "7", "run-1").unwrap();
        let path = c["path"].as_str().unwrap();
        assert_eq!(std::fs::read_to_string(Path::new(path).join("a.txt")).unwrap(), "pr");
        assert_eq!(c["sha"], json!(pr_sha));
        // The user's checkout: same branch, same file, nothing dirty.
        assert_eq!(std::fs::read_to_string(user.join("a.txt")).unwrap(), "main");
        assert_eq!(sh(&user, &["rev-parse", "--abbrev-ref", "HEAD"]), "main");
        assert_eq!(sh(&user, &["status", "--porcelain"]), "");
        remove(&c);
        assert!(!Path::new(path).exists());
        assert!(!sh(&user, &["worktree", "list"]).contains("run-1"));
        assert!(sh(&user, &["for-each-ref", "refs/nekko-runs"]).is_empty());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn a_missing_pr_fails_cleanly() {
        let (base, user, _) = repos("missing");
        let data = base.join("data");
        let err = local_checkout(&base, &user, "999", "run-2").unwrap_err();
        assert!(err.contains("pull/999/head"), "{err}");
        assert!(make(&data, &user.to_string_lossy(), "o/r", "7; rm -rf /", "run-3").is_err());
        assert!(make(&data, &user.to_string_lossy(), "o/r", "7", "../escape").is_err());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn a_folder_from_another_repo_is_never_checked_out() {
        let (base, user, _) = repos("other");
        let data = base.join("data");
        let folder = user.to_string_lossy();

        // PR 7 exists here, but it is not o/other's PR 7.
        let err = make(&data, &folder, "o/other", "7", "run-5").unwrap_err();
        assert!(err.contains("origin is not o/other on GitHub"), "{err}");
        let err = make(&data, &folder, "", "7", "run-5").unwrap_err();
        assert!(err.contains("does not name its repository"), "{err}");

        // Nothing was fetched or made.
        assert!(sh(&user, &["for-each-ref", "refs/nekko-runs"]).is_empty());
        assert_eq!(sh(&user, &["worktree", "list"]).lines().count(), 1);
        assert!(!data.exists());

        sh(&user, &["remote", "remove", "origin"]);
        assert!(make(&data, &folder, "o/r", "7", "run-5").unwrap_err().contains("origin is not o/r"));
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn a_remote_is_compared_by_host_owner_and_name() {
        let is = |url: &str| {
            github_origin(url, "o/r", |r| {
                let (host, port) = match r.host {
                    "github.com-work" | "gh" => ("github.com", 22),
                    h => (h, r.port.unwrap_or(22)),
                };
                let config = format!("hostname {host}\nuser {}\nport {port}\n", r.user.unwrap_or("git"));
                github_ssh_destination(&config).map(|(h, _)| (h.into(), Vec::new()))
            })
            .is_some()
        };
        for url in [
            "https://github.com/o/r.git",
            "https://github.com/O/R/",
            "https://x-access-token:abc@github.com/o/r",
            "git@github.com:o/r.git",
            "ssh://git@github.com/o/r",
            "ssh://git@ssh.github.com:443/o/r.git",
            "git@github.com-work:o/r.git",
            "gh:o/r",
        ] {
            assert!(is(url), "{url}");
        }
        for url in [
            "https://github.com/o/other.git",
            "https://github.com/x/o/r",
            "https://gitlab.com/o/r.git",
            "https://gh/o/r",
            "https://github.com.example.com/o/r",
            "https://github.com@example.com/o/r",
            "https://example.com#@github.com/o/r",
            "git@github.example.com:o/r.git",
            "ssh://alice@github.com:22/o/r.git",
            "ssh://git@github.com:443/o/r.git",
            "file:///o/r",
            "/srv/o/r",
            "",
        ] {
            assert!(!is(url), "{url}");
        }
    }

    #[test]
    fn a_literal_ssh_hostname_requires_a_verified_destination() {
        for config in [
            None,
            Some("hostname other.example\nuser git\nport 22\n"),
            Some("hostname github.com\nuser git\nport 22\nproxyjump relay.example\n"),
        ] {
            let origin = github_origin("git@github.com:o/r.git", "o/r", |remote| {
                assert_eq!(remote.host, "github.com");
                config.and_then(github_ssh_destination).map(|(h, _)| (h.into(), Vec::new()))
            });
            assert!(origin.is_none(), "{config:?}");
        }
    }

    #[test]
    fn a_configured_ssh_command_is_refused_before_fetch() {
        let base = temp("ssh-command");
        sh(&base, &["init", "-q"]);
        sh(&base, &["remote", "add", "origin", "git@github.com:o/r.git"]);
        sh(&base, &["config", "core.sshCommand", "custom-ssh"]);
        let err = make_with_fetch(&base.join("data"), &base.to_string_lossy(), "o/r", "7", "run-6", |_, _, _| {
            panic!("unverified SSH transport must not fetch")
        })
        .unwrap_err();
        assert!(err.contains("origin is not o/r on GitHub"), "{err}");
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn the_fetch_uses_the_url_that_was_checked() {
        let (base, user, _) = repos("pinned");
        let folder = user.to_string_lossy();
        sh(&user, &["config", "remote.origin.proxy", "http://proxy.example:8080"]);
        let (mut url, mut proxy) = (String::new(), String::new());
        let _ = make_with_fetch(&base.join("data"), &folder, "o/r", "7", "run-7", |root, _, env| {
            sh(&user, &["remote", "set-url", "origin", "https://github.com/o/other.git"]);
            let args = ["ls-remote", "--get-url", CHECKED];
            let (_, out, _) = run_with_env("git", &args, root, None, FETCH_TIMEOUT, env).unwrap();
            url = String::from_utf8(out).unwrap();
            let args = ["config", "--get", &format!("remote.{CHECKED}.proxy")];
            let (_, out, _) = run_with_env("git", &args, root, None, FETCH_TIMEOUT, env).unwrap();
            proxy = String::from_utf8(out).unwrap();
            Err("stop here".into())
        });
        assert_eq!(url.trim(), "https://github.com/O/r.git");
        assert_eq!(proxy.trim(), "http://proxy.example:8080");

        // A second rewrite would send the checked URL somewhere else.
        sh(&user, &["remote", "set-url", "origin", "gh:o/r"]);
        sh(&user, &["config", "url.https://github.com/.insteadOf", "gh:"]);
        sh(&user, &["config", "url.https://elsewhere.example/.insteadOf", "https://github.com/"]);
        let err = make_with_fetch(&base.join("data"), &folder, "o/r", "7", "run-8", |_, _, _| {
            panic!("a rewritten URL must not be fetched")
        })
        .unwrap_err();
        assert!(err.contains("origin is not o/r on GitHub"), "{err}");
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn git_for_windows_own_ssh_is_found_from_its_exec_path() {
        let base = temp("bundled-ssh");
        let exec = base.join("mingw64").join("libexec").join("git-core");
        std::fs::create_dir_all(&exec).unwrap();
        assert_eq!(bundled_ssh(&exec), None);
        let ssh = base.join("usr").join("bin").join("ssh.exe");
        std::fs::create_dir_all(ssh.parent().unwrap()).unwrap();
        std::fs::write(&ssh, "").unwrap();
        assert_eq!(bundled_ssh(&exec), Some(ssh));
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn a_left_over_checkout_is_swept() {
        let (base, user, _) = repos("sweep");
        let data = base.join("data");
        let c = local_checkout(&base, &user, "7", "run-4").unwrap();
        sweep(&data);
        assert!(!Path::new(c["root"].as_str().unwrap()).exists());
        assert!(!sh(&user, &["worktree", "list"]).contains("run-4"));
        assert!(sh(&user, &["for-each-ref", "refs/nekko-runs"]).is_empty());
        let _ = std::fs::remove_dir_all(base);
    }
}
