package com.nekko.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkdownPreviewTest {
    @Test fun linkedAndBareGitHubTargetsKeepTheirPlaceInProse() {
        val spans = Markdown.inline(
            "Review [**the PR**](https://github.com/org/repo/pull/42#discussion) and <https://github.com/org/repo/issues/5>, then https://github.com/org/repo/pull/8.",
            rich = true,
        )
        assertEquals(listOf("the PR", "https://github.com/org/repo/issues/5", "https://github.com/org/repo/pull/8"), spans.filter { it.url != null }.map { it.text })
        assertEquals(listOf(true, false, true), spans.mapNotNull { (MarkdownPreview.of(it) as? MarkdownPreview.External)?.github?.pull })
        assertEquals(", then ", spans[4].text)
        assertEquals(".", spans.last().text)
    }

    @Test fun onlyTopLevelGitHubPullsAndIssuesAreSpecial() {
        for (url in listOf(
            "https://github.com/org/repo/issues",
            "https://github.com/org/repo/pull/42/files",
            "https://github.com.evil.example/org/repo/pull/42",
            "https://me@github.com/org/repo/issues/2",
        )) {
            assertNull((MarkdownPreview.of(Markdown.Span("label", url = url)) as MarkdownPreview.External).github)
        }
    }

    @Test fun routesLinksAndImagesWithoutOpeningAnything() {
        val markdown = "[Design](<C:/some folder/index.html>) ![Local](/work/art.png) ![Remote](https://example.com/photo) <http://localhost:5173>"
        val spans = Markdown.inline(ChatLinks.linkable(markdown), rich = true).filter { it.url != null }
        assertEquals(listOf(false, true, true, false), spans.map { it.image })
        val (design, local, remote, loopback) = spans.map(MarkdownPreview::of)
        assertEquals(ChatPreviewLink.Target.Artifact("C:/some folder/index.html"), (design as MarkdownPreview.Local).link.target)
        assertEquals(ArtifactKind.IMAGE, (local as MarkdownPreview.Local).link.kind)
        assertEquals("example.com", (remote as MarkdownPreview.External).host)
        assertEquals(ChatPreviewLink.Target.Loopback("http://localhost:5173"), (loopback as MarkdownPreview.Local).link.target)
    }

    @Test fun onlyBoundedRasterDataIsEligibleAndCodeIsInert() {
        assertEquals(MarkdownPreview.Embedded("image/png", "aGVsbG8="), target("data:image/png;base64,aGVsbG8="))
        for (src in listOf(
            "data:image/svg+xml;base64,aGVsbG8=", "data:text/html;base64,aGVsbG8=", "data:image/png,x",
            "data:image/png;base64," + "A".repeat(400_000), "javascript:alert", "file://anotherhost/work/a.png",
            "content://com.example/photos/1", "//example.com/image.png", "http://localhost/image.png",
        )) assertNull(src.take(80), target(src))
        val code = Markdown.inline("`![Photo](https://example.com)` and \\![Alt](javascript:bad)", rich = true)
        assertTrue(Markdown.Style.CODE in code.first().styles)
        assertTrue(code.none { it.image })
        assertTrue(code.all { MarkdownPreview.of(it) == null })
        assertFalse(Markdown.inline("![Photo](https://example.com)").single().image)
        assertEquals("Photo", Markdown.plain("![Photo](https://example.com)"))
    }

    private fun target(url: String) = MarkdownPreview.of(Markdown.Span("img", url = url, image = true))
}
