import MetricKit
import NekkoProtocol

/// iOS hands over a crash at the next launch (MetricKit), and the app offers to send it
/// (`CrashOffer`). Nothing leaves the iPhone until the person taps Send.
final class CrashReports: NSObject, MXMetricManagerSubscriber, Sendable {
    static let shared = CrashReports()

    func start() {
        MXMetricManager.shared.add(self)
        #if DEBUG
        // The simulator has no MetricKit crashes, so the offer is shown from a written one.
        if ProcessInfo.processInfo.arguments.contains("-uiTestCrash") {
            keep(Data(#"{"diagnosticMetaData":{"appBuildVersion":"1020","exceptionType":6,"exceptionCode":1,"signal":5},"callStackTree":{"callStacks":[{"threadAttributed":true,"callStackRootFrames":[{"binaryName":"NekkoNative","binaryUUID":"70B89F27-1634-3580-A695-57CDB41D7743","offsetIntoBinaryTextSegment":123456,"subFrames":[{"binaryName":"SwiftUICore","offsetIntoBinaryTextSegment":88120}]}]}]}}"#.utf8))
        }
        #endif
    }

    func didReceive(_ payloads: [MXDiagnosticPayload]) {
        guard let crash = payloads.flatMap({ $0.crashDiagnostics ?? [] }).last else { return }
        keep(crash.jsonRepresentation())
    }

    private func keep(_ json: Data) {
        guard let note = CrashReport.note(diagnostic: json) else { return }
        Task { @MainActor in AppModel.shared.crashNote = note }
    }
}
