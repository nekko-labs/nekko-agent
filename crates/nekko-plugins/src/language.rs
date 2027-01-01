//! Language packs (#5467): a Style plugin's JSON file that maps the app's English texts to another
//! language, like `{ "Close": "Chiudi", "Added {n} days ago": "Aggiunto {n} giorni fa" }`.
//!
//! The file only holds words. The app looks them up by the English it already shows, so a pack can't add
//! a text, a link or a control; a text it lacks shows in English.

use crate::Store;
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;

/// The largest file and the most texts one language may have.
pub const MAX_LANGUAGE_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_TEXTS: usize = 20_000;
const MAX_TEXT_CHARS: usize = 4_000;
/// How many problems are named before the rest are only counted.
const SHOWN: usize = 10;

/// The `{name}` blanks of a text, sorted.
fn blanks(text: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(open) = rest.find('{') {
        rest = &rest[open + 1..];
        let end = rest.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).unwrap_or(rest.len());
        if end > 0 && rest[end..].starts_with('}') {
            out.push(&rest[..end]);
        }
    }
    out.sort_unstable();
    out
}

/// Characters that hide or reorder text on screen.
fn deceives(c: char) -> bool {
    (c.is_control() && c != '\n')
        || matches!(c, '\u{200B}' | '\u{200E}' | '\u{200F}' | '\u{2028}'..='\u{202E}' | '\u{2060}'..='\u{2069}' | '\u{FEFF}')
}

/// Reads a language file, or says everything that is wrong with it.
pub fn read_texts(bytes: &[u8]) -> Result<BTreeMap<String, String>, Vec<String>> {
    if bytes.len() > MAX_LANGUAGE_BYTES {
        return Err(vec![format!("it is larger than {} MB", MAX_LANGUAGE_BYTES / 1024 / 1024)]);
    }
    let Ok(Value::Object(map)) = serde_json::from_slice::<Value>(bytes) else {
        return Err(vec!["it must be a JSON object of English texts and their translations".into()]);
    };
    if map.len() > MAX_TEXTS {
        return Err(vec![format!("it has more than {MAX_TEXTS} texts")]);
    }
    let mut out = BTreeMap::new();
    let mut errors = Vec::new();
    for (english, value) in map {
        let short: String = english.chars().take(60).collect();
        let Some(text) = value.as_str() else {
            errors.push(format!("\"{short}\" must have a text"));
            continue;
        };
        // The part after a bar is a note for the translator, never shown.
        let shown = english.rsplit_once('|').map_or(english.as_str(), |(t, _)| t);
        if text.trim().is_empty() {
            errors.push(format!("\"{short}\" has an empty translation"));
        } else if text.chars().count() > MAX_TEXT_CHARS {
            errors.push(format!("\"{short}\" has a translation longer than {MAX_TEXT_CHARS} characters"));
        } else if text.chars().any(deceives) {
            errors.push(format!("\"{short}\" has a hidden or direction-changing character"));
        } else if blanks(shown) != blanks(text) {
            errors.push(format!("\"{short}\" must keep the same {{blanks}}"));
        } else {
            out.insert(english, text.to_string());
        }
    }
    if errors.is_empty() {
        return Ok(out);
    }
    let more = errors.len().saturating_sub(SHOWN);
    errors.truncate(SHOWN);
    if more > 0 {
        errors.push(format!("and {more} more"));
    }
    Err(errors)
}

/// One language a plugin that is on brings, with its texts.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct LanguagePack {
    pub plugin: String,
    /// The plugin's name.
    pub name: String,
    pub id: String,
    pub label: String,
    pub texts: BTreeMap<String, String>,
}

impl Store {
    /// The languages of the plugins that are on. Two plugins may bring the same one: the first by plugin id wins.
    /// One whose file no longer reads is left out.
    pub fn languages(&self, safe_mode: bool) -> Result<Vec<LanguagePack>, String> {
        let mut out: Vec<LanguagePack> = Vec::new();
        let mut active = self.active(safe_mode)?;
        active.sort_by(|a, b| a.id.cmp(&b.id));
        for p in active {
            let Ok(m) = self.manifest(&p) else { continue };
            for l in &m.contributes.languages {
                let path = l.file.split('/').fold(self.plugin_dir(&p), |acc, part| acc.join(part));
                let Some(texts) = std::fs::read(path).ok().and_then(|b| read_texts(&b).ok()) else { continue };
                if !out.iter().any(|x| x.id == l.id) {
                    out.push(LanguagePack {
                        plugin: p.id.clone(),
                        name: p.name.clone(),
                        id: l.id.clone(),
                        label: l.label.clone(),
                        texts,
                    });
                }
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_language_file_is_words_with_the_same_blanks() {
        let ok = read_texts(r#"{"Close":"Chiudi","Added {n} days ago":"Aggiunto {n} giorni fa","Open|state":"Aperto","{a} of {b}":"{b}: {a}"}"#.as_bytes()).unwrap();
        assert_eq!(ok["Open|state"], "Aperto");
        assert_eq!(ok.len(), 4);
        let e = read_texts(
            "{\"Close\":3,\"Save\":\" \",\"{n} left\":\"ne restano\",\"Cancel\":\"An\u{202E}nulla\"}".as_bytes(),
        )
        .unwrap_err();
        assert_eq!(e.len(), 4, "{e:?}");
        assert!(e.iter().any(|x| x.contains("\"Close\" must have a text")));
        assert!(e.iter().any(|x| x.contains("\"Save\" has an empty translation")));
        assert!(e.iter().any(|x| x.contains("\"{n} left\" must keep the same {blanks}")));
        assert!(e.iter().any(|x| x.contains("direction-changing")));
        for bad in ["[]", "\"Chiudi\"", "{"] {
            assert!(read_texts(bad.as_bytes()).unwrap_err()[0].contains("must be a JSON object"));
        }
    }

    #[test]
    fn many_problems_are_counted_not_listed() {
        let many: serde_json::Map<String, Value> = (0..40).map(|i| (format!("t{i}"), Value::Null)).collect();
        let e = read_texts(&serde_json::to_vec(&many).unwrap()).unwrap_err();
        assert_eq!((e.len(), e.last().unwrap().as_str()), (SHOWN + 1, "and 30 more"));
    }

    #[test]
    fn blanks_are_names_in_braces() {
        assert_eq!(blanks("{b} and {a}, not {} or {a b} or {"), ["a", "b"]);
    }
}
