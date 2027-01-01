package com.nekko.android.beyond

import com.nekko.android.data.Caller
import com.nekko.protocol.AgentEvent
import com.nekko.protocol.AutomationAnswer
import com.nekko.protocol.AutomationFlow
import com.nekko.protocol.AutomationProposal
import com.nekko.protocol.Channels
import com.nekko.protocol.FlowChange
import com.nekko.protocol.FlowComputer
import com.nekko.protocol.FlowItem
import com.nekko.protocol.FlowModel
import com.nekko.protocol.FlowPage
import com.nekko.protocol.FlowState
import com.nekko.protocol.KeepResult
import com.nekko.protocol.PhoneRefusal
import com.nekko.protocol.RelayException
import com.nekko.protocol.SavedAutomations
import com.nekko.protocol.Session
import com.nekko.protocol.StepUpProof
import com.nekko.protocol.Stop
import com.nekko.protocol.TagKind
import com.nekko.protocol.Tags
import com.nekko.protocol.plainReply
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** A computer this phone is paired with, as the map names it. */
data class MapComputer(val id: String, val name: String, val icon: String?)

/** Where the last list of each computer is kept for when it is not the one connected. */
interface AutomationListCache {
    fun load(computerId: String): SavedAutomations?
    fun save(computerId: String, list: SavedAutomations)
    fun remove(computerId: String)
}

/** What the controller needs from the app: the connected computer, the others, signed changes and chats. */
interface MapHost {
    val linkEpoch: Long get() = 0L
    val activeId: String?
    fun online(): Boolean
    val caller: Caller
    fun computers(): List<MapComputer>

    /** A read-class caller for a computer that is not the active one, when its link is up now; null otherwise. */
    fun peerCaller(id: String): Caller?

    /** A signed Change call on the active computer, with the step-up when it asked for one. */
    suspend fun change(channel: String, args: List<JsonElement>, stepUp: StepUpProof?): JsonElement

    /** A real chat on the active computer, in Ask mode, titled [title]. */
    suspend fun createChat(title: String): String

    /** Send [text] to the chat and wait for the turn to end. */
    suspend fun send(chatId: String, text: String)

    /** Stop the answer a chat is working on (`chat:abort`, a plain call). */
    suspend fun abort(chatId: String)
    suspend fun session(chatId: String): Session?

    /** Write what the person did with a draft on the chat (`session:setOptions`, not a change). */
    suspend fun setOptions(chatId: String, options: JsonObject)
    val events: Flow<AgentEvent>
    fun now(): Long = System.currentTimeMillis()
}

/** What the reply bubble says, by the stop it is about when there is one. */
data class Saying(
    val text: String = "",
    val atStop: String? = null,
    val busy: Boolean = false,
    val chatId: String? = null,
    /** It cannot go on until something is answered in its chat. */
    val asks: Boolean = false,
    val error: Boolean = false,
    /** A fixed phrase the screen says in its own words, in place of [text]. */
    val note: SayNote? = null,
    /** The model's name, for [SayNote.CANNOT_DRAFT]. */
    val name: String? = null,
)

enum class SayNote { CANNOT_DRAFT, NO_ANSWER, STOPPED }

/** The model a new chat would open on is an agent app, which brings its own tools and cannot draft; no other model is set up. */
class CannotDraft(val label: String) : Exception("$label cannot change automations from here yet.")

/** What the map tells the person beside a draft. The screen says each in its own words. */
enum class MapNotice { STALE, LOST, OFFLINE, NOT_SAVED, GONE, NO_MODEL, SAVED, ON, NEEDS_ANSWER, REFUSED }

data class Notice(val kind: MapNotice, /** The computer's own words, when it gave some. */ val text: String? = null)

/** A draft on the map, and the automation it changes as it was when it came. */
data class MapDraft(val proposal: AutomationProposal, val callId: String, val chatId: String, val before: AutomationFlow? = null) {
    val key: String get() = (proposal as? AutomationProposal.Change)?.workflowId ?: DRAFT_KEY
}

/** The automation opened in place: its line as read with `automations:flow`. */
data class OpenFlow(
    val key: String,
    val loading: Boolean = false,
    val flow: AutomationFlow? = null,
    /** This computer does not give a flow: the steps are on the computer. */
    val denied: Boolean = false,
    val error: String? = null,
    val stops: List<Stop> = emptyList(),
)

data class MapState(
    val computers: List<FlowComputer> = emptyList(),
    val loaded: Boolean = false,
    val loading: Boolean = false,
    val error: String? = null,
    val page: FlowPage = FlowPage.AUTOMATIONS,
    val tags: Tags = Tags(),
    val open: String? = null,
    val flow: OpenFlow? = null,
    val step: String? = null,
    val saying: Saying? = null,
    val draft: MapDraft? = null,
    val draftBusy: Boolean = false,
    val notice: Notice? = null,
    /** A signed call was refused until a second factor is given: the screen asks and calls [keep] or [turnOn] again. */
    val needsStepUp: Boolean = false,
    /** Run now was sent for these since the map was opened, until their computer lists them again. */
    val started: Set<String> = emptySet(),
    /** What the connected computer's chat-made automations last answered, by id. Never kept on the phone. */
    val results: Map<String, String> = emptyMap(),
) {
    val items: List<FlowItem> get() = computers.flatMap { it.items }
    /** What the open automation needs its person for. Not while a draft is laid over it: that is what is looked at then. */
    val problems: List<com.nekko.protocol.FlowProblem> get() = flow?.flow?.takeIf { draft == null && openItem?.state == FlowState.NEEDS }?.let { com.nekko.protocol.FlowFacts.problems(it) }.orEmpty()
    val openItem: FlowItem? get() = open?.let { k -> items.firstOrNull { it.key == k } }
}

const val DRAFT_KEY = "draft"

/**
 * The Automations map for one connected computer (the iPhone's twin, spec/automation/flow-map.md): what
 * every paired computer lists, what is tagged and open, and the chat the message box talks to. Nothing is
 * saved without a press: [keep] and [turnOn] are the only calls that change an automation, each sent once,
 * never retried by themselves and never queued for later.
 */
class AutomationMapController(
    private val host: MapHost,
    private val cache: AutomationListCache?,
    private val scope: CoroutineScope,
) {
    private val _state = MutableStateFlow(MapState())
    val state: StateFlow<MapState> = _state.asStateFlow()

    /** One chat for each thing talked about, so a second message about it carries on. */
    private val chats = HashMap<String, String>()
    private var words = ""
    private var turn: Job? = null
    private var flowRead = 0

    init {
        // Unconfined: an event is handled as it arrives, so every word and draft is in before the turn's call returns.
        scope.launch(kotlinx.coroutines.Dispatchers.Unconfined) { host.events.collect(::onEvent) }
    }

    // ---- the list ----

    suspend fun load() {
        _state.update { it.copy(loading = true) }
        val active = host.activeId
        val computers = host.computers()
        val out = ArrayList<FlowComputer>()
        var error: String? = null
        var results = emptyMap<String, String>()
        for (c in computers) {
            if (c.id == active) {
                try {
                    val (tasks, workflows) = coroutineScope {
                        val t = async { host.caller.call(Channels.TASKS_LIST) }
                        val w = async { host.caller.call(Channels.WORKFLOWS_LIST) }
                        t.await() to w.await()
                    }
                    cache?.save(c.id, SavedAutomations.of(host.now(), workflows, tasks))
                    results = com.nekko.protocol.AutomationTask.list(tasks).mapNotNull { t -> t.lastResult?.let { t.id to it } }.toMap()
                    out += FlowComputer(c.id, c.name, c.icon, active = true, online = true, items = FlowModel.itemsOf(workflows, tasks, c.id, remote = false))
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    error = e.message ?: "Couldn’t read the automations."
                    out += saved(c, online = false)
                }
            } else {
                val live = host.peerCaller(c.id)
                if (live != null) {
                    try {
                        val (tasks, workflows) = coroutineScope {
                            val t = async { live.call(Channels.TASKS_LIST) }
                            val w = async { live.call(Channels.WORKFLOWS_LIST) }
                            t.await() to w.await()
                        }
                        cache?.save(c.id, SavedAutomations.of(host.now(), workflows, tasks))
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        // The last list stays.
                    }
                }
                out += saved(c, online = live != null)
            }
        }
        _state.update { it.copy(computers = out, loaded = true, loading = false, error = error, results = results) }
        // What is open may have changed there.
        _state.value.open?.let { k -> if (k != DRAFT_KEY && _state.value.draft == null) openFlow(k) }
    }

    private fun saved(c: MapComputer, online: Boolean): FlowComputer {
        val list = cache?.load(c.id)
        return FlowComputer(
            c.id, c.name, c.icon, active = false, online = online, asOf = list?.savedAt,
            items = if (list == null) emptyList() else FlowModel.itemsOf(kotlinx.serialization.json.JsonArray(list.workflows), kotlinx.serialization.json.JsonArray(list.tasks), c.id, remote = true),
        )
    }

    // ---- what is tapped ----

    fun page(page: FlowPage) = _state.update { it.copy(page = page, open = null, flow = null, step = null, saying = null, draft = null, notice = null) }

    fun tap(kind: TagKind, value: Any) = _state.update { s ->
        s.copy(tags = Tags.tap(s.tags, kind, value, s.items), open = null, flow = null, step = null, saying = null, draft = null, notice = null)
    }

    fun drop(kind: TagKind) = _state.update { it.copy(tags = it.tags.set(kind, null), saying = null) }

    fun clearTags() = _state.update { it.copy(tags = Tags()) }

    /** One level out: the draft, the step, the automation, then the tags. Returns whether there was a level to go out of. */
    fun out(): Boolean {
        val s = _state.value
        when {
            s.draft != null -> dismissLocal()
            s.saying != null -> _state.update { it.copy(saying = null) }
            s.step != null -> _state.update { it.copy(step = null) }
            s.open != null -> _state.update { it.copy(open = null, flow = null) }
            s.tags.any -> _state.update { it.copy(tags = Tags()) }
            else -> return false
        }
        return true
    }

    private fun dismissLocal() = _state.update { it.copy(draft = null, notice = null, saying = it.saying?.chatId?.let { c -> Saying(chatId = c) }, open = if (it.open == DRAFT_KEY) null else it.open, flow = if (it.open == DRAFT_KEY) null else it.flow) }

    fun pickStep(key: String) = _state.update { it.copy(step = if (it.step == key) null else key, saying = null) }

    // ---- opening one ----

    /** Open an automation in place and read its line. A computer that is not this one shows its shape only. */
    fun open(key: String) {
        if (_state.value.open == key) {
            _state.update { it.copy(open = null, flow = null, step = null, saying = null, draft = null, notice = null) }
            return
        }
        _state.update { it.copy(open = key, flow = null, step = null, saying = null, draft = null, notice = null) }
        scope.launch { openFlow(key) }
    }

    private suspend fun openFlow(key: String) {
        val item = _state.value.items.firstOrNull { it.key == key }
        if (item == null || item.remote || item.task || !host.online()) {
            _state.update { if (it.open == key) it.copy(flow = OpenFlow(key, stops = item?.stops.orEmpty(), denied = item?.remote == true)) else it }
            return
        }
        val read = ++flowRead
        _state.update { if (it.open == key) it.copy(flow = OpenFlow(key, loading = true, stops = item.stops)) else it }
        val result = readFlow(item.id)
        _state.update { s ->
            if (s.open != key || read != flowRead) s
            else s.copy(flow = result.copy(key = key, stops = result.flow?.let { f -> FlowModel.stopsOf(f.workflow, f.newestRun) } ?: item.stops))
        }
    }

    /** `automations:flow`, or why not. An older computer refuses it with `channel-denied`: its steps are on the computer. */
    private suspend fun readFlow(id: String): OpenFlow = try {
        val flow = AutomationFlow.from(host.caller.call(Channels.AUTOMATIONS_FLOW, JsonPrimitive(id)))
        if (flow == null) OpenFlow("", error = "gone") else OpenFlow("", flow = flow)
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        if ((e as? RelayException)?.refusal?.code == "channel-denied" || PhoneRefusal.parse(e.message)?.code == "channel-denied") OpenFlow("", denied = true)
        else OpenFlow("", error = e.message.orEmpty())
    }

    // ---- the message box ----

    /**
     * Send [text] (already with its scope words) to the chat for what is open, or for the map. The reply streams
     * into the bubble by the stop that was picked; the chat stays in the list to carry on there.
     */
    fun ask(text: String, title: String, topic: String) {
        val s = _state.value
        val at = s.step
        val place = s.open
        turn?.cancel()
        words = ""
        _state.update { it.copy(saying = Saying(busy = true, atStop = at), notice = null) }
        turn = scope.launch {
            try {
                val chat = (_state.value.draft?.chatId ?: chats[topic])?.takeIf { host.session(it) != null } ?: host.createChat(title).also { chats[topic] = it }
                _state.update { st -> if (st.saying != null) st.copy(saying = st.saying.copy(chatId = chat)) else st }
                host.send(chat, text)
                finished(chat, place)
            } catch (e: CancellationException) {
                throw e
            } catch (e: CannotDraft) {
                _state.update { st -> st.copy(saying = Saying(atStop = at, chatId = chats[topic], error = true, note = SayNote.CANNOT_DRAFT, name = e.label)) }
            } catch (e: Exception) {
                val noModel = e.message?.contains("default model") == true
                _state.update { st -> st.copy(saying = Saying(text = e.message.orEmpty(), atStop = at, chatId = chats[topic], error = true), notice = if (noModel) Notice(MapNotice.NO_MODEL) else st.notice) }
            }
        }
    }

    /** Stop the answer while it is being thought: the chat is told to stop and the bubble says so. */
    fun stop() {
        val say = _state.value.saying ?: return
        if (!say.busy) return
        turn?.cancel()
        _state.update { it.copy(saying = Saying(atStop = say.atStop, chatId = say.chatId, note = SayNote.STOPPED)) }
        say.chatId?.let { chat -> scope.launch { try { host.abort(chat) } catch (e: CancellationException) { throw e } catch (_: Exception) { } } }
    }

    /** Chats whose last draft the person turned down: the next message there says so once, or the model drafts it again. */
    private val takenBack = mutableSetOf<String>()

    /** True once for what is being talked about, if its last draft was turned down. */
    fun tookBack(topic: String): Boolean = (_state.value.draft?.chatId ?: chats[topic])?.let { takenBack.remove(it) } == true

    private suspend fun finished(chat: String, place: String?) {
        proposing?.join()
        val session = host.session(chat)
        val answered = session?.automationAnswers.orEmpty()
        // A draft the events missed is read from the chat again.
        if (session != null && _state.value.draft == null) {
            val withDraft = session.messages.filter { it.toolResult?.automation != null }
            val last = withDraft.lastOrNull { m ->
                val r = m.toolResult!!
                r.toolCallId !in answered && !AutomationProposal.replacedLater(session.messages, r.toolCallId, r.automation!!)
            }
            last?.toolResult?.let { propose(chat, it.toolCallId, it.automation!!) }
        }
        _state.update { s ->
            val text = plainReply(words)
            val keep = s.saying
            // Words with no draft say what happened; no words and no draft say that nothing came back.
            if (s.draft != null) s.copy(saying = Saying(text = text, atStop = keep?.atStop, chatId = chat))
            else if (keep?.error == true || keep?.asks == true) s
            else s.copy(saying = Saying(text = text, atStop = keep?.atStop, chatId = chat, note = if (text.isEmpty()) SayNote.NO_ANSWER else null))
        }
    }

    private fun onEvent(e: AgentEvent) {
        val chat = _state.value.saying?.chatId ?: return
        if (e.sessionId != chat) return
        when (e) {
            is AgentEvent.Text -> {
                words += e.delta
                _state.update { s -> s.saying?.let { s.copy(saying = it.copy(text = plainReply(words), busy = true, note = null)) } ?: s }
            }
            is AgentEvent.ToolCallStarted -> words = ""
            is AgentEvent.ToolResultReady -> e.result.automation?.let { propose(chat, e.result.toolCallId, it) }
            is AgentEvent.Question, is AgentEvent.ApprovalRequired -> _state.update { s ->
                s.saying?.let { s.copy(saying = it.copy(text = plainReply(words), asks = true, busy = false)) } ?: s
            }
            is AgentEvent.Error -> _state.update { s -> s.saying?.let { s.copy(saying = it.copy(text = e.message, error = true, busy = false)) } ?: s }
            else -> Unit
        }
    }

    // ---- a draft comes back ----

    /** A draft being drawn: the end of a turn waits for it. */
    private var proposing: Job? = null

    private fun propose(chat: String, callId: String, proposal: AutomationProposal) {
        if (_state.value.draft?.callId == callId) return
        proposing = scope.launch {
            if (_state.value.draft?.callId == callId) return@launch
            val key = when (proposal) {
                is AutomationProposal.New -> DRAFT_KEY
                is AutomationProposal.Change -> _state.value.items.firstOrNull { !it.remote && !it.task && it.id == proposal.workflowId }?.key ?: DRAFT_KEY
            }
            val before = (proposal as? AutomationProposal.Change)?.let { readFlow(it.workflowId).flow }
            _state.update { s ->
                s.copy(
                    draft = MapDraft(proposal, callId, chat, before), open = key, step = null, notice = if (proposal.atComputer) null else s.notice,
                    flow = OpenFlow(key, flow = before, stops = before?.let { f -> FlowModel.stopsOf(f.workflow, f.newestRun) }.orEmpty()),
                )
            }
        }
    }

    /** What the open line shows with a draft laid over it. */
    fun draftStops(s: MapState): List<Stop> {
        val d = s.draft ?: return s.flow?.stops.orEmpty()
        return FlowModel.stopsWith(d.proposal, d.before?.workflow)
    }

    /** The pressed Undo, or Not now: the draft goes away and the chat says so. Nothing was saved. */
    fun dismiss() {
        val d = _state.value.draft ?: return
        dismissLocal()
        takenBack += d.chatId
        scope.launch { noteAnswer(d, AutomationAnswer(AutomationAnswer.DISMISSED)) }
    }

    /**
     * Keep: read the automation again, lay the change over it and send `workflow:update` once. A changed
     * automation, a refusal, a lost reply: each is said, and the draft stays so Keep can be pressed again.
     */
    fun keep(stepUp: StepUpProof? = null) {
        val d = _state.value.draft ?: return
        val p = d.proposal as? AutomationProposal.Change ?: return
        if (p.atComputer || _state.value.draftBusy) return
        if (!host.online()) return notice(MapNotice.OFFLINE)
        _state.update { it.copy(draftBusy = true, notice = null, needsStepUp = false) }
        scope.launch {
            try {
                val live = AutomationFlow.from(host.caller.call(Channels.AUTOMATIONS_FLOW, JsonPrimitive(p.workflowId)))
                if (live == null) return@launch notice(MapNotice.GONE)
                when (val k = FlowChange.keep(p, live)) {
                    KeepResult.Stale -> notice(MapNotice.STALE)
                    is KeepResult.Patch -> {
                        val saved = try {
                            FlowChange.saved(host.change(Channels.WORKFLOW_UPDATE, FlowChange.updateArgs(p, k.patch), stepUp))
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            return@launch failed(e) { reread(p.workflowId) }
                        }
                        if (!saved) return@launch notice(MapNotice.NOT_SAVED)
                        noteAnswer(d, AutomationAnswer(AutomationAnswer.KEPT, p.workflowId))
                        _state.update { it.copy(draft = null, notice = null, saying = it.saying?.chatId?.let { c -> Saying(chatId = c) }) }
                        _state.update { it.copy(notice = Notice(MapNotice.SAVED)) }
                        load()
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                failed(e) {}
            } finally {
                _state.update { it.copy(draftBusy = false) }
            }
        }
    }

    private val starting = mutableSetOf<String>()

    /** Run now, on one the owner already set up: sent at once, never later. */
    fun runNow(item: FlowItem) {
        if (item.remote || item.key in _state.value.started) return
        if (!host.online()) return notice(MapNotice.OFFLINE)
        if (!starting.add(item.key)) return // a second press before the computer answered
        scope.launch {
            try {
                host.caller.call(if (item.task) Channels.TASK_RUN_NOW else Channels.WORKFLOW_RUN, JsonPrimitive(item.id))
                _state.update { it.copy(started = it.started + item.key, notice = null) }
                for (ms in listOf(1_500L, 4_000L, 10_000L, 20_000L)) {
                    kotlinx.coroutines.delay(ms)
                    if (host.online()) load()
                }
                _state.update { it.copy(started = it.started - item.key) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(started = it.started - item.key) }
                notice(MapNotice.REFUSED, e.message)
            } finally {
                starting -= item.key
            }
        }
    }

    /** Turn an automation that paused itself back on: one signed change, sent once. */
    fun turnBackOn(stepUp: StepUpProof? = null) {
        val f = _state.value.flow?.flow ?: return
        if (f.workflow["autoPaused"] !is JsonObject || _state.value.draftBusy) return
        if (!host.online()) return notice(MapNotice.OFFLINE)
        _state.update { it.copy(draftBusy = true, notice = null, needsStepUp = false) }
        scope.launch {
            try {
                val saved = FlowChange.saved(host.change(Channels.WORKFLOW_UPDATE, listOf(JsonPrimitive(f.id), JsonObject(mapOf("enabled" to JsonPrimitive(true)))), stepUp))
                notice(if (saved) MapNotice.ON else MapNotice.NOT_SAVED)
                load()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                failed(e) { load() }
            } finally {
                _state.update { it.copy(draftBusy = false) }
            }
        }
    }

    /** Turn on: `workflow:create` with the draft and `enabled: true`, sent once. */
    fun turnOn(stepUp: StepUpProof? = null) {
        val d = _state.value.draft ?: return
        val p = d.proposal as? AutomationProposal.New ?: return
        if (p.atComputer || p.refused != null || _state.value.draftBusy) return
        if (!host.online()) return notice(MapNotice.OFFLINE)
        _state.update { it.copy(draftBusy = true, notice = null, needsStepUp = false) }
        scope.launch {
            try {
                val reply = try {
                    host.change(Channels.WORKFLOW_CREATE, FlowChange.createArgs(p), stepUp)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    return@launch failed(e) { load() }
                }
                if (!FlowChange.saved(reply)) return@launch notice(MapNotice.NOT_SAVED)
                val id = FlowChange.createdId(reply)
                noteAnswer(d, AutomationAnswer(AutomationAnswer.ON, id))
                load()
                val opened = id?.let { w -> _state.value.items.firstOrNull { it.id == w && !it.remote }?.key }
                _state.update { it.copy(draft = null, open = opened, flow = null, notice = Notice(MapNotice.ON), saying = it.saying?.chatId?.let { c -> Saying(chatId = c) }) }
                opened?.let { openFlow(it) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                failed(e) {}
            } finally {
                _state.update { it.copy(draftBusy = false) }
            }
        }
    }

    private suspend fun failed(e: Exception, afterLost: suspend () -> Unit) {
        val refusal = (e as? RelayException)?.refusal ?: PhoneRefusal.parse(e.message)
        when {
            refusal?.asksForStepUp == true -> _state.update { it.copy(needsStepUp = true) }
            // A reply from the computer, in its own words: the draft stays, and Keep can be pressed again.
            e is RelayException && (e.fromComputer || e.refusal != null) -> notice(MapNotice.REFUSED, e.message)
            // No answer: it may have arrived. Say so and read it again; never send it again by itself.
            else -> {
                notice(MapNotice.LOST)
                afterLost()
            }
        }
    }

    private suspend fun reread(id: String) {
        val flow = readFlow(id).flow ?: return
        _state.update { s ->
            if (s.draft == null) s else s.copy(draft = s.draft.copy(before = flow), flow = (s.flow ?: OpenFlow(s.open ?: s.draft.key)).copy(flow = flow, stops = FlowModel.stopsOf(flow.workflow, flow.newestRun)))
        }
        load()
    }

    private fun notice(kind: MapNotice, text: String? = null) = _state.update { it.copy(notice = Notice(kind, text)) }

    private suspend fun noteAnswer(d: MapDraft, answer: AutomationAnswer) {
        try {
            host.setOptions(d.chatId, AutomationAnswer.options(d.callId, answer))
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // The save is done; only the chat's own copy of the answer is late.
        }
    }

    fun clearNotice() = _state.update { it.copy(notice = null, needsStepUp = false) }

    /** The state of the filters: how many of each, over what the other tags leave. */
    fun count(state: FlowState, s: MapState = _state.value): Int =
        s.items.count { s.tags.set(TagKind.STATE, null).hits(it) && it.state == state }
}
