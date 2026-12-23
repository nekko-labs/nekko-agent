package com.nekko.android.voice

/**
 * "Start Talk in chat X": New chat makes the chat on a double tap and opens it; the chat's own bar then starts
 * Talk, so both turns are in its transcript. It is held only briefly and for that one chat, and dropped when the
 * app goes to the background or locks, so Talk never starts on its own later.
 */
object PendingTalk {
    const val WINDOW_MS = 10_000L
    private var chat: String? = null
    private var at = 0L

    @Synchronized fun request(chatId: String, now: Long = System.currentTimeMillis()) { chat = chatId; at = now }

    /** True once, for the chat it was asked for and only while fresh. */
    @Synchronized fun take(chatId: String, now: Long = System.currentTimeMillis()): Boolean {
        val ok = chat == chatId && now - at <= WINDOW_MS
        if (chat == chatId) chat = null
        return ok
    }

    @Synchronized fun clear() { chat = null }
}
