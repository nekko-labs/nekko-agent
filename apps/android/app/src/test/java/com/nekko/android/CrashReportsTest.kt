package com.nekko.android

import com.nekko.android.feedback.CrashReports
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CrashReportsTest {
    @Test
    fun `the note names the exceptions and the code, never their messages`() {
        val note = CrashReports.write(IllegalStateException("my secret chat", RuntimeException("another secret")))
        assertTrue(note, note.startsWith("Right before it stopped, I: \n\nNekko Agent stopped unexpectedly.\njava.lang.IllegalStateException\n  at com.nekko.android.CrashReportsTest."))
        assertTrue(note, note.contains("\nCaused by java.lang.RuntimeException\n"))
        assertFalse(note, note.contains("secret"))
    }

    @Test
    fun `a huge or circular chain still leaves room to write`() {
        val long = Array(500) { StackTraceElement("com.nekko.android." + "x".repeat(200), "y", "Z.kt", it) }
        val a = RuntimeException().apply { stackTrace = long }
        val b = RuntimeException(a).apply { stackTrace = long }
        a.initCause(b)
        assertEquals(CrashReports.MAX_CHARS, CrashReports.write(a).length)
    }
}
