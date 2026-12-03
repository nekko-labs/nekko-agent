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

**Numbers.** Memory is resident memory (the working set on Windows). CPU is a share of the whole machine, all cores together, as Task Manager shows it; the first read after the daemon starts shows 0 until there is a second to compare. Command lines are read only for Nekko's own processes, with secrets redacted (the log redactor's rules), and cut to 400 characters.

**Stopping.** `processes:stop({ pid })` ends that process and everything under it (children first; on Unix SIGTERM, a moment, then SIGKILL), only when it is one of Nekko's processes and never the daemon itself.

**Cost.** One process-table read per call, shared by every window for 1.5 s; command lines only for Nekko's processes and only once per process.

**Boundaries.** Desktop and Local Web UI only: no `processes:*` channel is in the phone's allowlist. Nothing in it leaves the computer. Not yet attributed: hook commands, workflow shell steps and worktree setup commands (they show under the service), and which chat a model server is answering (the model server does not know).

## The Running monitor `[planned, #4008]`

One **Running** monitor replaces the Automations and Local models monitors in the Agent board's Monitors dock and takes the Simulators group out of Hardware. Each section shows only while something in it runs:

- **Nekko**: the window and Nekko Agent Service with their memory. Always shown.
- **Agents**: each chat's processes, the chat's title opening the chat, memory, CPU and Stop.
- **Local models**: models the engine holds, idle ones included, with Unload and Settings. No Recent list (the Models page has it).
- **Automations**: scheduled tasks and CI runner jobs running now, each opening its chat. Schedules and the CI runner switch stay on their pages.
- **Simulators**: booted simulators and emulators, as before, with the chat that used each.
