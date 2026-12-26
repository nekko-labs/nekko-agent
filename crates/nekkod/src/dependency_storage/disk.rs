//! Descriptor-relative filesystem operations. Only the lease handoff returns a path.

use super::{Result, StorageError, Usage};
use std::ffi::{CStr, CString, OsStr};
use std::fs::File;
use std::io::{self, Read, Write};
use std::mem::MaybeUninit;
use std::os::fd::{AsRawFd, FromRawFd, IntoRawFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path};
use std::time::UNIX_EPOCH;

const DIR_FLAGS: libc::c_int = libc::O_RDONLY | libc::O_DIRECTORY;
const MAX_DEPTH: usize = 64;

#[derive(PartialEq, Eq)]
pub(super) struct Identity {
    dev: u64,
    ino: u64,
    birth_nanos: u128,
}

impl Identity {
    pub(super) fn read(file: &File) -> Result<Self> {
        let m = file.metadata()?;
        let birth_nanos = m.created()?.duration_since(UNIX_EPOCH).map_err(|_| StorageError::Unsafe)?.as_nanos();
        Ok(Self { dev: m.dev(), ino: m.ino(), birth_nanos })
    }

    pub(super) fn encode(&self) -> String {
        format!("{} {} {}\n", self.dev, self.ino, self.birth_nanos)
    }
}

pub(crate) struct Dir(pub(super) File);

/// Open every ancestor without following links. Root-owned sticky directories
/// can contain private roots but are not themselves storage roots.
pub(super) fn parent(path: &Path) -> Result<(Dir, CString)> {
    let mut components = path.components();
    if components.next() != Some(Component::RootDir) {
        return Err(StorageError::Unsafe);
    }
    let mut names = components
        .map(|c| match c {
            Component::Normal(name) => c_name(name),
            _ => Err(StorageError::Unsafe),
        })
        .collect::<Result<Vec<_>>>()?;
    let last = names.pop().ok_or(StorageError::Unsafe)?;
    let mut dir = Dir(File::open("/")?);
    for name in names {
        dir = Dir(open_at(&dir, &name, DIR_FLAGS, 0, false)?);
        let m = dir.0.metadata()?;
        let trusted_owner = m.uid() == 0 || m.uid() == uid();
        let sticky_root = m.uid() == 0 && m.mode() & 0o1000 != 0;
        if !trusted_owner || (m.mode() & 0o022 != 0 && !sticky_root) {
            return Err(StorageError::Unsafe);
        }
    }
    Ok((dir, last))
}

impl Dir {
    pub(super) fn create_dir_if_missing(&self, name: &CStr) -> Result<bool> {
        match mkdir(self, name) {
            Ok(()) => Ok(true),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Ok(false),
            Err(e) => Err(e.into()),
        }
    }

    pub(super) fn create_dir(&self, name: &str) -> Result<()> {
        Ok(mkdir(self, &c_name(name)?)?)
    }

    pub(super) fn open_dir(&self, name: &CStr) -> Result<Self> {
        let dir = Self(open_at(self, name, DIR_FLAGS, 0, true)?);
        if dir.0.metadata()?.dev() != self.0.metadata()?.dev() {
            return Err(StorageError::Unsafe);
        }
        Ok(dir)
    }

    pub(super) fn open_payload(&self, name: &str) -> Result<Self> {
        self.open_dir(&c_name(name)?)
    }

    pub(super) fn check_dir(&self, name: &CStr, expected: &Self) -> Result<()> {
        let actual = self.open_dir(name)?;
        if Identity::read(&actual.0)? != Identity::read(&expected.0)? {
            return Err(StorageError::Unsafe);
        }
        Ok(())
    }

    pub(super) fn check_payload(&self, name: &str, expected: &Self) -> Result<()> {
        self.check_dir(&c_name(name)?, expected)?;
        expected.check_private()
    }

    pub(super) fn check_private(&self) -> Result<()> {
        let m = self.0.metadata()?;
        if !m.is_dir() || m.uid() != uid() || m.mode() & 0o077 != 0 {
            return Err(StorageError::Unsafe);
        }
        Ok(())
    }

    pub(super) fn open_control(&self, name: &str) -> Result<Option<File>> {
        let name = c_name(name)?;
        let Some(stamp) = entry(self, &name)? else { return Ok(None) };
        stamp.check_control(self.0.metadata()?.dev())?;
        let file = open_at(self, &name, libc::O_RDWR | libc::O_NONBLOCK, 0, true)?;
        if from_metadata(&file)? != stamp {
            return Err(StorageError::Unsafe);
        }
        Ok(Some(file))
    }

    pub(super) fn create_control(&self, name: &str) -> Result<File> {
        let file = open_at(self, &c_name(name)?, libc::O_RDWR | libc::O_CREAT | libc::O_EXCL, 0o600, true)?;
        from_metadata(&file)?.check_control(self.0.metadata()?.dev())?;
        Ok(file)
    }

    pub(super) fn check_control(&self, name: &str, expected: &File) -> Result<()> {
        let actual = entry(self, &c_name(name)?)?.ok_or(StorageError::Unsafe)?;
        actual.check_control(self.0.metadata()?.dev())?;
        if !actual.same_node(&from_metadata(expected)?) {
            return Err(StorageError::Unsafe);
        }
        Ok(())
    }

    pub(super) fn remove_control(&self, name: &str, expected: &File) -> Result<()> {
        self.check_control(name, expected)?;
        unlink(self, &c_name(name)?, false)
    }

    pub(super) fn exists(&self, name: &str) -> Result<bool> {
        Ok(entry(self, &c_name(name)?)?.is_some())
    }

    pub(super) fn sync(&self) -> Result<()> {
        Ok(self.0.sync_all()?)
    }

    pub(crate) fn available_bytes(&self) -> Result<u64> {
        let mut out = MaybeUninit::<libc::statvfs>::uninit();
        // SAFETY: out is writable; the File keeps the descriptor alive.
        cvt(unsafe { libc::fstatvfs(self.0.as_raw_fd(), out.as_mut_ptr()) })?;
        // SAFETY: successful fstatvfs initialized out.
        let stats = unsafe { out.assume_init() };
        let available = u128::from(stats.f_bavail) * u128::from(stats.f_frsize);
        if stats.f_frsize == 0 {
            return Err(StorageError::Unsafe);
        }
        Ok(u64::try_from(available).unwrap_or(u64::MAX))
    }

    pub(crate) fn open(path: &Path) -> Result<Self> {
        let (parent, name) = parent(path)?;
        parent.open_dir(&name)
    }

    pub(crate) fn child(&self, name: &str, create: bool) -> Result<Self> {
        let name = c_name(name)?;
        if create {
            self.create_dir_if_missing(&name)?;
        }
        self.open_dir(&name)
    }

    pub(crate) fn read_file(&self, name: &str, max: u64) -> Result<Option<Vec<u8>>> {
        let name = c_name(name)?;
        let Some(stamp) = entry(self, &name)? else { return Ok(None) };
        stamp.check_payload(self.0.metadata()?.dev())?;
        if !stamp.is_file() || stamp.bytes > max {
            return Err(StorageError::Unsafe);
        }
        let file = open_at(self, &name, libc::O_RDONLY | libc::O_NONBLOCK, 0, true)?;
        if from_metadata(&file)? != stamp {
            return Err(StorageError::Unsafe);
        }
        let mut bytes = Vec::new();
        (&file).take(max.saturating_add(1)).read_to_end(&mut bytes)?;
        if bytes.len() as u64 != stamp.bytes || from_metadata(&file)? != stamp {
            return Err(StorageError::Unsafe);
        }
        Ok(Some(bytes))
    }

    /// Publish complete independent bytes without following a destination link.
    /// Callers may replace a daemon control file, never a package-manager file.
    pub(crate) fn write_atomic(&self, name: &str, bytes: &[u8], replace: bool) -> Result<()> {
        let dest = c_name(name)?;
        let mut random = [0; 16];
        getrandom::fill(&mut random).map_err(|_| StorageError::Unsafe)?;
        let name = format!(".stage-{:032x}", u128::from_ne_bytes(random));
        let staged = c_name(&name)?;
        let mut file = self.create_control(&name)?;
        let result = (|| {
            file.write_all(bytes)?;
            file.sync_all()?;
            self.check_control(&name, &file)?;
            let fd = self.0.as_raw_fd();
            // SAFETY: both names are NUL-terminated, the fd remains open, and no links are followed.
            let result = unsafe {
                if replace {
                    libc::renameat(fd, staged.as_ptr(), fd, dest.as_ptr())
                } else {
                    libc::linkat(fd, staged.as_ptr(), fd, dest.as_ptr(), 0)
                }
            };
            cvt(result)?;
            if !replace {
                // linkat added one link. Recheck identity rather than requiring a single link.
                let stamp = entry(self, &staged)?.ok_or(StorageError::Unsafe)?;
                if !stamp.same_node(&from_metadata(&file)?) {
                    return Err(StorageError::Unsafe);
                }
                unlink(self, &staged, false)?;
            }
            self.sync()
        })();
        if result.is_err() {
            let _ = self.remove_control(&name, &file);
        }
        result
    }

    pub(super) fn names(&self) -> Result<Vec<CString>> {
        // Open a new description rather than dup'ing a shared directory offset.
        let fd = open_at(self, c".", DIR_FLAGS, 0, true)?.into_raw_fd();
        // SAFETY: fd is an owned directory fd; fdopendir takes ownership on success.
        let raw = unsafe { libc::fdopendir(fd) };
        if raw.is_null() {
            let error = io::Error::last_os_error();
            // SAFETY: fdopendir failed, so we still own the descriptor.
            drop(unsafe { File::from_raw_fd(fd) });
            return Err(error.into());
        }
        let stream = Stream(raw);
        let mut names = Vec::new();
        loop {
            // SAFETY: the stream is live and only used on this thread. Reset errno
            // so a null result can be distinguished from an end-of-stream.
            let name = unsafe {
                *errno() = 0;
                let item = libc::readdir(stream.0);
                if item.is_null() {
                    let error = *errno();
                    if error != 0 {
                        return Err(io::Error::from_raw_os_error(error).into());
                    }
                    break;
                }
                CStr::from_ptr((*item).d_name.as_ptr())
            };
            if name != c"." && name != c".." {
                names.push(name.to_owned());
            }
        }
        Ok(names)
    }

    pub(super) fn measure(&self) -> Result<Usage> {
        let mut usage = Usage::default();
        scan(self, from_metadata(&self.0)?, 0, &mut usage, false)?;
        usage.charged_bytes = usage.logical_bytes.max(usage.allocated_bytes);
        Ok(usage)
    }

    pub(super) fn remove_owned(&self, parent: &Dir, name: &str) -> Result<()> {
        let name = c_name(name)?;
        parent.check_dir(&name, self)?;
        self.check_private()?;
        // Preflight the entire tree before removing anything. Keep an inventory
        // of identities and recheck it while deleting, never discover new work.
        let tree = scan(self, from_metadata(&self.0)?, 0, &mut Usage::default(), true)?;
        remove_tree(parent, &name, self, &tree)
    }
}

struct Stream(*mut libc::DIR);

impl Drop for Stream {
    fn drop(&mut self) {
        // SAFETY: this guard is the sole owner of the live stream.
        unsafe { libc::closedir(self.0) };
    }
}

#[cfg(target_os = "linux")]
use libc::__errno_location as errno;
#[cfg(target_os = "macos")]
use libc::__error as errno;

#[derive(Clone, Copy, PartialEq, Eq)]
struct Entry {
    dev: u64,
    ino: u64,
    mode: u32,
    uid: u32,
    links: u64,
    bytes: u64,
    allocated: u64,
    modified: (i64, i64),
    changed: (i64, i64),
}

impl Entry {
    fn same_node(&self, other: &Self) -> bool {
        self.dev == other.dev && self.ino == other.ino
    }

    fn is_dir(&self) -> bool {
        self.mode & 0o170000 == 0o040000
    }

    fn is_file(&self) -> bool {
        self.mode & 0o170000 == 0o100000
    }

    fn check_control(&self, dev: u64) -> Result<()> {
        if self.dev != dev || !self.is_file() || self.links != 1 || self.uid != uid() || self.mode & 0o077 != 0 {
            return Err(StorageError::Unsafe);
        }
        Ok(())
    }

    fn check_payload(&self, dev: u64) -> Result<()> {
        if self.dev != dev
            || self.uid != uid()
            || self.mode & 0o022 != 0
            || !(self.is_dir() || (self.is_file() && self.links == 1))
        {
            return Err(StorageError::Unsafe);
        }
        Ok(())
    }
}

struct Tree {
    stamp: Entry,
    children: Vec<(CString, Tree)>,
}

fn scan(dir: &Dir, stamp: Entry, depth: usize, usage: &mut Usage, inventory: bool) -> Result<Tree> {
    if depth > MAX_DEPTH {
        return Err(StorageError::Unsafe);
    }
    usage.allocated_bytes = usage.allocated_bytes.saturating_add(stamp.allocated);
    let mut children = Vec::new();
    for name in dir.names()? {
        let item = entry(dir, &name)?.ok_or(StorageError::Unsafe)?;
        item.check_payload(stamp.dev)?;
        let child = if item.is_dir() {
            let opened = dir.open_dir(&name)?;
            if from_metadata(&opened.0)? != item {
                return Err(StorageError::Unsafe);
            }
            scan(&opened, item, depth + 1, usage, inventory)?
        } else {
            usage.logical_bytes = usage.logical_bytes.saturating_add(item.bytes);
            usage.allocated_bytes = usage.allocated_bytes.saturating_add(item.allocated);
            Tree { stamp: item, children: Vec::new() }
        };
        if inventory {
            children.push((name, child));
        }
    }
    if from_metadata(&dir.0)? != stamp {
        return Err(StorageError::Unsafe);
    }
    Ok(Tree { stamp, children })
}

fn remove_tree(parent: &Dir, name: &CStr, dir: &Dir, tree: &Tree) -> Result<()> {
    if entry(parent, name)? != Some(tree.stamp) || from_metadata(&dir.0)? != tree.stamp {
        return Err(StorageError::Unsafe);
    }
    for (child_name, child) in &tree.children {
        // Holding dir prevents a path swap from redirecting traversal through a
        // substituted directory. Changes detectable before unlink stop cleanup.
        check_node(parent, name, &tree.stamp)?;
        if entry(dir, child_name)? != Some(child.stamp) {
            return Err(StorageError::Unsafe);
        }
        if child.stamp.is_dir() {
            let opened = dir.open_dir(child_name)?;
            remove_tree(dir, child_name, &opened, child)?;
        } else {
            unlink(dir, child_name, false)?;
        }
    }
    check_node(parent, name, &tree.stamp)?;
    // An unlisted child makes this fail rather than being removed.
    unlink(parent, name, true)
}

fn check_node(dir: &Dir, name: &CStr, expected: &Entry) -> Result<()> {
    let actual = entry(dir, name)?.ok_or(StorageError::Unsafe)?;
    actual.check_payload(expected.dev)?;
    if !actual.same_node(expected) || !actual.is_dir() {
        return Err(StorageError::Unsafe);
    }
    Ok(())
}

fn c_name(name: impl AsRef<OsStr>) -> Result<CString> {
    CString::new(name.as_ref().as_bytes()).map_err(|_| StorageError::Unsafe)
}

fn uid() -> u32 {
    // SAFETY: geteuid has no inputs or reference requirements.
    unsafe { libc::geteuid() }
}

fn cvt(code: libc::c_int) -> io::Result<libc::c_int> {
    if code < 0 { Err(io::Error::last_os_error()) } else { Ok(code) }
}

fn mkdir(dir: &Dir, name: &CStr) -> io::Result<()> {
    // SAFETY: the directory and NUL-terminated single component are live.
    cvt(unsafe { libc::mkdirat(dir.0.as_raw_fd(), name.as_ptr(), 0o700) }).map(|_| ())
}

fn unlink(dir: &Dir, name: &CStr, directory: bool) -> Result<()> {
    let flags = if directory { libc::AT_REMOVEDIR } else { 0 };
    // SAFETY: the directory and NUL-terminated single component are live.
    cvt(unsafe { libc::unlinkat(dir.0.as_raw_fd(), name.as_ptr(), flags) })?;
    Ok(())
}

fn open_at(dir: &Dir, name: &CStr, flags: libc::c_int, mode: libc::mode_t, stay_on_mount: bool) -> io::Result<File> {
    let flags = flags | libc::O_CLOEXEC | libc::O_NOFOLLOW;
    #[cfg(target_os = "linux")]
    if stay_on_mount {
        // NO_XDEV also refuses same-device bind mounts. Do not fall back on
        // kernels or sandboxes that cannot enforce this restriction.
        // SAFETY: open_how is an integer-only C struct with valid zero fields.
        let mut how: libc::open_how = unsafe { std::mem::zeroed() };
        how.flags = flags as u64;
        how.mode = u64::from(mode);
        how.resolve = libc::RESOLVE_NO_XDEV | libc::RESOLVE_NO_SYMLINKS;
        // SAFETY: all pointers are valid for the duration of the call.
        let fd = unsafe {
            libc::syscall(libc::SYS_openat2, dir.0.as_raw_fd(), name.as_ptr(), &how, size_of::<libc::open_how>())
        };
        let fd = cvt(fd as libc::c_int)?;
        // SAFETY: the successful syscall returned a unique owned descriptor.
        return Ok(unsafe { File::from_raw_fd(fd) });
    }
    #[cfg(target_os = "macos")]
    let _ = stay_on_mount; // macOS compares device IDs instead.
    // SAFETY: all pointers are valid; openat's variadic mode is integer-promoted.
    let fd = cvt(unsafe { libc::openat(dir.0.as_raw_fd(), name.as_ptr(), flags, libc::c_uint::from(mode)) })?;
    // SAFETY: the successful syscall returned a unique owned descriptor.
    Ok(unsafe { File::from_raw_fd(fd) })
}

fn entry(dir: &Dir, name: &CStr) -> Result<Option<Entry>> {
    #[cfg(target_os = "linux")]
    {
        // O_PATH describes the entry without opening a FIFO, device or socket.
        match open_at(dir, name, libc::O_PATH, 0, true) {
            Ok(file) => Ok(Some(from_metadata(&file)?)),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }
    #[cfg(target_os = "macos")]
    {
        let mut out = MaybeUninit::<libc::stat>::uninit();
        // SAFETY: the directory and name are live and out is writable.
        let result = cvt(unsafe {
            libc::fstatat(dir.0.as_raw_fd(), name.as_ptr(), out.as_mut_ptr(), libc::AT_SYMLINK_NOFOLLOW)
        });
        match result {
            Ok(_) => {
                // SAFETY: a successful fstatat initialized out.
                let m = unsafe { out.assume_init() };
                Ok(Some(Entry {
                    dev: (m.st_dev as u32).into(),
                    ino: m.st_ino,
                    mode: m.st_mode.into(),
                    uid: m.st_uid,
                    links: m.st_nlink.into(),
                    bytes: m.st_size.max(0) as u64,
                    allocated: (m.st_blocks.max(0) as u64).saturating_mul(512),
                    modified: (m.st_mtime, m.st_mtime_nsec),
                    changed: (m.st_ctime, m.st_ctime_nsec),
                }))
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }
}

fn from_metadata(file: &File) -> Result<Entry> {
    let m = file.metadata()?;
    Ok(Entry {
        dev: m.dev(),
        ino: m.ino(),
        mode: m.mode(),
        uid: m.uid(),
        links: m.nlink(),
        bytes: m.size(),
        allocated: m.blocks().saturating_mul(512),
        modified: (m.mtime(), m.mtime_nsec()),
        changed: (m.ctime(), m.ctime_nsec()),
    })
}
