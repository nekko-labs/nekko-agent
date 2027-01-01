---
title: "iPhone: last known state while syncing (2026-12-23)"
area: phone
---

# iPhone: last known state while syncing (2026-12-23)

`[implemented on iPhone 2026-12-23, #5606: package and app unit tests, simulator captures; not tried on a device. Android: see the gaps table in ios-and-android-stay-in-step.md]`

## User intent

Philip opened the app after a while and every agent showed as done, which was wrong. The list should show the last known state and make it clear at the top, in a floating pill with an animated Nekko, that the phone is syncing. Inside a chat it should be clear whether the work is done, still going or syncing.

## What the user sees

- **Last known state.** Until a computer answers, each of its chats keeps the state it had when last heard from: running, needs you, with its sub-agents. An unconfirmed state is drawn at 45% opacity and VoiceOver says it was working. Nothing turns into done because the phone lost touch.
- **The pill** floats at the top of Agents: *Catching up with Studio*, or *Catching up · 1 of 2* with several computers. It waits 400 ms, so a quick sync shows nothing. After 10 seconds it says *Still trying Laptop, as of 9:41*, then *Can't reach Laptop* with Nekko asleep, and leaves. When everything answered it says *All caught up* and goes. With Reduce Motion, Nekko holds still.
- **In a chat,** a line above the message box says *Syncing · last update 9:41* until the computer confirms the chat. A turn that was running reads *Was working · N steps so far*, never a live or finished state.
- What a folded turn says, and its milestones: [smart working steps](../chat/smart-working-steps.md).

## How it works

- The saved chat list keeps the running flag, needs-you state and sub-agents; saved transcripts keep whether a turn was running. Both are written when the app goes to the background.
- A computer counts as synced only after its chat list was read on the current connection (`ListSync`). Reconnecting, suspending or losing the link clears that.
- A reconnected list replaces the activity the phone remembered, so a turn that ended while the phone was away stops showing as running.

## Acceptance

- Leave with a chat running, reopen: it shows as working, dimmed, with the pill, then takes its real state.
- With a computer off, its chats keep their last state and the pill names it.
- Unit tests: `ListSyncTests` (NekkoKit), `SyncPillTests`, `SimpleModeTests`, `TurnDetailsRowTests`.
