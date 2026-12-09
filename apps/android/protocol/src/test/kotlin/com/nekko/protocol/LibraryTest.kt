package com.nekko.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Library record format and the page's gate (#4388, spec/phone/phone-library.md). */
class LibraryTest {
    private val png = "data:image/png;base64,iVBORw0KGgo="
    private fun b64(s: String) = SyncCrypto.base64url(s.toByteArray())
    private fun file(kind: String = "doc", path: String = "/a/b.md", v: Int = 1, data: String? = b64("hi"), thumb: String? = null, device: String = "d1") =
        buildString {
            append("""{"v":$v,"file":{"deviceId":"$device","device":"Mac","path":"${path.replace("\\", "\\\\")}","title":"T","kind":"$kind","chat":"C","modifiedAt":5,"size":2}""")
            if (data != null) append(""","data":"$data"""")
            if (thumb != null) append(""","thumb":"$thumb"""")
            append("}")
        }

    private fun parse(s: String) = LibraryRecords.parse(s.toByteArray())

    @Test fun `a file, a thumbnail only file and a tombstone open`() {
        val f = parse(file(thumb = png)) as LibraryRecord.File
        assertEquals("T", f.entry.title)
        assertEquals("doc", f.entry.kind)
        assertEquals("hi", f.data!!.toString(Charsets.UTF_8))
        assertTrue(f.entry.hasThumb)
        assertEquals(64, f.entry.key.length)
        val t = parse(file(data = null, thumb = png)) as LibraryRecord.File
        assertTrue(t.entry.thumbOnly)
        assertNull(t.data)
        assertEquals(LibraryRecord.Deleted("d1", "/a/b.md"), parse("""{"v":1,"deleted":true,"deletedAt":1,"deviceId":"d1","path":"/a/b.md"}"""))
    }

    @Test fun `unknown kinds, versions, relative paths and bad thumbnails are refused`() {
        assertNull(parse(file(kind = "movie")))
        assertNull(parse(file(v = 2)))
        assertNull(parse(file(path = "docs/a.md")))
        assertNull(parse(file(path = "../a.md")))
        assertNotNull(parse(file(path = "C:\\Users\\a\\b.md")))
        assertNull("a thumbnail only record needs its thumbnail", parse(file(data = null)))
        assertNull(parse(file(data = null, thumb = "data:text/html;base64,AAAA")))
        // A bad thumbnail drops the thumbnail, not the file.
        assertEquals(false, (parse(file(thumb = "https://x.example/a.png")) as LibraryRecord.File).entry.hasThumb)
        assertEquals(false, (parse(file(thumb = "data:image/png;base64," + "A".repeat(300_000))) as LibraryRecord.File).entry.hasThumb)
        assertNull(parse("""{"v":1,"deleted":true,"deviceId":"d1","path":"rel.md"}"""))
        assertNull(parse("not json"))
        assertNull(parse(file(data = "***")))
    }

    @Test fun `a file over the size cap is refused`() {
        val big = SyncCrypto.base64url(ByteArray(LibraryRecords.MAX_FILE_BYTES + 1))
        assertNull(parse(file(data = big)))
        assertNotNull(parse(file(data = SyncCrypto.base64url(ByteArray(LibraryRecords.MAX_FILE_BYTES)))))
    }

    @Test fun `the index round trips`() {
        val e = (parse(file(thumb = png)) as LibraryRecord.File).entry
        assertEquals(listOf(e), LibraryRecords.decodeIndex(LibraryRecords.encodeIndex(listOf(e))))
        assertTrue(LibraryRecords.decodeIndex("garbage").isEmpty())
        assertTrue(LibraryRecords.decodeIndex(null).isEmpty())
    }

    private fun page(signedIn: Boolean = true, phase: CloudSync.Phase = CloudSync.Phase.IDLE, canSync: Boolean = true, feature: Boolean = true, entries: Boolean = false, synced: Boolean = true) =
        LibraryGate.page(signedIn, phase, canSync, feature, entries, synced)

    @Test fun `the gate names what Library needs, with an action for each way in`() {
        assertEquals(LibraryPage.Needs(LibraryNeed.SIGNED_OUT, LibraryAction.SIGN_IN), page(signedIn = false, phase = CloudSync.Phase.SIGNED_OUT))
        assertEquals(LibraryPage.Needs(LibraryNeed.NO_PLAN, LibraryAction.MANAGE_BILLING), page(phase = CloudSync.Phase.NEEDS_PLAN, canSync = false))
        assertEquals(LibraryPage.Needs(LibraryNeed.NOT_SET_UP, LibraryAction.OPEN_SYNC), page(phase = CloudSync.Phase.NOT_SET_UP))
        assertEquals(LibraryPage.Needs(LibraryNeed.NEEDS_JOIN, LibraryAction.OPEN_SYNC), page(phase = CloudSync.Phase.NEEDS_JOIN))
        assertEquals(LibraryPage.Needs(LibraryNeed.AWAITING_APPROVAL, LibraryAction.OPEN_SYNC), page(phase = CloudSync.Phase.AWAITING_APPROVAL))
        assertEquals(LibraryPage.Needs(LibraryNeed.NOT_SWITCHED_ON, LibraryAction.MANAGE_BILLING), page(feature = false))
    }

    @Test fun `the gate shows the list, its first load, its empty state and a failed first sync`() {
        assertEquals(LibraryPage.Entries(empty = false), page(entries = true))
        assertEquals(LibraryPage.Entries(empty = false), page(entries = true, phase = CloudSync.Phase.SYNCING, synced = false))
        assertEquals(LibraryPage.Loading, page(phase = CloudSync.Phase.SYNCING, synced = false))
        assertEquals(LibraryPage.Entries(empty = true), page(synced = true))
        assertEquals(LibraryPage.Failed, page(phase = CloudSync.Phase.ERROR, synced = false))
        assertEquals("an error after a good sync keeps the list", LibraryPage.Entries(empty = true), page(phase = CloudSync.Phase.ERROR, synced = true))
    }

    private fun entry(title: String, kind: String, at: Double, chat: String = "", device: String = "Mac") =
        LibraryEntry("k$title", "d", device, "/p/$title.md", title, kind, chat, at, 1, false, false)

    @Test fun `filter and search work on kind, title, chat and computer, newest first`() {
        val list = listOf(entry("Plan", "doc", 1.0, chat = "Kyoto"), entry("Logo", "image", 3.0, device = "Office PC"), entry("Notes", "doc", 2.0))
        assertEquals(listOf("Logo", "Notes", "Plan"), LibraryGate.filter(list, null, "").map { it.title })
        assertEquals(listOf("Notes", "Plan"), LibraryGate.filter(list, "doc", "").map { it.title })
        assertEquals(listOf("Plan"), LibraryGate.filter(list, null, "kyoto").map { it.title })
        assertEquals(listOf("Logo"), LibraryGate.filter(list, null, " office").map { it.title })
        assertEquals(listOf("doc", "image"), LibraryGate.kinds(list))
        assertTrue("no filter for a single kind", LibraryGate.kinds(list.filter { it.kind == "doc" }).isEmpty())
    }

    @Test fun `each kind opens in its viewer`() {
        fun v(kind: String, path: String = "/p/a", thumbOnly: Boolean = false) = LibraryGate.viewer(entry("a", kind, 1.0).copy(path = path, thumbOnly = thumbOnly))
        assertEquals(LibraryGate.Viewer.IMAGE, v("image"))
        assertEquals(LibraryGate.Viewer.IMAGE, v("image", "/p/photo.png"))
        assertEquals("SVG is vector; Android BitmapFactory cannot decode it; open with the system", LibraryGate.Viewer.OFFICE, v("image", "/p/graphic.svg"))
        assertEquals(LibraryGate.Viewer.MARKDOWN, v("doc", "/p/a.md"))
        assertEquals(LibraryGate.Viewer.MARKDOWN, v("doc", "/p/a.txt"))
        assertEquals("PDF is binary; open with the system", LibraryGate.Viewer.OFFICE, v("doc", "/p/report.pdf"))
        assertEquals(LibraryGate.Viewer.WEB, v("web", "/p/a.html"))
        assertEquals(LibraryGate.Viewer.WEB, v("design", "/p/a.html"))
        assertEquals(LibraryGate.Viewer.DIAGRAM, v("diagram", "/p/a.mmd"))
        assertEquals("Excalidraw is not Mermaid; open with the system", LibraryGate.Viewer.OFFICE, v("diagram", "/p/a.excalidraw"))
        assertEquals("Draw.io is not Mermaid; open with the system", LibraryGate.Viewer.OFFICE, v("diagram", "/p/a.drawio"))
        assertEquals(LibraryGate.Viewer.TABLE, v("data", "/p/a.csv"))
        assertEquals(LibraryGate.Viewer.TEXT, v("data", "/p/a.json"))
        assertEquals(LibraryGate.Viewer.OFFICE, v("office", "/p/a.docx"))
        assertEquals(LibraryGate.Viewer.THUMB_ONLY, v("office", "/p/a.docx", thumbOnly = true))
    }

    @Test fun `design versions from the same computer collapse to one row showing the newest`() {
        // Port of the desktop's designVersion and groupDesignVersions cases (artifactsIndex.ts).
        fun design(path: String, at: Double, title: String = path.substringAfterLast('/').substringBeforeLast('.'), deviceId: String = "d1") =
            LibraryEntry("k$path$deviceId", deviceId, "Mac", path, title, "design", "", at, 1, false, false)

        // -v2, _v3, .v4 suffix variants all map to the same base, same as the desktop.
        assertEquals("/p/checkout.html" to 1, LibraryGate.designVersion("/p/checkout.html"))
        assertEquals("/p/checkout.html" to 2, LibraryGate.designVersion("/p/checkout-v2.html"))
        assertEquals("/p/checkout.html" to 3, LibraryGate.designVersion("/p/checkout_v3.html"))
        assertEquals("/p/checkout.html" to 4, LibraryGate.designVersion("/p/checkout.v4.html"))

        val v1 = design("/designs/checkout.html", 1.0, "checkout")
        val v2 = design("/designs/checkout-v2.html", 2.0, "checkout-v2")
        val v3 = design("/designs/checkout_v3.html", 3.0, "checkout_v3")
        val other = design("/designs/landing.html", 5.0, "landing")

        // Three versions + an unrelated design: two rows.
        val grouped = LibraryGate.groupDesigns(listOf(v1, v2, v3, other))
        assertEquals(2, grouped.size)
        val checkout = grouped.first { it.path.contains("checkout") }
        assertEquals("newest version shown", v3.path, checkout.path)
        assertEquals("version suffix stripped from title", "checkout", checkout.title)
        assertEquals("landing is unchanged", "landing", grouped.first { it.path.contains("landing") }.title)

        // A solo design is kept as-is; a design on a different computer is a separate group.
        val solo = design("/designs/checkout.html", 10.0, "checkout", deviceId = "d2")
        val mixed = LibraryGate.groupDesigns(listOf(v1, v2, solo))
        assertEquals("d1 group collapses; d2 is separate", 2, mixed.size)

        // Non-design entries are untouched.
        val doc = entry("Plan", "doc", 9.0)
        val withDoc = LibraryGate.groupDesigns(listOf(v1, v2, doc))
        assertEquals(2, withDoc.size)
        assertTrue(withDoc.any { it.kind == "doc" })
    }
}
