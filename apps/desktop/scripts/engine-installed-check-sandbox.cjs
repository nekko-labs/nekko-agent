// Hidden capture of the engine update status rows in a disposable profile.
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
  const win = new BrowserWindow({ width: 1000, height: 340, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false, zoomFactor: 2 } });
  try {
    win.on('focus', () => report.errors.push('Window took focus'));
    win.webContents.on('console-message', event => { if (event.level === 'error') report.errors.push(event.message); });
    await win.loadFile(path.join(out, 'index.html'));
    const run = code => win.webContents.executeJavaScript(code);
    for (let i = 0; i < 80 && !await run('!!window.engineFixtureReady'); i++) await sleep(100);
    await sleep(500);
    report.checks.rendered = await run('document.querySelectorAll("[data-engine-update-status] button").length === 3');
    report.checks.hidden = !win.isVisible() && !win.isFocused();
    fs.writeFileSync(path.join(out, 'engine-installed.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG());
    report.captures.push('engine-installed.png');
  } catch (error) { report.errors.push(String(error.stack || error)); } finally { win.destroy(); }
  console.log(JSON.stringify(report, null, 2));
  app.exit(report.errors.length || Object.values(report.checks).some(value => !value) ? 1 : 0);
});
