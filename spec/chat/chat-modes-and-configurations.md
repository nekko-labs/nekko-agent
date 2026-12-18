---
title: "Chat modes and Configurations: Chat, Photo, Video and Voice in one composer"
area: chat
---

# Chat modes and Configurations: Chat, Photo, Video and Voice in one composer

`[first slice implemented 2026-12-18, draft; Voice is experimental and cannot speak yet. Design: nekko-brain nekko-designs/voice-and-one-chat-modes-design-v2.html]`

**User intent.** Philip (2026-12-18): Nekko Agent should support voice work: voice-overs for videos and for text or Markdown files, editing audio, and converting one voice to another. Voice should be a kind of model, like Pictures and Video. Chat, photo, video, voice and other modes should consolidate into one chat experience, and a mode's extra options should show only when they are relevant. Keep the composer's original layout: the mode takes the model's place in the bar, the model moves down right after the old Mode chip, and Mode is renamed **Configurations**, a panel whose content changes with the chat's mode. Chat's Configurations panel stays as the Mode panel was.

**Related.** [Photo and Video models](../models/photo-and-video-models.md), [Media tools for chat agents](../agents/media-tools-for-chat-agents.md), [System models: dictation](../models/system-speech-models.md), [Composer chrome](chat-chrome-and-composer-refinement.md), [design system](../../docs/design-system.md).

## What a person sees `[implemented 2026-12-18; unit-tested; not yet captured in the running app]`

- **The bar** holds +, the chat's **mode**, the microphone and Send. The mode is a chip with its icon and name (Chat, Photo, Video, and Voice when turned on). It opens a menu of the modes, each with one line about what it makes. Choosing one changes the open chat's mode; nothing else moves. A board's shared composer, which has no model, has no mode either.
- **The row under the bar** keeps its order and gains the model at its end: Run on, the folder, **Configurations**, then the model with its effort, and the context meter on the right under Send. In Photo and Voice, which run on this computer and keep no folder, the row is Configurations and the model.
- **Configurations** is the old Mode chip, renamed. The chip shows the configuration's value (Default, Square, Narrate); "Configurations" is its label for screen readers and its title. Its panel depends on the mode:
  - **Chat and Video:** the Mode panel as it was: saved configurations on the left (New configuration, Name this configuration), and where models run, approach, tools, memory, guidance and Incognito on the right. Settings > What shows still decides whether the chip shows (now listed as Configurations, hidden by default).
  - **Photo:** the picture's Shape (as before, named for where it goes), and under it Advanced (steps, prompt guidance, seed). Shape and Advanced are no longer chips of their own, and Photo's row no longer sits above the message.
  - **Voice:** the task first (Narrate, Voice over, Edit, Convert, Transcribe), then only that task's settings. Narrate: speed, style, file type, skip code blocks, pause at headings. Voice over: script (write it, my words, translate), original sound (lower, mute, keep), subtitles, speed, style. Edit: remove noise, remove ums, shorten pauses, loudness, file type. Convert: keep my pitch, file type. Transcribe: name the speakers, timestamps. Nothing from another task is drawn.
- **Attachments suggest the task:** attaching a video to a voice chat turns the task to Voice over, a recording to Edit. A document keeps the task. Opening a chat never changes it, and the person can pick another task after.
- **Voice is experimental** (Settings > Developer > Experimental > Voice mode). With no voice engine yet, a voice chat shows one faint line, "Voice cannot speak yet: no voice model runs in this build. Your configuration is kept for when one can.", Send stays off, and a send by Enter says the same in a toast. A chat already in Voice keeps showing it in the menu if the switch is turned off.

## Data

- `Session.chatType` gains `'voice'`; absent still means Chat (`multimodal`). The mode is stored per chat: changing it on a chat with replies keeps the replies.
- `Session.voiceParams` (`Partial<VoiceChatParams>`, `packages/shared/src/chat.ts`) holds the voice configuration; `DEFAULT_VOICE_CHAT_PARAMS` fills what is missing. nekko-store accepts and forks it like `imageParams`. Phones cannot set either yet.
- `ExperimentalFlags.voice` turns Voice on.

## Not in this slice `[proposed; see the design]`

1. **Modes per turn.** Each turn records the mode and settings it ran with, so the transcript shows a narration, then a picture, then a conversation; today the chat has one mode at a time.
2. **The voice engine** (sherpa-onnx, pinned like sd-server) with Kokoro, setup inside the composer like Photo's, and Narrate producing an audio reply with its script by part.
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
5. The mode menu is never a listbox, so nothing that looks for the model picker by its listbox finds the mode instead.
