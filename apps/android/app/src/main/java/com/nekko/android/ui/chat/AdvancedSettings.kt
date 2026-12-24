package com.nekko.android.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.AccountTree
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Cloud
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Dns
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.Forum
import androidx.compose.material.icons.outlined.Laptop
import androidx.compose.material.icons.outlined.Power
import androidx.compose.material.icons.outlined.Psychology
import androidx.compose.material.icons.outlined.Public
import androidx.compose.material.icons.outlined.PublicOff
import androidx.compose.material.icons.outlined.Route
import androidx.compose.material.icons.outlined.ViewInAr
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material.icons.outlined.Build
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.chat.ChatUi
import com.nekko.android.data.ComputersState
import com.nekko.android.ui.simple.LocalSimple
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.ChatConfigurationRules
import com.nekko.protocol.ChatConfigurationRules.Lock
import com.nekko.protocol.LocalProviders
import com.nekko.protocol.ModeState
import com.nekko.protocol.OrchestrationChoice
import com.nekko.protocol.PcSettings.ChatMode
import com.nekko.protocol.RelayState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull

/** The facts the Advanced rows depend on, read from the chat and its computer (the iPhone's `AdvancedChatSettings.facts`). */
internal fun advancedFacts(chat: ChatUi, ms: ModeState, computers: ComputersState): ChatConfigurationRules.Facts {
    val provider = computers.providers.firstOrNull { it.id == chat.providerId }
    return ChatConfigurationRules.Facts(
        sandbox = ms.current.executionMode == "sandbox",
        incognito = ms.current.incognito,
        offline = ms.current.offline,
        cloudModel = provider?.let { !LocalProviders.isLocal(it.kind) } ?: false,
        // Until the provider list places the chat, code mode says it is checking (as the desktop does).
        engine = ChatConfigurationRules.Engine.of(provider?.kind),
        computerStrategy = computers.pcSettings.orchestrationStrategy,
        spawnAgentOff = "spawn_agent" in chat.disabledTools,
        started = chat.started || chat.running,
    )
}

@Composable
private fun lockText(lock: Lock): String = stringResource(
    when (lock) {
        Lock.SANDBOX_COPY -> R.string.adv_lock_sandbox_copy
        Lock.STARTED -> R.string.adv_lock_started
        Lock.SANDBOX -> R.string.adv_lock_sandbox
        Lock.INCOGNITO_MEMORY -> R.string.adv_lock_incognito_memory
        Lock.INCOGNITO_COMES_BACK -> R.string.adv_lock_incognito_comes_back
        Lock.SANDBOX_READS_NOTHING -> R.string.adv_lock_sandbox_reads_nothing
        Lock.CLOUD_NEEDS_INTERNET -> R.string.adv_lock_cloud_needs_internet
        Lock.OFFLINE -> R.string.adv_lock_offline
        Lock.CLAUDE_CODE_SUBAGENTS -> R.string.adv_lock_claude_code_subagents
        Lock.AGENT_APP_SUBAGENTS -> R.string.adv_lock_agent_app_subagents
        Lock.COMPUTER_SOLO -> R.string.adv_lock_computer_solo
        Lock.NO_SUBAGENTS_HERE -> R.string.adv_lock_no_subagents_here
        Lock.SANDBOX_TOOL_LIST -> R.string.adv_lock_sandbox_tool_list
        Lock.CLAUDE_CODE_TOOLS -> R.string.adv_lock_claude_code_tools
        Lock.AGENT_APP_TOOLS -> R.string.adv_lock_agent_app_tools
        Lock.CHECKING -> R.string.adv_lock_checking
    },
)

private enum class Opened { SKILLS, PROMPTS, TOOLS, MCP, CONNECTORS, FOLDERS, GRANTS }

/**
 * Advanced's own settings for a chat: every row of the desktop's Advanced Configurations panel, in its order and
 * groups (Environment, Privacy, Approach), each changeable from the phone (#5707). A row that can't change from here,
 * or not with these settings, stays and says why, as the desktop's does. New chat shows it too, before there is a chat
 * (#5724), with [runOn] and [mainFolder] still to pick. The iPhone's twin is `AdvancedChatSettings`.
 */
@Composable
internal fun AdvancedSettings(
    chat: ChatUi,
    ms: ModeState,
    view: ModeSheetState,
    computers: ComputersState,
    actions: ModeSheetActions,
    busy: Boolean,
    onApprovals: (ChatMode) -> Unit,
    onFailure: (String) -> Unit,
    /** New chat's Run on menu, in place of the row that says where a started chat runs. */
    runOn: (@Composable () -> Unit)? = null,
    /** New chat's main folder menu, first in the folders' sheet. */
    mainFolder: (@Composable () -> Unit)? = null,
) {
    val scope = rememberCoroutineScope()
    val resources = LocalResources.current
    val f = advancedFacts(chat, ms, computers)
    var opened by remember { mutableStateOf<Opened?>(null) }
    fun change(work: suspend () -> Unit) {
        scope.launch {
            try { work() } catch (x: CancellationException) { throw x } catch (x: Exception) { onFailure(x.message ?: resources.getString(R.string.chat_change_failed)) }
        }
    }
    fun set(key: String, value: kotlinx.serialization.json.JsonElement) = change { actions.setRunOption(key, value) }
    val ro = chat.runOptions
    fun on(key: String) = (ro[key] as? JsonPrimitive)?.booleanOrNull == true
    fun text(key: String) = (ro[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull

    Section(stringResource(R.string.adv_environment))
    if (runOn != null) {
        runOn()
        if (f.sandbox) AdvRow(Icons.Outlined.ViewInAr, stringResource(R.string.mode_sheet_sandbox), stringResource(R.string.adv_starts_in_sandbox), tag = "mode.adv.sandbox")
    } else AdvRow(
        if (f.sandbox) Icons.Outlined.ViewInAr else Icons.Outlined.Laptop, stringResource(R.string.adv_run_on),
        stringResource(if (f.sandbox) R.string.adv_run_on_sandbox_detail else R.string.adv_run_on_detail),
        value = if (f.sandbox) stringResource(R.string.mode_sheet_sandbox) else computers.computers.firstOrNull { it.id == computers.activeId }?.name.orEmpty(),
        tag = "mode.adv.runOn",
    )
    val worktreeLock = ChatConfigurationRules.worktreeLock(f)
    AdvSwitch(
        Icons.Outlined.AccountTree, stringResource(R.string.adv_worktrees), worktreeLock?.let { lockText(it) } ?: stringResource(R.string.adv_worktrees_detail),
        checked = ms.current.executionMode == "worktree", enabled = !busy && worktreeLock == null, tag = "mode.adv.worktree",
    ) { set("gitIsolation", JsonPrimitive(it)) }
    val folderNames = (listOfNotNull(chat.workspaceId) + chat.supportingWorkspaceIds).map { id -> computers.workspaces.firstOrNull { it.id == id }?.name ?: id }
    AdvRow(Icons.Outlined.Folder, stringResource(R.string.adv_folders), null, folderNames.joinToString(", ").ifEmpty { stringResource(R.string.mode_simple_no_folder) }, opens = true, tag = "mode.adv.folders") { opened = Opened.FOLDERS }
    val memoryLock = ChatConfigurationRules.memoryLock(f)
    val memory = text("memory") ?: "all"
    AdvChoice(
        Icons.Outlined.Psychology, stringResource(R.string.adv_memory),
        memoryLock?.let { lockText(it) } ?: stringResource(when (memory) { "project" -> R.string.adv_memory_project_detail; "off" -> R.string.adv_memory_off_detail; else -> R.string.adv_memory_all_detail }),
        listOf("all" to stringResource(R.string.adv_memory_all), "project" to stringResource(R.string.adv_memory_project), "off" to stringResource(R.string.adv_memory_off)),
        selected = memory, enabled = !busy && memoryLock == null, tag = "mode.adv.memory",
    ) { set("memory", JsonPrimitive(it)) }

    Section(stringResource(R.string.adv_run_with_every_chat))
    AdvRow(Icons.Outlined.AutoAwesome, stringResource(R.string.adv_skills), null, added(chat.approachSkills.size), opens = true, tag = "mode.adv.skills") { opened = Opened.SKILLS }
    val promptsLock = ChatConfigurationRules.savedPromptsLock(f)
    AdvRow(Icons.Outlined.Description, stringResource(R.string.adv_saved_prompt), null, promptsLock?.let { lockText(it) } ?: added(chat.savedPromptIds.size), opens = true, tag = "mode.adv.prompts") { opened = Opened.PROMPTS }

    Section(stringResource(R.string.mode_sheet_privacy))
    AdvSwitch(Icons.Outlined.VisibilityOff, stringResource(R.string.mode_simple_incognito), stringResource(R.string.adv_incognito_detail), checked = f.incognito, enabled = !busy, tag = "mode.adv.incognito") {
        set("incognito", JsonPrimitive(it))
    }
    val readLock = ChatConfigurationRules.readOtherChatsLock(f)
    AdvSwitch(
        Icons.Outlined.Forum, stringResource(R.string.adv_read_other_chats), readLock?.let { lockText(it) } ?: stringResource(R.string.adv_read_other_chats_detail),
        checked = chat.readOtherChats != false && readLock == null, enabled = !busy && readLock == null, tag = "mode.adv.readOtherChats",
    ) { set("readOtherChats", JsonPrimitive(it)) }
    val netLock = ChatConfigurationRules.internetLock(f)
    AdvSwitch(
        if (f.offline) Icons.Outlined.PublicOff else Icons.Outlined.Public, stringResource(R.string.adv_internet),
        netLock?.let { lockText(it) } ?: stringResource(if (f.offline) R.string.adv_internet_off else R.string.adv_internet_on),
        checked = !f.offline, enabled = !busy && netLock == null, tag = "mode.adv.internet",
    ) { set("offline", JsonPrimitive(!it)) }
    if (LocalSimple.current.shown("asks")) {
        Text(stringResource(R.string.mode_sheet_approvals), style = MaterialTheme.typography.bodyLarge, color = Nekko.palette.ink, modifier = Modifier.padding(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 6.dp))
        ApprovalSegments(ms.current.mode, view.approvalsLocked, !busy, onApprovals)
    }
    AdvRow(Icons.Outlined.Build, stringResource(R.string.mode_sheet_tools), null,
        if (chat.disabledTools.isEmpty()) stringResource(R.string.adv_all_on) else stringResource(R.string.mode_simple_tools_off, chat.disabledTools.size), opens = true, tag = "run.disabledTools") { opened = Opened.TOOLS }
    val outside = ChatConfigurationRules.outsideLock(f)
    val servers = computers.pcSettings.mcpServers
    AdvRow(Icons.Outlined.Dns, stringResource(R.string.adv_mcp), null,
        outside?.let { lockText(it) } ?: servers?.let { list -> stringResource(R.string.adv_count_on, list.count { it.enabled && it.id !in chat.disabledMcpServers }, list.size) } ?: stringResource(R.string.mode_sheet_on_computer),
        opens = true, tag = "mode.adv.mcp") { opened = Opened.MCP }
    val kinds = computers.pcSettings.connectors
    AdvRow(Icons.Outlined.Power, stringResource(R.string.adv_connectors), null,
        outside?.let { lockText(it) } ?: kinds?.let { list -> stringResource(R.string.adv_count_on, list.count { it !in chat.disabledConnectors }, list.size) } ?: stringResource(R.string.mode_sheet_on_computer),
        opens = true, tag = "mode.adv.connectors") { opened = Opened.CONNECTORS }
    // Whatever the controls shown: taking one back is a safety action, not a run setting.
    if (chat.allowedMcpTools.isNotEmpty() || chat.knownRecipients.isNotEmpty()) {
        AdvRow(null, stringResource(R.string.grants_title), null, "${chat.allowedMcpTools.size + chat.knownRecipients.size}", opens = true, tag = "run.grants") { opened = Opened.GRANTS }
    }

    Section(stringResource(R.string.mode_sheet_approach))
    val orchestrationLock = ChatConfigurationRules.orchestrationLock(f)
    AdvChoice(
        Icons.Outlined.Route, stringResource(R.string.adv_orchestration), orchestrationLock?.let { lockText(it) } ?: stringResource(R.string.adv_orchestration_detail),
        OrchestrationChoice.entries.map { it.wire to stringResource(when (it) { OrchestrationChoice.SOLO -> R.string.adv_orch_solo; OrchestrationChoice.SWARM -> R.string.adv_orch_swarm; OrchestrationChoice.BALANCED -> R.string.adv_orch_balanced }) },
        selected = OrchestrationChoice.effective(chat.orchestrationMode, computers.pcSettings.orchestrationStrategy).wire,
        enabled = !busy && orchestrationLock == null, tag = "mode.adv.orchestration",
    ) { set("orchestrationMode", JsonPrimitive(it)) }
    val codeLock = ChatConfigurationRules.codeModeLock(f)
    AdvSwitch(
        Icons.Outlined.Code, stringResource(R.string.adv_code_mode), codeLock?.let { lockText(it) } ?: stringResource(R.string.adv_code_mode_detail),
        checked = codeLock == null && ChatConfigurationRules.codeMode(text("toolApproach")), enabled = !busy && codeLock == null, tag = "mode.adv.codeMode",
    ) { set("toolApproach", JsonPrimitive(if (it) "code" else "list")) }

    // Where the chat's models run sits with the model picker on the desktop; a phone sets it here.
    Section(stringResource(R.string.mode_sheet_models))
    AdvSwitch(Icons.Outlined.AutoAwesome, stringResource(R.string.adv_auto_model), null, checked = on("autoModel"), enabled = !busy, tag = "mode.adv.autoModel") { set("autoModel", JsonPrimitive(it)) }
    AdvSwitch(Icons.Outlined.Cloud, stringResource(R.string.adv_cloud_only), null, checked = on("cloudOnly"), enabled = !busy, tag = "mode.adv.cloudOnly") { set("cloudOnly", JsonPrimitive(it)) }

    // New chat opens offline too: a list the phone could not read is not an empty one.
    val away = if (computers.conn == RelayState.ONLINE) null else stringResource(R.string.adv_reconnect_list)
    when (opened) {
        Opened.SKILLS -> PickSheet(
            stringResource(R.string.adv_skills), stringResource(R.string.adv_skills_note), away ?: stringResource(R.string.adv_skills_empty),
            chat.skills.map { PickItem(it.name, "/${it.name}", it.description) }, chat.approachSkills, { opened = null },
        ) { id, on -> actions.setApproachSkill(id, on) }
        Opened.PROMPTS -> PickSheet(
            stringResource(R.string.adv_saved_prompt), stringResource(if (promptsLock != null) R.string.adv_prompts_note_sandbox else R.string.adv_prompts_note), away ?: stringResource(R.string.adv_prompts_empty),
            computers.pcSettings.prompts.map { PickItem(it.id, it.name, it.body.replace('\n', ' ')) }, chat.savedPromptIds, { opened = null },
        ) { id, on -> actions.setSavedPrompt(id, on) }
        Opened.TOOLS -> ToolsSheet(chat.disabledTools, actions.tools, actions.setTool, onDismiss = { opened = null })
        Opened.MCP -> SwitchSheet(
            stringResource(R.string.adv_mcp),
            stringResource(if (f.sandbox) R.string.adv_mcp_note_sandbox else if (f.offline) R.string.adv_mcp_note_offline else R.string.adv_mcp_note),
            away ?: stringResource(if (servers == null) R.string.adv_mcp_old else R.string.adv_mcp_empty),
            servers.orEmpty().map { SwitchItem(it.id, it.name, if (it.enabled) null else stringResource(R.string.adv_mcp_off_everywhere), locked = !it.enabled || outside != null) },
            on = { it !in chat.disabledMcpServers }, onDismiss = { opened = null },
        ) { id, on -> actions.setMcpServer(id, on) }
        Opened.CONNECTORS -> SwitchSheet(
            stringResource(R.string.adv_connectors),
            stringResource(if (f.sandbox) R.string.adv_connectors_note_sandbox else if (f.offline) R.string.adv_connectors_note_offline else R.string.adv_connectors_note),
            away ?: stringResource(if (kinds == null) R.string.adv_connectors_old else R.string.adv_connectors_empty),
            kinds.orEmpty().map { SwitchItem(it, ChatConfigurationRules.connectorName(it), null, locked = outside != null) },
            on = { it !in chat.disabledConnectors }, onDismiss = { opened = null },
        ) { id, on -> actions.setConnector(id, on) }
        Opened.FOLDERS -> FoldersSheet(chat, computers, actions, mainFolder, onDismiss = { opened = null })
        Opened.GRANTS -> GrantsSheet(chat.allowedMcpTools, chat.knownRecipients, actions.revokeTool, actions.forgetRecipient, onDismiss = { opened = null })
        null -> Unit
    }
}

@Composable
private fun added(n: Int) = if (n == 0) stringResource(R.string.adv_none) else stringResource(R.string.adv_added, n)

/** A row: an icon, a title, an optional line under it and a value at the end; an arrow when it opens a list. */
@Composable
private fun AdvRow(icon: ImageVector?, title: String, detail: String?, value: String? = null, opens: Boolean = false, tag: String, onClick: (() -> Unit)? = null) {
    val p = Nekko.palette
    SettingRow(icon, title, detail, (if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier).testTag(tag)) {
        value?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = p.inkSoft, maxLines = 1, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.End, modifier = Modifier.widthIn(max = 160.dp)) }
        if (opens) Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null, tint = p.inkFaint)
    }
}

/** A row with a switch. A locked one stays, off and faint, with its reason as the line under it. */
@Composable
private fun AdvSwitch(icon: ImageVector, title: String, detail: String?, checked: Boolean, enabled: Boolean, tag: String, onChange: (Boolean) -> Unit) {
    SettingRow(icon, title, detail, Modifier.testTag(tag)) {
        Switch(checked = checked, enabled = enabled, onCheckedChange = onChange, modifier = Modifier.semantics { contentDescription = title })
    }
}

/** A row with a choice of a few values as segments under its title (the desktop's tiles). Locked: the reason, no segments. */
@Composable
private fun AdvChoice(icon: ImageVector, title: String, detail: String?, options: List<Pair<String, String>>, selected: String, enabled: Boolean, tag: String, onPick: (String) -> Unit) {
    val p = Nekko.palette
    Column(Modifier.fillMaxWidth().testTag(tag)) {
        SettingRow(icon, title, detail)
        if (enabled) Row(
            Modifier.fillMaxWidth().padding(horizontal = 20.dp).background(p.surface2, RoundedCornerShape(16.dp)).padding(3.dp).selectableGroup(),
        ) {
            options.forEach { (value, label) ->
                val on = value == selected
                Box(
                    Modifier.weight(1f).heightIn(min = 44.dp).clip(RoundedCornerShape(13.dp))
                        .background(if (on) p.surface else Color.Transparent, RoundedCornerShape(13.dp))
                        .selectable(selected = on, role = Role.RadioButton) { if (!on) onPick(value) }
                        .padding(horizontal = 4.dp).testTag("$tag.$value"),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(label, style = MaterialTheme.typography.labelMedium, color = if (on) p.ink else p.inkSoft, maxLines = 2, textAlign = TextAlign.Center)
                }
            }
        }
    }
}

private data class PickItem(val id: String, val name: String, val detail: String)

/** Skills or saved prompts this chat always carries: tap one to add or take it out; the order added is the order they run in. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PickSheet(title: String, note: String, empty: String, items: List<PickItem>, picked: List<String>, onDismiss: () -> Unit, onSet: suspend (String, Boolean) -> Unit) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf<String?>(null) }
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = p.paper, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().padding(bottom = 24.dp).verticalScroll(rememberScrollState()).testTag("mode.adv.pick")) {
            Text(title, style = MaterialTheme.typography.titleMedium, color = p.ink, modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp))
            error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.danger, modifier = Modifier.padding(horizontal = 20.dp)) }
            if (items.isEmpty()) Text(empty, style = MaterialTheme.typography.bodySmall, color = p.inkSoft, modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp))
            items.forEach { item ->
                val on = item.id in picked
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 56.dp)
                        .selectable(selected = on, enabled = busy == null, role = Role.Checkbox) {
                            busy = item.id
                            error = null
                            scope.launch {
                                try { onSet(item.id, !on) } catch (x: CancellationException) { throw x } catch (x: Exception) { error = x.message } finally { busy = null }
                            }
                        }
                        .padding(horizontal = 20.dp).testTag("pick.${item.id}").semantics { selected = on },
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(item.name, style = MaterialTheme.typography.bodyLarge, color = if (on) p.accent else p.ink)
                        if (item.detail.isNotEmpty()) Text(item.detail, style = MaterialTheme.typography.bodySmall, color = p.inkSoft, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    if (on) Icon(Icons.Outlined.Check, contentDescription = null, tint = p.accent, modifier = Modifier.size(20.dp))
                }
            }
            Text(note, style = MaterialTheme.typography.bodySmall, color = p.inkSoft, modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp))
        }
    }
}

private data class SwitchItem(val id: String, val name: String, val detail: String?, val locked: Boolean)

/** MCP servers or connectors, each with a switch for this chat; one off everywhere, or while the chat can't reach outside, stays off. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SwitchSheet(title: String, note: String, empty: String, items: List<SwitchItem>, on: (String) -> Boolean, onDismiss: () -> Unit, onSet: suspend (String, Boolean) -> Unit) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    var error by remember { mutableStateOf<String?>(null) }
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = p.paper, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().padding(bottom = 24.dp).verticalScroll(rememberScrollState()).testTag("mode.adv.switches")) {
            Text(title, style = MaterialTheme.typography.titleMedium, color = p.ink, modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp))
            error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.danger, modifier = Modifier.padding(horizontal = 20.dp)) }
            Text(note, style = MaterialTheme.typography.bodySmall, color = p.inkSoft, modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp))
            if (items.isEmpty()) Text(empty, style = MaterialTheme.typography.bodySmall, color = p.inkSoft, modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp))
            items.forEach { item ->
                SettingRow(null, item.name, item.detail, Modifier.testTag("switch.${item.id}")) {
                    Switch(
                        checked = on(item.id) && !item.locked, enabled = !item.locked,
                        onCheckedChange = { next ->
                            error = null
                            scope.launch { try { onSet(item.id, next) } catch (x: CancellationException) { throw x } catch (x: Exception) { error = x.message } }
                        },
                        modifier = Modifier.semantics { contentDescription = item.name },
                    )
                }
            }
        }
    }
}

/** The chat's folders: the main one first (set when the chat starts, so New chat can still pick it), then the others, each with a remove button; Add a folder opens the picker. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun FoldersSheet(chat: ChatUi, computers: ComputersState, actions: ModeSheetActions, mainFolder: (@Composable () -> Unit)?, onDismiss: () -> Unit) {
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    var error by remember { mutableStateOf<String?>(null) }
    var adding by remember { mutableStateOf(false) }
    fun name(id: String) = computers.workspaces.firstOrNull { it.id == id }?.name ?: id
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = p.paper, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().padding(bottom = 24.dp).verticalScroll(rememberScrollState()).testTag("mode.adv.foldersSheet")) {
            Text(stringResource(R.string.adv_folders), style = MaterialTheme.typography.titleMedium, color = p.ink, modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp))
            error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.danger, modifier = Modifier.padding(horizontal = 20.dp)) }
            if (mainFolder != null) mainFolder()
            else chat.workspaceId?.let { SettingRow(Icons.Outlined.Folder, name(it), stringResource(R.string.adv_main_folder), Modifier.testTag("folders.main")) }
            chat.supportingWorkspaceIds.forEach { id ->
                val label = stringResource(R.string.adv_remove_folder, name(id))
                SettingRow(Icons.Outlined.Folder, name(id), null, Modifier.testTag("folders.$id")) {
                    IconButton(
                        onClick = { scope.launch { try { actions.removeFolder(id) } catch (x: CancellationException) { throw x } catch (x: Exception) { error = x.message } } },
                        enabled = !chat.running, modifier = Modifier.semantics { contentDescription = label },
                    ) { Icon(Icons.Outlined.Close, contentDescription = null, tint = p.inkSoft) }
                }
            }
            if (actions.environment != null) {
                TextButton(onClick = { adding = true }, enabled = !chat.running, modifier = Modifier.padding(horizontal = 8.dp).heightIn(min = 48.dp).testTag("folders.add")) {
                    Icon(Icons.Outlined.Add, contentDescription = null, tint = p.accent, modifier = Modifier.size(18.dp))
                    Text(stringResource(R.string.adv_add_folder), color = p.accent, modifier = Modifier.padding(start = 8.dp))
                }
            }
            if (chat.running) Text(stringResource(R.string.adv_folders_busy), style = MaterialTheme.typography.bodySmall, color = p.inkSoft, modifier = Modifier.padding(horizontal = 20.dp))
        }
    }
    val env = actions.environment
    if (adding && env != null) FolderPickerSheet(env, onDismiss = { adding = false }, onAdded = { adding = false; scope.launch { runCatching { actions.reload() } } })
}
