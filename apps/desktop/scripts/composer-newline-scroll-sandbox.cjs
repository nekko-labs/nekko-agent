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

  // Send Shift+Enter via input events (not OS input, never steals focus).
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
    // real app.
    await run('(()=>{const e=document.querySelector("[contenteditable]");if(e){e.style.height="100px";e.style.overflowY="auto";}})()');
    await sleep(100);

    const clientH = await run('window.composerScrollFixture.clientHeight()');
    report.measures.clientHeight = clientH;

    // -----------------------------------------------------------------------
    // Scenario A: Shift+Enter near the top (line 1 of the draft).
    // The caret is on line 1, the editor is scrolled to the top (scrollTop=0).
    // After the key the new line is still near the top of the visible area --
    // scrollTop must stay near 0.
    // -----------------------------------------------------------------------
    const topScrollBefore = await run('window.composerScrollFixture.placeCaretAndReveal(6)');
    report.measures.A_scrollBefore = topScrollBefore;
    report.measures.A_scrollHeight = await run('window.composerScrollFixture.scrollHeight()');
    await shiftEnter();
    report.measures.A_scrollAfter = await run('window.composerScrollFixture.scrollTop()');
    report.measures.A_caretVisible = await run('window.composerScrollFixture.isCaretVisible()');
    // Check 1: caret is visible after the key press.
    check('A: caret visible after Shift+Enter at top', report.measures.A_caretVisible);
    // Check 2: scroll delta is small (at most ~one line height, not jumping to bottom).
    const A_delta = Math.abs(report.measures.A_scrollAfter - report.measures.A_scrollBefore);
    report.measures.A_delta = A_delta;
    check('A: scrollTop change is at most one line height', A_delta <= 30);

    // -----------------------------------------------------------------------
    // Scenario B: Shift+Enter in the middle of the draft (caret scrolled into view).
    // The editor is scrolled so the caret's line is in the middle of the visible
    // area. After the key the caret moves to the new line, which is still visible.
    // -----------------------------------------------------------------------
    const midOffset = await run('Math.floor(window.composerScrollFixture.textLength() / 2)');
    report.measures.B_offset = midOffset;
    const midScrollBefore = await run(`window.composerScrollFixture.placeCaretAndReveal(${midOffset})`);
    report.measures.B_scrollBefore = midScrollBefore;
    report.measures.B_scrollHeight = await run('window.composerScrollFixture.scrollHeight()');
    await shiftEnter();
    report.measures.B_scrollAfter = await run('window.composerScrollFixture.scrollTop()');
    report.measures.B_caretVisible = await run('window.composerScrollFixture.isCaretVisible()');
    // Check 3: caret is visible after the key press.
    check('B: caret visible after Shift+Enter in middle (scrolled)', report.measures.B_caretVisible);
    // Check 4: scroll delta is small (the new line fits or requires at most one
    // line height of scrolling, never jumping to the bottom of the draft).
    const B_delta = Math.abs(report.measures.B_scrollAfter - report.measures.B_scrollBefore);
    report.measures.B_delta = B_delta;
    check('B: scrollTop change is at most one line height', B_delta <= 30);

    // -----------------------------------------------------------------------
    // Scenario C: Shift+Enter on the last visible line of a mid-draft view.
    // The caret is on the line just above the penultimate line visible (so the
    // new line created by the split falls just below the bottom edge). The view
    // must scroll down by approximately one line to reveal it.
    // -----------------------------------------------------------------------
    const lastLineOff = await run('window.composerScrollFixture.lastLineOffset()');
    // Go to the second-to-last line's start (one \n before lastLineOff).
    const text = await run('(document.querySelector("[contenteditable]")||{}).textContent||""');
    const secondLastOff = Math.max(0, lastLineOff - 1);
    const secondLastActual = await run(`(()=>{const t=(document.querySelector("[contenteditable]")||{}).textContent||"";const nl=t.lastIndexOf("\\n",t.lastIndexOf("\\n",t.length-2)-1);return nl<0?0:nl+1;})()`);
    report.measures.C_offset = secondLastActual;
    const C_scrollBefore = await run(`window.composerScrollFixture.placeCaretAndReveal(${secondLastActual})`);
    report.measures.C_scrollBefore = C_scrollBefore;
    report.measures.C_scrollHeight = await run('window.composerScrollFixture.scrollHeight()');
    await shiftEnter();
    report.measures.C_scrollAfter = await run('window.composerScrollFixture.scrollTop()');
    report.measures.C_caretVisible = await run('window.composerScrollFixture.isCaretVisible()');
    // Check 5: caret is visible after the key press.
    check('C: caret visible after Shift+Enter on second-to-last line', report.measures.C_caretVisible);
    const C_delta = Math.abs(report.measures.C_scrollAfter - report.measures.C_scrollBefore);
    report.measures.C_delta = C_delta;
    check('C: scrollTop change is at most one line height', C_delta <= 30);

    // -----------------------------------------------------------------------
    // Scenario D: Shift+Enter at the very end of the draft.
    // The caret is at the last character, the editor is scrolled to the bottom.
    // After inserting a new line the view must scroll to show the new last line.
    // -----------------------------------------------------------------------
    const D_scrollBefore = await run('window.composerScrollFixture.placeCaretAtEnd()');
    report.measures.D_scrollBefore = D_scrollBefore;
    const D_scrollH = await run('window.composerScrollFixture.scrollHeight()');
    report.measures.D_scrollHeight = D_scrollH;
    await shiftEnter();
    report.measures.D_scrollAfter = await run('window.composerScrollFixture.scrollTop()');
    const D_scrollH2 = await run('window.composerScrollFixture.scrollHeight()');
    report.measures.D_scrollHeightAfter = D_scrollH2;
    report.measures.D_caretVisible = await run('window.composerScrollFixture.isCaretVisible()');
    // Check 6: caret is visible after inserting a new line at the end.
    check('D: caret visible after Shift+Enter at end of draft', report.measures.D_caretVisible);
    // Check 7: the view scrolled to near the new bottom.
    const D_nearBottom = report.measures.D_scrollAfter >= D_scrollH2 - clientH - 5;
    check('D: view scrolled to near the new bottom', D_nearBottom);

    // -----------------------------------------------------------------------
    // Scenario E: Shift+Enter on a line followed by blank lines (blank-line
    // adjustment). The caret is at the end of the first line of a draft where
    // five blank lines follow before real text. After Shift+Enter the new caret
    // is on an empty line surrounded by more blank lines. Without the blank-line
    // adjustment the editor would scroll further than needed because it would use
    // the first visible character's rect (five lines below the caret). With the
    // adjustment the scroll change must be near zero.
    // -----------------------------------------------------------------------
    const E_DRAFT = [
      'First line here',
      '', '', '', '', '', // five blank lines
      ...Array.from({ length: 24 }, (_, i) => `Line ${i + 7}: some text here`),
    ].join('\n');
    await run(`window.composerScrollFixture.setDraft(${JSON.stringify(E_DRAFT)})`);
    // Let React re-render.
    await sleep(300);
    // Place caret at the end of the first line and scroll it into view (top).
    const E_firstLineLen = 'First line here'.length;
    const E_scrollBefore = await run(`window.composerScrollFixture.placeCaretAndReveal(${E_firstLineLen})`);
    report.measures.E_scrollBefore = E_scrollBefore;
    await shiftEnter();
    report.measures.E_scrollAfter = await run('window.composerScrollFixture.scrollTop()');
    report.measures.E_caretVisible = await run('window.composerScrollFixture.isCaretVisible()');
    report.measures.E_delta = Math.abs(report.measures.E_scrollAfter - report.measures.E_scrollBefore);
    // The new line is still near the top of the visible area. Scroll change must
    // be small (at most one line height). Without the blank-line adjustment the
    // editor would scroll down several line heights toward the first text node.
    check('E: caret visible after Shift+Enter with blank lines following', report.measures.E_caretVisible);
    check('E: scrollTop does not jump past blank lines (blank-line rect adjustment)', report.measures.E_delta <= 30);

    report.background = { focused: win.isFocused(), bounds: win.getBounds() };
  } catch (e) {
    report.errors.push(String(e));
  }
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
  const passed = report.checks.every((c) => c.passed) && report.errors.length === 0;
  console.log(JSON.stringify(report, null, 2));
  app.exit(passed ? 0 : 1);
}).catch((e) => { console.error(e); app.exit(1); });
