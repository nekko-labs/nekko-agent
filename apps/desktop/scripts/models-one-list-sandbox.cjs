// Real Chromium/Electron renderer, hidden, non-focusable, off-screen, isolated
// from the user profile, the engine and the network.
// Usage: node apps/desktop/scripts/models-one-list-integration.cjs [baseline-checkout]
const { app, BrowserWindow, session, screen } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
const baseline = process.env.NEKKO_TEST_LABEL === 'models-one-list-before';
app.setPath('userData', fs.mkdtempSync(path.join(out, 'profile-')));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const js = v => JSON.stringify(v).replace(/[<>\/\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
app.whenReady().then(async () => {
  const report = { captures: [], checks: [], errors: [] };
  session.defaultSession.webRequest.onBeforeRequest((req, done) => done({ cancel: !/^(file:|data:|blob:)/.test(req.url) }));
  session.defaultSession.setPermissionRequestHandler((_c, _p, done) => done(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  const displays = screen.getAllDisplays().map(d => d.bounds);
  const x = Math.min(...displays.map(d => d.x));
  const y = Math.min(...displays.map(d => d.y));
  const win = new BrowserWindow({ width: 1280, height: 1000, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: x - 3000, y: y - 1600, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('Fixture took focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const run = source => win.webContents.executeJavaScript(source);
  const wait = async source => { for (let i = 0; i < 80; i++) { if (await run(source)) return; await sleep(100); } throw Error(`Timed out: ${source}`); };
  const check = async (name, source) => { await wait(source); report.checks.push(name); };
  const clickText = text => run(`[...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith(${js(text)}))?.click()`);
  const type = (selector, value) => run(`(() => { const el = document.querySelector(${js(selector)}); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, ${js(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const jump = () => run(`(() => { const w = document.querySelector('.models-workspace'); const t = document.querySelector('[data-models-section=library]'); w.scrollTo({ top: w.scrollTop + t.getBoundingClientRect().top - w.getBoundingClientRect().top - 12, behavior: 'instant' }); })()`);
  const capture = async (name, width, height, theme) => {
    win.setContentSize(width, height);
    await run(`document.head.insertAdjacentHTML('beforeend', '<style id="still-capture">*,*::before,*::after{transition:none!important;animation:none!important}</style>')`);
    await run(`fixture.theme('${theme}')`);
    await sleep(450);
    await jump();
    await sleep(400);
    // A hidden window hands back the frame before last: paint, take one to flush it, paint, then keep the next.
    win.webContents.invalidate();
    await sleep(150);
    await win.capturePage(undefined, { stayHidden: true });
    win.webContents.invalidate();
    await sleep(300);
    const img = await win.capturePage(undefined, { stayHidden: true });
    await run(`document.getElementById('still-capture')?.remove()`);
    assert(!img.isEmpty(), 'Empty capture');
    const file = path.join(out, `${name}.png`);
    fs.writeFileSync(file, img.toPNG());
    report.captures.push({ file, size: img.getSize() });
  };
  try {
    const bounds = win.getBounds();
    assert(!win.isVisible() && !win.isFocused() && !win.isFocusable() && bounds.x + bounds.width < x && bounds.y + bounds.height < y, 'Fixture must start hidden, non-focusable, and off display');
    await win.loadFile(path.join(out, 'index.html'));
    await wait("!!document.querySelector('[data-models-section=library] [data-model-family]')");
    await sleep(600);
    await capture('list-dark', 1280, 1000, 'dark');
    await capture('list-light', 1280, 1000, 'light');
    if (baseline) {
      await clickText('Downloads');
      await sleep(400);
      await capture('downloads-tab-dark', 1280, 1000, 'dark');
      await clickText('Folders');
      await sleep(600);
      await capture('folders-tab-dark', 1280, 1000, 'dark');
      await run(`document.querySelector('[data-models-mode-option="find"]').click()`);
      await sleep(400);
      await type('input[aria-label="Search models"]', 'qwen 4');
      await sleep(900);
      await capture('find-search-dark', 1280, 1000, 'dark');
    } else {
      await check('One search box, with the new placeholder', `document.querySelectorAll('input[aria-label="Search models"]').length === 1 && document.querySelector('input[aria-label="Search models"]').placeholder === 'Search for new models or installed ones'`);
      await check('No switch, no Downloads or Folders tab', `!document.querySelector('[data-models-mode]') && ![...document.querySelectorAll('[role=tab]')].some(t => /^(Downloads|Folders)/.test(t.textContent.trim()))`);
      await check('The download leads the list, in its downloading state', `(() => { const d = document.querySelector('[data-download-state=downloading]'); const m = document.querySelector('[data-model-family-row=installed]'); return !!d && !!m && !!(d.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING) && /Downloading [0-9]+%/.test(d.textContent); })()`);
      await check('Model folders sits before the list, folded', `(() => { const f = document.querySelector('[data-model-folders]'); const l = document.querySelector('[data-models-list]'); return !!(f.compareDocumentPosition(l) & Node.DOCUMENT_POSITION_FOLLOWING) && f.querySelector('button').getAttribute('aria-expanded') === 'false'; })()`);
      await type('input[aria-label="Search models"]', 'qwen 4');
      await check('A search lists the matches on disk first, then Hugging Face', `(() => { const rows = [...document.querySelectorAll('[data-model-family-row]')].map(r => r.dataset.modelFamilyRow); return rows.length > 2 && rows.indexOf('new') > rows.lastIndexOf('installed') && rows.includes('installed'); })()`);
      await check('The new release is in the results', `document.body.innerText.includes('Qwen4-35B-A3B')`);
      await sleep(300);
      await capture('search-dark', 1280, 1000, 'dark');
      await capture('search-light', 1280, 1000, 'light');
      await capture('search-narrow-dark', 390, 1000, 'dark');
      await check('No page overflow at 390 px', 'document.querySelector(".models-workspace").scrollWidth === document.querySelector(".models-workspace").clientWidth');
      if (await run(`!!document.querySelector('[data-catalog-sort]')`)) {
        const sort = value => run(`(() => { const el = document.querySelector('[data-catalog-sort]'); el.value = ${js(value)}; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
        const first = text => `document.querySelector('[data-model-family-row=new]')?.textContent.includes(${js(text)})`;
        await check('Best match is the default order', `document.querySelector('[data-catalog-sort]').value === 'best'`);
        await sort('newest');
        await check('Newest leads with the release added today', first('added today'));
        await capture('sort-newest-dark', 1280, 1000, 'dark');
        await sort('downloads');
        await check('Most downloads leads with the most downloaded', first('1.7M downloads'));
        await capture('sort-downloads-dark', 1280, 1000, 'dark');
        await capture('sort-downloads-narrow-dark', 390, 1000, 'dark');
        await check('No page overflow with a sort at 390 px', 'document.querySelector(".models-workspace").scrollWidth === document.querySelector(".models-workspace").clientWidth');
        await type('input[aria-label="Search models"]', 'nothing here');
        await check('A sort that finds nothing can still be changed', `!document.querySelector('[data-model-family-row=new]') && !!document.querySelector('[data-catalog-sort]')`);
        await type('input[aria-label="Search models"]', 'qwen 4');
        await sort('best');
        await check('Best match comes back without the figure', `!!document.querySelector('[data-model-family-row=new]') && !/added today|M downloads/.test(document.querySelector('[data-models-list]').innerText)`);
      }
      if (await run(`!!document.querySelector('[aria-label="Model source"]')`)) {
        const choose = value => run(`(() => { const el = document.querySelector('[aria-label="Model source"]'); el.value = ${js(value)}; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
        for (const [id, url] of Object.entries({ docker: 'https://hub.docker.com/u/ai', modelscope: 'https://modelscope.cn/models', kaggle: 'https://www.kaggle.com/models' })) {
          await choose(id);
          await check(`${id} keeps local results and links to its own catalog`, `!!document.querySelector('a[href="${url}"]') && !!document.querySelector('[data-model-family-row=installed]') && !document.querySelector('[data-model-family-row=new]')`);
        }
        await choose('docker');
        await capture('source-narrow-dark', 390, 1000, 'dark');
        await check('No page overflow with alternate source at 390 px', 'document.querySelector(".models-workspace").scrollWidth === document.querySelector(".models-workspace").clientWidth');
        await capture('source-dark', 1280, 1000, 'dark');
        await choose('huggingface');
        await check('Switching back restores Hugging Face results', `!!document.querySelector('[data-model-family-row=new]')`);
      }
      await run(`document.querySelector('[data-model-family-row=new] [data-model-family]').click()`);
      await check('A new model opens in place to its builds', `!!document.querySelector('[data-model-family-open] [data-new-model-builds]')`);
      await sleep(600);
      win.setContentSize(1280, 1000);
      await capture('new-model-open-dark', 1280, 1000, 'dark');
      await type('input[aria-label="Search models"]', '');
      await run(`document.querySelector('[data-model-folders] > button').click()`);
      await check('Folders open to their rows', `document.querySelectorAll('[data-model-folder]').length === 3`);
      await run(`document.querySelector('[data-model-folder=lmstudio] button[aria-expanded]').click()`);
      await check('A folder opens to the models found in it', `document.querySelectorAll('[data-model-folder=lmstudio] [data-folder-model]').length === 2`);
      await capture('folders-dark', 1280, 1000, 'dark');
      await capture('folders-light', 1280, 1000, 'light');
      await capture('folders-narrow-dark', 390, 1000, 'dark');
    }
    // Focus noise from the off-screen window aside, nothing may log an error.
    report.errors = report.errors.filter(e => !/Download the React DevTools/.test(e));
  } catch (e) {
    report.errors.push(String(e && e.stack || e));
    process.exitCode = 1;
  }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ captures: report.captures.length, checks: report.checks, errors: report.errors }, null, 2));
  app.exit(process.exitCode || 0);
});
