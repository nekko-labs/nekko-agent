package com.nekko.android.chat

import com.nekko.android.data.Outbox

import com.nekko.android.data.Caller
import com.nekko.android.util.plainText
import com.nekko.protocol.AUTO_MODEL_ID
import com.nekko.protocol.ModeState
import com.nekko.protocol.SavedMode
import com.nekko.protocol.SavedModes
import com.nekko.protocol.catalogEffort
import com.nekko.protocol.supportedOverride
import com.nekko.protocol.AgentEvent
import com.nekko.protocol.Approval
import com.nekko.protocol.AskAnswer
import com.nekko.protocol.AskRequest
import com.nekko.protocol.BegunTurns
import com.nekko.protocol.Block
import com.nekko.protocol.ChatMessage
import com.nekko.protocol.Channels
import com.nekko.protocol.ContextUsage
import com.nekko.protocol.DenyReason
import com.nekko.protocol.Effort
import com.nekko.protocol.LiveTurn
import com.nekko.protocol.ModelInfo
import com.nekko.protocol.PendingInput
import com.nekko.protocol.RelayState
import com.nekko.protocol.RemoteDefaults
import com.nekko.protocol.Session
import com.nekko.protocol.SkillSummary
import com.nekko.protocol.StepUpProof
import com.nekko.protocol.StoppedReply
import com.nekko.protocol.Transcript
import com.nekko.protocol.promptToEdit
import com.nekko.protocol.queuePrompt
import com.nekko.protocol.sendOptions
import com.nekko.protocol.stoppedReply
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.contentOrNull
import kotlinx.coroutines.withContext
import kotlinx.coroutines.NonCancellable
import com.nekko.protocol.RelayException
import com.nekko.protocol.QueuedPrompt
import com.nekko.protocol.PcSettings
import com.nekko.protocol.SavedTranscripts

/** A turn can run for hours (long agent runs); don't time the request out. */
/** One read of older messages. The computer sends fewer when they are large. */
private const val EARLIER_PAGE = 100

/**
 * One load reads on until it has this many prompts: a turn's tool steps are messages too, and
 * fold to a line, so a page alone can add nothing to read.
 */
private const val EARLIER_PROMPTS = 5
private const val EARLIER_READS = 4

const val TURN_TIMEOUT_MS: Long = 12L * 60 * 60 * 1000

/** What [ChatController] owns: the saved session plus the live overlay. */
data class ChatState(
    val paged: Boolean = false,
    val loadingEarlier: Boolean = false,
    val earlierFailed: Boolean = false,
    val session: Session? = null,
    val turn: LiveTurn = LiveTurn(),
    val loadError: String? = null,
    /** The computer's runnable skills, re-read with the chat; empty until loaded or on an older computer. */
    val skills: List<SkillSummary> = emptyList(),
    /** The computer's count of the chat's context window (`context:preview`); null until it answers or on an older computer. */
    val context: ContextUsage? = null,
    /** Privacy Shield's marks for the draft (decision 0141); see [ChatUi.privacyMarks]. */
    val privacyMarks: List<com.nekko.protocol.PrivacyMark> = emptyList(),
    /** When the transcript on screen is the phone's saved copy (the computer hasn't answered yet), when it was saved. */
    val savedAt: Long? = null,
    /** The earlier upload the person picked for the next Voice turn (a bare file name); null uses the newest. */
    val voiceUpload: String? = null,
)

/** Connection facts the chat screen reads from the computers store. */
data class ChatEnv(
    val conn: RelayState = RelayState.IDLE,
    val denied: DenyReason? = null,
    val defaults: RemoteDefaults = RemoteDefaults(),
    val computerName: String = "your computer",
    /** The computer's model lists by provider, for the model's name. */
    val models: Map<String, List<ModelInfo>> = emptyMap(),
    /** Prompts sent while the computer is out of reach wait in the outbox instead of being refused. */
    val canQueue: Boolean = false,
    /** How the computer's agents delegate ([PcSettings.orchestrationStrategy]). */
    val strategy: String? = null,
    val imageGeneration: Boolean = false,
    /** The computer's saved modes (null from a computer that sends none) and its default tool policy and effort, for naming the chat's mode (#5135). */
    val savedModes: List<SavedMode>? = null,
    val defaultMode: PcSettings.ChatMode = PcSettings.ChatMode.GUARDRAILS,
    val defaultEffort: Effort? = null,
)

/** The composer's context gauge, with [draftTokens] of unsent message counted as the desktop's does. */
fun ChatUi.contextGauge(draftTokens: Long = 0): com.nekko.protocol.ContextGauge? =
    com.nekko.protocol.ContextGauge.of(context, contextReported, contextCatalogWindow, draftTokens, contextStreamed)

/** Everything the chat screen renders. Pure projection of [ChatState] + [ChatEnv]. */
data class ChatUi(
    val ready: Boolean,
    val title: String,
    val subtitle: String,
    val blocks: List<Block>,
    val running: Boolean,
    /** Claude Code is compacting the chat's context: the transcript says so until it ends. */
    val compacting: Boolean = false,
    /** Why Claude Code's last compaction in this turn failed. */
    val compactionError: String? = null,
    val approval: Approval?,
    val question: AskRequest?,
    val error: String?,
    val blocked: String?,
    val queued: List<String>,
    /** The queue as the computer holds it (what an edit is checked against), same order as [queued]. */
    val queuedPrompts: List<QueuedPrompt> = emptyList(),
    val rate: Double?,
    val skills: List<SkillSummary> = emptyList(),
    /** Older messages the computer kept back from the phone; they stay on the computer. */
    val omittedMessages: Int = 0,
    val paged: Boolean = false,
    val loadingEarlier: Boolean = false,
    val earlierFailed: Boolean = false,
    val providerId: String? = null,
    val modelId: String? = null,
    /** The model's name from the computer's list, else its id. */
    val modelName: String? = null,
    val automaticModel: Boolean = false,
    /** The chat's own effort; null follows the computer's setting. */
    val effort: Effort? = null,
    /** The chat's run settings ([RunOption]). */
    val runOptions: Map<String, JsonElement> = emptyMap(),
    /** The tools this chat may not call. */
    val disabledTools: List<String> = emptyList(),
    /** MCP tools this chat runs without asking ("Always allow this tool", decision 0054). */
    val allowedMcpTools: List<String> = emptyList(),
    /** Recipients this chat writes to without asking (decision 0063). */
    val knownRecipients: List<String> = emptyList(),
    /** The chat's own tool policy; null follows the computer's default. */
    val mode: PcSettings.ChatMode? = null,
    /** The transcript is the phone's saved copy, saved then: read-only until the computer answers (OF-5). */
    val savedAt: Long? = null,
    /** The computer is out of reach and what is sent waits on the phone: says so under the box, without blocking it. */
    val sendsLater: String? = null,
    /** The computer may run a reply's `secure-run` card: not in a sandbox or from a sub-agent's own transcript. */
    val takesSecureRuns: Boolean = false,
    /** A typed follow-up can run here or in a sub-agent: only while the computer can say delegation will run. */
    val offersSubagent: Boolean = false,
    val context: ContextUsage? = null,
    /**
     * Privacy Shield's marks for the draft (decision 0141, #2600): the values the computer
     * will replace before a cloud model reads them. Empty while the shield is off, the
     * model is local, or the computer is too old to answer.
     */
    val privacyMarks: List<com.nekko.protocol.PrivacyMark> = emptyList(),
    /** [context]'s count plus about one token per four characters streamed this turn; null until the computer answers. */
    val contextTokens: Long? = null,
    /** A Claude Agent chat's context as Claude Code reported it; it replaces [context]'s estimate in the gauge. */
    val contextReported: com.nekko.protocol.ContextGauge.Reported? = null,
    /** The chat's model's window from the computer's model list, when the provider gives one. */
    val contextCatalogWindow: Long? = null,
    /** About one token per four characters the running reply has streamed; 0 between turns. */
    val contextStreamed: Long = 0,
    val chatType: String? = null,
    /** The two languages this chat translates between while it is on. */
    val interpret: com.nekko.protocol.Interpret? = null,
    val imageParams: com.nekko.protocol.ImageChatParams? = null,
    /** A Voice chat's saved settings; null until they are first saved (the settings sheet then opens by itself). */
    val voiceParams: com.nekko.protocol.VoiceChatParams? = null,
    /** Files attached to the chat on the computer (names are all the phone shows), and the earlier one picked for the next Voice turn. */
    val attachedPaths: List<String> = emptyList(),
    val voiceUpload: String? = null,
    /** Whether the Configurations panel was left open on this chat; null when it never chose. */
    val configurationsOpen: Boolean? = null,
    /** The chat's folder on the computer, shown after + in the composer; null for none. */
    val workspaceId: String? = null,
    /** The chat's other folders, beside [workspaceId]. */
    val supportingWorkspaceIds: List<String> = emptyList(),
    /** Advanced Configurations' other rows (#5707): the chat's skills, saved prompts, MCP servers and connectors off, delegation, reading other chats. */
    val approachSkills: List<String> = emptyList(),
    val savedPromptIds: List<String> = emptyList(),
    val disabledMcpServers: List<String> = emptyList(),
    val disabledConnectors: List<String> = emptyList(),
    val orchestrationMode: String? = null,
    val readOtherChats: Boolean? = null,
    /** The chat has messages: where it runs is fixed. */
    val started: Boolean = false,
    /** Each finished reply's measurements, by the id of the block they follow (#2112, the iPhone's #1911). */
    val footers: Map<String, com.nekko.protocol.TurnDetails> = emptyMap(),
    val strategies: Map<String, com.nekko.protocol.TurnStrategy> = emptyMap(),
    /** Changes whenever [blocks] changed anywhere but its last block (see [ChatProjector]). */
    val layout: Int = 0,
    /** The saved mode this chat is in, edited or Custom: the mode line's name and icons (#5135). Null before the chat loads. */
    val modeState: ModeState? = null,
    /** Why the chat's last reply ended early, once nothing runs or waits on the person. */
    val stopped: StoppedReply? = null,
    /** Retry, Continue and Edit message would reach the computer. */
    val canCarryOn: Boolean = false,
    /** The chat's settings were changed since the stopped turn began: Continue runs with them. */
    val optionsChanged: Boolean = false,
    /** The prompt the stopped reply answered, for Edit message; null when there is none to edit. */
    val promptToEdit: ChatMessage? = null,
)

/**
 * A chat that lives on the computer: the logic of `apps/mobile/src/chat/useRemoteChat.ts`
 * without Android. The saved session is the source of truth; while a turn
 * runs, `agent:event`s fold into a live overlay, and the session is re-read
 * when the turn ends (or after a reconnect, in case events were missed while
 * the phone was asleep).
 */
class ChatController(
    val sessionId: String,
    private val caller: Caller,
    private val scope: CoroutineScope,
    private val env: () -> ChatEnv,
    private val now: () -> Long = System::currentTimeMillis,
    /** Each prompt's `clientMessageId`: a repeat of it is taken once only. */
    private val newId: () -> String = { java.util.UUID.randomUUID().toString() },
    /** Offline mode: every prompt is on disk until the computer lists it; null sends without one (tests, previews). */
    private val outbox: Outbox? = null,
    /** The last chats opened, kept to read offline (OF-5); null keeps none. */
    private val saved: SavedTranscripts? = null,
    /**
     * A guarded `session:setOptions` (one that widens what the agent may do without asking): sent
     * the way a mode raise is, signed with this phone's Change proof, and with [StepUpProof] when the
     * computer asked for one. Null sends it plain (tests, previews).
     */
    private val guarded: (suspend (channel: String, args: List<JsonElement>, stepUp: StepUpProof?) -> JsonElement)? = null,
    /** Generation always uses the existing authorized Change path, never an unsigned fallback. */
    private val generateImage: (suspend (JsonElement) -> JsonElement)? = null,
    /** A Voice turn: the same signed Change path as [generateImage]. */
    private val voiceTurn: (suspend (JsonElement) -> JsonElement)? = null,
    /** Reading a part or line again, or switching its take: signed like [voiceTurn], with the channel named. */
    private val voiceRedo: (suspend (channel: String, request: JsonElement) -> JsonElement)? = null,
    /**
     * A prompt sent from this phone got its finished reply (`done`), for the GitHub star ask.
     * Never for a reply that failed or was stopped, nor for turns this phone did not start here:
     * queued prompts, the outbox, automations, the computer's own sends.
     */
    private val onPromptReplied: () -> Unit = {},
    /** What each chat's last turn began with; outlives this screen, so leaving the chat keeps "Continue with changes". */
    private val begun: BegunTurns = BegunTurns(),
    /** The computer turned an edited prompt down after the old one was cut: its words go back to the message box. */
    private val onEditRefused: (text: String, skill: SkillSummary?, images: List<String>) -> Unit = { _, _, _ -> },
) {
    private val _state = MutableStateFlow(ChatState())

    /** The runnable skills were read once; a failed or older-computer read leaves this false, so the next re-read tries again. */
    @Volatile private var skillsRead = false

    /** The running turn was started by [send] here, so its `done` counts ([onPromptReplied]). */
    @Volatile private var prompted = false
    val state: StateFlow<ChatState> = _state.asStateFlow()

    /** The reservation survives terminal events until the image RPC/authorization actually returns. */
    private class ImageSend(var job: kotlinx.coroutines.Job? = null, var error: String? = null)
    private var imageSend: ImageSend? = null
    private var imageRevision = 0L

    // Only join across a matching message at the same absolute position.
    private fun Session.join(held: Session?): Session {
        if (held == null || held.id != id || messages.isEmpty()) return this
        val at = omittedMessages - held.omittedMessages
        if (at <= 0 || held.messages.getOrNull(at)?.id != messages.first().id) return this
        return copy(messages = held.messages.take(at) + messages, omittedMessages = held.omittedMessages)
    }

    private suspend fun older(chat: Session): Session {
        val before = chat.messages.first().id
        val page = checkNotNull(Session.from(caller.call(Channels.SESSION_PAGE, JsonPrimitive(sessionId), JsonPrimitive(before), JsonPrimitive(EARLIER_PAGE))))
        check(page.id == chat.id && page.messages.isNotEmpty() && page.omittedMessages + page.messages.size == chat.omittedMessages)
        return chat.copy(messages = page.messages + chat.messages, omittedMessages = page.omittedMessages)
    }

    private suspend fun newest(paged: Boolean): Session? {
        val held = state.value.takeIf { it.savedAt == null && it.paged }?.session
        var chat = Session.from(caller.call(if (paged) Channels.SESSION_PAGE else Channels.SESSION_GET, JsonPrimitive(sessionId))) ?: return null
        if (!paged || held == null || held.messages.isEmpty()) return chat
        while (chat.omittedMessages >= held.omittedMessages + held.messages.size && chat.messages.size in 1..299) {
            try {
                chat = older(chat)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                break // Keep the newest contiguous window if history changed.
            }
        }
        return chat
    }

    suspend fun loadEarlier() {
        val initial = state.value
        val chat = initial.session ?: return
        if (!initial.paged || initial.loadingEarlier || initial.savedAt != null || chat.omittedMessages == 0) return
        if (!_state.compareAndSet(initial, initial.copy(loadingEarlier = true, earlierFailed = false))) return
        try {
            var read = chat
            var failure: Exception? = null
            for (i in 0 until EARLIER_READS) {
                try {
                    read = older(read)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    failure = e
                    break
                }
                val added = read.messages.dropLast(chat.messages.size)
                if (read.omittedMessages == 0 || added.count { it.role == "user" } >= EARLIER_PROMPTS) break
            }
            // A running turn may have re-read the chat meanwhile: the older messages still go before the same first one.
            _state.update {
                val now = it.session
                val joins = now != null && it.savedAt == null && now.omittedMessages == chat.omittedMessages && now.messages.firstOrNull()?.id == chat.messages.first().id
                it.copy(
                    session = if (joins) now!!.copy(messages = read.messages.dropLast(chat.messages.size) + now.messages, omittedMessages = read.omittedMessages) else now,
                    earlierFailed = failure != null,
                )
            }
            if (failure?.message?.contains("message-gone") == true) reload()
        } finally {
            _state.update { it.copy(loadingEarlier = false) }
        }
    }

    /**
     * Re-read the chat. The computer's runnable skills are read only on the first read, when the
     * connection came back ([refreshSkills]) and when no earlier read of them succeeded: a turn
     * ending, an answered card or a setting change cannot change them (the iPhone's `ChatModel`).
     */
    suspend fun reload(refreshSkills: Boolean = false) {
        val revision = imageRevision
        try {
            val paged = caller.sessionPages
            val (session, pending) = coroutineScope {
                val s = async { newest(paged) }
                val p = async {
                    try {
                        PendingInput.map(caller.call(Channels.CHAT_PENDING))
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        emptyMap()
                    }
                }
                s.await() to p.await()
            }
            if (refreshSkills || !skillsRead) scope.launch { loadSkills() }
            scope.launch { loadContext() }
            if (session == null) {
                saved?.remove(sessionId)
                _state.update { st ->
                    // A saved copy of a chat the computer no longer has is not shown.
                    st.copy(loadError = "This chat was deleted on your computer.", session = if (st.savedAt != null) null else st.session, savedAt = null)
                }
                return
            }
            // Rust image turns are separate from activeRun. Only the phone-safe monitor
            // exposes them on reopen; its capped list can prove running, never idle.
            val imageRunning = if (session.chatType == "image" || session.chatType == "voice") {
                try {
                    com.nekko.protocol.MonitorSummary.from(caller.call(Channels.MONITOR_SUMMARY)).running.any { it.id == sessionId }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    false
                }
            } else false
            saved?.save(session)
            val mine = pending[sessionId]
            // The computer lists these prompts: whatever the outbox still held of them was delivered.
            if (session.clientMessageIds.isNotEmpty()) outbox?.confirm(sessionId, session.clientMessageIds)
            // Before the state that shows it: the notice says "with changes" from its first frame.
            begun.read(sessionId, session, optionsOf(session), live = _state.value.turn.running || session.running || session.stoppedReply(now = now()) != null)
            _state.update { st ->
                val t = st.turn
                st.copy(
                    session = if (paged && st.savedAt == null) session.join(st.session) else session,
                    paged = paged, earlierFailed = false,
                    savedAt = null,
                    loadError = null,
                    // Mid-turn the overlay keeps streaming; mergeLive hides what the re-read
                    // session already holds. After the turn the session has it all.
                    turn = t.copy(
                        blocks = if (t.running) t.blocks else emptyList(),
                        approval = mine?.approval,
                        question = mine?.question,
                        running = t.running || mine != null || (imageRunning && revision == imageRevision),
                    ),
                )
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // Out of reach: the saved copy (if any) says so itself, under "Saved copy from …".
            showSavedCopy()
            if (_state.value.savedAt != null && !(e is RelayException && e.fromComputer)) return
            _state.update { it.copy(loadError = e.message ?: "Could not load this chat.") }
        }
    }

    /** Paint the saved copy while nothing better is on screen: at once when the chat opens, and when the computer can't be reached. */
    fun showSavedCopy() {
        if (_state.value.session != null) return
        val copy = saved?.saved(sessionId) ?: return
        _state.update { if (it.session != null) it else it.copy(session = copy.session, savedAt = copy.savedAt, loadError = null) }
        saved.touch(sessionId)
    }

    /**
     * The computer's skills, read again each time the chat loads, so what was
     * installed or removed there shows up here. A computer that doesn't serve
     * them (older version) or a failed read keeps the list it had.
     */
    suspend fun loadSkills() {
        try {
            val list = SkillSummary.list(caller.call(Channels.SKILLS_RUNNABLE))
            _state.update { it.copy(skills = list) }
            skillsRead = true
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Keep the previous list; the menu just offers what it last knew.
        }
    }

    /**
     * The chat's context totals, the same estimate as the desktop's gauge, read with
     * the chat and after each turn. An older computer refuses it; the ring stays empty.
     */
    suspend fun loadContext() {
        try {
            val c = ContextUsage.from(caller.call(Channels.CONTEXT_PREVIEW, JsonPrimitive(sessionId))) ?: return
            _state.update { it.copy(context = c) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Keep the last count.
        }
    }

    /** Whether the shield covers this chat, asked with an empty draft for the model and setting in its key. */
    private var shieldProbe: Pair<String, Boolean>? = null

    /**
     * Privacy Shield's marks for [draft], called a moment after it stops changing. The
     * computer is first asked with no draft whether the shield covers this chat, so a
     * draft leaves the phone only when it would be shielded.
     */
    suspend fun previewPrivacy(draft: String) {
        val session = _state.value.session
        if (session?.chatType == "image" || session?.chatType == "voice" || draft.isBlank() || draft.length > com.nekko.protocol.PrivacyChannels.DRAFT_CHARS) {
            clearPrivacyMarks()
            return
        }
        val key = "${session?.providerId}|${session?.modelId}|${session?.runOptions?.get("privacy")}"
        try {
            if (shieldProbe?.first != key) {
                val probe = com.nekko.protocol.PrivacyPreview.from(
                    caller.call(com.nekko.protocol.PrivacyChannels.PREVIEW, JsonPrimitive(sessionId), JsonPrimitive("")),
                )
                shieldProbe = key to (probe?.shields == true)
            }
            if (shieldProbe?.second != true) {
                clearPrivacyMarks()
                return
            }
            val preview = com.nekko.protocol.PrivacyPreview.from(
                caller.call(com.nekko.protocol.PrivacyChannels.PREVIEW, JsonPrimitive(sessionId), JsonPrimitive(draft)),
            ) ?: return
            _state.update { if (it.privacyMarks == preview.marks) it else it.copy(privacyMarks = preview.marks) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // An older computer refuses the channel: no marks, and the draft is not sent again for this key.
            if (shieldProbe?.first != key) shieldProbe = key to false
            clearPrivacyMarks()
        }
    }

    /** The draft was sent or cleared: no marks until the next one. */
    fun clearPrivacyMarks() {
        if (_state.value.privacyMarks.isNotEmpty()) _state.update { it.copy(privacyMarks = emptyList()) }
    }

    /**
     * Change this chat's model or effort on the computer, then re-read it. The computer
     * takes only a level, so the phone can't go back to "computer default". Throws so
     * the sheet can say why.
     */
    suspend fun setOptions(providerId: String? = null, modelId: String? = null, effort: Effort? = null) {
        val patch = buildJsonObject {
            providerId?.let { put("providerId", it) }
            modelId?.let { put("modelId", it) }
            val session = _state.value.session
            val env = env()
            val (currentProvider, currentModel) = resolveModel(session, env.defaults)
            val target = env.models.catalogEffort(providerId ?: currentProvider, modelId ?: currentModel)
            val switching = providerId != null || modelId != null
            val candidate = effort ?: Effort.parse(session?.effort).takeIf { switching }
            target.supportedOverride(candidate)?.let { put("effort", it.wire) }
        }
        if (patch.isEmpty()) return
        caller.call(Channels.SESSION_SET_OPTIONS, JsonPrimitive(sessionId), patch)
        reload()
    }

    /** Turns live translation on for this chat, or off for null: the same option call as the chat's other settings. */
    suspend fun setInterpret(pair: com.nekko.protocol.Interpret?) {
        caller.call(Channels.SESSION_SET_OPTIONS, JsonPrimitive(sessionId), com.nekko.protocol.Interpret.patch(pair))
        _state.update { it.copy(session = it.session?.copy(interpret = pair)) }
    }

    private var voiceFailure: kotlinx.coroutines.CompletableDeferred<Nothing>? = null

    /** Voice owns this request's completion, never the normal fire-and-forget/outbox send path. */
    suspend fun sendVoice(text: String, authorized: () -> Boolean): String = kotlinx.coroutines.withTimeout(300_000) {
        check(voiceFailure == null) { "A voice turn is already waiting." }
        val failure = kotlinx.coroutines.CompletableDeferred<Nothing>()
        voiceFailure = failure
        try {
            fun allowed() {
                check(authorized() && env().conn == RelayState.ONLINE) { "Voice stopped. Unlock and reconnect, then start again." }
            }
            fun preflight(session: Session?) {
                check(session?.id == sessionId) { "The selected chat changed. Voice stopped." }
                com.nekko.android.voice.VoiceTurn.preflight(session, env().conn == RelayState.ONLINE, authorized(),
                    _state.value.turn.running, outbox?.state?.value?.waitingFor(sessionId)?.isNotEmpty() == true)
                check(_state.value.savedAt == null && _state.value.turn.approval == null && _state.value.turn.question == null) { "This chat needs your attention before voice can start." }
            }
            allowed()
            preflight(_state.value.session)
            val before = Session.from(caller.call(Channels.SESSION_GET, JsonPrimitive(sessionId)))
            preflight(before)
            val pendingBefore = caller.call(Channels.CHAT_PENDING)
            check(pendingBefore is kotlinx.serialization.json.JsonObject && PendingInput.map(pendingBefore)[sessionId].let { it?.approval == null && it?.question == null }) { "This chat needs your attention before voice can send." }
            preflight(before)
            check(before != null && text.isNotBlank()) { "Nothing to send." }
            val (provider, model) = resolveModel(before, env().defaults)
            check(provider != null && model != null) { "Choose a default model on your computer first." }
            val id = newId()
            kotlinx.coroutines.currentCoroutineContext().ensureActive()
            allowed()
            _state.update { it.copy(turn = LiveTurn(running = true, blocks = listOf(Block.User("voice-$id", text, now())))) }
            coroutineScope {
                val request = async {
                    // No callWithId compatibility retry, no disk outbox, and never CHAT_QUEUE.
                    caller.callWithTimeout(300_000, Channels.CHAT_SEND, sendOptions(sessionId, provider, model, text, clientMessageId = id))
                }
                kotlinx.coroutines.selects.select<Unit> {
                    request.onAwait { }
                    failure.onAwait { }
                }
            }
            allowed()
            failure.takeIf { it.isCompleted }?.await()
            val after = Session.from(caller.call(Channels.SESSION_GET, JsonPrimitive(sessionId)))
            val pendingRaw = caller.call(Channels.CHAT_PENDING)
            val pending = PendingInput.map(pendingRaw)[sessionId]
            allowed()
            failure.takeIf { it.isCompleted }?.await()
            check(pendingRaw is kotlinx.serialization.json.JsonObject && pending?.approval == null && pending?.question == null) { "This chat needs your answer or approval. Voice stopped." }
            val reply = com.nekko.android.voice.VoiceTurn.reply(before, after, text, id)
            _state.update { it.copy(session = after, turn = LiveTurn(), savedAt = null, loadError = null) }
            reply
        } catch (e: CancellationException) {
            // Cancels the local wait only; it never aborts or resends the agent's turn.
            throw e
        } catch (e: Exception) {
            _state.update { it.copy(turn = it.turn.copy(error = e.message)) }
            throw e
        } finally {
            if (voiceFailure === failure) voiceFailure = null
        }
    }

    /** Uses raw controller state, not a potentially one-frame-old projected question. Never answers tool approvals. */
    suspend fun answerVoice(callId: String, text: String, authorized: () -> Boolean) {
        val question = _state.value.turn.question ?: error("That question is no longer waiting.")
        check(question.callId == callId && authorized()) { "That question is no longer waiting in this chat." }
        answer(question.questions.map { AskAnswer(it.id, listOf(com.nekko.protocol.ASK_OTHER_LABEL), text) })
    }

    /** Fold one event; returns true when the caller should [reload]. */
    fun onEvent(e: AgentEvent): Boolean {
        if (e.sessionId != sessionId) return false
        if (e is AgentEvent.Done || e is AgentEvent.Error || (e is AgentEvent.Other && e.type == "image_status")) imageRevision++
        if (e is AgentEvent.Error) imageSend?.error = e.message
        // An approval or question is no failure: it is answered by a tap in the chat, and the voice turn goes on after it.
        if (e is AgentEvent.Error) voiceFailure?.completeExceptionally(IllegalStateException(e.message))
        _state.update { it.copy(turn = Transcript.apply(it.turn, e)) }
        when (e) {
            is AgentEvent.Done -> if (prompted) {
                prompted = false
                onPromptReplied()
            }
            // A failure, and a stop (the computer ends a stopped turn with an error), never count.
            is AgentEvent.Error -> prompted = false
            else -> Unit
        }
        // Re-read the saved transcript when the turn ends, then drop the overlay it replaces.
        return e is AgentEvent.Done || e is AgentEvent.Error || e is AgentEvent.SessionMeta
    }

    /**
     * Send a prompt. Throws when the computer turned it down, so the composer
     * can keep the text. With the outbox, the prompt is on disk until the
     * computer lists it: offline, or behind prompts already waiting for this
     * chat, it waits there; a send that gets no answer is handed to it and
     * sent again with the same id, which the computer runs once.
     */
    suspend fun send(text: String, skill: SkillSummary? = null, images: List<String> = emptyList(), onRefused: () -> Unit = {}) {
        if (_state.value.session?.chatType == "image") {
            sendImage(text, skill, images)
            return
        }
        if (_state.value.session?.chatType == "voice") {
            sendVoice(text, skill, images)
            return
        }
        val ob = outbox
        val id = ob?.newId() ?: newId()
        if (ob != null) {
            if (env().conn != RelayState.ONLINE) {
                ob.add(sessionId, text, skill, images, id = id)
                return
            }
            // Anything already waiting for this chat goes first, in order.
            if (ob.state.value.waitingFor(sessionId).isNotEmpty()) {
                ob.add(sessionId, text, skill, images, id = id)
                ob.flushSoon()
                return
            }
            ob.add(sessionId, text, skill, images, id = id, direct = true)
        }
        if (_state.value.turn.running) {
            // Same as the desktop: a prompt sent mid-run waits its turn.
            try {
                val s = Session.from(callWithId(Channels.CHAT_QUEUE, id) { cid -> listOf(JsonPrimitive(sessionId), queuePrompt(text, skill, images, cid)) })
                if (s != null) _state.update { it.copy(session = s.join(it.session)) }
                ob?.drop(id)
            } catch (e: CancellationException) {
                throw e
            } catch (e: RelayException) {
                if (e.fromComputer || ob == null) {
                    ob?.drop(id)
                    throw e
                }
                // No answer: the outbox finds out, with the same id, when the computer is back.
                ob.endDirect(id)
            }
            return
        }
        val (providerId, modelId) = model()
        if (providerId == null || modelId == null) {
            ob?.drop(id)
            throw IllegalStateException("Choose a default model on your computer first.")
        }
        val at = now()
        _state.update {
            val shown = if (skill == null) text else "/${skill.name} $text".trim()
            it.copy(turn = LiveTurn(running = true, blocks = listOf(Block.User("pending-$at", shown, at, images))))
        }
        prompted = true
        _state.value.session.let { s -> if (s != null) begun.sending(sessionId, s, optionsOf(s)) }
        // Resolves only when the whole turn ends; the events carry the progress.
        scope.launch {
            try {
                callWithId(Channels.CHAT_SEND, id, TURN_TIMEOUT_MS) { cid -> listOf(sendOptions(sessionId, providerId, modelId, text, skill, images, cid)) }
                // The turn ended. The re-read confirms the prompt; if the chat doesn't list it, the outbox settles it.
                if (ob != null) {
                    reload()
                    if (id in ob.state.value.direct) {
                        ob.endDirect(id)
                        ob.flushSoon()
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                prompted = false
                begun.notSent(sessionId)
                if (ob != null && !(e is RelayException && e.fromComputer)) {
                    // No answer (the connection dropped): it may or may not have arrived. The outbox
                    // sends it again with the same id once the computer is back, and it runs once.
                    ob.endDirect(id)
                    _state.update { st ->
                        st.copy(turn = st.turn.copy(running = false, blocks = st.turn.blocks.filterNot { it.id == "pending-$at" }))
                    }
                    return@launch
                }
                ob?.drop(id)
                _state.update { it.copy(turn = it.turn.copy(running = false, error = e.message ?: "Couldn’t send that.")) }
                onRefused()
            }
        }
    }

    // ---- a reply that stopped early (#5593, the iPhone's ChatModel.resume and editPrompt) ----

    /** The way on must reach the computer now: it never waits in the outbox, where it would restart work later unasked. */
    private fun requireOnline() {
        if (env().conn != RelayState.ONLINE || _state.value.savedAt != null) throw RelayException(RECONNECT_TO_CARRY_ON)
    }

    private fun optionsOf(session: Session): List<Any?> = resolveModel(session, env().defaults).let { (p, m) -> BegunTurns.options(session, p, m) }

    /** Carry on the reply that stopped early (Retry, Continue) from the work it saved: no new message. */
    fun resume() {
        if (_state.value.turn.running) return
        requireOnline()
        val (providerId, modelId) = model()
        if (providerId == null || modelId == null) throw IllegalStateException(NO_MODEL)
        _state.value.session?.let { begun.resuming(sessionId, it, optionsOf(it)) }
        _state.update { it.copy(turn = LiveTurn(running = true)) }
        scope.launch {
            try {
                caller.callWithTimeout(TURN_TIMEOUT_MS, Channels.CHAT_SEND, sendOptions(sessionId, providerId, modelId, "", resume = true))
                reload()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // No answer (the connection dropped): the re-read on reconnect says how it went.
                val said = if (e is RelayException && e.fromComputer) e.message else null
                _state.update { it.copy(turn = it.turn.copy(running = false, error = said ?: it.turn.error)) }
            }
        }
    }

    /**
     * Edit message: the chat is cut back to before [prompt] on the computer, then [text] is sent in its
     * place with the prompt's own photos and skill. Everything that can be refused is checked before the cut.
     */
    suspend fun editPrompt(prompt: ChatMessage, text: String) {
        check(!_state.value.turn.running) { "Wait for this to finish." }
        requireOnline()
        val (providerId, modelId) = model()
        check(providerId != null && modelId != null) { NO_MODEL }
        check(outbox?.state?.value?.waitingFor(sessionId).isNullOrEmpty()) { "Send or delete the prompts waiting on this phone first." }
        val images = photosOf(prompt)
        val skill = prompt.skill?.let { (name, _) -> SkillSummary(name, "", "", "") }
        caller.call(Channels.SESSION_TRUNCATE, JsonPrimitive(sessionId), JsonPrimitive(prompt.id))
        // Cut: from here the words must not be lost, whatever happens to this screen's own work.
        withContext(NonCancellable) {
            reload()
            try {
                send(text, skill, images) { onEditRefused(text, skill, images) }
            } catch (e: Exception) {
                onEditRefused(text, skill, images)
                throw e
            }
        }
    }

    /** A saved prompt's photos, full size where the computer sends them, else the copy shown here. */
    private suspend fun photosOf(prompt: ChatMessage): List<String> = prompt.images.mapIndexedNotNull { i, thumb ->
        val full = try {
            (caller.call(Channels.SESSION_PHOTO, JsonPrimitive(sessionId), JsonPrimitive(prompt.id), JsonPrimitive(i)) as? JsonPrimitive)?.takeIf { it.isString }?.content
        } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
        full ?: thumb.ifEmpty { null }
    }

    private suspend fun sendImage(text: String, skill: SkillSummary?, images: List<String>) {
        val session = _state.value.session ?: throw RelayException("Wait for this chat to load.")
        require(skill == null) { "Image generation takes a prompt and photos to edit, not a skill. Remove the skill first." }
        // Photos make it an edit (#2230, decision 0069): at most four, PNG, JPEG or WebP, 6 MiB together.
        require(images.size <= com.nekko.protocol.PhotoEdit.MAX_PHOTOS) { "Up to ${com.nekko.protocol.PhotoEdit.MAX_PHOTOS} photos to edit from." }
        require(images.all(com.nekko.protocol.PhotoEdit::accepts)) { "Only PNG, JPEG or WebP photos can be edited." }
        require(com.nekko.protocol.PhotoEdit.fitsTotal(images)) { "These photos are too large together. Remove one and try again." }
        require(text.isNotBlank()) { "Describe the image to generate." }
        check(env().conn == RelayState.ONLINE) { "Reconnect to generate an image. Image prompts are never queued as text." }
        check(env().imageGeneration) { "This computer does not advertise image generation. Update Nekko Agent on the computer." }
        check(imageSend == null && !_state.value.turn.running && !session.running) { "Wait for this image to finish or stop it first." }
        val params = session.imageParams ?: throw RelayException("Choose and save image settings before generating.")
        val request = params.generation(sessionId, text, images)
        val generate = generateImage ?: throw RelayException("This phone cannot authorize image generation.")
        // Await authorization and the turn so a refusal/cancel keeps the composer's words.
        // There is no image idempotency token: never retry an ambiguous lost response automatically.
        val attempt = ImageSend()
        imageSend = attempt
        imageRevision++
        _state.update { it.copy(turn = LiveTurn(running = true, blocks = listOf(Block.User("pending-image-${now()}", text, now(), thumbs = images)))) }
        try {
            coroutineScope {
                // Stop cancels this child, including pending Change signing, not the composer's scope.
                // ChangeCalls checks cancellation again after the system authentication returns.
                val pending = async(start = kotlinx.coroutines.CoroutineStart.LAZY) { generate(request) }
                attempt.job = pending
                pending.await()
            }
            kotlinx.coroutines.currentCoroutineContext().ensureActive()
            // image_turns.rs reports generation failures as an error event plus Ok(null).
            attempt.error?.let { throw RelayException(it) }
            reload()
            attempt.error?.let { throw RelayException(it) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            _state.update { it.copy(turn = it.turn.copy(running = false, error = e.message ?: "Image generation failed. Reconnect and check the chat before trying again.")) }
            throw e
        } finally {
            if (imageSend === attempt) {
                imageSend = null
                imageRevision++
                _state.update { it.copy(turn = it.turn.copy(running = false)) }
            }
        }
    }

    /**
     * Run the chat's task on the computer. Narrate reads [text]; the other tasks work on the
     * recording this phone uploaded (the computer picks the chat's own upload, never a path). The
     * request carries no settings: the chat's saved ones are used (the computer says so when no
     * recording was uploaded). Never queued as text.
     */
    private suspend fun sendVoice(text: String, skill: SkillSummary?, images: List<String>) {
        val session = _state.value.session ?: throw RelayException("Wait for this chat to load.")
        require(skill == null && images.isEmpty()) { "Voice chats take words and a recording, not skills or photos." }
        val params = session.voiceParams ?: com.nekko.protocol.VoiceChatParams()
        require(!params.task.needsRecording || params.task != com.nekko.protocol.VoiceTask.CONVERT || params.voiceId != null) { "Choose the voice to convert to first." }
        val files = com.nekko.protocol.Uploads.candidates(session.attachedPaths, params.task)
        val chosen = _state.value.voiceUpload?.takeIf { it in files }
        // Narrate with no words reads a text or Markdown file already attached (the chosen one, else the newest).
        val script = if (params.task == com.nekko.protocol.VoiceTask.NARRATE && text.isBlank()) chosen ?: files.firstOrNull() else null
        require(params.task.needsRecording || text.isNotBlank() || script != null) { "Write or paste something to read aloud, or attach a text or Markdown file." }
        // Recordings use the newest upload unless the person picked an earlier one.
        val attachment = if (params.task.needsRecording) chosen else script
        check(env().conn == RelayState.ONLINE) { "Reconnect to run this on your computer. Voice work is never queued as text." }
        check(imageSend == null && !_state.value.turn.running && !session.running) { "Wait for this to finish or stop it first." }
        val request = params.turn(sessionId, text, attachment)
        val run = voiceTurn ?: throw RelayException("This phone cannot authorize voice work.")
        val attempt = ImageSend()
        imageSend = attempt
        imageRevision++
        val shown = text.ifBlank { script ?: params.task.wire }
        _state.update { it.copy(turn = LiveTurn(running = true, blocks = listOf(Block.User("pending-voice-${now()}", shown, now())))) }
        try {
            coroutineScope {
                val pending = async(start = kotlinx.coroutines.CoroutineStart.LAZY) { run(request) }
                attempt.job = pending
                pending.await()
            }
            kotlinx.coroutines.currentCoroutineContext().ensureActive()
            attempt.error?.let { throw RelayException(it) }
            reload()
            attempt.error?.let { throw RelayException(it) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            _state.update { it.copy(turn = it.turn.copy(running = false, error = e.message ?: "That didn’t finish. Check the chat before trying again.")) }
            throw e
        } finally {
            if (imageSend === attempt) {
                imageSend = null
                imageRevision++
                _state.update { it.copy(turn = it.turn.copy(running = false)) }
            }
        }
    }

    /** The earlier upload the person picked for the next turn (a bare file name); null uses the newest. */
    fun chooseUpload(name: String?) = _state.update { it.copy(voiceUpload = name) }

    /**
     * Read a narration part or a voice over line again, or make an earlier take the one in the recording. Signed;
     * the reply is the chat read again, so the card shows the new takes (its audio is fetched again when played).
     */
    suspend fun redoVoice(request: Pair<String, kotlinx.serialization.json.JsonObject>) {
        check(_state.value.session?.chatType == "voice") { "Not a Voice chat." }
        check(env().conn == RelayState.ONLINE) { "Reconnect to run this on your computer. Voice work is never queued as text." }
        check(!_state.value.turn.running && imageSend == null && _state.value.session?.running != true) { "Wait for this to finish or stop it first." }
        val run = voiceRedo ?: throw RelayException("This phone cannot authorize voice work.")
        val attempt = ImageSend()
        imageSend = attempt
        imageRevision++
        try {
            run(request.first, request.second)
            reload()
        } finally {
            if (imageSend === attempt) { imageSend = null; imageRevision++ }
        }
    }

    /** Put this Voice, Photo or Video chat in a saved configuration; the computer writes the settings and the chat is read again. */
    suspend fun applyConfiguration(configId: String) {
        val type = _state.value.session?.chatType
        check(com.nekko.protocol.MediaMode.ofChatType(type) != null) { "This chat has no Configurations." }
        check(env().conn == RelayState.ONLINE) { "Reconnect to use a saved configuration." }
        check(!_state.value.turn.running) { "Wait for this to finish." }
        caller.call(Channels.MEDIA_CONFIGURATIONS_APPLY, *com.nekko.protocol.MediaConfiguration.applyArgs(sessionId, configId).toTypedArray())
        reload()
    }

    /**
     * Make this chat a Photo, Video, Voice or ordinary chat, as the desktop's mode picker does; [type] is the
     * computer's name for it (`multimodal` for an ordinary one). A kind never set up starts in its starred configuration.
     */
    suspend fun setChatType(type: String, configurations: com.nekko.protocol.PcSettings) {
        check(_state.value.savedAt == null && !_state.value.turn.running && env().conn == RelayState.ONLINE) { "Reconnect and wait for this to finish before changing the mode." }
        val saved = Session.from(caller.call(Channels.SESSION_SET_OPTIONS, JsonPrimitive(sessionId), buildJsonObject {
            put("chatType", type)
            put("configurationsOpen", type != "multimodal")
        }))
        check(saved != null && (saved.chatType ?: "multimodal") == type) { "The computer did not change the mode. Update Nekko Agent on the computer." }
        reload()
        val mode = com.nekko.protocol.MediaMode.ofChatType(type) ?: return
        val session = _state.value.session ?: return
        if (if (mode == com.nekko.protocol.MediaMode.VOICE) session.voiceParams != null else session.imageParams != null) return
        val starred = configurations.defaultMediaConfigurations[mode] ?: return
        if (configurations.mediaConfigurations.any { it.id == starred }) applyConfiguration(starred)
    }

    /** Remember on the computer whether this chat's Configurations panel is open, as the desktop does. A failure only loses that. */
    suspend fun setConfigurationsOpen(open: Boolean) {
        if (env().conn != RelayState.ONLINE || com.nekko.protocol.MediaMode.ofChatType(_state.value.session?.chatType) == null) return
        _state.update { st -> st.copy(session = st.session?.copy(configurationsOpen = open)) }
        runCatching { caller.call(Channels.SESSION_SET_OPTIONS, JsonPrimitive(sessionId), kotlinx.serialization.json.buildJsonObject { put("configurationsOpen", open) }) }
    }

    /** A Video chat's model and shape (Photo's whole set goes through [setImageParams]). */
    suspend fun setVideoParams(params: com.nekko.protocol.ImageChatParams) {
        check(_state.value.session?.chatType == "video") { "Not a video chat." }
        check(env().conn == RelayState.ONLINE) { "Reconnect to change video settings." }
        check(!_state.value.turn.running) { "Wait for this to finish." }
        caller.call(Channels.SESSION_SET_OPTIONS, JsonPrimitive(sessionId), params.videoSessionOptions())
        reload()
    }

    suspend fun setVoiceParams(params: com.nekko.protocol.VoiceChatParams) {
        check(_state.value.session?.chatType == "voice") { "Not a Voice chat." }
        check(env().conn == RelayState.ONLINE) { "Reconnect to change voice settings." }
        check(!_state.value.turn.running) { "Wait for this to finish." }
        caller.call(Channels.SESSION_SET_OPTIONS, JsonPrimitive(sessionId), params.sessionOptions())
        reload()
    }

    suspend fun setImageParams(params: com.nekko.protocol.ImageChatParams) {
        check(_state.value.session?.chatType == "image") { "Not an image chat." }
        check(env().conn == RelayState.ONLINE) { "Reconnect to change image settings." }
        check(!_state.value.turn.running) { "Wait for the image to finish." }
        caller.call(Channels.SESSION_SET_OPTIONS, JsonPrimitive(sessionId), params.sessionOptions())
        reload()
    }

    /**
     * [channel] with the prompt's `clientMessageId`. A computer from before
     * exactly-once delivery refuses the unknown key: then the prompt goes as
     * before, without it.
     */
    private suspend fun callWithId(channel: String, id: String, timeoutMs: Long? = null, args: (String?) -> List<JsonElement>): JsonElement {
        suspend fun call(cid: String?) = args(cid).toTypedArray().let { a ->
            if (timeoutMs == null) caller.call(channel, *a) else caller.callWithTimeout(timeoutMs, channel, *a)
        }
        return try {
            call(id)
        } catch (e: RelayException) {
            if (!e.refusedClientMessageId) throw e
            // An older computer can't tell a repeat: the outbox lets go of this one.
            outbox?.drop(id)
            call(null)
        }
    }

    fun stop() {
        imageSend?.job?.cancel(CancellationException("Image generation stopped."))
        scope.launch {
            try {
                caller.call(Channels.CHAT_ABORT, JsonPrimitive(sessionId))
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Nothing to show: the turn either ends or keeps streaming.
            }
        }
    }

    suspend fun approve(ok: Boolean) {
        val a = _state.value.turn.approval ?: return
        _state.update { it.copy(turn = it.turn.copy(approval = null)) }
        caller.call(Channels.TOOL_APPROVE, JsonPrimitive(sessionId), JsonPrimitive(a.call.id), JsonPrimitive(ok))
    }

    /**
     * **Always allow this tool** (decision 0054), for an MCP call only ([offersToolScope]): save the
     * tool in the chat's `allowedMcpTools` (what the chat already allows, plus this one) before
     * releasing the call, so the computer stops asking for it in this chat. Never switches the chat
     * to YOLO. A refused or failed save throws and approves nothing, and the card stays; a
     * `step-up-required` refusal is thrown for the step-up sheet, which calls this again with [stepUp].
     */
    suspend fun alwaysAllowTool(stepUp: StepUpProof? = null) {
        val a = _state.value.turn.approval ?: return
        val name = a.call.name
        require(offersToolScope(name)) { "Only an MCP tool can be always allowed." }
        val allowed = ((_state.value.session?.allowedMcpTools ?: emptyList()) + name).distinct()
        val args = listOf(JsonPrimitive(sessionId), buildJsonObject { put("allowedMcpTools", JsonArray(allowed.map(::JsonPrimitive))) })
        val g = guarded
        if (g != null) g(Channels.SESSION_SET_OPTIONS, args, stepUp) else caller.call(Channels.SESSION_SET_OPTIONS, *args.toTypedArray())
        _state.update { s ->
            s.copy(
                session = s.session?.copy(allowedMcpTools = allowed),
                turn = if (s.turn.approval?.call?.id == a.call.id) s.turn.copy(approval = null) else s.turn,
            )
        }
        caller.call(Channels.TOOL_APPROVE, JsonPrimitive(sessionId), JsonPrimitive(a.call.id), JsonPrimitive(true))
    }

    /** The computer took this phone's response to [callId] (a pending response message, #2497): the card goes. */
    fun responded(callId: String) {
        _state.update { s ->
            val t = s.turn
            s.copy(turn = t.copy(
                approval = t.approval?.takeUnless { it.call.id == callId },
                question = t.question?.takeUnless { it.callId == callId },
            ))
        }
    }

    suspend fun answer(answers: List<AskAnswer>) {
        val q = _state.value.turn.question ?: return
        caller.call(Channels.CHAT_ANSWER, JsonPrimitive(sessionId), JsonPrimitive(q.callId), JsonArray(answers.map { it.toJson() }))
        _state.update { if (it.turn.question?.callId == q.callId) it.copy(turn = it.turn.copy(question = null)) else it }
    }

    // ---- the queue and forks (AN-29, the iPhone's IO-22 / IO-23) ----

    /**
     * Change the queued prompt at [index] before it runs, or remove it ([text]
     * null). The computer refuses when that prompt no longer reads [expect] (it
     * started, or the queue moved). Never offline: an edit made then could land
     * after the prompt ran. The queue is read again either way.
     */
    suspend fun editQueued(index: Int, expect: String, text: String?) {
        if (env().conn != RelayState.ONLINE) throw RelayException(RECONNECT_TO_EDIT_QUEUE)
        try {
            caller.call(Channels.CHAT_EDIT_QUEUED, JsonPrimitive(sessionId), JsonPrimitive(index), QueuedPrompt.edit(expect, text))
        } finally {
            withContext(NonCancellable) { reload() }
        }
    }

    /** Stop the reply and start the queued prompt at [index] on this chat's model. */
    suspend fun interruptQueued(index: Int) {
        if (env().conn != RelayState.ONLINE) throw RelayException(RECONNECT_TO_EDIT_QUEUE)
        val (providerId, modelId) = model()
        val args = buildList {
            add(JsonPrimitive(sessionId))
            add(JsonPrimitive(index))
            if (providerId != null && modelId != null) {
                add(buildJsonObject { put("providerId", providerId); put("modelId", modelId) })
            }
        }
        try {
            caller.call(Channels.CHAT_INTERRUPT_QUEUED, *args.toTypedArray())
        } catch (e: RelayException) {
            // The call stays open for the whole new reply, so running out of time is not a failure.
            if (e.fromComputer) throw e
        } finally {
            withContext(NonCancellable) { reload() }
        }
    }

    /** Where a fork from [block] cuts the chat, and what goes back in the new chat's message box. */
    data class ForkPoint(val before: String?, val seed: String?)

    /**
     * A prompt: the new chat ends before it, with that prompt to edit and send
     * (the desktop's split). A reply or step: the new chat keeps everything up
     * to the next prompt. Null for a block not saved yet (a reply streaming).
     */
    fun forkPoint(block: Block): ForkPoint? {
        val messages = _state.value.session?.messages ?: return null
        val at = messages.indexOfFirst { m -> m.id == block.id || m.toolCalls.any { it.id == block.id } }
        if (at < 0) return null
        val m = messages[at]
        if (block is Block.User && m.role == "user") {
            return ForkPoint(m.id, m.skill?.let { (name, input) -> "/$name $input".trim() } ?: m.content)
        }
        return ForkPoint(messages.drop(at + 1).firstOrNull { it.role == "user" }?.id, null)
    }

    /** The saved messages' and tool calls' ids, kept per session: whether a block can be forked, cheaply. */
    private var savedIds: Pair<Session?, Set<String>> = null to emptySet()

    /** Whether [block] is saved on the computer (not a reply still streaming), so the chat can be forked from it. */
    fun isSaved(block: Block): Boolean {
        val session = _state.value.session ?: return false
        if (savedIds.first !== session) {
            savedIds = session to session.messages.flatMapTo(HashSet()) { m -> listOf(m.id) + m.toolCalls.map { it.id } }
        }
        return block.id in savedIds.second
    }

    /** A fork: the new chat's id, and the prompt and its photos for its message box. */
    data class Forked(val id: String, val seed: String?, val images: List<String> = emptyList())

    /** Fork this chat on the computer from [block]: the new chat's id and the prompt for its message box. */
    suspend fun fork(block: Block): Forked {
        val point = forkPoint(block) ?: throw RelayException("Wait for this reply to finish, then fork.")
        val args = listOfNotNull(JsonPrimitive(sessionId), point.before?.let(::JsonPrimitive))
        val made = caller.call(Channels.SESSION_FORK, *args.toTypedArray()) as? kotlinx.serialization.json.JsonObject
        val id = made?.get("id")?.let { (it as? JsonPrimitive)?.contentOrNull } ?: throw RelayException("Your computer didn’t fork the chat.")
        // A prompt's photos come along, full size where the computer sends them, else the copy shown here.
        val prompt = point.before.takeIf { point.seed != null }
        val images = _state.value.session?.messages?.firstOrNull { it.id == prompt }?.let { photosOf(it) }.orEmpty()
        return Forked(id, point.seed?.takeIf { it.isNotEmpty() }, images)
    }

    private fun model(): Pair<String?, String?> = resolveModel(_state.value.session, env().defaults)

    companion object {
        const val RECONNECT_TO_CARRY_ON = "Reconnect to carry on this reply."
        private const val NO_MODEL = "Choose a default model on your computer first."

        /** Editing the computer's queue needs the computer. */
        const val RECONNECT_TO_EDIT_QUEUE = "Reconnect to change the queue. The computer may start the prompt meanwhile."

        /** Only MCP tools offer **Always allow this tool**: their server alone says what they do (`offersToolScope` on the desktop). */
        fun offersToolScope(toolName: String): Boolean = toolName.startsWith("mcp__")

        /** An MCP tool's name for people: `mcp__slack__post_message` reads "Post message (Slack)", as `toolPickerLabel` on the desktop. */
        fun mcpToolLabel(name: String): String {
            fun humanize(s: String): String {
                val words = s.replace(Regex("([a-z0-9])([A-Z])"), "$1 $2").replace(Regex("[_./:-]+"), " ").trim().split(Regex("\\s+")).filter { it.isNotEmpty() }.joinToString(" ")
                return if (words.isEmpty()) "Unnamed tool" else words.substring(0, 1).uppercase() + words.substring(1)
            }
            val parts = name.split("__")
            if (!name.startsWith("mcp__") || parts.size < 3) return humanize(name)
            return "${humanize(parts.drop(2).joinToString(" "))} (${humanize(parts[1].ifEmpty { "MCP" })})"
        }

        /** The session's own model, else the computer's default (never the `__auto__` sentinel). */
        fun resolveModel(session: Session?, defaults: RemoteDefaults): Pair<String?, String?> {
            val providerId = session?.providerId ?: defaults.defaultProviderId
            val modelId = session?.modelId?.takeIf { it != AUTO_MODEL_ID } ?: defaults.defaultModelId
            return providerId to modelId
        }

        /** Mid-turn the computer's count lags: add about one token per four characters streamed, as the desktop's live gauge does. */
        fun liveTokens(context: ContextUsage?, turn: LiveTurn): Long? = context?.usedTokens?.let { it + streamedTokens(turn) }

        /** What the running reply has added, about one token per four characters; 0 between turns. */
        fun streamedTokens(turn: LiveTurn): Long {
            if (!turn.running) return 0
            val chars = turn.blocks.sumOf { b ->
                when (b) {
                    is Block.User -> b.text.length
                    is Block.Compaction -> b.summary.length
                    is Block.Assistant -> b.text.length + (b.reasoning?.length ?: 0)
                    is Block.Tool -> b.label.length + (b.output?.length ?: 0)
                }
            }
            return (chars + 3L) / 4
        }

        /** [projector] keeps the parsed saved transcript between calls; a new one (the default) parses it afresh. */
        fun project(state: ChatState, env: ChatEnv, projector: ChatProjector = ChatProjector(), begun: BegunTurns = BegunTurns(), now: Long = System.currentTimeMillis()): ChatUi {
            val (providerId, modelId) = resolveModel(state.session, env.defaults)
            val unpaired = env.conn == RelayState.DENIED || env.denied != null
            val away = !unpaired && env.conn != RelayState.ONLINE
            val image = state.session?.chatType == "image"
            val voice = state.session?.chatType == "voice"
            val blocked = when {
                unpaired -> "This phone is no longer paired."
                image && away -> "Reconnect to generate an image. Image prompts are never queued as text."
                image && !env.imageGeneration -> "This computer does not advertise image generation. Update Nekko Agent on the computer."
                image && (state.session?.imageParams?.valid != true) -> com.nekko.protocol.ImageChatParams.INVALID
                image -> null
                voice && away -> "Reconnect to run this on your computer. Voice work is never queued as text."
                voice -> null
                // Offline mode: the prompt waits in the outbox; the model is settled when it is delivered.
                away && env.canQueue -> null
                away -> "${env.computerName} is ${if (env.conn == RelayState.OFFLINE) "offline" else "reconnecting"}."
                providerId == null || modelId == null -> "No model chosen for this chat. Set a default model on your computer."
                else -> null
            }
            val sendsLater = if (!image && !voice && away && env.canQueue) {
                "${env.computerName} is ${if (env.conn == RelayState.OFFLINE) "offline" else "reconnecting"}.\nPrompts you send wait on this phone."
            } else {
                null
            }
            val turn = state.turn
            val shown = projector.blocks(state.session, turn.blocks)
            // Out of reach with no saved copy: say so rather than load forever.
            val notSaved = if (state.session == null && state.loadError == null && away) {
                "This chat isn’t saved on this phone yet. It shows when ${env.computerName} answers."
            } else {
                null
            }
            // Once nothing runs or waits on the person.
            val stopped = if (turn.running || turn.approval != null || turn.question != null) null else state.session?.stoppedReply(now = now)
            return ChatUi(
                ready = state.session != null || state.loadError != null || notSaved != null,
                title = plainText(state.session?.title ?: "").ifEmpty { "Chat" },
                subtitle = listOfNotNull(modelId, env.computerName).joinToString(" · "),
                blocks = shown,
                layout = projector.layout,
                footers = projector.footers,
                strategies = projector.strategies,
                running = turn.running || ((image || voice) && state.session.running),
                compacting = turn.running && turn.compacting,
                compactionError = turn.compactionError,
                approval = turn.approval,
                question = turn.question,
                // The stopped-reply notice says a saved failure itself, so the live error doesn't say it twice.
                error = state.loadError ?: turn.error?.takeUnless { stopped != null && (it == stopped.message || (stopped.kind == StoppedReply.Kind.PAUSED && it == "Stopped")) } ?: notSaved,
                blocked = blocked,
                sendsLater = sendsLater,
                offersSubagent = blocked == null && sendsLater == null && state.session?.canOfferSubagent(env.strategy) == true,
                takesSecureRuns = state.session?.let { it.parentSessionId == null && it.executionMode != "sandbox" } == true,
                savedAt = state.savedAt,
                queued = state.session?.queue ?: emptyList(),
                queuedPrompts = state.session?.queued ?: emptyList(),
                rate = turn.rate,
                skills = if (image || voice) emptyList() else state.skills,
                paged = state.paged && state.savedAt == null && env.conn == RelayState.ONLINE,
                loadingEarlier = state.loadingEarlier, earlierFailed = state.earlierFailed,
                omittedMessages = state.session?.omittedMessages ?: 0,
                providerId = providerId,
                modelId = modelId,
                chatType = state.session?.chatType,
                interpret = state.session?.interpret,
                workspaceId = state.session?.workspaceId,
                supportingWorkspaceIds = state.session?.supportingWorkspaceIds.orEmpty(),
                approachSkills = state.session?.approachSkills.orEmpty(),
                savedPromptIds = state.session?.savedPromptIds.orEmpty(),
                disabledMcpServers = state.session?.disabledMcpServers.orEmpty(),
                disabledConnectors = state.session?.disabledConnectors.orEmpty(),
                orchestrationMode = state.session?.orchestrationMode,
                readOtherChats = state.session?.readOtherChats,
                started = state.session?.messages?.isNotEmpty() == true,
                imageParams = state.session?.imageParams,
                voiceParams = state.session?.voiceParams,
                attachedPaths = state.session?.attachedPaths ?: emptyList(),
                voiceUpload = state.voiceUpload,
                configurationsOpen = state.session?.configurationsOpen,
                automaticModel = !voice && !image && state.session?.modelId == AUTO_MODEL_ID,
                modelName = if (voice) "Voice" else if (image) state.session?.imageParams?.modelId ?: "Image model" else modelId?.let { id -> env.models[providerId]?.firstOrNull { it.id == id }?.name ?: id },
                effort = Effort.parse(state.session?.effort),
                runOptions = state.session?.runOptions ?: emptyMap(),
                disabledTools = state.session?.disabledTools ?: emptyList(),
                allowedMcpTools = state.session?.allowedMcpTools ?: emptyList(),
                knownRecipients = state.session?.knownRecipients ?: emptyList(),
                mode = state.session?.mode,
                modeState = state.session?.let { SavedModes.state(it, env.savedModes, env.defaultMode, env.defaultEffort) },
                context = state.context,
                privacyMarks = state.privacyMarks,
                contextTokens = liveTokens(state.context, turn),
                contextReported = state.session?.claudeCodeContext,
                contextCatalogWindow = modelId?.let { id -> env.models[providerId]?.firstOrNull { it.id == id }?.contextLength },
                contextStreamed = streamedTokens(turn),
                stopped = stopped,
                canCarryOn = stopped != null && env.conn == RelayState.ONLINE && state.savedAt == null && state.session?.parentSessionId == null,
                optionsChanged = stopped != null && state.session?.let { begun.changed(it.id, it, BegunTurns.options(it, providerId, modelId)) } == true,
                promptToEdit = if (stopped?.continues == true) state.session?.promptToEdit else null,
            )
        }
    }
}
