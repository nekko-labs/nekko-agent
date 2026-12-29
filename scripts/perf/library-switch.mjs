#!/usr/bin/env node
/**
 * Clicking back and forth between Agents and Library, on a scratch data dir
 * with 60 chats that each wrote a few files and a six-chat board (never the
 * user's data). Report only, about half a minute.
 *
 *   node scripts/perf/library-switch.mjs [--renderer <built renderer dir>] [--laps 6] [--slowdown 4]
 *   node scripts/perf/library-switch.mjs --away   what Agents costs while you are on Library: memory, and
 *                                                 the page's main-thread time with no chat and six chats working
 *
 * Per click: `shown` is click to the page laid out plus a frame, `gap` the
 * longest wait between frames and `blocked` the long-task time in the 1.5 s
 * after the click, `chats` the full transcripts read and `dirs` the folders listed.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertPortFree, killTree, launchBrowser } from './lib/browser.mjs';
import { connectCdp } from './lib/cdp.mjs';
import { boardMemory } from './lib/board-memory.mjs';
import { transcript } from './lib/content.mjs';
import { STREAM_TRIGGER, startMockProvider } from './lib/mock-provider.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i < 0 ? fallback : args[i + 1]; };
const RENDERER = resolve(opt('renderer', join(ROOT, 'apps/desktop/out/renderer')));
const LAPS = Number(opt('laps', 6));
const SLOWDOWN = Number(opt('slowdown', 1));
const PORT = 4396;
const CDP_PORT = 9396;
const MOCK_PORT = 4397;
const AWAY = args.includes('--away');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const data = mkdtempSync(join(tmpdir(), 'nekko-library-perf-'));
const project = join(data, 'project').replaceAll('\\', '/');
const now = Date.now();
const ids = Array.from({ length: 60 }, (_, i) => `s_lib_${String(i).padStart(2, '0')}`);

function seed() {
  mkdirSync(join(data, 'sessions'));
  ids.forEach((id, i) => {
    const folder = `${project}/out-${i}`;
    mkdirSync(folder, { recursive: true });
    const messages = transcript({ seed: 2000 + i, count: 400, marker: (turn) => `[${id}-${turn}]` });
    ['report.md', 'notes.md', 'data.csv', 'page.html'].forEach((name, n) => {
      const path = `${folder}/${name}`;
      writeFileSync(path, name.endsWith('html') ? `<h1>Page ${i}</h1>` : `# File ${i}\n\nSome words, 1, 2\n`);
      const reply = messages.filter((m) => m.role === 'assistant' && m.toolCalls)[n];
      reply.toolCalls = [{ ...reply.toolCalls[0], name: 'write_file', input: { path, content: 'x' } }];
    });
    writeFileSync(join(data, 'sessions', `${id}.json`), JSON.stringify({
      id, title: `Library chat ${i}`, titleAuto: false, providerId: 'mock', modelId: 'mock-1', mode: 'yolo', workspaceId: 'w1',
      messages, createdAt: now - 86_400_000, updatedAt: now - i * 60_000,
    }));
  });
  const panes = ids.slice(0, 6).map((refId, i) => ({ id: `pane_${i + 1}`, kind: 'chat', refId, zone: `Zone ${i + 1}`, tint: i }));
  const row = (id, children) => ({ id, dir: 'row', children, sizes: children.map(() => 1 / children.length) });
  const wall = {
    layout: { mode: 'grid', cols: 3, rows: 2 }, dock: { side: 'right', show: false, panels: {}, minimized: {} },
    root: { id: 'split_9', dir: 'col', children: [row('split_7', panes.slice(0, 3)), row('split_8', panes.slice(3))], sizes: [0.5, 0.5] },
    autoAdd: false, filter: 'all', insights: { panels: {} }, watermark: now, zones: true, activeZone: 'pane_1', zonesIntro: true,
  };
  writeFileSync(join(data, 'settings.json'), JSON.stringify({
    theme: 'dark', defaultProviderId: 'mock', defaultModelId: 'mock-1', commandWall: wall,
    providers: [{ id: 'mock', kind: 'openai-compat', label: 'Perf mock', baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`, enabled: true }],
    workspaces: [{ id: 'w1', name: 'project', path: project }], onboarding: { completedAt: now },
  }));
  return wall;
}

/** In the page: one click, watched for 1.5 s. */
async function visit(name, selector) {
  const reads = () => performance.getEntriesByType('resource');
  performance.clearResourceTimings();
  let blocked = 0;
  const tasks = new PerformanceObserver((l) => { for (const e of l.getEntries()) blocked += e.duration; });
  tasks.observe({ type: 'longtask' });
  const start = performance.now();
  document.querySelector(`nav button[aria-label="${name}"]`).click();
  let shown = 0, gap = 0, last = start;
  while (performance.now() - start < 1500 || !shown) {
    await new Promise(requestAnimationFrame);
    const at = performance.now();
    gap = Math.max(gap, at - last);
    last = at;
    if (!shown && document.querySelector(selector)?.getClientRects().length) { await new Promise(requestAnimationFrame); shown = performance.now() - start; }
    if (at - start > 20_000) throw new Error(`${name} never showed ${selector}`);
  }
  tasks.disconnect();
  const count = (channel) => reads().filter((r) => decodeURIComponent(r.name).endsWith(`/api/${channel}`)).length;
  const channels = {};
  for (const r of reads()) { const c = decodeURIComponent(r.name).split('/api/')[1]; if (c) channels[c] = (channels[c] ?? 0) + 1; }
  return { shown: Math.round(shown), gap: Math.round(gap), blocked: Math.round(blocked), chats: count('session:get'), dirs: count('dir:list'), channels };
}

/** Agents left for Library: past the ten seconds an earlier build kept it, then idle, then with six chats working. */
async function away(url) {
  const open = (name) => cdp.evaluate(`document.querySelector('nav button[aria-label="${name}"]').click()`);
  const mainThread = async () => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration').value;
  const busy = async (seconds) => { const a = await mainThread(); await sleep(seconds * 1000); return Math.round(((await mainThread()) - a) / seconds * 1000) / 10; };
  const memory = async () => { const m = await boardMemory(cdp, browser.proc.pid, server.pid); return { heapMB: Math.round(m.usedSize / 1e5) / 10, browserMB: Math.round((m.browserPrivate ?? 0) / 1e6), nodes: m.nodes }; };
  await cdp.send('Performance.enable');
  console.log('on Agents', JSON.stringify(await memory()));
  await open('Library');
  await sleep(14_000);
  console.log('on Library, idle', JSON.stringify({ ...(await memory()), mainThreadPct: await busy(8) }));
  for (const id of ids.slice(0, 6)) {
    void fetch(`${url}api/chat:send`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ args: [{ sessionId: id, providerId: 'mock', modelId: 'mock-1', text: `${STREAM_TRIGGER} write the report` }] }) }).catch(() => {});
  }
  await sleep(4000);
  const working = mock.state.streamsStarted - mock.state.streamsFinished;
  const mainThreadPct = await busy(8);
  console.log('on Library, chats working', JSON.stringify({ working, stillWorking: mock.state.streamsStarted - mock.state.streamsFinished, mainThreadPct, ...(await memory()) }));
  console.log('back to Agents', JSON.stringify({ shown: (await cdp.call(visit, 'Agents', 'main .msg-ai')).shown }));
}

let server, browser, cdp, mock;
try {
  await assertPortFree(PORT);
  mock = await startMockProvider({ port: MOCK_PORT, tokensPerSecond: 100, replyTokens: 7000 });
  const wall = seed();
  server = spawn(process.execPath, [join(ROOT, 'apps/local-web-ui/dist/index.js')], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32',
    env: { ...process.env, NEKKO_DATA_DIR: data, NEKKO_PORT: String(PORT), NEKKO_HOST: '127.0.0.1', NEKKO_RENDERER_DIR: RENDERER },
  });
  let serverLog = '';
  for (const out of [server.stdout, server.stderr]) out.on('data', (d) => { serverLog += d; });
  const url = `http://127.0.0.1:${PORT}/`;
  let up = false;
  for (let i = 0; i < 120 && !up && server.exitCode === null; i++) {
    up = await fetch(`${url}api/settings:get`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"args":[]}' }).then((r) => r.ok, () => false);
    if (!up) await sleep(250);
  }
  if (!up) throw new Error(`the Local Web UI did not start (is nekkod built, or NEKKOD_PATH set?):\n${serverLog.slice(-1500)}`);
  browser = await launchBrowser({ port: CDP_PORT, width: 1440, height: 1000, vsync: true });
  cdp = await connectCdp(browser.wsUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('nekko.commandWall', ${JSON.stringify(JSON.stringify(wall))}); localStorage.setItem('nekko.libraryIntroSeen', '1'); performance.setResourceTimingBufferSize(5000);` });
  await cdp.send('Page.navigate', { url });
  for (let i = 0; ; i++) {
    if (await cdp.evaluate(`!!document.querySelector('nav button[aria-label="Library"]') && !!document.querySelector('main .msg-ai')`)) break;
    if (i > 200) throw new Error('the board never showed a chat');
    await sleep(100);
  }
  await sleep(3000);
  if (SLOWDOWN > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: SLOWDOWN });
  if (AWAY) await away(url);
  const rows = { Library: [], Agents: [] };
  for (let lap = 0; lap < (AWAY ? 0 : LAPS); lap++) {
    rows.Library.push(await cdp.call(visit, 'Library', '[data-library-tile]'));
    rows.Agents.push(await cdp.call(visit, 'Agents', 'main .msg-ai'));
  }
  const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
  for (const [name, list] of Object.entries(rows)) {
    if (!list.length) continue;
    const again = list.slice(1);
    const { channels, ...first } = list[0];
    console.log(name, 'first', JSON.stringify(first));
    console.log(name, 'again (median)', JSON.stringify(Object.fromEntries(Object.keys(first).map((k) => [k, median(again.map((r) => r[k]))]))));
    if (args.includes('--calls')) console.log(name, 'calls', JSON.stringify(list.at(-1).channels));
  }
} finally {
  try { cdp?.close(); } catch { /* gone */ }
  await browser?.close();
  if (server) killTree(server);
  await mock?.close();
  await sleep(500);
  rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
