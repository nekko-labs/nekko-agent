//! Account-only, sealed project icon choices. One record per project, with a
//! timestamp and random tie-breaker so concurrent edits and resets converge.

use super::{Cloud, Keyring, State, e, lock, object_id, open_record, seal_record};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::Arc;

pub const COLLECTION: &str = "project-icon";
const MAX_URL: usize = 24_000;
const MAX_DIMENSION: u32 = 512;
const BATCH: usize = 24;
const PREFIX: &str = "data:image/png;base64,";

fn valid_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= 256 && key.bytes().all(|c| c.is_ascii_alphanumeric() || b":._/-".contains(&c))
}

fn valid_png(url: &str) -> bool {
    if url.len() > MAX_URL {
        return false;
    }
    let Some(body) = url.strip_prefix(PREFIX) else { return false };
    let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(body) else { return false };
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_limits(png::Limits { bytes: 4 * 1024 * 1024 });
    let Ok(mut reader) = decoder.read_info() else { return false };
    let info = reader.info();
    if info.width > MAX_DIMENSION || info.height > MAX_DIMENSION || info.animation_control.is_some() {
        return false;
    }
    let Some(size) = reader.output_buffer_size() else { return false };
    reader.next_frame(&mut vec![0; size]).is_ok() && reader.finish().is_ok()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Choice {
    at: u64,
    nonce: [u8; 16],
    /// A reset is a choice too: never resurrect an older image on pull.
    data_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedIcon {
    choice: Choice,
    /// Zero until pushed. A new key epoch re-seals the winning choice.
    sealed_under: u32,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    v: u8,
    key: String,
    choice: Choice,
}

impl Choice {
    fn order(&self) -> (u64, [u8; 16]) {
        (self.at, self.nonce)
    }
}

impl Cloud {
    pub(super) fn signed_in_project_account<'a>(&self, s: &'a State) -> Option<&'a str> {
        s.account.as_ref().map(|a| a.id.as_str()).filter(|id| !id.is_empty() && self.token().is_ok())
    }

    fn project_icons_snapshot(&self, s: &State) -> Value {
        let Some(account_id) = self.signed_in_project_account(s) else { return Value::Null };
        let icons: serde_json::Map<String, Value> = s
            .project_icons
            .iter()
            .filter_map(|(key, entry)| entry.choice.data_url.as_ref().map(|url| (key.clone(), json!(url))))
            .collect();
        json!({ "accountId": account_id, "version": s.project_icons_version, "icons": icons })
    }

    pub(super) fn project_icons(&self) -> Value {
        self.project_icons_snapshot(&lock(&self.state))
    }

    /// Read the exact signed-in account's saved image for a local, explicit
    /// repository write. Never accept arbitrary image bytes from that action.
    pub fn project_icon_for_publish(&self, account_id: &str, project_key: &str) -> Option<String> {
        let state = lock(&self.state);
        if self.signed_in_project_account(&state) != Some(account_id) {
            return None;
        }
        state.project_icons.get(project_key)?.choice.data_url.as_ref().filter(|url| valid_png(url)).cloned()
    }

    pub(super) fn set_project_icon(self: &Arc<Self>, args: &[Value]) -> Result<Value, String> {
        let key = args.get(1).and_then(Value::as_str).filter(|key| valid_key(key)).ok_or("Invalid project key.")?;
        let data_url = match args.get(2) {
            Some(Value::Null) => None,
            Some(Value::String(url)) if valid_png(url) => Some(url.clone()),
            _ => {
                return Err(
                    "Choose a valid PNG project icon (at most 24,000 data URL characters and 512 × 512 pixels).".into(),
                );
            }
        };
        let snapshot = {
            let mut s = lock(&self.state);
            let account =
                self.signed_in_project_account(&s).ok_or("Sign in to Nekko Cloud to set a personal project icon.")?;
            if Some(account) != args.first().and_then(Value::as_str) {
                return Err("The Nekko Cloud account changed. Try again.".into());
            }
            let mut nonce = [0; 16];
            getrandom::fill(&mut nonce).map_err(|err| err.to_string())?;
            let at = (nekko_js::now_ms_f64() as u64)
                .max(s.project_icons.get(key).map_or(0, |icon| icon.choice.at.saturating_add(1)));
            let old = s
                .project_icons
                .insert(key.to_string(), SavedIcon { choice: Choice { at, nonce, data_url }, sealed_under: 0 });
            if let Err(err) = s.save(&self.dir) {
                if let Some(old) = old {
                    s.project_icons.insert(key.to_string(), old);
                } else {
                    s.project_icons.remove(key);
                }
                return Err(err);
            }
            s.project_icons_version += 1;
            self.project_icons_snapshot(&s)
        };
        self.changed();
        if self.ready() {
            self.kick();
        }
        Ok(snapshot)
    }

    pub(super) fn apply_project_icon(
        &self,
        ring: &Keyring,
        account: &str,
        epoch: u32,
        oid: &str,
        rev: u64,
        blob: &str,
    ) -> Result<(), String> {
        let Ok(plain) = open_record(ring, account, epoch, COLLECTION, oid, rev, blob) else { return Ok(()) };
        if plain.len() > MAX_URL + 1024 {
            return Ok(());
        }
        let Ok(record) = serde_json::from_slice::<Record>(&plain) else { return Ok(()) };
        if record.v != 1
            || !valid_key(&record.key)
            || record.choice.at == 0
            || record.choice.data_url.as_deref().is_some_and(|url| !valid_png(url))
            || object_id(ring, COLLECTION, &record.key).as_deref() != Ok(oid)
        {
            return Ok(());
        }
        let mut s = lock(&self.state);
        if self.signed_in_project_account(&s) != Some(account)
            || s.key_id != Some(epoch)
            || s.revisions.get(oid).is_some_and(|seen| *seen >= rev)
        {
            return Ok(());
        }
        let mut next = s.clone();
        next.revisions.insert(oid.into(), rev);
        if let Some(have) =
            next.project_icons.get_mut(&record.key).filter(|c| c.choice.order() >= record.choice.order())
        {
            // An older winning-by-revision record does not supersede the local choice.
            // Re-push ours even if it was previously acknowledged under this epoch.
            have.sealed_under = if have.choice == record.choice { epoch } else { 0 };
        } else {
            next.project_icons.insert(record.key, SavedIcon { choice: record.choice, sealed_under: epoch });
            next.project_icons_version += 1;
        }
        next.save(&self.dir)?;
        *s = next;
        Ok(())
    }

    pub(super) async fn push_project_icons(&self, token: &str) -> Result<bool, String> {
        let (account, epoch, pending) = {
            let s = lock(&self.state);
            let Some(account) = self.signed_in_project_account(&s) else { return Ok(false) };
            if self.token().as_deref() != Ok(token) {
                return Ok(false);
            }
            let Some(epoch) = s.key_id else { return Ok(false) };
            let pending = s
                .project_icons
                .iter()
                .filter(|(_, c)| c.sealed_under != epoch)
                .take(BATCH + 1)
                .map(|(k, c)| (k.clone(), c.choice.clone()))
                .collect::<Vec<_>>();
            (account.to_string(), epoch, pending)
        };
        if pending.is_empty() {
            return Ok(false);
        }
        let ring = self.keyring(epoch).ok_or("This device has no sync keys.")?;
        let mut batch = Vec::new();
        let mut sent = Vec::new();
        let mut again = pending.len() > BATCH;
        for (key, choice) in pending.into_iter().take(BATCH) {
            let oid = object_id(&ring, COLLECTION, &key).map_err(|err| err.to_string())?;
            let revision = lock(&self.state).revisions.get(&oid).copied().unwrap_or(0) + 1;
            let plain = serde_json::to_vec(&Record { v: 1, key: key.clone(), choice: choice.clone() })
                .map_err(|err| err.to_string())?;
            let blob = seal_record(&ring, &account, epoch, COLLECTION, &oid, revision, &plain)
                .map_err(|err| err.to_string())?;
            batch.push(json!({ "collection": COLLECTION, "objectId": oid, "revision": revision, "keyId": epoch, "blob": blob }));
            sent.push((key, choice, oid, revision));
        }
        let response = self
            .api
            .send(token, reqwest::Method::POST, "/v1/sync/push", Some(json!({ "objects": batch })))
            .await
            .map_err(e)?;
        let mut s = lock(&self.state);
        if self.signed_in_project_account(&s) != Some(account.as_str())
            || s.key_id != Some(epoch)
            || self.token().as_deref() != Ok(token)
        {
            return Ok(false);
        }
        let mut next = s.clone();
        let mut accepted = 0;
        let mut rejected = false;
        for (i, (key, choice, oid, revision)) in sent.into_iter().enumerate() {
            match response["results"][i]["status"].as_str() {
                Some("ok") => {
                    next.revisions.insert(oid, revision);
                    if let Some(entry) = next.project_icons.get_mut(&key).filter(|c| c.choice == choice) {
                        entry.sealed_under = epoch;
                    }
                    accepted += 1;
                }
                // Pull the competing ciphertext before trying again. Never jump past a conflict.
                Some("conflict" | "stale-key") => again = true,
                _ => rejected = true,
            }
        }
        if accepted > 0 {
            next.save(&self.dir)?;
            *s = next;
            lock(&self.live).pushed += accepted;
        }
        if rejected {
            return Err(
                "Nekko Cloud did not accept one or more project icon changes. They'll retry when sync runs again."
                    .into(),
            );
        }
        Ok(again)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        Options, SessionStore,
        vault::{FileVault, Vault},
    };

    const KEY: &str = "repo:github:owner/project";

    fn png(width: u32) -> String {
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, width, 1);
        encoder.set_color(png::ColorType::Grayscale);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&vec![0; width as usize]).unwrap();
        writer.finish().unwrap();
        format!("{PREFIX}{}", base64::engine::general_purpose::STANDARD.encode(bytes))
    }

    fn cloud(dir: &std::path::Path, url: &str, account: &str, ring: &Keyring) -> Arc<Cloud> {
        let vault = FileVault::new(dir.join("vault.json"));
        vault.set("token", account).unwrap();
        let c = Cloud::new(Options {
            dir: dir.join("cloud"),
            api_url: url.into(),
            device_label: "Test".into(),
            sessions: Arc::new(SessionStore::new(dir)),
            vault: Box::new(vault),
            publish: Arc::new(|_| {}),
            busy: Arc::new(|_| false),
        });
        if c.account().is_none() {
            c.edit(|s| {
                s.account = Some(crate::state::Account { id: account.into(), ..Default::default() });
                s.key_id = Some(1);
            })
            .unwrap();
        }
        c.store_keyring(1, ring).unwrap();
        c
    }

    #[test]
    fn accepts_decodable_png_only_within_the_normalized_bounds() {
        assert!(valid_png(&png(128)));
        assert!(!valid_png(&png(513)));
        assert!(!valid_png(&format!("{PREFIX}{}", "A".repeat(MAX_URL))));
        assert!(!valid_png(&format!("{PREFIX}aGVsbG8=")));
        assert!(!valid_png(&png(1).replace("image/png", "image/svg+xml")));
        assert!(!valid_png(&png(1)[..png(1).len() - 12]));
    }

    #[test]
    fn persists_on_restart_but_never_exposes_icons_when_signed_out_or_to_another_account() {
        let tmp = tempfile::tempdir().unwrap();
        let ring = Keyring::generate();
        let c = cloud(tmp.path(), "http://localhost", "a", &ring);
        let data = png(1);
        assert!(c.set_project_icon(&[json!("other"), json!(KEY), json!(data)]).is_err());
        c.set_project_icon(&[json!("a"), json!(KEY), json!(data)]).unwrap();
        drop(c);
        let c = cloud(tmp.path(), "http://localhost", "a", &ring);
        assert_eq!(c.project_icons()["icons"][KEY], data);
        c.vault.delete("token");
        assert!(c.project_icons().is_null());
        assert!(c.set_project_icon(&[json!("a"), json!(KEY), Value::Null]).is_err());
        c.edit(|s| {
            s.reset_sync();
            s.account.as_mut().unwrap().id = "b".into();
        })
        .unwrap();
        c.vault.set("token", "b").unwrap();
        assert_eq!(c.project_icons()["icons"], json!({}));
        assert!(c.set_project_icon(&[json!("a"), json!(KEY), Value::Null]).is_err());
    }

    #[tokio::test]
    async fn two_devices_round_trip_encrypted_choices_and_a_reset_beats_stale_edits() {
        use std::sync::Mutex;
        let wire = Arc::new(Mutex::new(Value::Null));
        let received = wire.clone();
        let app = axum::Router::new().route(
            "/v1/sync/push",
            axum::routing::post(move |axum::Json(body): axum::Json<Value>| {
                let received = received.clone();
                async move {
                    let obj = &body["objects"][0];
                    let mut prev = lock(&received);
                    let status = if obj["revision"].as_u64().unwrap() > prev["revision"].as_u64().unwrap_or(0) {
                        *prev = obj.clone();
                        "ok"
                    } else {
                        "conflict"
                    };
                    axum::Json(json!({ "results": [{ "status": status }] }))
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let (d1, d2) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let ring = Keyring::generate();
        let a = cloud(d1.path(), &addr, "a", &ring);
        let b = cloud(d2.path(), &addr, "a", &ring);
        let data = png(2);
        a.set_project_icon(&[json!("a"), json!(KEY), json!(data)]).unwrap();
        assert!(!a.push_project_icons("a").await.unwrap());
        let first = lock(&wire).clone();
        assert_eq!(first["collection"], COLLECTION);
        assert!(!first.to_string().contains(KEY));
        assert!(!first.to_string().contains(&data));
        b.apply("other", &first).unwrap();
        assert!(b.project_icons()["icons"][KEY].is_null());
        b.apply("a", &first).unwrap();
        assert_eq!(b.project_icons()["icons"][KEY], data);
        a.set_project_icon(&[json!("a"), json!(KEY), Value::Null]).unwrap();
        assert!(!a.push_project_icons("a").await.unwrap());
        assert_eq!(lock(&wire)["revision"], 2);
        b.apply("a", &lock(&wire).clone()).unwrap();
        b.apply("a", &first).unwrap();
        assert_eq!(b.project_icons()["icons"], json!({}));
        assert!(!b.push_project_icons("a").await.unwrap());
    }
}
