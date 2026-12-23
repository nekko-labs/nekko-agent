package com.nekko.android.voice

/**
 * A few words of a reply being read aloud, like a subtitle: what was said of them, and what comes next.
 * It moves on by whole pieces, so the words hold still while they are read. The iPhone's twin is `SpokenCaption`.
 */
object SpokenCaption {
    fun at(said: Int, reply: String, limit: Int = 76): Pair<String, String> {
        val mark = said.coerceIn(0, reply.length)
        var start = 0
        while (start < reply.length) {
            val end = pieceEnd(reply, start, limit)
            if (mark < end || end == reply.length) {
                val cut = mark.coerceIn(start, end)
                return reply.substring(start, cut) to reply.substring(cut, end)
            }
            start = end
        }
        return "" to ""
    }

    /** The end of the sentence when it fits, else of the last whole word that does (any character in a language without spaces). */
    private fun pieceEnd(text: String, start: Int, limit: Int): Int {
        var word: Int? = null
        for (i in start until text.length) {
            val c = text[i]
            if (c == '\n' || c in "。！？") return i + 1
            if (c.isWhitespace()) {
                if (i > start && text[i - 1] in ".!?") return i + 1
                word = i + 1
            }
            if (i + 1 - start >= limit) return word ?: if (c.isHighSurrogate() && i + 1 < text.length) i + 2 else i + 1
        }
        return text.length
    }
}
