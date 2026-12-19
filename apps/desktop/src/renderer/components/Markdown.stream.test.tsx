// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Markdown, MarkdownSandbox } from './Markdown.js';
import { ReplyArtifactCards } from '../replyCards.js';

const chipRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock('../store.js', () => ({ useStore: Object.assign((pick: (s: unknown) => unknown) => pick({}), { getState: () => ({}) }) }));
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

const htmlSource = '<!DOCTYPE html>\n<HTML lang="en">\n<body><h1>Design</h1></body>\n</HTML>';
const htmlFence = (source: string) => '```html\n' + source + '\n```';
const replyCards = { find: () => [], render: () => null };

function mountHtml(text: string, { doc = false, sandbox = false, persisted = true, appendFrom }: {
  doc?: boolean; sandbox?: boolean; persisted?: boolean; appendFrom?: number;
} = {}) {
  const el = document.createElement('div');
  root = createRoot(el);
  const set = (settled: boolean, from?: number) => act(() => root!.render(
    <MarkdownSandbox.Provider value={sandbox}>
      <ReplyArtifactCards.Provider value={settled ? replyCards : null}>
        <Markdown text={text} doc={doc} appendFrom={from} />
      </ReplyArtifactCards.Provider>
    </MarkdownSandbox.Provider>,
  ));
  set(persisted, appendFrom);
  return { el, set };
}

describe('fileless HTML previews', () => {
  it('shows a closed document in a static sandbox and keeps the source in a disclosure', () => {
    const { el } = mountHtml(htmlFence(htmlSource));
    const frame = el.querySelector('iframe')!;
    expect(frame.getAttribute('sandbox')).toBe('');
    expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(frame.getAttribute('src')).toBeNull();
    expect(frame.hasAttribute('inert')).toBe(true);
    expect(frame.srcdoc).toContain("default-src 'none'");
    expect(frame.srcdoc.endsWith(htmlSource)).toBe(true);
    const details = el.querySelector('details')!;
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')?.textContent).toBe('HTML source');
    expect(details.querySelector('pre')?.textContent).toBe(htmlSource);
    expect(details.querySelector('[title="Copy code"]')).not.toBeNull();
    expect(el.textContent).not.toContain('Open interactive preview');
  });

  it.each([
    ['fragment', htmlFence('<div>Example</div>')],
    ['doctype and fragment', htmlFence('<!doctype html><p>Example</p>')],
    ['missing root close', htmlFence('<html><body>Example</body>')],
    ['missing fence close', '```html\n' + htmlSource],
    ['inline opening marker', 'Example: ' + htmlFence(htmlSource)],
    ['inline closing marker', '```html\n' + htmlSource + '```'],
    ['closing marker with trailing text', htmlFence(htmlSource) + ' more'],
    ['another language', htmlFence(htmlSource).replace('```html', '```xml')],
  ])('keeps a %s as code', (_label, text) => {
    const { el } = mountHtml(text);
    expect(el.querySelector('iframe')).toBeNull();
    expect(el.querySelector('[data-code-block]')).not.toBeNull();
  });

  it.each([['Sandbox', { sandbox: true }], ['document', { doc: true }]])('keeps HTML fences as code in %s', (_label, options) => {
    const { el } = mountHtml(htmlFence(htmlSource), options);
    expect(el.querySelector('iframe')).toBeNull();
    expect(el.querySelector('pre')?.textContent).toBe(htmlSource);
  });

  it('waits for the reply to settle even after the full fence has arrived', () => {
    const { el, set } = mountHtml(htmlFence(htmlSource), { persisted: false });
    expect(el.querySelector('iframe')).toBeNull();
    expect(el.querySelector('pre')?.textContent).toBe(htmlSource);
    set(true, 0);
    expect(el.querySelector('iframe')).toBeNull();
    set(true);
    expect(el.querySelector('iframe')).not.toBeNull();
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
