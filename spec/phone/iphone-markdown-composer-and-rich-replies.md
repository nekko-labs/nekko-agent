---
title: "iPhone Markdown composer and rich replies (iPhone implemented 2026-10-25; Android planned)"
area: phone
---

# iPhone Markdown composer and rich replies (iPhone implemented 2026-10-25; Android planned)

**User intent:** Philip asked (2026-10-25) for the iPhone agent chat to support writing in Markdown, with a toolbar that applies styles, real nested bullet points, good-looking tables, and a choice between pasting as Markdown and pasting as plain text. Tasks MD-1 to MD-6 in [TASKS.md](../../TASKS.md). Diagrams are a separate spec: [Mermaid diagrams on the phone](mermaid-diagrams-on-the-phone.md).

**Status `[MD-1 to MD-5 implemented and verified: Linux tests, and the macOS CI simulator (Native iOS run 40198943879 (Xcode 16.2, iPhone simulator on iOS 18.2)); MD-6 Android implemented 2026-10-30 (parser, rendering, the composer's toolbar, list continuation, tables and paste choice) and verified on an API 37 emulator; Android's composer got undo and redo and image-only pastes on 2026-12-03 (#4020, JVM tests, not yet on a device)]`.** MD-1: `MarkdownParser` (`apps/ios/Protocol/Sources/NekkoProtocol/Markdown.swift`) builds the block tree with nested lists, continuation lines and pipe tables. MD-2: `apps/ios/App/Views/Markdown.swift` draws it for replies and the user's own bubbles. MD-3: `MarkdownComposerField` (`MarkdownComposer.swift`) replaces the composer's `TextField` with a `UITextView` showing the source with light styling, the in-card toolbar and the *Aa* toggle; its edits are `MarkdownEditing` and its styling `MarkdownHighlight` (NekkoProtocol). MD-4: `RichPaste` converts clipboard HTML (RTF is described as simple HTML first) to Markdown. `MarkdownTests`, `MarkdownEditingTests` and `RichPasteTests` pass on Linux; the UI test `MarkdownTests` drives the toolbar, a table and a rich paste on a Debug-only fixture screen (`-uiTestMarkdownLab`). On the simulator: nested markers, task boxes, the table grid with Expand and its long-press menu, Markdown user bubbles, the toolbar typing a nested list and a table (Return continues and ends the list, Tab moves through cells) that read back rendered, a rich paste that stays plain until *Use formatting*, and the largest text size, light and dark for rendering. Not yet exercised on a simulator: tapping *Paste as Markdown* or *Paste as plain text* (the menu items are shown), RTF from Notes, a hardware keyboard, and VoiceOver itself (the row labels are asserted, not listened to). The 120 Hz scrolling goal for a 500-line reply is not measured; the parser alone is (see perf history). Beyond the plan: at the end of bold (or italic, code, strikethrough) text, the style's button steps out of it rather than removing it, and Tab in a table moves to the next cell (a new row from the last one). Before this work the phone used a line scanner (one marker at every level, tables as raw pipe text), user messages were plain text, and the composer was a plain `TextField`. The desktop and Local Web UI already do all of this ([Composer Markdown editing tools](../chat/composer-markdown-editing-tools.md)), and the phone should match their behaviour.

**Keyboard toolbar (#2450)** `[implemented 2026-11-10 on iPhone and Android; iPhone verified only by the macOS CI UI tests; hardware keyboard, dictation and physical phones not yet exercised]`: on the iPhone, `MarkdownTests` checks the toolbar sits below the message box on the keyboard's top edge, that there is one Hide keyboard, and records open and close frames. Android puts the same toolbar on the keyboard as the composer's last row under the chat's IME padding (a hairline, then the surface colour). It shows while the box is focused and the soft keyboard is up, or while a hardware keyboard is attached. Verified on an API 36.1 emulator (`ComposerKeyboardBarTest`, light and dark: the bar's foot on the keyboard's top edge, gone with the keyboard). Android keeps *Aa* in the box's bottom row and has no Hide keyboard button, because the system keyboard has its own.

The isolated stack run at `59570f8f` also passed four native and five Markdown UI tests (Xcode 27.1, iOS 26.5). Current integration CI and visual inspection of its captures remain pending; automated assertions are not visual approval.

## What the user gets

- **Drafts stay Markdown source**, as on the desktop. What is sent is what was typed, so the agent and every other client read the same text. The composer is not a rich-text editor: it shows the source with light live styling. Bold looks bold with its `**` dimmed, headings are larger, list markers are tinted, and code is monospaced.
- **A formatting toolbar rides on the keyboard** (#2450: Philip asked on 2026-11-10 for the text controls to open and close with the keyboard). It is the message box's input accessory view: it sits on the keyboard's top edge, comes up and goes down with the keyboard in the same animation, and the composer sits above it instead of holding it inside the card. It is a UIKit `inputAccessoryView` hosting the SwiftUI bar, not SwiftUI's `.toolbar(placement: .keyboard)`: on iOS 26 that one floated over the send button (why MD-3 put the toolbar in the card), while an accessory is part of the keyboard frame the layout already avoids. With a hardware keyboard the bar stays at the bottom of the screen while the box is focused, so formatting stays one tap away; dictation swaps the keys and keeps the bar. The *Aa* toggle at its leading edge hides the formatting buttons; the choice is remembered. It scrolls horizontally and has these buttons, in order:
  - bold, italic, strikethrough and inline code
  - link
  - heading
  - bullet list, numbered list and task list
  - indent and outdent
  - quote and code block
  - table
  
  Each button acts on the selection, or on the current line for block styles. A button shows as pressed when the selection already has that style, and pressing it again removes the style. Every change can be undone with the system undo (shake or three-finger swipe).
- **Hide keyboard on iOS**: while the message field is focused, a fixed keyboard-down button at the trailing edge of the keyboard toolbar dismisses the keyboard without sending, clearing or changing the draft. It stays visible when *Aa* collapses formatting and does not scroll with the formatting actions. Its target is at least 44 × 44 points and its accessibility label is **Hide keyboard**. Tapping the message field resumes editing. While a message box has the keyboard, the screen's floating Hide keyboard control (kept for its other fields) stands aside, so there is only ever one. This is local focus handling only, with no network, clipboard or permission access. Implemented and verified on an isolated iPhone 17 Pro simulator (iOS 26.5): expanded/collapsed formatting, dismissal, unchanged draft, no send, resumed typing, and dismissal at the largest accessibility text size. Native before/after screenshots and recording frames were inspected. Physical-device and spoken VoiceOver interaction remain unverified.
- **Lists behave like lists while typing.** Return on a list line continues the list: the next number, or an empty task box. Return on an empty list item ends the list. Indent and outdent, or Tab and Shift-Tab on a hardware keyboard, nest the line by two spaces, or three for numbered lists. A numbered list renumbers itself when lines are added or removed.
- **Table** inserts a 2×2 skeleton (`| | |`, a separator row, one body row) with the cursor in the first header cell. When the cursor is inside a table, the toolbar adds *Add row* and *Add column*.
- **Paste has two choices.** A normal paste stays plain text, and images still go to attachments as today. Long-press → *Paste* shows the system item plus two of ours:
  - *Paste as Markdown*: when the clipboard holds rich text (HTML or RTF from Safari, Notes, Mail or Docs), it is converted to Markdown. This covers bold, italic, strikethrough, code, links, headings, nested lists, quotes, code blocks and simple tables. If there is no rich text, it pastes the plain text.
  - *Paste as plain text*: inserts the clipboard's plain text literally, including any Markdown characters it contains.
  
  After a normal paste of rich content, a small chip appears for 4 seconds: *Pasted as text · Use formatting*. Tapping it swaps the pasted text for the Markdown conversion, as a single undo step.
- **Replies and the user's own messages render the same Markdown.** User bubbles go through the renderer as on the desktop (T101).
  - **Nested lists** become a real tree. Markers change by depth: •, ◦, ▪ for bullets and 1., a., i. for numbers. Wrapped lines and lines that continue an item hang under the item's text. Task items are checkboxes.
  - **A hard-wrapped item reflows** (#2924, iPhone and Android). Models often wrap list items near 80 columns, which on a phone left a break in the middle of a line. A line that continues an item now joins it with a space; two trailing spaces or a trailing `\` still force a line break, and a blank line still starts a second paragraph in the item. Paragraphs outside lists keep their single newlines as breaks, as on the desktop, because people type chat messages that way.
  - **Typographic bullets are lists.** `•`, `◦`, `▪`, `‣`, `–` and `·` followed by a space start a bullet item, like `-`, `*` and `+`, since models write them too. Glued to a word they stay text.
  - **A loose list stays one list.** Items separated by blank lines render as one list with one marker column, not a stack of one-item lists. A paragraph between items still ends the list.
  - **Tables** are a native grid. The header row is bold on a faint fill, rows are separated by hairlines, and column alignment follows the `:---:` markers. A wide table scrolls sideways inside its frame and never forces the whole chat to scroll. Long cells wrap up to a column width cap. A table with more than 4 columns or 12 rows also gets an *Expand* button that opens it full screen, where it can be zoomed and scrolled both ways.
  - **Tables have their own actions.** Long-pressing a table offers *Copy as Markdown*, *Copy as text* (tab-separated, which pastes into Numbers and Sheets as cells) and *Share*.
  - Everything that renders today keeps working: code blocks with Copy, headings, quotes, rules, inline links and selection.

## Boundaries

- Privacy/security: the clipboard is read only on an explicit paste action. Rich clipboard HTML is parsed off-screen and never shown or loaded: scripts, remote images, styles and iframes are discarded, and only `http(s):` and `mailto:` links are kept. The converter is a pure Swift function, unit-tested on Linux in `NekkoProtocol`.
- The renderer stays dependency-free and its output is cached as today (the `InlineMarkdown` NSCache). A streaming reply must not re-parse the whole message per token, and a reply of 500 lines with three tables should scroll at 120 Hz on a recent iPhone.
- Accessibility: every toolbar button has a VoiceOver label and pressed state. A VoiceOver user hears tables as rows ("Row 2 of 5: Name, Nekko; Status, done"). Dynamic Type scales the table text, and the grid scrolls rather than truncating.
- Android follows the same spec (MD-6); `Markdown.kt` already ports the iOS parser.

## Acceptance

- `MarkdownTests` in `NekkoProtocol` (Linux) cover:
  - nested lists three deep, mixed bullet and number lists, continuation lines
  - tables with alignment, escaped pipes, and ragged rows padded to the header
  - the toolbar's edit functions: toggling each inline style, block toggles on several lines, indent and outdent, list continuation and ending, table insert and add row/column
  - the HTML→Markdown converter, including the security cases
- A UI test types a nested list and a table with the toolbar, sends it, and reads it back rendered. Its screenshots appear in the PR, in light and dark and at the largest text size.
- Status stays *planned* or *unverified* until the app has run on a simulator. Code that exists but has not been run is not shipped.


## Single keyboard dismissal control (#2534)

The active chat composer must expose exactly one 44-point Hide keyboard control, on its keyboard accessory toolbar. The legacy focused-only button above the composer is removed; the form fallback still stands aside while a composer owns the keyboard. Dismissal preserves the draft and never sends it; reopening restores the same draft and single control. Android already places dismissal on its keyboard toolbar and is unchanged.

Implemented and verified in matched native run 42882648164 (main fa9f9bace versus fix 52f7467bd, shared harness 52f7467bd, iPhone 18 Pro / exact iOS 27.2, Xcode 27.1). Both jobs pass. Matched screenshots and genuine recording frames at 124–135 seconds were inspected: one control, dismissal and reopening preserve the draft. Full live relay journey verification with this fix remains unverified and is tracked alongside remaining fixture failures in #2536; these matched tests are not a claim that the complete native suite passed. The comparison harness reproduces two buttons on base and requires exactly one on the fix, with keyboard dismissal, draft preservation and reopening checks. The shared test-only StarAskCountTests helper repair (#2531, identical to #2513) prevents recursion from terminating baseline protocol tests; no production keyboard code is overlaid. No network or storage behavior changes. Physical/hardware keyboards and VoiceOver on a physical device remain unverified.


## Inline reply previews on phones (#4535)

**Intent:** give iOS and Android replies the desktop’s compact visual treatment for PRs, issues, sites, designs, files, and images, including links embedded in lists.

**Implemented, verified in native fixtures:** Assistant prose and nested list items show tappable preview chips without moving links out of their reading order. A small embedded raster image renders from the message bytes, with a fallback label for unsupported or invalid data. External image and website chips open in the system browser on tap. Computer designs, artifacts, and linked loopback pages open in the existing isolated preview viewer on tap; chips replaced the old automatic thumbnails beneath replies (superseded by [Artifact cards, file chips and Open in Library on phones (#5181)](#artifact-cards-file-chips-and-open-in-library-on-phones-5181), which brings the cards back). No URL lookup, remote image fetch, or computer file read starts when a reply is drawn. GitHub chips identify PRs and issues but do not fetch live status. The composer and table rendering retain their existing behavior.

**Acceptance:** a mixed reply preserves prose, list nesting, chip destinations, and image layout. Tap opens the intended destination, and a reply opened without taps produces no preview reads. iPhone simulator and Android emulator fixtures cover these cases; physical-device, live-provider, and manual screen-reader checks remain unverified.

## Artifact cards, file chips and Open in Library on phones (#5181)

**Intent:** a phone reply presents what an agent made the way the desktop does (#4639): a picture of the page it built, and chips for the files it names. This supersedes the "chips replace the old automatic thumbnails beneath replies" sentence of the #4535 section: cards are back, and chips stay inline.

**Cards.** Right after the paragraph or list that first names a file, a reply shows one card per file per reply, once the reply has finished streaming. A page or design (html, htm, svg) or an image gets a thumbnail above the title and filename; any other file shows a kind badge; a loopback dev server link gets a Live preview card. Tapping anywhere on a card opens the existing isolated preview viewer. A thumbnail loads only while its card is on screen, a few at a time, snapshotted as before #4538, and no card reads anything from the computer until it is on screen. A thumbnail the phone already holds from Library (synced through Nekko Cloud) is used instead and needs no read at all.

**Chips.** Today only a Markdown link to an absolute path or `file://` URL is a chip. As on the desktop (`chatArtifacts.ts`; spec/chat/chat-artifact-cards-and-session-local-documents.md, Named files) these are file chips too: a code span whose whole content is one local page, image or PDF path (`reports/x-design.html`), and a relative Markdown link, both resolved against the chat's folder (a chat with no folder resolves nothing). A bare path with a folder in prose (`Saved to reports/strip.html.`) counts for cards, not chips. Source-file reference chips and bare `#123` PR chips on phones are out of scope.

**Open in Library.** A card for a file the phone already holds in Library offers **Open in Library**, opening Library's viewer for it. The match is by path, and when several computers synced the same path the chat's own computer wins. A file Library does not hold shows no such action.

**Computer gate.** `chatLinks` (packages/shared/src/chat-links.ts, crates/nekko-remote/src/chat_links.rs, golden `phone-artifacts.json`) counts the same named files, so `artifact:read` does not refuse a chip or card with `not-linked`; the exact rules are in spec/phone/agent-linked-files-and-previews-on-the-phone.md, Which links count. The gate change is implemented and tested (TS and Rust, shared golden cases); it adds no visual change.

**Status**
- Computer gate: implemented.
- iPhone: not built yet.
- Android: `[implemented 2026-12-17 (#5181, part of it); JVM tests (ChatArtifactsTest: named code spans, relative links and names against the chat's folder, bare paths, card placement, Library matching) and device tests on an API 36 emulator (MarkdownPreviewsDeviceTest: chips for a code span, a relative link, a named image and a localhost link; cards after their paragraphs with the Library thumbnail, a read thumbnail, a PDF badge and a Live preview; a missing named file draws no card; Open in Library and Open; no cards and no reads while streaming), light and dark. Not checked: a physical phone, a live Nekko Cloud account with a synced design, and a real computer. It needs the computer gate (`chatLinks`, #5181 part 4) to read a named or relative file, else a tap on such a chip or card answers not-linked. A named PDF not held by Library draws no card (nothing proves it exists without reading the whole file).]` Cards return under replies, after the paragraph or list that first names each file, once streaming has finished; chips resolve relative links and code-span paths against the chat's folder (none: stays text); Open in Library opens Library's own viewer for the synced record, preferring the chat's computer.
