package com.nekko.android.voice

import com.nekko.protocol.VoiceCommand
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.*
import org.junit.Test
import java.io.File

class VoiceCommandsTest {
    private fun fixture(): File = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .map { File(it, "packages/shared/fixtures/voice-commands.json") }.first { it.isFile }

    private fun edit(o: kotlinx.serialization.json.JsonObject): VoiceEdit {
        fun value(key: String) = o[key]?.jsonPrimitive?.content.orEmpty()
        return when (value("op")) {
            "delete" -> if (value("unit") == "word") VoiceEdit.DeleteWords(value("n").toInt()) else VoiceEdit.DeleteSentences(value("n").toInt())
            "replace" -> VoiceEdit.Replace(value("from"), value("to"), value("text"))
            else -> VoiceEdit.Restore
        }
    }

    @Test fun `spoken edits change the draft as every app does`() {
        val drafts = Json.parseToJsonElement(fixture().readText()).jsonObject.getValue("drafts").jsonArray.map { it.jsonObject }
        assertTrue(drafts.size >= 10)
        for (d in drafts) {
            val draft = d.getValue("draft").jsonPrimitive.content
            assertEquals(draft, d.getValue("result").jsonPrimitive.contentOrNull, VoiceCommands.applyEdit(draft, edit(d.getValue("edit").jsonObject)))
        }
    }

    @Test fun `spoken punctuation joins the draft as on the iPhone`() {
        val typed = Json.parseToJsonElement(fixture().readText()).jsonObject.getValue("typed").jsonArray.map { it.jsonObject }
        assertTrue(typed.size >= 9)
        for (t in typed) {
            val say = t.getValue("say").jsonPrimitive.content
            val (draft, piece) = VoiceCommands.addSpoken(say, t.getValue("draft").jsonPrimitive.content)
            assertEquals(say, t.getValue("result").jsonPrimitive.content, draft)
            assertTrue(draft.endsWith(piece))
        }
    }

    private fun intentOf(expected: kotlinx.serialization.json.JsonObject): VoiceIntent {
        fun value(key: String) = expected.getValue(key).jsonPrimitive.content
        fun optional(key: String) = expected[key]?.jsonPrimitive?.content
        return when (value("kind")) {
                "dictation" -> VoiceIntent.Dictation(value("text"))
                "unknown" -> VoiceIntent.Unknown(value("text"))
                "navigate" -> VoiceIntent.Navigate(value("view"))
                "open-chat" -> VoiceIntent.OpenChat(value("query"), value("text"))
                "pick" -> VoiceIntent.Pick(value("n").toInt())
                "new-session" -> VoiceIntent.NewSession
                "archive-session" -> VoiceIntent.ArchiveSession
                "erase" -> VoiceIntent.Erase
                "edit" -> VoiceIntent.Edit(edit(expected))
                "clear" -> VoiceIntent.Clear
                "send" -> VoiceIntent.Send
                "ship" -> VoiceIntent.Ship
                "status" -> VoiceIntent.Status
                "yes" -> VoiceIntent.Yes
                "no" -> VoiceIntent.No
                "add-command" -> VoiceIntent.AddCommand(optional("say"), optional("text"))
                "custom" -> VoiceIntent.Custom(value("id"))
                "translate" -> VoiceIntent.Translate(optional("from"), value("to"))
                "stop-translating" -> VoiceIntent.StopTranslating
                else -> error("Unhandled fixture kind")
            }
    }

    /** A case with platforms lists the only platforms that run it: the older ones with platforms are desktop-only navigation. */
    @Test fun `all shared fixtures for Android match Android grammar`() {
        val cases = Json.parseToJsonElement(fixture().readText()).jsonObject.getValue("cases").jsonArray
        var checked = 0
        for (item in cases) {
            val c = item.jsonObject
            val platforms = c["platforms"]?.jsonArray?.map { it.jsonPrimitive.content }
            if (platforms != null && "android" !in platforms) continue
            checked++
            val say = c.getValue("say").jsonPrimitive.content
            assertEquals(say, intentOf(c.getValue("intent").jsonObject), VoiceCommands.parse(say))
        }
        // Every case but the desktop-only navigation ones runs here, translate and add-command included.
        assertTrue(checked >= 79)
    }

    @Test fun `saved commands are matched after everything built in`() {
        val custom = Json.parseToJsonElement(fixture().readText()).jsonObject.getValue("custom").jsonObject
        val saved = custom.getValue("commands").jsonArray.map { it.jsonObject }.map {
            VoiceCommand(it.getValue("id").jsonPrimitive.content, it.getValue("say").jsonPrimitive.content, it.getValue("text").jsonPrimitive.content)
        }
        val cases = custom.getValue("cases").jsonArray.map { it.jsonObject }
        assertTrue(cases.size >= 6)
        for (c in cases) {
            val say = c.getValue("say").jsonPrimitive.content
            assertEquals(say, intentOf(c.getValue("intent").jsonObject), VoiceCommands.parse(say, saved))
        }
    }

    @Test fun `a phrase for a new command is saved as said or refused`() {
        val names = Json.parseToJsonElement(fixture().readText()).jsonObject.getValue("names").jsonArray.map { it.jsonObject }
        assertTrue(names.size >= 7)
        for (n in names) {
            val said = n.getValue("said").jsonPrimitive.content
            val say = n.getValue("say").let { if (it is JsonNull) null else it.jsonPrimitive.content }
            assertEquals(said, say, VoiceCommands.commandPhrase(said))
        }
    }

    @Test fun `sentence splitting keeps dictate send and unknown in order`() {
        assertEquals(listOf(VoiceIntent.Dictation("Build it."), VoiceIntent.Send, VoiceIntent.Unknown("Nekko delete everything.")), VoiceCommands.split("Build it. Nekko. Send it. Nekko delete everything."))
        assertEquals(listOf(VoiceIntent.Dictation("First sentence. More words.")), VoiceCommands.split("First sentence. More words."))
    }

    @Test fun `wake only carries at sentence boundaries`() {
        assertEquals(VoiceCommands.WakeTail("Build it.", "Neko."), VoiceCommands.splitWakeTail("Build it. Neko."))
        assertEquals(VoiceCommands.WakeTail("Tell Neko", ""), VoiceCommands.splitWakeTail("Tell Neko"))
        assertEquals(VoiceCommands.WakeTail("", "Nekko"), VoiceCommands.splitWakeTail("Nekko"))
    }

    @Test fun `phone parses desktop navigation for an explicit unsupported response`() {
        assertEquals(VoiceIntent.Go("desktop:2"), VoiceCommands.parse("Neko go to desktop to"))
        assertEquals(VoiceIntent.Go("screen:3"), VoiceCommands.parse("Nekko show screen three"))
        assertEquals(VoiceIntent.Unknown("Nekko switch to desktop purple"), VoiceCommands.parse("Nekko switch to desktop purple"))
    }

    @Test fun `name normalization cannot match a substring`() {
        assertEquals("Nekko and Nekko, necklace", VoiceCommands.spellNekko("Neco and Necco, necklace"))
    }
}
