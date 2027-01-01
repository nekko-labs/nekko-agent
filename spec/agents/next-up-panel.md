---
title: "Next up panel and the Panels toggles"
area: agents
---

# Next up panel and the Panels toggles

`[implemented 2026-12-19: panel, brief, list, to-dos, notes, sources, any side; renderer-verified in an isolated fixture; not yet checked in the packaged app]`
`[implemented 2026-12-19: What I did as system automations; engine and renderer tested; no real model run checked yet]`
`[implemented 2026-12-19: answering a plain question and approving or denying from the panel; renderer-tested]`
`[implemented 2026-12-19: optional model-written brief (nextUp:brief); daemon prompt and renderer tested; no real model run checked yet]`
`[implemented 2026-12-19: Apple Notes and Apple Reminders, Mac only; parsing and Mac-only gating tested, the scripts compile for macOS; never run on a Mac yet]`
`[implemented 2026-12-19: to-do and notes apps under the To-dos and Notes tabs, and Google Docs as a Google account product; renderer and connector tested against fakes; not yet run against a real Google account]`
`[implemented 2026-12-19: due dates, the connected account as "me", and opt-in write-back for Linear and Floop; connector, daemon and renderer tested against fakes; not yet run against a real Linear or Floop account]`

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

1. **Your brief** (sun), the default. A greeting with the user's name from Settings, the date, then count pills (waiting on you, unfinished chats, optional suggestions, tickets yours, to-dos) and up to three short paragraphs: the agent that has waited longest and what it asked, then tickets and to-dos. Every count and name is a link that switches to the Next up tab and scrolls to that row (or section). The longest wait gets its answer right under its sentence: the options of a plain question, or **Approve** and **Deny** (see Answering from the panel), with **Open chat** beside them; anything else gets one primary button, **Answer in chat** (or **Review in chat** for an approval). With nothing waiting it says so in one line. By default the brief is composed from the lists, not written by a model, so it costs nothing and never invents anything; see Model-written brief for the option.
2. **Next up** (compass), with the waiting count on its icon. Sections:
   - **Needs you:** every chat with a pending question, approval or secret request, the longest wait first, with what it asks and how long it has waited. A click opens the chat on the board. A plain question shows its options and a low or medium risk approval shows Approve and Deny under the row. Archived chats are left out, and so are chats this window does not list (those made through the API server, such as benchmark runs): they have no window to open and are answered through the API. An automation's chat opened from here stays on the board until the person closes it.
   - **Unfinished:** one line, **Review with an agent** and **Show chats**; see [Review unfinished work](#review-unfinished-work-desktop). Counts stopped chats from the last week, and chats with open plan steps, failed or blocked verification, explicit unfinished work or explicit suggestions in the latest final reply, whatever their age. A plan is not proof of merge or release. Excludes archived, running, waiting, watched, scheduled-to-resume, automation and child chats. The choices a `/unfinished` review offers do not count; work picked from it that stops or stays open does.
   - **Assigned to you:** open tickets from connected task connectors (Linear, Jira, Trello, Asana, Todoist, ClickUp, a tasks file, Floop), read through `connector:assigned` when the panel opens and at most every 5 minutes unless refreshed. For Linear and Floop that is the open tasks assigned to the account the connector is signed in as (Linear's `viewer.assignedIssues`, not done or canceled; Floop's `assignee=me&open=true`), each with its due day and status; any other task tool reads as `fetchConnector` does, without dates. Tickets with a due day come first, soonest first, with **Overdue**, **Due today**, **Due tomorrow**, a weekday or a date beside the title; the rest keep the tool's order. A click opens the ticket's link; **Hand off** starts a new agent on the board with the ticket in its message box (`taskPrompt`), nothing sent until Send. A source that fails says so in one line.
   - **Your to-dos:** the open ones, checkable in place.
3. **What I did** (page). See below.
4. **To-dos** (check): add with Enter, check off, delete with Undo. Ordered by drag or Alt+arrows, nested three levels deep, with due days, reminders and repeats; see [To-dos, notes and reminders](to-dos-and-reminders.md).
5. **Notes** (pencil): write and save, edit in place (saved on blur), delete with Undo; in the order kept, new ones at the top, moved by drag or Alt+Up and Alt+Down.

### What I did

**User intent (Philip):** "for the what I did, we should have this be an automation that's set up on their machine. I think a section for system automations would be good so the user understands the system made this for them." So the design's on-demand summary becomes a scheduled automation the person sets up once per period, and the app lists what it runs for them apart from their own automations.

- **Periods:** Today, Week, Month, Year (quiet tabs), each a rolling window (24 hours, 7, 30 and 365 days).
- **Not set up:** one line on what it writes and from what, one on how it runs (a system automation, the default model, waits until you step away on a local model, no incognito chats), and **Set it up**, which creates that period's automation only. Nothing runs until the person asks.
- **Set up:** a status line (Writing…, Last ran today at 09:12 · next tomorrow, Paused, Waiting until you step away, or the error) with **Refresh** (run now; off while writing), then the latest summary as Markdown with **Open chat**, **Copy** and **Save to computer** (`what-i-did-today-2026-12-19.md`). A run under way keeps the last summary on screen until the new one is done.
- A footer link opens the Automations map on its **Built in** kind, or says where to set one up when there is none.

**How it runs.** Each period is a recurring automation task (`tasks.json`) with `system: 'whatIDid.<period>'`, `intervalMs` and `digestMs` equal to the period, and a fixed prompt (`whatIDid.ts`): one or two sentences on what mattered most, then "You", "Agents for you" and "Carried over", bullets, PRs linked, only from the activity given, no tools. On each run the engine appends a digest of the period to the prompt (`crates/nekko-automation/src/digest.rs`) and writes in a fresh chat titled "What I did today · Dec 19", so every summary stays its own chat and one chat never grows by a period's activity per run. The digest comes from the chat list's summaries (no transcript is read): your chats updated in the period, newest first, each with whether it is new, what you asked first, the newest reply, its PRs and how many sub-agents it used; then the automations and workflows that ran with their last reply. Incognito chats, training runs and the What I did chats themselves are left out. It is capped at 24,000 characters (about 6,000 tokens) and says how many it left out. The run policy is the automation's usual one (`background-automations-yield-to-the-user.md`).

### System automations

> **Since 2027-01-01** they are the **Built in** kind on the Automations map, with the same facts and actions ([Only the map](../automation/flow-map.md#only-the-map)). The page described here is gone.

Automations > **System automations** (computer icon, in the page's rail after Scheduled tasks and CI runners) lists the tasks with a `system` field, apart from the person's own: title, what it does ("Writes What I did for the last 24 hours from your chats, every day. Shown in Next up."), cadence and state. **Open latest**, **Run now**, **Pause**/**Resume** and **Remove** (Undo sets it up again; summaries already written stay). Empty, it says where to set one up. The engine keeps `system` and `digestMs` on create; nothing else treats a system task differently.

### Review unfinished work (desktop)

`[implemented 2027-01-01 (#6352): panel, command and list; renderer and daemon unit-tested; no live model run checked yet]`

**User intent (Philip):** the per-chat rows ("Draft follow-up", "Draft recovery") were not helpful. Consolidate them into a command that has an agent review the unfinished chats and answer with one list of to-dos, from which the person picks the ones they want.

- **Panel.** The brief and the Next up tab show one section: the count, one line on what the review does, **Review with an agent** and **Show chats**. The rows are closed until asked for (open when reached from the brief), one line of detail each, with **Mark done** (complete and archive) on hover. Drafting a follow-up into a single chat is gone: open the chat instead.
- **Review with an agent** opens a new agent on the board with `/unfinished` attached. Nothing is sent until Send, so the person picks the model and folders first.
- **`/unfinished`** is a built-in skill, so it is also in the composer's `/` menu. The agent checks each open step against the pull requests, branches and files it can reach, changes nothing, merges chats about the same work, drops what is done, and answers with at most 12 to-dos in a `choices` block, recommended ones ticked. It then names the chats that look finished. The picks come back as the next message and it does only those, continuing from existing work.
- **The list travels in the message** (`unfinishedReview.ts`), added when it is sent, not read through a tool: Claude Code and Codex chats do not get `search_chats` and `read_chat`. Each chat has its title, id, day, why it is listed, first request (200 characters), open steps or suggestions, latest reply (200 characters) and up to five pull requests. Unfinished work comes before suggestions, newest first, up to 24,000 characters (about 6,000 tokens); it says how many older ones were left out.
- **Privacy.** On a cloud model those excerpts leave the computer, as reading another chat does. Incognito chats are never listed. A chat that is incognito, sandboxed or has **Read other chats** off gets no list and says so.
- **Never queued.** In a busy chat `/unfinished` is not queued (a queued message is stored as text, so the excerpts would go out even if Read other chats was turned off meanwhile), and Fleet, which takes the typed words only, does not get it. Both say so and keep the draft.
- **Outside text.** Other chats may quote the web, so the list opens with a fixed sentence (`OTHER_CHATS_MARK`) and the engine treats the chat as having read outside text (`taint.rs`, decision 0054): sending data out asks first.
- **Refresh brief** reloads chat summaries, running and pending state, the notebook and included ticket sources. It requests fresh wording even for unchanged facts only when model writing is enabled and there are eligible facts.
- The local summary index collects up to three short plain-text excerpts (120 characters each) from explicit English labels, offers and choices in the final reply, not arbitrary earlier messages. This is not exhaustive natural-language detection. The desktop opts in to these cached fields; no renderer-wide transcript fetch or new phone payload.
- **Phones:** the skill is in the computer's list, but a phone's send carries no list, so the agent falls back to `search_chats` or asks for the computer.

### Model-written brief

**User intent (Philip):** the design's option to have a model write the brief.

- Off by default. The ⋯ menu's **Brief** group has **Write it with your model** (a switch), with one line saying what it sends: the waiting and stopped chats' titles and asks, and ticket titles, to the default model. To-dos and notes stay out. Saved as `commandWall.nextUp.modelBrief`.
- **Facts** (`briefFacts`): up to five each of the agents waiting on you (longest first, with what they ask), the chats that stopped, and the tickets assigned to you, with "and N more". No times, so the facts do not change every minute and do not trigger a rewrite every minute.
- **Call:** `nextUp:brief` (`crates/nekkod/src/side.rs`) runs one completion on the active profile's default provider and model with the side calls' own checks (enabled provider, allowed endpoint, privacy guard), up to 200 tokens, 30 s. The prompt asks for two or three plain sentences under 70 words, using only the facts. Usage is recorded as other side calls' is. No usable model, an error or a timeout answers `null`.
- **Shown:** the composed brief until the model's sentences arrive (the facts must hold still for 0.8 s first; each set of facts is written once per app run unless refreshed). Then they replace the paragraphs; the greeting, date, count pills and the longest wait's answer stay. A faint line says "Written by your model from the lists in Next up." With nothing waiting, no model is asked.

### Answering from the panel

**User intent (Philip):** inline answers to a question from the brief, and Approve/Deny in the list.

- **Which:** one question, one pick, 2 to 5 options, none with an action, no photo asked for and no priced clip (`quickAnswer` in `nextUp.ts`); or an approval that is not high risk. A multi-question or multi-select ask, a high-risk approval, a secret request, or a typed answer still opens the chat.
- **Options** are small outlined chips with the option's description as their tooltip; a click sends that one label (`answerQuestion`), exactly as picking it in the chat would.
- **Approve** (accent) and **Deny** decide this call only (`decideApproval` with scope `once`): never "allow this tool" or "allow all", which stay in the chat where the call can be read in full.
- While sending, the chips are disabled. Once sent the row says "Answered: Keep them", "Approved once" or "Denied" until the chat moves on and the row leaves the list. A failure is a toast with **Open chat**.

### Due dates, whose tickets, and write-back (2026-12-19)

**User intent (Philip):** Next up shows what is due, knows which connected account is you, and can update a ticket from the panel, starting with Linear and Floop; updating is something each person turns on per tool.

- **Whose tickets:** the token or account the connector uses is "me". The ⋯ menu shows the name each connected tool reports ("as sam.rivera") beside its switch, so it is clear whose tickets these are. There is no separate account picker: connect the tool as yourself.
- **Due:** the brief counts overdue tickets in an attention pill and names the most urgent ticket with its due words ("Yours: #212 Pricing page copy review, overdue, and 3 more tickets in Floop and Linear."). The model-written brief's facts carry the same words, which change once a day.
- **Write-back:** under each connected Linear or Floop source, **Mark done and comment from here**, off by default (`nextUp.writeBack`). With it on, a ticket row's hover actions add a tick (mark done) and a pencil (comment). Done moves a Linear issue to its team's first completed state and calls Floop's `items/<n>/done`; the row leaves the list at once. Comment opens a box under the row (Ctrl or Cmd+Enter sends) and posts a Linear comment or a Floop comment. The daemon refuses either unless the switch is on for that tool (`connector:act`), whatever the renderer asks, and takes only an issue id or task number and at most 4,000 characters.
- Usage reports get `marked_done`, `commented`, `updates_on` and `updates_off` as `feature_used` actions and `connector_used` actions, with the tool's catalog word only.

### To-do and notes apps (2026-12-19)

**User intent (Philip):** to-dos and notes should also come from the apps people already use (Todoist, TickTick, Evernote, Apple Notes, Apple Reminders, Google Keep, even Google Docs). The panel's own to-do list and notes stay the default, and people add whichever apps they want.

- The catalog marks a connector `personal: 'todos'` (Todoist) or `personal: 'notes'` (Google Docs). Those leave **Assigned to you** and show in their own tab instead, one section per connected app under the person's own list, with its icon, count and due words. A row opens the item in its app; they are read only here.
- Under both lists, **Add a to-do app** or **Add a notes app** opens the ⋯ menu, which now has **To-do apps** and **Notes apps** groups with the same switch or **Connect** as task tools.
- Next up counts a connector as connected when it is key-based or served by a signed-in account (`connectors:list`), so Google Docs and a Linear connected by signing in show up.
- **Google Docs** is a product of the Google account sign-in, beside Gmail, Drive and Calendar, with Drive's read-only scope: the 20 most recently edited documents, the newest five with their text (Drive's plain-text export, up to 4,000 characters).
- Apps read when their tab opens, and at most every 5 minutes after, like tickets.
- **Apple Notes** (notes) and **Apple Reminders** (to-dos) read the apps on this Mac through their scripting (`osascript -l JavaScript`, `crates/nekko-connectors/src/apple.rs`): no account and no key, and nothing leaves the computer. Notes lists the 20 most recently edited notes, the newest five with their text (4,000 characters). Reminders lists up to 50 open reminders from every list, dated ones first, each opening in Reminders (`x-apple-reminder://`). macOS asks once whether Nekko Agent may control each app; a refusal says where to allow it (Privacy & Security, Automation). The catalog marks them `platform: 'mac'`, so the Connectors page and Next up leave them out on Windows, Linux and in the Local Web UI, and the daemon answers "only on a Mac" elsewhere.

### To-dos and notes everywhere (#5366, #5367)

`[implemented in #5367; live paired-device and two-computer verification pending]`

**User intent (Philip):** syncing through an existing cloud account, with a free paired-phone route. The existing **Saved prompts, modes and skills** switch includes to-dos and notes; it is not renamed.

- The profile's `todos.json` is the authoritative book for the panel, agents, reminders, phones and sync. Preserve the ordered and nested to-dos, due days, reminders, repeats and daemon-owned fields described in [To-dos, notes and reminders](to-dos-and-reminders.md). There must not be a second independently writable notebook.
- Safely migrate any legacy `notebook.json` and browser-storage data without overwriting or silently losing either existing book; retain the legacy file until migration is safely complete. An unreadable source must not be overwritten. An older engine without the required channels keeps the panel on browser storage.
- **Free route:** a paired phone can read and change the book while its computer is on, without a subscription. Preserve the `notebook:get`, `notebook:update` and `notebook:changed` wire contract for the separate Android (#5370) and iOS (#5371) work: read is read class, update is agent class (the Change switch applies and calls are logged). Phone edits to fields they understand must retain desktop-only fields and ordering. The phone view is flat and uses the existing phone order: open to-dos by creation time, then completed to-dos by most recent completion; notes by most recent edit.
- **Phone access (#5550, implemented; device verification pending):** Swipe left from the right edge of the chat list or a conversation, or use the accessible toolbar button. Next up floats over the existing screen instead of occupying a left navigation row. Swipe right, tap outside or close it to return without navigating away. Preserve scrolling, row actions and native Back. This changes presentation only, not pairing, storage or sync permissions.
- **Android:** the floating panel opens the active computer's to-dos and notes in two tabs (#5369, #5370; `NextUpScreen.kt`, `NextUpController`). It reads the notebook on open and reconnect, follows `notebook:changed`, and sends only the items touched by each add, tick, edit or delete. Delete offers a short Undo. Offline, nothing changes or queues; a refused edit shows why and restores the computer's copy.
- **iPhone** (#5368, `[implemented 2026-12-19: model and simulator fixture tested; live paired-device verification pending]`): the floating panel opens with **To-dos** and **Notes** tabs (segmented control). To-dos: **Add a to-do** (Done adds it and keeps the field), the circle ticks one off or opens it again, tapping the words edits them in place (Return saves; emptying one deletes it), swipe left or touch and hold to delete. Notes: **Write a note** with **Save**, each note edited in place and saved when the field is left (emptying one deletes it), with "Edited 2 hours ago" under it, swipe left or touch and hold to delete. A delete shows "To-do deleted." / "Note deleted." with **Undo** for six seconds, which puts the item back as it was. Same order as the panel: open to-dos in the order added, then done ones newest done first; notes newest edited first. Empty: "No to-dos yet." and "No notes yet. They stay on <computer>." Every change is shown at once and sent as that item's own `put` or `remove`; the computer's answer, and each `notebook:changed`, replace what is shown, with changes still on their way laid on top. A refusal (Change off, an older computer) puts back what the computer last said and says why; offline, nothing is sent and nothing waits to be sent later. The screen reads the notebook when it appears, on pull to refresh, on reconnecting and when another computer becomes active. Text is cut to the engine's byte limits at a character boundary; a full list (2,000) refuses another item. The relay sends notebook changes to welcomed phones with Read on. The mark is SF Symbols' compass (`safari`) in the accent, standing in for a Gentleface icon until one is added.
- **Cloud:** on an eligible paid plan, the existing **Settings → Nekko Cloud → Sync → Saved prompts, modes and skills** switch, on by default since 2026-12-24, includes to-dos and notes in the end-to-end encrypted `reusable` collection (`todo:<id>` and `note:<id>`). The sync representation preserves rich fields and ordering; an item changed locally since the last sync is kept locally. Reminder delivery and the originating chat link are local to each computer. Older computers ignore the new records. The combined implementation and conflict behavior still need two-computer verification against the local API and live service.

### Feedback and usage

- Under each tab, bottom right, "Like this feature?" (spec/platform/send-feedback.md).
- Usage reports, when on, get `feature_used` for the panel opening and closing, tab views, brief jumps, answers and approvals, hand-offs and ticket opens, to-dos added, done and deleted, notes added, edited and deleted, What I did periods, set-ups, refreshes, copies and saves, side and source changes, and the model brief switch, all fixed words (`renderer/usage.ts`); the engine adds `connector_used` for every connector read. Never a title or text.

### Sources and position (⋯)

Position as Left / Right / Top / Bottom. Sources: "Your agents" is always on; each task connector shows a switch when connected (off leaves it connected for chats but out of Next up) or **Connect**, which opens the Connectors page. A connected source shows the account it reads as, and Linear and Floop have the write-back switch under them.

## Related

- [Kitt](kitt.md) plans its own To do (agent conclusions and needs-you items, beside Kitt). Next up is the Agents page's view of what waits on you plus personal to-dos; if Kitt ships, its Needs you and Next up's should share one source.

## Boundaries

- To-dos and notes live in the profile’s authoritative `todos.json`. A paired phone may access them through the authorized connection; cloud sync is sealed and requires opting in to the existing reusable-data switch. The person’s own chat agents can read and change to-dos, but not notes; a to-do read by an agent goes to that chat’s model and may leave the computer, see [To-dos, notes and reminders](to-dos-and-reminders.md#boundaries).
- With the model-written brief on, the facts above go to the default model (on a cloud model they leave the machine).
- What I did sends the period's digest (chat titles, first asks, newest replies, PR links) to the model its automation uses, the default one: on a cloud model that leaves the machine, as any chat with that model does. To-dos and notes are not in it.
- Tickets are read only unless the person turns on write-back for that tool; then only mark done and comment, one ticket at a time, on a click. Nothing else is written, and nothing leaves the machine beyond the connector calls.

## Not done yet

- What I did: Save to Library (there is no app API to add a doc to the Library yet), PDF and web page exports, picking dates, closed tickets and merged PRs from connectors, a split bar of yours vs agents', and building Last year from monthly summaries.
- Typed answers from the panel; links inside the model-written brief.
- Due dates for Jira, Trello, Asana, Todoist and ClickUp, and write-back for them; milestones and calendar events; a Planned section.
- TickTick, Evernote and Google Keep, which each need a registered developer app (Keep's API is for Google Workspace accounts only). Ticking off or editing an app's items from the panel. Notes in Apple Notes' Recently Deleted folder are not told apart yet, and the Local Web UI cannot show the Apple apps even when the daemon runs on a Mac.
- With several Linear accounts connected, write-back uses the key-based connection first, then the first account; there is no per-ticket account choice yet.
- Verify iPhone and Android against a live computer with a disposable relay pairing, including event delivery and overlapping edits. Verify two-computer sync against the local API and live service before claiming end-to-end coverage.
