// #2187: archiving the only chat in a sidebar group. Captures the Agents panel
// at fixed times through the archive exit, with offscreen rendering so the
// animation paints in a window that is never shown and never takes focus.
// Run through layout-evidence-integration.cjs with
// NEKKO_LAYOUT_SANDBOX=archive-group-sandbox.cjs (default fixture); add
// NEKKO_TEST_SOURCE=<base worktree> NEKKO_TEST_LABEL=before for the unchanged renderer.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Run through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'profile'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Frames after Archive: the row folding, folded, the group closing, settled.
const FRAMES = [60, 200, 420, 1000];
const report = { frames: [], checks: [], errors: [] };
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ width: 1200, height: 760, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -12000, y: -12000,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.webContents.setFrameRate(60);
  win.on('focus', () => report.errors.push('took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message.slice(0, 200)); });
  let latest = null;
  win.webContents.on('paint', (_e, _dirty, image) => { latest = image; });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const check = async (name, expr) => { const ok = !!await run(expr); report.checks.push({ name, ok }); if (!ok) throw Error(name); };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 80 && !await run("!!document.querySelector('[data-wall-toolbar]')"); i++) await sleep(100);
    // One draft alone in its group above three working chats; grouped by status, empty groups hidden.
    await run(`localStorage.clear(); localStorage.setItem('fixture.running', JSON.stringify(['a', 'c', 'd']));
      localStorage.setItem('nekko.agentPanelView', JSON.stringify({ groupBy: 'status', showEmptyGroups: false }))`);
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 80 && !await run("!!document.querySelector('[data-agent-group]')"); i++) await sleep(100);
    await sleep(800);
    for (let i = 0; i < 4; i++) { await run("document.querySelector('[aria-modal=true] [aria-label=Close]')?.click()"); await sleep(300); }
    // Show the motion whatever this machine's Reduce motion setting is (with it on, the exit is skipped by design).
    win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    report.reducedMotion = await run("matchMedia('(prefers-reduced-motion: reduce)').matches");
    // The engine half of archiving, faked: the chat saves as archived and lists that way.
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
    const groupsOf = "[...document.querySelectorAll('[data-agent-group]')].map((g) => g.getAttribute('data-agent-group'))";
    report.groupsBefore = await run(groupsOf);
    const row = "document.querySelector('[data-archive-row=\"b\"]')";
    await check('draft is alone in its group', `${row} && ${row}.closest('[data-agent-group]').querySelectorAll('[data-agent-card]').length === 1`);
    const rect = await run(`(() => { const r = document.querySelector('[data-agent-group]').parentElement.getBoundingClientRect(); return { x: Math.max(0, Math.floor(r.left)), y: Math.max(0, Math.floor(r.top) - 8), width: Math.ceil(Math.min(r.width, 320)), height: 260 }; })()`);
    report.rect = rect;
    await sleep(300);
    // The card's own Archive button, as a person clicks it.
    // The card's menu (right-click), then Archive, as the issue describes.
    await run(`(() => { const r = ${row}.getBoundingClientRect(); ${row}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + 10 })); })()`);
    await sleep(250);
    report.menuItems = await run(`[...document.querySelectorAll('[role=menu] button, [role=menuitem]')].map((b) => b.textContent.trim()).filter(Boolean).slice(0, 20)`);
    const t0 = Date.now();
    await run(`[...document.querySelectorAll('[role=menu] button, [role=menuitem]')].find((b) => /^Archive$/.test(b.textContent.trim())).click()`);
    for (const at of FRAMES) {
      const wait = t0 + at - Date.now();
      if (wait > 0) await sleep(wait);
      win.webContents.invalidate();
      await sleep(20);
      const img = latest;
      if (img) {
        const name = `archive-${String(at).padStart(4, '0')}ms.png`;
        fs.writeFileSync(path.join(out, name), img.crop(rect).toPNG());
        report.frames.push({ name, at: Date.now() - t0 });
      }
    }
    report.groupsAfter = await run(groupsOf);
    await check('draft left the panel', `!${row}`);
  } catch (e) { report.errors.push(String(e.stack || e).slice(0, 400)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
  app.exit(report.errors.length ? 1 : 0);
});
