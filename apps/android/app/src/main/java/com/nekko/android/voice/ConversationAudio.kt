package com.nekko.android.voice

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.suspendCancellableCoroutine
import java.util.Locale
import java.util.UUID
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * Foreground system audio for hands-free voice, independent of legacy one-shot dictation.
 * Main-thread API. Android 12+ dedicated on-device recognition ONLY, never an offline preference hint.
 * Own one instance per voice sheet and close it on disposal. No background service or file storage.
 */
class ConversationAudio internal constructor(
    context: Context,
    private val interrupted: () -> Unit,
    private val echoFree: Boolean,
    private val openMic: (onLevel: (Float) -> Unit) -> EchoFreeMic?,
) : AutoCloseable {
    constructor(context: Context, interrupted: () -> Unit) : this(context, interrupted, EchoFreeMic.supported(), EchoFreeMic::open)

    private val app = context.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private val audioManager = app.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
        .setOnAudioFocusChangeListener({ change -> if (change < 0) { stop(); interrupted() } }, main)
        .build()
    private var focused = false
    private var closed = false
    private var recognition: Recognition? = null
    private var speaker: TextToSpeech? = null
    private var initializing: CancellableContinuation<Unit>? = null
    private var speaking: CancellableContinuation<Unit>? = null
    private var utterance: String? = null

    private class Recognition(val recognizer: SpeechRecognizer, val continuation: CancellableContinuation<String>, val mic: EchoFreeMic?) {
        fun close() { mic?.close(); runCatching { recognizer.cancel() }; runCatching { recognizer.destroy() } }
    }
    /** This phone's recognizer would not listen to [EchoFreeMic]; said once, it is not asked again. */
    private var micRefused = false
    private var micWorked = false
    private var hushed = false
    /** The end of the word being said, in what [speak] was given. */
    var onWord: ((Int) -> Unit)? = null

    /** The person can be heard while a reply is read ([capture]'s `overReplies`). */
    val overlaps: Boolean get() = !micRefused && echoFree

    fun available(): Boolean = Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(app)

    private fun requireMain() { check(Looper.myLooper() == Looper.getMainLooper()) { "Voice audio must run on Main." } }
    private fun acquireFocus() {
        requireMain()
        check(!closed) { "Voice audio is closed." }
        if (!focused) {
            check(audioManager.requestAudioFocus(focus) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) { "Audio is busy. Tap Start when the call or other audio finishes." }
            focused = true
        }
    }

    /** The language the last [capture] detected ("ja"), when it was asked to hear either of two and the phone says. */
    @Volatile var heardLanguage: String? = null
        private set

    suspend fun capture(language: String = "", onLevel: (Float) -> Unit = {}, onReady: () -> Unit = {}): String = capture(Listening(language), onLevel, onReady)

    /**
     * Each final result is an utterance boundary. [onPartial] gets the words so far, to show and never to send.
     * [overReplies] keeps hearing the person while [speak] reads, where the phone can ([overlaps]). Google's recognizer
     * then only answers once the audio ends, and with no text, so the last words it showed are the utterance.
     */
    @SuppressLint("NewApi")
    suspend fun capture(listen: Listening, onLevel: (Float) -> Unit = {}, onReady: () -> Unit = {},
                        onPartial: ((String) -> Unit)? = null, overReplies: Boolean = false): String {
        requireMain()
        heardLanguage = null
        if (Build.VERSION.SDK_INT < 31 || !available()) {
            throw IllegalStateException("On-device speech recognition is unavailable. Install speech support on this phone, or use dictation on your computer.")
        }
        check(app.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) { "Allow microphone access in Settings → Apps → Nekko Agent → Permissions." }
        val both = overReplies && overlaps
        check(recognition == null && (speaking == null || both)) { "Voice audio is already in use." }
        acquireFocus()
        return suspendCancellableCoroutine { cont ->
            val mic = if (both) openMic { level -> main.post { if (cont.isActive) onLevel(level) } } else null
            if (both && mic == null) {
                micRefused = true
                cont.resume("")
                return@suspendCancellableCoroutine
            }
            val sr = SpeechRecognizer.createOnDeviceSpeechRecognizer(app)
            val run = Recognition(sr, cont, mic)
            recognition = run
            fun finish(text: String? = null, error: Exception? = null) {
                if (recognition !== run) return
                recognition = null
                run.close()
                if (cont.isActive) {
                    if (error != null) cont.resumeWithException(error) else cont.resume(text.orEmpty())
                }
            }
            /** The next listen uses the recognizer's own microphone, and Nekko's turn is no longer listened over. */
            fun refuse() { micRefused = true; finish("") }
            var shown = ""
            var ended = false
            if (mic != null) {
                fun watch() { main.postDelayed({ if (recognition === run) { if (mic.ignored) refuse() else watch() } }, 500) }
                watch()
            }
            sr.setRecognitionListener(object : RecognitionListener {
                override fun onResults(results: Bundle) = finish(results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty().ifBlank { shown })
                override fun onError(error: Int) {
                    if (ended && shown.isNotEmpty()) return finish(shown)
                    if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) finish("")
                    else if (mic != null && !micWorked) refuse()
                    else finish(error = IllegalStateException(when (error) {
                        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Allow microphone access in the phone's app settings."
                        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED, SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> "On-device speech for this language is not installed. Install it in the phone's speech settings."
                        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "The microphone is busy. Stop other dictation and tap Start again."
                        else -> "On-device recognition stopped (error $error). Tap Start to try again."
                    }))
                }
                override fun onRmsChanged(rmsdB: Float) { if (mic == null && recognition === run && cont.isActive) onLevel(((rmsdB + 2f) / 12f).coerceIn(0f, 1f)) }
                override fun onReadyForSpeech(params: Bundle?) { if (recognition === run && cont.isActive) onReady() }
                override fun onBeginningOfSpeech() = Unit
                override fun onBufferReceived(buffer: ByteArray?) = Unit
                override fun onEndOfSpeech() {
                    if (mic == null || recognition !== run) return
                    ended = true
                    mic.end()
                    main.postDelayed({ finish(shown) }, ANSWER_MS)
                }
                override fun onPartialResults(partialResults: Bundle?) {
                    val words = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                    if (words.isBlank() || recognition !== run || !cont.isActive) return
                    if (mic != null) { micWorked = true; shown = words }
                    onPartial?.invoke(words)
                }
                override fun onEvent(eventType: Int, params: Bundle?) = Unit
                override fun onLanguageDetection(results: Bundle) { heardLanguage = RecognizerRequest.detected(results) }
            })
            cont.invokeOnCancellation {
                onMain {
                    // A posted cancellation belongs to this recognizer, not whichever one started later.
                    if (recognition === run) { recognition = null; run.close() }
                }
            }
            try {
                if (cont.isActive) sr.startListening(RecognizerRequest.intent(listen, more = mapOf(
                    RecognizerIntent.EXTRA_PARTIAL_RESULTS to (onPartial != null), RecognizerIntent.EXTRA_MAX_RESULTS to 1,
                )).apply {
                    if (mic != null) {
                        putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, mic.source)
                        putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
                        putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
                        putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, Wav.SAMPLE_RATE)
                    }
                })
            } catch (e: Exception) { finish(error = e) }
        }
    }

    private suspend fun prepareSpeaker() {
        if (speaker != null && initializing == null) return
        check(initializing == null) { "Speech output is already starting." }
        suspendCancellableCoroutine<Unit> { cont ->
            initializing = cont
            var created: TextToSpeech? = null
            created = TextToSpeech(app) { status ->
                main.post {
                    if (initializing !== cont || !cont.isActive) return@post
                    initializing = null
                    if (status == TextToSpeech.SUCCESS && created != null) cont.resume(Unit)
                    else {
                        if (speaker === created) speaker = null
                        created?.shutdown()
                        cont.resumeWithException(IllegalStateException("Speech output is unavailable. Install an offline voice in Android's text-to-speech settings."))
                    }
                }
            }
            speaker = created
            cont.invokeOnCancellation { onMain {
                if (initializing === cont) { initializing = null; if (speaker === created) speaker = null; created?.shutdown() }
            } }
        }
    }

    suspend fun speak(text: String, language: String = "") {
        requireMain()
        check((recognition == null || recognition?.mic != null) && speaking == null) { "Voice audio is already in use." }
        acquireFocus()
        hushed = false
        prepareSpeaker()
        val tts = checkNotNull(speaker)
        val locale = if (language.isBlank()) Locale.getDefault() else Locale.forLanguageTag(language)
        val voices = tts.voices.orEmpty().filter {
            !it.isNetworkConnectionRequired && it.features?.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED) != true && it.locale.language == locale.language
        }
        val selected = voices.firstOrNull { it.locale.toLanguageTag() == locale.toLanguageTag() } ?: voices.firstOrNull()
        check(selected != null) { "No installed offline voice for ${locale.displayLanguage}. Install one in Android's text-to-speech settings." }
        check(tts.setVoice(selected) == TextToSpeech.SUCCESS) { "The offline voice could not start." }
        var from = 0
        for (chunk in VoiceSpeech.chunks(text, TextToSpeech.getMaxSpeechInputLength())) {
            kotlinx.coroutines.currentCoroutineContext().ensureActive()
            if (hushed) return
            speakChunk(tts, chunk, from)
            from += chunk.length
        }
    }

    private suspend fun speakChunk(tts: TextToSpeech, text: String, from: Int) {
        suspendCancellableCoroutine<Unit> { cont ->
            val id = UUID.randomUUID().toString()
            speaking = cont
            utterance = id
            fun finish(error: String? = null) { onMain {
                if (utterance == id && speaking === cont) {
                    utterance = null; speaking = null
                    if (cont.isActive) {
                        if (error == null) cont.resume(Unit) else cont.resumeWithException(IllegalStateException(error))
                    }
                }
            } }
            tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String?) = Unit
                override fun onRangeStart(utteranceId: String?, start: Int, end: Int, frame: Int) { onMain { if (utterance == id) onWord?.invoke(from + end) } }
                override fun onDone(utteranceId: String?) { if (utteranceId == id) finish() }
                @Deprecated("Android legacy callback")
                override fun onError(utteranceId: String?) { if (utteranceId == id) finish("Speech output stopped. Check the chat before continuing.") }
                override fun onStop(utteranceId: String?, interrupted: Boolean) { if (utteranceId == id) finish("Speech output was interrupted. Tap Start to continue.") }
            })
            cont.invokeOnCancellation { onMain {
                if (utterance == id && speaking === cont) { utterance = null; speaking = null; tts.stop() }
            } }
            if (cont.isActive && tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, id) == TextToSpeech.ERROR) finish("The offline voice could not read this reply.")
        }
    }

    /** Delivers final words to the command runner on normal hold release, NOT for safety exits. */
    fun finishCapture() { requireMain(); recognition?.recognizer?.stopListening() }

    /** Stops reading, and [speak] returns. The microphone and the audio focus stay. */
    fun hush() {
        requireMain()
        hushed = true
        val speech = speaking
        speaking = null; utterance = null
        speaker?.stop()
        if (speech?.isActive == true) speech.resume(Unit)
    }

    /** Stop is immediate cancellation, not stopListening (which would deliver and send the last words). */
    fun stop() {
        requireMain()
        val old = recognition
        recognition = null
        old?.continuation?.cancel()
        old?.close()
        val init = initializing
        initializing = null
        init?.cancel()
        if (init != null) { speaker?.shutdown(); speaker = null }
        val speech = speaking
        speaking = null; utterance = null
        speech?.cancel()
        speaker?.stop()
        if (focused) { focused = false; audioManager.abandonAudioFocusRequest(focus) }
    }

    override fun close() { requireMain(); stop(); closed = true; speaker?.shutdown(); speaker = null }

    private companion object {
        /** How long the recognizer gets to answer once the audio has ended. */
        const val ANSWER_MS = 1_000L
    }

    private fun onMain(work: () -> Unit) { if (Looper.myLooper() == Looper.getMainLooper()) work() else main.post { work() } }
}
