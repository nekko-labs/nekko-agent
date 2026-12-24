package com.nekko.protocol

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The merge by line, held to what the desktop's makes of the same edits (`scripts/text-merge-vectors.mjs`). */
class TextMergeTest {
    private val vectors = Json.parseToJsonElement(File(System.getenv("NEKKO_REPO_ROOT") ?: "../../..", "scripts/fixtures/text-merge-vectors.json").readText()).jsonObject
    private fun JsonElement.s(k: String) = jsonObject.getValue(k).jsonPrimitive.content

    @Test fun `answers what the desktop answers`() {
        val merges = vectors.getValue("merge").jsonArray
        assertEquals(200, merges.size)
        for (v in merges) assertEquals(TextMerge.Merged(v.s("text"), v.jsonObject.getValue("conflict").jsonPrimitive.boolean), TextMerge.merge(v.s("base"), v.s("mine"), v.s("theirs")))
        for (v in vectors.getValue("follow").jsonArray) assertEquals(v.jsonObject.getValue("to").jsonPrimitive.int, TextMerge.follow(v.s("before"), v.s("after"), v.jsonObject.getValue("at").jsonPrimitive.int))
        for (v in vectors.getValue("endings").jsonArray) assertEquals(v.s("out"), TextMerge.endingsLike(v.s("text"), v.s("like")))
    }

    @Test fun `stays quick on two unrelated large files`() {
        fun big(t: String) = (0 until 20_000).joinToString("\n") { "$t$it" }
        val started = System.nanoTime()
        assertTrue(TextMerge.merge(big("a"), big("b"), big("c")).conflict)
        assertTrue((System.nanoTime() - started) / 1_000_000 < 8_000)
    }
}
