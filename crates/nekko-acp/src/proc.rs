//! Starting and ending an agent app's process.

use crate::wire::{Conn, Tail, push_tail};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Child;

/// What to start: the app's argv, where, and what changes in its environment
/// (the child otherwise inherits the user's, sign-in included).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launch {
    pub command: Vec<String>,
    pub cwd: PathBuf,
    pub env: Vec<(String, Option<String>)>,
}

/// The first executable called `name` on PATH. On Windows an npm or installer
/// shim is a `.cmd` beside an extensionless script Rust cannot start, so
/// `.exe` then `.cmd` are tried. On macOS and Linux the usual install folders
/// follow PATH, since an app started from the Dock gets a minimal PATH.
pub fn which(name: &str) -> Option<PathBuf> {
    let direct = Path::new(name);
    if direct.components().count() > 1 {
        return runnable(direct).then(|| direct.to_path_buf());
    }
    #[allow(unused_mut)]
    let mut dirs = path_dirs();
    #[cfg(not(windows))]
    {
        if let Some(home) = std::env::var_os("HOME") {
            dirs.push(Path::new(&home).join(".local/bin"));
        }
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    }
    #[cfg(windows)]
    {
        // Antigravity CLI's installer (agy), which a window opened before it ran has no PATH entry for.
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            dirs.push(Path::new(&local).join("agy").join("bin"));
        }
    }
    dirs.iter().flat_map(|d| candidates(d, name)).find(|p| runnable(p))
}

/// PATH's folders. On Windows a stray quote in one entry makes
/// `std::env::split_paths` swallow every entry after it (seen on a real
/// machine: 48 of 74 survived), so it is split on `;` by hand, quotes stripped.
fn path_dirs() -> Vec<PathBuf> {
    let Some(path) = std::env::var_os("PATH") else { return Vec::new() };
    #[cfg(windows)]
    {
        path.to_string_lossy()
            .split(';')
            .map(|d| d.trim().trim_matches('"'))
            .filter(|d| !d.is_empty())
            .map(PathBuf::from)
            .collect()
    }
    #[cfg(not(windows))]
    {
        std::env::split_paths(&path).collect()
    }
}

#[cfg(windows)]
fn candidates(dir: &Path, name: &str) -> Vec<PathBuf> {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".exe") || lower.ends_with(".cmd") {
        return vec![dir.join(name)];
    }
    vec![dir.join(format!("{name}.exe")), dir.join(format!("{name}.cmd"))]
}

#[cfg(not(windows))]
fn candidates(dir: &Path, name: &str) -> Vec<PathBuf> {
    vec![dir.join(name)]
}

#[cfg(windows)]
fn runnable(p: &Path) -> bool {
    p.is_file()
}

#[cfg(not(windows))]
fn runnable(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    p.metadata().is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

/// A `Command` that never opens a console window and starts its own process
/// group, so the whole tree can be ended.
fn command(path: &Path) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(path);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(unix)]
    {
        cmd.process_group(0);
    }
    cmd
}

/// A started agent process and its connection.
pub struct Proc {
    pub conn: Conn,
    child: Option<Child>,
    pid: Option<u32>,
    tail: Tail,
}

impl Proc {
    pub fn spawn(launch: &Launch) -> Result<Self, String> {
        let name = launch.command.first().ok_or("There is no command to start.")?;
        let path = which(name).ok_or_else(|| format!("`{name}` was not found on PATH."))?;
        let mut cmd = command(&path);
        cmd.args(&launch.command[1..])
            .current_dir(&launch.cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        for (k, v) in &launch.env {
            match v {
                Some(v) => cmd.env(k, v),
                None => cmd.env_remove(k),
            };
        }
        let mut child = cmd.spawn().map_err(|e| format!("Could not start {}: {e}", path.display()))?;
        let pid = child.id();
        let tail = Tail::default();
        let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            return Err("The agent's pipes could not be opened.".into());
        };
        if let Some(err) = child.stderr.take() {
            let tail = tail.clone();
            tokio::spawn(async move {
                let mut r = BufReader::new(err).lines();
                while let Ok(Some(line)) = r.next_line().await {
                    push_tail(&tail, line);
                }
            });
        }
        let conn = Conn::new(stdout, stdin, tail.clone());
        Ok(Self { conn, child: Some(child), pid, tail })
    }

    /// An agent reached over a connection that is not a child process of ours
    /// (an in-memory pipe in a test): there is no process to end.
    pub fn connected(conn: Conn) -> Self {
        Self { conn, child: None, pid: None, tail: Tail::default() }
    }

    pub fn alive(&mut self) -> bool {
        match self.child.as_mut() {
            Some(c) => matches!(c.try_wait(), Ok(None)),
            None => true,
        }
    }

    /// The started process's id (on Windows perhaps an npm shim), while it runs.
    pub fn pid(&self) -> Option<u32> {
        self.pid
    }

    /// End the process and everything it started (on Windows the process
    /// started may be an npm shim and the agent its child).
    pub fn kill_tree(&mut self) {
        if let Some(pid) = self.pid.take() {
            kill_tree(pid);
        }
        if let Some(c) = self.child.as_mut() {
            let _ = c.start_kill();
        }
    }

    /// [`Proc::diagnostics`] for a process whose output just closed: it is
    /// given a moment to finish exiting, so its exit code and last words are there.
    pub async fn diagnostics_after_exit(&mut self, app: &str) -> String {
        if let Some(c) = self.child.as_mut() {
            let _ = tokio::time::timeout(std::time::Duration::from_secs(2), c.wait()).await;
            // Its last stderr lines are read by a task of their own.
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        self.diagnostics(app)
    }

    /// The last `n` lines the process printed (stderr, stray stdout), for a
    /// failed start whose own error says little.
    pub fn last_lines(&self, n: usize) -> String {
        let t = self.tail.lock().unwrap_or_else(|e| e.into_inner());
        let skip = t.len().saturating_sub(n);
        t.iter().skip(skip).cloned().collect::<Vec<_>>().join(
            "
",
        )
    }

    /// What to tell the user when the process went away: its exit code and
    /// the last lines it printed.
    pub fn diagnostics(&mut self, app: &str) -> String {
        let code = self.child.as_mut().and_then(|c| c.try_wait().ok().flatten()).map(|s| s.to_string());
        let tail: Vec<String> = self.tail.lock().unwrap_or_else(|e| e.into_inner()).iter().cloned().collect();
        let tail = tail.join("\n");
        match (code, tail.trim().is_empty()) {
            (Some(c), false) => format!("{app} exited ({c}):\n{tail}"),
            (Some(c), true) => format!("{app} exited ({c})."),
            (None, false) => format!("{app} stopped responding:\n{tail}"),
            (None, true) => format!("{app} stopped responding."),
        }
    }
}

impl Drop for Proc {
    fn drop(&mut self) {
        self.kill_tree();
    }
}

/// `taskkill /T` on Windows (a bare kill of an npm shim leaves the agent
/// running), the process group elsewhere.
fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("taskkill")
            .args(["/T", "/F", "/PID", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }
    #[cfg(unix)]
    {
        // SAFETY: kill takes a process group id and a signal number, no pointers.
        unsafe {
            libc::kill(-(pid as i32), libc::SIGKILL);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn a_stray_quote_in_path_does_not_hide_later_folders() {
        let old = std::env::var_os("PATH");
        let sys = std::env::var("SystemRoot").unwrap_or_else(|_| "C:/Windows".into());
        // SAFETY: tests in this crate that read PATH only look for programs that exist in System32.
        unsafe { std::env::set_var("PATH", format!("C:/a\"b;{sys}/System32")) };
        let found = which("cmd");
        if let Some(p) = old {
            unsafe { std::env::set_var("PATH", p) };
        }
        assert!(found.is_some());
    }

    #[test]
    fn a_missing_program_is_not_found() {
        assert!(which("nekko-acp-no-such-program-9f3a").is_none());
    }

    #[cfg(windows)]
    #[test]
    fn finds_an_exe_without_its_extension() {
        assert!(which("cmd").is_some());
        assert!(which("cmd.exe").is_some());
    }
}
