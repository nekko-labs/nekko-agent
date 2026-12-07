// Captures the Models page's local section and checks its panels: System
// models starts folded, the Model server starts open on Loaded models (empty
// or not), and the search is one field. Real Electron renderer, hidden and off-screen,
// isolated from the user profile, engine and network.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
const baseline = process.env.NEKKO_TEST_LABEL === 'models-sections-before';
app.setPath('userData', fs.mkdtempSync(path.join(out, 'profile-')));
const sleep = ms => new Promise(r => setTimeout(r, ms));
app.whenReady().then(async () => {
  const report = { captures: [], checks: [], errors: [] };
  session.defaultSession.webRequest.onBeforeRequest((req, done) => done({ cancel: !/^(file:|data:|blob:)/.test(req.url) }));
  session.defaultSession.setPermissionRequestHandler((_c, _p, done) => done(false));
  const x = Math.min(...screen.getAllDisplays().map(d => d.bounds.x));
  const y = Math.min(...screen.getAllDisplays().map(d => d.bounds.y));
  const win = new BrowserWindow({ width: 1280, height: 1100, useContentSize: true, show: false, paintWhenInitiallyHidden: true, focusable: false, skipTaskbar: true, x: x - 3000, y: y - 1600, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); });
  const run = source => win.webContents.executeJavaScript(source);
  const wait = async (source) => { for (let i = 0; i < 80; i++) { if (await run(source)) return; await sleep(100); } throw Error(`Timed out: ${source}`); };
  const capture = async (name, width, height, theme) => {
    win.setContentSize(width, height);
    await run(`fixture.theme('${theme}')`);
    await sleep(450);
    // Only the local section is in the shot: the cloud list above it is another page's evidence.
    await run(`(() => { document.querySelector('[data-models-section=cloud]').style.display = 'none'; document.querySelector('.models-workspace').scrollTop = 0; })()`);
    await sleep(450);
    // A hidden window hands back its last composited frame, which can trail the DOM by a state: take one to flush it.
    await win.capturePage(undefined, { stayHidden: true }).catch(() => null);
    await sleep(450);
    const file = path.join(out, `${name}.png`);
    fs.writeFileSync(file, (await win.capturePage(undefined, { stayHidden: true })).toPNG());
    report.captures.push(file);
  };
  const check = async (name, source) => { await wait(source); report.checks.push(name); };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await wait("!!document.querySelector('[data-model-family=gemma4e4b]')");
    // The first capture of a hidden window can return a frame from before the theme and scroll applied.
    await sleep(600);
    await win.capturePage(undefined, { stayHidden: true }).catch(() => null);
    for (const [name, w, h, theme] of [['desktop-dark', 1280, 1100, 'dark'], ['desktop-light', 1280, 1100, 'light'], ['narrow-dark', 390, 1100, 'dark']]) await capture(name, w, h, theme);
    if (!baseline) {
      win.setContentSize(1280, 1100);
      await run("fixture.theme('dark')");
      await check('System models starts folded', "!document.querySelector('[data-models-section=system]').open && !document.body.innerText.includes('Apple speech')");
      await check('Model server starts open on Loaded models', "document.querySelector('[data-model-server] button[aria-expanded]').getAttribute('aria-expanded')==='true' && document.body.innerText.includes('Loaded models')");
      await check('Loaded models shows its empty line', "!!document.querySelector('[data-loaded-empty]')");
      await check('Engines, System models and Model server are raised panels with no border', "['[data-models-section=engines]','[data-models-section=system]','[data-model-server-panel]'].every(s => { const c = getComputedStyle(document.querySelector(s)); return c.boxShadow !== 'none' && c.borderTopWidth === '0px'; })");
      await check('No divider sits above the local library', "getComputedStyle(document.querySelector('[data-models-section=library]')).borderTopWidth==='0px'");
      await check('Search, format and sort share two lines', "(() => { const s = document.querySelector('[data-models-search]'); const f = document.querySelector('select[aria-label=\"Catalog format\"]'); const sort = document.querySelector('[data-model-sort]'); const tabs = document.querySelector('[data-kind-filter=all]'); return (!f || s.contains(f)) && (!sort || Math.abs(sort.getBoundingClientRect().top - tabs.getBoundingClientRect().top) < 12); })()");
      await run("document.querySelector('[data-model-server] button[aria-expanded]').click()");
      await check('Model server folds', "!document.body.innerText.includes('Loaded models')");
      await check('Serving switch stays visible while folded', "document.body.innerText.includes('Serving')");
      await sleep(300);
      await capture('desktop-dark-folded', 1280, 1100, 'dark');
      await run("document.querySelector('[data-models-section=system] summary').click()");
      await check('System models opens', "document.body.innerText.includes('Apple speech')");
      await run("document.querySelector('[data-model-server] button[aria-expanded]').click()");
      await check('Model server opens again on Loaded models', "document.body.innerText.includes('Loaded models')");
      await run("document.querySelector('[data-models-section=system]').open=false");
      await run("[...document.querySelectorAll('.models-navigation button')].find(b=>b.textContent==='System models').click()");
      await check('The side menu opens System models', "document.querySelector('[data-models-section=system]').open");
      await sleep(1200);
      await capture('desktop-dark-open', 1280, 1100, 'dark');
    }
  } catch (error) {
    report.errors.push(error.stack || String(error));
  }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  app.exit(report.errors.length ? 1 : 0);
});
