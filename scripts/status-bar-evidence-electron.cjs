// Hidden, non-focusable, off-screen window; capturePage with stayHidden. Never shown over the desktop. (#4959)
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs'), path = require('node:path');
const dir = process.env.NEKKO_EVIDENCE_DIR, kind = process.env.NEKKO_EVIDENCE_KIND;
const profile = fs.mkdtempSync(path.join(dir, 'profile-'));
app.setPath('userData', profile); app.setPath('sessionData', profile);
const report = { kind, revision: process.env.NEKKO_EVIDENCE_REVISION, checks: [], errors: [], captures: [] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const W = 1280, H = 420;
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((r, done) => done({ cancel: !/^(file:|data:|blob:)/.test(r.url) }));
  session.defaultSession.setPermissionRequestHandler((w, p, d) => d(false));
  const left = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x));
  const win = new BrowserWindow({ width: W, height: H, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: left - 5000, y: -3000, title: 'Isolated status bar evidence', webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('OS focus taken'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const settle = async () => { await run('document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))'); await sleep(600); };
  const capture = async (name) => {
    await settle();
    await win.capturePage(undefined, { stayHidden: true, stayAwake: true });
    const image = await win.capturePage(undefined, { stayHidden: true, stayAwake: true });
    if (image.isEmpty()) throw Error('empty capture');
    const file = path.join(dir, name + '.png');
    fs.writeFileSync(file, image.toPNG()); report.captures.push({ file, size: image.getSize() });
  };
  const check = async (name, s) => { try { report.checks.push({ name, passed: !!(await run(s)) }); } catch (e) { report.checks.push({ name, passed: false, error: String(e) }); } };
  try {
    await win.loadFile(path.join(dir, 'index.html')); win.showInactive(); await sleep(800);
    for (const [theme, preset] of [['light', 'x-plum-white'], ['dark', 'x-plum-dark']]) {
      await run(`document.documentElement.dataset.theme='${theme}';document.documentElement.dataset.preset='${preset}'`);
      await run('window.__bar(false)'); await settle();
      await check(`${preset} bar is off`, "!document.querySelector('[data-status-bar]')");
      await capture(`status-bar-before-${preset}`);
      await run('window.__bar(true)'); await settle();
      await check(`${preset} five items`, "document.querySelectorAll('[data-statusbar-item]').length===5");
      await check(`${preset} bar is at the bottom`, "(()=>{const b=document.querySelector('[data-status-bar]').getBoundingClientRect();return Math.abs(b.bottom-innerHeight)<1&&b.height===24})()");
      await capture(`status-bar-after-${preset}`);
    }
    report.background = { focused: win.isFocused(), bounds: win.getBounds() };
  } catch (e) { report.errors.push(String(e)); }
  finally {
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify(report, null, 2));
    console.log(kind, JSON.stringify({ checks: report.checks.length, failed: report.checks.filter((x) => !x.passed), errors: report.errors, captures: report.captures.length }, null, 2));
    win.destroy(); app.exit(report.errors.length || report.checks.some((c) => !c.passed) ? 1 : 0);
  }
});
