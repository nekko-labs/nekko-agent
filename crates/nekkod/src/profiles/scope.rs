//! [`ProfileScope`] and [`MachineDir`]: the two folders every store is opened from.

use super::manifest::{Level, level_of};
use std::path::{Path, PathBuf};

/// The folder under the data folder that holds one folder per profile.
#[cfg_attr(not(test), allow(dead_code))] // Opened by the migration's per-profile layout; tests use it now.
pub const PROFILES_DIR: &str = "profiles";

/// One profile's folder. A per-profile store (chats, settings, sign-ins,
/// automations, ...) is opened from a scope and nothing else, so code that
/// has no scope has no path to a profile's data.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProfileScope {
    /// `None` in the flat layout, before the migration gives the data a profile.
    id: Option<String>,
    dir: PathBuf,
    /// Whether this is the profile the migration gave the data from before
    /// profiles (`legacyProfileId` in profiles.json): its vault namespaces
    /// adopt the secrets stored under their old names.
    legacy: bool,
}

impl ProfileScope {
    /// The flat layout: the only scope, whose folder is the data folder itself,
    /// so every path stays where it has always been.
    pub fn flat(data_dir: &Path) -> Self {
        Self { id: None, dir: data_dir.to_path_buf(), legacy: true }
    }

    /// Profile `id`'s own folder, `profiles/<id>/` (after the migration).
    /// `legacy` for the one profile that inherited the data from before
    /// profiles, fixed by the migration (never "whichever is first now").
    #[cfg_attr(not(test), allow(dead_code))] // Opened by the migration's per-profile layout; tests use it now.
    pub fn of(machine: &MachineDir, id: &str, legacy: bool) -> Self {
        Self { id: Some(id.to_string()), dir: machine.profile_dir(id), legacy }
    }

    /// The profile's id; `None` in the flat layout.
    pub fn id(&self) -> Option<&str> {
        self.id.as_deref()
    }

    /// Whether this scope's vault namespaces adopt the secrets stored before
    /// profiles (see [`ProfileScope::of`]). True in the flat layout, where
    /// there are no namespaces and the old names are the names.
    pub fn adopts_legacy(&self) -> bool {
        self.legacy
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

    /// Profile `id`'s folder, `profiles/<id>/`.
    #[cfg_attr(not(test), allow(dead_code))] // Opened by the migration's per-profile layout; tests use it now.
    pub fn profile_dir(&self, id: &str) -> PathBuf {
        self.0.join(PROFILES_DIR).join(id)
    }

    /// Where per-profile `entry` sat in the flat layout. Only for naming the
    /// OS keystore service it used, which is a hash of that path and has to
    /// stay the same after the files move (keys.rs); never read or written.
    pub fn flat_path_of(&self, entry: &str) -> PathBuf {
        debug_assert_eq!(level_of(entry), Some(Level::Profile), "{entry} is not a per-profile entry");
        self.0.join(entry)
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
