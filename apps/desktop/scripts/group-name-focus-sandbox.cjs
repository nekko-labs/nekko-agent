// Typing a new group's name while a chat runs shell commands: the caret must stay in
// the name field. Opens a chat's right-click Groups and Tags > Create form (or, with
// NEKKO_FOCUS_PATH=plus, the "+" menu's New group), types, then streams a live shell
// tool call into an open chat and reports where focus is after each event.
// Synthetic chats only; hidden, off-screen, non-focusable, isolated profile. Launch
// through layout-evidence-integration.cjs with NEKKO_LAYOUT_SANDBOX=group-name-focus-sandbox.cjs.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
app.disableHardwareAcceleration();
const sleep = ms => new Promise(r => setTimeout(r, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((r, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(r.url) }));
  session.defaultSession.setPermissionRequestHandler((_c, _p, done) => done(false));
  const report = { steps: [], errors: [] };
  const win = new BrowserWindow({ width: 1280, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: Math.min(...screen.getAllDisplays().map(d => d.bounds.x)) - 3000, y: -2000, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('Fixture took focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message.slice(0, 200)); });
  const run = js => win.webContents.executeJavaScript(js, true);
  const where = () => run(`(() => { const a = document.activeElement; if (!a) return 'none'; const d = a.getAttribute('aria-label') || a.getAttribute('placeholder') || a.className?.toString?.().slice(0, 60) || ''; return a.tagName + ' ' + d; })()`);
  const step = async (name) => { await sleep(500); report.steps.push({ name, focus: await where() }); };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await sleep(1600);
    await run(`(() => {
      const f = layoutFixture, s = f.records[0];
      s.messages = [{ id: 'u1', role: 'user', content: 'Watch the PR checks.', createdAt: Date.now() - 5000 }];
      f.putCachedSession(s); f.store.getState().setView('chat'); f.store.getState().openChatPane(s.id);
      window.__sid = s.id;
    })()`);
    await sleep(1500);
    await run(`document.querySelector('.zones-intro button[aria-label="Close"]')?.click()`);
    await sleep(800);
    await step('chat open');
    const typeName = async (sel) => {
      await run(`document.querySelector(${JSON.stringify(sel)}).focus()`);
      await run(`(() => { const i = document.activeElement; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'Releases'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    };
    const nameField = 'input[aria-label="Group name (optional)"]';
    if (process.env.NEKKO_FOCUS_PATH === 'plus') {
      // The "+" menu's New group, opened by hover.
      const r = await run(`(() => { const b = document.querySelector('[aria-label="New agent"]').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
      win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(r.x), y: Math.round(r.y) });
      await run(`document.querySelector('[aria-label="New agent"]').dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }))`);
      await sleep(500);
      await run(`document.querySelector('[data-new-group-row]').click()`);
    } else {
      // A chat's right-click menu: Groups and Tags, then Create.
      await run(`(() => { const e = document.querySelector('[data-archive-row]'); const r = e.getBoundingClientRect(); e.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.x + 40, clientY: r.y + r.height / 2 })); })()`);
      await sleep(400);
      await run(`(() => { const b = [...document.querySelectorAll('[role=menu].context-menu button, [role=menu].context-menu [role=menuitem]')].find(x => x.textContent.trim() === 'Groups and Tags'); if (!b) throw Error('no Groups and Tags'); b.click(); })()`);
      await sleep(500);
      await run(`document.querySelector('[data-picker-create]').click()`);
    }
    await sleep(500);
    await typeName(nameField);
    await step('typing the group name');
    const events = [
      ['text', `{ type: 'text', sessionId: S, delta: 'Checking the PR. ' }`],
      ['tool_call bash', `{ type: 'tool_call', sessionId: S, call: { id: 'c1', name: 'bash', input: { command: 'gh pr checks 1187' } } }`],
      ['tool_output_chunk', `{ type: 'tool_output_chunk', sessionId: S, toolCallId: 'c1', chunk: 'build\\tpending\\r\\n' }`],
      ['tool_output_chunk 2', `{ type: 'tool_output_chunk', sessionId: S, toolCallId: 'c1', chunk: 'gate\\tpass\\r\\n' }`],
      ['tool_result', `{ type: 'tool_result', sessionId: S, result: { toolCallId: 'c1', output: 'build\\tpending\\ngate\\tpass' } }`],
      ['session_meta', `{ type: 'session_meta', sessionId: S }`],
      ['usage', `{ type: 'usage', sessionId: S, inputTokens: 1200, outputTokens: 18, outputMs: 900 }`],
      ['text 2', `{ type: 'text', sessionId: S, delta: 'Still pending.' }`],
      ['done', `{ type: 'done', sessionId: S }`],
    ];
    for (const [name, ev] of events) {
      await run(`(() => { const S = window.__sid; layoutFixture.emitAgent(${ev}); })()`);
      await step(name);
    }
    report.formStillOpen = await run(`!!document.querySelector(${JSON.stringify(nameField)})`);
    report.nameKept = await run(`document.querySelector(${JSON.stringify(nameField)})?.value ?? null`);
    fs.writeFileSync(path.join(out, 'end.png'), (await win.capturePage(undefined, { stayHidden: true, stayAwake: false })).toPNG());
  } catch (e) {
    report.errors.push(String(e && e.stack || e));
  }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  app.exit(0);
});
