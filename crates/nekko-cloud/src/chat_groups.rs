//! Small, independently versioned group definitions; chat records keep just the group ID.
use super::{Cloud, State, e, lock};
use nekko_sync::{object_id, open_record, seal_record};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::Arc;

pub const COLLECTION: &str = "chat-group";
const MAX_CHANGES: usize = 4096;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Definition {
    id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    color: Value,
}

fn valid_id(id: &str) -> bool {
    id.strip_prefix("g_")
        .is_some_and(|s| (6..=32).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit()))
}

impl Definition {
    fn valid(&self) -> bool {
        valid_id(&self.id)
            && self.name.as_ref().is_none_or(|name| !name.trim().is_empty() && name.chars().count() <= 40)
            && (self.color.as_u64().is_some_and(|c| c < 6)
                || self.color.as_str().is_some_and(|c| {
                    c.len() == 7 && c.starts_with('#') && c[1..].bytes().all(|b| b.is_ascii_hexdigit())
                }))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
enum Pending {
    Import,
    Edit,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    definition: Option<Definition>, // None is a tombstone, not an unnamed group.
    pending: Option<Pending>,
    #[serde(default)]
    local: bool,
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Change {
    import: Vec<Definition>,
    upsert: Vec<Definition>,
    remove: Vec<String>,
}

fn apply_change(groups: &mut BTreeMap<String, Entry>, change: Change) {
    for definition in change.import {
        groups.entry(definition.id.clone()).or_insert(Entry {
            definition: Some(definition),
            pending: Some(Pending::Import),
            local: true,
        });
    }
    for definition in change.upsert {
        let entry = groups.entry(definition.id.clone()).or_insert_with(|| Entry {
            definition: Some(definition.clone()),
            pending: Some(Pending::Edit),
            local: true,
        });
        if entry.definition.as_ref().is_some_and(|previous| previous != &definition) {
            *entry = Entry { definition: Some(definition), pending: Some(Pending::Edit), local: true };
        }
    }
    for id in change.remove {
        if groups.get(&id).is_some_and(|entry| entry.definition.is_some()) {
            groups.insert(id, Entry { definition: None, pending: Some(Pending::Edit), local: true });
        }
    }
}

fn accept_remote(groups: &mut BTreeMap<String, Entry>, id: &str, definition: Option<Definition>) {
    let entry = groups.get(id);
    if definition.is_some() && entry.is_some_and(|e| e.pending == Some(Pending::Edit)) {
        return; // An offline edit is retried on the new revision. A deletion always wins.
    }
    let local = entry.is_some_and(|e| e.local);
    groups.insert(id.into(), Entry { definition, pending: None, local });
}

pub fn keep_local(entries: &mut BTreeMap<String, Entry>) -> BTreeMap<String, Entry> {
    std::mem::take(entries)
        .into_iter()
        .filter_map(|(id, mut entry)| {
            (entry.local && entry.definition.is_some()).then(|| {
                entry.pending = Some(Pending::Import);
                (id, entry)
            })
        })
        .collect()
}

pub(super) fn carry_to_epoch(groups: &mut BTreeMap<String, Entry>) {
    for entry in groups.values_mut() {
        // A retained copy can carry a group when its creating device is gone.
        // A copy already read under the new key takes priority over the old copy.
        if entry.pending.is_none() {
            entry.pending = Some(Pending::Import);
        }
    }
}

fn catalog(state: &State) -> Value {
    json!(state.chat_groups.values().filter_map(|e| e.definition.as_ref()).collect::<Vec<_>>())
}

impl Cloud {
    pub(super) fn list_chat_groups(&self) -> Value {
        catalog(&lock(&self.state))
    }

    pub(super) fn change_chat_groups(self: &Arc<Self>, input: Value) -> Result<Value, String> {
        let change: Change = serde_json::from_value(input).map_err(|_| "Invalid chat group change.")?;
        if change.import.len() + change.upsert.len() + change.remove.len() > MAX_CHANGES
            || !change.import.iter().chain(&change.upsert).all(Definition::valid)
            || !change.remove.iter().all(|id| valid_id(id))
        {
            return Err("Invalid chat group definition.".into());
        }
        let changed = {
            let mut state = lock(&self.state);
            let mut next = state.chat_groups.clone();
            apply_change(&mut next, change);
            if next == state.chat_groups {
                false
            } else {
                let previous = std::mem::replace(&mut state.chat_groups, next);
                if let Err(err) = state.save(&self.dir) {
                    state.chat_groups = previous;
                    return Err(err);
                }
                true
            }
        };
        if changed {
            self.changed();
            if self.ready() && lock(&self.state).kind_on("chats") {
                self.kick();
            }
        }
        Ok(self.list_chat_groups())
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn apply_chat_group(
        &self,
        account: &str,
        keyring: &nekko_sync::Keyring,
        kid: u32,
        oid: &str,
        rev: u64,
        blob: &str,
    ) -> Result<(), String> {
        let Ok(bytes) = open_record(keyring, account, kid, COLLECTION, oid, rev, blob) else { return Ok(()) };
        let Ok(value) = serde_json::from_slice::<Value>(&bytes) else { return Ok(()) };
        let Some(id) = value["id"].as_str() else { return Ok(()) };
        if value["v"].as_u64() != Some(1) || !valid_id(id) || object_id(keyring, COLLECTION, id).as_deref() != Ok(oid) {
            return Ok(());
        }
        let definition = if value["deleted"].as_bool() == Some(true) {
            None
        } else {
            let Ok(definition) = serde_json::from_value::<Definition>(value.clone()) else { return Ok(()) };
            if !definition.valid() {
                return Ok(());
            }
            Some(definition)
        };
        self.edit(|s| {
            if s.account.as_ref().is_some_and(|a| a.id == account)
                && s.enabled
                && s.kind_on("chats")
                && s.key_id == Some(kid)
            {
                accept_remote(&mut s.chat_groups, id, definition);
                s.revisions.insert(oid.into(), rev);
            }
        })
    }

    pub(super) async fn push_chat_groups(&self, token: &str) -> Result<bool, String> {
        let (account, kid, pending) = {
            let s = lock(&self.state);
            if !s.enabled || !s.kind_on("chats") {
                return Ok(false);
            }
            let pending: Vec<_> = s
                .chat_groups
                .iter()
                .filter(|(_, e)| e.pending.is_some())
                .map(|(id, e)| (id.clone(), e.clone()))
                .collect();
            if pending.is_empty() {
                return Ok(false);
            }
            (s.account.as_ref().ok_or("Sign in to Nekko Cloud first.")?.id.clone(), s.key_id.unwrap_or(0), pending)
        };
        let keyring = self.keyring(kid).ok_or("This device has no sync keys.")?;
        let mut again = false;
        for batch in pending.chunks(super::PUSH_BATCH) {
            let mut objects = Vec::with_capacity(batch.len());
            let mut revisions = Vec::with_capacity(batch.len());
            {
                let s = lock(&self.state);
                if !s.enabled
                    || !s.kind_on("chats")
                    || s.key_id != Some(kid)
                    || s.account.as_ref().is_none_or(|a| a.id != account)
                {
                    return Ok(false);
                }
                for (id, entry) in batch {
                    let oid = object_id(&keyring, COLLECTION, id).map_err(|err| err.to_string())?;
                    let seen = s.revisions.get(&oid).copied().unwrap_or(0);
                    let rev = seen + 1;
                    let mut plain =
                        entry.definition.as_ref().map_or_else(|| json!({"id":id,"deleted":true}), |d| json!(d));
                    plain["v"] = json!(1);
                    let blob =
                        seal_record(&keyring, &account, kid, COLLECTION, &oid, rev, plain.to_string().as_bytes())
                            .map_err(|err| err.to_string())?;
                    objects
                        .push(json!({"collection":COLLECTION,"objectId":oid,"revision":rev,"keyId":kid,"blob":blob}));
                    revisions.push((oid, seen, rev));
                }
            }
            let result = self
                .api
                .send(token, reqwest::Method::POST, "/v1/sync/push", Some(json!({"objects":objects})))
                .await
                .map_err(e)?;
            let results = result["results"]
                .as_array()
                .filter(|rows| rows.len() == batch.len())
                .ok_or("Invalid group sync response.")?;
            for (((id, sent), (oid, seen, rev)), result) in batch.iter().zip(revisions).zip(results) {
                match result["status"].as_str() {
                    Some("ok") => {
                        let mut newer = false;
                        self.edit(|s| {
                            if s.account.as_ref().is_some_and(|a| a.id == account) && s.key_id == Some(kid) {
                                s.revisions.insert(oid, rev);
                                if let Some(entry) = s.chat_groups.get_mut(id) {
                                    if entry == sent {
                                        entry.pending = None;
                                    } else {
                                        newer = entry.pending.is_some();
                                    }
                                }
                            }
                        })?;
                        lock(&self.live).pushed += 1;
                        again |= newer;
                    }
                    Some("conflict") if result["revision"].as_u64().unwrap_or(0) >= seen => again = true,
                    Some("stale-key") => again = true,
                    _ => return Err("Nekko Cloud did not accept the group change.".into()),
                }
            }
        }
        Ok(again)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn group(name: &str) -> Definition {
        Definition { id: "g_abcdefghij".into(), name: Some(name.into()), color: json!(2) }
    }
    #[test]
    fn pull_on_another_device_keeps_name_and_color_then_renames_and_deletes() {
        let mut receiver = BTreeMap::new();
        let id = group("Work").id;
        accept_remote(&mut receiver, &id, Some(group("Work")));
        assert_eq!(receiver[&id].definition, Some(group("Work")));
        accept_remote(&mut receiver, &id, Some(group("Website")));
        assert_eq!(receiver[&id].definition, Some(group("Website")));
        accept_remote(&mut receiver, &id, None);
        apply_change(&mut receiver, Change { import: vec![group("Work")], ..Change::default() });
        assert!(receiver[&id].definition.is_none());
    }
    #[test]
    fn a_stale_import_cannot_win_but_an_offline_edit_survives_a_rename() {
        let mut groups = BTreeMap::new();
        let id = group("Old").id;
        apply_change(&mut groups, Change { import: vec![group("Old")], ..Change::default() });
        accept_remote(&mut groups, &id, Some(group("New")));
        assert_eq!(groups[&id].definition, Some(group("New")));
        apply_change(&mut groups, Change { upsert: vec![group("My edit")], ..Change::default() });
        accept_remote(&mut groups, &id, Some(group("Other edit")));
        assert_eq!(groups[&id].definition, Some(group("My edit")));
        assert_eq!(groups[&id].pending, Some(Pending::Edit));
        accept_remote(&mut groups, &id, None);
        assert!(groups[&id].definition.is_none());
    }
}
