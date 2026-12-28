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

/// Windows deletes for good, without a word, where there is no Recycle Bin: a
/// network share, a drive letter for a folder, or a bin that is turned off. No
/// flag stops it, so `Guard` hears of each delete first and refuses those.
#[cfg(windows)]
fn platform(path: &Path) -> Result<(), String> {
    // Its own thread: the shell needs one set up its way.
    let path = path.to_path_buf();
    std::thread::spawn(move || windows_bin::recycle(&path))
        .join()
        .map_err(|_| "Windows could not move it.".to_string())?
}

#[cfg(windows)]
mod windows_bin {
    use std::cell::RefCell;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::rc::Rc;
    use windows::Win32::System::Com::{
        CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize,
    };
    use windows::Win32::UI::Shell::{
        FOF_ALLOWUNDO, FOF_NO_UI, FOFX_EARLYFAILURE, FOFX_RECYCLEONDELETE, FileOperation, IFileOperation,
        IFileOperationProgressSink, IFileOperationProgressSink_Impl, IShellItem, SHCreateItemFromParsingName,
        TSF_DELETE_RECYCLE_IF_POSSIBLE,
    };
    use windows::core::{HRESULT, PCWSTR, Ref, Result, implement};

    const E_ABORT: HRESULT = HRESULT(0x8000_4004_u32 as i32);
    /// `ERROR_SHARING_VIOLATION`, as Win32 and as the shell's copy engine say it.
    const IN_USE: [u32; 2] = [0x8007_0020, 0x8027_0027];

    /// How the delete went, or why the guard refused it. `None` until either.
    type Said = Rc<RefCell<Option<std::result::Result<(), String>>>>;

    fn why(code: HRESULT) -> String {
        if IN_USE.contains(&(code.0 as u32)) {
            return "It is open in another app.".into();
        }
        format!("Windows could not move it (error {:#010x}).", code.0)
    }

    pub fn recycle(path: &Path) -> std::result::Result<(), String> {
        // The shell reads only backslashes.
        let wide: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .map(|c| if c == u16::from(b'/') { u16::from(b'\\') } else { c })
            .chain([0])
            .collect();
        // SAFETY: this thread is ours alone, and is set up before and put back after everything it makes is dropped.
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().map_err(|e| why(e.code()))?;
            let done = run(&wide);
            CoUninitialize();
            done
        }
    }

    /// # Safety
    /// `path` ends with a zero, and this thread is set up for COM.
    unsafe fn run(path: &[u16]) -> std::result::Result<(), String> {
        let said: Said = Rc::default();
        // SAFETY: as the caller promises; `path` outlives every call.
        let ran = unsafe {
            (|| -> Result<()> {
                let item: IShellItem = SHCreateItemFromParsingName(PCWSTR(path.as_ptr()), None)?;
                let op: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER)?;
                op.SetOperationFlags(FOF_ALLOWUNDO | FOF_NO_UI | FOFX_EARLYFAILURE | FOFX_RECYCLEONDELETE)?;
                let guard: IFileOperationProgressSink = Guard(said.clone()).into();
                op.DeleteItem(&item, &guard)?;
                op.PerformOperations()
            })()
        };
        // What the guard heard says more than the operation's own code.
        let said = said.borrow_mut().take();
        match (ran, said) {
            (_, Some(Err(refused))) => Err(refused),
            (Err(e), _) => Err(why(e.code())),
            (Ok(()), Some(Ok(()))) => Ok(()),
            (Ok(()), None) => Err("Windows did not move it.".into()),
        }
    }

    #[implement(IFileOperationProgressSink)]
    struct Guard(Said);

    impl IFileOperationProgressSink_Impl for Guard_Impl {
        fn PreDeleteItem(&self, flags: u32, _: Ref<IShellItem>) -> Result<()> {
            if flags & TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32 == 0 {
                *self.0.borrow_mut() =
                    Some(Err("There is no Recycle Bin for its folder, so it would be deleted for good.".into()));
                return Err(E_ABORT.into());
            }
            Ok(())
        }
        fn PostDeleteItem(&self, _: u32, _: Ref<IShellItem>, code: HRESULT, _: Ref<IShellItem>) -> Result<()> {
            // Also told of a delete the guard itself refused.
            self.0.borrow_mut().get_or_insert(code.ok().map_err(|e| why(e.code())));
            Ok(())
        }
        fn StartOperations(&self) -> Result<()> {
            Ok(())
        }
        fn FinishOperations(&self, _: HRESULT) -> Result<()> {
            Ok(())
        }
        fn PreRenameItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR) -> Result<()> {
            Ok(())
        }
        fn PostRenameItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR, _: HRESULT, _: Ref<IShellItem>) -> Result<()> {
            Ok(())
        }
        fn PreMoveItem(&self, _: u32, _: Ref<IShellItem>, _: Ref<IShellItem>, _: &PCWSTR) -> Result<()> {
            Ok(())
        }
        fn PostMoveItem(
            &self,
            _: u32,
            _: Ref<IShellItem>,
            _: Ref<IShellItem>,
            _: &PCWSTR,
            _: HRESULT,
            _: Ref<IShellItem>,
        ) -> Result<()> {
            Ok(())
        }
        fn PreCopyItem(&self, _: u32, _: Ref<IShellItem>, _: Ref<IShellItem>, _: &PCWSTR) -> Result<()> {
            Ok(())
        }
        fn PostCopyItem(
            &self,
            _: u32,
            _: Ref<IShellItem>,
            _: Ref<IShellItem>,
            _: &PCWSTR,
            _: HRESULT,
            _: Ref<IShellItem>,
        ) -> Result<()> {
            Ok(())
        }
        fn PreNewItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR) -> Result<()> {
            Ok(())
        }
        fn PostNewItem(
            &self,
            _: u32,
            _: Ref<IShellItem>,
            _: &PCWSTR,
            _: &PCWSTR,
            _: u32,
            _: HRESULT,
            _: Ref<IShellItem>,
        ) -> Result<()> {
            Ok(())
        }
        fn UpdateProgress(&self, _: u32, _: u32) -> Result<()> {
            Ok(())
        }
        fn ResetTimer(&self) -> Result<()> {
            Ok(())
        }
        fn PauseTimer(&self) -> Result<()> {
            Ok(())
        }
        fn ResumeTimer(&self) -> Result<()> {
            Ok(())
        }
    }
}

/// `gio trash` follows the desktop's own Trash rules, other disks included.
#[cfg(not(any(windows, target_os = "macos")))]
fn platform(path: &Path) -> Result<(), String> {
    let out = std::process::Command::new("gio").args(["trash", "--"]).arg(path).output();
    match out {
        Ok(o) if o.status.success() => Ok(()),
        // "gio: file:///…: Unable to trash file …: Permission denied": the last part is the reason.
        Ok(o) => {
            let said = String::from_utf8_lossy(&o.stderr);
            Err(format!(
                "{}.",
                said.trim().rsplit(": ").next().unwrap_or_default().chars().take(200).collect::<String>()
            ))
        }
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

    fn file(name: &str) -> std::path::PathBuf {
        let file = std::env::temp_dir().join(format!("nekko-trash-{name}-{}.txt", std::process::id()));
        std::fs::write(&file, "Made by a Nekko Agent test. Safe to delete.\n").unwrap();
        file
    }

    /// Leaves a small file in the real Trash, so it runs only when asked for:
    /// in CI, on machines that are thrown away.
    #[test]
    #[ignore = "puts a file in the real Trash"]
    fn a_file_leaves_its_folder() {
        let file = file("moves");
        move_to_trash(&file).unwrap();
        assert!(!file.exists());
        // It is in the Trash, not gone. macOS lets no test look in there.
        #[cfg(target_os = "linux")]
        {
            let data = std::env::var_os("XDG_DATA_HOME").map_or_else(
                || std::path::PathBuf::from(std::env::var_os("HOME").unwrap()).join(".local/share"),
                Into::into,
            );
            let home = data.join("Trash/files").join(file.file_name().unwrap());
            assert!(home.exists(), "{home:?}");
        }
        #[cfg(windows)]
        {
            let look = "(New-Object -ComObject Shell.Application).Namespace(10).Items() | ForEach-Object Name";
            let out = std::process::Command::new("powershell").args(["-NoProfile", "-Command", look]).output().unwrap();
            let names = String::from_utf8_lossy(&out.stdout).to_string();
            assert!(names.contains(file.file_stem().unwrap().to_str().unwrap()), "{names}");
        }
    }

    /// Windows would delete it for good and say it worked.
    #[test]
    #[cfg(windows)]
    #[ignore = "needs this computer's own network share"]
    fn a_file_with_no_recycle_bin_stays() {
        let file = file("share");
        let path = file.to_str().unwrap();
        let share = format!("\\\\localhost\\{}$\\{}", &path[..1], &path[3..]);
        assert!(Path::new(&share).exists(), "{share}");
        assert!(move_to_trash(Path::new(&share)).unwrap_err().contains("deleted for good"));
        assert!(file.exists());
        std::fs::remove_file(file).unwrap();
    }
}
