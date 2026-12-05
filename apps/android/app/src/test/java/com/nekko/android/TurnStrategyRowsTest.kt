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
        for ((showSteps, open) in listOf(true to emptySet(), false to emptySet(), false to setOf("assistant:a"))) {
            val rows = transcriptRows(keyed, showSteps, running = false, open = open, strategies = projector.strategies)
            assertEquals(
                listOf("user:old", "user:u1", "strategy:user:u1", "assistant:a", "user:u2", "strategy:user:u2"),
                rows.filterNot { it is TranscriptRow.Steps }.map(::rowKey),
            )
        }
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
