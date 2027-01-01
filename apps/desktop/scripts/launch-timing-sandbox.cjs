// Measures the desktop launch screen with the real renderer build and the real
// preload, in a hidden, off-screen, non-focusable window with an isolated profile.
// Run with Electron against a build directory that holds renderer/ and preload/:
//   NEKKO_TIMING_BUILD=<dir with renderer/ and preload/> NEKKO_TIMING_RUNS=10 \
//   NEKKO_TIMING_OUT=<file.json> electron scripts/launch-timing-sandbox.cjs
// The first launch seeds the profile (saved theme colours) and is not reported;
// the rest are returning-user launches in the same profile.
// Events are recorded inside the page from the first DOM mutation onwards, so
// nothing is missed before the renderer module runs.
const { app, BrowserWindow, screen } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isolate, sleep } = require('./evidence-runtime.cjs');

const build = process.env.NEKKO_TIMING_BUILD;
const runs = Number(process.env.NEKKO_TIMING_RUNS) || 10;
const outFile = process.env.NEKKO_TIMING_OUT;
if (!build || !outFile) throw Error('Set NEKKO_TIMING_BUILD and NEKKO_TIMING_OUT');

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nekko-launch-timing-'));
app.setPath('userData', path.join(profile, 'profile'));

// Recorder: runs before the renderer's own preload, which it then loads unchanged.
const recorderSource = `
(function () {
  var events = [];
  function note(name) {
    events.push([name, Math.round(performance.now())]);
    document.documentElement.setAttribute('data-launch-timing', JSON.stringify(events));
  }
  var cover = null, frame = false, root = false;
  function isCover(n) {
    return n.nodeType === 1 && n.getAttribute('aria-hidden') === 'true' && /2147483646/.test(n.style.zIndex || n.style.cssText);
  }
  var seen = new WeakSet();
  setInterval(function () {
    var host = cover && cover.isConnected ? cover : null;
    if (!host) return;
    var n = 0, t = 0;
    host.querySelectorAll('*').forEach(function (e) { e.getAnimations().forEach(function (a) { n++; t = Math.max(t, a.currentTime || 0); }); });
    note('anim:' + n + ':' + Math.round(t));
  }, 100);
  var obs = new MutationObserver(function (records) {
    if (!cover && document.body) {
      var last = document.body.lastElementChild;
      if (last && isCover(last)) { cover = last; note('cover-added'); }
    }
    if (cover && !cover.isConnected && !seen.has(cover)) { seen.add(cover); note('cover-removed'); }
    if (!root && document.getElementById('root') && document.getElementById('root').childNodes.length) { root = true; note('root-mounted'); }
    if (!frame && document.querySelector('.rail')) { frame = true; note('frame-in-dom'); }
  });
  obs.observe(document, { childList: true, subtree: true });
  window.addEventListener('load', function () { note('load'); });
  document.addEventListener('DOMContentLoaded', function () { note('dom-content-loaded'); });
  note('preload');
  require(${JSON.stringify(path.join(build, 'preload', 'index.js'))});
})();
`;
const recorderPath = path.join(profile, 'recorder-preload.js');
fs.writeFileSync(recorderPath, recorderSource);

// Each run closes its window; keep the app alive until the last run reports.
app.on('window-all-closed', () => {});

app.whenReady().then(async () => {
  isolate(require('electron').session, { devtools: true });
  const minX = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x));
  const minY = Math.min(...screen.getAllDisplays().map((d) => d.bounds.y));
  const results = [];
  const rendererFile = path.join(build, 'renderer', 'index.html');

  for (let i = 0; i <= runs; i++) {
    const started = Date.now();
    const win = new BrowserWindow({
      width: 1280, height: 800, useContentSize: true, show: false, focusable: false, skipTaskbar: true,
      x: minX - 1700, y: minY - 1100,
      backgroundColor: '#0b0c14',
      webPreferences: { preload: recorderPath, sandbox: false, contextIsolation: true, backgroundThrottling: false },
    });
    win.on('focus', () => { results.push({ error: 'took focus' }); });
    win.loadFile(rendererFile).catch(() => {});
    win.showInactive();
    let timing = null;
    let lastShot = -1000;
    for (let t = 0; t < 400; t++) {
      await sleep(50);
      if (win.isDestroyed()) break;
      const raw = await win.webContents.executeJavaScript('document.documentElement.getAttribute("data-launch-timing")').catch(() => null);
      if (!raw) continue;
      const events = JSON.parse(raw);
      if (events.some(([n]) => n === 'cover-removed') && events.some(([n]) => n === 'frame-in-dom')) {
        await sleep(300); // settle: let any late mutation land
        timing = JSON.parse(await win.webContents.executeJavaScript('document.documentElement.getAttribute("data-launch-timing")'));
        break;
      }
    }
    const paint = await win.webContents.executeJavaScript(
      'JSON.stringify(performance.getEntriesByType("paint").map(p => [p.name, Math.round(p.startTime)]))',
    ).catch(() => '[]');
    const ev = (name) => (timing?.find(([n]) => n === name) || [])[1] ?? null;
    if (i > 0) {
      results.push({
        run: i,
        wallMs: Date.now() - started,
        coverAddedMs: ev('cover-added') ?? ev('preload'),
        rootMountedMs: ev('root-mounted'),
        frameInDomMs: ev('frame-in-dom'),
        coverRemovedMs: ev('cover-removed'),
        paint: JSON.parse(paint),
        events: timing,
      });
    }
    win.destroy();
    await sleep(150);
  }

  const measured = results.filter((r) => !r.error);
  fs.writeFileSync(outFile, JSON.stringify({ build, runs, results: measured }, null, 2));
  const med = (key) => {
    const v = measured.map((r) => r[key]).filter((x) => typeof x === 'number').sort((a, b) => a - b);
    return v.length ? v[Math.floor(v.length / 2)] : null;
  };
  console.log(JSON.stringify({ build, runs: measured.length, medianMs: {
    coverAdded: med('coverAddedMs'), rootMounted: med('rootMountedMs'), frameInDom: med('frameInDomMs'), coverRemoved: med('coverRemovedMs'),
  } }));
  app.exit(0);
});
