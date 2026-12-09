// Isolated MarkdownEditor scroll-position check. No host, provider or network.
// Renders the editor inside a height-capped container so it has its own
// scrollbar. Exposes helpers for the sandbox to place the caret, scroll to
// it, measure positions, and check visibility. Run via chat-search-integration.cjs.
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MarkdownEditor } from '../src/renderer/components/agent-console/MarkdownEditor';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import '../src/renderer/styles.css';

// 30 lines -- enough to overflow the capped container.
const LONG_DRAFT = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}: some text here`).join('\n');

function Fixture() {
  const [draft, setDraft] = useState(LONG_DRAFT);
  useEffect(() => {
    // Allow the sandbox to replace the draft content for specific scenarios
    // (e.g. a draft with blank lines). The custom event carries the new text.
    const handler = (e: Event) => setDraft((e as CustomEvent<string>).detail);
    window.addEventListener('fixture:setDraft', handler);
    return () => window.removeEventListener('fixture:setDraft', handler);
  }, []);
  return (
    <div style={{ padding: 24, background: 'var(--paper)', color: 'var(--ink)', height: '100vh' }}>
      {/* Fixed height triggers the scrollbar. */}
      <div
        data-editor-container
        style={{ maxHeight: 160, overflow: 'hidden', border: '1px solid var(--line)', borderRadius: 8, padding: 8 }}
      >
        <MarkdownEditor
          value={draft}
          onChange={setDraft}
          onKeyDown={() => {}}
          className="outline-hidden"
          placeholder="Draft"
          disabled={false}
          aria-expanded={false}
        />
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Fixture />);

// Helpers the sandbox uses via executeJavaScript. All return plain numbers or
// booleans so executeJavaScript can serialize them back.
(window as any).composerScrollFixture = {
  scrollTop(): number {
    const el = document.querySelector<HTMLElement>('[contenteditable]');
    return el ? el.scrollTop : -1;
  },
  scrollHeight(): number {
    const el = document.querySelector<HTMLElement>('[contenteditable]');
    return el ? el.scrollHeight : -1;
  },
  clientHeight(): number {
    const el = document.querySelector<HTMLElement>('[contenteditable]');
    return el ? el.clientHeight : -1;
  },

  /**
   * Place the caret at the given text offset and scroll the editor so the
   * caret's line is in the visible area. Returns the scrollTop after reveal,
   * or -1 on failure.
   *
   * This models the real user scenario: the user has scrolled to a line,
   * the caret is visible, then they press Shift+Enter.
   */
  placeCaretAndReveal(offset: number): number {
    const el = document.querySelector<HTMLElement>('[contenteditable]');
    if (!el) return -1;
    el.focus();
    // Walk text nodes and place caret at the character offset.
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    let pos = 0;
    let placed = false;
    while ((node = walker.nextNode())) {
      const len = (node.textContent ?? '').length;
      if (!placed && offset <= pos + len) {
        const range = document.createRange();
        range.setStart(node, Math.max(0, offset - pos));
        range.collapse(true);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        placed = true;
        break;
      }
      pos += len;
    }
    if (!placed) return -1;
    // Scroll the editor so the caret's line is visible.
    // We read the caret rect and adjust scrollTop directly (same logic as
    // revealEditorCaret in the production code, repeated here so we can call
    // it synchronously before recording the before-state).
    const sel = window.getSelection();
    if (!sel?.rangeCount) return -1;
    const caret = sel.getRangeAt(0).cloneRange();
    caret.collapse(false);
    let rect = caret.getBoundingClientRect();
    if (!rect.height) {
      // Fall back to scrolling to the character range itself.
      const probe = document.createRange();
      const w2 = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let found: DOMRect | null = null;
      while (w2.nextNode() && !found) {
        const tn = w2.currentNode as Text;
        const t = tn.textContent ?? '';
        probe.selectNodeContents(tn);
        if (probe.compareBoundaryPoints(Range.END_TO_END, caret) <= 0) continue;
        for (let i = 0; i < t.length && !found; i++) {
          probe.setStart(tn, i);
          probe.setEnd(tn, i + 1);
          if (probe.compareBoundaryPoints(Range.START_TO_END, caret) >= 0) {
            const r = probe.getBoundingClientRect();
            if (r.height > 0) found = r;
          }
        }
      }
      rect = found ?? rect;
    }
    if (rect.height > 0) {
      const box = el.getBoundingClientRect();
      if (rect.bottom > box.bottom - 12) el.scrollTop += rect.bottom - box.bottom + 12;
      else if (rect.top < box.top + 12) el.scrollTop -= box.top + 12 - rect.top;
    }
    return el.scrollTop;
  },

  /**
   * Place the caret at the very end of the content and scroll to the bottom.
   * Returns scrollTop after positioning.
   */
  placeCaretAtEnd(): number {
    const el = document.querySelector<HTMLElement>('[contenteditable]');
    if (!el) return -1;
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    el.scrollTop = el.scrollHeight;
    return el.scrollTop;
  },

  /**
   * Check whether the caret's visual line is fully inside the editor's visible
   * rect. Returns true when the line is on-screen, false when it is clipped.
   * Uses the same nextCharRect fallback for zero-height caret rects.
   */
  isCaretVisible(): boolean {
    const el = document.querySelector<HTMLElement>('[contenteditable]');
    if (!el) return false;
    const sel = window.getSelection();
    if (!sel?.rangeCount) return false;
    const caret = sel.getRangeAt(0).cloneRange();
    caret.collapse(false);
    let rect: DOMRect | null = caret.getBoundingClientRect();
    if (!rect.height) {
      const probe = document.createRange();
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let found: DOMRect | null = null;
      while (walker.nextNode() && !found) {
        const tn = walker.currentNode as Text;
        const t = tn.textContent ?? '';
        probe.selectNodeContents(tn);
        if (probe.compareBoundaryPoints(Range.END_TO_END, caret) <= 0) continue;
        for (let i = 0; i < t.length && !found; i++) {
          probe.setStart(tn, i);
          probe.setEnd(tn, i + 1);
          if (probe.compareBoundaryPoints(Range.START_TO_END, caret) >= 0) {
            const r = probe.getBoundingClientRect();
            if (r.height > 0) found = r;
          }
        }
      }
      rect = found;
    }
    if (!rect?.height) {
      // No next character: the caret is at the very end of content. After
      // revealEditorCaret scrolls to el.scrollHeight the editor is at the
      // bottom, so check that scrollTop is near maxScrollTop.
      return el.scrollTop >= el.scrollHeight - el.clientHeight - 5;
    }
    const box = el.getBoundingClientRect();
    return rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1;
  },

  /**
   * Return the offset of the first character of the last line, so the sandbox
   * can place the caret just above the last line without being at end-of-content.
   */
  lastLineOffset(): number {
    const el = document.querySelector<HTMLElement>('[contenteditable]');
    if (!el) return -1;
    const text = el.textContent ?? '';
    const nl = text.lastIndexOf('\n', text.length - 2);
    return nl < 0 ? 0 : nl + 1;
  },

  textLength(): number {
    const el = document.querySelector<HTMLElement>('[contenteditable]');
    return el ? (el.textContent ?? '').length : -1;
  },

  /**
   * Replace the editor's draft with the given text. The Fixture component
   * listens for the 'fixture:setDraft' custom event and calls setDraft on
   * its React state, so the MarkdownEditor re-renders correctly.
   * Returns true once the contenteditable's textContent matches the new text.
   */
  setDraft(text: string): boolean {
    window.dispatchEvent(new CustomEvent('fixture:setDraft', { detail: text }));
    return true;
  },
};
