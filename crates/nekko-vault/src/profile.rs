//! A vault namespace per profile (spec/platform/profiles.md): each profile's
//! model accounts, API keys, connector and MCP tokens and Nekko Cloud tokens
//! stay apart inside the same keystore the data folder already uses.
//!
//! A profile's items are named `<profile>.<name>`. Not a keystore service or
//! Keychain item per profile: on macOS each new item is one more consent
//! dialog (decision 0051), so every profile shares the data folder's one item.
//!
//! The naming rule that keeps namespaces apart: a profile id is `p_`
//! followed by letters, digits, `_` or `-` (`p_` + 12 hex, or `p_personal`),
//! never a `.`, so `"<profile>."` is a prefix no other profile's names share.
//! Names from before profiles (`token`, `tokens`, `device-key`,
//! `keyring:<n>`, `providers.<id>.apiKey`, a computer's hex id, ...) never
//! start with `p_`, so none is taken for a profile's item. A new un-prefixed
//! name must not start with `p_` either.

use crate::Vault;
use std::collections::HashSet;
use std::sync::{Arc, Mutex};

/// Whether `id` can name a profile's namespace (see the module docs).
pub fn is_profile_id(id: &str) -> bool {
    id.strip_prefix("p_")
        .is_some_and(|rest| !rest.is_empty() && rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'))
}

fn namespace(profile: &str) -> Result<String, String> {
    if is_profile_id(profile) { Ok(format!("{profile}.")) } else { Err(format!("not a profile id: {profile:?}")) }
}

/// One profile's view of a vault: every name is read and written as
/// `<profile>.<name>`, so two profiles over one inner vault never see each
/// other's items, nor the items from before profiles.
///
/// The profile that inherits everything stored before profiles existed (the
/// one the migration made, never "whichever is first now") adopts those
/// legacy un-prefixed items lazily: a name it does not have yet is read under
/// its old name, written under the new one, read back, and only then is the
/// old item removed (decision 0051's order). A failure at any step leaves the
/// old item where it was and still returns its value. Its own changes and
/// deletions also remove the old item, so a deleted secret cannot come back
/// from it.
///
/// Build one per (inner vault, profile) and share it: its lock orders an
/// adoption against that profile's own changes. Profiles over a
/// [`FileVault`](crate::FileVault) must share one inner instance (its lock
/// guards the file).
pub struct ProfileVault {
    inner: Arc<dyn Vault>,
    profile: String,
    namespace: String,
    adopt_legacy: bool,
    /// Names whose legacy item is known to be gone, held while adopting or changing.
    settled: Mutex<HashSet<String>>,
}

impl ProfileVault {
    /// `profile`'s namespace in `inner`; `adopt_legacy` for the profile that
    /// inherits the items from before profiles. Errors when `profile` is not
    /// a profile id.
    pub fn new(inner: Arc<dyn Vault>, profile: &str, adopt_legacy: bool) -> Result<Self, String> {
        Ok(ProfileVault {
            namespace: namespace(profile)?,
            inner,
            profile: profile.to_string(),
            adopt_legacy,
            settled: Mutex::new(HashSet::new()),
        })
    }

    pub fn profile(&self) -> &str {
        &self.profile
    }

    fn key(&self, name: &str) -> String {
        format!("{}{name}", self.namespace)
    }

    /// Remove `name`'s legacy item, if this profile adopts them and it has one.
    fn drop_legacy(&self, settled: &mut HashSet<String>, name: &str) {
        if !self.adopt_legacy || settled.contains(name) {
            return;
        }
        if self.inner.get(name).is_some() {
            self.inner.delete(name);
        }
        settled.insert(name.to_string());
    }

    /// Move `name`'s legacy item into the namespace, returning its value.
    fn adopt(&self, name: &str) -> Option<String> {
        let mut settled = self.settled.lock().unwrap_or_else(|e| e.into_inner());
        let key = self.key(name);
        // Adopted or written by another caller while this one waited.
        if let Some(value) = self.inner.get(&key) {
            return Some(value);
        }
        if settled.contains(name) {
            return None;
        }
        let Some(old) = self.inner.get(name) else {
            settled.insert(name.to_string());
            return None;
        };
        let copied = self.inner.set(&key, &old).is_ok() && self.inner.get(&key).as_deref() == Some(old.as_str());
        if copied {
            // Only now is the namespace's copy known good.
            self.inner.delete(name);
            settled.insert(name.to_string());
        } else {
            // Leave no half-written copy to shadow the old item next time.
            self.inner.delete(&key);
        }
        Some(old)
    }
}

impl Vault for ProfileVault {
    fn get(&self, name: &str) -> Option<String> {
        if let Some(value) = self.inner.get(&self.key(name)) {
            return Some(value);
        }
        if self.adopt_legacy { self.adopt(name) } else { None }
    }

    fn set(&self, name: &str, value: &str) -> Result<(), String> {
        let mut settled = self.settled.lock().unwrap_or_else(|e| e.into_inner());
        self.inner.set(&self.key(name), value)?;
        self.drop_legacy(&mut settled, name);
        Ok(())
    }

    fn delete(&self, name: &str) {
        let mut settled = self.settled.lock().unwrap_or_else(|e| e.into_inner());
        self.inner.delete(&self.key(name));
        self.drop_legacy(&mut settled, name);
    }

    fn kind(&self) -> &'static str {
        self.inner.kind()
    }

    /// The names in this profile's namespace (without the prefix). Legacy
    /// items not adopted yet are not listed.
    fn names(&self, prefix: &str) -> Result<Vec<String>, String> {
        let names = self.inner.names(&self.key(prefix))?;
        Ok(names.into_iter().filter_map(|n| n.strip_prefix(&self.namespace).map(str::to_string)).collect())
    }

    fn delete_all(&self, names: &[String]) {
        let mut settled = self.settled.lock().unwrap_or_else(|e| e.into_inner());
        self.inner.delete_all(&names.iter().map(|n| self.key(n)).collect::<Vec<_>>());
        for name in names {
            self.drop_legacy(&mut settled, name);
        }
    }
}

/// Remove every item in `profile`'s namespace of `inner` (long values'
/// pieces included), for a deleted profile, and return how many there were.
/// Other profiles' items and the legacy items from before profiles stay.
/// Errors when `inner` cannot list its items or some are still there after.
/// Call it for each of the data folder's vaults (settings, tokens, cloud,
/// computers, runner).
pub fn delete_profile_namespace(inner: &dyn Vault, profile: &str) -> Result<usize, String> {
    let prefix = namespace(profile)?;
    let names = inner.names(&prefix)?;
    inner.delete_all(&names);
    let left = inner.names(&prefix)?;
    if left.is_empty() {
        Ok(names.len())
    } else {
        Err(format!("could not remove {} of the profile's saved keys from {}", left.len(), inner.kind()))
    }
}

#[cfg(test)]
#[path = "profile_tests.rs"]
mod tests;
