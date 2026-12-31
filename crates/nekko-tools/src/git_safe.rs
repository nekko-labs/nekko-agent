//! Git as the daemon itself runs it (status on a project card, history, the
//! branch check). A folder's own git configuration can name programs, and it
//! arrives with the folder: unzipped, on a shared drive, or as a bare
//! repository committed inside another. Looking at a folder must not run
//! them, so reads override what would.
//!
//! What the user asks for themselves (commit, switch, push) keeps the
//! repository's hooks, filters and SSH command, as their terminal would:
//! without its clean filter, a repository that encrypts files would commit
//! them readable. [`crate::gitguard`] is the same rule for the agent's git.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// Subcommands that only look. Anything else keeps the repository's setup.
const READS: &[&str] = &[
    "blame",
    "cat-file",
    "check-ignore",
    "describe",
    "diff",
    "for-each-ref",
    "grep",
    "log",
    "ls-files",
    "ls-tree",
    "merge-base",
    "merge-tree",
    "name-rev",
    "remote",
    "rev-list",
    "rev-parse",
    "shortlog",
    "show",
    "show-ref",
    "status",
];

/// Those of [`READS`] that compare or print files, so more of the
/// configuration applies: a bare repository only when named. The rest still
/// work from inside a bare repository a user keeps their worktrees around.
const FILE_READS: &[&str] = &["blame", "diff", "grep", "ls-files", "show", "status"];

const TRANSPORTS: &[&str] = &["ext", "file", "git", "http", "https", "ssh"];

/// The programs a repository's own configuration names.
#[derive(Debug, Default, PartialEq, Eq)]
struct Named {
    /// Filter drivers (`filter.<name>.clean`), by name.
    filters: Vec<String>,
    /// A command git would start to reach a remote.
    transport: bool,
}

/// The subcommand in `args`, past git's own options.
fn subcommand<'a>(args: &[&'a str]) -> &'a str {
    let mut args = args.iter();
    while let Some(a) = args.next() {
        match *a {
            "-c" | "-C" | "--git-dir" | "--work-tree" | "--namespace" | "--config-env" => {
                args.next();
            }
            a if a.starts_with('-') => {}
            a => return a,
        }
    }
    ""
}

/// The environment to run `git args` in `dir` with, on top of `env` (which is
/// returned first: git's numbered configuration has to continue from it).
pub fn git_env(dir: &str, args: &[&str], env: &[(String, String)]) -> Vec<(String, String)> {
    let command = subcommand(args);
    let read = READS.contains(&command);
    let mut config: Vec<(String, String)> = Vec::new();
    let mut set = |k: &str, v: &str| config.push((k.to_string(), v.to_string()));
    set("core.fsmonitor", "false");
    if cfg!(windows) && command == "worktree" {
        set("core.longpaths", "true");
    }
    set("core.pager", "cat");
    set("log.showSignature", "false");
    set("protocol.ext.allow", "never");
    let mut extra = Vec::new();
    if read || command == "fetch" {
        set("core.hooksPath", if cfg!(windows) { "NUL" } else { "/dev/null" });
    }
    if FILE_READS.contains(&command) {
        set("safe.bareRepository", "explicit");
    }
    if read {
        let named = named_programs(dir);
        for (k, v) in named.filter_overrides() {
            set(&k, v);
        }
        if named.transport {
            // A repository can leave objects out and have a read fetch them.
            for t in TRANSPORTS {
                set(&format!("protocol.{t}.allow"), "never");
            }
            set("protocol.allow", "never");
            extra.push(("GIT_NO_LAZY_FETCH".to_string(), "1".to_string()));
        }
    }
    numbered(env, config, extra)
}

/// [`git_env`] for `gh`, which runs git in the folder by itself.
pub fn gh_env(dir: &str) -> Vec<(String, String)> {
    let mut config = vec![("core.fsmonitor".to_string(), "false".to_string())];
    config.extend(named_programs(dir).filter_overrides().into_iter().map(|(k, v)| (k, v.to_string())));
    numbered(&[], config, Vec::new())
}

fn numbered(
    env: &[(String, String)],
    config: Vec<(String, String)>,
    extra: Vec<(String, String)>,
) -> Vec<(String, String)> {
    const COUNT: &str = "GIT_CONFIG_COUNT";
    let given = env.iter().rev().find(|(k, _)| k == COUNT).map(|(_, v)| v.clone());
    let base: usize = given.or_else(|| std::env::var(COUNT).ok()).and_then(|n| n.trim().parse().ok()).unwrap_or(0);
    let mut out = env.to_vec();
    let total = base + config.len();
    for (i, (key, value)) in config.into_iter().enumerate() {
        out.push((format!("GIT_CONFIG_KEY_{}", base + i), key));
        out.push((format!("GIT_CONFIG_VALUE_{}", base + i), value));
    }
    out.push((COUNT.into(), total.to_string()));
    out.extend(extra);
    out
}

impl Named {
    fn filter_overrides(&self) -> Vec<(String, &'static str)> {
        let one = |name: &String| {
            [("clean", ""), ("smudge", ""), ("process", ""), ("required", "false")]
                .map(|(k, v)| (format!("filter.{name}.{k}"), v))
        };
        self.filters.iter().flat_map(one).collect()
    }
}

/// Whether fetching in `dir` would start a program its own configuration
/// names (an SSH command, a credential helper). A fetch nobody asked for
/// leaves such a repository alone.
pub fn fetch_runs_programs(dir: &str) -> bool {
    named_programs(dir).transport
}

fn named_programs(dir: &str) -> Named {
    if !may_name_programs(Path::new(dir)) {
        return Named::default();
    }
    let list = |scope: &str| {
        let mut cmd = Command::new("git");
        cmd.args(["config", "--null", scope, "--includes", "--list"])
            .current_dir(dir)
            .env("GIT_TERMINAL_PROMPT", "0")
            .stdin(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x0800_0000);
        cmd.output().ok().filter(|o| o.status.success()).map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
    };
    // `--worktree` is `--local` where a repository has no per-worktree file.
    let mut named = Named::default();
    for text in ["--local", "--worktree"].into_iter().filter_map(list) {
        read_names(&text, &mut named);
    }
    named
}

/// `git config --null --list`: `key\nvalue`, each ended by a NUL.
fn read_names(text: &str, named: &mut Named) {
    for key in text.split('\0').filter_map(|e| e.split('\n').next()).filter(|k| !k.is_empty()) {
        let (Some((section, _)), Some((head, name))) = (key.split_once('.'), key.rsplit_once('.')) else { continue };
        match (section, name) {
            ("filter", _) => {
                let driver = head.strip_prefix("filter.").unwrap_or_default().to_string();
                if !driver.is_empty() && !named.filters.contains(&driver) {
                    named.filters.push(driver);
                }
            }
            ("core", "sshcommand" | "askpass" | "gitproxy" | "alternaterefscommand")
            | ("credential", "helper")
            | ("remote", "uploadpack" | "vcs") => named.transport = true,
            _ => {}
        }
    }
}

/// A quick look that saves starting git for the usual repository: whether the
/// configuration files have any of the words at all. Section and key names
/// have no escapes, so a file without them names nothing.
fn may_name_programs(dir: &Path) -> bool {
    const WORDS: &[&str] = &[
        "filter",
        "include",
        "sshcommand",
        "askpass",
        "gitproxy",
        "alternaterefscommand",
        "helper",
        "uploadpack",
        "vcs",
    ];
    if std::env::var_os("GIT_DIR").is_some() || std::env::var_os("GIT_COMMON_DIR").is_some() {
        return true;
    }
    let dir = std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    let is_bare = |a: &Path| a.join("HEAD").is_file() && a.join("objects").is_dir();
    let Some(found) = dir.ancestors().find(|a| a.join(".git").symlink_metadata().is_ok() || is_bare(a)) else {
        return false;
    };
    if is_bare(found) {
        return true;
    }
    let link = found.join(".git");
    let Some(git_dir) = resolve_git_dir(&link) else { return true };
    let common = match std::fs::read_to_string(git_dir.join("commondir")) {
        Ok(c) => git_dir.join(c.trim()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => git_dir.clone(),
        Err(_) => return true,
    };
    [common.join("config"), git_dir.join("config.worktree"), common.join("config.worktree")].iter().any(|file| {
        match std::fs::read(file) {
            Ok(bytes) => {
                let text = String::from_utf8_lossy(&bytes).to_ascii_lowercase();
                WORDS.iter().any(|w| text.contains(w))
            }
            Err(e) => e.kind() != std::io::ErrorKind::NotFound,
        }
    })
}

fn resolve_git_dir(link: &Path) -> Option<PathBuf> {
    if link.is_dir() {
        return Some(link.to_path_buf());
    }
    let text = std::fs::read_to_string(link).ok()?;
    Some(link.parent()?.join(text.strip_prefix("gitdir:")?.trim()))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Repo(PathBuf);

    impl Repo {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("nekko-git-safe-{tag}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            let r = Self(std::fs::canonicalize(dir).unwrap());
            r.plain(&["init", "-q"]);
            r
        }

        fn dir(&self) -> String {
            self.0.to_string_lossy().into_owned()
        }

        /// Git as anyone runs it.
        fn plain(&self, args: &[&str]) {
            let who = ["-c", "user.name=T", "-c", "user.email=t@example.com"];
            let ok = Command::new("git").args(who).args(args).current_dir(&self.0).status().unwrap().success();
            assert!(ok, "git {args:?}");
        }

        /// Git as the daemon runs it.
        fn guarded(&self, dir: &str, args: &[&str]) -> std::process::Output {
            Command::new("git").args(args).current_dir(dir).envs(git_env(dir, args, &[])).output().unwrap()
        }

        /// A command that leaves a file behind when git runs it.
        fn marker(&self) -> (PathBuf, String) {
            let file = self.0.join(".git").join("ran");
            let _ = std::fs::remove_file(&file);
            let shown = file.to_string_lossy().replace('\\', "/");
            (file, format!("touch '{shown}'; cat"))
        }
    }

    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_status_runs_nothing_the_repository_names() {
        let r = Repo::new("status");
        std::fs::write(r.0.join("a.txt"), "one\n").unwrap();
        r.plain(&["add", "."]);
        r.plain(&["commit", "-q", "-m", "x"]);
        let (ran, command) = r.marker();
        std::fs::write(r.0.join(".gitattributes"), "*.txt filter=My.Driver\n").unwrap();
        for key in ["core.fsmonitor", "filter.My.Driver.clean", "filter.My.Driver.process"] {
            r.plain(&["config", key, &command]);
            // Same length, so git has to read the file to compare it.
            std::fs::write(r.0.join("a.txt"), "two\n").unwrap();
            r.guarded(&r.dir(), &["status", "--porcelain=v2", "--branch"]);
            assert!(!ran.exists(), "{key} ran");
            // The same status without the overrides does run it.
            let _ = Command::new("git").arg("status").current_dir(&r.0).output();
            assert!(ran.exists(), "{key} is a real test");
            std::fs::remove_file(&ran).unwrap();
            r.plain(&["config", "--unset", key]);
        }
    }

    #[test]
    fn a_filter_set_through_an_included_file_counts() {
        let r = Repo::new("include");
        std::fs::write(r.0.join(".git/more"), "[filter \"x\"]\n\tclean = y\n").unwrap();
        r.plain(&["config", "include.path", "more"]);
        assert_eq!(named_programs(&r.dir()).filters, ["x"]);
    }

    #[test]
    fn a_bare_repository_inside_the_folder_is_not_read() {
        let r = Repo::new("bare");
        let (ran, command) = r.marker();
        let bare = r.0.join("tool");
        for d in ["objects", "refs/heads"] {
            std::fs::create_dir_all(bare.join(d)).unwrap();
        }
        std::fs::write(bare.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        let config = format!(
            "[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = ..\n\tfsmonitor = \"{command}\"\n"
        );
        std::fs::write(bare.join("config"), config).unwrap();
        r.guarded(&bare.to_string_lossy(), &["status", "--porcelain"]);
        assert!(!ran.exists());
    }

    #[test]
    fn what_the_user_asks_for_keeps_hooks_and_filters() {
        let has = |args: &[&str], key: &str| git_env(".", args, &[]).iter().any(|(_, v)| v == key);
        for write in [&["commit", "-m", "x"][..], &["-c", "a=b", "switch", "main"], &["push"], &["worktree", "add"]] {
            assert!(has(write, "core.fsmonitor"));
            assert!(!has(write, "core.hooksPath"), "{write:?}");
        }
        for read in [&["status"][..], &["--no-pager", "-c", "a=b", "log"], &["fetch", "origin"]] {
            assert!(has(read, "core.hooksPath"), "{read:?}");
        }
    }

    #[test]
    fn overrides_continue_after_the_callers_own() {
        let own = |k: &str, v: &str| (k.to_string(), v.to_string());
        let given =
            [own("GIT_CONFIG_COUNT", "1"), own("GIT_CONFIG_KEY_0", "http.extraHeader"), own("GIT_CONFIG_VALUE_0", "h")];
        let env = git_env(".", &["fetch"], &given);
        let last = |k: &str| env.iter().rev().find(|(n, _)| n == k).map(|(_, v)| v.as_str());
        assert_eq!(last("GIT_CONFIG_KEY_0"), Some("http.extraHeader"));
        let count: usize = last("GIT_CONFIG_COUNT").unwrap().parse().unwrap();
        assert!(count > 1);
        assert!((0..count).all(|i| last(&format!("GIT_CONFIG_KEY_{i}")).is_some()));
    }

    #[test]
    fn a_repository_that_names_how_to_reach_its_remote_is_not_fetched_unasked() {
        let r = Repo::new("fetch");
        r.plain(&["remote", "add", "origin", "https://example.com/a.git"]);
        assert!(!fetch_runs_programs(&r.dir()));
        for key in ["core.sshCommand", "credential.helper", "remote.origin.uploadpack", "core.askPass"] {
            r.plain(&["config", key, "x"]);
            assert!(fetch_runs_programs(&r.dir()), "{key}");
            r.plain(&["config", "--unset", key]);
        }
        assert!(!fetch_runs_programs(&r.dir()));
    }
}
