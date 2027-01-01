//! Writing plugins (#4342): starting folders for each kind of plugin, and
//! `validate`, which reports every problem a package or folder has, the way
//! installing would refuse it, and what its level is and why.
//!
//! The templates are checked by the same code that installs plugins (see the
//! tests), so a fresh folder always installs.

use crate::checks::is_plugin_id;
use crate::manifest::{
    ConnectorSummary, Level, LevelReason, MANIFEST_FILE, MAX_PACKAGE_BYTES, Manifest, connector_summary,
};
use crate::package::{package_from_files, package_from_official_files};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

/// The kinds of starting folder `template` writes.
pub const TEMPLATES: &[(&str, &str)] = &[
    ("theme", "A Style plugin with one theme: colours only, nothing that runs."),
    ("prompt", "A Style plugin with one saved prompt: text the person picks and sends."),
    ("skills", "A Mod plugin with one skill the agent can use."),
    ("mcp", "A connector: a small MCP server, run on this computer with Node."),
    ("remote", "A Mod plugin with a connector to an MCP server on the web, by its https address."),
    ("panel", "A Mod plugin with a panel for the Agents wall, drawn in a sandboxed frame."),
    ("status", "A Mod plugin with a status bar item: a short text and a click."),
    ("layout", "A Mod plugin with a layout for the Agents page: your own chat screen, in a sandboxed frame."),
];

/// A starting folder: path inside the folder to its text.
pub fn template(kind: &str, id: &str, name: &str) -> Result<BTreeMap<String, String>, String> {
    if !is_plugin_id(id) || id.starts_with("nekko.") || id.starts_with(crate::manifest::SKILL_ID_PREFIX) {
        return Err(format!("\"{id}\" can't be a plugin id: use reverse-DNS, like com.example.my-plugin"));
    }
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 100 {
        return Err("give the plugin a name of 1 to 100 characters".into());
    }
    let base = |contributes: Value, extra: Value| {
        let mut m = json!({
            "$schema": "https://nekkoagent.com/schemas/package-2.json",
            "format": 2,
            "kind": "plugin",
            "id": id,
            "name": name,
            "version": "0.1.0",
            "description": "",
            "contributes": contributes,
        });
        if let (Some(m), Some(extra)) = (m.as_object_mut(), extra.as_object()) {
            m.extend(extra.clone());
        }
        m
    };
    let manifest = |v: Value| serde_json::to_string_pretty(&v).unwrap_or_default() + "\n";
    let mut files = BTreeMap::new();
    match kind {
        "theme" => {
            files.insert(
                MANIFEST_FILE.into(),
                manifest(base(
                    json!({ "themes": [{
                        "id": "main", "label": name, "mode": "dark",
                        "accent": "#7c5cff", "accent2": "#2bb3a3",
                        "paper": "#14121c", "surface": "#1c1a26", "surface2": "#252232",
                        "ink": "#ecebf3", "inkSoft": "#b9b6c9", "inkFaint": "#837f96", "line": "#34304a"
                    }] }),
                    json!({ "description": "A dark theme." }),
                )),
            );
            files.insert("README.md".into(), readme(name, id, THEME_README));
        }
        "prompt" => {
            files.insert(
                MANIFEST_FILE.into(),
                manifest(base(
                    json!({ "savedPrompts": [{ "id": "main", "label": name, "text": PROMPT }] }),
                    json!({ "description": "A saved prompt." }),
                )),
            );
            files.insert("README.md".into(), readme(name, id, PROMPT_README));
        }
        "skills" => {
            files.insert(
                MANIFEST_FILE.into(),
                manifest(base(json!({ "skills": [{ "path": "skills/hello" }] }), json!({ "description": "A skill." }))),
            );
            files.insert("skills/hello/SKILL.md".into(), SKILL.into());
            files.insert("README.md".into(), readme(name, id, SKILLS_README));
        }
        "mcp" => {
            files.insert(
                MANIFEST_FILE.into(),
                manifest(base(
                    json!({ "connectors": [{ "id": "server", "name": name, "command": "node", "args": ["server.mjs"] }] }),
                    json!({ "description": "A connector with one tool." }),
                )),
            );
            files.insert("server.mjs".into(), MCP_SERVER.into());
            files.insert("README.md".into(), readme(name, id, MCP_README));
        }
        "remote" => {
            files.insert(
                MANIFEST_FILE.into(),
                manifest(base(
                    json!({ "connectors": [{ "id": "server", "name": name, "url": "https://mcp.example.com/mcp" }] }),
                    json!({ "description": "A connector to a server on the web." }),
                )),
            );
            files.insert("README.md".into(), readme(name, id, REMOTE_README));
        }
        "panel" => {
            files.insert(
                MANIFEST_FILE.into(),
                manifest(base(
                    json!({ "panels": [{ "id": "main", "label": name, "slots": ["board.pane"], "entry": "panel/index.html" }] }),
                    json!({ "description": "A panel for the Agents wall." }),
                )),
            );
            files.insert("panel/index.html".into(), PANEL_HTML.replace("{{name}}", &html_text(name)));
            files.insert("panel/panel.css".into(), PANEL_CSS.into());
            files.insert("panel/panel.js".into(), PANEL_JS.into());
            files.insert("panel/nekko-bridge.js".into(), BRIDGE_JS.into());
            files.insert("README.md".into(), readme(name, id, PANEL_README));
        }
        "status" => {
            files.insert(
                MANIFEST_FILE.into(),
                manifest(base(
                    json!({ "statusItems": [{
                        "id": "main", "label": name,
                        "slots": ["statusbar.end", "statusbar.start"], "entry": "status/index.html"
                    }] }),
                    json!({ "description": "A stopwatch in the status bar." }),
                )),
            );
            files.insert("status/index.html".into(), STATUS_HTML.into());
            files.insert("status/status.js".into(), STATUS_JS.into());
            files.insert("status/nekko-bridge.js".into(), BRIDGE_JS.into());
            files.insert("README.md".into(), readme(name, id, STATUS_README));
        }
        "layout" => {
            files.insert(
                MANIFEST_FILE.into(),
                manifest(base(
                    json!({ "layouts": [{ "id": "main", "label": name, "entry": "layout/index.html" }] }),
                    json!({
                        "description": "A layout for the Agents page.",
                        "permissions": ["chats:read", "chats:content", "chats:write"],
                    }),
                )),
            );
            files.insert("layout/index.html".into(), LAYOUT_HTML.replace("{{name}}", &html_text(name)));
            files.insert("layout/layout.css".into(), LAYOUT_CSS.into());
            files.insert("layout/layout.js".into(), LAYOUT_JS.into());
            files.insert("layout/nekko-bridge.js".into(), BRIDGE_JS.into());
            files.insert("README.md".into(), readme(name, id, LAYOUT_README));
        }
        other => {
            let kinds: Vec<&str> = TEMPLATES.iter().map(|(k, _)| *k).collect();
            return Err(format!("there is no \"{other}\" template: use {}", kinds.join(", ")));
        }
    }
    Ok(files)
}

/// Hosts reserved for examples (RFC 2606): nothing of the author's answers there.
fn is_example_host(host: &str) -> bool {
    let name = host.rsplit('@').next().unwrap_or(host).split(':').next().unwrap_or(host).to_ascii_lowercase();
    ["example.com", "example.org", "example.net"]
        .iter()
        .any(|e| name == *e || name.strip_suffix(e).is_some_and(|rest| rest.ends_with('.')))
}

fn html_text(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

fn readme(name: &str, id: &str, body: &str) -> String {
    format!(
        "# {name}\n\n{body}\nCheck it, then install it from this folder:\n\n```\nnekko-agent plugins validate .\nnekko-agent plugins install .\n```\n\nIts id is `{id}`. Raise `version` in `nekko.json` with each change you share.\nThe manifest's fields are in https://nekkoagent.com/schemas/package-2.json.\n"
    )
}

/// What `validate` found.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    /// No errors: the package installs.
    pub ok: bool,
    /// What makes installing refuse it.
    pub errors: Vec<String>,
    /// What installs anyway but is worth fixing.
    pub warnings: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manifest: Option<Manifest>,
    /// Why it sits at its level, highest first.
    pub level_reasons: Vec<LevelReason>,
    pub shows_level: bool,
    pub connectors: Vec<ConnectorSummary>,
    pub files: usize,
    pub bytes: u64,
}

/// Checks files read from a folder or zip (`Err`: they could not be read safely).
pub fn validate(files: Result<BTreeMap<String, Vec<u8>>, Vec<String>>) -> Report {
    validate_as(files, false)
}

/// [`validate`] for a folder meant for Nekko's official catalog (#4948): read with the
/// catalog's rules, so a `nekko.` id is accepted, then the checks only the catalog makes:
/// readable theme colours, every colour set, and the pictures. Installs nothing; installing a
/// `nekko.` plugin stays possible only from the catalog.
pub fn validate_official(files: Result<BTreeMap<String, Vec<u8>>, Vec<String>>) -> Report {
    validate_as(files, true)
}

/// An official plugin's folder as a development copy (#4948): checked with
/// [`validate_official`], then read as an ordinary package whose id is `dev.<id>`
/// (`dev.nekko.ide`), unsigned and so unverified. A real `nekko.` id never gets past the
/// ordinary reader, so this cannot install one; only the `dev.` copy exists.
pub fn dev_package(files: Result<BTreeMap<String, Vec<u8>>, Vec<String>>) -> Result<crate::Package, Vec<String>> {
    let report = validate_official(files.clone());
    if !report.errors.is_empty() {
        return Err(report.errors);
    }
    let mut files = files?;
    let bytes = files.get(crate::manifest::MANIFEST_FILE).ok_or_else(|| vec!["nekko.json is missing".to_string()])?;
    let mut v: Value = serde_json::from_slice(bytes).map_err(|e| vec![format!("nekko.json is not valid JSON: {e}")])?;
    let id = v.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
    v["id"] = Value::String(format!("dev.{id}"));
    let text = serde_json::to_vec_pretty(&v).map_err(|e| vec![e.to_string()])?;
    files.insert(crate::manifest::MANIFEST_FILE.to_string(), text);
    package_from_files(files, &[])
}

fn validate_as(files: Result<BTreeMap<String, Vec<u8>>, Vec<String>>, official: bool) -> Report {
    let mut report = Report {
        ok: false,
        errors: Vec::new(),
        warnings: Vec::new(),
        manifest: None,
        level_reasons: Vec::new(),
        shows_level: true,
        connectors: Vec::new(),
        files: 0,
        bytes: 0,
    };
    let files = match files {
        Ok(f) => f,
        Err(errors) => {
            report.errors = errors;
            return report;
        }
    };
    report.files = files.len();
    report.bytes = files.values().map(|b| b.len() as u64).sum();
    let skills: Vec<(String, Vec<u8>)> =
        files.iter().filter(|(p, _)| p.ends_with("SKILL.md")).map(|(p, b)| (p.clone(), b.clone())).collect();
    let pictures: Vec<(String, u64)> =
        if official { files.iter().map(|(p, b)| (p.clone(), b.len() as u64)).collect() } else { Vec::new() };
    let read = if official { package_from_official_files(files) } else { package_from_files(files, &[]) };
    match read {
        Err(errors) => report.errors = errors,
        Ok(package) => {
            report.level_reasons = package.level_reasons();
            let m = package.manifest;
            if official {
                report.errors.extend(m.contributes.themes.iter().flat_map(crate::contrast::theme_problems));
                report.errors.extend(crate::catalog::picture_problems(pictures.iter().map(|(p, n)| (p.as_str(), *n))));
            }
            report.shows_level = true;
            report.connectors = connector_summary(&m.contributes);
            if m.description.as_deref().is_none_or(|d| d.trim().is_empty()) {
                report.warnings.push("\"description\" is empty: the install sheet shows it under the name".into());
            }
            if m.author.is_none() {
                report.warnings.push("\"author\" is missing: people see who made a plugin before installing it".into());
            }
            if m.license.is_none() {
                report.warnings.push("\"license\" is missing: say how others may use it, like \"MIT\"".into());
            }
            for s in &m.contributes.skills {
                let path = format!("{}/SKILL.md", s.path);
                if let Some((_, b)) = skills.iter().find(|(p, _)| *p == path) {
                    let text = String::from_utf8_lossy(b);
                    if !(text.starts_with("---") && text.contains("\ndescription:")) {
                        report.warnings.push(format!(
                            "{path} has no description in its front matter: the agent reads it to know when to use the skill"
                        ));
                    }
                }
            }
            for c in report.connectors.iter().filter(|c| c.host.as_deref().is_some_and(is_example_host)) {
                report.warnings.push(format!(
                    "the connector \"{}\" still points to {}, an example address: put your server's address in \"url\"",
                    c.id,
                    c.host.as_deref().unwrap_or_default()
                ));
            }
            if m.level == Level::Full {
                report.warnings.push("it is Full access: people are warned that it runs code on their computer".into());
            }
            report.manifest = Some(m);
        }
    }
    if report.bytes > MAX_PACKAGE_BYTES * 4 / 5 && report.bytes <= MAX_PACKAGE_BYTES {
        report.warnings.push(format!("it is close to the {} MB limit", MAX_PACKAGE_BYTES / 1024 / 1024));
    }
    report.ok = report.errors.is_empty();
    report
}

const THEME_README: &str = "A Style plugin: one theme, colours only. Change the colours in `nekko.json`\n(`accent`, `accent2`, and the optional surfaces `paper`, `surface`, `surface2`,\n`ink`, `inkSoft`, `inkFaint`, `line`), each a colour like `#7c5cff`. It shows in\nSettings › Look and layout under **From plugins**.\n\nA Style plugin may not hold anything that runs: no `.js`, `.html` or `.svg` files.\n";

const PROMPT: &str = "Read the text below and list its three most important points, one sentence each.\nThen say what is missing or unclear.\n\nText:\n";

const PROMPT_README: &str = "A Style plugin with one saved prompt. Change its `label` and `text` in `nekko.json`\n(up to 10,000 characters; write a new line as `\\n`), and add more to\n`contributes.savedPrompts`, each with its own `id`. Whoever installs the plugin reads\nthe whole text first.\n\nThe prompt shows in the composer's `/` and + menus and in Plugins › Skills › Saved\nprompts. Picking it puts the text in the message box; nothing is sent until the\nperson sends it.\n";

const SKILLS_README: &str = "A plugin with one skill in `skills/hello/SKILL.md`. The `description` in its front\nmatter tells the agent when to use it; the rest is what the agent reads then.\nAdd more skills as folders with a `SKILL.md`, each listed in `contributes.skills`.\n";

const MCP_README: &str = "A connector: `server.mjs` is a small MCP server (JSON-RPC over stdin and stdout,\nno packages needed) with one tool, `hello`. Nekko runs it with Node from the\nplugin's folder, so the install sheet shows the **Local connector** badge.\nFor a server elsewhere, use `\"url\": \"https://…\"` instead of `command` and `args`.\n";

const REMOTE_README: &str = "A connector to an MCP server on the web. Put your server's address in `url` in\n`nekko.json`: it must start with `https://`. `validate` warns while it is still the\nexample address. The install sheet names the server's host and shows the **Remote\nconnector** badge.\n\nNever put a token or a password in the plugin: everyone who installs it could read\nit. Nekko connects without one, so the server has to work without signing in.\nFor a server that runs on the person's computer, start from the `mcp` template.\n";

const PANEL_README: &str = "A panel for the Agents wall. It runs in a sandboxed frame: it can only reach the\napp through `panel/nekko-bridge.js`, and each call needs the permission it names\n(listed in `permissions`; `ui.toast` and `storage` need none). Pick it from the\nwall's + menu under **From plugins**.\n";

const STATUS_README: &str = "An item in the status bar: a stopwatch that starts and stops with a click. The page in\n`status/` is never shown. It gives Nekko a short text with `status.set`, and Nekko draws\nthe button; an empty text hides it. A click comes back through `onClick`.\n\nThe text is one plain line of up to 40 characters, changed at most 30 times in 10\nseconds. The page must not take the keyboard focus: Nekko stops one that does. It runs\nonly while the status bar shows: turn that on in Settings › Look and layout › What\nshows. A plugin may have 3 items.\n";

const LAYOUT_README: &str = "A layout for the Agents page: the page's main area is yours, drawn in a sandboxed\nframe, while Nekko keeps the side bar and the title bar. Pick it in Settings ›\nLook and layout › Layout; it stays on this computer. `layout/layout.js` lists your\nchats, opens one and sends messages through `layout/nekko-bridge.js`, each call with\nthe permission it names in `permissions`.\n\nCall `layout.ready` once the page has drawn. A layout that hasn't within 10 seconds,\nor that navigates away, is replaced by Nekko's own until the person tries it again.\n";

const SKILL: &str = "---\nname: hello\ndescription: Greets the person by name and says what day it is. Use when they say hello.\n---\n\n# Hello\n\nGreet the person warmly, by name if you know it, and tell them today's date.\nKeep it to one sentence.\n";

const MCP_SERVER: &str = r#"// A small MCP server over stdin and stdout: one JSON-RPC message per line.
// Nekko starts it with `node server.mjs` from the plugin's folder.
import { createInterface } from "node:readline";

const tools = [
  {
    name: "hello",
    description: "Says hello to someone.",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  },
];

function answer(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
}

function fail(id, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message } }) + "\n");
}

createInterface({ input: process.stdin }).on("line", (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.id === undefined) return; // a notification
  switch (msg.method) {
    case "initialize":
      return answer(msg.id, {
        protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "hello", version: "0.1.0" },
      });
    case "tools/list":
      return answer(msg.id, { tools });
    case "tools/call":
      if (msg.params?.name === "hello") {
        const name = String(msg.params.arguments?.name ?? "there");
        return answer(msg.id, { content: [{ type: "text", text: `Hello, ${name}!` }] });
      }
      return fail(msg.id, `No tool called ${msg.params?.name}`);
    default:
      return fail(msg.id, `${msg.method} is not supported`);
  }
});
"#;

const PANEL_HTML: &str = r#"<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <link rel="stylesheet" href="panel.css">
  </head>
  <body>
    <main>
      <h1>{{name}}</h1>
      <p id="status">Connecting…</p>
      <button id="hello" type="button" disabled>Say hello</button>
    </main>
    <!-- Plain scripts: a plugin's frame has no origin of its own, so module scripts don't load. -->
    <script src="nekko-bridge.js"></script>
    <script src="panel.js"></script>
  </body>
</html>
"#;

const PANEL_CSS: &str = r#"/* The app's colours and fonts arrive as variables (see nekko-bridge.js). */
body {
  margin: 0;
  font: 14px/1.5 var(--font-sans, system-ui, sans-serif);
  color: var(--ink, #1c1a26);
  background: var(--paper, #fff);
}
main { padding: 16px; }
h1 { margin: 0 0 8px; font-size: 16px; }
p { color: var(--ink-soft, #555); }
button {
  font: inherit;
  padding: 6px 12px;
  border: 1px solid var(--line, #ccc);
  border-radius: 8px;
  color: var(--ink, #1c1a26);
  background: var(--surface, #f5f5f5);
}
"#;

const PANEL_JS: &str = r#"// nekko-bridge.js, loaded first, sets window.nekkoBridge.
const bridge = window.nekkoBridge;
const status = document.getElementById("status");
const button = document.getElementById("hello");

bridge.ready.then(() => {
  status.textContent = "Connected to Nekko.";
  button.disabled = false;
});

button.addEventListener("click", async () => {
  // ui.toast needs no permission. Others name theirs, like chats.list (chats:read).
  await bridge.call("ui.toast", { text: "Hello from your panel!" });
  const count = ((await bridge.call("storage.get", { key: "clicks" })) ?? 0) + 1;
  await bridge.call("storage.set", { key: "clicks", value: count });
  status.textContent = `Said hello ${count} time${count === 1 ? "" : "s"}.`;
});
"#;

const STATUS_HTML: &str = r#"<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
  </head>
  <body>
    <!-- This page is never shown. Plain scripts: a plugin's frame has no origin of its own, so module scripts don't load. -->
    <script src="nekko-bridge.js"></script>
    <script src="status.js"></script>
  </body>
</html>
"#;

const STATUS_JS: &str = r#"// nekko-bridge.js, loaded first, sets window.nekkoBridge.
const bridge = window.nekkoBridge;
let before = 0; // milliseconds from earlier runs
let since = null; // when this run started, or null while stopped

function text() {
  const seconds = Math.floor((before + (since === null ? 0 : Date.now() - since)) / 1000);
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return since === null ? `${time} stopped` : time;
}

function show() {
  // Refused when it changes too often: the next one gets through.
  bridge.call("status.set", { text: text() }).catch(() => {});
}

bridge.onClick(() => {
  if (since === null) since = Date.now();
  else {
    before += Date.now() - since;
    since = null;
  }
  show();
});

bridge.ready.then(() => {
  show();
  setInterval(() => {
    if (since !== null) show();
  }, 1000);
});
"#;

const LAYOUT_HTML: &str = r#"<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <link rel="stylesheet" href="layout.css">
  </head>
  <body>
    <nav>
      <h1>{{name}}</h1>
      <button id="new" type="button">New chat</button>
      <ul id="chats"></ul>
    </nav>
    <main>
      <ol id="messages"><li class="note">Pick a chat, or start one below.</li></ol>
      <form id="compose">
        <input id="text" autocomplete="off" placeholder="Message">
        <button type="submit">Send</button>
      </form>
    </main>
    <!-- Plain scripts: a plugin's frame has no origin of its own, so module scripts don't load. -->
    <script src="nekko-bridge.js"></script>
    <script src="layout.js"></script>
  </body>
</html>
"#;

const LAYOUT_CSS: &str = r#"/* The app's colours and fonts arrive as variables (see nekko-bridge.js). */
html, body { height: 100%; margin: 0; }
body {
  display: grid;
  grid-template-columns: 240px 1fr;
  font: 14px/1.5 var(--font-sans, system-ui, sans-serif);
  color: var(--ink, #1c1a26);
  background: var(--paper, #fff);
}
nav { padding: 16px; border-right: 1px solid var(--line, #ddd); overflow: auto; }
h1 { margin: 0 0 12px; font-size: 16px; }
ul, ol { list-style: none; margin: 0; padding: 0; }
#chats li { padding: 6px 8px; border-radius: 6px; cursor: pointer; }
#chats li[aria-current] { background: var(--surface-2, #eee); }
main { display: flex; flex-direction: column; min-height: 0; }
#messages { flex: 1; overflow: auto; padding: 16px; }
#messages li { margin-bottom: 12px; white-space: pre-wrap; }
#messages .user { color: var(--accent, #7c5cff); }
.note { color: var(--ink-soft, #555); }
form { display: flex; gap: 8px; padding: 12px 16px; border-top: 1px solid var(--line, #ddd); }
input { flex: 1; }
input, button {
  font: inherit;
  padding: 6px 10px;
  border: 1px solid var(--line, #ccc);
  border-radius: 8px;
  color: var(--ink, #1c1a26);
  background: var(--surface, #f5f5f5);
}
"#;

const LAYOUT_JS: &str = r#"// nekko-bridge.js, loaded first, sets window.nekkoBridge.
const bridge = window.nekkoBridge;
const list = document.getElementById("chats");
const messages = document.getElementById("messages");
let open = null;

function item(text, className) {
  const li = document.createElement("li");
  li.textContent = text;
  if (className) li.className = className;
  return li;
}

async function showChats() {
  const chats = await bridge.call("chats.list");
  list.replaceChildren(...chats.slice(0, 50).map((c) => {
    const li = item(c.title);
    if (c.id === open) li.setAttribute("aria-current", "true");
    li.addEventListener("click", () => openChat(c.id));
    return li;
  }));
}

async function openChat(id) {
  open = id;
  const said = await bridge.call("chats.messages", { id });
  messages.replaceChildren(...(said.length ? said.map((m) => item(m.text, m.role)) : [item("No messages yet.", "note")]));
  await showChats();
}

document.getElementById("new").addEventListener("click", () => {
  open = null;
  messages.replaceChildren(item("A new chat starts with your first message.", "note"));
  showChats();
});

document.getElementById("compose").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("text");
  const text = input.value.trim();
  if (!text) return;
  input.value = "";
  if (open) await bridge.call("chats.send", { id: open, text });
  else open = (await bridge.call("chats.start", { text })).id;
  await openChat(open);
});

bridge.ready.then(async () => {
  await showChats();
  // Tell Nekko the layout drew; without it, Nekko puts its own page back.
  await bridge.call("layout.ready");
});
"#;

const BRIDGE_JS: &str = r#"// Talks to Nekko from a plugin's frame. The app sends a port once the page has
// loaded; every call goes through it as { id, method, params } and comes back
// as { id, result } or { id, error }. The app's look arrives the same way and
// is set as CSS variables on the page (--paper, --ink, --accent, ...).
// A chat.footer panel also gets the chat it sits under: window.nekkoBridge.chatId
// (null when there is none) and window.nekkoBridge.chatStore, its own data per chat.
// Load it with a plain <script src="nekko-bridge.js"> before your own scripts:
// it sets window.nekkoBridge.
(() => {
  let port = null;
  let nextId = 1;
  const pending = new Map();
  let markReady;
  const ready = new Promise((resolve) => (markReady = resolve));
  const themeListeners = new Set();
  // Only a chat.footer panel's handshake carries chatId, so chatPanel tells it apart.
  let chatPanel = false;
  let chatId = null;
  const chatListeners = new Set();
  const clickListeners = new Set();

  function setChat(next) {
    if (next === chatId) return;
    chatId = next;
    for (const listener of chatListeners) listener(chatId);
  }

  function call(method, params) {
    return ready.then(
      () =>
        new Promise((resolve, reject) => {
          const id = nextId++;
          pending.set(id, { resolve, reject });
          port.postMessage({ id, method, params });
        }),
    );
  }

  // The chat store answers for the chat the panel sits under, so it needs a chat.footer panel with a chat open.
  async function chatCall(method, params) {
    await ready;
    if (!chatPanel) throw new Error("chatStore works only in a chat.footer panel");
    if (chatId === null) throw new Error("this panel has no chat (incognito, or none open)");
    return call(method, params);
  }

  function applyTheme(theme) {
    if (!theme) return;
    const root = document.documentElement;
    root.dataset.theme = theme.mode;
    for (const [name, value] of Object.entries(theme.vars ?? {})) root.style.setProperty(name, value);
    for (const listener of themeListeners) listener(theme);
  }

  window.addEventListener("message", (event) => {
    const data = event.data;
    if (port || !data || data.type !== "nekko-bridge" || !event.ports[0]) return;
    port = event.ports[0];
    port.onmessage = (message) => {
      const reply = message.data;
      if (reply?.type === "theme") return applyTheme(reply.theme);
      if (reply?.type === "chat") return setChat(reply.chatId ?? null);
      if (reply?.type === "click") return clickListeners.forEach((listener) => listener());
      const waiting = pending.get(reply?.id);
      if (!waiting) return;
      pending.delete(reply.id);
      if (reply.error) waiting.reject(Object.assign(new Error(reply.error.message), { code: reply.error.code }));
      else waiting.resolve(reply.result);
    };
    if ("chatId" in data) {
      chatPanel = true;
      chatId = data.chatId ?? null;
    }
    applyTheme(data.theme);
    markReady(data.theme);
  });

  window.nekkoBridge = {
    /** Resolves with the app's look once Nekko has connected. */
    ready,
    /** Calls a bridge method, like "ui.toast" or "chats.list". Rejects when it is refused or fails. */
    call,
    /** Runs `listener` whenever the app's look changes. */
    onTheme(listener) {
      themeListeners.add(listener);
      return () => themeListeners.delete(listener);
    },
    /** The chat this panel sits under (chat.footer only): its id, or null when there is none. Updates when the chat changes. */
    get chatId() {
      return chatId;
    },
    /** Runs `listener(chatId)` whenever the chat changes (chat.footer only). */
    onChat(listener) {
      chatListeners.add(listener);
      return () => chatListeners.delete(listener);
    },
    /** Runs `listener` when the person clicks this status bar item (status bar items only; set its text with "status.set"). */
    onClick(listener) {
      clickListeners.add(listener);
      return () => clickListeners.delete(listener);
    },
    /** The panel's own data for its chat (chat.footer only). Setting null deletes the key. */
    chatStore: {
      get: (key) => chatCall("chatStore.get", { key }),
      set: (key, value) => chatCall("chatStore.set", { key, value: value ?? null }),
      delete: (key) => chatCall("chatStore.delete", { key }),
      keys: () => chatCall("chatStore.keys", {}),
    },
  };
})();
"#;

#[cfg(test)]
mod tests {
    use super::*;

    fn bytes(files: BTreeMap<String, String>) -> BTreeMap<String, Vec<u8>> {
        files.into_iter().map(|(k, v)| (k, v.into_bytes())).collect()
    }

    #[test]
    fn every_template_installs_at_the_level_it_says() {
        for (kind, level, shows) in [
            ("theme", Level::Style, true),
            ("prompt", Level::Style, true),
            ("skills", Level::Mod, true),
            ("mcp", Level::Full, true),
            ("remote", Level::Mod, true),
            ("panel", Level::Mod, true),
            ("status", Level::Mod, true),
            ("layout", Level::Mod, true),
        ] {
            let files = template(kind, "com.example.hello", "Hello <there>").unwrap();
            let r = validate(Ok(bytes(files)));
            assert!(r.ok, "{kind}: {:?}", r.errors);
            let m = r.manifest.unwrap();
            assert_eq!(m.level, level, "{kind}");
            assert_eq!(r.shows_level, shows, "{kind}");
            assert_eq!(m.id, "com.example.hello");
            // A fresh folder only lacks who made it and how it may be used; a local connector also
            // warns that it runs code on the computer, and a remote one that its address is an example.
            let more = usize::from(level == Level::Full || kind == "remote");
            assert_eq!(r.warnings.len(), 2 + more, "{kind}: {:?}", r.warnings);
        }
    }

    #[test]
    fn every_listed_template_is_written_and_tested() {
        for (kind, _) in TEMPLATES {
            let files = template(kind, "com.example.hello", "Hello").unwrap();
            assert!(files.contains_key("nekko.json") && files.contains_key("README.md"), "{kind}");
        }
    }

    #[test]
    fn a_remote_connector_is_warned_about_until_it_has_a_real_address() {
        let mut files = template("remote", "com.example.x", "X").unwrap();
        let warned = |files: &BTreeMap<String, String>| {
            validate(Ok(bytes(files.clone()))).warnings.iter().any(|w| w.contains("example address"))
        };
        assert!(warned(&files));
        let real = files["nekko.json"].replace("mcp.example.com", "mcp.notexample.com");
        files.insert("nekko.json".into(), real);
        assert!(!warned(&files));
        assert!(is_example_host("Example.com:8443") && is_example_host("a.example.org"));
        assert!(!is_example_host("example.com.evil.test"));
    }

    #[test]
    fn the_panel_names_itself_safely_in_its_page() {
        let files = template("panel", "com.example.x", "A <b> & \"c\"").unwrap();
        assert!(files["panel/index.html"].contains("<h1>A &lt;b&gt; &amp; &quot;c&quot;</h1>"));
    }

    #[test]
    fn bad_template_requests_are_refused() {
        assert!(
            template("widget", "com.example.x", "X")
                .unwrap_err()
                .contains("theme, prompt, skills, mcp, remote, panel, status, layout")
        );
        assert!(template("theme", "nekko.mine", "X").is_err());
        assert!(template("theme", "Not An Id", "X").is_err());
        assert!(template("theme", "com.example.x", "  ").is_err());
    }

    #[test]
    fn validate_lists_every_problem_and_the_reasons_for_the_level() {
        let mut files = bytes(template("theme", "com.example.x", "X").unwrap());
        files.insert("evil.js".into(), b"alert(1)".to_vec());
        let r = validate(Ok(files));
        assert!(!r.ok);
        assert_eq!(r.errors, ["evil.js is code, which a Style plugin may not contain"]);

        let r = validate(Err(vec!["../x is not a path inside the package".into()]));
        assert_eq!(r.errors, ["../x is not a path inside the package"]);
        assert!(r.manifest.is_none());

        let mut files = bytes(template("skills", "com.example.x", "X").unwrap());
        files.insert("skills/hello/SKILL.md".into(), b"# no front matter".to_vec());
        let r = validate(Ok(files));
        assert!(r.ok);
        assert_eq!(r.level_reasons[0].because, "skills");
        assert!(r.warnings.iter().any(|w| w.contains("has no description in its front matter")));
    }

    fn official_theme(id: &str, ink_soft: &str) -> BTreeMap<String, Vec<u8>> {
        let manifest = format!(
            r##"{{"format":2,"kind":"plugin","id":"{id}","name":"T","version":"1.0.0","contributes":{{"themes":[
            {{"id":"t","label":"T","mode":"dark","accent":"#4d9df8","accent2":"#c792ea","paper":"#1e1f22","surface":"#26282c",
            "surface2":"#2e3035","line":"#393b40","ink":"#dfe1e5","inkSoft":"{ink_soft}","inkFaint":"#868a92"}}]}}}}"##
        );
        BTreeMap::from([("nekko.json".to_string(), manifest.into_bytes())])
    }

    #[test]
    fn official_validation_accepts_a_nekko_id_and_applies_the_catalog_checks() {
        // The ordinary reader refuses the reserved id; the official one accepts it.
        let r = validate(Ok(official_theme("nekko.ide", "#a9adb5")));
        assert!(r.errors.iter().any(|e| e.contains("reserved for Nekko Labs")), "{:?}", r.errors);
        let r = validate_official(Ok(official_theme("nekko.ide", "#a9adb5")));
        assert!(r.ok, "{:?}", r.errors);

        // A faint colour and bad pictures are named together.
        let mut files = official_theme("nekko.ide", "#3a3c40");
        files.insert("images/preview.png".into(), vec![0; 3 * 1024 * 1024]);
        files.insert("images/shot.gif".into(), vec![1]);
        for i in 0..9 {
            files.insert(format!("images/screenshot-{i}.png"), vec![1]);
        }
        let r = validate_official(Ok(files));
        assert!(!r.ok);
        let all = r.errors.join("\n");
        assert!(all.contains("inkSoft #3a3c40 on paper") && all.contains("too faint to read"), "{all}");
        assert!(all.contains("images/preview.png is 3.0 MB"), "{all}");
        assert!(all.contains("images/shot.gif is not a png, jpeg or webp"), "{all}");
        assert!(all.contains("9 screenshots"), "{all}");

        // A theme that leaves a colour out is named.
        let mut files = official_theme("nekko.ide", "#a9adb5");
        let text = String::from_utf8(files["nekko.json"].clone()).unwrap().replace("\"line\":\"#393b40\",", "");
        files.insert("nekko.json".into(), text.into_bytes());
        let r = validate_official(Ok(files));
        assert!(r.errors.iter().any(|e| e.contains("must set \"line\"")), "{:?}", r.errors);
    }

    #[test]
    fn a_dev_copy_is_a_dev_id_and_a_real_nekko_id_never_installs_from_a_folder() {
        let pkg = dev_package(Ok(official_theme("nekko.ide", "#a9adb5"))).unwrap();
        assert_eq!(pkg.manifest.id, "dev.nekko.ide");
        assert!(!pkg.signature.verified);
        // The folder as it is, read the ordinary way, is refused.
        let refused = package_from_files(official_theme("nekko.ide", "#a9adb5"), &[]).map(|_| ()).unwrap_err();
        assert!(refused.iter().any(|e| e.contains("reserved for Nekko Labs")), "{refused:?}");
        // A folder that fails the catalog checks gets no dev copy either.
        let errors = dev_package(Ok(official_theme("nekko.ide", "#3a3c40"))).map(|_| ()).unwrap_err();
        assert!(errors.iter().any(|e| e.contains("too faint to read")), "{errors:?}");
    }
}
