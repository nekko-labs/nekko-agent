// Claude setup wizard: another account in its own Claude Code folder, and
// API connection names. Real renderer controls, synthetic bridge, hidden
// isolated Electron window.
const { app, BrowserWindow, session } = require('electron');
// Capture: NEKKO_LAYOUT_FIXTURE=claude-setup-fixture.tsx NEKKO_LAYOUT_SANDBOX=claude-setup-sandbox.cjs
//   node apps/desktop/scripts/layout-evidence-integration.cjs (NEKKO_TEST_LABEL=before for the base).
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Use layout-evidence-integration.cjs');
const before = process.env.NEKKO_TEST_LABEL === 'before';
const profile = path.join(out, 'profile');
app.disableHardwareAcceleration();
app.setPath('userData', profile);
app.setPath('sessionData', profile);
const js = value => JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
app.whenReady().then(async () => {
  isolate(session);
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
    win.webContents.invalidate();
    await sleep(300);
    fs.writeFileSync(path.join(out, name + '.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG());
    win.setContentSize(660, 880);
    await sleep(100);
  };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    // A hidden window never finishes an entrance animation, so a shot would catch it at opacity 0.
    await run("document.head.insertAdjacentHTML('beforeend', '<style>*, *::before, *::after { animation: none !important; transition: none !important; }</style>')");
    await sleep(700);
    const has = (t) => run(`document.body.innerText.includes(${js(t)})`);
    const until = async (t) => { for (let i = 0; i < 100; i++) { if (await has(t)) return; await sleep(100); } throw Error('Timed out: ' + t); };
    await run('window.integration.fx.installed = false; window.integration.calls.length = 0; window.integration.show("missing-cli")');
    if (before) {
      await until('Add another Claude account');
      await shot('add-missing-cli');
    } else {
      await until('Install Claude Code');
      await shot('add-missing-cli');
      check('no folder scan or sign-in while Claude Code is missing', await run('!window.integration.calls.some(c => c.status?.account || c.terminal)'));
      await click('Install');
      await until('Installing Claude Code');
      check('installer runs without a Claude account folder', await run('!window.integration.calls.filter(c => c.terminal).at(-1).terminal.claudeAccount'));
      check('installer does not start sign-in', await run('!window.integration.calls.some(c => c.run?.includes("auth login"))'));
      await run('window.integration.fx.installed = true');
      await until('Sign in to a different one');
      check('scan after install finds a free folder without starting sign-in', await run('window.integration.calls.some(c => c.status?.account === "account-2") && !window.integration.calls.some(c => c.run?.includes("auth login"))'));
      await run('window.integration.fx.installed = false; window.integration.show("recheck-cli")');
      await until('Install Claude Code');
      await run('window.integration.fx.installed = true');
      await click('Already installed? Check again');
      await until('Sign in to a different one');
      check('recheck resumes account discovery without opening a terminal', await run('window.integration.calls.filter(c => c.terminal).length === 1'));
    }
    await run('window.integration.fx.installed = true; window.integration.show("subscription")'); await sleep(700);
    // Two subscription accounts are connected, so the wizard opens on them and offers another.
    if (!before) {
      check('says what is connected', await run('document.querySelectorAll("[data-claude-accounts=connected] .claude-account").length === 2'));
      check('account discovery launches no additional terminal', await run('window.integration.calls.filter(c => c.terminal).length === 1'));
    }
    await shot('subscription-another');
    if (!before) {
      const type = (value) => run(`(() => { const i = document.querySelector('input[type=email]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${js(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      const last = (key) => run(`window.integration.calls.filter(c => c.${key}).at(-1).${key}`);
      // The browser was still on the connected account: nothing is added, and the next try says so and starts clean.
      await run('window.integration.fx.next = "same"');
      await type('alex@northwind.test'); await sleep(100);
      await shot('add-typed');
      await click('Sign in with Claude'); await sleep(300);
      check('sign-in runs in its own Claude Code folder', (await last('terminal')).claudeAccount === 'account-2');
      check('sign-in is aimed at the email', (await last('run')) === 'claude auth login --claudeai --email alex@northwind.test');
      check('the wizard waits for the browser', await has('Finish in your browser'));
      await shot('add-waiting');
      await until('That is the same account');
      check('the same account cannot be added', await has('Nothing was added') && !(await run('window.integration.calls.some(c => c.saved)')));
      await shot('add-same');
      await run('window.integration.fx.next = "northwind"');
      await click('Try again'); await until('Connected now'); await sleep(200);
      check('the stray copy is not offered', !(await has('Already signed in on this computer')));
      check('the email is kept for the next try', await run('document.querySelector("input[type=email]").value === "alex@northwind.test"'));
      await click('Sign in with Claude'); await until('Use this account?');
      check('the next try gets a fresh folder', (await last('terminal')).claudeAccount === 'account-3');
      check('the notice is open', await has('What Nekko can’t do for you') && await has('Can’t undo a command'));
      await shot('add-use');
      // A login already on this computer is added without signing in again.
      await run('window.integration.show("blank")'); await sleep(200);
      await run('window.integration.signedIn["account-4"] = "globex"');
      await run('window.integration.show("subscription")'); await until('Already signed in on this computer');
      await shot('add-found');
      const terminals = await run('window.integration.calls.filter(c => c.terminal).length');
      await run('[...document.querySelectorAll("[data-claude-accounts=found] .claude-account")].find(r => r.innerText.includes("Globex")).querySelector("button").click()');
      await until('Use this account?'); await click('Use this account'); await until('Account added');
      check('added from its own folder, with no sign-in', (await last('saved')).claudeCode.account === 'account-4' && (await run('window.integration.calls.filter(c => c.terminal).length')) === terminals);
      win.setContentSize(390, 880); await run('window.integration.show("blank")'); await sleep(100); await run('window.integration.show("subscription")'); await until('Connected now');
      check('phone width: no horizontal overflow', await run('document.documentElement.scrollWidth <= innerWidth'));
      win.setContentSize(660, 880);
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
