import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Whether a relay address answers right now, without joining the room: what
/// `RelayClient` asks of the better route before moving back to it.
public protocol RouteProber: Sendable {
    func reachable(_ relayUrl: String, timeout: TimeInterval) async -> Bool
}

/// Asks the relay's `/healthz` over HTTP(S) at the same address
/// (`ws://h:p` → `http://h:p/healthz`). Nothing about the room, the device or
/// the computer is sent. Same ATS rules as the socket.
public struct HealthProber: RouteProber {
    public init() {}

    public static func healthURL(_ relayUrl: String) -> URL? {
        var s = relayUrl.trimmingCharacters(in: .whitespaces)
        while s.hasSuffix("/") { s.removeLast() }
        let lower = s.lowercased()
        if lower.hasPrefix("wss://") { s = "https://" + s.dropFirst(6) } else if lower.hasPrefix("ws://") { s = "http://" + s.dropFirst(5) } else { return nil }
        return URL(string: s + "/healthz")
    }

    public func reachable(_ relayUrl: String, timeout: TimeInterval) async -> Bool {
        guard let url = Self.healthURL(relayUrl) else { return false }
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = timeout
        config.timeoutIntervalForResource = timeout
        config.httpCookieStorage = nil
        config.urlCache = nil
        #if canImport(Darwin)
        config.waitsForConnectivity = false
        #endif
        let session = URLSession(configuration: config)
        defer { session.finishTasksAndInvalidate() }
        var req = URLRequest(url: url)
        req.timeoutInterval = timeout
        return await withCheckedContinuation { (cont: CheckedContinuation<Bool, Never>) in
            session.dataTask(with: req) { _, response, error in
                cont.resume(returning: error == nil && (response as? HTTPURLResponse)?.statusCode == 200)
            }.resume()
        }
    }
}

/// Asks a hosted relay whether a room's computer is connected to it, while the
/// phone dials the computer's own addresses (`GET /room-presence`). An offline
/// answer lets the phone say so at once instead of after those dials time out.
public protocol RoomPresenceProbe: Sendable {
    /// True or false when the relay answered; nil when it didn't, or doesn't know the route.
    func online(_ relayUrl: String, room: String, auth: String, timeout: TimeInterval) async -> Bool?
}

/// `GET <relay>/room-presence?room=…` with the room credential (`E2E.relayAuth`
/// of the pairing secret, never the secret) in a header, so it stays out of
/// access logs. The relay answers one boolean. Same ATS rules as the socket.
public struct HTTPRoomPresence: RoomPresenceProbe {
    public init() {}

    public static func presenceURL(_ relayUrl: String, room: String) -> URL? {
        guard let health = HealthProber.healthURL(relayUrl),
              var c = URLComponents(url: health.deletingLastPathComponent().appendingPathComponent("room-presence"),
                                    resolvingAgainstBaseURL: false) else { return nil }
        c.queryItems = [URLQueryItem(name: "room", value: room)]
        c.percentEncodedQuery = c.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return c.url
    }

    /// The relay's answer: `{"online": true|false}` with a 200; anything else is no answer.
    public static func parse(status: Int, body: Data?) -> Bool? {
        guard status == 200, let body, let v = try? JSONValue.parse(String(decoding: body, as: UTF8.self)),
              case .bool(let online)? = v["online"] else { return nil }
        return online
    }

    public func online(_ relayUrl: String, room: String, auth: String, timeout: TimeInterval) async -> Bool? {
        guard let url = Self.presenceURL(relayUrl, room: room) else { return nil }
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = timeout
        config.timeoutIntervalForResource = timeout
        config.httpCookieStorage = nil
        config.urlCache = nil
        #if canImport(Darwin)
        config.waitsForConnectivity = false
        #endif
        let session = URLSession(configuration: config)
        defer { session.finishTasksAndInvalidate() }
        var req = URLRequest(url: url)
        req.timeoutInterval = timeout
        req.setValue(auth, forHTTPHeaderField: "x-nekko-room-key")
        return await withCheckedContinuation { (cont: CheckedContinuation<Bool?, Never>) in
            session.dataTask(with: req) { data, response, error in
                guard error == nil, let http = response as? HTTPURLResponse else { return cont.resume(returning: nil) }
                cont.resume(returning: Self.parse(status: http.statusCode, body: data))
            }.resume()
        }
    }
}
