// Real ModelPicker with a connected computer's Model Server, synthetic bridge,
// hidden isolated Electron window that never takes focus.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Run through layout-evidence-integration.cjs');
const before = process.env.NEKKO_TEST_LABEL.includes('before');
const profile = path.join(out, 'profile');
app.setPath('userData', profile);
app.setPath('sessionData', profile);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((r, done) => done({ cancel: !/^(file:|data:|blob:)/.test(r.url) }));
  session.defaultSession.setPermissionRequestHandler((_c, _p, done) => done(false));
  const win = new BrowserWindow({ width: 1100, height: 760, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -12000, y: -12000, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  const report = { checks: [], errors: [] };
  win.on('focus', () => report.errors.push('Unexpected window focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message); });
  const run = (code) => win.webContents.executeJavaScript(code, true);
  const check = (name, passed) => { report.checks.push({ name, passed: !!passed }); if (!passed) throw Error(name); };
  const shot = async (name) => { win.webContents.invalidate(); await sleep(150); fs.writeFileSync(path.join(out, name + '.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG()); };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await sleep(1200);
    for (const [label, width] of [['desktop', 1100], ['phone', 380]]) {
      win.setContentSize(width, 760);
      await sleep(400);
      check(`${label}: no horizontal overflow`, await run('document.documentElement.scrollWidth <= innerWidth'));
      await shot(`picker-dark-${label}`);
    }
    check('secret never rendered', await run('!document.body.innerHTML.includes("synthetic-secret-never-render")'));
    if (!before) {
      win.setContentSize(1100, 760);
      await sleep(400);
      check('the other computer is under Local', await run('!!document.querySelector("[data-model-column=local] [data-provider-group=\\"provider:computer:win\\"]")'));
      check('nothing of it under Cloud', await run('!document.querySelector("[data-model-column=cloud] [data-provider-group=\\"provider:computer:win\\"]")'));
      check('its rows lead with the model name', await run('[...document.querySelectorAll("[data-model-name]")].some((n) => n.textContent === "Qwen3-8B-Q4_K_M")'));
    }
  } catch (e) {
    report.errors.push(String(e && e.stack || e));
  } finally {
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    win.destroy();
    app.exit(report.errors.length ? 1 : 0);
  }
});
