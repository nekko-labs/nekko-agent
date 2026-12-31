---
title: "Reply choices: pick several suggestions at once (#5403)"
area: chat
---

# Reply choices: pick several suggestions at once (#5403)

`[desktop and Local Web UI implemented 2026-12-20, unit-tested and captured in a hidden renderer fixture; not yet seen against a live model reply; iPhone implemented 2026-12-23 (#5412), package and simulator tests over an in-memory computer; Android #5413 planned]`

Design: nekko-brain `nekko-designs/reply-choices-design.html`.

## User intent

When a reply suggests several things (cleanups, follow-ups, a plan's optional steps), people answer in prose: "let's do these two", quoting the items back. A reply can instead offer its suggestions as a checklist: the person ticks the ones they want, can add a note, and Send turns the choice into their next message.

## How the model marks a choosable list

A fenced block with the language `choices`:

````
```choices
Which cleanups should I do?
- [x] Remove the unused `legacyAuth` flag
- Delete the old migration scripts in `db/legacy/`
- Rename `fetchAll` to `listAll` across the client
```
````

- One item per `- ` line (`*`, `+` and `1.` lines work too). Lines before the first item are the question. An indented line continues the item above it. `- [x]` starts an item ticked, for one the reply recommends; `- [ ]` is the same as `- `.
- A block with no items, a repeated item, more than 30 items, or other text after the list is not a choice list and shows as a code block.
- Desktop and Local Web UI also recognize a finished assistant reply with a Recommended fix or Recommended fixes heading and two or more plain bullets when no code fences are present (#6193). The picker does not change stored text. Phones still require the explicit fence. An ordinary Markdown task list (`- [ ] item`) in a reply stays a plain list with its ☐/☑ glyphs.
- Where the block is not drawn (Android until #5413 lands, exports, Copy, a Markdown document in the file viewer) it reads as a plain list in a code block.

## What the person sees

- **Open:** the question (if any), a checkbox per item with the item's inline Markdown (code, emphasis, links), an optional note field, a count ("2 of 4") once something is ticked, and Send. Send is disabled with nothing ticked and no note. Enter in the note field sends.
- **Sent:** the block locks at once. Picked items show a check; the rest go faint; the note shows under them. The person's message appears below as usual.
- **Answered another way:** once the chat has a later message from the person that is not an answer to the block (they replied in their own words), the block locks with nothing picked.
- **Not sendable:** a block in a live (still streaming) reply, in the person's own message, in a read-only, archived, imported or other computer's chat, or in a subagent's transcript shows as a plain list with no checkboxes. A block still being written shows as code until its fence closes.

## The message it sends

Readable text the model can act on, quoting each pick verbatim:

```
Do these:
1. Remove the unused `legacyAuth` flag
2. Rename `fetchAll` to `listAll` across the client

Note: keep the migration scripts until after the 2.4 release.
```

One pick says `Do this:`. A note with nothing ticked sends `None of these.` and the note. The message goes through the composer's normal send path (it queues behind a running turn like any message).

## The structured selection, without new stored state

Nothing new is saved on the message or the chat. The block's state is derived: the first message from the person after the reply (a watch waking the agent is skipped) is parsed back against the block's items (`parseChoiceAnswer`), which gives the picked items and the note. Sent text that names an item the block does not have is not an answer. Until the sent message reaches the transcript (a queued message waits) the card holds the picks it sent.

Code: `apps/desktop/src/renderer/replyChoices.ts` (parse, compose, parse back), `components/ReplyChoices.tsx` (the block), `Markdown.tsx` (the fence), `MessageBubble.tsx` (which reply it belongs to) and `ChatPane.tsx` (the chat's messages and send).

## How each provider learns the block

The renderer works for any reply. The instruction is one rule, `CHOICES_RULE` in `crates/nekko-context/src/prompt.rs`, kept to the case "several independent options the user might pick a subset of":

| Chat | Where the rule rides | Status |
| --- | --- | --- |
| Nekko's own agents (every hosted and local provider through the engine, including ChatGPT/Codex subscriptions) | The system prompt's "Rich replies in chat" section, Large and Medium profiles. Small models do not get it, to keep their prompt short. | Implemented; unit and golden-fixture tested |
| Claude Code chats | Nekko's note on Claude Code's system prompt (`--append-system-prompt`), so it follows the same Claude policy gate (`context_note`) as the design and diagram guidance | Implemented; unit tested |
| Agent apps over ACP (Codex CLI, OpenCode, OpenClaw and the rest) | A short "Nekko chat note" text block after each message, except slash commands and Continue after a lost connection | Implemented; unit and daemon tested with the fake ACP agent |

Not verified: whether each real model writes the block when it should, and only then. No live model run was part of this change.

## Acceptance

- A closed `choices` fence in a saved agent reply renders as checkboxes; an ordinary task list does not.
- Ticking, a note and Send produce exactly the message above, and the block locks.
- A later message from the person locks the block and shows what it picked, or nothing if it was not an answer.
- The rule appears once in the Large and Medium system prompts, in Nekko's note on Claude Code's system prompt and in each agent-app message.

## Phones

**iPhone** (#5412) matches the desktop: 44pt rows that tick, the note, the count and Send, then the locked block with checks. It parses, composes and reads back with the same rules (`ReplyChoices.swift`, tested with the desktop's cases), so a block answered on one app reads as answered on the other. Differences that come from the phone:

- Send goes through the chat's normal send path, so offline it waits in the outbox and the block locks at once. If the computer refuses the message, the block opens again with the picks still ticked.
- It is not sendable in the phone's saved copy, a sub-agent's chat or an archived chat (a plain list). In chats that run on the phone itself it stays a code block.

**Android** ([#5413](https://github.com/nekko-labs/nekko-agent/issues/5413)) shows the block as a code block until it matches. See [iOS and Android stay in step](../phone/ios-and-android-stay-in-step.md#reply-choices-desktop-first-5403).
