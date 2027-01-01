//! The consent sheet's words (#4326): what a plugin adds, what it asks for and
//! what it runs, in plain words. Made here so the desktop, the CLI and the
//! phones all say the same thing.

use crate::manifest::{HOOK_EVENTS, Manifest, SavedPrompt};
use serde::Serialize;

/// The consent sheet, line by line.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Consent {
    /// What it adds to Nekko: themes, panels, skills…
    pub adds: Vec<String>,
    /// The permissions it asks for.
    pub asks: Vec<String>,
    /// Programs it runs on this computer, and servers it talks to.
    pub runs: Vec<String>,
    /// Its saved prompts in full: the person sends them to an agent, so they read them first (#5463).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub prompts: Vec<SavedPrompt>,
}

/// A permission in plain words.
pub fn permission_words(p: &str) -> &'static str {
    match p {
        "chats:read" => "See your list of chats",
        "chats:content" => "Read what your chats say",
        "chats:write" => "Start chats and send messages",
        "hardware:read" => "See this computer's hardware",
        "usage:read" => "See your usage and costs",
        "network" => "Reach the internet",
        "files:read" => "Read files you pick",
        "files:write" => "Change files you pick",
        "tools:run" => "Use the agent's tools, such as commands and files, asking you first",
        _ => "Something this version of Nekko doesn't know",
    }
}

pub(crate) fn event_words(e: &str) -> &'static str {
    debug_assert!(HOOK_EVENTS.contains(&e));
    match e {
        "PreToolUse" => "before the agent uses a tool",
        "PostToolUse" => "after the agent uses a tool",
        "TurnEnd" => "when the agent finishes a reply",
        _ => "on an event",
    }
}

fn named(one: &str, many: &str, names: &[String]) -> Option<String> {
    match names {
        [] => None,
        [n] => Some(format!("{one}: {n}")),
        _ => Some(format!("{} {many}: {}", names.len(), names.join(", "))),
    }
}

/// Programs a plugin's skills bring, as one line. A long list is cut, never hidden.
pub(crate) fn skill_programs_words(paths: &[String]) -> Option<String> {
    const SHOWN: usize = 8;
    let more = paths.len().saturating_sub(SHOWN);
    let list = paths.iter().take(SHOWN).cloned().collect::<Vec<_>>().join(", ");
    let tail = if more > 0 { format!(" and {more} more") } else { String::new() };
    (!paths.is_empty()).then(|| format!("Its skills can have the agent run these on this computer: {list}{tail}"))
}

/// The consent sheet for a manifest. A package's own sheet, with the programs
/// its skills bring, is [`crate::Package::consent`].
pub fn consent(m: &Manifest) -> Consent {
    let c = &m.contributes;
    let theme_names: Vec<String> = c.themes.iter().map(|t| t.label.clone()).collect();
    let labels = |list: &[crate::manifest::Surface]| list.iter().map(|s| s.label.clone()).collect::<Vec<_>>();
    let mut adds: Vec<String> = [
        named("A theme", "themes", &theme_names),
        (!c.pieces.is_empty()).then(|| "Changes which parts of Nekko show".to_string()),
        named("A saved prompt", "saved prompts", &c.saved_prompts.iter().map(|p| p.label.clone()).collect::<Vec<_>>()),
        named(
            "A language for the app",
            "languages for the app",
            &c.languages.iter().map(|l| l.label.clone()).collect::<Vec<_>>(),
        ),
        named("A panel", "panels", &labels(&c.panels)),
        named("A dock monitor", "dock monitors", &labels(&c.monitors)),
        named("A status bar item", "status bar items", &labels(&c.status_items)),
        named("A command", "commands", &c.commands.iter().map(|x| x.label.clone()).collect::<Vec<_>>()),
        c.settings.as_ref().map(|_| "A settings page".to_string()),
        named("A layout", "layouts", &c.layouts.iter().map(|l| l.label.clone()).collect::<Vec<_>>()),
        named(
            "A skill the agent can follow",
            "skills the agent can follow",
            &c.skills.iter().map(|s| s.path.rsplit('/').next().unwrap_or(&s.path).to_string()).collect::<Vec<_>>(),
        ),
    ]
    .into_iter()
    .flatten()
    .collect();
    for k in &c.connectors {
        adds.push(format!("A connector: {}", k.name));
    }

    let mut asks: Vec<String> = Vec::new();
    for p in &m.permissions {
        if p == "network" && !m.network.hosts.is_empty() {
            asks.push(format!("Reach the internet, only {}", m.network.hosts.join(", ")));
        } else {
            asks.push(permission_words(p).to_string());
        }
    }

    let mut runs = Vec::new();
    for k in &c.connectors {
        match (&k.command, &k.url) {
            (Some(cmd), _) => {
                let line = std::iter::once(cmd.as_str()).chain(k.args.iter().map(String::as_str)).collect::<Vec<_>>();
                runs.push(format!("Runs {} on this computer, for the {} connector", line.join(" "), k.name));
            }
            (None, Some(url)) => {
                let host = k.host().unwrap_or_else(|| url.clone());
                runs.push(format!("Talks to {host}, for the {} connector", k.name));
            }
            (None, None) => {}
        }
    }
    // One line per hook. A tool hook with a matcher names the tools it watches, as written.
    for h in &c.hooks {
        let only = h.matcher.as_deref().map(str::trim).filter(|m| !m.is_empty() && h.event != "TurnEnd");
        match only {
            Some(m) => runs.push(format!("Runs {} {}, only for {m}", h.command, event_words(&h.event))),
            None => runs.push(format!("Runs {} {}", h.command, event_words(&h.event))),
        }
    }
    Consent { adds, asks, runs, prompts: c.saved_prompts.clone() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_full_access_plugin_says_what_it_runs() {
        let m = crate::parse_manifest_value(&serde_json::json!({
            "format": 2, "kind": "plugin", "id": "com.example.kit", "name": "Kit", "version": "1.0.0",
            "permissions": ["network", "chats:read"],
            "network": { "hosts": ["api.example.com"] },
            "contributes": {
                "themes": [
                    { "id": "calm", "label": "Calm", "mode": "light", "accent": "#5a2352", "accent2": "#8a4a7f" },
                    { "id": "dusk", "label": "Calm dusk", "mode": "dark", "accent": "#c084b5", "accent2": "#c99bb3" }
                ],
                "skills": [{ "path": "skills/review" }],
                "hooks": [
                    { "id": "fmt", "event": "PostToolUse", "command": "fmt.sh" },
                    { "id": "guard", "event": "PreToolUse", "matcher": "bash|write_file", "command": "guard.sh" },
                    { "id": "log", "event": "TurnEnd", "matcher": "ignored", "command": "log.sh" }
                ],
                "connectors": [
                    { "id": "notes", "name": "Notes", "command": "npx", "args": ["notes-mcp"] },
                    { "id": "web", "name": "Web", "url": "https://mcp.example.com/sse?x=1" }
                ]
            }
        }))
        .unwrap();
        let c = consent(&m);
        assert_eq!(
            c.adds,
            [
                "2 themes: Calm, Calm dusk",
                "A skill the agent can follow: review",
                "A connector: Notes",
                "A connector: Web"
            ]
        );
        assert_eq!(c.asks, ["Reach the internet, only api.example.com", "See your list of chats"]);
        assert_eq!(
            c.runs,
            [
                "Runs npx notes-mcp on this computer, for the Notes connector",
                "Talks to mcp.example.com, for the Web connector",
                "Runs fmt.sh after the agent uses a tool",
                "Runs guard.sh before the agent uses a tool, only for bash|write_file",
                "Runs log.sh when the agent finishes a reply"
            ]
        );
    }

    #[test]
    fn every_permission_has_words() {
        for p in crate::manifest::PERMISSIONS {
            assert_ne!(permission_words(p), permission_words("nope"), "{p}");
        }
    }
}
