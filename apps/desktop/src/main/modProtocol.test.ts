import { describe, expect, it, vi } from 'vitest';
vi.mock('electron', () => ({ protocol: {} }));
import { guardModFrames, guardModPermissions, modResponse, focusedFrameIndex, watchFrameInput } from './modProtocol';

describe('nekko-mod protocol', () => {
  it("serves what the engine returns, under the engine's policy", async () => {
    const call = vi.fn(async () => ({ mime: 'text/html; charset=utf-8', csp: "default-src 'none'", data: Buffer.from('<p>hi</p>').toString('base64') }));
    const res = await modResponse({ url: 'nekko-mod://com.example.gpu/ui/panel.html', method: 'GET' }, call);
    expect(call).toHaveBeenCalledWith('plugins:asset', 'com.example.gpu', 'ui/panel.html');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Security-Policy')).toBe("default-src 'none'");
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(await res.text()).toBe('<p>hi</p>');
  });

  it('answers 404 for anything the engine refuses, a bad address or a non-GET', async () => {
    const refuse = vi.fn(async () => { throw new Error('com.example.gpu is not on'); });
    expect((await modResponse({ url: 'nekko-mod://com.example.gpu/x.html', method: 'GET' }, refuse)).status).toBe(404);
    const call = vi.fn(async () => ({}));
    expect((await modResponse({ url: 'nekko-mod://com.example.gpu/x.html', method: 'POST' }, call)).status).toBe(404);
    expect((await modResponse({ url: 'https://example.com/x', method: 'GET' }, call)).status).toBe(404);
    expect(call).not.toHaveBeenCalled();
  });
});

describe('guardModFrames (#4337)', () => {
  function contents() {
    const handlers = new Map<string, (e: unknown) => void>();
    return { on: (name: string, fn: (e: unknown) => void) => { handlers.set(name, fn); }, handlers };
  }
  const event = (over: Record<string, unknown>) => ({ isMainFrame: false, preventDefault: vi.fn(), ...over }) as { preventDefault: ReturnType<typeof vi.fn> } & Record<string, unknown>;

  it('stops a plugin frame leaving its files, by a navigation or a redirect', () => {
    const c = contents();
    guardModFrames(c as never);
    for (const name of ['will-frame-navigate', 'will-redirect']) {
      const away = event({ url: 'https://evil.example/?d=1', frame: { url: 'nekko-mod://com.example.gpu/ui/panel.html' } });
      c.handlers.get(name)!(away);
      expect(away.preventDefault, name).toHaveBeenCalled();
    }
    const own = event({ url: 'nekko-mod://com.example.gpu/ui/b.html', frame: { url: 'nekko-mod://com.example.gpu/ui/panel.html' } });
    c.handlers.get('will-frame-navigate')!(own);
    expect(own.preventDefault).not.toHaveBeenCalled();
  });

  it("leaves the window's own navigation and other frames alone", () => {
    const c = contents();
    guardModFrames(c as never);
    const main = event({ isMainFrame: true, url: 'https://x.example/', frame: { url: 'nekko-mod://com.example.gpu/a.html' } });
    const load = event({ url: 'nekko-mod://com.example.gpu/a.html', frame: { url: 'about:blank' } });
    c.handlers.get('will-frame-navigate')!(main);
    c.handlers.get('will-frame-navigate')!(load);
    expect(main.preventDefault).not.toHaveBeenCalled();
    expect(load.preventDefault).not.toHaveBeenCalled();
  });
});

describe('guardModPermissions (#4337)', () => {
  it('refuses every permission to a plugin frame and keeps the app pages as they were', () => {
    let request: ((wc: unknown, p: string, cb: (ok: boolean) => void, d: unknown) => void) | undefined;
    let check: ((wc: unknown, p: string, origin: string, d: unknown) => boolean) | undefined;
    guardModPermissions({ setPermissionRequestHandler: (fn: never) => { request = fn; }, setPermissionCheckHandler: (fn: never) => { check = fn; } } as never);
    const answer = (url: string) => { let got: boolean | undefined; request!(null, 'media', (ok) => { got = ok; }, { requestingUrl: url }); return got; };
    expect(answer('nekko-mod://com.example.gpu/ui/panel.html')).toBe(false);
    expect(answer('file:///app/renderer/index.html')).toBe(true);
    expect(check!(null, 'clipboard-read', 'null', { requestingUrl: 'nekko-mod://com.example.gpu/ui/panel.html' })).toBe(false);
    expect(check!(null, 'notifications', 'file://', { requestingUrl: 'file:///app/renderer/index.html' })).toBe(true);
  });
});

describe('watchFrameInput', () => {
  it('remembers the last press where it was in the page, and Tab, but no other key', () => {
    const handlers = new Map<string, (e: unknown, input: unknown) => void>();
    let time = 1_000;
    const last = watchFrameInput(
      { on: (name: string, fn: (e: unknown, input: unknown) => void) => { handlers.set(name, fn); } } as never,
      { contentOrigin: () => ({ x: 500, y: 200 }), zoom: () => 1.5, now: () => time },
    );
    expect(last()).toBeNull();
    handlers.get('before-mouse-event')!({}, { type: 'mouseMove', globalX: 1, globalY: 1 });
    expect(last()).toBeNull();
    // x and y are the frame's own, so they are not used.
    handlers.get('before-mouse-event')!({}, { type: 'mouseDown', x: 1, y: 1, globalX: 545, globalY: 320 });
    time += 40;
    expect(last()).toEqual({ kind: 'press', age: 40, x: 30, y: 80 });
    handlers.get('before-input-event')!({}, { type: 'keyDown', key: 'a' });
    expect(last()!.kind).toBe('press');
    handlers.get('before-input-event')!({}, { type: 'keyDown', key: 'Tab' });
    expect(last()).toEqual({ kind: 'tab', age: 0 });
  });
});

describe('focusedFrameIndex', () => {
  it('names the page\'s own frame, also when the focus is deeper in it', () => {
    const mainFrame = { frames: [] as unknown[], parent: null };
    const a = { parent: mainFrame }, b = { parent: mainFrame }, inside = { parent: b };
    mainFrame.frames.push(a, b);
    const at = (focusedFrame: unknown) => focusedFrameIndex({ mainFrame, focusedFrame } as never);
    expect([at(a), at(b), at(inside), at(mainFrame), at(null)]).toEqual([0, 1, 1, -1, -1]);
  });
});
