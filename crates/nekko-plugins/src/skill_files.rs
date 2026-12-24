//! What a skill's files can do (#5473, #5564): plain documents only guide the
//! agent; anything else beside them is a program the agent can be told to run.
//! One rule for a skill from the Marketplace and for one a plugin brings, so
//! the same skill never has two levels.
//!
//! It reads names, not contents. A skill of plain text can still tell the
//! agent to write and run a script, which the agent's own command approval
//! covers; this covers the programs that come with it.

use crate::manifest::{Contributes, MANIFEST_FILE, SIGNATURES_FILE};

/// Plain documents: a skill with only these beside SKILL.md is Mod.
pub const DOC_EXTENSIONS: &[&str] = &["md", "txt", "json", "yaml", "yml", "toml", "csv"];

/// What a plugin's own pages load. Outside a skill's folder these belong to its panels.
const PAGE_EXTENSIONS: &[&str] = &[
    "html", "htm", "css", "js", "mjs", "cjs", "map", "wasm", "svg", "png", "jpg", "jpeg", "gif", "webp", "avif", "ico",
    "woff", "woff2", "ttf", "otf", "mp3", "wav", "ogg", "mp4", "webm",
];
/// Of those, the ones a command can run when no page loads them.
const PAGE_CODE: &[&str] = &["js", "mjs", "cjs", "wasm"];
/// Text files that usually have no extension.
const TEXT_NAMES: &[&str] = &["license", "licence", "notice", "copying", "readme", "changelog", "authors"];

fn name_of(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

fn extension(path: &str) -> String {
    name_of(path).rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default()
}

/// Whether a file beside a skill's SKILL.md is a plain document, by its name.
pub fn is_document(path: &str) -> bool {
    name_of(path) == "LICENSE" || DOC_EXTENSIONS.contains(&extension(path).as_str())
}

/// The programs a plugin's skills bring, by path in the package. Everything in
/// a skill's folder that isn't a document counts. So does a program elsewhere
/// in the package, which a skill can name as well (`../../scripts/run.sh`):
/// moving a script out of the folder doesn't lower the level. Empty for a
/// plugin with no skills.
pub fn skill_programs<'a>(c: &Contributes, paths: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    if c.skills.is_empty() {
        return Vec::new();
    }
    let has_pages = c.settings.is_some()
        || !c.panels.is_empty()
        || !c.monitors.is_empty()
        || !c.status_items.is_empty()
        || !c.commands.is_empty()
        || c.layouts.iter().any(|l| l.entry.is_some());
    let mut out: Vec<String> = paths
        .into_iter()
        .filter(|p| *p != MANIFEST_FILE && *p != SIGNATURES_FILE && !is_document(p))
        .filter(|p| {
            if c.skills.iter().any(|s| p.strip_prefix(s.path.as_str()).is_some_and(|r| r.starts_with('/'))) {
                return true;
            }
            let (name, ext) = (name_of(p).to_ascii_lowercase(), extension(p));
            if PAGE_EXTENSIONS.contains(&ext.as_str()) {
                return !has_pages && PAGE_CODE.contains(&ext.as_str());
            }
            !name.starts_with(".git") && name != ".editorconfig" && !TEXT_NAMES.iter().any(|t| name.starts_with(t))
        })
        .map(str::to_string)
        .collect();
    out.sort();
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn programs(contributes: serde_json::Value, paths: &[&str]) -> Vec<String> {
        let m = crate::parse_manifest_value(&json!({
            "format": 2, "kind": "plugin", "id": "com.example.kit", "name": "Kit", "version": "1.0.0", "contributes": contributes
        }))
        .unwrap();
        skill_programs(&m.contributes, paths.iter().copied())
    }

    #[test]
    fn a_skill_of_documents_brings_no_program() {
        let skill = json!({ "skills": [{ "path": "skills/notes" }] });
        let docs = [
            "nekko.json",
            "LICENSE",
            "README",
            ".gitignore",
            "images/shot.png",
            "skills/notes/SKILL.md",
            "skills/notes/LICENSE",
            "skills/notes/ref/table.CSV",
        ];
        assert!(programs(skill, &docs).is_empty());
    }

    #[test]
    fn a_script_counts_wherever_the_plugin_keeps_it() {
        let skill = json!({ "skills": [{ "path": "skills/notes" }] });
        let files = [
            "skills/notes/SKILL.md",
            "skills/notes/run.sh",
            "skills/notes/logo.png",
            "scripts/build.py",
            "bin/tool",
            "lib/x.js",
        ];
        // Anything unknown inside the skill's folder counts, as on the Marketplace.
        assert_eq!(
            programs(skill, &files),
            ["bin/tool", "lib/x.js", "scripts/build.py", "skills/notes/logo.png", "skills/notes/run.sh"]
        );
    }

    #[test]
    fn a_panel_s_own_files_are_not_the_skill_s() {
        let both = json!({
            "skills": [{ "path": "skills/notes" }],
            "panels": [{ "id": "p", "label": "P", "slots": ["main"], "entry": "panel/index.html" }]
        });
        assert!(programs(both.clone(), &["panel/index.html", "panel/app.js", "skills/notes/SKILL.md"]).is_empty());
        assert_eq!(programs(both, &["panel/app.js", "skills/notes/x.js"]), ["skills/notes/x.js"]);
        // Without a skill, nothing tells the agent to run a file.
        assert!(programs(json!({}), &["scripts/build.py"]).is_empty());
    }
}
