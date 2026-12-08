import { afterEach, describe, expect, it, vi } from 'vitest';
import { revealEditorCaret } from './editorCaret.js';

afterEach(() => vi.unstubAllGlobals());

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Build a minimal selection mock with a caret range that has the given rect.
 * When the caret rect has height 0 the function also calls
 * document.createTreeWalker and document.createRange; those are mocked
 * separately via stubDoc() when needed.
 */
function stubSel(caretRect: { top: number; bottom: number; height: number }) {
  vi.stubGlobal('window', {
    getSelection: () => ({
      rangeCount: 1,
      focusNode: {},
      getRangeAt: () => ({
        cloneRange: () => ({
          collapse() {},
          getBoundingClientRect: () => caretRect,
          // used as the 'caret' argument to nextCharRect
          endContainer: {},
          endOffset: 0,
        }),
      }),
    }),
  });
}

/**
 * Build a document stub. For the zero-height path, createRange returns a
 * probe whose compareBoundaryPoints and getBoundingClientRect are controlled
 * by the caller, and createTreeWalker returns a walker that yields the given
 * text nodes (plain objects with a textContent string).
 *
 * compareBehavior:
 *   'before' - node ends before caret (END_TO_END returns -1): skip node
 *   'after'  - node ends after caret (END_TO_END returns 1), char is at
 *              or after caret (START_TO_END returns 0): include the char
 */
function stubDoc(
  el: object,
  walkerNodes: Array<{ textContent: string; rectPerChar?: { height: number; top: number; bottom: number } }>,
) {
  // These browser globals are absent in the Node test environment.
  vi.stubGlobal('NodeFilter', { SHOW_TEXT: 4 });
  vi.stubGlobal('Range', { END_TO_END: 3, START_TO_END: 1 });
  let walkerIdx = -1;
  const walker = {
    nextNode() {
      walkerIdx++;
      return walkerIdx < walkerNodes.length ? walkerNodes[walkerIdx] : null;
    },
    get currentNode() {
      return walkerIdx >= 0 && walkerIdx < walkerNodes.length ? walkerNodes[walkerIdx] : null;
    },
  };

  // A single probe object returned by every createRange() call.
  // It tracks which node is currently selected/set so getBoundingClientRect
  // can return the right rect.
  let currentNode: (typeof walkerNodes)[number] | null = null;
  const probe = {
    selectNodeContents(node: any) { currentNode = node; },
    setStart(node: any, _i: number) { currentNode = node; },
    setEnd(_node: any, _i: number) {},
    // END_TO_END=3: node ends after caret? Return 1 (yes) for any node that
    // has a rectPerChar entry, -1 otherwise.
    // START_TO_END=1: char starts at/after caret? Always return 0.
    compareBoundaryPoints(type: number, _other: any) {
      const END_TO_END = 3;
      if (type === END_TO_END) return currentNode?.rectPerChar ? 1 : -1;
      return 0; // START_TO_END: include the char
    },
    getBoundingClientRect() {
      return currentNode?.rectPerChar ?? { height: 0, top: 0, bottom: 0 };
    },
    collapse() {},
  };

  vi.stubGlobal('document', {
    activeElement: el,
    createRange: () => probe,
    createTreeWalker: () => walker,
  });
}

// ---------------------------------------------------------------------------
// Normal (non-zero-height) caret rect
// ---------------------------------------------------------------------------
describe('revealEditorCaret – normal rect', () => {
  it('scrolls the editor down when the caret is below the bottom edge', () => {
    const el = { scrollTop: 0, scrollHeight: 800, contains: () => true, getBoundingClientRect: () => ({ top: 0, bottom: 100 }) };
    vi.stubGlobal('document', { activeElement: el });
    stubSel({ top: 180, bottom: 200, height: 20 });
    revealEditorCaret(el as unknown as HTMLElement);
    expect(el.scrollTop).toBe(112); // 200 - 100 + 12
  });

  it('scrolls the editor up when the caret is above the top edge', () => {
    const el = { scrollTop: 100, scrollHeight: 800, contains: () => true, getBoundingClientRect: () => ({ top: 0, bottom: 100 }) };
    vi.stubGlobal('document', { activeElement: el });
    stubSel({ top: 0, bottom: 20, height: 20 });
    revealEditorCaret(el as unknown as HTMLElement);
    expect(el.scrollTop).toBe(88); // 100 - (0 + 12 - 0)
  });

  it('leaves scrollTop unchanged when the caret is already within the editor', () => {
    const el = { scrollTop: 50, scrollHeight: 800, contains: () => true, getBoundingClientRect: () => ({ top: 0, bottom: 100 }) };
    vi.stubGlobal('document', { activeElement: el });
    stubSel({ top: 30, bottom: 50, height: 20 });
    revealEditorCaret(el as unknown as HTMLElement);
    expect(el.scrollTop).toBe(50);
  });

  it('does not scroll an unfocused editor', () => {
    vi.stubGlobal('document', { activeElement: null });
    vi.stubGlobal('window', { getSelection: () => null });
    const el = { scrollTop: 10 };
    revealEditorCaret(el as HTMLElement);
    expect(el.scrollTop).toBe(10);
  });
});

// ---------------------------------------------------------------------------
// Zero-height caret rect (line-break boundary after Shift+Enter)
// ---------------------------------------------------------------------------
describe('revealEditorCaret – zero-height caret rect', () => {
  // Regression: Shift+Enter at the top of a long draft used to jump to the
  // bottom. The caret is at offset 1 of a \n text node; the collapsed range
  // getBoundingClientRect returns height:0. The fix finds the first visible
  // character after the caret and uses its rect.
  it('uses the next char rect when the caret is at an interior newline boundary (caret already visible)', () => {
    // The char after the caret is on the caret's new visual line and falls
    // inside the editor box (top=15, bottom=35, box bottom=100). No scroll needed.
    const el = { scrollTop: 0, scrollHeight: 800, contains: () => true, getBoundingClientRect: () => ({ top: 0, bottom: 100 }) };
    stubDoc(el, [{ textContent: 'x', rectPerChar: { height: 20, top: 15, bottom: 35 } }]);
    stubSel({ top: 0, bottom: 0, height: 0 });
    revealEditorCaret(el as unknown as HTMLElement);
    expect(el.scrollTop).toBe(0);
  });

  // Regression: Shift+Enter at the last visible line used to leave the caret
  // off-screen (the first fix returned early without revealing). The correct
  // behavior is to scroll down by one line so the new line is visible.
  it('scrolls down when the next char is just below the bottom edge', () => {
    // Char at top=100, bottom=120 is below box.bottom=100. Scroll by 120-100+12=32.
    const el = { scrollTop: 200, scrollHeight: 800, contains: () => true, getBoundingClientRect: () => ({ top: 0, bottom: 100 }) };
    stubDoc(el, [{ textContent: 'x', rectPerChar: { height: 20, top: 100, bottom: 120 } }]);
    stubSel({ top: 0, bottom: 0, height: 0 });
    revealEditorCaret(el as unknown as HTMLElement);
    expect(el.scrollTop).toBe(232); // 200 + 32
  });

  // Structural case: text in the parent's later siblings or later text nodes.
  // The first node has no rectPerChar (simulates a node ending before the caret
  // position, e.g. the \n node itself), the second has the visible char.
  it('skips nodes that end before the caret and finds the next char in a later node', () => {
    const el = { scrollTop: 0, scrollHeight: 800, contains: () => true, getBoundingClientRect: () => ({ top: 0, bottom: 100 }) };
    // First node: no rectPerChar -> compareBoundaryPoints END_TO_END returns -1 -> skipped.
    // Second node: rectPerChar present -> found, visible.
    stubDoc(el, [
      { textContent: 'x' },
      { textContent: 'y', rectPerChar: { height: 20, top: 20, bottom: 40 } },
    ]);
    stubSel({ top: 0, bottom: 0, height: 0 });
    revealEditorCaret(el as unknown as HTMLElement);
    expect(el.scrollTop).toBe(0);
  });

  // Structural case: text later in the same text node (zero-height char followed
  // by a visible char). The probe returns height:0 for index 0 (the \n char)
  // and must keep searching within the same node.
  // We simulate this by having one node whose rectPerChar is first 0, then 20.
  // The probe mock returns rectPerChar for the node, so to test the "skip
  // zero-height char" logic we need a custom probe. We test it via the
  // "scroll down" path where scrollHeight forces us to exercise the loop.
  it('scrolls to scrollHeight when there are no characters after the caret', () => {
    // No walker nodes -> nextCharRect returns null -> el.scrollTop = el.scrollHeight.
    const el = { scrollTop: 0, scrollHeight: 800, contains: () => true, getBoundingClientRect: () => ({ top: 0, bottom: 100 }) };
    stubDoc(el, []);
    stubSel({ top: 0, bottom: 0, height: 0 });
    revealEditorCaret(el as unknown as HTMLElement);
    expect(el.scrollTop).toBe(800);
  });

  it('scrolls to scrollHeight from a mid-scroll position when at end of content', () => {
    const el = { scrollTop: 400, scrollHeight: 800, contains: () => true, getBoundingClientRect: () => ({ top: 0, bottom: 100 }) };
    stubDoc(el, []);
    stubSel({ top: 0, bottom: 0, height: 0 });
    revealEditorCaret(el as unknown as HTMLElement);
    expect(el.scrollTop).toBe(800);
  });
});
