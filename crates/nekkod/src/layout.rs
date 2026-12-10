//! The data folder's layout version, `<dataDir>/layout.json`: `{ "version": N }`.
//!
//! Profiles (spec/platform/profiles.md, Migration) will move a data folder's
//! per-profile files into `profiles/<id>/`. A build from before that move
//! must not open a moved folder: it would find no chats or settings where it
//! looks and show an empty app, then write fresh ones beside the moved data.
//! So every build checks the version here, right after taking the data
//! folder's lock (`datalock.rs`), and one that finds a newer layout than it
//! knows exits with [`NEWER_LAYOUT_EXIT`] for its launcher to explain.
//!
//! The flat layout every build so far has used is version 1. A folder with
//! no file is version 1, and the file is written then. The check fails safe:
//! a file this build cannot read (not JSON, no whole-number `version`, a
//! version below 1, or an I/O error other than "not found") is treated as a
//! newer layout and left untouched, because only a layout migration writes
//! anything but 1 here, and opening such a folder as flat is the one outcome
//! the guard exists to prevent.

use std::path::Path;

/// The exit code a launcher reads as "this data folder was set up by a newer
/// version". Next to `datalock::LOCKED_EXIT` (3) and a bad config (2).
pub const NEWER_LAYOUT_EXIT: u8 = 4;
pub const LAYOUT_FILE: &str = "layout.json";
/// The layout this build reads and writes: the flat one.
pub const CURRENT: u64 = 1;

/// Refuse a data folder whose layout is newer than [`CURRENT`] (or unreadable),
/// and record [`CURRENT`] in one that has no layout file yet. The error says
/// why, for stderr.
pub fn check(data_dir: &Path) -> Result<(), String> {
    let path = data_dir.join(LAYOUT_FILE);
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            // Not being able to record it is no reason to refuse: a missing
            // file already means this layout.
            if let Err(e) = nekko_settings::write_json_atomic(&path, &serde_json::json!({ "version": CURRENT })) {
                eprintln!("nekkod: could not write {}: {e}", path.display());
            }
            return Ok(());
        }
        Err(e) => return Err(refusal(data_dir, &format!("{LAYOUT_FILE} could not be read ({e})"))),
    };
    match version(&text) {
        Some(v) if v <= CURRENT => Ok(()),
        Some(v) => Err(refusal(data_dir, &format!("its layout is version {v}; this build knows version {CURRENT}"))),
        None => Err(refusal(data_dir, &format!("{LAYOUT_FILE} is not a layout this build can read"))),
    }
}

/// The version a layout file names, or `None` when it names none this build can trust.
fn version(text: &str) -> Option<u64> {
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    value.get("version")?.as_u64().filter(|v| *v >= 1)
}

fn refusal(data_dir: &Path, why: &str) -> String {
    format!("{} was set up by a newer version of Nekko Agent ({why}); update the app to open it", data_dir.display())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(dir: &Path, text: &str) {
        std::fs::write(dir.join(LAYOUT_FILE), text).unwrap();
    }

    fn read(dir: &Path) -> String {
        std::fs::read_to_string(dir.join(LAYOUT_FILE)).unwrap()
    }

    #[test]
    fn a_folder_without_the_file_is_the_flat_layout_and_gets_the_file() {
        let dir = tempfile::tempdir().unwrap();
        check(dir.path()).expect("a missing file means version 1");
        let written: serde_json::Value = serde_json::from_str(&read(dir.path())).unwrap();
        assert_eq!(written, serde_json::json!({ "version": 1 }));
        check(dir.path()).expect("and the file it wrote reads back as version 1");
    }

    #[test]
    fn the_same_version_opens_and_is_left_as_it_was() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "{\"version\":1,\"note\":\"kept\"}");
        check(dir.path()).expect("version 1 opens");
        assert_eq!(read(dir.path()), "{\"version\":1,\"note\":\"kept\"}");
    }

    #[test]
    fn a_newer_version_is_refused_and_left_as_it_was() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "{ \"version\": 2 }");
        let err = check(dir.path()).expect_err("version 2 is refused");
        assert!(err.contains("newer version of Nekko Agent"), "{err}");
        assert!(err.contains("version 2"), "{err}");
        assert_eq!(read(dir.path()), "{ \"version\": 2 }");
    }

    #[test]
    fn a_file_it_cannot_read_is_refused_as_newer_and_never_overwritten() {
        for text in [
            "",
            "not json",
            "[]",
            "{}",
            "{\"version\":\"1\"}",
            "{\"version\":1.5}",
            "{\"version\":0}",
            "{\"version\":-1}",
        ] {
            let dir = tempfile::tempdir().unwrap();
            write(dir.path(), text);
            let err = check(dir.path()).expect_err(text);
            assert!(err.contains("not a layout this build can read"), "{text}: {err}");
            assert_eq!(read(dir.path()), text, "{text} was rewritten");
        }
    }

    #[test]
    fn a_layout_file_that_is_a_folder_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join(LAYOUT_FILE)).unwrap();
        let err = check(dir.path()).expect_err("a folder cannot be read as the layout");
        assert!(err.contains("could not be read"), "{err}");
    }
}
