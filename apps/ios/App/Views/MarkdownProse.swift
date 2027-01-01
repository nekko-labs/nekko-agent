import NekkoProtocol
import SwiftUI
import UIKit

/// Only rich assistant prose takes the TextKit path. Ordinary paragraphs,
/// composers, tables and file previews keep the existing SwiftUI Text renderer.
struct MarkdownProse: View {
    struct Part: Equatable {
        var text: String
        var intent: InlinePresentationIntent?
        var link: URL?
        var preview: MarkdownPreview?

        static func parse(_ source: String, base: String? = nil) -> [Self] {
            guard let parsed = InlineMarkdown.attributed(source) else { return [] }
            var parts: [Self] = []
            var previousLink: URL?
            var previousImage: URL?
            for run in parsed.runs {
                let text = String(parsed[run.range].characters)
                let link = run.link
                let image = run.imageURL
                if (link != nil || image != nil), link == previousLink, image == previousImage,
                   let last = parts.last, last.preview != nil {
                    // Markdown emphasis can split a label into several runs.
                    parts[parts.count - 1].text += text
                    parts[parts.count - 1].preview = MarkdownPreview.classify(label: last.text + text, link: link, image: image, base: base)
                } else {
                    let intent = run.inlinePresentationIntent
                    let preview = link == nil && image == nil && intent?.contains(.code) == true
                        ? MarkdownPreview.named(code: text, base: base)
                        : MarkdownPreview.classify(label: text, link: link, image: image, base: base)
                    parts.append(.init(text: text, intent: intent, link: image == nil ? link : nil, preview: preview))
                }
                previousLink = link
                previousImage = image
            }
            return parts
        }
    }

    let source: String
    let style: MarkdownStyle
    var heading: Int? = nil
    @Environment(\.palette) private var palette
    @Environment(\.openURL) private var openURL
    @Environment(\.chatFolder) private var folder
    @ScaledMetric(relativeTo: .body) private var bodySize = 17.0
    @ScaledMetric(relativeTo: .title3) private var titleSize = 20.0
    @ScaledMetric(relativeTo: .subheadline) private var subheadSize = 15.0
    @ScaledMetric(relativeTo: .footnote) private var labelSize = 13.0
    @State private var decoded: [MarkdownPreview.Raster: CGImage] = [:]

    var body: some View {
        let parts = Part.parse(source, base: folder)
        if parts.contains(where: { $0.preview != nil }) {
            let rasters = Array(parts.compactMap { part in
                if case .raster(let raster) = part.preview { raster } else { nil }
            }.prefix(4))
            let size = heading == 1 ? titleSize : (heading ?? 0) >= 3 ? subheadSize : bodySize
            let font = UIFont.systemFont(ofSize: size, weight: heading == nil ? .regular : .semibold)
            ProseText(parts: parts, rasters: rasters.compactMap { key in decoded[key].map { (key, $0) } },
                      font: font, labelFont: .systemFont(ofSize: labelSize, weight: .semibold),
                      ink: UIColor(style.proseInk ?? style.codeInk), fill: UIColor(style.codeFill), soft: UIColor(style.soft),
                      accent: UIColor(palette.accent), openURL: openURL)
                .alignmentGuide(.firstTextBaseline) { _ in font.ascender }
                .task(id: rasters) {
                    guard !rasters.isEmpty else { decoded = [:]; return }
                    let work = Task.detached(priority: .utility) {
                        var images: [MarkdownPreview.Raster: CGImage] = [:]
                        for raster in Set(rasters) where !Task.isCancelled {
                            images[raster] = raster.decode()
                        }
                        return images
                    }
                    let images = await withTaskCancellationHandler { await work.value } onCancel: { work.cancel() }
                    if !Task.isCancelled { decoded = images }
                }
        } else {
            InlineText(source)
        }
    }
}

/// Native text layout/selection/link hit testing, with a small drawn background
/// around link ranges. The chips remain real text and wrap with the sentence.
private struct ProseText: UIViewRepresentable {
    let parts: [MarkdownProse.Part]
    let rasters: [(MarkdownPreview.Raster, CGImage)]
    let font: UIFont
    let labelFont: UIFont
    let ink: UIColor
    let fill: UIColor
    let soft: UIColor
    let accent: UIColor
    let openURL: OpenURLAction

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UITextView {
        let storage = NSTextStorage()
        let manager = ChipLayout()
        storage.addLayoutManager(manager)
        manager.delegate = manager
        let container = NSTextContainer()
        manager.addTextContainer(container)
        container.lineFragmentPadding = 0
        let view = UITextView(frame: .zero, textContainer: container)
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.isEditable = false
        view.isScrollEnabled = false
        view.delegate = context.coordinator
        view.linkTextAttributes = [:]
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.openURL = openURL
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView view: UITextView, context: Context) -> CGSize? {
        let width = max(1, proposal.width ?? 440)
        let rendered = context.coordinator.render(self, width: width)
        if context.coordinator.applied !== rendered {
            context.coordinator.applied = rendered
            view.attributedText = rendered
        }
        let fit = view.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        let used = view.layoutManager.usedRect(for: view.textContainer).width
        return CGSize(width: proposal.width == nil ? min(width, ceil(used)) : width, height: ceil(fit.height))
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var openURL: OpenURLAction?
        var applied: NSAttributedString?
        private var previous: ProseText?
        private var previousWidth: CGFloat = 0
        private var rendered = NSAttributedString()

        func render(_ next: ProseText, width: CGFloat) -> NSAttributedString {
            if let old = previous, previousWidth == width, old.parts == next.parts, old.rasters.map(\.0) == next.rasters.map(\.0),
               old.font == next.font, old.labelFont == next.labelFont,
               old.ink == next.ink, old.fill == next.fill, old.soft == next.soft, old.accent == next.accent { return rendered }
            previous = next
            previousWidth = width
            rendered = next.styled(width: width)
            return rendered
        }

        func textView(_ textView: UITextView, primaryActionFor textItem: UITextItem, defaultAction: UIAction) -> UIAction? {
            guard case .link(let url) = textItem.content else { return nil }
            return UIAction { [weak self] _ in self?.openURL?(url) }
        }

        func textView(_ textView: UITextView, menuConfigurationFor textItem: UITextItem,
                      defaultMenu: UIMenu) -> UITextItem.MenuConfiguration? {
            // Never give UIKit's automatic link previews an opportunity to fetch.
            nil
        }
    }

    private func styled(width: CGFloat) -> NSAttributedString {
        let output = NSMutableAttributedString()
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineSpacing = 2
        paragraph.lineBreakStrategy = []
        let common: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: ink, .paragraphStyle: paragraph]
        var remainingRasters = 4
        for part in parts {
            var attrs = common
            if case .chip(let kind, let label, let url) = part.preview, width >= 36 {
                let title = label.components(separatedBy: .newlines).joined(separator: " ")
                let leading = "\u{2007}\u{2007}\u{2007}"
                let trailing = "\u{2007}"
                let padding = ((leading + trailing) as NSString).size(withAttributes: [.font: labelFont]).width
                let cap = min(224, width) - padding - 2
                attrs[.font] = labelFont
                attrs[.link] = url
                attrs[.markdownChip] = ChipAppearance(kind: kind, ink: soft, fill: fill, font: labelFont)
                let clipped = Self.clipped(title, font: labelFont, width: cap)
                if !clipped.isEmpty {
                    output.append(NSAttributedString(string: leading + clipped.replacingOccurrences(of: " ", with: "\u{00a0}") + trailing, attributes: attrs))
                    continue
                }
                attrs = common
                attrs[.link] = url
                attrs[.foregroundColor] = accent
                attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue
            } else if case .raster(let key) = part.preview, remainingRasters > 0 {
                remainingRasters -= 1
                guard let bitmap = rasters.first(where: { $0.0 == key })?.1 else {
                    output.append(NSAttributedString(string: part.text, attributes: attrs))
                    continue
                }
                let image = UIImage(cgImage: bitmap)
                let scale = min(min(144, width) / image.size.width, 80 / image.size.height, 2)
                let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
                let attachment = NSTextAttachment()
                attachment.image = image
                attachment.bounds = CGRect(x: 0, y: (font.capHeight - size.height) / 2, width: size.width, height: size.height)
                attachment.image?.accessibilityLabel = part.text
                let item = NSMutableAttributedString(attachment: attachment)
                item.addAttributes(attrs, range: NSRange(location: 0, length: item.length))
                output.append(item)
                continue
            } else if let link = part.link, case .unsupported = ChatLinks.classify(link) {
                // Unsafe or unknown schemes are just text in assistant replies.
            } else if let link = part.link {
                attrs[.link] = link
                attrs[.foregroundColor] = accent
                attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue
            }
            if let intent = part.intent {
                let bold = intent.contains(.stronglyEmphasized)
                let italic = intent.contains(.emphasized)
                let base = intent.contains(.code) ? UIFont.monospacedSystemFont(ofSize: font.pointSize, weight: .regular) : font
                var traits = base.fontDescriptor.symbolicTraits
                if bold { traits.insert(.traitBold) }
                if italic { traits.insert(.traitItalic) }
                attrs[.font] = base.fontDescriptor.withSymbolicTraits(traits).map { UIFont(descriptor: $0, size: base.pointSize) } ?? base
                if intent.contains(.strikethrough) { attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
            }
            output.append(NSAttributedString(string: part.text, attributes: attrs))
        }
        return Self.keepChipsTogether(output, width: width)
    }

    private static func keepChipsTogether(_ text: NSAttributedString, width: CGFloat) -> NSAttributedString {
        // TextKit may force a character-level break even in a nonbreaking run
        // (e.g. directly before punctuation). If it does, give that chip the
        // next line before the view builds the native link's hit region.
        let storage = NSTextStorage(attributedString: text)
        let layout = ChipLayout()
        let container = NSTextContainer(size: CGSize(width: width, height: .greatestFiniteMagnitude))
        container.lineFragmentPadding = 0
        storage.addLayoutManager(layout)
        layout.addTextContainer(container)
        layout.delegate = layout
        var resume = 0
        while resume < storage.length {
            layout.ensureLayout(for: container)
            var split: NSRange?
            storage.enumerateAttribute(.markdownChip, in: NSRange(location: resume, length: storage.length - resume)) { value, range, stop in
                guard value != nil, range.location > 0 else { return }
                let glyphs = layout.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
                guard glyphs.length > 1 else { return }
                let previous = (storage.string as NSString).character(at: range.location - 1)
                guard previous != 10 && previous != 0x2028 else { return }
                var line = NSRange()
                layout.lineFragmentRect(forGlyphAt: glyphs.location, effectiveRange: &line)
                if NSMaxRange(glyphs) > NSMaxRange(line) { split = range; stop.pointee = true }
            }
            guard let split else { break }
            let attributes = text.attributes(at: 0, effectiveRange: nil).filter { $0.key == .paragraphStyle || $0.key == .font }
            storage.insert(NSAttributedString(string: "\u{2028}", attributes: attributes), at: split.location)
            resume = NSMaxRange(split) + 1
        }
        return NSAttributedString(attributedString: storage)
    }

    private static func clipped(_ title: String, font: UIFont, width: CGFloat) -> String {
        func measured(_ text: String) -> CGFloat { (text as NSString).size(withAttributes: [.font: font]).width }
        if width <= measured("…") { return "" }
        // Cap the work as well as the visual width, even for an enormous label.
        let prefix = String(title.prefix(128))
        if prefix == title, measured(prefix) <= width { return title }
        var lo = 0
        var hi = prefix.count
        while lo < hi {
            let mid = (lo + hi + 1) / 2
            if measured(prefix.prefix(mid) + "…") <= width { lo = mid } else { hi = mid - 1 }
        }
        return prefix.prefix(lo) + "…"
    }
}

private extension NSAttributedString.Key {
    static let markdownChip = Self("NekkoMarkdownChip")
}

private struct ChipAppearance {
    let kind: MarkdownPreview.Kind
    let ink: UIColor
    let fill: UIColor
    let font: UIFont
}

private final class ChipLayout: NSLayoutManager, NSLayoutManagerDelegate {
    func layoutManager(_ layoutManager: NSLayoutManager, shouldBreakLineByWordBeforeCharacterAt index: Int) -> Bool {
        guard let storage = textStorage, index > 0, index < storage.length else { return true }
        var range = NSRange()
        return storage.attribute(.markdownChip, at: index, effectiveRange: &range) == nil || index == range.location
    }

    override func drawBackground(forGlyphRange glyphs: NSRange, at origin: CGPoint) {
        if let storage = textStorage, let container = textContainers.first {
            let chars = characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)
            storage.enumerateAttribute(.markdownChip, in: chars) { value, range, _ in
                guard let chip = value as? ChipAppearance else { return }
                let chipGlyphs = glyphRange(forCharacterRange: range, actualCharacterRange: nil)
                enumerateEnclosingRects(forGlyphRange: chipGlyphs, withinSelectedGlyphRange: NSRange(location: NSNotFound, length: 0),
                                        in: container) { rect, _ in
                    let height = chip.font.lineHeight + 2
                    let pill = CGRect(x: rect.minX + origin.x, y: rect.midY + origin.y - height / 2,
                                      width: rect.width, height: height)
                    chip.fill.setFill()
                    UIBezierPath(roundedRect: pill, cornerRadius: 6).fill()
                    let size = chip.font.pointSize
                    let config = UIImage.SymbolConfiguration(pointSize: size, weight: .medium)
                    UIImage(systemName: chip.kind.symbol, withConfiguration: config)?.withTintColor(chip.ink, renderingMode: .alwaysOriginal)
                        .draw(in: CGRect(x: pill.minX + 5, y: pill.midY - size / 2, width: size, height: size))
                }
            }
        }
        super.drawBackground(forGlyphRange: glyphs, at: origin)
    }
}
