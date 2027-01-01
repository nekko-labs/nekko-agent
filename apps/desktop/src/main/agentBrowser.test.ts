import { afterEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => {
  const windows: any[] = [];
  // The kept profile's cookie jar, shared by every window that uses it.
  const jar: Array<{ name: string; domain: string; path: string; secure: boolean }> = [];
  const keptCookies = {
    get: vi.fn(async ({ domain }: { domain: string }) => jar.filter((c) => c.domain.replace(/^\./, '') === domain || c.domain.endsWith(`.${domain}`))),
    remove: vi.fn(async (_url: string, name: string) => { const i = jar.findIndex((c) => c.name === name); if (i >= 0) jar.splice(i, 1); }),
  };
  const keptClear = vi.fn(async () => {});
  class Window {
    static getAllWindows() { return windows; }
    opts: any;
    destroyed = false;
    handlers = new Map<string, (...args: any[]) => void>();
    id = windows.length + 1;
    webContents = {
      setWindowOpenHandler: vi.fn(), on: vi.fn(), getTitle: () => 'Example',
      beginFrameSubscription: vi.fn(), endFrameSubscription: vi.fn(),
      setBackgroundThrottling: vi.fn(), off: vi.fn(), executeJavaScript: vi.fn(async () => undefined),
      session: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), on: vi.fn(), cookies: keptCookies, clearStorageData: keptClear },
    };
    setTitle = vi.fn();
    setSkipTaskbar = vi.fn();
    setFocusable = vi.fn();
    focus = vi.fn();
    off = vi.fn((name: string) => { this.handlers.delete(name); });
    capturePage = vi.fn(async () => ({ isEmpty: () => false, getSize: () => ({ width: 1100, height: 760 }), toPNG: () => Buffer.from('png') }));
    constructor(opts: any) { this.opts = opts; windows.push(this); }
    on(name: string, cb: (...args: any[]) => void) { this.handlers.set(name, cb); }
    isDestroyed() { return this.destroyed; }
    isVisible() { return false; }
    destroy() { if (this.destroyed) return; this.destroyed = true; this.handlers.get('closed')?.(); }
    show = vi.fn();
    showInactive = vi.fn();
    hide = vi.fn();
    loadURL = vi.fn(async () => {});
  }
  return { Window, windows, jar, keptCookies, keptClear };
});
vi.mock('electron', () => ({ BrowserWindow: fake.Window, session: { fromPartition: () => ({ cookies: fake.keptCookies, clearStorageData: fake.keptClear }) }, app: { userAgentFallback: 'test', getPath: () => '' }, desktopCapturer: { getSources: async () => [] } }));
import { KEPT_PARTITION, errorLine, freePath, plainFileName, startAgentBrowser, tabRenderer, withFramesAwake, type BrowserDriver } from './agentBrowser.js';

afterEach(() => { fake.windows.length = 0; fake.jar.length = 0; fake.keptClear.mockClear(); });

// The 24 bytes of a PNG that matter here: signature, IHDR length, IHDR, 1100x760.
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from('IHDR'), Buffer.from([0, 0, 0x04, 0x4c, 0, 0, 0x02, 0xf8])]);

function fakeDriver() {
  const pages: any[] = [];
  const driver: BrowserDriver & { adopted: any[]; closed: boolean; forgotten: any[] } = {
    adopted: [], closed: false, forgotten: [],
    async adopt(win: any) {
      this.adopted.push(win);
      let url = 'about:blank';
      const page = {
        goto: vi.fn(async (next: string) => { url = next; return null; }),
        url: () => url,
        title: vi.fn(async () => 'Example'),
        evaluate: vi.fn(async () => 'Body'),
        locator: vi.fn(() => ({ first: () => ({ click: vi.fn(async () => {}), fill: vi.fn(async () => {}) }) })),
        on: vi.fn(),
        screenshot: vi.fn(async () => PNG),
      };
      pages.push(page);
      return page as any;
    },
    forget(win: any) { this.forgotten.push(win); },
    async close() { this.closed = true; },
  };
  return { driver, pages };
}

describe('private Electron browser bridge', () => {
  it('keeps sign-ins only for a chat with a web task, and never lets a script read them', async () => {
    const { driver } = fakeDriver();
    const bridge = await startAgentBrowser({ driver: async () => driver });
    const post = async (input: Record<string, unknown>) => (await fetch(bridge.url, { method: 'POST', headers: { Authorization: `Bearer ${bridge.token}` }, body: JSON.stringify({ sessionId: 'chat', ...input }) })).json();
    try {
      await post({ action: 'navigate', url: 'https://example.com/' });
      expect(fake.windows[0].opts.webPreferences.partition).not.toContain('persist:');
      // The task starts: the chat moves to the kept profile and its private window goes.
      await post({ action: 'navigate', url: 'https://fly.io/', sites: ['fly.io'] });
      expect(fake.windows[0].destroyed).toBe(true);
      expect(fake.windows[1].opts.webPreferences).toMatchObject({ partition: KEPT_PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false });
      expect(await post({ action: 'evaluate', expression: 'document.cookie', sites: ['fly.io'] })).toEqual({ error: expect.stringContaining('Scripts are not available') });
      // The task ends: back to a private profile, in a fresh window.
      await post({ action: 'navigate', url: 'https://example.com/' });
      expect(fake.windows[1].destroyed).toBe(true);
      expect(fake.windows[2].opts.webPreferences.partition).not.toContain('persist:');
    } finally { bridge.close(); }
  });

  it('stops before opening an address outside the task, and says when the browser is signed in there', async () => {
    const { driver, pages } = fakeDriver();
    const bridge = await startAgentBrowser({ driver: async () => driver });
    const post = async (input: Record<string, unknown>) => (await fetch(bridge.url, { method: 'POST', headers: { Authorization: `Bearer ${bridge.token}` }, body: JSON.stringify({ sessionId: 'chat', sites: ['fly.io'], ...input }) })).json();
    try {
      await post({ action: 'navigate', url: 'https://fly.io/' });
      expect(await post({ action: 'navigate', url: 'https://docs.example/' })).toEqual({ output: '', stop: { kind: 'site', label: '', host: 'docs.example' } });
      fake.jar.push({ name: 'sid', domain: '.mail.example', path: '/', secure: true });
      expect(await post({ action: 'navigate', url: 'https://mail.example/inbox' })).toEqual({ output: '', stop: { kind: 'site', label: '', host: 'mail.example', signedIn: true } });
      expect(await post({ action: 'tab_new', url: 'https://www.mail.example/' })).toMatchObject({ stop: { kind: 'site', signedIn: true } });
      expect(pages[0].goto).toHaveBeenCalledTimes(1);
      expect(fake.windows).toHaveLength(1);
      // Agreed by the person: it opens.
      expect(await post({ action: 'navigate', url: 'https://mail.example/inbox', confirmed: ['site'] })).toEqual({ output: 'Example\nBody' });
    } finally { bridge.close(); }
  });

  it('hands the window to the person to sign in, sees nothing meanwhile, and takes it back when they close it', async () => {
    const { driver } = fakeDriver();
    const bridge = await startAgentBrowser({ driver: async () => driver, signInPollMs: 20 });
    const send = async (input: Record<string, unknown>) => (await fetch(bridge.url, { method: 'POST', headers: { Authorization: `Bearer ${bridge.token}` }, body: JSON.stringify({ sessionId: 'chat', ...input }) })).json();
    const task = (op: string, more: Record<string, unknown> = {}) => send({ tool: 'webTask', op, ...more });
    try {
      // Nothing to hand over before a page of the task is open.
      expect(await task('where', { sites: ['fly.io'] })).toEqual({ host: '', signedIn: false });
      expect(await task('signIn', { sites: ['fly.io'] })).toEqual({ error: "Open the sign-in page on one of the task's sites first." });
      await send({ action: 'navigate', url: 'https://fly.io/app/sign-in', sites: ['fly.io'] });
      expect(await task('where', { sites: ['fly.io'] })).toEqual({ host: 'fly.io', signedIn: false });
      // A page somewhere else is not handed over under this task's name.
      expect(await task('signIn', { sites: ['vercel.com'] })).toMatchObject({ error: expect.any(String) });
      const win = fake.windows[0];
      expect(win.show).not.toHaveBeenCalled();

      expect(await task('signIn', { sites: ['fly.io'] })).toEqual({ output: 'Sign-in window open for fly.io.', host: 'fly.io' });
      expect(win.show).toHaveBeenCalledOnce();
      expect(win.focus).toHaveBeenCalledOnce();
      expect(win.setSkipTaskbar).toHaveBeenLastCalledWith(false);
      expect(win.setTitle).toHaveBeenLastCalledWith(expect.stringContaining('Sign in to fly.io'));
      expect(win.setTitle).toHaveBeenLastCalledWith(expect.stringContaining('Nekko cannot see this window'));
      if (process.platform !== 'linux') expect(win.setFocusable).toHaveBeenLastCalledWith(true);

      // While the person has it: no reading, no acting, no screenshot, no capture.
      for (const input of [{ action: 'inspect' }, { action: 'snapshot' }, { action: 'screenshot' }, { action: 'fill', selector: '#pw', value: 'x' }]) {
        expect(await send({ ...input, sites: ['fly.io'] })).toEqual({ error: expect.stringContaining('The person has the browser window') });
      }
      expect(await send({ tool: 'capture', action: 'screenshot', window_id: `nekko:${win.id}` })).toEqual({ error: expect.stringContaining('The person has the browser window') });
      expect(await task('signInWait')).toEqual({ done: false });

      // Closing the window gives it back: hidden, not destroyed.
      const closing = { preventDefault: vi.fn() };
      const wait = task('signInWait');
      win.handlers.get('close')!(closing);
      expect(closing.preventDefault).toHaveBeenCalledOnce();
      expect(await wait).toEqual({ done: true, host: 'fly.io' });
      expect(win.destroyed).toBe(false);
      expect(win.hide).toHaveBeenCalledOnce();
      expect(win.setSkipTaskbar).toHaveBeenLastCalledWith(true);
      if (process.platform !== 'linux') expect(win.setFocusable).toHaveBeenLastCalledWith(false);
      expect(await send({ action: 'inspect', sites: ['fly.io'] })).toEqual({ output: 'Example\nBody' });
      expect(await task('signInWait')).toEqual({ done: true });

      // Taken back without the person: a stop or a timeout ends it.
      await task('signIn', { sites: ['fly.io'] });
      expect(await task('signInEnd')).toEqual({ done: true, host: 'fly.io' });
      expect(win.hide).toHaveBeenCalledTimes(2);
    } finally { bridge.close(); }
  });

  it('holds a download of a web task until the person answers, and only then puts it in the folder', async () => {
    const { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const folder = mkdtempSync(join(tmpdir(), 'nekko-chat-'));
    const { driver } = fakeDriver();
    const bridge = await startAgentBrowser({ driver: async () => driver, downloadPollMs: 20, downloadSettleMs: 0 });
    const post = async (input: Record<string, unknown>) => (await fetch(bridge.url, { method: 'POST', headers: { Authorization: `Bearer ${bridge.token}` }, body: JSON.stringify({ sessionId: 'chat', sites: ['fly.io'], ...input }) })).json();
    // What Electron hands `will-download`: the item writes to the path it is given.
    const download = (name: string, total = 5) => {
      const handlers = new Map<string, (...args: any[]) => void>();
      const item = {
        path: '', cancelled: false,
        getFilename: () => name, getURL: () => 'https://files.storage.example/abc', getTotalBytes: () => total, getReceivedBytes: () => 5,
        setSavePath(path: string) { this.path = path; },
        cancel() { this.cancelled = true; },
        on: (event: string, cb: (...args: any[]) => void) => handlers.set(event, cb),
        once: (event: string, cb: (...args: any[]) => void) => handlers.set(event, cb),
        finish(state = 'completed') { if (state === 'completed') writeFileSync(this.path, 'bytes'); handlers.get('done')?.({}, state); },
      };
      const event = { prevented: false, preventDefault() { this.prevented = true; } };
      const win = fake.windows.find((w) => !w.destroyed)!;
      const onDownload = win.webContents.session.on.mock.calls.find((c: any[]) => c[0] === 'will-download')![1];
      onDownload(event, item, win.webContents);
      return { item, event };
    };
    try {
      await post({ action: 'navigate', url: 'https://fly.io/billing' });
      const first = download('../../Invoice Nov.pdf');
      expect(first.event.prevented).toBe(false);
      expect(first.item.path).not.toContain(folder);
      const reply = await post({ action: 'click', selector: '#download' });
      expect(reply.downloads).toEqual([{ id: expect.any(String), name: 'Invoice Nov.pdf', host: 'fly.io', bytes: 5 }]);
      // Told once: the next step does not repeat it.
      expect((await post({ action: 'click', selector: '#next' })).downloads).toBeUndefined();
      const { id } = reply.downloads[0];
      expect(readdirSync(folder)).toEqual([]);
      // Agreed, but still arriving.
      expect(await post({ tool: 'webTask', op: 'downloadSave', id, dir: folder, name: 'Invoice Nov.pdf' })).toEqual({ done: false });
      first.item.finish();
      const saved = await post({ tool: 'webTask', op: 'downloadSave', id, dir: folder, name: 'Invoice Nov.pdf' });
      expect(saved).toEqual({ done: true, path: join(folder, 'Invoice Nov.pdf'), bytes: 5 });
      expect(readFileSync(saved.path, 'utf8')).toBe('bytes');
      expect(existsSync(first.item.path)).toBe(false);

      // The same name again never replaces the first file.
      const second = download('Invoice Nov.pdf');
      second.item.finish();
      const again = (await post({ action: 'click', selector: '#next' })).downloads[0];
      expect((await post({ tool: 'webTask', op: 'downloadSave', id: again.id, dir: folder, name: again.name })).path).toBe(join(folder, 'Invoice Nov (2).pdf'));

      // Declined: cancelled and deleted, nothing reaches the folder.
      const third = download('setup.exe');
      third.item.finish();
      const unwanted = (await post({ action: 'click', selector: '#next' })).downloads[0];
      expect(await post({ tool: 'webTask', op: 'downloadDrop', id: unwanted.id })).toEqual({ done: true });
      await vi.waitFor(() => expect(existsSync(third.item.path)).toBe(false));
      expect(readdirSync(folder).sort()).toEqual(['Invoice Nov (2).pdf', 'Invoice Nov.pdf']);

      // A download that fails saves nothing.
      const broken = download('report.csv');
      const failing = (await post({ action: 'click', selector: '#next' })).downloads[0];
      broken.item.finish('interrupted');
      expect(await post({ tool: 'webTask', op: 'downloadSave', id: failing.id, dir: folder, name: 'report.csv' })).toEqual({ done: true });

      // No more than three wait at once, and an oversized file is refused outright.
      for (const name of ['a.pdf', 'b.pdf', 'c.pdf']) expect(download(name).event.prevented).toBe(false);
      expect(download('d.pdf').event.prevented).toBe(true);
      const waiting = (await post({ action: 'click', selector: '#next' })).downloads;
      expect(waiting).toHaveLength(3);
      // Closing the browser cancels what was still held.
      await post({ action: 'close' });
      expect(await post({ tool: 'webTask', op: 'downloadSave', id: waiting[0].id, dir: folder, name: 'a.pdf' })).toEqual({ done: true });
      expect(readdirSync(folder)).toHaveLength(2);
    } finally { bridge.close(); rmSync(folder, { recursive: true, force: true }); }
  });

  it('refuses every download in a chat without a web task', async () => {
    const { driver } = fakeDriver();
    const bridge = await startAgentBrowser({ driver: async () => driver });
    try {
      await fetch(bridge.url, { method: 'POST', headers: { Authorization: `Bearer ${bridge.token}` }, body: JSON.stringify({ sessionId: 'chat', action: 'navigate', url: 'https://example.com/' }) });
      const onDownload = fake.windows[0].webContents.session.on.mock.calls.find((c: any[]) => c[0] === 'will-download')![1];
      const event = { prevented: false, preventDefault() { this.prevented = true; } };
      onDownload(event, {}, fake.windows[0].webContents);
      expect(event.prevented).toBe(true);
    } finally { bridge.close(); }
  });

  it('signs the kept browser out of one site or all of them', async () => {
    const { driver } = fakeDriver();
    const bridge = await startAgentBrowser({ driver: async () => driver });
    const send = async (input: Record<string, unknown>) => (await fetch(bridge.url, { method: 'POST', headers: { Authorization: `Bearer ${bridge.token}` }, body: JSON.stringify({ sessionId: 'chat', ...input }) })).json();
    try {
      fake.jar.push({ name: 'a', domain: '.fly.io', path: '/', secure: true }, { name: 'b', domain: 'app.fly.io', path: '/x', secure: false }, { name: 'c', domain: '.vercel.com', path: '/', secure: true });
      await send({ action: 'navigate', url: 'https://fly.io/', sites: ['fly.io'] });
      expect(await send({ tool: 'webTask', op: 'signOut', site: 'fly.io' })).toEqual({ output: 'Signed out of fly.io.' });
      expect(fake.windows[0].destroyed).toBe(true); // the page that held the sign-in is closed
      expect(fake.jar.map((c) => c.name)).toEqual(['c']);
      expect(fake.keptCookies.remove).toHaveBeenCalledWith('https://fly.io/', 'a');
      expect(fake.keptCookies.remove).toHaveBeenCalledWith('http://app.fly.io/x', 'b');
      expect(fake.keptClear).toHaveBeenCalledWith({ origin: 'https://fly.io' });
      expect(await send({ tool: 'webTask', op: 'signOut' })).toEqual({ output: 'Signed out of every site.' });
      expect(fake.keptClear).toHaveBeenLastCalledWith();
    } finally { bridge.close(); }
  });

  it('lets the person pause the task and take the window, and tells the model once when it comes back', async () => {
    const { driver } = fakeDriver();
    const bridge = await startAgentBrowser({ driver: async () => driver });
    const send = async (input: Record<string, unknown>) => (await fetch(bridge.url, { method: 'POST', headers: { Authorization: `Bearer ${bridge.token}` }, body: JSON.stringify({ sessionId: 'chat', ...input }) })).json();
    try {
      expect(bridge.taskState('chat')).toEqual({ active: false, host: '', paused: false, takenOver: false, signingIn: false });
      expect(() => bridge.taskControl('chat', 'pause')).toThrow('no web task open');
      await send({ action: 'navigate', url: 'https://fly.io/', sites: ['fly.io'] });
      expect(bridge.taskState('chat')).toMatchObject({ active: true, paused: false, takenOver: false });

      expect(bridge.taskControl('chat', 'pause')).toMatchObject({ paused: true });
      expect((await send({ action: 'click', selector: '#go', sites: ['fly.io'] })).error).toContain('paused this web task');
      expect(bridge.taskControl('chat', 'resume')).toMatchObject({ paused: false });

      const win = fake.windows[0];
      expect(bridge.taskControl('chat', 'takeOver')).toMatchObject({ takenOver: true, signingIn: false });
      expect(win.show).toHaveBeenCalled();
      expect(win.setTitle.mock.calls.at(-1)![0]).toContain('You are driving');
      expect((await send({ action: 'click', selector: '#go', sites: ['fly.io'] })).error).toContain('took over the browser window');
      expect(bridge.taskControl('chat', 'handBack')).toMatchObject({ takenOver: false });
      expect(win.hide).toHaveBeenCalled();

      const first = await send({ action: 'click', selector: '#go', sites: ['fly.io'] });
      expect(first.output).toContain('has handed it back');
      const second = await send({ action: 'click', selector: '#go', sites: ['fly.io'] });
      expect(second.output).not.toContain('has handed it back');
    } finally { bridge.close(); }
  });

  it('has no pause or take over for a chat without a web task', async () => {
    const { driver } = fakeDriver();
    const bridge = await startAgentBrowser({ driver: async () => driver });
    try {
      await fetch(bridge.url, { method: 'POST', headers: { Authorization: `Bearer ${bridge.token}` }, body: JSON.stringify({ sessionId: 'chat', action: 'navigate', url: 'https://example.com/' }) });
      expect(bridge.taskState('chat').active).toBe(false);
      expect(() => bridge.taskControl('chat', 'takeOver')).toThrow('no web task open');
    } finally { bridge.close(); }
  });

  it('answers with a stop instead of taking a step that pays, until the stop is confirmed', async () => {
    const { driver, pages } = fakeDriver();
    const bridge = await startAgentBrowser({ driver: async () => driver });
    const post = async (input: Record<string, unknown>) => (await fetch(bridge.url, { method: 'POST', headers: { Authorization: `Bearer ${bridge.token}` }, body: JSON.stringify({ sessionId: 'chat', ...input }) })).json();
    try {
      await post({ action: 'navigate', url: 'https://fly.io/dashboard/billing', sites: ['fly.io'] });
      const click = vi.fn(async () => {});
      pages[0].locator = vi.fn(() => ({ first: () => ({ click }) }));
      // The bridge's look at the element, then the page summary after a click.
      pages[0].evaluate = vi.fn(async (fn: unknown) => typeof fn === 'function' && fn.name === 'probeInPage'
        ? { target: { tag: 'button', label: 'Pay $11.40 now', paymentForm: false }, page: { paymentFields: false, checkoutPath: false } }
        : 'Paid');
      expect(await post({ action: 'click', selector: '#pay', sites: ['fly.io'] })).toEqual({ output: '', stop: { kind: 'pay', label: 'Pay $11.40 now', host: 'fly.io' } });
      expect(click).not.toHaveBeenCalled();
      // Outside the task's sites, acting on the page stops first.
      expect(await post({ action: 'click', selector: '#pay', sites: ['vercel.com'] })).toEqual({ output: '', stop: { kind: 'site', label: '', host: 'fly.io' } });
      expect(click).not.toHaveBeenCalled();
      expect(await post({ action: 'click', selector: '#pay', sites: ['fly.io'], confirmed: ['pay'] })).toEqual({ output: 'Example\nPaid' });
      expect(click).toHaveBeenCalledOnce();
      // Reading never stops.
      expect(await post({ action: 'inspect', sites: ['vercel.com'] })).toEqual({ output: 'Example\nPaid' });
    } finally { bridge.close(); }
  });

  it('rejects unauthenticated and page-origin requests, isolates content, and closes sessions', async () => {
    const { driver, pages } = fakeDriver();
    const bridge = await startAgentBrowser({ driver: async () => driver });
    const body = JSON.stringify({ sessionId: 'chat', action: 'navigate', url: 'https://example.com' });
    const post = (headers: Record<string, string>, payload = body) => fetch(bridge.url, { method: 'POST', headers, body: payload });
    try {
      expect((await post({})).status).toBe(403);
      expect((await post({ Authorization: `Bearer ${bridge.token}`, Origin: 'https://evil.test' })).status).toBe(403);
      expect(fake.windows).toHaveLength(0);
      const headers = { Authorization: `Bearer ${bridge.token}` };
      expect((await post(headers, JSON.stringify({ sessionId: 'chat', action: 'navigate', url: 'file:///secret' }))).status).toBe(400);
      expect((await post(headers, JSON.stringify({ sessionId: 'chat', action: 'launch_missiles' }))).status).toBe(400);
      expect(fake.windows).toHaveLength(0);
      const result = await post(headers);
      expect(await result.json()).toEqual({ output: 'Example\nBody' });
      expect(pages[0].goto).toHaveBeenCalledWith('https://example.com', expect.anything());
      const win = fake.windows[0];
      expect(driver.adopted).toEqual([win]);
      expect(win.loadURL).toHaveBeenCalledWith('about:blank'); // committed before Playwright adopts it
      expect(win.opts).toMatchObject({ show: false, skipTaskbar: true });
      if (process.platform !== 'linux') expect(win.opts.focusable).toBe(false);
      expect(win.show).not.toHaveBeenCalled();
      expect(win.showInactive).not.toHaveBeenCalled();
      await post(headers, JSON.stringify({ sessionId: 'chat', action: 'inspect', visible: true }));
      expect(win.showInactive).toHaveBeenCalledOnce();
      await post(headers, JSON.stringify({ sessionId: 'chat', action: 'inspect', visible: false }));
      expect(win.hide).toHaveBeenCalledOnce();
      expect(win.show).not.toHaveBeenCalled();
      expect(win.opts.webPreferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false, disableDialogs: true });
      expect(win.opts.webPreferences.partition).not.toContain('persist:');
      expect(win.webContents.setWindowOpenHandler.mock.calls[0][0]()).toEqual({ action: 'deny' });
      const callback = vi.fn();
      win.webContents.session.setPermissionRequestHandler.mock.calls[0][0](null, 'camera', callback);
      expect(callback).toHaveBeenCalledWith(false);
      const close = await post(headers, JSON.stringify({ sessionId: 'chat', action: 'close' }));
      expect(await close.json()).toEqual({ output: 'In-app browser closed.' });
      expect(driver.forgotten).toContain(win); // debugger detached before the window is destroyed
      expect(driver.closed).toBe(true);
      expect(win.destroyed).toBe(true);
    } finally { bridge.close(); }
  });

  it('manages tabs per chat and returns screenshots as image data, not text', async () => {
    const drivers: ReturnType<typeof fakeDriver>[] = [];
    const bridge = await startAgentBrowser({ driver: async () => { const d = fakeDriver(); drivers.push(d); return d.driver; } });
    const post = async (input: object) => {
      const response = await fetch(bridge.url, { method: 'POST', headers: { Authorization: `Bearer ${bridge.token}` }, body: JSON.stringify(input) });
      return { status: response.status, body: await response.json() };
    };
    try {
      expect((await post({ sessionId: 'a', action: 'tabs' })).body.output).toBe('No tabs open.');
      expect(fake.windows).toHaveLength(0); // listing never opens a window
      await post({ sessionId: 'a', action: 'navigate', url: 'https://one.test/' });
      await post({ sessionId: 'a', action: 'tab_new', url: 'https://two.test/' });
      const tabs = (await post({ sessionId: 'a', action: 'tabs' })).body.output;
      expect(tabs).toContain('  [0] https://one.test/');
      expect(tabs).toContain('* [1] https://two.test/');
      expect((await post({ sessionId: 'a', action: 'tab_switch', tab: 0 })).body.output).toContain('* [0] https://one.test/');
      expect((await post({ sessionId: 'a', action: 'tab_switch', tab: 7 })).status).toBe(400);
      // Another chat gets its own driver and windows.
      await post({ sessionId: 'b', action: 'inspect' });
      expect(drivers).toHaveLength(2);
      expect(fake.windows[2].opts.webPreferences.partition).not.toBe(fake.windows[0].opts.webPreferences.partition);
      const shot = await post({ sessionId: 'a', action: 'screenshot' });
      expect(shot.body.image).toEqual({ data: PNG.toString('base64'), mime: 'image/png', width: 1100, height: 760 });
      expect(shot.body.output).not.toContain(shot.body.image.data);
      expect(drivers[0].pages[0].screenshot).toHaveBeenCalledWith(expect.objectContaining({ type: 'png' })); // the active tab, a fresh frame
      expect((await post({ sessionId: 'a', action: 'tab_close', tab: 1 })).body.output).toContain('Closed tab 1');
      expect(fake.windows[1].destroyed).toBe(true);
      expect(drivers[0].driver.forgotten).toContain(fake.windows[1]);
      expect((await post({ sessionId: 'a', action: 'tab_close' })).body.output).toContain('the in-app browser is closed');
      expect(drivers[0].driver.closed).toBe(true);
      expect(fake.windows[2].destroyed).toBe(false);
    } finally { bridge.close(); }
    expect(fake.windows.every((w) => w.destroyed)).toBe(true);
  });

  it('answers the daemon folder picker request through the same token, opening no browser', async () => {
    const pickFolder = vi.fn(async () => 'C:\\picked');
    const bridge = await startAgentBrowser({ driver: async () => fakeDriver().driver, pickFolder });
    const post = (headers: Record<string, string>) => fetch(bridge.url, { method: 'POST', headers, body: JSON.stringify({ tool: 'pickFolder' }) });
    try {
      expect((await post({})).status).toBe(403);
      expect(pickFolder).not.toHaveBeenCalled();
      const ok = await post({ Authorization: `Bearer ${bridge.token}` });
      expect(await ok.json()).toEqual({ path: 'C:\\picked' });
      pickFolder.mockResolvedValueOnce(null as never);
      expect(await (await post({ Authorization: `Bearer ${bridge.token}` })).json()).toEqual({ path: null });
      expect(fake.windows).toHaveLength(0);
    } finally { bridge.close(); }
    const bare = await startAgentBrowser({ driver: async () => fakeDriver().driver });
    try {
      const refused = await fetch(bare.url, { method: 'POST', headers: { Authorization: `Bearer ${bare.token}` }, body: JSON.stringify({ tool: 'pickFolder' }) });
      expect(refused.status).toBe(400);
    } finally { bare.close(); }
  });

  it('answers what the daemon asks of the window shell, behind the token', async () => {
    const shell = { nativeWindow: vi.fn(() => '1234'), dialog: vi.fn(async () => ['C:\\a.txt']), quitForUpdate: vi.fn(), quit: vi.fn(),
      serviceStatus: vi.fn(() => ({ protocolVersion: 1 as const, agentRunning: true, restart: true, updateInstall: true })),
      serviceRestart: vi.fn(() => ({ restarting: true as const })),
      servicePrepareInstall: vi.fn(() => ({ prepared: true as const })),
    };
    const bridge = await startAgentBrowser({ driver: async () => fakeDriver().driver, shell });
    const post = async (body: unknown, auth = true) => {
      const res = await fetch(bridge.url, { method: 'POST', headers: auth ? { Authorization: `Bearer ${bridge.token}` } : {}, body: JSON.stringify(body) });
      return { status: res.status, body: await res.json() };
    };
    try {
      for (const tool of ['serviceStatus', 'serviceRestart', 'servicePrepareInstall']) {
        expect((await post({ tool }, false)).status).toBe(403);
        const origin = await fetch(bridge.url, { method: 'POST', headers: { Authorization: `Bearer ${bridge.token}`, Origin: 'https://example.com' }, body: JSON.stringify({ tool }) });
        expect(origin.status).toBe(403);
      }
      expect(shell.serviceRestart).not.toHaveBeenCalled();
      expect((await post({ tool: 'serviceStatus' })).body).toEqual({ protocolVersion: 1, agentRunning: true, restart: true, updateInstall: true });
      expect((await post({ tool: 'serviceRestart', command: 'arbitrary shell' })).status).toBe(400);
      expect(shell.serviceRestart).not.toHaveBeenCalled();
      expect((await post({ tool: 'serviceRestart' })).body).toEqual({ restarting: true });
      expect(shell.serviceRestart).toHaveBeenCalledOnce();
      expect((await post({ tool: 'servicePrepareInstall', command: 'no' })).status).toBe(400);
      expect(shell.servicePrepareInstall).not.toHaveBeenCalled();
      expect((await post({ tool: 'servicePrepareInstall' })).body).toEqual({ prepared: true });
      expect(shell.servicePrepareInstall).toHaveBeenCalledOnce();
      expect((await post({ tool: 'nativeWindow' }, false)).status).toBe(403);
      expect((await post({ tool: 'nativeWindow' })).body).toEqual({ handle: '1234' });
      expect((await post({ tool: 'dialog', kind: 'openFiles', options: { multiple: true } })).body).toEqual({ result: ['C:\\a.txt'] });
      expect(shell.dialog).toHaveBeenCalledWith('openFiles', { multiple: true });
      expect((await post({ tool: 'dialog', kind: 'exec' })).status).toBe(400);
      expect((await post({ tool: 'quitForUpdate' })).body).toEqual({ ok: true });
      expect(shell.quitForUpdate).toHaveBeenCalledOnce();
      // SK-3: a phone's app:quit, which the daemon passes on.
      expect((await post({ tool: 'quit' }, false)).status).toBe(403);
      expect(shell.quit).not.toHaveBeenCalled();
      expect((await post({ tool: 'quit' })).body).toEqual({ ok: true });
      expect(shell.quit).toHaveBeenCalledOnce();
      expect(fake.windows).toHaveLength(0);
    } finally { bridge.close(); }
  });
});

describe('phase timings', () => {
  it('reports startup phases on a fresh chat, only action phases when warm, and failures', async () => {
    const { driver } = fakeDriver();
    const adopt = driver.adopt.bind(driver);
    driver.adopt = async (win: any, mark?: any) => mark('attach', () => adopt(win));
    const timings: any[] = [];
    const bridge = await startAgentBrowser({ driver: async () => driver, onTiming: (t) => timings.push(t) });
    const post = (input: object) => fetch(bridge.url, { method: 'POST', headers: { Authorization: `Bearer ${bridge.token}` }, body: JSON.stringify({ sessionId: 'timed', ...input }) });
    try {
      await post({ action: 'navigate', url: 'https://example.com' });
      await post({ action: 'inspect' });
      await post({ action: 'tab_switch', tab: 5 });
      expect(timings.map((t) => [t.action, t.fresh, t.ok])).toEqual([['navigate', true, true], ['inspect', false, true], ['tab_switch', false, false]]);
      expect(timings[0].phases.map((p: any) => p.phase)).toEqual(['driver', 'window', 'attach', 'navigate', 'summary']);
      expect(timings[1].phases.map((p: any) => p.phase)).toEqual(['summary']);
      for (const t of timings) {
        expect(t.totalMs).toBeGreaterThanOrEqual(0);
        for (const phase of t.phases) expect(phase.ms).toBeGreaterThanOrEqual(0);
      }
      // The size of the reply as the backend receives it.
      expect(timings[1].responseBytes).toBe(Buffer.byteLength(JSON.stringify({ output: 'Example\nBody' })));
      expect(timings[2].responseBytes).toBe(Buffer.byteLength(JSON.stringify({ error: 'No tab 5. Use the tabs action to list them.' })));
    } finally { bridge.close(); }
  });

  it('never lets a throwing listener fail the request', async () => {
    const bridge = await startAgentBrowser({ driver: async () => fakeDriver().driver, onTiming: () => { throw new Error('listener'); } });
    try {
      const res = await fetch(bridge.url, { method: 'POST', headers: { Authorization: `Bearer ${bridge.token}` }, body: JSON.stringify({ sessionId: 'x', action: 'inspect' }) });
      expect(res.status).toBe(200);
    } finally { bridge.close(); }
  });
});

describe('hidden-window frames', () => {
  const win = (visible = false) => {
    const calls: string[] = [];
    return { calls, win: { isDestroyed: () => false, isVisible: () => visible, webContents: { beginFrameSubscription: () => calls.push('begin'), endFrameSubscription: () => calls.push('end') } } as any };
  };

  it('keeps frames coming only while the action runs, and always releases them', async () => {
    const hidden = win();
    expect(await withFramesAwake(hidden.win, async () => { hidden.calls.push('work'); return 1; })).toBe(1);
    expect(hidden.calls).toEqual(['begin', 'work', 'end']);
    await expect(withFramesAwake(hidden.win, async () => { throw new Error('page'); })).rejects.toThrow('page');
    expect(hidden.calls.slice(3)).toEqual(['begin', 'end']);
  });

  it('leaves a visible window alone', async () => {
    const shown = win(true);
    await withFramesAwake(shown.win, async () => {});
    expect(shown.calls).toEqual([]);
  });

  it('wakes frames for clicks and screenshots only, unless turned off', async () => {
    for (const wakeFrames of [undefined, false]) {
      const { driver } = fakeDriver();
      const bridge = await startAgentBrowser({ driver: async () => driver, wakeFrames });
      const post = (input: object) => fetch(bridge.url, { method: 'POST', headers: { Authorization: `Bearer ${bridge.token}` }, body: JSON.stringify({ sessionId: 'frames', ...input }) });
      try {
        await post({ action: 'navigate', url: 'https://example.com' });
        const w = fake.windows.at(-1);
        const subscribed: string[] = [];
        w.webContents.beginFrameSubscription = vi.fn(() => subscribed.push('begin'));
        w.webContents.endFrameSubscription = vi.fn(() => subscribed.push('end'));
        for (const action of ['inspect', 'fill', 'click', 'screenshot']) await post({ action, selector: '#a', value: 'x' });
        expect(subscribed).toEqual(wakeFrames === false ? [] : ['begin', 'end', 'begin', 'end']);
      } finally { bridge.close(); }
    }
  });
});

describe('idle tabs stop rendering', () => {
  // 'hide' and 'show' are setBackgroundThrottling(true) and (false); a wake is both, in that order.
  const win = () => {
    const calls: string[] = [];
    const listeners = new Map<string, () => void>();
    let destroyed = false;
    const webContents = {
      setBackgroundThrottling: (allowed: boolean) => calls.push(allowed ? 'hide' : 'show'),
      on: (event: string, fn: () => void) => listeners.set(event, fn),
      off: (event: string, fn: () => void) => { if (listeners.get(event) === fn) listeners.delete(event); },
    };
    return { calls, listeners, commit: () => listeners.get('did-frame-navigate')?.(), destroy: () => { destroyed = true; }, win: { isDestroyed: () => destroyed, webContents } as any };
  };
  afterEach(() => { vi.useRealTimers(); });

  it('starts asleep, wakes for an action, and sleeps again after the grace period', async () => {
    vi.useFakeTimers();
    const w = win();
    const renderer = tabRenderer(w.win, 1_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(w.calls).toEqual([]); // created asleep: nothing to do until an action
    expect(await renderer.hold(async () => { w.calls.push('work'); return 7; })).toBe(7);
    expect(w.calls).toEqual(['hide', 'show', 'work']);
    await vi.advanceTimersByTimeAsync(999);
    expect(w.calls).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(w.calls.at(-1)).toBe('hide');
    // An action inside the grace period wakes again (the page may have new widgets) and restarts the countdown.
    w.calls.length = 0;
    await renderer.hold(async () => {});
    await vi.advanceTimersByTimeAsync(500);
    await renderer.hold(async () => {});
    await vi.advanceTimersByTimeAsync(999);
    expect(w.calls).toEqual(['hide', 'show', 'hide', 'show']);
    await vi.advanceTimersByTimeAsync(1);
    expect(w.calls.at(-1)).toBe('hide');
  });

  it('never sleeps while an action holds the tab, and an overlapping hold never re-hides it', async () => {
    vi.useFakeTimers();
    const w = win();
    const renderer = tabRenderer(w.win, 1_000);
    let finish!: () => void;
    const held = renderer.hold(() => new Promise<void>((resolve) => { finish = resolve; }));
    await expect(renderer.hold(async () => { throw new Error('page'); })).rejects.toThrow('page');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(w.calls).toEqual(['hide', 'show']);
    finish(); await held;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(w.calls).toEqual(['hide', 'show', 'hide']);
  });

  it('re-wakes on a frame commit while awake, never while asleep', async () => {
    vi.useFakeTimers();
    const w = win();
    const renderer = tabRenderer(w.win, 1_000);
    w.commit();
    expect(w.calls).toEqual([]);
    await renderer.hold(async () => { w.commit(); });
    expect(w.calls).toEqual(['hide', 'show', 'hide', 'show']);
    w.commit(); // inside the grace period: the new page paints too
    expect(w.calls).toHaveLength(6);
    await vi.advanceTimersByTimeAsync(1_000);
    w.commit();
    expect(w.calls).toEqual(['hide', 'show', 'hide', 'show', 'hide', 'show', 'hide']);
    renderer.dispose();
    expect(w.listeners.size).toBe(0);
  });

  it('touches neither a destroyed nor a disposed tab', async () => {
    vi.useFakeTimers();
    const gone = win();
    const a = tabRenderer(gone.win, 10);
    await a.hold(async () => {});
    gone.destroy();
    await vi.advanceTimersByTimeAsync(20);
    await a.hold(async () => {});
    expect(gone.calls).toEqual(['hide', 'show']);
    const disposed = win();
    const b = tabRenderer(disposed.win, 10);
    await b.hold(async () => {});
    b.dispose();
    await vi.advanceTimersByTimeAsync(20);
    expect(disposed.calls).toEqual(['hide', 'show']);
  });

  it('wakes a sleeping tab for every page action and captures, then lets it sleep again', async () => {
    const { driver, pages } = fakeDriver();
    const bridge = await startAgentBrowser({ driver: async () => driver, sleepAfterMs: 20 });
    const post = async (input: object) => (await fetch(bridge.url, { method: 'POST', headers: { Authorization: `Bearer ${bridge.token}` }, body: JSON.stringify({ sessionId: 'idle', ...input }) })).json();
    const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
    try {
      await post({ action: 'navigate', url: 'https://example.com' });
      const w = fake.windows.at(-1);
      const order: string[] = [];
      w.webContents.setBackgroundThrottling.mockImplementation((allowed: boolean) => order.push(allowed ? 'hide' : 'show'));
      w.webContents.beginFrameSubscription.mockImplementation(() => order.push('frames'));
      expect(w.opts).toMatchObject({ show: false, paintWhenInitiallyHidden: false }); // created hidden and asleep
      expect(w.opts.webPreferences.backgroundThrottling).toBe(true);
      await settle();
      expect(order).toEqual(['hide']);
      pages[0].evaluate.mockImplementation(async () => { order.push('evaluate'); return 'Body'; });
      await post({ action: 'inspect' });
      expect(order).toEqual(['hide', 'hide', 'show', 'evaluate']);
      await settle();
      expect(order.at(-1)).toBe('hide');
      // A screenshot wakes the renderer before subscribing to frames.
      pages[0].screenshot.mockImplementation(async () => { order.push('screenshot'); return PNG; });
      order.length = 0;
      await post({ action: 'screenshot' });
      expect(order).toEqual(['hide', 'show', 'frames', 'screenshot']);
      await settle();
      // The capture tool's owned-window screenshot wakes it and waits for paint too.
      w.webContents.executeJavaScript.mockImplementation(async () => { order.push('paint'); });
      w.capturePage.mockImplementation(async () => { order.push('capture'); return { isEmpty: () => false, getSize: () => ({ width: 1100, height: 760 }), toPNG: () => Buffer.from('png') }; });
      order.length = 0;
      const listed = await post({ tool: 'capture', action: 'list' });
      expect(order).toEqual([]); // listing never wakes a tab
      const shot = await post({ tool: 'capture', action: 'screenshot', window_id: listed.windows[0].id });
      expect(shot).toMatchObject({ source: 'owned-page', width: 1100, height: 760 });
      expect(order).toEqual(['hide', 'show', 'frames', 'paint', 'capture']);
      await settle();
      expect(order.at(-1)).toBe('hide');
    } finally { bridge.close(); }
  });
});

describe('errorLine', () => {
  it('reports a message-less page rejection instead of crashing on it', () => {
    expect(errorLine({})).toBe('Browser request failed.');
    expect(errorLine(undefined)).toBe('Browser request failed.');
    expect(errorLine({ message: 'denied\nstack' })).toBe('denied');
    expect(errorLine(new Error('first\nsecond'))).toBe('first');
    expect(errorLine('plain')).toBe('plain');
  });
});

describe('download names', () => {
  it('makes a page-given name a plain file name', () => {
    expect(plainFileName('invoice.pdf')).toBe('invoice.pdf');
    expect(plainFileName('../../.ssh/authorized_keys')).toBe('authorized_keys');
    expect(plainFileName('C:\\Windows\\a:b?.txt')).toBe('a_b_.txt');
    expect(plainFileName('.bashrc')).toBe('bashrc');
    expect(plainFileName(' .. ')).toBe('download');
    expect(plainFileName('x'.repeat(400))).toHaveLength(120);
  });

  it('never picks a path that exists', async () => {
    expect(await freePath('/definitely/not/here', 'a.pdf')).toMatch(/a\.pdf$/);
  });
});
