// Mode panel stills: the three columns, and Read other chats locked while incognito (#5227), synthetic records only.
// NEKKO_FIXTURE=mode-panel-columns-fixture.tsx NEKKO_SANDBOX=mode-panel-columns-sandbox.cjs node apps/desktop/scripts/chat-search-integration.cjs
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
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nekko-mode-panel-columns-'));
app.setPath('userData', profile);
app.dock?.hide();
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('force-device-scale-factor', '2');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// A value spliced into executeJavaScript, escaped so it can never close the script.
const js = (v) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const report = { phase, revision, captures: [], errors: [] };

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  const displays = screen.getAllDisplays().map(d => d.bounds);
  const x = Math.min(...displays.map(b => b.x)) - 2400;
  const y = Math.min(...displays.map(b => b.y)) - 1800;
  const win = new BrowserWindow({ x, y, width: 1180, height: 760, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('Window took focus'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); });
  const run = script => win.webContents.executeJavaScript(script);
  const background = () => {
    const bounds = win.getBounds();
    // Offscreen rendering: the window is never shown, so where macOS places it does not matter.
    const state = { bounds, focused: win.isFocused(), focusable: win.isFocusable(), visible: win.isVisible() };
    assert(!state.focused && !state.focusable && !state.visible, JSON.stringify(state));
    return state;
  };
  const rect = selector => run(`(() => { const r = document.querySelector(${js(selector)}).getBoundingClientRect(); return { x: Math.floor(r.left), y: Math.floor(r.top), width: Math.ceil(r.width), height: Math.ceil(r.height) }; })()`);
  const pad = (r, p) => ({ x: Math.max(0, r.x - p), y: Math.max(0, r.y - p), width: r.width + 2 * p, height: r.height + 2 * p });
  const capture = async area => {
    background();
    win.webContents.invalidate();
    await sleep(120);
    const image = await win.capturePage(area, { stayHidden: true, stayAwake: false });
    assert(!image.isEmpty(), 'Empty renderer capture');
    return image.toPNG();
  };
  const save = (name, buffer) => {
    const file = path.join(out, `${name}-${phase}-${revision.slice(0, 9)}.png`);
    fs.writeFileSync(file, buffer);
    report.captures.push(file);
  };
  try {
    background();
    await win.loadFile(path.join(source, 'index.html'));
    for (let i = 0; i < 75 && !await run(`!!document.querySelector('[data-saved-mode]')`); i++) await sleep(80);
    await sleep(600);
    report.background = background();
    // Each column's rows, top to bottom, as text: what moved where.
    const columns = () => run(`Object.fromEntries([...document.querySelectorAll('.mode-col')].map(c => [c.getAttribute('aria-label'), [...c.querySelectorAll(':scope > .mode-sec, :scope > .mode-row, :scope > div > .mode-row, :scope > button.mode-row')].map(r => (r.querySelector('.mode-t') || r).textContent.trim().slice(0, 40))]))`);
    report.columns = await columns();
    save('mode-panel', await capture(pad(await rect('[data-mode-panel]'), 8)));
    // Incognito on: Read other chats shows off and locked, without its own choice being written.
    await run(`document.querySelector('[aria-label="Incognito"][role="switch"]').click(), true`);
    await sleep(400);
    report.readOtherChatsWhileIncognito = await run(`(() => { const r = document.querySelector('[data-read-other-chats]'); return r ? { disabled: r.classList.contains('is-disabled'), checked: r.querySelector('[role="switch"]').getAttribute('aria-checked') } : null; })()`);
    report.writes = await run(`JSON.stringify(window.fixtureWrites)`);
    save('mode-panel-incognito', await capture(pad(await rect('[data-mode-panel]'), 8)));
  } catch (error) { report.errors.push(error.stack || String(error)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  win.destroy();
  await session.defaultSession.closeAllConnections();
  process.exitCode = report.errors.length ? 1 : 0;
  app.quit();
}).catch(e => { console.error(e); process.exitCode = 1; app.quit(); });
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} });
