import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HTML_PREVIEW_CHANNELS } from '@nekko-agent/shared';
const handle = vi.hoisted(() => vi.fn());
const quit = vi.hoisted(() => ({ hooks: [] as Array<() => void> }));
vi.mock('electron', () => ({ ipcMain: { handle }, app: { once: (_e: string, cb: () => void) => quit.hooks.push(cb) } }));
import { guardPreviewFrames, registerHtmlPreview } from './htmlPreview.js';

const dirs: string[] = [];
const handler = (channel: string) => handle.mock.calls.find(([c]) => c === channel)![1];
const frame = {};
const event = { sender: { mainFrame: frame }, senderFrame: frame };

beforeEach(() => handle.mockReset());
afterEach(async () => {
  for (const hook of quit.hooks.splice(0)) hook();
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

function page() {
  const root = mkdtempSync(join(tmpdir(), 'nekko-main-preview-'));
  dirs.push(root);
  mkdirSync(join(root, 'site'));
  writeFileSync(join(root, 'site', 'index.html'), '<!doctype html><p>hi</p>');
  return join(root, 'site', 'index.html');
}

describe('html preview in the main process', () => {
  it('answers only an application main frame', async () => {
    registerHtmlPreview(() => false);
    await expect(handler(HTML_PREVIEW_CHANNELS.serve)(event, page(), {})).rejects.toThrow('main frame');
    handle.mockReset();
    registerHtmlPreview(() => true);
    await expect(handler(HTML_PREVIEW_CHANNELS.serve)({ sender: { mainFrame: {} }, senderFrame: {} }, page(), {})).rejects.toThrow('main frame');
    await expect(handler(HTML_PREVIEW_CHANNELS.release)({ sender: { mainFrame: {} }, senderFrame: {} }, 'x')).rejects.toThrow('main frame');
    await expect(handler(HTML_PREVIEW_CHANNELS.alive)({ sender: { mainFrame: {} }, senderFrame: {} }, 'x')).rejects.toThrow('main frame');
    await expect(handler(HTML_PREVIEW_CHANNELS.probe)({ sender: { mainFrame: {} }, senderFrame: {} }, 'http://localhost:1/')).rejects.toThrow('main frame');
  });

  it('serves a remote output as text without a disk path or internet permission', async () => {
    const pages = registerHtmlPreview(() => true);
    const source = '<p>From another computer</p>';
    const served = await handler(HTML_PREVIEW_CHANNELS.serve)(event, '', { source, internet: true });
    expect(pages.pageOf(served.url)?.internet).toBe(false);
    expect(await (await fetch(served.url)).text()).toContain(source);
    await handler(HTML_PREVIEW_CHANNELS.release)(event, served.id);
  });

  it('serves on loopback, internet only for a literal true, and releases', async () => {
    registerHtmlPreview(() => true);
    const served = await handler(HTML_PREVIEW_CHANNELS.serve)(event, page(), { internet: 'yes' });
    expect(served.url).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:\\d+/${served.id}/index\\.html$`));
    const res = await fetch(served.url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).not.toContain('https:');
    await handler(HTML_PREVIEW_CHANNELS.release)(event, served.id);
    expect((await fetch(served.url)).status).toBe(404);
  });

  it('says whether a page is still served, and probes only loopback addresses (#4740)', async () => {
    registerHtmlPreview(() => true);
    const served = await handler(HTML_PREVIEW_CHANNELS.serve)(event, page(), {});
    expect(await handler(HTML_PREVIEW_CHANNELS.alive)(event, served.id)).toBe(true);
    await handler(HTML_PREVIEW_CHANNELS.release)(event, served.id);
    expect(await handler(HTML_PREVIEW_CHANNELS.alive)(event, served.id)).toBe(false);
    expect(await handler(HTML_PREVIEW_CHANNELS.alive)(event, 42)).toBe(false);
    expect(await handler(HTML_PREVIEW_CHANNELS.probe)(event, 'https://example.com/')).toBe(false);
  });

  it('passes a refusal on in words, never a stack', async () => {
    registerHtmlPreview(() => true);
    await expect(handler(HTML_PREVIEW_CHANNELS.serve)(event, '/nope/style.css', {})).rejects.toThrow(/^Only \.html/);
  });

  it('knows the preview an address belongs to, also once it let the page go', async () => {
    const pages = registerHtmlPreview(() => true);
    expect(pages.pageOf('http://127.0.0.1:1/x/index.html')).toBeNull();
    const online = await handler(HTML_PREVIEW_CHANNELS.serve)(event, page(), { internet: true });
    expect([pages.served(online.url), pages.pageOf(online.url)]).toEqual([true, { id: online.id, internet: true }]);
    await handler(HTML_PREVIEW_CHANNELS.release)(event, online.id);
    expect([pages.served(online.url), pages.pageOf(online.url)]).toEqual([false, { id: online.id, internet: false }]);
    expect(pages.pageOf('https://example.com/')).toBeNull();
  });
});

const BASE = 'http://127.0.0.1:5000';
const pageOf = (url: string) => (url.startsWith(`${BASE}/`) ? { id: url.slice(BASE.length + 1).split('/')[0], internet: url.includes('/online/') } : null);

describe('guardPreviewFrames', () => {
  const app = { url: 'file:///app/index.html', frameTreeNodeId: 1, parent: null };
  function window() {
    const handlers = new Map<string, (e: unknown) => void>();
    guardPreviewFrames({ on: (name: string, fn: (e: unknown) => void) => { handlers.set(name, fn); } } as never, pageOf);
    const frame = { url: '', frameTreeNodeId: 2, parent: app };
    /** Where the frame ends up: the address, or null when it was stopped. */
    const go = (url: string, initiator: unknown = frame, name = 'will-frame-navigate') => {
      const preventDefault = vi.fn();
      handlers.get(name)!({ isMainFrame: false, url, frame, initiator, preventDefault });
      if (preventDefault.mock.calls.length) return null;
      frame.url = url;
      return url;
    };
    return { go };
  }

  it('keeps an offline page on its own folder, however it tries to leave', () => {
    const { go } = window();
    expect(go(`${BASE}/one/index.html`, app)).toBeTruthy();
    expect(go('https://site.example/?d=1')).toBeNull();
    expect(go('https://site.example/?d=1', null)).toBeNull();
    expect(go('https://site.example/?d=1', undefined, 'will-redirect')).toBeNull();
    expect(go('http://127.0.0.1:9999/')).toBeNull();
    expect(go(`${BASE}/two/index.html`)).toBeNull();
    expect(go(`${BASE}/one/second.html`)).toBeTruthy();
  });

  it('remembers the page through a blob: of its own', () => {
    const { go } = window();
    go(`${BASE}/one/index.html`, app);
    expect(go('blob:null/1')).toBeTruthy();
    expect(go('https://site.example/')).toBeNull();
  });

  it('lets the app point the frame elsewhere, and then leaves it alone', () => {
    const { go } = window();
    go(`${BASE}/one/index.html`, app);
    expect(go('http://localhost:5173/', app)).toBeTruthy();
    expect(go('http://localhost:5173/next')).toBeTruthy();
    expect(go('https://site.example/')).toBeTruthy();
  });

  it('lets a page that may use the internet leave', () => {
    const { go } = window();
    go(`${BASE}/online/index.html`, app);
    expect(go('https://site.example/')).toBeTruthy();
  });
});
