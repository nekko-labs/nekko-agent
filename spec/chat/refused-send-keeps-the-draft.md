---
title: "A refused send keeps the draft"
area: chat
---

# A refused send keeps the draft

`[Implemented 2026-12-12; unit-tested (refusedDraft) and typechecked; not yet tried in the packaged app against a real admission refusal]`

**Why.** The message box empties the moment a prompt is sent, before the engine has agreed to run the turn. When the engine then refuses it (a provider it will not use, a Claude account check, a worktree it could not make), the refusal shows as an error but nothing was saved: the prompt existed nowhere, and the person had to write it again.

**What happens now.**

- When a send ends and the saved chat does not have the prompt (and no turn is running), the message box gets back the text, photos, videos, attached files and skill it held.
- Something typed since is never overwritten: if the message box is no longer empty, the refused draft is left alone.
- If the person has moved to another chat meanwhile, the draft is parked for the refused chat and is there when they return.
- A turn that started and then failed already saved its prompt, so nothing comes back for it: the prompt is in the transcript.
- The engine writes each admission refusal to its log (`nekkod: chat <id> refused a turn before it began: <reason>`), since a refused turn leaves no trace in the chat or its audit.

**Scope.** Typed sends from the desktop and web message box. Voice sends already restore their text through the voice composer; queued prompts stay in the queue.
