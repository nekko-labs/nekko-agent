//! A project's own icon, for the small avatar on each agent row
//! (`workspace:icon`, spec/agents/project-avatars-on-agent-rows.md).
//!
//! The icon is read from the repository itself, never chosen in the app: the
//! first of [`ICON_FILES`] that exists, is small enough and really is the
//! image its name says. To change a project's avatar, change that file.

use crate::files::{base64, has_signature, image_mime};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

/// Where a project's icon is looked for, in order, relative to its folder.
/// The repo's own explicit icon first, then the places web, desktop and phone
/// projects keep theirs.
pub const ICON_FILES: &[&str] = &[
    "icon.svg",
    "icon.png",
    "logo.svg",
    "logo.png",
    ".github/icon.svg",
    ".github/icon.png",
    ".github/logo.svg",
    ".github/logo.png",
    "assets/icon.svg",
    "assets/icon.png",
    "assets/logo.svg",
    "assets/logo.png",
    "assets/images/icon.png",
    "public/icon.svg",
    "public/icon.png",
    "public/logo.svg",
    "public/logo.png",
    "public/favicon.svg",
    "public/apple-touch-icon.png",
    "public/icon-512.png",
    "public/favicon.png",
    "app/icon.svg",
    "app/icon.png",
    "src/app/icon.svg",
    "src/app/icon.png",
    "static/favicon.svg",
    "static/favicon.png",
    "build/icon.png",
    "resources/icon.png",
    "docs/logo.svg",
    "docs/logo.png",
    "favicon.svg",
    "favicon.png",
    // Monorepos keep their icon in an app, not at the root.
    "apps/web/public/favicon.svg",
    "apps/web/public/icon.svg",
    "apps/web/public/favicon.png",
    "apps/site/public/favicon.svg",
    "apps/website/favicon.svg",
    "apps/desktop/build/icon.svg",
    "apps/desktop/build/icon.png",
    "web/public/favicon.svg",
];

/// How long a project's icon answer is reused before the files are read again.
const FRESH: std::time::Duration = std::time::Duration::from_secs(120);

/// [`project_icon`], answered from memory for a couple of minutes, so every
/// chat in the same repository shares one read of its icon.
pub fn cached_project_icon(root: &Path) -> Value {
    let cache = icon_cache();
    if let Some((at, icon)) = cache.lock().ok().and_then(|c| c.get(root).cloned())
        && at.elapsed() < FRESH
    {
        return icon;
    }
    let icon = project_icon(root);
    if let Ok(mut c) = cache.lock() {
        c.insert(root.to_path_buf(), (Instant::now(), icon.clone()));
    }
    icon
}

fn icon_cache() -> &'static Mutex<HashMap<PathBuf, (Instant, Value)>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, (Instant, Value)>>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

/// An explicit local publish changed this checkout's answer.
pub fn invalidate_project_icon(root: &Path) {
    if let Ok(mut cache) = icon_cache().lock() {
        cache.retain(|path, _| path != root && path.canonicalize().ok().as_deref() != Some(root));
    }
}

/// A raster icon above this is skipped: an avatar needs a few kilobytes.
const MAX_RASTER: u64 = 1_000_000;
/// An SVG above this is skipped too.
const MAX_SVG: u64 = 256_000;

/// The project's icon as `{ dataUrl, file }`, or Null when it has none.
/// `file` is the path relative to `root`, with forward slashes.
pub fn project_icon(root: &Path) -> Value {
    let Ok(root) = root.canonicalize() else { return Value::Null };
    ICON_FILES
        .iter()
        .find_map(|rel| {
            let candidate = root.join(rel);
            let target = candidate.canonicalize().ok()?;
            if !target.starts_with(&root) {
                return None;
            }
            read_icon(&target, rel).map(|data_url| json!({ "dataUrl": data_url, "file": rel }))
        })
        .unwrap_or(Value::Null)
}

fn read_icon(path: &Path, name: &str) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    if name.to_lowercase().ends_with(".svg") {
        if meta.len() > MAX_SVG {
            return None;
        }
        let text = std::fs::read_to_string(path).ok()?;
        // Drawn through an <img>, where an SVG runs no script and loads nothing,
        // so only its shape is checked: it has to be an SVG document.
        if !text.contains("<svg") {
            return None;
        }
        return Some(format!("data:image/svg+xml;base64,{}", base64(text.as_bytes())));
    }
    let mime = image_mime(name)?;
    if meta.len() > MAX_RASTER {
        return None;
    }
    let buf = std::fs::read(path).ok()?;
    has_signature(mime, &buf).then(|| format!("data:{mime};base64,{}", base64(&buf)))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = &[137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13];

    #[test]
    fn no_folder_or_no_icon_is_null() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(project_icon(&dir.path().join("missing")), Value::Null);
        assert_eq!(project_icon(dir.path()), Value::Null);
    }

    #[test]
    fn takes_the_first_listed_icon() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("public")).unwrap();
        std::fs::write(dir.path().join("public/favicon.png"), PNG).unwrap();
        std::fs::write(dir.path().join("logo.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>").unwrap();
        let icon = project_icon(dir.path());
        assert_eq!(icon["file"], "logo.svg");
        assert!(icon["dataUrl"].as_str().unwrap().starts_with("data:image/svg+xml;base64,"));
    }

    #[test]
    fn skips_a_file_that_is_not_the_image_its_name_says() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("icon.png"), b"not a png").unwrap();
        std::fs::write(dir.path().join("icon.svg"), "hello").unwrap();
        std::fs::create_dir_all(dir.path().join(".github")).unwrap();
        std::fs::write(dir.path().join(".github/icon.png"), PNG).unwrap();
        let icon = project_icon(dir.path());
        assert_eq!(icon["file"], ".github/icon.png");
        assert!(icon["dataUrl"].as_str().unwrap().starts_with("data:image/png;base64,"));
    }

    #[test]
    fn finds_a_monorepo_app_icon() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("apps/web/public")).unwrap();
        std::fs::write(dir.path().join("apps/web/public/favicon.svg"), "<svg/>").unwrap();
        assert_eq!(cached_project_icon(&dir.path().canonicalize().unwrap())["file"], "apps/web/public/favicon.svg");
    }

    #[test]
    fn skips_an_oversized_icon() {
        let dir = tempfile::tempdir().unwrap();
        let mut big = PNG.to_vec();
        big.resize(MAX_RASTER as usize + 1, 0);
        std::fs::write(dir.path().join("icon.png"), big).unwrap();
        assert_eq!(project_icon(dir.path()), Value::Null);
    }
}
