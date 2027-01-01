package com.nekko.protocol

import java.net.URI

/** A reply's inline preview. Classification is pure; only the UI can open a destination. */
sealed interface MarkdownPreview {
    data class Local(val link: ChatPreviewLink) : MarkdownPreview
    data class External(val url: String, val host: String, val github: GitHub? = null) : MarkdownPreview
    data class Embedded(val mime: String, val base64: String) : MarkdownPreview

    data class GitHub(val repo: String, val number: String, val pull: Boolean)

    companion object {
        private val githubPath = Regex("/[A-Za-z0-9_.-]+/([A-Za-z0-9_.-]+)/(pull|issues)/([1-9][0-9]*)/?")
        private const val MAX_BASE64 = 352 * 1024
        private val imageTypes = setOf("image/png", "image/jpeg", "image/webp", "image/gif")

        /** [base] is the chat's folder on the computer: relative links and named code-span paths resolve against it. */
        fun of(span: Markdown.Span, base: String? = null): MarkdownPreview? {
            if (span.url == null && Markdown.Style.CODE in span.styles && !span.image) {
                return ChatArtifacts.namedLink(span.text, base)?.let(::Local)
            }
            val url = span.url ?: return null
            if (span.image && url.startsWith("data:", ignoreCase = true)) return embedded(url)
            ChatLinks.link(span.text, url, base)?.let { return Local(it) }
            if (ChatLinks.classify(url) !is ChatLinkTarget.Web) return null
            val uri = runCatching { URI(url) }.getOrNull() ?: return null
            val host = uri.host?.lowercase() ?: return null
            val github = if (host == "github.com" && uri.userInfo == null && uri.port == -1) {
                githubPath.matchEntire(uri.rawPath)?.destructured?.let { (repo, type, number) ->
                    GitHub(repo, number, type == "pull")
                }
            } else null
            return External(url, host, github.takeUnless { span.image })
        }

        private fun embedded(url: String): Embedded? {
            val comma = url.indexOf(',')
            if (comma !in 6..32 || url.length - comma - 1 !in 1..MAX_BASE64) return null
            val header = url.substring(5, comma).lowercase()
            val mime = header.removeSuffix(";base64")
            if (header == mime || mime !in imageTypes) return null
            return Embedded(mime, url.substring(comma + 1))
        }
    }
}
