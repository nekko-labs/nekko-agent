//! `nekko.json`, format 2: read, checked, and given its level.
//!
//! Nothing here panics on bad input: a bad manifest is a list of
//! plain-language errors, all of them at once, so an author can fix the lot.

use crate::checks::{hidden_char, is_host, is_part_id, is_plugin_id, is_semver, safe_package_path};
use serde::Serialize;
use serde_json::{Map, Value};
use std::collections::BTreeMap;

/// The manifest's file name at the root of the zip.
pub const MANIFEST_FILE: &str = "nekko.json";
/// The optional signatures file at the root of the zip.
pub const SIGNATURES_FILE: &str = "SIGNATURES";
/// The largest a package may be, unpacked.
pub const MAX_PACKAGE_BYTES: u64 = 20 * 1024 * 1024;
/// The manifest format this crate reads.
pub const FORMAT: u64 = 2;
/// The one kind of package.
pub const KIND: &str = "plugin";

/// Permissions a plugin may ask for. `tools:run` makes it Full access; any other makes it at least a Mod.
pub const PERMISSIONS: &[&str] = &[
    "chats:read",
    "chats:content",
    "chats:write",
    "hardware:read",
    "usage:read",
    "network",
    "files:read",
    "files:write",
    "tools:run",
];
/// Where a plugin's interface pieces can appear. The engine side works everywhere.
pub const PLATFORMS: &[&str] = &["desktop", "phone"];
/// The hook events a plugin can add, the same as a person's own hooks in settings.
pub const HOOK_EVENTS: &[&str] = &["PreToolUse", "PostToolUse", "TurnEnd"];

/// Where a kind of contribution goes. Every kind has one, so a new kind can't ship unclassified.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Placement {
    /// The level the kind puts a plugin at.
    Level(Level),
    /// A connector's level comes from the connector itself (`Connector::level`), not from this table.
    Connector,
}

impl Placement {
    /// The level this placement puts a plugin at, if it raises one.
    pub fn level(self) -> Option<Level> {
        match self {
            Placement::Level(level) => Some(level),
            Placement::Connector => None,
        }
    }
}

/// What Nekko always shows, whatever a plugin says: a plugin may not hide these pieces.
/// `asks` is the Approvals piece, where the agent's questions about a tool appear (#5456).
pub const ALWAYS_SHOWN_PIECES: &[&str] = &["asks"];

/// Status bar items one plugin may add. Each one's page runs for as long as the bar shows.
pub const MAX_STATUS_ITEMS: usize = 3;

/// Every key `contributes` may hold, in the order the schema and the types list them,
/// with where each one goes.
pub const CONTRIBUTIONS: &[(&str, Placement)] = &[
    ("themes", Placement::Level(Level::Style)),
    ("pieces", Placement::Level(Level::Style)),
    ("savedPrompts", Placement::Level(Level::Style)),
    ("languages", Placement::Level(Level::Style)),
    ("panels", Placement::Level(Level::Mod)),
    ("monitors", Placement::Level(Level::Mod)),
    ("statusItems", Placement::Level(Level::Mod)),
    ("commands", Placement::Level(Level::Mod)),
    ("settings", Placement::Level(Level::Mod)),
    ("layouts", Placement::Level(Level::Mod)),
    ("skills", Placement::Level(Level::Mod)),
    ("hooks", Placement::Level(Level::Full)),
    ("connectors", Placement::Connector),
];

const TOP_LEVEL_KEYS: &[&str] = &[
    "$schema",
    "format",
    "kind",
    "id",
    "name",
    "version",
    "description",
    "author",
    "license",
    "engines",
    "platforms",
    "level",
    "permissions",
    "network",
    "contributes",
];
const MAX_TEXT: usize = 10_000;
const MAX_LABEL: usize = 200;
const MAX_ITEMS: usize = 200;
const MAX_COMMAND: usize = 2_000;
const MAX_HOOK_TIMEOUT_MS: u64 = 600_000;

/// How much a plugin can do, lowest first. The derived order is the risk order.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    /// Safe, styling only.
    Style,
    /// Runs in a sandbox, asks for permissions.
    Mod,
    /// Runs code on the computer, can be harmful.
    Full,
}

/// Every level, lowest first.
pub const LEVELS: &[Level] = &[Level::Style, Level::Mod, Level::Full];

impl Level {
    /// The value in `nekko.json` and the RPC.
    pub fn as_str(self) -> &'static str {
        match self {
            Level::Style => "style",
            Level::Mod => "mod",
            Level::Full => "full",
        }
    }

    /// The level's name as people see it.
    pub fn name(self) -> &'static str {
        match self {
            Level::Style => "Style",
            Level::Mod => "Mod",
            Level::Full => "Full access",
        }
    }

    /// The badge's plain words.
    pub fn badge(self) -> &'static str {
        match self {
            Level::Style => "Safe, styling only",
            Level::Mod => "Runs in a sandbox, asks for permissions",
            Level::Full => "Runs code on your computer, can be harmful",
        }
    }

    /// The level for its `nekko.json` value.
    pub fn parse(s: &str) -> Option<Level> {
        LEVELS.iter().copied().find(|l| l.as_str() == s)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Author {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Engines {
    /// A version range of Nekko Agent the plugin works with.
    #[serde(rename = "nekko-agent", skip_serializing_if = "Option::is_none")]
    pub nekko_agent: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Network {
    pub hosts: Vec<String>,
}

/// Colours a theme may set besides its accents, in the order the schema lists them.
pub const THEME_TOKENS: &[&str] = &["paper", "surface", "surface2", "ink", "inkSoft", "inkFaint", "line"];

/// The shape choices a theme may make besides colours: key, then the fixed values it accepts.
/// The first value of each is what Nekko does today (`arrangement` has no default: leaving it out
/// is Nekko's own). Never free text, so a theme stays Style. `arrangement` is kept for the IDE theme
/// of 1.0.0, and goes with the IDE's move to a layout (#5471).
pub const THEME_SHAPES: &[(&str, &[&str])] = &[
    ("font", &["geist", "geist-mono"]),
    ("corners", &["round", "small", "square"]),
    ("density", &["comfortable", "compact"]),
    ("panes", &["floating", "flat"]),
    // A fixed built-in arrangement of Nekko's own parts (#4960): `editor` is chats as tabs, the message
    // box as a bottom panel and the status bar. One at a time; the desktop derives it, never saves it.
    ("arrangement", &["editor"]),
];

/// The built-in arrangements of Nekko's own parts (#4960), which a layout may name in place of an
/// `entry` page: `editor` is chats as tabs, the message box as a bottom panel and the status bar.
/// A layout that names one has no code of its own, and is Mod all the same (decision 0189).
pub const LAYOUT_ARRANGEMENTS: &[&str] = &["editor"];

/// A theme preset, shown next to the built-in themes and applied like them.
/// Every colour is a 6-digit hex value, so nothing else can reach the page's styles.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Theme {
    pub id: String,
    pub label: String,
    /// `light` or `dark`: the mode the theme is made for.
    pub mode: String,
    pub accent: String,
    pub accent2: String,
    /// 1 to 4 colours for its swatch; the accents when the manifest gives none.
    pub swatch: Vec<String>,
    /// Surface and ink colours, by token name (`paper`, `inkSoft`…).
    #[serde(flatten)]
    pub tokens: BTreeMap<String, String>,
    /// Shape choices by key (`font`, `corners`, `density`, `panes`, `arrangement`), from `THEME_SHAPES`.
    #[serde(flatten)]
    pub shape: BTreeMap<String, String>,
}

/// Whether `s` is a `#rrggbb` colour.
pub fn is_hex_colour(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|c| c.is_ascii_hexdigit())
}

/// A saved prompt: text the person picks and sends themselves.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SavedPrompt {
    pub id: String,
    pub label: String,
    pub text: String,
}

/// A language of the app (#5467): a JSON file that maps the app's English texts to this language.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Language {
    /// Its two or three letter code, like `it`.
    pub id: String,
    /// Its name in the language itself, like `Italiano`.
    pub label: String,
    /// The JSON file inside the package ([`crate::language`]).
    pub file: String,
}

/// The languages Nekko ships. A plugin adds others; it doesn't replace these.
pub const SHIPPED_LANGUAGES: &[&str] = &["en", "es", "fr", "de", "pt", "ja", "zh"];

/// A panel or dock monitor drawn in the sandboxed frame.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Surface {
    pub id: String,
    pub label: String,
    /// Where it may sit, by surface-registry slot id.
    pub slots: Vec<String>,
    /// The page the frame loads, inside the package.
    pub entry: String,
}

/// A command palette entry.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Command {
    pub id: String,
    pub label: String,
    pub shortcut: Option<String>,
}

/// A layout: either a whole page drawn in the sandboxed frame (`entry`), or one of Nekko's built-in
/// arrangements (`arrangement`). Exactly one of the two.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Layout {
    pub id: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entry: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arrangement: Option<String>,
}

/// A skill: a folder in the package holding a `SKILL.md`.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Skill {
    pub path: String,
}

/// A hook, shaped like a person's own hook rules in settings.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hook {
    pub id: String,
    pub event: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// A regular expression on the tool name; none matches every tool. Ignored for TurnEnd.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matcher: Option<String>,
    /// The shell command, run from the plugin's folder.
    pub command: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<u64>,
    /// The JSON the hook reads on stdin: Nekko's (the default) or `claude-code`,
    /// the shape Claude Code hooks expect (`tool_name`, `tool_input`, …), for
    /// hooks brought over from a Claude Code plugin (#4331).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stdin: Option<String>,
}

/// The `stdin` shapes a hook may ask for.
pub const HOOK_STDIN: &[&str] = &["nekko", "claude-code"];

/// A connector (an MCP server) the plugin brings. Installed and listed under Connectors.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Connector {
    pub id: String,
    pub name: String,
    /// The program to run for a local server. A local connector runs code on the computer.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<String>,
    /// The HTTPS endpoint of a remote server.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

impl Connector {
    /// Whether this connector runs a program on the computer.
    pub fn is_local(&self) -> bool {
        self.command.is_some()
    }

    /// The level this connector puts its plugin at: a local one runs a program on the
    /// computer (Full access), a remote one talks to a host (Mod). Decision 0157, #5455.
    pub fn level(&self) -> Level {
        if self.is_local() { Level::Full } else { Level::Mod }
    }

    /// The host a remote connector talks to, like `mcp.example.com`.
    pub fn host(&self) -> Option<String> {
        let url = self.url.as_deref()?;
        let rest = url.strip_prefix("https://").unwrap_or(url);
        rest.split(['/', '?', '#']).next().filter(|h| !h.is_empty()).map(str::to_string)
    }
}

/// A connector as its badge shows it (decision 0157): local, or remote and the host it talks to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorSummary {
    pub id: String,
    pub name: String,
    /// It runs a program on the computer.
    pub local: bool,
    /// The host a remote connector talks to.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
}

/// The connectors a plugin brings, for its badges.
pub fn connector_summary(contributes: &Contributes) -> Vec<ConnectorSummary> {
    contributes
        .connectors
        .iter()
        .map(|c| ConnectorSummary { id: c.id.clone(), name: c.name.clone(), local: c.is_local(), host: c.host() })
        .collect()
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Contributes {
    pub themes: Vec<Theme>,
    /// Which pieces of the interface show, by What shows piece id.
    pub pieces: Map<String, Value>,
    pub saved_prompts: Vec<SavedPrompt>,
    pub languages: Vec<Language>,
    pub panels: Vec<Surface>,
    pub monitors: Vec<Surface>,
    /// Items in the status bar: a page that only gives Nekko the text to draw (#4976).
    pub status_items: Vec<Surface>,
    pub commands: Vec<Command>,
    /// The page of the plugin's own settings section.
    pub settings: Option<String>,
    pub layouts: Vec<Layout>,
    pub skills: Vec<Skill>,
    pub hooks: Vec<Hook>,
    pub connectors: Vec<Connector>,
}

impl Contributes {
    fn has(&self, key: &str) -> bool {
        match key {
            "themes" => !self.themes.is_empty(),
            "pieces" => !self.pieces.is_empty(),
            "savedPrompts" => !self.saved_prompts.is_empty(),
            "languages" => !self.languages.is_empty(),
            "panels" => !self.panels.is_empty(),
            "monitors" => !self.monitors.is_empty(),
            "statusItems" => !self.status_items.is_empty(),
            "commands" => !self.commands.is_empty(),
            "settings" => self.settings.is_some(),
            "layouts" => !self.layouts.is_empty(),
            "skills" => !self.skills.is_empty(),
            "hooks" => !self.hooks.is_empty(),
            "connectors" => !self.connectors.is_empty(),
            _ => false,
        }
    }
}

/// A checked manifest. `level` is computed, never taken on trust.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Manifest {
    pub format: u64,
    pub kind: &'static str,
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author: Option<Author>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub license: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub engines: Option<Engines>,
    pub platforms: Vec<String>,
    pub level: Level,
    pub permissions: Vec<String>,
    pub network: Network,
    pub contributes: Contributes,
}

/// One reason a plugin sits at a level, for the consent sheet: "hooks" make it Full access.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct LevelReason {
    pub level: Level,
    /// What causes it, in plain words ("hooks", "the tools:run permission").
    pub because: String,
}

/// Why a plugin sits where it does, highest first. Empty means a plugin that adds nothing but connectors.
pub fn level_reasons(contributes: &Contributes, permissions: &[String]) -> Vec<LevelReason> {
    let mut out = Vec::new();
    for (key, placement) in CONTRIBUTIONS {
        if let Some(level) = placement.level()
            && contributes.has(key)
        {
            out.push(LevelReason { level, because: plain_name(key).to_string() });
        }
    }
    // Connectors raise the level by what they run: a local one is Full access, a remote one Mod.
    if contributes.connectors.iter().any(Connector::is_local) {
        out.push(LevelReason { level: Level::Full, because: "a local connector".to_string() });
    }
    if contributes.connectors.iter().any(|c| !c.is_local()) {
        out.push(LevelReason { level: Level::Mod, because: "a remote connector".to_string() });
    }
    for p in permissions {
        let level = if p == "tools:run" { Level::Full } else { Level::Mod };
        out.push(LevelReason { level, because: format!("the {p} permission") });
    }
    // Stable: within a level, contributions first, in CONTRIBUTIONS order, then permissions.
    out.sort_by_key(|r| std::cmp::Reverse(r.level));
    out
}

/// The level a plugin's contents put it at: the highest of any contribution, connector or
/// permission. A plugin with nothing that raises a level (nothing at all, or only text) is Style.
pub fn compute_level(contributes: &Contributes, permissions: &[String]) -> Level {
    level_reasons(contributes, permissions).first().map_or(Level::Style, |r| r.level)
}

fn plain_name(key: &str) -> &'static str {
    match key {
        "themes" => "themes",
        "pieces" => "choices of what shows",
        "savedPrompts" => "saved prompts",
        "languages" => "languages",
        "panels" => "panels",
        "monitors" => "monitors",
        "statusItems" => "status bar items",
        "commands" => "commands",
        "settings" => "a settings page",
        "layouts" => "custom layouts",
        "skills" => "skills",
        "hooks" => "hooks",
        _ => "connectors",
    }
}

/// The ids of skills installed from the Marketplace, which only Nekko writes ([`crate::skill_package`]).
pub const SKILL_ID_PREFIX: &str = "skill.";

/// Reads `nekko.json` from its text.
pub fn parse_manifest(text: &str) -> Result<Manifest, Vec<String>> {
    match serde_json::from_str::<Value>(text) {
        Ok(v) => parse_manifest_value(&v),
        Err(_) => Err(vec![format!("{MANIFEST_FILE} is not valid JSON")]),
    }
}

/// Reads an already-parsed `nekko.json`.
pub fn parse_manifest_value(v: &Value) -> Result<Manifest, Vec<String>> {
    read_manifest(v, Reserved::None)
}

/// Reads the `nekko.json` of a plugin from Nekko's official catalog, or of one
/// installed from it: the only place a `nekko.` id is accepted (#4338).
pub(crate) fn parse_official_manifest(text: &str) -> Result<Manifest, Vec<String>> {
    match serde_json::from_str::<Value>(text) {
        Ok(v) => read_manifest(&v, Reserved::Nekko),
        Err(_) => Err(vec![format!("{MANIFEST_FILE} is not valid JSON")]),
    }
}

/// Reads the `nekko.json` Nekko writes for a skill from the Marketplace
/// ([`crate::skill_package`]): the only place a `skill.` id is accepted.
pub(crate) fn parse_skill_manifest(text: &str) -> Result<Manifest, Vec<String>> {
    match serde_json::from_str::<Value>(text) {
        Ok(v) => read_manifest(&v, Reserved::Skill),
        Err(_) => Err(vec![format!("{MANIFEST_FILE} is not valid JSON")]),
    }
}

/// The reserved ids a manifest may use, by where it came from.
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Reserved {
    None,
    /// `nekko.`, from Nekko's official catalog.
    Nekko,
    /// `skill.`, for a Marketplace skill Nekko packaged itself.
    Skill,
}

fn read_manifest(v: &Value, reserved: Reserved) -> Result<Manifest, Vec<String>> {
    let Some(v) = v.as_object() else {
        return Err(vec![format!("{MANIFEST_FILE} must be a JSON object")]);
    };
    let mut r = Reader { errors: Vec::new() };
    hidden_chars(&Value::Object(v.clone()), "", &mut r.errors);
    r.known_keys(v, TOP_LEVEL_KEYS, "");

    match v.get("format") {
        Some(f) if f.as_u64() == Some(FORMAT) => {}
        Some(f) if f.as_u64() == Some(1) => {
            r.err("\"format\" 1 is no longer read: use format 2, where every package is a plugin (decision 0157)")
        }
        _ => r.err("\"format\" must be 2"),
    }
    match v.get("kind") {
        None => r.err("\"kind\" is required"),
        Some(Value::String(k)) if k == KIND => {}
        Some(_) => r.err("\"kind\" must be \"plugin\""),
    }

    let id = r.text(v, "id", "\"id\"", true, 128);
    if let Some(id) = &id {
        if !is_plugin_id(id) {
            r.err("\"id\" must be reverse-DNS, like com.example.my-plugin");
        } else if id.starts_with("nekko.") && reserved != Reserved::Nekko {
            r.err("\"id\" may not start with \"nekko.\", which is reserved for Nekko Labs");
        } else if id.starts_with(SKILL_ID_PREFIX) && reserved != Reserved::Skill {
            r.err("\"id\" may not start with \"skill.\", which is reserved for skills from the Marketplace");
        }
    }
    let name = r.text(v, "name", "\"name\"", true, 100);
    let version = r.text(v, "version", "\"version\"", true, 64);
    if version.as_deref().is_some_and(|s| !is_semver(s)) {
        r.err("\"version\" must be semver, like 1.2.0");
    }
    let description = r.text(v, "description", "\"description\"", false, MAX_TEXT);
    let license = r.text(v, "license", "\"license\"", false, 100);

    let author = v.get("author").and_then(|a| {
        let ok = a.as_object().filter(|a| {
            a.keys().all(|k| k == "name" || k == "url")
                && a.get("name")
                    .and_then(Value::as_str)
                    .is_some_and(|n| !n.trim().is_empty() && n.chars().count() <= 200)
                && a.get("url").is_none_or(|u| u.as_str().is_some_and(|u| u.chars().count() <= 500))
        });
        match ok {
            Some(a) => Some(Author {
                name: a["name"].as_str().unwrap_or_default().to_string(),
                url: a.get("url").and_then(Value::as_str).map(str::to_string),
            }),
            None => {
                r.err("\"author\" must be { name, url? }");
                None
            }
        }
    });

    let engines = v.get("engines").and_then(|e| {
        let ok = e.as_object().filter(|e| {
            e.keys().all(|k| k == "nekko-agent")
                && e.get("nekko-agent").is_none_or(|r| r.as_str().is_some_and(|r| r.chars().count() <= 100))
        });
        match ok {
            Some(e) => Some(Engines { nekko_agent: e.get("nekko-agent").and_then(Value::as_str).map(str::to_string) }),
            None => {
                r.err("\"engines\" must be { \"nekko-agent\": \"<version range>\" }");
                None
            }
        }
    });

    let mut platforms = vec!["desktop".to_string()];
    if let Some(p) = v.get("platforms") {
        match p.as_array() {
            Some(list)
                if !list.is_empty() && list.iter().all(|x| x.as_str().is_some_and(|s| PLATFORMS.contains(&s))) =>
            {
                platforms = dedup(list.iter().filter_map(Value::as_str));
            }
            _ => r.err("\"platforms\" must list \"desktop\" and/or \"phone\""),
        }
    }

    let mut permissions = Vec::new();
    if let Some(p) = v.get("permissions") {
        match p.as_array() {
            None => r.err("\"permissions\" must be a list"),
            Some(list) => {
                let bad: Vec<String> = list
                    .iter()
                    .filter(|x| !x.as_str().is_some_and(|s| PERMISSIONS.contains(&s)))
                    .map(|x| x.as_str().map_or_else(|| x.to_string(), str::to_string))
                    .collect();
                if bad.is_empty() {
                    permissions = dedup(list.iter().filter_map(Value::as_str));
                } else {
                    r.err(format!("unknown permissions: {}", bad.join(", ")));
                }
            }
        }
    }

    let mut hosts = Vec::new();
    let mut hosts_bad = false;
    if let Some(n) = v.get("network") {
        let list = n
            .as_object()
            .filter(|n| n.keys().all(|k| k == "hosts"))
            .and_then(|n| n.get("hosts"))
            .and_then(Value::as_array);
        match list {
            Some(list) if list.iter().all(|h| h.as_str().is_some_and(is_host)) => {
                hosts = dedup(list.iter().filter_map(Value::as_str));
            }
            _ => {
                hosts_bad = true;
                r.err("\"network.hosts\" must list host names, like api.example.com");
            }
        }
    }
    let wants_network = permissions.iter().any(|p| p == "network");
    if wants_network && hosts.is_empty() && !hosts_bad {
        r.err("the \"network\" permission needs at least one host in \"network.hosts\"");
    }
    if !hosts.is_empty() && !wants_network {
        r.err("\"network.hosts\" needs the \"network\" permission");
    }

    let contributes = match v.get("contributes") {
        None => Contributes::default(),
        Some(Value::Object(c)) => r.contributes(c),
        Some(_) => {
            r.err("\"contributes\" must be an object");
            Contributes::default()
        }
    };

    let computed = compute_level(&contributes, &permissions);
    let mut level = computed;
    if let Some(l) = v.get("level") {
        match l.as_str().and_then(Level::parse) {
            None => r.err("\"level\" must be one of style, mod, full"),
            Some(declared) if declared < computed => {
                let why: Vec<String> = level_reasons(&contributes, &permissions)
                    .into_iter()
                    .filter(|x| x.level == computed)
                    .map(|x| x.because)
                    .collect();
                r.err(format!(
                    "\"level\" says {}, but this plugin has {}, which make it {}",
                    declared.name(),
                    why.join(", "),
                    computed.name()
                ));
            }
            // A cautious author may ask to be shown higher than the contents need.
            Some(declared) => level = declared,
        }
    }

    if !r.errors.is_empty() {
        return Err(r.errors);
    }
    Ok(Manifest {
        format: FORMAT,
        kind: KIND,
        id: id.unwrap_or_default(),
        name: name.unwrap_or_default(),
        version: version.unwrap_or_default(),
        description,
        author,
        license,
        engines,
        platforms,
        level,
        permissions,
        network: Network { hosts },
        contributes,
    })
}

fn dedup<'a>(items: impl Iterator<Item = &'a str>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for s in items {
        if !out.iter().any(|o| o == s) {
            out.push(s.to_string());
        }
    }
    out
}

/// Every key and text in the manifest that holds a [`hidden_char`], by where it is.
fn hidden_chars(v: &Value, at: &str, errors: &mut Vec<String>) {
    let shown = |at: &str| if at.is_empty() { MANIFEST_FILE.to_string() } else { format!("\"{at}\"") };
    match v {
        Value::String(s) if s.chars().any(hidden_char) => {
            errors.push(format!("{} holds a control or direction character", shown(at)))
        }
        Value::Array(a) => {
            for (i, x) in a.iter().enumerate() {
                hidden_chars(x, &format!("{at}[{i}]"), errors);
            }
        }
        Value::Object(o) => {
            for (k, x) in o {
                let here = if at.is_empty() { k.clone() } else { format!("{at}.{k}") };
                if k.chars().any(hidden_char) {
                    errors.push(format!("a key in {} holds a control or direction character", shown(at)));
                    continue;
                }
                hidden_chars(x, &here, errors);
            }
        }
        _ => {}
    }
}

struct Reader {
    errors: Vec<String>,
}

impl Reader {
    fn err(&mut self, e: impl Into<String>) {
        self.errors.push(e.into());
    }

    fn known_keys(&mut self, obj: &Map<String, Value>, allowed: &[&str], prefix: &str) {
        for k in obj.keys() {
            if !allowed.contains(&k.as_str()) {
                self.err(format!("unknown key \"{prefix}{k}\""));
            }
        }
    }

    /// Optional or required text, trimmed non-empty and at most `max` characters.
    fn text(&mut self, obj: &Map<String, Value>, key: &str, label: &str, required: bool, max: usize) -> Option<String> {
        match obj.get(key) {
            None | Some(Value::Null) => {
                if required {
                    self.err(format!("{label} is required"));
                }
                None
            }
            Some(Value::String(s)) if !s.trim().is_empty() => {
                if s.chars().count() > max {
                    self.err(format!("{label} is longer than {max} characters"));
                    None
                } else {
                    Some(s.clone())
                }
            }
            Some(_) => {
                self.err(format!("{label} must be text"));
                None
            }
        }
    }

    fn path(&mut self, where_: &str, v: Option<&Value>, required: bool) -> Option<String> {
        match v {
            None | Some(Value::Null) => {
                if required {
                    self.err(format!("{where_} is required"));
                }
                None
            }
            Some(Value::String(p)) if safe_package_path(p) => Some(p.clone()),
            Some(_) => {
                self.err(format!("{where_} must be a path inside the package"));
                None
            }
        }
    }

    /// A list of objects, each with exactly `keys`, handed to `one` in turn.
    fn list<T>(
        &mut self,
        c: &Map<String, Value>,
        key: &str,
        keys: &[&str],
        mut one: impl FnMut(&mut Self, &str, &Map<String, Value>) -> Option<T>,
    ) -> Vec<T> {
        let mut out = Vec::new();
        let Some(v) = c.get(key) else { return out };
        let Some(list) = v.as_array() else {
            self.err(format!("\"contributes.{key}\" must be a list"));
            return out;
        };
        if list.len() > MAX_ITEMS {
            self.err(format!("\"contributes.{key}\" has more than {MAX_ITEMS} entries"));
            return out;
        }
        for (i, x) in list.iter().enumerate() {
            let where_ = format!("contributes.{key}[{i}]");
            let Some(obj) = x.as_object() else {
                self.err(format!("{where_} must be an object"));
                continue;
            };
            self.known_keys(obj, keys, &format!("{where_}."));
            if let Some(t) = one(self, &where_, obj) {
                out.push(t);
            }
        }
        out
    }

    fn part_id(&mut self, where_: &str, obj: &Map<String, Value>, seen: &mut Vec<String>) -> Option<String> {
        match obj.get("id").and_then(Value::as_str) {
            Some(id) if is_part_id(id) => {
                if seen.iter().any(|s| s == id) {
                    self.err(format!("{where_}.id \"{id}\" is used twice"));
                    return None;
                }
                seen.push(id.to_string());
                Some(id.to_string())
            }
            _ => {
                self.err(format!("{where_}.id must be lowercase letters, digits, \".\" and \"-\", up to 64"));
                None
            }
        }
    }

    fn label(&mut self, where_: &str, obj: &Map<String, Value>, key: &str) -> Option<String> {
        self.text(obj, key, &format!("{where_}.{key}"), true, MAX_LABEL)
    }

    fn surfaces(
        &mut self,
        c: &Map<String, Value>,
        key: &str,
        seen: &mut Vec<String>,
        allowed: &[&str],
    ) -> Vec<Surface> {
        self.list(c, key, &["id", "label", "slots", "entry"], |r, w, o| {
            let id = r.part_id(w, o, seen);
            let label = r.label(w, o, "label");
            let slots = match o.get("slots").and_then(Value::as_array) {
                Some(s)
                    if !s.is_empty()
                        && s.iter().all(|x| x.as_str().is_some_and(|x| !x.is_empty() && x.len() <= 64)) =>
                {
                    Some(dedup(s.iter().filter_map(Value::as_str)))
                }
                _ => {
                    r.err(format!("{w}.slots must list one or more slot ids"));
                    None
                }
            };
            // Only slots the surface registry lets a plugin fill (crate::surfaces).
            let slots = slots.and_then(|slots| match slots.iter().find(|s| !allowed.contains(&s.as_str())) {
                Some(bad) => {
                    r.err(format!(
                        "{w}.slots: \"{bad}\" is not a slot plugins can use here (use {})",
                        allowed.join(", ")
                    ));
                    None
                }
                None => Some(slots),
            });
            let entry = r.path(&format!("{w}.entry"), o.get("entry"), true);
            Some(Surface { id: id?, label: label?, slots: slots?, entry: entry? })
        })
    }

    fn contributes(&mut self, c: &Map<String, Value>) -> Contributes {
        let keys: Vec<&str> = CONTRIBUTIONS.iter().map(|(k, _)| *k).collect();
        self.known_keys(c, &keys, "contributes.");
        let mut out = Contributes::default();

        let mut seen = Vec::new();
        let mut keys = vec!["id", "label", "mode", "accent", "accent2", "swatch"];
        keys.extend(THEME_TOKENS);
        keys.extend(THEME_SHAPES.iter().map(|(k, _)| *k));
        out.themes = self.list(c, "themes", &keys, |r, w, o| {
            let id = r.part_id(w, o, &mut seen);
            let label = r.label(w, o, "label");
            let mode = match o.get("mode").and_then(Value::as_str) {
                Some(m @ ("light" | "dark")) => Some(m.to_string()),
                _ => {
                    r.err(format!("{w}.mode must be \"light\" or \"dark\""));
                    None
                }
            };
            let colour = |r: &mut Reader, key: &str, required: bool| match o.get(key) {
                None if !required => None,
                Some(Value::String(c)) if is_hex_colour(c) => Some(c.to_ascii_lowercase()),
                _ => {
                    r.err(format!("{w}.{key} must be a colour like #5a2352"));
                    None
                }
            };
            let accent = colour(r, "accent", true);
            let accent2 = colour(r, "accent2", true);
            let mut tokens = BTreeMap::new();
            for t in THEME_TOKENS {
                if let Some(c) = colour(r, t, false) {
                    tokens.insert(t.to_string(), c);
                }
            }
            let mut shape = BTreeMap::new();
            for (key, allowed) in THEME_SHAPES {
                match o.get(*key) {
                    None => {}
                    Some(Value::String(v)) if allowed.contains(&v.as_str()) => {
                        shape.insert(key.to_string(), v.clone());
                    }
                    _ => {
                        let list: Vec<String> = allowed.iter().map(|a| format!("\"{a}\"")).collect();
                        r.err(format!("{w}.{key} must be one of {}", list.join(", ")));
                    }
                }
            }
            let swatch = match o.get("swatch") {
                None => accent.iter().chain(accent2.iter()).cloned().collect(),
                Some(Value::Array(list))
                    if (1..=4).contains(&list.len()) && list.iter().all(|c| c.as_str().is_some_and(is_hex_colour)) =>
                {
                    list.iter().filter_map(Value::as_str).map(str::to_ascii_lowercase).collect()
                }
                Some(_) => {
                    r.err(format!("{w}.swatch must list 1 to 4 colours like #5a2352"));
                    Vec::new()
                }
            };
            Some(Theme {
                id: id?,
                label: label?,
                mode: mode?,
                accent: accent?,
                accent2: accent2?,
                swatch,
                tokens,
                shape,
            })
        });

        match c.get("pieces") {
            None => {}
            Some(Value::Object(p))
                if p.len() <= MAX_ITEMS && p.iter().all(|(k, v)| is_part_id(k) && v.is_boolean()) =>
            {
                for id in ALWAYS_SHOWN_PIECES {
                    if p.get(*id) == Some(&Value::Bool(false)) {
                        self.err(format!(
                            "\"contributes.pieces\" can't hide \"{id}\": the agent's questions always show"
                        ));
                    }
                }
                out.pieces = p.clone();
            }
            Some(_) => self.err("\"contributes.pieces\" must map piece ids to true (show) or false (hide)"),
        }

        let mut seen = Vec::new();
        out.saved_prompts = self.list(c, "savedPrompts", &["id", "label", "text"], |r, w, o| {
            let id = r.part_id(w, o, &mut seen);
            let label = r.label(w, o, "label");
            let text = r.text(o, "text", &format!("{w}.text"), true, MAX_TEXT);
            Some(SavedPrompt { id: id?, label: label?, text: text? })
        });

        let mut seen: Vec<String> = Vec::new();
        out.languages = self.list(c, "languages", &["id", "label", "file"], |r, w, o| {
            let id = match o.get("id").and_then(Value::as_str) {
                Some(c) if SHIPPED_LANGUAGES.contains(&c) => {
                    r.err(format!("{w}.id: Nekko already speaks \"{c}\""));
                    None
                }
                Some(c) if (2..=3).contains(&c.len()) && c.bytes().all(|b| b.is_ascii_lowercase()) => {
                    if seen.iter().any(|s| s == c) {
                        r.err(format!("{w}.id \"{c}\" is used twice"));
                    }
                    seen.push(c.to_string());
                    Some(c.to_string())
                }
                _ => {
                    r.err(format!("{w}.id must be a language code of two or three letters, like \"it\""));
                    None
                }
            };
            let label = r.label(w, o, "label");
            let file = r.path(&format!("{w}.file"), o.get("file"), true);
            if file.as_deref().is_some_and(|f| !f.ends_with(".json")) {
                r.err(format!("{w}.file must be a .json file"));
            }
            Some(Language { id: id?, label: label?, file: file? })
        });

        // Panels, monitors and status bar items share one id space: all are surfaces in the registry.
        let mut seen = Vec::new();
        out.panels = self.surfaces(c, "panels", &mut seen, crate::surfaces::PANEL_SLOTS);
        out.monitors = self.surfaces(c, "monitors", &mut seen, crate::surfaces::MONITOR_SLOTS);
        out.status_items = self.surfaces(c, "statusItems", &mut seen, crate::surfaces::STATUS_ITEM_SLOTS);
        if out.status_items.len() > MAX_STATUS_ITEMS {
            self.err(format!("\"contributes.statusItems\" may list at most {MAX_STATUS_ITEMS} items"));
        }

        let mut seen = Vec::new();
        out.commands = self.list(c, "commands", &["id", "label", "shortcut"], |r, w, o| {
            let id = r.part_id(w, o, &mut seen);
            let label = r.label(w, o, "label");
            let shortcut = match o.get("shortcut") {
                None | Some(Value::Null) => Some(None),
                Some(Value::String(s)) if !s.is_empty() && s.chars().count() <= 40 => Some(Some(s.clone())),
                Some(_) => {
                    r.err(format!("{w}.shortcut must be a key combination, like Mod+Shift+K"));
                    None
                }
            };
            Some(Command { id: id?, label: label?, shortcut: shortcut? })
        });

        out.settings = self.path("contributes.settings", c.get("settings"), false);

        let mut seen = Vec::new();
        out.layouts = self.list(c, "layouts", &["id", "label", "entry", "arrangement"], |r, w, o| {
            let id = r.part_id(w, o, &mut seen);
            let label = r.label(w, o, "label");
            let entry = r.path(&format!("{w}.entry"), o.get("entry"), false);
            let arrangement = match o.get("arrangement") {
                None | Some(Value::Null) => None,
                Some(Value::String(a)) if LAYOUT_ARRANGEMENTS.contains(&a.as_str()) => Some(a.clone()),
                Some(_) => {
                    r.err(format!("{w}.arrangement must be one of: {}", LAYOUT_ARRANGEMENTS.join(", ")));
                    return None;
                }
            };
            if entry.is_some() == arrangement.is_some() {
                r.err(format!(
                    "{w} needs either \"entry\" (its page) or \"arrangement\" (a built-in one), not both or neither"
                ));
                return None;
            }
            Some(Layout { id: id?, label: label?, entry, arrangement })
        });

        let mut seen_paths: Vec<String> = Vec::new();
        out.skills = self.list(c, "skills", &["path"], |r, w, o| {
            let path = r.path(&format!("{w}.path"), o.get("path"), true)?;
            if seen_paths.contains(&path) {
                r.err(format!("{w}.path \"{path}\" is listed twice"));
                return None;
            }
            seen_paths.push(path.clone());
            Some(Skill { path })
        });

        let mut seen = Vec::new();
        out.hooks =
            self.list(c, "hooks", &["id", "event", "name", "matcher", "command", "timeoutMs", "stdin"], |r, w, o| {
                let id = r.part_id(w, o, &mut seen);
                let event = match o.get("event").and_then(Value::as_str) {
                    Some(e) if HOOK_EVENTS.contains(&e) => Some(e.to_string()),
                    _ => {
                        r.err(format!("{w}.event must be one of {}", HOOK_EVENTS.join(", ")));
                        None
                    }
                };
                let name = r.text(o, "name", &format!("{w}.name"), false, MAX_LABEL);
                let matcher = r.text(o, "matcher", &format!("{w}.matcher"), false, 500);
                let command = r.text(o, "command", &format!("{w}.command"), true, MAX_COMMAND);
                let timeout_ms = match o.get("timeoutMs") {
                    None => Some(None),
                    Some(t) => match t.as_u64() {
                        Some(ms) if (1..=MAX_HOOK_TIMEOUT_MS).contains(&ms) => Some(Some(ms)),
                        _ => {
                            r.err(format!("{w}.timeoutMs must be from 1 to {MAX_HOOK_TIMEOUT_MS}"));
                            None
                        }
                    },
                };
                let stdin = match o.get("stdin") {
                    None => Some(None),
                    Some(Value::String(v)) if HOOK_STDIN.contains(&v.as_str()) => Some(Some(v.clone())),
                    Some(_) => {
                        r.err(format!("{w}.stdin must be one of {}", HOOK_STDIN.join(", ")));
                        None
                    }
                };
                Some(Hook {
                    id: id?,
                    event: event?,
                    name,
                    matcher,
                    command: command?,
                    timeout_ms: timeout_ms?,
                    stdin: stdin?,
                })
            });

        let mut seen = Vec::new();
        out.connectors = self.list(c, "connectors", &["id", "name", "command", "args", "url", "token"], |r, w, o| {
            let id = r.part_id(w, o, &mut seen);
            let name = r.text(o, "name", &format!("{w}.name"), true, 100);
            if o.contains_key("token") {
                r.err(format!(
                    "{w}.token: a connector's sign-in is asked for when it is connected, never shipped in the package"
                ));
            }
            let command = r.text(o, "command", &format!("{w}.command"), false, MAX_COMMAND);
            let url = r.text(o, "url", &format!("{w}.url"), false, MAX_COMMAND);
            let args = match o.get("args") {
                None => Some(Vec::new()),
                Some(Value::Array(a))
                    if a.len() <= 100
                        && a.iter().all(|x| x.as_str().is_some_and(|s| s.chars().count() <= MAX_COMMAND)) =>
                {
                    Some(a.iter().filter_map(Value::as_str).map(str::to_string).collect())
                }
                Some(_) => {
                    r.err(format!("{w}.args must be a list of text"));
                    None
                }
            };
            match (&command, &url) {
                (Some(_), Some(_)) => {
                    r.err(format!("{w} needs \"command\" for a local server or \"url\" for a remote one, not both"))
                }
                (None, None) if !o.contains_key("command") && !o.contains_key("url") => {
                    r.err(format!("{w} needs \"command\" for a local server or \"url\" for a remote one"))
                }
                (None, Some(u))
                    if !u.starts_with("https://")
                        || !u["https://".len()..].split(['/', '?', '#']).next().is_some_and(is_host) =>
                {
                    r.err(format!("{w}.url must be an https:// address, like https://mcp.example.com/mcp"))
                }
                _ => {}
            }
            if url.is_some() && args.as_ref().is_some_and(|a| !a.is_empty()) {
                r.err(format!("{w}.args only goes with \"command\""));
            }
            Some(Connector { id: id?, name: name?, command, args: args?, url })
        });

        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn base() -> Value {
        json!({ "format": 2, "kind": "plugin", "id": "com.example.calm", "name": "Calm", "version": "1.0.0" })
    }

    fn with(extra: Value) -> Value {
        let mut v = base();
        for (k, x) in extra.as_object().unwrap() {
            v[k] = x.clone();
        }
        v
    }

    fn ok(v: Value) -> Manifest {
        parse_manifest_value(&v).unwrap_or_else(|e| panic!("expected ok, got {e:?}"))
    }

    fn errs(v: Value) -> Vec<String> {
        parse_manifest_value(&v).expect_err("expected errors")
    }

    #[test]
    fn a_theme_needs_its_mode_and_real_colours() {
        let base =
            json!({ "format": 2, "kind": "plugin", "id": "com.example.calm", "name": "Calm", "version": "1.0.0" });
        let with = |theme: Value| {
            let mut v = base.clone();
            v["contributes"] = json!({ "themes": [theme] });
            v
        };
        let good = parse_manifest_value(&with(json!({
            "id": "calm", "label": "Calm", "mode": "dark", "accent": "#C084B5", "accent2": "#c99bb3", "paper": "#0b0c14"
        })))
        .unwrap();
        let t = &good.contributes.themes[0];
        assert_eq!(t.accent, "#c084b5");
        assert_eq!(t.swatch, ["#c084b5", "#c99bb3"]);
        assert_eq!(t.tokens.get("paper").map(String::as_str), Some("#0b0c14"));
        assert_eq!(
            errs(with(json!({
                "id": "calm", "label": "Calm", "mode": "dim", "accent": "red", "accent2": "#c99bb3",
                "surface": "url(x)", "swatch": [], "font": "x", "corners": "round", "panes": 3, "arrangement": "dock", "cursor": "x"
            }))),
            [
                "unknown key \"contributes.themes[0].cursor\"",
                "contributes.themes[0].mode must be \"light\" or \"dark\"",
                "contributes.themes[0].accent must be a colour like #5a2352",
                "contributes.themes[0].surface must be a colour like #5a2352",
                "contributes.themes[0].font must be one of \"geist\", \"geist-mono\"",
                "contributes.themes[0].panes must be one of \"floating\", \"flat\"",
                "contributes.themes[0].arrangement must be one of \"editor\"",
                "contributes.themes[0].swatch must list 1 to 4 colours like #5a2352",
            ]
        );
        let shaped = parse_manifest_value(&with(json!({
            "id": "ide", "label": "IDE", "mode": "dark", "accent": "#4d9df8", "accent2": "#61afef",
            "font": "geist-mono", "corners": "square", "density": "compact", "panes": "flat", "arrangement": "editor"
        })))
        .unwrap();
        assert_eq!(shaped.level, Level::Style);
        let t = &shaped.contributes.themes[0];
        assert_eq!(t.shape.get("font").map(String::as_str), Some("geist-mono"));
        assert_eq!(t.shape.len(), 5);
        let json = serde_json::to_value(t).unwrap();
        assert_eq!(json["panes"], "flat");
        assert_eq!(json["arrangement"], "editor");
        assert!(good.contributes.themes[0].shape.is_empty());
    }

    #[test]
    fn a_layout_names_a_page_or_a_built_in_arrangement_but_not_both() {
        let layout = |l: Value| {
            let mut v = base();
            v["contributes"] = json!({ "layouts": [l] });
            v
        };
        // The IDE layout names the editor arrangement and has no page; a layout is Mod either way.
        let ide = ok(layout(json!({ "id": "editor", "label": "IDE", "arrangement": "editor" })));
        assert_eq!(ide.contributes.layouts[0].arrangement.as_deref(), Some("editor"));
        assert_eq!(ide.contributes.layouts[0].entry, None);
        assert_eq!(ide.level, Level::Mod);

        let both =
            errs(layout(json!({ "id": "x", "label": "X", "entry": "layout/index.html", "arrangement": "editor" })));
        assert_eq!(
            both,
            [
                "contributes.layouts[0] needs either \"entry\" (its page) or \"arrangement\" (a built-in one), not both or neither"
            ]
        );
        let neither = errs(layout(json!({ "id": "x", "label": "X" })));
        assert_eq!(neither.len(), 1, "{neither:?}");
        let unknown = errs(layout(json!({ "id": "x", "label": "X", "arrangement": "dock" })));
        assert_eq!(unknown, ["contributes.layouts[0].arrangement must be one of: editor"]);
    }

    #[test]
    fn the_smallest_plugin_is_style() {
        let m = ok(base());
        assert_eq!(m.level, Level::Style);
        assert_eq!(m.platforms, ["desktop"]);
        assert_eq!(m.kind, "plugin");
    }

    #[test]
    fn levels_follow_the_contents_and_the_highest_wins() {
        let theme = json!({ "themes": [{ "id": "calm", "label": "Calm", "mode": "light", "accent": "#5a2352", "accent2": "#8a4a7f" }] });
        assert_eq!(ok(with(json!({ "contributes": theme }))).level, Level::Style);

        let skill = json!({ "themes": [{ "id": "calm", "label": "Calm", "mode": "light", "accent": "#5a2352", "accent2": "#8a4a7f" }], "skills": [{ "path": "skills/review" }] });
        assert_eq!(ok(with(json!({ "contributes": skill }))).level, Level::Mod);

        let hook = json!({
            "themes": [{ "id": "calm", "label": "Calm", "mode": "light", "accent": "#5a2352", "accent2": "#8a4a7f" }],
            "hooks": [{ "id": "fmt", "event": "PostToolUse", "command": "./fmt.sh" }]
        });
        assert_eq!(ok(with(json!({ "contributes": hook }))).level, Level::Full);
    }

    #[test]
    fn permissions_raise_the_level() {
        assert_eq!(ok(with(json!({ "permissions": ["usage:read"] }))).level, Level::Mod);
        assert_eq!(ok(with(json!({ "permissions": ["tools:run"] }))).level, Level::Full);
    }

    #[test]
    fn a_remote_connector_is_mod_and_a_local_one_is_full_access() {
        let m = ok(with(json!({ "contributes": { "connectors": [
            { "id": "files", "name": "Files", "command": "npx", "args": ["-y", "server-files"] },
            { "id": "docs", "name": "Docs", "url": "https://mcp.example.com/mcp" }
        ] } })));
        assert_eq!(m.level, Level::Full);
        assert_eq!(m.contributes.connectors[0].level(), Level::Full);
        assert_eq!(m.contributes.connectors[1].level(), Level::Mod);
        assert!(m.contributes.connectors[0].is_local());
        assert!(!m.contributes.connectors[1].is_local());
    }

    #[test]
    fn a_declared_level_below_the_contents_is_refused() {
        let e = errs(with(json!({
            "level": "style",
            "contributes": { "hooks": [{ "id": "a", "event": "TurnEnd", "command": "x" }] }
        })));
        assert_eq!(e, ["\"level\" says Style, but this plugin has hooks, which make it Full access"]);
    }

    #[test]
    fn a_declared_level_above_the_contents_is_kept() {
        assert_eq!(ok(with(json!({ "level": "full" }))).level, Level::Full);
        assert_eq!(ok(with(json!({ "level": "mod" }))).level, Level::Mod);
    }

    #[test]
    fn reasons_come_highest_first() {
        let c = Contributes {
            themes: vec![Theme {
                id: "t".into(),
                label: "T".into(),
                mode: "light".into(),
                accent: "#000000".into(),
                accent2: "#000000".into(),
                swatch: vec![],
                tokens: BTreeMap::new(),
                shape: BTreeMap::new(),
            }],
            skills: vec![Skill { path: "s".into() }],
            hooks: vec![Hook {
                id: "h".into(),
                event: "TurnEnd".into(),
                name: None,
                matcher: None,
                command: "x".into(),
                timeout_ms: None,
                stdin: None,
            }],
            ..Default::default()
        };
        let r = level_reasons(&c, &["network".into()]);
        let got: Vec<(Level, &str)> = r.iter().map(|x| (x.level, x.because.as_str())).collect();
        assert_eq!(
            got,
            [
                (Level::Full, "hooks"),
                (Level::Mod, "skills"),
                (Level::Mod, "the network permission"),
                (Level::Style, "themes")
            ]
        );
    }

    #[test]
    fn format_1_is_named_not_just_refused() {
        let e = errs(json!({ "format": 1, "kind": "mod", "id": "com.example.x", "name": "X", "version": "1.0.0" }));
        assert!(e[0].contains("format\" 1 is no longer read"), "{e:?}");
        assert!(e.contains(&"\"kind\" must be \"plugin\"".to_string()));
    }

    #[test]
    fn unknown_keys_are_refused_so_typos_cannot_hide_a_level() {
        let e = errs(with(json!({ "main": "x.js", "contributes": { "hook": [] } })));
        assert_eq!(e, ["unknown key \"main\"", "unknown key \"contributes.hook\""]);
    }

    #[test]
    fn every_problem_is_reported_at_once() {
        let e = errs(json!({ "format": 2, "kind": "plugin", "id": "nekko.x", "version": "one" }));
        assert_eq!(
            e,
            [
                "\"id\" may not start with \"nekko.\", which is reserved for Nekko Labs",
                "\"name\" is required",
                "\"version\" must be semver, like 1.2.0",
            ]
        );
    }

    #[test]
    fn network_needs_hosts_and_hosts_need_network() {
        assert_eq!(
            errs(with(json!({ "permissions": ["network"] }))),
            ["the \"network\" permission needs at least one host in \"network.hosts\""]
        );
        assert_eq!(
            errs(with(json!({ "network": { "hosts": ["api.example.com"] } }))),
            ["\"network.hosts\" needs the \"network\" permission"]
        );
        let m = ok(with(json!({ "permissions": ["network", "network"], "network": { "hosts": ["api.example.com"] } })));
        assert_eq!(m.permissions, ["network"]);
    }

    #[test]
    fn surfaces_need_ids_labels_slots_and_entries_inside_the_package() {
        let e = errs(with(json!({ "contributes": {
            "panels": [{ "id": "p", "label": "P", "slots": ["board.pane"], "entry": "../p.html" }],
            "monitors": [{ "id": "p", "label": "M", "slots": ["dock.monitors"], "entry": "m.html" }]
        } })));
        assert_eq!(
            e,
            [
                "contributes.panels[0].entry must be a path inside the package",
                "contributes.monitors[0].id \"p\" is used twice"
            ]
        );
    }

    #[test]
    fn surfaces_only_go_in_slots_the_registry_lets_plugins_fill() {
        let e = errs(with(json!({ "contributes": {
            "panels": [{ "id": "p", "label": "P", "slots": ["main", "rail"], "entry": "p.html" }],
            "monitors": [{ "id": "m", "label": "M", "slots": ["board.pane"], "entry": "m.html" }]
        } })));
        assert_eq!(
            e,
            [
                "contributes.panels[0].slots: \"rail\" is not a slot plugins can use here (use main, board.pane, chat.footer, settings.section)",
                "contributes.monitors[0].slots: \"board.pane\" is not a slot plugins can use here (use dock.monitors)"
            ]
        );
    }

    #[test]
    fn hooks_are_checked_like_settings_hooks() {
        let e = errs(with(json!({ "contributes": { "hooks": [
            { "id": "a", "event": "BeforeAll", "command": "x" },
            { "id": "b", "event": "PreToolUse", "command": "x", "timeoutMs": 0 }
        ] } })));
        assert_eq!(
            e,
            [
                "contributes.hooks[0].event must be one of PreToolUse, PostToolUse, TurnEnd",
                "contributes.hooks[1].timeoutMs must be from 1 to 600000",
            ]
        );
    }

    #[test]
    fn connectors_are_local_or_remote_and_carry_no_token() {
        let e = errs(with(json!({ "contributes": { "connectors": [
            { "id": "a", "name": "A" },
            { "id": "b", "name": "B", "command": "x", "url": "https://mcp.example.com" },
            { "id": "c", "name": "C", "url": "http://mcp.example.com" },
            { "id": "d", "name": "D", "url": "https://mcp.example.com", "token": "secret" }
        ] } })));
        assert_eq!(
            e,
            [
                "contributes.connectors[0] needs \"command\" for a local server or \"url\" for a remote one",
                "contributes.connectors[1] needs \"command\" for a local server or \"url\" for a remote one, not both",
                "contributes.connectors[2].url must be an https:// address, like https://mcp.example.com/mcp",
                "contributes.connectors[3].token: a connector's sign-in is asked for when it is connected, never shipped in the package",
            ]
        );
    }

    #[test]
    fn every_contribution_kind_is_classified() {
        // A new kind must be added here with its level, so it can't ship without one (#5454).
        let expected = [
            ("themes", Placement::Level(Level::Style)),
            ("pieces", Placement::Level(Level::Style)),
            ("savedPrompts", Placement::Level(Level::Style)),
            ("languages", Placement::Level(Level::Style)),
            ("panels", Placement::Level(Level::Mod)),
            ("monitors", Placement::Level(Level::Mod)),
            ("statusItems", Placement::Level(Level::Mod)),
            ("commands", Placement::Level(Level::Mod)),
            ("settings", Placement::Level(Level::Mod)),
            ("layouts", Placement::Level(Level::Mod)),
            ("skills", Placement::Level(Level::Mod)),
            ("hooks", Placement::Level(Level::Full)),
            ("connectors", Placement::Connector),
        ];
        assert_eq!(CONTRIBUTIONS, &expected);
        assert_eq!(Placement::Connector.level(), None);
    }

    #[test]
    fn a_language_is_style_and_adds_one_nekko_does_not_ship() {
        let lang = |id: &str, file: &str| json!({ "id": id, "label": "Italiano", "file": file });
        let m = ok(with(json!({ "contributes": { "languages": [lang("it", "it.json")] } })));
        assert_eq!((m.level, m.contributes.languages[0].id.as_str()), (Level::Style, "it"));
        let e = errs(with(json!({ "contributes": { "languages": [
            lang("de", "de.json"), lang("it-IT", "it.json"), lang("it", "it.txt"), lang("it", "x.json")
        ] } })));
        assert_eq!(
            e,
            [
                "contributes.languages[0].id: Nekko already speaks \"de\"",
                "contributes.languages[1].id must be a language code of two or three letters, like \"it\"",
                "contributes.languages[2].file must be a .json file",
                "contributes.languages[3].id \"it\" is used twice",
            ]
        );
    }

    #[test]
    fn status_items_are_mod_sit_only_in_the_bar_and_are_few() {
        let item = |id: &str, slot: &str| json!({ "id": id, "label": "Builds", "slots": [slot], "entry": "s.html" });
        let m = ok(with(json!({ "contributes": { "statusItems": [item("a", "statusbar.end")] } })));
        assert_eq!(m.level, Level::Mod);
        assert_eq!(level_reasons(&m.contributes, &[])[0].because, "status bar items");
        assert_eq!(
            errs(with(json!({ "contributes": { "statusItems": [item("a", "main")] } }))),
            [
                "contributes.statusItems[0].slots: \"main\" is not a slot plugins can use here (use statusbar.start, statusbar.end)"
            ]
        );
        let four: Vec<Value> = ["a", "b", "c", "d"].iter().map(|id| item(id, "statusbar.start")).collect();
        assert_eq!(
            errs(with(json!({ "contributes": { "statusItems": four } }))),
            ["\"contributes.statusItems\" may list at most 3 items"]
        );
        // One id space with panels: a placement names a surface by its id.
        let twice = json!({ "panels": [{ "id": "a", "label": "P", "slots": ["main"], "entry": "p.html" }],
            "statusItems": [item("a", "statusbar.end")] });
        assert_eq!(errs(with(json!({ "contributes": twice }))), ["contributes.statusItems[0].id \"a\" is used twice"]);
    }

    #[test]
    fn a_plugin_may_not_hide_the_approvals_piece() {
        let e = errs(with(json!({ "contributes": { "pieces": { "asks": false } } })));
        assert_eq!(e, ["\"contributes.pieces\" can't hide \"asks\": the agent's questions always show"]);
        // Showing it is fine, and so is hiding any other piece.
        assert!(
            ok(with(json!({ "contributes": { "pieces": { "asks": true, "logs": false } } })))
                .contributes
                .pieces
                .contains_key("asks")
        );
    }

    #[test]
    fn pieces_map_ids_to_shown() {
        let m = ok(with(json!({ "contributes": { "pieces": { "change-lines": true, "logs": false } } })));
        assert_eq!(m.level, Level::Style);
        assert_eq!(
            errs(with(json!({ "contributes": { "pieces": { "logs": "yes" } } }))),
            ["\"contributes.pieces\" must map piece ids to true (show) or false (hide)"]
        );
    }

    #[test]
    fn output_is_camel_case_with_the_computed_level() {
        let m =
            ok(with(json!({ "contributes": { "savedPrompts": [{ "id": "hi", "label": "Hi", "text": "Hello" }] } })));
        let out = serde_json::to_value(&m).unwrap();
        assert_eq!(out["level"], "style");
        assert_eq!(out["contributes"]["savedPrompts"][0]["text"], "Hello");
    }

    #[test]
    fn bad_json_and_non_objects() {
        assert_eq!(parse_manifest("{").unwrap_err(), ["nekko.json is not valid JSON"]);
        assert_eq!(parse_manifest("[]").unwrap_err(), ["nekko.json must be a JSON object"]);
    }
}
