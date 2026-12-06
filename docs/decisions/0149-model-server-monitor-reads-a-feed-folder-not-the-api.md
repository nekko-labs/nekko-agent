---
status: accepted
date: 2026-12-06
---

# 0149. The Model Server Monitor reads a feed folder the app fills, not the API

## Context

People who run Nekko Agent as a model server, without its window, asked for a live terminal view: what runs, the local models and their loads, who is connected, the agents and the logs, with keys to unload a model and to update ([spec](../../spec/models/model-server-monitor.md)). `npm run dev` already drew a status line from a heartbeat file the main process wrote. The monitor also has to open from the tray of an installed app, and run as `nekko-agent monitor`.

What it needs is spread over places a separate process cannot all reach:

- The local API (127.0.0.1:1439) may be switched off, refuses the window-only channels (`apiServer:status`, `localRelay:status`), and carries only agent events.
- The engine's private port and token, which see everything, live only in the main process's memory by design.
- Renderer console errors and crashes, and the main process's own console, are seen only by the main process.

## Options considered

1. **Poll the local API from the monitor.** No app changes, but nothing works while the API is off, and it cannot see the API server's own status, Electron errors or main's console.
2. **Hand the monitor the engine's private port and token** (in its environment or a file). It sees the engine, but the token that can do anything on the engine leaves main's memory, and Electron errors are still out of reach.
3. **The main process fills a folder while a monitor watches.** Status once a second, tagged log lines, and command files coming back. No address or token is written; main does the work and answers in the log. A monitor says it is watching by touching a file, so nobody watching costs one `stat` a second.

## Decision

Option 3, the same shape as the dev launcher's stop and heartbeat files it replaces. The folder is `<data dir>/monitor`, or a temporary folder of its own for each `npm run dev`. The monitor is plain JavaScript in `apps/cli/src/monitor/`, so `npm run dev` imports it from source and the CLI bundles it, and one screen serves all three ways in.

## Consequences

- The monitor only watches the app on the same computer and user account; it is not a remote dashboard.
- Commands are limited to what main implements (unload a model, update). Adding one means a handler in `monitorFeed.ts`, never a credential for the monitor.
- The heartbeat polls `engine:status`, which probes the GPU, every 3 s while a monitor is open (each second while a model loads). It is never awaited by the beat, so a slow probe cannot make the app look frozen. A cheap daemon channel for loads would remove the probe.
- The old `NEKKO_DEV_STATUS_FILE` and `NEKKO_DEV_READY_FILE` and the pinned bottom-row status line are gone; the cat line lives in the monitor's box.
