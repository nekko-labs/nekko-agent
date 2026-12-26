//! Scoped cache accounting, not a filesystem quota or a sandbox.
//!
//! One manager per daemon-derived namespace. The daemon must authorize the namespace and
//! key, keep control files private from cache writers, and hold the lease until every
//! process using the payload has exited. Use a blocking worker for these filesystem calls.

pub(crate) mod disk;
#[cfg(test)]
mod tests;

use self::disk::{Dir, Identity};
use std::collections::{BTreeSet, HashMap};
use std::fs::{File, TryLockError};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime};

const LOCK: &str = "storage-v1.lock";
const VERSION: &str = "nekko-dependency-storage-v1\n";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Budget {
    pub max_bytes: u64,
    pub min_free_bytes: u64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Usage {
    pub logical_bytes: u64,
    pub allocated_bytes: u64,
    /// Sum of the greater of logical and allocated bytes for each measured slot.
    pub charged_bytes: u64,
}

impl Usage {
    fn add(&mut self, other: Self) {
        self.logical_bytes = self.logical_bytes.saturating_add(other.logical_bytes);
        self.allocated_bytes = self.allocated_bytes.saturating_add(other.allocated_bytes);
        self.charged_bytes = self.charged_bytes.saturating_add(other.charged_bytes);
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Status {
    pub budget: Budget,
    /// Measured idle bytes plus each active slot's baseline, not live writer bytes.
    pub usage: Usage,
    pub reserved_bytes: u64,
    pub idle_slots: usize,
    pub active_slots: usize,
    /// Interrupted or unverifiable slots. Nonzero means usage may be incomplete.
    pub unavailable_slots: usize,
}

#[derive(Clone, Copy, Debug)]
pub(crate) enum Cleanup {
    OverBudget,
    OlderThan(Duration),
    AllIdle,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Eviction {
    pub removed_slots: usize,
    /// Accounting charge removed, not necessarily physical space freed.
    pub removed_charge_bytes: u64,
}

#[derive(Debug)]
pub(crate) enum StorageError {
    InvalidKey,
    InvalidReservation,
    Missing,
    Busy,
    Unsafe,
    BudgetExceeded,
    VolumeReserve,
    Io(io::Error),
}

impl std::fmt::Display for StorageError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // Keep path, key, and volume details out of errors that can reach callers.
        f.write_str(match self {
            Self::InvalidKey => "invalid cache slot key",
            Self::InvalidReservation => "cache writes require a nonzero reservation",
            Self::Missing => "cache slot not found",
            Self::Busy => "cache storage or slot is busy",
            Self::Unsafe => "cache ownership or idleness could not be verified",
            Self::BudgetExceeded => "scoped cache budget would be exceeded",
            Self::VolumeReserve => "cache write cannot meet the disk reserve",
            Self::Io(_) => "cache storage I/O failed",
        })
    }
}

impl std::error::Error for StorageError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Io(e) => Some(e),
            _ => None,
        }
    }
}

impl From<io::Error> for StorageError {
    fn from(e: io::Error) -> Self {
        match e.raw_os_error() {
            Some(libc::ELOOP | libc::EXDEV) => Self::Unsafe,
            _ => Self::Io(e),
        }
    }
}

type Result<T> = std::result::Result<T, StorageError>;

#[derive(Clone)]
pub(crate) struct DependencyStorage(Arc<Store>);

struct Store {
    path: PathBuf,
    dir: Dir,
    lock: File,
    namespace_id: Identity,
    state: Mutex<State>,
    available_bytes: fn(&Dir) -> Result<u64>,
}

impl Drop for Store {
    fn drop(&mut self) {
        // A concurrent spawn can transiently inherit even a close-on-exec
        // descriptor between fork and exec. Release explicitly when the last
        // manager/lease drops instead of relying on the last descriptor close.
        let _ = self.lock.unlock();
    }
}

struct State {
    budget: Budget,
    active: HashMap<Key, Active>,
}

struct Active {
    record: Record,
    marker: File,
    usage: Usage,
    reservation: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
struct Key(String);

impl Key {
    fn new(key: &str) -> Result<Self> {
        if key.is_empty()
            || key.len() > 96
            || !key.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"-_".contains(&c))
        {
            return Err(StorageError::InvalidKey);
        }
        Ok(Self(key.into()))
    }

    fn owner(&self) -> String {
        format!("{}.owner", self.0)
    }

    fn marker(&self) -> String {
        format!("{}.active", self.0)
    }

    fn payload(&self) -> String {
        format!("{}.data", self.0)
    }
}

struct Record {
    file: File,
    payload: Dir,
    last_used: SystemTime,
}

struct Slot {
    key: Key,
    identity: Identity,
    last_used: SystemTime,
    usage: Usage,
}

struct Snapshot {
    status: Status,
    idle: Vec<Slot>,
}

/// Exclusive even for reads. Dropping it releases the slot, not its payload.
#[must_use = "hold the cache lease through the final user of the payload"]
pub(crate) struct Lease {
    storage: DependencyStorage,
    key: Option<Key>,
    path: PathBuf,
}

impl DependencyStorage {
    /// `namespace` is a dedicated absolute path under the trusted profile cache root.
    /// Its ancestors must already exist and must not contain links. An existing
    /// namespace is accepted only if this module initialized it. Never pass a
    /// workspace path or put package-manager data directly in this directory.
    pub(crate) fn open(namespace: &Path, budget: Budget) -> Result<Self> {
        let (parent, name) = disk::parent(namespace)?;
        let created = parent.create_dir_if_missing(&name)?;
        let dir = parent.open_dir(&name)?;
        dir.check_private()?;
        let namespace_id = Identity::read(&dir.0)?;
        let owner_tag = format!("{VERSION}{}", namespace_id.encode());
        let mut lock =
            if created { dir.create_control(LOCK)? } else { dir.open_control(LOCK)?.ok_or(StorageError::Unsafe)? };
        match lock.try_lock() {
            Ok(()) => {}
            Err(TryLockError::WouldBlock) => return Err(StorageError::Busy),
            Err(TryLockError::Error(e)) => return Err(e.into()),
        }
        if created {
            lock.write_all(owner_tag.as_bytes())?;
            lock.sync_all()?;
            dir.sync()?;
            parent.sync()?;
        } else if read_control(&lock)? != owner_tag {
            return Err(StorageError::Unsafe);
        }
        let storage = Self(Arc::new(Store {
            path: namespace.into(),
            dir,
            lock,
            namespace_id,
            state: Mutex::new(State { budget, active: HashMap::new() }),
            available_bytes: Dir::available_bytes,
        }));
        storage.0.check_binding()?;
        Ok(storage)
    }

    /// Changes future admissions and the trim target. Does not revoke active leases.
    pub(crate) fn set_budget(&self, budget: Budget) -> Result<()> {
        self.0.state()?.budget = budget;
        Ok(())
    }

    /// The persisted user setting is bound to this namespace, not a checkout.
    pub(crate) fn load_budget(&self, limit: u64) -> Result<()> {
        let mut state = self.0.state()?;
        self.0.check_binding()?;
        if let Some(bytes) = self.0.dir.read_file("budget-v1", 32)? {
            state.budget.max_bytes = std::str::from_utf8(&bytes)
                .ok()
                .and_then(|s| s.parse::<u64>().ok())
                .filter(|n| *n <= limit)
                .ok_or(StorageError::Unsafe)?;
        }
        Ok(())
    }

    pub(crate) fn save_budget(&self, max_bytes: u64) -> Result<()> {
        let mut state = self.0.state()?;
        self.0.check_binding()?;
        if let Some(existing) = self.0.dir.open_control("budget-v1")? {
            self.0.dir.check_control("budget-v1", &existing)?;
        }
        self.0.dir.write_atomic("budget-v1", max_bytes.to_string().as_bytes(), true)?;
        state.budget.max_bytes = max_bytes;
        Ok(())
    }

    pub(crate) fn status(&self) -> Result<Status> {
        let state = self.0.state()?;
        Ok(self.0.snapshot(&state)?.status)
    }

    /// Opens an existing safe, idle payload without allowing writes or evicting anything.
    pub(crate) fn lease_existing(&self, key: &str) -> Result<Lease> {
        let key = Key::new(key)?;
        let mut state = self.0.state()?;
        self.0.check_idle(&state, &key)?;
        let record = self.0.record(&key)?.ok_or(StorageError::Missing)?;
        let usage = record.payload.measure()?;
        self.activate(&mut state, key, record, usage, 0)
    }

    /// Reserves additional growth charged on top of the existing payload, creating
    /// the owned slot on a miss. May evict other idle slots in this namespace.
    /// The caller must bound the job's total growth by the reservation, including
    /// staging. Do not grant an unbounded external writer access to this payload.
    pub(crate) fn reserve_write(&self, key: &str, additional_bytes: u64) -> Result<Lease> {
        let key = Key::new(key)?;
        if additional_bytes == 0 {
            return Err(StorageError::InvalidReservation);
        }
        let mut state = self.0.state()?;
        self.0.check_idle(&state, &key)?;
        let existing = self.0.record(&key)?;
        if existing.is_none() && self.0.dir.exists(&key.payload())? {
            return Err(StorageError::Unsafe);
        }
        self.0.make_room(&state, &key, additional_bytes)?;
        let record = match existing {
            Some(record) => record,
            None => {
                let record = self.0.create_slot(&key)?;
                // A new directory itself may use allocated blocks.
                self.0.make_room(&state, &key, additional_bytes)?;
                record
            }
        };
        let usage = record.payload.measure()?;
        self.activate(&mut state, key, record, usage, additional_bytes)
    }

    pub(crate) fn evict_idle(&self, cleanup: Cleanup) -> Result<Eviction> {
        let state = self.0.state()?;
        let mut snapshot = self.0.snapshot(&state)?;
        let mut outcome = Eviction::default();
        let now = SystemTime::now();
        for slot in snapshot.idle.drain(..) {
            let eligible = match cleanup {
                Cleanup::AllIdle => true,
                Cleanup::OlderThan(age) => now.duration_since(slot.last_used).is_ok_and(|elapsed| elapsed >= age),
                Cleanup::OverBudget => exceeds(&snapshot.status, 0),
            };
            if eligible {
                self.0.evict(&slot)?;
                outcome.removed_slots += 1;
                outcome.removed_charge_bytes = outcome.removed_charge_bytes.saturating_add(slot.usage.charged_bytes);
                snapshot.status.usage.charged_bytes -= slot.usage.charged_bytes;
            }
        }
        Ok(outcome)
    }

    /// Discard an interrupted slot, never re-publish its potentially partial contents.
    /// Call only after the supervisor has proved no previous user or descendant
    /// of this payload remains. Without that proof, leave the slot unavailable.
    pub(crate) fn discard_interrupted(&self, key: &str) -> Result<()> {
        let key = Key::new(key)?;
        let state = self.0.state()?;
        self.0.check_binding()?;
        if state.active.contains_key(&key) {
            return Err(StorageError::Busy);
        }
        let dir = &self.0.dir;
        let marker = dir.open_control(&key.marker())?.ok_or(StorageError::Missing)?;
        if read_control(&marker)? != self.0.marker_tag(&key) {
            return Err(StorageError::Unsafe);
        }
        if let Some(file) = dir.open_control(&key.owner())? {
            if dir.exists(&key.payload())? {
                let record = self.0.record(&key)?.ok_or(StorageError::Unsafe)?;
                record.payload.remove_owned(dir, &key.payload())?;
            }
            dir.remove_control(&key.owner(), &file)?;
            dir.sync()?;
        } else if dir.exists(&key.payload())? {
            return Err(StorageError::Unsafe);
        }
        dir.remove_control(&key.marker(), &marker)?;
        dir.sync()
    }

    fn activate(&self, state: &mut State, key: Key, record: Record, usage: Usage, reservation: u64) -> Result<Lease> {
        self.0.check_binding()?;
        self.0.check_record(&key, &record)?;
        let marker = self.0.mark_active(&key)?;
        let path = self.0.path.join(key.payload());
        state.active.insert(key.clone(), Active { record, marker, usage, reservation });
        Ok(Lease { storage: self.clone(), key: Some(key), path })
    }
}

impl Lease {
    /// Revalidates the path before the caller passes it to a cooperating worker.
    pub(crate) fn path(&self) -> Result<&Path> {
        let storage = &self.storage.0;
        let state = storage.state()?;
        let key = self.key.as_ref().ok_or(StorageError::Unsafe)?;
        let active = state.active.get(key).ok_or(StorageError::Unsafe)?;
        storage.check_binding()?;
        storage.check_record(key, &active.record)?;
        storage.dir.check_control(&key.marker(), &active.marker)?;
        Ok(&self.path)
    }

    /// Release after all users have stopped. Drop is a best-effort backstop.
    pub(crate) fn finish(mut self) -> Result<()> {
        self.release(false)
    }

    /// Release the in-memory lease but leave the persistent marker, e.g. when
    /// a cancelled writer may have left data unsuitable for reuse.
    pub(crate) fn invalidate(mut self) -> Result<()> {
        self.release(true)
    }

    fn release(&mut self, interrupted: bool) -> Result<()> {
        let Some(key) = self.key.take() else { return Ok(()) };
        let storage = &self.storage.0;
        let mut state = storage.state()?;
        let active = state.active.remove(&key).ok_or(StorageError::Unsafe)?;
        storage.check_binding()?;
        storage.check_record(&key, &active.record)?;
        storage.dir.check_control(&key.marker(), &active.marker)?;
        if interrupted {
            return Ok(());
        }
        active.record.file.set_modified(SystemTime::now())?;
        active.record.file.sync_all()?;
        storage.dir.remove_control(&key.marker(), &active.marker)?;
        storage.dir.sync()
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        // Keep the persistent marker if release cannot safely be completed.
        let _ = self.release(false);
    }
}

impl Store {
    fn state(&self) -> Result<MutexGuard<'_, State>> {
        self.state.lock().map_err(|_| StorageError::Unsafe)
    }

    fn check_binding(&self) -> Result<()> {
        let (parent, name) = disk::parent(&self.path)?;
        parent.check_dir(&name, &self.dir)?;
        self.dir.check_private()?;
        self.dir.check_control(LOCK, &self.lock)
    }

    fn check_idle(&self, state: &State, key: &Key) -> Result<()> {
        self.check_binding()?;
        if state.active.contains_key(key) {
            return Err(StorageError::Busy);
        }
        if self.dir.exists(&key.marker())? {
            return Err(StorageError::Unsafe);
        }
        Ok(())
    }

    fn check_record(&self, key: &Key, record: &Record) -> Result<()> {
        self.dir.check_control(&key.owner(), &record.file)?;
        self.dir.check_payload(&key.payload(), &record.payload)
    }

    fn record(&self, key: &Key) -> Result<Option<Record>> {
        let Some(file) = self.dir.open_control(&key.owner())? else { return Ok(None) };
        let payload = self.dir.open_payload(&key.payload())?;
        payload.check_private()?;
        if read_control(&file)? != self.owner_tag(key, &Identity::read(&payload.0)?) {
            return Err(StorageError::Unsafe);
        }
        let last_used = file.metadata()?.modified()?;
        Ok(Some(Record { file, payload, last_used }))
    }

    fn create_slot(&self, key: &Key) -> Result<Record> {
        self.check_binding()?;
        self.dir.create_dir(&key.payload())?;
        let payload = self.dir.open_payload(&key.payload())?;
        payload.check_private()?;
        let identity = Identity::read(&payload.0)?;
        let mut file = self.dir.create_control(&key.owner())?;
        file.write_all(self.owner_tag(key, &identity).as_bytes())?;
        file.sync_all()?;
        self.dir.sync()?;
        let last_used = file.metadata()?.modified()?;
        Ok(Record { file, payload, last_used })
    }

    fn owner_tag(&self, key: &Key, payload: &Identity) -> String {
        format!("{}\n{}{}", key.0, self.namespace_id.encode(), payload.encode())
    }

    fn marker_tag(&self, key: &Key) -> String {
        format!("{}\n{}", key.0, self.namespace_id.encode())
    }

    fn mark_active(&self, key: &Key) -> Result<File> {
        let mut marker = self.dir.create_control(&key.marker())?;
        marker.write_all(self.marker_tag(key).as_bytes())?;
        marker.sync_all()?;
        self.dir.sync()?;
        Ok(marker)
    }

    fn snapshot(&self, state: &State) -> Result<Snapshot> {
        self.check_binding()?;
        let mut status = Status {
            budget: state.budget,
            usage: Usage::default(),
            reserved_bytes: 0,
            idle_slots: 0,
            active_slots: state.active.len(),
            unavailable_slots: 0,
        };
        for (key, active) in &state.active {
            if self
                .check_record(key, &active.record)
                .and_then(|_| self.dir.check_control(&key.marker(), &active.marker))
                .is_err()
            {
                status.unavailable_slots += 1;
            }
            status.usage.add(active.usage);
            status.reserved_bytes = status.reserved_bytes.saturating_add(active.reservation);
        }
        let mut keys = BTreeSet::new();
        for name in self.dir.names()? {
            if let Some(key) = name
                .to_str()
                .ok()
                .and_then(|name| name.strip_suffix(".owner").or_else(|| name.strip_suffix(".active")))
                .and_then(|key| Key::new(key).ok())
            {
                keys.insert(key);
            }
        }
        let mut idle = Vec::new();
        for key in keys {
            if state.active.contains_key(&key) {
                continue;
            }
            let inspected = (|| {
                if self.dir.exists(&key.marker())? {
                    return Err(StorageError::Unsafe);
                }
                let record = self.record(&key)?.ok_or(StorageError::Unsafe)?;
                let usage = record.payload.measure()?;
                let identity = Identity::read(&record.payload.0)?;
                Ok::<_, StorageError>(Slot { key, identity, last_used: record.last_used, usage })
            })();
            match inspected {
                Ok(slot) => {
                    status.usage.add(slot.usage);
                    idle.push(slot);
                }
                Err(_) => status.unavailable_slots += 1,
            }
        }
        idle.sort_by(|a, b| (&a.last_used, &a.key).cmp(&(&b.last_used, &b.key)));
        status.idle_slots = idle.len();
        self.check_binding()?;
        Ok(Snapshot { status, idle })
    }

    fn make_room(&self, state: &State, protected: &Key, additional: u64) -> Result<()> {
        if additional > state.budget.max_bytes {
            return Err(StorageError::BudgetExceeded);
        }
        let Snapshot { mut status, idle } = self.snapshot(state)?;
        if status.unavailable_slots != 0 {
            return Err(StorageError::Unsafe);
        }
        let reclaimable = idle
            .iter()
            .filter(|s| &s.key != protected)
            .fold(0u64, |bytes, s| bytes.saturating_add(s.usage.charged_bytes));
        let needed =
            u128::from(status.usage.charged_bytes) + u128::from(status.reserved_bytes) + u128::from(additional);
        if needed > u128::from(status.budget.max_bytes) + u128::from(reclaimable) {
            return Err(StorageError::BudgetExceeded);
        }
        let free_needed =
            u128::from(state.budget.min_free_bytes) + u128::from(status.reserved_bytes) + u128::from(additional);
        if free_needed > u128::from(u64::MAX) {
            return Err(StorageError::VolumeReserve);
        }
        let fits_volume = || Ok::<_, StorageError>(u128::from((self.available_bytes)(&self.dir)?) >= free_needed);
        let mut available = fits_volume()?;
        for slot in idle.iter().filter(|s| &s.key != protected) {
            if !exceeds(&status, additional) && available {
                break;
            }
            self.evict(slot)?;
            status.usage.charged_bytes -= slot.usage.charged_bytes;
            available = fits_volume()?;
        }
        if exceeds(&status, additional) {
            Err(StorageError::BudgetExceeded)
        } else if !available {
            Err(StorageError::VolumeReserve)
        } else {
            Ok(())
        }
    }

    fn evict(&self, slot: &Slot) -> Result<()> {
        self.check_binding()?;
        let record = self.record(&slot.key)?.ok_or(StorageError::Unsafe)?;
        if Identity::read(&record.payload.0)? != slot.identity || record.last_used != slot.last_used {
            return Err(StorageError::Unsafe);
        }
        self.check_record(&slot.key, &record)?;
        // This survives an interrupted removal, so partial results are never leased.
        let marker = self.mark_active(&slot.key)?;
        record.payload.remove_owned(&self.dir, &slot.key.payload())?;
        self.dir.remove_control(&slot.key.owner(), &record.file)?;
        self.dir.sync()?;
        self.dir.remove_control(&slot.key.marker(), &marker)?;
        self.dir.sync()
    }
}

fn exceeds(status: &Status, additional: u64) -> bool {
    u128::from(status.usage.charged_bytes) + u128::from(status.reserved_bytes) + u128::from(additional)
        > u128::from(status.budget.max_bytes)
}

fn read_control(file: &File) -> Result<String> {
    let mut value = String::new();
    file.take(256).read_to_string(&mut value)?;
    Ok(value)
}
