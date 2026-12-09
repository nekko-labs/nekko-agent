/** Keep the selection visible inside the editor without scrolling the chat/page. */
export function revealEditorCaret(el: HTMLElement): void {
  const selection = window.getSelection();
  if (document.activeElement !== el || !selection?.rangeCount || !el.contains(selection.focusNode)) return;
  const caret = selection.getRangeAt(0).cloneRange();
  caret.collapse(false);
  let rect = caret.getBoundingClientRect();
  if (!rect.height) {
    // A collapsed range at a line-break boundary returns height:0 in Chromium.
    // This happens whenever the caret sits at the end of a \n text node, which
    // is the exact position select() sets after Shift+Enter inserts a newline.
    //
    // Walk forward through the editor's text nodes and use the first character's
    // rect to find what visual line the caret is on, then apply the normal reveal
    // math. If there is no next character the caret is at the very end of the
    // content and scrolling to the bottom is correct.
    //
    // We use a Range for measurement rather than DOM mutation so the undo stack
    // and the browser's own selection are not disturbed.
    const lineRect = nextCharRect(el, caret);
    if (lineRect) {
      rect = lineRect;
    } else {
      el.scrollTop = el.scrollHeight;
      return;
    }
  }
  const box = el.getBoundingClientRect();
  if (rect.bottom > box.bottom - 12) el.scrollTop += rect.bottom - box.bottom + 12;
  else if (rect.top < box.top + 12) el.scrollTop -= box.top + 12 - rect.top;
}

/**
 * Walk forward from the given range's end position through every text node
 * inside `el` and return the BoundingClientRect of the first character that
 * has a non-zero height, adjusted for any blank lines (zero-height characters)
 * that were skipped on the way.
 *
 * Returns null when no such character exists, meaning the caret is at the
 * very end of the editor's content.
 *
 * This is used when the collapsed caret range itself has height:0 (Chromium
 * produces this at line-break boundaries). The first visible character after
 * the break sits on the caret's new visual line and its rect can substitute
 * for the caret rect in the reveal calculation.
 *
 * The approach handles all structural cases:
 *   - caret at the end of a \n text node (the common Shift+Enter case)
 *   - caret inside a nested element (<span>, <b>, etc.)
 *   - caret at the editor element itself with a child-index offset
 * because Range.compareBoundaryPoints works for both text-node and
 * element-node boundary points.
 *
 * Performance: compareBoundaryPoints is called once per text node (the
 * node-level END_TO_END check) and never per character. When the caret is
 * inside its own text node, the inner loop starts at caret.endOffset rather
 * than 0, so characters before the caret are skipped without iteration.
 * Subsequent nodes are fully after the caret (confirmed by the node-level
 * check) so their inner loops also need no per-character position checks.
 *
 * Blank-line adjustment: when the first visible character is preceded by k
 * zero-height characters (blank lines), it is k visual lines below the
 * caret's actual line. The returned rect is shifted up by k * lineHeight so
 * the reveal math scrolls only as far as needed to show the caret's real line,
 * not the first text line after a run of blanks.
 */
function nextCharRect(el: HTMLElement, caret: Range): DOMRect | null {
  const probe = document.createRange();
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let skipped = 0; // zero-height chars (blank lines) encountered before the first visible char
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const text = node.textContent ?? '';
    if (!text.length) continue;
    // Skip text nodes whose entire content ends before or at the caret.
    // selectNodeContents sets probe to [node/0, node/textLength].
    // END_TO_END compares probe.end to caret.end; <= 0 means the node ends
    // at or before the caret position, so it has nothing to contribute.
    probe.selectNodeContents(node);
    if (probe.compareBoundaryPoints(Range.END_TO_END, caret) <= 0) continue;
    // This node has at least one character after the caret.
    // Start at the caret's own offset within its container so we skip the
    // characters before the caret without iterating them. For nodes that
    // come entirely after the caret the offset is 0.
    // No per-character compareBoundaryPoints is needed: the node-level check
    // already established that every character at startI and beyond is after
    // the caret position.
    const startI = node === caret.endContainer ? caret.endOffset : 0;
    for (let i = startI; i < text.length; i++) {
      probe.setStart(node, i);
      probe.setEnd(node, i + 1);
      const r = probe.getBoundingClientRect();
      if (r.height > 0) {
        // Found the first character with layout height. If blank lines were
        // skipped before it, the character is `skipped` visual lines below the
        // caret's actual line. Shift the rect upward so the reveal math targets
        // the caret's real position, not the first text line after the blanks.
        if (skipped > 0) {
          const adj = skipped * r.height;
          return new DOMRect(r.x, r.y - adj, r.width, r.height);
        }
        return r;
      }
      skipped++; // this character is a blank line; count it
    }
  }
  return null;
}
