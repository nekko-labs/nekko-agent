---
title: "Kitt: one always-on chat above Agents, with its agents and a To do beside it"
area: agents
---

# Kitt

`[planned 2026-12-13; design only: nekko-designs/kitt-design.html. Nothing is built yet]`

Issue [#4834](https://github.com/nekko-labs/nekko-agent/issues/4834), built in [#4835](https://github.com/nekko-labs/nekko-agent/issues/4835) to [#4840](https://github.com/nekko-labs/nekko-agent/issues/4840) (the build order below).

**User intent (Philip, 2026-12-13):**

> Kitt is a new character that looks like nekko, but more like a calico style. This is a new navigation page above agents. It is a single chat interface similar to claude duet and openai dots. Our distinguishing aspect is that we show many of the parts running in parallel to kitt. The main chat hides the context window size and compaction is done a little more subtly, but the chat is meant to never stop. One chat window to rule them all. Automations will also show in the agents panel when running. There is a todo panel. When agents are done, the conclusions and summaries are moved there. Agents that need help show up in the top of todos. The whole todo panel should be unified, but distinguishable by projects.

Design: [kitt-design.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/kitt-design.html) (character sheet, rail, page at 1280 and 1024, both panels up close, the never-ending chat, a nine-frame storyboard and live animations). Where this file and the design disagree, this file wins; fix the design in a `-v2`.

## What Kitt is

One conversation with one assistant, for good. You talk to Kitt about anything; when the work needs an agent, Kitt starts one (or several) and keeps talking to you while they run. Everything running in parallel is visible beside the chat, and everything that finishes or gets stuck lands in one To do list. Other assistants have a single chat; Nekko Agent's difference is that you see the parallel work.

## Kitt, the character

- Nekko's pixel head on the same 32px grid and path (`PixelHead` in `apps/desktop/src/renderer/components/Mascot.tsx`), recoloured as a calico. Fixed character colours, not theme tokens:

| Part | Colour |
| --- | --- |
| Face | `#F6EEE3` |
| Ginger patch (left ear and brow, right cheek) | `#D9843A` |
| Black patch (right ear, a small left-cheek spot), eyes | `#1A1A20` |
| Mouth | `#D27A8C` |
| Outline on a dark ground | `#F3E8EE` (Nekko's) |
| Outline on a light ground | `#2A201B` |

- The patches are clipped to the head path so they never cross the outline. Exact pixel paths are in the design's script (`GINGER`, `BLACK`, `CHEEK`, `SPOT`).
- States (all reuse Nekko's eye paths): idle (blinks about every 5s), listening (7 degree head tilt while the user types in Kitt's composer), thinking (eyes up a pixel, three dots), starting work (happy eyes, sparks), busy (1.5px hop while Kitt itself runs a step), resting (eyes closed, Zz; nothing running and the user away). Paused while the window is hidden; under Reduce Motion only the eyes change.
- Sizes: 14 (rows), 20 (rail), 22 (beside Kitt's messages), 30 to 34 (send button), 64 (greeting).
- Add a Kitt section to [the colour palette](../brand/colour-palette.md) and extend `scripts/brand-colours.test.mjs` to cover it. Pronoun: not decided (open question 1); copy avoids one.

## In the rail

- **Kitt** is a new top-level rail item, first, above Agents, wearing Kitt's head at 20px instead of a line icon.
- Its badge counts To do items that need you (Needs you section), in `--attention`. No badge at zero.
- Like Agents and Settings, Kitt cannot be hidden and is not listed in Settings > Appearance > Sidebar. A saved `navOrder` from before Kitt gets Kitt first once (`navOrderVersion` 6).
- The app opens on Kitt. Deep links, notifications and "show agents" keep landing on Agents.
- During the build Kitt is behind **Settings > Developer > Experimental > Kitt** (off by default), like Fleet; off, there is no Kitt in the rail or the palette, and the app opens on Agents as today.

## The Kitt page

Three parts, left to right: **the chat** (flexible, content column about 600), **Agents** (272), **To do** (340). The chat is the only place to type.

- Below about 1180px wide, Agents folds into a row of pills over the chat (same glyphs and order; the needs-you pill on the attention wash; a pill opens a popover with the row's detail and Open chat).
- Below about 860px, To do becomes a slide-over opened from the rail badge or a header button.
- Follows [the design system](../../docs/design-system.md): rows, not cards; group labels; our status glyphs (`StatusIcon`); tokens only. To do is a workbench panel (`--surface`); Agents is part of the page (`--paper`) with one hairline between it and the chat.

## The chat that never stops

- **One session, forever.** Kitt is a single persistent chat per profile (and per signed-in account when sync is on). It is never archived, never "untouched" (see [untouched new chats](../chat/untouched-new-chats-are-not-kept.md)), cannot be deleted from the Agents panel, and is not listed there as a chat. Clear history lives in Settings, with a confirmation.
- **No context size anywhere.** No context gauge, no percentage, no 95% warning, no "Out of context" banner, no Compact now, no Send summary to new chat. The header has only Find in Kitt and What Kitt remembers.
- **Quiet compaction.** Kitt reuses the existing [continuation layers](../chat/chat-cowork-unified-surface.md) (send-time elision, overflow retry, compact and carry on) and runs compaction between turns, never blocking the composer. The visible result: the oldest stretch folds behind one faint line at the top, "Earlier, kept in memory · Show". While a compaction runs, the next-oldest messages fade toward the line and a light passes once along it. Nothing else.
- **Show** opens what Kitt kept: the date range and message count, the summary as a short list, then "Read the whole conversation" (the full transcript, read-only, with find) and "Edit memory". Hide folds it again. Folding never deletes a message.
- **Kitt's model.** Kitt picks (Fusion routing) unless the user changes it in the composer; Simple mode hides the choice.
- **Kitt is the send button**, as Nekko is in other chats, in the listening state while the user types.
- **A morning catch-up.** On the first open of a day, if anything finished or got stuck while the user was away, Kitt opens with at most two lines saying so and pointing at To do. Nothing if nothing happened.

## Kitt starts agents

- When a request needs real work, Kitt starts agents as ordinary chats with Kitt as the parent (the existing subagent and spawn machinery; they show in the Agents page like any chat, under their project).
- Kitt's reply carries a **dispatch chip** per agent: rocket glyph, title, project avatar. Hovering a chip lights its row in Agents and draws a thin dotted line across to it; clicking opens that agent's chat.
- Kitt does not wait for them: the conversation carries on about anything. Kitt answers "how is X going" from the agent's live state.
- Kitt says nothing in the chat when an agent finishes or needs help; that goes to To do. (Kitt may mention it in the next catch-up.)

## Agents panel (on the Kitt page)

Everything running right now, in three groups, each shown only when it has rows:

1. **From Kitt**: agents Kitt started, with their subagents as indented one-line rows.
2. **Automations**: scheduled tasks, workflows and watches while a run is in progress. They appear when a run starts and leave when it ends (the result goes to To do).
3. **Your other chats**: chats the user started elsewhere that are running, with their project avatar.

- A row: status glyph (working, needs you, stopped on an error), title, age, one detail line (what it is doing now, in words, from the existing working-step labels), and a 2px progress line: filled when progress is known (shards, models, steps of a plan), flowing when not. Needs you and error rows say "in To do" and have no line.
- A row leaves the panel when its agent finishes (see the handoff motion). Clicking a row opens its chat.
- Empty: one faint line, "Nothing running. Ask Kitt to start something."
- Footer line: "Finished work moves to To do."

## To do

One list for every project.

- **Needs you** comes first, across all projects, newest first, on the `--attention-soft` wash: a pending question from any agent (with its choices as buttons when it is a choice, answered in place), a pending approval, a credential or Hypergate request an agent is waiting on, and an agent stopped on an error (on the danger wash, with "Ask Kitt to fix"). Answering removes the item and the agent resumes; Open chat is always there. Chats another program started count too (Philip, 2027-01-01): Kitt asks the user what they wait on; until Kitt is launched, they ask [on the Automations page](../automation/questions-from-programs-chats.md).
- **Then one group per project**, the most recently active first, then "No project". The group heading shows the project avatar and name ([project avatars](project-avatars-on-agent-rows.md)). Inside: conclusions, newest first.
- **A conclusion** is what an agent or automation run left when it finished: a title, a summary of at most two lines (generated by the same sideband call that writes chat titles, from the final reply; fallback: its first two sentences), and the age. Unread conclusions are bold with the dashed check (the existing "done, reply needs review" state); read ones use the plain check.
- Clicking a conclusion expands it in place: the whole summary, a facts line (PR and its state, files, tests, agent time), and **Done**, **Ask Kitt about it** (puts a reference chip in Kitt's composer) and **Open chat**.
- **Done** clears an item with an Undo toast. Marking a conclusion Done completes its chat, the same as completing it on the Agents page, and completing the chat elsewhere clears it here.
- **Project filter** chips across the top: All, then each project with items. Filtered, group headings go, and a faint line counts needs-you items in other projects ("Other projects: 1 needs you") so they are never fully hidden.
- Empty: "All clear. Kitt puts finished work here."
- To do is a view over existing state (chats' pending questions, approvals, errors, completion and read state, and automation run results), not a second store, so the Agents page, the phone and To do always agree. The only new stored fields are a conclusion's summary and the project filter choice.

## Motion

From the design's motion table; every curve is `--ease-out`, and Reduce Motion keeps only the fades.

| Moment | Motion | Time |
| --- | --- | --- |
| Kitt starts an agent | Chip wash flashes; a 4px spark travels from the chip to Agents; the row slides 8px and fades in; its line draws | 120 + 260 + 200ms |
| Agent needs you | Row glyph crossfades to the question ring; the item opens at the top of To do (height, then fade with a 4px drop); the badge count crossfades | 200 + 200ms |
| Answered | Item fades and its gap closes; the glyph crossfades back | 160ms |
| Done (handoff) | The row's glyph becomes a check; a lifted copy travels to its project group in To do while the gap there opens, and settles as the new item; the Agents row's gap closes | 200 + 320 + 160ms |
| Automation joins | Row opens under Automations, slides 8px and fades in; the line fills | 200 + 260ms |
| Quiet compaction | Oldest visible messages fade and close into the fold line; one light sweep along it | 260 + 700ms |

The handoff travels further than the design system's 8px rule on purpose (open question 3). If Philip picks the quiet option, the row fades out and the item fades in with an 8px rise instead.

## Accessibility

- New Needs you items are announced politely (`aria-live`), once.
- Every row, chip and To do item is reachable by keyboard; Enter opens, Space expands a conclusion, and Done is reachable without a pointer. The chip-to-row line is decorative; the relationship is also in the chip's accessible name ("Flaky iOS UI test, running, in Agents").
- The badge has an accessible label ("2 things need you").

## Phones

Not in the first build. Planned: Kitt as the first phone tab and To do as its second screen, on iOS and Android together (open question 5).

## Privacy and security

No new permissions, credentials or network destinations. Kitt's session, memory and To do state stay in the engine like any chat, and sync only through the existing end-to-end encrypted sync when it is on. The summary call uses the conclusion's own chat provider and model, as titles do. Answering a Needs you item grants exactly what answering it in its chat would, never more.

## Build order

Each step is its own issue and PR, behind the experimental switch until the last:

1. Kitt's art and states, the experimental switch, the rail item and badge, and the empty three-part page with its responsive folds.
2. The always-on Kitt session in the engine, its chat pane without context UI, Kitt as send button, the catch-up, and dispatch chips.
3. The Agents panel on the Kitt page, including running automations and the narrow-window pill row.
4. To do: Needs you, conclusions with summaries, project groups and filter, Done with Undo, and the rail badge count.
5. Quiet compaction for Kitt: the fold line, Show and Hide, read-only full transcript, Edit memory.
6. The motion pass and the accessibility checks above; then Philip decides whether Kitt leaves the experimental switch.

## Open questions

1. Kitt's pronoun (Nekko is "he").
2. Should Agents on the Kitt page show the user's other running chats, or only Kitt's agents and automations? Designed: all three groups.
3. Handoff: travel (option C, recommended) or quiet fade (option D)?
4. The [fleet page concepts](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/fleet-page-concepts-design.html) call GitHub App bots "Kitts"; rename them (proposal: "bots") now that Kitt is a character.
5. Phones: Kitt as the first tab in a follow-up?
