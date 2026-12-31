package com.nekko.android.connection

import com.nekko.android.chat.PhoneEvent

/**
 * The chats that ended while the app was out of sight: each counts once, as it last ended,
 * for the one notification that says how many (the iPhone's EndedChats, the relay's Tally).
 */
class EndedChats {
    private val finished = HashSet<String>()
    private val failed = HashSet<String>()

    /** How many finished and how many failed. */
    data class Counts(val finished: Int, val failed: Int) {
        val all get() = finished + failed
    }

    @Synchronized fun add(chat: String, event: PhoneEvent): Counts {
        finished.remove(chat)
        failed.remove(chat)
        (if (event == PhoneEvent.FAILED) failed else finished).add(chat)
        return Counts(finished.size, failed.size)
    }

    @Synchronized fun clear() {
        finished.clear()
        failed.clear()
    }
}
