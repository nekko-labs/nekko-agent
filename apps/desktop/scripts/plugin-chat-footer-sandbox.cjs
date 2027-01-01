// Captures plugin-chat-footer-fixture.tsx in a hidden, off-screen, non-focusable
// window (#5069). Phase "first": chat A's counter to 3, then chat B (its own
// counter, 0). Phase "second" is a restart on the same profile: chat A again,
// and the counter is still 3. Launched by plugin-chat-footer-integration.cjs.
const { app, BrowserWindow, session, protocol } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, sleep } = require('./evidence-runtime.cjs');
const out = outputDir();
useProfile(app, out);
const phase = process.env.NEKKO_CHAT_PHASE;
const report = { phase, captures: [], reads: {}, errors: [] };

// The panel's page, as a plugin's page would be: plain script, its bridge handshake, the chat store.
// It draws the look the app sends (theme mode and variables), like a real panel.
const PANEL = `<!doctype html><html data-theme="dark"><head><meta charset="utf-8"><style>
html,body{margin:0;background:var(--surface,#fff);color:var(--ink,#1b1b1b);font:14px/1.4 system-ui,sans-serif}
body{box-sizing:border-box;height:100vh;padding:14px 16px;display:flex;align-items:center;gap:20px}
.k{color:var(--ink-soft,#666);font-size:12px}
.n{font-size:28px;font-weight:600}
button{font:inherit;padding:6px 14px;border:1px solid var(--line,#ccc);background:var(--accent-soft,#eee);color:var(--ink,#111);border-radius:8px}
</style></head><body>
<div><div class="k">Chat</div><div id="chat">waiting</div></div>
<div><div class="k">Counter in this chat</div><div class="n" id="count">-</div></div>
<button id="inc" type="button">+1</button>
<script>
var port = null, chat = null, count = 0, seq = 0, waiting = {};
function call(method, params) { var id = ++seq; return new Promise(function (ok, bad) { waiting[id] = { ok: ok, bad: bad }; port.postMessage({ id: id, method: method, params: params }); }); }
function theme(t) { document.documentElement.dataset.theme = t.mode; for (var k in t.vars) document.documentElement.style.setProperty(k, t.vars[k]); }
function show() { document.getElementById('chat').textContent = chat === null ? 'no chat' : chat; document.getElementById('count').textContent = count; }
async function load() { count = chat === null ? 0 : ((await call('chatStore.get', { key: 'counter' })) || 0); show(); }
function onPort(e) {
  var m = e.data;
  if (m.type === 'theme') return theme(m.theme);
  if (m.type === 'chat') { chat = m.chatId; return load(); }
  var w = waiting[m.id]; if (!w) return; delete waiting[m.id];
  if (m.error) w.bad(m.error); else w.ok(m.result);
}
window.addEventListener('message', function (e) {
  if (!e.data || e.data.type !== 'nekko-bridge') return;
  port = e.ports[0]; port.onmessage = onPort; theme(e.data.theme);
  chat = e.data.chatId === undefined ? null : e.data.chatId; load();
});
document.getElementById('inc').onclick = async function () {
  if (chat === null) return;
  count = (await call('chatStore.get', { key: 'counter' })) || 0;
  await call('chatStore.set', { key: 'counter', value: count + 1 });
  count += 1; show();
};
</script></body></html>`;

// No file the panel can't reach: only its own page is served (the real app's nekko-mod handler is not run here).
protocol.registerSchemesAsPrivileged([{ scheme: 'nekko-mod', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

app.whenReady().then(async () => {
  protocol.handle('nekko-mod', () => new Response(PANEL, { headers: { 'content-type': 'text/html' } }));
  // Network blocked: only local files, the panel's own page and the devtools' schemes.
  session.defaultSession.webRequest.onBeforeRequest(({ url }, done) => done({ cancel: !/^(file:|data:|blob:|nekko-mod:|devtools:)/.test(url) }));
  session.defaultSession.setPermissionRequestHandler((_window, _permission, done) => done(false));
  const win = new BrowserWindow({ width: 760, height: 520, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('Unexpected focus'));
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const run = s => win.webContents.executeJavaScript(s, true);
  const panel = () => win.webContents.mainFrame.framesInSubtree.find(f => f.url.startsWith('nekko-mod://'));
  const inPanel = s => panel().executeJavaScript(s, true);
  const readPanel = async () => JSON.parse(await inPanel("JSON.stringify({ chat: document.getElementById('chat').textContent, count: document.getElementById('count').textContent })"));
  const settle = async (ms = 500) => sleep(ms);
  const shot = async (name) => {
    const file = path.join(out, `${name}.png`);
    fs.writeFileSync(file, (await win.capturePage(undefined, { stayHidden: true })).toPNG());
    report.captures.push(name);
    report.reads[name] = await readPanel();
  };
  const setTheme = async (t) => { await run(`document.documentElement.dataset.theme = '${t}'`); await settle(400); };
  const setChat = async (c) => { await run(`window.fixture.setChat('${c}')`); await settle(600); };
  const plusOne = async () => { await inPanel("document.getElementById('inc').click()"); await settle(400); };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 60 && !(await run('!!window.fixture')); i++) await sleep(150);
    // The panel loads its page and takes the handshake (its chat id shows).
    for (let i = 0; i < 80; i++) { try { if ((await readPanel()).chat !== 'waiting') break; } catch { /* the frame is not up yet */ } await sleep(150); }
    await settle(300);
    if (phase === 'first') {
      for (let i = 0; i < 3; i++) await plusOne();
      await setTheme('light'); await shot('a-light-chat-a');
      await setTheme('dark'); await shot('a-dark-chat-a');
      await setChat('chatB');
      await setTheme('light'); await shot('b-light-chat-b');
      await setTheme('dark'); await shot('b-dark-chat-b');
      // Written to disk before the app exits, so the restart reads it back.
      await session.defaultSession.flushStorageData();
    } else if (phase === 'second') {
      await setTheme('light'); await shot('c-light-chat-a-after-restart');
      await setTheme('dark'); await shot('c-dark-chat-a-after-restart');
    } else {
      throw Error('NEKKO_CHAT_PHASE must be first or second');
    }
    win.webContents.removeAllListeners('console-message');
    assertCounts(report);
  } catch (error) { report.errors.push(String(error.stack || error)); }
  fs.writeFileSync(path.join(out, `report-${phase}.json`), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  win.destroy();
  app.exit(report.errors.length ? 1 : 0);
});

function assertCounts(report) {
  const expect = phase === 'first'
    ? { 'a-light-chat-a': { chat: 'chatA', count: '3' }, 'a-dark-chat-a': { chat: 'chatA', count: '3' }, 'b-light-chat-b': { chat: 'chatB', count: '0' }, 'b-dark-chat-b': { chat: 'chatB', count: '0' } }
    : { 'c-light-chat-a-after-restart': { chat: 'chatA', count: '3' }, 'c-dark-chat-a-after-restart': { chat: 'chatA', count: '3' } };
  for (const [name, want] of Object.entries(expect)) {
    const got = report.reads[name];
    if (!got || got.chat !== want.chat || got.count !== want.count) report.errors.push(`${name}: expected ${JSON.stringify(want)}, read ${JSON.stringify(got)}`);
  }
}
