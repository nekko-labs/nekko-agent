//! The agent apps the daemon may start over ACP, by catalog id.
//!
//! This table mirrors `acpAgentApps()` in `packages/shared/src/agent-apps.ts`
//! (the ids, names, launch commands and `preview` flags), and a test in that
//! package fails when the two drift. The daemon keeps its own copy, and takes
//! only an id from a provider's settings, on purpose: a provider config that
//! could carry a command line would let anything that can write settings
//! (a synced profile, a pasted export) run a program as the user. With a table,
//! the worst a bad config can do is name an app this table already trusts.
//!
//! `unattended` is the per-app policy row for turns no person sent
//! (automations, watches, auto-continue): see [`Unattended`].

/// How an app is billed, which decides whether Nekko may run it unattended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unattended {
    /// Runs an unattended turn when admission lets it, as any agent does.
    Allowed,
    /// The app is used on a consumer plan (a ChatGPT, Copilot or Google AI subscription),
    /// whose terms are written for a person at the keyboard. An unattended
    /// turn is refused unless the user opts that provider in (it signed in with
    /// an API key, say).
    Refused,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AppDef {
    pub id: &'static str,
    pub name: &'static str,
    /// The executable the app's own install puts on PATH, for "is it installed".
    pub bin: &'static str,
    /// The argv that starts it in ACP mode. For an app reached through an
    /// adapter this is the adapter's (`npx -y <package>`).
    pub command: &'static [&'static str],
    /// The vendor calls its ACP mode a preview.
    pub preview: bool,
    pub unattended: Unattended,
}

macro_rules! app {
    ($id:literal, $name:literal, $bin:literal, [$($arg:literal),+], preview: $preview:literal, $unattended:ident) => {
        AppDef {
            id: $id,
            name: $name,
            bin: $bin,
            command: &[$($arg),+],
            preview: $preview,
            unattended: Unattended::$unattended,
        }
    };
}

/// Every app that runs in a chat over ACP. Claude Code is not here: it keeps
/// its own harness (decision 0132).
pub const APPS: &[AppDef] = &[
    app!("codex", "Codex CLI", "codex", ["npx", "-y", "@agentclientprotocol/codex-acp"], preview: false, Refused),
    app!("openclaw", "OpenClaw", "openclaw", ["openclaw", "acp"], preview: false, Allowed),
    app!("opencode", "OpenCode", "opencode", ["opencode", "acp"], preview: false, Allowed),
    app!("hermes", "Hermes Agent", "hermes", ["hermes", "acp"], preview: false, Allowed),
    app!("droid", "Droid", "droid", ["droid", "exec", "--output-format", "acp"], preview: true, Allowed),
    app!("pi", "Pi", "pi", ["npx", "-y", "pi-acp"], preview: false, Allowed),
    app!("oh-my-pi", "Oh My Pi", "omp", ["omp", "acp"], preview: false, Allowed),
    app!("cline", "Cline", "cline", ["cline", "--acp"], preview: false, Allowed),
    app!("copilot", "Copilot CLI", "copilot", ["copilot", "--acp"], preview: true, Refused),
    app!("dsh", "DeepSeek Harness", "dsh", ["dsh", "acp"], preview: true, Allowed),
    app!("qwen-code", "Qwen Code", "qwen", ["qwen", "--acp"], preview: false, Allowed),
    app!("antigravity", "Antigravity CLI", "agy", ["agy", "acp", "--disable-telemetry"], preview: true, Refused),
];

/// The app with this catalog id.
pub fn app(id: &str) -> Option<&'static AppDef> {
    APPS.iter().find(|a| a.id == id)
}

/// Whether the app's launch goes through `npx` (an adapter package), so it
/// needs Node's `npx` on PATH rather than its own binary.
pub fn uses_adapter(def: &AppDef) -> bool {
    def.command.first() == Some(&"npx")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_unique_and_commands_start_somewhere() {
        for (i, a) in APPS.iter().enumerate() {
            assert!(!a.command.is_empty() && !a.bin.is_empty() && !a.name.is_empty(), "{}", a.id);
            assert!(APPS[i + 1..].iter().all(|b| b.id != a.id), "duplicate {}", a.id);
        }
        assert!(app("claude-code").is_none(), "Claude Code has its own harness");
    }

    #[test]
    fn consumer_plan_apps_refuse_unattended_turns() {
        for id in ["codex", "copilot", "antigravity"] {
            assert_eq!(app(id).unwrap().unattended, Unattended::Refused, "{id}");
        }
        assert_eq!(app("opencode").unwrap().unattended, Unattended::Allowed);
    }
}
