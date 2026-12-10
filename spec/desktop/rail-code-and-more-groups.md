---
title: "Code and More in the rail, and hiding rail items (2026-12-09)"
area: desktop
---

# Code and More in the rail, and hiding rail items (2026-12-09)

`[implemented 2026-12-09 (#4552); desktop unit and shell-render tests, typecheck, and before/after captures of the full App in a hidden off-screen renderer (dark, 1280×820: rest, open, groups open, right-click menu, hidden item, Settings > Sidebar, Fleet); not yet checked in the light theme, the packaged app or the Local Web UI]`

**User intent (Philip, 2026-12-09):** the desktop's left rail should work like the phone's side panel, with a **Code** section and a **More** section holding the related pages. Skills and Connectors move out of Settings into the rail, Fleet joins More, and people can right-click a rail item to hide it and turn it back on in Settings.

## The rail

- Default order: **Agents, Library, Code** (Git, Automations), **Models, More** (Skills, Connectors, then Fleet, Training, Design and Memory when their experimental switch is on), **Settings**, then Send feedback below the divider. Models stays on the rail itself (Philip's choice over moving it into More).
- **Code** and **More** are group heads: a click opens or closes the group in place, its rows directly under the head. Groups start closed, as on the phone, and the rail remembers on this computer which were left open (`nekko.railGroups` in local storage). Each head has a chevron that turns down when open (shown with the labels); `aria-expanded` carries the state.
- Rows inside a group sit on the same 40px rows as the rest, so the one sliding tile still lands square on them. A smaller mark in softer ink says they belong to the head above. Opening a group brings its rows in one after another (a short fade and an 8px slide, 30ms apart); under Reduce Motion they only fade. The entrance runs even while the window is unfocused, which otherwise holds every animation at its first frame and would leave the rows invisible.
- While a group is closed, its head lights up when one of its pages is open.
- Drag, or Alt+Up / Alt+Down, reorders an item among its siblings only: top-level items among themselves, a group's rows within the group. The order is the existing `navOrder` setting, which now holds the group ids too. A saved order from before the groups gets them once (`navOrderVersion` 3): Code right after Library, More right before Settings, everything else where the person put it.
- Phones keep their bottom tab bar; nothing changes there.

## Hiding items

- Right-click any rail item or group head (or Shift+F10 / the menu key on a focused one) for **Hide <item>** (a group says "and what is in it") and **Choose what the sidebar shows…**, which opens Settings at the Sidebar section. Hiding shows a notice with **Undo**.
- **Settings > Appearance > Sidebar** lists every item in rail order, a group's rows indented under it, each with a switch. Agents and Settings are always shown and are not listed (Settings is where hidden items come back). Experimental pages appear there only while their switch is on. The command palette finds each switch as "Show <item> in sidebar".
- A group with nothing left in it disappears from the rail. Hiding never disables a page: the command palette and links still open it.
- Stored as `sidebarViews` (one setting, so desktop windows and other clients of the same install agree): only `false` hides. Before this change Skills and Connectors were hidden unless `true`; they now show by default under More, and anyone who had turned one off after turning it on keeps it off.

## Skills and Connectors leave Settings

The Skills and Connectors shortcuts at the top of the Settings rail, and the "Back to Settings" bar on those two pages, are gone: both are ordinary rail pages under More. Customize and Server stay at the top of the Settings rail.

## Fleet

**Fleet** sits under More behind **Settings > Developer > Experimental > Fleet** (off by default), the switch the [fleet page concepts](../../nekko-designs/fleet-page-concepts-design.html) call for. Off, there is no Fleet in the rail or the palette, and opening it lands on Agents. On, it is a placeholder that says what is coming (every connected machine and what it is running: CI runner jobs, Kitts, automations and where each automation may run) and links to Settings > Phone and computers, where the computers are until the page ships. The page itself is planned.

## Boundaries

No new permissions, credentials, network calls or stored data beyond the `sidebarViews` and `navOrder` settings and one local-storage key. Decision: [0170](../../docs/decisions/0170-the-desktop-rail-groups-pages-under-code-and-more.md).

## Plugins under More (2026-12-10, #4666)

**User intent (Davide, 2026-12-10):** the plugin manager gets its own rail entry under More, right after Connectors, like Skills and Connectors. It opens the same manager as Settings › Plugins, which stays where it is. Plugin pages (the icons plugins add to the rail) are not moved. A rail order saved before this change gets Plugins placed after Connectors once (`navOrderVersion` 4); after that the person's order is kept.
