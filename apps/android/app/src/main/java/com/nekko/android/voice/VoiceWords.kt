package com.nekko.android.voice

import com.nekko.protocol.VoiceWord
import java.util.Locale

/**
 * The names speech should spell the user's way, as a Kotlin twin of `fix` in
 * crates/nekkod/src/voice_vocab.rs (packages/shared/fixtures/voice-words.json pins them together).
 * The user's own words replace what was misheard, also when it was heard as separate words
 * ("trail mix" becomes "trailmix"), but never across a sentence or a comma; a picked-up name only
 * gets its capitals right.
 */
object VoiceWords {
    /** The most separate words one name can be heard as. */
    private const val MAX_JOIN = 5

    /** Letters and digits only, lowercased: what two spellings of a name share. */
    private fun key(s: String): String {
        val out = StringBuilder()
        s.codePoints().filter { Character.isLetterOrDigit(it) }.forEach { out.append(String(Character.toChars(it)).lowercase(Locale.ROOT)) }
        return out.toString()
    }

    /** Written without spaces between words (kana, han), so it is matched as plain text. */
    private fun unspaced(s: String) = s.codePoints().anyMatch { it in 0x3040..0x30FF || it in 0x3400..0x9FFF }

    private class Name(val text: String, val joins: Boolean)

    fun fix(text: String, own: List<VoiceWord>, learned: List<String>): String {
        var out = text
        val names = HashMap<String, Name>()
        for (name in learned) names[key(name)] = Name(name, false)
        for (word in own) names[key(word.text)] = Name(word.text, true)
        for (word in own) for (heard in word.heard) {
            if (unspaced(heard)) out = out.replace(heard, word.text) else names[key(heard)] = Name(word.text, true)
        }
        names.remove("")
        if (names.isEmpty()) return out

        // Each run of letters and digits, as index ranges.
        val spans = ArrayList<IntRange>()
        var start = -1
        var i = 0
        while (i < out.length) {
            val cp = out.codePointAt(i)
            val width = Character.charCount(cp)
            if (Character.isLetterOrDigit(cp)) { if (start < 0) start = i }
            else if (start >= 0) { spans += start until i; start = -1 }
            i += width
        }
        if (start >= 0) spans += start until out.length

        val fixed = StringBuilder(out.length)
        var at = 0
        var s = 0
        while (s < spans.size) {
            var hit: Triple<Int, Name, Int>? = null
            val joined = StringBuilder()
            for (n in 0 until minOf(MAX_JOIN, spans.size - s)) {
                val span = spans[s + n]
                // Only a space or a hyphen joins two words of one name.
                if (n > 0 && !out.substring(spans[s + n - 1].last + 1, span.first).all { it == ' ' || it == '-' }) break
                joined.append(key(out.substring(span.first, span.last + 1)))
                val name = names[joined.toString()]
                if (name != null && (n == 0 || name.joins)) hit = Triple(n, name, span.last + 1)
            }
            val found = hit
            if (found == null) { s++; continue }
            val (n, name, to) = found
            val from = spans[s].first
            val was = out.substring(from, to)
            fixed.append(out, at, from)
            // A lowercase name keeps the capital a sentence gave it.
            val same = was.lowercase(Locale.ROOT) == name.text && was.drop(1).none { it.isUpperCase() }
            fixed.append(if (same) was else name.text)
            at = to
            s += n + 1
        }
        fixed.append(out, at, out.length)
        return fixed.toString()
    }

    /** The names as hints for a recognizer: the app's own, the user's, then the picked-up ones. */
    fun hints(own: List<VoiceWord>, learned: List<String>): List<String> {
        val seen = HashSet<String>()
        return (listOf("Nekko") + own.map { it.text } + learned).filter { seen.add(it.lowercase(Locale.ROOT)) }
    }
}
