---
title: "The flow map: Fleet and Automations drawn as one flow"
area: automation
---

# The flow map: Fleet and Automations drawn as one flow

**User intent (Philip, 2026-12-30).** "Leaning towards C, trace, but A could be better if the visuals were improved. It's a bit too many boxes. See if there's one more iteration with some of the trace aspects of C, and seeing how things flow. Also, there can be overlap too, like the same apps traced through by multiple people or agents." And on Kitt beside the work: "I like A. It's more interactive and integrated in. I also like that clicking or tapping gives it a tag/prefix to help with scope."

**Status: `[implemented 2026-12-31 behind the switch, desktop and Local Web UI; unit tests and a hidden capture with made-up data; used with a real model, and with a copy of one Mac's own automations (#6179); not yet with linked computers]`.** **Android:** `[implemented 2026-12-31 behind the same switch; unit and emulator tests with a made-up computer]`. **iPhone and iPad:** `[implemented 2026-12-31 behind the same switch; unit and iPhone simulator tests with a made-up computer, not yet run on an iPad]`.

- The switch: Settings > Developer > Experimental > **New automations**. Off, Fleet and Automations are as they were.
- Work: #5815 (opening one shows its flow), #5811 (the flow can be changed), #5812 (a chat beside it), part of #5799.
- Design: [desktop](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/fleet-automations-canvas-design-v3.html), [phone](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/fleet-automations-phone-design.html).

## What is on it

- **Everything at once**: people, their computers, what runs there, and the apps it uses. An app stands on the map **once**. Everything that uses it has a line to it, so what two automations or two people share is seen without looking for it.
- **Lines and names, not boxes.** The only raised surfaces are the message box, what Kitt says, and the zoom buttons.
- **Fleet** is the broad map: scheduled automations, ones that start on an event, CI runners, the built-in ones, and chats at work, one line each. It is Fleet's **Map** tab.
- **Automations** is the same map without chats, with more said about each: its steps as small icons, its last result, and what starts it next. **Map | List** switches to the list, which keeps history, categories and built-in ones.
- **Something that runs has dots travelling along its lines.** With reduced motion, or out of sight, nothing travels.
- With many people, the ones where nothing needs a look are folded to a name, their computers and a count. Tapping one opens it.

## Tapping is the scope

- Tap a person, a computer, an app, a kind or a state: what belongs to it stays lit, the rest dims, and the message box gets the same thing as a **tag**. Tapping again, the tag's ×, Escape or the background takes it away.
- Tags of different kinds narrow together. One that would leave nothing replaces the others.
- Kinds and states are filters above the map, never separate pages.
- Words that only name things on the map ("what uses Gmail?") move it at once, on this computer, with no model. Anything else is a request for the agent.

## Opening one

- An automation opens in place, as a line of stops. Each stop says what it is: **Starts it**, **Agent**, **App**, **Command**, **Skill**, **Automation** or **Asks you**. A stop that uses an app has its own line to it.
- **Run now**, **Pause** and **Edit** are under it. Edit opens the full editor.
- Where it stopped, Kitt says so at that stop, with [the same help as elsewhere](automations-made-by-asking.md#when-something-goes-wrong).
- Tapping a stop adds it as a tag, and shows in full what it does. Where it stopped, the reason stays beside that.

## Changing one by saying so

- What is typed with an automation open is about that automation, and about the tagged stop if there is one.
- The agent's draft is drawn **on the line itself**: changed stops with what they were, new ones dashed, removed ones struck through.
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

- `say` places words beside a stop when `at` names one. `propose` draws a draft. Neither saves anything: there is no call here that turns on, keeps or runs an automation.
- Until [Kitt](../agents/kitt.md) is there, the message box starts a chat with the person's own model (`kittChat.ts`).

## Narrow

Under 720 px (a phone's browser, a narrow pane) it is one column: people and computers are headings, automations are rows, and the apps are a rail that stays at the right edge, so each line still ends at its app. What needs the person is the first filter. Under a finger, everything that can be tapped is at least 36 px tall. `[run 2026-12-31 in Safari on an iPhone simulator and with real taps in Chrome on an Android emulator, with made-up data]`

## In the phone apps

- It takes the place of the phone's Automations screen while the connected computer has **New automations** on, and is not there otherwise. **Fleet | Automations** switches between computers as headings and kinds as headings.
- The apps are a rail at the right edge. Sliding along it lights each app's automations with a tick; letting go or tapping makes it a tag.
- An automation opens in place. What the computer hides from phones reads **Kept on the computer**.
- **Undo | Keep** (or **Not now | Turn on**) stand above the message box. Keep reads the automation again first and refuses when it changed since the draft. A press is sent once, never repeated or kept for later.
- A draft with a hidden part, or one a phone may not send, can be answered at the computer only, and says so.
- The other computers are drawn from the last list this phone read, dimmed, with when that was. They cannot be changed until the phone is connected to them.
- Where there is room the list stands beside the open automation. On an iPhone on its side the message box sits under the open automation, so it does not cover the list.
- An answer with no words and no draft says so. After Undo, Keep or Stop, words still arriving stay in the chat.
- **Not there:** Undo after Keep, words that only move the map ("what uses Gmail?"), and what a stopped automation needs: the computer tells a phone that it needs the person, not why.

## Privacy

- **Other computers of your own** send each automation's name, state, times and **shape**: a fixed set of words such as `start:schedule`, `prompt`, `action:slack`, at most 12. Never a step's name, prompt, command, address or parameters. An app is named only when it is one of the catalog (`shapeApps` in `phone-access.json`, one list for both languages), so free text in a step cannot come through. `automationShape` (packages/shared) and `shape` (crates/nekko-remote) make the same words.
- So another computer's automation can be opened here and not changed. An older version sends no shape and shows no stops.
- **Other people's computers** show what their organization already shares with you: the computer, whether it is on, and its CI runners. Not their automations, apps or chats.
- Reading words like "what uses Gmail?" never leaves the computer.

## Done when

- [x] An app used by several automations, computers or people is on the map once, with a line from each.
- [x] Tapping anything scopes the map and tags the message box.
- [x] What starts an automation, what an agent does, what an app does and where it asks are named in words, not by color alone.
- [x] Nothing is saved, turned on or run without the person's own press.
- [x] A press on something that moves before it is let go still counts for that thing.
- [x] Checked with a real engine and a real model.
- [x] Drawn from one person's real automations, runs and CI runner, read only.
- [ ] Checked with several real computers and a real organization.
- [ ] Kitt reads and drives the map through the join.
- [ ] The phone apps have it ([gaps](../phone/ios-and-android-stay-in-step.md)).

## Not in it yet

- A chat at work shows no app lines: which apps a chat used is not recorded in a form the map can read.
- Another person's automations: they would need that person to agree to share them, which is not designed.
- Dragging a stop to reorder it. Say it, or use Edit.
