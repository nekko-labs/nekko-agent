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
  the existing StepRow/ToolElapsed), and action buttons.
- **When done**: compact card with command, exit status (checkmark/cross), and
  static scrollable output.
- **Actions**: Stop turn / Stop task / Background (Claude Code tasks only),
  Share output (into composer via ChatCodeRun context), open agent terminal panel.

## Non-goals

- Stdin: the terminal is read-only.
- Rewriting the existing background tasks or note() machinery.

## Architecture

### Backend (PR 1/2)

**Native bash output** (`tool_output_chunk` events):
Each chunk is a raw terminal string (may contain ANSI escape codes). Published
from `AgentLogs::append_for_call` -> called from `nekko-tools/exec.rs` whenever
`ToolContext.tool_call_id` is set (stamped in `turns.rs` per bash/start_process call).

**Claude Code task output** (`get_task_output` polling):
`Session` now polls running tasks once per second via `get_task_output` control
requests. When a `task_started` event arrives, `poll_next` is set and `task_map`
records `tool_use_id -> task_id`. On each tick `try_send_task_polls()` sends a
`get_task_output` for tasks with no outstanding poll. `handle_poll_response()`
diffs the returned output against the last tail and calls `task_output_cb` with
only the new bytes; the callback publishes `tool_output_chunk` events keyed by
`tool_use_id`. Polling stops on `task_notification`.

`Session.pending_controls: Arc<Mutex<VecDeque<PendingControl>>>` lets the UI
inject `stop_task` / `background_tasks` control requests. `Turns.stop_task()`
and `Turns.background_task()` push into this queue; `Turns.control_queues`
holds Weak references so dead children are pruned automatically.

New routes: `chat:task-stop` and `chat:task-background`.

New event types in `AgentEvent` (`shared/chat.ts`):
- `tool_output_chunk` - live output chunk keyed by tool call id
- `tool_task_started` - signals that this call is a Claude Code task (shows Background button)

### Frontend (PR 2/2)

**`ToolShellCard`** subscribes to `tool_output_chunk` (live xterm) and
`tool_task_started` (switch from "Stop turn" to "Stop task" + "Background").
Settles to a compact row with status glyph (checkmark/cross) and static pre.
Share output uses `terminalText(raw, 80)` + `sharedOutputMessage(text)` via
`ChatCodeRun.share`. Elevated card styling while running
(`border-accent/30 shadow-md ring-1 ring-accent/15`); flat on done.

**`ActivityGroup`** auto-opens shell tool steps while live, renders ToolShellCard
in the detail section.

## Verification status

| Scenario | Status |
|---|---|
| Native bash chunks via `tool_output_chunk` | Verified by Rust test (`claude_code_shell_commands_reach_the_chats_command_log`) |
| Claude Code `get_task_output` polling | Verified by new Rust test (`daemon_polls_task_output_and_emits_chunks`) |
| UI rendering live/settled | Verified by Vitest (`ToolShellCard.test.tsx`) |
| Stop task / Background task IPC | Implemented; not yet exercised by an e2e test |
| get_task_output for foreground Bash tasks | Unverified against real Claude Code CLI - depends on CC version |

## Constraints

- No stdin (read-only xterm).
- No xterm for the done state (plain `<pre>` avoids keeping xterm alive for every past call).
- One xterm per live call; disposed on unmount or when `live` goes false.
- `WatchSessionContext` provides sessionId without threading through ActivityGroup props.
