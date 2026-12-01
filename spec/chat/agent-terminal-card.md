# Agent terminal card

**Issue:** #3783
**Status:** Implemented (2026-12-01)

## Problem

When an agent runs a shell command the transcript shows a static code block: the
command input, and after the tool result arrives the output. There is no live
view, no ANSI colour rendering, and no way to interact (stop, copy, expand) while
the command is running. Long-running builds or test suites read as frozen until
they finish.

## Goal

Each shell command an agent runs (Bash, PowerShell) renders in the transcript as
a live terminal card:

- **While running**: elevated card with the command header, a live xterm.js
  terminal fed by streamed output chunks (ANSI-aware), elapsed timer (provided by
  the existing StepRow/ToolElapsed), and a Stop button that aborts the current
  turn.
- **When done**: compact card with command, exit status, and static scrollable
  output. Collapsed by default; click to expand.
- **Actions**: Stop (while running), copy output to clipboard, open the session's
  agent terminal in a panel.

## Non-goals

- Stdin: the terminal is read-only. The agent's shell is not interactive from the
  UI; this is a viewer, not a controller.
- Claude Code task-level stop: the `stop_task` control request infrastructure is
  tracked in the backend (`session.rs` task_map) but the UI uses the existing
  turn-level abort (abortChat) for now.
- Rewriting the existing background tasks or note() machinery.

## Architecture

### Backend (PR 1/2)

New hub event type `tool_output_chunk`:

```json
{ "type": "tool_output_chunk", "sessionId": "...", "toolCallId": "...", "chunk": "..." }
```

Each chunk is a raw terminal string (may contain ANSI escape codes) exactly as
produced by the shell. Published from `AgentLogs::append_for_call`, which is
called from `nekko-tools/exec.rs` after the existing `append` (session-level
terminal stream) whenever `ToolContext.tool_call_id` is set.

`ToolContext.tool_call_id` is stamped in `nekkod/turns.rs` by cloning the shared
context per native call and setting the field for `bash` and `start_process`
invocations.

`AgentEvent` union (`shared/chat.ts`) gains the `tool_output_chunk` member so the
TypeScript renderer can type-narrow on it.

`Session` tracks `task_started` events in a `task_map` (tool_use_id -> task_id)
for future Claude Code `get_task_output` polling. Control-request builder methods
(`get_task_output_line`, `stop_task_line`, `background_tasks_line`) are added for
that future path.

### Frontend (PR 2/2)

**`ToolShellCard`** (`agent-console/ToolShellCard.tsx`)

Subscribes to `window.nekko.onAgentEvent` filtered by `sessionId` (from
`WatchSessionContext`) and `toolCallId` (= `call.id`). While `live=true`, mounts
a bare xterm.js terminal (read-only, no WebGL, no pty) and feeds chunks into it
so ANSI colours and control codes render. When `live` becomes false (tool result
arrives), the xterm is disposed and accumulated output is shown in a styled pre.

**`ActivityGroup`** (`ActivityGroup.tsx`)

- Imports `isShellTool` / `ToolShellCard` from ToolShellCard.
- `StepRow` auto-opens (default = `live`) for shell tool steps so the live
  terminal is immediately visible without a click.
- In the `{open && ...}` detail section, shell tool steps render `ToolShellCard`
  instead of the generic `<pre>` fallback.

## Constraints

- No stdin (read-only xterm).
- No xterm for the done state (plain `<pre>` avoids keeping xterm instances alive
  for every past shell call in a long transcript).
- One xterm per live call; disposed on unmount or when `live` goes false.
- `WatchSessionContext` provides sessionId without threading it through the full
  ActivityGroup prop chain.
- Stop action uses `window.nekko.abortChat(sessionId)` (turn-level), not
  task-level stop. Task-level infrastructure exists in the backend for future use.
