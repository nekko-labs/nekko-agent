// The Photo and Video stage, its result and the wide canvas (photo-stage-fixture.tsx), hidden, off-screen, non-focusable.
//   NEKKO_LAYOUT_FIXTURE=photo-stage-fixture.tsx NEKKO_LAYOUT_SANDBOX=photo-stage-sandbox.cjs NEKKO_TEST_LABEL=photo-stage node apps/desktop/scripts/layout-evidence-integration.cjs
// Baseline: add NEKKO_TEST_SOURCE=<base worktree> NEKKO_TEST_LABEL=photo-stage-before (captures only, no checks).
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir();
const before = !!process.env.NEKKO_TEST_SOURCE;
app.commandLine.appendSwitch('force-device-scale-factor', '2');
useProfile(app, out, { sessionData: true });
// Only this file's own fixed strings go through it.
const js = JSON.stringify;
const report = { checks: [], captures: [], errors: [] };
app.whenReady().then(async () => {
  isolate(session);
  const win = new BrowserWindow({ width: 1100, height: 820, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -9000, y: -9000, paintWhenInitiallyHidden: true, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('took focus'));
  win.webContents.on('console-message', (e) => { // The page policy refuses the app's fetch of a picture's own data URL; a canvas opening resizes twice.
    if (e.level === 'error' && !/^Connecting to 'data:|^Fetch API cannot load data:|^ResizeObserver loop/.test(e.message)) report.errors.push(e.message.slice(0, 300)); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const until = async (probe, what) => { for (let i = 0; i < 80; i++) { if (await run(`!!(${probe})`)) return true; await sleep(75); } report.errors.push(`never saw ${what ?? probe}`); return false; };
  const check = async (name, probe) => { if (!before) report.checks.push({ name, passed: !!(await run(probe)) }); };
  const image = async () => (await win.capturePage(undefined, { stayHidden: true })).toPNG();
  const shot = async (name) => { await sleep(450); await image(); await sleep(120); fs.writeFileSync(path.join(out, `${name}.png`), await image()); report.captures.push(name); };
  const click = (sel) => run(`(() => { const b = document.querySelector(${js(sel)}); if (!b) return false; b.click(); return true; })()`);
  const press = async (text) => { if (!(await run(`(() => { const b = [...document.querySelectorAll('button')].reverse().find((b) => b.textContent.trim() === ${js(text)}); b?.click(); return !!b; })()`)) && !before) report.errors.push(`no button ${text}`); };
  const open = async (scene, width = 1100, height = 820) => {
    win.setContentSize(width, height);
    await win.loadFile(path.join(out, 'index.html'));
    await run(`localStorage.setItem('fixture.scene', ${js(JSON.stringify(scene))})`);
    await win.webContents.reload();
    await until('window.photoStage?.ready && document.querySelector(".composer")', 'the chat');
    await sleep(700);
  };
  const paste = (n) => run(`(async () => { const b = Uint8Array.from(atob(photoStage.pictures[${n}].split(',')[1]), (c) => c.charCodeAt(0)); const d = new DataTransfer(); d.items.add(new File([b], 'valley.jpg', { type: 'image/jpeg' })); document.querySelector('.composer').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: d })); })()`);
  const type = async (text) => { await run(`document.querySelector('.composer [contenteditable]').focus()`); await win.webContents.insertText(text); await sleep(200); };
  // Nothing on the stage may spill out of the panel it was drawn for.
  const fits = `(() => { const p = document.querySelector('.config-panel').getBoundingClientRect(); return [...document.querySelectorAll('.photo-stage *')].every((e) => { const r = e.getBoundingClientRect(); return !r.width || (r.bottom <= p.bottom + 1 && r.right <= p.right + 1 && r.top >= p.top - 1); }); })()`;
  const film = async (name, ms, act) => {
    const dir = path.join(out, `film-${name}`); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
    const start = Date.now(); const times = []; let acted = false;
    for (let n = 0; Date.now() - start < ms; n++) { if (!acted && Date.now() - start > 400) { acted = true; void act(); } times.push(Date.now() - start); fs.writeFileSync(path.join(dir, `${String(n).padStart(4, '0')}.png`), await image()); }
    fs.writeFileSync(path.join(dir, 'times.json'), JSON.stringify(times));
  };
  try {
    for (const width of [1100, 460]) {
      await open({}, width); await shot(`make-${width}`);
      if (!before) { await check(`make fits ${width}`, fits); await press('More ›'); await shot(`more-${width}`); await check(`more fits ${width}`, fits); }
      await paste(0); await sleep(900); await shot(`edit-${width}`);
      await check(`edit fits ${width}`, before ? 'true' : `document.querySelector('[data-photo-more]') !== null || ${fits}`);
      await open({}, width); await paste(0); await sleep(900); if (!before) await shot(`edit-switched-${width}`);
      await check(`edit says which model it uses ${width}`, `document.querySelector('[data-stage-switched]')?.textContent.includes('Qwen Image')`);
      await check(`edit rows fit ${width}`, fits);
      await check(`the photo is shown once ${width}`, `!document.querySelector('[data-composer-attachments]')`);
      await open({ type: 'video' }, width); await shot(`video-${width}`); await check(`video fits ${width}`, fits);
      await paste(0); await sleep(900); await shot(`video-photo-${width}`); await check(`video from a photo fits ${width}`, fits);
      await open({ edit: false }, width); await paste(0); await sleep(900); await shot(`no-edit-model-${width}`);
      await check(`says when nothing here can edit ${width}`, `!!document.querySelector('[data-stage-no-edit]')`);
    }
    if (!before) {
      await open({}); await click('[data-chat-mode-trigger]'); await sleep(300);
      await check('the modes open in place, on the current one', `document.activeElement?.dataset.chatModeOption === 'image' && !document.querySelector('.photo-menu')`);
      await shot('mode-switch');
      await click('[data-chat-mode-option="video"]'); await sleep(600);
      await check('picking folds back to a chip in the new mode', `document.querySelector('[data-chat-mode-trigger]')?.dataset.chatModeTrigger === 'video' && !!document.querySelector('[data-clip-length]')`);
      await run(`(() => { const i = document.querySelector('.stage-length'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '5'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`); await sleep(300);
      await check('Length is saved in frames', `photoStage.record.imageParams.videoFrames === 81`);
      await shot('video-5s');
      await click('[data-chat-mode-trigger]'); await click('[data-chat-mode-option="image"]');
      await until('photoStage.record.chatType === "image"', 'Photo mode');
      await type('A river at dawn'); await click('[data-composer-action="send"]');
      await until('photoStage.calls.some((c) => c.turn)', 'Photo send');
      await check('Photo omits Video length but the chat keeps it', `!('videoFrames' in photoStage.calls.find((c) => c.turn).turn.params) && photoStage.record.imageParams.videoFrames === 81`);
    }
    // A narrow pane keeps the picture in the reply; a wide one gives it a canvas.
    for (const [name, width] of [['narrow', 900], ['wide', 1400]]) {
      await open({ pictures: 3, open: false }, width, 860); await shot(`result-${name}`);
      if (before) continue;
      await check(`canvas only when wide: ${name}`, `!!document.querySelector('[data-picture-canvas]') === ${name === 'wide'}`);
      await press('Compare'); await shot(`compare-${name}`);
      await check(`compare: ${name}`, `!!document.querySelector('[data-picture-compare]')`);
      await press('Edit'); await sleep(900);
      await check(`Edit puts the picture on the stage: ${name}`, `!!document.querySelector('.stage-photo img')`);
      await shot(`result-to-stage-${name}`); await check(`its stage fits: ${name}`, fits);
      await type('Make it dusk');
      await run('photoStage.hold = 11'); await click('[data-composer-action="send"]');
      await until(`document.querySelectorAll('.picture-cells i[data-on]').length > 20`, 'cells'); await sleep(500); await shot(`making-${name}`);
      await check(`the stage folds on Send: ${name}`, `!document.querySelector('.photo-stage') && document.querySelectorAll('[data-live-picture]').length === 1`);
      await run('photoStage.hold = 0'); await until(`!document.querySelector('[data-live-picture]')`, 'the picture'); await sleep(500);
      await check(`an edit ran on the edit model and the chat kept its own: ${name}`, `photoStage.calls.some((c) => c.turn?.params.modelId === 'klein' && c.turn.images === 1) && photoStage.record.imageParams.modelId === 'qwen' && photoStage.record.imageParams.steps === 20`);
      await press('Again'); await until(`photoStage.calls.filter((c) => c.turn).length === 2`, 'Again');
      await check(`Again repeats the words, photo and model: ${name}`, `(() => { const [a, b] = photoStage.calls.filter((c) => c.turn).map((c) => c.turn); return a.once === true && b.once === true && b.prompt === a.prompt && b.images === 1 && b.params.modelId === 'klein' && b.params.seed === -1; })()`);
    }
    for (const width of [900, 1400]) {
      for (const action of ['Edit', 'Animate']) {
        await open({ pictures: 1 }, width, 860);
        for (const n of [1, 2, 3, 4]) { await paste(n); await until(`document.querySelectorAll('.stage-thumb').length === ${n}`, `draft photo ${n}`); }
        await run(`window.draftPhotos = [...document.querySelectorAll('.stage-thumb img')].map((i) => i.src)`);
        await type('Keep these photos');
        await press(action);
        if (!before) await until(`document.querySelector('[data-toast="info"]')?.textContent.includes('Choose a draft photo to remove')`, 'replacement guidance');
        await shot(`full-draft-${action.toLowerCase()}-${width}`);
        await check(`${action} keeps the entire draft and stays in Photo at ${width}`, `photoStage.record.chatType === 'image' && document.querySelector('.composer [contenteditable]').textContent === 'Keep these photos' && JSON.stringify([...document.querySelectorAll('.stage-thumb img')].map((i) => i.src)) === JSON.stringify(window.draftPhotos)`);
        if (!before) {
          await click('.stage-thumb[aria-label="Photo 4"]'); await click('.stage-remove');
          await until(`document.querySelectorAll('.stage-thumb').length === 3`, 'one photo removed');
          await press(action);
          await until(`document.querySelector('.stage-photo img')?.src === photoStage.pictures[0]`, 'the selected result on the stage');
          await check(`${action} works after choosing a photo to remove at ${width}`, `photoStage.record.chatType === ${js(action === 'Edit' ? 'image' : 'video')}`);
        }
      }
    }
    if (!before) {
      await open({}, 900, 700); await type('A quiet valley at midday, soft light'); await film('send', 3600, () => click('[data-composer-action="send"]'));
      await open({ pictures: 2, open: false }, 1400, 800); await film('edit', 1600, () => press('Edit'));
      await open({}, 900, 700); await film('modes', 2200, async () => { await click('[data-chat-mode-trigger]'); await sleep(450); await click('[data-chat-mode-option="video"]'); });
    }
  } catch (e) { report.errors.push(String(e.stack || e)); }
  report.success = !report.errors.length && report.checks.every((c) => c.passed);
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, checks: report.checks.filter((c) => !c.passed), passed: report.checks.filter((c) => c.passed).length }, null, 1));
  win.destroy(); app.exit(report.success ? 0 : 1);
});
