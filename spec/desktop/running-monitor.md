---
title: "Running: what Nekko is running, and which chat started it"
area: desktop
---

# Running

Issue [#4008](https://github.com/nekko-labs/nekko-agent/issues/4008), following [#4005](https://github.com/nekko-labs/nekko-agent/issues/4005).

**User intent (Philip, 2026-12-03).** Users cannot tell which running programs are part of Nekko and which belong to other apps. In Task Manager an agent's build (esbuild at 688 MB, started by a Claude Code chat's script) is a bare `esbuild.exe`, the engine was an unnamed `nekkod.exe`, and the WSL VM (Docker Desktop's, as it turned out) looked like it might be Nekko's. Show the core (the app and its service) apart from what agents started, so it is easy to see. Then: unify the Automations and Local models monitors into this one, with sections that show only while something in them runs; move the Simulators here too; and make the chat behind each thing clickable, so the user can see what is causing it to run.

## In Task Manager `[shipped 2026-12-03, #4007]`

Task Manager groups only processes of the same executable, so the engine can never join the "Nekko Agent" group. `nekkod.exe` carries the Nekko icon and the name **Nekko Agent Service**, sorting directly under Nekko Agent. The programs agents run keep their own names there; the Running monitor is where they are tied to Nekko and to their chat. See [How it's built](../platform/how-its-built-the-window-and-the-engine-daemon.md).

## What the daemon reports `[implemented 2026-12-03; unit tests for attribution, a daemon integration test on Windows (a terminal's shell listed under it, stopped, and a foreign pid refused); macOS and Linux not run]`

`processes:list` answers with every process Nekko started, grouped by what it was started for, and the app's own:

- **The window**: the desktop app that started the daemon and its helper processes (renderer, GPU, network). Only in the desktop app.
- **The service**: Nekko Agent Service (the daemon) and what it runs for nobody in particular (the local relay, the voice server).
- **Groups**, largest first, each with its processes (largest first), their memory and CPU:
  - **a chat**: everything its agent started: the agent app it runs in (Claude Code, an ACP app such as Codex, named once beside the chat), every shell command of the built-in tools and whatever those start (a build, a dev server, a test run), background processes, and the terminals a chat opened;
  - **a terminal** the user opened, with what runs in it;
  - **a local model server**;
  - **a connector** (an MCP server).

**How a process is attributed.** Each place that starts a root process notes its pid and owner as it starts (`nekko_tools::owners`): the Claude Code session, the agent app, each shell command and background process (with its chat), each MCP server. Model servers and terminals are read from their services at each call. A process belongs to the nearest noted root above it. Which processes are Nekko's at all: on Windows the members of the daemon's kill-on-close job object, so a server whose shell has exited is still found and a program that broke away on purpose (Hypergate) is not; on Unix the daemon's descendants and process groups (`procgroup`). A process whose parent has exited keeps the owner it was last seen with. A parent link counts only when the parent is older than the child, and a note only for a process that started before it, so a reused pid is never mistaken for the one noted.

**Numbers** `[private memory and GPU implemented 2026-12-03, #4062; Windows measured on a real machine (private working set matches the `Working Set - Private` counter, a GPU sample takes about 3 ms); macOS and Linux compile-checked by CI only]`. Memory is what a process holds on its own, so pages it shares with others (the program image, shared libraries) are not counted once per process: the private working set on Windows (Task Manager's Memory column, read from the kernel's process snapshot in one call for every process), the physical footprint on macOS (Activity Monitor's Memory), `RssAnon` on Linux; the resident size where it cannot be read. Summing working sets overstated each agent about twofold: a Claude Code chat's Nekko MCP server showed 115 MB of working set and holds about 18 MB, and one agent read 549 MB where it holds about 300 MB. CPU is a share of the whole machine, all cores together, as Task Manager shows it; the first read after the daemon starts shows 0 until there is a second to compare. GPU (Windows only) is the busiest GPU engine a process used since the last read, as Task Manager's GPU column shows it, from the `GPU Engine` performance counters; absent when idle. A process that is part of a browser (Chrome, Chromium and Playwright's Chromium, Edge, Brave, Firefox, a headless shell, and their helpers) carries the pid of the browser's first process. Command lines are read only for Nekko's own processes, with secrets redacted (the log redactor's rules), and cut to 400 characters.

**Stopping.** `processes:stop({ pid })` ends that process and everything under it (children first; on Unix SIGTERM, a moment, then SIGKILL), only when it is one of Nekko's processes and never the daemon itself.

**Cost.** One process-table read per call, shared by every window for 1.5 s; command lines only for Nekko's processes and only once per process. Private memory adds one kernel snapshot on Windows (one call for every process) and one read per Nekko process on macOS and Linux; GPU adds one collection of an open performance-counter query on Windows (about 3 ms measured).

**Boundaries.** Desktop and Local Web UI only: no `processes:*` channel is in the phone's allowlist. Nothing in it leaves the computer. Not yet attributed: hook commands, workflow shell steps and worktree setup commands (they show under the service), and which chat a model server is answering (the model server does not know).

## The Running monitor `[implemented 2026-12-03; unit tests (RunningMonitor.test.tsx, the dock, order and migration suites); hidden-window captures in dark and light against synthetic data (running-monitor-sandbox.cjs, 28 checks) with before captures from main; not tried in the packaged app]`

One **Running** monitor in the Agent board's Monitors dock replaced the **Local models** and **Automations** monitors and took the **Simulators** group out of Hardware. It leads the dock by default, above Hardware: what Nekko runs explains what the meters report. The monitor chip's panel on every other tab shows the same monitor under its meters, where the Simulators group used to be.

Each section but Nekko shows only while something in it runs:

- **Nekko** (always): the total Nekko uses ("9.5 GB in all"), then **App window** and **Nekko Agent Service** with their memory and CPU, and one line each for **Terminals** and **Connectors** while any run (their names in the tooltip). The service's tooltip names the helpers it runs.
- **Agents**: one block per chat that has programs running. The chat's title takes the whole first line and opens the chat (on the Agent board it goes on the wall; elsewhere it opens in a pane). Under it, faint, the agent app it runs in (Claude Code, Codex) or its process count, and its total memory and CPU. Then its three largest processes by name, memory and CPU, the full command line in the tooltip, and "N more" for the rest. With a pointer, **Stop** takes a process's numbers' place on hover or keyboard focus (it stays in the tab order) and ends that process and what it started, with a toast. The chat's own agent app has no Stop: the chat's Stop ends it.
- **Local models**: each model the engine holds, idle ones included: where it runs (GPU, GPU + CPU in amber, CPU), context and size, the **Settings** cog (its settings on Model Server) and **Unload**; **Unload all** with more than one. No Recent list and no Load: loading another model is the Models page's job. Hidden when nothing is loaded or the server is stopped.
- **Automations**: scheduled tasks running now (the working rocket, the title opening the task's chat, the memory and CPU of its chat's processes) and CI runner jobs in progress (the job, how long it has run, opening CI runners). A chat running for an automation is listed here, not under Agents. Schedules, paused tasks and the CI runner switch are on the Automations page.
- **Simulators**: the same folding group as before (each booted device, the chat that used it, Open, Shut down, Auto shutdown), only while one is booted.

With nothing but the app running, one faint line says so: "No agent work, models or automations running." While the monitors watch a connected computer, only that computer's loaded models show (with Unload); processes, automations and simulators are this computer's.

**Saved docks.** A dock saved with Local models or Automations gets Running in the place of whichever came first, on if either was on and minimized only if every saved one was. A wall saved with an Automations window turns Running on, as it turned the Automations monitor on before.

**Cost.** The monitor reads `processes:list` and the engine every 5 s, only while it is on screen and the window is visible; the CI runner list is pushed, not polled.