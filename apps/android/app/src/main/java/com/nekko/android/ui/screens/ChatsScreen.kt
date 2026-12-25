package com.nekko.android.ui.screens

import androidx.compose.material.icons.outlined.Image

import androidx.compose.ui.graphics.graphicsLayer

import androidx.compose.ui.graphics.drawscope.Stroke

import androidx.compose.ui.geometry.Size

import androidx.compose.ui.geometry.Offset

import androidx.compose.ui.draw.drawBehind

import androidx.compose.foundation.layout.width

import androidx.compose.foundation.layout.fillMaxHeight

import androidx.compose.foundation.layout.IntrinsicSize

import androidx.annotation.StringRes
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.platform.LocalResources
import com.nekko.android.R
import com.nekko.android.ui.components.NextUpButton
import com.nekko.android.ui.components.nextUpPull
import com.nekko.protocol.AgentRows
import com.nekko.protocol.Watchers
import com.nekko.android.ui.chat.WatcherMenu
import com.nekko.android.ui.chat.RowChip
import androidx.compose.material.icons.filled.Outbox
import kotlinx.coroutines.flow.MutableStateFlow
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.material3.OutlinedButton
import androidx.compose.material.icons.outlined.Cloud
import androidx.compose.ui.platform.LocalContext
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.layout.heightIn
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.graphics.Color
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.DropdownMenu
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.SwapVert
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.automirrored.outlined.Sort
import androidx.compose.material.icons.automirrored.filled.Sort
import com.nekko.android.data.PhonePrefs
import com.nekko.android.data.AllChats
import com.nekko.protocol.ChatPlace
import androidx.compose.material.icons.filled.PhoneAndroid
import androidx.compose.material.icons.filled.Tune
import com.nekko.android.data.ChatListPrefs
import com.nekko.protocol.ChatGroupOrder
import com.nekko.protocol.DraftStore
import com.nekko.protocol.ChatSections
import com.nekko.protocol.ChatSection
import com.nekko.protocol.ChatListView
import androidx.compose.foundation.background
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Logout
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.clearAndSetSemantics
import com.nekko.android.ui.components.RowDivider
import com.nekko.android.ui.components.RowsSkeleton
import com.nekko.android.ui.security.SafetyExitDialogs
import com.nekko.android.ui.security.SafetyExitMenuItems
import com.nekko.android.ui.security.SafetyExits
import com.nekko.android.ui.simple.SlimDivider
import com.nekko.android.ui.simple.SlimReveal
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Bolt
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.filled.Computer
import androidx.compose.material.icons.filled.Monitor
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.outlined.Edit
import com.nekko.android.ui.chat.PanelDims
import androidx.compose.material.icons.filled.QrCode2
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.foundation.layout.navigationBarsPadding
import com.nekko.android.ui.chat.composerPanel
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.foundation.combinedClickable
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.nekko.android.data.ComputersRepository
import com.nekko.android.ui.components.ConnectionRow
import com.nekko.android.ui.components.Notice
import com.nekko.android.ui.components.Pill
import com.nekko.android.ui.components.SectionHeader
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Search
import com.nekko.protocol.FinderSearch
import com.nekko.android.data.FinderTexts
import com.nekko.android.ui.components.StatusGlyph
import com.nekko.android.ui.components.StatusGlyphIcon
import com.nekko.android.ui.components.Tone
import com.nekko.android.ui.panes.PaneSlot
import com.nekko.android.ui.security.rememberSafetyExits
import com.nekko.android.ui.theme.Nekko
import com.nekko.android.util.ago
import com.nekko.android.util.localAgo
import com.nekko.android.util.plainText
import com.nekko.protocol.Activity
import com.nekko.protocol.ChatGroup
import com.nekko.protocol.RelayState
import com.nekko.protocol.PcSettings
import com.nekko.protocol.SessionSummary
import com.nekko.protocol.ChatCard
import com.nekko.protocol.PullRequest
import com.nekko.android.data.RowPrs
import kotlinx.coroutines.launch
import com.nekko.android.ui.simple.LocalSimple
import com.nekko.android.ui.simple.PollHardware
import com.nekko.android.ui.simple.ModePill
import com.nekko.android.ui.simple.rememberModePill
import com.nekko.android.ui.chat.AgentDetails
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import com.nekko.android.ui.chat.MiniMonitor
import com.nekko.android.monitors.HardwareMonitorController
import com.nekko.android.data.SimpleVisibility
import com.nekko.protocol.ENGINE_PROVIDER_ID
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.material3.CircularProgressIndicator
import com.nekko.android.data.OutboxItem
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.PushPin
import com.nekko.android.ui.chat.RenameChatDialog
import androidx.compose.material.icons.filled.Menu
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.res.painterResource
import com.nekko.android.ui.components.ChatRowSwipe
import com.nekko.android.ui.components.SidePanelHost
import com.nekko.android.ui.components.panelPull
import com.nekko.android.ui.components.SidePanelState
import com.nekko.android.ui.components.SidePanelContent
import com.nekko.android.ui.components.PanelRow
import com.nekko.android.ui.components.PanelPlace
import com.nekko.android.ui.components.PanelAccount

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChatsScreen(
    repo: ComputersRepository,
    onOpenChat: (String) -> Unit,
    onNewChat: () -> Unit,
    onPair: () -> Unit,
    onComputers: () -> Unit,
    onSettings: () -> Unit,
    /** The phone's own git provider's pull requests (#2109). */
    onPullRequests: () -> Unit = {},
    /** The Monitors row at the bottom of the list (the computer's hardware, running chats, what needs you). */
    onMonitors: (() -> Unit)? = null,
    /** Set when the list is one of an open folding phone's two panes: its header actions. */
    pane: PaneSlot? = null,
    /** During the first run, pairing is its step 2: the welcome says so and offers Skip. */
    onSkipFirstRun: (() -> Unit)? = null,
    /** Where the view menu and the group order are kept; null keeps them for this screen only (tests). */
    phonePrefs: PhonePrefs? = null,
    /** Chats on this phone, listed with the computers' (#2108); null lists the computers' only. */
    phone: com.nekko.android.phone.PhoneChats? = null,
    /** Open one of this phone's chats ([ChatPlace.PHONE] alone: this phone's chats and providers). */
    onOpenPhone: (String?) -> Unit = {},
    /** The view menu's Customize… (#2426). */
    onCustomize: (() -> Unit)? = null,
    /** The welcome's Connect with Nekko Cloud (decision 0128). */
    onCloud: () -> Unit = {},
    /** Opens one of [com.nekko.android.ui.Routes] from the side panel (#4274): Library, Connectors, Logs and the rest. */
    onRoute: (String) -> Unit = {},
    onAttachNewChat: () -> Unit = onNewChat,
    /** The composer is open over this list (ComposerMorph): its own slim bar gives way to the one panel. */
    barHidden: Boolean = false,
) {
    val s by repo.state.collectAsStateWithLifecycle()
    val drafts by repo.drafts.drafts.collectAsStateWithLifecycle()
    val outbox by repo.outbox.state.collectAsStateWithLifecycle()
    val p = Nekko.palette
    // The computer's monitors: a loaded local model brings them into Simple, the mode pill shows them,
    // and the pill opens into the details.
    val yourComputer = stringResource(R.string.your_computer)
    val monitor = remember(repo) { HardwareMonitorController(repo.caller, repo::callRaising) { repo.state.value.active?.name ?: yourComputer } }
    val hardware by monitor.state.collectAsStateWithLifecycle()
    val simple = LocalSimple.current.withLocalModel(hardware.localModelLoaded)
    val showHardware = simple.shown("hardware") && s.active != null
    val list = rememberLazyListState()
    val pill = rememberModePill { !list.canScrollBackward }
    var barBottom by remember { mutableFloatStateOf(0f) }
    PollHardware(
        monitor, s.conn == RelayState.ONLINE && s.active != null, full = showHardware,
        light = simple.visibility("hardware") == SimpleVisibility.AUTO || simple.visibility("ph-monitors") == SimpleVisibility.AUTO,
    )
    // The details name loaded models from the Model Server's own list.
    LaunchedEffect(pill.expanded) { if (pill.expanded) runCatching { repo.loadModels(ENGINE_PROVIDER_ID) } }
    val scope = rememberCoroutineScope()
    val modelName: (String) -> String = { id -> s.models.values.firstNotNullOfOrNull { l -> l.firstOrNull { it.id == id }?.name } ?: id }
    val res = LocalResources.current
    val newChat = stringResource(R.string.chats_new_chat)
    // The connection row's ⋮: sign out this phone, stop remote access, quit (SK-8).
    val exits = rememberSafetyExits(repo)
    var pulling by remember { mutableStateOf(false) }
    val active = s.active
    val computerName = active?.name ?: stringResource(R.string.chats_your_computer)
    // Long-press on a chat: the computer's own action (Archive or Delete) for it.
    var pressed by remember { mutableStateOf<SessionSummary?>(null) }
    var confirmDelete by remember { mutableStateOf<SessionSummary?>(null) }
    var actionError by remember { mutableStateOf<String?>(null) }
    // Long-press on an archived chat: Restore it, or delete it for good.
    var pressedDone by remember { mutableStateOf<SessionSummary?>(null) }
    // Groups showing all their chats; kept while a chat is open.
    var expanded by rememberSaveable { mutableStateOf(setOf<String>()) }
    // The view menu (group by, sort by, what is shown), the project groups' order and the opened groups, kept on this phone.
    val localView = remember { MutableStateFlow(ChatListView.STANDARD) }
    val localOrder = remember { MutableStateFlow(emptyMap<String, List<String>>()) }
    val localOpened = remember { MutableStateFlow(emptySet<String>()) }
    // Groups start folded, as on the iPhone (#2107); each one's last choice is kept.
    val opened by (phonePrefs?.flow(ChatListPrefs.OPENED_GROUPS) ?: localOpened).collectAsStateWithLifecycle()
    val toggleGroup: (String) -> Unit = { key ->
        if (phonePrefs != null) phonePrefs.set(ChatListPrefs.OPENED_GROUPS, ChatListPrefs.toggled(phonePrefs.get(ChatListPrefs.OPENED_GROUPS), key))
        else localOpened.value = ChatListPrefs.toggled(localOpened.value, key)
    }
    val view by (phonePrefs?.flow(ChatListPrefs.VIEW) ?: localView).collectAsStateWithLifecycle()
    val orders by (phonePrefs?.flow(ChatListPrefs.GROUP_ORDER) ?: localOrder).collectAsStateWithLifecycle()
    val setView: (ChatListView) -> Unit = { v -> if (phonePrefs != null) phonePrefs.set(ChatListPrefs.VIEW, v) else localView.value = v }
    // One list across every computer and this phone (#2108), or the one place it is filtered to.
    val localFilter = remember { MutableStateFlow("") }
    val filter by (phonePrefs?.flow(ChatListPrefs.FILTER) ?: localFilter).collectAsStateWithLifecycle()
    val setFilter: (String) -> Unit = { f -> if (phonePrefs != null) phonePrefs.set(ChatListPrefs.FILTER, f) else localFilter.value = f }
    val phoneState = phone?.state?.collectAsStateWithLifecycle()?.value
    val phoneName = stringResource(R.string.chats_this_phone)
    val all = remember(s, phoneState, filter, phoneName) {
        AllChats.of(
            // This phone's chats and place only while its beta setting is on (PhoneCloudBeta).
            s, phoneState?.takeIf { it.available }?.chats.orEmpty(), phoneState?.takeIf { it.available }?.running.orEmpty(),
            phoneState?.let { it.available && it.providers.isNotEmpty() } == true,
            filter.ifEmpty { null }, phoneName,
        )
    }
    // Several places: each row says where its chat runs, unless the groups already do.
    val rowPlaces = all.shown.size > 1 && view.showComputer && view.groupBy != ChatListView.GroupBy.COMPUTER
    val placeOfRow: (SessionSummary) -> ChatPlace? = { c -> if (rowPlaces) all.place(c.id) else null }
    // Group order per place shown: a single computer keeps its own (as before #2108), every place shares one.
    val orderKey = ChatListPrefs.orderKey(all.shown.map { it.id })
    val groupOrder = orders[orderKey].orEmpty()
    val setGroupOrder: (List<String>) -> Unit = { keys ->
        if (phonePrefs != null) phonePrefs.set(ChatListPrefs.GROUP_ORDER, orders + (orderKey to keys)) else localOrder.value = orders + (orderKey to keys)
    }
    // A chat on another computer: that computer becomes the active one (its link is already open), then the chat opens.
    val onOwner: (SessionSummary, () -> Unit) -> Unit = { chat, then ->
        val owner = all.owners[chat.id]
        if (owner == null || owner == s.activeId || owner == ChatPlace.PHONE) then()
        else scope.launch { repo.connect(owner); if (repo.state.value.activeId == owner) then() }
    }
    val openChat: (SessionSummary) -> Unit = { chat ->
        if (ChatPlace.isPhoneChat(chat.id)) onOpenPhone(chat.id)
        else if (pane != null) onOpenChat(chat.id) // The pane host resolves the owner before changing focus.
        else scope.launch { if (repo.focusChat(chat.id)) onOpenChat(chat.id) }
    }
    // Long-press on a chat on this phone: it can only be forgotten here.
    var forgetting by remember { mutableStateOf<SessionSummary?>(null) }
    val press: (SessionSummary) -> Unit = { chat -> if (ChatPlace.isPhoneChat(chat.id)) forgetting = chat else pressed = chat }
    val pressDone: (SessionSummary) -> Unit = { chat -> pressedDone = chat }
    var reordering by remember { mutableStateOf(false) }
    val now = System.currentTimeMillis()
    val sections = remember(all, view, groupOrder) {
        ChatSections.make(all.chats, all.folders, view, all.activity, groupOrder, now, places = all.shown, placeOf = all::placeOf)
    }
    // The rows' PR chips: the state of each PR a chat names, asked of the computer a few at a time (the iPhone's loadRowPrs).
    val rowPrs = remember(repo) { RowPrs() }
    val rowPrMap by rowPrs.byChat.collectAsStateWithLifecycle()
    val prsKey = all.chats.filter { it.prUrls.isNotEmpty() }.joinToString(",") { "${it.id}:${it.updatedAt}:${it.prUrls.size}" }
    val onlineKey = s.computers.joinToString(",") { "${it.id}:${s.connOf(it.id)}" }
    LaunchedEffect(rowPrs, prsKey, onlineKey, view.showPullRequests, now / RowPrs.FRESH_MS) {
        // Each computer is asked about its own chats only, over its own connection.
        if (view.showPullRequests) for (pc in all.shown) repo.callerFor(pc.id)?.let { rowPrs.load(all.on(pc.id), it) }
    }
    // The provider each chat runs on, from the computer's list, for the mark beside its model.
    val providerKindOf: (SessionSummary) -> String? = { summary -> s.providers.firstOrNull { it.id == summary.providerId }?.kind }
    // Status groups lead with their own Needs you group; other views get one at the top.
    val needsYou = remember(all, view) {
        if (view.groupBy == ChatListView.GroupBy.STATUS) emptyList() else all.chats.filter { !it.archived && all.activity[it.id] == Activity.NEEDS_YOU }
    }
    // Search: every word, any case or accent, in the title, first prompt or last reply, archived chats too,
    // and in what the chats said once their computer sends it (#3448): the row then shows the line that matched.
    var query by rememberSaveable { mutableStateOf("") }
    // Search chats, from the computer menu: a field under the top bar (the mode pill steps away) until closed.
    var searching by rememberSaveable { mutableStateOf(false) }
    val closeSearch = { query = ""; searching = false }
    BackHandler(enabled = searching, onBack = closeSearch)
    val finderTexts = remember(repo) { FinderTexts() }
    val texts by finderTexts.texts.collectAsStateWithLifecycle()
    val searchKey = all.chats.joinToString(",") { "${it.id}:${it.updatedAt}" }
    LaunchedEffect(finderTexts, query.isNotBlank(), searchKey, onlineKey) {
        if (query.isBlank()) return@LaunchedEffect
        // Each computer is asked about its own chats only, over its own connection, while someone searches.
        for (pc in all.shown) repo.callerFor(pc.id)?.let { finderTexts.load(pc.id, all.on(pc.id).filter { it.isVisible }, it) }
    }
    val found = remember(all, query, texts) { if (query.isBlank()) emptyList() else FinderSearch.hits(all.chats.filter { it.isVisible }, query, texts) }
    val restore: (SessionSummary) -> Unit = { chat ->
        actionError = null
        onOwner(chat) { scope.launch {
            try {
                repo.restoreChat(chat.id)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                actionError = e.message?.takeIf { it.isNotBlank() } ?: res.getString(R.string.chats_restore_failed)
            }
        } }
    }
    val run: (SessionSummary, Boolean) -> Unit = { chat, delete ->
        actionError = null
        onOwner(chat) { scope.launch {
            try {
                if (delete) repo.deleteChat(chat.id) else repo.archiveChat(chat.id)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                actionError = e.message?.takeIf { it.isNotBlank() } ?: res.getString(R.string.chats_change_failed)
            }
        } }
    }
    // Long-press → Rename: the title on the computer.
    var renaming by remember { mutableStateOf<SessionSummary?>(null) }
    val change: (String, suspend () -> Unit) -> Unit = { failed, action ->
        actionError = null
        scope.launch {
            try {
                action()
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                actionError = e.message?.takeIf { it.isNotBlank() } ?: failed
            }
        }
    }
    val hapticView = androidx.compose.ui.platform.LocalView.current
    val sidePanel = remember(hapticView) { SidePanelState { hapticView.performHapticFeedback(android.view.HapticFeedbackConstants.CLOCK_TICK) } }
    val reduceMotion = com.nekko.android.ui.simple.rememberReduceMotion()
    val pin: (SessionSummary) -> Unit = { chat -> onOwner(chat) { change(res.getString(R.string.chats_change_failed)) { repo.setPinned(chat.id, !chat.pinned) } } }
    // A chat's running sub-agents, under it (#2509), unless Card details hides them.
    val subagentsOf: (SessionSummary) -> List<SessionSummary> = { c ->
        if (!view.showSubagents || c.archived || ChatPlace.isPhoneChat(c.id)) emptyList() else all.subagents[c.id].orEmpty()
    }
    // A chat's row, then one row per sub-agent; each opens on its own computer.
    val activeRow: @Composable (SessionSummary) -> Unit = { summary ->
        val kids = subagentsOf(summary)
        Column {
            val row = @Composable {
                ChatRow(summary, all.activity[summary.id], onLongClick = { press(summary) }, onClick = { openChat(summary) },
                    waiting = outbox.waitingFor(summary.id).size, details = view,
                    prs = rowPrMap[summary.id].orEmpty(), providerKind = providerKindOf(summary), place = placeOfRow(summary), placeIcons = view.showComputerIcons,
                    hasSubagents = kids.isNotEmpty())
            }
            // This phone's own chats have no pin on Android: on them the swipe is the list's, and only opens the panel.
            if (ChatPlace.isPhoneChat(summary.id)) row()
            else ChatRowSwipe(summary.pinned, onMenu = { scope.launch { sidePanel.settle(true, reduceMotion) } }, onPin = { pin(summary) }, content = row)
            kids.forEachIndexed { i, kid ->
                SubagentRow(kid, all.activity[kid.id] ?: (if (kid.running) Activity.RUNNING else null), last = i == kids.lastIndex,
                    providerKind = providerKindOf(kid), showModel = view.showModel) { openChat(kid) }
            }
        }
    }
    pressed?.let { chat ->
        val delete = s.pcSettings.effectiveAction == PcSettings.ChatAction.DELETE
        ChatActionDialog(
            title = plainText(chat.title).ifEmpty { newChat },
            delete = delete,
            pinned = chat.pinned,
            computer = all.place(chat.id)?.name ?: computerName,
            onDismiss = { pressed = null },
            onConfirm = {
                pressed = null
                if (delete && s.pcSettings.confirmDelete) confirmDelete = chat else run(chat, delete)
            },
            onPin = {
                pressed = null
                pin(chat)
            },
            onRename = { pressed = null; renaming = chat },
            watchers = {
                val activity = all.activity[chat.id]
                if (Watchers.canCancel(chat, activity)) {
                    // Its own computer answers, as for Pin and Rename.
                    val reach: suspend () -> Unit = { all.owners[chat.id]?.takeIf { it != repo.state.value.activeId && it != ChatPlace.PHONE }?.let { repo.connect(it) } }
                    WatcherMenu(
                        load = { reach(); repo.activeWatches(chat.id) },
                        cancel = { id -> reach(); repo.cancelWatches(chat.id, listOf(id)) },
                        onDone = if (!Watchers.canMarkDone(chat, activity)) null else ({
                            pressed = null
                            onOwner(chat) { change(res.getString(R.string.chats_change_failed)) { repo.cancelWatches(chat.id) } }
                        }),
                        onGone = { pressed = null },
                    )
                }
            },
        )
    }
    renaming?.let { chat ->
        RenameChatDialog(plainText(chat.title), onDismiss = { renaming = null }) { title ->
            renaming = null
            onOwner(chat) { change(res.getString(R.string.chats_rename_failed)) { repo.renameChat(chat.id, title) } }
        }
    }
    pressedDone?.let { chat ->
        AlertDialog(
            onDismissRequest = { pressedDone = null },
            title = { Text(plainText(chat.title).ifEmpty { newChat }, maxLines = 2, overflow = TextOverflow.Ellipsis) },
            text = { Text(stringResource(R.string.chats_archived_on, all.place(chat.id)?.name ?: computerName)) },
            confirmButton = {
                TextButton(onClick = { pressedDone = null; restore(chat) }) { Text(stringResource(R.string.chats_restore), color = p.accent) }
            },
            dismissButton = {
                Row {
                    TextButton(onClick = {
                        pressedDone = null
                        if (s.pcSettings.confirmDelete) confirmDelete = chat else run(chat, true)
                    }) { Text(stringResource(R.string.chats_delete), color = p.danger) }
                    TextButton(onClick = { pressedDone = null }) { Text(stringResource(R.string.chats_cancel)) }
                }
            },
        )
    }
    confirmDelete?.let { chat ->
        AlertDialog(
            onDismissRequest = { confirmDelete = null },
            title = { Text(stringResource(R.string.chats_delete_title)) },
            text = { Text(stringResource(R.string.chats_delete_body, plainText(chat.title).ifEmpty { newChat }, all.place(chat.id)?.name ?: computerName)) },
            confirmButton = {
                TextButton(onClick = { confirmDelete = null; run(chat, true) }) { Text(stringResource(R.string.chats_delete), color = p.danger) }
            },
            dismissButton = { TextButton(onClick = { confirmDelete = null }) { Text(stringResource(R.string.chats_cancel)) } },
        )
    }

    forgetting?.let { chat ->
        AlertDialog(
            onDismissRequest = { forgetting = null },
            title = { Text(stringResource(R.string.chats_phone_forget_title)) },
            text = { Text(stringResource(R.string.chats_phone_forget_body)) },
            confirmButton = {
                TextButton(onClick = {
                    forgetting = null
                    change(res.getString(R.string.chats_change_failed)) { phone?.forget(chat.id) }
                }) { Text(stringResource(R.string.chats_phone_forget), color = p.danger) }
            },
            dismissButton = { TextButton(onClick = { forgetting = null }) { Text(stringResource(R.string.chats_cancel)) } },
        )
    }

    if (reordering) {
        ReorderGroupsDialog(
            sections.map { it.key to groupTitle(it.key, it.name) },
            onDismiss = { reordering = false },
            onDone = { keys -> reordering = false; setGroupOrder(keys) },
        )
    }

    // The quit confirmation, for the connection row's ⋮ and the computer menu alike.
    active?.let { SafetyExitDialogs(exits, it.name) }

    // The glass side panel (#4274), as the iPhone's (#4273): every destination, Show chats from, Chats and the account.
    var sendingFeedback by remember { mutableStateOf(false) }
    val localMore = remember { MutableStateFlow(false) }
    val moreOpen by (phonePrefs?.flow(SIDE_PANEL_MORE) ?: localMore).collectAsStateWithLifecycle()
    val localCode = remember { MutableStateFlow(false) }
    val codeOpen by (phonePrefs?.flow(SIDE_PANEL_CODE) ?: localCode).collectAsStateWithLifecycle()
    val cloudView = (LocalContext.current.applicationContext as? com.nekko.android.NekkoApp)
        ?.let { runCatching { it.cloud }.getOrNull() }?.view?.collectAsStateWithLifecycle()?.value

    @Composable
    fun PanelContent(close: () -> Unit) {
        // Leaving the list: the panel closes behind the destination.
        fun go(action: () -> Unit): () -> Unit = { close(); action() }
        val online = s.computers.count { s.connOf(it.id) == RelayState.ONLINE }
        val account = cloudView?.account?.takeIf { cloudView.signedIn }
        val plan = when (account?.plan) {
            "team" -> stringResource(R.string.panel_plan_team)
            "pro" -> stringResource(R.string.panel_plan_pro)
            else -> stringResource(R.string.panel_plan_free)
        }
        val only = all.shown.singleOrNull()
        val placeRows = buildList {
            add(PanelPlace(null, stringResource(R.string.chats_all_computers), null, all.shown.size > 1, "chats.from.all") {
                androidx.compose.foundation.Image(painterResource(R.drawable.panel_nav_computers), contentDescription = null, modifier = Modifier.size(18.dp))
            })
            all.places.forEach { pl ->
                val conn = s.connOf(pl.id)
                val detail = if (pl.isPhone || conn == RelayState.ONLINE) null else stringResource(connName(conn))
                add(PanelPlace(pl.id, pl.name, detail, only?.id == pl.id, "chats.from.${pl.id}") {
                    if (pl.isPhone) androidx.compose.foundation.Image(painterResource(R.drawable.panel_nav_phone), contentDescription = null, modifier = Modifier.size(18.dp))
                    else Box(Modifier.size(8.dp).clip(RoundedCornerShape(50)).background(if (conn == RelayState.ONLINE) p.success else if (conn == RelayState.OFFLINE) p.warning else p.inkFaint))
                })
            }
        }
        SidePanelContent(
            progress = sidePanel.progress.value,
            opens = sidePanel.opens,
            onSearch = go { searching = true },
            onNewChat = go { if (all.shown.singleOrNull()?.isPhone == true) onOpenPhone(null) else onNewChat() },
            big = listOf(
                PanelRow(stringResource(R.string.chats_title), R.drawable.panel_nav_chats, "panel.chats", go = close),
                // Library lists the artifacts synced through Nekko Cloud (#4388); the file browser is Files, under Code.
                PanelRow(stringResource(R.string.panel_library), R.drawable.panel_nav_library, "panel.library", go = go { onRoute(com.nekko.android.ui.Routes.LIBRARY) }),
                // Code opens in place and is remembered, as on the iPhone: Git, Automations, Logs and Files.
                PanelRow(stringResource(R.string.panel_code), R.drawable.panel_code, "panel.code", go = {
                    if (phonePrefs != null) phonePrefs.set(SIDE_PANEL_CODE, !codeOpen) else localCode.value = !codeOpen
                }, open = codeOpen, children = listOf(
                    PanelRow(stringResource(R.string.panel_git), R.drawable.panel_nav_git, "chats.menu.pullRequests", go = go(onPullRequests)),
                    PanelRow(stringResource(R.string.settings_automations), R.drawable.panel_nav_automations, "panel.automations", go = go { onRoute(com.nekko.android.ui.Routes.AUTOMATIONS) }),
                    PanelRow(stringResource(R.string.settings_logs), R.drawable.panel_nav_logs, "computer.logs", go = go { onRoute(com.nekko.android.ui.Routes.LOGS) }),
                    PanelRow(stringResource(R.string.panel_files), R.drawable.panel_nav_files, "computer.files", go = go { onRoute(com.nekko.android.ui.Routes.FILES) }),
                )),
                // Kitts (the bots that replace Automations) get a big row here when they ship (design v2, frame 4).
                PanelRow(stringResource(R.string.panel_more), R.drawable.panel_nav_more, "panel.more", go = {
                    if (phonePrefs != null) phonePrefs.set(SIDE_PANEL_MORE, !moreOpen) else localMore.value = !moreOpen
                }, open = moreOpen, children = buildList {
                    add(PanelRow(stringResource(R.string.chats_computers), R.drawable.panel_nav_computers, "panel.computers",
                        detail = if (s.computers.size > 1) stringResource(R.string.panel_online, online) else null, go = go(onComputers)))
                    if (phoneState?.available == true) add(PanelRow(stringResource(R.string.panel_models_phone), R.drawable.panel_nav_models, "panel.phoneModels", go = go { onRoute(com.nekko.android.ui.Routes.phoneProviders()) }))
                    add(PanelRow(stringResource(R.string.panel_connectors), R.drawable.panel_nav_connectors, "panel.connectors", go = go { onRoute(com.nekko.android.ui.Routes.CONNECTORS) }))
                    add(PanelRow(stringResource(R.string.settings_send_feedback), R.drawable.panel_nav_feedback, "computer.feedback", go = go { sendingFeedback = true }))
                }),
            ),
            places = if (all.places.size > 1) placeRows else emptyList(),
            onPlace = { id ->
                close()
                setFilter(id.orEmpty())
                // A computer picked: it becomes the active one too, as on the iPhone.
                if (id != null && id != ChatPlace.PHONE && id != s.activeId) scope.launch { repo.connect(id) }
            },
            chats = all.chats.filter { !it.archived }.sortedByDescending { it.updatedAt },
            activity = all.activity,
            onChat = { chat -> close(); openChat(chat) },
            account = PanelAccount(
                account?.email ?: stringResource(R.string.panel_sign_in),
                if (account != null) plan else stringResource(R.string.panel_sign_in_detail),
            ),
            accountRows = listOf(
                PanelRow(stringResource(R.string.panel_profile), R.drawable.panel_nav_profile, "chats.menu.account.profile",
                    go = go { if (account != null) onRoute(com.nekko.android.ui.Routes.ACCOUNT) else onCloud() }),
                PanelRow(stringResource(R.string.panel_customization), R.drawable.panel_nav_customize, "chats.menu.account.customize",
                    go = go { onCustomize?.invoke() ?: onRoute(com.nekko.android.ui.Routes.CUSTOMIZE) }),
                PanelRow(stringResource(R.string.settings_usage), R.drawable.panel_nav_usage, "chats.menu.account.usage", go = go { onRoute(com.nekko.android.ui.Routes.USAGE) }),
            ),
            onSettings = go(onSettings),
        )
    }

    SidePanelHost(sidePanel, content = { panelProgress -> Box(Modifier.fillMaxSize()) {
        Scaffold(
            containerColor = p.paper,
            topBar = {
                Column(Modifier.onGloballyPositioned { barBottom = it.boundsInRoot().bottom }) {
                    CenterAlignedTopAppBar(
                        title = { Text(stringResource(R.string.chats_title), style = MaterialTheme.typography.titleLarge) },
                        colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper),
                        // A little shorter than the default, so the mode pill sits right under the title.
                        expandedHeight = 56.dp,
                        navigationIcon = {
                            ComputerPill(s, all, onOpen = { scope.launch { sidePanel.settle(true, reduceMotion) } })
                        },
                        actions = {
                            if (active != null) ChatListViewMenu(view, setView, onReorder = { reordering = true }, places = all.places.size, onCustomize = onCustomize)
                            // The iPhone's pencil: a new chat from the top bar too, offline included (it starts when the computer is back).
                            if (active != null) IconButton(onClick = onNewChat, modifier = Modifier.testTag("agents.newChat")) {
                                Icon(Icons.Outlined.Edit, contentDescription = stringResource(R.string.chats_new_chat), tint = p.inkSoft)
                            }
                            NextUpButton()
                            IconButton(onClick = onSettings) {
                                Icon(Icons.Filled.Settings, contentDescription = stringResource(R.string.chats_settings), tint = p.inkSoft)
                            }
                            pane?.actions?.invoke(this)
                        },
                    )
                    if (searching) SearchRow(query, onQuery = { query = it }, onClose = closeSearch)
                }
            },
            bottomBar = {
                if (active != null && !searching && !barHidden) {
                    val onPhone = all.shown.singleOrNull()?.isPhone == true
                    // The slim bar is the closed composer: the same panel the open one grows from (ComposerMorph).
                    Row(
                        Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 16.dp, vertical = 4.dp)
                            .alpha(1f - panelProgress).composerPanel(clean = true, radius = PanelDims.RADIUS_SLIM.dp)
                            .height(PanelDims.SLIM.dp).padding(start = 2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (!onPhone && s.conn == RelayState.ONLINE) {
                            IconButton(onClick = onAttachNewChat, modifier = Modifier.testTag("agents.attach")) {
                                Icon(painterResource(R.drawable.composer_plus), stringResource(R.string.agents_add_photos),
                                    modifier = Modifier.size(com.nekko.android.ui.chat.PLUS_SIZE), tint = p.accent)
                            }
                        }
                        // An unsent message waits here after the composer is minimized; photos alone read as a draft too.
                        val waiting = drafts[DraftStore.NEW_CHAT]?.takeIf { it.hasContent }
                        val unsent = waiting?.let { it.text.ifBlank { stringResource(R.string.chats_group_draft) } }
                        Box(Modifier.weight(1f).heightIn(min = 48.dp).clickable(role = Role.Button) {
                            if (onPhone && waiting == null) onOpenPhone(null) else onNewChat()
                        }.testTag("agents.compose").padding(start = 6.dp, end = 8.dp), contentAlignment = Alignment.CenterStart) {
                            Text(unsent ?: stringResource(R.string.agents_ask_anything), color = if (unsent != null) p.ink else p.inkSoft,
                                style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
                        }
                    }
                }
            },
        ) { padding ->
            Box(Modifier.fillMaxSize()) {
                if (!s.ready) {
                    Box(Modifier.fillMaxSize().padding(padding))
                } else if (active == null) {
                    Welcome(onPair, onCloud, Modifier.padding(padding), onSkipFirstRun)
                } else {
                    PullToRefreshBox(
                        isRefreshing = pulling,
                        onRefresh = {
                            scope.launch {
                                pulling = true
                                repo.refresh()
                                pulling = false
                            }
                        },
                        modifier = Modifier.fillMaxSize().padding(padding),
                    ) {
                        LazyColumn(
                            Modifier.fillMaxSize().nextUpPull(enabled = !reordering && !searching, listOwnsHorizontalDrag = true).panelPull(sidePanel).nestedScroll(pill.scroll).testTag("chats.list"),
                            state = list,
                            contentPadding = PaddingValues(top = if (searching) 0.dp else pill.topInset(simple.pill), bottom = 20.dp),
                        ) {
                            // One slim row of every computer and its connection; hidden while the list shows only this phone's own chats.
                            if (all.shown.singleOrNull()?.isPhone != true) {
                                item(key = "connection-row") {
                                    ConnectionRow(
                                        s, waiting = outbox.waiting.size, onPair = onPair, onDetails = onComputers,
                                        onRetry = { id -> repo.reconnect(id) }, onTryAgain = { exits.reconnect() }, exits = exits,
                                    )
                                }
                            }
                            // Offline mode: what waits on the phone, and chats started offline not created yet.
                            if (outbox.waiting.isNotEmpty() && s.conn != RelayState.ONLINE) {
                                item(key = "outbox-note") {
                                    val n = outbox.waiting.size
                                    Notice(
                                        if (n == 1) stringResource(R.string.chats_outbox_note_one, active.name) else stringResource(R.string.chats_outbox_note_other, n, active.name),
                                        Tone.FAINT,
                                        Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag("chats.outboxNote"),
                                    )
                                }
                            }
                            val pendingNew = outbox.pendingNewChats.filter { it.id !in outbox.direct }
                            if (pendingNew.isNotEmpty()) {
                                item(key = "pending-header") { SectionHeader(stringResource(R.string.chats_waiting_to_send)) }
                                items(pendingNew, key = { "pending:${it.chatKey}" }) { item ->
                                    PendingNewChatRow(item, sending = item.id == outbox.sendingId, onDelete = { repo.outbox.remove(item.id) }, onEdit = { if (repo.outbox.takeBack(item.id) != null) onNewChat() })
                                }
                            }
                            s.savedListAt?.let { at ->
                                item(key = "saved-list") {
                                    Text(
                                        savedListNote(at, active.name, template = stringResource(R.string.chats_saved_list_note)),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = p.inkSoft,
                                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                                    )
                                }
                            }
                            // One place shown: say which. Every place: the rows (or the groups) say it.
                            all.shown.singleOrNull()?.let { only -> item(key = "header") { SectionHeader(stringResource(R.string.chats_on_computer, only.name)) } }
                            actionError?.let { msg -> item(key = "action-error") { Notice(msg, Tone.DANGER, Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) } }
                            // On the phone the slim bar holds the unsent message; the row only shows in a search.
                            val newDraft = drafts[DraftStore.NEW_CHAT]?.takeIf {
                                searching && it.hasContent && (query.isBlank() || it.text.contains(query.trim(), ignoreCase = true))
                            }
                            if (newDraft != null) {
                                item(key = "new-draft") {
                                    Column(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onNewChat)
                                        .testTag("chats.newDraft").padding(horizontal = 16.dp, vertical = 10.dp)) {
                                        Text(stringResource(R.string.chats_group_draft), style = MaterialTheme.typography.labelMedium, color = p.inkSoft)
                                        Text(newDraft.text.ifBlank { newChat }, maxLines = 1, overflow = TextOverflow.Ellipsis, color = p.ink)
                                    }
                                }
                            }
                            if (query.isNotBlank()) {
                                if (found.isEmpty() && newDraft == null) {
                                    item(key = "no-match") {
                                        Text(stringResource(R.string.chats_no_match, query.trim()), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft,
                                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
                                    }
                                }
                                itemsIndexed(found, key = { _, it -> "found:${it.chat.id}" }) { _, hit ->
                                    val summary = hit.chat
                                    Column {
                                        if (summary.archived) ArchivedRow(summary, onLongClick = { pressDone(summary) }) { openChat(summary) }
                                        else activeRow(summary)
                                        // Where the words were found, when the title alone doesn't say (#3448).
                                        hit.snippet?.let { line ->
                                            Text(line, style = MaterialTheme.typography.bodySmall, color = p.inkSoft, maxLines = 2, overflow = TextOverflow.Ellipsis,
                                                modifier = Modifier.padding(start = 40.dp, end = 16.dp, bottom = 6.dp).testTag("chats.row.snippet"))
                                        }
                                    }
                                }
                            } else if (all.chats.isEmpty() && s.conn == RelayState.ONLINE && s.summariesLoading) {
                                item(key = "loading") { RowsSkeleton(Modifier.padding(horizontal = 16.dp)) }
                            } else if (all.chats.isEmpty() && newDraft == null) {
                                item(key = "empty") {
                                    Text(
                                        stringResource(
                                            when {
                                                s.conn != RelayState.ONLINE -> R.string.chats_empty_offline
                                                else -> R.string.chats_empty
                                            },
                                        ),
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = p.inkFaint,
                                        modifier = Modifier.padding(horizontal = 16.dp),
                                    )
                                }
                            }
                            if (query.isBlank() && needsYou.isNotEmpty()) {
                                item(key = "needs-you") { GroupHeader(stringResource(R.string.chats_needs_you), open = true, count = "${needsYou.size}", onToggle = null) }
                                itemsIndexed(needsYou, key = { _, it -> "needs:${it.id}" }) { _, summary -> activeRow(summary) }
                            }
                            // The desktop's agent sidebar as the view menu arranges it: by project (General, then each
                            // folder, in the order arranged here), status, date or none; the recent few, then Show more.
                            if (query.isBlank()) sections.forEach { g ->
                                val open = g.isOpen(opened)
                                val showAll = g.key in expanded
                                val (shown, hidden) = ChatSections.split(g, all.activity, now)
                                // General and All chats have no fold, as on the iPhone.
                                val folds = g.key != ChatGroup.GENERAL && g.key != "all"
                                item(key = "group:${g.key}") {
                                    GroupHeader(
                                        groupTitle(g.key, g.name), open, groupCounts(g),
                                        onReorder = if (view.canReorderGroups && sections.size > 1) ({ reordering = true }) else null,
                                        live = g.live(all.activity), total = g.chats.size, groupKey = g.key,
                                        place = if (g.key.startsWith("computer:")) all.places.firstOrNull { ChatPlace.groupKey(it.id) == g.key } else null,
                                        placeIcons = view.showComputerIcons,
                                        onToggle = if (folds) ({ toggleGroup(g.key) }) else null,
                                    )
                                }
                                if (!open) return@forEach
                                if (g.chats.isEmpty()) {
                                    item(key = "none:${g.key}") {
                                        Text(
                                            stringResource(R.string.chats_no_active_agents),
                                            style = MaterialTheme.typography.bodySmall,
                                            color = p.inkFaint,
                                            modifier = Modifier.padding(start = 40.dp, end = 16.dp, top = 2.dp, bottom = 6.dp),
                                        )
                                    }
                                }
                                itemsIndexed(if (showAll) g.chats else shown, key = { _, it -> "${g.key}:${it.id}" }) { _, summary ->
                                    if (summary.archived) ArchivedRow(summary, onLongClick = { pressDone(summary) }) { openChat(summary) }
                                    else activeRow(summary)
                                }
                                if (hidden > 0) {
                                    item(key = "more:${g.key}") {
                                        ShowMoreToggle(showAll, hidden) { expanded = if (showAll) expanded - g.key else expanded + g.key }
                                    }
                                }
                            }
                            // Monitors, as on an open folding phone's pane: so the feature is not foldable-only.
                            if (onMonitors != null && simple.shown("ph-monitors")) item(key = "monitors") { MonitorsRow(onMonitors) }
                        }
                    }
                }
            }
        }
        // The mode pill floats over the list, out of the way while searching; its gauges open the agent's details.
        ModePill(
            pill, barBottom, floor = null,
            gauges = if (showHardware) { vertical, open -> MiniMonitor(hardware, onOpen = open, compact = pane != null, vertical = vertical, modelName = modelName) } else null,
            details = { AgentDetails(hardware, null, computerName, modelName, monitor::unload, monitor.actions) },
            visible = !searching,
        )
    } }, panel = { closePanel -> PanelContent(closePanel) })
    if (sendingFeedback) com.nekko.android.ui.settings.FeedbackSheet { sendingFeedback = false }
}

/** The side panel's Extras, open or closed, kept on this phone (the iPhone's `sidePanel.more`). */
private val SIDE_PANEL_MORE = PhonePrefs.boolean("side_panel_more", false)

/** Code, open or closed, kept on this phone (the iPhone's `sidePanel.code`). */
private val SIDE_PANEL_CODE = PhonePrefs.boolean("side_panel_code", false)

/** The pill's second line once more than one computer is paired: "1 of 2 online" (the iPhone's, #1665). */
internal fun onlineCaption(online: Int, count: Int, template: String = "%1\$d of %2\$d online"): String? =
    if (count >= 2) template.format(online, count) else null

/** What the pill's screen-reader label says: what it shows, its connection, and how many computers are online. */
internal fun pillDescription(name: String, state: String, online: Int, count: Int, menu: String = "Computer menu", template: String = "%1\$d of %2\$d online"): String =
    listOfNotNull(menu, name, state, onlineCaption(online, count, template)).joinToString(", ")

private fun connName(s: RelayState) = when (s) {
    RelayState.IDLE -> R.string.simple_conn_idle
    RelayState.CONNECTING -> R.string.simple_conn_connecting
    RelayState.ONLINE -> R.string.simple_conn_online
    RelayState.OFFLINE -> R.string.simple_conn_offline
    RelayState.DENIED -> R.string.simple_conn_denied
}

/** How bad a connection state is, for a dot that stands for several computers: the worst one shows. */
internal fun worstConn(states: List<RelayState>): RelayState =
    states.maxByOrNull { listOf(RelayState.ONLINE, RelayState.CONNECTING, RelayState.IDLE, RelayState.OFFLINE, RelayState.DENIED).indexOf(it) } ?: RelayState.IDLE

/**
 * The button at the top left: three lines and the dot for what the list shows (every computer, one,
 * or this phone). No name and no "N of N online" (#4387); the screen-reader label still says the
 * name, the state and how many are online. It opens the
 * glass side panel (#4274), which holds Show chats from, Search and every destination. The safety
 * exits (SK-8) stay on the connection row's ⋮ and in Settings → This computer, as on the iPhone.
 * No Connect: every paired computer stays connected (the iPhone's #1665).
 */
@Composable
private fun ComputerPill(
    s: com.nekko.android.data.ComputersState,
    all: AllChats,
    onOpen: () -> Unit,
) {
    val p = Nekko.palette
    val only = all.shown.singleOrNull()
    // Every place shown: "Computers"; one: its name. With no computer chosen yet the pill still opens the menu, as on the iPhone.
    val name = only?.name ?: stringResource(R.string.chats_computers)
    val template = stringResource(R.string.chats_n_of_m_online)
    val online = s.computers.count { s.connOf(it.id) == RelayState.ONLINE }
    // The dot stands for the computers the list shows; this phone is always reachable.
    val conn = when {
        only?.isPhone == true -> RelayState.ONLINE
        only != null -> s.connOf(only.id)
        else -> worstConn(s.computers.map { s.connOf(it.id) })
    }
    val dot = when (conn) {
        RelayState.ONLINE -> p.success
        RelayState.CONNECTING -> p.accent
        RelayState.OFFLINE -> p.warning
        RelayState.DENIED -> p.danger
        RelayState.IDLE -> p.inkFaint
    }
    val description = pillDescription(name, stringResource(connName(conn)), online, s.computers.size, stringResource(R.string.simple_computer_menu), template)
    Box {
        Box(
            Modifier
                .padding(start = 4.dp)
                .heightIn(min = 48.dp)
                .widthIn(min = 48.dp)
                .clip(RoundedCornerShape(999.dp))
                .clickable(role = Role.Button, onClick = onOpen)
                // Before clearAndSetSemantics, which would clear a tag that came after it.
                .testTag("chats.menu")
                .clearAndSetSemantics { contentDescription = description },
            contentAlignment = Alignment.Center,
        ) {
            Row(
                Modifier.clip(RoundedCornerShape(999.dp)).background(p.surface2).padding(start = 10.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Icon(Icons.Filled.Menu, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(18.dp))
                Box(Modifier.size(8.dp).clip(RoundedCornerShape(50)).background(dot))
            }
        }
    }
}

/** Search chats, under the top bar: focused with the keyboard up; Cancel clears it and brings the mode pill back. */
@Composable
private fun SearchRow(query: String, onQuery: (String) -> Unit, onClose: () -> Unit) {
    val p = Nekko.palette
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    LaunchedEffect(Unit) {
        focus.requestFocus()
        keyboard?.show()
    }
    SlimReveal(expand = true) {
        Column(Modifier.fillMaxWidth().background(p.paper)) {
            Row(Modifier.fillMaxWidth().padding(start = 12.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Filled.Search, contentDescription = null, tint = p.inkFaint, modifier = Modifier.size(20.dp))
                TextField(
                    value = query,
                    onValueChange = onQuery,
                    placeholder = { Text(stringResource(R.string.simple_search_chats)) },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(onSearch = { keyboard?.hide() }),
                    colors = TextFieldDefaults.colors(
                        focusedContainerColor = Color.Transparent,
                        unfocusedContainerColor = Color.Transparent,
                        focusedIndicatorColor = Color.Transparent,
                        unfocusedIndicatorColor = Color.Transparent,
                    ),
                    modifier = Modifier.weight(1f).focusRequester(focus).testTag("chats.search"),
                )
                IconButton(onClick = onClose) { Icon(Icons.Filled.Close, contentDescription = stringResource(R.string.simple_cancel_search), tint = p.inkSoft) }
            }
            SlimDivider()
        }
    }
}

/**
 * What a long-press offers: the one action the computer is set to (Settings →
 * On <computer>), plus Pin or Unpin and Rename, and a watching chat's watchers, as on the desktop.
 */
@Composable
private fun ChatActionDialog(
    title: String,
    delete: Boolean,
    pinned: Boolean,
    computer: String,
    onDismiss: () -> Unit,
    onConfirm: () -> Unit,
    onPin: () -> Unit,
    onRename: () -> Unit,
    /** **Cancel watchers…** and **Mark as done**, on a chat that is watching something. */
    watchers: @Composable () -> Unit = {},
) {
    val p = Nekko.palette
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title, maxLines = 2, overflow = TextOverflow.Ellipsis) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    if (delete) stringResource(R.string.chats_action_delete_body, computer)
                    else stringResource(R.string.chats_action_archive_body, computer),
                )
                watchers()
                TextButton(onClick = onPin, modifier = Modifier.testTag("chats.pin")) {
                    Icon(Icons.Filled.PushPin, contentDescription = null, modifier = Modifier.size(18.dp))
                    Text(stringResource(if (pinned) R.string.chats_unpin else R.string.chats_pin), modifier = Modifier.padding(start = 8.dp))
                }
                TextButton(onClick = onRename, modifier = Modifier.testTag("chats.rename")) {
                    Icon(Icons.Filled.Edit, contentDescription = null, modifier = Modifier.size(18.dp))
                    Text(stringResource(R.string.chats_rename), modifier = Modifier.padding(start = 8.dp))
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onConfirm) {
                Text(stringResource(if (delete) R.string.chats_delete else R.string.chats_archive), color = if (delete) p.danger else p.accent)
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.chats_cancel)) } },
    )
}

/**
 * One chat in the list, in the quiet style (#2509, the iPhone's #2513, docs/design-system.md):
 * our status glyph and the title over the full width, wrapping to a second line (#2417); then one
 * line of the desktop card's facts: where it runs, an image chat's mark, the provider's mark and
 * the model, how full the context is while it works, prompts waiting on the phone, and at its end
 * the PR chip and when it last moved. No preview of the transcript and no Working / Needs you
 * chip: the glyph says it once. Rows are kept apart by space, never a rule. [hasSubagents] runs
 * the glyph column's tree line down into the sub-agent rows that follow.
 */
@Composable
internal fun ChatRow(
    s: SessionSummary, activity: Activity?, onLongClick: () -> Unit, onClick: () -> Unit, waiting: Int = 0,
    details: ChatListView = ChatListView.STANDARD,
    /** The state of the PRs the chat names (`pr:sessionList`), once the computer has said. */
    prs: List<PullRequest> = emptyList(),
    /** The kind of provider it runs on (`providers:list`), for the mark beside the model. */
    providerKind: String? = null,
    /** Where it runs, when the list holds several places (#2108); null says nothing. */
    place: ChatPlace? = null,
    placeIcons: Boolean = true,
    hasSubagents: Boolean = false,
) {
    val p = Nekko.palette
    val model = s.modelId?.takeIf { details.showModel && s.chatType != "image" }
    val context = if (details.showContext && ChatCard.showsContext(s, activity)) ChatCard.context(s) else null
    val prChip = details.showPullRequests && (prs.isNotEmpty() || s.prUrls.isNotEmpty())
    // Each card detail hides only itself: the line stays while any of them shows.
    val facts = place != null || s.chatType == "image" || model != null || context != null || waiting > 0 || prChip || details.showUpdated
    Row(
        Modifier
            .fillMaxWidth()
            .height(IntrinsicSize.Min)
            .combinedClickable(role = Role.Button, onLongClickLabel = stringResource(R.string.chats_chat_actions), onLongClick = onLongClick, onClick = onClick)
            .padding(start = 16.dp, end = 16.dp, top = 6.dp, bottom = if (hasSubagents) 0.dp else 6.dp)
            .testTag("chats.row"),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(Modifier.width(22.dp).fillMaxHeight(), horizontalAlignment = Alignment.CenterHorizontally) {
            Box(Modifier.size(22.dp), contentAlignment = Alignment.Center) { ChatStatusIcon(activity, waiting > 0, s.watching) }
            // The tree line down to this chat's sub-agents, in the desktop's tree colour.
            if (hasSubagents) Box(Modifier.padding(top = 2.dp).width(1.dp).weight(1f).background(p.ink.copy(alpha = 0.32f)))
        }
        Column(Modifier.weight(1f).padding(bottom = if (hasSubagents) 4.dp else 0.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(Modifier.heightIn(min = 22.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (s.pinned) Icon(Icons.Filled.PushPin, contentDescription = stringResource(R.string.chats_pinned), tint = p.inkSoft, modifier = Modifier.size(14.dp))
                if (s.incognito) Icon(painterResource(R.drawable.chat_incognito), contentDescription = stringResource(R.string.chats_incognito), tint = p.inkSoft, modifier = Modifier.size(14.dp).testTag("chats.row.incognito"))
                Text(
                    plainText(s.title).ifEmpty { stringResource(R.string.chats_new_chat) },
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Medium,
                    color = p.ink,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f).testTag("chats.row.title"),
                )
            }
            if (facts) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    place?.let { PlaceChip(it, placeIcons) }
                    if (s.chatType == "image") {
                        val image = stringResource(R.string.image_kind_image)
                        Icon(Icons.Outlined.Image, contentDescription = image, tint = p.inkSoft, modifier = Modifier.size(14.dp).testTag("chats.row.image"))
                    }
                    model?.let { ModelFact(it, ChatCard.providerMark(providerKind, it)) }
                    context?.let { ContextFact(it) }
                    // Prompts written offline for this chat, still in the outbox.
                    if (waiting > 0) {
                        val waitingDesc = if (waiting == 1) stringResource(R.string.chats_prompts_waiting_one) else stringResource(R.string.chats_prompts_waiting_other, waiting)
                        Row(
                            Modifier.semantics(mergeDescendants = true) { contentDescription = waitingDesc },
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Icon(Icons.Filled.Outbox, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(14.dp))
                            Text(stringResource(R.string.chats_n_waiting, waiting), style = MaterialTheme.typography.labelMedium, color = p.inkSoft)
                        }
                    }
                    Spacer(Modifier.weight(1f))
                    // The PR chip, then the time: the card's bottom right, as on the desktop.
                    if (prChip) RowPrChip(prs, s.prUrls)
                    if (details.showUpdated) Text(localAgo(s.updatedAt), style = MaterialTheme.typography.bodySmall, color = p.inkFaint, maxLines = 1, modifier = Modifier.testTag("chats.row.time"))
                }
            }
        }
    }
}

/**
 * A sub-agent a chat spawned, one line under it as the desktop sidebar's `SubAgentRow` (#2509,
 * the iPhone's ChatSubagentRow): the tree (a tee, or a corner for the [last]), our status glyph,
 * its title, and at the end the model it runs on with its provider's mark. Tap opens its chat.
 */
@Composable
internal fun SubagentRow(s: SessionSummary, activity: Activity?, last: Boolean, providerKind: String?, showModel: Boolean, onClick: () -> Unit) {
    val p = Nekko.palette
    val title = plainText(s.title).ifEmpty { stringResource(R.string.chats_subagent) }
    val model = s.modelId?.takeIf { showModel }
    val label = if (model != null) stringResource(R.string.chats_subagent_on, title, ChatCard.modelName(model)) else stringResource(R.string.chats_subagent_named, title)
    val tree = p.ink.copy(alpha = 0.32f)
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 40.dp)
            // Its own height, so the tree column can reach from top to bottom.
            .height(IntrinsicSize.Min)
            .clickable(role = Role.Button, onClick = onClick)
            // The tree hangs from the centre of the chat's glyph column above.
            .padding(start = 16.dp + 10.5.dp, end = 16.dp)
            // The tag before clearAndSetSemantics, which would clear one after it.
            .testTag("chats.subagent")
            .clearAndSetSemantics { contentDescription = label },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(
            Modifier.width(12.dp).fillMaxHeight().drawBehind {
                val x = 0.5.dp.toPx()
                val mid = size.height / 2
                val stroke = 1.dp.toPx()
                if (last) {
                    // A rounded corner: down to the middle, then right.
                    val r = 6.dp.toPx()
                    drawLine(tree, Offset(x, 0f), Offset(x, mid - r), stroke)
                    drawArc(tree, 180f, -90f, false, topLeft = Offset(x, mid - 2 * r), size = Size(2 * r, 2 * r), style = Stroke(stroke))
                    drawLine(tree, Offset(x + r, mid), Offset(size.width, mid), stroke)
                } else {
                    drawLine(tree, Offset(x, 0f), Offset(x, size.height), stroke)
                    drawLine(tree, Offset(x, mid), Offset(size.width, mid), stroke)
                }
            },
        )
        Box(Modifier.size(16.dp), contentAlignment = Alignment.Center) {
            Box(Modifier.graphicsLayer(scaleX = 0.8f, scaleY = 0.8f)) { ChatStatusIcon(activity, false, s.watching) }
        }
        Text(title, style = MaterialTheme.typography.bodyMedium, color = p.inkSoft, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        model?.let { ModelFact(it, ChatCard.providerMark(providerKind, it)) }
    }
}

/**
 * What a chat is doing, as one glyph in the desktop's shapes (StatusIcon), so
 * colour is never the only cue: a rocket while it works, a question mark when
 * it needs you, a clock while prompts wait to send, a check when done, and
 * "Zz" when it is idle with a watch armed.
 */
@Composable
internal fun ChatStatusIcon(activity: Activity?, waiting: Boolean, watching: Long) {
    val p = Nekko.palette
    val status = when {
        activity == Activity.RUNNING -> R.string.chats_working
        activity == Activity.NEEDS_YOU -> R.string.chats_needs_you
        waiting -> R.string.chats_waiting_to_send
        watching > 0 -> R.string.chats_idle
        else -> R.string.chats_status_done
    }
    val label = stringResource(status)
    val m = Modifier.semantics { contentDescription = label }
    // Our status glyphs (docs/design-system.md), never Material icons.
    when (status) {
        R.string.chats_working -> StatusGlyphIcon(StatusGlyph.ROCKET, p.success, m)
        R.string.chats_needs_you -> StatusGlyphIcon(StatusGlyph.QUESTION, p.attention, m)
        R.string.chats_waiting_to_send -> StatusGlyphIcon(StatusGlyph.CLOCK, p.inkFaint, m)
        R.string.chats_idle -> StatusGlyphIcon(StatusGlyph.SLEEP, p.neutral, m)
        else -> StatusGlyphIcon(StatusGlyph.CHECK, p.inkFaint, m)
    }
}

/** Where a chat runs, on its row (the iPhone's PlaceChip): the place's mark in its colour, then its name. */
@Composable
private fun PlaceChip(place: ChatPlace, icons: Boolean) {
    val p = Nekko.palette
    val label = stringResource(R.string.chats_on_computer, place.name)
    Row(
        Modifier.clearAndSetSemantics { contentDescription = label }.testTag("chats.row.place"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        PlaceMark(place, icons, 12.dp)
        Text(place.name, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Medium, color = p.inkSoft, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** A place's mark: its icon, or the phone's, in its colour; a dot when there is no icon to show. The colour is only on the mark. */
@Composable
private fun PlaceMark(place: ChatPlace, icons: Boolean, size: androidx.compose.ui.unit.Dp) {
    val tint = Color(0xFF000000 or place.color)
    val icon = if (icons && !place.isPhone) com.nekko.android.ui.components.computerIconRes(place.icon) else null
    when {
        icons && place.isPhone -> Icon(Icons.Filled.PhoneAndroid, contentDescription = null, tint = tint, modifier = Modifier.size(size))
        icon != null -> Icon(androidx.compose.ui.res.painterResource(icon), contentDescription = null, tint = tint, modifier = Modifier.size(size))
        else -> Box(Modifier.size(size).padding(size * 0.2f).clip(CircleShape).background(tint))
    }
}

/** The last row of the list: the computer's Monitors. */
@Composable
private fun MonitorsRow(onClick: () -> Unit) {
    val p = Nekko.palette
    Row(
        Modifier
            .fillMaxWidth()
            .padding(top = 16.dp)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            Modifier.size(32.dp).clip(RoundedCornerShape(8.dp)).background(p.surface2),
            contentAlignment = Alignment.Center,
        ) {
            Icon(Icons.Filled.Monitor, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(16.dp))
        }
        Column(Modifier.weight(1f)) {
            Text(stringResource(R.string.chats_monitors), style = MaterialTheme.typography.titleMedium, color = p.ink)
            Text(stringResource(R.string.chats_monitors_detail), style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
        }
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = p.inkFaint)
    }
}

/**
 * A group's title row: tap to fold it, like the desktop sidebar, with its
 * counts ("3 active · 12 done"). Project groups offer Reorder groups on a long
 * press (and as an accessibility action).
 */
@Composable
private fun GroupHeader(
    name: String,
    open: Boolean,
    count: String,
    onReorder: (() -> Unit)? = null,
    /** Building or Verifying with a chat running, Watching with a watch armed (#2107, the iPhone's #1918). */
    live: Boolean = false,
    /** The group's chats, shown as a count when it is live or folded. */
    total: Int = 0,
    groupKey: String? = null,
    /** By computer (#2108): the place's mark before its name. */
    place: ChatPlace? = null,
    placeIcons: Boolean = true,
    onToggle: (() -> Unit)?,
) {
    val p = Nekko.palette
    val toggleLabel = stringResource(if (open) R.string.chats_collapse_group else R.string.chats_expand_group, name)
    val reorderLabel = if (onReorder != null) stringResource(R.string.chats_reorder_groups) else null
    val stateLabel = stringResource(if (open) R.string.chats_expanded else R.string.chats_collapsed)
    Row(
        Modifier
            .fillMaxWidth()
            .then(
                if (onToggle == null) Modifier
                else Modifier.combinedClickable(
                    role = Role.Button,
                    onClickLabel = toggleLabel,
                    onLongClickLabel = reorderLabel,
                    onLongClick = onReorder,
                    onClick = onToggle,
                ).semantics { stateDescription = stateLabel },
            )
            .padding(start = 12.dp, end = 16.dp, top = 14.dp, bottom = 6.dp)
            .testTag("chats.group"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Icon(
            Icons.AutoMirrored.Filled.KeyboardArrowRight,
            contentDescription = null,
            tint = if (onToggle == null) Color.Transparent else p.inkFaint,
            modifier = Modifier.size(18.dp).rotate(if (open) 90f else 0f),
        )
        place?.let { PlaceMark(it, placeIcons, 14.dp) }
        Text(
            name.uppercase(),
            style = MaterialTheme.typography.labelMedium,
            color = p.accent,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = 0.6.sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
        )
        // Its activity at a glance, folded or not: Nekko with a green light while it works or watches.
        if (live) Box(Modifier.testTag("chats.group.live.${groupKey.orEmpty()}")) {
            com.nekko.android.ui.components.PixelCat(Modifier.size(16.dp))
            Box(Modifier.align(Alignment.BottomEnd).size(6.dp).clip(CircleShape).background(p.success))
        }
        if (live || (!open && onToggle != null)) {
            val tint = if (live) p.success else p.inkFaint
            Text(
                "$total",
                style = MaterialTheme.typography.labelSmall,
                fontWeight = if (live) FontWeight.SemiBold else FontWeight.Normal,
                color = tint,
                modifier = Modifier.clip(CircleShape).background(tint.copy(alpha = 0.12f)).padding(horizontal = 8.dp, vertical = 2.dp),
            )
        } else if (count.isNotEmpty()) Text(count, style = MaterialTheme.typography.labelSmall, color = p.inkFaint, maxLines = 1)
    }
}

/** "3 active · 12 done", as the desktop's group headings count. */
@Composable
private fun groupCounts(g: ChatSection): String = buildList {
    if (g.activeCount > 0) add(stringResource(R.string.chats_count_active, g.activeCount))
    if (g.doneCount > 0) add(stringResource(R.string.chats_count_done, g.doneCount))
}.joinToString(" · ")

/** "Show N more" / "Show fewer" under a group's recent chats. */
@Composable
private fun ShowMoreToggle(open: Boolean, hidden: Int, onToggle: () -> Unit) {
    val p = Nekko.palette
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onToggle)
            .padding(start = 40.dp, end = 16.dp, top = 6.dp, bottom = 6.dp)
            .testTag("chats.showMore"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Icon(
            if (open) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore,
            contentDescription = null,
            tint = p.inkSoft,
            modifier = Modifier.size(16.dp),
        )
        Text(if (open) stringResource(R.string.chats_show_fewer) else stringResource(R.string.chats_show_more, hidden), style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Medium, color = p.inkSoft)
    }
}

/** The view menu's pages: the menu itself, and the choices one of its rows opens in place. */
private enum class ViewPage { MAIN, GROUP_BY, SORT_BY, ORDER, CARD_DETAILS, SHOW }

/**
 * Group by, sort by, and what is shown: the desktop Agents panel's view menu, as on the iPhone.
 * One level (#2449): each row names a setting and shows its value, and opens its choices in the
 * same panel with a back row (as the computer menu does). A pick closes the menu; the Card details
 * and Show toggles keep it open. Reset appears only when the view differs from the defaults.
 */
@Composable
private fun ChatListViewMenu(
    view: ChatListView,
    onChange: (ChatListView) -> Unit,
    onReorder: () -> Unit,
    /** How many places the list can show: By computer, and the rows' place, only with more than one (#2108). */
    places: Int = 1,
    /** Customize…, at the bottom as on the iPhone (#2426). */
    onCustomize: (() -> Unit)? = null,
) {
    val p = Nekko.palette
    var open by remember { mutableStateOf(false) }
    var page by remember { mutableStateOf(ViewPage.MAIN) }
    val close = { open = false; page = ViewPage.MAIN }
    Box {
        IconButton(onClick = { page = ViewPage.MAIN; open = true }, modifier = Modifier.testTag("chats.view")) {
            Icon(
                if (view.isStandard) Icons.AutoMirrored.Outlined.Sort else Icons.AutoMirrored.Filled.Sort,
                contentDescription = stringResource(R.string.chats_view_options),
                tint = if (view.isStandard) p.inkSoft else p.accent,
            )
        }
        // One width for every page, so the panel does not jump as a row opens its choices.
        DropdownMenu(expanded = open, onDismissRequest = close, modifier = Modifier.widthIn(min = 220.dp)) {
            /** A row that opens choices: its name, the current value in the soft ink tier, a chevron. */
            @Composable
            fun opens(text: String, value: String?, tag: String, to: ViewPage) = DropdownMenuItem(
                text = { Text(text) },
                trailingIcon = {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (value != null) Text(value, style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
                        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = p.inkSoft)
                    }
                },
                onClick = { page = to },
                modifier = Modifier.testTag(tag),
            )

            /** A choice: a check on the chosen one, in the accent. */
            @Composable
            fun choice(text: String, on: Boolean, change: () -> Unit) = DropdownMenuItem(
                text = { Text(text) },
                trailingIcon = { Icon(Icons.Filled.Check, contentDescription = null, tint = if (on) p.accent else Color.Transparent) },
                onClick = change,
                modifier = Modifier.semantics { selected = on },
            )

            /** The top of a page of choices: back to the menu, under the setting's name. */
            @Composable
            fun back(title: String) {
                DropdownMenuItem(
                    text = { Text(title, fontWeight = FontWeight.Medium) },
                    leadingIcon = { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.chats_back), tint = p.ink) },
                    onClick = { page = ViewPage.MAIN },
                    modifier = Modifier.testTag("chats.view.back"),
                )
                HorizontalDivider(color = p.line)
            }
            val byName = view.sortBy == ChatListView.SortBy.NAME
            val orderName = stringResource(
                if (view.ascending) (if (byName) R.string.chats_a_to_z else R.string.chats_oldest_first)
                else (if (byName) R.string.chats_z_to_a else R.string.chats_newest_first),
            )
            when (page) {
                ViewPage.MAIN -> {
                    // Simple / Advanced first, as on the iPhone (#2117): the pill holds only the gauges now.
                    com.nekko.android.ui.simple.ModeMenuItems(onPicked = close)
                    HorizontalDivider(color = p.line)
                    opens(stringResource(R.string.chats_group_by), stringResource(groupName(view.groupBy)), "chats.view.groupBy", ViewPage.GROUP_BY)
                    opens(stringResource(R.string.chats_sort_by), stringResource(sortName(view.sortBy)), "chats.view.sortBy", ViewPage.SORT_BY)
                    opens(stringResource(R.string.chats_order), orderName, "chats.view.order", ViewPage.ORDER)
                    HorizontalDivider(color = p.line)
                    opens(stringResource(R.string.chats_card_details), null, "chats.view.cardDetails", ViewPage.CARD_DETAILS)
                    opens(stringResource(R.string.chats_show), null, "chats.view.show", ViewPage.SHOW)
                    // Only what applies now: gone, not greyed out.
                    if (view.canReorderGroups || !view.isStandard) HorizontalDivider(color = p.line)
                    if (view.canReorderGroups) DropdownMenuItem(
                        text = { Text(stringResource(R.string.chats_reorder_groups_menu)) },
                        leadingIcon = { Icon(Icons.Filled.SwapVert, contentDescription = null, tint = p.inkSoft) },
                        onClick = { close(); onReorder() },
                        modifier = Modifier.testTag("chats.reorder"),
                    )
                    if (!view.isStandard) DropdownMenuItem(
                        text = { Text(stringResource(R.string.chats_reset_defaults), color = p.accent) },
                        leadingIcon = { Icon(Icons.Filled.Refresh, contentDescription = null, tint = p.accent) },
                        onClick = { close(); onChange(ChatListView.STANDARD) },
                        modifier = Modifier.testTag("chats.view.reset"),
                    )
                    if (onCustomize != null) {
                        HorizontalDivider(color = p.line)
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.customize_menu)) },
                            leadingIcon = { Icon(Icons.Filled.Tune, contentDescription = null, tint = p.inkSoft) },
                            onClick = { close(); onCustomize() },
                            modifier = Modifier.testTag("chats.view.customize"),
                        )
                    }
                }
                ViewPage.GROUP_BY -> {
                    back(stringResource(R.string.chats_group_by))
                    ChatListView.GroupBy.entries.filter { it != ChatListView.GroupBy.COMPUTER || places > 1 }
                        .forEach { g -> choice(stringResource(groupName(g)), view.groupBy == g) { onChange(view.copy(groupBy = g)); close() } }
                }
                ViewPage.SORT_BY -> {
                    back(stringResource(R.string.chats_sort_by))
                    ChatListView.SortBy.entries.forEach { o -> choice(stringResource(sortName(o)), view.sortBy == o) { onChange(view.withSort(o)); close() } }
                }
                ViewPage.ORDER -> {
                    back(stringResource(R.string.chats_order))
                    choice(stringResource(if (byName) R.string.chats_a_to_z else R.string.chats_oldest_first), view.ascending) { onChange(view.copy(ascending = true)); close() }
                    choice(stringResource(if (byName) R.string.chats_z_to_a else R.string.chats_newest_first), !view.ascending) { onChange(view.copy(ascending = false)); close() }
                }
                ViewPage.CARD_DETAILS -> {
                    back(stringResource(R.string.chats_card_details))
                    choice(stringResource(R.string.chats_showmodel), view.showModel) { onChange(view.copy(showModel = !view.showModel)) }
                    choice(stringResource(R.string.chats_showcontext), view.showContext) { onChange(view.copy(showContext = !view.showContext)) }
                    choice(stringResource(R.string.chats_showpullrequests), view.showPullRequests) { onChange(view.copy(showPullRequests = !view.showPullRequests)) }
                    choice(stringResource(R.string.chats_showupdated), view.showUpdated) { onChange(view.copy(showUpdated = !view.showUpdated)) }
                    choice(stringResource(R.string.chats_subagents), view.showSubagents) { onChange(view.copy(showSubagents = !view.showSubagents)) }
                }
                ViewPage.SHOW -> {
                    back(stringResource(R.string.chats_show))
                    choice(stringResource(R.string.chats_archived_chats), view.showArchived) { onChange(view.copy(showArchived = !view.showArchived)) }
                    choice(stringResource(R.string.chats_empty_groups), view.showEmptyGroups) { onChange(view.copy(showEmptyGroups = !view.showEmptyGroups)) }
                    if (places > 1) {
                        choice(stringResource(R.string.chats_group_computer), view.showComputer) { onChange(view.copy(showComputer = !view.showComputer)) }
                        choice(stringResource(R.string.chats_computer_icons), view.showComputerIcons) { onChange(view.copy(showComputerIcons = !view.showComputerIcons)) }
                    }
                }
            }
        }
    }
}

@StringRes
private fun groupName(g: ChatListView.GroupBy): Int = when (g) {
    ChatListView.GroupBy.PROJECT -> R.string.chats_group_project
    ChatListView.GroupBy.STATUS -> R.string.chats_group_status
    ChatListView.GroupBy.DATE -> R.string.chats_group_date
    ChatListView.GroupBy.COMPUTER -> R.string.chats_group_computer
    ChatListView.GroupBy.NONE -> R.string.chats_group_none
}

@StringRes
private fun sortName(s: ChatListView.SortBy): Int = when (s) {
    ChatListView.SortBy.UPDATED -> R.string.chats_sort_updated
    ChatListView.SortBy.NAME -> R.string.chats_sort_name
}

/**
 * The project groups in a list with Move up / Move down on each, kept on this
 * phone for this computer (the iPhone's Reorder groups sheet).
 */
@Composable
private fun ReorderGroupsDialog(groups: List<Pair<String, String>>, onDismiss: () -> Unit, onDone: (List<String>) -> Unit) {
    val p = Nekko.palette
    var order by remember(groups) { mutableStateOf(groups) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.chats_reorder_groups)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                order.forEachIndexed { i, (key, name) ->
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("groups.row"),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(name, style = MaterialTheme.typography.bodyLarge, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                        IconButton(enabled = i > 0, onClick = { order = ChatGroupOrder.move(order.map { it.first }, key, order[i - 1].first).map { k -> order.first { it.first == k } } }) {
                            Icon(Icons.Filled.KeyboardArrowUp, contentDescription = stringResource(R.string.chats_move_up, name))
                        }
                        IconButton(enabled = i < order.lastIndex, onClick = { order = ChatGroupOrder.move(order.map { it.first }, key, order.getOrNull(i + 2)?.first).map { k -> order.first { it.first == k } } }) {
                            Icon(Icons.Filled.KeyboardArrowDown, contentDescription = stringResource(R.string.chats_move_down, name))
                        }
                    }
                }
                Text(stringResource(R.string.chats_order_kept), style = MaterialTheme.typography.bodySmall, color = p.inkSoft, modifier = Modifier.padding(top = 8.dp))
            }
        },
        confirmButton = { TextButton(onClick = { onDone(order.map { it.first }) }, modifier = Modifier.testTag("groups.done")) { Text(stringResource(R.string.chats_done)) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.chats_cancel)) } },
    )
}

/**
 * An archived chat: the archive symbol in the faint ink, then the title (no strike-through:
 * archived is not "done"), dated by when it was archived, as the desktop's Show archived list
 * draws it. Tap reads it;
 * long-press offers Restore or Delete.
 */
@Composable
private fun ArchivedRow(s: SessionSummary, onLongClick: () -> Unit, onClick: () -> Unit) {
    val p = Nekko.palette
    Row(
        Modifier
            .fillMaxWidth()
            .combinedClickable(role = Role.Button, onLongClickLabel = stringResource(R.string.chats_restore_or_delete), onLongClick = onLongClick, onClick = onClick)
            .padding(start = 40.dp, end = 16.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(Icons.Outlined.Archive, contentDescription = stringResource(R.string.chats_archived), tint = p.inkSoft, modifier = Modifier.size(14.dp))
        Text(
            plainText(s.title).ifEmpty { stringResource(R.string.chats_new_chat) },
            style = MaterialTheme.typography.bodyMedium,
            color = p.inkFaint,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        Text(localAgo(s.archivedAt ?: s.updatedAt), style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
    }
}

/**
 * No computer yet: what the app does, and the two ways to reach a computer (decision 0128): sign in to
 * Nekko Cloud and every computer on the account shows up with no pairing, or pair over Tailscale.
 */
@Composable
private fun Welcome(onPair: () -> Unit, onCloud: () -> Unit, modifier: Modifier = Modifier, onSkipFirstRun: (() -> Unit)? = null) {
    val p = Nekko.palette
    val cloud = (LocalContext.current.applicationContext as? com.nekko.android.NekkoApp)?.cloud
    val signedIn = cloud?.view?.collectAsStateWithLifecycle()?.value?.signedIn == true
    Column(
        modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp, vertical = 24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        if (onSkipFirstRun != null) StepLabel(2)
        Text(stringResource(R.string.chats_intro_title), style = MaterialTheme.typography.headlineSmall, color = p.ink, textAlign = TextAlign.Center)
        Text(
            stringResource(R.string.chats_welcome_body),
            style = MaterialTheme.typography.bodyLarge,
            color = p.inkSoft,
            textAlign = TextAlign.Center,
        )
        WelcomeCard {
            Text(stringResource(R.string.welcome_cloud_title), style = MaterialTheme.typography.titleMedium, color = p.ink)
            Text(stringResource(R.string.welcome_cloud_body), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
            Button(onClick = onCloud, modifier = Modifier.fillMaxWidth().height(48.dp).testTag("welcome.cloud")) {
                Icon(Icons.Outlined.Cloud, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.size(8.dp))
                Text(stringResource(if (signedIn) R.string.welcome_cloud_open else R.string.cloud_sign_in_title))
            }
        }
        WelcomeCard {
            Text(stringResource(R.string.welcome_tailscale_title), style = MaterialTheme.typography.titleMedium, color = p.ink)
            Text(stringResource(R.string.welcome_tailscale_body), style = MaterialTheme.typography.bodyMedium, color = p.inkSoft)
            OutlinedButton(onClick = onPair, modifier = Modifier.fillMaxWidth().height(48.dp)) {
                Icon(Icons.Filled.QrCode2, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.size(8.dp))
                Text(stringResource(R.string.chats_pair_title))
            }
            Text(stringResource(R.string.chats_welcome_scan), style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
        }
        if (onSkipFirstRun != null) {
            TextButton(onClick = onSkipFirstRun, modifier = Modifier.testTag("firstRun.skip")) { Text(stringResource(R.string.chats_skip)) }
        }
        Spacer(Modifier.height(56.dp))
    }
}

@Composable
private fun WelcomeCard(content: @Composable ColumnScope.() -> Unit) {
    val p = Nekko.palette
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(p.surface).border(1.dp, p.line, RoundedCornerShape(16.dp)).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
        content = content,
    )
}

/**
 * The line above a saved chat list: when it was saved, and that it isn't live.
 * [template] is R.string.chats_saved_list_note in the phone's language (%1$s the time, %2$s the computer).
 */
internal fun savedListNote(
    savedAt: Long,
    computer: String,
    now: Long = System.currentTimeMillis(),
    zone: java.time.ZoneId = java.time.ZoneId.systemDefault(),
    template: String = "Saved list from %1\$s. It updates when %2\$s answers.",
): String = savedNote(template, savedAt, computer, now, zone)

/** "Updated last on 10:42": a chat read from the phone's copy (OF-5). */
internal fun savedCopyNote(
    savedAt: Long,
    computer: String,
    now: Long = System.currentTimeMillis(),
    zone: java.time.ZoneId = java.time.ZoneId.systemDefault(),
    template: String = "Updated last on %1\$s",
): String = savedNote(template, savedAt, computer, now, zone)

private fun savedNote(template: String, savedAt: Long, computer: String, now: Long, zone: java.time.ZoneId): String {
    val at = java.time.Instant.ofEpochMilli(savedAt).atZone(zone)
    val today = java.time.Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
    val time = at.toLocalTime().format(java.time.format.DateTimeFormatter.ofLocalizedTime(java.time.format.FormatStyle.SHORT))
    val whenText = if (at.toLocalDate() == today) time
    else at.toLocalDate().format(java.time.format.DateTimeFormatter.ofLocalizedDate(java.time.format.FormatStyle.MEDIUM)) + ", " + time
    return String.format(template, whenText, computer)
}

/** A chat started offline (offline mode): its first message, until the computer creates it. */
@Composable
private fun PendingNewChatRow(item: OutboxItem, sending: Boolean, onDelete: () -> Unit, /** Back to New chat, with its settings. */ onEdit: () -> Unit) {
    val p = Nekko.palette
    Row(
        Modifier.fillMaxWidth().clickable(enabled = !sending, role = androidx.compose.ui.semantics.Role.Button, onClick = onEdit).padding(start = 16.dp, end = 4.dp, top = 4.dp, bottom = 4.dp).testTag("chats.pendingNew"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(Modifier.size(32.dp).clip(RoundedCornerShape(8.dp)).background(p.surface2), contentAlignment = Alignment.Center) {
            Icon(Icons.Filled.Schedule, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(16.dp))
        }
        Column(Modifier.weight(1f)) {
            Text(item.preview, style = MaterialTheme.typography.titleMedium, color = p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(item.lastError ?: stringResource(R.string.chats_pending_new_chat), style = MaterialTheme.typography.bodySmall, color = p.inkSoft, maxLines = 2)
        }
        if (sending) {
            CircularProgressIndicator(Modifier.padding(12.dp).size(18.dp), strokeWidth = 2.dp, color = p.accent)
        } else {
            IconButton(onClick = onDelete) { Icon(Icons.Filled.Close, contentDescription = stringResource(R.string.chats_delete_waiting_chat), tint = p.inkSoft) }
        }
    }
}

/** A group's name: a folder's own, or the list's built-in groups in the phone's language. */
@Composable
private fun groupTitle(key: String, name: String): String = when (key) {
    ChatGroup.GENERAL -> stringResource(R.string.chats_group_general)
    ChatSection.ARCHIVED -> stringResource(R.string.chats_group_archived)
    "all" -> stringResource(R.string.chats_group_all)
    "status:input" -> stringResource(R.string.chats_group_input)
    "status:draft" -> stringResource(R.string.chats_group_draft)
    "status:building" -> stringResource(R.string.chats_group_building)
    "status:verifying" -> stringResource(R.string.chats_group_verifying)
    "status:watching" -> stringResource(R.string.chats_group_watching)
    "status:done" -> stringResource(R.string.chats_group_done)
    "date:today" -> stringResource(R.string.chats_group_today)
    "date:yesterday" -> stringResource(R.string.chats_group_yesterday)
    "date:week" -> stringResource(R.string.chats_group_week)
    "date:month" -> stringResource(R.string.chats_group_month)
    "date:older" -> stringResource(R.string.chats_group_older)
    else -> name
}
