package com.nekko.android.voice

import com.nekko.protocol.Interpret
import org.junit.Assert.assertEquals
import org.junit.Test

class TalkLanguageTest {
    private val enJa = Interpret("en", "ja")

    @Test fun `the reply is in the other language of what was heard`() {
        assertEquals("ja", TalkLanguage.replyLanguage(enJa, "anything", heard = "en"))
        assertEquals("en", TalkLanguage.replyLanguage(enJa, "anything", heard = "ja"))
    }

    @Test fun `without detection the reply's letters say which language it is`() {
        assertEquals("ja", TalkLanguage.replyLanguage(enJa, "食べない方がいいものはありますか？", heard = null))
        assertEquals("en", TalkLanguage.replyLanguage(enJa, "Please avoid alcohol today.", heard = null))
        assertEquals("ko", TalkLanguage.replyLanguage(Interpret("en", "ko"), "안녕하세요", null))
        assertEquals("ru", TalkLanguage.replyLanguage(Interpret("ru", "en"), "Привет", null))
    }

    @Test fun `two languages in one script alternate`() {
        val enEs = Interpret("en", "es")
        assertEquals("en", TalkLanguage.replyLanguage(enEs, "Where is the station?", null, previous = "es"))
        assertEquals("es", TalkLanguage.replyLanguage(enEs, "¿Dónde está la estación?", null, previous = "en"))
    }
}
