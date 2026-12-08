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

  // Performance: the inner loop must start at caret.endOffset, not at 0.
  // For a 100,000-character text node with the caret at offset 50,000, iterating
  // from 0 would call compareBoundaryPoints (or getBoundingClientRect) 50,000
  // times before reaching the caret's position. The optimized loop starts at
  // caret.endOffset and returns on the first character, so compareBoundaryPoints
  // is called at most once (the node-level END_TO_END check).
  it('calls compareBoundaryPoints only at the node level, not per character (large text node)', () => {
    const BIG = 100_000;
    const el = { scrollTop: 0, scrollHeight: 800, contains: () => true, getBoundingClientRect: () => ({ top: 0, bottom: 100 }) };
    // The caret's own text node: endContainer with endOffset in the middle.
    const caretNode = { textContent: 'x'.repeat(BIG) };
    let compareCalls = 0;
    const probe = {
      _node: null as any,
      selectNodeContents(node: any) { this._node = node; },
      setStart(node: any, _i: number) { this._node = node; },
      setEnd(_n: any, _i: number) {},
      compareBoundaryPoints(_type: number, _other: any) {
        compareCalls++;
        return 1; // node ends after the caret; enter the inner loop
      },
      getBoundingClientRect() {
        // Return a visible rect immediately so the loop exits on the first character it checks.
        return { height: 20, top: 30, bottom: 50 };
      },
    };
    let walkerIdx = -1;
    const walker = {
      nextNode() { walkerIdx++; return walkerIdx === 0 ? caretNode : null; },
      get currentNode() { return walkerIdx === 0 ? caretNode : null; },
    };
    vi.stubGlobal('NodeFilter', { SHOW_TEXT: 4 });
    vi.stubGlobal('Range', { END_TO_END: 3, START_TO_END: 1 });
    vi.stubGlobal('document', {
      activeElement: el,
      createRange: () => probe,
      createTreeWalker: () => walker,
    });
    vi.stubGlobal('window', {
      getSelection: () => ({
        rangeCount: 1,
        focusNode: {},
        getRangeAt: () => ({
          cloneRange: () => ({
            collapse() {},
            getBoundingClientRect: () => ({ height: 0, top: 0, bottom: 0 }),
            endContainer: caretNode,
            endOffset: 50_000,
          }),
        }),
      }),
    });
    revealEditorCaret(el as unknown as HTMLElement);
    // With the optimization: 1 call for the node-level END_TO_END check,
    // 0 calls for per-character checks. Without the optimization (starting from 0
    // with per-char comparisons) this would be 50,001.
    expect(compareCalls).toBeLessThanOrEqual(2);
  });

  // Blank-line adjustment: when k zero-height characters (blank lines) precede
  // the first visible character after the caret, the returned rect is shifted up
  // by k * lineHeight so the reveal math targets the caret's real line, not the
  // first text line after the blank run.
  // Scenario: caret near the top of the editor (scrollTop=0), followed by 5
  // blank lines, then a visible char at top=120 (6 lines down at 20px each).
  // Expected: adjusted rect top = 120 - 5*20 = 20, inside box [0,100]. No scroll.
  it('adjusts the rect upward for blank lines skipped before the first visible char', () => {
    const el = { scrollTop: 0, scrollHeight: 800, contains: () => true, getBoundingClientRect: () => ({ top: 0, bottom: 100 }) };
    // Five blank-line nodes (height=0) followed by one visible node (height=20, top=120).
    // All six nodes are after the caret (END_TO_END = 1). The first five each
    // have one \n character (height=0); the sixth has one real character (height=20).
    const blankNode = (top: number) => ({ textContent: '\n', _rect: { height: 0, top, bottom: top + 20 } });
    const textNode = { textContent: 'x', _rect: { height: 20, top: 120, bottom: 140 } };
    const nodes = [
      blankNode(20), blankNode(40), blankNode(60), blankNode(80), blankNode(100),
      textNode,
    ];
    let walkerIdx = -1;
    let currentNode: (typeof nodes)[number] | null = null;
    const walker = {
      nextNode() {
        walkerIdx++;
        currentNode = walkerIdx < nodes.length ? nodes[walkerIdx] : null;
        return currentNode;
      },
      get currentNode() { return currentNode; },
    };
    const probe = {
      selectNodeContents(_n: any) {},
      setStart(_n: any, _i: number) {},
      setEnd(_n: any, _i: number) {},
      compareBoundaryPoints(type: number, _other: any) {
        // All nodes are after the caret.
        return type === 3 /* END_TO_END */ ? 1 : 0;
      },
      getBoundingClientRect() {
        return currentNode?._rect ?? { height: 0, top: 0, bottom: 0 };
      },
    };
    vi.stubGlobal('NodeFilter', { SHOW_TEXT: 4 });
    vi.stubGlobal('Range', { END_TO_END: 3, START_TO_END: 1 });
    vi.stubGlobal('DOMRect', class {
      x: number; y: number; width: number; height: number;
      constructor(x: number, y: number, w: number, h: number) { this.x = x; this.y = y; this.width = w; this.height = h; }
      get top() { return this.y; }
      get bottom() { return this.y + this.height; }
    });
    vi.stubGlobal('document', {
      activeElement: el,
      createRange: () => probe,
      createTreeWalker: () => walker,
    });
    vi.stubGlobal('window', {
      getSelection: () => ({
        rangeCount: 1,
        focusNode: {},
        getRangeAt: () => ({
          cloneRange: () => ({
            collapse() {},
            getBoundingClientRect: () => ({ height: 0, top: 0, bottom: 0 }),
            endContainer: {},
            endOffset: 0,
          }),
        }),
      }),
    });
    revealEditorCaret(el as unknown as HTMLElement);
    // Adjusted rect: top = 120 - 5*20 = 20, bottom = 40. Box: top=0, bottom=100.
    // 40 <= 100-12=88 and 20 >= 0+12=12: caret is fully visible. scrollTop stays 0.
    expect(el.scrollTop).toBe(0);
  });
});
