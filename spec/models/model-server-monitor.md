---
title: "Model Server Monitor: a live terminal view of Nekko Agent"
area: models
---

# Model Server Monitor: a live terminal view of Nekko Agent

`[implemented 2026-12-06; unit tests for the screen, the feed on both sides, the tray item, the terminal launchers and the dev launcher's line tags; the monitor checked in a real Windows console (ConPTY, through the same .cmd launcher the tray writes, on the app's Electron as Node) against a simulated feed, and the app's feed checked against a live nekkod on a throwaway data folder; not yet checked: the tray click on a packaged build, macOS Terminal and the Linux terminals, a full npm run dev session]`

**User intent (Philip, 2026-12-06).** People who use Nekko Agent as a model server, without the UI, can watch its live status and what is going on from a terminal. Tracked as Floop task 4522 and its sub-tasks 4523 to 4533.

## Where it opens

- **Tray menu: Open Model Server Monitor**, next to Start/Stop model server. It opens a terminal window (Windows: a console window, or Windows Terminal when it is the default; macOS: Terminal; Linux: the first of x-terminal-emulator, gnome-terminal, konsole, xfce4-terminal, kitty, alacritty, wezterm, xterm) running the monitor on the app's own Electron as Node, so it needs no Node or npm.
- **`nekko-agent monitor`** in any terminal on the machine running the app (`--feed <dir>` for another folder).
- **`npm run dev`** shows the same screen, with the launcher's keys.

## What it shows

From the top:

1. The Nekko ASCII art (when the terminal has 34 rows or more).
2. A box in Nekko plum that stays in place:
   - **Nekko Agent 0.10.x is running since 14:02:11 · 2h 13m (pid n)**, or **Starting up Nekko Agent...** (npm run dev) / **Waiting for Nekko Agent... (is the app running?)** (a monitor with no app) before the first heartbeat.
   - **The cat status line** (Idle, Building n · Verifying n · n waiting on you, frozen, stopping), as described in [the dev terminal status line](../platform/dev-terminal-status-line.md). It used to sit on the terminal's bottom row; it now sits in the box.
   - **Reopen Nekko Agent** ([#4416](https://github.com/nekko-labs/nekko-agent/issues/4416)) appears while the app is running and answering. Click it in a terminal that supports app links, or press **o** to bring back the watched app’s desktop window without restarting it or closing the monitor. Clicking uses the OS-registered Nekko Agent app; **o** targets this monitor’s feed, including a dev checkout.
   - **API**: the local API's address, how many are connected and how many requests it served; or off, or not running and why.
   - **Models**: the Model Server's address (`/v1`) and how many models are loaded, or stopped.
   - **Renderer** (npm run dev only) and **Data** folder.
   - **Connected**: the phones and devices connected through the relay right now, by name, and the API clients. "nobody right now" when there are none.
   - **Update**, while one is being checked, downloaded or is ready.
   - **A row per local model**: loaded ones with where they run (GPU, GPU+CPU, CPU), their size and how long ago they loaded; loading ones with a load bar and percentage (or "queued"). Under each, its latest log line: the model's sub-log.
   - The keys.
3. **The live logs**, newest at the bottom, each line `time [tag] text`. Tags say where a line came from: `engine` (nekkod), `app` (the main process), `vite`, `electron` (app errors), `update`, `monitor`, `nekko` (the dev launcher), `model:<id>` (a local model), and each agent by its provider (`claude-code`, `codex`, ...), with the chat's title: started a turn, uses a tool, is waiting on your approval, asked a question, finished, stopped with an error. Errors are red, warnings yellow. ↑↓, PgUp/PgDn, Home and End scroll, and so does the mouse wheel or trackpad; the box and art stay put in every terminal (iTerm2 included, which otherwise scrolls its own history under the monitor). New lines never move a reader who scrolled back.

## Keys

| Key | Monitor | npm run dev |
| --- | --- | --- |
| q, Ctrl+C | close the monitor (the app keeps running) | stop cleanly (Enter too; twice to force) |
| o | reopen the running app’s window | same |
| r | | restart with what is on disk |
| u | update the installed app: check, download, install (it restarts) | `git pull --no-rebase --no-edit`, then the same restart as r; a failed pull keeps the app running |
| m | pick a loaded model and unload it (↑↓, Enter; Esc cancels) | same |
| s | settings | same |

**Settings (s)**: Logs, with **Show logs**, and under it **Local model logs** (off by default, marked "caution: a lot of noisy logs"; on, every model line joins the main log as `model:<id>`), **Error logs** and **Electron app errors** (a window's console errors, a crashed renderer, a failed preload or page load). With Show logs off, errors still show while Error logs is on. The switches are saved in `~/.nekko/monitor.json` and shared by every monitor and npm run dev.

## npm run dev

The terminal no longer shows electron-vite's "dev server running for the electron renderer process at: Local / Network", "starting electron app..." or nekkod's "nekkod x starting, pid n": the box says "Starting up Nekko Agent..." until the app reports in, then where everything runs. Build errors and everything after start-up still show, tagged. The launcher pipes its children's output to tag it, and draws on the terminal's alternate screen; when it exits it leaves the last 15 lines in the terminal. `NEKKO_DEV_STATUS=off`, or a non-interactive terminal, gives the plain logs as before (no screen).

## How

Why a folder and not the API: [decision 0155](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0155-model-server-monitor-reads-a-feed-folder-not-the-api.md).

- **The feed.** The app's main process (`apps/desktop/src/main/monitorFeed.ts`) fills a folder: `<data dir>/monitor`, or under npm run dev a temporary folder of that launch's own (`NEKKO_MONITOR_DIR`). A monitor touches `attached` once a second; the app writes only while that is under 5 seconds old, so nobody watching costs one `stat` a second. Then, once a second, `status.json` (the heartbeat) and appended `log.ndjson` lines. When a monitor attaches, the app first writes the last 400 lines it kept. The monitor's side is `apps/cli/src/monitor/feed.mjs`.
- **No address or token in the folder.** Commands come back as `cmd-*.json` files (unload a model, update, reopen the window), which the app reads and deletes. The engine's port and token stay in the app's memory.
- **What the heartbeat reads**: `chat:activity` each second (waited for at most 0.8 s, otherwise the engine counts as not answering); `engine:status` every 3 s, or each second while a model loads (it probes the GPU, so never awaited by the beat); `apiServer:status` and `update:state` every 3 s; `remote:status` every 5 s; `infer:list` and `infer:log` every 2 s for each model process's output, and `engine:status.log` for the model server's own. Agent events come from the engine's socket with no chat's token stream (`?sessions=`), only the summary events.
- Main's console goes into the feed (tagged by its own prefix: `engine:`, `[name]`) except under npm run dev, which reads it directly.
- **The monitor** is plain JavaScript with no dependencies (`apps/cli/src/monitor/`), so npm run dev imports it from source and the CLI bundles it. It draws the whole screen on the alternate screen, rewriting only changed lines, through the stdout stream (UTF-16 on Windows consoles). On Windows, the app's Electron run as Node gets the console's output but not its input as a terminal, so the monitor opens the console input (`CONIN$`) itself.
- The tray writes a small launcher script into the feed folder (`open-monitor.cmd`, `.command` or `.sh`) and opens a terminal on it, so paths with spaces never meet a terminal's own quoting.

## Boundaries

- The monitor watches this machine's app. It is not a remote dashboard: it reads a folder only the user can read.
- Unloading here is the built-in Model Server's (`engine:unload`). Models in Ollama, LM Studio or other servers are not listed.
- Update in a copy that runs from source without npm run dev only says how (git pull, then start it again).
- "Connected" counts relay devices connected now and the API's open event sockets; a client that only sends plain HTTP requests shows in the request count, not as connected. Per-client addresses are not tracked.
- Reopen uses the existing desktop protocol or a local feed command limited to the watched process. It changes no settings, grants no permissions, and sends no network requests. Packaged OS link activation is not verified across platforms.
- Terminals that cannot show the alternate screen or box-drawing characters are untested; `NEKKO_DEV_STATUS=off` is the way out for npm run dev.
