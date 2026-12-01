//! Copying with a progress bar, for macOS (an .app bundle) and Linux (one
//! AppImage). Everything goes to a temporary name beside the destination and
//! is renamed into place at the end, so a closed window or a full disk never
//! leaves a half-copied app where the real one goes.

use std::fs::{self, File};
use std::io::{Read, Write};
#[cfg(any(target_os = "macos", test))]
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::Path;

use anyhow::Context;

// The tree copy is the macOS bundle's; Linux copies one file.
/// Files bigger than this are copied in chunks so the bar keeps moving
/// through them (Electron Framework alone is most of the app).
#[cfg(any(target_os = "macos", test))]
const CHUNKED: u64 = 8 << 20;

#[cfg(any(target_os = "macos", test))]
/// Total bytes of regular files under `path` (symlinks not followed).
pub fn tree_size(path: &Path) -> u64 {
    let Ok(meta) = fs::symlink_metadata(path) else { return 0 };
    if meta.is_dir() {
        fs::read_dir(path).map(|rd| rd.flatten().map(|e| tree_size(&e.path())).sum()).unwrap_or(0)
    } else if meta.is_file() {
        meta.len()
    } else {
        0
    }
}

/// Free bytes on the file system holding `path`.
pub fn free_space(path: &Path) -> Option<u64> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let c = CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    (unsafe { libc::statvfs(c.as_ptr(), &mut st) } == 0).then(|| st.f_bavail as u64 * st.f_frsize as u64)
}

#[cfg(any(target_os = "macos", test))]
/// Copies `src` to `dst` (which must not exist), keeping symlinks as links and
/// permissions as they are, and reports bytes copied so far.
pub fn copy_tree(src: &Path, dst: &Path, done: &mut u64, progress: &dyn Fn(u64)) -> anyhow::Result<()> {
    let meta = fs::symlink_metadata(src).with_context(|| format!("reading {}", src.display()))?;
    let kind = meta.file_type();
    if kind.is_symlink() {
        symlink(fs::read_link(src)?, dst).with_context(|| format!("linking {}", dst.display()))?;
    } else if kind.is_dir() {
        fs::create_dir(dst).with_context(|| format!("creating {}", dst.display()))?;
        for entry in fs::read_dir(src)? {
            let entry = entry?;
            copy_tree(&entry.path(), &dst.join(entry.file_name()), done, progress)?;
        }
        fs::set_permissions(dst, fs::Permissions::from_mode(meta.permissions().mode()))?;
    } else if meta.len() > CHUNKED {
        copy_file_chunked(src, dst, done, progress)?;
        fs::set_permissions(dst, fs::Permissions::from_mode(meta.permissions().mode()))?;
    } else {
        // std::fs::copy clones or uses copyfile on macOS, so extended
        // attributes (some code signatures live there) come along.
        fs::copy(src, dst).with_context(|| format!("copying {}", src.display()))?;
        *done += meta.len();
        progress(*done);
    }
    Ok(())
}

pub fn copy_file_chunked(src: &Path, dst: &Path, done: &mut u64, progress: &dyn Fn(u64)) -> anyhow::Result<()> {
    let mut from = File::open(src).with_context(|| format!("reading {}", src.display()))?;
    let mut to = File::create(dst).with_context(|| format!("creating {}", dst.display()))?;
    let mut buf = vec![0u8; 4 << 20];
    loop {
        let n = from.read(&mut buf)?;
        if n == 0 {
            break;
        }
        to.write_all(&buf[..n])?;
        *done += n as u64;
        progress(*done);
    }
    to.sync_all()?;
    Ok(())
}

/// Removes a file or a whole tree, whichever is there; quiet if nothing is.
pub fn remove(path: &Path) {
    match fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => {
            let _ = fs::remove_dir_all(path);
        }
        Ok(_) => {
            let _ = fs::remove_file(path);
        }
        Err(_) => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_a_bundle_with_links_and_modes() {
        let root = std::env::temp_dir().join(format!("nekko-setup-copy-{}", std::process::id()));
        let src = root.join("A.app");
        fs::create_dir_all(src.join("Contents/MacOS")).unwrap();
        fs::write(src.join("Contents/MacOS/A"), vec![1u8; 9 << 20]).unwrap();
        fs::set_permissions(src.join("Contents/MacOS/A"), fs::Permissions::from_mode(0o755)).unwrap();
        fs::write(src.join("Contents/Info.plist"), b"<plist/>").unwrap();
        symlink("MacOS/A", src.join("Contents/Current")).unwrap();

        let dst = root.join("B.app");
        let mut done = 0;
        let total = tree_size(&src);
        copy_tree(&src, &dst, &mut done, &|_| {}).unwrap();
        assert_eq!(done, total);
        assert_eq!(fs::read_link(dst.join("Contents/Current")).unwrap(), Path::new("MacOS/A"));
        assert_eq!(fs::metadata(dst.join("Contents/MacOS/A")).unwrap().permissions().mode() & 0o777, 0o755);
        assert_eq!(fs::read(dst.join("Contents/MacOS/A")).unwrap().len(), 9 << 20);
        remove(&root);
    }
}
