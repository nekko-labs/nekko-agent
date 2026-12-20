// "Like this feature?" and Request a connector evidence, with synthetic data only.
// NEKKO_FIXTURE=feature-feedback-fixture.tsx NEKKO_SANDBOX=feature-feedback-sandbox.cjs node apps/desktop/scripts/chat-search-integration.cjs
// Add NEKKO_TEST_REVISION=<base> for "before".
// Hidden, off-screen, non-focusable window, isolated profile, network blocked.
const { app, BrowserWindow, session, screen } = require('electron');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const writeGif = require('./evidence-gif.cjs');
const os = require('node:os');
const path = require('node:path');
const js = (v) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const source = process.env.NEKKO_INTEGRATION_OUT;
assert(source, 'Launch through chat-search-integration.cjs');
const baseline = process.env.NEKKO_TEST_REVISION;
const phase = baseline ? 'before' : 'after';
const revision = execFileSync('git', ['rev-parse', '--verify', `${baseline || 'HEAD'}^{commit}`], { encoding: 'utf8', windowsHide: true }).trim();
const out = path.join(source, `${phase}-${revision.slice(0, 9)}`);
fs.mkdirSync(out, { recursive: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nekko-feature-feedback-evidence-'));
app.setPath('userData', profile);
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('force-device-scale-factor', '1');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const report = { phase, revision, captures: [], checks: {}, errors: [] };
const W = 1280, H = 780;

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const displays = screen.getAllDisplays().map(d => d.bounds);
  const x = Math.min(...displays.map(b => b.x)) - 2400, y = Math.min(...displays.map(b => b.y)) - 1800;
  const win = new BrowserWindow({ x, y, width: W, height: H, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('show', () => report.errors.push('Window showed'));
  win.on('focus', () => report.errors.push('Window took focus'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const run = script => win.webContents.executeJavaScript(script, true);
  const frame = async (rect) => {
    assert(!win.isVisible() && !win.isFocused());
    await run('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    win.webContents.invalidate();
    await win.capturePage(rect, { stayHidden: true });
    win.webContents.invalidate();
    return (await win.capturePage(rect, { stayHidden: true })).toPNG();
  };
  const save = async (name, rect) => {
    const file = path.join(out, `${name}-${phase}.png`);
    fs.writeFileSync(file, await frame(rect));
    report.captures.push(file);
  };
  const load = async (scene) => {
    await win.loadURL('about:blank');
    await win.loadFile(path.join(source, 'index.html'));
    await run(`localStorage.setItem('fixture.scene', ${js(JSON.stringify(scene))})`);
    await win.loadFile(path.join(source, 'index.html'));
    for (let i = 0; i < 60 && !await run('!!document.querySelector("[data-wall-toolbar]")'); i++) await sleep(100);
    await sleep(700);
  };
  const click = (selector) => run(`(() => { const el = document.querySelector(${js(selector)}); if (!el) return false; el.click(); return true; })()`);
  const clickText = (text) => run(`(() => { const el = [...document.querySelectorAll('button')].find(b => b.textContent === ${js(text)}); if (!el) return false; el.click(); return true; })()`);
  const panel = { x: W - 420, y: 0, width: 420, height: H };
  const setText = (selector, text) => run(`(() => { const el = document.querySelector(${js(selector)}); const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${js(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  try {
    await load({ view: 'panel' });
    await save('panel-todos', panel);
    if (!baseline) {
      // The thumb's pop and the card rising, frame by frame.
      const frames = [await frame(panel)];
      await click('[data-thumb="up"]');
      for (let i = 0; i < 14; i++) { frames.push(await frame(panel)); await sleep(25); }
      await sleep(300); frames.push(await frame(panel));
      const gif = path.join(out, `thumb-motion-${phase}.gif`);
      writeGif(gif, frames, 5);
      report.captures.push(gif);
      await run(`[...document.querySelectorAll('.feature-feedback__reason')].find(l => l.textContent === 'Easy to use').querySelector('input').click()`);
      await run(`[...document.querySelectorAll('.feature-feedback__reason')].find(l => l.textContent === 'Looks nice').querySelector('input').click()`);
      await setText('.feature-feedback__note', 'Checking things off here is quicker than my old list.');
      await sleep(200);
      await save('feedback-asking', panel);
      report.checks.card = await run('!!document.querySelector(".feature-feedback__card")');
      report.checks.consentWhileOff = await run('document.querySelector(".feature-feedback__consent")?.textContent ?? null');
      await clickText('Send'); await sleep(500);
      await save('feedback-thanks', panel);
      report.checks.thanks = await run('document.querySelector(".feature-feedback__thanks")?.textContent');
      await sleep(2600);
      await save('feedback-gone', panel);
      report.checks.goneAfterSend = await run('!document.querySelector("[data-feature-feedback]")');
      // Reports on: no line about them.
      await load({ view: 'panel', reports: true });
      await click('[data-thumb="up"]'); await sleep(400);
      await save('feedback-asking-reports-on', panel);
      report.checks.consentWhileOn = await run('document.querySelector(".feature-feedback__consent")?.textContent ?? null');
    }
    await load({ view: 'connectors' });
    await run('document.querySelector("[data-connector-request]")?.scrollIntoView({ block: "center" })');
    await sleep(300);
    await save('connectors-request');
    if (!baseline) {
      await clickText('Fill in a form'); await sleep(300);
      await setText('.connector-request__form input', 'TickTick');
      await run(`[...document.querySelectorAll('.connector-request__form label')].find(l => l.textContent === 'Read my tasks or to-dos').querySelector('input').click()`);
      await run('document.querySelector(".connector-request__form")?.scrollIntoView({ block: "center" })');
      await sleep(300);
      await save('connectors-request-form');
      report.checks.form = await run('!!document.querySelector(".connector-request__form")');
    }
  } catch (error) { report.errors.push(error.stack || String(error)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  app.exit(report.errors.length ? 1 : 0);
}).catch(e => { console.error(e); app.exit(1); });
process.on('exit', () => { try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 }); } catch { /* best effort */ } });
