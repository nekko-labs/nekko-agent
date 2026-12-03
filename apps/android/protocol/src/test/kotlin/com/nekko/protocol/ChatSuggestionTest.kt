package com.nekko.protocol

import org.junit.Assert.*
import org.junit.Test

class ChatSuggestionTest {
    private fun json(s: String) = WireJson.parseToJsonElement(s)

    @Test fun `a reply becomes a suggestion pinned to the last message`() {
        val s = ChatSuggestion.parse(json("""{"next":"  Run the tests  ","options":["Ship it"," ",3,"Review"]}"""), "m9")!!
        assertEquals(ChatSuggestion("Run the tests", listOf("Ship it", "Review"), "m9"), s)
    }

    @Test fun `no next, a blank next or another shape is no suggestion`() {
        assertNull(ChatSuggestion.parse(json("""{"next":null,"options":["a"]}"""), "m"))
        assertNull(ChatSuggestion.parse(json("""{"next":"   "}"""), "m"))
        assertNull(ChatSuggestion.parse(json("""["x"]"""), "m"))
        assertNull(ChatSuggestion.parse(null, "m"))
        assertEquals(emptyList<String>(), ChatSuggestion.parse(json("""{"next":"Go"}"""), "m")!!.options)
    }

    @Test fun `it is current only while idle on the same last message`() {
        val s = ChatSuggestion("Go", emptyList(), "m1")
        assertTrue(s.isCurrent(running = false, lastMessageId = "m1"))
        assertFalse(s.isCurrent(running = true, lastMessageId = "m1"))
        assertFalse(s.isCurrent(running = false, lastMessageId = "m2"))
        assertFalse(s.isCurrent(running = false, lastMessageId = null))
    }

    @Test fun `it is asked for only when a turn just ended in a live text chat`() {
        fun ask(was: Boolean = true, running: Boolean = false, assistant: Boolean = true, online: Boolean = true, type: String? = null, saved: Boolean = false) =
            ChatSuggestion.shouldAsk(was, running, assistant, online, type, saved)
        assertTrue(ask())
        assertFalse(ask(was = false))
        assertFalse(ask(running = true))
        assertFalse(ask(assistant = false))
        assertFalse(ask(online = false))
        assertFalse(ask(type = "image"))
        assertTrue(ask(type = "video"))
        assertFalse(ask(saved = true))
    }

    @Test fun `new chat kinds round trip and unknown ones are an agent`() {
        NewChatKind.entries.forEach { assertEquals(it, NewChatKind.parse(it.wire)) }
        assertEquals(NewChatKind.AGENT, NewChatKind.parse(null))
        assertEquals(NewChatKind.AGENT, NewChatKind.parse("hologram"))
        assertEquals("image", NewChatKind.PHOTO.chatType)
        assertEquals("video", NewChatKind.VIDEO.chatType)
        assertNull(NewChatKind.AGENT.chatType)
        assertTrue(NewChatKind.VIDEO.needsComputer)
        assertFalse(NewChatKind.AGENT.needsComputer)
    }
}
