import Foundation
import XCTest
@testable import NekkoKit
@testable import NekkoProtocol

/// The computer's plugins on the phone: read on connect, followed on `plugins:changed`,
/// switched with a signed call (decision 0179).
@MainActor
final class PluginsModelTests: XCTestCase {
    var plugins: JSONValue = []
    var themes: JSONValue = []

    func makeOnline() async throws -> (ComputersStore, SigningConnection) {
        var conns: [SigningConnection] = []
        let s = ComputersStore(store: MemoryStore(), makeConnection: { cfg in
            let c = SigningConnection(config: cfg)
            c.replies = [
                Channels.settingsGet: { _ in [:] },
                Channels.pluginsList: { _ in self.plugins },
                Channels.pluginsContributions: { _ in self.themes },
                Channels.pluginsSetEnabled: { args in
                    ["id": args[0], "name": "Dusk", "version": "1", "level": "style", "enabled": args[1]]
                },
            ]
            conns.append(c)
            return c
        }, deviceName: { "iPhone" }, deriveKey: { _, _ in Data(repeating: 1, count: 32) })
        s.load()
        try await s.pair(PairingLink(relayUrl: "wss://r", room: "a1b2c3d4e5f60718", key: "00112233445566778899aabbccddeeff", hostKey: testHostKey))
        s.changeSigner = SoftwareChangeSigner()
        conns[0].online()
        await settle()
        return (s, conns[0])
    }

    func settle() async {
        for _ in 0..<30 { await Task.yield() }
        try? await Task.sleep(nanoseconds: 80_000_000)
        for _ in 0..<30 { await Task.yield() }
    }

    func testReadsPluginsAndThemesOnConnectAndFollowsChanges() async throws {
        plugins = [["id": "nekko.dusk", "name": "Dusk", "level": "style", "enabled": true]]
        themes = [["id": "nekko.dusk:dusk", "label": "Dusk", "mode": "dark", "accent": "#c084b5"]]
        var kept: [PluginTheme] = []
        let (s, c) = try await makeOnline()
        s.onPluginThemes = { kept = $0 }
        XCTAssertEqual(s.plugins.map(\.id), ["nekko.dusk"])
        XCTAssertTrue(s.pluginsLoaded)
        XCTAssertEqual(s.pluginThemes.map(\.id), ["nekko.dusk:dusk"])

        // The plugin is turned off at the computer: the list and the themes follow.
        plugins = [["id": "nekko.dusk", "name": "Dusk", "level": "style", "enabled": false]]
        themes = []
        c.emit(Events.pluginsChanged, ["id": "nekko.dusk"])
        await settle()
        XCTAssertEqual(s.plugins.first?.enabled, false)
        XCTAssertTrue(s.pluginThemes.isEmpty)
        XCTAssertTrue(kept.isEmpty, "the app is told, so a chosen theme falls back")
    }

    func testAnOlderComputerLeavesAnEmptyListWithTheReason() async throws {
        let (s, c) = try await makeOnline()
        c.replies[Channels.pluginsList] = { _ in throw RelayError("channel-denied", fromComputer: true) }
        await s.refreshPlugins()
        XCTAssertTrue(s.plugins.isEmpty)
        XCTAssertNotNil(s.pluginsError)
        XCTAssertTrue(s.pluginsLoaded)
    }

    func testSwitchingSendsASignedCall() async throws {
        plugins = [["id": "nekko.dusk", "name": "Dusk", "level": "style", "enabled": false]]
        let (s, c) = try await makeOnline()
        let result = try await s.setPluginEnabled("nekko.dusk", true)
        XCTAssertEqual(result?.enabled, true)
        XCTAssertEqual(c.signedTo(Channels.pluginsSetEnabled), [["nekko.dusk", true]])
    }
}
