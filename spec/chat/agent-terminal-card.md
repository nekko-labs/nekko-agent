---
title: "Commands an agent runs show as a live terminal card"
area: chat
---

# Commands an agent runs show as a live terminal card (2026-12-01)

Tracked by [#3783](https://github.com/nekko-labs/nekko-agent/issues/3783).

**User intent (Philip, 2026-12-01):** "Let's have terminal commands that the agents run be in a terminal window in the chat with the live logs shown. Anytime an agent is running it, make it a smart box card while it's running. It should also be interactable."

Before this, a shell command an agent ran was a working-step row whose detail showed the command's input while it ran and its output only once it ended. A long build or test run read as frozen, and nothing in the row could stop it.

## What the user sees

`[implemented in source on the desktop; unit-tested, daemon-tested against a fake Claude Code, and checked in a hidden synthetic fixture; not yet watched against a real Claude Code or a real long command in the packaged app]`

- **A terminal card per command.** Every shell call (Nekko's `bash` and `start_process`, Claude Code's `Bash` and `PowerShell`) opens, in its working-step row, to a terminal card: the command, then its output. Long commands wrap and scroll after three visible lines, without truncating the command.
- **Live while it runs.** A running command's row opens by itself, and its card is raised (the surface colour and the token shadow) with a terminal that streams the output as it is written, colours and all. The terminal is only as tall as what it has printed: nothing before the first line (a command piped through `tail` shows just its command until it ends), then up to five terminal rows (including the cursor row after a trailing newline). Scroll back for earlier output or open the separate command log for more room. The row's elapsed time keeps counting.
- **Settled when it ends.** The card keeps its surface colour and drops the shadow, with our done or error glyph beside the command and the output as plain text (escape sequences removed). A row that opened by itself closes like any finished step, and opens again to the same card; a row the user opened or closed while it ran stays as they left it. When a command ends, the card shows whichever is fuller: the result (all of a foreground command's output) or what streamed (a backgrounded command, whose result only says it moved).
- **Actions.**
  - **Stop task** stops just that command, for a Claude Code command once Claude Code has named its task. Otherwise the button says **Stop turn** and stops the whole reply, which is the only way to stop Nekko's own foreground `bash` call.
  - **Background** (Claude Code only) moves a running foreground command to the background, as Ctrl+B does in Claude Code's terminal. The call returns at once, the reply carries on, and the command shows in the chat's background-work list until it ends.
  - **Share** puts the output's last 80 lines, escape sequences removed, into the composer under "Output from my terminal:". Nothing goes to the model until the user sends.
  - **Open in a panel** opens the chat's command log, where every command it ran keeps its output.
  - The text in the card can be selected and copied.
- **Not typed into.** The card's terminal takes no input: see [decision 0133](https://github.com/nekko-labs/nekko-brain/blob/main/products/nekko-agent/decisions/0133-terminal-cards-no-stdin.md).

## How output reaches a card

- **Nekko's own commands.** The `bash` tool already wrote each command's output to the chat's command log as it arrived. It now also publishes it as `tool_output_chunk { sessionId, toolCallId, chunk }`, keyed by the call, so each card gets only its own command's output.
- **Claude Code's commands.** Claude Code runs its own Bash and PowerShell tools and reports their output only when they end. While one runs, Nekko asks for it: when Claude Code says a tool call started a shell task (`task_started` with the call's `tool_use_id`, not a sub-agent's task), Nekko publishes `tool_task_started { toolCallId, taskId }` and sends `get_task_output` for that task about once a second. Claude Code answers with the last 8 KiB of the output and the total size (`response.response: { output, total_bytes, truncated }`). Nekko publishes only the bytes past what it already published, counted by `total_bytes`, so nothing repeats when the 8 KiB window rolls; if more arrived than the window holds, the window is what shows. Polling stops when the task's `task_notification` or the call's `tool_result` arrives. Poll replies and the acknowledgements of Stop and Background never reach the turn.
- **Stop and Background** go to the daemon (`chat:task-stop`, `chat:task-background`), which queues `stop_task { task_id }` or `background_tasks { tool_use_id }` for the chat's Claude Code, sent with the next poll.

## Privacy and limits

- Output stays on this computer: it goes from Claude Code or the shell to the daemon to the chat's window, like the command log. Share only fills the composer.
- A card opened after its command started (a chat opened mid-command, or a row scrolled out and back) shows output from then on, and the result once it ends; the command log keeps all of it.
- Claude Code reads a running task's output only for shell and Monitor tasks of its own session.

## Verification

- `cargo test -p nekko-harness`: `new_output` publishes only new bytes, including after the window rolls and when a cut falls inside a character.
- `cargo test -p nekkod --test daemon claude_code`: `daemon_polls_task_output_and_emits_chunks` runs a fake Claude Code that answers `get_task_output` in Claude Code 2.1.333's shape, with the third reply's window rolled, and checks the card gets each line exactly once, in order.
- `ToolShellCard.test.tsx`: live and settled cards, glyphs, actions, chunks scoped to their call.
- `apps/desktop/scripts/terminal-card-sandbox.cjs` with `terminal-card-fixture.tsx` (through `chat-search-integration.cjs`): real working-step rows in a hidden, off-screen, non-focusable window. A Claude Code `Bash` row fed synthetic chunks streams them into its terminal, offers Background and Stop task, and both reach the bridge for that call; finished and failed rows settle with the done and error glyphs and their output.
- **Not yet verified:** a real Claude Code answering `get_task_output` for a foreground Bash task (the schema says shell tasks of the session, running or ended), a real long-running command end to end in the packaged app, the Local Web UI (its client sends Stop and Background over the same routes; not exercised), and the phones, which do not show the card.
