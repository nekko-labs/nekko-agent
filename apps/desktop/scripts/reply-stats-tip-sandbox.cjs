// Synthetic reply stats tip evidence: hovers the measurements line. No host, network, user profile or OS input.
// NEKKO_TEST_REVISION=<rev> captures matching before evidence.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Launch through chat-search-integration.cjs');
const before = !!process.env.NEKKO_TEST_REVISION;
const dir = path.join(out, before ? 'before' : 'after');
fs.mkdirSync(dir, { recursive: true });
useProfile(app, dir, { sessionData: true });

app.whenReady().then(async () => {
  isolate(session);
  const left = Math.min(...screen.getAllDisplays().map(d => d.bounds.x));
  const win = new BrowserWindow({
    width: 760, height: 460, useContentSize: true, show: false, focusable: false, skipTaskbar: true,
    x: left - 3000, y: -2000, title: 'Synthetic reply stats tip verification',
    webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  const report = { checks: [], errors: [] };
  win.on('focus', () => report.errors.push('Fixture took focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push('console: ' + e.message.slice(0, 300)); });
  const run = source => win.webContents.executeJavaScript(source, true);
  const check = (name, ok) => report.checks.push({ name, passed: !!ok });
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 50 && !(await run('!!document.querySelector("[data-turn-stats]")')); i++) await sleep(200);
    await sleep(400);
    const box = await run(`(() => { const r = document.querySelector('[data-turn-stats]').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
    win.webContents.sendInputEvent({ type: 'mouseMove', x: box.x, y: box.y });
    for (let i = 0; i < 20 && !(await run('!!document.querySelector(".hover-tip")')); i++) await sleep(100);
    await sleep(400);
    // A hidden window paints only when asked: drive frames so the tip's fade runs.
    for (let i = 0; i < 20; i++) { win.webContents.invalidate(); await run('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))'); await sleep(50); }
    report.tip = await run(`(() => { const t = document.querySelector('.hover-tip'); if (!t) return null; const r = t.getBoundingClientRect(); const cs = getComputedStyle(t); return { r: [r.left, r.top, r.width, r.height].map(Math.round), opacity: cs.opacity, vis: cs.visibility, cls: t.className }; })()`);
    check('the tip shows on hover', await run('!!document.querySelector(".hover-tip")'));
    if (!before) {
      const rows = await run('[...document.querySelectorAll("[data-turn-stats-detail] > li")].map(li => [!!li.querySelector("svg"), li.textContent])');
      check('one row per measurement', rows.length === 6);
      check('each row leads with an icon', rows.every(r => r[0]));
    }
    check('the tip is visible', report.tip && Number(report.tip.opacity) > 0.9);
    win.webContents.invalidate();
    await win.capturePage(undefined, { stayHidden: true, stayAwake: false });
    fs.writeFileSync(path.join(dir, 'reply-stats-tip.png'), (await win.capturePage(undefined, { stayHidden: true, stayAwake: false })).toPNG());
  } catch (e) {
    report.errors.push(String(e && e.stack || e));
  }
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  const failed = report.errors.length || report.checks.some(c => !c.passed);
  win.destroy();
  app.exit(failed ? 1 : 0);
});
