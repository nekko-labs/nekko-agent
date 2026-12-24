import SwiftUI

/// Where a chat's newest line rests: a little past the middle, so the space under it stays calm and a question or
/// an approval has somewhere to open. A resting place, not a crop: scrolling back still fills the whole height.
enum ReadingLine {
    /// The newest line's place, as a share of the chat's height from its top.
    static let share: CGFloat = 0.6
    /// The room above the first message, under the header and its fade.
    static let top: CGFloat = 22
    /// The least room under the newest line, when a card, a tall draft or the keyboard has taken the rest.
    static let least: CGFloat = 12

    /// The space to leave under the newest line. `floor` is the message box's top edge and `chat` the whole chat,
    /// measured without the keyboard, both in window points.
    ///
    /// The text holds still as a card opens: the box's top rises and this shrinks by the same amount, so the end of
    /// the transcript keeps its offset. Only what does not fit in the space moves the text.
    static func tail(floor: CGFloat, chat: CGRect) -> CGFloat {
        guard chat.height > 0 else { return least }
        return max(least, floor - (chat.minY + chat.height * share))
    }
}
