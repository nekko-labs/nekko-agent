// Matched composer captures using a synthetic working chat, with no host or OS input.
const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const gif = require('./evidence-gif.cjs');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Use layout-evidence-integration.cjs');
const before = process.env.NEKKO_TEST_LABEL === 'happy-before';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
app.setPath('userData', path.join(out, 'profile'));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ width: 1200, height: 720, useContentSize: true, show: false, focusable: false, x: -5000, y: -5000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const errors = [];
  win.webContents.on('console-message', e => { if (e.level === 'error') errors.push(e.message); });
  const run = code => win.webContents.executeJavaScript(code, true);
  const ready = async code => { for (let i = 0; i < 60; i++) { const v = await run(code); if (v) return v; await sleep(100); } throw Error(`Timed out: ${code}`); };
  const state = `(() => {const c = document.querySelector('.chat-mascot'); const e = document.querySelector('.composer-editor-wrap [contenteditable]'); if (!c || !e) return null; const r = c.getBoundingClientRect(); return { x: Math.round(r.x+40), y: Math.round(r.y+27), width: innerWidth, padding: getComputedStyle(e).paddingTop, smile: !!c.querySelector('[data-nekko-face="smile"]'), working: c.dataset.chatMascot, hit: document.elementFromPoint(r.x+40,r.y+27)?.closest('.chat-mascot') === c, draft: e.textContent };})()`;
  const shot = async crop => (await win.capturePage(crop, { stayHidden: true })).toPNG();
  const report = [];
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await ready('!!window.layoutFixture');
    await run("layoutFixture.showFolderComposer(false, true, 'full', 'Check the project layout.').then(() => { const s = layoutFixture.store.getState(); layoutFixture.emitAgent({type:'text', sessionId:s.activeSessionId, delta:'Checking the workspace.'}); })");
    await ready(`${state}?.working === 'working'`);
    for (const width of [1200, 420]) {
      win.setContentSize(width, 720);
      await sleep(400);
      const initial = await ready(state);
      const crop = { x: 0, y: 390, width, height: 330 };
      assert.equal(initial.width, width);
      assert.equal(initial.padding, before ? '8px' : '12px');
      assert.equal(initial.smile, false);
      assert.equal(initial.hit, !before);
      win.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, x: initial.x, y: initial.y });
      win.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, x: initial.x, y: initial.y });
      if (!before) await ready(`${state}?.smile`);
      const clicked = await ready(state);
      assert.equal(clicked.smile, !before);
      assert.equal(clicked.working, 'working');
      assert.equal(clicked.draft, initial.draft);
      await sleep(90); // Wait for the updated face to paint before capturing.
      fs.writeFileSync(path.join(out, `composer-${before ? 'before' : 'after'}-${width}.png`), await shot(crop));
      if (!before && width === 1200) {
        const frames = [];
        for (let i = 0; i < 15; i++) { frames.push(await shot({ ...crop, width: 580 })); await sleep(100); }
        gif(path.join(out, 'composer-happy-click.gif'), frames, 8);
      }
      await ready(`!${state}?.smile`);
      if (!before) {
        await run("document.querySelector('.chat-mascot button').focus()");
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Space' });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Space' });
        await ready(`${state}?.smile`);
        await ready(`!${state}?.smile`);
      }
      report.push({ initial, clicked });
    }
    assert.equal(win.isVisible() || win.isFocused(), false);
    console.log(JSON.stringify({ report, errors, bounds: win.getBounds() }, null, 2));
    win.destroy(); app.exit(0);
  } catch (error) { console.error(error, { report, errors, state: await run(state).catch(() => null) }); win.destroy(); app.exit(1); }
});
