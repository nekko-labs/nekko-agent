#!/usr/bin/env node
/**
 * How smoothly the Agents wall steps aside for a side window, measured.
 *
 * Opening a window beside a chat on the wall (an immersion, #4004, #4928)
 * puts the wall in Single agent and slides the Agents and Monitors
 * panels away; closing it puts everything back. This drives that round trip in
 * headless Chromium against the Local Web UI (`npm run build:web`) and a
 * scratch data dir, and reports, per open and per close (medians):
 *
 *   frames      frames drawn in the 700 ms after the click (headless runs
 *               uncapped, about 240 a second, so this is not a 60 Hz count)
 *   long        frames that took over 25 ms
 *   worst       the longest frame, ms
 *   relayouts   frames in which the hero window's box changed size: each one
 *               lays its whole transcript out again, which is the jitter
 *   layout ms   main-thread time spent in layout over the window (CDP metrics)
 *   style ms    time spent recalculating style
 *   script ms   time spent running script
 *
 *   node scripts/perf/wall-immersion.mjs [--runs 5] [--app <dir>] [--file code|design|both] [--json <out>] [--trace 1]
 *
 * The Local Web UI needs the engine daemon: set NEKKOD_PATH to a built nekkod
 * when no packaged one is found.
 *
 * Report-only: it gates nothing. Numbers go in docs/perf-history.md.
 */
import { spawn } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMockProvider } from './lib/mock-provider.mjs';
import { seedDataDir } from './lib/seed.mjs';
import { killTree, launchBrowser } from './lib/browser.mjs';
import { connectCdp } from './lib/cdp.mjs';
import { locate } from './lib/probes.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const argv = process.argv.slice(2);
const opt = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
const RUNS = Number(opt('runs', 5));
const APP = resolve(opt('app', ROOT));
const WHICH = opt('file', 'both');
const VIEWPORT = { width: 1600, height: 1000 };
const SETTLE_MS = 700;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const posix = (p) => p.replaceAll('\\', '/');

const FILES = {
  code: posix(join(ROOT, 'apps/desktop/src/renderer/immersiveView.ts')),
  design: posix(join(ROOT, 'scripts/design-system/page.html')), // any self-contained HTML page; the designs moved to nekko-brain
};

const cleanups = [];
async function main() {
  const mock = await startMockProvider({ port: 4471, tokensPerSecond: 300, replyTokens: 200 });
  cleanups.push(() => mock.close());
  const { dir, ids } = seedDataDir({ mockPort: 4471, chats: [60, 60, 60, 60] });
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  // The first chat's newest reply links both files, as a reply naming its work does.
  const first = join(dir, 'sessions', `${ids[0]}.json`);
  const session = JSON.parse(readFileSync(first, 'utf8'));
  session.messages.push({ id: 'perf_links', role: 'assistant', createdAt: Date.now(), content: `Changed [the immersion code](${FILES.code}) and [the design](${FILES.design}).` });
  writeFileSync(first, JSON.stringify(session));

  const port = 4472;
  const server = spawn(process.execPath, [join(APP, 'apps/local-web-ui/dist/index.js')], {
    cwd: APP, env: { ...process.env, NEKKO_DATA_DIR: dir, NEKKO_PORT: String(port), NEKKO_HOST: '127.0.0.1' },
    stdio: 'ignore', windowsHide: true, detached: process.platform !== 'win32',
  });
  cleanups.push(() => killTree(server));
  const appUrl = `http://127.0.0.1:${port}/`;
  const api = (channel, ...args) => fetch(`${appUrl}api/${channel}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ args }) });
  let up = false;
  for (let i = 0; i < 120 && !up; i++) { try { up = (await api('settings:get')).ok; } catch { /* starting */ } if (!up) await sleep(250); }
  if (!up) throw new Error('Local Web UI did not start');

  // Four chats in a 2x2 Multi-agent grid, both panels open: the busiest wall an immersion has to clear.
  const pane = (id, i) => ({ id: `pane_${i}`, kind: 'chat', refId: id });
  const row = (a, b, n) => ({ id: `split_${n}`, dir: 'row', children: [a, b], sizes: [0.5, 0.5] });
  const wall = {
    layout: { mode: 'grid', cols: 2, rows: 2 }, dock: { side: 'right', show: true, simpleShow: true, panels: {}, minimized: {} },
    root: { id: 'split_0', dir: 'col', children: [row(pane(ids[0], 0), pane(ids[1], 1), 1), row(pane(ids[2], 2), pane(ids[3], 3), 2)], sizes: [0.5, 0.5] },
    agentPanel: { show: true }, autoAdd: false, filter: 'all', insights: { panels: {} }, watermark: Date.now(), zones: false, activeZone: null, zonesIntro: true,
  };
  if (!(await api('settings:update', { commandWall: wall })).ok) throw new Error('could not save the wall');

  const browser = await launchBrowser({ port: 9471, ...VIEWPORT, vsync: true, gpu: true });
  cleanups.push(() => browser.close());
  const cdp = await connectCdp(browser.wsUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Performance.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { ...VIEWPORT, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('nekko.commandWall', ${JSON.stringify(JSON.stringify(wall))}); } catch {}` });
  await cdp.send('Page.navigate', { url: appUrl });
  const waitFor = async (expr, what, ms = 30000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await cdp.evaluate(expr)) return; await sleep(100); }
    throw new Error(`timed out waiting for ${what}`);
  };
  const click = async (selector, text, what) => {
    let at = null;
    for (let i = 0; i < 100 && !at; i++) { at = await cdp.call(locate, selector, text); if (!at) await sleep(100); }
    if (!at) throw new Error(`could not find ${what}`);
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await cdp.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
    }
  };
  await waitFor(`!!document.querySelector('nav button[aria-label="Agents"]')`, 'the app shell');
  await click('nav button[aria-label="Agents"]', null, 'the Agents nav');
  await waitFor(`document.querySelectorAll('.command-wall-window').length >= 4 && document.querySelector('[data-wall-layout]')?.dataset.wallLayout === 'grid'`, 'the 2x2 wall');
  await sleep(1500);
  if (opt('trace', null)) await cdp.evaluate('window.__wallTrace = true');

  // Every frame: how long it took, and whether the hero window's box changed size.
  const recorder = () => {
    const hero = [...document.querySelectorAll('.command-wall-window')].find((w) => w.querySelector('[title^="Open "][title$="immersiveView.ts"]'));
    const out = { frames: [], relayouts: 0 };
    let last = performance.now();
    let size = hero ? `${hero.offsetWidth}x${hero.offsetHeight}` : '';
    let stop = false;
    const tick = (t) => {
      out.frames.push(t - last);
      last = t;
      const now = hero ? `${hero.offsetWidth}x${hero.offsetHeight}` : '';
      if (now !== size) { out.relayouts++; size = now; }
      // --trace: per frame, the hero's size, whether a takeover is on, and each panel's state, width and running transitions.
      if (window.__wallTrace) {
        const panel = (el) => (el ? `${el.dataset.panelOpen}:${el.offsetWidth}:${el.getAnimations().map((a) => a.transitionProperty || a.animationName).join(',') || '-'}` : 'none');
        const takeover = document.querySelector('.wall-workspace')?.hasAttribute('data-takeover') ? 'takeover' : '-';
        (out.trace ??= []).push([Math.round(t), now, takeover, panel(document.querySelector('.wall-agents-presence')), panel(document.querySelector('.monitors-dock')), document.querySelector('[data-wall-layout]')?.dataset.wallLayout].join(' '));
      }
      if (!stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame((t) => { last = t; requestAnimationFrame(tick); });
    window.__wallRec = { out, end: () => { stop = true; return out; } };
    return true;
  };
  const metric = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const measure = async (act) => {
    await cdp.call(recorder);
    await sleep(50);
    const before = await metric();
    await act();
    await sleep(SETTLE_MS);
    const after = await metric();
    const rec = await cdp.evaluate('window.__wallRec.end()');
    if (opt('trace', null) && rec.trace) console.log(rec.trace.slice(0, 40).join('\n'));
    const frames = rec.frames.slice(1);
    return {
      frames: frames.length,
      long: frames.filter((f) => f > 25).length,
      worst: Math.max(...frames),
      relayouts: rec.relayouts,
      layoutMs: (after.LayoutDuration - before.LayoutDuration) * 1000,
      styleMs: (after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000,
      scriptMs: (after.ScriptDuration - before.ScriptDuration) * 1000,
    };
  };

  const results = {};
  for (const kind of WHICH === 'both' ? ['design', 'code'] : [WHICH]) {
    const file = FILES[kind];
    results[kind] = { open: [], close: [], layoutAfterOpen: [], layoutAfterClose: [] };
    for (let i = 0; i < RUNS; i++) {
      results[kind].open.push(await measure(() => click('button', `Open ${file}`, `the ${kind} link`)));
      results[kind].layoutAfterOpen.push(await cdp.evaluate(`document.querySelector('[data-wall-layout]')?.dataset.wallLayout`));
      // A side window folded into a narrow grid window never shows: only a notice does (the bug this measures against).
      const shown = await cdp.evaluate(`!![...document.querySelectorAll('.command-wall-companion-close')].find((b) => b.checkVisibility())`);
      if (!shown) {
        const notice = await cdp.evaluate(`document.querySelector('.command-wall-notice')?.textContent ?? ''`);
        console.log(`${kind}: the side window did not show after opening${notice ? `; the wall said "${notice}"` : ''}`);
        delete results[kind];
        break;
      }
      results[kind].close.push(await measure(() => click('.command-wall-companion-close', null, 'the close button')));
      await sleep(300);
      results[kind].layoutAfterClose.push(await cdp.evaluate(`document.querySelector('[data-wall-layout]')?.dataset.wallLayout`));
    }
  }

  const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
  const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  const keys = ['frames', 'long', 'worst', 'relayouts', 'layoutMs', 'styleMs', 'scriptMs'];
  console.log(`\nWall immersion, ${RUNS} runs each, median (app: ${APP})`);
  console.log(['file', 'phase', ...keys, 'layout after'].join('\t'));
  for (const [kind, r] of Object.entries(results)) {
    for (const phase of ['open', 'close']) {
      const after = phase === 'open' ? r.layoutAfterOpen : r.layoutAfterClose;
      console.log([kind, phase, ...keys.map((k) => fmt(median(r[phase].map((x) => x[k])))), [...new Set(after)].join('/')].join('\t'));
    }
  }
  if (opt('json', null)) writeFileSync(opt('json'), JSON.stringify(results, null, 2));
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => {
  for (const c of cleanups.reverse()) { try { await c(); } catch { /* best effort */ } }
});
