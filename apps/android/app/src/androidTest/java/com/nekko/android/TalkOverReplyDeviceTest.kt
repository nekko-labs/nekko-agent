package com.nekko.android

import android.Manifest
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.test.platform.app.InstrumentationRegistry
import com.nekko.android.voice.ConversationAudio
import com.nekko.android.voice.EchoFreeMic
import com.nekko.android.voice.Listening
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Talk over a reply, against the phone's own recognizer and voice: a recording stands in for the microphone, so no
 * sound is made or heard. Skipped where the phone has no English speech installed.
 */
class TalkOverReplyDeviceTest {
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val app = inst.targetContext

    @Test fun wordsAreHeardWhileAReplyIsReadAndHushStopsIt() {
        assumeTrue(android.os.Build.VERSION.SDK_INT >= 33)
        inst.uiAutomation.grantRuntimePermission(app.packageName, Manifest.permission.RECORD_AUDIO)
        val speech = synthesize("Start with the Android changes first")
        assumeTrue(speech != null)
        runBlocking {
            withContext(Dispatchers.Main) {
                val audio = ConversationAudio(app, {}, true) { level -> EchoFreeMic(Recording(speech!!), level) }
                assumeTrue(audio.available())
                val partials = mutableListOf<String>()
                var spokenTo = 0
                audio.onWord = { spokenTo = it }
                val reading = async { audio.speak("One two three four five six seven eight nine ten. ".repeat(6), "en-US") }
                val heard = withTimeout(20_000) {
                    audio.capture(Listening("en-US"), onPartial = { partials += it; if (partials.size == 1) audio.hush() }, overReplies = true)
                }
                withTimeout(2_000) { reading.await() }
                audio.close()
                assumeTrue("no English speech on this phone", partials.isNotEmpty() || heard.isNotEmpty())
                assertEquals("start with the android changes first", heard.lowercase())
                assertTrue("live words came first", partials.first().length < heard.length)
                assertTrue("the reply was cut off", spokenTo < 250)
                assertTrue(audio.overlaps)
            }
        }
    }

    /** A second of quiet, the words, then quiet, at the pace of a microphone. */
    private class Recording(private val words: ShortArray) : EchoFreeMic.Sound {
        private var at = -16_000
        override fun read(into: ShortArray): Int {
            Thread.sleep(into.size / 16L)
            for (i in into.indices) into[i] = words.getOrElse(at + i) { 0 }
            at += into.size
            return into.size
        }
        override fun close() = Unit
    }

    private fun synthesize(text: String): ShortArray? {
        val ready = CountDownLatch(1); val made = CountDownLatch(1)
        val tts = TextToSpeech(app) { ready.countDown() }
        try {
            ready.await(20, TimeUnit.SECONDS)
            tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(id: String?) = Unit
                override fun onDone(id: String?) = made.countDown()
                @Deprecated("Android legacy callback")
                override fun onError(id: String?) = made.countDown()
            })
            val file = File(app.cacheDir, "talk-over-reply.wav")
            if (tts.synthesizeToFile(text, null, file, "words") != TextToSpeech.SUCCESS) return null
            made.await(30, TimeUnit.SECONDS)
            val bytes = file.readBytes(); file.delete()
            if (bytes.size < 1_000) return null
            val rate = ByteBuffer.wrap(bytes, 24, 4).order(ByteOrder.LITTLE_ENDIAN).int
            val pcm = ByteBuffer.wrap(bytes, 44, bytes.size - 44).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
            return ShortArray((pcm.remaining() * 16_000L / rate).toInt()) { pcm.get((it.toLong() * rate / 16_000).toInt()) }
        } finally { tts.shutdown() }
    }
}
