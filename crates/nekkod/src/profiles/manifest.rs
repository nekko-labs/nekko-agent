//! What in the data folder is one profile's and what is this computer's.
//!
//! One list each of the top-level names the daemon, the desktop app and older
//! builds write in the data folder. The migration to `profiles/<id>/` moves the
//! [`PROFILE_ENTRIES`] and leaves the [`MACHINE_ENTRIES`] where they are, so
//! every name has to be in exactly one list (the tests check that, and that
//! every name the wipe and the legacy-folder move know is here).
//!
//! The split follows spec/platform/profiles.md: a profile keeps its chats,
//! settings, sign-ins, automations and what it made; the machine keeps what
//! holds no content (models, the engine, the Model Server, logs, `run/`,
//! runners, updates) and this computer's own identity (device and phone-pairing
//! keys, remote access). Decision 0131 moved Nekko Cloud's sign-in and the
//! connected computers to the profile, so `cloud/` and `computers*` are here.

/// Top-level names that belong to one profile: under `profiles/<id>/` once
/// profiles are isolated, at the top of the data folder in the flat layout.
pub const PROFILE_ENTRIES: &[&str] = &[
    // Settings. The one name is at both levels: the machine keys stay in
    // `<data>/settings.json` and the rest go to the profile's (the migration
    // splits the flat file with `nekko_settings::split_keys`, never moves it).
    "settings.json",
    // Where each piece sits and other look-and-layout choices that sync (#4335).
    "customizations.json",
    // Read-only migration source for Next up (#5366).
    "notebook.json",
    "fonts",
    // Chats and what they hold.
    "sessions",
    "chat-list.index",
    // Which finished replies were looked at (nekko-store/src/reply_review.rs).
    "reply-review.json",
    "changes",
    "attachments",
    "agent-pictures",
    "audit",
    "import-staging",
    "linked-files",
    // Copies of the files replies show (kept_files.rs).
    "reply-files",
    "scratch",
    "dependency-cache",
    // Saved notes and what the user made.
    "memory",
    "skills.json",
    // That list before its skills became plugins (#5462).
    "skills.before-plugins.json",
    "skill-sources.json",
    // Cached public lists of skills, which the profile's Marketplace reads.
    "skill-ranking.json",
    "skill-shelves.json",
    "comments.json",
    "design.json",
    // The person's to-dos, notes and reminders (todos.rs).
    "todos.json",
    // A cached public catalog (the benchmark feed): no content, but read by
    // the profile's model screens. `vaizer.json` is the old Vaizer shelf's
    // cache, no longer written, still left out of a profile.
    "vaizer.json",
    "benchmarks.json",
    // Model accounts, their usage and limits.
    "tokens.json",
    // The folders whose own Claude Code settings may run (folder_trust.rs).
    nekko_harness::TrustedFolders::FILE,
    "usage.jsonl",
    "replies.jsonl",
    "quota-history.jsonl",
    // Automations.
    "tasks.json",
    nekko_automation::one_list::BACKUP,
    "workflows.json",
    "workflow-runs.json",
    "workflow-cursors.json",
    "workflow-events.json",
    "workflow-paused.json",
    "workflow-checkouts",
    "training.json",
    "dojo.json",
    "agent-watches.json",
    "messaging-state.json",
    // Nekko Cloud sign-in, sync and connected computers (decision 0131).
    "cloud",
    "computers",
    "computers.json",
    "computers-secrets.json",
    // Agents' sandboxes and Claude Code's per-chat files.
    "sandboxes",
    "harness",
    // Backups a data-folder move set aside: a copy of the user's data.
    "backups",
    // Older builds' names (packages/profile/src/user-data.ts LEGACY_PROFILE_ENTRIES).
    "audit.jsonl",
    "memory.json",
    "watches.json",
    "skills",
    "plugins",
    "commands",
    "subagents",
    "images",
    "keystore.json",
    "agent-browser",
];

/// Top-level names that belong to this computer and stay at the top of the
/// data folder whatever profile is active.
pub const MACHINE_ENTRIES: &[&str] = &[
    // The profiles themselves (written once profiles are isolated).
    "profiles.json",
    "profiles",
    // The data folder's own bookkeeping.
    "layout.json",
    "migration.json",
    "profiles-migration.json",
    "keystore-scope.json",
    "nekkod.lock",
    "run",
    "logs",
    "cli-link.json",
    // Models, engines, speech and what was measured about this computer.
    "models",
    "engine",
    "voice",
    "voice-packs",
    // Voices a person made to convert to, with their consent records.
    "voice-library",
    "ocr",
    "catalog",
    "machine-profile.json",
    "measured-speeds.json",
    "recommendations-seen.json",
    "runtime-calibration.json",
    "model-feed.signed.json",
    "claude-policy.json",
    // One GPU and one set of simulators for every profile.
    "resource-queue.json",
    "simulators.json",
    // The Mac apps macOS lets Nekko Agent control: one answer for the whole app.
    "system-permissions.json",
    // This computer's identity: remote access, paired phones and their
    // second factor, the local relay, the sealing key for phones' provider keys,
    // the id that keeps local checkouts apart, and the old shared secrets file.
    "remote.json",
    "remote-activity.json",
    "remote-hello-keys.json",
    "security.json",
    "local-relay.json",
    "network-visibility.json",
    "network-ask.json",
    "provider-seal.key",
    "project-identity",
    "secrets.json",
    // A dev build's stand-ins for the OS keystore (keys.rs, `NEKKO_FILE_VAULT`):
    // like the keystore they stand for, one per data folder, holding every
    // profile's namespace.
    "settings-keystore.json",
    "tokens-keystore.json",
    "computers-keystore.json",
    // Other apps' config Nekko set up to use the Model Server.
    "app-config",
    // CI runners and their virtual machines.
    "runners",
    // The desktop app's window and its Electron folder.
    "desktop",
    "window-state.json",
    "display-windows.json",
    // Older builds' names.
    "bin",
    "runtime",
    "install-id",
    "vms",
    "runners.json",
    "updates.json",
];

/// Where a top-level entry lives.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Level {
    Profile,
    Machine,
}

/// The level of `entry`, a name or a relative path whose first part is a
/// top-level name (`runners/secrets.json`); `None` for a name no list has.
pub fn level_of(entry: &str) -> Option<Level> {
    let top = entry.split(['/', '\\']).next().unwrap_or(entry);
    if PROFILE_ENTRIES.contains(&top) {
        Some(Level::Profile)
    } else if MACHINE_ENTRIES.contains(&top) {
        Some(Level::Machine)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn every_entry_is_classified_exactly_once() {
        let mut seen = HashSet::new();
        for name in PROFILE_ENTRIES.iter().chain(MACHINE_ENTRIES) {
            assert!(seen.insert(*name), "{name} is listed twice");
            assert!(!name.is_empty() && !name.contains(['/', '\\']), "{name} is not one top-level name");
        }
    }

    #[test]
    fn level_reads_the_first_part_of_a_path() {
        assert_eq!(level_of("sessions"), Some(Level::Profile));
        assert_eq!(level_of("runners/secrets.json"), Some(Level::Machine));
        assert_eq!(level_of("cloud\\secrets.json"), Some(Level::Profile));
        assert_eq!(level_of("someone-elses-file.txt"), None);
    }

    /// Delete everything has to know every name: it goes, or it stays for a
    /// reason someone wrote down (#5624). A new file fails here until it has one.
    #[test]
    fn every_entry_is_deleted_by_a_wipe_or_says_why_it_stays() {
        use crate::small_services::{DOWNLOADS, EMPTIED, KEPT, OLD_NAMES, WIPE_OWNED};
        let mut lists: std::collections::HashMap<&str, usize> = Default::default();
        let kept = KEPT.iter().map(|(name, why)| {
            assert!(why.len() > 10, "{name} says why it stays");
            *name
        });
        for name in WIPE_OWNED.iter().chain(DOWNLOADS).chain(OLD_NAMES).chain(EMPTIED).copied().chain(kept) {
            *lists.entry(name).or_default() += 1;
        }
        for name in PROFILE_ENTRIES.iter().chain(MACHINE_ENTRIES) {
            assert_eq!(lists.remove(name), Some(1), "{name}: add it to WIPE_OWNED, or to KEPT with the reason");
        }
        assert!(lists.is_empty(), "not in the manifest: {lists:?}");
    }

    /// Everything the wipe deletes and the names the code keeps as constants.
    #[test]
    fn what_the_daemon_writes_is_classified() {
        let named = [
            nekko_store::CHAT_LIST_INDEX,
            crate::datalock::LOCK_FILE,
            crate::cli_install::CLI_LINK_FILE,
            crate::claude_policy::FEED_FILE,
            nekko_messaging::state::FILE,
            nekko_workspace::locate::CACHE_FOLDER,
            nekko_tools::delete_guard::SCRATCH,
        ];
        let wiped = ["sessions", "memory", "logs", "changes", "desktop"];
        let missing: Vec<&str> = crate::small_services::WIPE_OWNED
            .iter()
            .chain(crate::small_services::DOWNLOADS)
            .chain(&named)
            .chain(&wiped)
            .copied()
            .filter(|n| level_of(n).is_none())
            .collect();
        assert!(missing.is_empty(), "not in PROFILE_ENTRIES or MACHINE_ENTRIES: {missing:?}");
    }

    /// The lists agree with each other, so a file in none of them passes the tests
    /// above (#6133). This one reads the names the automation engine uses.
    #[test]
    fn every_file_the_automation_engine_names_is_classified() {
        let engine = include_str!("../../../nekko-automation/src/workflows.rs");
        let names: std::collections::BTreeSet<&str> = engine
            .match_indices(".json\"")
            .filter_map(|(at, _)| engine[..at].rfind('"').map(|start| &engine[start + 1..at + ".json".len()]))
            .collect();
        assert!(names.contains("workflows.json") && names.contains("workflow-paused.json"), "{names:?}");
        let missing: Vec<&&str> = names.iter().filter(|n| level_of(n) != Some(Level::Profile)).collect();
        assert!(missing.is_empty(), "add to PROFILE_ENTRIES: {missing:?}");
    }

    /// The desktop app's move of an older data folder knows these names; the
    /// profile migration has to know them too.
    #[test]
    fn the_legacy_folder_names_are_classified() {
        let ts = include_str!("../../../../packages/profile/src/user-data.ts");
        let start = ts.find("LEGACY_PROFILE_ENTRIES").expect("user-data.ts names its legacy entries");
        let body = &ts[start..];
        let body = &body[body.find("new Set([").expect("a Set literal") + 9..];
        let body = &body[..body.find("])").expect("the Set literal ends")];
        // Drop `//` comments, then split the literal into its quoted names.
        let body: String = body.lines().map(|l| l.find("//").map_or(l, |at| &l[..at])).collect::<Vec<_>>().join("\n");
        let names: Vec<&str> = body.split(',').map(|s| s.trim().trim_matches('\'')).filter(|s| !s.is_empty()).collect();
        assert!(names.len() > 40, "parsed {} names from user-data.ts", names.len());
        let missing: Vec<&str> = names.into_iter().filter(|n| level_of(n).is_none()).collect();
        assert!(missing.is_empty(), "not in PROFILE_ENTRIES or MACHINE_ENTRIES: {missing:?}");
    }

    /// The spec's "On disk" layout and decision 0131.
    #[test]
    fn the_spec_layout_holds() {
        for name in [
            "settings.json",
            "sessions",
            "memory",
            "changes",
            "audit",
            "skills.json",
            "tasks.json",
            "workflows.json",
            "comments.json",
            "design.json",
            "todos.json",
            "agent-watches.json",
            "workflow-checkouts",
            "sandboxes",
            "harness",
            "cloud",
            "computers",
            "computers.json",
            "usage.jsonl",
            "quota-history.jsonl",
            "tokens.json",
            "agent-pictures",
            "skill-sources.json",
            "audit.jsonl",
        ] {
            assert_eq!(level_of(name), Some(Level::Profile), "{name}");
        }
        for name in ["profiles.json", "models", "logs", "run", "runners", "desktop", "remote.json", "engine"] {
            assert_eq!(level_of(name), Some(Level::Machine), "{name}");
        }
    }
}
