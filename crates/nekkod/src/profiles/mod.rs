//! Profiles' storage seam (spec/platform/profiles.md, decisions 0078 and 0131).
//!
//! Everything the daemon keeps on disk is either one profile's ([`ProfileScope`])
//! or this computer's ([`MachineDir`]), and [`manifest`] says which for every
//! top-level entry of the data folder. Stores are opened from one of the two,
//! never from the raw data folder; `scripts/check-data-dir-joins.mjs` keeps new
//! `data_dir.join(` calls out of the code.
//!
//! Today there is exactly one scope and its folder is the data folder itself
//! (the flat layout), so nothing moves on disk. A later migration moves the
//! [`manifest::PROFILE_ENTRIES`] into `profiles/<id>/` and gives each profile
//! its own scope.

pub mod manifest;
mod scope;

pub use scope::{MachineDir, ProfileScope};
