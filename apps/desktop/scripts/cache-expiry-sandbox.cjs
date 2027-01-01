// Hidden, off-screen, non-focusable capture of cache-expiry-fixture.tsx. Run through
// layout-evidence-integration.cjs with NEKKO_LAYOUT_FIXTURE=cache-expiry-fixture.tsx
// and NEKKO_LAYOUT_SANDBOX=cache-expiry-sandbox.cjs.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Use layout-evidence-integration.cjs');
useProfile(app, out);
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('force-device-scale-factor', '1');
const report = { checks: [], captures: [], errors: [] };
app.whenReady().then(async () => {
  isolate(session, { devtools: true });
  const win = new BrowserWindow({ width: 1280, height: 1000, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -5000, y: -5000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('Window took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message); });
  const run = (source) => win.webContents.executeJavaScript(source, true);
  const shot = async (name) => { await sleep(500); win.webContents.invalidate(); await sleep(200); const file = path.join(out, name + '.png'); fs.writeFileSync(file, (await win.capturePage(undefined, { stayHidden: true })).toPNG()); report.captures.push(file); };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 60 && !(await run('!!window.cacheFixtureReady')); i++) await sleep(200);
    await sleep(400);
    assert.match(await run("document.querySelector('[data-cache-chip=warm]').textContent"), /cache 3:\d\d/);
    assert.match(await run("document.querySelector('[data-cache-chip=ending]').textContent"), /cache 0:\d\d/);
    assert.equal(await run("document.querySelectorAll('[data-cache-expired]').length"), 2);
    assert.equal(await run("[...document.querySelectorAll('[data-cache-expired]')].map(n => n.querySelectorAll('button').length).join()"), '2,0');
    report.checks.push('Warm and last-minute chips count down; the long expired chat offers two ways on, the short one none');
    await shot('cache-expiry-wide');
    win.setContentSize(420, 1500); await sleep(400);
    const overflow = await run('document.documentElement.scrollWidth > document.documentElement.clientWidth');
    assert.equal(overflow, false, 'No horizontal overflow at 420px');
    report.checks.push('No horizontal overflow at 420px');
    await shot('cache-expiry-narrow');
    assert.equal(win.isVisible(), false);
    report.checks.push('Window stayed hidden');
  } catch (error) { report.errors.push(String(error.stack || error)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  win.destroy();
  app.quit();
  app.on('will-quit', () => { fs.rmSync(path.join(out, 'profile'), { recursive: true, force: true }); });
  process.exitCode = report.errors.length ? 1 : 0;
});
