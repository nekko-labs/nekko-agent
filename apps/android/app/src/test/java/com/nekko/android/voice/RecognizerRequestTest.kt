package com.nekko.android.voice

import android.speech.RecognizerIntent
import com.nekko.protocol.Interpret
import org.junit.Assert.*
import org.junit.Test

class RecognizerRequestTest {
    private val hints = listOf("Nekko", "trailmix")

    @Test fun `hints bias the recognizer from Android 13`() {
        assertEquals(hints, RecognizerRequest.extras(Listening("en-US", hints), 33)[RecognizerIntent.EXTRA_BIASING_STRINGS])
        assertNull(RecognizerRequest.extras(Listening("en-US", hints), 32)[RecognizerIntent.EXTRA_BIASING_STRINGS])
        assertNull(RecognizerRequest.extras(Listening("en-US", emptyList()), 36)[RecognizerIntent.EXTRA_BIASING_STRINGS])
    }

    @Test fun `a translating chat may be heard in either language from Android 14`() {
        val pair = Interpret("en", "ja")
        val on = RecognizerRequest.extras(Listening("en-US", hints, pair), 34)
        assertEquals(true, on[RecognizerIntent.EXTRA_ENABLE_LANGUAGE_DETECTION])
        assertEquals(listOf("en", "ja"), on[RecognizerIntent.EXTRA_LANGUAGE_DETECTION_ALLOWED_LANGUAGES])
        assertEquals("en-US", on[RecognizerIntent.EXTRA_LANGUAGE])
        val older = RecognizerRequest.extras(Listening("en-US", hints, pair), 33)
        assertNull(older[RecognizerIntent.EXTRA_ENABLE_LANGUAGE_DETECTION])
        // The phone's own language leads when it is one of the two, else the first of the pair.
        assertEquals("en", RecognizerRequest.extras(Listening("de", emptyList(), pair), 34)[RecognizerIntent.EXTRA_LANGUAGE])
    }

    @Test fun `a plain chat asks for no detection`() {
        assertNull(RecognizerRequest.extras(Listening("en-US", hints), 36)[RecognizerIntent.EXTRA_ENABLE_LANGUAGE_DETECTION])
        assertEquals("ja-JP", RecognizerRequest.tag("ja_JP"))
    }
}
