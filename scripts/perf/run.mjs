#!/usr/bin/env node
/**
 * The speed contract, measured.
 *
 * Drives the Local Web UI (built with `npm run build:web`) in headless Chromium
 * over the DevTools protocol, against a scripted model and a scratch data dir
 * seeded with a 1,000-message chat and a dozen others, and checks the p95 of
 * each interaction against the budgets in spec/platform/speed-responsiveness-the-speed-contract.md.
 * By default a run is judged against the CI regression gate (twice the SPEC
 * target, see budgets.mjs); --strict judges against the targets themselves.
 *
 *   node scripts/perf/run.mjs [--out perf-results] [--quick] [--report-only]
 *
 * --quick        fewer samples, for iterating locally
 * --strict       judge against the SPEC targets (real hardware at 120 Hz), not the CI gate
 * --no-gpu       run the browsers without GPU emulation (for runners with no GPU)
 * --attempts <n> measure again (up to n runs) when a budget is missed, judging each
 *                budget on its best attempt; every attempt's p95 is reported, and
 *                its samples are kept in perf-report.json (`attemptSamples`)
 * --warmup       run the latency and frame phases once, unmeasured, before the
 *                first attempt (a fresh runner's first browser is the slowest)
 * --report-only  write the report but exit 0 even when a budget is missed
 * --invalidation include streaming style/layout invalidation events (diagnostic overhead)
 * --dump-trace   also write the streaming trace (large) to the output directory
 * --only board-input  measure Agents and Monitors wheel response and prompt paint during a reply
 * --only busy-panel   type into a chat while other chats keep finishing turns, with 300 chats in the Agents panel
 *                (--panel-chats <n>, --grid for six live windows, --cpu-slowdown <n> for a loaded machine)
 * --only <part>  run just 'latency' (keypress, switching), 'frames' (streaming),
 *                'memory' (GPU tile memory and leaks, see measureMemory), or one of the
 *                report-only probes: 'long-stream', 'concurrent', 'startup', 'idle',
 *                'scroll' ('extras' runs all five). They are measured and printed, never gating.
 * --board-memory with --page-visits, log post-GC heap and Windows process bytes
 * --page-visits  after each startup sample, time six Settings/Models/Agents laps
 * --large-draft  seed an unrelated 2M-character draft in the latency fixture
 * --profile      write a CPU profile and a main-thread trace of each measured phase
 *                and print where the time went
 * --timeline     only the main-thread traces of --profile (no CPU profiler overhead)
 * --no-frame-pump measure latency without FRAME_PUMP (to show the 60 Hz idle wake it removes)
 * --debug        forward the page's console to this one
 * --app <dir>    measure the Local Web UI built in another checkout (before/after)
 * --extra-css <f> add a stylesheet on top of the app (try a change, or prove a gate fails)
 * PERF_BROWSER   path to a Chromium binary, when auto-detection picks wrong
 *
 * Latency budgets (keypress, switching) run in a browser with the frame-rate
 * limiter off, so a sample is the app's work rather than the wait for a
 * virtual 60 Hz vsync. While a sample is in flight that browser also runs a
 * 1 px compositor animation (FRAME_PUMP in lib/probes.mjs): without it, a
 * frame that draws nothing holds the next one to a 60 Hz tick, and the figures
 * depended on whether some decoration happened to be animating. The report
 * prints the resulting frame wake; --no-frame-pump turns the pump off. Frame work while streaming runs in a second, ordinary
 * vsync-paced browser: with the limiter off, CSS animations alone would fill
 * every idle moment with frames and the per-frame figure would stop meaning
 * anything.
 *
 * Writes perf-report.json and perf-report.md to the output directory and exits
 * 1 when any budget is exceeded (2 when the run itself failed).
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { boardMemory } from './lib/board-memory.mjs';
import { connectCdp } from './lib/cdp.mjs';
import { reportProvenance } from './lib/provenance.mjs';
import { killTree, launchBrowser } from './lib/browser.mjs';
import { startMockProvider, STREAM_TRIGGER, LONG_TRIGGER, LONG_REPLY_CHARS } from './lib/mock-provider.mjs';
import { seedDataDir, chatTitle, lastMarker } from './lib/seed.mjs';
import { FRAME_PUMP, INSTALL, frameWake, locate, locateClear } from './lib/probes.mjs';
import { summarize } from './lib/stats.mjs';
import { frameWorkFromTrace } from './lib/trace.mjs';
import { BUDGETS, MEMORY_BUDGETS, REPORT_ONLY_PROBES } from './budgets.mjs';
import { cpuDelta, cpuOfProcesses } from './lib/cpu.mjs';
import { markLoaded, rendererBuildSizes } from './lib/chunks.mjs';
import { startProfile, startTimeline, stopProfile } from './lib/profile.mjs';
import { selectWallView } from '../../apps/desktop/scripts/wall-view-navigation.cjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const QUICK = flag('quick');
const OUT = resolve(opt('out', join(ROOT, 'perf-results')));
// The checkout whose Local Web UI is measured: this one, or another (a base
// branch built alongside, for before/after numbers).
const APP_ROOT = resolve(opt('app', ROOT));
const CFG = {
  // Chat 0 is the 1,000-message chat the composer and streaming budgets use;
  // the rest are switch targets, more of them than the warm set can hold.
  chats: opt('only', null) === 'busy-panel' ? [400, ...Array(Number(opt('panel-chats', 300)) - 1).fill(6)] : [1000, ...Array(12).fill(400)],
  tokensPerSecond: 300,
  replyTokens: 7000,
  keySamples: QUICK ? 40 : 150,
  keyGapMs: 45,
  termSamples: QUICK ? 30 : 100,
  largeDraft: flag('large-draft'),
  pageVisits: flag('page-visits'),
  warmSwitches: QUICK ? 10 : 40,
  coldCycles: QUICK ? 1 : 3,
  traceSeconds: QUICK ? 3 : 6,
  viewport: { width: 1440, height: 1000 },
  // The memory phase: wall windows working at once (a Grid shows six), at a
  // HiDPI scale; and laps of switches across chats for the leak check.
  memory: { working: 6, scale: 2, laps: QUICK ? 3 : 5, lapChats: 6 },
  // The scroll probe: wheel notches up the big chat at 125% scaling.
  scroll: { scale: 1.25, notches: QUICK ? 40 : 80, notchPx: 100, gapMs: 30 },
  mockPort: Number(opt('mock-port', 4391)),
  appPort: Number(opt('app-port', 4392)),
  cdpPort: Number(opt('cdp-port', 9391)),
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[perf]', ...a);

const cleanups = [];
const cleanup = async () => {
  while (cleanups.length) {
    try { await cleanups.pop()(); } catch { /* best effort */ }
  }
};
process.on('SIGINT', async () => { await cleanup(); process.exit(130); });

/**
 * The chats the Command Center's board shows, set once the data dir is
 * seeded: the ones measureMemory sets working, so its GPU figures see every
 * one of them on screen.
 */
let WALL_IDS = [];
/**
 * The board as `commandWall.ts` saves it: already in zones (rows of three, one
 * chat each), the zones intro already seen, no panels, auto-add off. A board
 * from before zones is converted on load to two zones with everything else
 * minimized, behind the intro's looping demos; and the saved board in
 * settings (`commandWall`) wins over the browser's copy, so a run's first
 * browser saw that conversion and the ones after it saw what the first one
 * saved. Every browser gets this same board in both places (openApp).
 */
const wallState = (ids) => {
  let seq = 0;
  const panes = ids.map((refId, i) => ({ id: `pane_${(++seq).toString(36)}`, kind: 'chat', refId, zone: `Zone ${i + 1}`, tint: i }));
  const rows = [];
  for (let i = 0; i < panes.length; i += 3) {
    const slice = panes.slice(i, i + 3);
    rows.push(slice.length === 1 ? slice[0] : { id: `split_${(++seq).toString(36)}`, dir: 'row', children: slice, sizes: slice.map(() => 1 / slice.length) });
  }
  const root = rows.length === 0 ? null : rows.length === 1 ? rows[0] : { id: `split_${(++seq).toString(36)}`, dir: 'col', children: rows, sizes: rows.map(() => 1 / rows.length) };
  return { layout: { mode: 'grid', cols: 3, rows: 2 }, dock: { side: 'right', show: false, panels: {}, minimized: {} }, root, autoAdd: false, filter: 'all', insights: { panels: {} }, watermark: Date.now(), zones: true, activeZone: panes[0]?.id ?? null, zonesIntro: true };
};

/** One browser on the app, with the handful of gestures the scenarios need. */
async function openApp({ appUrl, cdpPort, vsync, boardInput = false, pump = false, gpu = flag('no-gpu') ? false : true }) {
  const browser = await launchBrowser({ port: cdpPort, ...CFG.viewport, vsync, gpu });
  const cdp = await connectCdp(browser.wsUrl);
  const close = async () => { try { cdp.close(); } catch { /* gone */ } await browser.close(); };
  cleanups.push(close);

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  if (flag('debug')) {
    cdp.on('Runtime.consoleAPICalled', (p) => console.log('[page]', p.args.map((a) => a.value ?? a.description ?? JSON.stringify(a.preview?.properties?.map((x) => `${x.name}=${x.value}`))).join(' ')));
  }
  await cdp.send('Emulation.setDeviceMetricsOverride', { ...CFG.viewport, deviceScaleFactor: 1, mobile: false });
  const wall = wallState(WALL_IDS);
  if (boardInput) {
    wall.dock.show = true;
    wall.dock.monitors = { running: true, utilization: true, budget: true, hardware: true, git: true };
    wall.agentPanel = { show: true };
    await cdp.send('Emulation.setDeviceMetricsOverride', { ...CFG.viewport, height: 450, deviceScaleFactor: 1, mobile: false });
  }
  const saved = await fetch(new URL('api/settings:update', appUrl), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ args: [{ commandWall: wall }] }) });
  if (!saved.ok) throw new Error(`could not save the board to settings: ${saved.status}`);
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('nekko.commandWall', ${JSON.stringify(JSON.stringify(wall))}); } catch {}` });
  await cdp.send('Page.navigate', { url: appUrl });

  const waitFor = async (expr, what, timeoutMs = 30000) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (await cdp.evaluate(expr)) return;
      await sleep(100);
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  const clickAt = async ({ x, y }) => {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  };
  /** Where a visible element is, polling for up to `tries` × 100 ms; null when it never shows. */
  const find = async (selector, text, tries = 100) => {
    let at = null;
    for (let i = 0; i < tries && !at; i++) {
      at = await cdp.call(locate, selector, text ?? null);
      if (!at) await sleep(100);
    }
    return at;
  };
  /**
   * Clicks an element once it is still under the pointer. Not for the app rail,
   * which moves its buttons when the pointer reaches it: see pressNav.
   */
  const clickEl = async (selector, text, what) => {
    let at = await find(selector, text);
    for (let still = 0, i = 0; at && still < 3 && i < 100; i++) {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
      await sleep(50);
      const now = await cdp.call(locate, selector, text ?? null);
      still = now && now.x === at.x && now.y === at.y ? still + 1 : 0;
      at = now;
    }
    if (!at) throw new Error(`could not find ${what ?? `${selector} "${text}"`}`);
    await clickAt(at);
  };
  /** Press a button of the app rail without the pointer: the rail opens under one and moves the button away. Setup only, never timed. */
  const pressNav = async (label) => {
    const button = `document.querySelector('nav button[aria-label="${label}"]')`;
    await waitFor(`!!${button}`, `the ${label} nav`);
    await cdp.evaluate(`${button}.click()`);
  };

  /**
   * Put the sidebar in the state where every chat's card can be seen: every
   * project group expanded. A stray click on a group header during a run
   * otherwise hides cards for the rest of it.
   */
  const showAllCards = () => cdp.evaluate(`(() => {
    for (const h of document.querySelectorAll('button[aria-expanded="false"][data-sidebar-group]')) h.click();
    return true;
  })()`);
  /** What the sidebar is showing, for the error when a card cannot be found. */
  const sidebarState = () => cdp.evaluate(`(() => ({
    groups: [...document.querySelectorAll('button[data-sidebar-group]')].map((h) => h.textContent.trim() + ':' + h.getAttribute('aria-expanded')),
    cards: [...document.querySelectorAll('div[role="button"]')].map((c) => c.getAttribute('title')).filter(Boolean),
    archived: [...document.querySelectorAll('[data-archived-row]')].length,
  }))()`);

  await waitFor(`!!document.querySelector('nav button[aria-label="Agents"]')`, 'the app shell');
  await cdp.evaluate(INSTALL);
  if (CFG.largeDraft && !vsync) await cdp.call(() => {
    localStorage.setItem('nekko.composerDrafts', JSON.stringify({
      other: { text: 'draft', images: ['data:image/png;base64,' + 'A'.repeat(2_000_000)], savedAt: Date.now() },
    }));
  });
  // Latency browsers keep their frames flowing (see FRAME_PUMP), unless
  // --no-frame-pump asks for the old behaviour (to show what it changes).
  const pumping = pump && !flag('no-frame-pump');
  if (pumping) await cdp.evaluate(FRAME_PUMP);
  /**
   * Frames flowing for the measurement about to start (on), or not (off).
   * Turned on 25 ms ahead of the input: a hold still running then (at most
   * one 16.7 ms interval) has lapsed by the time the input arrives.
   */
  const framePump = async (on) => {
    if (!pumping) return;
    await cdp.evaluate(`window.__perfPump(${on})`);
    if (on) await sleep(25);
  };
  // --extra-css: measure the app with a stylesheet on top, e.g. a candidate
  // change or a known regression the gates should catch.
  if (opt('extra-css')) await cdp.call((css) => document.head.appendChild(Object.assign(document.createElement('style'), { textContent: css })) && true, readFileSync(opt('extra-css'), 'utf8'));

  /** Open a seeded chat from the Command Center (setup, not measured). */
  /** `marker` is what the newest reply must contain; '' accepts any (a chat that has grown since seeding). */
  const openChat = async (i, marker = lastMarker(i)) => {
    await pressNav('Agents');
    const title = chatTitle(i);
    // Setup selects the exact grouped card on Agents; Chat no longer owns this list.
    await waitFor("!!document.querySelector('button[data-sidebar-group]')", 'the Agents sidebar');
    // The groups draw before the session list reaches them, and a click on no card does nothing.
    await waitFor(`[...document.querySelectorAll('div[role="button"]')].some((card) => card.getAttribute('title')?.includes(${JSON.stringify(title)}))`, `the card for ${title}`);
    // Setup, not a measured switch: use the shipped View menu and fail closed
    // unless both its radio and the wall confirm the full-size Single agent view.
    await selectWallView(source => cdp.evaluate(source), 'focus', () => sleep(100));
    log('setup wall view: focus (View radio, layout and menu dismissal verified)');
    await showAllCards();
    await cdp.call((title) => [...document.querySelectorAll('div[role="button"]')].find(card => card.getAttribute('title')?.includes(title))?.click(), title);
    // Setup is not a measured sidebar switch. Let the virtual transcript settle
    // at its newest screenful; measured switchChat below receives no such help.
    await waitFor("!!document.querySelector('.msg-ai')", 'loaded setup transcript');
    for (let attempt = 0; attempt < 10; attempt++) {
      const settled = await cdp.call((t, m) => {
        const p = window.__perf.panel(t);
        const newest = [...(p?.querySelectorAll('.msg-ai') ?? [])].pop();
        const scroller = newest?.closest('.overflow-y-auto');
        if (!scroller) return false;
        const atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 2;
        if (atBottom && (!m || newest.textContent.includes(m))) return true;
        scroller.scrollTop = scroller.scrollHeight;
        return false;
      }, title, marker);
      if (settled) break;
      await sleep(100);
    }
    const ok = await cdp.call((t, m) => window.__perf.waitForChat(t, m, 30000), title, marker);
    if (!ok) {
      const seen = await cdp.call((t, m) => {
        const p = window.__perf.panel(t);
        const ai = p ? [...p.querySelectorAll('.msg-ai')] : [];
        const last = ai.pop();
        const s = last?.closest('.overflow-y-auto') ?? p?.querySelector('.overflow-y-auto');
        const rect = (el) => { const r = el?.getBoundingClientRect(); return r ? { top: r.top, bottom: r.bottom, width: r.width, height: r.height } : null; };
        return { panel: !!p, visible: p?.checkVisibility(), rows: p?.querySelectorAll('[data-vt-key]').length,
          last: last?.textContent.slice(0, 80), textLength: last?.textContent.length, markerPresent: last?.textContent.includes(m),
          panelRect: rect(p), replyRect: rect(last), scrollerRect: rect(s),
          scrollHeight: s?.scrollHeight, scrollTop: s?.scrollTop, clientHeight: s?.clientHeight,
          gap: s ? s.scrollHeight - s.scrollTop - s.clientHeight : null };
      }, title, marker);
      throw new Error(`${title} never showed its newest message: ${JSON.stringify(seen)}`);
    }
  };

  /** Click a chat's sidebar card and report when its frame and newest reply painted. */
  const switchTo = async (i) => {
    await cdp.call((t, m) => window.__perf.armSwitch(t, m), chatTitle(i), lastMarker(i));
    const title = chatTitle(i);
    // Setup navigation leaves the pointer over the expanding app rail, which
    // can cover the Agents sidebar. Move off it before locating a measured card.
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: CFG.viewport.width - 20, y: 20 });
    await sleep(350);
    let at = await find('div[role="button"]', title, 30);
    if (!at) {
      // The card is there but hidden in a collapsed group. Active chats without
      // an open window are cards too, so there is no second list to fall back to.
      await showAllCards();
      at = await find('div[role="button"]', title, 20);
    }
    if (!at) throw new Error(`could not find the sidebar card for ${title}: ${JSON.stringify(await sidebarState())}`);
    // Scroll/reflow may move the sidebar row after locate scrolls it. Resolve
    // its final hit point before dispatching the measured input event.
    await cdp.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    at = await locateClear(cdp, 'div[role="button"]', title);
    if (!at) throw new Error('sidebar card disappeared before measured switch: ' + title);
    await framePump(true);
    await clickAt(at);
    let res = null;
    for (let k = 0; k < 800 && !res; k++) {
      res = await cdp.evaluate('window.__perf.switchResult');
      if (!res) await sleep(25);
    }
    await framePump(false);
    if (!res || res.timeout) {
      const seen = await cdp.call((marker) => [...document.querySelectorAll('.panel')].map((p) => ({
        title: p.firstElementChild?.querySelector('span.truncate')?.textContent,
        visible: p.checkVisibility(),
        composer: !!p.querySelector('textarea, .composer [contenteditable]')?.checkVisibility(),
        newest: p.textContent.includes(marker),
      })), lastMarker(i));
      throw new Error(`switch to ${chatTitle(i)} did not paint (${JSON.stringify(res)}): ${JSON.stringify(seen)}`);
    }
    // Let the arrival settle (fetches, effects) before the next measurement.
    await sleep(350);
    return res;
  };

  /** Send the long-reply prompt from the focused chat's composer. */
  const startStream = async (mock, trigger = STREAM_TRIGGER) => {
    const before = mock.state.streamsStarted;
    // A chat opened a moment ago is still laying out (its transcript settles
    // at the newest screenful and the composer moves down with it), so the
    // composer is clicked only where it has stopped moving, and the prompt is
    // sent only once it is in the composer. A click on where the composer
    // was lands on whatever replaced it, and the text went nowhere (the
    // "never started streaming" failure of `--only frames`).
    const SEL = 'textarea, .composer [contenteditable]';
    const prompt = `${trigger} write the long report`;
    let typed = false;
    for (let attempt = 0; attempt < 5 && !typed; attempt++) {
      let at = null;
      for (let k = 0, prev = null; k < 50; k++) {
        await cdp.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        at = await cdp.call(locate, SEL, null);
        if (at && prev && at.x === prev.x && at.y === prev.y) break;
        prev = at;
        await sleep(100);
      }
      if (!at) throw new Error('could not find the composer');
      await clickAt(at);
      const focused = await cdp.call((sel) => !!document.activeElement?.matches(sel), SEL);
      if (!focused) continue;
      await cdp.send('Input.insertText', { text: prompt });
      typed = await cdp.call((sel, text) => { const el = document.activeElement; return !!el?.matches(sel) && (el.value ?? el.textContent).includes(text); }, SEL, prompt);
    }
    if (!typed) throw new Error('could not type the prompt into the composer');
    await sleep(200);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    const t = Date.now();
    while (mock.state.streamsStarted === before && Date.now() - t < 20000) await sleep(50);
    if (mock.state.streamsStarted === before) {
      writeFileSync(join(OUT, 'stream-not-started.png'), Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
      const composer = await cdp.call((sel) => [...document.querySelectorAll(sel)].map((c) => ({ visible: c.checkVisibility(), text: (c.value ?? c.textContent).slice(0, 80) })), SEL);
      throw new Error(`the reply never started streaming (composer: ${JSON.stringify(composer)}; screenshot in stream-not-started.png)`);
    }
    // Past the first paint of the live bubble, into the steady state.
    await sleep(1500);
    // The measurement means nothing unless tokens are actually landing on screen.
    const shown = () => cdp.evaluate(`(() => {
      const panel = [...document.querySelectorAll('.panel')].find((p) => p.querySelector('textarea, .composer [contenteditable]')?.checkVisibility());
      const all = panel ? panel.querySelectorAll('.msg-ai') : [];
      return all.length ? all[all.length - 1].textContent.length : 0;
    })()`);
    const a = await shown();
    await sleep(400);
    const b = await shown();
    if (!(b > a)) {
      writeFileSync(join(OUT, 'stream-growth-failure.json'), JSON.stringify(await cdp.evaluate(`(() => ({ panels: [...document.querySelectorAll('.panel')].map(p => ({ visible: p.checkVisibility(), composer: !!p.querySelector('textarea, .composer [contenteditable]')?.checkVisibility(), replies: [...p.querySelectorAll('.msg-ai')].map(e => ({ length: e.textContent.length, tail: e.textContent.slice(-100), visible: e.checkVisibility() })), scrollers: [...p.querySelectorAll('.overflow-y-auto')].map(e => ({ top: e.scrollTop, height: e.scrollHeight, client: e.clientHeight })) })) }))()`), null, 2));
      throw new Error(`the reply is not streaming onto the screen (${a} -> ${b} chars)`);
    }
  };

  return { cdp, browser, close, waitFor, clickEl, pressNav, openChat, switchTo, startStream, framePump };
}

/**
 * Keypress and switching latency, in a browser with the frame-rate limiter
 * off. The chats are opened as workspaces first, oldest first, so the big
 * chat ends up active.
 */
async function measureLatency({ appUrl, mock, api, bigChat }) {
  const app = await openApp({ appUrl, cdpPort: CFG.cdpPort, vsync: false, pump: true });
  log(`browser ${app.browser.version || app.browser.bin}`);

  log('opening workspaces');
  // A chat off the board takes the active zone's place. Start in the last zone,
  // so chats 6 and up replace that one and chats 0 and 1 stay on the board,
  // parked: a warm switch flips between them instead of remounting a chat.
  await app.openChat(CFG.memory.working - 1);
  for (let i = CFG.chats.length - 1; i >= 0; i--) await app.openChat(i);
  await sleep(1000);
  // How long a frame asked for right after an empty one takes to start: a few
  // tenths of a ms when the latency figures measure the app, ~15 when they
  // would measure a 60 Hz idle wake instead (see FRAME_PUMP).
  await app.framePump(true);
  const wake = summarize(await app.cdp.call(frameWake, 30));
  await app.framePump(false);
  log(`frame wake p50 ${wake.p50} ms, p95 ${wake.p95} ms${flag('no-frame-pump') ? ' (--no-frame-pump)' : ''}`);

  // Warm: back and forth between two chats seen a moment ago.
  log('warm switches');
  await app.switchTo(1);
  await app.switchTo(0);
  const warm = [];
  const warmTimeline = flag('profile') || flag('timeline') ? await startTimeline(app.cdp) : null;
  if (flag('profile')) await startProfile(app.cdp);
  // Switches slower than this keep the long animation frames that overlapped
  // them, so the report says where an outlier's time went.
  const slow = [];
  const noteSlow = (kind, r, ms) => { if (ms >= 50) slow.push({ kind, ms: Math.round(ms), loaf: r.loaf, dispatch: r.dispatch, frames: r.frames }); };
  for (let k = 0; k < CFG.warmSwitches; k++) {
    const r = await app.switchTo(k % 2 === 0 ? 1 : 0);
    warm.push(r.history);
    noteSlow('warm', r, r.history);
  }
  if (flag('profile')) await stopProfile(app.cdp, OUT, 'warm-switch');
  if (warmTimeline) await warmTimeline(OUT, 'warm-switch');

  // Cold: cycle through more chats than the warm set holds, so every target
  // was last seen longer ago than anything kept warm. One unmeasured cycle
  // first flushes whatever setup left warm.
  log('cold switches');
  const ring = CFG.chats.map((_, i) => i).filter((i) => i >= 2);
  for (const i of ring) await app.switchTo(i);
  const coldFrame = [];
  const coldHistory = [];
  const coldTimeline = flag('profile') || flag('timeline') ? await startTimeline(app.cdp) : null;
  if (flag('profile')) await startProfile(app.cdp);
  for (let c = 0; c < CFG.coldCycles; c++) {
    for (const i of ring) {
      const r = await app.switchTo(i);
      coldFrame.push(r.frame);
      coldHistory.push(r.history);
      noteSlow('cold', r, r.history);
    }
  }
  if (flag('profile')) await stopProfile(app.cdp, OUT, 'cold-switch');
  if (coldTimeline) await coldTimeline(OUT, 'cold-switch');

  // Composer: type into the 1,000-message chat while its reply streams.
  log(`typing ${CFG.keySamples} keys while a reply streams`);
  await app.switchTo(0);
  await app.startStream(mock);
  await app.cdp.evaluate('window.__perf.keys.length = 0; window.__perf.recordEvents = true;');
  const typingTimeline = flag('profile') || flag('timeline') ? await startTimeline(app.cdp) : null;
  if (flag('profile')) await startProfile(app.cdp);
  // Keys arrive every 45 ms, so the pump stays on for the whole run of them.
  await app.framePump(true);
  await typePrompt(app);
  await app.framePump(false);
  if (flag('profile')) await stopProfile(app.cdp, OUT, 'typing');
  if (typingTimeline) await typingTimeline(OUT, 'typing');
  await sleep(300);
  const { keys, eventTiming } = await app.cdp.evaluate('({ keys: window.__perf.keys, eventTiming: window.__perf.eventTiming })');
  const typedWhileStreaming = mock.state.streamsFinished === 0;
  await api('chat:abort', bigChat);

  // Terminal: open one beside the chat (Ctrl+J, the app's own shortcut) and
  // type into it. Behind nekkod the terminal is the daemon's pty, its output on
  // the pane's own /api/term socket; on the in-process host it is the TS pty,
  // its output riding the event bus. The probe times the echo off the event
  // bus either way (nekkod publishes terminal output there too).
  log(`typing ${CFG.termSamples} keys into a terminal`);
  const term = await measureTerminal(app);
  await app.close();
  await sleep(1000);
  return { browser: app.browser.version, wake, warm, coldFrame, coldHistory, slow, keys, eventTiming, typedWhileStreaming, term };
}

/** Keypress to the frame that draws its echo, in a terminal pane. */
async function measureTerminal(app) {
  const ctrl = { modifiers: process.platform === 'darwin' ? 4 : 2 };
  await app.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'j', code: 'KeyJ', windowsVirtualKeyCode: 74, ...ctrl });
  await app.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'j', code: 'KeyJ', windowsVirtualKeyCode: 74, ...ctrl });
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) {
    ready = await app.cdp.evaluate(`!!document.querySelector('.xterm-helper-textarea')`);
    if (!ready) await sleep(100);
  }
  if (!ready) return { skipped: 'no terminal pane opened (does this machine have a shell the host can start?)' };
  // Let the shell print its prompt and settle before timing anything.
  await sleep(2500);
  await app.cdp.evaluate(`document.querySelector('.xterm-helper-textarea').focus(); window.__perf.term.length = 0; window.__perf.termEcho.length = 0; 1`);
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  await app.framePump(true);
  for (let k = 0; k < CFG.termSamples; k++) {
    const ch = letters[k % letters.length];
    await app.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, code: `Key${ch.toUpperCase()}`, text: ch, unmodifiedText: ch, windowsVirtualKeyCode: ch.toUpperCase().charCodeAt(0) });
    await app.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, code: `Key${ch.toUpperCase()}`, windowsVirtualKeyCode: ch.toUpperCase().charCodeAt(0) });
    await sleep(CFG.keyGapMs + 15);
    // Keep the line short so the shell never wraps: Ctrl+C drops it in bash,
    // zsh and PowerShell alike, then the new prompt is left to settle.
    if (k % 20 === 19) {
      await app.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, ...ctrl });
      await app.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, ...ctrl });
      await sleep(500);
    }
  }
  await sleep(400);
  await app.framePump(false);
  return { samples: await app.cdp.evaluate('window.__perf.term.slice()'), echo: await app.cdp.evaluate('window.__perf.termEcho.slice()') };
}

/** Main-thread work per frame while the big chat streams, in a vsync-paced browser. */
async function measureFrames({ appUrl, mock, api, bigChat }) {
  log(`tracing ${CFG.traceSeconds}s of streaming in a vsync-paced browser`);
  const paced = await openApp({ appUrl, cdpPort: CFG.cdpPort + 1, vsync: true });
  // The latency phase left a reply of its own at the end of this chat.
  await paced.openChat(0, '');
  await paced.startStream(mock);
  if (flag('scheduling')) {
    const categories = await paced.cdp.send('Tracing.getCategories');
    const targets = await paced.cdp.call(() => {
      const inspect = (selector) => [...document.querySelectorAll(selector)].map(el => {
        const s = getComputedStyle(el), r = el.getBoundingClientRect();
        return { tag: el.tagName, animation: s.animationName, transition: s.transitionProperty, duration: s.transitionDuration, visible: r.width > 0 && r.height > 0 };
      });
      return { context: inspect('.context-bar > [aria-hidden]'), rocket: inspect('.status-rocket, .status-rocket svg, .status-rocket .rocket-flame, .status-rocket .rocket-streak') };
    });
    writeFileSync(join(OUT, 'diagnostic-targets.json'), JSON.stringify({ categories, targets }, null, 2));
  }
  const traceEvents = [];
  const offData = paced.cdp.on('Tracing.dataCollected', (p) => { for (const e of p.value) traceEvents.push(e); });
  const traced = new Promise((r) => { const off = paced.cdp.on('Tracing.tracingComplete', () => { off(); r(); }); });
  await paced.cdp.send('Tracing.start', {
    transferMode: 'ReportEvents',
    traceConfig: {
      recordMode: 'recordContinuously',
      includedCategories: ['toplevel', 'devtools.timeline', 'disabled-by-default-devtools.timeline.frame', '__metadata', ...(flag('scheduling') ? ['cc', 'viz', 'gpu', 'benchmark', 'disabled-by-default-cc.debug.scheduler'] : []), ...(flag('invalidation') ? ['disabled-by-default-devtools.timeline.invalidationTracking'] : [])],
    },
  });
  if (flag('profile')) await startProfile(paced.cdp);
  await sleep(CFG.traceSeconds * 1000);
  if (flag('profile')) await stopProfile(paced.cdp, OUT, 'streaming');
  const tracedWhileStreaming = mock.state.streamsFinished === 0;
  await paced.cdp.send('Tracing.end');
  await traced;
  offData();
  // This phase already owns a timeline for the frame-work measurement. Keep
  // that same trace for diagnostics rather than starting a second CDP trace.
  if (flag('profile') || flag('timeline')) writeFileSync(join(OUT, 'streaming.trace.json'), JSON.stringify({ traceEvents }));
  if (flag('dump-trace')) writeFileSync(join(OUT, 'trace.json'), JSON.stringify({ traceEvents }));
  await api('chat:abort', bigChat);
  await paced.close();
  return { browser: paced.browser.version, tracedWhileStreaming, ...frameWorkFromTrace(traceEvents) };
}

/**
 * Memory the app holds, in two parts.
 *
 * GPU: a Grid wall of agents all streaming at once, at HiDPI scale. Two
 * figures: the compositor's tile memory as Chromium accounts it, and the
 * worst animated layer against the box that clips it. A decoration that
 * animates a layer much bigger than what it shows (the working beam once
 * rotated a square twice its window's longest side, ~70 MB a window) turns up
 * in the second long before it fills Chromium's 512 MB tile budget and
 * starves the desktop of GPU memory.
 *
 * Leaks: chats are switched round and round; after the first lap (caches
 * warm) and after the last, garbage is collected and the JS heap and DOM node
 * count read. What a lap adds after warm-up is what a long session keeps
 * adding until the app slows.
 */
async function measureMemory({ appUrl, mock, api, ids }) {
  // Always a GPU-style raster, emulated in software (SwiftShader) so CI and a
  // desktop agree: plain software compositing rasters an overlap-promoted
  // scroll layer whole (512 MB for one 1,000-message chat), which is not what
  // a user's GPU does, so --no-gpu would measure the wrong thing.
  const app = await openApp({ appUrl, cdpPort: CFG.cdpPort + 2, vsync: false, gpu: 'swiftshader' });
  const { cdp } = app;
  await cdp.send('Performance.enable');
  const metrics = async () => {
    await cdp.send('HeapProfiler.collectGarbage');
    await sleep(200);
    await cdp.send('HeapProfiler.collectGarbage');
    const { metrics: m } = await cdp.send('Performance.getMetrics');
    const get = (name) => m.find((x) => x.name === name)?.value ?? 0;
    return { heapMb: get('JSHeapUsedSize') / 2 ** 20, nodes: get('Nodes'), listeners: get('JSEventListeners') };
  };

  // ---- leaks: laps of switches between the seeded chats.
  log(`switching ${CFG.memory.lapChats} chats for ${CFG.memory.laps} laps, reading the heap after each`);
  // Chats off the board (it holds the first `working`), each opened afresh as a lap comes round to it.
  const home = CFG.memory.working;
  await app.openChat(home);
  const laps = [];
  for (let lap = 0; lap < CFG.memory.laps; lap++) {
    for (let i = home + 1; i <= home + CFG.memory.lapChats; i++) await app.switchTo(i);
    await app.switchTo(home);
    laps.push(await metrics());
  }
  const warm = laps[0];
  const last = laps[laps.length - 1];
  const perLap = (k) => (last[k] - warm[k]) / Math.max(1, laps.length - 1);
  // A chat opened from the list takes the active zone's place: put the board back as seeded.
  await app.switchTo(0);

  // ---- GPU layers: every visible wall window working at once.
  await cdp.send('Emulation.setDeviceMetricsOverride', { ...CFG.viewport, deviceScaleFactor: CFG.memory.scale, mobile: false });
  // The 3 x 2 grid is Dynamic with Settings' Fixed grid on; it has no shortcut
  // or toolbar button. Turn it on there, as a person would, then come back: the
  // wall reads its layout when it mounts. Wait on the wall's own attribute.
  await app.pressNav('Settings');
  await app.waitFor(`!!document.getElementById('wall-fixed-grid')`, 'the Fixed grid setting');
  await cdp.evaluate(`(() => { const box = document.getElementById('wall-fixed-grid'); if (!box.checked) box.click(); })()`);
  await app.waitFor(`document.getElementById('wall-fixed-grid').checked`, 'the Fixed grid setting to save');
  await app.pressNav('Agents');
  await cdp.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit2', key: '@', ctrlKey: true, shiftKey: true, bubbles: true }))`);
  await app.waitFor(`document.querySelector('[data-wall-layout]')?.dataset.wallLayout === 'fixed'`, 'the Fixed grid wall layout', 5000);
  const working = ids.slice(0, CFG.memory.working);
  const before = mock.state.streamsStarted;
  for (const id of working) {
    // Not awaited: the call returns when the turn ends.
    api('chat:send', { sessionId: id, providerId: 'mock', modelId: 'mock-1', text: `${STREAM_TRIGGER} write the long report` }).catch(() => {});
  }
  // Measured as soon as every window is working: a reply that finishes takes
  // its window off a Dynamic board (#1201), so a late measurement sees fewer.
  const t = Date.now();
  let beams = 0;
  while (Date.now() - t < 20000) {
    beams = await cdp.evaluate(`document.querySelectorAll('[data-wall-working]').length`);
    if (beams >= working.length) break;
    await sleep(100);
  }
  const workingAfterMs = Date.now() - t;
  const streamsStarted = mock.state.streamsStarted - before;
  await sleep(500);
  const onBoard = await cdp.evaluate(`[...document.querySelectorAll('.panel')].filter((p) => p.checkVisibility()).map((p) => p.firstElementChild?.querySelector('span.truncate')?.textContent ?? null)`);
  log(`GPU board: ${beams} of ${working.length} windows working after ${workingAfterMs} ms (${streamsStarted} replies started); on the board ${JSON.stringify(onBoard)}`);
  const tiles = await tileMemory(cdp);
  const overdraw = await layerOverdraw(cdp);
  // After the reads: a capture before them added about 220 MB to the tile figure on this board.
  writeFileSync(join(OUT, 'memory-wall.png'), Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  for (const id of working) await api('chat:abort', id);
  await app.close();
  return {
    browser: app.browser.version,
    gpu: { working: beams, wanted: working.length, workingAfterMs, streamsStarted, onBoard, tileMb: tiles, overdraw: overdraw.worst, overdrawLayer: overdraw.layer, layers: overdraw.layers },
    leak: { laps: laps.length, heapMbPerLap: perLap('heapMb'), nodesPerLap: perLap('nodes'), listenersPerLap: perLap('listeners'), warm, last },
  };
}

/**
 * The worst ratio of a drawing layer's area to the box that clips it (its
 * nearest ancestor with overflow other than visible, or the viewport). The
 * working beam that once rotated a square twice its window's longest side was
 * 4x or more; a compositor rasters such a layer whole, every pixel of it, even
 * though the clip shows a thin ring. Scroll containers are skipped: their
 * content is taller than their box by design and is rastered only near view.
 */
async function layerOverdraw(cdp) {
  let layers = [];
  const off = cdp.on('LayerTree.layerTreeDidChange', (p) => { if (p.layers) layers = p.layers; });
  await cdp.send('DOM.enable');
  await cdp.send('LayerTree.enable');
  // A compositor-only animation leaves the tree alone; a DOM change makes it report.
  await cdp.evaluate(`(() => { const i = document.createElement('i'); document.body.appendChild(i); requestAnimationFrame(() => i.remove()); return true; })()`);
  for (let k = 0; k < 50 && !layers.length; k++) await sleep(100);
  // The first report can be a partial tree; let it settle and keep the latest.
  await sleep(800);
  off();
  let worst = 0;
  let layer = '';
  const drawn = layers.filter((l) => l.drawsContent && l.backendNodeId && l.width * l.height > 0);
  // Only layers big enough to matter: a few percent of the viewport or more.
  const minArea = 0.05 * CFG.viewport.width * CFG.viewport.height;
  for (const l of drawn) {
    if (l.width * l.height < minArea) continue;
    let clip;
    try {
      const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: l.backendNodeId });
      clip = (await cdp.send('Runtime.callFunctionOn', {
        objectId: object.objectId,
        returnByValue: true,
        functionDeclaration: `function () {
          if (!(this instanceof Element)) return null;
          const s = getComputedStyle(this);
          // Only layers rastered whole: under a running animation or a
          // will-change hint. A still layer partly scrolled out of its clip is
          // rastered only near view.
          if (s.willChange === 'auto' && !this.getAnimations().length) return null;
          if (/(auto|scroll)/.test(s.overflowY + s.overflowX) && (this.scrollHeight > this.clientHeight || this.scrollWidth > this.clientWidth)) return null;
          let a = this.parentElement;
          while (a && getComputedStyle(a).overflow === 'visible') a = a.parentElement;
          const r = a ? a.getBoundingClientRect() : { width: innerWidth, height: innerHeight };
          // A clip with no area is off screen, so there is nothing to overdraw.
          if (!(r.width * r.height)) return null;
          // A pseudo-element (::after) is named by the element it belongs to.
          const host = this.tagName.startsWith('::') ? this.parentElement : this;
          const name = host.tagName.toLowerCase() + '.' + String(host.getAttribute('class') ?? '').trim().split(' ').filter(Boolean).slice(0, 3).join('.');
          return { area: r.width * r.height, what: host === this ? name : name + this.tagName.toLowerCase() };
        }`,
      })).result.value;
    } catch { continue; }
    if (!clip) continue;
    const ratio = (l.width * l.height) / clip.area;
    if (ratio > worst) { worst = ratio; layer = `${clip.what} ${Math.round(l.width)}x${Math.round(l.height)}`; }
  }
  await cdp.send('LayerTree.disable');
  return { worst, layer, layers: drawn.length };
}

/**
 * Compositor tile memory, as Chromium itself accounts it (memory-infra). Layer
 * sizes alone mislead: a long transcript's scroll layer is 50,000 px tall but
 * only the tiles near the viewport are ever rastered, while a layer under a
 * running transform animation is rastered whole.
 */
async function tileMemory(cdp) {
  const events = [];
  const offData = cdp.on('Tracing.dataCollected', (p) => { for (const e of p.value) events.push(e); });
  const done = new Promise((r) => { const off = cdp.on('Tracing.tracingComplete', () => { off(); r(); }); });
  await cdp.send('Tracing.start', {
    transferMode: 'ReportEvents',
    traceConfig: { includedCategories: ['disabled-by-default-memory-infra'], memoryDumpConfig: { triggers: [] } },
  });
  await sleep(500);
  await cdp.send('Tracing.requestMemoryDump', { deterministic: true, levelOfDetail: 'detailed' });
  await cdp.send('Tracing.end');
  await done;
  offData();
  const sizes = {};
  for (const e of events) {
    const allocators = e.ph === 'v' && e.args?.dumps?.allocators;
    if (!allocators) continue;
    for (const [name, a] of Object.entries(allocators)) {
      const size = a.attrs?.size?.value;
      if (size != null) sizes[name] = Math.max(sizes[name] ?? 0, parseInt(size, 16) / 2 ** 20);
    }
  }
  // provider_N is one compositor's pool; its children are the tiles in it.
  return Object.entries(sizes).filter(([n]) => /^cc\/tile_memory\/[^/]+$/.test(n)).reduce((sum, [, v]) => sum + v, 0);
}

// ------------------------------------------------------------ report-only probes
// Measured and printed, never judged: see REPORT_ONLY_PROBES in budgets.mjs.

/** The Local Web UI server process, so the idle probe can read its CPU. */
let SERVER_PID = null;

/** Run a report-only probe; a failure is recorded in the report, never thrown. */
async function runProbe(name, fn) {
  try {
    return await fn();
  } catch (e) {
    log(`report-only probe ${name} failed: ${e.message}`);
    return { error: String(e.message).slice(0, 400) };
  }
}

/** Trace the page's main thread until `done()` (or `maxMs`), and return the frame work. */
async function traceFrames(app, { maxMs, done = () => false, during = null, categories = [] }) {
  const events = [];
  const offData = app.cdp.on('Tracing.dataCollected', (p) => { for (const e of p.value) events.push(e); });
  const traced = new Promise((r) => { const off = app.cdp.on('Tracing.tracingComplete', () => { off(); r(); }); });
  await app.cdp.send('Tracing.start', {
    transferMode: 'ReportEvents',
    traceConfig: { recordMode: 'recordContinuously', includedCategories: ['toplevel', 'devtools.timeline', 'disabled-by-default-devtools.timeline.frame', '__metadata', ...categories] },
  });
  const t0 = Date.now();
  const side = during ? during(() => Date.now() - t0 >= maxMs || done()) : Promise.resolve();
  while (Date.now() - t0 < maxMs && !done()) await sleep(100);
  const seconds = (Date.now() - t0) / 1000;
  await side;
  await app.cdp.send('Tracing.end');
  await traced;
  offData();
  const f = frameWorkFromTrace(events);
  const third = Math.floor(f.work.length / 3);
  return { ...f, seconds, lastThird: f.work.slice(f.work.length - third), events: categories.length ? events : undefined };
}

/** The newest reply's rendered text length in the chat that is on screen. */
const shownReplyChars = (cdp) => cdp.evaluate(`(() => {
  const panel = [...document.querySelectorAll('.panel')].find((p) => p.querySelector('textarea, .composer [contenteditable]')?.checkVisibility());
  const all = panel ? panel.querySelectorAll('.msg-ai') : [];
  return all.length ? all[all.length - 1].textContent.length : 0;
})()`);

/**
 * Probe 1: frame work while a long reply streams. The reply is LONG_REPLY_CHARS
 * (16 KB) of mixed markdown, streamed at the same 300 tokens/s as the gate, and
 * the trace runs from the steady state (a couple of seconds in, about 2.5 KB)
 * until the reply ends, so the last third of the frames are the ones that carry
 * the most markdown. A parse that is redone from the top on every update grows
 * with the reply; the gate's 6 s trace of a 28 KB reply never reaches that part.
 */
async function measureLongStream({ appUrl, mock, api, ids }) {
  const app = await openApp({ appUrl, cdpPort: CFG.cdpPort + 3, vsync: true });
  await app.openChat(0, '');
  const finished = mock.state.streamsFinished;
  await app.startStream(mock, LONG_TRIGGER);
  const t = await traceFrames(app, { maxMs: 30000, done: () => mock.state.streamsFinished > finished });
  const finishedInTrace = mock.state.streamsFinished > finished;
  await sleep(300);
  const replyChars = await shownReplyChars(app.cdp);
  await api('chat:abort', ids[0]);
  await app.close();
  return { browser: app.browser.version, replySourceChars: LONG_REPLY_CHARS, replyChars, seconds: t.seconds, finishedInTrace, frames: t.frames, work: t.work, lastThird: t.lastThird, busyFraction: t.busyFraction, source: t.source };
}

/**
 * Probe 2: frame work in chat A while chat B finishes. A streams the gate's long
 * reply (28 KB, 23 s) on screen; chat B (another seeded chat, parked on the board) is sent a short
 * prompt once a second, and each `done` makes the app refresh its session list.
 */
async function measureConcurrent({ appUrl, mock, api, ids }) {
  const app = await openApp({ appUrl, cdpPort: CFG.cdpPort + 4, vsync: true });
  await app.openChat(0, '');
  // The 28 KB reply (23 s), not the 16 KB one (13 s): A must still be streaming when the window ends.
  await app.startStream(mock);
  let completions = 0;
  const during = async (over) => {
    for (let k = 0; !over(); k++) {
      await api('chat:send', { sessionId: ids[1], providerId: 'mock', modelId: 'mock-1', text: `quick question ${k}` }).then((r) => r.ok && completions++).catch(() => {});
      for (let w = 0; w < 9 && !over(); w++) await sleep(100);
    }
  };
  const maxMs = QUICK ? 5000 : 8000;
  // A fixed window. (The mock's finished-stream counter is not A's alone: a stream a
  // follow-up request started earlier can finish inside the window.) A is still
  // streaming at the end if its reply is still growing on screen.
  const t = await traceFrames(app, { maxMs, during });
  const a = await shownReplyChars(app.cdp);
  await sleep(500);
  const aStillStreaming = (await shownReplyChars(app.cdp)) > a;
  await api('chat:abort', ids[0]);
  await app.close();
  return { browser: app.browser.version, seconds: t.seconds, bCompletions: completions, aStillStreaming, frames: t.frames, work: t.work, busyFraction: t.busyFraction, source: t.source };
}

// Runs in the scratch renderer. Time the first and repeated DOM clicks to a
// laid-out destination and one more frame, not completion of remote queries.
async function pageVisits() {
  const visits = { Settings: [], Models: [], Agents: [] };
  const pages = { Settings: '.settings-page', Models: '.models-navigation', Agents: 'main .panel' };
  for (let lap = 0; lap < 6; lap++) {
    for (const [name, selector] of Object.entries(pages)) {
      const button = document.querySelector('nav button[aria-label="' + name + '"]');
      if (!button) throw new Error('No rail button for ' + name);
      const start = performance.now();
      button.click();
      do {
        await new Promise(requestAnimationFrame);
        if (performance.now() - start > 2500) throw new Error('Timed out opening ' + name);
      } while (!document.querySelector(selector)?.getClientRects().length);
      await new Promise(requestAnimationFrame);
      visits[name].push(Math.round(performance.now() - start));
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  return visits;
}

/**
 * Probe 3: startup. Each sample is a new browser with a new, empty profile
 * (nothing cached, no service worker) loading the Local Web UI's production
 * renderer. Times are from navigation start. "Interactive" is the first frame,
 * and a task after it, with the app shell (the rail) and a board window both on
 * screen. The build's JavaScript is totalled from the files electron-vite wrote.
 */
async function measureStartup({ appUrl }) {
  const wall = wallState(WALL_IDS);
  const saved = await fetch(new URL('api/settings:update', appUrl), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ args: [{ commandWall: wall }] }) });
  if (!saved.ok) throw new Error(`could not save the board to settings: ${saved.status}`);
  const WATCH = String.raw`(() => {
    const S = (window.__startup = { longTaskMs: 0 });
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.name === 'first-paint') S.fp ??= e.startTime; else if (e.name === 'first-contentful-paint') S.fcp ??= e.startTime; }).observe({ type: 'paint', buffered: true }); } catch {}
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (S.interactive == null) S.longTaskMs += e.duration; }).observe({ type: 'longtask', buffered: true }); } catch {}
    const loop = () => requestAnimationFrame(() => {
      const shell = !!document.querySelector('nav button[aria-label="Agents"]');
      if (shell) S.shell ??= performance.now();
      if (shell && document.querySelector('.panel')) {
        S.view ??= performance.now();
        scheduler.postTask(() => { S.interactive = performance.now(); }, { priority: 'user-blocking' });
        return;
      }
      loop();
    });
    loop();
  })()`;
  const n = QUICK ? 3 : 5;
  const runs = [];
  let loaded = [];
  for (let i = 0; i < n; i++) {
    const browser = await launchBrowser({ port: CFG.cdpPort + 5, ...CFG.viewport, vsync: true, gpu: flag('no-gpu') ? false : true });
    const cdp = await connectCdp(browser.wsUrl);
    try {
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');
      await cdp.send('Emulation.setDeviceMetricsOverride', { ...CFG.viewport, deviceScaleFactor: 1, mobile: false });
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('nekko.commandWall', ${JSON.stringify(JSON.stringify(wall))}); } catch {}` });
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: WATCH });
      await cdp.send('Page.navigate', { url: appUrl });
      let s = null;
      for (let k = 0; k < 600 && !s?.interactive; k++) { await sleep(100); s = await cdp.evaluate('window.__startup ?? null').catch(() => null); }
      await sleep(1000);
      const page = await cdp.evaluate(`(() => {
        const nav = performance.getEntriesByType('navigation')[0];
        const js = performance.getEntriesByType('resource').filter((r) => /\\.m?js(\\?|$)/.test(r.name));
        return { startup: window.__startup, nav: nav ? { responseEnd: nav.responseEnd, domContentLoaded: nav.domContentLoadedEventEnd, load: nav.loadEventEnd } : null,
          js: js.map((r) => ({ name: r.name, decoded: r.decodedBodySize, encoded: r.encodedBodySize })) };
      })()`);
      if (!page.startup?.interactive) throw new Error(`the main view never became interactive (saw ${JSON.stringify(page.startup)})`);
      runs.push(page);
      loaded = page.js;
      if (CFG.pageVisits) {
        // Keep the startup sample independent of idle prefetch and later visits.
        await sleep(3000);
        if (flag('board-memory')) log('board initial ' + JSON.stringify(await boardMemory(cdp, browser.proc.pid, SERVER_PID)));
        page.visits = await cdp.call(pageVisits);
        if (flag('board-memory')) {
          await sleep(1000);
          log('board returned ' + JSON.stringify(await boardMemory(cdp, browser.proc.pid, SERVER_PID)));
        }
        log('page visits (ms) ' + JSON.stringify(page.visits));
      }
    } finally {
      try { cdp.close(); } catch { /* gone */ }
      await browser.close();
    }
  }
  const col = (f) => runs.map(f).filter((v) => typeof v === 'number');
  const build = rendererBuildSizes(join(APP_ROOT, 'apps/desktop/out/renderer'));
  return {
    runs: n,
    fp: summarize(col((r) => r.startup.fp)),
    fcp: summarize(col((r) => r.startup.fcp)),
    shell: summarize(col((r) => r.startup.shell)),
    interactive: summarize(col((r) => r.startup.interactive)),
    longTaskMs: summarize(col((r) => r.startup.longTaskMs)),
    domContentLoaded: summarize(col((r) => r.nav?.domContentLoaded)),
    loadedJsBytes: loaded.reduce((a, r) => a + (r.decoded || 0), 0),
    loadedJsFiles: loaded.length,
    build: build && { ...build, chunks: markLoaded(build.chunks, loaded.map((r) => r.name)) },
    perRun: runs.map((r) => ({ fcp: r.startup.fcp, interactive: r.startup.interactive, visits: r.visits })),
  };
}

/**
 * Probe 4: idle CPU. One chat is working (a scripted agent streaming its long
 * reply) and the window is hidden: a second tab is opened in front of it, and
 * the page must report visibilityState "hidden" or the result says so. CPU is
 * read as process CPU time before and after a window, as a share of one core:
 * the Chromium process tree in total and its renderer, GPU and browser
 * processes (ps on macOS, /proc on Linux, per process, counting only processes
 * alive at both ends of the window), and the Local Web UI
 * server with its children (nekkod), which stands in for the desktop's main
 * process. Measured twice: hidden with no agent, then hidden with one running.
 */
async function measureIdle({ appUrl, mock, api, ids }) {
  const app = await openApp({ appUrl, cdpPort: CFG.cdpPort + 6, vsync: true });
  const port = new URL(app.browser.wsUrl).port;
  const bcdp = await connectCdp((await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl);
  try {
    await app.openChat(0, '');
    await app.cdp.send('Performance.enable');
    await bcdp.send('Target.createTarget', { url: 'about:blank' });
    let visibility = 'visible';
    for (let k = 0; k < 50 && visibility !== 'hidden'; k++) { await sleep(100); visibility = await app.cdp.evaluate('document.visibilityState'); }
    const seconds = QUICK ? 6 : 10;
    const read = async () => {
      const m = (await app.cdp.send('Performance.getMetrics')).metrics;
      return { at: performance.now() / 1000, main: m.find((x) => x.name === 'TaskDuration')?.value ?? 0, chrome: cpuOfProcesses(app.browser.proc.pid), server: SERVER_PID ? cpuOfProcesses(SERVER_PID) : null };
    };
    const window_ = async () => {
      const a = await read();
      await sleep(seconds * 1000);
      const b = await read();
      const dt = b.at - a.at;
      const c = a.chrome && b.chrome ? cpuDelta(a.chrome, b.chrome) : null;
      const sv = a.server && b.server ? cpuDelta(a.server, b.server) : null;
      const pct = (x) => (x == null ? null : (x / dt) * 100);
      return { seconds: dt, rendererPct: pct(c?.renderer), gpuPct: pct(c?.gpu), browserPct: pct(c?.browser), chromePct: pct(c?.total), serverPct: pct(sv?.total), pageTaskDurationPct: ((b.main - a.main) / dt) * 100 };
    };
    await sleep(2000);
    const noAgent = await window_();
    const before = mock.state.streamsStarted;
    const finished = mock.state.streamsFinished;
    api('chat:send', { sessionId: ids[0], providerId: 'mock', modelId: 'mock-1', text: `${STREAM_TRIGGER} write the long report` }).catch(() => {});
    for (let k = 0; k < 200 && mock.state.streamsStarted === before; k++) await sleep(100);
    if (mock.state.streamsStarted === before) throw new Error('the scripted agent never started');
    await sleep(3000);
    const agent = await window_();
    const stillStreaming = mock.state.streamsFinished === finished;
    await api('chat:abort', ids[0]);
    return { browser: app.browser.version, visibility, noAgent, agent, agentStillStreaming: stillStreaming };
  } finally {
    try { bcdp.close(); } catch { /* gone */ }
    await app.close();
  }
}

/**
 * Probe: scrolling the 1,000-message chat up with the mouse wheel, at 125%
 * scaling (a 4K display at the Windows default), where Chromium keeps a
 * transparent scroller on the main thread to keep LCD text unless the app
 * asks otherwise. A run of wheel notches from the newest message upward, so
 * rows that have never rendered keep arriving; the trace covers the scroll and
 * its tail. Frame work is the main thread's busy time per frame: at 240 Hz a
 * frame has 4.2 ms, at 120 Hz 8.3 ms. `composited` says whether the scroller
 * got its own compositor layer (scrolled off the main thread).
 */
async function measureScroll({ appUrl }) {
  const app = await openApp({ appUrl, cdpPort: CFG.cdpPort + 7, vsync: true });
  try {
    await app.cdp.send('Emulation.setDeviceMetricsOverride', { ...CFG.viewport, deviceScaleFactor: CFG.scroll.scale, mobile: false });
    await app.openChat(0, '');
    await sleep(1000);
    const at = await app.cdp.call(() => {
      const s = document.querySelector('.panel [data-transcript-scroll]');
      const r = s?.getBoundingClientRect();
      return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
    });
    if (!at) throw new Error('no transcript scroller on screen');
    const composited = await scrollerComposited(app.cdp);
    const top0 = await app.cdp.evaluate(`document.querySelector('.panel [data-transcript-scroll]').scrollTop`);
    const wheel = async (over) => {
      for (let n = 0; n < CFG.scroll.notches && !over(); n++) {
        await app.cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY: -CFG.scroll.notchPx });
        await sleep(CFG.scroll.gapMs);
      }
      // The tail: smooth-scroll animation and rows still arriving.
      await sleep(600);
    };
    // Every frame, whether the rendered rows fill the viewport: a frame that
    // shows the list's spacer padding instead of messages is a blank frame.
    await app.cdp.evaluate(`(() => {
      const s = document.querySelector('.panel [data-transcript-scroll]');
      const st = window.__perfBlank = { frames: 0, blank: 0, worstPx: 0, on: true };
      const tick = () => {
        if (!st.on) return;
        const v = s.getBoundingClientRect();
        const list = s.querySelector('.vt-list');
        if (list) {
          // The spacer padding above and below the rendered rows, where it is in view.
          const l = list.getBoundingClientRect(), cs = getComputedStyle(list);
          const seen = (a, b) => Math.max(0, Math.min(b, v.bottom) - Math.max(a, v.top));
          const gap = Math.max(seen(l.top, l.top + parseFloat(cs.paddingTop)), seen(l.bottom - parseFloat(cs.paddingBottom), l.bottom));
          st.frames++;
          if (gap > 1) { st.blank++; st.worstPx = Math.max(st.worstPx, Math.round(gap)); }
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      return true;
    })()`);
    const maxMs = CFG.scroll.notches * (CFG.scroll.gapMs + 5) + 1500;
    let wheelDone = false;
    const t = await traceFrames(app, { maxMs, done: () => wheelDone, during: (over) => wheel(over).then(() => { wheelDone = true; }), categories: ['benchmark', 'cc'] });
    // What reached the screen, by Chromium's own frame reporter: each frame
    // that had something to draw during the trace (the scroll and its tail),
    // and whether it was presented with every update, presented without the
    // main thread's part, or dropped. (Its scroll_state flag is set on too few
    // of a wheel scroll's frames to select by.)
    const reported = t.events.filter((e) => e.name === 'PipelineReporter' && e.ph === 'b' && e.args?.frame_reporter);
    const scrolling = reported.map((e) => e.args.frame_reporter).filter((r) => r.state !== 'STATE_NO_UPDATE_DESIRED');
    const screen = {
      frames: scrolling.length,
      presented: scrolling.filter((r) => r.state === 'STATE_PRESENTED_ALL').length,
      partial: scrolling.filter((r) => r.state === 'STATE_PRESENTED_PARTIAL').length,
      dropped: scrolling.filter((r) => r.state === 'STATE_DROPPED').length,
      checkerboarded: scrolling.filter((r) => r.checkerboarded_needs_raster || r.checkerboarded_needs_record).length,
      intervalMs: reported.length > 1 ? Math.round(((reported[reported.length - 1].ts - reported[0].ts) / (reported.length - 1)) / 10) / 100 : null,
    };
    const blank = await app.cdp.evaluate(`(() => { window.__perfBlank.on = false; const { frames, blank, worstPx } = window.__perfBlank; return { frames, blank, worstPx }; })()`);
    const top1 = await app.cdp.evaluate(`document.querySelector('.panel [data-transcript-scroll]').scrollTop`);
    return { browser: app.browser.version, scale: CFG.scroll.scale, composited, scrolledPx: Math.round(top0 - top1), blank, screen, seconds: t.seconds, frames: t.frames, work: t.work, busyFraction: t.busyFraction, source: t.source };
  } finally {
    await app.close();
  }
}

/** Whether the on-screen transcript scroller has a compositor layer of its own. */
async function scrollerComposited(cdp) {
  let layers = [];
  const off = cdp.on('LayerTree.layerTreeDidChange', (p) => { if (p.layers) layers = p.layers; });
  await cdp.send('DOM.enable');
  await cdp.send('LayerTree.enable');
  await cdp.evaluate(`(() => { const i = document.createElement('i'); document.body.appendChild(i); requestAnimationFrame(() => i.remove()); return true; })()`);
  for (let k = 0; k < 50 && !layers.length; k++) await sleep(100);
  await sleep(800);
  off();
  const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
  const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: '.panel [data-transcript-scroll]' });
  const ids = new Set();
  for (const nodeId of nodeIds) ids.add((await cdp.send('DOM.describeNode', { nodeId })).node.backendNodeId);
  await cdp.send('LayerTree.disable');
  return layers.some((l) => ids.has(l.backendNodeId));
}

/**
 * Put a seeded chat back as it was: the streaming phases append a prompt and
 * a reply to it, and the next attempt expects its seeded newest message.
 */
async function resetChat(api, id, seeded) {
  const s = await (await api('session:get', id)).json();
  const extra = s?.messages?.[seeded];
  if (extra) await api('session:truncate', id, extra.id);
}

/** One attempt's samples per budget. */
function resultsOf(latency, frames) {
  return {
    composer_keypress: latency
      ? { samples: latency.keys, note: latency.typedWhileStreaming ? 'typed while the reply streamed' : 'WARNING: the reply finished before typing did' }
      : { skipped: 'not run (--only frames)' },
    terminal_keypress: !latency
      ? { skipped: 'not run (--only frames)' }
      : latency.term.skipped
        ? { skipped: latency.term.skipped }
        : {
          samples: latency.term.samples,
          note: `the Local Web UI's terminal: nekkod's pty, output over its /api/term socket, drawn by the pane's xterm; the echo itself reached the page at p50 ${summarize(latency.term.echo ?? []).p50 ?? '-'} ms`,
        },
    stream_frame_work: frames
      ? { samples: frames.work, note: `${frames.frames} frames over ${CFG.traceSeconds}s at ${CFG.tokensPerSecond} tok/s, main thread ${Math.round(frames.busyFraction * 100)}% busy (${frames.source})${frames.tracedWhileStreaming ? '' : '; WARNING: the reply finished mid-trace'}` }
      : { skipped: 'not run (--only latency)' },
    warm_switch: latency ? { samples: latency.warm } : { skipped: 'not run (--only frames)' },
    cold_switch_frame: latency ? { samples: latency.coldFrame } : { skipped: 'not run (--only frames)' },
    cold_switch_history: latency ? { samples: latency.coldHistory } : { skipped: 'not run (--only frames)' },
  };
}

async function typePrompt(app) {
  const text = 'the quick brown fox jumps over the lazy dog ';
  for (let k = 0; k < CFG.keySamples; k++) {
    const ch = text[k % text.length];
    const code = ch === ' ' ? 'Space' : `Key${ch.toUpperCase()}`;
    const vk = ch === ' ' ? 32 : ch.toUpperCase().charCodeAt(0);
    await app.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, code, text: ch, unmodifiedText: ch, windowsVirtualKeyCode: vk });
    await app.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, code, windowsVirtualKeyCode: vk });
    await sleep(CFG.keyGapMs);
  }
}

// --only board-input: use real browser input with both side panels open.
async function measureBoardInput({ appUrl, mock }) {
  const app = await openApp({ appUrl, cdpPort: CFG.cdpPort, vsync: true, boardInput: true });
  const { cdp } = app;
  try {
    await app.openChat(0, '');
    await cdp.evaluate("document.querySelector('.monitors-dock-collapsed[data-panel-open=true] button')?.click()");
    await app.startStream(mock);
    const samples = {};
    for (const [name, selector] of [['agents', '.wall-agents-presence'], ['monitors', '.monitors-dock']]) {
      const point = await cdp.evaluate(`(() => {
        const el = [...document.querySelectorAll('${selector} *')].find(e =>
          e.clientHeight && e.scrollHeight > e.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(e).overflowY));
        if (!el) return null;
        const r = el.getBoundingClientRect();
        window.__boardScroll = el;
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      if (!point) throw new Error(name + ' panel does not overflow');
      const times = [];
      for (let i = 0; i < (QUICK ? 12 : 40); i++) {
        const before = await cdp.evaluate('window.__boardScroll.scrollTop');
        const start = performance.now();
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...point, deltaX: 0, deltaY: i % 2 ? -60 : 60 });
        const moved = await cdp.evaluate(`new Promise(resolve => {
          const end = performance.now() + 1000;
          function check() {
            if (window.__boardScroll.scrollTop !== ${before}) resolve(true);
            else if (performance.now() > end) resolve(false);
            else requestAnimationFrame(check);
          }
          requestAnimationFrame(check);
        })`);
        if (!moved) throw new Error(name + ' missed wheel ' + i);
        times.push(performance.now() - start);
      }
      samples[name] = times;
    }
    await cdp.evaluate('window.__perf.keys.length = 0');
    await typePrompt(app);
    await sleep(300);
    samples.keys = await cdp.evaluate('window.__perf.keys');
    if (samples.keys.length !== CFG.keySamples) throw new Error('Lost prompt input: ' + samples.keys.length);
    const a = await shownReplyChars(cdp);
    await sleep(500);
    if (await shownReplyChars(cdp) <= a) throw new Error('Reply stopped growing during board input');
    for (const [name, values] of Object.entries(samples)) log(name + ' ms ' + JSON.stringify(summarize(values)));
    return samples;
  } finally {
    await app.close();
  }
}

/**
 * --only busy-panel: keypress to paint while the Agents panel keeps changing.
 * Chat 0 is typed into and idle; five chats that are in the panel but not open
 * on the board are sent a short prompt in turn, so their starts, ends and titles keep reaching the panel.
 */
async function measureBusyPanel({ appUrl, api, ids }) {
  const app = await openApp({ appUrl, cdpPort: CFG.cdpPort + 7, vsync: true });
  const { cdp } = app;
  let over = false;
  let sent = 0;
  try {
    if (!flag('grid')) await app.openChat(0, '');
    else await sleep(4000);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(opt('cpu-slowdown', 1)) });
    await app.clickEl('.composer [contenteditable], .composer textarea', null, 'the composer');
    const run = async (busy) => {
      await cdp.evaluate('window.__perf.keys.length = 0');
      over = !busy;
      const churn = (async () => {
        for (let k = 0; !over; k++) {
          await api('chat:send', { sessionId: ids[CFG.memory.working + 1 + (k % 5)], providerId: 'mock', modelId: 'mock-1', text: `quick question ${k}` }).then((r) => r.ok && sent++).catch(() => {});
          await sleep(150);
        }
      })();
      const timeline = flag('timeline') ? await startTimeline(cdp) : null;
      if (flag('profile') && busy) await startProfile(cdp);
      await typePrompt(app);
      if (flag('profile') && busy) await stopProfile(cdp, OUT, 'busy-panel');
      if (timeline) await timeline(OUT, busy ? 'busy-panel' : 'quiet-panel');
      over = true;
      await churn;
      await sleep(1500);
      const keys = await cdp.evaluate('window.__perf.keys');
      if (keys.length < CFG.keySamples * 0.9) throw new Error(`lost prompt input: ${keys.length} of ${CFG.keySamples}`);
      return keys;
    };
    const quiet = await run(false);
    const busy = await run(true);
    log(`cards ${await cdp.evaluate("document.querySelectorAll('.agent-chip-chat').length")}, turns sent ${sent}`);
    log('typing, quiet panel ms ' + JSON.stringify(summarize(quiet)));
    log('typing, busy panel ms ' + JSON.stringify(summarize(busy)));
    return { quiet, busy, sent };
  } finally {
    over = true;
    await app.close();
  }
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const mock = await startMockProvider({ port: CFG.mockPort, tokensPerSecond: CFG.tokensPerSecond, replyTokens: CFG.replyTokens });
  cleanups.push(() => mock.close());

  const { dir: dataDir, ids } = seedDataDir({ mockPort: CFG.mockPort, chats: CFG.chats });
  WALL_IDS = ids.slice(0, CFG.memory.working);
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  log(`scratch data dir ${dataDir}`);

  const server = spawn(process.execPath, [join(APP_ROOT, 'apps/local-web-ui/dist/index.js')], {
    cwd: APP_ROOT,
    env: { ...process.env, NEKKO_DATA_DIR: dataDir, NEKKO_PORT: String(CFG.appPort), NEKKO_HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    // Its own process group on POSIX, so killTree reaches its ptys and tool children.
    detached: process.platform !== 'win32',
  });
  let serverLog = '';
  server.stdout.on('data', (d) => (serverLog += d));
  server.stderr.on('data', (d) => (serverLog += d));
  cleanups.push(() => killTree(server));
  SERVER_PID = server.pid;
  const appUrl = `http://127.0.0.1:${CFG.appPort}/`;
  const api = (channel, ...args) =>
    fetch(`${appUrl}api/${channel}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ args }) });
  let up = false;
  for (let i = 0; i < 120 && !up; i++) {
    try { up = (await api('settings:get')).ok; } catch { /* starting */ }
    if (!up) await sleep(250);
  }
  if (!up) throw new Error(`Local Web UI did not start:\n${serverLog.slice(-2000)}`);

  const only = opt('only', null);
  const strict = flag('strict');
  // A shared CI runner has noisy neighbours: with --attempts N, a run that
  // misses a budget is measured again, and each budget is judged on its best
  // attempt. Every attempt's p95 stays in the report, so a real regression
  // (one that misses every time) still shows, and still fails.
  const attempts = Math.max(1, Number(opt('attempts', 1)));
  const tries = [];
  if (flag('warmup')) {
    log('warm-up: the latency and frame phases once, unmeasured');
    if (!only || only === 'latency') await measureLatency({ appUrl, mock, api, bigChat: ids[0] });
    if (!only || only === 'frames') await measureFrames({ appUrl, mock, api, bigChat: ids[0] });
    await resetChat(api, ids[0], CFG.chats[0]);
  }
  let rows = [];
  let latency = null;
  let frames = null;
  for (let a = 0; a < attempts; a++) {
    if (a > 0) log(`a budget was missed; measuring again (attempt ${a + 1} of ${attempts})`);
    latency = only && only !== 'latency' ? null : await measureLatency({ appUrl, mock, api, bigChat: ids[0] });
    frames = only && only !== 'frames' ? null : await measureFrames({ appUrl, mock, api, bigChat: ids[0] });
    tries.push(resultsOf(latency, frames));
    await resetChat(api, ids[0], CFG.chats[0]);
    rows = BUDGETS.map((b) => {
      const budget = strict ? b.target : b.ci;
      const measured = tries.map((t) => t[b.id]).filter((r) => !r.skipped);
      if (!measured.length) return { ...b, budget, skipped: tries[tries.length - 1][b.id].skipped, pass: true };
      const all = measured.map((r) => ({ r, s: summarize(r.samples) }));
      const best = all.reduce((x, y) => ((y.s.p95 ?? Infinity) < (x.s.p95 ?? Infinity) ? y : x));
      return {
        ...b, budget, ...best.s, note: best.r.note,
        attempts: all.map((x) => x.s.p95),
        pass: best.s.p95 != null && best.s.p95 <= budget,
      };
    });
    if (rows.every((r) => r.pass)) break;
  }
  // Memory is a count, not a timing: one measurement, no retries.
  const memory = only && only !== 'memory' ? null : await measureMemory({ appUrl, mock, api, ids });
  if (memory) for (const id of ids.slice(0, CFG.memory.working)) await resetChat(api, id, CFG.chats[ids.indexOf(id)]);
  const memoryRows = MEMORY_BUDGETS.map((b) => {
    if (!memory) return { ...b, skipped: `not run (--only ${only})`, pass: true };
    const value = b.measure(memory);
    return { ...b, value, pass: value <= b.budget };
  });
  // Report-only probes: measured after the gated phases, never judged.
  const wants = (name) => !only || only === 'extras' || only === name;
  const probes = {};
  if (only === 'board-input') probes.boardInput = await measureBoardInput({ appUrl, mock });
  if (wants('long-stream')) { probes.long = await runProbe('long-stream', () => measureLongStream({ appUrl, mock, api, ids })); await resetChat(api, ids[0], CFG.chats[0]); }
  if (only === 'busy-panel') probes.busyPanel = await measureBusyPanel({ appUrl, api, ids });
  if (wants('concurrent')) {
    probes.concurrent = await runProbe('concurrent', () => measureConcurrent({ appUrl, mock, api, ids }));
    for (const i of [0, 1]) await resetChat(api, ids[i], CFG.chats[i]);
  }
  if (wants('startup')) probes.startup = await runProbe('startup', () => measureStartup({ appUrl }));
  if (wants('idle')) { probes.idle = await runProbe('idle', () => measureIdle({ appUrl, mock, api, ids })); await resetChat(api, ids[0], CFG.chats[0]); }
  if (wants('scroll')) probes.scroll = await runProbe('scroll', () => measureScroll({ appUrl }));
  const probeRows = REPORT_ONLY_PROBES.map(({ measure, ...r }) => {
    const m = probes[r.probe];
    if (!m) return { ...r, skipped: `not run (--only ${only})` };
    if (m.error) return { ...r, error: m.error };
    const value = measure(m);
    return value == null ? { ...r, skipped: 'not available on this machine' } : { ...r, value };
  });
  const browserVersion = latency?.browser ?? frames?.browser ?? memory?.browser ?? '';
  const results = tries[tries.length - 1];

  // ------------------------------------------------------------------ report
  const report = {
    at: new Date().toISOString(),
    ...reportProvenance(APP_ROOT),
    machine: { platform: process.platform, cpus: os.cpus().length, cpu: os.cpus()[0]?.model?.trim(), memGb: Math.round(os.totalmem() / 2 ** 30) },
    browser: browserVersion,
    config: CFG,
    judgedAgainst: strict ? 'SPEC target (--strict)' : 'CI regression gate (2x the SPEC target)',
    attempts: tries.length,
    warmup: flag('warmup'),
    // Every attempt's samples per budget, not only the best attempt's: a first
    // attempt that is always slow is a finding, not noise to hide.
    attemptSamples: tries.map((t) => Object.fromEntries(Object.entries(t).filter(([, r]) => r.samples).map(([id, r]) => [id, r.samples]))),
    budgets: rows,
    memory,
    memoryBudgets: memoryRows.map(({ measure, ...r }) => r),
    // Report-only: nothing here is judged, and nothing here can fail the run.
    reportOnly: {
      rows: probeRows,
      boardInput: probes.boardInput,
      busyPanel: probes.busyPanel,
      idle: probes.idle ?? null,
      startup: probes.startup ? { ...probes.startup, build: probes.startup.build ? { ...probes.startup.build } : null } : null,
      longStream: probes.long ? { ...probes.long, work: undefined, lastThird: undefined } : null,
      concurrent: probes.concurrent ? { ...probes.concurrent, work: undefined } : null,
      scroll: probes.scroll ? { ...probes.scroll, work: undefined } : null,
      samples: {
        scroll_frame_work: (probes.scroll?.work ?? []).map((v) => Math.round(v * 100) / 100),
        long_stream_frame_work: (probes.long?.work ?? []).map((v) => Math.round(v * 100) / 100),
        concurrent_frame_work: (probes.concurrent?.work ?? []).map((v) => Math.round(v * 100) / 100),
      },
    },
    frameWake: latency ? { ...latency.wake, pump: !flag('no-frame-pump') } : null,
    slowSwitches: latency?.slow ?? [],
    eventTiming: {
      note: 'Event Timing entries at or above 16 ms (the API minimum) recorded while typing',
      count: latency?.eventTiming.length ?? 0,
      max: (latency?.eventTiming ?? []).reduce((m, e) => Math.max(m, e.duration), 0),
    },
    samples: Object.fromEntries(
      Object.entries(results).filter(([, r]) => r.samples).map(([k, r]) => [k, r.samples.map((v) => Math.round(v * 100) / 100)]),
    ),
  };
  writeFileSync(join(OUT, 'perf-report.json'), JSON.stringify(report, null, 2));
  writeFileSync(join(OUT, 'perf-report.md'), markdown(report));
  console.log(`\n${markdown(report)}`);
  return rows.every((r) => r.pass) && memoryRows.every((r) => r.pass);
}

function markdown(report) {
  const fmt = (v) => (v == null ? '-' : `${v.toFixed(1)} ms`);
  return [
    '## Speed contract',
    '',
    `${report.machine.cpu ?? 'unknown CPU'} (${report.machine.cpus} threads), ${report.machine.platform}, ${report.browser}`,
    '',
    `Judged against: ${report.judgedAgainst}.`,
    '',
    '| Interaction | SPEC target | CI gate | Judged against | p50 | p95 | max | n | Result |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...report.budgets.map((b) =>
      b.skipped
        ? `| ${b.label} | ${b.target} ms | ${b.ci} ms | ${b.budget} ms | - | - | - | - | skipped |`
        : `| ${b.label} | ${b.target} ms | ${b.ci} ms | ${b.budget} ms | ${fmt(b.p50)} | ${fmt(b.p95)} | ${fmt(b.max)} | ${b.n} | ${b.pass ? 'pass' : '**FAIL**'} |`,
    ),
    '',
    ...report.budgets.filter((b) => b.skipped || b.note).map((b) => `- ${b.label}: ${b.skipped ?? b.note}`),
    ...(report.attempts > 1
      ? [`- Measured ${report.attempts} times; each row shows its best attempt. p95 per attempt: ${report.budgets.filter((b) => b.attempts).map((b) => `${b.id} ${b.attempts.map((v) => (v == null ? '-' : v.toFixed(1))).join(' / ')}`).join('; ')}`]
      : []),
    `- Event Timing entries of 16 ms or more while typing: ${report.eventTiming.count} (max ${report.eventTiming.max.toFixed(0)} ms)`,
    ...report.slowSwitches.map((x) => `- Slow ${x.kind} switch, ${x.ms} ms (click dispatched after ${x.dispatch ?? '-'} ms; frames began at ${(x.frames ?? []).join(', ')} ms): ${x.loaf?.length ? x.loaf.map((f) => `long frame ${Math.round(f.duration)} ms (style+layout ${Math.round(f.styleLayout)} ms) ${f.scripts.map((sc) => `${sc.invoker} ${sc.source} ${sc.duration} ms`).join(', ') || 'no script attribution'}`).join('; ') : 'no long animation frame overlapped it (time spent off the main thread or between frames)'}`),
    ...(report.frameWake
      ? [`- Latency browser frame wake (a frame asked for 2 ms after an empty one): p50 ${report.frameWake.p50} ms, p95 ${report.frameWake.p95} ms${report.frameWake.pump ? '' : ' (--no-frame-pump: latency figures include the 60 Hz idle wake)'}`]
      : []),
    '',
    ...reportOnlyMarkdown(report),
    '## Memory contract',
    '',
    '| Check | Budget | Measured | Result |',
    '| --- | --- | --- | --- |',
    ...report.memoryBudgets.map((b) =>
      b.skipped
        ? `| ${b.label} | ${b.budget} ${b.unit} | - | skipped |`
        : `| ${b.label} | ${b.budget} ${b.unit} | ${b.value.toFixed(2)} ${b.unit} | ${b.pass ? 'pass' : '**FAIL**'} |`),
    '',
    ...(report.memory
      ? [
        `- GPU: ${report.memory.gpu.working} wall windows working, Grid wall at ${CFG.memory.scale}x scale on SwiftShader; ${report.memory.gpu.layers} drawing layers; worst layer against its clip: ${report.memory.gpu.overdrawLayer || "-"}`,
        `- Leaks: ${report.memory.leak.laps} laps of ${CFG.memory.lapChats + 1} chat switches; after warm-up the heap went ${report.memory.leak.warm.heapMb.toFixed(1)} -> ${report.memory.leak.last.heapMb.toFixed(1)} MB, DOM nodes ${report.memory.leak.warm.nodes} -> ${report.memory.leak.last.nodes}, listeners ${report.memory.leak.warm.listeners} -> ${report.memory.leak.last.listeners}`,
        '',
      ]
      : []),
  ].join('\n');
}

function reportOnlyMarkdown(report) {
  const r = report.reportOnly;
  if (!r || r.rows.every((x) => x.skipped)) return [];
  const fmt = (x) => (x.error ? `error: ${x.error}` : x.skipped ? `skipped (${x.skipped})` : `${Number(x.value).toFixed(x.digits ?? 1)} ${x.unit}`);
  const out = [
    '## Report-only probes (not gating)',
    '',
    'Measured and printed for before/after comparison. No budget applies, and none of these can fail the run.',
    '',
    '| Probe | Measured |',
    '| --- | --- |',
    ...r.rows.filter((x) => !String(x.skipped ?? '').startsWith('not run')).map((x) => `| ${x.label} | ${fmt(x)} |`),
    '',
  ];
  const ok = (x) => x && !x.error;
  if (ok(r.longStream)) out.push(`- Long reply: ${r.longStream.replySourceChars} source characters, ${r.longStream.replyChars} rendered, ${r.longStream.frames} frames in ${r.longStream.seconds.toFixed(1)} s, main thread ${Math.round(r.longStream.busyFraction * 100)}% busy${r.longStream.finishedInTrace ? '' : '; WARNING: the reply had not finished when the trace ended'}`);
  if (ok(r.concurrent)) out.push(`- Chat B finishing: ${r.concurrent.bCompletions} turns of chat B finished during ${r.concurrent.seconds.toFixed(1)} s, ${r.concurrent.frames} frames of chat A${r.concurrent.aStillStreaming ? '' : '; WARNING: chat A finished before the trace ended'}`);
  if (ok(r.idle)) out.push(`- Idle: window visibilityState "${r.idle.visibility ?? '-'}"${r.idle.visibility === 'hidden' ? '' : ' (WARNING: not hidden)'}; agent still streaming at the end: ${r.idle.agentStillStreaming ?? '-'}; windows of ${r.idle.agent?.seconds?.toFixed(1) ?? '-'} s; percent of one core. Server = the Local Web UI process and its children (nekkod), standing in for the desktop's main process.`);
  const st = r.startup;
  if (ok(st) && st.build) {
    out.push(`- Startup: ${st.runs} cold-profile loads; FCP p50 ${st.fcp.p50} ms, interactive p50 ${st.interactive.p50} ms (runs: ${st.perRun.map((x) => `${Math.round(x.fcp)}/${Math.round(x.interactive)}`).join(', ')} ms FCP/interactive); long-task time before interactive p50 ${st.longTaskMs.p50} ms.`);
    out.push(`- Renderer build (apps/desktop/out/renderer): ${st.build.count} JS chunks, ${(st.build.totalBytes / 1024).toFixed(0)} KiB raw, ${(st.build.totalGzipBytes / 1024).toFixed(0)} KiB gzip; CSS ${(st.build.cssBytes / 1024).toFixed(0)} KiB; ${st.loadedJsFiles} JS files (${(st.loadedJsBytes / 1024).toFixed(0)} KiB) loaded by startup.`);
    out.push('', '| Chunk | Bytes | Gzip bytes | Loaded at startup |', '| --- | --- | --- | --- |',
      ...st.build.chunks.slice(0, 15).map((c) => `| ${c.file} | ${c.bytes} | ${c.gzipBytes} | ${c.loadedAtStartup ? 'yes' : 'no'} |`),
      ...(st.build.chunks.length > 15 ? [`| ... ${st.build.chunks.length - 15} smaller chunks, all in perf-report.json | | | |`] : []), '');
  }
  return out.concat('');
}

main()
  .then(async (ok) => {
    await cleanup();
    if (!ok && !flag('report-only')) {
      console.error('[perf] a budget was exceeded');
      process.exit(1);
    }
    process.exit(0);
  })
  .catch(async (e) => {
    console.error('[perf] failed:', e);
    await cleanup();
    process.exit(2);
  });
