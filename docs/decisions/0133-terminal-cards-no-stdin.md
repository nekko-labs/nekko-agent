# 0133 - Terminal cards for agent shell calls are read-only (no stdin)

**Date:** 2026-12-01
**Status:** Accepted

## Context

Issue #3783 shows each shell command an agent runs as a live terminal card in the
transcript, and Philip asked for the card to be "interactable". Typing into the
running command would be the most terminal-like way to do that.

## Decision

The card's terminal is **read-only** (`disableStdin`). Interacting with a running
command means selecting and copying its output, **Stop task** or **Stop turn**,
**Background** (Claude Code), **Share** into the composer, and **Open in a panel**
(the chat's command log).

## Reasons

1. **Neither engine gives a running command an input.** Claude Code runs its own
   Bash and PowerShell tools and offers no way to write to one; its control
   protocol can read a task's output, stop it or move it to the background, which
   the card uses. Nekko's own `bash` tool starts every command with stdin closed
   (`Stdio::null()`, `crates/nekko-tools/src/bash.rs`) so a command that waits for
   input fails instead of hanging the turn.
2. **The model owns the call.** It issued the command and reads its result. Input
   typed mid-command changes what the command does without the model knowing.
3. **Safety.** Keystrokes into an agent's shell would act with the agent's
   permissions, outside the approval flow every other action goes through.

## Alternatives considered

- **Forward keystrokes for Nekko's own commands.** Would need an open stdin pipe
  (the hang the closed stdin prevents) and a channel from the card to the running
  exec. Not ruled out for later; it would need its own approval story.
- **Run agent commands in a real pty the user shares.** A bigger change to how
  tools run, and still impossible for Claude Code's own tools.
- The user's own commands already run interactively in the chat's terminal (Run
  on a suggested command, see `spec/chat/run-suggested-commands-in-a-terminal.md`).
