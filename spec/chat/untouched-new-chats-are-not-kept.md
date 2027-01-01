---
title: "Untouched new chats are not kept"
area: chat
---

# Untouched new chats are not kept

`[Implemented 2026-12-01; the rule and the sweep inputs are unit-tested; not yet tried in the packaged app]`

## Intent

Clicking New chat and then leaving without doing anything must not leave a "Draft" behind. A draft with no content is not worth keeping.

## Behaviour

- New chat still creates its session in the engine at once (the window needs an id), so nothing about opening a chat changes.
- A chat is **untouched** while it has no message, no queued message and no running turn, was not archived, pinned, tagged or grouped, has no attached files or pictures, and was not started by an automation, a sub-agent, a PR stack or an agent app.
- An untouched chat is deleted when its window or pane is closed, unless it has something parked in its composer (text, pictures, videos or files) or is running or waiting on the user. The host also checks for a saved composer draft under the deletion lock, including drafts from another computer. The check runs a moment after the close so the composer can park its draft first.
- Untouched chats left over from an earlier run (a crash, a quit) are deleted by the same check on launch and every six hours, once an hour old, so a chat just started on a phone or another window is left alone.
- A chat that is open anywhere is never deleted. Typing, attaching or sending makes the chat an ordinary one.
- Only the main window sweeps; a second screen never deletes a chat the first one shows.
- The phone apps are unchanged: they list whatever the engine holds.

## Not covered

An untouched chat is still listed under Draft while its window is open. Changing a chat's model or options does not count as touching it.
