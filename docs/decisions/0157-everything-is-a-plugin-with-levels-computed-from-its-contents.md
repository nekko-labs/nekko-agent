---
status: accepted
date: 2026-12-07
---

# 0157. Everything is a plugin, with a Style, Mod or Full access level computed from what it contains

## Context

[0032](0032-three-layers-and-the-nekko-package.md) split customizing Nekko into three layers (customizations, mods and custom layouts), carried in one open `.nekko` zip. #1327 built the format, its signatures and the mod sandbox's walls, but nothing in the app uses them yet. Every layer was about the interface.

Plugins in other agent apps (stablyai/orca, for one) bundle interface pieces and agent features in one package: commands, MCP servers, hooks and, planned, skills. Nekko already has each agent piece on its own (skills and their marketplace in `crates/nekko-workspace`, the MCP client in `crates/nekkod/src/mcp.rs`, hooks in `crates/nekko-tools/src/hooks.rs`), and it already reads the skills and commands of Claude Code plugins for automations. Nothing ties them together: each has its own settings and install path, and none can be turned off as one unit.

Since 0032, [0144](0144-a-show-or-hide-switch-per-piece-replaces-simple-and-detailed.md) replaced Simple and Detailed on the desktop with a Show or Hide switch per piece, so "Simple and Expert as the official layouts" no longer describes the app.

Philip (2026-12-07) wants to keep his three layers, because a label like "safe, styling only" next to "runs code, can be harmful" tells people what they are installing. He asked whether the whole thing could be called plugins, with mods as one of the levels. Philip also said that skills are not safe, that MCP servers are connectors and should be their own type (as the Claude plugin directory keeps them), and that the parser belongs in Rust. Nekko may also run as a model engine with no interface at all (a model server behind someone's app, or a server another Nekko connects to).

## Options considered

1. **Keep 0032 as it is and add a separate plugin system for agent features.** No change to the work already done, but two packages, two install flows and two consent sheets for one idea, and they would collide the first time a mod wants to ship a skill.
2. **One plugin type, and the author declares its level.** Simple, but the label is only as honest as the author, and the label is the whole point.
3. **One plugin type, and Nekko computes the level from the contents.** The highest level of anything inside wins. The author can't make a plugin look safer than it is.
4. **MCP servers inside the plugin levels**, as Orca does. One fewer type, but a connector is something people add, sign in to and remove on its own, and a local MCP server is a program, not a plugin feature.
5. **Connectors raise the level** (a local one to Full access, a remote one to Mod). Keeps one badge, but mixes the two types Philip asked to keep apart, and "Full access" says less about a local server than "runs a program on your computer".

## Decision

Option 3, with connectors as their own type.

- **Everything is a Plugin.** A `.nekko` package has one kind, `plugin`, and every plugin shows one of three levels:

  | Level | What people see | What puts a plugin here |
  |---|---|---|
  | **Style** | Safe, styling only | themes, fonts, colours, which pieces show and where they sit, saved prompts |
  | **Mod** | Runs in a sandbox, asks for permissions | panels and other surfaces in the sandboxed frame, commands, custom layouts, skills |
  | **Full access** | Runs code on your computer, can be harmful | hooks, `tools:run` |

- **The level is computed, never declared.** The engine reads `contributes` and takes the highest level of anything in it. A manifest that states a lower level than its contents is refused.
- **Skills are Mods.** They run no code themselves, but they tell the agent what to do. The agent's actions still go through the tool policy as they do today. Saved prompts stay apart from skills: they are text the person sends themselves.
- **Connectors are their own type.** MCP servers join the built-in connectors as **Connectors**, outside the three levels, with their own page and their own consent. A plugin may bring a connector; it is installed and shown under Connectors, labelled with the plugin. The consent sheet says when a connector runs a program on the computer (a local server) and which hosts a remote one talks to.
- **A connector shows its own badge, next to the level.** Connectors never raise a plugin's level, but "Safe, styling only" must stay true, so a plugin that brings one also shows a connector badge (Philip, 2026-12-07):

  | The plugin brings | Badge beside the level |
  |---|---|
  | a local connector (a program it starts) | **Local connector** · Runs a program on your computer, in the danger colour |
  | a remote connector (an https address) | **Remote connector** · Talks to `<host>` |

  A plugin that brings only connectors shows the connector badge and no level. A local connector gets the same strong warning and trust tick as Full access on the consent sheet, and an update that adds or changes a connector asks again (the fingerprint already covers connectors).
- **`tools:run` is Full access.** The limits in [0033](0033-mods-may-run-agent-tools-behind-a-permission.md) stay: the plugin is the actor, the policy starts at Ask, it works only in folders the person picks, and every run is logged under its name.
- **The engine owns plugins.** nekkod reads, checks, verifies and installs packages in Rust; the TypeScript reader and signature code from #1327 move there. Every action has a CLI command and an RPC, and the desktop and phones are clients of that RPC. A plugin can be installed and approved on a computer with no Nekko window, with `--approve <fingerprint>` bound to the exact bytes, level and permissions.
- **Consent is bound to the package's bytes.** An update installs quietly unless its level or its permissions grow; then it asks again.
- **Style builds on What shows.** A Style plugin's choice of pieces uses the per-piece switches of 0144 (`nekko.pieces`), not a Simple or Expert layout.

## Consequences

- 0032 still holds for the `.nekko` zip, its schema, signatures, the Verified badge and the offline key. Its three layers become this decision's levels, and its `kind` values (`customization`, `mod`, `layout`) are replaced by one `plugin` kind. Format 1 never reached anyone, so nothing migrates.
- The manifest moves to format 2, defined in Rust, with the TypeScript types and the JSON Schema generated from it (#4322, #4323).
- Plugins and connectors keep working on a Nekko engine with no interface, so a later "Nekko as a model engine" feature has nothing to redo here.
- Claude Code plugins can come in as Nekko plugins with a computed level, their MCP servers as connectors (#4331).
- If people install Full access plugins without reading the sheet, the next step is the one 0033 names: a confirmation on every run, which can't be turned off for unverified plugins.
- The plan is tracked in #1326; the spec is [Plugins](../../spec/platform/plugins.md).
