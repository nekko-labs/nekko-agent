//! [`ProfileScope`] and [`MachineDir`]: the two folders every store is opened from.

use super::manifest::{Level, level_of};
use std::path::{Path, PathBuf};

/// One profile's folder. A per-profile store (chats, settings, sign-ins,
/// automations, ...) is opened from a scope and nothing else, so code that
/// has no scope has no path to a profile's data.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProfileScope {
    /// `None` in the flat layout, before the migration gives the data a profile.
    id: Option<String>,
    dir: PathBuf,
}

impl ProfileScope {
    /// The flat layout: the only scope, whose folder is the data folder itself,
    /// so every path stays where it has always been.
    pub fn flat(data_dir: &Path) -> Self {
        Self { id: None, dir: data_dir.to_path_buf() }
    }

    /// The profile's id; `None` in the flat layout.
    #[allow(dead_code)] // Read once there is more than one profile.
    pub fn id(&self) -> Option<&str> {
        self.id.as_deref()
    }

    /// The profile's folder.
    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// `entry` (a top-level name, or a path below one) in this profile.
    /// A debug build panics on a name [`super::manifest`] does not list as
    /// per-profile, so a new file is classified before it is written.
    pub fn join(&self, entry: &str) -> PathBuf {
        debug_assert_eq!(
            level_of(entry),
            Some(Level::Profile),
            "{entry} is not a per-profile entry (profiles/manifest.rs)"
        );
        self.dir.join(entry)
    }
}

/// This computer's part of the data folder: models, the engine, logs, `run/`,
/// runners, remote access and the device's own keys. Never a profile's content.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MachineDir(PathBuf);

impl MachineDir {
    pub fn new(data_dir: &Path) -> Self {
        Self(data_dir.to_path_buf())
    }

    pub fn dir(&self) -> &Path {
        &self.0
    }

    /// `entry` (a top-level name, or a path below one) at the machine level.
    /// A debug build panics on a name [`super::manifest`] does not list as
    /// machine-level.
    pub fn join(&self, entry: &str) -> PathBuf {
        debug_assert_eq!(
            level_of(entry),
            Some(Level::Machine),
            "{entry} is not a machine-level entry (profiles/manifest.rs)"
        );
        self.0.join(entry)
    }

    /// Where `entry` lives, whichever level it is: for code that walks every
    /// name the data folder holds (the wipe). `None` for an unlisted name.
    pub fn locate(&self, scope: &ProfileScope, entry: &str) -> Option<PathBuf> {
        match level_of(entry)? {
            Level::Profile => Some(scope.join(entry)),
            Level::Machine => Some(self.join(entry)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::manifest::{MACHINE_ENTRIES, PROFILE_ENTRIES};
    use super::*;

    /// The flat layout changes no path: the vault's keystore namespace is a
    /// hash of the folder's path, so even the bytes have to match.
    #[test]
    fn the_flat_scope_resolves_every_entry_where_it_was() {
        let data = std::env::temp_dir().join("nekko data").join("nekko-agent");
        let scope = ProfileScope::flat(&data);
        let machine = MachineDir::new(&data);
        assert_eq!(scope.dir().as_os_str(), data.as_os_str());
        assert_eq!(machine.dir().as_os_str(), data.as_os_str());
        assert_eq!(scope.id(), None);
        for name in PROFILE_ENTRIES {
            assert_eq!(scope.join(name), data.join(name));
            assert_eq!(machine.locate(&scope, name), Some(data.join(name)));
        }
        for name in MACHINE_ENTRIES {
            assert_eq!(machine.join(name), data.join(name));
            assert_eq!(machine.locate(&scope, name), Some(data.join(name)));
        }
        assert_eq!(scope.join("agent-pictures").join("s1"), data.join("agent-pictures").join("s1"));
        assert_eq!(machine.join("runners/secrets.json"), data.join("runners/secrets.json"));
        assert_eq!(machine.locate(&scope, "not-ours.txt"), None);
    }

    #[test]
    #[cfg(debug_assertions)]
    #[should_panic(expected = "not a per-profile entry")]
    fn a_machine_entry_is_not_reached_through_a_scope() {
        ProfileScope::flat(Path::new("/data")).join("models");
    }

    #[test]
    #[cfg(debug_assertions)]
    #[should_panic(expected = "not a machine-level entry")]
    fn a_profile_entry_is_not_reached_through_the_machine() {
        MachineDir::new(Path::new("/data")).join("sessions");
    }

    #[test]
    #[cfg(debug_assertions)]
    #[should_panic(expected = "not a per-profile entry")]
    fn an_unlisted_name_is_refused() {
        ProfileScope::flat(Path::new("/data")).join("something-new.json");
    }
}
