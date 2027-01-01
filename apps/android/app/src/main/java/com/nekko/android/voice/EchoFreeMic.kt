package com.nekko.android.voice

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.os.Build
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import java.io.IOException
import kotlin.concurrent.thread

/**
 * The microphone with the phone's own voice taken out, as a pipe the speech recognizer reads, so Talk can hear the
 * person while a reply is read. Android 13 and later, on phones with echo cancellation. Audio is never kept.
 */
internal class EchoFreeMic(private val sound: Sound, private val onLevel: (Float) -> Unit) : AutoCloseable {
    /** Where the samples come from: the microphone, or a test's recording. */
    interface Sound : AutoCloseable {
        /** Blocks until there are samples; how many, or nothing more when it is not positive. */
        fun read(into: ShortArray): Int
    }

    private val pipe = ParcelFileDescriptor.createPipe()
    val source: ParcelFileDescriptor get() = pipe[0]
    @Volatile private var open = true
    /** When the write that has not returned yet began, else 0. */
    @Volatile private var writing = 0L

    /** Nobody reads the pipe: this phone's recognizer opens a microphone of its own instead. */
    val ignored: Boolean get() = writing.let { it != 0L && SystemClock.elapsedRealtime() - it > IGNORED_MS }

    init {
        thread(name = "talk-mic") {
            val samples = ShortArray(Wav.SAMPLE_RATE / 10)
            val bytes = ByteArray(samples.size * 2)
            try {
                ParcelFileDescriptor.AutoCloseOutputStream(pipe[1]).use { out ->
                    while (open) {
                        val got = sound.read(samples)
                        if (got <= 0) break
                        for (i in 0 until got) {
                            bytes[i * 2] = samples[i].toByte()
                            bytes[i * 2 + 1] = (samples[i].toInt() shr 8).toByte()
                        }
                        onLevel(Wav.level(samples, got))
                        writing = SystemClock.elapsedRealtime()
                        out.write(bytes, 0, got * 2)
                        writing = 0
                    }
                }
            } catch (_: IOException) { // The recognizer has what it needs and closed its end.
            } finally {
                sound.close()
            }
        }
    }

    /** The person stopped talking: the audio ends here, which is what makes the recognizer answer. */
    fun end() { open = false }

    override fun close() {
        open = false
        // Ends a write nobody reads.
        runCatching { source.close() }
    }

    companion object {
        /** The pipe holds two seconds; a write waiting this long on top of that has no reader. */
        private const val IGNORED_MS = 1_500L

        fun supported(): Boolean = Build.VERSION.SDK_INT >= 33 && AcousticEchoCanceler.isAvailable()

        /** Null when the microphone cannot be opened this way. The caller holds RECORD_AUDIO. */
        @SuppressLint("MissingPermission")
        fun open(onLevel: (Float) -> Unit): EchoFreeMic? {
            val least = AudioRecord.getMinBufferSize(Wav.SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
            if (least <= 0) return null
            val record = AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, Wav.SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(least, Wav.SAMPLE_RATE / 5 * 2))
            if (record.state != AudioRecord.STATE_INITIALIZED) { record.release(); return null }
            val canceler = AcousticEchoCanceler.create(record.audioSessionId)?.apply { enabled = true }
            record.startRecording()
            return EchoFreeMic(object : Sound {
                override fun read(into: ShortArray) = record.read(into, 0, into.size)
                override fun close() {
                    runCatching { record.stop() }
                    runCatching { canceler?.release() }
                    record.release()
                }
            }, onLevel)
        }
    }
}
