// "Add this computer to ...?" in the real App: after sign-in with one organization, then two. Synthetic
// bridge. Hidden, off-screen, non-focusable; renderer input only. Writes PNGs and report.json.
//   NEKKO_LAYOUT_SANDBOX=add-computer-ask-sandbox.cjs NEKKO_TEST_LABEL=add-computer node apps/desktop/scripts/layout-evidence-integration.cjs
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Use layout-evidence-integration.cjs');
const before = !!process.env.NEKKO_TEST_SOURCE;
const shots = path.resolve(out, '../../../.shots/add-computer');
fs.mkdirSync(shots, { recursive: true });
useProfile(app, out, { sessionData: true });
app.disableHardwareAcceleration();
const report = { before, checks: [], errors: [] };

app.whenReady().then(async () => {
  isolate(session);
  const win = new BrowserWindow({ width: 1200, height: 760, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -10000, y: -10000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false, offscreen: true } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('focus', () => report.errors.push('Took focus'));
  const run = (code) => win.webContents.executeJavaScript(code, true);
  const check = (name, value) => report.checks.push({ name, value });
  const open = () => run(`document.querySelector('[data-add-computer] h2')?.textContent ?? null`);
  // By place, not by text: Not now is first, Add is last. No value is built into the code that runs.
  const press = { no: () => run(`document.querySelector('[data-add-computer] button').click()`), add: () => run(`[...document.querySelectorAll('[data-add-computer] button')].at(-1).click()`) };
  let last = null;
  win.webContents.on('paint', (_e, _dirty, image) => { last = image; });
  const shot = async (name) => { win.webContents.invalidate(); await sleep(700); fs.writeFileSync(path.join(shots, `${before ? 'before' : 'after'}-${name}.png`), last.toPNG()); };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    // An earlier run's Not now is remembered in this profile.
    await run(`localStorage.removeItem('nekko.fleetAsk.declined')`); await win.reload(); await sleep(300);
    for (let i = 0; i < 100 && !(await run('!!window.layoutFixture')); i++) await sleep(100);
    await run(`(()=>{const h=document.documentElement;const off=()=>h.removeAttribute('data-app-inactive');off();new MutationObserver(off).observe(h,{attributes:true,attributeFilter:['data-app-inactive']})})()`);
    // The dialog listens from its first render, so status events reach it through the bridge's listener list.
    await run(`(()=>{
      const b = layoutFixture.bridge; window.__calls = []; window.__orgs = [];
      const org = (id, name, over) => ({ id, name, role: 'member', createdAt: '', hasKey: true, sharing: false, ...over });
      window.__org = org;
      b.orgList = async () => ({ orgs: window.__orgs, invites: [] });
      b.fleetSetSharing = async (orgId, on) => { window.__calls.push([orgId, on]); return { orgId, sharing: on, state: 'online' }; };
      b.importTodos = async () => ({ book: { rev: 1, todos: [], notes: [] } });
      layoutFixture.store.getState().focusChatOnWall('d');
    })()`);
    const status = (epoch) => run(`(()=>{ const s = { signedIn: true, account: { email: 'sam@example.com', plan: 'team', canSync: true }, relay: null, oauthPending: false, keysStoredIn: 'Keychain', sync: { phase: 'idle', devices: [], enabled: true, kinds: { chats: true, library: true }, recoveryConfirmed: true, lastSyncAt: 1, error: null, progress: null, keyEpoch: ${epoch} } }; layoutFixture.emitCloud(s); })()`);
    await sleep(1200);
    await run(`window.__orgs = [__org('a', 'Acme'), __org('locked', 'No key yet', { hasKey: false })]`);
    await status(1); await sleep(900);
    check('asks about the one with a key', (await open()) === 'Add this computer to Acme?');
    await shot('one');
    if (!before) {
      check('focus starts on Not now', await run(`document.activeElement?.textContent === 'Not now'`));
      await press.add(); await sleep(500);
      check('added, and closed', (await open()) === null && JSON.stringify(await run('__calls')) === '[["a",true]]');
      await run(`window.__orgs = [__org('a', 'Acme', { sharing: true }), __org('b', 'Birch Studio'), __org('c', 'Cedar Labs')]`);
      await status(2); await sleep(900);
      await run(`document.querySelectorAll('[data-add-computer] input')[0].click()`);
      await shot('several');
      await press.no(); await sleep(300);
      await status(3); await sleep(900);
      check('Not now is kept', (await open()) === null);
      // The network drops: that is not a No, so nothing is kept and the app is not held up.
      await run(`layoutFixture.bridge.fleetSetSharing = async () => { throw new Error('offline'); }; window.__orgs = [__org('d', 'Dune')]`);
      await status(4); await sleep(900);
      check('asks about the next one', (await open()) === 'Add this computer to Dune?');
      await press.add(); await sleep(500);
      check('a failed add closes and is not kept as a No', (await open()) === null && !(await run(`localStorage.getItem('nekko.fleetAsk.declined')`)).includes('|d'));
    }
    // More organizations than fit a short window.
    win.setContentSize(1200, 420);
    await run(`window.__orgs = Array.from({ length: 14 }, (_, i) => __org('m' + i, 'Organization ' + (i + 1)))`);
    await status(5); await sleep(900);
    check('both answers stay in view in a short window', await run(`[...document.querySelectorAll('[data-add-computer] button')].every((b) => { const r = b.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })`));
    await shot('short-window');
  } catch (e) { report.errors.push(String(e.stack || e)); }
  finally {
    fs.writeFileSync(path.join(shots, `${before ? 'before' : 'after'}-report.json`), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    app.exit(report.errors.length || (!before && report.checks.some((c) => !c.value)) ? 1 : 0);
  }
});
