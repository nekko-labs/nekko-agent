// Captures notes-plugin-fixture.tsx in a hidden, off-screen, non-focusable window.
// The Notes plugin's own pages (plugins/notes) are served through nekko-mod:// as
// the app serves them, and nothing else is reachable: network is blocked.
// Captures: chat A (three notes) and chat B (empty) in light and dark, and the
// plugin switched off (the strip is gone). Launched by notes-plugin-integration.cjs.
const { app, BrowserWindow, session, protocol } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, sleep } = require('./evidence-runtime.cjs');
const out = outputDir();
useProfile(app, out);
const pluginRoot = path.resolve(__dirname, '../../../plugins/notes');
const report = { captures: [], reads: {}, errors: [] };
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

protocol.registerSchemesAsPrivileged([{ scheme: 'nekko-mod', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

app.whenReady().then(async () => {
  protocol.handle('nekko-mod', (request) => {
    const url = new URL(request.url);
    const file = path.normalize(path.join(pluginRoot, decodeURIComponent(url.pathname)));
    if (url.host !== 'nekko.notes' || !file.startsWith(pluginRoot + path.sep) || !fs.existsSync(file)) {
      return new Response('not found', { status: 404 });
    }
    return new Response(fs.readFileSync(file), { headers: { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' } });
  });
  // Network blocked: only local files, the plugin's own pages and the devtools' schemes.
  session.defaultSession.webRequest.onBeforeRequest(({ url }, done) => done({ cancel: !/^(file:|data:|blob:|nekko-mod:|devtools:)/.test(url) }));
  session.defaultSession.setPermissionRequestHandler((_window, _permission, done) => done(false));
  const win = new BrowserWindow({ width: 760, height: 520, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('Unexpected focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const panel = () => win.webContents.mainFrame.framesInSubtree.find((f) => f.url.startsWith('nekko-mod://'));
  const inPanel = (s) => panel().executeJavaScript(s, true);
  const readPanel = async () => {
    if (!panel()) return { frame: false };
    return JSON.parse(await inPanel(`JSON.stringify({
      frame: true,
      count: document.getElementById('count')?.textContent ?? null,
      message: document.getElementById('message')?.hidden === false ? document.getElementById('message').textContent : '',
      rows: document.querySelectorAll('li').length,
      empty: [...document.querySelectorAll('p.empty')].map((p) => p.textContent)
    })`));
  };
  const settle = (ms = 500) => sleep(ms);
  const shot = async (name) => {
    const file = path.join(out, `${name}.png`);
    fs.writeFileSync(file, (await win.capturePage(undefined, { stayHidden: true })).toPNG());
    report.captures.push(name);
    report.reads[name] = await readPanel();
  };
  const setTheme = async (t) => { await run(`document.documentElement.dataset.theme = '${t}'`); await settle(400); };
  const setChat = async (c) => { await run(`window.fixture.setChat('${c}')`); await settle(700); };
  const setOn = async (on) => { await run(`window.fixture.setOn(${on})`); await settle(700); };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 60 && !(await run('!!window.fixture')); i++) await sleep(150);
    // The panel loads its page and reads the chat's notes (the count shows).
    for (let i = 0; i < 80; i++) { try { if ((await readPanel()).count) break; } catch { /* the frame is not up yet */ } await sleep(150); }
    await settle(300);
    await setTheme('light'); await shot('a-light-chat-a-three-notes');
    await setTheme('dark'); await shot('a-dark-chat-a-three-notes');
    await setChat('chatB');
    await setTheme('light'); await shot('b-light-chat-b-empty');
    await setTheme('dark'); await shot('b-dark-chat-b-empty');
    await setChat('chatA');
    await setOn(false);
    await setTheme('light'); await shot('c-light-plugin-off');
    await setTheme('dark'); await shot('c-dark-plugin-off');
    win.webContents.removeAllListeners('console-message');
    assertReads(report);
  } catch (error) { report.errors.push(String(error.stack || error)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  win.destroy();
  app.exit(report.errors.length ? 1 : 0);
});

function assertReads(report) {
  const want = {
    'a-light-chat-a-three-notes': { frame: true, count: '3 / 200', rows: 3 },
    'a-dark-chat-a-three-notes': { frame: true, count: '3 / 200', rows: 3 },
    'b-light-chat-b-empty': { frame: true, count: '0 / 200', rows: 0 },
    'b-dark-chat-b-empty': { frame: true, count: '0 / 200', rows: 0 },
    'c-light-plugin-off': { frame: false },
    'c-dark-plugin-off': { frame: false },
  };
  for (const [name, expected] of Object.entries(want)) {
    const got = report.reads[name] ?? {};
    for (const [k, v] of Object.entries(expected)) {
      if (got[k] !== v) report.errors.push(`${name}: expected ${k}=${JSON.stringify(v)}, read ${JSON.stringify(got)}`);
    }
  }
}
