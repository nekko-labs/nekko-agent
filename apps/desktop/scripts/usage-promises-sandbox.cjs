// Captures usage-promises-fixture.tsx (Settings > Help improve Nekko Agent) in
// a hidden, off-screen, non-focusable window at 760 px, in Light, and checks
// the promise about local model speeds is shown (after) or absent (before).
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
const label = process.env.NEKKO_TEST_LABEL || 'after';
app.setPath('userData', path.join(out, 'profile'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { label, captures: [], checks: [], errors: [] };
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const minX = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x)), minY = Math.min(...screen.getAllDisplays().map((d) => d.bounds.y));
  const win = new BrowserWindow({ width: 760, height: 520, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: minX - 1700, y: minY - 1100, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await run(`document.documentElement.setAttribute('data-theme', 'light')`);
    for (let i = 0; i < 50 && !(await run(`!!document.querySelector('#usage-reports li')`)); i++) await sleep(100);
    const text = await run(`document.querySelector('[data-usage-promises]').innerText`);
    const shown = text.includes('how fast local models run on your computer');
    if (label === 'after' && !shown) throw new Error('the speed promise is missing');
    if (label === 'before' && shown) throw new Error('before already shows the speed promise');
    report.checks.push(label === 'after' ? 'the promises name settings and local model speeds' : 'before: the old promise');
    const height = Math.min(1200, await run('document.documentElement.scrollHeight'));
    win.setContentSize(760, height);
    await sleep(300);
    win.webContents.invalidate();
    await sleep(150);
    const file = path.join(out, `${label}-usage-promises-light-760.png`);
    fs.writeFileSync(file, (await win.capturePage(undefined, { stayHidden: true })).toPNG());
    report.captures.push(file);
  } catch (e) { report.errors.push(e.stack || String(e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  win.destroy();
  app.exit(report.errors.length ? 1 : 0);
});
