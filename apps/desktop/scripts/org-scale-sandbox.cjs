// Hidden check of Settings > Account > Fleet with 5,000 computers and people (#5857). Run through
// NEKKO_LAYOUT_SANDBOX=org-scale-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Missing evidence directory');
useProfile(app, out);
const N = Number(process.env.NEKKO_ORG_SIZE || 5000);
// Baseline (NEKKO_TEST_SOURCE=<base worktree>): the same lists without the find field, drawn in full.
const before = !!process.env.NEKKO_TEST_SOURCE;
const checks = [], errors = [], numbers = {};

function stub(n) {
  const f = window.layoutFixture;
  f.settings.guardrails = [];
  f.bridge.telemetryStatus = async () => ({ configured: false });
  f.bridge.claudeFolderTrust = async () => ({ waiting: [], trusted: [] });
  f.bridge.engineModels = async () => [];
  f.bridge.listRemoteDevices = async () => [];
  f.bridge.getRemoteStatus = async () => ({ enabled: false });
  const state = { signedIn: true, keysStoredIn: 'Keychain', account: { plan: 'team', email: 'you@example.com' }, sync: { phase: 'idle', enabled: true, recoveryConfirmed: true, keyEpoch: 1, devices: [], chats: 3, skipped: {} } };
  f.bridge.cloudStatus = f.bridge.cloudRefresh = async () => state;
  f.bridge.onCloudStatus = () => () => {};
  const pad = (i) => String(i).padStart(4, '0');
  const members = Array.from({ length: n }, (_, i) => ({ userId: 'u' + i, email: i ? 'person' + pad(i) + '@example.com' : 'you@example.com', role: i ? 'member' : 'owner', addedAt: '2026-12-01T00:00:00Z', you: !i }));
  const computers = Array.from({ length: n }, (_, i) => ({ deviceId: 'd' + i, name: (i % 3 ? 'desk-' : 'build-') + pad(i), os: ['macos', 'windows', 'linux'][i % 3], arch: 'arm64', appVersion: '1', models: [], online: i % 4 !== 0, seenAt: Date.now() - 3600000, you: !i, verified: true, reach: 'other-account', ownerEmail: members[i].email }));
  const org = { id: 'org', name: 'Example company', role: 'owner', keyId: 1, memberCount: n, createdAt: '2026-12-01T00:00:00Z', hasKey: true, sharing: true, members, invites: [] };
  f.bridge.orgList = async () => ({ orgs: [org], invites: [] });
  f.bridge.orgGet = async () => org;
  f.bridge.fleetList = async () => ({ orgId: 'org', orgKeyId: 1, computers });
}

app.whenReady().then(async () => {
  isolate(session, { devtools: true });
  const win = new BrowserWindow({ width: 1200, height: 900, x: -5000, y: -5000, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => errors.push('Fixture took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') errors.push(e.message.slice(0, 600)); });
  const run = (s) => win.webContents.executeJavaScript('(async () => { const r = await (' + s + '); return r instanceof Element ? true : r; })()', true);
  const wait = async (s) => { for (let i = 0; i < 100; i++) { if (await run(s)) return; await sleep(100); } throw Error('Timed out: ' + s); };
  const check = async (name, s) => { await wait(s); checks.push(name); };
  // JSON for inside evaluated code: escapes the characters that could end the string or the script.
  const js = (v) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  const box = (id) => `document.querySelector('[data-testid=${id}]')`;
  const rows = (id, row) => `${box(id)}.querySelectorAll('${row}').length`;
  const shot = async (name) => { win.webContents.invalidate(); await sleep(300); fs.writeFileSync(path.join(out, name + '.png'), (await win.webContents.capturePage(undefined, { stayHidden: true })).toPNG()); };
  const show = (id) => run(`${box(id)}.scrollIntoView({ block: 'start', behavior: 'instant' })`);
  // Time from the action to the frame after React drew it.
  const timed = (action) => run(`new Promise((done) => { const t = performance.now(); ${action}; requestAnimationFrame(() => setTimeout(() => done(performance.now() - t))); })`);
  const type = (id, value) => `(() => { const el = ${box(id)}.querySelector('[data-testid=long-list-find]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${js(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`;
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await wait('!!window.layoutFixture');
    await run(`(${stub})(${N})`);
    for (const [label, width] of [['wide', 1200], ['narrow', 390]]) {
      win.setContentSize(width, 900);
      await run("layoutFixture.store.setState({ view: 'chat' })");
      await sleep(150);
      await run("layoutFixture.store.setState({ view: 'settings' })");
      await sleep(300);
      await run("window.dispatchEvent(new CustomEvent('nekko:settings-page', { detail: 'cloud' }))");
      await wait('!!document.querySelector("#settings-fleet button[aria-expanded]")');
      await run('document.querySelector("#settings-fleet button[aria-expanded=false]")?.click()');
      await check(label + ': the Fleet panel is open', `${box('org-computers')}?.getBoundingClientRect().height > 1000`);
      await sleep(500);
      if (before) {
        numbers[label + ' computer rows drawn'] = await run(rows('org-computers', '[data-testid=org-computer]'));
        await show('org-computers');
        await shot('computers-' + label);
        await show('org-members');
        await shot('members-' + label);
        continue;
      }
      await check(label + ': draws the first 50 computers', `!!${box('org-computers')} && ${rows('org-computers', '[data-testid=org-computer]')} === 50`);
      await check(label + ': draws the first 50 members', `${rows('org-members', 'li')} === 50`);
      await check(label + ': this computer is first', `${box('org-computer')}.dataset.you === 'true'`);
      await show('org-computers');
      await shot('computers-' + label);
      numbers[label + ' find ms'] = await timed(type('org-computers', 'person4321'));
      await check(label + ': finds one computer by its owner', `${rows('org-computers', '[data-testid=org-computer]')} === 1`);
      await shot('found-' + label);
      await run(type('org-computers', 'no such thing'));
      await check(label + ': says when nothing matches', `${box('org-computers')}.textContent.includes('Nothing matches')`);
      await run(type('org-computers', ''));
      numbers[label + ' show more ms'] = await timed(`${box('org-computers')}.querySelector('[data-testid=long-list-more]').click()`);
      await check(label + ': shows 100 more', `${rows('org-computers', '[data-testid=org-computer]')} === 150`);
      await show('org-members');
      await check(label + ': the members are on screen', `(() => { const r = ${box('org-members')}.getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight; })()`);
      await shot('members-' + label);
      await check(label + ': nothing spills sideways', 'document.documentElement.scrollWidth <= innerWidth');
    }
    if (win.isVisible()) throw Error('Fixture became visible');
  } catch (e) { errors.push(e.stack || String(e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({ checks, numbers, errors }, null, 2));
  console.log(JSON.stringify({ checks, numbers, errors }, null, 1));
  app.exit(errors.length ? 1 : 0);
});
