//! How this computer is reached by its account's own devices, with no pairing
//! (decision 0128). While remote access is on and the owner lets account
//! devices in, the computer keeps one `reach` record in the account's sync
//! store: its relay routes, room, room secret and the relay agent's host key,
//! sealed under the account keyring like every record, so Nekko Cloud learns
//! nothing. When that stops, the record becomes a tombstone. A phone of the
//! account reads it to add routes to its pairing, or to connect without one
//! (the account HELLO, `fleet_link.rs`).
//!
//! It is written whatever the per-kind sync switches say, as org keys are
//! (decision 0086): it is how devices connect, not something synced for the owner.

use crate::{Cloud, ConnectInfo, FleetTarget, e, lock};
use nekko_sync::{object_id, seal_record};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use zeroize::Zeroize;

/// The sync collection.
pub const REACH: &str = "reach";

/// The record's plaintext: how to reach this computer, or the tombstone when `info` is none.
pub fn reach_plain(device_id: &str, name: &str, info: Option<&ConnectInfo>) -> Vec<u8> {
    let v = match info {
        Some(i) => json!({
            "v": 1,
            "deviceId": device_id,
            "name": name,
            "routes": i.routes,
            "room": i.room,
            "secret": i.secret,
            "hostKey": i.host_key,
        }),
        None => json!({ "v": 1, "deleted": true, "deviceId": device_id }),
    };
    serde_json::to_vec(&v).unwrap_or_default()
}

/// What was last written, for telling when to write again: the plaintext's
/// hash and the key epoch it was sealed under.
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ReachSynced {
    pub digest: String,
    pub key_id: u32,
    /// Whether the last write was a tombstone.
    pub deleted: bool,
}

fn digest(plain: &[u8]) -> String {
    Sha256::digest(plain).iter().map(|b| format!("{b:02x}")).collect()
}

impl Cloud {
    /// The plaintext this computer should have in the store now, and whether it is a tombstone.
    /// None when there is nothing to say: no account device id yet, or never published and off.
    fn reach_now(&self) -> Option<(Vec<u8>, bool)> {
        let device_id = lock(&self.state).device_id.clone()?;
        let host = lock(&self.host).clone()?;
        let info = host.reach.as_ref().and_then(|f| f());
        let name = (host.name)();
        let deleted = info.is_none();
        if deleted && lock(&self.state).reach.is_none() {
            return None; // never published: no tombstone to write
        }
        Some((reach_plain(&device_id, &name, info.as_ref()), deleted))
    }

    /// The digest the store should hold when it is out of date (so a pass should run), else None.
    pub(crate) fn reach_wanted(&self) -> Option<String> {
        let (mut plain, _) = self.reach_now()?;
        let now = digest(&plain);
        plain.zeroize();
        let key_id = self.key_id();
        let stale = lock(&self.state).reach.as_ref().is_none_or(|r| r.digest != now || r.key_id != key_id);
        stale.then_some(now)
    }

    /// Write the record when it changed (or the key epoch did). Part of every sync pass.
    pub(crate) async fn push_reach(&self, token: &str) -> Result<(), String> {
        let Some((mut plain, deleted)) = self.reach_now() else { return Ok(()) };
        let epoch = self.key_id();
        let now = digest(&plain);
        if lock(&self.state).reach.as_ref().is_some_and(|r| r.digest == now && r.key_id == epoch) {
            plain.zeroize();
            return Ok(());
        }
        let ring = self.keyring(epoch).ok_or("This computer has no sync keys yet.")?;
        let account_id = self.account_id()?;
        let device_id = lock(&self.state).device_id.clone().unwrap_or_default();
        let oid = object_id(&ring, REACH, &device_id).map_err(|err| err.to_string())?;
        let mut seen = lock(&self.state).revisions.get(&oid).copied().unwrap_or(0);
        let mut result = Err("Couldn't publish how this computer is reached.".to_string());
        // This computer is the record's only writer: a conflict is an older write of its own.
        for _ in 0..4 {
            let revision = seen + 1;
            let blob =
                seal_record(&ring, &account_id, epoch, REACH, &oid, revision, &plain).map_err(|err| err.to_string())?;
            let obj =
                json!({ "collection": REACH, "objectId": oid, "revision": revision, "keyId": epoch, "blob": blob });
            let res = self
                .api
                .send(token, reqwest::Method::POST, "/v1/sync/push", Some(json!({ "objects": [obj] })))
                .await
                .map_err(e)?;
            let r: &Value = &res["results"][0];
            match r["status"].as_str() {
                Some("ok") => {
                    self.edit(|s| {
                        s.revisions.insert(oid.clone(), revision);
                        s.reach = Some(ReachSynced { digest: now.clone(), key_id: epoch, deleted });
                    })?;
                    result = Ok(());
                    break;
                }
                Some("conflict") => seen = seen.max(r["revision"].as_u64().unwrap_or(revision)),
                Some("stale-key") => {
                    result = Err("Another device changed the sync keys. Sync, then try again.".into());
                    break;
                }
                other => {
                    result =
                        Err(format!("Couldn't publish how this computer is reached ({}).", other.unwrap_or("error")));
                    break;
                }
            }
        }
        plain.zeroize();
        result
    }
}

/// How often every `reach` record is read again straight from the store. A pull
/// brings a changed record sooner; this catches the ones written before this
/// device's sync cursor, and a device added since.
pub const REACH_READ_EVERY: std::time::Duration = std::time::Duration::from_secs(5 * 60);

/// A `reach` record read back: the computer, and how to reach it (none for a tombstone).
#[derive(Debug, Clone, PartialEq)]
pub struct ReachRecord {
    pub device_id: String,
    pub name: String,
    pub connect: Option<ConnectInfo>,
}

/// Parse a `reach` plaintext. A record whose routes or room don't check out reads as a tombstone.
pub fn parse_reach(plain: &[u8]) -> Option<ReachRecord> {
    let v: Value = serde_json::from_slice(plain).ok()?;
    if v["v"].as_u64() != Some(1) {
        return None;
    }
    let device_id = v["deviceId"].as_str().filter(|d| !d.is_empty() && d.len() <= 64)?.to_string();
    if v["deleted"].as_bool() == Some(true) {
        return Some(ReachRecord { device_id, name: String::new(), connect: None });
    }
    let name: String = v["name"].as_str().unwrap_or("").trim().chars().take(60).collect();
    let text = |k: &str| v[k].as_str().unwrap_or("").to_string();
    let routes = v["routes"].as_array().map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect());
    let connect = ConnectInfo::new(routes.unwrap_or_default(), text("room"), text("secret"), text("hostKey"));
    Some(ReachRecord { device_id, name, connect })
}

impl Cloud {
    /// Keep (or drop) one of the account's other computers from its `reach` record.
    fn keep_reach(&self, rec: ReachRecord) {
        let me = lock(&self.state).device_id.clone().unwrap_or_default();
        if rec.device_id == me {
            return;
        }
        let mut live = lock(&self.live);
        match rec.connect {
            Some(connect) => {
                let name = if rec.name.is_empty() { "Another computer".to_string() } else { rec.name };
                let target = FleetTarget {
                    org_id: String::new(),
                    device_id: rec.device_id.clone(),
                    name,
                    os: String::new(),
                    connect,
                };
                live.account_computers.insert(rec.device_id, target);
            }
            None => {
                live.account_computers.remove(&rec.device_id);
            }
        }
    }

    /// A pulled `reach` record: another computer of the account changed how it is reached.
    pub(crate) fn apply_reach(
        &self,
        keyring: &nekko_sync::Keyring,
        account: &str,
        kid: u32,
        oid: &str,
        rev: u64,
        blob: &str,
    ) -> Result<(), String> {
        let Ok(mut plain) = nekko_sync::open_record(keyring, account, kid, REACH, oid, rev, blob) else {
            return Ok(());
        };
        let rec = parse_reach(&plain);
        plain.zeroize();
        // The record must be the one filed under its computer's id: the server can't swap computers.
        let Some(rec) = rec.filter(|r| object_id(keyring, REACH, &r.device_id).as_deref() == Ok(oid)) else {
            return Ok(());
        };
        self.keep_reach(rec);
        self.edit(|s| {
            s.revisions.insert(oid.to_string(), rev);
        })
    }

    /// Whether every `reach` record is due a read straight from the store.
    pub fn reach_read_due(&self) -> bool {
        self.fleet_ready() && lock(&self.live).reach_read_at.is_none_or(|at| at.elapsed() >= REACH_READ_EVERY)
    }

    /// Read every other trusted device's `reach` record straight from the store
    /// (decision 0128): how this desktop learns the account's computers with no
    /// pairing (#3795). A device with no record (a phone, or remote access off
    /// there) is dropped.
    pub async fn read_reach(&self) -> Result<(), String> {
        let token = self.token()?;
        let account_id = self.account_id()?;
        let epoch = self.key_id();
        let ring = self.keyring(epoch).ok_or("This device has no sync keys yet.")?;
        let me = lock(&self.state).device_id.clone().unwrap_or_default();
        lock(&self.live).reach_read_at = Some(std::time::Instant::now());
        let devices: Vec<String> = self
            .account_record()
            .filter(|r| r.epoch == epoch)
            .map(|r| r.devices.into_iter().map(|d| d.id).filter(|id| *id != me).collect())
            .unwrap_or_default();
        let mut found = std::collections::BTreeSet::new();
        for device in &devices {
            let oid = object_id(&ring, REACH, device).map_err(|err| err.to_string())?;
            let o = match self.api.get(&token, &format!("/v1/sync/objects/{REACH}/{oid}?missing=null")).await {
                Ok(o) if o.is_null() => continue,
                Ok(o) => o,
                // Older servers ignore the opt-in and report a missing object as not-found.
                Err(err) if err.status == 404 && err.code == "not-found" => continue,
                Err(err) => return Err(err.message),
            };
            let (Some(got), Some(rev), Some(kid), Some(blob)) =
                (o["objectId"].as_str(), o["revision"].as_u64(), o["keyId"].as_u64(), o["blob"].as_str())
            else {
                continue;
            };
            if got != oid || o["collection"].as_str() != Some(REACH) || kid != u64::from(epoch) {
                continue;
            }
            // Never older than a revision seen before (a rollback).
            if lock(&self.state).revisions.get(&oid).is_some_and(|seen| *seen > rev) {
                found.insert(device.clone());
                continue;
            }
            let Ok(mut plain) = nekko_sync::open_record(&ring, &account_id, epoch, REACH, &oid, rev, blob) else {
                continue;
            };
            let rec = parse_reach(&plain).filter(|r| r.device_id == *device);
            plain.zeroize();
            if let Some(rec) = rec {
                found.insert(device.clone());
                self.keep_reach(rec);
                self.edit(|s| {
                    let seen = s.revisions.entry(oid).or_insert(0);
                    *seen = (*seen).max(rev);
                })?;
            }
        }
        // A computer no longer trusted, or with no record now, is no longer offered.
        lock(&self.live).account_computers.retain(|id, _| found.contains(id));
        Ok(())
    }

    /// The account's other computers that can be reached with no pairing, by name.
    /// None while signed out or locked.
    pub fn account_computers(&self) -> Vec<FleetTarget> {
        if !self.fleet_ready() {
            lock(&self.live).account_computers.clear();
            return Vec::new();
        }
        let mut out: Vec<FleetTarget> = lock(&self.live).account_computers.values().cloned().collect();
        out.sort_by_key(|t| t.name.to_lowercase());
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_record_reads_back_and_a_bad_one_reads_as_gone() {
        let info = ConnectInfo::new(
            vec!["wss://nekko-agent-relay.fly.dev".into()],
            "faa985fa39488785".into(),
            "0123456789abcdef".into(),
            "BAAA".into(),
        )
        .unwrap();
        let back = parse_reach(&reach_plain("dev-1", "MacBook Pro", Some(&info))).unwrap();
        assert_eq!(back, ReachRecord { device_id: "dev-1".into(), name: "MacBook Pro".into(), connect: Some(info) });
        let gone = parse_reach(&reach_plain("dev-1", "MacBook Pro", None)).unwrap();
        assert_eq!(gone.connect, None);
        let bad = parse_reach(
            br#"{"v":1,"deviceId":"dev-1","name":"x","routes":["http://no"],"room":"r","secret":"s","hostKey":"k"}"#,
        );
        assert_eq!(bad.unwrap().connect, None, "no usable route: not offered");
        assert_eq!(parse_reach(br#"{"v":2,"deviceId":"dev-1"}"#), None);
    }

    #[test]
    fn the_record_carries_every_route_and_the_tombstone_only_the_device() {
        let info = ConnectInfo::new(
            vec!["ws://gomi.tailfd6474.ts.net:4400".into(), "wss://nekko-agent-relay.fly.dev".into()],
            "faa985fa39488785".into(),
            "0123456789abcdef".into(),
            "BAAA".into(),
        )
        .unwrap();
        let v: Value = serde_json::from_slice(&reach_plain("dev-1", "MacBook Pro", Some(&info))).unwrap();
        assert_eq!(
            v,
            json!({
                "v": 1, "deviceId": "dev-1", "name": "MacBook Pro",
                "routes": ["ws://gomi.tailfd6474.ts.net:4400", "wss://nekko-agent-relay.fly.dev"],
                "room": "faa985fa39488785", "secret": "0123456789abcdef", "hostKey": "BAAA",
            })
        );
        let gone: Value = serde_json::from_slice(&reach_plain("dev-1", "MacBook Pro", None)).unwrap();
        assert_eq!(gone, json!({ "v": 1, "deleted": true, "deviceId": "dev-1" }));
    }
}
