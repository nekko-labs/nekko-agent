// Real Chromium/Electron renderer, isolated from the user profile and the network.
// Hidden, off-screen and non-focusable; captures with capturePage({ stayHidden: true }).
// Shoots the Strategy row, checks that hovering it plays the leading icon's motion once,
// then steps that motion's clock to record its frames as a GIF.
const { app, BrowserWindow, session, screen } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through strategy-icon-integration.cjs');
const modules = process.env.NEKKO_TEST_MODULES;
const { PNG } = require(path.join(modules, 'pngjs'));
const { GifWriter } = require(path.join(modules, 'omggif'));
const motionEnd = Number(process.env.NEKKO_MOTION_END || 1);
app.setPath('userData', fs.mkdtempSync(path.join(out, 'profile-')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ZOOM = 3;

// Palette from the frames' own most common colours (a fixed cube washes pale tints out).
function writeGif(file, frames, delayCs) {
  const counts = new Map();
  for (const f of frames) for (let i = 0; i < f.data.length; i += 4) {
    const k = (f.data[i] << 16) | (f.data[i + 1] << 8) | f.data[i + 2];
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  const palette = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 256).map(([k]) => k);
  while (palette.length < 256) palette.push(0);
  const cache = new Map();
  const nearest = (k) => {
    if (cache.has(k)) return cache.get(k);
    let best = 0; let bestD = Infinity;
    for (let p = 0; p < palette.length; p++) {
      const c = palette[p];
      const d = ((c >> 16) - (k >> 16)) ** 2 + (((c >> 8) & 255) - ((k >> 8) & 255)) ** 2 + ((c & 255) - (k & 255)) ** 2;
      if (d < bestD) { bestD = d; best = p; }
    }
    cache.set(k, best);
    return best;
  };
  const { width, height } = frames[0];
  const buf = Buffer.alloc(width * height * frames.length * 2 + 4096);
  const gif = new GifWriter(buf, width, height, { palette, loop: 0 });
  for (const f of frames) {
    const idx = new Uint8Array(width * height);
    for (let i = 0, j = 0; i < f.data.length; i += 4, j++) idx[j] = nearest((f.data[i] << 16) | (f.data[i + 1] << 8) | f.data[i + 2]);
    gif.addFrame(0, 0, width, height, idx, { delay: delayCs });
  }
  fs.writeFileSync(file, buf.subarray(0, gif.end()));
}

app.whenReady().then(async () => {
  const report = { captures: [], checks: [], errors: [] };
  session.defaultSession.webRequest.onBeforeRequest((req, done) => done({ cancel: !/^(file:|data:|blob:)/.test(req.url) }));
  session.defaultSession.setPermissionRequestHandler((_c, _p, done) => done(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  const displays = screen.getAllDisplays().map((d) => d.bounds);
  const x = Math.min(...displays.map((d) => d.x));
  const y = Math.min(...displays.map((d) => d.y));
  const win = new BrowserWindow({ width: 1500, height: 400, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: x - 3000, y: y - 1600, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('Fixture took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message.slice(0, 600)); });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const run = (source) => win.webContents.executeJavaScript(source, true);
  const wait = async (source) => { for (let i = 0; i < 80; i++) { if (await run(source)) return; await sleep(100); } throw Error(`Timed out: ${source}`); };
  const ok = (cond, message) => { assert(cond, message); report.checks.push(message); };
  const rowRect = async () => {
    const r = await run(`(() => { const r = document.querySelector('main').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);
    return { x: Math.floor(r.x * ZOOM), y: Math.floor(r.y * ZOOM), width: Math.ceil(r.width * ZOOM), height: Math.ceil(r.height * ZOOM) };
  };
  const capture = async () => {
    win.webContents.invalidate();
    await run('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    await sleep(120);
    const img = await win.capturePage(await rowRect(), { stayHidden: true });
    assert(!img.isEmpty(), 'Empty capture');
    return img;
  };
  try {
    const bounds = win.getBounds();
    assert(!win.isVisible() && !win.isFocused() && !win.isFocusable() && bounds.x + bounds.width < x && bounds.y + bounds.height < y, 'Fixture must start hidden, non-focusable, and off display');
    report.background = { bounds, visible: win.isVisible(), focused: win.isFocused(), focusable: win.isFocusable() };
    await win.loadFile(path.join(out, 'index.html'));
    await wait('!!window.fixture');
    win.webContents.setZoomFactor(ZOOM);
    await run('fixture.mount()');
    await wait("!!document.querySelector('[data-turn-strategy] [data-gf-icon]')");
    const icon = await run("document.querySelector('[data-turn-strategy] button > [data-gf-icon]').dataset.gfIcon");
    report.icon = icon;
    ok(Boolean(icon), `The Strategy row leads with the ${icon} icon`);

    const still = await capture();
    fs.writeFileSync(path.join(out, 'strategy-row.png'), still.toPNG());
    report.captures.push({ name: 'strategy-row', size: still.getSize() });

    // Real renderer hover (not OS input) must start the icon's one-shot motion.
    const svg = "document.querySelector('[data-turn-strategy] button > [data-gf-icon] .gf-icon-motion')";
    ok(await run(`!!${svg} && ${svg}.animationsPaused()`), 'The icon rests paused before hover');
    const box = await run("(() => { const r = document.querySelector('[data-turn-strategy] button').getBoundingClientRect(); return { x: r.x + 6, y: r.y + r.height / 2 }; })()");
    win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(box.x * ZOOM), y: Math.round(box.y * ZOOM) });
    await sleep(300);
    ok(await run(`!${svg}.animationsPaused() && ${svg}.getCurrentTime() > 0`), 'Hovering the row plays the icon motion');
    await sleep(Math.ceil(motionEnd * 1000) + 600);
    ok(await run(`${svg}.animationsPaused() && ${svg}.getCurrentTime() === 0`), 'The motion plays once and rests');
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 1400 * ZOOM, y: 380 });

    // Step the motion's own clock for an even, deterministic recording.
    const frames = [];
    const steps = Math.round(motionEnd / 0.04);
    for (let i = 0; i <= steps + 8; i++) {
      const t = Math.min(i * 0.04, motionEnd);
      await run(`${svg}.pauseAnimations(); ${svg}.setCurrentTime(${t}); true`);
      const img = await capture();
      frames.push(PNG.sync.read(img.toPNG()));
    }
    await run(`${svg}.setCurrentTime(0); true`);
    writeGif(path.join(out, 'strategy-row-hover.gif'), frames, 4);
    report.captures.push({ name: 'strategy-row-hover.gif', frames: frames.length });
    ok(report.errors.length === 0, 'No renderer errors');
  } catch (e) {
    report.failure = String(e.stack || e);
    process.exitCode = 1;
  } finally {
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    win.destroy();
    app.exit(process.exitCode || 0);
  }
});
