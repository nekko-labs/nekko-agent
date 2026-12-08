/** Keep the selection visible inside the editor without scrolling the chat/page. */
export function revealEditorCaret(el: HTMLElement): void {
  const selection = window.getSelection();
  if (document.activeElement !== el || !selection?.rangeCount || !el.contains(selection.focusNode)) return;
  const caret = selection.getRangeAt(0).cloneRange();
  caret.collapse(false);
  const rect = caret.getBoundingClientRect();
  const box = el.getBoundingClientRect();
  if (!rect.height) {
    // A zero-height rect appears when the caret sits at a line-break boundary,
    // e.g. offset 1 of a \n text node after Shift+Enter inserts a newline. In
    // that case the browser can't give the caret a visual height. Only scroll
    // to the bottom when ALL sibling nodes following the focus node are empty,
    // which means the caret is at or past the final line of content. If any
    // sibling carries text the caret is interior and the scroll position should
    // not change.
    const focus = selection.focusNode;
    if (focus) {
      let next: Node | null = focus.nextSibling;
      while (next) {
        if ((next.textContent ?? '').length > 0) return;
        next = next.nextSibling;
      }
    }
    el.scrollTop = el.scrollHeight;
    return;
  }
  if (rect.bottom > box.bottom - 12) el.scrollTop += rect.bottom - box.bottom + 12;
  else if (rect.top < box.top + 12) el.scrollTop -= box.top + 12 - rect.top;
}
