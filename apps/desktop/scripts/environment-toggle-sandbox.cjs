// Matched Environment menu stills: the folder list, the list after tapping a
// second folder, and the repository list loading and loaded. Synthetic data only.
// NEKKO_FIXTURE=environment-toggle-fixture.tsx NEKKO_SANDBOX=environment-toggle-sandbox.cjs node apps/desktop/scripts/chat-search-integration.cjs
// Add NEKKO_TEST_REVISION=<base> for the before captures.
const { app, BrowserWindow, session, screen } = require('electron');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const source = process.env.NEKKO_INTEGRATION_OUT;
assert(source, 'Launch through chat-search-integration.cjs');
const baseline = process.env.NEKKO_TEST_REVISION;
const phase = baseline ? 'before' : 'after';
const revision = execFileSync('git', ['rev-parse', '--verify', `${baseline || 'HEAD'}^{commit}`], { encoding: 'utf8', windowsHide: true }).trim();
const out = path.join(source, `${phase}-${revision.slice(0, 9)}`);
fs.mkdirSync(out, { recursive: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nekko-env-evidence-'));
app.setPath('userData', profile);
app.dock?.hide();
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('force-device-scale-factor', '2');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const report = { phase, revision, captures: [], errors: [], states: {} };
const crop = { x: 0, y: 140, width: 360, height: 460 };

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  const displays = screen.getAllDisplays().map(d => d.bounds);
  const x = Math.min(...displays.map(b => b.x)) - 2200;
  const y = Math.min(...displays.map(b => b.y)) - 1800;
  const win = new BrowserWindow({ x, y, width: 360, height: 600, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('show', () => { report.errors.push('Window showed'); win.hide(); });
  win.on('focus', () => report.errors.push('Window took focus'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); });
  const run = script => win.webContents.executeJavaScript(script);
  const background = () => {
    const bounds = win.getBounds();
    const state = { bounds, visible: win.isVisible(), focused: win.isFocused(), focusable: win.isFocusable() };
    assert(!state.visible && !state.focused && !state.focusable, JSON.stringify(state));
    assert(displays.every(d => bounds.x + bounds.width <= d.x || bounds.x >= d.x + d.width || bounds.y + bounds.height <= d.y || bounds.y >= d.y + d.height), JSON.stringify(state));
    return state;
  };
  const save = async name => {
    background();
    // A hidden window paints lazily: wait for two frames past the change, then
    // capture twice and keep the second, so the shot is never a frame behind.
    await run('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    win.webContents.invalidate();
    await sleep(250);
    await win.capturePage(crop, { stayHidden: true, stayAwake: false });
    win.webContents.invalidate();
    await sleep(250);
    const image = await win.capturePage(crop, { stayHidden: true, stayAwake: false });
    assert(!image.isEmpty(), 'Empty renderer capture');
    const file = path.join(out, `environment-${name}-${phase}.png`);
    fs.writeFileSync(file, image.toPNG());
    report.captures.push(file);
  };
  const click = selector => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const clickText = (selector, text) => run(`[...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.textContent.includes(${JSON.stringify(text)})).click()`);
  const menuState = () => run(`(() => {
    const m = document.querySelector('[aria-label="Environment"][role="menu"]');
    return { open: !!m, checked: m ? [...m.querySelectorAll('[aria-checked="true"]')].map(e => e.textContent.trim()) : [] };
  })()`);
  const opener = '[data-fixture-composer] button';

  try {
    background();
    await win.loadFile(path.join(source, 'index.html'));
    for (let i = 0; i < 75 && !await run(`!!document.querySelector(${JSON.stringify(opener)})`); i++) await sleep(80);
    await sleep(400);
    await click(opener);
    await sleep(250);
    report.states.opened = await menuState();
    await save('1-list');

    await clickText('[role="menu"] button', 'shared-ui');
    await sleep(400);
    report.states.afterToggle = await menuState();
    await save('2-after-tapping-shared-ui');

    if (!baseline) {
      // Focusing a supporting folder's row shows its "Make main" action.
      await run(`[...document.querySelectorAll('[role="menu"] [role="menuitemcheckbox"]')].find(e => e.textContent.includes('shared-ui')).focus()`);
      await sleep(150);
      report.states.makeMain = await run(`!!document.querySelector('[aria-label="Make shared-ui the main folder"]')?.offsetWidth`);
      await save('2b-make-main-on-focus');
      await run('document.activeElement.blur()');
    }
    if (!report.states.afterToggle.open) { await click(opener); await sleep(250); }
    await clickText('[role="menu"] button', 'Add repository');
    await sleep(250);
    report.states.loadingText = await run(`document.querySelector('[role="dialog"]')?.textContent ?? ''`);
    await save('3-repos-loading');
    await run('window.releaseRepos()');
    await sleep(400);
    report.states.loaded = await run(`[...document.querySelectorAll('[role="option"]')].map(e => [e.textContent.trim(), e.getAttribute('aria-selected')])`);
    await save('4-repos-loaded');
  } catch (error) { report.errors.push(error.stack || String(error)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  app.exit(report.errors.length ? 1 : 0);
}).catch(e => { console.error(e); app.exit(1); });
process.on('exit', () => { try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 }); } catch { /* Chromium may still hold a file; the OS temp dir clears it. */ } });
