import XCTest
@testable import NekkoProtocol

final class CrashReportTests: XCTestCase {
    /// The shape of `MXCrashDiagnostic.jsonRepresentation()`, with the crashed thread second.
    private func diagnostic(frames: String) -> Data {
        Data("""
        {"version":"1.0.0","diagnosticMetaData":{"appBuildVersion":"412","appVersion":"0.12.1020","osVersion":"iPhone OS 27.2 (24C52)",
        "deviceType":"iPhone18,1","regionFormat":"JP","platformArchitecture":"arm64e","exceptionType":6,"exceptionCode":1,"signal":5,
        "terminationReason":"Namespace SIGNAL, Code 5","objectiveCexceptionReason":{"composedMessage":"my secret chat"}},
        "callStackTree":{"callStackPerThread":true,"callStacks":[
        {"threadAttributed":false,"callStackRootFrames":[{"binaryName":"libsystem_kernel.dylib","offsetIntoBinaryTextSegment":1}]},
        {"threadAttributed":true,"callStackRootFrames":[\(frames)]}]}}
        """.utf8)
    }

    func testNamesTheCrashAndTheCrashedThreadsFramesAndNothingPersonal() {
        let note = CrashReport.note(diagnostic: diagnostic(frames: """
            {"binaryName":"libswiftCore.dylib","binaryUUID":"AAAA","offsetIntoBinaryTextSegment":9,"address":7,"sampleCount":1,
             "subFrames":[{"binaryName":"NekkoNative","binaryUUID":"70B89F27","offsetIntoBinaryTextSegment":123}]}
            """))
        XCTAssertEqual(note, """
            Right before it stopped, I: \n
            Nekko Agent stopped unexpectedly.
            build 412, exception 6, code 1, signal 5
            libswiftCore.dylib +9
            NekkoNative +123
            NekkoNative 70B89F27
            """)
    }

    func testADeepStackStillLeavesRoomToWrite() throws {
        let deep = (0..<200).reduce("{\"binaryName\":\"NekkoNative\"}") { inner, i in
            "{\"binaryName\":\"NekkoNative\",\"binaryUUID\":\"70B89F27-1634-3580-A695-57CDB41D7743\",\"offsetIntoBinaryTextSegment\":\(i + 123_456_789),\"subFrames\":[\(inner)]}"
        }
        let note = try XCTUnwrap(CrashReport.note(diagnostic: diagnostic(frames: deep)))
        XCTAssertLessThan(Feedback.length(note), Feedback.maxMessage / 2)
    }

    func testAnythingElseIsNoReport() {
        XCTAssertNil(CrashReport.note(diagnostic: Data("{}".utf8)))
        XCTAssertNil(CrashReport.note(diagnostic: Data()))
    }
}
