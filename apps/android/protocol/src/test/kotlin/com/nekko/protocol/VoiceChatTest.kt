package com.nekko.protocol

import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class VoiceChatTest {
    private fun json(s: String) = WireJson.parseToJsonElement(s)

    @Test fun `a turn is signable and carries no settings, path or file`() {
        val p = VoiceChatParams(task = VoiceTask.EDIT, speed = 1.25)
        val turn = p.turn("s1", "")
        assertEquals(setOf("sessionId", "task"), turn.keys)
        assertTrue(ChangeProof.canonicalJson(JsonArray(listOf(turn))).contains("\"task\":\"edit\""))
        assertEquals(setOf("sessionId", "task", "prompt"), p.turn("s1", "hello").keys)
        assertTrue(Channels.CHAT_VOICE_TURN in Channels.CHANGE)
        assertTrue(Channels.VOICE_PHONE_OPTIONS in Channels.ALL && Channels.VOICE_RESULT_FETCH in Channels.ALL)
    }

    @Test fun `saved settings keep fractions and round trip`() {
        val p = VoiceChatParams(task = VoiceTask.CONVERT, voiceId = "kokoro:af_heart", speed = 1.25, maxPause = 0.5, speakerCount = 3)
        val opts = p.sessionOptions()
        assertEquals("voice", opts["chatType"]!!.jsonPrimitive.content)
        assertEquals(p, VoiceChatParams.from(opts["voiceParams"]))
        assertEquals(VoiceChatParams(), VoiceChatParams.from(json("{}")))
    }

    @Test fun `values the computer would refuse are not sent`() {
        for (bad in listOf(VoiceChatParams(speed = 3.0), VoiceChatParams(style = "loud"), VoiceChatParams(voiceId = "../x"), VoiceChatParams(voiceId = "-v"), VoiceChatParams(speakerCount = 1))) {
            assertFalse(bad.toString(), bad.valid)
            assertTrue(runCatching { bad.json() }.exceptionOrNull() is IllegalArgumentException)
        }
        assertEquals(VoiceChatParams(), VoiceChatParams.from(json("""{"speed":9,"voiceId":"/etc","format":"flac"}""")))
    }

    @Test fun `options list voices by id and name and which tasks are ready`() {
        val o = VoiceOptions.from(json("""{"voices":[{"id":"kokoro:af_heart","name":"Heart","engine":"kokoro","locale":"en-US"},{"id":"Samantha","name":"Samantha","engine":"system"},{"id":"../x","name":"bad"}],
            "madeVoices":[{"id":"v_1","name":"Mum"}],"ready":{"kokoro":true,"convert":true,"enabled":true}}"""))!!
        assertEquals(listOf("kokoro:af_heart", "Samantha"), o.speaking.map { it.id })
        assertEquals(listOf("kokoro:af_heart", "v_1"), o.converting.map { it.id })
        assertTrue(o.kokoro && o.convert && o.enabled && !o.transcribe && !o.ffmpeg)
    }

    @Test fun `a reply shows its recording, parts and transcript from the phone view`() {
        val m = json("""{"id":"m","role":"assistant","content":"","audio":[{"mime":"audio/mp4","name":"a.m4a","bytes":6}],
            "spoken":{"task":"narrate","voiceId":"kokoro:af_heart","speed":1.25,"format":"m4a","parts":[{"title":"Intro","text":"Hi","start":0},{"title":null,"text":"Bye","start":3.5}]},
            "transcript":{"files":[{"format":"txt","name":"a.txt","mime":"text/plain","bytes":2}],"paragraphs":[{"start":1.5,"speaker":"Speaker 1","text":"Hello"}]},
            "voiceOver":{"saved":true,"files":[]}}""").jsonObject
        val r = VoiceReply.from(m)!!
        assertEquals(listOf("audio", "transcript", "saved"), r.files.map { it.kind })
        assertEquals("a.m4a", r.player!!.name)
        assertEquals(listOf(0.0, 3.5), r.parts.map { it.start })
        assertEquals("1.25x · m4a", r.detail)
        assertEquals("kokoro:af_heart", r.voiceId)
        assertEquals("Hello", r.paragraphs.single().text)
        assertNull(VoiceReply.from(json("""{"role":"assistant","content":"hi"}""").jsonObject))
    }

    @Test fun `a file arrives in pieces in order`() = runBlocking {
        val whole = ByteArray(10) { it.toByte() }
        val asked = mutableListOf<Long>()
        val out = java.io.ByteArrayOutputStream()
        val file = VoiceFile("audio", 0, "a.m4a", "audio/mp4", 10)
        VoiceResults.download("s", "m", file, { args ->
            val offset = args[4].jsonPrimitive.long
            asked += offset
            val piece = whole.copyOfRange(offset.toInt(), minOf(whole.size, offset.toInt() + 4))
            buildJsonObject {
                put("name", "a.m4a"); put("mime", "audio/mp4"); put("total", 10); put("offset", offset)
                put("chunk", java.util.Base64.getEncoder().encodeToString(piece)); put("done", offset + piece.size >= 10)
            }
        }, { out.write(it) })
        assertEquals(listOf(0L, 4L, 8L), asked)
        assertArrayEquals(whole, out.toByteArray())
    }

    @Test fun `an earlier upload is named by file name only and the turn stays signable`() {
        val p = VoiceChatParams(task = VoiceTask.NARRATE)
        val turn = p.turn("s1", "", "notes.md")
        assertEquals(setOf("sessionId", "task", "attachment"), turn.keys)
        assertTrue(ChangeProof.canonicalJson(JsonArray(listOf(turn))).contains("\"attachment\":\"notes.md\""))
        for (bad in listOf("a/b.md", "..\\x", "../x", "", "a\nb", "x".repeat(256))) assertTrue(bad, runCatching { p.turn("s", "", bad) }.isFailure)
    }

    @Test fun `files already attached are offered by name, newest first, by what the task reads`() {
        val paths = listOf("/d/attachments/s/talk.m4a", "/d/attachments/s/notes.md", "C:\\d\\attachments\\s\\clip.MP4", "/d/attachments/s/pic.png", "/d/attachments/s/talk.m4a")
        assertEquals(listOf("talk.m4a", "clip.MP4"), Uploads.candidates(paths, VoiceTask.EDIT))
        assertEquals(listOf("notes.md"), Uploads.candidates(paths, VoiceTask.NARRATE))
        assertTrue(Uploads.isScript("A.TXT") && Uploads.isScript("a.markdown") && !Uploads.isScript("a.pdf"))
        val s = Session.from(json("""{"id":"s","chatType":"voice","attachedPaths":["/d/a.mp3"],"configurationsOpen":false}"""))!!
        assertEquals(listOf("/d/a.mp3"), s.attachedPaths)
        assertEquals(false, s.configurationsOpen)
    }

    @Test fun `redo and version requests are signed Change calls with optional speed and no path`() {
        for (c in listOf(Channels.CHAT_NARRATE_REDO, Channels.CHAT_NARRATE_REDO_ALL, Channels.CHAT_NARRATE_VERSION, Channels.CHAT_VOICE_OVER_REDO, Channels.CHAT_VOICE_OVER_REDO_ALL, Channels.CHAT_VOICE_OVER_VERSION)) {
            assertTrue(c in Channels.CHANGE && c in Channels.ALL)
        }
        val (ch, redo) = VoiceRedo.redo(false, "s", "m", 2, VoiceRedo.Voice.Default, "New words")
        assertEquals(Channels.CHAT_NARRATE_REDO, ch)
        assertEquals(setOf("sessionId", "messageId", "part", "voiceId", "text"), redo.keys)
        assertEquals(JsonNull, redo["voiceId"])
        assertEquals(setOf("sessionId", "messageId", "part"), VoiceRedo.redo(false, "s", "m", 0, VoiceRedo.Voice.Keep).second.keys)
        val (lc, line) = VoiceRedo.redo(true, "s", "m", 1, VoiceRedo.Voice.Id("kokoro:af_heart"))
        assertEquals(Channels.CHAT_VOICE_OVER_REDO, lc)
        assertEquals(setOf("sessionId", "messageId", "line", "voiceId"), line.keys)
        assertEquals(setOf("sessionId", "messageId", "voiceId"), VoiceRedo.redoAll(true, "s", "m", VoiceRedo.Voice.Default).second.keys)
        val (vc, ver) = VoiceRedo.version(false, "s", "m", 3, 2)
        assertEquals(Channels.CHAT_NARRATE_VERSION, vc)
        assertEquals(2, ver["version"]!!.jsonPrimitive.int)
        assertTrue(ChangeProof.canonicalJson(JsonArray(listOf(redo, line, ver))).isNotEmpty())
        assertTrue(runCatching { VoiceRedo.redo(false, "s", "m", 0, VoiceRedo.Voice.Id("../x")) }.isFailure)
        assertTrue(runCatching { VoiceRedo.redo(false, "s", "m", 0, VoiceRedo.Voice.Keep, "  ") }.isFailure)
        assertTrue(runCatching { VoiceRedo.version(false, "s", "m", 0, 0) }.isFailure)
    }

    @Test fun `redo speed is an optional allowed whole percent`() {
        for (speed in VoiceRedo.SPEED_PERCENTS) {
            val one = VoiceRedo.redo(false, "s", "m", 0, VoiceRedo.Voice.Keep, speedPercent = speed).second
            val all = VoiceRedo.redoAll(true, "s", "m", VoiceRedo.Voice.Keep, speed).second
            assertEquals(speed, one["speedPercent"]!!.jsonPrimitive.int)
            assertEquals(speed, all["speedPercent"]!!.jsonPrimitive.int)
            assertTrue(ChangeProof.canonicalJson(JsonArray(listOf(one, all))).contains("speedPercent"))
        }
        assertFalse("speedPercent" in VoiceRedo.redoAll(false, "s", "m", VoiceRedo.Voice.Keep).second)
        assertTrue(runCatching { VoiceRedo.redoAll(false, "s", "m", VoiceRedo.Voice.Keep, 105) }.isFailure)
        assertTrue(runCatching { VoiceRedo.redo(true, "s", "m", 0, VoiceRedo.Voice.Keep, speedPercent = 0) }.isFailure)
    }

    @Test fun `parts and voice over lines carry their takes`() {
        val m = json("""{"id":"m","role":"assistant","content":"","audio":[{"mime":"audio/mp4","name":"a.m4a","bytes":6}],
            "spoken":{"task":"narrate","parts":[{"text":"Hi","start":0,"version":2,"versions":[{"n":1,"text":"Hi","voiceId":"kokoro:af_heart","speed":1},{"n":2,"text":"Hello","voiceId":"Samantha","speed":0.9}]},{"text":"Bye","start":3}]},
            "voiceOver":{"files":[],"lines":[{"start":1.5,"text":"Line","version":1,"versions":[{"n":1,"text":"Line"}]}]}}""").jsonObject
        val r = VoiceReply.from(m)!!
        assertTrue(r.parts[0].canRedo && !r.parts[1].canRedo)
        assertEquals("Hello", r.parts[0].active!!.text)
        assertEquals(1, r.lines.size)
        assertTrue(r.lines[0].canRedo)
        val before = r.revision
        assertNotEquals(before, VoiceReply.from(json(m.toString().replace("\"version\":2", "\"version\":1")).jsonObject)!!.revision)
    }
}
