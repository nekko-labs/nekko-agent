//! The files a reply made, backed up to Nekko Cloud when its turn ends.
//!
//! Library reports the files it lists while its page is open (`library:sync`),
//! so a design made while nobody looked at Library stayed on this computer:
//! the account's other computers and phones could only read it while this one
//! was awake. When a turn ends, the files its reply links are reported here
//! instead, under the same rules as every Library file (`Cloud::note_files`:
//! only when Library sync is on; sealed; up to 8 MB). A computer with no window
//! open (a cloud machine, a fleet computer) does the same.
//!
//! Only what the reply links or names counts (`chat_links`, the rule for what a
//! paired phone may open), never a secret file, and never a chat that isn't
//! synced itself.

use nekko_cloud::state::LibraryFile;
use nekko_remote::chat_links;
use nekko_remote::phone_files::secret_path;
use nekko_workspace::files::{is_local_video, names_local_video};
use serde_json::Value;
use std::path::Path;

/// How many projects inside the chat's folder are tried for a relative name.
const PROJECTS: usize = 500;

/// Whether a chat's files may leave this computer: it is synced, and it is this computer's.
pub fn eligible(session: &Value) -> bool {
    nekko_cloud::records::excluded(session).is_none()
        && nekko_cloud::records::home_of(session).is_none()
        && !nekko_js::truthy(session.get("offline"))
}

/// Library's kind for a file (`artifactKind` in the app's artifactsIndex.ts), or None when Library doesn't list it.
fn kind_of(path: &str) -> Option<&'static str> {
    Some(match chat_links::path_ext(path).as_str() {
        "html" | "htm" if design_place(path) => "design",
        "html" | "htm" => "web",
        "md" | "markdown" | "txt" | "pdf" => "doc",
        "svg" | "png" | "jpg" | "jpeg" | "gif" | "webp" => "image",
        "csv" | "json" => "data",
        "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" => "office",
        _ => return None,
    })
}

/// A designs folder, or a name that says design. The app's fuller rule replaces this when Library opens.
fn design_place(path: &str) -> bool {
    let p = path.to_lowercase();
    let (dir, name) = p.rsplit_once('/').unwrap_or(("", &p));
    dir.split('/').any(|d| {
        matches!(d, "nekko-designs" | "design" | "designs" | "mockup" | "mockups" | "prototype" | "prototypes")
    }) || name.split(['-', '_', '.', ' ']).any(|w| {
        matches!(
            w,
            "design" | "designs" | "mockup" | "mockups" | "prototype" | "prototypes" | "wireframe" | "wireframes"
        )
    })
}

/// `checkout-design.html` reads "Checkout design"; a README or index is named after its folder.
fn title_of(path: &str) -> String {
    let mut parts = path.rsplit('/');
    let file = parts.next().unwrap_or(path);
    let stem = file.rsplit_once('.').map_or(file, |(s, _)| s);
    let generic = stem.eq_ignore_ascii_case("readme") || stem.eq_ignore_ascii_case("index");
    let base = if generic { parts.next().filter(|p| !p.is_empty()).unwrap_or(file) } else { stem };
    let words = base.split(['-', '_']).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    let mut chars = words.chars();
    chars.next().map(|c| c.to_uppercase().chain(chars).collect()).unwrap_or_default()
}

/// The text of the replies since the user last wrote: this turn's.
fn last_replies(session: &Value) -> Vec<&str> {
    let role = |m: &Value| m.get("role").and_then(Value::as_str).map(str::to_string);
    let messages = session.get("messages").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    messages
        .iter()
        .rev()
        .take_while(|m| role(m).as_deref() != Some("user"))
        .filter(|m| role(m).as_deref() == Some("assistant"))
        .filter_map(|m| m.get("content").and_then(Value::as_str))
        .collect()
}

/// Where a linked file is. A chat's folder is often the parent of many repos, and a reply names
/// `nekko-designs/x.html` inside one: when it isn't at the folder's root, the one project that has it.
fn on_disk(path: &str, base: Option<&str>) -> Option<String> {
    if Path::new(path).is_file() {
        return Some(path.to_string());
    }
    let base = base?.trim_end_matches('/');
    let rel = path.strip_prefix(base)?.strip_prefix('/')?;
    let mut found = None;
    for dir in std::fs::read_dir(base).ok()?.flatten().take(PROJECTS) {
        let name = dir.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || name == "node_modules" {
            continue;
        }
        let candidate = format!("{base}/{name}/{rel}");
        if Path::new(&candidate).is_file() {
            if found.is_some() {
                return None; // two projects have it: not a guess to make
            }
            found = Some(candidate);
        }
    }
    found
}

/// Whether this computer keeps its own copy of what the chat shows (kept_files.rs): not for an
/// incognito chat, which leaves nothing behind, nor for a copy of another computer's chat.
pub fn keeps(session: &Value) -> bool {
    !nekko_js::truthy(session.get("incognito")) && nekko_cloud::records::home_of(session).is_none()
}

/// The files this turn's replies link that are on disk, as Library lists them, for Nekko Cloud.
pub fn of_turn(session: &Value, base: Option<&str>) -> Vec<LibraryFile> {
    if eligible(session) { linked(session, base) } else { Vec::new() }
}

/// The same files whoever may have them.
fn linked(session: &Value, base: Option<&str>) -> Vec<LibraryFile> {
    shown(session, base).into_iter().map(|(_, file)| file).collect()
}

/// The recordings this turn's replies link, each with the path its link reads as. Only this computer
/// keeps them (kept_files.rs): Library doesn't list videos, and a paired phone may not read them.
pub fn recordings(session: &Value, base: Option<&str>) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    for text in last_replies(session) {
        let prose = chat_links::without_inline_code(&chat_links::without_fences(text));
        for href in chat_links::markdown_hrefs(&prose) {
            let Some(link) = chat_links::local_path(&href, base) else { continue };
            if !names_local_video(&link) {
                continue;
            }
            let Some(path) = on_disk(&link, base) else { continue };
            let real = std::fs::canonicalize(&path).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
            // Only what really is a video: a name alone must not get any other file copied.
            let fits = !real.is_empty() && !secret_path(&path) && !secret_path(&real) && is_local_video(&path);
            if fits && !out.iter().any(|(l, _)| *l == link) {
                out.push((link, path));
            }
        }
    }
    out
}

/// Each file with the path its link reads as, which is another one when the file was found one project down.
pub fn shown(session: &Value, base: Option<&str>) -> Vec<(String, LibraryFile)> {
    let chat: String = session.get("title").and_then(Value::as_str).unwrap_or("").chars().take(300).collect();
    let mut out: Vec<(String, LibraryFile)> = Vec::new();
    for text in last_replies(session) {
        for linked in chat_links::message_links(text, base).artifacts {
            let Some(kind) = kind_of(&linked) else { continue };
            let Some(path) = on_disk(&linked, base) else { continue };
            // A link's target counts too: a harmless name may point at a secret.
            let real = std::fs::canonicalize(&path).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
            if secret_path(&path) || real.is_empty() || secret_path(&real) || out.iter().any(|(_, f)| f.path == path) {
                continue;
            }
            let file = LibraryFile {
                title: title_of(&path),
                kind: kind.into(),
                chat: chat.clone(),
                path,
                thumbnail_revision: None,
                thumbnail_data: String::new(),
            };
            out.push((linked, file));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn folder() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().to_string_lossy().replace('\\', "/");
        (dir, base)
    }

    fn write(path: &str) {
        std::fs::create_dir_all(Path::new(path).parent().unwrap()).unwrap();
        std::fs::write(path, "<h1>hi</h1>").unwrap();
    }

    fn chat(reply: &str) -> Value {
        json!({ "title": "Shop", "messages": [
            { "role": "user", "content": "earlier" },
            { "role": "assistant", "content": "[old](old.md)" },
            { "role": "user", "content": "design it" },
            { "role": "assistant", "content": reply },
        ]})
    }

    #[test]
    fn a_turns_linked_files_are_listed_as_library_lists_them() {
        let (_dir, base) = folder();
        for f in ["old.md", "nekko-designs/checkout-design.html", "notes/index.html"] {
            write(&format!("{base}/{f}"));
        }
        let reply = format!(
            "[Checkout](nekko-designs/checkout-design.html) and [notes]({base}/notes/index.html), not [gone](gone.md)"
        );
        let got = of_turn(&chat(&reply), Some(&base));
        let seen: Vec<_> = got.iter().map(|f| (f.path.as_str(), f.kind.as_str(), f.title.as_str())).collect();
        let (a, b) = (format!("{base}/nekko-designs/checkout-design.html"), format!("{base}/notes/index.html"));
        assert_eq!(seen, [(a.as_str(), "design", "Checkout design"), (b.as_str(), "web", "Notes")]);
        assert_eq!(got[0].chat, "Shop");
    }

    #[test]
    fn a_relative_name_is_found_in_the_one_project_that_has_it() {
        let (_dir, base) = folder();
        write(&format!("{base}/shop/nekko-designs/a.html"));
        let c = chat("`nekko-designs/a.html`");
        assert_eq!(of_turn(&c, Some(&base))[0].path, format!("{base}/shop/nekko-designs/a.html"));
        write(&format!("{base}/blog/nekko-designs/a.html"));
        assert!(of_turn(&c, Some(&base)).is_empty(), "two projects have it");
    }

    #[test]
    fn private_chats_copies_and_secret_files_stay_here() {
        let (_dir, base) = folder();
        write(&format!("{base}/a.md"));
        write(&format!("{base}/.ssh/a.md"));
        let c = chat(&format!("[a](a.md) [s]({base}/.ssh/a.md)"));
        assert_eq!(of_turn(&c, Some(&base)).len(), 1);
        for (key, value) in [
            ("incognito", json!(true)),
            ("syncOff", json!(true)),
            ("offline", json!(true)),
            ("home", json!({ "deviceId": "d" })),
        ] {
            let mut private = c.clone();
            private[key] = value;
            assert!(of_turn(&private, Some(&base)).is_empty(), "{key}");
            assert_eq!(keeps(&private), matches!(key, "syncOff" | "offline"), "{key}: a copy that stays here");
        }
    }
}
