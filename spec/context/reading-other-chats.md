---
title: "Reading other chats"
area: context
---

# Reading other chats (2026-12-18, #5227)

`[implemented 2026-12-18 on desktop and the Local Web UI (the shared renderer) and in the Rust daemon; unit-tested; not yet exercised with a live model, and not on the phones]`

**User intent.** Philip: "add in a new feature to allow reading from other chats. (incognito should turn this off when toggled on, but importantly, that shouldn't persist.) this setting should be under the privacy section". The agent should be able to find and read what was discussed, decided or made in the person's earlier conversations, without the person pasting it in.

## What ships

- **Setting.** The Mode panel's **Privacy** column has a **Read other chats** switch, stored per chat as `Session.readOtherChats`. Unset is on. It is a user field a running turn does not overwrite, and a fork copies it. It is not part of saved modes or the new-chat defaults.
- **Incognito.** While a chat is incognito the switch shows off and locked, with the note *Off while incognito. Your choice comes back when incognito is off.* Turning incognito on writes only `incognito`; `readOtherChats` is never changed by it, so turning incognito off restores the chat's own choice. A Sandbox chat shows it off and locked too (its turns get the sandbox tool set, which has neither tool).
- **Tools.** Where the chat may read other chats (`nekko_turn::plan::reads_other_chats`: not switched off, not incognito, not a sub-agent, not a training run), its turns offer two read-only tools:
  - `search_chats { query }`: a keyword search over the person's other saved chats in the chat's profile. Titles count three times a message word, each word at most five times, a chat with every word ranks above one with some, ties go to the newest. Returns at most 8 chats, each with its id, title, last-updated day and a matching line of about 160 characters. Nothing found tells the model to try other words rather than say it was never discussed.
  - `read_chat { id, from? }`: one such chat as text, oldest first, the user's and assistant's messages only, each numbered, up to about 12,000 characters per call (one message at most 4,000), ending with *read_chat with from=N* when there is more.
  Both read the chat finder's text view (`SessionStore::finder_text`), cached per chat while its file is unchanged, and run off the async runtime. Both stay direct calls in code mode, as `recall_memory` does.
- **What is readable.** Only the chat's own profile's saved chats, never the chat itself, an incognito chat, a sub-agent, an automation, a workflow run or a training run. Tool output, reasoning and pictures are never in the text view, so they are never read.
- **Rechecked when called.** Each call checks the setting again, so switching it off (or turning incognito on) mid-turn stops a call the turn's tool list still offered.

## Boundaries

- Read-only: neither tool changes any chat.
- The text a tool returns goes to the chat's model like any tool result, so with a cloud model an earlier chat's words reach that provider. The switch is per chat for that reason.
- Profiles stay separate: the tools read the profile's own session store (classified `Profile` in `routes/inventory.rs`).

## Cost

The two tool definitions add about 120 tokens to every eligible chat's request (the context preview's system item went from 4,708 to 4,830 tokens in the golden set).

## Verified

- `nekkod` unit tests for which chats are readable, ranking, the matching line on multi-byte text, and paging.
- The turn golden set: both tools offered in every recorded case except incognito, sub-agent, training and tools-off turns.
- Renderer tests: the switch reads on by default, off when switched off, off and locked while incognito, and turning incognito on writes only `incognito`.

## Not verified / not yet

- A live model choosing to search and read an earlier chat.
- The phones: `readOtherChats` is not in the phone's option allowlist, and the phones' Mode sheets do not show it yet.
- Search is keyword matching, not meaning: a chat that says it in other words or another language is missed (the result says so). An index of past chats (episodic memory, #3277) is separate work.
