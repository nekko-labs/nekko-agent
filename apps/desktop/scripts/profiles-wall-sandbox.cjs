// Profiles slice 2 evidence (spec/platform/profiles.md): agents from two
// profiles on one wall, each window marked and edged in its profile's colour;
// the View menu's Profiles row; the Grouped and one-profile views; the Agents
// panel grouped by profile. Hidden, off-screen, non-focusable; clicks are
// renderer events, never OS input; nothing is fetched. Launch through
// layout-evidence-integration.cjs with NEKKO_LAYOUT_SANDBOX=profiles-wall-sandbox.cjs.
// On a revision without slice 2 it captures the mixed wall and the panel only (the before shots).
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { captures: [], checks: [], errors: [] };
// Two zones a row, two rows: Work, Personal / Work, Personal, so Grouped has something to sort.
const wall = { layout: { mode: 'grid', cols: 2, rows: 2 }, zones: true, zonesIntro: true, autoAdd: false, watermark: Date.now(), hero: 'a', activeZone: 'pane_a',
  root: { id: 'split_fixture', dir: 'col', sizes: [0.5, 0.5], children: [
    { id: 'split_r1', dir: 'row', sizes: [0.5, 0.5], children: [{ id: 'pane_a', kind: 'chat', refId: 'a', zone: 'Zone 1' }, { id: 'pane_b', kind: 'chat', refId: 'b', zone: 'Zone 2' }] },
    { id: 'split_r2', dir: 'row', sizes: [0.5, 0.5], children: [{ id: 'pane_c', kind: 'chat', refId: 'c', zone: 'Zone 3' }, { id: 'pane_d', kind: 'chat', refId: 'd', zone: 'Zone 4' }] },
  ] } };
const owners = { a: 'p_work', b: 'p_personal', c: 'p_work', d: 'p_personal' };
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
    await run('document.getAnimations().forEach(a => a.finish()), true');
    for (let i = 0; i < 5; i++) { win.webContents.invalidate(); await sleep(60); await win.capturePage({ x: 0, y: 0, width: 4, height: 4 }, { stayHidden: true, stayAwake: false }); }
    const f = path.join(out, name + '.png'); fs.writeFileSync(f, (await win.capturePage(rect, { stayHidden: true, stayAwake: false })).toPNG()); report.captures.push(f); };
  const check = async (name, expr) => { if (!(await run(expr))) throw Error('check failed: ' + name); report.checks.push(name); };
  const shown = "[...document.querySelectorAll('[data-wall-pane]')].filter(e => e.style.display !== 'none' && !e.hasAttribute('data-wall-parked')).sort((x, y) => (parseFloat(x.style.left) - parseFloat(y.style.left)) || (parseFloat(x.style.top) - parseFloat(y.style.top))).map(e => e.dataset.gridCell)";
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 60 && !(await run('!!window.layoutFixture')); i++) await sleep(200);
    await run(`localStorage.setItem('nekko.commandWall', ${JSON.stringify(JSON.stringify(wall))}); localStorage.setItem('fixture.commandWall', ${JSON.stringify(JSON.stringify(wall))}); localStorage.setItem('nekko.agentPanelView', JSON.stringify({ groupBy: 'profile' })); location.reload()`);
    for (let i = 0; i < 60 && !(await run('!!window.layoutFixture && !!document.querySelector("[data-command-wall]")')); i++) await sleep(200);
    // Stills, not motion: a hidden window never finishes a transition on its own.
    await run("(() => { const s = document.createElement('style'); s.id = 'still-capture'; s.textContent = '*,*::before,*::after{transition:none!important;animation:none!important}'; document.head.append(s); return true; })()");
    await run(`(() => {
      const f = window.layoutFixture;
      const profiles = [
        { id: 'p_personal', name: 'Personal', color: 0, icon: { kind: 'cat', id: 'lucide' }, createdAt: 1 },
        { id: 'p_work', name: 'Work', color: 3, icon: { kind: 'cat', id: 'griddy-icons-filled' }, createdAt: 2 },
      ];
      const owners = ${JSON.stringify(owners)};
      Object.assign(f.settings, { experimental: { ...f.settings.experimental, profiles: true }, profiles, activeProfileId: 'p_personal' });
      for (const r of f.records) if (owners[r.id]) r.profileId = owners[r.id];
      const sessions = f.store.getState().sessions.map((s) => ({ ...s, profileId: owners[s.id] ?? s.profileId }));
      f.store.setState({ settings: { ...f.settings }, sessions });
    })()`);
    await sleep(1500);
    await check('all four agents on the wall', `${shown}.filter(c => c.startsWith('chat:')).length === 4`);
    await shot('wall-all');
    const sliced = await run("!!document.querySelector('[data-wall-profile]')");
    if (!sliced) { report.checks.push('this revision has no profile marks on wall windows (before)'); throw 'done'; }
    await check('each window carries its profile', `['a','b','c','d'].every(id => document.querySelector('[data-grid-cell="chat:' + id + '"]').dataset.wallProfile === ${JSON.stringify(owners)}[id])`);
    await check('each title starts with the profile mark', "[...document.querySelectorAll('[data-wall-profile]')].every(w => !!w.querySelector('[data-profile-mark]'))");
    report.panelGroups = await run("[...document.querySelectorAll('.agent-panel-group-label')].map(e => e.textContent)");
    await check('the panel groups by profile', "(() => { const g = [...document.querySelectorAll('.agent-panel-group-label')].map(e => e.textContent); return g.includes('Personal') && g.includes('Work'); })()");
    // The View menu's Profiles row.
    await run("document.querySelector('[data-wall-view-toggle]').click()");
    await sleep(500);
    await check('View has a Profiles row', "!!document.querySelector('[data-wall-view-menu] [data-wall-profile-view]')");
    const menu = await run("(() => { const r = document.querySelector('[data-wall-view-menu]').getBoundingClientRect(); return { x: Math.max(0, Math.floor(r.x) - 16), y: Math.max(0, Math.floor(r.y) - 16), width: Math.ceil(r.width) + 32, height: Math.ceil(r.height) + 32 }; })()");
    await shot('view-menu', menu);
    const savedRoot = await run("JSON.stringify(JSON.parse(localStorage.getItem('nekko.commandWall')).root)");
    // Grouped: Personal's section, then Work's.
    await run("document.querySelector('[data-profile-view=grouped]').click()");
    await sleep(900);
    report.grouped = await run(shown);
    await check('grouped puts Personal then Work, a section each', `(() => { const s = ${shown}; return s.indexOf('chat:b') < s.indexOf('chat:a') && s.indexOf('chat:d') < s.indexOf('chat:c'); })()`);
    await check('the view is saved with the wall', "JSON.parse(localStorage.getItem('nekko.commandWall')).profileView === 'grouped'");
    await check('the saved arrangement is untouched', "JSON.stringify(JSON.parse(localStorage.getItem('nekko.commandWall')).root) === " + JSON.stringify(savedRoot));
    await run("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
    await sleep(400);
    await shot('wall-grouped');
    // One profile: only Work's windows.
    await run("document.querySelector('[data-wall-view-toggle]').click()"); await sleep(400);
    await run("document.querySelector('[data-profile-view=p_work]').click()"); await sleep(900);
    await run("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))"); await sleep(400);
    report.work = await run(shown);
    await check('Work only shows Work', `${shown}.join('|') === 'chat:a|chat:c'`);
    await shot('wall-work');
    // Back to All profiles: every window where it was.
    await run("document.querySelector('[data-wall-view-toggle]').click()"); await sleep(400);
    await run("document.querySelector('[data-profile-view=all]').click()"); await sleep(900);
    await run("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))"); await sleep(400);
    await check('All profiles puts every window back', `${shown}.join('|') === 'chat:a|chat:c|chat:b|chat:d'`);
  } catch (e) { if (e !== 'done') { report.failed = true; report.errors.push(String((e && e.stack) || e)); } }
  report.window = { visible: win.isVisible(), focused: win.isFocused() };
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ checks: report.checks, errors: report.errors, failed: report.failed, grouped: report.grouped, work: report.work, panel: report.panelGroups, window: report.window }, null, 2));
  app.exit(report.captures.length && !report.failed ? 0 : 1);
});
