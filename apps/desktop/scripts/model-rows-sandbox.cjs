// Real Chromium/Electron renderer, isolated from the user profile, engine and network.
const { app, BrowserWindow, session, screen } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
const baseline = process.env.NEKKO_TEST_LABEL === 'model-rows-before';
app.setPath('userData', fs.mkdtempSync(path.join(out, 'profile-')));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const js = (v) => JSON.stringify(v).replace(/[<>\/\u2028\u2029]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
app.whenReady().then(async () => {
  const report = { captures: [], checks: [], errors: [] };
  session.defaultSession.webRequest.onBeforeRequest((req, done) => done({ cancel: !/^(file:|data:|blob:)/.test(req.url) }));
  session.defaultSession.setPermissionRequestHandler((_c, _p, done) => done(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  const displays = screen.getAllDisplays().map(d => d.bounds);
  const x = Math.min(...displays.map(d => d.x));
  const y = Math.min(...displays.map(d => d.y));
  const win = new BrowserWindow({ width: 1280, height: 980, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: x - 3000, y: y - 1600, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('Fixture took focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const run = source => win.webContents.executeJavaScript(source);
  const wait = async (source) => { for (let i = 0; i < 80; i++) { if (await run(source)) return; await sleep(100); } throw Error(`Timed out: ${source}`); };
  const click = (label) => run(`[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')===${js(label)} || b.textContent.trim()===${js(label)}).click()`);
  const jump = section => run(`(() => { const workspace = document.querySelector('.models-workspace'); const target = document.querySelector(${js(section.startsWith('[') ? section : `[data-models-section=${section}]`)}); workspace.scrollTo({ top: workspace.scrollTop + target.getBoundingClientRect().top - workspace.getBoundingClientRect().top, behavior: 'instant' }); })()`);
  const familyOrder = `Array.from(document.querySelectorAll('[data-model-family]'), el => el.dataset.modelFamily).join(',')`;
  const variantOrder = `Array.from(document.querySelectorAll('[data-library-row]'), el => el.dataset.libraryRow).join(',')`;
  const sort = value => run(`(() => { const el = document.querySelector('[data-model-sort]'); el.value = '${value}'; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const toggle = id => `document.querySelector('[data-library-row="${id}"] [data-model-row-toggle]')`;
  const capture = async (name, width, height, theme, section = 'local') => {
    win.setContentSize(width, height);
    // A hidden window advances no transitions, so a theme change would freeze colours halfway: stills are taken without them.
    await run(`document.head.insertAdjacentHTML('beforeend', '<style id="still-capture">*,*::before,*::after{transition:none!important;animation:none!important}</style>')`);
    await run(`fixture.theme('${theme}')`);
    await sleep(450);
    await jump(section);
    await sleep(450);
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
  const check = async (name, source) => { await wait(source); report.checks.push(name); };
  try {
    const bounds = win.getBounds();
    report.background = { bounds, visible: win.isVisible(), focused: win.isFocused(), focusable: win.isFocusable() };
    assert(!report.background.visible && !report.background.focused && !report.background.focusable && bounds.x + bounds.width < x && bounds.y + bounds.height < y, 'Fixture must start hidden, non-focusable, and off display');
    await win.loadFile(path.join(out, 'index.html'));
    await wait("!!document.querySelector('[data-model-family=gemma4e4b]')");
    assert(await run("getComputedStyle(document.querySelector('.models-workspace')).overflowY === 'auto'"), 'Renderer stylesheet must be active');
    await run("document.querySelector('details[aria-label=\"System models\"], details[data-models-section=system]').open=true");
    await run("document.querySelector('[data-model-family=gemma4e4b]').click()");
    await wait("document.body.innerText.includes('Apple speech')");
    await wait("!!document.querySelector('[data-library-row=gemma]')");
    for (const [name, w, h, theme] of [['desktop-light', 1280, 1050, 'light'], ['desktop-dark', 1280, 1050, 'dark'], ['narrow-dark', 390, 1050, 'dark']]) await capture(name, w, h, theme);
    await capture('narrow-library', 390, 1050, 'dark', 'library');
    await capture('wide-library', 1280, 1050, 'light', 'library');
    if (!baseline) {
      await check('System models precedes the general library', "!!(document.querySelector('[data-models-section=system]').compareDocumentPosition(document.querySelector('[data-models-section=library]')) & Node.DOCUMENT_POSITION_FOLLOWING)");
      await check('No page overflow at narrow width', 'document.documentElement.scrollWidth===innerWidth && document.querySelector(".models-workspace").scrollWidth===document.querySelector(".models-workspace").clientWidth');
      await check('Installed facts use effective parameters, disk size, and type', `document.querySelector('[data-model-family=gemma4e4b] [data-model-facts]').innerText.replace(/\\s/g,' ')==='Vision · 4B effective parameters · 5.0 GB'`);
      await check('Installed model sort offers Recent, Name, and Size', `Array.from(document.querySelector('[data-model-sort]').options).map(o => o.text).join(',')==='Recent,Name,Size'`);
      await check('Installed families default to newest added variant first', `document.querySelector('[data-model-sort]').value==='recent' && ${familyOrder}==='gemma4e4b,qwen359b,flux2klein4b,bgesmall,qwen3827b'`);
      await check('Sort sits on the kind tabs line, beside the count', `(() => { const select=document.querySelector('[data-model-sort]'); const tabs=document.querySelector('[data-kind-filter=all]'); return Math.abs(select.getBoundingClientRect().top - tabs.getBoundingClientRect().top) < 12 && !!select.parentElement.querySelector('[data-models-count]'); })()`);
      await sort('name');
      await check('Name sorts installed families A to Z and preserves selection', `${familyOrder}==='bgesmall,flux2klein4b,gemma4e4b,qwen359b,qwen3827b' && document.querySelector('[data-model-family=gemma4e4b]').getAttribute('aria-expanded')==='true'`);
      await sort('size');
      await check('Size sorts by total installed family bytes, largest first', `${familyOrder}==='qwen359b,qwen3827b,gemma4e4b,flux2klein4b,bgesmall'`);
      await run(`document.querySelector('[data-model-family=qwen359b]').click()`);
      await check('Size sorts variants across folders', `${variantOrder}==='qwen-f16,qwen'`);
      await check('Measured partial and too-large variants have warning icons', `!!document.querySelector('[data-model-family=qwen359b] [data-model-fit=partial] svg') && !!document.querySelector('[data-library-row=qwen-f16] [data-model-fit=wont] svg')`);
      await sort('recent');
      await check('Recent sorts variants across folders, newest first', `${variantOrder}==='qwen,qwen-f16'`);
      await run(`document.querySelector('[data-model-family=gemma4e4b]').click()`);
      await check('Measured fits get a check; estimates do not', `!!document.querySelector('[data-model-family=gemma4e4b] [data-model-fit=full] svg') && !!document.querySelector('[data-library-row=gemma] [data-model-fit=full] svg') && !document.querySelector('[data-model-family=flux2klein4b] [data-model-fit]')`);
      await run(`document.querySelector('[data-model-family=gemma4e4b]').click()`);
      await check('Clicking the open installed row closes it', `!document.querySelector('[data-model-family-open]') && document.querySelector('[data-model-family=gemma4e4b]').getAttribute('aria-expanded')==='false'`);
      await run(`document.querySelector('[data-model-family=gemma4e4b]').click()`);
      await check('An installed model opens in place, directly under its own row, with no side pane', `(() => { const open = document.querySelector('[data-model-family-open=gemma4e4b]'); return !!open && open.previousElementSibling.contains(document.querySelector('[data-model-family=gemma4e4b]')) && ![...document.querySelectorAll('h3')].some(h => h.textContent === 'Model Details') && open.getBoundingClientRect().left - document.querySelector('[data-model-family=gemma4e4b]').getBoundingClientRect().left < 20; })()`);
      await run(`document.querySelector('[data-model-family=qwen359b]').click()`);
      await check('Only one model is open at a time', `document.querySelectorAll('[data-model-family-open]').length===1 && !!document.querySelector('[data-model-family-open=qwen359b]')`);
      await run(`document.querySelector('[data-model-family=gemma4e4b]').click()`);
      await check('Family and variant switches contain no nested actions', `!document.querySelector('[data-model-family] button, [data-model-row-toggle] button')`);
      await check('An opened model shows its variant settings without a second click', `${toggle('gemma')}.getAttribute('aria-expanded')==='true' && !!document.querySelector('[data-library-row=gemma] [data-engine-load-drawer]')`);
      await capture('wide-variant-expanded', 1280, 1050, 'dark', 'library');
      await run(`${toggle('gemma')}.click()`);
      await check('Clicking the variant row again closes settings, not the family', `${toggle('gemma')}.getAttribute('aria-expanded')==='false' && document.getElementById(${toggle('gemma')}.getAttribute('aria-controls')).inert && !!document.querySelector('[data-model-family-open=gemma4e4b]')`);
      await wait(`!document.querySelector('[data-engine-load-drawer]')`);
      await run(`${toggle('gemma')}.click()`);
      await run(`document.querySelector('[data-library-row=gemma] [role=switch][aria-label="Load when the engine starts"]').click()`);
      await check('Startup loading targets the variant inside its settings', `fixture.autoload().join(',')==='gemma' && ${toggle('gemma')}.getAttribute('aria-expanded')==='true'`);
      await run(`${toggle('gemma')}.click()`);
      await run(`Array.from(document.querySelectorAll('[data-library-row=gemma] button')).find(b=>b.textContent.trim()==='Load').click()`);
      await check('Load targets the variant, without opening settings', `fixture.loaded.join(',')==='nekko-engine::gemma' && ${toggle('gemma')}.getAttribute('aria-expanded')==='false'`);
      await click('Favorite Gemma-4-E4B');
      await check('Favorite uses the shared provider/model key without changing existing favorites', `fixture.saved().favoriteModels.join(',')==='cloud::other,nekko-engine::gemma'`);
      await click('Set Gemma-4-E4B as default');
      await check('Default saves the provider/model together and marks the row', `fixture.saved().defaultProviderId==='nekko-engine' && fixture.saved().defaultModelId==='gemma' && document.querySelector('[data-model-family=gemma4e4b]').innerText.includes('Default')`);
      await check('Favorite and default leave the open family and variant disclosure unchanged', `document.querySelector('[data-model-family=gemma4e4b]').getAttribute('aria-expanded')==='true' && ${toggle('gemma')}.getAttribute('aria-expanded')==='false'`);
      await capture('narrow-actions', 390, 900, 'dark', 'library');
      // The engine in use leads the library, and a measured model opens to its ways to run on it.
      await check('The engine line names the engine in use, offers the installed ones, and points at the faster one', `(() => { const line = document.querySelector('[data-engine-line]'); const picker = line.querySelector('[data-engine-line-picker]'); return picker.value==='llama' && Array.from(picker.options, o => o.text).join(',')==='llama.cpp b12532,MLX' && line.innerText.includes('Most stable') && line.querySelector('[data-engine-line-faster]').textContent==='flyx is faster here'; })()`);
      const qwen38 = `document.querySelector('[data-model-family^=qwen38]')`;
      await run(`${qwen38}.click()`);
      await check('A measured model opens to its ways to run on the engine in use, fastest first', `(() => { const open = document.querySelector('[data-model-family-open^=qwen38] [data-run-options]'); if (!open) return false; const lead = Array.from(open.querySelectorAll(':scope > div > [data-run-option]'), r => r.dataset.runOption); return open.querySelector('h2').textContent==='Ways to run on llama.cpp' && lead.join(',')==='qwen3.8-27b/llama/dflash2,qwen3.8-27b/llama/mtp,qwen3.8-27b/llama/none'; })()`);
      await check('A faster way on another engine is named once, and the others fold away', `(() => { const open = document.querySelector('[data-model-family-open^=qwen38]'); return open.querySelector('[data-run-options-faster]').textContent==='On flyx this model runs at 397 tok/s with DSpine.' && !open.querySelector('[data-run-options-other-engines]').open && open.querySelectorAll('[data-run-options]').length===1; })()`);
      for (const [name, w, h, theme] of [['open-ways-light', 1280, 1100, 'light'], ['open-ways-dark', 1280, 1100, 'dark'], ['open-ways-narrow', 390, 1100, 'dark']]) {
        await capture(name, w, h, theme, '[data-models-library-list]');
      }
      await check('No page overflow at narrow width with a model open', 'document.documentElement.scrollWidth===innerWidth && document.querySelector(".models-workspace").scrollWidth===document.querySelector(".models-workspace").clientWidth');
      await run(`(() => { const el = document.querySelector('[data-engine-line-picker]'); el.value = 'mlx'; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await check('Picking an engine on the line puts it in use', `fixture.engineSaves.at(-1)?.chatEngine==='mlx'`);
      await run(`${qwen38}.click()`);
      if (process.env.NEKKO_MODELS_RECORD) {
        const { GifFrame, GifUtil } = require('gifwrap');
        const { PNG } = require('pngjs');
        const frames = [];
        const framesFor = async (count) => {
          for (let i = 0; i < count; i++) {
            const image = (await win.capturePage(undefined, { stayHidden: true })).resize({ width: 390 });
            const frame = new GifFrame(PNG.sync.read(image.toPNG()), { delayCentisecs: 9 });
            GifUtil.quantizeDekker(frame, 96);
            frames.push(frame);
            await sleep(65);
          }
        };
        await framesFor(5); await run(`${toggle('gemma')}.click()`); await framesFor(10);
        await run(`${toggle('gemma')}.click()`); await framesFor(10);
        const file = path.join(out, 'model-row-disclosure.gif');
        await GifUtil.write(file, frames);
        report.recording = file;
      }
      // A model Nekko downloaded: no dialog; it leaves the list at once and a toast offers Undo (#2406).
      const undoToast = `[...document.querySelectorAll('[data-toast-action]')].find((b) => b.textContent === 'Undo' && b.closest('[data-toast]').innerText.includes('Deleted Gemma-4-E4B'))`;
      await click('Delete Gemma-4-E4B');
      await check('Delete of a downloaded model asks nothing and hides its row', `!document.querySelector('[role=dialog]') && !document.querySelector('[data-model-family=gemma4e4b]') && fixture.deleted.length===0`);
      await check('A toast offers Undo', `!!(${undoToast})`);
      await sleep(250);
      fs.writeFileSync(path.join(out, 'models-delete-undo-toast.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG());
      await run(`(${undoToast}).click()`);
      await sleep(250);
      await check('Undo brings the row back and deletes nothing', `!!document.querySelector('[data-model-family=gemma4e4b]') && fixture.deleted.length===0`);
      await click('Delete Gemma-4-E4B');
      await sleep(5600);
      await check('Without Undo, it is deleted once the toast leaves, only that model, and the library refreshes', `fixture.deleted.join(',')==='gemma' && fixture.confirmations.at(-1)===undefined && !document.querySelector('[data-model-family=gemma4e4b]')`);
      await check('Deletion resets only the removed model’s favorite and default', `fixture.saved().favoriteModels.join(',')==='cloud::other' && fixture.saved().defaultModelId!=='gemma'`);
      await check('Non-chat models cannot be chat defaults', `!document.querySelector('[aria-label="Set BGE-Small as default"]')`);
      await run('fixture.skipDeletePrompt()');
      await click('Delete BGE-Small');
      await check('External warnings cannot be skipped and name the source and file', `(() => { const d = document.querySelector('[role=dialog]'); return d && d.innerText.includes('LM Studio') && d.innerText.includes('/fixture/bge') && !d.querySelector('input[type=checkbox]') && fixture.deleted.length===1 })()`);
      await sleep(180);
      fs.writeFileSync(path.join(out, 'models-external-delete-warning.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG());
      await click('Cancel');
      await check('Cancel does not call delete for an external file', `fixture.deleted.length===1 && !document.querySelector('[role=dialog]')`);
      await click('Delete BGE-Small');
      await click('Delete');
      await check('External deletion confirms the exact file and refreshes', `fixture.deleted.join(',')==='gemma,bge' && fixture.confirmations.at(-1)==='/fixture/bge' && !document.querySelector('[aria-label="Delete BGE-Small"]')`);
      await run(`document.querySelector('[data-model-family="qwen359b"]').click()`);
      await check('Multi-variant families offer exact-file actions on the variant rows', `!!document.querySelector('[data-library-row=qwen-f16] [aria-label="Delete Qwen3.5-9B-F16"]') && !document.querySelector('[aria-label="Delete Qwen3.5-9B"]')`);
      await run(`document.querySelector('[data-model-family=flux2klein4b]').click()`);
      await run(`${toggle('flux')}.click()`);
      await check('Image variants open Image settings, not a chat loading drawer', `${toggle('flux')}.getAttribute('aria-expanded')==='true' && document.querySelector('[data-library-row=flux]').innerText.includes('Open Photo') && !document.querySelector('[data-engine-load-drawer]')`);
      await run('fixture.mount(true)');
      await wait("!!document.querySelector('details[data-models-section=system]')");
      await run("document.querySelector('details[data-models-section=system]').open=true");
      await check('System models stays reachable without any local download', `!!document.querySelector('[data-models-section=system]') && document.body.innerText.includes('Apple speech') && !document.querySelector('[data-models-section=library]')`);
    }
  } catch (e) { report.errors.push(String(e.stack || e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  win.destroy(); app.exit(report.errors.length ? 1 : 0);
});
