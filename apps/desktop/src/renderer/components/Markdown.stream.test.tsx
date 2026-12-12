// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Markdown } from './Markdown.js';

const chipRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock('../store.js', () => ({ useStore: { getState: () => ({}) } }));
vi.mock('./ReplyRefChips.js', async (original) => ({
  ...await original<typeof import('./ReplyRefChips.js')>(),
  IssueRefChip: ({ children }: { children: React.ReactNode }) => { chipRenders.count += 1; return <>{children}</>; },
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => { act(() => root?.unmount()); root = undefined; chipRenders.count = 0; });

function mount(text: string, topics = false, doc = false) {
  const el = document.createElement('div');
  root = createRoot(el);
  const set = (t: string, appendFrom?: number) => act(() => root!.render(<Markdown appendFrom={appendFrom} text={t} topics={topics} doc={doc} />));
  set(text);
  return { el, set };
}

describe('streaming markdown', () => {
  it('animates only appended source across formatting changes and consecutive batches', () => {
    const { el, set } = mount('History stays.\n\n**Build');
    const first = el.firstElementChild!.firstElementChild;
    expect(el.querySelector('.live-text-append')).toBeNull();
    const closed = 'History stays.\n\n**Build passed**';
    set(closed, 'History stays.\n\n**Build'.length);
    const fresh = el.querySelector('strong .live-text-append');
    expect(fresh?.textContent).toBe(' passed');
    set(closed + ' today', closed.length);
    expect(el.querySelector('strong .live-text-append')).toBe(fresh);
    expect(el.querySelectorAll('.live-text-append')[1]?.textContent).toBe(' today');
    expect(el.firstElementChild!.firstElementChild).toBe(first);
    set('Replacement');
    expect(el.querySelector('.live-text-append')).toBeNull();
  });

  it('keeps code formatting and fades only the new fence body, not its controls', () => {
    const code = '```text\nprior';
    const { el, set } = mount(code);
    set(code + ' work', code.length);
    expect(el.querySelector('pre code .live-text-append')?.textContent).toBe(' work');
    expect(el.querySelector('button .live-text-append')).toBeNull();
  });

  it('does not re-render a finished block when a delta lands in the last one', () => {
    const { set } = mount('First block fixed in #123.\n\nSecond block');
    expect(chipRenders.count).toBe(1);
    set('First block fixed in #123.\n\nSecond block grows');
    set('First block fixed in #123.\n\nSecond block grows more');
    expect(chipRenders.count).toBe(1);
  });

  it('keeps finished blocks still with topics on, where evidence is derived from the whole text', () => {
    const { set } = mount('Done in #7.\n\nNext', true);
    expect(chipRenders.count).toBe(1);
    set('Done in #7.\n\nNext step');
    set('Done in #7.\n\nNext step and more');
    expect(chipRenders.count).toBe(1);
  });

  it('re-renders a block whose own source changed', () => {
    const { set } = mount('Fixed in #123');
    set('Fixed in #123, and #124');
    expect(chipRenders.count).toBeGreaterThan(1);
  });

  it('shows a mermaid fence as code while it is open and as a diagram once it closes', () => {
    const open = 'Intro\n\n```mermaid\ngraph TD\n  A-->B';
    const { el, set } = mount(open);
    expect(el.querySelector('[data-code-block]')?.textContent).toContain('graph TD');
    set(`${open}\n\`\`\`\n`);
    expect(el.querySelector('[data-code-block]')).toBeNull();
  });
});

const rows = Array.from({ length: 11 }, (_, i) => `  row ${i + 1}`);
const fenced = (body: string) => `\`\`\`text\n${body}\n\`\`\``;

describe('compact chat code previews', () => {
  it('only adds a scroll region and disclosure above ten visible lines', () => {
    const { el, set } = mount(fenced(`\n${rows.slice(0, 10).join('\n')}\n  \n`));
    expect(el.querySelector('code')?.textContent).toBe(rows.slice(0, 10).join('\n'));
    expect(el.querySelector('[aria-expanded]')).toBeNull();
    set(fenced(rows.join('\n')));
    const button = el.querySelector<HTMLButtonElement>('[aria-expanded]')!;
    const pre = el.querySelector('pre')!;
    expect(button.getAttribute('aria-controls')).toBe(pre.id);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(pre.tabIndex).toBe(0);
    expect(pre.classList.contains('code-preview-scroll')).toBe(true);
    expect(pre.textContent).toBe(rows.join('\n'));
    act(() => button.click());
    expect(button.textContent).toBe('Collapse');
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(pre.classList.contains('code-preview-scroll')).toBe(false);
    act(() => button.click());
    expect(pre.classList.contains('code-preview-scroll')).toBe(true);
  });

  it('hides only edge rows on screen and copies the whole snippet', async () => {
    const code = `\n  one  \n\n  two\n  \n`;
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    vi.useFakeTimers();
    try {
      const { el } = mount(fenced(code));
      expect(el.querySelector('code')?.textContent).toBe('  one  \n\n  two');
      await act(async () => el.querySelector<HTMLButtonElement>('[title="Copy code"]')!.click());
      expect(writeText).toHaveBeenCalledWith(code);
      act(() => vi.runAllTimers());
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('does not fold code in a document preview', () => {
    const code = `\n${rows.join('\n')}\n`;
    const { el } = mount(fenced(code), false, true);
    expect(el.querySelector('pre')?.textContent).toBe(code);
    expect(el.querySelector('[aria-expanded]')).toBeNull();
  });
});
