package com.nekko.protocol

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Advanced Configurations' rules, the desktop panel's (#5707). The same cases as the iPhone's ChatConfigurationRulesTests. */
class ChatConfigurationRulesTest {
    private val r = ChatConfigurationRules
    private fun facts(
        sandbox: Boolean = false, incognito: Boolean = false, offline: Boolean = false, cloudModel: Boolean = false,
        engine: ChatConfigurationRules.Engine = ChatConfigurationRules.Engine.NEKKO, computerStrategy: String? = null,
        spawnAgentOff: Boolean = false, started: Boolean = false,
    ) = ChatConfigurationRules.Facts(sandbox, incognito, offline, cloudModel, engine, computerStrategy, spawnAgentOff, started)

    @Test fun orchestrationFollowsTheChatUnderTheComputersCeiling() {
        assertEquals(OrchestrationChoice.BALANCED, OrchestrationChoice.effective(null, null))
        assertEquals(OrchestrationChoice.SWARM, OrchestrationChoice.effective("swarm", "balanced"))
        assertEquals(OrchestrationChoice.SWARM, OrchestrationChoice.effective(null, "swarm"))
        assertEquals(OrchestrationChoice.SOLO, OrchestrationChoice.effective("swarm", "solo"))
        assertEquals(listOf("solo", "swarm", "balanced"), OrchestrationChoice.entries.map { it.wire })
    }

    @Test fun rowsSayWhyTheyAreOff() {
        assertNull(r.memoryLock(facts()))
        assertNotNull(r.memoryLock(facts(sandbox = true)))
        assertNotNull(r.memoryLock(facts(incognito = true)))
        assertNull(r.readOtherChatsLock(facts()))
        assertNotNull(r.readOtherChatsLock(facts(incognito = true)))
        assertNotNull(r.internetLock(facts(cloudModel = true)))
        assertNull(r.internetLock(facts(offline = true, cloudModel = true)))
        assertEquals(ChatConfigurationRules.Lock.OFFLINE, r.outsideLock(facts(offline = true)))
        assertNull(r.worktreeLock(facts()))
        assertNotNull(r.worktreeLock(facts(started = true)))
        assertNotNull(r.savedPromptsLock(facts(sandbox = true)))
    }

    @Test fun claudeCodeAndAgentAppsLockCodeModeAndSubagents() {
        assertEquals(ChatConfigurationRules.Engine.CLAUDE_CODE, ChatConfigurationRules.Engine.of("claude-code"))
        assertEquals(ChatConfigurationRules.Engine.AGENT_APP, ChatConfigurationRules.Engine.of("acp-agent"))
        assertEquals(ChatConfigurationRules.Engine.NEKKO, ChatConfigurationRules.Engine.of("anthropic"))
        assertEquals(ChatConfigurationRules.Engine.UNKNOWN, ChatConfigurationRules.Engine.of(null))
        assertNull(r.codeModeLock(facts()))
        assertNotNull(r.codeModeLock(facts(engine = ChatConfigurationRules.Engine.CLAUDE_CODE)))
        assertNotNull(r.codeModeLock(facts(sandbox = true)))
        assertNull(r.orchestrationLock(facts()))
        assertNotNull(r.orchestrationLock(facts(engine = ChatConfigurationRules.Engine.AGENT_APP)))
        assertNotNull(r.orchestrationLock(facts(computerStrategy = "solo")))
        assertNotNull(r.orchestrationLock(facts(spawnAgentOff = true)))
        assertTrue(r.codeMode(null))
        assertFalse(r.codeMode("list"))
    }

    @Test fun listsKeepThePickedOrderAndSortTheOffSwitches() {
        assertEquals(listOf("review", "plan"), r.picked(listOf("review"), "plan", true))
        assertEquals(listOf("plan"), r.picked(listOf("review", "plan"), "review", false))
        assertEquals(listOf("review"), r.picked(listOf("review"), "review", true))
        assertEquals(listOf("browser", "slack"), r.offList(listOf("slack"), "browser", false))
        assertEquals(listOf("slack"), r.offList(listOf("browser", "slack"), "browser", true))
    }

    @Test fun theComputerSendsServersAndConnectorsAsNamesOnly() {
        val settings = PcSettings.from(Json.parseToJsonElement(
            """{"mcpServers":[{"id":"fs","name":"Files","enabled":true},{"id":"x"},{"id":"f","name":"Figma","enabled":false}],
               "connectors":[{"kind":"github","connected":true},{"kind":"linear","connected":true}]}""",
        ))
        assertEquals(listOf(McpServerInfo("fs", "Files", true), McpServerInfo("f", "Figma", false)), settings.mcpServers)
        assertEquals(listOf("github", "linear"), settings.connectors)
        assertNull(PcSettings.from(Json.parseToJsonElement("{}")).mcpServers)
        assertEquals("GitHub", r.connectorName("github"))
        assertEquals("custom", r.connectorName("custom"))
    }

    @Test fun aChatReadsItsOtherChatsAndSavedPrompts() {
        val s = Session.from(Json.parseToJsonElement("""{"id":"s","readOtherChats":false,"savedPromptIds":["p1","p2"]}"""))!!
        assertEquals(false, s.readOtherChats)
        assertEquals(listOf("p1", "p2"), s.savedPromptIds)
        val unset = Session.from(Json.parseToJsonElement("""{"id":"s"}"""))!!
        assertNull(unset.readOtherChats)
        assertEquals(emptyList<String>(), unset.savedPromptIds)
    }
}
