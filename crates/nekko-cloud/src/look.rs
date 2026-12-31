//! One look per profile, on every device signed in to its account: its name,
//! colour and icon (spec/platform/profiles.md, "One profile everywhere").
//!
//! It is part of the account's profile (`GET`/`PUT /v1/account/profile`), not
//! of encrypted sync, so it reaches every plan and a device that has not been
//! approved yet, as the setup answers do (decision 0173).
//!
//! The account says how many times the look changed (`lookRev`, with every
//! account read), so the look itself, which may hold a picture, is read only
//! when that moved. The newest change wins. A device that signs in takes the
//! account's look; the first one to have a look of its own gives it.

use super::{Cloud, e, lock, records};
use serde_json::{Value, json};
use std::sync::Arc;

const PATH: &str = "/v1/account/profile";

/// The profile on this device this account belongs to.
pub trait Store: Send + Sync {
    /// `{ name, color, icon }`, or None while nobody has chosen any of them.
    fn get(&self) -> Option<Value>;
    /// Takes the account's look, if this device's is still `expected`; false
    /// when it changed meanwhile, or the look is not one this version can keep.
    fn compare_set(&self, expected: Option<&Value>, next: &Value) -> Result<bool, String>;
}

fn digest(look: &Value) -> String {
    records::digest(&serde_json::to_vec(look).unwrap_or_default())
}

#[derive(Debug, PartialEq, Eq)]
enum Step {
    Nothing,
    Read,
    Send,
}

/// `seen`: the account's number and this device's digest when they last
/// agreed. `rev`: the account's number now. `local`: this device's digest.
fn decide(seen: Option<&(u64, String)>, rev: u64, local: Option<&String>) -> Step {
    match (seen, local) {
        // Changed here since: this is the newest change.
        (Some((_, was)), Some(now)) if was != now => Step::Send,
        (Some((at, _)), Some(_)) if *at == rev => Step::Nothing,
        _ if rev > 0 => Step::Read,
        (_, Some(_)) => Step::Send,
        _ => Step::Nothing,
    }
}

impl Cloud {
    pub fn attach_look(&self, store: Arc<dyn Store>) {
        let _ = self.look.set(store);
    }

    /// Whether this device's look is one the account has not been given.
    pub(crate) fn look_waits(&self) -> bool {
        let Some(local) = self.look.get().and_then(|s| s.get()) else { return false };
        lock(&self.state).look.as_ref().is_some_and(|(_, was)| *was != digest(&local))
    }

    /// Brings the account's look and this device's together. `rev` is None
    /// from a Nekko Cloud that does not keep looks yet: nothing happens.
    pub(crate) async fn sync_look(&self, token: &str, rev: Option<u64>) -> Result<(), String> {
        let (Some(store), Some(rev)) = (self.look.get(), rev) else { return Ok(()) };
        let _one = self.look_run.lock().await;
        let local = store.get();
        let step = {
            let s = lock(&self.state);
            decide(s.look.as_ref(), rev, local.as_ref().map(digest).as_ref())
        };
        match step {
            Step::Nothing => {}
            Step::Read => {
                let profile = self.api.get(token, PATH).await.map_err(e)?;
                let (Some(rev), Some(look)) = (profile["lookRev"].as_u64(), profile.get("look")) else { return Ok(()) };
                if self.token().as_deref() == Ok(token) && store.compare_set(local.as_ref(), look)? {
                    // What was kept, which is what the next comparison reads.
                    let kept = store.get().as_ref().map(digest).unwrap_or_default();
                    self.edit(|s| s.look = Some((rev, kept)))?;
                    lock(&self.live).prefs_version += 1;
                }
            }
            Step::Send => {
                let Some(look) = local else { return Ok(()) };
                let body = json!({ "look": look });
                let profile = self.api.send(token, reqwest::Method::PUT, PATH, Some(body)).await.map_err(e)?;
                if let Some(rev) = profile["lookRev"].as_u64()
                    && self.token().as_deref() == Ok(token)
                {
                    self.edit(|s| s.look = Some((rev, digest(&look))))?;
                    // The account's other computers read the account again now.
                    self.relay.nudge("settings");
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
#[path = "look_tests.rs"]
mod tests;
