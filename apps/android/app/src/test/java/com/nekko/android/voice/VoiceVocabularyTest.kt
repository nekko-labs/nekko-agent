package com.nekko.android.voice

import com.nekko.android.FakeCaller
import com.nekko.android.MapPrefStore
import com.nekko.android.data.PhonePrefs
import com.nekko.protocol.Channels
import com.nekko.protocol.PcSettings
import com.nekko.protocol.VoiceCommand
import com.nekko.protocol.VoiceLists
import com.nekko.protocol.VoiceWord
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

class VoiceVocabularyTest {
    private val prefs = PhonePrefs(MapPrefStore())
    private var pc = PcSettings()
    private var online = true
    private val sent = mutableListOf<JsonObject>()
    private val caller = FakeCaller { c ->
        if (c.channel == Channels.VOICE_WORDS) Json.parseToJsonElement("""{"learned":[{"text":"Hypergate","from":"chats","chats":14},{"text":"trailmix","from":"project"},{"text":"Tidewater","from":"project"}]}""")
        else kotlinx.serialization.json.JsonNull
    }
    private fun vocab() = VoiceVocabulary(prefs, { pc }, { online }, { patch -> sent += patch; pc = PcSettings.from(Json.parseToJsonElement("""{"voice":{"enabled":true,"words":${patch["voice"]!!.jsonObject["words"] ?: "[]"},"future":1}}""")) }, { caller })

    @Test fun `with no computer the lists are this phone's own copy`() = runBlocking {
        val v = vocab()
        v.addWord("trailmix", listOf("trail mix"))
        v.saveCommand(VoiceCommand("c1", "ship notes", "Write the notes."))
        assertTrue(sent.isEmpty())
        assertEquals(listOf(VoiceWord("trailmix", listOf("trail mix"))), vocab().lists().words)
        assertEquals("open trailmix", v.snapshot().fix("open trail mix"))
        v.removeCommand("c1"); assertTrue(v.lists().commands.isEmpty())
    }

    @Test fun `with a computer a change goes there as one list and the copy follows`() = runBlocking {
        pc = PcSettings.from(Json.parseToJsonElement("""{"voice":{"words":[{"text":"tidewater"}],"ignoredWords":["Foo"]}}"""))
        val v = vocab()
        assertEquals(listOf("tidewater"), v.lists().words.map { it.text })
        v.addWord("Kalaris")
        assertEquals(setOf("words"), sent.single()["voice"]!!.jsonObject.keys)
        assertEquals(listOf("tidewater", "Kalaris"), v.lists().words.map { it.text })
        assertTrue(VoiceLists.parse(prefs.get(VoiceVocabulary.LOCAL)).words.size == 2)
    }

    @Test fun `offline with a computer refuses to change the computer's list`() {
        pc = PcSettings.from(Json.parseToJsonElement("""{"voice":{"words":[]}}"""))
        online = false
        val e = runCatching { runBlocking { vocab().addWord("Kalaris") } }.exceptionOrNull()
        assertTrue(e is IllegalStateException)
        assertTrue(sent.isEmpty())
    }

    @Test fun `picked up names are offered until kept or ignored, and kept ones are the user's`() = runBlocking {
        val v = vocab()
        v.refreshLearned()
        assertEquals(listOf("Hypergate", "trailmix", "Tidewater"), v.learned.value.map { it.text })
        assertEquals(14, v.learned.value.first().chats)
        v.keep("trailmix"); v.ignore("Tidewater")
        assertEquals(listOf("Hypergate"), v.learned.value.map { it.text })
        assertEquals(listOf("trailmix"), v.lists().words.map { it.text })
        assertEquals(listOf("Tidewater"), v.lists().ignored)
        // A picked-up name only fixes capitals; it never joins words.
        assertEquals("ask Hypergate", v.snapshot().fix("ask hypergate"))
        assertEquals("trail mix", VoiceVocabulary.Snapshot(emptyList(), listOf("trailmix")).fix("trail mix"))
    }

    @Test fun `fields this phone does not know are written back untouched`() {
        val e = Json.parseToJsonElement("""{"words":[{"text":"tidewater","heard":["tide water"],"note":"x"}]}""")
        val word = VoiceLists.from(e).words.single()
        assertEquals("x", word.toJson()["note"]!!.let { (it as kotlinx.serialization.json.JsonPrimitive).content })
    }

    @Test fun `limits hold`() {
        val e = runCatching { runBlocking { vocab().addWord("x".repeat(65)) } }.exceptionOrNull()
        assertTrue(e is IllegalArgumentException)
    }
}
