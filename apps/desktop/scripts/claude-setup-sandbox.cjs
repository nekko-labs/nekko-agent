// Claude setup wizard: another account in its own Claude Code folder, and
// API connection names. Real renderer controls, synthetic bridge, hidden
// isolated Electron window.
const { app, BrowserWindow, session } = require('electron');
// Capture: NEKKO_LAYOUT_FIXTURE=claude-setup-fixture.tsx NEKKO_LAYOUT_SANDBOX=claude-setup-sandbox.cjs
//   node apps/desktop/scripts/layout-evidence-integration.cjs (NEKKO_TEST_LABEL=before for the base).
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Use layout-evidence-integration.cjs');
const before = process.env.NEKKO_TEST_LABEL === 'before';
const profile = path.join(out, 'profile');
app.disableHardwareAcceleration();
app.setPath('userData', profile);
app.setPath('sessionData', profile);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const js = value => JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((r, done) => done({ cancel: !/^(file:|data:|blob:)/.test(r.url) }));
  session.defaultSession.setPermissionRequestHandler((_c, _p, done) => done(false));
  const win = new BrowserWindow({ width: 660, height: 880, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -12000, y: -12000, title: 'Claude setup verification (synthetic)', webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  const report = { checks: [], errors: [], background: { visible: win.isVisible(), focusable: win.isFocusable() } };
  win.on('focus', () => report.errors.push('Unexpected window focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); });
  const run = code => win.webContents.executeJavaScript(code, true);
  const check = (name, passed) => { report.checks.push({ name, passed: !!passed }); if (!passed) throw Error(name); };
  const click = async text => { await run(`(() => { const b = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${js(text)}); if (!b || b.disabled) throw Error('Missing enabled button'); b.click(); })()`); await sleep(200); };
  // A hidden window's capture ignores scroll, so grow it to the whole page for each shot.
  const shot = async name => {
    win.setContentSize(660, Math.min(4000, await run('document.documentElement.scrollHeight')));
    await sleep(300);
    fs.writeFileSync(path.join(out, name + '.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG());
    win.setContentSize(660, 880);
    await sleep(100);
  };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await sleep(700);
    await run('window.integration.show("subscription")'); await sleep(700);
    // Two subscription accounts are connected, so the wizard signs the next one in to a fresh folder, with no name to type.
    if (!before) {
      check('another account gets a fresh folder', await run('document.body.innerText.includes("Sign in to another account")'));
      check('setup has not launched a terminal', await run('!window.integration.calls.some(c => c.terminal)'));
    }
    await shot('subscription-another');
    if (!before) {
      await click('Sign in with Claude'); await sleep(300);
      check('sign-in runs in its own Claude Code folder', await run('window.integration.calls.some(c => c.terminal?.claudeAccount === "account-2")'));
      check('the wizard waits for the browser', await run('document.body.innerText.includes("Finish in your browser")'));
    }
    await run('window.integration.show("api")'); await sleep(400);
    await run(`(() => { const b = [...document.querySelectorAll('[role="radio"]')].find(b => b.textContent.includes('API key or cloud')); b?.click(); })()`);
    await sleep(200); await click('Continue'); await sleep(200); await click('Continue'); await sleep(400);
    await shot('api-setup');
    if (!before) {
      check('connection name visible outside disclosure', await run('!![...document.querySelectorAll("label")].find(l => l.textContent.includes("Connection name") && !l.closest("details"))'));
      // The Anthropic key goes in through the guided key flow, whose field is named for the key.
      await run(`(() => { const set = (input, value) => { if (!input) throw Error('Missing input for ' + value); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); }; set([...document.querySelectorAll('label')].find(l => l.textContent.includes('Connection name'))?.querySelector('input'), 'Client B API'); set(document.querySelector('input[aria-label="Anthropic API key"]'), 'synthetic-new-key'); })()`);
      await sleep(200); await click('Connect'); await sleep(300);
      check('saving a named API creates a new provider rather than replacing a key', await run('window.integration.calls.some(c => c.saved?.label === "Client B API" && c.saved.kind === "anthropic" && c.saved.id !== "production" && c.saved.id !== "sandbox")'));
      check('the wizard ends on connected', await run('document.body.innerText.includes("Claude is connected")'));
    }
  } catch (e) { report.errors.push(String(e.stack || e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  win.destroy();
  app.exit(report.errors.length || report.checks.some(c => !c.passed) ? 1 : 0);
});
