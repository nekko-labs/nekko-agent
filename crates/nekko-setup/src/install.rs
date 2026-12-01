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
/// Join the handle after `Open` or `Quit` once the install is over, so the app
/// starts and the cleanup runs before the process exits.
pub fn spawn_worker<S: Sink>(
    mut installer: Box<dyn Installer>,
    sink: S,
) -> (mpsc::Sender<Cmd>, thread::JoinHandle<()>) {
    let (tx, rx) = mpsc::channel::<Cmd>();
    let handle = thread::spawn(move || {
        let mut attempt = true;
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
                    Ok(()) => sink.send(Msg::Done),
                    Err(failure) => {
                        crate::log::write(&format!("install failed: {}\n{}", failure.summary, failure.detail));
                        sink.send(Msg::Failed(failure));
                    }
                }
            }
            match rx.recv() {
                Ok(Cmd::Retry) => attempt = true,
                Ok(Cmd::Open) => {
                    if let Err(err) = installer.open() {
                        crate::log::write(&format!("open failed: {err:#}"));
                    }
                    break;
                }
                Ok(Cmd::CloseAndContinue) => attempt = true,
                Ok(Cmd::Quit) | Err(_) => break,
            }
        }
        installer.cleanup();
    });
    (tx, handle)
}
