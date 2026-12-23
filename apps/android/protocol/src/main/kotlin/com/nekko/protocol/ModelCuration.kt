package com.nekko.protocol

/**
 * Which of a provider's models the picker shows before "Show more", and in what order: the Kotlin copy of
 * `curateProviderModels` in packages/shared/src/model-curation.ts (the iPhone's `ModelCuration`). Keep in step.
 */
object ModelCuration {
    /** An unrecognized catalog lists this many before "Show more". */
    private const val BROWSE_LIMIT = 4
    private val CLAUDE = listOf("fable", "opus", "sonnet", "haiku")
    private val GEMINI = listOf("hydrogen", "neon", "carbon")

    data class Lists(val featured: List<ModelInfo>, val more: List<ModelInfo>)

    private class Release(val family: Int, val version: List<Int>, val variant: Int, val size: Double = 0.0)
    private class Row(val index: Int, val model: ModelInfo, val chat: Boolean, val rank: Int, val release: Release?)

    /** One account's catalog in two parts; [keep] ids (the pick, stars) never fold away. */
    fun curate(models: List<ModelInfo>, local: Boolean = false, keep: Set<String> = emptySet()): Lists {
        val rows = models.mapIndexed { i, m ->
            val chat = m.id != AUTO_MODEL_ID && isChat(m)
            Row(i, m, chat, rank(m), if (!chat) null else if (local) localRelease(m) else cloudRelease(m))
        }
        val releases = rows.filter { it.release != null }.sortedWith { a, b ->
            val x = a.release!!
            val y = b.release!!
            listOf(
                x.family - y.family, compare(y.version, x.version), y.size.compareTo(x.size), y.variant.compareTo(x.variant), a.index - b.index,
            ).firstOrNull { it != 0 } ?: 0
        }
        // One cloud model per named family; for local Qwen, the sizes of its newest generation.
        val seen = mutableSetOf<Double>()
        val current = releases.filter { r ->
            val release = r.release!!
            if (local && compare(release.version, releases[0].release!!.version) != 0) return@filter false
            val key = if (local) release.size else release.family.toDouble()
            if (local && seen.size >= BROWSE_LIMIT) false else seen.add(key)
        }
        val currentIds = current.map { it.index }.toSet()
        val older = releases.filter { it.index !in currentIds }
        val other = rows.filter { it.release == null }
            .sortedWith(compareByDescending<Row> { it.chat }.thenByDescending { it.rank }.thenBy { it.index })
        val visible = currentIds.toMutableSet()
        if (current.isEmpty() || models.size <= BROWSE_LIMIT) other.take(maxOf(0, BROWSE_LIMIT - current.size)).forEach { visible += it.index }
        val (shown, rest) = (current + older + other).partition { it.index in visible || it.model.id in keep }
        return Lists(shown.map { it.model }, rest.map { it.model })
    }

    /** The `provider::model` keys of past chats, newest first, each once (`recentModelKeys`). */
    fun recent(chats: List<SessionSummary>): List<String> {
        val newest = mutableMapOf<String, Long>()
        for (c in chats) {
            val model = c.modelId?.takeIf { it != AUTO_MODEL_ID } ?: continue
            val key = "${c.providerId ?: continue}::$model"
            newest[key] = maxOf(newest[key] ?: Long.MIN_VALUE, c.updatedAt)
        }
        return newest.entries.sortedWith(compareByDescending<Map.Entry<String, Long>> { it.value }.thenBy { it.key }).map { it.key }
    }

    // Reading a model id

    private fun regex(p: String) = Regex(p, RegexOption.IGNORE_CASE)
    private val DOTTED = regex("""-(\d+)\.(\d+)""")
    private val SNAPSHOT = regex("""[-@](\d{8})(?:$|[-:])""")
    private val GEMINI_NAME = regex("""^gemini[- ](?:(\d+(?:\.\d+)*)[- ])?(hydrogen|neon|carbon)\b""")
    private val PREVIEW_NAME = regex("""preview|experimental|\bexp\b""")
    private val QWEN_NAME = regex("""(?:^|[^\w]|_)qwen[- ]?(\d+(?:\.\d+)*)(?![\d.]|b\b)(?:[-_ :](?:vl[-_ ])?(\d+(?:\.\d+)?)b\b)?""")
    private val NON_CHAT = regex("""(^|[\W_])(whisper|distil-whisper|parakeet|wav2vec|seamless|tts|piper|kokoro|bark|xtts|embed|embedding|bge|gte|e5|nomic-embed|minilm|jina-(embed|clip)|rerank|reranker|colbert|clip|siglip|sd|sdxl|sd3|stable-diffusion|flux|qwen[-_]?image|z[-_]image|hidream|pixart|ltxv|dall-e|dalle|ocr|trocr|paddle|florence|donut|layoutlm|translate|moderation|guard)([\W_]|$)""")

    /** `model-tiers.json`, as its rank (small 2 to frontier 5); the first match wins. */
    private val TIERS = listOf(
        regex("""haiku|gemini[- .0-9]*-hydrogen|mini|nano|flash|lite|\bsmall\b""") to 2,
        regex("""\bgpt[- ]6(?:\.[0-9]+)?[- ]luna\b""") to 2,
        regex("""\bgpt[- ]6(?:\.[0-9]+)?[- ]terra\b""") to 3,
        regex("""\bgpt[- ]6(?:\.[0-9]+)?[- ]sol\b""") to 4,
        regex("""\bgpt[- ]6(?:\.[0-9]+)?[- ]astra\b""") to 5,
        regex("fable") to 5,
        regex("""opus|gemini[- .0-9]*-carbon|gpt-5|o1-pro""") to 4,
        regex("""sonnet|gemini[- .0-9]*-neon|gpt-4[.o]|\bo[13]\b|mixtral""") to 3,
        regex("""(?:^|[^0-9.])(?:[1-9](?:\.[0-9]+)?|1[0-3](?:\.[0-9]+)?)b\b""") to 2,
        regex("""(?:^|[^0-9.])(?:1[4-9]|[2-5][0-9])(?:\.[0-9]+)?b\b""") to 3,
        regex("""(?:^|[^0-9.])(?:[6-9][0-9]|1[0-9]{2})(?:\.[0-9]+)?b\b""") to 4,
        regex("""(?:^|[^0-9.])(?:[2-9][0-9]{2}|[1-9][0-9]{3,})(?:\.[0-9]+)?b\b""") to 5,
    )

    private fun rank(m: ModelInfo): Int = TIERS.firstOrNull { it.first.containsMatchIn("${m.id} ${m.name}") }?.second ?: 0

    private fun isChat(m: ModelInfo): Boolean =
        listOf("image/", "video/", "audio/", "embedding/").none { m.id.startsWith(it) } && !NON_CHAT.containsMatchIn("${m.id} ${m.name}")

    private fun parts(version: String): List<Int> = version.split('.').mapNotNull { it.toIntOrNull() }

    /** Above 0 when [a] is the newer version. */
    private fun compare(a: List<Int>, b: List<Int>): Int {
        for (i in 0 until maxOf(a.size, b.size)) {
            val d = (a.getOrNull(i) ?: 0) - (b.getOrNull(i) ?: 0)
            if (d != 0) return d
        }
        return 0
    }

    private fun cloudRelease(m: ModelInfo): Release? {
        val leaf = m.id.lowercase().substringAfterLast('/')
        // Dotted (OpenRouter) and dash versions (the API), and Claude Code's family aliases.
        val id = Effort.claudeVersion(DOTTED.replace(leaf, "-$1-$2"))
        val family = CLAUDE.indexOf(id?.groupValues?.get(1) ?: leaf)
        if (family >= 0) {
            val version = id?.let { listOf(it.groupValues[2].toIntOrNull() ?: 0, it.groupValues[3].toIntOrNull() ?: 0) }.orEmpty()
            return Release(family, version, SNAPSHOT.find(leaf)?.groupValues?.get(1)?.toIntOrNull() ?: 100_000_000)
        }
        val g = GEMINI_NAME.find(leaf) ?: GEMINI_NAME.find(m.name) ?: return null
        return Release(CLAUDE.size + GEMINI.indexOf(g.groupValues[2].lowercase()), parts(g.groupValues[1]), if (PREVIEW_NAME.containsMatchIn(leaf)) 0 else 1)
    }

    private fun localRelease(m: ModelInfo): Release? {
        // The file or name before its folders. Ollama puts the size in a tag, GGUF and MLX after the generation.
        val path = m.id.split('/', '\\').filter { it.isNotEmpty() }.reversed()
        val matches = (listOf(path.firstOrNull() ?: m.id, m.name) + path.drop(1)).mapNotNull { QWEN_NAME.find(it) }
        val version = parts((matches.firstOrNull() ?: return null).groupValues[1])
        val size = matches.firstOrNull { it.groupValues[2].isNotEmpty() && compare(version, parts(it.groupValues[1])) == 0 }?.groupValues?.get(2)?.toDoubleOrNull()
        return Release(0, version, 0, size ?: 0.0)
    }
}
