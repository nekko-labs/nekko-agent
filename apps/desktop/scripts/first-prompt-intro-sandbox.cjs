// The first chat (greeting, starters, coach line; it replaced the "Send your first prompt" modal), in the full App. Run through layout-evidence-integration.cjs:
//   NEKKO_LAYOUT_SANDBOX=first-prompt-intro-sandbox.cjs NEKKO_TEST_LABEL=first-prompt node apps/desktop/scripts/layout-evidence-integration.cjs
// The fixture's chats have no exchanges and its settings no firstPromptIntroSeen, so the new chat is a first ever chat.
// Hidden, off-screen, non-focusable; renderer input only. With NEKKO_TEST_SOURCE (an unchanged base tree) it
// captures the new-chat screen only, as the "before".
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const report = { captures: [], checks: {}, errors: [] };
const before = !!process.env.NEKKO_TEST_SOURCE;
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ width: 1440, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -10000, y: -10000, title: 'First prompt intro, isolated evidence', webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('show', () => report.errors.push('Window became visible'));
  win.on('focus', () => report.errors.push('Window took focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const run = code => win.webContents.executeJavaScript(code, true);
  // A hidden window paints only when asked: invalidate and let a frame land, or the capture shows the previous state.
  // A hidden window does not advance CSS animations, so settle the finite ones (the entrances) before a still.
  const settle = () => run('document.getAnimations().forEach((a) => { try { if (a.effect.getComputedTiming().iterations !== Infinity) a.finish(); } catch {} })');
  const shot = async name => { await settle(); for (let i = 0; i < 3; i++) { win.webContents.invalidate(); await sleep(500); await win.capturePage(undefined, { stayHidden: true }); } const f = path.join(out, name + '.png'); fs.writeFileSync(f, (await win.capturePage(undefined, { stayHidden: true })).toPNG()); report.captures.push(f); };
  const until = async (code, what, tries = 80) => { for (let i = 0; i < tries; i++) { if (await run(code)) return; await sleep(100); } throw Error('Timed out waiting for ' + what); };
  // Calls a fixed page function with real arguments over CDP, so no value is ever spliced into code.
  const call = async (fn, ...args) => {
    const dbg = win.webContents.debugger;
    const { result: page } = await dbg.sendCommand('Runtime.evaluate', { expression: 'globalThis' });
    const { result, exceptionDetails } = await dbg.sendCommand('Runtime.callFunctionOn', { objectId: page.objectId, functionDeclaration: fn.toString(), arguments: args.map((value) => ({ value })), awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  const text = sel => run(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
  const click = sel => run(`document.querySelector(${JSON.stringify(sel)})?.click()`);
  const coach = '!!document.querySelector("[data-first-chat-coach]")';
  const composerText = '(document.querySelector("[data-clean-start] [contenteditable], [data-clean-start] textarea")?.textContent || document.querySelector("[data-clean-start] textarea")?.value || "")';
  try {
    await win.loadURL('about:blank');
    win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Page.enable');
    await win.webContents.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('nekko.commandWall', JSON.stringify({ root: { id: 'intro-pane', kind: 'chat', refId: 'd' }, hero: 'd', watermark: 1, zonesIntro: true, autoAdd: false, layout: { mode: 'focus' }, dock: { show: false }, agentPanel: { show: false } }));` });
    await win.loadFile(path.join(out, 'index.html'));
    await until('!!document.querySelector("[data-clean-start] .clean-start")', 'the new-chat screen');
    // The fixture turns contextual tips off and marks the intro seen; the coach line follows them, so turn them on (and say what setup heard).
    await run("window.nekko.updateSettings({ showTips: true, firstPromptIntroSeen: false, userName: 'Sam', uses: ['design', 'code'] }).then((settings) => layoutFixture.store.setState({ settings }))");
    if (before) { await sleep(2500); await shot('new-chat'); report.success = true; return; }

    // NEKKO_FRAMES=1: the entrance as frames (for a short recording): seek the finite animations to each time and capture.
    if (process.env.NEKKO_FRAMES) {
      await until('!!document.querySelector("[data-first-chat-coach]")', 'the coach line');
      for (let i = 0; i < 24; i++) {
        await run(`document.getAnimations().forEach((a) => { try { if (a.effect.getComputedTiming().iterations !== Infinity) { a.pause(); a.currentTime = ${i * 40}; } } catch {} })`);
        win.webContents.invalidate(); await sleep(250);
        const f = path.join(out, `frame-${String(i).padStart(3, '0')}.png`); fs.writeFileSync(f, (await win.capturePage(undefined, { stayHidden: true })).toPNG()); report.captures.push(f);
      }
      report.success = true; return;
    }
    // 1. The first chat: greeting, three starters, the coach line.
    await until('!!document.querySelector("[data-first-chat-starters]")', 'the starters');
    await until(coach, 'the coach line');
    await sleep(1200);
    report.checks.geometry = await run(`['[data-clean-start-greeting]','[data-first-chat-starters]','[data-first-chat-coach]','[data-first-chat-starters] button'].map((q) => { const e = document.querySelector(q); if (!e) return [q]; const r = e.getBoundingClientRect(); const c = getComputedStyle(e); return [q, Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height), c.opacity, c.display]; })`);
    await shot('first-chat');
    report.checks.greeting = await text('[data-clean-start-greeting] h2');
    report.checks.starters = await run('[...document.querySelectorAll("[data-first-chat-starters] button")].map((b) => b.textContent)');
    report.checks.coach = await text('[data-first-chat-coach]');

    // 2. A starter types itself into the box and does not send.
    await click('[data-first-chat-starters] button:nth-child(2)');
    await until(`${composerText}.length > 0`, 'the starter to land in the box');
    report.checks.typed = await run(composerText);
    report.checks.pressed = await run('document.querySelector("[data-first-chat-starters] button[aria-pressed=true]")?.textContent');
    await shot('starter-picked');

    // 3. Dismissing the coach saves the flag, keeps the starters, and it stays gone.
    await click('[data-first-chat-coach] button');
    await until(`!(${coach})`, 'the coach to close');
    await until('!!layoutFixture.store.getState().settings?.firstPromptIntroSeen', 'the saved flag to reach the store');
    report.checks.seenAfterDismiss = await run('layoutFixture.bridge.getSettings().then((s) => !!s.firstPromptIntroSeen)');
    report.checks.startersKept = await run('!!document.querySelector("[data-first-chat-starters]")');
    await shot('after-dismiss');
    await run('layoutFixture.store.getState().refreshSessions()');
    await sleep(1500);
    report.checks.staysClosed = !(await run(coach));

    report.bounds = win.getBounds(); report.hidden = !win.isVisible(); report.focused = win.isFocused();
    if (!report.hidden || report.focused) throw Error('Isolation invariant failed');
    const c = report.checks;
    report.success = c.greeting?.startsWith('What should we work on') && c.starters?.length === 3 && /Your turn\./.test(c.coach || '') && !!c.typed && !!c.pressed && c.seenAfterDismiss && c.startersKept && c.staysClosed;
  } catch (e) { report.errors.push(String(e.stack || e)); report.success = false; }
  finally {
    fs.writeFileSync(path.join(out, 'intro-report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2)); win.destroy(); app.exit(report.success ? 0 : 1);
  }
});
