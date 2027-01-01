// Fleet > Computers with two organizations: every computer once, and the filter (#6343).
// Real FleetView via the layout fixture; synthetic bridge only. Hidden, off-screen, non-focusable.
//   NEKKO_LAYOUT_SANDBOX=fleet-organizations-sandbox.cjs NEKKO_TEST_LABEL=after node apps/desktop/scripts/layout-evidence-integration.cjs
// Baseline: add NEKKO_TEST_SOURCE=<base worktree> NEKKO_TEST_LABEL=before. PNGs land in .shots/fleet-organizations.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Use layout-evidence-integration.cjs');
const before = !!process.env.NEKKO_TEST_SOURCE;
const shots = path.resolve(out, '../../../.shots/fleet-organizations');
fs.mkdirSync(shots, { recursive: true });
useProfile(app, out, { sessionData: true });
app.disableHardwareAcceleration();
const unsafe = new RegExp('[<>/' + String.fromCharCode(0x2028, 0x2029) + ']', 'g');
const js = (v) => JSON.stringify(v).replace(unsafe, (c) => String.fromCharCode(92) + 'u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const report = { before, checks: [], captures: [], errors: [] };

function stub() {
  const b = window.nekko, now = Date.now();
  const state = { signedIn: true, account: { plan: 'pro', email: 'you@example.com', features: { billing: true } }, sync: { phase: 'idle', enabled: true, recoveryConfirmed: true, keyEpoch: 1, devices: [], chats: 3, skipped: {} } };
  const model = (label) => ({ id: label, label, runtime: 'llama' });
  const pc = (deviceId, name, over) => ({ deviceId, name, os: 'linux', arch: 'x64', appVersion: '1', models: [], online: true, seenAt: now, you: false, verified: true, reach: 'ready', ...over });
  const me = pc('aaaaaaaa-aaaa-4000', 'Mac', { you: true, reach: 'you' }), studio = pc('bbbbbbbb-bbbb-4000', 'Studio', { models: [model('Qwen 32B')] });
  const theirs = (ownerEmail, over) => ({ reach: 'other-account', ownerEmail, ...over });
  const lists = {
    n: [me, studio, pc('e1', 'Kai’s laptop', theirs('kai@example.com', { models: [model('Gemma 12B')], runners: [{ label: 'mac', state: 'running', busy: 1, slots: 2 }] }))],
    o: [studio, pc('e2', 'Dana’s workstation', theirs('dana@example.com', { models: [model('Llama 70B'), model('Qwen 8B')] })), pc('e3', 'Build box', theirs('dana@example.com', { online: false, seenAt: now - 7200e3 }))],
  };
  const orgs = [{ id: 'n', name: 'Nekko Labs', role: 'owner', hasKey: true, sharing: true }, { id: 'o', name: 'Opkalla', role: 'member', hasKey: true, sharing: false }];
  window.failOrg = '';
  localStorage.setItem('nekko.fleetAsk.declined', JSON.stringify(['you@example.com|o']));
  b.cloudStatus = b.cloudRefresh = async () => state;
  b.onCloudStatus = () => () => {};
  b.orgList = async () => ({ orgs, invites: [] });
  b.orgGet = async (id) => ({ ...orgs.find((o) => o.id === id), members: [], invites: [] });
  b.fleetSetSharing = async (id, on) => { orgs.find((o) => o.id === id).sharing = on; return { orgId: id, sharing: on, state: 'online' }; };
  b.fleetList = async (id) => { if (window.failOrg === id) throw Error('Nekko Cloud is not answering.'); return { orgId: id, orgKeyId: 1, computers: lists[id] }; };
  const link = (id, name, icon) => ({ id, name, icon, state: 'online', read: true, change: true, relayUrl: 'wss://relay.example.com', alts: [], pairedAt: 1, color: 1, account: true, route: null });
  const computers = [link('fbbbbbbbbbbb', 'Studio', 'tower'), link('ff00ff00ff00', 'Home mini', 'mini')];
  b.listComputers = async () => computers;
  layoutFixture.store.setState({ computers });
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
  const pick = async (word) => { await run(`([...document.querySelectorAll('[data-fleet-page] [role=radio]')].find(b=>b.textContent===${js(word)}).click(),0)`); await sleep(300); };
  const names = () => run(`[...document.querySelectorAll('[data-fleet-page] [data-row-title]')].map(e=>e.textContent).join('|')`);
  const fits = () => run(`(()=>{const g=document.querySelector('[data-fleet-page]').getBoundingClientRect();return [...document.querySelectorAll('[data-fleet-page] *')].every(e=>e.getBoundingClientRect().right<=g.right+1)})()`);
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 100 && !(await run('!!window.layoutFixture')); i++) await sleep(100);
    await run(`(()=>{const h=document.documentElement;const off=()=>h.removeAttribute('data-app-inactive');off();new MutationObserver(off).observe(h,{attributes:true,attributeFilter:['data-app-inactive']})})()`);
    await sleep(700);
    await run(`(${stub})()`);
    await run(`(async()=>{const s=layoutFixture.store,st=s.getState().settings;const next=await window.nekko.updateSettings({experimental:{...(st.experimental||{}),fleet:true}});s.setState({settings:{...st,...next}});s.getState().setView('fleet')})()`);
    await sleep(900);
    if (await has('.fleet-guide')) { await click('[data-fleet-setup-open]'); await sleep(400); }
    await run(`([...document.querySelectorAll('[data-fleet-page] [role=tab]')].find(b=>b.textContent==='Computers').click(),0)`);
    await sleep(800);
    await shot('1-all');
    if (!before) {
      check('each computer once', (await names()) === 'This computer|Studio|Home mini|Dana’s workstation|Kai’s laptop|Build box');
      await run(`(document.documentElement.dataset.theme='light',0)`); await shot('1-all-light');
      await run(`(document.documentElement.dataset.theme='dark',0)`);
      await pick('Opkalla');
      check('one organization', (await names()) === 'Studio|Dana’s workstation|Build box');
      check('its list names no other', !(await run(`[...document.querySelectorAll('[data-fleet-page] [data-row-detail]')].some(e=>e.textContent.includes('Nekko Labs'))`)));
      await shot('2-opkalla');
      await run(`([...document.querySelectorAll('[data-fleet-note=join] button')][0].click(),0)`); await wait('[data-add-computer]'); await shot('3-add');
      await run(`([...document.querySelectorAll('[data-add-computer] button')].find(b=>b.textContent==='Not now').click(),0)`); await sleep(300);
      await pick('Just me'); check('just me', (await names()) === 'This computer|Studio|Home mini');
      await pick('All');
      win.setContentSize(620, 900); await sleep(500); check('narrow: nothing runs off the side', await fits()); await shot('4-narrow');
      win.setContentSize(1300, 900);
      // A failed first read: leave the page, fail one, come back.
      await run(`(window.failOrg='o',layoutFixture.store.getState().setView('models'),0)`); await sleep(600);
      await run(`(layoutFixture.store.getState().setView('fleet'),0)`); await sleep(600);
      await run(`([...document.querySelectorAll('[data-fleet-page] [role=tab]')].find(b=>b.textContent==='Computers').click(),0)`); await sleep(700);
      check('one that fails says so and hides no other', (await has('[data-fleet-note=error-o]')) && (await names()).includes('Kai’s laptop'));
      await shot('5-failed');
    }
    if (win.isVisible() || win.isFocused()) throw Error('Unsafe window state');
  } catch (e) { report.errors.push(String(e.stack || e)); await shot('failed').catch(() => {}); }
  finally {
    fs.writeFileSync(path.join(shots, (before ? 'before-' : 'after-') + 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    win.destroy(); app.exit(report.errors.some((e) => !/^console:/.test(e)) || report.checks.some((c) => !c.value) ? 1 : 0);
  }
});
