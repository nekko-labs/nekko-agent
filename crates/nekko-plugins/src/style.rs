//! A person's customizations, and exporting them as a Style plugin (#4335).
//!
//! One document says how a person set Nekko up: which pieces show ([What
//! shows](../../../spec/desktop/show-or-hide-each-piece.md)), the theme, the
//! rail's order, where they moved things, and which of those this device
//! keeps to itself. The engine owns it, so it can sync and export with no
//! window open. The theme and the rail stay in `settings.json`, where the app
//! already reads them; the rest lives in `customizations.json`.
//!
//! Exporting writes an ordinary `.nekko` package of level Style: the pieces
//! and the theme, nothing that runs. Importing one is installing it.

use crate::Level;
use crate::manifest::ALWAYS_SHOWN_PIECES;
use crate::package::read_package;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};

const FILE: &str = "customizations.json";
/// The top-level fields a device can keep to itself instead of following sync.
pub const FIELDS: &[&str] = &["pieces", "theme", "nav", "placements", "fleetCanvas"];
const MAX_PIECES: usize = 200;
const MAX_PLACEMENTS: usize = 500;

/// What `customizations.json` holds: the parts not kept in `settings.json`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Local {
    /// Piece id to `show`, `hide` or `auto`; None until the person's choices
    /// were first saved here (a desktop then carries its old ones over).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pieces: Option<BTreeMap<String, String>>,
    /// Unset until chosen, so a fresh computer follows the cloud.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fleet_canvas: Option<Value>,
    /// Surface id to a slot, or `{ slot, layout }`.
    #[serde(default)]
    pub placements: BTreeMap<String, Value>,
    #[serde(default)]
    pub device_only: Vec<String>,
    /// The plugin layout (`<plugin id>:<layout id>`) the Agents page draws on
    /// this computer (#4336); None for Nekko's own. It never syncs or exports:
    /// a layout stays on the computer where it was chosen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout: Option<String>,
    /// How the message box is drawn on this computer (#4958): `card` (today's)
    /// or `panel`, docked at the bottom like a terminal panel. None is "never
    /// chosen": an arrangement a plugin theme names (#4960) may then decide,
    /// else the card. Like `layout`, it never syncs or exports.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub composer_style: Option<String>,
    /// How Nekko's own Agents page shows open chats on this computer: `tabs` or
    /// `board`. None is "never chosen": an arrangement a plugin theme names
    /// (#4960) may then decide, else the board. Like `layout` it never syncs or exports.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agents_view: Option<String>,
}

fn piece_id(s: &str) -> bool {
    (1..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn surface_or_slot(s: &str, max: usize) -> bool {
    (1..=max).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"._:-".contains(&b))
}

/// The pieces in `v` that are shaped right; anything else is dropped. Never fails.
pub fn clean_pieces(v: &Value) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    if let Some(o) = v.as_object() {
        for (k, x) in o.iter().take(MAX_PIECES) {
            if let Some(s) = x.as_str()
                && piece_id(k)
                && matches!(s, "show" | "hide" | "auto")
            {
                out.insert(k.clone(), s.to_string());
            }
        }
    }
    out
}

/// The placements in `v` that are shaped right. Never fails.
pub fn clean_placements(v: &Value) -> BTreeMap<String, Value> {
    let mut out = BTreeMap::new();
    if let Some(o) = v.as_object() {
        for (k, x) in o.iter().take(MAX_PLACEMENTS) {
            if !surface_or_slot(k, 128) {
                continue;
            }
            let ok = match x {
                Value::String(s) => surface_or_slot(s, 64),
                Value::Object(p) => {
                    p.get("slot").and_then(Value::as_str).is_some_and(|s| surface_or_slot(s, 64))
                        && p.get("layout").is_none_or(|l| l.as_str().is_some_and(|l| surface_or_slot(l, 128)))
                        && p.keys().all(|k| k == "slot" || k == "layout")
                }
                _ => false,
            };
            if ok {
                out.insert(k.clone(), x.clone());
            }
        }
    }
    out
}

/// A plugin layout's id, `<plugin id>:<layout id>`, if `v` is one.
pub fn clean_layout(v: &Value) -> Option<String> {
    v.as_str()
        .filter(|s| surface_or_slot(s, 128) && s.split_once(':').is_some_and(|(p, l)| !p.is_empty() && !l.is_empty()))
        .map(String::from)
}

/// The fields in `v` a device may keep to itself.
pub fn clean_device_only(v: &Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for s in v.as_array().into_iter().flatten().filter_map(Value::as_str) {
        if FIELDS.contains(&s) && !out.iter().any(|x| x == s) {
            out.push(s.to_string());
        }
    }
    out
}

/// `panel` or `card` if `v` says so; anything else is None (not chosen).
pub fn clean_composer_style(v: &Value) -> Option<String> {
    v.as_str().filter(|s| matches!(*s, "card" | "panel")).map(String::from)
}

/// `tabs` or `board` if `v` says so; anything else is None (not chosen).
pub fn clean_agents_view(v: &Value) -> Option<String> {
    v.as_str().filter(|s| matches!(*s, "board" | "tabs")).map(String::from)
}

fn path(data_dir: &Path) -> PathBuf {
    data_dir.join(FILE)
}

pub fn clean_fleet_canvas(v: &Value) -> Option<Value> {
    let background = v["background"].as_str()?;
    let spacing = v["spacing"].as_u64()?;
    if !matches!(background, "dots" | "grid" | "plain") || !matches!(spacing, 16 | 24 | 32) {
        return None;
    }
    Some(json!({"background": background, "spacing": spacing}))
}

/// The saved document; the defaults when there is none or it is damaged.
pub fn load(data_dir: &Path) -> Local {
    let Ok(text) = std::fs::read_to_string(path(data_dir)) else { return Local::default() };
    let Ok(v) = serde_json::from_str::<Value>(&text) else { return Local::default() };
    Local {
        fleet_canvas: v.get("fleetCanvas").and_then(clean_fleet_canvas),
        pieces: v.get("pieces").filter(|p| p.is_object()).map(clean_pieces),
        placements: v.get("placements").map(clean_placements).unwrap_or_default(),
        device_only: v.get("deviceOnly").map(clean_device_only).unwrap_or_default(),
        layout: v.get("layout").and_then(clean_layout),
        composer_style: v.get("composerStyle").and_then(clean_composer_style),
        agents_view: v.get("agentsView").and_then(clean_agents_view),
    }
}

/// Applies `patch` (any of `pieces`, `placements`, `deviceOnly`, `layout`,
/// `composerStyle`, `agentsView`) and
/// saves. `layout: null`, or anything that isn't a plugin layout's id, goes
/// back to Nekko's own.
pub fn update(data_dir: &Path, patch: &Value) -> Result<Local, String> {
    let mut doc = load(data_dir);
    if let Some(p) = patch.get("fleetCanvas") {
        doc.fleet_canvas = clean_fleet_canvas(p);
    }
    if let Some(p) = patch.get("pieces") {
        doc.pieces = Some(clean_pieces(p));
    }
    if let Some(p) = patch.get("placements") {
        doc.placements = clean_placements(p);
    }
    if let Some(p) = patch.get("deviceOnly") {
        doc.device_only = clean_device_only(p);
    }
    if let Some(p) = patch.get("layout") {
        doc.layout = clean_layout(p);
    }
    if let Some(p) = patch.get("composerStyle") {
        doc.composer_style = clean_composer_style(p);
    }
    if let Some(p) = patch.get("agentsView") {
        doc.agents_view = clean_agents_view(p);
    }
    let text = serde_json::to_string_pretty(&doc).map_err(|e| e.to_string())?;
    let tmp = path(data_dir).with_extension("json.tmp");
    std::fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, text).map_err(|e| format!("could not save: {e}"))?;
    std::fs::rename(&tmp, path(data_dir)).map_err(|e| format!("could not save: {e}"))?;
    Ok(doc)
}

/// The settings a document's `theme` and `nav` stand for, by settings key.
pub const THEME_KEYS: &[(&str, &str)] = &[
    ("mode", "theme"),
    ("preset", "themePreset"),
    ("accent", "accent"),
    ("accent2", "accent2"),
    ("fontSans", "fontSans"),
    ("fontMono", "fontMono"),
    ("textScale", "textScale"),
];

/// The whole document: `local` plus the theme and rail read from `settings`.
pub fn document(local: &Local, settings: &Value) -> Value {
    let mut theme = Map::new();
    for (k, s) in THEME_KEYS {
        theme.insert((*k).into(), settings.get(*s).cloned().unwrap_or(Value::Null));
    }
    json!({
        "format": 1,
        "pieces": local.pieces,
        "theme": theme,
        "nav": { "order": settings.get("navOrder").cloned().unwrap_or(Value::Null),
                 "views": settings.get("sidebarViews").cloned().unwrap_or(Value::Null) },
        "placements": local.placements,
        "fleetCanvas": local.fleet_canvas,
        "deviceOnly": local.device_only,
        "layout": local.layout,
        // null: never chosen on this computer, so a plugin theme's arrangement may decide.
        "composerStyle": local.composer_style,
        "agentsView": local.agents_view,
    })
}

/// The `settings.json` patch for a document patch's `theme` and `nav`, or None
/// when it has neither. Only known keys pass; settings checks the values.
pub fn settings_patch(patch: &Value) -> Option<Value> {
    let mut out = Map::new();
    if let Some(t) = patch.get("theme").and_then(Value::as_object) {
        for (k, s) in THEME_KEYS {
            if let Some(v) = t.get(*k) {
                out.insert((*s).into(), v.clone());
            }
        }
    }
    if let Some(n) = patch.get("nav").and_then(Value::as_object) {
        if let Some(v) = n.get("order") {
            out.insert("navOrder".into(), v.clone());
        }
        if let Some(v) = n.get("views") {
            out.insert("sidebarViews".into(), v.clone());
        }
    }
    (!out.is_empty()).then_some(Value::Object(out))
}

/// What an export carries besides the pieces: its name and the theme as a
/// plugin theme (the client resolves the person's preset and accents to colours).
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportOptions {
    pub name: String,
    #[serde(default)]
    pub theme: Option<Value>,
    #[serde(default)]
    pub author: Option<String>,
}

/// A package's id from its name: `local.<name>`, which only this person's
/// exports use, so importing an export again is an update.
pub fn export_id(name: &str) -> String {
    let mut slug = String::new();
    for c in name.trim().to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            slug.push(c);
        } else if !slug.ends_with('-') && !slug.is_empty() {
            slug.push('-');
        }
    }
    let slug = slug.trim_end_matches('-');
    let slug: String = slug.chars().take(48).collect();
    let slug = slug.trim_end_matches('-');
    format!("local.{}", if slug.is_empty() { "my-setup" } else { slug })
}

/// The pieces as a plugin carries them: on or off. A contextual choice (`auto`)
/// is each piece's default already, so it is left out. A piece a plugin may not
/// hide (`ALWAYS_SHOWN_PIECES`) is left out when it is hidden, so the export still
/// installs (the plugin reader refuses hiding it).
pub fn plugin_pieces(pieces: &BTreeMap<String, String>) -> Map<String, Value> {
    pieces
        .iter()
        .filter_map(|(k, v)| match v.as_str() {
            "show" => Some((k.clone(), Value::Bool(true))),
            "hide" if !ALWAYS_SHOWN_PIECES.contains(&k.as_str()) => Some((k.clone(), Value::Bool(false))),
            _ => None,
        })
        .collect()
}

/// A `.nekko` package of level Style with these pieces and theme. `version`
/// grows with time so a later export of the same name updates an earlier one.
pub fn export(
    pieces: &BTreeMap<String, String>,
    opts: &ExportOptions,
    version: &str,
) -> Result<(String, Vec<u8>), String> {
    let name = opts.name.trim();
    if name.is_empty() || name.chars().count() > 60 {
        return Err("give it a name of up to 60 characters".into());
    }
    let id = export_id(name);
    let mut contributes = Map::new();
    let pieces = plugin_pieces(pieces);
    if !pieces.is_empty() {
        contributes.insert("pieces".into(), Value::Object(pieces));
    }
    if let Some(theme) = &opts.theme {
        let mut t = theme.as_object().cloned().ok_or("the theme must be an object")?;
        t.insert("id".into(), json!("theme"));
        t.insert("label".into(), json!(name));
        contributes.insert("themes".into(), json!([t]));
    }
    if contributes.is_empty() {
        return Err("there is nothing to export yet: no theme and no pieces changed".into());
    }
    let mut manifest = json!({
        "format": 2,
        "kind": "plugin",
        "id": id,
        "name": name,
        "version": version,
        "description": "What shows and the theme, exported from Nekko",
        "platforms": ["desktop", "phone"],
        "contributes": contributes,
    });
    if let Some(a) = opts.author.as_deref().map(str::trim).filter(|a| !a.is_empty() && a.chars().count() <= 80) {
        manifest["author"] = json!({ "name": a });
    }
    Ok((id, pack(&manifest)?))
}

/// One saved prompt to share (#5463).
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptExport {
    pub name: String,
    pub text: String,
}

/// A `.nekko` package of level Style with this one prompt, as text. Its id is
/// `local.prompt-<name>`, so it never takes the place of an exported look.
pub fn export_prompt(prompt: &PromptExport, version: &str) -> Result<(String, Vec<u8>), String> {
    let (name, text) = (prompt.name.trim(), prompt.text.trim());
    if name.is_empty() || name.chars().count() > 60 {
        return Err("give it a name of up to 60 characters".into());
    }
    if text.is_empty() {
        return Err("the prompt is empty".into());
    }
    let id = export_id(&format!("prompt {name}"));
    let manifest = json!({
        "format": 2,
        "kind": "plugin",
        "id": id,
        "name": name,
        "version": version,
        "description": "A saved prompt, shared from Nekko",
        "platforms": ["desktop"],
        "contributes": { "savedPrompts": [{ "id": "prompt", "label": name, "text": text }] },
    });
    Ok((id, pack(&manifest)?))
}

/// The package of a plugin that is only its manifest, read back with the
/// normal checks before it is returned. Never above Style.
fn pack(manifest: &Value) -> Result<Vec<u8>, String> {
    let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default();
    w.start_file("nekko.json", options).map_err(|e| e.to_string())?;
    w.write_all(serde_json::to_string_pretty(manifest).map_err(|e| e.to_string())?.as_bytes())
        .map_err(|e| e.to_string())?;
    let bytes = w.finish().map_err(|e| e.to_string())?.into_inner();
    let pkg = read_package(Cursor::new(&bytes), &[]).map_err(|e| e.join("; "))?;
    if pkg.manifest.level != Level::Style {
        return Err("an export may only hold Style pieces".into());
    }
    Ok(bytes)
}

/// A version that grows with time: `1.<yyyymmdd>.<hhmmss>` (UTC).
pub fn export_version(unix_secs: u64) -> String {
    let days = (unix_secs / 86_400) as i64;
    let secs = unix_secs % 86_400;
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("1.{y:04}{m:02}{d:02}.{}", secs / 3600 * 10_000 + secs % 3600 / 60 * 100 + secs % 60)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_export_never_carries_a_hidden_approvals_piece() {
        let pieces = BTreeMap::from([
            ("asks".to_string(), "hide".to_string()),
            ("logs".to_string(), "hide".to_string()),
            ("model".to_string(), "show".to_string()),
        ]);
        let out = plugin_pieces(&pieces);
        assert!(!out.contains_key("asks"));
        assert_eq!(out["logs"], Value::Bool(false));
        assert_eq!(out["model"], Value::Bool(true));
    }

    #[test]
    fn a_shared_prompt_is_a_style_plugin_with_its_whole_text() {
        let p = PromptExport { name: " Weekly summary! ".into(), text: "Line one\nLine two\n".into() };
        let (id, bytes) = export_prompt(&p, "1.0.0").unwrap();
        assert_eq!(id, "local.prompt-weekly-summary");
        let pkg = read_package(Cursor::new(&bytes), &[]).unwrap();
        assert_eq!((pkg.manifest.level, pkg.files.len()), (Level::Style, 1));
        let saved = &pkg.manifest.contributes.saved_prompts[0];
        assert_eq!((saved.label.as_str(), saved.text.as_str()), ("Weekly summary!", "Line one\nLine two"));
        // What someone installing it reads first.
        assert_eq!(pkg.consent().prompts, pkg.manifest.contributes.saved_prompts);

        let bad = |name: &str, text: &str| {
            export_prompt(&PromptExport { name: name.into(), text: text.into() }, "1.0.0").unwrap_err()
        };
        assert!(bad("", "x").contains("name") && bad("x", " ").contains("empty"));
        assert!(!bad("x", &"y".repeat(10_001)).is_empty(), "a prompt longer than a plugin may hold says so");
    }

    #[test]
    fn bad_fields_are_dropped_not_fatal() {
        let p = clean_pieces(&json!({ "model": "hide", "Bad Id": "show", "effort": "maybe", "cost": "show" }));
        assert_eq!(p.len(), 2);
        let pl = clean_placements(
            &json!({ "control.chat.effort": "titlebar.end", "x": { "slot": "rail", "layout": "nekko.expert" }, "y": 3, "z": { "slot": "a", "other": 1 } }),
        );
        assert_eq!(pl.len(), 2);
        assert_eq!(clean_device_only(&json!(["theme", "theme", "secrets", "nav"])), vec!["theme", "nav"]);
    }

    #[test]
    fn the_layout_is_a_plugin_layout_id_or_none() {
        assert_eq!(clean_layout(&json!("com.example.grid:main")).as_deref(), Some("com.example.grid:main"));
        for bad in [json!("nekko.expert"), json!(":main"), json!("com.example:"), json!("a b:c"), json!(3), Value::Null]
        {
            assert_eq!(clean_layout(&bad), None, "{bad}");
        }
        let dir = std::env::temp_dir().join(format!("nekko-style-layout-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(
            update(&dir, &json!({ "layout": "com.example.grid:main" })).unwrap().layout.as_deref(),
            Some("com.example.grid:main")
        );
        // Other fields leave it alone; null puts Nekko's back.
        assert!(update(&dir, &json!({ "pieces": {} })).unwrap().layout.is_some());
        assert_eq!(document(&load(&dir), &json!({}))["layout"], json!("com.example.grid:main"));
        assert_eq!(update(&dir, &json!({ "layout": null })).unwrap().layout, None);
        assert_eq!(document(&load(&dir), &json!({}))["layout"], Value::Null);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_composer_style_is_card_or_panel_and_stays_on_this_computer() {
        assert_eq!(clean_composer_style(&json!("panel")).as_deref(), Some("panel"));
        for bad in [json!("Panel"), json!("dock"), json!(1), Value::Null] {
            assert_eq!(clean_composer_style(&bad), None, "{bad}");
        }
        let dir = std::env::temp_dir().join(format!("nekko-style-composer-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(document(&load(&dir), &json!({}))["composerStyle"], Value::Null);
        update(&dir, &json!({ "composerStyle": "panel" })).unwrap();
        // Other fields leave it alone; the document says it; "card" puts today's back.
        assert!(update(&dir, &json!({ "pieces": {} })).unwrap().composer_style.is_some());
        assert_eq!(document(&load(&dir), &json!({}))["composerStyle"], json!("panel"));
        // "card" is a choice too: it wins over an arrangement's panel.
        assert_eq!(update(&dir, &json!({ "composerStyle": "card" })).unwrap().composer_style.as_deref(), Some("card"));
        assert_eq!(document(&load(&dir), &json!({}))["composerStyle"], json!("card"));
    }

    #[test]
    fn the_agents_view_is_tabs_or_the_board() {
        assert_eq!(clean_agents_view(&json!("tabs")).as_deref(), Some("tabs"));
        assert_eq!(clean_agents_view(&json!("board")).as_deref(), Some("board"));
        for other in [json!("grid"), json!(1), Value::Null] {
            assert_eq!(clean_agents_view(&other), None, "{other}");
        }
        let dir = std::env::temp_dir().join(format!("nekko-style-agents-view-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(document(&load(&dir), &json!({}))["agentsView"], Value::Null);
        assert_eq!(update(&dir, &json!({ "agentsView": "tabs" })).unwrap().agents_view.as_deref(), Some("tabs"));
        // Other fields leave it alone; "board" is a choice too: it wins over an arrangement's tabs.
        assert!(update(&dir, &json!({ "layout": null })).unwrap().agents_view.is_some());
        assert_eq!(document(&load(&dir), &json!({}))["agentsView"], json!("tabs"));
        assert_eq!(update(&dir, &json!({ "agentsView": "board" })).unwrap().agents_view.as_deref(), Some("board"));
        assert_eq!(document(&load(&dir), &json!({}))["agentsView"], json!("board"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn theme_and_nav_go_to_their_settings_keys() {
        let p = settings_patch(&json!({ "theme": { "preset": "nekko-dark", "textScale": 1.1, "other": 1 }, "nav": { "order": ["agents"] } })).unwrap();
        assert_eq!(p, json!({ "themePreset": "nekko-dark", "textScale": 1.1, "navOrder": ["agents"] }));
        assert!(settings_patch(&json!({ "pieces": {} })).is_none());
    }

    #[test]
    fn an_export_is_a_style_package_that_reads_back() {
        let pieces = clean_pieces(&json!({ "model": "hide", "cost": "show", "hardware": "auto" }));
        let theme = json!({ "mode": "dark", "accent": "#6b4eff", "accent2": "#00c2a8", "paper": "#0b0c14" });
        let (id, bytes) = export(
            &pieces,
            &ExportOptions { name: "My desk setup!".into(), theme: Some(theme), author: None },
            "1.20261208.134501",
        )
        .unwrap();
        assert_eq!(id, "local.my-desk-setup");
        let pkg = read_package(Cursor::new(&bytes), &[]).unwrap();
        assert_eq!(pkg.manifest.level, Level::Style);
        assert_eq!(pkg.manifest.contributes.pieces.get("model"), Some(&json!(false)));
        assert_eq!(pkg.manifest.contributes.pieces.get("cost"), Some(&json!(true)));
        assert!(!pkg.manifest.contributes.pieces.contains_key("hardware"));
        assert_eq!(pkg.manifest.contributes.themes[0].label, "My desk setup!");
        assert!(
            export(&BTreeMap::new(), &ExportOptions { name: "x".into(), theme: None, author: None }, "1.0.0").is_err()
        );
        let bad = json!({ "mode": "dark", "accent": "red", "accent2": "#00c2a8" });
        assert!(export(&pieces, &ExportOptions { name: "x".into(), theme: Some(bad), author: None }, "1.0.0").is_err());
    }

    #[test]
    fn versions_grow_with_time() {
        assert_eq!(export_version(0), "1.19700101.0");
        assert_eq!(export_version(1_796_745_901), "1.20261208.160501");
    }
}
