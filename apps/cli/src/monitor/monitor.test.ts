import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, appendFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain .mjs without types
import { statusLine, visibleLength } from './status.mjs';
// @ts-expect-error plain .mjs without types
import { renderScreen, loadBar, shows, ago, DEFAULT_SETTINGS } from './screen.mjs';
// @ts-expect-error plain .mjs without types
import { openFeed, FEED } from './feed.mjs';
// @ts-expect-error plain .mjs without types
import { splitKeys, startMonitor } from './app.mjs';
import { feedDir } from './main.mjs';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'nekko-monitor-test-')); dirs.push(d); return d; };

const at = 1_000_000;

describe('the cat status line', () => {
  const base = { now: at, startedAt: at - 14_000, frame: 0, columns: 100 };
  const line = (s: object) => statusLine({ ...base, ...s }) as string;

  it('says it is starting until the app first reports in', () => {
    expect(line({})).toContain('Starting Nekko Agent... 14s');
  });

  it('counts the working chats by phase, and says idle with a sleeping cat when none are', () => {
    const busy = line({ report: { at, activity: { building: 2, verifying: 1, input: 1 } } });
    expect(busy).toContain('m(●.●)m Building 2 · Verifying 1 · 1 waiting on you');
    expect(busy).toMatch(/q stop · r restart$/);
    const idle = line({ report: { at, activity: { building: 0, verifying: 0, input: 0 } } });
    expect(idle).toContain('m(-.-)m Idle');
    expect(idle).not.toContain('Building');
  });

  it('lets the cat look around while agents work, and blink, without changing its width', () => {
    const report = { at, activity: { building: 1, verifying: 0 } };
    const faces = new Set<string>();
    for (let frame = 0; frame < 64; frame++) faces.add(line({ frame, report }).match(/m\(.\..\)m/u)![0]);
    expect([...faces].sort()).toEqual(['m(-.-)m', 'm(●.●)m', 'm(◐.◐)m', 'm(◑.◑)m'].sort());
  });

  it('warns once the heartbeat stops, and says stopped when the last beat said it was quitting', () => {
    const frozen = line({ now: at + 12_000, report: { at, activity: { building: 1, verifying: 0 } } });
    expect(frozen).toContain('No word from the app for 12s: it may be frozen');
    expect(line({ now: at + 12_000, report: { at, quitting: true, activity: null } })).toContain('Nekko Agent has stopped');
  });

  it('keeps a stop in progress on the line, from the launcher or from the app quitting', () => {
    const own = line({ now: at + 3_000, stoppingSince: at, report: { at: at + 2_500, activity: { building: 1, verifying: 0 } } });
    expect(own).toContain('Stopping cleanly... 3s');
    expect(own).toMatch(/q again to force$/);
    expect(line({ report: { at, quitting: true, activity: null } })).toContain('Stopping cleanly...');
  });

  it('names a window that stopped responding and an engine that does not answer', () => {
    expect(line({ report: { at, activity: { building: 1, verifying: 0 }, unresponsive: 1 } })).toContain('a window is not responding');
    expect(line({ report: { at, activity: null } })).toContain('The engine is not answering');
  });

  it('fits the terminal width and has no colour codes unless asked', () => {
    const narrow = line({ columns: 30, report: { at, activity: { building: 12, verifying: 3, input: 2 } } });
    expect([...narrow].length).toBeLessThanOrEqual(30);
    expect(narrow).not.toContain('\x1b[');
    expect(line({ color: true, report: { at, activity: { building: 1, verifying: 0 } } })).toContain('\x1b[');
  });
});

describe('the monitor screen', () => {
  const status = {
    at, pid: 35172, version: '0.10.1024', startedAt: at - (2 * 3600 + 13 * 60) * 1000, packaged: false,
    activity: { building: 0, verifying: 0, input: 0 },
    api: { url: 'http://127.0.0.1:1439', enabled: true, running: true, clients: 1, requests: 340 },
    models: {
      running: true, url: 'http://127.0.0.1:11500/v1',
      resident: [{ id: 'qwen3-8b', vramBytes: 4.2e9, loadedOn: 'gpu', startedAt: at - 12 * 60_000 }],
      loading: [{ id: 'llama-3.2-3b', phase: 'loading', progress: 0.62, startedAt: at - 5000 }],
    },
    connected: { phones: [{ id: 'dev-1', name: "Philip's iPhone" }], apiClients: 1 },
    renderer: 'http://localhost:5173', dataDir: 'C:\\Users\\p\\.nekko\\nekko-agent',
  };
  const view = (over: object = {}) => ({
    now: at, frame: 0, columns: 100, rows: 40, color: false, mode: 'dev', startedAt: at - 60_000,
    status, logs: [], settings: { ...DEFAULT_SETTINGS }, overlay: null, notice: null, scroll: 0, ...over,
  });

  it('starts with the art, then a box that says what runs, since when, where and who is connected', () => {
    const lines: string[] = renderScreen(view());
    expect(lines).toHaveLength(40);
    expect(lines[0]).toContain('/\\_/\\');
    const text = lines.join('\n');
    expect(text).toContain('╭─ Nekko Agent · dev build ');
    expect(text).toMatch(/Nekko Agent 0\.10\.1024 is running since \d\d:\d\d:\d\d · 2h 13m \(pid 35172\)/);
    expect(text).toContain('m(-.-)m Idle'); // the cat sits inside the box now
    expect(text).toContain('http://127.0.0.1:1439 · 1 connected · 340 requests');
    expect(text).toContain('http://127.0.0.1:11500/v1 · 1 loaded');
    expect(text).toContain("1 device (Philip's iPhone) · 1 API client");
    expect(text).toContain('q stop · r restart · u update · m unload a model · s settings');
  });

  it('gives each local model a row: loaded ones with where and how big, loading ones with a bar', () => {
    const text = renderScreen(view()).join('\n');
    expect(text).toMatch(/● qwen3-8b\s+GPU · 4\.2 GB · loaded 12m ago/);
    expect(text).toMatch(/◌ llama-3\.2-3b\s+loading ██████████░░░░░░ 62%/);
  });

  it('says it is starting up before the first heartbeat, with no box rows it cannot fill', () => {
    const text = renderScreen(view({ status: null })).join('\n');
    expect(text).toContain('Starting up Nekko Agent...');
    expect(text).not.toContain('Connected');
    expect(renderScreen(view({ status: null, mode: 'attach' })).join('\n')).toContain('Waiting for Nekko Agent...');
  });

  it('links only the reopen label and shows the shortcut in both terminal modes', () => {
    for (const mode of ['dev', 'attach']) {
      const lines: string[] = renderScreen(view({ mode, columns: 40 }));
      const link = lines.find((line) => line.includes('Reopen Nekko Agent'))!;
      expect(link).toContain('\x1b]8;;nekko-agent://open\x1b\\Reopen Nekko Agent\x1b]8;;\x1b\\  (press o)');
      expect(visibleLength(link)).toBe(39);
      expect(lines.findIndex((line) => line.includes('Building') || line.includes('Idle'))).toBeLessThan(lines.indexOf(link));
    }
  });

  it('hides the reopen action before startup, when stale, and while stopping', () => {
    for (const overrides of [{ status: null }, { now: at + 3000 }, { status: { ...status, quitting: true } }, { stoppingSince: at }]) {
      expect(renderScreen(view(overrides)).join('\n')).not.toContain('nekko-agent://open');
    }
  });

  it('keeps every line inside the terminal, with or without colour, and the box edges aligned', () => {
    for (const color of [false, true]) {
      const lines: string[] = renderScreen(view({ color, columns: 72 }));
      for (const l of lines) expect(visibleLength(l)).toBeLessThan(72);
      const box = lines.filter((l) => /[│╭╰]/.test(l));
      expect(box.length).toBeGreaterThan(5);
      expect(new Set(box.map((l) => visibleLength(l)))).toEqual(new Set([71]));
    }
  });

  it('shows tagged logs under the box; model output goes to its sub-log line unless asked for', () => {
    const logs = [
      { at, tag: 'engine', level: 'info', text: 'nekkod ready' },
      { at, tag: 'claude-code', level: 'info', text: '"Fix the build" started a turn' },
      { at, tag: 'model', sub: 'qwen3-8b', level: 'info', text: 'slot 0: prompt processed' },
      { at, tag: 'electron', level: 'error', text: 'Uncaught TypeError (App.tsx:12)' },
    ];
    const text = renderScreen(view({ logs })).join('\n');
    expect(text).toContain('[engine] nekkod ready');
    expect(text).toContain('[claude-code] "Fix the build" started a turn');
    expect(text).toContain('└ slot 0: prompt processed'); // the model's own line, under its row
    expect(text).not.toContain('[model:qwen3-8b]');
    expect(text).toContain('[electron] Uncaught TypeError');
    const noisy = renderScreen(view({ logs, settings: { ...DEFAULT_SETTINGS, modelLogs: true } })).join('\n');
    expect(noisy).toContain('[model:qwen3-8b] slot 0: prompt processed');
  });

  it('opens the settings with the log toggles and the caution on model logs', () => {
    const text = renderScreen(view({ overlay: { kind: 'settings', index: 1 } })).join('\n');
    expect(text).toContain('[x] Show logs');
    expect(text).toMatch(/› +\[ \] Local model logs {2}\(caution: a lot of noisy logs\)/);
    expect(text).toContain('[x] Error logs');
    expect(text).toContain('[x] Electron app errors');
  });

  it('lists the loaded models to unload, one picked', () => {
    const text = renderScreen(view({ overlay: { kind: 'unload', index: 0 } })).join('\n');
    expect(text).toContain('Unload a model');
    expect(text).toMatch(/› qwen3-8b {2}GPU {2}4\.2 GB/);
  });
});

describe('log filters', () => {
  const e = (tag: string, level = 'info') => ({ at, tag, level, text: 'x' });
  it('hides model logs by default, and each kind of error by its own switch', () => {
    const s = { ...DEFAULT_SETTINGS };
    expect(shows(e('model'), s)).toBe(false);
    expect(shows(e('app', 'error'), s)).toBe(true);
    expect(shows(e('app', 'error'), { ...s, errors: false })).toBe(false);
    expect(shows(e('electron', 'error'), { ...s, electronErrors: false })).toBe(false);
    // Logs off still shows errors when error logs are on.
    expect(shows(e('app'), { ...s, logs: false })).toBe(false);
    expect(shows(e('app', 'error'), { ...s, logs: false })).toBe(true);
  });
  it('draws a load bar and short ages', () => {
    expect(loadBar(0.5, 10)).toBe('█████░░░░░ 50%');
    expect(loadBar(75, 4)).toBe('███░ 75%');
    expect(ago(45_000)).toBe('45s');
    expect(ago(3 * 3600_000 + 5 * 60_000)).toBe('3h 5m');
  });
});

describe('the monitor feed (the monitor side)', () => {
  it('touches attached, reads the heartbeat, tails the log and starts over when the app rewrites it', () => {
    const dir = tmp();
    const feed = openFeed(dir);
    feed.touch();
    expect(Date.now() - statSync(join(dir, FEED.attached)).mtimeMs).toBeLessThan(5000);
    expect(feed.readStatus()).toBeNull();
    writeFileSync(join(dir, FEED.status), JSON.stringify({ at: 1 }));
    expect(feed.readStatus()).toEqual({ at: 1 });

    const log = join(dir, FEED.log);
    // The second line is still being written: it waits for its end.
    writeFileSync(log, '{"at":1,"tag":"app","text":"one"}\n{"at":2,"tag":"app","text":"tw');
    expect(feed.readNewLogs().entries.map((x: { text: string }) => x.text)).toEqual(['one']);
    appendFileSync(log, 'o"}\n');
    expect(feed.readNewLogs().entries.map((x: { text: string }) => x.text)).toEqual(['two']);
    writeFileSync(log, `${JSON.stringify({ at: 3, tag: 'app', text: 'fresh' })}\n`);
    const again = feed.readNewLogs();
    expect(again.reset).toBe(true);
    expect(again.entries.map((x: { text: string }) => x.text)).toEqual(['fresh']);
  });

  it('sends a command as a whole file, never a half-written one', () => {
    const dir = tmp();
    openFeed(dir).send({ cmd: 'unload', id: 'qwen3-8b' });
    const files = readdirSync(dir).filter((n) => n.startsWith(FEED.cmdPrefix));
    expect(files).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(dir, files[0]), 'utf8'))).toEqual({ cmd: 'unload', id: 'qwen3-8b' });
  });

  it('finds the feed from a flag, NEKKO_MONITOR_DIR, or the data folder', () => {
    expect(feedDir('/x/feed', '/data')).toBe('/x/feed');
    const before = process.env.NEKKO_MONITOR_DIR;
    delete process.env.NEKKO_MONITOR_DIR;
    try { expect(feedDir(undefined, '/data')).toBe(join('/data', 'monitor')); }
    finally { if (before !== undefined) process.env.NEKKO_MONITOR_DIR = before; }
  });
});

describe('keys', () => {
  it.each(['dev', 'attach'])('asks the watched app to reopen without closing or restarting the %s monitor', (mode) => {
    vi.useFakeTimers();
    const dir = tmp();
    const input = new PassThrough();
    const out = new PassThrough();
    const onClose = vi.fn();
    const onStop = vi.fn();
    const onRestart = vi.fn();
    const monitor = startMonitor({ dir, mode, settingsFile: join(dir, 'settings.json'), input, out, onClose, onStop, onRestart });
    const commands = () => readdirSync(dir).filter((name) => name.startsWith(FEED.cmdPrefix));
    try {
      input.write('o');
      expect(commands()).toEqual([]);
      writeFileSync(join(dir, FEED.status), JSON.stringify({ at: Date.now(), pid: 42 }));
      vi.advanceTimersByTime(120);
      input.write('O');
      expect(commands()).toHaveLength(1);
      expect(JSON.parse(readFileSync(join(dir, commands()[0]!), 'utf8'))).toEqual({ cmd: 'show-window', pid: 42 });
      vi.advanceTimersByTime(3000);
      input.write('o');
      expect(commands()).toHaveLength(1);
      expect(onClose).not.toHaveBeenCalled();
      expect(onStop).not.toHaveBeenCalled();
      expect(onRestart).not.toHaveBeenCalled();
    } finally { monitor.close(); vi.useRealTimers(); }
  });

  it('splits a burst of input into keys and escape sequences', () => {
    expect(splitKeys('q')).toEqual(['q']);
    expect(splitKeys('\x1b[A\x1b[B')).toEqual(['\x1b[A', '\x1b[B']);
    expect(splitKeys('\x1b[5~m')).toEqual(['\x1b[5~', 'm']);
    expect(splitKeys('\x1b')).toEqual(['\x1b']);
  });
});
