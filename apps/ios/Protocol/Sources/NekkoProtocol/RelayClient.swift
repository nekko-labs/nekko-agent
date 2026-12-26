import Foundation

/// Connection state, same meanings as `apps/mobile/src/lib/relayClient.ts` and Android's `RelayState`.
public enum RelayState: String, Sendable, Equatable {
    /// Not started, or closed by the app.
    case idle
    /// Dialing the relay, or waiting for the agent's welcome.
    case connecting
    /// Welcomed by the agent; requests flow.
    case online
    /// Relay reachable but the computer isn't connected to it.
    case offline
    /// The computer refused this device. Terminal until re-paired.
    case denied
}

public enum DenyReason: String, Sendable, Equatable {
    case unknownDevice = "unknown-device", revoked, badCode = "bad-code", invalid, kicked, badKey = "bad-key"
    /// The computer lets this device in only through another kind of route (Tailscale or Nekko Cloud Relay, #3243).
    case route
    /// Refusals of an account device (decisions 0102 and 0128): `fleet-off` is the owner turning account devices off,
    /// `fleet-device` and `fleet-epoch` clear after a sync catch-up, the others do not.
    case fleetOff = "fleet-off", fleetDevice = "fleet-device", fleetEpoch = "fleet-epoch", fleetAccount = "fleet-account", fleetLocked = "fleet-locked"
    /// What a computer tells an app from before protocol 6, under the room key,
    /// which this app no longer reads.
    case updateRequired = "update-required"
    public static func parse(_ s: String?) -> DenyReason { s.flatMap(DenyReason.init(rawValue:)) ?? .invalid }
}

public struct WelcomedDevice: Equatable, Sendable {
    public let id: String
    public let name: String
    public let platform: String
    /// The computer's phone protocol version (`PhoneProtocol`); 1 when it sent none.
    public var protocolVersion: Int = 1

    public init(id: String, name: String, platform: String, protocolVersion: Int = 1) {
        self.id = id
        self.name = name
        self.platform = platform
        self.protocolVersion = protocolVersion
    }
}

public struct RelayStatus: Equatable, Sendable {
    public let state: RelayState
    public let detail: String?
    public let denied: DenyReason?
    /// The relay address in use or being dialed (one of the computer's routes).
    public let route: String?

    public init(_ state: RelayState, detail: String? = nil, denied: DenyReason? = nil, route: String? = nil) {
        self.state = state
        self.detail = detail
        self.denied = denied
        self.route = route
    }

    /// `detail` when the relay's name doesn't resolve: the paired address is gone.
    public static let hostNotFound = "host not found"
    /// `detail` while the relay refuses this pairing's credential. That refusal isn't
    /// sealed, so this phone keeps trying, but the app tells its owner to pair again.
    public static let badPairingKey = "bad pairing key"
}

public struct RelayError: Error, Equatable, LocalizedError, Sendable {
    public let message: String
    /// The computer answered with this error (it refused the call). False when
    /// the call never got an answer (offline, timed out, connection lost), so
    /// it may or may not have arrived.
    public let fromComputer: Bool
    public init(_ message: String, fromComputer: Bool = false) {
        self.message = message
        self.fromComputer = fromComputer
    }
    public var errorDescription: String? { message }
    public static func == (a: RelayError, b: RelayError) -> Bool { a.message == b.message }
}

/// One WebSocket. Created idle by `WsTransport.open`; `start()` dials, and no
/// callback fires before it. `send` returns false when the socket is not open
/// (the frame is dropped).
public protocol WsConnection: AnyObject, Sendable {
    func start()
    @discardableResult func send(_ text: String) -> Bool
    func close(code: Int, reason: String)
}

/// Callbacks for one connection. `onClosed` is called exactly once, for a clean close or a failure.
public struct WsHandlers: Sendable {
    public let onOpen: @Sendable () -> Void
    public let onMessage: @Sendable (String) -> Void
    public let onClosed: @Sendable (Int, String) -> Void

    public init(onOpen: @escaping @Sendable () -> Void, onMessage: @escaping @Sendable (String) -> Void,
                onClosed: @escaping @Sendable (Int, String) -> Void) {
        self.onOpen = onOpen
        self.onMessage = onMessage
        self.onClosed = onClosed
    }
}

/// A minimal WebSocket the client drives: `URLSessionTransport` in the app, fakes in tests.
public protocol WsTransport: Sendable {
    func open(url: URL, handlers: WsHandlers) throws -> WsConnection
    /// The same, offering subprotocols: how a live room takes its ticket, which must not be in the URL.
    func open(url: URL, protocols: [String], handlers: WsHandlers) throws -> WsConnection
}

public extension WsTransport {
    func open(url: URL, protocols: [String], handlers: WsHandlers) throws -> WsConnection { try open(url: url, handlers: handlers) }
}

public struct RelayConfig: Sendable {
    public var relayUrl: String
    /// Other addresses of the same relay (the pairing link's `alt` routes).
    /// With any, the client picks among them (`RouteSupervisor`).
    public var alternates: [String] = []
    public var routeRules = RouteRules()
    public var room: String
    /// Pairing secret: relay transport auth (the relay hashes it; never decrypts).
    public var key: String
    /// The computer's public key (X9.63 P-256, base64), pinned from the pairing
    /// link. Every challenge must verify against it (decision 0041).
    public var hostKey: String
    /// AES key derived from (key, room) with `E2E.deriveKey`: the room key, for challenges only.
    public var keyBytes: Data
    public var deviceId: String
    public var deviceName: String
    /// One-time enrollment code from the QR; dropped once welcomed.
    public var pairCode: String?
    public var platform: String
    /// The iPhone app's bundle id, so a relay serving several apps pushes to the right one.
    public var app: String?
    public var handshakeTimeout: TimeInterval = 15
    /// How long an open socket waits for a challenge that verifies before it
    /// counts as a failed route.
    public var challengeWait: TimeInterval = 3
    public var requestTimeout: TimeInterval = 120
    /// Backoff knobs; tests shrink them.
    public var retryBase: TimeInterval = 1
    public var retryMax: TimeInterval = 30
    public var offlinePoll: TimeInterval = 15
    /// Up to this fraction is added to each backoff delay, at random, so phones and
    /// computers that lost the relay together do not all redial in the same instant.
    public var retryJitter: Double = 0.5
    /// A number in 0..<1 for the jitter; tests fix it.
    public var jitterSource: @Sendable () -> Double = { Double.random(in: 0..<1) }

    /// The wait before redial number `attempt` (0 is the first): 1s, 2s, 4s ... capped at
    /// `retryMax`, then 0 to `retryJitter` more.
    public func retryDelay(attempt: Int) -> TimeInterval {
        let base = min(retryMax, retryBase * pow(2, Double(min(attempt, 20))))
        return base * (1 + max(0, retryJitter) * min(max(jitterSource(), 0), 1))
    }
    /// The device key every HELLO is signed with (protocol 5). Without one the
    /// HELLO goes unsigned and the computer asks this phone to pair again.
    public var helloSigner: HelloSigner?
    /// For a computer of this phone's Nekko Cloud account with no pairing (decision 0128): makes the HELLO's `fleet`
    /// object for one handshake, or nil when the account is locked (then no HELLO is sent). `deviceId` is then
    /// `FleetLink.linkDeviceId(...)` and the HELLO never carries `pair`.
    public var accountHello: (@Sendable (FleetLink.Binding) -> JSONValue?)?

    public init(relayUrl: String, room: String, key: String, hostKey: String, keyBytes: Data, deviceId: String, deviceName: String,
                pairCode: String? = nil, platform: String = "ios") {
        self.relayUrl = relayUrl
        self.room = room
        self.key = key
        self.hostKey = hostKey
        self.keyBytes = keyBytes
        self.deviceId = deviceId
        self.deviceName = deviceName
        self.pairCode = pairCode
        self.platform = platform
    }

    /// Every address of the relay, the paired one first.
    public var routes: [String] { [relayUrl] + alternates }

    /// `<relay>/relay?role=client&room=…&key=…`, where `key` is `E2E.relayAuth`
    /// of the pairing secret, never the secret itself (decision 0036).
    public var dialURL: URL? { dialURL(for: relayUrl) }

    /// The same, for one of the relay's other addresses.
    public func dialURL(for relay: String) -> URL? {
        var base = relay
        while base.hasSuffix("/") { base.removeLast() }
        guard var c = URLComponents(string: base + "/relay") else { return nil }
        c.queryItems = [URLQueryItem(name: "role", value: "client"), URLQueryItem(name: "room", value: room),
                        URLQueryItem(name: "key", value: E2E.relayAuth(secret: key, room: room))]
        // URLComponents leaves `+` alone in queries; the relay reads it as a space.
        c.percentEncodedQuery = c.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return c.url
    }
}

/// Relay v2 client: the phone side of the computer's relay agent (`crates/nekko-remote/src/agent.rs`).
///
/// Connects as `role=client`, then completes the handshake (phone protocol 6,
/// decision 0041):
///
/// 1. The computer sends `{type:'challenge', challenge, eph, sig}` under the
///    room key when the relay announces the connection, and may send another
///    at any time on the same socket, which restarts the handshake. `sig` is
///    its host key's signature, checked against the key pinned from the
///    pairing link. Everyone ever paired held the room key, so a challenge
///    that fails is dropped without a word, never taken for a denial.
/// 2. The phone makes a P-256 key for this challenge alone, derives the session
///    key from the exchange (`Ephemeral`) and answers once with the plain JSON
///    `{eph, enc}`: its public half beside the HELLO `{type:'hello', deviceId,
///    name, platform, protocol: 6, challenge, helloKey, sig, pair?}` sealed
///    under the session key (the one-time pairing code only while enrolling).
/// 3. After the welcome every request is `{type:'req', id, seq, challenge,
///    channel, args, proof?, stepUp?}`: `seq` starts at 1 after each welcome and goes up
///    by one per request, and `challenge` is the nonce the welcomed HELLO
///    answered. The computer drops a request with a stale seq or the wrong
///    challenge and challenges the connection again, so a recorded frame
///    replayed by the relay is worthless.
///
/// A socket that gets no challenge that verifies within `challengeWait` is
/// treated as a failed route, so the pairing code never reaches anything that
/// can't prove it is the computer.
///
/// Replies come back as `{type:'res'}` and `{type:'event', channel, payload}`.
/// Every frame after the HELLO, both ways, is sealed under the session key;
/// under the room key only a challenge counts. Reconnects with backoff until closed. A port of Android's
/// `RelayClient.kt` with the same state machine (pair code never resent, only a
/// sealed denial is terminal, an offline computer is polled at a fixed pace).
///
/// A computer can have several addresses for its relay (TASKS.md IO-20): the
/// client dials the one `RouteSupervisor` picks, leaves it at once when it
/// fails, and while on a worse route probes the better one (`RouteProber`,
/// `/healthz`) and moves back at a quiet moment once the hysteresis allows.
public final class RelayClient: @unchecked Sendable {
    public let config: RelayConfig
    private let transport: WsTransport
    private let prober: RouteProber?
    private let presence: RoomPresenceProbe?
    private let now: @Sendable () -> Date
    private let lock = NSLock()
    private let queue = DispatchQueue(label: "nekko.relay")
    /// Serializes numbering and sending requests, so seqs reach the socket in order.
    private let sendLock = NSLock()

    // Guarded by `lock`.
    private var conn: WsConnection?
    private var pages = false
    public var sessionPages: Bool { locked { welcomed && pages } }
    private var welcomed = false
    private var stopped = true
    private var retry = 0
    private var retryGeneration = 0
    private var retryPending = false
    private var pairCode: String?
    private var nextId: Int64 = 1
    /// The handshake on the current socket: a HELLO went out (and its welcome may be awaited).
    private var helloSent = false
    /// The nonce the last HELLO answered. Requests carry it once welcomed.
    private var challenge: String?
    /// The key only this connection's two ends hold; nil until a challenge is answered.
    private var session: Data?
    /// The last request's seq since the welcome (the next request carries seq + 1).
    private var seq: Int64 = 0
    /// Bumped to cancel a pending wait for the challenge or the welcome.
    private var handshakeGeneration = 0
    private var pending: [Int64: CheckedContinuation<JSONValue, Error>] = [:]
    private var waiters: [Int: CheckedContinuation<Void, Never>] = [:]
    private var nextWaiter = 0
    private var _status = RelayStatus(.idle)
    private var routes: RouteSupervisor
    /// Routes the computer refused with `denied: route` since the last welcome.
    private var routesRefused: Set<String> = []
    /// One probe loop at a time; bumped to stop the running one.
    private var probeGeneration = 0
    private var probing = false
    /// The relay's last word is that the computer isn't connected to it (`agent-offline`,
    /// the room-presence answer), and it hasn't answered since. Redials and route moves
    /// then stay `offline` instead of `connecting`, and calls fail at once instead of
    /// waiting for a computer that isn't there. `agent-online` or a welcome clears it.
    private var relaySaidOffline = false

    /// Status changes, events and the welcome, delivered on a background queue in order.
    private let handlerLock = NSLock()
    private var _onStatus: (@Sendable (RelayStatus) -> Void)?
    private var _onEvent: (@Sendable (String, JSONValue) -> Void)?
    private var _onWelcome: (@Sendable (WelcomedDevice) -> Void)?
    private var _onControl: (@Sendable (RelayControl) -> Void)?

    public init(config: RelayConfig, transport: WsTransport, prober: RouteProber? = nil, presence: RoomPresenceProbe? = nil,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.config = config
        self.transport = transport
        self.prober = prober
        self.presence = presence
        self.now = now
        self.pairCode = config.pairCode
        routes = RouteSupervisor(routes: config.routes, rules: config.routeRules, now: now())
    }

    /// The address in use (or being dialed).
    public var route: String { locked { routes.url } }

    /// The phone moved to another network: start again from the best route
    /// for it (the LAN only on Wi-Fi), and dial a fresh socket now.
    public func networkChanged(_ path: NetworkPath) {
        // On the new network the relay is asked again: a phone that lost its signal
        // shouldn't keep saying the computer is offline on the old answer.
        locked {
            _ = routes.pathChanged(path, now: now())
            relaySaidOffline = false
        }
        reconnect()
    }

    /// Where the phone is, without having moved (the first network report, or
    /// before connecting): dial again only if that changes the route.
    public func setNetworkPath(_ path: NetworkPath) {
        let moved: Bool = locked {
            guard path != routes.path else { return false }
            return routes.pathChanged(path, now: now()) && !stopped
        }
        if moved { reconnect() }
    }

    public func setHandlers(onStatus: (@Sendable (RelayStatus) -> Void)? = nil,
                            onEvent: (@Sendable (String, JSONValue) -> Void)? = nil,
                            onWelcome: (@Sendable (WelcomedDevice) -> Void)? = nil) {
        handlerLock.lock()
        _onStatus = onStatus
        _onEvent = onEvent
        _onWelcome = onWelcome
        handlerLock.unlock()
    }

    /// Frames from the relay itself: whether it can push, and dismissals.
    public func setControlHandler(_ f: (@Sendable (RelayControl) -> Void)?) {
        handlerLock.lock()
        _onControl = f
        handlerLock.unlock()
    }

    public var status: RelayStatus { locked { _status } }
    public var state: RelayState { status.state }

    // MARK: - Lifecycle

    public func connect() {
        let start: Bool = locked {
            guard stopped else { return false }
            stopped = false
            retry = 0
            return true
        }
        if start { dial() }
    }

    public func close() {
        let c: WsConnection? = locked {
            stopped = true
            relaySaidOffline = false
            cancelRetryLocked()
            stopProbesLocked()
            resetHandshakeLocked()
            let c = conn
            conn = nil
            welcomed = false
            return c
        }
        c?.close(code: 1000, reason: "closed by app")
        failPending("disconnected")
        setStatus(RelayStatus(.idle))
    }

    /// Reconnect now instead of waiting out the backoff (app foregrounded).
    public func nudge() {
        let go: Bool = locked {
            if stopped || _status.state == .denied || _status.state == .online { return false }
            cancelRetryLocked()
            retry = 0
            return conn == nil
        }
        if go { dial() }
    }

    /// The phone moved to another network: the open socket, if any, is bound
    /// to the old one and would only be noticed dead at the next ping. Drop it
    /// and dial again now, even if it looks online.
    public func reconnect() {
        let result: (go: Bool, old: WsConnection?) = locked {
            if stopped || _status.state == .denied { return (false, nil) }
            cancelRetryLocked()
            retry = 0
            let c = conn
            conn = nil
            welcomed = false
            return (true, c)
        }
        guard result.go else { return }
        if let old = result.old {
            // conn is already nil, so this socket's late onClosed is ignored.
            old.close(code: 1000, reason: "network changed")
            failPending("connection lost")
        }
        dial()
    }

    // MARK: - Requests

    /// Call a host IPC channel. Waits (briefly) for the handshake if needed.
    /// `chat:send` replies only when the whole turn is over: pass hours.
    public func call(_ channel: String, _ args: [JSONValue] = [], timeout: TimeInterval? = nil) async throws -> JSONValue {
        try await call(channel, args, proof: nil, timeout: timeout)
    }

    /// `call`, with a signed Change proof beside the args (`ChangeProof`, IO-33).
    public func call(_ channel: String, _ args: [JSONValue], proof: JSONValue?, timeout: TimeInterval?) async throws -> JSONValue {
        try await call(channel, args, proof: proof, stepUp: nil, timeout: timeout)
    }

    /// `call`, with a Change proof and a step-up (`StepUpProof.json`, SK-6)
    /// beside the args, both inside the sealed frame.
    public func call(_ channel: String, _ args: [JSONValue], proof: JSONValue?, stepUp: JSONValue?,
                     timeout: TimeInterval?) async throws -> JSONValue {
        try await awaitReady()
        let id: Int64 = locked {
            let id = nextId
            nextId += 1
            return id
        }
        var fields: [String: JSONValue] = ["type": "req", "id": .int(id), "channel": .string(channel), "args": .array(args)]
        if let proof { fields["proof"] = proof }
        if let stepUp { fields["stepUp"] = stepUp }
        let limit = timeout ?? config.requestTimeout
        // Cancelling the caller (a screen's task ending, a re-read replaced) ends the wait
        // at once instead of at the reply or the timeout, which is hours for `chat:send`.
        // The request already sent still runs on the computer; only its answer is dropped.
        // `takePending` takes the lock and hands the continuation out once, so the handler,
        // the reply, the timeout and a closing socket can race safely.
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<JSONValue, Error>) in
                locked { pending[id] = cont }
                // Cancelled before the continuation was registered: the handler found nothing to end.
                if Task.isCancelled {
                    takePending(id)?.resume(throwing: CancellationError())
                    return
                }
                guard sendRequest(fields) else {
                    takePending(id)?.resume(throwing: RelayError("Could not reach your computer."))
                    return
                }
                queue.asyncAfter(deadline: .now() + limit) { [weak self] in
                    self?.takePending(id)?.resume(throwing: RelayError("\(channel): timed out"))
                }
            }
        } onCancel: {
            takePending(id)?.resume(throwing: CancellationError())
        }
    }

    /// Hand the relay this phone's push token (content-free "finished" pings).
    /// An unsealed control frame: the relay itself keeps the token.
    public func registerPush(token: String) async throws { try await registerPush(token: token, kinds: nil) }

    /// `kinds`: the pushes this phone wants (`PushKind` raw values); nil asks for all.
    /// The relay answers with `RelayControl.pushRegistered`.
    public func registerPush(token: String, kinds: [String]?) async throws {
        try await registerPush(token: token, kinds: kinds, badgeRooms: nil)
    }

    public func registerPush(token: String, kinds: [String]?, badgeRooms: [String]?) async throws {
        try await awaitReady()
        var frame: JSONValue = ["type": "register-push", "token": .string(token), "platform": .string(config.platform),
                                "deviceId": .string(config.deviceId)]
        if let app = config.app, case .object(var o) = frame { o["app"] = .string(app); frame = .object(o) }
        if let kinds, case .object(var o) = frame { o["kinds"] = .array(kinds.map { .string($0) }); frame = .object(o) }
        if let badgeRooms, case .object(var o) = frame {
            o["badgeRooms"] = .array(badgeRooms.map(JSONValue.string)); frame = .object(o)
        }
        guard let c = locked({ conn }), c.send(frame.serialized()) else { throw RelayError("Could not reach your computer.") }
    }

    /// Hand the relay the Live Activity card's ActivityKit push tokens (`token`
    /// for the card that is up, `startToken` to start one) and its level, so the
    /// computer's `card` frames reach it while iOS has suspended the app. The
    /// relay blanks the card's text for the level; `.none` drops the registration.
    /// The computer's id and name are the card's attributes when the relay starts one.
    public func registerCard(token: String?, startToken: String?, level: LiveLevel, computerId: String, computerName: String) async throws {
        try await awaitReady()
        var o: [String: JSONValue] = ["type": "register-card", "deviceId": .string(config.deviceId), "level": .string(level.rawValue),
                                      "computerId": .string(computerId), "computerName": .string(computerName)]
        if let token { o["token"] = .string(token) }
        if let startToken { o["startToken"] = .string(startToken) }
        if let app = config.app { o["app"] = .string(app) }
        guard let c = locked({ conn }), c.send(JSONValue.object(o).serialized()) else { throw RelayError("Could not reach your computer.") }
    }

    private func awaitReady() async throws {
        if isReady { return }
        let (denied, isStopped) = locked { (_status.state == .denied, stopped) }
        if denied { throw RelayError("This phone is no longer paired.") }
        if isStopped { throw RelayError("Not connected.") }
        let settled = await waitForSettledStatus(timeout: config.handshakeTimeout)
        try Task.checkCancellation()
        if isReady { return }
        let s = state
        if !settled { throw RelayError(s == .offline ? "Your computer is offline." : "Could not reach your computer.") }
        if s == .offline { throw RelayError("Your computer is offline.") }
        throw RelayError(s == .denied ? "This phone is no longer paired." : "Not connected.")
    }

    /// Resolves true when the state becomes online, denied or idle, or the relay says the
    /// computer is offline (no wait for one that isn't there); false on timeout.
    /// A cancelled caller stops waiting at once (the handler resumes its waiter).
    private func waitForSettledStatus(timeout: TimeInterval) async -> Bool {
        let id: Int = locked {
            let id = nextWaiter
            nextWaiter += 1
            return id
        }
        await withTaskCancellationHandler {
            await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
                let waiting: Bool = locked {
                    if settledLocked { return false }
                    waiters[id] = cont
                    return true
                }
                guard waiting else { cont.resume(); return }
                if Task.isCancelled {
                    takeWaiter(id)?.resume()
                    return
                }
                queue.asyncAfter(deadline: .now() + timeout) { [weak self] in
                    self?.takeWaiter(id)?.resume()
                }
            }
        } onCancel: {
            takeWaiter(id)?.resume()
        }
        return locked { settledLocked }
    }

    /// Nothing left to wait for: online, refused, closed, or offline in the relay's own word.
    private var settledLocked: Bool {
        [.online, .denied, .idle].contains(_status.state) || (_status.state == .offline && relaySaidOffline)
    }

    private func takeWaiter(_ id: Int) -> CheckedContinuation<Void, Never>? {
        locked { waiters.removeValue(forKey: id) }
    }

    private var isReady: Bool { locked { welcomed && conn != nil } }

    // MARK: - Socket

    private func dial(detail: String? = nil) {
        let plan: (route: String, early: Bool)? = locked {
            if stopped { return nil }
            welcomed = false
            resetHandshakeLocked()
            stopProbesLocked()
            let route = routes.routeToDial(now: now())
            return (route, routes.fallbackExists)
        }
        guard let plan else { return }
        setStatus(RelayStatus(.connecting, detail: detail, route: plan.route))
        guard let url = config.dialURL(for: plan.route) else {
            routeFailed("bad relay address")
            return
        }
        let box = ConnBox()
        let handlers = WsHandlers(
            onOpen: { [weak self] in
                guard let self, let c = box.conn, self.isCurrent(c) else { return }
                box.markOpen()
                self.awaitChallenge(c)
            },
            onMessage: { [weak self] text in
                guard let self, let c = box.conn, self.isCurrent(c) else { return }
                self.onRaw(text)
            },
            onClosed: { [weak self] code, reason in
                guard let self, let c = box.conn else { return }
                self.onSocketClosed(c, code: code, reason: reason)
            })
        let c: WsConnection
        do {
            c = try transport.open(url: url, handlers: handlers)
        } catch {
            routeFailed(error.localizedDescription)
            return
        }
        box.set(c)
        let keep: Bool = locked {
            if stopped { return false }
            conn = c
            return true
        }
        // Published before it dials, so every callback finds it current.
        guard keep else { return }
        c.start()
        if plan.early { askRelayPresence(c, box) }
        // A LAN address on another Wi-Fi doesn't refuse, it hangs: with a
        // fallback behind it, give it a few seconds, not the transport's 20.
        if plan.early {
            queue.asyncAfter(deadline: .now() + config.routeRules.openTimeout) { [weak self] in
                guard let self, !box.isOpen else { return }
                let mine: Bool = self.locked {
                    guard self.conn === c else { return false }
                    self.conn = nil
                    return true
                }
                guard mine else { return }
                c.close(code: 1000, reason: "route timed out")
                self.routeFailed("\(Pairing.relayHost(plan.route)) didn’t answer")
            }
        }
    }

    /// While dialing a direct address (LAN, tailnet) with the hosted relay behind it, ask that
    /// relay whether the computer is there. Offline: say so now, and if the direct socket hasn't
    /// opened, leave it for the relay, which announces the computer the moment it comes back.
    /// A direct socket that opened stays: the computer may be reachable here and not online.
    private func askRelayPresence(_ c: WsConnection, _ box: ConnBox) {
        guard let presence else { return }
        let target: String? = locked {
            guard RelayRoute.of(routes.url) != .internet, let i = routes.relayFallback else { return nil }
            return routes.routes[i]
        }
        guard let target else { return }
        let room = config.room
        let auth = E2E.relayAuth(secret: config.key, room: room)
        let timeout = config.routeRules.openTimeout
        Task { [weak self] in
            let answer = await presence.online(target, room: room, auth: auth, timeout: timeout)
            guard let self, let answer else { return }
            // nil: nothing to do; .some(nil): say offline; .some(socket): leave it for the relay.
            let act: WsConnection?? = self.locked {
                guard self.conn === c, !self.stopped, !self.welcomed else { return nil }
                self.relaySaidOffline = !answer
                guard !answer else { return nil }
                guard !box.isOpen, self.routes.fallBackToRelay(now: self.now()) else { return .some(nil) }
                self.conn = nil
                self.resetHandshakeLocked()
                return .some(c)
            }
            guard let act else { return }
            if let left = act {
                // conn is already nil, so this socket's late onClosed is ignored.
                left.close(code: 1000, reason: "computer offline")
                self.dial()
            } else {
                self.setStatus(RelayStatus(.offline))
            }
        }
    }

    /// The route in use didn't open or dropped: with another, move to it (at
    /// once when it isn't cooling down); else back off as before.
    private func routeFailed(_ detail: String?) {
        let next: (changed: Bool, ready: Bool) = locked {
            if stopped { return (false, false) }
            return routes.failed(now: now())
        }
        if next.changed && next.ready {
            locked { cancelRetryLocked() }
            dial(detail: detail)
        } else {
            scheduleRetry(detail)
        }
    }

    private func isCurrent(_ c: WsConnection) -> Bool { locked { conn === c } }

    private func onSocketClosed(_ c: WsConnection, code: Int, reason: String) {
        let wasWelcomed: Bool? = locked {
            guard conn === c else { return nil }
            let was = welcomed
            conn = nil
            welcomed = false
            return was
        }
        guard let wasWelcomed else { return }
        failPending("connection lost")
        if locked({ stopped }) || state == .denied { return }
        let r = reason.lowercased()
        // A close isn't sealed, and anyone with the room credential can take the
        // agent's role and send one, so none is terminal: a computer that really
        // removed this phone says so, sealed, on the redial.
        let believed = isBelieved(route, welcomed: wasWelcomed)
        if believed && code == 1008 && r.contains("bad pairing key") {
            setStatus(RelayStatus(.offline, detail: RelayStatus.badPairingKey, route: route))
            scheduleRetry(RelayStatus.badPairingKey, offline: true)
        } else if believed && code == 1008 && r.contains("agent offline") {
            // The relay answered on this route: the computer is away, not the path.
            locked { relaySaidOffline = true }
            setStatus(RelayStatus(.offline, route: route))
            scheduleRetry(nil, offline: true)
        } else {
            routeFailed(reason.trimmingCharacters(in: .whitespaces).isEmpty ? "closed (\(code))" : reason)
        }
    }

    /// Whether an unsealed frame or close can be taken at its word. On a plain LAN
    /// address, before the computer has answered, anyone can send one: it fails the route.
    private func isBelieved(_ url: String, welcomed: Bool) -> Bool {
        welcomed || url.hasPrefix("wss://") || RelayRoute.of(url) != .lan
    }

    // MARK: - Handshake

    /// Forget the current socket's handshake (a new socket, closed, or the computer left).
    private func resetHandshakeLocked() {
        helloSent = false
        challenge = nil
        session = nil
        seq = 0
        handshakeGeneration += 1
    }

    /// The socket opened, or the computer (re)joined: wait for its challenge.
    /// None that verifies within `challengeWait`: the socket is dropped and
    /// dialed again, so the relay announces a fresh connection to the computer.
    private func awaitChallenge(_ c: WsConnection) {
        let gen: Int? = locked {
            // Receive and delegate callbacks can race: a verified challenge (or
            // even its welcome) may beat onOpen. Never replace that handshake's
            // welcome deadline with a fresh, shorter challenge deadline.
            guard conn === c, !stopped, !helloSent, !welcomed else { return nil }
            handshakeGeneration += 1
            return handshakeGeneration
        }
        guard let gen else { return }
        giveUp(on: c, gen: gen, after: config.challengeWait, reason: "no challenge", what: "sent no handshake")
    }

    /// After `delay`, unless the handshake has moved on or the socket is gone: drop it and fail the route.
    private func giveUp(on c: WsConnection, gen: Int, after delay: TimeInterval, reason: String, what: String) {
        queue.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self else { return }
            let drop: Bool = self.locked {
                guard self.handshakeGeneration == gen, self.conn === c, !self.stopped else { return false }
                self.conn = nil
                self.resetHandshakeLocked()
                return true
            }
            if drop { self.abandon(c, reason: reason, what: what) }
        }
    }

    /// Leave a socket `conn` no longer holds, so its late onClosed is ignored.
    private func abandon(_ c: WsConnection, reason: String, what: String) {
        c.close(code: 1000, reason: reason)
        failPending("connection lost")
        routeFailed("\(Pairing.relayHost(route)) \(what)")
    }

    /// A challenge under the room key, which proves nothing: only the pinned
    /// key's signature does. Answered with this phone's half of a new exchange,
    /// and a replayed challenge can't park the phone: with no welcome in
    /// `handshakeTimeout` the socket is dropped. While online it means the computer reset the handshake (it refused a
    /// stale HELLO or request): not welcomed until it welcomes again, and calls
    /// in flight stay pending, since their replies may still arrive.
    private func onChallenge(_ frame: JSONValue) {
        guard let nonce = frame.str("challenge"), !nonce.isEmpty, let hostEph = frame.str("eph"), let sig = frame.str("sig"),
              HostKey.verifies(config.hostKey, room: config.room, challenge: nonce, eph: hostEph, sig: sig) else { return }
        let ours = Ephemeral()
        let clientEph = ours.publicKey
        let info = HostKey.sessionInfo(room: config.room, challenge: nonce, hostEph: hostEph, clientEph: clientEph)
        guard let key = ours.sessionKey(theirs: hostEph, info: info) else { return }
        let armed: (wasOnline: Bool, c: WsConnection, gen: Int)? = locked {
            guard !stopped, let c = conn else { return nil }
            let was = welcomed
            handshakeGeneration += 1
            welcomed = false
            seq = 0
            helloSent = true
            challenge = nonce
            session = key
            return (was, c, handshakeGeneration)
        }
        guard let armed else { return }
        if armed.wasOnline { setStatus(RelayStatus(.connecting)) }
        giveUp(on: armed.c, gen: armed.gen, after: config.handshakeTimeout, reason: "no welcome", what: "didn’t finish the handshake")
        hello(challenge: nonce, hostEph: hostEph, clientEph: clientEph, key: key)
    }

    /// The HELLO, sealed under the session key beside this phone's half of the exchange.
    private func hello(challenge nonce: String, hostEph: String, clientEph: String, key: Data) {
        var o: [String: JSONValue] = ["type": "hello", "deviceId": .string(config.deviceId), "name": .string(config.deviceName),
                                      "platform": .string(config.platform), "protocol": .int(Int64(PhoneProtocol.version)),
                                      "challenge": .string(nonce)]
        // Signed with the device key, for this room and this exchange only (decision 0036).
        if let signer = config.helloSigner,
           let proof = try? HelloKey.proof(signer, deviceId: config.deviceId, room: config.room, challenge: nonce, hostEph: hostEph, clientEph: clientEph) {
            o["helloKey"] = .string(proof.key)
            o["sig"] = .string(proof.sig)
        }
        if let make = config.accountHello {
            // The proof binds this exchange and the HELLO key; without a key, or while locked, say nothing.
            guard case .string(let helloKey)? = o["helloKey"] else { return }
            let binding = FleetLink.Binding(room: config.room, challenge: nonce, hostEph: hostEph, clientEph: clientEph, helloKey: helloKey)
            guard let fleet = make(binding) else { return }
            o["fleet"] = fleet
        } else if let code = locked({ pairCode }) {
            o["pair"] = .string(code)
        }
        guard let c = locked({ conn }), let sealed = try? E2E.seal(key: key, value: .object(o)) else { return }
        c.send(JSONValue.object(["eph": .string(clientEph), "enc": .string(sealed)]).serialized())
    }

    /// Number a request and send it, under `sendLock` so seqs leave in order.
    /// False when not welcomed (the handshake restarted) or the socket is gone.
    private func sendRequest(_ fields: [String: JSONValue]) -> Bool {
        sendLock.lock()
        defer { sendLock.unlock() }
        let next: (c: WsConnection, seq: Int64, challenge: String, key: Data)? = locked {
            guard let c = conn, welcomed, let challenge, let session else { return nil }
            seq += 1
            return (c, seq, challenge, session)
        }
        guard let next else { return false }
        var f = fields
        f["seq"] = .int(next.seq)
        f["challenge"] = .string(next.challenge)
        guard let sealed = try? E2E.seal(key: next.key, value: .object(f)) else { return false }
        return next.c.send(JSONValue.object(["enc": .string(sealed)]).serialized())
    }

    private func onRaw(_ raw: String) {
        guard let env = try? JSONValue.parse(raw), env.object != nil else { return }
        if let enc = env.str("enc") {
            if let key = locked({ session }), let frame = try? E2E.open(key: key, blob: enc), frame.object != nil {
                onFrame(frame)
                return
            }
            // Under the room key only a challenge counts: anyone ever paired could
            // have sealed this. Wrong key or tampered: dropped, as the agent does.
            guard let frame = try? E2E.open(key: config.keyBytes, blob: enc), frame.str("type") == "challenge" else { return }
            onChallenge(frame)
            return
        }
        switch env.str("type") {
        case "agent-offline":
            let url = route
            let stranger: WsConnection? = locked {
                let c = isBelieved(url, welcomed: welcomed) ? nil : conn
                if c != nil { conn = nil }
                welcomed = false
                resetHandshakeLocked()
                return c
            }
            if let stranger {
                abandon(stranger, reason: "agent offline", what: "sent no handshake")
            } else {
                locked { relaySaidOffline = true }
                setStatus(RelayStatus(.offline))
            }
        case "agent-online":
            // The computer (re)joined after us: repeat the handshake, unless its
            // challenge already came and was answered. Where a stranger could
            // say this, it would only put off the end of the wait.
            let url = route
            let c: WsConnection? = locked {
                guard !welcomed, !helloSent, isBelieved(url, welcomed: welcomed) else { return nil }
                relaySaidOffline = false
                return conn
            }
            if let c {
                setStatus(RelayStatus(.connecting))
                awaitChallenge(c)
            }
        default:
            if let control = RelayControl.parse(env) { emit { $0._onControl?(control) } }
        }
    }

    private func onFrame(_ frame: JSONValue) {
        switch frame.str("type") {
        case "welcome":
            locked {
                pages = frame["features"]?.array?.contains(.string(Channels.sessionPage)) == true
                welcomed = true
                relaySaidOffline = false
                routesRefused = []
                handshakeGeneration += 1
                retry = 0
                seq = 0 // the first request after each welcome is seq 1
                pairCode = nil // enrollment done; never resend the code
            }
            let d = frame["device"]
            setStatus(RelayStatus(.online))
            startProbes()
            let device = WelcomedDevice(id: d?.str("id") ?? config.deviceId, name: d?.str("name") ?? config.deviceName,
                                        platform: d?.str("platform") ?? config.platform,
                                        protocolVersion: PhoneProtocol.of(welcome: frame))
            emit { $0._onWelcome?(device) }
        case "denied":
            deny(DenyReason.parse(frame.str("reason")))
        case "res":
            guard let id = frame.long("id"), let p = takePending(id) else { return }
            if let err = frame["error"], !err.isNull {
                p.resume(throwing: RelayError(err.string ?? err.serialized(), fromComputer: true))
            } else {
                p.resume(returning: frame["result"] ?? .null)
            }
        case "event":
            guard let ch = frame.str("channel") else { return }
            let payload = frame["payload"] ?? .null
            emit { $0._onEvent?(ch, payload) }
        default:
            break
        }
    }

    private func deny(_ reason: DenyReason) {
        // The computer won't take this device on this route: that is a failed route, not the end.
        // With another saved route to try, move to it; else the denial stands.
        if reason == .route {
            let next: (changed: Bool, ready: Bool) = locked {
                if stopped { return (false, false) }
                routesRefused.insert(routes.url)
                // Every saved route has now said no: nothing is left to try.
                if routes.routes.allSatisfy(routesRefused.contains) { return (false, false) }
                return routes.failed(now: now())
            }
            if next.changed {
                if next.ready {
                    moveRoute(detail: "Refused on this route")
                } else {
                    let old: WsConnection? = locked {
                        cancelRetryLocked()
                        welcomed = false
                        let c = conn
                        conn = nil
                        return c
                    }
                    old?.close(code: 1000, reason: "route refused")
                    failPending("connection lost")
                    scheduleRetry("Refused on this route")
                }
                return
            }
        }
        let c: WsConnection? = locked {
            welcomed = false
            stopped = true
            cancelRetryLocked()
            resetHandshakeLocked()
            let c = conn
            conn = nil
            return c
        }
        failPending("This phone is no longer paired.")
        c?.close(code: 1000, reason: "denied")
        setStatus(RelayStatus(.denied, detail: reason.rawValue, denied: reason))
    }

    private func scheduleRetry(_ detail: String?, offline: Bool = false) {
        let plan: (gen: Int, delay: TimeInterval)? = locked {
            if stopped { return nil }
            // 1s, 2s, 4s … capped, plus jitter; an offline computer is polled at a fixed pace.
            let delay = offline ? config.offlinePoll : config.retryDelay(attempt: retry)
            if !offline { retry += 1 }
            retryGeneration += 1
            retryPending = true
            return (retryGeneration, delay)
        }
        guard let plan else { return }
        if !offline { setStatus(RelayStatus(.connecting, detail: detail)) }
        queue.asyncAfter(deadline: .now() + plan.delay) { [weak self] in
            guard let self else { return }
            let go: Bool = self.locked {
                guard self.retryPending, self.retryGeneration == plan.gen else { return false }
                self.retryPending = false
                return true
            }
            // The redial keeps saying why the last one failed, or the banner
            // drops to a bare "Connecting…" between attempts.
            if go { self.dial(detail: detail) }
        }
    }

    private func cancelRetryLocked() {
        retryGeneration += 1
        retryPending = false
    }

    private func takePending(_ id: Int64) -> CheckedContinuation<JSONValue, Error>? {
        locked { pending.removeValue(forKey: id) }
    }

    private func failPending(_ message: String) {
        let all: [CheckedContinuation<JSONValue, Error>] = locked {
            let all = Array(pending.values)
            pending.removeAll()
            return all
        }
        all.forEach { $0.resume(throwing: RelayError(message)) }
    }

    private func setStatus(_ status: RelayStatus) {
        let (s, woken): (RelayStatus, [CheckedContinuation<Void, Never>]) = locked {
            // Every status but idle names the route it is about.
            // A redial or route move while the relay says the computer is away stays offline:
            // the computer hasn't come back, so neither "connecting" nor a fresh wait is true.
            // Why a dial failed is no news then either.
            let held = status.state == .connecting && relaySaidOffline
            let shown = held ? RelayState.offline : status.state
            let s = RelayStatus(shown, detail: held ? nil : status.detail, denied: status.denied,
                                route: status.route == nil && shown != .idle ? routes.url : status.route)
            _status = s
            guard settledLocked else { return (s, []) }
            let w = Array(waiters.values)
            waiters.removeAll()
            return (s, w)
        }
        woken.forEach { $0.resume() }
        emit { $0._onStatus?(s) }
    }

    // MARK: - Routes

    /// While online on a worse route, probe the better one every
    /// `probeInterval`; move back once the supervisor's hysteresis allows and
    /// no request is in flight (a running turn is never cut to change route).
    private func startProbes() {
        guard prober != nil else { return }
        let gen: Int? = locked {
            guard !probing, !stopped, !routes.onBest else { return nil }
            probing = true
            probeGeneration += 1
            return probeGeneration
        }
        if let gen { scheduleProbe(gen) }
    }

    private func stopProbesLocked() {
        probeGeneration += 1
        probing = false
    }

    private func scheduleProbe(_ gen: Int) {
        queue.asyncAfter(deadline: .now() + config.routeRules.probeInterval) { [weak self] in
            guard let self, let prober = self.prober else { return }
            let step: (go: Bool, target: (Int, String)?) = self.locked {
                guard self.probeGeneration == gen, !self.stopped, self.welcomed, !self.routes.onBest else {
                    if self.probeGeneration == gen { self.probing = false }
                    return (false, nil)
                }
                // The better route may still be cooling down: wait it out.
                guard let t = self.routes.probeTarget(now: self.now()) else { return (true, nil) }
                return (true, (t, self.routes.routes[t]))
            }
            guard step.go else { return }
            guard let target = step.target else { return self.scheduleProbe(gen) }
            let timeout = min(3, max(0.5, self.config.routeRules.probeInterval))
            Task {
                let ok = await prober.reachable(target.1, timeout: timeout)
                let move: Bool = self.locked {
                    guard self.probeGeneration == gen, !self.stopped else { return false }
                    self.routes.probed(target.0, ok: ok, now: self.now())
                    guard self.welcomed, self.pending.isEmpty, self.routes.shouldMoveBack(now: self.now()) else { return false }
                    self.routes.moveBack(now: self.now())
                    return true
                }
                if move {
                    self.moveRoute(detail: "Moving to \(Pairing.relayHost(target.1))")
                } else if self.locked({ self.probeGeneration == gen && !self.stopped }) {
                    self.scheduleProbe(gen)
                }
            }
        }
    }

    /// The supervisor chose another route: drop this socket and dial it.
    private func moveRoute(detail: String) {
        let old: WsConnection? = locked {
            cancelRetryLocked()
            retry = 0
            let c = conn
            conn = nil
            welcomed = false
            return c
        }
        // conn is already nil, so this socket's late onClosed is ignored.
        old?.close(code: 1000, reason: "route changed")
        failPending("connection lost")
        dial(detail: detail)
    }

    /// Deliver to handlers in order, off the caller's stack and outside the state lock.
    private func emit(_ body: @escaping @Sendable (RelayClient) -> Void) {
        queue.async { [weak self] in
            guard let self else { return }
            self.handlerLock.lock()
            defer { self.handlerLock.unlock() }
            body(self)
        }
    }

    @discardableResult
    private func locked<T>(_ body: () throws -> T) rethrows -> T {
        lock.lock()
        defer { lock.unlock() }
        return try body()
    }
}

/// Lets a socket's callbacks find their own connection.
private final class ConnBox: @unchecked Sendable {
    private let lock = NSLock()
    private var _conn: WsConnection?
    private var _open = false
    var conn: WsConnection? {
        lock.lock()
        defer { lock.unlock() }
        return _conn
    }

    var isOpen: Bool {
        lock.lock()
        defer { lock.unlock() }
        return _open
    }

    func markOpen() {
        lock.lock()
        _open = true
        lock.unlock()
    }

    func set(_ c: WsConnection) {
        lock.lock()
        _conn = c
        lock.unlock()
    }
}
