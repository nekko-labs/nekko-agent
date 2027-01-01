import Foundation

/// The reply being written streams a word at a time (#4676), as the desktop's
/// `wholeWords` (streamText.tsx) does: show the text through its last
/// whitespace, so an unfinished word never flickers in half-written.
public enum StreamingText {
    public static func wholeWords(_ text: String) -> String {
        guard let last = text.last, !last.isWhitespace else { return text }
        guard let cut = text.lastIndex(where: { $0.isWhitespace }) else { return "" }
        return String(text[...cut])
    }
}
