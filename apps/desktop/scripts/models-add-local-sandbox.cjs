// Captures the Models page fixture: the side menu, then adding LM Studio
// while it looks for a running server, then the form once none answers.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Use models-add-local-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'profile'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ title: 'Models add local fixture', width: 1280, height: 900, useContentSize: true, show: false, focusable: false, x: -10000, y: -10000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const report = { errors: [], captures: [], checks: {} };
  win.on('show', () => report.errors.push('Window shown'));
  win.on('focus', () => report.errors.push('Window focused'));
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 3) report.errors.push('console: ' + message.slice(0, 300)); });
  const run = code => win.webContents.executeJavaScript(code, true);
  const shot = async (name) => { const f = path.join(out, name + '.png'); fs.writeFileSync(f, (await win.capturePage(undefined, { stayHidden: true })).toPNG()); report.captures.push(f); };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await win.webContents.insertCSS('*, *::before, *::after { animation: none !important; transition: none !important; }');
    await sleep(1200);
    report.checks.menu = await run("[...document.querySelectorAll('.models-navigation button')].map(b => b.textContent)");
    report.checks.discoverButton = await run("document.body.textContent.includes('Discover local servers')");
    await shot('menu');
    await run("document.querySelector('[data-models-section=connections]')?.scrollIntoView({ block: 'center' })");
    await sleep(300);
    await shot('local-servers');
    const clicked = await run("(() => { const b = document.querySelector('[aria-label=\"Add LM Studio\"]'); if (!b) return false; b.click(); return true; })()");
    report.checks.clicked = clicked;
    if (clicked) {
      await sleep(300);
      report.checks.looking = await run("document.body.textContent.includes('Looking for LM Studio')");
      await shot('looking');
      await run('window.__finishDiscover()');
      await sleep(500);
      report.checks.form = await run("!!document.querySelector('[data-provider-setup=lmstudio]')");
      await run("document.querySelector('[data-provider-setup]')?.scrollIntoView({ block: 'center' })");
      await sleep(300);
      await shot('form');
    }
  } catch (e) { report.errors.push(String(e.stack || e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify({ checks: report.checks, errors: report.errors.slice(0, 6) }, null, 2));
  win.destroy(); app.exit(0);
});
