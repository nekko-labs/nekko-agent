//! Claude Code plugins as Nekko plugins (#4331, decision 0157).
//!
//! A Claude Code plugin is a folder with `.claude-plugin/plugin.json`. This
//! turns one into a `.nekko` package in memory, so it goes through the same
//! checks, consent sheet, fingerprint and store as any other plugin, and gets
//! the level its contents give it:
//!
//! - `skills/<name>/SKILL.md` become skills as they are.
//! - `commands/<name>.md` become skills too (`skills/<name>/SKILL.md`, written
//!   here), so `/<plugin>:<name>` works as it does in Claude Code. A skill
//!   wins over a command of the same name.
//! - `.mcp.json` (or `mcpServers` in `plugin.json`) become connectors: a
//!   command becomes a local connector started in the plugin's folder, an
//!   `https://` address a remote one.
//! - `hooks/hooks.json` (or `hooks` in `plugin.json`) become hooks that read
//!   Claude Code's JSON on stdin (`stdin: "claude-code"`). `Stop` becomes
//!   `TurnEnd`; tool names in matchers become Nekko's (`Write` is
//!   `write_file`).
//!
//! `${CLAUDE_PLUGIN_ROOT}` in a connector's command or arguments becomes `.`
//! (connectors start in the plugin's folder); hooks get the variable set.
//! Whatever has no Nekko counterpart is left out and said so in
//! [`Converted::notes`]. The same files always make the same package, so the
//! fingerprint a person approved still matches at install.

use crate::checks::{is_part_id, safe_package_path};
use crate::manifest::{MANIFEST_FILE, MAX_PACKAGE_BYTES};
use crate::package::{Entry, MAX_ENTRIES, Package, check_entries, package_from_files};
use serde::Serialize;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// The file that makes a folder a Claude Code plugin.
pub const CLAUDE_MANIFEST: &str = ".claude-plugin/plugin.json";

/// A Claude Code plugin turned into a package, with what did not come over.
#[derive(Clone, Debug)]
pub struct Converted {
    pub package: Package,
    /// What was left out or changed, in plain words.
    pub notes: Vec<String>,
}

/// Whether these files are a Claude Code plugin rather than a `.nekko` package.
pub fn is_claude_code(files: &BTreeMap<String, Vec<u8>>) -> bool {
    !files.contains_key(MANIFEST_FILE) && files.contains_key(CLAUDE_MANIFEST)
}

/// Claude Code's tool names and Nekko's.
const TOOL_NAMES: &[(&str, &str)] = &[
    ("Bash", "bash"),
    ("Read", "read_file"),
    ("Write", "write_file"),
    ("Edit", "edit_file"),
    ("MultiEdit", "edit_file"),
    ("Glob", "glob"),
    ("Grep", "grep"),
    ("LS", "list_dir"),
    ("WebFetch", "fetch_url"),
    ("WebSearch", "web_search"),
    ("Task", "spawn_agent"),
    ("TodoWrite", "update_plan"),
];

/// The name Claude Code gives a Nekko tool, for hooks that read Claude Code's JSON.
pub fn claude_tool_name(nekko: &str) -> &str {
    TOOL_NAMES.iter().find(|(_, n)| *n == nekko).map_or(nekko, |(c, _)| c)
}

/// A folder's files, read the way a package's entries are checked. `.git` is left out.
pub fn read_dir(dir: &Path) -> Result<BTreeMap<String, Vec<u8>>, Vec<String>> {
    let mut entries = Vec::new();
    let mut paths: Vec<(String, PathBuf)> = Vec::new();
    let mut stack = vec![(dir.to_path_buf(), String::new())];
    while let Some((at, prefix)) = stack.pop() {
        let list = std::fs::read_dir(&at).map_err(|e| vec![format!("{} could not be read: {e}", at.display())])?;
        for e in list.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if name == ".git" || name == ".DS_Store" {
                continue;
            }
            let rel = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
            let Ok(kind) = e.file_type() else { continue };
            if kind.is_dir() {
                stack.push((e.path(), rel));
                continue;
            }
            // A pipe or device would block the read, holding up every plugin call (#4337).
            if !kind.is_file() && !kind.is_symlink() {
                return Err(vec![format!("{rel} is not a regular file")]);
            }
            let size = e.metadata().map(|m| m.len()).unwrap_or(0);
            entries.push(Entry { path: rel.clone(), size, symlink: kind.is_symlink(), encrypted: false });
            paths.push((rel, e.path()));
            if entries.len() > MAX_ENTRIES {
                return Err(vec![format!("the plugin has more than {MAX_ENTRIES} files")]);
            }
        }
    }
    let missing = format!("{MANIFEST_FILE} is missing");
    let errors: Vec<String> = check_entries(&entries).into_iter().filter(|e| *e != missing).collect();
    if !errors.is_empty() {
        return Err(errors);
    }
    let mut files = BTreeMap::new();
    let mut total = 0u64;
    for (rel, path) in paths {
        let bytes = std::fs::read(&path).map_err(|e| vec![format!("{rel} could not be read: {e}")])?;
        total += bytes.len() as u64;
        if total > MAX_PACKAGE_BYTES {
            return Err(vec![format!("the plugin is larger than {} MB", MAX_PACKAGE_BYTES / 1024 / 1024)]);
        }
        files.insert(rel, bytes);
    }
    Ok(files)
}

/// A name made fit for an id: lower case, letters, digits and `-`.
fn slug(s: &str) -> String {
    let mut out = String::new();
    for c in s.trim().chars() {
        let c = c.to_ascii_lowercase();
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    out.trim_end_matches('-').chars().take(60).collect()
}

/// Ids starting `claude.` are for plugins brought over from Claude Code
/// ([`plugin_id`]): a package of its own can't take one, so it can't stand in
/// for, or update, a plugin the person brought over (#4337).
pub fn refuse_claude_id(id: &str) -> Result<(), String> {
    if id.starts_with("claude.") {
        return Err(format!("{id}: ids starting with \"claude.\" are for plugins brought over from Claude Code"));
    }
    Ok(())
}

/// The Nekko id a Claude Code plugin gets: `claude.<plugin>`, or
/// `claude.<marketplace>.<plugin>` when it came from a marketplace.
pub fn plugin_id(name: &str, marketplace: Option<&str>) -> Option<String> {
    let name = slug(name);
    if name.is_empty() {
        return None;
    }
    Some(match marketplace.map(slug).filter(|m| !m.is_empty()) {
        Some(m) => format!("claude.{m}.{name}"),
        None => format!("claude.{name}"),
    })
}

/// `./a/b/` → `a/b`.
fn rel(p: &str) -> String {
    p.trim().trim_start_matches("./").trim_end_matches('/').to_string()
}

/// Paths `plugin.json` gives for a key: a string or a list of them.
fn custom_paths(manifest: &Value, key: &str) -> Vec<String> {
    match manifest.get(key) {
        Some(Value::String(s)) => vec![rel(s)],
        Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).map(rel).collect(),
        _ => Vec::new(),
    }
}

/// A JSON object from `plugin.json`'s key, inline or in the file it names, else from `default`.
fn json_part(files: &BTreeMap<String, Vec<u8>>, manifest: &Value, key: &str, default: &str) -> Option<Value> {
    let file = match manifest.get(key) {
        Some(Value::Object(_)) => return manifest.get(key).cloned(),
        Some(Value::String(p)) => rel(p),
        _ => default.to_string(),
    };
    files.get(&file).and_then(|b| serde_json::from_slice(b).ok())
}

/// The frontmatter fields and body of a Markdown file.
fn frontmatter(text: &str) -> (BTreeMap<String, String>, String) {
    let mut fields = BTreeMap::new();
    let rest = text.strip_prefix('\u{feff}').unwrap_or(text);
    let Some(after) = rest.strip_prefix("---\n").or_else(|| rest.strip_prefix("---\r\n")) else {
        return (fields, rest.to_string());
    };
    let Some(end) = after.find("\n---") else { return (fields, rest.to_string()) };
    for line in after[..end].lines() {
        if let Some((k, v)) = line.split_once(':') {
            let v = v.trim().trim_matches('"').trim_matches('\'');
            if !k.starts_with(' ') && !v.is_empty() {
                fields.insert(k.trim().to_string(), v.to_string());
            }
        }
    }
    let body = after[end + 4..].trim_start_matches(['\r', '\n', '-']).to_string();
    (fields, body)
}

/// A command file as a `SKILL.md`: its name, description, allowed tools and argument hint kept.
fn command_skill(name: &str, text: &str) -> String {
    let (fields, body) = frontmatter(text);
    let description = fields.get("description").cloned().unwrap_or_else(|| {
        body.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or(name).trim_start_matches('#').trim().to_string()
    });
    let mut out = format!("---\nname: {name}\ndescription: {}\n", description.replace('\n', " "));
    for key in ["allowed-tools", "argument-hint"] {
        if let Some(v) = fields.get(key) {
            out.push_str(&format!("{key}: {v}\n"));
        }
    }
    out.push_str("---\n\n");
    out.push_str(body.trim());
    out.push('\n');
    out
}

/// A matcher with Claude Code's tool names, in Nekko's. `*` and empty match every tool.
fn matcher(m: &str) -> Option<String> {
    let m = m.trim();
    if m.is_empty() || m == "*" || m == ".*" {
        return None;
    }
    let parts: Vec<String> = m
        .split('|')
        .map(|p| TOOL_NAMES.iter().find(|(c, _)| *c == p.trim()).map_or(p.trim().to_string(), |(_, n)| n.to_string()))
        .collect();
    let mut seen = Vec::new();
    for p in parts {
        if !seen.contains(&p) {
            seen.push(p);
        }
    }
    Some(seen.join("|"))
}

fn plugin_root_to_dot(s: &str) -> String {
    s.replace("${CLAUDE_PLUGIN_ROOT}", ".").replace("$CLAUDE_PLUGIN_ROOT", ".")
}

/// Turns a Claude Code plugin's files into a package. `marketplace` is the
/// marketplace it was installed from, when it was.
pub fn convert(files: BTreeMap<String, Vec<u8>>, marketplace: Option<&str>) -> Result<Converted, Vec<String>> {
    let manifest: Value = files
        .get(CLAUDE_MANIFEST)
        .and_then(|b| serde_json::from_slice(b).ok())
        .filter(Value::is_object)
        .ok_or_else(|| vec![format!("{CLAUDE_MANIFEST} is missing or is not JSON")])?;
    let name = manifest.get("name").and_then(Value::as_str).map(str::trim).filter(|n| !n.is_empty());
    let name = name.ok_or_else(|| vec![format!("{CLAUDE_MANIFEST} has no name")])?.to_string();
    let id = plugin_id(&name, marketplace).ok_or_else(|| vec![format!("\"{name}\" can't be made into a plugin id")])?;
    let mut notes = Vec::new();
    let mut files = files;

    // Skills, then commands as skills.
    let mut skills: Vec<String> = Vec::new();
    let mut skill_roots = vec!["skills".to_string()];
    skill_roots.extend(custom_paths(&manifest, "skills"));
    for root in &skill_roots {
        let mut found: Vec<String> = files
            .keys()
            .filter_map(|p| p.strip_suffix("/SKILL.md"))
            .filter(|d| *d == root || d.rsplit_once('/').is_some_and(|(parent, _)| parent == root))
            .map(str::to_string)
            .collect();
        found.sort();
        for dir in found {
            let part = dir.rsplit('/').next().unwrap_or(&dir);
            if !is_part_id(part) {
                notes.push(format!(
                    "Left out the skill {dir}: its folder name has capitals or other characters a skill name can't"
                ));
            } else if skills.iter().any(|s| s.rsplit('/').next() == Some(part)) {
                notes.push(format!("Left out the skill {dir}: another skill has the same name"));
            } else {
                skills.push(dir);
            }
        }
    }
    let mut command_roots = vec!["commands".to_string()];
    command_roots.extend(custom_paths(&manifest, "commands"));
    let mut commands: Vec<(String, String)> = Vec::new();
    for root in &command_roots {
        for path in files.keys() {
            let Some(stem) = path.strip_suffix(".md") else { continue };
            let in_root = path == &format!("{root}.md") || stem.rsplit_once('/').is_some_and(|(p, _)| p == root);
            if in_root {
                commands.push((stem.rsplit('/').next().unwrap_or(stem).to_string(), path.clone()));
            } else if path.starts_with(&format!("{root}/")) {
                notes.push(format!("Left out the command {path}: commands in subfolders don't come over yet"));
            }
        }
    }
    commands.sort();
    for (stem, path) in commands {
        let name = slug(&stem);
        let dir = format!("skills/{name}");
        if !is_part_id(&name) {
            notes.push(format!("Left out the command {path}: its name can't be a skill name"));
            continue;
        }
        if skills.iter().any(|s| s.rsplit('/').next() == Some(name.as_str())) {
            notes.push(format!("Left out the command /{name}: a skill has the same name"));
            continue;
        }
        if files.keys().any(|k| k.starts_with(&format!("{dir}/"))) {
            notes.push(format!("Left out the command /{name}: {dir} is already a folder in the plugin"));
            continue;
        }
        let text = String::from_utf8_lossy(&files[&path]).into_owned();
        files.insert(format!("{dir}/SKILL.md"), command_skill(&name, &text).into_bytes());
        skills.push(dir);
    }

    // Connectors.
    let mut connectors = Vec::new();
    let servers = json_part(&files, &manifest, "mcpServers", ".mcp.json");
    let servers = servers.as_ref().map(|v| v.get("mcpServers").unwrap_or(v)).and_then(Value::as_object);
    for (server, cfg) in servers.into_iter().flatten() {
        let part = slug(server);
        if !is_part_id(&part) || connectors.iter().any(|c: &Value| c["id"] == json!(part)) {
            notes.push(format!("Left out the MCP server {server}: its name can't be a connector id"));
            continue;
        }
        let mut c = json!({ "id": part, "name": server });
        if let Some(cmd) = cfg.get("command").and_then(Value::as_str) {
            c["command"] = json!(plugin_root_to_dot(cmd));
            let args: Vec<String> = cfg
                .get("args")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).map(plugin_root_to_dot).collect())
                .unwrap_or_default();
            if !args.is_empty() {
                c["args"] = json!(args);
            }
        } else if let Some(url) = cfg.get("url").and_then(Value::as_str) {
            if !url.starts_with("https://") {
                notes.push(format!(
                    "Left out the MCP server {server}: Nekko connects to remote servers over https only"
                ));
                continue;
            }
            c["url"] = json!(url);
        } else {
            notes.push(format!("Left out the MCP server {server}: it has neither a command nor an address"));
            continue;
        }
        // An env entry that only passes on a variable of the same name changes nothing: the program inherits it.
        let set: Vec<&String> = cfg
            .get("env")
            .and_then(Value::as_object)
            .map(|e| {
                e.iter()
                    .filter(|(k, v)| {
                        let v = v.as_str().unwrap_or_default();
                        v != format!("${{{k}}}") && v != format!("${k}")
                    })
                    .map(|(k, _)| k)
                    .collect()
            })
            .unwrap_or_default();
        if !set.is_empty() {
            let keys: Vec<&str> = set.iter().map(|k| k.as_str()).collect();
            notes.push(format!(
                "The {server} connector starts without the settings {} its plugin gives it",
                keys.join(", ")
            ));
        }
        if cfg.get("headers").is_some() {
            notes.push(format!("The {server} connector connects without the headers its plugin gives it"));
        }
        connectors.push(c);
    }

    // Hooks.
    let mut hooks = Vec::new();
    let hook_file = json_part(&files, &manifest, "hooks", "hooks/hooks.json");
    let events = hook_file.as_ref().map(|v| match v.get("hooks") {
        Some(h) if h.is_object() => h,
        _ => v,
    });
    for (event, groups) in events.and_then(Value::as_object).into_iter().flatten() {
        let nekko_event = match event.as_str() {
            "PreToolUse" | "PostToolUse" => event.as_str(),
            "Stop" => "TurnEnd",
            other => {
                notes.push(format!("Left out its {other} hooks: Nekko has no such moment"));
                continue;
            }
        };
        for group in groups.as_array().into_iter().flatten() {
            let m = group.get("matcher").and_then(Value::as_str).and_then(matcher);
            for h in group.get("hooks").and_then(Value::as_array).into_iter().flatten() {
                let Some(command) = h.get("command").and_then(Value::as_str).filter(|_| h["type"] == "command") else {
                    notes.push(format!("Left out a {event} hook that is not a command"));
                    continue;
                };
                let mut rule = Map::new();
                rule.insert("id".into(), json!(format!("{}-{}", slug(event), hooks.len() + 1)));
                rule.insert("event".into(), json!(nekko_event));
                if let Some(m) = m.as_ref().filter(|_| nekko_event != "TurnEnd") {
                    rule.insert("matcher".into(), json!(m));
                }
                rule.insert("command".into(), json!(command));
                if let Some(secs) = h.get("timeout").and_then(Value::as_f64).filter(|s| *s > 0.0) {
                    rule.insert("timeoutMs".into(), json!(((secs * 1000.0) as u64).clamp(1, 600_000)));
                }
                rule.insert("stdin".into(), json!("claude-code"));
                hooks.push(Value::Object(rule));
            }
        }
    }
    if files.keys().any(|p| p.starts_with("agents/")) {
        notes.push("Left out its agents: Nekko has no Claude Code subagents yet".into());
    }

    let mut contributes = Map::new();
    if !skills.is_empty() {
        contributes.insert("skills".into(), json!(skills.iter().map(|p| json!({ "path": p })).collect::<Vec<_>>()));
    }
    if !hooks.is_empty() {
        contributes.insert("hooks".into(), Value::Array(hooks));
    }
    if !connectors.is_empty() {
        contributes.insert("connectors".into(), Value::Array(connectors));
    }
    let version = manifest
        .get("version")
        .and_then(Value::as_str)
        .filter(|v| crate::is_semver(v))
        .map(str::to_string)
        .unwrap_or_else(|| {
            notes.push("It has no version Nekko can read, so it installs as 0.0.0".into());
            "0.0.0".into()
        });
    let mut nekko = json!({ "format": 2, "kind": "plugin", "id": id, "name": name, "version": version, "contributes": contributes });
    if let Some(d) = manifest.get("description").and_then(Value::as_str).filter(|d| !d.trim().is_empty()) {
        nekko["description"] = json!(d);
    }
    let author = match manifest.get("author") {
        Some(Value::String(s)) => Some(json!({ "name": s })),
        Some(Value::Object(a)) => a.get("name").and_then(Value::as_str).map(|n| {
            let mut out = json!({ "name": n });
            if let Some(u) = a.get("url").and_then(Value::as_str) {
                out["url"] = json!(u);
            }
            out
        }),
        _ => None,
    };
    if let Some(a) = author {
        nekko["author"] = a;
    }
    if let Some(l) = manifest.get("license").and_then(Value::as_str) {
        nekko["license"] = json!(l);
    }
    let text = serde_json::to_string_pretty(&nekko).map_err(|e| vec![e.to_string()])?;
    files.insert(MANIFEST_FILE.into(), text.into_bytes());
    debug_assert!(files.keys().all(|p| safe_package_path(p)));
    let package = package_from_files(files, &[])?;
    Ok(Converted { package, notes })
}

/// A Claude Code plugin installed on this computer, from `~/.claude/plugins/cache`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub name: String,
    pub marketplace: String,
    pub version: String,
    /// Its folder, to install from.
    pub path: PathBuf,
    /// Whether Claude Code has it turned on (`enabledPlugins` in `~/.claude/settings.json`).
    pub enabled: bool,
    /// The id it gets as a Nekko plugin.
    pub id: String,
}

/// The marketplace a folder under `~/.claude/plugins/cache/<marketplace>/` came from.
pub fn marketplace_of(home: &Path, dir: &Path) -> Option<String> {
    let cache = std::fs::canonicalize(home.join(".claude").join("plugins").join("cache")).ok()?;
    let dir = std::fs::canonicalize(dir).ok()?;
    let rest = dir.strip_prefix(&cache).ok()?;
    rest.components().next().map(|c| c.as_os_str().to_string_lossy().into_owned())
}

fn version_key(v: &str) -> Vec<u64> {
    v.split(['.', '-', '+']).map(|p| p.parse().unwrap_or(0)).collect()
}

/// The Claude Code plugins installed under `home`: for each
/// `~/.claude/plugins/cache/<marketplace>/<plugin>/`, its highest version.
pub fn installed(home: &Path) -> Vec<Found> {
    let claude = home.join(".claude");
    let enabled: Vec<String> = std::fs::read_to_string(claude.join("settings.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|s| s.get("enabledPlugins").and_then(Value::as_object).cloned())
        .map(|m| m.into_iter().filter(|(_, on)| on.as_bool() == Some(true)).map(|(k, _)| k).collect())
        .unwrap_or_default();
    let dirs = |p: &Path| -> Vec<(String, PathBuf)> {
        let mut out: Vec<(String, PathBuf)> = std::fs::read_dir(p)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
            .map(|e| (e.file_name().to_string_lossy().into_owned(), e.path()))
            .filter(|(n, _)| !n.starts_with('.'))
            .collect();
        out.sort();
        out
    };
    let mut out = Vec::new();
    for (market, mdir) in dirs(&claude.join("plugins").join("cache")) {
        for (plugin, pdir) in dirs(&mdir) {
            let best = dirs(&pdir)
                .into_iter()
                .filter_map(|(_, vdir)| {
                    let m: Value = serde_json::from_slice(&std::fs::read(vdir.join(CLAUDE_MANIFEST)).ok()?).ok()?;
                    let v = m.get("version").and_then(Value::as_str).unwrap_or("0.0.0").to_string();
                    let name = m.get("name").and_then(Value::as_str).unwrap_or(&plugin).to_string();
                    Some((v, name, vdir))
                })
                .max_by(|a, b| version_key(&a.0).cmp(&version_key(&b.0)).then_with(|| a.2.cmp(&b.2)));
            let Some((version, name, path)) = best else { continue };
            let Some(id) = plugin_id(&name, Some(&market)) else { continue };
            let enabled = enabled.contains(&format!("{plugin}@{market}"));
            out.push(Found { name, marketplace: market.clone(), version, path, enabled, id });
        }
    }
    out
}
