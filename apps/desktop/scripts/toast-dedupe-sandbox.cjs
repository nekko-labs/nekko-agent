// Hidden capture of toast-dedupe-fixture.tsx in a disposable profile.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Use layout-evidence-integration.cjs');
useProfile(app, out);
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  isolate(session);
  const report = { errors: [], checks: {}, captures: [] };
  const win = new BrowserWindow({ width: 420, height: 320, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  try {
    win.on('focus', () => report.errors.push('Window took focus'));
    win.webContents.on('console-message', event => { if (event.level === 'error') report.errors.push(event.message); });
    await win.loadFile(path.join(out, 'index.html'));
    const run = code => win.webContents.executeJavaScript(code);
    for (let i = 0; i < 80 && !await run('!!window.toastFixtureReady'); i++) await sleep(100);
    await sleep(800);
    report.checks.toasts = await run('document.querySelectorAll("[data-toast]").length');
    report.checks.cursor = await run('getComputedStyle(document.querySelector("[data-toast]")).cursor + "/" + getComputedStyle(document.querySelector("[data-toast] button")).cursor');
    report.checks.hidden = !win.isVisible() && !win.isFocused();
    fs.writeFileSync(path.join(out, 'toasts.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG());
    report.captures.push('toasts.png');
  } catch (error) { report.errors.push(String(error.stack || error)); } finally { win.destroy(); }
  console.log(JSON.stringify(report));
  app.exit(report.errors.length ? 1 : 0);
});
