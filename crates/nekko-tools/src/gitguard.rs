//! Git's own configuration can name programs for git to run: `core.fsmonitor`
//! on every `git status`, `diff.external` on `git diff`, textconv and filter
//! drivers, hooks, the pager. Guardrails mode auto-runs read-only git
//! commands, so a chat that could rewrite git's configuration without asking
//! could turn the next `git status` into any program (decision 0010).
//!
//! Three defences: writing anywhere git reads configuration from asks
//! ([`touches_git_config`]), an auto-run command that runs git gets an
//! environment that overrides the settings that execute and only uses a bare
//! repository it is pointed at ([`hardened_git_env`]), and an auto-run diff,
//! log, show or blame is told not to run diff or textconv drivers
//! ([`harden_git_command`]).

use crate::allowlist::Dialect;
use crate::sandbox::real_location;
use std::path::{Component, Path, PathBuf};

/// One environment change for a command: set the variable, or remove it (`None`).
pub type EnvChange = (String, Option<String>);

fn lower(p: &Path) -> PathBuf {
    PathBuf::from(p.to_string_lossy().to_lowercase())
}

/// `p` is `dir` or inside it, compared without case (case-insensitive file
/// systems are the default on macOS and Windows, and asking too often is the
/// safe side).
fn under(p: &Path, dir: &Path) -> bool {
    !dir.as_os_str().is_empty() && lower(p).starts_with(lower(dir))
}

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from)
}

fn home() -> Option<PathBuf> {
    env_path("HOME").or_else(|| env_path("USERPROFILE"))
}

/// A directory git treats as a repository: `HEAD` beside `objects/` (a
/// repository or bare repository) or beside `commondir` (a worktree's gitdir).
fn is_git_dir(dir: &Path) -> bool {
    dir.join("HEAD").is_file() && (dir.join("objects").is_dir() || dir.join("commondir").is_file())
}

fn check(p: &Path) -> bool {
    // Anything in a `.git` directory, and a `.git` file itself (it names the
    // gitdir, so rewriting it points git at another configuration).
    let dot_git =
        p.components().any(|c| matches!(c, Component::Normal(n) if n.to_string_lossy().eq_ignore_ascii_case(".git")));
    let name = p.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    if dot_git || name == ".gitconfig" {
        return true;
    }
    // Where this process's git would look: $GIT_DIR, $GIT_COMMON_DIR,
    // $GIT_CONFIG_GLOBAL, and the user's XDG git folder.
    let xdg = env_path("XDG_CONFIG_HOME").or_else(|| home().map(|h| h.join(".config"))).map(|c| c.join("git"));
    let named = [env_path("GIT_DIR"), env_path("GIT_COMMON_DIR"), env_path("GIT_CONFIG_GLOBAL"), xdg];
    if named.iter().flatten().any(|d| under(p, d)) {
        return true;
    }
    // A bare repository or a worktree's gitdir has no `.git` in its path.
    p.ancestors().skip(1).any(is_git_dir)
}

/// Whether writing, editing or deleting `path` could change what git runs:
/// a path inside a `.git` directory or a `.git` file, a path inside any other
/// git directory (bare repositories, worktree gitdirs, `$GIT_DIR`), or a
/// user-level git config (`~/.gitconfig`, `$XDG_CONFIG_HOME/git/`,
/// `$GIT_CONFIG_GLOBAL`). Checked as written and where the path really is,
/// links followed.
pub fn touches_git_config(path: &str) -> bool {
    check(Path::new(path)) || check(Path::new(&real_location(path)))
}

/// Files a program runs commands from later without being told to: a folder's
/// Claude Code settings (hooks), VS Code tasks, direnv and husky, shell
/// profiles, SSH's folder, and what starts at sign-in.
fn runs_by_itself(p: &Path) -> bool {
    let parts: Vec<String> = p
        .components()
        .filter_map(|c| match c {
            Component::Normal(n) => Some(n.to_string_lossy().to_lowercase()),
            _ => None,
        })
        .collect();
    let Some((name, folders)) = parts.split_last() else { return false };
    let parent = folders.last().map(String::as_str).unwrap_or_default();
    let within = |path: &[&str]| folders.windows(path.len()).any(|w| w.iter().zip(path).all(|(a, b)| a == b));
    const PROFILES: &[&str] = &[
        ".bashrc",
        ".bash_profile",
        ".bash_login",
        ".bash_logout",
        ".bash_aliases",
        ".profile",
        ".zshrc",
        ".zshenv",
        ".zprofile",
        ".zlogin",
        ".zlogout",
        ".kshrc",
        ".cshrc",
        ".tcshrc",
        ".login",
        ".xprofile",
        ".xsessionrc",
        ".envrc",
    ];
    PROFILES.contains(&name.as_str())
        || (parent == ".claude" && name.starts_with("settings") && name.ends_with(".json"))
        || (parent == ".vscode" && name == "tasks.json")
        // PowerShell: `profile.ps1`, `Microsoft.PowerShell_profile.ps1`.
        || (name.ends_with("profile.ps1") && folders.iter().any(|f| matches!(f.as_str(), "powershell" | "windowspowershell")))
        || within(&[".husky"])
        || within(&[".ssh"])
        || within(&[".config", "fish"])
        || within(&[".config", "autostart"])
        || within(&[".config", "systemd", "user"])
        || within(&["library", "launchagents"])
        || within(&["library", "launchdaemons"])
        || within(&["start menu", "programs", "startup"])
}

/// Whether writing `path` can make something run later without another
/// prompt, and what it is, for the approval: git configuration
/// ([`touches_git_config`]) or a file programs run commands from. Checked as
/// written and where the path really is.
pub fn runs_later(path: &str) -> Option<&'static str> {
    if touches_git_config(path) {
        return Some("git configuration, which can name programs git runs");
    }
    (runs_by_itself(Path::new(path)) || runs_by_itself(Path::new(&real_location(path))))
        .then_some("a file other programs run commands from")
}

/// The null device git can read hooks from (none run).
fn null_device() -> &'static str {
    if cfg!(windows) { "NUL" } else { "/dev/null" }
}

/// `GIT_CONFIG_COUNT` entries for `overrides`, numbered after any the daemon
/// already has. They are command-line scope: they take precedence over every
/// config file, and git honors protected settings such as
/// `safe.bareRepository` from them.
fn config_overrides(overrides: &[(&str, &str)]) -> Vec<EnvChange> {
    let base: usize = std::env::var("GIT_CONFIG_COUNT").ok().and_then(|n| n.trim().parse().ok()).unwrap_or(0);
    let mut env = Vec::new();
    for (i, (key, value)) in overrides.iter().enumerate() {
        env.push((format!("GIT_CONFIG_KEY_{}", base + i), Some((*key).to_string())));
        env.push((format!("GIT_CONFIG_VALUE_{}", base + i), Some((*value).to_string())));
    }
    env.push(("GIT_CONFIG_COUNT".into(), Some((base + overrides.len()).to_string())));
    env
}

/// The environment for an auto-run command that runs git: configuration
/// that would run a program is overridden, git only uses a bare repository
/// it is explicitly pointed at (`safe.bareRepository=explicit`, so a bare
/// repository's configuration in the workspace is never picked up by
/// discovery), and `GIT_EXTERNAL_DIFF` is removed.
///
/// `diff.external` has no value that turns it off (an empty one makes
/// `git diff` fail with "cannot run", `true` prints an empty diff), and git
/// has no global switch for textconv drivers, so the auto-run command itself
/// carries `--no-ext-diff --no-textconv` ([`harden_git_command`]), and
/// writing the configuration that defines them asks ([`touches_git_config`]).
pub fn hardened_git_env() -> Vec<EnvChange> {
    let mut env = config_overrides(&[
        ("core.fsmonitor", "false"),
        ("core.hooksPath", null_device()),
        ("core.pager", "cat"),
        ("safe.bareRepository", "explicit"),
    ]);
    env.push(("GIT_PAGER".into(), Some("cat".into())));
    env.push(("GIT_EXTERNAL_DIFF".into(), None));
    env
}

/// The environment for an agent process that runs git commands itself, some
/// of them without asking (a Claude Code chat): the settings a read-only
/// command would run are overridden, and bare repositories are only used when
/// named. Hooks are left alone, since they only run on commands that change
/// the repository, which ask, and the user's hooks should run on those.
pub fn agent_git_env() -> Vec<EnvChange> {
    let mut env = config_overrides(&[
        ("core.fsmonitor", "false"),
        ("safe.bareRepository", "explicit"),
        // Build output under a comparison worktree can exceed MAX_PATH.
        #[cfg(windows)]
        ("core.longpaths", "true"),
    ]);
    env.push(("GIT_EXTERNAL_DIFF".into(), None));
    env
}

/// The command with `--no-ext-diff --no-textconv` added after each `git
/// diff`, `log` and `show` (`--no-textconv` after `blame`), for running it
/// without asking. Read in `dialect`; a command the reader cannot split comes
/// back unchanged.
pub fn harden_git_command(command: &str, dialect: Dialect) -> String {
    crate::allowlist::harden_git_command(command, dialect)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("nekko-gitguard-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn writes_into_git_directories_are_caught() {
        let ws = temp("ws");
        let s = |p: PathBuf| p.to_string_lossy().into_owned();
        for p in [
            ws.join(".git").join("config"),
            ws.join(".git").join("hooks").join("pre-commit"),
            ws.join(".GIT").join("config"),
            ws.join("sub").join(".git"),
            ws.join(".git"),
            ws.join("x").join(".gitconfig"),
        ] {
            assert!(touches_git_config(&s(p.clone())), "{p:?}");
        }
        for p in [ws.join("src").join("main.rs"), ws.join(".gitignore"), ws.join(".github").join("ci.yml")] {
            assert!(!touches_git_config(&s(p.clone())), "{p:?}");
        }
        // A bare repository (or a worktree's gitdir) has no `.git` in its path.
        let bare = ws.join("repo.git-bare");
        std::fs::create_dir_all(bare.join("objects")).unwrap();
        std::fs::write(bare.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        assert!(touches_git_config(&s(bare.join("config"))));
        let wt = ws.join("wt-gitdir");
        std::fs::create_dir_all(&wt).unwrap();
        std::fs::write(wt.join("HEAD"), "x\n").unwrap();
        std::fs::write(wt.join("commondir"), "../..\n").unwrap();
        assert!(touches_git_config(&s(wt.join("config.worktree"))));
        let _ = std::fs::remove_dir_all(ws);
    }

    #[test]
    fn files_that_run_later_are_caught() {
        for p in [
            "/w/.claude/settings.json",
            "/w/sub/.claude/settings.local.json",
            "/w/.VSCode/Tasks.json",
            "/w/.envrc",
            "/w/.husky/pre-commit",
            "/w/.husky/_/husky.sh",
            "/home/me/.bashrc",
            "/home/me/.zshenv",
            "/home/me/.ssh/authorized_keys",
            "/home/me/.config/fish/conf.d/x.fish",
            "/home/me/.config/autostart/x.desktop",
            "/home/me/.config/systemd/user/x.service",
            "/Users/me/Library/LaunchAgents/x.plist",
            "/w/PowerShell/Microsoft.PowerShell_profile.ps1",
        ] {
            assert_eq!(runs_later(p), Some("a file other programs run commands from"), "{p}");
        }
        assert!(runs_later("/w/.git/config").is_some_and(|why| why.contains("git configuration")));
        for p in [
            "/w/src/main.rs",
            "/w/package.json",
            "/w/settings.json",
            "/w/.claude/commands/x.md",
            "/w/.vscode/settings.json",
            "/w/tasks.json",
            "/w/.env.example",
            "/w/docs/ssh.md",
            "/w/src/profile.ps1",
        ] {
            assert_eq!(runs_later(p), None, "{p}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_link_into_git_is_followed() {
        let ws = temp("link");
        std::fs::create_dir_all(ws.join(".git")).unwrap();
        std::os::unix::fs::symlink(ws.join(".git"), ws.join("innocent")).unwrap();
        assert!(touches_git_config(&ws.join("innocent").join("config").to_string_lossy()));
        let _ = std::fs::remove_dir_all(ws);
    }

    #[test]
    fn the_hardened_env_overrides_what_runs() {
        let env = hardened_git_env();
        let get = |k: &str| env.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone());
        let base: usize = std::env::var("GIT_CONFIG_COUNT").ok().and_then(|n| n.parse().ok()).unwrap_or(0);
        assert_eq!(get("GIT_CONFIG_COUNT"), Some(Some((base + 4).to_string())));
        let pairs: Vec<(String, String)> = (base..base + 4)
            .map(|i| {
                (
                    get(&format!("GIT_CONFIG_KEY_{i}")).flatten().unwrap(),
                    get(&format!("GIT_CONFIG_VALUE_{i}")).flatten().unwrap(),
                )
            })
            .collect();
        assert!(pairs.contains(&("core.fsmonitor".into(), "false".into())));
        assert!(pairs.contains(&("core.hooksPath".into(), null_device().into())));
        assert!(pairs.contains(&("core.pager".into(), "cat".into())));
        assert!(pairs.contains(&("safe.bareRepository".into(), "explicit".into())));
        assert_eq!(get("GIT_EXTERNAL_DIFF"), Some(None));
    }

    #[test]
    fn the_agent_env_keeps_hooks_and_limits_discovery() {
        let env = agent_git_env();
        assert_eq!(env.iter().any(|(_, v)| v.as_deref() == Some("core.longpaths")), cfg!(windows));
        let values: Vec<_> = env.iter().filter_map(|(_, v)| v.clone()).collect();
        assert!(values.contains(&"safe.bareRepository".to_string()));
        assert!(values.contains(&"explicit".to_string()));
        assert!(values.contains(&"core.fsmonitor".to_string()));
        assert!(!values.contains(&"core.hooksPath".to_string()));
        assert!(env.iter().any(|(n, v)| n == "GIT_EXTERNAL_DIFF" && v.is_none()));
    }

    #[test]
    fn auto_run_diffs_turn_off_drivers() {
        let p = |c: &str| harden_git_command(c, Dialect::Posix);
        assert_eq!(p("git diff"), "git diff --no-ext-diff --no-textconv");
        assert_eq!(p("git -C sub diff --no-index a b"), "git -C sub diff --no-ext-diff --no-textconv --no-index a b");
        assert_eq!(
            p("git --no-pager log -p | head && git status"),
            "git --no-pager log --no-ext-diff --no-textconv -p | head && git status"
        );
        assert_eq!(
            p("git show HEAD; git blame f"),
            "git show --no-ext-diff --no-textconv HEAD; git blame --no-textconv f"
        );
        assert_eq!(p("git \"diff\" x"), "git \"diff\" --no-ext-diff --no-textconv x");
        assert_eq!(p("ls -la && git status"), "ls -la && git status");
        assert_eq!(p("echo diff"), "echo diff");
        // Unreadable commands are never auto-run, and come back unchanged.
        assert_eq!(p("git diff $(x)"), "git diff $(x)");
        let cmd = |c: &str| harden_git_command(c, Dialect::Cmd);
        assert_eq!(cmd("GIT diff 2>nul & dir"), "GIT diff --no-ext-diff --no-textconv 2>nul & dir");
        assert_eq!(
            cmd("git log\ngit diff é"),
            "git log --no-ext-diff --no-textconv\ngit diff --no-ext-diff --no-textconv é"
        );
    }
}
