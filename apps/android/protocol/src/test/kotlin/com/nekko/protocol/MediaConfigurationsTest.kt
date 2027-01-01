package com.nekko.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class MediaConfigurationsTest {
    private fun json(s: String) = WireJson.parseToJsonElement(s)

    @Test fun `saved configurations are listed per mode with the starred default`() {
        val s = PcSettings.from(json("""{"mediaConfigurations":[
            {"id":"a","name":"Podcast","mode":"voice","params":{"task":"edit","speed":1.25}},
            {"id":"b","name":" Wide klein ","mode":"photo","params":{"modelId":"image/x/klein","width":1024,"height":576,"cfgScale":4.5}},
            {"id":"c","name":"Clip","mode":"video","params":{"modelId":"image/x/wan","width":576,"height":1024}},
            {"id":"a","name":"Duplicate","mode":"voice","params":{}},
            {"id":"d","name":"Odd","mode":"chat","params":{}}],
            "defaultMediaConfigurations":{"photo":"b","video":"gone"}}"""))
        assertEquals(listOf("a", "b", "c"), s.mediaConfigurations.map { it.id })
        assertEquals("Wide klein", s.mediaConfigurations[1].name)
        assertEquals(listOf("b"), MediaConfiguration.forMode(s.mediaConfigurations, MediaMode.PHOTO).map { it.id })
        assertEquals(4.5, s.mediaConfigurations[1].params["cfgScale"]!!.jsonPrimitive.double, 0.0)
        assertEquals(mapOf(MediaMode.PHOTO to "b", MediaMode.VIDEO to "gone"), s.defaultMediaConfigurations)
        assertTrue(PcSettings.from(json("{}")).mediaConfigurations.isEmpty())
    }

    @Test fun `applying names the chat and the configuration and nothing else`() {
        val args = MediaConfiguration.applyArgs("chat1", "b")
        assertEquals(listOf("chat1", "b"), args.map { it.jsonPrimitive.content })
        assertFalse(Channels.MEDIA_CONFIGURATIONS_APPLY in Channels.CHANGE)
        assertTrue(Channels.MEDIA_CONFIGURATIONS_APPLY in Channels.ALL)
    }

    @Test fun `saved configuration writes contain only permitted fields`() {
        assertEquals(listOf(JsonPrimitive("chat_1"), JsonPrimitive("photo"), JsonPrimitive("Wide")), MediaConfiguration.saveArgs("chat_1", MediaMode.PHOTO, "Wide"))
        assertEquals(listOf(JsonPrimitive("voice"), JsonNull), MediaConfiguration.setDefaultArgs(MediaMode.VOICE, null))
        assertEquals(listOf(JsonPrimitive("video"), JsonPrimitive("clip-1")), MediaConfiguration.setDefaultArgs(MediaMode.VIDEO, "clip-1"))
        assertEquals(listOf(JsonPrimitive("clip-1")), MediaConfiguration.deleteArgs("clip-1"))
        for (c in listOf(Channels.MEDIA_CONFIGURATIONS_SAVE, Channels.MEDIA_CONFIGURATIONS_SET_DEFAULT, Channels.MEDIA_CONFIGURATIONS_DELETE)) assertTrue(c in Channels.CHANGE && c in Channels.ALL)
        for (name in listOf(" ", "x\ny", "x".repeat(41))) assertTrue(runCatching { MediaConfiguration.saveArgs("chat", MediaMode.VOICE, name) }.isFailure)
        assertTrue(runCatching { MediaConfiguration.saveArgs("../chat", MediaMode.VOICE, "OK") }.isFailure)
        assertTrue(runCatching { MediaConfiguration.deleteArgs("../bad") }.isFailure)
    }

    @Test fun `a chat type has its panel mode`() {
        assertEquals(MediaMode.PHOTO, MediaMode.ofChatType("image"))
        assertEquals(MediaMode.VIDEO, MediaMode.ofChatType("video"))
        assertEquals(MediaMode.VOICE, MediaMode.ofChatType("voice"))
        assertNull(MediaMode.ofChatType(null))
    }

    @Test fun `a video chat saves its model and shape only, and listing keeps the clip models`() {
        val p = ImageChatParams("image/x/wan", 576.0, 1024.0, cfgScale = 4.5)
        val opts = p.videoSessionOptions()
        assertEquals("video", opts["chatType"]!!.jsonPrimitive.content)
        assertEquals(setOf("modelId", "width", "height"), opts["imageParams"]!!.jsonObject.keys)
        assertFalse("fractional guidance would not sign for a photo", p.valid)
        assertTrue(p.videoValid)
        assertTrue(runCatching { p.copy(width = 500.0).videoSessionOptions() }.isFailure)
        val models = ImageChatModel.list(json("""[{"id":"a","name":"A","kind":"image","video":true},{"id":"b","name":"B","kind":"image"}]"""))
        assertEquals(listOf("a"), models.filter { it.video }.map { it.id })
        assertEquals(ImageShape.ALL[1], ImageShape.of(1024.0, 576.0))
        assertNull(ImageShape.of(1000.0, 1000.0))
    }
}
