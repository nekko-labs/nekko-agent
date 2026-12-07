---
title: "npm run dev: the cat status line"
area: platform
---

# npm run dev: the cat status line

`[implemented 2026-11-19; moved into the Model Server Monitor's box 2026-12-06; unit tests for the line and the heartbeat]`

**User intent (Philip, 2026-11-19).** Have the shutdown message persist in front of the logs. If possible, keep a status for building n, verifying n or idle as the latest line, with a small indicator icon or ASCII art, so when the UI freezes I can tell whether things are still running.

**Changed 2026-12-06 (Philip).** The line moved from the terminal's bottom row into the box at the top of the [Model Server Monitor](../models/model-server-monitor.md), which `npm run dev` now shows. The heartbeat it reads is the monitor feed's `status.json`; the old status, ready and banner files (`NEKKO_DEV_STATUS_FILE`, `NEKKO_DEV_READY_FILE`) and the pinned bottom row are gone.

## What it shows

- **Starting up Nekko Agent... 14s** until the app first reports in.
- The cat is Nekko on one line, `m(●.●)m`: paws up either side, round white eyes, a plum nose.
- **⠋ m(●.●)m Building 2 · Verifying 1 · 1 waiting on you** while chats work, counted as the Agent board groups them: a chat checking or landing its work is Verifying, one waiting on an answer or approval is waiting on you, anything else working (reading, editing, making a picture, just sent) is Building. A part with nothing in it is left out. The eyes look around while it works: mostly ahead, a glance left `◐.◐`, a glance right `◑.◑`, a blink `-.-`, over about 8 seconds.
- **zz m(-.-)m Idle** when no chat is working; the z's grow slowly and every ~12 s one eye peeks open `-.●`.
- **Stopping cleanly... 3s** from the moment q, Enter or Ctrl+C is pressed, or the app starts quitting on its own (Cmd+Q, the tray), until it has exited, with drowsy eyes `◒.◒`.
- **! m(•.●)m No word from the app for 12s: it may be frozen** once its heartbeat is more than 3 seconds old. The spinner, the eyes and the z's move only while heartbeats arrive, so a frozen app never looks busy. **Nekko Agent has stopped** instead when its last heartbeat said it was quitting.
- **· a window is not responding** after any of the above while Electron reports a window unresponsive (its renderer is stuck) and the main process still beats.
- **The engine is not answering** when the main process beats but the engine does not answer within 0.8 s.

## How

- `chat:activity` is a daemon channel that counts the running turns by the phase the turn's forwarder last saw, and the chats with pending input. It reads no chat files. Not in the phone's allowlist.
- The app's main process writes it into the monitor feed's heartbeat once a second while a monitor watches (`monitorFeed.ts`), with whether it is quitting and how many windows are unresponsive. The line itself is `statusSegments` in `apps/cli/src/monitor/status.mjs`.
