---
title: "To-dos, notes and reminders"
area: agents
---

# To-dos, notes and reminders

`[implemented 2026-12-20: ordered and nested to-dos, due days, reminders, repeats, ordered notes, the agent's todos tool and reminder notifications; daemon, renderer and notification policy unit-tested; not yet run in the packaged app]`

**User intent (Philip):** the to-dos and notes in Next up should be orderable, to-dos should nest, and they should take due dates and reminders that come through the app's notifications. When someone asks an agent to remind them of something, the agent uses these to-dos, and a reminder can repeat.

## Where they live

`[phone and cloud integration in progress, not yet verified on the combined revision; see #5367]`

- The engine daemon keeps them in the profile's `todos.json` (`crates/nekkod/src/todos.rs`) and is its only writer. Next up reads them over `todos:get`, saves over `todos:save` and hears every change on `todos:updated`, so a to-do an agent adds shows in the panel at once, and a reminder fires whether or not the panel, or any window, is open.
- The lists Next up kept in browser storage before (`nekko.nextUp.notebook.v1`) are brought in once per profile (`todos:import`), notes newest edit first as they showed, and then removed from browser storage.
- Next up saves the whole book on the revision it was made on. A save on an older revision is refused with the current book, and the panel makes the same change again on it, so a to-do an agent added meanwhile is never saved over. The revision check and the write happen under one lock. The daemon keeps the fields it owns (when a reminder was last told, when a repeating to-do was last checked off, when a to-do was made, and which chat's agent added it), whatever a save says.
- An engine without the `todos:*` channels (an older daemon) leaves the panel on browser storage as before. Legacy `notebook.json` data must migrate safely into this authoritative book without losing existing data or overwriting an unreadable source; retain the legacy file until migration is safely complete. The `notebook:*` phone wire remains compatible and applies changes to this same book, preserving fields and ordering a phone does not edit.

## To-dos

- **Order:** the list's order is the order kept. Drag a row by the grip in its left gutter: drop on its top quarter to put it before, its bottom quarter after, or its middle to put it inside as the last sub-to-do. With a row focused, **Alt+Up** and **Alt+Down** move it among its siblings, **Alt+Right** puts it under the sibling above it, and **Alt+Left** takes it out of its parent to just after it. A to-do moves with its sub-to-dos.
- **Nesting:** three levels at most (a to-do, its step, and one more). A move that would go deeper, or into itself, is not offered. The daemon moves a to-do whose parent is gone, or that would loop or go deeper, to the top level.
- **Open, then done:** open to-dos show in their order, each with its sub-to-dos under it, 20px in a level. A done sub-to-do stays under its open parent, struck through. Done top-level to-dos follow, newest done first, with theirs.
- **Checking off:** a to-do takes its open sub-to-dos with it. A **repeating** to-do moves to its next time instead: its reminder and due day step on, its sub-to-dos open again, and it stays open. Checking it off early counts for the coming time; one long overdue moves to the next time still ahead.
- **Details:** a click on an open to-do's title opens **Due** (a day), **Remind me** (a day and time), **Repeat** (daily, weekdays, weekly, monthly, yearly, with "every N" for all but weekdays) and **Add a step under this**. A reminder with no due day makes its day the due day; a repeat with neither counts from today. The row shows the due words (**Overdue**, **Due today**, **Due tomorrow**, a weekday or a date) and, under the title, the reminder ("tomorrow 9:00") and the repeat ("every 2 weeks").
- **Deleting** a to-do deletes its sub-to-dos. Undo puts them all back where they were.

## Notes

- The order kept is the order shown. A new note goes at the top. Drag a note by the grip in its footer (only the grip drags, so its text can still be selected), or focus the grip and press **Alt+Up** or **Alt+Down**. Undo after deleting puts it back in its place.

## Reminders

- The daemon checks every 15 seconds. When a to-do's reminder time comes it publishes `todos:reminder` once. The desktop app's main process turns that into a native notification (kind `reminder`) with the to-do as its title, and "In <parent>" and the repeat as its body. A click opens the Agents page with Next up on To-dos (`nekko-agent://next-up/todos`).
- The person asked to be told, so a reminder shows even while the app is in front. Only the notifications switch in Settings stops it. The same to-do at the same time is told once; its next time is a new reminder.
- A repeating to-do left open rolls on to its newest time when that comes, and reminds again. Reminders whose time passed while the computer was off are told when the daemon next runs.
- Changing a to-do's reminder time, from the panel or the agent, lets it be told again at the new time.

## The agent's `todos` tool

- The person's own chats get a `todos` tool (`crates/nekko-turn/src/plan.rs`): never an incognito chat, a sub-agent, an automation, a workflow run or a goal run. Each call checks that again. It is a direct tool in code mode, since a reminder is one call.
- Actions: `add` (text, `parent_id`, `due`, `remind_at` in local time or `remind_in_minutes`, `repeat`, `every`), `list` (open ones nested in their order, with ids and the current local time; `include_done` for all), `update`, `complete` and `delete` (with its sub-to-dos) by id. An empty string clears a field.
- The tool's description tells the model to use it whenever the person asks to be reminded of something, so "remind me to call Sam at 3" becomes a to-do with a reminder, and "every Monday at 9" a repeating one.
- The tool picker names it "Your to-dos and reminders". The route inventory classes it as profile-level: it reaches only the chat's profile's `todos.json`.

## Boundaries

- To-dos and notes are kept in this computer’s profile. The planned paired-phone route accesses them while the computer is on; optional encrypted cloud sync uses the existing **Saved prompts, modes and skills** switch. Neither changes the agent-access rules below. Phone and cloud integration is not yet verified.
- An agent in the person's own chat can read and change their **to-dos** through the tool. Text it reads goes to that chat's model, as anything else in the chat does (on a cloud model it leaves the machine). **Notes** are never given to agents. Incognito chats, sub-agents and automated runs get no access.
- The model-written brief and What I did still leave to-dos and notes out.
- Usage reports, when on, get fixed words only: to-dos added, done, undone, deleted, reordered, nested, due set, reminder set and repeat set, and notes reordered. Never a to-do's text.

## Not done yet

- Reminders in the Local Web UI: it shows and edits the same to-dos, but only the desktop app posts notifications.
- Phone Next up screens are separate work (#5370 and #5371). A reminder an agent sets from a phone's chat notifies on the computer, not the phone. Verify phone edits preserve nesting, order, due dates, reminders, repeats and daemon-owned fields.
- Snoozing a reminder from its notification, and a time of day for a due day without a reminder.
- Editing a to-do's text in place (delete and add it again for now).
- A packaged-app check of the drag and drop, and of notification clicks on macOS and Windows.

## Related

- [Next up panel](next-up-panel.md): the panel these lists live in.
