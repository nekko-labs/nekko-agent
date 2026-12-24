//! Nekko plugins (spec `platform/plugins`, decision 0157).
//!
//! A plugin is a `.nekko` zip with `nekko.json` at its root. This crate reads
//! that manifest (format 2), checks it, and computes the plugin's level from
//! what it contains: **Style** (safe, styling only), **Mod** (runs in a
//! sandbox, asks for permissions) or **Full access** (runs code on the
//! computer). The highest level of anything inside wins, and a manifest that
//! states a lower level than its contents is refused.
//!
//! Connectors (MCP servers) set the level by where they run: a remote one is
//! Mod, a local one Full access. A plugin may bring them, and they are listed
//! apart on the consent sheet.
//!
//! [`read_package`] opens a `.nekko` zip: entries are checked from their
//! headers before anything is unpacked, then the manifest, the files it names
//! and the signatures ([`verify`]).
//!
//! [`Store`] installs plugins under the data directory and lists what the
//! plugins that are on add, each piece with the plugin it came from
//! ([`Store::contributions`], [`origin_of`]).
//!
//! [`surfaces`] is the surface registry: the stable ids of views, panes,
//! monitors, controls, commands and overlays, the slots each may sit in, and
//! the panels, monitors, status bar items and commands plugins add.
//!
//! [`claude_code`] turns a Claude Code plugin (a folder or zip with
//! `.claude-plugin/plugin.json`) into a package with its computed level.
//!
//! [`catalog`] reads plugin catalogs and checks a listed release's files
//! against its pinned hashes; [`kill_list`] reads Nekko's plugin safety list,
//! which turns listed plugins off (#4338).
//!
//! [`skill_package`] turns a skill from the Marketplace into a package of its
//! own (#5462).
//!
//! [`git`] fetches a plugin from a Git URL into a temp folder, to be read like
//! any folder (#4825).
//!
//! [`authoring`] writes starting folders for new plugins and validates them (#4342).
//!
//! [`chat_store`] keeps a chat panel's data per chat in the plugin's data folder (#5069).
//!
//! The published JSON Schema and the TypeScript types are generated from this
//! crate ([`schema`], [`typescript`]); `tests/generated.rs` keeps the committed
//! copies current.

pub mod authoring;
pub mod catalog;
pub mod chat_store;
mod checks;
pub mod claude_code;
mod consent;
pub mod contrast;
mod generated;
pub mod git;
pub mod kill_list;
pub mod language;
mod manifest;
mod package;
mod provenance;
pub mod sandbox;
mod signatures;
pub mod skill_files;
pub mod skill_package;
mod store;
pub mod style;
pub mod surfaces;
pub mod tool_access;

pub use checks::{is_host, is_part_id, is_plugin_id, is_semver, safe_package_path};
pub use consent::{Consent, consent, permission_words};
pub use generated::{SCHEMA_PATH, TYPESCRIPT_PATH, schema, typescript};
pub use manifest::*;
/// The key types signatures use, so callers need no direct p256 dependency.
pub use p256::ecdsa::{SigningKey, VerifyingKey};
pub use package::{
    Entry, MAX_ENTRIES, Package, check_contents, check_entries, package_from_files, read_package, unzip_checked,
};
pub use provenance::{
    Contribution, Contributions, LOG_MAX_BYTES, LogEvent, Origin, contributions_of, origin_of, qualified_id, safe_mode,
};
pub use signatures::{Verification, is_key_id, listing, sign_listing, verify};
pub use store::{Inspection, Installed, Outcome, Source, Store, access_growth, content_hash, fingerprint, is_older};
