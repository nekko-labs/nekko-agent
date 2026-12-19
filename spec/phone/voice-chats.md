---
title: "Voice chats on phones (#5310)"
area: phone
---

# Voice chats on phones (#5310)

A person using the Nekko phone app connected to their computer can run Voice mode: Narrate, Voice over, Edit, Convert and Transcribe all run on the computer. The phone shows and changes the voice configuration (the persona row is the voice), attaches a recording or video, and plays and saves what comes back.

## Channels and the gate

The TypeScript gate (`packages/shared/src/phone-access.ts`, `phone-access-voice.ts`) and the Rust gate (`crates/nekko-remote/src/phone.rs`, `phone_voice.rs`) decide the same way; `phone-access-voice.golden.test.ts` writes `crates/nekko-remote/tests/golden/phone-voice.json` and `tests/phone_voice.rs` replays it.

- `chat:voiceTurn({ sessionId, task, prompt?, params? })`: agent class (the Change switch, no proof), like `chat:send`. The request holds no path. Narrate needs a non-blank prompt (at most 40000 characters). The other tasks use the newest file the phone attached to that chat.
- `voice:phoneOptions()`: read. The voices (id, name, engine, locale), the made voices (id and name only) and which tasks are ready.
- `voice:resultFetch(sessionId, messageId, kind, index, offset)`: read. One file of a reply in 3 MiB pieces.
- `session:setOptions` accepts `voiceParams` and `chatType: "voice"`.
- `chat:voiceTurn` also takes an optional `attachment`: the bare file name of a file already attached to that chat (an earlier upload), never a path (see Attachments).
- `mediaConfigurations:apply(chatId, configId)`: agent class, no proof, like `session:setOptions` (see Saved configurations on phones).
- Redo and version channels, each Change class with a signed proof (see Redo and versions from a phone): `chat:narrateRedo`, `chat:narrateRedoAll`, `chat:narrateVersion`, `chat:voiceOverRedo`, `chat:voiceOverRedoAll`, `chat:voiceOverVersion`, and Ask me's fixes `chat:voiceOverFit` (see Languages and Runs long on phones).
- `session:setOptions` also accepts `configurationsOpen` (boolean): whether the Configurations panel is unfolded, kept per chat as on the computer.
- Still not allowed from a phone: `voice:voiceMake`, `voice:voiceRename`, `voice:voiceDelete`, `voice:convertVoices`, `voice:pack*`, `chat:narrate`, `chat:voiceOver`, `chat:convert`, `chat:transcribe`, `chat:editRecording`, and anything that installs or runs ffmpeg or make.

Parameters are checked on both ends: `params.task` must equal `task`; speed 0.5 to 2, longest pause 0.25 to 5 seconds, speaker count 0 or 2 to 6, `transcribeLanguage` and `voiceLanguage` `auto` or a language code, `runsLong` one of `ask`, `speed`, `trim`, `over`; a voice id is at most 100 characters, with no slash, backslash, control character or leading dash, and is not `.` or `..`.

## Signing carries no fractions

A signed request's canonical JSON rejects non-integers, so a signed request cannot hold a speed of 1.25. The turn therefore never carries settings that need a fraction. The phone saves the configuration with `session:setOptions` (an unsigned change of the chat, `voiceParams`), and the computer merges the chat's saved `voiceParams` with the request's `params` and forces `task` from the request.

## Attachments

The phone uploads a recording, a video or a text file with the existing `attachment:upload` (3 MiB pieces, 50 MB in all), which attaches it to the chat. The daemon takes the newest attached path that sits under that chat's own attachments folder (no `..`) and checks it is in the session's attached paths before running the turn. A phone never names a path.

**Reusing an earlier upload `[implemented 2026-12-19]`.** A request may carry `attachment`, the bare file name (at most 255 characters, no separator, control character or dot name) of a file already attached to that chat. The phone lists the choices from the file names of the chat's `attachedPaths` (the computer already sends them in `session:get`). The daemon finds the newest attached path in that chat's own attachments folder whose whole name matches, so a name that is not this chat's own upload (a file attached on the computer from elsewhere, another chat's file, a traversal) is refused with "That file is not attached to this chat." The computer then checks the file as it does for the newest.

**Narrating an attached text or Markdown file `[implemented 2026-12-19]`.** Narrate takes the typed words, or, with none, an `attachment` ending `.txt`, `.md`, `.markdown`, `.mdx`, `.text` or `.rst` (the types the computer reads for its own Narrate). The daemon reads that one file (at most 400 KB, and at most 40000 characters of words; longer or empty files are refused with a reason) and uses it as the script, as typed words would be. Typed words win over a named file. Narrate with an `attachment` of another type is refused.

## Results

`voice:resultFetch` serves the audio, transcript and voice-over data from the reply, and a saved file only for the path recorded in `voiceOver.path` or `spoken.convert.path`, with a media extension and at most 200 MB. A reply sent to a phone drops those paths and the audio bytes (it carries a byte count and `saved: true`); the phone fetches the file when asked.

## Saved configurations on phones `[implemented 2026-12-19]`

A phone lists and applies the computer's saved Voice, Photo and Video configurations. In an existing media chat, either phone app can save the chat's configuration under a name, star or unstar a saved configuration as the mode's default for new chats, and delete it. Renaming is not included. These actions are implemented; verification on physical phones is pending.

- **Read.** `settings:get` and `settings:update` results gain `mediaConfigurations` (`[{ id, name, mode, params }]`, mode `voice`, `photo` or `video`, at most 24 of each, a name cut to 40 characters, `params` narrowed to the keys that mode holds: the voice settings, Photo's model, shape, steps, guidance and seed, Video's model and shape) and `defaultMediaConfigurations` (`{ voice?, photo?, video? }`, an id still in the list). A computer that saved none leaves both out. A value may be a fraction (guidance 4.5): the phone only shows it.
- **Apply.** `mediaConfigurations:apply(chatId, configId)` (agent class, no proof, `phone-access-media.ts` and `phone_media.rs`, golden `phone-media.json`). The computer builds the chat's settings itself (`nekkod/src/media_configurations.rs`, the mirror of `configPatch`): Voice keeps the chat's own settings except its voice, which the configuration names or leaves at the default; Photo and Video merge their settings over the chat's, and Video leaves how the chat samples alone. It writes through `session:setOptions` (so it adds no permission, and a fraction a signed request could not carry still applies) and answers with the chat as `session:get` shows it. A configuration of another kind of chat, an unknown id, or a malformed request changes nothing.

- **Manage (#5374).** Three Change channels require signed proof: `mediaConfigurations:save(chatId, mode, name)`, `mediaConfigurations:setDefault(mode, configId | null)`, and `mediaConfigurations:delete(configId)`. Save snapshots only the computer's allowlisted parameters from a chat of that mode; the request carries no settings object. A star stores one saved id per mode, and deleting a starred configuration clears that star. These calls cannot edit the chat's settings, enable a model, or grant direct write access through `settings:update`. They return only the filtered saved list and its stars.

## Photo and Video panels on phones `[implemented 2026-12-19]`

Both phone apps already had Photo and Video modes (a new chat or the + menu's Mode row) and the computer already runs them: a Photo chat generates through `chat:generateImage` (image chats), a Video chat's agent makes clips with `generate_video`, which uses the chat's saved model and shape. So no new turn channel was needed. The phone gets the desktop's inline Configurations panel: a task row (Photo: Create, or Edit when a photo is in the box; Video: From words, or From a photo), the persona row (the model, a menu of `engine:models`; Video lists only models whose row says `video: true`, which the computer works out from the model's companion set), Shape as real-proportion buttons, Photo's Advanced (steps, guidance, seed) folded, and the footer with the saved list. It opens by itself when the chat is switched to Photo or Video and folds from a chip under the message box ("model · shape"); the state is kept per chat in `configurationsOpen`. `engine:models` rows gain `video: true` for clip models (the daemon adds the companion set's capabilities to image rows; the phone view passes only the flag).

## Redo and versions from a phone `[implemented 2026-12-19]`

Each narration part and each voice over line can be read again, and an earlier version made the active one, from a phone. The six channels (`chat:narrateRedo`, `chat:narrateRedoAll`, `chat:narrateVersion`, `chat:voiceOverRedo`, `chat:voiceOverRedoAll`, `chat:voiceOverVersion`) pass the same rules as a voice turn:

- Change class: a signed proof for every call, written to the device's activity list.
- One request object with only the fields its channel takes (`PHONE_VOICE_POLICY.redoChannels`): `sessionId`, `messageId`, the `part` or `line` (0 to 1999), `version` (1 to 999), `voiceId` (a voice id as for a turn, or `null` for the default voice; absent keeps the part's own) and `text` (the part's edited words, not blank, at most 8000 characters). For one or all parts or lines, optional `speedPercent` is a whole number (80, 90, 100, 110 or 125). The computer divides it by 100; leaving it out keeps each part or line at its existing speed. Version selection cannot change the speed. No path, no voice making, no download: the channels only use voices the computer already has and a video it already kept.
- The redo editor opens at full height on iPhone so its speed and earlier-takes help can wrap beneath the pickers. Android uses a speed picker with the keep choice and all five percentages.
- **Language and Runs long on Android** `[implemented 2026-12-20]`. The panel's Narrate gets **Language** (From the text, or one of the desktop's fifteen). Voice over gets **Language** (Same as the video, or From the text with My words) or, with Translate, **Translate to** (English until picked), **Video speaks** (Detect or a language; not drawn for My words) and **Runs long** (Ask me, Speed up, Trim, Let it run over). The voice list shows only the voices that speak the chosen language, with the desktop's note that Kokoro is English only; choosing a language the chosen voice does not speak clears the voice. A voice over reply lists the lines still running long and, when it was made on Ask me, offers Shorten, Speed up and Let it run over per line and for all, sent as the signed `chat:voiceOverFit({ sessionId, messageId, fix, lines? })` the same way as a redo (the phone re-reads the chat after). An older reply, or another Runs long, shows the list without buttons. The iPhone does not have these yet ([#5345](https://github.com/nekko-labs/nekko-agent/issues/5345)).
- A voice over redo reads the video from the path the reply kept (`voiceOver.sourcePath`); a phone never sees or names it. The computer's own checks still apply (the video must still be there and still attached).
- The answer is the updated reply as a phone reads a reply (`phoneVoiceMessage`): no recording data, no saved path, no `sourcePath`, and every part's and line's `versions` without their recordings (`src`). The phone fetches the new audio with `voice:resultFetch`.

## Languages and Runs long on phones (#5345) `[gate implemented 2026-12-20; the phone rows and fixes land in the follow-up PR]`

Both phone apps draw the computer's language and Runs long rows (see [Languages in Voice](../chat/chat-modes-and-configurations.md#languages-in-voice) and [Runs long](../chat/chat-modes-and-configurations.md#runs-long-in-voice-over)):

- **Narrate:** Language (From the text, or one of 15). **Voice over:** Language (Same as the video, or From the text for My words), shown as **Translate to** for Translate; **Video speaks** (Detect or one of 15, `transcribeLanguage`) unless the script is My words; and **Runs long** (Ask me, Speed up, Trim, Let it run over). They are saved with `session:setOptions` like the other rows.
- **The voice list follows the language**, as on the computer: Kokoro voices are English only, so another language lists the computer's own voices of that language with the same note, and picking a language the chosen voice does not speak clears the voice.
- **Ask me's fixes.** A voice over reply lists the lines that run long. When it was made with Ask me, each line and the whole list offer Shorten, Speed up and Let it run over, sent as `chat:voiceOverFit({ sessionId, messageId, fix, lines? })`: Change class, signed, with `fix` one of `trim`, `speed`, `over` and `lines` (optional) distinct line indexes 0 to 1999, at least one; absent means every listed line. The answer is the updated reply as a phone reads one, like a redo's. Older replies show the list without buttons.

## Android (built)

- **+ menu and New chat:** a Voice row (and a Voice card with a Start button) that checks the computer has Voice turned on.
- **Settings sheet:** opens by itself when a Voice chat has no configuration, and from a chip on the bar. Task chips, the persona row (a drop-down of the computer's voices), and the settings of the task (speed, format, pauses, speakers, language). It saves when closed if the chat is new or anything changed.
- **Composer:** the attach button picks audio and video files (several at a time); Send runs the chosen task.
- **Reply:** a card with a player (audio) or video view, Save (system file picker), the narration parts folded with "Starts at" times, and the transcript.
- **Evidence:** `VoiceChatEvidenceTest` (instrumented, fake relay) captures the new chat, the sheet for each task, and the reply with its parts; unit tests `VoiceChatTest` (protocol) and `VoiceChatControllerTest`.

## iPhone and iPad (built, #5322)

One app, `apps/ios`. The wire shapes are `VoiceChat.swift` (`VoiceChatParams`, `VoiceOptions`, `VoiceReply`, `VoiceResults`), the channels are in `Wire.swift` (`chat:voiceTurn` is a Change channel; the other two are reads), and a message's `voice`, a chat's `voiceParams` are read in `Session` and `ChatMessage`.

- **+ menu and New chat:** Voice is a row of the Mode menu (and of a chat's New chat menu). New chat shows what Voice does and Start; Start asks the computer for its voices (`voice:phoneOptions`), says so when Voice is off or the computer is too old, then makes the chat (`chatType: voice`, no model) and opens it. What was typed waits in that chat's message box.
- **Settings sheet:** opens by itself on a Voice chat with no saved configuration, and from the chip under the message box ("Heart · Narrate") or the chat's menu. Task chips, the persona row (a menu of the computer's voices: Narrate and Voice over take Kokoro and system voices, Convert takes Kokoro and made voices), and only that task's settings. Done saves with `session:setOptions` (fractions are fine there); a swipe down saves too.
- **Composer:** the + menu attaches audio and video (no photos, skills, repositories or saved prompts); a recording goes to the computer at once through the Files tray's `attachment:upload`. Send runs the chosen task with `chat:voiceTurn`, signed (Face ID or passcode); it is never queued as text and never sent offline. No mode, model, effort, context ring or dictation button on a Voice chat.
- **Reply:** a card with Play (audio) or a video player, Save (Files), the narration's parts folded with "Starts at" times, and the transcript. Files are fetched from the computer when asked, in 3 MiB pieces, into the app's temporary folder.
- **iPad:** the same views; no separate layout.
- **Evidence:** `VoiceChatEvidenceTests` (XCUITest, in-memory computer with a silent WAV) captures the new chat, the sheet for each task, the voice list, the narration reply and the transcript reply, in light and dark, on an iPhone 17 Pro and an iPad Pro 13-inch simulator, iOS 27.0. Unit tests: `VoiceChatTests` (wire shapes, refusals, the signed turn, pieces).

## Phone parity pass (both apps, 2026-12-19)

Both apps carry the same things, each in its platform's manners: Photo and Video panels (task row, model persona, Shape, folded Advanced, a "model · shape" chip, saved list in the footer); the Voice panel's saved list; Redo and the version switch on each narration part and voice over line, plus Redo all with one voice; a picker of files already attached to the chat; Narrate from an attached text or Markdown file; the reply card without the computer.

- **Calls.** `mediaConfigurations:apply` is called unsigned (agent class) on both apps; the redo channels and `chat:voiceTurn` are signed (Face ID or passcode, or the Android equivalent). A phone ignores the apply and redo replies' content and re-reads the chat, then fetches the new audio.
- **Uploads.** `attachment:upload` accepts any extension (a text file included). A second upload of the same name is stored as `name-2`, so a phone re-reads `attachedPaths` after uploading and names the file it finds.
- **iPhone offline copy.** A Voice reply (text, parts, versions, transcript, voice over lines and the file lists, without recordings) is kept in the chat's offline copy like Android's; reopened without the computer the card shows its words and says the audio needs the computer.
- **Against the design (v3, nekko-brain).** The panels follow its rules (opens on switching, persona first, folded chip, one fixed height, Chat unchanged). The design also draws settings the computer does not store yet, so no phone shows them either: Photo's Pictures count, Style and Edit's Strength; Video's Length, Motion, Sound and Loop; Voice's output-size row.

## Unfinished

- Voice replies in Live Activities, the Apple Watch and CarPlay.
- Verification on a physical phone.
