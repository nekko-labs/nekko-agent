package com.nekko.android.ui.screens

import androidx.compose.ui.res.stringResource
import androidx.compose.ui.platform.LocalResources
import com.nekko.android.R
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Extension
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.activity.compose.BackHandler
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.automirrored.outlined.Notes
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.Memory
import androidx.compose.material.icons.outlined.QrCode2
import androidx.compose.material.icons.outlined.PhoneAndroid
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.nekko.android.data.ComputersRepository
import com.nekko.protocol.SavedPrompt
import com.nekko.protocol.SkillSummary
import com.nekko.protocol.WorkspaceFolder
import com.nekko.android.data.NewChatSpec
import com.nekko.protocol.DraftStore
import com.nekko.android.data.ModelChoice
import com.nekko.android.data.ModelGroup
import com.nekko.android.data.ModelPick
import com.nekko.android.data.ModelScope
import com.nekko.android.data.ModelSection
import com.nekko.android.data.ModelSections
import com.nekko.android.data.modelGroups
import com.nekko.android.ui.chat.effortLabel
import com.nekko.android.ui.chat.effortUnderline
import com.nekko.android.ui.chat.liftedChip
import com.nekko.android.ui.simple.LocalSimple
import com.nekko.android.ui.components.ComputerIcon
import com.nekko.android.ui.components.NCard
import com.nekko.android.ui.components.computerIconRes
import com.nekko.android.ui.components.Pill
import com.nekko.android.ui.components.SectionHeader
import com.nekko.android.ui.components.Tone
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.Channels
import com.nekko.protocol.PcSettings
import com.nekko.protocol.Effort
import com.nekko.protocol.catalogEffort
import com.nekko.protocol.supportedOverride
import com.nekko.protocol.LocalProviders
import com.nekko.protocol.MachinePick
import com.nekko.protocol.ModelInfo
import com.nekko.protocol.ProviderAccounts
import com.nekko.protocol.ConnectChecklist
import com.nekko.protocol.LimitLine
import com.nekko.protocol.ModelMeta
import com.nekko.protocol.ModelSnapshots
import com.nekko.protocol.ProviderLimits
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import com.nekko.protocol.PhoneConnectors
import com.nekko.android.data.PhonePrefs
import com.nekko.android.ui.chat.ConnectChecklistGroup
import com.nekko.android.ui.chat.ConnectNote
import com.nekko.android.ui.chat.ConnectUndoLine
import com.nekko.android.ui.chat.PlanWords
import com.nekko.android.ui.chat.planWords
import com.nekko.protocol.PublicProvider
import com.nekko.protocol.RelayState
import com.nekko.protocol.Session
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import com.nekko.android.ui.settings.stateName
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Start a chat on the active computer: pick a model (and optionally a folder).
 * [shared] is text from another app's share sheet: shown here, editable, and put
 * in the new chat's composer; Nekko never sends it by itself.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NewChatScreen(
    repo: ComputersRepository,
    onBack: () -> Unit,
    /** The phone's default model for the active computer (Settings → New chats), if set. */
    phonePick: ModelPick? = null,
    /** The model to open on instead (Start fresh from a long chat). */
    startPick: ModelPick? = null,
    shared: String? = null,
    onEditShared: (String) -> Unit = {},
    onPair: () -> Unit,
    onCreated: (String) -> Unit,
    /** Offline: the chat and its first message went to the outbox (*Start when online*). */
    onQueued: () -> Unit = onBack,
    /** This phone's own chats (the device half's last choice, #2950). */
    onThisPhone: (() -> Unit)? = null,
    /** The checklist's rows (#2950): the computer's folders, and this phone's connectors. */
    onFolders: () -> Unit = {},
    onConnectors: () -> Unit = {},
    /** This phone's git and task connectors, for the checklist's ticks. */
    connectors: kotlinx.coroutines.flow.StateFlow<com.nekko.android.data.Connectors.State>? = null,
    /** Whether a chat on this phone has had an exchange (the checklist's "sent before"). */
    phoneSent: Boolean = false,
    /** What the screen opens as: a chat, or a picture or video (a Photo or Video row of a chat's **+**, #4030). */
    startKind: com.nekko.protocol.NewChatKind = com.nekko.protocol.NewChatKind.AGENT,
    greetingFirstName: String? = null,
    openAttach: Boolean = false,
    /** Hosted over Agents (the v2 morph): the arrow points down, minimizes, and the title gives way to the greeting. */
    minimize: Boolean = false,
) {
    val c by repo.state.collectAsStateWithLifecycle()
    val p = Nekko.palette
    val scope = rememberCoroutineScope()
    val res = LocalResources.current
    val active = c.active
    val online = c.conn == RelayState.ONLINE
    // The kind this chat starts as, chosen in the composer's + menu; kept across rotation, by its wire name.
    var kindWire by rememberSaveable(c.activeId, startKind) { mutableStateOf(startKind.wire) }
    val kind = com.nekko.protocol.NewChatKind.parse(kindWire)
    val host = c.activeId
    fun ownsDraft(): Boolean = host != null && repo.state.value.activeId == host && repo.drafts.computerId == host
    fun chooseKind(next: com.nekko.protocol.NewChatKind) {
        if (!ownsDraft()) return
        if (next != com.nekko.protocol.NewChatKind.AGENT) {
            val saved = repo.drafts.draft(DraftStore.NEW_CHAT)
            if (saved.skill != null) repo.drafts.set(DraftStore.NEW_CHAT, saved.copy(skill = null))
        }
        kindWire = next.wire
    }
    val imageChat = kind == com.nekko.protocol.NewChatKind.PHOTO
    val videoChat = kind == com.nekko.protocol.NewChatKind.VIDEO
    val voiceChat = kind == com.nekko.protocol.NewChatKind.VOICE
    // Photo and Voice start from a form, not the message box.
    val formKind = imageChat || voiceChat
    // No Terminal row here: a phone's terminals belong to a chat, and this one does not exist yet.
    val createRows = com.nekko.android.ui.chat.CreateRows(
        selected = kind,
        onAgent = { chooseKind(com.nekko.protocol.NewChatKind.AGENT) },
        onPhoto = { chooseKind(com.nekko.protocol.NewChatKind.PHOTO) },
        onVideo = { chooseKind(com.nekko.protocol.NewChatKind.VIDEO) },
        onVoice = { chooseKind(com.nekko.protocol.NewChatKind.VOICE) },
        agentTag = "newChat.kind.agent", photoTag = "newChat.kind.photo", videoTag = "newChat.kind.video", voiceTag = "newChat.kind.voice",
    )
    var attachPending by rememberSaveable { mutableStateOf(openAttach) }
    val groups = modelGroups(c)

    var pick by rememberSaveable(stateSaver = ModelPickSaver) { mutableStateOf<ModelPick?>(null) }
    var touched by rememberSaveable { mutableStateOf(false) }
    var query by rememberSaveable { mutableStateOf("") }
    // A chat about a pull request (#2109) opens on the folder that holds its repository.
    var workspaceId by rememberSaveable(c.activeId) { mutableStateOf(repo.drafts.draft(DraftStore.NEW_CHAT).workspaceId) }
    var busy by remember { mutableStateOf(false) }
    // Where the message box is in the window: read once at Send, so moving it redraws nothing.
    val composerBox = remember { arrayOf(androidx.compose.ui.geometry.Rect.Zero) }
    var modelsOpen by remember { mutableStateOf(false) }
    var modeOpen by remember { mutableStateOf(false) }
    /** Asks-first picked here (#2459); null follows the computer's default. */
    var mode by rememberSaveable { mutableStateOf<PcSettings.ChatMode?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    /** Automatic (2026-11-05): a local-model chat starts on a free computer. Off once a computer is picked by hand. */
    var autoOn by rememberSaveable { mutableStateOf(true) }
    /** What Automatic chose last, and why (the line under Run on). */
    var autoPick by remember { mutableStateOf<MachinePick?>(null) }
    var autoFinding by remember { mutableStateOf(false) }
    /** Bumped to ask again: a local model picked, or Automatic chosen. */
    var autoRun by remember { mutableIntStateOf(0) }
    /** Automatic set the model (a local one), on a computer whose providers may still be loading. */
    var autoChoseModel by rememberSaveable { mutableStateOf(false) }

    // "Send your first prompt" (#2234): once, over someone's first ever New chat; closing it any way marks it seen.
    val prefs = com.nekko.android.ui.security.LocalPhonePrefs.current
    val defaults = remember(prefs) { prefs?.let { com.nekko.android.data.NewChatDefaults(it) } }
    val computerId = c.activeId
    val modelId = pick?.modelId
    var savedEffort by remember(computerId, modelId, defaults) {
        mutableStateOf(if (computerId != null && modelId != null) defaults?.effort(computerId, modelId) else null)
    }
    val modelEffort = c.models.catalogEffort(pick?.providerId, modelId)
    val effort = modelEffort.supportedOverride(savedEffort ?: c.pcSettings.effort)
    val introSeen = prefs?.flow(FirstPromptIntro.SEEN)?.collectAsStateWithLifecycle()?.value ?: true
    var introOpen by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(introSeen, c.summariesLoaded, c.savedListAt, online, c.summaries) {
        if (!introOpen && FirstPromptIntro.shouldShow(introSeen, listLoaded = online && c.summariesLoaded && c.savedListAt == null, chats = c.summaries)) introOpen = true
    }
    if (introOpen) FirstPromptIntroSheet(onDone = { introOpen = false; prefs?.set(FirstPromptIntro.SEEN, true) })

    // "Nekko can do more with these" (#2950, the iPhone's #2921): a checklist until the first message,
    // then a note while nothing is connected. Without the phone's settings (tests) it stays closed.
    val sentRemembered = prefs?.flow(ConnectChecklistPrefs.FIRST_MESSAGE_SENT)?.collectAsStateWithLifecycle()?.value ?: true
    val checklistClosed = prefs?.flow(ConnectChecklistPrefs.CLOSED)?.collectAsStateWithLifecycle()?.value ?: true
    val linked = connectors?.collectAsStateWithLifecycle()?.value
    // Until the chat list is read, neither shows, so someone who already chatted never sees it flash.
    val listRead = c.computers.isEmpty() || (c.summariesLoaded && c.savedListAt == null)
    val sentBefore = ConnectChecklist.sentBefore(sentRemembered || phoneSent, if (c.summariesLoaded) c.summaries.map { it.exchangeCount } else emptyList())
    LaunchedEffect(sentBefore, sentRemembered) { if (sentBefore && !sentRemembered) prefs?.set(ConnectChecklistPrefs.FIRST_MESSAGE_SENT, true) }
    val checklistComputer = active?.name ?: c.computers.firstOrNull()?.name
    val checklistFolder = c.workspaces.firstOrNull()?.name
    val checklistGit = linked?.let { st -> (st.selectedGit?.let(st::connector) ?: st.connectors.firstOrNull { it.category == PhoneConnectors.Category.GIT })?.label }
    val checklistTasks = linked?.connectors?.firstOrNull { it.category == PhoneConnectors.Category.TASKS }?.label
    val checklistRows = ConnectChecklist.rows(checklistComputer, checklistFolder, checklistGit, checklistTasks)
    val shownChecklist = if (!listRead || kind != com.nekko.protocol.NewChatKind.AGENT) ConnectChecklist.Shown.Nothing
    else ConnectChecklist.shown(checklistComputer, checklistFolder, checklistGit, checklistTasks, sentBefore, checklistClosed)
    var undoShown by remember { mutableStateOf(false) }
    LaunchedEffect(undoShown) { if (undoShown) { kotlinx.coroutines.delay(6_000); undoShown = false } }
    var connectSheet by remember { mutableStateOf(false) }
    val openItem: (ConnectChecklist.Item) -> Unit = { item ->
        when (item) {
            ConnectChecklist.Item.COMPUTER -> onPair()
            ConnectChecklist.Item.FOLDER -> onFolders()
            ConnectChecklist.Item.GIT, ConnectChecklist.Item.TASKS -> onConnectors()
        }
    }
    val closeChecklist: () -> Unit = { prefs?.set(ConnectChecklistPrefs.CLOSED, true); undoShown = true }
    if (connectSheet) com.nekko.android.ui.chat.ConnectChecklistSheet(checklistRows, openItem) { connectSheet = false }

    // The models are the computer's: ask every enabled provider there, in parallel.
    LaunchedEffect(online, c.providers, formKind) {
        if (online && !formKind && c.providers.isNotEmpty()) {
            try {
                repo.loadAllModels()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Per-provider failures are in the state; a lost connection shows above.
            }
        }
    }
    // Open on the computer's default, else the model of its latest chat, until the user picks.
    // Open on the phone's default for this computer, else the computer's, else its latest chat's.
    LaunchedEffect(groups, c.defaults, c.summaries, phonePick, startPick) {
        // Until the user picks, keep following the best candidate: the lists arrive one provider
        // at a time, so the phone's model may show up after the computer's default was chosen.
        if (!touched) pick = ModelChoice.initial(c.defaults, c.summaries, groups, startPick ?: phonePick) ?: pick
    }
    val phonePickMissing = startPick == null && ModelChoice.phonePickMissing(phonePick, groups)
    val pickedKind = c.providers.firstOrNull { it.id == pick?.providerId }?.kind
    val isLocal = LocalProviders.isLocal(pickedKind) || (autoChoseModel && pickedKind == null)
    // Automatic can choose: a local model, other computers connected, and no folder (a folder decides the computer).
    val drafts by repo.drafts.drafts.collectAsStateWithLifecycle()
    val canUseReusable = online && !formKind && !videoChat && host != null
    fun canPickReusable(): Boolean = ownsDraft() && repo.state.value.conn == RelayState.ONLINE &&
        kindWire == com.nekko.protocol.NewChatKind.AGENT.wire
    var runnable by remember(host, canUseReusable) { mutableStateOf<List<SkillSummary>>(emptyList()) }
    LaunchedEffect(host, canUseReusable) {
        if (!canUseReusable || !canPickReusable()) return@LaunchedEffect
        try {
            val remote = repo.remote()
            val result = remote.call(Channels.SKILLS_RUNNABLE)
            if (canPickReusable() && repo.remote() === remote) runnable = SkillSummary.list(result)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Older hosts don't serve a catalog. The usual composer still works.
        }
    }
    val autoOffered = !formKind && drafts[DraftStore.NEW_CHAT]?.skill == null && isLocal && workspaceId == null && c.computers.size > 1 && c.peers.isNotEmpty()
    val autoShown = autoOn && autoOffered
    // Ask every computer whether it is in use and move the chat to a free one, with a local model there.
    LaunchedEffect(autoRun, autoShown, online) {
        val chosen = pick
        if (!autoShown || !online || autoPick != null || busy || chosen == null) return@LaunchedEffect
        autoFinding = true
        try {
            val from = repo.state.value.activeId
            val result = repo.pickMachine(from)
            if (!autoOn || !ownsDraft() || pick != chosen) return@LaunchedEffect
            val target = result.computerId
            if (target == null || target == from) {
                autoPick = result
                return@LaunchedEffect
            }
            val next = repo.localModel(target, listOf(chosen.providerId to chosen.modelId))
            if (next == null) {
                // It has no model to start with after all: stay, and say every other computer was busy.
                autoPick = MachinePick(from, MachinePick.Reason.ALL_BUSY)
                return@LaunchedEffect
            }
            if (!autoOn || !ownsDraft() || pick != chosen || busy) return@LaunchedEffect
            // Moved by Automatic: the folder stays unset, and the model is that computer's.
            repo.connect(target)
            pick = ModelPick(next.first, next.second)
            touched = true
            autoChoseModel = true
            error = null
            autoPick = result
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Nothing moved: the chat starts where it is.
        } finally {
            autoFinding = false
        }
    }
    val runOn: (String) -> Unit = { id ->
        // Picking a computer by hand turns Automatic off for this chat.
        autoOn = false
        autoPick = null
        if (id != c.activeId) {
            // The model, folder and effort are the old computer's; the new one's defaults are picked when its models arrive.
            pick = null
            touched = false
            workspaceId = null
            error = null
            scope.launch {
                try {
                    repo.connect(id)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    error = e.message ?: res.getString(R.string.chats_connect_failed)
                }
            }
        }
    }

    /**
     * Start (#2459): make the chat with its model, effort and asks-first, then hand the first
     * prompt and its photos to the outbox, which sends it at once while the computer answers, and
     * open the chat. A failure keeps what was typed in the box, with the reason.
     */
    val begin: suspend (String, SkillSummary?, List<String>, Boolean) -> Unit = { text, skill, images, talk ->
        check(ownsDraft() && repo.state.value.conn == RelayState.ONLINE) { res.getString(R.string.chats_route_changed) }
        val chosen = pick ?: throw IllegalStateException(res.getString(R.string.chats_pick_model))
        busy = true
        error = null
        try {
            val r = repo.remote()
            fun checkRoute() = check(ownsDraft() && repo.remote() === r) { res.getString(R.string.chats_route_changed) }
            val created = r.call(Channels.SESSION_CREATE, *listOfNotNull(workspaceId?.let { JsonPrimitive(it) }).toTypedArray())
            val session = Session.from(created) ?: throw IllegalStateException(res.getString(R.string.chats_not_created))
            checkRoute()
            r.call(Channels.SESSION_SET_OPTIONS, JsonPrimitive(session.id), buildJsonObject {
                put("providerId", chosen.providerId)
                put("modelId", chosen.modelId)
                val state = repo.state.value
                state.models.catalogEffort(chosen.providerId, chosen.modelId)
                    .supportedOverride(savedEffort ?: state.pcSettings.effort)?.let { put("effort", it.wire) }
                // A video chat is made on the computer like a picture chat (#4030).
                kind.chatType?.takeIf { videoChat }?.let { put("chatType", it) }
            })
            checkRoute()
            // A mode the computer wants confirmed (step-up) stays at its default; the chat's own control changes it.
            mode?.takeIf { it != repo.state.value.pcSettings.effectiveMode }?.let { m ->
                try { repo.setNewChatMode(r, session.id, m) } catch (e: CancellationException) { throw e } catch (_: Exception) {}
            }
            checkRoute()
            if (talk) {
                // A double tap on the mic: the chat is made and opened, and its own bar starts Talk. What is typed stays the draft.
                com.nekko.android.voice.PendingTalk.request(session.id)
            } else {
                if (text.isNotBlank() || skill != null || images.isNotEmpty()) {
                    repo.outbox.add(session.id, text, skill, images)
                    repo.outbox.flushSoon()
                    // The chat opens with the message on its way from here to the top.
                    if (text.isNotBlank() && skill == null && !videoChat) {
                        com.nekko.android.ui.chat.ChatStarts.begin(com.nekko.android.ui.chat.ChatStart(session.id, text.trim(), images, composerBox[0]))
                    }
                }
                repo.drafts.clear(DraftStore.NEW_CHAT)
            }
            onCreated(session.id)
        } finally {
            busy = false
        }
    }
    val start: suspend (String, SkillSummary?, List<String>) -> Unit = { text, skill, images -> begin(text, skill, images, false) }
    val startTalk: suspend () -> Unit = { begin("", null, emptyList(), true) }

    if (modelsOpen) {
        val showEffort = LocalSimple.current.shown("effort")
        androidx.compose.material3.ModalBottomSheet(onDismissRequest = { modelsOpen = false }, containerColor = p.paper,
            sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
            Column(Modifier.padding(horizontal = 16.dp).padding(bottom = 16.dp).testTag("newChat.models")) {
                Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) {
                    ModelList(
                        groups = groups,
                        favorites = c.defaults.favoriteModels,
                        query = query,
                        onQuery = { query = it },
                        selected = pick,
                        onPick = {
                            pick = it
                            touched = true
                            autoChoseModel = false
                            error = null
                            if (!showEffort || c.models.catalogEffort(it.providerId, it.modelId)?.levels.orEmpty().isEmpty()) modelsOpen = false
                            // A local model picked: Automatic asks again.
                            if (LocalProviders.isLocal(c.providers.firstOrNull { pr -> pr.id == it.providerId }?.kind)) {
                                autoPick = null
                                autoRun++
                            }
                        },
                        loadLimits = { id -> ProviderLimits.from(repo.remote().call(Channels.LIMITS_GET, JsonPrimitive(id))) },
                        onRetry = {
                            scope.launch {
                                try {
                                    repo.loadAllModels(force = true)
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (_: Exception) {
                                    // Shown per provider.
                                }
                            }
                        },
                    )
                }
                if (showEffort && modelId != null) {
                    com.nekko.android.ui.chat.PickerEffort(modelId, effort, modelEffort = modelEffort) { value ->
                        savedEffort = value
                        computerId?.let { defaults?.setEffort(it, modelId, value) }
                    }
                }
            }
        }
    }
    if (modeOpen) {
        com.nekko.android.ui.chat.ChatModeDialog(mode, c.pcSettings.effectiveMode, active?.name.orEmpty(), onDismiss = { modeOpen = false }) { m ->
            mode = m
            modeOpen = false
        }
    }

    // The system Back gesture drops the share too, like the top-bar arrow.
    BackHandler(onBack = onBack)

    // The provider's limit line: under the box on a pushed page, with the notes over the panel on Agents.
    val limitLineContent: @Composable () -> Unit = {
        com.nekko.android.ui.chat.ComputerLimitLine(
            repo, pick?.providerId, c.activeId, online, Modifier.padding(horizontal = 4.dp),
            provider = c.providers.firstOrNull { it.id == pick?.providerId }, modelId = pick?.modelId,
        ) { modelsOpen = true }
    }
    // Keep connection help with the computer information, not below the composer.
    val notesContent: @Composable ColumnScope.() -> Unit = {
            // Keep connection help with the computer information, not below the composer.
            when {
                undoShown && checklistClosed -> ConnectUndoLine { prefs?.set(ConnectChecklistPrefs.CLOSED, false); undoShown = false }
                shownChecklist is ConnectChecklist.Shown.Checklist -> Box(Modifier.padding(top = 12.dp)) {
                    ConnectChecklistGroup(shownChecklist.rows, openItem, closeChecklist)
                }
                shownChecklist == ConnectChecklist.Shown.Note -> Box(Modifier.padding(top = 8.dp)) {
                    ConnectNote(connect = { connectSheet = true }, close = closeChecklist)
                }
                else -> {}
            }
            if (active != null && !online) {
                Text(stringResource(R.string.chats_run_on_state, active.name, stringResource(stateName(c.conn))),
                    style = MaterialTheme.typography.bodySmall, color = p.inkSoft,
                    modifier = Modifier.padding(bottom = 6.dp).testTag("newChat.offlineNote"))
            }
    }
    val morph = com.nekko.android.ui.chat.LocalComposerMorph.current.takeIf { minimize }
    // What fills the bottom: the message box, or the form that stands in for it.
    val composerArea: @Composable ColumnScope.() -> Unit = {
            // Without the message box (a picture's form, a video with the computer out of reach) the
            // + still opens the create rows, so the kind can be changed back (#4030).
            if (active != null && (formKind || (videoChat && !online))) {
                com.nekko.android.ui.chat.CreatePlus(createRows, Modifier.padding(bottom = 4.dp))
            }
            when {
                active == null -> NCard {
                    Text(
                        stringResource(R.string.chats_pair_to_run),
                        style = MaterialTheme.typography.bodyMedium,
                        color = p.inkSoft,
                    )
                    OutlinedButton(onClick = onPair, modifier = Modifier.heightIn(min = 48.dp)) {
                        Icon(Icons.Outlined.QrCode2, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.size(8.dp))
                        Text(stringResource(R.string.chats_pair_title))
                    }
                }
                imageChat -> NCard {
                    val canCreate = online && c.imageGeneration
                    Text(stringResource(R.string.image_prompt_only), style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
                    if (!online) Text(stringResource(R.string.image_offline), color = p.warning)
                    else if (!c.imageGeneration) Text(stringResource(R.string.image_unsupported), color = p.warning)
                    com.nekko.android.ui.chat.ImageChatEditor(
                        enabled = canCreate,
                        loadModels = { repo.imageModels() },
                        actionLabel = stringResource(R.string.image_create),
                        onSave = { params -> onCreated(repo.createImageChat(params)) },
                    )
                }
                voiceChat -> NCard {
                    var busy by remember { mutableStateOf(false) }
                    var failure by remember { mutableStateOf<String?>(null) }
                    val scope = rememberCoroutineScope()
                    val unreachable = stringResource(R.string.voicechat_unsupported)
                    val off = stringResource(R.string.voicechat_off)
                    Text(stringResource(R.string.voicechat_intro), style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
                    if (!online) Text(stringResource(R.string.voicechat_offline), color = p.warning)
                    failure?.let { Text(it, color = p.warning, modifier = Modifier.testTag("voicechat.create.error")) }
                    Button(
                        onClick = {
                            busy = true; failure = null
                            scope.launch {
                                try {
                                    val options = try { repo.voiceOptions() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { null }
                                    if (options == null) failure = unreachable
                                    else if (!options.enabled) failure = off
                                    else onCreated(repo.createVoiceChat())
                                } catch (e: kotlinx.coroutines.CancellationException) { throw e }
                                catch (e: Exception) { failure = e.message }
                                finally { busy = false }
                            }
                        },
                        enabled = online && !busy,
                        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("voicechat.create"),
                    ) { Text(stringResource(if (busy) R.string.image_working else R.string.voicechat_create)) }
                }
                videoChat && !online -> NCard {
                    Text(stringResource(R.string.chat_video_offline), color = p.warning)
                }
                !online -> androidx.compose.runtime.key(active.id) { OfflineNewChat(repo, active.name, phonePick, c.workspaces, shared, onQueued, ::ownsDraft) { model ->
                    defaults?.effort(active.id, model)
                } }
                else -> NewChatComposer(
                    onBox = { composerBox[0] = it },
                    kind = kind,
                    create = createRows,
                    openAttach = attachPending,
                    onAttachOpened = { attachPending = false },
                    repo = repo,
                    computer = active.name,
                    shared = shared,
                    blocked = if (pick == null) stringResource(R.string.chats_pick_model) else null,
                    warning = if (phonePickMissing && !touched) stringResource(R.string.chats_default_missing, active.name, phonePick?.modelId.toString()) else null,
                    modelName = pick?.let { pk -> groups.firstOrNull { it.provider.id == pk.providerId }?.models?.firstOrNull { it.id == pk.modelId }?.name ?: pk.modelId },
                    onOpenModels = { modelsOpen = true },
                    modelsOpen = modelsOpen,
                    effortLevels = modelEffort?.levels.orEmpty(),
                    effort = effort,
                    workspaces = c.workspaces,
                    workspaceId = workspaceId,
                    onWorkspace = { workspaceId = it },
                    mode = mode ?: c.pcSettings.effectiveMode,
                    onMode = { modeOpen = true },
                    modeOpen = modeOpen,
                    onStart = start,
                    onTalkNow = if (kind == com.nekko.protocol.NewChatKind.AGENT) startTalk else null,
                    greetingFirstName = greetingFirstName,
                    skills = if (canUseReusable) runnable else emptyList(),
                    prompts = if (canUseReusable) c.pcSettings.prompts else emptyList(),
                    reusableAvailable = ::canPickReusable,
                    onSkillPicked = {
                        // A chosen host skill must not follow Automatic to a different computer.
                        autoOn = false
                        autoPick = null
                    },
                    providerName = pick?.let { pk -> c.providers.firstOrNull { it.id == pk.providerId }?.let(ProviderAccounts::shortName) },
                    device = if (autoShown) stringResource(R.string.chats_auto) else active.name,
                    deviceIcon = if (autoShown) null else active.icon,
                    deviceMenu = { close ->
                        if (autoOffered) DeviceItem(stringResource(R.string.chats_auto), null, autoShown) {
                            close()
                            autoOn = true
                            autoPick = null
                            autoRun++
                        }
                        c.computers.forEach { pc ->
                            // Every paired computer stays connected: each says whether it can take the chat now.
                            val label = if (pc.id == c.activeId || c.peers.isEmpty()) pc.name
                            else stringResource(R.string.chats_run_on_state, pc.name, stringResource(stateName(c.connOf(pc.id))))
                            DeviceItem(label, pc.icon, !autoShown && pc.id == c.activeId, Modifier.testTag("newChat.runOn.${pc.id}")) { close(); runOn(pc.id) }
                        }
                        onThisPhone?.let { phone ->
                            DeviceItem(stringResource(R.string.chats_this_phone), null, false, Modifier.testTag("newChat.runOn.phone"), detail = stringResource(R.string.newchat_this_phone_detail), vector = Icons.Outlined.PhoneAndroid) { close(); phone() }
                        }
                    },
                    modelId = pick?.modelId,
                    catalogWindow = pick?.let { pk -> c.models[pk.providerId]?.firstOrNull { it.id == pk.modelId }?.contextLength },
                    limitLine = limitLineContent,
                    morph = morph,
                )
            }
            error?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = p.danger, modifier = Modifier.padding(top = 8.dp)) }
            if (autoShown) {
                val name = active?.name.orEmpty()
                val made = autoPick
                val line = when {
                    autoFinding -> stringResource(R.string.chats_auto_finding)
                    made == null -> stringResource(R.string.chats_auto_note)
                    made.reason == MachinePick.Reason.FREE -> {
                        val busyName = made.skipped.firstOrNull()?.let { id -> c.computers.firstOrNull { it.id == id }?.name }
                        if (busyName != null) stringResource(R.string.chats_auto_free_busy, name, busyName)
                        else stringResource(R.string.chats_auto_free, name)
                    }
                    made.reason == MachinePick.Reason.ALL_BUSY -> stringResource(R.string.chats_auto_all_busy, name)
                    else -> stringResource(R.string.chats_auto_none, name)
                }
                Text(line, style = MaterialTheme.typography.bodySmall, color = p.inkSoft, modifier = Modifier.padding(start = 4.dp, top = 6.dp).testTag("newChat.auto"))
            }
    }
    if (morph != null) {
        AnchoredNewChat(
            morph = morph,
            onBack = onBack,
            normal = active != null && online && !formKind,
            notes = {
                if (shared != null) SharedTextCard(shared, onEditShared)
                Column(Modifier.padding(horizontal = 16.dp)) {
                    notesContent()
                    if (active != null && online && !formKind) limitLineContent()
                }
            },
            area = composerArea,
        )
        return
    }
    Scaffold(
        containerColor = p.paper,
        topBar = {
            TopAppBar(
                title = { if (!minimize) Text(stringResource(R.string.chats_new_chat)) },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = p.paper),
                navigationIcon = {
                    if (minimize) {
                        IconButton(onClick = onBack, modifier = Modifier.testTag("newChat.minimize")) {
                            Icon(Icons.Filled.KeyboardArrowDown, contentDescription = stringResource(R.string.agents_minimize))
                        }
                    } else IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.chats_back)) }
                },
            )
        },
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding).consumeWindowInsets(padding).imePadding()) {
            Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState())) {
                if (shared != null) SharedTextCard(shared, onEditShared)
                SectionHeader(if (active != null) stringResource(R.string.chats_on_computer, active.name) else stringResource(R.string.chats_on_your_computer))
                Column(Modifier.padding(horizontal = 16.dp)) {
                    notesContent()
                    if (active != null && online && !formKind) {
                        val drafts by repo.drafts.drafts.collectAsStateWithLifecycle()
                        com.nekko.android.ui.chat.NewChatGreeting(paused = !drafts[DraftStore.NEW_CHAT]?.text.isNullOrEmpty(), firstName = greetingFirstName)
                    }
                }
            }
            if (active != null && online && !formKind) com.nekko.android.ui.chat.FloatingKeyboardDismiss()
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 4.dp)) {
                composerArea()
            }
        }
    }
}

/**
 * New chat opened from the Agents bar (ComposerMorph): the page's own ground fades in, the notes fill the empty space
 * at the top, and the one panel sits at the bottom, on the keyboard, growing from the slim bar. The ⌄ is the way
 * back for anyone not swiping.
 */
@Composable
private fun AnchoredNewChat(
    morph: com.nekko.android.ui.chat.ComposerMorph,
    onBack: () -> Unit,
    normal: Boolean,
    notes: @Composable ColumnScope.() -> Unit,
    area: @Composable ColumnScope.() -> Unit,
) {
    val p = Nekko.palette
    fun p01() = com.nekko.android.ui.chat.clamp01(morph.frame.p)
    Box(Modifier.fillMaxSize()) {
        com.nekko.android.ui.chat.NewChatBackdrop(Modifier.fillMaxSize().graphicsLayer { alpha = p01() })
        BoxWithConstraints(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding()) {
            // Give the composer the bottom edge first. Notes can scroll in the space left above the perch.
            val scrollComposer = !normal || maxHeight < 152.dp
            Column(Modifier.fillMaxSize()) {
                Column(
                    Modifier.weight(1f).fillMaxWidth().padding(top = 56.dp, bottom = if (normal) 64.dp else 0.dp)
                        .verticalScroll(rememberScrollState())
                        .graphicsLayer { alpha = com.nekko.android.ui.chat.clamp01((morph.frame.p - .6f) * 2.5f) },
                ) { notes() }
                Column(
                    Modifier.fillMaxWidth()
                        .then(if (scrollComposer) Modifier.verticalScroll(rememberScrollState()) else Modifier)
                        .padding(horizontal = 16.dp, vertical = 4.dp),
                ) { area() }
            }
        }
        IconButton(
            onClick = onBack,
            modifier = Modifier.statusBarsPadding().padding(start = 4.dp).size(56.dp).graphicsLayer { alpha = com.nekko.android.ui.chat.clamp01((morph.frame.p - .5f) * 2.5f) }
                .testTag("newChat.minimize"),
        ) {
            Icon(Icons.Filled.KeyboardArrowDown, contentDescription = stringResource(R.string.agents_minimize), tint = p.ink)
        }
    }
}

/** The shared text, editable before the chat starts. Nothing is sent from here. */
@Composable
private fun SharedTextCard(text: String, onEdit: (String) -> Unit) {
    val p = Nekko.palette
    SectionHeader(stringResource(R.string.chats_shared_with))
    Column(Modifier.padding(horizontal = 16.dp)) {
        NCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Row(Modifier.weight(1f)) { Label(Icons.AutoMirrored.Outlined.Notes, stringResource(R.string.chats_shared_note)) }
                IconButton(onClick = { onEdit("") }) {
                    Icon(Icons.Outlined.Close, contentDescription = stringResource(R.string.chats_remove_shared), tint = p.inkFaint)
                }
            }
            OutlinedTextField(
                value = text,
                onValueChange = onEdit,
                minLines = 2,
                maxLines = 8,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

@Composable
private fun Label(icon: androidx.compose.ui.graphics.vector.ImageVector, text: String) {
    val p = Nekko.palette
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Icon(icon, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(18.dp))
        Text(text, style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
    }
}

@Composable
private fun Chip(label: String, selected: Boolean, icon: String? = null, onClick: () -> Unit) {
    val p = Nekko.palette
    // Quiet choices (#2417, the iPhone's #2416): no outline and no solid fill; the chosen one is
    // tinted and named in the accent, with a check. The touch target stays at least 48 dp.
    FilterChip(
        selected = selected,
        onClick = onClick,
        label = { Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelLarge, fontWeight = androidx.compose.ui.text.font.FontWeight.Medium) },
        leadingIcon = computerIconRes(icon)?.let { { ComputerIcon(icon) } }
            ?: if (selected) ({ Icon(Icons.Outlined.Check, contentDescription = null, modifier = Modifier.size(16.dp)) }) else null,
        border = null,
        colors = FilterChipDefaults.filterChipColors(
            containerColor = androidx.compose.ui.graphics.Color.Transparent,
            labelColor = p.ink,
            selectedContainerColor = p.accentSoft,
            selectedLabelColor = p.accent,
            selectedLeadingIconColor = p.accent,
        ),
        modifier = Modifier.heightIn(min = 48.dp),
    )
}

/**
 * Every enabled provider's models on the computer in one list, grouped by
 * provider like the desktop picker, the computer's starred models first.
 */
@Composable
internal fun ModelList(
    groups: List<ModelGroup>,
    favorites: List<String>,
    query: String,
    onQuery: (String) -> Unit,
    selected: ModelPick?,
    onPick: (ModelPick) -> Unit,
    onRetry: () -> Unit,
    /** A provider's limits on the computer (`limits:get`), shown under its name (#2950); null asks nothing. */
    loadLimits: (suspend (String) -> ProviderLimits?)? = null,
) {
    val p = Nekko.palette
    var limits by remember { mutableStateOf<Map<String, ProviderLimits>>(emptyMap()) }
    val providerIds = groups.map { it.provider.id }
    LaunchedEffect(providerIds, loadLimits) {
        val load = loadLimits ?: return@LaunchedEffect
        limits = kotlinx.coroutines.coroutineScope {
            providerIds.map { id -> async { id to try { load(id) } catch (e: CancellationException) { throw e } catch (_: Exception) { null } } }
                .awaitAll().mapNotNull { (id, l) -> l?.let { id to it } }.toMap()
        }
    }
    if (groups.isEmpty()) {
        Text(
            stringResource(R.string.chats_no_providers),
            style = MaterialTheme.typography.bodyMedium,
            color = p.inkFaint,
        )
        return
    }
    // Opens on All every time, as on the desktop and the iPhone.
    var scope by rememberSaveable { mutableStateOf(ModelScope.ALL) }
    ModelScopeTabs(scope) { scope = it }
    val total = groups.sumOf { it.models?.size ?: 0 }
    if (total > 8 || query.isNotEmpty()) {
        OutlinedTextField(
            value = query,
            onValueChange = onQuery,
            singleLine = true,
            placeholder = { Text(stringResource(R.string.chats_search_models)) },
            leadingIcon = { Icon(Icons.Outlined.Search, contentDescription = null) },
            modifier = Modifier.fillMaxWidth(),
        )
    }
    val inScope = scope.groups(groups)
    val shown = ModelChoice.filter(inScope, query)
    val starred = if (query.isBlank()) ModelChoice.starred(inScope, favorites) else emptyList()
    // Which Claude account the slider shows, once the user taps one.
    var viewing by rememberSaveable { mutableStateOf<String?>(null) }
    Column(Modifier.heightIn(max = 360.dp).verticalScroll(rememberScrollState())) {
        if (inScope.isEmpty()) {
            Text(
                stringResource(if (scope == ModelScope.LOCAL) R.string.chats_scope_no_local else R.string.chats_scope_no_cloud),
                style = MaterialTheme.typography.bodyMedium,
                color = p.inkFaint,
                modifier = Modifier.padding(vertical = 8.dp).testTag("modelPicker.emptyScope"),
            )
        }
        if (starred.isNotEmpty()) {
            GroupTitle(stringResource(R.string.chats_starred))
            starred.forEach { (pr, m) ->
                val k = ModelPick(pr.id, m.id)
                ModelRow(m, detail = ProviderAccounts.shortName(pr), meta = modelMeta(pr, m), selected = k == selected, plan = planWords(pr, limits[pr.id], m.id)) { onPick(k) }
            }
        }
        ModelSections.of(shown, viewing, selected, searching = query.isNotBlank()).forEach { section ->
            when (section) {
                is ModelSection.Provider -> {
                    ProviderGroupTitle(section.group.provider)
                    ProviderLimitLines(limits[section.group.provider.id], section.group.provider.id)
                    GroupModels(section.group, selected, onPick, onRetry, searching = query.isNotBlank(), limits = limits[section.group.provider.id])
                }
                is ModelSection.Accounts -> {
                    GroupTitle(stringResource(R.string.chats_account_family_claude))
                    AccountSlider(section, onTap = { g ->
                        viewing = g.provider.id
                        ModelSections.switchTo(section, g, selected)?.let(onPick)
                    })
                    ProviderLimitLines(limits[section.shown.provider.id], section.shown.provider.id)
                    GroupModels(section.shown, selected, onPick, onRetry, searching = query.isNotBlank(), limits = limits[section.shown.provider.id])
                }
            }
        }
        if (shown.isEmpty() && inScope.isNotEmpty()) {
            Text(stringResource(R.string.chats_no_models_match, query.trim()), style = MaterialTheme.typography.bodyMedium, color = p.inkFaint)
        }
    }
}

/** One provider's models, or why there are none yet. */
@Composable
private fun GroupModels(
    g: ModelGroup,
    selected: ModelPick?,
    onPick: (ModelPick) -> Unit,
    onRetry: () -> Unit,
    searching: Boolean = false,
    /** The provider's limits, for what its Claude plan says beside each model (#2465). */
    limits: ProviderLimits? = null,
) {
    val p = Nekko.palette
    val list = g.models
    when {
        g.error != null -> Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                stringResource(R.string.chats_list_models_failed, g.error.orEmpty()),
                style = MaterialTheme.typography.bodySmall,
                color = p.danger,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = onRetry) { Text(stringResource(R.string.chats_retry)) }
        }
        list == null -> Row(
            Modifier.padding(vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            CircularProgressIndicator(color = p.accent, strokeWidth = 2.dp, modifier = Modifier.size(16.dp))
            Text(stringResource(R.string.chats_asking), style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
        }
        list.isEmpty() -> Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                stringResource(R.string.chats_no_models),
                style = MaterialTheme.typography.bodySmall,
                color = p.inkFaint,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = onRetry) { Text(stringResource(R.string.chats_retry)) }
        }
        // A search lists every id, unfolded; otherwise dated snapshots fold under the model they pin (#2950).
        searching -> list.forEach { m ->
            val k = ModelPick(g.provider.id, m.id)
            ModelRow(m, detail = null, meta = modelMeta(g.provider, m), selected = k == selected, plan = planWords(g.provider, limits, m.id)) { onPick(k) }
        }
        else -> {
            val byId = list.associateBy { it.id }
            ModelSnapshots.fold(list.map { it.id }).forEach { fold ->
                val main = byId.getValue(fold.main)
                val k = ModelPick(g.provider.id, main.id)
                ModelRow(main, detail = null, meta = modelMeta(g.provider, main), selected = k == selected, plan = planWords(g.provider, limits, main.id)) { onPick(k) }
                if (fold.dated.isNotEmpty()) {
                    // A chosen snapshot keeps its fold open so its tick shows.
                    var open by rememberSaveable(g.provider.id, fold.main) { mutableStateOf(selected?.providerId == g.provider.id && selected.modelId in fold.dated) }
                    val label = if (open) stringResource(R.string.model_dated_hide)
                    else if (fold.dated.size == 1) stringResource(R.string.model_dated_one)
                    else stringResource(R.string.model_dated_many, fold.dated.size)
                    TextButton(
                        onClick = { open = !open },
                        modifier = Modifier.padding(start = 8.dp).heightIn(min = 48.dp).testTag("modelPicker.dated.${fold.main}"),
                    ) { Text(label, style = MaterialTheme.typography.bodySmall, color = p.inkSoft) }
                    if (open) fold.dated.forEach { id ->
                        val m = byId.getValue(id)
                        val dk = ModelPick(g.provider.id, id)
                        Box(Modifier.padding(start = 16.dp)) {
                            ModelRow(m, detail = null, meta = modelMeta(g.provider, m), selected = dk == selected, plan = planWords(g.provider, limits, m.id)) { onPick(dk) }
                        }
                    }
                }
            }
        }
    }
}

/**
 * The desktop's account slider: one tab per Claude login ("Personal · Max",
 * "Acme Inc · Team"), and under it the email and which account the one on
 * show is. Tapping a tab shows that account's models; when the pick is on
 * another of these accounts it also moves to the same model there.
 */
@Composable
private fun AccountSlider(section: ModelSection.Accounts, onTap: (ModelGroup) -> Unit) {
    val words = accountWords()
    val labels = ProviderAccounts.tabLabels(section.groups.map { it.provider }, words)
    val switcher = stringResource(R.string.chats_account_switcher)
    SingleChoiceSegmentedButtonRow(
        Modifier.fillMaxWidth().padding(top = 4.dp).semantics { contentDescription = switcher }.testTag("modelPicker.accounts"),
    ) {
        section.groups.forEachIndexed { i, g ->
            SegmentedButton(
                selected = g.provider.id == section.shown.provider.id,
                onClick = { onTap(g) },
                shape = SegmentedButtonDefaults.itemShape(i, section.groups.size),
                modifier = Modifier.testTag("modelPicker.accounts.${g.provider.id}"),
            ) {
                Text(labels.getValue(g.provider.id), maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
    ProviderAccounts.whoLine(section.shown.provider, words)?.let { who ->
        Text(
            who,
            style = MaterialTheme.typography.bodySmall,
            color = Nekko.palette.inkFaint,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(start = 8.dp, top = 4.dp, bottom = 2.dp).testTag("modelPicker.account.${section.shown.provider.id}"),
        )
    }
}

/**
 * All, Cloud and Local over the model list, after the desktop picker's Model source
 * group. Every tab stays on offer; an empty one says so in the list.
 */
@Composable
internal fun ModelScopeTabs(scope: ModelScope, onScope: (ModelScope) -> Unit) {
    val source = stringResource(R.string.chats_model_source)
    val tabs = ModelScope.entries
    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().semantics { contentDescription = source }.testTag("modelPicker.scope")) {
        tabs.forEachIndexed { i, s ->
            SegmentedButton(
                selected = s == scope,
                onClick = { onScope(s) },
                shape = SegmentedButtonDefaults.itemShape(i, tabs.size),
                modifier = Modifier.testTag("modelPicker.scope.${s.name.lowercase()}"),
            ) {
                Text(
                    stringResource(
                        when (s) {
                            ModelScope.ALL -> R.string.chats_scope_all
                            ModelScope.CLOUD -> R.string.chats_scope_cloud
                            ModelScope.LOCAL -> R.string.chats_scope_local
                        },
                    ),
                    maxLines = 1,
                )
            }
        }
    }
}

/** The caption words for [ProviderAccounts], in the phone's language. */
@Composable
internal fun accountWords(): ProviderAccounts.Words = ProviderAccounts.Words(
    signedOut = stringResource(R.string.chats_account_signed_out),
    personalPlan = stringResource(R.string.chats_account_personal_plan),
    organization = stringResource(R.string.chats_account_organization),
)

/**
 * A provider's group in a model list: its title ("Personal · Max" for a Claude
 * plan login) and, for a Claude login, the email and which account it is under it.
 */
@Composable
internal fun ProviderGroupTitle(provider: PublicProvider) {
    val caption = ProviderAccounts.caption(provider, accountWords())
    GroupTitle(ProviderAccounts.title(provider))
    if (caption != null) {
        Text(
            caption,
            style = MaterialTheme.typography.bodySmall,
            color = Nekko.palette.inkFaint,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(start = 8.dp, bottom = 2.dp).testTag("modelPicker.account.${provider.id}"),
        )
    }
}

@Composable
private fun GroupTitle(text: String) {
    Text(
        text,
        style = MaterialTheme.typography.labelMedium,
        color = Nekko.palette.inkFaint,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.padding(top = 10.dp, bottom = 2.dp, start = 8.dp),
    )
}

/** Keeps the pick across rotation and theme changes. */
private val ModelPickSaver = listSaver<ModelPick?, String>(
    save = { if (it == null) emptyList() else listOf(it.providerId, it.modelId) },
    restore = { if (it.size == 2) ModelPick(it[0], it[1]) else null },
)

/** Each window as the same quiet line as New chat's, under the provider's name (#2950). */
@Composable
private fun ProviderLimitLines(limits: ProviderLimits?, providerId: String) {
    val windows = limits?.windows.orEmpty()
    if (windows.isEmpty()) return
    Column(Modifier.padding(start = 8.dp, bottom = 2.dp).testTag("modelPicker.limits.$providerId")) {
        windows.forEach { com.nekko.android.ui.chat.LimitLineView(LimitLine(it)) }
    }
}

/** What the row says on its right: a local model's parameters and size, a cloud model's context (#2950). */
@Composable
private fun modelMeta(provider: PublicProvider, m: ModelInfo): String? {
    val res = LocalResources.current
    return ModelMeta.line(
        local = LocalProviders.isLocal(provider.kind),
        parameters = m.parameters,
        sizeBytes = m.sizeBytes,
        contextLength = m.contextLength,
        context = { res.getString(R.string.model_context, it) },
    )
}

@Composable
private fun ModelRow(m: ModelInfo, detail: String?, meta: String? = null, selected: Boolean, plan: PlanWords = PlanWords(), onClick: () -> Unit) {
    val p = Nekko.palette
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(8.dp))
            .background(if (selected) p.accentSoft else androidx.compose.ui.graphics.Color.Transparent)
            // A model behind a spent window, or one Claude Code refused for want of usage credits, cannot be picked (#2465).
            .clickable(enabled = !plan.blocked, role = Role.RadioButton, onClick = onClick)
            .heightIn(min = 48.dp)
            .padding(horizontal = 8.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Column(Modifier.weight(1f)) {
            Text(m.name, style = MaterialTheme.typography.bodyMedium, color = if (plan.blocked) p.inkFaint else p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
            detail?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.inkFaint, maxLines = 1, overflow = TextOverflow.Ellipsis) }
            // The desktop shows this on hover; a phone has none, so it sits under the name.
            plan.detail?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.inkSoft, modifier = Modifier.testTag("modelPicker.planDetail.${m.id}")) }
        }
        when {
            plan.blocked && plan.note != null -> Text(plan.note, style = MaterialTheme.typography.bodySmall, color = p.danger, maxLines = 1, modifier = Modifier.testTag("modelPicker.blocked.${m.id}"))
            // In place of the context, as the desktop puts it in place of the price.
            plan.note != null -> Text(plan.note, style = MaterialTheme.typography.bodySmall, color = p.inkSoft, maxLines = 1, modifier = Modifier.testTag("modelPicker.planNote.${m.id}"))
            else -> meta?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.inkFaint, maxLines = 1) }
        }
        if (m.loaded) Pill(stringResource(R.string.chats_loaded), Tone.SUCCESS)
        if (selected) Icon(Icons.Outlined.Check, contentDescription = stringResource(R.string.chats_selected), tint = p.accent, modifier = Modifier.size(18.dp))
    }
}

/**
 * New chat while the computer is out of reach (offline mode): the first message,
 * the folder and the phone's default model for this computer go to the outbox,
 * and the chat is created there and the message sent when the computer is back
 * (*Start when online*). What is typed is kept as New chat's draft; a chat the
 * computer turned down comes back here with the reason.
 */
@Composable
private fun OfflineNewChat(
    repo: ComputersRepository,
    computer: String,
    phonePick: ModelPick?,
    workspaces: List<WorkspaceFolder>,
    shared: String?,
    onQueued: () -> Unit,
    ownsDraft: () -> Boolean,
    rememberedEffort: (String) -> Effort?,
) {
    val p = Nekko.palette
    val hapticView = androidx.compose.ui.platform.LocalView.current
    val saved = remember { repo.drafts.draft(DraftStore.NEW_CHAT) }
    var text by rememberSaveable { mutableStateOf(saved.text.ifEmpty { shared.orEmpty() }) }
    var workspaceId by rememberSaveable { mutableStateOf(saved.workspaceId) }
    // The model can't be listed offline: the one this chat came back with, else the phone's default for this computer.
    val pick = saved.providerId?.let { pid -> saved.modelId?.let { ModelPick(pid, it) } } ?: phonePick
    var skill by remember { mutableStateOf(saved.skill) }
    LaunchedEffect(text, skill, workspaceId) {
        if (ownsDraft()) repo.drafts.set(DraftStore.NEW_CHAT, repo.drafts.draft(DraftStore.NEW_CHAT).copy(text = text, skill = skill, workspaceId = workspaceId))
    }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    NCard {
        saved.refusal?.let { Text(stringResource(R.string.chats_not_started, it), style = MaterialTheme.typography.bodySmall, color = p.danger) }
        if (pick == null) {
            Text(
                stringResource(R.string.chats_offline_no_model, computer),
                style = MaterialTheme.typography.bodySmall,
                color = p.warning,
            )
        } else {
            Label(Icons.Outlined.Memory, stringResource(R.string.chats_model_named, pick.modelId))
        }
        if (workspaces.isNotEmpty()) {
            Label(Icons.Outlined.Folder, stringResource(R.string.chats_folder))
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Chip(stringResource(R.string.chats_folder_none), workspaceId == null) { workspaceId = null }
                workspaces.forEach { w -> Chip(w.name, w.id == workspaceId) { workspaceId = w.id } }
            }
        }
        skill?.let { com.nekko.android.ui.chat.SkillChip("/${it.name}", Icons.Filled.Extension, stringResource(R.string.chat_remove_skill, it.name)) { skill = null } }
        OutlinedTextField(
            value = text,
            onValueChange = { text = it },
            label = { Text(stringResource(R.string.chats_first_message)) },
            minLines = 3,
            modifier = Modifier.fillMaxWidth().focusRequester(focus).testTag("newChat.firstMessage"),
        )
        Button(
            onClick = {
                val chosen = pick ?: return@Button
                if (!ownsDraft()) return@Button
                val level = Effort.parse(saved.effort) ?: rememberedEffort(chosen.modelId)
                repo.outbox.add(null, text.trim(), skill, images = saved.images, newChat = NewChatSpec(chosen.providerId, chosen.modelId, workspaceId,
                    effort = level?.wire))
                repo.drafts.clear(DraftStore.NEW_CHAT)
                hapticView.performHapticFeedback(android.view.HapticFeedbackConstants.KEYBOARD_TAP)
                onQueued()
            },
            enabled = pick != null && (text.isNotBlank() || skill != null || saved.images.isNotEmpty()),
            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("newChat.startWhenOnline"),
        ) { Text(stringResource(R.string.chats_start_when_online)) }
    }
}


/**
 * New chat as the chat's own message box (#2459, the iPhone's clean start): the first prompt is
 * typed here, with photos from **+**; the folder and Simple's asks-first after **+**, Start where
 * Send is; the model and effort in the box's bottom row. Start makes the chat and sends the prompt.
 */
@Composable
private fun NewChatComposer(
    /** The message box's bounds in the window, for the first message's way to the top. */
    onBox: (androidx.compose.ui.geometry.Rect) -> Unit,
    openAttach: Boolean,
    onAttachOpened: () -> Unit,
    kind: com.nekko.protocol.NewChatKind,
    create: com.nekko.android.ui.chat.CreateRows,
    repo: ComputersRepository,
    computer: String,
    shared: String?,
    blocked: String?,
    warning: String?,
    modelName: String?,
    onOpenModels: () -> Unit,
    modelsOpen: Boolean,
    effortLevels: List<Effort>,
    effort: Effort?,
    workspaces: List<WorkspaceFolder>,
    workspaceId: String?,
    onWorkspace: (String?) -> Unit,
    mode: PcSettings.ChatMode,
    onMode: () -> Unit,
    modeOpen: Boolean,
    onStart: suspend (String, SkillSummary?, List<String>) -> Unit,
    /** A double tap on the mic: make the chat with the chosen model, folder and mode and start Talk in it. */
    onTalkNow: (suspend () -> Unit)? = null,
    greetingFirstName: String?,
    skills: List<SkillSummary>,
    prompts: List<SavedPrompt>,
    reusableAvailable: () -> Boolean,
    onSkillPicked: () -> Unit,
    /** The chosen model's provider, after its name while the line has room. */
    providerName: String?,
    /** Where the chat runs: the computer, or Automatic. */
    device: String,
    deviceIcon: String?,
    /** Run on's choices, in the device half's menu; each closes it with the lambda it gets. */
    deviceMenu: @Composable (close: () -> Unit) -> Unit,
    /** The chosen model, and its window from the computer's model list when the provider gives one. */
    modelId: String?,
    catalogWindow: Long?,
    /** The chosen provider's limit line, under the box on a pushed page. */
    limitLine: @Composable () -> Unit,
    /** Hosted over Agents: the box is the slim bar grown in place, with Nekko behind its edge. */
    morph: com.nekko.android.ui.chat.ComposerMorph? = null,
) = androidx.compose.runtime.key(repo.drafts.computerId, kind) {
    val p = Nekko.palette
    val simple = LocalSimple.current
    val context = androidx.compose.ui.platform.LocalContext.current
    val resources = LocalResources.current
    val lock = com.nekko.android.lock.LocalAppLock.current
    val scope = rememberCoroutineScope()
    // Photos stay on the phone until Start, as in a chat.
    val saved = remember { repo.drafts.draft(DraftStore.NEW_CHAT) }
    val photos = remember { com.nekko.android.chat.PhotoTray<androidx.compose.ui.graphics.ImageBitmap>().apply {
        seed(saved.images.mapNotNull { url -> com.nekko.android.chat.ImageAttachments.preview(url)?.let { url to it } })
    } }
    val photoState by photos.state.collectAsStateWithLifecycle()
    // Picked or pasted photos: read and shrunk here, kept on the phone until Start.
    fun addPhotos(uris: List<android.net.Uri>) {
        val n = photos.begin(uris.size)
        uris.take(n).forEach { uri ->
            scope.launch {
                try {
                    val (url, preview) = com.nekko.android.chat.ImageAttachments.encode(context.contentResolver, uri)
                    photos.added(url, preview)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    photos.failed(resources.getString(R.string.chats_photo_unreadable))
                }
            }
        }
    }
    val pick = androidx.activity.compose.rememberLauncherForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia(com.nekko.android.chat.PhotoTray.MAX_PHOTOS),
    ) { uris ->
        lock?.returned()
        addPhotos(uris)
    }
    // The mic, as in a chat (Settings → Dictation): the words are typed into the box.
    val prefs = com.nekko.android.ui.security.LocalPhonePrefs.current
    val dictationOn = prefs?.flow(com.nekko.android.voice.Dictation.ENABLED)?.collectAsStateWithLifecycle()?.value == true
    val dictation = remember(prefs) {
        prefs?.let { pr ->
            com.nekko.android.voice.DictationController(
                scope = scope,
                caller = repo.caller,
                hardware = com.nekko.android.voice.AndroidMic(context),
                settings = { pr.get(com.nekko.android.voice.Dictation.ENGINE) to pr.get(com.nekko.android.voice.Dictation.LANGUAGE) },
                computer = {
                    val st = repo.state.value
                    com.nekko.android.voice.DictationController.computerVoice(repo.caller, st.conn == RelayState.ONLINE, st.pcSettings.voiceEnabled)
                },
                computerName = { repo.state.value.active?.name ?: computer },
                vocabulary = { com.nekko.android.voice.VoiceVocabulary.of(repo, pr).snapshot() },
            )
        }
    }
    DisposableEffect(dictation) { onDispose { dictation?.cancel() } }
    val mic = rememberMic(dictation.takeIf { dictationOn }, repo.state) { repo.state.value.conn == RelayState.ONLINE }
    val talkScope = androidx.compose.runtime.rememberCoroutineScope()
    var talkError by remember { mutableStateOf<String?>(null) }
    val attach = com.nekko.android.ui.chat.AttachUi(
        state = photoState,
        onPickFiles = {
            lock?.expectReturn()
            pick.launch(androidx.activity.result.PickVisualMediaRequest(androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia.ImageOnly))
        },
        onTakePhoto = null,
        onRemove = photos::remove,
        take = photos::take,
        restore = photos::restore,
        clearError = photos::clearError,
        onPasteImages = ::addPhotos,
    )
    // The ring before the chat exists: what a chat starts with (the computer's base system prompt and
    // core memory) plus the draft, against the chosen model's window.
    var draft by remember { mutableStateOf(shared ?: saved.text) }
    var draftSkill by remember { mutableStateOf(saved.skill.takeIf { kind == com.nekko.protocol.NewChatKind.AGENT }) }
    val owner = remember { repo.drafts.computerId }
    LaunchedEffect(draft, draftSkill, photoState.photos, workspaceId) {
        if (repo.drafts.computerId == owner) repo.drafts.set(DraftStore.NEW_CHAT, repo.drafts.draft(DraftStore.NEW_CHAT).copy(
            text = draft, skill = draftSkill, images = photoState.photos.map { it.dataUrl }, workspaceId = workspaceId,
        ))
    }
    var base by remember { mutableStateOf<com.nekko.protocol.ContextUsage?>(null) }
    LaunchedEffect(Unit) {
        base = try {
            // shortcut: `context:preview` takes a chat id, and for one the computer doesn't hold it counts a chat
            // with no folder and no model yet; upgrade when it takes a new chat's folder and model.
            com.nekko.protocol.ContextUsage.from(repo.caller.call(com.nekko.protocol.Channels.CONTEXT_PREVIEW, kotlinx.serialization.json.JsonPrimitive(NEW_CHAT_PREVIEW_ID)))
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null // An older computer: the ring stays empty.
        }
    }
    val gauge = base?.let { b ->
        com.nekko.protocol.ContextGauge.of(
            b.copy(contextWindow = catalogWindow ?: com.nekko.protocol.ChatCard.guessContextWindow(modelId)),
            catalogWindow = catalogWindow,
            draftTokens = com.nekko.protocol.ContextGauge.draftTokens(draft),
        )
    }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        focus.requestFocus()
        if (openAttach) {
            onAttachOpened()
            attach.onPickFiles()
        }
    }
    Column(Modifier.testTag("newChat.composer")) {
        (talkError ?: warning)?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.warning, modifier = Modifier.padding(bottom = 6.dp)) }
        com.nekko.android.ui.chat.Composer(
            clean = true,
            entryFocus = focus,
            create = create,
            placeholder = if (kind == com.nekko.protocol.NewChatKind.VIDEO) stringResource(R.string.chat_story_prompt) else stringResource(R.string.agents_ask_anything),
            topLine = false,
            running = false,
            blocked = blocked,
            queued = emptyList(),
            onSend = onStart,
            onStop = {},
            initialText = shared ?: saved.text,
            attach = attach,
            mic = mic,
            onVoiceConversation = mic?.onTalk?.let { gateTalk ->
                onTalkNow?.let { go ->
                    { gateTalk { talkScope.launch { try { go() } catch (e: CancellationException) { throw e } catch (e: Exception) { talkError = e.message } } } }
                }
            },
            initialSkill = draftSkill,
            skills = skills,
            prompts = prompts,
            reusableAvailable = reusableAvailable,
            onSkillPicked = onSkillPicked,
            onDraftChange = { text, skill -> draft = text; draftSkill = skill },
            modifier = Modifier.onGloballyPositioned { onBox(it.boundsInWindow()) },
            morph = morph,
            perch = if (morph != null) ({ com.nekko.android.ui.chat.NewChatGreeting(paused = draft.isNotEmpty() || draftSkill != null || photoState.photos.isNotEmpty(), showsCat = false, firstName = greetingFirstName) }) else null,
            // The model leads the action row, as on the iPhone; where it runs, what it may do and the folder follow below.
            leading = { compact ->
                NewChatModelControls(
                    compact, simple.shown("model") || modelName == null, modelName, providerName, onOpenModels,
                    effort = if (effortLevels.isNotEmpty() && simple.shown("effort")) {
                        effort?.let { effortLabel(it) } ?: stringResource(R.string.chats_computer_default)
                    } else null,
                    effortLevel = effortLevels.indexOf(effort).takeIf { it >= 0 },
                    effortCount = effortLevels.size,
                    modelsOpen = modelsOpen,
                )
            },
            footer = {
                androidx.compose.material3.HorizontalDivider(Modifier.testTag("composer.rowSeparator"), thickness = with(androidx.compose.ui.platform.LocalDensity.current) { 1.toDp() }, color = p.line)
                BoxWithConstraints(Modifier.fillMaxWidth()) {
                    val compact = maxWidth < 320.dp * androidx.compose.ui.platform.LocalDensity.current.fontScale.coerceAtLeast(1f)
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        // A long computer or folder name must not push the permission control out of view.
                        if (simple.shown("asks")) {
                            com.nekko.android.ui.chat.ComposerAsksChip(mode, enabled = true, onClick = onMode, compact = compact, open = modeOpen)
                        }
                        Row(Modifier.weight(1f).horizontalScroll(rememberScrollState()),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            DestinationButton(device, deviceIcon, Modifier.widthIn(max = 148.dp), deviceMenu)
                            if (workspaces.isNotEmpty()) NewChatFolderChip(workspaces, workspaceId, onWorkspace, compact = true)
                        }
                        if (simple.shown("context")) {
                            com.nekko.android.ui.chat.ContextRing(
                                gauge, ringOnly = compact || !simple.expert,
                                note = if (workspaceId != null) stringResource(R.string.context_new_chat_folder) else null,
                            )
                        }
                    }
                }
            },
        )
        if (morph == null) limitLine()
    }
}

/** The new chat's workspace-row folder (#2459): None or one of the computer's saved folders. */
@Composable
private fun NewChatFolderChip(workspaces: List<WorkspaceFolder>, selected: String?, onPick: (String?) -> Unit, modifier: Modifier = Modifier, compact: Boolean = false) {
    val p = Nekko.palette
    var open by remember { mutableStateOf(false) }
    val name = workspaces.firstOrNull { it.id == selected }?.name ?: stringResource(R.string.chats_folder_none)
    val label = stringResource(R.string.chats_folder)
    Box(modifier) {
        Row(
            Modifier
                .liftedChip(open)
                .clip(androidx.compose.foundation.shape.CircleShape)
                .clickable(role = androidx.compose.ui.semantics.Role.Button) { open = true }
                .padding(horizontal = 10.dp)
                .testTag("newChat.folder")
                .semantics(mergeDescendants = true) {
                    contentDescription = label
                    stateDescription = name
                },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Icon(androidx.compose.ui.res.painterResource(R.drawable.composer_folder), contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(16.dp))
            Text(name, style = Nekko.chip, color = if (selected == null) p.inkSoft else p.ink, maxLines = 1, overflow = TextOverflow.MiddleEllipsis, modifier = Modifier.widthIn(max = if (compact) 88.dp else 140.dp))
            com.nekko.android.ui.chat.ChipCaret()
        }
        androidx.compose.material3.DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = p.surface) {
            androidx.compose.material3.DropdownMenuItem(text = { Text(stringResource(R.string.chats_folder_none)) }, onClick = { onPick(null); open = false })
            workspaces.forEach { w -> androidx.compose.material3.DropdownMenuItem(text = { Text(w.name) }, onClick = { onPick(w.id); open = false }, modifier = Modifier.testTag("newChat.folder.${w.id}")) }
        }
    }
}

/** The chat id New chat's context preview asks for: none the computer holds, so it counts a fresh chat. */
private const val NEW_CHAT_PREVIEW_ID = "new-chat-preview"

/** New chat's checklist and note, saved on this phone only (#2950, the iPhone's `firstMessageSent`, `connectChecklistClosed`). */
object ConnectChecklistPrefs {
    /** Someone has sent a first message here, so the checklist gives way to the note for good. */
    val FIRST_MESSAGE_SENT = PhonePrefs.boolean("firstMessageSent", default = false)
    /** The × hid the checklist and the note on this phone. */
    val CLOSED = PhonePrefs.boolean("connectChecklistClosed", default = false)
}

@Composable
private fun NewChatModelControls(
    compact: Boolean, showModel: Boolean, modelName: String?, providerName: String?, onOpenModels: () -> Unit,
    effort: String?, effortLevel: Int?, effortCount: Int, modelsOpen: Boolean,
) {
    val p = Nekko.palette
    val chooseModel = stringResource(R.string.chats_choose_model)
    val modelSpoken = modelName?.let { n -> providerName?.let { "$n · $it" } ?: n } ?: chooseModel
    if (!showModel && effort == null) return
    val effortName = if (effort != null) stringResource(R.string.chats_effort) else null
    Row(
        Modifier
            .liftedChip(modelsOpen)
            .clip(androidx.compose.foundation.shape.CircleShape)
            .clickable(role = androidx.compose.ui.semantics.Role.Button, onClick = onOpenModels)
            .padding(horizontal = 10.dp)
            .then(if (effort != null && showModel) Modifier.effortUnderline(effortLevel, effortCount) else Modifier)
            .semantics(mergeDescendants = true) {
                contentDescription = if (showModel) modelSpoken else effortName.orEmpty()
                if (effort != null) stateDescription = effort
            }
            .testTag("newChat.model"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        // Effort is the bar under the name; with no name it stands on its own.
        if (effort != null) {
            if (!showModel) com.nekko.android.ui.chat.EffortBar(effortLevel, effortCount)
        } else {
            Icon(Icons.Outlined.Memory, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(16.dp))
        }
        if (showModel) {
            val name = androidx.compose.ui.text.buildAnnotatedString {
                append(modelName ?: chooseModel)
                if (!compact && modelName != null && providerName != null) {
                    pushStyle(androidx.compose.ui.text.SpanStyle(color = p.inkSoft))
                    append(" \u00b7 $providerName")
                    pop()
                }
            }
            Text(name, color = if (modelName == null) p.inkFaint else p.ink, style = Nekko.chip, maxLines = 1, overflow = TextOverflow.MiddleEllipsis, modifier = Modifier.weight(1f, fill = false))
        }
        com.nekko.android.ui.chat.ChipCaret()
    }
}

@Composable
private fun DestinationButton(device: String, deviceIcon: String?, modifier: Modifier, deviceMenu: @Composable (close: () -> Unit) -> Unit) {
    val p = Nekko.palette
    val runsOn = stringResource(R.string.newchat_runs_on, device)
    var open by remember { mutableStateOf(false) }
    Box(modifier) {
        Row(
            Modifier
                .liftedChip(open)
                .clip(androidx.compose.foundation.shape.CircleShape)
                .clickable(role = androidx.compose.ui.semantics.Role.Button) { open = true }
                .padding(horizontal = 10.dp)
                .semantics(mergeDescendants = true) { contentDescription = runsOn }
                .testTag("newChat.device"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            if (computerIconRes(deviceIcon) != null) ComputerIcon(deviceIcon, tint = p.inkSoft)
            else Icon(Icons.Outlined.Computer, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(16.dp))
            Text(device, color = p.ink, style = Nekko.chip, maxLines = 1, overflow = TextOverflow.MiddleEllipsis, modifier = Modifier.weight(1f, fill = false))
            com.nekko.android.ui.chat.ChipCaret()
        }
        androidx.compose.material3.DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = p.surface) {
            deviceMenu { open = false }
        }
    }
}

/** One of Run on's choices in the device half's menu. */
@Composable
private fun DeviceItem(
    label: String,
    icon: String?,
    selected: Boolean,
    modifier: Modifier = Modifier,
    detail: String? = null,
    vector: androidx.compose.ui.graphics.vector.ImageVector? = null,
    onClick: () -> Unit,
) {
    val p = Nekko.palette
    androidx.compose.material3.DropdownMenuItem(
        text = {
            Column {
                Text(label, color = if (selected) p.accent else p.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                detail?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = p.inkSoft) }
            }
        },
        leadingIcon = when {
            computerIconRes(icon) != null -> ({ ComputerIcon(icon) })
            vector != null -> ({ Icon(vector, contentDescription = null, modifier = Modifier.size(18.dp)) })
            else -> null
        },
        trailingIcon = if (selected) ({ Icon(Icons.Outlined.Check, contentDescription = stringResource(R.string.chats_selected), tint = p.accent, modifier = Modifier.size(18.dp)) }) else null,
        onClick = onClick,
        modifier = modifier,
    )
}
