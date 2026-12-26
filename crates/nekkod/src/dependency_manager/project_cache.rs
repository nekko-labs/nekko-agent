//! Bounded sharing of content-addressed npm inputs, never npm homes or installs.
//! Shells (including descendants) only see their own independent copies.

use super::{Checkout, digest, git, s, safe_dir, text};
use crate::dependency_storage::{Budget, Cleanup, DependencyStorage, StorageError, disk::Dir};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sha2::{Digest, Sha512};
use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const FORMAT: &str = "npm-content-v2-public-offline-v1";
const REGISTRY: &str = "https://registry.npmjs.org/";
const MAX_BYTES: u64 = 32 * 1024 * 1024;
const MAX_ARTIFACTS: usize = 1024;
const MAX_INPUT: u64 = 2 * 1024 * 1024;
const DEFAULT_BUDGET: u64 = 512 * 1024 * 1024;
const VOLUME_RESERVE: u64 = 256 * 1024 * 1024;
const JS_MAX_INTEGER: u64 = (1 << 53) - 1;
const STORAGE_UNAVAILABLE: &str = "Scoped dependency cache storage is unavailable.";

type Result<T> = std::result::Result<T, StorageError>;

#[derive(Default)]
pub(super) struct Stores(Mutex<HashMap<PathBuf, DependencyStorage>>);

impl Stores {
    fn open(&self, checkout: &Checkout) -> Result<DependencyStorage> {
        let base = checkout.profile.join("dependency-cache");
        let version = base.join("v1");
        let shared = version.join("owned");
        for dir in [&base, &version, &shared] {
            safe_dir(dir).map_err(|_| StorageError::Unsafe)?;
        }
        // Opted-out worktrees cannot even query an opted-in project's storage.
        let scope = if checkout.project_reuse { &checkout.project } else { &checkout.key };
        let namespace = shared.join(digest(&json!([FORMAT, checkout.principal, checkout.profile, scope])));
        let mut stores = self.0.lock().map_err(|_| StorageError::Unsafe)?;
        if let Some(store) = stores.get(&namespace) {
            return Ok(store.clone());
        }
        let store =
            DependencyStorage::open(&namespace, Budget { max_bytes: DEFAULT_BUDGET, min_free_bytes: VOLUME_RESERVE })?;
        store.load_budget(JS_MAX_INTEGER)?;
        stores.insert(namespace, store.clone());
        Ok(store)
    }

    pub(super) fn action(&self, checkout: &Checkout, input: &Value) -> std::result::Result<Value, String> {
        let action = StorageAction::parse(input)?;
        let store = self.open(checkout).map_err(|_| STORAGE_UNAVAILABLE)?;
        action.apply(&store).map_err(|_| STORAGE_UNAVAILABLE.into())
    }
}

enum StorageAction {
    Status,
    ClearIdle,
    SetBudget(u64),
}

impl StorageAction {
    fn parse(input: &Value) -> std::result::Result<Self, String> {
        if input.as_object().is_none_or(|fields| {
            fields
                .keys()
                .any(|key| !matches!(key.as_str(), "action" | "sessionId" | "workspaceId" | "confirm" | "maxBytes"))
        }) {
            return Err("Invalid scoped dependency storage request.".into());
        }
        let confirmed = input.get("confirm") == Some(&Value::Bool(true));
        match s(input, "action") {
            "storage" => Ok(Self::Status),
            "clearIdle" if confirmed => Ok(Self::ClearIdle),
            "setBudget" if confirmed => input["maxBytes"]
                .as_u64()
                .filter(|n| *n <= JS_MAX_INTEGER)
                .map(Self::SetBudget)
                .ok_or_else(|| "Choose a nonnegative whole number of bytes for the cache budget.".into()),
            _ => Err("Confirm the scoped dependency storage change first.".into()),
        }
    }

    fn apply(self, store: &DependencyStorage) -> Result<Value> {
        match self {
            Self::Status => {}
            Self::ClearIdle => {
                store.evict_idle(Cleanup::AllIdle)?;
            }
            Self::SetBudget(bytes) => {
                store.save_budget(bytes)?;
                store.evict_idle(Cleanup::OverBudget)?;
            }
        }
        let status = store.status()?;
        if status.unavailable_slots != 0 {
            return Err(StorageError::Unsafe);
        }
        Ok(json!({"logicalBytes": status.usage.logical_bytes, "maxBytes": status.budget.max_bytes}))
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Input {
    key: String,
    sha512: BTreeSet<String>,
}

impl Input {
    pub(super) fn key(&self) -> &str {
        &self.key
    }

    /// The only trusted ref for this slice is the saved source's checked-out
    /// branch tip. Do not use stacked, detached, dirty or changed inputs.
    pub(super) fn resolve(checkout: &Checkout, cwd: &Path) -> Option<Self> {
        if !checkout.project_reuse || checkout.stacked || cwd != checkout.root || checkout.cwd != checkout.root {
            return None;
        }
        let root = Dir::open(&checkout.root).ok()?;
        for ancestor in cwd.ancestors() {
            if super::stat(&ancestor.join(".npmrc")).ok()?.is_some() {
                return None;
            }
        }
        if super::stat(&cwd.join("npm-shrinkwrap.json")).ok()?.is_some() {
            return None;
        }
        let manifest = root.read_file("package.json", MAX_INPUT).ok()??;
        let lock = root.read_file("package-lock.json", MAX_INPUT).ok()??;
        let sha512 = artifacts(&manifest, &lock)?;
        let read = |path: &Path, args: &[&str]| {
            let mut invocation = vec!["--no-replace-objects", "--no-optional-locks", "-c", "protocol.allow=never"];
            invocation.extend_from_slice(args);
            git(path, &invocation).ok()
        };
        let base_branch = read(&checkout.source, &["symbolic-ref", "HEAD"])?;
        if !base_branch.starts_with("refs/heads/") {
            return None;
        }
        let branch = read(&checkout.root, &["symbolic-ref", "HEAD"])?;
        if branch != checkout.branch || !branch.starts_with("refs/heads/") {
            return None;
        }
        let head = read(&checkout.root, &["rev-parse", "HEAD"])?;
        if head != read(&checkout.source, &["rev-parse", "HEAD"])?
            || !read(
                &checkout.root,
                &["status", "--porcelain=v1", "--untracked-files=normal", "--ignore-submodules=none"],
            )?
            .is_empty()
        {
            return None;
        }
        let matches_blob = |name: &str, actual: &[u8]| {
            // Compare the actual inputs to committed blobs, even if Git's index
            // marks a path assume-unchanged. Never trust ignored manifests.
            let spec = format!("{head}:{name}");
            let len = read(&checkout.root, &["cat-file", "-s", &spec])?.parse::<u64>().ok()?;
            if len > MAX_INPUT {
                return None;
            }
            let blob = read(&checkout.root, &["cat-file", "blob", &spec])?;
            (std::str::from_utf8(actual).ok()?.trim() == blob.trim()).then_some(())
        };
        matches_blob("package.json", &manifest)?;
        matches_blob("package-lock.json", &lock)?;
        let key = digest(&json!([
            FORMAT,
            checkout.principal,
            text(&checkout.profile).ok()?,
            "repository-group",
            checkout.project,
            checkout.repo,
            base_branch,
            head,
            REGISTRY,
            format!("{:x}", Sha512::digest(&manifest)),
            format!("{:x}", Sha512::digest(&lock)),
        ]));
        Some(Self { key, sha512 })
    }

    /// The lease is held through the copy, never passed to a child. Ignore
    /// damaged/missing inputs and preserve the existing offline miss path.
    pub(super) fn import(&self, stores: &Stores, checkout: &Checkout, npm: &Path) -> Result<()> {
        let store = stores.open(checkout)?;
        let lease = store.lease_existing(&self.key)?;
        let payload = Dir::open(lease.path()?)?;
        let npm = Dir::open(npm)?;
        let data = self.collect(|hash, limit| payload.read_file(hash, limit))?;
        let charge = charge(&data);
        if npm.available_bytes()? < VOLUME_RESERVE.saturating_add(charge) {
            return Err(StorageError::VolumeReserve);
        }
        for (hash, bytes) in data {
            let dir = cache_bucket(&npm, &hash, true)?;
            let name = &hash[4..];
            if dir.read_file(name, MAX_BYTES)?.is_none() {
                dir.write_atomic(name, &bytes, false)?;
            }
        }
        lease.finish()
    }

    pub(super) fn publish(
        &self,
        stores: &Stores,
        checkout: &Checkout,
        npm: &Path,
        still_allowed: impl FnOnce() -> bool,
    ) -> Result<()> {
        let store = stores.open(checkout)?;
        match store.lease_existing(&self.key) {
            Ok(lease) => return lease.finish(),
            Err(StorageError::Missing) => {}
            Err(e) => return Err(e),
        }
        let npm = Dir::open(npm)?;
        let data = self.collect(|hash, limit| cache_bucket(&npm, hash, false)?.read_file(&hash[4..], limit))?;
        if !still_allowed() {
            return Err(StorageError::Unsafe);
        }
        let lease = store.reserve_write(&self.key, charge(&data))?;
        let result = (|| {
            let payload = Dir::open(lease.path()?)?;
            for (hash, bytes) in data {
                payload.write_atomic(&hash, &bytes, false)?;
            }
            Ok(())
        })();
        if let Err(e) = result {
            // This daemon was the only writer, so it can discard the partial slot.
            lease.invalidate()?;
            let _ = store.discard_interrupted(&self.key);
            return Err(e);
        }
        lease.finish()
    }

    fn collect(&self, mut read: impl FnMut(&str, u64) -> Result<Option<Vec<u8>>>) -> Result<Vec<(String, Vec<u8>)>> {
        let mut remaining = MAX_BYTES;
        let mut data = Vec::new();
        for hash in &self.sha512 {
            let bytes = read(hash, remaining)?.ok_or(StorageError::Missing)?;
            if bytes.is_empty() || format!("{:x}", Sha512::digest(&bytes)) != *hash {
                return Err(StorageError::Unsafe);
            }
            remaining -= bytes.len() as u64;
            data.push((hash.clone(), bytes));
        }
        Ok(data)
    }
}

fn charge(data: &[(String, Vec<u8>)]) -> u64 {
    // Includes conservative filesystem allocation rounding and directory overhead.
    data.iter().map(|(_, bytes)| bytes.len() as u64 + 64 * 1024).sum::<u64>() + 64 * 1024
}

fn cache_bucket(npm: &Dir, hash: &str, create: bool) -> Result<Dir> {
    npm.child("_cacache", create)?
        .child("content-v2", create)?
        .child("sha512", create)?
        .child(&hash[..2], create)?
        .child(&hash[2..4], create)
}

fn artifacts(manifest: &[u8], lock: &[u8]) -> Option<BTreeSet<String>> {
    let manifest: Value = serde_json::from_slice(manifest).ok()?;
    let lock: Value = serde_json::from_slice(lock).ok()?;
    for manifest in [&manifest, lock.get("packages")?.get("")?] {
        let fields = manifest.as_object()?;
        if ["workspaces", "overrides", "bundleDependencies", "bundledDependencies"]
            .iter()
            .any(|k| fields.contains_key(*k))
        {
            return None;
        }
        if fields.get("packageManager").is_some_and(|pm| pm.as_str().is_none_or(|v| !v.starts_with("npm@"))) {
            return None;
        }
    }
    if lock["lockfileVersion"].as_u64()? != 3 {
        return None;
    }
    let nodes = lock["packages"].as_object()?;
    if !(2..=MAX_ARTIFACTS + 1).contains(&nodes.len()) {
        return None;
    }
    let mut hashes = BTreeSet::new();
    for (path, node) in nodes {
        if path.is_empty() {
            continue;
        }
        if !path.starts_with("node_modules/") || node.get("link").is_some() || node.get("inBundle").is_some() {
            return None;
        }
        let resolved = node["resolved"].as_str()?.strip_prefix(REGISTRY)?;
        let (name, tarball) = resolved.split_once("/-/")?;
        if !name.split('/').all(registry_component) || !registry_component(tarball) || !tarball.ends_with(".tgz") {
            return None;
        }
        let digest = STANDARD.decode(node["integrity"].as_str()?.strip_prefix("sha512-")?).ok()?;
        if digest.len() != 64 {
            return None;
        }
        hashes.insert(digest.iter().map(|b| format!("{b:02x}")).collect());
    }
    Some(hashes)
}

fn registry_component(s: &str) -> bool {
    !s.is_empty() && !matches!(s, "." | "..") && s.bytes().all(|c| c.is_ascii_alphanumeric() || b"@._+-".contains(&c))
}

#[cfg(test)]
mod tests;
