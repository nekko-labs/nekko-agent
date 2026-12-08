// Isolated MarkdownEditor scroll-position check. No host, provider or network.
// Renders the editor inside a height-capped container so it has its own
// scrollbar. Exposes helpers for the sandbox to place the caret and read back
// scrollTop. Run via chat-search-integration.cjs.
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MarkdownEditor } from '../src/renderer/components/agent-console/MarkdownEditor';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import '../src/renderer/styles.css';

// 30 lines -- enough to overflow the capped container.
const LONG_DRAFT = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}: some text here`).join('\n');

function Fixture() {
  const [draft, setDraft] = useState(LONG_DRAFT);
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
  // Focus the editor, place the caret at a character offset, and reset
  // scrollTop to 0 so the top of the content is visible.
  placeCaret(offset: number): boolean {
    const el = document.querySelector<HTMLElement>('[contenteditable]');
    if (!el) return false;
    el.focus();
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    let pos = 0;
    while ((node = walker.nextNode())) {
      const len = (node.textContent ?? '').length;
      if (offset <= pos + len) {
        const range = document.createRange();
        range.setStart(node, Math.max(0, offset - pos));
        range.collapse(true);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        el.scrollTop = 0;
        return true;
      }
      pos += len;
    }
    return false;
  },
  // Focus the editor, collapse the caret to the very end, and scroll to the
  // bottom so the last line is in view.
  placeCaretAtBottom(): boolean {
    const el = document.querySelector<HTMLElement>('[contenteditable]');
    if (!el) return false;
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    el.scrollTop = el.scrollHeight;
    return true;
  },
};
