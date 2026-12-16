---
status: accepted; the phone part reversed by 0185
date: 2026-12-11
---

# 0179. A paired phone lists the computer's plugins, switches them, and uses their themes

## Context

Plugins run on the computer (decision 0157). The desktop lists them in Settings › Plugins, turns them on and off, and offers the themes of Style plugins that are on (#4327). The iPhone and Android apps had nothing: the phone gate refused every `plugins:*` channel (#4340, #4341).

Turning a plugin on from a phone changes what runs on the computer. A Full access plugin runs code there, with no OS sandbox outside macOS yet (#4665).

## Options considered

1. **Keep plugins on the computer only.** Phones can't turn off a plugin that misbehaves, or use a theme installed on the computer.
2. **List and switch every plugin, with a signed proof per switch.** Turning on a Full access plugin would take only Face ID or a fingerprint.
3. **List every plugin, turn any one off, and turn only Style and Mod plugins on.** A Full access plugin is turned on at the computer.

## Decision

Option 3. Davide Ghezzo chose it on 2026-12-11.

- `plugins:list`: read-class. Each plugin is cut to `id`, `name`, `version`, `level`, `enabled`, `showsLevel`, `verified` and `blocked.reason` (`PHONE_PLUGIN_VIEW`). Hashes, permissions and connectors stay on the computer.
- `plugins:contributions`: read-class. The phone receives only the themes, each flattened to its id, its plugin's id and name, and its label, mode and colours (`PHONE_PLUGIN_THEME_VIEW`). No file paths, problems or other kinds of contribution.
- `plugins:setEnabled [id, on]`: change-class, with a signed proof per call, and logged in the device's activity. The gate accepts only a non-empty id and a boolean. The computer refuses to turn on a Full access plugin when the call comes from a phone (`check_phone_call` in `crates/nekkod/src/plugins.rs`). Turning one off is always allowed.
- **Paired computers do not get `plugins:setEnabled`**, because a computer signs without a presence check (decision 0040).
- `plugins:changed { id }` is relayed, so a phone's Plugins screen and its themes follow installs and switches.
- **Match my computer** follows a plugin theme: the public look (`appearance:updated`) now carries a `themePreset` shaped `<plugin id>:<theme id>`, checked against the plugin and part id rules.
- Installing, removing and the catalog stay on the computer.

## Consequences

- A phone can turn off a plugin that misbehaves, even a Full access one, without walking to the computer.
- Turning a Full access plugin back on needs the computer. The phone apps say so instead of offering the switch.
- The iPhone and Android screens come in their own PRs (#4341, #4340).

## Reversed for phones (2026-12-15)

The phone part of this decision is reversed by [0185](0185-plugins-are-desktop-only.md): plugins are desktop only, and phones have no plugin list, no switch and no plugin themes. The desktop and CLI parts stand.
