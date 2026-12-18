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
- Still not allowed from a phone: `voice:voiceMake`, `voice:voiceRename`, `voice:voiceDelete`, `voice:convertVoices`, `voice:pack*`, `chat:narrate`, `chat:voiceOver`, `chat:convert`, `chat:transcribe`, `chat:narrateRedo`, `chat:narrateVersion`, and anything that installs or runs ffmpeg or make.

Parameters are checked on both ends: `params.task` must equal `task`; speed 0.5 to 2, longest pause 0.25 to 5 seconds, speaker count 0 or 2 to 6, language `auto` or a language code; a voice id is at most 100 characters, with no slash, backslash, control character or leading dash, and is not `.` or `..`.

## Signing carries no fractions

A signed request's canonical JSON rejects non-integers, so a signed request cannot hold a speed of 1.25. The turn therefore never carries settings that need a fraction. The phone saves the configuration with `session:setOptions` (an unsigned change of the chat, `voiceParams`), and the computer merges the chat's saved `voiceParams` with the request's `params` and forces `task` from the request.

## Attachments

The phone uploads a recording or video with the existing `attachment:upload` (3 MiB pieces, 50 MB in all), which attaches it to the chat. The daemon takes the newest attached path that sits under that chat's own attachments folder (no `..`) and checks it is in the session's attached paths before running the turn. A phone never names a path.

## Results

`voice:resultFetch` serves the audio, transcript and voice-over data from the reply, and a saved file only for the path recorded in `voiceOver.path` or `spoken.convert.path`, with a media extension and at most 200 MB. A reply sent to a phone drops those paths and the audio bytes (it carries a byte count and `saved: true`); the phone fetches the file when asked.

## Android (built)

- **+ menu and New chat:** a Voice row (and a Voice card with a Start button) that checks the computer has Voice turned on.
- **Settings sheet:** opens by itself when a Voice chat has no configuration, and from a chip on the bar. Task chips, the persona row (a drop-down of the computer's voices), and the settings of the task (speed, format, pauses, speakers, language). It saves when closed if the chat is new or anything changed.
- **Composer:** the attach button picks audio and video files (several at a time); Send runs the chosen task.
- **Reply:** a card with a player (audio) or video view, Save (system file picker), the narration parts folded with "Starts at" times, and the transcript.
- **Evidence:** `VoiceChatEvidenceTest` (instrumented, fake relay) captures the new chat, the sheet for each task, and the reply with its parts; unit tests `VoiceChatTest` (protocol) and `VoiceChatControllerTest`.

## Unfinished

- **iPhone:** not built (#5310). It needs the three channels in `Wire.swift`, the Voice row, the settings sheet, the reply card with player and save, and upload of recordings, built from this document.
- Photo and Video panels on phones.
- Reusing an earlier upload without attaching it again (the daemon takes the newest).
- Narration redo and version switching from a phone.
- Narrating an attached text file.
- Saved Configurations on a phone.
- Verification on a physical phone.
