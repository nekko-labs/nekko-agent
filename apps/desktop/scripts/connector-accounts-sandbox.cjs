// Connector accounts (#4973): the Connectors page with accounts and the sign-in wizard,
// on the real App against the synthetic bridge. Light Nekko and Dusk, desktop and 360px.
// Hidden, off-screen, non-focusable, blocked network, isolated profile.
// Launch: NEKKO_LAYOUT_SANDBOX=connector-accounts-sandbox.cjs node layout-evidence-integration.cjs
const { app, BrowserWindow, session, screen } = require('electron');
/** A value as a JavaScript literal that is safe to splice into executeJavaScript (as the other sandboxes do). */
const js = (v) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
app.disableHardwareAcceleration();
app.setPath('userData', path.join(out, 'profile'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { captures: [], checks: [], errors: [] };
const THEMES = [{ name: 'light-nekko', theme: 'light', preset: 'x-plum-white' }, { name: 'dusk', theme: 'dark', preset: 'x-plum-dark' }];
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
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
      const acct = (o) => ({ provider: 'google', status: 'ok', connectedAt: Date.parse('2026-12-03'), products: {}, ...o });
      window.accounts = [
        acct({ id: 'g1', account: 'mika@nekkolabs.com', workspace: 'Nekko Labs', products: { gmail: { on: true }, gdrive: { on: true, selection: { folders: ['f1', 'f2'] } }, gcal: { on: true } } }),
        acct({ id: 'g2', account: 'mika.tanaka@gmail.com', workspace: 'Personal', products: { gmail: { on: true }, gcal: { on: true } } }),
        acct({ id: 'j1', provider: 'atlassian', account: 'mika@nekkolabs.com', workspace: 'nekko.atlassian.net, acme.atlassian.net', status: 'expired', products: { jira: { on: true } } }),
        acct({ id: 'l1', provider: 'linear', account: 'Nekko Labs', workspace: 'mika@nekkolabs.com · 3 teams', products: { linear: { on: true } } }),
      ];
      window.calls = []; window.opened = [];
      b.listConnectors = async () => [];
      b.getMessagingStatus = async () => ({ telegram: {}, discord: {}, slack: {} });
      b.listConnectorAccounts = async () => window.accounts.map((a) => ({ ...a }));
      b.connectorAccountProviders = async () => ['google', 'microsoft', 'atlassian', 'linear', 'trello', 'discord'].map((provider) => ({ provider, signIn: true }));
      b.beginConnectorAccount = async (provider, products, opts) => { window.calls.push(['begin', provider, products, opts]); return { sessionId: 's1', provider, authUrl: 'https://accounts.example/auth', expiresAt: Date.now() + 600000 }; };
      b.cancelConnectorAccount = async (id) => { window.calls.push(['cancel', id]); };
      b.openPath = async (url) => { window.opened.push(url); };
      b.onConnectorAccountStatus = (cb) => { window.emitStatus = cb; return () => {}; };
      b.updateConnectorAccount = async (id, patch) => { window.calls.push(['update', id, patch]); return window.accounts; };
      b.connectorAccountChoices = async (id, kind) => kind === 'gcal'
        ? [{ id: 'c1', name: 'Mika', detail: 'Primary' }, { id: 'c2', name: 'Acme delivery', detail: 'Shared with you' }, { id: 'c3', name: 'Birthdays' }, { id: 'c4', name: 'Holidays in Japan' }]
        : kind === 'gmail' ? [{ id: 'INBOX', name: 'Inbox' }, { id: 'L1', name: 'Clients' }] : [];
    })()`);
    await run(`layoutFixture.store.getState().setView('connectors')`);
    await sleep(1200);
    // The first-visit guide covers the page; close it as a first-time visitor would.
    await run(`document.querySelector('[aria-label="Close Connectors guide"]')?.click()`);
    await sleep(400);

    for (const t of THEMES) {
      // Remount the page so it reads the accounts again.
      await run(`layoutFixture.store.getState().setView('command')`); await sleep(400);
      await run(`layoutFixture.store.getState().setView('connectors')`); await sleep(900);
      await run(`(()=>{const s=layoutFixture.store;s.setState({settings:{...s.getState().settings, theme:${js(t.theme)}, themePreset:${js(t.preset)}}});s.getState().applyTheme();})()`);
      await sleep(500);
      await check(`${t.name}: accounts group under their service`, `document.querySelectorAll('[data-account-provider=google] [data-account]').length === 2 && !!document.querySelector('[data-account-provider=atlassian]') && !!document.querySelector('[data-account-provider=linear]')`);
      await check(`${t.name}: Not connected lists Microsoft, Trello and Discord`, `(() => { const t = document.querySelector('[data-connector-group=accounts-not-connected]').textContent; return ['Microsoft', 'Trello', 'Discord'].every(x => t.includes(x)); })()`);
      await check(`${t.name}: the six old key cards are gone`, `!document.querySelector('[data-connector=gmail]') && !document.querySelector('[data-connector=jira]') && !!document.querySelector('[data-connector=github]')`);
      await run(`document.querySelector('[data-connector-accounts]').scrollIntoView()`);
      await shot(`${t.name}-1a-page`);

      // 1b: an account opened.
      await run(`document.querySelector('[data-account=g1] [data-row-title]').closest('button').click()`);
      await sleep(450);
      await check(`${t.name}: opened account has a switch per product`, `document.querySelectorAll('[data-account=g1] [role=switch]').length === 3`);
      await shot(`${t.name}-1b-account-open`);
      await run(`document.querySelector('[data-account=g1] [data-row-title]').closest('button').click()`);
      await sleep(300);

      // 2b: products.
      await press('[data-account-provider=google]', 'Add account');
      await sleep(450);
      await check(`${t.name}: wizard opens at products for Google`, `document.querySelector('${D}').textContent.includes('Choose what to connect')`);
      await press(D, 'Gmail'); await press(D, 'Google Calendar');
      await sleep(300);
      await shot(`${t.name}-2b-products`);

      // 2c: which account.
      await press(D, 'Continue'); await sleep(450);
      await check(`${t.name}: account step lists the two existing accounts`, `document.querySelector('${D}').textContent.includes('Which Google account?') && document.querySelector('${D}').textContent.includes('mika.tanaka@gmail.com')`);
      await shot(`${t.name}-2c-account`);

      // 2d: the browser wait.
      await press(D, 'Sign in with Google'); await sleep(600);
      await check(`${t.name}: sign-in began for Gmail and Calendar and the link was opened`, `JSON.stringify(window.calls.at(-1).slice(0, 3)) === JSON.stringify(['begin', 'google', ['gmail', 'gcal']]) && window.opened.at(-1) === 'https://accounts.example/auth'`);
      await shot(`${t.name}-2d-browser`);

      // 4b: cancelled.
      await run(`window.emitStatus({ sessionId: 's1', state: 'cancelled' })`); await sleep(400);
      await check(`${t.name}: cancelled says nothing was saved`, `document.querySelector('${D}').textContent.includes('Sign-in was cancelled')`);
      await shot(`${t.name}-4b-cancelled`);
      await press(D, 'Try again'); await sleep(500);

      // 2e: choose.
      await run(`window.accounts.push({ id: 'g3', provider: 'google', status: 'ok', connectedAt: Date.now(), account: 'mika@acme.co', products: { gmail: { on: true }, gcal: { on: true } } }); window.emitStatus({ sessionId: 's1', state: 'success', accountId: 'g3' })`);
      await sleep(900);
      await check(`${t.name}: choose step shows one tab per product`, `document.querySelectorAll('${D} [role=tab]').length === 2 && document.querySelector('${D}').textContent.includes('Inbox')`);
      await press(D, 'Google Calendar'); await sleep(500);
      await check(`${t.name}: the Calendar tab lists calendars, all ticked`, `document.querySelector('${D}').textContent.includes('Acme delivery') && document.querySelectorAll('${D} input[type=checkbox]:checked').length === 5`);
      await shot(`${t.name}-2e-choose`);

      // 2f: done.
      await press(D, 'Continue'); await sleep(700);
      await check(`${t.name}: Continue saved the choice`, `window.calls.some(c => c[0] === 'update' && c[1] === 'g3')`);
      await check(`${t.name}: done lists the account`, `document.querySelector('${D}').textContent.includes('mika@acme.co is connected')`);
      await shot(`${t.name}-2f-done`);
      await press(D, 'Done'); await sleep(400);
      await run(`window.accounts = window.accounts.filter(a => a.id !== 'g3'); window.calls = []`);
    }

    // 5a: the sheet at 360px, in Dusk (the theme the loop ended on).
    win.setContentSize(360, 780); await sleep(500);
    await run(`document.querySelector('[data-account-provider=google]').scrollIntoView()`);
    await shot('dusk-5a-page-narrow');
    await press('[data-account-provider=google]', 'Add account'); await sleep(450);
    await press(D, 'Gmail'); await sleep(300);
    await check('narrow: the wizard is a sheet at the bottom', `(() => { const r = document.querySelector('${D} [data-wizard-step]').getBoundingClientRect(); return Math.abs(r.bottom - innerHeight) < 2 && r.width >= 358; })()`);
    await check('narrow: nothing overflows sideways', 'document.documentElement.scrollWidth <= innerWidth');
    await shot('dusk-5a-sheet-products');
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
