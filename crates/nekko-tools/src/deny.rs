//! The deny set: paths a chat's tools may never reach, whatever the sandbox
//! mode and whatever the user approved (Profiles, `spec/platform/profiles.md`,
//! "Enforcement" layer 2, and decision 0078).
//!
//! A model running in one profile must not reach another profile's content.
//! The daemon lists what belongs to other profiles (their folders under
//! `profiles/`, folders added only to them) and the file tools check it
//! before the jail, the read-only roots, the folder prompt and every sandbox
//! mode: a hit is a hard refusal, never a prompt, because an approval in this
//! profile must not grant another profile's content.
//!
//! A path is compared in every spelling that can name the same file:
//!
//! - as written, with `.` and `..` resolved and a Windows `\\?\`, `\\.\` or
//!   `\??\` prefix (and its `UNC\` form) taken off;
//! - where it really is: the deepest existing ancestor canonicalized (links,
//!   junctions and 8.3 short names resolved, see [`real_location`]), with the
//!   part that does not exist yet (a write target) appended;
//! - on Windows, with 8.3 short names expanded by `GetLongPathNameW` as well,
//!   which works where canonicalizing cannot open the file (another process
//!   holds it without sharing).
//!
//! Comparison folds case on Windows and macOS, whose file systems ignore it.
//! On Windows, trailing dots and spaces in a name (which Win32 drops) and a
//! `:stream` suffix (an alternate data stream of the same file) are dropped too.
//! A path is denied when any of its spellings is inside any spelling of a root.
//!
//! Spellings cannot catch every alias: a share of a local folder
//! (`\\localhost\C$\...`), `\\?\GLOBALROOT\...` or a Linux bind mount names
//! the same folder under a path no string rule maps back. So each root's file
//! identity (volume and file index on Windows, device and inode elsewhere) is
//! kept too, and a path whose existing part has the root as an ancestor, by
//! identity, is denied as well.

use crate::nodefs::DirEntry;
use crate::path::native;
use crate::sandbox::real_location;
use std::path::Path;

/// Why a path was refused: the root it fell under. For the app's own UI only
/// (the tool row that says which profile the path belongs to): what the model
/// reads never names the root, its owner, or that another profile exists.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DenyHit {
    /// The denied root the path is inside, as it was added.
    pub root: String,
    /// Whose it is, as the caller labelled it (a profile id). UI only.
    pub owner: Option<String>,
}

/// One denied root, in every spelling it was found under.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Entry {
    keys: Vec<String>,
    /// The root's file identity, when it existed as it was added.
    id: Option<FileId>,
    /// The identities of the root and every folder above it: a sweep of any
    /// of them reaches the root.
    above: Vec<FileId>,
    hit: DenyHit,
}

/// Paths no tool may reach in this chat. Empty by default, which changes
/// nothing. Roots are resolved once, when added.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct DenySet {
    entries: Vec<Entry>,
}

impl DenySet {
    /// An empty set: denies nothing.
    pub fn new() -> Self {
        Self::default()
    }

    /// A set of `(root, owner)` pairs. Roots should be absolute; an empty one is skipped.
    pub fn from_roots<I, S>(roots: I) -> Self
    where
        I: IntoIterator<Item = (S, Option<String>)>,
        S: AsRef<str>,
    {
        let mut set = Self::new();
        for (root, owner) in roots {
            set.add(root.as_ref(), owner);
        }
        set
    }

    /// Deny `root` and everything under it. `owner` (a profile id) travels in
    /// [`DenyHit`] for the UI. An empty root is skipped: resolved, it would
    /// name the process's working directory.
    pub fn add(&mut self, root: &str, owner: Option<String>) {
        if root.trim().is_empty() {
            return;
        }
        let keys = spellings(root);
        let lexical = lexical(root);
        let id = file_id(Path::new(&lexical));
        let above = if id.is_some() { ancestor_ids(&lexical) } else { Vec::new() };
        self.entries.push(Entry { keys, id, above, hit: DenyHit { root: root.to_string(), owner } });
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// The roots, as added.
    pub fn roots(&self) -> impl Iterator<Item = &DenyHit> {
        self.entries.iter().map(|e| &e.hit)
    }

    /// Whether `path` (absolute) is a denied root or inside one, in any of
    /// its spellings (see the module docs).
    pub fn denies(&self, path: &str) -> Option<DenyHit> {
        if self.is_empty() || path.is_empty() {
            return None;
        }
        if let Some(hit) = spellings(path).iter().find_map(|k| self.hit_for_key(k)) {
            return Some(hit.clone());
        }
        // By identity: the root is the path, or a folder above it.
        if !self.entries.iter().any(|e| e.id.is_some()) {
            return None;
        }
        let ids = ancestor_ids(&lexical(path));
        self.entries.iter().find(|e| e.id.is_some_and(|id| ids.contains(&id))).map(|e| e.hit.clone())
    }

    /// A denied root inside `dir` (or `dir` itself, or a root above it): what a
    /// recursive delete or a sweep of `dir` would reach.
    pub fn reaches_into(&self, dir: &str) -> Option<DenyHit> {
        if self.is_empty() || dir.is_empty() {
            return None;
        }
        let dir_keys = spellings(dir);
        let by_name = self.entries.iter().find(|e| e.keys.iter().any(|r| dir_keys.iter().any(|d| under(d, r))));
        if let Some(e) = by_name {
            return Some(e.hit.clone());
        }
        if let Some(id) = file_id(Path::new(&lexical(dir)))
            && let Some(e) = self.entries.iter().find(|e| e.above.contains(&id))
        {
            return Some(e.hit.clone());
        }
        self.denies(dir)
    }

    /// For the walkers: whether a directory entry is denied, given its path as
    /// walked and where it really is (`real_full`, the walk root's real
    /// location joined with the same names). Both are already absolute and
    /// normalized. A link (which may point anywhere) is resolved, and a
    /// folder is compared by identity, since the walk may have started from
    /// an alias of a folder that holds a root.
    pub(crate) fn hides_entry(&self, full: &str, real_full: &str, entry: &DirEntry) -> bool {
        if self.hit_for_key(&key(full)).is_some() || self.hit_for_key(&key(real_full)).is_some() {
            return true;
        }
        if !entry.is_dir && !entry.is_file {
            return self.denies(full).is_some();
        }
        entry.is_dir
            && self.entries.iter().any(|e| e.id.is_some())
            && file_id(Path::new(full)).is_some_and(|id| self.entries.iter().any(|e| e.id == Some(id)))
    }

    fn hit_for_key(&self, k: &str) -> Option<&DenyHit> {
        self.entries.iter().find(|e| e.keys.iter().any(|r| under(r, k))).map(|e| &e.hit)
    }
}

/// A file's identity: the same for every path that names it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct FileId(u64, u64);

#[cfg(unix)]
fn file_id(p: &Path) -> Option<FileId> {
    use std::os::unix::fs::MetadataExt;
    let m = std::fs::metadata(p).ok()?;
    Some(FileId(m.dev(), m.ino()))
}

#[cfg(windows)]
fn file_id(p: &Path) -> Option<FileId> {
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS, GetFileInformationByHandle,
    };
    // No access asked for, so a file another process holds still opens; backup
    // semantics, so a folder opens too.
    let file = std::fs::OpenOptions::new().access_mode(0).custom_flags(FILE_FLAG_BACKUP_SEMANTICS).open(p).ok()?;
    // SAFETY: an all-zero BY_HANDLE_FILE_INFORMATION is a valid value to be overwritten.
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    // SAFETY: the handle is open for the call, and `info` is a valid out pointer.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle() as _, &mut info) } == 0 {
        return None;
    }
    let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    Some(FileId(u64::from(info.dwVolumeSerialNumber), index))
}

#[cfg(not(any(unix, windows)))]
fn file_id(_: &Path) -> Option<FileId> {
    None
}

/// Filesystem volume and file number, when the platform can obtain both.
pub fn filesystem_file_id(path: &Path) -> Option<(u64, u64)> {
    file_id(path).map(|FileId(volume, file)| (volume, file))
}

/// The identities of `p` and every folder above it that exists.
fn ancestor_ids(p: &str) -> Vec<FileId> {
    Path::new(p).ancestors().filter_map(file_id).collect()
}

/// `p` resolved, with a Windows device prefix taken off.
fn lexical(p: &str) -> String {
    native::resolve(&[&strip_device_prefix(p)])
}

const SEP: char = if cfg!(windows) { '\\' } else { '/' };

/// `p` is `root` or inside it, both as [`key`]s.
fn under(root: &str, p: &str) -> bool {
    p == root
        || (p.len() > root.len() && p.starts_with(root) && (root.ends_with(SEP) || p[root.len()..].starts_with(SEP)))
}

/// Every spelling of an absolute path that names the same file, as [`key`]s.
fn spellings(p: &str) -> Vec<String> {
    let lexical = lexical(p);
    let mut out = vec![key(&lexical)];
    let mut push = |s: String| {
        let k = key(&strip_device_prefix(&s));
        if !out.contains(&k) {
            out.push(k);
        }
    };
    if let Some(long) = long_location(&lexical) {
        push(long);
    }
    push(real_location(&lexical));
    out
}

/// Short names are a Windows thing.
#[cfg(not(windows))]
fn long_location(_: &str) -> Option<String> {
    None
}

/// A Windows path with its `\\?\`, `\\.\` or `\??\` prefix taken off
/// (`\\?\UNC\server\share` is `\\server\share`). Other forms, and every path
/// off Windows, are returned as they are.
fn strip_device_prefix(p: &str) -> String {
    if !cfg!(windows) {
        return p.to_string();
    }
    let s = p.replace('/', "\\");
    for prefix in [r"\\?\", r"\\.\", r"\??\"] {
        let Some(rest) = s.strip_prefix(prefix) else { continue };
        if rest.len() >= 4 && rest[..4].eq_ignore_ascii_case(r"UNC\") {
            return format!(r"\\{}", &rest[4..]);
        }
        let b = rest.as_bytes();
        if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
            return rest.to_string();
        }
    }
    s
}

/// A resolved path in the form the deny set compares: no trailing separator
/// (but a root keeps its own), case folded where the file system ignores
/// case, and on Windows each name without the trailing dots and spaces Win32
/// drops or a `:stream` suffix.
fn key(p: &str) -> String {
    #[cfg(windows)]
    let s = {
        let s = p.replace('/', "\\");
        let mut out = String::with_capacity(s.len());
        for (i, part) in s.split('\\').enumerate() {
            if i > 0 {
                out.push('\\');
            }
            // The first part is the drive (`C:`) or empty (UNC, rooted).
            let part = if i == 0 { part } else { part.split(':').next().unwrap_or(part) };
            let trimmed = part.trim_end_matches(['.', ' ']);
            out.push_str(if trimmed.is_empty() { part } else { trimmed });
        }
        out
    };
    #[cfg(not(windows))]
    let s = p.to_string();
    let mut s = if cfg!(any(windows, target_os = "macos")) { s.to_lowercase() } else { s };
    while s.len() > 1 && s.ends_with(SEP) && !is_root(&s) {
        s.pop();
    }
    s
}

/// `/`, `C:\`, `\\server\share\`: a path whose parent is itself.
fn is_root(s: &str) -> bool {
    native::dirname(s) == s || native::dirname(s.trim_end_matches(SEP)) == s
}

/// On Windows, `p` with 8.3 short names expanded (`GetLongPathNameW`) for its
/// deepest existing ancestor, the rest appended as given. `None` when no
/// name in it could be a short name, or no ancestor could be expanded.
#[cfg(windows)]
fn long_location(p: &str) -> Option<String> {
    use std::path::Path;
    // A short name always has a `~`.
    if !p.contains('~') {
        return None;
    }
    let mut existing = Path::new(p);
    let mut rest: Vec<&std::ffi::OsStr> = Vec::new();
    loop {
        if let Some(long) = get_long_path_name(existing) {
            let mut out = long;
            for part in rest.iter().rev() {
                out.push(part);
            }
            return Some(out.to_string_lossy().into_owned());
        }
        match (existing.file_name(), existing.parent()) {
            (Some(name), Some(parent)) => {
                rest.push(name);
                existing = parent;
            }
            _ => return None,
        }
    }
}

#[cfg(windows)]
fn get_long_path_name(p: &std::path::Path) -> Option<std::path::PathBuf> {
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use windows_sys::Win32::Storage::FileSystem::GetLongPathNameW;
    let wide: Vec<u16> = p.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    // SAFETY: `wide` is NUL-terminated; a null buffer of size 0 asks for the length.
    let needed = unsafe { GetLongPathNameW(wide.as_ptr(), std::ptr::null_mut(), 0) };
    if needed == 0 {
        return None;
    }
    let mut buf = vec![0u16; needed as usize];
    // SAFETY: `buf` holds `needed` units, the length the first call asked for.
    let written = unsafe { GetLongPathNameW(wide.as_ptr(), buf.as_mut_ptr(), needed) };
    if written == 0 || written >= needed {
        return None;
    }
    buf.truncate(written as usize);
    Some(std::path::PathBuf::from(OsString::from_wide(&buf)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_empty_set_denies_nothing() {
        let set = DenySet::new();
        assert!(set.is_empty());
        assert_eq!(set.denies(&native::resolve(&["/"])), None);
        assert_eq!(set.reaches_into(&native::resolve(&["/"])), None);
        let mut skipped = DenySet::new();
        skipped.add("  ", None);
        assert!(skipped.is_empty(), "an empty root would deny the working directory");
    }

    #[test]
    fn a_root_and_everything_under_it_is_denied_but_not_a_sibling_with_a_shared_prefix() {
        let base = std::env::temp_dir().join(format!("nekko-deny-unit-{}", std::process::id()));
        let root = base.join("work");
        let root_s = root.to_string_lossy().into_owned();
        let set = DenySet::from_roots([(root_s.as_str(), Some("p_work".to_string()))]);
        let hit = set.denies(&root.join("a").join("b.txt").to_string_lossy()).expect("inside");
        assert_eq!(hit.owner.as_deref(), Some("p_work"));
        assert!(set.denies(&root_s).is_some());
        assert!(set.denies(&format!("{root_s}{SEP}")).is_some());
        assert!(set.denies(&base.join("work2").to_string_lossy()).is_none());
        assert!(set.denies(&base.join("wor").to_string_lossy()).is_none());
        assert!(set.denies(&base.to_string_lossy()).is_none());
        // `..` out of a sibling and back in is still inside.
        let sneaky = format!("{}{SEP}..{SEP}work{SEP}x", base.join("other").to_string_lossy());
        assert!(set.denies(&sneaky).is_some());
        // A sweep of the parent reaches into it; a sweep of a sibling does not.
        assert!(set.reaches_into(&base.to_string_lossy()).is_some());
        assert!(set.reaches_into(&base.join("other").to_string_lossy()).is_none());
    }

    #[cfg(windows)]
    #[test]
    fn windows_spellings_name_the_same_root() {
        let set = DenySet::from_roots([(r"C:\Data\Profiles\Work", None)]);
        for p in [
            r"C:\Data\Profiles\Work\notes.txt",
            r"c:\data\PROFILES\work\notes.txt",
            r"C:/Data/Profiles/Work/notes.txt",
            r"\\?\C:\Data\Profiles\Work\notes.txt",
            r"\\.\C:\Data\Profiles\Work\notes.txt",
            r"\??\C:\Data\Profiles\Work\notes.txt",
            r"//?/C:/Data/Profiles/Work/notes.txt",
            r"C:\Data\Profiles\Work.\notes.txt",
            r"C:\Data\Profiles\Work \notes.txt",
            r"C:\Data\Profiles\Work::$INDEX_ALLOCATION\notes.txt",
            r"C:\Data\Profiles\Work:stream",
            r"C:\Data\Profiles\Other\..\Work\notes.txt",
            r"C:\Data\Profiles\.\Work",
        ] {
            assert!(set.denies(p).is_some(), "{p}");
        }
        for p in [r"C:\Data\Profiles\Workshop\a", r"C:\Data\Profiles", r"D:\Data\Profiles\Work\a"] {
            assert!(set.denies(p).is_none(), "{p}");
        }
        let unc = DenySet::from_roots([(r"\\server\share\Work", None)]);
        for p in [r"\\server\share\Work\a", r"\\?\UNC\server\share\Work\a", r"\\?\unc\SERVER\share\work\a"] {
            assert!(unc.denies(p).is_some(), "{p}");
        }
        assert!(unc.denies(r"\\server\share\Workshop").is_none());
        // A drive root denies the whole drive.
        let drive = DenySet::from_roots([(r"E:\", None)]);
        assert!(drive.denies(r"E:\a\b").is_some());
        assert!(drive.denies(r"e:\").is_some());
        assert!(drive.denies(r"C:\a").is_none());
    }

    #[cfg(not(windows))]
    #[test]
    fn posix_spellings_name_the_same_root() {
        let set = DenySet::from_roots([("/data/profiles/Work", None)]);
        assert!(set.denies("/data/profiles/Work/a").is_some());
        assert!(set.denies("/data/profiles/./Work/a").is_some());
        assert!(set.denies("/data/profiles/x/../Work/a").is_some());
        assert!(set.denies("//data//profiles//Work").is_some());
        assert!(set.denies("/data/profiles/Workshop").is_none());
        // Case only matters where the file system keeps it.
        assert_eq!(set.denies("/data/profiles/work/a").is_some(), cfg!(target_os = "macos"));
    }
}
