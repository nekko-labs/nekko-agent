// Capture script for layout-evidence-integration.cjs (#4063):
//   NEKKO_LAYOUT_FIXTURE=startup-skeleton-fixture.tsx NEKKO_LAYOUT_SANDBOX=startup-skeleton-sandbox.cjs
// Shots of the App against a slow engine: before settings arrive, before the open
// chat's transcript arrives, and settled. Hidden, off-screen, non-focusable, network blocked.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { captures: [], text: {}, errors: [] };
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const minX = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x)), minY = Math.min(...screen.getAllDisplays().map((d) => d.bounds.y));
  const win = new BrowserWindow({ width: 1280, height: 800, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: minX - 1700, y: minY - 1100, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(String(e.message).slice(0, 300)); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const shot = async (name) => {
    const f = path.join(out, name + '.png');
    fs.writeFileSync(f, (await win.capturePage(undefined, { stayHidden: true, stayAwake: false })).toPNG());
    report.captures.push(name);
    report.text[name] = await run(`({ loadingText: [...document.querySelectorAll('span,p')].some((n) => n.textContent.trim() === 'Loading…'), rail: !!document.querySelector('.rail .nav-item'), skeletons: [...document.querySelectorAll('[data-skeleton]')].map((n) => { const r = n.getBoundingClientRect(), p = n.querySelector('.hairline-skeleton'), pr = p?.getBoundingClientRect(); return { label: n.getAttribute('aria-label'), rect: [r.x, r.y, r.width, r.height].map(Math.round), opacity: getComputedStyle(n).opacity, anim: n.getAnimations().map((a) => [a.animationName, a.playState, Math.round(a.currentTime)]), vis: document.visibilityState, piece: pr && [pr.x, pr.y, pr.width, pr.height].map(Math.round), pieceBg: p && getComputedStyle(p).backgroundColor, paper: getComputedStyle(document.documentElement).getPropertyValue('--paper') }; }) })`);
  };
  const at = async (ms) => { for (let i = 0; i < 200 && !(await run('typeof fixtureStart === "number"')); i++) await sleep(25); const left = ms - await run('performance.now() - fixtureStart'); if (left > 0) await sleep(left); };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    win.showInactive();
    await at(1200); await shot('1-before-settings');
    await at(4500); await shot('2-before-transcript');
    await at(8000); await shot('3-settled');
  } catch (e) { report.errors.push(String(e && e.stack || e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  app.exit(0);
});
