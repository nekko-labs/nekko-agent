package com.nekko.android.ui.screens

import androidx.compose.foundation.layout.heightIn
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import com.nekko.android.R
import com.nekko.android.ui.components.NextUpButton
import com.nekko.android.ui.components.nextUpPull
import com.nekko.android.voice.DictationController
import android.content.ActivityNotFoundException
import android.content.Context
import android.net.Uri
import androidx.activity.result.PickVisualMediaRequest
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.core.content.FileProvider
import com.nekko.android.chat.PhotoTray
import com.nekko.android.lock.LocalAppLock
import com.nekko.android.lock.AppLock
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import com.nekko.android.ui.chat.AttachUi
import com.nekko.android.ui.chat.givesWayToNekko
import com.nekko.android.ui.chat.nekkoPage
import java.io.File
import com.nekko.android.ui.chat.MicUi
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.DisposableEffect
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.compose.rememberLauncherForActivityResult
import android.content.pm.PackageManager
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Button
import androidx.compose.runtime.rememberCoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.Difference
import com.nekko.android.ui.chat.ChangesSheet
import com.nekko.android.ui.chat.AuditSheet
import androidx.compose.material3.CircularProgressIndicator
import com.nekko.android.ui.components.TranscriptSkeleton
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.nekko.android.chat.ChatController
import com.nekko.android.chat.ChatUi
import com.nekko.android.chat.ChatViewModel
import com.nekko.android.chat.contextGauge
import com.nekko.android.ui.chat.ApprovalCard
import com.nekko.android.ui.chat.BlockView
import com.nekko.android.ui.chat.PurposeGroupCard
import com.nekko.android.ui.chat.AgentContext
import com.nekko.android.ui.chat.LocalAgentContext
import com.nekko.android.ui.chat.SubagentGroup
import com.nekko.android.ui.chat.allSubagents
import com.nekko.android.ui.chat.ChatColumns
import com.nekko.android.ui.chat.HeaderFade
import com.nekko.android.ui.chat.headerBlurFade
import com.nekko.android.ui.chat.underHeader
import com.nekko.android.ui.chat.Composer
import com.nekko.android.ui.chat.QuestionCard
import com.nekko.android.ui.chat.StarAskCard
import com.nekko.android.ui.chat.ScrollToLatest
import com.nekko.android.ui.chat.rememberTranscriptFollow
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import com.nekko.android.ui.components.Notice
import com.nekko.android.ui.components.Tone
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.Block
import com.nekko.protocol.Purpose
import com.nekko.protocol.ReplyTopics
import com.nekko.protocol.SecureRun
import com.nekko.protocol.PurposeRun
import com.nekko.protocol.TurnStrategy
import com.nekko.android.chat.TurnSteps
import com.nekko.protocol.WorkingSteps
import com.nekko.android.ui.chat.StepsLine
import java.util.Locale
import android.content.ClipData
import android.content.ClipDescription
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.draganddrop.dragAndDropSource
import androidx.compose.foundation.draganddrop.dragAndDropTarget
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.draganddrop.DragAndDropEvent
import androidx.compose.ui.draganddrop.DragAndDropTarget
import androidx.compose.ui.draganddrop.DragAndDropTransferData
import androidx.compose.ui.draganddrop.mimeTypes
import androidx.compose.ui.draganddrop.toAndroidDragEvent
import androidx.compose.ui.draw.alpha
import com.nekko.android.ui.components.Dot
import com.nekko.android.ui.chat.ForkAction
import com.nekko.android.ui.files.FilesDialog
import com.nekko.android.ui.previews.PreviewWindow
import com.nekko.android.previews.LocalChatPreviews
import com.nekko.android.ui.previews.rememberChatPreviews
import androidx.compose.runtime.CompositionLocalProvider
import com.nekko.android.ui.git.GitDialog
import com.nekko.android.ui.terminal.TerminalsDialog
import androidx.compose.material.icons.outlined.Terminal
import com.nekko.android.ui.git.PrChip
import com.nekko.android.ui.git.PrSheet
import com.nekko.protocol.PullRequest
import androidx.compose.material.icons.outlined.AccountTree
import androidx.compose.material.icons.outlined.FolderOpen
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.ui.platform.testTag
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.DropdownMenu
import com.nekko.android.ui.panes.PaneSlot
import com.nekko.protocol.catalogEffort
import com.nekko.android.ui.chat.ContextCount
import com.nekko.android.ui.simple.LocalSimple
import com.nekko.android.ui.simple.SimpleView
import com.nekko.android.data.SimpleMode
import com.nekko.android.ui.chat.ModelPickerSheet
import com.nekko.android.ui.chat.AgentDetails
import com.nekko.android.ui.chat.LongChatNudge
import com.nekko.android.ui.chat.MiniMonitor
import com.nekko.android.ui.simple.PollHardware
import com.nekko.android.ui.simple.ModePill
import com.nekko.android.ui.simple.rememberModePill
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import com.nekko.android.data.ModelPick
import com.nekko.android.data.SimpleVisibility
import androidx.compose.material3.CenterAlignedTopAppBar
import com.nekko.protocol.RelayState
import com.nekko.protocol.ENGINE_PROVIDER_ID
import com.nekko.protocol.RelayException
import androidx.compose.foundation.clickable
import androidx.compose.ui.semantics.Role
import com.nekko.android.ui.chat.ModeSheet
import com.nekko.android.ui.chat.ModeSheetActions
import com.nekko.android.ui.chat.ModeLine
import com.nekko.android.ui.chat.ModeLineTags
import com.nekko.android.ui.chat.WaitingList
import com.nekko.android.ui.chat.RefusalNote
import com.nekko.android.ui.chat.RenameChatDialog
import com.nekko.android.ui.security.PendingStepUp
import com.nekko.android.ui.security.StepUpSheet
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Policy
import androidx.compose.material.icons.outlined.PushPin
import androidx.compose.material.icons.outlined.Shield

@Composable
fun ChatScreen(
    vm: ChatViewModel,
    initialDraft: String? = null,
    dictationOn: Boolean = false,
    onBack: () -> Unit,
    /** Open another chat: one forked from here, with [draft] waiting in its message box (AN-29). */
    onOpenChat: (id: String, draft: String?) -> Unit = { _, _ -> },
    /** Set when the chat is one of an open folding phone's two panes (header actions, drag and drop, tabletop). */
    pane: PaneSlot? = null,
    /** The composer's **+** → New agent. */
    onNewChat: (() -> Unit)? = null,
    /** Simple's "chat getting long" line → New chat on this computer with [ModelPick] (the chat's model) chosen. */
    onStartFresh: ((ModelPick?) -> Unit)? = null,
    onSettings: (() -> Unit)? = null,
    /** The composer's **+** → Photo or Video: New chat opened on that kind (#4030). */
    onNewKind: ((com.nekko.protocol.NewChatKind) -> Unit)? = null,
) {
    // Simple or Expert and the per-control choices, read from the chat's own prefs so the screen works outside the app's provider;
    // a model loaded on the computer's Model Server brings the monitors into Simple too.
    val expert by vm.expert.collectAsStateWithLifecycle()
    val raw by vm.simpleChoices.collectAsStateWithLifecycle()
    val hardware by vm.hardware.state.collectAsStateWithLifecycle()
    val pill by vm.pillPlace.collectAsStateWithLifecycle()
    val loaded = hardware.localModelLoaded
    val simple = remember(expert, raw, loaded, pill) { SimpleView(expert, SimpleMode.parse(raw), loaded, pill, vm::setPillPlace, vm::setExpert) }
    CompositionLocalProvider(LocalSimple provides simple) {
        ChatScreenContent(vm, initialDraft, dictationOn, onBack, onOpenChat, pane, onNewChat, onStartFresh, onSettings, onNewKind)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ChatScreenContent(
    vm: ChatViewModel,
    initialDraft: String?,
    dictationOn: Boolean,
    onBack: () -> Unit,
    onOpenChat: (id: String, draft: String?) -> Unit,
    pane: PaneSlot?,
    onNewChat: (() -> Unit)?,
    onStartFresh: ((ModelPick?) -> Unit)?,
    onSettings: (() -> Unit)?,
    onNewKind: ((com.nekko.protocol.NewChatKind) -> Unit)?,
) {
    val simple = LocalSimple.current
    val showHardware = simple.shown("hardware")
    // Working steps decides whether a turn's steps are open; Simple mode's Reasoning, what they include.
    val reasoning = simple.shown("thinking")
    val workingSteps by vm.workingSteps.collectAsStateWithLifecycle()
    val showGit = simple.shown("ph-git")
    val chat by vm.ui.collectAsStateWithLifecycle()
    val watches by vm.watches.collectAsStateWithLifecycle()
    val subagents by vm.subagents.collectAsStateWithLifecycle()
    val agentContext = AgentContext(watches, subagents.children, subagents.activity, chat.running, chat.modelId)
    val archivedAt by vm.archivedAt.collectAsStateWithLifecycle()
    val starCard by vm.starCard.collectAsStateWithLifecycle()
    val changesAllowed by vm.changesAllowed.collectAsStateWithLifecycle()
    val insert by vm.insert.collectAsStateWithLifecycle()
    var showChanges by remember { mutableStateOf(false) }
    var showAudit by remember { mutableStateOf(false) }
    var showRepos by remember { mutableStateOf(false) }
    val auditLoad by vm.audit.collectAsStateWithLifecycle()
    // Read with the chat and after each turn: Changes shows only with something in it.
    // A short turn can start and end between two frames, so `running` alone may never appear to change.
    LaunchedEffect(vm.sessionId, chat.running, chat.blocks.size, changesAllowed) { if (changesAllowed && !chat.running) vm.loadChanges() }
    val changesLoad by vm.changes.collectAsStateWithLifecycle()
    val changedFiles = changesLoad.changes?.let { it.files.size + it.omittedFiles } ?: 0
    val hardware by vm.hardware.state.collectAsStateWithLifecycle()
    val computers by vm.computers.collectAsStateWithLifecycle()
    val computerName = computers.active?.name ?: stringResource(R.string.chats_your_computer)
    // What replies resolve relative files against and look up in Library (#5181).
    val chatFolder = chat.workspaceId?.let { id -> computers.workspaces.firstOrNull { it.id == id }?.path }
    val previews = rememberChatPreviews(vm, chatFolder, computers.active?.id, computers.active?.name)
    var showModelEffort by remember { mutableStateOf(false) }
    var showImageSettings by remember { mutableStateOf(false) }
    // A Voice chat's settings sheet: open by itself while the chat has never had settings saved (a new Voice chat).
    var showVoiceSettings by remember { mutableStateOf(false) }
    var voiceSheetShown by rememberSaveable(vm.sessionId) { mutableStateOf(false) }
    val isVoice = chat.chatType == "voice"
    // Photo's and Video's Configurations panel: it opens by itself on a chat that never chose, and keeps what was chosen per chat.
    val mediaMode = com.nekko.protocol.MediaMode.ofChatType(chat.chatType)?.takeIf { it != com.nekko.protocol.MediaMode.VOICE }
    var mediaAuto by rememberSaveable(vm.sessionId) { mutableStateOf(false) }
    val configs by vm.configurations.collectAsStateWithLifecycle()
    val mediaScope = rememberCoroutineScope()
    var mediaModels by remember { mutableStateOf<List<com.nekko.protocol.ImageChatModel>>(emptyList()) }
    LaunchedEffect(chat.ready, mediaMode) {
        if (mediaMode != null && chat.ready && chat.savedAt == null && !mediaAuto) { mediaAuto = true; if (chat.configurationsOpen != false) showImageSettings = true }
    }
    LaunchedEffect(mediaMode, chat.ready) {
        if (mediaMode != null && chat.ready) mediaModels = try { vm.imageModels() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { emptyList() }
    }
    LaunchedEffect(showImageSettings, showVoiceSettings) {
        if (showImageSettings || showVoiceSettings) try { vm.refreshConfigurations() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) {}
    }
    LaunchedEffect(isVoice, chat.voiceParams == null) {
        if (isVoice && chat.voiceParams == null && !voiceSheetShown) { voiceSheetShown = true; showVoiceSettings = true }
    }
    val list = androidx.compose.runtime.key(vm.sessionId) { rememberLazyListState() }
    val follow = rememberTranscriptFollow(list, enabled = chat.ready)
    val canLoadEarlier = androidx.compose.runtime.rememberUpdatedState(chat.omittedMessages > 0 && !chat.loadingEarlier && !chat.earlierFailed)
    LaunchedEffect(list, chat.paged) {
        // A load turns this off and back on, so it fires again while the reader is still near the top:
        // a long turn's steps fold to one line, and the page may have added little to read.
        if (chat.paged) androidx.compose.runtime.snapshotFlow {
            follow.awayFromEnd && list.firstVisibleItemIndex <= EARLIER_ROWS && canLoadEarlier.value
        }.collectLatest { near ->
            if (!near) return@collectLatest
            // Let the page that just arrived settle first: the reader's place moves down below it.
            delay(150)
            vm.loadEarlier()
        }
    }
    val pill = rememberModePill { !list.canScrollBackward }
    // The top bar's bottom and the message box's top (root coordinates): the pill moves between them.
    var barBottom by remember { mutableFloatStateOf(0f) }
    var floor by remember { mutableStateOf<Float?>(null) }
    val online = computers.conn == RelayState.ONLINE
    var voiceOptions by remember { mutableStateOf<com.nekko.protocol.VoiceOptions?>(null) }
    LaunchedEffect(isVoice, online) {
        if (isVoice && online) voiceOptions = try { vm.voiceOptions() } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { null }
    }
    // A voice reply's files are fetched from the computer when played or saved, into the phone's cache.
    val clipboard = LocalClipboard.current
    val voiceCache = LocalContext.current.cacheDir
    val voiceFiles: (suspend (String, com.nekko.protocol.VoiceFile) -> File)? = remember(vm, isVoice) {
        if (!isVoice) null else { messageId, file ->
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                val dir = File(voiceCache, "voice").apply { mkdirs() }
                val out = File(dir, "${vm.sessionId}-$messageId-${file.kind}${file.index}-${file.name.replace(Regex("[^A-Za-z0-9._-]"), "_")}")
                if (!out.exists()) {
                    val part = File(out.path + ".part")
                    part.outputStream().use { os -> vm.downloadVoiceFile(messageId, file) { os.write(it) } }
                    part.renameTo(out)
                }
                out
            }
        }
    }
    // Redo and version switches on a reply: signed, then the files fetched before for that reply are forgotten.
    val voiceRedo: (suspend (String, Boolean, com.nekko.android.ui.chat.RedoAction) -> Unit)? = remember(vm, isVoice) {
        if (!isVoice) null else { messageId, voiceOver, action ->
            val request = when (action) {
                is com.nekko.android.ui.chat.RedoAction.Redo -> com.nekko.protocol.VoiceRedo.redo(voiceOver, vm.sessionId, messageId, action.index, action.voice, action.text, action.speedPercent)
                is com.nekko.android.ui.chat.RedoAction.RedoAll -> com.nekko.protocol.VoiceRedo.redoAll(voiceOver, vm.sessionId, messageId, action.voice, action.speedPercent)
                is com.nekko.android.ui.chat.RedoAction.Version -> com.nekko.protocol.VoiceRedo.version(voiceOver, vm.sessionId, messageId, action.index, action.version)
                is com.nekko.android.ui.chat.RedoAction.Fit -> com.nekko.protocol.VoiceFit.fit(vm.sessionId, messageId, action.fix, action.lines)
            }
            vm.redoVoice(request)
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                File(voiceCache, "voice").listFiles()?.filter { it.name.startsWith("${vm.sessionId}-$messageId-") }?.forEach { it.delete() }
            }
        }
    }
    // The model's name for the row under the message box (the computer's list, cached for the connection).
    // And its plan's limits, for as long as the chat shows: every view shares the one reading.
    LaunchedEffect(chat.providerId, computers.activeId, online) { if (online) chat.providerId?.let { vm.repo.watchProvider(it) } }
    // The Monitor names loaded models from the Model Server's own list.
    LaunchedEffect(pill.expanded, online) { if (pill.expanded && online) vm.loadModels(ENGINE_PROVIDER_ID) }
    // The minimal monitor re-reads every 3 s while it shows; Simple otherwise asks the Model Server every 10 s
    // whether a local model is loaded (which brings the monitor in).
    PollHardware(vm.hardware, online, full = showHardware, light = simple.visibility("hardware") == SimpleVisibility.AUTO)
    // Simple's "chat getting long" line, until dismissed for this chat.
    var longChatDismissed by rememberSaveable(vm.sessionId) { mutableStateOf(false) }
    // Measured against the gauge's window (Claude Code's report, then the model catalog), as the ring is (#4182).
    val savings = chat.context?.let { c ->
        SimpleMode.freshSavings(chat.contextTokens ?: c.usedTokens, chat.contextGauge()?.window ?: c.contextWindow, c.sources)
    }
    var showMenu by remember { mutableStateOf(false) }
    val pinned by vm.pinned.collectAsStateWithLifecycle()
    var showRename by remember { mutableStateOf(false) }
    var showMode by remember { mutableStateOf(false) }
    var changingMode by remember { mutableStateOf(false) }
    // A mode raise the computer wants a second factor for (SK-7): the sheet asks, then sends it again.
    var modeStepUp by remember { mutableStateOf<PendingStepUp?>(null) }
    var prs by remember(vm.sessionId) { mutableStateOf<List<PullRequest>>(emptyList()) }
    var showPrs by remember { mutableStateOf(false) }
    // The chat's pull request chip: read when the chat opens, after each turn, and when Git or the
    // pull request sheet closes (a merge or close from the phone changes it).
    var prReads by remember { mutableIntStateOf(0) }
    LaunchedEffect(vm.sessionId, chat.running, prReads) {
        if (!chat.running) try { prs = vm.pullRequests(refresh = prReads > 0) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) {}
    }
    var restoring by remember { mutableStateOf(false) }
    var restoreError by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    // Pull up past the newest message to refresh (#2117, the iPhone's #1779); the mascot's Refresh shares it.
    val screenDensity = androidx.compose.ui.platform.LocalDensity.current.density
    val pullUp = remember(vm.sessionId, screenDensity) { com.nekko.android.ui.chat.PullUpRefreshState(screenDensity, atEnd = { !list.canScrollForward }) }
    val places = remember { com.nekko.android.ui.chat.PagePlaces() }
    pullUp.onRefresh = {
        scope.launch {
            var ok = false
            try {
                ok = vm.refresh()
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (_: Exception) {
                // Offline or refused: the chat stays as it was; the connection row says why.
            } finally {
                pullUp.done(ok)
            }
        }
    }
    val p = Nekko.palette
    var showVoiceConversation by remember(vm) { mutableStateOf(false) }
    val talkState = vm.talk.state.collectAsStateWithLifecycle().value
    val talkRunning = talkState.active
    val focused by rememberUpdatedState(pane?.focused != false && !showMenu && !showRename && !showMode &&
        !showChanges && !showAudit && !showPrs && !showModelEffort && !showImageSettings && !showVoiceSettings && modeStepUp == null)
    val voiceComputer = remember(vm) { vm.repo.state.value.activeId }
    // The mic's words go through the chat's voice commands (installed by ChatVoiceControls).
    val dictationCommands = remember(vm) { com.nekko.android.voice.DictationCommands() }
    val mic = rememberMic(vm.dictation.takeIf { dictationOn }, vm.computers, dictationCommands) {
        vm.voiceEnabled && focused && voiceComputer != null && vm.repo.state.value.activeId == voiceComputer &&
            vm.repo.state.value.conn == com.nekko.protocol.RelayState.ONLINE && vm.archivedAt.value == null && vm.repo.overlays.value[vm.sessionId] == null
    }
    // New chat's double tap made this chat to talk in: start Talk here, so both turns are in this transcript.
    val appLock = LocalAppLock.current
    val talkLifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(vm, dictationOn) {
        if (dictationOn && chat.chatType != "image" && talkLifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED) &&
            appLock?.locked != true && appLock?.covered?.value != true && com.nekko.android.voice.PendingTalk.take(vm.sessionId)
        ) showVoiceConversation = true
    }
    // The chat's model can't see the photos in the box (#6060).
    val photoModels = chat.providerId?.let { computers.models[it] }
    val photoNote = com.nekko.protocol.PhotoNote.of(photoModels, chat.modelId, computers.pcSettings.installsForFiles)
        ?.takeIf { chat.chatType != "image" && !isVoice }
    val switchFailed = stringResource(R.string.chat_change_failed)
    val attach = rememberAttach(vm, recordings = isVoice, note = photoNote?.let { note ->
        {
            com.nekko.android.ui.chat.PhotoNoteLine(
                note, photoModels?.firstOrNull { it.id == chat.modelId }?.name ?: chat.modelId.orEmpty(),
                onUse = { other ->
                    scope.launch {
                        try {
                            vm.setOptions(chat.providerId, other.id, null)
                        } catch (e: kotlinx.coroutines.CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            vm.photos.begin(1)
                            vm.photos.failed(e.message?.takeIf { it.isNotBlank() } ?: switchFailed)
                        }
                    }
                },
                onChoose = { showModelEffort = true },
            )
        }
    })
    val prompts by vm.prompts.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val res = LocalResources.current
    // The notification's "Always allow this tool": taken once the app is unlocked and this
    // chat's card shows that very call; the card then presses its own Always allow.
    val alwaysLink = (context.applicationContext as? com.nekko.android.NekkoApp)?.alwaysAllow
    val alwaysWanted = alwaysLink?.request?.collectAsStateWithLifecycle()?.value
    val lockStatus = LocalAppLock.current?.status?.collectAsStateWithLifecycle()?.value
    var alwaysNow by remember(vm.sessionId) { mutableStateOf<String?>(null) }
    LaunchedEffect(vm.sessionId, alwaysWanted, lockStatus?.locked, chat.approval?.call?.id) {
        val a = chat.approval ?: return@LaunchedEffect
        if (ChatController.offersToolScope(a.call.name) && alwaysLink?.take(vm.sessionId, a.call.id, locked = lockStatus?.locked == true) == true) {
            alwaysNow = a.call.id
        }
    }
    val editInNewChat = stringResource(R.string.chats_edit_in_new_chat)
    val forkFromHere = stringResource(R.string.chats_fork_from_here)
    // An armed watch's chip is re-read every 15 s while the chat is on screen, not in the background.
    val screenLifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(vm, screenLifecycle) {
        screenLifecycle.repeatOnLifecycle(androidx.lifecycle.Lifecycle.State.STARTED) { vm.pollWatches() }
    }
    // Fork the chat from a saved message: a prompt goes back into the new chat's box, a reply keeps
    // everything up to the next prompt. Streaming blocks aren't saved yet, so they offer Copy only.
    val forkAction: (Block) -> ForkAction? = { block ->
        if ((block is Block.User || (block is Block.Assistant && !block.streaming)) && vm.canFork(block)) {
            ForkAction(if (block is Block.User) editInNewChat else forkFromHere) {
                scope.launch {
                    try {
                        val (id, draft) = vm.fork(block)
                        onOpenChat(id, draft)
                    } catch (e: kotlinx.coroutines.CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        android.widget.Toast.makeText(context, e.message ?: res.getString(R.string.chats_fork_failed), android.widget.Toast.LENGTH_LONG).show()
                    }
                }
            }
        } else {
            null
        }
    }

    // Stable keys: a provider that reuses a call id across turns gets a suffix.
    // Only the last block changes while a reply streams, so what is derived from the earlier ones is kept (TranscriptCache.kt).
    val transcript = remember(vm.sessionId) { TranscriptCache() }
    val keyed = remember(chat.blocks) { transcript.keyed(chat.blocks, chat.layout) }
    // Adjacent calls with one purpose fold into one card (spec/chat/tool-calls-grouped-by-purpose.md).
    // Folded, each turn's steps are one line that opens in place (the approval card still asks).
    val opening = computers.summaries.firstOrNull { it.id == vm.sessionId }?.firstUserText
        ?: chat.blocks.firstOrNull { it is Block.User }?.takeIf { chat.omittedMessages == 0 }?.let { (it as Block.User).text }
    val coding = remember(opening) { WorkingSteps.isCodingRequest(opening) }
    val showSteps = !workingSteps.folded(coding)
    var openTurns by remember(vm.sessionId) { mutableStateOf(setOf<String>()) }
    val rows = remember(keyed, showSteps, reasoning, chat.running, openTurns, chat.footers, chat.strategies) {
        transcript.rows(transcriptRows(keyed, showSteps, chat.running, openTurns, chat.footers, chat.strategies, reasoning))
    }
    // What the plan's line says. Waiting on the person or out of touch, nothing claims to be moving.
    val planSteps by vm.plan.collectAsStateWithLifecycle()
    val planMode by vm.planDisplay.collectAsStateWithLifecycle()
    val planEnding = com.nekko.protocol.AgentPlan.ending(chat.blocks, chat.footers)
    val planMoment = com.nekko.protocol.AgentPlan.moment(
        running = chat.running,
        held = chat.approval != null || chat.question != null || chat.compacting || chat.savedAt != null || chat.sendsLater != null || chat.blocked != null,
        ended = planEnding.takeIf { chat.error == null },
    )
    // The plan says Done for the last reply, so that reply's own line leaves it out.
    val doneOnPlan = planEnding?.id.takeIf {
        planMoment == com.nekko.protocol.AgentPlan.Moment.DONE && planSteps.isNotEmpty() && planMode != com.nekko.android.data.PlanDisplay.HIDDEN
    }
    // LazyColumn normally follows the first visible key. At the very top that
    // key belongs to the loading button, which disappears when the page arrives.
    var earlierAnchor by remember(list) { mutableStateOf<Pair<Any, Int>?>(null) }
    var shortFirstRow by remember(list) { mutableStateOf<String?>(null) }
    val omitted = chat.omittedMessages
    LaunchedEffect(list, omitted, chat.paged) {
        val anchor = earlierAnchor
        earlierAnchor = null
        if (chat.paged && anchor != null) {
            val index = rows.indexOfFirst { rowKey(it) == anchor.first }
            val header = if (omitted > 0) 1 else 0
            // A single short reply must occupy at least the removed button's height.
            if (header == 0 && index == 1) {
                shortFirstRow = rowKey(rows.first())
                androidx.compose.runtime.withFrameNanos { }
            }
            if (index >= 0) list.scrollToItem(index + header, -anchor.second)
        }
        if (chat.paged && omitted > 0) {
            // The old collector can still run after the next chat state arrives.
            // Only track the layout belonging to this page, not its replacement.
            androidx.compose.runtime.snapshotFlow { list.layoutInfo.visibleItemsInfo }.collect { visible ->
                val first = visible.firstOrNull() ?: return@collect
                // A turn's steps line and groups get a new key when earlier steps join them, so they can't hold the place.
                if (first.key == "omitted:$omitted" || !keepsKey(first.key)) {
                    earlierAnchor = (visible.firstOrNull { it.index > 0 && keepsKey(it.key) } ?: visible.getOrNull(1))?.let { it.key to it.offset }
                } else if (first.index > 0) earlierAnchor = null
            }
        }
    }
    // How each reply reads in its turn: a note, something left for you, or the reply (spec/chat/thinking-and-replies.md).
    val voices = remember(keyed, chat.running) { keyed.map { it.first }.zip(ReplyTopics.voices(chat.blocks, chat.running, transcript::midTurnVoice)).toMap() }

    if (showChanges && changesAllowed) {
        ChangesSheet(
            changesLoad.changes, changesLoad.error, onRefresh = vm::loadChanges, onDismiss = { showChanges = false },
            onAsk = { quote -> vm.quote(quote); showChanges = false },
        )
    }

    if (showRepos) com.nekko.android.ui.chat.RepositoriesSheet(vm.environment, onDismiss = { showRepos = false })
    if (showAudit) {
        AuditSheet(auditLoad.trail, auditLoad.error, onRefresh = vm::loadAudit, onDismiss = { showAudit = false })
    }

    // ⋮ → Rename, Pin, Archive, Chat mode: changes on the computer; a refusal is said in a toast.
    val chatAction: (String, suspend () -> Unit) -> Unit = { failed, action ->
        scope.launch {
            try {
                action()
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                android.widget.Toast.makeText(context, e.message?.takeIf { it.isNotBlank() } ?: failed, android.widget.Toast.LENGTH_LONG).show()
            }
        }
    }
    if (showRename) {
        RenameChatDialog(chat.title, onDismiss = { showRename = false }) { title ->
            showRename = false
            chatAction(res.getString(R.string.chats_rename_this_failed)) { vm.rename(title) }
        }
    }
    if (showMode) {
        val latest by rememberUpdatedState(chat)
        val modeActions = remember(vm) {
            ModeSheetActions(
                apply = { id, proof -> vm.applySavedMode(id, proof) },
                edit = { op, proof -> vm.editSavedModes(op, proof) },
                setApprovals = { mode, proof -> vm.setMode(mode, proof) },
                setRunOption = vm::setRunOption,
                stopReply = vm::stop,
                tools = vm::tools,
                setTool = { name, on -> vm.setTool(name, on, latest.disabledTools) },
                revokeTool = { tool -> vm.revokeAlwaysAllowed(tool, latest.allowedMcpTools) },
                forgetRecipient = { recipient -> vm.forgetRecipient(recipient, latest.knownRecipients) },
                setApproachSkill = { name, on -> vm.setApproachSkill(name, on, latest.approachSkills) },
                setSavedPrompt = { id, on -> vm.setSavedPrompt(id, on, latest.savedPromptIds) },
                setMcpServer = { id, on -> vm.setMcpServer(id, on, latest.disabledMcpServers) },
                setConnector = { kind, on -> vm.setConnector(kind, on, latest.disabledConnectors) },
                removeFolder = vm::removeFolder,
                setDefaultFolder = vm.repo::setDefaultWorkspace,
                environment = vm.environment,
                reload = { vm.refresh() },
            )
        }
        ModeSheet(vm.sessionId, chat, computers, modeActions, onStepUp = { modeStepUp = it }, onDismiss = { showMode = false })
    }
    modeStepUp?.let { pending ->
        StepUpSheet(vm.repo, pending, onDone = { modeStepUp = null }, onDismiss = { modeStepUp = null })
    }

    if (showVoiceSettings) {
        com.nekko.android.ui.chat.VoiceSettingsSheet(
            chat.voiceParams ?: com.nekko.protocol.VoiceChatParams(),
            isNew = chat.voiceParams == null,
            loadOptions = { vm.voiceOptions().also { voiceOptions = it } },
            onSave = vm::setVoiceParams,
            onDismiss = { showVoiceSettings = false },
            saved = com.nekko.android.ui.chat.SavedList(com.nekko.protocol.MediaConfiguration.forMode(configs.mediaConfigurations, com.nekko.protocol.MediaMode.VOICE), configs.defaultMediaConfigurations[com.nekko.protocol.MediaMode.VOICE]),
            onApply = vm::applyConfiguration,
            onSaveConfig = { name -> vm.repo.writeMediaConfigurations("mediaConfigurations:save", com.nekko.protocol.MediaConfiguration.saveArgs(vm.sessionId, com.nekko.protocol.MediaMode.VOICE, name)) },
            onDefault = { id -> vm.repo.writeMediaConfigurations("mediaConfigurations:setDefault", com.nekko.protocol.MediaConfiguration.setDefaultArgs(com.nekko.protocol.MediaMode.VOICE, id)) },
            onDelete = { id -> vm.repo.writeMediaConfigurations("mediaConfigurations:delete", com.nekko.protocol.MediaConfiguration.deleteArgs(id)) },
        )
    }
    if (showImageSettings && mediaMode != null) {
        com.nekko.android.ui.chat.MediaSettingsSheet(
            mediaMode,
            chat.imageParams ?: com.nekko.protocol.ImageChatParams(),
            hasPhoto = attach.state.photos.isNotEmpty(),
            enabled = online && !chat.running && (mediaMode == com.nekko.protocol.MediaMode.VIDEO || computers.imageGeneration),
            saved = com.nekko.android.ui.chat.SavedList(com.nekko.protocol.MediaConfiguration.forMode(configs.mediaConfigurations, mediaMode), configs.defaultMediaConfigurations[mediaMode]),
            loadModels = vm::imageModels,
            onSave = if (mediaMode == com.nekko.protocol.MediaMode.VIDEO) vm::setVideoParams else vm::setImageParams,
            onApply = vm::applyConfiguration,
            onSaveConfig = { name -> vm.repo.writeMediaConfigurations("mediaConfigurations:save", com.nekko.protocol.MediaConfiguration.saveArgs(vm.sessionId, mediaMode, name)) },
            onDefault = { id -> vm.repo.writeMediaConfigurations("mediaConfigurations:setDefault", com.nekko.protocol.MediaConfiguration.setDefaultArgs(mediaMode, id)) },
            onDelete = { id -> vm.repo.writeMediaConfigurations("mediaConfigurations:delete", com.nekko.protocol.MediaConfiguration.deleteArgs(id)) },
            onDismiss = { showImageSettings = false; mediaScope.launch { vm.setConfigurationsOpen(false) } },
        )
    }
    if (showModelEffort) {
        ChatModelPicker(vm, chat, computers, enabled = online) { showModelEffort = false }
    }
    val terminals by vm.terminalsOpen.collectAsStateWithLifecycle()
    terminals?.let { t ->
        val online by vm.online.collectAsStateWithLifecycle()
        TerminalsDialog(t, online, vm.computerName, onDismiss = vm::closeTerminals)
    }
    val preview by vm.previewOpen.collectAsStateWithLifecycle()
    preview?.let { o -> PreviewWindow(o.link, vm.sessionId, vm.repo.previews, onDismiss = vm::closePreview) }
    val files by vm.filesOpen.collectAsStateWithLifecycle()
    files?.let { f -> FilesDialog(f, vm.repo, onDismiss = vm::closeFiles) }
    val git by vm.gitOpen.collectAsStateWithLifecycle()
    git?.let { o -> GitDialog(o.git, onDismiss = { vm.closeGit(); prReads++ }, pr = o.pr) }
    if (showPrs) {
        PrSheet(
            prs, onDismiss = { showPrs = false; prReads++ },
            onGit = { pr -> showPrs = false; vm.openGit(pr) },
            onAsk = { text -> vm.send(text) },
        )
    }

    // Just started in New chat, its first message still on the way.
    val start = com.nekko.android.ui.chat.ChatStarts.of(vm.sessionId)
    // The message box's top edge in the window: only the glow reads it, while drawing.
    var boxTop by remember { mutableStateOf<Float?>(null) }
    Box(Modifier.fillMaxSize()) {
        // Paper that glows at both ends, brighter where the turn is (design v3); the bar and the box sit on it.
        com.nekko.android.ui.chat.ChatGlow(agentTurn = chat.running || (talkState.nekko && !talkState.paused), boxTop = { boxTop })
        Scaffold(
            containerColor = androidx.compose.ui.graphics.Color.Transparent,
            topBar = {
                Column(Modifier.onGloballyPositioned { barBottom = it.boundsInRoot().bottom }) {
                    CenterAlignedTopAppBar(
                        colors = TopAppBarDefaults.topAppBarColors(containerColor = androidx.compose.ui.graphics.Color.Transparent, scrolledContainerColor = androidx.compose.ui.graphics.Color.Transparent),
                        // A little shorter than the default, so the mode pill sits right under the title.
                        expandedHeight = 56.dp,
                        actions = {
                            NextUpButton()
                            if (changesAllowed && simple.shown("changes", changes = changedFiles > 0)) {
                                val filesChanged = if (changedFiles == 1) stringResource(R.string.simple_files_changed_one) else stringResource(R.string.simple_files_changed_other, changedFiles)
                                IconButton(onClick = { vm.loadChanges(); showChanges = true }, modifier = Modifier.testTag("chat.changes")) {
                                    BadgedBox(badge = { Badge(containerColor = p.accent, contentColor = p.accentInk) { Text("$changedFiles") } }) {
                                        Icon(Icons.Outlined.Difference, contentDescription = filesChanged)
                                    }
                                }
                            }
                            Box {
                                IconButton(onClick = { showMenu = true }, modifier = Modifier.testTag("chat.more")) {
                                    Icon(Icons.Outlined.MoreVert, contentDescription = stringResource(R.string.chats_more))
                                }
                                DropdownMenu(expanded = showMenu, onDismissRequest = { showMenu = false }) {
                                    // Simple / Advanced first, as on the iPhone (#2117): the pill holds only the gauges now.
                                    com.nekko.android.ui.simple.ModeMenuItems(onPicked = { showMenu = false })
                                    HorizontalDivider()
                                    if (showGit) DropdownMenuItem(
                                        text = { Text("Git") },
                                        leadingIcon = { Icon(Icons.Outlined.AccountTree, contentDescription = null) },
                                        onClick = { showMenu = false; vm.openGit() },
                                        enabled = chat.savedAt == null,
                                        modifier = Modifier.testTag("chat.git"),
                                    )
                                    DropdownMenuItem(
                                        text = { Text(stringResource(R.string.chats_files)) },
                                        leadingIcon = { Icon(Icons.Outlined.FolderOpen, contentDescription = null) },
                                        onClick = { showMenu = false; vm.openFiles() },
                                        enabled = chat.savedAt == null,
                                        modifier = Modifier.testTag("chat.files"),
                                    )
                                    DropdownMenuItem(
                                        text = { Text(stringResource(R.string.chats_terminals)) },
                                        leadingIcon = { Icon(Icons.Outlined.Terminal, contentDescription = null) },
                                        onClick = { showMenu = false; vm.openTerminals() },
                                        enabled = chat.savedAt == null,
                                        modifier = Modifier.testTag("chat.terminals"),
                                    )
                                    HorizontalDivider()
                                    if (simple.expert && simple.shown("asks")) DropdownMenuItem(
                                        text = { Text(stringResource(R.string.chats_chat_mode)) },
                                        leadingIcon = { Icon(Icons.Outlined.Shield, contentDescription = null) },
                                        onClick = { showMenu = false; showMode = true },
                                        enabled = online,
                                        modifier = Modifier.testTag("chat.toolMode"),
                                    )
                                    DropdownMenuItem(
                                        text = { Text(stringResource(R.string.chat_audit_trail)) },
                                        leadingIcon = { Icon(Icons.Outlined.Policy, contentDescription = null) },
                                        onClick = { showMenu = false; vm.loadAudit(); showAudit = true },
                                        enabled = online,
                                        modifier = Modifier.testTag("chat.audit"),
                                    )
                                    DropdownMenuItem(
                                        text = { Text(stringResource(R.string.chats_rename)) },
                                        leadingIcon = { Icon(Icons.Outlined.Edit, contentDescription = null) },
                                        onClick = { showMenu = false; showRename = true },
                                        enabled = online,
                                        modifier = Modifier.testTag("chat.rename"),
                                    )
                                    DropdownMenuItem(
                                        text = { Text(stringResource(if (pinned) R.string.chats_unpin else R.string.chats_pin)) },
                                        leadingIcon = { Icon(Icons.Outlined.PushPin, contentDescription = null) },
                                        onClick = { showMenu = false; chatAction(res.getString(R.string.chats_change_this_failed)) { vm.setPinned(!pinned) } },
                                        enabled = online,
                                        modifier = Modifier.testTag("chat.pin"),
                                    )
                                    DropdownMenuItem(
                                        text = { Text(stringResource(R.string.chat_copy_id)) },
                                        leadingIcon = { Icon(Icons.Outlined.ContentCopy, contentDescription = null) },
                                        onClick = {
                                            showMenu = false
                                            val clip = ClipData.newPlainText("Chat ID", vm.sessionId)
                                            scope.launch { clipboard.setClipEntry(ClipEntry(clip)) }
                                        },
                                        modifier = Modifier.testTag("chat.copyID"),
                                    )
                                    if (archivedAt == null) {
                                        DropdownMenuItem(
                                            text = { Text(stringResource(R.string.chats_archive)) },
                                            leadingIcon = { Icon(Icons.Outlined.Archive, contentDescription = null) },
                                            onClick = { showMenu = false; chatAction(res.getString(R.string.chats_archive_this_failed)) { vm.archive() } },
                                            enabled = online,
                                            modifier = Modifier.testTag("chat.archive"),
                                        )
                                    }
                                }
                            }
                            pane?.actions?.invoke(this)
                        },
                        navigationIcon = {
                            IconButton(onClick = onBack) {
                                Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = stringResource(R.string.chats_back))
                            }
                        },
                        title = {
                            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    // In a pane: the status dot, pulsing for a pending approval or question while the other pane has the keyboard.
                                    if (pane != null) {
                                        PaneStatusDot(waiting = chat.approval != null || chat.question != null, running = chat.running, pulse = !pane.focused)
                                    }
                                    // Nekko beside the title, as on the iPhone (#2117).
                                    com.nekko.android.ui.chat.ChatMascot(working = chat.running, pull = pullUp)
                                    Text(chat.title, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                }
                                // The computer and the chat's folder, as the design has them under the title (v3): the folder opens Files.
                                val folder = chat.workspaceId?.let { id -> computers.workspaces.firstOrNull { it.id == id }?.name ?: stringResource(R.string.chats_folder) }
                                val showSubtitle = simple.shown("ph-subtitle")
                                if (showSubtitle || folder != null) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                    if (showSubtitle) {
                                        Icon(Icons.Outlined.Computer, contentDescription = null, tint = p.inkFaint, modifier = Modifier.size(12.dp))
                                        Text(
                                            chat.subtitle,
                                            style = MaterialTheme.typography.bodySmall,
                                            color = p.inkFaint,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.weight(1f, fill = false),
                                        )
                                    }
                                    if (folder != null) {
                                        if (showSubtitle) Text("·", style = MaterialTheme.typography.bodySmall, color = p.inkFaint)
                                        Row(
                                            Modifier.clickable(enabled = chat.savedAt == null, role = Role.Button, onClick = vm::openFiles).testTag(ModeLineTags.FOLDER),
                                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp),
                                        ) {
                                            Icon(Icons.Outlined.FolderOpen, contentDescription = null, tint = p.inkFaint, modifier = Modifier.size(12.dp))
                                            Text(folder, style = MaterialTheme.typography.bodySmall, color = p.inkFaint, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        }
                                    }
                                }
                            }
                        },
                    )
                }
            },
        ) { padding ->
            val header = padding.calculateTopPadding()
            val transcript: @Composable (Modifier, androidx.compose.ui.unit.Dp) -> Unit = { transcriptModifier, tail ->
                Box(transcriptModifier.nextUpPull().testTag("chat.transcript").onGloballyPositioned { floor = it.boundsInRoot().bottom; places.page = it.boundsInRoot() }) {
                    val top = pill.topInset(simple.pill, otherwise = HeaderFade.TOP_ROOM) + com.nekko.android.ui.chat.ReadingLine.TOP_DP.dp
                    com.nekko.android.ui.chat.ChatStartStage(start, arrived = keyed.any { it.second is Block.User }, PaddingValues(start = 16.dp, end = 16.dp, top = top)) { Box(Modifier.fillMaxSize()) { when {
                        !chat.ready -> TranscriptSkeleton(Modifier.padding(horizontal = 16.dp, vertical = 20.dp))
                        keyed.isEmpty() && chat.error == null -> Text(
                            stringResource(R.string.chats_chat_empty),
                            style = MaterialTheme.typography.bodyLarge,
                            color = p.inkSoft,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.align(Alignment.Center).padding(horizontal = 24.dp, vertical = 32.dp),
                        )
                        else -> LazyColumn(
                            state = list,
                            // The chat runs up behind the header, where it blurs and fades out; the fade stays put while Nekko lifts the page.
                            modifier = Modifier.underHeader(header).fillMaxSize().headerBlurFade(header).nekkoPage(pullUp).nestedScroll(follow).nestedScroll(pullUp.connection).nestedScroll(pill.scroll),
                            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = tail, top = header + top),
                            verticalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            if (chat.omittedMessages > 0) {
                                item(key = "omitted:${chat.omittedMessages}") {
                                    if (chat.paged) {
                                        TextButton(onClick = vm::loadEarlier, enabled = !chat.loadingEarlier, modifier = Modifier.fillMaxWidth()) {
                                            Text(stringResource(when {
                                                chat.loadingEarlier -> R.string.chats_loading_earlier
                                                chat.earlierFailed -> R.string.chats_retry_earlier
                                                else -> R.string.chats_load_earlier
                                            }))
                                        }
                                    } else Text(
                                        if (chat.omittedMessages == 1) stringResource(R.string.chats_omitted_one)
                                        else stringResource(R.string.chats_omitted_other, chat.omittedMessages),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = p.inkFaint,
                                        textAlign = TextAlign.Center,
                                        modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
                                    )
                                }
                            }
                            itemsIndexed(rows, key = { _, row -> rowKey(row) }) { _, row ->
                                val run = (row as? TranscriptRow.Run)?.run
                                // Watch chips and subagent rows read the chat's watches and child chats.
                                CompositionLocalProvider(LocalAgentContext provides agentContext, com.nekko.android.ui.chat.LocalSessionPhoto provides vm::photo, com.nekko.android.ui.chat.LocalEditPicture provides vm::editPicture, com.nekko.android.ui.chat.LocalVoiceFiles provides voiceFiles, com.nekko.android.ui.chat.LocalVoiceOptions provides voiceOptions, com.nekko.android.ui.chat.LocalVoiceRedo provides voiceRedo) {
                                    when {
                                        // A finished reply's metrics and, when it completed, its check (#2112).
                                        row is TranscriptRow.Strategy -> com.nekko.android.ui.chat.TurnStrategyRow(row.strategy)
                                        row is TranscriptRow.Footer -> com.nekko.android.ui.chat.TurnDetailsRow(row.details, showsStatus = row.details.id != doneOnPlan)
                                        row is TranscriptRow.Steps -> StepsLine(row.steps.steps, row.steps.running, row.steps.durationMs, row.steps.open) {
                                            openTurns = if (row.steps.open) openTurns - row.steps.turn else openTurns + row.steps.turn
                                        }
                                        run is PurposeRun.Single -> {
                                            val block = run.item.second
                                            // Long press: Copy, and fork the chat from a saved message.
                                            val fork = forkAction(block)
                                            // In a pane a message can be dragged into the other pane's message box.
                                            // A reply's links to files and loopback pages open previews from the computer (AN-35).
                                            // What was said after a reply ends its secure-run card; nothing runs from an archived chat.
                                            val said = remember(block, chat.blocks, chat.takesSecureRuns, archivedAt) {
                                                if (chat.takesSecureRuns && archivedAt == null && block is Block.Assistant && !block.streaming && "secure-run" in block.text.lowercase()) {
                                                    SecureRun.saidAfter(chat.blocks, block.id)
                                                } else null
                                            }
                                            CompositionLocalProvider(LocalChatPreviews provides previews, com.nekko.android.ui.chat.LocalSecureRunReplies provides said) {
                                                val thoughts = reasoning && (row as TranscriptRow.Run).stepsOpen
                                                val voice = voices[run.item.first]
                                                val pad = shortFirstRow == run.item.first
                                                if (pane == null && !pad) BlockView(block, fork, voice, thoughts) else {
                                                    val source = if (pane == null) Modifier else Modifier.messageDragSource(block, vm.sessionId)
                                                    Box(if (pad) source.heightIn(min = 48.dp) else source) {
                                                        BlockView(block, fork, voice, thoughts)
                                                    }
                                                }
                                            }
                                        }
                                        run is PurposeRun.Group -> {
                                            val blocks = run.items.map { it.second }
                                            // Consecutive delegations read as one group, as on the desktop.
                                            if (allSubagents(blocks)) SubagentGroup(blocks.filterIsInstance<Block.Tool>(), agentContext)
                                            else PurposeGroupCard(run.purpose, blocks, run.calls)
                                        }
                                    }
                                }
                            }
                            item(key = "footer") {
                                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    // A compaction holds the whole turn until it ends, however long it takes (as on the desktop).
                                    if (chat.compacting) {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                                            modifier = Modifier.heightIn(min = 48.dp).semantics(mergeDescendants = true) {},
                                        ) {
                                            CircularProgressIndicator(color = p.inkSoft, strokeWidth = 2.dp, modifier = Modifier.size(16.dp))
                                            Text(stringResource(R.string.chat_compacting), style = MaterialTheme.typography.bodySmall, color = p.inkSoft)
                                        }
                                    }
                                    chat.compactionError?.let { Notice(stringResource(R.string.chat_compaction_failed, it), Tone.WARNING) }
                                    chat.error?.let { Notice(it, Tone.DANGER) }
                                    // Why the last reply ended early, and the way on (#5593).
                                    chat.stopped?.let { stopped ->
                                        val here = chat.canCarryOn && archivedAt == null
                                        com.nekko.android.ui.chat.StoppedReplyCard(
                                            stopped, chat.optionsChanged, chat.promptToEdit,
                                            onResume = if (here) vm::resume else null,
                                            onEdit = if (here) vm::editPrompt else null,
                                            loadLimits = { chat.providerId?.let { vm.providerLimits(it) } },
                                        )
                                    }
                                    val rate = chat.rate
                                    // The last reply's own line already gives its speed.
                                    if (!chat.running && rate != null && chat.footers.isEmpty()) {
                                        Text(
                                            stringResource(R.string.chats_tokens_per_second, String.format(Locale.US, "%.1f", rate)),
                                            style = MaterialTheme.typography.bodySmall,
                                            color = p.inkFaint,
                                        )
                                    }
                                    // The GitHub star ask under the 10th and 50th reply, never over a question, an approval, a failure or a saved copy.
                                    val starShows = starCard != ChatViewModel.StarCard.NONE && !chat.running && chat.question == null &&
                                        chat.approval == null && chat.error == null && chat.stopped == null && chat.savedAt == null && archivedAt == null
                                    AnimatedVisibility(starShows, enter = fadeIn(tween(200)) + expandVertically(tween(200)), exit = fadeOut(tween(150)) + shrinkVertically(tween(150))) {
                                        StarAskCard(
                                            thanked = starCard == ChatViewModel.StarCard.THANKS,
                                            onStar = vm::starred,
                                            onLater = { vm.closeStarAsk() },
                                            onNever = { vm.closeStarAsk(forever = true) },
                                            onClose = { vm.closeStarAsk() },
                                        )
                                    }
                                    // The agent's plan is the last line of the chat, after the activity row and the reply.
                                    androidx.compose.runtime.key(vm.sessionId) { com.nekko.android.ui.chat.PlanLine(planSteps, planMode, moment = planMoment) }
                                }
                            }
                        }
                    } } }
                    ScrollToLatest(follow, hasMessages = chat.ready && keyed.isNotEmpty(), modifier = Modifier.align(Alignment.BottomCenter))
                }
            }
            val controls: @Composable () -> Unit = {
                // Answers and approvals kept until the computer takes them (#2497); their cards step aside meanwhile.
                val responses by vm.responses.collectAsStateWithLifecycle()
                // Only what hasn't gone yet: a sent one leaves (the chat shows what came of it), so it
                // never crowds out the next card's buttons.
                val unsent = responses.filter { it.unsent }
                unsent.forEach { m ->
                    com.nekko.android.ui.chat.ResponseMessageRow(m, onRetry = { vm.retryResponse(m.id) }, onCancel = { vm.cancelResponse(m.id) })
                }
                val allowWords = stringResource(R.string.response_allow)
                val denyWords = stringResource(R.string.response_deny)
                vm.shownApproval(chat.approval)?.let { a ->
                    ApprovalCard(a, onDecide = { ok -> vm.approve(ok) { yes, tool -> (if (yes) allowWords else denyWords).format(tool) } }, onAlwaysAllow = {
                        try {
                            vm.alwaysAllowTool()
                        } catch (e: RelayException) {
                            // A second factor first (SK-7): the sheet asks, then saves and allows; the card stays meanwhile.
                            if (e.refusal?.asksForStepUp != true) throw e
                            modeStepUp = PendingStepUp(res.getString(R.string.chats_tool_step_up, computerName, a.call.name)) { proof -> vm.alwaysAllowTool(proof) }
                        }
                    }, startAlways = alwaysNow == a.call.id, onStartedAlways = { alwaysNow = null })
                }
                vm.shownQuestion(chat.question)?.let { QuestionCard(it, onAnswer = vm::answer, environment = vm.environment) }
                val waiting by vm.waiting.collectAsStateWithLifecycle()
                // With no card in the way Nekko stands on the message box, and the quiet lines over it fade for him.
                val clear = unsent.isEmpty() && vm.shownApproval(chat.approval) == null && vm.shownQuestion(chat.question) == null &&
                    waiting.isEmpty() && archivedAt == null && pane?.tabletop == null
                if (!clear) androidx.compose.runtime.SideEffect { places.box = null }
                Column(Modifier.givesWayToNekko(pullUp, clear)) {
                    com.nekko.android.ui.chat.WatcherLines(watches, onCancel = vm::cancelWatch)
                    prs.firstOrNull()?.takeIf { simple.shown("pr-status", pr = true) }?.let { pr -> PrChip(pr) { showPrs = true } }
                }
                // An archived chat reads like the desktop's: no message box until it is restored.
                if (archivedAt != null && !chat.running) ArchivedBar(
                    restoring = restoring,
                    error = restoreError,
                    onRestore = {
                        restoring = true
                        restoreError = null
                        scope.launch {
                            try {
                                vm.restore()
                            } catch (e: kotlinx.coroutines.CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                restoreError = e.message?.takeIf { it.isNotBlank() } ?: res.getString(R.string.chats_restore_this_failed)
                            } finally {
                                restoring = false
                            }
                        }
                    },
                    modifier = Modifier.navigationBarsPadding(),
                ) else Column(Modifier.navigationBarsPadding()) {
                    if (!simple.expert && savings != null && !longChatDismissed) {
                        Box(Modifier.givesWayToNekko(pullUp, clear)) { LongChatNudge(
                            savings,
                            onStartFresh = onStartFresh?.let { go -> { go(chat.providerId?.let { pr -> chat.modelId?.let { ModelPick(pr, it) } }) } },
                            onDismiss = { longChatDismissed = true },
                        ) }
                    }
                    val sendingId by vm.sendingId.collectAsStateWithLifecycle()
                    val refusal by vm.refusal.collectAsStateWithLifecycle()
                    // Out of reach or turned down: the chat's own notes say so, and the message is back in their hands.
                    LaunchedEffect(online, refusal, chat.error) {
                        if (!online || refusal != null || chat.error != null) com.nekko.android.ui.chat.ChatStarts.end(vm.sessionId)
                    }
                    // Delivered: read the chat now, or the first message would be missing (and the reply held back) until
                    // the turn ends. If the computer still doesn't list it, show the chat as it is.
                    val told = chat.ready && keyed.any { it.second is Block.User }
                    LaunchedEffect(start?.sessionId, waiting.isEmpty(), told) {
                        if (start == null || told || waiting.isNotEmpty()) return@LaunchedEffect
                        repeat(5) { vm.refresh(); kotlinx.coroutines.delay(1_000) }
                        com.nekko.android.ui.chat.ChatStarts.end(vm.sessionId)
                    }
                    val restore by vm.restore.collectAsStateWithLifecycle()
                    Column(Modifier.givesWayToNekko(pullUp, clear).padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        // The phone's saved copy (OF-5): read-only until the computer answers.
                        chat.savedAt?.let { at ->
                            Text(
                                savedCopyNote(at, computerName, template = stringResource(R.string.chats_saved_copy_note)),
                                style = MaterialTheme.typography.bodySmall,
                                color = p.inkSoft,
                                modifier = Modifier.padding(horizontal = 4.dp, vertical = 2.dp).testTag("chat.savedCopy"),
                            )
                        }
                        // The first message is on its way to the top, so it does not wait down here too.
                        if (start == null) WaitingList(waiting, sendingId, online, onEdit = { id -> if (vm.editWaiting(id)) onNewChat?.invoke() }, onDelete = vm::deleteWaiting, onSendNow = vm::sendWaitingNow)
                        refusal?.let { RefusalNote(it, onDismiss = vm::dismissRefusal) }
                        // Always there while the provider reports limits, quiet until they near (#2950, the iPhone's #2923).
                        if (chat.chatType != "image" && !isVoice && chat.savedAt == null) {
                            com.nekko.android.ui.chat.ComputerLimitLine(
                                vm.repo, chat.providerId, Modifier.padding(horizontal = 4.dp),
                                provider = computers.providers.firstOrNull { it.id == chat.providerId }, modelId = chat.modelId,
                            ) { showModelEffort = true }
                        }
                        chat.sendsLater?.takeIf { chat.blocked == null }?.let {
                            Text(it, style = MaterialTheme.typography.bodySmall, color = p.inkSoft, modifier = Modifier.padding(horizontal = 4.dp).testTag("composer.sendsLater"))
                        }
                    }
                    // A small button over the transcript's bottom edge, only while the keyboard is open (#4028).
                    com.nekko.android.ui.chat.FloatingKeyboardDismiss()
                    val suggestion by vm.suggestion.collectAsStateWithLifecycle()
                    val showReusable = online && vm.ownsRoute() && chat.chatType != "image" && chat.chatType != "video" && !isVoice
                    Composer(
                        draftKey = vm.composerKey,
                        restore = restore,
                        onRestored = vm::restored,
                        sendsLater = chat.sendsLater,
                        privacyMarks = chat.privacyMarks,
                        onDraftPause = vm::previewPrivacy,
                        suggestion = suggestion.takeIf { chat.chatType != "image" && !isVoice },
                        // A fork's prompt, else what was typed here last time (the saved draft).
                        initialText = initialDraft ?: vm.savedDraft.text.ifEmpty { null },
                        initialSkill = vm.savedDraft.skill.takeIf { initialDraft == null && chat.chatType != "image" && chat.chatType != "video" && !isVoice },
                        onDraftChange = vm::draftChanged,
                        running = chat.running,
                        blocked = chat.blocked,
                        queued = chat.queued,
                        sendsWithoutWords = isVoice && com.nekko.protocol.Uploads.candidates(chat.attachedPaths, chat.voiceParams?.task ?: com.nekko.protocol.VoiceTask.NARRATE).isNotEmpty(),
                        onSend = { text, skill, images -> vm.send(text, skill, images) },
                        onStop = vm::stop,
                        // In a pane, text dragged from the other pane lands here (never sent by itself).
                        modifier = (if (pane == null) Modifier else Modifier.messageDropTarget(vm.sessionId, vm::quote))
                            .onGloballyPositioned {
                                boxTop = it.positionInWindow().y
                                // The box starts 8 dp into the composer.
                                places.box = if (clear) it.boundsInRoot().top + 8 * screenDensity else null
                            },
                        mic = mic,
                        skills = if (showReusable) chat.skills else emptyList(),
                        reusableAvailable = vm::canPickReusable,
                        insert = insert,
                        onInserted = vm::inserted,
                        // Keep a restored tray removable, but never offer new image attachments.
                        // Image chats take photos too: attached, they are what the picture is made from (#2230).
                        attach = attach,
                        prompts = if (showReusable) prompts else emptyList(),
                        queuedPrompts = chat.queuedPrompts,
                        onEditQueued = vm::editQueued,
                        onInterrupt = vm::interruptQueued,
                        // The desktop's create rows at the top of + (#4030): Agent, Photo, Video, Terminal.
                        create = com.nekko.android.ui.chat.CreateRows(
                            onAgent = onNewChat,
                            onPhoto = onNewKind?.let { go -> { go(com.nekko.protocol.NewChatKind.PHOTO) } },
                            onVideo = onNewKind?.let { go -> { go(com.nekko.protocol.NewChatKind.VIDEO) } },
                            onVoice = onNewKind?.let { go -> { go(com.nekko.protocol.NewChatKind.VOICE) } },
                            onTerminal = vm::openTerminals,
                        ),
                        onAddRepository = { showRepos = true },
                        onVoiceConversation = if (dictationOn && chat.chatType != "image") ({ mic?.onTalk?.invoke { showVoiceConversation = true } ?: run { showVoiceConversation = true } }) else null,
                        talkActive = showVoiceConversation || talkRunning,
                        aboveBox = chat.interpret?.takeIf { !showVoiceConversation && !talkRunning && chat.chatType != "image" }?.let { pair ->
                            { com.nekko.android.voice.InterpretChip(pair, onStop = { scope.launch { runCatching { vm.setInterpret(null) } } }) }
                        },
                        voiceControls = if (chat.chatType == "image") null else { composer ->
                            com.nekko.android.voice.ChatVoiceControls(
                                vm, dictationOn, focused, composer,
                                showVoiceConversation, { showVoiceConversation = false }, onOpenChat, onNewChat, onSettings,
                                dictation = dictationCommands,
                            )
                        },
                        modeChip = if (chat.savedAt != null) null else ({
                            com.nekko.android.ui.chat.ComposerModeChip(
                                com.nekko.protocol.NewChatKind.ofChatType(chat.chatType), "chat",
                                enabled = online && !chat.running && !changingMode,
                            ) { kind ->
                                changingMode = true
                                chatAction(res.getString(R.string.chat_change_failed)) {
                                    try {
                                        vm.setChatType(kind)
                                        if (kind == com.nekko.protocol.NewChatKind.VOICE) showVoiceSettings = true
                                        else if (kind != com.nekko.protocol.NewChatKind.AGENT) showImageSettings = true
                                    } finally {
                                        changingMode = false
                                    }
                                }
                            }
                        }),
                        // The row on the shelf (#5418): a Voice, Photo or Video chat's own settings, or the configuration
                        // and the model. It stays enabled while a reply runs.
                        footer = {
                            val count: (@Composable () -> Unit)? = if (simple.shown("context")) ({
                                val draftTokens by vm.draftTokens.collectAsStateWithLifecycle()
                                ContextCount(chat.contextGauge(draftTokens))
                            }) else null
                            if (isVoice) com.nekko.android.ui.chat.ShelfRow {
                                TextButton(onClick = { showVoiceSettings = true }, modifier = Modifier.testTag("voicechat.settings")) {
                                    Text(com.nekko.android.ui.chat.voiceSummary(chat.voiceParams, voiceOptions), maxLines = 1, overflow = TextOverflow.Ellipsis)
                                }
                                com.nekko.android.ui.chat.VoiceUploadChip(chat.voiceParams?.task ?: com.nekko.protocol.VoiceTask.NARRATE, chat.attachedPaths, chat.voiceUpload, vm::chooseUpload)
                            }
                            if (mediaMode != null) com.nekko.android.ui.chat.ShelfRow {
                                val summary = com.nekko.android.ui.chat.mediaSummary(chat.imageParams, mediaModels)
                                TextButton(onClick = { showImageSettings = true; mediaScope.launch { vm.setConfigurationsOpen(true) } }, modifier = Modifier.testTag(if (mediaMode == com.nekko.protocol.MediaMode.VIDEO) "video.settings" else "image.settings")) {
                                    Text(stringResource(R.string.media_chip, summary), maxLines = 1, overflow = TextOverflow.Ellipsis)
                                }
                            }
                            if (chat.chatType != "image" && !isVoice) {
                                val provider = computers.providers.firstOrNull { it.id == chat.providerId }
                                ModeLine(
                                    state = chat.modeState,
                                    approvals = chat.mode ?: computers.pcSettings.effectiveMode,
                                    model = com.nekko.android.ui.chat.ModelChipState(
                                        if (chat.automaticModel) stringResource(R.string.picker_auto) else chat.modelName,
                                        levels = computers.models.catalogEffort(chat.providerId, chat.modelId)?.levels.orEmpty(),
                                        effort = chat.modeState?.current?.effort,
                                        usage = com.nekko.protocol.LimitLine.tightest(chat.providerId?.let { computers.limits[it] }, chat.modelId),
                                        provider = provider?.let(com.nekko.protocol.ProviderAccounts::shortName),
                                    ),
                                    modeOpen = showMode, modelOpen = showModelEffort, enabled = online,
                                    onMode = { showMode = true }, onModel = { showModelEffort = true },
                                    context = count,
                                )
                            }
                        },
                    )
                }
            }
            ChatColumns(top = header, tabletop = pane?.tabletop, transcript = transcript, controls = controls)
        }
        com.nekko.android.ui.chat.NekkoUnderPage(pullUp, places)
        // The mode pill floats over the chat; tapping its gauges opens the agent's details.
        ModePill(
            pill, barBottom, floor,
            gauges = if (showHardware) { vertical, open -> MiniMonitor(hardware, onOpen = open, compact = pane != null, vertical = vertical, modelName = vm::modelName) } else null,
            details = { AgentDetails(hardware, chat, computerName, vm::modelName, vm.hardware::unload, vm.hardware.actions) },
        )
    }
}

/** The model picker for an open chat (#5573): what is picked is saved to the chat at once, and a refusal shows in the sheet. */
@Composable
private fun ChatModelPicker(vm: ChatViewModel, chat: ChatUi, computers: com.nekko.android.data.ComputersState, enabled: Boolean, onDismiss: () -> Unit) {
    val scope = rememberCoroutineScope()
    val failed = stringResource(R.string.chat_change_failed)
    var saving by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf<com.nekko.protocol.Effort?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    fun save(effort: com.nekko.protocol.Effort? = null, pick: ModelPick? = null) {
        if (saving) return
        saving = true
        busy = effort
        error = null
        scope.launch {
            try {
                vm.setOptions(pick?.providerId, pick?.modelId, effort)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                error = e.message?.takeIf { it.isNotBlank() } ?: failed
            } finally {
                saving = false
                busy = null
            }
        }
    }
    val current = chat.providerId?.let { p -> chat.modelId?.let { ModelPick(p, it) } }
    ModelPickerSheet(
        computers, current, chat.modeState?.current?.effort,
        onPick = { if (it != current) save(pick = it) },
        onEffort = { save(effort = it) },
        onLoad = { force -> vm.repo.loadPicker(force) },
        setup = vm.repo::modelSetup,
        onDismiss = onDismiss, busy = busy, enabled = enabled && !saving, error = error,
    )
}

/** A chat pane's status dot: waiting on the owner (pulsing while the other pane has the keyboard), working, or idle (none). */
@Composable
private fun PaneStatusDot(waiting: Boolean, running: Boolean, pulse: Boolean) {
    if (!waiting && !running) return
    val alpha = if (waiting && pulse) {
        val t = rememberInfiniteTransition(label = "pane-dot")
        t.animateFloat(1f, 0.3f, infiniteRepeatable(tween(700), RepeatMode.Reverse), label = "pane-dot-alpha").value
    } else {
        1f
    }
    Dot(if (waiting) Tone.WARNING else Tone.ACCENT, Modifier.alpha(alpha))
}

/** What a dragged message carries: its text, as plain text another pane's message box takes. */
internal fun dragText(block: Block): String = when (block) {
    is Block.User -> block.text
    is Block.Compaction -> block.summary
    is Block.Assistant -> block.text
    is Block.Tool -> block.label
}

/**
 * Long-press a message in a pane and drag it: its text goes as plain text. The
 * chat's id rides along as the local state, so dropping on its own pane does nothing.
 */
@OptIn(ExperimentalFoundationApi::class)
private fun Modifier.messageDragSource(block: Block, sessionId: String): Modifier = dragAndDropSource { _ ->
    val text = dragText(block)
    if (text.isBlank()) null else DragAndDropTransferData(ClipData.newPlainText("Message", text), localState = sessionId)
}

/**
 * The message box as a drop target for text dragged from the other pane: the text is
 * added after what is typed ([ChatViewModel.quote]) and never sent by a drop.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun Modifier.messageDropTarget(sessionId: String, onText: (String) -> Unit): Modifier {
    val current by rememberUpdatedState(onText)
    val target = remember(sessionId) {
        object : DragAndDropTarget {
            override fun onDrop(event: DragAndDropEvent): Boolean {
                val drag = event.toAndroidDragEvent()
                if (drag.localState == sessionId) return false
                val clip = drag.clipData ?: return false
                val text = (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).text?.toString() }.joinToString("\n").trim()
                if (text.isEmpty()) return false
                current(text)
                return true
            }
        }
    }
    return dragAndDropTarget(
        shouldStartDragAndDrop = { e -> e.mimeTypes().any { it == ClipDescription.MIMETYPE_TEXT_PLAIN || it.startsWith("text/") } },
        target = target,
    )
}

/** In place of the message box for an archived chat: say so, and offer Restore. */
@Composable
private fun ArchivedBar(restoring: Boolean, error: String?, onRestore: () -> Unit, modifier: Modifier = Modifier) {
    val p = Nekko.palette
    Column(
        modifier.fillMaxWidth().background(p.surface).padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        error?.let { Notice(it, Tone.DANGER) }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Icon(Icons.Outlined.Archive, contentDescription = null, tint = p.inkSoft, modifier = Modifier.size(16.dp))
            Text(
                stringResource(R.string.chats_archived_bar),
                style = MaterialTheme.typography.bodyMedium,
                color = p.inkSoft,
                modifier = Modifier.weight(1f),
            )
            Button(onClick = onRestore, enabled = !restoring) { Text(stringResource(if (restoring) R.string.chats_restoring else R.string.chats_restore)) }
        }
    }
}

/**
 * The composer's microphone: asks for RECORD_AUDIO the first time it is
 * tapped (Android shows its own prompt), then starts or stops dictation.
 */
@Composable
internal fun rememberMic(
    d: DictationController?,
    updates: kotlinx.coroutines.flow.Flow<*>? = null,
    /** Routes the words through the chat's voice commands ("Nekko, send"); else they are typed. */
    commands: com.nekko.android.voice.DictationCommands? = null,
    authorized: () -> Boolean = { true },
): MicUi? {
    if (d == null) return null
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val lifecycle = owner.lifecycle
    val lock = LocalAppLock.current
    val scope = rememberCoroutineScope()
    val token = remember(d, owner) { Any() }
    val currentAuthorization by rememberUpdatedState(authorized)
    fun allowed() = currentAuthorization() && lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) && lock?.locked != true && lock?.covered?.value != true
    val state by d.state.collectAsStateWithLifecycle()
    val error by d.error.collectAsStateWithLifecycle()
    // The first time, a sheet explains voice and asks for nothing; Start talking asks for the microphone and starts.
    val gate = com.nekko.android.voice.rememberVoiceGate(
        prefs = com.nekko.android.ui.security.LocalPhonePrefs.current,
        computerName = d.computerName(),
        computerReady = { d.computerReady() },
        allowed = { allowed() },
        onDenied = { d.denied() },
    )
    val safety = remember(d, owner) { com.nekko.android.voice.VoiceSafety(context, owner) { com.nekko.android.voice.VoiceAudioOwner.release(token); d.cancel() } }
    DisposableEffect(d, lifecycle, lock, scope) {
        val dispose = observeMicLifecycle(d, lifecycle, lock, scope) { com.nekko.android.voice.VoiceAudioOwner.release(token) }
        safety.start()
        val authorityJob = scope.launch(start = CoroutineStart.UNDISPATCHED) {
            updates?.collect { if (!allowed()) { com.nekko.android.voice.VoiceAudioOwner.release(token); d.cancel() } }
        }
        onDispose { authorityJob.cancel(); dispose(); safety.close(); com.nekko.android.voice.VoiceAudioOwner.release(token) }
    }
    LaunchedEffect(allowed()) { if (!allowed()) { com.nekko.android.voice.VoiceAudioOwner.release(token); d.cancel() } }
    return MicUi(state, error, d.computerName(), onCancel = { com.nekko.android.voice.VoiceAudioOwner.release(token); d.cancel() }, onTalk = { start -> if (allowed()) gate.talk(start) }, onFinish = { d.finish() && allowed() }, maySend = { allowed() }, onTap = { onText ->
        if (allowed()) {
            // Tap mode (the iPhone's): listens until Stop, each pause's words as they come. Stopping needs no permission.
            if (d.state.value !is com.nekko.android.voice.MicState.Idle) {
                // Stop: keep whoever holds the microphone, or taking it back would cancel and restart.
                d.toggle(continuous = true) { }
                return@MicUi
            }
            gate.start {
                // Starting, the chat's voice controls take the microphone so "Nekko, ..." commands in the words run;
                // without them the words are typed.
                val sink = commands?.start()
                if (sink == null) com.nekko.android.voice.VoiceAudioOwner.claim(token) { d.cancel() }
                d.toggle(continuous = true, settle = { sink?.settle() ?: true }) { words ->
                    when {
                        !allowed() -> d.cancel()
                        sink != null -> sink.enqueue(words)
                        com.nekko.android.voice.VoiceAudioOwner.owns(token) -> onText(words)
                    }
                }
            }
        }
    })
}

/** LockGate keeps the chat composed, so disposal alone cannot protect the microphone. */
internal fun observeMicLifecycle(
    d: DictationController,
    lifecycle: Lifecycle,
    lock: AppLock?,
    scope: CoroutineScope,
    clearPending: () -> Unit,
): () -> Unit {
    val cancel = {
        clearPending()
        d.cancel()
    }
    val observer = LifecycleEventObserver { _, event ->
        if (event == Lifecycle.Event.ON_STOP) cancel()
    }
    lifecycle.addObserver(observer)
    if (!lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) cancel()
    // Deliberately not lifecycle-aware: locking must cancel even while the chat is stopped.
    val lockJob = scope.launch(start = CoroutineStart.UNDISPATCHED) {
        lock?.status?.collect { if (it.locked) cancel() }
    }
    val coverJob = scope.launch(start = CoroutineStart.UNDISPATCHED) {
        lock?.covered?.collect { if (it) cancel() }
    }
    return {
        lifecycle.removeObserver(observer)
        lockJob.cancel()
        coverJob.cancel()
        cancel()
    }
}

/**
 * The **+** menu's photos: the system photo picker (no storage permission) and
 * the phone's camera app writing one shot into the cache through a
 * FileProvider (no CAMERA permission). The shot is deleted once it is read;
 * photos only ever live in memory. Both trips out of the app are announced to
 * the app lock, so coming back doesn't ask to unlock.
 */
@Composable
private fun rememberAttach(vm: ChatViewModel, recordings: Boolean = false, note: (@Composable () -> Unit)? = null): AttachUi {
    val context = LocalContext.current
    val res = LocalResources.current
    val lock = LocalAppLock.current
    val state by vm.photos.state.collectAsStateWithLifecycle()
    val clips by vm.clips.state.collectAsStateWithLifecycle()
    // Where the camera app was asked to write; survives the activity being recreated meanwhile.
    var shot by rememberSaveable { mutableStateOf<String?>(null) }
    // Photos and videos (#2777): photos stay on the phone until Send, videos go to the computer at once.
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(PhotoTray.MAX_PHOTOS + com.nekko.android.chat.ClipTray.MAX_CLIPS)) { uris ->
        lock?.returned()
        vm.addMedia(context.contentResolver, uris)
    }
    // A Voice chat attaches recordings and videos: any audio or video file, sent to the computer at once.
    val pickRecordings = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        lock?.returned()
        vm.addRecordings(context.contentResolver, uris)
    }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        lock?.returned()
        val path = shot ?: return@rememberLauncherForActivityResult
        shot = null
        val file = File(path)
        if (ok && file.length() > 0) {
            vm.addPhotos(context.contentResolver, listOf(cameraUri(context, file))) { file.delete() }
        } else {
            file.delete()
        }
    }
    val hasCamera = remember { context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY) }
    return AttachUi(
        state = state,
        onPickFiles = {
            lock?.expectReturn()
            if (recordings) pickRecordings.launch(arrayOf("audio/*", "video/*", "text/*", "text/markdown", "text/x-markdown", "application/x-markdown"))
            else pick.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo))
        },
        recordings = recordings,
        note = note,
        onTakePhoto = if (!hasCamera || recordings) null else {
            {
                val dir = File(context.cacheDir, "camera").apply { mkdirs() }
                dir.listFiles()?.forEach { it.delete() } // a shot left by an interrupted trip
                val file = File(dir, "shot-${System.currentTimeMillis()}.jpg")
                shot = file.path
                lock?.expectReturn()
                try {
                    camera.launch(cameraUri(context, file))
                } catch (_: ActivityNotFoundException) {
                    lock?.returned()
                    shot = null
                    vm.photos.begin(1)
                    vm.photos.failed(res.getString(R.string.chats_no_camera))
                }
            }
        },
        onRemove = vm.photos::remove,
        take = vm.photos::take,
        restore = vm.photos::restore,
        clearError = { vm.photos.clearError(); vm.clips.clearError() },
        clips = clips,
        onRemoveClip = vm::removeClip,
        onPasteImages = { uris -> vm.addPhotos(context.contentResolver, uris) },
    )
}

private fun cameraUri(context: Context, file: File): Uri =
    FileProvider.getUriForFile(context, "${context.packageName}.photos", file)

/** A transcript row: a message or a purpose group, or one turn's folded steps. */
internal sealed interface TranscriptRow {
    /** [stepsOpen] when its turn's steps show, so a reply's reasoning shows too. */
    data class Run(val run: PurposeRun<Pair<String, Block>>, val stepsOpen: Boolean) : TranscriptRow
    data class Steps(val steps: TurnSteps.Row.Summary<Pair<String, Block>>) : TranscriptRow
    /** A finished reply's metrics, after the block it follows; it ends a purpose group. */
    data class Footer(val details: com.nekko.protocol.TurnDetails) : TranscriptRow
    data class Strategy(val promptKey: String, val strategy: com.nekko.protocol.TurnStrategy) : TranscriptRow
}

internal fun transcriptRows(
    keyed: List<Pair<String, Block>>,
    showSteps: Boolean,
    running: Boolean,
    open: Set<String>,
    footers: Map<String, com.nekko.protocol.TurnDetails> = emptyMap(),
    strategies: Map<String, com.nekko.protocol.TurnStrategy> = emptyMap(),
    reasoning: Boolean = true,
): List<TranscriptRow> {
    // Each footer goes right after its block, or (that block folded away in Simple) right after
    // the last thing shown before the next one, so it shows whether the steps are open or not.
    val at = java.util.TreeMap<Int, com.nekko.protocol.TurnDetails>()
    footers.forEach { (anchor, d) -> keyed.indexOfLast { it.second.id == anchor && it.second !is Block.User }.takeIf { it >= 0 }?.let { at[it] = d } }
    val index = keyed.withIndex().associate { it.value.first to it.index }
    val out = mutableListOf<TranscriptRow>()
    val pending = mutableListOf<Pair<String, Block>>()
    var pendingOpen = false
    fun flush() {
        Purpose.group(pending.toList()) { Purpose.role(it.second) }.forEach { out += TranscriptRow.Run(it, pendingOpen) }
        pending.clear()
    }
    /** Footers whose block comes before [i]: they close what is pending. */
    fun footersBefore(i: Int) {
        while (at.isNotEmpty() && at.firstKey() < i) {
            flush()
            out += TranscriptRow.Footer(at.pollFirstEntry().value)
        }
    }
    fun strategyAfter(item: Pair<String, Block>) {
        val user = item.second as? Block.User ?: return
        val strategy = strategies[user.id] ?: return
        flush()
        out += TranscriptRow.Strategy(item.first, strategy)
    }
    if (showSteps) {
        keyed.forEachIndexed { i, item ->
            footersBefore(i)
            pendingOpen = true
            if (reasoning || !TurnSteps.onlyThought(item.second)) pending += item
            strategyAfter(item)
        }
    } else {
        val rows = TurnSteps.fold(keyed, { it.second }, { it.first }, running, open, reasoning)
        // A turn's approach line opens with its steps; a turn with none to fold keeps it under the prompt.
        val foldedPrompts = HashSet<String>()
        var prompt: String? = null
        rows.forEach { r ->
            if (r is TurnSteps.Row.Item && r.item.second is Block.User) prompt = r.item.second.id
            if (r is TurnSteps.Row.Summary) prompt?.let(foldedPrompts::add)
        }
        var approach: TranscriptRow.Strategy? = null
        rows.forEach { r ->
            when (r) {
                is TurnSteps.Row.Summary -> {
                    footersBefore(index[r.turn] ?: 0); flush(); out += TranscriptRow.Steps(r)
                    approach?.takeIf { r.open }?.let { out += it }
                    approach = null
                }
                is TurnSteps.Row.Item -> {
                    footersBefore(index[r.item.first] ?: 0)
                    if (r.stepsOpen != pendingOpen) flush()
                    pendingOpen = r.stepsOpen
                    pending += r.item
                    val id = r.item.second.id
                    if (id in foldedPrompts) approach = strategies[id]?.let { TranscriptRow.Strategy(r.item.first, it) } else strategyAfter(r.item)
                }
            }
        }
    }
    footersBefore(Int.MAX_VALUE)
    flush()
    return out
}

/** How many rows from the top of a long chat the older messages start to load. */
private const val EARLIER_ROWS = 4

/** Whether a row keeps its key when older messages arrive above it. */
internal fun keepsKey(key: Any): Boolean = key is String && listOf("omitted:", "steps:", "purpose:", "strategy:").none { key.startsWith(it) }

/** A list key for a transcript row: the block's own key, its first block's for a purpose group, or its turn's for folded steps. */
internal fun rowKey(row: TranscriptRow): String = when (row) {
    is TranscriptRow.Footer -> "footer:" + row.details.id
    is TranscriptRow.Strategy -> "strategy:" + row.promptKey
    is TranscriptRow.Steps -> "steps:" + row.steps.turn
    is TranscriptRow.Run -> when (val run = row.run) {
        is PurposeRun.Single -> run.item.first
        is PurposeRun.Group -> "purpose:" + run.items.first().first
    }
}
