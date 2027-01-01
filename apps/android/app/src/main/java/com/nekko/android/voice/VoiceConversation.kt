package com.nekko.android.voice

import com.nekko.protocol.MarkdownParser
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout

/**
 * A spoken conversation that keeps listening: what is said counts whoever's turn it is, so talking over a reply stops
 * it. One loop hears, one answers and reads. Call on one dispatcher (Main in the app). No audio or transport in the core.
 */
class VoiceConversation(private val scope: CoroutineScope) {
    enum class Phase { READY, LISTENING, WAITING, SPEAKING, STOPPED }
    data class State(
        val phase: Phase = Phase.READY,
        val active: Boolean = false,
        val heard: String = "",
        val reply: String = "",
        val error: String? = null,
        /** How loud the person is, 0..1; the bar's wave follows it. */
        val level: Float = 0f,
        /** How far into [reply] the voice is: the end of the word being said. */
        val said: Int = 0,
        /** The words being said now. */
        val live: String = "",
        /** Said, and sent once the reply that is on its way is there. */
        val waiting: String = "",
        /** The microphone is off and nothing is read, until [resume]. Work already sent goes on. */
        val paused: Boolean = false,
        /** The agent waits for a tap in the chat: nothing is heard meanwhile. */
        val asking: Boolean = false,
        /** This phone can hear the person over its own voice. */
        val overlaps: Boolean = false,
    ) {
        /** The microphone is open, so the message box glows. */
        val hearing: Boolean get() = active && !paused && !asking && (overlaps || phase != Phase.SPEAKING)
        val nekko: Boolean get() = phase == Phase.WAITING || phase == Phase.SPEAKING
        /** The person's next message so far. */
        val next: String get() = listOf(waiting, live).filter { it.isNotEmpty() }.joinToString(" ")
    }

    /** Capture and response are bound to ONE chat/computer when Start is pressed. */
    data class IO(
        val capture: suspend () -> String,
        val respond: suspend (String) -> String,
        /** Returns when the words are said, or [hush] cut them off. */
        val speak: suspend (String) -> Unit,
        val stopAudio: () -> Unit,
        /** Synchronous foreground, unlocked, original-target and connection check. */
        val allowed: () -> Boolean = { true },
        /** Stops the reading only; the microphone stays as it is. */
        val hush: () -> Unit = {},
        /** Whether [capture] and [speak] can run together. Read as each reply starts. */
        val overlaps: () -> Boolean = { false },
    )

    private val mutableState = MutableStateFlow(State())
    val state = mutableState.asStateFlow()
    private var generation = 0L
    private var job: Job? = null
    private var io: IO? = null
    private val capturing = MutableStateFlow(false)
    private var hushed = false
    /** Where in the reply the words given to `speak` begin. */
    private var spokenFrom = 0
    /** The words now being heard began while Nekko was speaking: the loudspeaker may be all they are. */
    private var begunOver = false

    /** Explicit opt-in only. Duplicate Start cannot overlap a pending startup. */
    fun start(io: IO) {
        if (job != null) return
        if (!io.allowed()) {
            mutableState.value = State(phase = Phase.STOPPED, error = "Unlock and return to the original chat before starting voice.")
            return
        }
        val run = ++generation
        this.io = io
        begunOver = false
        mutableState.value = State(phase = Phase.LISTENING, active = true, overlaps = io.overlaps())
        val next = scope.launch(start = CoroutineStart.LAZY) {
            try {
                coroutineScope {
                    launch { listen(io, run) }
                    answer(io, run)
                }
            } catch (e: TimeoutCancellationException) {
                if (generation == run) mutableState.update { it.copy(error = "Voice timed out. Check the chat before starting again.") }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (generation == run) mutableState.update { it.copy(error = e.message ?: "Voice stopped.") }
            } finally {
                // A cancelled, noncooperative callback must not close a newer run's audio.
                if (generation == run) {
                    job = null
                    finish()
                }
            }
        }
        job = next
        next.start()
    }

    private suspend fun current(io: IO, run: Long) {
        currentCoroutineContext().ensureActive()
        if (generation != run) throw CancellationException("Voice stopped.")
        check(io.allowed()) { "Voice stopped. Return to the original chat and tap Start again." }
    }

    /** One utterance after another, for as long as the microphone may be open. */
    private suspend fun listen(io: IO, run: Long) {
        mutableState.map { it.hearing }.distinctUntilChanged().collectLatest { open ->
            while (open) {
                current(io, run)
                // The phone may have found out that it cannot listen over a reply after all.
                mutableState.update { it.copy(overlaps = io.overlaps()) }
                if (!mutableState.value.hearing) awaitCancellation()
                begunOver = false
                capturing.value = true
                // Silence never ends Talk: a recognizer that heard nothing, or timed out, is asked again.
                val heard = try {
                    withTimeout(CAPTURE_TIMEOUT_MS) { io.capture() }
                } catch (e: TimeoutCancellationException) { "" } finally { if (generation == run) capturing.value = false }
                current(io, run)
                val words = VoiceCommands.formatSpokenPunctuation(heard)
                val speaking = mutableState.value.phase == Phase.SPEAKING
                val echo = (begunOver || (speaking && mutableState.value.live.isEmpty())) && isEcho(words, Int.MAX_VALUE)
                if (words.isEmpty() || echo) {
                    mutableState.update { it.copy(live = "") }
                    delay(RELISTEN_MS)
                } else {
                    interrupt()
                    mutableState.update { it.copy(live = "", waiting = listOf(it.waiting, words).filter(String::isNotEmpty).joinToString(" ")) }
                }
            }
        }
    }

    private suspend fun answer(io: IO, run: Long) {
        while (true) {
            current(io, run)
            if (mutableState.value.waiting.isEmpty()) {
                mutableState.update { it.copy(phase = Phase.LISTENING) }
                mutableState.first { it.waiting.isNotEmpty() }
                continue
            }
            val words = mutableState.value.waiting
            mutableState.update { it.copy(waiting = "", heard = words, phase = Phase.WAITING, level = 0f) }
            val answer = withTimeout(REPLY_TIMEOUT_MS) { io.respond(words) }
            current(io, run)
            val reply = MarkdownParser.plainText(answer).trim()
            mutableState.update { it.copy(reply = reply, said = 0) }
            // The turn is done but left nothing to say aloud (only tools): listen again.
            if (reply.isEmpty()) mutableState.update { it.copy(heard = "") } else read(io, run)
        }
    }

    /** Reads the reply from where it was. It waits out a pause and whoever is talking; new words end it, and it stays in the chat. */
    private suspend fun read(io: IO, run: Long) {
        while (true) {
            val now = mutableState.first { it.waiting.isNotEmpty() || (!it.paused && it.live.isEmpty()) }
            current(io, run)
            if (now.waiting.isNotEmpty() || now.said >= now.reply.length) return
            hushed = false
            spokenFrom = now.said
            mutableState.update { it.copy(phase = Phase.SPEAKING, overlaps = io.overlaps(), level = 0f) }
            // Without overlap the microphone closes first.
            if (!mutableState.value.overlaps) capturing.first { !it }
            withTimeout(SPEAK_TIMEOUT_MS) { io.speak(now.reply.substring(now.said)) }
            current(io, run)
            if (mutableState.value.paused) continue
            // Cut off by someone talking: it is their turn now, whatever their words turn out to be.
            if (!hushed) mutableState.update { it.copy(said = it.reply.length) }
            return
        }
    }

    /** The words so far of what is being said. Real ones stop the reply; a noise has none. */
    fun hearing(words: String) {
        val now = mutableState.value
        if (!now.hearing || words.isBlank()) return
        if (now.phase == Phase.SPEAKING) {
            if (now.live.isEmpty()) begunOver = true
            if (isEcho(words, ECHO_WORDS)) return
            interrupt()
        }
        mutableState.update { it.copy(live = words.trim()) }
    }

    /** The voice reached the end of a word of what `speak` was given. */
    fun speaking(upTo: Int) {
        if (mutableState.value.phase == Phase.SPEAKING) mutableState.update { it.copy(said = (spokenFrom + upTo).coerceIn(0, it.reply.length)) }
    }

    private fun interrupt() {
        if (mutableState.value.phase != Phase.SPEAKING) return
        hushed = true
        begunOver = false
        mutableState.update { it.copy(phase = Phase.LISTENING) }
        io?.hush?.invoke()
    }

    /** The microphone goes off and a reply holds where it was, to go on from the word it stopped in. */
    fun pause() {
        val now = mutableState.value
        if (!now.active || now.paused) return
        val word = now.reply.take(now.said).indexOfLast { it.isWhitespace() } + 1
        mutableState.update { it.copy(paused = true, live = "", level = 0f, said = if (it.phase == Phase.SPEAKING) word else it.said) }
        if (now.phase == Phase.SPEAKING) io?.hush?.invoke()
    }

    fun resume() = mutableState.update { it.copy(paused = false) }

    /** An approval or question came up, or was answered. Only a tap answers it, so nothing is heard meanwhile. */
    fun asking(now: Boolean) = mutableState.update { if (!it.active || it.asking == now) it else it.copy(asking = now, live = "") }

    /** The person's loudness in their turn; ignored in any other. */
    fun level(value: Float) = mutableState.update { if (it.phase == Phase.LISTENING && !it.paused) it.copy(level = value) else it }

    /** Discards unsent speech. An agent task already sent is NOT cancelled. Never auto-resumes. */
    fun stop() {
        generation++
        val previous = job
        job = null
        previous?.cancel()
        finish()
    }

    private fun finish() {
        val last = io
        io = null
        capturing.value = false
        last?.stopAudio?.invoke()
        mutableState.update { it.copy(phase = Phase.STOPPED, active = false, paused = false, asking = false, live = "", waiting = "") }
    }

    /** Feed immediately on lock, background, disconnect, target change or audio interruption. */
    fun safetyChanged(allowed: Boolean) { if (!allowed) stop() }

    /**
     * The loudspeaker's own words, back through the microphone: the same ones, in a row, among the last said.
     * Echo cancellation removes most of it; this is for what slips through.
     */
    private fun isEcho(words: String, last: Int): Boolean {
        val now = mutableState.value
        val said = words(now.reply.take(now.said)).takeLast(last)
        val heard = words(words)
        return heard.isEmpty() || said.windowed(heard.size).any { it == heard }
    }

    private fun words(text: String) = WORD.findAll(text.lowercase()).map { it.value }.toList()

    companion object {
        const val CAPTURE_TIMEOUT_MS = 40_000L
        const val REPLY_TIMEOUT_MS = 300_000L
        const val SPEAK_TIMEOUT_MS = 120_000L
        /** Between two listens that heard nothing, so silence cannot spin. */
        const val RELISTEN_MS = 250L
        private const val ECHO_WORDS = 12
        private val WORD = Regex("[\\p{L}\\p{N}'’]+")
    }
}
