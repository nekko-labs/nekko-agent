---
title: "Code and Extras in the rail, and hiding rail items (2026-12-09)"
area: desktop
---

# Code and Extras in the rail, and hiding rail items (2026-12-09)

`[implemented 2026-12-09 (#4552); desktop unit and shell-render tests, typecheck, and before/after captures of the full App in a hidden off-screen renderer (dark, 1280×820: rest, open, groups open, right-click menu, hidden item, Settings > Sidebar, Fleet); not yet checked in the light theme, the packaged app or the Local Web UI. Sub-panels 2026-12-11 (#4684): unit tests, and pointer, keyboard and frame timing in the same hidden renderer, dark and light]`

**User intent (Philip, 2026-12-09):** the desktop's left rail should work like the phone's side panel, with a **Code** section and a **More** section (called **Extras** since 2026-12-11) holding the related pages. Skills and Connectors move out of Settings into the rail, Fleet joins that section, and people can right-click a rail item to hide it and turn it back on in Settings.

## The rail

- Default order: **Agents, Library, Models, Code** (Git, Automations), **Extras** (Skills, Connectors, Plugins, then Fleet, Training, Design and Memory when their experimental switch is on), **Settings**, then Send feedback below the divider. Models moved above Code, and More became Extras, on 2026-12-11 (Philip, #4684). Extras keeps the id `more` in saved settings.
- **Code** and **Extras** are group heads: a click slides a **sub-panel** out from under the rail's edge, with the group's rows starting level with their head (higher when they need the room). The rail itself never moves or changes height. Clicking the other head swaps the rows in the same sub-panel with a short crossfade; clicking the same head slides it back. `[2026-12-11, #4684]`
- The sub-panel closes when a page is chosen, 250ms after the pointer leaves the rail and the sub-panel, on a press anywhere else, and on Escape. The rail stays open while it is out. It is never left open between launches.
- From the keyboard, Enter on a head opens the sub-panel and moves to its first row; Escape, or choosing a page, returns to the head. Closed, its rows cannot be focused or read out. `aria-expanded` on the head carries the state.
- Motion is one transform, 240ms out and 180ms back, which can turn round midway. Under Reduce Motion the sub-panel only fades.
- A head lights up when one of its pages is open, and so does that page's row in the sub-panel.
- Drag, or Alt+Up / Alt+Down, reorders an item among its siblings only: top-level items among themselves, a group's rows within the group. The order is the existing `navOrder` setting, which now holds the group ids too. A saved order from before the groups gets them once (`navOrderVersion` 3): Code right after Library, Extras right before Settings, everything else where the person put it. One from before 2026-12-11 gets Models above Code once (`navOrderVersion` 5), unless it already was.
- Phones keep their bottom tab bar; nothing changes there.

## Hiding items

- Right-click any rail item or group head (or Shift+F10 / the menu key on a focused one) for **Hide <item>** (a group says "and what is in it") and **Choose what the sidebar shows…**, which opens Settings at the Sidebar section. Hiding shows a notice with **Undo**.
- **Settings > Appearance > Sidebar** lists every item in rail order, a group's rows indented under it, each with a switch. Agents and Settings are always shown and are not listed (Settings is where hidden items come back). Experimental pages appear there only while their switch is on. The command palette finds each switch as "Show <item> in sidebar".
- A group with nothing left in it disappears from the rail. Hiding never disables a page: the command palette and links still open it.
- Stored as `sidebarViews` (one setting, so desktop windows and other clients of the same install agree): only `false` hides. Before this change Skills and Connectors were hidden unless `true`; they now show by default under Extras, and anyone who had turned one off after turning it on keeps it off.

## Skills and Connectors leave Settings

The Skills and Connectors shortcuts at the top of the Settings rail, and the "Back to Settings" bar on those two pages, are gone: both are ordinary rail pages under Extras. Customize and Server stay at the top of the Settings rail.

## Fleet

**Fleet** sits under Extras behind **Settings > Developer > Experimental > Fleet** (off by default), the switch the [fleet page concepts](../../nekko-designs/fleet-page-concepts-design.html) call for. Off, there is no Fleet in the rail or the palette, and opening it lands on Agents. On, it is a placeholder that says what is coming (every connected machine and what it is running: CI runner jobs, Kitts, automations and where each automation may run) and links to Settings > Phone and computers, where the computers are until the page ships. The page itself is planned.

## Boundaries

No new permissions, credentials, network calls or stored data beyond the `sidebarViews` and `navOrder` settings and the remembered rail in local storage. Decisions: [0170](../../docs/decisions/0170-the-desktop-rail-groups-pages-under-code-and-more.md), and [0177](../../docs/decisions/0177-rail-groups-slide-out-and-a-chat-swipes-in-two-stages.md) for the sub-panel.

## Plugins under Extras (2026-12-10, #4666)

**User intent (Davide, 2026-12-10):** the plugin manager gets its own rail entry under Extras, right after Connectors, like Skills and Connectors. It opens the same manager as Settings › Plugins, which stays where it is. Plugin pages (the icons plugins add to the rail) are not moved. A rail order saved before this change gets Plugins placed after Connectors once (`navOrderVersion` 4); after that the person's order is kept.
