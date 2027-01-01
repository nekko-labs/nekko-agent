package com.nekko.android

import com.nekko.android.ui.chat.PillStyle
import com.nekko.android.ui.chat.StarRow
import com.nekko.android.ui.chat.alsoSet
import com.nekko.android.ui.chat.modeMenuRows
import com.nekko.android.ui.chat.modeSheetState
import com.nekko.android.ui.chat.starRow
import com.nekko.android.ui.chat.suggestedModeName
import com.nekko.protocol.Effort
import com.nekko.protocol.PcSettings.ChatMode
import com.nekko.protocol.SavedMode
import com.nekko.protocol.SavedModeOptions
import com.nekko.protocol.SavedModes
import com.nekko.protocol.Session
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Mode sheet's list, its edited footer, the running-reply line and the touch-and-hold menu (#5135). */
class ModeSheetStateTest {
    private fun opts(mode: ChatMode = ChatMode.GUARDRAILS, execution: String = "worktree", effort: Effort? = null) =
        SavedModeOptions(execution, mode, offline = false, incognito = false, effort = effort)

    private val modes = listOf(
        SavedMode("phils", "Phil's", "bolt", opts(ChatMode.YOLO, effort = Effort.HIGH)),
        SavedMode("cloud", "Cloud only", "cloud", opts()),
        SavedMode("risky-business", "Risky business", "box", opts(ChatMode.ASK, "sandbox")),
    )

    private fun session(savedModeId: String?, effort: String = "high", mode: ChatMode = ChatMode.YOLO, execution: String? = null) = Session(
        id = "s", title = "", providerId = "p", modelId = "m", workspaceId = null, messages = emptyList(), queue = emptyList(), updatedAt = 0,
        effort = effort, mode = mode, executionMode = execution, savedModeId = savedModeId,
    )

    private fun view(s: Session, star: String? = "phils", running: Boolean = false) =
        modeSheetState(SavedModes.state(s, modes, ChatMode.GUARDRAILS, null), star, running)

    @Test fun `one list in the computer's order, the star on one, no Built-in group`() {
        val v = view(session("phils"))
        assertEquals(listOf("phils", "cloud", "risky-business"), v.pills.map { it.mode.id })
        assertEquals(listOf(true, false, false), v.pills.map { it.starred })
        assertEquals(listOf(PillStyle.ACTIVE, PillStyle.PLAIN, PillStyle.PLAIN), v.pills.map { it.style })
        assertTrue(v.listed)
    }

    @Test fun `Simple names what only Advanced shows, and not what it shows itself`() {
        val s = session("phils").copy(runOptions = mapOf("memory" to kotlinx.serialization.json.JsonPrimitive("off"), "incognito" to kotlinx.serialization.json.JsonPrimitive(true)))
        assertEquals(listOf("worktree", "memory off"), alsoSet(SavedModes.state(s, modes, ChatMode.GUARDRAILS, null)))
        assertEquals(emptyList<String>(), alsoSet(SavedModes.state(session("risky-business", execution = "sandbox"), modes, ChatMode.GUARDRAILS, null)))
    }

    @Test fun `a starter is as editable as any mode`() {
        // The menu has the same rows for every mode, and the star row only flips on whether it is the star.
        assertEquals(listOf("star", "rename", "duplicate", "delete"), modeMenuRows)
        assertEquals(StarRow.START_NEW_CHATS_IN_IT, starRow(modes[1], "phils"))
        assertEquals(StarRow.STOP_STARTING_NEW_CHATS_IN_IT, starRow(modes[1], "cloud"))
        assertEquals(StarRow.START_NEW_CHATS_IN_IT, starRow(modes[1], null))
    }

    @Test fun `at rest there is no edited line and no footer`() {
        val v = view(session("phils"))
        assertNull(v.changedLine)
        assertFalse(v.offersUpdate)
        assertFalse(v.replyKeepsItsMode)
    }

    @Test fun `edited reads Changed from, what moved, Revert and the Update footer`() {
        val v = view(session("phils", effort = "max"))
        assertEquals("Changed from “Phil's”: effort", v.changedLine)
        assertTrue(v.offersUpdate)
        assertEquals(listOf(PillStyle.EDITED, PillStyle.PLAIN, PillStyle.PLAIN), v.pills.map { it.style })
        assertEquals("Phil's, effort", suggestedModeName(SavedModes.state(session("phils", effort = "max"), modes, ChatMode.GUARDRAILS, null)))
    }

    @Test fun `the running-reply line shows while a reply runs, whatever the mode`() {
        assertTrue(view(session("phils"), running = true).replyKeepsItsMode)
        assertTrue(view(session("phils", effort = "max"), running = true).let { it.replyKeepsItsMode && it.offersUpdate })
        assertFalse(view(session("phils"), running = false).replyKeepsItsMode)
    }

    @Test fun `a sandbox locks the approvals`() {
        assertTrue(view(session("risky-business", mode = ChatMode.ASK, execution = "sandbox")).approvalsLocked)
        assertFalse(view(session("phils")).approvalsLocked)
    }

    @Test fun `no saved modes from an older computer leaves the list out`() {
        val v = modeSheetState(SavedModes.state(session(null), null, ChatMode.GUARDRAILS, null), null, false)
        assertFalse(v.listed)
        assertTrue(v.pills.isEmpty())
        assertEquals("", suggestedModeName(SavedModes.state(session(null), null, ChatMode.GUARDRAILS, null)))
    }
}
