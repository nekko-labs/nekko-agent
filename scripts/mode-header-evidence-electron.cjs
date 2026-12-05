const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs'), path = require('node:path');
const dir = process.env.NEKKO_EVIDENCE_DIR;
const profile = fs.mkdtempSync(path.join(dir, 'profile-'));
app.setPath('userData', profile); app.setPath('sessionData', profile);
const report = { checks: [], errors: [], captures: [] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((r, done) => done({ cancel: !/^(file:|data:|blob:)/.test(r.url) }));
  session.defaultSession.setPermissionRequestHandler((w, p, d) => d(false));
  const left = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x));
  const win = new BrowserWindow({ width: 1200, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: left - 5000, y: -3000, webPreferences: { contextIsolation: true, sandbox: true } });
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const settle = async () => { await run('document.fonts.ready'); await sleep(350); };
  const capture = async (name) => { await settle(); const img = await win.capturePage(undefined, { stayHidden: true }); fs.writeFileSync(path.join(dir, name + '.png'), img.toPNG()); report.captures.push(path.join(dir, name + '.png')); };
  try {
    await win.loadFile(path.join(dir, 'index.html')); win.showInactive(); await settle();
    // Apply Careful so the panel remembers it, then edit the chat away from it.
    await run(`document.querySelector('[data-saved-mode="careful"]').click()`); await settle();
    await capture('applied');
    await run(`evidence.set({ incognito: true })`); await settle();
    await capture('edited-header');
    fs.writeFileSync(path.join(dir, 'dump.txt'), await run('JSON.stringify({ h2: document.querySelector(\'.mode-head h2\').innerText, head: document.querySelector(\'.mode-head\').innerText })'));
    report.checks.push({ name: 'header names the edited mode', passed: await run('!!document.querySelector(\'.mode-head\').innerText.includes(\'Update\')') });
  } catch (e) { report.errors.push(String(e)); }
  finally { fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify({ failed: report.checks.filter((c) => !c.passed), errors: report.errors })); win.destroy(); app.exit(report.errors.length ? 1 : 0); }
});