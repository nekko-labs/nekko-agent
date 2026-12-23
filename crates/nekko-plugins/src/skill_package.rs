//! A skill from the Marketplace as a plugin of its own (#5462): one package
//! with one skill, under an id only Nekko writes (`skill.<owner>.<repo>.<folder>`).
//!
//! The level comes from the skill's files, by the rule every plugin's skills
//! follow ([`crate::skill_files`]). The version names the exact files, so the
//! same skill packaged twice is the same package and installing it again
//! changes nothing.

use crate::manifest::{MANIFEST_FILE, SKILL_ID_PREFIX};
use crate::package::{Entry, Package, check_entries, package_from_skill_files};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

/// What the Marketplace knows about a skill.
#[derive(Clone, Debug, Default)]
pub struct MarketSkill<'a> {
    /// `owner/repo` on GitHub.
    pub repo: &'a str,
    /// The skill's folder in the repository; empty for its root.
    pub path: &'a str,
    /// What the person types after `/`, kept as it is.
    pub name: &'a str,
    pub description: &'a str,
    pub license: Option<&'a str>,
    /// `SKILL.md`, as downloaded.
    pub markdown: &'a str,
}

/// The first `n` hex characters of a text's SHA-256.
fn short_hash(bytes: &[u8], n: usize) -> String {
    let mut s: String = Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect();
    s.truncate(n);
    s
}

/// A name as one part of a plugin id. When letters had to change or go, a
/// hash of the name follows, so `my.repo` and `my-repo` stay two ids.
fn id_part(raw: &str) -> String {
    // Three parts, their hashes and the prefix stay within an id's 128 characters.
    const MAX: usize = 30;
    let mut slug = String::new();
    for c in raw.chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            slug.push(c);
        } else if !slug.ends_with('-') {
            slug.push('-');
        }
    }
    slug.truncate(MAX);
    let slug = slug.trim_matches('-');
    if slug == raw {
        slug.to_string()
    } else {
        format!("{slug}-{}", short_hash(raw.as_bytes(), 8)).trim_matches('-').into()
    }
}

/// The plugin id of the skill in `path` of `owner/repo`; `None` when `repo` isn't one.
pub fn skill_plugin_id(repo: &str, path: &str) -> Option<String> {
    // GitHub reads owners and repositories in any case.
    let repo = repo.to_ascii_lowercase();
    let (owner, name) = repo.split_once('/').filter(|(o, n)| !o.is_empty() && !n.is_empty() && !n.contains('/'))?;
    let folder = path.split('/').rfind(|p| !p.is_empty()).unwrap_or("root");
    Some(format!("{SKILL_ID_PREFIX}{}.{}.{}", id_part(owner), id_part(name), id_part(folder)))
}

/// The package for a Marketplace skill. `files` are the ones beside its
/// `SKILL.md`, by path in its folder.
pub fn skill_package(skill: &MarketSkill, files: &BTreeMap<String, String>) -> Result<Package, Vec<String>> {
    let id = skill_plugin_id(skill.repo, skill.path)
        .ok_or_else(|| vec![format!("{} is not a GitHub repository", skill.repo.escape_debug())])?;
    let folder = format!("skills/{}", skill.name);
    if skill.name.is_empty() || skill.name.contains('/') {
        return Err(vec!["the skill has no usable name".into()]);
    }
    if files.keys().any(|p| p.eq_ignore_ascii_case("SKILL.md")) {
        return Err(vec!["SKILL.md is in the skill twice".into()]);
    }
    let mut out: BTreeMap<String, Vec<u8>> =
        files.iter().map(|(p, text)| (format!("{folder}/{p}"), text.as_bytes().to_vec())).collect();
    out.insert(format!("{folder}/SKILL.md"), skill.markdown.as_bytes().to_vec());

    let mut all = Vec::new();
    for (path, bytes) in &out {
        all.extend_from_slice(format!("{} {} {path}\n", short_hash(bytes, 64), bytes.len()).as_bytes());
    }
    let mut manifest = json!({
        "format": 2,
        "kind": "plugin",
        "id": id,
        "name": skill.name,
        "version": format!("1.0.0+{}", short_hash(&all, 12)),
        "description": plain(skill.description, 500),
        "author": { "name": skill.repo.split('/').next().unwrap_or_default(), "url": format!("https://github.com/{}", skill.repo) },
        "contributes": { "skills": [{ "path": folder }] },
    });
    if let Some(license) = skill.license.map(|l| plain(l, 100)).filter(|l| !l.is_empty()) {
        manifest["license"] = Value::String(license);
    }
    out.insert(MANIFEST_FILE.into(), serde_json::to_vec_pretty(&manifest).map_err(|e| vec![e.to_string()])?);

    // The checks a package's zip entries get.
    let entries: Vec<Entry> = out
        .iter()
        .map(|(path, bytes)| Entry { path: path.clone(), size: bytes.len() as u64, symlink: false, encrypted: false })
        .collect();
    let errors = check_entries(&entries);
    if !errors.is_empty() {
        return Err(errors);
    }
    package_from_skill_files(out)
}

/// A repository's text for the manifest: one line, no hidden characters, at most `max` long.
fn plain(text: &str, max: usize) -> String {
    let shown: String = text
        .chars()
        .map(|c| if c.is_whitespace() { ' ' } else { c })
        .filter(|c| !crate::checks::hidden_char(*c))
        .collect();
    shown.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(max).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manifest::Level;
    use crate::store::{Outcome, Source, Store};

    fn nyaa<'a>(path: &'a str, markdown: &'a str) -> MarketSkill<'a> {
        MarketSkill {
            repo: "nekko-labs/vaizer",
            path,
            name: "nyaa",
            description: "A council\nof cats",
            license: Some("MIT"),
            markdown,
        }
    }
    fn files(list: &[(&str, &str)]) -> BTreeMap<String, String> {
        list.iter().map(|(p, t)| (p.to_string(), t.to_string())).collect()
    }

    #[test]
    fn ids_are_readable_and_two_names_never_share_one() {
        assert_eq!(
            skill_plugin_id("Nekko-Labs/vaizer", "plugins/vaizer/skills/nyaa").unwrap(),
            "skill.nekko-labs.vaizer.nyaa"
        );
        assert_eq!(skill_plugin_id("o/r", "").unwrap(), "skill.o.r.root");
        let ids: std::collections::BTreeSet<_> = ["o/my.repo", "o/my-repo", "o/my_repo", "o/-", "o/_"]
            .iter()
            .map(|r| skill_plugin_id(r, "x").unwrap())
            .collect();
        assert_eq!(ids.len(), 5, "{ids:?}");
        let long = skill_plugin_id(&format!("{}/{}", "o".repeat(39), "r".repeat(100)), &"f".repeat(200)).unwrap();
        assert!(long.len() <= 128 && crate::is_plugin_id(&long), "{long}");
        assert!(ids.iter().all(|i| crate::is_plugin_id(i)), "{ids:?}");
        for bad in ["", "o", "o/", "/r", "o/r/x"] {
            assert_eq!(skill_plugin_id(bad, "x"), None, "{bad}");
        }
    }

    #[test]
    fn the_level_comes_from_the_files() {
        let pkg = skill_package(&nyaa("skills/nyaa", "Convene."), &files(&[("notes/cats.md", "x")])).unwrap();
        assert_eq!((pkg.manifest.level, pkg.manifest.name.as_str()), (Level::Mod, "nyaa"));
        assert_eq!(pkg.manifest.description.as_deref(), Some("A council of cats"));
        assert_eq!(pkg.files["skills/nyaa/SKILL.md"], b"Convene.");
        let pkg = skill_package(&nyaa("skills/nyaa", "Convene."), &files(&[("scripts/run.sh", "x")])).unwrap();
        assert_eq!(pkg.manifest.level, Level::Full);
        assert_eq!(pkg.skill_programs, ["skills/nyaa/scripts/run.sh"]);
    }

    #[test]
    fn files_outside_the_skill_are_refused() {
        for bad in ["../x.md", "/x.md", "a//b.md", "skill.md", "a\\b.md"] {
            assert!(skill_package(&nyaa("x", "Convene."), &files(&[(bad, "x")])).is_err(), "{bad}");
        }
        for name in ["", "..", "a/b"] {
            assert!(skill_package(&MarketSkill { name, ..nyaa("x", "Convene.") }, &files(&[])).is_err(), "{name}");
        }
    }

    #[test]
    fn it_installs_once_updates_by_content_and_never_over_another_folder() {
        let dir = std::env::temp_dir().join(format!("nekko-skill-package-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let store = Store::new(&dir);
        let from =
            |path: &str, commit: &str| Some(Source::skill("nekko-labs/vaizer", path, Some("main"), Some(commit)));
        let one = skill_package(&nyaa("skills/nyaa", "Convene."), &files(&[])).unwrap();
        let ok = store.inspect(&one).unwrap().fingerprint;
        assert!(store.install(&one, Some(&ok)).unwrap_err().contains("needs the repository"));
        assert!(matches!(
            store.install_from(&one, None, from("skills/nyaa", "a")).unwrap(),
            Outcome::NeedsApproval { .. }
        ));
        assert!(matches!(
            store.install_from(&one, Some(&ok), from("skills/nyaa", "a")).unwrap(),
            Outcome::Installed { .. }
        ));

        // The same files again, read at a later commit: nothing to install, and the commit is kept.
        let again = skill_package(&nyaa("skills/nyaa", "Convene."), &files(&[])).unwrap();
        assert!(matches!(
            store.install_from(&again, None, from("skills/nyaa", "b")).unwrap(),
            Outcome::Unchanged { .. }
        ));
        let kept = store.list().unwrap().remove(0);
        assert_eq!(kept.source, from("skills/nyaa", "b"));
        assert_eq!(store.manifest(&kept).unwrap().id, "skill.nekko-labs.vaizer.nyaa");

        // New text of the same skill is an update; a script in it asks first.
        let text = skill_package(&nyaa("skills/nyaa", "Convene twice."), &files(&[])).unwrap();
        assert!(matches!(store.install_from(&text, None, from("skills/nyaa", "c")).unwrap(), Outcome::Updated { .. }));
        let script = skill_package(&nyaa("skills/nyaa", "Convene."), &files(&[("run.sh", "x")])).unwrap();
        assert!(matches!(
            store.install_from(&script, None, from("skills/nyaa", "d")).unwrap(),
            Outcome::NeedsApproval { .. }
        ));

        let other = skill_package(&nyaa("other/nyaa", "Not cats."), &files(&[])).unwrap();
        let ok = store.inspect(&other).unwrap().fingerprint;
        assert!(
            store.install_from(&other, Some(&ok), from("other/nyaa", "e")).unwrap_err().contains("remove it first")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn nobody_else_can_use_a_skill_id() {
        let pkg = skill_package(&nyaa("skills/nyaa", "Convene."), &files(&[])).unwrap();
        let err = crate::package_from_files(pkg.files.clone(), &[]).unwrap_err();
        assert!(err[0].contains("reserved for skills"), "{err:?}");
        assert!(crate::package::package_from_official_files(pkg.files).is_err());
        assert!(crate::authoring::template("skills", "skill.a.b", "x").is_err());
    }
}
