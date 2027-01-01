// Captures token-rate-fixture.tsx in a hidden, off-screen, non-focusable
// window: the rows as drawn, then with the pointer on tok/min (renderer input,
// not OS input), and measures whether the narrow row wrapped its numbers.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Use token-rate-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'profile'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ title: 'Token rate fixture', width: 800, height: 420, useContentSize: true, show: false, focusable: false, x: -10000, y: -10000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const report = { errors: [], captures: [] };
  win.on('show', () => report.errors.push('Window shown'));
  win.on('focus', () => report.errors.push('Window focused'));
  const run = code => win.webContents.executeJavaScript(code, true);
  const shot = async (name) => { const file = path.join(out, name); fs.writeFileSync(file, (await win.capturePage(undefined, { stayHidden: true })).toPNG()); report.captures.push(file); };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await win.webContents.insertCSS('.dots, .reply-activity-icon * { animation: none !important; }');
    await sleep(600);
    report.measure = JSON.parse(await run(`(() => {
      const rows = {};
      for (const id of ['wide', 'narrow']) {
        const row = document.querySelector('#' + id + ' [data-reply-live]');
        const label = row.querySelector('.live-activity-label').getBoundingClientRect();
        const stats = row.querySelector('[data-reply-stats]').getBoundingClientRect();
        rows[id] = { statsBelowLabel: stats.top >= label.bottom - 1, statsLeftAtText: Math.abs(stats.left - label.left) < 1, text: row.querySelector('[data-reply-stats]').textContent };
      }
      const burn = document.querySelector('#wide [data-reply-burn]');
      const r = burn && burn.getBoundingClientRect();
      return JSON.stringify({ rows, burn: r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null });
    })()`));
    await shot('rows.png');
    if (report.measure.burn) {
      win.webContents.sendInputEvent({ type: 'mouseMove', x: report.measure.burn.x, y: report.measure.burn.y });
      await sleep(1200);
      report.tip = await run(`(() => { const t = document.querySelector('[data-token-rate-tip]'); return t ? t.textContent : null; })()`);
      await shot('tooltip.png');
    }
    report.background = { visible: win.isVisible(), focused: win.isFocused() };
  } catch (e) { report.errors.push(String(e.stack || e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 2));
  win.destroy(); app.exit(report.errors.length ? 1 : 0);
});
