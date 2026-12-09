package com.nekko.android

import com.nekko.android.data.PhonePrefs

/** MainActivity is the only activity. Losing focus or changing posture isn't time away. */
internal class BackgroundReturn(private val prefs: PhonePrefs, private val now: () -> Long) {
    fun stopped(changingConfiguration: Boolean) {
        if (!changingConfiguration) prefs.set(STOPPED_AT, now())
    }

    fun shouldOpenNewChat(explicitRoute: Boolean): Boolean {
        val stoppedAt = prefs.get(STOPPED_AT)
        if (stoppedAt < 0) return false
        prefs.reset(STOPPED_AT)
        return !explicitRoute && now() - stoppedAt >= 10 * 60_000L
    }

    private companion object {
        val STOPPED_AT = PhonePrefs.long("background_return_stopped_at_ms", -1L)
    }
}
