// Isolated renderer; run through layout-evidence-integration.cjs.
const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
const before = process.env.NEKKO_SAVED_PROMPTS_BEFORE === '1';
const editor = `document.querySelector('.composer-editor-wrap [contenteditable]')`;
const plus = `document.querySelector('button[aria-label^="Add a photo"]')`;
const tip = `document.querySelector('[role="dialog"][aria-label="Save this prompt?"]')`;
const input = 'Review the latest changes and summarize any problems you find';
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.setPath('userData', path.join(out, 'profile'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ width: 960, height: 760, useContentSize: true, x: -10000, y: -10000, show: false, focusable: false, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const run = script => win.webContents.executeJavaScript(script, true);
  const shot = async name => fs.writeFileSync(path.join(out, `${name}.png`), (await win.capturePage(undefined, { stayHidden: true })).toPNG());
  const wait = async expression => {
    for (let i = 0; i < 60; i++) { if (await run(`Boolean(${expression})`)) return; await sleep(50); }
    throw new Error(`Timed out: ${expression}`);
  };
  const type = text => run(`${editor}.focus(); document.execCommand('insertText', false, ${JSON.stringify(text)})`);
  const key = key => run(`${editor}.dispatchEvent(new KeyboardEvent('keydown', {key:${JSON.stringify(key)}, bubbles:true, cancelable:true}))`);
  const button = (scope, text) => `Array.from((${scope}).querySelectorAll('button')).find(b => b.textContent.trim() === ${JSON.stringify(text)})`;
  const dialog = `document.querySelector('[aria-modal="true"]')`;
  const saveAs = async name => {
    await wait(`${dialog}?.querySelector('input') === document.activeElement`);
    await run(`document.execCommand('insertText', false, ${JSON.stringify(name)})`);
    await run(`${dialog}.querySelector('[type="submit"]').click()`);
    await wait(`!${dialog}`);
  };
  const send = async text => {
    await type(text);
    await run(`document.querySelector('[data-composer-action="send"]').click()`);
    await wait(`${editor}.value === ''`);
    await sleep(180);
  };
  const errors = [];
  win.on('focus', () => errors.push('Unexpected window focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') errors.push(e.message); });
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await wait('window.layoutFixture');
    await run(`(() => {
      const f = layoutFixture, installs = [];
      f.settings.prompts = [{id:'weekly', name:'weekly review', body:'Summarize the week and list the next steps.'}];
      f.bridge.listInstalledSkills = async () => [...installs];
      f.bridge.installSkill = async (id, target, skill) => {
        installs.push({skillId:id, target, skill, installedAt:Date.now()});
        return {ok:true, installed:installs};
      };
      f.bridge.sendChat = async opts => {
        f.lastSend = opts;
        f.emitAgent({type:'done', sessionId:opts.sessionId});
      };
    })()`);
    for (const width of [960, 390]) {
      win.setContentSize(width, 760);
      await run(`layoutFixture.showFolderComposer(false, true, ${JSON.stringify(width === 960 ? 'window' : 'full')}, '')`);
      await wait(editor);
      await type('/');
      const menu = `document.querySelector('[id^="slash-menu-"]')`;
      await wait(menu);
      await sleep(150);
      await shot(`saved-prompts-${width}-${before ? 'before' : 'after'}`);
      if (!before) {
        const columns = await run(`Array.from(${menu}.querySelectorAll('[role="group"]')).slice(0,2).map(el => ({ x:el.offsetLeft, y:el.offsetTop, w:el.offsetWidth }))`);
        assert.ok(columns[0].w > 0 && columns[1].x > columns[0].x && columns[0].y === columns[1].y, JSON.stringify(columns));
      }
      await key('Escape');
      await run(`${editor}.focus(); document.execCommand('selectAll'); document.execCommand('delete')`);
      await run(`${plus}.click()`);
      await sleep(100);
      await shot(`prompt-plus-${width}-${before ? 'before' : 'after'}`);
      await run(`${plus}.click()`);
    }
    if (before) {
      await run(`layoutFixture.showFolderComposer(true, false, 'window', '')`);
      await wait(editor);
      for (let i = 0; i < 2; i++) await send(input);
      await send(input.toUpperCase() + '.');
      await shot('repeated-prompt-before');
    } else {
      await type('/save as skill');
      await key('Enter');
      await wait(dialog);
      assert.equal(await run(`${dialog}.querySelector('textarea').value`), '');
      await run(`${dialog}.querySelector('textarea').focus(); document.execCommand('insertText', false, 'Check the build first'); ${dialog}.querySelector('input').focus()`);
      await saveAs('check-build');
      await run(`${editor}.focus(); document.execCommand('selectAll'); document.execCommand('delete')`);
      await type('Add a brief release summary.');
      await run(`${plus}.click()`);
      await run(`${button(`document.querySelector('[role="menu"]')`, 'Save prompt')}.click()`);
      await wait(dialog);
      assert.equal(await run(`${dialog}.querySelector('textarea').value`), 'Add a brief release summary.');
      await saveAs('release summary');
      await run(`${editor}.focus(); document.execCommand('selectAll'); document.execCommand('delete')`);
      await type('Start with context. /release');
      await key('Enter');
      assert.equal(await run(`${editor}.value`), 'Start with context. Add a brief release summary.');
      await run(`${editor}.focus(); document.execCommand('selectAll'); document.execCommand('delete')`);
      await type('/check-build');
      await key('Enter');
      await wait(`${editor}.value === ''`);
      await run(`layoutFixture.showFolderComposer(true, false, 'window', '')`);
      await wait(editor);
      for (let i = 0; i < 2; i++) { await send(input); assert.equal(await run(`Boolean(${tip})`), false); }
      await send(input.toUpperCase() + '.');
      await wait(tip);
      await shot('repeated-prompt-after');
      await run(`${button(tip, 'No thanks')}.click()`);
      await send(input);
      assert.equal(await run(`Boolean(${tip})`), false);
      for (let i = 0; i < 3; i++) await send('List the changes in this branch that need a follow-up');
      await wait(tip);
      await run(`${button(tip, 'Save prompt')}.click()`);
      await wait(dialog);
      assert.equal(await run(`${dialog}.querySelector('textarea').value`), 'List the changes in this branch that need a follow-up');
      await shot('save-repeated-prompt-after');
      await saveAs('follow-up');
      assert.ok(await run(`layoutFixture.settings.prompts.some(p => p.name === 'follow-up')`));
    }
    assert.deepEqual(errors, []);
    assert.ok(!win.isVisible() && !win.isFocusable());
    console.log(`Saved prompts ${before ? 'baseline' : 'interactions'} passed`);
    win.destroy();
    app.exit(0);
  } catch (e) {
    console.error(e, errors);
    win.destroy();
    app.exit(1);
  }
});
