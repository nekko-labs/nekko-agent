//! Where each piece came from (#4325, spec `platform/plugins`).
//!
//! Everything a plugin adds is listed here with the plugin it came from, and
//! nothing else adds plugin pieces: skills, commands, hooks, themes,
//! connectors and surfaces all read [`Store::contributions`]. The list is
//! computed from the plugins that are on each time it is read, so turning a
//! plugin off, removing it or starting in safe mode takes everything it added
//! away at once, with nothing left behind in the person's own settings.
//!
//! A piece's id is `<plugin id>:<part id>`, which can't clash with the
//! person's own (those never hold a `:` after a reverse-DNS id) and names the
//! plugin wherever the piece shows up: [`origin_of`] reads it back.
//!
//! The plugin log (`plugins/log.jsonl`) records each install, update, switch
//! and removal under the plugin's id and name.

use crate::checks::{is_part_id, is_plugin_id};
use crate::manifest::{Level, Manifest};
use crate::store::{Installed, Store};
use serde::Serialize;
use serde_json::{Value, json};
use std::io::Write;
use std::path::{Path, PathBuf};

/// The plugin a piece came from.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Origin {
    pub plugin: String,
    pub name: String,
    pub version: String,
    pub level: Level,
    pub verified: bool,
}

/// One piece a plugin adds.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Contribution {
    /// `theme`, `pieces`, `savedPrompt`, `panel`, `monitor`, `statusitem`, `command`, `settings`, `layout`, `skill`, `hook` or `connector`.
    pub kind: &'static str,
    /// `<plugin id>:<part id>`.
    pub id: String,
    /// The id inside the plugin.
    pub part: String,
    /// What people see, when the manifest names it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// The file or folder on disk it is read from, when it has one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<PathBuf>,
    /// The manifest's entry for it, as written.
    pub detail: Value,
    pub from: Origin,
}

/// The id a plugin's piece goes by everywhere: `<plugin id>:<part id>`.
pub fn qualified_id(plugin: &str, part: &str) -> String {
    format!("{plugin}:{part}")
}

/// The plugin id and part id in a piece's id, when it came from a plugin.
pub fn origin_of(id: &str) -> Option<(&str, &str)> {
    let (plugin, part) = id.split_once(':')?;
    (is_plugin_id(plugin) && is_part_id(part)).then_some((plugin, part))
}

/// The pieces one plugin adds, read from its manifest. `dir` is its folder.
pub fn contributions_of(p: &Installed, m: &Manifest, dir: &Path) -> Vec<Contribution> {
    let from = Origin {
        plugin: p.id.clone(),
        name: p.name.clone(),
        version: p.version.clone(),
        level: p.level,
        verified: p.verified,
    };
    let file = |rel: &str| Some(rel.split('/').fold(dir.to_path_buf(), |acc, part| acc.join(part)));
    let mut out = Vec::new();
    let mut add = |kind: &'static str, part: String, label: Option<String>, path: Option<PathBuf>, detail: Value| {
        out.push(Contribution { kind, id: qualified_id(&p.id, &part), part, label, path, detail, from: from.clone() });
    };
    let c = &m.contributes;
    for t in &c.themes {
        add("theme", t.id.clone(), Some(t.label.clone()), None, json!(t));
    }
    if !c.pieces.is_empty() {
        add("pieces", "pieces".into(), None, None, Value::Object(c.pieces.clone()));
    }
    for s in &c.saved_prompts {
        add("savedPrompt", s.id.clone(), Some(s.label.clone()), None, json!(s));
    }
    for l in &c.languages {
        add("language", l.id.clone(), Some(l.label.clone()), file(&l.file), json!(l));
    }
    for (kind, list) in [("panel", &c.panels), ("monitor", &c.monitors), ("statusitem", &c.status_items)] {
        for s in list {
            add(kind, s.id.clone(), Some(s.label.clone()), file(&s.entry), json!(s));
        }
    }
    for cmd in &c.commands {
        add("command", cmd.id.clone(), Some(cmd.label.clone()), None, json!(cmd));
    }
    if let Some(page) = &c.settings {
        add("settings", "settings".into(), Some(p.name.clone()), file(page), json!(page));
    }
    for l in &c.layouts {
        add("layout", l.id.clone(), Some(l.label.clone()), l.entry.as_deref().and_then(file), json!(l));
    }
    for s in &c.skills {
        let part = s.path.rsplit('/').next().unwrap_or(&s.path).to_string();
        add("skill", part, None, file(&s.path), json!(s));
    }
    // A hook runs from the plugin's folder, so it can run the scripts the plugin ships.
    for h in &c.hooks {
        add("hook", h.id.clone(), h.name.clone(), Some(dir.to_path_buf()), json!(h));
    }
    // A local connector's program starts in the plugin's folder, so it can run files the plugin ships.
    for k in &c.connectors {
        let at = k.is_local().then(|| dir.to_path_buf());
        add("connector", k.id.clone(), Some(k.name.clone()), at, json!(k));
    }
    out
}

/// Every piece the plugins that are on add, and the plugins whose manifest no longer reads.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Contributions {
    pub items: Vec<Contribution>,
    /// `<plugin id>: <why>` for each plugin left out because its files are damaged.
    pub problems: Vec<String>,
}

/// One line of the plugin log.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEvent {
    pub at: u64,
    /// `installed`, `updated`, `enabled`, `disabled`, `removed` or `toolRun`.
    pub event: String,
    pub plugin: String,
    pub name: String,
    pub version: String,
    pub level: Level,
    /// For `toolRun`: the tool, what it touched (no file contents or command
    /// arguments beyond the program), the answer and whether it failed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<Value>,
}

/// Whether this engine started in safe mode (`NEKKO_SAFE_MODE=1`), with every plugin off.
pub fn safe_mode() -> bool {
    std::env::var("NEKKO_SAFE_MODE").is_ok_and(|v| v == "1" || v.eq_ignore_ascii_case("true"))
}

/// When the log passes this, it becomes `log.1.jsonl`.
pub const LOG_MAX_BYTES: u64 = 256 * 1024;
const LOG_FILE: &str = "log.jsonl";
const OLD_LOG_FILE: &str = "log.1.jsonl";

impl Store {
    /// Every piece added by a plugin that is on. In safe mode, none.
    pub fn contributions(&self, safe_mode: bool) -> Result<Contributions, String> {
        let mut out = Contributions::default();
        for p in self.active(safe_mode)? {
            match self.manifest(&p) {
                Ok(m) => out.items.extend(contributions_of(&p, &m, &self.plugin_dir(&p))),
                Err(e) => out.problems.push(e),
            }
        }
        Ok(out)
    }

    /// Appends an event to the plugin log. A log that can't be written never stops the action itself.
    pub(crate) fn log(&self, event: &str, p: &Installed) {
        self.log_line(event, p, None);
    }

    /// Logs one tool run a plugin asked for (decision 0033), under its name.
    pub fn log_tool_run(&self, p: &Installed, detail: Value) {
        self.log_line("toolRun", p, Some(detail));
    }

    fn log_line(&self, event: &str, p: &Installed, detail: Option<Value>) {
        let mut line = json!({
            "at": crate::store::now_ms(),
            "event": event,
            "plugin": p.id,
            "name": p.name,
            "version": p.version,
            "level": p.level,
        });
        if let Some(d) = detail {
            line["detail"] = d;
        }
        let path = self.root().join(LOG_FILE);
        if std::fs::metadata(&path).is_ok_and(|m| m.len() > LOG_MAX_BYTES) {
            let _ = std::fs::rename(&path, self.root().join(OLD_LOG_FILE));
        }
        let _ = std::fs::create_dir_all(self.root());
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
            let _ = writeln!(f, "{line}");
        }
    }

    /// The plugin log, newest first, at most `limit` events. Lines that don't read are skipped.
    pub fn log_events(&self, limit: usize) -> Vec<LogEvent> {
        let mut out = Vec::new();
        for file in [LOG_FILE, OLD_LOG_FILE] {
            let text = std::fs::read_to_string(self.root().join(file)).unwrap_or_default();
            out.extend(text.lines().rev().filter_map(event_from));
            if out.len() >= limit {
                break;
            }
        }
        out.truncate(limit);
        out
    }
}

fn event_from(line: &str) -> Option<LogEvent> {
    let v: Value = serde_json::from_str(line).ok()?;
    let s = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    Some(LogEvent {
        at: v.get("at")?.as_u64()?,
        event: s("event")?,
        plugin: s("plugin")?,
        name: s("name").unwrap_or_default(),
        version: s("version").unwrap_or_default(),
        level: Level::parse(&s("level")?)?,
        detail: v.get("detail").filter(|d| d.is_object()).cloned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_plugin_piece_names_its_plugin() {
        assert_eq!(qualified_id("com.example.x", "review"), "com.example.x:review");
        assert_eq!(origin_of("com.example.x:review"), Some(("com.example.x", "review")));
        assert_eq!(origin_of("review"), None);
        assert_eq!(origin_of("superpowers:brainstorm"), None, "a Claude Code plugin id is not reverse-DNS");
        assert_eq!(origin_of("com.example.x:../up"), None);
    }
}
