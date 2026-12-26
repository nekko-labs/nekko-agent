// Fleet's setup for a team or company, on the Fleet page: sign in, unlock, name a fleet, share computers,
// invite people, then the Team tab. Real FleetView via the layout fixture; synthetic bridge only.
// Hidden, off-screen, non-focusable; renderer input only.
//   NEKKO_LAYOUT_SANDBOX=fleet-team-sandbox.cjs NEKKO_TEST_LABEL=after node apps/desktop/scripts/layout-evidence-integration.cjs
// Baseline: add NEKKO_TEST_SOURCE=<base worktree> NEKKO_TEST_LABEL=before. PNGs land in .shots/fleet-team.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Use layout-evidence-integration.cjs');
const before = !!process.env.NEKKO_TEST_SOURCE;
const shots = path.resolve(out, '../../../.shots/fleet-team');
fs.mkdirSync(shots, { recursive: true });
useProfile(app, out, { sessionData: true });
app.disableHardwareAcceleration();
const unsafe = new RegExp('[<>/' + String.fromCharCode(0x2028, 0x2029) + ']', 'g');
const js = (v) => JSON.stringify(v).replace(unsafe, (c) => String.fromCharCode(92) + 'u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const report = { before, checks: [], captures: [], errors: [] };

function stub(scenario) {
  const b = window.nekko;
  const base = { signedIn: true, account: { plan: 'pro', email: 'you@example.com', features: { billing: true } }, sync: { phase: 'idle', enabled: true, recoveryConfirmed: true, keyEpoch: 1, devices: [], chats: 3, skipped: {} } };
  const state = scenario === 'signed-out' ? { signedIn: false, account: null, sync: { phase: 'signed-out', devices: [], skipped: {} } }
    : scenario === 'locked' ? { ...base, sync: { ...base.sync, phase: 'needs-join' } } : base;
  const now = Date.now();
  let org = null;
  const computers = [
    { deviceId: 'd2', name: 'Render box', os: 'linux', online: true, lastSeenAt: now, models: [{ id: 'qwen3-32b', name: 'qwen3-32b' }], you: true, yours: true, reach: 'ready' },
    { deviceId: 'd3', name: 'Front desk', os: 'windows', online: false, lastSeenAt: now - 7200e3, models: [{ id: 'qwen3-8b', name: 'qwen3-8b' }], you: false, yours: true, reach: 'ready' },
  ];
  b.cloudStatus = b.cloudRefresh = async () => state;
  b.onCloudStatus = () => () => {};
  b.orgList = async () => ({ orgs: org ? [org] : [], invites: [] });
  b.orgGet = async () => org;
  b.orgCreate = async (name) => (org = { id: 'o1', name, role: 'owner', hasKey: true, sharing: false, members: [{ userId: 'a1', email: 'you@example.com', role: 'owner', you: true }], invites: [] });
  b.orgInvite = async (_id, email, role) => { org = { ...org, invites: [...org.invites, { id: 'i' + org.invites.length, email, role, expiresAt: now + 7 * 864e5 }] }; return org; };
  b.fleetSetSharing = async (_id, on) => (org = { ...org, sharing: on });
  b.fleetList = async () => ({ computers: org?.sharing ? computers : [] });
}

app.whenReady().then(async () => {
  isolate(session);
  const win = new BrowserWindow({ width: 1300, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -10000, y: -10000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('show', () => report.errors.push('Became visible'));
  win.on('focus', () => report.errors.push('Took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push('console: ' + String(e.message).slice(0, 300)); });
  const run = (code) => win.webContents.executeJavaScript(code, true);
  const has = (sel) => run(`!!document.querySelector(${js(sel)})`);
  const wait = async (sel) => { for (let i = 0; i < 80; i++) { if (await has(sel)) return; await sleep(100); } throw Error('Missing ' + sel); };
  const click = (sel) => run(`(document.querySelector(${js(sel)}).click(), 0)`);
  const check = (name, value) => report.checks.push({ name, value: !!value });
  const fill = (sel, value) => run(`(()=>{const e=document.querySelector(${js(sel)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${js(value)});e.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  const shot = async (name) => {
    await run(`document.querySelectorAll('button[aria-label=Dismiss]').forEach(b=>b.click())`);
    await sleep(400);
    await win.webContents.capturePage(undefined, { stayHidden: true });
    await sleep(100);
    const file = path.join(shots, (before ? 'before-' : 'after-') + name + '.png');
    fs.writeFileSync(file, (await win.webContents.capturePage(undefined, { stayHidden: true })).toPNG());
    report.captures.push(file);
  };
  const open = async (scenario) => {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 100 && !(await run('!!window.layoutFixture')); i++) await sleep(100);
    await run(`(()=>{const h=document.documentElement;const off=()=>h.removeAttribute('data-app-inactive');off();new MutationObserver(off).observe(h,{attributes:true,attributeFilter:['data-app-inactive']})})()`);
    await sleep(700);
    await run(`(${stub})(${js(scenario)})`);
    await run(`(async()=>{const s=layoutFixture.store,st=s.getState().settings;const next=await window.nekko.updateSettings({experimental:{...(st.experimental||{}),fleet:true}});s.setState({settings:{...st,...next}});s.getState().setView('fleet')})()`);
    await sleep(700);
    if (!(await has('[data-fleet-company]'))) await click('[data-fleet-setup-open]');
    await wait('[data-fleet-company]');
    await click('[data-fleet-company]');
    await sleep(900);
  };
  try {
    win.setContentSize(1300, 900);
    await open('ready');
    if (before) {
      check('baseline: the button leaves for Settings', !(await has('[data-fleet-page]')));
      await shot('1-team');
    } else {
      check('My team or company stays on the Fleet page', (await has('[data-fleet-page]')) && (await has('[data-fleet-team=team]')));
      await shot('1-team');
      await fill('[data-testid=org-create-name]', 'Acme Studio'); await sleep(200);
      await click('[data-testid=org-create-submit]'); await wait('[data-fleet-team=shared]');
      check('nothing is shared until asked', await run(`document.querySelector('[data-testid=org-share] [role=switch]').getAttribute('aria-checked')==='false'`));
      await click('[data-testid=org-share] [role=switch]');
      for (let i = 0; i < 60 && !(await run(`document.querySelector('[data-fleet-team]').textContent.includes('Render box')`)); i++) await sleep(100);
      check('shared computers arrive in the list', await run(`document.querySelector('[data-fleet-team]').textContent.includes('Render box')`));
      await shot('2-shared');
      win.setContentSize(620, 900); await sleep(500);
      check('narrow: nothing runs off the side', await run(`(()=>{const g=document.querySelector('.fleet-guide').getBoundingClientRect();return [...document.querySelectorAll('.fleet-guide *')].every(e=>e.getBoundingClientRect().right<=g.right+9)})()`));
      await shot('2-shared-narrow');
      win.setContentSize(1300, 900); await sleep(400);
      await click('[data-fleet-team-next]'); await wait('[data-fleet-team=people]');
      await shot('3-people');
      await run(`(document.documentElement.dataset.theme='light',0)`); await shot('3-people-light');
      await run(`(document.documentElement.dataset.theme='dark',0)`);
      await click('[data-fleet-team-next]'); await sleep(800);
      check('it ends on the Team tab', !(await has('[data-fleet-setup]')) && (await run(`document.querySelector('[data-fleet-page] [role=tab][aria-selected=true]').textContent.trim()`)) === 'Team');
      await shot('4-team-tab');
      await open('signed-out');
      check('signed out: sign-in is offered here', await has('[data-fleet-page] [data-fleet-team-sign-in]'));
      await shot('5-signed-out');
      await click('[data-fleet-team-sign-in]'); await sleep(700);
      check('the sign-in window opens over Fleet', (await has('[role=dialog]')) && (await has('[data-fleet-page]')));
      await shot('5-sign-in');
      await open('locked');
      check('locked: unlocking is offered here', await has('[data-fleet-page] [data-fleet-team-gate=locked] button'));
      await shot('6-locked');
    }
    if (win.isVisible() || win.isFocused()) throw Error('Unsafe window state');
  } catch (e) { report.errors.push(String(e.stack || e)); await shot('failed').catch(() => {}); }
  finally {
    fs.writeFileSync(path.join(shots, (before ? 'before-' : 'after-') + 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    win.destroy(); app.exit(report.errors.some((e) => !/^console:/.test(e)) || report.checks.some((c) => !c.value) ? 1 : 0);
  }
});
