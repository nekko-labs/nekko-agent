// The file chips for a text-only local model and for Claude Code, in both themes. Hidden window only.
// NEKKO_FIXTURE=attachment-chips-fixture.tsx NEKKO_SANDBOX=attachment-chips-sandbox.cjs node apps/desktop/scripts/chat-search-integration.cjs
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
    for (const engine of ['local', 'claude']) for (const theme of ['dark', 'light']) {
      const win = new BrowserWindow({ width: 1180, height: 480, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -5000, y: -5000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
      const run = (s) => win.webContents.executeJavaScript(s, true);
      // A hidden window never finishes a theme change's colour transitions, so each theme is a fresh page.
      const page = path.join(out, `index-${theme}.html`);
      fs.writeFileSync(page, fs.readFileSync(path.join(out, 'index.html'), 'utf8').replace('data-theme="dark"', `data-theme="${theme}"`));
      await win.loadFile(page, { hash: engine });
      for (let i = 0; i < 60 && await run('document.querySelectorAll("[data-composer-file]").length') < 5; i++) await sleep(200);
      await sleep(900);
      const chips = await run('Array.from(document.querySelectorAll("[data-composer-file]")).map((e) => e.innerText.replace(/\\s+/g, " ").trim())');
      console.log(engine, theme, JSON.stringify(chips));
      if (!before) assert.deepEqual(chips, engine === 'local'
        ? ['見積書.pdf 2 pages', 'receipt-scan.pdf Scan, no text', 'notes.md', 'photo.jpg Not read', 'setup.exe Not read']
        : ['見積書.pdf 2 pages', 'receipt-scan.pdf 1 page', 'notes.md', 'photo.jpg', 'setup.exe Not read']);
      if (!before) assert.equal(await run('(() => { const row = document.querySelector("[data-composer-attachments]"); return row.scrollWidth <= row.clientWidth && Array.from(row.children).every((c) => c.getBoundingClientRect().right <= row.getBoundingClientRect().right); })()'), true, 'every chip is in view');
      win.webContents.invalidate();
      await sleep(200);
      fs.writeFileSync(path.join(out, `${before ? 'before' : 'after'}-chips-${engine}-${theme}.png`), (await win.capturePage(undefined, { stayHidden: true })).toPNG());
      win.destroy();
    }
  } catch (e) { failed = e; console.error(e); }
  app.exit(failed ? 1 : 0);
});
app.on('window-all-closed', () => {});
