// Hidden, isolated evidence for Settings > Account and the account row that ends the rail (#5762 to #5765).
// NEKKO_LAYOUT_SANDBOX=account-page-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs
// Stub bridge only: no host, cloud or web. Interaction is DOM events, never OS input.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir();
useProfile(app, out);
const report = { captures: [], checks: [], errors: [] };
const now = Date.now(), DAY = 86_400_000;
const js = (v) => JSON.stringify(v).replace(/[<>\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const sync = { enabled: false, recoveryConfirmed: true, keyEpoch: null, lastSyncAt: null, error: null, progress: null, chats: 0, pushed: 0, pulled: 0, skipped: {}, fingerprint: null, joinCode: null, devices: [], usage: null };
const signedOut = { signedIn: false, account: null, oauthPending: false, keysStoredIn: 'Windows Credential Manager', sync: { ...sync, phase: 'signed-out' } };
const device = (id, label, over = {}) => ({ id, label, fingerprint: 'AB12 CD34 EF56 7890', askedToJoin: false, createdAt: null, revoked: false, trusted: true, thisDevice: false, ...over });
const signedIn = (plan, over = {}) => ({
  signedIn: true, oauthPending: false, keysStoredIn: 'Windows Credential Manager', account: { email: 'alex@example.com', plan, canSync: true, features: { billing: true, libraryCloud: true } },
  sync: { ...sync, phase: 'idle', enabled: true, keyEpoch: 1, lastSyncAt: now - 60_000, chats: 148, usage: { bytes: 2.1 * 2 ** 30, limit: 10 * 2 ** 30, parts: { chats: 1.4 * 2 ** 30, library: 0.6 * 2 ** 30, revisions: 0.1 * 2 ** 30, shares: 0 } }, devices: [device('d1', 'Studio PC', { thisDevice: true }), device('d2', 'MacBook Air'), device('d3', 'iPhone')], ...over },
});
const waiting = signedIn('pro', { devices: [device('d1', 'Studio PC', { thisDevice: true }), device('d4', 'New laptop', { trusted: false, askedToJoin: true })] });
const org = { id: 'org1', name: 'Nekko Labs', role: 'owner', keyId: 1, memberCount: 2, createdAt: '2026-11-01T00:00:00Z', hasKey: true, sharing: true };
const detail = { ...org, members: [{ userId: 'u1', email: 'alex@example.com', role: 'owner', addedAt: org.createdAt, you: true }, { userId: 'u2', email: 'dana@example.com', role: 'member', addedAt: org.createdAt, you: false }], invites: [] };
const pc = (id, name, os, online, over = {}) => ({ deviceId: id, name, os, arch: 'x64', appVersion: '1.0', models: [], online, seenAt: now - (online ? 0 : DAY), you: false, verified: true, ...over });
const fleet = { orgId: 'org1', orgKeyId: 1, computers: [pc('d1', 'Studio PC', 'windows', true, { you: true, models: [{ id: 'm', label: 'Qwen3 32B', runtime: 'llama.cpp' }] }), pc('d2', 'Mac Studio', 'macos', true), pc('d3', 'Build server', 'linux', false)] };
const profile = { displayName: 'Alex Rivera', marketing: false, productUpdates: true, closing: null, createdAt: new Date(now - 285 * DAY).toISOString() };
const billing = { mode: 'simulated', plan: 'pro', status: 'active', interval: 'year', trialEndsAt: null, currentPeriodEnd: new Date(now + 200 * DAY).toISOString(), cancelAtPeriodEnd: false, paymentMethod: { brand: 'visa', last4: '4242', expMonth: 4, expYear: 2030 }, billingDetails: null, upcomingInvoice: null, earlyCardBonusAvailable: false, earlyCardBonusDays: 0, prices: { monthly: 100, yearly: 1000, currency: 'usd' }, display: null, requiresWithdrawalWaiver: false, withdrawal: null, notices: [] };
const storage = { measuring: false, measuredAt: now - 60_000, disk: { free: 420 * 2 ** 30, total: 1000 * 2 ** 30 }, categories: [{ id: 'models', bytes: 48 * 2 ** 30 }, { id: 'worktrees', bytes: 17 * 2 ** 30, detail: { count: 9, buildOutputBytes: 9 * 2 ** 30 } }, { id: 'history', bytes: 2 ** 33 }, { id: 'other', bytes: 2 ** 28 }] };
const profiles = [{ id: 'p1', name: 'Personal', color: 0, icon: { kind: 'cat', id: 'classic' }, createdAt: 1 }, { id: 'p2', name: 'Work', color: 3, icon: { kind: 'cat', id: 'classic' }, createdAt: 2 }];

app.whenReady().then(async () => {
  isolate(session, { devtools: true });
  const win = new BrowserWindow({ width: 1180, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const shot = async (name) => { win.webContents.invalidate(); await sleep(350); const f = path.join(out, `${name}.png`); fs.writeFileSync(f, (await win.capturePage(undefined, { stayHidden: true })).toPNG()); report.captures.push(f); };
  const check = async (name, expression) => report.checks.push({ name, ok: !!(await run(expression)) });
  const open = async (status, { account = profile, bill = billing, fleets = true, theme = 'dark', language = 'en' } = {}) => {
    await run(`(async () => { const f = layoutFixture, b = f.bridge, s = ${js(status)};
      b.cloudStatus = async () => s; b.cloudRefresh = async () => s; f.emitCloud(s);
      b.cloudApi = async (m, p) => p.endsWith('/profile') ? ${js(account)} : p.endsWith('/billing/account') ? ${js(bill)} : p.endsWith('/invoices') ? { invoices: [] } : null;
      b.orgList = async () => (${fleets} && s.signedIn ? { orgs: [${js(org)}], invites: [] } : { orgs: [], invites: [] }); b.orgGet = async () => (${js(detail)}); b.fleetList = async () => (${js(fleet)});
      b.claudeFolderTrust = async () => ({ waiting: null, trusted: [] });
      b.getStorageUsage = async () => (${js(storage)}); b.listRunnerImages = async () => []; b.getRemoteStatus = async () => ({ enabled: false, devices: [] });
      b.importBatches = async () => []; b.listPlugins = async () => [{ id: 'x' }]; b.listWorkflows = async () => ({ workflows: [{}], runs: [] }); b.connectionsStatus = async () => ({ connections: [] }); b.telemetryStatus = async () => ({ configured: true });
      Object.assign(f.settings, { language: '${language}', guardrails: [], userName: 'Alex', profiles: ${js(profiles)}, activeProfileId: 'p1', experimental: { profiles: true }, theme: '${theme}', themePreset: '${theme === 'dark' ? 'x-plum-dark' : 'x-plum-white'}' });
      const st = f.store.getState(); f.store.setState({ view: 'artifacts', hasFleet: ${fleets} && s.signedIn, settings: { ...f.settings }, sessions: st.sessions.map((x, i) => ({ ...x, createdAt: ${now} - (i + 1) * 12 * ${DAY} })) });
      f.store.getState().applyTheme(); f.panels.setState({}, true); })()`);
    await sleep(250);
    await run("layoutFixture.store.setState({ view: 'settings' })");
    await sleep(900);
  };
  const only = async (id) => { await run(`layoutFixture.panels.setState({ account: ${js(id)} })`); await sleep(350); await run(id ? `document.getElementById('settings-${id}').scrollIntoView({ block: 'start' })` : "document.querySelector('.settings-content').scrollTop = 0"); await sleep(150); };
  const still = (name) => check(`${name}: only the page scrolls, never the window`, 'document.scrollingElement.scrollTop === 0 && document.scrollingElement.scrollHeight <= innerHeight');
  const fits = (name) => check(`${name}: nothing wider than the page`, "(() => { const p = document.querySelector('.account-page').getBoundingClientRect(); return ![...document.querySelectorAll('.account-page *')].some((e) => e.getClientRects().length && !e.closest('svg') && e.getBoundingClientRect().right > p.right + 1); })()");
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 100 && !(await run('!!window.layoutFixture?.panels')); i++) await sleep(100);
    await open(signedOut, { fleets: false });
    await shot('out'); await fits('signed out');
    await check('signed out: one primary in the invite, no Plan or Privacy panel', "document.querySelectorAll('[data-testid=invite-sync] .btn-primary').length === 1 && !document.getElementById('settings-plan') && !document.getElementById('settings-data')");
    await only('fleet'); await shot('out-fleet');
    await open(signedIn('pro')); await only(null); await shot('pro'); await fits('pro');
    await run(`document.querySelector('[data-testid=membership-card] .member-action button').click()`);
    await shot('membership-edit');
    await check('membership Edit opens the visible display-name editor', `(() => {
      const input = document.querySelector('#settings-profile [data-testid=account-name-input]');
      return input?.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && document.getElementById('settings-data-body').hidden;
    })()`);
    for (const id of ['plan', 'cloud', 'fleet', 'hosting', 'profile', 'storage', 'data', 'support']) { await only(id); await shot(`p-${id}`); await fits(id); await still(id); }
    await only(null);
    const move = (x, y) => win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
    const box = (s) => `document.querySelector('${s}').getBoundingClientRect()`;
    const gearShown = `${box('.rail-gear')}.right <= ${box('.rail-foot-row')}.right + 0.5`;
    move(900, 450); await sleep(500); await shot('rail-rest');
    await check('rail at rest: the account is its last row and the gear is out of sight', `${box('.rail-foot')}.top >= ${box('.rail-destinations')}.bottom && !(${gearShown})`);
    const at = await run(`(() => { const b = ${box('.rail-account')}; return { x: Math.round(b.x + 20), y: Math.round(b.y + 20) }; })()`);
    move(at.x, at.y); await sleep(600); await shot('rail-open');
    await check('rail open: the gear is at the right end of the account row', `${gearShown} && ${box('.rail-gear')}.left >= ${box('.rail-account')}.right - 0.5`);
    move(900, 450); await sleep(500);
    await run("document.querySelector('[data-testid=rail-account]').click()"); await sleep(400); await shot('menu');
    await check('menu: beside the rail, never over the destinations', `${box('.rail-menu')}.left >= ${box('.rail')}.right`);
    await check('menu: its rows are painted', "(() => { const m = document.querySelector('.rail-menu'); let e = m; while (e) { const c = getComputedStyle(e); if (+c.opacity < 1 || c.visibility !== 'visible') { console.error('hidden by', e.className, c.opacity, c.visibility); return false; } e = e.parentElement; } return true; })()");
    await check('menu: focus starts inside', "document.activeElement?.closest('.rail-menu') !== null");
    await run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))");
    await check('menu: arrows move', "[...document.querySelectorAll('.rail-menu [role^=menuitem]')].indexOf(document.activeElement) === 1");
    await run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); await sleep(150);
    await check('menu: Escape closes and gives focus back', "!document.querySelector('.rail-menu') && document.activeElement?.dataset.testid === 'rail-account'");
    await run('document.activeElement.blur()');
    await run("document.querySelector('[data-testid=rail-account]').click()"); await sleep(200);
    await run("[...document.querySelectorAll('.rail-menu [role=menuitem]')].find((b) => b.textContent.startsWith('Sync')).click()"); await sleep(400);
    await check('menu: Sync opens its panel', "!document.getElementById('settings-cloud-body').hidden");
    await open(waiting); await only(null); await run("document.querySelector('[data-testid=rail-account]').click()"); await sleep(400); await shot('menu-waiting');
    await run("document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))"); await sleep(150);
    await check('menu: a click outside closes it', "!document.querySelector('.rail-menu')");
    await open(signedIn('team')); await only(null); await shot('team');
    await open(signedIn('pro'), { theme: 'light' }); await only(null); await shot('pro-light'); await only('fleet'); await shot('p-fleet-light');
    await open(signedOut, { fleets: false, theme: 'light' }); await shot('out-light');
    await open(signedOut, { fleets: false, language: 'de' }); await only('fleet'); await shot('out-de'); await fits('German, signed out');
    await open(signedIn('pro'), { language: 'de' }); await only(null); await run("document.querySelector('[data-testid=rail-account]').click()"); await sleep(400); await shot('menu-de'); await fits('German');
    await run("document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
    await open(signedIn('pro')); win.setContentSize(780, 560); await sleep(400); await only(null); await shot('short');
    await run("document.querySelector('[data-testid=rail-account]').click()"); await sleep(400); await shot('short-menu');
    await check('short window: the menu fits', `${box('.rail-menu')}.top >= 0 && ${box('.rail-menu')}.bottom <= innerHeight`);
    await run("document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))"); await sleep(300);
    await check('short window: the foot stays clear of the destinations', "document.querySelector('.rail-destinations').getBoundingClientRect().bottom <= document.querySelector('.rail-foot').getBoundingClientRect().top");
    win.setContentSize(400, 860); await sleep(400); await only('fleet'); await shot('narrow'); await fits('narrow'); await still('narrow');
    if (win.isVisible()) throw Error('fixture became visible');
  } catch (e) { report.errors.push(String(e.stack || e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ checks: report.checks, errors: [...new Set(report.errors)], n: report.captures.length }, null, 1));
  app.exit(report.errors.length || report.checks.some((c) => !c.ok) ? 1 : 0);
});
