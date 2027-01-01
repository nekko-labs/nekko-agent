// Before/after evidence for a reply's choices block (#5403): open, ticked with a note, sent and locked.
// Runs the real renderer with a stub bridge, hidden and non-focusable. No network or host data.
// NEKKO_LAYOUT_SANDBOX=reply-choices-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs
// (NEKKO_TEST_SOURCE=<main checkout> renders main for the "before" shots.)
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Use layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'reply-choices-profile'));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const report = { source: process.env.NEKKO_TEST_SOURCE || 'worktree', captures: [], metrics: {}, errors: [] };

const js = v => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const reply = [
  'The branch works. While I was in there I found four cleanups, each independent:',
  '',
  '```choices',
  'Which should I do?',
  '- [x] Remove the unused `legacyAuth` flag',
  '- Delete the old migration scripts in `db/legacy/`',
  '- Rename `fetchAll` to `listAll` across the client',
  '- Add a test for the empty-cart checkout',
  '```',
].join('\n');

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:|about:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const displays = screen.getAllDisplays();
  const win = new BrowserWindow({ width: 1440, height: 1000, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: Math.min(...displays.map(d => d.bounds.x)) - 1700, y: Math.min(...displays.map(d => d.bounds.y)) - 1200, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const run = code => win.webContents.executeJavaScript(code, true);
  win.on('focus', () => report.errors.push('Window received focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  // The reply's bubble, padded: the part of the transcript that changes.
  const replyRect = async () => run(`(() => {
    const block = document.querySelector('[data-reply-choices]') || [...document.querySelectorAll('[data-code-block]')].at(-1);
    const bubble = block?.closest('.msg-ai') || block;
    if (!bubble) return null;
    const r = bubble.getBoundingClientRect();
    const sent = [...document.querySelectorAll('.msg-user')].at(-1)?.getBoundingClientRect();
    const bottom = Math.max(r.bottom, sent && sent.top > r.top ? sent.bottom : 0);
    const x = Math.max(0, Math.floor(r.left - 24)), y = Math.max(0, Math.floor(r.top - 24));
    return { x, y, width: Math.min(innerWidth - x, Math.ceil(r.width + 48)), height: Math.min(innerHeight - y, Math.ceil(bottom - r.top + 48)) };
  })()`);
  const capture = async name => {
    if (win.isVisible() || win.isFocused()) report.errors.push(`${name}: window visible or focused`);
    win.webContents.invalidate();
    await wait(400);
    const rect = await replyRect();
    const file = path.join(out, `${name}.png`);
    fs.writeFileSync(file, (await win.capturePage(rect || undefined, { stayHidden: true })).toPNG());
    report.captures.push(file);
  };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 80 && !await run('!!window.layoutFixture && !!document.querySelector("[data-command-wall]")'); i++) await wait(100);
    await wait(500);
    await run(`(() => {
      const f = window.layoutFixture;
      const s = f.records[0];
      s.messages = [
        { id: 'u1', role: 'user', content: 'Finish the checkout branch.', createdAt: Date.now() - 60000 },
        { id: 'a1', role: 'assistant', content: ${js(reply)}, createdAt: Date.now() - 30000 },
      ];
      f.putCachedSession(s);
      f.store.getState().openChatPane(s.id);
      const st = f.store.getState();
      f.store.setState({ settings: { ...st.settings, commandWall: { ...(st.settings.commandWall || {}), dock: { ...((st.settings.commandWall || {}).dock || {}), show: false } } } });
    })()`);
    await wait(500);
    // The Focused wall shows one agent: pick this chat from its list (a DOM click, not OS input).
    await run(`(() => { const hit = [...document.querySelectorAll('button,[role="button"],a,[tabindex]')].find(e => e.textContent.includes('Persist qu')); if (hit) hit.click(); return !!hit; })()`);
    for (let i = 0; i < 50 && !await run(`!!document.querySelector('[data-reply-choices], [data-code-block]')`); i++) await wait(100);
    await wait(1500);
    await win.webContents.insertCSS('*,*::before,*::after{animation:none!important;transition:none!important}');
    await wait(300);
    await win.capturePage(undefined, { stayHidden: true });
    report.metrics.drawn = await run(`document.querySelector('[data-reply-choices]')?.getAttribute('data-reply-choices') ?? 'code'`);
    for (const width of [1440, 600]) {
      win.setContentSize(width, 1000); await wait(600);
      await capture(`reply-choices-open-${width}`);
    }
    win.setContentSize(1440, 1000); await wait(400);
    if (report.metrics.drawn === 'open') {
      // Tick the third, keep the recommended first, and add a note (DOM events, not OS input).
      await run(`document.querySelectorAll('[data-reply-choices] input[type=checkbox]')[2].click()`);
      await run(`(() => { const n = document.querySelector('[data-reply-choices-note-field]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(n, 'keep the migration scripts until after the 2.4 release'); n.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await wait(300);
      await capture('reply-choices-picked-1440');
      win.setContentSize(600, 1000); await wait(600);
      await capture('reply-choices-picked-600');
      win.setContentSize(1440, 1000); await wait(400);
      await run(`document.querySelector('[data-reply-choices-send]').click()`);
      for (let i = 0; i < 30 && !await run('!!window.layoutFixture.lastSend'); i++) await wait(100);
      report.metrics.sent = await run('window.layoutFixture.lastSend?.text ?? null');
      report.metrics.locked = await run(`document.querySelector('[data-reply-choices]')?.getAttribute('data-reply-choices')`);
      // The transcript as it reads once the message is saved: the block locks from it.
      await run(`(() => { const f = window.layoutFixture; const s = f.records[0]; s.messages = [...s.messages, { id: 'u2', role: 'user', content: window.layoutFixture.lastSend.text, createdAt: Date.now() }]; f.putCachedSession(s); f.store.getState().openChatPane(s.id); })()`);
      await wait(1200);
      report.metrics.picked = await run(`[...document.querySelectorAll('[data-reply-choice-picked]')].map(e => e.getAttribute('data-reply-choice-picked'))`);
      await capture('reply-choices-sent-1440');
      await run(`document.documentElement.dataset.theme = 'light'`);
      await wait(600);
      await capture('reply-choices-sent-light-1440');
    }
  } catch (e) { report.errors.push(String(e && e.stack || e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  win.destroy(); app.exit(report.captures.length >= 2 ? 0 : 1);
});
