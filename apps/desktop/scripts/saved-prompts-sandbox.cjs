// Isolated renderer; run through layout-evidence-integration.cjs.
const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const writeGif = require('./evidence-gif.cjs');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
const before = process.env.NEKKO_SAVED_PROMPTS_BEFORE === '1';
const slashOnly = process.env.NEKKO_SAVED_PROMPTS_SLASH_ONLY === '1';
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
  const capture = async () => (await win.capturePage(undefined, { stayHidden: true })).toPNG();
  const shot = async name => fs.writeFileSync(path.join(out, `${name}.png`), await capture());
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
      f.bridge.listExternalSkills = async () => ['write-notes', 'check-types', 'accessibility', 'document', 'refactor', 'summarize', 'triage', 'verify'].map((name) => ({id:'fixture:' + name, name, description:'Check the project and report the findings.', template:'Report what you find.'}));
      f.bridge.installSkill = async (id, target, skill) => {
        installs.push({skillId:id, target, skill, installedAt:Date.now()});
        return {ok:true, installed:installs};
      };
      f.bridge.sendChat = async opts => {
        f.lastSend = opts;
        f.emitAgent({type:'done', sessionId:opts.sessionId});
      };
    })()`);
    const layouts = {};
    for (const width of slashOnly ? [960, 640, 390] : [960, 390]) {
      win.setContentSize(width, 760);
      await run(`layoutFixture.showFolderComposer(false, true, ${JSON.stringify(width === 960 ? 'window' : 'full')}, '')`);
      await wait(editor);
      await type('/');
      const menu = `document.querySelector('[id^="slash-menu-"]')`;
      await wait(menu);
      await sleep(150);
      await shot(`saved-prompts-${width}-${before ? 'before' : 'after'}`);
      if (slashOnly) {
        const metrics = await run(`(() => {
          const el = ${menu};
          const options = [...el.querySelectorAll('[role=option]')];
          const menus = ['Save as skill', 'Save prompt'].map(label => {
            const row = options.find(b => b.textContent.trim() === label);
            const group = row.closest('[role=group]');
            const r = row.getBoundingClientRect(), g = group.getBoundingClientRect();
            const menuRect = el.getBoundingClientRect();
            return { label, group: group.getAttribute('aria-label'), left: r.left, right: r.right, groupLeft: g.left, groupRight: g.right, top: r.top, visible: r.top >= menuRect.top && r.bottom <= menuRect.bottom };
          });
          return { menus, ids: options.map(o => o.id), xOverflow: el.scrollWidth > el.clientWidth };
        })()`);
        layouts[width] = metrics;
        if (!before) {
          assert.deepEqual(metrics.menus.map(m => m.group), ['Skills', 'Saved prompts']);
          assert.ok(metrics.menus.every(m => m.left >= m.groupLeft && m.right <= m.groupRight && m.left >= 0 && m.right <= width));
          assert.ok(metrics.menus.every(m => m.visible), 'Both actions stay visible with a long skills list');
          assert.equal(metrics.menus[0].top, metrics.menus[1].top, 'Save actions share a row');
          assert.equal(metrics.xOverflow, false);
          assert.ok(metrics.ids.every((id, i) => id.endsWith(`-${i}`)), 'Visual and keyboard order agree');
          await key('ArrowUp');
          assert.equal(await run(`${menu}.querySelector('[aria-selected=true]').textContent.trim()`), 'Save prompt');
          await key('Enter');
          await wait(dialog);
          assert.equal(await run(`${dialog}.querySelector('textarea').value`), '');
          await key('Escape');
          await run(`${dialog}?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
          await wait(`!${dialog}`);
        }
        await key('Escape');
        await run(`${editor}.focus(); document.execCommand('selectAll'); document.execCommand('delete')`);
        continue;
      }
      if (!before) {
        const columns = await run(`Array.from(${menu}.querySelectorAll('[role="group"]')).slice(0,2).map(el => ({ x:el.offsetLeft, y:el.offsetTop, w:el.offsetWidth }))`);
        assert.ok(columns[0].w > 0 && columns[1].x > columns[0].x && columns[0].y === columns[1].y, JSON.stringify(columns));
      }
      await key('Escape');
      await run(`${editor}.focus(); document.execCommand('selectAll'); document.execCommand('delete')`);
      await run(`${plus}.click()`);
      await sleep(100);
      await shot(`prompt-plus-${width}-${before ? 'before' : 'after'}`);
      const skills = `document.querySelector('[role="menu"][aria-label="Skills"]')`;
      const skillRow = before ? `document.querySelector('[role="menuitem"][aria-haspopup="menu"]')` : `document.querySelector('[aria-controls^="attach-skills-"], [data-attach-section="skills"] > button')`;
      await run(`${skillRow}.click()`);
      await wait(skills);
      await sleep(220);
      await shot(`plus-skills-${width}-${before ? 'before' : 'after'}`);
      if (!before) {
        const list = `${skills}.querySelector('.overflow-y-auto')`;
        const metrics = await run(`(() => {
          const rect = ${skills}.getBoundingClientRect();
          return { max: parseFloat(getComputedStyle(${list}).maxHeight), scrollable: ${list}.scrollHeight > ${list}.clientHeight, left: rect.left, right: rect.right, top: rect.top };
        })()`);
        assert.equal(metrics.max, 320, JSON.stringify(metrics));
        assert.ok(metrics.scrollable && metrics.left >= 0 && metrics.right <= width && metrics.top >= 0, JSON.stringify(metrics));
        await run(`${list}.scrollTop = ${list}.scrollHeight`);
        assert.ok(await run(`${list}.scrollTop > 0`));
        assert.ok(await run(`Boolean(${button(skills, 'Add skill')})`));

        const promptRow = `document.querySelector('[data-attach-section="prompts"] > button')`;
        const prompts = `document.querySelector('[role="menu"][aria-label="Saved prompts"]')`;
        if (width === 960) {
          const point = el => run(`(() => { const r = (${el}).getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
          const move = async el => win.webContents.sendInputEvent({ type: 'mouseMove', ...await point(el) });
          const frames = [await capture()];
          await move(promptRow);
          await wait(prompts);
          for (let i = 0; i < 6; i++) { frames.push(await capture()); await sleep(40); }
          await move(`${prompts}.querySelector('button')`);
          await sleep(180);
          assert.ok(await run(`Boolean(${prompts})`), 'Panel stays open across the seam');
          frames.push(await capture());
          writeGif(path.join(out, 'plus-menu-hover.gif'), frames, 14);
        } else {
          await run(`${promptRow}.click()`);
          await wait(prompts);
          await wait(`!${skills}`);
        }
        await shot(`plus-saved-prompts-${width}-after`);
        assert.ok(await run(`${prompts}.getBoundingClientRect().right <= innerWidth`));
        await run(`${prompts}.querySelector('button').focus(); document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await wait(`!${prompts}`);
        assert.ok(await run(`document.activeElement === ${promptRow}`));
        await run(`${promptRow}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await wait(`${plus}.getAttribute('aria-expanded') === 'false'`);
        assert.ok(await run(`document.activeElement === ${plus}`));
        await type('Keep my draft.');
        await run(`${plus}.click()`);
        await wait(promptRow);
        await run(`${promptRow}.click()`);
        await wait(prompts);
        await run(`${prompts}.querySelector('button').click()`);
        await wait(`${editor}.value === 'Keep my draft.\\nSummarize the week and list the next steps.'`);
        assert.ok(await run(`document.activeElement === ${editor} && !layoutFixture.lastSend`));
        await run(`${editor}.focus(); document.execCommand('selectAll'); document.execCommand('delete')`);
        continue;
      }
      await run(`${plus}.click()`);
    }
    if (slashOnly) {
      fs.writeFileSync(path.join(out, 'slash-layout.json'), JSON.stringify({ layouts, errors }, null, 2));
    } else if (before) {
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
