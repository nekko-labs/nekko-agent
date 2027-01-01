//! What a step that waits for a yes shows, and whether it is still the same
//! when the answer comes (#5806). A yes covers exactly what was on screen: the
//! text, and the bytes of each attached file.

use crate::json::num;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

const MAX_TEXT: usize = 50_000;
const MAX_FILES: usize = 10;
const MAX_FILE_BYTES: u64 = 50 * 1024 * 1024;
const DEFAULT_WAIT_HOURS: f64 = 72.0;
const MAX_WAIT_HOURS: f64 = 24.0 * 30.0;
const HOUR_MS: f64 = 3_600_000.0;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// A file inside `root`, links followed; anything outside is refused.
fn contained(root: &str, file: &str) -> Result<PathBuf, String> {
    let gone = |_| format!("{file} is not there, so it cannot be shown for a yes.");
    let base = std::fs::canonicalize(root).map_err(|_| "This automation's folder is not there.".to_string())?;
    let path = std::fs::canonicalize(base.join(file)).map_err(gone)?;
    if path.starts_with(&base) {
        Ok(path)
    } else {
        Err(format!("{file} is outside this automation's folder, so it cannot be attached."))
    }
}

fn look(path: &Path) -> Result<(u64, String), String> {
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let meta = std::fs::metadata(path).map_err(|_| format!("{name} is not there any more."))?;
    if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
        return Err(format!("{name} is not a file of at most 50 MB."));
    }
    let bytes = std::fs::read(path).map_err(|_| format!("{name} could not be read."))?;
    Ok((meta.len(), hex(&Sha256::digest(&bytes))))
}

fn hash_of(approval: &Value) -> String {
    let what = json!([approval["stepId"], approval["text"], approval["files"], approval["askedAt"]]);
    hex(&Sha256::digest(what.to_string().as_bytes()))
}

/// What to show for `step`: its text and files, filled in, and until when.
pub fn ask(step: &Value, text: &str, files: &[String], root: &str, now: f64) -> Result<Value, String> {
    let text = nekko_js::trim(text);
    if text.is_empty() && files.is_empty() {
        return Err("There was nothing to show, so it did not ask.".into());
    }
    // Never cut: a yes is for all of it.
    if text.chars().count() > MAX_TEXT {
        return Err("What it would show is too long to read and approve.".into());
    }
    if files.len() > MAX_FILES {
        return Err(format!("At most {MAX_FILES} files can be shown for a yes."));
    }
    let mut shown = Vec::new();
    for file in files {
        let path = contained(root, file)?;
        let (size, sha256) = look(&path)?;
        let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        shown.push(json!({ "name": name, "path": path.to_string_lossy(), "size": size, "sha256": sha256 }));
    }
    let hours = step.get("waitHours").and_then(Value::as_f64).filter(|h| *h > 0.0).unwrap_or(DEFAULT_WAIT_HOURS);
    let mut approval = json!({
        "stepId": step.get("id"), "text": text, "files": shown,
        "askedAt": num(now), "expiresAt": num(now + hours.min(MAX_WAIT_HOURS) * HOUR_MS),
    });
    if step.get("editable") == Some(&Value::Bool(true)) {
        approval["editable"] = json!(true);
    }
    approval["hash"] = json!(hash_of(&approval));
    Ok(approval)
}

/// Whether every file is still what was shown.
pub fn unchanged(approval: &Value) -> bool {
    approval["files"].as_array().into_iter().flatten().all(|f| {
        let path = Path::new(f["path"].as_str().unwrap_or(""));
        // The same place too: a link put there since would point elsewhere.
        std::fs::canonicalize(path).is_ok_and(|p| p == path)
            && look(path).is_ok_and(|(_, sha)| f["sha256"].as_str() == Some(&sha))
    })
}

pub fn expired(approval: &Value, now: f64) -> bool {
    approval["expiresAt"].as_f64().is_none_or(|at| at <= now)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_yes_is_for_these_bytes_inside_this_folder() {
        let root = std::env::temp_dir().join(format!("nekko-approval-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("in")).unwrap();
        std::fs::write(root.join("in/a.pdf"), "one").unwrap();
        std::fs::write(root.join("secret"), "x").unwrap();
        let folder = root.join("in").to_string_lossy().to_string();
        let step = json!({ "id": "ask", "waitHours": 1 });
        let shown = ask(&step, " Send it? ", &["a.pdf".into()], &folder, 1_000.0).unwrap();
        assert_eq!(shown["text"], "Send it?");
        assert_eq!(shown["files"][0]["size"], 3);
        assert!(unchanged(&shown));
        assert!(!expired(&shown, 3_600_999.0) && expired(&shown, 3_601_000.0));

        std::fs::write(root.join("in/a.pdf"), "two").unwrap();
        assert!(!unchanged(&shown));
        for bad in ["../secret", "gone.pdf", "."] {
            assert!(ask(&step, "x", &[bad.into()], &folder, 0.0).is_err(), "{bad}");
        }
        assert!(ask(&step, "  ", &[], &folder, 0.0).is_err());
        assert!(ask(&step, &"x".repeat(MAX_TEXT + 1), &[], &folder, 0.0).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }
}
