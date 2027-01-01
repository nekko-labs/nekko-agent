package com.nekko.protocol

// What a reply points at, as the desktop reads it (`apps/desktop/src/renderer/chatArtifacts.ts`, spec
// spec/chat/chat-artifact-cards-and-session-local-documents.md "Outputs a reply only names", #5181): a Markdown link, a
// code span whose whole content is one page, image or PDF path, or a bare path with a folder in prose. Relative paths
// resolve against the chat's folder on the computer; with no folder they stay text. Nothing here reads a file or
// touches the network: it only decides which files a reply names, where their cards sit, and which Library record
// holds one.

object ChatArtifacts {
    /** Outputs worth a preview when a reply only names them: pages, pictures, PDFs. */
    private val OUTPUT_EXT = Regex("""\.(?:html?|svg|png|jpe?g|gif|webp|pdf)$""", RegexOption.IGNORE_CASE)
    private const val OUTPUT_PATH = """(?:[a-z]:[\\/]|\.{1,2}[\\/]|/)?[\w.-]+(?:[\\/][\w.-]+)*\.(?:html?|svg|png|jpe?g|gif|webp|pdf)"""
    private val NAMED = Regex("^$OUTPUT_PATH$", RegexOption.IGNORE_CASE)

    /**
     * A path on its own in prose (`Saved to reports/strip.html.`), never part of a URL or a longer name. It needs a
     * folder: a bare `index.html` in a sentence is talk about a file, not a pointer to one.
     */
    private val BARE_OUTPUT = Regex("""(?<![\w./\\:-])($OUTPUT_PATH)(?![\w/\\-]|\.\w)""", RegexOption.IGNORE_CASE)

    private val FENCE = Regex("```[\\s\\S]*?(?:```|\\z)")
    private val INLINE_CODE = Regex("`[^`\\n]*`")
    private val CODE_SPAN = Regex("`([^`\\n]+)`")
    private val LINK = Regex("""(!?)\[([^\]\n]*)\]\(([^)\n]+)\)""")
    private val ANY_URL = Regex("""\b[a-z][a-z\d+.-]*://[^\s<>"']*""", RegexOption.IGNORE_CASE)
    private val BARE_LOOPBACK = Regex(
        """https?://(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d+[^\s)<>\]"'`]*""",
        RegexOption.IGNORE_CASE,
    )

    /**
     * A code span that is exactly one local page, image or PDF path (`reports/strip-design.html`): the reply names a
     * file it made, so it is a chip. Source files, commands and URLs in code stay code. The text as written, or null.
     */
    fun namedOutputPath(code: String): String? {
        val text = code.trim()
        if (text.startsWith("file:", ignoreCase = true)) {
            val path = ChatLinks.artifactPathOfFileUrl(text) ?: return null
            return if (OUTPUT_EXT.containsMatchIn(path)) text else null
        }
        return if (NAMED.matches(text)) text else null
    }

    /** The preview a code span stands for: a file the reply names, resolved against [base]; null for any other code. */
    fun namedLink(code: String, base: String?): ChatPreviewLink? {
        val named = namedOutputPath(code) ?: return null
        return ChatLinks.link("", named, base, named = true)?.takeIf { it.target is ChatPreviewLink.Target.Artifact }
    }

    /** Same length, so match positions still give the reply's order. */
    private fun blank(s: CharSequence) = buildString(s.length) { s.forEach { append(if (it == '\n') '\n' else ' ') } }

    /**
     * The files and loopback pages a reply points at, once each, in the order it reads. A file a reply only names has
     * [ChatPreviewLink.named] set, until the reply links it somewhere.
     */
    fun references(text: String, base: String?): List<ChatPreviewLink> {
        val out = LinkedHashMap<String, ChatPreviewLink>()
        val source = FENCE.replace(text) { blank(it.value) }
        val prose = INLINE_CODE.replace(source) { blank(it.value) }
        fun add(link: ChatPreviewLink) {
            val previous = out[link.id]
            // Linked anywhere in the reply: a card whether or not the file is there.
            if (previous == null) out[link.id] = link
            else if (previous.named && !link.named) out[link.id] = previous.copy(named = false)
        }
        fun addFile(raw: String, label: String, imageMarkdown: Boolean, named: Boolean) {
            val link = ChatLinks.link(label, raw, base, named) ?: return
            if (link.target !is ChatPreviewLink.Target.Artifact) return
            if (imageMarkdown && link.kind != ArtifactKind.IMAGE) return
            add(link)
        }
        // Every way a reply can point at a file, taken in the order the reply reads.
        val found = mutableListOf<Pair<Int, () -> Unit>>()
        for (m in LINK.findAll(prose)) {
            val label = m.groupValues[2].trim()
            val raw = ChatLinks.destination(m.groupValues[3]).removeSurrounding("<", ">")
            val image = m.groupValues[1].isNotEmpty()
            val live = if (image) null else (ChatLinks.classify(raw) as? ChatLinkTarget.Loopback)
            found += m.range.first to {
                if (live != null) ChatLinks.link(label, raw)?.let(::add) else addFile(raw, label, image, named = false)
            }
        }
        for (m in CODE_SPAN.findAll(source)) {
            val named = namedOutputPath(m.groupValues[1]) ?: continue
            found += m.range.first to { addFile(named, "", imageMarkdown = false, named = true) }
        }
        val plain = LINK.replace(prose) { blank(it.value) }
        for (m in BARE_OUTPUT.findAll(ANY_URL.replace(plain) { blank(it.value) })) {
            val path = m.groupValues[1]
            if ('/' in path || '\\' in path) found += m.range.first to { addFile(path, "", imageMarkdown = false, named = true) }
        }
        for ((_, add) in found.sortedBy { it.first }) add()
        // A bare URL the reply prints (`Server running at http://localhost:5173`).
        for (m in BARE_LOOPBACK.findAll(plain)) {
            ChatLinks.link("", m.value.trimEnd('.', ',', ';', ':', '!', '?'))?.let(::add)
        }
        return out.values.toList()
    }

    /** The Markdown a block is made from, for finding what it names (code blocks name nothing). */
    fun sourceOf(block: MarkdownBlock): String = when (block) {
        is MarkdownBlock.Paragraph -> block.text
        is MarkdownBlock.Heading -> block.text
        is MarkdownBlock.ListBlock -> listSource(block.list)
        is MarkdownBlock.Table -> (listOf(block.table.header) + block.table.rows).joinToString("\n") { it.joinToString(" ") }
        is MarkdownBlock.Quote -> block.blocks.joinToString("\n\n") { sourceOf(it) }
        is MarkdownBlock.Code, MarkdownBlock.Rule -> ""
    }

    private fun listSource(list: MarkdownList): String =
        list.items.joinToString("\n") { item -> (listOf(item.text) + item.children.map(::listSource)).joinToString("\n") }

    /**
     * Where each card sits: after the paragraph, list, heading, table or quote that first names its file, so it reads
     * with the sentence that explains it (desktop #4639). One list per block of [blocks], in order; a card whose file
     * no single block names is added after the last block. [placed] carries the ids across calls for a reply drawn in
     * several sections.
     */
    fun placement(
        blocks: List<MarkdownBlock>,
        all: List<ChatPreviewLink>,
        base: String?,
        placed: MutableSet<String> = mutableSetOf(),
        last: Boolean = true,
    ): List<List<ChatPreviewLink>> {
        val byId = all.associateBy { it.id }
        val out = blocks.map { block ->
            val src = sourceOf(block)
            if (src.isEmpty()) emptyList()
            else references(src, base).mapNotNull { r -> byId[r.id]?.takeIf { placed.add(it.id) } }
        }.toMutableList()
        if (last && out.isNotEmpty()) {
            val rest = all.filter { placed.add(it.id) }
            if (rest.isNotEmpty()) out[out.lastIndex] = out.last() + rest
        }
        return out
    }

    /**
     * The synced copy to show in place of the computer's own file: only one that computer made. Another
     * computer's file at the same path can be a different file.
     */
    fun ownCopy(entries: List<LibraryEntry>, path: String, computerId: String, computerName: String): LibraryEntry? {
        val deviceId = computerId.removePrefix("account:")
        val own = entries.filter { !it.thumbOnly && (it.deviceId == deviceId || computerName.isNotBlank() && it.device.equals(computerName, ignoreCase = true)) }
        return libraryEntry(own, path, deviceId, computerName)
    }

    /**
     * The Library record for the file at [path] on the phone, if it holds one: the path matches case-insensitively
     * (`\` and `/` alike), and when several computers synced the same path the record from the chat's own computer
     * wins, by its id and then by its name. Null when Library has no such file.
     */
    fun libraryEntry(entries: List<LibraryEntry>, path: String, computerId: String?, computerName: String?): LibraryEntry? {
        val wanted = path.replace('\\', '/').lowercase()
        val same = entries.filter { it.path.replace('\\', '/').lowercase() == wanted }
        if (same.size <= 1) return same.firstOrNull()
        return computerId?.let { id -> same.firstOrNull { it.deviceId == id } }
            ?: computerName?.takeIf { it.isNotBlank() }?.let { n -> same.firstOrNull { it.device.equals(n, ignoreCase = true) } }
            ?: same.maxByOrNull { it.modifiedAt }
    }
}
