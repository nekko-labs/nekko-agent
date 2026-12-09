const { app, BrowserWindow, screen, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through models-steps-integration.cjs');
app.setPath('userData', fs.mkdtempSync(path.join(out, 'profile-')));
const log = (m) => fs.appendFileSync(path.join(out, 'log.txt'), `${m}
`);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
log('start');
app.whenReady().then(async () => {
  log('ready');
    const report = { errors: [], checks: [], captures: [] };
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const displays = screen.getAllDisplays().map((d) => d.bounds);
  const x = Math.min(...displays.map((d) => d.x)), y = Math.min(...displays.map((d) => d.y));
  const win = new BrowserWindow({ x: x - 3000, y: y - 2000, width: 1280, height: 860, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('show', () => report.errors.push('Window became visible'));
  win.on('focus', () => report.errors.push('Window took focus'));
  win.webContents.on('console-message', (e) => { if ((e.level ?? e) === 'error') report.errors.push(String(e.message ?? '')); });
  const run = (js) => win.webContents.executeJavaScript(js);
  const wait = async (js) => { for (let i = 0; i < 100; i++) { if (await run(js)) return; await delay(50); } throw new Error(`Timed out: ${js}`); };
  const shot = async (name) => { log(`shot ${name}`);  await delay(500); const f = path.join(out, `${name}.png`); fs.writeFileSync(f, (await win.capturePage(undefined, { stayHidden: true })).toPNG()); report.captures.push(f); };
  const button = (text) => `[...document.querySelectorAll('button')].find(b=>b.textContent.trim().startsWith(${JSON.stringify(text)}))`;
  const open = async (s) => { log(`open ${s}`);  await win.loadFile(path.join(out, 'index.html'), { query: { s } }); await wait("!!document.querySelector('[data-models-step]')"); await delay(300); };
  try {
    await open('found');
    win.webContents.debugger.attach();
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await shot('1-local-found');
    assert(await run("document.body.textContent.includes('Found on this computer') && document.body.textContent.includes('4 of 4 ticked')")); report.checks.push('found first, all ticked');
    await run(`${button('Next')}.click(); true`); await wait("!!document.querySelector('[data-models-step=cloud]')"); await shot('2-cloud');
    await open('fresh'); await shot('3-local-fresh');
    await open('modest'); await shot('4-local-modest');
    assert(await run("!!document.querySelector('[data-modest-note]')")); report.checks.push('modest note');
    await open('cloud-modest'); await shot('5-cloud-modest');
    await open('setup'); await shot('6-setting-up');
    assert(await run("document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')") === '45'); report.checks.push('real progress');
    await run(`${button('Keep going')}.click(); true`); await wait("!!document.querySelector('[data-models-step=ready]')"); await shot('7-ready');
    assert(await run("!!document.querySelector('[data-start-on]')")); report.checks.push('start-on choice with both kinds');
    report.success = report.errors.length === 0;
  } catch (e) { report.errors.push(String(e.stack || e)); report.success = false; }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  app.exit(report.success ? 0 : 1);
});
