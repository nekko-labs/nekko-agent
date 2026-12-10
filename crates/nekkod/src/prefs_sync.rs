//! The person's look for sync (#4335): hands `nekko_cloud::prefs` the fields
//! of the customizations document and writes back what comes from the cloud.
//!
//! A field is None while it is at its default, so a new computer follows the
//! others instead of pinning Nekko's defaults. Only the document's own fields
//! go up: the pieces, the theme keys, the rail and the placements, each
//! cleaned the way `nekko_plugins::style` cleans them.

use nekko_cloud::prefs::{Snapshot, Store};
use nekko_plugins::style;
use nekko_settings::SettingsStore;
use serde_json::{Map, Value, json};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

struct Local {
    settings: Arc<SettingsStore>,
    dir: PathBuf,
    hub: crate::hub::Hub,
}

pub fn store(settings: Arc<SettingsStore>, dir: PathBuf, hub: crate::hub::Hub) -> Arc<dyn Store> {
    Arc::new(Local { settings, dir, hub })
}

/// One change at a time, with `customizations:update`'s own writes.
static LOCK: Mutex<()> = Mutex::new(());

fn theme_of(settings: &Value) -> Value {
    let mut out = Map::new();
    for (k, s) in style::THEME_KEYS {
        out.insert((*k).into(), settings.get(*s).cloned().unwrap_or(Value::Null));
    }
    Value::Object(out)
}

fn nav_of(settings: &Value) -> Value {
    json!({ "order": settings.get("navOrder").cloned().unwrap_or(Value::Null),
            "views": settings.get("sidebarViews").cloned().unwrap_or(Value::Null) })
}

fn defaults() -> Value {
    Value::Object(nekko_settings::defaults())
}

impl Local {
    fn values(&self) -> Snapshot {
        let local = style::load(&self.dir);
        let settings = self.settings.get();
        let fresh = defaults();
        let mut values = std::collections::BTreeMap::new();
        if let Some(p) = local.pieces.filter(|p| !p.is_empty()) {
            values.insert("pieces".into(), json!(p));
        }
        if !local.placements.is_empty() {
            values.insert("placements".into(), json!(local.placements));
        }
        let theme = theme_of(&settings);
        if theme != theme_of(&fresh) {
            values.insert("theme".into(), theme);
        }
        let nav = nav_of(&settings);
        if nav != nav_of(&fresh) {
            values.insert("nav".into(), nav);
        }
        Snapshot { values, device_only: local.device_only }
    }

    fn announce(&self, theme: bool) {
        let settings = self.settings.get();
        if theme {
            self.hub.publish(crate::settings::APPEARANCE_UPDATED, crate::settings::appearance_of(&settings), false);
        }
        let doc = style::document(&style::load(&self.dir), &settings);
        self.hub.publish(crate::customizations::CHANGED, doc, false);
    }
}

impl Store for Local {
    fn snapshot(&self) -> Result<Snapshot, String> {
        Ok(self.values())
    }

    fn compare_set(&self, field: &str, expected: Option<&Value>, next: Option<&Value>) -> Result<bool, String> {
        let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        if self.values().values.get(field) != expected {
            return Ok(false);
        }
        match field {
            "pieces" | "placements" => {
                let v = next.cloned().unwrap_or_else(|| json!({}));
                if !v.is_object() {
                    return Ok(false);
                }
                style::update(&self.dir, &json!({ field: v }))?;
            }
            "theme" | "nav" => {
                let fresh = defaults();
                let v = match next {
                    Some(v) if v.is_object() => v.clone(),
                    Some(_) => return Ok(false),
                    None if field == "theme" => theme_of(&fresh),
                    None => nav_of(&fresh),
                };
                let Some(patch) = style::settings_patch(&json!({ field: v })) else { return Ok(false) };
                self.settings.update(&patch)?;
            }
            _ => return Ok(false),
        }
        self.announce(field == "theme");
        Ok(true)
    }

    fn pin(&self, field: &str) -> Result<(), String> {
        let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut fields = style::load(&self.dir).device_only;
        if !fields.iter().any(|f| f == field) {
            fields.push(field.to_string());
        }
        style::update(&self.dir, &json!({ "deviceOnly": fields }))?;
        self.announce(false);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn local() -> (Local, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let settings = Arc::new(SettingsStore::new(dir.path().to_path_buf()));
        (Local { settings, dir: dir.path().to_path_buf(), hub: crate::hub::Hub::new() }, dir)
    }

    #[test]
    fn a_new_computer_offers_nothing_and_takes_what_comes() {
        let (l, _d) = local();
        assert!(l.snapshot().unwrap().values.is_empty(), "defaults are not offered: a new computer follows");
        let theme = json!({ "mode": "dark", "preset": "midnight", "accent": "#6b4eff", "accent2": null, "fontSans": null, "fontMono": null, "textScale": null });
        assert!(l.compare_set("theme", None, Some(&theme)).unwrap());
        assert_eq!(l.settings.get()["themePreset"], "midnight");
        assert!(l.compare_set("pieces", None, Some(&json!({ "model": "hide" }))).unwrap());
        let snap = l.snapshot().unwrap();
        assert_eq!(snap.values["pieces"], json!({ "model": "hide" }));
        assert_eq!(snap.values["theme"]["preset"], "midnight");
        // A stale expectation is refused; back to default empties it.
        assert!(!l.compare_set("pieces", None, None).unwrap());
        assert!(l.compare_set("pieces", Some(&json!({ "model": "hide" })), None).unwrap());
        assert!(!l.snapshot().unwrap().values.contains_key("pieces"));
    }

    #[test]
    fn pinning_keeps_a_field_on_this_computer() {
        let (l, _d) = local();
        l.pin("theme").unwrap();
        l.pin("theme").unwrap();
        assert_eq!(l.snapshot().unwrap().device_only, vec!["theme"]);
    }
}
