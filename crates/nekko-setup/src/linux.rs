//! Linux: the AppImage's first run from wherever it was downloaded (design 08
//! and 09). The app hands over to this card (apps/desktop/src/main/linuxSetup.ts),
//! which moves the AppImage to ~/.local/share/nekko-agent, adds the app menu
//! entry and its icon, and opens the installed copy. No sudo. The .deb is a
//! separate download that keeps the system's own installer.

use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;

use anyhow::Context;

use crate::copy;
use crate::install::{Failure, Installer, Progress, Step};
use crate::ui::Texts;

const FILE: &str = "NekkoAgent.AppImage";
const DESKTOP_FILE: &str = "nekko-agent.desktop";
const ICON: &[u8] = include_bytes!("../../../apps/desktop/build/icon.png");

pub fn texts() -> Texts {
    Texts {
        preparing: "Getting ready…", copying: "Adding to your apps… {n}%", finishing: "Adding to your app menu…"
    }
}

pub struct Linux {
    appimage: PathBuf,
    folder: PathBuf,
    data: PathBuf,
}

impl Linux {
    pub fn new(appimage: PathBuf, folder: Option<PathBuf>) -> anyhow::Result<Self> {
        anyhow::ensure!(appimage.is_file(), "{} is not a file", appimage.display());
        let data = data_home()?;
        let folder = folder.unwrap_or_else(|| data.join("nekko-agent"));
        Ok(Self { appimage, folder, data })
    }

    fn target(&self) -> PathBuf {
        self.folder.join(FILE)
    }

    fn write_menu_entry(&self) -> anyhow::Result<()> {
        let icons = self.data.join("icons/hicolor/512x512/apps");
        std::fs::create_dir_all(&icons)?;
        std::fs::write(icons.join("nekko-agent.png"), ICON)?;
        let apps = self.data.join("applications");
        std::fs::create_dir_all(&apps)?;
        std::fs::write(apps.join(DESKTOP_FILE), desktop_entry(&self.target()))?;
        // Menus and the nekko-agent:// links notice the entry without a log out.
        let _ = Command::new("update-desktop-database").arg(&apps).status();
        let _ = Command::new("xdg-mime").args(["default", DESKTOP_FILE, "x-scheme-handler/nekko-agent"]).status();
        Ok(())
    }
}

impl Installer for Linux {
    fn version(&self) -> String {
        String::new()
    }

    /// The app quit itself to start this card, and replacing an AppImage that
    /// is running is safe (the running one keeps the old file), so nothing
    /// ever needs closing here.
    fn running(&self) -> bool {
        false
    }

    fn close_running(&self) -> anyhow::Result<()> {
        Ok(())
    }

    fn install(&mut self, progress: Progress) -> Result<(), Failure> {
        progress(0.0, Step::Preparing);
        std::fs::create_dir_all(&self.folder)
            .map_err(|e| Failure::unexpected(&anyhow::Error::new(e).context("making the app folder")))?;
        let total = std::fs::metadata(&self.appimage).map(|m| m.len()).unwrap_or(1).max(1);
        if let Some(free) = copy::free_space(&self.folder)
            && free < total + (64 << 20)
        {
            let short_mb = (total + (64 << 20) - free).div_ceil(1 << 20).div_ceil(50) * 50;
            return Err(Failure::new(
                "Not enough space in your home folder.",
                format!("Free up {short_mb} MB and try again."),
                format!("{free} bytes free in {}", self.folder.display()),
            ));
        }
        let target = self.target();
        let staging = self.folder.join(format!(".{FILE}.installing-{}", std::process::id()));
        let mut done = 0;
        let copied = copy::copy_file_chunked(&self.appimage, &staging, &mut done, &|d| {
            progress(0.02 + 0.88 * (d as f32 / total as f32), Step::Copying)
        });
        if let Err(err) = copied {
            copy::remove(&staging);
            return Err(Failure::unexpected(&err));
        }
        progress(0.92, Step::Finishing);
        let placed = std::fs::set_permissions(&staging, std::fs::Permissions::from_mode(0o755))
            .and_then(|()| std::fs::rename(&staging, &target));
        if let Err(e) = placed {
            copy::remove(&staging);
            return Err(Failure::unexpected(&anyhow::Error::new(e).context("putting the app in place")));
        }
        self.write_menu_entry().map_err(|e| Failure::unexpected(&e))?;
        // "Moves itself": the copy in Downloads would only be a second, stale app.
        if in_downloads(&self.appimage) && self.appimage != target {
            let _ = std::fs::remove_file(&self.appimage);
        }
        crate::log::write(&format!("installed {}", target.display()));
        progress(1.0, Step::Finishing);
        Ok(())
    }

    fn open(&self) -> anyhow::Result<()> {
        let mut cmd = Command::new(self.target());
        // We were started from inside the old AppImage; the new one sets its own.
        for var in ["APPIMAGE", "APPDIR", "ARGV0", "OWD"] {
            cmd.env_remove(var);
        }
        cmd.current_dir(std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/")));
        // Its own session, so it outlives this card.
        unsafe {
            cmd.pre_exec(|| {
                libc::setsid();
                Ok(())
            });
        }
        cmd.spawn().with_context(|| format!("starting {}", self.target().display()))?;
        Ok(())
    }

    /// The app started this card from a copy in the temporary folder
    /// (linuxSetup.ts); a running binary can be deleted on Linux.
    fn cleanup(&self) {
        if let Ok(exe) = std::env::current_exe()
            && let Some(dir) = exe.parent()
            && dir.starts_with(std::env::temp_dir())
            && dir.file_name().is_some_and(|n| n.to_string_lossy().starts_with("nekko-setup-"))
        {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}

fn data_home() -> anyhow::Result<PathBuf> {
    if let Some(dir) = std::env::var_os("XDG_DATA_HOME").filter(|d| !d.is_empty()) {
        return Ok(PathBuf::from(dir));
    }
    let home = std::env::var_os("HOME").context("HOME is not set")?;
    Ok(PathBuf::from(home).join(".local/share"))
}

fn in_downloads(path: &Path) -> bool {
    let Some(home) = std::env::var_os("HOME") else { return false };
    path.starts_with(PathBuf::from(home).join("Downloads"))
}

fn desktop_entry(exe: &Path) -> String {
    // Exec quoting per the Desktop Entry spec: quote the path, escape what the quotes don't cover.
    let quoted =
        exe.to_string_lossy().replace('\\', "\\\\").replace('"', "\\\"").replace('`', "\\`").replace('$', "\\$");
    format!(
        "[Desktop Entry]\nType=Application\nName=Nekko Agent\nComment=AI help on your computer\nExec=\"{quoted}\" %U\nIcon=nekko-agent\nTerminal=false\nCategories=Development;\nStartupWMClass=Nekko Agent\nMimeType=x-scheme-handler/nekko-agent;\nX-AppImage-Integrate=false\n"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_entry_quotes_the_path() {
        let entry = desktop_entry(Path::new("/home/a b/.local/share/nekko-agent/NekkoAgent.AppImage"));
        assert!(entry.contains("Exec=\"/home/a b/.local/share/nekko-agent/NekkoAgent.AppImage\" %U"));
        assert!(entry.contains("StartupWMClass=Nekko Agent"));
        assert!(entry.contains("MimeType=x-scheme-handler/nekko-agent;"));
    }

    #[test]
    fn installs_into_a_given_folder() {
        let root = std::env::temp_dir().join(format!("nekko-setup-linux-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let appimage = root.join("NekkoAgent-0.11.1000-x86_64.AppImage");
        std::fs::write(&appimage, vec![3u8; 10 << 20]).unwrap();
        // SAFETY: tests in this module do not read XDG_DATA_HOME concurrently.
        unsafe { std::env::set_var("XDG_DATA_HOME", root.join("share")) };
        let mut linux = Linux::new(appimage.clone(), None).unwrap();
        linux.install(&|_, _| {}).unwrap();
        let target = root.join("share/nekko-agent/NekkoAgent.AppImage");
        assert_eq!(std::fs::metadata(&target).unwrap().len(), 10 << 20);
        assert_eq!(std::fs::metadata(&target).unwrap().permissions().mode() & 0o777, 0o755);
        assert!(root.join("share/applications/nekko-agent.desktop").is_file());
        assert!(root.join("share/icons/hicolor/512x512/apps/nekko-agent.png").is_file());
        // Not in Downloads, so the original stays.
        assert!(appimage.is_file());
        copy::remove(&root);
    }
}
