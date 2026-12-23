package com.nekko.android.voice

import android.content.Context
import android.content.Intent
import android.os.Build
import android.speech.ModelDownloadListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.core.content.ContextCompat
import kotlinx.coroutines.suspendCancellableCoroutine
import java.util.Locale
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** Whether the phone can recognize a language with its own built-in speech, and whether that needs a download first. */
enum class PhoneSpeech { READY, DOWNLOAD, NONE }

/** What the first-use sheet offers, decided from what the phone and the computer can do. */
object FirstUse {
    /** The engine selected when the sheet opens: the phone's own speech when it can, else the computer's when speech is set up there. */
    fun defaultEngine(phone: PhoneSpeech, computerReady: Boolean): Engine? = when {
        phone != PhoneSpeech.NONE -> Engine.PHONE
        computerReady -> Engine.COMPUTER
        else -> null
    }

    /** The saved choice for a picked engine: the computer's Whisper first (the phone still covers it when it is away), or only this phone. */
    fun choice(engine: Engine) = if (engine == Engine.PHONE) EngineChoice.PHONE else EngineChoice.COMPUTER_FIRST

    /** Which language state decides whether the phone row says it downloads first. */
    fun needsDownload(engine: Engine?, phone: PhoneSpeech) = engine == Engine.PHONE && phone == PhoneSpeech.DOWNLOAD

    /** A recognizer's language for the support check: the user's pick, else the phone's own. */
    fun language(picked: String): String = picked.ifBlank { Locale.getDefault().toLanguageTag() }

    /** Whether [language] ("en-US") is among [tags], by language and, when both name one, region. */
    fun covers(tags: List<String>, language: String): Boolean {
        val want = Locale.forLanguageTag(language.replace('_', '-'))
        return tags.any { tag ->
            val have = Locale.forLanguageTag(tag.replace('_', '-'))
            have.language == want.language && (want.country.isEmpty() || have.country.isEmpty() || have.country == want.country)
        }
    }

    /** From the recognizer's answer: ready when installed (or only an online service knows it), a download when the phone can fetch it. */
    fun phoneSpeech(installed: List<String>, supported: List<String>, language: String): PhoneSpeech = when {
        covers(installed, language) -> PhoneSpeech.READY
        covers(supported, language) -> PhoneSpeech.DOWNLOAD
        else -> PhoneSpeech.READY
    }
}

/** The phone's speech recognizer, asked about (and told to download) the language's on-device model. Main thread only. */
class PhoneSpeechModel(context: Context) {
    private val app = context.applicationContext

    private fun recognizer(): SpeechRecognizer =
        if (Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(app)) SpeechRecognizer.createOnDeviceSpeechRecognizer(app)
        else SpeechRecognizer.createSpeechRecognizer(app)

    private fun intent(language: String) = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
    }

    suspend fun state(language: String): PhoneSpeech {
        if (!SpeechRecognizer.isRecognitionAvailable(app)) return PhoneSpeech.NONE
        // Before Android 13 the phone cannot say; its recognizer fetches what it needs itself.
        if (Build.VERSION.SDK_INT < 33) return PhoneSpeech.READY
        val sr = recognizer()
        return try {
            suspendCancellableCoroutine { cont ->
                cont.invokeOnCancellation { runCatching { sr.destroy() } }
                sr.checkRecognitionSupport(intent(language), ContextCompat.getMainExecutor(app), object : RecognitionSupportCallback {
                    override fun onSupportResult(support: RecognitionSupport) {
                        if (!cont.isActive) return
                        val s = FirstUse.phoneSpeech(support.installedOnDeviceLanguages, support.supportedOnDeviceLanguages + support.pendingOnDeviceLanguages, language)
                        // Downloading from the app needs Android 14; before that the phone fetches the model itself.
                        cont.resume(if (s == PhoneSpeech.DOWNLOAD && Build.VERSION.SDK_INT < 34) PhoneSpeech.READY else s)
                    }
                    override fun onError(error: Int) { if (cont.isActive) cont.resume(PhoneSpeech.READY) }
                })
            }
        } finally { runCatching { sr.destroy() } }
    }

    /** Downloads the language's model, reporting percent when the phone does; throws when it cannot. */
    suspend fun download(language: String, onProgress: (Int) -> Unit) {
        if (Build.VERSION.SDK_INT < 34) throw IllegalStateException("This phone downloads speech languages in its own settings.")
        val sr = recognizer()
        try {
            suspendCancellableCoroutine<Unit> { cont ->
                cont.invokeOnCancellation { runCatching { sr.destroy() } }
                sr.triggerModelDownload(intent(language), ContextCompat.getMainExecutor(app), object : ModelDownloadListener {
                    override fun onProgress(completedPercent: Int) = onProgress(completedPercent)
                    override fun onScheduled() = Unit
                    override fun onSuccess() { if (cont.isActive) cont.resume(Unit) }
                    override fun onError(error: Int) { if (cont.isActive) cont.resumeWithException(IllegalStateException("The speech language could not be downloaded (error $error).")) }
                })
            }
        } finally { runCatching { sr.destroy() } }
    }
}
