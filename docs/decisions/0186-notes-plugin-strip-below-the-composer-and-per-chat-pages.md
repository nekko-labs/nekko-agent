---
status: accepted
date: 2026-12-16
---

# 0186. The Notes plugin sits below the message box and keeps notes in byte-sized pages per chat

## Context

Notes (issue [#5050](https://github.com/nekko-labs/nekko-agent/issues/5050)) is the first official Mod plugin that keeps data for each chat. Two choices shape it: where its strip sits, and how its notes are split across the chat store, which keeps each value under 64 KB, each chat's file under 1 MB, and at most 100 keys per chat ([#5073](https://github.com/nekko-labs/nekko-agent/pull/5073)).

## Options considered

1. **A strip above the message box.** Puts the notes where the eye goes first, but pushes the conversation up on small windows.
2. **A strip below the message box** (the `chat.footer` slot, the only chat slot a plugin panel may take below the composer).
3. **One key per note.** Simple, but up to 200 keys, past the 100-key limit per chat.
4. **Pages of notes per key, each page closed at a byte size** (`notes-1` onward, up to 48 KB of JSON each).

## Decision

Option 2 for placement and option 4 for storage (Davide, 2026-12-16).

The strip is `chat.footer`. A chat holds at most 200 notes. Each note's limits are measured in characters and in UTF-8 bytes, and whichever is reached first refuses the save with a message that names the limit (Davide, 2026-12-16):

- Title: at most 200 characters and at most 800 bytes.
- Text: at most 4,000 characters and at most 8 KB (8,192 bytes) of UTF-8.

The byte limit is what binds for non-Latin text. Chinese, Japanese and Korean characters take three bytes each, so the 8 KB limit allows 2,730 of them, not 4,000. The 800-byte title limit can never bind before the 200-character one, since a character takes at most four bytes.

Notes are packed in order into pages. A page closes when the next note would take it over 48 KB of JSON, so a page holds as many notes as fit: twelve ASCII notes of 4,000 characters, or five of 8 KB Chinese text. Each page is one chat-store key, `notes-<n>`. A fixed count of ten per page would overflow the 64 KB value limit for Chinese text (ten notes of 8 KB are about 80 KB), so the byte size, not the count, closes a page. Pages stay under 48 KB, so every value is under the store's 64 KB limit.

The chat's file (all its pages together) is limited to 1 MB. Two hundred notes of the largest allowed size would be about 1.6 MB, so the panel stops adding notes when a note of the largest size would no longer fit, and shows "Space for this chat is full" with the number of notes it holds. A save the store refuses for the space (the chat's 1 MB, or the plugin's 16 MB across all chats, which the panel cannot see) shows a message for the reason, taken from the code the bridge puts on the error: "Space for this chat is full. Delete a note or start a new chat." (`full`), "This note is too large to save. Shorten the text." (`too_large`), "Couldn't save the note. Try again." (`bad_key`, `link`, `other`), and "Notes is off or was removed. Turn it on in Settings › Plugins." (`not_installed`). A code the panel does not know, or none, shows the older generic "Couldn't save" message. The store's limits are not changed.

## Consequences

- Reordering is by up and down buttons only; no drag and drop.
- A failed write leaves the stored notes as they were; the panel reloads from the store. A multi-page change (a move or a delete across a page boundary) is not atomic: if a write fails midway, a note can appear twice or go missing at that boundary until the panel reloads from the store (reopen the chat). Known issue, not a blocker.
- Removing the plugin deletes its notes; turning it off keeps them (engine behaviour).
