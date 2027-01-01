//! This computer's own copy of every file a reply shows, kept with the chat.
//!
//! A reply shows a screenshot or links a report, and then the file goes: its git worktree is
//! removed after the merge (`git worktree remove` deletes ignored files without a word), a temp
//! folder is cleared, a build is cleaned. The chat still names it, on this computer and on every
//! other one, so each file is copied here as the turn that shows it ends, and a read that finds
//! nothing at the path uses the copy. Nekko Cloud keeps its copy for as long as this one exists
//! (`Cloud::set_kept_files`), so the account's other devices can open it too.
//!
//! `reply-files/<chat>/<path hash>/<file name>`: one copy per path, replaced when a later turn
//! shows a changed file. The copies go when the chat is deleted or made incognito. Never a secret
//! file (`made_files::linked` leaves them out), nothing over [`MAX_FILE`], and [`MAX_TOTAL`] in
//! all: the copies kept longest go first.

use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

/// The folder in a profile's data.
pub const FOLDER: &str = "reply-files";
/// The largest picture the app draws a preview of (`files::read_image_thumbnail`).
const MAX_FILE: u64 = 32_000_000;
const MAX_TOTAL: u64 = 2_000_000_000;

fn key(path: &str) -> String {
    let path = path.replace('\\', "/");
    // Windows and macOS name one file in any case; a reply may too.
    let path = if cfg!(any(windows, target_os = "macos")) { path.to_lowercase() } else { path };
    Sha256::digest(path.as_bytes()).iter().take(16).map(|b| format!("{b:02x}")).collect()
}

/// A chat id is a folder name here, never a path.
fn chat_dir(data: &Path, chat: &str) -> Option<PathBuf> {
    let safe = !chat.is_empty() && chat.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    safe.then(|| data.join(FOLDER).join(chat))
}

/// The one file in a copy's folder. A name starting with a dot is a copy that never finished.
fn copy_in(dir: &Path) -> Option<PathBuf> {
    std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .find(|e| !e.file_name().to_string_lossy().starts_with('.') && e.path().is_file())
        .map(|e| e.path())
}

/// Copy the files a turn of `chat` showed: the path each link reads as, and where the file is. Both
/// find the copy later. One that can't be copied is left out: it is a courtesy to the reply.
pub fn keep(data: &Path, chat: &str, files: impl IntoIterator<Item = (String, String)>) {
    let Some(dir) = chat_dir(data, chat) else { return };
    let mut wrote = false;
    for (link, path) in files {
        wrote |= keep_one(&dir, &path, &path).unwrap_or(false);
        if link != path {
            wrote |= keep_one(&dir, &link, &path).unwrap_or(false);
        }
    }
    if wrote {
        prune(data, MAX_TOTAL);
    }
}

fn keep_one(dir: &Path, named: &str, path: &str) -> std::io::Result<bool> {
    let meta = std::fs::metadata(path)?;
    let Some(name) = Path::new(path).file_name().filter(|n| !n.to_string_lossy().starts_with('.')) else {
        return Ok(false);
    };
    if !meta.is_file() || meta.len() > MAX_FILE {
        return Ok(false);
    }
    let dir = dir.join(key(named));
    let modified = meta.modified()?;
    if let Some(had) = copy_in(&dir).and_then(|p| p.metadata().ok())
        && had.len() == meta.len()
        && had.modified().is_ok_and(|m| m == modified)
    {
        return Ok(false);
    }
    std::fs::create_dir_all(&dir)?;
    let part = dir.join(".part");
    // A read-only leftover would refuse the next copy.
    let _ = std::fs::remove_file(&part);
    let mut from = std::fs::File::open(path)?;
    let mut to = std::fs::File::create(&part)?;
    std::io::copy(&mut from, &mut to)?;
    // The original's time: the same file is then not copied, or sent to Nekko Cloud, twice.
    to.set_modified(modified)?;
    drop(to);
    std::fs::rename(&part, dir.join(name))?;
    let _ = std::fs::remove_file(dir.join(".still"));
    Ok(true)
}

/// The kept copy of `path` when nothing is there any more, the newest when several chats have one.
/// None while the path exists: a copy never stands in for a file that is there.
pub fn find(data: &Path, path: &str) -> Option<PathBuf> {
    match std::fs::symlink_metadata(path) {
        Err(e) if matches!(e.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory) => {}
        _ => return None,
    }
    let key = key(path);
    std::fs::read_dir(data.join(FOLDER))
        .ok()?
        .flatten()
        .filter_map(|chat| copy_in(&chat.path().join(&key)))
        .max_by_key(|p| p.metadata().and_then(|m| m.modified()).unwrap_or(SystemTime::UNIX_EPOCH))
}

/// The path to read for `path`: itself, or its kept copy once it is gone.
pub fn or_kept(data: &Path, path: String) -> String {
    find(data, &path).map(|p| p.to_string_lossy().into_owned()).unwrap_or(path)
}

/// Persist a card only alongside a copy the app already keeps. Never create
/// a copy for an unkept (including private) file just because a card appeared.
/// Hidden entries are not originals; deletion, pruning and incognito remove both.
pub fn thumbnail(data: &Path, named: &str, chat: &str) -> Result<serde_json::Value, String> {
    use nekko_workspace::files::read_image_thumbnail;
    let path = Path::new(named);
    if !path.is_absolute() || named.starts_with('\\') || named.starts_with("//") {
        return read_image_thumbnail(named);
    }
    let source = find(data, named).unwrap_or_else(|| path.to_owned());
    let Some(copy) = chat_dir(data, chat).and_then(|dir| copy_in(&dir.join(key(named)))) else {
        return read_image_thumbnail(&source.to_string_lossy());
    };
    let Some(dir) = copy.parent() else {
        return read_image_thumbnail(named);
    };
    let cache = dir.join(".still");
    let version = |p: &Path| -> Option<String> {
        let meta = p.metadata().ok()?;
        let stamp = meta.modified().ok()?.duration_since(SystemTime::UNIX_EPOCH).ok()?.as_nanos();
        Some(format!("{}:{stamp}", meta.len()))
    };
    let rev = version(&source);
    if rev.is_none() || version(&copy) != rev {
        return read_image_thumbnail(&source.to_string_lossy());
    }
    if rev.is_some()
        && cache.metadata().is_ok_and(|m| m.len() < 700_000)
        && let Ok(raw) = std::fs::read(&cache)
        && let Ok((stored, value)) = serde_json::from_slice::<(Option<String>, serde_json::Value)>(&raw)
        && stored == rev
        && value["imageDataUrl"].as_str().is_some_and(|s| s.starts_with("data:image/webp;base64,"))
    {
        return Ok(value);
    }
    let value = read_image_thumbnail(&source.to_string_lossy())?;
    if rev == version(&source)
        && rev == version(&copy)
        && value["imageDataUrl"].is_string()
        && let Ok(raw) = serde_json::to_vec(&(&rev, &value))
        && raw.len() < 700_000
    {
        let opts =
            nekko_js::fs::AtomicWrite { mode: nekko_js::fs::Mode::Private, create_dir: false, ..Default::default() };
        let _ = nekko_js::fs::atomic_write(&cache, &raw, opts);
    }
    Ok(value)
}

/// The chat is gone, or keeps nothing any more.
pub fn forget(data: &Path, chat: &str) {
    if let Some(dir) = chat_dir(data, chat) {
        let _ = std::fs::remove_dir_all(dir);
    }
}

fn prune(data: &Path, max: u64) {
    let mut copies = Vec::new();
    for chat in std::fs::read_dir(data.join(FOLDER)).into_iter().flatten().flatten() {
        for dir in std::fs::read_dir(chat.path()).into_iter().flatten().flatten() {
            // The folder's own time is when the copy was made; the file carries the original's.
            let at = dir.metadata().and_then(|m| m.modified()).unwrap_or(SystemTime::UNIX_EPOCH);
            let size = copy_in(&dir.path()).and_then(|p| p.metadata().ok()).map_or(0, |m| m.len());
            let still = dir.path().join(".still").metadata().map_or(0, |m| m.len());
            copies.push((at, size + still, dir.path()));
        }
    }
    let mut total: u64 = copies.iter().map(|c| c.1).sum();
    copies.sort();
    for (_, size, dir) in copies {
        if total <= max {
            break;
        }
        if std::fs::remove_dir_all(&dir).is_ok() {
            total -= size;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn made(dir: &Path, name: &str, text: &str) -> String {
        let path = dir.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, text).unwrap();
        path.to_string_lossy().into_owned()
    }

    #[test]
    fn a_chat_still_lives_only_with_its_kept_revision() {
        let data = tempfile::tempdir().unwrap();
        let dir = data.path();
        let path = dir.join("image.png");
        let name = path.to_string_lossy().into_owned();
        image::RgbaImage::new(12, 10).save(&path).unwrap();
        let first = thumbnail(dir, &name, "chat").unwrap();
        assert!(first["imageDataUrl"].is_string());
        assert!(!dir.join(FOLDER).exists());
        keep(dir, "chat", [(name.clone(), name.clone())]);
        let still = chat_dir(dir, "chat").unwrap().join(key(&name)).join(".still");
        assert_eq!(thumbnail(dir, &name, "chat").unwrap(), first);
        assert!(still.is_file());
        image::RgbaImage::new(35, 25).save(&path).unwrap();
        assert_ne!(thumbnail(dir, &name, "chat").unwrap(), first);
        std::fs::remove_file(&path).unwrap();
        assert_eq!(thumbnail(dir, &name, "chat").unwrap(), first);
        forget(dir, "chat");
        assert!(!still.exists());
    }

    #[test]
    fn a_file_a_reply_showed_outlives_its_worktree() {
        let (data, repo) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let shot = made(repo.path(), "wt/.shots/after.png", "one");
        keep(data.path(), "s_1", [(shot.clone(), shot.clone())]);
        assert_eq!(find(data.path(), &shot), None, "the file itself while it is there");
        std::fs::remove_dir_all(repo.path().join("wt")).unwrap();
        let copy = find(data.path(), &shot).unwrap();
        assert_eq!(copy.file_name().unwrap(), "after.png", "the name says how to read it");
        assert_eq!(std::fs::read_to_string(copy).unwrap(), "one");
        assert_eq!(find(data.path(), &repo.path().join("wt/other.png").to_string_lossy()), None);
        forget(data.path(), "s_1");
        assert_eq!(find(data.path(), &shot), None);
        // A link that read as another path (a file one project down) finds the same copy.
        let doc = made(repo.path(), "shop/reports/a.md", "two");
        let link = repo.path().join("reports/a.md").to_string_lossy().into_owned();
        keep(data.path(), "s_1", [(link.clone(), doc.clone())]);
        std::fs::remove_file(&doc).unwrap();
        assert!(find(data.path(), &link).is_some() && find(data.path(), &doc).is_some());
    }

    #[test]
    fn a_later_turn_replaces_the_copy_and_an_unchanged_file_is_left() {
        let (data, repo) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let doc = made(repo.path(), "a.md", "one");
        let dir = chat_dir(data.path(), "s_1").unwrap();
        assert!(keep_one(&dir, &doc, &doc).unwrap());
        assert!(!keep_one(&dir, &doc, &doc).unwrap());
        made(repo.path(), "a.md", "two, longer");
        assert!(keep_one(&dir, &doc, &doc).unwrap());
        std::fs::remove_file(&doc).unwrap();
        assert_eq!(std::fs::read_to_string(find(data.path(), &doc).unwrap()).unwrap(), "two, longer");
        // Gone before a later turn ends: the copy stays.
        keep(data.path(), "s_1", [(doc.clone(), doc.clone())]);
        assert!(find(data.path(), &doc).is_some());
    }

    #[test]
    fn the_oldest_copies_go_first_and_a_chat_id_is_never_a_path() {
        let (data, repo) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (a, b) = (made(repo.path(), "a.md", "12345"), made(repo.path(), "b.md", "12345"));
        keep(data.path(), "s_1", [(a.clone(), a.clone())]);
        std::thread::sleep(std::time::Duration::from_millis(20));
        keep(data.path(), "s_2", [(b.clone(), b.clone())]);
        prune(data.path(), 5);
        std::fs::remove_file(&a).unwrap();
        std::fs::remove_file(&b).unwrap();
        assert!(find(data.path(), &a).is_none());
        assert!(find(data.path(), &b).is_some());
        for bad in ["", "..", "../x", "a/b"] {
            assert!(chat_dir(data.path(), bad).is_none(), "{bad}");
        }
    }
}
