import Foundation

/// Only the departure time survives termination. A qualified return waits in
/// memory for navigation to be ready; explicit navigation takes precedence.
struct BackgroundReturn {
    private let defaults: UserDefaults
    private let key = "backgroundReturn.departedAt"
    private(set) var pending = false

    init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    mutating func depart(at now: Date = Date()) {
        pending = false
        if defaults.object(forKey: key) == nil { defaults.set(now, forKey: key) }
    }

    mutating func activate(at now: Date = Date()) {
        guard let departure = defaults.object(forKey: key) as? Date else { return }
        defaults.removeObject(forKey: key)
        pending = now.timeIntervalSince(departure) >= 10 * 60
    }

    mutating func cancel() {
        defaults.removeObject(forKey: key)
        pending = false
    }

    mutating func take() -> Bool {
        defer { pending = false }
        return pending
    }
}
