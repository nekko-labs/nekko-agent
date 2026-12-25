package com.nekko.android.ui.chat

import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.UnfoldMore
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.chat.ChatUi
import com.nekko.android.chat.FolderSource
import com.nekko.android.data.ComputersRepository
import com.nekko.android.data.ComputersState
import com.nekko.android.ui.security.YoloWarning
import com.nekko.android.ui.security.YoloWarningDialog
import com.nekko.android.ui.security.skipsYoloWarning
import com.nekko.android.ui.simple.LocalSimple
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.ActionNotes
import com.nekko.protocol.Channels
import com.nekko.protocol.ChatConfigurationRules
import com.nekko.protocol.ChatFolders
import com.nekko.protocol.ModeState
import com.nekko.protocol.NewChatStart
import com.nekko.protocol.PcSettings.ChatMode
import com.nekko.protocol.RelayException
import com.nekko.protocol.RelayState
import com.nekko.protocol.SavedMode
import com.nekko.protocol.SavedModes
import com.nekko.protocol.SkillSummary
import com.nekko.protocol.WorkspaceFolder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

/**
 * New chat's Configurations sheet (#5567, #5569, #5724). Simple is where the chat runs and its Approvals. Advanced is the
 * computer's saved configurations as pills, then the same rows an open chat has ([AdvancedSettings]), with the computer and
 * the main folder still to pick. The chat does not exist yet, so nothing here changes the computer: each choice stays with
 * the draft.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun NewChatConfigurationsSheet(
    configurations: List<SavedMode>,
    /** What the chat starts with: the configuration and what was changed from it. */
    start: NewChatStart,
    /** The picked model's provider: some rows depend on what runs the chat. */
    providerId: String?,
    computers: ComputersState,
    skills: List<SkillSummary>,
    actions: ModeSheetActions,
    approvals: ChatMode,
    onPick: (SavedMode) -> Unit,
    onApprovals: (ChatMode) -> Unit,
    onDismiss: () -> Unit,
    /** The computer and folder rows ([PlaceRow]), which New chat owns. */
    runOn: @Composable () -> Unit,
) {
    val p = Nekko.palette
    val simple = LocalSimple.current
    val skipWarning = skipsYoloWarning()
    var error by remember { mutableStateOf<String?>(null) }
    // What turning on No restrictions goes on to do, while its warning shows.
    var afterWarning by remember { mutableStateOf<(() -> Unit)?>(null) }
    fun raise(to: ChatMode, then: () -> Unit) {
        if (YoloWarning.needed(approvals, to, skipWarning)) afterWarning = then else then()
    }
    val pickApprovals: (ChatMode) -> Unit = { m -> raise(m) { onApprovals(m) } }
    val current = start.configuration
    val chat = newChatUi(start, providerId, computers, skills)
    val ms = checkNotNull(chat.modeState)
    val sandboxed = ms.current.executionMode == "sandbox"
    val edited = start.changed.isNotEmpty()
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = p.paper, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().navigationBarsPadding().verticalScroll(rememberScrollState()).padding(bottom = 12.dp).testTag("newChat.configurationsSheet")) {
            ViewSwitch(simple.expert, simple.setExpert, Modifier.padding(start = 16.dp, end = 16.dp, bottom = 8.dp))
            if (simple.expert && configurations.isNotEmpty()) FlowRow(
                Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                configurations.forEach { c ->
                    val style = if (c.id != current?.id) PillStyle.PLAIN else if (edited) PillStyle.EDITED else PillStyle.ACTIVE
                    ConfigurationPill(ModePill(c, style, c.id == start.starred?.id), "newChat.configuration.${c.id}") {
                        raise(c.options.mode) { onPick(c) }
                    }
                }
            }
            error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.danger, modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp)) }
            // A Sandbox is set up on the computer, so one picked here leaves where the chat runs.
            if (start.picked?.options?.executionMode == "sandbox" && !sandboxed) {
                Text(stringResource(R.string.mode_sheet_needs_computer), style = MaterialTheme.typography.bodySmall, color = p.inkSoft, modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp))
            }
            if (simple.expert) {
                AdvancedSettings(
                    chat, ms, modeSheetState(ms, start.starred?.id, running = false), computers, actions, busy = false,
                    onApprovals = pickApprovals, onFailure = { error = it }, runOn = runOn,
                )
            } else {
                Section(stringResource(R.string.configurations_where))
                runOn()
                ConnectedFolders(chat, computers, actions, "mode.simple.folders", onFailure = { error = it })
                if (simple.shown("asks")) {
                    Section(stringResource(R.string.mode_sheet_approvals))
                    ApprovalRows(ms.current.mode, locked = sandboxed, enabled = true, pickApprovals)
                }
                val off = chat.disabledTools.size
                AlsoSetLine(newChatAlsoSet(start, ms) + listOfNotNull(if (off > 0) stringResource(R.string.mode_simple_tools_off, off) else null)) { simple.setExpert(true) }
            }
        }
    }
    afterWarning?.let { go -> YoloWarningDialog(onKeepAsking = { afterWarning = null }, onTurnOn = { afterWarning = null; go() }) }
}

/** What Simple names on its last line: every set choice it has no row for. Being in a worktree is how chats start. */
internal fun newChatAlsoSet(start: NewChatStart, ms: ModeState): List<String> =
    SavedModes.iconParts(ms.current).filter { it.key !in setOf("approvals", "models", "effort", "where") }.map { it.label } + start.alsoSet

/** The chat New chat's choices would start, as the Advanced rows read one. */
internal fun newChatUi(start: NewChatStart, providerId: String?, computers: ComputersState, skills: List<SkillSummary>): ChatUi {
    val s = start.session
    return ChatUi(
        ready = true, title = "", subtitle = "", blocks = emptyList(), running = false, approval = null, question = null, error = null, blocked = null,
        queued = emptyList(), rate = null, skills = skills, providerId = providerId, runOptions = s.runOptions, disabledTools = s.disabledTools, mode = s.mode,
        workspaceId = s.workspaceId, supportingWorkspaceIds = s.supportingWorkspaceIds, approachSkills = s.approachSkills.orEmpty(),
        savedPromptIds = s.savedPromptIds, disabledMcpServers = s.disabledMcpServers.orEmpty(), disabledConnectors = s.disabledConnectors.orEmpty(),
        orchestrationMode = s.orchestrationMode, readOtherChats = s.readOtherChats,
        modeState = SavedModes.state(s, computers.pcSettings.savedModes, computers.pcSettings.effectiveMode, null),
    )
}

/**
 * New chat's side of the Advanced rows: every change goes to the draft ([set], [setFolders]), and to the computer when the
 * chat starts. [now] is read at each change, so quick taps build on each other.
 */
internal fun newChatActions(
    repo: ComputersRepository,
    resources: android.content.res.Resources,
    now: () -> NewChatStart,
    set: (key: String, value: JsonElement) -> Unit,
    setFolders: (main: String?, others: List<String>) -> Unit,
): ModeSheetActions {
    fun put(key: String, list: List<String>) = set(key, JsonArray(list.map(::JsonPrimitive)))
    fun online() = repo.state.value.conn == RelayState.ONLINE
    return ModeSheetActions(
        // The sheet picks configurations and Approvals itself, and a chat that doesn't exist has allowed nothing yet.
        apply = { _, _ -> com.nekko.protocol.ApplyResult(null, null) }, edit = { _, _ -> }, setApprovals = { _, _ -> }, stopReply = {},
        revokeTool = {}, forgetRecipient = {},
        setRunOption = { key, value -> set(key, value) },
        tools = {
            if (!online()) throw RelayException(resources.getString(R.string.adv_reconnect_tools))
            com.nekko.protocol.ToolInfo.list(repo.caller.call(Channels.TOOLS_LIST))
        },
        setTool = { name, on -> put("disabledTools", now().session.disabledTools - name + if (on) emptyList() else listOf(name)) },
        setApproachSkill = { name, on -> put("approachSkills", ChatConfigurationRules.picked(now().session.approachSkills.orEmpty(), name, on)) },
        setSavedPrompt = { id, on -> put("savedPromptIds", ChatConfigurationRules.picked(now().session.savedPromptIds, id, on)) },
        setMcpServer = { id, on -> put("disabledMcpServers", ChatConfigurationRules.offList(now().session.disabledMcpServers.orEmpty(), id, on)) },
        setConnector = { kind, on -> put("disabledConnectors", ChatConfigurationRules.offList(now().session.disabledConnectors.orEmpty(), kind, on)) },
        // Taking out the main folder makes the next one the main folder.
        removeFolder = { id -> (now().let { listOfNotNull(it.workspaceId) + it.supportingWorkspaceIds } - id).let { setFolders(it.firstOrNull(), it.drop(1)) } },
        makeMain = { id -> (now().let { listOfNotNull(it.workspaceId) + it.supportingWorkspaceIds } - id).let { setFolders(id, it) } },
        setDefaultFolder = repo::setDefaultWorkspace,
        environment = NewChatFolders(repo, resources, now, setFolders),
    )
}

/** The folder picker's folders before there is a chat. The first one chosen is the main folder, as on the computer. */
private class NewChatFolders(
    private val repo: ComputersRepository,
    private val resources: android.content.res.Resources,
    private val now: () -> NewChatStart,
    private val setFolders: (String?, List<String>) -> Unit,
) : FolderSource {
    /** The computer's saved folders; the ones last seen while it is out of reach. */
    override suspend fun foldersToPick(): List<WorkspaceFolder> {
        if (repo.state.value.conn == RelayState.ONLINE) {
            val saved = WorkspaceFolder.list(repo.caller.call(Channels.WORKSPACE_LIST))
            if (saved.isNotEmpty()) repo.setWorkspaces(saved)
        }
        return now().let { ChatFolders.pickable(repo.state.value.workspaces, it.workspaceId, it.supportingWorkspaceIds) }
    }

    override suspend fun addSavedFolder(folder: WorkspaceFolder): String {
        val s = now()
        if (s.workspaceId == null) setFolders(folder.id, s.supportingWorkspaceIds - folder.id)
        else ChatFolders.supportingWith(s.workspaceId, s.supportingWorkspaceIds, folder.id)?.let { setFolders(s.workspaceId, it) }
        return ActionNotes.folder(folder.name, folder.path ?: folder.name)
    }

    /** A path typed on the phone is saved on the computer first, which asks for the fingerprint or screen lock. */
    override suspend fun addTypedFolder(path: String): String {
        val p = path.trim()
        if (repo.state.value.conn != RelayState.ONLINE) throw RelayException(resources.getString(R.string.adv_reconnect_folder))
        repo.addWorkspace(p)
        val folder = repo.state.value.workspaces.firstOrNull { f -> f.path?.let { ChatFolders.samePath(it, p) } == true }
            ?: throw RelayException("Couldn't add $p: it isn't a folder this app can open.")
        return addSavedFolder(folder)
    }
}

/** A row of the sheet whose value is a menu: the computer, the main folder. */
@Composable
internal fun PlaceRow(icon: @Composable () -> Unit, title: String, value: String, tag: String, menu: @Composable (close: () -> Unit) -> Unit) {
    val p = Nekko.palette
    var open by remember { mutableStateOf(false) }
    Box {
        Row(
            Modifier.fillMaxWidth().clickable(role = Role.Button) { open = true }.heightIn(min = 52.dp).padding(horizontal = 20.dp).semantics(mergeDescendants = true) {}.testTag(tag),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Box(Modifier.size(20.dp), contentAlignment = Alignment.Center) { icon() }
            Text(title, style = MaterialTheme.typography.bodyLarge, color = p.ink)
            Text(value, style = MaterialTheme.typography.bodyMedium, color = p.inkSoft, maxLines = 1, overflow = TextOverflow.MiddleEllipsis, textAlign = TextAlign.End, modifier = Modifier.weight(1f))
            Icon(Icons.Outlined.UnfoldMore, contentDescription = null, tint = p.inkFaint, modifier = Modifier.size(18.dp))
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = p.surface, shape = RoundedCornerShape(14.dp)) { menu { open = false } }
    }
}
