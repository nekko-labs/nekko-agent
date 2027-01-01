---
title: "Code and Fleet in the rail, and hiding rail items (2026-12-09)"
area: desktop
---

# Code and Fleet in the rail, and hiding rail items (2026-12-09)

`[updated 2026-12-25 (#5802); desktop unit and shell-render tests, captures in a hidden renderer]` **Automations has its own place, right after Agents.** User intent (Philip): "make a new automations icon and move to top level navbar". It sat inside Code, where only developers found it.

- Default order: **Agents, Automations, Library, Models, Code** (Git), **Plugins**, **Fleet**, and the rest as below. Code keeps Git.
- An order someone arranged is kept. Automations leaves the group and lands right beside Code, once (`navOrderVersion` 8).
- Hiding Code no longer hides Automations. It has its own switch, and someone who had hidden Automations keeps it hidden.
- In a narrow window the bottom tabs hold it right after Agents.
- Its icon (#5830) is our own drawing: a teal block and a gold block joined by two curved lines, for work that passes from one step to the next and round again. It replaces the bolt wherever the bolt meant Automations: the rail, the bottom tabs, Automate in a chat's plus menu, and the Automations window on the wall. A bolt that means something else (prompt cache, a saved mode, the Running monitor) stays. On hover the lines draw and the gold block lands, once, in 200ms; still under Reduce Motion. One file draws it: `automationsIcon.tsx`.
- Where this file puts Automations inside Code below, it is history.

`[updated 2026-12-24; desktop unit and shell-render tests]` **Extras is gone, and Fleet is on the rail.** User intent (Philip): "when a user or organization has fleets, we should show the navbar icon by default for them below plugins", and "extras is supposed to be gone now since most of it went into plugins. fleet should be top level, but only shown once a user has fleets enabled."

- **Fleet** sits right below **Plugins**, and shows by itself while the signed-in account owns or belongs to a fleet (an organization). The app asks once per sign-in and remembers the answer for the next launch; creating, joining or leaving one in Settings updates it at once, and signing out hides it. It can be hidden like any other item. The same rule turns on Fleet in **Run on** and the command palette. Sending through Fleet still needs a plan or a server of your own.
- The **Fleet** experimental switch stays until launch, to open the page without a fleet.
- **Training, Design and Memory** sit on the rail itself, last, each only while its experimental switch is on.
- A saved order loses Extras and gets Fleet below Plugins once (`navOrderVersion` 7).
- Where this file says Extras below, it is history.

`[implemented 2026-12-09 (#4552); desktop unit and shell-render tests, typecheck, and before/after captures of the full App in a hidden off-screen renderer (dark, 1280×820: rest, open, groups open, right-click menu, hidden item, Settings > Sidebar, Fleet); not yet checked in the light theme, the packaged app or the Local Web UI. Sub-panels 2026-12-11 (#4684): unit tests, and pointer, keyboard and frame timing in the same hidden renderer, dark and light]`

**User intent (Philip, 2026-12-09):** the desktop's left rail should work like the phone's side panel, with a **Code** section and a **More** section (called **Extras** since 2026-12-11) holding the related pages. Skills and Connectors move out of Settings into the rail, Fleet joins that section, and people can right-click a rail item to hide it and turn it back on in Settings.

## The rail

Inline groups (#4833) implemented 2026-12-14. Checked in a hidden Windows Electron renderer at 1280×820 and 1024×520. Packaged builds and the Local Web UI were not checked separately.

- Default order: **Agents, Automations, Library, Models, Code** (Git), **Plugins**, **Fleet** (while the account has one), then Training, Design and Memory (each when its experimental switch is on), then, since 2026-12-25, your account under a divider, with Settings as the gear at its right end and Send feedback in its menu ([One Account page](account-page.md)). Models moved above Code, and More became Extras, on 2026-12-11 (Philip, #4684). Extras keeps the id `more` in saved settings. Skills and Connectors became sections of Plugins, and Plugins moved out of Extras onto the rail, on 2026-12-23 (#5461; Philip asked for Extras to fold into Plugins).
- **Code** and **Extras** expand down inside the desktop and Local Web UI rail, not beside it (#4833). Each heading toggles its own indented rows. Both can stay open while choosing pages or moving away. Both start closed on launch.
- Enter or Space on a heading opens the group and focuses its first visible row. Escape inside an expanded section collapses just that section and returns focus to its heading. Headings expose their expanded state and closed rows cannot take focus or be read out.
- Each section opens as one block, with only a fade under Reduce Motion. The rail scrolls on short windows. Its single selection tile follows the current page, or the group heading when the page is folded away.
- Drag, or Alt+Up / Alt+Down, reorders an item among its siblings only: top-level items among themselves, a group's rows within the group. The order is the existing `navOrder` setting, which now holds the group ids too. A saved order from before the groups gets them once (`navOrderVersion` 3): Code right after Library, Extras right before Settings, everything else where the person put it. One from before 2026-12-11 gets Models above Code once (`navOrderVersion` 5), unless it already was. One from before 2026-12-23 gets Plugins right above Extras once (`navOrderVersion` 6).
- Phones keep their bottom tab bar; nothing changes there.

## Hiding items

- Right-click any rail item or group head (or Shift+F10 / the menu key on a focused one) for **Hide <item>** (a group says "and what is in it") and **Choose what the sidebar shows…**, which opens Settings at the Sidebar section. Hiding shows a notice with **Undo**.
- **Settings > Appearance > Sidebar** lists every item in rail order, a group's rows indented under it, each with a switch. Agents and Settings are always shown and are not listed (Settings is where hidden items come back). Experimental pages appear there only while their switch is on. The command palette finds each switch as "Show <item> in sidebar".
- A group with nothing left in it disappears from the rail. Hiding never disables a page: the command palette and links still open it.
- Stored as `sidebarViews` (one setting, so desktop windows and other clients of the same install agree): only `false` hides. Before this change Skills and Connectors were hidden unless `true`; they now show by default under Extras, and anyone who had turned one off after turning it on keeps it off.

## Skills and Connectors leave Settings

The Skills and Connectors shortcuts at the top of the Settings rail, and the "Back to Settings" bar on those two pages, are gone: both are sections of the Plugins page (they were rail pages under Extras until 2026-12-23). Going to either from the palette, by voice or from a link opens Plugins on that section. Customize and Server stay at the top of the Settings rail.

## Fleet

`[superseded 2026-12-24, see the top]` **Fleet** sat under Extras behind **Settings > Developer > Experimental > Fleet** (off by default), the switch the [fleet page concepts](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/fleet-page-concepts-design.html) call for. Off, there is no Fleet in the rail or the palette, and opening it lands on Agents. On, it is a placeholder that says what is coming (every connected machine and what it is running: CI runner jobs, Kitts, automations and where each automation may run) and links to Settings > Phone and computers, where the computers are until the page ships. The page itself is planned.

## Boundaries

No new permissions, credentials, network calls or stored data beyond the `sidebarViews` and `navOrder` settings and the remembered rail in local storage. Decisions: [0170](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0170-the-desktop-rail-groups-pages-under-code-and-more.md), and [0180](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0180-rail-groups-slide-out-and-a-chat-swipes-in-two-stages.md) for the former sub-panel. [0182](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0182-inline-rail-groups.md) supersedes that part only.

## Plugins under Extras (2026-12-10, #4666)

**User intent (Davide, 2026-12-10):** the plugin manager gets its own rail entry under Extras, right after Connectors, like Skills and Connectors. It opens the same manager as Settings › Plugins, which stays where it is. (Settings › Plugins is gone since #5784.) Plugin pages (the icons plugins add to the rail) are not moved. A rail order saved before this change gets Plugins placed after Connectors once (`navOrderVersion` 4); after that the person's order is kept.
