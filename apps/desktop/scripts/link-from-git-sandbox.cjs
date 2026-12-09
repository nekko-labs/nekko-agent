// Full-App Library journey for #4465: a chat in /code (the parent of many repos) links a design that exists
// only on origin/main of a repo one level inside, because the worktree that made it was removed and the repo's
// checkout is behind. The engine's repo:locate is stubbed here (it is tested against real repos in
// crates/nekko-workspace/tests/locate.rs); this checks what the app does with each answer: the design opens
// with its "from" line and read only, a second link that is nowhere says what was checked, and the search never
// runs until a link is opened. Synthetic bridge, isolated profile, no network or OS input.
// NEKKO_LINK_THEME=light|dark picks the theme. NEKKO_LIBRARY_BASELINE=1 captures an unchanged checkout without checks.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
const baseline = process.env.NEKKO_LIBRARY_BASELINE === '1';
const theme = process.env.NEKKO_LINK_THEME === 'light' ? 'light' : 'dark';
const js = (v) => JSON.stringify(v).replace(new RegExp('[<>/' + String.fromCharCode(0x2028, 0x2029) + ']', 'g'), (c) => String.fromCharCode(92) + 'u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const report = { checks: {}, errors: [], captures: [] };

const MISSING = '/code/nekko-designs/billing-storyboards-design.html';
const NOWHERE = '/code/nekko-designs/old-ghost-design.html';
const GIT_COPY = '/data/linked-files/ab12cd34ef56/0123456789ab/nekko-designs/billing-storyboards-design.html';
const DISK = {
  '/code': [{ name: 'nekko-agent', path: '/code/nekko-agent', dir: true }, { name: 'notes.txt', path: '/code/notes.txt', dir: false }],
  '/code/nekko-agent': [{ name: 'apps', path: '/code/nekko-agent/apps', dir: true }],
  '/data/linked-files/ab12cd34ef56/0123456789ab/nekko-designs': [{ name: 'billing-storyboards-design.html', path: GIT_COPY, dir: false }],
};
const tool = (name, input) => ({ id: name + JSON.stringify(input), name, input, executedBy: 'claude-code' });
const CHAT = { title: 'Billing storyboards', messages: [
  { role: 'user', content: 'Storyboard the billing flow.' },
  { role: 'assistant', content: '', toolCalls: [tool('Write', { file_path: MISSING, content: '<!doctype html>' }), tool('Write', { file_path: NOWHERE, content: '<!doctype html>' })] },
  { role: 'assistant', content: 'Done. The storyboards are in `nekko-designs/billing-storyboards-design.html`.' },
] };

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ width: 1440, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); });
  win.on('focus', () => report.errors.push('Window took focus'));
  const run = source => win.webContents.executeJavaScript(source);
  const check = async (source, label) => { if (baseline) return; const ok = await run(source); report.checks[label] = ok; if (!ok) throw Error(label); };
  const shot = async name => { const file = path.join(out, `${name}-${theme}.png`); fs.writeFileSync(file, (await win.capturePage(undefined, { stayHidden: true })).toPNG()); report.captures.push(file); };
  const rows = `[...document.querySelectorAll('[data-artifact-kind="design"] [data-artifact-row]')]`;
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 80 && !await run('!!window.layoutFixture'); i++) await sleep(100);
    await sleep(500);
    await run(`(() => {
      document.querySelector('.zones-intro button[aria-label="Close"]')?.click();
      localStorage.setItem('nekko.libraryIntroSeen', '1');
      localStorage.removeItem('nekko.libraryLayout'); localStorage.removeItem('nekko.libraryCollapsed');
      const f = layoutFixture, chat = ${js(CHAT)}, disk = ${js(DISK)}, now = Date.now();
      const s = f.records[0];
      s.title = chat.title; s.workspaceId = 'w1';
      s.messages = chat.messages.map((m, i) => ({ id: s.id + i, createdAt: now - 60000 * (9 - i), ...m }));
      s.updatedAt = now; f.putCachedSession(s);
      f.asked = [];
      f.bridge.listDir = async (p) => { if (disk[p]) return disk[p]; throw new Error('ENOENT: ' + p); };
      f.bridge.listComments = async () => [];
      f.bridge.readFile = async (p) => p === ${js(GIT_COPY)}
        ? { content: '<!doctype html><title>Billing storyboards</title><body style="font:16px system-ui;padding:32px"><h1>Billing storyboards</h1><p>Synthetic design for verification.</p></body>', truncated: false, binary: false }
        : { content: '', truncated: false, binary: false };
      f.bridge.locateInRepo = async (req) => {
        f.asked.push(req);
        if (req.path === ${js(MISSING)}) return { found: true, source: 'git', path: ${js(GIT_COPY)}, label: 'From origin/main, not in this folder yet', readOnly: true, ref: 'origin/main', commit: '0123456789ab', folderFiles: 2, folderCapped: false };
        return { found: false, checked: { repos: 1, worktrees: 3, refs: 2 }, tooLarge: null };
      };
      f.store.setState({ settings: { ...f.store.getState().settings, theme: ${js(theme)}, workProfile: 'designer', workspaces: [{ id: 'w1', name: 'code', path: '/code', addedAt: now }] } }); f.store.getState().applyTheme();
      f.store.getState().refreshSessions();
      f.store.getState().setView('artifacts');
    })()`);
    await sleep(1500);
    win.setContentSize(1440, 900); await sleep(400);
    report.rows = await run(`${rows}.map(r => r.title)`);
    await check(`${rows}.length === 2`, 'both-links-listed');
    await check('layoutFixture.asked.length === 0', 'nothing-searched-until-a-link-is-opened');
    // Philip's case: the design exists only on origin/main of the repo inside the chat folder.
    await run(`${rows}.find(r => r.title.endsWith('billing-storyboards-design.html')).click()`); await sleep(1500);
    await shot('link-from-git');
    report.fromLine = await run(`document.querySelector('[data-file-from]')?.textContent ?? null`);
    await check(`/From origin\\/main, not in this folder yet/.test(document.querySelector('[data-file-from]')?.textContent ?? '')`, 'design-opens-with-the-from-line');
    await check(`/view only/.test(document.querySelector('[data-file-from]')?.textContent ?? '')`, 'from-git-is-view-only');
    await check(`!document.querySelector('[data-file-missing]')`, 'no-dead-end-for-the-design');
    await check('layoutFixture.asked.length === 1', 'one-search-for-one-click');
    // A link to a file that is nowhere: the dead end says what was checked and keeps the path.
    await run('document.querySelector("[data-library-back]")?.click()'); await sleep(600);
    await run(`${rows}.find(r => r.title.endsWith('old-ghost-design.html')).click()`); await sleep(1500);
    await shot('link-nowhere');
    report.deadEnd = await run(`document.querySelector('[data-file-missing]')?.textContent ?? null`);
    await check(`/old-ghost-design.html isn't here anymore/.test(document.querySelector('[data-file-missing]')?.textContent ?? '')`, 'dead-end-names-the-file');
    await check(`/the repo's other worktrees and its git history/.test(document.querySelector('[data-file-checked]')?.textContent ?? '')`, 'dead-end-says-what-was-checked');
    await check(`!!document.querySelector('[data-file-copy-path]')`, 'dead-end-offers-copy-path');
    if (report.errors.length) throw Error('Renderer errors: ' + report.errors.join('; '));
    report.background = { visible: win.isVisible(), focusable: win.isFocusable(), bounds: win.getBounds() };
    if (report.background.visible || report.background.focusable) throw Error('Unsafe fixture window');
  } catch (error) { report.failure = String(error.stack || error); process.exitCode = 1; }
  finally { fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); win.destroy(); app.exit(process.exitCode || 0); }
});
