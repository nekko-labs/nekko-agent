package com.nekko.protocol

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

/**
 * What can still wake a chat, as the phone lists it above the message box and
 * in the chat list's menu, and how one is cancelled (the desktop's
 * `WatchingActions.tsx` and `ActiveWatchChips.tsx`; the iPhone's `Watchers.swift`).
 */
object Watchers {
    fun active(watches: List<AgentWatch>): List<AgentWatch> = watches.filter { it.status == AgentWatch.Status.ACTIVE }

    /** When the first of the watches with a time wakes the chat; null when none has one. */
    fun nextWake(watches: List<AgentWatch>): Long? = watches.filter { it.isTimedWakeUp && !it.pending }.minOfOrNull { it.deadlineAt }

    /** Whether the chat list offers to cancel this chat's watchers: a stopped chat, on its own computer. */
    fun canCancel(chat: SessionSummary, activity: Activity?): Boolean =
        activity == null && !chat.running && !chat.archived && !chat.isSyncedCopy && chat.watching > 0

    /** Whether cancelling Nekko's own watches leaves nothing to wake the chat, so it can be marked done. */
    fun canMarkDone(chat: SessionSummary, activity: Activity?): Boolean =
        canCancel(chat, activity) && chat.activeWatchCount > 0 && chat.backgroundWatchCount == 0L

    /** The computer took the request, but the watcher is still there. */
    class StillWatching : Exception()

    /**
     * Cancel [ids] (null: all of them) and wait until the computer no longer lists them: a Claude
     * Code watcher goes only once Claude Code says it ended. A watch that ended by itself
     * meanwhile counts as cancelled. Returns the watches as last read.
     */
    suspend fun cancel(
        ids: List<String>?, list: suspend () -> List<AgentWatch>, cancel: suspend (String) -> Unit,
        tries: Int = 16, everyMs: Long = 500,
    ): List<AgentWatch> {
        val wanted = ids ?: active(list()).map { it.id }
        var failure: Exception? = null
        for (id in wanted) {
            try { cancel(id) } catch (e: CancellationException) { throw e } catch (e: Exception) { failure = e }
        }
        repeat(tries) { n ->
            if (n > 0) delay(everyMs)
            val now = list()
            if (active(now).none { it.id in wanted }) return now
            failure?.let { throw it }
        }
        throw StillWatching()
    }
}
