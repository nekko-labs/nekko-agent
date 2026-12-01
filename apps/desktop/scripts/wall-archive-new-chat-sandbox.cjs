// #2187: archive the chat in a wall zone, then start the next one there.
// The full renderer on the stub bridge (layout-evidence-fixture.tsx), in a
// hidden, off-screen, non-focusable window. Run through
// layout-evidence-integration.cjs with NEKKO_LAYOUT_SANDBOX=wall-archive-new-chat-sandbox.cjs;
// add NEKKO_TEST_SOURCE=<base worktree> NEKKO_TEST_LABEL=before for the unchanged renderer.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Run through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'profile'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { shots: [], checks: [], errors: [] };
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ width: 1440, height: 860, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -12000, y: -12000,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message.slice(0, 200)); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const check = async (name, expr) => { const ok = !!await run(expr); report.checks.push({ name, ok }); return ok; };
  const shot = async (name) => {
    win.setContentSize(1441, 860); await sleep(120); win.setContentSize(1440, 860); win.webContents.invalidate(); await sleep(400);
    fs.writeFileSync(path.join(out, name + '.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG());
    report.shots.push(name);
  };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 80 && !await run("!!document.querySelector('[data-wall-toolbar]')"); i++) await sleep(100);
    await run("localStorage.clear(); localStorage.setItem('fixture.platform', 'darwin')");
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 80 && !await run("!!document.querySelector('[data-wall-toolbar]')"); i++) await sleep(100);
    await sleep(1000);
    for (let i = 0; i < 4; i++) { await run("document.querySelector('[aria-modal=true] [aria-label=Close]')?.click()"); await sleep(300); }
    // Multi-agent: zones side by side.
    await run("document.querySelector('[data-wall-view-toggle]')?.click()"); await sleep(300);
    await run("document.querySelector('[data-view-mode=grid]')?.click()"); await sleep(300);
    await run("document.querySelector('[data-wall-view-menu]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); await sleep(300);
    for (let i = 0; i < 4; i++) { await run("document.querySelector('[aria-modal=true] [aria-label=Close]')?.click()"); await sleep(300); }
    // The engine half, faked: archiving saves and lists the chat as archived.
    await run(`(() => {
      const bridge = window.layoutFixture.bridge;
      bridge.abortChat = async () => {};
      bridge.setSessionOptions = async (id, o) => {
        const seeded = JSON.parse(localStorage.getItem('fixture.summaries') ?? '{}');
        seeded[id] = { ...seeded[id], ...o };
        localStorage.setItem('fixture.summaries', JSON.stringify(seeded));
        return { ...(await bridge.getSession(id)), ...o };
      };
    })()`);
    await check('two chat windows on the wall', "document.querySelectorAll('[data-wall-pane]').length >= 2");
    await shot('1-wall');
    // Archive the first window's chat from its title strip.
    await check('first window has Archive', "!![...document.querySelectorAll('[data-wall-pane]')][0]?.querySelector('button[aria-label^=\"Archive\"], button[title^=\"Archive\"]')");
    await run("[...document.querySelectorAll('[data-wall-pane]')][0].querySelector('button[aria-label^=\"Archive\"], button[title^=\"Archive\"]').click()");
    await sleep(1500);
    report.vacated = await check('zone offers a new chat', "!!document.querySelector('[data-zone-new-chat]')");
    await shot('2-archived');
    if (report.vacated) {
      await run(`(() => { const box = document.querySelector('[data-zone-new-chat] textarea'); box.value = 'Fix the flaky upload test'; box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await sleep(1800);
      await check('the zone holds the new chat', "!document.querySelector('[data-zone-new-chat]')");
      await check('its message box carries the text', "[...document.querySelectorAll('.composer')].some((c) => c.textContent.includes('Fix the flaky upload test') || [...c.querySelectorAll('textarea')].some((t) => t.value.includes('Fix the flaky upload test')))");
      await shot('3-typed');
    }
  } catch (e) { report.errors.push(String(e.stack || e).slice(0, 400)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
  app.exit(report.errors.length ? 1 : 0);
});
