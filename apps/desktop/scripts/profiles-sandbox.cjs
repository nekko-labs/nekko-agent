// Profiles evidence (spec/platform/profiles.md): the rail, the switcher window,
// the editor and Settings > Profiles, in both themes. Hidden, off-screen,
// non-focusable; clicks are renderer events, never OS input. Launch through
// layout-evidence-integration.cjs with NEKKO_LAYOUT_SANDBOX=profiles-sandbox.cjs.
// On a revision without profiles it captures the rail only (the before shot).
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { captures: [], checks: [], errors: [] };
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const minX = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x)), minY = Math.min(...screen.getAllDisplays().map((d) => d.bounds.y));
  const win = new BrowserWindow({ width: 1280, height: 800, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: minX - 1700, y: minY - 1100, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const shot = async (name, rect) => { const f = path.join(out, name + '.png'); fs.writeFileSync(f, (await win.capturePage(rect, { stayHidden: true, stayAwake: false })).toPNG()); report.captures.push(f); };
  const check = async (name, expr) => { if (!(await run(expr))) throw Error('check failed: ' + name); report.checks.push(name); };
  const full = { x: 0, y: 0, width: 1280, height: 800 };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 50 && !(await run("!!document.querySelector('.rail .nav-item')")); i++) await sleep(200);
    await sleep(900);
    await shot('rail-dark', { x: 0, y: 0, width: 420, height: 800 });
    const hasProfiles = await run("!!window.layoutFixture.store.getState().settings && document.querySelector('[data-testid=rail-feedback]') !== null && typeof window.layoutFixture.store.getState().settings === 'object'");
    if (!hasProfiles) throw Error('fixture not ready');
    // A picture the user uploaded, made in the page so nothing is fetched.
    const picture = await run(`(() => { const c = document.createElement('canvas'); c.width = c.height = 160; const g = c.getContext('2d'); const l = g.createLinearGradient(0, 0, 160, 160); l.addColorStop(0, '#7a5a48'); l.addColorStop(1, '#d9b38c'); g.fillStyle = l; g.fillRect(0, 0, 160, 160); g.fillStyle = '#2b2118'; g.beginPath(); g.arc(80, 70, 34, 0, 7); g.fill(); g.beginPath(); g.arc(80, 170, 62, 0, 7); g.fill(); return c.toDataURL('image/webp', 0.9); })()`);
    await run(`(async () => {
      const f = window.layoutFixture;
      const profiles = [
        { id: 'p_personal', name: 'Personal', color: 0, icon: { kind: 'cat', id: 'lucide' }, createdAt: 1 },
        { id: 'p_work', name: 'Work', color: 3, icon: { kind: 'cat', id: 'griddy-icons-filled' }, createdAt: 2 },
        { id: 'p_client', name: 'Kallarity', color: 5, icon: { kind: 'image', dataUrl: ${JSON.stringify(picture)} }, createdAt: 3 },
      ];
      Object.assign(f.settings, { experimental: { ...f.settings.experimental, profiles: true }, profiles, activeProfileId: 'p_personal' });
      const sessions = f.store.getState().sessions.map((s, i) => ({ ...s, profileId: ['p_personal', 'p_work', 'p_client'][i % 3] }));
      f.store.setState({ settings: { ...f.settings }, sessions });
    })()`);
    await sleep(600);
    const off = await run("!document.querySelector('[data-testid=rail-profile]')");
    if (off) { report.checks.push('this revision has no profile control (before)'); throw 'done'; }
    await check('profile sits right above Send feedback', "document.querySelector('[data-testid=rail-profile]').nextElementSibling?.dataset.testid === 'rail-feedback' || document.querySelector('[data-testid=rail-profile]').parentElement.nextElementSibling?.dataset.testid === 'rail-feedback'");
    for (const theme of ['dark', 'light']) {
      await run(`document.documentElement.dataset.theme = '${theme}'`);
      await sleep(400);
      await shot(`rail-profile-${theme}`, { x: 0, y: 0, width: 420, height: 800 });
      await run("document.querySelector('[data-testid=rail-profile]').click()");
      await sleep(500);
      await check(`switcher opens (${theme})`, "!!document.querySelector('[data-profile-switcher]')");
      report.switcher = await run("(() => { const e = document.querySelector('[data-profile-switcher]'); const r = e.getBoundingClientRect(); const c = getComputedStyle(e); return { x: r.x, y: r.y, w: r.width, h: r.height, opacity: c.opacity, z: c.zIndex, bg: c.backgroundColor, style: e.getAttribute('style') }; })()");
      await shot(`switcher-${theme}`, { x: 0, y: 0, width: 560, height: 600 });
      await run("[...document.querySelectorAll('[data-profile-switcher] button')].find(b => b.textContent.trim() === 'Edit').click()");
      await sleep(400);
      await check(`editor opens (${theme})`, "!!document.querySelector('[data-profile-switcher] [data-profile-editor]')");
      await shot(`editor-${theme}`, { x: 0, y: 0, width: 560, height: 800 });
      await run("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
      await sleep(300);
    }
    await run("document.documentElement.dataset.theme = 'dark'");
    // Switch from the window: the rail follows.
    await run("document.querySelector('[data-testid=rail-profile]').click()"); await sleep(400);
    await run("document.querySelector('[data-profile-row=p_work]').click()"); await sleep(500);
    await check('switching makes Work active', "window.layoutFixture.store.getState().settings.activeProfileId === 'p_work' && document.querySelector('[data-testid=rail-profile]').getAttribute('aria-label').includes('Work')");
    await shot('rail-after-switch-dark', { x: 0, y: 0, width: 420, height: 800 });
    // New profile from the window.
    await run("document.querySelector('[data-testid=rail-profile]').click()"); await sleep(400);
    await run("[...document.querySelectorAll('[data-profile-switcher] button')].find(b => b.textContent.includes('New profile')).click()"); await sleep(400);
    await shot('new-profile-dark', { x: 0, y: 0, width: 560, height: 800 });
    await run("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))"); await sleep(300);
    // Settings > Profiles.
    await run("window.layoutFixture.store.getState().setView('settings')"); await sleep(800);
    await run("window.dispatchEvent(new CustomEvent('nekko:settings-page', { detail: 'profile' }))"); await sleep(600);
    await run("document.getElementById('profiles')?.scrollIntoView()"); await sleep(400);
    await check('Settings shows Profiles', "!!document.getElementById('profiles')");
    await shot('settings-profiles-dark', full);
  } catch (e) { if (e !== 'done') { report.failed = true; report.errors.push(String((e && e.stack) || e)); } }
  report.window = { visible: win.isVisible(), focused: win.isFocused() };
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ checks: report.checks, errors: report.errors, failed: report.failed, window: report.window }, null, 2));
  app.exit(report.captures.length && !report.failed ? 0 : 1);
});
