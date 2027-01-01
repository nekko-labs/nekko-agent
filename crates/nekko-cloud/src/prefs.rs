//! The profile's settings in sync (#4335): the `prefs` collection, one record
//! per field. A field is one part of the customizations document (`pieces`,
//! `theme`, `nav`, `placements`...) or one setting (`setting:<key>`,
//! [`SETTINGS`]). The newest change of a field wins, like any record.
//!
//! - A profile is the same on every device (Philip, 2026-12-31): no field can
//!   be kept on one of them, and a device that joins takes the profile's.
//! - A field back at its default goes up as null, so the others go back too.
//!
//! Enrolled computers also exchange spending caps and the action at the cap.
//! That one is opt-in for each computer, so it alone is still pinned.
//! No paths, chats, folder names, keys or machine names go up (the store
//! checks each value before it hands it over).

use super::{Cloud, e, lock, push_batches, records};
use nekko_sync::{Keyring, object_id, seal_record};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, sync::Arc};

pub const COLLECTION: &str = "prefs";
/// The parts of the customizations document that sync, and the spending caps.
const PARTS: &[&str] =
    &["pieces", "theme", "nav", "placements", "fleetCanvas", "composerStyle", "agentsView", "spendingLimits"];
/// The one field each computer opts in to (`syncSpendingLimits`).
const OPT_IN: &str = "spendingLimits";
/// What a setting's field is named: `setting:<key>`.
pub const SETTING: &str = "setting:";

/// What a synced setting may hold. Anything else is refused both ways.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Flag,
    /// A choice, an id or a language: up to 200 characters on one line.
    Word,
    /// Something the person wrote.
    Text,
    Number,
    Words,
    /// Switches and choices by name, one level deep.
    Options,
}

impl Kind {
    pub fn fits(self, v: &Value) -> bool {
        let word = |v: &Value| v.as_str().is_some_and(|s| s.len() <= 200 && !s.chars().any(char::is_control));
        match self {
            Kind::Flag => v.is_boolean(),
            Kind::Word => word(v),
            Kind::Text => v.as_str().is_some_and(|s| s.len() <= 64 * 1024),
            Kind::Number => v.as_f64().is_some_and(|n| (0.0..=1e9).contains(&n)),
            Kind::Words => v.as_array().is_some_and(|a| a.len() <= 64 && a.iter().all(word)),
            Kind::Options => {
                v.as_object().is_some_and(|o| o.len() <= 32 && o.values().all(|v| v.is_boolean() || word(v)))
            }
        }
    }
}

/// The settings that are the profile's, so they are the same on every device.
/// The rest, and why each stays on its computer, is `STAYS` in nekkod's
/// prefs_sync.rs; a test there fails on a setting in neither list.
pub const SETTINGS: &[(&str, Kind)] = &[
    ("aboutUser", Kind::Text),
    ("agentActivityAnimation", Kind::Flag),
    ("agentWorkflow", Kind::Options),
    ("autoCompleteAfterDays", Kind::Number),
    ("autoResumeOnInternetRestore", Kind::Flag),
    ("automaticRecovery", Kind::Flag),
    ("backgroundAnimation", Kind::Flag),
    ("billingNotifications", Kind::Flag),
    ("chatPaneAction", Kind::Word),
    ("completionTipSeen", Kind::Flag),
    ("configPanelView", Kind::Word),
    ("density", Kind::Word),
    ("desktopNotifications", Kind::Flag),
    ("effort", Kind::Word),
    ("expandSubagents", Kind::Flag),
    ("firstPromptIntroSeen", Kind::Flag),
    ("firstTimeAI", Kind::Flag),
    ("gitManagement", Kind::Options),
    ("language", Kind::Word),
    ("localCostBenchmark", Kind::Word),
    ("mascotEnabled", Kind::Flag),
    ("notifyWhenNeeded", Kind::Flag),
    ("planDisplay", Kind::Word),
    ("projectManagement", Kind::Options),
    ("pullRequests", Kind::Options),
    ("reduceMotion", Kind::Word),
    ("showTips", Kind::Flag),
    ("simulatorPanelAutoOpen", Kind::Flag),
    ("skillRanking", Kind::Flag),
    ("skipDeleteConfirmation", Kind::Flag),
    ("specMethodology", Kind::Word),
    ("systemInstructions", Kind::Text),
    ("turnWrapper", Kind::Text),
    ("unattendedQuestionMinutes", Kind::Number),
    ("userName", Kind::Word),
    ("uses", Kind::Words),
    ("workProfile", Kind::Word),
];

/// Every field that syncs, each its own record.
fn fields() -> Vec<String> {
    let settings = SETTINGS.iter().map(|(k, _)| format!("{SETTING}{k}"));
    PARTS.iter().map(|p| (*p).to_string()).chain(settings).collect()
}

fn known(field: &str) -> bool {
    PARTS.contains(&field)
        || field.strip_prefix(SETTING).is_some_and(|key| SETTINGS.iter().any(|(known, _)| *known == key))
}
const MAX_BYTES: usize = 256 * 1024;

/// This device's side of the document.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Snapshot {
    /// Each field's value; None while it is at its default (never changed here).
    pub values: BTreeMap<String, Value>,
    /// The opt-in field, while this device has not opted in.
    pub device_only: Vec<String>,
}

/// One source's cumulative USD for this UTC month. No keys, paths or chat ids.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Contribution {
    pub month: String,
    pub providers: BTreeMap<String, f64>,
    /// Subset of providers, never additive. Indexed by account-private tags.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub keys: BTreeMap<String, f64>,
}

pub fn metered_kind(k: &str) -> bool {
    matches!(k, "openai" | "anthropic" | "openai-compat" | "claude-code" | "bedrock" | "vertex" | "foundry")
}

impl Contribution {
    // Older clients reject unknown fields in the provider totals.
    fn provider_totals(&self) -> Value {
        json!({"month":self.month,"providers":self.providers})
    }

    fn valid(&self) -> bool {
        self.month.len() == 7
            && self
                .month
                .as_bytes()
                .iter()
                .enumerate()
                .all(|(i, b)| if i == 4 { *b == b'-' } else { b.is_ascii_digit() })
            && self.keys.len() <= 256
            && self.keys.iter().all(|(tag, n)| {
                tag.len() == 43
                    && tag.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
                    && (0.0..=1e9).contains(n)
            })
            && self.providers.iter().all(|(kind, n)| metered_kind(kind) && (0.0..=1e9).contains(n))
    }
}

pub trait Store: Send + Sync {
    fn shares_spending(&self) -> bool {
        false
    }
    fn contribution(&self) -> Option<Contribution> {
        None
    }
    fn snapshot(&self) -> Result<Snapshot, String>;
    /// Sets `field` to `next` (None: back to its default) if it is still
    /// `expected`; false when it changed since it was read.
    fn compare_set(&self, field: &str, expected: Option<&Value>, next: Option<&Value>) -> Result<bool, String>;
    /// Keeps `field` on this device only from now on.
    fn pin(&self, field: &str) -> Result<(), String>;
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Synced {
    /// Digest of the last cloud value (None: the default), never the value.
    digest: Option<String>,
    key_id: u32,
    /// Kept on this device when last seen: following again takes the cloud's
    /// value instead of sending this device's (`follow_again`).
    #[serde(default)]
    pinned: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    field: String,
    value: Option<Value>,
}

fn digest(v: Option<&Value>) -> Option<String> {
    v.and_then(|v| serde_json::to_vec(v).ok()).map(|b| records::digest(&b))
}

/// What to do with a pulled field, given what this device last took or sent
/// (`prior`), what it has now (`current`) and what came (`remote`).
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Take {
    /// Already the same, or this device keeps its own: nothing to change.
    Keep,
    /// Unchanged here since the last sync: take the cloud's value.
    Adopt,
    /// The opt-in field, never synced here and set another way: opt this device out again.
    Pin,
}

pub(crate) fn decide(
    opt_in: bool,
    device_only: bool,
    prior: Option<&Option<String>>,
    current: &Option<String>,
    remote: &Option<String>,
) -> Take {
    if device_only || current == remote {
        return Take::Keep;
    }
    match prior {
        // Changed here since the last sync: this device's edit is newer and goes up next.
        Some(p) if p != current => Take::Keep,
        Some(_) => Take::Adopt,
        // First time: the profile's value is the one, whatever this device had.
        None if opt_in && current.is_some() => Take::Pin,
        None => Take::Adopt,
    }
}

fn combine(rows: &BTreeMap<String, Contribution>, me: &str, month: &str) -> BTreeMap<String, f64> {
    let mut totals = BTreeMap::new();
    for (id, c) in rows {
        if id == me || c.month != month || !c.valid() {
            continue;
        }
        for (kind, n) in &c.providers {
            *totals.entry(kind.clone()).or_default() += n;
        }
    }
    totals
}

impl Cloud {
    /// The existing sync keyring scopes opaque billing identities to this account.
    /// Only the identifier, never the credential, belongs in a ledger.
    pub fn spending_tag(&self, kind: &str, key: &str) -> Option<String> {
        if !metered_kind(kind) || key.is_empty() || !self.prefs.get()?.shares_spending() {
            return None;
        }
        let kid = {
            let s = lock(&self.state);
            if !s.enabled || s.account.is_none() || s.skips_collection(COLLECTION) {
                return None;
            }
            s.key_id?
        };
        object_id(&self.keyring(kid)?, &format!("spending-{kind}"), key).ok()
    }

    pub fn peer_key_spending(&self, month: &str) -> BTreeMap<String, f64> {
        let mut totals = BTreeMap::new();
        if !self.prefs.get().is_some_and(|store| store.shares_spending()) {
            return totals;
        }
        let s = lock(&self.state);
        if !s.enabled || s.account.is_none() || s.skips_collection(COLLECTION) {
            return totals;
        }
        let Some(me) = s.device_id.as_deref() else { return totals };
        for (source, c) in &s.spending {
            if source == me || c.month != month || !c.valid() {
                continue;
            }
            // Detail and totals can arrive in either order.
            let detail = if c.keys.is_empty() {
                let Some(detail) = s.spending_details.get(source) else { continue };
                if detail.month != month || detail.providers != c.providers || !detail.valid() {
                    continue;
                }
                detail
            } else {
                c
            };
            for (tag, usd) in &detail.keys {
                *totals.entry(tag.clone()).or_default() += usd;
            }
        }
        totals
    }

    /// Each record replaces the previous one for that account device. Never
    /// include this device's echo or forward a peer's amounts as our own.
    pub fn peer_spending(&self, month: &str) -> BTreeMap<String, f64> {
        if !self.prefs.get().is_some_and(|store| store.shares_spending()) {
            return BTreeMap::new();
        }
        let s = lock(&self.state);
        if !s.enabled || s.account.is_none() || s.skips_collection(COLLECTION) {
            return BTreeMap::new();
        }
        let Some(me) = s.device_id.as_deref() else { return BTreeMap::new() };
        combine(&s.spending, me, month)
    }

    pub fn attach_prefs(&self, store: Arc<dyn Store>) {
        let _ = self.prefs.set(store);
    }

    /// Whether a setting changed here since it was last sent.
    pub(crate) fn prefs_wait(&self) -> bool {
        let Some(snap) = self.prefs.get().and_then(|s| s.snapshot().ok()) else { return false };
        let s = lock(&self.state);
        fields().iter().filter(|f| !snap.device_only.contains(f)).any(|f| {
            let now = digest(snap.values.get(f));
            s.prefs.get(f).map_or(now.is_some(), |sent| sent.digest != now)
        })
    }

    pub(crate) fn apply_prefs(
        &self,
        keyring: &Keyring,
        oid: &str,
        rev: u64,
        kid: u32,
        plain: &[u8],
    ) -> Result<(), String> {
        let Some(store) = self.prefs.get() else { return Ok(()) };
        if plain.len() > MAX_BYTES {
            return Ok(());
        }
        let Ok(Record { field, value }) = serde_json::from_slice::<Record>(plain) else { return Ok(()) };
        let detail = field.strip_prefix("paid-keys:");
        if let Some(id) = detail.or_else(|| field.strip_prefix("paid:")) {
            if !store.shares_spending()
                || id.is_empty()
                || id.len() > 128
                || object_id(keyring, COLLECTION, &field).as_deref() != Ok(oid)
            {
                return Ok(());
            }
            let Some(c) =
                value.and_then(|v| serde_json::from_value::<Contribution>(v).ok()).filter(Contribution::valid)
            else {
                return Ok(());
            };
            return self.edit(|s| {
                let rows = if detail.is_some() { &mut s.spending_details } else { &mut s.spending };
                if s.device_id.as_deref() != Some(id) && (rows.len() < 128 || rows.contains_key(id)) {
                    rows.insert(id.to_owned(), c);
                }
                s.revisions.insert(oid.into(), rev);
            });
        }
        if !known(&field) || object_id(keyring, COLLECTION, &field).as_deref() != Ok(oid) {
            return Ok(());
        }
        let value = value.filter(|v| !v.is_null());
        let snap = store.snapshot()?;
        let current = snap.values.get(&field).cloned();
        let prior = lock(&self.state).prefs.get(&field).map(|s| s.digest.clone());
        let remote_digest = digest(value.as_ref());
        let device_only = snap.device_only.contains(&field);
        let take = decide(field == OPT_IN, device_only, prior.as_ref(), &digest(current.as_ref()), &remote_digest);
        let pinned = device_only || take == Take::Pin;
        match take {
            Take::Keep => {}
            Take::Adopt => {
                if store.compare_set(&field, current.as_ref(), value.as_ref())? {
                    let mut live = lock(&self.live);
                    live.prefs_version += 1;
                    live.pulled += 1;
                }
            }
            Take::Pin => store.pin(&field)?,
        }
        self.edit(|s| {
            s.prefs.insert(field, Synced { digest: remote_digest, key_id: kid, pinned });
            s.revisions.insert(oid.into(), rev);
        })
    }

    /// A field this device kept to itself that now follows again takes the
    /// cloud's value: its record is fetched and applied as if this device had
    /// never changed the field. Without this the next push would send this
    /// device's value over the others'. A field kept here is marked as such.
    async fn follow_again(&self, token: &str, snap: &Snapshot) -> Result<(), String> {
        let prior = lock(&self.state).prefs.clone();
        let current = |field: &str| digest(snap.values.get(field));
        for (field, synced) in &prior {
            let kept = snap.device_only.contains(field);
            if kept && !synced.pinned {
                self.edit(|s| {
                    if let Some(p) = s.prefs.get_mut(field) {
                        p.pinned = true;
                    }
                })?;
            }
            if kept || !synced.pinned {
                continue;
            }
            let ring = self.keyring(synced.key_id).ok_or("This device has no sync keys.")?;
            let oid = object_id(&ring, COLLECTION, field).map_err(|err| err.to_string())?;
            let fetched = match self.api.get(token, &format!("/v1/sync/objects/{COLLECTION}/{oid}")).await {
                Ok(o) => Some(o),
                Err(err) if err.status == 404 => None,
                Err(err) => return Err(err.message),
            };
            self.edit(|s| {
                match &fetched {
                    // As if unchanged here since the last sync, so the cloud's value is adopted.
                    Some(_) => {
                        s.prefs.insert(
                            field.clone(),
                            Synced { digest: current(field), key_id: synced.key_id, pinned: false },
                        );
                        s.revisions.remove(&oid);
                    }
                    // Nothing in the cloud any more: this device's value goes up.
                    None => {
                        s.prefs.remove(field);
                    }
                }
            })?;
            if let Some(o) = fetched {
                self.apply(&self.account_id()?, &o)?;
            }
        }
        Ok(())
    }

    pub(crate) async fn push_prefs(&self, token: &str) -> Result<bool, String> {
        let Some(store) = self.prefs.get() else { return Ok(false) };
        if lock(&self.state).skips_collection(COLLECTION) {
            return Ok(false);
        }
        self.follow_again(token, &store.snapshot()?).await?;
        let prior = lock(&self.state).prefs.clone();
        let mut snap = store.snapshot()?;
        let source = lock(&self.state).device_id.clone();
        let known = fields();
        let mut fields: Vec<&str> = known.iter().map(String::as_str).collect();
        let source_field;
        let detail_field;
        if store.shares_spending()
            && let Some(id) = source
            && let Some(c) = store.contribution().filter(Contribution::valid)
        {
            source_field = format!("paid:{id}");
            snap.values.insert(source_field.clone(), c.provider_totals());
            fields.push(source_field.as_str());
            detail_field = format!("paid-keys:{id}");
            if !c.keys.is_empty() || prior.contains_key(&detail_field) {
                snap.values.insert(detail_field.clone(), json!(c));
                fields.push(detail_field.as_str());
            }
        }
        let account = self.account_id()?;
        let kid = self.key_id();
        let ring = self.keyring(kid).ok_or("This device has no sync keys.")?;
        let mut queue = Vec::new();
        for field in &fields {
            if snap.device_only.iter().any(|f| f == field) {
                continue;
            }
            let value = snap.values.get(*field);
            let digest = digest(value);
            match prior.get(*field) {
                Some(p) if p.digest == digest && p.key_id == kid => continue,
                // Never synced and still at its default: nothing to say yet.
                None if value.is_none() => continue,
                _ => {}
            }
            let plain = serde_json::to_vec(&Record { field: (*field).into(), value: value.cloned() })
                .map_err(|err| err.to_string())?;
            if plain.len() > MAX_BYTES {
                continue;
            }
            let oid = object_id(&ring, COLLECTION, field).map_err(|err| err.to_string())?;
            let seen = lock(&self.state).revisions.get(&oid).copied().unwrap_or(0);
            queue.push((*field, oid, seen, plain, Synced { digest, key_id: kid, pinned: false }));
        }
        let sizes = queue.iter().map(|(_, _, _, plain, _)| plain.len()).collect::<Vec<_>>();
        let mut again = false;
        for range in push_batches(&sizes) {
            let batch = &queue[range];
            let mut objects = Vec::new();
            for (_, oid, seen, plain, _) in batch {
                let revision = seen + 1;
                let blob = seal_record(&ring, &account, kid, COLLECTION, oid, revision, plain)
                    .map_err(|err| err.to_string())?;
                objects.push(json!({"collection": COLLECTION, "objectId": oid, "revision": revision, "keyId": kid, "blob": blob}));
            }
            let result = self
                .api
                .send(token, reqwest::Method::POST, "/v1/sync/push", Some(json!({"objects": objects})))
                .await
                .map_err(e)?;
            let results = result["results"].as_array().ok_or("Nekko Cloud did not confirm your settings' sync.")?;
            if results.len() != batch.len() {
                return Err("Nekko Cloud did not confirm your settings' sync.".into());
            }
            for ((field, oid, seen, _, synced), reply) in batch.iter().zip(results) {
                match reply["status"].as_str() {
                    Some("ok") => {
                        lock(&self.live).pushed += 1;
                        self.edit(|s| {
                            s.revisions.insert(oid.clone(), seen + 1);
                            s.prefs.insert((*field).to_string(), synced.clone());
                        })?;
                    }
                    // Someone else changed it first: pull, then decide again.
                    Some("conflict") | Some("stale-key") => again = true,
                    _ => return Err("Nekko Cloud did not accept your settings.".into()),
                }
            }
        }
        Ok(again)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str) -> Option<String> {
        Some(s.to_string())
    }

    #[test]
    fn a_joining_device_takes_the_profile_s_settings() {
        assert_eq!(decide(false, false, None, &None, &d("cloud")), Take::Adopt);
        assert_eq!(decide(false, false, None, &d("mine"), &d("cloud")), Take::Adopt);
        assert_eq!(decide(false, false, None, &d("same"), &d("same")), Take::Keep);
        // Spending caps are opted in to on each computer, so one that has its own keeps it.
        assert_eq!(decide(true, false, None, &d("mine"), &d("cloud")), Take::Pin);
    }

    #[test]
    fn after_that_the_newest_change_wins() {
        // Unchanged here since the last sync: the cloud's newer value comes in.
        assert_eq!(decide(false, false, Some(&d("a")), &d("a"), &d("b")), Take::Adopt);
        // Changed here since: this device's edit is newer and goes up instead.
        assert_eq!(decide(false, false, Some(&d("a")), &d("mine"), &d("b")), Take::Keep);
        // Back to default elsewhere: back to default here too.
        assert_eq!(decide(false, false, Some(&d("a")), &d("a"), &None), Take::Adopt);
    }

    #[test]
    fn a_computer_that_has_not_opted_in_never_follows() {
        assert_eq!(decide(true, true, Some(&d("a")), &d("a"), &d("b")), Take::Keep);
        assert_eq!(decide(true, true, None, &None, &d("b")), Take::Keep);
    }
}

#[test]
fn a_setting_holds_only_what_it_may() {
    assert!(Kind::Word.fits(&json!("de")) && !Kind::Word.fits(&json!("a\nb")) && !Kind::Word.fits(&json!({})));
    assert!(Kind::Options.fits(&json!({ "mode": "worktree", "removeMerged": true })));
    assert!(!Kind::Options.fits(&json!({ "nested": { "a": 1 } })));
    assert!(Kind::Number.fits(&json!(7)) && !Kind::Number.fits(&json!(-1)) && !Kind::Flag.fits(&json!(1)));
    assert!(known("setting:language") && !known("setting:sandboxMode") && !known("setting:") && !known("language"));
}

#[test]
fn legacy_spending_payload_has_only_month_and_providers() {
    let row = Contribution {
        month: "2026-12".into(),
        providers: BTreeMap::from([("openai".into(), 7.0)]),
        keys: BTreeMap::from([("a".repeat(43), 4.0)]),
    };
    assert_eq!(row.provider_totals(), json!({"month":"2026-12","providers":{"openai":7.0}}));
    let legacy: Contribution = serde_json::from_value(row.provider_totals()).unwrap();
    assert!(legacy.keys.is_empty());
}

#[test]
fn monthly_contributions_exclude_echoes_and_roll_over() {
    let mut rows = BTreeMap::new();
    let contribution = |month: &str, kind: &str, amount: f64| Contribution {
        keys: BTreeMap::new(),
        month: month.into(),
        providers: BTreeMap::from([(kind.into(), amount)]),
    };
    for (source, month, kind, n) in [
        ("a", "2026-12", "openai", 4.0),
        ("b", "2026-12", "openai", 2.0),
        ("b", "2026-12", "openai", 5.0),
        ("c", "2026-12", "openai", 3.0),
        ("d", "2026-11", "openai", 90.0),
        ("e", "2026-12", "openrouter", 7.0),
    ] {
        rows.insert(source.into(), contribution(month, kind, n));
    }
    assert_eq!(combine(&rows, "a", "2026-12"), BTreeMap::from([("openai".into(), 8.0)]));
    assert!(combine(&rows, "a", "2027-01").is_empty());
    assert!(!contribution("2026-12", "unrecognized", 100.0).valid());
}
