package com.nekko.android.ui.chat

import com.nekko.protocol.ModeState
import com.nekko.protocol.SavedMode

/** How a mode's pill reads in the Mode sheet (design v3, section 4). */
enum class PillStyle {
    PLAIN,
    /** The chat is in this mode and still matches it: an accent wash and ring. */
    ACTIVE,
    /** The chat was put in this mode and has since moved away from it: the ring alone. */
    EDITED,
}

data class ModePill(val mode: SavedMode, val style: PillStyle, /** The mode new chats start in. */ val starred: Boolean)

/** What the Mode sheet shows above and below the chat's settings, from the chat's [ModeState]. */
data class ModeSheetState(
    /** The computer's one list, in its order. Empty when the computer has no saved modes. */
    val pills: List<ModePill>,
    /** Shown only while the chat is edited: the mode it moved away from and the settings that moved. */
    val changedFrom: String?,
    val changed: List<String>,
    /** Update "X" (primary) and Save as new, while edited. */
    val offersUpdate: Boolean,
    /** A reply is running: one line on top says it keeps the mode it started with. */
    val replyKeepsItsMode: Boolean,
    /** In a sandbox the approvals are always Ask. */
    val approvalsLocked: Boolean,
    /** Saved modes are on the computer (an older one has none: no list, no New mode). */
    val listed: Boolean,
) {
    /** "Changed from “X”: effort, approvals". */
    val changedLine: String? get() = changedFrom?.let { n -> "Changed from “$n”" + if (changed.isEmpty()) "" else ": " + changed.joinToString(", ") }
}

fun modeSheetState(state: ModeState, defaultId: String?, running: Boolean): ModeSheetState = ModeSheetState(
    pills = state.modes.map { m ->
        ModePill(m, when (m.id) { state.active?.id -> PillStyle.ACTIVE; state.edited?.id -> PillStyle.EDITED; else -> PillStyle.PLAIN }, m.id == defaultId)
    },
    changedFrom = state.edited?.name,
    changed = state.changed,
    offersUpdate = state.edited != null,
    replyKeepsItsMode = running,
    approvalsLocked = state.current.executionMode == "sandbox",
    listed = state.supported,
)

/** The name Save as new starts with: the mode the chat moved away from and what moved ("Phil's, effort"), else empty. */
fun suggestedModeName(state: ModeState): String {
    val from = state.edited?.name ?: return ""
    return listOf(from, state.changed.firstOrNull()).filterNotNull().joinToString(", ")
}

/** The touch-and-hold menu's star row: the same for every mode, starters included. */
enum class StarRow { START_NEW_CHATS_IN_IT, STOP_STARTING_NEW_CHATS_IN_IT }

fun starRow(mode: SavedMode, defaultId: String?) = if (mode.id == defaultId) StarRow.STOP_STARTING_NEW_CHATS_IN_IT else StarRow.START_NEW_CHATS_IN_IT

/** The touch-and-hold menu's rows, in order. No row depends on the mode being a starter or not. */
val modeMenuRows = listOf("star", "rename", "duplicate", "delete")

/**
 * What only Advanced shows that is set for this chat: Simple names these on its last line, so none is a surprise.
 * Approvals, Incognito and the sandbox are on Simple itself, and the model and effort are on the message box.
 */
fun alsoSet(state: ModeState): List<String> =
    state.parts.filter { it.key !in setOf("approvals", "incognito", "models", "effort") && !(it.key == "where" && it.value != "worktree") }.map { it.label }
