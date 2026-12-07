import Foundation

/// Where a loading skeleton's piece is in its cycle, matching the desktop's CSS
/// (`.hairline-skeleton` in apps/desktop/src/renderer/styles.css): each piece
/// types in left to right, lights up in the accent as it starts, settles to the
/// hairline, holds, then clears and goes again. Android mirrors this in SkeletonTiming.kt.
public enum SkeletonTiming {
    /// One full cycle, in seconds.
    public static let cycle = 3.2
    /// How much later each piece starts than the one before it, in reading order.
    public static let stagger = 0.12

    public struct Frame: Equatable, Sendable {
        /// How much of the outline is drawn, left to right (0 to 1).
        public var reveal: Double
        /// The outline's opacity: it fades out at the end of each cycle.
        public var opacity: Double
        /// How far the outline has turned from the hairline to the accent (0 to 1).
        public var light: Double
        /// The whole outline, standing still: reduced motion, or an app in the background.
        public static let still = Frame(reveal: 1, opacity: 1, light: 0)
    }

    /// The frame of piece `index`, `elapsed` seconds after its skeleton appeared.
    public static func frame(elapsed: Double, index: Int) -> Frame {
        let local = elapsed - Double(index) * stagger
        // Before its turn a piece holds its first frame: not drawn yet.
        guard local >= 0 else { return Frame(reveal: 0, opacity: 1, light: 0) }
        let p = local.truncatingRemainder(dividingBy: cycle) / cycle
        let reveal = p < 0.35 ? 1 - pow(1 - p / 0.35, 3) : 1
        let opacity = p <= 0.8 ? 1 : 1 - (p - 0.8) / 0.2
        let light = p < 0.12 ? smooth(p / 0.12) : p < 0.3 ? 1 - smooth((p - 0.12) / 0.18) : 0
        return Frame(reveal: reveal, opacity: opacity, light: light)
    }

    private static func smooth(_ x: Double) -> Double { x * x * (3 - 2 * x) }
}
