//! Windows: run the NSIS installer this file carries, silently, and draw its
//! progress on the card.
//!
//! NSIS keeps doing the real work (per-user install, shortcuts, the uninstall
//! entry, the electron-updater layout), so updates and the uninstaller behave
//! exactly as before. Progress is the bytes the installer process has written
//! (GetProcessIoCounters) against what this release unpacks to, both known at
//! build time, so no install folder needs guessing while it runs.

use std::ffi::OsString;
use std::fs::File;
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use anyhow::Context;
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, HWND, INVALID_HANDLE_VALUE, LPARAM, MAX_PATH, WPARAM};
use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::Registry::{
    HKEY, HKEY_CURRENT_USER, KEY_READ, RRF_RT_REG_SZ, RegCloseKey, RegEnumKeyExW, RegGetValueW, RegOpenKeyExW,
};
use windows_sys::Win32::System::Threading::{
    GetProcessIoCounters, IO_COUNTERS, OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    PROCESS_TERMINATE, QueryFullProcessImageNameW, TerminateProcess,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetWindowThreadProcessId, IsWindowVisible, PostMessageW, WM_CLOSE,
};

use crate::install::{Failure, Installer, Progress, Step};
use crate::payload::{self, Located};
use crate::ui::Texts;

const APP_EXE: &str = "NekkoAgent.exe";
const DISPLAY_NAME: &str = "Nekko Agent";
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn texts() -> Texts {
    Texts { preparing: "Getting ready…", copying: "Copying files… {n}%", finishing: "Adding to the Start menu…" }
}

pub struct Windows {
    setup: PathBuf,
    payload: Option<Located>,
    work: PathBuf,
    installed: Option<PathBuf>,
}

impl Windows {
    /// The installer carried by `setup` (normally this very .exe).
    pub fn new(setup: PathBuf) -> anyhow::Result<Self> {
        let payload =
            payload::locate(&mut File::open(&setup).with_context(|| format!("opening {}", setup.display()))?)?;
        let work = std::env::temp_dir().join(format!("nekko-agent-setup-{}", std::process::id()));
        // A card closed mid-install leaves its copy of the installer behind;
        // one still in use fails to delete and stays.
        if let Ok(entries) = std::fs::read_dir(std::env::temp_dir()) {
            for entry in entries.flatten() {
                if entry.file_name().to_string_lossy().starts_with("nekko-agent-setup-")
                    && entry.path() != work
                    && entry.path().is_dir()
                {
                    let _ = std::fs::remove_dir_all(entry.path());
                }
            }
        }
        Ok(Self { setup, payload, work, installed: None })
    }

    fn install_inner(&mut self, progress: Progress) -> Result<(), Failure> {
        let Some(at) = self.payload.clone() else {
            return Err(Failure::new(
                "This installer is incomplete.",
                "Download it again from nekkoagent.com.",
                format!("{} carries no installer", self.setup.display()),
            ));
        };
        progress(0.0, Step::Preparing);
        check_space(at.manifest.installed_bytes + at.len)?;

        std::fs::create_dir_all(&self.work)
            .map_err(|e| Failure::unexpected(&anyhow::Error::new(e).context("making a temporary folder")))?;
        let installer = self.work.join(&at.manifest.installer_name);
        let mut file = File::open(&self.setup).map_err(|e| Failure::unexpected(&e.into()))?;
        // Writing the installer out is the first few percent of the bar.
        payload::extract(&mut file, &at, &installer, &|f| progress(0.04 * f, Step::Preparing))
            .map_err(|e| Failure::unexpected(&e))?;

        crate::log::write(&format!("running {} /S", installer.display()));
        let mut child = Command::new(&installer)
            .arg("/S")
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| Failure::unexpected(&anyhow::Error::new(e).context("starting the installer")))?;
        let handle = child.as_raw_handle() as HANDLE;
        // NSIS writes its 7z archive into a temporary folder, then unpacks it
        // into the install folder: roughly the installer's size plus the app's.
        let expected = (at.manifest.installed_bytes + at.len).max(1) as f64;
        let started = Instant::now();
        let status = loop {
            if let Some(status) = child.try_wait().map_err(|e| Failure::unexpected(&e.into()))? {
                break status;
            }
            let written = written_bytes(handle) as f64;
            let share = (written / expected).min(1.0) as f32;
            if share < 0.97 {
                progress(0.04 + 0.88 * share, Step::Copying);
            } else {
                // Shortcuts and the uninstall entry: creep toward the end.
                let extra = (started.elapsed().as_secs_f32() / 30.0).min(1.0);
                progress(0.92 + 0.07 * extra, Step::Finishing);
            }
            std::thread::sleep(Duration::from_millis(100));
        };
        crate::log::write(&format!("installer exited with {status}"));
        if !status.success() {
            return Err(Failure::new(
                "Nekko Agent could not be installed.",
                "Try again, or restart your PC and try again.",
                format!("the NSIS installer exited with {status}"),
            ));
        }
        self.installed = installed_exe();
        crate::log::write(&format!("installed at {:?}", self.installed));
        progress(1.0, Step::Finishing);
        Ok(())
    }
}

impl Installer for Windows {
    fn version(&self) -> String {
        self.payload.as_ref().map(|p| p.manifest.version.clone()).unwrap_or_default()
    }

    fn running(&self) -> bool {
        processes().iter().any(|p| p.name.eq_ignore_ascii_case(APP_EXE))
    }

    fn close_running(&self) -> anyhow::Result<()> {
        let app: Vec<Process> = processes().into_iter().filter(|p| p.name.eq_ignore_ascii_case(APP_EXE)).collect();
        let folders: Vec<PathBuf> =
            app.iter().filter_map(|p| p.path.as_ref()?.parent().map(Path::to_path_buf)).collect();
        // Ask nicely: the same message the window's close button sends.
        for p in &app {
            post_close(p.pid);
        }
        let deadline = Instant::now() + Duration::from_secs(6);
        while Instant::now() < deadline && self.running() {
            std::thread::sleep(Duration::from_millis(200));
        }
        // Then end anything still running out of the install folder (the app,
        // its helpers, its engine), which would otherwise lock the files NSIS replaces.
        for p in processes() {
            let in_app = p.name.eq_ignore_ascii_case(APP_EXE)
                || p.path.as_ref().is_some_and(|path| folders.iter().any(|f| path.starts_with(f)));
            if in_app {
                terminate(p.pid);
            }
        }
        std::thread::sleep(Duration::from_millis(500));
        if self.running() {
            anyhow::bail!("{APP_EXE} is still running");
        }
        Ok(())
    }

    fn install(&mut self, progress: Progress) -> Result<(), Failure> {
        self.install_inner(progress)
    }

    fn open(&self) -> anyhow::Result<()> {
        let exe = self.installed.clone().or_else(installed_exe).context("the installed app was not found")?;
        Command::new(&exe)
            .current_dir(exe.parent().unwrap_or(Path::new(".")))
            .spawn()
            .with_context(|| format!("starting {}", exe.display()))?;
        Ok(())
    }

    fn cleanup(&self) {
        let _ = std::fs::remove_dir_all(&self.work);
    }
}

fn check_space(needed: u64) -> Result<(), Failure> {
    let root = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
    let wide = wide(root.as_os_str());
    let mut free = 0u64;
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut()) };
    // Room for the installer, the unpacked app, and a little to spare.
    let needed = needed + (64 << 20);
    if ok != 0 && free < needed {
        let drive = root
            .components()
            .next()
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .unwrap_or_else(|| "this drive".into());
        let short_mb = (needed - free).div_ceil(1 << 20).div_ceil(50) * 50;
        return Err(Failure::new(
            format!("Not enough space on {drive}."),
            format!("Free up {short_mb} MB and try again."),
            format!("{free} bytes free, {needed} needed"),
        ));
    }
    Ok(())
}

fn written_bytes(process: HANDLE) -> u64 {
    let mut counters: IO_COUNTERS = unsafe { std::mem::zeroed() };
    if unsafe { GetProcessIoCounters(process, &mut counters) } != 0 { counters.WriteTransferCount } else { 0 }
}

struct Process {
    pid: u32,
    name: String,
    path: Option<PathBuf>,
}

fn processes() -> Vec<Process> {
    let mut out = Vec::new();
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return out;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut ok = Process32FirstW(snapshot, &mut entry);
        while ok != 0 {
            let len = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
            let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
            out.push(Process { pid: entry.th32ProcessID, path: image_path(entry.th32ProcessID), name });
            ok = Process32NextW(snapshot, &mut entry);
        }
        CloseHandle(snapshot);
    }
    out
}

fn image_path(pid: u32) -> Option<PathBuf> {
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return None;
        }
        let mut buf = vec![0u16; 32 * MAX_PATH as usize];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len);
        CloseHandle(h);
        (ok != 0).then(|| PathBuf::from(OsString::from_wide(&buf[..len as usize])))
    }
}

fn post_close(pid: u32) {
    unsafe extern "system" fn each(hwnd: HWND, target: LPARAM) -> i32 {
        let mut owner = 0u32;
        unsafe {
            GetWindowThreadProcessId(hwnd, &mut owner);
            if owner as LPARAM == target && IsWindowVisible(hwnd) != 0 {
                PostMessageW(hwnd, WM_CLOSE, 0 as WPARAM, 0);
            }
        }
        1
    }
    unsafe {
        EnumWindows(Some(each), pid as LPARAM);
    }
}

fn terminate(pid: u32) {
    unsafe {
        let h = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if !h.is_null() {
            TerminateProcess(h, 1);
            CloseHandle(h);
        }
    }
}

/// The installed NekkoAgent.exe: from the uninstall entry NSIS wrote, else
/// the per-user Programs folder.
fn installed_exe() -> Option<PathBuf> {
    uninstall_entry_exe().or_else(|| {
        let programs = PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("Programs");
        std::fs::read_dir(programs)
            .ok()?
            .flatten()
            .map(|e| e.path().join(APP_EXE))
            .filter(|p| p.is_file())
            .max_by_key(|p| std::fs::metadata(p).and_then(|m| m.modified()).ok())
    })
}

fn uninstall_entry_exe() -> Option<PathBuf> {
    let base = wide("Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall".as_ref());
    unsafe {
        let mut key: HKEY = std::ptr::null_mut();
        if RegOpenKeyExW(HKEY_CURRENT_USER, base.as_ptr(), 0, KEY_READ, &mut key) != 0 {
            return None;
        }
        let mut found = None;
        let mut index = 0u32;
        loop {
            let mut name = [0u16; 256];
            let mut name_len = name.len() as u32;
            let r = RegEnumKeyExW(
                key,
                index,
                name.as_mut_ptr(),
                &mut name_len,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            );
            if r != 0 {
                break;
            }
            index += 1;
            let mut sub = name[..name_len as usize].to_vec();
            sub.push(0);
            if read_string(key, &sub, "DisplayName").as_deref() != Some(DISPLAY_NAME) {
                continue;
            }
            // electron-builder writes DisplayIcon as "<exe>,0".
            if let Some(icon) = read_string(key, &sub, "DisplayIcon") {
                let exe = icon.trim_matches('"').rsplit_once(',').map(|(p, _)| p.to_string()).unwrap_or(icon);
                let exe = PathBuf::from(exe.trim_matches('"'));
                if exe.is_file() {
                    found = Some(exe);
                    break;
                }
            }
            if let Some(dir) = read_string(key, &sub, "InstallLocation") {
                let exe = PathBuf::from(dir.trim_matches('"')).join(APP_EXE);
                if exe.is_file() {
                    found = Some(exe);
                    break;
                }
            }
        }
        RegCloseKey(key);
        found
    }
}

unsafe fn read_string(key: HKEY, sub: &[u16], value: &str) -> Option<String> {
    let value = wide(value.as_ref());
    let mut buf = vec![0u16; 2048];
    let mut bytes = (buf.len() * 2) as u32;
    let r = unsafe {
        RegGetValueW(
            key,
            sub.as_ptr(),
            value.as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            buf.as_mut_ptr().cast(),
            &mut bytes,
        )
    };
    if r != 0 {
        return None;
    }
    let len = (bytes as usize / 2).saturating_sub(1);
    Some(String::from_utf16_lossy(&buf[..len]))
}

fn wide(s: &std::ffi::OsStr) -> Vec<u16> {
    s.encode_wide().chain(Some(0)).collect()
}
