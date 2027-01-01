package com.nekko.android.voice

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FirstUseTest {
    @Test fun `the phone is chosen when it can listen, else the computer when ready`() {
        assertEquals(Engine.PHONE, FirstUse.defaultEngine(PhoneSpeech.READY, true))
        assertEquals(Engine.PHONE, FirstUse.defaultEngine(PhoneSpeech.DOWNLOAD, false))
        assertEquals(Engine.COMPUTER, FirstUse.defaultEngine(PhoneSpeech.NONE, true))
        assertNull(FirstUse.defaultEngine(PhoneSpeech.NONE, false))
    }

    @Test fun `only the phone row downloads`() {
        assertTrue(FirstUse.needsDownload(Engine.PHONE, PhoneSpeech.DOWNLOAD))
        assertFalse(FirstUse.needsDownload(Engine.COMPUTER, PhoneSpeech.DOWNLOAD))
        assertFalse(FirstUse.needsDownload(Engine.PHONE, PhoneSpeech.READY))
    }

    @Test fun `a language is installed, downloadable, or left to the phone`() {
        assertEquals(PhoneSpeech.READY, FirstUse.phoneSpeech(listOf("en-US"), listOf("ja-JP"), "en-US"))
        assertEquals(PhoneSpeech.DOWNLOAD, FirstUse.phoneSpeech(listOf("en-US"), listOf("ja-JP"), "ja-JP"))
        assertEquals(PhoneSpeech.READY, FirstUse.phoneSpeech(emptyList(), emptyList(), "ja-JP"))
        assertTrue(FirstUse.covers(listOf("en"), "en-GB"))
        assertFalse(FirstUse.covers(listOf("en-US"), "en-GB"))
    }
}
