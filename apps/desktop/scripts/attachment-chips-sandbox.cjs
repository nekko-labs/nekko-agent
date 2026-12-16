// The file chips for a text-only local model and for Claude Code, in both themes. Hidden window only.
// NEKKO_FIXTURE=attachment-chips-fixture.tsx NEKKO_SANDBOX=attachment-chips-sandbox.cjs node apps/desktop/scripts/chat-search-integration.cjs
const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
const before = !!process.env.NEKKO_TEST_REVISION;
app.setPath('userData', path.join(out, 'profile'));
const OFFER = 'Nekko can read the text in scans and photos on this computer. 1 GB download. Install';
const ASKS = "Install a model to read these files? receipt-scan.pdf and photo.jpg are pictures your chat model can't read. OvisOCR3 reads the text on this computer. 1 GB download. Always install also covers what later files need. Change it in Models, under System models. Not now Always install Install";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  let failed = null;
  try {
    for (const engine of before ? ['local', 'claude', 'system'] : ['ask', 'always', 'local', 'installing', 'installed', 'claude', 'system']) for (const theme of ['dark', 'light']) {
      const win = new BrowserWindow({ width: 1180, height: 480, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -5000, y: -5000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
      const run = (s) => win.webContents.executeJavaScript(s, true);
      // A hidden window never finishes a theme change's colour transitions, so each theme is a fresh page.
      const page = path.join(out, `index-${theme}.html`);
      fs.writeFileSync(page, fs.readFileSync(path.join(out, 'index.html'), 'utf8').replace('data-theme="dark"', `data-theme="${theme}"`));
      await win.loadFile(page, { hash: engine });
      if (engine === 'system') {
        for (let i = 0; i < 60 && !await run('!!document.querySelector("[data-models-section=system]")'); i++) await sleep(200);
        await run('document.querySelector("[data-models-section=system]").open = true');
        await sleep(900);
        if (!before) {
          const row = () => run('document.querySelector("[data-ocr-row]").innerText.replace(/\\s+/g, " ").trim()');
          const press = async (name) => { await run(`Array.from(document.querySelectorAll('[data-ocr-row] button')).find((b) => b.innerText === '${name}').click()`); await sleep(400); };
          assert.match(await row(), /OvisOCR3 .*1 GB Install$/);
          await press('Install');
          assert.match(await row(), /Downloading… 0% Cancel download$/);
          await press('Cancel download');
          assert.match(await row(), /Install$/);
          assert.deepEqual(await run('chipsFixture.calls'), ['install', 'cancel']);
          const choice = () => run('document.querySelector("[data-install-for-files]").innerText.replace(/\\s+/g, " ").trim()');
          assert.match(await choice(), /Asks first/);
          await run('document.querySelector("[data-install-for-files] [role=switch]").click()');
          await sleep(400);
          assert.match(await choice(), /without asking/);
          assert.equal(await run('chipsFixture.settings.installForFiles'), true);
        }
        for (let i = 0; i < 5; i++) { win.webContents.invalidate(); await sleep(300); await win.capturePage(undefined, { stayHidden: true }); }
        fs.writeFileSync(path.join(out, `${before ? 'before' : 'after'}-system-${theme}.png`), (await win.capturePage(undefined, { stayHidden: true })).toPNG());
        win.destroy();
        continue;
      }
      const drops = engine === 'ask' || engine === 'always';
      if (drops) {
        for (let i = 0; i < 60 && !await run('!!window.chipsFixture && !!document.querySelector("[contenteditable], textarea")'); i++) await sleep(200);
        await sleep(600);
        await run('chipsFixture.drop()');
        // The chips fade in, slowly in a hidden window.
        for (let i = 0; i < 6; i++) { await sleep(300); win.webContents.invalidate(); await win.capturePage(undefined, { stayHidden: true }); }
      }
      for (let i = 0; i < 60 && await run('document.querySelectorAll("[data-composer-file]").length') < 5; i++) await sleep(200);
      await sleep(900);
      const chips = await run('Array.from(document.querySelectorAll("[data-composer-file]")).map((e) => e.innerText.replace(/\\s+/g, " ").trim())');
      console.log(engine, theme, JSON.stringify(chips));
      const offer = await run('document.querySelector("[data-ocr-offer]")?.innerText.replace(/\\s+/g, " ").trim() ?? null');
      if (!before) assert.equal(offer, { always: 'Downloading… 0% Cancel', local: OFFER, installing: 'Downloading… 42% Cancel' }[engine] ?? null);
      const asks = await run('document.querySelector("[data-install-for-file]")?.innerText.replace(/\\s+/g, " ").trim() ?? null');
      if (!before) assert.equal(asks, engine === 'ask' ? ASKS : null);
      if (engine === 'always') assert.deepEqual(await run('chipsFixture.calls'), ['install auto']);
      if (!before) assert.deepEqual(chips, engine === 'installed'
        ? ['見積書.pdf 2 pages', 'receipt-scan.pdf 1 page', 'notes.md', 'photo.jpg Text only', 'setup.exe Not read']
        : engine !== 'claude'
        ? ['見積書.pdf 2 pages', 'receipt-scan.pdf Scan, no text', 'notes.md', 'photo.jpg Not read', 'setup.exe Not read']
        : ['見積書.pdf 2 pages', 'receipt-scan.pdf 1 page', 'notes.md', 'photo.jpg', 'setup.exe Not read']);
      if (!before) assert.equal(await run('(() => { const row = document.querySelector("[data-composer-attachments]"); return row.scrollWidth <= row.clientWidth && Array.from(row.children).every((c) => c.getBoundingClientRect().right <= row.getBoundingClientRect().right); })()'), true, 'every chip is in view');
      // A hidden window can hand back the frame before the last change: ask for a second one.
      win.webContents.invalidate();
      await sleep(300);
      await win.capturePage(undefined, { stayHidden: true });
      win.webContents.invalidate();
      await sleep(300);
      assert.deepEqual(await run('Array.from(document.querySelectorAll("[data-composer-file]")).map((e) => e.innerText.replace(/\\s+/g, " ").trim())'), chips, 'the chips hold still');
      fs.writeFileSync(path.join(out, `${before ? 'before' : 'after'}-chips-${engine}-${theme}.png`), (await win.capturePage(undefined, { stayHidden: true })).toPNG());
      win.destroy();
    }
  } catch (e) { failed = e; console.error(e); }
  app.exit(failed ? 1 : 0);
});
app.on('window-all-closed', () => {});
