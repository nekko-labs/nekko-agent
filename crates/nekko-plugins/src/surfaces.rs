//! The surface registry (spec `platform/plugins`, #4332, was CUI-6).
//!
//! Every part of the interface that can be placed has a stable id and the
//! slots it may sit in: views, pane kinds, monitors, controls, commands and
//! overlays. The desktop draws its rail, views, panes, monitors and command
//! palette from this list (through the generated TypeScript copy), and plugins
//! add their panels, monitors and commands to it from their contributions. An
//! id nobody registers (a plugin that was turned off, say) draws a placeholder.
//!
//! The status bar along the bottom of the window has two slots,
//! `statusbar.start` and `statusbar.end`; its official items are `statusitem.*`
//! surfaces that sit in them, and a plugin's `statusItems` join them (#4976).
//!
//! Ids are `<kind>.<name>` for official surfaces and `<plugin id>:<part>` for
//! a plugin's, so the two can never collide.

use crate::provenance::{Contribution, Origin};
use serde::Serialize;
use std::path::PathBuf;

/// The named places a layout fills.
pub const SLOTS: &[(&str, &str)] = &[
    ("rail", "The list of pages down the side of the window"),
    ("titlebar.start", "The left of the title bar"),
    ("titlebar.end", "The right of the title bar"),
    ("statusbar.start", "The left of the status bar along the bottom of the window"),
    ("statusbar.end", "The right of the status bar along the bottom of the window"),
    ("main", "The page area"),
    ("board.pane", "A window on the Agents wall"),
    ("board", "The Agents wall around its windows"),
    ("dock.monitors", "The Monitors panel beside the wall"),
    ("chat.header", "The top of a chat"),
    ("chat.conversation", "Inside a chat's conversation"),
    ("chat.composer", "The message box"),
    ("chat.footer", "Below the message box"),
    ("settings.section", "A section in Settings"),
    ("palette", "The command palette"),
    ("overlay", "A sheet or dialog over the window"),
];

/// Where a plugin's panels may go. Monitors only go in the dock, commands only
/// in the palette.
pub const PANEL_SLOTS: &[&str] = &["main", "board.pane", "chat.footer", "settings.section"];
pub const MONITOR_SLOTS: &[&str] = &["dock.monitors"];
/// Where a plugin's status bar items may go; panels and monitors can't.
pub const STATUS_ITEM_SLOTS: &[&str] = &["statusbar.start", "statusbar.end"];

pub fn is_slot(s: &str) -> bool {
    SLOTS.iter().any(|(id, _)| *id == s)
}

/// What a surface is.
pub const KINDS: &[&str] =
    &["view", "pane", "monitor", "panel", "control", "statusitem", "command", "overlay", "layout"];

/// One official surface. Labels are English; the desktop translates views by id.
pub struct Official {
    pub id: &'static str,
    pub kind: &'static str,
    pub label: &'static str,
    pub hint: &'static str,
    pub slots: &'static [&'static str],
    pub platforms: &'static [&'static str],
}

const D: &[&str] = &["desktop"];
const P: &[&str] = &["phone"];
const DP: &[&str] = &["desktop", "phone"];

const fn s(
    id: &'static str,
    kind: &'static str,
    label: &'static str,
    hint: &'static str,
    slots: &'static [&'static str],
    platforms: &'static [&'static str],
) -> Official {
    Official { id, kind, label, hint, slots, platforms }
}

const RAIL: &[&str] = &["rail", "main"];
const PANE: &[&str] = &["board.pane"];
const MONITOR: &[&str] = &["dock.monitors"];
const PALETTE: &[&str] = &["palette"];
const OVERLAY: &[&str] = &["overlay"];
/// A status bar item starts on one side and may be moved to the other.
const STATUS_START: &[&str] = &["statusbar.start", "statusbar.end"];
const STATUS_END: &[&str] = &["statusbar.end", "statusbar.start"];

/// Every official surface, in the order the desktop shows them. Views keep the
/// rail's default order; controls reuse the Simple-mode catalogue ids
/// (`SIMPLE_ITEMS` in `packages/shared/src/simple-mode.ts`, kept equal by a
/// test there) so choices saved under that catalogue carry over.
pub const OFFICIAL: &[Official] = &[
    // Views: the pages on the rail.
    s("view.command", "view", "Agents", "Chats, terminals and the Agents wall", RAIL, DP),
    s("view.workflows", "view", "Automations", "Workflows, schedules and CI runners", RAIL, DP),
    s("view.artifacts", "view", "Library", "Files, pictures and other artifacts your chats made", RAIL, D),
    s("view.models", "view", "Models", "Local and cloud models, providers and downloads", RAIL, D),
    s("view.git", "view", "Git", "Repositories, branches and pull requests", RAIL, D),
    // Skills and Connectors are sections of Plugins (#5461, #5464): going to one opens that page there.
    s("view.skills", "view", "Skills", "Installed skills and the skill catalog", &["main"], D),
    s("view.connectors", "view", "Connectors", "MCP servers and app integrations", &["main"], D),
    s("view.plugins", "view", "Plugins", "Skills, connectors, themes and everything else you can add", RAIL, D),
    s("view.fleet", "view", "Fleet", "Every connected machine and what it is running", RAIL, D),
    s("view.training", "view", "Training", "Fine-tune models on your own data", RAIL, DP),
    s("view.design", "view", "Design", "The design board", RAIL, D),
    s("view.memory", "view", "Memory", "Global and per-project memory", RAIL, D),
    s("view.settings", "view", "Settings", "Every preference, in one page", RAIL, DP),
    // Pane kinds: what a window on the Agents wall can hold.
    s("pane.chat", "pane", "Chat", "A chat with an agent", PANE, D),
    s("pane.terminal", "pane", "Terminal", "A shell", PANE, D),
    s("pane.files", "pane", "Files", "A folder", PANE, D),
    s("pane.file", "pane", "File", "One file", PANE, D),
    s("pane.browser", "pane", "Browser", "A web page", PANE, D),
    s("pane.diff", "pane", "Changes", "What a chat changed", PANE, D),
    s("pane.zone", "pane", "Zone", "An empty place for a window", PANE, D),
    // Monitors: the panels in the dock beside the wall.
    s("monitor.running", "monitor", "Running", "What Nekko is running and which chat started it", MONITOR, D),
    s("monitor.hardware", "monitor", "Hardware", "Local resource monitors", MONITOR, D),
    s("monitor.utilization", "monitor", "Utilization", "Tokens and model usage", MONITOR, D),
    s("monitor.budget", "monitor", "Budget", "Monthly spend against your advisory budget", MONITOR, D),
    s("monitor.git", "monitor", "Git", "Your open pull requests, their checks, and branches that can go", MONITOR, D),
    // Controls: the parts of a page someone can show or hide.
    s(
        "control.worktree",
        "control",
        "Git checkout chip",
        "Which branch or worktree the chat works in",
        &["chat.header"],
        D,
    ),
    s("control.changes", "control", "Changes", "How many files the agent changed", &["chat.header"], DP),
    s("control.change-lines", "control", "Lines added and removed", "", &["chat.header"], D),
    s("control.logs", "control", "Agent logs", "", &["chat.header"], D),
    s("control.agent-monitor", "control", "Agent Monitor", "", &["chat.header"], D),
    s("control.hardware", "control", "Hardware strip", "", &["chat.header"], P),
    s("control.computers", "control", "Connected computers", "", &["board"], D),
    s("control.ph-subtitle", "control", "Model and computer under the title", "", &["chat.header"], P),
    s("control.thinking", "control", "Reasoning", "", &["chat.conversation"], DP),
    s("control.stats", "control", "Reply stats", "", &["chat.conversation"], D),
    s("control.pr-status", "control", "Pull request status", "", &["chat.conversation"], DP),
    s("control.privacy", "control", "Privacy Shield", "", &["chat.composer"], D),
    s("control.model", "control", "Model name and picker", "", &["chat.composer"], DP),
    s("control.effort", "control", "Effort", "", &["chat.composer", "titlebar.end"], DP),
    s("control.asks", "control", "Approvals", "", &["chat.composer"], P),
    s("control.cost", "control", "Cost and limits", "", &["chat.composer"], D),
    s("control.tools", "control", "Tools and MCP menus", "", &["chat.composer"], D),
    s("control.internet", "control", "Internet switch", "", &["chat.composer"], D),
    s("control.context", "control", "Usage ring", "", &["chat.composer"], DP),
    s("control.context-count", "control", "Usage numbers", "", &["chat.composer"], D),
    s("control.run-settings", "control", "Run settings", "", &["chat.composer"], P),
    s("control.ph-git", "control", "Git", "", &["chat.conversation"], P),
    s("control.cardmeta", "control", "Model and tokens on window cards", "", &["board"], D),
    s("control.ci", "control", "CI runners", "", &["main"], D),
    s("control.engine", "control", "Model server details", "", &["main"], D),
    s("control.set-tools", "control", "Advanced settings", "", &["settings.section"], D),
    s("control.ph-monitors", "control", "Monitors row", "", &["main"], P),
    s("control.statusbar", "control", "Status bar", "", &["main"], D),
    // Status bar items: what the bar along the bottom of the window shows for the current chat.
    s("statusitem.branch", "statusitem", "Branch", "The Git branch the chat works on", STATUS_START, D),
    s("statusitem.folder", "statusitem", "Folder", "The chat's main folder", STATUS_START, D),
    s("statusitem.model", "statusitem", "Model", "The model the chat uses", STATUS_END, D),
    s(
        "statusitem.context",
        "statusitem",
        "Context used",
        "How much of the model's context the chat has used",
        STATUS_END,
        D,
    ),
    s("statusitem.cpu", "statusitem", "CPU", "How busy this computer's processor is", STATUS_END, D),
    // Commands: the command palette's fixed entries.
    s("command.new-chat", "command", "New agent", "Start a new chat with an agent", PALETTE, D),
    s("command.new-terminal", "command", "New terminal", "Open a shell in a new pane", PALETTE, D),
    s(
        "command.go-artifacts",
        "command",
        "Go to Library",
        "Files, pictures and other artifacts your chats made",
        PALETTE,
        D,
    ),
    s("command.go-skills", "command", "Go to Skills", "Installed skills and the skill catalog", PALETTE, D),
    s("command.go-models", "command", "Go to Models", "Local and cloud models, providers and downloads", PALETTE, D),
    s(
        "command.go-modelserver",
        "command",
        "Go to Model Server",
        "Run local models for other apps on this machine",
        PALETTE,
        D,
    ),
    s("command.go-connectors", "command", "Go to Connectors", "MCP servers and app integrations", PALETTE, D),
    s("command.go-plugins", "command", "Go to Plugins", "Installed plugins and their access", PALETTE, D),
    s("command.go-memory", "command", "Go to Memory", "Global and per-project memory", PALETTE, D),
    s("command.go-fleet", "command", "Go to Fleet", "Every connected machine and what it is running", PALETTE, D),
    s("command.go-settings", "command", "Go to Settings", "Every preference, in one page", PALETTE, D),
    s(
        "command.refresh-chat",
        "command",
        "Refresh this chat",
        "Read the open chat again, as pulling it up does",
        PALETTE,
        D,
    ),
    s(
        "command.toggle-context",
        "command",
        "Toggle context panel",
        "Show or hide the panel beside the chat",
        PALETTE,
        D,
    ),
    s("command.feedback", "command", "Send feedback", "Report a bug or share an idea with the Nekko team", PALETTE, D),
    s(
        "command.whats-new",
        "command",
        "What's new",
        "The changes in this version, and the full release notes",
        PALETTE,
        D,
    ),
    s("command.what-shows", "command", "Choose what shows", "Show or hide each part of a chat", PALETTE, D),
    s("command.hypergate", "command", "Hypergate", "Open or connect the Hypergate daemon", PALETTE, D),
    // Overlays: sheets and dialogs over the window.
    s("overlay.palette", "overlay", "Command palette", "Search and run commands", OVERLAY, D),
    s("overlay.setup", "overlay", "Setup", "The first-run setup", OVERLAY, DP),
    s("overlay.feedback", "overlay", "Feedback", "Send feedback to the Nekko team", OVERLAY, D),
    s("overlay.whats-new", "overlay", "What's new", "Release notes for this version", OVERLAY, D),
    s("overlay.step-up", "overlay", "Confirm it's you", "Asked before a guarded action on a computer", OVERLAY, DP),
];

/// One entry in the registry.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SurfaceEntry {
    pub id: String,
    /// `view`, `pane`, `monitor`, `panel`, `control`, `statusitem`, `command`, `overlay` or `layout`.
    pub kind: &'static str,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    /// Where it may sit; the first is where it goes unless moved.
    pub slots: Vec<String>,
    pub platforms: Vec<String>,
    /// The plugin it came from; absent for official surfaces.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from: Option<Origin>,
    /// A plugin surface's entry file on disk.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<PathBuf>,
    /// A plugin panel's, monitor's, status bar item's or layout's page inside its package, as its frame loads it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entry: Option<String>,
    /// A layout that names a built-in arrangement instead of a page (`editor`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arrangement: Option<String>,
}

impl SurfaceEntry {
    pub fn allows(&self, slot: &str) -> bool {
        self.slots.iter().any(|s| s == slot)
    }
}

fn official_entry(o: &Official) -> SurfaceEntry {
    SurfaceEntry {
        id: o.id.to_string(),
        kind: o.kind,
        label: o.label.to_string(),
        hint: (!o.hint.is_empty()).then(|| o.hint.to_string()),
        slots: o.slots.iter().map(|s| s.to_string()).collect(),
        platforms: o.platforms.iter().map(|s| s.to_string()).collect(),
        from: None,
        path: None,
        entry: None,
        arrangement: None,
    }
}

/// The official surfaces.
pub fn official_surfaces() -> Vec<SurfaceEntry> {
    OFFICIAL.iter().map(official_entry).collect()
}

/// A plugin's panel, monitor, status bar item, command or layout as a registry entry; other
/// pieces are not surfaces. A layout draws the Agents page's main area (#4336).
pub fn plugin_surface(c: &Contribution) -> Option<SurfaceEntry> {
    let (kind, slots) = match c.kind {
        "panel" | "monitor" | "statusitem" => {
            let slots =
                c.detail.get("slots")?.as_array()?.iter().filter_map(|s| s.as_str()).map(String::from).collect();
            (c.kind, slots)
        }
        "command" => ("command", vec!["palette".to_string()]),
        "layout" => ("layout", vec!["main".to_string()]),
        _ => return None,
    };
    Some(SurfaceEntry {
        id: c.id.clone(),
        kind,
        label: c.label.clone().unwrap_or_else(|| c.part.clone()),
        hint: c.detail.get("shortcut").and_then(|s| s.as_str()).map(|s| format!("Shortcut {s}")),
        slots,
        platforms: vec!["desktop".to_string()],
        from: Some(c.from.clone()),
        path: c.path.clone(),
        entry: c.detail.get("entry").and_then(|e| e.as_str()).map(String::from),
        arrangement: c.detail.get("arrangement").and_then(|a| a.as_str()).map(String::from),
    })
}

/// The whole registry: the official surfaces, then what the plugins that are
/// on add, in the order `Store::contributions` lists them.
pub fn surfaces(contributions: &[Contribution]) -> Vec<SurfaceEntry> {
    let mut out = official_surfaces();
    out.extend(contributions.iter().filter_map(plugin_surface));
    out
}

/// Whether `surface` may sit in `slot`. An id the registry doesn't know may sit nowhere.
pub fn allowed(registry: &[SurfaceEntry], surface: &str, slot: &str) -> bool {
    registry.iter().any(|e| e.id == surface && e.allows(slot))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn official_ids_are_unique_and_their_slots_and_kinds_exist() {
        let mut seen = std::collections::BTreeSet::new();
        for o in OFFICIAL {
            assert!(seen.insert(o.id), "{} twice", o.id);
            assert!(KINDS.contains(&o.kind), "{}: kind {}", o.id, o.kind);
            assert!(o.id.starts_with(&format!("{}.", o.kind)), "{} should start with {}.", o.id, o.kind);
            assert!(!o.id.contains(':'), "{}: official ids never contain ':'", o.id);
            assert!(!o.slots.is_empty() && o.slots.iter().all(|s| is_slot(s)), "{}: slots {:?}", o.id, o.slots);
        }
        for s in PANEL_SLOTS.iter().chain(MONITOR_SLOTS) {
            assert!(is_slot(s));
        }
    }

    #[test]
    fn allowed_checks_the_slot_and_refuses_unknown_ids() {
        let r = official_surfaces();
        assert!(allowed(&r, "control.effort", "titlebar.end"));
        assert!(!allowed(&r, "control.effort", "rail"));
        assert!(!allowed(&r, "view.nothing", "main"));
    }

    #[test]
    fn the_status_bar_has_two_slots_and_official_items_in_them() {
        assert!(is_slot("statusbar.start") && is_slot("statusbar.end"));
        let r = official_surfaces();
        let first = |id: &str| r.iter().find(|e| e.id == id).and_then(|e| e.slots.first().cloned());
        assert_eq!(first("statusitem.branch").as_deref(), Some("statusbar.start"));
        assert_eq!(first("statusitem.cpu").as_deref(), Some("statusbar.end"));
        assert!(allowed(&r, "statusitem.cpu", "statusbar.start"));
        assert!(!allowed(&r, "statusitem.cpu", "rail"));
        // Only a plugin's status bar items sit in the bar: panels and monitors stay out of its slots.
        assert!(STATUS_ITEM_SLOTS.iter().all(|s| is_slot(s) && s.starts_with("statusbar.")));
        assert!(!PANEL_SLOTS.iter().chain(MONITOR_SLOTS).any(|s| s.starts_with("statusbar.")));
    }

    #[test]
    fn a_plugin_status_item_is_a_surface_in_the_bar() {
        let c = Contribution {
            kind: "statusitem",
            id: "com.example.ci:builds".into(),
            part: "builds".into(),
            label: Some("Builds".into()),
            path: None,
            detail: serde_json::json!({ "id": "builds", "label": "Builds", "entry": "s.html",
                "slots": ["statusbar.end", "statusbar.start"] }),
            from: Origin {
                plugin: "com.example.ci".into(),
                name: "CI".into(),
                version: "1.0.0".into(),
                level: crate::Level::Mod,
                verified: false,
            },
        };
        let e = plugin_surface(&c).unwrap();
        assert_eq!((e.kind, e.entry.as_deref()), ("statusitem", Some("s.html")));
        assert_eq!(e.slots, STATUS_ITEM_SLOTS.iter().rev().map(|s| s.to_string()).collect::<Vec<_>>());
    }

    #[test]
    fn a_plugin_layout_is_a_surface_for_the_main_area() {
        let c = Contribution {
            kind: "layout",
            id: "com.example.grid:main".into(),
            part: "main".into(),
            label: Some("Grid".into()),
            path: None,
            detail: serde_json::json!({ "id": "main", "label": "Grid", "entry": "layout/index.html" }),
            from: Origin {
                plugin: "com.example.grid".into(),
                name: "Grid".into(),
                version: "1.0.0".into(),
                level: crate::Level::Mod,
                verified: false,
            },
        };
        let e = plugin_surface(&c).unwrap();
        assert_eq!(
            (e.kind, e.slots.clone(), e.entry.as_deref()),
            ("layout", vec!["main".to_string()], Some("layout/index.html"))
        );
        assert!(allowed(&surfaces(&[c]), "com.example.grid:main", "main"));
    }

    #[test]
    fn a_layout_naming_a_built_in_arrangement_has_no_page() {
        let c = Contribution {
            kind: "layout",
            id: "nekko.ide:editor".into(),
            part: "editor".into(),
            label: Some("IDE".into()),
            path: None,
            detail: serde_json::json!({ "id": "editor", "label": "IDE", "arrangement": "editor" }),
            from: Origin {
                plugin: "nekko.ide".into(),
                name: "IDE".into(),
                version: "1.1.0".into(),
                level: crate::Level::Mod,
                verified: true,
            },
        };
        let e = plugin_surface(&c).unwrap();
        assert_eq!((e.entry, e.arrangement.as_deref()), (None, Some("editor")));
    }
}
