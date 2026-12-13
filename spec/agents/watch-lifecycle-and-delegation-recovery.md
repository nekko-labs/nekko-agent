---
title: "Watch lifecycle and delegation failure recovery"
area: agents
---

# Watch lifecycle and delegation failure recovery

## Implemented

Stopping a chat cancels its durable active watches, clears pending wake payloads, aborts active turns/image turns, and terminates tracked processes. Detached delegated descendants are included, even after the parent turn has ended. Completing/archiving or deleting a chat invokes the same cleanup after the store mutation. Merely minimizing a window remains hide-only and intentionally does not cancel work.

Cancellation is persisted before the stop operation returns. A baseline PR read already in flight cannot arm a watch after its chat is stopped. A cancelled watch is reread before delivery and cannot be resumed from a stale poll snapshot. Other chats' watches are untouched. A later intentional run may register new watches normally. The authenticated `session:cancelWatch(sessionId, id)` route only cancels a watch belonging to that chat; no credentials or new scheduler is introduced. Native phone capability lists do not expose this mutation yet.

Delegation failure tool results include explicit recovery guidance: tell the user immediately, inspect saved work, continue directly if safe and the user has not stopped/paused, or report the concrete blocker. No automatic provider/model fallback or automatic restart is added. This guidance improves recoverability but does not guarantee a model obeys it.

## Watching actions in the Agents panel (#4718)

On desktop and Local Web UI, the context menu of a single idle chat with armed Nekko watches offers **Cancel watchers…** to choose one watch. **Mark as done** cancels the chat's active Nekko watches and moves it to Done once the host reports no remaining wake source. It does not archive the chat, stop a turn, or touch someone else's watches. If there is also Claude background work, individual cancellation is still available but Mark as done is not. Running or input-blocked chats and read-only synced copies don't offer either action. Errors leave real watch state intact and are shown in the menu. Native phone controls are tracked in [#4721](https://github.com/nekko-labs/nekko-agent/issues/4721).

## Verification

Rust scheduler tests cover cancellation and ownership isolation, pending wake persistence/restart, stale-snapshot delivery, cancellation during a blocked PR baseline read, and intentional rearming after a later run. Delegation golden fixtures intentionally add recovery guidance to existing failures; error codes and fallback behavior remain unchanged. Full provider-backed OS-close races and billing-provider token accounting are not verified. Already consumed tokens cannot be undone; stopping cancels future continuations, not past usage.
