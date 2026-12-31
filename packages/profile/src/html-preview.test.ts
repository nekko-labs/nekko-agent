import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CONTROL_SHIM, EDIT_SHIM, createHtmlPreviewServer, HtmlPreviewRefusal, MAX_SERVED_PAGES, previewPolicy, probeLoopbackLink, STORAGE_SHIM, withStorageShim, type HtmlPreviewServer } from './html-preview.js';

const dirs: string[] = [];
const servers: HtmlPreviewServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

function design() {
  const root = mkdtempSync(join(tmpdir(), 'nekko-preview-'));
  dirs.push(root);
  const site = join(root, 'site');
  mkdirSync(join(site, 'assets'), { recursive: true });
  mkdirSync(join(site, '.git'));
  writeFileSync(join(site, 'index.html'), '<!doctype html><html><head><link rel="stylesheet" href="assets/app.css"></head><body>Hi</body></html>');
  writeFileSync(join(site, 'assets', 'app.css'), 'body{color:red}');
  writeFileSync(join(site, 'assets', 'my file.js'), 'console.log(1)');
  writeFileSync(join(site, '.env'), 'SECRET=1');
  writeFileSync(join(site, '.git', 'config'), '[remote]');
  writeFileSync(join(site, 'server.key'), 'KEY');
  writeFileSync(join(site, 'notes.exe'), 'MZ');
  writeFileSync(join(root, 'outside.css'), 'body{}');
  return { root, site };
}

function server() {
  const s = createHtmlPreviewServer({ home: join(tmpdir(), 'nekko-not-home') });
  servers.push(s);
  return s;
}

const get = (port: number, path: string, method = 'GET') => fetch(`http://127.0.0.1:${port}${path}`, { method });
/** A request whose path is sent exactly as written (fetch would fold `..`). */
const raw = (port: number, path: string) => new Promise<number>((resolve, reject) => {
  request({ host: '127.0.0.1', port, path }, (res) => { res.resume(); resolve(res.statusCode ?? 0); }).on('error', reject).end();
});

describe('html preview server', () => {
  it('serves authorized text only, with no sibling, edit or internet capability', async () => {
    const s = server();
    const source = '<script>document.body.textContent = 42</script>';
    const { port, path, id } = await s.serve('', { source, internet: true, controls: true, edit: true });
    const response = await get(port, path);
    expect(await response.text()).toBe(withStorageShim(source));
    expect(response.headers.get('content-security-policy')).toContain("connect-src 'none'");
    expect(response.headers.get('content-security-policy')).toContain('sandbox allow-scripts');
    expect(s.allowsInternet(id)).toBe(false);
    expect((await get(port, '/' + id + '/other.html')).status).toBe(404);
    s.release(id);
    expect((await get(port, path)).status).toBe(404);
    await expect(s.serve('index.html', { source, internet: false })).rejects.toThrow(HtmlPreviewRefusal);
    await expect(s.serve('', { source: 'x'.repeat(5 * 1024 * 1024 + 1), internet: false })).rejects.toThrow(HtmlPreviewRefusal);
  });

  it('serves the page with its folder, and a policy that keeps it local', async () => {
    const { site } = design();
    const s = server();
    const served = await s.serve(join(site, 'index.html'), { internet: false });
    expect(served.path).toBe(`/${served.id}/index.html`);
    const page = await get(served.port, served.path);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(page.headers.get('content-security-policy')).toBe(previewPolicy(false));
    expect(page.headers.get('access-control-allow-origin')).toBe('*');
    expect(await page.text()).toBe(`<!doctype html>${STORAGE_SHIM}<html><head><link rel="stylesheet" href="assets/app.css"></head><body>Hi</body></html>`);
    const css = await get(served.port, `/${served.id}/assets/app.css`);
    expect(css.status).toBe(200);
    expect(css.headers.get('content-type')).toBe('text/css; charset=utf-8');
    expect(await css.text()).toBe('body{color:red}');
    expect((await get(served.port, `/${served.id}/assets/my%20file.js`)).status).toBe(200);
    expect((await get(served.port, `/${served.id}/`)).status).toBe(200);
  });

  it('refuses hidden, secret, unknown-type and outside files, and unknown pages', async () => {
    const { site } = design();
    const s = server();
    const { id, port } = await s.serve(join(site, 'index.html'), { internet: false });
    for (const path of ['.env', '.git/config', 'server.key', 'notes.exe']) {
      expect((await get(port, `/${id}/${path}`)).status, path).toBe(403);
    }
    expect((await get(port, `/${id}/..%2Foutside.css`)).status).toBe(400);
    // fetch folds `%2e%2e` into `..` before sending; either way nothing outside is served.
    expect((await get(port, `/${id}/%2e%2e/outside.css`)).status).not.toBe(200);
    expect(await raw(port, `/${id}/../outside.css`)).toBe(400);
    expect(await raw(port, `/${id}/assets/../../outside.css`)).toBe(400);
    expect((await get(port, `/${id}/missing.css`)).status).toBe(404);
    expect((await get(port, '/not-a-page/index.html')).status).toBe(404);
    expect((await get(port, `/${id}/index.html`, 'POST')).status).toBe(405);
  });

  it.skipIf(process.platform === 'win32')('refuses a link that leaves the folder', async () => {
    const { root, site } = design();
    symlinkSync(join(root, 'outside.css'), join(site, 'link.css'));
    const s = server();
    const { id, port } = await s.serve(join(site, 'index.html'), { internet: false });
    expect((await get(port, `/${id}/link.css`)).status).toBe(403);
  });

  it('allows the internet only when asked, and only https and wss', async () => {
    const { site } = design();
    const s = server();
    const { id, port } = await s.serve(join(site, 'index.html'), { internet: true });
    const policy = (await get(port, `/${id}/index.html`)).headers.get('content-security-policy') ?? '';
    expect(policy).toBe(previewPolicy(true));
    expect(policy).toContain('https:');
    expect(policy).toContain('wss:');
    expect(policy).not.toMatch(/\bhttp:|\bws:|\*/);
    expect(previewPolicy(false)).not.toMatch(/https:|wss:/);
  });

  it('forgets a released page, and the oldest past the cap', async () => {
    const { site } = design();
    const s = server();
    const first = await s.serve(join(site, 'index.html'), { internet: false });
    s.release(first.id);
    expect((await get(first.port, first.path)).status).toBe(404);
    const kept = [];
    for (let i = 0; i <= MAX_SERVED_PAGES; i++) kept.push(await s.serve(join(site, 'index.html'), { internet: false }));
    expect((await get(first.port, kept[0].path)).status).toBe(404);
    expect((await get(first.port, kept[MAX_SERVED_PAGES].path)).status).toBe(200);
  });

  it('refuses non-HTML, missing pages and pages in the home folder', async () => {
    const { root, site } = design();
    const s = createHtmlPreviewServer({ home: root });
    servers.push(s);
    writeFileSync(join(root, 'home.html'), '<p>home</p>');
    await expect(s.serve(join(site, 'assets', 'app.css'), { internet: false })).rejects.toBeInstanceOf(HtmlPreviewRefusal);
    await expect(s.serve(join(site, 'gone.html'), { internet: false })).rejects.toBeInstanceOf(HtmlPreviewRefusal);
    await expect(s.serve(join(root, 'home.html'), { internet: false })).rejects.toThrow(/home folder/);
  });
});

describe('text editor script', () => {
  it('is added only to a page served for editing', async () => {
    const { site } = design();
    const s = server();
    const plain = await s.serve(join(site, 'index.html'), { internet: false, controls: true });
    expect(await (await get(plain.port, plain.path)).text()).not.toContain('nekko-edit');
    const editing = await s.serve(join(site, 'index.html'), { internet: false, edit: true });
    expect((await (await get(editing.port, editing.path)).text()).startsWith(`<!doctype html>${STORAGE_SHIM}${EDIT_SHIM}<html>`)).toBe(true);
  });

  it('is one inline script that touches text only and talks only to its viewer', () => {
    expect(EDIT_SHIM.startsWith('<script>') && EDIT_SHIM.endsWith('</script>')).toBe(true);
    expect(EDIT_SHIM.slice(8, -9)).not.toContain('</script');
    expect(() => new Function(EDIT_SHIM.slice(8, -9))).not.toThrow();
    expect(EDIT_SHIM).toContain('if(window.parent===window)return');
    for (const leak of ['cookie', 'localStorage', 'location', 'innerHTML', 'outerHTML', 'fetch(', 'XMLHttpRequest', 'eval(']) expect(EDIT_SHIM).not.toContain(leak);
  });

  it('makes a clicked piece of text editable and posts its change on Enter, and puts it back on Escape', () => {
    const sent: Array<Record<string, unknown>> = [];
    const listeners: Record<string, (e: unknown) => void> = {};
    const el = (tagName: string, textContent: string, children: unknown[] = []) => {
      const attrs = new Map<string, string>();
      return { nodeType: 1, tagName, textContent, children, focused: false, attrs,
        setAttribute(k: string, v: string) { attrs.set(k, v); }, removeAttribute(k: string) { attrs.delete(k); },
        focus() { this.focused = true; }, contains(o: unknown) { return o === this; } };
    };
    const first = el('LI', 'Free'), second = el('LI', 'Free'), pro = el('LI', 'Pro'), list = el('UL', 'FreeProFree', [first, pro, second]);
    const body = { contains: () => true, getElementsByTagName: (t: string) => (t === 'LI' ? [first, pro, second] : []) };
    const document = { readyState: 'complete', head: { appendChild() {} }, body, createElement: () => ({ textContent: '' }) };
    const win = { parent: { postMessage: (m: Record<string, unknown>) => { sent.push(m); } } };
    new Function('window', 'document', 'addEventListener', EDIT_SHIM.slice(8, -9))(win, document, (type: string, fn: (e: unknown) => void) => { listeners[type] = fn; });
    const click = (target: unknown) => { let prevented = false; listeners.click({ target, preventDefault: () => { prevented = true; }, stopPropagation() {} }); return prevented; };
    const key = (k: string) => listeners.keydown({ key: k, shiftKey: false, preventDefault() {} });

    // A list holds elements, so clicking it does nothing special.
    expect(click(list)).toBe(false);
    // The second "Free": editable in place, and the click goes no further.
    expect(click(second)).toBe(true);
    expect([second.attrs.get('contenteditable'), second.focused]).toEqual(['plaintext-only', true]);
    second.textContent = 'Starter';
    key('Enter');
    expect(sent).toEqual([{ nekkoPreview: 'edit', tag: 'li', old: 'Free', occurrence: 1, text: 'Starter' }]);
    expect(second.attrs.has('contenteditable')).toBe(false);
    // Escape keeps the old text and posts nothing.
    click(pro);
    pro.textContent = 'Plus';
    key('Escape');
    expect([pro.textContent, sent.length]).toEqual(['Pro', 1]);
  });
});

describe('viewer control script', () => {
  it('is added only to a page served for the design canvas, after the storage stand-in', async () => {
    const { site } = design();
    const s = server();
    const plain = await s.serve(join(site, 'index.html'), { internet: false });
    expect(await (await get(plain.port, plain.path)).text()).not.toContain('nekkoPreview');
    const canvas = await s.serve(join(site, 'index.html'), { internet: false, controls: true });
    const page = await (await get(canvas.port, canvas.path)).text();
    expect(page.startsWith(`<!doctype html>${STORAGE_SHIM}${CONTROL_SHIM}<html>`)).toBe(true);
    // Its other files are untouched, and the policy is the same as any served page's.
    expect(await (await get(canvas.port, `/${canvas.id}/assets/app.css`)).text()).toBe('body{color:red}');
    expect((await get(canvas.port, canvas.path)).headers.get('content-security-policy')).toBe(previewPolicy(false));
  });

  it('answers only its own viewer, and reports nothing but size and motion', () => {
    // One inline classic script, safe to splice after a doctype.
    expect(CONTROL_SHIM.startsWith('<script>') && CONTROL_SHIM.endsWith('</script>')).toBe(true);
    expect(CONTROL_SHIM.slice(8, -9)).not.toContain('</script');
    expect(() => new Function(CONTROL_SHIM.slice(8, -9))).not.toThrow();
    expect(CONTROL_SHIM).toContain('e.source!==window.parent');
    expect(CONTROL_SHIM).toContain('if(window.parent===window)return');
    for (const leak of ['cookie', 'localStorage', 'location', 'innerHTML', 'fetch(', 'XMLHttpRequest']) expect(CONTROL_SHIM).not.toContain(leak);
  });

  it('pauses and resumes animations, frame loops and media, and counts them', () => {
    const sent: Array<Record<string, unknown>> = [];
    const listeners: Record<string, (e: unknown) => void> = {};
    const animation = { playState: 'running', pause() { this.playState = 'paused'; }, play() { this.playState = 'running'; } };
    const video = { paused: false, pause() { this.paused = true; }, play() { this.paused = false; return Promise.resolve(); } };
    const still = { paused: true, pause() { this.paused = true; }, play() { this.paused = false; return Promise.resolve(); } };
    const ran: string[] = [];
    const queue: Array<() => void> = [];
    const parent = { postMessage: (m: Record<string, unknown>) => { sent.push(m); } };
    const win = {
      parent,
      requestAnimationFrame: (cb: () => void) => { queue.push(cb); return queue.length; },
      cancelAnimationFrame: () => {},
    } as Record<string, unknown>;
    const document = {
      documentElement: { scrollWidth: 2400, scrollHeight: 1300 }, body: { scrollWidth: 1440, scrollHeight: 1800 },
      getAnimations: () => [animation, { playState: 'finished' }],
      querySelectorAll: () => [video, still],
    };
    new Function('window', 'document', 'addEventListener', CONTROL_SHIM.slice(8, -9))(win, document, (type: string, fn: (e: unknown) => void) => { listeners[type] = fn; });
    const say = (nekkoPreview: string, source: unknown = parent) => listeners.message({ source, data: { nekkoPreview } });
    const raf = win.requestAnimationFrame as (cb: () => void) => number;

    listeners.load({});
    expect(sent.at(-1)).toEqual({ nekkoPreview: 'state', animations: 1, media: 2, frames: 0, paused: false, width: 2400, height: 1800 });
    raf(() => ran.push('before'));
    expect(queue).toHaveLength(1);

    // A message from anywhere but the viewer is ignored.
    say('pause', {});
    expect(animation.playState).toBe('running');

    say('pause');
    expect([animation.playState, video.paused, sent.at(-1)!.paused]).toEqual(['paused', true, true]);
    const heldId = raf(() => ran.push('held'));
    const dropped = raf(() => ran.push('cancelled'));
    (win.cancelAnimationFrame as (id: number) => void)(dropped);
    expect(heldId).toBeLessThan(0);
    expect(queue).toHaveLength(1);

    say('play');
    expect([animation.playState, video.paused, still.paused, sent.at(-1)!.paused]).toEqual(['running', false, true, false]);
    queue.forEach((cb) => cb());
    expect(ran).toEqual(['before', 'held']);
    say('probe');
    expect(sent.at(-1)).toMatchObject({ frames: 3, animations: 1 });
    expect(sent.every((m) => Object.keys(m).sort().join() === 'animations,frames,height,media,nekkoPreview,paused,width')).toBe(true);
  });

  it('reports where the clickable parts are only once asked, once per element, and stops when told', () => {
    vi.useFakeTimers();
    try {
      const sent: Array<Record<string, unknown>> = [];
      const listeners: Record<string, (e: unknown) => void> = {};
      const parent = { postMessage: (m: Record<string, unknown>) => { sent.push(m); } };
      const box = (left: number, top: number, width: number, height: number) => ({ getBoundingClientRect: () => ({ left, top, width, height }) });
      const button = { ...box(10, 20, 80, 30), parentElement: null, cursor: 'pointer' };
      const label = { ...box(12, 22, 40, 10), parentElement: button, cursor: 'pointer' };
      const card = { ...box(0, 300, 200, 100), parentElement: null, cursor: 'pointer' };
      const hidden = { ...box(0, 0, 0, 0), parentElement: null, cursor: 'pointer' };
      const plain = { ...box(0, 0, 50, 50), parentElement: null, cursor: 'auto' };
      let observed: (() => void) | null = null;
      const win = {
        parent, scrollX: 0, scrollY: 100,
        requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
        getComputedStyle: (el: { cursor: string }) => ({ cursor: el.cursor }),
        MutationObserver: class { constructor(cb: () => void) { observed = cb; } observe() {} },
      } as Record<string, unknown>;
      const document = {
        documentElement: {}, body: { getElementsByTagName: () => [button, label, card, hidden, plain] },
        getAnimations: () => [],
        querySelectorAll: (sel: string) => (sel.includes('button') ? [button] : []),
      };
      new Function('window', 'document', 'addEventListener', CONTROL_SHIM.slice(8, -9))(win, document, (type: string, fn: (e: unknown) => void) => { listeners[type] = fn; });
      const say = (nekkoPreview: string) => listeners.message({ source: parent, data: { nekkoPreview } });

      // Nothing is measured until the canvas asks.
      expect(observed).toBeNull();
      say('targets');
      // The button once (its label inherits the pointer), the card, never a zero-size or plain element; page coordinates.
      expect(sent.at(-1)).toEqual({ nekkoPreview: 'targets', boxes: [[10, 120, 80, 30], [0, 400, 200, 100]] });
      // A change in the page reports again, a moment later and once for a burst.
      const count = sent.length;
      observed!(); observed!();
      vi.advanceTimersByTime(300);
      expect(sent.length).toBe(count + 1);
      say('untargets');
      observed!();
      vi.advanceTimersByTime(300);
      expect(sent.length).toBe(count + 1);
    } finally { vi.useRealTimers(); }
  });

  it('passes the canvas a scroll the page has no scroll box for, any pinch, and Space held outside a field', () => {
    const sent: Array<Record<string, unknown>> = [];
    const listeners: Record<string, (e: unknown) => void> = {};
    const parent = { postMessage: (m: Record<string, unknown>) => { sent.push(m); } };
    const body = { nodeType: 1 };
    const html = { nodeType: 1 };
    const list = { nodeType: 1, scrollHeight: 2000, clientHeight: 400, scrollTop: 0, scrollWidth: 300, clientWidth: 300, scrollLeft: 0, parentElement: body, style: 'auto' };
    const row = { nodeType: 1, scrollHeight: 40, clientHeight: 40, scrollTop: 0, scrollWidth: 300, clientWidth: 300, scrollLeft: 0, parentElement: list, style: 'visible' };
    const card = { nodeType: 1, scrollHeight: 300, clientHeight: 300, scrollTop: 0, scrollWidth: 300, clientWidth: 300, scrollLeft: 0, parentElement: body, style: 'visible' };
    const win = {
      parent,
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
      getComputedStyle: (el: { style: string }) => ({ overflowX: 'visible', overflowY: el.style }),
    } as Record<string, unknown>;
    const document = { documentElement: html, body, getAnimations: () => [], querySelectorAll: () => [] };
    new Function('window', 'document', 'addEventListener', CONTROL_SHIM.slice(8, -9))(win, document, (type: string, fn: (e: unknown) => void) => { listeners[type] = fn; });
    const wheel = (target: unknown, over: Record<string, unknown> = {}) => {
      let prevented = false;
      listeners.wheel({ target, deltaX: 0, deltaY: 30, deltaMode: 0, clientX: 120, clientY: 80, ctrlKey: false, metaKey: false, preventDefault: () => { prevented = true; }, ...over });
      return prevented;
    };

    // Over a plain card the page has nothing to scroll, so the canvas moves.
    expect(wheel(card)).toBe(true);
    expect(sent.at(-1)).toEqual({ nekkoPreview: 'wheel', dx: 0, dy: 30, x: 120, y: 80, zoom: false });
    // Inside a list that can still scroll down, the list scrolls and nothing is sent.
    const before = sent.length;
    expect(wheel(row)).toBe(false);
    expect(sent.length).toBe(before);
    // At its end, or scrolling up from its top, the canvas moves again.
    expect(wheel(row, { deltaY: -30 })).toBe(true);
    list.scrollTop = 1600;
    expect(wheel(row)).toBe(true);
    // A pinch always zooms the canvas, and lines are turned into pixels.
    list.scrollTop = 0;
    expect(wheel(row, { ctrlKey: true, deltaY: 2, deltaMode: 1 })).toBe(true);
    expect(sent.at(-1)).toMatchObject({ nekkoPreview: 'wheel', dy: 32, zoom: true });

    // Space is the hand outside a field or button, once per press.
    const key = (type: string, target: unknown) => { let prevented = false; listeners[type]({ code: 'Space', target, preventDefault: () => { prevented = true; } }); return prevented; };
    expect(key('keydown', body)).toBe(true);
    key('keydown', body);
    expect(sent.filter((m) => m.nekkoPreview === 'hand')).toEqual([{ nekkoPreview: 'hand', down: true }]);
    key('keyup', body);
    expect(sent.at(-1)).toEqual({ nekkoPreview: 'hand', down: false });
    expect(key('keydown', { tagName: 'BUTTON' })).toBe(false);
    expect(key('keydown', { tagName: 'DIV', isContentEditable: true })).toBe(false);
    expect(sent.at(-1)).toEqual({ nekkoPreview: 'hand', down: false });
    // Leaving the page lets go.
    key('keydown', body);
    listeners.blur({});
    expect(sent.at(-1)).toEqual({ nekkoPreview: 'hand', down: false });

    // Ctrl/Cmd with +, - or 0 is passed up for the canvas to zoom, even from a field; other keys are not.
    const chord = (k: string, over: Record<string, unknown> = {}) => {
      let prevented = false;
      listeners.keydown({ key: k, code: '', target: { tagName: 'INPUT' }, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, preventDefault: () => { prevented = true; }, ...over });
      return prevented;
    };
    expect(chord('=', { ctrlKey: true })).toBe(true);
    expect(sent.at(-1)).toEqual({ nekkoPreview: 'zoomKey', key: 'in' });
    expect(chord('-', { metaKey: true })).toBe(true);
    expect(sent.at(-1)).toEqual({ nekkoPreview: 'zoomKey', key: 'out' });
    expect(chord('0', { ctrlKey: true })).toBe(true);
    expect(sent.at(-1)).toEqual({ nekkoPreview: 'zoomKey', key: 'fit' });
    const count = sent.length;
    expect(chord('=')).toBe(false);
    expect(chord('a', { ctrlKey: true })).toBe(false);
    expect(chord('=', { ctrlKey: true, altKey: true })).toBe(false);
    expect(sent.length).toBe(count);
  });

  it('hands off only a trusted middle-button press and cancels the browser middle-click action', () => {
    const postMessage = vi.fn();
    const listeners: Record<string, (event: unknown) => void> = {};
    const frame = { parent: { postMessage }, requestAnimationFrame: vi.fn(), cancelAnimationFrame: vi.fn() };
    new Function('window', 'document', 'addEventListener', CONTROL_SHIM.slice(8, -9))(
      frame, {}, (type: string, listener: (event: unknown) => void) => { listeners[type] = listener; },
    );
    const emit = (type: string, extra: Record<string, unknown> = {}) => {
      const preventDefault = vi.fn();
      listeners[type]({ pointerType: 'mouse', isTrusted: true, button: 1, clientX: 100, clientY: 200, preventDefault, stopPropagation: vi.fn(), ...extra });
      return preventDefault;
    };
    expect(emit('pointerdown', { button: 0 })).not.toHaveBeenCalled();
    expect(emit('pointerdown', { isTrusted: false })).not.toHaveBeenCalled();
    expect(emit('pointerdown', { pointerType: 'touch' })).not.toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();
    expect(emit('pointerdown')).toHaveBeenCalledOnce();
    expect(postMessage).toHaveBeenCalledExactlyOnceWith({ nekkoPreview: 'pan', x: 100, y: 200 }, '*');
    expect(emit('auxclick')).toHaveBeenCalledOnce();
    expect(emit('auxclick', { button: 2 })).not.toHaveBeenCalled();
  });;
});

describe('storage stand-in', () => {
  it('goes after the doctype so the page keeps standards mode', () => {
    expect(withStorageShim('﻿<!-- a -->\n<!DOCTYPE html><p>x')).toBe(`﻿<!-- a -->\n<!DOCTYPE html>${STORAGE_SHIM}<p>x`);
    expect(withStorageShim('<p>x')).toBe(`${STORAGE_SHIM}<p>x`);
    expect(withStorageShim('<!-- open <!doctype html>')).toBe(`${STORAGE_SHIM}<!-- open <!doctype html>`);
    expect(withStorageShim('<!doctype html')).toBe(`${STORAGE_SHIM}<!doctype html`);
  });

  it('stays linear on hostile input', () => {
    const hostile = '<!--' + '--><!--'.repeat(200_000);
    const start = performance.now();
    expect(withStorageShim(hostile).startsWith(STORAGE_SHIM)).toBe(true);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe('a page in use stays served (#4740)', () => {
  it('keeps the page being fetched when the set is full, and lets go of the one nobody asks for', async () => {
    const { site } = design();
    const s = createHtmlPreviewServer();
    servers.push(s);
    const used = await s.serve(join(site, 'index.html'), { internet: false });
    const idle = await s.serve(join(site, 'index.html'), { internet: false });
    for (let i = 0; i < MAX_SERVED_PAGES - 2; i++) await s.serve(join(site, 'index.html'), { internet: false });
    // Asked for after the others: it is now the newest.
    expect((await get(used.port, used.path)).status).toBe(200);
    for (let i = 0; i < 2; i++) await s.serve(join(site, 'index.html'), { internet: false });
    expect(s.hasPage(used.id)).toBe(true);
    expect(s.hasPage(idle.id)).toBe(false);
  });
});

describe('probeLoopbackLink', () => {
  it('is true for a loopback address something listens on, false once it stops', async () => {
    const { createServer } = await import('node:http');
    const srv = createServer((_, res) => res.end('ok'));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as { port: number }).port;
    expect(await probeLoopbackLink(`http://127.0.0.1:${port}/pricing`)).toBe(true);
    expect(await probeLoopbackLink(`http://localhost:${port}/`)).toBe(true);
    await new Promise<void>((r) => srv.close(() => r()));
    expect(await probeLoopbackLink(`http://127.0.0.1:${port}/pricing`, 500)).toBe(false);
  });
  it('never connects to anything that is not loopback http(s)', async () => {
    expect(await probeLoopbackLink('http://example.com:80/')).toBe(false);
    expect(await probeLoopbackLink('http://192.168.1.5:3000/')).toBe(false);
    expect(await probeLoopbackLink('http://user:pw@localhost:3000/')).toBe(false);
    expect(await probeLoopbackLink('ftp://localhost:21/')).toBe(false);
    expect(await probeLoopbackLink('nonsense')).toBe(false);
    expect(await probeLoopbackLink(42)).toBe(false);
  });
});

describe('contained pages', () => {
  const start = async (internet: boolean) => {
    const root = mkdtempSync(join(tmpdir(), 'nekko-contain-'));
    dirs.push(root);
    writeFileSync(join(root, 'a b.html'), '<!doctype html><p>mine</p>');
    writeFileSync(join(root, 'two.html'), '<!doctype html><p>two</p>');
    const s = createHtmlPreviewServer({ home: join(tmpdir(), 'nekko-not-home'), contain: true });
    servers.push(s);
    const { port, path } = await s.serve(join(root, 'a b.html'), { internet });
    return { get: (p: string) => fetch(`http://127.0.0.1:${port}${p}`), path };
  };

  it('frames an offline page in one that shows nothing but this server', async () => {
    const { get, path } = await start(false);
    const holder = await get(path);
    const policy = holder.headers.get('content-security-policy')!;
    expect(policy).toContain("default-src 'none'; frame-src 'self';");
    expect(policy).not.toMatch(/script-src[^;]*unsafe|https?:/);
    const html = await holder.text();
    expect(html).not.toContain('mine');
    const src = /<iframe sandbox="allow-scripts allow-forms allow-modals" src="([^"]+)"/.exec(html)![1];
    const page = await get(`${path.slice(0, path.lastIndexOf('/') + 1)}${src}`);
    expect(await page.text()).toContain('mine');
    expect(page.headers.get('content-security-policy')).toBe(previewPolicy(false));
    expect(await (await get(path.replace(/[^/]+$/, 'two.html'))).text()).toContain('two');
  });

  it('serves a page that may use the internet as it is', async () => {
    const { get, path } = await start(true);
    expect(await (await get(path)).text()).toContain('mine');
  });
});
