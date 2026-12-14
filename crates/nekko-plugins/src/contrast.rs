//! Readable colours for the themes in Nekko's official catalog (#4941, moved here with #4948).
//!
//! A theme sets its own text and background colours, so a careless palette can
//! make Nekko unreadable. [`theme_problems`] checks one theme against the WCAG
//! contrast ratios and says, in plain words, which colours to change.

use crate::manifest::{THEME_TOKENS, Theme};

/// Text that is read as text: its ratio against each background it sits on.
pub const MIN_TEXT: f64 = 4.5;
/// Faint text and the accent, which are hints and controls rather than body text.
pub const MIN_FAINT: f64 = 3.0;

fn channel(c: u8) -> f64 {
    let c = f64::from(c) / 255.0;
    if c <= 0.03928 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}

fn luminance(hex: &str) -> Option<f64> {
    let h = hex.strip_prefix('#')?;
    if h.len() != 6 || !h.is_ascii() {
        return None;
    }
    let byte = |i: usize| u8::from_str_radix(&h[i..i + 2], 16).ok();
    Some(0.2126 * channel(byte(0)?) + 0.7152 * channel(byte(2)?) + 0.0722 * channel(byte(4)?))
}

/// The WCAG contrast ratio of two `#rrggbb` colours, from 1 to 21.
pub fn contrast_ratio(a: &str, b: &str) -> Option<f64> {
    let (la, lb) = (luminance(a)?, luminance(b)?);
    let (hi, lo) = if la >= lb { (la, lb) } else { (lb, la) };
    Some((hi + 0.05) / (lo + 0.05))
}

/// What is wrong with a theme's colours, in plain words; empty when it reads well.
/// A theme in the official catalog must set all seven colours, so that none falls back to
/// another theme's.
pub fn theme_problems(theme: &Theme) -> Vec<String> {
    let mut out = Vec::new();
    let get = |key: &str| -> Option<&str> {
        match key {
            "accent" => Some(theme.accent.as_str()),
            _ => theme.tokens.get(key).map(String::as_str),
        }
    };
    for key in THEME_TOKENS {
        if get(key).is_none() {
            out.push(format!(
                "theme \"{}\" must set \"{key}\" (the official catalog's themes set every colour)",
                theme.id
            ));
        }
    }
    let mut check = |text: &str, ground: &str, min: f64, what: &str| {
        let (Some(t), Some(g)) = (get(text), get(ground)) else { return };
        if let Some(r) = contrast_ratio(t, g)
            && r + 1e-9 < min
        {
            out.push(format!(
                "theme \"{}\": {what} ({text} {t} on {ground} {g}) is too faint to read: contrast {r:.2}:1, needs at least {min}:1. Make {text} lighter or darker, further from {ground}",
                theme.id
            ));
        }
    };
    for text in ["ink", "inkSoft"] {
        for ground in ["paper", "surface", "surface2"] {
            check(text, ground, MIN_TEXT, "text");
        }
    }
    check("inkFaint", "paper", MIN_FAINT, "hint text");
    check("accent", "paper", MIN_FAINT, "the accent");
    out
}

/// [`theme_problems`] for every theme in the files of one official plugin's folder, read with
/// the engine's own reader. `Err` holds what stops the folder reading as a plugin at all.
pub fn folder_problems(files: std::collections::BTreeMap<String, Vec<u8>>) -> Result<Vec<String>, Vec<String>> {
    let pkg = crate::package::package_from_official_files(files)?;
    Ok(pkg
        .manifest
        .contributes
        .themes
        .iter()
        .flat_map(theme_problems)
        .map(|p| format!("{}: {p}", pkg.manifest.id))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parse_manifest;

    fn theme() -> Theme {
        let text = r##"{"format":2,"kind":"plugin","id":"com.example.t","name":"T","version":"1.0.0","contributes":{"themes":[
            {"id":"t","label":"T","mode":"dark","accent":"#4d9df8","accent2":"#c792ea","paper":"#1e1f22","surface":"#26282c",
            "surface2":"#2e3035","line":"#393b40","ink":"#dfe1e5","inkSoft":"#a9adb5","inkFaint":"#868a92"}]}}"##;
        parse_manifest(text).unwrap().contributes.themes.remove(0)
    }

    #[test]
    fn known_ratios() {
        assert!((contrast_ratio("#000000", "#ffffff").unwrap() - 21.0).abs() < 1e-9);
        assert!((contrast_ratio("#777777", "#ffffff").unwrap() - 4.48).abs() < 0.01);
        assert_eq!(contrast_ratio("red", "#ffffff"), None);
    }

    #[test]
    fn a_readable_theme_passes() {
        assert_eq!(theme().tokens.len(), 7);
        assert!(theme_problems(&theme()).is_empty());
    }

    #[test]
    fn a_low_contrast_theme_fails_in_plain_words() {
        let mut t = theme();
        t.tokens.insert("inkSoft".into(), "#3a3c40".into());
        t.tokens.insert("inkFaint".into(), "#25272b".into());
        let problems = theme_problems(&t);
        assert!(
            problems.iter().any(|p| p.contains("text (inkSoft #3a3c40 on paper #1e1f22) is too faint to read")
                && p.contains("needs at least 4.5:1")),
            "{problems:?}"
        );
        assert!(problems.iter().any(|p| p.contains("hint text (inkFaint")), "{problems:?}");
        assert!(!problems.iter().any(|p| p.contains("(ink ")), "{problems:?}");
    }

    #[test]
    fn a_faint_accent_and_a_missing_colour_are_named() {
        let mut t = theme();
        t.accent = "#25272b".into();
        t.tokens.remove("line");
        let problems = theme_problems(&t);
        assert!(problems.iter().any(|p| p.contains("the accent (accent #25272b on paper")), "{problems:?}");
        assert!(problems.iter().any(|p| p.contains("must set \"line\"")), "{problems:?}");
    }
}
