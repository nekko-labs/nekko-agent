package com.nekko.android.voice

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/**
 * The composer's microphone through the chat's [VoiceRunner] (the iPhone's Dictation into
 * `VoiceRunner`): each pause's words are typed, or run as "Nekko, …" commands ("Nekko, send",
 * "Nekko, erase that", "Nekko, open the docs chat"). [ChatVoiceControls] installs [claim] while it
 * is on screen; without it (voice controls not shown, not authorized) the words are typed as before.
 * Main thread only.
 */
class DictationCommands {
    /** Takes the voice lease for this chat and returns where the words go, or null to type them plainly. */
    internal var claim: (() -> Run?)? = null

    internal class Run(private val scope: CoroutineScope, private val hear: suspend (String) -> Unit) {
        private var tail: Job? = null
        private var dropped = false

        fun enqueue(words: String) {
            val earlier = tail
            tail = scope.launch {
                earlier?.join()
                if (earlier?.isCancelled == true) dropped = true
                hear(words)
            }
        }

        /** A cancelled word job must not look like a successful drain to Send. */
        suspend fun settle(): Boolean {
            val last = tail
            last?.join()
            return !dropped && last?.isCancelled != true
        }
    }

    /** Dictation is starting: the words' sink, or null when commands can't run now. */
    internal fun start(): Run? = claim?.invoke()
}
