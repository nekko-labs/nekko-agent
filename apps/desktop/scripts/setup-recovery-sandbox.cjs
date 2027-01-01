// First-run setup when things go wrong, in the real app on a fresh install (onboarding-evidence-fixture.tsx):
// Tab stays in setup, and a save that fails keeps the page and says so. Hidden, non-focusable, no network or real data.
// NEKKO_TEST_LABEL=before records what main does, without failing on it.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
// JSON.stringify leaves <, >, / and U+2028/2029 raw; escape them before splicing into evaluated code.
const js = (v) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const out = outputDir();
useProfile(app, out);
const before = (process.env.NEKKO_TEST_LABEL || '').includes('before');
app.whenReady().then(async () => {
  isolate(session, { devtools: true });
  const win = new BrowserWindow({ width: 900, height: 600, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const report = { errors: [], checks: {}, captures: [] };
  win.on('show', () => report.errors.push('Window became visible'));
  win.on('focus', () => report.errors.push('Window took focus'));
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const cdp = (m, p) => win.webContents.debugger.sendCommand(m, p);
  const shot = async (name) => { await run("document.querySelectorAll('[aria-label=Dismiss]').forEach((b) => b.click()); true"); win.webContents.invalidate(); await sleep(700); win.webContents.invalidate(); await sleep(200); const f = path.join(out, `${name}.png`); fs.writeFileSync(f, (await win.capturePage(undefined, { stayHidden: true })).toPNG()); report.captures.push(f); };
  const press = (text) => run(`(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === ${js(text)}); b?.click(); return !!b; })()`);
  const page = () => run("document.querySelector('[role=dialog] section')?.getAttribute('aria-label')");
  const check = (name, ok) => { report.checks[name] = ok; if (!ok && !before) report.errors.push(name); };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    win.webContents.debugger.attach();
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
    for (let i = 0; i < 100 && !(await run("!!document.querySelector('[data-testid=\"Nekko Agent setup\"] .setup-welcome')")); i++) await sleep(100);
    await sleep(1000);
    const stops = [];
    for (let i = 0; i < 30; i++) {
      await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
      stops.push(await run("(() => { const e = document.activeElement; const where = e.closest('[data-testid=\"Nekko Agent setup\"]') ? 'setup' : e === document.body ? 'page' : e.closest('main, .contents, nav') ? 'behind' : 'window bars'; return where + ': ' + (e.getAttribute('aria-label') || e.textContent || e.tagName).trim().slice(0, 40); })()"));
    }
    report.checks.tabStops = [...new Set(stops)];
    check('Tab reaches setup', stops.some((s) => s.startsWith('setup')));
    check('Tab never reaches what setup covers', !stops.some((s) => s.startsWith('behind')));
    await run("window.__save = window.nekko.updateSettings; window.nekko.updateSettings = async () => { throw new Error('disk full'); }; true");
    await press('Let’s go');
    await shot('1-save-failed');
    check('a failed save stays on Hello', (await page()) === 'Hello');
    check('and says so', await run("!!document.querySelector('[data-setup-error][role=alert]')"));
    check('the message and button are in view', await run("(() => { const r = document.querySelector('[data-setup-error]')?.getBoundingClientRect(); const b = document.querySelector('[data-testid=setup-intro-footer] button')?.getBoundingClientRect(); return !!r && r.top >= 0 && b.bottom <= innerHeight; })()"));
    await run('window.nekko.updateSettings = window.__save; true');
    await press('Let’s go');
    await sleep(500);
    check('the next try moves on', (await page()) !== 'Hello' && !(await run("!!document.querySelector('[data-setup-error]')")));
    await run("window.nekko.updateSettings = async () => { throw new Error('disk full'); }; true");
    await press('Next');
    await sleep(300);
    check('Next says so too', await run("!!document.querySelector('[data-testid=setup-nav] [data-setup-error]')"));
    await shot('2-you-save-failed');
    report.success = report.errors.length === 0;
  } catch (e) { report.errors.push(String(e.stack || e)); report.success = false; }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  app.exit(report.success ? 0 : 1);
});
