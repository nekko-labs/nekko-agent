// Profiles slice 3 evidence, the registry (spec/platform/profiles.md): New
// profile's one-time copies, Delete profile's confirmation naming what goes, the
// profile that cannot be deleted yet, and Move to profile's Undo. The daemon's
// `profiles:*` answers are stubbed on the fixture's bridge (profiles have folders,
// Personal holds the Nekko Cloud sign-in). Hidden, off-screen, non-focusable;
// clicks are renderer events, never OS input; nothing is fetched. Launch through
// layout-evidence-integration.cjs with NEKKO_LAYOUT_SANDBOX=profiles-registry-sandbox.cjs.
// On a revision without the channels the same steps give the before shots.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { captures: [], checks: [], notes: [], errors: [] };
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const minX = Math.min(...screen.getAllDisplays().map((d) => d.bounds.x)), minY = Math.min(...screen.getAllDisplays().map((d) => d.bounds.y));
  const win = new BrowserWindow({ width: 1280, height: 800, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: minX - 1700, y: minY - 1100, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  // A hidden window repaints only when asked: invalidate, then let a frame land, or the capture is stale.
  const shot = async (name, rect) => {
    await run('document.getAnimations().forEach(a => { try { a.finish(); } catch { a.cancel(); } }), true');
    for (let i = 0; i < 5; i++) { win.webContents.invalidate(); await sleep(60); await win.capturePage({ x: 0, y: 0, width: 4, height: 4 }, { stayHidden: true, stayAwake: false }); }
    const f = path.join(out, name + '.png'); fs.writeFileSync(f, (await win.capturePage(rect, { stayHidden: true, stayAwake: false })).toPNG()); report.captures.push(f); };
  const check = async (name, expr) => { if (!(await run(expr))) throw Error('check failed: ' + name); report.checks.push(name); };
  const soft = async (name, expr) => { if (await run(expr)) report.checks.push(name); else report.notes.push('not on this revision: ' + name); };
  const click = (expr) => run(`(() => { const e = ${expr}; if (!e) return false; e.click(); return true; })()`);
  // A string reaches the page as base64 and is decoded there, so no text is ever spliced into code.
  const lit = (v) => `new TextDecoder().decode(Uint8Array.from(atob('${Buffer.from(String(v), 'utf8').toString('base64')}'), (c) => c.charCodeAt(0)))`;
  const byText = (scope, text) => `[...document.querySelectorAll(${lit(scope)})].find(b => b.textContent.trim().startsWith(${lit(text)}))`;
  let full = { x: 0, y: 0, width: 1280, height: 800 };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 60 && !(await run("!!window.layoutFixture && !!document.querySelector('.rail .nav-item')")); i++) await sleep(200);
    await sleep(900);
    // The page can be taller than the asked-for content size on a scaled display: capture all of it.
    full = { x: 0, y: 0, width: await run('innerWidth'), height: await run('innerHeight') };
    await run("(() => { const s = document.createElement('style'); s.textContent = '*,*::before,*::after{transition:none!important;animation:none!important}'; document.head.append(s); return true; })()");
    await run(`(() => {
      const f = window.layoutFixture;
      const profiles = [
        { id: 'p_personal', name: 'Personal', color: 0, icon: { kind: 'cat', id: 'lucide' }, createdAt: 1 },
        { id: 'p_work', name: 'Work', color: 3, icon: { kind: 'cat', id: 'griddy-icons-filled' }, createdAt: 2 },
      ];
      Object.assign(f.settings, { experimental: { ...f.settings.experimental, profiles: true }, profiles, activeProfileId: 'p_personal' });
      const state = () => ({ profiles: f.settings.profiles, activeProfileId: f.settings.activeProfileId, isolated: true, legacyProfileId: 'p_personal' });
      // The daemon's profile registry, as profiles/channels.rs answers.
      Object.assign(f.bridge, {
        profilesList: async () => state(),
        profilesSetActive: async (id) => { f.settings.activeProfileId = id; return state(); },
        moveSessions: async (ids, profileId) => {
          window.__moved = { ids, profileId };
          for (const r of f.records) if (ids.includes(r.id)) r.profileId = profileId;
          return { profileId, moved: ids.map((id) => ({ id, from: 'p_personal', dropped: { workspaceId: 'w_site' } })) };
        },
      });
      const sessions = f.store.getState().sessions.map((s, i) => ({ ...s, profileId: i % 2 ? 'p_work' : 'p_personal' }));
      for (const r of f.records) r.profileId = sessions.find((s) => s.id === r.id)?.profileId ?? r.profileId;
      f.store.setState({ settings: { ...f.settings }, sessions });
      return true;
    })()`);
    await sleep(600);
    await check('profiles are on', "!!document.querySelector('[data-testid=rail-profile]')");

    // New profile from the rail's window.
    await run("document.querySelector('[data-testid=rail-profile]').click()"); await sleep(400);
    await click(byText('[data-profile-switcher] button', 'New profile')); await sleep(500);
    await soft('the new-profile window offers the one-time copies', "!!document.querySelector('[data-profile-switcher] [data-profile-copies]')");
    await shot('switcher-new-profile', { x: 0, y: 0, width: 560, height: 800 });
    await run("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))"); await sleep(300);

    // Settings > Profiles.
    await run("window.layoutFixture.store.getState().setView('settings')"); await sleep(800);
    await run("window.dispatchEvent(new CustomEvent('nekko:settings-page', { detail: 'profile' }))"); await sleep(600);
    await run("document.getElementById('profiles')?.scrollIntoView()"); await sleep(400);
    await check('Settings shows Profiles', "!!document.getElementById('profiles')");
    report.help = await run("document.getElementById('profiles').textContent.slice(0, 220)");
    // Personal holds the Nekko Cloud sign-in: no Delete.
    await soft('Personal cannot be deleted while it holds the Nekko Cloud sign-in', `!${byText('#profiles button', 'Delete profile')} && document.getElementById('profiles').textContent.includes('Kept while it holds')`);
    await shot('settings-personal-kept', full);
    // Work: Delete names what goes.
    await click(byText('#profiles [role=option]', 'Work')); await sleep(400);
    await click(byText('#profiles button', 'Delete profile')); await sleep(400);
    report.deleteWords = await run("document.querySelector('#profiles [role=alertdialog] p')?.textContent ?? null");
    await soft('Delete profile names what goes with it', "(document.querySelector('#profiles [role=alertdialog] p')?.textContent ?? '').includes('sign-ins, keys and connectors go with it')");
    await shot('settings-delete-work', full);
    await click(byText('#profiles [role=alertdialog] button', 'Keep it')); await sleep(300);
    // New profile in Settings.
    await click(byText('#profiles button', 'New profile')); await sleep(400);
    await soft('Settings > Profiles offers the one-time copies', "!!document.querySelector('#profiles [data-profile-copies]')");
    await run("document.querySelector('#profiles [data-profile-copies] [role=switch]')?.click()"); await sleep(300);
    await shot('settings-new-profile', full);

    // Move to profile from the Agents panel, with Undo.
    await run("window.layoutFixture.store.getState().setView('command')"); await sleep(1500);
    const opened = await run(`(() => { const row = document.querySelector('[data-archive-row]'); if (!row) return false; const r = row.getBoundingClientRect(); row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.x + 40, clientY: r.y + 10 })); return true; })()`);
    await sleep(400);
    if (opened && await click(byText('[role=menuitem]', 'Move to profile'))) {
      await sleep(300);
      await click(byText('[role=menuitem]', 'Work')); await sleep(900);
      report.moved = await run('window.__moved ?? null');
      await soft('Move to profile goes through sessions:move and offers Undo', "!!window.__moved && !!document.querySelector('[data-toast-action]')");
      report.toast = await run("(() => { const t = document.querySelector('[data-toast]'); if (!t) return null; const r = t.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, vh: innerHeight, scrollY, docH: document.documentElement.scrollHeight }; })()");
      await shot('move-undo-toast', full);
    } else report.notes.push('no Agents row to move from in this fixture');
  } catch (e) { report.failed = true; report.errors.push(String((e && e.stack) || e)); }
  report.window = { visible: win.isVisible(), focused: win.isFocused() };
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ checks: report.checks, notes: report.notes, errors: report.errors, failed: report.failed, help: report.help, deleteWords: report.deleteWords, moved: report.moved, window: report.window }, null, 2));
  app.exit(report.captures.length && !report.failed ? 0 : 1);
});
