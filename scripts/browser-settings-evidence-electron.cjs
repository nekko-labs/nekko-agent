// Hidden, off-screen, non-focusable capture of browser-settings-evidence-fixture.tsx.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs'), path = require('node:path');
const dir = process.env.NEKKO_EVIDENCE_DIR, kind = process.env.NEKKO_EVIDENCE_KIND;
const profile = fs.mkdtempSync(path.join(dir, 'profile-'));
app.setPath('userData', profile); app.setPath('sessionData', profile);
const report = { kind, captures: [], errors: [], checks: [] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((r, done) => done({ cancel: !/^(file:|data:|blob:)/.test(r.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, d) => d(false));
  const left = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x));
  const win = new BrowserWindow({ width: 860, height: 1360, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: left - 5000, y: -3000, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('OS focus taken'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  try {
    await win.loadFile(path.join(dir, 'index.html'));
    for (const theme of ['light', 'dark']) {
      await run(`document.documentElement.dataset.theme='${theme}'`);
      await run('document.fonts.ready');
      await sleep(600);
      // Freeze motion on a readable frame: the dots show all three, the label its plain colour.
      await run(`(()=>{const s=document.createElement('style');s.id='freeze';s.textContent='*,*::before,*::after{animation-play-state:paused!important;animation-delay:-1.2s!important}';document.head.append(s)})()`);
      await sleep(200);
      report.checks.push({ name: `${theme} the signed-in sites are listed`, passed: await run(`document.querySelectorAll('[data-signed-in-site]').length === 3`) });
      report.checks.push({ name: `${theme} the empty state says why`, passed: await run(`document.body.textContent.includes('Not signed in anywhere')`) });
      report.checks.push({ name: `${theme} nothing is wider than its column`, passed: await run(`[...document.querySelectorAll('[data-browser-settings]')].every(c=>c.scrollWidth<=c.clientWidth+1)`) });
      const image = await win.capturePage(undefined, { stayHidden: true, stayAwake: true });
      if (image.isEmpty()) throw Error('empty capture');
      const file = path.join(dir, `browser-settings-${theme}.png`);
      fs.writeFileSync(file, image.toPNG());
      report.captures.push(file);
      await run(`document.getElementById('freeze').remove()`);
    }
    report.background = { focused: win.isFocused(), visible: win.isVisible() };
  } catch (e) { report.errors.push(String(e)); }
  finally {
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify(report, null, 2));
    console.log(kind, JSON.stringify(report, null, 2));
    win.destroy();
    app.exit(report.errors.length || report.checks.some((c) => !c.passed) ? 1 : 0);
  }
});
