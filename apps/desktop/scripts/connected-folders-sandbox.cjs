// The folders and repositories in a chat (#5849): the Configurations panel and its list, in both themes,
// on synthetic records, in a hidden window that never takes focus. Run through layout-evidence-integration.cjs with
// NEKKO_LAYOUT_FIXTURE=connected-folders-fixture.tsx NEKKO_LAYOUT_SANDBOX=connected-folders-sandbox.cjs
// (NEKKO_TEST_SOURCE=<base worktree> NEKKO_TEST_LABEL=before captures the unchanged renderer and skips the checks).
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Run through layout-evidence-integration.cjs');
const before = process.env.NEKKO_TEST_LABEL === 'before';
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'profile'));
const HEIGHT = 720;
app.whenReady().then(async () => {
  isolate(session);
  const win = new BrowserWindow({ width: 1010, height: HEIGHT, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -12000, y: -12000, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  const report = { checks: [], errors: [] };
  win.on('focus', () => report.errors.push('Unexpected window focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message); });
  const run = (code) => win.webContents.executeJavaScript(code, true);
  const check = async (name, code) => { if (before) return; const passed = !!(await run(code)); report.checks.push({ name, passed }); if (!passed) throw Error(name); };
  // A hidden window can hand back its previous frame; a one-pixel resize forces a fresh paint.
  const shot = async (name, width = 1010) => { win.setContentSize(width + 1, HEIGHT); await sleep(120); win.setContentSize(width, HEIGHT); win.webContents.invalidate(); await sleep(350); fs.writeFileSync(path.join(out, name + '.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG()); };
  const show = async (chat, view, theme) => { await run(`window.integration.show('${chat}', '${view}', '${theme}')`); await sleep(400); };
  const open = async () => { await run('document.querySelector("[data-mode-folders] [aria-haspopup=menu]").click()'); await sleep(700); };
  const MENU = 'document.querySelector("[role=menu][aria-label=Environment]")';
  const row = (text) => `[...${MENU}.querySelectorAll('[role=menuitemcheckbox]')].find((b) => b.textContent.includes('${text}'))`;
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await sleep(1200);
    for (const theme of ['dark', 'light']) {
      await show('several', 'detailed', theme);
      await shot(`panel-${theme}`);
      await open();
      await shot(`menu-${theme}`);
    }
    await check('the menu is on screen and above the panel', `(() => { const r = ${MENU}.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && ${MENU}.contains(document.elementFromPoint(r.x + 30, r.y + 30)); })()`);
    await check('the chat’s own come first', `[...${MENU}.querySelectorAll('[role=menuitemcheckbox]')].map((b) => b.getAttribute('aria-checked')).join() === 'true,true,true,false,false,false'`);
    if (!before) {
      await run(`${row('marketing-site')}.click()`);
      await sleep(400);
      await check('a click connects a folder and moves it up', `window.integration.chat().supporting.includes('site') && ${row('marketing-site')}.getAttribute('aria-checked') === 'true'`);
      await run(`${row('acme/docs')}.click()`);
      await sleep(400);
      await check('another click takes a repository out', `!window.integration.chat().supporting.includes('docs')`);
    }
    await show('several', 'detailed', 'dark');
    if (!before) {
      await run('document.querySelector(".connected-folders button[aria-label*=\\"acme/docs\\"]").click()');
      await sleep(400);
      await check('the panel’s own × takes one out', `!window.integration.chat().supporting.includes('docs') && window.integration.chat().main === 'notes'`);
    }
    for (const chat of ['many', 'none']) {
      await show(chat, 'detailed', 'dark');
      await shot(`panel-${chat}`);
      await open();
      await shot(`menu-${chat}`);
    }
    await show('several', 'simple', 'dark');
    await shot('simple');
    await show('several', 'detailed', 'light');
    await shot('narrow', 380);
    await open();
    await shot('narrow-menu', 380);
    await check('nothing overflows sideways at 380', 'document.documentElement.scrollWidth <= innerWidth');
  } catch (e) { report.errors.push(String(e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
  app.exit(report.errors.length ? 1 : 0);
});
