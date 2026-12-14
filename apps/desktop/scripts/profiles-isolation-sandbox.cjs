// Profiles slice 3 evidence, the isolation UI (spec/platform/profiles.md):
// the one-time shared-folder prompt, the row a tool call refused at another
// profile's folder shows (with Continue in Work), and a Work chat on a wall
// whose active profile is Personal reading Work's folders and permission
// default. The daemon's answers are stubbed on the fixture's bridge. Hidden,
// off-screen, non-focusable; clicks are renderer events, never OS input;
// nothing is fetched. Launch through layout-evidence-integration.cjs with
// NEKKO_LAYOUT_SANDBOX=profiles-isolation-sandbox.cjs. On a revision without
// the isolation UI the same steps give the before shots.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { captures: [], checks: [], notes: [], errors: [] };
// Chat a (Work) beside chat b (Personal).
const wall = { layout: { mode: 'grid', cols: 2, rows: 1 }, zones: true, zonesIntro: true, autoAdd: false, watermark: Date.now(), hero: 'b', activeZone: 'pane_b',
  root: { id: 'split_fixture', dir: 'row', sizes: [0.5, 0.5], children: [{ id: 'pane_a', kind: 'chat', refId: 'a', zone: 'Zone 1' }, { id: 'pane_b', kind: 'chat', refId: 'b', zone: 'Zone 2' }] } };
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const minX = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x)), minY = Math.min(...screen.getAllDisplays().map((d) => d.bounds.y));
  const win = new BrowserWindow({ width: 1440, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: minX - 1700, y: minY - 1100, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  // A hidden window repaints only when asked: invalidate, then let a frame land, or the capture is stale.
  const shot = async (name, rect) => {
    await run('document.getAnimations().forEach(a => { try { a.finish(); } catch { a.cancel(); } }), true');
    for (let i = 0; i < 5; i++) { win.webContents.invalidate(); await sleep(60); await win.capturePage({ x: 0, y: 0, width: 4, height: 4 }, { stayHidden: true, stayAwake: false }); }
    const f = path.join(out, name + '.png'); fs.writeFileSync(f, (await win.capturePage(rect ?? full, { stayHidden: true, stayAwake: false })).toPNG()); report.captures.push(f); };
  const soft = async (name, expr) => { if (await run(expr)) report.checks.push(name); else report.notes.push('not on this revision: ' + name); };
  const click = (expr) => run(`(() => { const e = ${expr}; if (!e) return false; e.click(); return true; })()`);
  // A string reaches the page as base64 and is decoded there, so no text is ever spliced into code.
  const lit = (v) => `new TextDecoder().decode(Uint8Array.from(atob('${Buffer.from(String(v), 'utf8').toString('base64')}'), (c) => c.charCodeAt(0)))`;
  const byText = (scope, text) => `[...document.querySelectorAll(${lit(scope)})].find(b => b.textContent.trim().startsWith(${lit(text)}))`;
  let full = { x: 0, y: 0, width: 1440, height: 900 };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 60 && !(await run('!!window.layoutFixture')); i++) await sleep(200);
    await run(`localStorage.setItem('nekko.commandWall', ${lit(JSON.stringify(wall))}); localStorage.setItem('fixture.commandWall', ${lit(JSON.stringify(wall))}); location.reload()`);
    for (let i = 0; i < 60 && !(await run('!!window.layoutFixture && !!document.querySelector("[data-command-wall]")')); i++) await sleep(200);
    full = { x: 0, y: 0, width: await run('innerWidth'), height: await run('innerHeight') };
    await run("(() => { const s = document.createElement('style'); s.textContent = '*,*::before,*::after{transition:none!important;animation:none!important}'; document.head.append(s); return true; })()");
    await run(`(() => {
      const f = window.layoutFixture;
      const t = Date.now() - 600e3;
      const profiles = [
        { id: 'p_personal', name: 'Personal', color: 0, icon: { kind: 'cat', id: 'lucide' }, createdAt: 1 },
        { id: 'p_work', name: 'Work', color: 3, icon: { kind: 'cat', id: 'griddy-icons-filled' }, createdAt: 2 },
      ];
      const folder = (id, name, p) => ({ id, name, path: p, addedAt: 1 });
      // Personal (active) and Work keep their own folders and permission default.
      Object.assign(f.settings, { experimental: { ...f.settings.experimental, profiles: true }, profiles, activeProfileId: 'p_personal',
        workspaces: [folder('w_notes', 'home-notes', 'D:/home-notes')], defaultChatMode: 'guardrails' });
      const work = { ...f.settings, workspaces: [folder('w_site', 'client-site', 'D:/clients/acme-site'), folder('w_brand', 'brand-kit', 'D:/clients/brand-kit')], defaultChatMode: 'ask' };
      window.__calls = [];
      Object.assign(f.bridge, {
        getSettings: async (scope) => (scope && scope.profileId === 'p_work' ? work : f.settings),
        profilesList: async () => ({ profiles, activeProfileId: 'p_personal', isolated: true, legacyProfileId: 'p_personal' }),
        profilesSharedFolders: async () => [{ workspaceId: 'w_repo', name: 'nekko-agent', path: 'C:/Users/me/code/nekko-agent', profiles: ['p_personal', 'p_work'] }],
        profilesResolveSharedFolder: async (id, share) => { window.__calls.push(['resolve', id, share]); return true; },
        moveSessions: async (ids, profileId) => { window.__calls.push(['move', ids, profileId]); for (const r of f.records) if (ids.includes(r.id)) r.profileId = profileId; return { profileId, moved: [] }; },
      });
      const a = f.records.find((r) => r.id === 'a'), b = f.records.find((r) => r.id === 'b');
      a.profileId = 'p_work'; a.workspaceId = 'w_site'; a.title = 'Acme launch checklist';
      b.profileId = 'p_personal'; b.title = 'Weekend plans';
      // Chat b (Personal) reached into Work's folder; the model read only the generic refusal.
      const refusal = 'Could not read \`D:/clients/acme-site/plan.md\`: it is outside what this chat may use.';
      b.messages = [
        { id: 'm1', role: 'user', content: 'Summarise D:/clients/acme-site/plan.md for me', createdAt: t },
        { id: 'm2', role: 'assistant', content: '', toolCalls: [{ id: 'call1', name: 'read_file', input: { path: 'D:/clients/acme-site/plan.md' } }], createdAt: t + 1000 },
        { id: 'm3', role: 'tool', content: '', toolResult: { toolCallId: 'call1', output: refusal, isError: true, otherProfile: { profileId: 'p_work', root: 'D:/clients/acme-site' } }, createdAt: t + 2000 },
        { id: 'm4', role: 'assistant', content: 'I could not open that file: it is outside what this chat may use. If you can paste the parts you need, I can summarise them.', createdAt: t + 3000 },
      ];
      for (const r of f.records) f.putCachedSession(r);
      const sessions = f.store.getState().sessions.map((s) => ({ ...s, profileId: f.records.find((r) => r.id === s.id)?.profileId ?? s.profileId, workspaceId: f.records.find((r) => r.id === s.id)?.workspaceId, title: f.records.find((r) => r.id === s.id)?.title ?? s.title }));
      f.store.setState({ settings: { ...f.settings }, sessions });
      return true;
    })()`);
    await sleep(1800);

    // 1. Asked once: which profile keeps a folder both used.
    await soft('the shared-folder prompt asks about each folder', "!!document.querySelector('[data-shared-folders-prompt] [data-shared-folder=w_repo]')");
    await shot('shared-folders-prompt');
    if (await click(byText('[data-shared-folders-prompt] button', 'Keep in Personal'))) {
      await sleep(500);
      report.resolved = await run('window.__calls.filter(c => c[0] === "resolve")');
      await soft('Keep in Personal answers profiles:resolveSharedFolder(w_repo, false) and the prompt closes', "JSON.stringify(window.__calls.filter(c => c[0] === 'resolve')) === JSON.stringify([['resolve', 'w_repo', false]]) && !document.querySelector('[data-shared-folders-prompt]')");
    }
    // Whatever is still open (before: nothing) goes.
    await run("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))"); await sleep(300);

    // 2. The refusal row in the Personal chat.
    for (let i = 0; i < 20 && !(await run("!!document.querySelector('[data-grid-cell=\"chat:b\"] [data-activity-group]')")); i++) await sleep(200);
    await soft('the refused call shows whose folder it is', "(document.querySelector('[data-grid-cell=\"chat:b\"] [data-other-profile-row=p_work]')?.textContent ?? '').includes('That folder is in your Work profile.')");
    await soft("the model's reply in that chat never names Work", "![...document.querySelectorAll('[data-grid-cell=\"chat:b\"] .markdown, [data-grid-cell=\"chat:b\"] [data-message-role=assistant]')].some(e => e.textContent.includes('Work'))");
    const cell = await run("(() => { const r = document.querySelector('[data-grid-cell=\"chat:b\"]')?.getBoundingClientRect(); return r ? { x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(r.width), height: Math.ceil(r.height) } : null; })()");
    await shot('refusal-row', cell ?? full);
    if (await click("document.querySelector('[data-grid-cell=\"chat:b\"] [data-continue-in-profile]')")) {
      await sleep(1200);
      report.continued = await run('window.__calls.filter(c => c[0] === "move")');
      report.seed = await run('window.layoutFixture.store.getState().composerSeed');
      await soft('Continue in Work makes a new Work chat with the request waiting, and leaves the chat where it was', "(() => { const m = window.__calls.filter(c => c[0] === 'move'); const seed = window.layoutFixture.store.getState().composerSeed; return m.length === 1 && m[0][2] === 'p_work' && m[0][1][0] !== 'b' && (!seed || seed.text === 'Summarise D:/clients/acme-site/plan.md for me') && window.layoutFixture.records.find(r => r.id === 'b').profileId === 'p_personal'; })()");
      await shot('continue-in-work');
    }

    // 3. The Work chat reads Work's settings while Personal is active.
    await run(`(() => { localStorage.setItem('nekko.commandWall', ${lit(JSON.stringify(wall))}); return true; })()`);
    await run("window.layoutFixture.store.getState().focusChatOnWall?.('a', { keepLayout: true })"); await sleep(900);
    const opened = await click("[...document.querySelectorAll('button[aria-haspopup=menu]')].find(b => /^(Primary folder|Environment)/.test(b.getAttribute('aria-label') ?? ''))");
    await sleep(600);
    report.folderMenu = await run("document.querySelector('[role=menu][aria-label=Environment]')?.textContent ?? null");
    await soft("the Work chat lists Work's folders, not Personal's", "(() => { const t = document.querySelector('[role=menu][aria-label=Environment]')?.textContent ?? ''; return t.includes('client-site') && !t.includes('home-notes'); })()");
    await soft('folders for a Work chat are added in Work', "!!document.querySelector('[role=menu][aria-label=Environment] [data-folder-add-hint]')");
    if (!opened) report.notes.push('no folder control found');
    await shot('work-chat-folders');
  } catch (e) { report.failed = true; report.errors.push(String((e && e.stack) || e)); }
  report.window = { visible: win.isVisible(), focused: win.isFocused() };
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ checks: report.checks, notes: report.notes, failed: report.failed, resolved: report.resolved, continued: report.continued, seed: report.seed, folderMenu: report.folderMenu, window: report.window }, null, 2));
  app.exit(report.captures.length && !report.failed ? 0 : 1);
});
