// Mode panel stills for a new chat on a local model that never chose an approach (#4764), synthetic records only.
// NEKKO_FIXTURE=local-code-mode-fixture.tsx NEKKO_SANDBOX=local-code-mode-sandbox.cjs node apps/desktop/scripts/chat-search-integration.cjs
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
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nekko-local-code-mode-'));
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
  const win = new BrowserWindow({ x, y, width: 1180, height: 760, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('Window took focus'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); });
  const run = script => win.webContents.executeJavaScript(script);
  const background = () => {
    const bounds = win.getBounds();
    const state = { bounds, focused: win.isFocused(), focusable: win.isFocusable() };
    assert(!state.focused && !state.focusable, JSON.stringify(state));
    assert(displays.every(d => bounds.x + bounds.width <= d.x || bounds.x >= d.x + d.width || bounds.y + bounds.height <= d.y || bounds.y >= d.y + d.height), JSON.stringify(state));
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
  const state = () => run(`(() => {
    const row = document.querySelector('[data-code-mode-row]');
    const sw = row.querySelector('[role="switch"]');
    return { checked: sw.getAttribute('aria-checked'), disabled: sw.disabled, text: row.textContent.trim(), tip: row.querySelector('[data-hover-tip]')?.getAttribute('data-hover-tip') ?? null, writes: window.fixtureWrites };
  })()`);

  try {
    background();
    await win.loadFile(path.join(source, 'index.html'));
    win.showInactive();
    for (let i = 0; i < 75 && !await run(`!!document.querySelector('[data-code-mode-row] [role="switch"]')`); i++) await sleep(80);
    await sleep(600);
    report.background = background();
    report.initial = await state();
    // Before: unset meant the tool list everywhere. After: a local model defaults to code mode.
    assert.equal(report.initial.checked, baseline ? 'false' : 'true');
    assert.equal(report.initial.disabled, false);
    const panel = pad(await rect('[data-mode-panel]'), 8);
    save('mode-panel', await capture(panel));
    const approach = pad(await rect('[data-code-mode-row]'), 10);
    save('code-mode-row', await capture(approach));
    // The tip, opened the way a pointer does.
    await run(`document.querySelector('[data-code-mode-docs]').dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))`);
    await sleep(900);
    report.tipShown = await run(`[...document.querySelectorAll('[role="tooltip"]')].map(e => e.textContent.trim())`);
    if (report.tipShown.length) {
      const tip = await rect('[role="tooltip"]');
      const right = Math.max(panel.x + panel.width, tip.x + tip.width + 8), bottom = Math.max(panel.y + panel.height, tip.y + tip.height + 8);
      save('code-mode-tip', await capture({ x: panel.x, y: panel.y, width: right - panel.x, height: bottom - panel.y }));
    }
    await run(`document.querySelector('[data-code-mode-docs]').dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' }))`);
    await sleep(300);
    if (!baseline) {
      // Turning the default off records the tool list on the chat, and it sticks.
      await run(`document.querySelector('[data-code-mode-row] [role="switch"]').click()`);
      await sleep(400);
      report.afterOff = await state();
      assert.equal(report.afterOff.checked, 'false');
      assert.deepEqual(report.afterOff.writes, [['options', 'q4local', { toolApproach: 'list' }]]);
      save('code-mode-row-turned-off', await capture(approach));
    }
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
