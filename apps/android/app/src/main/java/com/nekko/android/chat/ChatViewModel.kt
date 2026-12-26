package com.nekko.android.chat

import com.nekko.android.git.GitController
import com.nekko.protocol.ApplyResult
import com.nekko.protocol.SavedMode
import com.nekko.protocol.SavedModeList
import com.nekko.protocol.SavedPrompt
import com.nekko.protocol.Audit
import com.nekko.protocol.Block
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.CoroutineScope
import com.nekko.android.terminal.TerminalsController
import com.nekko.android.ui.files.FilesOverlay
import com.nekko.android.ui.files.FilesPage
import com.nekko.android.ui.files.filesOn
import com.nekko.protocol.FileRoot
import com.nekko.protocol.ChatPreviewLink
import com.nekko.android.previews.ChatPreviews
import com.nekko.android.previews.PreviewOverlay
import com.nekko.android.terminal.RepoTerminalBackend

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.nekko.android.data.ComputersRepository
import com.nekko.android.data.ComputersState
import com.nekko.android.data.PhonePrefs
import com.nekko.android.monitors.EXPERT_MODE
import com.nekko.android.data.PillPlace
import com.nekko.android.data.StarAsk
import com.nekko.android.data.SimpleMode
import com.nekko.android.monitors.HardwareMonitorController
import com.nekko.android.voice.Dictation
import com.nekko.android.voice.DictationController
import com.nekko.android.voice.MicHardware
import com.nekko.protocol.AskAnswer
import com.nekko.protocol.ChatSuggestion
import com.nekko.protocol.Channels
import com.nekko.protocol.Transcript
import com.nekko.protocol.Effort
import com.nekko.protocol.PullRequest
import com.nekko.protocol.PhoneChanges
import com.nekko.protocol.RelayState
import com.nekko.protocol.SkillSummary
import com.nekko.protocol.Draft
import com.nekko.android.data.OutboxItem
import com.nekko.protocol.PcSettings
import com.nekko.protocol.StepUpProof
import android.content.ContentResolver
import android.net.Uri
import androidx.compose.ui.graphics.ImageBitmap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.android.awaitFrame
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.delay
import com.nekko.protocol.Activity
import com.nekko.protocol.SessionSummary
import com.nekko.protocol.AgentWatch
import com.nekko.protocol.AgentRows
import kotlinx.serialization.json.JsonPrimitive

/** Android wrapper around [ChatController]: wires it to the repository's state and events. */
class ChatViewModel(
    val sessionId: String,
    val repo: ComputersRepository,
    /** The phone's microphone and its settings; null keeps dictation off (tests, previews). */
    mic: MicHardware? = null,
    private val phonePrefs: PhonePrefs? = null,
    /** The GitHub star ask's count on this phone; off without prefs and under instrumentation unless a test passes one. */
    private val starAsk: StarAsk? = StarAsk.forApp(phonePrefs),
) : ViewModel() {
    /** What the GitHub star card under the last reply shows (spec/platform/github-star-ask.md). */
    enum class StarCard { NONE, ASK, THANKS }

    private val _starCard = MutableStateFlow(StarCard.NONE)

    /** The card stays under the reply until the next send or a choice. */
    val starCard: StateFlow<StarCard> = _starCard.asStateFlow()

    private val owner = repo.state.value.activeId
    val composerKey = "$owner:$sessionId"
    fun ownsRoute(): Boolean = owner != null && repo.state.value.activeId == owner && repo.drafts.computerId == owner
    fun canPickReusable(): Boolean = ownsRoute() && repo.state.value.conn == RelayState.ONLINE

    private val controller = ChatController(
        sessionId, repo.chatCaller(owner), viewModelScope, { env(repo.state.value) }, outbox = repo.outbox, saved = repo.transcripts,
        // The same path as a mode raise: plain first, signed when the computer answers proof-required.
        guarded = { channel, args, stepUp -> if (stepUp == null) repo.callRaising(channel, args) else repo.callChange(channel, args, stepUp) },
        generateImage = { request -> repo.callChange(Channels.CHAT_GENERATE_IMAGE, listOf(request), timeoutMs = TURN_TIMEOUT_MS) },
        voiceTurn = { request -> repo.callChange(Channels.CHAT_VOICE_TURN, listOf(request), timeoutMs = TURN_TIMEOUT_MS) },
        voiceRedo = { channel, request -> repo.callChange(channel, listOf(request), timeoutMs = TURN_TIMEOUT_MS) },
        // The 10th and 50th reply here carry the card; the ask is used up as it shows.
        onPromptReplied = { if (starAsk?.afterReply() == true) _starCard.value = StarCard.ASK },
        begun = repo.begunTurns,
        onEditRefused = { text, skill, images ->
            val d = repo.drafts.draft(sessionId)
            repo.drafts.set(sessionId, d.copy(text = listOf(text, d.text).filter { it.isNotBlank() }.joinToString("\n\n"), skill = skill ?: d.skill, images = images + d.images))
        },
    )

    /** Star on GitHub (the screen opens the repository): never asked again, and a thank-you in the card. */
    fun starred() {
        starAsk?.stop()
        _starCard.value = StarCard.THANKS
    }

    /** Not now, Don't ask again ([forever]), or closing the thank-you. */
    fun closeStarAsk(forever: Boolean = false) {
        if (forever) starAsk?.stop()
        _starCard.value = StarCard.NONE
    }

    /** The user's words, for the phone's recognizer and its transcripts (Settings → Dictation → Words); null without prefs. */
    val vocabulary: com.nekko.android.voice.VoiceVocabulary? = phonePrefs?.let { com.nekko.android.voice.VoiceVocabulary.of(repo, it) }

    /** Talk's turn (listening, thinking, speaking, the words, the level), held here so anything on the chat screen can read it. */
    val talk = com.nekko.android.voice.VoiceConversation(viewModelScope)

    /** What the person last sent, for "add a new command for this" with an empty box. */
    fun lastSentText(): String? = controller.state.value.session?.messages?.lastOrNull { it.role == "user" }?.content

    /** The two languages this chat translates between, while it does. */
    val interpret: com.nekko.protocol.Interpret? get() = controller.state.value.session?.interpret
    suspend fun setInterpret(pair: com.nekko.protocol.Interpret?) = controller.setInterpret(pair)

    /** Dictation into this chat's message box (Settings → Dictation). */
    val dictation: DictationController? = if (mic == null || phonePrefs == null) null else DictationController(
        scope = viewModelScope,
        caller = repo.caller,
        hardware = mic,
        settings = { phonePrefs.get(Dictation.ENGINE) to phonePrefs.get(Dictation.LANGUAGE) },
        computer = {
            val s = repo.state.value
            DictationController.computerVoice(repo.caller, s.conn == RelayState.ONLINE, s.pcSettings.voiceEnabled)
        },
        computerName = { repo.state.value.active?.name ?: "your computer" },
        vocabulary = { vocabulary?.snapshot() ?: com.nekko.android.voice.VoiceVocabulary.Snapshot.EMPTY },
        interpret = { interpret },
    )

    /** Simple or Expert (the phone's choice, every chat); always Simple without prefs (tests, previews). */
    val expert: StateFlow<Boolean> = phonePrefs?.flow(EXPERT_MODE) ?: MutableStateFlow(false)
    fun setExpert(on: Boolean) { phonePrefs?.set(EXPERT_MODE, on) }

    /** Where the mode pill rests (the phone's choice, shared with the chats list). */
    val pillPlace: StateFlow<PillPlace> = phonePrefs?.flow(PillPlace.KEY) ?: MutableStateFlow(PillPlace.DEFAULT)
    fun setPillPlace(place: PillPlace) { phonePrefs?.set(PillPlace.KEY, place) }

    /** Which controls each mode shows (Settings > Simple mode), as saved JSON. */
    val simpleChoices: StateFlow<String> = phonePrefs?.flow(SimpleMode.CHOICES) ?: MutableStateFlow("")

    /** Expert mode's hardware and loaded models; the screen polls it only while Expert is on and the chat is visible. */
    val hardware = HardwareMonitorController(repo.caller, repo::callRaising) { repo.state.value.active?.name ?: "your computer" }

    /** The model and effort sheet: change the chat's model or effort on the computer. Throws so the sheet can say why. */
    suspend fun setOptions(providerId: String? = null, modelId: String? = null, effort: Effort? = null) =
        controller.setOptions(providerId, modelId, effort)

    suspend fun setChatType(kind: com.nekko.protocol.NewChatKind) =
        controller.setChatType(kind.chatType ?: "multimodal", repo.state.value.pcSettings)

    suspend fun imageModels() = repo.imageModels()
    suspend fun setImageParams(params: com.nekko.protocol.ImageChatParams) = controller.setImageParams(params)

    /** Authorized photo read by message identity only; no file or artifact path. */
    suspend fun photo(messageId: String, index: Int): String? {
        check(repo.state.value.conn == RelayState.ONLINE) { "Reconnect to open this image." }
        return (repo.caller.call(Channels.SESSION_PHOTO, JsonPrimitive(sessionId), JsonPrimitive(messageId), JsonPrimitive(index)) as? JsonPrimitive)?.takeIf { it.isString }?.content
    }

    /** The computer's state, for the model picker and the Monitor's model names. */
    val computers: StateFlow<ComputersState> = repo.state

    /** A loaded model's name from the computer's lists, else its id. */
    fun modelName(id: String): String = repo.state.value.models.values.firstNotNullOfOrNull { l -> l.firstOrNull { it.id == id }?.name } ?: id

    /** The model picker lists every enabled provider's models, and the limits that block some; [force] asks again. */
    suspend fun loadPicker(force: Boolean) = repo.loadPicker(force)

    /** One provider's models, for the chat's model name; a failed read leaves the id showing. */
    suspend fun loadModels(providerId: String) {
        try {
            repo.loadModels(providerId)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
        }
    }


    /** Git on this chat's folder (AN-30): reads plain, changes signed with the phone's Change key. */
    fun git(): GitController = GitController(
        sessionId,
        read = { r -> repo.caller.call(r.channel, *r.args.toTypedArray()) },
        // A model-written message can take a while; a push or a switch too.
        change = { r -> repo.callChange(r.channel, r.args, timeoutMs = if (r.channel == Channels.GIT_COMMIT_MESSAGE) 90_000 else 150_000) },
    )

    /** Change or remove a queued prompt before it runs (AN-29); the computer checks it still reads [expect]. */
    suspend fun editQueued(index: Int, expect: String, text: String?) = controller.editQueued(index, expect, text)
    suspend fun interruptQueued(index: Int) = controller.interruptQueued(index)

    /** Retry or Continue under a reply that stopped early: picks up from the saved work, with no new message. */
    fun resume() {
        check(ownsRoute()) { "This chat belongs to another computer." }
        controller.resume()
    }

    /** Edit message under a stopped reply: [text] replaces [prompt] and everything after it. */
    suspend fun editPrompt(prompt: com.nekko.protocol.ChatMessage, text: String) {
        check(ownsRoute()) { "This chat belongs to another computer." }
        // Its own scope: once the chat is cut, closing the editor must not stop the send.
        viewModelScope.async { controller.editPrompt(prompt, text) }.await()
    }

    /** The provider's own limit windows, for a limit whose message names no reset time. */
    suspend fun providerLimits(providerId: String): com.nekko.protocol.ProviderLimits? = try {
        com.nekko.protocol.ProviderLimits.from(repo.caller.call(Channels.LIMITS_GET, JsonPrimitive(providerId)))
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    /** Privacy Shield's marks for the draft, once typing pauses (decision 0141). */
    suspend fun previewPrivacy(draft: String) = controller.previewPrivacy(draft)

    /** Whether [block] is saved, so the chat can be forked from it. */
    fun canFork(block: Block): Boolean = controller.isSaved(block)

    /** Fork this chat from [block]: the new chat's id and the prompt for its message box. */
    suspend fun fork(block: Block): Pair<String, String?> {
        val made = controller.fork(block)
        if (made.images.isNotEmpty()) repo.drafts.set(made.id, repo.drafts.draft(made.id).copy(images = made.images))
        repo.reloadList()
        return made.id to made.seed
    }

    /** The prompts saved on the computer, offered by `/` beside its skills. */
    val prompts: StateFlow<List<SavedPrompt>> = repo.state.map { if (it.activeId == owner) it.pcSettings.prompts else emptyList() }.distinctUntilChanged()
        .stateIn(viewModelScope, SharingStarted.Eagerly, repo.state.value.pcSettings.prompts)

    /** Git (AN-30) over this chat, at its status or straight at one pull request (from the chip). */
    data class GitOverlay(val git: GitController, val pr: PullRequest?)

    /**
     * Git and the Terminals (AN-31) open over this chat. They live in the
     * repository by chat id, so opening or folding the phone keeps them open.
     */
    val gitOpen: StateFlow<GitOverlay?> = repo.overlays.map { it[sessionId] as? GitOverlay }
        .stateIn(viewModelScope, SharingStarted.Eagerly, repo.overlays.value[sessionId] as? GitOverlay)

    fun openGit(pr: PullRequest? = null) = repo.setOverlay(sessionId, GitOverlay(git(), pr))

    fun closeGit() = repo.setOverlay(sessionId, null)

    val terminalsOpen: StateFlow<TerminalsController?> = repo.overlays.map { it[sessionId] as? TerminalsController }
        .stateIn(viewModelScope, SharingStarted.Eagerly, repo.overlays.value[sessionId] as? TerminalsController)

    fun openTerminals() = repo.setOverlay(sessionId, TerminalsController(sessionId, RepoTerminalBackend(repo), repo.appScope))

    fun closeTerminals() {
        (repo.overlays.value[sessionId] as? TerminalsController)?.hide()
        repo.setOverlay(sessionId, null)
    }

    /** This chat's files (AN-33), over the chat like Git. */
    val filesOpen: StateFlow<FilesOverlay?> = repo.overlays.map { it[sessionId] as? FilesOverlay }
        .stateIn(viewModelScope, SharingStarted.Eagerly, repo.overlays.value[sessionId] as? FilesOverlay)

    fun openFiles() = repo.setOverlay(sessionId, FilesOverlay(FilesPage.Folder(filesOn(repo, FileRoot.Chat(sessionId)), "", "Files")))

    fun closeFiles() = repo.setOverlay(sessionId, null)

    /** A file or loopback page the agent linked, open over this chat (AN-35). */
    val previewOpen: StateFlow<PreviewOverlay?> = repo.overlays.map { it[sessionId] as? PreviewOverlay }
        .stateIn(viewModelScope, SharingStarted.Eagerly, repo.overlays.value[sessionId] as? PreviewOverlay)

    fun openPreview(link: ChatPreviewLink) = repo.setOverlay(sessionId, PreviewOverlay(link))

    fun closePreview() = repo.setOverlay(sessionId, null)

    /** What the replies in this chat open their links and cards with. */
    val previews = ChatPreviews(sessionId, repo.previews, ::openPreview)

    /** Whether the active computer is connected (the terminal screens open and reopen on it). */
    val online: StateFlow<Boolean> = repo.state.map { it.conn == RelayState.ONLINE }.distinctUntilChanged()
        .stateIn(viewModelScope, SharingStarted.Eagerly, repo.state.value.conn == RelayState.ONLINE)

    val computerName: String get() = repo.state.value.active?.name ?: "your computer"

    /** The pull requests this chat opened, with their state and checks (read only, `pr:sessionList`). */
    suspend fun pullRequests(refresh: Boolean = false): List<PullRequest> =
        PullRequest.list(repo.caller.call(Channels.PR_SESSION_LIST, JsonPrimitive(sessionId), JsonPrimitive(refresh)))

    override fun onCleared() {
        dictation?.cancel()
    }

    // One projector for the chat's life: the saved transcript is parsed once per read, a streamed token patches the live tail.
    private val projector = ChatProjector()

    val ui: StateFlow<ChatUi> = combine(controller.state, repo.state.map(this::env).distinctUntilChanged()) { s, e ->
        ChatController.project(s, e, projector, repo.begunTurns)
    }.stateIn(viewModelScope, SharingStarted.Eagerly, ChatController.project(controller.state.value, env(repo.state.value), projector, repo.begunTurns))

    init {
        // Instant paint (OF-6): the saved copy at once, replaced in place when the computer answers.
        controller.showSavedCopy()
        // Load when the computer is reachable, and again after every reconnect.
        viewModelScope.launch {
            repo.state.map { it.conn }.distinctUntilChanged().collect { if (it == RelayState.ONLINE) controller.reload(refreshSkills = true) }
        }
        // The names picked up from the user's projects and chats, for the phone's recognizer.
        vocabulary?.let { v ->
            viewModelScope.launch { repo.state.map { it.conn }.distinctUntilChanged().collect { if (it == RelayState.ONLINE) v.refreshLearned() } }
        }
        viewModelScope.launch {
            // Streamed words reach the transcript once per frame, not once per token (DeltaCoalescer).
            val coalescer = DeltaCoalescer(this, sessionId, { awaitFrame() }) { e -> if (controller.onEvent(e)) launch { controller.reload() } }
            repo.events.collect(coalescer::accept)
        }
    }

    private val pinnedSuggestion = MutableStateFlow<ChatSuggestion?>(null)
    private var suggestJob: kotlinx.coroutines.Job? = null

    /**
     * The computer's suggested next message (`chat:suggest`, asked once a turn ends on a reply), for the empty
     * box's placeholder. Pinned to the reply's id: it goes when a new turn starts or the last message changes.
     * Any error (an older computer answers `channel-denied`) just means no suggestion.
     */
    val suggestion: StateFlow<String?> = combine(pinnedSuggestion, ui) { s, u ->
        s?.takeIf { it.isCurrent(u.running, u.blocks.lastOrNull()?.id) && u.savedAt == null }?.next
    }.stateIn(viewModelScope, SharingStarted.Eagerly, null)

    init {
        viewModelScope.launch {
            var was = false
            ui.collect { u ->
                val last = u.blocks.lastOrNull()
                if (pinnedSuggestion.value?.isCurrent(u.running, last?.id) == false) pinnedSuggestion.value = null
                if (u.running) suggestJob?.cancel()
                if (last != null && ChatSuggestion.shouldAsk(was, u.running, last is Block.Assistant, repo.state.value.conn == RelayState.ONLINE, u.chatType, u.savedAt != null)) {
                    askSuggestion(last.id)
                }
                was = u.running
            }
        }
    }

    private fun askSuggestion(messageId: String) {
        suggestJob?.cancel()
        suggestJob = viewModelScope.launch {
            try {
                val reply = repo.caller.call(Channels.CHAT_SUGGEST, JsonPrimitive(sessionId))
                val now = ui.value
                val found = ChatSuggestion.parse(reply, messageId)
                if (found != null && found.isCurrent(now.running, now.blocks.lastOrNull()?.id)) pinnedSuggestion.value = found
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // No suggestion: older computers refuse the channel, and offline or busy is not worth a word.
            }
        }
    }

    private val _watches = MutableStateFlow<List<AgentWatch>>(emptyList())
    /** The chat's durable watches (`session:watches`), for the watch rows' live chips. */
    val watches: StateFlow<List<AgentWatch>> = _watches.asStateFlow()

    /** This chat's subagent chats (the list hides them) and their live activity, for the delegation rows. */
    data class Subagents(val children: List<SessionSummary> = emptyList(), val activity: Map<String, Activity> = emptyMap())

    // The list the phone holds leaves subagent chats out (SessionSummary.visible), so they are read here.
    private val children = MutableStateFlow<List<SessionSummary>>(emptyList())

    val subagents: StateFlow<Subagents> = combine(children, repo.state.map { it.activity }.distinctUntilChanged()) { kids, activity ->
        Subagents(kids, activity.filterKeys { id -> kids.any { it.id == id } })
    }.distinctUntilChanged().stateIn(viewModelScope, SharingStarted.Eagerly, Subagents())

    /** The agent's plan as the sheet over the composer draws it (#2115); null when there is none. */
    data class PlanUi(
        val plan: List<com.nekko.protocol.PlanStep>,
        val current: com.nekko.protocol.PlanStep,
        val links: Map<String, com.nekko.protocol.PlanStepLinks>,
        val paused: Boolean,
        val children: List<SessionSummary>,
        val prs: List<PullRequest>,
    )

    private val fallbackDisplay = MutableStateFlow(com.nekko.android.data.PlanDisplay.BALANCED)
    val planDisplay = phonePrefs?.flow(com.nekko.android.data.PlanDisplay.KEY) ?: fallbackDisplay
    fun setPlanDisplay(mode: com.nekko.android.data.PlanDisplay) {
        if (phonePrefs != null) phonePrefs.set(com.nekko.android.data.PlanDisplay.KEY, mode) else fallbackDisplay.value = mode
    }

    private val chatPrs = MutableStateFlow<List<PullRequest>>(emptyList())

    val plan: StateFlow<PlanUi?> = combine(
        controller.state, children, chatPrs, repo.state.map { it.providers }.distinctUntilChanged(),
    ) { st, kids, prs, providers ->
        val session = st.session ?: return@combine null
        val claudeCode = providers.firstOrNull { it.id == session.providerId }?.kind == com.nekko.protocol.AgentPlan.CLAUDE_CODE_KIND
        val steps = com.nekko.protocol.AgentPlan.sheet(session, claudeCode).orEmpty()
        val current = com.nekko.protocol.AgentPlan.current(steps) ?: return@combine null
        PlanUi(
            plan = steps,
            current = current,
            links = com.nekko.protocol.AgentPlan.links(session.messages, steps, prs.map { it.url }.toSet(), kids),
            paused = com.nekko.protocol.AgentPlan.paused(session.messages, st.turn.running),
            children = kids,
            prs = prs,
        )
    }.distinctUntilChanged().stateIn(viewModelScope, SharingStarted.Eagerly, null)

    init {
        // A plan's PR chips show the chat's own PRs, read again whenever the chat changes.
        viewModelScope.launch {
            combine(controller.state.map { it.session?.updatedAt }, plan.map { it != null }) { at, has -> at.takeIf { has } }
                .distinctUntilChanged().collect { at ->
                    if (at == null) return@collect
                    try { chatPrs.value = pullRequests() } catch (e: CancellationException) { throw e } catch (_: Exception) {}
                }
        }
    }

    private fun calls(tool: String) = ui.value.blocks.any { it is Block.Tool && it.name == tool }

    /** Cancel one of the chat's watchers and wait until it is gone. Throws, so its sheet can say why it is not. */
    suspend fun cancelWatch(watchId: String) {
        _watches.value = repo.cancelWatches(sessionId, listOf(watchId))
    }

    /**
     * Re-read what the agent-work rows show beyond the transcript: the watches,
     * and the child chats when the transcript delegates. Failures keep the last state.
     */
    suspend fun refreshAgentState() {
        // Always asked for: a clip, a PR Nekko watches by itself and a Claude Code watcher leave no `agent_watch` call in the chat.
        runCatching { AgentWatch.list(repo.caller.call(Channels.SESSION_WATCHES, JsonPrimitive(sessionId))) }
            .onSuccess { _watches.value = it }
        if (calls(AgentRows.SUBAGENT_TOOL)) {
            runCatching { SessionSummary.children(repo.caller.call(Channels.SESSIONS_SUMMARIES), sessionId) }
                .onSuccess { children.value = it }
        }
    }

    init {
        // Re-read when the computer is reached, when the transcript first holds a watch or a delegation, and after each turn.
        viewModelScope.launch {
            combine(ui, repo.state.map { it.conn }.distinctUntilChanged()) { u, conn ->
                listOf(conn == RelayState.ONLINE, u.blocks.any { it is Block.Tool && (it.name == AgentRows.WATCH_TOOL || Transcript.makesPictures(it.name)) },
                    u.blocks.any { it is Block.Tool && it.name == AgentRows.SUBAGENT_TOOL }, u.running)
            }.distinctUntilChanged().collect { (online) -> if (online) refreshAgentState() }
        }
        // Claude Code started or ended a background watcher.
        viewModelScope.launch {
            repo.events.collect { e -> if (e is com.nekko.protocol.AgentEvent.Other && e.sessionId == sessionId && e.type == "claude_code_background") refreshAgentState() }
        }
    }

    /**
     * While a watch is armed, its chip is re-read every 15 s (the desktop's cadence). Run it under
     * `repeatOnLifecycle(STARTED)` so it stops while the chat is not on screen.
     */
    suspend fun pollWatches(everyMs: Long = 15_000): Nothing {
        while (true) {
            delay(everyMs)
            if (_watches.value.any { it.status == AgentWatch.Status.ACTIVE }) refreshAgentState()
        }
    }

    /** When this chat was archived on the computer; null while it is active. */
    val archivedAt: StateFlow<Long?> = repo.state.map { s -> s.summaries.firstOrNull { it.id == sessionId }?.archivedAt }
        .distinctUntilChanged()
        .stateIn(viewModelScope, SharingStarted.Eagerly, repo.state.value.summaries.firstOrNull { it.id == sessionId }?.archivedAt)

    /** Bring this archived chat back to the active list. */
    suspend fun restore() = repo.restoreChat(sessionId)

    /** Whether this chat is pinned on the computer. */
    val pinned: StateFlow<Boolean> = repo.state.map { s -> s.summaries.firstOrNull { it.id == sessionId }?.pinned == true }
        .distinctUntilChanged()
        .stateIn(viewModelScope, SharingStarted.Eagerly, repo.state.value.summaries.firstOrNull { it.id == sessionId }?.pinned == true)

    fun loadEarlier() { viewModelScope.launch { controller.loadEarlier() } }

    /** Pull up past the newest message (or the mascot's Refresh): read the chat again from the computer; false when it could not be. */
    suspend fun refresh(): Boolean {
        controller.reload()
        // A failed read keeps the chat and says why in it, or shows the saved copy.
        return controller.state.value.let { it.loadError == null && it.savedAt == null }
    }

    /** The chat's ⋮ → Rename, Pin, Archive and Chat mode: each changes the chat on the computer, then re-reads it. */
    suspend fun rename(title: String) {
        repo.renameChat(sessionId, title)
        controller.reload()
    }

    suspend fun setPinned(pinned: Boolean) = repo.setPinned(sessionId, pinned)

    suspend fun archive() = repo.archiveChat(sessionId)

    /** Raising the mode is signed; a step-up refusal is thrown for the sheet, which passes its [stepUp]. */
    suspend fun setRunOption(key: String, value: kotlinx.serialization.json.JsonElement) {
        repo.setRunOption(sessionId, key, value)
        controller.reload()
    }

    /** The tools the computer's agents can call, for the chat's Tools list. */
    suspend fun tools(): List<com.nekko.protocol.ToolInfo> = com.nekko.protocol.ToolInfo.list(repo.caller.call(com.nekko.protocol.Channels.TOOLS_LIST))

    /** Switch one tool on or off for this chat; the computer asks for the screen lock either way. */
    suspend fun setTool(name: String, on: Boolean, disabled: List<String>) {
        val off = disabled.filter { it != name } + if (on) emptyList() else listOf(name)
        setRunOption("disabledTools", kotlinx.serialization.json.JsonArray(off.map { kotlinx.serialization.json.JsonPrimitive(it) }))
    }

    private fun names(list: List<String>) = kotlinx.serialization.json.JsonArray(list.map { kotlinx.serialization.json.JsonPrimitive(it) })

    /** Advanced Configurations (#5707): one saved skill this chat always runs, added at the end or taken out. */
    suspend fun setApproachSkill(name: String, on: Boolean, current: List<String>) =
        setRunOption("approachSkills", names(com.nekko.protocol.ChatConfigurationRules.picked(current, name, on)))

    /** One saved prompt this chat's system prompt carries. */
    suspend fun setSavedPrompt(id: String, on: Boolean, current: List<String>) =
        setRunOption("savedPromptIds", names(com.nekko.protocol.ChatConfigurationRules.picked(current, id, on)))

    /** Offer or withhold one MCP server's tools in this chat; it keeps running for other chats. */
    suspend fun setMcpServer(id: String, on: Boolean, off: List<String>) =
        setRunOption("disabledMcpServers", names(com.nekko.protocol.ChatConfigurationRules.offList(off, id, on)))

    /** Read or skip one connector's context in this chat. */
    suspend fun setConnector(kind: String, on: Boolean, off: List<String>) =
        setRunOption("disabledConnectors", names(com.nekko.protocol.ChatConfigurationRules.offList(off, kind, on)))

    /** Take one of the chat's other folders out; the main folder stays. */
    suspend fun removeFolder(id: String) {
        environment.removeFolder(id)
        controller.reload()
    }

    /**
     * Take back "Always allow this tool" (decision 0054): the tool's next call in this chat asks
     * again. Signed with the screen lock, as saving it was (`PHONE_GUARDED_OPTION_KEYS`).
     */
    suspend fun revokeAlwaysAllowed(tool: String, allowed: List<String>) =
        setRunOption("allowedMcpTools", kotlinx.serialization.json.JsonArray(allowed.filter { it != tool }.map { kotlinx.serialization.json.JsonPrimitive(it) }))

    /**
     * Forget a recipient (decision 0063): the next call that writes to it asks again. Signed: the
     * computer's gate cannot tell taking one back from adding one.
     */
    suspend fun forgetRecipient(recipient: String, known: List<String>) =
        setRunOption("knownRecipients", kotlinx.serialization.json.JsonArray(known.filter { it != recipient }.map { kotlinx.serialization.json.JsonPrimitive(it) }))

    suspend fun setMode(mode: PcSettings.ChatMode, stepUp: StepUpProof? = null) {
        repo.setChatMode(sessionId, mode, stepUp)
        controller.reload()
    }

    /**
     * Put this chat in a saved mode now, also while a reply runs: the running reply keeps what it started with and the
     * next message uses the mode (#5135). The mode line reads it as soon as the chat is read again.
     */
    suspend fun applySavedMode(modeId: String, stepUp: StepUpProof? = null): ApplyResult {
        val result = repo.applySavedMode(sessionId, modeId, stepUp)
        controller.reload()
        return result
    }

    /** Save, update, rename, duplicate, delete or star a saved mode ([SavedModes]); the chat is read again so its mode line follows. */
    suspend fun editSavedModes(op: kotlinx.serialization.json.JsonObject, stepUp: StepUpProof? = null): SavedModeList? {
        val list = repo.editSavedModes(op, stepUp)
        controller.reload()
        return list
    }

    /** The computer's saved list as the phone last read it (null from a computer without saved modes) and its star. */
    val savedModes: List<SavedMode>? get() = repo.state.value.pcSettings.savedModes
    val defaultSavedModeId: String? get() = repo.state.value.pcSettings.defaultSavedModeId

    /** What the chat runs with when it has no mode of its own: the computer's default. */
    val defaultMode: PcSettings.ChatMode get() = repo.state.value.pcSettings.effectiveMode

    /** Whether the computer lets phones see a chat's changes (`phoneChanges`, set on the computer). */
    val changesAllowed: StateFlow<Boolean> = repo.state.map { it.pcSettings.phoneChanges }.distinctUntilChanged()
        .stateIn(viewModelScope, SharingStarted.Eagerly, repo.state.value.pcSettings.phoneChanges)

    private val _insert = MutableStateFlow<String?>(null)
    /** Text to add to the message box (a quoted line from Changes); the composer takes it once. */
    val insert: StateFlow<String?> = _insert.asStateFlow()
    fun quote(text: String) { _insert.value = text }
    fun inserted() { _insert.value = null }

    /** The Changes sheet's state: loading (null fields), loaded, or the reason it couldn't. */
    data class ChangesLoad(val changes: PhoneChanges? = null, val error: String? = null)

    private val _changes = MutableStateFlow(ChangesLoad())
    val changes: StateFlow<ChangesLoad> = _changes.asStateFlow()

    /** What the agent changed in this chat; the computer refuses unless it allows phones to see changes. */
    fun loadChanges() {
        _changes.update { it.copy(error = null) }
        viewModelScope.launch {
            _changes.value = try {
                ChangesLoad(PhoneChanges.from(repo.caller.callWithTimeout(30_000, Channels.CHANGES_LIST, JsonPrimitive(sessionId))))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                ChangesLoad(_changes.value.changes, e.message ?: "Couldn’t load changes.")
            }
        }
    }

    /** The Audit trail sheet's state: loading (null fields), loaded, or the reason it couldn't. */
    data class AuditLoad(val trail: List<Audit.Event>? = null, val error: String? = null)

    private val _audit = MutableStateFlow(AuditLoad())
    val audit: StateFlow<AuditLoad> = _audit.asStateFlow()

    /** This chat's audit trail: who allowed what, never what was read or sent. Needs the phone's Read access. */
    fun loadAudit() {
        _audit.update { it.copy(error = null) }
        viewModelScope.launch {
            _audit.value = try {
                AuditLoad(Audit.parse(repo.caller.callWithTimeout(30_000, Channels.AUDIT_READ, JsonPrimitive(sessionId))))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                AuditLoad(_audit.value.trail, e.message ?: "Couldn’t read the audit trail.")
            }
        }
    }

    suspend fun send(text: String, skill: SkillSummary? = null, images: List<String> = emptyList()) {
        check(ownsRoute()) { "This chat belongs to another computer." }
        // Until the session is read its kind is unknown; never put possible image intent in the text outbox.
        val session = controller.state.value.session ?: throw com.nekko.protocol.RelayException("Wait for this chat to load before sending.")
        check(!clips.state.value.sending) { "Wait for the video to finish sending." }
        // Sending without choosing removes the star card; that ask is already used up (Not now).
        _starCard.value = StarCard.NONE
        controller.send(text, skill, images)
        // The clips that arrived are attached to the chat: this message read them.
        clips.sent()
    }

    /** Videos going with the message (#2777): each goes to the computer as soon as it is picked. */
    val clips = ClipTray()
    private val clipJobs = java.util.concurrent.ConcurrentHashMap<String, kotlinx.coroutines.Job>()

    /** The + menu's picks: photos to the photo tray, videos to the computer. */
    fun addMedia(resolver: ContentResolver, uris: List<Uri>) {
        val (videos, photosPicked) = uris.partition { resolver.getType(it)?.startsWith("video/") == true }
        addPhotos(resolver, photosPicked)
        if (videos.isEmpty()) return
        if (controller.state.value.session?.chatType == "image") {
            clips.refuse("Image chats take photos only.")
            return
        }
        uploadClips(resolver, videos)
    }

    /** A Voice chat's recordings and videos: each goes to the computer at once, as a clip does. */
    fun addRecordings(resolver: ContentResolver, uris: List<Uri>) = uploadClips(resolver, uris)

    private fun uploadClips(resolver: ContentResolver, uris: List<Uri>) {
        val online = repo.state.value.conn == RelayState.ONLINE
        uris.forEach { uri ->
            val (name, size) = describe(resolver, uri)
            val clip = clips.add(name, size, online) ?: return@forEach
            clipJobs[clip.id] = viewModelScope.launch {
                try {
                    clips.upload(clip, sessionId, repo.caller) { resolver.openInputStream(uri) ?: error("Couldn’t read that file.") }
                    // A Voice chat lists its attached files by name: read the chat again so this one is in the list, and use it.
                    if (controller.state.value.session?.chatType == "voice") {
                        controller.chooseUpload(null)
                        runCatching { controller.reload() }
                    }
                } finally {
                    clipJobs.remove(clip.id)
                }
            }
        }
    }

    // ---- Voice chats (spec/phone/voice-chats.md) ----

    suspend fun voiceOptions() = repo.voiceOptions()

    suspend fun setVoiceParams(params: com.nekko.protocol.VoiceChatParams) = controller.setVoiceParams(params)

    suspend fun setConfigurationsOpen(open: Boolean) = controller.setConfigurationsOpen(open)

    suspend fun setVideoParams(params: com.nekko.protocol.ImageChatParams) = controller.setVideoParams(params)

    /** The computer's saved configurations (read only), read again when a panel opens. */
    suspend fun refreshConfigurations() = repo.refreshMediaConfigurations()

    val configurations: StateFlow<com.nekko.protocol.PcSettings> = repo.state.map { it.pcSettings }.distinctUntilChanged()
        .stateIn(viewModelScope, SharingStarted.Eagerly, repo.state.value.pcSettings)

    suspend fun applyConfiguration(configId: String) = controller.applyConfiguration(configId)

    /** Read a narration part or a voice over line again, or switch its take ([com.nekko.protocol.VoiceRedo]). */
    suspend fun redoVoice(request: Pair<String, kotlinx.serialization.json.JsonObject>) = controller.redoVoice(request)

    /** The earlier upload picked for the next Voice turn; null goes back to the newest. */
    fun chooseUpload(name: String?) = controller.chooseUpload(name)

    /** A voice reply's file, fetched in pieces from the computer into [sink]. */
    suspend fun downloadVoiceFile(messageId: String, file: com.nekko.protocol.VoiceFile, sink: (ByteArray) -> Unit) =
        repo.downloadVoiceFile(sessionId, messageId, file, sink)

    /** Remove a clip still going or that failed; one still going stops. */
    fun removeClip(id: String) {
        clipJobs.remove(id)?.cancel()
        clips.remove(id)
    }

    private fun describe(resolver: ContentResolver, uri: Uri): Pair<String, Long?> = try {
        resolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME, android.provider.OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (!c.moveToFirst()) "" to null
            else (c.getString(0) ?: "") to c.getLong(1).takeUnless { c.isNull(1) }
        } ?: ("" to null)
    } catch (_: Exception) {
        "" to null
    }

    val voiceLanguage: String get() = phonePrefs?.get(Dictation.LANGUAGE).orEmpty()
    val voiceEnabled: Boolean get() = phonePrefs?.get(Dictation.ENABLED) == true
    val voiceEnabledFlow get() = phonePrefs?.flow(Dictation.ENABLED)

    fun voicePreflight(authorized: Boolean, draft: com.nekko.android.voice.VoiceTurn.Draft, conversation: Boolean = true) {
        val state = controller.state.value
        com.nekko.android.voice.VoiceTurn.preflight(state.session, repo.state.value.conn == RelayState.ONLINE,
            authorized, state.turn.running, repo.outbox.state.value.waitingFor(sessionId).isNotEmpty(), draft, conversation)
        check(state.savedAt == null && state.loadError == null && state.turn.approval == null && state.turn.question == null) { "This chat needs your attention before voice can send." }
        check(photos.state.value.photos.isEmpty() && !photos.state.value.busy) { "Remove attached photos before sending by voice." }
    }

    suspend fun sendVoice(text: String, authorized: () -> Boolean): String = controller.sendVoice(text) {
        authorized() && voiceEnabled && photos.state.value.let { it.photos.isEmpty() && !it.busy }
    }

    /** Photos waiting in the message box; kept here so a rotation doesn't drop them. */
    val photos = PhotoTray<ImageBitmap>()

    // ---- the draft (offline mode): what the message box holds survives leaving the chat and the app ending ----

    /** The draft as the chat opened: the message box starts from it. */
    val savedDraft: Draft = repo.drafts.draft(sessionId)
    private var draftText = savedDraft.text
    private var draftSkill = savedDraft.skill
    private val _draftTokens = MutableStateFlow(com.nekko.protocol.ContextGauge.draftTokens(savedDraft.text))
    /** The message box's text as tokens, for the context gauge (the desktop counts the draft live). */
    val draftTokens: StateFlow<Long> = _draftTokens.asStateFlow()

    init {
        photos.seed(savedDraft.images.mapNotNull { url -> ImageAttachments.preview(url)?.let { url to it } })
        // A photo added or removed is saved like a typed word.
        viewModelScope.launch {
            photos.state.map { s -> s.photos.map { it.dataUrl } }.distinctUntilChanged().collect { saveDraft() }
        }
    }

    /** This chat's prompts waiting in the outbox, oldest first, shown as *Waiting to send*. */
    val waiting: StateFlow<List<OutboxItem>> = repo.outbox.state.map { it.waitingFor(sessionId) }.distinctUntilChanged()
        .stateIn(viewModelScope, SharingStarted.Eagerly, repo.outbox.state.value.waitingFor(sessionId))

    /** The prompt being delivered now (its Edit and Delete wait). */
    val sendingId: StateFlow<String?> = repo.outbox.state.map { it.sendingId }.distinctUntilChanged()
        .stateIn(viewModelScope, SharingStarted.Eagerly, null)

    private val _restore = MutableStateFlow<Draft?>(null)
    /**
     * A prompt back from the outbox (Edit, or refused by the computer), merged in
     * front of what was typed: the message box takes it once ([restored]).
     */
    val restore: StateFlow<Draft?> = _restore.asStateFlow()

    /** Why the computer turned the last prompt down; shown above the box until the next send. */
    val refusal: StateFlow<String?> = repo.drafts.drafts.map { it[sessionId]?.refusal }.distinctUntilChanged()
        .stateIn(viewModelScope, SharingStarted.Eagerly, savedDraft.refusal)

    init {
        // The outbox put a prompt back in this chat's draft: show it in the box.
        viewModelScope.launch {
            repo.drafts.drafts.map { it[sessionId] }.distinctUntilChanged().collect { d ->
                if (d != null && (d.text != draftText || d.skill?.name != draftSkill?.name || d.images != photos.state.value.photos.map { it.dataUrl })) {
                    draftText = d.text
                    draftSkill = d.skill
                    val have = photos.state.value.photos.map { it.dataUrl }.toSet()
                    photos.seed(d.images.filter { it !in have }.mapNotNull { url -> ImageAttachments.preview(url)?.let { url to it } })
                    _restore.value = d
                }
            }
        }
    }

    fun restored() { _restore.value = null }

    /** *Waiting to send* → Edit: back into the box, or to New chat (true) while its settings still wait for the fingerprint. */
    fun editWaiting(id: String): Boolean = repo.outbox.takeBack(id) == com.nekko.protocol.DraftStore.NEW_CHAT

    /** *Waiting to send* → Delete. */
    fun deleteWaiting(id: String) { repo.outbox.remove(id) }

    /** *Waiting to send* → Send now: try again at once. */
    fun sendWaitingNow() = repo.outbox.flushSoon(asking = true)

    /** The refusal note was read: drop it from the draft. */
    fun dismissRefusal() {
        val d = repo.drafts.draft(sessionId)
        if (d.refusal != null) repo.drafts.set(sessionId, d.copy(refusal = null))
    }

    /** Keep the normal draft, including the selected skill, on its own computer. */
    fun draftChanged(text: String, skill: SkillSummary?) {
        draftText = text
        draftSkill = skill
        _draftTokens.value = com.nekko.protocol.ContextGauge.draftTokens(text)
        saveDraft()
    }

    private fun saveDraft() {
        if (!ownsRoute()) return
        val photosNow = photos.state.value.photos.map { it.dataUrl }
        val d = repo.drafts.draft(sessionId)
        // Emptied by a send: the refusal note has been answered too.
        val refusal = d.refusal.takeUnless { draftText.isBlank() && draftSkill == null && photosNow.isEmpty() }
        repo.drafts.set(sessionId, d.copy(text = draftText, skill = draftSkill, images = photosNow, refusal = refusal))
    }

    /** Picked files or a camera shot → the tray, scaled and encoded off the main thread. */
    /** An image chat: photos attached are pictures to edit, at most 1536 px on their longest side (#2230). */
    private val isImageChat: Boolean get() = controller.state.value.session?.chatType == "image"

    /**
     * **Edit** under a picture this chat made (#2230): it joins the message box as a photo to edit,
     * at full size when the computer sends it (`session:photo`), else as its thumbnail.
     */
    fun editPicture(messageId: String, thumb: String) {
        if (photos.begin(1) == 0) return
        viewModelScope.launch {
            try {
                val full = try { photo(messageId, 0) } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
                val (url, preview) = ImageAttachments.refit(full?.takeIf { it.isNotEmpty() } ?: thumb, com.nekko.protocol.PhotoEdit.MAX_EDGE)
                photos.added(url, preview)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                photos.failed("Couldn’t read that picture.")
            }
        }
    }

    fun addPhotos(resolver: ContentResolver, uris: List<Uri>, afterEach: (Uri) -> Unit = {}) {
        if (uris.isEmpty()) return
        val n = photos.begin(uris.size)
        uris.drop(n).forEach(afterEach)
        uris.take(n).forEach { uri ->
            viewModelScope.launch {
                try {
                    val (url, preview) = ImageAttachments.encode(resolver, uri, maxSide = if (isImageChat) com.nekko.protocol.PhotoEdit.MAX_EDGE else ImageAttachments.MAX_SIDE)
                    photos.added(url, preview)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    photos.failed("Couldn’t read that image.")
                } finally {
                    afterEach(uri)
                }
            }
        }
    }
    fun stop() = controller.stop()
    // ---- answers and approvals as pending response messages (decision 0081, #2497) ----

    /** The computer this chat is on; its responses never go to another one. */
    private val computerId: String? = repo.state.value.activeId

    /** This chat's response messages: waiting, being sent, sent, no longer pending or failed. */
    val responses: StateFlow<List<com.nekko.android.data.ResponseMessage>> =
        combine(repo.responses.items, repo.state.map { it.activeId }.distinctUntilChanged()) { list, active ->
            if (active == computerId) list.filter { it.sessionId == sessionId } else emptyList()
        }.stateIn(viewModelScope, kotlinx.coroutines.flow.SharingStarted.Eagerly, emptyList())

    /** The approval card, unless a response to it is already a message. */
    fun shownApproval(a: com.nekko.protocol.Approval?) = a?.takeUnless { repo.responses.contains(sessionId, it) }

    /** This chat's folders and repositories (#2415): reads plain, changes signed with the phone's Change key. */
    val environment = ChatEnvironment(
        sessionId,
        read = { channel, args -> repo.caller.call(channel, *args.toTypedArray()) },
        // A first clone can take minutes; the computer stops it at 15 (same wait as the iPhone).
        change = { channel, args -> repo.callChange(channel, args, timeoutMs = 16 * 60_000L) },
        folders = { repo.state.value.workspaces },
        onFolders = repo::setWorkspaces,
    )

    /** The question card, unless an answer to it is already a message. */
    fun shownQuestion(q: com.nekko.protocol.AskRequest?) = q?.takeUnless { repo.responses.contains(sessionId, it) }

    private fun mine() = check(repo.state.value.activeId == computerId) { "This chat belongs to another computer." }

    /**
     * Allow or Deny, once: kept as a response message bound to this exact approval, sent now if the
     * computer is reachable and it still waits, else when it is back. [words] says it in the phone's language.
     */
    suspend fun approve(ok: Boolean, words: (Boolean, String) -> String = { yes, tool -> "${if (yes) "Allow" else "Deny"} $tool" }) {
        val a = shownApproval(ui.value.approval) ?: return
        mine()
        repo.responses.approve(sessionId, a, ok, words)
        send(a.call.id)
    }

    suspend fun answer(answers: List<AskAnswer>) {
        val q = shownQuestion(ui.value.question) ?: return
        mine()
        repo.responses.answer(sessionId, q, answers)
        send(q.callId)
    }

    /**
     * Send what waits, in the view model's scope: the card that asked steps aside the moment its
     * message exists, and its own scope going must not cut the send short (back to Pending).
     */
    private suspend fun send(callId: String) {
        viewModelScope.launch {
            repo.responses.flush()
            if (responses.value.any { it.callId == callId && it.status == com.nekko.android.data.ResponseMessage.Status.SENT }) controller.responded(callId)
        }.join()
    }

    /** Try again, with the same fresh check; reconnects first when the computer is away. */
    fun retryResponse(id: String) {
        if (repo.state.value.activeId != computerId) return
        if (!repo.responses.retry(id)) return
        if (repo.state.value.conn != RelayState.ONLINE) repo.reconnect()
        viewModelScope.launch { repo.responses.flush() }
    }

    /** Remove an unsent response; its card comes back if the computer still waits on it. */
    fun cancelResponse(id: String) {
        if (repo.state.value.activeId != computerId) return
        repo.responses.cancel(id)
    }

    // Always allow changes the chat's tool policy: never queued, online only (decision 0081).
    suspend fun alwaysAllowTool(stepUp: StepUpProof? = null) = controller.alwaysAllowTool(stepUp)
    suspend fun answerVoice(callId: String, text: String, authorized: () -> Boolean) = controller.answerVoice(callId, text, authorized)

    private fun env(s: ComputersState) = ChatEnv(
        conn = s.conn,
        denied = s.denied,
        defaults = s.defaults,
        computerName = s.active?.name ?: "your computer",
        models = s.models,
        canQueue = true,
        strategy = s.pcSettings.orchestrationStrategy,
        imageGeneration = s.imageGeneration,
        savedModes = s.pcSettings.savedModes,
        defaultMode = s.pcSettings.effectiveMode,
        defaultEffort = s.pcSettings.effort,
    )
}
