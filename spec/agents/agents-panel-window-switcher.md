---
title: "Agents panel: one column, every kind of window as a row (2026-11-14, 2026-12-09)"
area: agents
---

# Agents panel: one column, every kind of window as a row

## API runs (#5990)

Implemented for newly created chats: benchmark and other API server runs stay out of personal agent lists, including on phones. The authenticated caller determines origin, not the title or prompt. API clients can still list and resume their runs within the same profile. This is a visibility rule, not access control or deletion. Older chats without origin information remain visible. What such a chat asks shows on the Automations page (#6333, [questions from programs' chats](../automation/questions-from-programs-chats.md)).

## Following selection (#5408)

Implemented in the desktop and Local Web UI renderer: to keep your place, the highlight slides between visible chat rows without moving their contents. First selection, offscreen jumps and reduced motion use the resting highlight directly. Scrolling stays native; hover uses a flat wash. No new storage or network access. Real-device scroll performance remains unmeasured.

## Every kind of window in one list (2026-12-09)

User intent (Philip, 2026-12-09): "let's remove the slider toggle for chat types like agent, photo, files, and terminal. Let's just have them show up as rows in the agent list. For terminals, when it's doing nothing, add it to an idle group." And: "folders will be moving over to a left navbar item soon from another agent, so we can remove the nav item from here."

`[implemented 2026-12-09; unit-tested (one list, terminal grouping, Idle group, no switcher); packaged desktop app not checked]`

- **No switcher.** The window-type slider under the header is gone. The panel is one list: agent chats, photo and video chats and terminals are all rows in it, grouped, sorted and filtered by the view options like any agent card. The refresh and view-options buttons are always in the header.
- **Terminals by activity.** Grouped by Activity (the default), a terminal sits by what its shell is doing, read from its passive activity signal: running a command puts it in **Building** (the heading's live count includes it), asking for attention puts it in **Needs input**, and anything else (an idle prompt, an exited shell, a shell nothing is known about) puts it in a new **Idle** group, last, after Done. Idle shows only while it holds a terminal, like Draft and Needs input, so **Always show groups** does not add an empty one. Other groupings (project, date, computer, none) place terminals the way they place chats.
- **Photo and video chats** are chats: they follow the same activity, project, date and computer rules as any agent.
- **Files is gone from this panel.** Connected folders are moving to a left navigation item (another change). Until that lands the folder browser is not reachable from the Agents panel; file windows already on the wall, and an agent's own Files drawer, are unchanged. The `SidebarFileBrowser` component and its tests stay for that move.
- A saved switcher pick (`nekko.agentPanelShows` in `localStorage`) is ignored. No storage, permissions or network use change.

## The window-type switcher (2026-11-14, superseded 2026-12-09)

User intent (Philip, 2026-11-14): remove the panel's vertical/horizontal toggle and the row layout behind it, and put a sliding toggle row at the top of the Agents panel with an icon for each kind of window: agents, terminals, browser, files, and so on. Issue #2787.

`[implemented 2026-11-14; removed 2026-12-09, see above]`

## One column

- The Agents panel is always a column beside the wall. The "Show agents in a row" / "Show agents in a column" button, the row of cards above the wall, its sideways wheel scrolling and its compact header are gone.
- The header keeps **Hide agents** at its left and view options, search and **+** at its right. Collapsed, the show button still heads a strip down the wall's left edge.
- A saved wall from before keeps its shown/hidden state; a saved `orientation` is dropped on load, so someone who had the row gets the column. The setting is now `agentPanel: { show }`.

## The switcher's segments (superseded 2026-12-09)

A sliding segmented control (the Library's `SlideToggle`, icon-only) sits under the header and spans the panel's width. One Gentleface icon per kind of window, named in its tooltip and to screen readers:

| Segment | Icon | Lists |
| --- | --- | --- |
| **Agents** (default) | bots | The agent cards, grouped and sorted by the view options, as before. Terminals and photo/video chats no longer appear here as groups at the top. |
| **Terminals** | terminal | Every open terminal, one card each. |
| **Photos and videos** | image | Photo and video chats. |
| **Files** | folder-open | A file browser: the files open in the agent windows, then the connected folders as trees. See [The Files view: a file browser](#the-files-view-a-file-browser). |

- The highlight slides to the picked segment (240 ms, off under reduced motion). Arrow keys, Home and End move the choice; the group is one tab stop.
- The sliders button (group, sort, show) appears only on the Agents segment, the one list it arranges.
- An empty view says so: "No terminals open", "No photo or video chats", "No folders connected".
- The pick is a per-window preference in `localStorage` (`nekko.agentPanelShows`), like the panel's width and view; anything unrecognised falls back to Agents, including a saved Browsers pick from before that segment was removed.
- The switcher itself makes no host calls.

Not verified: packaged desktop app, the Local Web UI in a real browser.

## The Files view: a file browser (removed from this panel 2026-12-09; moving to the left navigation)

User intent (Philip, 2026-11-20): "Remove the browser tab entirely. For folders, remove the beside an agent. Instead, this should just be a general file browser and show the files that are open in the agent windows. When browsing files, you should be able to open them and see them in an agent window. They should also be editable."

`[implemented 2026-11-20; unit-tested (rows, open list, active mark, folder matching, wall persistence) and checked in the hidden real-renderer fixture (file-browser-sandbox.cjs: tree unfolds in place, a file opens as an editable window and is listed as open and current); packaged app and Local Web UI not checked]`

- The **Browsers** segment is gone. The **Beside an agent** rows are gone from Files too: the panel no longer lists agents outside the Agents segment. An agent's own Browser and Files drawers (its window's buttons) are unchanged.
- **Open** (shown only when a file is open): one row per file open in the agent windows, on the wall or beside an agent, named by the file and tagged with the connected folder it sits in (the deepest one). The file whose window is the active zone is tinted and marked current. Picking a row shows its window.
- **Folders**: every folder connected on this computer, cloned repositories showing `owner/name` at the right. Picking a folder unfolds its tree in place (closed until picked, so no folder is read up front); folders inside unfold the same way, 200 rows at a time.
- Picking a file opens it in a **file window** on the wall: into the active zone, like a chat or terminal, or shows the one already open. It is the app's file editor (edit, undo, save with Ctrl/Cmd+S, auto-save when on); Markdown, HTML and Mermaid open rendered with a **Source** toggle as elsewhere. File windows are kept across restarts (the wall's saved tree now accepts `file`).
- Folders on other computers are not listed: their files cannot be browsed from this one yet.

### Manage connected folders (#3213)

**Add folder…** follows the connected folders and is available when the list is empty. It opens the existing folder picker (a server-side path prompt in the Local Web UI). Cancelling changes nothing. Connecting a folder makes it available in Nekko; it does not attach it to the current chat.

Each folder and cloned repository row has a separate **×** on the right that disconnects it from Nekko, not just one chat. The action leaves files on disk, retains the existing restriction while a chat is using the folder, and does not expand the tree or change the current window. No new filesystem or network permissions are introduced.

Status: implemented in the shared desktop/web renderer. Focused tests and the hidden Windows renderer with a synthetic bridge cover add, cancel, blocked disconnect, keyboard focus, and file browsing at desktop and narrow widths. The native picker, installed app, and live Local Web UI were not exercised. Native phone apps are unchanged.

## Browsers and Files without an agent (2026-11-15, superseded)

The Browsers segment described here was removed on 2026-11-20 and the Files rows below replaced by the file browser above. Browser and Files windows saved on a wall from before still open. The `servers:list` probe stays in the daemon, unused by the panel.

User intent (Philip, 2026-11-15): "the website tab and folders tab should be able to be opened without a connected agent. Web should be served and the folders should be based on currently connected folders and repositories." Issue #2824.

`[implemented 2026-11-15; unit-tested (probe parsing, page test, folder matching, panel rows, wall persistence), daemon integration-tested, probe checked live on macOS; Windows netstat path unit-tested only; packaged app not checked]`

**Browsers** lists the web pages served on this computer, most often dev servers:

- One row per page: its `<title>` (else `localhost:<port>`), with the connected folder it runs from at the right (the deepest connected folder holding the serving process's working folder, so a repository wins over the folder around it), else `:<port>`. Hover shows the address and the serving program.
- Picking a row opens a **Browser window** on the wall at that address: no agent is created or needed. **New browser** opens one on a blank page to type an address into.
- The list is read when the view is shown and every 5 seconds while it stays shown and the window is visible.

What counts as a page (`servers:list`, nekkod, probe in `nekko-machine/src/servers.rs`):

- A TCP port listening on loopback or every address (`lsof` on macOS and Linux, `netstat -ano` on Windows). Ports bound only to another network address are left out.
- Asked for `/` once (1 s limit, `Accept: text/html`); it counts when the reply is a redirect or HTML with a 2xx status or a 401 (a sign-in page). JSON APIs and other apps' HTML error pages (an internal 404) are left out. Well-known non-web ports (SSH, mail, DNS, printing, databases, caches) are never asked.
- Never listed: the daemon itself, the app that started it (the desktop app, or the Local Web UI's server), and the app's model servers (`llama-server`, RPC, speech and image servers).
- Windows asking within 3 seconds share one scan.
- Privacy and security: local only. The channel is not in the phone/relay channel list, so a paired phone or remote computer cannot read it; the scan stays on this computer and sends nothing out. The page request carries no credentials or cookies.

**Files** lists the folders connected on this computer (Settings' saved folders, in their order), cloned repositories showing their `owner/name` at the right. Picking one opens a **Files window** on the wall rooted at that folder, no agent needed. Folders on other computers are not listed here: their files cannot be browsed from this one yet.

On the wall:

- A Browser or Files window is a wall window like a chat or terminal: it opens into the active zone, picking the same page or folder again only shows it, and it is kept across restarts (the wall's saved tree now accepts `browser` and `files` windows). Its strip shows the page's host and port, or the folder's name.
- A window's split compass still offers only chats and terminals; Browser and Files windows come from the Agents panel.
- The agent drawers (an agent's own Browser and Files beside it) are unchanged.
