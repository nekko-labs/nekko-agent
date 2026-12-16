package com.nekko.android.ui.chat

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.AccountTree
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Speed
import androidx.compose.material.icons.outlined.Star
import androidx.compose.material.icons.outlined.StarBorder
import androidx.compose.material.icons.outlined.ViewInAr
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.chat.ChatUi
import com.nekko.android.data.ComputersState
import com.nekko.android.ui.components.PermissionIcon
import com.nekko.android.ui.security.PendingStepUp
import com.nekko.android.ui.security.YoloWarning
import com.nekko.android.ui.security.YoloWarningDialog
import com.nekko.android.ui.security.skipsYoloWarning
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.ApplyResult
import com.nekko.protocol.Effort
import com.nekko.protocol.ModeState
import com.nekko.protocol.ModelScope
import com.nekko.protocol.PcSettings.ChatMode
import com.nekko.protocol.RelayException
import com.nekko.protocol.RunOption
import com.nekko.protocol.SavedMode
import com.nekko.protocol.SavedModes
import com.nekko.protocol.StepUpProof
import com.nekko.protocol.catalogEffort
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** What the Mode sheet does on the computer. Each call may be refused for want of a proof or a step-up (the sheet asks, then sends again). */
internal class ModeSheetActions(
    val apply: suspend (modeId: String, stepUp: StepUpProof?) -> ApplyResult,
    val edit: suspend (op: JsonObject, stepUp: StepUpProof?) -> Unit,
    val setApprovals: suspend (mode: ChatMode, stepUp: StepUpProof?) -> Unit,
    val setEffort: suspend (Effort) -> Unit,
    val setRunOption: suspend (key: String, value: JsonElement) -> Unit,
    val stopReply: () -> Unit,
    val openModel: () -> Unit,
)

/**
 * The Mode sheet (design v3, section 4): the desktop's Mode panel sized for a phone. One "Modes" list of pills in the
 * computer's order (the star marks the mode new chats start in), the chat's own settings under it, and, once the chat
 * is edited, Update "X" and Save as new. Touch and hold a pill for Start new chats in it, Rename, Duplicate and Delete:
 * the same for every mode, starters included. While a reply runs one line on top says it keeps the mode it started
 * with, with Stop reply; nothing stops the reply by itself.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ModeSheet(
    chatId: String,
    chat: ChatUi,
    computers: ComputersState,
    actions: ModeSheetActions,
    onStepUp: (PendingStepUp) -> Unit,
    onDismiss: () -> Unit,
) {
    val p = Nekko.palette
    val ms = chat.modeState ?: return
    val view = modeSheetState(ms, computers.pcSettings.defaultSavedModeId, chat.running)
    val scope = rememberCoroutineScope()
    val resources = LocalResources.current
    var error by remember { mutableStateOf<String?>(null) }
    var note by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var renaming by remember { mutableStateOf<SavedMode?>(null) }
    var deleting by remember { mutableStateOf<SavedMode?>(null) }
    var askYolo by remember { mutableStateOf(false) }
    val skipWarning = skipsYoloWarning()

    /** Run a call that may need the signed proof (the repository does that) and a second factor: ask, then send it again. */
    fun guarded(what: String, work: suspend (StepUpProof?) -> Unit) {
        if (busy) return
        busy = true
        error = null
        scope.launch {
            try {
                work(null)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val refusal = (e as? RelayException)?.refusal
                if (refusal?.asksForStepUp == true) onStepUp(PendingStepUp(what) { proof -> work(proof) })
                else error = refusalText(e, resources.getString(R.string.chat_change_failed))
            } finally {
                busy = false
            }
        }
    }
    fun apply(mode: SavedMode) = guarded(resources.getString(R.string.mode_sheet_title) + ": " + mode.name) { proof ->
        val result = actions.apply(mode.id, proof)
        note = if (result.needsComputer == "sandbox") resources.getString(R.string.mode_sheet_needs_computer) else null
    }
    fun edit(what: String, op: JsonObject, then: () -> Unit = {}) = guarded(what) { proof -> actions.edit(op, proof); then() }

    if (askYolo) {
        YoloWarningDialog(onKeepAsking = { askYolo = false }, onTurnOn = { askYolo = false; guarded("YOLO") { actions.setApprovals(ChatMode.YOLO, it) } })
    }
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = p.paper, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().navigationBarsPadding().testTag(ModeLineTags.SHEET)) {
            Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                Text(stringResource(R.string.mode_sheet_title), style = MaterialTheme.typography.titleMedium, color = p.ink, modifier = Modifier.padding(start = 20.dp, end = 20.dp, bottom = 6.dp))
                if (view.replyKeepsItsMode) Notice(
                    stringResource(R.string.mode_sheet_running), Modifier.testTag("mode.runningNote"),
                    action = stringResource(R.string.mode_sheet_stop_reply), onAction = { actions.stopReply() }, actionTag = "mode.stopReply",
                )
                if (view.changedFrom != null) Notice(
                    if (view.changed.isEmpty()) stringResource(R.string.mode_sheet_changed_from, view.changedFrom)
                    else stringResource(R.string.mode_sheet_changed_from_what, view.changedFrom, view.changed.joinToString(", ")),
                    Modifier.testTag("mode.changed"), icon = Icons.Outlined.Edit,
                    action = stringResource(R.string.mode_sheet_revert), onAction = { ms.edited?.let(::apply) }, actionTag = "mode.revert",
                )
                if (view.listed) {
                    Label(stringResource(R.string.mode_sheet_modes))
                    ModeList(view, ms, onPick = ::apply, onNew = { saving = true }, onStar = { m, on -> edit(m.name, SavedModes.star(if (on) m.id else null)) },
                        onRename = { renaming = it }, onDuplicate = { m -> edit(m.name, SavedModes.duplicate(m.id)) }, onDelete = { deleting = it })
                } else Text(stringResource(R.string.mode_sheet_too_old), style = MaterialTheme.typography.bodySmall, color = p.inkSoft, modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp).testTag("mode.tooOld"))
                note?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.warning, modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp).testTag("mode.needsComputer")) }
                error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.danger, modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp).testTag("mode.error")) }
                Settings(chat, ms, view, computers, actions, busy,
                    onApprovals = { m ->
                        if (YoloWarning.needed(ms.current.mode, m, skipWarning)) askYolo = true
                        else guarded(resources.getString(R.string.mode_sheet_approvals)) { actions.setApprovals(m, it) }
                    },
                    onFailure = { error = it },
                )
            }
            if (view.offersUpdate && ms.edited != null) {
                Row(
                    Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 12.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End), verticalAlignment = Alignment.CenterVertically,
                ) {
                    SheetButton(stringResource(R.string.mode_sheet_save_as_new), primary = false, enabled = !busy, tag = "mode.saveAsNew") { saving = true }
                    SheetButton(stringResource(R.string.mode_sheet_update, ms.edited!!.name), primary = true, enabled = !busy, tag = "mode.update") {
                        val m = ms.edited!!
                        edit(m.name, SavedModes.updateFromChat(chatId, m.id))
                    }
                }
            }
        }
    }
    if (saving) SaveModeSheet(
        initialName = suggestedModeName(ms), error = error, busy = busy,
        onSave = { name, star -> guarded(name) { proof -> actions.edit(SavedModes.saveFromChat(chatId, name, star), proof); saving = false } },
        onDismiss = { saving = false; error = null },
    )
    renaming?.let { m ->
        NameDialog(stringResource(R.string.mode_rename_title), m.name, stringResource(R.string.mode_menu_rename), onDismiss = { renaming = null }) { name ->
            renaming = null
            edit(m.name, SavedModes.rename(m.id, name))
        }
    }
    deleting?.let { m ->
        AlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text(stringResource(R.string.mode_delete_title, m.name)) },
            text = { Text(stringResource(R.string.mode_delete_text)) },
            confirmButton = { TextButton(onClick = { deleting = null; edit(m.name, SavedModes.delete(m.id)) }, modifier = Modifier.testTag("mode.delete.confirm")) { Text(stringResource(R.string.mode_menu_delete), color = p.danger) } },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text(stringResource(R.string.chat_cancel)) } },
        )
    }
}

/** The computer refuses a mode name longer than this (the phone gate's `nameChars`). */
private const val MODE_NAME_MAX = 32

private fun refusalText(e: Exception, fallback: String): String {
    val refusal = (e as? RelayException)?.refusal
    // An older computer has no saved modes channels.
    if (refusal?.code == "channel-denied") return "This computer doesn’t have saved modes yet. Update Nekko Agent on it."
    return e.message?.takeIf { it.isNotBlank() } ?: fallback
}

@Composable
private fun Label(text: String) {
    Text(text.uppercase(), style = MaterialTheme.typography.labelSmall, color = Nekko.palette.inkFaint, modifier = Modifier.padding(start = 20.dp, end = 20.dp, top = 6.dp, bottom = 6.dp))
}

@Composable
private fun Section(text: String) {
    Text(text, style = MaterialTheme.typography.labelLarge, color = Nekko.palette.accent, modifier = Modifier.padding(start = 20.dp, end = 20.dp, top = 14.dp, bottom = 4.dp))
}

/** One line over the list: an icon, what it says and an action (the running-reply note, Changed from). */
@Composable
private fun Notice(text: String, modifier: Modifier = Modifier, icon: ImageVector = Icons.Outlined.Info, action: String, onAction: () -> Unit, actionTag: String) {
    val p = Nekko.palette
    Row(modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 2.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Icon(icon, contentDescription = null, tint = p.inkFaint, modifier = Modifier.size(16.dp))
        Text(text, style = MaterialTheme.typography.bodySmall, color = p.inkSoft, modifier = Modifier.weight(1f))
        TextButton(onClick = onAction, modifier = Modifier.heightIn(min = 48.dp).testTag(actionTag)) { Text(action, color = p.accent, style = MaterialTheme.typography.labelLarge) }
    }
}

@Composable
private fun SheetButton(text: String, primary: Boolean, enabled: Boolean, tag: String, onClick: () -> Unit) {
    val p = Nekko.palette
    Box(
        Modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(24.dp))
            .background(if (primary) p.accent else p.surface2, RoundedCornerShape(24.dp))
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(horizontal = 18.dp).testTag(tag),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = MaterialTheme.typography.labelLarge, color = if (primary) p.accentInk else p.accent, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** The one list of modes as pills; touch and hold one for its menu. */
@OptIn(ExperimentalLayoutApi::class, ExperimentalFoundationApi::class)
@Composable
private fun ModeList(
    view: ModeSheetState,
    ms: ModeState,
    onPick: (SavedMode) -> Unit,
    onNew: () -> Unit,
    onStar: (SavedMode, Boolean) -> Unit,
    onRename: (SavedMode) -> Unit,
    onDuplicate: (SavedMode) -> Unit,
    onDelete: (SavedMode) -> Unit,
) {
    val p = Nekko.palette
    FlowRow(Modifier.fillMaxWidth().padding(horizontal = 20.dp).padding(bottom = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        view.pills.forEach { pill ->
            var menu by remember { mutableStateOf(false) }
            Box {
                val shape = RoundedCornerShape(24.dp)
                Row(
                    Modifier
                        .heightIn(min = 48.dp).clip(shape)
                        .then(
                            when (pill.style) {
                                PillStyle.ACTIVE -> Modifier.background(p.accentSoft, shape).border(1.dp, p.accent, shape)
                                PillStyle.EDITED -> Modifier.border(1.dp, p.accent, shape)
                                PillStyle.PLAIN -> Modifier.background(p.surface2, shape)
                            },
                        )
                        .combinedClickable(role = Role.Button, onClick = { onPick(pill.mode) }, onLongClick = { menu = true })
                        .padding(horizontal = 14.dp)
                        .testTag("mode.pill.${pill.mode.id}")
                        .semantics(mergeDescendants = true) { if (pill.starred) contentDescription = pill.mode.name + ", " + "starts new chats" },
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if (pill.starred) Icon(Icons.Filled.Star, contentDescription = null, tint = p.warning, modifier = Modifier.size(14.dp))
                    Text(pill.mode.name, style = Nekko.chip, color = if (pill.style == PillStyle.PLAIN) p.ink else p.accent, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }, modifier = Modifier.testTag("mode.menu")) {
                    val star = starRow(pill.mode, if (pill.starred) pill.mode.id else null)
                    DropdownMenuItem(
                        text = { Text(stringResource(if (star == StarRow.START_NEW_CHATS_IN_IT) R.string.mode_menu_star else R.string.mode_menu_unstar)) },
                        leadingIcon = { Icon(if (pill.starred) Icons.Outlined.Star else Icons.Outlined.StarBorder, contentDescription = null) },
                        onClick = { menu = false; onStar(pill.mode, star == StarRow.START_NEW_CHATS_IN_IT) },
                        modifier = Modifier.testTag("mode.menu.star"),
                    )
                    DropdownMenuItem(text = { Text(stringResource(R.string.mode_menu_rename)) }, leadingIcon = { Icon(Icons.Outlined.Edit, contentDescription = null) }, onClick = { menu = false; onRename(pill.mode) }, modifier = Modifier.testTag("mode.menu.rename"))
                    DropdownMenuItem(text = { Text(stringResource(R.string.mode_menu_duplicate)) }, leadingIcon = { Icon(Icons.Outlined.ContentCopy, contentDescription = null) }, onClick = { menu = false; onDuplicate(pill.mode) }, modifier = Modifier.testTag("mode.menu.duplicate"))
                    DropdownMenuItem(text = { Text(stringResource(R.string.mode_menu_delete), color = p.danger) }, leadingIcon = { Icon(Icons.Outlined.Delete, contentDescription = null, tint = p.danger) }, onClick = { menu = false; onDelete(pill.mode) }, modifier = Modifier.testTag("mode.menu.delete"))
                }
            }
        }
        val shape = RoundedCornerShape(24.dp)
        Row(
            Modifier.heightIn(min = 48.dp).clip(shape).border(1.dp, p.line, shape).clickable(role = Role.Button, onClick = onNew).padding(horizontal = 14.dp).testTag("mode.new"),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Icon(Icons.Outlined.Add, contentDescription = null, tint = p.accent, modifier = Modifier.size(14.dp))
            Text(stringResource(R.string.mode_sheet_new_mode), style = Nekko.chip, color = p.accent)
        }
    }
}

/** A row of the sheet: an icon, a title, an optional second line, and what is on the right. */
@Composable
private fun SettingRow(icon: ImageVector?, title: String, detail: String? = null, modifier: Modifier = Modifier, trailing: @Composable () -> Unit = {}) {
    val p = Nekko.palette
    Row(modifier.fillMaxWidth().heightIn(min = 52.dp).padding(horizontal = 20.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        if (icon != null) Icon(icon, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(20.dp))
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, color = p.ink)
            detail?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.inkSoft) }
        }
        trailing()
    }
}

/** The chat's own settings under the list. What the phone cannot show reads "Set on the computer". */
@Composable
private fun Settings(
    chat: ChatUi,
    ms: ModeState,
    view: ModeSheetState,
    computers: ComputersState,
    actions: ModeSheetActions,
    busy: Boolean,
    onApprovals: (ChatMode) -> Unit,
    onFailure: (String) -> Unit,
) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    val resources = LocalResources.current
    val modelEffort = computers.models.catalogEffort(chat.providerId, chat.modelId)
    Section(stringResource(R.string.mode_sheet_model))
    SettingRow(
        Icons.Outlined.Speed, chat.modelName ?: stringResource(R.string.model_choose), chat.modelId?.takeIf { it != chat.modelName },
        Modifier.clickable(role = Role.Button, onClick = actions.openModel).testTag("mode.model"),
    ) { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null, tint = p.inkFaint) }
    if (modelEffort?.levels.orEmpty().isNotEmpty()) chat.modelId?.let { model ->
        Column(Modifier.padding(horizontal = 20.dp).testTag("mode.effort")) {
            PickerEffort(model, ms.current.effort, null, enabled = !busy, modelEffort = modelEffort) { e ->
                scope.launch {
                    try { actions.setEffort(e) } catch (x: CancellationException) { throw x } catch (x: Exception) { onFailure(x.message ?: resources.getString(R.string.chat_change_failed)) }
                }
            }
        }
    }
    Section(stringResource(R.string.mode_sheet_approvals))
    val shown = ms.current.mode
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp).background(p.surface2, RoundedCornerShape(16.dp)).padding(3.dp).selectableGroup().testTag("mode.approvals"),
    ) {
        ChatMode.entries.forEach { m ->
            val on = shown == m
            Box(
                Modifier.weight(1f).heightIn(min = 44.dp).clip(RoundedCornerShape(13.dp))
                    .background(if (on) p.surface else androidx.compose.ui.graphics.Color.Transparent, RoundedCornerShape(13.dp))
                    .selectable(selected = on, enabled = !view.approvalsLocked && !busy, role = Role.RadioButton) { if (!on) onApprovals(m) }
                    .padding(horizontal = 4.dp).testTag("chat.toolMode.${m.wire}"),
                contentAlignment = Alignment.Center,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    if (on) PermissionIcon(m)
                    Text(
                        stringResource(when (m) { ChatMode.ASK -> R.string.mode_approvals_ask; ChatMode.GUARDRAILS -> R.string.mode_approvals_guardrails; ChatMode.YOLO -> R.string.mode_approvals_yolo }),
                        style = MaterialTheme.typography.labelMedium, color = if (on) p.ink else p.inkSoft, maxLines = 2, textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                    )
                }
            }
        }
    }
    if (view.approvalsLocked) Text(stringResource(R.string.mode_sheet_approvals_sandbox), style = MaterialTheme.typography.bodySmall, color = p.inkSoft, modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp))

    Section(stringResource(R.string.mode_sheet_where))
    if (ms.current.executionMode == "sandbox") {
        SettingRow(Icons.Outlined.ViewInAr, stringResource(R.string.mode_sheet_sandbox), stringResource(R.string.mode_sheet_on_computer), Modifier.testTag("mode.where.sandbox"))
    } else {
        SettingRow(Icons.Outlined.AccountTree, stringResource(R.string.mode_sheet_worktree), stringResource(R.string.mode_sheet_worktree_detail), Modifier.testTag("mode.where.worktree")) {
            Switch(
                checked = ms.current.executionMode == "worktree", enabled = !busy,
                onCheckedChange = { on ->
                    scope.launch {
                        try { actions.setRunOption("gitIsolation", JsonPrimitive(on)) } catch (x: CancellationException) { throw x } catch (x: Exception) { onFailure(x.message ?: resources.getString(R.string.chat_change_failed)) }
                    }
                },
                modifier = Modifier.semantics { contentDescription = resources.getString(R.string.mode_sheet_worktree_switch) },
            )
        }
    }
    SettingRow(null, stringResource(R.string.mode_sheet_models), stringResource(modelScopeText(ms.current.models)), Modifier.clickable(role = Role.Button, onClick = actions.openModel).testTag("mode.models")) {
        Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null, tint = p.inkFaint)
    }

    Section(stringResource(R.string.mode_sheet_privacy))
    runOptions(listOf("incognito", "offline"), chat, actions, onFailure)
    Section(stringResource(R.string.mode_sheet_approach))
    runOptions(listOf("toolApproach", "memory", "guidance"), chat, actions, onFailure)
    SettingRow(null, stringResource(R.string.mode_sheet_more), stringResource(R.string.mode_sheet_on_computer), Modifier.testTag("mode.moreOnComputer"))
}

private fun modelScopeText(scope: ModelScope?): Int = when (scope) {
    ModelScope.CLOUD -> R.string.mode_sheet_models_cloud
    ModelScope.FUSION -> R.string.mode_sheet_models_fusion
    ModelScope.LOCAL -> R.string.mode_sheet_models_local
    null -> R.string.mode_sheet_models_any
}

/** The run settings that are part of a mode, as the model sheet's rows (a switch, or a choice of its values). */
@Composable
private fun runOptions(keys: List<String>, chat: ChatUi, actions: ModeSheetActions, onFailure: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    val resources = LocalResources.current
    Column(Modifier.padding(horizontal = 20.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        RunOption.all.filter { it.key in keys }.forEach { option ->
            RunOptionRow(option, chat.runOptions[option.key]) { value ->
                scope.launch {
                    try { actions.setRunOption(option.key, value) } catch (x: CancellationException) { throw x } catch (x: Exception) { onFailure(x.message ?: resources.getString(R.string.chat_change_failed)) }
                }
            }
        }
    }
}

/** Save as a new mode: a name (an 18dp field with an accent ring while focused), the star as a switch, and what is saved. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SaveModeSheet(initialName: String, error: String?, busy: Boolean, onSave: (name: String, star: Boolean) -> Unit, onDismiss: () -> Unit) {
    val p = Nekko.palette
    var name by remember { mutableStateOf(initialName.take(MODE_NAME_MAX)) }
    var star by remember { mutableStateOf(false) }
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = p.paper, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(bottom = 8.dp).testTag("mode.save.sheet")) {
            Text(stringResource(R.string.mode_save_title), style = MaterialTheme.typography.titleMedium, color = p.ink, modifier = Modifier.padding(start = 20.dp, end = 20.dp, bottom = 10.dp))
            OutlinedTextField(
                value = name, onValueChange = { name = it.take(MODE_NAME_MAX) }, singleLine = true,
                label = { Text(stringResource(R.string.mode_name)) },
                shape = RoundedCornerShape(18.dp),
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp).testTag("mode.save.name"),
            )
            SettingRow(Icons.Outlined.StarBorder, stringResource(R.string.mode_save_star)) {
                Switch(checked = star, onCheckedChange = { star = it }, modifier = Modifier.testTag("mode.save.star"))
            }
            Text(stringResource(R.string.mode_save_note), style = MaterialTheme.typography.bodySmall, color = p.inkSoft, modifier = Modifier.padding(horizontal = 20.dp, vertical = 2.dp))
            error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.danger, modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp)) }
            Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                SheetButton(stringResource(R.string.chat_cancel), primary = false, enabled = true, tag = "mode.save.cancel", onClick = onDismiss)
                SheetButton(stringResource(R.string.mode_save), primary = true, enabled = name.isNotBlank() && !busy, tag = "mode.save.confirm") { onSave(name.trim(), star) }
            }
        }
    }
}

@Composable
private fun NameDialog(title: String, initial: String, confirm: String, onDismiss: () -> Unit, onDone: (String) -> Unit) {
    var text by remember { mutableStateOf(initial) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            OutlinedTextField(
                value = text, onValueChange = { text = it.take(MODE_NAME_MAX) }, singleLine = true, label = { Text(stringResource(R.string.mode_name)) },
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
                modifier = Modifier.fillMaxWidth().testTag("mode.rename.field"),
            )
        },
        confirmButton = { TextButton(onClick = { onDone(text.trim()) }, enabled = text.isNotBlank(), modifier = Modifier.testTag("mode.rename.confirm")) { Text(confirm) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.chat_cancel)) } },
    )
}
