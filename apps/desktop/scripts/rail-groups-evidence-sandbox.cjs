// The rail's Code and More groups, right-click Hide, Settings > Appearance >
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
  const win = new BrowserWindow({ width: 1280, height: 820, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: minX - 1700, y: minY - 1100, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => { report.errors.push('took focus'); });
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const run = s => win.webContents.executeJavaScript(s, true);
  const shot = async (name, rect) => { const f = path.join(out, name + '.png'); fs.writeFileSync(f, (await win.capturePage(rect, { stayHidden: true, stayAwake: false })).toPNG()); report.captures.push(f); };
  const railRect = { x: 0, y: 0, width: 520, height: 820 };
  const items = () => run("JSON.stringify([...document.querySelectorAll('.rail [data-rail-item], .rail .nav-item')].map(e => e.dataset.railItem || e.getAttribute('aria-label')))").then(JSON.parse);
  const step = async (name, fn) => { try { await fn(); } catch (e) { report.errors.push(`${name}: ${String(e && e.message || e)}`); } };
  try {
    // Groups start closed, as on a first launch: clear what an earlier run remembered, then load again.
    await win.loadFile(path.join(out, 'index.html'));
    await run("localStorage.removeItem('nekko.railGroups'); localStorage.removeItem('nekko.rail')");
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 50 && !(await run("!!document.querySelector('.rail .nav-item')")); i++) await sleep(200);
    await sleep(900);
    report.metrics.rest = await items();
    await shot('rail-rest', railRect);
    // Open the rail the way hover does (the [data-open] state), so labels show.
    await run("document.querySelector('.rail').setAttribute('data-open', '')");
    await sleep(500);
    await shot('rail-open', railRect);
    await step('open groups', async () => {
      await run("document.querySelector('[data-rail-item=code]').click()");
      await sleep(80);
      // Motion: frames of More opening, its rows arriving one after another. A capture takes
      // longer than the whole 180ms entrance, so the recording plays it 10x slower (say so in the PR).
      fs.mkdirSync(path.join(out, 'motion'), { recursive: true });
      const slow = await win.webContents.insertCSS(':is([data-rail-item=skills], [data-rail-item=connectors]).rail-child { animation-duration: 1800ms !important; animation-delay: calc(var(--k, 0) * 300ms) !important; }');
      await run("document.querySelector('[data-rail-item=more]').click()");
      for (let i = 0; i < 24; i++) { fs.writeFileSync(path.join(out, 'motion', String(i).padStart(3, '0') + '.png'), (await win.capturePage(railRect, { stayHidden: true })).toPNG()); await sleep(25); }
      await win.webContents.removeInsertedCSS(slow);
      await sleep(400);
      report.metrics.open = await items();
      report.metrics.childRow = JSON.parse(await run(`JSON.stringify((() => { const b = document.querySelector('[data-rail-item=git]'); const c = getComputedStyle(b);
        return { opacity: c.opacity, visibility: c.visibility, rect: b.getBoundingClientRect().toJSON(), animations: b.getAnimations().map(a => [a.animationName, a.playState, a.currentTime]), hidden: document.hidden, vis: document.visibilityState }; })())`));
      await shot('rail-groups-open', railRect);
    });
    await step('open a page inside a group', async () => {
      await run("document.querySelector('[data-rail-item=connectors]').click()");
      await sleep(700);
      await shot('connectors-from-more');
    });
    await step('right-click hide', async () => {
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
