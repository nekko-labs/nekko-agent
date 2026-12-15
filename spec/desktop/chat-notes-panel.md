---
title: "A notes panel beside the chat"
area: desktop
---

# A notes panel beside the chat

Issue [#5050](https://github.com/nekko-labs/nekko-agent/issues/5050).

`[implemented; unit-tested (notes model, panel, header button, store); engine tests for persistence, refused writes and summaries; checked in an isolated Electron fixture on the Agents wall, light and dark, panel open and closed (20 automated checks passed, open shots inspected); not checked in the Chat view or on a packaged build]`

## Intent

Keep a few short notes about one chat next to it, without leaving the chat or writing them into the message box. The panel is the same kind of column as Changes: it opens from the chat header and sits beside the chat.

## Behavior

- **Opening.** A **Notes** button sits in the chat header, between Changes and Files. In the Chat view it opens the Notes panel beside the chat; asking again keeps the one panel. On the Agents wall it opens the panel as a drawer, the same as Changes, and a second click closes it. In the Chat view the panel closes with its own close control.
- **The panel.** Header: **Notes** and the count of notes in this chat. Under it, a title field, a text field and **Add note**. The list below holds one card per note.
- **Cards.** Each card has a title and, if given, its text. Pinned notes show a pin mark and sit first. Actions on a card: **Pin** or **Unpin**, **Move up** and **Move down** (within its group; the edges are disabled), and **Delete**.
- **Delete.** The card leaves at once and a toast offers Undo. The deletion is saved only when the toast leaves without Undo.
- **Per chat.** A chat's notes are its own. Another chat's panel shows its own list, and nothing is shared between chats.
- **Restart.** Notes are kept on the chat and come back after a restart.
- **Limits.** At most 200 notes per chat, a title of 200 characters and a text of 4,000. A blank title adds nothing.

## Privacy and boundaries

- Notes are chat content, stored with the chat in the computer's engine store. They are not sent to a model unless a later change says so.
- Notes stay out of the chat list: the engine's summaries leave them out, so phones that list chats never receive them. They come with the chat record itself (`session:get`), which the desktop reads when its panel opens and a paired phone reads when it opens the chat, the same as the transcript. Phones do not show them yet.
- Phones cannot set the field: the phone allowlist for `session:setOptions` does not include it.

## Status and open questions

- Drag to reorder is not built; Move up and Move down are.
- Pinned and manual order are kept per chat. Pinning moves a note to the end of its group.
- Phones (iOS and Android) do not have the panel yet. Decision [0185](../../docs/decisions/0185-chat-notes-live-on-the-chat-record.md) records where the notes live; whether the caps are right is open there.
- A Mod plugin version is possible later. Issue #5050 lists what would change.
