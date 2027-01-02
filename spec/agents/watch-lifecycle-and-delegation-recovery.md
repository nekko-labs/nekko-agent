---
title: "Watch lifecycle and delegation failure recovery"
area: agents
---

# Watch lifecycle and delegation failure recovery

## Implemented

Stopping a chat cancels its durable active watches, clears pending wake payloads, aborts active turns/image turns, and terminates tracked processes. Detached delegated descendants are included, even after the parent turn has ended. Completing/archiving or deleting a chat invokes the same cleanup after the store mutation. Merely minimizing a window remains hide-only and intentionally does not cancel work.

Cancellation is persisted before the stop operation returns. A baseline PR read already in flight cannot arm a watch after its chat is stopped. A cancelled watch is reread before delivery and cannot be resumed from a stale poll snapshot. Other chats' watches are untouched. A later intentional run may register new watches normally. The authenticated `session:cancelWatch(sessionId, id)` route only cancels a watch belonging to that chat; no credentials or new scheduler is introduced. Paired phones may call it for one watch at a time.

Delegation failure tool results include explicit recovery guidance: tell the user immediately, inspect saved work, continue directly if safe and the user has not stopped/paused, or report the concrete blocker. No automatic provider/model fallback or automatic restart is added. This guidance improves recoverability but does not guarantee a model obeys it.

## Watching actions in the Agents panel (#4718)

On desktop and Local Web UI, the context menu of a single idle chat with armed Nekko watches offers **Cancel watchers…** to choose one watch. **Mark as done** cancels the chat's active Nekko watches and moves it to Done once the host reports no remaining wake source. It does not archive the chat, stop a turn, or touch someone else's watches. If there is also Claude background work, individual cancellation is still available but Mark as done is not. Running or input-blocked chats and read-only synced copies don't offer either action. Errors leave real watch state intact and are shown in the menu. Since 2026-12-24 **Cancel watchers…** also lists Claude Code's own background watchers, by the name Claude Code gave them.

## Cancelling a Claude Code background watcher (2026-12-24)

`[implemented; daemon test over a fake Claude Code; the exchange was checked once by hand against Claude Code 2.1.339]`

- **`session:watches` lists them** as `kind: "background"`: Claude Code's tool-use id, its name, when it started, no deadline. While Nekko Agent runs they live in memory with the chat's Claude Code process; a stop writes them down (next section).
- **`session:cancelWatch` stops one** by asking Claude Code to stop that task (`stop_task`). The watcher stays listed until Claude Code says it ended. Only background tasks that Nekko counts as watchers can be stopped this way, so a phone gains no way to stop a sub-agent or another command.
- **It works while the chat is idle.** The request used to wait for the chat's next turn. It is now sent at once, and Claude Code's answer and its "stopped" notice do not start a turn.

## Background commands carry on through a restart (2027-01-02, #6391)

`[implemented on macOS and Linux; daemon tests stop and restart nekkod over a fake Claude Code that starts a real process; not yet tried with a real Claude Code or a real update]`

**User intent:** when Nekko Agent restarts, "watchers pick back up and things continue as they were", without sending tokens again where possible.

- **The command itself keeps running.** As nekkod stops, it notes each background command of every chat's Claude Code in `agent-watches.json`, ends Claude Code and leaves the command alone. The next nekkod follows the same process. Nothing is run twice and no model is called while it waits.
- **Its end is one message**, with the last 4,000 bytes it printed and where the rest is. That file is read only when nekkod saw the command writing to it, and it is still the same file; a path known only from a tool's text is named, not opened. Its exit status is not known, and the message says so.
- **On a Claude plan the message waits in the chat** under the *Reply interrupted* notice, and **Continue** sends it, because Nekko starts no turn by itself there ([Claude policy](../product/claude-policy.md), `unattended_runs`). Several results that end meanwhile are one waiting message.
- **It stays listed and can be cancelled.** `session:watches` shows it as `kind: "background"` with its name and start. Cancelling it, stopping, archiving or deleting the chat ends the process.
- **It keeps Claude Code's own time limit** (30 minutes unless the command asked for another, at most 2 hours), also when Nekko Agent is never opened again.
- **What cannot carry on is said, not lost:** a Monitor (it writes to Claude Code itself), any command on Windows, and everything after the computer restarted. The chat is told it stopped.
- **Not covered:** a nekkod that crashed or was force-quit notes nothing. Incognito chats are not kept. A sub-agent's own commands are ended.

## Watchers on the phones (2026-12-24)

`[implemented on iPhone and Android; unit-tested; simulator and emulator tests with a fake computer, dark and light; not yet used on a real phone]`

**User intent:** Philip asked that a phone show a chat's active watchers "similar to desktop so the user knows (and have the same functionality to cancel)".

- **A quiet line above the message box** says what can still wake the chat: "Watching PR #555", what its checks are doing and the time left. Several fold into "Watching 3 things · next in 8 min". Clips being made are in the same rows, instead of their own chip.
- **A tap opens the watcher's details**: what wakes the chat and by when, a link to the PR, what cancelling does, and **Cancel watcher**. The sheet closes only when the computer no longer lists the watcher. If it could not be cancelled it says so, says the watcher is still there, and offers **Try again**.
- **The chat list** offers **Cancel watchers…** and **Mark as done** on touch and hold, under the desktop's rules: only a stopped chat on its own computer, and no Mark as done while Claude Code can still wake it. Android lists the watchers in place; the iPhone opens a sheet, because its system menu cannot load them.
- **Every chat's watches are read when it opens**, not only when the transcript holds an `agent_watch` call: a PR that Nekko watches by itself never showed on a phone before.
- **An older computer** does not list Claude Code's watchers. The list then says to update Nekko Agent on the computer.

## Verification

Rust scheduler tests cover cancellation and ownership isolation, pending wake persistence/restart, stale-snapshot delivery, cancellation during a blocked PR baseline read, and intentional rearming after a later run. Delegation golden fixtures intentionally add recovery guidance to existing failures; error codes and fallback behavior remain unchanged. Full provider-backed OS-close races and billing-provider token accounting are not verified. Already consumed tokens cannot be undone; stopping cancels future continuations, not past usage.
