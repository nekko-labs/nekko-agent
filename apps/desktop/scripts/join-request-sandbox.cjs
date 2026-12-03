// Hidden evidence for #4031: an iPhone asks to join while Settings > Nekko Cloud is
// open, and appears under Devices with Approve without Sync now. Also captures the
// join instructions a new computer shows. Use layout-evidence-integration.cjs with
// NEKKO_LAYOUT_SANDBOX=join-request-sandbox.cjs. Never contacts a host.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Missing evidence directory');
app.setPath('userData', path.join(out, 'profile'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const checks = [];

function stub(scenario) {
  const f = window.layoutFixture;
  f.settings.guardrails = [];
  f.bridge.telemetryStatus = async () => ({ configured: false });
  f.store.setState({ settings: { ...f.store.getState().settings, guardrails: [] } });
  f.bridge.engineModels = async () => [];
  f.bridge.listRemoteDevices = async () => [];
  f.bridge.getRemoteStatus = async () => ({ enabled: false });
  f.bridge.orgList = async () => ({ orgs: [], invites: [] });
  f.bridge.fleetList = async () => ({ computers: [] });

  const mac = { id: 'mac', label: 'MacBook Pro', fingerprint: 'A1B2 C3D4 E5F6 0718', trusted: true, thisDevice: true, askedToJoin: false, revoked: false };
  const phone = { id: 'phone', label: 'iPhone', fingerprint: '9F8E 7D6C 5B4A 3921', trusted: false, thisDevice: false, askedToJoin: true, revoked: false };
  const base = { signedIn: true, keysStoredIn: 'macOS Keychain', account: { plan: 'pro', email: 'you@example.com' },
    sync: { phase: 'idle', enabled: true, recoveryConfirmed: true, keyEpoch: 1, devices: [mac], chats: 3, skipped: {}, lastSyncAt: Date.now() } };
  const joining = { ...base, sync: { ...base.sync, phase: 'needs-join', devices: [{ ...mac, trusted: false }] } };

  window.joined = false;
  window.devicesReads = 0;
  // Nekko Cloud as the computer last read it: the full read never repeats here, as with the page left open.
  const first = scenario === 'join' ? joining : base;
  f.bridge.cloudStatus = f.bridge.cloudRefresh = async () => first;
  f.bridge.onCloudStatus = () => () => {};
  f.bridge.syncRequestJoin = async () => ({ ...joining, sync: { ...joining.sync, phase: 'awaiting-approval', joinCode: 'TEST-ONLY-CODE-0000' } });
  f.bridge.syncDevices = async () => {
    window.devicesReads++;
    return window.joined ? { ...base, sync: { ...base.sync, devices: [mac, phone] } } : base;
  };
}

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ width: 1200, height: 900, x: -5000, y: -5000, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const errors = [];
  win.on('focus', () => errors.push('Fixture took focus'));
  // Other Settings groups (Storage, Import chats) render too, with bridges this fixture doesn't stub.
  const elsewhere = /StorageSettings|ImportBatchList|Could not render (Storage|Import chats)/;
  win.webContents.on('console-message', (e) => { if (e.level === 'error' && !elsewhere.test(e.message)) errors.push(e.message.slice(0, 1400)); });

  const run = (s) => win.webContents.executeJavaScript('(async () => { const r = await (' + s + '); return r instanceof Element ? true : r; })()', true);
  const wait = async (s, ms = 6000) => { for (let i = 0; i < ms / 100; i++) { if (await run(s)) return true; await sleep(100); } return false; };
  const q = (id) => 'document.querySelector(' + JSON.stringify('[data-testid=' + id + ']') + ')';

  function scrollTo(id) {
    const el = document.querySelector('[data-testid=' + id + ']');
    if (!el) return false;
    const pane = el.closest('.settings-content');
    pane.scrollTop += el.getBoundingClientRect().top - pane.getBoundingClientRect().top - 120;
    return true;
  }
  const capture = () => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { win.webContents.removeListener('paint', painted); reject(Error('No offscreen frame')); }, 2500);
    function painted(_event, _dirty, image) { clearTimeout(timeout); resolve(image.toPNG()); }
    win.webContents.once('paint', painted);
    win.webContents.invalidate();
  });
  const shot = async (name) => { await sleep(250); fs.writeFileSync(path.join(out, name + '.png'), await capture()); };

  async function open(scenario, target) {
    await run("layoutFixture.store.setState({ view:'chat' })");
    await sleep(150);
    await run('(' + stub + ')(' + JSON.stringify(scenario) + ')');
    await run("layoutFixture.store.setState({ view:'settings' })");
    await wait('document.querySelectorAll(".settings-nav-item").length > 0');
    await run('[...document.querySelectorAll(".settings-nav-item")].find((b) => b.textContent.trim() === "Nekko Cloud").click()');
    if (!(await wait(q(target)))) throw Error('Timed out: ' + target);
  }

  try {
    await win.loadFile(path.join(out, 'index.html'));
    await wait('!!window.layoutFixture');

    // The page is open; then the iPhone taps Ask to join. Nothing is clicked here.
    await open('synced', 'sync-devices');
    await run('(' + scrollTo + ')("sync-devices")');
    await run('window.joined = true');
    const appeared = await wait(q('sync-approve'), 7000);
    await run('(' + scrollTo + ')("sync-devices")');
    await shot('devices-7s-after-ask-to-join');
    checks.push({ appeared, reads: await run('window.devicesReads') });

    // A new computer's join instructions.
    await open('join', 'sync-request-join');
    await run(q('sync-request-join') + '.click()');
    if (!(await wait(q('sync-join-code')))) throw Error('No join code');
    await run('(' + scrollTo + ')("sync-join-code")');
    await shot('join-instructions');
    checks.push({ joinText: await run(q('sync-join-code') + '.previousElementSibling.textContent') });

    if (win.isVisible()) throw Error('Fixture became visible');
  } catch (e) { errors.push(e.stack || String(e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({ checks, errors }, null, 2));
  console.log(JSON.stringify({ checks, errors }));
  app.exit(errors.length ? 1 : 0);
});
