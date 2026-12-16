---
title: "Notes: a Mod plugin for notes under each chat's message box"
area: platform
---

# Notes: a Mod plugin for notes under each chat's message box

`[Built in the plugin's first PR (plugins/notes, nekko.notes). Not yet in the official catalog: that entry comes in a second PR once this one is on main, with catalog_release.]`

**User intent.**
- Davide, 2026-12-16: a strip of notes for each chat, under the message box, with the second title "Notes" kept in the strip, and reordering by up and down buttons (no drag and drop).
- Limits: 200 notes per chat, titles up to 200 characters, texts up to 4,000 characters, shown as "N / 200".

Why this shape: [decision 0186](../../docs/decisions/0186-notes-plugin-strip-below-the-composer-and-per-chat-pages.md). The panel and chat store it uses: [plugins](plugins.md) (chat.footer panels, `chatStore`, #5069 and #5079).

## Acceptance

- The strip sits below the message box in every chat, and draws nothing when the plugin is off. Turning it off keeps the notes; removing the plugin deletes them.
- Notes are kept per chat: a note added in chat A never appears in chat B, and a restart keeps them.
- An incognito chat shows a short note that notes are not kept there, and offers no editing.
- A save the store refuses shows a visible message and does not change what is on screen until the store agrees.
- The plugin asks for no permission and reaches no network or file: it uses only the bridge.

## Status

- **Built (this PR):** `plugins/notes/` (Mod level, category Panels & commands, `panels` in the catalog's categories), tests for the data rules and the panel (`apps/desktop/src/renderer/mods/notesPlugin.test.ts`), and the manifest check in `crates/nekko-plugins/tests/official_catalog.rs`. Captured in a hidden window: chat A with three notes, chat B empty, and the plugin off, light and dark.
- **Not yet:** the catalog entry and release (a second PR), and the reason for a refused save (the bridge says only that the call failed, so the panel can't say whether the space is full).
