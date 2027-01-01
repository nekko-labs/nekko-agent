package com.nekko.android

import com.nekko.android.chat.ImageAttachments
import com.nekko.android.chat.approvalDetail
import com.nekko.android.ui.chat.safeLink
import com.nekko.android.util.ago
import com.nekko.android.util.plainText
import com.nekko.protocol.Approval
import com.nekko.protocol.Severity
import com.nekko.protocol.ToolCall
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MiscTest {
    @Test
    fun `pairing deep links route to the pair flow`() {
        val raw = "nekko-agent-pair:?relay=wss%3A%2F%2Fr.dev&room=abcdef12&key=0011223344556677"
        assertEquals(DeepLink.Pair(raw), DeepLink.from(raw, "nekko-agent-pair", null, emptyList()))
        val alt = "nekko-agent://pair?relay=wss://r.dev&room=abcdef12&key=0011223344556677"
        assertEquals(DeepLink.Pair(alt), DeepLink.from(alt, "nekko-agent", "pair", emptyList()))
        assertEquals(DeepLink.Chat("s1"), DeepLink.from("nekko-agent://chat/s1", "nekko-agent", "chat", listOf("s1")))
        // A CI runner alert's tap opens that computer's page.
        assertEquals(DeepLink.Computer("c1"), DeepLink.from("nekko-agent://computer/c1", "nekko-agent", "computer", listOf("c1")))
        assertEquals(null, DeepLink.from("nekko-agent://computer", "nekko-agent", "computer", emptyList()))
        assertEquals(DeepLink.Automation("c1", "r1"), DeepLink.from("nekko-agent://automation/c1/r1", "nekko-agent", "automation", listOf("c1", "r1")))
        assertEquals(null, DeepLink.from("nekko-agent://automation/c1", "nekko-agent", "automation", listOf("c1")))
        assertEquals(DeepLink.Chat("s1", alwaysAllow = "call_1"), DeepLink.from("nekko-agent://chat/s1?alwaysAllow=call_1", "nekko-agent", "chat", listOf("s1"), "call_1"))
        // An empty call id is a plain chat link.
        assertEquals(DeepLink.Chat("s1"), DeepLink.from("nekko-agent://chat/s1?alwaysAllow=", "nekko-agent", "chat", listOf("s1"), ""))
        assertEquals(DeepLink.NewChat, DeepLink.from("nekko-agent://new", "nekko-agent", "new", emptyList()))
        // ChatGPT's sign-in page sending the browser back (#3244): the code already came to the listener.
        assertEquals(DeepLink.ChatGptSignedIn, DeepLink.from("nekko-agent://chatgpt-signed-in", "nekko-agent", "chatgpt-signed-in", emptyList()))
        // A Nekko Cloud browser sign-in coming back (#2835).
        assertEquals(DeepLink.CloudCallback("nekko-agent://cloud-callback?code=c1"), DeepLink.from("nekko-agent://cloud-callback?code=c1", "nekko-agent", "cloud-callback", emptyList()))
        assertNull(DeepLink.from("https://example.com", "https", "example.com", emptyList()))
    }

    @Test
    fun `a Nekko Cloud share link opens in Library, and a malformed one is not understood`() {
        val id = "AbCdEfGhIjKlMnOpQrSt_-"
        val key = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
        val raw = "nekko-agent://library/shared?id=$id&k=$key"
        assertEquals(DeepLink.Shared(com.nekko.protocol.SharedLink(id, key)), DeepLink.from(raw, "nekko-agent", "library", listOf("shared")))
        assertNull(DeepLink.from("nekko-agent://library/shared?id=$id", "nekko-agent", "library", listOf("shared")))
        assertNull(DeepLink.from("nekko-agent://library/shared?id=$id&k=${key}x", "nekko-agent", "library", listOf("shared")))
        // Never mistaken for a pairing link, whatever its query holds.
        assertNull(DeepLink.from("nekko-agent://library/shared?id=$id&k=$key&relay=wss://r", "nekko-agent", "library", listOf("shared"))?.takeIf { it is DeepLink.Pair })
    }

    @Test
    fun `photos are scaled to a 1600 px long side and never enlarged`() {
        assertEquals(1600 to 1200, ImageAttachments.fit(4032, 3024))
        assertEquals(900 to 1600, ImageAttachments.fit(2160, 3840))
        assertEquals(800 to 600, ImageAttachments.fit(800, 600))
        assertEquals(1600 to 1, ImageAttachments.fit(10000, 2))
        assertEquals("data:image/jpeg;base64,/9j/", ImageAttachments.dataUrl(byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte())))
    }

    @Test
    fun `only web and mail links are tappable in replies`() {
        assertTrue(safeLink("https://nekkoagent.com"))
        assertTrue(safeLink("HTTP://192.168.1.2:3000"))
        assertTrue(safeLink("mailto:hi@nekkolabs.com"))
        for (url in listOf("intent://x#Intent;end", "file:///sdcard/a", "javascript:alert(1)", "content://x", "relative/path")) {
            assertTrue(url, !safeLink(url))
        }
    }

    @Test
    fun `plain text strips markdown`() {
        assertEquals("Fix the build now", plainText("# **Fix** the `build`\n\nnow"))
        assertEquals("link here", plainText("[link](https://x.dev) here"))
    }

    @Test
    fun `ago uses short desktop wording`() {
        val now = 10_000_000_000L
        assertEquals("now", ago(now - 10_000, now))
        assertEquals("5 mins", ago(now - 5 * 60_000, now))
        assertEquals("1 hr", ago(now - 60 * 60_000, now))
        assertEquals("2 days", ago(now - 2 * 86_400_000L, now))
    }

    @Test
    fun `approval shows the exact command, else the tool input`() {
        val cmd = Approval(ToolCall("c", "bash", buildJsonObject { put("command", "rm -rf /tmp/x && echo ok") }), "", Severity.HIGH)
        assertEquals("rm -rf /tmp/x && echo ok", approvalDetail(cmd))
        val write = Approval(ToolCall("c", "write_file", buildJsonObject { put("path", "a.txt"); put("content", "hi") }), "", Severity.LOW)
        val detail = approvalDetail(write)
        assertTrue(detail.contains("\"path\": \"a.txt\""))
        assertTrue(detail.contains("\"content\": \"hi\""))
    }

    @Test
    fun `the update-required refusal parses from the wire`() {
        assertEquals(com.nekko.protocol.DenyReason.UPDATE_REQUIRED, com.nekko.protocol.DenyReason.parse("update-required"))
    }

    @Test
    fun `only phone refusals are reworded, keeping the code`() {
        val raw = com.nekko.protocol.RelayException("Not allowed from a paired phone (change-off): chat:send")
        val plain = com.nekko.android.data.PlainRefusals.reword(raw, "Studio")
        assertEquals("Changes from this phone are turned off on Studio. Turn them on in Remote access → What phones can do.", plain.message)
        assertEquals("change-off", plain.refusal?.code)
        val other = com.nekko.protocol.RelayException("no such session")
        assertTrue(com.nekko.android.data.PlainRefusals.reword(other, "Studio") === other)
        // A code this app has no words for keeps the computer's message.
        val unknown = com.nekko.protocol.RelayException("Not allowed from a paired phone (value-invalid): chat:send")
        assertTrue(com.nekko.android.data.PlainRefusals.reword(unknown, "Studio") === unknown)
    }
}
