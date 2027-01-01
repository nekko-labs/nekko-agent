// Hidden motion and restore check for the immersive view (#4004): on a
// Multi-agent wall with both panels open and resized, opening a design beside
// an agent, then the in-agent browser, should give that agent the screen
// (Single agent, both panels away) in one smooth motion, and closing it should
// put back the layout, the panels and every size. Since #4928 a code file and a
// folder beside an agent do the same.
//
// Every frame of each transition is sampled (panel and window boxes) and
// checked for jitter: a box that moves back on itself, or jumps most of its
// travel in one frame. Launch through layout-evidence-integration.cjs with
// NEKKO_LAYOUT_SANDBOX=immersive-view-sandbox.cjs. Offscreen rendering: the
// window is never shown, focused or placed over a display; every network
// request is cancelled and host files are never read (readFile is stubbed).
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Use layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'immersive-profile'));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const report = { source: process.env.NEKKO_TEST_SOURCE || 'worktree', checks: {}, timelines: {}, jitter: {}, captures: [], errors: [] };
const check = (name, ok, detail) => { report.checks[name] = detail === undefined ? !!ok : { ok: !!ok, detail }; if (!ok) process.exitCode = 1; };

const DESIGN = 'C:/demo/app/nekko-designs/pricing-design.html';
// A code file: since #4928 it takes the screen like a design does.
const CODE = 'C:/demo/app/src/server.ts';
const code = Array.from({ length: 120 }, (_, i) => `export function handler${i}(req: Request): Response { return new Response('route ${i}'); }`).join('\n');
const design = `<!doctype html><html><head><style>body{margin:0;font-family:system-ui,sans-serif;background:#0f172a;color:#e2e8f0}
nav{display:flex;justify-content:space-between;padding:28px 64px;font-weight:600}.hero{padding:72px 64px 40px}.hero h1{font-size:56px;margin:0 0 16px}
.tiers{display:grid;grid-template-columns:repeat(3,1fr);gap:24px;padding:24px 64px}.tier{background:#1e293b;border-radius:18px;padding:28px;font-size:18px}.tier b{display:block;font-size:40px;margin:12px 0}</style></head>
<body><nav><span>Acme Cloud</span><span>Pricing · Docs · Sign in</span></nav><section class="hero"><h1>Simple pricing for every team</h1><p>Start free, scale when you need to.</p></section>
<section class="tiers"><div class="tier">Starter<b>$0</b>For side projects</div><div class="tier">Team<b>$24</b>Per seat, per month</div><div class="tier">Scale<b>Custom</b>For large orgs</div></section>
${Array.from({ length: 60 }, (_, i) => `<p style="padding:0 64px">Row ${i + 1}</p>`).join('')}</body></html>`;

// A Multi-agent wall: two agents side by side at an uneven 62/38 split, the Agents panel open, Monitors open.
const WALL = {
  layout: { mode: 'grid', cols: 3, rows: 2, fixedGrid: false },
  dock: { side: 'right', show: true, simpleShow: true, monitors: { hardware: true, localModels: false, utilization: true, budget: false, automations: false }, minimized: {} },
  hero: 'a', root: { id: 'split_1', dir: 'row', sizes: [0.62, 0.38], children: [{ id: 'pane_1', kind: 'chat', refId: 'a', zone: 'Zone 1' }, { id: 'pane_2', kind: 'chat', refId: 'b', zone: 'Zone 2' }] },
  agentPanel: { show: true }, zones: true, zonesIntro: true, activeZone: 'pane_1', watermark: Date.now(), autoAdd: false,
};

// Boxes on screen (transforms included) of the panels, the windows and a companion, every frame for `ms` after `action`.
const SAMPLE = (action, ms) => `new Promise((resolve) => {
  const frames = []; const t0 = performance.now();
  // Why a frame was slow: the Long Animation Frames the transition produced (script, style and layout, paint).
  const loaf = [];
  const lo = typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes?.includes('long-animation-frame') ? new PerformanceObserver((l) => { for (const e of l.getEntries()) loaf.push({ at: +(e.startTime - t0).toFixed(1), ms: +e.duration.toFixed(1), block: +e.blockingDuration.toFixed(1), script: +e.scripts.reduce((n, s) => n + s.duration, 0).toFixed(1), layout: e.styleAndLayoutStart ? +(e.startTime + e.duration - e.styleAndLayoutStart).toFixed(1) : 0, render: e.renderStart ? +(e.startTime + e.duration - e.renderStart).toFixed(1) : 0, top: e.scripts.slice().sort((x, y) => y.duration - x.duration).slice(0, 3).map((s) => (s.invoker || s.sourceFunctionName) + '@' + (s.sourceURL || '').split('/').pop() + ':' + s.sourceCharPosition + ' ' + s.duration.toFixed(0) + 'ms') }); }) : null;
  lo?.observe({ type: 'long-animation-frame' });
  const box = (el) => { if (!el || !el.getClientRects().length) return null; const r = el.getBoundingClientRect(); return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) }; };
  // What each frame paints: sampled in rAF, then sampled again, replacing it,
  // from a ResizeObserver made after the wall's own. Within a frame rAF runs
  // before the observers, and the wall's observer re-renders it for the
  // stage's new size; this one is called after that, before paint.
  let frame = -1;
  const ro = new ResizeObserver(() => { if (frame >= 0) frames[frame] = take(frames[frame].t); });
  for (const el of document.querySelectorAll('.command-wall-layout, .command-wall-stage, .wall-column')) ro.observe(el);
  const tick = () => {
    const t = +(performance.now() - t0).toFixed(1);
    frames.push(take(t)); frame = frames.length - 1;
    if (t < ${ms}) requestAnimationFrame(tick); else { ro.disconnect(); setTimeout(() => { lo?.disconnect(); frames.loaf = loaf; resolve({ frames, loaf }); }, 50); }
  };
  const take = (t) => {
    const windows = {};
    for (const el of document.querySelectorAll('.command-wall-window[data-wall-pane]')) { if (el.hasAttribute('data-wall-parked')) continue; const b = box(el); if (b) windows[el.dataset.gridCell] = b; }
    return { t, agents: box(document.querySelector('.wall-agents-presence')), dock: box(document.querySelector('.monitors-dock')), windows, companion: box(document.querySelector('.command-wall-companion')), frame: { ws: box(document.querySelector('.wall-workspace')), aw: box(document.querySelector('.wall-agent-workspace')), col: box(document.querySelector('.wall-column')), wall: box(document.querySelector('.command-wall-layout')), stage: box(document.querySelector('.command-wall-stage')) }, layout: document.querySelector('[data-command-wall]')?.dataset.wallLayout };
  };
  ${action}; requestAnimationFrame(tick);
})`;

// Settled state: what the screen shows and what is saved.
const STATE = `(() => {
  const r = (el) => { if (!el || !el.getClientRects().length) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }; };
  const windows = {};
  for (const el of document.querySelectorAll('.command-wall-window[data-wall-pane]')) if (!el.hasAttribute('data-wall-parked') && el.getClientRects().length) windows[el.dataset.gridCell] = r(el);
  const saved = JSON.parse(localStorage.getItem('nekko.commandWall') || 'null');
  return {
    layout: document.querySelector('[data-command-wall]')?.dataset.wallLayout,
    agents: r(document.querySelector('.wall-agents-presence')), agentsOpen: document.querySelector('.wall-agents-presence')?.dataset.panelOpen ?? null,
    dock: r(document.querySelector('.monitors-dock')), dockOpen: document.querySelector('.monitors-dock')?.dataset.panelOpen ?? null,
    sidebarWidth: localStorage.getItem('nekko.wsSidebarWidth'),
    windows, companions: [...document.querySelectorAll('.command-wall-companion')].map(e => e.dataset.companionKind),
    gutter: !!document.querySelector('[title="Comment on this line"]'),
    saved: saved && { mode: saved.layout?.mode, agents: saved.agentPanel?.show, dock: saved.dock?.show, sizes: saved.root?.sizes, hero: saved.hero },
  };
})()`;

/**
 * Jitter in one series of numbers: a reversal is a frame moving against the
 * series' overall direction by more than 1.5px (layout rounds to whole and
 * half pixels as transitions end); a jump is one frame covering over 60% of
 * the whole travel (a snap, not a motion).
 */
function jitter(series) {
  const v = series.filter(n => typeof n === 'number');
  if (v.length < 2) return { travel: 0, reversals: 0, maxStep: 0, jumps: 0, steps: 0 };
  const travel = v.at(-1) - v[0];
  const dir = Math.sign(travel);
  let reversals = 0, maxStep = 0, steps = 0;
  for (let i = 1; i < v.length; i++) {
    const d = v[i] - v[i - 1];
    if (Math.abs(d) > 0.5) steps++;
    if (dir !== 0 && Math.sign(d) === -dir && Math.abs(d) > 1.5) reversals++;
    maxStep = Math.max(maxStep, Math.abs(d));
  }
  return { from: v[0], to: v.at(-1), travel: +travel.toFixed(1), reversals, maxStep: +maxStep.toFixed(1), jumps: Math.abs(travel) > 8 && maxStep > Math.abs(travel) * 0.6 ? 1 : 0, steps };
}

function analyse(name, frames) {
  const dts = frames.slice(1).map((f, i) => f.t - frames[i].t);
  const series = {
    'agents.x+w': frames.map(f => f.agents ? f.agents.x + f.agents.w : 0),
    'dock.x': frames.map(f => f.dock ? f.dock.x : null),
    // As seen: the part of the dock inside the board (a takeover slides it out past the edge before it goes).
    'dock.w': frames.map(f => f.dock ? Math.max(0, Math.min(f.dock.x + f.dock.w, f.frame.ws ? f.frame.ws.x + f.frame.ws.w : Infinity) - Math.max(f.dock.x, f.frame.ws ? f.frame.ws.x : -Infinity)) : 0),
  };
  const cells = new Set(frames.flatMap(f => Object.keys(f.windows)));
  // Each window's four edges; a companion's outer edge is its window's, so only its divider (left edge) is its own.
  // Edges as seen: a panel sliding away over the wall (a takeover, #4928) covers the window's edge under it.
  for (const c of cells) {
    series[`${c}.x`] = frames.map(f => f.windows[c] && Math.max(f.windows[c].x, f.agents && f.agents.x < f.windows[c].x ? f.agents.x + f.agents.w : -Infinity));
    series[`${c}.y`] = frames.map(f => f.windows[c]?.y);
    // The right edge as seen: the wall clips a window sliding past its own edge, and the Monitors panel covers it.
    series[`${c}.right`] = frames.map(f => f.windows[c] && Math.min(f.windows[c].x + f.windows[c].w, f.frame.wall ? f.frame.wall.x + f.frame.wall.w : Infinity, f.dock && f.dock.x > f.windows[c].x ? f.dock.x : Infinity));
    series[`${c}.bottom`] = frames.map(f => f.windows[c] && f.windows[c].y + f.windows[c].h);
  }
  series['companion.x'] = frames.map(f => f.companion?.x);
  // Frames in which a window on show changed size: each lays the window's whole content out again.
  let resizeFrames = 0;
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1].windows, b = frames[i].windows;
    if (Object.keys(b).some(c => a[c] && (Math.abs(a[c].w - b[c].w) > 0.5 || Math.abs(a[c].h - b[c].h) > 0.5))) resizeFrames++;
  }
  const result = { resizeFrames, frames: frames.length, maxFrameMs: +Math.max(...dts).toFixed(1), longFrames: dts.filter(d => d > 34).length, layouts: [...new Set(frames.map(f => f.layout))], series: {} };
  for (const [k, s] of Object.entries(series)) { const j = jitter(s); if (j.travel || j.reversals || j.jumps) result.series[k] = j; }
  result.reversals = Object.values(result.series).reduce((n, j) => n + j.reversals, 0);
  result.jumps = Object.entries(result.series).filter(([, j]) => j.jumps).map(([k]) => k);
  report.jitter[name] = result;
  return result;
}

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:|about:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ width: 1440, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.webContents.setFrameRate(60);
  const run = code => win.webContents.executeJavaScript(code, true);
  win.on('focus', () => report.errors.push('Window received focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const capture = async name => {
    if (win.isVisible() || win.isFocused()) report.errors.push(`${name}: window visible or focused`);
    win.webContents.invalidate();
    await wait(300);
    const file = path.join(out, `${name}.png`);
    fs.writeFileSync(file, (await win.capturePage(undefined, { stayHidden: true })).toPNG());
    report.captures.push(file);
  };
  const stubs = `(() => {
    const f = window.layoutFixture;
    const files = { ${JSON.stringify(DESIGN)}: ${JSON.stringify(design)}, ${JSON.stringify(CODE)}: ${JSON.stringify(code)} };
    window.nekkoPreview = { open: async () => {} };
    f.bridge.readFile = async p => files[p] != null ? { content: files[p], binary: false, truncated: false } : { content: '', binary: false, truncated: false };
    f.bridge.listDir = async d => Object.keys(files).filter(p => p.slice(0, p.lastIndexOf('/')) === d.replace(/[/]+$/, '')).map(p => ({ name: p.split('/').pop(), path: p, dir: false }));
    f.bridge.listComments = async () => [];
    // Close the first companion of a kind beside an agent, the way its close button does.
    f.closeCompanion = kind => {
      const s = f.store.getState();
      for (const w of s.workspaces) { const stack = [w.root]; while (stack.length) { const n = stack.pop(); if (!n) continue; if (n.children) stack.push(...n.children); else if (n.kind === kind) { s.closePane(n.id); return n.id; } } }
      return null;
    };
  })()`;
  // NEKKO_IMMERSIVE_RECORD=1: every frame the page paints (offscreen
  // rendering hands each one over), kept at half size for a GIF.
  let reel = null;
  win.webContents.on('paint', (_e, _dirty, image) => { if (reel) reel.push({ t: Date.now(), png: image.resize({ width: 720 }).toPNG() }); });
  const record = async (name, steps) => {
    win.webContents.invalidate(); await wait(200);
    reel = [{ t: Date.now(), png: (await win.capturePage(undefined, { stayHidden: true })).resize({ width: 720 }).toPNG() }];
    for (const [code, hold] of steps) { await run(code); await wait(hold); }
    const frames = reel; reel = null;
    frames.push({ t: Date.now(), png: frames.at(-1).png });
    // Each frame shows until the next one painted; the first and last hold a moment.
    const delays = frames.map((f, i) => Math.max(2, Math.round(((frames[i + 1]?.t ?? f.t + 900) - f.t) / 10)));
    delays[0] = Math.max(delays[0], 60);
    const file = path.join(out, `${name}.gif`);
    require('./evidence-gif.cjs')(file, frames.map(f => f.png), delays);
    report.captures.push(file);
    report.recordings = { ...report.recordings, [name]: frames.length };
  };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await run(`localStorage.setItem('fixture.commandWall', ${JSON.stringify(JSON.stringify(WALL))}); localStorage.setItem('nekko.commandWall', ${JSON.stringify(JSON.stringify(WALL))}); localStorage.setItem('nekko.wsSidebarWidth', '300'); localStorage.setItem('nekko.chatMode', 'expert');`);
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 80 && !await run('!!window.layoutFixture && document.querySelectorAll(".command-wall-window[data-wall-pane]").length >= 2'); i++) await wait(100);
    await run(stubs);
    await wait(1500);
    // Resize Monitors off its default (two steps wider) so restoring it is a real check.
    await run(`(() => { const s = document.querySelector('.monitors-dock__resize'); for (let i = 0; i < 2; i++) s?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); })()`);
    await wait(600);
    if (process.env.NEKKO_IMMERSIVE_RECORD) {
      const store = 'window.layoutFixture.store.getState()';
      await record('immersive-design', [[`${store}.openFilePane(${JSON.stringify(DESIGN)}, 'b')`, 1300], [`window.layoutFixture.closeCompanion('file')`, 1000]]);
      await record('immersive-code', [[`${store}.openFilePane(${JSON.stringify(CODE)}, 'b')`, 1300], [`window.layoutFixture.closeCompanion('file')`, 1000]]);
      await record('immersive-browser', [[`${store}.openCompanion('b', 'browser')`, 1300], [`window.layoutFixture.closeCompanion('browser')`, 1000]]);
      await record('agents-panel-toggle', [[`document.querySelector('[aria-label="Hide the agent panel"]')?.click()`, 800], [`document.querySelector('[aria-label="Show the agent panel"]')?.click()`, 800]]);
      throw new Error('recorded');
    }
    const before = await run(STATE);
    report.before = before;
    check('starts-multi-agent-with-both-panels', before.layout === 'grid' && before.agentsOpen === 'true' && before.dockOpen === 'true' && Object.keys(before.windows).length === 2, before);
    await capture('1-before');

    // 1. A design beside agent b.
    report.timelines.designOpen = await run(SAMPLE(`window.layoutFixture.store.getState().openFilePane(${JSON.stringify(DESIGN)}, 'b')`, 900));
    await wait(1200);
    const open = await run(STATE);
    report.designOpen = open;
    check('design-takes-the-screen', open.layout === 'focus' && open.agentsOpen === null && (open.dockOpen === null || open.dockOpen === 'false') && open.companions.includes('file') && Object.keys(open.windows).join() === 'chat:b', open);
    check('design-has-no-line-numbers', !open.gutter);
    check('saved-wall-untouched-while-immersed', open.saved?.mode === 'grid' && open.saved?.agents === true && open.saved?.dock === true && JSON.stringify(open.saved?.sizes) === JSON.stringify(before.saved?.sizes), open.saved);
    await capture('2-design-open');
    report.timelines.designClose = await run(SAMPLE(`window.layoutFixture.closeCompanion('file')`, 900));
    await wait(1200);
    const closed = await run(STATE);
    report.designClosed = closed;
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    check('design-close-restores-layout-and-panels', closed.layout === 'grid' && closed.agentsOpen === 'true' && closed.dockOpen === 'true', closed);
    check('design-close-restores-sizes', same(closed.agents, before.agents) && same(closed.dock, before.dock) && same(closed.windows, before.windows) && closed.sidebarWidth === before.sidebarWidth, { before: [before.agents, before.dock, before.windows], after: [closed.agents, closed.dock, closed.windows] });
    await capture('3-design-closed');

    // 2. The in-agent browser beside agent b.
    report.timelines.browserOpen = await run(SAMPLE(`window.layoutFixture.store.getState().openCompanion('b', 'browser')`, 900));
    await wait(1200);
    const browser = await run(STATE);
    report.browserOpen = browser;
    check('browser-takes-the-screen', browser.layout === 'focus' && browser.agentsOpen === null && browser.companions.includes('browser'), browser);
    await capture('4-browser-open');
    report.timelines.browserClose = await run(SAMPLE(`window.layoutFixture.closeCompanion('browser')`, 900));
    await wait(1200);
    const browserClosed = await run(STATE);
    check('browser-close-restores-everything', browserClosed.layout === 'grid' && same(browserClosed.agents, before.agents) && same(browserClosed.dock, before.dock) && same(browserClosed.windows, before.windows), browserClosed);

    // 2b. A code file beside agent b (#4928): the same as a design.
    report.timelines.codeOpen = await run(SAMPLE(`window.layoutFixture.store.getState().openFilePane(${JSON.stringify(CODE)}, 'b')`, 900));
    await wait(1200);
    const codeOpen = await run(STATE);
    report.codeOpen = codeOpen;
    check('code-takes-the-screen', codeOpen.layout === 'focus' && codeOpen.agentsOpen === null && codeOpen.companions.includes('file') && Object.keys(codeOpen.windows).join() === 'chat:b', codeOpen);
    check('code-raises-no-notice', !(await run(`!!document.querySelector('.command-wall-notice')`)));
    report.timelines.codeClose = await run(SAMPLE(`window.layoutFixture.closeCompanion('file')`, 900));
    await wait(1200);
    const codeClosed = await run(STATE);
    check('code-close-restores-everything', codeClosed.layout === 'grid' && same(codeClosed.agents, before.agents) && same(codeClosed.dock, before.dock) && same(codeClosed.windows, before.windows), codeClosed);

    // 3. A folder beside the agent takes the screen too (#4928).
    await run(`window.layoutFixture.store.getState().openCompanion('b', 'files')`);
    await wait(1200);
    const folder = await run(STATE);
    check('folder-takes-the-screen', folder.layout === 'focus' && folder.agentsOpen === null && folder.companions.includes('files'), folder);
    await capture('5-folder-open');
    await run(`window.layoutFixture.closeCompanion('files')`);
    await wait(1200);
    const folderClosed = await run(STATE);
    check('folder-close-restores-everything', folderClosed.layout === 'grid' && same(folderClosed.agents, before.agents) && same(folderClosed.dock, before.dock) && same(folderClosed.windows, before.windows), folderClosed);

    // 3b. Two side windows: closing one keeps the screen, closing the last gives it back (#4928).
    await run(`window.layoutFixture.store.getState().openFilePane(${JSON.stringify(CODE)}, 'b')`);
    await wait(600);
    await run(`window.layoutFixture.store.getState().openCompanion('b', 'browser')`);
    await wait(900);
    await run(`window.layoutFixture.closeCompanion('browser')`);
    await wait(900);
    const one = await run(STATE);
    check('one-of-two-closed-keeps-the-screen', one.layout === 'focus' && one.agentsOpen === null && one.companions.includes('file'), one);
    await run(`window.layoutFixture.closeCompanion('file')`);
    await wait(1200);
    const none = await run(STATE);
    check('last-closed-gives-it-back', none.layout === 'grid' && same(none.agents, before.agents) && same(none.dock, before.dock) && same(none.windows, before.windows), none);

    // 4. A panel opened on purpose while immersed stays open; closing puts the rest back.
    await run(`window.layoutFixture.store.getState().openFilePane(${JSON.stringify(DESIGN)}, 'b')`);
    await wait(1000);
    await run(`document.querySelector('[aria-label="Show the monitors panel"]')?.click()`);
    await wait(800);
    const peek = await run(STATE);
    check('monitors-opened-while-immersed', peek.layout === 'focus' && peek.dockOpen === 'true' && peek.agentsOpen === null, peek);
    await run(`window.layoutFixture.closeCompanion('file')`);
    await wait(1000);
    const after = await run(STATE);
    check('restored-after-peek', after.layout === 'grid' && after.agentsOpen === 'true' && after.dockOpen === 'true' && same(after.windows, before.windows), after);

    // 5. The panels' own show/hide on a Multi-agent wall, which the same motion fixes touch.
    const click = label => `document.querySelector('[aria-label="${label}"]')?.click()`;
    report.timelines.agentsHide = await run(SAMPLE(click('Hide the agent panel'), 700)); await wait(500);
    report.timelines.agentsShow = await run(SAMPLE(click('Show the agent panel'), 700)); await wait(500);
    report.timelines.monitorsHide = await run(SAMPLE(click('Hide the monitors panel'), 700)); await wait(500);
    report.timelines.monitorsShow = await run(SAMPLE(click('Show the monitors panel'), 700)); await wait(500);
    const toggled = await run(STATE);
    check('panel-toggles-end-where-they-started', toggled.layout === 'grid' && same(toggled.agents, before.agents) && same(toggled.dock, before.dock) && same(toggled.windows, before.windows), toggled);

    for (const [name, sample] of Object.entries(report.timelines)) { report.loaf = { ...report.loaf, [name]: sample.loaf }; report.timelines[name] = sample.frames; analyse(name, sample.frames); }
    for (const [name, j] of Object.entries(report.jitter)) check(`${name}-no-jitter`, j.reversals === 0 && j.jumps.length === 0, { reversals: j.reversals, jumps: j.jumps, maxFrameMs: j.maxFrameMs, longFrames: j.longFrames });
  } catch (e) { if (String(e && e.message) !== 'recorded') { report.errors.push(String(e && e.stack || e)); process.exitCode = 1; } }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 1));
  console.log(JSON.stringify({ checks: report.checks, jitter: Object.fromEntries(Object.entries(report.jitter).map(([k, j]) => [k, { frames: j.frames, resizeFrames: j.resizeFrames, maxFrameMs: j.maxFrameMs, longFrames: j.longFrames, reversals: j.reversals, jumps: j.jumps, layouts: j.layouts }])), errors: report.errors.slice(0, 10) }, null, 1));
  win.destroy();
  app.exit(process.exitCode || 0);
});
