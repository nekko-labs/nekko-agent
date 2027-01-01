---
title: "The flow map: Fleet and Automations drawn as one flow"
area: automation
---

# The flow map: Fleet and Automations drawn as one flow

**User intent (Philip, 2026-12-30).** "Leaning towards C, trace, but A could be better if the visuals were improved. It's a bit too many boxes. See if there's one more iteration with some of the trace aspects of C, and seeing how things flow. Also, there can be overlap too, like the same apps traced through by multiple people or agents." And on Kitt beside the work: "I like A. It's more interactive and integrated in. I also like that clicking or tapping gives it a tag/prefix to help with scope."

**User intent (Philip, 2026-12-31).** On Allocation: "fit into the new map design. I'm aiming for the visual design can be used for everything." On direction: "I want to have it show horizontal flows instead of vertical. (we can make this a setting)". On Kitt: "see the details of each workflow step without it coming from kitt. Kitt should be talking in reference to the content, not be the main talker."

**User intent (Philip, 2027-01-01).** On Automations: "we need to have some visual separate for automations, and groupings for items. cards can be used, but should avoid overuse and cards in cards in cards."

**Status: `[implemented 2026-12-31, for everyone since 2027-01-01, desktop and Local Web UI; unit tests and a hidden capture with made-up data; used with a real model, and with a copy of one Mac's own automations (#6179); not yet with linked computers]`.** **Android:** `[implemented 2026-12-31; unit and emulator tests with a made-up computer]`. **iPhone and iPad:** `[implemented 2026-12-31; unit tests, and iPhone and iPad simulator tests with a made-up computer]`.

- Work: #5815 (opening one shows its flow), #5811 (the flow can be changed), #5812 (a chat beside it), part of #5799.
- Design: [desktop](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/fleet-automations-canvas-design-v3.html), [phone](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/fleet-automations-phone-design.html).

## What is on it

- **Everything at once**: people, their computers, what runs there, and the apps it uses. An app stands on the map **once**. Everything that uses it has a line to it, so what two automations or two people share is seen without looking for it.
- **Lines and names, not boxes.** The only raised surfaces are the message box, what Kitt says, the zoom buttons and, on Automations, one panel for each computer.
- **One panel for each computer, on Automations** (2027-01-01, desktop and Local Web UI). A computer and everything that runs on it stand on one panel, with a hairline between one automation and the next. That is the only level: an automation, a step or an app never gets a surface of its own. Fleet's map, the folded people of a large company and an automation opened left to right have none.
- **Fleet** is the broad map: scheduled automations, ones that start on an event, CI runners, the built-in ones, and chats at work, one line each. It is Fleet's **Map** tab.
- **Automations** is the same map without chats, with more said about each: its steps, named, from left to right on one line that ends at its apps, its last result, and what starts it next. With more than six steps the last place counts the rest. In this direction every person stands on one side. It is the whole page: there is no list beside it (see [Only the map](#only-the-map)).
- **Something that runs has dots travelling along its lines.** With reduced motion, or out of sight, nothing travels.
- With many people, the ones where nothing needs a look are folded to a name, their computers and a count. On desktop and the Local Web UI, tapping a fold opens that person’s matching automations, even when there are too many matches to unfold automatically. In the Top to bottom Automations map, the view starts at the top of those rows at a readable zoom; pan down to see the rest.

## Direction

- Steps run **left to right**. **Left to right** beside the zoom turns them **Top to bottom**, on both pages, and the choice is kept on this computer (`nekko.flowDirection`).
- Left to right, the open automation stands by itself: its computer, its line and every stop beside the next. Top to bottom, it opens in place among the others. When no automation uses an app, the map leaves out the app column when placing the panels and fitting them to the canvas.
- In one column (under 720 px) steps always stand under each other, and there is nothing to turn.

## Tapping is the scope

- Tap a person, a computer, an app, a kind or a state: what belongs to it stays lit, the rest dims, and the message box gets the same thing as a **tag**. Tapping again, the tag's ×, Escape or the background takes it away.
- Tags of different kinds narrow together. One that would leave nothing replaces the others.
- Kinds and states are filters above the map, never separate pages.
- Words that only name things on the map ("what uses Gmail?") move it at once, on this computer, with no model. Anything else is a request for the agent.

## Opening one

- An automation opens as a line of stops. Each stop says what it is: **Starts it**, **Agent**, **App**, **Command**, **Skill**, **Automation** or **Asks you**. Top to bottom, a stop that uses an app has its own line to it; left to right, the app is the stop's own icon.
- **The details are the page's own content**, under the line (beside it, top to bottom). They show every step in full: its whole instructions or command, action and its values, files, model, what it may do, when it runs, retries, time limit and what happens if it fails. Beside each is its **last run**: how it went, how long it took, everything it made, its error, and **Open chat**. Nothing is cut short; the panel scrolls.
- Tapping a stop shows that one alone. In one column its details stand under it.
- **Kitt speaks about the content and never carries it.** What it says stands by the message box, headed **About** and the name of the step or automation it means; pressing that shows it. Opening or tapping something does not make Kitt talk.
- **Run now**, **Pause**, **Edit**, **Duplicate** and **Delete** are above the details. Edit opens the full editor. Delete asks first.
- **What starts it says what it listens to**: the repository, events, branches, channel, words or person it is limited to, or that it is not limited, how often it looks, and when it runs next.
- **History** is under the steps: every run waiting its turn, each with Cancel, then the ten newest others. Pressing one puts that run on the line and beside each step, with every recorded attempt’s output, errors and chat link when available, even for steps since removed. **Show the latest run** goes back. A notification about a run opens that run. The buttons above always act on the automation as it is now.
- Where it stopped, the details begin with that, with [the same help as elsewhere](automations-made-by-asking.md#when-something-goes-wrong).
- Tapping a stop also adds it as a tag.

## A CI runner is opened the same way

**User intent (Philip, 2027-01-01).** "specifically for the nekko-cloud-mac. I don't understand what it does. we should be able to expand specific steps to show more detail like which repo it's listening too, etc."

- This computer's own runner is named for what it is for, **CI jobs for studio/app** (or its organization), not by its label, which said nothing. The label is in the details, as GitHub `runs-on` or GitLab `tags` for each enabled guest OS. The configured provider determines the syntax, not the jobs currently running. If an older daemon does not report the provider, the map does not guess the syntax.
- It has four stops, and each opens: **A job is queued in ...** (the repositories it listens to, the labels it answers, why it takes none right now, what waits), **Start a clean machine** (when it takes jobs, size, how many at once), **Run the job in it** (what runs now, when it gives up, today's count and the last five jobs) and **Delete the machine**.
- **CI runner settings** opens the CI runners page, where logs, setup and settings stay. **CI runners** at the top of Automations opens it too, under the same rule as before ([Simple and Detailed](../desktop/desktop-simple-and-expert-modes.md)).
- A runner on another computer still shows only its label and state: its repositories and jobs are not shared. The phone apps do not have these details yet.

## Only the map

**User intent (Philip, 2027-01-01).** "I want to remove this code and layout for the list view. let's only do the map view as the main one."

`[implemented 2027-01-01, desktop and Local Web UI; renderer tests and hidden captures with made-up data; not yet with a real runner]`

- Gone: the **Map | List** switch, the list with its side menu, search, grouping, categories and trigger filters, the "one list" note, and the first-task wizard with its video. The message box finds an automation by name; kinds and states are the filters.
- Moved to the map: run history and cancelling a waiting run, the run a notification opens, duplicate, delete, and **Pause all automations**, above the map. What Nekko Agent set up is the **Built in** kind: opened, it says what it does and when, and can be run, paused or removed.
- A category is still saved with an automation and set in the editor. Nothing on the map uses it.

## Changing one by saying so

- What is typed with an automation open is about that automation, and about the tagged stop if there is one.
- The agent's draft is drawn **on the line itself**: changed stops with what they were, new ones dashed, removed ones struck through. What changes, and **Keep**, take the place of the details until it is answered.
- **Nothing is saved until the person presses Keep** (or Turn on, for a new one). It is the same draft and the same check as [in a chat](automations-made-by-asking.md#drafting-in-a-chat-5804).
- After Keep, **Undo** puts back only what that change touched, and not when something else changed the same parts since.
- The talk is an ordinary chat in Ask mode, and **Open chat** goes to it. While the answer is on its way there is **Stop** as well.
- A draft turned down or undone is told to the chat with the next message, so it is not drafted again.
- **An agent app cannot draft yet.** Claude Code and other agent apps bring their own tools, so when one of those is the usual model, the map uses the first other model that is set up, and says so plainly when there is none.

## The join with Kitt

The map does not need Kitt to be finished, and Kitt does not need to know how the map is drawn. `components/flow/flowScope.ts` is the one place they meet:

| Kitt reads | Kitt may call |
| --- | --- |
| `page`, `tags`, `open`, `step`, `draft` | `show(tags)`, `openItem(key)`, `pickStep(key)`, `say(saying)`, `propose(draft, open)` |

- `say` places words by the message box; `at` names the stop they are about. `propose` draws a draft. Neither saves anything: there is no call here that turns on, keeps or runs an automation.
- Until [Kitt](../agents/kitt.md) is there, the message box starts a chat with the person's own model (`kittChat.ts`).

## Allocation on the same map

Fleet's **Allocation** tab is drawn the same way: **sizes of task** (Quick, Everyday, Heavy), the **computers** large enough for each, and the **model** each uses, once however many computers use it.

- A thicker line goes to who is next in line now, by the same rules that send the work (`leaders` in `fleetRouting.ts`). Each size says it in words too: next to a computer, waits for one to be free, or no computer takes it. Next in line needs the computer to be free with its chosen model loaded.
- Beside the map: **Who goes first** (Balanced, Favor dedicated, Favor personal). Tapping a computer puts its **Model**, **Largest task** and **Takes work** there instead. Tapping a size or a model lights what belongs to it.
- In one column it is a list: the sizes in words, each computer opening in place, then who goes first.
- It is the same stage (`MapStage`) and panel (`MapDetails`) as the flow map, for any later map as well.
- **One Allocation for every window and phone** (#6197). The choices are kept by the computer running Fleet, in its profile's settings (`fleetAllocation`), not by one window. A change in one shows in the others. Each caller sends changes in order. Unsent phone edits expire when the link ends. A waiting prompt stays with its original profile, including while routing is being checked. After a gap in events, a window reads the saved choices before routing again. A phone says when the active profile changed. What an app kept before moves there once. Until the app has opened once with Fleet on and done that, phones are shown no Allocation, so none of it is lost. What an app kept only ever starts the setting; a late copy changes nothing. Every change names the profile it was made in, and is refused when another one is active on the computer by then. A phone's change is refused while Fleet is off there. Where the next task goes is worked out over the same computers the desktop's Fleet sends to: every one connected to this computer, in whichever profile. On the Fleet page a phone looks every 15 seconds, also before there is an Allocation to show, so it appears when Fleet is turned on.
- **On the phones** it is the first filter on **Fleet**, there only while the connected computer has Fleet on. It takes the place of the rows: where the next task of each size goes, in words, then each computer, opening in place to its **Model**, **Largest task** and **Takes work**, then **Who goes first**. The message box is not shown there. It is read every 15 seconds while it is looked at.
- The computer works out where the next task goes; a phone only shows it (`fleet:allocation`). A change (`fleet:setAllocation`) holds only what was changed, shows at once and is sent once, never later. When the computer does not take it, the phone says why and shows what is saved. It needs the phone's Change switch, is in the activity log, and asks for no proof: it moves work between a person's own computers and gives nothing new to anyone. A phone is told computers' names and models, and no address, key or chat.

## Narrow

Under 720 px (a phone's browser, a narrow pane) it is one column: people and computers are headings, automations are rows, and the apps are a rail that stays at the right edge, so each line still ends at its app. What needs the person is the first filter. Under a finger, everything that can be tapped is at least 36 px tall. `[run 2026-12-31 in Safari on an iPhone simulator and with real taps in Chrome on an Android emulator, with made-up data]`

## In the phone apps

- It is the phone's Automations screen. Above the rows it says when automations are paused on the computer, and when the computer's Nekko Agent is too old to draft or change automations from a phone (such a computer never gets the welcome, also with no automations). With no automations and the welcome dismissed, **Show examples** brings the welcome back. **Fleet | Automations** switches between computers as headings and kinds as headings.
- The apps are a rail at the right edge. Sliding along it lights each app's automations with a tick; letting go or tapping makes it a tag.
- An automation opens in place. What the computer hides from phones reads **Kept on the computer**.
- **Undo | Keep** (or **Not now | Turn on**) stand above the message box. Keep reads the automation again first and refuses when it changed since the draft. A press is sent once, never repeated or kept for later.
- A draft with a hidden part, or one a phone may not send, can be answered at the computer only, and says so.
- The other computers are drawn from the last list this phone read, dimmed, with when that was. They cannot be changed until the phone is connected to them.
- Where there is room the list stands beside the open automation. On an iPhone on its side the message box sits under the open automation, so it does not cover the list.
- An answer with no words and no draft says so. After Undo, Keep or Stop, words still arriving stay in the chat.
- **Every step in full.** A tapped step says everything it does, uncut: its instructions or command, an action's values, files, model, what it may do, when it runs, retries, when it gives up and what happens if it fails. Beneath it is its last run: how it went, how long it took, everything it made that the computer kept, its error, and **Open chat**. A tapped step low on the screen moves up just enough to be read; one taller than the screen starts at its top. Where the list stands beside the open automation every step is in full without a tap. A phone keeps steps top to bottom.
- **An iPad** has the list and the open automation side by side both ways up. In half of a split screen, or at the largest text sizes on an upright iPad, it is one column as on an iPhone.
- **Not there:** Undo after Keep, and words that only move the map ("what uses Gmail?"). An action is named as the file names it (`gmail.createDraft`), not by its label.

### What a stopped one needs

- **In the list**, the row says it in a few words: **Needs a key or a sign-in**, **Needs Gmail**, **Paused itself**. A lost connection, a closed app or a full queue is nobody's to put right, so that row does not say **Needs you**.
- **Opened**, the reason stands above the steps, with the one thing to do and where: "gmail-app-password. For: Send it. Connect it on Studio Mac." A step that waits for something says so on the line.
- **A phone never connects an account or sees a key.** It names what is missing and the computer to do it on. The automation starts by itself once that is done.
- **Paused itself** says after how many failures and since when. **Turn it back on** is one signed change, under the same rules as any other ([What a phone may change](automations-made-by-asking.md#what-a-phone-may-change-5832)).
- How it travels: `workflows:list` carries `why`, fixed words only (`paused`, `needs:hypergate`, `needs:connector:gmail`, `run:network`), so a list another computer or phone reads never names a key or an account. `automations:flow`, for the one that is opened, adds `needs` with each name (never a value; a name that looks like a key is `[hidden]`), `autoPaused`, and the run's `reason`. The newest run carries all the output the engine keeps of a step (4,000 characters), older runs 600. A computer from before this says only that it stopped.

## Privacy

- **Other computers of your own** send each automation's name, state, times and **shape**: a fixed set of words such as `start:schedule`, `prompt`, `action:slack`, at most 12. Never a step's name, prompt, command, address or parameters. Why one needs its person travels the same way (`why`, [above](#what-a-stopped-one-needs)). An app is named only when it is one of the catalog (`shapeApps` in `phone-access.json`, one list for both languages), so free text in a step cannot come through. `automationShape` (packages/shared) and `shape` (crates/nekko-remote) make the same words.
- So another computer's automation can be opened here and not changed. An older version sends no shape and shows no stops.
- **Other people's computers** show what their organization already shares with you: the computer, whether it is on, and its CI runners. Not their automations, apps or chats.
- Reading words like "what uses Gmail?" never leaves the computer.

## Returning from Agents (#6192)

Revisiting Automations while a computer is still answering should not queue another copy of the same reads. The map and the editor use one live workflow snapshot. Leaving the page stops its listeners. Once an answer settles, the next visit asks again. Implemented on desktop, pending verification on a real multi-computer account.

## Done when

- [x] An app used by several automations, computers or people is on the map once, with a line from each.
- [x] Tapping anything scopes the map and tags the message box.
- [x] What starts an automation, what an agent does, what an app does and where it asks are named in words, not by color alone.
- [x] Nothing is saved, turned on or run without the person's own press.
- [x] A press on something that moves before it is let go still counts for that thing.
- [x] Checked with a real engine and a real model.
- [x] Drawn from one person's real automations, runs and CI runner, read only.
- [x] Every step's details and last output can be read in full without Kitt.
- [x] Steps run left to right by default, and can be turned.
- [ ] Checked with several real computers and a real organization.
- [ ] Kitt reads and drives the map through the join.
- [x] The phone apps have it, with Allocation ([gaps](../phone/ios-and-android-stay-in-step.md)). Not yet run between a real phone and a real computer.

## Not in it yet

- A chat at work shows no app lines: which apps a chat used is not recorded in a form the map can read.
- Another person's automations: they would need that person to agree to share them, which is not designed.
- Dragging a stop to reorder it. Say it, or use Edit.

A retry after a failed first connection refreshes Allocation too. If another window switched profiles, Fleet loads that profile without moving pending prompts. It removes an unused chat only if no composer draft has been saved.

Before routing a prompt, Fleet reads the active profile even with a healthy connection. Local and remote chat creation reject a different active profile and leave the prompt queued.

When a refused edit is followed by an empty Allocation, both phones keep its explanation on Fleet above the map.

A daemon that explicitly lacks shared Allocation uses this profile’s local choices. An empty reply, disabled Fleet or a failed read never authorizes local fallback.

Organization membership enables desktop Fleet independently of the experimental setting. Pending Android hours saves survive navigation but not a link change. Phone saves check the Fleet flag under the settings lock.

Android keeps a single Allocation controller per active connection. Reopening joins pending edits. Changes enter the write queue on the main dispatcher in tap order.

Active settings reads retry once if the store, returned profile and current profile disagree. A second mismatch leaves work queued.

Bound clients read their own store. A missing initial Allocation retries the seed only, then reads the winning settings. Android carries the offline notice across reconnects to the same computer.

Placement waits for the local cache to match the settings profile. On iOS a pending write keeps the Allocation model available across navigation.
