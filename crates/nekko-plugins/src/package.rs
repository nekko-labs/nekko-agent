//! Reading a `.nekko` zip: its entries are checked from the headers before
//! any byte is unpacked, then the manifest is read, the files it names are
//! looked for, and the signatures are checked.
//!
//! Nothing is written to disk here; installing is the plugin manager's job.
//! The whole package is held in memory, which the size limit keeps small.

use crate::checks::safe_package_path;
use crate::consent::{Consent, consent, skill_programs_words};
use crate::manifest::{
    Level, LevelReason, MANIFEST_FILE, MAX_PACKAGE_BYTES, Manifest, Reserved, level_reasons, parse_manifest,
};
use crate::signatures::{Verification, verify};
use p256::ecdsa::VerifyingKey;
use std::collections::{BTreeMap, BTreeSet};
use std::io::{Read, Seek};

/// The most files a package may hold.
pub const MAX_ENTRIES: usize = 2_000;

/// A file in the zip, as its header describes it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub path: String,
    /// The unpacked size the header declares. Reading never trusts it.
    pub size: u64,
    pub symlink: bool,
    pub encrypted: bool,
}

/// A package that passed every check.
#[derive(Clone, Debug)]
pub struct Package {
    pub manifest: Manifest,
    /// Every file, by path inside the package.
    pub files: BTreeMap<String, Vec<u8>>,
    /// Whether a trusted key signed exactly these files.
    pub signature: Verification,
    /// The programs its skills bring ([`crate::skill_files`]), which make it Full access.
    pub skill_programs: Vec<String>,
}

impl Package {
    /// Why the plugin sits at its level, highest first: what the manifest says, and what its skills' files are.
    pub fn level_reasons(&self) -> Vec<LevelReason> {
        let mut out = level_reasons(&self.manifest.contributes, &self.manifest.permissions);
        if !self.skill_programs.is_empty() {
            out.insert(0, LevelReason { level: Level::Full, because: SKILL_PROGRAMS.to_string() });
        }
        out
    }

    /// The consent sheet: the manifest's lines, and the programs its skills bring.
    pub fn consent(&self) -> Consent {
        let mut c = consent(&self.manifest);
        if let Some(line) = skill_programs_words(&self.skill_programs) {
            c.runs.push(line);
        }
        c
    }
}

const SKILL_PROGRAMS: &str = "skills with scripts or other programs";

/// Problems with a package's entries, from the zip headers alone. Empty means fine.
pub fn check_entries(entries: &[Entry]) -> Vec<String> {
    let mut errors = Vec::new();
    if entries.len() > MAX_ENTRIES {
        errors.push(format!("the package has more than {MAX_ENTRIES} files"));
    }
    let mut seen = BTreeSet::new();
    let mut total: u64 = 0;
    for e in entries {
        total = total.saturating_add(e.size);
        if e.symlink {
            errors.push(format!("{} is a link, which packages may not contain", e.path));
        } else if e.encrypted {
            errors.push(format!("{} is encrypted, which packages may not be", e.path));
        } else if !safe_package_path(&e.path) {
            errors.push(format!("{} is not a path inside the package", e.path.escape_debug()));
        } else if !seen.insert(e.path.to_lowercase()) {
            // macOS and Windows see Panel.js and panel.js as one file (#4337).
            errors.push(format!("{} is in the package twice", e.path));
        }
    }
    if total > MAX_PACKAGE_BYTES {
        errors.push(format!("the package is larger than {} MB", MAX_PACKAGE_BYTES / 1024 / 1024));
    }
    if !entries.iter().any(|e| e.path == MANIFEST_FILE) {
        errors.push(format!("{MANIFEST_FILE} is missing"));
    }
    errors
}

/// Files that can run script. A Style plugin carries none, so its badge stays true.
fn is_code(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    [".js", ".mjs", ".cjs", ".html", ".htm", ".wasm", ".svg"].iter().any(|ext| lower.ends_with(ext))
}

/// Problems between a checked manifest and the files the package holds. Empty means fine.
pub fn check_contents<'a>(manifest: &Manifest, paths: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    let paths: BTreeSet<&str> = paths.into_iter().collect();
    let mut errors = Vec::new();
    let c = &manifest.contributes;
    let mut need = |what: String, path: &str| {
        if !paths.contains(path) {
            errors.push(format!("{what} names {path}, which is not in the package"));
        }
    };
    for (key, list) in [("panels", &c.panels), ("monitors", &c.monitors), ("statusItems", &c.status_items)] {
        for s in list {
            need(format!("contributes.{key} \"{}\"", s.id), &s.entry);
        }
    }
    for l in &c.layouts {
        if let Some(entry) = &l.entry {
            need(format!("contributes.layouts \"{}\"", l.id), entry);
        }
    }
    for l in &c.languages {
        need(format!("contributes.languages \"{}\"", l.id), &l.file);
    }
    if let Some(page) = &c.settings {
        need("contributes.settings".into(), page);
    }
    for s in &c.skills {
        need(format!("contributes.skills \"{}\"", s.path), &format!("{}/SKILL.md", s.path));
    }
    // A local connector runs a program, so its plugin is Full access and never Style.
    if manifest.level == Level::Style {
        for p in paths.iter().filter(|p| is_code(p)) {
            errors.push(format!("{p} is code, which a Style plugin may not contain"));
        }
    }
    errors
}

/// Reads and checks a `.nekko` zip. `trusted` are the keys whose signature makes a package Verified.
/// Every problem found is returned at once; nothing panics on a hostile archive.
pub fn read_package<R: Read + Seek>(reader: R, trusted: &[(String, VerifyingKey)]) -> Result<Package, Vec<String>> {
    package_from_files(unzip_checked(reader, true)?, trusted)
}

/// A zip's files, after the same checks a package's entries get (no links,
/// no paths outside it, no duplicates, no encryption, within the limits).
/// `need_manifest` is false for a zip that is not a `.nekko` package yet,
/// such as a Claude Code plugin ([`crate::claude_code`]).
pub fn unzip_checked<R: Read + Seek>(reader: R, need_manifest: bool) -> Result<BTreeMap<String, Vec<u8>>, Vec<String>> {
    let mut zip = zip::ZipArchive::new(reader).map_err(|_| vec!["this file is not a zip archive".to_string()])?;
    if zip.len() > MAX_ENTRIES {
        return Err(vec![format!("the package has more than {MAX_ENTRIES} files")]);
    }

    // Headers only: nothing is decompressed until every entry has passed.
    let mut entries = Vec::new();
    let mut indexes = Vec::new();
    for i in 0..zip.len() {
        let e = zip.by_index_raw(i).map_err(|e| vec![format!("the package could not be read: {e}")])?;
        if e.is_dir() {
            continue;
        }
        let Ok(path) = std::str::from_utf8(e.name_raw()) else {
            return Err(vec!["a file name in the package is not UTF-8".to_string()]);
        };
        entries.push(Entry {
            path: path.to_string(),
            size: e.size(),
            symlink: e.is_symlink(),
            encrypted: e.encrypted(),
        });
        indexes.push(i);
    }
    let missing = format!("{MANIFEST_FILE} is missing");
    let errors: Vec<String> = check_entries(&entries).into_iter().filter(|e| need_manifest || *e != missing).collect();
    if !errors.is_empty() {
        return Err(errors);
    }

    // Declared sizes can lie, so the read itself is capped across the whole package.
    let mut files = BTreeMap::new();
    let mut left = MAX_PACKAGE_BYTES;
    for (entry, i) in entries.iter().zip(indexes) {
        let file = zip.by_index(i).map_err(|e| vec![format!("{} could not be read: {e}", entry.path)])?;
        let mut bytes = Vec::new();
        let read = file
            .take(left + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| vec![format!("{} could not be read: {e}", entry.path)])? as u64;
        if read > left {
            return Err(vec![format!("the package is larger than {} MB", MAX_PACKAGE_BYTES / 1024 / 1024)]);
        }
        left -= read;
        files.insert(entry.path.clone(), bytes);
    }
    Ok(files)
}

/// A package from files already read and checked: the manifest, the files it
/// names, and the signatures.
pub fn package_from_files(
    files: BTreeMap<String, Vec<u8>>,
    trusted: &[(String, VerifyingKey)],
) -> Result<Package, Vec<String>> {
    package_from(files, trusted, Reserved::None)
}

/// [`package_from_files`] for files fetched from Nekko's official catalog,
/// where a `nekko.` id is allowed (#4338). Only [`crate::catalog`] calls it.
pub(crate) fn package_from_official_files(files: BTreeMap<String, Vec<u8>>) -> Result<Package, Vec<String>> {
    package_from(files, &[], Reserved::Nekko)
}

/// [`package_from_files`] for a Marketplace skill Nekko packaged, where a
/// `skill.` id is allowed. Only [`crate::skill_package`] calls it.
pub(crate) fn package_from_skill_files(files: BTreeMap<String, Vec<u8>>) -> Result<Package, Vec<String>> {
    package_from(files, &[], Reserved::Skill)
}

fn package_from(
    files: BTreeMap<String, Vec<u8>>,
    trusted: &[(String, VerifyingKey)],
    reserved: Reserved,
) -> Result<Package, Vec<String>> {
    let Some(manifest_bytes) = files.get(MANIFEST_FILE) else {
        return Err(vec![format!("{MANIFEST_FILE} is missing")]);
    };
    let text = std::str::from_utf8(manifest_bytes).map_err(|_| vec![format!("{MANIFEST_FILE} is not UTF-8 text")])?;
    let mut manifest = match reserved {
        Reserved::None => parse_manifest(text)?,
        Reserved::Nekko => crate::manifest::parse_official_manifest(text)?,
        Reserved::Skill => crate::manifest::parse_skill_manifest(text)?,
    };
    let errors = check_contents(&manifest, files.keys().map(String::as_str));
    if !errors.is_empty() {
        return Err(errors);
    }
    let errors: Vec<String> = (manifest.contributes.languages.iter())
        .filter_map(|l| files.get(&l.file).and_then(|b| crate::language::read_texts(b).err()).map(|e| (l, e)))
        .flat_map(|(l, e)| e.into_iter().map(|e| format!("{}: {e}", l.file)).collect::<Vec<_>>())
        .collect();
    if !errors.is_empty() {
        return Err(errors);
    }
    let skill_programs = crate::skill_files::skill_programs(&manifest.contributes, files.keys().map(String::as_str));
    if !skill_programs.is_empty() && manifest.level < Level::Full {
        // The manifest can't see the files, so a level it states is checked against them here.
        if serde_json::from_str::<serde_json::Value>(text).is_ok_and(|v| v.get("level").is_some()) {
            return Err(vec![format!(
                "\"level\" says {}, but this plugin has {SKILL_PROGRAMS} ({}), which make it {}",
                manifest.level.name(),
                skill_programs.join(", "),
                Level::Full.name()
            )]);
        }
        manifest.level = Level::Full;
    }
    let signature = verify(&files, trusted);
    Ok(Package { manifest, files, signature, skill_programs })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(path: &str, size: u64) -> Entry {
        Entry { path: path.into(), size, symlink: false, encrypted: false }
    }

    #[test]
    fn entries_are_checked_from_their_headers() {
        let e = check_entries(&[
            entry("nekko.json", 10),
            Entry { symlink: true, ..entry("link", 1) },
            entry("../escape", 1),
            entry("a.txt", 1),
            entry("a.txt", 1),
            entry("Panel.js", 1),
            entry("panel.JS", 1),
            Entry { encrypted: true, ..entry("secret", 1) },
        ]);
        assert_eq!(
            e,
            [
                "link is a link, which packages may not contain",
                "../escape is not a path inside the package",
                "a.txt is in the package twice",
                "panel.JS is in the package twice",
                "secret is encrypted, which packages may not be",
            ]
        );
    }

    #[test]
    fn size_and_the_manifest_are_required() {
        let e = check_entries(&[entry("a.bin", MAX_PACKAGE_BYTES + 1)]);
        assert_eq!(e, ["the package is larger than 20 MB", "nekko.json is missing"]);
    }

    fn manifest(contributes: serde_json::Value) -> Manifest {
        let v = serde_json::json!({
            "format": 2, "kind": "plugin", "id": "com.example.x", "name": "X", "version": "1.0.0",
            "contributes": contributes
        });
        crate::parse_manifest_value(&v).unwrap()
    }

    #[test]
    fn named_files_must_be_in_the_package() {
        let m = manifest(serde_json::json!({
            "panels": [{ "id": "p", "label": "P", "slots": ["board.pane"], "entry": "p.html" }],
            "skills": [{ "path": "skills/review" }],
            "settings": "settings.html"
        }));
        let e = check_contents(&m, ["nekko.json", "p.html", "skills/review/README.md"]);
        assert_eq!(
            e,
            [
                "contributes.settings names settings.html, which is not in the package",
                "contributes.skills \"skills/review\" names skills/review/SKILL.md, which is not in the package",
            ]
        );
    }

    #[test]
    fn a_style_plugin_carries_no_code() {
        let m = manifest(
            serde_json::json!({ "themes": [{ "id": "calm", "label": "Calm", "mode": "light", "accent": "#5a2352", "accent2": "#8a4a7f" }] }),
        );
        assert_eq!(m.level, Level::Style);
        assert_eq!(
            check_contents(&m, ["nekko.json", "themes/calm.json", "x.JS"]),
            ["x.JS is code, which a Style plugin may not contain"]
        );
    }
}
