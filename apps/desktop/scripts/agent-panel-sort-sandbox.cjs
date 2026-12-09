// Agents panel sort evidence (#4556): the Done group's order and the Sort by submenu,
// from agent-panel-sort-fixture.tsx. Synthetic chats only; hidden, off-screen,
// non-focusable window in an isolated profile. Run:
//   NEKKO_FIXTURE=agent-panel-sort-fixture.tsx NEKKO_SANDBOX=agent-panel-sort-sandbox.cjs node apps/desktop/scripts/chat-search-integration.cjs
// Add NEKKO_TEST_REVISION=<rev> (and NEKKO_SHOT_SUFFIX=before) for the base revision.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through chat-search-integration.cjs');
const suffix = process.env.NEKKO_SHOT_SUFFIX || 'after';
app.setPath('userData', path.join(out, 'profile-' + suffix));
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('force-device-scale-factor', '2');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const report = { captures: [], errors: [] };
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const minX = Math.min(...screen.getAllDisplays().map(d => d.bounds.x)), minY = Math.min(...screen.getAllDisplays().map(d => d.bounds.y));
  const win = new BrowserWindow({ width: 900, height: 640, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: minX - 2000, y: minY - 1700, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('took focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const run = s => win.webContents.executeJavaScript(s, true);
  const rectOf = sel => run(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find(x => x.getBoundingClientRect().height > 0); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`);
  const union = (...rs) => { const x = Math.min(...rs.map(r => r.x)), y = Math.min(...rs.map(r => r.y)); return { x, y, width: Math.max(...rs.map(r => r.x + r.width)) - x, height: Math.max(...rs.map(r => r.y + r.height)) - y }; };
  const pad = (r, p = 8) => ({ x: Math.max(0, Math.floor(r.x - p)), y: Math.max(0, Math.floor(r.y - p)), width: Math.ceil(r.width + 2 * p), height: Math.ceil(r.height + 2 * p) });
  const shot = async (name, rect) => {
    win.showInactive();
    await sleep(400);
    win.webContents.invalidate();
    await run('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    await sleep(300);
    const f = path.join(out, `${name}-${suffix}.png`);
    fs.writeFileSync(f, (await win.capturePage(rect, { stayHidden: true, stayAwake: false })).toPNG());
    report.captures.push(f);
  };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    win.showInactive();
    for (let i = 0; i < 60 && !(await run("!!document.querySelector('[data-agent-group=\"status:done\"]')")); i++) await sleep(200);
    await sleep(800);
    // Group headings and card titles in the order they are drawn (the visible panel; a hidden copy is mounted too).
    report.doneOrder = await run(`(() => {
      const titles = ['Ship the release notes', 'Fix the login redirect', 'Write the API docs', 'Rename the env vars', 'Update the button styles', 'Tidy the icon sizes'];
      return [...document.querySelectorAll('[data-agent-group="status:done"] [data-chat-group-heading], [data-agent-group="status:done"] [data-agent-card]')]
        .map(e => e.hasAttribute('data-chat-group-heading') ? '[' + e.textContent.replace(/\\d+$/, '').trim() + ']' : titles.find(t => e.textContent.includes(t)));
    })()`);
    await shot('done-group', pad(await rectOf('[data-agent-group="status:done"]')));
    // The Sort by submenu, opened from the sliders button.
    await run(`document.querySelector('[data-agent-view-button]').click()`);
    await sleep(300);
    await run(`document.querySelector('[data-view-menu-row="sort"]').click()`);
    await sleep(500);
    const menus = await run(`[...document.querySelectorAll('[role="menu"]')].map(m => { const r = m.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })`);
    report.sortChoices = await run(`[...document.querySelectorAll('[role="menu"]')].at(-1).innerText`);
    if (menus.length) await shot('sort-menu', pad(union(...menus)));
  } catch (e) { report.errors.push(String(e && e.stack || e)); }
  fs.writeFileSync(path.join(out, `report-${suffix}.json`), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  win.destroy();
  app.exit(report.errors.length ? 1 : 0);
});
