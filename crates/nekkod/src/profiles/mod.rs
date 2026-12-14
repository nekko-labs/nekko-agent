//! Profiles' storage seam (spec/platform/profiles.md, decisions 0078 and 0131).
//!
//! Everything the daemon keeps on disk is either one profile's ([`ProfileScope`])
//! or this computer's ([`MachineDir`]), and [`manifest`] says which for every
//! top-level entry of the data folder. Stores are opened from one of the two,
//! never from the raw data folder; `scripts/check-data-dir-joins.mjs` keeps new
//! `data_dir.join(` calls out of the code.
//!
//! [`Profiles`] is the registry: the profile list (from settings) and each
//! profile's [`ProfileStores`]; routes reach a chat's stores through
//! [`Profiles::stores_of`] / [`Profiles::locate`], and what has to see every
//! profile iterates [`Profiles::each`].
//!
//! In the flat layout (layout 1) there is exactly one scope and its folder is
//! the data folder itself. With Experimental > Profiles on, [`migrate`] moves
//! the [`manifest::PROFILE_ENTRIES`] into `profiles/<id>/` (layout 2), and each
//! profile gets its own scope and store set.

pub mod channels;
pub mod manifest;
pub mod migrate;
mod registry;
mod scope;

#[cfg(test)]
pub(crate) use registry::tests as registry_tests;
pub use registry::{ProfileStores, Profiles, active_of, ids_of as registry_ids};
pub use scope::{MachineDir, ProfileScope};
