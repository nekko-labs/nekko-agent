//! What every platform's installer does, and the worker thread that runs it.
//!
//! The card (ui.rs) only ever sees [`Msg`]s: a platform backend reports
//! progress through [`Progress`], and the worker turns the outcome into
//! `Done`, `Failed` or `NeedsClose`.

use std::sync::mpsc;
use std::thread;

/// The three phrases that walk the bar (design 01): getting ready, the copy
/// that carries the percentage, and the last step after the files are in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    Preparing,
    Copying,
    Finishing,
}

/// A failure in words a person can act on, plus the detail for a bug report.
#[derive(Clone, Debug)]
pub struct Failure {
    /// One sentence, shown in red (design 04): "Not enough space on C:."
    pub summary: String,
    /// What to do about it, shown after the summary.
    pub hint: String,
    /// Everything else, written to the log the "Open log" link opens.
    pub detail: String,
}

impl Failure {
    pub fn new(summary: impl Into<String>, hint: impl Into<String>, detail: impl Into<String>) -> Self {
        Self { summary: summary.into(), hint: hint.into(), detail: detail.into() }
    }

    /// An unexpected error: the generic sentence, and the error chain as detail.
    pub fn unexpected(err: &anyhow::Error) -> Self {
        Self::new(
            "Nekko Agent could not be installed.",
            "Try again, or download it again from nekkoagent.com.",
            format!("{err:#}"),
        )
    }
}

impl From<anyhow::Error> for Failure {
    fn from(err: anyhow::Error) -> Self {
        Self::unexpected(&err)
    }
}

pub type Progress<'a> = &'a dyn Fn(f32, Step);

/// One platform's install. `install` runs on the worker thread and blocks.
pub trait Installer: Send + 'static {
    /// The version being installed, for the already-open sentence.
    fn version(&self) -> String;
    /// Whether a copy of Nekko Agent is open now and has to close first (design 03).
    fn running(&self) -> bool;
    /// Close the open copy: politely first, then for real.
    fn close_running(&self) -> anyhow::Result<()>;
    /// Install, reporting progress as a fraction from 0 to 1.
    fn install(&mut self, progress: Progress) -> Result<(), Failure>;
    /// Start the installed app. Called once, from the Open button.
    fn open(&self) -> anyhow::Result<()>;
    /// Last chance to tidy up (temporary files, ejecting the disk image).
    fn cleanup(&self) {}
}

#[derive(Clone, Debug)]
pub enum Msg {
    Progress(f32, Step),
    /// A copy is open: wait for the person to press "Close and update".
    NeedsClose,
    Done,
    /// The app is starting: the card can go.
    Opened,
    Failed(Failure),
}

/// Something that takes worker messages: the UI's event loop proxy, or a
/// printer in headless mode.
pub trait Sink: Send + Clone + 'static {
    fn send(&self, msg: Msg);
}

/// Commands from the card back to the worker.
pub enum Cmd {
    CloseAndContinue,
    Retry,
    Open,
    Quit,
}

/// Runs the installer on its own thread for as long as the card is open:
/// installs, waits for Retry after a failure, and opens the app on request.
/// `Open` is answered with `Opened`, or with `Failed` when the app did not start;
/// Retry then tries to open it again rather than installing twice.
/// Join the handle after `Opened` or `Quit` once the install is over, so the
/// cleanup runs before the process exits.
pub fn spawn_worker<S: Sink>(
    mut installer: Box<dyn Installer>,
    sink: S,
) -> (mpsc::Sender<Cmd>, thread::JoinHandle<()>) {
    let (tx, rx) = mpsc::channel::<Cmd>();
    let handle = thread::spawn(move || {
        let mut attempt = true;
        let mut installed = false;
        loop {
            if attempt {
                attempt = false;
                if installer.running() {
                    sink.send(Msg::NeedsClose);
                    match rx.recv() {
                        Ok(Cmd::CloseAndContinue) => {
                            if let Err(err) = installer.close_running() {
                                sink.send(Msg::Failed(Failure::new(
                                    "Nekko Agent did not close.",
                                    "Quit it yourself, then try again.",
                                    format!("{err:#}"),
                                )));
                                continue;
                            }
                        }
                        Ok(Cmd::Quit) | Err(_) => break,
                        Ok(_) => continue,
                    }
                }
                let progress_sink = sink.clone();
                let progress = move |f: f32, step: Step| progress_sink.send(Msg::Progress(f.clamp(0.0, 1.0), step));
                match installer.install(&progress) {
                    Ok(()) => {
                        installed = true;
                        sink.send(Msg::Done);
                    }
                    Err(failure) => {
                        crate::log::write(&format!("install failed: {}\n{}", failure.summary, failure.detail));
                        sink.send(Msg::Failed(failure));
                    }
                }
            }
            match rx.recv() {
                Ok(Cmd::Retry) if !installed => attempt = true,
                Ok(Cmd::Open | Cmd::Retry) => match installer.open() {
                    Ok(()) => {
                        sink.send(Msg::Opened);
                        break;
                    }
                    Err(err) => {
                        crate::log::write(&format!("open failed: {err:#}"));
                        sink.send(Msg::Failed(Failure::new(
                            "Nekko Agent is installed but did not open.",
                            "Try again, or open it from your apps.",
                            format!("{err:#}"),
                        )));
                    }
                },
                Ok(Cmd::CloseAndContinue) => attempt = true,
                Ok(Cmd::Quit) | Err(_) => break,
            }
        }
        installer.cleanup();
    });
    (tx, handle)
}

/// Run the launcher and report a rejected launch as an error, not a successful spawn.
#[cfg(any(target_os = "macos", test))]
pub fn run_open_command(command: &mut std::process::Command) -> anyhow::Result<()> {
    use anyhow::Context;

    let status = command.status().context("opening Nekko Agent")?;
    anyhow::ensure!(status.success(), "opening Nekko Agent: launcher returned {status}");
    Ok(())
}

/// The app's executable, from the icon path in its Windows uninstall entry.
///
/// electron-builder writes `<folder>\\<app>.exe,0` there, or
/// `<folder>\\uninstallerIcon.ico` when the build sets an uninstaller icon, as
/// ours does. Either way the app sits in that folder, so only the folder is used.
#[cfg(any(windows, test))]
pub fn exe_beside_icon(icon: &str, exe: &str) -> Option<String> {
    let (folder, _) = icon.trim().trim_matches('"').rsplit_once('\\')?;
    Some(format!("{folder}\\{exe}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[test]
    fn the_app_is_found_beside_its_uninstall_icon() {
        let app = Some(r"C:\Users\a b\Programs\@nekko-agentdesktop\NekkoAgent.exe".to_string());
        for icon in [
            r"C:\Users\a b\Programs\@nekko-agentdesktop\uninstallerIcon.ico",
            r"C:\Users\a b\Programs\@nekko-agentdesktop\NekkoAgent.exe,0",
            r#""C:\Users\a b\Programs\@nekko-agentdesktop\NekkoAgent.exe",0"#,
        ] {
            assert_eq!(exe_beside_icon(icon, "NekkoAgent.exe"), app, "{icon}");
        }
        assert_eq!(exe_beside_icon("NekkoAgent.exe", "NekkoAgent.exe"), None);
    }

    /// Installs at once; `open` fails as many times as `failures` says.
    struct Fake {
        failures: usize,
        calls: Arc<Mutex<Vec<&'static str>>>,
    }

    impl Installer for Fake {
        fn version(&self) -> String {
            "1.0.0".into()
        }
        fn running(&self) -> bool {
            false
        }
        fn close_running(&self) -> anyhow::Result<()> {
            Ok(())
        }
        fn install(&mut self, _: Progress) -> Result<(), Failure> {
            self.calls.lock().unwrap().push("install");
            Ok(())
        }
        fn open(&self) -> anyhow::Result<()> {
            let opened = {
                let mut calls = self.calls.lock().unwrap();
                calls.push("open");
                calls.iter().filter(|c| **c == "open").count()
            };
            let code = if opened <= self.failures { "42" } else { "0" };
            #[cfg(windows)]
            return run_open_command(std::process::Command::new("cmd.exe").args(["/D", "/C", "exit", code]));
            #[cfg(not(windows))]
            run_open_command(std::process::Command::new("/bin/sh").args(["-c", &format!("exit {code}")]))
        }
    }

    #[derive(Clone)]
    struct Channel(mpsc::Sender<Msg>);

    impl Sink for Channel {
        fn send(&self, msg: Msg) {
            let _ = self.0.send(msg);
        }
    }

    #[test]
    fn an_app_that_does_not_open_is_reported_and_retried_without_installing_again() {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let (tx, rx) = mpsc::channel();
        let (cmd, worker) = spawn_worker(Box::new(Fake { failures: 1, calls: calls.clone() }), Channel(tx));
        assert!(matches!(rx.recv(), Ok(Msg::Done)));
        cmd.send(Cmd::Open).unwrap();
        let Ok(Msg::Failed(failure)) = rx.recv() else { panic!("a failed open says so") };
        assert!(failure.summary.contains("did not open"), "{}", failure.summary);
        assert!(failure.detail.contains("42"), "{}", failure.detail);
        cmd.send(Cmd::Retry).unwrap();
        assert!(matches!(rx.recv(), Ok(Msg::Opened)));
        worker.join().unwrap();
        assert_eq!(*calls.lock().unwrap(), ["install", "open", "open"]);
    }

    #[test]
    fn headless_open_returns_failure_when_the_launcher_exits_nonzero() {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let installer = Box::new(Fake { failures: 1, calls: calls.clone() });
        assert_eq!(crate::headless_run(installer, true), std::process::ExitCode::FAILURE);
        assert_eq!(*calls.lock().unwrap(), ["install", "open"]);
    }
}
