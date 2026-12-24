package com.nekko.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** New chat's settings before there is a chat (#5724). The same cases as the iPhone's NewChatStartTests. */
class NewChatStartTest {
    private fun json(s: String): Map<String, JsonElement> = Json.parseToJsonElement(s).jsonObject
    private val empty = emptyMap<String, JsonElement>()
    private fun chat(s: String) = Session.from(JsonObject(json(s)))!!
    private fun mode(id: String, change: SavedModeOptions.() -> SavedModeOptions = { this }) =
        SavedMode(id, id, "bolt", SavedModeOptions("worktree", PcSettings.ChatMode.GUARDRAILS, offline = false, incognito = false).change())

    @Test fun aChatWithNoConfigurationStartsInAWorktreeAndTakesEachChoice() {
        assertEquals("worktree", NewChatStart().session.executionMode)
        val s = NewChatStart(
            options = json("""{"gitIsolation":false,"memory":"off","readOtherChats":false,"disabledTools":["bash"],"savedPromptIds":["p1"]}"""),
            mode = "ask", workspaceId = "app", supportingWorkspaceIds = listOf("docs"),
        ).session
        assertEquals("unified", s.executionMode)
        assertEquals(JsonPrimitive("off"), s.runOptions["memory"])
        assertEquals(false, s.readOtherChats)
        assertEquals(listOf("bash"), s.disabledTools)
        assertEquals(listOf("p1"), s.savedPromptIds)
        assertEquals(PcSettings.ChatMode.ASK, s.mode)
        assertEquals("app", s.workspaceId)
        assertEquals(listOf("docs"), s.supportingWorkspaceIds)
        assertTrue(s.messages.isEmpty())
    }

    @Test fun choicesGoOverThePickedConfigurationWhichGoesOverTheStarredOne() {
        val starred = mode("everyday") { copy(memory = "project", disabledTools = listOf("bash")) }
        val start = NewChatStart(starred, mode("quiet") { copy(offline = true, toolApproach = "list") })
        assertEquals("quiet", start.session.savedModeId)
        assertEquals("what the picked one leaves unset stays", JsonPrimitive("project"), start.session.runOptions["memory"])
        assertEquals(emptyList<String>(), start.session.disabledTools)
        assertEquals(JsonPrimitive(true), start.session.runOptions["offline"])
        assertEquals(emptyList<String>(), start.changed)
        assertEquals(listOf("approvals", "memory"), start.copy(options = json("""{"memory":"off"}"""), mode = "ask").changed)
        assertEquals("changed back is not changed", emptyList<String>(), start.copy(options = json("""{"memory":"project"}"""), mode = "guardrails").changed)
    }

    @Test fun aConfigurationCantBlockTheInternetForACloudModel() {
        val start = NewChatStart(pick = mode("quiet") { copy(offline = true) }, cloudModel = true)
        assertNotEquals(JsonPrimitive(true), start.session.runOptions["offline"])
        assertNull(start.toSend["offline"])
    }

    @Test fun aSandboxIsStartedByTheComputerNeverByAPick() {
        val box = mode("box") { copy(executionMode = "sandbox") }
        assertEquals("worktree", NewChatStart(pick = box).session.executionMode)
        assertEquals("sandbox", NewChatStart(box, options = json("""{"gitIsolation":false}""")).session.executionMode)
        assertEquals("worktree", NewChatStart(box, mode("everyday")).session.executionMode)
    }

    @Test fun noChatStartsIncognitoByItselfAndAPickedOneIsAskedForByName() {
        val hidden = mode("private") { copy(incognito = true) }
        assertEquals(JsonPrimitive(false), NewChatStart(hidden, hidden).session.runOptions["incognito"])
        assertEquals(empty, NewChatStart(hidden, hidden).toSend)
        assertEquals(JsonPrimitive(true), NewChatStart(pick = hidden).session.runOptions["incognito"])
        assertEquals(json("""{"incognito":true}"""), NewChatStart(pick = hidden).toSend)
        assertEquals(json("""{"incognito":false}"""), NewChatStart(pick = hidden, options = json("""{"incognito":false}""")).toSend)
    }

    @Test fun pickingAndMovingKeepWhatStillApplies() {
        val all = json("""{"memory":"off","readOtherChats":false,"savedPromptIds":["p"],"disabledMcpServers":["m"],"incognito":true}""")
        assertEquals(json("""{"readOtherChats":false,"savedPromptIds":["p"]}"""), NewChatStart.afterPicking(all))
        assertEquals(json("""{"memory":"off","readOtherChats":false,"incognito":true}"""), NewChatStart.afterMoving(all))
        assertEquals(json("""{"memory":"off"}"""), NewChatStart.known(json("""{"memory":"off","allowedMcpTools":["x"],"executionMode":"sandbox"}""")))
    }

    @Test fun onlyWhatTheChatDoesNotHaveIsAskedFor() {
        val made = chat("""{"id":"s","executionMode":"worktree","disabledTools":["b","a"],"disabledMcpServers":["m"],"savedPromptIds":["1","2"]}""")
        val same = json("""{"gitIsolation":true,"incognito":false,"offline":false,"cloudOnly":false,"readOtherChats":true,"memory":"all",
            "disabledTools":["a","b"],"disabledMcpServers":["m"],"disabledConnectors":[],"approachSkills":[],"savedPromptIds":["1","2"]}""")
        assertEquals(empty, NewChatStart.missing(same, made))
        val changed = json("""{"gitIsolation":false,"incognito":true,"offline":true,"cloudOnly":true,"readOtherChats":false,"memory":"off",
            "disabledTools":[],"disabledMcpServers":[],"disabledConnectors":["slack"],"approachSkills":["x"],"savedPromptIds":["2","1"],
            "orchestrationMode":"solo","toolApproach":"list","autoModel":false}""")
        assertEquals(changed, NewChatStart.missing(changed, made))
        val worktree = json("""{"gitIsolation":true}""")
        assertEquals(empty, NewChatStart.missing(worktree, chat("""{"id":"s","executionMode":"sandbox"}""")))
        assertEquals(worktree, NewChatStart.missing(worktree, chat("""{"id":"s"}""")))
    }

    @Test fun simpleNamesTheChoicesASummaryLeavesOut() {
        assertEquals(emptyList<String>(), NewChatStart().alsoSet)
        val options = json("""{"gitIsolation":false,"readOtherChats":false,"approachSkills":["a"],"savedPromptIds":["1","2"],"disabledMcpServers":["m"],"orchestrationMode":"solo"}""")
        assertEquals(listOf("no worktree", "other chats not read", "1 skill", "2 saved prompts", "1 MCP server off", "orchestration"), NewChatStart(options = options).alsoSet)
    }

    @Test fun everyGuardedSettingIsOneNewChatOffers() {
        assertTrue(NewChatStart.keys.containsAll(NewChatStart.guarded))
        assertTrue(NewChatStart.needsConfirming(json("""{"readOtherChats":true}""")))
        assertFalse(NewChatStart.needsConfirming(json("""{"savedPromptIds":["p"],"toolApproach":"list"}""")))
    }
}
