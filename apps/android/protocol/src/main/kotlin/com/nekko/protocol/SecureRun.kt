package com.nekko.protocol

/**
 * A reply's `secure-run` block (spec/chat/secure-run-card.md), read only to show it: the twin of the iPhone's
 * `SecureRun.swift`. The values are entered on the computer the chat runs on, whose engine
 * (`crates/nekko-tools/src/secure_run.rs`) is what checks a block and refuses one, so this reader is looser than it.
 */
data class SecureRun(
    val title: String,
    val asks: List<Ask>,
    /** The program and its arguments as written, without the text it gets as input. */
    val command: String,
) {
    enum class Kind { FILE, SECRET, TEXT, HYPERGATE }

    /** Something the command needs. For [Kind.HYPERGATE], the label is the key's id there. */
    data class Ask(val kind: Kind, val label: String)

    /** A stretch of the command; [blank] stands for a value, by its name. */
    data class Part(val text: String, val blank: Boolean = false)

    /** How the person ended it, read from the message their computer sent. */
    sealed interface Outcome {
        data object Worked : Outcome
        data class Failed(val code: Int?) : Outcome
        data object Skipped : Outcome
        data object Stopped : Outcome
    }

    /** The command cut at its blanks, `{{NAME}}` and `{{NAME.path}}`, each shown as its name. */
    val parts: List<Part> get() {
        val out = ArrayList<Part>()
        var at = 0
        for (m in BLANK.findAll(command)) {
            if (at < m.range.first) out += Part(command.substring(at, m.range.first))
            out += Part(m.groupValues[1], blank = true)
            at = m.range.last + 1
        }
        if (at < command.length) out += Part(command.substring(at))
        return out
    }

    /**
     * How this card ended, from what the person [said] after the reply. A failure can be tried again on the
     * computer, so it stands only until something later ends the card.
     */
    fun outcome(said: List<String>): Outcome? {
        val found = said.mapNotNull(::outcome)
        return found.firstOrNull { it !is Outcome.Failed } ?: found.lastOrNull()
    }

    private fun outcome(message: String): Outcome? {
        val first = message.lineSequence().first()
        return when (first) {
            "Ran: $title. It worked." -> Outcome.Worked
            "Skipped: $title." -> Outcome.Skipped
            "Stopped: $title." -> Outcome.Stopped
            "Ran: $title. It failed." -> Outcome.Failed(null)
            else -> {
                val start = "Ran: $title. It failed with exit code "
                if (!first.startsWith(start) || !first.endsWith(".")) null
                else first.removePrefix(start).removeSuffix(".").toIntOrNull()?.let { Outcome.Failed(it) }
            }
        }
    }

    companion object {
        private const val MOST_BYTES = 8192
        private val BLANK = Regex("""\{\{\s*([A-Za-z_][A-Za-z0-9_]*)(?:\.path)?\s*\}\}""")
        private val LINK = Regex("""(?:^|\s+)\(?https://\S+$""")
        private val SOURCE = Regex("""(?:^|\s+)from\s+[A-Za-z_][A-Za-z0-9_]*\s+\S*\*\S*$""")
        /** Characters that can hide or reorder what the card shows. */
        private val HIDES = Regex("[\\x00-\\x08\\x0B-\\x1F\\x7F-\\x9F\\u00AD\\u061C\\u180E\\u200B-\\u200F\\u2028-\\u202E\\u2060-\\u206F\\uFE00-\\uFE0F\\uFEFF\\uFFF9-\\uFFFB\\x{E0000}-\\x{E01EF}]")

        fun isFence(language: String): Boolean = language.trim().equals("secure-run", ignoreCase = true)

        /** The block's body, or null when it does not read as one, so it shows as code instead. */
        fun parse(body: String): SecureRun? {
            if (body.toByteArray().size > MOST_BYTES) return null
            val text = body.replace("\r\n", "\n").trim()
            if (HIDES.containsMatchIn(text)) return null
            val lines = text.split("\n").map { it.trim() }
            val title = lines.first()
            if (title.isEmpty() || keyword(title) != null) return null
            val asks = ArrayList<Ask>()
            var command: String? = null
            for (line in lines.drop(1)) {
                if (line.isEmpty()) continue
                val (word, rest) = keyword(line) ?: return null
                when (word) {
                    "input" -> break
                    "run" -> {
                        if (command != null || rest.isEmpty()) return null
                        command = rest
                    }
                    "use" -> asks += Ask(Kind.HYPERGATE, rest.split(' ', '\t').first().ifEmpty { return null })
                    else -> {
                        val name = rest.substringBefore(':').trim().ifEmpty { return null }
                        val kind = Kind.valueOf(word.uppercase(java.util.Locale.ROOT))
                        asks += Ask(kind, label(rest.substringAfter(':'), kind).ifEmpty { name })
                    }
                }
            }
            if (command == null || asks.isEmpty()) return null
            return SecureRun(title, asks, command)
        }

        /**
         * What the person said after the reply [id], oldest first. A watch's wake-up never reads as an outcome,
         * so it needs no filter.
         */
        fun saidAfter(blocks: List<Block>, id: String): List<String> =
            blocks.dropWhile { it.id != id || it !is Block.Assistant }.drop(1).filterIsInstance<Block.User>().map { it.text }

        /** A line's first word when the block knows it. A title such as "Run the release" or "text me" is neither. */
        private fun keyword(line: String): Pair<String, String>? {
            val end = line.indexOfFirst { it.isWhitespace() }.let { if (it < 0) line.length else it }
            val word = line.substring(0, end)
            val rest = line.substring(end).trim()
            return when (word) {
                "input" -> (word to rest).takeIf { rest.isEmpty() }
                "file", "secret", "text" -> (word to rest).takeIf { ':' in rest }
                "use", "run" -> word to rest
                else -> null
            }
        }

        /** The words of a label, without where to get the value or which file's name it comes from. */
        private fun label(text: String, kind: Kind): String {
            val all = text.trim()
            var words = all.replace(LINK, "").trim()
            // `OpenAI key (from https://...)`: the link was the end of an aside.
            val open = words.lastIndexOf('(')
            if (words != all && open >= 0 && ')' !in words.substring(open)) words = words.substring(0, open).trim()
            return if (kind == Kind.TEXT) words.replace(SOURCE, "").trim() else words
        }
    }
}
