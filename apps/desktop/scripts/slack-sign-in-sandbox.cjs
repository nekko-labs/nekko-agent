// Signing in to Slack (#6123): Settings > Connectors and the wizard, on the real App against the
// synthetic bridge. Light and dark, and 360px. Hidden, off-screen, blocked network, isolated profile.
// Launch: NEKKO_LAYOUT_SANDBOX=slack-sign-in-sandbox.cjs node layout-evidence-integration.cjs
const { app, BrowserWindow, session, screen } = require('electron');
/** A value as a JavaScript literal that is safe to splice into executeJavaScript (as the other sandboxes do). */
const js = (v) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir();
app.disableHardwareAcceleration();
useProfile(app, out);
const report = { captures: [], checks: [], errors: [] };
const THEMES = [{ name: 'light-nekko', theme: 'light', preset: 'x-plum-white' }, { name: 'dusk', theme: 'dark', preset: 'x-plum-dark' }];
app.whenReady().then(async () => {
  isolate(session, { devtools: true });
  const minX = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x));
  const minY = Math.min(...screen.getAllDisplays().map((d) => d.bounds.y));
  const win = new BrowserWindow({ width: 1280, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: minX - 4000, y: minY - 4000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('show', () => report.errors.push('Window became visible'));
  win.on('focus', () => report.errors.push('Window took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const shot = async (name) => {
    await run('document.getAnimations().forEach(a => { try { a.finish(); } catch {} })');
    await win.capturePage(undefined, { stayHidden: true });
    await sleep(250);
    const file = path.join(out, name + '.png');
    fs.writeFileSync(file, (await win.capturePage(undefined, { stayHidden: true })).toPNG());
    report.captures.push(file);
  };
  const check = async (name, code) => { if (!(await run(code))) { await shot('failed').catch(() => {}); throw Error('check failed: ' + name + ' | dialog: ' + (await run("(document.querySelector('[role=dialog]') || {}).textContent"))); } report.checks.push(name); };
  // Click the first button (or label) in `scope` whose text matches `text`.
  const press = (scope, text) => run(`(() => { const el = [...document.querySelector(${js(scope)}).querySelectorAll('button,label')].find(b => b.textContent.trim().startsWith(${js(text)})); if (!el) throw Error(${js(`no ${text} in ${scope}`)}); el.click(); })()`);
  const D = '[role=dialog]';
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 60 && !(await run("!!window.layoutFixture && !!document.querySelector('.rail')")); i++) await sleep(200);
    await sleep(800);
    await run(`(() => {
      const b = layoutFixture.bridge;
      window.accounts = []; window.calls = [];
      b.listConnectors = async () => [];
      b.listConnectorAccounts = async () => window.accounts.map((a) => ({ ...a }));
      b.connectorAccountProviders = async () => ['google', 'microsoft', 'atlassian', 'linear', 'trello', 'discord', 'slack'].map((provider) => ({ provider, signIn: true }));
      b.beginConnectorAccount = async (provider, products) => { window.calls.push([provider, products]); return { sessionId: 's1', provider, authUrl: 'https://accounts.example/auth', expiresAt: Date.now() + 600000 }; };
      b.cancelConnectorAccount = async () => {};
      b.openPath = async () => {};
      b.onConnectorAccountStatus = (cb) => { window.emitStatus = cb; return () => {}; };
    })()`);
    for (const t of THEMES) {
      // Leave the page and come back, so it reads the accounts again.
      await run(`window.accounts = []; window.calls = []; layoutFixture.store.getState().setView('command')`); await sleep(400);
      await run(`layoutFixture.store.setState({ view: 'settings' })`); await sleep(700);
      await run(`window.dispatchEvent(new CustomEvent('nekko:settings-page', { detail: 'connectors' }))`); await sleep(900);
      await run(`(()=>{const s=layoutFixture.store;s.setState({settings:{...s.getState().settings, theme:${js(t.theme)}, themePreset:${js(t.preset)}}});s.getState().applyTheme();})()`); await sleep(500);
      await shot(`${t.name}-page`);
      await run(`[...document.querySelector('[data-account-provider=slack]').closest('[data-quiet-row]').querySelectorAll('button')].at(-1).click()`); await sleep(450);
      await check(`${t.name}: it says it posts as you before the browser opens`, `document.querySelector('[data-slack-about]').textContent.includes('Post as you') && window.calls.length === 0`);
      await shot(`${t.name}-about`);
      await press(D, 'Post as an app'); await sleep(400);
      await shot(`${t.name}-bot-token`);
      await press(D, 'Back'); await sleep(300);
      await press(D, 'Sign in with Slack'); await sleep(500);
      await check(`${t.name}: the sign-in is for Slack`, `JSON.stringify(window.calls) === '[["slack",["slack"]]]'`);
      await shot(`${t.name}-browser`);
      await run(`window.accounts.push({ id: 'sl1', provider: 'slack', status: 'ok', connectedAt: Date.now(), account: 'Nekko Labs', workspace: '@mika', name: 'mika', products: { slack: { on: true } } }); window.emitStatus({ sessionId: 's1', state: 'success', accountId: 'sl1' })`); await sleep(700);
      await check(`${t.name}: connected, with nothing to choose`, `document.querySelector('${D}').textContent.includes('Nekko Labs is connected')`);
      await shot(`${t.name}-done`);
      await press(D, 'Done'); await sleep(500);
      await run(`document.querySelector('[data-account=sl1] [data-row-title]').closest('button').click()`); await sleep(450);
      await run(`document.querySelector('[data-account=sl1]').scrollIntoView({ block: 'center' })`);
      await shot(`${t.name}-account`);
    }
    win.setContentSize(360, 740); await sleep(500);
    await run(`[...document.querySelectorAll('[data-account-provider=slack] button')].find((b) => b.textContent.includes('Add workspace')).click()`); await sleep(500);
    await check('narrow: nothing overflows sideways', 'document.documentElement.scrollWidth <= innerWidth');
    await shot('narrow-about');
  } catch (e) {
    report.errors.push(String((e && e.stack) || e));
  } finally {
    report.hidden = !win.isVisible();
    report.windowBounds = win.getBounds();
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ checks: report.checks, errors: report.errors, hidden: report.hidden, bounds: report.windowBounds }, null, 1));
    app.exit(report.errors.length ? 1 : 0);
  }
});
