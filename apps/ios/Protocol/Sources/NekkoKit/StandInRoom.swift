#if DEBUG
import Foundation
import NekkoProtocol

/// A live room in memory, for tests and the app's own UI fixture (#5721): it answers as `apps/nekko-agent-api/src/share-live.ts` does, and like it
/// holds only sealed frames. `wire` is everything that went through it. Android's `StandInRoom.kt`, message for message;
/// the client talks to it from the main actor only.
public final class StandInRoom: WsTransport, @unchecked Sendable {
    public init() {}

    private final class Seat: WsConnection, @unchecked Sendable {
        let id: String
        let grant: Grant
        var role: String
        let handlers: WsHandlers
        weak var room: StandInRoom?
        var here = false
        init(id: String, grant: Grant, handlers: WsHandlers, room: StandInRoom) {
            self.id = id
            self.grant = grant
            role = grant.role
            self.handlers = handlers
            self.room = room
        }
        func start() { room?.enter(self) }
        @discardableResult func send(_ text: String) -> Bool {
            if here { room?.heard(self, text) }
            return here
        }
        func close(code: Int, reason: String) { room?.drop(self, code) }
        func say(_ message: [String: JSONValue]) {
            guard here else { return }
            let text = JSONValue.object(message).serialized()
            room?.wire.append(text)
            handlers.onMessage(text)
        }
    }
    private struct Grant { let person: String, name: String, role: String, resume: LiveResume? }

    private var grants: [String: Grant] = [:]
    private var seats: [Seat] = []
    private var log: [(seq: Int64, from: String, data: String)] = []
    private var seq: Int64 = 0
    private var next = 0
    private var epoch = "epoch-1"
    /// Called with who said something and what kind of message it was.
    public var said: (String, String) -> Void = { _, _ in }
    var wire: [String] = []
    var revision: Int64 = 1
    /// Whether anyone can connect.
    public var up = true
    var here: [String] { seats.map(\.grant.name) }

    /// The answer to `POST /v1/s/:id/live`, for a stand-in Nekko Cloud.
    public func admit(_ person: String, _ name: String, role: String, _ body: JSONValue) -> JSONValue {
        let resume = body["resume"].flatMap { r in r.str("epoch").map { LiveResume(epoch: $0, seq: r.long("seq") ?? 0) } }
        let t = ticket(person, name, body.flag("view") ? "viewer" : role, resume)
        return ["ticket": .string(t.ticket), "url": .string(t.url), "protocol": .string(t.protocol)]
    }

    /// Lets someone in, as `POST /v1/s/:id/live` does.
    func ticket(_ person: String, _ name: String, _ role: String, _ resume: LiveResume? = nil) -> LiveTicket {
        next += 1
        grants["t\(next)"] = Grant(person: person, name: name, role: role, resume: resume)
        return LiveTicket(ticket: "t\(next)", url: "wss://room.invalid/v1/live", protocol: "nekko-live.v1")
    }

    public func open(url: URL, handlers: WsHandlers) throws -> WsConnection { throw RelayError("a room takes its ticket as a subprotocol") }
    public func open(url: URL, protocols: [String], handlers: WsHandlers) throws -> WsConnection {
        guard protocols.count == 2, protocols[0] == "nekko-live.v1", url.path == "/v1/live", url.query == nil,
              let g = grants.removeValue(forKey: String(protocols[1].dropFirst("ticket.".count))) else { throw RelayError("ticket") }
        next += 1
        return Seat(id: "c\(next)", grant: g, handlers: handlers, room: self)
    }

    private func enter(_ seat: Seat) {
        guard up else { return seat.handlers.onClosed(1006, "") }
        seat.here = true
        seats.append(seat)
        let resume = seat.grant.resume
        let resumed = resume?.epoch == epoch
        seat.say(who().merging(["t": "welcome", "me": .string(seat.id), "epoch": .string(epoch), "role": .string(seat.role), "revision": .int(revision),
                                "seq": .int(seq), "resumed": .bool(resumed)]) { $1 })
        for f in log where !resumed || f.seq > resume!.seq { seat.say(["t": "update", "seq": .int(f.seq), "from": .string(f.from), "data": .string(f.data)]) }
        seat.say(["t": "ready", "seq": .int(seq)])
        meet(but: seat)
    }

    private func who() -> [String: JSONValue] {
        ["keeper": seats.first { $0.role == "editor" }.map { .string($0.id) } ?? .null,
         "peers": .array(seats.map { .object(["id": .string($0.id), "person": .string($0.grant.person), "name": .string($0.grant.name), "role": .string($0.role)]) })]
    }
    private func meet(but: Seat? = nil) { for s in seats where s !== but { s.say(who().merging(["t": "peers"]) { $1 }) } }

    private func drop(_ s: Seat, _ code: Int) {
        guard s.here else { return }
        s.here = false
        seats.removeAll { $0 === s }
        s.handlers.onClosed(code, "")
        meet()
    }

    private func heard(_ s: Seat, _ raw: String) {
        wire.append(raw)
        guard let f = try? JSONValue.parse(raw), let t = f.str("t"), t != "pong" else { return }
        let id = f["id"] ?? .null
        func refuse(_ why: String) { s.say(["t": "refused", "error": .string(why), "id": id]) }
        said(s.grant.name, t)
        guard s.role == "editor" else { return refuse("view-only") }
        let data = JSONValue.string(f.str("data") ?? "")
        switch t {
        case "cursor": for o in seats where o !== s { o.say(["t": "cursor", "from": .string(s.id), "data": data]) }
        case "seed", "update":
            if t == "seed", !log.isEmpty { return refuse("seeded") }
            if t == "update", log.isEmpty { return refuse("not-seeded") }
            seq += 1
            log.append((seq, s.id, f.str("data")!))
            s.say(["t": "ack", "id": id, "seq": .int(seq)])
            for o in seats where o !== s { o.say(["t": "update", "seq": .int(seq), "from": .string(s.id), "data": data]) }
        case "snapshot":
            let upto = f.long("upto")!
            log.removeAll { $0.seq <= upto }
            log.insert((upto, s.id, f.str("data")!), at: 0)
            s.say(["t": "ack", "id": id, "seq": .int(seq)])
        default: break
        }
    }

    /// Someone's connection drops, or everyone's.
    public func cut(_ person: String? = nil, code: Int = 1006) { for s in seats where person == nil || s.grant.person == person { drop(s, code) } }
    public func role(_ person: String, _ role: String) {
        for s in seats where s.grant.person == person {
            s.role = role
            s.say(["t": "role", "role": .string(role)])
        }
        meet()
    }
    /// A new version was stored, `live` from this room.
    func saved(_ revision: Int64, live: Bool) {
        self.revision = revision
        for s in seats { s.say(["t": "saved", "revision": .int(revision), "live": .bool(live)]) }
    }
    func compact() { seats.first { $0.role == "editor" }?.say(["t": "compact"]) }
    /// Nekko Cloud restarts: the room is empty and has another name.
    func restart() {
        log = []
        seq = 0
        next += 1
        epoch = "epoch-\(next)"
        cut()
    }
}

/// Someone else in a stand-in room, writing with the app's own client.
@MainActor
public final class StandInGuest {
    private var live: LiveShare!
    public init(_ room: StandInRoom, _ name: String, role: String, share: String, key: String, text: String) throws {
        live = try LiveShare(share: share, key: key, text: text, base: text, transport: room, connect: { room.ticket(name, name, role, $0) }, on: { _ in })
        live.start()
    }
    public var text: String { live.text }
    /// Puts `words` after the first `after`, and the caret behind them.
    public func write(_ words: String, after: String) {
        guard let r = text.range(of: after) else { return }
        live.edit(text.replacingCharacters(in: r, with: after + words))
        point(after + words)
    }
    /// Selects the first `from`, or puts the caret behind it.
    public func point(_ to: String, select: Bool = false) {
        guard let r = text.range(of: to) else { return }
        let end = text[..<r.upperBound].utf16.count
        live.select(anchor: select ? text[..<r.lowerBound].utf16.count : end, head: end)
    }
}
#endif
