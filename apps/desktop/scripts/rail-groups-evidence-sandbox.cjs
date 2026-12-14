// The rail's Code and Extras sections, right-click Hide, Settings > Appearance >
// Sidebar and the Fleet placeholder, captured in a hidden, off-screen,
// non-focusable window. Interaction is DOM events, never OS input.
// NEKKO_LAYOUT_SANDBOX=rail-groups-evidence-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const report = { captures: [], metrics: {}, errors: [] };
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const minX = Math.min(...screen.getAllDisplays().map(d => d.bounds.x)), minY = Math.min(...screen.getAllDisplays().map(d => d.bounds.y));
  const win = new BrowserWindow({ width: 1280, height: 820, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: minX - 1700, y: minY - 1100, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => { report.errors.push('took focus'); });
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const run = s => win.webContents.executeJavaScript(s, true);
  const shot = async (name, rect) => { const f = path.join(out, name + '.png'); fs.writeFileSync(f, (await win.capturePage(rect, { stayHidden: true, stayAwake: false })).toPNG()); report.captures.push(f); };
  const railRect = { x: 0, y: 0, width: 520, height: 820 };
  const items = () => run("JSON.stringify([...document.querySelectorAll('.rail [data-rail-item], .rail .nav-item')].map(e => e.dataset.railItem || e.getAttribute('aria-label')))").then(JSON.parse);
  const step = async (name, fn) => { try { await fn(); } catch (e) { report.errors.push(`${name}: ${String(e && e.message || e)}`); } };
  try {
    // As on a first launch: clear what an earlier run remembered, then load again.
    await win.loadFile(path.join(out, 'index.html'));
    await run("localStorage.removeItem('nekko.rail')");
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 50 && !(await run("!!document.querySelector('.rail .nav-item')")); i++) await sleep(200);
    await sleep(900);
    report.metrics.rest = await items();
    await shot('rail-rest', railRect);
    // Open the rail the way hover does (the [data-open] state), so labels show.
    await run("document.querySelector('.rail').setAttribute('data-open', '')");
    await sleep(500);
    await shot('rail-open', railRect);
    const at = async key => JSON.parse(await run(`JSON.stringify((() => { const r = document.querySelector('[data-rail-item=${key}]').getBoundingClientRect(); return { x: Math.round(r.left + 20), y: Math.round(r.top + r.height / 2) }; })())`));
    const move = async p => { win.webContents.sendInputEvent({ type: 'mouseMove', ...p }); await sleep(60); };
    const click = async key => { const p = await at(key); await move(p); for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, ...p, button: 'left', clickCount: 1 }); };
    const groups = () => run("[...document.querySelectorAll('.rail [aria-expanded=true][data-rail-item]')].map(e => e.dataset.railItem).join(',')");
    const expectOpen = async (want, when) => { const got = await groups(); if (got !== want) report.errors.push(`${when}: open groups are ${got}, not ${want}`); };
    await run("document.querySelector('.rail').removeAttribute('data-open')");
    await step('open groups', async () => {
      await click('code');
      await sleep(500);
      await expectOpen('code', 'click Code');
      await shot('rail-code-open', railRect);
      await click('more');
      await sleep(500);
      await expectOpen('code,more', 'click Extras');
      await shot('rail-groups-open', railRect);
      report.metrics.open = await items();
      report.metrics.rows = await run(`[...document.querySelectorAll('[data-rail-item]')].map(b => {
        const r = b.getBoundingClientRect(); return [b.dataset.railItem, b.firstElementChild.offsetLeft, r.y, r.width];
      })`);
      await move({ x: 900, y: 500 }); await sleep(700);
      await expectOpen('code,more', 'pointer gone');
      await shot('rail-narrow', railRect);
      const theme = t => run(`(() => { const s = layoutFixture.store.getState(); layoutFixture.store.setState({ settings: { ...s.settings, theme: '${t}', themePreset: '${t === 'dark' ? 'x-plum-dark' : 'x-plum-white'}' } }); s.applyTheme(); })()`);
      await theme('light'); await move(await at('more')); await sleep(700);
      await shot('rail-groups-open-light', railRect);
      await theme('dark'); await click('more'); await sleep(500);
      // Record an open and close. Lengthen both transitions for the recording only.
      fs.mkdirSync(path.join(out, 'motion'), { recursive: true });
      const slow = await win.webContents.insertCSS('.rail-children { transition-duration: 1200ms, 720ms !important; }');
      for (let i = 0; i < 48; i++) {
        if (i === 0 || i === 24) await click('more');
        fs.writeFileSync(path.join(out, 'motion', String(i).padStart(3, '0') + '.png'), (await win.capturePage(railRect, { stayHidden: true })).toPNG()); await sleep(50);
      }
      await win.webContents.removeInsertedCSS(slow);
    });
    await step('keyboard', async () => {
      await move({ x: 900, y: 500 }); await sleep(700);
      const focused = () => run("document.activeElement?.dataset?.railItem ?? null");
      const key = async keyCode => { for (const type of ['keyDown', 'char', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode }); await sleep(300); };
      await run("document.querySelector('[data-rail-item=more]').focus()");
      await run("document.querySelector('[data-rail-item=more]').click()"); await sleep(400);
      report.metrics.keyboard = [await groups(), await focused()];
      await key('Escape');
      report.metrics.keyboard.push(await groups(), await focused());
      if (report.metrics.keyboard.join('|') !== 'code,more|skills|code|more') report.errors.push('Unexpected keyboard focus or expansion');
      await run("document.querySelector('[data-rail-item=more]').click()"); await sleep(400);
    });
    await step('open a page inside a group', async () => {
      await run("document.querySelector('[data-rail-item=connectors]').click()");
      await sleep(700);
      await expectOpen('code,more', 'choosing a page');
      report.metrics.selection = await run(`(() => {
        const page = document.querySelector('.rail [aria-current=page]');
        return [page.dataset.railItem, page.getBoundingClientRect().y - document.querySelector('.rail-indicator').getBoundingClientRect().y];
      })()`);
      if (report.metrics.selection[0] !== 'connectors' || Math.abs(report.metrics.selection[1]) > 1) report.errors.push('Tile missed Connectors');
      await shot('connectors-from-extras');
    });
    await step('right-click hide', async () => {
      await move(await at('skills')); await sleep(400);
      await run(`(() => { const b = document.querySelector('[data-rail-item=skills]'); const r = b.getBoundingClientRect();
        b.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 30, clientY: r.top + 20 })); })()`);
      await sleep(400);
      await shot('rail-context-menu', railRect);
      await run("[...document.querySelectorAll('.context-menu [role=menuitem]')].find(b => b.textContent.startsWith('Hide Skills')).click()");
      await sleep(700);
      report.metrics.afterHide = await items();
      report.metrics.sidebarViews = JSON.parse(await run('JSON.stringify(layoutFixture.store.getState().settings.sidebarViews)'));
      await shot('rail-skills-hidden');
    });
    await step('short window', async () => {
      win.setContentSize(1024, 520); await sleep(500);
      await run("document.querySelector('[data-rail-item=settings]').focus()"); await sleep(500);
      report.metrics.scrolled = await run("document.querySelector('.rail-destinations').scrollTop");
      if (!report.metrics.scrolled) report.errors.push('Expected Settings to scroll into view');
      await shot('rail-short', { ...railRect, height: 520 });
      win.setContentSize(1280, 820); await sleep(500);
    });
    await step('settings sidebar section', async () => {
      await run("document.querySelector('.rail').removeAttribute('data-open'); layoutFixture.store.getState().setView('settings')");
      for (let i = 0; i < 30 && !(await run("!!document.querySelector('.settings-nav')")); i++) await sleep(200);
      await run("[...document.querySelectorAll('.settings-nav .settings-nav-item')].find(b => b.textContent.includes('Appearance')).click()");
      await sleep(400);
      await run("(document.getElementById('settings-sidebar') || document.getElementById('view-settings')).scrollIntoView({ block: 'start' })");
      await sleep(500);
      await shot('settings-sidebar');
    });
    await step('fleet placeholder', async () => {
      await run("(() => { const s = layoutFixture.store.getState(); layoutFixture.store.setState({ settings: { ...s.settings, experimental: { ...s.settings.experimental, fleet: true } } }); s.setView('fleet'); })()");
      await sleep(900);
      await run("document.querySelector('.rail').setAttribute('data-open', '')");
      await sleep(500);
      report.metrics.fleetOn = await items();
      await shot('fleet-placeholder');
    });
  } catch (e) { report.errors.push(String(e && e.stack || e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  app.exit(report.captures.length ? 0 : 1);
});
