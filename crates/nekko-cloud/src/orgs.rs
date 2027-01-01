//! Organizations (`org:*`) and the organization computer fleet (`fleet:*`).
//!
//! An organization owns a computer list that its members see. What a computer
//! shares (its name, OS and the local models it can serve) is sealed on this
//! device under the organization's keyring, so Nekko Cloud stores only
//! ciphertext, and a signed-in but locked device lists nothing (decision
//! 0066). Sharing is off by default and per organization, and it uploads no
//! chats: it is a separate consent from chat sync.
//!
//! **The org keyring.** 64 random bytes per epoch, made by the device that
//! creates the org (or rotates it). It is stored as an ordinary sealed record
//! of the account (`org-key`, local id `<orgId>:<orgKeyId>`) so every unlocked
//! device of the account can fetch it, whether or not chat sync is on there,
//! and in the vault as `org-keyring:<orgId>:<orgKeyId>`. Handing the key to
//! another member's account is designed and not built yet (docs/SYNC-ENCRYPTION.md):
//! until then another member sees the org and its members but cannot read or
//! publish computers.
//!
//! **Sharing.** While sharing is on this device publishes a descriptor,
//! renews its lease every 30 seconds, publishes again when its name or local
//! model set changes, and recovers from errors, sleep and restarts on the next
//! beat. It withdraws when sharing is turned off and on sign-out, account
//! switch and forget.

use crate::http::HttpError;
use crate::org_records::{
    Descriptor, HostFacts, LocalModel, ORG_KEY, OrgKeyRecord, RunnerSummary, org_key_local_id, this_os, valid_org_id,
    valid_uuid,
};
use crate::records::AccountRecord;
use crate::state::{OrgKey, Share, State};
use crate::{Cloud, Live, arg, e, lock};
use nekko_sync::{Keyring, b64_encode, object_id, open_descriptor, open_record, seal_descriptor, seal_record};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;
use zeroize::Zeroize;

/// How often a sharing computer renews its lease (the API's lease is 90 seconds).
pub const HEARTBEAT: Duration = Duration::from_secs(30);

/// The beat of a computer that is connected to the Relay account channel, when the API's lease allows it.
pub const SLOW_HEARTBEAT: Duration = Duration::from_secs(10 * 60);

/// The lease the API must grant before the slow beat is used: the beat plus two minutes of margin
/// (a late beat, a retry, a clock that ran slow), so a computer never shows offline between beats.
pub const SLOW_HEARTBEAT_LEASE: Duration = Duration::from_secs(12 * 60);

/// Whether the slow beat may be used at all. OFF until the API's fleet lease outlasts the slow beat
/// for computers on the channel (the API's lease is 90 seconds today, and a 10 minute beat against
/// it would show every sharing computer offline). Turn it on only with that API change deployed;
/// even then the beat stays at 30 s unless the API says (`leaseSeconds`) it grants the longer lease.
pub const SLOW_HEARTBEAT_ENABLED: bool = false;

/// How long a sharing computer waits between beats: 10 minutes while the Relay account channel is
/// up and the API said it grants a lease of at least 12 minutes; otherwise 30 seconds.
pub fn heartbeat_wait(enabled: bool, channel_up: bool, lease_seconds: Option<u64>) -> Duration {
    let long_enough = lease_seconds.is_some_and(|s| Duration::from_secs(s) >= SLOW_HEARTBEAT_LEASE);
    if enabled && channel_up && long_enough { SLOW_HEARTBEAT } else { HEARTBEAT }
}

/// How long the runner read reuses the list of organizations: it repeats for as
/// long as the app runs, and the list changes when someone joins or leaves one.
const RUNNER_ORGS_FOR: Duration = Duration::from_secs(10 * 60);

const LOCKED: &str = "Unlock your account on this computer to use organizations.";
const NO_KEY: &str = "Computers need the org key, ask an admin.";
const NOT_SIGNED_IN: &str = "Sign in to Nekko Cloud first.";
const NEEDS_PLAN: &str = "Organizations need a Pro or Enterprise plan.";

pub type ModelFuture = Pin<Box<dyn Future<Output = Vec<LocalModel>> + Send>>;

/// What the daemon tells Nekko Cloud about this computer, read each time a
/// descriptor is made.
pub struct HostInfo {
    pub app_version: String,
    /// The name members see for this computer.
    pub name: Arc<dyn Fn() -> String + Send + Sync>,
    /// The local models this computer can serve right now (no cloud providers).
    pub models: Arc<dyn Fn() -> ModelFuture + Send + Sync>,
    /// How this account's other devices reach its relay agent, while remote
    /// access is on (decision 0102). Sealed under the account keyring.
    pub connect: Option<Arc<dyn Fn() -> Option<crate::ConnectInfo> + Send + Sync>>,
    /// How a device of this account reaches this computer without pairing
    /// (decision 0128): every relay its room is on. None while remote access is
    /// off or the owner turned account devices off; the `reach` record is then a tombstone.
    pub reach: Option<Arc<dyn Fn() -> Option<crate::ConnectInfo> + Send + Sync>>,
    /// This computer's CI runners, coarse (decision 0064); none off a Mac.
    pub runners: Option<Arc<dyn Fn() -> Vec<RunnerSummary> + Send + Sync>>,
}

/// How sharing with one org is going, for `fleet:status`.
#[derive(Debug, Clone, Default)]
pub(crate) struct ShareLive {
    pub state: &'static str,
    pub last_heartbeat: Option<f64>,
    pub error: Option<String>,
}

fn org_error(err: HttpError) -> String {
    match (err.status, err.code.as_str()) {
        (403, "orgs-not-available") => "Organizations aren't available for this account yet.".into(),
        (402, _) | (_, "plan-required") => NEEDS_PLAN.into(),
        (403, "needs-synced-device") => LOCKED.into(),
        (403, "forbidden") => "Only an owner or admin can do that.".into(),
        (404, _) => "That organization wasn't found.".into(),
        (409, "last-owner") => "An organization needs at least one owner.".into(),
        (409, "org-limit") => "You are in as many organizations as Nekko Cloud allows.".into(),
        (409, "org-full") => "That organization has as many members as Nekko Cloud allows.".into(),
        (409, "already-member") => "That person is already a member.".into(),
        (409, "invite-exists") => "That person already has an invitation.".into(),
        (409, "fleet-full") => "This organization's computer list is full.".into(),
        (410, "invite-expired") => "That invitation expired.".into(),
        (400, "bad-name") => "Enter a name of up to 80 characters.".into(),
        (400, "bad-email") => "Enter an email address.".into(),
        _ => err.message,
    }
}

fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

fn org_id_arg(args: &[Value], i: usize) -> Result<String, String> {
    let id = arg(args, i);
    if valid_org_id(&id) { Ok(id) } else { Err("That organization wasn't found.".into()) }
}

fn keyring_name(org_id: &str, key_id: u32) -> String {
    format!("org-keyring:{org_id}:{key_id}")
}

/// A fleet row opened and checked, or None when it must be dropped. `seen` is
/// the highest revision of this device's descriptor opened before (a lower one
/// is a rollback); `trusted` is this account's record of its own devices.
pub(crate) struct OpenRow {
    pub desc: Arc<Descriptor>,
    pub revision: u64,
    pub verified: bool,
}

/// Computers already opened for one org, so a refresh opens only what changed.
/// Good for one org key; memory only.
#[derive(Default, Clone)]
pub(crate) struct OpenedFleet {
    key_id: u32,
    /// By device id: the revision, whose it is, and the opened descriptor.
    rows: BTreeMap<String, (u64, String, Arc<Descriptor>)>,
}

/// Rows and members asked for at once, and computers named for their descriptors.
const PAGE: usize = 1000;
const NAMED: usize = 200;
/// Past this a server that never ends its pages is given up on.
const MAX_PAGES: usize = 200;

/// Whether `row` is a computer that hasn't been opened yet and came without its descriptor.
fn needs_descriptor(row: &Value, opened: &OpenedFleet, org_key_id: u32) -> bool {
    row["descriptor"].is_null() && opened.held(row, org_key_id).is_none()
}

impl OpenedFleet {
    fn held(&self, row: &Value, org_key_id: u32) -> Option<Arc<Descriptor>> {
        let (revision, user, desc) = self.rows.get(row["deviceId"].as_str()?)?;
        let same = self.key_id == org_key_id
            && row["orgKeyId"].as_u64() == Some(u64::from(org_key_id))
            && row["revision"].as_u64() == Some(*revision)
            && row["userId"].as_str() == Some(user);
        same.then(|| desc.clone())
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn open_row(
    ring: &Keyring,
    org_id: &str,
    org_key_id: u32,
    row: &Value,
    seen: u64,
    my_account: &str,
    trusted: Option<&AccountRecord>,
    opened: &OpenedFleet,
) -> Option<OpenRow> {
    let device_id = row["deviceId"].as_str().filter(|d| valid_uuid(d))?;
    let user_id = row["userId"].as_str()?;
    let revision = row["revision"].as_u64().filter(|r| *r >= 1)?;
    if row["orgKeyId"].as_u64() != Some(u64::from(org_key_id)) || revision < seen {
        return None;
    }
    let desc = match opened.held(row, org_key_id) {
        Some(desc) => desc,
        None => Arc::new(open_sealed(ring, org_id, org_key_id, row, device_id, user_id, revision)?),
    };
    let verified = is_verified(&desc, user_id, my_account, trusted);
    Some(OpenRow { desc, revision, verified })
}

fn open_sealed(
    ring: &Keyring,
    org_id: &str,
    org_key_id: u32,
    row: &Value,
    device_id: &str,
    user_id: &str,
    revision: u64,
) -> Option<Descriptor> {
    let plain = open_descriptor(ring, org_id, org_key_id, device_id, revision, row["descriptor"].as_str()?).ok()?;
    let desc = Descriptor::parse(&plain)?;
    // The descriptor must say what the row says: whose it is and which device.
    if desc.device_id != device_id || desc.account_id != user_id {
        return None;
    }
    Some(desc)
}

fn is_verified(desc: &Descriptor, user_id: &str, my_account: &str, trusted: Option<&AccountRecord>) -> bool {
    // Stated limit: any holder of the org key can author a descriptor. For this
    // account's own computers the host key can be checked against the account
    // record, which only a holder of the account keys can write.
    user_id == my_account && trusted.is_some_and(|r| r.lists(&desc.device_id, &desc.host_key))
}

/// The `orgs` summary on `cloud:status`: local only, from the last list.
pub(crate) fn orgs_summary(s: &State, live: &Live) -> Value {
    let orgs: Vec<Value> = live
        .orgs
        .iter()
        .flatten()
        .map(|o| {
            let id = o["id"].as_str().unwrap_or("");
            let key_id = o["keyId"].as_u64().and_then(|k| u32::try_from(k).ok()).unwrap_or(0);
            let sharing = s.sharing.contains(id);
            let held = s.org_keys.get(id).is_some_and(|k| k.key_id == key_id && key_id >= 1);
            let state = if sharing { live.shares.get(id).map_or("publishing", |l| l.state) } else { "off" };
            json!({ "id": id, "name": o["name"], "role": o["role"], "hasKey": held, "sharing": sharing,
                    "state": if state.is_empty() { "publishing" } else { state } })
        })
        .collect();
    Value::Array(orgs)
}

impl Cloud {
    /// Tell Nekko Cloud about this computer (the daemon calls this once).
    pub fn set_host(&self, host: HostInfo) {
        *lock(&self.host) = Some(Arc::new(host));
    }

    pub(crate) async fn route_org(self: &Arc<Self>, channel: &str, args: &[Value]) -> Result<Value, String> {
        match channel {
            "org:list" => self.org_list().await,
            "org:create" => self.org_create(&arg(args, 0)).await,
            "org:get" => self.org_get(&org_id_arg(args, 0)?).await,
            "org:invite" => {
                let org = org_id_arg(args, 0)?;
                let mut body = json!({ "email": arg(args, 1) });
                let role = arg(args, 2);
                if !role.is_empty() {
                    body["role"] = json!(role);
                }
                let token = self.token()?;
                self.api
                    .send(&token, reqwest::Method::POST, &format!("/v1/orgs/{org}/invites"), Some(body))
                    .await
                    .map_err(org_error)?;
                self.org_get(&org).await
            }
            "org:revokeInvite" => {
                let org = org_id_arg(args, 0)?;
                let invite = arg(args, 1);
                if !valid_uuid(&invite) {
                    return Err("That invitation wasn't found.".into());
                }
                let token = self.token()?;
                self.api
                    .send(&token, reqwest::Method::DELETE, &format!("/v1/orgs/{org}/invites/{invite}"), None)
                    .await
                    .map_err(org_error)?;
                self.org_get(&org).await
            }
            "org:acceptInvite" => {
                let invite = arg(args, 0);
                if !valid_uuid(&invite) {
                    return Err("That invitation wasn't found.".into());
                }
                let token = self.token()?;
                self.api
                    .send(&token, reqwest::Method::POST, &format!("/v1/orgs/invites/{invite}/accept"), None)
                    .await
                    .map_err(org_error)?;
                let out = self.org_list().await?;
                self.changed();
                Ok(out)
            }
            "org:removeMember" => self.org_remove_member(&org_id_arg(args, 0)?, &arg(args, 1)).await,
            "org:rename" => {
                let org = org_id_arg(args, 0)?;
                let name = arg(args, 1);
                let token = self.token()?;
                self.api
                    .send(&token, reqwest::Method::PATCH, &format!("/v1/orgs/{org}"), Some(json!({ "name": name })))
                    .await
                    .map_err(org_error)?;
                let out = self.org_get(&org).await?;
                self.changed();
                Ok(out)
            }
            "org:delete" => {
                let org = org_id_arg(args, 0)?;
                let token = self.token()?;
                // Withdraw first: the org's rows go with it, but this device's sharing must stop.
                let _ = self.set_sharing_off(&org, Some(&token)).await;
                self.api
                    .send(&token, reqwest::Method::DELETE, &format!("/v1/orgs/{org}"), None)
                    .await
                    .map_err(org_error)?;
                self.forget_org(&org);
                let out = self.org_list().await?;
                self.changed();
                Ok(out)
            }
            "fleet:setSharing" => {
                let org = org_id_arg(args, 0)?;
                let on = args.get(1).and_then(Value::as_bool).unwrap_or(false);
                self.set_sharing(&org, on).await
            }
            "fleet:list" => self.fleet_list(&org_id_arg(args, 0)?).await,
            "fleet:status" => Ok(self.fleet_status()),
            "fleet:runners" => self.fleet_runners().await,
            _ => Err(format!("unknown channel {channel}")),
        }
    }

    // -------------------------------------------------------------- local keys

    fn org_keyring(&self, org_id: &str, key_id: u32) -> Option<Keyring> {
        let mut raw = nekko_sync::b64_decode(&self.vault.get(&keyring_name(org_id, key_id))?).ok()?;
        let k = Keyring::from_bytes(&raw).ok();
        raw.zeroize();
        k
    }

    /// The newest org key held for an org: its epoch and keyring.
    fn held_org_key(&self, org_id: &str) -> Option<(u32, Keyring)> {
        let key_id = lock(&self.state).org_keys.get(org_id)?.key_id;
        Some((key_id, self.org_keyring(org_id, key_id)?))
    }

    fn has_org_key(&self, org_id: &str, key_id: u32) -> bool {
        key_id >= 1 && self.held_org_key(org_id).is_some_and(|(held, _)| held == key_id)
    }

    /// Hold an org key as the org's newest. An older epoch than the one held is ignored.
    fn store_org_key(
        &self,
        org_id: &str,
        name: &str,
        key_id: u32,
        sealed_under: u32,
        k: &Keyring,
    ) -> Result<(), String> {
        let held = lock(&self.state).org_keys.get(org_id).map(|o| o.key_id);
        if held.is_some_and(|h| h > key_id) {
            return Ok(());
        }
        let mut raw = k.to_bytes();
        let out = self.vault.set(&keyring_name(org_id, key_id), &b64_encode(&raw));
        raw.zeroize();
        out?;
        let name = name.to_string();
        self.edit(|s| {
            s.org_keys.insert(org_id.to_string(), OrgKey { key_id, name, sealed_under });
        })?;
        for old in 1..key_id {
            self.vault.delete(&keyring_name(org_id, old));
        }
        Ok(())
    }

    /// Forget everything this device holds for an org (it is gone, or this device left).
    pub(crate) fn forget_org(&self, org_id: &str) {
        let top = lock(&self.state).org_keys.get(org_id).map_or(0, |o| o.key_id);
        for k in 1..=top {
            self.vault.delete(&keyring_name(org_id, k));
        }
        let prefix = format!("{org_id}/");
        let _ = self.edit(|s| {
            s.org_keys.remove(org_id);
            s.sharing.remove(org_id);
            s.fleet.remove(org_id);
            s.fleet_seen.retain(|k, _| !k.starts_with(&prefix));
        });
        let mut live = lock(&self.live);
        live.shares.remove(org_id);
        live.fleet_opened.remove(org_id);
    }

    /// Delete every org keyring from the vault (the account keys are going).
    pub(crate) fn forget_org_keys(&self) {
        lock(&self.live).fleet_opened.clear();
        let held: Vec<(String, u32)> =
            lock(&self.state).org_keys.iter().map(|(id, o)| (id.clone(), o.key_id)).collect();
        for (id, top) in held {
            for k in 1..=top {
                self.vault.delete(&keyring_name(&id, k));
            }
        }
    }

    // ------------------------------------------------------- unlocked, record io

    /// This sign-in holds the account's current keys and Nekko Cloud knows it
    /// (the same bar as the account fleet, decision 0066). Returns the account key epoch.
    async fn org_unlocked(&self, token: &str) -> Result<u32, String> {
        if self.keyring(self.key_id()).is_none() {
            return Err(LOCKED.into());
        }
        // The last state read may predate the keys (sync was just turned on): read it again.
        if lock(&self.live).remote.is_none() || self.remote_key().is_none_or(|r| r < self.key_id()) {
            self.refresh().await?;
        }
        let remote = self.remote_key().ok_or(LOCKED)?;
        if remote > self.key_id() && !self.adopt(token, remote).await? {
            return Err(LOCKED.into());
        }
        self.ensure_device(token, None).await?;
        let key_id = self.key_id();
        self.prove(token, key_id).await?;
        Ok(key_id)
    }

    fn need_plan(&self) -> Result<(), String> {
        if self.account().is_some_and(|a| a.can_sync) { Ok(()) } else { Err(NEEDS_PLAN.into()) }
    }

    /// Read an org's key record for an epoch from the account's own store.
    /// None while it isn't written yet, or was written under another account
    /// key epoch (it is written again once a key holder sees that).
    async fn fetch_org_key(&self, token: &str, org_id: &str, key_id: u32) -> Result<Option<OrgKeyRecord>, String> {
        let epoch = self.key_id();
        let ring = self.keyring(epoch).ok_or(LOCKED)?;
        let account_id = self.account_id()?;
        let oid = object_id(&ring, ORG_KEY, &org_key_local_id(org_id, key_id)).map_err(|err| err.to_string())?;
        let o = match self.api.get(token, &format!("/v1/sync/objects/{ORG_KEY}/{oid}")).await {
            Ok(o) => o,
            Err(err) if err.status == 404 => return Ok(None),
            Err(err) => return Err(err.message),
        };
        let bad = || "Nekko Cloud sent an organization key that doesn't check out.".to_string();
        let (Some(got), Some(rev), Some(kid), Some(blob)) =
            (o["objectId"].as_str(), o["revision"].as_u64(), o["keyId"].as_u64(), o["blob"].as_str())
        else {
            return Err(bad());
        };
        if got != oid || o["collection"].as_str() != Some(ORG_KEY) {
            return Err(bad());
        }
        if kid != u64::from(epoch) {
            return Ok(None);
        }
        if lock(&self.state).revisions.get(&oid).is_some_and(|seen| *seen > rev) {
            return Err("Nekko Cloud sent an older organization key than this device has seen.".into());
        }
        let plain = open_record(&ring, &account_id, epoch, ORG_KEY, &oid, rev, blob).map_err(|_| bad())?;
        let rec = OrgKeyRecord::parse(&plain).filter(|r| r.org_id == org_id && r.key_id == key_id).ok_or_else(bad)?;
        self.edit(|s| {
            let seen = s.revisions.entry(oid).or_insert(0);
            *seen = (*seen).max(rev);
        })?;
        Ok(Some(rec))
    }

    /// Write an org key's record into the account's store. When a record for
    /// this epoch is already there (another device made the key first), that
    /// key is the one to use and is returned instead.
    async fn write_org_key(
        &self,
        token: &str,
        org_id: &str,
        key_id: u32,
        name: &str,
        keyring: &Keyring,
    ) -> Result<Keyring, String> {
        let epoch = self.key_id();
        let ring = self.keyring(epoch).ok_or(LOCKED)?;
        let account_id = self.account_id()?;
        self.prove(token, epoch).await?;
        let oid = object_id(&ring, ORG_KEY, &org_key_local_id(org_id, key_id)).map_err(|err| err.to_string())?;
        let mut plain =
            OrgKeyRecord { org_id: org_id.into(), key_id, name: name.into(), keyring: keyring.clone() }.to_bytes();
        let mut seen = lock(&self.state).revisions.get(&oid).copied().unwrap_or(0);
        let mut result = Err("Couldn't save the organization key.".to_string());
        for _ in 0..4 {
            let revision = seen + 1;
            let blob = seal_record(&ring, &account_id, epoch, ORG_KEY, &oid, revision, &plain)
                .map_err(|err| err.to_string())?;
            let obj =
                json!({ "collection": ORG_KEY, "objectId": oid, "revision": revision, "keyId": epoch, "blob": blob });
            let res = self
                .api
                .send(token, reqwest::Method::POST, "/v1/sync/push", Some(json!({ "objects": [obj] })))
                .await
                .map_err(e)?;
            let r = &res["results"][0];
            match r["status"].as_str() {
                Some("ok") => {
                    self.edit(|s| {
                        s.revisions.insert(oid.clone(), revision);
                    })?;
                    result = Ok(keyring.clone());
                    break;
                }
                Some("conflict") => {
                    let theirs = r["revision"].as_u64().unwrap_or(0);
                    if let Ok(Some(rec)) = self.fetch_org_key(token, org_id, key_id).await {
                        result = Ok(rec.keyring);
                        break;
                    }
                    // What is there can't be read (an older account key epoch): write over it.
                    seen = seen.max(theirs);
                }
                Some("stale-key") => {
                    result = Err("Another device changed the sync keys. Sync, then try again.".into());
                    break;
                }
                other => {
                    result = Err(format!("Couldn't save the organization key ({}).", other.unwrap_or("error")));
                    break;
                }
            }
        }
        plain.zeroize();
        result
    }

    /// Make the org's next key, write it to the account, then advance the
    /// org's epoch. Another device that got there first wins, and its key is used.
    async fn create_org_key(&self, token: &str, org_id: &str, name: &str, current: u32) -> Result<(), String> {
        let next = current + 1;
        let epoch = self.key_id();
        let effective = self.write_org_key(token, org_id, next, name, &Keyring::generate()).await?;
        let put = self
            .api
            .send(token, reqwest::Method::PUT, &format!("/v1/orgs/{org_id}/key"), Some(json!({ "keyId": next })))
            .await;
        match put {
            Ok(_) => self.store_org_key(org_id, name, next, epoch, &effective),
            Err(err) if err.status == 409 && err.code == "org-key-epoch" => {
                // Another device moved the epoch first: its key is the org's.
                let cur = err.body["currentKeyId"].as_u64().and_then(|k| u32::try_from(k).ok()).unwrap_or(0);
                match self.fetch_org_key(token, org_id, cur).await? {
                    Some(rec) if cur >= 1 => self.store_org_key(org_id, name, cur, epoch, &rec.keyring),
                    _ => Err(NO_KEY.into()),
                }
            }
            Err(err) => Err(org_error(err)),
        }
    }

    /// Fetch the org keys this device lacks, for the orgs in a `GET /v1/orgs` list.
    async fn collect_org_keys(&self, token: &str, orgs: &[Value]) {
        let epoch = self.key_id();
        for o in orgs {
            let (Some(id), Some(key_id)) = (o["id"].as_str(), o["keyId"].as_u64().and_then(|k| u32::try_from(k).ok()))
            else {
                continue;
            };
            let held = lock(&self.state).org_keys.get(id).map(|k| k.key_id);
            if key_id == 0 || held.is_some_and(|h| h >= key_id) {
                continue;
            }
            if let Ok(Some(rec)) = self.fetch_org_key(token, id, key_id).await {
                let name = o["name"].as_str().unwrap_or(&rec.name).to_string();
                let _ = self.store_org_key(id, &name, key_id, epoch, &rec.keyring);
            }
        }
    }

    /// Write the org-key records again under the account's current key
    /// epoch, after the account rotated: older ones are unreadable to the rest.
    pub(crate) async fn reseal_org_keys(&self, token: &str) -> Result<(), String> {
        let epoch = self.key_id();
        let stale: Vec<(String, OrgKey)> = lock(&self.state)
            .org_keys
            .iter()
            .filter(|(_, o)| o.sealed_under != epoch)
            .map(|(i, o)| (i.clone(), o.clone()))
            .collect();
        for (id, k) in stale {
            let Some(ring) = self.org_keyring(&id, k.key_id) else { continue };
            let effective = self.write_org_key(token, &id, k.key_id, &k.name, &ring).await?;
            self.store_org_key(&id, &k.name, k.key_id, epoch, &effective)?;
        }
        Ok(())
    }

    /// The org has a usable key on this device: held, fetched from the account's
    /// store, or (for an owner or admin of an org with none yet) made now.
    async fn ensure_org_key(&self, token: &str, org: &Value) -> Result<bool, String> {
        let (Some(id), Some(key_id)) = (org["id"].as_str(), org["keyId"].as_u64().and_then(|k| u32::try_from(k).ok()))
        else {
            return Ok(false);
        };
        if self.has_org_key(id, key_id) {
            return Ok(true);
        }
        self.org_unlocked(token).await?;
        if key_id == 0 {
            if !matches!(org["role"].as_str(), Some("owner" | "admin")) {
                return Ok(false);
            }
            self.need_plan()?;
            let name = org["name"].as_str().unwrap_or("").to_string();
            self.create_org_key(token, id, &name, 0).await?;
            return Ok(true);
        }
        self.collect_org_keys(token, std::slice::from_ref(org)).await;
        Ok(self.has_org_key(id, key_id))
    }

    /// Move the org to a new key (a member was removed, or a device revoked):
    /// the next keyring, then this computer's descriptor under it. Other
    /// devices of the account pick the key up from the account's store.
    pub(crate) async fn rotate_org_key(&self, token: &str, org_id: &str) -> Result<(), String> {
        self.org_unlocked(token).await?;
        let org = self.api.get(token, &format!("/v1/orgs/{org_id}?limit=1")).await.map_err(org_error)?;
        if !matches!(org["role"].as_str(), Some("owner" | "admin")) {
            return Ok(());
        }
        let current = org["keyId"].as_u64().and_then(|k| u32::try_from(k).ok()).unwrap_or(0);
        let name = org["name"].as_str().unwrap_or("").to_string();
        // Only a device that holds the current key rotates it.
        self.collect_org_keys(token, std::slice::from_ref(&org)).await;
        if current == 0 || !self.has_org_key(org_id, current) {
            return Ok(());
        }
        self.need_plan()?;
        self.create_org_key(token, org_id, &name, current).await?;
        if lock(&self.state).sharing.contains(org_id) {
            let _ = self.share_org(token, org_id, true).await;
        }
        Ok(())
    }

    /// After a device was revoked: a new key for every org this account's
    /// owner/admin role lets it rotate. Errors are returned for the log, not fatal.
    pub(crate) async fn rotate_org_keys(&self, token: &str) -> Vec<String> {
        let mut errors = Vec::new();
        let Ok(list) = self.api.get(token, "/v1/orgs").await else { return errors };
        let ids: Vec<String> = list["orgs"]
            .as_array()
            .map(|a| {
                a.iter()
                    .filter(|o| matches!(o["role"].as_str(), Some("owner" | "admin")))
                    .filter_map(|o| o["id"].as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default();
        for id in ids {
            if let Err(err) = self.rotate_org_key(token, &id).await {
                errors.push(err);
            }
        }
        errors
    }

    /// Fetch the org keys this device lacks before a rotation (so none is lost).
    pub(crate) async fn collect_all_org_keys(&self, token: &str) {
        if let Ok(list) = self.api.get(token, "/v1/orgs").await
            && let Some(orgs) = list["orgs"].as_array()
        {
            self.collect_org_keys(token, orgs).await;
        }
    }

    // ------------------------------------------------------------------ orgs

    fn with_local(&self, mut org: Value) -> Value {
        let id = org["id"].as_str().unwrap_or("").to_string();
        let key_id = org["keyId"].as_u64().and_then(|k| u32::try_from(k).ok()).unwrap_or(0);
        org["hasKey"] = json!(self.has_org_key(&id, key_id));
        org["sharing"] = json!(lock(&self.state).sharing.contains(&id));
        org
    }

    async fn org_list(&self) -> Result<Value, String> {
        let token = self.token()?;
        let res = self.api.get(&token, "/v1/orgs").await.map_err(org_error)?;
        let orgs = res["orgs"].as_array().cloned().unwrap_or_default();
        // An org this account is no longer in: its key and sharing go.
        let present: Vec<&str> = orgs.iter().filter_map(|o| o["id"].as_str()).collect();
        let gone: Vec<String> = {
            let s = lock(&self.state);
            s.org_keys.keys().chain(s.sharing.iter()).filter(|id| !present.contains(&id.as_str())).cloned().collect()
        };
        for id in gone {
            let _ = self.set_sharing_off(&id, Some(&token)).await;
            self.forget_org(&id);
        }
        // Quietly pick up keys other devices of this account made. Locked or
        // offline is not an error here: the list still shows.
        if self.org_unlocked(&token).await.is_ok() {
            self.collect_org_keys(&token, &orgs).await;
            let _ = self.reseal_org_keys(&token).await;
        }
        lock(&self.live).orgs = Some(orgs.clone());
        Ok(json!({
            "orgs": orgs.into_iter().map(|o| self.with_local(o)).collect::<Vec<_>>(),
            "invites": res["invites"].clone(),
        }))
    }

    /// An organization with all its members, read in pages. A server from before
    /// pages answers with everyone at once and no `nextMember`.
    async fn read_org(&self, token: &str, org_id: &str) -> Result<Value, HttpError> {
        let mut org = self.api.get(token, &format!("/v1/orgs/{org_id}?limit={PAGE}")).await?;
        let mut next = org["nextMember"].as_str().map(String::from);
        if next.is_none() {
            return Ok(org);
        }
        let mut members = org["members"].as_array().cloned().unwrap_or_default();
        for _ in 0..MAX_PAGES {
            let Some(after) = next.take().filter(|id| valid_uuid(id)) else { break };
            let page = self.api.get(token, &format!("/v1/orgs/{org_id}/members?limit={PAGE}&after={after}")).await?;
            members.extend(page["members"].as_array().cloned().unwrap_or_default());
            next = page["next"].as_str().filter(|n| **n > *after).map(String::from);
        }
        // Pages come in id order; people are shown in the order they joined.
        members.sort_by(|a, b| {
            let of = |m: &Value| (m["addedAt"].as_str().map(String::from), m["userId"].as_str().map(String::from));
            of(a).cmp(&of(b))
        });
        org["members"] = json!(members);
        Ok(org)
    }

    async fn org_get(&self, org_id: &str) -> Result<Value, String> {
        let token = self.token()?;
        let org = self.read_org(&token, org_id).await.map_err(org_error)?;
        // Make or fetch the key when this device can; the org still shows without it.
        let _ = self.ensure_org_key(&token, &org).await;
        let org = if org["keyId"] == json!(0) && self.has_org_key(org_id, 1) {
            self.read_org(&token, org_id).await.map_err(org_error)?
        } else {
            org
        };
        Ok(self.with_local(org))
    }

    async fn org_create(&self, name: &str) -> Result<Value, String> {
        let token = self.token()?;
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 80 {
            return Err("Enter a name of up to 80 characters.".into());
        }
        self.need_plan()?;
        // Unlocked first: an org with no key can't list computers.
        self.org_unlocked(&token).await?;
        let org = self
            .api
            .send(&token, reqwest::Method::POST, "/v1/orgs", Some(json!({ "name": name })))
            .await
            .map_err(org_error)?;
        let id = org["id"].as_str().unwrap_or("").to_string();
        if !valid_org_id(&id) {
            return Err("Nekko Cloud sent an organization that doesn't check out.".into());
        }
        let shown = org["name"].as_str().unwrap_or(name).to_string();
        if let Err(err) = self.create_org_key(&token, &id, &shown, 0).await {
            self.changed();
            return Err(format!("Created {shown}, but couldn't set up its key: {err} Open it to try again."));
        }
        let mut org = org;
        org["keyId"] = json!(1);
        lock(&self.live).orgs = None;
        let out = self.with_local(org);
        self.changed();
        Ok(out)
    }

    async fn org_remove_member(&self, org_id: &str, user_id: &str) -> Result<Value, String> {
        let token = self.token()?;
        if !valid_uuid(user_id) {
            return Err("That member wasn't found.".into());
        }
        let me = self.account_id().unwrap_or_default();
        let res = self
            .api
            .send(&token, reqwest::Method::DELETE, &format!("/v1/orgs/{org_id}/members/{user_id}"), None)
            .await
            .map_err(org_error)?;
        if user_id == me {
            // Left: nothing of this org stays here.
            self.forget_org(org_id);
            let out = self.org_list().await?;
            self.changed();
            return Ok(out);
        }
        let mut rotate_error = None;
        if res["rotateKey"].as_bool() == Some(true)
            && let Err(err) = self.rotate_org_key(&token, org_id).await
        {
            rotate_error = Some(err);
        }
        let mut out = self.org_get(org_id).await?;
        if let Some(err) = rotate_error {
            out["keyError"] = json!(err);
        }
        self.changed();
        Ok(out)
    }

    // --------------------------------------------------------------- sharing

    async fn host_facts(&self) -> Result<HostFacts, String> {
        let device_id = lock(&self.state).device_id.clone().ok_or(LOCKED)?;
        let account_id = self.account_id()?;
        let key = self.device_key().ok_or(LOCKED)?;
        let host = lock(&self.host).clone();
        let (name, models, app_version, runners) = match host {
            Some(h) => (
                (h.name)(),
                (h.models)().await,
                h.app_version.clone(),
                h.runners.as_ref().map(|r| r()).unwrap_or_default(),
            ),
            None => {
                (lock(&self.state).device_label.clone(), Vec::new(), env!("CARGO_PKG_VERSION").to_string(), Vec::new())
            }
        };
        Ok(HostFacts {
            device_id,
            account_id,
            name,
            os: this_os().into(),
            arch: std::env::consts::ARCH.into(),
            app_version,
            models,
            host_key: b64_encode(&key.public()),
            connect: self.connect_facts(),
            runners,
        })
    }

    /// Record how sharing with an org is going. Publishes a status event only
    /// when the state or the error changed (a heartbeat alone is silent).
    fn set_share(&self, org_id: &str, state: &'static str, error: Option<String>, heartbeat: bool) {
        let changed = {
            let mut live = lock(&self.live);
            let entry = live.shares.entry(org_id.to_string()).or_default();
            let changed = entry.state != state || entry.error != error;
            entry.state = state;
            entry.error = error;
            if heartbeat {
                entry.last_heartbeat = Some(nekko_js::now_ms_f64());
            }
            changed
        };
        if changed {
            self.changed();
        }
    }

    /// Publish this computer to an org now (or just renew the lease when
    /// nothing changed). `force` publishes even if nothing changed.
    /// Remember the lease the API says it granted (`leaseSeconds`), for the beat's pace.
    fn note_lease(&self, answer: &Value) {
        if let Some(secs) = answer["leaseSeconds"].as_u64() {
            self.lease_seconds.store(secs, std::sync::atomic::Ordering::SeqCst);
        }
    }

    /// The pause before the next beat.
    pub(crate) fn next_heartbeat(&self) -> Duration {
        let lease = Some(self.lease_seconds.load(std::sync::atomic::Ordering::SeqCst)).filter(|s| *s > 0);
        heartbeat_wait(SLOW_HEARTBEAT_ENABLED, self.relay.connected(), lease)
    }

    pub(crate) async fn share_org(&self, token: &str, org_id: &str, force: bool) -> Result<(), String> {
        let _one = self.share.lock().await;
        if !lock(&self.state).sharing.contains(org_id) {
            return Ok(());
        }
        let result = self.share_inner(token, org_id, force).await;
        // Sharing may have been turned off while this ran.
        if !lock(&self.state).sharing.contains(org_id) {
            return result;
        }
        match &result {
            Ok(()) => self.set_share(org_id, "online", None, true),
            Err(err) => self.set_share(org_id, "error", Some(err.clone()), false),
        }
        result
    }

    async fn share_inner(&self, token: &str, org_id: &str, force: bool) -> Result<(), String> {
        self.org_unlocked(token).await?;
        let facts = self.host_facts().await?;
        let digest = facts.digest();
        let epoch = self.key_id();
        for attempt in 0..5 {
            let Some((key_id, ring)) = self.held_org_key(org_id) else { return Err(NO_KEY.into()) };
            let share = lock(&self.state).fleet.get(org_id).cloned().unwrap_or_default();
            if attempt == 0 && !force && share.revision > 0 && share.digest == digest && share.key_id == key_id {
                let beat = self
                    .api
                    .send(token, reqwest::Method::POST, &format!("/v1/orgs/{org_id}/fleet/self/heartbeat"), None)
                    .await;
                match beat {
                    Ok(v) => {
                        self.note_lease(&v);
                        return Ok(());
                    }
                    // Not published (withdrawn, another sign-in, or the org key moved): publish.
                    Err(err) if err.status == 409 => {}
                    Err(err) if err.status == 404 => return Err(self.left(org_id)),
                    Err(err) => return Err(org_error(err)),
                }
            }
            self.set_share(org_id, "publishing", None, false);
            let revision = share.revision + 1;
            let connect =
                facts.connect.as_ref().and_then(|_| self.seal_connect_for(org_id, &facts.device_id, revision));
            let plain = facts.plaintext(&now_rfc3339(), connect.as_ref().map(|(k, b)| (*k, b.as_str())));
            let blob = seal_descriptor(&ring, org_id, key_id, &facts.device_id, revision, &plain)
                .map_err(|err| err.to_string())?;
            let body = json!({ "orgKeyId": key_id, "revision": revision, "descriptor": blob });
            let put =
                self.api.send(token, reqwest::Method::PUT, &format!("/v1/orgs/{org_id}/fleet/self"), Some(body)).await;
            match put {
                Ok(v) => {
                    self.note_lease(&v);
                    let digest = digest.clone();
                    self.edit(|s| {
                        s.fleet.insert(org_id.to_string(), Share { revision, key_id, digest });
                    })?;
                    return Ok(());
                }
                Err(err) if err.status == 409 && err.code == "revision" => {
                    // Another sign-in, or a withdrawal, moved the revision: continue from the API's.
                    let cur = err.body["currentRevision"].as_u64().ok_or_else(|| err.message.clone())?;
                    self.edit(|s| {
                        s.fleet.entry(org_id.to_string()).or_default().revision = cur;
                    })?;
                }
                Err(err) if err.status == 409 && err.code == "org-key-epoch" => {
                    // The org moved to a newer key: take it from the account's store. A stale payload is never reused.
                    let cur = err.body["currentKeyId"].as_u64().and_then(|k| u32::try_from(k).ok()).unwrap_or(0);
                    match self.fetch_org_key(token, org_id, cur).await? {
                        Some(rec) if cur >= 1 => self.store_org_key(org_id, &rec.name, cur, epoch, &rec.keyring)?,
                        _ => return Err(NO_KEY.into()),
                    }
                }
                Err(err) if err.status == 404 => return Err(self.left(org_id)),
                Err(err) => return Err(org_error(err)),
            }
        }
        Err("Couldn't publish this computer yet. It will try again.".into())
    }

    /// This account is no longer in the org.
    fn left(&self, org_id: &str) -> String {
        self.forget_org(org_id);
        "This account is no longer in that organization.".into()
    }

    /// Withdraw this computer from an org's list (best effort) and stop sharing.
    /// `token` None only stops locally.
    pub(crate) async fn set_sharing_off(&self, org_id: &str, token: Option<&str>) -> Result<(), String> {
        let _one = self.share.lock().await;
        let was = lock(&self.state).sharing.contains(org_id);
        self.edit(|s| {
            s.sharing.remove(org_id);
            if let Some(f) = s.fleet.get_mut(org_id) {
                f.digest.clear();
            }
        })?;
        if let Some(token) = token.filter(|_| was) {
            let _ = tokio::time::timeout(
                Duration::from_secs(8),
                self.api.send(token, reqwest::Method::DELETE, &format!("/v1/orgs/{org_id}/fleet/self"), None),
            )
            .await;
        }
        self.set_share(org_id, "off", None, false);
        Ok(())
    }

    /// Stop sharing with every org, withdrawing from each (sign-out, account switch).
    pub(crate) async fn withdraw_all(&self, token: Option<&str>) {
        let orgs: Vec<String> = lock(&self.state).sharing.iter().cloned().collect();
        for org in orgs {
            let _ = self.set_sharing_off(&org, token).await;
        }
    }

    /// Forget sharing without the network, and withdraw in the background when
    /// there is a runtime and a token to do it with.
    pub(crate) fn withdraw_in_background(&self, token: Option<String>) {
        let orgs: Vec<String> = lock(&self.state).sharing.iter().cloned().collect();
        let (Some(token), Ok(handle)) = (token, tokio::runtime::Handle::try_current()) else { return };
        let api = self.api.clone();
        handle.spawn(async move {
            for org in orgs {
                let _ = tokio::time::timeout(
                    Duration::from_secs(8),
                    api.send(&token, reqwest::Method::DELETE, &format!("/v1/orgs/{org}/fleet/self"), None),
                )
                .await;
            }
        });
    }

    async fn set_sharing(&self, org_id: &str, on: bool) -> Result<Value, String> {
        if !on {
            let token = self.token().ok();
            self.set_sharing_off(org_id, token.as_deref()).await?;
            self.changed();
            return Ok(json!({ "orgId": org_id, "sharing": false, "state": "off" }));
        }
        let token = self.token()?;
        self.need_plan()?;
        self.org_unlocked(&token).await?;
        let org = self.api.get(&token, &format!("/v1/orgs/{org_id}?limit=1")).await.map_err(org_error)?;
        if !self.ensure_org_key(&token, &org).await? {
            return Err(NO_KEY.into());
        }
        self.edit(|s| {
            s.sharing.insert(org_id.to_string());
        })?;
        self.set_share(org_id, "publishing", None, false);
        let outcome = self.share_org(&token, org_id, true).await;
        self.changed();
        let live = lock(&self.live).shares.get(org_id).cloned().unwrap_or_default();
        let mut out = json!({ "orgId": org_id, "sharing": true, "state": if live.state.is_empty() { "publishing" } else { live.state } });
        if let Err(err) = outcome {
            out["error"] = json!(err);
        }
        Ok(out)
    }

    /// One beat for every org this computer shares with: renew the lease, or
    /// publish again if the name or models changed or the API asks for it.
    pub async fn share_tick(&self) {
        let orgs: Vec<String> = lock(&self.state).sharing.iter().cloned().collect();
        if orgs.is_empty() {
            return;
        }
        let Ok(token) = self.token() else {
            for org in orgs {
                self.set_share(&org, "error", Some(NOT_SIGNED_IN.into()), false);
            }
            return;
        };
        for org in orgs {
            let _ = self.share_org(&token, &org, false).await;
        }
    }

    /// Each organization's computers that run CI runners (decision 0064), for phones and
    /// notifications: the name, OS, whether it is online, and its runners. An org this
    /// device can't read is left out rather than failing the rest.
    async fn fleet_runners(&self) -> Result<Value, String> {
        let token = self.token()?;
        let mut out = Vec::new();
        for o in self.runner_orgs(&token).await? {
            let Some(id) = o["id"].as_str().filter(|id| valid_org_id(id)) else { continue };
            // Whose computer it is isn't part of this answer, so the members aren't read.
            let Ok(list) = self.fleet_read(id, false).await else { continue };
            let computers: Vec<Value> = list["computers"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|c| c["runners"].as_array().is_some_and(|r| !r.is_empty()))
                .map(|c| {
                    json!({
                        "deviceId": c["deviceId"], "name": c["name"], "os": c["os"], "online": c["online"],
                        "seenAt": c["seenAt"], "you": c["you"], "runners": c["runners"],
                    })
                })
                .collect();
            if !computers.is_empty() {
                out.push(json!({ "orgId": id, "orgName": o["name"], "computers": computers }));
            }
        }
        Ok(json!({ "orgs": out }))
    }

    async fn runner_orgs(&self, token: &str) -> Result<Vec<Value>, String> {
        if let Some((read_with, at, orgs)) = &lock(&self.live).runner_orgs
            && read_with == token
            && at.elapsed() < RUNNER_ORGS_FOR
        {
            return Ok(orgs.clone());
        }
        let res = self.api.get(token, "/v1/orgs").await.map_err(org_error)?;
        let orgs = res["orgs"].as_array().cloned().unwrap_or_default();
        lock(&self.live).runner_orgs = Some((token.to_string(), std::time::Instant::now(), orgs.clone()));
        Ok(orgs)
    }

    fn fleet_status(&self) -> Value {
        let sharing_set = lock(&self.state).sharing.clone();
        let live = lock(&self.live);
        let mut ids: Vec<String> = sharing_set.iter().cloned().collect();
        for id in live.orgs.iter().flatten().filter_map(|o| o["id"].as_str()) {
            if !ids.iter().any(|i| i == id) {
                ids.push(id.to_string());
            }
        }
        let rows: Vec<Value> = ids
            .into_iter()
            .map(|id| {
                let l = live.shares.get(&id).cloned().unwrap_or_default();
                let sharing = sharing_set.contains(&id);
                let state = if !sharing {
                    "off"
                } else if l.state.is_empty() {
                    "publishing"
                } else {
                    l.state
                };
                let mut row = json!({ "orgId": id, "state": state, "lastHeartbeat": l.last_heartbeat });
                if let Some(err) = l.error.filter(|_| sharing) {
                    row["error"] = json!(err);
                }
                row
            })
            .collect();
        json!({ "sharing": rows })
    }

    // ----------------------------------------------------------------- fleet

    async fn fleet_list(&self, org_id: &str) -> Result<Value, String> {
        self.fleet_read(org_id, true).await
    }

    /// Every computer of an org, in pages and without descriptors, with the org's key number.
    /// A server from before pages answers with descriptors, at once and with no `next`.
    async fn fleet_rows(&self, token: &str, org_id: &str) -> Result<(u32, Vec<Value>), HttpError> {
        let key_of = |v: &Value| v["orgKeyId"].as_u64().and_then(|k| u32::try_from(k).ok()).unwrap_or(0);
        let mut res = self.api.get(token, &format!("/v1/orgs/{org_id}/fleet?limit={PAGE}")).await?;
        let mut key_id = key_of(&res);
        let mut rows = Vec::new();
        for _ in 0..MAX_PAGES {
            rows.extend(res["computers"].as_array().cloned().unwrap_or_default());
            let Some(after) = res["next"].as_str().filter(|n| valid_uuid(n)).map(String::from) else { break };
            res = self.api.get(token, &format!("/v1/orgs/{org_id}/fleet?limit={PAGE}&after={after}")).await?;
            if key_of(&res) != key_id {
                // The key moved on while reading: what was read before is hidden now.
                key_id = key_of(&res);
                rows.clear();
            }
            if res["next"].as_str().is_some_and(|n| *n <= *after) {
                res["next"] = Value::Null;
            }
        }
        Ok((key_id, rows))
    }

    /// Put the descriptors into the rows that need one. A computer that left meanwhile is dropped.
    async fn fetch_descriptors(
        &self,
        token: &str,
        org_id: &str,
        org_key_id: u32,
        opened: &OpenedFleet,
        rows: &mut Vec<Value>,
    ) -> Result<(), HttpError> {
        let wanted: Vec<String> = rows
            .iter()
            .filter(|r| needs_descriptor(r, opened, org_key_id))
            .filter_map(|r| r["deviceId"].as_str().filter(|d| valid_uuid(d)).map(String::from))
            .collect();
        let mut full: BTreeMap<String, Value> = BTreeMap::new();
        for ids in wanted.chunks(NAMED) {
            let res = self.api.get(token, &format!("/v1/orgs/{org_id}/fleet?devices={}", ids.join(","))).await?;
            for row in res["computers"].as_array().into_iter().flatten() {
                if let Some(id) = row["deviceId"].as_str() {
                    full.insert(id.to_string(), row.clone());
                }
            }
        }
        if wanted.is_empty() {
            return Ok(());
        }
        let asked: std::collections::BTreeSet<String> = wanted.into_iter().collect();
        rows.retain_mut(|row| {
            let Some(id) = row["deviceId"].as_str().filter(|id| asked.contains(*id)) else { return true };
            match full.remove(id) {
                Some(found) => {
                    *row = found;
                    true
                }
                None => false,
            }
        });
        Ok(())
    }

    /// `owners`: also read the organization's members, to name who published each computer.
    async fn fleet_read(&self, org_id: &str, owners: bool) -> Result<Value, String> {
        let soft = |key_id: u32, has_key: bool, rejected: usize, error: String, denied: bool| {
            if denied {
                let mut live = lock(&self.live);
                let prefix = crate::fleet_link::target_key(org_id, "");
                live.fleet_targets.retain(|k, _| !k.starts_with(&prefix));
                live.fleet_opened.remove(org_id);
            }
            json!({ "orgId": org_id, "orgKeyId": key_id, "hasKey": has_key, "computers": [], "rejected": rejected, "error": error, "accessDenied": denied })
        };
        let token = match self.token() {
            Ok(token) => token,
            Err(err) => return Ok(soft(0, false, 0, err, true)),
        };
        if let Err(err) = self.org_unlocked(&token).await {
            let denied = err == LOCKED || self.keyring(self.key_id()).is_none();
            return Ok(soft(0, false, 0, err, denied));
        }
        let failed = |err: HttpError| {
            let held = self.held_org_key(org_id).map_or(0, |(k, _)| k);
            // The API deliberately answers not-found when this account isn't a member.
            let denied = matches!(err.status, 401..=404);
            Ok(soft(held, held >= 1, 0, org_error(err), denied))
        };
        let (org_key_id, mut rows) = match self.fleet_rows(&token, org_id).await {
            Ok(read) => read,
            Err(err) => return failed(err),
        };
        if org_key_id >= 1 && !self.has_org_key(org_id, org_key_id) {
            self.collect_org_keys(&token, &[json!({ "id": org_id, "keyId": org_key_id })]).await;
        }
        let ring = self.held_org_key(org_id).filter(|(k, _)| *k == org_key_id && org_key_id >= 1).map(|(_, r)| r);
        let Some(ring) = ring else {
            return Ok(soft(org_key_id, false, rows.len(), NO_KEY.into(), true));
        };
        // One look at what is open already: another read may replace it meanwhile.
        let before = lock(&self.live).fleet_opened.get(org_id).cloned().unwrap_or_default();
        if let Err(err) = self.fetch_descriptors(&token, org_id, org_key_id, &before, &mut rows).await {
            return failed(err);
        }
        // Who published a computer is on its row; a server from before that needs the members read (best effort).
        let unnamed = owners && rows.iter().any(|r| r["email"].is_null());
        let org = if unnamed { self.api.get(&token, &format!("/v1/orgs/{org_id}")).await.ok() } else { None };
        let emails: BTreeMap<String, String> = org
            .and_then(|o| o["members"].as_array().cloned())
            .unwrap_or_default()
            .iter()
            .filter_map(|m| Some((m["userId"].as_str()?.to_string(), m["email"].as_str()?.to_string())))
            .collect();
        let me = self.account_id().unwrap_or_default();
        let trusted = self.account_record();
        let mut computers = Vec::new();
        let mut targets = Vec::new();
        let mut rejected = 0;
        let mut opened = OpenedFleet { key_id: org_key_id, rows: BTreeMap::new() };
        let seen: BTreeMap<String, u64> = {
            let prefix = format!("{org_id}/");
            let s = lock(&self.state);
            s.fleet_seen
                .range(prefix.clone()..)
                .take_while(|(k, _)| k.starts_with(&prefix))
                .map(|(k, v)| (k.clone(), *v))
                .collect()
        };
        let mut newer: Vec<(String, u64)> = Vec::new();
        for row in &rows {
            let seen_key = format!("{org_id}/{}", row["deviceId"].as_str().unwrap_or(""));
            let floor = seen.get(&seen_key).copied().unwrap_or(0);
            let Some(open) = open_row(&ring, org_id, org_key_id, row, floor, &me, trusted.as_ref(), &before) else {
                rejected += 1;
                continue;
            };
            if open.revision > floor {
                newer.push((seen_key, open.revision));
            }
            opened
                .rows
                .insert(open.desc.device_id.clone(), (open.revision, open.desc.account_id.clone(), open.desc.clone()));
            let d = &open.desc;
            let mut c = json!({
                "deviceId": d.device_id,
                "name": d.name,
                "os": d.os,
                "arch": d.arch,
                "appVersion": d.app_version,
                "models": d.models.iter().map(|m| {
                    let mut o = json!({ "id": m.id, "label": m.label, "runtime": m.runtime });
                    if let Some(s) = m.size_bytes {
                        o["sizeBytes"] = json!(s);
                    }
                    o
                }).collect::<Vec<_>>(),
                "runners": d.runners.iter().map(|r| json!({ "label": r.label, "state": r.state, "busy": r.busy, "slots": r.slots })).collect::<Vec<_>>(),
                "online": row["online"].as_bool().unwrap_or(false),
                "seenAt": row["seenAt"],
                "you": row["you"].as_bool().unwrap_or(false),
                "verified": open.verified,
            });
            let you = row["you"].as_bool().unwrap_or(false);
            let reach = self.reach(org_id, d, open.revision, you, open.verified, &me);
            c["reach"] = json!(reach.word());
            if let crate::fleet_link::Reach::Ready(t) = reach {
                targets.push(t);
            }
            if d.account_id != me
                && let Some(email) = row["email"].as_str().or_else(|| emails.get(&d.account_id).map(String::as_str))
            {
                c["ownerEmail"] = json!(email);
            }
            computers.push(c);
        }
        // Saved once, and only when a computer published something new.
        if !newer.is_empty() {
            let _ = self.edit(|s| {
                for (key, revision) in newer {
                    let e = s.fleet_seen.entry(key).or_insert(0);
                    *e = (*e).max(revision);
                }
            });
        }
        {
            // Only what this list says is reachable now: a computer gone from it is gone here too.
            let mut live = lock(&self.live);
            let prefix = crate::fleet_link::target_key(org_id, "");
            live.fleet_opened.insert(org_id.to_string(), opened);
            live.fleet_targets.retain(|k, _| !k.starts_with(&prefix));
            for t in targets {
                live.fleet_targets.insert(crate::fleet_link::target_key(org_id, &t.device_id), t);
            }
        }
        Ok(
            json!({ "orgId": org_id, "orgKeyId": org_key_id, "hasKey": true, "computers": computers, "rejected": rejected }),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::records::TrustedDevice;

    const ORG: &str = "0b7c2d4e-6f1a-4c3b-9d8e-5a4f3e2d1c0b";
    const DEV: &str = "7e1f0a9c-2b3d-4e5f-8a6b-9c0d1e2f3a4b";
    const ME: &str = "a1111111-2b3d-4e5f-8a6b-9c0d1e2f3a4b";
    const HOST: &str = "HOSTKEY";

    fn facts(account: &str) -> HostFacts {
        HostFacts {
            device_id: DEV.into(),
            account_id: account.into(),
            name: "Desk".into(),
            os: "windows".into(),
            arch: "x86_64".into(),
            app_version: "0.9.8".into(),
            models: vec![LocalModel {
                id: "m".into(),
                label: "M".into(),
                runtime: "llamacpp".into(),
                size_bytes: Some(7),
            }],
            host_key: HOST.into(),
            connect: None,
            runners: Vec::new(),
        }
    }

    fn row(ring: &Keyring, key_id: u32, revision: u64, user: &str, f: &HostFacts) -> Value {
        let blob =
            seal_descriptor(ring, ORG, key_id, DEV, revision, &f.plaintext("2026-11-11T10:00:00Z", None)).unwrap();
        json!({ "deviceId": DEV, "userId": user, "orgKeyId": key_id, "revision": revision, "descriptor": blob,
                "seenAt": "2026-11-11T10:00:00Z", "online": true, "you": false })
    }

    fn record(host: &str) -> AccountRecord {
        AccountRecord {
            epoch: 1,
            recovery_public: "rp".into(),
            devices: vec![TrustedDevice {
                id: DEV.into(),
                public_key: host.into(),
                label: "Desk".into(),
                caps: vec![],
            }],
            compressed: false,
        }
    }

    #[test]
    fn an_own_account_computer_is_verified_only_against_the_account_record() {
        let ring = Keyring::generate();
        let r = row(&ring, 1, 3, ME, &facts(ME));
        let ok = open_row(&ring, ORG, 1, &r, 0, ME, Some(&record(HOST)), &OpenedFleet::default()).unwrap();
        assert!(ok.verified);
        assert_eq!((ok.revision, ok.desc.name.as_str()), (3, "Desk"));
        // A different host key in the account record, or no record, is shown but not verified.
        assert!(!open_row(&ring, ORG, 1, &r, 0, ME, Some(&record("OTHER")), &OpenedFleet::default()).unwrap().verified);
        assert!(!open_row(&ring, ORG, 1, &r, 0, ME, None, &OpenedFleet::default()).unwrap().verified);
        // Another member's computer is never verified, even if the host key looks listed.
        let theirs = "b2222222-2b3d-4e5f-8a6b-9c0d1e2f3a4b";
        let r = row(&ring, 1, 3, theirs, &facts(theirs));
        assert!(!open_row(&ring, ORG, 1, &r, 0, ME, Some(&record(HOST)), &OpenedFleet::default()).unwrap().verified);
    }

    #[test]
    fn rows_that_were_tampered_replayed_or_moved_are_dropped() {
        let ring = Keyring::generate();
        let good = row(&ring, 1, 3, ME, &facts(ME));
        let open = |r: &Value, seen: u64| open_row(&ring, ORG, 1, r, seen, ME, None, &OpenedFleet::default());
        assert!(open(&good, 3).is_some(), "the same revision again is fine");
        // Rollback: the API shows a revision below one already seen.
        assert!(open(&good, 4).is_none());
        // Relabelled revision, device, epoch or org: the AD no longer matches.
        for (k, v) in [
            ("revision", json!(4)),
            ("deviceId", json!("8e1f0a9c-2b3d-4e5f-8a6b-9c0d1e2f3a4b")),
            ("orgKeyId", json!(2)),
        ] {
            let mut r = good.clone();
            r[k] = v;
            assert!(open(&r, 0).is_none(), "{k}");
        }
        assert!(
            open_row(&ring, "1b7c2d4e-6f1a-4c3b-9d8e-5a4f3e2d1c0b", 1, &good, 0, ME, None, &OpenedFleet::default())
                .is_none(),
            "wrong org"
        );
        assert!(open_row(&ring, ORG, 2, &good, 0, ME, None, &OpenedFleet::default()).is_none(), "wrong epoch");
        assert!(
            open_row(&Keyring::generate(), ORG, 1, &good, 0, ME, None, &OpenedFleet::default()).is_none(),
            "wrong key"
        );
        // A flipped byte in the blob.
        let mut r = good.clone();
        let mut raw = nekko_sync::b64_decode(r["descriptor"].as_str().unwrap()).unwrap();
        raw[60] ^= 1;
        r["descriptor"] = json!(b64_encode(&raw));
        assert!(open(&r, 0).is_none());
        // Missing pieces.
        for k in ["deviceId", "userId", "revision", "descriptor", "orgKeyId"] {
            let mut r = good.clone();
            r.as_object_mut().unwrap().remove(k);
            assert!(open(&r, 0).is_none(), "no {k}");
        }
    }

    #[test]
    fn a_descriptor_that_lies_about_whose_it_is_is_dropped() {
        let ring = Keyring::generate();
        // The row says it is mine; the descriptor, sealed with the org key, names another account.
        let r = row(&ring, 1, 1, ME, &facts("b2222222-2b3d-4e5f-8a6b-9c0d1e2f3a4b"));
        assert!(open_row(&ring, ORG, 1, &r, 0, ME, None, &OpenedFleet::default()).is_none());
        // The descriptor names another device than its row.
        let mut f = facts(ME);
        f.device_id = "8e1f0a9c-2b3d-4e5f-8a6b-9c0d1e2f3a4b".into();
        let r = row(&ring, 1, 1, ME, &f);
        assert!(open_row(&ring, ORG, 1, &r, 0, ME, None, &OpenedFleet::default()).is_none());
    }

    #[test]
    fn the_beat_slows_only_with_the_channel_up_and_a_lease_that_outlasts_it() {
        let lease = |s| Some(s);
        let (fast, slow) = (HEARTBEAT, SLOW_HEARTBEAT);
        assert_eq!(heartbeat_wait(true, true, lease(900)), slow);
        assert_eq!(heartbeat_wait(true, true, lease(720)), slow, "10 minutes plus 2 of margin");
        assert_eq!(heartbeat_wait(true, true, lease(719)), fast, "under the margin");
        assert_eq!(heartbeat_wait(true, true, lease(90)), fast, "the lease the API grants today");
        assert_eq!(heartbeat_wait(true, true, None), fast, "lease not known yet");
        assert_eq!(heartbeat_wait(true, false, lease(900)), fast, "no channel");
        assert_eq!(heartbeat_wait(false, true, lease(900)), fast, "switched off");
    }

    #[test]
    fn the_slow_beat_is_off_in_this_build() {
        // Turn the switch on only once the API's lease outlasts the beat.
        assert_eq!(heartbeat_wait(SLOW_HEARTBEAT_ENABLED, true, Some(3600)), HEARTBEAT);
    }

    #[test]
    fn org_errors_read_in_plain_words() {
        let err = |status: u16, code: &str| HttpError {
            status,
            code: code.into(),
            message: code.into(),
            body: Box::new(Value::Null),
            retry_after: None,
        };
        assert_eq!(org_error(err(402, "plan-required")), NEEDS_PLAN);
        assert_eq!(org_error(err(403, "needs-synced-device")), LOCKED);
        assert!(org_error(err(403, "orgs-not-available")).contains("aren't available"));
        assert_eq!(org_error(err(500, "boom")), "boom");
    }

    fn device(n: usize) -> String {
        format!("{n:08x}-0000-4000-8000-000000000000")
    }

    /// A stand-in Nekko Cloud holding `n` computers and people of one org. `paged: false`
    /// answers as a server from before pages. Returns its address and the requests it got.
    async fn org_server(n: usize, paged: bool) -> (String, Arc<std::sync::Mutex<Vec<String>>>) {
        let seen: Arc<std::sync::Mutex<Vec<String>>> = Arc::default();
        let log = seen.clone();
        let app = axum::Router::new().fallback(move |req: axum::extract::Request| {
            let log = log.clone();
            async move {
                let uri = req.uri().clone();
                log.lock().unwrap().push(uri.to_string());
                let query: BTreeMap<String, String> = uri
                    .query()
                    .unwrap_or("")
                    .split('&')
                    .filter_map(|kv| kv.split_once('=').map(|(k, v)| (k.to_string(), v.to_string())))
                    .collect();
                let from = query.get("after").map_or(0, |a| (0..n).find(|i| device(*i) == *a).unwrap() + 1);
                // Smaller pages than asked for, as a server may answer.
                let to = if paged { n.min(from + 10) } else { n };
                let next = if to < n { json!(device(to - 1)) } else { Value::Null };
                let row = |i: usize, full: bool| {
                    let mut r = json!({ "deviceId": device(i), "userId": ME, "orgKeyId": 1, "revision": 1 });
                    if full {
                        r["descriptor"] = json!("sealed");
                    }
                    r
                };
                let member = |i: usize| json!({ "userId": device(i), "addedAt": format!("2026-01-01T00:{:02}:00Z", 59 - i) });
                let path = uri.path();
                let mut out = if let Some(ids) = query.get("devices") {
                    // The last computer left between the page and this read.
                    let rows: Vec<Value> =
                        (0..n - 1).filter(|i| ids.split(',').any(|d| d == device(*i))).map(|i| row(i, true)).collect();
                    json!({ "orgKeyId": 1, "computers": rows })
                } else if path.ends_with("/fleet") {
                    json!({ "orgKeyId": 1, "computers": (from..to).map(|i| row(i, !paged)).collect::<Vec<_>>(), "next": next })
                } else if path.ends_with("/members") {
                    json!({ "members": (from..to).map(member).collect::<Vec<_>>(), "next": next })
                } else {
                    json!({ "id": ORG, "members": (from..to).map(member).collect::<Vec<_>>(), "nextMember": next })
                };
                if !paged {
                    out.as_object_mut().unwrap().retain(|k, _| k != "next" && k != "nextMember");
                }
                axum::Json(out)
            }
        });
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (url, seen)
    }

    fn cloud(dir: &std::path::Path, api_url: String) -> Arc<Cloud> {
        Cloud::new(crate::Options {
            dir: dir.join("cloud"),
            api_url,
            device_label: "Test PC".into(),
            sessions: Arc::new(nekko_store::SessionStore::new(dir)),
            vault: Box::new(crate::vault::FileVault::new(dir.join("secrets.json"))),
            publish: Arc::new(|_| {}),
            busy: Arc::new(|_| false),
        })
    }

    fn ids(rows: &[Value], key: &str) -> Vec<String> {
        rows.iter().map(|r| r[key].as_str().unwrap().to_string()).collect()
    }

    #[tokio::test]
    async fn fleet_read_marks_lost_membership_and_missing_current_key_but_not_an_outage() {
        use std::sync::atomic::{AtomicU16, Ordering};
        let status = Arc::new(AtomicU16::new(500));
        let app = axum::Router::new().fallback({
            let status = status.clone();
            move |req: axum::extract::Request| {
                let status = status.load(Ordering::Relaxed);
                async move {
                    let (status, body) = match (req.uri().path().ends_with("/fleet"), status) {
                        (true, 200) => (200, json!({ "orgKeyId": 2, "computers": [] })),
                        (true, 500) => (500, json!({ "error": "internal-error" })),
                        _ => (404, json!({ "error": "not-found" })),
                    };
                    (axum::http::StatusCode::from_u16(status).unwrap(), axum::Json(body))
                }
            }
        });
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let dir = tempfile::tempdir().unwrap();
        let cloud = cloud(dir.path(), url);
        let ring = Keyring::generate();
        cloud.vault.set("token", "t").unwrap();
        cloud.vault.set("keyring:1", &b64_encode(&ring.to_bytes())).unwrap();
        cloud
            .edit(|s| {
                s.key_id = Some(1);
                s.device_id = Some(DEV.into());
            })
            .unwrap();
        lock(&cloud.live).remote = Some(json!({ "device": DEV, "currentKeyId": 1 }));
        cloud.mark_proven("t", 1);
        cloud.store_org_key(ORG, "Test org", 1, 1, &ring).unwrap();

        let outage = cloud.fleet_list(ORG).await.unwrap();
        assert_eq!(outage["accessDenied"], false);
        assert_eq!(outage["hasKey"], true);
        status.store(404, Ordering::Relaxed);
        let removed = cloud.fleet_list(ORG).await.unwrap();
        assert_eq!(removed["accessDenied"], true);
        assert_eq!(removed["hasKey"], true, "a held key does not prove membership");
        status.store(200, Ordering::Relaxed);
        let rotated = cloud.fleet_list(ORG).await.unwrap();
        assert_eq!(rotated["orgKeyId"], 2);
        assert_eq!(rotated["accessDenied"], true);
        assert_eq!(rotated["hasKey"], false);
    }

    #[tokio::test]
    async fn a_large_org_is_read_in_pages_and_only_new_computers_are_opened() {
        let (url, seen) = org_server(35, true).await;
        let dir = tempfile::tempdir().unwrap();
        let cloud = cloud(dir.path(), url);
        let (key, mut rows) = cloud.fleet_rows("t", ORG).await.unwrap();
        assert_eq!((key, ids(&rows, "deviceId")), (1, (0..35).map(device).collect()));
        assert_eq!(seen.lock().unwrap().len(), 4);

        // Two are open already; the rest are asked for by name, and one of those has left.
        let desc = Arc::new(Descriptor::parse(&facts(ME).plaintext("2026-11-11T10:00:00Z", None)).unwrap());
        let opened =
            OpenedFleet { key_id: 1, rows: (0..2).map(|i| (device(i), (1, ME.to_string(), desc.clone()))).collect() };
        cloud.fetch_descriptors("t", ORG, 1, &opened, &mut rows).await.unwrap();
        assert_eq!(rows.len(), 34);
        assert_eq!(rows.iter().filter(|r| r["descriptor"].is_null()).count(), 2);
        let asked = seen.lock().unwrap().last().unwrap().clone();
        assert!(asked.contains(&device(2)) && !asked.contains(&device(1)), "{asked}");

        // Everyone, once, in the order they joined.
        let org = cloud.read_org("t", ORG).await.unwrap();
        assert_eq!(ids(org["members"].as_array().unwrap(), "userId"), (0..35).rev().map(device).collect::<Vec<_>>());
    }

    #[tokio::test]
    async fn a_server_from_before_pages_still_answers_everything() {
        let (url, seen) = org_server(35, false).await;
        let dir = tempfile::tempdir().unwrap();
        let cloud = cloud(dir.path(), url);
        let (_, mut rows) = cloud.fleet_rows("t", ORG).await.unwrap();
        cloud.fetch_descriptors("t", ORG, 1, &OpenedFleet::default(), &mut rows).await.unwrap();
        assert_eq!(rows.len(), 35);
        assert_eq!(cloud.read_org("t", ORG).await.unwrap()["members"].as_array().unwrap().len(), 35);
        assert_eq!(seen.lock().unwrap().len(), 2);
    }

    #[test]
    fn an_opened_computer_is_reused_only_while_nothing_about_it_changed() {
        let ring = Keyring::generate();
        let r = row(&ring, 1, 3, ME, &facts(ME));
        let first = open_row(&ring, ORG, 1, &r, 0, ME, None, &OpenedFleet::default()).unwrap();
        let opened = OpenedFleet { key_id: 1, rows: [(DEV.to_string(), (3, ME.to_string(), first.desc))].into() };
        let mut brief = r.clone();
        brief.as_object_mut().unwrap().remove("descriptor");
        let open = |row: &Value, seen: u64| open_row(&ring, ORG, 1, row, seen, ME, Some(&record(HOST)), &opened);
        assert!(open(&brief, 3).unwrap().verified, "checked against the record again, not remembered");
        assert!(open(&brief, 4).is_none(), "a rollback is still refused");
        for (field, value) in
            [("revision", json!(4)), ("userId", json!("b2222222-2b3d-4e5f-8a6b-9c0d1e2f3a4b")), ("orgKeyId", json!(2))]
        {
            let mut changed = brief.clone();
            changed[field] = value;
            assert!(open(&changed, 0).is_none(), "{field}");
        }
        assert!(open_row(&ring, ORG, 2, &brief, 0, ME, None, &opened).is_none(), "another key");
    }
}
