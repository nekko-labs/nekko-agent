@testable import NekkoProtocol
import XCTest

/// What the composer says about a photo the picked model can't see (#6060); the same cases as Android's PhotoNoteTest.
final class PhotoNoteTests: XCTestCase {
    private func model(_ id: String, _ inputs: String?, loaded: Bool = false, size: Int64? = 1, vision: String? = nil) -> ModelInfo {
        var m = ModelInfo(id: id, providerId: "p", name: id, loaded: loaded, sizeBytes: size)
        m.details["inputModalities"] = inputs
        m.details["visionFile"] = vision
        return m
    }

    private func note(_ models: [ModelInfo]?, _ id: String? = "a", installs: Bool = false) -> PhotoNote? {
        PhotoNote.of(models, modelId: id, installsForFiles: installs)
    }

    func testSaysNothingWhenItCanSeeOrNobodyKnows() {
        XCTAssertNil(note([model("a", "text, Image")]))
        XCTAssertNil(note([model("a", nil)]), "a provider that doesn't say")
        XCTAssertNil(note(nil))
        XCTAssertNil(note([model("a", "text")], "b"), "Fusion, or a model not in the list")
    }

    func testOffersALocalModelThatSeesTheLoadedOneFirst() {
        let sees = model("b", "text,image"), loaded = model("c", "text,image", loaded: true)
        XCTAssertEqual(note([model("a", "text"), sees, loaded]), PhotoNote(reason: .blind, use: loaded))
        XCTAssertEqual(note([model("a", "text"), sees]), PhotoNote(reason: .blind, use: sees))
        XCTAssertEqual(note([model("a", "text"), model("cloud", "text,image", size: nil)]), PhotoNote(reason: .blind), "never one that may cost money")
    }

    func testALocalModelThatLacksItsVisionFile() {
        let short = model("a", "text", vision: "missing")
        XCTAssertEqual(note([short]), PhotoNote(reason: .needsFile))
        XCTAssertEqual(note([short, model("b", "text,image")], installs: true), PhotoNote(reason: .downloads), "it answers by itself, so no other model")
    }

    func testReadsTheComputersSetting() {
        XCTAssertTrue(PcSettings.from(.object(["installForFiles": .bool(true)])).installsForFiles)
        XCTAssertFalse(PcSettings.from(.object([:])).installsForFiles)
    }
}
