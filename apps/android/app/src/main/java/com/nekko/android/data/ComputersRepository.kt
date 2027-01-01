package com.nekko.android.data

import com.nekko.protocol.AgentWatch
import com.nekko.protocol.ApplyResult
import com.nekko.protocol.SavedModeList
import com.nekko.protocol.NewChatStart
import com.nekko.protocol.SavedModes
import com.nekko.protocol.Session
import com.nekko.protocol.ConnectionLog
import com.nekko.protocol.NetworkPath
import com.nekko.protocol.RouteChoice
import com.nekko.protocol.RunnerAlert
import com.nekko.protocol.Tailnet
import com.nekko.protocol.Watchers
import com.nekko.protocol.RelayHint
import com.nekko.protocol.DenyReason
import com.nekko.protocol.AccountIdentity
import com.nekko.protocol.Reach
import com.nekko.protocol.Activity
import com.nekko.protocol.ActivityTracker
import com.nekko.protocol.AgentEvent
import com.nekko.protocol.AppInfo
import com.nekko.android.security.ChangeCalls
import com.nekko.protocol.ChangeSigner
import com.nekko.protocol.Channels
import com.nekko.protocol.E2E
import com.nekko.protocol.Events
import com.nekko.protocol.ModelInfo
import com.nekko.protocol.Pairing
import com.nekko.protocol.PairingLink
import com.nekko.protocol.PendingInput
import com.nekko.protocol.PublicProvider
import com.nekko.protocol.RelayConfig
import com.nekko.protocol.RelayException
import com.nekko.protocol.RelayState
import com.nekko.protocol.RemoteDefaults
import com.nekko.protocol.SavedChatList
import com.nekko.protocol.SessionSummary
import com.nekko.protocol.StepUpChallenge
import com.nekko.protocol.StepUpProof
import com.nekko.protocol.DraftStore
import com.nekko.protocol.SavedTranscripts
import kotlinx.coroutines.withTimeoutOrNull
import com.nekko.protocol.RouteSupervisor
import com.nekko.protocol.RouteReport
import com.nekko.protocol.ProbeStep
import com.nekko.protocol.ProbeNetwork
import com.nekko.protocol.JvmProbeNetwork
import com.nekko.protocol.Diagnostics
import com.nekko.protocol.OfflineFiles
import com.nekko.protocol.TerminalChannels
import com.nekko.protocol.TerminalEvent
import com.nekko.protocol.WorkspaceFolder
import com.nekko.protocol.WorkspacePath
import com.nekko.android.previews.PreviewLoader
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeout
import com.nekko.protocol.PcSettings
import com.nekko.protocol.catalogEffort
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.isActive
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

/** Fallback for older computers that report a platform but no hostname. */
fun osName(platform: String?): String = when (platform) {
    "win32" -> "Windows PC"
    "darwin" -> "Mac"
    "linux" -> "Linux PC"
    else -> DEFAULT_COMPUTER_NAME
}

const val DEFAULT_COMPUTER_NAME = "My computer"

/**
 * Computers this phone is paired with, and the live connection to the active
 * one. A port of `apps/mobile/src/services/computers.ts`. Pairing material
 * lives in [SecureStore] only; screens read the non-secret parts (name, relay
 * host, connection state, chat list) from [state]. The active computer is
 * the one screens act on; with [stayConnected] every other paired computer
 * keeps a light link of its own beside it ([Peer]), handed over when it
 * becomes active, so switching never dials again (the iPhone's fleet, decision 0047).
 */
class ComputersRepository(
    private val store: SecureStore,
    private val remotes: RemoteFactory,
    private val scope: CoroutineScope,
    private val deviceName: () -> String,
    /** PBKDF2 is slow on purpose (~1s): keep it off the main thread. */
    private val deriveKey: suspend (secret: String, room: String) -> ByteArray = { s, r ->
        withContext(Dispatchers.Default) { E2E.deriveKey(s, r) }
    },
    private val newId: () -> String = { UUID.randomUUID().toString() },
    private val now: () -> Long = System::currentTimeMillis,
    private val summariesDebounceMs: Long = 600,
    /** One provider's model list may take this long, like the desktop picker (MODEL_LIST_TIMEOUT_MS). */
    private val modelListTimeoutMs: Long = 6_000,
    /** One provider's limits are asked for at most this often, however many views show them. */
    private val limitsIntervalMs: Long = 10_000,
    /** A computer was forgotten: drop what the phone kept about it elsewhere (New chat defaults). */
    private val onForget: (id: String) -> Unit = {},
    /** How long a safety exit waits for the computer's answer before counting on the next connection. */
    private val exitTimeoutMs: Long = 8_000,
    /** How long a queued sign-out waits for the computer to come online at app start. */
    private val outboxConnectMs: Long = 20_000,
    /** Signs Change actions (AN-32): the Keystore key in the app, a software key in tests, none where unset. */
    private val changeSigner: ChangeSigner? = null,
    /** Signs every relay HELLO (decision 0036): the Keystore device key in the app, none in tests. */
    private val helloSigner: com.nekko.protocol.HelloSigner? = null,
    /** Which relay routes this phone may dial ([com.nekko.android.connection.RoutePolicy] in the app). */
    private val routeAllowed: (String) -> Boolean = { true },
    /** Each computer's drafts and outbox on disk ([OfflineFileStore] in the app); memory only when null. */
    private val offlineFiles: OfflineFiles? = null,
    private val draftDebounceMs: Long = 500,
    /** DNS and TCP for *Check routes* (IO-21); fakes in tests. */
    private val probeNetwork: ProbeNetwork = JvmProbeNetwork(),
    /** How long a route check's hello waits for the relay and the computer. */
    private val helloTimeoutMs: Long = 8_000,
    /** Keep a link open to every paired computer, not only the active one. */
    private val stayConnected: Boolean = false,
    /** The background queue saved chats are written on (#3413); null writes on the caller's thread (tests). */
    private val io: com.nekko.protocol.BackgroundIO? = null,
    /**
     * The account's computers that publish how to reach them (`reach` records, decision 0128), from Nekko Cloud sync.
     * Empty while signed out, so a phone with no sign-in changes nothing.
     */
    private val accountReach: StateFlow<List<Reach>> = MutableStateFlow(emptyList()),
    /** What the account HELLO needs, read just before dialing a computer that has no pairing; null while signed out or locked. */
    private val accountIdentity: (suspend () -> AccountIdentity?)? = null,
    /** Read the account again (a sync catch-up): a computer said `fleet-device` or `fleet-epoch`, which one more try can fix. */
    private val refreshAccount: (suspend () -> Unit)? = null,
    /** The bytes Nekko Cloud synced here of a computer's file, by its path there; null when there is no copy. */
    private val syncedFile: suspend (computerId: String, computerName: String, path: String) -> ByteArray? = { _, _, _ -> null },
) {
    /** The active computer's composers, kept until their prompt is sent (offline mode, the iPhone's drafts). */
    val drafts = DraftStore(offlineFiles, scope, draftDebounceMs)

    /** The last chats opened, to read while the computer is out of reach (OF-5); kept only while the setting is on. */
    val transcripts = SavedTranscripts(io = io, now = now)

    /** What each chat's last turn began with, for a stopped reply's "Continue with changes". */
    val begunTurns = com.nekko.protocol.BegunTurns()

    /** Hand the saves still waiting to the background queue now: the app is going to the background and may end. */
    fun flushSaves() {
        transcripts.flushNow()
        chatListCache?.flush()
    }

    /** *Keep recent chats to read offline*: on keeps them from now; off deletes every computer's copies. */
    fun setKeepTranscripts(on: Boolean) {
        val f = offlineFiles ?: return
        if (on) {
            transcripts.use(f, _state.value.activeId)
            return
        }
        // Each computer's copies, then none kept from now on.
        _state.value.computers.forEach { c ->
            transcripts.use(f, c.id)
            transcripts.keepOnly(emptySet())
            // The deletions run on the background queue: wait, so none is left behind when the setting is off.
            transcripts.flush()
        }
        transcripts.use(null, _state.value.activeId)
    }

    /** Prompts written offline, or whose send dropped, delivered once the computer is reachable. */
    val outbox = Outbox(
        files = offlineFiles,
        drafts = drafts,
        caller = { client.takeIf { _state.value.conn == RelayState.ONLINE } },
        defaults = { _state.value.defaults },
        scope = scope,
        newId = newId,
        now = now,
        modelEffort = { remote, pick ->
            if (client === remote) _state.value.models.catalogEffort(pick.providerId, pick.modelId) else null
        },
    )

    /**
     * Answers and one-time approvals written while the computer was away, bound to the request
     * they answer and sent only if it still waits unchanged (decision 0081, #2497).
     */
    val responses = PendingResponses(
        files = offlineFiles,
        connection = { client.takeIf { _state.value.conn == RelayState.ONLINE } },
        newId = newId,
    )

    init {
        // A chat started offline now exists, and a delivered prompt changed its chat: read the list again.
        outbox.onDelivered = { _, _ -> scheduleSummaries() }
        if (changeSigner != null) outbox.sign = { channel, args -> callChange(channel, args) }
    }

    /** *Sign out this phone* not yet heard by the computer (SK-8). */
    private val signOuts = SignOutOutbox(store)

    private val _state = MutableStateFlow(ComputersState())
    val state: StateFlow<ComputersState> = _state.asStateFlow()

    private val log = ConnectionLog()
    private var loggedComputer: String? = null
    private val _connectionLog = MutableStateFlow<List<ConnectionLog.Entry>>(emptyList())
    /** The active computer's connection history (memory only, content-free), for Settings → Connection. */
    val connectionLog: StateFlow<List<ConnectionLog.Entry>> = _connectionLog.asStateFlow()

    // ---- route checks and Share diagnostics (IO-21) ----

    private val _checks = MutableStateFlow<List<RouteReport>>(emptyList())
    /** The last *Check routes* of the active computer: one report per route, filled in as each finishes. */
    val checks: StateFlow<List<RouteReport>> = _checks.asStateFlow()
    private val _checking = MutableStateFlow(false)
    val checking: StateFlow<Boolean> = _checking.asStateFlow()

    /**
     * Check every route of the active computer: name lookup, TCP connect and a
     * hello the computer answers, each timed, stopping at the first step that
     * fails. Never the live connection: the hello is a socket of its own, never
     * with a pairing code, closed once the relay and the computer have answered.
     */
    suspend fun runChecks() {
        val computer = _state.value.active ?: return
        if (!_checking.compareAndSet(false, true)) return
        try {
            val secret = secretOf(computer) ?: return
            val hostKey = secret.pin ?: return
            val identity = accountIdentityFor(computer)
            val routes = RouteSupervisor.order(computer.routes)
            _checks.value = routes.map { RouteReport(it) }
            routes.forEachIndexed { i, url ->
                val report = if (!routeAllowed(url)) {
                    // Plain ws:// to the open internet, or loopback on a release build: never dialed (RoutePolicy).
                    RouteReport(url, dns = ProbeStep(false, detail = "Not used: plain ws:// only goes to the tailnet or the local network"))
                } else {
                    Diagnostics.check(url, probeNetwork, clock = now) { route ->
                        hello(
                            RelayConfig(
                                relayUrl = route,
                                room = secret.room,
                                key = secret.key,
                                keyBytes = E2E.fromHex(secret.keyHex),
                                hostKey = hostKey,
                                deviceId = identity?.linkDeviceId ?: deviceId(),
                                deviceName = deviceName(),
                                pairCode = null,
                                platform = "android",
                                handshakeTimeoutMs = helloTimeoutMs,
                                routeAllowed = routeAllowed,
                                helloSigner = helloSigner,
                                fleetHello = fleetHelloFor(computer, identity),
                            ),
                            computer.name,
                        )
                    }
                }
                if (_state.value.activeId != computer.id) return
                _checks.update { list -> list.toMutableList().also { if (i < it.size) it[i] = report } }
            }
        } finally {
            _checking.value = false
        }
    }

    /** One relay hello on its own socket: open, wait for the relay and the computer to answer (or the timeout), close. */
    private suspend fun hello(config: RelayConfig, computer: String): ProbeStep {
        val start = now()
        val r = remotes.create(config, scope)
        return try {
            r.connect()
            val settled = withTimeoutOrNull(helloTimeoutMs) { r.status.first { it.state != RelayState.IDLE && it.state != RelayState.CONNECTING } }
            Diagnostics.helloStep(settled, computer, (now() - start).toInt(), helloTimeoutMs)
        } finally {
            r.close()
        }
    }

    /** *Share diagnostics*: the checks and the connection log, as text with no secrets. */
    fun diagnosticsText(app: String): String =
        Diagnostics.text(app, networkPath, _state.value.route ?: _state.value.active?.relayUrl, _checks.value, connectionLogText())

    /** The connection log as plain text for a bug report: times, states and the relay's host only. */
    fun connectionLogText(): String {
        val url = _state.value.active?.relayUrl.orEmpty()
        return log.text(RelayHint.host(url), Tailnet.isTailnetRelay(url))
    }

    private fun logStatus(state: RelayState, detail: String? = null, denied: DenyReason? = null) {
        log.record(state, detail, denied)
        _connectionLog.value = log.entries
    }


    private val _events = MutableSharedFlow<AgentEvent>(extraBufferCapacity = 512)
    /** Every `agent:event` from the active computer. Chat screens filter by session. */
    val events: SharedFlow<AgentEvent> = _events.asSharedFlow()

    private val _notebook = MutableSharedFlow<com.nekko.protocol.Notebook>(extraBufferCapacity = 8)
    /** Next up's notebook from the active computer, each time it changes there (`notebook:changed`). */
    val notebookChanges: SharedFlow<com.nekko.protocol.Notebook> = _notebook.asSharedFlow()

    private val _automationChanges = MutableSharedFlow<Pair<String, Boolean>>(extraBufferCapacity = 64)
    /** An automation or a run changed on a connected computer: its id, and whether one waits for the owner's yes there. */
    val automationChanges: SharedFlow<Pair<String, Boolean>> = _automationChanges.asSharedFlow()

    private suspend fun automationsChanged(id: String, payload: JsonElement) {
        val list = com.nekko.protocol.AutomationWorkflow.list((payload as? kotlinx.serialization.json.JsonObject)?.get("workflows"))
        _automationChanges.emit(id to list.any { it.waits })
    }

    private val _runnerAlerts = MutableSharedFlow<Pair<String, RunnerAlert>>(extraBufferCapacity = 16)
    /** Fleet CI runner alerts (decision 0064) from any connected computer, with its id. */
    val runnerAlerts: SharedFlow<Pair<String, RunnerAlert>> = _runnerAlerts.asSharedFlow()

    /**
     * What is open over each chat (Git, the Terminals), by chat id. Kept here,
     * not in a chat screen, so opening or folding the phone (a new activity,
     * and a chat pane instead of a full screen) keeps it open and its
     * terminals attached.
     */
    private val _overlays = MutableStateFlow<Map<String, Any>>(emptyMap())
    val overlays: StateFlow<Map<String, Any>> = _overlays.asStateFlow()

    fun setOverlay(chatId: String, overlay: Any?) {
        _overlays.update { if (overlay == null) it - chatId else it + (chatId to overlay) }
    }

    /** Work that outlives a screen (leaving a terminal after its page is gone). */
    val appScope: CoroutineScope get() = scope
    private val allocationSession = com.nekko.android.beyond.AllocationSession()

    @androidx.annotation.MainThread
    fun allocationFor(id: String?) = allocationSession.forLink(id, linkEpoch) {
        com.nekko.android.beyond.FleetAllocationController(
            com.nekko.android.beyond.RepoMapHost(this, id),
            { state.value.active?.name.orEmpty() },
            CoroutineScope(scope.coroutineContext + Dispatchers.Main.immediate),
        )
    }

    private val _terminalEvents = MutableSharedFlow<TerminalEvent>(extraBufferCapacity = 512)
    /** The output of the terminals this phone opened on the active computer (AN-31). */
    val terminalEvents: SharedFlow<TerminalEvent> = _terminalEvents.asSharedFlow()

    private val lock = Mutex()
    private val connectionSequence = AtomicLong()
    val linkEpoch: Long get() = connectionSequence.get()
    private val refreshSequence = AtomicLong()
    private val folderSequence = AtomicLong()
    private val modelSequence = ConcurrentHashMap<String, AtomicLong>()
    @Volatile private var client: Remote? = null
    private var connJob: Job? = null
    private var summariesJob: Job? = null
    private var summariesDirty = false
    private val attentionLock = Any()
    private var attentionJob: Job? = null
    private var attentionDirty = false
    @Volatile private var attentionLink = 0L
    private var cachedDeviceId: String? = null
    /** Change actions on the live connection: its key registration is per connection. */
    @Volatile private var changeCalls: Pair<Remote, ChangeCalls>? = null
    /** The live list has been read since connecting, so it may be saved. */
    @Volatile private var liveList = false

    /** Set while *Keep the chat list when offline* is on; null keeps nothing. */
    @Volatile var chatListCache: ChatListCache? = null
        set(value) {
            field = value
            if (value == null) _state.update { it.copy(savedListAt = null) } else saveList()
        }

    /** Calls the active computer at call time; throws when none is connected. */
    val caller: Caller = callerUsing { remote() }

    /** A chat route never makes calls on whichever computer happens to be active later. */
    fun chatCaller(computerId: String?): Caller = callerUsing {
        check(computerId != null && _state.value.activeId == computerId) { "This chat belongs to another computer." }
        remote()
    }

    /** A signed change for [computerId] only: refused once another computer is the active one. */
    suspend fun changeOn(computerId: String, channel: String, args: List<JsonElement>, stepUp: StepUpProof? = null): JsonElement {
        val here = { check(_state.value.activeId == computerId) { "This belongs to another computer. Open it again." } }
        here()
        return callChange(channel, args, stepUp, authorize = here)
    }

    private fun callerUsing(connection: () -> Remote): Caller = object : Caller {
        override val sessionPages get() = connection().sessionPages
        override suspend fun call(channel: String, vararg args: JsonElement): JsonElement {
            val c = connection()
            return c.call(channel, *args).also { if (client === c) answered(channel, args) }
        }

        override suspend fun callWithTimeout(timeoutMs: Long, channel: String, vararg args: JsonElement): JsonElement {
            val c = connection()
            return c.callWithTimeout(timeoutMs, channel, *args).also { if (client === c) answered(channel, args) }
        }
    }

    private fun answered(channel: String, args: Array<out JsonElement>) {
        if (channel != Channels.TOOL_APPROVE && channel != Channels.CHAT_ANSWER) return
        if (args.size < 2) return
        _state.update { it.copy(attention = it.attention.invalidate()) }
        scheduleAttention()
    }

    fun remote(): Remote = client ?: throw RelayException("Not connected to a computer.")

    /** Files and loopback pages the agent linked, read for the preview window and cards (AN-35), cached per chat. */
    val previews: PreviewLoader by lazy {
        PreviewLoader(
            read = { r -> caller.call(r.channel, *r.args.toTypedArray()) },
            synced = { path -> _state.value.active?.let { syncedFile(it.id, it.name, path) } },
        )
    }

    /**
     * A Change action on the active computer (IO-33, AN-32): signed with this
     * phone's key (the fingerprint, face or screen lock within the last 5
     * minutes), the key registered on first use. A refusal is thrown with
     * words for the owner, e.g. "Changes from this phone are turned off on Studio".
     */
    suspend fun callChange(channel: String, args: List<JsonElement>, stepUp: StepUpProof? = null, timeoutMs: Long? = null, authorize: () -> Unit = {}, retryKeyMissing: Boolean = true): JsonElement {
        val r = remote()
        val signer = changeSigner ?: throw RelayException("This phone can’t confirm changes with a fingerprint or screen lock.")
        val calls = changeCalls?.takeIf { it.first === r }?.second
            ?: ChangeCalls(r, signer, deviceId(), _state.value.active?.name ?: "your computer").also { changeCalls = r to it }
        return calls.call(channel, args, stepUp, timeoutMs, authorize = {
            check(client === r) { "The computer connection changed. Start the action again." }
            authorize()
        }, retryKeyMissing = retryKeyMissing)
    }

    /**
     * A call that may raise a chat's tool policy: `session:setOptions` with a
     * more permissive `mode`, or `settings:update` raising `defaultChatMode`
     * (ask < guardrails < yolo). Sent plain first; when the computer answers
     * `proof-required` (it was a raise), sent again signed ([callChange]), so
     * the phone asks for the fingerprint or screen lock. Lowering or keeping
     * the mode never asks. A `step-up-required` refusal is thrown for the
     * step-up sheet, which sends it again through [callChange] with its answer.
     */
    suspend fun callRaising(channel: String, args: List<JsonElement>): JsonElement = callRaising(remote(), channel, args)

    private suspend fun callRaising(r: Remote, channel: String, args: List<JsonElement>): JsonElement = try {
        r.call(channel, *args.toTypedArray())
    } catch (e: RelayException) {
        if (e.refusal?.code != "proof-required" || changeSigner == null) throw e
        check(client === r) { "The computer connection changed. Start the action again." }
        callChange(channel, args, authorize = { check(client === r) { "The computer connection changed." } })
    }

    /**
     * Read the paired computers and connect to one: [preferredId] (the phone's
     * default computer, Settings → New chats) when it is still paired, else the
     * one used last, else the first.
     */
    suspend fun load(preferredId: String? = null) {
        val paired = StoredJson.decodeIndex(store.get(INDEX_KEY))
        reachList = accountReach.value
        shownReach = reachList
        val list = withAccount(paired, paired)
        val activeId = NewChatDefaults.startComputer(preferredId, store.get(ACTIVE_KEY), list.map { it.id })
        _state.update { it.copy(ready = true, computers = list, activeId = activeId) }
        activeId?.let { connect(it) }
        // From now on the account's computers follow the sync: new ones appear, tombstoned ones go.
        reachJob?.cancel()
        reachJob = scope.launch { accountReach.collect { reachList = it; applyReach() } }
        // Sign-outs the computer has not heard yet: say them now, beside the normal connection.
        scope.launch { deliverSignOuts() }
    }

    /** Save a scanned/pasted pairing and connect. Returns the computer's id. */
    suspend fun pair(link: PairingLink): String {
        val hostKey = link.hostKey ?: throw RelayException(Pairing.NEEDS_HOST_KEY)
        val keyHex = E2E.toHex(deriveKey(link.key, link.room))
        val id = lock.withLock {
            // Re-scanning a computer we already know keeps its id and name.
            val all = _state.value.computers
            val list = all.filter { !it.fromAccount }
            val sameRoute = list.lastOrNull { c ->
                c.relayUrl == link.relayUrl && StoredJson.decodeSecret(store.get(secretKey(c.id)))?.room == link.room
            }
            val pinned = sameRoute?.let { StoredJson.decodeSecret(store.get(secretKey(it.id))) }?.pin
            if (pinned != null && pinned != hostKey) throw RelayException(Pairing.DIFFERENT_COMPUTER)
            val existing = list.lastOrNull { StoredJson.decodeSecret(store.get(secretKey(it.id)))?.pin == hostKey } ?: sameRoute
            // Paired again after signing out: the old sign-out must never reach the new pairing.
            signOuts.cancel(link.relayUrl, link.room)
            val id = existing?.id ?: newId()
            store.set(secretKey(id), StoredJson.encodeSecret(ComputerSecret(link.room, link.key, keyHex, link.pair, hostKey)))
            // The computer's routes may have changed since (another Wi-Fi, LAN addresses on or off).
            // Paired again: connecting is on again too.
            val next = if (existing != null) list.map { if (it.id == id) it.copy(relayUrl = link.relayUrl, alts = link.alts, connectionDisabled = null) else it }
            else list + Computer(id, DEFAULT_COMPUTER_NAME, link.relayUrl, now(), alts = link.alts)
            saveIndex(next)
            _state.update { it.copy(computers = next + all.filter { c -> c.fromAccount }) }
            id
        }
        // Paired again: its fleet link still carries the old pairing, so it is dialed afresh.
        dropLink(id)
        connect(id)
        // A computer that was shown from the account is now paired: one entry, with the account's routes added.
        applyReach()
        return id
    }

    /** A blank name hands naming back to the computer, which renames it on the next connect. */
    suspend fun rename(id: String, name: String) = lock.withLock {
        val trimmed = name.trim().take(40)
        val next = _state.value.computers.map { c ->
            if (c.id == id) c.copy(name = trimmed.ifEmpty { c.name }, nameIsCustom = trimmed.isNotEmpty()) else c
        }
        saveIndex(next)
        _state.update { it.copy(computers = next) }
    }

    suspend fun forget(id: String) {
        // A computer of the account has no pairing to forget: it goes when this phone signs out of Nekko Cloud.
        if (_state.value.computers.firstOrNull { it.id == id }?.fromAccount == true) return
        val activeId = lock.withLock {
            val wasActive = _state.value.activeId == id
            if (wasActive) disconnect()
            dropLink(id)
            store.set(secretKey(id), null)
            chatListCache?.remove(id)
            if (_state.value.activeId == id) {
                drafts.load(null)
                outbox.load(null)
                responses.load(null)
                transcripts.load(null)
            }
            offlineFiles?.remove(id)
            onForget(id)
            val next = _state.value.computers.filter { it.id != id }
            saveIndex(next)
            // No computer knows the Change key any more: the next pairing makes a new one.
            if (next.none { !it.fromAccount }) runCatching { changeSigner?.forget() }
            val activeId = if (wasActive) next.firstOrNull()?.id else _state.value.activeId
            store.set(ACTIVE_KEY, activeId)
            _state.update {
                it.copy(
                    computers = next, activeId = activeId, summaries = emptyList(), providers = emptyList(),
                    models = emptyMap(), modelErrors = emptyMap(), limits = emptyMap(), workspaces = emptyList(), denied = if (wasActive) null else it.denied,
                )
            }
            if (wasActive) activeId else null
        }
        activeId?.let { connect(it) }
        // A forgotten pairing's computer shows again from the account when its record is there.
        applyReach()
    }

    /** Focus a known chat on the computer that actually has it; unknown ids keep the active route. */
    suspend fun focusChat(sessionId: String): Boolean = lock.withLock {
        val s = _state.value
        val owner = s.chatOwner(sessionId) ?: return@withLock true
        if (s.activeId != owner) connectLocked(owner)
        _state.value.activeId == owner
    }

    /** Make [id] the active computer and (re)connect to it. */
    suspend fun connect(id: String) = lock.withLock { connectLocked(id) }

    private suspend fun connectLocked(id: String) {
        val computer = _state.value.computers.firstOrNull { it.id == id } ?: return
        val secret = secretOf(computer) ?: return
        release(id)
        // Already reached by the fleet: carry on with its open link and what it knows.
        val taken = links.remove(id)?.also { it.stop() }
        val peer = _state.value.peers[id]
        store.set(ACTIVE_KEY, id)
        if (drafts.computerId != id) _checks.value = emptyList()
        if (drafts.computerId != id) {
            drafts.load(id)
            outbox.load(id)
            responses.load(id)
        }
        if (transcripts.computerId != id) transcripts.load(id)
        if (loggedComputer != id) {
            log.clear()
            loggedComputer = id
        }
        logStatus(RelayState.CONNECTING)
        _state.update {
            it.copy(
                activeId = id, conn = RelayState.CONNECTING, route = null, denied = null, connDetail = null,
                summaries = emptyList(), subagents = emptyMap(), summariesLoaded = false, providers = emptyList(), models = emptyMap(), modelErrors = emptyMap(), limits = emptyMap(), activity = emptyMap(), attention = AttentionState(),
                // Another computer, or the same one later: its settings are unknown until it answers.
                pcSettings = PcSettings(),
                quitFromPhone = false,
                imageGeneration = false,
                remoteStoppedAt = null,
                remoteQuitAt = null,
                lastError = null,
                savedListAt = null,
                hostProtocol = null,
                peers = it.peers - id,
            )
        }
        if (taken != null && peer != null) {
            val status = taken.client.status.value
            _state.update {
                it.copy(
                    conn = status.state, route = status.route, summaries = peer.summaries, subagents = peer.subagents, workspaces = peer.workspaces,
                    activity = peer.activity, savedListAt = peer.savedAt,
                )
            }
        }
        liveList = false
        val hostKey = secret.pin
        if (hostKey == null) {
            // Paired before the computer replaced its pairing secret (decision 0036) or named its
            // host key (decision 0041): say so and ask for a fresh QR instead of dialing.
            logStatus(RelayState.DENIED, denied = DenyReason.BAD_KEY)
            _state.update { it.copy(conn = RelayState.DENIED, denied = DenyReason.BAD_KEY) }
            return
        }
        // Opening the app away from the computer: the list as it was, marked as saved.
        if (taken == null) chatListCache?.load(id)?.let { saved ->
            _state.update { it.copy(summaries = saved.summaries, workspaces = saved.folders, savedListAt = saved.savedAt) }
        }
        // Turned off on this phone: it is the active one, with its saved chats, drafts and queued
        // prompts, but it isn't dialed until "Connect to" is on again.
        if (computer.connectionDisabled == true) {
            taken?.client?.close()
            logStatus(RelayState.IDLE)
            _state.update { it.copy(conn = RelayState.IDLE) }
            syncFleet()
            return
        }
        val c = taken?.client ?: dial(computer, secret, hostKey)
        client = c
        connJob = scope.launch {
            launch {
                c.status.collect { s ->
                    if (client !== c) return@collect
                    if (s.state != RelayState.ONLINE) {
                        if (_state.value.conn == RelayState.ONLINE) connectionSequence.incrementAndGet()
                        cancelAttention()
                    }
                    _state.update { it.copy(conn = s.state, connDetail = s.detail, denied = s.denied ?: it.denied, route = s.route,
                        attention = if (s.state == RelayState.ONLINE) it.attention else it.attention.invalidate()) }
                    logStatus(s.state, s.detail, s.denied)
                    if (s.state == RelayState.ONLINE) accountRetried.remove(id)
                    if (s.state == RelayState.DENIED) retryAccount(computer, s.denied, active = true)
                    if (s.state == RelayState.ONLINE) scope.launch {
                        refresh()
                        // Back in reach: answers and approvals first (each checked against what still
                        // waits), then what was written offline, in order.
                        responses.flush()
                        outbox.flush()
                    }
                }
            }
            launch {
                c.dismissals.collect {
                    if (client !== c) return@collect
                    // Older relays may dismiss after just the newest input resolves.
                    _state.update { it.copy(attention = it.attention.invalidate()) }
                    scheduleAttention()
                }
            }
            launch {
                c.welcome.collect { w ->
                    if (client === c) _state.update { it.copy(hostProtocol = w.protocol) }
                    // Enrollment done: the one-time code must never be sent again.
                    if (secret.pair != null) dropPairCode(id)
                }
            }
            launch {
                c.events.collect { (channel, payload) ->
                    if (client !== c) return@collect
                    if (channel == RunnerAlert.EVENT) {
                        RunnerAlert.from(payload)?.let { _runnerAlerts.emit(id to it) }
                        return@collect
                    }
                    if (channel == Events.WORKFLOWS_UPDATED) {
                        automationsChanged(id, payload)
                        return@collect
                    }
                    if (channel == TerminalChannels.EVENT) {
                        TerminalEvent.from(payload)?.let { _terminalEvents.emit(it) }
                        return@collect
                    }
                    if (channel == Events.NOTEBOOK_CHANGED) {
                        _notebook.emit(com.nekko.protocol.Notebook.from(payload))
                        return@collect
                    }
                    if (channel == Events.LIMITS_UPDATED) {
                        limitsChanged()
                        return@collect
                    }
                    if (channel != Events.AGENT_EVENT) return@collect
                    val e = AgentEvent.from(payload) ?: return@collect
                    outbox.onEvent(e)
                    _state.update { s -> withAgentEvent(s, e) }
                    if (e is AgentEvent.ToolResultReady || e is AgentEvent.QuestionResolved || e is AgentEvent.Done || e is AgentEvent.Error) scheduleAttention()
                    _events.emit(e)
                    // Keep the list fresh when a turn ends anywhere (another device, a task).
                    if (e.changesList) scheduleSummaries()
                }
            }
        }
        c.setNetworkPath(networkPath)
        if (taken == null) c.connect()
        syncFleet()
    }

    /** A connection to one paired computer, not yet dialed. */
    private suspend fun dial(computer: Computer, secret: ComputerSecret, hostKey: String): Remote {
        val identity = accountIdentityFor(computer)
        val config = RelayConfig(
            relayUrl = computer.routes.first(),
            room = secret.room,
            key = secret.key,
            keyBytes = E2E.fromHex(secret.keyHex),
            hostKey = hostKey,
            // A computer of the account has no pairing: this phone is `fleet:<its account device id>` there (decision 0128).
            deviceId = identity?.linkDeviceId ?: deviceId(),
            deviceName = deviceName(),
            pairCode = secret.pair,
            platform = "android",
            alts = computer.routes.drop(1),
            routeAllowed = routeAllowed,
            helloSigner = helloSigner,
            fleetHello = fleetHelloFor(computer, identity),
        )
        // Refusals read with the computer's current name (it can be renamed while connected).
        return PlainRefusals(remotes.create(config, scope)) {
            _state.value.computers.firstOrNull { it.id == computer.id }?.name ?: computer.name
        }
    }

    /**
     * Before [next] becomes active: the computer left behind keeps its open
     * connection as a fleet link, with what it knew. Without [stayConnected],
     * or reconnecting the same computer, it is closed as before.
     */
    private fun release(next: String) {
        connectionSequence.incrementAndGet()
        limitsJob?.cancel(); limitsJob = null
        limitsReadAt.clear()
        val c = client
        val s = _state.value
        val previous = s.activeId
        if (!stayConnected || c == null || previous == null || previous == next || s.computers.none { it.id == previous }) {
            disconnect()
            return
        }
        connJob?.cancel(); connJob = null
        summariesJob?.cancel(); summariesJob = null
        summariesDirty = false
        client = null
        changeCalls = null
        val peer = Peer(
            conn = s.conn, route = s.route, detail = s.connDetail, denied = s.denied, summaries = s.summaries, subagents = s.subagents, activity = s.activity,
            workspaces = s.workspaces, loaded = liveList, savedAt = s.savedListAt,
        )
        _state.update { it.copy(conn = RelayState.IDLE, route = null) }
        dropLink(previous)
        _state.update { it.copy(peers = it.peers + (previous to peer)) }
        listen(previous, c, hadCode = false)
    }

    // ---- the fleet: a link to every paired computer but the active one ----

    private class PeerRead(
        val summaries: List<SessionSummary>?,
        val folders: List<WorkspaceFolder>?,
        val pending: Map<String, PendingInput>?,
        val info: AppInfo?,
        /** Running sub-agents by parent id (#2509); null when the list wasn't read. */
        val subagents: Map<String, List<SessionSummary>>?,
    )

    private class PeerLink(val client: Remote) {
        var job: Job? = null
        var summariesJob: Job? = null
        @Volatile var summariesDirty = false

        fun stop() {
            job?.cancel(); job = null
            summariesJob?.cancel(); summariesJob = null
        }
    }

    private val links = java.util.concurrent.ConcurrentHashMap<String, PeerLink>()

    /** A link for every paired computer but the active one; none for a forgotten one. */
    private suspend fun syncFleet() {
        if (!stayConnected) return
        val s = _state.value
        // A computer turned off on this phone gets no link (#2059).
        val wanted = s.computers.filter { it.id != s.activeId && it.connectionDisabled != true }.map { it.id }.toSet()
        (links.keys + s.peers.keys).filter { it !in wanted }.forEach { dropLink(it) }
        for (id in wanted) if (!links.containsKey(id) && !_state.value.peers.containsKey(id)) openLink(id)
    }

    /** Dial one computer that isn't active, showing its saved list until it answers. */
    private suspend fun openLink(id: String) {
        val computer = _state.value.computers.firstOrNull { it.id == id } ?: return
        val secret = secretOf(computer) ?: return
        var peer = Peer()
        chatListCache?.load(id)?.let { saved -> peer = peer.copy(summaries = saved.summaries, workspaces = saved.folders, savedAt = saved.savedAt) }
        val hostKey = secret.pin
        if (hostKey == null) {
            // Paired before the computer could prove itself: only a fresh QR helps (as [connect]).
            _state.update { it.copy(peers = it.peers + (id to peer.copy(conn = RelayState.DENIED, denied = DenyReason.BAD_KEY))) }
            return
        }
        _state.update { it.copy(peers = it.peers + (id to peer)) }
        val c = dial(computer, secret, hostKey)
        listen(id, c, hadCode = secret.pair != null, computer = computer)
        c.setNetworkPath(networkPath)
        c.connect()
    }

    /** Close and forget one fleet link. */
    private fun dropLink(id: String) {
        links.remove(id)?.let {
            it.stop()
            it.client.close()
        }
        _state.update { if (id in it.peers) it.copy(peers = it.peers - id) else it }
    }

    private fun updatePeer(id: String, f: (Peer) -> Peer) {
        _state.update { s -> s.peers[id]?.let { p -> f(p).let { n -> if (n == p) s else s.copy(peers = s.peers + (id to n)) } } ?: s }
    }

    /** Follow one fleet link: its state, who is running there, and its list when a turn ends. */
    private fun listen(id: String, c: Remote, hadCode: Boolean, computer: Computer? = null) {
        val link = PeerLink(c)
        links[id] = link
        link.job = scope.launch {
            launch {
                c.status.collect { s ->
                    if (links[id] !== link) return@collect
                    updatePeer(id) { p ->
                        p.copy(conn = s.state, route = s.route, detail = s.detail, denied = s.denied ?: p.denied.takeIf { s.state != RelayState.ONLINE })
                    }
                    if (s.state == RelayState.ONLINE) accountRetried.remove(id)
                    if (s.state == RelayState.DENIED && computer != null) retryAccount(computer, s.denied, active = false)
                    if (s.state == RelayState.ONLINE) scope.launch { refreshPeer(id, link) }
                }
            }
            // Enrollment done: the one-time code must never be sent again.
            launch { c.welcome.collect { if (hadCode) dropPairCode(id) } }
            launch {
                c.events.collect { (channel, payload) ->
                    if (links[id] !== link) return@collect
                    if (channel == RunnerAlert.EVENT) {
                        RunnerAlert.from(payload)?.let { _runnerAlerts.emit(id to it) }
                        return@collect
                    }
                    if (channel == Events.WORKFLOWS_UPDATED) {
                        automationsChanged(id, payload)
                        return@collect
                    }
                    if (channel != Events.AGENT_EVENT) return@collect
                    val e = AgentEvent.from(payload) ?: return@collect
                    updatePeer(id) { p -> p.copy(activity = ActivityTracker.next(p.activity, e), attention = p.attention.next(e)) }
                    // The list stays fresh when a turn ends there, as the active computer's does.
                    if (e.changesList) schedulePeerSummaries(id, link)
                }
            }
        }
    }

    /** Read what the list shows from one fleet computer. */
    private suspend fun refreshPeer(id: String, link: PeerLink) {
        val c = link.client
        // A ticket, as the active computer's read takes: a question that arrives
        // during the read outlives its older "nothing waits", and an answer that
        // arrives during it makes the read unable to say what is left.
        var ticket: Long? = null
        updatePeer(id) { p -> p.attention.beginSnapshot().let { a -> ticket = a.version; p.copy(attention = a) } }
        val r = coroutineScope {
            val chats = async { orNull { c.call(Channels.SESSIONS_SUMMARIES) } }
            val folders = async { orNull { WorkspaceFolder.list(c.call(Channels.WORKSPACE_LIST)) } }
            val pending = async { readPending(c) }
            val info = async { orNull { AppInfo.from(c.call(Channels.APP_INFO)) } }
            val raw = chats.await()
            PeerRead(raw?.let { SessionSummary.visible(it) }, folders.await(), pending.await(), info.await(), raw?.let { SessionSummary.subagents(it) })
        }
        if (links[id] !== link) return
        updatePeer(id) { p ->
            var n = p
            r.summaries?.let { n = n.copy(summaries = it, loaded = true, savedAt = null) }
            r.subagents?.let { n = n.copy(subagents = it) }
            r.folders?.let { n = n.copy(workspaces = it) }
            // What waits on the user when the link (re)connects, and what no longer
            // does: the event that ended a wait reaches only a connected phone.
            ticket?.let { t ->
                val attention = n.attention.reconcile(r.pending, t)
                n = n.copy(attention = attention)
                if (attention.known && attention !== p.attention) n = n.copy(activity = attention.projecting(n.activity))
            }
            n
        }
        r.info?.let {
            learnPlatform(id, it.platform, it.computerName ?: it.hostname)
            learnIcon(id, it.machineIcon)
        }
        savePeerList(id)
    }

    private fun schedulePeerSummaries(id: String, link: PeerLink) {
        link.summariesDirty = true
        if (link.summariesJob?.isActive == true) return
        link.summariesJob = scope.launch {
            do {
                delay(summariesDebounceMs)
                if (links[id] !== link) return@launch
                link.summariesDirty = false
                val raw = orNull { link.client.call(Channels.SESSIONS_SUMMARIES) }
                if (links[id] !== link) return@launch
                if (raw != null) {
                    updatePeer(id) { it.copy(summaries = SessionSummary.visible(raw), subagents = SessionSummary.subagents(raw), loaded = true, savedAt = null) }
                    savePeerList(id)
                }
            } while (isActive && links[id] === link && link.summariesDirty)
        }
    }

    // ---- New chat's Automatic (2026-11-05, decision 0052) ----

    /** The live connection to a computer: the active one's, or its fleet link. */
    private fun connectionTo(id: String): Remote? = if (id == _state.value.activeId) client else links[id]?.client

    /**
     * Read-class calls to one paired computer, active or not, over its own connection; null unless
     * it is online now, so nothing is ever sent to a computer that isn't (Usage by place, #2114).
     */
    fun callerFor(id: String): Caller? = connectionTo(id)?.takeIf { _state.value.connOf(id) == RelayState.ONLINE }

    /**
     * Ask every online computer whether it is in use and whether it has a
     * local model, in parallel, and pick one. A computer that doesn't answer
     * in [timeoutMs] counts as not saying.
     */
    suspend fun pickMachine(lastUsed: String?, timeoutMs: Long = 4_000): com.nekko.protocol.MachinePick = coroutineScope {
        val s = _state.value
        val candidates = s.computers.map { pc ->
            async {
                val conn = s.connOf(pc.id)
                val c = connectionTo(pc.id)?.takeIf { conn == RelayState.ONLINE }
                val use = c?.let { orNull { com.nekko.protocol.ComputerUse.from(it.callWithTimeout(timeoutMs, Channels.ACTIVITY_STATE)) } }
                val providers = c?.let { orNull { PublicProvider.list(it.callWithTimeout(timeoutMs, Channels.PROVIDERS_LIST)) } }
                    ?: s.providers.takeIf { pc.id == s.activeId }
                val activity = if (pc.id == s.activeId) s.activity else s.peers[pc.id]?.activity.orEmpty()
                com.nekko.protocol.MachineCandidate(
                    id = pc.id,
                    conn = conn,
                    running = activity.values.count { it == Activity.RUNNING },
                    use = use,
                    // Not read in time: assume it has one, as the iPhone does.
                    hasLocalModel = providers?.any { it.enabled && com.nekko.protocol.LocalProviders.isLocal(it.kind) } ?: true,
                )
            }
        }.awaitAll()
        com.nekko.protocol.MachinePicker.pick(candidates, lastUsed)
    }

    /**
     * A local model to start with on [id], read over its link before it
     * becomes active: the first of [prefer] it has, else a model already
     * loaded on one of its model servers, else the first one listed.
     */
    suspend fun localModel(id: String, prefer: List<Pair<String, String>>, timeoutMs: Long = modelListTimeoutMs): Pair<String, String>? {
        val c = connectionTo(id) ?: return null
        val providers = orNull { PublicProvider.list(c.callWithTimeout(timeoutMs, Channels.PROVIDERS_LIST)) }.orEmpty()
            .filter { it.enabled && com.nekko.protocol.LocalProviders.isLocal(it.kind) }
        val lists = mutableMapOf<String, List<ModelInfo>>()
        suspend fun models(p: String) = lists.getOrPut(p) {
            orNull { ModelInfo.list(c.callWithTimeout(timeoutMs, Channels.MODELS_LIST, JsonPrimitive(p))) }.orEmpty()
        }
        for ((p, m) in prefer) if (providers.any { it.id == p } && models(p).any { it.id == m }) return p to m
        var first: Pair<String, String>? = null
        for (p in providers) {
            val list = models(p.id)
            list.firstOrNull { it.loaded }?.let { return p.id to it.id }
            if (first == null) list.firstOrNull()?.let { first = p.id to it.id }
        }
        return first
    }

    /** A fleet computer's live list, as the phone's saved copy (only when the user keeps one). */
    private fun savePeerList(id: String) {
        val cache = chatListCache ?: return
        val p = _state.value.peers[id]?.takeIf { it.loaded } ?: return
        cache.save(id, SavedChatList(now(), p.summaries, p.workspaces))
    }

    /** "Connect to <name>" (#2059): on unless turned off on this phone. Connection intent, not reachability. */
    fun connectionEnabled(id: String): Boolean = _state.value.computers.firstOrNull { it.id == id }?.connectionDisabled != true

    /**
     * Turn connecting to [id] on or off on this phone. Off keeps its pairing, saved chats, drafts
     * and queued prompts, closes its link and stops reconnecting; on dials it again (as the active
     * computer, or as a fleet link beside it).
     */
    suspend fun setConnectionEnabled(id: String, enabled: Boolean) {
        lock.withLock {
            val list = _state.value.computers
            if (list.none { it.id == id }) return
            val updated = list.map { if (it.id == id) it.copy(connectionDisabled = if (enabled) null else true) else it }
            saveIndex(updated)
            _state.update { it.copy(computers = updated) }
        }
        val active = _state.value.activeId == id
        if (enabled) {
            if (active) connect(id) else lock.withLock { syncFleet() }
        } else {
            if (active) disconnect() else { dropLink(id); lock.withLock { syncFleet() } }
        }
    }

    /** The route choice for [id] (#3346). */
    fun routeChoice(id: String): RouteChoice = _state.value.computers.firstOrNull { it.id == id }?.routeChoice ?: RouteChoice.AUTO

    /**
     * Choose which kinds of route this phone dials to reach [id], then reconnect it at once on the
     * filtered routes (as the active computer, or as the fleet link beside it).
     */
    suspend fun setRouteChoice(id: String, choice: RouteChoice) {
        lock.withLock {
            val list = _state.value.computers
            if (list.none { it.id == id && it.routeChoice != choice }) return
            val updated = list.map { if (it.id == id) it.copy(routeChoice = choice) else it }
            saveIndex(updated)
            _state.update { it.copy(computers = updated) }
        }
        if (!connectionEnabled(id)) return
        if (_state.value.activeId == id) connect(id) else { dropLink(id); lock.withLock { syncFleet() } }
    }

    /** Drop the live connection (the pairing stays). */
    fun disconnect() {
        connectionSequence.incrementAndGet()
        connJob?.cancel(); connJob = null
        summariesJob?.cancel(); summariesJob = null
        summariesDirty = false
        cancelAttention()
        client?.close()
        client = null
        changeCalls = null
        _state.update { it.copy(conn = RelayState.IDLE, route = null, attention = it.attention.invalidate()) }
    }

    /** App came to the foreground: reconnect now rather than after the backoff. */
    fun nudge() {
        client?.nudge()
        links.forEach { (id, l) ->
            l.client.nudge()
            if (_state.value.peers[id]?.conn == RelayState.ONLINE) schedulePeerSummaries(id, l)
        }
        // Chats completed, restored or started on the computer meanwhile send no event: re-read the list.
        if (_state.value.conn == RelayState.ONLINE) {
            scheduleSummaries()
            outbox.flushSoon()
        }
    }

    /**
     * Change the computer's settings from the phone (Settings → On <computer>).
     * Only the keys the computer lets a phone set; the reply is the computer's
     * reduced view, so the screen shows what was actually saved there.
     */
    suspend fun updatePcSettings(patch: JsonObject, stepUp: StepUpProof? = null) {
        // A step-up only follows a raise, which is signed too.
        val reply = if (stepUp == null) callRaising(Channels.SETTINGS_UPDATE, listOf(patch)) else callChange(Channels.SETTINGS_UPDATE, listOf(patch), stepUp)
        // The reduced reply may carry no saved modes: keep the list this phone already read.
        _state.update { st -> st.copy(pcSettings = PcSettings.from(reply).let { n -> (if (n.savedModes != null) n else n.copy(savedModes = st.pcSettings.savedModes, defaultSavedModeId = st.pcSettings.defaultSavedModeId)).let { m -> if (m.mediaConfigurations.isNotEmpty() || m.defaultMediaConfigurations.isNotEmpty()) m else m.copy(mediaConfigurations = st.pcSettings.mediaConfigurations, defaultMediaConfigurations = st.pcSettings.defaultMediaConfigurations) } }) }
    }

    /** Star or unstar a saved folder: every new chat on this computer starts with the starred ones. Open chats keep theirs. */
    suspend fun setDefaultWorkspace(id: String, included: Boolean) {
        val st = _state.value
        if (st.conn != RelayState.ONLINE || st.workspaces.none { it.id == id }) throw RelayException("Connect to the computer and choose a saved folder.")
        val kept = st.pcSettings.defaultWorkspaceIds.filter { d -> d != id && st.workspaces.any { it.id == d } }
        updatePcSettings(PcSettings.patch(defaultFolders = if (included) kept + id else kept))
    }

    /** Set the active computer's icon, there, so every device shows the same one: a name from `COMPUTER_ICONS`, or "" for none. */
    suspend fun setMachineIcon(name: String) {
        val id = _state.value.activeId ?: return
        updatePcSettings(PcSettings.patch(icon = name))
        learnIcon(id, name.ifEmpty { null })
    }

    /**
     * The service section's link to one computer (#2059): live only while [computerId] is the
     * active computer and online, and every call checks that again, so nothing meant for one
     * computer reaches another. Changes are signed ([callChange]) and never retried here.
     */
    fun serviceLink(computerId: String): com.nekko.android.computer.ServiceLink = object : com.nekko.android.computer.ServiceLink {
        override fun connection(): Any? = client?.takeIf { _state.value.activeId == computerId && _state.value.conn == RelayState.ONLINE }

        private fun live(): Remote = (connection() as? Remote) ?: throw RelayException("The connection changed. Refresh this computer’s service status before trying again.")

        override suspend fun read(channel: String): JsonElement = live().callWithTimeout(SERVICE_READ_TIMEOUT_MS, channel)

        override suspend fun change(channel: String, stepUp: StepUpProof?): JsonElement {
            val r = live()
            return callChange(channel, emptyList(), stepUp, timeoutMs = SERVICE_CHANGE_TIMEOUT_MS, authorize = {
                check(client === r && _state.value.activeId == computerId) { "The connection changed. Refresh this computer’s service status before trying again." }
            })
        }
    }

    /**
     * A fresh step-up challenge from the active computer (SK-7): single use,
     * two minutes, and which kinds of method it has. Fetched for every try.
     */
    suspend fun stepUpChallenge(): StepUpChallenge =
        StepUpChallenge.from(remote().call(Channels.SECURITY_CHALLENGE))
            ?: throw RelayException("${_state.value.active?.name ?: "Your computer"} didn’t send a confirmation request. Update Nekko Agent there.")

    // ---- safety exits (SK-8): never a proof or a step-up, decision 0018 ----

    /** How *Sign out this phone* went: heard by the computer now, or queued for when it is reachable. */
    enum class SignOutResult { SENT, QUEUED }

    /**
     * *Sign out this phone* for the active computer: say `device:signOut` if
     * the computer is online (it revokes and kicks this phone), then forget
     * it here either way: pairing secret, saved chat list, New chat defaults.
     * When the computer could not hear it, it is queued and said at the next
     * app start ([deliverSignOuts]). Signing out never waits on the computer.
     */
    // Leaving the screen mid-way must not leave the phone half signed out.
    suspend fun signOutThisPhone(): SignOutResult = withContext(NonCancellable) { signOut() }

    private suspend fun signOut(): SignOutResult {
        val id = _state.value.activeId ?: throw RelayException("No computer to sign out of.")
        val computer = _state.value.active ?: throw RelayException("No computer to sign out of.")
        if (computer.fromAccount) throw RelayException("That computer is on your Nekko Cloud account, not paired. Sign out of Nekko Cloud to stop connecting to it.")
        val secret = StoredJson.decodeSecret(store.get(secretKey(id)))
        val c = client
        val sent = c != null && _state.value.conn == RelayState.ONLINE && try {
            c.callWithTimeout(exitTimeoutMs, Channels.DEVICE_SIGN_OUT)
            true
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            false
        }
        // A pairing with no host key can't be dialed, so there is nothing to queue.
        val hostKey = secret?.pin?.takeIf { !sent }
        if (secret != null && hostKey != null) {
            signOuts.add(PendingSignOut(computer.relayUrl, secret.room, secret.key, secret.keyHex, hostKey, deviceId(), now()))
        }
        forget(id)
        return if (hostKey == null) SignOutResult.SENT else SignOutResult.QUEUED
    }

    /**
     * *Stop remote access on the computer*: `remote:stop`. The computer turns
     * remote access off and kicks every phone, so the reply may be lost with
     * the socket; a connection dropped after sending counts as stopped. Only
     * the computer can turn it on again.
     */
    suspend fun stopRemoteAccess() {
        try {
            remote().callWithTimeout(exitTimeoutMs, Channels.REMOTE_STOP)
        } catch (e: RelayException) {
            if (e.refusal != null || !e.afterSend) throw e
        }
        _state.update { it.copy(remoteStoppedAt = now()) }
    }

    /**
     * *Quit Nekko Agent on the computer*: `app:quit`, only offered when
     * `app:info` says `quitFromPhone`. The computer may be gone before it
     * answers; a dropped connection after sending counts as quitting. A
     * refusal (`quit-disabled`: the switch was turned off meanwhile) is thrown,
     * already in plain words.
     */
    suspend fun quitComputer() {
        try {
            remote().callWithTimeout(exitTimeoutMs, Channels.APP_QUIT)
        } catch (e: RelayException) {
            if (e.refusal != null || !e.afterSend) throw e
        }
        _state.update { it.copy(remoteQuitAt = now()) }
    }

    /**
     * Say each queued sign-out to its computer over a connection of its own
     * (the phone no longer lists that computer). Dropped once heard, once the
     * computer already refuses this phone (revoked or unknown: signed out
     * all the same), or when too old; kept for the next start otherwise.
     */
    suspend fun deliverSignOuts() {
        for (p in signOuts.prune(now())) {
            val config = RelayConfig(
                relayUrl = p.relayUrl,
                room = p.room,
                key = p.key,
                keyBytes = E2E.fromHex(p.keyHex),
                hostKey = p.hostKey,
                deviceId = p.deviceId,
                deviceName = deviceName(),
                platform = "android",
                helloSigner = helloSigner,
            )
            val r = remotes.create(config, scope)
            val done = try {
                r.connect()
                val s = withTimeout(outboxConnectMs) {
                    r.status.first { it.state == RelayState.ONLINE || it.state == RelayState.DENIED }
                }
                if (s.state == RelayState.DENIED) {
                    true
                } else {
                    r.callWithTimeout(exitTimeoutMs, Channels.DEVICE_SIGN_OUT)
                    true
                }
            } catch (_: TimeoutCancellationException) {
                false
            } catch (e: CancellationException) {
                throw e
            } catch (_: RelayException) {
                // Kicked while the answer was on its way is the computer doing what was asked.
                r.status.value.state == RelayState.DENIED
            } catch (_: Exception) {
                false
            } finally {
                r.close()
            }
            if (done) signOuts.remove(p)
        }
    }

    /** Archive a chat: it moves under its group's Archived, nothing is deleted. */
    suspend fun archiveChat(sessionId: String) {
        val at = now()
        remote().call(Channels.SESSION_SET_OPTIONS, JsonPrimitive(sessionId), buildJsonObject { put("archivedAt", at) })
        setArchived(sessionId, at)
    }

    /** Bring a completed chat back to the active list, like the desktop's Restore. */
    suspend fun restoreChat(sessionId: String) {
        remote().call(Channels.SESSION_SET_OPTIONS, JsonPrimitive(sessionId), buildJsonObject { put("archivedAt", JsonNull) })
        setArchived(sessionId, null)
    }

    /** Rename a chat on the computer; a blank title changes nothing. */
    suspend fun renameChat(sessionId: String, title: String) {
        val t = title.trim()
        if (t.isEmpty()) return
        remote().call(Channels.SESSION_SET_OPTIONS, JsonPrimitive(sessionId), buildJsonObject { put("title", t) })
        _state.update { s -> s.copy(summaries = s.summaries.map { if (it.id == sessionId) it.copy(title = t) else it }) }
    }

    /** Pin or unpin a chat, the desktop's pin: the same flag on the computer. */
    suspend fun setPinned(sessionId: String, pinned: Boolean) {
        remote().call(Channels.SESSION_SET_OPTIONS, JsonPrimitive(sessionId), buildJsonObject { put("pinned", pinned) })
        _state.update { s -> s.copy(summaries = s.summaries.map { if (it.id == sessionId) it.copy(pinned = pinned) else it }) }
    }

    /** What a chat is watching, for the list's Cancel watchers. */
    suspend fun activeWatches(sessionId: String): List<AgentWatch> =
        Watchers.active(AgentWatch.list(remote().call(Channels.SESSION_WATCHES, JsonPrimitive(sessionId))))

    /**
     * Cancel a chat's watchers ([ids] null: all of them, Mark as done) without stopping or archiving
     * it, and wait until they are gone. The list moves the chat once the computer's count is read again.
     */
    suspend fun cancelWatches(sessionId: String, ids: List<String>? = null): List<AgentWatch> {
        val r = remote()
        val chat = JsonPrimitive(sessionId)
        return Watchers.cancel(
            ids, list = { AgentWatch.list(r.call(Channels.SESSION_WATCHES, chat)) },
            cancel = { callRaising(r, Channels.SESSION_CANCEL_WATCH, listOf(chat, JsonPrimitive(it))) },
        ).also { scheduleSummaries() }
    }

    /**
     * Change one chat's tool policy. A raise is signed ([callRaising]); a
     * `step-up-required` refusal is thrown for the step-up sheet, which calls
     * this again with its [stepUp].
     */
    suspend fun setChatMode(sessionId: String, mode: PcSettings.ChatMode, stepUp: StepUpProof? = null) {
        val args = listOf(JsonPrimitive(sessionId), buildJsonObject { put("mode", mode.wire) })
        if (stepUp == null) callRaising(Channels.SESSION_SET_OPTIONS, args) else callChange(Channels.SESSION_SET_OPTIONS, args, stepUp)
    }

    /**
     * Put a chat in a saved mode (#5135): sent plain first, signed when the computer answers `proof-required`
     * (the mode raises approvals), and with the step-up when the computer asked for one. Throws what the
     * computer refused, e.g. `channel-denied` from a computer that has no saved modes.
     */
    suspend fun applySavedMode(sessionId: String, modeId: String, stepUp: StepUpProof? = null): ApplyResult {
        val args = SavedModes.applyArgs(sessionId, modeId)
        val reply = if (stepUp == null) callRaising(Channels.SAVED_MODES_APPLY, args) else callChange(Channels.SAVED_MODES_APPLY, args, stepUp)
        return ApplyResult.from(reply)
    }

    /**
     * Change the computer's saved list or its star (save, update, rename, duplicate, delete, star): always a
     * signed Change, because the star decides what new chats may do. The reply is the list as it is now, which
     * every chat's mode line reads from.
     */
    suspend fun editSavedModes(op: JsonObject, stepUp: StepUpProof? = null): SavedModeList? {
        val reply = callChange(Channels.SAVED_MODES_EDIT, listOf(op), stepUp)
        val list = SavedModeList.from(reply)
        if (list != null) _state.update { it.copy(pcSettings = it.pcSettings.copy(savedModes = list.modes, defaultSavedModeId = list.defaultId)) }
        return list
    }

    /**
     * Start a chat as New chat set it up, and answer with its id. The computer starts it in its starred configuration;
     * [spec]'s picked one goes on first, so what was set over it still wins. The settings the chat doesn't already have
     * ([NewChatStart.missing]) go in the same call as the model, so the fingerprint is asked for once and the chat never
     * runs without them. All of it belongs to this exact connection: [stillHere] throws when the person moved on. [ask] runs
     * a call again with the step-up when the computer wants one.
     */
    suspend fun createChat(
        spec: NewChatSpec,
        chatType: String? = null,
        notCreated: String = "Your computer didn’t create the chat.",
        stillHere: () -> Unit = {},
        ask: suspend (suspend (StepUpProof?) -> JsonElement) -> JsonElement = { it(null) },
    ): String {
        val r = remote()
        fun checkRoute() {
            stillHere()
            check(client === r) { "The computer connection changed." }
        }
        suspend fun guarded(channel: String, args: List<JsonElement>, always: Boolean = false) = ask { proof ->
            checkRoute()
            if (proof == null && !always) callRaising(r, channel, args) else callChange(channel, args, proof, authorize = ::checkRoute)
        }.also { checkRoute() }
        var session = Session.from(r.call(Channels.SESSION_CREATE, *listOfNotNull(spec.workspaceId?.let(::JsonPrimitive)).toTypedArray()))
            ?: throw RelayException(notCreated)
        checkRoute()
        val id = session.id
        try {
            spec.savedModeId?.takeIf { it != session.savedModeId }?.let {
                session = ApplyResult.from(guarded(Channels.SAVED_MODES_APPLY, SavedModes.applyArgs(id, it))).session ?: session
            }
            guarded(Channels.SESSION_SET_OPTIONS, listOf(JsonPrimitive(id), buildJsonObject {
                NewChatStart.missing(spec.options, session).forEach { (key, value) -> put(key, value) }
                put("providerId", spec.providerId)
                put("modelId", spec.modelId)
                spec.mode?.let { put("mode", it) }
                spec.effort?.let { put("effort", it) }
                chatType?.let { put("chatType", it) }
            }))
            if (spec.supportingWorkspaceIds.isNotEmpty()) {
                guarded(Channels.SESSION_SET_SUPPORTING_WORKSPACES, listOf(JsonPrimitive(id), JsonArray(spec.supportingWorkspaceIds.map(::JsonPrimitive))), always = true)
            }
        } finally {
            // The chat exists either way: the list shows it.
            scheduleSummaries()
        }
        return id
    }

    /** Set one run setting on the computer running a chat; one that loosens an agent is signed ([callRaising]). */
    suspend fun setRunOption(sessionId: String, key: String, value: JsonElement) {
        callRaising(Channels.SESSION_SET_OPTIONS, listOf(JsonPrimitive(sessionId), buildJsonObject { put(key, value) }))
    }

    private fun setArchived(sessionId: String, at: Long?) {
        _state.update { s ->
            s.copy(summaries = s.summaries.map { if (it.id == sessionId) it.copy(archived = at != null, archivedAt = at) else it })
        }
    }

    /** Delete a chat on the computer for good. */
    suspend fun deleteChat(sessionId: String) {
        remote().call(Channels.SESSION_DELETE, JsonPrimitive(sessionId))
        dropFromList(sessionId)
        transcripts.remove(sessionId)
    }

    private fun dropFromList(sessionId: String) {
        _state.update { s -> s.copy(summaries = s.summaries.filter { it.id != sessionId }, activity = s.activity - sessionId, attention = s.attention.remove(sessionId)) }
    }

    /** The phone changed network, or the socket may have died while frozen: dial a fresh one now. */
    fun reconnect() {
        client?.reconnect()
        links.values.forEach { it.client.reconnect() }
    }

    /** Dial one computer again now (the connection row's *Retry*), the active one or a fleet link. */
    fun reconnect(id: String) {
        if (id == _state.value.activeId) client?.reconnect() else links[id]?.client?.reconnect()
    }

    /** The phone's network, for the route choice; the next connection starts from it too. */
    @Volatile private var networkPath = NetworkPath.UNKNOWN

    /** The phone moved to another network of kind [path]: the best route for it, on a fresh socket now. */
    fun networkChanged(path: NetworkPath) {
        networkPath = path
        client?.networkChanged(path)
        links.values.forEach { it.client.networkChanged(path) }
    }

    /** Where the phone is, without having moved: dial again only if that changes the route. */
    fun setNetworkPath(path: NetworkPath) {
        networkPath = path
        client?.setNetworkPath(path)
        links.values.forEach { it.client.setNetworkPath(path) }
    }

    suspend fun refresh(): Unit = coroutineScope {
        val c = client ?: return@coroutineScope
        val computerId = _state.value.activeId
        val generation = refreshSequence.incrementAndGet()
        val connection = connectionSequence.get()
        val folderGeneration = folderSequence.incrementAndGet()
        fun current() = client === c && _state.value.activeId == computerId && connectionSequence.get() == connection && refreshSequence.get() == generation
        val link = attentionLink
        _state.update { if (current()) it.copy(summariesLoading = true, lastError = null) else it }
        val chats = async { settle { c.call(Channels.SESSIONS_SUMMARIES) } }
        // Publish picker data as soon as each read answers, even if other reads stall.
        val providers = async {
            settle { PublicProvider.list(requireList(c.call(Channels.PROVIDERS_LIST))) }.also { result ->
                result.getOrNull()?.let { list -> _state.update { if (current()) it.copy(providers = list) else it } }
            }
        }
        launch {
            val reply = orNull { c.call(Channels.WORKSPACE_LIST) } as? JsonArray ?: return@launch
            val list = WorkspaceFolder.list(reply)
            fun currentFolders() = current() && folderSequence.get() == folderGeneration
            _state.update { if (currentFolders()) it.copy(workspaces = list) else it }
            if (currentFolders()) saveList()
        }
        val settings = async { settle { c.call(Channels.SETTINGS_GET).let { RemoteDefaults.from(it) to PcSettings.from(it) } } }
        val info = async { orNull { AppInfo.from(c.call(Channels.APP_INFO)) } }
        val pending = async { refreshAttention(c, link) }
        val chatResult = chats.await()
        val providerResult = providers.await()
        val settingResult = settings.await()
        val appInfo = info.await()
        pending.await()
        if (!current()) return@coroutineScope
        val raw = chatResult.getOrNull()
        val error = listOf(chatResult, providerResult, settingResult).firstNotNullOfOrNull { it.exceptionOrNull() }
        _state.update { s ->
            if (!current()) s else {
                var n = s.copy(summariesLoading = false, imageGeneration = appInfo?.imageGeneration == true, quitFromPhone = appInfo?.quitFromPhone == true,
                    lastError = error?.let { it.message ?: "Could not refresh." })
                settingResult.getOrNull()?.let { (defaults, pcSettings) -> n = n.copy(defaults = defaults, pcSettings = pcSettings) }
                raw?.let { n = n.copy(summaries = SessionSummary.visible(it), subagents = SessionSummary.subagents(it), summariesLoaded = true, savedListAt = null) }
                n
            }
        }
        if (!current()) return@coroutineScope
        if (raw != null) {
            transcripts.keepOnly(SessionSummary.visible(raw).map { it.id }.toSet())
            liveList = true
            saveList()
        }
        computerId?.let { learnPlatform(it, appInfo?.platform, appInfo?.computerName ?: appInfo?.hostname) }
        if (appInfo != null) computerId?.let { learnIcon(it, appInfo.machineIcon) }
    }

    private fun requireList(reply: JsonElement): JsonArray = reply as? JsonArray
        ?: throw RelayException("The computer’s answer wasn’t what was expected.")

    /** A read's answer or its error; cancellation still cancels. */
    private suspend fun <T> settle(block: suspend () -> T): Result<T> = try {
        Result.success(block())
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Result.failure(e)
    }

    /** No model installation, file import, removal or cloud fallback from the phone. */
    suspend fun imageModels(): List<com.nekko.protocol.ImageChatModel> {
        requireImageOnline()
        return com.nekko.protocol.ImageChatModel.list(caller.call(Channels.ENGINE_MODELS))
    }

    private fun requireImageOnline() {
        if (_state.value.conn != RelayState.ONLINE) throw RelayException("Reconnect to create or send an image chat. Image prompts are never queued as text.")
        if (!_state.value.imageGeneration) throw RelayException("This computer does not advertise image generation. Update Nekko Agent on the computer.")
    }

    suspend fun createImageChat(params: com.nekko.protocol.ImageChatParams, workspaceId: String? = null): String {
        requireImageOnline()
        val options = params.sessionOptions() // Validate before creating anything.
        val c = remote()
        val session = com.nekko.protocol.Session.from(c.call(Channels.SESSION_CREATE, *listOfNotNull(workspaceId?.let(::JsonPrimitive)).toTypedArray()))
            ?: throw RelayException("Your computer didn’t create the chat.")
        c.call(Channels.SESSION_SET_OPTIONS, JsonPrimitive(session.id), options)
        return session.id
    }

    /** The voices a Voice chat may pick and which tasks are ready (names and ids only). */
    suspend fun voiceOptions(): com.nekko.protocol.VoiceOptions {
        if (_state.value.conn != RelayState.ONLINE) throw RelayException("Reconnect to read this computer's voices.")
        return com.nekko.protocol.VoiceOptions.from(caller.call(Channels.VOICE_PHONE_OPTIONS))
            ?: throw RelayException("This computer did not answer with its voices. Update Nekko Agent on the computer.")
    }

    /** One file of a voice reply, read in pieces (`voice:resultFetch`) into [sink]; the computer decides what a reply may serve. */
    suspend fun downloadVoiceFile(chat: String, message: String, file: com.nekko.protocol.VoiceFile, sink: (ByteArray) -> Unit): com.nekko.protocol.VoiceResults.Piece {
        if (_state.value.conn != RelayState.ONLINE) throw RelayException("Reconnect to download this.")
        return com.nekko.protocol.VoiceResults.download(chat, message, file, { args -> caller.call(Channels.VOICE_RESULT_FETCH, *args.toTypedArray()) }, sink)
    }

    /**
     * The computer's saved Voice, Photo and Video configurations, read again (the list may have changed on the computer
     * since this phone connected). Read only; an older computer that sends none leaves the list empty.
     */
    suspend fun refreshMediaConfigurations(): com.nekko.protocol.PcSettings {
        if (_state.value.conn != RelayState.ONLINE) return _state.value.pcSettings
        val n = com.nekko.protocol.PcSettings.from(caller.call(Channels.SETTINGS_GET))
        _state.update { st -> st.copy(pcSettings = st.pcSettings.copy(mediaConfigurations = n.mediaConfigurations, defaultMediaConfigurations = n.defaultMediaConfigurations)) }
        return _state.value.pcSettings
    }

    /** Signed writes replace only the saved configurations and their defaults. */
    suspend fun writeMediaConfigurations(channel: String, args: List<JsonElement>) {
        require(channel in setOf("mediaConfigurations:save", "mediaConfigurations:setDefault", "mediaConfigurations:delete"))
        check(_state.value.conn == RelayState.ONLINE) { "Reconnect to change saved configurations." }
        val connection = remote()
        val reply = callChange(channel, args, authorize = { check(client === connection) { "The computer connection changed." } })
        if (client !== connection) return
        val obj = reply as? kotlinx.serialization.json.JsonObject
        check(obj?.containsKey("mediaConfigurations") == true) { "The computer did not save that. Update Nekko Agent on the computer." }
        val n = com.nekko.protocol.PcSettings.from(reply)
        _state.update { st -> st.copy(pcSettings = st.pcSettings.copy(mediaConfigurations = n.mediaConfigurations, defaultMediaConfigurations = n.defaultMediaConfigurations)) }
    }

    /** A Voice chat has the computer's voices and no model: it needs this phone to be connected, as an image chat does. */
    suspend fun createVoiceChat(workspaceId: String? = null): String {
        if (_state.value.conn != RelayState.ONLINE) throw RelayException("Reconnect to start a Voice chat. Voice work runs on your computer.")
        val options = buildJsonObject { put("chatType", "voice") }
        val c = remote()
        val session = com.nekko.protocol.Session.from(c.call(Channels.SESSION_CREATE, *listOfNotNull(workspaceId?.let(::JsonPrimitive)).toTypedArray()))
            ?: throw RelayException("Your computer didn’t create the chat.")
        c.call(Channels.SESSION_SET_OPTIONS, JsonPrimitive(session.id), options)
        return session.id
    }

    suspend fun modelSetup(computer: String, model: String, patch: Map<String, String>?): JsonElement {
        val connection = client ?: error("Not connected")
        val args = listOf(JsonPrimitive(model)) + listOfNotNull(patch?.let { JsonObject(it.mapValues { entry -> JsonPrimitive(entry.value) }) })
        val here = { check(client === connection && state.value.activeId == computer) { "The computer connection changed." } }
        here()
        val result = callChange(Channels.ENGINE_MODEL_SETUP, args, authorize = here)
        here()
        if (patch != null) loadPicker(true)
        return result
    }

    suspend fun loadModels(providerId: String): List<ModelInfo> {
        _state.value.models[providerId]?.let { return it }
        val connection = connectionSequence.get()
        return readModels(providerId, remote(), connection, force = false)
    }

    private suspend fun readModels(providerId: String, c: Remote, connection: Long, force: Boolean): List<ModelInfo> {
        currentCoroutineContext().ensureActive()
        if (client !== c || connectionSequence.get() != connection) throw CancellationException("The computer connection changed.")
        if (!force) _state.value.models[providerId]?.let { return it }
        val computerId = _state.value.activeId
        val sequence = modelSequence.getOrPut(providerId) { AtomicLong() }
        val generation = sequence.incrementAndGet()
        fun current() = client === c && _state.value.activeId == computerId && connectionSequence.get() == connection && sequence.get() == generation
        return try {
            val list = ModelInfo.list(requireList(c.callWithTimeout(modelListTimeoutMs, Channels.MODELS_LIST, JsonPrimitive(providerId))))
            currentCoroutineContext().ensureActive()
            _state.update { if (current()) it.copy(models = it.models + (providerId to list), modelErrors = it.modelErrors - providerId) else it }
            if (current()) list else throw CancellationException("The model request was superseded.")
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            currentCoroutineContext().ensureActive()
            val why = if (e.message?.endsWith("timed out") == true) "Didn’t answer in time." else (e.message ?: "Couldn’t list its models.")
            _state.update { if (current()) it.copy(modelErrors = it.modelErrors + (providerId to why)) else it }
            throw e
        }
    }

    /**
     * Every enabled provider's models on the computer, asked in parallel so the
     * picker shows them all at once like the desktop's. A provider that fails or
     * is slower than the desktop's limit is marked unreachable instead of holding
     * up the others. [force] asks again for lists already loaded (Retry).
     */
    suspend fun loadAllModels(force: Boolean = false): List<ModelGroup> = coroutineScope {
        val c = client ?: return@coroutineScope modelGroups(_state.value)
        val connection = connectionSequence.get()
        val enabled = _state.value.providers.filter { it.enabled }
        enabled.map { pr ->
            async {
                try {
                    readModels(pr.id, c, connection, force)
                } catch (_: CancellationException) {
                    currentCoroutineContext().ensureActive()
                } catch (_: Exception) {
                    // The provider's error is published by readModels when the request is still current.
                }
            }
        }.awaitAll()
        if (client === c && connectionSequence.get() == connection) modelGroups(_state.value) else emptyList()
    }

    /** How many views show each provider's limits, and when each was last asked for. */
    private val limitWatchers = java.util.concurrent.ConcurrentHashMap<String, Int>()
    private val limitsReadAt = java.util.concurrent.ConcurrentHashMap<String, Long>()
    private var limitsJob: Job? = null

    /**
     * Keep one provider's models and plan limits current for as long as a view shows them. Every view shares the one
     * reading: the computer says when limits change (`limits:updated`), and a slow look every five minutes covers what
     * it did not say. Start it again when the computer or its connection changes.
     */
    suspend fun watchProvider(id: String) {
        limitWatchers.merge(id, 1, Int::plus)
        try {
            coroutineScope {
                while (client != null) {
                    launch { try { loadModels(id) } catch (e: CancellationException) { currentCoroutineContext().ensureActive() } catch (_: Exception) { } }
                    readLimits(id)
                    // A model list that didn't come is asked for again soon: the chip needs its name and effort.
                    delay(LIST_RETRY_MS)
                    if (_state.value.models[id] != null) delay(LIMITS_LOOK_MS - LIST_RETRY_MS)
                }
            }
        } finally {
            limitWatchers.computeIfPresent(id) { _, n -> if (n > 1) n - 1 else null }
        }
    }

    /** Every enabled provider's limits, once: the model picker blocks what a spent limit blocks. */
    suspend fun loadAllLimits() = coroutineScope {
        _state.value.providers.filter { it.enabled }.forEach { pr -> launch { readLimits(pr.id) } }
    }

    /** What the model picker shows: every enabled provider's models and limits. A provider that failed says so in its own row. */
    suspend fun loadPicker(force: Boolean) = coroutineScope {
        launch { loadAllLimits() }
        try { loadAllModels(force) } catch (e: CancellationException) { throw e } catch (_: Exception) { }
    }

    /** Ask once per [limitsIntervalMs] at most, however many views want it. A failed read keeps the last answer. */
    private suspend fun readLimits(id: String) {
        val c = client ?: return
        val at = now()
        if (at - (limitsReadAt[id] ?: Long.MIN_VALUE / 2) < limitsIntervalMs) return
        limitsReadAt[id] = at
        val reading = try {
            com.nekko.protocol.ProviderLimits.from(c.call(Channels.LIMITS_GET, JsonPrimitive(id)))
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return
        }
        _state.update { s ->
            if (client !== c || s.limits[id] == reading) s
            else s.copy(limits = if (reading == null) s.limits - id else s.limits + (id to reading))
        }
    }

    /** The event names a sign-in, not a provider, so it only prompts a read of what is on screen. The computer answers from its own cache. */
    private fun limitsChanged() {
        if (limitWatchers.isEmpty() || limitsJob?.isActive == true) return
        val c = client
        limitsJob = scope.launch {
            delay(limitsIntervalMs)
            if (client === c) limitWatchers.keys.forEach { readLimits(it) }
        }
    }

    /** The live list, as the phone's saved copy (only when the user keeps one). */
    private fun saveList() {
        val cache = chatListCache ?: return
        val s = _state.value
        val id = s.activeId ?: return
        if (!liveList || s.savedListAt != null) return
        cache.save(id, SavedChatList(now(), s.summaries, s.workspaces))
    }

    /** Save a folder on the computer by its absolute path there (a signed Change). */
    suspend fun addWorkspace(path: String) {
        val p = path.trim()
        if (!WorkspacePath.isAbsolute(p)) throw RelayException("Enter an absolute folder path on the computer.")
        changeWorkspace(Channels.WORKSPACE_ADD_BY_PATH, p)
    }

    /** The saved folders after a change made elsewhere (a repository added to a chat). */
    fun setWorkspaces(list: List<WorkspaceFolder>) {
        folderSequence.incrementAndGet()
        _state.update { it.copy(workspaces = list) }
    }

    /** Forget a saved folder (a signed Change). The computer never deletes the folder on disk. */
    suspend fun removeWorkspace(id: String) {
        changeWorkspace(Channels.WORKSPACE_REMOVE, id)
        reloadList()
    }

    private suspend fun changeWorkspace(channel: String, value: String) {
        if (_state.value.conn != RelayState.ONLINE) throw RelayException("Connect to the computer to manage folders.")
        val c = remote()
        val connection = connectionSequence.get()
        val list = WorkspaceFolder.list(requireList(callChange(channel, listOf(JsonPrimitive(value)))))
        if (client !== c || connectionSequence.get() != connection) return
        val request = folderSequence.incrementAndGet()
        _state.update { if (client === c && connectionSequence.get() == connection && folderSequence.get() == request) it.copy(workspaces = list) else it }
    }

    /** Read the chat list again soon (a chat was forked or created from here). */
    fun reloadList() = scheduleSummaries()

    private fun cancelAttention() = synchronized(attentionLock) {
        attentionLink++
        attentionJob?.cancel(); attentionJob = null
        attentionDirty = false
    }

    /** Coalesce bursts; only a new invalidation retries, never a failed read alone. */
    private fun scheduleAttention(): Unit = synchronized(attentionLock) {
        val c = client ?: return
        if (_state.value.conn != RelayState.ONLINE) return
        val link = attentionLink
        attentionDirty = true
        if (attentionJob != null) return
        // Calls and relay collectors can use different dispatchers. Publish the
        // worker before starting it, and retire it atomically with the dirty bit.
        val worker = scope.launch(start = kotlinx.coroutines.CoroutineStart.LAZY) {
            try {
                while (isActive) {
                    delay(100)
                    synchronized(attentionLock) {
                        if (client !== c || attentionLink != link) return@launch
                        attentionDirty = false
                    }
                    refreshAttention(c, link)
                    synchronized(attentionLock) {
                        if (!attentionDirty || client !== c || attentionLink != link) {
                            if (attentionJob === coroutineContext[Job]) attentionJob = null
                            return@launch
                        }
                    }
                }
            } finally {
                synchronized(attentionLock) {
                    if (attentionJob === coroutineContext[Job]) attentionJob = null
                }
            }
        }
        attentionJob = worker
        worker.start()
    }

    private suspend fun refreshAttention(c: Remote, link: Long) {
        if (client !== c || attentionLink != link || _state.value.conn != RelayState.ONLINE) return
        var ticket: Long? = null
        _state.update {
            if (client !== c || attentionLink != link || it.conn != RelayState.ONLINE) {
                ticket = null
                it
            } else {
                val attention = it.attention.beginSnapshot()
                ticket = attention.version
                it.copy(attention = attention)
            }
        }
        val requestedAt = ticket ?: return
        val snapshot = readPending(c)
        if (client !== c || attentionLink != link) return
        _state.update { s ->
            if (client !== c || attentionLink != link) return@update s
            val attention = s.attention.reconcile(snapshot, requestedAt)
            s.copy(attention = attention, activity = attention.projecting(s.activity))
        }
    }

    /** One complete `chat:pending` map, or null when the computer could not say (never an empty guess). */
    private suspend fun readPending(c: Remote): Map<String, PendingInput>? = orNull {
        // Both bound the RPC and protect fake/legacy transports that ignore its timeout.
        withTimeoutOrNull(5_000) {
            val raw = c.callWithTimeout(5_000, Channels.CHAT_PENDING) as? JsonObject
            raw?.takeIf { it.size <= 4096 }?.let { objectValue ->
                val parsed = PendingInput.map(objectValue)
                parsed.takeIf {
                    parsed.size == objectValue.size && objectValue.all { (id, value) ->
                        val input = value as? JsonObject ?: return@all false
                        val p = parsed[id]
                        (input["approval"] == null || input["approval"] == JsonNull || p?.approval != null) &&
                            (input["question"] == null || input["question"] == JsonNull || p?.question != null)
                    }
                }
            }
        }
    }

    private fun scheduleSummaries() {
        val c = client ?: return
        summariesDirty = true
        if (summariesJob?.isActive == true) return
        summariesJob = scope.launch {
            do {
                delay(summariesDebounceMs)
                if (client !== c) return@launch
                // Notifications during the debounce are covered by this call.
                summariesDirty = false
                try {
                    val raw = c.call(Channels.SESSIONS_SUMMARIES)
                    ensureActive()
                    if (client !== c) return@launch
                    _state.update { it.copy(summaries = SessionSummary.visible(raw), subagents = SessionSummary.subagents(raw)) }
                    saveList()
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    // Only a new invalidation retries, never a failed call alone.
                }
            } while (isActive && client === c && summariesDirty)
        }
    }

    private suspend fun learnPlatform(id: String, platform: String?, reportedName: String?) {
        lock.withLock {
            val list = _state.value.computers
            val c = list.firstOrNull { it.id == id } ?: return
            val generic = c.name in listOf(DEFAULT_COMPUTER_NAME, "Mac", "Windows PC", "Linux PC")
            val custom = c.nameIsCustom ?: !generic
            val name = if (custom) c.name else reportedName?.trim()?.take(40)?.takeIf { it.isNotEmpty() } ?: if (generic) osName(platform ?: c.platform) else c.name
            val next = list.map { if (it.id == id) it.copy(platform = platform ?: c.platform, name = name, nameIsCustom = custom) else it }
            if (next == list) return
            _state.update { it.copy(computers = next) }
            saveIndex(next)
        }
    }

    private suspend fun learnIcon(id: String, icon: String?) {
        lock.withLock {
            val list = _state.value.computers
            if (list.firstOrNull { it.id == id }?.let { it.icon != icon } != true) return
            val next = list.map { if (it.id == id) it.copy(icon = icon) else it }
            _state.update { it.copy(computers = next) }
            saveIndex(next)
        }
    }

    private suspend fun dropPairCode(id: String) {
        val s = StoredJson.decodeSecret(store.get(secretKey(id))) ?: return
        if (s.pair != null) store.set(secretKey(id), StoredJson.encodeSecret(s.copy(pair = null)))
    }

    /** Only pairings are saved: a computer from the account is rebuilt from its `reach` record and goes on sign-out. */
    private suspend fun saveIndex(list: List<Computer>) = store.set(INDEX_KEY, StoredJson.encodeIndex(list.filter { !it.fromAccount }))

    // ---- the account's computers (decision 0128) ----

    private val accountKeys = java.util.concurrent.ConcurrentHashMap<String, String>()
    private val accountRetried = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    @Volatile private var reachList: List<Reach> = accountReach.value
    /** The records the computers shown now were built from, to tell which one changed. */
    private var shownReach: List<Reach> = emptyList()
    private var reachJob: Job? = null

    /** What this phone dials [c] with: its pairing's secret, or for a computer of the account the secret in its `reach` record. */
    private suspend fun secretOf(c: Computer): ComputerSecret? {
        if (!c.fromAccount) return StoredJson.decodeSecret(store.get(secretKey(c.id)))
        val r = reachList.firstOrNull { !it.deleted && ACCOUNT_PREFIX + it.deviceId == c.id } ?: return null
        val cacheKey = r.room + "\n" + r.secret
        val hex = accountKeys[cacheKey] ?: E2E.toHex(deriveKey(r.secret, r.room)).also { accountKeys[cacheKey] = it }
        return ComputerSecret(r.room, r.secret, hex, pair = null, hostKey = r.hostKey)
    }

    private suspend fun accountIdentityFor(c: Computer): AccountIdentity? = if (c.fromAccount) accountIdentity?.invoke() else null

    /** The HELLO's `fleet` object for a computer of the account. Says nothing (no HELLO) while signed out or locked. */
    private fun fleetHelloFor(c: Computer, identity: AccountIdentity?): ((com.nekko.protocol.FleetBinding) -> JsonObject?)? =
        if (c.fromAccount) { b -> identity?.hello(b) } else null

    /**
     * `fleet-device` and `fleet-epoch` mean the computer has not read the account's newest list or key yet: read it
     * here too (a sync), then dial again, once until the computer lets this phone in.
     */
    private fun retryAccount(c: Computer, reason: DenyReason?, active: Boolean) {
        if (!c.fromAccount || (reason != DenyReason.FLEET_DEVICE && reason != DenyReason.FLEET_EPOCH)) return
        val refresh = refreshAccount ?: return
        if (!accountRetried.add(c.id)) return
        scope.launch {
            runCatching { refresh() }
            if (active) { if (_state.value.activeId == c.id) connect(c.id) }
            else lock.withLock { dropLink(c.id); syncFleet() }
        }
    }

    /** [paired] with each room's routes from the account added, then the account's computers that have no pairing. */
    private suspend fun withAccount(paired: List<Computer>, current: List<Computer>): List<Computer> {
        val reach = reachList.filter { !it.deleted }
        val matched = mutableSetOf<String>()
        val merged = paired.map { c ->
            val sec = StoredJson.decodeSecret(store.get(secretKey(c.id)))
            val r = sec?.let { s -> reach.firstOrNull { it.room == s.room } }
            if (sec == null || r == null) return@map c.copy(accountRoutes = emptyList())
            matched += r.deviceId
            // A record for another computer's key is no route to this one.
            val extra = if (sec.pin == null || sec.pin == r.hostKey) r.routes.filter { it != c.relayUrl && it !in c.alts } else emptyList()
            c.copy(accountRoutes = extra)
        }
        val byId = current.associateBy { it.id }
        val account = reach.filter { it.deviceId !in matched }.map { r ->
            val old = byId[ACCOUNT_PREFIX + r.deviceId]
            Computer(
                id = ACCOUNT_PREFIX + r.deviceId,
                name = old?.takeIf { it.nameIsCustom == true }?.name ?: r.name,
                relayUrl = r.routes.first(), pairedAt = old?.pairedAt ?: now(), platform = old?.platform,
                alts = r.routes.drop(1), icon = old?.icon, nameIsCustom = old?.nameIsCustom,
                connectionDisabled = old?.connectionDisabled, routeChoice = old?.routeChoice ?: RouteChoice.AUTO, fromAccount = true,
            )
        }
        return merged + account
    }

    /**
     * The account's records changed: show its computers that have no pairing, add its routes to the paired
     * ones, and drop what a tombstone or sign-out took away. Redials only what changed and is not online.
     */
    private suspend fun applyReach() {
        var reconnect: String? = null
        lock.withLock {
            val s = _state.value
            if (!s.ready) return
            val oldReach = shownReach.associateBy { it.deviceId }
            val newReach = reachList.filter { !it.deleted }.associateBy { it.deviceId }
            val next = withAccount(s.computers.filter { !it.fromAccount }, s.computers)
            shownReach = reachList
            val before = s.computers.associateBy { it.id }
            val gone = s.computers.filter { it.fromAccount }.map { it.id }.toSet() - next.map { it.id }.toSet()
            val changed = next.filter { c ->
                val old = before[c.id] ?: return@filter false
                if (c.fromAccount) oldReach[c.id.removePrefix(ACCOUNT_PREFIX)] != newReach[c.id.removePrefix(ACCOUNT_PREFIX)]
                else old.accountRoutes != c.accountRoutes &&
                    (if (c.id == s.activeId) s.conn else s.peers[c.id]?.conn ?: RelayState.IDLE) != RelayState.ONLINE
            }.map { it.id }.toSet()
            if (next == s.computers && changed.isEmpty()) return
            _state.update { it.copy(computers = next) }
            (gone + changed).forEach { dropLink(it) }
            val active = s.activeId
            if (active != null && active in gone) {
                // The active computer was only there through the account: carry on with another.
                disconnect()
                val n = next.firstOrNull()?.id
                store.set(ACTIVE_KEY, n)
                _state.update { it.copy(activeId = n, conn = RelayState.IDLE, denied = null, summaries = emptyList()) }
                reconnect = n
            } else if (active != null && active in changed) {
                reconnect = active
            } else {
                syncFleet()
            }
        }
        reconnect?.let { connect(it) }
    }

    private suspend fun deviceId(): String {
        cachedDeviceId?.let { return it }
        val id = store.get(DEVICE_KEY) ?: newId().also { store.set(DEVICE_KEY, it) }
        cachedDeviceId = id
        return id
    }

    private suspend fun <T> orNull(block: suspend () -> T): T? = try {
        block()
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    companion object {
        const val INDEX_KEY = "nekko.computers"
        const val ACTIVE_KEY = "nekko.activeComputer"
        const val DEVICE_KEY = "nekko.deviceId"
        /** The service section's reads, and its changes (an install may take a while to be accepted), as on the iPhone. */
        const val SERVICE_READ_TIMEOUT_MS = 10_000L
        const val SERVICE_CHANGE_TIMEOUT_MS = 60_000L
        /** [watchProvider]: how soon a model list that didn't come is asked for again, and the slow look at the limits. */
        private const val LIST_RETRY_MS = 30_000L
        private const val LIMITS_LOOK_MS = 300_000L
        /** The id of a computer shown from the account (decision 0128): never a pairing's id. */
        const val ACCOUNT_PREFIX = "account:"
        fun secretKey(id: String) = "nekko.computer.$id"
    }
}

/** The picker's groups: every enabled provider on the computer, with its models once listed. */
fun modelGroups(s: ComputersState): List<ModelGroup> =
    s.providers.filter { it.enabled }.map { pr ->
        val list = s.models[pr.id]
        ModelGroup(pr, list, if (list == null) s.modelErrors[pr.id] else null)
    }
