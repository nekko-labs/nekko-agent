// Hidden, off-screen, non-focusable: captures the title bar's resource chip (and,
// on an older revision, the hardware strip and floating chip it replaces).
// Launch through chat-search-integration.cjs with NEKKO_FIXTURE=titlebar-hud-fixture.tsx.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out0 = process.env.NEKKO_INTEGRATION_OUT;
if (!out0) throw Error('Launch through chat-search-integration.cjs');
const base = Boolean(process.env.NEKKO_TEST_REVISION);
const out = path.join(out0, base ? 'before' : 'after');
fs.mkdirSync(out, { recursive: true });
fs.rmSync(path.join(out, 'report.json'), { force: true });
app.setPath('userData', path.join(out, 'profile'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { checks: {}, captures: [], errors: [] };
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ width: 1280, height: 420, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -10000, y: -10000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(String(e.message).slice(0, 400)); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const shot = async (name, rect) => {
    for (let i = 0; i < 4; i++) { win.webContents.invalidate(); await sleep(80); await win.capturePage({ x: 0, y: 0, width: 4, height: 4 }, { stayHidden: true }); }
    const file = path.join(out, `${name}.png`);
    fs.writeFileSync(file, (await win.capturePage(rect, { stayHidden: true })).toPNG());
    report.captures.push(file);
  };
  try {
    await win.loadFile(path.join(out0, 'index.html'));
    for (let i = 0; i < 100 && !await run('!!window.hudFixture && !!document.querySelector(".titlebar")'); i++) await sleep(100);
    await run(`document.head.insertAdjacentHTML('beforeend','<style id="still">*,*::before,*::after{transition:none!important;animation:none!important}</style>')`);
    for (const theme of ['dark', 'light']) {
      await run(`window.hudFixture.theme('${theme}')`);
      await sleep(1200);
      report.checks[`${theme}Theme`] = await run(`document.documentElement.dataset.theme === '${theme}'`);
      if (!base) {
        report.checks[`${theme}ChipInTitlebar`] = await run(`!!document.querySelector('.titlebar .resource-hud-titlebar__chip')`);
        report.checks[`${theme}Summary`] = await run(`document.querySelector('[data-hud-summary]')?.textContent || ''`);
        report.checks[`${theme}NoStrip`] = await run(`!document.querySelector('[data-expert-monitor]')`);
        report.checks[`${theme}NoFloatingChip`] = await run(`!document.querySelector('.monitor-chip')`);
      }
      await shot(`window-${theme}`);
      await shot(`titlebar-${theme}`, { x: 0, y: 0, width: 1000, height: 60 });
      if (!base) {
        await run(`document.querySelector('.resource-hud-titlebar__chip').click()`);
        await sleep(800);
        report.checks[`${theme}PanelOpen`] = await run(`!!document.querySelector('[data-hud-panel] [data-running-monitor]')`);
        win.setContentSize(1280, 820);
        await sleep(300);
        await shot(`panel-${theme}`, { x: 0, y: 0, width: 760, height: 820 });
        await run(`document.querySelector('.resource-hud-titlebar__chip').click()`);
        win.setContentSize(1280, 420);
        await sleep(300);
      }
    }
    report.background = { visible: win.isVisible(), focused: win.isFocused() };
  } catch (e) { report.errors.push(String(e && e.stack || e)); }
  finally {
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    win.destroy();
    app.exit(report.errors.length ? 1 : 0);
  }
});
