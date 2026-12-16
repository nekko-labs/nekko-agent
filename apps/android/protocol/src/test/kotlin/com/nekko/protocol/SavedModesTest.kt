package com.nekko.protocol

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The mode line's name and icons, the edited state, and the calls (#5135, decision 0187). */
class SavedModesTest {
    private val guard = PcSettings.ChatMode.GUARDRAILS

    private fun opts(
        execution: String = "worktree", mode: PcSettings.ChatMode = guard, offline: Boolean = false, incognito: Boolean = false,
        effort: Effort? = null, models: ModelScope? = null, memory: String? = null, toolApproach: String? = null,
    ) = SavedModeOptions(execution, mode, offline, incognito, effort = effort, models = models, memory = memory, toolApproach = toolApproach)

    private val everyday = SavedMode("everyday", "Everyday", "bolt", opts())
    private val phils = SavedMode("phils", "Phil's", "bolt", opts(mode = PcSettings.ChatMode.YOLO, effort = Effort.HIGH))
    private val risky = SavedMode("risky-business", "Risky business", "box", opts(execution = "sandbox", mode = PcSettings.ChatMode.ASK, offline = true))
    private val modes = listOf(phils, everyday, risky)

    private fun session(
        savedModeId: String? = null, mode: PcSettings.ChatMode? = PcSettings.ChatMode.YOLO, effort: String? = "high",
        run: Map<String, kotlinx.serialization.json.JsonElement> = emptyMap(), executionMode: String? = null,
    ) = Session(
        id = "s", title = "", providerId = "p", modelId = "m", workspaceId = null, messages = emptyList(), queue = emptyList(), updatedAt = 0,
        effort = effort, mode = mode, runOptions = run, executionMode = executionMode, savedModeId = savedModeId,
    )

    private fun state(s: Session, list: List<SavedMode>? = modes) = SavedModes.state(s, list, guard, null)

    @Test fun `a chat that still matches its mode is named by it`() {
        val st = state(session(savedModeId = "phils"))
        assertEquals("Phil's", st.name)
        assertEquals("phils", st.active?.id)
        assertNull(st.edited)
        assertTrue(st.changed.isEmpty())
    }

    @Test fun `moving a setting away says edited and what changed`() {
        val st = state(session(savedModeId = "phils", effort = "max"))
        assertEquals("Phil's (edited)", st.name)
        assertNull(st.active)
        assertEquals("phils", st.edited?.id)
        assertEquals(listOf("effort"), st.changed)
    }

    @Test fun `the recorded mode names the chat, not another mode its settings fit`() {
        // Everyday fits a guardrails chat; the chat was put in Phil's and moved to guardrails.
        val st = state(session(savedModeId = "phils", mode = guard))
        assertEquals("Phil's (edited)", st.name)
        assertEquals(listOf("approvals"), st.changed)
    }

    @Test fun `with no recorded mode the settings are matched, and nothing matching reads Custom`() {
        assertEquals("Phil's", state(session(savedModeId = null)).name)
        val custom = state(session(savedModeId = null, mode = PcSettings.ChatMode.ASK, effort = "low"))
        assertNull(custom.name)
        assertNull(custom.named)
    }

    @Test fun `a deleted mode falls back to matching`() {
        assertEquals("Phil's", state(session(savedModeId = "gone")).name)
    }

    @Test fun `a computer without saved modes has no list and no name`() {
        val st = state(session(savedModeId = "phils"), list = null)
        assertFalse(st.supported)
        assertNull(st.name)
        assertTrue(st.modes.isEmpty())
    }

    @Test fun `a sandbox chat is read as Ask and offline`() {
        val st = state(session(savedModeId = "risky-business", mode = null, effort = null, executionMode = "sandbox", run = mapOf("offline" to JsonPrimitive(true))))
        assertEquals("Risky business", st.name)
    }

    @Test fun `a mode that leaves effort unset matches any effort`() {
        val st = state(session(savedModeId = "everyday", mode = guard, effort = "max"))
        assertEquals("Everyday", st.name)
    }

    @Test fun `the chat's own default effort fills in when the chat has none`() {
        val st = SavedModes.state(session(savedModeId = "phils", effort = null), modes, guard, Effort.HIGH)
        assertEquals("Phil's", st.name)
    }

    @Test fun `icons are the options that differ from the baseline`() {
        val keys = { o: SavedModeOptions -> SavedModes.iconParts(o).map { it.key } }
        assertEquals(emptyList<String>(), keys(opts(execution = "unified")))
        assertEquals(listOf("where", "approvals", "effort"), keys(phils.options))
        assertEquals(listOf("where", "approvals", "offline"), keys(risky.options).map { if (it == "where") "where" else it })
        assertEquals(
            listOf("where", "models", "incognito", "effort", "memory", "code"),
            keys(opts(models = ModelScope.CLOUD, incognito = true, effort = Effort.MAX, memory = "off", toolApproach = "code")),
        )
        // Normal effort, Guardrails and local models' own offline are the baseline.
        assertEquals(listOf("where", "models"), keys(opts(models = ModelScope.LOCAL, offline = true, effort = Effort.NORMAL)))
    }

    @Test fun `parts read as the desktop's words`() {
        assertEquals(
            listOf("sandbox", "always ask", "no network"),
            SavedModes.summaryParts(risky.options).map { it.label },
        )
    }

    @Test fun `a chat's options come from its run settings`() {
        val s = session(
            mode = null, effort = null,
            run = mapOf("gitIsolation" to JsonPrimitive(false), "cloudOnly" to JsonPrimitive(true), "memory" to JsonPrimitive("off"), "toolApproach" to JsonPrimitive("code")),
        )
        val o = SavedModes.optionsOf(s, PcSettings.ChatMode.ASK, Effort.LOW)
        assertEquals("unified", o.executionMode)
        assertEquals(PcSettings.ChatMode.ASK, o.mode)
        assertEquals(ModelScope.CLOUD, o.models)
        assertEquals("off", o.memory)
        assertEquals("code", o.toolApproach)
        assertEquals(Effort.LOW, o.effort)
    }

    @Test fun `auto model alone reads as Fusion when the computer does not say`() {
        val auto = mapOf("autoModel" to JsonPrimitive(true))
        assertEquals(ModelScope.FUSION, SavedModes.optionsOf(session(run = auto), guard, null).models)
        assertNull(SavedModes.optionsOf(session(run = auto).copy(autoProviderSwitch = false), guard, null).models)
    }

    @Test fun `the computer's list and star parse, starters included`() {
        val e = WireJson.parseToJsonElement(
            """{"savedModes":[{"id":"cloud","name":"Cloud only","icon":"cloud","options":{"executionMode":"worktree","mode":"guardrails","offline":false,"incognito":false,"disabledTools":[],"models":"cloud"}},
               {"id":"risky-business","name":"Risky business","icon":"box","options":{"executionMode":"sandbox","mode":"ask","offline":true,"incognito":false,"disabledTools":[]}}],
               "defaultSavedModeId":"cloud"}""",
        )
        val s = PcSettings.from(e)
        assertEquals(listOf("cloud", "risky-business"), s.savedModes?.map { it.id })
        assertEquals("cloud", s.defaultSavedModeId)
        assertEquals(ModelScope.CLOUD, s.savedModes?.first()?.options?.models)
        assertEquals("sandbox", s.savedModes?.last()?.options?.executionMode)
        assertNull(PcSettings.from(WireJson.parseToJsonElement("""{"effort":"high"}""")).savedModes)
    }

    @Test fun `the chat carries the mode it was put in`() {
        val s = Session.from(WireJson.parseToJsonElement("""{"id":"s","savedModeId":"phils","executionMode":"sandbox"}"""))!!
        assertEquals("phils", s.savedModeId)
    }

    @Test fun `apply answers the chat, and says when the mode needs the computer`() {
        val plain = ApplyResult.from(WireJson.parseToJsonElement("""{"id":"s","savedModeId":"phils"}"""))
        assertEquals("phils", plain.session?.savedModeId)
        assertNull(plain.needsComputer)
        val wrapped = ApplyResult.from(WireJson.parseToJsonElement("""{"session":{"id":"s","savedModeId":"risky-business"},"needsComputer":"sandbox"}"""))
        assertEquals("risky-business", wrapped.session?.savedModeId)
        assertEquals("sandbox", wrapped.needsComputer)
    }

    @Test fun `edit ops are the contract's shapes`() {
        assertEquals("""{"kind":"saveFromChat","chatId":"s","name":"N","star":true}""", SavedModes.saveFromChat("s", "N", true).toString())
        assertEquals("""{"kind":"saveFromChat","chatId":"s","name":"N"}""", SavedModes.saveFromChat("s", "N", false).toString())
        assertEquals("""{"kind":"updateFromChat","chatId":"s","modeId":"m"}""", SavedModes.updateFromChat("s", "m").toString())
        assertEquals("""{"kind":"rename","modeId":"m","name":"N"}""", SavedModes.rename("m", "N").toString())
        assertEquals("""{"kind":"duplicate","modeId":"m"}""", SavedModes.duplicate("m").toString())
        assertEquals("""{"kind":"delete","modeId":"m"}""", SavedModes.delete("m").toString())
        assertEquals("""{"kind":"star","modeId":"m"}""", SavedModes.star("m").toString())
        assertEquals("""{"kind":"star","modeId":null}""", SavedModes.star(null).toString())
        // Every edit can be signed (no fractions or exponents).
        ChangeProof.canonicalJson(kotlinx.serialization.json.JsonArray(listOf(SavedModes.star(null))))
    }

    @Test fun `both channels are phone channels, and the computer decides per call which needs a proof`() {
        assertTrue(Channels.SAVED_MODES_APPLY in Channels.ALL)
        assertTrue(Channels.SAVED_MODES_EDIT in Channels.ALL)
        assertFalse(Channels.SAVED_MODES_EDIT in Channels.CHANGE)
    }

    @Test fun `the new list answers with the star`() {
        val l = SavedModeList.from(WireJson.parseToJsonElement("""{"savedModes":[{"id":"a","name":"A","icon":"bolt","options":{}}],"defaultSavedModeId":null}"""))!!
        assertEquals(listOf("a"), l.modes.map { it.id })
        assertNull(l.defaultId)
        assertNull(SavedModeList.from(JsonNull))
    }
}
