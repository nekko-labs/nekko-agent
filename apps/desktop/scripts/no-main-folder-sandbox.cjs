// #2403: captures no-main-folder-fixture.tsx in a hidden, off-screen,
// non-focusable window: the three folder buttons, then each Environment menu.
// Run through layout-evidence-integration.cjs with
// NEKKO_LAYOUT_FIXTURE=no-main-folder-fixture.tsx NEKKO_LAYOUT_SANDBOX=no-main-folder-sandbox.cjs
// (NEKKO_TEST_SOURCE=<base worktree> NEKKO_TEST_LABEL=before for the unchanged renderer).
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Run through layout-evidence-integration.cjs');
const profile = path.join(out, 'profile');
app.setPath('userData', profile);
app.setPath('sessionData', profile);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((r, done) => done({ cancel: !/^(file:|data:|blob:)/.test(r.url) }));
  session.defaultSession.setPermissionRequestHandler((_c, _p, done) => done(false));
  const win = new BrowserWindow({ width: 560, height: 560, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -12000, y: -12000, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  const errors = [];
  win.on('focus', () => errors.push('Unexpected window focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') errors.push(e.message); });
  const run = (code) => win.webContents.executeJavaScript(code, true);
  // A hidden window can hand back its previous frame; a one-pixel resize forces a fresh paint.
  const shot = async (name) => { win.setContentSize(561, 560); await sleep(120); win.setContentSize(560, 560); win.webContents.invalidate(); await sleep(350); fs.writeFileSync(path.join(out, name + '.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG()); };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await sleep(1200);
    await shot('buttons');
    for (const id of ['primary', 'cleared', 'none']) {
      await run(`document.querySelector('[data-composer="${id}"] .composer-folders button').click()`);
      await sleep(400);
      await shot(`menu-${id}`);
      await run('document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }))');
      await sleep(200);
    }
    const labels = await run('[...document.querySelectorAll(".folder-summary-label")].map((e) => e.textContent)');
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({ labels, errors }, null, 2));
    console.log(JSON.stringify({ labels, errors }));
    app.exit(errors.length ? 1 : 0);
  } catch (e) {
    console.error(e);
    app.exit(1);
  }
});
