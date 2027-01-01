package com.nekko.protocol

import kotlinx.coroutines.CopyableThrowable
import kotlinx.coroutines.ExperimentalCoroutinesApi

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.net.URLEncoder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/** Connection state, same meanings as `apps/mobile/src/lib/relayClient.ts`. */
enum class RelayState {
    /** Not started, or closed by the app. */
    IDLE,
    /** Dialing the relay, or waiting for the agent's welcome. */
    CONNECTING,
    /** Welcomed by the agent; requests flow. */
    ONLINE,
    /** Relay reachable but the computer isn't connected to it. */
    OFFLINE,
    /** The computer refused this device, in a sealed frame. Terminal until re-paired. */
    DENIED,
}

enum class DenyReason(val wire: String) {
    UNKNOWN_DEVICE("unknown-device"), REVOKED("revoked"), BAD_CODE("bad-code"), INVALID("invalid"),
    KICKED("kicked"), BAD_KEY("bad-key"),
    /** The computer's owner turned off phones that speak an older protocol than it does. */
    UPDATE_REQUIRED("update-required"),
    /** The computer only lets this phone in through another route (its per-device route choice, #3243). */
    ROUTE("route"),
    /** An account HELLO (decision 0128) the computer refused: see [FleetLink.accountRefusalText]. */
    FLEET_OFF("fleet-off"), FLEET_DEVICE("fleet-device"), FLEET_EPOCH("fleet-epoch"), FLEET_ACCOUNT("fleet-account"), FLEET_LOCKED("fleet-locked");

    /** A refusal of an account HELLO. */
    val isFleet: Boolean get() = wire.startsWith("fleet-")

    companion object {
        fun parse(s: String?) = entries.firstOrNull { it.wire == s } ?: INVALID
    }
}

/** [protocol] is the computer's phone protocol version from the welcome (1 when it sends none, IO-32). */
data class WelcomedDevice(val id: String, val name: String, val platform: String, val protocol: Int = 1)

/** [route] is the relay address in use or being dialed (one of the computer's routes); set on every status but idle. */
data class RelayStatus(val state: RelayState, val detail: String? = null, val denied: DenyReason? = null, val route: String? = null) {
    companion object {
        /**
         * [detail] while the relay closes on a bad pairing key. A close isn't sealed,
         * so this is a hint and never a denial: the phone keeps polling, and says to pair again.
         */
        const val BAD_KEY = "bad pairing key"

        /**
         * [detail] when the relay's name doesn't resolve: the paired address is gone.
         * The same text whatever the phone's language, like the iPhone's `RelayStatus.hostNotFound`.
         */
        const val HOST_NOT_FOUND = "host not found"
    }
}

/**
 * A call failed. [refusal] is set when the computer refused the channel from a phone.
 * [afterSend] is set when the request went out and then the connection dropped or
 * the reply never came: the computer may have acted on it (a safety exit that kicks
 * every phone ends exactly that way).
 */
@OptIn(ExperimentalCoroutinesApi::class)
/**
 * [fromComputer] is set when the computer answered with this error, so the
 * request was taken and turned down (not lost on the way).
 */
class RelayException(
    message: String,
    val refusal: PhoneRefusal? = null,
    val afterSend: Boolean = false,
    val fromComputer: Boolean = refusal != null,
) : Exception(message), CopyableThrowable<RelayException> {
    /**
     * Never copied for stack-trace recovery: a copy made from the message alone
     * would lose [fromComputer], [refusal] and [afterSend].
     */
    override fun createCopy(): RelayException? = null

    /**
     * A computer from before exactly-once delivery refuses `clientMessageId`.
     * The prompt then goes without it (the outbox never resends one without it,
     * since a resend could run twice).
     */
    val refusedClientMessageId: Boolean
        get() = fromComputer && (refusal?.detail == CLIENT_MESSAGE_ID || message.orEmpty().contains(CLIENT_MESSAGE_ID))

    private companion object {
        const val CLIENT_MESSAGE_ID = "clientMessageId"
    }
}

/** A chat tag in a relay `dismiss` frame: 16 bytes as hex. */
private val DISMISS_TAG = Regex("^[0-9a-f]{32}$")

/** A minimal WebSocket the client drives; [OkHttpTransport] in production, fakes in tests. */
interface WsTransport {
    fun open(url: String, listener: WsListener): WsConnection
    /** The same, offering subprotocols: how a live room takes its ticket, which must not be in the URL. */
    fun open(url: String, protocols: List<String>, listener: WsListener): WsConnection = open(url, listener)
}

interface WsConnection {
    /** False when the socket is not open (the frame is dropped). */
    fun send(text: String): Boolean
    fun close(code: Int, reason: String)
}

interface WsListener {
    fun onOpen()
    fun onMessage(text: String)
    /** Called exactly once per connection, for a clean close or a failure. */
    fun onClosed(code: Int, reason: String)
}

class RelayConfig(
    val relayUrl: String,
    val room: String,
    /** Pairing secret: relay transport auth (the relay hashes it; never decrypts). */
    val key: String,
    /** The room key, from (key, room) with [E2E.deriveKey]. It opens the computer's challenge and nothing else. */
    val keyBytes: ByteArray,
    /** The computer's public key (X9.63 P-256, base64), pinned from the pairing link. */
    val hostKey: String,
    val deviceId: String,
    val deviceName: String,
    /** One-time enrollment code from the QR; dropped once welcomed. */
    val pairCode: String? = null,
    val platform: String = "android",
    val handshakeTimeoutMs: Long = 15_000,
    /** How long an open socket waits for a challenge the computer signed before this route counts as failed. */
    val challengeWaitMs: Long = 3_000,
    val requestTimeoutMs: Long = 120_000,
    /** Backoff knobs; tests shrink them. */
    val retryBaseMs: Long = 1_000,
    val retryMaxMs: Long = 30_000,
    /**
     * Up to this fraction is added to each backoff delay, at random, so phones and computers that
     * lost the relay together do not all redial in the same instant (the iPhone's `retryJitter`).
     */
    val retryJitter: Double = 0.5,
    /** A number in 0 until 1 for the jitter; tests fix it. */
    val jitterSource: () -> Double = { kotlin.random.Random.nextDouble() },
    val offlinePollMs: Long = 15_000,
    /** Other addresses of the same relay (the pairing link's `alt` routes). */
    val alts: List<String> = emptyList(),
    val routeRules: RouteRules = RouteRules(),
    /** Whether this phone may dial a route at all (see [RouteSupervisor]). */
    val routeAllowed: (String) -> Boolean = { true },
    /**
     * The device key every HELLO is signed with (protocol 5). Without one the
     * HELLO goes unsigned and the computer asks this phone to pair again.
     */
    val helloSigner: HelloSigner? = null,
    /**
     * A computer of your own opened from an organization's list (decision 0102):
     * every HELLO carries the `fleet` object this makes for the handshake. Null
     * (signed out or locked) says nothing, and the handshake runs out. Never with a pairing code.
     */
    val fleetHello: ((FleetBinding) -> JsonObject?)? = null,
) {
    /** The relay address first, then the alternates. */
    val routes: List<String> get() = listOf(relayUrl) + alts

    /**
     * The wait before redial number [attempt] (0 is the first): 1 s, 2 s, 4 s … capped at [retryMaxMs],
     * then 0 to [retryJitter] more of it.
     */
    fun retryDelayMs(attempt: Int): Long {
        val base = minOf(retryMaxMs, retryBaseMs shl minOf(attempt, 20))
        return base + (base * maxOf(0.0, retryJitter) * jitterSource().coerceIn(0.0, 1.0)).toLong()
    }
}

/**
 * Relay v2 client: the phone side of the computer's relay agent (`crates/nekko-remote/src/agent.rs`).
 *
 * Connects as `role=client`, then waits for the computer: when the relay
 * announces the connection, the computer sends `{type:'challenge', challenge,
 * eph, sig}` under the room key, `sig` being its host key's signature
 * ([HostKey]). The phone checks that against [RelayConfig.hostKey] and drops a
 * challenge that fails, silently: anyone who ever held the room secret could
 * send one, so it is never a denial. It then makes a one-use key ([Ephemeral])
 * and answers `{eph, enc}`: its half of the exchange beside the HELLO
 * `{type:'hello', deviceId, name, platform, protocol, challenge, helloKey, sig,
 * pair?}` (the pairing code only while enrolling), sealed under the key the two
 * ends derive. Each challenge is answered once.
 *
 * Every frame after that, both ways, is sealed under that key. Under the room
 * key only a challenge counts: a `welcome`, `denied`, `res` or `event` there is
 * ignored, which is what keeps a revoked device that kept the secret out.
 *
 * After the `welcome`, every request is `{type:'req', id, seq, challenge,
 * channel, args}`: `seq` is 1 for the first request after each welcome and goes
 * up by one, and `challenge` is the one the welcomed HELLO answered, so a frame
 * the relay recorded can't be played to the computer again. A challenge while
 * online means the computer reset the handshake (it refused a HELLO or a
 * request): the phone answers it, starts `seq` again at 1, and keeps its calls
 * in flight.
 *
 * A socket with no genuine challenge within [RelayConfig.challengeWaitMs] of
 * opening (or of `agent-online`) is dropped as a failed route, so nothing, the
 * pairing code included, ever goes to a computer that did not prove itself. A
 * HELLO with no `welcome` within [RelayConfig.handshakeTimeoutMs] goes the same
 * way, so a replayed challenge can't park the phone.
 *
 * Only a sealed `denied` ends the link. Anyone holding the room credential can
 * take the agent role and kick, so a close is never terminal: a 4001 is a failed
 * route, and the redial gets the sealed answer if the removal was real. A bad
 * pairing key is polled like an offline computer, with [RelayStatus.BAD_KEY] as
 * its detail. On a plain LAN address, before a welcome, nothing unsealed is taken
 * at its word ([believed]): `agent-offline` and every close just fail the route,
 * and `agent-online` is ignored.
 *
 * Replies come back as `{type:'res'}` and `{type:'event', channel, payload}`.
 * Reconnects with backoff until closed. A port of the Expo client with the same
 * state machine.
 *
 * Routes (AN-28): a computer can be reached at several addresses of its relay
 * ([RelayConfig.routes]). A [RouteSupervisor] picks the one to dial, moves to
 * the next at once when one doesn't open (within [RouteRules.openTimeoutMs]
 * while there is a fallback) or drops, and while on a worse route probes the
 * better one ([prober]), moving back only once it answered enough times and
 * no request is in flight. "Agent offline" is the relay answering on that
 * route, so it is not a route failure.
 */
class RelayClient(
    private val config: RelayConfig,
    private val transport: WsTransport,
    private val scope: CoroutineScope,
    private val prober: RouteProber? = null,
    /** Asked whether the computer is at the hosted relay while a direct address is dialed ([askRelayPresence]). */
    private val presence: RoomPresenceProbe? = null,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val lock = Any()
    private var conn: WsConnection? = null
    @Volatile var sessionPages = false
        private set
    private var welcomed = false
    /** This connection's key, from the exchange the last genuine challenge started. Null while there is none. */
    private var session: ByteArray? = null
    /** The challenge the last HELLO on this socket answered. */
    private var answered: String? = null
    /** The socket the last HELLO went out on. */
    private var helloOn: WsConnection? = null
    /** What requests carry since the welcome: [answered] when it was welcomed. */
    private var reqChallenge: String? = null
    /** The last request's seq since the welcome. */
    private var seq = 0L
    /** Bumped to cancel the pending challenge wait. */
    private var waitGen = 0L
    private var waitJob: Job? = null
    /** Holds a request's seq and its send together, so seqs reach the socket in order. */
    private val sendLock = Any()
    private var stopped = true
    private var retry = 0
    private var retryJob: Job? = null
    @Volatile private var pairCode: String? = config.pairCode
    private val nextId = AtomicLong(1)
    private val pending = ConcurrentHashMap<Long, CompletableDeferred<JsonElement>>()
    private val routes = RouteSupervisor(config.routes, config.routeRules, now = now(), allowed = config.routeAllowed)
    /** One probe loop at a time; [probeGen] is bumped to stop the running one. */
    private var probing = false
    private var probeGen = 0L
    private var probeJob: Job? = null
    /**
     * The relay's last word is that the computer isn't connected to it (`agent-offline`,
     * the room-presence answer), and it hasn't answered since. Redials and route moves
     * then stay [RelayState.OFFLINE] instead of [RelayState.CONNECTING], and calls fail
     * at once instead of waiting for a computer that isn't there. `agent-online` or a
     * welcome clears it. Guarded by [lock].
     */
    private var relaySaidOffline = false

    private val _status = MutableStateFlow(RelayStatus(RelayState.IDLE))
    val status: StateFlow<RelayStatus> = _status.asStateFlow()

    private val _dismissals = MutableSharedFlow<String>(extraBufferCapacity = 64)
    /**
     * The relay's `dismiss` frames: an approval or a question was answered
     * somewhere (or its run ended), so that chat's needs-you notification can
     * go. Each is the chat's [E2E.activityTag]; nothing else is in the frame.
     */
    val dismissals: SharedFlow<String> = _dismissals.asSharedFlow()

    private val _events = MutableSharedFlow<Pair<String, JsonElement>>(extraBufferCapacity = 512)
    /** Every sealed `event` frame as (channel, payload). */
    val events: SharedFlow<Pair<String, JsonElement>> = _events.asSharedFlow()

    private val _welcome = MutableSharedFlow<WelcomedDevice>(replay = 1, extraBufferCapacity = 1)
    val welcome: SharedFlow<WelcomedDevice> = _welcome.asSharedFlow()

    val state: RelayState get() = _status.value.state

    /** The address in use (or being dialed). */
    val route: String get() = synchronized(lock) { routes.url }

    /** Every address of the computer's relay, best first, and which of them this phone may dial. */
    val allRoutes: List<Pair<String, Boolean>> get() = synchronized(lock) { routes.routes.map { it to config.routeAllowed(it) } }

    /**
     * The phone moved to another network: start again from the best route for
     * it (the LAN only on Wi-Fi), and dial a fresh socket now ([reconnect]).
     */
    fun networkChanged(path: NetworkPath) {
        // On the new network the relay is asked again: a phone that lost its signal
        // shouldn't keep saying the computer is offline on the old answer.
        synchronized(lock) {
            routes.pathChanged(path, now())
            relaySaidOffline = false
        }
        reconnect()
    }

    /** Where the phone is, without having moved (the first network report, or before connecting): dial again only if that changes the route. */
    fun setNetworkPath(path: NetworkPath) {
        val moved = synchronized(lock) {
            if (path == routes.path) return
            routes.pathChanged(path, now()) && !stopped
        }
        if (moved) reconnect()
    }

    fun connect() {
        synchronized(lock) {
            if (!stopped) return
            stopped = false
            retry = 0
        }
        dial()
    }

    fun close() {
        val c: WsConnection?
        synchronized(lock) {
            stopped = true
            relaySaidOffline = false
            retryJob?.cancel(); retryJob = null
            c = conn; conn = null
            endHandshakeLocked()
            cancelWaitLocked()
            stopProbesLocked()
        }
        runCatching { c?.close(1000, "closed by app") }
        failPending("disconnected")
        setStatus(RelayStatus(RelayState.IDLE))
    }

    /** Reconnect now instead of waiting out the backoff (app foregrounded). */
    fun nudge() {
        synchronized(lock) {
            if (stopped || state == RelayState.DENIED || state == RelayState.ONLINE) return
            retryJob?.cancel(); retryJob = null
            retry = 0
            if (conn != null) return
        }
        dial()
    }

    /**
     * The phone moved to another network (Wi-Fi to mobile data, airplane mode off):
     * the open socket, if any, is bound to the old one and would only be noticed
     * dead at the next ping. Drop it and dial again now, even if it looks online.
     * Calls in flight fail like on any lost connection. No-op once closed or denied.
     */
    fun reconnect() {
        val c: WsConnection?
        synchronized(lock) {
            if (stopped || state == RelayState.DENIED) return
            retryJob?.cancel(); retryJob = null
            retry = 0
            c = conn; conn = null
            endHandshakeLocked()
            cancelWaitLocked()
        }
        // conn is already null, so this socket's late onClosed is ignored.
        runCatching { c?.close(1000, "network changed") }
        if (c != null) failPending("connection lost")
        dial()
    }

    /** Call a host IPC channel. Waits (briefly) for the handshake if needed. */
    suspend fun call(channel: String, vararg args: JsonElement): JsonElement =
        callWithTimeout(config.requestTimeoutMs, channel, *args)

    /**
     * Same as [call] with an explicit reply timeout. `chat:send` only replies
     * when the whole turn is over, so it gets hours rather than two minutes.
     */
    suspend fun callWithTimeout(timeoutMs: Long, channel: String, vararg args: JsonElement): JsonElement =
        send(timeoutMs, channel, JsonArray(args.toList()), proof = null, stepUp = null)

    /**
     * A guarded call again with a step-up (SK-7): `stepUp` rides beside the
     * request's other fields inside the sealed frame, so the relay can neither
     * read nor strip it. The computer checks it after the Change proof.
     */
    suspend fun callWithStepUp(stepUp: StepUpProof, channel: String, vararg args: JsonElement): JsonElement =
        send(config.requestTimeoutMs, channel, JsonArray(args.toList()), proof = null, stepUp)

    /**
     * A Change action (AN-32): the signed `proof` ([ChangeProof]) beside the
     * args, and a step-up beside it when the computer asked for one. Both ride
     * inside the sealed frame. [args] must be exactly what was signed.
     */
    suspend fun callSigned(
        channel: String,
        args: JsonArray,
        proof: JsonObject,
        stepUp: StepUpProof? = null,
        timeoutMs: Long = config.requestTimeoutMs,
    ): JsonElement = send(timeoutMs, channel, args, proof, stepUp)

    private suspend fun send(timeoutMs: Long, channel: String, args: JsonArray, proof: JsonObject?, stepUp: StepUpProof?): JsonElement {
        val id = nextId.getAndIncrement()
        val deferred = CompletableDeferred<JsonElement>()
        // The computer may re-challenge between the welcome and the send: wait for it again.
        var sent: SendResult
        var tries = 0
        while (true) {
            awaitReady()
            pending[id] = deferred
            sent = sendRequest(id, channel, args, proof, stepUp)
            if (sent == SendResult.SENT) break
            pending.remove(id)
            if (sent == SendResult.FAILED || ++tries >= SEND_ATTEMPTS) break
        }
        if (sent != SendResult.SENT) throw RelayException("Could not reach your computer.")
        return try {
            withTimeout(timeoutMs) { deferred.await() }
        } catch (_: TimeoutCancellationException) {
            throw RelayException("$channel: timed out", afterSend = true)
        } finally {
            pending.remove(id)
        }
    }

    private suspend fun awaitReady() {
        if (isReady()) return
        when {
            state == RelayState.DENIED -> throw RelayException(deniedMessage())
            synchronized(lock) { stopped } -> throw RelayException("Not connected.")
        }
        try {
            withTimeout(config.handshakeTimeoutMs) {
                while (!isReady()) {
                    val s = status.first { settled(it) }
                    if (s.state != RelayState.ONLINE) break
                    // Still marked online, but a challenge just restarted the handshake.
                    if (!isReady()) delay(STALE_ONLINE_POLL_MS)
                }
            }
        } catch (_: TimeoutCancellationException) {
            throw RelayException(if (state == RelayState.OFFLINE) "Your computer is offline." else "Could not reach your computer.")
        }
        if (isReady()) return
        throw RelayException(
            when (state) {
                RelayState.DENIED -> deniedMessage()
                RelayState.OFFLINE -> "Your computer is offline."
                else -> "Not connected."
            },
        )
    }

    /**
     * Nothing left to wait for: online, refused, closed, or offline in the relay's own
     * word (no wait for a computer that isn't there).
     */
    private fun settled(s: RelayStatus) = when (s.state) {
        RelayState.ONLINE, RelayState.DENIED, RelayState.IDLE -> true
        RelayState.OFFLINE -> synchronized(lock) { relaySaidOffline }
        RelayState.CONNECTING -> false
    }

    private fun deniedMessage() = deniedText(_status.value.denied)

    private fun deniedText(reason: DenyReason?) = when (reason) {
        DenyReason.UPDATE_REQUIRED -> UPDATE_MESSAGE
        DenyReason.ROUTE -> "This computer only lets this phone in through another route."
        DenyReason.FLEET_OFF, DenyReason.FLEET_DEVICE, DenyReason.FLEET_EPOCH, DenyReason.FLEET_ACCOUNT, DenyReason.FLEET_LOCKED ->
            FleetLink.accountRefusalText(reason.wire) ?: "This computer refused this phone."
        else -> "This phone is no longer paired."
    }

    private fun isReady() = synchronized(lock) { welcomed && conn != null }

    private enum class SendResult { SENT, NOT_READY, FAILED }

    /** Seal and send one request with the next seq; NOT_READY when the handshake is not done. */
    private fun sendRequest(id: Long, channel: String, args: JsonArray, proof: JsonObject?, stepUp: StepUpProof?): SendResult = synchronized(sendLock) {
        val c: WsConnection
        val n: Long
        val challenge: String
        val key: ByteArray
        synchronized(lock) {
            c = conn ?: return SendResult.NOT_READY
            if (!welcomed) return SendResult.NOT_READY
            key = session ?: return SendResult.NOT_READY
            challenge = reqChallenge ?: return SendResult.NOT_READY
            n = ++seq
        }
        val frame = buildJsonObject {
            put("type", "req"); put("id", id); put("seq", n)
            put("challenge", challenge)
            put("channel", channel); put("args", args)
            proof?.let { put("proof", it) }
            stepUp?.let { put("stepUp", it.toJson()) }
        }
        val env = buildJsonObject { put("enc", E2E.seal(key, frame)) }
        if (c.send(env.toString())) SendResult.SENT else SendResult.FAILED
    }

    private fun dial(detail: String? = null) {
        val route: String
        val early: Boolean
        synchronized(lock) {
            if (stopped) return
            endHandshakeLocked()
            cancelWaitLocked()
            stopProbesLocked()
            route = routes.routeToDial(now())
            early = routes.fallbackExists
        }
        // The relay checks a credential derived from the secret, never the secret (decision 0036).
        val url = "${route.trimEnd('/')}/relay?role=client" +
            "&room=${enc(config.room)}&key=${enc(E2E.relayAuth(config.key, config.room))}"
        setStatus(RelayStatus(RelayState.CONNECTING, detail, route = route))
        lateinit var self: WsConnection
        val didOpen = AtomicBoolean(false)
        // The transport may call back (onOpen on its own thread) before open() has
        // returned. Without this wait the socket wasn't current yet, the challenge
        // wait was skipped, and the call failed after the handshake timeout.
        // Bounded, so a transport that calls back inside open() on the same thread can't hang.
        val opened = CountDownLatch(1)
        fun ready() = opened.await(OPEN_WAIT_MS, TimeUnit.MILLISECONDS)
        val listener = object : WsListener {
            override fun onOpen() { didOpen.set(true); if (ready() && isCurrent(self)) awaitChallenge(self, afterOpen = true) }
            override fun onMessage(text: String) { if (ready() && isCurrent(self)) onRaw(self, text) }
            override fun onClosed(code: Int, reason: String) { if (ready()) onSocketClosed(self, code, reason) }
        }
        val c = try {
            transport.open(url, listener)
        } catch (e: Exception) {
            routeFailed(e.message ?: "could not connect")
            return
        }
        self = c
        try {
            synchronized(lock) {
                if (stopped) { runCatching { c.close(1000, "closed by app") }; return }
                conn = c
            }
        } finally {
            opened.countDown()
        }
        if (early) askRelayPresence(c, didOpen)
        // A LAN address on another Wi-Fi doesn't refuse, it hangs: with a
        // fallback behind it, give it a few seconds, not the transport's own timeout.
        if (early) scope.launch {
            delay(config.routeRules.openTimeoutMs)
            if (didOpen.get()) return@launch
            synchronized(lock) {
                if (conn !== c) return@launch
                conn = null
            }
            // conn is already null, so this socket's late onClosed is ignored.
            runCatching { c.close(1000, "route timed out") }
            routeFailed("${Pairing.relayHost(route)} didn't answer")
        }
    }

    /**
     * While dialing a direct address (LAN, tailnet) with the hosted relay behind it, ask that
     * relay whether the computer is there. Offline: say so now, and if the direct socket hasn't
     * opened, leave it for the relay, which announces the computer the moment it comes back.
     * A direct socket that opened stays: the computer may be reachable here and not online.
     */
    private fun askRelayPresence(c: WsConnection, didOpen: AtomicBoolean) {
        val p = presence ?: return
        val target = synchronized(lock) {
            if (RelayRoute.of(routes.url) == RelayRoute.INTERNET) return
            routes.relayFallback?.let { routes.routes[it] }
        } ?: return
        val room = config.room
        val auth = E2E.relayAuth(config.key, room)
        scope.launch {
            val answer = p.online(target, room, auth, config.routeRules.openTimeoutMs) ?: return@launch
            // True: the direct socket that hadn't opened was closed, and the relay is dialed.
            val leave = synchronized(lock) {
                if (conn !== c || stopped || welcomed) return@launch
                relaySaidOffline = !answer
                if (answer) return@launch
                if (didOpen.get() || !routes.fallBackToRelay(now())) return@synchronized false
                conn = null
                endHandshakeLocked()
                cancelWaitLocked()
                retryJob?.cancel(); retryJob = null
                true
            }
            if (leave) {
                // conn is already null, so this socket's late onClosed is ignored.
                runCatching { c.close(1000, "computer offline") }
                dial()
            } else {
                setStatus(RelayStatus(RelayState.OFFLINE))
            }
        }
    }

    /**
     * The route in use didn't open or dropped: with another, move to it (at
     * once when it isn't cooling down); else back off as before.
     */
    private fun routeFailed(detail: String?) {
        val next = synchronized(lock) {
            if (stopped) return
            routes.failed(now())
        }
        if (next.changed && next.ready) {
            synchronized(lock) { retryJob?.cancel(); retryJob = null }
            dial(detail)
        } else {
            scheduleRetry(detail)
        }
    }

    private fun isCurrent(c: WsConnection) = synchronized(lock) { conn === c }

    private fun onSocketClosed(c: WsConnection, code: Int, reason: String) {
        val wasWelcomed: Boolean
        synchronized(lock) {
            if (conn !== c) return
            wasWelcomed = welcomed
            conn = null
            endHandshakeLocked()
            cancelWaitLocked()
        }
        failPending("connection lost")
        if (synchronized(lock) { stopped } || state == RelayState.DENIED) return
        // A close isn't sealed, so it never ends the link: a kick falls through to a failed route.
        val believed = believed(wasWelcomed)
        when {
            believed && code == 1008 && reason.contains(RelayStatus.BAD_KEY, ignoreCase = true) -> {
                // Maybe the computer rotated its pairing: say so, and keep polling.
                setStatus(RelayStatus(RelayState.OFFLINE, RelayStatus.BAD_KEY))
                scheduleRetry(RelayStatus.BAD_KEY, offline = true)
            }
            believed && code == 1008 && reason.contains("agent offline", ignoreCase = true) -> {
                // The relay answered on this route: the computer is away, not the path.
                synchronized(lock) { relaySaidOffline = true }
                setStatus(RelayStatus(RelayState.OFFLINE))
                scheduleRetry(null, offline = true)
            }
            else -> routeFailed(reason.ifBlank { "closed ($code)" })
        }
    }

    /**
     * Whether something unsealed on this route can be taken at its word: on a
     * plain LAN address, before the computer has answered, anyone can send it.
     */
    private fun believed(wasWelcomed: Boolean): Boolean {
        val url = route
        return wasWelcomed || url.startsWith("wss://") || RelayRoute.of(url) != RelayRoute.LAN
    }

    /** Wait for the computer's challenge on [c]. Without a genuine one in time, drop the socket as a failed route. */
    private fun awaitChallenge(c: WsConnection, afterOpen: Boolean) {
        synchronized(lock) {
            if (conn !== c || stopped) return
            // The challenge beat onOpen here and is already answered.
            if (afterOpen && helloOn === c) return
            armWaitLocked(c, config.challengeWaitMs, "no challenge from the computer")
        }
    }

    /** Give [c] [ms] to reach its welcome, else drop it as a failed route. Call with [lock] held. */
    private fun armWaitLocked(c: WsConnection, ms: Long, detail: String) {
        cancelWaitLocked()
        val gen = waitGen
        waitJob = scope.launch {
            delay(ms)
            dropRoute(c, detail, gen)
        }
    }

    /** Give up on [c] and count its route as failed; with [gen], only while that wait is still the current one. */
    private fun dropRoute(c: WsConnection, detail: String, gen: Long? = null) {
        synchronized(lock) {
            if (conn !== c || stopped || (gen != null && (waitGen != gen || welcomed))) return
            conn = null
            endHandshakeLocked()
            cancelWaitLocked()
        }
        // conn is already null, so this socket's late onClosed is ignored.
        runCatching { c.close(1000, detail) }
        failPending("connection lost")
        routeFailed(detail)
    }

    /** Stop the wait on this socket. Call with [lock] held. */
    private fun cancelWaitLocked() {
        waitGen++
        waitJob?.cancel(); waitJob = null
    }

    /** Stop trusting this handshake: nothing more opens under its key. Call with [lock] held. */
    private fun endHandshakeLocked() {
        welcomed = false
        session = null
    }

    /**
     * A challenge under the room key, which proves nothing: only the pinned key's
     * signature does, and one without it is dropped without a word. Answered with
     * this phone's half of the exchange and a HELLO only the signer can read.
     */
    private fun onChallenge(c: WsConnection, frame: JsonObject) {
        fun text(k: String) = frame.str(k)?.takeIf { it.isNotBlank() }
        val challenge = text("challenge") ?: return
        val hostEph = text("eph") ?: return
        val sig = text("sig") ?: return
        if (!HostKey.verify(config.hostKey, config.room, challenge, hostEph, sig)) return
        val ours = Ephemeral()
        val key = ours.sessionKey(hostEph, E2E.sessionInfo(config.room, challenge, hostEph, ours.public)) ?: return
        val wasOnline: Boolean
        synchronized(lock) {
            if (conn !== c) return
            armWaitLocked(c, config.handshakeTimeoutMs, "no welcome from the computer")
            wasOnline = welcomed
            // A new handshake: requests wait for its welcome; calls in flight stay pending.
            welcomed = false
            session = key
            answered = challenge
            helloOn = c
            reqChallenge = null
            seq = 0
        }
        if (wasOnline) setStatus(RelayStatus(RelayState.CONNECTING))
        var fleet: JsonObject? = null
        config.fleetHello?.let { make ->
            val helloKey = config.helloSigner?.let { java.util.Base64.getEncoder().encodeToString(it.publicKey()) } ?: return
            fleet = make(FleetBinding(config.room, challenge, hostEph, ours.public, helloKey)) ?: return
        }
        val hello = buildJsonObject {
            put("type", "hello")
            put("deviceId", config.deviceId)
            put("name", config.deviceName)
            put("platform", config.platform)
            put("protocol", PhoneProtocol.VERSION)
            put("challenge", challenge)
            // Signed with the device key, for this one exchange only (decision 0036).
            config.helloSigner?.let { signer ->
                val (helloKey, helloSig) = HelloKey.proof(signer, config.deviceId, config.room, challenge, hostEph, ours.public)
                put("helloKey", helloKey)
                put("sig", helloSig)
            }
            pairCode?.let { put("pair", it) }
            fleet?.let { put("fleet", it) }
        }
        val env = buildJsonObject { put("eph", ours.public); put("enc", E2E.seal(key, hello)) }
        synchronized(sendLock) { c.send(env.toString()) }
    }

    private fun onRaw(c: WsConnection, raw: String) {
        val env = runCatching { WireJson.parseToJsonElement(raw) }.getOrNull().obj() ?: return
        val enc = env.str("enc")
        if (enc != null) {
            val key = synchronized(lock) { session }
            val frame = key?.let { k -> runCatching { E2E.open(k, enc) }.getOrNull().obj() }
            if (frame != null) {
                onFrame(c, frame)
                return
            }
            // Under the room key only a challenge counts: anyone ever paired could
            // have sealed this. Wrong key or tampered: dropped, like the agent does.
            val sealed = runCatching { E2E.open(config.keyBytes, enc) }.getOrNull().obj() ?: return
            if (sealed.str("type") == "challenge") onChallenge(c, sealed)
            return
        }
        when (env.str("type")) {
            "agent-offline" -> {
                val away = synchronized(lock) {
                    believed(welcomed).also {
                        if (it) {
                            endHandshakeLocked()
                            cancelWaitLocked()
                            relaySaidOffline = true
                        }
                    }
                }
                if (away) setStatus(RelayStatus(RelayState.OFFLINE)) else dropRoute(c, "agent offline")
            }
            "dismiss" -> env.str("tag")?.takeIf { DISMISS_TAG.matches(it) }?.let { _dismissals.tryEmit(it) }
            // Not on a route where a stranger could resend it to keep restarting the wait.
            "agent-online" -> if (synchronized(lock) { (!welcomed && believed(false)).also { if (it) relaySaidOffline = false } }) {
                // The computer (re)joined after us: it challenges this socket again.
                setStatus(RelayStatus(RelayState.CONNECTING))
                awaitChallenge(c, afterOpen = false)
            }
        }
    }

    private fun onFrame(c: WsConnection, frame: JsonObject) {
        when (frame.str("type")) {
            "welcome" -> {
                synchronized(lock) {
                    if (conn !== c) return
                    sessionPages = frame["features"].arr()?.contains(JsonPrimitive(Channels.SESSION_PAGE)) == true
                    welcomed = true
                    relaySaidOffline = false
                    retry = 0
                    cancelWaitLocked()
                    reqChallenge = answered
                    seq = 0
                }
                pairCode = null // enrollment done; never resend the code
                val d = frame["device"].obj()
                setStatus(RelayStatus(RelayState.ONLINE))
                startProbes()
                _welcome.tryEmit(
                    WelcomedDevice(
                        d?.str("id") ?: config.deviceId, d?.str("name") ?: config.deviceName, d?.str("platform") ?: config.platform,
                        PhoneProtocol.of(frame),
                    ),
                )
            }
            "denied" -> deny(DenyReason.parse(frame.str("reason")))
            "res" -> {
                val id = frame.long("id") ?: return
                val p = pending.remove(id) ?: return
                val err = frame["error"]
                if (err != null && err !is JsonNull) {
                    val text = (err as? JsonPrimitive)?.content ?: err.toString()
                    p.completeExceptionally(RelayException(text, PhoneRefusal.parse(text), fromComputer = true))
                } else {
                    p.complete(frame["result"] ?: JsonNull)
                }
            }
            "event" -> {
                val ch = frame.str("channel") ?: return
                _events.tryEmit(ch to (frame["payload"] ?: JsonNull))
            }
        }
    }

    private fun deny(reason: DenyReason) {
        if (reason == DenyReason.ROUTE) {
            // This route is refused, not the phone: try the next route this phone may dial.
            var old: WsConnection? = null
            val moved = synchronized(lock) {
                if (stopped) return
                val m = routes.refused(now())
                if (m) { old = conn; conn = null; retryJob?.cancel(); retryJob = null }
                m
            }
            if (moved) {
                runCatching { old?.close(1000, "route refused") }
                failPending("connection lost")
                dial("route refused")
                return
            }
        }
        val c: WsConnection?
        synchronized(lock) {
            endHandshakeLocked()
            stopped = true
            retryJob?.cancel(); retryJob = null
            cancelWaitLocked()
            stopProbesLocked()
            c = conn; conn = null
        }
        failPending(deniedText(reason))
        runCatching { c?.close(1000, "denied") }
        setStatus(RelayStatus(RelayState.DENIED, reason.wire, reason))
    }

    private fun scheduleRetry(detail: String?, offline: Boolean = false) {
        val delayMs: Long
        synchronized(lock) {
            if (stopped) return
            // 1s, 2s, 4s … capped, plus jitter; an offline computer is polled at a fixed pace.
            delayMs = if (offline) config.offlinePollMs else config.retryDelayMs(retry++)
            retryJob?.cancel()
            retryJob = scope.launch {
                delay(delayMs)
                synchronized(lock) { retryJob = null }
                // The redial keeps saying why the last one failed (an offline poll's
                // reason too), or the banner drops to a bare "Connecting…" between attempts.
                dial(detail)
            }
        }
        if (!offline) setStatus(RelayStatus(RelayState.CONNECTING, detail))
    }

    private fun failPending(message: String) {
        val all = pending.values.toList()
        pending.clear()
        all.forEach { it.completeExceptionally(RelayException(message, afterSend = true)) }
    }

    private fun setStatus(s: RelayStatus) = synchronized(lock) {
        // A redial or route move while the relay says the computer is away stays offline:
        // the computer hasn't come back, so neither "connecting" nor a fresh wait is true.
        // Why a dial failed is no news then either.
        val held = s.state == RelayState.CONNECTING && relaySaidOffline
        val shown = if (held) s.copy(state = RelayState.OFFLINE, detail = null) else s
        // Every status but idle names the route it is about.
        _status.value = if (shown.route == null && shown.state != RelayState.IDLE) shown.copy(route = routes.url) else shown
    }

    /**
     * While online on a worse route, probe the better one every
     * [RouteRules.probeIntervalMs]; move back once the supervisor's hysteresis
     * allows and no request is in flight (a running turn is never cut to change route).
     */
    private fun startProbes() {
        val p = prober ?: return
        val job = synchronized(lock) {
            if (probing || stopped || routes.onBest) return
            probing = true
            val gen = ++probeGen
            scope.launch(start = CoroutineStart.LAZY) { probeLoop(p, gen) }.also { probeJob = it }
        }
        job.start()
    }

    private suspend fun probeLoop(p: RouteProber, gen: Long) {
        val timeout = config.routeRules.probeIntervalMs.coerceIn(500, 3_000)
        while (true) {
            delay(config.routeRules.probeIntervalMs)
            val target = synchronized(lock) {
                if (probeGen != gen || stopped || !welcomed || routes.onBest) {
                    if (probeGen == gen) { probing = false; probeJob = null }
                    return
                }
                // The better route may still be cooling down: wait it out.
                routes.probeTarget(now())?.let { it to routes.routes[it] }
            } ?: continue
            val ok = p.reachable(target.second, timeout)
            val move = synchronized(lock) {
                if (probeGen != gen || stopped) return
                routes.probed(target.first, ok, now())
                if (!welcomed || pending.isNotEmpty() || !routes.shouldMoveBack(now())) return@synchronized false
                routes.moveBack(now())
                probing = false; probeJob = null
                true
            }
            if (move) {
                moveRoute("Moving to ${Pairing.relayHost(target.second)}")
                return
            }
        }
    }

    /** Stop the probe loop. Call with [lock] held. */
    private fun stopProbesLocked() {
        probeGen++
        probing = false
        probeJob?.cancel(); probeJob = null
    }

    /** The supervisor chose another route: drop this socket and dial it. */
    private fun moveRoute(detail: String) {
        val old: WsConnection?
        synchronized(lock) {
            retryJob?.cancel(); retryJob = null
            retry = 0
            old = conn; conn = null
            endHandshakeLocked()
            cancelWaitLocked()
        }
        // conn is already null, so this socket's late onClosed is ignored.
        runCatching { old?.close(1000, "route changed") }
        failPending("connection lost")
        dial(detail)
    }

    // By name: the Charset overload only exists from Android 13, and the app runs from Android 9.
    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")
}

/** How long a socket callback waits for [RelayClient] to finish opening that socket. */
private const val OPEN_WAIT_MS = 5_000L

/** How often a call re-checks while the status still says online during a new handshake. */
private const val STALE_ONLINE_POLL_MS = 10L

/** A call to a computer that turned off phones on an older protocol. */
private const val UPDATE_MESSAGE = "Update this app to connect to your computer."

/** How many times a call waits for the handshake again when the computer re-challenged before it went out. */
private const val SEND_ATTEMPTS = 3
