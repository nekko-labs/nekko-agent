// Captures git-panel-fixture.tsx: the Git page, a PR opened with its threads, the merge menu with
// the admin confirmation, the cleanup review, the connect step, and the Git monitor in the dock.
// Hidden, off-screen, non-focusable; every request but local files is refused.
// NEKKO_LAYOUT_FIXTURE=git-panel-fixture.tsx NEKKO_LAYOUT_SANDBOX=git-panel-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { captures: [], errors: [] };
// Selectors and names reach the page only through JSON, never spliced as code.
const js = (fn, ...args) => `(${fn})(...${JSON.stringify(args)})`;
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const minX = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x)), minY = Math.min(...screen.getAllDisplays().map((d) => d.bounds.y));
  const win = new BrowserWindow({ width: 1480, height: 860, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: minX - 1700, y: minY - 1100, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => { report.errors.push('took focus'); });
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const shot = async (name) => { win.webContents.invalidate(); await sleep(150); const f = path.join(out, name + '.png'); fs.writeFileSync(f, (await win.capturePage(undefined, { stayHidden: true, stayAwake: false })).toPNG()); report.captures.push(f); };
  const click = (selector, text) => run(js((sel, t) => { const els = [...document.querySelectorAll(sel)]; const el = t ? els.find((e) => (e.textContent || '').includes(t)) : els[0]; if (!el) throw Error(`no ${sel} ${t || ''}`); el.click(); return true; }, selector, text || ''));
  const show = async (what, w, hgt) => { win.setContentSize(w, hgt); await run(js((v) => window.__show(v), what)); await sleep(1200); };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    // Off-screen and non-focusable: shown inactive only so the compositor paints transitions.
    win.showInactive();
    await sleep(2500);
    for (const theme of ['dark', 'light']) {
      await run(js((t) => document.documentElement.setAttribute('data-theme', t), theme));
      await show('page', 1480, 860);
      await shot(`git-page-${theme}`);
      await show('empty', 1100, 860);
      await sleep(1200);
      await shot(`git-empty-${theme}`);
      // Paired with Hypergate, no GitHub credential allowed: the connect step says why.
      await show('hypergate', 1100, 860);
      await shot(`git-empty-hypergate-${theme}`);
      await show('dock', 800, 900);
      report.dockOverflow = await run(js(() => { const b = document.querySelector('.monitors-dock__body'); const edge = b.getBoundingClientRect().right; return { sw: b.scrollWidth, cw: b.clientWidth, wide: [...b.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > edge + 1).map((e) => `${e.tagName}.${e.className}`).slice(0, 8) }; }));
      await shot(`git-dock-${theme}`);
    }
    await run(js((t) => document.documentElement.setAttribute('data-theme', t), 'dark'));
    // A PR opened in place: its threads, a reply box, Add a comment.
    await show('page', 1480, 860);
    await click('.git-pr__main', 'Daemon: stream tool output');
    await sleep(700);
    await shot('git-page-open-pr');
    // Failing checks section with "Send to agent" buttons.
    await shot('git-page-failing-checks');
    // Click "Send to agent" on the first failing check.
    await click('.git-failing-checks .git-send-btn', 'Send to');
    await sleep(600);
    await shot('git-page-check-sent');
    // "Send to agent" in the open review thread.
    await shot('git-page-thread-send');
    // The merge menu on a PR that only an admin can merge, then its confirmation.
    await show('page', 1480, 860);
    await run(js(() => { const row = [...document.querySelectorAll('.git-pr')].find((r) => r.textContent.includes('Skills catalog')); row.querySelector('button[aria-haspopup="menu"]').click(); }));
    await sleep(400);
    await shot('git-merge-menu');
    await click('.git-menu__item', 'Merge as admin');
    await sleep(300);
    await shot('git-admin-confirm');
    // The cleanup review, from the page's table.
    await show('page', 1480, 860);
    await click('button', 'Review and delete');
    await sleep(400);
    await shot('git-cleanup-review');
    // The dock with a PR open.
    await show('dock', 800, 900);
    await click('.git-pr__main', 'Daemon: stream tool output');
    await sleep(700);
    await shot('git-dock-open-pr');
    // Narrow page.
    await show('page', 720, 1000);
    await shot('git-page-narrow');
  } catch (e) { report.errors.push(String((e && e.stack) || e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report.errors));
  app.exit(report.captures.length ? 0 : 1);
});
