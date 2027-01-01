import Foundation
import XCTest
@testable import NekkoProtocol

final class ChatListLayoutTests: XCTestCase {
    func testSnapshotUsesCurrentActivityAndDoesNotDuplicateNeedsYou() throws {
        let list = try chats("""
        [{"id":"a","title":"One"},{"id":"b","title":"Two","lastReplyText":"Here is the answer"}]
        """)
        let activity: [String: Activity] = ["a": .running, "b": .needsYou]
        let project = ChatListSnapshot(list, activity: activity, groupBy: .project, query: "", texts: [:])
        XCTAssertEqual(project.filtered.map { $0.id }, ["a", "b"])
        XCTAssertEqual(project.needsYou.map { $0.id }, ["b"])
        XCTAssertEqual(project.activity["a"], .running)
        let status = ChatListSnapshot(list, activity: activity, groupBy: .status, query: "", texts: [:])
        XCTAssertTrue(status.needsYou.isEmpty)
        XCTAssertEqual(status.activity["b"], .needsYou)
        let search = ChatListSnapshot(list, activity: activity, groupBy: .project, query: "answer", texts: [:])
        XCTAssertTrue(search.needsYou.isEmpty)
        XCTAssertEqual(search.filtered.map { $0.id }, ["b"])
        XCTAssertTrue(try XCTUnwrap(search.snippets["b"]).contains("answer"))
        let next = ChatListSnapshot(list, activity: ["a": .needsYou], groupBy: .project, query: "", texts: [:])
        XCTAssertEqual(next.needsYou.map { $0.id }, ["a"])
        XCTAssertNil(next.activity["b"])
    }

    func testGroupDisclosureDefaultsAndSearch() {
        let project = ChatSection(key: "project", name: "Project", chats: [], activeCount: 0, archivedCount: 0)
        XCTAssertFalse(project.isOpen(opened: [], searching: false))
        XCTAssertTrue(project.isOpen(opened: ["project"], searching: false))
        XCTAssertTrue(project.isOpen(opened: [], searching: true))
        for key in [ChatGroup.general, "all"] {
            let section = ChatSection(key: key, name: key, chats: [], activeCount: 0, archivedCount: 0)
            XCTAssertTrue(section.isOpen(opened: [], searching: false))
        }
    }

    func testGroupHeaderActivityPrioritizesAttentionAndIgnoresArchived() throws {
        let list = try chats("""
        [{"id":"a","title":"A"}, {"id":"b","title":"B","activeWatchCount":2},
         {"id":"c","title":"C","archivedAt":100,"activeWatchCount":4},
         {"id":"d","title":"D","backgroundWatchCount":1}]
        """)
        let section = ChatSection(key: "project", name: "Project", chats: list, activeCount: 3, archivedCount: 1)
        XCTAssertEqual(section.headerActivity(["a": .running, "b": .needsYou]), .needsYou)
        XCTAssertEqual(section.headerActivity(["a": .running, "c": .needsYou]), .running)
        XCTAssertNil(section.headerActivity(["c": .running]))
        XCTAssertEqual(section.watchingCount, 3)
    }

    private let day: Int64 = 24 * 60 * 60 * 1000
    /// 2026-10-24 12:00 UTC.
    private let now: Int64 = 1_792_843_200_000
    private var utc: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return c
    }

    private func chats(_ json: String) throws -> [SessionSummary] {
        SessionSummary.visible(try JSONValue.parse(json))
    }

    private let folders = [WorkspaceFolder(id: "w1", name: "App"), WorkspaceFolder(id: "w2", name: "Empty")]

    private var projectView: ChatListView {
        var view = ChatListView.standard
        view.groupBy = .project
        view.showEmptyGroups = true
        return view
    }

    func testAChatWithOnlyABackgroundWatcherIsWatchingUntilItWorksAgain() throws {
        let chat = try XCTUnwrap(chats(#"[{"id":"w","exchangeCount":1,"activeWatchCount":0,"backgroundWatchCount":1}]"#).first)
        XCTAssertEqual(ChatSections.statusKey(nil, chat: chat), "status:watching")
        XCTAssertNotEqual(ChatSections.statusKey(.running, chat: chat), "status:watching")
    }

    func testDefaultGroupsMatchDesktopAndHideEmptyGroups() throws {
        XCTAssertEqual(ChatListView.standard.groupBy, .status)
        XCTAssertFalse(ChatListView.standard.showEmptyGroups)
        let list = try chats("""
        [{"id":"draft","exchangeCount":0},{"id":"build","activeRun":{},"phase":"building"},
         {"id":"verify","activeRun":{},"phase":"shipping"},{"id":"watch","activeWatchCount":1},
         {"id":"done","exchangeCount":1},{"id":"ask"}]
        """)
        let sections = ChatSections.make(list, folders: [], view: .standard, activity: ["ask": .needsYou], now: now)
        XCTAssertEqual(sections.map(\.name), ["Needs input", "Draft", "Building", "Verifying", "Watching", "Done"])
        XCTAssertTrue(ChatSections.make([], folders: folders, view: .standard, activity: [:], now: now).isEmpty)
        var always = ChatListView.standard
        always.showEmptyGroups = true
        XCTAssertEqual(ChatSections.make([], folders: [], view: always, activity: [:], now: now).count, 6)
        XCTAssertEqual(ChatListView.parse(always.encoded), always)
    }

    func testMergedPhaseGroupsKeepWatchingAndPRMetadata() throws {
        let list = try chats("""
        [{"id":"failed-build","phase":"building","exchangeCount":1,"activeWatchCount":1},
         {"id":"failed-verify","phase":"verifying","exchangeCount":1},
         {"id":"failed-ship","phase":"shipping","exchangeCount":1},
         {"id":"watch","exchangeCount":1,"activeWatchCount":1,"prUrls":["https://github.com/o/r/pull/7"]},
         {"id":"done","exchangeCount":1,"prUrls":["https://github.com/o/r/pull/8"]}]
        """)
        let activity: [String: Activity] = ["failed-build": .failed, "failed-verify": .failed, "failed-ship": .failed]
        let sections = ChatSections.make(list, folders: [], view: .standard, activity: activity, now: now)
        XCTAssertEqual(sections.map(\.key), ["status:building", "status:verifying", "status:watching", "status:done"])
        XCTAssertEqual(sections[0].chats.map(\.id), ["failed-build"], "A failed run keeps its phase, even with a watch")
        XCTAssertEqual(Set(sections[1].chats.map(\.id)), Set(["failed-verify", "failed-ship"]))
        XCTAssertEqual(sections[2].chats.first?.prUrls, ["https://github.com/o/r/pull/7"])
        XCTAssertEqual(sections[3].chats.first?.prUrls, ["https://github.com/o/r/pull/8"], "A PR URL alone must not imply Watching")
    }

    func testProjectViewSortsNewestFirstIgnoringAnOldDragOrder() throws {
        let list = try chats("""
        [{"id":"a","title":"A","updatedAt":5},
         {"id":"b","title":"B","updatedAt":9,"workspaceId":"w1","order":2},
         {"id":"c","title":"C","updatedAt":3,"workspaceId":"w1","order":1},
         {"id":"e","title":"E","updatedAt":8,"workspaceId":"w1","archivedAt":100}]
        """)
        let s = ChatSections.make(list, folders: folders, view: projectView, activity: [:], now: now, calendar: utc)
        XCTAssertEqual(s.map(\.name), ["General", "App", "Empty"])
        XCTAssertEqual(s[1].chats.map(\.id), ["b", "c", "e"], "active newest first, whatever was dragged, then archived")
        XCTAssertEqual(s[1].activeCount, 2)
        XCTAssertEqual(s[1].archivedCount, 1)
    }

    func testHidesArchivedChatsAndEmptyFolders() throws {
        let list = try chats(#"[{"id":"e","title":"E","updatedAt":8,"workspaceId":"w1","archivedAt":100}]"#)
        var v = projectView
        v.showArchived = false
        v.showEmptyGroups = false
        XCTAssertEqual(ChatSections.make(list, folders: folders, view: v, activity: [:], now: now).map(\.name), [])
        v.showEmptyGroups = true
        XCTAssertEqual(ChatSections.make(list, folders: folders, view: v, activity: [:], now: now).map(\.name), ["App", "Empty"])
    }

    func testSortsByNameAndByUpdate() throws {
        let list = try chats("""
        [{"id":"a","title":"beta","updatedAt":5},
         {"id":"b","title":"Alpha","updatedAt":9},
         {"id":"c","title":"gamma 10","updatedAt":3},
         {"id":"d","title":"gamma 9","updatedAt":7}]
        """)
        let byName = ChatListView.standard.withSort(.name)
        XCTAssertTrue(byName.ascending, "names start A to Z")
        XCTAssertEqual(ChatSections.make(list, folders: [], view: byName, activity: [:], now: now)[0].chats.map(\.id), ["b", "a", "d", "c"])
        var oldest = ChatListView.standard.withSort(.updated)
        XCTAssertFalse(oldest.ascending, "dates start newest first")
        oldest.ascending = true
        XCTAssertEqual(ChatSections.make(list, folders: [], view: oldest, activity: [:], now: now)[0].chats.map(\.id), ["c", "a", "d", "b"])
    }

    func testGroupsByStatusAndDate() throws {
        let list = try chats("""
        [{"id":"a","title":"A","updatedAt":\(now - 1000)},
         {"id":"b","title":"B","updatedAt":\(now - day)},
         {"id":"c","title":"C","updatedAt":\(now - 3 * day)},
         {"id":"d","title":"D","updatedAt":\(now - 60 * day)},
         {"id":"e","title":"E","updatedAt":\(now),"archivedAt":\(now)}]
        """)
        var v = ChatListView.standard
        v.groupBy = .status
        v.showEmptyGroups = false
        let status = ChatSections.make(list, folders: [], view: v, activity: ["c": .needsYou, "a": .running], now: now, calendar: utc)
        XCTAssertEqual(status.map(\.name), ["Needs input", "Building", "Done", "Archived"])
        XCTAssertEqual(status.map { $0.chats.map(\.id) }, [["c"], ["a"], ["b", "d"], ["e"]])

        // A stopped chat with a watch armed is Watching, apart from the Done ones.
        let watched = try chats("""
        [{"id":"w","title":"W","updatedAt":\(now),"activeWatchCount":1},
         {"id":"x","title":"X","updatedAt":\(now - 1000),"prUrls":["https://github.com/o/r/pull/7"]}]
        """)
        let split = ChatSections.make(watched, folders: [], view: v, activity: [:], now: now, calendar: utc)
        XCTAssertEqual(split.map(\.name), ["Watching", "Done"])
        XCTAssertEqual(split.map { $0.chats.map(\.id) }, [["w"], ["x"]])
        XCTAssertEqual(watched.first { $0.id == "x" }?.prUrls, ["https://github.com/o/r/pull/7"])

        v.groupBy = .date
        let date = ChatSections.make(list, folders: [], view: v, activity: [:], now: now, calendar: utc)
        XCTAssertEqual(date.map(\.name), ["Today", "Yesterday", "Previous 7 days", "Older", "Archived"])

        v.groupBy = .none
        XCTAssertEqual(ChatSections.make(list, folders: [], view: v, activity: [:], now: now).map(\.name), ["All chats", "Archived"])
    }

    func testShowsUpToEightRecentChatsAndAlwaysTheBusyOnes() throws {
        // 10 recent, 2 older than two weeks; one old one needs you, one old one is pinned.
        let items = (0..<12).map { i -> String in
            let at = i < 10 ? now - Int64(i) * day : now - Int64(10 + i) * day
            let pin = i == 11 ? ",\"pinned\":true" : ""
            return "{\"id\":\"c\(i)\",\"title\":\"C\(i)\",\"updatedAt\":\(at)\(pin)}"
        }
        let list = try chats("[" + items.joined(separator: ",") + "]")
        let s = ChatSections.make(list, folders: [], view: projectView, activity: ["c10": .needsYou], now: now)[0]
        let split = ChatSections.split(s, activity: ["c10": .needsYou], now: now)
        XCTAssertEqual(split.shown.map(\.id), ["c0", "c1", "c2", "c3", "c4", "c5", "c6", "c7", "c10", "c11"])
        XCTAssertEqual(split.hidden, 2)
    }

    func testGroupOrderFollowsTheDraggedOrder() throws {
        let list = try chats(#"[{"id":"a","title":"A","updatedAt":5},{"id":"b","title":"B","updatedAt":5,"workspaceId":"w1"}]"#)
        let s = ChatSections.make(list, folders: folders, view: projectView, activity: [:], groupOrder: ["w2", "w1"], now: now)
        XCTAssertEqual(s.map(\.name), ["Empty", "App", "General"], "a group the saved order doesn't name keeps its place after")
        XCTAssertEqual(ChatGroupOrder.move(["a", "b", "c"], "c", before: "a"), ["c", "a", "b"])
        XCTAssertEqual(ChatGroupOrder.move(["a", "b", "c"], "a", before: nil), ["b", "c", "a"])
        XCTAssertEqual(ChatGroupOrder.move(["a", "b", "c"], "x", before: "a"), ["a", "b", "c"])
    }

    func testSavedViewsKeepWhatIsStillValid() throws {
        var v = ChatListView.standard
        v.groupBy = .date
        v.showSubagents = false
        XCTAssertEqual(ChatListView.parse(v.encoded), v)
        let partial = ChatListView.parse(Data(#"{"groupBy":"status","sortBy":"created","showCompleted":false}"#.utf8))
        XCTAssertEqual(partial.groupBy, .status)
        XCTAssertEqual(partial.sortBy, .updated, "an unknown sort falls back")
        XCTAssertFalse(partial.showArchived)
        XCTAssertEqual(ChatListView.parse(Data("nope".utf8)), .standard)
        XCTAssertEqual(ChatListView.parse(nil), .standard)
    }

    func testAViewSavedOnTheOldManualSortReadsAsLastUpdatedNewestFirst() {
        for ascending in [true, false] {
            let v = ChatListView.parse(Data(#"{"groupBy":"date","sortBy":"manual","ascending":\#(ascending)}"#.utf8))
            XCTAssertEqual(v.sortBy, .updated)
            XCTAssertFalse(v.ascending)
            XCTAssertEqual(v.groupBy, .date)
        }
        XCTAssertEqual(ChatListView.SortBy.allCases, [.updated, .name])
    }

    func testGroupsByComputerWithEachOnesArchivedChats() throws {
        let list = try chats("""
        [{"id":"a1","title":"A1","updatedAt":5},
         {"id":"a2","title":"A2","updatedAt":9},
         {"id":"p1","title":"P1","updatedAt":7},
         {"id":"b1","title":"B1","updatedAt":3,"archivedAt":100},
         {"id":"x","title":"Lost","updatedAt":1}]
        """)
        var v = ChatListView.standard
        v.groupBy = .computer
        let sources = [ChatSource(id: "pc-a", name: "Studio"), ChatSource(id: "pc-b", name: "Laptop"),
                       ChatSource(id: "this-iphone", name: "This iPhone")]
        let owner = ["a1": "pc-a", "a2": "pc-a", "b1": "pc-b", "p1": "this-iphone"]
        let s = ChatSections.make(list, folders: folders, view: v, activity: [:], sources: sources,
                                  sourceOf: { owner[$0.id] }, now: now, calendar: utc)
        XCTAssertEqual(s.map(\.key), ["computer:pc-a", "computer:pc-b", "computer:this-iphone"])
        XCTAssertEqual(s.map(\.name), ["Studio", "Laptop", "This iPhone"])
        XCTAssertEqual(s[0].chats.map(\.id), ["a2", "a1", "x"], "a chat no computer holds joins the first")
        XCTAssertEqual(s[1].activeCount, 0)
        XCTAssertEqual(s[1].archivedCount, 1)
        XCTAssertEqual(s[2].chats.map(\.id), ["p1"])
        XCTAssertFalse(v.canReorderGroups)

        v.showEmptyGroups = false
        v.showArchived = false
        let hidden = ChatSections.make(list, folders: folders, view: v, activity: [:], sources: sources,
                                       sourceOf: { owner[$0.id] }, now: now, calendar: utc)
        XCTAssertEqual(hidden.map(\.name), ["Studio", "This iPhone"], "a computer with only archived chats drops out")
    }

    func testByComputerWithNoComputerIsOneList() throws {
        let list = try chats(#"[{"id":"a","title":"A","updatedAt":5},{"id":"b","title":"B","updatedAt":6}]"#)
        var v = ChatListView.standard
        v.groupBy = .computer
        let s = ChatSections.make(list, folders: [], view: v, activity: [:], now: now)
        XCTAssertEqual(s.map(\.name), ["All chats"])
        XCTAssertEqual(s[0].chats.map(\.id), ["b", "a"])
    }

    func testComputerChoicesSurviveASavedView() throws {
        var v = ChatListView.standard
        v.groupBy = .computer
        v.showComputerIcons = false
        XCTAssertEqual(ChatListView.parse(v.encoded), v)
        let old = ChatListView.parse(Data(#"{"groupBy":"status"}"#.utf8))
        XCTAssertTrue(old.showComputer, "a view saved before the computer choices shows them")
        XCTAssertTrue(old.showComputerIcons)
        XCTAssertEqual(ComputerColors.computer(at: 0), 0x5b8def)
        XCTAssertEqual(ComputerColors.computer(at: 5), 0x5b8def, "computers cycle through five; the sixth is this iPhone's")
        XCTAssertFalse((0..<10).map(ComputerColors.computer(at:)).contains(ComputerColors.phone))
    }
}
