// Hidden, non-focusable, off-screen window; no network.
// Verifies that Shift+Enter in the MarkdownEditor keeps the caret visible
// rather than jumping to the bottom of the editor's scroll area.
// Launch via chat-search-integration.cjs:
//   NEKKO_FIXTURE=composer-newline-scroll-fixture.tsx
//   NEKKO_SANDBOX=composer-newline-scroll-sandbox.cjs
//   node apps/desktop/scripts/chat-search-integration.cjs
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through chat-search-integration.cjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dir = path.join(out, 'scroll-check');
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
app.setPath('userData', path.join(dir, 'profile'));
app.setPath('sessionData', path.join(dir, 'profile'));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((r, done) => done({ cancel: !/^(file:|data:|blob:)/.test(r.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const left = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x));
  const win = new BrowserWindow({
    width: 800, height: 600, useContentSize: true, show: false, focusable: false, skipTaskbar: true,
    x: left - 3000, y: -2000,
    webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  const report = { checks: [], errors: [], measures: {} };
  win.on('focus', () => report.errors.push('Fixture took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(String(e.message).slice(0, 300)); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const check = (name, ok) => { report.checks.push({ name, passed: !!ok }); };
  // Send Shift+Enter via input events (not OS input).
  const shiftEnter = async () => {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return', modifiers: ['shift'] });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return', modifiers: ['shift'] });
    // Wait for the rAF-scheduled revealEditorCaret to run.
    await sleep(300);
  };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    win.showInactive();
    await win.webContents.executeJavaScript('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))', true);
    await sleep(800);
    // Verify the fixture loaded.
    const loaded = await run('typeof window.composerScrollFixture === "object"');
    check('fixture-loaded', loaded);
    if (!loaded) throw new Error('Fixture helpers not found');
    // Constrain the editor to 100px so the 30-line draft overflows and the
    // editor has its own scrollbar -- matching what composerSizing does in the
    // real app. This is needed for scrollTop to change at all.
    await run('(()=>{const e=document.querySelector("[contenteditable]");if(e){e.style.height="100px";e.style.overflowY="auto";}})()');
    await sleep(100);

    // --- Test 1: Shift+Enter near the top should NOT jump to the bottom ---
    // Place the caret at character offset 6 (line 1 of 30), scrollTop reset to 0.
    const topPlaced = await run('window.composerScrollFixture.placeCaret(6)');
    check('caret-placed-at-top', topPlaced);
    await sleep(100);
    const beforeTop = await run('window.composerScrollFixture.scrollTop()');
    const scrollH = await run('window.composerScrollFixture.scrollHeight()');
    report.measures.topBefore = beforeTop;
    report.measures.scrollHeight = scrollH;
    await shiftEnter();
    const afterTop = await run('window.composerScrollFixture.scrollTop()');
    report.measures.topAfter = afterTop;
    // scrollTop must stay near 0 (less than half the scroll height).
    const didNotJump = afterTop < Math.max(1, scrollH * 0.5);
    check('shift-enter-at-top-stays-near-top', didNotJump);

    // --- Test 2: Shift+Enter at the bottom should scroll to show the new line ---
    const bottomPlaced = await run('window.composerScrollFixture.placeCaretAtBottom()');
    check('caret-placed-at-bottom', bottomPlaced);
    await sleep(100);
    const scrollH2 = await run('window.composerScrollFixture.scrollHeight()');
    report.measures.scrollHeightBeforeBottom = scrollH2;
    await shiftEnter();
    const afterBottom = await run('window.composerScrollFixture.scrollTop()');
    const scrollH3 = await run('window.composerScrollFixture.scrollHeight()');
    const clientH = await run('window.composerScrollFixture.clientHeight()');
    report.measures.bottomAfter = afterBottom;
    report.measures.scrollHeightAfterBottom = scrollH3;
    report.measures.clientHeight = clientH;
    // After inserting a new line at the bottom the scroll area grew. The view
    // should be near the new bottom (within 5px of scrollHeight - clientHeight).
    const newBottomVisible = afterBottom >= scrollH3 - clientH - 5;
    check('shift-enter-at-bottom-scrolls-to-show-new-line', newBottomVisible);

    // --- Test 3: Shift+Enter in the middle should not jump to the bottom ---
    const midOffset = await run('Math.floor(document.querySelector("[contenteditable]").textContent.length / 2)');
    await run('window.composerScrollFixture.placeCaret(' + midOffset + ')');
    await sleep(100);
    const scrollHMid = await run('window.composerScrollFixture.scrollHeight()');
    report.measures.midOffset = midOffset;
    await shiftEnter();
    const afterMid = await run('window.composerScrollFixture.scrollTop()');
    report.measures.midAfter = afterMid;
    const midDidNotJump = afterMid < Math.max(1, scrollHMid * 0.5);
    check('shift-enter-in-middle-stays-near-caret', midDidNotJump);

    report.background = { focused: win.isFocused(), bounds: win.getBounds() };
  } catch (e) {
    report.errors.push(String(e));
  }
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
  const passed = report.checks.every((c) => c.passed) && report.errors.length === 0;
  console.log(JSON.stringify(report, null, 2));
  app.exit(passed ? 0 : 1);
}).catch((e) => { console.error(e); app.exit(1); });
