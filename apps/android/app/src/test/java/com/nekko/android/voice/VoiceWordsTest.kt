package com.nekko.android.voice

import com.nekko.protocol.VoiceWord
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class VoiceWordsTest {
    private fun fixture(): File = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .map { File(it, "packages/shared/fixtures/voice-words.json") }.first { it.isFile }

    @Test fun `a transcript is corrected as the shared cases say`() {
        val cases = Json.parseToJsonElement(fixture().readText()).jsonObject.getValue("cases").jsonArray.map { it.jsonObject }
        assertTrue(cases.size >= 16)
        for (c in cases) {
            val own = VoiceWord.list(c["own"] ?: JsonArray(emptyList()))
            val learned = (c["learned"] as? JsonArray).orEmpty().map { it.jsonPrimitive.content }
            assertEquals(c.getValue("name").jsonPrimitive.content, c.getValue("out").jsonPrimitive.content, VoiceWords.fix(c.getValue("text").jsonPrimitive.content, own, learned))
        }
    }

    @Test fun `hints start with the app's name and drop repeats`() {
        assertEquals(listOf("Nekko", "trailmix", "Kalaris"), VoiceWords.hints(listOf(VoiceWord("trailmix"), VoiceWord("nekko")), listOf("TrailMix", "Kalaris")))
    }
}
