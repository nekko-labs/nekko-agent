---
title: "Chat modes and Configurations: Chat, Photo, Video and Voice in one composer"
area: chat
---

# Chat modes and Configurations: Chat, Photo, Video and Voice in one composer

`[first slice implemented 2026-12-18 (#5254); Narrate on the computer's own voices implemented 2026-12-18; the inline Configurations panel for Voice, Photo and Video implemented 2026-12-18; Voice is experimental. Design: nekko-brain nekko-designs/voice-and-one-chat-modes-design-v3.html (v2 for the first slice)]`

**User intent.** Philip (2026-12-18): Nekko Agent should support voice work: voice-overs for videos and for text or Markdown files, editing audio, and converting one voice to another. Voice should be a kind of model, like Pictures and Video. Chat, photo, video, voice and other modes should consolidate into one chat experience, and a mode's extra options should show only when they are relevant. Keep the composer's original layout: the mode takes the model's place in the bar, the model moves down right after the old Mode chip, and Mode is renamed **Configurations**, a panel whose content changes with the chat's mode. Chat's Configurations panel stays as the Mode panel was.

**Related.** [Photo and Video models](../models/photo-and-video-models.md), [Media tools for chat agents](../agents/media-tools-for-chat-agents.md), [System models: dictation](../models/system-speech-models.md), [Composer chrome](chat-chrome-and-composer-refinement.md), [design system](../../docs/design-system.md).

## What a person sees `[implemented 2026-12-18; unit-tested; not yet captured in the running app]`

- **The bar** holds +, the chat's **mode**, the microphone and Send. The mode is a chip with its icon and name (Chat, Photo, Video, and Voice when turned on). It opens a menu of the modes, each with one line about what it makes. Choosing one changes the open chat's mode; nothing else moves. A board's shared composer, which has no model, has no mode either.
- **The row under the bar** keeps its order: Run on, the folder, **Configurations**, then the model with its effort, and the context meter on the right under Send. In Photo and Voice, which run on this computer and keep no folder, the row is just the Configurations chip. In Video the row keeps Run on, the folder and the chat's own model (its agent still talks), with the Configurations chip in place of the Mode chip. Photo and Voice show no model or voice chip there: the persona lives in the panel.
- **Configurations in Chat** is the old Mode chip, renamed, and still a popover: saved configurations on the left (New configuration, Name this configuration), and where models run, approach, tools, memory, guidance and Incognito on the right. Settings > What shows still decides whether the chip shows (listed as Configurations, hidden by default). Nothing unfolds in Chat.
- **Configurations in Voice, Photo and Video is a panel inside the message box**, above the draft (not a popover). `[implemented 2026-12-18]`
  - **One height.** Every mode and task uses the same height, the design-system variable `--config-panel-height` (224px). Switching the task never moves the composer. Rows past it scroll inside with a soft fade at the bottom. The footer says "Applies to this chat".
  - **Opening and folding.** Choosing Voice, Photo or Video from the mode menu opens the panel. Choosing Chat does not. The state is kept per chat (`Session.configurationsOpen`), so opening an existing chat shows it as it was left; a chat that never chose is open. Esc inside the panel folds it, and under 520px of window height a chat starts folded.
  - **The chip** in the row under the bar toggles the panel (its caret flips). Folded, it summarises: Voice "voice · task" (Samantha · Narrate), Photo and Video "model · shape" (FLUX.2 klein 4B · 16:9).
  - **The persona is the first row** of the body: avatar, name, one line, a caret, and a list on click. In Voice it is the voice (the computer's voices and System default; Narrate and Voice over only). In Photo it is the image model, in Video the video-capable model.
  - **Voice:** a task row (Narrate, Voice over, Edit, Convert, Transcribe), the voice, then only that task's settings in two columns (below). A task that cannot run yet says so in the panel's footer and keeps Send off.
  - **Photo:** the task (Create, or Edit when a photo is in the box, chosen for you), the model, Shape as a row of real-proportion buttons (the five shapes, kept custom size shown too), and Advanced (steps, prompt guidance, seed) as a row that expands inside the panel. With no image model the panel shows a setup card with the Model Server path, and Send stays off.
  - **Video:** From words, or From a photo when a photo is in the box (chosen for you), the video model and Shape. It adds no settings the app does not already store (`imageParams`).
  - **Voice settings by task.** Narrate: speed, style, file type, skip code blocks, pause at headings. Voice over: script (write it, my words, translate), original sound (lower, mute, keep), subtitles, speed, style. Edit: remove noise (with light, medium or strong), cut low rumble, remove ums (shown as coming with Transcribe), shorten pauses (with the longest pause kept: 0.5, 1 or 2 s), loudness, file type; a strength or pause row is drawn only while its step is on. Convert: keep my pitch, file type. Transcribe: name the speakers, how many (Auto or 2 to 6, shown while speakers are named), timestamps, language (Detect or one of 15), save as (Text and SRT, Text, SRT). Nothing from another task is drawn. Style is kept for a downloaded voice; the computer's voices read every style the same.
- **Attachments suggest the task:** attaching a video to a voice chat turns the task to Voice over, a recording to Edit. A document keeps the task. Opening a chat never changes it, and the person can pick another task after.
- **Voice is experimental** (Settings > Developer > Experimental > Voice mode). A chat already in Voice keeps showing it in the menu if the switch is turned off.
- **Narrate reads aloud** `[implemented 2026-12-18; daemon-tested with macOS say]`. Send reads the typed text, or, with nothing typed, the attached text and Markdown files (`.md`, `.markdown`, `.mdx`, `.txt`, `.text`, `.rst`), joined in order. The script lands as the person's message and the reply is the recording: a player, **Save** (downloads the file), one quiet line of what it was read with (voice, speed, file type, and the file type asked for when the computer's voices cannot write it), and **Script · N parts** folded under it, each part with its heading. Markdown is read as prose: headings start a new part (with a short pause) when Pause at headings is on, code blocks are left out when Skip code blocks is on, and links, pictures, emphasis, list bullets and table bars are read as their words. While it reads, the turn shows "Reading aloud…" and Stop ends it ("Stopped before the narration finished."). A script over 40,000 characters, or one with nothing left to read, is refused before anything is saved.
- **The other tasks cannot run yet** (Narrate, Edit and Transcribe can). With Voice over or Convert chosen, one faint line under the message box and in the panel says the task needs a voice model this build does not have yet and that its settings are kept; Send stays off, and Enter says the same in a toast.

## Data

- `Session.chatType` gains `'voice'`; absent still means Chat (`multimodal`). The mode is stored per chat: changing it on a chat with replies keeps the replies.
- `Session.voiceParams` (`Partial<VoiceChatParams>`, `packages/shared/src/chat.ts`) holds the voice configuration; `DEFAULT_VOICE_CHAT_PARAMS` fills what is missing. nekko-store accepts and forks it like `imageParams`. Phones cannot set either yet.
- `Session.configurationsOpen` (`boolean`, absent means open unless the window is short) is whether the Configurations panel is unfolded. nekko-store accepts it through `setSessionOptions` and carries it into forks, like `voiceParams`.
- Photo and Video keep their model and shape in `imageParams` (`modelId`, `width`, `height`). Video's model and shape are saved on the chat; the clip tool still picks the first ready video model unless the agent names one.
- `ExperimentalFlags.voice` turns Voice on.
- A narration reply carries `audio` (`MessageAudio[]`: a data URL, its type and file name) and `spoken` (`SpokenMeta`: task, engine, voice, speed, the file type written and the one asked for, the script by part, and the time it took), saved in the chat like a generated picture.

## How narration runs `[implemented 2026-12-18]`

- `chat:narrate({ sessionId, script, params })` (nekkod `voice_turns.rs`) checks the chat is a voice chat and not a sandbox chat, splits the script into parts, saves the person's message, reads the parts to a file with the computer's voice, and saves the reply. It holds the chat through the image turns' running list, so Stop, the activity counts and Clear history treat it like an image turn. `voice:systemVoices` lists the voices.
- The computer's voices: macOS `say` (M4A, or WAV when asked; an MP3 asked for is written as M4A), Windows SAPI through PowerShell (WAV; settings reach it as environment variables, never in the script text), Linux `espeak-ng` (WAV). A machine without one gets a reply saying it has no system voice. Speed maps to words per minute (175 at 1×) or SAPI's rate.
- A downloaded voice (Kokoro on sherpa-onnx) replaces the voice step only: the turn, the reply and the player stay.

## Kokoro voices `[implemented 2026-12-18; daemon-tested end to end with the real pack on macOS]`

- **What a person sees.** Narrate's settings offer **Kokoro voices** (26 natural US and UK English voices, 165 MB, Apache-2.0) with **Get them** and its progress, until they are installed. Then the voice list starts with the Kokoro voices (Heart, Emma, George…, each with its feel), followed by the computer's own voices. With no voice chosen, a narration uses Heart when Kokoro is installed and the computer's default voice otherwise. Choosing a Kokoro voice that is not installed is refused with a line saying how to get it.
- **While it reads**, the turn says "Reading part 2 of 6…". The reply's settings line names the voice ("Emma (Kokoro)"), and each part in the folded script shows where it starts in the recording; clicking that time plays from there.
- **Files.** MP3 and M4A come from ffmpeg when there is one (see ffmpeg below). Without it, on macOS an M4A or MP3 asked for becomes M4A through the system's `afconvert`, elsewhere WAV, and the settings line says where to set ffmpeg up.
- **Languages.** The model carries more languages, but only English (US and UK) is offered: without their lexicons, other languages read poorly (Japanese produced noise in testing). Each joins once tested.
- **Settings > Voice downloads** lists every voice download with its size, licence, version and notice, with Get it, Cancel while downloading, and Remove.

### How it runs

- `voice_packs.rs`: pinned packs installed into `<machine>/voice-packs/<pack>` (a machine-level folder, counted with downloads in Storage). Each file is a fixed URL with its size and sha256, streamed to disk, checked, and unpacked with the system `tar`; the pack counts as installed only when its `pack.json` records the version this build pins. Channels: `voice:packs`, `voice:packInstall`, `voice:packCancel`, `voice:packRemove`.
- The `kokoro` pack is sherpa-onnx v2.0.4 (shared build per platform: macOS arm64, Windows x64 MT, Linux x64 and arm64) and `kokoro-int8-multi-lang-v1_0`. There is no Intel Mac build.
- A turn reads each part in pieces of at most 400 characters, split after sentences, by running `sherpa-onnx-offline-tts` with the voice's speaker id, its lexicon (US or UK) and a length scale of 1 / speed. The pieces join into one recording with 0.25 s between pieces and 0.7 s between parts; the part starts are recorded on the reply (`SpokenMeta.parts[].start`).
- `voice:systemVoices` now answers `{ engine, kokoro, voices }`, each voice with its `engine`.

## Edit `[implemented 2026-12-18; daemon-tested with the LGPL ffmpeg on macOS; filler words wait on Transcribe]`

**User intent.** Attach a recording (audio or video) in a Voice chat with the Edit task, send, and get it back cleaned up, with a line saying what changed.

- **Steps**, one ffmpeg pass each in this order: cuts (audio files only), a high-pass at 80 Hz (Cut low rumble), noise reduction (`afftdn`, light 8 dB, medium 14 dB, strong 22 dB), shorter pauses (`silenceremove`: a silence longer than the chosen length, 0.5 to 5 s, default 1 s, is cut down to about that, below -45 dB), then loudness (`loudnorm`, -16 LUFS for Podcast, -14 for Video, true peak -1.5, measured in a first pass and applied linearly in the second, so the sound is not pumped).
- **Audio in, audio out** in the asked file type (MP3, M4A or WAV; the settings line says when the build could not write the one asked for). **Video in, video out**: the picture is copied untouched (`-c:v copy`), the first sound track is replaced with AAC, in the input's own MP4 or MOV container or Matroska for anything else. Cutting parts out of a video needs the picture re-encoded and is refused for now.
- **The reply** is the edited file (a video player for video), the steps that ran, and one line: length before and after, loudness before and after (the measured LUFS of the original and of the result), file type. The original is the file attached; it is not changed.
- **Filler words ("um", "uh")** need word times from a transcript. The mechanism is built: `chat:editRecording` takes `cuts: [[start, end], ...]` (seconds, sorted and merged by the daemon) and drops them with `aselect`. Wiring it to Transcribe's word timestamps is not done; the panel's row says it comes with Transcribe.
- **Guards.** The recording must be attached to the chat (the engine reads no other path), at most 2 GB and 6 hours; an edited file over 96 MB is refused because a chat keeps it with its messages. Only filters the LGPL builds ship are used; the build's `-filters` is checked first and a missing one is named with a pointer to Settings > Voice downloads. With no ffmpeg, Edit says so and points at Settings > Voice downloads; with nothing attached it says to attach a recording.
- **Progress and Stop.** The reply status reads "Measuring 1:10 of 4:00…" then "Cleaning up 1:10 of 4:00…" (from `-progress pipe:1`). Stop kills ffmpeg (the child is killed when dropped) and the reply says it stopped.
- **Channel.** `chat:editRecording({ sessionId, path, prompt?, params, cuts? })` in nekkod `voice_edit.rs`, holding the chat like Narrate. The reply carries `audio` and an `edited` block (`EditedMeta`).

## ffmpeg `[implemented 2026-12-18; MP3 daemon-tested with the LGPL build on macOS; macOS download pinned to release ffmpeg-lgpl-macos-8.1.4]`

Voice uses ffmpeg for MP3 and M4A files now, and for edits, voice overs and subtitles as they land. Nekko Agent runs it as a **separate program and never links it**, so the app stays MIT.

- **Which ffmpeg.** In order: the path chosen in **Settings > Voice downloads** (any build, GPL ones with x264 included); an ffmpeg already on the computer (the PATH, then `/opt/homebrew/bin`, `/usr/local/bin`, `/opt/local/bin` on macOS, since an app opened from the Dock has a short PATH); else the **ffmpeg (LGPL)** download. Nobody has to install ffmpeg by hand.
- **The download** is an LGPL-only build, pinned by size and sha256 and checked before use like the other voice downloads: BtbN's `lgpl` builds of ffmpeg 8.1.4 for Windows x64, Linux x64 and arm64, and our own macOS arm64 build (`scripts/ffmpeg/build-macos-lgpl.sh`, published by the manually dispatched `ffmpeg-lgpl-macos` workflow with its sources, build script and checksums, which covers the LGPL source offer). The package carries ffmpeg's licence and notice, shown in Settings.
- **Encoders.** MP3 through LAME (`libmp3lame`); M4A through AudioToolbox's AAC (`aac_at`) where the build has it, else ffmpeg's own `aac`. Video will prefer the hardware H.264 encoder (VideoToolbox, Media Foundation, NVENC, Quick Sync, AMF), then x264 in a user's own GPL build, then OpenH264.
- **Settings > Voice downloads** shows which ffmpeg is in use and where it came from, a field and **Choose…** for one of the user's own, and **Clear**. The path cannot be set from a phone.
- If ffmpeg fails, the narration falls back to what the computer can write and says so on the reply.

## Transcribe `[implemented 2026-12-18; daemon-tested end to end with the real models and ffmpeg on macOS]`

A recording or a video becomes a transcript, on this computer.

- **Use.** In a Voice chat choose **Transcribe** (it is never suggested; attaching a recording suggests Edit), attach a recording or a video, and Send. The first recording attached is read. Words typed in the box are not a request Transcribe can act on yet; a toast says so and the transcript is made anyway. A missing attachment is refused with a toast before anything is saved.
- **Reply.** The turn shows "Transcribing 2:30 of 12:00…", then "Finding who is speaking… 40%" when speakers are named; Stop ends it. The reply is the transcript, one paragraph per speaker turn with its time and speaker (`00:01:05 Speaker 2 ...`), a quiet line (file, length, speakers, language), **Save TXT**, **Save SRT** (as chosen in Save as) and Copy. The message's text is the TXT, so Copy and search work on it. The structured segments (`start`, `end`, `text`, `speaker`) and paragraphs are kept on the message as `transcript` for Voice over and Edit to build on. Speakers are Speaker 1, 2, ... in the order they first speak. With timestamps off the TXT has none; the SRT always has them.
- **How it runs.** The `transcribe` voice pack (about 276 MB on macOS, offered by a setup card in the panel, also in Settings > Voice downloads) holds the sherpa-onnx runtime and four models, pinned by size and sha256: Whisper base (MIT, multilingual, int8), Silero VAD (MIT), pyannote segmentation 3.0 (MIT) and the WeSpeaker CAM++ VoxCeleb embedding (see Licences). The daemon decodes the input to 16 kHz mono WAV (a WAV in the daemon; anything else through ffmpeg, or macOS's afconvert for audio when there is none; a video needs ffmpeg), cuts it into speech with VAD and reads each stretch with Whisper (`sherpa-onnx-vad-with-offline-asr`), then, when asked, runs `sherpa-onnx-offline-speaker-diarization` (a clustering threshold of 0.8 for Auto, `num-clusters` for 2 to 6). A stretch that two speakers share is split at a sentence end in proportion to the time each held; runs under 1.5 s fold into their neighbour. Paragraphs join one speaker's stretches less than 3 s apart.
- **Refusals before anything is saved:** no models yet ("Get them in this chat's Configurations or in Settings > Voice downloads"), a file this computer cannot read without ffmpeg (names Settings > Voice downloads), not a voice chat, a sandbox chat.
- **Licences.** sherpa-onnx Apache-2.0, Whisper MIT, Silero VAD MIT, pyannote segmentation 3.0 MIT. The WeSpeaker CAM++ VoxCeleb model is CC BY 4.0 by WeSpeaker's notes (models follow the VoxCeleb dataset) and Apache-2.0 on its Hugging Face card; both are permissive, we follow the attribution reading (pack notice, ASSETS.md, `vendor/model-licenses`).
- **Phones** cannot transcribe, install or remove the pack: `chat:transcribe` and the pack channels are not in the phone allowlist (a path on the computer is not something a phone may name).
- **Unfinished:** renaming speakers, word-level timestamps, asking the chat model about the transcript (the typed request), recording from the microphone as the input, an Intel Mac runtime, a larger Whisper for accuracy, and sharing the runtime with the Kokoro pack (it is downloaded twice, 32 MB).

## Not in this slice `[proposed; see the design]`

1. **Modes per turn.** Each turn records the mode and settings it ran with, so the transcript shows a narration, then a picture, then a conversation; today the chat has one mode at a time.
2. **More from the voice engine:** styles that change the reading (Kokoro has no style control; Style is kept for an engine that has one), languages beyond English, and Redo per part with versions. Kokoro and the computer's voices already narrate.
3. **Models: the Voice tab** with Speak, Listen, Convert and Clean, and the voice model chip in the composer (the model chip is absent in Voice until then).
4. **Settings used on each result**, as quiet chips that redo only what they change.
5. **Pinning Configurations beside the chat** for long voice-over and edit sessions, and the audio editor.
6. **Save as configuration** in the panel's footer: saved configurations for Photo, Video and Voice (Chat already has them). The footer has only "Applies to this chat" for now.
7. Online voices on the user's key, with price and consent first; making a voice from a sample, with a required permission choice.
8. Phones: the mode on the mode line, and Configurations as a sheet.

## Acceptance criteria

1. Every desktop composer surface with a model shows the mode in the bar and the model in the row under it, after Configurations; nothing else changes place, and the composer's height does not change when the mode does (`cleanStart.test.tsx`).
2. Chat's Configurations panel has the same content and behaviour as the Mode panel had; only its words change (`ModePanel.test.tsx`).
3. Photo's panel holds the model as its first row, then Shape and an Advanced row, with no separate chips for them; the task follows whether a photo is in the box (`ImageModeControls.test.tsx`).
4. Voice appears only with its experimental switch on, shows only the chosen task's settings, and never sends a prompt to a chat model (`ChatModes.test.tsx`).
6. Narrate reads Markdown as parts without code or marks, refuses bad requests without saving, and replies with a playable recording and its script by part (`voice_turns.rs` unit tests, `crates/nekkod/tests/daemon/narrate.rs`, `MessageBubble.test.tsx`).
7. Voice, Photo and Video open their panel when chosen and Chat does not; the panel is the same height for every task (`cleanStart.test.tsx`, `ChatModes.test.tsx`, the chat-modes sandbox's height check); the open state is saved per chat (`crates/nekko-store`).
8. Transcribe turns a recording into timed, speaker-labelled paragraphs with TXT and SRT, refuses what it cannot read before saving, and pins its models (`voice_transcribe.rs` unit tests, `crates/nekkod/tests/daemon/transcribe.rs`, `MessageBubble.test.tsx`, `ChatModes.test.tsx`).
5. The mode menu is never a listbox, so nothing that looks for the model picker by its listbox finds the mode instead.
