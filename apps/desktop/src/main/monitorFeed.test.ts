import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { describeAgentEvent, errorish, MONITOR_FEED, newLines, startMonitorFeed, tagConsoleLine, type FeedEngine } from './monitorFeed.js';

const dirs: string[] = [];
const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.useRealTimers();
});

function fakeEngine(answers: Record<string, unknown>, calls: unknown[][] = []): FeedEngine {
  const call = async <T>(channel: string, ...args: unknown[]): Promise<T> => {
    calls.push([channel, ...args]);
    const a = answers[channel];
    if (a instanceof Error) throw a;
    return (typeof a === 'function' ? (a as (...x: unknown[]) => unknown)(...args) : a) as T;
  };
  return { running: true, endpoint: () => new Promise(() => {}), call, callWithin: (_ms, channel, ...args) => call(channel, ...args) };
}

const events = () => {
  const handlers: Record<string, ((...args: any[]) => void)[]> = {};
  return {
    on: (e: string, f: (...args: any[]) => void) => { (handlers[e] ??= []).push(f); },
    fire: (e: string, ...args: any[]) => { for (const f of handlers[e] ?? []) f(...args); },
  };
};

function start(engine: FeedEngine, over: Partial<Parameters<typeof startMonitorFeed>[0]> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nekko-feed-test-'));
  dirs.push(dir);
  const app = events();
  const feed = startMonitorFeed({
    dir, engine, app: app as never, windows: [],
    info: { version: '0.10.1024', pid: 42, startedAt: 1000, packaged: true, dataDir: '/data' },
    quitting: () => false, showWindow: () => {}, devLaunch: true, ...over,
  });
  stops.push(feed.stop);
  const attach = () => writeFileSync(join(dir, MONITOR_FEED.attached), '');
  const status = () => JSON.parse(readFileSync(join(dir, MONITOR_FEED.status), 'utf8'));
  const log = () => existsSync(join(dir, MONITOR_FEED.log))
    ? readFileSync(join(dir, MONITOR_FEED.log), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : [];
  return { dir, app, feed, attach, status, log };
}

const ENGINE = {
  'chat:activity': { building: 1, verifying: 0, input: 0 },
  'engine:status': {
    running: true, port: 11500, log: ['router up'],
    resident: [{ id: 'qwen3-8b', vramBytes: 4e9, loadedOn: 'gpu', startedAt: 5 }],
    loading: [{ id: 'llama', phase: 'loading', progress: 0.4, startedAt: 6 }],
  },
  'apiServer:status': { clientUrl: 'http://127.0.0.1:1439', settings: { enabled: true }, running: true, clients: 2, requests: 9 },
  'remote:status': { enabled: true, connected: ['p1'], devices: [{ id: 'p1', name: "Philip's iPhone" }, { id: 'p2', name: 'iPad' }], online: true },
  'update:state': { state: 'idle', currentVersion: '0.10.1024' },
  'infer:list': [{ modelId: 'qwen3-8b' }],
  'infer:log': ['load_tensors: done', 'server listening'],
  'engine:unload': { ok: true },
};

describe('the monitor feed', () => {
  it('writes nothing while no monitor watches', async () => {
    vi.useFakeTimers();
    const calls: unknown[][] = [];
    const { dir } = start(fakeEngine(ENGINE, calls));
    await vi.advanceTimersByTimeAsync(3000);
    expect(readdirSync(dir)).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('once attached, writes the heartbeat: running since, API, models, who is connected, activity', async () => {
    vi.useFakeTimers();
    const { attach, status } = start(fakeEngine(ENGINE));
    attach();
    await vi.advanceTimersByTimeAsync(3100);
    const s = status();
    expect(s).toMatchObject({
      pid: 42, version: '0.10.1024', startedAt: 1000, packaged: true, quitting: false, unresponsive: 0,
      activity: { building: 1, verifying: 0, input: 0 },
      api: { url: 'http://127.0.0.1:1439', enabled: true, running: true, clients: 2, requests: 9 },
      models: {
        running: true, url: 'http://127.0.0.1:11500/v1',
        resident: [{ id: 'qwen3-8b', vramBytes: 4e9, loadedOn: 'gpu', startedAt: 5 }],
        loading: [{ id: 'llama', phase: 'loading', progress: 0.4 }],
      },
      connected: { phones: [{ id: 'p1', name: "Philip's iPhone" }], apiClients: 2, relayOnline: true },
    });
  });

  it("logs each model's own output once, under the model's name, and the router's as the server", async () => {
    vi.useFakeTimers();
    const { attach, log } = start(fakeEngine(ENGINE));
    attach();
    await vi.advanceTimersByTimeAsync(4100);
    const model = log().filter((e) => e.tag === 'model');
    expect(model.filter((e) => e.sub === 'qwen3-8b').map((e) => e.text)).toEqual(['load_tensors: done', 'server listening']);
    expect(model.filter((e) => e.sub === 'server').map((e) => e.text)).toEqual(['router up']);
  });

  it('unloads a model when the monitor asks, and says so in the log', async () => {
    vi.useFakeTimers();
    const calls: unknown[][] = [];
    const { attach, dir, log } = start(fakeEngine(ENGINE, calls));
    attach();
    writeFileSync(join(dir, `${MONITOR_FEED.cmdPrefix}1.json`), JSON.stringify({ cmd: 'unload', id: 'qwen3-8b' }));
    await vi.advanceTimersByTimeAsync(2100);
    expect(calls).toContainEqual(['engine:unload', 'qwen3-8b']);
    expect(readdirSync(dir).some((n) => n.startsWith(MONITOR_FEED.cmdPrefix))).toBe(false);
    expect(log().map((e) => e.text)).toContain('Unloaded qwen3-8b.');
  });

  it('reopens the window only for the watched process while it is not quitting', async () => {
    vi.useFakeTimers();
    const showWindow = vi.fn();
    let quitting = false;
    const { attach, dir } = start(fakeEngine(ENGINE), { showWindow, quitting: () => quitting });
    attach();
    const ask = (pid: number) => writeFileSync(join(dir, MONITOR_FEED.cmdPrefix + 'show.json'), JSON.stringify({ cmd: 'show-window', pid }));
    ask(41);
    await vi.advanceTimersByTimeAsync(1000);
    expect(showWindow).not.toHaveBeenCalled();
    ask(42);
    await vi.advanceTimersByTimeAsync(1000);
    expect(showWindow).toHaveBeenCalledTimes(1);
    quitting = true;
    ask(42);
    await vi.advanceTimersByTimeAsync(1000);
    expect(showWindow).toHaveBeenCalledTimes(1);
  });

  it('updates the installed app: check, download, install', async () => {
    vi.useFakeTimers();
    const calls: unknown[][] = [];
    const engine = fakeEngine({ ...ENGINE, 'update:check': { state: 'available', version: '0.11.1000' }, 'update:download': { state: 'downloaded', version: '0.11.1000' }, 'update:install': null }, calls);
    const { attach, dir } = start(engine);
    attach();
    writeFileSync(join(dir, `${MONITOR_FEED.cmdPrefix}1.json`), JSON.stringify({ cmd: 'update' }));
    await vi.advanceTimersByTimeAsync(2100);
    const channels = calls.map((c) => c[0]);
    expect(channels.indexOf('update:check')).toBeLessThan(channels.indexOf('update:download'));
    expect(channels.indexOf('update:download')).toBeLessThan(channels.indexOf('update:install'));
  });

  it('does not install anything for a copy that runs from source', async () => {
    vi.useFakeTimers();
    const calls: unknown[][] = [];
    const { attach, dir, log } = start(fakeEngine(ENGINE, calls), { info: { version: 'dev', pid: 1, startedAt: 1, packaged: false, dataDir: '/d' } });
    attach();
    writeFileSync(join(dir, `${MONITOR_FEED.cmdPrefix}1.json`), JSON.stringify({ cmd: 'update' }));
    await vi.advanceTimersByTimeAsync(1100);
    expect(calls.map((c) => c[0])).not.toContain('update:check');
    expect(log().map((e) => e.text).join('\n')).toContain('press u in the npm run dev terminal');
  });

  it("relays Electron app errors: a window's console errors, a crashed renderer", async () => {
    vi.useFakeTimers();
    const { attach, app, log } = start(fakeEngine(ENGINE));
    const wc = events();
    app.fire('web-contents-created', {}, wc);
    wc.fire('console-message', { level: 'error', message: 'Uncaught TypeError: x is undefined', sourceId: 'http://localhost:5173/src/App.tsx', lineNumber: 12 });
    wc.fire('console-message', { level: 'info', message: 'hello' });
    wc.fire('render-process-gone', {}, { reason: 'crashed', exitCode: 3 });
    attach();
    await vi.advanceTimersByTimeAsync(1100);
    const electron = log().filter((e) => e.tag === 'electron');
    expect(electron.map((e) => e.text)).toEqual(['Uncaught TypeError: x is undefined (App.tsx:12)', "a window's renderer is gone (crashed, exit 3)"]);
    expect(electron.every((e) => e.level === 'error')).toBe(true);
  });

  it("relays main's console outside npm run dev only, tagged by its prefix", async () => {
    vi.useFakeTimers();
    const original = console.log;
    console.log = () => {};
    try {
      const { attach, log } = start(fakeEngine(ENGINE), { devLaunch: false });
      console.log('engine: nekkod exited (1); restarting in 500ms');
      attach();
      await vi.advanceTimersByTimeAsync(1100);
      expect(log()).toContainEqual(expect.objectContaining({ tag: 'engine', text: 'nekkod exited (1); restarting in 500ms', level: 'error' }));
    } finally {
      for (const stop of stops.splice(0)) stop();
      console.log = original;
    }
  });
});

describe('feed helpers', () => {
  it('finds the lines a ring buffer gained since last time', () => {
    expect(newLines([], ['a', 'b'])).toEqual(['a', 'b']);
    expect(newLines(['a', 'b'], ['a', 'b', 'c'])).toEqual(['c']);
    expect(newLines(['a', 'b', 'c'], ['b', 'c', 'd', 'e'])).toEqual(['d', 'e']); // the oldest rolled off
    expect(newLines(['a', 'b'], ['a', 'b'])).toEqual([]);
    expect(newLines(['x'], ['y'])).toEqual(['y']);
  });
  it('tags console lines and spots errors without crying wolf', () => {
    expect(tagConsoleLine('[relay] connected', 'info')).toEqual({ tag: 'relay', text: 'connected', level: 'info' });
    expect(tagConsoleLine('nekkod: started', 'info')).toEqual({ tag: 'engine', text: 'started', level: 'info' });
    expect(errorish('Build failed with 2 errors')).toBe(true);
    expect(errorish('found 0 errors')).toBe(false);
  });
  it('words agent events plainly, and says nothing for streaming text mid-turn', () => {
    expect(describeAgentEvent({ type: 'text', sessionId: 's', delta: 'hi' }, false)).toEqual({ text: 'started a turn', level: 'info' });
    expect(describeAgentEvent({ type: 'text', sessionId: 's', delta: 'hi' }, true)).toBeNull();
    expect(describeAgentEvent({ type: 'tool_approval_required', sessionId: 's', call: { id: '1', name: 'Bash', input: {} }, reason: 'writes files', severity: 'medium' } as never, true)!.level).toBe('warn');
    expect(describeAgentEvent({ type: 'error', sessionId: 's', message: 'boom' } as never, true)).toEqual({ text: 'stopped with an error: boom', level: 'error' });
  });
});
