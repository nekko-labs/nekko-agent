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
// JSON.stringify leaves <, >, / and U+2028/2029 raw; escape them before splicing into evaluated code.
const js = (v) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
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
      await open({ type: 'video', trackReads: true });
      await run('photoStage.slow = 650; photoStage.calls.length = 0');
      await run(`(() => { const i = document.querySelector('.stage-length'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '5'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`); await sleep(300);
      await until('photoStage.calls.some(c => c.imageFields || c.imageParams)', 'length write');
      await run('photoStage.record.imageParams = { ...photoStage.record.imageParams, modelId: "newer", width: 576, height: 1024 }');
      await sleep(900);
      await check('Length preserves a concurrent model and shape', '(() => { const p = photoStage.record.imageParams; return p.videoFrames === 81 && p.modelId === "newer" && p.width === 576 && p.height === 1024; })()');
      await check('Length skips the transcript read', '!photoStage.calls.some(c => c.read)');
      // A second window commits a length while the open stage's shape write is in flight.
      await open({ type: 'video' });
      await run('photoStage.slow = 600; photoStage.calls.length = 0');
      await paste(0);
      await until('photoStage.calls.some(c => c.imageShape || c.imageParams)', 'open frame sizing');
      await run('photoStage.record.imageParams = { ...photoStage.record.imageParams, videoFrames: 97 }');
      await sleep(950);
      await check('open frame sizing preserves the other window’s length', 'photoStage.record.imageParams.videoFrames === 97 && photoStage.record.imageParams.width === 1024 && photoStage.record.imageParams.height === 576');
      // A photo's shape and a length picked while it loads are both kept, however slowly the chat saves.
      await open({ type: 'video' }); await run('photoStage.slow = 300; Object.assign(photoStage.record.imageParams, { width: 1024, height: 1024 })');
      await paste(0);
      await until(`!!document.querySelector('.stage-photo img')`, 'the photo');
      await run(`(() => { const i = document.querySelector('.stage-length'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '4'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await sleep(1200);
      await check('a clip keeps the length picked while its photo loaded', `(() => { const p = photoStage.record.imageParams; return p.videoFrames === 65 && p.width === 1024 && p.height === 576; })()`);
    }
    if (!before) {
      // The stage folded: a clip still takes its photo's shape.
      await open({ type: 'video', open: false }); await run('photoStage.record.imageParams = { ...photoStage.record.imageParams, width: 576, height: 1024, videoFrames: 97, modelId: "newer" }');
      await paste(0); await sleep(900);
      await check('a folded stage keeps another window’s length and model', 'photoStage.record.imageParams.videoFrames === 97 && photoStage.record.imageParams.modelId === "newer"');
      await check('a folded stage still takes the shape of the photo', `!document.querySelector('.photo-stage') && photoStage.record.imageParams.width === 1024 && photoStage.record.imageParams.height === 576`);
      // Turning the offer down keeps the photo, as it says.
      await open({ edit: false }); await paste(0); await sleep(900); await press('Not now'); await sleep(200);
      await check('Not now keeps the photo', `!document.querySelector('[data-stage-no-edit]') && !!document.querySelector('.stage-photo img')`);
      await open({}, 1400, 860); await run('photoStage.overflow()'); await sleep(900);
      await click('[data-composer-action="send"]'); await sleep(500);
      await check('five photos stay editable', 'document.querySelectorAll(".stage-thumb").length === 5 && !photoStage.calls.some(c => c.turn)');
      await shot('five-recovered');
      await click('.stage-remove'); await sleep(500); await shot('four-recovered');
      await click('[data-composer-action="send"]'); await sleep(900);
      await check('removing one allows retry', 'photoStage.calls.some(c => c.turn?.images === 4)');
      await open({}); await type('Use the saved configuration'); await run('void photoStage.delayedPreset()');
      await click('[data-composer-action="send"]'); await sleep(200);
      await check('Photo waits for the configuration', ' !photoStage.calls.some(c => c.turn)');
      await until('photoStage.calls.some(c => c.turn)', 'Photo after configuration');
      await check('Photo uses the committed steps', 'photoStage.calls.find(c => c.turn)?.turn.params.steps === 27');
      await open({ pictures: 2, missing: true, open: false }, 1400, 860);
      await shot('again-missing');
      await check('Again explains incomplete inputs', '[...document.querySelectorAll(".picture-act")].some(b => b.textContent === "Again" && b.disabled && b.title.includes("source"))');
      await check('Compare never substitutes a later source', '![...document.querySelectorAll(".picture-act")].some(b => b.textContent === "Compare")');
      await open({ legacy: true, type: 'video', reopen: '@paired:legacy', clean: false }); await sleep(700);
      await check('older paired host disables Length', 'document.querySelector(".stage-length")?.disabled === true');
      await open({ legacy: true, type: 'video' });
      await run(`(() => { const i = document.querySelector('.stage-length'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '5'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`); await sleep(300);
      await check('legacy controls use the compatible settings write', 'photoStage.calls.some(c => c.imageParams?.videoFrames === 81) && photoStage.record.imageParams.videoFrames === 81');
      await open({}); await type('Original settings'); await run('photoStage.slow = 900');
      await click('[data-composer-action="send"]');
      await until('photoStage.calls.some(c => c.configurationsOpen === false)', 'pending fold');
      await run('photoStage.record.imageParams = { ...photoStage.record.imageParams, modelId: "newer", width: 576 }');
      await until('photoStage.calls.some(c => c.turn)', 'captured turn');
      await check('Send uses captured settings without replacing newer defaults', 'photoStage.calls.some(c => c.turn?.params.modelId === "qwen") && photoStage.record.imageParams.modelId === "newer" && photoStage.record.imageParams.width === 576');
      await open({ oldClip: true, pictures: 2, open: false }, 1400, 860);
      await press('Again'); await until('photoStage.calls.some(c => c.turn)', 'repeat old clip');
      await check('old clip uses portrait preset despite landscape source', 'photoStage.calls.some(c => c.turn?.images === 1 && c.turn.size?.width === 576 && c.turn.size?.height === 1024)');
      await open({ type: 'video' }); await paste(0); await sleep(800); await type('Pan slowly');
      await click('[data-composer-action="send"]'); await until('photoStage.calls.some(c => c.chat)', 'clip request');
      await check('clip frame stays outside provider attachments', 'photoStage.calls.some(c => c.chat?.localClipFrame && !c.chat.images && c.chat.providerId === "fixture")');
      await open({ removed: true, pictures: 2, open: false }, 1400, 860);
      await press('Again'); await sleep(800);
      await check('Again refuses a missing editor', 'photoStage.calls.some(c => c.toast?.includes("original model")) && !photoStage.calls.some(c => c.turn)');
      await open({ type: 'video' }); await paste(0); await paste(1); await sleep(800); await type('Keep both');
      await click('[data-composer-action="send"]'); await sleep(700); await shot('multiple-frames');
      await check('multiple frames stay editable', 'photoStage.calls.some(c => c.toast?.includes("one photo")) && !photoStage.calls.some(c => c.chat) && document.querySelector(".composer [contenteditable]").textContent.includes("Keep both")');
      for (const animateFail of [false, true]) {
        await open({ pictures: 2, open: false, animateDelay: true, animateFail }, 1400, 860);
        await press('Animate'); await sleep(850);
        await check('private during Animate delay ' + animateFail, 'photoStage.calls.some(c => c.chatType === "video") && photoStage.parked()?.localFrames && !photoStage.calls.some(c => c.imageCount)');
        await sleep(900);
        await check('private after Animate save ' + animateFail, (animateFail ? 'photoStage.calls.some(c => c.toast?.includes("Video refused"))' : 'photoStage.record.chatType === "video"') + ' && photoStage.parked()?.localFrames && !photoStage.calls.some(c => c.imageCount)');
      }
      const clipId = 'clip-' + Date.now();
      await open({ type: 'video', pictures: 1, reopen: clipId, clipOffline: true }); await run('photoStage.pairedFrame()'); await sleep(600);
      await click('[data-composer-action="send"]'); await sleep(800);
      await check('offline clip keeps frame until admission', 'photoStage.calls.some(c => c.chat?.localClipFrame && c.chat.clientMessageId === photoStage.parked()?.firstSendId) && photoStage.parked()?.images.length === 1');
      await open({ type: 'chat', reopen: clipId }); await click('[data-composer-action="send"]'); await sleep(600);
      await check('switched draft cannot send a private frame', 'photoStage.calls.some(c => c.toast?.includes("reattach")) && !photoStage.calls.some(c => c.chat) && photoStage.parked()?.images.length === 1');
      await open({ type: 'video', reopen: '@paired:large', clean: false });
      await run('(() => { const d = new DataTransfer(); d.items.add(new File([new Uint8Array(13 * 1024 * 1024)], "large.jpg", {type:"image/jpeg"})); document.querySelector(".composer").dispatchEvent(new DragEvent("drop", {bubbles:true,cancelable:true,dataTransfer:d})); })()');
      await sleep(700);
      await check('oversized private frame refused before upload', 'photoStage.calls.some(c => c.toast?.includes("smaller")) && !photoStage.calls.some(c => c.upload || c.imageCount)');
      await open({ type: 'video', reopen: '@paired:drop', clean: false }); await paste(0); await sleep(700); await type('Keep paired'); await sleep(800);
      await check('dropping a paired first frame syncs only words', 'photoStage.calls.some(c => c.imageShape) && photoStage.calls.some(c => c.autosave === "Keep paired") && !photoStage.calls.some(c => c.imageCount)');
      await open({ type: 'video', reopen: '@paired:photo' }); await run('photoStage.pairedFrame()'); await sleep(800);
      await click('[data-composer-action="send"]'); await sleep(700);
      await check('paired autosave sends words without a first frame', 'photoStage.calls.some(c => c.autosave === "Keep paired") && !photoStage.calls.some(c => c.imageCount)');
      await check('paired clip stays editable without dispatch', 'photoStage.calls.some(c => c.toast?.includes("owns this chat")) && !photoStage.calls.some(c => c.chat) && document.querySelector(".composer [contenteditable]").textContent.includes("Keep paired")');
      await open({ type: 'video', open: false, failShape: true }); await paste(0); await sleep(800); await type('Keep frame');
      await click('[data-composer-action="send"]'); await sleep(700);
      await check('failed sizing retries without sending stale dimensions', 'photoStage.calls.filter(c => c.imageShape).length >= 2 && !photoStage.calls.some(c => c.chat) && document.querySelector(".composer [contenteditable]").textContent.includes("Keep frame")');
      await open({ type: 'video' }); await paste(0); await sleep(800);
      await click('[data-composer-action="send"]'); await until('photoStage.calls.some(c => c.chat)', 'frame-only send');
      await check('frame alone gives a text-only local instruction', 'photoStage.calls.some(c => c.chat?.localClipFrame && !c.chat.images && c.chat.text.includes("local clip model"))');
      await open({ duplicate: true }); await type('Retry saved turn'); await click('[data-composer-action="send"]');
      await until('photoStage.calls.some(c => c.turn?.clientMessageId)', 'retry sent'); await sleep(500);
      await check('duplicate reloads the saved reply and exits generation without an event', `document.body.innerText.includes("Previously saved result") && !document.querySelector('[data-composer-action="stop"]')`);
      await open({ legacy: true }); await type('Legacy Photo'); await click('[data-composer-action="send"]');
      await until('photoStage.calls.some(c => c.turn)', 'ordinary Photo on a legacy host');
      await check('legacy send omits receipts', 'photoStage.calls.some(c => c.turn && !("clientMessageId" in c.turn))');
      const accepted = 'accepted-' + Date.now();
      await open({ reopen: accepted }); await type('Already accepted'); await run('photoStage.hold = 1');
      await click('[data-composer-action="send"]'); await sleep(850);
      const receipt = await run('photoStage.record.clientMessageIds?.[0]');
      await check('saved Photo clears while generation continues', '!!photoStage.record.clientMessageIds?.[0] && !document.querySelector(".composer [contenteditable]").textContent.includes("Already accepted")');
      await open({ reopen: accepted, receipt });
      await check('a saved Photo stays cleared on reopen', '!document.querySelector(".composer [contenteditable]").textContent.includes("Already accepted")');
      const reopen = 'fold-' + Date.now();
      await open({ reopen }); await type('Keep across reload'); await paste(0); await sleep(900);
      await run('photoStage.slow = 5000'); await click('[data-composer-action="send"]'); await sleep(500);
      await check('fold still pending at reload', 'photoStage.calls.some(c => c.configurationsOpen === false) && !photoStage.calls.some(c => c.turn)');
      await open({ reopen });
      await check('reload during folding keeps words and photo', 'document.querySelector(".composer [contenteditable]").textContent.includes("Keep across reload") && !!document.querySelector(".stage-photo img")');
      await open({ disconnect: true }); await type('Keep through reconnect'); await click('[data-composer-action="send"]'); await sleep(6100);
      await check('disconnect before admission keeps draft', 'document.querySelector(".composer [contenteditable]").textContent.includes("Keep through reconnect")');
      await open({}); await type('Stop before admission'); await run('photoStage.slow = 1800');
      await click('[data-composer-action="send"]'); await sleep(400);
      await click('[data-composer-action="stop"]'); await sleep(2200);
      await check('Stop during folding prevents generation and restores the draft', `!photoStage.calls.some(c => c.turn) && document.querySelector('.composer [contenteditable]').textContent.includes('Stop before admission')`);
      // The mode cannot move under a picture being sent, and a change already made keeps the draft.
      await open({}); await type('A quiet valley'); await run('photoStage.slowCheck = 600'); await click('[data-composer-action="send"]'); await sleep(200);
      await check('the mode is locked while Send checks', `document.querySelector('[data-chat-mode-trigger]').disabled`);
      await run(`photoStage.record.chatType = 'video'`); await sleep(1200);
      await check('a mode changed meanwhile keeps the draft', `photoStage.calls.some((c) => c.refused) && !photoStage.calls.some((c) => c.turn) && document.querySelector('.composer [contenteditable]').textContent.includes('A quiet valley')`);
      // An older host rejects the unknown key before saving anything.
      await open({ pictures: 2, open: false }, 1400, 860); await run('photoStage.old = true; photoStage.record.modelId = "gpt-fixture"');
      await press('Again'); await until(`photoStage.calls.some((c) => c.rejectedOnce) && !document.querySelector('[data-live-picture]')`, 'Again on an older engine'); await sleep(500);
      await check('an older engine leaves no one-off model on the chat', `!photoStage.calls.some(c => c.turn) && photoStage.record.imageParams.modelId === 'qwen' && photoStage.record.modelId === 'gpt-fixture'`);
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
      await run('photoStage.pace = 60'); await press('Again'); await until(`photoStage.calls.filter((c) => c.turn).length === 2`, 'Again');
      await check(`Again repeats the words, photo and model: ${name}`, `(() => { const [a, b] = photoStage.calls.filter((c) => c.turn).map((c) => c.turn); return b.prompt === a.prompt && b.images === 1 && b.params.modelId === 'klein' && b.params.seed === -1; })()`);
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
