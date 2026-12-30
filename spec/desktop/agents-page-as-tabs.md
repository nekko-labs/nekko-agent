---
title: "Agents page: open chats as tabs"
area: desktop
---

# Agents page: open chats as tabs

`[Implemented 2026-12-14 (#4957); unit-tested (tab list and status, reorder, close, open, shortcut, the setting and its Settings control); checked in an off-screen Electron fixture of the real Agents page in Light Nekko and Dusk. Not yet tried by hand in the packaged app.]`

User intent: a way to show the Agents page like an editor shows files. Open chats are tabs across the top, one chat fills the area, and the conversation keeps today's content. Design: `nekko-designs/ide-look-design-v2.html`, option B, frames 1 and 2. It is part of the IDE plugin (#1326), which turns it on through a built-in arrangement.

## Behaviour

- **The setting.** `agentsView: board | tabs`, in Settings › Look and layout › Layout › Open chats. Default `board`. The engine keeps it in `customizations.json` next to the chosen plugin layout (`layout`). It is the same on every computer that syncs (since 2026-12-31) and never exports.
- **A tab is a chat window of the board.** Tabs are the chat windows of the saved wall in its reading order, and the active tab is the wall's focused chat. Nothing about open chats is stored twice, so switching to the board and back shows the same chats, and the Agents panel, Ctrl+Tab and the board's own shortcuts keep working. The board's layout (Multi-agent, zones, snap) is kept while tabs are on and comes back untouched.
- **Each tab** shows our status glyph (`StatusIcon`: working, needs you, stopped on an error, done, watching) and the chat's title. The tab that shows is on a wash.
- **× closes the tab.** The window leaves the wall; the chat stays in the Agents panel and the chat list, and nothing is stopped (a working chat keeps working, as when a zone is closed). Closing the tab that shows opens the next, else the previous. Closing the last one starts a new chat, as an empty board does.
- **+ starts a new chat**, as a new tab beside the others. Opening a chat from the Agents panel also adds a tab; it never takes the place of the tab you are on (the board's own panel pick does take the active zone).
- **Drag to reorder.** Dropping a tab on another moves it there. Only the chats move through the windows; their places, sizes and zone names stay.
- **⌘1 to ⌘9** show the first nine tabs (Ctrl+1 to Ctrl+9 and Alt+1 to Alt+9, already the board's way to pick a window, pick the same tabs).
- **One chat fills the area** with the same chat the board's Single agent view draws. The other open chats stay mounted for a quick switch, as the board's focused view already does.

## With the rest of the Agents page

- A plugin layout that is chosen and draws still replaces Nekko's Agents page, tabs included. Tabs are one way to draw Nekko's own page.
- Zones and Edit layout: zones are not drawn in tabs (the chats in them are the tabs), and the View menu offers "Show as a board" instead of Single agent and Multi-agent. Monitors, the Agents panel, the toolbar and the composer stay as they are.
- Multi-screen: a second screen's window keeps its own wall and shows its own tabs.

## Not yet

- The IDE plugin's built-in arrangement that turns tabs on (its own issue).
- Tab overflow past the width of the strip scrolls; there is no tab menu yet.
