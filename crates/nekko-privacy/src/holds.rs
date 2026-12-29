//! Whether a stored value looks like it holds a key or a password, for text
//! that is about to leave the computer: an automation's steps on their way to a
//! paired phone (#5832) or into a chat (#5804). Wider than [`scan`], which has
//! to name the exact characters to swap; this only says yes or no.

use crate::detect::{Kind, scan};
use serde_json::Value;
use std::sync::OnceLock;

/// Whether `s` looks like it holds a key or a password. Leans to yes: a
/// wrong yes hides a text that was safe to show, a wrong no gives a key away.
pub fn secretish(s: &str) -> bool {
    static RULES: OnceLock<Vec<regress::Regex>> = OnceLock::new();
    let rules = RULES.get_or_init(|| {
        [
            r"\b(?:bearer|basic)\s+(?![${<])[A-Za-z0-9._~+/=-]{8,}",
            r"[?&#](?:[a-z_-]*(?:token|key|secret|signature|password)|sig|auth|code|pwd)=(?![${<{])[^&\s]{4,}",
            r"(?:password|passwd|passphrase|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)[a-z0-9_-]*[\x22']?\s*=\s*[\x22']?(?![${<])[^\s\x22']{4,}",
            r"(?:password|passwd|passphrase|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)[a-z0-9_-]*[\x22']?\s*:\s*[\x22']?(?![${<])(?=[^\s\x22']*\d)[^\s\x22']{6,}",
            r"--?(?:password|passwd|pass|token|secret|api-?key|auth)[ =]+[\x22']?(?![${<-])[^\s\x22']{4,}",
            r"(?:^|\s)(?:-u|--user)[ =]?[\x22']?(?![${<])[^\s:\x22']+:(?![${<])[^\s\x22']{3,}",
            r"hooks\.slack\.com/(?:services|workflows|triggers)/|/api/webhooks/\d+/|webhook\.office\.com/|\.logic\.azure\.com/",
            r"\b[0-9a-f]{32,}\b",
        ]
        .iter()
        .map(|p| regress::Regex::with_flags(p, "i").expect("secret pattern compiles"))
        .collect()
    });
    // A long run of mixed letters and digits is a key, not a word.
    let random = |run: &str| {
        run.len() >= 24
            && run.bytes().any(|b| b.is_ascii_uppercase())
            && run.bytes().any(|b| b.is_ascii_lowercase())
            && run.bytes().any(|b| b.is_ascii_digit())
    };
    !scan(s, &|k| k == Kind::Secret, &[], &[]).is_empty()
        || rules.iter().any(|r| r.find(s).is_some())
        || s.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).any(random)
}

/// Whether any text inside `v` looks like it holds a key.
pub fn holds_secret(v: &Value) -> bool {
    match v {
        Value::String(s) => secretish(s),
        Value::Array(a) => a.iter().any(holds_secret),
        Value::Object(o) => o.values().any(holds_secret),
        _ => false,
    }
}
