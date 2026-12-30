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
use std::sync::Arc;

struct Local {
    settings: Arc<SettingsStore>,
    dir: PathBuf,
    hub: crate::hub::Hub,
}

pub fn store(settings: Arc<SettingsStore>, dir: PathBuf, hub: crate::hub::Hub) -> Arc<dyn Store> {
    Arc::new(Local { settings, dir, hub })
}

/// One change at a time, with `customizations:update`'s own writes.
use crate::customizations::LOCK;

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

// Only approved budget settings may cross the profile boundary. No provider
// configuration, API keys, charge records or hardware rates are synchronized.
fn spending_policy(v: &Value) -> Option<Value> {
    let cap = |n: &Value| n.as_f64().is_some_and(|x| (0.0..=1e9).contains(&x));
    let mut policy = Map::new();
    if cap(&v["monthlyBudgetUsd"]) {
        policy.insert("monthlyBudgetUsd".into(), v["monthlyBudgetUsd"].clone());
    }
    if matches!(v["budgetAction"].as_str(), Some("notify" | "stopPaid" | "pauseBackground")) {
        policy.insert("budgetAction".into(), v["budgetAction"].clone());
    }
    if let Some(caps) = v["providerBudgetsUsd"].as_object() {
        let mut kept = Map::new();
        for kind in [
            "openai",
            "openrouter",
            "anthropic",
            "openai-compat",
            "claude-code",
            "bedrock",
            "vertex",
            "foundry",
            "other",
        ] {
            if let Some(n) = caps.get(kind).filter(|n| cap(n)) {
                kept.insert(kind.into(), n.clone());
            }
        }
        if !kept.is_empty() {
            policy.insert("providerBudgetsUsd".into(), Value::Object(kept));
        }
    }
    (!policy.is_empty()).then_some(Value::Object(policy))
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
        if let Some(canvas) = local.fleet_canvas {
            values.insert("fleetCanvas".into(), canvas);
        }
        let theme = theme_of(&settings);
        if theme != theme_of(&fresh) {
            values.insert("theme".into(), theme);
        }
        let nav = nav_of(&settings);
        if nav != nav_of(&fresh) {
            values.insert("nav".into(), nav);
        }
        let mut device_only = local.device_only;
        if settings["syncSpendingLimits"] != true {
            device_only.push("spendingLimits".into());
        } else if let Some(policy) = spending_policy(&settings) {
            values.insert("spendingLimits".into(), policy);
        }
        Snapshot { values, device_only }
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
    fn shares_spending(&self) -> bool {
        self.settings.shared()["shareMonthlySpend"] == true
    }
    fn contribution(&self) -> Option<nekko_cloud::prefs::Contribution> {
        let settings = self.settings.shared();
        if settings["shareMonthlySpend"] != true {
            return None;
        }
        let files = nekko_usage::UsageFiles {
            settings: Some(settings.to_string()),
            usage: Some(std::fs::read_to_string(self.dir.join("usage.jsonl")).ok()?),
            replies: None,
        };
        let (local, accounts) = nekko_usage::summary::spending_with_accounts(&files, nekko_js::now_ms_f64()).ok()?;
        let m = &local["spending"];
        let mut providers = std::collections::BTreeMap::new();
        for row in m["providers"].as_array()? {
            let kind = row["provider"].as_str()?;
            let usd = row["spentUsd"].as_f64()?;
            if nekko_cloud::prefs::metered_kind(kind) && usd > 0.0 {
                providers.insert(kind.to_owned(), usd);
            }
        }
        Some(nekko_cloud::prefs::Contribution {
            keys: accounts.keys,
            month: m["month"].as_str()?.to_owned(),
            providers,
        })
    }

    fn snapshot(&self) -> Result<Snapshot, String> {
        Ok(self.values())
    }

    fn compare_set(&self, field: &str, expected: Option<&Value>, next: Option<&Value>) -> Result<bool, String> {
        let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        if self.values().values.get(field) != expected {
            return Ok(false);
        }
        match field {
            "spendingLimits" => {
                if self.settings.shared()["syncSpendingLimits"] != true {
                    return Ok(false);
                }
                let policy = next.and_then(spending_policy);
                if policy.as_ref() != next {
                    return Ok(false);
                }
                let v = policy.unwrap_or(Value::Null);
                self.settings.update(&json!({"monthlyBudgetUsd":v["monthlyBudgetUsd"],
                    "providerBudgetsUsd":v.get("providerBudgetsUsd").cloned().unwrap_or(json!({})),
                    "budgetAction":v["budgetAction"]}))?;
            }
            "fleetCanvas" => {
                if next.and_then(style::clean_fleet_canvas).as_ref() != next {
                    return Ok(false);
                }
                style::update(&self.dir, &json!({ "fleetCanvas": next }))?;
            }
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
        if field == "spendingLimits" {
            self.settings.update(&json!({"syncSpendingLimits":false}))?;
            return Ok(());
        }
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
    fn fleet_canvas_follows_without_changing_other_fields() {
        let (a, _a) = local();
        let (b, _b) = local();
        let canvas = json!({"background":"grid", "spacing":32});
        style::update(&a.dir, &json!({"fleetCanvas":canvas})).unwrap();
        let sent = a.snapshot().unwrap();
        assert!(b.compare_set("fleetCanvas", None, sent.values.get("fleetCanvas")).unwrap());
        assert_eq!(style::document(&style::load(&b.dir), &json!({}))["fleetCanvas"], canvas);
        let bad = json!({"background":"grid", "spacing":32, "other":true});
        assert!(!b.compare_set("fleetCanvas", Some(&canvas), Some(&bad)).unwrap());
        assert!(b.compare_set("fleetCanvas", Some(&canvas), None).unwrap());
        assert!(b.values().values.is_empty());
        b.pin("fleetCanvas").unwrap();
        assert!(b.values().device_only.iter().any(|k| k == "fleetCanvas"));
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
        assert_eq!(l.snapshot().unwrap().device_only, vec!["theme", "spendingLimits"]);
    }
}

#[cfg(test)]
mod budget_tests {
    use super::*;
    #[test]
    fn only_enrolled_profiles_exchange_caps_and_actions() {
        let d = tempfile::tempdir().unwrap();
        let settings = Arc::new(SettingsStore::new(d.path().to_owned()));
        let store = store(settings.clone(), d.path().to_owned(), crate::hub::Hub::new());
        let policy = json!({"monthlyBudgetUsd":50,"providerBudgetsUsd":{"openrouter":15},"budgetAction":"stopPaid"});
        assert!(!store.compare_set("spendingLimits", None, Some(&policy)).unwrap());
        settings.update(&json!({"syncSpendingLimits":true,"electricityUsdPerKwh":0.3})).unwrap();
        assert!(store.compare_set("spendingLimits", None, Some(&policy)).unwrap());
        assert_eq!(store.snapshot().unwrap().values["spendingLimits"], policy);
        assert!(
            !store
                .compare_set("spendingLimits", Some(&policy), Some(&json!({"monthlyBudgetUsd":-1,"apiKey":"ignored"})))
                .unwrap()
        );
        assert!(store.compare_set("spendingLimits", Some(&policy), None).unwrap());
        assert!(settings.shared()["monthlyBudgetUsd"].is_null());
        assert_eq!(settings.shared()["electricityUsdPerKwh"], 0.3);
        store.pin("spendingLimits").unwrap();
        assert_eq!(settings.shared()["syncSpendingLimits"], false);
    }
}
