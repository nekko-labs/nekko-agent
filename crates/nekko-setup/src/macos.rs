//! macOS: "Install Nekko Agent.app" on the disk image copies the real app,
//! which sits in the image's `install` folder, into Applications (design 05
//! to 07), ejects the image when the card closes, and opens the app.
//!
//! The copy carries no quarantine flag: Gatekeeper already checked this
//! notarized installer when it opened, so the app opens without asking again.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use anyhow::Context;

use crate::copy;
use crate::install::{Failure, Installer, Progress, Step};
use crate::ui::Texts;

const APP: &str = "Nekko Agent.app";
/// The bundle's name before 0.10 gave it its space; an old copy is replaced.
const LEGACY_APP: &str = "NekkoAgent.app";
const BUNDLE_ID: &str = "dev.nekkolabs.nekkoagent";
/// The app's main executable and every helper and daemon inside the bundle.
const RUNNING: &str = r"/Nekko ?Agent\.app/Contents/";

pub fn texts() -> Texts {
    Texts { preparing: "Getting ready…", copying: "Copying to Applications… {n}%", finishing: "Finishing up…" }
}

pub struct Mac {
    source: PathBuf,
    folder: PathBuf,
    volume: Option<PathBuf>,
    version: String,
}

impl Mac {
    pub fn new(source: Option<PathBuf>, folder: Option<PathBuf>) -> anyhow::Result<Self> {
        let source = match source {
            Some(s) => s,
            None => find_source().context("Nekko Agent.app was not found beside the installer. Open the installer from the Nekko Agent disk image.")?,
        };
        let volume = source.ancestors().find(|p| p.parent() == Some(Path::new("/Volumes"))).map(Path::to_path_buf);
        let folder = folder.unwrap_or_else(applications_folder);
        let version = bundle_version(&source).unwrap_or_default();
        Ok(Self { source, folder, volume, version })
    }

    fn target(&self) -> PathBuf {
        self.folder.join(APP)
    }
}

impl Installer for Mac {
    fn version(&self) -> String {
        self.version.clone()
    }

    fn running(&self) -> bool {
        Command::new("/usr/bin/pgrep").args(["-f", RUNNING]).output().map(|o| o.status.success()).unwrap_or(false)
    }

    fn close_running(&self) -> anyhow::Result<()> {
        // Ask the app to quit the way the Dock does, then end what is left.
        let _ = Command::new("/usr/bin/osascript")
            .args(["-e", &format!("tell application id \"{BUNDLE_ID}\" to quit")])
            .output();
        let deadline = Instant::now() + Duration::from_secs(8);
        while Instant::now() < deadline && self.running() {
            std::thread::sleep(Duration::from_millis(250));
        }
        if self.running() {
            let _ = Command::new("/usr/bin/pkill").args(["-f", RUNNING]).status();
            std::thread::sleep(Duration::from_secs(1));
        }
        if self.running() {
            anyhow::bail!("Nekko Agent is still running");
        }
        Ok(())
    }

    fn install(&mut self, progress: Progress) -> Result<(), Failure> {
        progress(0.0, Step::Preparing);
        let total = copy::tree_size(&self.source).max(1);
        if let Some(free) = copy::free_space(&self.folder)
            && free < total + (64 << 20)
        {
            let short_mb = (total + (64 << 20) - free).div_ceil(1 << 20).div_ceil(50) * 50;
            return Err(Failure::new(
                "Not enough space on this Mac.",
                format!("Free up {short_mb} MB and try again."),
                format!("{free} bytes free in {}, {total} needed", self.folder.display()),
            ));
        }
        std::fs::create_dir_all(&self.folder)
            .map_err(|e| Failure::unexpected(&anyhow::Error::new(e).context("making the Applications folder")))?;

        let pid = std::process::id();
        let staging = self.folder.join(format!(".{APP}.installing-{pid}"));
        copy::remove(&staging);
        let mut done = 0;
        let copied = copy::copy_tree(&self.source, &staging, &mut done, &|d| {
            progress(0.02 + 0.93 * (d as f32 / total as f32), Step::Copying)
        });
        if let Err(err) = copied {
            copy::remove(&staging);
            return Err(Failure::unexpected(&err));
        }

        progress(0.96, Step::Finishing);
        // The user chose to install this copy: no "downloaded from the Internet" prompt on first open.
        let _ = Command::new("/usr/bin/xattr").args(["-dr", "com.apple.quarantine"]).arg(&staging).status();

        let target = self.target();
        let old = self.folder.join(format!(".{APP}.old-{pid}"));
        if target.exists() {
            std::fs::rename(&target, &old)
                .map_err(|e| Failure::unexpected(&anyhow::Error::new(e).context("moving the old copy aside")))?;
        }
        if let Err(e) = std::fs::rename(&staging, &target) {
            let _ = std::fs::rename(&old, &target);
            copy::remove(&staging);
            return Err(Failure::unexpected(&anyhow::Error::new(e).context("putting the app in place")));
        }
        copy::remove(&old);
        let legacy = self.folder.join(LEGACY_APP);
        if legacy.exists() && legacy != target {
            copy::remove(&legacy);
        }
        // Finder and Launchpad pick the new copy up straight away.
        let _ = Command::new("/usr/bin/touch").arg(&target).status();
        crate::log::write(&format!("installed {}", target.display()));
        progress(1.0, Step::Finishing);
        Ok(())
    }

    fn open(&self) -> anyhow::Result<()> {
        Command::new("/usr/bin/open").arg(self.target()).status().context("opening Nekko Agent")?;
        Ok(())
    }

    fn cleanup(&self) {
        // This binary runs from the image, so eject it once we have exited.
        if let Some(volume) = &self.volume {
            let _ = Command::new("/bin/sh")
                .args([
                    "-c",
                    "sleep 2; /usr/bin/hdiutil detach -quiet \"$0\" || /usr/bin/hdiutil detach -force -quiet \"$0\"",
                ])
                .arg(volume)
                .spawn();
        }
    }
}

/// /Applications when this account can write there, else ~/Applications.
fn applications_folder() -> PathBuf {
    let system = PathBuf::from("/Applications");
    let probe = system.join(format!(".nekko-setup-probe-{}", std::process::id()));
    if std::fs::write(&probe, b"").is_ok() {
        let _ = std::fs::remove_file(&probe);
        return system;
    }
    std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Applications")).unwrap_or(system)
}

/// The app in the disk image's `install` folder, beside "Install Nekko Agent.app".
fn find_source() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    // .../Install Nekko Agent.app/Contents/MacOS/nekko-setup
    let bundle = exe.ancestors().nth(3)?;
    let beside = bundle.parent()?.join("install").join(APP);
    if beside.is_dir() {
        return Some(beside);
    }
    // Opened from a quarantined image, macOS may run the installer from a
    // randomized read-only copy (App Translocation) with nothing beside it.
    // The image itself is still mounted under /Volumes.
    let mut found: Vec<PathBuf> = std::fs::read_dir("/Volumes")
        .ok()?
        .flatten()
        .map(|e| e.path().join("install").join(APP))
        .filter(|p| p.is_dir())
        .collect();
    found.sort_by_key(|p| !p.to_string_lossy().contains("/Volumes/Nekko Agent"));
    found.into_iter().next()
}

fn bundle_version(app: &Path) -> Option<String> {
    let plist = std::fs::read_to_string(app.join("Contents/Info.plist")).ok()?;
    let after = plist.split("<key>CFBundleShortVersionString</key>").nth(1)?;
    let start = after.find("<string>")? + "<string>".len();
    let end = after[start..].find("</string>")? + start;
    Some(after[start..end].trim().to_string())
}
