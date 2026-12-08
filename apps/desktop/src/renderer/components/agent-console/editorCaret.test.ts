import { afterEach, describe, expect, it, vi } from 'vitest';
import { revealEditorCaret } from './editorCaret.js';

afterEach(() => vi.unstubAllGlobals());
describe('revealEditorCaret', () => {
  it.each([[180, 200, 112], [0, 20, -12]])('scrolls only the editor to expose the caret', (top, bottom, expected) => {
    const el = { scrollTop: 0, contains: () => true, getBoundingClientRect: () => ({ top: 0, bottom: 100 }) };
    vi.stubGlobal('document', { activeElement: el });
    vi.stubGlobal('window', { getSelection: () => ({ rangeCount: 1, focusNode: {}, getRangeAt: () => ({ cloneRange: () => ({ collapse: () => {}, getBoundingClientRect: () => ({ top, bottom, height: 20 }) }) }) }) });
    revealEditorCaret(el as unknown as HTMLElement);
    expect(el.scrollTop).toBe(expected);
  });
  it('does not scroll an unfocused editor', () => {
    vi.stubGlobal('document', { activeElement: null });
    vi.stubGlobal('window', { getSelection: () => null });
    const el = { scrollTop: 10 };
    revealEditorCaret(el as HTMLElement);
    expect(el.scrollTop).toBe(10);
  });

  // Regression: Shift+Enter at an interior position produces a zero-height caret
  // rect (the caret sits at offset 1 of a \n text node). The old code jumped to
  // scrollHeight; the fix checks whether a sibling after the focus node carries
  // text before deciding to scroll.
  it('does not jump to the bottom when the zero-height caret is at an interior newline boundary', () => {
    // Simulate a \n text node whose next sibling carries text ("line2").
    const textSibling = { textContent: 'line2', nextSibling: null };
    const focusNode = { nextSibling: textSibling };
    const el = { scrollTop: 0, scrollHeight: 800, contains: () => true, getBoundingClientRect: () => ({ top: 0, bottom: 200 }) };
    vi.stubGlobal('document', { activeElement: el });
    vi.stubGlobal('window', { getSelection: () => ({ rangeCount: 1, focusNode, getRangeAt: () => ({ cloneRange: () => ({ collapse: () => {}, getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0 }) }) }) }) });
    revealEditorCaret(el as unknown as HTMLElement);
    // scrollTop must stay at 0, not jump to scrollHeight.
    expect(el.scrollTop).toBe(0);
  });

  it('scrolls to the bottom when the zero-height caret is at the end of content', () => {
    // Simulate a \n text node whose siblings are all empty (trailing \n case).
    const emptySpan = { textContent: '', nextSibling: null };
    const focusNode = { nextSibling: emptySpan };
    const el = { scrollTop: 0, scrollHeight: 800, contains: () => true, getBoundingClientRect: () => ({ top: 0, bottom: 200 }) };
    vi.stubGlobal('document', { activeElement: el });
    vi.stubGlobal('window', { getSelection: () => ({ rangeCount: 1, focusNode, getRangeAt: () => ({ cloneRange: () => ({ collapse: () => {}, getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0 }) }) }) }) });
    revealEditorCaret(el as unknown as HTMLElement);
    // scrollTop should move to scrollHeight to reveal the final empty line.
    expect(el.scrollTop).toBe(800);
  });
});
