import Foundation

/// A few words of a reply being read aloud, like a subtitle: what was said of them, and what comes next.
/// It moves on by whole pieces, so the words hold still while they are read.
public enum SpokenCaption {
    /// `said` is how far the voice is into `reply`, in UTF-16 units.
    public static func at(_ said: Int, of reply: String, limit: Int = 76) -> (said: String, next: String) {
        var start = reply.startIndex
        while start < reply.endIndex {
            let end = pieceEnd(reply, from: start, limit: limit)
            let mark = String.Index(utf16Offset: min(max(said, 0), reply.utf16.count), in: reply)
            if mark < end || end == reply.endIndex {
                let cut = max(start, min(mark, end))
                return (String(reply[start..<cut]), String(reply[cut..<end]))
            }
            start = end
        }
        return ("", "")
    }

    /// The end of the sentence when it fits, else of the last whole word that does (any character in a language without spaces).
    private static func pieceEnd(_ text: String, from start: String.Index, limit: Int) -> String.Index {
        var i = start, word: String.Index?
        var count = 0
        while i < text.endIndex {
            let next = text.index(after: i)
            count += 1
            let c = text[i]
            if c.isNewline || "。！？".contains(c) { return next }
            if c.isWhitespace {
                if i > start, ".!?".contains(text[text.index(before: i)]) { return next }
                word = next
            }
            if count >= limit { return word ?? next }
            i = next
        }
        return text.endIndex
    }
}
