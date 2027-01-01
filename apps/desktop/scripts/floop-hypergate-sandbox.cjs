// The Floop row through Hypergate (floop-hypergate-fixture.tsx), captured in a
// hidden, isolated Electron window that never takes focus. Run through
// layout-evidence-integration.cjs with NEKKO_LAYOUT_FIXTURE and NEKKO_LAYOUT_SANDBOX.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Run through layout-evidence-integration.cjs');
const after = process.env.NEKKO_TEST_LABEL !== 'before';
const profile = path.join(out, 'profile');
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.whenReady().then(async () => {
  isolate(session);
  const win = new BrowserWindow({ width: 1000, height: 420, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -12000, y: -12000, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  const report = { checks: [], errors: [] };
  win.on('focus', () => report.errors.push('Unexpected window focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message); });
  const run = (code) => win.webContents.executeJavaScript(code, true);
  const check = (name, passed) => { report.checks.push({ name, passed: !!passed }); if (!passed) throw Error(name); };
  const shot = async (name) => { win.webContents.invalidate(); await sleep(150); fs.writeFileSync(path.join(out, name + '.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG()); };
  try {
    for (const theme of ['dark', 'light']) {
      // A fresh load per theme: a hidden window never finishes the theme's colour transitions.
      await win.loadFile(path.join(out, 'index.html'));
      await run(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
      await sleep(900);
      check(`${theme}: no horizontal overflow`, await run('document.documentElement.scrollWidth <= innerWidth'));
      if (after) {
        check(`${theme}: Floop offers Use a key beside Connect`, await run('[...document.querySelectorAll(\'[data-frame="closed"] [data-connector="floop"] button\')].map((b) => b.textContent).join("|") === "Use a key|Connect"'));
        check(`${theme}: connected Floop says Through Hypergate`, await run('document.querySelector(\'[data-connector="floop"] [data-via="hypergate"]\')?.textContent === "Through Hypergate · Philip"'));
      }
      await shot(`floop-hypergate-${theme}`);
    }
  } catch (e) {
    report.errors.push(String((e && e.stack) || e));
  } finally {
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
    win.destroy();
    app.exit(report.errors.length ? 1 : 0);
  }
});
