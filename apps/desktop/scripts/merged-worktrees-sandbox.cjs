// Hidden, isolated evidence for Settings > Git > Include worktrees agents made themselves.
// NEKKO_LAYOUT_SANDBOX=merged-worktrees-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs
// (NEKKO_TEST_SOURCE=<main checkout> NEKKO_TEST_LABEL=before for "before".) Stub bridge only: no worktree is read or removed.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir();
useProfile(app, out);
const before = process.env.NEKKO_TEST_LABEL === 'before';
const report = { captures: [], checks: [], errors: [] };
const defaults = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../crates/nekko-settings/src/defaults.json'), 'utf8')).defaults;
for (const k of Object.keys(defaults)) if (/^(theme|accent)/.test(k)) delete defaults[k];
const preview = {
  idle: [['library-switch', 'perf/library-agents-switch', 3.1e9], ['quiet-panel', 'fix/quiet-panel', 8.4e8], ['voice-notes', 'feat/voice-notes', null]].map(([name, branch, bytes]) => ({ root: `C:/code/app/.worktrees/${name}`, sourceRoot: 'C:/code/app', projectName: 'app', branch, head: 'a'.repeat(40), reason: 'merged', bytes })),
  kept: { dirty: 59, unmerged: 97, recent: 4, linked: 2 },
};
app.whenReady().then(async () => {
  isolate(session);
  const win = new BrowserWindow({ width: 1000, height: 760, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('took focus'));
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const shot = async (name) => { win.webContents.invalidate(); await sleep(350); const f = path.join(out, `${before ? 'before' : 'after'}-worktrees-${name}.png`); fs.writeFileSync(f, (await win.capturePage(undefined, { stayHidden: true })).toPNG()); report.captures.push(f); };
  const check = async (name, expression) => report.checks.push({ name, ok: !!(await run(expression)) });
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 100 && !(await run('!!window.layoutFixture')); i++) await sleep(100);
    await run(`(() => { const f = layoutFixture, b = f.bridge; window.asked = [];
      b.listChatWorktrees = async () => []; b.scanIdleWorktrees = async (r) => { window.asked.push(r.action); return { id: 0, total: 165, checked: 165, preview: ${JSON.stringify(preview)} }; };
      Object.assign(f.settings, ${JSON.stringify(defaults)}, { theme: 'dark', themePreset: 'x-plum-dark' });
      f.store.setState({ view: 'settings', settings: { ...f.settings } }); f.store.getState().applyTheme(); })()`);
    await sleep(900);
    await run("window.dispatchEvent(new CustomEvent('nekko:settings-page', { detail: 'git' }))"); await sleep(600);
    // The panel that holds the merged-PR switch, open.
    await run(`(() => { const p = [...document.querySelectorAll('.settings-fold')].find((s) => s.textContent.includes('Remove worktrees after their PR merges')); const b = p?.querySelector('h3 > button'); if (b?.getAttribute('aria-expanded') === 'false') b.click(); })()`); await sleep(500);
    await shot('setting');
    if (!before) {
      await check('off until asked for', "document.querySelector('[aria-label=\"Include worktrees agents made themselves\"]').getAttribute('aria-checked') === 'false'");
      await run("document.querySelector('[aria-label=\"Include worktrees agents made themselves\"]').click()"); await sleep(600);
      await check('the first list shows before it is on', "!!document.querySelector('[data-first-cleanup=ready]') && window.asked.join() === 'merged' && !layoutFixture.store.getState().settings.gitManagement?.removeMergedOutside");
      await run("document.querySelector('[data-first-cleanup]').scrollIntoView({ block: 'center' })"); await sleep(300);
      await shot('first-list');
    }
  } catch (e) { report.errors.push(String(e?.stack || e)); }
  console.log(JSON.stringify(report, null, 1));
  app.exit(report.errors.length || report.checks.some((c) => !c.ok) ? 1 : 0);
});
