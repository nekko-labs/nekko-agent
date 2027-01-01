package com.nekko.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class VoiceListsTest {
    private fun json(s: String) = Json.parseToJsonElement(s)

    @Test fun `keeps fields it does not know when writing a word back`() {
        val lists = VoiceLists.from(json("""{"words":[{"text":"Kalaris","heard":["kala ris"],"future":1}],"ignoredWords":["tidewater"]}"""))
        assertEquals("Kalaris", lists.words.single().text)
        assertEquals(listOf("tidewater"), lists.ignored)
        val out = lists.patch(VoiceLists.Key.WORDS).toString()
        assertEquals(true, out.contains("\"future\":1"))
    }

    @Test fun `a patch sets only one list`() {
        val patch = VoiceLists(ignored = listOf("trailmix")).patch(VoiceLists.Key.IGNORED)
        assertEquals(setOf("ignoredWords"), patch["voice"]!!.jsonObject.keys)
    }

    @Test fun `interpret needs two different known languages`() {
        assertEquals(Interpret("en", "ja"), Interpret.from(json("""{"a":"en","b":"ja"}""")))
        assertNull(Interpret.from(json("""{"a":"en","b":"en"}""")))
        assertNull(Interpret.from(json("""{"a":"en","b":"xx"}""")))
        assertNull(Interpret.from(json("null")))
        assertEquals("ja", Interpret("en", "ja").other("en"))
    }

    @Test fun `interpret patch turns translation off with null`() {
        assertEquals("""{"interpret":null}""", Interpret.patch(null).toString())
        assertEquals("""{"interpret":{"a":"en","b":"ja"}}""", Interpret.patch(Interpret("en", "ja")).toString())
    }
}
