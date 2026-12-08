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
    // The old code jumped unconditionally to el.scrollHeight here.
    //
    // Instead, walk forward through the editor's text nodes and use the first
    // character's rect to find what visual line the caret is on, then apply the
    // normal reveal math. If there is no next character the caret is at the very
    // end of the content and scrolling to the bottom is correct.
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
 * has a non-zero height.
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
 */
function nextCharRect(el: HTMLElement, caret: Range): DOMRect | null {
  const probe = document.createRange();
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const text = node.textContent ?? '';
    if (!text.length) continue;
    // Skip text nodes that end before or at the caret.
    // selectNodeContents sets probe to [start=node/0, end=node/text.length].
    // END_TO_END compares probe.end to caret.end; <= 0 means the whole node
    // ends at or before the caret.
    probe.selectNodeContents(node);
    if (probe.compareBoundaryPoints(Range.END_TO_END, caret) <= 0) continue;
    // This node has at least one character after the caret.
    for (let i = 0; i < text.length; i++) {
      probe.setStart(node, i);
      probe.setEnd(node, i + 1);
      // START_TO_END compares probe.start to caret.end.
      // >= 0 means this character starts at or after the caret position.
      if (probe.compareBoundaryPoints(Range.START_TO_END, caret) >= 0) {
        const r = probe.getBoundingClientRect();
        if (r.height > 0) return r;
        // height still 0 means another line-break character; keep looking.
      }
    }
  }
  return null;
}
