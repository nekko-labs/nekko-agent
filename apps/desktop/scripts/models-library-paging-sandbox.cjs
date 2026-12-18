// The Models page with a 20-variant family: its section shows 12 rows and a
// Show more button, and Show more reveals the rest (#5238). Hidden isolated
// Electron window that never takes focus; network-free synthetic bridge.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Run through layout-evidence-integration.cjs');
const profile = path.join(out, 'profile');
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.whenReady().then(async () => {
  isolate(session);
  const win = new BrowserWindow({ width: 900, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -12000, y: -12000, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  const report = { checks: [], errors: [] };
  win.on('focus', () => report.errors.push('Unexpected window focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message); });
  const run = (code) => win.webContents.executeJavaScript(code, true);
  const check = (name, passed) => { report.checks.push({ name, passed: !!passed }); };
  const shot = async (name) => { win.webContents.invalidate(); await sleep(400); fs.writeFileSync(path.join(out, name + '.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG()); };
  const rows = 'document.querySelectorAll("[data-library-row]").length';
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await sleep(1200);
    // Open the family so its variant section renders.
    await run(`document.querySelector('[data-model-family]')?.click()`);
    await sleep(1500);
    const before = await run(rows);
    check('the section shows 12 rows before Show more', before === 12);
    check('a Show more button is there', await run('!!document.querySelector("[data-model-library-more]")'));
    await shot('models-library-paging-before');
    await run(`document.querySelector('[data-model-library-more]')?.click()`);
    await sleep(400);
    const after = await run(rows);
    check('Show more reveals the rest', after === 20);
    await run(`document.querySelector('[data-library-row]')?.scrollIntoView({ block: 'end' })`);
    await sleep(300);
    await shot('models-library-paging-after');
  } catch (e) {
    report.errors.push(String(e));
  }
  fs.writeFileSync(path.join(out, 'models-library-paging.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report.checks.map((c) => `${c.passed ? 'ok' : 'FAIL'} ${c.name}`)), report.errors.length ? report.errors : '');
  app.exit(0);
});