---
title: "Chat modes and Configurations: Chat, Photo, Video and Voice in one composer"
area: chat
---

# Chat modes and Configurations: Chat, Photo, Video and Voice in one composer

`[first slice implemented 2026-12-18 (#5254); Narrate on the computer's own voices implemented 2026-12-18; Voice is experimental. Design: nekko-brain nekko-designs/voice-and-one-chat-modes-design-v2.html]`

**User intent.** Philip (2026-12-18): Nekko Agent should support voice work: voice-overs for videos and for text or Markdown files, editing audio, and converting one voice to another. Voice should be a kind of model, like Pictures and Video. Chat, photo, video, voice and other modes should consolidate into one chat experience, and a mode's extra options should show only when they are relevant. Keep the composer's original layout: the mode takes the model's place in the bar, the model moves down right after the old Mode chip, and Mode is renamed **Configurations**, a panel whose content changes with the chat's mode. Chat's Configurations panel stays as the Mode panel was.

**Related.** [Photo and Video models](../models/photo-and-video-models.md), [Media tools for chat agents](../agents/media-tools-for-chat-agents.md), [System models: dictation](../models/system-speech-models.md), [Composer chrome](chat-chrome-and-composer-refinement.md), [design system](../../docs/design-system.md).

## What a person sees `[implemented 2026-12-18; unit-tested; not yet captured in the running app]`

- **The bar** holds +, the chat's **mode**, the microphone and Send. The mode is a chip with its icon and name (Chat, Photo, Video, and Voice when turned on). It opens a menu of the modes, each with one line about what it makes. Choosing one changes the open chat's mode; nothing else moves. A board's shared composer, which has no model, has no mode either.
- **The row under the bar** keeps its order and gains the model at its end: Run on, the folder, **Configurations**, then the model with its effort, and the context meter on the right under Send. In Photo and Voice, which run on this computer and keep no folder, the row is Configurations and the model.
- **Configurations** is the old Mode chip, renamed. The chip shows the configuration's value (Default, Square, Narrate); "Configurations" is its label for screen readers and its title. Its panel depends on the mode:
  - **Chat and Video:** the Mode panel as it was: saved configurations on the left (New configuration, Name this configuration), and where models run, approach, tools, memory, guidance and Incognito on the right. Settings > What shows still decides whether the chip shows (now listed as Configurations, hidden by default).
  - **Photo:** the picture's Shape (as before, named for where it goes), and under it Advanced (steps, prompt guidance, seed). Shape and Advanced are no longer chips of their own, and Photo's row no longer sits above the message.
  - **Voice:** the task first (Narrate, Voice over, Edit, Convert, Transcribe), then only that task's settings. Narrate: voice (the computer's voices, listed the first time the panel opens, or System default), speed, style, file type, skip code blocks, pause at headings. Style is kept for a downloaded voice; the computer's voices read every style the same. Voice over: script (write it, my words, translate), original sound (lower, mute, keep), subtitles, speed, style. Edit: remove noise, remove ums, shorten pauses, loudness, file type. Convert: keep my pitch, file type. Transcribe: name the speakers, timestamps. Nothing from another task is drawn.
- **Attachments suggest the task:** attaching a video to a voice chat turns the task to Voice over, a recording to Edit. A document keeps the task. Opening a chat never changes it, and the person can pick another task after.
- **Voice is experimental** (Settings > Developer > Experimental > Voice mode). A chat already in Voice keeps showing it in the menu if the switch is turned off.
- **Narrate reads aloud** `[implemented 2026-12-18; daemon-tested with macOS say]`. Send reads the typed text, or, with nothing typed, the attached text and Markdown files (`.md`, `.markdown`, `.mdx`, `.txt`, `.text`, `.rst`), joined in order. The script lands as the person's message and the reply is the recording: a player, **Save** (downloads the file), one quiet line of what it was read with (voice, speed, file type, and the file type asked for when the computer's voices cannot write it), and **Script · N parts** folded under it, each part with its heading. Markdown is read as prose: headings start a new part (with a short pause) when Pause at headings is on, code blocks are left out when Skip code blocks is on, and links, pictures, emphasis, list bullets and table bars are read as their words. While it reads, the turn shows "Reading aloud…" and Stop ends it ("Stopped before the narration finished."). A script over 40,000 characters, or one with nothing left to read, is refused before anything is saved.
- **The other tasks cannot run yet.** With Voice over, Edit, Convert or Transcribe chosen, one faint line under the message box and in the panel says the task needs a voice model this build does not have yet and that its settings are kept; Send stays off, and Enter says the same in a toast.

## Data

- `Session.chatType` gains `'voice'`; absent still means Chat (`multimodal`). The mode is stored per chat: changing it on a chat with replies keeps the replies.
- `Session.voiceParams` (`Partial<VoiceChatParams>`, `packages/shared/src/chat.ts`) holds the voice configuration; `DEFAULT_VOICE_CHAT_PARAMS` fills what is missing. nekko-store accepts and forks it like `imageParams`. Phones cannot set either yet.
- `ExperimentalFlags.voice` turns Voice on.
- A narration reply carries `audio` (`MessageAudio[]`: a data URL, its type and file name) and `spoken` (`SpokenMeta`: task, engine, voice, speed, the file type written and the one asked for, the script by part, and the time it took), saved in the chat like a generated picture.

## How narration runs `[implemented 2026-12-18]`

- `chat:narrate({ sessionId, script, params })` (nekkod `voice_turns.rs`) checks the chat is a voice chat and not a sandbox chat, splits the script into parts, saves the person's message, reads the parts to a file with the computer's voice, and saves the reply. It holds the chat through the image turns' running list, so Stop, the activity counts and Clear history treat it like an image turn. `voice:systemVoices` lists the voices.
- The computer's voices: macOS `say` (M4A, or WAV when asked; an MP3 asked for is written as M4A), Windows SAPI through PowerShell (WAV; settings reach it as environment variables, never in the script text), Linux `espeak-ng` (WAV). A machine without one gets a reply saying it has no system voice. Speed maps to words per minute (175 at 1×) or SAPI's rate.
- A downloaded voice (Kokoro on sherpa-onnx) replaces the voice step only: the turn, the reply and the player stay.

## Kokoro voices `[implemented 2026-12-18; daemon-tested end to end with the real pack on macOS]`

- **What a person sees.** Narrate's settings offer **Kokoro voices** (26 natural US and UK English voices, 165 MB, Apache-2.0) with **Get them** and its progress, until they are installed. Then the voice list starts with the Kokoro voices (Heart, Emma, George…, each with its feel), followed by the computer's own voices. With no voice chosen, a narration uses Heart when Kokoro is installed and the computer's default voice otherwise. Choosing a Kokoro voice that is not installed is refused with a line saying how to get it.
- **While it reads**, the turn says "Reading part 2 of 6…". The reply's settings line names the voice ("Emma (Kokoro)"), and each part in the folded script shows where it starts in the recording; clicking that time plays from there.
- **Files.** Kokoro writes WAV; on macOS an M4A or MP3 asked for becomes M4A through the system's `afconvert`, elsewhere WAV, until ffmpeg is set up (the settings line says so).
- **Languages.** The model carries more languages, but only English (US and UK) is offered: without their lexicons, other languages read poorly (Japanese produced noise in testing). Each joins once tested.
- **Settings > Voice downloads** lists every voice download with its size, licence, version and notice, with Get it, Cancel while downloading, and Remove.

### How it runs

- `voice_packs.rs`: pinned packs installed into `<machine>/voice-packs/<pack>` (a machine-level folder, counted with downloads in Storage). Each file is a fixed URL with its size and sha256, streamed to disk, checked, and unpacked with the system `tar`; the pack counts as installed only when its `pack.json` records the version this build pins. Channels: `voice:packs`, `voice:packInstall`, `voice:packCancel`, `voice:packRemove`.
- The `kokoro` pack is sherpa-onnx v2.0.4 (shared build per platform: macOS arm64, Windows x64 MT, Linux x64 and arm64) and `kokoro-int8-multi-lang-v1_0`. There is no Intel Mac build.
- A turn reads each part in pieces of at most 400 characters, split after sentences, by running `sherpa-onnx-offline-tts` with the voice's speaker id, its lexicon (US or UK) and a length scale of 1 / speed. The pieces join into one recording with 0.25 s between pieces and 0.7 s between parts; the part starts are recorded on the reply (`SpokenMeta.parts[].start`).
- `voice:systemVoices` now answers `{ engine, kokoro, voices }`, each voice with its `engine`.

## Not in this slice `[proposed; see the design]`

1. **Modes per turn.** Each turn records the mode and settings it ran with, so the transcript shows a narration, then a picture, then a conversation; today the chat has one mode at a time.
2. **More from the voice engine:** styles that change the reading (Kokoro has no style control; Style is kept for an engine that has one), MP3 files (with ffmpeg), languages beyond English, and Redo per part with versions. Kokoro and the computer's voices already narrate.
3. **Models: the Voice tab** with Speak, Listen, Convert and Clean, and the voice model chip in the composer (the model chip is absent in Voice until then).
4. **Settings used on each result**, as quiet chips that redo only what they change.
5. **Pinning Configurations beside the chat** for long voice-over and edit sessions, and the audio editor.
6. Saved configurations for Photo and Voice (Chat already has them).
7. Online voices on the user's key, with price and consent first; making a voice from a sample, with a required permission choice.
8. Phones: the mode on the mode line, and Configurations as a sheet.

## Acceptance criteria

1. Every desktop composer surface with a model shows the mode in the bar and the model in the row under it, after Configurations; nothing else changes place, and the composer's height does not change when the mode does (`cleanStart.test.tsx`).
2. Chat's Configurations panel has the same content and behaviour as the Mode panel had; only its words change (`ModePanel.test.tsx`).
3. Photo shows Configurations (shape and Advanced) before its model, with no separate Shape or Advanced chip (`ImageModeControls.test.tsx`).
4. Voice appears only with its experimental switch on, shows only the chosen task's settings, and never sends a prompt to a chat model (`ChatModes.test.tsx`).
6. Narrate reads Markdown as parts without code or marks, refuses bad requests without saving, and replies with a playable recording and its script by part (`voice_turns.rs` unit tests, `crates/nekkod/tests/daemon/narrate.rs`, `MessageBubble.test.tsx`).
5. The mode menu is never a listbox, so nothing that looks for the model picker by its listbox finds the mode instead.
