// Hidden, isolated evidence for Settings' pages with live examples (decision 0210):
// Account, Sync, Notifications, Look and layout and the pages under it, dark and
// light, 360 wide, and a recording of how each change moves.
// NEKKO_LAYOUT_SANDBOX=settings-pages-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs
// NEKKO_PAGES=things captures only Storage, Fleet, Recovery key and Plan and billing; NEKKO_PAGES=look the rest.
// (NEKKO_TEST_SOURCE=<main checkout> for "before"). Stub bridge only: no host, cloud or web.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir();
useProfile(app, out);
const unsafe = new RegExp('[<>/' + String.fromCharCode(0x2028, 0x2029) + ']', 'g');
const js = (v) => JSON.stringify(v).replace(unsafe, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const report = { captures: [], checks: [], errors: [] };
const now = Date.now();
const wants = (part) => !process.env.NEKKO_PAGES || process.env.NEKKO_PAGES === part;
const device = (id, label, thisDevice = false) => ({ id, label, fingerprint: 'AB12 CD34 EF56 7890', askedToJoin: false, createdAt: null, revoked: false, trusted: true, thisDevice });
const cloud = {
  signedIn: true, oauthPending: false, keysStoredIn: 'the system keychain',
  account: { email: 'you@example.com', plan: 'pro', canSync: true, staff: false, features: { billing: false, libraryCloud: true } },
  sync: {
    phase: 'idle', enabled: true, recoveryConfirmed: true, keyEpoch: 1, lastSyncAt: now - 60_000, error: null, progress: null, chats: 148, pushed: 0, pulled: 0, skipped: {}, fingerprint: null, joinCode: null,
    usage: { bytes: 2.1 * 2 ** 30, limit: 10 * 2 ** 30 }, kinds: { chats: true, library: true, reusable: true },
    devices: [device('d1', 'Studio PC', true), device('d2', 'MacBook Air'), device('d3', 'iPhone')],
  },
};

// Storage, a fleet and sync's recovery key, answered from memory. Names, sizes and the key are made up.
const KEY = 'K7QMX-2RTWB-9HFNC-V4JPD-X8S1G-3MZKA-Q6YTE-5BNRW-H2CV0-7DJXF-P9GKS';
const things = (low) => `(() => { const f = layoutFixture, b = f.bridge, GB = 1e9, wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let free = ${low ? 11 : 212}, caches = 4; const gone = new Set();
  b.getStorageUsage = async () => ({ measuredAt: Date.now() - 120000, measuring: false, disk: { total: 1000 * GB, free: free * GB }, worktreeBytes: {}, categories: [
    { id: 'worktrees', bytes: 62 * GB, detail: { count: 14, buildOutputBytes: 41 * GB } }, { id: 'runners', bytes: 48 * GB }, { id: 'models', bytes: 38 * GB, detail: { elsewhere: false } },
    { id: 'history', bytes: 6 * GB, detail: { picturesBytes: 1.9 * GB } }, { id: 'caches', bytes: caches * GB }, { id: 'other', bytes: 2 * GB }] });
  b.clearAppCaches = async () => { await wait(200); free += caches; caches = 0; };
  b.listRunnerImages = async () => [{ name: 'images/default', bytes: 20 * GB, modifiedAt: 0, inUse: true, kind: 'macos' }, { name: 'old-image', bytes: 28 * GB, modifiedAt: ${now} - 9e8, inUse: false, kind: 'other' }];
  const W = [['fix-sign-in', 'merged', 9.4], ['tidy-settings', 'merged', 7.1], ['image-uploads', 'pushed', 6.2], ['slow-query', 'merged', 4.8]];
  b.scanIdleWorktrees = async ({ action }) => action === 'cancel' ? null : { id: 1, total: 14, checked: 14, preview: { idle: W.filter(([n]) => !gone.has(n)).map(([n, reason, gb]) => ({ root: '/code/app/.worktrees/' + n, projectName: 'app', branch: n, head: 'abcdef12', reviewKey: n, bytes: gb * GB, reason })), kept: { recent: 6, dirty: 4 } } };
  b.removeWorktrees = async ([t]) => { await wait(500); const root = t.root ?? t; gone.add(root.split('/').pop()); free += 6; return { removed: [root], freed: 6 * GB, failed: [] }; };
  const pc = (deviceId, name, os, models, online, you = false) => ({ deviceId, name, os, arch: 'arm64', appVersion: '1', models: models.map((label) => ({ id: label, label })), online, seenAt: ${now} - 2e8, you, verified: true, reach: online && !you ? 'ready' : undefined });
  const org = { id: 'o1', name: 'Home', role: 'owner', hasKey: true, sharing: true, members: [{ userId: 'u1', email: 'you@example.com', role: 'owner', you: true }, { userId: 'u2', email: 'sam@example.com', role: 'member', you: false }], invites: [] };
  let orgs = [org], invites = [];
  f.fleet = (state) => { orgs = state === 'full' ? [org] : []; invites = state === 'invited' ? [{ id: 'i1', orgId: 'o2', orgName: 'Studio', role: 'member', invitedBy: 'sam@example.com', expiresAt: '2030-01-01T00:00:00Z' }] : []; f.cloudListeners.forEach((l) => l(f.cloud)); };
  b.orgList = async () => ({ orgs, invites }); b.orgGet = async () => ({ ...org, members: [...org.members], invites: [...org.invites] });
  b.fleetList = async () => ({ computers: [...(org.sharing ? [pc('d1', 'MacBook Air', 'macos', [], true, true)] : []), pc('d2', 'Basement server', 'linux', ['Qwen 3 Coder', 'Llama 4', 'Phi 5', 'gpt-oss 20B'], true), pc('d3', 'Studio PC', 'windows', ['Gemma 4', 'gpt-oss 120B'], true), pc('d4', 'Old ThinkPad', 'windows', [], false)] });
  b.fleetSetSharing = async (_id, on) => { org.sharing = on; return { orgId: 'o1', sharing: on, state: 'published' }; };
  b.orgInvite = async (_id, email, role) => { org.invites.push({ id: email, email, role, expiresAt: '2030-01-01T00:00:00Z' }); };
  b.connectFleetComputer = async () => { await wait(2400); throw Error('That computer did not answer.'); };
  b.orgAcceptInvite = async () => { orgs = [org]; invites = []; }; b.orgCreate = async (name) => { org.name = name; orgs = [org]; return org; };
  b.syncTurnOn = async () => { f.cloud = { ...f.cloud, sync: { ...f.cloud.sync, phase: 'idle', enabled: true, recoveryConfirmed: false } }; return { recoveryKey: '${KEY}', status: f.cloud }; };
  b.syncConfirmRecoveryKey = async (k) => { if (k !== '${KEY}') throw Error("That isn't the recovery key for this account."); f.cloud = { ...f.cloud, sync: { ...f.cloud.sync, recoveryConfirmed: true } }; f.cloudListeners.forEach((l) => l(f.cloud)); };
})()`;

app.whenReady().then(async () => {
  isolate(session, { devtools: true });
  // The recovery kit and invoices are downloads: a save dialog would show on screen.
  session.defaultSession.on('will-download', (event) => event.preventDefault());
  const win = new BrowserWindow({ width: 1100, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message.slice(0, 400)); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const check = async (name, expression) => report.checks.push({ name, ok: !!(await run(expression)) });
  const grab = async () => {
    // A frame asked for while the window resizes can fail; the next one is fine.
    for (let i = 0; ; i++) try { return await win.capturePage(undefined, { stayHidden: true }); } catch (e) { if (i > 20) throw e; await sleep(50); }
  };
  // A hidden window can hand back its last paint, so each shot takes one to throw away.
  // Nor does it run animations or animation frames unless something takes them, so waiting means taking frames.
  const settle = async (ms) => { const end = Date.now() + ms; while (Date.now() < end) { win.webContents.invalidate(); await grab(); await sleep(16); } };
  const shot = async (name, tall = true) => {
    await run('layoutFixture.store.setState({ toasts: [] })');
    const [w] = win.getContentSize();
    if (tall) { const h = await run("(document.querySelector('.settings-content')?.scrollHeight ?? 800) + (innerHeight - (document.querySelector('.settings-content')?.clientHeight ?? innerHeight))"); win.setContentSize(w, Math.min(2600, Math.max(700, Math.ceil(h)))); }
    await settle(900);
    const f = path.join(out, `${name}.png`); fs.writeFileSync(f, (await grab()).toPNG()); report.captures.push(path.basename(f));
    if (tall) win.setContentSize(w, 900);
  };
  const go = (page) => run(`window.dispatchEvent(new CustomEvent('nekko:settings-page', { detail: ${js(page)} }))`);
  const click = (selector) => run(`(() => { const b = [...document.querySelectorAll(${js(selector)})].find((x) => x.getClientRects().length); b?.focus({ preventScroll: true }); b?.click(); return !!b; })()`);
  const pick = (group, text) => run(`(() => { const b = [...document.querySelectorAll('[role=radiogroup][aria-label="${group}"] [role=radio]')].filter((x) => x.getClientRects().length).find((x) => x.textContent.trim().includes(${js(text)})); b?.focus({ preventScroll: true }); b?.click(); return !!b; })()`);
  const setCloud = (patch) => run(`(() => { const f = layoutFixture; f.cloud = { ...f.cloud, sync: { ...f.cloud.sync, ...${js(patch)} } }; f.cloudListeners.forEach((l) => l(f.cloud)); })()`);
  const press = (text, within = '') => run(`(() => { const b = [...document.querySelectorAll(${js(within)} + ' button')].filter((x) => x.getClientRects().length && !x.disabled).find((x) => x.textContent.trim().startsWith(${js(text)})); b?.focus({ preventScroll: true }); b?.click(); return !!b; })()`);
  const must = async (name, done) => report.checks.push({ name, ok: !!(await done) });
  const fill = (selector, text) => run(`(() => { const e = [...document.querySelectorAll(${js(selector)})].find((x) => x.getClientRects().length); if (!e) return false; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, ${js(text)}); e.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const bill = (state) => run(`layoutFixture.store.getState().setDevState(${js(state)})`);
  const open = async (settings) => {
    for (let i = 0; i < 100 && !(await run('!!window.layoutFixture')); i++) await sleep(100);
    await run(`(() => { const f = layoutFixture; f.cloud = ${js(cloud)}; f.cloudListeners = new Set();
      f.bridge.cloudStatus = async () => f.cloud; f.bridge.cloudRefresh = async () => f.cloud; f.bridge.onCloudStatus = (l) => { f.cloudListeners.add(l); return () => f.cloudListeners.delete(l); };
      f.bridge.claudeFolderTrust = async () => ({ trusted: [] }); f.bridge.syncDevices = async () => f.cloud; f.bridge.profilesRecolor = async (id, look) => { const p = f.settings.profiles?.find((x) => x.id === id) ?? { id, name: 'Personal', createdAt: 0 }; f.settings.profiles = [{ ...p, ...look }]; return f.settings.profiles[0]; }; f.bridge.orgList = async () => ({ orgs: [], invites: [] }); f.bridge.connectionsStatus = async () => ({ connections: [] }); (${things(false)});
      Object.assign(f.settings, { userName: 'Alex Rivera', mascotEnabled: true, themePreset: 'x-plum-dark', theme: 'dark', accent: '#c080b0', accent2: '#8ab4f8' }, ${js(settings)});
      f.store.setState({ settings: { ...f.settings }, view: 'chat' }); f.store.getState().applyTheme(); })()`);
    await sleep(300);
    await run("layoutFixture.store.setState({ view: 'settings' })");
    await sleep(1500);
  };
  // Frames at the pace they come, joined into a webm by the page's own recorder.
  const record = async (name, steps) => {
    // The app holds its loops still while another app is in front, as a hidden window always is.
    await run("document.documentElement.removeAttribute('data-app-inactive'); layoutFixture.store.setState({ toasts: [] })");
    const frames = []; let on = true;
    const loop = (async () => { while (on) { const t = Date.now(); frames.push({ t, png: (await grab()).resize({ width: 900 }).toJPEG(88).toString('base64') }); await sleep(Math.max(0, 33 - (Date.now() - t))); } })();
    for (const [act, wait] of steps) { await act(); await sleep(wait); }
    on = false; await loop;
    const maker = new BrowserWindow({ show: false, focusable: false, webPreferences: { sandbox: true, backgroundThrottling: false } });
    await maker.loadURL('data:text/html,<canvas></canvas>');
    const size = (await grab()).resize({ width: 900 }).getSize();
    await maker.webContents.executeJavaScript(`window.f = []; document.querySelector('canvas').width = ${size.width}; document.querySelector('canvas').height = ${size.height}; 0`);
    for (const f of frames) await maker.webContents.executeJavaScript(`new Promise((r) => { const i = new Image(); i.onload = () => { f.push({ i, t: ${f.t} }); r(0); }; i.src = 'data:image/jpeg;base64,${f.png}'; })`);
    const data = await maker.webContents.executeJavaScript(`(async () => { const c = document.querySelector('canvas'), x = c.getContext('2d'); const rec = new MediaRecorder(c.captureStream(60), { mimeType: 'video/webm;codecs=vp9', videoBitsPerSecond: 6e6 }); const parts = []; rec.ondataavailable = (e) => parts.push(e.data); rec.start(); const t0 = f[0].t, s = performance.now(); for (const k of f) { const d = k.t - t0 - (performance.now() - s); if (d > 0) await new Promise((r) => setTimeout(r, d)); x.drawImage(k.i, 0, 0); } await new Promise((r) => setTimeout(r, 200)); await new Promise((r) => { rec.onstop = r; rec.stop(); }); const b = new Uint8Array(await new Blob(parts).arrayBuffer()); let o = ''; for (let i = 0; i < b.length; i += 32768) o += String.fromCharCode(...b.subarray(i, i + 32768)); return btoa(o); })()`);
    // Every sixth frame on one sheet, to read the motion without playing it.
    const sheet = await maker.webContents.executeJavaScript(`(() => { const k = f.filter((_, i) => i % 6 === 0), w = 300, h = Math.round(w * f[0].i.height / f[0].i.width), c = document.createElement('canvas'); c.width = w * 8; c.height = h * Math.ceil(k.length / 8); const x = c.getContext('2d'); k.forEach((v, i) => x.drawImage(v.i, (i % 8) * w, Math.floor(i / 8) * h, w, h)); return c.toDataURL('image/jpeg', 0.85).split(',')[1]; })()`);
    fs.writeFileSync(path.join(out, `${name}-frames.jpg`), Buffer.from(sheet, 'base64'));
    fs.writeFileSync(path.join(out, `${name}.webm`), Buffer.from(data, 'base64')); maker.destroy(); report.captures.push(`${name}.webm (${frames.length} frames)`);
  };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await run("localStorage.setItem('nekko.chatMode', 'expert')");
    for (const mode of wants('look') ? ['dark', 'light'] : []) {
      win.reload(); await settle(1500);
      await open(mode === 'light' ? { theme: 'light', themePreset: 'x-plum-white', accent: '#5a2352', accent2: '#1d4ed8' } : {});
      for (const page of ['account', 'cloud', 'notifications', 'general', 'customize', ...(process.env.NEKKO_BEFORE ? [] : ['fonts', 'in-chat', 'steps', 'places', 'agents-page', 'motion', 'tone'])]) {
        // Panels of Look and layout are reached by their rows.
        if (['in-chat', 'steps', 'places', 'agents-page', 'motion', 'tone'].includes(page)) { await go('customize'); await settle(200); report.checks.push({ name: `row opens ${page}`, ok: await click(`[data-settings-open="${page}"]`) }); } else await go(page);
        await settle(600);
        await check(`${mode} ${page} is all there behind another app`, "document.documentElement.hasAttribute('data-app-inactive') && [...document.querySelectorAll('.settings-nested, .settings-hub-home, .notice[data-on=true], .sync-visual li')].filter((e) => e.getClientRects().length).every((e) => getComputedStyle(e).opacity === '1')");
        await run("document.documentElement.removeAttribute('data-app-inactive')");
        await shot(`${mode}-${page}`);
        await run("document.documentElement.dataset.appInactive = ''");
      }
      if (process.env.NEKKO_BEFORE) continue;
      await go('customize'); await settle(300);
      await pick('Density', 'Compact'); await pick('How the Agents page shows open chats', 'Tabs'); await pick('Message box', 'Panel'); await pick('Text size', '125');
      await settle(600); await shot(`${mode}-customize-changed`);
      await pick('Density', 'Comfortable'); await pick('How the Agents page shows open chats', 'Board'); await pick('Message box', 'Card'); await pick('Text size', '100');
      await go('notifications'); await pick('Desktop notifications', 'Off'); await settle(600); await shot(`${mode}-notifications-off`); await pick('Desktop notifications', 'Everything');
      await go('cloud'); await setCloud({ phase: 'paused', enabled: false }); await settle(600); await shot(`${mode}-sync-paused`); await setCloud({ phase: 'syncing', enabled: true }); await settle(900); await shot(`${mode}-sync-syncing`); await setCloud({ phase: 'idle' });
    }
    if (wants('things') && !process.env.NEKKO_BEFORE) {
      // Each page is on Account, and the one below it takes its head.
      const newKey = async () => { await setCloud({ phase: 'off', enabled: false }); await go('cloud'); await settle(300); await click('[data-testid="sync-turn-on"]'); await settle(900); };
      for (const mode of ['dark', 'light', 'narrow']) {
        win.reload(); await settle(1500);
        if (mode === 'narrow') { win.setContentSize(360, 800); await settle(300); }
        await open(mode === 'light' ? { theme: 'light', themePreset: 'x-plum-white', accent: '#5a2352', accent2: '#1d4ed8' } : {});
        const take = async (name) => { await must(`${mode} ${name} fits`, run("(() => { const c = document.querySelector('.settings-content'); return c.scrollWidth <= c.clientWidth + 1; })()")); await run("document.documentElement.removeAttribute('data-app-inactive')"); await shot(`${mode}-${name}`); };
        await go('storage'); await settle(600); await take('storage');
        await must('the Nekko Cloud side opens', pick('Where', 'Nekko Cloud')); await settle(400); await take('storage-cloud'); await pick('Where', 'This computer');
        await must('idle worktrees open', press('Review idle', '[data-storage-row]')); await settle(600); await take('storage-worktrees');
        await check('its head leads back to Storage', "[...document.querySelectorAll('[data-settings-back]')].filter((b) => b.getClientRects().length).map((b) => b.textContent).join() === '←Storage'");
        await click('[data-settings-back]'); await settle(300);
        await check('back gives the focus to the button that opened it', "document.activeElement?.textContent.startsWith('Review idle')");
        await run(things(true)); await click('[data-storage-refresh]'); await settle(700); await take('storage-full'); await run(things(false));
        await go('fleet'); await settle(900); await take('fleet');
        await run("layoutFixture.fleet('none')"); await settle(3400); await take('fleet-none');
        await run("layoutFixture.fleet('invited')"); await settle(3400); await take('fleet-invited'); await run("layoutFixture.fleet('full')");
        await newKey(); await take('key-save');
        await must('on to checking', click('[data-testid="recovery-continue"]')); await settle(300); await fill('[data-testid="recovery-typed"]', KEY.replace('V4JPD', 'V4JP0')); await settle(500); await take('key-wrong');
        await fill('[data-testid="recovery-typed"]', KEY); await settle(900); await take('key-saved');
        for (const state of ['Free', 'Trial', 'Active', 'Failed', 'Ending', 'Ended']) { await bill(`billing${state}`); await go('plan'); await settle(1300); await take(`plan-${state.toLowerCase()}`); }
        await bill('billingActive'); await settle(900); await pick('How often you pay', 'Yearly'); await settle(900); await click('[data-testid="billing-change-card"]'); await click('[data-testid="billing-details-edit"]'); await settle(600); await take('plan-changing');
        await bill(null);
      }
      win.setContentSize(1100, 900); win.reload(); await settle(1500); await open({});
      const nap = async () => {}, toTop = () => run("document.querySelector('.settings-content').scrollTo({ top: 0, behavior: 'smooth' })"), down = (n) => run(`document.querySelector('.settings-content').scrollTo({ top: ${n}, behavior: 'smooth' })`);
      await go('account'); await settle(400); await click('.member-action button'); await settle(600); await click('[data-settings-back]'); await settle(300);
      await check('leaving your profile gives the focus back to Edit', "document.activeElement?.textContent === 'Edit'");
      await go('storage'); await settle(900);
      await record('motion-storage', [[nap, 400], [() => press('Clear', '[data-storage-row="caches"]'), 800], [() => press('Clear 4', '[data-storage-row="caches"]'), 1500], [() => pick('Where', 'Nekko Cloud'), 1000], [() => pick('Where', 'This computer'), 900],
        [() => press('Review idle', '[data-storage-row]'), 900], [() => press('Select all'), 500], [() => press('Review removal'), 700], [() => press('Remove 4'), 4200], [() => press('Done'), 900]]);
      await go('fleet'); await settle(900);
      await record('motion-fleet', [[nap, 500], [() => click('[data-testid="org-share"] [role=switch]'), 1300], [() => click('[data-testid="org-share"] [role=switch]'), 1300], [() => click('[data-testid="org-open-chat"]'), 2800], [() => down(900), 600], [() => fill('[data-testid="org-invite-email"]', 'jo@example.com'), 300], [() => press('Invite', '[data-testid="org-invite-form"]'), 1000]]);
      await newKey();
      await record('motion-recovery-key', [[nap, 400], [() => run("navigator.clipboard.writeText = async () => {}; 0"), 0], [() => click('[data-testid="recovery-copy"]'), 1100], [() => click('[data-testid="recovery-kit"]'), 1000], [() => click('[data-testid="recovery-continue"]'), 800],
        [() => fill('[data-testid="recovery-typed"]', 'K7QMX'), 500], [() => fill('.key-groups input:nth-child(2)', '2RTW8'), 900], [() => fill('.key-groups input:nth-child(2)', KEY), 1800]]);
      await bill('billingTrial'); await go('plan'); await settle(200);
      await record('motion-plan', [[nap, 1400], [() => click('[data-testid="billing-add-pm-btn"]'), 1100], [() => click('[data-card="visa-declines"]'), 1100], [() => click('[data-card="visa-success"]'), 1500], [toTop, 900],
        [() => bill('billingActive'), 1100], [() => down(420), 600], [() => pick('How often you pay', 'Yearly'), 1300], [() => click('[data-testid="billing-change-confirm"]'), 1300], [() => click('.invoice-get'), 700], [() => down(2000), 500], [() => click('[data-testid="billing-cancel"]'), 700], [() => click('[data-testid="billing-cancel-confirm-btn"]'), 200], [toTop, 1400], [() => click('[data-testid="billing-resume"]'), 1300]]);
      await bill(null);
      // A terminal whose output showed a pull request keeps the number in Compact.
      await run("(() => { const s = document.createElement('div'); s.id = 'terminal-pr'; s.innerHTML = '<div class=\"agent-chip\"><div class=\"agent-chip-model\"><span data-terminal-pr>PR #12</span></div></div><div class=\"agent-chip\"><div class=\"agent-chip-model\">Model</div></div>'; document.body.append(s); document.documentElement.dataset.themeDensity = 'compact'; })()"); await settle(400);
      await check("compact keeps a terminal's pull request", "(() => { const o = [...document.querySelectorAll('#terminal-pr .agent-chip-model')].map((e) => getComputedStyle(e).opacity); document.querySelector('#terminal-pr').remove(); return o.join() === (matchMedia('(hover: hover)').matches ? '1,0' : '1,1'); })()");
    }
    if (wants('look') && !process.env.NEKKO_BEFORE) {
      win.setContentSize(360, 800); await settle(500);
      for (const page of ['account', 'cloud', 'notifications', 'customize', 'fonts']) { await go(page); await settle(500); await check(`${page} fits 360`, "(() => { const c = document.querySelector('.settings-content'); return c.scrollWidth <= c.clientWidth + 1; })()"); await shot(`narrow-${page}`); }
      win.setContentSize(1100, 900);
      win.reload(); await settle(1500); await open({});
      // The way back: the row you pressed has the focus and the list is where it was.
      await go('customize'); await settle(400);
      await run("document.querySelector('.settings-content').scrollTop = 700"); const at = await run("document.querySelector('.settings-content').scrollTop");
      await click('[data-settings-open="motion"]'); await settle(400);
      await check('a nested page starts at its top, with its way back focused', "document.querySelector('.settings-content').scrollTop === 0 && document.activeElement?.hasAttribute('data-settings-back')");
      await click('[data-settings-back]'); await settle(300);
      await check('back returns to the row, where the list was', `document.activeElement?.dataset.settingsOpen === 'motion' && Math.abs(document.querySelector('.settings-content').scrollTop - ${at}) < 2`);
      await run("document.querySelector('.settings-content').scrollTop = 0");
      const top = () => run("document.querySelector('.settings-content').scrollTop = 330"), nap = async () => {};
      await record('motion-look', [[nap, 500], [() => pick('Light or dark', 'Light'), 1000], [() => pick('Light or dark', 'Dark'), 1000], [() => click('[data-theme-tile="nord"]'), 800], [() => click('[data-theme-tile="x-plum-white"]'), 800],
        [top, 500], [() => pick('Density', 'Compact'), 900], [() => pick('How the Agents page shows open chats', 'Tabs'), 900], [() => pick('Message box', 'Panel'), 900], [() => pick('How the Agents page shows open chats', 'Board'), 800], [() => pick('Message box', 'Card'), 300], [() => pick('Density', 'Comfortable'), 800]]);
      await go('notifications'); await settle(600);
      await record('motion-notifications-and-sync', [[nap, 400], [() => pick('Desktop notifications', 'needed'), 900], [() => pick('Desktop notifications', 'Off'), 900], [() => pick('Desktop notifications', 'Everything'), 1000],
        [() => go('cloud'), 1200], [() => setCloud({ phase: 'syncing' }), 2600], [() => setCloud({ phase: 'paused', enabled: false }), 900], [() => setCloud({ phase: 'idle', enabled: true }), 800],
        [() => go('account'), 600], [() => run("document.querySelector('.settings-content').scrollTop = 420"), 400], [() => click('.cat-choices [role=radio][aria-checked=false]'), 800]]);
      await go('customize'); await settle(300); await click('[data-settings-open="in-chat"]'); await settle(400);
      await record('motion-nested-pages', [[nap, 400], [() => click('[data-piece-row="changes"] [role=switch]'), 700], [() => click('[data-piece-row="stats"] [role=switch]'), 900], [() => click('[data-settings-back]'), 700], [() => click('[data-settings-open="places"]'), 700], [() => click('[aria-label="Show Library in sidebar"]'), 700], [() => click('[aria-label="Show Library in sidebar"]'), 700]]);
      // Compact in the app's own chat list.
      for (const density of ['comfortable', 'compact']) { await run(`layoutFixture.store.setState({ settings: { ...layoutFixture.store.getState().settings, density: '${density}' } }); layoutFixture.store.getState().applyTheme(); layoutFixture.store.setState({ view: 'command' })`); await settle(1200); await shot(`list-${density}`, false); }
      // Compact: the last chat of a group shows its model line whole, past the group's own edge.
      const last = await run("(() => { const e = [...document.querySelectorAll('[data-agent-group]')].map((g) => [...g.querySelectorAll('.agent-chip')].filter((c) => c.querySelector('.agent-chip-model:not(:has([data-session-pr-chip]))')).at(-1)).find(Boolean); if (!e) return null; e.dataset.lastChip = ''; const r = e.getBoundingClientRect(); return { x: Math.round(r.left + 40), y: Math.round(r.top + r.height / 2) }; })()");
      if (last) { win.webContents.sendInputEvent({ type: 'mouseMove', ...last }); await settle(1000); }
      await check("compact shows the last chat's model line whole", "(() => { const m = document.querySelector('[data-last-chip] .agent-chip-model'); if (!m) return false; const r = m.getBoundingClientRect(); return getComputedStyle(m).opacity === '1' && r.height > 10 && getComputedStyle(m).pointerEvents === 'none' && (m.style.pointerEvents = 'auto', m.contains(document.elementFromPoint(r.left + 14, r.bottom - 3))); })()");
      await shot('list-compact-hover', false);
    }
    if (win.isVisible()) throw Error('fixture became visible');
  } catch (e) { report.errors.push(String(e.stack || e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  app.exit(report.errors.length ? 1 : 0);
});
