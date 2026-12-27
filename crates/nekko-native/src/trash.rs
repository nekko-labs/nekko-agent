//! Moving one file to the Trash (the Recycle Bin on Windows), so the person
//! can put it back. It never deletes: where a file can't go to the Trash, this
//! fails and the file stays.

use std::path::Path;

pub fn move_to_trash(path: &Path) -> Result<(), String> {
    if !path.is_absolute() {
        return Err("Only a full path can go to the Trash.".into());
    }
    platform(path)
}

#[cfg(target_os = "macos")]
fn platform(path: &Path) -> Result<(), String> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};
    let path = path.to_str().ok_or("Its name can't be read.")?;
    let url = NSURL::fileURLWithPath(&NSString::from_str(path));
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, None)
        .map_err(|e| e.localizedDescription().to_string())
}

#[cfg(windows)]
fn platform(path: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::UI::Shell::{
        FO_DELETE, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FOF_WANTNUKEWARNING, SHFILEOPSTRUCTW,
        SHFileOperationW,
    };
    use windows::core::PCWSTR;
    // A list of paths, each ended by a zero and the list by another.
    let from: Vec<u16> = path.as_os_str().encode_wide().chain([0, 0]).collect();
    let mut op = SHFILEOPSTRUCTW {
        wFunc: FO_DELETE,
        pFrom: PCWSTR(from.as_ptr()),
        // The last one still asks where the file would be deleted for good.
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT | FOF_WANTNUKEWARNING).0 as u16,
        ..Default::default()
    };
    // SAFETY: `op` and the path list it points to outlive the call.
    let code = unsafe { SHFileOperationW(&raw mut op) };
    match code {
        0 if !op.fAnyOperationsAborted.as_bool() => Ok(()),
        0 => Err("It was cancelled.".into()),
        _ => Err(format!("Windows could not move it (error {code}).")),
    }
}

/// `gio trash` follows the desktop's own Trash rules, other disks included.
#[cfg(not(any(windows, target_os = "macos")))]
fn platform(path: &Path) -> Result<(), String> {
    let out = std::process::Command::new("gio").args(["trash", "--"]).arg(path).output();
    match out {
        Ok(o) if o.status.success() => Ok(()),
        Ok(o) => Err(String::from_utf8_lossy(&o.stderr).trim().chars().take(200).collect()),
        Err(_) => Err("This computer has no Trash that Nekko can use.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_relative_or_missing_path_fails() {
        assert!(move_to_trash(Path::new("key.p8")).is_err());
        assert!(move_to_trash(&std::env::temp_dir().join("nekko-trash-not-here.txt")).is_err());
    }

    /// Leaves a small file in the real Trash, so it runs only when asked for.
    #[test]
    #[ignore = "puts a file in the real Trash"]
    fn a_file_leaves_its_folder() {
        let file = std::env::temp_dir().join(format!("nekko-trash-test-{}.txt", std::process::id()));
        std::fs::write(&file, "Made by a Nekko Agent test. Safe to delete.\n").unwrap();
        move_to_trash(&file).unwrap();
        assert!(!file.exists());
    }
}
