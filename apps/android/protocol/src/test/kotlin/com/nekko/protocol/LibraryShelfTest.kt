package com.nekko.protocol

import java.time.ZoneOffset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The same cases as the iPhone's LibraryShelfTests.swift. */
class LibraryShelfTest {
    private fun entry(id: String, kind: String, at: Double, title: String = id, chat: String = "", device: String = "Studio Mac", path: String = "/f/$id") =
        LibraryEntry(id, "d", device, path, title, kind, chat, at, 1, false, true)

    private fun many(kind: String, n: Int) = (0 until n).map { entry("$kind-$it", kind, 10_000.0 - it) }

    @Test fun `groups come designs first, then each kind, newest first`() {
        val groups = LibraryShelf.groups(listOf(entry("a", "doc", 1.0), entry("b", "image", 5.0), entry("c", "design", 2.0), entry("d", "doc", 3.0)))
        assertEquals(listOf("design", "doc", "image"), groups.map { it.id })
        assertEquals(listOf("d", "a"), groups[1].entries.map { it.key })
    }

    @Test fun `shared copies come first in their own group`() {
        val copy = entry(SharedLinks.entryKey("x"), "doc", 1.0, title = "Plan")
        val groups = LibraryShelf.groups(listOf(entry("a", "design", 2.0), copy), sharedWords = "Shared with you")
        assertEquals(listOf(LibraryShelf.SHARED_GROUP, "design"), groups.map { it.id })
        assertEquals(listOf(copy.key), groups[0].entries.map { it.key })
        assertEquals("the words find copies", 1, LibraryShelf.groups(listOf(copy), "shared", "Shared with you").size)
    }

    @Test fun `each group starts with twelve and show more adds a hundred`() {
        val designs = LibraryShelf.groups(many("design", 148))[0]
        assertEquals(12, designs.built)
        assertEquals(12, designs.shown.size)
        assertEquals(100, designs.more)
        val once = LibraryShelf.showMore(designs)
        assertEquals(112, once)
        val after = LibraryShelf.groups(many("design", 148), built = mapOf("design" to once))[0]
        assertEquals("the last batch says how many are left", 36, after.more)
        val all = LibraryShelf.groups(many("design", 148), built = mapOf("design" to LibraryShelf.showMore(after)))[0]
        assertEquals(148, all.built)
        assertNull("no Show more once every card is built", all.more)
    }

    @Test fun `a small group has no show more`() {
        val g = LibraryShelf.groups(many("doc", 5))[0]
        assertEquals(5, g.built)
        assertNull(g.more)
        assertEquals("never fewer than the first batch", 5, LibraryShelf.groups(many("doc", 5), built = mapOf("doc" to 3))[0].built)
    }

    @Test fun `search matches title, chat and computer and drops empty groups`() {
        val files = listOf(entry("a", "doc", 1.0, "Launch notes", "Release"), entry("b", "design", 2.0, "Checkout", device = "Tower PC"))
        assertEquals(listOf("doc"), LibraryShelf.groups(files, "launch").map { it.id })
        assertEquals("every word must match", listOf("doc"), LibraryShelf.groups(files, "release notes").map { it.id })
        assertEquals(listOf("design"), LibraryShelf.groups(files, " tower").map { it.id })
        assertTrue(LibraryShelf.groups(files, "nothing").isEmpty())
    }

    @Test fun `a design's versions are one card`() {
        val designs = listOf(entry("a", "design", 1.0, "checkout", path = "/f/checkout.html"), entry("b", "design", 2.0, "checkout-v2", path = "/f/checkout-v2.html"))
        assertEquals(listOf("b"), LibraryShelf.groups(designs).single().entries.map { it.key })
    }

    @Test fun `the example joins designs first and leaves with the tour`() {
        val example = LibraryShelf.example("Kyoto weekend")
        val with = LibraryShelf.groups(listOf(entry("a", "design", 9e12), entry("b", "doc", 1.0)), example = example)
        assertEquals("first in Designs, whatever its date", LibraryShelf.EXAMPLE_KEY, with[0].entries.first().key)
        assertEquals("it makes Designs when there is none", listOf("design", "doc"), LibraryShelf.groups(listOf(entry("b", "doc", 1.0)), example = example).map { it.id })
        assertEquals("never listed outside the tour", listOf("doc"), LibraryShelf.groups(listOf(entry("b", "doc", 1.0), example)).map { it.id })
    }

    @Test fun `when a card says it changed`() {
        val now = 1_800_000_000_000 // a Friday, 08:00 UTC
        fun at(back: Long) = LibraryShelf.whenChanged((now - back * 1000).toDouble(), now, ZoneOffset.UTC)
        assertEquals(LibraryShelf.When.TIME, at(3600))
        assertEquals(LibraryShelf.When.YESTERDAY, at(86_400))
        assertEquals(LibraryShelf.When.WEEKDAY, at(3 * 86_400))
        assertEquals(LibraryShelf.When.DATE, at(10 * 86_400))
        assertEquals("a clock ahead of the phone's", LibraryShelf.When.DATE, at(-3 * 86_400))
    }

    @Test fun `until writing together is on the tour is steps one to six and ten`() {
        assertEquals("LOOK MORE OPEN SHARE ADD SEND AGAIN", LibraryTour.steps(false).joinToString(" "))
        assertEquals(10, LibraryTour.steps(true).size)
    }

    @Test fun `back and next`() {
        var p = LibraryTour.Position(LibraryTour.steps(false))
        assertFalse("no Back on the first step", p.canGoBack)
        val walked = mutableListOf(p.step)
        while (true) { p = p.next() ?: break; walked += p.step }
        assertEquals(LibraryTour.steps(false), walked)
        assertTrue(p.isLast)
        assertEquals(LibraryTour.Step.SEND, p.back().step)
        assertEquals("an index past the end is the last step", LibraryTour.Step.AGAIN, LibraryTour.Position(p.steps, 99).step)
    }

    @Test fun `the welcome comes once and only over files`() {
        assertTrue(LibraryTour.welcomes(false, true, 3, false))
        assertFalse("once", LibraryTour.welcomes(true, true, 3, false))
        assertFalse("not on the needs page", LibraryTour.welcomes(false, false, 3, false))
        assertFalse("not over an empty list", LibraryTour.welcomes(false, true, 0, false))
        assertFalse("not over a link opening", LibraryTour.welcomes(false, true, 3, true))
    }

    @Test fun `a picture is decoded at only what fills the card`() {
        assertEquals("the width decides", 507 to 381, LibraryThumbSize.fill(1600, 1200, 507, 366))
        assertEquals("a tall one fills by its width", 507 to 1014, LibraryThumbSize.fill(900, 1800, 507, 366))
        assertEquals("a wide one fills by its height", 1464 to 366, LibraryThumbSize.fill(2000, 500, 507, 366))
        assertEquals("never larger than the image", 112 to 112, LibraryThumbSize.fill(112, 112, 507, 366))
        assertNull(LibraryThumbSize.fill(0, 112, 507, 366))
        assertEquals("skipping two of three would fall short", 2, LibraryThumbSize.sample(1600, 1200, 507, 366))
        assertEquals(4, LibraryThumbSize.sample(2400, 1800, 507, 366))
        assertEquals(1, LibraryThumbSize.sample(112, 112, 507, 366))
    }

    @Test fun `past the cap the least recently used go`() {
        val cache = BoundedCache<String, Int>(100)
        cache.put("a", 1, 40)
        cache.put("b", 2, 40)
        assertEquals("a is now the most recently used", 1, cache["a"])
        cache.put("c", 3, 40)
        assertNull("b went first", cache["b"])
        assertEquals(1, cache["a"])
        assertEquals(3, cache["c"])
        assertEquals(80, cache.totalCost)
    }

    @Test fun `replacing counts the new cost and too large is not kept`() {
        val cache = BoundedCache<String, Int>(100)
        cache.put("a", 1, 60)
        cache.put("a", 2, 30)
        assertEquals(30, cache.totalCost)
        assertEquals(1, cache.size)
        cache.put("huge", 9, 101)
        assertNull(cache["huge"])
        assertEquals(30, cache.totalCost)
        cache.put("a", 9, 101)
        assertNull("replacing with something too large drops the old one", cache["a"])
        assertEquals(0, cache.totalCost)
        cache.put("x", 1, 10)
        cache.clear()
        assertEquals(0, cache.size)
        assertEquals(0, cache.totalCost)
    }
}
