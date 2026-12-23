//! The operating system's sandbox for code a plugin brings (#4337): its hooks,
//! its local connectors and the commands it runs with `tools:run`.
//!
//! On macOS each one starts under `sandbox-exec`, on Linux under bubblewrap
//! where it is installed and can start:
//!
//! - it may read the disk, except Nekko's data folder (settings, keys, chats,
//!   the engine's address and token) and folders that hold logins
//!   ([`CREDENTIALS`]); the plugin's own files are opened again for reading;
//! - it may write only to the temporary folders and the folders its policy
//!   names (the plugin's data folder, the chat's folder for a hook, the
//!   folders picked for `tools:run`);
//! - the rule for the innermost folder wins, so picking the home folder does
//!   not open the logins inside it;
//! - on Linux it can't reach the sockets that would act for it outside: the
//!   session bus and keyring, the display, the SSH agent, Docker;
//! - the network stays open: neither can hold a plugin to the hosts it
//!   declared, only to addresses or to none.
//!
//! Elsewhere (Windows, Linux without bubblewrap) the code runs with a plain
//! environment only, and the consent sheet says so ([`unconfined`]).

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

pub const SANDBOX_EXEC: &str = "/usr/bin/sandbox-exec";

/// Under the home folder: where logins and other apps' private data live.
/// Plugin code can't read or write them.
pub const CREDENTIALS: &[&str] = &[
    ".ssh",
    ".aws",
    ".azure",
    ".gnupg",
    ".kube",
    ".docker",
    ".nekko",
    ".claude",
    ".config/gh",
    ".config/gcloud",
    ".password-store",
    ".netrc",
    ".npmrc",
    ".pypirc",
    ".git-credentials",
    ".local/share/keyrings",
    ".local/share/kwalletd",
    ".mozilla",
    ".thunderbird",
    ".config/google-chrome",
    ".config/chromium",
    ".config/BraveSoftware",
    ".config/microsoft-edge",
    "snap/firefox",
    "snap/chromium",
    ".var/app",
    "Library/Keychains",
    "Library/Cookies",
    "Library/Mail",
    "Library/Messages",
    "Library/Safari",
    "Library/Application Support/Google/Chrome",
    "Library/Application Support/Firefox",
    "Library/Application Support/com.apple.TCC",
];

static PROTECTED: OnceLock<Vec<PathBuf>> = OnceLock::new();

/// The folders no plugin code may read or write: the daemon's data folder
/// and the folder of the CLI's link file. Set once at start.
pub fn protect(dirs: Vec<PathBuf>) {
    let _ = PROTECTED.set(dirs.iter().map(|d| real(d)).collect());
}

fn protected() -> &'static [PathBuf] {
    PROTECTED.get().map_or(&[], Vec::as_slice)
}

/// What one piece of plugin code may touch beyond reading the disk.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Policy {
    /// Folders opened again for reading inside a protected one (the plugin's files).
    #[serde(default)]
    pub read: Vec<String>,
    /// Folders it may write to, besides the temporary ones.
    #[serde(default)]
    pub write: Vec<String>,
}

impl Policy {
    /// The policy a hook rule or connector config carries under `sandbox`.
    pub fn from_value(v: &serde_json::Value) -> Option<Policy> {
        v.is_object().then(|| serde_json::from_value(v.clone()).ok()).flatten()
    }
}

/// Whether plugin code is confined on this computer.
pub fn available() -> bool {
    unconfined().is_none()
}

/// Why plugin code can't be confined on this computer, in the consent sheet's
/// words; `None` where it is.
pub fn unconfined() -> Option<&'static str> {
    #[cfg(target_os = "macos")]
    let why = (!Path::new(SANDBOX_EXEC).exists()).then_some("this Mac's sandbox is missing");
    #[cfg(target_os = "linux")]
    let why = match crate::sandbox::os::support() {
        crate::sandbox::os::Support::Unavailable(w) if w.contains("not installed") => {
            Some("install bubblewrap to confine it, then restart Nekko")
        }
        crate::sandbox::os::Support::Unavailable(_) => Some("bubblewrap is installed but can't start on this system"),
        _ => None,
    };
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let why = Some("Nekko can't confine plugins on Windows yet");
    why
}

/// A path as the kernel sees it: links followed (`/tmp` is `/private/tmp`).
fn real(p: &Path) -> PathBuf {
    std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf())
}

/// A string literal in the profile language.
fn lit(p: &Path) -> String {
    let s = p.to_string_lossy();
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

/// What a rule does to a folder and all in it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Rule {
    /// Not there, for reading or writing.
    Close,
    Read,
    Write,
}

/// The rules for `policy`, outer folders first: each is applied over the ones
/// before it, so the innermost wins. For one folder, an opening wins.
fn rules(policy: &Policy, closed: Vec<PathBuf>) -> Vec<(PathBuf, Rule)> {
    let named = |list: &[String], rule| list.iter().map(|p| (real(Path::new(p)), rule)).collect::<Vec<_>>();
    let mut all: Vec<(PathBuf, Rule)> = closed.into_iter().map(|p| (p, Rule::Close)).collect();
    all.extend(named(&policy.read, Rule::Read));
    all.extend(named(&policy.write, Rule::Write));
    all.sort_by(|(a, x), (b, y)| (a.components().count(), a, x).cmp(&(b.components().count(), b, y)));
    all.dedup();
    all
}

/// What no plugin code may touch: Nekko's folders and the logins in `home`.
fn closed(home: Option<&Path>) -> Vec<PathBuf> {
    let mut closed: Vec<PathBuf> = protected().to_vec();
    if let Some(home) = home {
        // These are POSIX paths: join with `/`, not the host's separator.
        let home = real(home).to_string_lossy().trim_end_matches('/').to_string();
        closed.extend(CREDENTIALS.iter().map(|c| real(Path::new(&format!("{home}/{c}")))));
    }
    closed
}

/// The macOS profile for `policy`. Later rules win.
pub fn profile(policy: &Policy, home: Option<&Path>) -> String {
    let mut out = String::from("(version 1)\n(allow default)\n(deny file-write*)\n");
    out.push_str(
        "(allow file-write* (subpath \"/private/tmp\") (subpath \"/private/var/folders\") \
         (literal \"/dev/null\") (literal \"/dev/zero\") (literal \"/dev/tty\") \
         (literal \"/dev/dtracehelper\") (regex #\"^/dev/fd/\") (regex #\"^/dev/ttys\"))\n",
    );
    for (path, rule) in rules(policy, closed(home)) {
        let what = match rule {
            Rule::Close => "deny file-read* file-write*",
            Rule::Read => "allow file-read*",
            Rule::Write => "allow file-read* file-write*",
        };
        out.push_str(&format!("({what} (subpath {}))\n", lit(&path)));
    }
    out
}

/// Sockets that would do something outside the sandbox for whoever asks: the
/// session bus (which starts programs and holds the keyring), Wayland and
/// the X display, and container engines.
const SOCKETS: &[&str] = &["/run/user", "/run/docker.sock", "/run/podman", "/run/containerd", "/tmp/.X11-unix"];

/// The variables that name those sockets.
const SOCKET_ENV: &[&str] =
    &["DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR", "WAYLAND_DISPLAY", "DISPLAY", "SSH_AUTH_SOCK", "DOCKER_HOST"];

/// How a closed path is there now, which decides what is put over it.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Dir,
    /// A file or a socket.
    File,
    Missing,
}

/// The bubblewrap arguments for `policy`, up to and including `--`; the
/// program and its arguments follow. `temp` are the temporary folders, and
/// `also` more to close (the SSH agent's socket).
pub fn bwrap_args(
    policy: &Policy,
    home: Option<&Path>,
    temp: &[PathBuf],
    also: &[PathBuf],
    kind: impl Fn(&Path) -> Kind,
) -> Vec<String> {
    let mut opened = policy.clone();
    opened.write.extend(temp.iter().map(|t| t.to_string_lossy().into_owned()));
    let mut shut = closed(home);
    shut.extend(SOCKETS.iter().map(PathBuf::from).chain(also.iter().cloned()));
    let rules = rules(&opened, shut);
    let everything = rules.iter().any(|(p, r)| p == Path::new("/") && *r == Rule::Write);

    let mut a: Vec<String> = Vec::new();
    let mut add = |args: &[&str]| a.extend(args.iter().map(|s| s.to_string()));
    // It dies with the engine, sees no process but its own, and has no
    // privilege to take a mount away, even when the engine runs as root.
    add(&["--die-with-parent", "--unshare-pid", "--unshare-ipc", "--cap-drop", "ALL"]);
    add(&[if everything { "--bind" } else { "--ro-bind" }, "/", "/", "--dev", "/dev", "--proc", "/proc"]);
    let mut empty: Vec<String> = Vec::new();
    for (path, rule) in rules.iter().filter(|(p, _)| p != Path::new("/")) {
        let p = path.to_string_lossy().into_owned();
        match rule {
            // `-try`: a folder that isn't there yet is not an error.
            Rule::Read => add(&["--ro-bind-try", &p, &p]),
            Rule::Write => add(&["--bind-try", &p, &p]),
            Rule::Close => match kind(path) {
                Kind::Dir => {
                    add(&["--tmpfs", &p]);
                    empty.push(p);
                }
                Kind::File => add(&["--ro-bind", "/dev/null", &p]),
                Kind::Missing => {}
            },
        }
    }
    // Closed folders are empty, and take nothing: only once the openings inside them are made.
    for p in &empty {
        add(&["--remount-ro", p]);
    }
    for v in SOCKET_ENV {
        add(&["--unsetenv", v]);
    }
    add(&["--"]);
    a
}

/// `program args…` under this computer's sandbox. `None` where there is none.
pub fn wrap(program: &str, args: &[String], policy: &Policy) -> Option<(String, Vec<String>)> {
    if !available() {
        return None;
    }
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let (sandbox, mut out) = match crate::sandbox::os::support() {
        #[cfg(target_os = "linux")]
        crate::sandbox::os::Support::Bwrap(bwrap) => {
            let temp: Vec<PathBuf> =
                ["/tmp".into(), "/var/tmp".into(), std::env::temp_dir()].iter().map(|t| real(t)).collect();
            let agent: Vec<PathBuf> =
                std::env::var_os("SSH_AUTH_SOCK").map(|s| real(Path::new(&s))).into_iter().collect();
            let kind = |p: &Path| match std::fs::metadata(p) {
                Ok(m) if m.is_dir() => Kind::Dir,
                Ok(_) => Kind::File,
                Err(_) => Kind::Missing,
            };
            (bwrap.clone(), bwrap_args(policy, home.as_deref(), &temp, &agent, kind))
        }
        _ => (SANDBOX_EXEC.to_string(), vec!["-p".to_string(), profile(policy, home.as_deref())]),
    };
    out.push(program.to_string());
    out.extend(args.iter().cloned());
    Some((sandbox, out))
}

/// Where package managers keep their caches, moved under `dir`: their usual
/// places (`~/.npm`, `~/.cache`, `~/Library/Caches`) can't be written in the
/// sandbox, and `npx -y` fails without one.
pub fn cache_env(dir: &Path) -> Vec<(String, String)> {
    let at = |p: &str| dir.join(p).to_string_lossy().into_owned();
    vec![
        ("npm_config_cache".into(), at("npm")),
        ("npm_config_update_notifier".into(), "false".into()),
        ("XDG_CACHE_HOME".into(), at("xdg")),
        ("PIP_CACHE_DIR".into(), at("pip")),
        ("UV_CACHE_DIR".into(), at("uv")),
    ]
}

/// One word for `/bin/sh`, in single quotes.
pub fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// A shell command line that runs `command` under the sandbox, or `None`
/// where there is none.
pub fn wrap_line(command: &str, policy: &Policy) -> Option<String> {
    let (program, args) = wrap("/bin/sh", &["-c".to_string(), command.to_string()], policy)?;
    Some(std::iter::once(program).chain(args).map(|a| sh_quote(&a)).collect::<Vec<_>>().join(" "))
}

/// Runs `bash` under the sandbox with `policy`, through the usual shell runner.
/// `cache` is where package managers keep their caches ([`cache_env`]).
pub struct SandboxRunner {
    pub policy: Policy,
    pub cache: PathBuf,
}

impl crate::bash::CommandRunner for SandboxRunner {
    fn run<'a>(&'a self, req: crate::bash::RunRequest<'a>) -> crate::BoxFuture<'a, crate::bash::RunOutcome> {
        Box::pin(async move {
            let mut policy = self.policy.clone();
            policy.write.push(self.cache.to_string_lossy().into_owned());
            match wrap_line(req.command, &policy) {
                Some(line) => {
                    let mut env = req.env.to_vec();
                    env.extend(cache_env(&self.cache).into_iter().map(|(k, v)| (k, Some(v))));
                    crate::bash::ShellRunner.run(crate::bash::RunRequest { command: &line, env: &env, ..req }).await
                }
                None => crate::bash::ShellRunner.run(req).await,
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // The Seatbelt profile is text for macOS, with `/` paths; Windows joins and escapes them differently.
    #[cfg(unix)]
    #[test]
    fn the_profile_closes_credentials_and_opens_only_what_the_policy_names() {
        let policy = Policy { read: vec!["/data/plugins/x/1.0.0".into()], write: vec!["/work/my \"proj\"".into()] };
        let p = profile(&policy, Some(Path::new("/Users/someone")));
        assert!(p.starts_with("(version 1)\n(allow default)\n(deny file-write*)\n"), "{p}");
        assert!(p.contains("(subpath \"/Users/someone/.ssh\")"), "{p}");
        assert!(p.contains("(subpath \"/Users/someone/Library/Keychains\")"), "{p}");
        assert!(p.contains("(allow file-read* (subpath \"/data/plugins/x/1.0.0\"))"), "{p}");
        assert!(p.contains("(allow file-read* file-write* (subpath \"/work/my \\\"proj\\\"\"))"), "{p}");
        // The openings come after the closings: later rules win.
        assert!(p.find("(deny file-read*").unwrap() < p.find("(allow file-read* (subpath \"/data").unwrap());
    }

    /// Picking the home folder for `tools:run` must not open the logins in it (#4665).
    #[cfg(unix)]
    #[test]
    fn the_innermost_rule_wins() {
        let policy = Policy { read: vec![], write: vec!["/Users/someone".into(), "/Users/someone/.aws/mine".into()] };
        let p = profile(&policy, Some(Path::new("/Users/someone")));
        let at = |s: &str| p.find(s).unwrap_or_else(|| panic!("{s} in {p}"));
        let home = at("(allow file-read* file-write* (subpath \"/Users/someone\"))");
        let shut = at("(deny file-read* file-write* (subpath \"/Users/someone/.aws\"))");
        assert!(home < shut && shut < at("(subpath \"/Users/someone/.aws/mine\")"), "{p}");
    }

    #[cfg(unix)]
    #[test]
    fn bubblewrap_shows_a_read_only_disk_with_the_logins_and_sockets_gone() {
        let policy = Policy { read: vec!["/h/me/.nekko/x".into()], write: vec!["/work".into()] };
        let there = |p: &Path| match p.to_str().unwrap() {
            "/h/me/.netrc" | "/run/docker.sock" | "/t/ssh-1/agent" => Kind::File,
            "/h/me/.ssh" | "/h/me/.nekko" | "/run/user" => Kind::Dir,
            _ => Kind::Missing,
        };
        let a = bwrap_args(&policy, Some(Path::new("/h/me")), &["/t".into()], &["/t/ssh-1/agent".into()], there);
        let line = a.join(" ");
        assert!(line.contains("--cap-drop ALL --ro-bind / / --dev /dev --proc /proc"), "{line}");
        let at = |s: &str| line.find(s).unwrap_or_else(|| panic!("{s} in {line}"));
        // Openings come after what they are inside of, and closed folders are sealed last.
        assert!(at("--tmpfs /h/me/.nekko") < at("--ro-bind-try /h/me/.nekko/x /h/me/.nekko/x"));
        assert!(at("--ro-bind-try /h/me/.nekko/x") < at("--remount-ro /h/me/.nekko"));
        assert!(at("--bind-try /t /t") < at("--ro-bind /dev/null /t/ssh-1/agent"));
        for s in [
            "--tmpfs /h/me/.ssh",
            "--ro-bind /dev/null /h/me/.netrc",
            "--tmpfs /run/user",
            "--ro-bind /dev/null /run/docker.sock",
            "--bind-try /work /work",
            "--unsetenv DBUS_SESSION_BUS_ADDRESS",
        ] {
            at(s);
        }
        assert!(!line.contains(".kube"), "what isn't there can't be made on a read-only disk: {line}");
        assert_eq!(a.last().unwrap(), "--");
    }

    #[test]
    fn sh_quote_keeps_one_word() {
        assert_eq!(sh_quote("it's"), "'it'\\''s'");
        assert_eq!(sh_quote("a b"), "'a b'");
    }
}
