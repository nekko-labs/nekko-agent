package com.nekko.protocol

import com.nekko.protocol.SecureRun.Ask
import com.nekko.protocol.SecureRun.Kind
import com.nekko.protocol.SecureRun.Outcome
import com.nekko.protocol.SecureRun.Part
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The twin of the iPhone's SecureRunTests. */
class SecureRunTest {
    private val block = """
        Set up iPhone push notifications
        file APNS_KEY_P8: Push key from Apple (.p8) https://developer.apple.com/account/resources/authkeys/list
        text APNS_KEY_ID: Key ID (10 characters) from APNS_KEY_P8 AuthKey_*.p8
        secret TOKEN: Relay token (from https://example.com/tokens)
        use fly-io-api-token
        run fly secrets import -a nekko-agent-relay --key {{APNS_KEY_P8.path}} --key-id {{ APNS_KEY_ID }}
        input
        TOKEN={{TOKEN}}
        run anything here is input
    """.trimIndent()

    @Test fun `reads what it asks for and the command`() {
        val run = SecureRun.parse(block)!!
        assertEquals("Set up iPhone push notifications", run.title)
        assertEquals(
            listOf(Ask(Kind.FILE, "Push key from Apple (.p8)"), Ask(Kind.TEXT, "Key ID (10 characters)"), Ask(Kind.SECRET, "Relay token"), Ask(Kind.HYPERGATE, "fly-io-api-token")),
            run.asks,
        )
        assertEquals(
            listOf(Part("fly secrets import -a nekko-agent-relay --key "), Part("APNS_KEY_P8", blank = true), Part(" --key-id "), Part("APNS_KEY_ID", blank = true)),
            run.parts,
        )
        assertEquals(run, SecureRun.parse(block.replace("\n", "\r\n")))
    }

    @Test fun `a key from Hypergate is enough, and a name stands in for a label`() {
        assertEquals(listOf(Ask(Kind.HYPERGATE, "fly-io-api-token")), SecureRun.parse("List the apps\nuse fly-io-api-token\nrun fly apps list")?.asks)
        assertEquals(listOf(Ask(Kind.SECRET, "KEY")), SecureRun.parse("Check it\nsecret KEY: https://example.com\nrun gh a")?.asks)
        assertEquals("Run the release", SecureRun.parse("Run the release\nsecret KEY: k\nrun gh a")?.title)
    }

    @Test fun `anything else stays code`() {
        for (body in listOf(
            "", "Just a title", "Title\nrun gh a", "Title\nsecret KEY: k", "secret KEY: k\nrun gh a", "Title\nsecret KEY: k\nrun gh a\nrun gh b",
            "Title\nsecret KEY: k\nplease run it\nrun gh a", "Title\u202E\nsecret KEY: k\nrun gh a", "Title\uDB40\uDC41\nsecret KEY: k\nrun gh a", "Title\nuse\nrun gh a",
            "Title\nsecret KEY: k\nrun gh " + "a".repeat(9000),
        )) assertNull(body.take(60), SecureRun.parse(body))
        assertTrue(SecureRun.isFence(" Secure-Run "))
        for (lang in listOf("", "sh", "secure", "choices")) assertFalse(lang, SecureRun.isFence(lang))
    }

    @Test fun `how it ended`() {
        val run = SecureRun.parse("Set up push\nsecret KEY: k\nrun gh a")!!
        assertNull(run.outcome(emptyList()))
        assertNull(run.outcome(listOf("", "What does this do?", "Ran: Something else. It worked.", "I ran: Set up push. It worked.", "Skipped: Set up push. Not now")))
        assertEquals(Outcome.Worked, run.outcome(listOf("Ran: Set up push. It worked.")))
        assertEquals(Outcome.Skipped, run.outcome(listOf("Wait", "Skipped: Set up push.")))
        assertEquals(Outcome.Stopped, run.outcome(listOf("Stopped: Set up push.")))
        assertEquals(Outcome.Failed(null), run.outcome(listOf("Ran: Set up push. It failed.")))
        assertEquals(Outcome.Failed(1), run.outcome(listOf("Ran: Set up push. It failed with exit code 1.\r\n\r\n```text\nno such app\n```")))
        // Shared, then tried again on the computer.
        assertEquals(Outcome.Worked, run.outcome(listOf("Ran: Set up push. It failed with exit code 1.", "Ran: Set up push. It worked.")))
        assertEquals(Outcome.Worked, run.outcome(listOf("Ran: Set up push. It worked.", "Skipped: Set up push.")))
    }

    @Test fun `a later card is not ended by an earlier message`() {
        val run = SecureRun.parse("Set up push\nsecret KEY: k\nrun gh a")!!
        val blocks = listOf(Block.Assistant("a1", "one"), Block.User("u1", "Ran: Set up push. It worked."), Block.Assistant("a2", "two"), Block.User("u2", "Thanks"))
        assertEquals(Outcome.Worked, run.outcome(SecureRun.saidAfter(blocks, "a1")))
        assertEquals(listOf("Thanks"), SecureRun.saidAfter(blocks, "a2"))
        assertNull(run.outcome(SecureRun.saidAfter(blocks, "a2")))
    }
}
