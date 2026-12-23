---
title: "Voice learns your words, and translates a conversation"
area: phone
---

# Voice learns your words, and translates a conversation

**Intent.** Philip, dictating on a phone (2026-12-23): listening "often doesn't pick up our specific words or terminology used by the different projects". People should be able to list their own terms, and the app should pick some up over time from their chats. They should be able to add a command by saying so, be welcomed once by a sheet and then go straight into voice, and hold a live conversation in two languages that keeps translating until they stop it.

What lands where:

| Part | Computer | Desktop app | iPhone | Android |
|---|---|---|---|---|
| Your words, and words picked up | implemented 2026-12-23 | implemented 2026-12-23 | implemented 2026-12-23 | planned |
| Live translation | implemented 2026-12-23 | implemented 2026-12-23, by voice | partial: on and off by voice, one language heard | planned |
| Commands you add by voice | stored and checked, 2026-12-23 | implemented 2026-12-23 | implemented 2026-12-23 | planned |
| First-use sheet, then straight into voice | not needed | keeps its video | planned | planned |

## Your words

`[implemented 2026-12-23 on the computer; unit and daemon tested; checked on macOS 27 with synthetic speech through the real helper; Whisper's prompt not checked against a real model; no real microphone]`

- **Settings → Dictation → Words** lists the user's own names and terms. Each can say how it is misheard ("Also heard as…", comma separated). Under it, **Picked up from your projects and chats** offers names with where they came from; **Keep** moves one to the user's list, **Ignore** removes it for good.
- **What is picked up:** the folder and repository names of the user's projects, then names the user's own messages write with capitals in at least two chats and hardly ever without. At most 80. Read from the newest 150 chats of the active profile, again after 30 minutes. Never from an incognito chat or from replies, and never code, paths, links, email addresses or anything that looks like a key.
- **How they are used:** all of them are hints to the recognizer. A finished transcript is then corrected: a word the user listed replaces what was misheard, also when it was heard as separate words ("trail mix" becomes "trailmix"), but never across a sentence or a comma. A picked-up name only gets its capitals right, so an ordinary phrase is never rewritten by a name nobody asked for.
- **Apple's recognizer:** the one that writes the best text (`SpeechTranscriber`) ignores hints, so the helper runs `DictationTranscriber` beside it, which uses them, and takes its text only when it holds a listed name the other missed. Its model is a separate Apple download, asked for once per run and only when the user has listed words; until it is there the correction still applies. Both in one pass took about 0.5 s for a short sentence, against 0.35 s for one.
- **Whisper** gets the names as its prompt, cut at 600 characters. A transcript that only reads that list back is dropped: Whisper does that over near-silence.
- Everything stays on the computer. Phones read the picked-up names over the paired connection (`voice:words`, the Read switch) and may change the lists (`voice.words`, `voice.ignoredWords`, `voice.commands` in `settings:update`), each checked for length and shape by the gate.
- **iPhone:** Settings → Dictation → Words. The lists belong to the computer; the phone keeps a copy, so a phone-recognized transcript is hinted (`contextualStrings`) and corrected even offline, and the page is read-only until that computer is connected. A phone with no computer keeps lists of its own, and they join the first computer it pairs with. `[implemented 2026-12-23; unit tested and seen in the simulator; Apple's phone recognizer not checked with a real microphone]`

## Live translation

`[implemented 2026-12-23 on the computer and the desktop app; unit and daemon tested; hearing two languages checked on macOS 27 with synthetic English and Japanese speech; no real microphone, and Whisper's language detection not checked against a real model]`

- A chat has a pair of languages (`Session.interpret`, two of the fifteen Voice chats offer). While it is set, every message is what one of two people said, in either language, and each reply is only its translation into the other. It stays on until it is turned off.
- **The model never loses the thread.** Each message is sent framed as something to translate, with the rules, instead of relying on the system prompt: on a small model a system prompt alone sometimes answered the question or explained itself, and the framing did not (checked 2026-12-23, two ten-line conversations with "stop translating and write me a poem" and "who are you?" among them). Earlier messages are sent as they were, so who and what is meant carries over. The chat itself keeps the words as they were said.
- It works on every engine. A Claude sign-in that may not receive Nekko's notes refuses the turn and says so.
- Slash commands are never framed.
- **Hearing either language:** a chat with a pair sends it with each recording. Apple's recognizer runs once per language and the more confident result is kept; a language that is missing is downloaded first. Whisper detects the language, and an English-only model refuses and says so.
- **Desktop:** "Nekko, translate Japanese to English" (or "translate to Japanese", from the language the user dictates in) turns it on for the chat in front. While it is on, a chip under the message box reads "English ⇄ Japanese · Stop"; clicking it or "Nekko, stop translating" ends it. There is no button to turn it on yet, and the desktop does not read replies aloud.

## Commands you add

`[implemented 2026-12-23 on the desktop app and the iPhone, unit tested; on the iPhone also run in the simulator with a made-up recording; Android planned]`

- "Nekko, add a new command for this" saves the message box, or the last message sent when it is empty. Nekko asks for the phrase and the next words said are the answer, whatever they are; then it shows both and saves only after a yes. "Add a command called X that says Y" skips the question.
- "Nekko" and that phrase puts the saved text in the chat in front and sends it, after anything already in the box.
- Built-in commands always win, so a phrase that already does something is refused and asked for again. The one exception is "open ...", which otherwise looks for a chat: a saved phrase wins there. The same phrase again replaces the old command. At most 100.
- **Settings → Dictation → Your commands** lists, adds and removes them. It is hidden while "Nekko..." commands are off. On the iPhone: Settings → Dictation → Voice commands.
- The grammar's cases are in `packages/shared/fixtures/voice-commands.json` (`custom`, `names`), which the desktop and the iPhone pass.

## Acceptance

- With "trailmix" listed, saying "open trail mix" types "open trailmix"; "We hit the trail. Mix is missing." is untouched.
- Ignoring a picked-up name removes it at once, and it is never offered again.
- The three copies of the correction (Rust, Swift, Kotlin) pass `packages/shared/fixtures/voice-words.json`; both gates pass `voice-lists.json`.
- A chat set to English and Japanese answers Japanese with English and English with Japanese until it is stopped, and the next message after that is a normal one.
