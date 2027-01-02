//! The profile's settings for sync (#4335): hands `nekko_cloud::prefs` the
//! fields of the customizations document and the profile's own settings, and
//! writes back what comes from the cloud. Also the profile's look (its name,
//! colour and icon) for `nekko_cloud::look`.
//!
//! A field is None while it is at its default, so a new computer follows the
//! others instead of offering Nekko's defaults. Parts of the document are
//! cleaned the way `nekko_plugins::style` cleans them; a setting goes up only
//! when `nekko_cloud::prefs::SETTINGS` lists it. Every other setting is in
//! [`STAYS`], with why.

use nekko_cloud::prefs::{SETTING, SETTINGS, Snapshot, Store};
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

/// The profile's settings that stay on each computer, and why (spec/platform/profiles.md,
/// "One profile everywhere"). This computer's own settings are `nekko_settings::MACHINE_KEYS`.
#[cfg(test)]
const STAYS: &[(&str, &[&str])] = &[
    (
        "synced as another record: the look's theme and rail, spending caps, saved prompts and modes",
        &[
            "accent",
            "accent2",
            "budgetAction",
            "defaultSavedModeId",
            "fontMono",
            "fontSans",
            "monthlyBudgetUsd",
            "navOrder",
            "navOrderVersion",
            "prompts",
            "providerBudgetsUsd",
            "savedModes",
            "sidebarViews",
            "textScale",
            "theme",
            "themePreset",
        ],
    ),
    (
        "a sign-in, a key, or a choice among the accounts signed in on this computer",
        &[
            "agentPictureModel",
            "claudePlanFeaturesApproved",
            "connectorChatDefaults",
            "connectors",
            "defaultMediaConfigurations",
            "defaultModelId",
            "defaultProviderId",
            "favoriteModels",
            "fusion",
            "mcpServers",
            "mediaConfigurations",
            "messaging",
            "orchestration",
            "promptProfiles",
            "providers",
            "typesafeApiKey",
        ],
    ),
    (
        "a folder on this computer, or code that runs on it",
        &[
            "defaultWorkspaceIds",
            "dependencyProjects",
            "hooks",
            "repoCloneDir",
            "repoCloneDirOffered",
            "skillSources",
            "workspaces",
        ],
    ),
    (
        "what agents may do on this computer: a change needs someone at it (decision 0018)",
        &[
            "automationRunPolicy",
            "automationsPaused",
            "defaultChatMode",
            "defaultExecutionMode",
            "defaultSessionOptions",
            "guardrails",
            "privacyDisabledKinds",
            "privacyMode",
            "privacyTerms",
            "sandboxMode",
            "skipYoloWarning",
            "webTaskBlockedSites",
            "webTaskDownloads",
        ],
    ),
    (
        "about this computer: its power price, its opt-ins, what it already told you",
        &[
            "billingNoticesTold",
            "electricityUsdPerKwh",
            "fleetAllocation",
            "notices",
            "recoveryChatIds",
            "shareMonthlySpend",
            "syncSpendingLimits",
        ],
    ),
];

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
        if let Some(style) = local.composer_style {
            values.insert("composerStyle".into(), json!(style));
        }
        if let Some(view) = local.agents_view {
            values.insert("agentsView".into(), json!(view));
        }
        for (key, kind) in SETTINGS {
            let v = &settings[*key];
            if kind.fits(v) && *v != fresh[*key] {
                values.insert(format!("{SETTING}{key}"), v.clone());
            }
        }
        let mut device_only = Vec::new();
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
            "composerStyle" | "agentsView" => {
                let ok = match (next, field) {
                    (None, _) => true,
                    (Some(v), "composerStyle") => style::clean_composer_style(v).is_some(),
                    (Some(v), _) => style::clean_agents_view(v).is_some(),
                };
                if !ok {
                    return Ok(false);
                }
                style::update(&self.dir, &json!({ field: next }))?;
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
            _ => {
                let Some((key, kind)) =
                    field.strip_prefix(SETTING).and_then(|key| SETTINGS.iter().find(|(k, _)| *k == key))
                else {
                    return Ok(false);
                };
                if next.is_some_and(|v| !kind.fits(v)) {
                    return Ok(false);
                }
                let v = next.cloned().unwrap_or_else(|| defaults()[*key].clone());
                self.settings.update(&json!({ *key: v }))?;
            }
        }
        self.announce(field == "theme");
        Ok(true)
    }

    /// Only spending caps are opted in to on each computer; everything else is the profile's.
    fn pin(&self, field: &str) -> Result<(), String> {
        if field == "spendingLimits" {
            let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
            self.settings.update(&json!({"syncSpendingLimits":false}))?;
        }
        Ok(())
    }
}

/// The profile whose account this is: its entry in the profile list.
struct Look {
    settings: Arc<SettingsStore>,
    /// None in the flat layout, where one account serves every profile: it is the first one's.
    profile: Option<String>,
}

pub fn look(settings: Arc<SettingsStore>, profile: Option<String>) -> Arc<dyn nekko_cloud::look::Store> {
    Arc::new(Look { settings, profile })
}

impl nekko_cloud::look::Store for Look {
    fn get(&self) -> Option<Value> {
        crate::profiles::channels::chosen_look(&self.settings.shared(), self.profile.as_deref())
    }

    fn compare_set(&self, expected: Option<&Value>, next: &Value) -> Result<bool, String> {
        crate::profiles::channels::take_look(&self.settings, self.profile.as_deref(), expected, next)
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
    fn the_profile_s_settings_follow_and_this_computer_s_stay() {
        let ((a, _a), (b, _b)) = (local(), local());
        a.settings
            .update(&json!({ "language": "de", "aboutUser": "Two cats", "gitManagement": { "mode": "worktree" },
                "sandboxMode": "off", "defaultProviderId": "p1", "repoCloneDir": "/a" }))
            .unwrap();
        style::update(&a.dir, &json!({ "agentsView": "tabs" })).unwrap();
        for (field, v) in a.snapshot().unwrap().values {
            assert!(b.compare_set(&field, None, Some(&v)).unwrap(), "{field}");
        }
        let got = b.settings.get();
        assert_eq!((&got["language"], &got["aboutUser"]), (&json!("de"), &json!("Two cats")));
        assert_eq!(got["gitManagement"]["mode"], "worktree");
        assert_eq!(style::load(&b.dir).agents_view.as_deref(), Some("tabs"));
        assert_eq!(got["sandboxMode"], defaults()["sandboxMode"], "what agents may do is set at each computer");
        assert!(got["defaultProviderId"].is_null() && got["repoCloneDir"].is_null());
        // Back to the default elsewhere: back here too.
        assert!(b.compare_set("setting:language", Some(&json!("de")), None).unwrap());
        assert!(!b.snapshot().unwrap().values.contains_key("setting:language"));
        // Nothing but a listed setting, holding what it may.
        for (field, v) in
            [("setting:sandboxMode", json!("off")), ("setting:hooks", json!([])), ("setting:language", json!(4))]
        {
            assert!(!b.compare_set(field, None, Some(&v)).unwrap(), "{field}");
        }
    }

    /// A new setting is the profile's (add it to `SETTINGS`) unless there is a reason in `STAYS`.
    #[test]
    fn every_setting_says_whether_it_syncs() {
        // A Windows checkout ends its lines in CRLF, which hid where the interface ends.
        let source = include_str!("../../../packages/shared/src/settings.ts").replace("\r\n", "\n");
        let body = source.split("export interface AppSettings {").nth(1).unwrap().split("\n}\n").next().unwrap();
        let keys = body.lines().filter_map(|l| {
            let l = l.strip_prefix("  ").filter(|l| l.starts_with(|c: char| c.is_ascii_lowercase()))?;
            let l = l.strip_prefix("readonly ").unwrap_or(l);
            let end = l.find(|c: char| !c.is_ascii_alphanumeric())?;
            matches!(&l[end..end + 1], "?" | ":").then(|| &l[..end])
        });
        let places = |key: &str| {
            usize::from(SETTINGS.iter().any(|(k, _)| *k == key))
                + usize::from(nekko_settings::MACHINE_KEYS.contains(&key))
                + STAYS.iter().flat_map(|(_, keys)| *keys).filter(|k| **k == key).count()
        };
        let wrong: Vec<(&str, usize)> = keys.map(|k| (k, places(k))).filter(|(_, n)| *n != 1).collect();
        assert!(wrong.is_empty(), "each setting belongs in exactly one list: {wrong:?}");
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
