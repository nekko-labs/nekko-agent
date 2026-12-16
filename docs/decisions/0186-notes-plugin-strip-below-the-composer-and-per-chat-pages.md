---
status: accepted
date: 2026-12-16
---

# 0186. The Notes plugin sits below the message box and keeps notes in pages of ten per chat

## Context

Notes (issue [#5050](https://github.com/nekko-labs/nekko-agent/issues/5050)) is the first official Mod plugin that keeps data for each chat. Two choices shape it: where its strip sits, and how its notes are split across the chat store, which keeps each value under 64 KB and each chat under 1 MB with at most 100 keys ([#5073](https://github.com/nekko-labs/nekko-agent/pull/5073)).

## Options considered

1. **A strip above the message box.** Puts the notes where the eye goes first, but pushes the conversation up on small windows.
2. **A strip below the message box** (the `chat.footer` slot, the only chat slot a plugin panel may take below the composer).
3. **One key per note.** Simple, but up to 200 keys, past the 100-key limit per chat.
4. **Pages of ten notes per key** (`notes-1` to `notes-20`).

## Decision

Option 2 for placement and option 4 for storage (Davide, 2026-12-16). The strip is `chat.footer`. A chat holds at most 200 notes, a title at most 200 characters and a text at most 4,000 characters. Notes are kept per chat through the chat store, and an incognito chat keeps none and offers no editing.

A page must also stay under the 64 KB value limit. Ten notes of ASCII text fit easily, but text in other scripts (three bytes a character) can fill a page with fewer notes, so the plugin refuses a save that would make a page too large, with a message to shorten the note. The bridge reports a refused write only as "failed", so the plugin says the chat's notes space may be full.

## Consequences

- Reordering is by up and down buttons only; no drag and drop.
- A failed write leaves the stored notes as they were; the panel reloads from the store. A partly finished multi-page change is possible only if a write fails midway, and the next load shows what was stored.
- Removing the plugin deletes its notes; turning it off keeps them (engine behaviour).
