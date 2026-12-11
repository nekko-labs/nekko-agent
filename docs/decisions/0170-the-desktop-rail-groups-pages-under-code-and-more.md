---
status: accepted
date: 2026-12-09
---

# 0170. The desktop rail groups pages under Code and More, and every item can be hidden

## Context

The desktop rail was a flat list of every destination, with Skills and Connectors hidden by default and linked from the top of Settings instead (#1178). The phone's side panel had meanwhile grouped its pages under **Code** and **More**. Philip asked (2026-12-09) for the desktop to follow the phone, to move Skills and Connectors out of Settings, to add Fleet under More, and to let people hide rail items with a right-click and bring them back in Settings (#4552).

## Decision

- The rail is **Agents, Library, Code (Git, Automations), Models, More (Skills, Connectors, Fleet and the experimental pages), Settings**. Models stays top-level. Groups open in place and start closed.
- **Every item but Agents and Settings can be hidden**, from a right-click or from Settings > Appearance > Sidebar. `sidebarViews` now means "hidden when `false`", so Skills and Connectors show by default; the Settings shortcuts to them are removed rather than kept beside the rail.
- **Fleet ships as an experimental placeholder** until its page is designed, so the rail has its place without showing an unfinished page to everyone.

## Consequences

- Saved rail orders gain the two groups once (`navOrderVersion` 3), in their default spots.
- Anyone who had turned on and then off the old Skills or Connectors shortcut keeps it hidden; everyone else sees both under More.
- The rail and Settings > Sidebar read their structure from one place (`RAIL_GROUPS` in `nav-order.ts`, `RAIL_ITEMS` in `railItems.tsx`), so a new page picks a group there.
