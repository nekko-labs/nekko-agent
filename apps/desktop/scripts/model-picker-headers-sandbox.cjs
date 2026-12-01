// Real ModelPicker with a cloud and a local provider (the agent apps fixture), synthetic bridge,
// hidden isolated Electron window that never takes focus. The Cloud and Local column headers
// carry the same glyphs as the source filters (#2482), wide and stacked.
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
  const win = new BrowserWindow({ width: 900, height: 820, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -12000, y: -12000, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  const report = { checks: [], errors: [] };
  win.on('focus', () => report.errors.push('Unexpected window focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message); });
  const run = (code) => win.webContents.executeJavaScript(code, true);
  const check = (name, passed) => { report.checks.push({ name, passed: !!passed }); };
  const shot = async (name) => { win.webContents.invalidate(); await sleep(150); fs.writeFileSync(path.join(out, name + '.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG()); };
  const headers = 'JSON.stringify([...document.querySelectorAll("[data-model-column] > h3")].map((h) => ({ text: h.textContent, icon: !!h.querySelector("svg[aria-hidden=\\"true\\"]"), iconTop: h.querySelector("svg")?.getBoundingClientRect().top, textTop: h.getBoundingClientRect().top })))';
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await sleep(1200);
    for (const [label, width] of [['desktop', 900], ['narrow', 380]]) {
      win.setContentSize(width, 820);
      await sleep(350);
      const h = JSON.parse(await run(headers));
      report[label] = h;
      check(`${label}: two headers, Cloud then Local`, h.map((x) => x.text).join(',') === 'Cloud,Local');
      check(`${label}: each header has a decorative glyph`, h.length === 2 && h.every((x) => x.icon));
      check(`${label}: no horizontal overflow`, await run('document.documentElement.scrollWidth <= innerWidth'));
      await shot(`model-picker-headers-${label}`);
    }
  } catch (e) {
    report.errors.push(String(e));
  }
  fs.writeFileSync(path.join(out, 'model-picker-headers.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report.checks.map((c) => `${c.passed ? 'ok' : 'FAIL'} ${c.name}`)), report.errors.length ? report.errors : '');
  app.exit(0);
});
