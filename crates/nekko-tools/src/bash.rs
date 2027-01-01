//! The `bash` tool's process: Node's `child_process.exec`, rebuilt.
//!
//! The TS host runs a command with `exec(command, { cwd, timeout: 120000,
//! maxBuffer: 10 MiB })`: the platform shell (`%ComSpec% /d /s /c "<cmd>"` on
//! Windows, `/bin/sh -c <cmd>` elsewhere), output decoded as UTF-8, and on
//! failure an error whose message the tool result repeats. This keeps the
//! shell, the decoding and the messages, and changes three things on purpose:
//!
//! - A timeout or a cancel kills the whole process tree (a job object on
//!   Windows, the process group on Unix). Node signals only the shell, so a
//!   grandchild holding the pipes kept the call waiting.
//! - The call can be cancelled ([`crate::Cancel`]); the result says so.
//! - stdin is closed rather than an open pipe nobody writes, so a command
//!   that reads it gets end-of-file instead of hanging until the timeout.
//!
//! Only the first stretch of each stream is kept (enough to fill the tool
//! result, which is capped); the rest is still counted toward `maxBuffer` and
//! still mirrored to the command log.

use crate::context::{BoxFuture, Cancel};
use crate::gitguard::EnvChange;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::sync::mpsc;

/// The TS host's `exec` options and result cap.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BashLimits {
    /// `timeout`: 120 s.
    pub timeout: Duration,
    /// `maxBuffer`, per stream: 10 MiB.
    pub max_buffer: usize,
    /// The tool result's length cap, in UTF-16 code units: 60 000.
    pub output_cap: usize,
    /// A result over the cap is saved whole to the chat's scratch folder, and
    /// the result keeps its head and tail and says where the rest is (#4765).
    /// Set with [`BashLimits::for_small_context`]; off by default.
    pub save_full_output: bool,
}

impl Default for BashLimits {
    fn default() -> Self {
        Self {
            timeout: Duration::from_secs(120),
            max_buffer: 10 * 1024 * 1024,
            output_cap: 60_000,
            save_full_output: false,
        }
    }
}

/// The result cap for a model on this computer or with a small context
/// window, in UTF-16 code units (#4765). A 60 000-unit result is a large
/// share of such a window, and a slow read for a local model.
pub const SMALL_CONTEXT_OUTPUT_CAP: usize = 8_000;

/// A context window, in tokens, below which a model counts as small here.
pub const SMALL_CONTEXT_WINDOW: f64 = 65_536.0;

impl BashLimits {
    /// The limits for a turn: [`SMALL_CONTEXT_OUTPUT_CAP`], with the whole
    /// output saved to a file, when the model runs on this computer (`local`)
    /// or its context window is under [`SMALL_CONTEXT_WINDOW`] tokens; the
    /// defaults otherwise.
    pub fn for_small_context(local: bool, context_window: Option<f64>) -> Self {
        let small = local || context_window.is_some_and(|w| w > 0.0 && w < SMALL_CONTEXT_WINDOW);
        if small {
            Self { output_cap: SMALL_CONTEXT_OUTPUT_CAP, save_full_output: true, ..Self::default() }
        } else {
            Self::default()
        }
    }
}

/// One command to run.
pub struct RunRequest<'a> {
    pub command: &'a str,
    pub cwd: &'a str,
    pub limits: BashLimits,
    pub cancel: &'a Cancel,
    /// Every decoded chunk of stdout and stderr, as it arrives.
    pub on_output: &'a (dyn Fn(&str) + Send + Sync),
    /// Environment changes on top of the daemon's own, less the app's own
    /// variables ([`crate::procenv`]), and [`platform_env`].
    pub env: &'a [EnvChange],
    /// The chat this command runs for, so the Running monitor can name it
    /// beside the programs the command starts ([`crate::owners`]).
    pub owner: Option<&'a str>,
    /// What the command's process tree must not see (another profile's
    /// folders), hidden by the OS where it can ([`crate::sandbox::os`]).
    /// `None` or empty runs the shell as before.
    pub confine: Option<&'a crate::sandbox::os::Confinement>,
}

/// Strip stray double-quote characters from Windows PATH entries.
///
/// On Windows, cmd.exe treats an entry that contains `"` as malformed and
/// silently ignores every directory entry that follows it. This means that a
/// single bad entry such as `C:\Program Files\Tailscale"` (note the trailing
/// quote) can hide cargo, python, ffmpeg, and anything else installed after it
/// from every spawned shell.
///
/// This function is a pure string transform so it is testable on any platform.
pub fn clean_path_entries(path: &str) -> String {
    path.split(';').map(|e| e.replace('"', "")).filter(|e| !e.is_empty()).collect::<Vec<_>>().join(";")
}

/// The POSIX tools worth naming to a model, in the order the tool
/// description lists them. Git for Windows ships each as `<name>.exe` in its
/// `usr\bin`. `find` and `sort` are left out: Windows' own come first on PATH.
pub const POSIX_HELPERS: &[&str] =
    &["head", "tail", "wc", "sed", "awk", "grep", "cut", "tr", "uniq", "xargs", "diff", "ls", "cat"];

/// Git for Windows' `usr\bin` (head, tail, wc, sed, awk, grep...), found
/// from the `git.exe` on `path`: `<git>\cmd\git.exe`, `<git>\bin\git.exe` or
/// `<git>\mingw64\bin\git.exe` all mean `<git>\usr\bin`, when it holds
/// `head.exe`. Pure over `is_file`, so it is testable anywhere.
pub fn git_usr_bin(path: &str, is_file: impl Fn(&std::path::Path) -> bool) -> Option<std::path::PathBuf> {
    use std::path::Path;
    path.split(';').map(|e| e.replace('"', "")).filter(|e| !e.trim().is_empty()).find_map(|entry| {
        let dir = Path::new(entry.trim());
        if !is_file(&dir.join("git.exe")) {
            return None;
        }
        // `cmd` or `bin` sit in the root; `mingw64\bin` one level deeper.
        dir.ancestors().skip(1).take(2).map(|root| root.join("usr").join("bin")).find(|b| is_file(&b.join("head.exe")))
    })
}

/// `path` with `dir` added at the end, unless an entry already names it
/// (case-insensitively, as Windows compares paths).
pub fn append_path_entry(path: &str, dir: &str) -> String {
    let norm = |s: &str| s.trim().trim_end_matches(['\\', '/']).to_ascii_lowercase();
    if path.split(';').any(|e| norm(e) == norm(dir)) {
        return path.to_string();
    }
    if path.is_empty() { dir.to_string() } else { format!("{path};{dir}") }
}

/// This computer's Git `usr\bin`, looked up once from the daemon's PATH.
/// Always `None` off Windows.
pub fn posix_helpers_dir() -> Option<&'static std::path::Path> {
    static DIR: std::sync::OnceLock<Option<std::path::PathBuf>> = std::sync::OnceLock::new();
    DIR.get_or_init(|| {
        if !cfg!(windows) {
            return None;
        }
        git_usr_bin(&std::env::var("PATH").ok()?, |p| p.is_file())
    })
    .as_deref()
}

/// The [`POSIX_HELPERS`] a `bash` command can run on this computer through
/// [`posix_helpers_dir`]; empty off Windows or without Git for Windows.
pub fn posix_helpers() -> Vec<&'static str> {
    static HELPERS: std::sync::OnceLock<Vec<&'static str>> = std::sync::OnceLock::new();
    HELPERS
        .get_or_init(|| match posix_helpers_dir() {
            Some(dir) => POSIX_HELPERS.iter().copied().filter(|n| dir.join(format!("{n}.exe")).is_file()).collect(),
            None => Vec::new(),
        })
        .clone()
}

/// The sentence the `bash` tool's description gains on a Windows computer
/// with Git for Windows: which POSIX helpers cmd.exe can run here (#4761).
pub fn host_shell_note() -> Option<String> {
    let helpers = posix_helpers();
    (!helpers.is_empty()).then(|| format!(" Git's {} also work in cmd.exe here.", helpers.join(", ")))
}

/// What every command the agent runs gets in its environment on this
/// platform. On Windows:
/// - `NoDefaultCurrentDirectoryInExePath` stops cmd.exe from looking in the
///   current folder before PATH, so a workspace file named `git.bat` does not
///   run in place of git. (PowerShell never runs a program from the current
///   folder without `.\`.)
/// - PATH is cleaned with [`clean_path_entries`] to remove stray quote
///   characters, and Git for Windows' `usr\bin` ([`posix_helpers_dir`]) is
///   added at its end, so head, tail, wc, sed and the rest exist without
///   shadowing Windows' own find and sort (#4761). Any caller in `env` that
///   explicitly overrides PATH will overwrite this value via [`apply_env`]'s ordering.
pub fn platform_env(windows: bool) -> Vec<EnvChange> {
    if windows {
        let mut changes = vec![("NoDefaultCurrentDirectoryInExePath".into(), Some("1".into()))];
        if let Ok(path) = std::env::var("PATH") {
            let mut path = clean_path_entries(&path);
            if let Some(dir) = posix_helpers_dir() {
                path = append_path_entry(&path, &dir.to_string_lossy());
            }
            changes.push(("PATH".into(), Some(path)));
        }
        changes
    } else {
        Vec::new()
    }
}

/// Apply the scrub of the app's own variables ([`crate::procenv::scrubbed`]),
/// [`platform_env`] and then `env` to a command about to spawn. What the
/// caller sets after this (the chat id) is set on purpose and stays.
pub(crate) fn apply_env(cmd: &mut tokio::process::Command, env: &[EnvChange]) {
    let scrub = crate::procenv::scrubbed();
    for (key, value) in scrub.iter().chain(&platform_env(cfg!(windows))).chain(env) {
        match value {
            Some(v) => cmd.env(key, v),
            None => cmd.env_remove(key),
        };
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Failure {
    /// A spawn error, maxBuffer overflow, or bad argument type.
    Error(String),
    /// The command exited with a non-zero status code.
    NonZeroExit,
    /// The command was killed because it exceeded the timeout.
    TimedOut,
    Cancelled,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RunOutcome {
    pub stdout: String,
    pub stderr: String,
    pub failure: Option<Failure>,
    /// The exit code of the shell process, when it exited on its own.
    pub exit_code: Option<i32>,
}

/// Runs `bash` commands. [`ShellRunner`] is the real one; tests and, later,
/// other sandboxes can substitute their own.
pub trait CommandRunner: Send + Sync {
    /// Managed runners keep their existing confinement and command handling.
    fn run_structured<'a>(&'a self, req: RunRequest<'a>, _argv: Vec<String>) -> BoxFuture<'a, RunOutcome> {
        self.run(req)
    }
    fn run<'a>(&'a self, req: RunRequest<'a>) -> BoxFuture<'a, RunOutcome>;
}

/// The shell Node's `exec` uses: `%ComSpec%` (else `cmd.exe`) on Windows,
/// `/bin/sh` elsewhere.
pub fn shell() -> String {
    if cfg!(windows) { std::env::var("ComSpec").unwrap_or_else(|_| "cmd.exe".into()) } else { "/bin/sh".into() }
}

/// Runs commands in the platform shell.
pub struct ShellRunner;

impl CommandRunner for ShellRunner {
    fn run_structured<'a>(&'a self, req: RunRequest<'a>, argv: Vec<String>) -> BoxFuture<'a, RunOutcome> {
        Box::pin(run_process(req, Some(argv)))
    }
    fn run<'a>(&'a self, req: RunRequest<'a>) -> BoxFuture<'a, RunOutcome> {
        Box::pin(run_shell(req))
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Stream {
    Out,
    Err,
}

/// Keeps the head of a stream and counts all of it.
struct Capture {
    kept: Vec<u8>,
    total: usize,
    keep: usize,
}

impl Capture {
    fn new(limits: &BashLimits) -> Self {
        // A UTF-16 code unit takes at most three bytes of UTF-8 (a lone
        // invalid byte decodes to one unit), so this always fills the cap.
        // An output saved whole is kept whole, up to `maxBuffer`.
        let keep = if limits.save_full_output {
            limits.max_buffer
        } else {
            limits.output_cap.saturating_mul(4).max(16).min(limits.max_buffer)
        };
        Self { kept: Vec::new(), total: 0, keep }
    }

    fn push(&mut self, chunk: &[u8]) {
        let room = self.keep.saturating_sub(self.kept.len());
        self.kept.extend_from_slice(&chunk[..chunk.len().min(room)]);
        self.total += chunk.len();
    }

    fn text(&self) -> String {
        String::from_utf8_lossy(&self.kept).into_owned()
    }
}

/// Chunk-boundary-safe UTF-8 decoding for the live mirror, so a character
/// split across two reads is not shown as two replacement characters.
#[derive(Default)]
pub(crate) struct Utf8Carry {
    pending: Vec<u8>,
}

impl Utf8Carry {
    pub(crate) fn decode(&mut self, chunk: &[u8]) -> String {
        let mut bytes = std::mem::take(&mut self.pending);
        bytes.extend_from_slice(chunk);
        let mut out = String::with_capacity(bytes.len());
        let mut rest: &[u8] = &bytes;
        loop {
            match std::str::from_utf8(rest) {
                Ok(s) => {
                    out.push_str(s);
                    break;
                }
                Err(e) => {
                    let (valid, after) = rest.split_at(e.valid_up_to());
                    out.push_str(std::str::from_utf8(valid).unwrap_or_default());
                    match e.error_len() {
                        None => {
                            self.pending = after.to_vec();
                            break;
                        }
                        Some(n) => {
                            out.push('\u{FFFD}');
                            rest = &after[n..];
                        }
                    }
                }
            }
        }
        out
    }

    pub(crate) fn finish(&mut self) -> String {
        if self.pending.is_empty() {
            String::new()
        } else {
            String::from_utf8_lossy(&std::mem::take(&mut self.pending)).into_owned()
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kill {
    Timeout,
    Cancel,
    MaxBuffer(Stream),
}

/// How long a killed tree gets to let go of its pipes before we stop reading.
const KILL_GRACE: Duration = Duration::from_secs(5);

fn command(req: &RunRequest<'_>, shell: &str, argv: Option<&[String]>) -> tokio::process::Command {
    let mut cmd = crate::sandbox::os::shell_command(shell, req.confine);
    if let Some(args) = argv {
        cmd.args(args);
    }
    #[cfg(windows)]
    {
        // Node passes `/d /s /c "<command>"` verbatim (windowsVerbatimArguments).
        if argv.is_none() {
            cmd.raw_arg(format!("/d /s /c \"{}\"", req.command));
        }
        // CREATE_NO_WINDOW: the daemon has no console, and a flashing one per
        // command would be worse than Node's default.
        cmd.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    }
    #[cfg(unix)]
    {
        if argv.is_none() {
            cmd.arg("-c").arg(req.command);
        }
        // Its own group, so a timeout can signal everything it started.
        cmd.process_group(0);
    }
    cmd.current_dir(req.cwd).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    apply_env(&mut cmd, req.env);
    if let Some(chat) = req.owner.filter(|s| !s.is_empty()) {
        cmd.env(crate::owners::CHAT_ENV, chat);
    }
    cmd
}

/// The error code Node's `spawn` reports. libuv on Windows resolves the shell
/// against the working directory first, so any unusable directory is ENOENT;
/// on Unix the child's `chdir` says ENOENT or ENOTDIR.
pub(crate) fn spawn_code(cwd: &str, e: &std::io::Error) -> &'static str {
    let meta = std::fs::metadata(cwd);
    if cfg!(windows) {
        if !meta.as_ref().is_ok_and(|m| m.is_dir()) {
            return "ENOENT";
        }
    } else {
        match &meta {
            Err(_) => return "ENOENT",
            Ok(m) if !m.is_dir() => return "ENOTDIR",
            _ => {}
        }
    }
    crate::nodefs::code_name(e)
}

async fn run_shell(req: RunRequest<'_>) -> RunOutcome {
    run_process(req, None).await
}

async fn run_process(req: RunRequest<'_>, argv: Option<Vec<String>>) -> RunOutcome {
    let shell = argv.as_ref().map_or_else(shell, |args| args[0].clone());
    let mut child = match command(&req, &shell, argv.as_deref().map(|v| &v[1..])).spawn() {
        Ok(c) => c,
        Err(e) => {
            return RunOutcome {
                failure: Some(Failure::Error(format!("spawn {shell} {}", spawn_code(req.cwd, &e)))),
                ..Default::default()
            };
        }
    };
    let tree = tree::Tree::attach(&child);
    crate::owners::note_chat(child.id(), req.owner, None);

    let (tx, mut rx) = mpsc::channel::<(Stream, Vec<u8>)>(64);
    let mut readers = Vec::new();
    for (stream, pipe) in [
        (Stream::Out, child.stdout.take().map(|p| Box::new(p) as Box<dyn tokio::io::AsyncRead + Unpin + Send>)),
        (Stream::Err, child.stderr.take().map(|p| Box::new(p) as Box<dyn tokio::io::AsyncRead + Unpin + Send>)),
    ] {
        let Some(mut pipe) = pipe else { continue };
        let tx = tx.clone();
        readers.push(tokio::spawn(async move {
            let mut buf = vec![0u8; 64 * 1024];
            loop {
                match pipe.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if tx.send((stream, buf[..n].to_vec())).await.is_err() {
                            break;
                        }
                    }
                }
            }
        }));
    }
    drop(tx);

    let mut out = Capture::new(&req.limits);
    let mut err = Capture::new(&req.limits);
    let (mut out_carry, mut err_carry) = (Utf8Carry::default(), Utf8Carry::default());
    let mut exit: Option<Option<std::process::ExitStatus>> = None;
    let mut streams_open = true;
    let mut killed: Option<Kill> = None;
    let timeout = tokio::time::sleep(req.limits.timeout);
    tokio::pin!(timeout);
    let mut grace: Option<std::pin::Pin<Box<tokio::time::Sleep>>> = None;

    let kill = |why: Kill, killed: &mut Option<Kill>, grace: &mut Option<_>| {
        if killed.is_none() {
            *killed = Some(why);
            tree.kill();
            *grace = Some(Box::pin(tokio::time::sleep(KILL_GRACE)));
        }
    };

    loop {
        if exit.is_some() && !streams_open {
            break;
        }
        tokio::select! {
            msg = rx.recv(), if streams_open => match msg {
                None => streams_open = false,
                Some((stream, chunk)) => {
                    let (cap, carry) = match stream {
                        Stream::Out => (&mut out, &mut out_carry),
                        Stream::Err => (&mut err, &mut err_carry),
                    };
                    let text = carry.decode(&chunk);
                    if !text.is_empty() {
                        (req.on_output)(&text);
                    }
                    cap.push(&chunk);
                    if cap.total > req.limits.max_buffer {
                        kill(Kill::MaxBuffer(stream), &mut killed, &mut grace);
                    }
                }
            },
            status = child.wait(), if exit.is_none() => exit = Some(status.ok()),
            _ = &mut timeout, if killed.is_none() => kill(Kill::Timeout, &mut killed, &mut grace),
            _ = req.cancel.cancelled(), if killed.is_none() => kill(Kill::Cancel, &mut killed, &mut grace),
            _ = async { if let Some(g) = grace.as_mut() { g.await } }, if grace.is_some() => break,
        }
    }
    for r in readers {
        r.abort();
    }
    for carry in [&mut out_carry, &mut err_carry] {
        let rest = carry.finish();
        if !rest.is_empty() {
            (req.on_output)(&rest);
        }
    }

    let stdout = out.text();
    let stderr = err.text();
    let flat_exit = exit.flatten();
    let success = flat_exit.as_ref().is_some_and(|s| s.success());
    let exit_code = flat_exit.and_then(|s| s.code());
    let failure = match killed {
        Some(Kill::MaxBuffer(s)) => {
            let name = if s == Stream::Out { "stdout" } else { "stderr" };
            Some(Failure::Error(format!("{name} maxBuffer length exceeded")))
        }
        Some(Kill::Cancel) => Some(Failure::Cancelled),
        Some(Kill::Timeout) => Some(Failure::TimedOut),
        None if !success => Some(Failure::NonZeroExit),
        None => None,
    };
    RunOutcome { stdout, stderr, failure, exit_code }
}

/// Killing everything a command started.
#[cfg(windows)]
pub(crate) mod tree {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{AssignProcessToJobObject, CreateJobObjectW, TerminateJobObject};

    /// A job object holding the shell and, by inheritance, its descendants.
    /// Closing it does not kill them: a command may leave a server running,
    /// as it could under Node.
    pub struct Tree {
        job: HANDLE,
        pid: Option<u32>,
    }

    // SAFETY: a job handle is a kernel object handle, usable from any thread.
    unsafe impl Send for Tree {}
    unsafe impl Sync for Tree {}

    impl Tree {
        pub fn attach(child: &tokio::process::Child) -> Self {
            let pid = child.id();
            let Some(process) = child.raw_handle() else { return Self { job: std::ptr::null_mut(), pid } };
            // SAFETY: plain Win32 calls on handles we own or were given.
            unsafe {
                let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if job.is_null() {
                    return Self { job, pid };
                }
                if AssignProcessToJobObject(job, process as HANDLE) == 0 {
                    CloseHandle(job);
                    return Self { job: std::ptr::null_mut(), pid };
                }
                Self { job, pid }
            }
        }

        pub fn kill_owned_job(&self) -> bool {
            if self.job.is_null() {
                return false;
            }
            // SAFETY: this handle is the private job created for this command.
            unsafe { TerminateJobObject(self.job, 1) != 0 }
        }

        pub fn kill(&self) {
            if !self.job.is_null() {
                // SAFETY: the handle is open until drop.
                unsafe {
                    TerminateJobObject(self.job, 1);
                }
            } else if let Some(pid) = self.pid {
                // No job (assignment can fail inside some sandboxes): fall
                // back to taskkill's tree kill.
                let _ = std::process::Command::new("taskkill")
                    .args(["/T", "/F", "/PID", &pid.to_string()])
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .status();
            }
        }
    }

    impl Drop for Tree {
        fn drop(&mut self) {
            if !self.job.is_null() {
                // SAFETY: closing the handle we created, once.
                unsafe {
                    CloseHandle(self.job);
                }
            }
        }
    }
}

#[cfg(unix)]
pub(crate) mod tree {
    /// The command's process group (the shell leads it).
    pub struct Tree {
        pgid: Option<i32>,
    }

    impl Tree {
        pub fn attach(child: &tokio::process::Child) -> Self {
            Self { pgid: child.id().and_then(|p| i32::try_from(p).ok()) }
        }

        /// SIGTERM, as Node sends, to the whole group, then SIGKILL for
        /// anything still there a moment later.
        pub fn kill(&self) {
            let Some(pgid) = self.pgid else { return };
            // SAFETY: kill(2) with a negative pid signals a process group.
            unsafe {
                libc::kill(-pgid, libc::SIGTERM);
            }
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(1500));
                // SAFETY: as above; a group that is gone yields ESRCH.
                unsafe {
                    libc::kill(-pgid, libc::SIGKILL);
                }
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_commands_never_run_a_program_from_the_current_folder() {
        let env = platform_env(true);
        // NoDefaultCurrentDirectoryInExePath is always first.
        assert_eq!(env[0], ("NoDefaultCurrentDirectoryInExePath".to_string(), Some("1".to_string())));
        assert!(platform_env(false).is_empty());
    }

    #[test]
    fn clean_path_entries_removes_stray_quotes() {
        // A trailing quote on one entry does not bleed into adjacent entries.
        assert_eq!(
            clean_path_entries(r#"C:\Windows\system32";"C:\Program Files\Tailscale""#),
            r"C:\Windows\system32;C:\Program Files\Tailscale"
        );
    }

    #[test]
    fn clean_path_entries_handles_common_cases() {
        // Clean path: no change.
        assert_eq!(clean_path_entries(r"C:\foo;C:\bar"), r"C:\foo;C:\bar");
        // All entries quoted (wrapping quotes as some installers produce).
        assert_eq!(clean_path_entries(r#""C:\foo";"C:\bar""#), r"C:\foo;C:\bar");
        // Empty segments from doubled semicolons are dropped.
        assert_eq!(clean_path_entries(r"C:\foo;;C:\bar"), r"C:\foo;C:\bar");
        // Trailing semicolon is dropped.
        assert_eq!(clean_path_entries(r"C:\foo;C:\bar;"), r"C:\foo;C:\bar");
        // Empty string gives empty string.
        assert_eq!(clean_path_entries(""), "");
    }

    #[test]
    fn git_usr_bin_is_found_from_the_git_on_path() {
        let root = std::path::PathBuf::from("G");
        let usr_bin = root.join("usr").join("bin");
        let files = [
            root.join("cmd").join("git.exe"),
            root.join("mingw64").join("bin").join("git.exe"),
            usr_bin.join("head.exe"),
        ];
        let is_file = |p: &std::path::Path| files.iter().any(|f| f == p);
        let entry = |p: std::path::PathBuf| p.to_string_lossy().into_owned();
        // `<git>\cmd`, `<git>\mingw64\bin`, and a quoted entry after an unrelated one.
        assert_eq!(git_usr_bin(&entry(root.join("cmd")), is_file), Some(usr_bin.clone()));
        assert_eq!(git_usr_bin(&entry(root.join("mingw64").join("bin")), is_file), Some(usr_bin.clone()));
        let path = format!("elsewhere;\"{}\"", entry(root.join("cmd")));
        assert_eq!(git_usr_bin(&path, is_file), Some(usr_bin));
        // No git on PATH, or a git without usr\bin (MinGit).
        assert_eq!(git_usr_bin("elsewhere;other", is_file), None);
        assert_eq!(git_usr_bin(&entry(root.join("cmd")), |p| p.ends_with("git.exe")), None);
    }

    #[test]
    fn the_helpers_go_at_the_end_of_path_once() {
        assert_eq!(
            append_path_entry(r"C:\Windows\system32;C:\x", r"C:\Git\usr\bin"),
            r"C:\Windows\system32;C:\x;C:\Git\usr\bin"
        );
        assert_eq!(append_path_entry(r"C:\git\USR\bin\;C:\x", r"C:\Git\usr\bin"), r"C:\git\USR\bin\;C:\x");
        assert_eq!(append_path_entry("", r"C:\Git\usr\bin"), r"C:\Git\usr\bin");
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn the_variable_reaches_the_command() {
        let cancel = Cancel::new();
        let cwd = std::env::temp_dir().to_string_lossy().into_owned();
        let out = run_shell(RunRequest {
            command: "echo %NoDefaultCurrentDirectoryInExePath%",
            cwd: &cwd,
            limits: BashLimits::default(),
            cancel: &cancel,
            on_output: &|_| {},
            env: &[],
            owner: None,
            confine: None,
        })
        .await;
        assert_eq!(out.stdout.trim(), "1");
    }

    #[tokio::test]
    async fn native_argv_preserves_query() {
        let cancel = Cancel::new();
        let cwd = std::env::temp_dir().to_string_lossy().into_owned();
        let out = ShellRunner
            .run_structured(
                RunRequest {
                    command: "git -c test.query=one&two config test.query",
                    cwd: &cwd,
                    limits: BashLimits::default(),
                    cancel: &cancel,
                    on_output: &|_| {},
                    env: &[],
                    owner: None,
                    confine: None,
                },
                ["git", "-c", "test.query=one&two", "config", "test.query"].into_iter().map(String::from).collect(),
            )
            .await;
        assert_eq!(out.stdout.trim(), "one&two", "{}", out.stderr);
    }

    #[test]
    fn keeps_split_characters_whole() {
        let mut c = Utf8Carry::default();
        let snowman = "\u{2603}".as_bytes();
        assert_eq!(c.decode(&snowman[..1]), "");
        assert_eq!(c.decode(&snowman[1..]), "\u{2603}");
        assert_eq!(c.decode(b"a\xffb"), "a\u{FFFD}b");
        assert_eq!(c.decode(&snowman[..2]), "");
        assert_eq!(c.finish(), "\u{FFFD}");
    }

    #[test]
    fn capture_keeps_enough_for_the_cap() {
        let limits = BashLimits { output_cap: 10, ..Default::default() };
        let mut c = Capture::new(&limits);
        c.push(&[b'x'; 100]);
        assert_eq!((c.kept.len(), c.total), (40, 100));
    }
}
