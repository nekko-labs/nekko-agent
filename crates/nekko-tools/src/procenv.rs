//! The environment of everything a chat starts: `bash`, `start_process`, and
//! the harness CLIs (Claude Code, the agent apps such as Codex) the daemon
//! launches for a chat (Profiles, `spec/platform/profiles.md`, "Enforcement"
//! layer 3: "The process environment and working directory come from the
//! scope").
//!
//! Two rules:
//!
//! - **The app's own variables stay with the app.** Whatever `nekkod`
//!   inherited or was started with under a `NEKKO_` or `NEKKOD_` name (the
//!   relay access key of a cloud machine, the API server's `NEKKO_TOKEN`, the
//!   data folder's path, the dev launch token, test switches) is removed
//!   from a chat's processes. A child that needs one of them gets it set
//!   explicitly after the scrub (`NEKKO_CHAT_ID`, a hook's
//!   `NEKKO_SESSION_ID`), so the scrub never hides a value the app means to
//!   pass. The user's own variables (`PATH`, `HOME`, their API keys) pass
//!   through as before: they are the user's, not the app's or a profile's.
//! - **A profile's harness sign-ins are its own.** A profile other than the
//!   first gets `CLAUDE_CONFIG_DIR` and `CODEX_HOME` under its own folder
//!   ([`harness_env`]), so a `claude` or `codex` a chat runs (and the harness
//!   CLIs the daemon starts) sign in and keep history per profile. The first
//!   profile keeps `~/.claude` and `~/.codex`, as before profiles existed.

use crate::gitguard::EnvChange;
use std::ffi::OsString;

/// The prefixes of the app's own variables.
const APP_PREFIXES: [&str; 2] = ["NEKKO_", "NEKKOD_"];

/// Claude Code's config folder variable.
pub const CLAUDE_CONFIG_DIR: &str = "CLAUDE_CONFIG_DIR";
/// Codex's config folder variable.
pub const CODEX_HOME: &str = "CODEX_HOME";

/// Whether `name` is one of the app's own variables. Case-insensitive, as
/// Windows treats variable names (and harmless elsewhere).
pub fn is_app_var(name: &str) -> bool {
    APP_PREFIXES.iter().any(|p| name.len() >= p.len() && name[..p.len()].eq_ignore_ascii_case(p))
}

/// A removal for every app variable in `vars`.
pub fn scrub_from<I>(vars: I) -> Vec<EnvChange>
where
    I: IntoIterator<Item = (OsString, OsString)>,
{
    let mut out: Vec<EnvChange> = Vec::new();
    for (name, _) in vars {
        // A name that is not UTF-8 cannot be `NEKKO_...` in a way we set.
        let Some(name) = name.to_str() else { continue };
        if is_app_var(name) && !out.iter().any(|(n, _)| n.eq_ignore_ascii_case(name)) {
            out.push((name.to_string(), None));
        }
    }
    out
}

/// A removal for every app variable in this process's environment: what a
/// chat's processes would otherwise inherit from the daemon.
pub fn scrubbed() -> Vec<EnvChange> {
    scrub_from(std::env::vars_os())
}

/// `CLAUDE_CONFIG_DIR` and `CODEX_HOME` for a profile's harness folder
/// (`profiles/<id>/harness`): `claude` and `codex` inside it. `None` (the
/// first profile, or no profiles yet) changes nothing, so the user's own
/// `~/.claude` and `~/.codex`, or whatever they set themselves, stay.
pub fn harness_env(harness_dir: Option<&str>) -> Vec<EnvChange> {
    let Some(dir) = harness_dir.filter(|d| !d.trim().is_empty()) else { return Vec::new() };
    let join = |name: &str| std::path::Path::new(dir).join(name).to_string_lossy().into_owned();
    vec![(CLAUDE_CONFIG_DIR.into(), Some(join("claude"))), (CODEX_HOME.into(), Some(join("codex")))]
}

/// The environment changes for a harness CLI the daemon launches for a chat:
/// the scrub, then the profile's harness folders. The caller appends its own
/// (the chat id, git hardening) after these.
pub fn harness_launch_env(harness_dir: Option<&str>) -> Vec<EnvChange> {
    let mut env = scrubbed();
    env.extend(harness_env(harness_dir));
    env
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vars(names: &[&str]) -> Vec<(OsString, OsString)> {
        names.iter().map(|n| (OsString::from(n), OsString::from("v"))).collect()
    }

    #[test]
    fn app_variables_are_removed_and_the_users_are_not() {
        let got = scrub_from(vars(&[
            "PATH",
            "NEKKO_RELAY_ACCESS",
            "NEKKO_TOKEN",
            "NEKKOD_PATH",
            "nekko_data_dir",
            "HOME",
            "ANTHROPIC_API_KEY",
            "NEKKOX",
            "MY_NEKKO_TOKEN",
            "NEKKO_TOKEN",
        ]));
        assert_eq!(
            got,
            vec![
                ("NEKKO_RELAY_ACCESS".to_string(), None),
                ("NEKKO_TOKEN".to_string(), None),
                ("NEKKOD_PATH".to_string(), None),
                ("nekko_data_dir".to_string(), None),
            ]
        );
    }

    #[test]
    fn only_a_profile_with_its_own_folder_moves_the_harness_config() {
        assert!(harness_env(None).is_empty());
        assert!(harness_env(Some("  ")).is_empty());
        let dir = std::env::temp_dir().join("p_abc").join("harness");
        let env = harness_env(Some(&dir.to_string_lossy()));
        assert_eq!(env[0].0, CLAUDE_CONFIG_DIR);
        assert_eq!(env[0].1.as_deref(), Some(dir.join("claude").to_string_lossy().as_ref()));
        assert_eq!(env[1].0, CODEX_HOME);
        assert_eq!(env[1].1.as_deref(), Some(dir.join("codex").to_string_lossy().as_ref()));
    }
}
