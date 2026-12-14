import XCTest
@testable import NekkoProtocol

/// The computer's plugins as the phone reads them (decision 0179).
final class PluginsTests: XCTestCase {
    func testParsesTheListAndSkipsJunk() throws {
        let v = try JSONValue.parse(#"""
        [{"id":"nekko.dusk","name":"Dusk","version":"1.0.0","level":"style","enabled":true,"showsLevel":false,"verified":true},
         {"id":"acme.board","name":"Board","version":"2.1.0","level":"mod","enabled":false,"showsLevel":true,"verified":false},
         {"id":"acme.shell","name":"Shell","version":"0.3.0","level":"full","enabled":true,"showsLevel":true,"verified":false},
         {"id":"bad.one","name":"Bad","version":"1","level":"full","enabled":false,"blocked":{"reason":"Steals tokens"}},
         {"id":"odd.level","name":"Odd","level":"root","enabled":false},
         {"name":"No id"}, 7]
        """#)
        let list = PhonePlugin.list(v)
        XCTAssertEqual(list.map(\.id), ["nekko.dusk", "acme.board", "acme.shell", "bad.one", "odd.level"])
        XCTAssertEqual(list[0].level, .style)
        XCTAssertFalse(list[0].showsLevel)
        XCTAssertTrue(list[0].verified)
        XCTAssertNil(list[0].blockedReason)
        XCTAssertEqual(list[3].blockedReason, "Steals tokens")
        XCTAssertEqual(list[4].level, .full, "an unknown level reads as the strongest")
        XCTAssertTrue(PhonePlugin.list(nil).isEmpty)
        XCTAssertTrue(PhonePlugin.list(["id": "x"]).isEmpty)
    }

    func testWhichSwitchEachStateGets() {
        func p(_ level: PhonePlugin.Level, on: Bool, blocked: String? = nil) -> PhonePlugin {
            PhonePlugin(id: "a.b", name: "A", level: level, enabled: on, blockedReason: blocked)
        }
        XCTAssertEqual(p(.style, on: false).control, .toggle)
        XCTAssertEqual(p(.mod, on: true).control, .toggle)
        XCTAssertEqual(p(.full, on: true).control, .offOnly)
        XCTAssertEqual(p(.full, on: false).control, .atComputer)
        XCTAssertEqual(p(.style, on: true, blocked: "why").control, .blocked)
        XCTAssertEqual(p(.full, on: true, blocked: "").control, .blocked)
    }

    func testParsesThemesAndDropsBadOnes() throws {
        let v = try JSONValue.parse(#"""
        [{"id":"nekko.dusk:dusk","plugin":"nekko.dusk","pluginName":"Dusk","label":"Dusk","mode":"dark","accent":"#c084b5","accent2":"#99aabb",
          "swatch":["#000000"],"paper":"#0b0c14","ink":"#eaeaf4"},
         {"id":"nekko.dusk:day","plugin":"nekko.dusk","pluginName":"Dusk","label":"Day","mode":"light","accent":"#5a2352"},
         {"id":"Bad:Id","label":"x","mode":"dark","accent":"#000000"},
         {"id":"a.b:c","label":"x","mode":"sepia","accent":"#000000"},
         {"id":"a.b:c","label":"x","mode":"dark","accent":"red"}]
        """#)
        let themes = PluginTheme.list(v)
        XCTAssertEqual(themes.map(\.id), ["nekko.dusk:dusk", "nekko.dusk:day"])
        XCTAssertEqual(themes[0].accent, 0xC084B5)
        XCTAssertEqual(themes[0].paper, 0x0B0C14)
        XCTAssertNil(themes[0].surface)
        XCTAssertEqual(themes[1].accent2, 0x5A2352, "a missing second accent follows the first")
        XCTAssertEqual(themes[0].pluginName, "Dusk")
        // The cache round-trips.
        XCTAssertEqual(PluginTheme.list(.array(themes.map { $0.json() })), themes)
    }

    func testAppearanceAcceptsPluginThemesAndStillRejectsJunk() {
        func preset(_ p: String) -> String? { Appearance.from(["themePreset": .string(p)]).preset }
        XCTAssertEqual(preset("nekko.dusk:dusk"), "nekko.dusk:dusk")
        XCTAssertEqual(preset("com.example.x:night-2.v1"), "com.example.x:night-2.v1")
        XCTAssertEqual(preset("nord"), "nord")
        for bad in ["nekko.dusk:", ":dusk", "Nekko.Dusk:dusk", "a:b:c", "x:<script>", "a..b:c", "a b:c", "NORD", "", "a.b:" + String(repeating: "x", count: 65)] {
            XCTAssertNil(preset(bad), bad)
        }
    }

    func testTheChannelsAreClassedLikeTheComputer() {
        XCTAssertTrue(Channels.change.contains(Channels.pluginsSetEnabled))
        XCTAssertFalse(Channels.change.contains(Channels.pluginsList))
        XCTAssertFalse(Channels.change.contains(Channels.pluginsContributions))
        for c in [Channels.pluginsList, Channels.pluginsContributions, Channels.pluginsSetEnabled] { XCTAssertTrue(Channels.all.contains(c), c) }
    }
}
