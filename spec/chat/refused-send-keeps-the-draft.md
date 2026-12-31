---
title: "A refused send keeps the draft"
area: chat
---

# A refused send keeps the draft

`[Implemented; desktop renderer and draft tests cover first-send recovery. Packaged apps and real provider accounts are not verified here.]`

**Why.** The message box empties the moment a prompt is sent, before the engine has agreed to run the turn. When the engine then refuses it (a provider it will not use, a Claude account check, a worktree it could not make), the refusal shows as an error but nothing was saved: the prompt existed nowhere, and the person had to write it again.

**What happens now.**

- Desktop and the Local Web UI open New chat and allow drafting even when no provider is configured, its model list is slow, or it has no usable model. A missing model prevents a reply, not the chat or its draft. Nothing is sent to a different provider as a fallback.
- The first typed prompt moves into the conversation immediately, before startup checks finish. **Starting chat…** marks a pending preview, not a receipt. The preview shows plain text and does not load resources referenced in Markdown. Keep the draft until the engine records receipt, then replace the preview with the saved prompt once. On refusal, remove the preview and show the draft in the composer. Later idle sends show **Sending message…** during preparation. A blocked or refused send does not create a user turn. Recover or choose a model, then press Send again in that chat. An unchanged retry uses the same message ID; repeated clicks while the first send is pending cannot enqueue extra copies.
- A saved receipt clears its draft, even after reopening, without overwriting newer edits. Normal chat admission, Sandbox, privacy and remote/read-only checks still apply. Drafts use the existing local and host draft storage rules; Incognito and Sync off don't add a host draft.

- For a later typed send, if it ends and the saved chat does not have the prompt (and no turn is running), the message box gets back the text, photos, videos, attached files and skill it held.
- Something typed since is never overwritten: if the message box is no longer empty, the refused draft is left alone.
- If the person has moved to another chat meanwhile, the draft is parked for the refused chat and is there when they return.
- A turn that started and then failed already saved its prompt, so nothing comes back for it: the prompt is in the transcript.
- The engine writes each admission refusal to its log (`nekkod: chat <id> refused a turn before it began: <reason>`), since a refused turn leaves no trace in the chat or its audit.

**Scope.** Typed sends from the desktop and web message box. Voice sends already restore their text through the voice composer; queued prompts stay in the queue.
