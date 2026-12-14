// Isolated evidence for the loader over Library while a share link opens (#4720): each state in
// dark and light, and frames of the live flow. No bridge, real data, network or visible window.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'profile'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ width: 1320, height: 1180, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -6000, y: -6000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const report = { errors: [], captures: [], checks: {} };
  win.on('focus', () => report.errors.push('Window took focus'));
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const shot = async (name) => {
    const file = path.join(out, `${name}.png`);
    // A hidden window's compositor sometimes drops a frame (UnknownVizError): paint again and retry.
    for (let tries = 0; ; tries++) {
      try {
        win.webContents.invalidate();
        await sleep(60);
        fs.writeFileSync(file, (await win.capturePage(undefined, { stayHidden: true })).toPNG());
        break;
      } catch (e) { if (tries >= 4) throw e; await sleep(250); }
    }
    report.captures.push(file);
  };
  try {
    win.showInactive();
    const index = path.join(out, 'index.html');
    await win.loadFile(index);
    for (const theme of ['dark', 'light']) {
      await run(`document.documentElement.dataset.theme = '${theme}'; true`);
      await sleep(1200);
      report.checks[`frames-${theme}`] = await run('document.querySelectorAll("[data-state-frame]").length');
      await shot(`loader-states-${theme}`);
    }
    // The live flow: Library, the card through its steps, then the file open.
    win.setContentSize(760, 420);
    await win.loadFile(index, { query: { flow: '1' } });
    await run("document.documentElement.dataset.theme = 'dark'; true");
    for (let i = 0; i < 40; i++) {
      await sleep(100);
      await shot(`flow-${String(i).padStart(2, '0')}`);
      if (await run('!!window.flowDone') && i > 34) break;
    }
    report.checks.flowDone = await run('!!window.flowDone');
    report.checks.opened = await run('!!document.querySelector("[data-flow-opened]")');
    if (win.isFocused()) report.errors.push('Window was focused');
    report.success = report.errors.length === 0 && report.checks.flowDone === true && report.checks.opened === true;
  } catch (e) {
    report.errors.push(String(e.stack || e));
    report.success = false;
  } finally {
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ ...report, captures: report.captures.length }, null, 2));
    win.destroy();
    app.exit(report.success ? 0 : 1);
  }
});
