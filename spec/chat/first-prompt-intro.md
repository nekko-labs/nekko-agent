---
title: "The first chat: greeting, starters and coach"
area: chat
---

# The first chat: greeting, starters and coach

`[Desktop reworked 2026-12-07 for onboarding v8 (#4775, under #4737): the three-slide modal is replaced by the first chat's own greeting, starters and coach line; the gate and starter picking are unit-tested; checked in a hidden, off-screen Electron fixture of the full App; not yet tried in the packaged app or with a real first launch through the rewritten setup]`

Issue #1635 proposed never auto-playing the old modal; v8 settles it by teaching in the chat itself, with nothing opening over it. The design is `nekko-designs/onboarding-nekko-guide-design-v8.html` (frames "First chat" and "Sent"). The iPhone and Android sections below still describe their three-step sheets.

## Intent

Someone opening their very first chat starts from what they said they want to do, and is told in one line how this works, without a modal and without reading docs. People who have used the app before never see it.

## Behaviour (desktop)

- **When it shows.** On the new-chat screen (the clean start: Focused, full surface, a provider set up, no question or approval pending), when the chat list has loaded and no chat has an exchange yet, so it is the person's first ever chat, and first-run setup is closed so it never stacks on the wizard. It ends by itself at the first send.
- **The greeting.** "What should we work on, <name>?" with the peeking Nekko, using `userName` from setup (without a name: "What should we work on?"). Later chats keep the rotating greetings.
- **Three starters** under the box, chosen from the first use picked in setup (`firstChatStarters` in `firstPromptIntroGate.ts`, the design's `STARTERS` and `USE_STARTERS`): code, design, writing and research, work (plans), learn, and fun or explore (exploring). Without a uses list it falls back to the older single `workProfile` answer, then to the exploring set. A starter types itself into the box (replacing the draft) and focuses it; it never sends. The picked one is marked.
- **The coach line**, under the starters: "**Your turn.** Type anything, or pick one above. Drop files on the box any time; I'll ask before I change anything." with a small Nekko and a dismiss button. Dismissing it, or the first send, sets `firstPromptIntroSeen` and it is gone for good. Anyone who already closed the old modal has that flag set, so never sees it. Contextual tips off (`showTips: false`) drops the coach line only; the greeting and starters are the screen itself and stay until the first send. If saving the flag fails the line simply shows again next time.
- **Motion.** Starters and the coach rise 6px and fade in once (200ms, `--ease-out`, staggered 45ms); with reduced motion they only fade. Styled with tokens only, wash instead of borders.
- **Uses list.** Setup's multi-select ("What will we do together?": code, design, writing, research, work, learn, fun, explore) is read from the settings field `uses` (a list of strings, in the order picked) by name through `usesOf`, until the setup rewrite (build 1 of v8) adds it to `AppSettings`.
- **Later, when you need it** (v8's "Later" lane, not part of this screen): the mic offers voice setup on its first tap (`DictationButton`, the existing voice intro; implemented before this change). Connecting an app from the reply when a task needs one is not built; tracked as a follow-up.

## iPhone and iPad

`[Implemented 2026-11-08; the rule and the bundled videos are unit-tested; a UI test walks Next, Back and Get started in light and dark on an iPhone 17 Pro simulator; not yet seen opening on its own on a real first pairing, or on a device]`

- **Same three steps, drawn for the phone.** The desktop's demos show desktop-only things (dragging files in, + and @ for files, starters, Enter), so the iPhone has its own: the iPhone's new-chat screen (the peeking Nekko, "What should we work on?", the glass box with +, the mic and Start, and its Automatic, Medium, No folder and Ask when it matters chips), with a fingertip where the desktop has a pointer.
  1. **Start with a question**: the box is tapped and "Summarize the sales notes" is typed. Body: type what you want done, or tap the mic and say it.
  2. **Add photos and a folder**: + opens Photos / Paste image, a photo lands in the box, then No folder is tapped and **Sales** picked. Body: + adds photos or a pasted image; a folder sets where Nekko works on the computer.
  3. **Tap Start, and Nekko gets to work**: Start glows and is tapped, the message rises, Nekko thinks, a reply appears and he cheers. Body: Nekko asks before running a command or changing anything.
- **When it opens.** Once, as a sheet over New chat, when it has not been seen, the chat is for a computer (a chat that runs on the iPhone has no photos or folders), the computer's chat list has been read, and no chat (on any paired computer or on the iPhone) has an exchange. A chat whose count the computer does not send counts as used, so people who already chatted never see it. There is no "tips off" setting on the phone to respect.
- **Closing.** **Skip** (top left, every step but the last), **Get started**, or swiping the sheet down; any of them sets `firstPromptIntroSeen` on the iPhone.
- **The videos** are MP4s in the app (`first-prompt-<step>-<light|dark>.mp4`, about 520 KB together), drawn in Remotion (`apps/desktop/scripts/first-prompt-intro-render/`) and rendered by `node apps/desktop/scripts/render-first-prompt-intro.mjs`, so the demos must be re-rendered and committed when they change. They are muted, loop, have no controls and are hidden from VoiceOver (the words under them say the same). With Reduce Motion each holds one still frame.
- **Android**: see below.

## Android

`[Implemented 2026-11-10 (#2234); the rule is JVM-tested; a device test on an API 37 emulator opens it over New chat, walks Next, Back and Get started, closes it with Skip in dark, checks it never opens twice and never for someone who already chatted; not yet seen on a real first pairing or a physical phone]`

- **Same three steps, drawn on Android's own screens.** Android's New chat is a form (model, effort, folder chips, **Start on <computer>**) and the first prompt is written in the chat that opens, so the demos follow that order: the chat's composer (formatting bar, **+**, the round Send, the model and permission row) and New chat's folder chips. Neither screen has a peeking Nekko, so the Android demos draw none.
  1. **Start with a question**: the box is tapped and "Summarize the sales notes" is typed. Body: the iPhone's.
  2. **Add photos and a folder**: on New chat **Sales** is picked and **Start on Mac** tapped; in the chat **+** opens Dictate / Image from files / Take photo, and a photo lands in the box. Body: the iPhone's.
  3. **Tap Send, and Nekko gets to work**: Send glows and is tapped, the message rises, Nekko thinks, a reply appears. Body: the iPhone's. The title says Send, not Start (Davide's decision on #2234): on Android, Start only opens the chat, and Send is what sets Nekko working.
- **When it opens.** The iPhone's rule (`FirstPromptIntro.shouldShow`): once, as a bottom sheet over New chat, when `firstPromptIntroSeen` is not set on this phone, the computer's own list has been read since it became active (`summariesLoaded`, not the phone's saved copy) and no chat in it has an exchange. A chat whose `exchangeCount` the computer does not send counts as used. Android now reads `exchangeCount` from `sessions:summaries`.
- **Closing.** **Skip** (every step but the last), **Get started**, swiping the sheet down or Back; any of them sets `firstPromptIntroSeen`.
- **The videos** are MP4s in `res/raw` (`first_prompt_<step>_<light|dark>.mp4`, about 420 KB together), drawn in Remotion (`AndroidDemos.tsx`) and rendered by `node apps/desktop/scripts/render-first-prompt-intro.mjs --android`. They follow the app's theme (light or dark), are muted, loop, have no controls and are hidden from TalkBack (the words under them say the same). With **Remove animations** on, each holds one still frame.
- **Words** in all seven app languages (`intro_strings.xml`); the iPhone's intro is still English-only, so these translations are new and not yet reviewed by a native speaker.

## Boundaries

- Renderer only: one optional setting, `firstPromptIntroSeen`, stored as is (no default, no migration), now meaning the coach line is done. No new host actions, permissions or network access.

## Not covered

- A way to replay the coach later (for example from a Help menu) is not built.
- The desktop modal's three Remotion demos are gone; the phone videos are separate and unchanged.
- People who already chatted before this shipped never see it, by design.
