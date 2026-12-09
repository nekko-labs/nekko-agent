package com.nekko.android.ui.screens

import com.nekko.android.chat.ChatProjector
import com.nekko.android.ui.chat.strategySummary
import com.nekko.protocol.TurnStrategy
import com.nekko.protocol.Session
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Test

class TurnStrategyRowsTest {
    @Test fun `strategy rows follow their prompts in detailed and folded transcripts`() {
        val session = Session.from(Json.parseToJsonElement("""{"id":"s","messages":[
            {"id":"old","role":"user","content":"Older chat"},
            {"id":"u1","role":"user","content":"Check it","turnStrategy":{"tools":"code","orchestration":"direct"}},
            {"id":"a","role":"assistant","content":"Okay","reasoning":"Checking"},
            {"id":"u2","role":"user","content":"Then plan","turnStrategy":{"tools":"code","orchestration":"direct"}}
        ]}"""))!!
        val projector = ChatProjector()
        val blocks = projector.blocks(session, emptyList())
        val keyed = TranscriptCache().keyed(blocks, projector.layout)
        // Every step shown: each approach line follows its prompt.
        assertEquals(
            listOf("user:old", "user:u1", "strategy:user:u1", "assistant:a", "user:u2", "strategy:user:u2"),
            transcriptRows(keyed, true, running = false, open = emptySet(), strategies = projector.strategies).map(::rowKey),
        )
        // Folded: u1's approach opens with its steps; u2 has no steps, so its line stays under the prompt.
        assertEquals(
            listOf("user:old", "user:u1", "steps:assistant:a", "assistant:a", "user:u2", "strategy:user:u2"),
            transcriptRows(keyed, false, running = false, open = emptySet(), strategies = projector.strategies).map(::rowKey),
        )
        assertEquals(
            listOf("user:old", "user:u1", "steps:assistant:a", "strategy:user:u1", "assistant:a", "user:u2", "strategy:user:u2"),
            transcriptRows(keyed, false, running = false, open = setOf("assistant:a"), strategies = projector.strategies).map(::rowKey),
        )
    }

    @Test fun `the collapsed line names the role only when it orchestrates, then the model`() {
        val direct = TurnStrategy(TurnStrategy.Tools.CODE, TurnStrategy.Orchestration.DIRECT, modelId = "gpt-6.2-astra")
        assertEquals("Code mode · gpt-6.2-astra", strategySummary("Code mode", "Direct", direct))
        val coordinator = TurnStrategy(TurnStrategy.Tools.CODE, TurnStrategy.Orchestration.COORDINATOR)
        assertEquals("Code mode · Orchestration", strategySummary("Code mode", "Orchestration", coordinator))
        val external = TurnStrategy(TurnStrategy.Tools.CLAUDE_CODE, TurnStrategy.Orchestration.EXTERNAL, modelId = "")
        assertEquals("Claude Code", strategySummary("Claude Code", "Managed by Claude Code", external))
    }
}
