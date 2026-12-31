//! The computer's tone, as a paired phone reads and picks it (`agentTone`).
//!
//! Tone is a `<nekko-tone>` block inside the user's own `systemInstructions`
//! (`packages/shared/src/tone.ts`). Those never reach a phone and a phone never
//! sends any: it reads one of five names and picks one of five names, and this
//! computer rewrites its own block, leaving every other word as it was. The
//! names and their texts come from `phone-access.json` (`tones`).
use serde_json::{Map, Value, json};
use std::sync::OnceLock;

/// The setting a phone names. Never saved: it becomes `systemInstructions`.
pub const KEY: &str = "agentTone";
const DEFAULT: &str = "Default";
const OPEN: &str = "<nekko-tone>\n";
const CLOSE: &str = "\n</nekko-tone>";

fn tones() -> &'static Map<String, Value> {
    static TONES: OnceLock<Map<String, Value>> = OnceLock::new();
    TONES.get_or_init(|| {
        serde_json::from_str::<Value>(include_str!("phone-access.json"))
            .ok()
            .and_then(|v| v["tones"].as_object().cloned())
            .unwrap_or_default()
    })
}

pub fn is_tone(value: &Value) -> bool {
    value.as_str().is_some_and(|t| tones().contains_key(t))
}

/// Every tone block in `text`: where it starts (with the blank line before it), where it ends, and its name.
fn blocks(text: &str) -> Vec<(usize, usize, &str)> {
    let mut out = Vec::new();
    let mut end = 0;
    let mut from = 0;
    while let Some(at) = text[from..].find(OPEN).map(|i| i + from) {
        let name_at = at + OPEN.len();
        from = name_at;
        let Some((name, _)) = text[name_at..].split_once('\n') else { break };
        if !tones().contains_key(name) {
            continue;
        }
        let body = name_at + name.len() + 1;
        let Some(close) = text[body..].find(CLOSE) else { break };
        let start = if text[end..at].ends_with("\n\n") { at - 2 } else { at };
        end = body + close + CLOSE.len();
        from = end;
        out.push((start, end, name));
    }
    out
}

/// The tone `instructions` hold, `Default` when none.
pub fn read(instructions: &str) -> &str {
    blocks(instructions).last().map_or(DEFAULT, |b| b.2)
}

/// `instructions` with `tone` in place of the one they held.
pub fn with(instructions: &str, tone: &str) -> String {
    let mut out = String::new();
    let mut at = 0;
    for (start, end, _) in blocks(instructions) {
        out.push_str(&instructions[at..start]);
        at = end;
    }
    out.push_str(&instructions[at..]);
    let text = tones().get(tone).and_then(Value::as_str).unwrap_or_default();
    if tone != DEFAULT && !text.is_empty() {
        if !out.is_empty() {
            out.push_str("\n\n");
        }
        out.push_str(&format!("{OPEN}{tone}\n{text}{CLOSE}"));
    }
    out
}

fn instructions(settings: &Value) -> &str {
    settings.get("systemInstructions").and_then(Value::as_str).unwrap_or_default()
}

/// A phone's pick in the patch to save: the instructions, with only the tone changed.
pub fn save(patch: &mut Map<String, Value>, tone: &Value, current: &Value) {
    if let Some(tone) = tone.as_str().filter(|_| is_tone(tone)) {
        patch.insert("systemInstructions".into(), json!(with(instructions(current), tone)));
    }
}

/// The tone's name for a phone's view of the settings. Always there, so a
/// phone can tell a computer that takes a tone from an older one.
pub fn add_to_settings(view: &mut Value, settings: &Value) {
    if let Some(o) = view.as_object_mut() {
        o.insert(KEY.into(), json!(read(instructions(settings))));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CONCISE: &str = "<nekko-tone>\nConcise\nKeep replies brief and focused on the answer, essential caveats and next steps.\n</nekko-tone>";

    #[test]
    fn a_tone_replaces_only_its_own_block() {
        assert_eq!(with("", "Concise"), CONCISE);
        let mine = "Use tabs.\n\nAnswer in 日本語.\n";
        let concise = with(mine, "Concise");
        assert_eq!(concise, format!("{mine}\n\n{CONCISE}"));
        assert_eq!(read(&concise), "Concise");
        let friendly = with(&concise, "Friendly");
        assert_eq!((read(&friendly), friendly.matches(OPEN).count()), ("Friendly", 1));
        assert_eq!(with(&friendly, "Default"), mine);
        // Words after the block stay too.
        assert_eq!(with(&format!("a\n\n{CONCISE}\n\nb"), "Default"), "a\n\nb");
        assert_eq!(with(&format!("{CONCISE}\n\n{CONCISE}"), "Default"), "");
    }

    #[test]
    fn text_that_only_looks_like_a_tone_is_the_users() {
        for t in ["<nekko-tone>\nPirate\nArr.\n</nekko-tone>", "<nekko-tone>\nConcise\nno end", "<nekko-tone>"] {
            assert_eq!(read(t), "Default", "{t}");
            assert_eq!(with(t, "Default"), t);
        }
    }

    #[test]
    fn every_tone_has_its_text() {
        let names: Vec<&String> = tones().keys().collect();
        assert_eq!(names.len(), 5, "{names:?}");
        assert!(tones().iter().all(|(n, t)| (n == DEFAULT) == t.as_str().is_some_and(str::is_empty)));
        for bad in [json!("concise"), json!("Be a pirate"), json!(null), json!({ "Concise": "" })] {
            assert!(!is_tone(&bad), "{bad}");
        }
    }
}
