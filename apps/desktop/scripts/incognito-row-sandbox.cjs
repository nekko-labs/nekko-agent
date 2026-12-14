// Actual App + synthetic data, never the user's host. Run through layout-evidence-integration.cjs.
// One chat in the Agents panel is incognito: its row shows the incognito hat.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const report = { captures: [], checks: [], errors: [] };
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const minX = Math.min(...screen.getAllDisplays().map(d => d.bounds.x));
  const win = new BrowserWindow({ width: 1440, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: minX - 1700, y: -1100, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => { report.errors.push('took focus'); });
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 3) report.errors.push(message); });
  const run = s => win.webContents.executeJavaScript(s, true);
  const ready = async () => { for (let i = 0; i < 60 && !(await run("!!document.querySelector('.agent-chip')")); i++) await sleep(200); await sleep(600); };
  try {
    await win.loadFile(path.join(out, 'index.html')); await ready();
    await run(`localStorage.setItem('nekko.agentPanelView', JSON.stringify({groupBy:'none'})); location.reload()`).catch(() => {});
    await sleep(500); await ready();
    await run(`(() => { const st = layoutFixture.store; const s = st.getState();
      st.setState({ sessions: s.sessions.map((c, i) => i === 0 ? { ...c, title: 'Private question', incognito: true } : c) }); })()`);
    await sleep(500);
    const rect = await run(`(() => { const r = document.querySelector('.agent-chip').closest('aside, nav, [data-agent-panel]')?.getBoundingClientRect() ?? document.querySelector('.agent-chip').parentElement.getBoundingClientRect(); return { x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(Math.min(r.width, 420)), height: Math.ceil(Math.min(r.height, 420)) }; })()`);
    const f = path.join(out, 'incognito-row.png');
    fs.writeFileSync(f, (await win.capturePage(rect, { stayHidden: true, stayAwake: false })).toPNG()); report.captures.push(f);
    report.checks.push(`incognito hat on a row: ${await run(`!!document.querySelector('[aria-label="Incognito chat"]')`)}`);
  } catch (e) { report.errors.push(String(e && e.stack || e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  app.exit(report.errors.length ? 1 : 0);
});
