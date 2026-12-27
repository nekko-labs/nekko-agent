/// The last answer to a question a view asks on every redraw, kept while what it was worked out from is the
/// same. Not observed: the view reads the inputs itself, so it still redraws when one changes (#5956).
@MainActor
public final class LastAnswer<Input: Equatable, Answer> {
    private var kept: (input: Input, answer: Answer)?

    public init() {}

    public func of(_ input: Input, _ work: () -> Answer) -> Answer {
        if let kept, kept.input == input { return kept.answer }
        let answer = work()
        kept = (input, answer)
        return answer
    }
}
