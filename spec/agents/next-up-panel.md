---
title: "Next up panel and the Panels toggles"
area: agents
---

# Next up panel and the Panels toggles

`[implemented 2026-12-19: panel, brief, list, to-dos, notes, sources, any side; renderer-verified in an isolated fixture; not yet checked in the packaged app]`

**User intent (Philip):** a panel for the person, not the machines. It gathers what is waiting on you into one place and opens on a short brief. Its top bar has an icon per part (your brief, Next up, to-dos, notes); clicking a part of the brief, such as "waiting on you", shifts to that item. Tickets come in through the existing task connectors. The panel is optional, can sit on any side of the board, and is opened from a button beside **View**; the Monitors button moves up there too, so that spot is where panels are toggled. Design: nekko-brain [`nekko-designs/next-up-panel-design.html`](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/next-up-panel-design.html), direction C (the brief) over direction A (the queue).

## Panels toggles

- Beside **View** on the Agents page toolbar (in the title bar on wide desktop windows), one icon per panel: **Next up** (compass) and **Monitors** (gauge). Each is a pressed/unpressed toggle with a tooltip; on means `--accent`.
- While Next up is closed, its icon carries an `--attention` badge with the number of agents waiting on you (9+ past nine).
- The Monitors dock no longer leaves a show button on the edge of the board when hidden; its header keeps its own hide button. Showing or hiding writes both the Simple and Detailed open states, as the dock's own button always did.

## The panel

- **Placement:** left, right (default), top or bottom of the board, chosen in the panel's **⋯** menu. It wraps the board and the Monitors dock, so the two panels can sit on different sides. The inner edge drags its width (260 to 560px) or, above or below the board, its height (180 to 560px); double-click resets. Size is not saved.
- **Saved:** open or closed, side, current tab and the sources left out, in the wall setting (`commandWall.nextUp`), so they follow the wall. Default: closed.
- **Motion:** opens and closes by growing from its edge with a fade (220ms, `--ease-out`); tab content rises 4px and fades in; a row reached from the brief washes `--accent-soft` once. Reduced motion keeps only fades.

### Tabs (top bar, icons with tooltips)

1. **Your brief** (sun), the default. A greeting with the user's name from Settings, the date, then count pills (waiting on you, agents stopped, tickets yours, to-dos) and up to three short paragraphs: the agent that has waited longest and what it asked, then stopped chats, then tickets and to-dos. Every count and name is a link that switches to the Next up tab and scrolls to that row (or section). The longest wait gets one primary button, **Answer in chat** (or **Review in chat** for an approval). With nothing waiting it says so in one line. The brief is composed from the lists, not written by a model, so it costs nothing and never invents anything.
2. **Next up** (compass), with the waiting count on its icon. Sections:
   - **Needs you:** every chat with a pending question, approval or secret request, the longest wait first, with what it asks and how long it has waited. A click opens the chat on the board. Archived chats are left out.
   - **Unfinished:** chats of your own (not sub-agents, automations or archived) whose last reply was cut off or whose turn failed, updated in the last 7 days, and not running or already waiting on you.
   - **Assigned to you:** open tickets from connected task connectors (Linear, Jira, Trello, Asana, Todoist, ClickUp, a tasks file, Floop), read through the same read-only `fetchConnector` the Agent Monitor's Project group uses, when the panel opens and at most every 5 minutes unless refreshed. A click opens the ticket's link; **Hand off** starts a new agent on the board with the ticket in its message box (`taskPrompt`), nothing sent until Send. A source that fails says so in one line.
   - **Your to-dos:** the open ones, checkable in place.
3. **To-dos** (check): add with Enter, check off, delete with Undo. Open first in the order added, then done, newest done first.
4. **Notes** (pencil): write and save, edit in place (saved on blur), delete with Undo; newest edit first.

### Sources and position (⋯)

Position as Left / Right / Top / Bottom. Sources: "Your agents" is always on; each task connector shows a switch when connected (off leaves it connected for chats but out of Next up) or **Connect**, which opens the Connectors page.

## Related

- [Kitt](kitt.md) plans its own To do (agent conclusions and needs-you items, beside Kitt). Next up is the Agents page's view of what waits on you plus personal to-dos; if Kitt ships, its Needs you and Next up's should share one source.

## Boundaries

- To-dos and notes stay in this computer's app storage (`nekko.nextUp.notebook.v1`); they are not synced, sent anywhere, or shown to agents.
- Tickets are read only; nothing is written back to a task tool. Nothing leaves the machine beyond the connector reads that already exist.

## Not done yet

- **What I did** summaries (today, week, month, year; save to Library or a file), from the same design.
- A model-written brief (the design's local-model option), inline answers to a question from the brief, and Approve/Deny in the list.
- Upcoming (due dates, milestones, calendar) and Planned sections, knowing which connector account is you, and write-back (mark done, comment).
- Syncing to-dos and notes across computers and the phone apps; the panel is desktop (and Local Web UI) only.
