// The Models page on a connected computer, and the model picker of a chat running
// there: captures, then the real clicks. Hidden isolated Electron window that never takes focus.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Run through computer-models-integration.cjs');
const before = process.env.NEKKO_TEST_LABEL.includes('before');
const profile = path.join(out, 'profile');
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.whenReady().then(async () => {
  isolate(session);
  const win = new BrowserWindow({ width: 1280, height: 1000, useContentSize: true, show: false, paintWhenInitiallyHidden: true, focusable: false, skipTaskbar: true, x: -12000, y: -12000, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  const report = { checks: [], errors: [] };
  win.on('focus', () => report.errors.push('Unexpected window focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message); });
  const run = (code) => win.webContents.executeJavaScript(code, true);
  const check = async (name, code) => { let ok = false; for (let i = 0; i < 40 && !ok; i++) { ok = await run(code); if (!ok) await sleep(100); } report.checks.push({ name, passed: !!ok }); if (!ok) throw Error(name); };
  const shot = async (name, theme = 'dark') => {
    await run(`fixture.theme('${theme}')`);
    await run("(() => { const c = document.querySelector('[data-models-section=cloud]'); if (c) { c.style.display = 'none'; document.querySelector('.models-workspace').scrollTop = 0; } })()");
    await sleep(500);
    await win.capturePage(undefined, { stayHidden: true }).catch(() => null);
    await sleep(300);
    fs.writeFileSync(path.join(out, name + '.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG());
  };
  const click = (sel) => run(`document.querySelector(${JSON.stringify(sel)}).click()`);
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await sleep(1500);
    if (!before) await check('its models are listed', "!!document.querySelector('[data-computer-model=qwen3-30b]')");
    await shot('page-dark');
    await shot('page-light', 'light');
    if (!before) {
      await click('[aria-label="Delete Qwen3-30B-A3B-Q4_K_M"]');
      await check('deleting names the computer', "document.querySelector('#delete-confirm-message')?.textContent.includes('from Mac Studio')");
      await shot('page-delete');
      await run("[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent === 'Cancel').click()");
      await run("(() => { const i = document.querySelector('[data-computer-models] input[aria-label=\"Search Hugging Face\"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'qwen3 8b'); i.dispatchEvent(new Event('input', { bubbles: true })); })()");
      await check('the search answers', "!!document.querySelector('[data-computer-catalog]')");
      await click('[data-computer-catalog]');
      await check('a result opens to its builds', "!!document.querySelector('[aria-label=\"Download Qwen3 8B Q4_K_M\"]')");
      await shot('page-search');
      await click('[aria-label="Download Qwen3 8B Q4_K_M"]');
      await check('the download starts there and shows', "fixture.calls.some((c) => c[0] === 'studio' && c[1] === 'engine:downloadModel') && document.querySelectorAll('[data-download-group]').length === 2");
      win.setContentSize(390, 1000);
      await check('no sideways scroll on a narrow window', 'document.documentElement.scrollWidth <= innerWidth');
      await shot('page-narrow');
      win.setContentSize(1280, 1000);
      await run("fixture.mount('page', 'office')");
      await check('a computer of another account manages nothing', "!!document.querySelector('[data-computer-models-denied]')");
      await shot('page-other-account');
    }
    win.setContentSize(760, 640);
    await run("fixture.mount('picker')");
    await check('the picker lists its models', "document.querySelectorAll('[data-model-row]').length >= 3");
    await run("(() => { const r = [...document.querySelectorAll('[data-model-row]')].find((x) => x.textContent.includes('Codestral')); const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 120, clientY: b.top + 10 })); })()");
    await shot('picker-menu');
    if (!before) {
      await check('the menu deletes there and opens its models', "['Delete from Mac Studio…', 'Manage models on Mac Studio'].every((t) => [...document.querySelectorAll('[role=menuitem]')].some((b) => b.textContent === t))");
      await run("document.querySelector('[role=menuitem]').click()");
      await check('Set as default is saved there, not here', "fixture.theirs().defaultModelId === 'codestral' && !fixture.saved().defaultModelId");
      await click('[aria-label^="Star Codestral"]');
      await check('a star is saved there, not here', "fixture.theirs().favoriteModels.includes('nekko-engine::codestral') && !fixture.saved().favoriteModels.length");
    }
  } catch (e) {
    report.errors.push(String(e && e.stack || e));
  } finally {
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    win.destroy();
    app.exit(report.errors.length ? 1 : 0);
  }
});
