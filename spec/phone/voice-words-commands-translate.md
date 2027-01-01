---
title: "Voice learns your words, and translates a conversation"
area: phone
---

# Voice learns your words, and translates a conversation

**Intent.** Philip, dictating on a phone (2026-12-23): listening "often doesn't pick up our specific words or terminology used by the different projects". People should be able to list their own terms, and the app should pick some up over time from their chats. They should be able to add a command by saying so, be welcomed once by a sheet and then go straight into voice, and hold a live conversation in two languages that keeps translating until they stop it.

What lands where:

| Part | Computer | Desktop app | iPhone | Android |
|---|---|---|---|---|
| Your words, and words picked up | implemented 2026-12-23 | implemented 2026-12-23 | implemented 2026-12-23 | implemented 2026-12-23 |
| Live translation | implemented 2026-12-23 | implemented 2026-12-23, by voice | implemented 2026-12-23 | implemented 2026-12-23, not in phone-only chats |
| Commands you add by voice | stored and checked, 2026-12-23 | implemented 2026-12-23 | implemented 2026-12-23 | implemented 2026-12-23 |
| First-use sheet, then straight into voice | not needed | keeps its video | implemented 2026-12-23 | implemented 2026-12-23 |
| Talk in the message box | not needed | not planned | implemented 2026-12-23 | implemented 2026-12-23, not in phone-only chats |

## iPhone Talk turn boundaries

[Implemented on branch, pending native verification] Talk waits for 2.4 seconds of quiet audio and outstanding recognition before sending one ordered message. The 1.2-second transcription pause and 30-second recording limit still split audio, not conversation turns. Discarding capture clears buffered text. Ordinary dictation is unchanged. On a transcription error, Talk stops rather than submitting the remaining fragments and shows recognized text in the error. This cannot detect silent omissions by the recognizer.

Phone-only Talk applies saved aliases after assembly, so a phrase can span chunks. “Echo” → “Nekko” requires a personal alias; it is not global. Automatic inference of aliases from edits is not implemented.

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

- **iPhone:** `[implemented 2026-12-23; unit tested and seen in the simulator; hearing two languages run on macOS 27 with the phone's own code and synthetic speech; no physical phone]` The Talk bar's **Translate** turns it on and names the pair, changes either language, and stops it. "Translate Japanese to English" and "stop translating", said on their own in Talk, do the same without being sent. The reply is spoken in its own language, told apart with Apple's on-device language detection held to the two. After Talk the chip stays above the message box.
- **Hearing either language on the iPhone:** when the computer listens, the pair goes with the recording. When the phone does, the recording is recognized once per language on the device and the surer one is kept: with the dictation recognizer when it has both languages, else with `SpeechTranscriber` (iOS 26), which downloads a missing one. A phone that can't hear one of them says which.
- **Chats that run on the phone** keep the pair themselves and frame the last message the way the engine does; the chat keeps the words as they were said.

## The first use, then straight in

`[implemented 2026-12-23 on the iPhone, unit tested and seen in the simulator, and on Android (below)]`

- The first tap or double tap of a microphone opens one bottom sheet with an illustration, what the two taps do, and what turns speech into text: **This iPhone** (Apple speech, built in) or the connected computer, shown only when speech is set up there. This iPhone is chosen when it has the language. It says beforehand that iOS will ask for the microphone and speech recognition.
- **Start talking** downloads the phone's language when it is missing (iOS 26), with progress in the row, then closes and goes on in the mode that was tapped for. **Not now** and swiping away start nothing. Either way it never shows again. People who had seen the earlier video get the sheet once; the video stays in Settings.
- Chats that run on the phone show no computer row: their audio never leaves it.

## Talk in the message box

`[implemented 2026-12-23 on the iPhone; unit tested, scripted in the simulator; no real microphone, so echo from the loudspeaker is unchecked]`

The first version read like a wall of text, and nobody could cut in. This one shows the conversation going back and forth, and always listens.

- A double tap starts at once, with no screen in between. The message box becomes a bar: Nekko's face, whose turn it is (**Your turn** in the accent colour, **Nekko is thinking** and **Nekko is speaking** in Nekko's), a wave, **Translate**, **Pause** and **End**. The chat stays readable and holds both turns.
- **Both sides show as they are said.** The person's words appear above the bar as the message they will become. While a reply is read, the bar shows it a line or two at a time, the words said darker than those to come; the chat holds the whole reply. While translating, the person's words appear only once they are written down: the live recognizer hears one language and would show the other wrongly.
- **The microphone stays on through Nekko's turn, and talking over a reply stops it.** There is no button for that. Only recognized words stop a reply, not a noise, and not Nekko's own last words heard back. What was said becomes the next message. Said while the agent still works, it is added to the chat as a follow-up and the work goes on.
- **The message box glows for as long as the microphone is on**, in the tone of the turn. No glow means the microphone is off.
- **Pause** turns the microphone off and holds the reply where it was; **Keep talking** goes on from there.
- In New chat a double tap makes the chat with the chosen model, folder and mode, opens it and talks there. What was typed stays the draft.
- It listens, sends, speaks and listens again until **End**. Silence never ends it. The screen stays awake.
- Locking, leaving the app, a call, another computer or a lost connection stops it; the bar then says so and offers **Talk again**.
- An approval or question is answered by touch only. The bar says **Waiting for you**, what is said meanwhile goes nowhere, and the conversation goes on once it is answered.
- Not built: naming the language on each message. What Android does differently is under [Android](#android).

## Commands you add

`[implemented 2026-12-23 on the desktop app and the iPhone, unit tested; on the iPhone also run in the simulator with a made-up recording; and on Android (below)]`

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

## Android

`[implemented 2026-12-23; the grammar, runner, vocabulary, recognizer request, first-use logic and Talk loop are unit tested and lint is clean; the screens were captured on an emulator with scripted words; no real microphone and no real device]`

- **Words.** Settings > Dictation > Words lists the user's words with "Also heard as", and the names picked up (`voice:words`) with Keep and Ignore. Edits go to the computer first (`voice.words`, `voice.ignoredWords`) and are mirrored in a local copy that a phone used alone keeps. While paired and offline an edit is refused with a message. The phone's recognizer gets the words as `EXTRA_BIASING_STRINGS` (Android 13+, at most 100, Nekko first), and its transcript is corrected by a Kotlin port of the computer's `fix` that passes `packages/shared/fixtures/voice-words.json`. The computer's transcripts are already corrected there.
- **Commands.** The grammar and runner take "add a new command for this", "translate X to Y" and "stop translating" (the shared fixture cases now run on Android too) and the user's own phrases. Same flow as the desktop: ask, confirm ("Nekko, yes" or tap Save), save. Saved text is typed as written. Settings > Dictation > Your commands lists, adds and removes them.
- **First-use sheet.** The first tap on the mic shows a sheet with an illustration and the engine rows: "This phone, Built in. The audio may go to Google." and, only when speech is set up on the computer, "<Computer>, Whisper, ready". When the phone's language model is missing the sheet says it downloads first (Android 14+, the app asks the recognizer; on Android 13 the phone fetches it itself). **Start talking** is the only thing that asks for the microphone. **Not now** also counts as seen. After that a tap dictates and a double tap talks, with no sheet.
- **Talk.** The same bar as the iPhone's: Nekko's face, whose turn it is, a wave, Translate, Pause and End, the person's words above it as they say them, the reply a line or two at a time, and a glow for as long as the microphone is on. Both turns land in the chat transcript. A finished turn with nothing to say aloud listens again. Lock, leaving the screen or an audio interruption stops listening and playback. Silence does not end Talk. An approval or question is answered by a tap: the bar says so, the microphone closes meanwhile, and Talk goes on after it.
- **Talking over a reply** works on Android 13 and later where the phone has echo cancellation and its recognizer accepts the app's own audio (`EchoFreeMic`, `EXTRA_AUDIO_SOURCE`). A recognizer that refuses or never reads it is noticed, and from then on, as on older phones, the microphone closes while a reply is read: no glow, and no hint to interrupt. Pause always works. Words said while the agent works are sent after its reply, not queued as on the iPhone, because a voice turn is never a queued prompt here. The phase, words and level live in `ChatViewModel.talk`, readable from outside the bar.
- **Translation.** The Translate chip picks two languages and sets the chat's `interpret` through `session:setOptions`; the chat shows **English ⇄ Japanese · Stop** above the box, also after Talk ends. The phone hears either language (language detection on Android 14+; otherwise the first language, and the computer is given the pair for `voice:transcribe`). Each reply is spoken in the language it is written in.

- **New chat.** A tap dictates into New chat's box as before, and a double tap makes the chat with the chosen model, folder and mode, opens it, and starts Talk in that chat's own bar, so both turns are in its transcript. Text typed in New chat stays in its draft. The first-use sheet comes before New chat's first tap and first double tap too. The request to start Talk in the new chat is held for ten seconds and dropped when the app goes to the background or locks.
- **First use.** A first tap waits out a double tap before it opens the sheet, so a double tap opens the sheet for Talk, not dictation, and **Start talking** then goes straight into Talk.

**Deviations and gaps, on purpose.** Phone-only chats have no microphone on Android today, so they have no voice, no Talk and no translation (the framing of `nekko_js::interpret::framed` is not ported). The confirmation of a translate command is spoken, not added to the transcript. A permission grant now starts the pending action at once instead of asking for a second tap. The other v2 behaviours (live words, brightening reply, send now, cut in, pause) are not built.

**Checked on an emulator (Android 16, headless, synthetic computer, no real microphone).** The real chat screen, light and dark: a double tap on the mic opens the first-use sheet, Start talking opens the Talk bar and the phone's recognizer starts listening, then scripted turns draw Thinking and Speaking, the Translate sheet, the chip with the pair, and Settings > Dictation. Before and after captures of the chat, the old conversation sheet and Settings > Dictation were taken from `origin/main` and from this branch. Not checked: real speech, language detection, a model download, spoken replies, a real device, New chat's double tap on screen (unit tested only).
