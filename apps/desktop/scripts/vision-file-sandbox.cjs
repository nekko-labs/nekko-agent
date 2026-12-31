// A photo for a local model that lacks its projector, in both themes. Hidden window only.
// NEKKO_FIXTURE=vision-file-fixture.tsx NEKKO_SANDBOX=vision-file-sandbox.cjs node apps/desktop/scripts/chat-search-integration.cjs
const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
const before = !!process.env.NEKKO_TEST_REVISION;
app.setPath('userData', path.join(out, 'profile'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  let failed = null;
  try {
    for (const state of before ? ['ask'] : ['ask', 'line', 'downloading']) for (const theme of ['dark', 'light']) {
      const win = new BrowserWindow({ width: 1000, height: 480, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -5000, y: -5000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
      const run = (s) => win.webContents.executeJavaScript(s, true);
      const text = (sel) => run(`document.querySelector('${sel}')?.innerText.replace(/\\s+/g, ' ').trim() ?? null`);
      const page = path.join(out, `index-${theme}.html`);
      fs.writeFileSync(page, fs.readFileSync(path.join(out, 'index.html'), 'utf8').replace('data-theme="dark"', `data-theme="${theme}"`));
      await win.loadFile(page, { hash: state });
      for (let i = 0; i < 60 && !await run('!!window.dropPhoto && !!document.querySelector("[contenteditable], textarea")'); i++) await sleep(200);
      await sleep(600);
      await run('dropPhoto()');
      for (let i = 0; i < 6; i++) { await sleep(300); win.webContents.invalidate(); await win.capturePage(undefined, { stayHidden: true }); }
      if (!before) {
        const asks = await text('[data-install-for-file]');
        if (state === 'downloading') assert.equal(asks, null);
        else assert.match(asks, /^Download what Qwen3\.8 27B needs to see photos\? .*931 MB download.*Not now Always install Download$/);
        if (state === 'line') { await run(`Array.from(document.querySelectorAll('[data-install-for-file] button')).find((b) => b.innerText === 'Not now').click()`); await sleep(500); }
        console.log(state, theme, await text('[data-vision-file]'));
        if (state === 'line') assert.match(await text('[data-vision-file]'), /needs one more file to see photos\. 931 MB download\. Download$/);
        if (state === 'downloading') assert.match(await text('[data-vision-file]'), /41%.* Cancel$/);
      }
      for (let i = 0; i < 3; i++) { win.webContents.invalidate(); await sleep(300); await win.capturePage(undefined, { stayHidden: true }); }
      fs.writeFileSync(path.join(out, `${before ? 'before' : 'after'}-vision-${state}-${theme}.png`), (await win.capturePage(undefined, { stayHidden: true })).toPNG());
      win.destroy();
    }
  } catch (e) { failed = e; console.error(e); }
  app.exit(failed ? 1 : 0);
});
app.on('window-all-closed', () => {});
