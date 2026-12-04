// Synthetic reply evidence. No host, network, user profile or OS input.
// NEKKO_TEST_REVISION=<rev> captures matching before evidence.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through chat-search-integration.cjs');
const before = !!process.env.NEKKO_TEST_REVISION;
const dir = path.join(out, before ? 'before' : 'after');
fs.mkdirSync(dir, { recursive: true });
app.setPath('userData', path.join(dir, 'profile'));
app.setPath('sessionData', path.join(dir, 'profile'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((request, done) => done({ cancel: !/^(file:|data:|blob:)/.test(request.url) }));
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  const left = Math.min(...screen.getAllDisplays().map(d => d.bounds.x));
  const win = new BrowserWindow({
    width: 730, height: 420, useContentSize: true, show: false, focusable: false, skipTaskbar: true,
    x: left - 3000, y: -2000, title: 'Synthetic token count verification',
    webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  const report = { checks: [], errors: [] };
  win.on('focus', () => report.errors.push('Fixture took focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push('console: ' + e.message.slice(0, 300)); });
  const run = source => win.webContents.executeJavaScript(source, true);
  const check = (name, ok) => report.checks.push({ name, passed: !!ok });
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 50 && !(await run('document.querySelectorAll("[data-turn-stats]").length >= 2')); i++) await sleep(200);
    await sleep(500);
    const rows = await run(`[...document.querySelectorAll('[data-turn-stats]')].map(r => r.textContent || '')`);
    report.rows = rows;
    check('both replies show their measurements', rows.length === 2);
    if (!before) {
      check('over a million reads in millions, cut not rounded', /\b1\.14m in\b/.test(rows[0] || ''));
      check('output in thousands is cut, not rounded', /\b18k out\b/.test(rows[0] || ''));
      check('13,900 reads 13k, not 14k', /\b13k in\b/.test(rows[1] || ''));
      check('1,960 reads 1.9k, not 2.0k', /\b1\.9k out\b/.test(rows[1] || ''));
    }
    fs.writeFileSync(path.join(dir, 'token-counts.png'), (await win.capturePage(undefined, { stayHidden: true, stayAwake: false })).toPNG());
  } catch (e) {
    report.errors.push(String(e && e.stack || e));
  }
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  const failed = report.errors.length || report.checks.some(c => !c.passed);
  win.destroy();
  app.exit(failed ? 1 : 0);
});
