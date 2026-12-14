// Git monitor evidence (#4850): only the Monitors dock from git-panel-fixture.tsx, in both
// themes, plus the scope menu and a folded group opened (after only). Hidden, off-screen,
// non-focusable; synthetic data, no network.
// NEKKO_LAYOUT_FIXTURE=git-panel-fixture.tsx NEKKO_LAYOUT_SANDBOX=git-monitor-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs
// Before: add NEKKO_TEST_LABEL=before NEKKO_TEST_SOURCE=<a checkout of main>.
const { app, BrowserWindow, screen, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
const before = process.env.NEKKO_TEST_LABEL === 'before';
app.setPath('userData', path.join(out, 'profile'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { captures: [], checks: [], errors: [] };
const js = (fn, ...args) => `(${fn})(...${JSON.stringify(args)})`;
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const minX = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x)), minY = Math.min(...screen.getAllDisplays().map((d) => d.bounds.y));
  const win = new BrowserWindow({ width: 800, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: minX - 1700, y: minY - 1100, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => { report.errors.push('took focus'); });
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const check = (name, passed) => { report.checks.push({ name, passed: !!passed }); if (!passed) throw Error(name); };
  // Crop to the dock column so the shot is the monitor, not the empty fixture page.
  const shot = async (name) => {
    win.webContents.invalidate(); await sleep(150);
    const r = await run(js(() => { const b = document.querySelector('[data-shot="dock"]').getBoundingClientRect(); return { x: Math.floor(b.x), y: 0, width: Math.ceil(b.width), height: Math.ceil(innerHeight) }; }));
    const f = path.join(out, name + '.png');
    fs.writeFileSync(f, (await win.capturePage(r, { stayHidden: true, stayAwake: false })).toPNG());
    report.captures.push(f);
  };
  const click = (selector, text) => run(js((sel, t) => { const els = [...document.querySelectorAll(sel)]; const el = t ? els.find((e) => (e.textContent || '').includes(t)) : els[0]; if (!el) throw Error(`no ${sel} ${t || ''}`); el.click(); return true; }, selector, text || ''));
  try {
    await win.loadFile(path.join(out, 'index.html'));
    win.showInactive();
    await sleep(2500);
    for (const theme of ['dark', 'light']) {
      await run(js((t) => document.documentElement.setAttribute('data-theme', t), theme));
      await run(js(() => window.__show('dock')));
      await sleep(1500);
      check(`${theme}: dock has no horizontal overflow`, await run(js(() => { const b = document.querySelector('.monitors-dock__body'); return !!b && b.scrollWidth <= b.clientWidth + 1; })));
      await shot(`git-monitor-${theme}`);
      if (theme === 'dark') report.layout = await run(js(() => Object.fromEntries(['.git-monitor', '.git-monitor__top', '.git-tally', '.git-anchor', '.git-scope-btn', '.git-scope__orgs'].map((sel) => [sel, document.querySelector(sel)?.getBoundingClientRect().toJSON() ?? null]))));
    }
    if (!before) {
      await run(js((t) => document.documentElement.setAttribute('data-theme', t), 'dark'));
      await run(js(() => window.__show('dock')));
      await sleep(1500);
      check('no org switches in the monitor body', await run(js(() => !document.querySelector('.git-monitor .quiet-switch, .git-monitor .git-org'))));
      check('counts lead the monitor', await run(js(() => document.querySelector('.git-monitor > *')?.classList.contains('git-monitor__top'))));
      await click('.git-scope-btn');
      await sleep(500);
      check('scope menu lists the orgs', await run(js(() => (document.querySelector('.git-scope-menu')?.textContent || '').includes('Organizations'))));
      // The menu floats in the body, outside the dock column: shoot the whole window.
      win.webContents.invalidate(); await sleep(150);
      fs.writeFileSync(path.join(out, 'git-monitor-scope-menu.png'), (await win.capturePage(undefined, { stayHidden: true, stayAwake: false })).toPNG());
      await run(js(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))));
      await sleep(400);
      await click('.git-group__fold');
      await sleep(600);
      check('waiting opens from its fold line', await run(js(() => !!document.querySelector('.git-group[aria-label="Waiting"] .git-pr'))));
      await shot('git-monitor-waiting-open');
    }
  } catch (e) {
    report.errors.push(String((e && e.stack) || e));
  } finally {
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    win.destroy();
    app.exit(report.errors.length ? 1 : 0);
  }
});
