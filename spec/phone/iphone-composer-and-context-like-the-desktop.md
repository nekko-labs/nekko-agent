---
title: "iPhone new chat and composer laid out like the desktop, with its context window (2026-12-02)"
area: phone
---

# iPhone new chat and composer laid out like the desktop, with its context window (2026-12-02)

**Status `[implemented 2026-12-02 on iPhone; built and UI-tested on the iOS 27.0 simulator with in-memory fixtures; not yet on a physical phone. Android is a separate change.]`**

Design: [phone-chat-like-desktop-design.html](https://github.com/nekko-labs/nekko-brain/blob/main/nekko-designs/phone-chat-like-desktop-design.html). It follows [Phone composer matches the desktop's](phone-composer-matches-the-desktop.md) and replaces its "model, effort, context: the box's last row" line on iPhone.

Philip asked (2026-12-02): the context ring must show in a **new chat** too; tapping it opens the desktop's breakdown (the coloured segmented bar, the line saying where the numbers come from, a row per source, Free space and Total in use); and the composer controls are in the desktop's order, the same in New chat and in a chat.

## Layout

- **Inside the message box**, under the text: **+**, the **folder** chip, the **mode** chip (the tool policy: by name when the left of the row has room for it, else its icon, which with Simple's longer names and a named folder is the usual case on an iPhone in portrait), then **mic** and **Send** at the right. Expert and Simple alike; Expert no longer keeps the mode beside the model.
- **Under the box**, the details row: the **effort** glyph and the **model**, then in New chat the **computer** it runs on (`⟶ name`), and the **context ring** at the far right with its count (`12k / 200k`). In a chat the computer is fixed, so the row drops it.
- Simple mode shows the ring alone; the count is in its breakdown. Expert shows the count beside it.
- Image chats keep their own controls (no folder, mode or ring), as before.

## The ring

- 16pt ring, 3pt stroke. It fills with the share of the window in use and is coloured by it as on the desktop (`fillTone`): success below 60%, warning from 60%, danger from 85%. The count turns the same colour from 60%.
- The count is written as the desktop's `formatContextTokens`: `950`, `1.5k`, `12k`, `1.2m`. The window gets a `~` when it is guessed rather than reported.
- **New chat**: the ring shows what a chat on that computer starts with before anything is typed, and grows as you type. The phone asks the computer's `context:preview` for a chat id that does not exist yet (`new-chat`): the computer then counts its base system prompt and global memory, and guesses the window from no model. The phone adds the draft (about four characters a token, as the desktop counts it) as *Your message*. No phone policy change was needed: `context:preview` already takes any non-empty chat id from a phone and returns only totals.
- **In a chat**: the computer's count (`context:preview`), plus what the running reply has streamed since (*This reply*), and the draft.

## The breakdown (tap the ring)

A short sheet, the desktop's tooltip:

- **Context window** and `used / window (percent)`.
- **Where the numbers come from**, one line:
  - a Claude Agent chat with a figure Claude Code reported for the chat's current model (`claudeCodeContext` on `session:get`): "Reported by Claude Code after its last model call." (plus "Window estimated from model family." without a reported window), and one *Claude Code* row in place of the per-source rows;
  - the chat's model has a window in the provider's catalog (`models:list` `contextLength`): "Window reported by the model catalog. Usage is estimated." That window replaces the computer's guess;
  - otherwise: "Window estimated from model family; the provider has not reported its exact limit."
- A **segmented bar** in the source colours, then a **row per source**, biggest first: colour dot, name, tokens, share of the window (`<0.1%` for slivers).
- **Free space** and **Total in use**.

Source names and colours are the desktop's (`contextSources.ts`): System prompt (neutral), Conversation (accent), Guidelines, Memory (warning), Files (info), Connectors (success), Code index, Skill (danger), Your message (accent), This reply (info), Claude Code (accent). The iPhone palette gained the desktop's `--info`, `--cat-guideline` and `--cat-index` values for these.

## What a phone cannot show

- The guidelines of the folder picked in New chat: `context:preview` from a phone never names a folder, so the new-chat count is the computer's default start (system prompt and memory) plus the draft. It becomes exact once the chat exists.
- A skill armed in the composer is not counted before sending (the desktop counts it).

## Acceptance

- New chat shows the ring and its count before anything is typed; typing grows *Your message*.
- Tapping the ring in New chat or in a chat opens the breakdown with the provenance line, the bar, a row per source, Free space and Total in use.
- The box holds + / folder / mode at the left and mic / Send at the right; the details row holds effort and model, the computer (New chat only) and the ring.
- Covered by `ContextReadingTests` (tones, count format, rows, free space, provenance) and `ContextBreakdownEvidenceTests` (UI, fixtures).
