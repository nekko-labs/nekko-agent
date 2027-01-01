package com.nekko.android.voice

import android.annotation.SuppressLint
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import com.nekko.protocol.Interpret
import java.util.Locale

/**
 * What the phone's recognizer is asked to listen for: the [language], the user's words as [hints]
 * (the recognizer is biased towards them), and, in a translating chat, the [pair] it may hear either of.
 */
data class Listening(val language: String = "", val hints: List<String> = emptyList(), val pair: Interpret? = null)

object RecognizerRequest {
    /** The extras for [listen] on a phone running [sdk]: hints from Android 13, hearing two languages from Android 14. */
    @SuppressLint("InlinedApi")
    fun extras(listen: Listening, sdk: Int): Map<String, Any> = buildMap {
        put(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        put(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
        val pair = listen.pair
        val spoken = when {
            pair == null -> listen.language
            // The phone's own language leads when it is one of the two.
            tag(listen.language).take(2) in pair -> listen.language
            else -> pair.a
        }
        if (spoken.isNotBlank()) put(RecognizerIntent.EXTRA_LANGUAGE, tag(spoken))
        if (sdk >= 33 && listen.hints.isNotEmpty()) put(RecognizerIntent.EXTRA_BIASING_STRINGS, ArrayList(listen.hints))
        if (sdk >= 34 && pair != null) {
            put(RecognizerIntent.EXTRA_ENABLE_LANGUAGE_DETECTION, true)
            put(RecognizerIntent.EXTRA_LANGUAGE_DETECTION_ALLOWED_LANGUAGES, arrayListOf(tag(pair.a), tag(pair.b)))
        }
    }

    fun intent(listen: Listening, sdk: Int = Build.VERSION.SDK_INT, more: Map<String, Any> = emptyMap()): Intent =
        Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            (extras(listen, sdk) + more).forEach { (k, v) ->
                @Suppress("UNCHECKED_CAST")
                when (v) {
                    is Boolean -> putExtra(k, v)
                    is Int -> putExtra(k, v)
                    is String -> putExtra(k, v)
                    is ArrayList<*> -> putStringArrayListExtra(k, v as ArrayList<String>)
                }
            }
        }

    /** A language code as a tag the recognizer takes ("ja" stays "ja"; a phone's "en_US" becomes "en-US"). */
    fun tag(language: String): String = Locale.forLanguageTag(language.replace('_', '-')).toLanguageTag().let { if (it == "und") language else it }

    /** The language a detection result names, as a bare code ("ja"), or null. */
    @SuppressLint("InlinedApi")
    fun detected(results: Bundle?): String? =
        results?.getString(SpeechRecognizer.DETECTED_LANGUAGE)?.take(2)?.lowercase(Locale.ROOT)?.takeIf { it.length == 2 }
}
