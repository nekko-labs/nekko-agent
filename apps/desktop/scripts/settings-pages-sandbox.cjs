// Hidden, isolated evidence for Settings' pages with live examples (decision 0210):
// Account, Sync, Notifications, Look and layout and the pages under it, dark and
// light, 360 wide, and a recording of how each change moves.
// NEKKO_LAYOUT_SANDBOX=settings-pages-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs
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

app.whenReady().then(async () => {
  isolate(session, { devtools: true });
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
  const click = (selector) => run(`(() => { const b = [...document.querySelectorAll(${js(selector)})].find((x) => x.getClientRects().length); b?.click(); return !!b; })()`);
  const pick = (group, text) => run(`(() => { const b = [...document.querySelectorAll('[role=radiogroup][aria-label="${group}"] [role=radio]')].filter((x) => x.getClientRects().length).find((x) => x.textContent.trim().includes(${js(text)})); b?.click(); return !!b; })()`);
  const setCloud = (patch) => run(`(() => { const f = layoutFixture; f.cloud = { ...f.cloud, sync: { ...f.cloud.sync, ...${js(patch)} } }; f.cloudListeners.forEach((l) => l(f.cloud)); })()`);
  const open = async (settings) => {
    for (let i = 0; i < 100 && !(await run('!!window.layoutFixture')); i++) await sleep(100);
    await run(`(() => { const f = layoutFixture; f.cloud = ${js(cloud)}; f.cloudListeners = new Set();
      f.bridge.cloudStatus = async () => f.cloud; f.bridge.cloudRefresh = async () => f.cloud; f.bridge.onCloudStatus = (l) => { f.cloudListeners.add(l); return () => f.cloudListeners.delete(l); };
      f.bridge.claudeFolderTrust = async () => ({ trusted: [] }); f.bridge.syncDevices = async () => f.cloud; f.bridge.profilesRecolor = async (id, look) => { const p = f.settings.profiles?.find((x) => x.id === id) ?? { id, name: 'Personal', createdAt: 0 }; f.settings.profiles = [{ ...p, ...look }]; return f.settings.profiles[0]; }; f.bridge.orgList = async () => ({ orgs: [], invites: [] }); f.bridge.connectionsStatus = async () => ({ connections: [] });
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
    for (const mode of ['dark', 'light']) {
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
    if (!process.env.NEKKO_BEFORE) {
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
