// Synthetic renderer-only evidence. No host, user profile, OS input or network.
// The window is hidden, non-focusable and parked off every display.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
app.disableHardwareAcceleration(); // Keep capturePage reliable on hidden Windows surfaces.
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch with running-monitor-integration.cjs');
const base = !!process.env.NEKKO_TEST_REVISION;
const dir = path.join(out, base ? 'before' : 'after');
fs.mkdirSync(dir, { recursive: true });
const profile = fs.mkdtempSync(path.join(dir, 'profile-'));
app.setPath('userData', profile);
app.setPath('sessionData', profile);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const { GifWriter } = require('omggif');
/** Encode RGBA frames as a GIF, with a palette of the frames' most common colors. */
function writeGif(file, frames, width, height, delayCs) {
  const q = (r, g, b) => ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
  const counts = new Map();
  for (const f of frames) for (let i = 0; i < f.length; i += 16) { const k = q(f[i], f[i + 1], f[i + 2]); counts.set(k, (counts.get(k) || 0) + 1); }
  const palette = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 256).map(([k]) => k);
  while (palette.length < 256) palette.push(0);
  const rgb = palette.map(k => (((k >> 10) & 31) << 19) | (((k >> 5) & 31) << 11) | ((k & 31) << 3));
  const nearest = new Map();
  const pick = k => {
    if (nearest.has(k)) return nearest.get(k);
    const r = (k >> 10) & 31, g = (k >> 5) & 31, b = k & 31;
    let best = 0, bestD = Infinity;
    palette.forEach((p, i) => { const d = (((p >> 10) & 31) - r) ** 2 + (((p >> 5) & 31) - g) ** 2 + ((p & 31) - b) ** 2; if (d < bestD) { bestD = d; best = i; } });
    nearest.set(k, best);
    return best;
  };
  const buf = Buffer.alloc(width * height * frames.length * 2 + 1024 * 1024);
  const gif = new GifWriter(buf, width, height, { palette: rgb, loop: 0 });
  for (const f of frames) {
    const idx = new Uint8Array(width * height);
    for (let p = 0; p < idx.length; p++) idx[p] = pick(q(f[p * 4], f[p * 4 + 1], f[p * 4 + 2]));
    gif.addFrame(0, 0, width, height, idx, { delay: delayCs });
  }
  fs.writeFileSync(file, buf.subarray(0, gif.end()));
}
// A value spliced into executeJavaScript, escaped for a script context.
const js = (v) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
app.whenReady().then(async () => {
  const report = { revision: process.env.NEKKO_TEST_REVISION || 'working-tree', checks: [], errors: [], captures: [], blockedNetwork: [] };
  session.defaultSession.webRequest.onBeforeRequest((r, done) => {
    const cancel = !/^(file:|data:|blob:)/.test(r.url);
    if (cancel) report.blockedNetwork.push(r.url);
    done({ cancel });
  });
  session.defaultSession.setPermissionRequestHandler((_c, _p, done) => done(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  const left = Math.min(...screen.getAllDisplays().map(d => d.bounds.x));
  const win = new BrowserWindow({ width: 1440, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: left - 4500, y: -3000, title: 'Isolated Running monitor verification', webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('Fixture took focus'));
  // Parked off every display and never focusable, but painting: transitions (the folds opening) only advance on frames.
  win.showInactive();
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message + (e.lineNumber ? ' @' + e.lineNumber : '')); });
  const run = s => win.webContents.executeJavaScript(s, true);
  const check = async (name, source) => { report.checks.push({ name, passed: !!await run(source) }); };
  const capture = async name => {
    const file = path.join(dir, name + '.png');
    const image = await win.capturePage(undefined, { stayHidden: true, stayAwake: false });
    if (image.isEmpty()) throw Error('Empty capture: ' + name);
    fs.writeFileSync(file, image.toPNG()); report.captures.push({ file, size: image.getSize() });
  };
  try {
    await win.loadFile(path.join(out, 'index.html')); await sleep(1000);
    // The dock slides open; a hidden window paints that slowly, so wait for its full width.
    const dockOpen = async () => { for (let i = 0; i < 40; i++) { if (await run("(document.querySelector('.monitors-dock')?.getBoundingClientRect().width||0)>200")) return; await sleep(250); } report.errors.push('The dock never opened'); };
    const dockShot = async name => {
      await dockOpen(); win.webContents.invalidate(); await sleep(600);
      const r = await run("(()=>{const b=document.querySelector('.monitors-dock').getBoundingClientRect();return {x:Math.floor(b.x),y:Math.floor(b.y),width:Math.ceil(b.width),height:Math.ceil(b.height)}})()");
      const file = path.join(dir, name + '.png');
      const image = await win.capturePage(r, { stayHidden: true, stayAwake: false });
      if (image.isEmpty()) throw Error('Empty capture: ' + name);
      fs.writeFileSync(file, image.toPNG()); report.captures.push({ file, size: image.getSize() });
    };
    for (const theme of ['dark', 'light']) {
      win.setContentSize(1440, 900);
      await run("integration.reset()"); await sleep(2500);
      await run(`document.documentElement.dataset.theme='${theme}'`); await sleep(400);
      await capture(`board-${theme}`);
      if (theme === 'dark') {
        const click = async q => { await run(`document.querySelector(${js(q)}).click()`); await sleep(480); };
        const core = '[data-running-section="nekko"] .running-monitor__summary';
        const agents = '[data-running-section="agents"] .running-monitor__summary';
        await click(core);
        await dockShot(base ? 'core-before' : 'core-after');
        if (!base) {
          const git = '[data-running-core="Git manager"] button';
          await click(git);
          await check('Git details', `document.querySelector('[data-running-core="Git manager"]').innerText.includes('git · 22')`);
          await dockShot('git-open');
          await click(git);
        }
        await click(core);
        await click(agents);
        for (const id of ['chat-a', 'chat-b']) await click(`[data-running-chat="${id}"] .running-monitor__agent`);
        await dockShot(base ? 'work-before' : 'work-after');
        if (!base) {
          await check('Matching simulator only', `!!document.querySelector('[data-running-chat="chat-b"] [data-running-device]') && !document.querySelector('[data-running-chat="chat-a"] [data-running-device]')`);
          await check('Named harness', `document.querySelector('[data-running-chat="chat-a"] [data-running-line="harness"]').innerText.includes('Test harness')`);
        }
        for (const id of ['chat-b', 'chat-a']) await click(`[data-running-chat="${id}"] .running-monitor__agent`);
        await click(agents);
      }
      await dockShot(`dock-${theme}`);
      if (!base) {
        const sel = "[data-monitor=\"running\"]";
        const toggle = async (q) => { await run(`document.querySelector(${js(q)}).click()`); await sleep(500); };
        const bodyHeight = () => run(`Math.round(document.querySelector('${sel}').closest('section').querySelector('.monitors-dock__body').getBoundingClientRect().height)`);
        await check(`${theme}: one Running monitor, no Local models or Automations monitor`, "!!document.querySelector('[data-monitor=\"running\"]')&&!document.querySelector('[data-monitor=\"localModels\"]')&&!document.querySelector('[data-monitor=\"automations\"]')");
        await check(`${theme}: Running sits above Hardware`, "(()=>{const m=[...document.querySelectorAll('[data-monitor]')].map(e=>e.dataset.monitor);return m.indexOf('running')>-1&&m.indexOf('running')<m.indexOf('hardware')})()");
        await check(`${theme}: one line per kind, in order: Nekko, Agents, Local models, Automations, Simulators, Test harnesses, Builds, Browsers`, "[...document.querySelectorAll('[data-running-section]')].map(e=>e.dataset.runningSection).join(',')==='nekko,agents,localModels,automations,simulators,harnesses,builds,browsers'");
        await check(`${theme}: every line starts folded`, "[...document.querySelectorAll('.running-monitor__summary')].every(b=>b.getAttribute('aria-expanded')==='false')");
        await check(`${theme}: the total has no "in all"`, "(()=>{const t=document.querySelector('[data-running-total]').innerText;return t.startsWith('Total')&&!t.includes('in all')})()");
        await check(`${theme}: Agents says how many and what they use, GPU included`, "(()=>{const t=document.querySelector('[data-running-section=\"agents\"] .running-monitor__summary').innerText;return t.includes('Agents')&&t.includes('2')&&t.includes('GB')&&t.includes('GPU')})()");
        await check(`${theme}: the Hardware monitor holds no simulators`, "!document.querySelector('[data-monitor=\"hardware\"] [data-simulator-rows]')");
        await dockShot(`dock-${theme}-folded`);
        const folded = await bodyHeight();
        await toggle('[data-running-section="nekko"] .running-monitor__summary');
        await check(`${theme}: Nekko opens to the app and its service`, "(()=>{const t=document.querySelector('[data-running-section=\"nekko\"]').innerText;return t.includes('App window')&&t.includes('Nekko engine')&&t.includes('Git manager')&&t.includes('Terminals')&&t.includes('Connections')})()");
        await toggle('[data-running-section="agents"] .running-monitor__summary');
        await check(`${theme}: an agent is one line: its chat, its app and what it uses`, "(()=>{const c=document.querySelector('[data-running-chat=\"chat-a\"] .running-monitor__agent');return c.innerText.includes('Immersive artifacts')&&c.innerText.includes('Claude Code')&&c.getAttribute('aria-expanded')==='false'})()");
        await check(`${theme}: the automation's chat is under Automations, not Agents`, "!document.querySelector('[data-running-chat=\"chat-auto\"]')&&document.querySelector('[data-running-section=\"automations\"]').innerText.includes('Nightly tests')");
        await dockShot(`dock-${theme}-agents-open`);
        await toggle('[data-running-chat="chat-a"] .running-monitor__agent');
        await check(`${theme}: an agent opens to its processes, named for what they are`, "(()=>{const n=[...document.querySelectorAll('[data-running-chat=\"chat-a\"] [data-running-line] .running-monitor__name')].map(e=>e.innerText);return n[0]==='Claude Code'&&n[1]==='esbuild'&&n.includes('Chromium (Playwright), headless')&&n.includes('Nekko MCP server')&&n.includes('Shells · 3')})()");
        const opened = await bodyHeight();
        await check(`${theme}: the monitor grew with what opened (${folded}px to ${opened}px)`, `${opened}>${folded}+120`);
        await dockShot(`dock-${theme}-agent-open`);
        await toggle('[data-running-section="agents"] .running-monitor__summary');
        await toggle('[data-running-section="nekko"] .running-monitor__summary');
        for (const k of ['localModels', 'simulators', 'browsers']) await toggle(`[data-running-section="${k}"] .running-monitor__summary`);
        await check(`${theme}: the loaded model has Unload and no Recent list`, "(()=>{const m=document.querySelector('[data-running-section=\"localModels\"]');return !!m.querySelector('[data-local-model-unload=\"qwen3-8b-q4\"]')&&!m.innerText.includes('Recent')})()");
        await check(`${theme}: Browsers lists Playwright's Chromium with its chat`, "(()=>{const b=document.querySelector('[data-running-browser=\"35\"]');return !!b&&b.innerText.includes('Chromium (Playwright)')&&b.innerText.includes('Immersive artifacts')})()");
        await dockShot(`dock-${theme}-kinds-open`);
        for (const k of ['localModels', 'simulators', 'browsers']) await toggle(`[data-running-section="${k}"] .running-monitor__summary`);
        await toggle('[data-running-section="builds"] .running-monitor__summary');
        await check(`${theme}: Builds shows Android, the Gradle and Kotlin daemons with their chat and idle time, and Auto stop`, "(()=>{const b=document.querySelector('[data-running-section=\"builds\"]');const t=b.innerText;return t.includes('Android')&&t.includes('Gradle daemon 9.8.1')&&t.includes('Kotlin compile daemon')&&t.includes('Fix the login redirect')&&t.includes('idle 21 min')&&!!b.querySelector('[data-build-auto-stop] select')})()");
        await dockShot(`dock-${theme}-builds-open`);
        await toggle('[data-running-section="builds"] .running-monitor__summary');
        const closed = await bodyHeight();
        await check(`${theme}: and shrank when they closed (${closed}px, folded ${folded}px)`, `${closed}<=${folded}+2`);
        await check(`${theme}: links and lines wear no box`, "getComputedStyle(document.querySelector('.running-monitor__summary')).borderTopStyle==='none'");
      }
      await check(`${theme}: dock renders`, "!!document.querySelector('.monitors-dock')");
    }
    if (!base) {
      // Nothing but the app running.
      await run("integration.reset({quiet:true})"); await sleep(2500);
      await run("document.documentElement.dataset.theme='dark'"); await sleep(300);
      await dockShot('dock-quiet-dark');
      await check('quiet: only Nekko, and one line saying nothing else runs', "(()=>{const s=[...document.querySelectorAll('[data-running-section]')].map(e=>e.dataset.runningSection).join(',');return s==='nekko'&&!!document.querySelector('[data-running-quiet]')&&!document.querySelector('[data-monitor=\"running\"] [data-simulator-rows]')})()");
      // Hover a process: Stop takes the numbers' place; clicking it stops that process.
      await run("integration.reset()"); await sleep(2500);
      await run("document.documentElement.dataset.theme='dark'"); await sleep(300);
      await run("document.querySelector('[data-running-section=\"agents\"] .running-monitor__summary').click()"); await sleep(400);
      await run("document.querySelector('[data-running-chat=\"chat-a\"] .running-monitor__agent').click()"); await sleep(600);
      win.webContents.sendInputEvent({ type: 'mouseMove', x: 0, y: 0 });
      const pos = await run("(()=>{const r=document.querySelector('[data-running-process=\"34\"]').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()");
      win.webContents.sendInputEvent({ type: 'mouseMove', x: pos.x, y: pos.y }); await sleep(300);
      await check('hover: Stop shows on the hovered process', "getComputedStyle(document.querySelector('[data-running-process=\"34\"] .running-monitor__stop')).opacity==='1'");
      await dockShot('dock-dark-stop-hover');
      await run("document.querySelector('[data-running-process=\"34\"] .running-monitor__stop').focus()");
      await check('keyboard: Stop is focusable and shows when focused', "document.activeElement===document.querySelector('[data-running-process=\"34\"] .running-monitor__stop')");
      await check('keyboard: a folded agent\'s rows are out of the tab order', "document.querySelector('[data-running-chat=\"chat-b\"] .running-fold').inert===true");
      await run("document.querySelector('[data-running-process=\"34\"] .running-monitor__stop').click()"); await sleep(2000);
      await check('stop: the process was asked to stop', "integration.stopped().includes(34)");
      await check('stop: its row is gone after the next read', "!document.querySelector('[data-running-process=\"34\"]')");
      await check('stop: the agent app and its shells offer no Stop', "!document.querySelector('[data-running-chat=\"chat-a\"] [data-running-line=\"app\"] .running-monitor__stop')&&!document.querySelector('[data-running-chat=\"chat-a\"] [data-running-line=\"shells\"] .running-monitor__stop')");
      // The chat behind an agent opens on the wall.
      await run("document.querySelector('[data-running-chat=\"chat-a\"] .running-monitor__open-chat').click()"); await sleep(1500);
      await check('open: the chat is on the wall', "JSON.stringify(integration.state().settings.commandWall.root||{}).includes('chat-a')||!!document.querySelector('[data-pane-ref=\"chat-a\"],[data-session-id=\"chat-a\"]')");
      await capture('chat-opened');
      // Motion: frames of the dock while Agents and one agent open, then close, as a GIF.
      await run("integration.reset()"); await sleep(2500);
      await run("document.documentElement.dataset.theme='dark'"); await sleep(400);
      await dockOpen(); win.webContents.invalidate(); await sleep(400);
      const rect = await run("(()=>{const b=document.querySelector('.monitors-dock').getBoundingClientRect();return {x:Math.floor(b.x),y:Math.floor(b.y),width:Math.ceil(b.width),height:Math.min(760,Math.ceil(b.height))}})()");
      const steps = [[250, '[data-running-section="agents"] .running-monitor__summary'], [900, '[data-running-chat="chat-a"] .running-monitor__agent'], [1900, '[data-running-chat="chat-a"] .running-monitor__agent'], [2500, '[data-running-section="agents"] .running-monitor__summary']];
      const frames = []; let size = null; const t0 = Date.now();
      while (Date.now() - t0 < 3200) {
        const due = steps.filter(([at]) => Date.now() - t0 >= at); steps.splice(0, due.length);
        for (const [, q] of due) await run(`document.querySelector(${js(q)}).click()`);
        win.webContents.invalidate();
        const img = await win.capturePage(rect, { stayHidden: true, stayAwake: false });
        if (!img.isEmpty()) { size = img.getSize(); frames.push(img.toBitmap()); }
        // About 30 frames a second, so the GIF plays at the real speed.
        await sleep(Math.max(0, 33 * frames.length - (Date.now() - t0)));
      }
      const frameMs = Math.round((Date.now() - t0) / Math.max(1, frames.length));
      const usable = frames.filter((f) => f.length === size.width * size.height * 4);
      for (const f of usable) for (let i = 0; i < f.length; i += 4) { const b = f[i]; f[i] = f[i + 2]; f[i + 2] = b; }
      writeGif(path.join(dir, 'running-open-close.gif'), usable, size.width, size.height, Math.max(2, Math.round(frameMs / 10)));
      report.motion = { frames: usable.length, frameMs };
      await check(`motion: recorded ${usable.length} frames, about ${frameMs} ms apart`, `${usable.length >= 20}`);
    }
  } catch (e) { report.errors.push(String(e && e.stack || e)); }
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
  const failed = report.checks.filter(c => !c.passed);
  console.log(JSON.stringify({ checks: report.checks.length, failed, errors: report.errors, blockedNetwork: report.blockedNetwork.length }, null, 2));
  app.exit(failed.length || report.errors.length ? 1 : 0);
});
