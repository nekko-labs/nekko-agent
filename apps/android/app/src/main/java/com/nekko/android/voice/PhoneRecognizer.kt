package com.nekko.android.voice

import android.annotation.SuppressLint
import android.content.Context
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.SpeechRecognizer
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * Android's own speech recognizer, for when the computer can't transcribe.
 * Asks for on-device recognition; whether audio leaves the phone depends on
 * the phone (often Google's servers), which Settings → Dictation says.
 * Main thread only, as SpeechRecognizer requires.
 */
class PhoneRecognizer(private val context: Context) {
    private var current: SpeechRecognizer? = null

    fun available(): Boolean = SpeechRecognizer.isRecognitionAvailable(context)

    /** The language the last [listen] detected ("ja"), when it was asked to hear either of two and the phone says. */
    @Volatile var heardLanguage: String? = null
        private set

    /** The last [listen] heard someone speak and could not make out the words: not the same as silence. */
    @Volatile var missed: Boolean = false
        private set

    /** Listens until the user pauses, then returns what was said. [onLevel] gets 0..1 while listening. */
    suspend fun listen(language: String, onLevel: (Float) -> Unit): String = listen(Listening(language), onLevel)

    @SuppressLint("NewApi")
    suspend fun listen(listening: Listening, onLevel: (Float) -> Unit): String = suspendCancellableCoroutine { cont ->
        heardLanguage = null
        missed = false
        var spoke = false
        val sr = SpeechRecognizer.createSpeechRecognizer(context)
        current = sr
        fun done() {
            current = null
            sr.destroy()
        }
        sr.setRecognitionListener(object : RecognitionListener {
            override fun onResults(results: Bundle) {
                val text = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                done()
                missed = spoke && text.isBlank()
                if (cont.isActive) cont.resume(text)
            }

            override fun onError(error: Int) {
                done()
                if (!cont.isActive) return
                if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                    missed = spoke && error == SpeechRecognizer.ERROR_NO_MATCH
                    cont.resume("")
                } else cont.resumeWithException(IllegalStateException(message(error)))
            }

            override fun onRmsChanged(rmsdB: Float) = onLevel(((rmsdB + 2f) / 12f).coerceIn(0f, 1f))
            override fun onReadyForSpeech(params: Bundle?) = Unit
            override fun onBeginningOfSpeech() { spoke = true }
            override fun onBufferReceived(buffer: ByteArray?) = Unit
            override fun onEndOfSpeech() = Unit
            override fun onPartialResults(partialResults: Bundle?) = Unit
            override fun onEvent(eventType: Int, params: Bundle?) = Unit
            override fun onLanguageDetection(results: Bundle) { heardLanguage = RecognizerRequest.detected(results) }
        })
        val intent = RecognizerRequest.intent(listening)
        cont.invokeOnCancellation { runCatching { sr.cancel(); sr.destroy() } }
        sr.startListening(intent)
    }

    /** End listening now; [listen] still returns what it heard. */
    fun stop() {
        current?.stopListening()
    }

    private fun message(error: Int) = when (error) {
        SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "The phone’s speech recognizer needs a connection."
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Nekko needs the microphone permission."
        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "The phone’s speech recognizer is busy. Try again."
        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED, SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> "That language isn’t available on this phone."
        else -> "The phone’s speech recognizer stopped (error $error)."
    }
}
