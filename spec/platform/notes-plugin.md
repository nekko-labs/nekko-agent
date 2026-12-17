---
title: "Notes: a Mod plugin for notes under each chat's message box"
area: platform
---

# Notes: a Mod plugin for notes under each chat's message box

`[Built in the plugin's first PR (plugins/notes, nekko.notes). Not yet in the official catalog: that entry comes in a second PR once this one is on main, with catalog_release.]`

**User intent.**
- Davide, 2026-12-16: a strip of notes for each chat, under the message box, with the second title "Notes" kept in the strip, and reordering by up and down buttons (no drag and drop).
- Limits: 200 notes per chat, shown as "N / 200". A title is at most 200 characters and 800 bytes of UTF-8; a text is at most 4,000 characters and 8 KB (8,192 bytes) of UTF-8. Whichever is reached first refuses the save, with a message that names the limit.
- Davide, 2026-12-16 (option A): the limits count UTF-8 bytes as well as characters, because Chinese, Japanese and Korean text takes three bytes a character.

Why this shape: [decision 0186](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0186-notes-plugin-strip-below-the-composer-and-per-chat-pages.md). The panel and chat store it uses: [plugins](plugins.md) (chat.footer panels, `chatStore`, #5069 and #5079).

## Acceptance

- The strip sits below the message box in every chat, and draws nothing when the plugin is off. Turning it off keeps the notes; removing the plugin deletes them.
- Notes are kept per chat: a note added in chat A never appears in chat B, and a restart keeps them.
- Notes are packed in order into pages, one chat-store key each (`notes-1`, `notes-2`, ...). A page closes when the next note would take it over 48 KB of JSON, so a page holds as many notes as fit (twelve short ASCII notes of 4,000 characters, five notes of 8 KB Chinese text). Every page stays under the store's 64 KB value limit, and a chat of 200 notes uses far fewer than its 100 keys.
- A chat's file holds at most 1 MB. When a note of the largest allowed size would no longer fit, the panel stops offering Add and shows "Space for this chat is full. It holds N notes." A save that would go over the space is refused the same way. When the store refuses a save, the panel says why from the error's code: space full, note too large, "Couldn't save the note. Try again." for a bad key, link or other failure, and "Notes is off or was removed" when the plugin is not installed; an unknown or missing code shows a generic "Couldn't save" message.
- An incognito chat shows a short note that notes are not kept there, and offers no editing.
- A save the store refuses shows a visible message and does not change what is on screen until the store agrees.
- The plugin asks for no permission and reaches no network or file: it uses only the bridge.

## Known issues

- **A multi-page change is not atomic.** Moving or deleting a note across a page boundary writes two or more keys. If a write fails midway, a note can appear twice or go missing at that page boundary until the panel reloads from the store. The panel reloads on open, so reopening the chat shows what is stored. Not a release blocker.

## Status

- **Built (this PR):** `plugins/notes/` (Mod level, category Panels & commands, `panels` in the catalog's categories), tests for the data rules and the panel (`apps/desktop/src/renderer/mods/notesPlugin.test.ts`), and the manifest check in `crates/nekko-plugins/tests/official_catalog.rs`. Captured in a hidden window: chat A with three notes, chat B empty, and the plugin off, light and dark.
- **Not yet:** the catalog entry and release (a second PR).
