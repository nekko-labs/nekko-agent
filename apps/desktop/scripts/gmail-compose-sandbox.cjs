// Gmail drafts and sending (#6107): a Google account opened on the Connectors page, with and without the "Save drafts and send email" switch.
// NEKKO_TEST_LABEL=before runs on a build without it. Hidden, off-screen, non-focusable, blocked network, isolated profile.
// Launch: NEKKO_LAYOUT_SANDBOX=gmail-compose-sandbox.cjs node layout-evidence-integration.cjs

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
const before = process.env.NEKKO_TEST_LABEL === 'before';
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
    // The switch changes what the stub account holds, as the daemon would.
    await run(`(() => {
      const b = layoutFixture.bridge;
      b.updateConnectorAccount = async (id, patch) => {
        window.calls.push(['update', id, patch]);
        window.accounts = window.accounts.map((a) => a.id !== id ? a : { ...a, products: { ...a.products, gmail: { ...a.products.gmail, ...(patch.products.gmail || {}) } } });
        return window.accounts.map((a) => ({ ...a }));
      };
    })()`);
    const open = async () => { await run(`document.querySelector('[data-connector-accounts-open]').click()`); await sleep(1200); await run(`document.querySelector('[data-account=g1] [data-row-title]').closest('button').click()`); await sleep(450); };
    const remount = async (t) => {
      await run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`); await sleep(500);
      await run(`layoutFixture.store.getState().setView('command')`); await sleep(400);
      await run(`layoutFixture.store.getState().setView('connectors')`); await sleep(900);
      await run(`(()=>{const s=layoutFixture.store;s.setState({settings:{...s.getState().settings, theme:${js(t.theme)}, themePreset:${js(t.preset)}}});s.getState().applyTheme();})()`);
      await sleep(500);
    };
    for (const t of THEMES) {
      await run(`window.accounts = window.accounts.map((a) => a.id === 'g1' ? { ...a, products: { ...a.products, gmail: { on: true } } } : a)`);
      await remount(t);
      await open();
      await run(`document.querySelector('[data-account=g1] [data-product=gmail]').scrollIntoView({ block: 'center' })`);
      await sleep(250);
      if (before) {
        await check(`${t.name}: no Save drafts and send email`, `!document.querySelector('[data-compose-row]') && document.querySelectorAll('[data-account=g1] [role=switch]').length === 4`);
        await shot(`${t.name}-gmail-account-open`);
        continue;
      }
      await check(`${t.name}: Save drafts and send email is off, apart from Gmail`, `document.querySelector('[data-compose-row] [role=switch]').getAttribute('aria-checked') === 'false' && document.querySelector('[data-compose-row]').textContent.includes('Off. Nekko can only read this mailbox.')`);
      await shot(`${t.name}-gmail-off`);
      // Turning it on opens Google for that one permission.
      await run(`document.querySelector('[data-compose-row] [role=switch]').click()`);
      await sleep(400);
      await check(`${t.name}: turning it on begins a sign-in for the one permission on this account`, `JSON.stringify(window.calls.at(-1)) === JSON.stringify(['begin', 'google', [], { accountId: 'g1', loginHint: 'mika@nekkolabs.com', access: 'compose' }]) && window.opened.length > 0`);
      await shot(`${t.name}-gmail-waiting`);
      // Google said yes.
      await run(`window.accounts = window.accounts.map((a) => a.id === 'g1' ? { ...a, products: { ...a.products, gmail: { on: true, compose: true, composeGranted: true } } } : a); window.emitStatus({ sessionId: 's1', state: 'success', accountId: 'g1', merged: true })`);
      await sleep(600);
      await check(`${t.name}: on, with what it can and cannot do`, `(() => { const r = document.querySelector('[data-compose-row]'); return r.querySelector('[role=switch]').getAttribute('aria-checked') === 'true' && r.textContent.includes("can't read, move or delete your mail") && r.textContent.includes('after a step asks you first'); })()`);
      await shot(`${t.name}-gmail-on`);
      // Off again: at once, no sign-in, and it says Google keeps the grant.
      await run(`document.querySelector('[data-compose-row] [role=switch]').click()`);
      await sleep(500);
      await check(`${t.name}: off at once, saying the grant remains`, `JSON.stringify(window.calls.at(-1)) === JSON.stringify(['update', 'g1', { products: { gmail: { compose: false } } }]) && document.querySelector('[data-compose-row]').textContent.includes('Google still lists the permission')`);
      await shot(`${t.name}-gmail-turned-off`);
    }
  } catch (e) {
    report.errors.push(String((e && e.stack) || e));
    await shot('failed').catch(() => {});
    report.page = String(await run('document.body.innerText').catch(() => '')).slice(0, 600);
  } finally {
    report.hidden = !win.isVisible();
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ checks: report.checks, errors: report.errors, hidden: report.hidden, page: report.page }, null, 1));
    app.exit(report.errors.length ? 1 : 0);
  }
});
