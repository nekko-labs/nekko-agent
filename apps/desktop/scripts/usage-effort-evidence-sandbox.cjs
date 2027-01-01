// Captures usage-effort-evidence-fixture.tsx hidden, off-screen and non-focusable.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Run through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ show: false, paintWhenInitiallyHidden: true, focusable: false, skipTaskbar: true, x: -12000, y: -12000, width: 1300, height: 760, useContentSize: true, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.webContents.on('console-message', (e) => { if (e.level === 'error') console.error(e.message); });
  await win.loadFile(path.join(out, 'index.html'));
  const run = (code) => win.webContents.executeJavaScript(code, true);
  for (let i = 0; i < 60 && !(await run(`document.querySelectorAll('.monitors-dock__bar').length >= 6 && !!document.querySelector('[data-model-picker]')`)); i++) await sleep(100);
  await sleep(600);
  for (const name of ['dock', 'levels', 'picker']) {
    const sel = name === 'picker' ? '[data-model-picker]' : `[data-evidence="${name}"]`;
    const r = await run(`(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return { x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(r.width), height: Math.ceil(r.height) }; })()`);
    for (let i = 0; i < 2; i++) { win.webContents.invalidate(); await sleep(150); await win.capturePage(undefined, { stayHidden: true }); }
    fs.writeFileSync(path.join(out, `${name}.png`), (await win.capturePage(r, { stayHidden: true })).toPNG());
  }
  console.log('dock text:', JSON.stringify(await run(`document.querySelector('.monitors-dock__utilization')?.innerText`)));
  app.exit(0);
}).catch((e) => { console.error(e); app.exit(1); });
