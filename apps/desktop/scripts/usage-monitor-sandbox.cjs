// Captures usage-monitor-fixture.tsx in a hidden, off-screen, non-focusable
// window: the Running monitor's Agents (and, before they merged, Usage) lines,
// the chip and the heavy-use toast.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Use usage-monitor-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'profile'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ title: 'Usage monitor fixture', width: 900, height: 760, useContentSize: true, show: false, focusable: false, x: -10000, y: -10000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const report = { errors: [], captures: [] };
  win.on('show', () => report.errors.push('Window shown'));
  win.on('focus', () => report.errors.push('Window focused'));
  win.webContents.on('console-message', (e) => { const m = e.message ?? e; if (/error|uncaught/i.test(String(e.level) + m)) report.errors.push('console: ' + String(m).slice(0, 400)); });
  const run = code => win.webContents.executeJavaScript(code, true);
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await win.webContents.insertCSS('*, *::before, *::after { animation: none !important; transition: none !important; }');
    await sleep(1500);
    // Open Agents (and Usage where it still exists) and the first agent, as a user would.
    await run(`for (const n of ['agents', 'usage']) document.querySelector('[data-running-section="' + n + '"] > .running-monitor__summary[aria-expanded="false"]')?.click(); 0`);
    await sleep(300);
    await run(`document.querySelector('[data-running-chat="cards"] > .running-monitor__agent[aria-expanded="false"]')?.click(); 0`);
    await sleep(500);
    report.measure = JSON.parse(await run(`(() => JSON.stringify({
      agents: [...document.querySelectorAll('[data-running-chat], [data-running-usage]')].map((r) => r.textContent),
      summaries: [...document.querySelectorAll('.running-monitor__section > .running-monitor__summary')].map((r) => r.textContent),
      chip: document.querySelector('[data-hud-summary]')?.textContent ?? null,
      toast: document.querySelector('[role="status"], [role="alert"]')?.textContent ?? null,
    }))()`));
    const file = path.join(out, 'usage-monitor.png');
    fs.writeFileSync(file, (await win.capturePage(undefined, { stayHidden: true })).toPNG()); report.captures.push(file);
    report.background = { visible: win.isVisible(), focused: win.isFocused() };
  } catch (e) { report.errors.push(String(e.stack || e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 2));
  win.destroy(); app.exit(report.errors.length ? 1 : 0);
});
