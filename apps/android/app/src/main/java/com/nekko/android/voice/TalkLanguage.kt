package com.nekko.android.voice

import com.nekko.protocol.Interpret
import java.util.Locale

/** Which language a translated reply is spoken in, so a Japanese reply is read by a Japanese voice. */
object TalkLanguage {
    private fun script(c: Int): String? = when {
        c in 0x3040..0x30FF -> "kana"
        c in 0xAC00..0xD7AF || c in 0x1100..0x11FF -> "hangul"
        c in 0x4E00..0x9FFF || c in 0x3400..0x4DBF -> "han"
        c in 0x0400..0x04FF -> "cyrillic"
        c in 0x0600..0x06FF -> "arabic"
        c in 0x0900..0x097F -> "devanagari"
        Character.isLetter(c) && c < 0x250 -> "latin"
        else -> null
    }

    private val scripts = mapOf(
        "ja" to setOf("kana", "han"), "zh" to setOf("han"), "ko" to setOf("hangul"), "ru" to setOf("cyrillic"),
        "ar" to setOf("arabic"), "hi" to setOf("devanagari"),
    )

    /** The pair's language [reply] is written in, from what the recognizer heard when it says, else from the reply's own letters. */
    fun replyLanguage(pair: Interpret, reply: String, heard: String?, previous: String? = null): String {
        if (heard != null && heard in pair) return pair.other(heard)
        val seen = reply.codePoints().toArray().toList().mapNotNull { script(it) }.groupingBy { it }.eachCount()
        // Kana is Japanese however many han characters stand with it.
        if ("kana" in seen && "ja" in pair) return "ja"
        val top = seen.maxByOrNull { it.value }?.key
        val fits = listOf(pair.a, pair.b).filter { (scripts[it] ?: setOf("latin")).contains(top) }
        if (fits.size == 1) return fits.single()
        // Two languages in the same script (English and Spanish): the reply is the other one from last time.
        return if (previous != null && previous in pair) pair.other(previous) else pair.b
    }

    /** The language a recognizer or speaker is asked for, as a tag: the user's own region when the code is their language. */
    fun locale(code: String): Locale = Locale.forLanguageTag(code).let { l ->
        val own = Locale.getDefault()
        if (own.language == l.language) own else l
    }
}
