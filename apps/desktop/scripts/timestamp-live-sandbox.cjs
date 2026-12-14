// Swipe-left times over a turn that is still running (the transcript's footer,
// drawn after the history list). Synthetic records only; never connects to the
// user's host or profile. Launched through chat-search-integration.cjs with
// NEKKO_SANDBOX=timestamp-live-sandbox.cjs (NEKKO_TEST_REVISION=<rev> for
// "before"). Hidden, non-focusable, off-screen; renderer input only.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through chat-search-integration.cjs');
const base = !!process.env.NEKKO_TEST_REVISION;
const dir = path.join(out, base ? 'live-before' : 'live-after');
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
app.setPath('userData', path.join(dir, 'profile'));
app.setPath('sessionData', path.join(dir, 'profile'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((request, done) => done({ cancel: !/^(file:|data:|blob:)/.test(request.url) }));
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  const left = Math.min(...screen.getAllDisplays().map(d => d.bounds.x));
  const win = new BrowserWindow({
    width: 1100, height: 760, useContentSize: true, show: false, focusable: false, skipTaskbar: true,
    x: left - 3000, y: -2000, title: 'Synthetic live-turn timestamp verification',
    webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  const report = { checks: [], errors: [], measures: {} };
  win.on('focus', () => report.errors.push('Fixture took focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push('console: ' + e.message); });
  const run = source => win.webContents.executeJavaScript(source, true);
  const check = (name, ok) => report.checks.push({ name, passed: !!ok });
  const capture = async name => fs.writeFileSync(path.join(dir, name + '.png'), (await win.capturePage(undefined, { stayHidden: true, stayAwake: false })).toPNG());
  try {
    await win.loadFile(path.join(out, 'index.html'), { hash: 'timestamp-swipe' });
    await sleep(1500);
    await run('integration.reset()'); await sleep(1500);
    await run('integration.live()'); await sleep(800);
    await run(`(()=>{const s=document.querySelector('[data-transcript-scroll]');s.scrollTop=s.scrollHeight})()`); await sleep(400);
    await capture('rest');
    // Drag from the column's right padding, clear of any text.
    const origin = await run(`(()=>{const s=document.querySelector('[data-transcript-scroll]');const r=s.getBoundingClientRect();return {x:Math.round(r.right-20),y:Math.round(r.bottom-160)}})()`);
    win.webContents.sendInputEvent({ type: 'mouseMove', ...origin });
    win.webContents.sendInputEvent({ type: 'mouseDown', ...origin, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseMove', x: origin.x - 112, y: origin.y, button: 'left' });
    await sleep(600);
    // Every time drawn in the live turn (outside the history list): its text, whether shown, and whether it is inside the pane.
    const live = await run(`(()=>{const s=document.querySelector('[data-transcript-scroll]');const clip=s.getBoundingClientRect();
      return [...s.querySelectorAll('[data-vt-stamp]')].filter(e=>!e.closest('.vt-list')).map(e=>{const r=e.getBoundingClientRect(),p=getComputedStyle(e,'::after');
        const left=r.right+parseFloat(p.paddingLeft);return {stamp:e.dataset.vtStamp,visible:Number(p.opacity)===1,inside:left>=clip.left&&left<clip.right-20}})})()`);
    report.measures.live = live;
    const notes = await run(`[...document.querySelectorAll('[data-transcript-scroll] [data-voice]')].filter(e=>!e.closest('.vt-list')).map(e=>!!e.closest('[data-vt-stamp]'))`);
    report.measures.notes = notes;
    await capture('held');
    win.webContents.sendInputEvent({ type: 'mouseUp', x: origin.x - 112, y: origin.y, button: 'left', clickCount: 1 });
    await sleep(600);
    await capture('released');
    check('live step lines carry a time', await run(`[...document.querySelectorAll('[data-transcript-scroll] [data-activity-group]')].filter(e=>!e.closest('.vt-list')).every(e=>e.dataset.vtStamp)`));
    check('live notes carry a time', notes.length >= 2 && notes.every(Boolean));
    check('live notes and step lines show their times inside the pane while held', live.length >= 5 && live.every(l => l.visible && l.inside));
    check('release settles', await run(`!document.querySelector('[data-transcript-scroll]').classList.contains('vt-revealing')`));
    report.success = !report.errors.some(e => /focus/.test(e)) && (base || report.checks.every(c => c.passed));
  } catch (error) {
    report.errors.push(String(error && error.stack || error)); report.success = false;
  } finally {
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ dir, success: report.success, checks: report.checks, errors: [...new Set(report.errors)].slice(0, 6), measures: report.measures }, null, 2));
    win.destroy(); app.exit(report.success ? 0 : 1);
  }
});
