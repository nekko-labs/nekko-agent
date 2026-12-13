//! The operating system's sandbox for code a plugin brings (#4337): its hooks,
//! its local connectors and the commands it runs with `tools:run`.
//!
//! On macOS each one starts under `sandbox-exec` with a profile built here:
//!
//! - it may read the disk, except Nekko's data folder (settings, keys, chats,
//!   the engine's address and token) and folders that hold logins
//!   ([`CREDENTIALS`]); the plugin's own files are opened again for reading;
//! - it may write only to the temporary folders and the folders its policy
//!   names (the plugin's data folder, the chat's folder for a hook, the
//!   folders picked for `tools:run`);
//! - the network stays open: Seatbelt filters by address, not by host name,
//!   so it can't hold a plugin to the hosts it declared.
//!
//! Elsewhere the code runs as before, with a plain environment; Linux and
//! Windows sandboxes are later work.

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

/// Whether this computer has the sandbox (macOS).
pub fn available() -> bool {
    cfg!(target_os = "macos") && Path::new(SANDBOX_EXEC).exists()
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

fn subpaths<'a>(paths: impl IntoIterator<Item = &'a PathBuf>) -> String {
    paths.into_iter().map(|p| format!(" (subpath {})", lit(p))).collect()
}

/// The profile for `policy`. Later rules win, so the openings come last.
pub fn profile(policy: &Policy, home: Option<&Path>) -> String {
    let write: Vec<PathBuf> = policy.write.iter().map(|p| real(Path::new(p))).collect();
    let read: Vec<PathBuf> = policy.read.iter().map(|p| real(Path::new(p))).collect();
    let mut closed: Vec<PathBuf> = protected().to_vec();
    if let Some(home) = home {
        // Seatbelt paths are POSIX: join with `/`, not the host's separator.
        let home = real(home).to_string_lossy().trim_end_matches('/').to_string();
        closed.extend(CREDENTIALS.iter().map(|c| PathBuf::from(format!("{home}/{c}"))));
    }
    let mut out = String::from("(version 1)\n(allow default)\n(deny file-write*)\n");
    out.push_str(
        "(allow file-write* (subpath \"/private/tmp\") (subpath \"/private/var/folders\") \
         (literal \"/dev/null\") (literal \"/dev/zero\") (literal \"/dev/tty\") \
         (literal \"/dev/dtracehelper\") (regex #\"^/dev/fd/\") (regex #\"^/dev/ttys\"))\n",
    );
    if !write.is_empty() {
        out.push_str(&format!("(allow file-write*{})\n", subpaths(&write)));
    }
    if !closed.is_empty() {
        out.push_str(&format!("(deny file-read* file-write*{})\n", subpaths(&closed)));
    }
    if !read.is_empty() {
        out.push_str(&format!("(allow file-read*{})\n", subpaths(&read)));
    }
    if !write.is_empty() {
        out.push_str(&format!("(allow file-read* file-write*{})\n", subpaths(&write)));
    }
    out
}

/// `program args…` under the sandbox: `sandbox-exec -p <profile> program args…`.
/// `None` where there is no sandbox.
pub fn wrap(program: &str, args: &[String], policy: &Policy) -> Option<(String, Vec<String>)> {
    if !available() {
        return None;
    }
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let mut out = vec!["-p".to_string(), profile(policy, home.as_deref()), program.to_string()];
    out.extend(args.iter().cloned());
    Some((SANDBOX_EXEC.to_string(), out))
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
        assert!(p.contains("(allow file-write* (subpath \"/work/my \\\"proj\\\"\"))"), "{p}");
        // The openings come after the closings: later rules win.
        assert!(p.find("(deny file-read*").unwrap() < p.find("(allow file-read* (subpath \"/data").unwrap());
    }

    #[test]
    fn sh_quote_keeps_one_word() {
        assert_eq!(sh_quote("it's"), "'it'\\''s'");
        assert_eq!(sh_quote("a b"), "'a b'");
    }
}
