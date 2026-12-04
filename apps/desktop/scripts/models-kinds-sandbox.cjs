// Captures the Models page fixture hidden, off-screen and non-focusable: the
// recommendations with their picture rows, each kind filter, then a search
// under Pictures and the rest of Hugging Face behind its button.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const report = { captures: [], checks: {}, errors: [], bounds: null };
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const minX = Math.min(...screen.getAllDisplays().map(d => d.bounds.x)), minY = Math.min(...screen.getAllDisplays().map(d => d.bounds.y));
  const win = new BrowserWindow({ width: 1280, height: 1000, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: minX - 1700, y: minY - 1100, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('took focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const run = s => win.webContents.executeJavaScript(s, true);
  const shot = async name => { await sleep(500); const f = path.join(out, name + '.png'); fs.writeFileSync(f, (await win.capturePage(undefined, { stayHidden: true })).toPNG()); report.captures.push(f); };
  const settle = async probe => { for (let i = 0; i < 60 && !(await run(probe)); i++) await sleep(150); };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    report.bounds = win.getBounds();
    await settle("!!document.querySelector('[data-kind-filter=best]')");
    await run("document.querySelector('[data-kind-filter=best]').click()");
    await settle("!!document.querySelector('[data-recommendations]') && document.body.innerText.includes('models')");
    await shot('models-all');
    report.checks.pictureRows = await run("document.querySelectorAll('[data-image-recommendation]').length");
    if (await run("!!document.querySelector('[data-kind-filter]')")) {
      for (const kind of ['image', 'video']) {
        await run(`document.querySelector('[data-kind-filter=${kind}]').click()`);
        await settle("!!document.querySelector('[data-kind-note]')");
        report.checks[kind] = await run("document.querySelector('[data-kind-note]')?.textContent");
        await shot(`models-${kind}`);
      }
      const rows = "document.querySelectorAll('[aria-label=Models] > button[aria-pressed]').length";
      await run("document.querySelector('[data-kind-filter=image]').click()");
      await run("(()=>{const i=document.querySelector('input[aria-label=\"Search models\"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,'flux');i.dispatchEvent(new Event('input',{bubbles:true}));})()");
      await sleep(900);
      report.checks.searchRows = await run(rows);
      await shot('models-image-search');
      if (await run("!!document.querySelector('[data-more-models]')")) {
        await run("document.querySelector('[data-more-models]').click()");
        await sleep(200);
        report.checks.moreRows = await run(rows);
        report.checks.moreNote = await run("document.querySelector('[data-more-note]')?.textContent");
        await shot('models-image-search-more');
      }
    }
    // The same page with a model list an update check brought.
    // A hash alone is a same-page navigation: reload so the fixture reads it.
    await win.loadFile(path.join(out, 'index.html'), { hash: 'update' });
    await run('location.reload()').catch(() => undefined);
    await sleep(800);
    await settle("!!document.querySelector('[data-kind-filter=best]')");
    await run("document.querySelector('[data-kind-filter=best]').click()");
    await settle("!!document.querySelector('[data-recommendations]') && document.body.innerText.includes('models')");
    report.checks.feedLine = await run("[...document.querySelectorAll('[data-recommendations] span')].map(s => s.textContent).find(t => t.startsWith('From ')) || null");
    await shot('models-feed-update');
  } catch (e) { report.errors.push(String(e)); process.exitCode = 1; }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 1));
  win.destroy(); app.exit(process.exitCode || 0);
});
