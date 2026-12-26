//! Saved VMs (decision 0193): a VM that was booted, warmed up and written to disk before it ever
//! had a job, for every macOS job to start from a copy of. One folder each under `saved/`, named
//! after everything it depends on, so one that no longer fits is simply not found.

use super::vm::READY_TO_SAVE;
use serde::Serialize;
use sha2::Digest as _;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Booting, warming up, going quiet and saving, all together, without the time it was paused.
pub const MAKE_LIMIT: Duration = Duration::from_secs(40 * 60);
/// After one was stopped for something else (a job, tight memory), doubling each time.
const RETRY_AFTER: Duration = Duration::from_secs(10 * 60);
const RETRY_MAX: Duration = Duration::from_secs(4 * 3600);
/// Failures to make one or to start from it before Nekko leaves it be until it restarts.
const MAX_FAILURES: u32 = 2;
/// A restored VM has nothing left to boot, so its runner is online long before a cold one's.
pub const ONLINE_WITHIN: Duration = Duration::from_secs(180);

/// In a saved VM's folder, and in the folder of the VM being made into one.
pub const BUNDLE: &str = "bundle";
pub const MEMORY: &str = "memory";

#[derive(Debug, Default)]
struct Tries {
    failures: u32,
    stops: u32,
    next_at: f64,
    why: Vec<String>,
}

/// Why there is no saved VM, and when one is made next.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedWait {
    /// `Reason` names, or the supervisor's own (`job`, `imageBuild`, `slept`, `screenLocked`, `failed`).
    pub why: Vec<String>,
    /// Unix seconds; `None` when it is not tried again until Nekko restarts.
    pub retry_at: Option<u64>,
}

pub struct SavedVms {
    dir: PathBuf,
    tries: HashMap<String, Tries>,
}

impl SavedVms {
    pub fn new(runners_dir: &Path) -> Self {
        Self { dir: runners_dir.join("saved"), tries: HashMap::new() }
    }

    /// The folder name for this image at this size; `None` when the image has no disk.
    /// `driver` is [`super::vm::Vm::save_key`].
    pub fn name(image: &Path, cpus: u8, memory_mb: u32, driver: &str) -> Option<String> {
        let disk = std::fs::metadata(image.join("disk.img")).ok()?;
        let changed = disk.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_nanos();
        let all = format!("{}\n{changed}\n{}\n{driver}", image.display(), disk.len());
        let hash = format!("{:x}", sha2::Sha256::digest(all));
        Some(format!("{cpus}-{memory_mb}-{}", &hash[..16]))
    }

    pub fn find(&self, name: &str) -> Option<PathBuf> {
        Some(self.dir.join(name)).filter(|d| d.is_dir())
    }

    pub fn may_make(&self, name: &str, now: f64) -> bool {
        self.find(name).is_none() && self.tries.get(name).is_none_or(|t| t.failures < MAX_FAILURES && now >= t.next_at)
    }

    /// Keeps the VM whose folder is `vm`. Its bundle and memory only work together, so they are
    /// put side by side first and appear under `saved/` in one rename.
    pub fn keep(&mut self, vm: &Path, name: &str) -> std::io::Result<()> {
        let both = vm.join("saved");
        std::fs::create_dir(&both)?;
        for part in [BUNDLE, MEMORY] {
            std::fs::rename(vm.join(part), both.join(part))?;
        }
        std::fs::create_dir_all(&self.dir)?;
        std::fs::rename(&both, self.dir.join(name))
    }

    /// Why the last try left none; `None` when there is one or it was never tried.
    pub fn wait(&self, name: &str) -> Option<SavedWait> {
        let t = self.tries.get(name).filter(|_| self.find(name).is_none())?;
        Some(SavedWait { why: t.why.clone(), retry_at: (t.failures < MAX_FAILURES).then_some(t.next_at as u64) })
    }

    /// Making it was stopped for something else.
    pub fn stopped(&mut self, name: &str, now: f64, why: Vec<String>) {
        let t = self.tries.entry(name.to_owned()).or_default();
        let wait = RETRY_AFTER.saturating_mul(1 << t.stops.min(8)).min(RETRY_MAX);
        eprintln!(
            "runner: stopped making the saved VM {name} ({}); next try in {} min at the earliest",
            why.join(", "),
            wait.as_secs() / 60
        );
        t.stops += 1;
        t.next_at = now + wait.as_secs_f64();
        t.why = why;
    }

    /// It could not be made, or a job could not start from it: gone, and made again at most once.
    pub fn failed(&mut self, name: &str, now: f64, why: &str) {
        self.remove(name);
        let t = self.tries.entry(name.to_owned()).or_default();
        t.failures += 1;
        t.next_at = now + RETRY_AFTER.as_secs_f64();
        t.why = vec!["failed".into()];
        let next = if t.failures < MAX_FAILURES {
            format!("next try in {} min at the earliest", RETRY_AFTER.as_secs() / 60)
        } else {
            "not tried again until Nekko restarts".to_owned()
        };
        eprintln!("runner: the saved VM {name} is not usable: {why}; {next}");
    }

    /// Deletes every saved VM but `wanted`.
    pub fn keep_only(&mut self, wanted: &HashSet<String>) {
        for e in std::fs::read_dir(&self.dir).into_iter().flatten().flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if !wanted.contains(&name) {
                self.remove(&name);
            }
        }
    }

    fn remove(&self, name: &str) {
        if let Err(e) = std::fs::remove_dir_all(self.dir.join(name))
            && e.kind() != std::io::ErrorKind::NotFound
        {
            eprintln!("runner: cannot remove the saved VM {name}: {e}");
        }
    }
}

/// Whether the guest writing `console` is warm and waiting. No job has run in it, so its own boot
/// script is all that writes there.
pub fn ready_to_save(console: &Path) -> bool {
    std::fs::read(console).is_ok_and(|b| {
        // The serial console ends lines with CR LF.
        String::from_utf8_lossy(&b).replace('\r', "").contains(READY_TO_SAVE)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn image(dir: &Path) -> PathBuf {
        let image = dir.join("image");
        std::fs::create_dir_all(&image).unwrap();
        std::fs::write(image.join("disk.img"), b"golden").unwrap();
        image
    }

    #[test]
    fn a_saved_vm_is_found_only_for_what_it_was_made_from() {
        let dir = tempfile::tempdir().unwrap();
        let image = image(dir.path());
        let name = |c, m, k| SavedVms::name(&image, c, m, k).unwrap();
        let first = name(8, 5120, "27C1 abc");
        assert_eq!(first, name(8, 5120, "27C1 abc"));
        for other in [name(6, 5120, "27C1 abc"), name(8, 8192, "27C1 abc"), name(8, 5120, "27D1 abc")] {
            assert_ne!(first, other);
        }
        std::fs::write(image.join("disk.img"), b"rebuilt!").unwrap();
        assert_ne!(first, name(8, 5120, "27C1 abc"), "a rebuilt image needs a new saved VM");
        assert_eq!(SavedVms::name(&dir.path().join("none"), 8, 5120, "k"), None);
    }

    #[test]
    fn keeps_one_whole_and_deletes_those_not_wanted() {
        let dir = tempfile::tempdir().unwrap();
        let mut s = SavedVms::new(dir.path());
        let vm = dir.path().join("vm");
        std::fs::create_dir_all(vm.join(BUNDLE)).unwrap();
        assert!(s.keep(&vm, "a").is_err(), "no memory file: not a saved VM");
        assert_eq!(s.find("a"), None);
        std::fs::remove_dir_all(&vm).unwrap();
        std::fs::create_dir_all(vm.join(BUNDLE)).unwrap();
        std::fs::write(vm.join(MEMORY), b"m").unwrap();
        s.keep(&vm, "a").unwrap();
        assert!(s.find("a").unwrap().join(BUNDLE).is_dir() && s.find("a").unwrap().join(MEMORY).is_file());
        s.keep_only(&HashSet::from(["a".to_owned()]));
        assert!(s.find("a").is_some());
        s.keep_only(&HashSet::new());
        assert_eq!(s.find("a"), None);
    }

    #[test]
    fn stops_wait_longer_each_time_and_two_failures_end_it() {
        let dir = tempfile::tempdir().unwrap();
        let mut s = SavedVms::new(dir.path());
        assert!(s.may_make("a", 0.0));
        assert_eq!(s.wait("a"), None, "never tried");
        s.stopped("a", 0.0, vec!["job".into()]);
        assert!(!s.may_make("a", 599.0) && s.may_make("a", 600.0));
        assert_eq!(s.wait("a"), Some(SavedWait { why: vec!["job".into()], retry_at: Some(600) }));
        s.stopped("a", 600.0, vec![]);
        assert!(!s.may_make("a", 1799.0) && s.may_make("a", 1800.0));
        for _ in 0..40 {
            s.stopped("a", 0.0, vec![]);
        }
        assert!(s.may_make("a", RETRY_MAX.as_secs_f64()));
        s.failed("b", 0.0, "test");
        assert!(s.may_make("b", 600.0));
        s.failed("b", 600.0, "test");
        assert!(!s.may_make("b", 1e9));
        assert_eq!(s.wait("b"), Some(SavedWait { why: vec!["failed".into()], retry_at: None }));
        std::fs::create_dir_all(dir.path().join("saved/b")).unwrap();
        assert_eq!(s.wait("b"), None, "there is one");
    }

    #[test]
    fn reads_the_guests_ready_line() {
        let dir = tempfile::tempdir().unwrap();
        let c = dir.path().join("console.log");
        assert!(!ready_to_save(&c));
        std::fs::write(&c, "2026-12-24T11:55:01Z warming up\r\n2026-12-24T11:57:42Z ready to be sav").unwrap();
        assert!(!ready_to_save(&c), "a line still being written");
        std::fs::write(&c, "2026-12-24T11:57:42Z ready to be saved\r\n").unwrap();
        assert!(ready_to_save(&c));
    }
}
