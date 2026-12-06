const { app, BrowserWindow, screen, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
assert(out, 'Launch with model-details-integration.cjs');
const profile = fs.mkdtempSync(path.join(out, 'profile-'));
app.setPath('userData', profile);
app.setPath('sessionData', profile);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
app.whenReady().then(async () => {
  const x = Math.min(...screen.getAllDisplays().map(d => d.bounds.x)) - 4000;
  const y = Math.min(...screen.getAllDisplays().map(d => d.bounds.y)) - 3000;
  session.defaultSession.webRequest.onBeforeRequest((r, done) => done({ cancel: !/^(file:|data:|blob:)/.test(r.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ x, y, width: 1280, height: 1100, useContentSize: true, title: 'Isolated Model Details verification', show: false, focusable: false, skipTaskbar: true, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const run = source => win.webContents.executeJavaScript(source);
  const verify = async (name, source) => { assert(await run(source), name); console.log(name); };
  // A hidden window can hand back the frame before the last change, so the
  // slider journey reads stale. NEKKO_EVIDENCE_SHOW_INACTIVE=1 maps it off every
  // monitor, unfocused (visual-evidence runbook), and captures that; never on
  // macOS, which moves an off-screen window back onto a display. Viz can refuse
  // the first grab of a freshly mapped window, so it backs off and retries.
  const grab = async (tries = 4) => { for (let i = 1; ; i++) { await wait(300 * i); try { return await (process.env.NEKKO_EVIDENCE_SHOW_INACTIVE ? win.capturePage() : win.capturePage(undefined, { stayHidden: true, stayAwake: false })); } catch (e) { console.log('capture retry', i, String(e)); if (i >= tries) throw e; } } };
  const capture = async name => { const img = await grab(); assert(!img.isEmpty()); fs.writeFileSync(path.join(out, `${name}.png`), img.toPNG()); };
  const ctx = `document.querySelector('[data-context-control]')`;
  const slider = `${ctx}.querySelector('input')`;
  const allocation = `document.querySelector('[data-allocation-bar]')`;
  try {
    assert(!win.isVisible() && !win.isFocused());
    if (process.env.NEKKO_EVIDENCE_SHOW_INACTIVE) {
      assert(process.platform !== 'darwin', 'macOS moves an off-screen window onto a display; capture hidden there');
      win.showInactive();
      const b = win.getBounds();
      assert(!win.isFocused() && screen.getAllDisplays().every(d => b.x + b.width <= d.bounds.x || b.y + b.height <= d.bounds.y), 'the mapped window must stay off every monitor');
    }
    await win.loadFile(path.join(out, 'index.html'));
    await wait(250);
    await run(`document.querySelector('[data-model-family]').click()`);
    await wait(270);
    await wait(700);
    await capture('models-details-first-open');
    const toggle = `document.querySelector('[data-model-row-toggle]')`;
    // The model page opens on its file's settings; the base branch still needs the click.
    if (out.endsWith('after')) await verify('the VRAM bar sits above the files on this machine', `(() => { const g = document.querySelector('[data-model-gpu-facts]'); const l = document.querySelector('[data-library-row]'); return !!g && !!l && !!(g.compareDocumentPosition(l) & Node.DOCUMENT_POSITION_FOLLOWING); })()`);
    if (out.endsWith('after')) await verify('the model file opens with its settings showing', `${toggle}.getAttribute('aria-expanded') === 'true'`);
    await run(`if (${toggle}.getAttribute('aria-expanded') !== 'true') ${toggle}.click()`);
    await wait(640);
    await verify('installed model details and context estimate visible', `${ctx}.innerText.includes('256k') && ${allocation}.innerText.includes('Unified memory') && !!document.querySelector('[data-other-builds]')`);
    await capture('models-details-dark');
    await run(`detailFixture.theme('light')`);
    await wait(170);
    await capture('models-details-light');
    if (out.endsWith('after')) {
      const reset = `${ctx}.querySelector('[data-context-reset]')`;
      const marker = `${ctx}.querySelector('[data-context-recommendation]')`;
      const key = k => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode: k }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: k }); };
      await verify('the model opens in place with its other builds folded, and a selected recommendation', `!!document.querySelector('[data-model-family-open]') && !document.querySelector('[data-other-builds]').open && ${marker} && ${reset}.disabled`);
      await run(`${slider}.focus()`); key('Left'); await wait(400);
      // The slider steps by 10k; the 260k stop beside a 256k recommendation gives way to it.
      await verify('keyboard edit leaves marker and enables context reset', `${slider}.getAttribute('aria-valuetext').includes('250k') && ${marker}.textContent.includes('Recommended') && !${reset}.disabled`);
      await verify('an enabled reset shows the pointer', `getComputedStyle(${reset}).cursor === 'pointer'`);
      await capture('models-details-stepped');
      key('Right'); key('Right'); await wait(400);
      await verify('two steps right pass the recommendation to the next 10k', `${slider}.getAttribute('aria-valuetext').includes('270k')`);
      await run(`${reset}.click()`); await wait(400);
      await verify('reset restores context only', `${slider}.getAttribute('aria-valuetext').includes('256k') && ${reset}.disabled`);
      await run(`detailFixture.theme('dark'); document.querySelector('[data-fold=more]').click()`);
      await wait(320);
      const sessions = `document.querySelector('#engine-sessions')`;
      await run(`${sessions}.focus()`); key('Right'); await wait(450);
      await verify('parallel cache label and total update at the same per-session context', `${allocation}.innerText.includes('2 sessions × 256k') && ${ctx}.innerText.includes('512k total')`);
      await run(`${slider}.focus()`); key('Left'); await wait(360);
      await capture('models-details-parallel');
      await run(`${reset}.click()`); await wait(400);
      await verify('context reset preserves the selected parallel count', `${allocation}.innerText.includes('2 sessions × 256k') && ${ctx}.innerText.includes('512k total')`);
    }
  } catch (e) { console.error(e); app.exit(1); return; }
  app.exit(0);
});
