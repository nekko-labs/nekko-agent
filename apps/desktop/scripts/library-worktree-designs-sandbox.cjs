// Library lists the designs a repo's live git worktrees add (#4177): a branch's new design and its `-v2`
// of a main design show while the branch is open, and main's designs are not listed once per worktree.
// Synthetic bridge, isolated profile, no network or OS input. NEKKO_LIBRARY_BASELINE=1 captures the same
// data on an unchanged checkout (via NEKKO_TEST_SOURCE) without the checks.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
const baseline = process.env.NEKKO_LIBRARY_BASELINE === '1';
const js = (v) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const report = { checks: {}, errors: [], captures: [], listed: [] };

const files = (dir, names) => names.map((n) => ({ name: n, path: `${dir}/${n}`, dir: !n.endsWith('.html') }));
const DISK = {
  '/work': files('/work', ['nekko-designs', '.worktrees', '.claude']),
  '/work/nekko-designs': files('/work/nekko-designs', ['header-design.html', 'onboarding.html']),
  '/work/.worktrees': files('/work/.worktrees', ['mobile-header', 'untouched']),
  // Each worktree is a whole checkout, so main's designs are in it too.
  '/work/.worktrees/mobile-header/nekko-designs': files('/work/.worktrees/mobile-header/nekko-designs', ['header-design.html', 'header-design-v2.html', 'onboarding.html', 'pricing-design.html']),
  '/work/.worktrees/untouched/nekko-designs': files('/work/.worktrees/untouched/nekko-designs', ['header-design.html', 'onboarding.html']),
  '/work/.claude': files('/work/.claude', ['worktrees']),
  '/work/.claude/worktrees': files('/work/.claude/worktrees', ['quick-fix']),
  '/work/.claude/worktrees/quick-fix/nekko-designs': files('/work/.claude/worktrees/quick-fix/nekko-designs', ['banner-design.html']),
};

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ width: 1440, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); });
  win.on('focus', () => report.errors.push('Window took focus'));
  const run = source => win.webContents.executeJavaScript(source);
  const check = async (source, label) => { if (baseline) return; const ok = await run(source); report.checks[label] = ok; if (!ok) throw Error(label); };
  const shot = async name => { const file = path.join(out, `${name}.png`); fs.writeFileSync(file, (await win.capturePage(undefined, { stayHidden: true })).toPNG()); report.captures.push(file); };
  const radio = (group, name) => run(`(() => { const g = [...document.querySelectorAll('[role="radiogroup"]')].find(g => g.getAttribute('aria-label') === ${js(group)}); const b = [...g.querySelectorAll('[role="radio"]')].find(b => (b.getAttribute('aria-label') || b.textContent).trim().startsWith(${js(name)})); if (!b) throw Error('Missing control'); b.click(); })()`);
  const row = title => `[...document.querySelectorAll('[data-artifact-row]')].find(r => r.querySelector('span span').textContent === ${js(title)})`;
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 80 && !await run('!!window.layoutFixture'); i++) await sleep(100);
    await sleep(500);
    await run(`(() => {
      document.querySelector('.zones-intro button[aria-label="Close"]')?.click();
      localStorage.setItem('nekko.libraryIntroSeen', '1');
      localStorage.removeItem('nekko.libraryLayout'); localStorage.removeItem('nekko.libraryCollapsed');
      const f = layoutFixture, disk = ${js(DISK)}, now = Date.now();
      // No chat produced anything: every design here comes from a designs folder.
      f.records.forEach((s, n) => { s.workspaceId = 'w1'; s.messages = [{ id: s.id + 'u', role: 'user', content: 'Hello', createdAt: now - n }]; f.putCachedSession(s); });
      f.listed = [];
      f.bridge.listDir = async (p) => { f.listed.push(p); return disk[p] ?? []; };
      f.bridge.listComments = async () => [];
      f.bridge.readFile = async (p) => ({ content: '<!doctype html><title>' + p.split('/').pop() + '</title><body style="font:16px system-ui;padding:32px">Synthetic design for Library verification.</body>', truncated: false, binary: false });
      f.bridge.openPath = async p => { f.lastOpenPath = p; };
      f.store.setState({ settings: { ...f.store.getState().settings, theme: 'dark', workProfile: 'designer', workspaces: [{ id: 'w1', name: 'Shop', path: '/work', addedAt: now }] } }); f.store.getState().applyTheme();
      f.store.getState().refreshSessions();
      f.store.getState().setView('artifacts');
    })()`);
    await sleep(1200);
    await radio('Layout', 'List'); await sleep(600);
    win.setContentSize(1440, 900); await sleep(300);
    await shot('desktop-list');
    report.listed = await run(`layoutFixture.listed`);
    const designs = `[...document.querySelectorAll('[data-artifact-kind="design"] [data-artifact-row]')].map(r => r.querySelector('span span').textContent).sort()`;
    report.designs = await run(designs);
    await check(`JSON.stringify(${designs}) === ${js(JSON.stringify(['Banner design', 'Header design', 'Onboarding', 'Pricing design']))}`, 'worktree-designs-listed-once-each');
    await check(`${row('Pricing design')}.textContent.includes('Shop · mobile-header') && ${row('Banner design')}.textContent.includes('Shop · quick-fix') && ${row('Onboarding')}.textContent.includes('Shop') && !${row('Onboarding')}.textContent.includes('·')`, 'each-names-its-worktree');
    await check(`${row('Header design')}.textContent.includes('Shop · mobile-header')`, 'branch-v2-stands-for-the-design');
    await run(`${row('Header design')}.click()`); await sleep(800);
    await shot('desktop-worktree-design-preview');
    await check(`document.querySelector('[data-library-back]').parentElement.textContent.includes('/work/.worktrees/mobile-header/nekko-designs/header-design-v2.html')`, 'opens-the-worktree-file');
    await run(`document.querySelector('[data-library-back]')?.click()`); await sleep(300);
    if (report.errors.length) throw Error('Renderer errors: ' + report.errors.join('; '));
    report.background = { visible: win.isVisible(), focusable: win.isFocusable(), bounds: win.getBounds() };
    if (report.background.visible || report.background.focusable) throw Error('Unsafe fixture window');
  } catch (error) { report.failure = String(error.stack || error); process.exitCode = 1; }
  finally { fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); win.destroy(); app.exit(process.exitCode || 0); }
});
