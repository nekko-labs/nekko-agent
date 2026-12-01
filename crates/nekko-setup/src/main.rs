//! nekko-setup: the one-click installer card.
//!
//! ```text
//! nekko-setup                          Windows: install the NSIS installer this .exe carries
//!                                      macOS: install the app beside this one on the disk image
//! nekko-setup --appimage <file>        Linux: move the AppImage into place and add it to the app menu
//! nekko-setup --headless [--open]      the same, with no window: progress on stdout (CI, no display)
//! nekko-setup --from <setup.exe>       Windows: install from another setup file (testing)
//! nekko-setup --source <app> --dest <dir>
//!                                      macOS: copy a given app into a given folder (testing)
//! nekko-setup pack --installer <exe> --version <v> --installed-bytes <n> --out <file> [--stub <exe>]
//!                                      build NekkoAgent-Setup.exe from this binary and the NSIS installer
//! nekko-setup inspect <setup.exe>      print what a setup file carries, as JSON
//! nekko-setup snapshot <dir>           render every card state to PNG
//! ```

#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg(unix)]
mod copy;
mod install;
mod log;
mod payload;
mod scene;
mod ui;

#[cfg(all(unix, not(target_os = "macos")))]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

use std::path::PathBuf;
use std::process::ExitCode;

use install::{Installer, Msg, Sink};
use ui::Texts;

struct Args {
    rest: Vec<String>,
}

impl Args {
    fn flag(&mut self, name: &str) -> bool {
        let before = self.rest.len();
        self.rest.retain(|a| a != name);
        before != self.rest.len()
    }

    fn value(&mut self, name: &str) -> Option<String> {
        let i = self.rest.iter().position(|a| a == name)?;
        let value = self.rest.get(i + 1).cloned();
        self.rest.drain(i..(i + 2).min(self.rest.len()));
        value
    }
}

fn main() -> ExitCode {
    let mut args = Args { rest: std::env::args().skip(1).collect() };
    if args.rest.first().map(String::as_str) == Some("pack") {
        args.rest.remove(0);
        return match pack(&mut args) {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("nekko-setup pack: {err:#}");
                ExitCode::FAILURE
            }
        };
    }
    if args.rest.first().map(String::as_str) == Some("inspect") {
        // What a setup file carries, without installing it (CI checks this).
        let path = PathBuf::from(args.rest.get(1).cloned().unwrap_or_default());
        return match std::fs::File::open(&path).map_err(anyhow::Error::from).and_then(|mut f| payload::locate(&mut f)) {
            Ok(Some(at)) => {
                println!("{}", serde_json::json!({ "offset": at.offset, "len": at.len, "manifest": at.manifest }));
                ExitCode::SUCCESS
            }
            Ok(None) => {
                eprintln!("{} carries no installer", path.display());
                ExitCode::FAILURE
            }
            Err(err) => {
                eprintln!("nekko-setup inspect: {err:#}");
                ExitCode::FAILURE
            }
        };
    }
    if args.rest.first().map(String::as_str) == Some("snapshot") {
        let dir = PathBuf::from(args.rest.get(1).cloned().unwrap_or_else(|| ".".into()));
        return match snapshot(&dir) {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("nekko-setup snapshot: {err:#}");
                ExitCode::FAILURE
            }
        };
    }
    let headless = args.flag("--headless");
    let open_after = args.flag("--open");
    log::write(&format!("nekko-setup {} starting", env!("CARGO_PKG_VERSION")));
    let (installer, texts) = match platform(&mut args) {
        Ok(v) => v,
        Err(err) => {
            log::write(&format!("cannot start: {err:#}"));
            eprintln!("nekko-setup: {err:#}");
            return ExitCode::FAILURE;
        }
    };
    if headless {
        return headless_run(installer, open_after);
    }
    match ui::run(installer, texts.clone()) {
        Ok(true) => ExitCode::SUCCESS,
        // No display to draw on: install anyway, and open the app as the button would.
        Ok(false) => match platform(&mut args) {
            Ok((installer, _)) => headless_run(installer, true),
            Err(_) => ExitCode::FAILURE,
        },
        Err(err) => {
            log::write(&format!("window failed: {err:#}"));
            match platform(&mut args) {
                Ok((installer, _)) => headless_run(installer, true),
                Err(_) => ExitCode::FAILURE,
            }
        }
    }
}

#[allow(unused_variables, unreachable_code)]
fn platform(args: &mut Args) -> anyhow::Result<(Box<dyn Installer>, Texts)> {
    #[cfg(windows)]
    {
        let setup = match args.value("--from") {
            Some(p) => PathBuf::from(p),
            None => std::env::current_exe()?,
        };
        return Ok((Box::new(windows::Windows::new(setup)?), windows::texts()));
    }
    #[cfg(target_os = "macos")]
    {
        let source = args.value("--source").map(PathBuf::from);
        let dest = args.value("--dest").map(PathBuf::from);
        return Ok((Box::new(macos::Mac::new(source, dest)?), macos::texts()));
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let appimage =
            args.value("--appimage").map(PathBuf::from).or_else(|| std::env::var_os("APPIMAGE").map(PathBuf::from));
        let Some(appimage) = appimage else { anyhow::bail!("pass --appimage <file>") };
        let dest = args.value("--dest").map(PathBuf::from);
        return Ok((Box::new(linux::Linux::new(appimage, dest)?), linux::texts()));
    }
    anyhow::bail!("this platform has no installer")
}

#[derive(Clone)]
struct Printer(std::sync::mpsc::Sender<Msg>);

impl Sink for Printer {
    fn send(&self, msg: Msg) {
        let _ = self.0.send(msg);
    }
}

/// Installs with no window, printing each step: CI, and a machine with no display.
fn headless_run(installer: Box<dyn Installer>, open_after: bool) -> ExitCode {
    use install::{Cmd, Step};
    let (tx, rx) = std::sync::mpsc::channel();
    let (cmd, worker) = install::spawn_worker(installer, Printer(tx));
    let mut last = -1i32;
    let code = loop {
        match rx.recv() {
            Ok(Msg::Progress(f, step)) => {
                let pct = (f * 100.0) as i32;
                if pct / 5 != last / 5 {
                    last = pct;
                    let step = match step {
                        Step::Preparing => "preparing",
                        Step::Copying => "copying",
                        Step::Finishing => "finishing",
                    };
                    println!("{pct:>3}% {step}");
                }
            }
            Ok(Msg::NeedsClose) => {
                println!("Nekko Agent is open: closing it to continue");
                let _ = cmd.send(Cmd::CloseAndContinue);
            }
            Ok(Msg::Done) => {
                println!("100% done");
                let _ = cmd.send(if open_after { Cmd::Open } else { Cmd::Quit });
                break ExitCode::SUCCESS;
            }
            Ok(Msg::Failed(f)) => {
                eprintln!("failed: {} {}\n{}", f.summary, f.hint, f.detail);
                let _ = cmd.send(Cmd::Quit);
                break ExitCode::FAILURE;
            }
            Err(_) => break ExitCode::FAILURE,
        }
    };
    let _ = worker.join();
    code
}

/// Renders every card state to PNG at 2x, for reviewing against the design
/// (`nekko-setup snapshot <dir>`).
fn snapshot(dir: &std::path::Path) -> anyhow::Result<()> {
    use scene::{Action, Chrome, Frame, Scene, Sub};
    std::fs::create_dir_all(dir)?;
    let base =
        Frame { hover: None, pressed: None, progress: None, action: None, reveal: 0.0, check: 0.0, dimmed: false };
    let ready = Action { button: "Open".into(), sub: Sub::Plain(ui::READY.into()) };
    let states: Vec<(&str, Chrome, Frame)> = vec![
        (
            "01-installing-windows",
            Chrome::Windows,
            Frame { progress: Some((0.64, "Copying files… 64%".into())), ..base.clone() },
        ),
        (
            "02-ready-windows",
            Chrome::Windows,
            Frame { action: Some(ready.clone()), reveal: 1.0, check: 1.0, ..base.clone() },
        ),
        (
            "03-already-open-windows",
            Chrome::Windows,
            Frame {
                action: Some(Action {
                    button: "Close and update".into(),
                    sub: Sub::Plain(
                        "Nekko Agent is open. Your chats are saved; it closes for a moment to update to 0.11.1000."
                            .into(),
                    ),
                }),
                reveal: 1.0,
                ..base.clone()
            },
        ),
        (
            "04-failed-windows",
            Chrome::Windows,
            Frame {
                action: Some(Action {
                    button: "Try again".into(),
                    sub: Sub::Error {
                        summary: "Not enough space on C:.".into(),
                        hint: "Free up 600 MB and try again.".into(),
                        link: "Open log".into(),
                    },
                }),
                reveal: 1.0,
                dimmed: true,
                ..base.clone()
            },
        ),
        (
            "06-installing-mac",
            Chrome::Mac,
            Frame { progress: Some((0.58, "Copying to Applications… 58%".into())), ..base.clone() },
        ),
        ("07-ready-mac", Chrome::Mac, Frame { action: Some(ready.clone()), reveal: 1.0, check: 1.0, ..base.clone() }),
        (
            "08-installing-linux",
            Chrome::Linux,
            Frame { progress: Some((0.82, "Adding to your apps… 82%".into())), ..base.clone() },
        ),
        ("09-ready-linux", Chrome::Linux, Frame { action: Some(ready), reveal: 1.0, check: 1.0, ..base }),
    ];
    for (name, chrome, frame) in states {
        let scene = Scene::new(chrome);
        let mut pixmap = scene.render_static(2.0, frame.dimmed);
        scene.render_frame(&frame, 2.0, &mut pixmap);
        let path = dir.join(format!("{name}.png"));
        pixmap.save_png(&path)?;
        println!("{}", path.display());
    }
    Ok(())
}

fn pack(args: &mut Args) -> anyhow::Result<()> {
    use anyhow::Context;
    let installer = PathBuf::from(args.value("--installer").context("--installer <NekkoAgent-x.exe>")?);
    let version = args.value("--version").context("--version <x.y.z>")?;
    let installed_bytes: u64 = args
        .value("--installed-bytes")
        .context("--installed-bytes <n>")?
        .parse()
        .context("--installed-bytes is a number")?;
    let out = PathBuf::from(args.value("--out").context("--out <file>")?);
    let stub = match args.value("--stub") {
        Some(p) => PathBuf::from(p),
        None => std::env::current_exe()?,
    };
    let installer_name = installer.file_name().context("--installer names a file")?.to_string_lossy().into_owned();
    payload::pack(&stub, &installer, &payload::Manifest { version, installer_name, installed_bytes }, &out)?;
    println!("wrote {}", out.display());
    Ok(())
}
