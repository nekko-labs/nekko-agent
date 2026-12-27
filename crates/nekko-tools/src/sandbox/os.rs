//! OS confinement for a chat's shell commands (Profiles,
//! `spec/platform/profiles.md`, "Enforcement" layer 3, the OS sandbox).
//!
//! `bash` and `start_process` run as the OS user, so the file-tool jail and
//! the deny set (`crate::deny`) do not contain what they start: the
//! guardrail (`assert_command_not_denied`) only reads the command text, and a
//! script, an interpreter or a relative path gets past it. Here the OS hides
//! the deny set's roots from the whole process tree instead:
//!
//! - **Linux:** when `bwrap` (bubblewrap) is on PATH and can start, the
//!   shell runs under it with the host's file system as it is, an empty
//!   read-only tmpfs over each denied folder, `/dev/null` over each denied
//!   file, and its own PID namespace with a fresh `/proc` (so
//!   `/proc/<pid>/root/...` of a process outside cannot reach around the
//!   mounts).
//! - **macOS:** the shell runs under `sandbox-exec` with a Seatbelt profile
//!   built per command ([`seatbelt_profile`]): everything allowed, then
//!   reads and writes denied on each denied path (in every spelling, and
//!   ignoring case), and the folders above it kept from being renamed away.
//!
//! Everything that is not denied, the chat's own folders included, stays as
//! it is: this hides, it does not jail. A denied root that holds a chat
//! folder hides it too, as the deny set refuses it to the file tools.
//!
//! An empty deny set (every chat until the daemon fills it from the profile
//! scope) starts commands exactly as before. Where confinement cannot start
//! (no bwrap, user namespaces disabled, a daemon already in a Seatbelt
//! sandbox, Windows), commands run under the
//! guardrail alone, and the daemon log says so once.

use crate::deny::DenySet;
use crate::path::native;
use crate::sandbox::real_location;
use std::sync::OnceLock;

/// One path a confined command must not see.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Hidden {
    /// Absolute.
    pub path: String,
    pub kind: HiddenKind,
    /// Another spelling of a root listed where it really is (a path through
    /// a link). A mount over the real location covers it; a path rule
    /// (Seatbelt) names it too.
    pub alias: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HiddenKind {
    Dir,
    File,
    /// Not there when the command starts. bubblewrap cannot mount over it
    /// (it would create the mount point on the host); the guardrail covers it.
    Missing,
}

/// What a chat's shell commands are confined from: the deny set's roots,
/// in every location they resolve to, without roots inside other roots.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Confinement {
    hidden: Vec<Hidden>,
    managed: Option<ManagedShell>,
}

/// Extra confinement for a managed dependency command. Unlike profile hiding,
/// this must never fall back to an unwrapped shell.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ManagedShell {
    checkout: String,
    cache_base: String,
    private: String,
}

impl ManagedShell {
    pub fn new(checkout: &str, cache_base: &str, private: &str) -> Result<Self, String> {
        let safe = |p: &str| p.starts_with('/') && p != "/" && !p.chars().any(char::is_control);
        if ![checkout, cache_base, private].into_iter().all(safe)
            || !inside(cache_base, private)
            || inside(checkout, cache_base)
            || inside(cache_base, checkout)
            || checkout == cache_base
        {
            return Err("Invalid managed dependency shell paths.".into());
        }
        Ok(Self { checkout: checkout.into(), cache_base: cache_base.into(), private: private.into() })
    }
}

impl Confinement {
    /// The deny set's roots, resolved now (a root's links can change between
    /// commands, so this is built per command).
    pub fn from_deny(deny: &DenySet) -> Self {
        let mut all = Vec::new();
        for hit in deny.roots() {
            let lexical = native::resolve(&[&hit.root]);
            let real = real_location(&lexical);
            let kind = kind_of(&real);
            if lexical != real {
                all.push(Hidden { path: lexical, kind, alias: true });
            }
            all.push(Hidden { path: real, kind, alias: false });
        }
        Self::from_hidden(all)
    }

    /// From real paths whose kind is already known (the builders' tests use
    /// this).
    pub fn from_paths<I>(paths: I) -> Self
    where
        I: IntoIterator<Item = (String, HiddenKind)>,
    {
        Self::from_hidden(paths.into_iter().map(|(path, kind)| Hidden { path, kind, alias: false }).collect())
    }

    /// A root (`/`, a drive) is dropped: hiding it would hide everything.
    fn from_hidden(all: Vec<Hidden>) -> Self {
        let all: Vec<Hidden> = all
            .into_iter()
            .map(|h| Hidden { path: trim_sep(&h.path), ..h })
            .filter(|h| !h.path.is_empty() && native::dirname(&h.path) != h.path)
            .collect();
        let mut hidden: Vec<Hidden> = Vec::new();
        for h in &all {
            // A root inside another root is hidden with it.
            let nested = all.iter().any(|o| o.path != h.path && o.kind != HiddenKind::File && inside(&o.path, &h.path));
            if !nested && !hidden.iter().any(|k| k.path == h.path) {
                hidden.push(h.clone());
            }
        }
        Self { hidden, managed: None }
    }

    pub fn is_empty(&self) -> bool {
        self.hidden.is_empty() && self.managed.is_none()
    }

    pub fn with_managed_shell(mut self, managed: ManagedShell) -> Result<Self, String> {
        if !cfg!(target_os = "macos") || !matches!(support(), Support::Seatbelt) {
            return Err("Managed dependency shell confinement is unavailable.".into());
        }
        self.managed = Some(managed);
        Ok(self)
    }

    pub fn hidden(&self) -> &[Hidden] {
        &self.hidden
    }
}

fn kind_of(p: &str) -> HiddenKind {
    match std::fs::metadata(p) {
        Ok(m) if m.is_dir() => HiddenKind::Dir,
        Ok(_) => HiddenKind::File,
        Err(_) => HiddenKind::Missing,
    }
}

/// `/` everywhere, and `\` on Windows: the builders take POSIX paths on
/// every OS, so their tests run everywhere.
const SEPS: &[char] = if cfg!(windows) { &['\\', '/'] } else { &['/'] };

fn trim_sep(p: &str) -> String {
    let mut s = p.to_string();
    while s.len() > 1 && s.ends_with(SEPS) && native::dirname(&s) != s {
        s.pop();
    }
    s
}

/// `p` is strictly inside `root`.
fn inside(root: &str, p: &str) -> bool {
    p.len() > root.len() && p.starts_with(root) && (root.ends_with(SEPS) || p[root.len()..].starts_with(SEPS))
}

/// The bubblewrap arguments that run a command with `c` hidden, up to and
/// including `--`; the shell and its arguments follow.
pub fn bwrap_args(c: &Confinement) -> Vec<String> {
    let mut a: Vec<String> = [
        // The command dies with the shell runner, and a timeout's kill of
        // the process group reaches everything in the namespace.
        "--die-with-parent",
        // Its own PID namespace and /proc: no /proc/<pid>/root of a process
        // outside, whose mounts are the host's.
        "--unshare-pid",
        // The host as it is, devices included.
        "--dev-bind",
        "/",
        "/",
        "--proc",
        "/proc",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    for h in c.hidden.iter().filter(|h| !h.alias) {
        match h.kind {
            HiddenKind::Dir => {
                a.extend(["--tmpfs".into(), h.path.clone(), "--remount-ro".into(), h.path.clone()]);
            }
            HiddenKind::File => a.extend(["--ro-bind".into(), "/dev/null".into(), h.path.clone()]),
            HiddenKind::Missing => {}
        }
    }
    a.push("--".into());
    a
}

/// The Seatbelt profile that runs a command with `c` hidden: everything
/// allowed, then reads and writes denied on each hidden path. Seatbelt
/// matches the path a call resolves to, so each root is named where it
/// really is and as it was added (`/var` and `/private/var`), and once more
/// as a case-insensitive pattern, since APFS ignores case and the path
/// Seatbelt sees can carry the case the caller typed. Renaming or deleting a
/// folder above a root is denied too: a moved folder would take the root out
/// from under its rule.
pub fn seatbelt_profile(c: &Confinement) -> String {
    let mut hide = Vec::new();
    let mut above: Vec<String> = Vec::new();
    for h in &c.hidden {
        let exact = if h.kind == HiddenKind::File { "literal" } else { "subpath" };
        hide.push(format!("({exact} {})", sbpl_string(&h.path)));
        if let Some(re) = folded_regex(&h.path, h.kind != HiddenKind::File) {
            hide.push(format!("(regex #\"{re}\")"));
        }
        let mut dir = native::dirname(&h.path);
        while native::dirname(&dir) != dir {
            if !above.contains(&dir) {
                above.push(dir.clone());
            }
            dir = native::dirname(&dir);
        }
    }
    let mut p = String::from("(version 1)\n(allow default)\n");
    if !hide.is_empty() {
        p.push_str("(deny file-read* file-write*\n");
        for r in &hide {
            p.push_str("  ");
            p.push_str(r);
            p.push('\n');
        }
        p.push_str(")\n");
    }
    if !above.is_empty() {
        p.push_str("(deny file-write-unlink\n");
        for d in &above {
            p.push_str(&format!("  (literal {})\n", sbpl_string(d)));
            if let Some(re) = folded_regex(d, false) {
                p.push_str(&format!("  (regex #\"{re}\")\n"));
            }
        }
        p.push_str(")\n");
    }
    if let Some(m) = &c.managed {
        let checkout = sbpl_string(&m.checkout);
        let base = sbpl_string(&m.cache_base);
        let private = sbpl_string(&m.private);
        p.push_str(&format!(
            "(deny network*)\n(deny file-read* (require-all (subpath {base}) (require-not (subpath {private}))))\n\
             (deny file-write* (require-all (require-not (subpath {checkout})) (require-not (subpath {private})) (require-not (literal \"/dev/null\"))))\n"
        ));
    }
    p
}

/// A Seatbelt string literal.
fn sbpl_string(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

/// `path` as an anchored regular expression that ignores ASCII case: the path
/// itself, and with `subtree` everything under it. `None` for a path a raw
/// `#"..."` literal cannot hold (a `"`); its exact rule still applies.
fn folded_regex(path: &str, subtree: bool) -> Option<String> {
    if path.contains('"') {
        return None;
    }
    let mut re = String::from("^");
    for ch in path.chars() {
        if ch.is_ascii_alphabetic() {
            re.push('[');
            re.push(ch.to_ascii_uppercase());
            re.push(ch.to_ascii_lowercase());
            re.push(']');
        } else if ".[]()*+?{}|^$\\".contains(ch) {
            re.push('\\');
            re.push(ch);
        } else {
            re.push(ch);
        }
    }
    re.push_str(if subtree { "(/|$)" } else { "$" });
    Some(re)
}

/// Where `sandbox-exec` is: part of every macOS.
#[cfg(target_os = "macos")]
const SANDBOX_EXEC: &str = "/usr/bin/sandbox-exec";

/// A program and the arguments that go before the shell.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Wrapper {
    pub program: String,
    pub args: Vec<String>,
}

/// How this machine confines commands, found once.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Support {
    /// bubblewrap at this path starts.
    Bwrap(String),
    /// `sandbox-exec` starts.
    Seatbelt,
    /// None here; the reason, for the log and the UI.
    Unavailable(String),
}

/// What this machine can do, probed once (the first confined command).
pub fn support() -> &'static Support {
    static SUPPORT: OnceLock<Support> = OnceLock::new();
    SUPPORT.get_or_init(probe)
}

#[cfg(target_os = "linux")]
fn probe() -> Support {
    let Some(bwrap) = find_on_path("bwrap") else {
        return Support::Unavailable("bubblewrap (bwrap) is not installed".into());
    };
    let args = bwrap_args(&Confinement::default());
    match std::process::Command::new(&bwrap)
        .args(&args)
        .arg("/bin/true")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .output()
    {
        Ok(out) if out.status.success() => Support::Bwrap(bwrap),
        Ok(out) => Support::Unavailable(format!(
            "bubblewrap cannot start here (user namespaces disabled or restricted?): {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )),
        Err(e) => Support::Unavailable(format!("bubblewrap cannot start: {e}")),
    }
}

#[cfg(target_os = "macos")]
fn probe() -> Support {
    // Fails where the daemon itself already runs in a sandbox: Seatbelt does not nest.
    match std::process::Command::new(SANDBOX_EXEC)
        .args(["-p", &seatbelt_profile(&Confinement::default()), "/usr/bin/true"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .output()
    {
        Ok(out) if out.status.success() => Support::Seatbelt,
        Ok(out) => Support::Unavailable(format!(
            "sandbox-exec cannot start here: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )),
        Err(e) => Support::Unavailable(format!("sandbox-exec cannot start: {e}")),
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn probe() -> Support {
    Support::Unavailable("no OS confinement on this platform yet".into())
}

#[cfg(target_os = "linux")]
fn find_on_path(name: &str) -> Option<String> {
    use std::os::unix::fs::PermissionsExt;
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).map(|d| d.join(name)).find_map(|p| {
        let m = std::fs::metadata(&p).ok()?;
        (m.is_file() && m.permissions().mode() & 0o111 != 0).then(|| p.to_string_lossy().into_owned())
    })
}

/// The wrapper that confines a command from `c` on this machine. `None` when
/// there is nothing to hide, or no way to hide it here: the command then runs
/// as before, under the guardrail alone, and the daemon log says so once.
pub fn wrapper(c: &Confinement) -> Option<Wrapper> {
    if c.is_empty() {
        return None;
    }
    match support() {
        Support::Bwrap(path) => Some(Wrapper { program: path.clone(), args: bwrap_args(c) }),
        // Built per command, so a root's links are resolved as they are now.
        // `sandbox-exec -p <profile> <program> <args...>`.
        #[cfg(target_os = "macos")]
        Support::Seatbelt => {
            Some(Wrapper { program: SANDBOX_EXEC.into(), args: vec!["-p".into(), seatbelt_profile(c)] })
        }
        #[cfg(not(target_os = "macos"))]
        Support::Seatbelt => None,
        Support::Unavailable(why) => {
            static NOTICE: OnceLock<()> = OnceLock::new();
            NOTICE.get_or_init(|| {
                eprintln!(
                    "nekkod: shell commands are not confined from other profiles' folders ({why}); the command guardrail still refuses paths it can read in the command"
                );
            });
            None
        }
    }
}

/// The command that starts `shell` for a chat, confined from `c` when this
/// machine can. The caller adds the shell's own arguments.
pub fn shell_command(shell: &str, c: Option<&Confinement>) -> tokio::process::Command {
    if let Some(c) = c.filter(|c| c.managed.is_some()) {
        // Validation has already confirmed this runner. Even if the binary is
        // now unavailable, spawning this path fails instead of running on host.
        let mut cmd = tokio::process::Command::new("/usr/bin/sandbox-exec");
        cmd.args(["-p", &seatbelt_profile(c), shell]).env_clear();
        return cmd;
    }
    match c.and_then(wrapper) {
        Some(w) => {
            let mut cmd = tokio::process::Command::new(&w.program);
            cmd.args(&w.args).arg(shell);
            cmd
        }
        None => tokio::process::Command::new(shell),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn conf(paths: &[(&str, HiddenKind)]) -> Confinement {
        Confinement::from_paths(paths.iter().map(|(p, k)| (p.to_string(), *k)))
    }

    #[test]
    fn bubblewrap_hides_folders_and_files_and_keeps_the_rest() {
        let c = conf(&[
            ("/data/profiles/p_work", HiddenKind::Dir),
            ("/home/me/work-repo/", HiddenKind::Dir),
            ("/data/secrets.json", HiddenKind::File),
            ("/data/profiles/p_gone", HiddenKind::Missing),
        ]);
        assert_eq!(
            bwrap_args(&c),
            [
                "--die-with-parent",
                "--unshare-pid",
                "--dev-bind",
                "/",
                "/",
                "--proc",
                "/proc",
                "--tmpfs",
                "/data/profiles/p_work",
                "--remount-ro",
                "/data/profiles/p_work",
                "--tmpfs",
                "/home/me/work-repo",
                "--remount-ro",
                "/home/me/work-repo",
                "--ro-bind",
                "/dev/null",
                "/data/secrets.json",
                "--",
            ]
        );
    }

    #[test]
    fn bubblewrap_mounts_over_where_a_root_really_is_not_its_link() {
        let c = Confinement::from_hidden(vec![
            Hidden { path: "/home/me/link-to-work".into(), kind: HiddenKind::Dir, alias: true },
            Hidden { path: "/srv/work".into(), kind: HiddenKind::Dir, alias: false },
        ]);
        let args = bwrap_args(&c);
        assert!(args.contains(&"/srv/work".to_string()), "{args:?}");
        assert!(!args.contains(&"/home/me/link-to-work".to_string()), "{args:?}");
    }

    #[test]
    fn seatbelt_denies_reads_and_writes_on_every_spelling_ignoring_case() {
        let c = Confinement::from_hidden(vec![
            Hidden { path: "/var/d/Work".into(), kind: HiddenKind::Dir, alias: true },
            Hidden { path: "/private/var/d/Work".into(), kind: HiddenKind::Dir, alias: false },
            Hidden { path: "/private/var/d/vault.json".into(), kind: HiddenKind::File, alias: false },
            Hidden { path: "/private/var/d/later".into(), kind: HiddenKind::Missing, alias: false },
        ]);
        let p = seatbelt_profile(&c);
        assert_eq!(
            p,
            concat!(
                "(version 1)\n(allow default)\n",
                "(deny file-read* file-write*\n",
                "  (subpath \"/var/d/Work\")\n",
                "  (regex #\"^/[Vv][Aa][Rr]/[Dd]/[Ww][Oo][Rr][Kk](/|$)\")\n",
                "  (subpath \"/private/var/d/Work\")\n",
                "  (regex #\"^/[Pp][Rr][Ii][Vv][Aa][Tt][Ee]/[Vv][Aa][Rr]/[Dd]/[Ww][Oo][Rr][Kk](/|$)\")\n",
                "  (literal \"/private/var/d/vault.json\")\n",
                "  (regex #\"^/[Pp][Rr][Ii][Vv][Aa][Tt][Ee]/[Vv][Aa][Rr]/[Dd]/[Vv][Aa][Uu][Ll][Tt]\\.[Jj][Ss][Oo][Nn]$\")\n",
                "  (subpath \"/private/var/d/later\")\n",
                "  (regex #\"^/[Pp][Rr][Ii][Vv][Aa][Tt][Ee]/[Vv][Aa][Rr]/[Dd]/[Ll][Aa][Tt][Ee][Rr](/|$)\")\n",
                ")\n",
                "(deny file-write-unlink\n",
                "  (literal \"/var/d\")\n",
                "  (regex #\"^/[Vv][Aa][Rr]/[Dd]$\")\n",
                "  (literal \"/var\")\n",
                "  (regex #\"^/[Vv][Aa][Rr]$\")\n",
                "  (literal \"/private/var/d\")\n",
                "  (regex #\"^/[Pp][Rr][Ii][Vv][Aa][Tt][Ee]/[Vv][Aa][Rr]/[Dd]$\")\n",
                "  (literal \"/private/var\")\n",
                "  (regex #\"^/[Pp][Rr][Ii][Vv][Aa][Tt][Ee]/[Vv][Aa][Rr]$\")\n",
                "  (literal \"/private\")\n",
                "  (regex #\"^/[Pp][Rr][Ii][Vv][Aa][Tt][Ee]$\")\n",
                ")\n",
            )
        );
        // Nothing to hide: the profile allows everything.
        assert_eq!(seatbelt_profile(&Confinement::default()), "(version 1)\n(allow default)\n");
    }

    #[test]
    fn seatbelt_strings_and_patterns_are_escaped() {
        assert_eq!(sbpl_string(r#"/a "b"\c"#), r#""/a \"b\"\\c""#);
        assert_eq!(folded_regex("/a.b(1)+", false).as_deref(), Some(r"^/[Aa]\.[Bb]\(1\)\+$"));
        assert_eq!(folded_regex("/x\"y", true), None);
        let c = conf(&[("/x\"y", HiddenKind::Dir)]);
        let p = seatbelt_profile(&c);
        assert!(p.contains(r#"(subpath "/x\"y")"#), "{p}");
    }

    #[test]
    fn nested_duplicate_and_root_paths_are_dropped() {
        let c = conf(&[
            ("/data/profiles/p_work/sessions", HiddenKind::Dir),
            ("/data/profiles/p_work", HiddenKind::Dir),
            ("/data/profiles/p_work", HiddenKind::Dir),
            ("/data/profiles/p_work2", HiddenKind::Dir),
            ("/", HiddenKind::Dir),
            ("", HiddenKind::Dir),
        ]);
        let paths: Vec<&str> = c.hidden().iter().map(|h| h.path.as_str()).collect();
        assert_eq!(paths, ["/data/profiles/p_work", "/data/profiles/p_work2"]);
    }

    #[test]
    fn an_empty_set_wraps_nothing() {
        assert!(Confinement::from_deny(&DenySet::new()).is_empty());
        assert_eq!(wrapper(&Confinement::default()), None);
    }

    #[test]
    fn a_deny_set_is_hidden_where_it_really_is() {
        let base = std::env::temp_dir().join(format!("nekko-confine-unit-{}", std::process::id()));
        let work = base.join("work");
        std::fs::create_dir_all(&work).unwrap();
        std::fs::write(base.join("secret.txt"), "x").unwrap();
        let deny = DenySet::from_roots([
            (work.to_string_lossy().into_owned(), None),
            (base.join("secret.txt").to_string_lossy().into_owned(), None),
            (base.join("later").to_string_lossy().into_owned(), None),
        ]);
        let c = Confinement::from_deny(&deny);
        let real = |p: &std::path::Path| real_location(&p.to_string_lossy());
        assert!(c.hidden().iter().any(|h| h.path == real(&work) && h.kind == HiddenKind::Dir), "{c:?}");
        assert!(
            c.hidden().iter().any(|h| h.path == real(&base.join("secret.txt")) && h.kind == HiddenKind::File),
            "{c:?}"
        );
        assert!(c.hidden().iter().any(|h| h.kind == HiddenKind::Missing), "{c:?}");
        let _ = std::fs::remove_dir_all(&base);
    }
}
