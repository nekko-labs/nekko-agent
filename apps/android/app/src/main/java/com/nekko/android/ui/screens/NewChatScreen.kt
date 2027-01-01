package com.nekko.android.ui.screens

import androidx.compose.ui.res.stringResource
import androidx.compose.ui.platform.LocalResources
import com.nekko.android.R
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.foundation.border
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
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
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
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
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
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.offset
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.nekko.android.data.ComputersRepository
import com.nekko.protocol.SavedPrompt
import com.nekko.protocol.SkillSummary
import com.nekko.protocol.WorkspaceFolder
import com.nekko.android.data.NewChatSpec
import com.nekko.protocol.DraftStore
import com.nekko.protocol.NewChatStart
import com.nekko.protocol.RelayException
import com.nekko.protocol.StepUpProof
import com.nekko.android.ui.security.PendingStepUp
import com.nekko.android.ui.security.StepUpSheet
import com.nekko.android.data.ModelChoice
import com.nekko.android.data.ModelPick
import com.nekko.android.data.modelGroups
import com.nekko.android.ui.simple.LocalSimple
import com.nekko.android.ui.components.ComputerIcon
import com.nekko.android.ui.components.NCard
import com.nekko.android.ui.components.computerIconRes
import com.nekko.android.ui.components.SectionHeader
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.Channels
import com.nekko.protocol.ChatFolders
import com.nekko.protocol.PcSettings
import com.nekko.protocol.Effort
import com.nekko.protocol.catalogEffort
import com.nekko.protocol.supportedOverride
import com.nekko.protocol.LocalProviders
import com.nekko.protocol.MachinePick
import com.nekko.protocol.ProviderAccounts
import com.nekko.protocol.ConnectChecklist
import com.nekko.protocol.LimitLine
import com.nekko.protocol.PhoneConnectors
import com.nekko.android.data.PhonePrefs
import com.nekko.android.ui.chat.ConnectChecklistGroup
import com.nekko.android.ui.chat.ConnectNote
import com.nekko.android.ui.chat.ConnectUndoLine
import com.nekko.protocol.PublicProvider
import com.nekko.protocol.RelayState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import com.nekko.android.ui.settings.stateName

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
    // The kind this chat starts as, chosen in the composer's mode chip; kept across rotation, by its wire name.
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
    var attachPending by rememberSaveable { mutableStateOf(openAttach) }
    val groups = modelGroups(c)

    var pick by rememberSaveable(stateSaver = ModelPickSaver) { mutableStateOf<ModelPick?>(null) }
    var touched by rememberSaveable { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    // Where the message box is in the window: read once at Send, so moving it redraws nothing.
    val composerBox = remember { arrayOf(androidx.compose.ui.geometry.Rect.Zero) }
    var modelsOpen by remember { mutableStateOf(false) }
    var modeOpen by remember { mutableStateOf(false) }
    /** Asks-first picked here (#2459); null follows the configuration, else the computer's default. */
    var mode by rememberSaveable(c.activeId) { mutableStateOf(PcSettings.ChatMode.of(repo.drafts.draft(DraftStore.NEW_CHAT).mode)) }
    /** The configuration picked for this chat; null follows the computer's starred one. */
    var configurationId by rememberSaveable(c.activeId) { mutableStateOf(repo.drafts.draft(DraftStore.NEW_CHAT).savedModeId) }
    /** The configuration and the Approvals set over it stay with the draft (#5670). */
    fun choose(savedModeId: String?, over: PcSettings.ChatMode?) {
        configurationId = savedModeId
        mode = over
        if (ownsDraft()) repo.drafts.set(DraftStore.NEW_CHAT, repo.drafts.draft(DraftStore.NEW_CHAT).copy(savedModeId = savedModeId, mode = over?.wire))
    }
    /** Advanced's settings changed for this chat, and its other folders (#5724): the draft holds them, so they wait and come back with it. */
    val drafts by repo.drafts.drafts.collectAsStateWithLifecycle()
    val advanced = drafts[DraftStore.NEW_CHAT]?.options.orEmpty()
    // The chat's folders, main one first: picked for it (a pull request's repository, #2109), else the computer's starred ones (#5852).
    val folders = ChatFolders.forNewChat(drafts[DraftStore.NEW_CHAT] ?: com.nekko.protocol.Draft(), c.pcSettings.defaultWorkspaceIds, c.workspaces)
    val workspaceId = folders.firstOrNull()
    fun changeAdvanced(change: (Map<String, kotlinx.serialization.json.JsonElement>) -> Map<String, kotlinx.serialization.json.JsonElement>) {
        if (!ownsDraft()) return
        val draft = repo.drafts.draft(DraftStore.NEW_CHAT)
        repo.drafts.set(DraftStore.NEW_CHAT, draft.copy(options = change(draft.options)))
    }
    fun setFolders(main: String?, others: List<String>) {
        if (!ownsDraft()) return
        repo.drafts.set(DraftStore.NEW_CHAT, repo.drafts.draft(DraftStore.NEW_CHAT).copy(workspaceId = main, supportingWorkspaceIds = others, foldersChosen = true))
    }
    /** The chat moved to another computer: what was chosen for it goes along, but for what names something on the one it left. */
    fun carryAdvanced(chosen: Map<String, kotlinx.serialization.json.JsonElement>, to: String) {
        val keep = NewChatStart.afterMoving(chosen)
        if (keep.isEmpty() || repo.drafts.computerId != to) return
        val draft = repo.drafts.draft(DraftStore.NEW_CHAT)
        repo.drafts.set(DraftStore.NEW_CHAT, draft.copy(options = draft.options + keep))
    }
    val configurations = c.pcSettings.savedModes.orEmpty()
    val configuration = configurations.firstOrNull { it.id == configurationId } ?: configurations.firstOrNull { it.id == c.pcSettings.defaultSavedModeId }
    // Picked, but no longer in the computer's list: it was deleted there. Before the list is read nothing is known to be missing.
    val configurationGone = configurationId != null && c.pcSettings.savedModes != null && configurations.none { it.id == configurationId }
    val approvals = mode ?: configuration?.options?.mode ?: c.pcSettings.effectiveMode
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
    // Picked here for this model; a configuration picked after it brings its own.
    var pickedEffort by remember(computerId, modelId) { mutableStateOf<Effort?>(null) }
    /** The chat these choices start: what Advanced shows and the computer is asked for. Read fresh, so quick taps build on each other. */
    fun chatStart(): NewChatStart {
        val draft = if (ownsDraft()) repo.drafts.draft(DraftStore.NEW_CHAT) else com.nekko.protocol.Draft()
        val provider = c.providers.firstOrNull { it.id == pick?.providerId }
        val now = repo.state.value
        val inChat = ChatFolders.forNewChat(draft, now.pcSettings.defaultWorkspaceIds, now.workspaces)
        return NewChatStart(
            starred = configurations.firstOrNull { it.id == c.pcSettings.defaultSavedModeId }, pick = configurations.firstOrNull { it.id == configurationId },
            cloudModel = provider != null && !LocalProviders.isLocal(provider.kind), options = draft.options, mode = mode?.wire, effort = pickedEffort?.wire,
            workspaceId = inChat.firstOrNull(), supportingWorkspaceIds = inChat.drop(1),
        )
    }
    // The computer wanted a security key or code for what this chat may do: its sheet, and what waits for the answer.
    var stepUp by remember { mutableStateOf<PendingStepUp?>(null) }
    val stepUpAnswer = remember { arrayOfNulls<kotlinx.coroutines.CompletableDeferred<kotlinx.serialization.json.JsonElement>>(1) }
    val confirmed: suspend (suspend (StepUpProof?) -> kotlinx.serialization.json.JsonElement) -> kotlinx.serialization.json.JsonElement = { call ->
        try {
            call(null)
        } catch (e: RelayException) {
            if (e.refusal?.asksForStepUp != true) throw e
            val answer = kotlinx.coroutines.CompletableDeferred<kotlinx.serialization.json.JsonElement>()
            stepUpAnswer[0] = answer
            stepUp = PendingStepUp(res.getString(R.string.mode_sheet_title)) { proof -> answer.complete(call(proof)) }
            try { answer.await() } finally { stepUp = null }
        }
    }
    stepUp?.let { pending ->
        StepUpSheet(repo, pending, onDone = { stepUp = null }, onDismiss = {
            stepUp = null
            stepUpAnswer[0]?.completeExceptionally(RelayException(res.getString(R.string.adv_not_confirmed)))
        })
    }
    val wantedEffort = pickedEffort ?: configuration?.options?.effort ?: savedEffort ?: c.pcSettings.effort
    val effort = modelEffort.supportedOverride(wantedEffort)
    // The chosen model's name, effort and plan limits, kept current while this screen shows.
    LaunchedEffect(computerId, pick?.providerId, online) { if (online) pick?.let { repo.watchProvider(it.providerId) } }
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
            val chosenSettings = repo.drafts.draft(DraftStore.NEW_CHAT).options
            repo.connect(target)
            carryAdvanced(chosenSettings, target)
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
            error = null
            scope.launch {
                try {
                    val chosenSettings = if (ownsDraft()) repo.drafts.draft(DraftStore.NEW_CHAT).options else emptyMap()
                    repo.connect(id)
                    carryAdvanced(chosenSettings, id)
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
            val settings = chatStart()
            // Every choice goes on before the first message; a refusal keeps the draft and says why, rather than start without one.
            val sessionId = repo.createChat(
                NewChatSpec(
                    chosen.providerId, chosen.modelId, settings.workspaceId,
                    mode = mode?.takeIf { it != (configuration?.options?.mode ?: repo.state.value.pcSettings.effectiveMode) }?.wire,
                    effort = repo.state.value.models.catalogEffort(chosen.providerId, chosen.modelId).supportedOverride(wantedEffort)?.wire,
                    savedModeId = configurationId?.takeIf { configuration?.id == it },
                    supportingWorkspaceIds = settings.supportingWorkspaceIds, options = settings.toSend,
                ),
                // A video chat is made on the computer like a picture chat (#4030).
                chatType = kind.chatType?.takeIf { videoChat }, notCreated = res.getString(R.string.chats_not_created), stillHere = ::checkRoute, ask = confirmed,
            )
            checkRoute()
            if (talk) {
                // A double tap on the mic: the chat is made and opened, and its own bar starts Talk. What is typed stays the draft.
                com.nekko.android.voice.PendingTalk.request(sessionId)
            } else {
                if (text.isNotBlank() || skill != null || images.isNotEmpty()) {
                    repo.outbox.add(sessionId, text, skill, images)
                    repo.outbox.flushSoon()
                    // The chat opens with the message on its way from here to the top.
                    if (text.isNotBlank() && skill == null && !videoChat) {
                        com.nekko.android.ui.chat.ChatStarts.begin(com.nekko.android.ui.chat.ChatStart(sessionId, text.trim(), images, composerBox[0]))
                    }
                }
                repo.drafts.clear(DraftStore.NEW_CHAT)
            }
            onCreated(sessionId)
        } finally {
            busy = false
        }
    }
    val start: suspend (String, SkillSummary?, List<String>) -> Unit = { text, skill, images -> begin(text, skill, images, false) }
    val startTalk: suspend () -> Unit = { begin("", null, emptyList(), true) }

    fun pickModel(next: ModelPick) {
        pick = next
        touched = true
        autoChoseModel = false
        error = null
        // A local model picked: Automatic asks again.
        if (LocalProviders.isLocal(c.providers.firstOrNull { pr -> pr.id == next.providerId }?.kind)) {
            autoPick = null
            autoRun++
        }
    }
    if (modelsOpen) {
        com.nekko.android.ui.chat.ModelPickerSheet(
            c, pick, effort,
            onPick = ::pickModel,
            onEffort = { value ->
                pickedEffort = value
                savedEffort = value
                if (computerId != null && modelId != null) defaults?.setEffort(computerId, modelId, value)
            },
            onLoad = { force -> repo.loadPicker(force) },
            setup = repo::modelSetup,
            onDismiss = { modelsOpen = false },
        )
    }
    if (modeOpen && active != null) {
        com.nekko.android.ui.chat.NewChatConfigurationsSheet(
            configurations, chatStart(), pick?.providerId, c, runnable,
            com.nekko.android.ui.chat.newChatActions(repo, res, ::chatStart, set = { key, value -> changeAdvanced { it + (key to value) } }, setFolders = ::setFolders),
            approvals,
            onPick = {
                // Its own Approvals, effort and settings, not what was picked before it.
                choose(it.id, null)
                pickedEffort = null
                changeAdvanced(NewChatStart::afterPicking)
            },
            onApprovals = { choose(configurationId, it) },
            onDismiss = { modeOpen = false },
            runOn = {
            com.nekko.android.ui.chat.PlaceRow(
                {
                    if (!autoShown && computerIconRes(active.icon) != null) ComputerIcon(active.icon, tint = p.inkSoft)
                    else Icon(Icons.Outlined.Computer, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(20.dp))
                },
                stringResource(R.string.settings_fact_computer), if (autoShown) stringResource(R.string.chats_auto) else active.name, "newChat.device",
            ) { close ->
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
                    DeviceItem(stringResource(R.string.chats_this_phone), null, false, Modifier.testTag("newChat.runOn.phone"), detail = stringResource(R.string.newchat_this_phone_detail), vector = Icons.Outlined.PhoneAndroid) { close(); modeOpen = false; phone() }
                }
            }
            },
        )
    }

    // The system Back gesture drops the share too, like the top-bar arrow.
    BackHandler(onBack = onBack)

    // The provider's limit line: under the box on a pushed page, with the notes over the panel on Agents.
    val limitLineContent: @Composable () -> Unit = {
        com.nekko.android.ui.chat.ComputerLimitLine(
            repo, pick?.providerId, Modifier.padding(horizontal = 4.dp),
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
    val configurationChip: @Composable () -> Unit = {
        val edited = chatStart().changed.isNotEmpty()
        com.nekko.android.ui.chat.ConfigurationChip(
            configuration?.icon?.let { com.nekko.android.ui.chat.savedModeGlyph(it) }, approvals,
            when {
                edited -> stringResource(R.string.mode_line_edited, configuration?.name.orEmpty())
                configuration != null -> configuration.name
                advanced.isNotEmpty() -> stringResource(R.string.mode_line_custom)
                // An older computer has no configurations: its Approvals level is the one there is.
                c.pcSettings.savedModes == null -> com.nekko.android.ui.chat.approvalsName(approvals)
                else -> stringResource(R.string.mode_line_custom)
            },
            emptyList(), { modeOpen = true }, Modifier.testTag("newChat.configurations"), open = modeOpen,
        )
    }
    val morph = com.nekko.android.ui.chat.LocalComposerMorph.current.takeIf { minimize }
    // What fills the bottom: the message box, or the form that stands in for it.
    val composerArea: @Composable ColumnScope.() -> Unit = {
            // Without the message box (a picture's form, a video with the computer out of reach) the
            // mode still shows, so the kind can be changed back (#4030).
            if (active != null && (formKind || (videoChat && !online))) {
                com.nekko.android.ui.chat.ComposerModeChip(kind, "newChat", choose = ::chooseKind)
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
                !online -> androidx.compose.runtime.key(active.id) { OfflineNewChat(
                    repo, active.name, phonePick, c.workspaces, shared, onQueued, ::ownsDraft,
                    workspaceId = workspaceId, onWorkspace = { setFolders(it, emptyList()) },
                    // Known while this phone has read the computer's list; the sheet then has the folder too.
                    configurationChip = configurationChip.takeIf { c.pcSettings.savedModes != null },
                    // With no configuration known, the pick still travels by its id and the computer reads its settings.
                    settings = ::chatStart,
                    savedModeId = configurationId.takeUnless { configurationGone }, mode = mode ?: configuration?.options?.mode?.takeIf { configurationId != null },
                ) { model -> configuration?.options?.effort ?: defaults?.effort(active.id, model) } }
                else -> NewChatComposer(
                    onBox = { composerBox[0] = it },
                    kind = kind,
                    openAttach = attachPending,
                    onAttachOpened = { attachPending = false },
                    repo = repo,
                    computer = active.name,
                    shared = shared,
                    blocked = if (pick == null) stringResource(R.string.chats_pick_model) else null,
                    warning = if (phonePickMissing && !touched) stringResource(R.string.chats_default_missing, active.name, phonePick?.modelId.toString()) else null,
                    workspaceId = workspaceId,
                    modeChip = { com.nekko.android.ui.chat.ComposerModeChip(kind, "newChat", choose = ::chooseKind) },
                    chips = {
                        configurationChip()
                        com.nekko.android.ui.chat.ModelChip(
                            pick?.let { pk -> groups.firstOrNull { it.provider.id == pk.providerId }?.models?.firstOrNull { it.id == pk.modelId }?.name ?: pk.modelId },
                            modelEffort?.levels.orEmpty(), effort, LimitLine.tightest(pick?.let { c.limits[it.providerId] }, pick?.modelId),
                            { modelsOpen = true }, Modifier.testTag("newChat.model"),
                            provider = pick?.let { pk -> c.providers.firstOrNull { it.id == pk.providerId }?.let(ProviderAccounts::shortName) }, open = modelsOpen,
                        )
                    },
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
                    modelId = pick?.modelId,
                    catalogWindow = pick?.let { pk -> c.models[pk.providerId]?.firstOrNull { it.id == pk.modelId }?.contextLength },
                    limitLine = limitLineContent,
                    photoNote = pick?.takeIf { kind == com.nekko.protocol.NewChatKind.AGENT }?.let { pk ->
                        val models = c.models[pk.providerId]
                        com.nekko.protocol.PhotoNote.of(models, pk.modelId, c.pcSettings.installsForFiles)?.let { note ->
                            {
                                com.nekko.android.ui.chat.PhotoNoteLine(
                                    note, models?.firstOrNull { it.id == pk.modelId }?.name ?: pk.modelId,
                                    onUse = { pickModel(ModelPick(pk.providerId, it.id)) }, onChoose = { modelsOpen = true },
                                )
                            }
                        }
                    },
                    morph = morph,
                )
            }
            if (configurationGone && !formKind) Text(
                stringResource(R.string.configurations_gone), style = MaterialTheme.typography.bodySmall, color = p.inkSoft,
                modifier = Modifier.padding(start = 4.dp, top = 6.dp).testTag("newChat.configurationGone"),
            )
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
                        .padding(horizontal = 16.dp).padding(top = 4.dp)
                        // Grows with the panel: 4 dp as the slim bar on Agents, 12 dp open, so it never touches the keyboard.
                        .layout { measurable, constraints ->
                            val gap = (4.dp + 8.dp * p01()).roundToPx()
                            val placeable = measurable.measure(constraints.offset(vertical = -gap))
                            layout(placeable.width, placeable.height + gap) { placeable.place(0, 0) }
                        },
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
 * A provider's group in a model list: its title ("Personal · Max" for a Claude
 * plan login) and, for a Claude login, the email and which account it is under it.
 */
@Composable
internal fun ProviderGroupTitle(provider: PublicProvider) {
    val caption = ProviderAccounts.caption(provider, com.nekko.android.ui.chat.accountWords())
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
    workspaceId: String?,
    onWorkspace: (String?) -> Unit,
    /** Opens the Configurations sheet, which has the folder; null before the computer's list was ever read. */
    configurationChip: (@Composable () -> Unit)?,
    /** The settings and folders chosen, read when the chat is put in the outbox. */
    settings: () -> NewChatStart,
    savedModeId: String?,
    mode: PcSettings.ChatMode?,
    rememberedEffort: (String) -> Effort?,
) {
    val p = Nekko.palette
    val hapticView = androidx.compose.ui.platform.LocalView.current
    val saved = remember { repo.drafts.draft(DraftStore.NEW_CHAT) }
    var text by rememberSaveable { mutableStateOf(shared?.let { com.nekko.protocol.Draft.adding(it, saved.text) } ?: saved.text) }
    // The model can't be listed offline: the one this chat came back with, else the phone's default for this computer.
    val pick = saved.providerId?.let { pid -> saved.modelId?.let { ModelPick(pid, it) } } ?: phonePick
    var skill by remember { mutableStateOf(saved.skill) }
    LaunchedEffect(text, skill) {
        if (ownsDraft()) repo.drafts.set(DraftStore.NEW_CHAT, repo.drafts.draft(DraftStore.NEW_CHAT).copy(text = text, skill = skill))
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
        if (configurationChip != null) configurationChip()
        else if (workspaces.isNotEmpty()) {
            Label(Icons.Outlined.Folder, stringResource(R.string.chats_folder))
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Chip(stringResource(R.string.chats_folder_none), workspaceId == null) { onWorkspace(null) }
                workspaces.forEach { w -> Chip(w.name, w.id == workspaceId) { onWorkspace(w.id) } }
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
                val start = settings()
                repo.outbox.add(null, text.trim(), skill, images = saved.images, newChat = NewChatSpec(chosen.providerId, chosen.modelId, start.workspaceId,
                    mode = mode?.wire, effort = level?.wire, savedModeId = savedModeId,
                    supportingWorkspaceIds = start.supportingWorkspaceIds, options = start.toSend))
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
    repo: ComputersRepository,
    computer: String,
    shared: String?,
    blocked: String?,
    warning: String?,
    workspaceId: String?,
    /** What the box makes, after **+**. */
    modeChip: @Composable () -> Unit,
    /** The shelf's chips: the configuration, then the model. */
    chips: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit,
    onStart: suspend (String, SkillSummary?, List<String>) -> Unit,
    /** A double tap on the mic: make the chat with the chosen model, folder and mode and start Talk in it. */
    onTalkNow: (suspend () -> Unit)? = null,
    greetingFirstName: String?,
    skills: List<SkillSummary>,
    prompts: List<SavedPrompt>,
    reusableAvailable: () -> Boolean,
    onSkillPicked: () -> Unit,
    /** The chosen model, and its window from the computer's model list when the provider gives one. */
    modelId: String?,
    catalogWindow: Long?,
    /** The chosen provider's limit line, under the box on a pushed page. */
    limitLine: @Composable () -> Unit,
    /** Under the photos: the chosen model can't see them (#6060). */
    photoNote: (@Composable () -> Unit)? = null,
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
        note = photoNote,
    )
    // The ring before the chat exists: what a chat starts with (the computer's base system prompt and
    // core memory) plus the draft, against the chosen model's window.
    val opening = remember { shared?.let { com.nekko.protocol.Draft.adding(it, saved.text) } ?: saved.text }
    var draft by remember { mutableStateOf(opening) }
    var draftSkill by remember { mutableStateOf(saved.skill.takeIf { kind == com.nekko.protocol.NewChatKind.AGENT }) }
    val owner = remember { repo.drafts.computerId }
    LaunchedEffect(draft, draftSkill, photoState.photos) {
        if (repo.drafts.computerId == owner) repo.drafts.set(DraftStore.NEW_CHAT, repo.drafts.draft(DraftStore.NEW_CHAT).copy(
            text = draft, skill = draftSkill, images = photoState.photos.map { it.dataUrl },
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
            placeholder = if (kind == com.nekko.protocol.NewChatKind.VIDEO) stringResource(R.string.chat_story_prompt) else stringResource(R.string.agents_ask_anything),
            running = false,
            blocked = blocked,
            queued = emptyList(),
            onSend = onStart,
            onStop = {},
            initialText = opening,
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
            modeChip = modeChip,
            // One row on the shelf, as in a chat: where it runs and its folder are inside Configurations (#5567).
            footer = {
                com.nekko.android.ui.chat.ShelfRow(
                    end = if (simple.shown("context")) ({
                        com.nekko.android.ui.chat.ContextCount(gauge, note = if (workspaceId != null) stringResource(R.string.context_new_chat_folder) else null)
                    }) else null,
                    chips = chips,
                )
            },
        )
        if (morph == null) limitLine()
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
