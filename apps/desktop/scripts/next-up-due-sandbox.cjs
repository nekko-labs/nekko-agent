// Next up tickets with due dates, whose they are, and write-back, with synthetic data only.
// NEKKO_FIXTURE=next-up-due-fixture.tsx NEKKO_SANDBOX=next-up-due-sandbox.cjs node apps/desktop/scripts/chat-search-integration.cjs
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
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nekko-next-up-due-evidence-'));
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
  const setText = (selector, text) => run(`(() => { const el = document.querySelector(${js(selector)}); const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${js(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const panel = () => run('(() => { const r = document.querySelector(".next-up").getBoundingClientRect(); return { x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(r.width), height: Math.ceil(r.height) }; })()');
  const scene = (extra) => ({ nextUp: { show: true, side: 'right', ...extra }, monitors: false });
  try {
    await load(scene({ tab: 'brief' }));
    await save('brief', await panel());
    await load(scene({ tab: 'next' }));
    await run('document.querySelector(\'[data-next-up-section="assigned"]\')?.scrollIntoView({ block: "start" })');
    await sleep(300);
    await save('assigned', await panel());
    if (!baseline) {
      report.checks.order = await run('[...document.querySelectorAll(\'[data-next-up-section="assigned"] .next-up__item-title\')].map(e => e.textContent)');
      report.checks.due = await run('[...document.querySelectorAll(".next-up__due")].map(e => e.textContent)');
      await click('[aria-label="Sources and position"]'); await sleep(300);
      await run('document.querySelector("[data-next-up-menu]")?.scrollTo(0, 9999)');
      await sleep(200);
      await save('menu');
      report.checks.as = await run('[...document.querySelectorAll("[data-next-up-menu] .next-up__source-meta")].map(e => e.textContent)');
      await load(scene({ tab: 'next', writeBack: ['linear', 'floop'] }));
      await run('document.querySelector(\'[data-next-up-section="assigned"]\')?.scrollIntoView({ block: "start" })');
      await click('[aria-label="Comment on NEK-482 Fleet page empty state"]'); await sleep(200);
      await setText('.next-up__comment textarea', 'Empty state copy is in the PR; screenshots attached.');
      await sleep(200);
      await save('comment', await panel());
      await click('[aria-label="Mark #212 Pricing page copy review done in Floop"]'); await sleep(600);
      report.checks.afterDone = await run('[...document.querySelectorAll(\'[data-next-up-section="assigned"] .next-up__item-title\')].map(e => e.textContent)');
      await save('marked-done', await panel());
    }
  } catch (error) { report.errors.push(error.stack || String(error)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  app.exit(report.errors.length ? 1 : 0);
}).catch(e => { console.error(e); app.exit(1); });
process.on('exit', () => { try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 }); } catch { /* best effort */ } });
