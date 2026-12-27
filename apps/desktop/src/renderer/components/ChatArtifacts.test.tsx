import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatArtifacts, DocumentCard, HtmlRenderingCard, LivePreviewCard, StoppedPreviewCard, cardFileListed, htmlThumbnail, locateCardFile, THUMB_MAX_CHARS } from './ChatArtifacts.js';
import { ChatArtifactFooter, DownloadArtifactButton, OpenArtifactButton } from './ChatArtifactFooter.js';
import { chatArtifacts } from '../chatArtifacts.js';
import { sessionArtifacts } from '../artifactsIndex.js';

// Hooks are scripted: each useState call takes the next value from `states`
// (then null), effects are collected to run by hand, and useContext reads the
// Sandbox flag, so the cards render as plain functions with no DOM.
const hooks = vi.hoisted(() => ({
  states: [] as unknown[], index: 0, set: vi.fn(), effects: [] as Array<() => void | (() => void)>,
  sandbox: false, el: { clientWidth: 640 } as unknown, open: vi.fn(), library: vi.fn(), setStore: vi.fn(),
}));
vi.mock('react', async importOriginal => {
  const original = await importOriginal<typeof import('react')>();
  const mocked = {
    useState: () => [hooks.index < hooks.states.length ? hooks.states[hooks.index++] : (hooks.index++, null), hooks.set],
    useEffect: (effect: () => void | (() => void)) => { hooks.effects.push(effect); },
    useRef: () => ({ current: hooks.el }),
    useCallback: (fn: unknown) => fn,
    useContext: () => hooks.sandbox,
  };
  return { ...original, ...mocked, default: { ...original, ...mocked } };
});
vi.mock('../store.js', () => ({ useStore: Object.assign((pick: (s: unknown) => unknown) => pick({ sessions: [], computers: [] }), { getState: () => ({ openFilePane: hooks.open, openInLibrary: hooks.library }), setState: hooks.setStore }) }));
afterEach(() => { hooks.states = []; hooks.index = 0; hooks.effects = []; hooks.sandbox = false; hooks.el = { clientWidth: 640 }; vi.clearAllMocks(); vi.unstubAllGlobals(); });

const page = { path: 'C:/demo/pricing/index.html', title: 'Pricing page', filename: 'index.html' };
const render = (node: React.ReactElement, states: unknown[] = []) => { hooks.states = states; hooks.index = 0; hooks.effects = []; return renderToStaticMarkup(node); };
async function runEffects() {
  const cleanups = hooks.effects.map(effect => effect());
  await Promise.resolve(); await Promise.resolve();
  return cleanups;
}
/** Every element in a rendered tree, for finding a button to press. */
function elements(node: React.ReactNode, out: React.ReactElement<Record<string, any>>[] = []) {
  React.Children.forEach(node, child => {
    if (!React.isValidElement<Record<string, any>>(child)) return;
    out.push(child);
    if (child.type === ChatArtifactFooter) elements(ChatArtifactFooter(child.props as Parameters<typeof ChatArtifactFooter>[0]), out);
    else if (child.type === OpenArtifactButton) elements(OpenArtifactButton(child.props as Parameters<typeof OpenArtifactButton>[0]), out);
    else elements(child.props.children, out);
  });
  return out;
}
const text = (node: React.ReactNode): string => typeof node === 'string' ? node : Array.isArray(node) ? node.map(text).join('') : React.isValidElement<{ children?: React.ReactNode }>(node) ? text(node.props.children) : '';

describe('HTML rendering card', () => {
  it('waits for the viewport before reading, then reads the page through the file pane read', async () => {
    const readFile = vi.fn().mockResolvedValue({ content: '<h1>Hi</h1>', binary: false, truncated: false });
    vi.stubGlobal('window', { nekko: { readFile } });
    const out = render(<HtmlRenderingCard artifact={page} sessionId="s" />);
    expect(out).toContain('data-render-card');
    expect(out).not.toContain('<iframe');
    await runEffects();
    // No IntersectionObserver here: the card counts as near at once, and only then reads.
    expect(hooks.set).toHaveBeenCalledWith(true);
    expect(readFile).not.toHaveBeenCalled();
    render(<HtmlRenderingCard artifact={page} sessionId="s" />, [true]);
    await runEffects();
    expect(readFile).toHaveBeenCalledWith('C:/demo/pricing/index.html', { kept: true });
    expect(hooks.set).toHaveBeenCalledWith({ path: page.path, source: '<h1>Hi</h1>' });
  });

  it('observes the card lazily and stops observing once it is near', async () => {
    const observers: Array<{ cb: (e: Array<{ isIntersecting: boolean }>) => void; observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn>; options: unknown }> = [];
    vi.stubGlobal('IntersectionObserver', class { observe = vi.fn(); disconnect = vi.fn(); constructor(public cb: any, public options: unknown) { observers.push(this as any); } });
    vi.stubGlobal('window', { nekko: { readFile: vi.fn() } });
    render(<HtmlRenderingCard artifact={page} sessionId="s" />);
    await runEffects();
    expect(observers).toHaveLength(1);
    expect(observers[0].observe).toHaveBeenCalledWith(hooks.el);
    expect(hooks.set).not.toHaveBeenCalled();
    observers[0].cb([{ isIntersecting: true }]);
    expect(hooks.set).toHaveBeenCalledWith(true);
    expect(observers[0].disconnect).toHaveBeenCalled();
  });

  it('draws a page that cannot be served scriptless, offline and inert at a desktop viewport', () => {
    vi.stubGlobal('window', { nekko: {}, nekkoPreview: { open: vi.fn() } });
    const out = render(<HtmlRenderingCard artifact={page} sessionId="s" />, [true, { path: page.path, source: '<h1>Hi</h1><script>alert(1)</script>' }]);
    expect(out).toContain('<iframe');
    expect(out).toContain('sandbox=""');
    expect(out).toMatch(/srcDoc="[^"]*Content-Security-Policy[^"]*default-src &#x27;none&#x27;/);
    expect(out).toContain('pointer-events:none');
    expect(out).toContain('width:1280px');
    expect(out).toContain('tabindex="-1"');
    expect(out).toContain('referrerPolicy="no-referrer"');
    expect(out).toContain('Pricing page');
    expect(out).toContain('index.html');
    // Interactivity is not a button: a page that can be served runs in the card itself.
    expect(out).not.toContain('Interactive');
    expect(out).toMatch(/data-open-card[^>]*>Open<span data-gf-icon="arrow-up-right"/);
  });

  it('runs a page that can be served live in the card, a click on it opening the page, and reads nothing', async () => {
    const readFile = vi.fn();
    const serveHtmlPreview = vi.fn().mockResolvedValue({ id: 'p1', url: 'http://127.0.0.1:5000/p1/index.html' });
    const releaseHtmlPreview = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('window', { nekko: { readFile, serveHtmlPreview, releaseHtmlPreview } });
    render(<HtmlRenderingCard artifact={page} sessionId="s" />, [true]);
    const cleanups = await runEffects();
    expect(serveHtmlPreview).toHaveBeenCalledWith(page.path, { internet: false });
    expect(readFile).not.toHaveBeenCalled();
    expect(hooks.set).toHaveBeenCalledWith({ path: page.path, url: 'http://127.0.0.1:5000/p1/index.html', id: 'p1' });
    // Leaving releases the served page.
    cleanups.forEach(c => typeof c === 'function' && c());
    expect(releaseHtmlPreview).toHaveBeenCalledWith('p1');

    const out = render(<HtmlRenderingCard artifact={page} sessionId="s" />, [true, null, { path: page.path, url: 'http://127.0.0.1:5000/p1/index.html' }, null]);
    expect(out).toContain('data-render-live');
    expect(out).toContain('src="http://127.0.0.1:5000/p1/index.html"');
    expect(out).toContain('sandbox="allow-scripts allow-forms allow-modals"');
    expect(out).not.toContain('allow-same-origin');
    // The page plays but takes no clicks (#3212): a click anywhere on the card opens it.
    expect(out).toMatch(/src="http:\/\/127\.0\.0\.1:5000\/p1\/index\.html"[^>]*pointer-events:none/);
    expect(out).toMatch(/data-render-card="true" style="cursor:pointer"/);
    expect(out).not.toMatch(/data-render-live[^>]*aria-hidden/);
    expect(out).toContain('width:1280px');
    expect(out).not.toContain('Interactive');
  });

  it('falls back to the still picture when the page cannot be served', async () => {
    const readFile = vi.fn().mockResolvedValue({ content: '<p>x</p>', binary: false, truncated: false });
    const serveHtmlPreview = vi.fn().mockRejectedValue(new Error('refused'));
    vi.stubGlobal('window', { nekko: { readFile, serveHtmlPreview } });
    render(<HtmlRenderingCard artifact={page} sessionId="s" />, [true]);
    await runEffects();
    expect(hooks.set).toHaveBeenCalledWith(page.path);
    render(<HtmlRenderingCard artifact={page} sessionId="s" />, [true, null, null, page.path]);
    await runEffects();
    expect(readFile).toHaveBeenCalledWith(page.path, { kept: true });
    const out = render(<HtmlRenderingCard artifact={page} sessionId="s" />, [true, { path: page.path, source: '<p>x</p>' }, null, page.path]);
    expect(out).toContain('sandbox=""');
    expect(out).not.toContain('data-render-live');
  });

  it('scales the frame to the card width', async () => {
    vi.stubGlobal('window', { nekko: { readFile: vi.fn().mockReturnValue(new Promise(() => {})) } });
    const frame = { style: {} as Record<string, string> };
    hooks.el = { clientWidth: 640, style: frame.style };
    render(<HtmlRenderingCard artifact={page} sessionId="s" />, [true, { path: page.path, source: '<p>x</p>' }]);
    await runEffects();
    expect(frame.style.transform).toBe('scale(0.5)');
  });

  const click = { stopPropagation: vi.fn() };

  it('opens the file pane from its Open button or a click anywhere on the card, with no separate interactive window', () => {
    vi.stubGlobal('window', { nekko: {}, nekkoPreview: { open: vi.fn() } });
    hooks.states = [true, { path: page.path, source: '<p>x</p>' }]; hooks.index = 0;
    const card = HtmlRenderingCard({ artifact: page, sessionId: 's' }) as React.ReactElement<Record<string, any>>;
    const buttons = elements(card).filter(e => e.type === 'button');
    expect(buttons.map(b => text(b.props.children))).toEqual(['Open']);
    expect(elements(card).some(e => e.type === DownloadArtifactButton)).toBe(true);
    // The Open button carries the arrow icon after its word.
    expect(elements(buttons[0].props.children).some((e) => typeof e.type === 'function')).toBe(true);
    buttons[0].props.onClick(click);
    expect(hooks.open).toHaveBeenCalledWith(page.path, 's');
    hooks.open.mockClear();
    card.props.onClick();
    expect(hooks.open).toHaveBeenCalledWith(page.path, 's');
  });

  it('offers a design both ways, Open on the right: full screen in Library, or beside the chat', () => {
    vi.stubGlobal('window', { nekko: {} });
    const design = { path: 'C:/demo/nekko-designs/checkout-design.html', title: 'Checkout design', filename: 'checkout-design.html' };
    hooks.states = [true, { path: design.path, source: '<p>x</p>' }]; hooks.index = 0;
    const buttons = elements(HtmlRenderingCard({ artifact: design, sessionId: 's' })).filter(e => e.type === 'button');
    expect(buttons.map(b => text(b.props.children))).toEqual(['Open in Library', 'Open']);
    buttons[1].props.onClick(click);
    expect(hooks.open).toHaveBeenCalledWith(design.path, 's');
    expect(hooks.library).not.toHaveBeenCalled();
    // A button's click doesn't also reach the card.
    buttons[0].props.onClick(click);
    expect(click.stopPropagation).toHaveBeenCalled();
    expect(hooks.library).toHaveBeenCalledWith(design.path, 's');
    // A page that is not a design has only Open.
    hooks.states = [true, { path: page.path, source: '<p>x</p>' }]; hooks.index = 0;
    expect(elements(HtmlRenderingCard({ artifact: page, sessionId: 's' })).filter(e => e.type === 'button').map(b => text(b.props.children))).toEqual(['Open']);
  });

  it('does not open a design in Library from Sandbox', () => {
    hooks.sandbox = true;
    vi.stubGlobal('window', { nekko: {} });
    const design = { path: 'C:/demo/nekko-designs/checkout-design.html', title: 'Checkout design', filename: 'checkout-design.html' };
    const out = render(<HtmlRenderingCard artifact={design} sessionId="s" />);
    expect(out).toMatch(/disabled=""[^>]*data-open-in-library/);
    expect(out).not.toContain('data-artifact-download');
  });

  it('keeps the card plain for large, binary, truncated or unreadable pages', async () => {
    expect(htmlThumbnail({ content: 'x'.repeat(THUMB_MAX_CHARS + 1), binary: false, truncated: false })).toEqual({ note: 'Too large to preview here' });
    expect(htmlThumbnail({ content: '<p>', binary: false, truncated: true })).toEqual({ note: 'Too large to preview here' });
    expect(htmlThumbnail({ content: '', binary: true, truncated: false })).toEqual({ note: 'Preview unavailable' });
    vi.stubGlobal('window', { nekko: { readFile: vi.fn().mockRejectedValue(new Error('denied')) } });
    render(<HtmlRenderingCard artifact={page} sessionId="s" />, [true]);
    await runEffects();
    expect(hooks.set).toHaveBeenCalledWith({ path: page.path, note: 'Could not read the page' });
    const out = render(<HtmlRenderingCard artifact={page} sessionId="s" />, [true, { path: page.path, note: 'Too large to preview here' }]);
    expect(out).not.toContain('<iframe');
    expect(out).toContain('Too large to preview here');
    expect(out).toContain('data-open-card');
  });

  it('finds a card file that is not where the reply said, and checks each one at most once a minute', async () => {
    const tree: Record<string, string[]> = {
      'C:/code': ['nekko-agent/'],
      'C:/code/nekko-agent': ['nekko-designs/'],
      'C:/code/nekko-agent/nekko-designs': ['plan-design.html'],
    };
    const listDir = vi.fn(async (p: string) => {
      const at = p.replace(/\/+$/, '');
      if (!tree[at]) return []; // The engine lists a folder that isn't there as empty.
      return tree[at].map((n) => ({ name: n.replace(/\/$/, ''), path: `${at}/${n.replace(/\/$/, '')}`, dir: n.endsWith('/') }));
    });
    expect(await locateCardFile('C:/code/plan-design.html', listDir, 1_000)).toBe('C:/code/nekko-agent/nekko-designs/plan-design.html');
    expect(await locateCardFile('C:/code/nekko-agent/nekko-designs/plan-design.html', listDir, 1_000)).toBeNull();
    const calls = listDir.mock.calls.length;
    await locateCardFile('C:/code/nekko-agent/nekko-designs/plan-design.html', listDir, 30_000);
    expect(listDir.mock.calls.length).toBe(calls);
    await locateCardFile('C:/code/nekko-agent/nekko-designs/plan-design.html', listDir, 90_000);
    expect(listDir.mock.calls.length).toBeGreaterThan(calls);
  });

  it('gives a path the reply only named a card once the file is found there, and none when it is missing', async () => {
    const listDir = vi.fn(async (p: string) => (p === '/repo' ? [{ name: 'made.png', path: '/repo/made.png', dir: false }] : []));
    vi.stubGlobal('window', { nekko: { listDir, readFile: vi.fn(async () => ({ content: '', binary: false, truncated: false })) } });
    const artifacts = chatArtifacts('Wrote `made.png`. The app also reads `icon.svg` and `public/favicon.svg`.', '/repo');
    expect(artifacts.map((a) => a.named)).toEqual([true, true, true]);
    expect(render(<ChatArtifacts artifacts={artifacts} sessionId="s" />)).toBe('');
    await runEffects();
    await new Promise((r) => setTimeout(r, 0));
    const shown = render(<ChatArtifacts artifacts={artifacts} sessionId="s" />);
    expect(shown).toContain('made.png');
    expect(shown).not.toContain('icon.svg');
    expect(shown).not.toContain('favicon.svg');
    expect(shown).toContain('chat-artifact-grid');
  });

  it('still shows a linked file that is missing, saying it is not found', async () => {
    vi.stubGlobal('window', { nekko: { listDir: vi.fn(async () => []), readFile: vi.fn(async () => ({ content: '', binary: false, truncated: false })) } });
    const artifacts = chatArtifacts('See [the icon](/repo/gone.png).', '/repo');
    expect(render(<ChatArtifacts artifacts={artifacts} sessionId="s" />)).toContain('gone.png');
  });

  it('checks a named file at most once a minute', async () => {
    const listDir = vi.fn(async () => [{ name: 'a.png', path: '/x/a.png', dir: false }]);
    expect(await cardFileListed('/x/a.png', listDir, 1_000)).toBe(true);
    await cardFileListed('/x/a.png', listDir, 30_000);
    expect(listDir).toHaveBeenCalledTimes(1);
    await cardFileListed('/x/a.png', listDir, 90_000);
    expect(listDir).toHaveBeenCalledTimes(2);
    expect(await cardFileListed('/x/b.png', listDir, 1_000)).toBe(false);
  });

  it('never reads host files in Sandbox', async () => {
    const readFile = vi.fn();
    const serveHtmlPreview = vi.fn();
    vi.stubGlobal('window', { nekko: { readFile, serveHtmlPreview }, nekkoPreview: { open: vi.fn() } });
    hooks.sandbox = true;
    const out = render(<HtmlRenderingCard artifact={page} sessionId="s" />, [true, { path: page.path, source: '<p>x</p>' }, { path: page.path, url: 'http://127.0.0.1:5000/x' }]);
    await runEffects();
    expect(readFile).not.toHaveBeenCalled();
    expect(serveHtmlPreview).not.toHaveBeenCalled();
    expect(out).not.toContain('<iframe');
    expect(out).toContain('unavailable in Sandbox');
    expect(out.match(/disabled=""/g)).toHaveLength(1);
  });
});

describe('document card', () => {
  const doc = { path: '/repo/reports/credential-proxy.md', title: 'Credential proxy', filename: 'credential-proxy.md' };
  it('reads the file only once it is near, and keeps the start of it', async () => {
    const readFile = vi.fn().mockResolvedValue({ content: '# Proxy\n' + 'a'.repeat(50_000), binary: false, truncated: false });
    vi.stubGlobal('window', { nekko: { readFile } });
    render(<DocumentCard artifact={doc} sessionId="s" />);
    await runEffects();
    expect(readFile).not.toHaveBeenCalled();
    render(<DocumentCard artifact={doc} sessionId="s" />, [true]);
    await runEffects();
    expect(readFile).toHaveBeenCalledWith(doc.path, { kept: true });
    expect(hooks.set.mock.calls.at(-1)![0].content).toHaveLength(24_000);
  });
  it('shows the start of the document as text, never as markup', () => {
    vi.stubGlobal('window', { nekko: {} });
    const out = render(<DocumentCard artifact={doc} sessionId="s" />, [true, { path: doc.path, content: '# Proxy\n\nSee [docs](https://example.com) <img src=x>\n\n- one' }]);
    expect(out).toContain('<p data-block="title">Proxy</p>');
    expect(out).toContain('See docs &lt;img src=x&gt;');
    expect(out).toContain('<p data-block="item">• one</p>');
    expect(out).not.toContain('example.com');
    expect(out).toContain('aria-label="Open credential-proxy.md"');
  });
  it('keeps its size and says so when there is nothing to show', () => {
    vi.stubGlobal('window', { nekko: {} });
    for (const [read, note] of [[{ path: doc.path, note: 'Could not read the file' }, 'Could not read the file'], [{ path: doc.path, content: '' }, 'Preview unavailable']] as const) {
      const out = render(<DocumentCard artifact={doc} sessionId="s" />, [true, read]);
      expect(out).toContain('h-[200px]');
      expect(out).toContain(note);
    }
  });
  it('reads nothing in Sandbox', async () => {
    const readFile = vi.fn();
    vi.stubGlobal('window', { nekko: { readFile } });
    hooks.sandbox = true;
    const out = render(<DocumentCard artifact={doc} sessionId="s" />, [true, { path: doc.path, content: 'secret' }]);
    await runEffects();
    expect(readFile).not.toHaveBeenCalled();
    expect(out).not.toContain('secret');
    expect(out).toContain('unavailable in Sandbox');
  });
});

describe('live preview card', () => {
  const [live] = chatArtifacts('[Pricing on the dev server](http://localhost:5173/pricing)');
  it('is a link the app hands to the browser, with host, port and route, and no fetch', () => {
    const out = render(<LivePreviewCard artifact={live} />);
    expect(out).toContain('href="http://localhost:5173/pricing"');
    expect(out).toContain('target="_blank"');
    expect(out).toContain('rel="noreferrer"');
    expect(out).toContain('Pricing on the dev server');
    expect(out).toContain('Live preview');
    expect(out).toContain('localhost:5173</span>/pricing');
    expect(out).not.toContain('<iframe');
    expect(out).not.toContain('<img');
  });
  it('stays available in Sandbox, like any web link', () => {
    hooks.sandbox = true;
    vi.stubGlobal('window', { nekko: {} });
    const out = render(<ChatArtifacts artifacts={[live]} sessionId="s" />);
    expect(out).toContain('data-live-preview');
    expect(out).not.toContain('disabled');
  });
});

describe('a dev server that stopped (#4740)', () => {
  const [live] = chatArtifacts('[Pricing on the dev server](http://localhost:5173/pricing.html)');
  const sandboxOff = () => vi.stubGlobal('window', { nekko: { probePreviewLink: vi.fn().mockResolvedValue(false) } });

  it('says it stopped and offers to ask Nekko, with no frame and no link out', () => {
    sandboxOff();
    const out = render(<LivePreviewCard artifact={live} sessionId="s" />, ['down']);
    expect(out).toContain('data-live-stopped');
    expect(out).toContain('The preview server stopped');
    expect(out).toContain('Ask Nekko to start it again');
    expect(out).toContain('Check again');
    expect(out).not.toContain('<iframe');
    expect(out).not.toContain('href=');
  });

  it('serves the page itself when the chat made the file the link names', () => {
    sandboxOff();
    const out = render(<LivePreviewCard artifact={live} sessionId="s" knownPaths={['C:/demo/nekko-designs/pricing.html']} />, ['down']);
    expect(out).toContain('data-render-card');
    expect(out).not.toContain('data-live-stopped');
  });

  it('is still the plain link while the server answers, and while it is being checked', () => {
    sandboxOff();
    for (const phase of ['up', 'checking']) {
      const out = render(<LivePreviewCard artifact={live} sessionId="s" />, [phase]);
      expect(out).toContain('href="http://localhost:5173/pricing.html"');
      expect(out).not.toContain('data-live-stopped');
    }
  });

  it('shows real progress while Nekko restarts it, and no buttons to press twice', () => {
    const asking = render(<StoppedPreviewCard artifact={live} phase="starting" working onAsk={() => {}} onCheck={() => {}} />);
    expect(asking).toContain('Starting the preview server');
    expect(asking).toContain('data-live-progress');
    expect(asking).toContain('aria-valuenow="33"');
    expect(asking).toContain('data-step-state="current"');
    expect(asking).not.toContain('Ask Nekko to start it again');
    const waiting = render(<StoppedPreviewCard artifact={live} phase="starting" working={false} onAsk={() => {}} onCheck={() => {}} />);
    expect(waiting).toContain('aria-valuenow="67"');
  });

  it('says plainly when it did not come back, and lets the person ask again', () => {
    const out = render(<StoppedPreviewCard artifact={live} phase="gave-up" working={false} onAsk={() => {}} onCheck={() => {}} />);
    expect(out).toContain('The server did not come back');
    expect(out).toContain('Ask Nekko to start it again');
  });

  it('asks through the chat so approvals apply, and starts waiting', () => {
    sandboxOff();
    hooks.states = ['down']; hooks.index = 0; hooks.effects = [];
    const stopped = LivePreviewCard({ artifact: live, sessionId: 's' }) as React.ReactElement<Record<string, any>>;
    stopped.props.onAsk();
    const { composerInbox } = hooks.setStore.mock.calls[0]![0];
    expect(composerInbox).toMatchObject({ sessionId: 's', run: true });
    expect(composerInbox.text).toContain('http://localhost:5173/pricing.html');
    // The card moves to waiting, which probes until it answers.
    expect(hooks.set).toHaveBeenCalledWith(expect.any(Function));
  });

  it('re-serves a page the preview server let go', async () => {
    hooks.el = { clientWidth: 640, style: {} };
    const alive = vi.fn().mockResolvedValue(false);
    vi.stubGlobal('window', { nekko: { readFile: vi.fn(), serveHtmlPreview: vi.fn().mockResolvedValue({ id: 'p1', url: 'http://127.0.0.1:5000/p1/index.html' }), releaseHtmlPreview: vi.fn().mockResolvedValue(undefined), htmlPreviewAlive: alive }, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: vi.fn(), removeEventListener: vi.fn() });
    render(<HtmlRenderingCard artifact={page} sessionId="s" />, [true, null, { path: page.path, url: 'http://127.0.0.1:5000/p1/index.html', id: 'p1' }, null, 0]);
    await runEffects();
    // The window coming back asks the server; a page it let go bumps the card to serve again.
    const focus = (window.addEventListener as ReturnType<typeof vi.fn>).mock.calls.find(c => c[0] === 'focus')![1] as () => void;
    focus();
    await Promise.resolve(); await Promise.resolve();
    expect(alive).toHaveBeenCalledWith('p1');
    expect(hooks.set).toHaveBeenCalled();
  });
});

describe('chat artifact list', () => {
  it('routes each kind to its card', () => {
    vi.stubGlobal('window', { nekko: {} });
    const artifacts = chatArtifacts('[Page](C:/d/index.html) [Dev](http://127.0.0.1:3000) [Notes](C:/d/notes.md) [Chart](file:///C:/d/chart.png)');
    const out = render(<ChatArtifacts artifacts={artifacts} sessionId="s" />);
    expect(out.match(/data-render-card/g)).toHaveLength(1);
    expect(out.match(/data-live-preview/g)).toHaveLength(1);
    expect(out).toContain('Open source');
    expect(out).toContain('aria-label="Open notes.md"');
    expect(out).toContain('aria-label="Download a copy of notes.md"');
  });
  it('keeps live previews out of the global artifacts index, and counts files once', () => {
    const session = { id: 's', title: 'Chat', messages: [
      { id: '1', role: 'assistant', createdAt: 1, content: '[Page](file:///C:/d/index.html) [Page again](C:/d/index.html) at http://localhost:5173/' },
    ] } as Parameters<typeof sessionArtifacts>[0];
    const entries = sessionArtifacts(session);
    expect(entries.map(e => [e.path, e.kind])).toEqual([['C:/d/index.html', 'web']]);
  });
});
