//! Languages in Voice (spec/chat/chat-modes-and-configurations.md, "Languages").
//!
//! `voiceLanguage` in a voice chat's settings is a Whisper-style code (`es`, `ja`)
//! or `auto`. Narrate and Voice over use it to pick a voice that speaks the
//! language, and Voice over's Translate uses it as the target. Kokoro is
//! English only, so any other language is read by one of the computer's own
//! voices: when no voice is chosen, the first one for the language is used, and
//! a Kokoro voice chosen for another language is refused with a plain message. A stale
//! system voice from another language falls back to a matching system voice.

use serde_json::{Value, json};

/// The languages the panel offers, as Whisper codes with the English name a prompt uses.
pub const LANGUAGES: &[(&str, &str)] = &[
    ("en", "English"),
    ("es", "Spanish"),
    ("fr", "French"),
    ("de", "German"),
    ("it", "Italian"),
    ("pt", "Portuguese"),
    ("nl", "Dutch"),
    ("pl", "Polish"),
    ("ru", "Russian"),
    ("tr", "Turkish"),
    ("ar", "Arabic"),
    ("hi", "Hindi"),
    ("zh", "Chinese"),
    ("ja", "Japanese"),
    ("ko", "Korean"),
];

/// A language code from settings: two or three lowercase letters, never `auto`.
pub fn code_of(params: &Value) -> Option<String> {
    params
        .get("voiceLanguage")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|l| (2..=3).contains(&l.len()) && l.bytes().all(|b| b.is_ascii_lowercase()))
        .map(str::to_string)
}

/// The language's English name, or the code itself when it is not one of ours.
pub fn name_of(code: &str) -> String {
    LANGUAGES.iter().find(|(c, _)| *c == code).map_or_else(|| code.to_string(), |(_, n)| (*n).to_string())
}

/// The code of a language named in words (`French`, `japanese`), for a message that names it.
pub fn code_for_name(name: &str) -> Option<String> {
    let n = name.trim().trim_end_matches('.').to_ascii_lowercase();
    LANGUAGES.iter().find(|(c, l)| l.to_ascii_lowercase() == n || *c == n).map(|(c, _)| (*c).to_string())
}

/// The first part of a locale (`ja-JP`, `ja_JP`, `en-us`, `cmn`) as a language code.
fn primary(locale: &str) -> String {
    let p = locale.split(['-', '_']).next().unwrap_or("").to_ascii_lowercase();
    // espeak-ng names Mandarin and Cantonese by their own codes.
    match p.as_str() {
        "cmn" | "yue" => "zh".into(),
        _ => p,
    }
}

/// Whether a voice's locale speaks `code`.
pub fn speaks(locale: &str, code: &str) -> bool {
    primary(locale) == code
}

/// Kokoro's voices are English only.
pub fn kokoro_speaks(code: &str) -> bool {
    code == "en"
}

/// The language a text is plainly written in when its script says so (kana, hangul, han,
/// Cyrillic, Arabic, Devanagari). Latin text could be any of a dozen languages, so it is never guessed.
pub fn detect_script(text: &str) -> Option<&'static str> {
    let (mut kana, mut hangul, mut han, mut cyr, mut arab, mut deva, mut other) = (0, 0, 0, 0, 0, 0, 0);
    for c in text.chars().filter(|c| c.is_alphabetic()) {
        match c as u32 {
            0x3040..=0x30FF | 0x31F0..=0x31FF => kana += 1,
            0xAC00..=0xD7AF | 0x1100..=0x11FF => hangul += 1,
            0x4E00..=0x9FFF | 0x3400..=0x4DBF => han += 1,
            0x0400..=0x04FF => cyr += 1,
            0x0600..=0x06FF => arab += 1,
            0x0900..=0x097F => deva += 1,
            _ => other += 1,
        }
    }
    let total = kana + hangul + han + cyr + arab + deva + other;
    if total == 0 {
        return None;
    }
    // Kana in a text means Japanese even when most letters are han.
    let (code, n) = if kana > 0 && kana + han >= total / 2 {
        ("ja", kana + han)
    } else {
        [("ko", hangul), ("zh", han), ("ru", cyr), ("ar", arab), ("hi", deva)]
            .into_iter()
            .max_by_key(|(_, n)| *n)
            .filter(|(_, n)| *n > 0)?
    };
    (n * 2 >= total).then_some(code)
}

/// The id of the first of the computer's own voices that speaks `code`.
pub fn pick_voice(voices: &[Value], code: &str) -> Option<String> {
    voices
        .iter()
        .find(|v| v["locale"].as_str().is_some_and(|l| speaks(l, code)))
        .and_then(|v| v["id"].as_str())
        .map(str::to_string)
}

/// What a person is told when the language has no voice to read it.
pub fn no_voice(code: &str) -> String {
    format!(
        "This computer has no {} voice. Kokoro voices speak English only, so add a {} voice in your system's speech settings, or pick another language.",
        name_of(code),
        name_of(code)
    )
}

/// The language a turn speaks in: the chosen one, else (for a typed script) what its script says.
pub fn language_of(params: &Value, text: Option<&str>) -> Option<String> {
    code_of(params).or_else(|| text.and_then(detect_script).map(str::to_string))
}

/// `params` with a voice that speaks the language. A voice already chosen stays, unless it is
/// a Kokoro voice for another language (refused). With none chosen and a language other than
/// English, the computer's first voice for it is used.
pub fn with_voice(params: &Value, language: Option<&str>, system: &[Value]) -> Result<Value, String> {
    let mut out = params.clone();
    let Some(code) = language.filter(|c| !kokoro_speaks(c)) else { return Ok(out) };
    let chosen = params.get("voiceId").and_then(Value::as_str).filter(|v| !v.trim().is_empty());
    match chosen {
        Some(id) if id.starts_with("kokoro:") => Err(format!(
            "Kokoro voices speak English only. Pick one of this computer's {} voices, or choose English.",
            name_of(code)
        )),
        Some(id) if system.iter().any(|v| v["id"] == id && v["locale"].as_str().is_some_and(|l| speaks(l, code))) => {
            Ok(out)
        }
        _ => {
            let id = pick_voice(system, code).ok_or_else(|| no_voice(code))?;
            out["voiceId"] = json!(id);
            Ok(out)
        }
    }
}

/// `with_voice` after asking the computer for its voices (only when a language needs one).
pub async fn resolve(params: &Value, language: Option<&str>) -> Result<Value, String> {
    if language.is_none_or(kokoro_speaks) {
        return Ok(params.clone());
    }
    let system = crate::voice_turns::system_voices()
        .await
        .map(|v| v["voices"].as_array().cloned().unwrap_or_default())
        .unwrap_or_default();
    with_voice(params, language, &system)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn voices() -> Vec<Value> {
        vec![
            json!({ "id": "Samantha", "locale": "en-US" }),
            json!({ "id": "Kyoko", "locale": "ja-JP" }),
            json!({ "id": "Monica", "locale": "es-ES" }),
            json!({ "id": "cmn", "locale": "cmn" }),
        ]
    }

    #[test]
    fn a_language_code_is_two_or_three_lowercase_letters_and_auto_is_none() {
        assert_eq!(code_of(&json!({ "voiceLanguage": "ja" })).as_deref(), Some("ja"));
        assert_eq!(code_of(&json!({ "voiceLanguage": "auto" })), None);
        assert_eq!(code_of(&json!({ "voiceLanguage": "--x" })), None);
        assert_eq!(code_of(&json!({})), None);
        assert_eq!(name_of("ja"), "Japanese");
        assert_eq!(name_of("xx"), "xx");
        assert_eq!(code_for_name(" French. ").as_deref(), Some("fr"));
        assert_eq!(code_for_name("klingon"), None);
    }

    #[test]
    fn locales_match_their_language_whatever_the_separator_or_case() {
        assert!(speaks("ja_JP", "ja") && speaks("en-GB", "en") && speaks("EN-us", "en") && speaks("cmn", "zh"));
        assert!(!speaks("es-ES", "fr"));
    }

    #[test]
    fn only_a_plain_script_is_taken_as_the_texts_language() {
        assert_eq!(detect_script("こんにちは、世界"), Some("ja"));
        assert_eq!(detect_script("日本語のテキストです。"), Some("ja"));
        assert_eq!(detect_script("你好，世界"), Some("zh"));
        assert_eq!(detect_script("안녕하세요"), Some("ko"));
        assert_eq!(detect_script("Привет, мир"), Some("ru"));
        assert_eq!(detect_script("Hola, mundo"), None);
        assert_eq!(detect_script("Use the 日本語 word"), None);
        assert_eq!(detect_script("1234 !?"), None);
    }

    #[test]
    fn no_voice_chosen_takes_the_computers_voice_for_a_non_english_language() {
        let p = with_voice(&json!({ "speed": 1 }), Some("ja"), &voices()).unwrap();
        assert_eq!(p["voiceId"], "Kyoko");
        assert_eq!(with_voice(&json!({}), Some("zh"), &voices()).unwrap()["voiceId"], "cmn");
        // English and no language leave the voice to Kokoro's default.
        assert!(with_voice(&json!({}), Some("en"), &voices()).unwrap().get("voiceId").is_none());
        assert!(with_voice(&json!({}), None, &voices()).unwrap().get("voiceId").is_none());
        assert_eq!(with_voice(&json!({ "voiceId": "Samantha" }), Some("ja"), &voices()).unwrap()["voiceId"], "Kyoko");
        // A matching computer voice already chosen stays.
        assert_eq!(with_voice(&json!({ "voiceId": "Monica" }), Some("es"), &voices()).unwrap()["voiceId"], "Monica");
    }

    #[test]
    fn a_kokoro_voice_or_a_missing_voice_is_refused_in_plain_words() {
        let e = with_voice(&json!({ "voiceId": "kokoro:af_heart" }), Some("ja"), &voices()).unwrap_err();
        assert!(e.contains("English only") && e.contains("Japanese"), "{e}");
        let e = with_voice(&json!({}), Some("de"), &voices()).unwrap_err();
        assert!(e.contains("no German voice") && e.contains("Kokoro"), "{e}");
    }
}
