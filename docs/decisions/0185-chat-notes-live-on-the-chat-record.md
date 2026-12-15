---
status: accepted
date: 2026-12-15
---

# 0185. A chat's notes are a field on its own record, not a browser store

## Context

The notes panel (#5050) keeps a few cards beside one chat. They must survive a restart and belong to that chat only.

Chats are records the engine keeps in its store (`crates/nekko-store`), and each per-chat choice the desktop keeps (tags, order, pin, context inclusion) is written to that record through `session:setOptions`. The companion column's width is the one per-chat value kept in the browser's local storage, and it is a layout preference, not chat content.

## Decision

Notes are an optional `notes` list on the session record. The desktop saves the whole list with `session:setOptions`, and the engine allows that key and checks its bounds (at most 200 cards, a title of 200 characters, a body of 4,000). Phones cannot set it.

## Consequences

- Notes survive a restart and travel with the chat record, the way its other per-chat fields do.
- Adding a per-chat field now costs one line in the engine's option allowlist and its check, not a new store.
- Notes are chat content, so Move to profile keeps them. They are left out of chat summaries (the lists, and the phone's lists), so a long notes list never rides in every row. A paired phone sees them only when it opens the chat record, as it sees the transcript.
- The whole list is written on every change. That is fine at 200 cards; it would not be for a large document.

## Alternatives

- **Browser local storage, keyed by chat id**, as the companion width is kept. Rejected: notes are chat content, so they would not follow the chat to another profile or be in the engine's backups.
- **A new notes file per chat.** Rejected: a second store to keep in step with the chat's deletion, archive and purge.

The caps above (200 notes, 200-character titles, 4,000-character bodies) were approved by Davide on 2026-12-15.
