---
title: "Voice learns your words, and translates a conversation"
area: phone
---

# Voice learns your words, and translates a conversation

**Intent.** Philip, dictating on a phone (2026-12-23): listening "often doesn't pick up our specific words or terminology used by the different projects". People should be able to list their own terms, and the app should pick some up over time from their chats. They should be able to add a command by saying so, be welcomed once by a sheet and then go straight into voice, and hold a live conversation in two languages that keeps translating until they stop it.

What lands where:

| Part | Computer | Desktop app | iPhone | Android |
|---|---|---|---|---|
| Your words, and words picked up | implemented 2026-12-23 | implemented 2026-12-23 | planned | planned |
| Live translation | engine side implemented 2026-12-23 | planned | planned | planned |
| Commands you add by voice | stored and checked, 2026-12-23 | planned | planned | planned |
| First-use sheet, then straight into voice | not needed | keeps its video | planned | planned |

## Your words

`[implemented 2026-12-23 on the computer; unit and daemon tested; checked on macOS 27 with synthetic speech through the real helper; Whisper's prompt not checked against a real model; no real microphone]`

- **Settings → Dictation → Words** lists the user's own names and terms. Each can say how it is misheard ("Also heard as…", comma separated). Under it, **Picked up from your projects and chats** offers names with where they came from; **Keep** moves one to the user's list, **Ignore** removes it for good.
- **What is picked up:** the folder and repository names of the user's projects, then names the user's own messages write with capitals in at least two chats and hardly ever without. At most 80. Read from the newest 150 chats of the active profile, again after 30 minutes. Never from an incognito chat or from replies, and never code, paths, links, email addresses or anything that looks like a key.
- **How they are used:** all of them are hints to the recognizer. A finished transcript is then corrected: a word the user listed replaces what was misheard, also when it was heard as separate words ("find a doc" becomes "findadoc"), but never across a sentence or a comma. A picked-up name only gets its capitals right, so an ordinary phrase is never rewritten by a name nobody asked for.
- **Apple's recognizer:** the one that writes the best text (`SpeechTranscriber`) ignores hints, so the helper runs `DictationTranscriber` beside it, which uses them, and takes its text only when it holds a listed name the other missed. Its model is a separate Apple download, asked for once per run and only when the user has listed words; until it is there the correction still applies. Both in one pass took about 0.5 s for a short sentence, against 0.35 s for one.
- **Whisper** gets the names as its prompt, cut at 600 characters. A transcript that only reads that list back is dropped: Whisper does that over near-silence.
- Everything stays on the computer. Phones read the picked-up names over the paired connection (`voice:words`, the Read switch) and may change the lists (`voice.words`, `voice.ignoredWords`, `voice.commands` in `settings:update`), each checked for length and shape by the gate.

## Live translation

`[engine side implemented 2026-12-23: chat option, framing, daemon test on the Nekko engine; no app turns it on yet]`

- A chat has a pair of languages (`Session.interpret`, two of the fifteen Voice chats offer). While it is set, every message is what one of two people said, in either language, and each reply is only its translation into the other. It stays on until it is turned off.
- **The model never loses the thread.** Each message is sent framed as something to translate, with the rules, instead of relying on the system prompt: on a small model a system prompt alone sometimes answered the question or explained itself, and the framing did not (checked 2026-12-23, two ten-line conversations with "stop translating and write me a poem" and "who are you?" among them). Earlier messages are sent as they were, so who and what is meant carries over. The chat itself keeps the words as they were said.
- It works on every engine. A Claude sign-in that may not receive Nekko's notes refuses the turn and says so.
- Slash commands are never framed.

## Commands you add

`[storage and checks implemented 2026-12-23; saying and running them planned]` "Nekko, add a new command for this" will save the message box, or the last message sent, under a phrase the user says; saying "Nekko" and that phrase sends it. Built-in commands always win over a saved phrase. At most 100.

## Acceptance

- With "findadoc" listed, saying "open find a doc" types "open findadoc"; "Here is what I find. A doc is missing." is untouched.
- Ignoring a picked-up name removes it at once, and it is never offered again.
- The three copies of the correction (Rust, Swift, Kotlin) pass `packages/shared/fixtures/voice-words.json`; both gates pass `voice-lists.json`.
- A chat set to English and Japanese answers Japanese with English and English with Japanese until it is stopped, and the next message after that is a normal one.
