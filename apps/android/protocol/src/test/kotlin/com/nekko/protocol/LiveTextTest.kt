package com.nekko.protocol

import java.io.File
import java.util.Base64
import java.util.Random
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** The text people type in together, held to Yjs both ways: what Yjs made is read here, and what is made here is read by Yjs. */
class LiveTextTest {
    private val fixtures = File(System.getenv("NEKKO_REPO_ROOT") ?: "../../..", "scripts/fixtures")
    private fun read(name: String) = Json.parseToJsonElement(File(fixtures, name).readText()).jsonObject
    private fun JsonElement.s(k: String) = jsonObject.getValue(k).jsonPrimitive.content
    private fun bytes(s: String): ByteArray = Base64.getUrlDecoder().decode(s)
    private fun b64(b: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(b)
    private val runs = read("live-text-vectors.json").getValue("runs").jsonArray
    private fun JsonElement.updates() = jsonObject.getValue("updates").jsonArray.map { bytes(it.jsonPrimitive.content) }

    @Test fun `ends up where Yjs does, in whatever order edits arrive`() {
        assertEquals(60, runs.size)
        val random = Random(1)
        for ((n, run) in runs.withIndex()) {
            val updates = run.updates()
            for (order in listOf(updates, updates.reversed(), updates.shuffled(random), updates + updates)) {
                val t = LiveText()
                order.forEach(t::apply)
                assertEquals("run $n", run.s("text"), t.toString())
                assertEquals(run.s("text").length, t.length)
                for (p in run.jsonObject.getValue("places").jsonArray) assertEquals("run $n", p.jsonObject.getValue("at").jsonPrimitive.int, t.index(bytes(p.s("place"))))
            }
            val t = LiveText().apply { apply(bytes(run.s("whole"))) }
            assertEquals(run.s("text"), t.toString())
            for (p in run.jsonObject.getValue("places").jsonArray) assertEquals("run $n", p.s("place"), b64(t.place(p.jsonObject.getValue("at").jsonPrimitive.int)))
            assertEquals("and passes it on whole", run.s("text"), LiveText().apply { apply(t.update()) }.toString())
        }
    }

    /** Two of these beside what Yjs typed, written down for `liveText.test.ts` to read with Yjs itself. */
    @Test fun `what is typed here reads the same in Yjs`() {
        val out = buildJsonObject {
            put("about", "Written by LiveTextTest.kt (NEKKO_WRITE_FIXTURES=1): what the Android app's own text sends, for liveText.test.ts to read with Yjs.")
            put("runs", buildJsonArray { for (n in 0 until 40) add(typed(n)) })
        }.toString() + "\n"
        val file = File(fixtures, "live-text-android.json")
        if (System.getenv("NEKKO_WRITE_FIXTURES") == "1") file.writeText(out)
        assertEquals(file.readText(), out)
    }

    private fun typed(n: Int): JsonElement {
        val random = Random(n.toLong())
        val words = listOf("a", "Kyoto", "\n", "🐈", "計画", " the end")
        val log = runs[n].updates().toMutableList()
        val typed = log.size
        class Side(val t: LiveText) { var heard = 0; val steps = ArrayDeque<LiveText.Change>() }
        val sides = listOf(Side(LiveText(7L + n)), Side(LiveText(4294967295L - n)))
        fun whole(s: String, i: Int) = if (i in 1 until s.length && s[i].isLowSurrogate()) i - 1 else i
        repeat(15 + random.nextInt(25)) {
            val s = sides[random.nextInt(2)]
            val now = s.t.toString()
            val before = s.t.state()[s.t.client] ?: 0
            when (random.nextInt(8)) {
                in 0..3 -> {
                    val at = whole(now, random.nextInt(now.length + 1))
                    val to = whole(now, minOf(now.length, at + if (random.nextInt(3) == 0) random.nextInt(6) else 0))
                    val c = s.t.edit(at, maxOf(0, to - at), words[random.nextInt(words.size)])
                    s.steps += c
                    log += s.t.update(before, c.deleted)
                }
                4 -> s.steps.removeLastOrNull()?.let { step ->
                    val c = s.t.revert(step)
                    log += s.t.update(before, c.deleted)
                    // Taken back, then typed again.
                    if (random.nextInt(2) == 0) {
                        val at = s.t.state()[s.t.client] ?: 0
                        val redo = s.t.revert(c)
                        s.steps += redo
                        log += s.t.update(at, redo.deleted)
                    }
                }
                else -> repeat(random.nextInt(log.size - s.heard + 1)) { s.t.apply(log[s.heard++]) }
            }
            assertEquals(s.t.toString().length, s.t.length)
        }
        sides.forEach { s -> log.forEach(s.t::apply) }
        assertEquals("run $n", sides[0].t.toString(), sides[1].t.toString())
        val text = sides[0].t.toString()
        val place = random.nextInt(text.length + 1)
        return buildJsonObject {
            put("text", text)
            put("updates", buildJsonArray { log.forEach { add(kotlinx.serialization.json.JsonPrimitive(b64(it))) } })
            put("whole", b64(sides[1].t.update()))
            put("at", place)
            put("place", b64(sides[0].t.place(place)))
            put("typed", log.size - typed)
        }
    }

    @Test fun `the protocol's own vector`() {
        val v = read("live-share-v1-vector.json")
        val t = LiveText()
        t.apply(bytes(v.getValue("doc").s("update")))
        assertEquals(v.getValue("doc").s("text"), t.toString())
        val (known, clock) = t.state() to 12
        assertEquals(mapOf(1L to clock), known)
        t.apply(bytes(v.getValue("edit").s("update")))
        assertEquals(v.getValue("edit").s("text"), t.toString())
        assertEquals(v.getValue("edit").s("text"), LiveText().also { it.apply(t.update()) }.toString())
        val cursor = Json.parseToJsonElement(v.getValue("cursor").s("plain"))
        assertEquals(v.getValue("cursor").jsonObject.getValue("anchor").jsonPrimitive.int, t.index(bytes(cursor.s("a"))))
        assertEquals(v.getValue("cursor").jsonObject.getValue("head").jsonPrimitive.int, t.index(bytes(cursor.s("h"))))
        // The same typing makes the same bytes as Yjs.
        val mine = LiveText(2).also { it.apply(bytes(v.getValue("doc").s("update"))) }
        val c = mine.edit(8, 3, "Zwei")
        assertArrayEquals(bytes(v.getValue("edit").s("update")), mine.update(0, c.deleted))
    }

    @Test fun `undo takes back only what was typed here`() {
        val a = LiveText(1)
        val b = LiveText(2)
        val first = a.edit(0, 0, "one two three")
        b.apply(a.update())
        val cut = a.edit(4, 4, "")
        b.edit(6, 0, "XX")
        a.apply(b.update())
        b.apply(a.update())
        assertEquals("one XXthree", a.toString())
        assertEquals(a.toString(), b.toString())
        val undone = a.revert(cut)
        assertEquals("one twXXo three", a.toString())
        a.revert(undone)
        assertEquals("one XXthree", a.toString())
        // Taking back the first typing after an undo typed some of it again leaves only the other person's words.
        val again = LiveText(3)
        val typed = again.edit(0, 0, "abcdef")
        val gone = again.edit(1, 4, "")
        again.revert(gone)
        assertEquals("abcdef", again.toString())
        again.revert(typed)
        assertEquals("", again.toString())
        a.revert(first)
        assertEquals("XX", a.toString())
        b.apply(a.update())
        assertEquals("XX", b.toString())
    }

    @Test fun `a place stays with its character`() {
        val a = LiveText(1)
        a.edit(0, 0, "one two")
        val place = a.place(4)
        val end = a.place(7)
        a.edit(0, 0, "zero ")
        assertEquals(9, a.index(place))
        assertEquals(12, a.index(end))
        a.edit(8, 4, "")
        assertEquals("where it was", 8, a.index(place))
        assertNull("not arrived yet", LiveText(2).index(place))
    }

    @Test fun `half a character is never sent`() {
        val a = LiveText(1)
        a.edit(0, 0, "x🐈y")
        a.edit(2, 0, "-")
        val b = LiveText(2).also { it.apply(a.update()) }
        assertEquals("x\uFFFD-\uFFFDy", a.toString())
        assertEquals(a.toString(), b.toString())
    }

    @Test fun `bytes that are not a text's change nothing`() {
        val good = LiveText(1).also { it.edit(0, 0, "hello") }.update()
        val t = LiveText(2).also { it.edit(0, 0, "mine") }
        for (n in 0 until good.size - 1) assertThrows(IllegalArgumentException::class.java) { t.apply(good.copyOf(n)) }
        // Bold, from an app that formats; and a word said to come before itself.
        assertThrows(IllegalArgumentException::class.java) { t.apply(byteArrayOf(1, 1, 9, 0, 6, 1, 4, 't'.code.toByte(), 'e'.code.toByte(), 'x'.code.toByte(), 't'.code.toByte(), 1, 'b'.code.toByte(), 1, '1'.code.toByte(), 0)) }
        assertThrows(IllegalArgumentException::class.java) { t.apply(byteArrayOf(1, 1, 9, 0, 0x84.toByte(), 9, 5, 1, 'x'.code.toByte(), 0)) }
        val random = Random(3)
        repeat(2_000) { n ->
            val bad = good.copyOf().also { it[random.nextInt(it.size)] = random.nextInt(256).toByte() }
            val copy = LiveText(3).also { it.edit(0, 0, "mine") }
            try { copy.apply(bad) } catch (_: IllegalArgumentException) { assertEquals("run $n", "mine", copy.toString()) }
        }
        assertEquals("mine", t.toString())
    }

    @Test fun `typing a long page stays quick and small`() {
        val a = LiveText(1)
        val b = LiveText(2)
        val started = System.nanoTime()
        repeat(20_000) { a.edit(it, 0, if (it % 60 == 59) "\n" else "a").let { c -> b.apply(a.update(it, c.deleted)) } }
        assertEquals(a.toString(), b.toString())
        assertTrue("${a.update().size}", a.update().size < 20_100)
        assertTrue((System.nanoTime() - started) / 1_000_000 < 8_000)
    }
}
