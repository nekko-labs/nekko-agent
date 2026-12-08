---
title: "Plugins: Style, Mod and Full access levels, and Connectors"
area: platform
---

# Plugins: Style, Mod and Full access levels, and Connectors

`[Planned. Implemented 2026-12-07 in Rust (crates/nekko-plugins), unit-tested and not used by the app: manifest format 2 and the computed level, with the schema and TypeScript types generated from it (#4322); reading a .nekko zip and checking its signatures (#4323); installing, listing, turning on and off and removing plugins through nekkod's `plugins:*` RPC and `nekko-agent plugins` (#4324); the list of what the plugins that are on add, each piece with its plugin, and the plugin log (#4325). Shown 2026-12-07: Settings › Plugins with the level badges and the consent sheet (#4326), themes from Style plugins in Appearance (#4327), and skills from plugins (#4328). Implemented 2026-10-28 in TypeScript, unit-tested and not used by the app: the layout and customization documents, and the mod sandbox's policy and bridge. Of what a plugin adds, themes and skills apply so far.]`

**User intent.**
- Philip, 2026-10-28: "Let's enable people to customize their UI however they want." People can rearrange, restyle, extend or replace the interface, and share what they make as a package in an open, non-proprietary format.
- Philip, 2026-12-07: keep the three layers, because "safe, styling only" next to "runs code, can be harmful" tells people what they are installing. Call them plugins, with mods as one of the levels. Skills are not safe. MCP servers are connectors, their own type. The parser is in Rust.
- Plugins carry agent features too (skills, commands, hooks), the way plugins do in other agent apps, so one package can add a panel and the skill that fills it.

Why this shape: [decision 0157](../../docs/decisions/0157-everything-is-a-plugin-with-levels-computed-from-its-contents.md), which amends [0032](../../docs/decisions/0032-three-layers-and-the-nekko-package.md). Agent tools from a plugin: [0033](../../docs/decisions/0033-mods-may-run-agent-tools-behind-a-permission.md). Plan: #1326.

## Three levels

Every plugin shows one level. Nekko computes it from what the plugin contains and takes the highest. The author never sets it.

| Level | What people see | What puts a plugin here |
|---|---|---|
| **Style** | Safe, styling only | themes, fonts, colours, which pieces show and where they sit ([What shows](../desktop/show-or-hide-each-piece.md)), saved prompts |
| **Mod** | Runs in a sandbox, asks for permissions | panels, board panes, dock monitors, chat header and footer widgets, commands, a settings page, custom layouts, skills |
| **Full access** | Runs code on your computer, can be harmful | hooks, `tools:run` |

- A theme bundled with a hook is Full access.
- Skills are Mods: they run no code, but they tell the agent what to do. What the agent then does goes through the tool policy as usual.
- Saved prompts are Style: they are text the person picks and sends.

## Connectors

MCP servers are **Connectors**, next to the built-in connectors (GitHub, Slack, Gmail and the rest), not a plugin level.

- People add a connector by hand, or a plugin brings one. Either way it is listed under Connectors, a plugin's ones labelled with the plugin.
- The consent sheet says when a connector runs a program on the computer (a local server) and which hosts a remote one talks to.
- A connector never raises a plugin's level, but it shows its own badge beside it: **Local connector** (runs a program on your computer, danger colour, with the Full access warning and trust tick on the consent sheet) or **Remote connector** (talks to its host). A plugin with only connectors shows that badge and no level, so "Safe, styling only" is never shown for something that runs a program.
- Connector output is untrusted content for the taint gate ([0054](../../docs/decisions/0054-gate-egress-in-chats-that-read-untrusted-content.md)), tools that act still ask ([0063](../../docs/decisions/0063-mcp-tools-that-can-act-ask-and-new-recipients-ask.md)), and private data going out still asks ([0065](../../docs/decisions/0065-outward-calls-that-carry-private-data-ask.md)).
- A plugin's connectors are never copied into the person's own list: they are on while the plugin is, and turning it off or removing it takes them away. The removal confirmation says its connectors go too.

## The `.nekko` package

- A plain zip with a `nekko.json` manifest at its root: a reverse-DNS id, name, semver version, author, licence, the platforms it supports, the permissions it asks for, the network hosts it may reach, and what it contributes.
- Format 2 has one kind, `plugin`. Format 1's kinds (`customization`, `mod`, `layout`) never shipped and are replaced.
- The schema is published and generated from the Rust definition, so anyone can make or inspect a package with ordinary tools.
- An optional `SIGNATURES` file lists a SHA-256 for every file plus signatures over that list. **Verified by Nekko** means the Nekko Labs key, held offline and never in CI, signed exactly these bytes.
- Limits: 20 MB and 2,000 files, no links, encrypted entries, absolute paths or `..` entries, and every entry is checked before anything is unpacked. A Style plugin carries no code (scripts, HTML, WebAssembly or SVG). `nekko.*` ids are reserved for Nekko Labs.

## The engine owns plugins

- nekkod reads, checks, verifies, installs, turns on and off, and removes plugins. The desktop, the Local Web UI and the phones are clients of its RPC.
- Every action also has a CLI command (`nekko-agent plugins install|list|enable|disable|remove`), so a plugin can be installed on a computer that runs Nekko only as a model server, with no window.
- Without a dialog, consent is `--approve <fingerprint>`: the fingerprint covers the exact bytes, the level and the permissions, and a mismatch refuses the install.
- Everything a plugin adds (skills, commands, hooks, themes, connectors, surfaces) records which plugin it came from. Turning the plugin off takes all of it away at once, and the activity log names the plugin.

## Boundaries

- **Consent.** Installing always shows the level and, in plain words, what the plugin adds and asks for. Full access gets the strongest warning the app shows. Consent is bound to the package's bytes: an update installs quietly unless its level or permissions grow, and then asks again.
- **Sandbox.** Every Mod surface runs in a sandboxed frame with its own opaque origin, served from `nekko-mod://<id>/`. It never gets the engine token, the preload bridge, cookies or Node. Its content policy blocks all network use unless it holds the `network` permission, and then it reaches only the HTTPS hosts its manifest lists.
- **Permissions**, asked in plain words: `chats:read`, `chats:content`, `chats:write`, `hardware:read`, `usage:read`, `network`, `files:read` and `files:write` (through a picker), and `tools:run`.
- **`tools:run`** makes a plugin Full access. Every call goes through the tool policy with the plugin as the actor, starting at Ask. Calls are limited to folders the person picks, logged under the plugin's name, and stopped when the plugin is turned off. Credentials and the engine token are never reachable, even this way.
- **Hooks** from a plugin are scoped to it and listed one by one on the consent sheet. Their output is untrusted by origin.
- **The way back.** Holding Shift at launch, or `--safe-mode`, starts with every plugin off. A custom layout that fails to draw falls back to the default one.
- **Privacy.** A synced Style choice holds only preferences: no chat titles, folder paths, keys or machine names. A synced list of plugins never installs anything; it only offers Install on other devices.
- **Scope.** Mod surfaces and custom layouts are desktop only at first. The phones list the computer's plugins, turn them on or off and use Style themes (#4340, #4341). Custom layouts stay on the computer where they were made; sharing them is undecided.

## Acceptance

- A plugin's level is computed from its contents, shown on its page and its consent sheet, and a manifest stating a lower level is refused.
- Turning a plugin off removes everything it added, and safe mode starts with every plugin off.
- A plugin installs and works from the CLI alone on a computer with no Nekko window.
- An update that adds a permission, or raises the level, asks again before it applies.
- A Mod surface can't reach the network, the engine token or Node unless granted, and `tools:run` calls show in the activity log under the plugin's name.

## Status

- **Implemented, unit-tested, not used by the app (2026-12-07), in Rust (`crates/nekko-plugins`):**
  - manifest format 2 and the computed level (#4322); `packages/shared/schemas/nekko-package-2.json` and `packages/shared/src/nekko-plugin.generated.ts` are generated from it;
  - `read_package` (#4323): entries checked from the zip headers before anything is unpacked (no links, no encrypted entries, no paths outside the package, no duplicates, at most 2,000 files and 20 MB, enforced while reading too), the files the manifest names must exist (surface pages, the settings page, each skill's `SKILL.md`), a Style plugin may carry no code, and `SIGNATURES` is verified. Packages signed by the earlier TypeScript signer still verify (frozen fixture).
  - Format 1's TypeScript reader, signatures and schema were removed.
  - The plugin manager (#4324): `Store` keeps each version under `<data>/plugins/<id>/<version>/` and the list in `plugins/state.json`. Consent is a fingerprint over the package's content hash, level, permissions, hosts, connectors and hooks. A first install always needs it; an update installs quietly unless the level, permissions, hosts, connectors or hooks grow. nekkod answers `plugins:list|inspect|install|setEnabled|remove` (not yet allowed from the phones), and the CLI has `nekko-agent plugins list|inspect|install [--approve <fingerprint>]|enable|disable|remove`, which exits with code 4 while approval is needed. Not yet: a `plugins:changed` event, and anything a plugin adds being applied.
  - Where each piece came from (#4325): `Store::contributions` lists every theme, What shows choice, saved prompt, panel, monitor, command, settings page, layout, skill, hook and connector that a plugin that is on adds. Each piece has the id `<plugin id>:<part id>` (`origin_of` reads the plugin back), its file on disk and the plugin it came from (id, name, version, level, Verified). The list is computed each time from the plugins that are on, so turning a plugin off, removing it or safe mode takes everything away at once, and a plugin whose files are damaged is left out and reported. `plugins/log.jsonl` records each install, update, switch and removal under the plugin's id and name. nekkod answers `plugins:contributions` and `plugins:log`; nekkod started with `NEKKO_SAFE_MODE=1` lists no contributions. The CLI has `nekko-agent plugins contributions [<id>]` and `nekko-agent plugins log`. Not yet: the skills, hooks, connectors and themes features reading this list (#4327 to #4330), the audit trail naming the plugin when its tool runs (#4334), and Shift at launch in the desktop.
- **Shown in the desktop (2026-12-07, #4326):** Settings › Plugins ([design](../../nekko-designs/plugins-settings-design.html)).
  - Lists the installed plugins with their level as a dot and a word (Style neutral, Mod Petrol, Full access in danger), the version and Verified by Nekko. Each has an on/off switch and Remove, which confirms first because the files are deleted.
  - Install from file sends the `.nekko` bytes to `plugins:inspect`. The consent sheet shows the level and its plain words, then the engine's own lines: what it adds, what it asks to do, what it runs (`consent` in the inspection, made in Rust so the CLI and phones say the same), and whether Nekko verified it. An update that asks for more lists what grew first; one that asks for nothing new installs without the sheet.
  - Full access gets the strongest warning in the app: a danger block saying it runs code and can read, change or send your files, and Install stays off until the person ticks that they trust its maker.
  - A package that fails its checks shows the engine's reasons as they are.
  - The page keeps no plugin state of its own; it only calls `plugins:*`, so the Local Web UI client has the same methods.
- **Themes from Style plugins (2026-12-07, #4327):**
  - A theme in `contributes.themes` has an id, a label, the mode it is made for (`light` or `dark`), two accents, an optional swatch of 1 to 4 colours and optional surface and ink colours (`paper`, `surface`, `surface2`, `ink`, `inkSoft`, `inkFaint`, `line`). Every colour must be `#rrggbb`; anything else refuses the package, so a theme can't reach the page's styles any other way.
  - The desktop reads them from `plugins:contributions` only, at start and whenever Settings › Plugins changes something. They show in Appearance under **From plugins**, each with its colours as a swatch and the plugin's name in its tooltip, and apply like the built-in themes. Picking one sets its own mode; its surfaces are set on the page, the built-in ones stay in `styles.css`.
  - Switching light or dark while a plugin theme is on goes back to Nekko's own look in that mode. Turning the plugin off or removing it does the same with System, so nothing is left half applied.
  - Not yet: the phones (a phone mirroring the desktop's look gets a theme id it doesn't know; what it then shows is not checked yet) (#4340, #4341), and the onboarding theme step, which shows only the built-in themes.
- **Skills from plugins (2026-12-07, #4328):**
  - A skill a plugin that is on carries (`contributes.skills`, a folder with a `SKILL.md`) is read in `crates/nekko-workspace/src/skills.rs` from the engine's list of what plugins add, never from a copy. It is listed as `/<plugin>:<name>`, `<plugin>` being the last part of the plugin's id (`/kit:review` for `com.example.kit`), and its id is the plugin piece's (`com.example.kit:review`).
  - It shows in Customize › Skills under **Nekko plugins**, each card saying **From <plugin name>**; in the composer's `/` menu with the other imported skills; in automation skill steps under Plugins; and on the phones through `skills:runnable` (source `nekko-plugin`, shown as Plugin on Android; iOS shows no source).
  - Its `allowed-tools` and `argument-hint` work as for other skills. A `SKILL.md` without instructions, larger than 256 KB, or reached through a link out of the plugin's folder is left out.
  - Turning the plugin off, removing it or safe mode takes its skills away; Settings › Plugins refreshes the skill list after each change.
  - Not yet: plugin-provided slash commands other than skills (format 2's `commands` are palette commands run by a Mod surface, listed in the surface registry, #4332, and drawn with Mod frames, #4333); Claude Code plugins enabled in Claude Code are still read from `~/.claude` for automations; added ones are Nekko plugins (#4331).
- **Connectors from plugins (2026-12-07, #4329):**
  - nekkod builds the MCP server list each time it is needed (a turn's admission, `mcp:status`, `mcp:sync`, the Hypergate connect) from the person's own servers in settings, then each connector a plugin that is on brings, read from `plugins:contributions` (`crates/nekkod/src/plugins.rs`, `mcp_servers`). Nothing is written into settings.
  - A plugin's connector runs under the id `<plugin id>:<connector id>` with every character other than a letter, digit or `-` made `-` (`com.example.notes:notes` is `com-example-notes-notes`), so its tools are `mcp__com-example-notes-notes__<tool>`. If the person already has a server with that id, theirs wins. Its row in `mcp:status` has `plugin: { id, name, connector }`.
  - A local connector starts in the plugin's folder, so it can run files the plugin ships. A remote one connects without a token: signing in to one is not built yet.
  - It is on while its plugin is. A chat can still switch it off in the Mode panel like any other server.
  - `plugins:list` and `plugins:inspect` carry `connectors` (each local, or remote with its host) and `showsLevel`. Settings › Plugins and the consent sheet show the **Local connector** and **Remote connector** badges. A local connector gets the danger block and the trust tick, and a plugin with only connectors shows no level. The CLI prints the same badges.
  - Settings › MCP servers lists them under **From plugins**, with the plugin's name and a Manage link to Settings › Plugins. The MCP menu and the Mode panel list them too, labelled with the plugin. `nekko-agent connectors list` lists the person's servers and the plugins' ones without starting any.
  - MCP tool output was already untrusted for the taint gate (`taint.rs`), so a plugin's connector is held to the same rules as one added by hand.
  - Not yet: one Connectors page for built-in connectors and MCP servers together (#4400), signing in to a plugin's remote connector, and restarting a running connector when its plugin updates (today it restarts when switched off and on).
- **Hooks from plugins (2026-12-07, #4330):**
  - A hook a plugin that is on brings (`contributes.hooks`: `PreToolUse`, `PostToolUse` or `TurnEnd`, an optional tool matcher and timeout) runs exactly like the person's own (`crates/nekko-tools/src/hooks.rs`). nekkod reads the list each time from `settings.hooks` and then `plugins:contributions` (`plugins.rs`, `hook_rules`), at turn admission, before each tool call and when a reply ends. Nothing is copied into settings, so turning the plugin off, removing it or safe mode stops its hooks at once.
  - It runs from the plugin's folder, so it can run the scripts the plugin ships. `NEKKO_WORKSPACE` is the chat's folder and `NEKKO_PLUGIN_ID` its plugin; the JSON on stdin is the same as for the person's own hooks.
  - Its label names the plugin ("[hook fmt from Formatter]"), and the audit trail records each tool call a plugin's hook matched, with the plugin's id.
  - What it says is untrusted by origin: a `PostToolUse` note from a plugin's hook, or a block from a `PreToolUse` one, taints the chat for the egress gate ([0054](../../docs/decisions/0054-gate-egress-in-chats-that-read-untrusted-content.md)), and the tool result keeps `untrusted: true` so a reopened chat stays tainted. The person's own hooks stay trusted.
  - Hooks make a plugin Full access, as before. The consent sheet lists each one with when it runs and, for tool hooks with a matcher, which tools ("Runs ./guard.sh before the agent uses a tool, only for bash").
  - Settings › Hooks lists them under **From plugins**, read-only, with a Manage link to Settings › Plugins. A sandbox chat runs no hooks, the plugins' included.
  - Not yet: switching off one hook of a plugin without turning off the whole plugin.
- **Claude Code plugins (2026-12-08, #4331):**
  - A Claude Code plugin (a folder or zip with `.claude-plugin/plugin.json`) is turned into a `.nekko` package in memory by `crates/nekko-plugins/src/claude_code.rs`, then goes through the same checks, consent sheet, fingerprint and store as any plugin, with the level its contents give it. The same files always make the same package, so the approval still matches at install.
  - Its id is `claude.<plugin>`, or `claude.<marketplace>.<plugin>` when it came from a marketplace (a folder under `~/.claude/plugins/cache/<marketplace>/` keeps it however it is given). Its skills are then `/<plugin>:<name>`, as in Claude Code.
  - **Skills** (`skills/<name>/SKILL.md`, and the paths `plugin.json` names) come over as they are. **Commands** (`commands/<name>.md`) become skills, with their description, `allowed-tools` and `argument-hint`; a skill wins over a command of the same name, and commands in subfolders are left out for now.
  - **MCP servers** (`.mcp.json` or `mcpServers` in `plugin.json`) become connectors (#4329): a command a local one started in the plugin's folder, with `${CLAUDE_PLUGIN_ROOT}` made `.`; an `https://` address a remote one. Plain-http servers are left out; settings (`env`) beyond passing on a variable of the same name, and `headers`, don't come over.
  - **Hooks** (`hooks/hooks.json` or `hooks` in `plugin.json`) become hooks (#4330) with `stdin: "claude-code"`: they read Claude Code's JSON (`hook_event_name`, `tool_name` in Claude Code's names, `tool_input` with `file_path`, `tool_response`) and get `CLAUDE_PLUGIN_ROOT`. Exit code 2, `{"decision":"block"}` and `hookSpecificOutput.permissionDecision: "deny"` all block. `Stop` becomes `TurnEnd`; tool names in matchers become Nekko's (`Write|Edit` is `write_file|edit_file`); other events and prompt hooks are left out.
  - Agents are left out. Whatever is left out is listed on the consent sheet under **Not brought over from Claude Code** (`imported.notes` in the inspection), and by `nekko-agent plugins inspect`.
  - A plugin that brings only local connectors may now carry the code they run; the Local connector badge says it runs a program.
  - nekkod: `plugins:inspect` and `plugins:install` take `{ path }` to a Claude Code plugin's folder or zip, or `{ data }` with its zip; `plugins:claudeCode` lists the Claude Code plugins installed on the computer (highest version in the cache, whether Claude Code has it on, and the version added here). Settings › Plugins shows them under **From Claude Code** with Add, Update or Added, and Install from file takes a `.zip`. The CLI has `nekko-agent plugins claude-code` and installs from a folder (`{ path }`, so only on a local engine).
  - A Claude Code plugin that is both on in Claude Code and added here lists its skills once: the Nekko plugin's come first and have the same names.
  - Not yet: commands in subfolders, Claude Code's agents, MCP server settings and headers, the `SessionStart`, `UserPromptSubmit` and other hook events, `$ARGUMENTS` in commands (kept as written), installing from a marketplace that isn't installed in Claude Code yet, and keeping an added plugin in step when Claude Code updates it (Settings offers Update).
- **Surface registry (2026-12-08, #4332, was CUI-6):**
  - `crates/nekko-plugins/src/surfaces.rs` lists every official surface with a stable id (`view.models`, `pane.terminal`, `monitor.git`, `control.effort`, `command.new-chat`, `overlay.palette`), its kind, label, the slots it may sit in (the first is where it goes unless moved) and its platforms. Controls reuse the Simple-mode catalogue ids, and a shared test keeps the two lists equal, so choices saved under that catalogue carry over.
  - Slots: `rail`, `titlebar.start`, `titlebar.end`, `main`, `board`, `board.pane`, `dock.monitors`, `chat.header`, `chat.conversation`, `chat.composer`, `chat.footer`, `settings.section`, `palette`, `overlay`.
  - A plugin's panels may go in `main`, `board.pane`, `chat.footer` and `settings.section`, its monitors only in `dock.monitors`, its commands in the palette. Any other slot refuses the package; the schema lists the same slots.
  - The official half is generated into `nekko-plugin.generated.ts` (`OFFICIAL_SURFACES`, `SURFACE_SLOTS`), so the desktop draws its frame without waiting for the engine. nekkod `plugins:surfaces` returns the whole registry: official surfaces, then the panels, monitors and commands of the plugins that are on, each with the plugin it came from and its page on disk (`nekko-agent plugins surfaces [<slot>]`).
  - The desktop's rail, the page for each view, the window kinds on the wall, the Monitors dock and the command palette's fixed entries read their ids and words from the registry. `slotAllowed()` is the check `resolveSlots` takes.
  - An id nobody registers draws a placeholder: a page this version doesn't have says so, and a plugin's panel on the wall (kept by its id, `<plugin id>:<part>`) says its plugin is off or removed, with Open Plugins. The wall keeps the panel so it comes back with the plugin.
  - Not yet: moving surfaces between slots (layouts, #4336), and overlays reading from the registry (they are listed only).
- **Implemented, unit-tested, not used by the app (2026-10-28, #1327), in TypeScript:** `ui-layout.ts`, the layout and customization documents and slot resolution.
- **Mod frames (2026-12-08, #4333):**
  - nekkod `plugins:asset [plugin, path]` serves a file of a plugin that is on and has panels or monitors, never `nekko.json` or `SIGNATURES`, never a path outside the package, nothing in safe mode. It answers with the file's type and the content policy (`crates/nekko-plugins/src/sandbox.rs`): `default-src 'none'`, its own scripts, styles, pictures and fonts, and `connect-src` only to the manifest's HTTPS hosts once `network` was granted.
  - The desktop's main process registers `nekko-mod://` as a standard, secure scheme and passes each request to `plugins:asset` (`main/modProtocol.ts`); anything refused is a 404. The app's page allows `frame-src nekko-mod:`.
  - `ModFrame` loads `nekko-mod://<plugin>/<entry>` with `sandbox="allow-scripts"` and no `allow-same-origin`, so the page has an opaque origin. On its first load it gets a `MessagePort` (`{ type: 'nekko-bridge', version: 1, theme }`); calls are `{ id, method, params }`, answers `{ id, result }` or `{ id, error }`, and `{ type: 'theme', theme }` follows the app's look. A frame that loads anything else afterwards (it navigated or reloaded itself) is disconnected and shows Reload panel, so no other page can pick up the plugin's permissions. A change in the plugin's grants loads the page again.
  - The bridge (`renderer/mods/bridge.ts`) checks the permission of each method before its handler runs (`renderer/mods/handlers.ts`): `ui.toast` (named after the plugin), `view.open` (registry views only), `storage.get/set` (this plugin's own keys, 64 KB each), `chats.list` and `chats.messages` (titles; user and assistant words only, never incognito chats or tool output), `chats.start/send/stop`, `hardware.read`, `usage.read`, `files.pick` (the file's name and text, never its path) and `files.save` (the save dialog picks where). `tools.run` came with #4334 (below).
  - A plugin's panels that may sit on the wall are listed under **From plugins** in the wall's + menu; on the wall they draw in their frame, or the placeholder while the plugin is off. The Local Web UI says plugin panels open in the desktop app.
  - Not yet: plugin monitors in the Monitors dock, panels in `main`, `chat.footer` and `settings.section`, plugin commands in the palette, and a small script plugins can include to talk to the bridge (#4342).
- **tools:run (2026-12-08, #4334, decision 0033):**
  - A plugin granted `tools:run` asks the engine to run an agent tool as itself: nekkod `plugins:runTool [plugin, { tool, input }]`, from the frame's `tools.run`. Only `read_file`, `write_file`, `edit_file`, `list_dir`, `glob`, `grep` and `bash`; no MCP tools, background processes or browser.
  - Only in the folders the person picked for that plugin (`plugins:toolAccess`, `plugins:setToolAccess`, kept as `plugins/<id>/tool-access.json`; Settings › Plugins **What <plugin> may run**, or `nekko-agent plugins tools <id> ask|guardrails [<folder>...]`). The plugin can't set them: the bridge has no method for it. The disk root, the home folder and anything above it, Nekko's data folder, and `.ssh`, `.aws`, `.gnupg`, `.config`, `.kube`, `.docker`, `.nekko`, `.claude` and the Keychains can't be picked. Until a folder is picked, every run is refused.
  - Each plugin has its own policy, starting at **Ask** (every run asks) whatever the chat default is; the person can lower it to **Guardrails** (only file changes the guardrails flag ask), never further. Commands ask every time under either policy, because their reach is read from their words, not fenced by the system. A path outside the folders is refused without asking.
  - Runs use the workspace jail with the folders as its workspaces, the guardrails with `secret-exfil` set to deny, and a plain environment for commands (PATH, HOME, locale and temp only: no engine token, provider keys or chat secrets). A path that looks like a credential (`.env`, keys, `.pem`, `credentials.json`, `.netrc`, `.npmrc` and the like) is refused.
  - The question goes to every app on the engine (`plugins:toolAsk`, `plugins:toolAskDone`, `plugins:toolAsks`, `plugins:answerToolAsk`); the desktop shows **<plugin> wants to …** with Don't allow and Allow once. Unanswered after 10 minutes is a no.
  - Each run is in the plugin log as `toolRun` (the tool, what it touched, the answer; never file contents) and in the audit trail as `audit/plugin-<id>.jsonl`. Turning the plugin off or removing it cancels its runs and says no to its questions.
  - The install sheet adds a line about running tools to the Full access warning, and says Nekko hasn't checked who made it when the plugin isn't verified.
  - Not yet: the security review of all this (#4337), an OS sandbox for plugin commands, and the question on phones.
- **Your look as one document, and as a Style plugin (2026-12-08, #4335, first of three PRs):**
  - Simple and Expert are gone ([0144](../../docs/decisions/0144-a-show-or-hide-switch-per-piece-replaces-simple-and-detailed.md)), so there are no `nekko.simple` and `nekko.expert` layout documents: a person's look is their What shows switches, theme, rail and placements ([0157](../../docs/decisions/0157-everything-is-a-plugin-with-levels-computed-from-its-contents.md): Style builds on What shows).
  - The engine keeps it as one document (`crates/nekko-plugins/src/style.rs`, nekkod `customizations:get`, `customizations:update`, event `customizations:changed`): `pieces` (What shows), `theme` (mode, preset, accents, fonts, text size), `nav` (the rail's order and optional views), `placements` and `deviceOnly`. The theme and rail stay in `settings.json`, where the app reads them; pieces, placements and device-only fields are `customizations.json`. Bad fields are dropped, never fatal.
  - The desktop's What shows choices moved from this computer's storage into the engine; the first window to reach an engine with none hands its choices over, so nothing changes on screen. A copy stays on the computer for the first frame, and every window follows `customizations:changed`.
  - **Export your look…** in Settings › Look and layout › Your look (or `nekko-agent plugins export-style <file> [<name>]`) writes a Style plugin with `plugins:exportStyle`: the person's pieces as on or off, and the theme on screen as colours (mode, accents and surfaces). Its id is `local.<name>`, its version grows with time, so exporting again under the same name updates the earlier one where it is installed. The engine reads the package back with the normal checks and refuses anything that isn't Style. Fonts, text size and the rail stay on the computer: a plugin has no field for them.
  - Importing is installing it. Installing one of your own exports (a `local.` Style plugin) switches to its theme.
  - A Style plugin's pieces now apply while it is on, under the person's own choices: they replace the defaults, a piece the person switched stays their way, and turning the plugin off takes its choices away.
  - **Sync (second PR):** the document syncs end to end encrypted as the `prefs` collection (`crates/nekko-cloud/src/prefs.rs`, nekkod `prefs_sync.rs`), one record per field, newest change wins; Settings › Sync › What syncs has **Your look**, on while sync is. A field kept on this device only is neither sent nor taken. A computer that joins keeps what it set its own way: such a field is pinned to it, and fields it never changed follow. A field back at its default goes up as null. The desktop re-reads its settings when the theme or rail changes elsewhere. Pro and up, live when sync is ([SYNC-ENCRYPTION](../../docs/SYNC-ENCRYPTION.md#what-syncs)).
  - **Settings › Look and layout (third PR, 2026-12-08):** the page that was Appearance. Its first section, **Your look** (`YourLookSection.tsx`), has one switch per field (What shows, Theme and text, Side bar, Moved pieces): on, it follows the person's other computers; off, it stays on this one (`deviceOnly`). When fields were pinned on joining, a note says so. Export your look moved here from Settings › Plugins.
  - **Following again:** a field switched back on takes the other computers' value instead of sending this computer's. The cloud remembers which fields were pinned (`Synced.pinned`); when one is no longer, the next sync fetches that field's record and applies it as if nothing had changed here (`follow_again` in `prefs.rs`). If the cloud has no record of it, this computer's value goes up.
- **Planned (#1326):**
  - Custom layouts (#4336).
  - The security review, the catalog, browsing and the Verified badge (#4337 to #4339).
  - The phones (#4340, #4341), and the authoring CLI and skill (#4342).
