# 0133 - Terminal cards for agent shell calls are read-only (no stdin)

**Date:** 2026-12-01
**Status:** Accepted

## Context

Issue #3783 adds a live terminal card to the transcript for each shell command an
agent runs. A natural question: should the card allow the user to type into the
agent's shell (stdin)?

## Decision

The terminal card is **read-only**. `disableStdin: true` is passed to xterm.js.
The user cannot type into the agent's shell process via the card.

## Reasons

1. **Safety.** The agent's shell runs with the agent's workspace permissions.
   Injecting keystrokes from the UI would let a user (or a UI bug) interfere with
   an in-flight tool call in unpredictable ways, potentially corrupting state.

2. **Model coherence.** The model owns the tool call. It issued the command and
   reads the result. If the user types into the shell mid-command, the model's
   next action is based on what it asked for, not on the modified state - leading
   to confusing divergence.

3. **Complexity.** Forwarding stdin through the agent event bus to a live tool
   call requires a new bidirectional channel (tool call is a one-shot request with
   one result). The read-only viewer requires no new IPC at all beyond the
   existing event bus.

4. **User need is served by other means.** A user who wants to interact with a
   shell can open the agent terminal panel (the Open action on the card), which
   connects to the full pty.

## Alternatives considered

- **Allow stdin via a separate IPC message.** Deferred. The session architecture
  would need a `tool_stdin` control request routed into the running exec. Not
  blocked by this decision.
- **Show a "Paste as next message" button.** Rejected. The agent reads tool
  results, not injected messages mid-call; the timing is wrong.
