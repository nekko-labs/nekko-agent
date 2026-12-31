package com.nekko.android.connection

import com.nekko.protocol.WaitingAutomation

/** Which waiting automations (#5806) still need a notification, and whose can go. Each question is told once. */
class AutomationNotices(private val now: () -> Long = System::currentTimeMillis) {
    data class Change(val fresh: List<WaitingAutomation>, val gone: List<String>)

    private val told = HashSet<String>()
    /** Runs with a notification up, by computer. */
    private val shown = HashMap<String, Set<String>>()

    fun has(computerId: String): Boolean = !shown[computerId].isNullOrEmpty()

    /** [runs] is all that waits on [computerId] now. [tell] is false in the app: a question seen there is not told later. */
    fun next(computerId: String, runs: List<WaitingAutomation>, tell: Boolean): Change {
        val before = shown[computerId].orEmpty()
        val fresh = runs.filter { told.add(it.hash) && tell && now() - it.askedAt < FRESH_MS }
        val waiting = runs.map { it.runId }.toSet()
        shown[computerId] = before.intersect(waiting) + fresh.map { it.runId }
        return Change(fresh, (before - waiting).toList())
    }

    private companion object {
        /** An older question was there before this phone connected. */
        const val FRESH_MS = 120_000L
    }
}
