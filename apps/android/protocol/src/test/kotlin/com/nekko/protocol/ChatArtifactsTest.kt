package com.nekko.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatArtifactsTest {
    private val base = "/Users/a/proj"

    private fun paths(text: String, b: String? = base) =
        ChatArtifacts.references(text, b).map { (it.target as? ChatPreviewLink.Target.Artifact)?.path ?: it.original }

    @Test fun aCodeSpanNamingOnePageImageOrPdfIsNamed() {
        for (ok in listOf("reports/x-design.html", "./a.htm", "../b.svg", "/abs/c.png", "C:\\d\\e.jpg", "C:/d/e.jpeg", "f.gif", "g.webp", "h.pdf", "file:///Users/a/x.html")) {
            assertEquals(ok, ok, ChatArtifacts.namedOutputPath("  $ok "))
        }
        for (no in listOf("AGENTS.md", "package.json", "npm run build", "https://x.com/a.html", "a.html.bak", "b.html5", "src/main.ts", "x.html and y.html", "file://server/share/a.html")) {
            assertNull(no, ChatArtifacts.namedOutputPath(no))
        }
    }

    @Test fun relativeNamesResolveAgainstTheChatFolderAndStayTextWithoutOne() {
        assertEquals(listOf("/Users/a/proj/reports/x.html"), paths("Made `reports/x.html`."))
        assertEquals(listOf("/Users/a/x.png"), paths("See [it](../x.png)."))
        assertEquals(listOf("/Users/a/proj/a b/x.html"), paths("[d](<a b/x.html>)"))
        assertEquals(emptyList<String>(), paths("Made `reports/x.html` and [it](reports/y.html).", null))
        assertEquals(listOf("C:/w/p/x.html"), paths("`x.html`", "C:\\w\\p"))
        assertEquals(emptyList<String>(), paths("[a](#top) [b](mailto:x@y.z) [c](//host/x.html) [d](javascript:x.html)"))
    }

    @Test fun bareProseNeedsAFolderAndNeverPartOfAUrl() {
        assertEquals(listOf("/Users/a/proj/reports/strip.html"), paths("Saved to reports/strip.html."))
        assertEquals(emptyList<String>(), paths("Edit index.html please, or visit https://x.com/a/b.html now, or a/b.html5 and a/b.html.bak"))
        assertEquals(listOf("/tmp/p.png"), paths("wrote /tmp/p.png"))
    }

    @Test fun codeFencesNameNothingAndNamedIsClearedWhenLinked() {
        assertEquals(emptyList<String>(), paths("```\nreports/x.html\n```\ny"))
        val named = ChatArtifacts.references("Made `reports/x.html`.", base).single()
        assertTrue(named.named)
        val linked = ChatArtifacts.references("Made `reports/x.html`, see [it](reports/x.html).", base).single()
        assertFalse(linked.named)
        assertEquals(1, ChatArtifacts.references("`a/x.html` a/x.html /Users/a/proj/a/x.html", base).size)
    }

    @Test fun readingOrderMixesLinksNamesAndLoopback() {
        val refs = ChatArtifacts.references("`a/one.html` then [two](a/two.png) then <http://localhost:5173/x>", base)
        assertEquals(listOf("one.html", "two.png", "localhost:5173"), refs.map { it.detail })
        assertTrue(refs[2].isLoopback)
        assertEquals("Live preview", "Live preview")
    }

    @Test fun cardsSitAfterTheFirstBlockThatNamesTheirFile() {
        val text = "Intro.\n\nI made `a/one.html` for you.\n\n- first\n- see [two](a/two.png)\n\nLater `a/one.html` again, and `a/three.pdf`."
        val blocks = MarkdownParser.blocks(text)
        val all = ChatArtifacts.references(text, base)
        val plan = ChatArtifacts.placement(blocks, all, base)
        assertEquals(blocks.size, plan.size)
        assertEquals(listOf(emptyList(), listOf("one.html"), listOf("two.png"), listOf("three.pdf")), plan.map { cards -> cards.map { it.detail } })
    }

    @Test fun markdownPreviewMakesChipsOfNamedAndRelativeLinks() {
        val spans = Markdown.inline("Made `a/x.html` and [it](a/y.png), run `npm test`.", rich = true)
        val chips = spans.map { MarkdownPreview.of(it, base) }
        assertEquals(listOf("x.html", "y.png"), chips.filterIsInstance<MarkdownPreview.Local>().map { it.link.detail })
        assertTrue((chips.filterIsInstance<MarkdownPreview.Local>().first().link).named)
        assertTrue(spans.map { MarkdownPreview.of(it, null) }.none { it is MarkdownPreview.Local })
    }

    @Test fun libraryMatchIgnoresCaseAndPrefersTheChatsComputer() {
        fun e(dev: String, name: String, path: String, at: Double = 1.0) =
            LibraryEntry(LibraryRecords.key(dev, path), dev, name, path, "t", "design", "", at, 1, false, true)
        val a = e("d1", "Mac", "/Users/a/Proj/x.html", 5.0)
        val b = e("d2", "PC", "C:/Users/a/Proj/x.html", 9.0)
        val c = e("d2", "PC", "/Users/a/Proj/x.html", 9.0)
        assertEquals(a, ChatArtifacts.libraryEntry(listOf(a), "/users/a/proj/X.HTML", null, null))
        assertEquals(c, ChatArtifacts.libraryEntry(listOf(a, c), "/Users/a/proj/x.html", "d2", null))
        assertEquals(a, ChatArtifacts.libraryEntry(listOf(a, c), "/Users/a/proj/x.html", "zz", "mac"))
        assertEquals(b, ChatArtifacts.libraryEntry(listOf(a, b), "c:\\users\\a\\proj\\x.html", null, null))
        assertNull(ChatArtifacts.libraryEntry(listOf(a), "/other.html", null, null))
        // In place of the computer's own file, only a copy that computer made.
        assertEquals(c, ChatArtifacts.ownCopy(listOf(a, c), "/Users/a/proj/x.html", "account:d2", "Renamed"))
        assertEquals(a, ChatArtifacts.ownCopy(listOf(a, c), "/Users/a/proj/x.html", "paired", "mac"))
        assertNull(ChatArtifacts.ownCopy(listOf(a, c), "/Users/a/proj/x.html", "paired", "Desk"))
    }
}

/** The computer's gate golden (`phone-artifacts.json`): every file a reply links or names that the gate counts, the phone counts too. */
class ChatArtifactsGateGoldenTest {
    @Test fun theGateCountsExactlyWhatTheChipsAndCardsPointAt() {
        val f = java.io.File(System.getenv("NEKKO_REPO_ROOT") ?: "../../..", "crates/nekko-remote/tests/golden/phone-artifacts.json")
        org.junit.Assume.assumeTrue("running outside the monorepo", f.exists())
        val cases = kotlinx.serialization.json.Json.parseToJsonElement(f.readText()).let { it as kotlinx.serialization.json.JsonObject }["links"] as kotlinx.serialization.json.JsonArray
        for (c in cases) {
            val o = c as kotlinx.serialization.json.JsonObject
            val messages = o["messages"] as? kotlinx.serialization.json.JsonArray ?: continue
            val base = (o["base"] as? kotlinx.serialization.json.JsonPrimitive)?.takeIf { it.isString }?.content
            val texts = messages.mapNotNull { m ->
                val mo = m as? kotlinx.serialization.json.JsonObject ?: return@mapNotNull null
                if ((mo["role"] as? kotlinx.serialization.json.JsonPrimitive)?.content != "assistant") null
                else (mo["content"] as? kotlinx.serialization.json.JsonPrimitive)?.takeIf { it.isString }?.content
            }
            val expected = ((o["links"] as kotlinx.serialization.json.JsonObject)["artifacts"] as kotlinx.serialization.json.JsonArray)
                .map { (it as kotlinx.serialization.json.JsonPrimitive).content }
            val refs = texts.flatMap { t -> ChatArtifacts.references(t, base) }
            val got = refs.mapNotNull { (it.target as? ChatPreviewLink.Target.Artifact)?.path }.distinct()
            // A named file the phone offers must be one the gate counts (a chip never points at something refused).
            for (g in refs.filter { it.named }.mapNotNull { (it.target as? ChatPreviewLink.Target.Artifact)?.path }) {
                assertTrue("$g not counted by the gate in ${texts}", g in expected)
            }
            // And every named page, image or PDF the gate counts is one the phone offers.
            for (e in expected) if (Regex("\\.(?:html?|svg|png|jpe?g|gif|webp|pdf)$", RegexOption.IGNORE_CASE).containsMatchIn(e)) {
                assertTrue("$e missing from the phone in ${texts} (base $base): $got", e in got)
            }
        }
    }
}
