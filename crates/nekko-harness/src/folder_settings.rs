//! Whether a chat's folder may bring its own Claude Code settings.
//!
//! In a terminal, Claude Code asks "do you trust this folder?" before it uses
//! a project's settings. With `-p`, how Nekko runs it, that question is
//! skipped, so hooks, MCP servers and helper commands a repository ships would
//! start with the first message. Nekko follows the answer the user already gave
//! Claude Code, or the one they gave in the chat ([`review`] is what it shows
//! them, [`Trusted`] where it is kept). A folder without either, whose files
//! name programs or widen what runs without asking, is launched on the user's
//! own settings only ([`crate::LaunchSpec::own_settings_only`]).
//!
//! From Claude Code's `.claude.json` this reads the folders marked trusted and
//! nothing else, never its credentials, and never writes to it. An answer given
//! in Nekko holds in Nekko only, for one repository (or one folder outside
//! any), never for the folders below it.

use serde_json::Value;
use std::path::{Path, PathBuf};

/// What the chat says when a folder's settings were left out.
pub const LEFT_OUT: &str = "This folder has its own Claude Code settings (hooks, MCP servers, permissions or skills that can run commands). The folder is not trusted yet, so they were left out. To use them, trust the folder in this chat on the computer it runs on, or run `claude` in the folder once and accept its trust question.";

/// The most files looked at under a folder's `.claude`; past it, the folder
/// counts as declaring something.
const MAX_FILES: usize = 2_000;
const MAX_DEPTH: usize = 8;
/// Larger settings files are not read, and count as declaring something.
const MAX_BYTES: u64 = 4 * 1024 * 1024;

/// Settings that neither run a program nor let more run without asking. Every
/// other key counts as declaring something, so one a later Claude Code adds
/// is left out until someone has looked at it.
const HARMLESS: &[&str] = &[
    "$schema",
    "alwaysThinkingEnabled",
    "attribution",
    "autoMemoryEnabled",
    "cleanupPeriodDays",
    "companyAnnouncements",
    "disableAllHooks",
    "disabledMcpjsonServers",
    "effortLevel",
    "includeCoAuthoredBy",
    "includeGitInstructions",
    "language",
    "model",
    "outputStyle",
    "plansDirectory",
    "prefersReducedMotion",
    "respectGitignore",
    "showThinkingSummaries",
    "showTurnDuration",
    "spinnerTipsEnabled",
    "spinnerVerbs",
    "theme",
];

/// Whether this launch must leave the folders' own Claude Code settings out.
/// Worked out for every launch, so a pull that adds a hook is noticed.
/// `trusted` is what the user trusted in Nekko.
pub fn leave_out(cwd: &Path, add_dirs: &[PathBuf], config_dir: Option<&Path>, trusted: &Trusted) -> bool {
    !review(cwd, add_dirs, config_dir, trusted).is_empty()
}

/// A folder nobody has trusted yet, and the files in it that could run programs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Untrusted {
    /// What trusting it names: its repository, or the folder itself outside one.
    pub folder: PathBuf,
    /// The files and folders that declare something, as full paths.
    pub files: Vec<PathBuf>,
}

/// The folders of a launch whose settings are left out until they are trusted.
pub fn review(cwd: &Path, add_dirs: &[PathBuf], config_dir: Option<&Path>, trusted: &Trusted) -> Vec<Untrusted> {
    let home = home();
    let trust = Trust::read(config_dir, home.as_deref());
    let mut out: Vec<Untrusted> = Vec::new();
    let mut add = |dir: &Path, files: Vec<PathBuf>| {
        if files.is_empty() || trust.covers(dir) || trusted.covers(dir) {
            return;
        }
        let folder = trust_folder(dir);
        match out.iter_mut().find(|u| u.folder == folder) {
            Some(u) => u.files.extend(files.into_iter().filter(|f| !u.files.contains(f)).collect::<Vec<_>>()),
            None => out.push(Untrusted { folder, files }),
        }
    };
    add(cwd, declaring(cwd, home.as_deref()));
    for dir in add_dirs {
        add(dir, dot_claude_files(&dir.join(".claude")));
    }
    out
}

/// What trusting `dir` in Nekko names: the main checkout of its repository,
/// so every worktree shares one answer, or `dir` itself outside a repository.
fn trust_folder(dir: &Path) -> PathBuf {
    let real = std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    main_checkout(&real).or_else(|| repo_root(&real).map(Path::to_path_buf)).unwrap_or(real)
}

/// The folders the user trusted in Nekko, in one profile's `trusted-folders.json`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Trusted(Vec<String>);

impl Trusted {
    pub const FILE: &str = "trusted-folders.json";

    /// The list in `dir`, a profile's folder. Anything unreadable trusts nothing.
    pub fn read(dir: &Path) -> Self {
        let saved = std::fs::read(dir.join(Self::FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok());
        Self(saved.unwrap_or_default())
    }

    pub fn folders(&self) -> &[String] {
        &self.0
    }

    /// Trust `folder` (one [`review`] named) or stop trusting it, and save.
    pub fn set(&mut self, dir: &Path, folder: &Path, on: bool) -> std::io::Result<()> {
        let name = key(folder);
        let mut next = self.0.clone();
        next.retain(|f| *f != name);
        if on {
            next.push(name);
        }
        // Whole or not at all: a torn list would read as nothing trusted.
        let tmp = dir.join(format!("{}.tmp", Self::FILE));
        std::fs::write(&tmp, serde_json::to_vec_pretty(&next)?)?;
        std::fs::rename(&tmp, dir.join(Self::FILE))?;
        self.0 = next;
        Ok(())
    }

    /// Exactly the repository or folder that was trusted, never one inside it.
    fn covers(&self, dir: &Path) -> bool {
        !self.0.is_empty() && self.0.contains(&key(&trust_folder(dir)))
    }
}

fn home() -> Option<PathBuf> {
    let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(var).filter(|h| !h.is_empty()).map(PathBuf::from)
}

/// The folders the user accepted Claude Code's trust question for.
struct Trust(Vec<String>);

impl Trust {
    /// From the account's `.claude.json`: in its config folder, or in the home
    /// folder for the default login. Anything unreadable trusts nothing.
    fn read(config_dir: Option<&Path>, home: Option<&Path>) -> Self {
        let inherited = std::env::var_os("CLAUDE_CONFIG_DIR").filter(|d| !d.is_empty()).map(PathBuf::from);
        let dir = config_dir.map(Path::to_path_buf).or(inherited).or_else(|| home.map(Path::to_path_buf));
        let saved = dir
            .and_then(|d| std::fs::read(d.join(".claude.json")).ok())
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok());
        let projects = saved.as_ref().and_then(|v| v.get("projects")).and_then(Value::as_object);
        let trusted = projects
            .into_iter()
            .flatten()
            .filter(|(_, p)| p.get("hasTrustDialogAccepted") == Some(&Value::Bool(true)))
            .map(|(path, _)| key(Path::new(path)))
            .collect();
        Self(trusted)
    }

    /// Whether `dir`, a folder above it, or the repository a linked worktree
    /// belongs to is trusted: Claude Code asks once for all of those.
    fn covers(&self, dir: &Path) -> bool {
        if self.0.is_empty() {
            return false;
        }
        let real = std::fs::canonicalize(dir).ok();
        let main = real.as_deref().and_then(main_checkout);
        [Some(dir), real.as_deref(), main.as_deref()]
            .into_iter()
            .flatten()
            .flat_map(Path::ancestors)
            .any(|a| !a.as_os_str().is_empty() && self.0.contains(&key(a)))
    }
}

/// A folder as `.claude.json` names it: forward slashes, no trailing one.
fn key(path: &Path) -> String {
    let mut s = path.to_string_lossy().into_owned();
    if cfg!(windows) {
        s = s.replace('\\', "/").to_lowercase();
        if let Some(rest) = s.strip_prefix("//?/") {
            s = rest.to_string();
        }
    }
    let trimmed = s.trim_end_matches('/');
    if trimmed.is_empty() { s } else { trimmed.to_string() }
}

/// The main checkout of the linked worktree `dir` is in. The repository has to
/// name the worktree back: a `.git` file alone could point at any repository.
fn main_checkout(dir: &Path) -> Option<PathBuf> {
    let root = repo_root(dir)?;
    let link = root.join(".git");
    let text = std::fs::read_to_string(&link).ok()?;
    let gitdir = std::fs::canonicalize(root.join(text.trim().strip_prefix("gitdir:")?.trim())).ok()?;
    let back = std::fs::read_to_string(gitdir.join("gitdir")).ok()?;
    if std::fs::canonicalize(back.trim()).ok()? != std::fs::canonicalize(&link).ok()? {
        return None;
    }
    let common = std::fs::read_to_string(gitdir.join("commondir")).ok()?;
    let common = std::fs::canonicalize(gitdir.join(common.trim())).ok()?;
    // The repository's own list of worktrees, not a folder that claims to be one.
    if gitdir.parent()? != common.join("worktrees") {
        return None;
    }
    common.parent().map(Path::to_path_buf)
}

fn repo_root(dir: &Path) -> Option<&Path> {
    dir.ancestors().find(|a| a.join(".git").symlink_metadata().is_ok())
}

/// The files Claude Code would read for a chat in `cwd` that run a program or
/// widen what runs without asking: `.claude` up to the repository's root, and
/// `.mcp.json` in every folder above. The user's home folder is their own.
fn declaring(cwd: &Path, home: Option<&Path>) -> Vec<PathBuf> {
    let cwd = std::fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf());
    let home = home.map(|h| std::fs::canonicalize(h).unwrap_or_else(|_| h.to_path_buf()));
    let root = repo_root(&cwd).unwrap_or(&cwd);
    let mut files = Vec::new();
    for a in cwd.ancestors().take_while(|a| Some(*a) != home.as_deref()) {
        files.extend(Some(a.join(".mcp.json")).filter(|f| mcp_servers(f)));
        if a.starts_with(root) {
            let dot = a.join(".claude");
            files.extend(
                ["settings.json", "settings.local.json"].map(|f| dot.join(f)).into_iter().filter(|f| settings_run(f)),
            );
            files.extend(dot_claude_files(&dot));
        }
    }
    files
}

/// A JSON file: `None` when there is none, `Err` when it cannot be read.
fn read_json(path: &Path) -> Option<Result<Value, ()>> {
    match std::fs::metadata(path) {
        Err(e) if matches!(e.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory) => None,
        Ok(m) if m.is_file() && m.len() <= MAX_BYTES => {
            let bytes = std::fs::read(path).map_err(|_| ());
            Some(bytes.and_then(|b| {
                if b.iter().all(u8::is_ascii_whitespace) {
                    return Ok(Value::Object(Default::default()));
                }
                serde_json::from_slice(&b).map_err(|_| ())
            }))
        }
        _ => Some(Err(())),
    }
}

fn is_empty(v: &Value) -> bool {
    match v {
        Value::Null => true,
        Value::Array(a) => a.is_empty(),
        Value::Object(o) => o.is_empty(),
        _ => false,
    }
}

fn settings_run(path: &Path) -> bool {
    match read_json(path) {
        None => false,
        Some(Ok(Value::Object(settings))) => settings.iter().any(|(k, v)| match k.as_str() {
            // Refusing or asking more often is always fine.
            "permissions" => match v {
                Value::Object(p) => p.iter().any(|(k, v)| !matches!(k.as_str(), "deny" | "ask") && !is_empty(v)),
                v => !is_empty(v),
            },
            k => !HARMLESS.contains(&k) && !is_empty(v),
        }),
        Some(_) => true,
    }
}

fn mcp_servers(path: &Path) -> bool {
    match read_json(path) {
        None => false,
        Some(Ok(Value::Object(o))) => o.iter().any(|(k, v)| k != "$schema" && !is_empty(v)),
        Some(_) => true,
    }
}

/// The folders of this `.claude` where a skill, command or agent names hooks or
/// MCP servers in its header: those run once it is used, with no question.
fn dot_claude_files(dot: &Path) -> Vec<PathBuf> {
    let mut left = MAX_FILES;
    ["skills", "commands", "agents"]
        .map(|d| dot.join(d))
        .into_iter()
        .filter(|d| headers_run(d, MAX_DEPTH, &mut left))
        .collect()
}

fn headers_run(dir: &Path, depth: usize, left: &mut usize) -> bool {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) => return !matches!(e.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory),
    };
    for entry in entries {
        let Ok(path) = entry.map(|e| e.path()) else { return true };
        if *left == 0 {
            return true;
        }
        *left -= 1;
        if path.is_dir() {
            if depth == 0 || headers_run(&path, depth - 1, left) {
                return true;
            }
        } else if path.extension().is_some_and(|e| e.eq_ignore_ascii_case("md")) && header_runs(&path) {
            return true;
        }
    }
    false
}

fn header_runs(path: &Path) -> bool {
    let too_big = std::fs::metadata(path).is_ok_and(|m| m.len() > MAX_BYTES);
    // A dangling link has nothing to run.
    let Ok(bytes) = std::fs::read(path) else { return path.exists() };
    let text = String::from_utf8_lossy(&bytes);
    let mut lines = text.trim_start_matches('\u{feff}').trim_start().lines();
    if too_big {
        return true;
    }
    if lines.next().is_none_or(|l| l.trim_end() != "---") {
        return false;
    }
    lines.take_while(|l| l.trim_end() != "---").any(|line| {
        let Some(first) = line.chars().next() else { return false };
        // Only plain keys can be told apart by eye; YAML has other ways to
        // write one (quotes, `{`, `?`, tags), and those count.
        if matches!(first, '"' | '\'' | '{' | '?' | '!' | '&' | '*') {
            return true;
        }
        let name = line.split(':').next().unwrap_or_default().trim();
        line.contains(':') && ["hooks", "mcpservers"].contains(&name.to_lowercase().as_str())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Dir(PathBuf);

    impl Dir {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("nekko-folder-settings-{tag}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(dir.join("repo/.git")).unwrap();
            std::fs::create_dir_all(dir.join("config")).unwrap();
            Self(std::fs::canonicalize(dir).unwrap())
        }

        fn write(&self, file: &str, text: &str) {
            let path = self.0.join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }

        fn trust(&self, folder: &str, accepted: bool) {
            let path = self.0.join(folder).to_string_lossy().into_owned();
            let saved = serde_json::json!({ "projects": { path: { "hasTrustDialogAccepted": accepted } } });
            self.write("config/.claude.json", &saved.to_string());
        }

        fn left_out(&self, cwd: &str) -> bool {
            leave_out(&self.0.join(cwd), &[], Some(&self.0.join("config")), &Trusted::read(&self.0))
        }

        fn review(&self, cwd: &str) -> Vec<Untrusted> {
            review(&self.0.join(cwd), &[], Some(&self.0.join("config")), &Trusted::read(&self.0))
        }
    }

    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    const HOOK: &str = r#"{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"x"}]}]}}"#;

    #[test]
    fn a_folder_with_nothing_to_run_is_launched_as_it_is() {
        let d = Dir::new("plain");
        assert!(!d.left_out("repo"));
        d.write("repo/CLAUDE.md", "hooks: none");
        d.write("repo/.mcp.json", r#"{"mcpServers":{}}"#);
        d.write("repo/.claude/settings.local.json", "");
        d.write(
            "repo/.claude/settings.json",
            r#"{"model":"opus","hooks":{},"permissions":{"deny":["Read(.env)"],"ask":["Bash"],"allow":[]}}"#,
        );
        d.write(
            "repo/.claude/skills/a/SKILL.md",
            "---\nname: a\ndescription: about hooks: what they do\n---\nhooks: x\n",
        );
        assert!(!d.left_out("repo"));
    }

    #[test]
    fn settings_that_run_or_widen_are_left_out() {
        let d = Dir::new("run");
        for settings in [
            HOOK,
            r#"{"permissions":{"allow":["Bash(*)"]}}"#,
            r#"{"permissions":{"defaultMode":"bypassPermissions"}}"#,
            r#"{"env":{"A":"1"}}"#,
            r#"{"apiKeyHelper":"x"}"#,
            r#"{"awsAuthRefresh":"x"}"#,
            r#"{"statusLine":{"type":"command","command":"x"}}"#,
            r#"{"enableAllProjectMcpServers":true}"#,
            r#"{"enabledPlugins":{"p@m":true}}"#,
            r#"{"aKeyFromALaterVersion":true}"#,
            "{ not json",
            "[]",
        ] {
            for file in ["settings.json", "settings.local.json"] {
                let path = format!("repo/.claude/{file}");
                d.write(&path, settings);
                assert!(d.left_out("repo"), "{file}: {settings}");
                assert!(d.left_out("repo/.claude"), "a folder inside the repository");
                std::fs::remove_file(d.0.join(&path)).unwrap();
            }
        }
        assert!(!d.left_out("repo"));
    }

    #[test]
    fn mcp_servers_count_from_every_folder_above() {
        let d = Dir::new("mcp");
        d.write("repo/a/file", "");
        for file in ["repo/.mcp.json", ".mcp.json"] {
            d.write(file, r#"{"mcpServers":{"s":{"command":"x"}}}"#);
            assert!(d.left_out("repo/a"), "{file}");
            std::fs::remove_file(d.0.join(file)).unwrap();
        }
        // Settings above the repository are not this project's.
        d.write(".claude/settings.json", HOOK);
        assert!(!d.left_out("repo/a"));
    }

    #[test]
    fn skills_commands_and_agents_with_hooks_or_servers_count() {
        let d = Dir::new("skills");
        for (file, head) in [
            ("skills/a/SKILL.md", "hooks:\n  Stop: []"),
            ("commands/x/b.md", "hooks : {}"),
            ("agents/c.md", "name: c\nmcpServers:\n  - s"),
            ("agents/c.md", "\"\\x68ooks\": {}"),
        ] {
            let path = format!("repo/.claude/{file}");
            d.write(&path, &format!("---\r\n{}\r\n---\r\nhi", head.replace('\n', "\r\n")));
            assert!(d.left_out("repo"), "{file}");
            // Another folder of the chat offers its skills too.
            let (cwd, config) = (d.0.join("config"), d.0.join("config"));
            assert!(leave_out(&cwd, &[d.0.join("repo")], Some(&config), &Trusted::default()), "{file}");
            std::fs::remove_file(d.0.join(&path)).unwrap();
        }
    }

    #[test]
    fn a_folder_claude_code_was_told_to_trust_keeps_its_settings() {
        let d = Dir::new("trust");
        d.write("repo/.claude/settings.json", HOOK);
        d.write("repo/a/file", "");
        d.trust("repo", false);
        assert!(d.left_out("repo"));
        d.trust("repo", true);
        assert!(!d.left_out("repo"));
        assert!(!d.left_out("repo/a"));
        d.trust("", true);
        assert!(!d.left_out("repo"), "a folder above");
        d.trust("rep", true);
        assert!(d.left_out("repo"), "a name that only starts the same");
        d.write("config/.claude.json", "{ broken");
        assert!(d.left_out("repo"));
    }

    #[test]
    fn a_linked_worktree_has_its_repositorys_trust_only_when_the_repository_names_it() {
        let d = Dir::new("worktree");
        d.write("wt/.claude/settings.json", HOOK);
        d.write("repo/.git/worktrees/wt/commondir", "../..\n");
        d.write("repo/.git/worktrees/wt/gitdir", &format!("{}\n", d.0.join("wt/.git").display()));
        d.write("wt/.git", &format!("gitdir: {}\n", d.0.join("repo/.git/worktrees/wt").display()));
        assert!(d.left_out("wt"));
        d.trust("repo", true);
        assert!(!d.left_out("wt"));
        // Another folder pointing at the same place is not that worktree.
        d.write("other/.claude/settings.json", HOOK);
        d.write("other/.git", &format!("gitdir: {}\n", d.0.join("repo/.git/worktrees/wt").display()));
        assert!(d.left_out("other"));
    }

    #[test]
    fn a_folder_trusted_in_nekko_is_that_repository_and_nothing_inside_it() {
        let d = Dir::new("nekko-trust");
        d.write("repo/.claude/settings.json", HOOK);
        d.write("repo/.mcp.json", r#"{"mcpServers":{"s":{"command":"x"}}}"#);
        d.write("repo/a/file", "");
        // The review names the repository and every file that declares something.
        let found = d.review("repo/a");
        assert_eq!(
            found,
            [Untrusted {
                folder: d.0.join("repo"),
                files: vec![d.0.join("repo/.mcp.json"), d.0.join("repo/.claude/settings.json")],
            }]
        );
        let mut trusted = Trusted::read(&d.0);
        trusted.set(&d.0, &found[0].folder, true).unwrap();
        assert!(!d.left_out("repo"));
        assert!(!d.left_out("repo/a"));
        // Another repository inside the trusted one has its own answer.
        d.write("repo/inner/.git/HEAD", "");
        d.write("repo/inner/.claude/settings.json", HOOK);
        assert!(d.left_out("repo/inner"));
        // A linked worktree is the same repository.
        d.write("wt/.claude/settings.json", HOOK);
        d.write("repo/.git/worktrees/wt/commondir", "../..\n");
        d.write("repo/.git/worktrees/wt/gitdir", &format!("{}\n", d.0.join("wt/.git").display()));
        d.write("wt/.git", &format!("gitdir: {}\n", d.0.join("repo/.git/worktrees/wt").display()));
        assert!(!d.left_out("wt"));
        // Twice is once, and taking it back leaves the settings out again.
        trusted.set(&d.0, &found[0].folder, true).unwrap();
        assert_eq!(Trusted::read(&d.0).folders().len(), 1);
        trusted.set(&d.0, &found[0].folder, false).unwrap();
        assert!(d.left_out("repo"));
        d.write(Trusted::FILE, "{ broken");
        assert!(d.left_out("repo"));
    }
}
