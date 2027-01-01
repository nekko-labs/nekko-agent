# 0189: A level per item; a plugin shows the highest

Status: Proposed by Davide, 2026-12-21 — Philip to accept. Amends 0157 (one level per plugin).
Issue: nekko-labs/nekko-agent#5458. Part of #1326.
Spec: [plugins.md](../../spec/platform/plugins.md).

## Context

- Decision 0157 gives each plugin one level, computed from its contents: the highest of anything it holds. A plugin with a Style theme and a Mod panel reads as "Mod", and nothing says which part is which.
- Connectors were the exception: they had no level, so a plugin that brought only connectors read as Style (#5455 fixed this). Connectors now set their level by where they run: a remote one is Mod, a local one Full access.
- The engine already works out a reason for each piece (`level_reasons`), and the table of kinds (`CONTRIBUTIONS`) gives each kind a level, with no optional entries (#5454).

## Decision

1. **Each item has a level.** A theme, saved prompt, What shows choice, panel, monitor, command, settings page, layout, skill, hook or connector has the level of its kind (the table), or for a connector the level of where it runs.
2. **A plugin shows the highest level of its items.** That is the badge on its row and page, and the level in its consent sheet. The author still does not set it. A declared level below the highest item is refused, as now.
3. **The consent sheet and the plugin page list each item with its level,** in the engine's words ("Adds to Nekko"). Full access items keep the strongest warning, and a local connector keeps its trust tick.
4. **Approval stays per plugin.** One fingerprint covers all of its items, so the person approves what they read. An update asks again when any item's level rises, or when an item is added at Mod or Full access (0157 and the 2026-12-10 update rules stay as they are).
5. **Nothing is switched off per item in this decision.** A person cannot keep a plugin's Mod items and drop its Full access hook. That would be a new decision.

## Consequences

- The data shape gains a level on each item in the engine's listing. The plugin's level stays the highest, so every current badge, filter and test keeps its meaning.
- `spec/platform/plugins.md` changes: "Three levels" states the per-item rule, and the connector paragraphs no longer say a plugin with only connectors shows no level (#5455 changed that). The `showsLevel` field is always true and stays in the RPC for now.
- No change to the install path, the fingerprint, or what installed plugins run.
- Code follows after acceptance: the listing change, the per-item rows on the plugin page, and the consent sheet lines. #5456 (layouts as Style or Mod) builds on this: a layout gets its level from its own content, not from the layouts kind.

## Open for Philip

- **Items on or off separately (point 5).** Proposed: not in this round. Say if you want it sooner.
- **Approval per item or per plugin (point 4).** Proposed: per plugin, with the items listed.
