// Hidden check of the runs waiting their turn in the Automations window (#5946). Run through
// NEKKO_LAYOUT_SANDBOX=waiting-runs-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs
// NEKKO_EVIDENCE_LANG=de|ja|... draws it in that language.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Missing evidence directory');
useProfile(app, out);
// Baseline (NEKKO_TEST_SOURCE=<base worktree>): the same runs, with no way to cancel one.
const before = !!process.env.NEKKO_TEST_SOURCE;
const lang = process.env.NEKKO_EVIDENCE_LANG || 'en';
const checks = [], errors = [];
const js = (v) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

function stub(pack) {
  const f = window.layoutFixture;
  if (pack) f.store.setState({ settings: { ...f.store.getState().settings, language: pack } });
  const now = Date.now(), min = 60000;
  const run = (n, status, ago, more) => ({ id: 'r' + n, workflowId: 'w', status, triggerKind: 'git', triggerLabel: 'PR #' + n + ' opened', startedAt: now - ago * min, steps: [], ...more });
  let runs = [
    run(48, 'queued', 1), run(47, 'queued', 3),
    run(46, 'running', 6, { steps: [{ stepId: 's', attempt: 1, status: 'running', startedAt: now - 6 * min }] }),
    ...[45, 44, 43].map((n, i) => run(n, 'success', 60 * (i + 1), { endedAt: now - (60 * (i + 1) - 4) * min, steps: [{ stepId: 's', attempt: 1, status: 'success', output: 'No problems found.', startedAt: now - 60 * (i + 1) * min }] })),
  ];
  const workflow = { id: 'w', name: 'Review pull requests', enabled: true, category: 'Code', steps: [{ id: 's', kind: 'prompt', name: 'Review the change', run: 'Review it' }], triggers: [{ id: 't', kind: 'git', events: ['pull_request'] }], createdAt: 1, updatedAt: 1, runCount: 3 };
  const listeners = new Set();
  const snapshot = () => ({ workflows: [workflow], runs });
  window.cancelled = [];
  f.bridge.listWorkflows = async () => snapshot();
  f.bridge.onWorkflowsUpdated = (cb) => { listeners.add(cb); return () => listeners.delete(cb); };
  f.bridge.cancelWorkflowRun = async (id) => {
    window.cancelled.push(id);
    runs = runs.map((r) => (r.id === id ? { ...r, status: 'cancelled', endedAt: Date.now(), message: 'Cancelled.' } : r));
    listeners.forEach((cb) => cb(snapshot()));
  };
}

app.whenReady().then(async () => {
  isolate(session, { devtools: true });
  const win = new BrowserWindow({ width: 1200, height: 760, x: -5000, y: -5000, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => errors.push('Fixture took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') errors.push(e.message.slice(0, 600)); });
  const run = (s) => win.webContents.executeJavaScript('(async () => { const r = await (' + s + '); return r instanceof Element ? true : r; })()', true);
  const wait = async (s) => { for (let i = 0; i < 100; i++) { if (await run(s)) return; await sleep(100); } throw Error('Timed out: ' + s); };
  const check = async (name, s) => { await wait(s); checks.push(name); };
  const shot = async (name) => { win.webContents.invalidate(); await sleep(300); fs.writeFileSync(path.join(out, name + '.png'), (await win.webContents.capturePage(undefined, { stayHidden: true })).toPNG()); };
  try {
    for (const [label, width] of [['wide', 1200], ['narrow', 390]]) {
      win.setContentSize(width, 760);
      await win.loadFile(path.join(out, 'index.html'));
      await wait('!!window.layoutFixture');
      await run(`(${stub})(${js(lang === 'en' ? '' : lang)})`);
      await run("layoutFixture.store.setState({ workflowFocus: { workflowId: 'w', runId: 'r46' }, view: 'workflows' })");
      await check(label + ': the history shows both waiting runs', "!!document.querySelector('[data-run-id=r48]') && !!document.querySelector('[data-run-id=r47]')");
      await sleep(400);
      if (width < 500) await run("document.querySelector('[data-run-id=r48]').scrollIntoView({ block: 'center', behavior: 'instant' })");
      await shot('waiting-' + lang + '-' + label);
      if (before) continue;
      await check(label + ': each waiting run has Cancel, on screen and whole', "(() => { const b = [...document.querySelectorAll('[data-cancel-waiting]')]; return b.length === 2 && b.every((e) => { const r = e.getBoundingClientRect(); return r.width > 20 && r.left >= 0 && r.right <= innerWidth && e.scrollWidth <= e.clientWidth + 1; }); })()");
      await check(label + ': the row counts them', "document.querySelector('[data-runs-waiting]').textContent.includes('2')");
      await check(label + ': nothing spills sideways', 'document.documentElement.scrollWidth <= innerWidth');
      await run("document.querySelector('[data-cancel-waiting=r47]').click()");
      await check(label + ': only that run is cancelled', "JSON.stringify(window.cancelled) === '[\"r47\"]' && document.querySelectorAll('[data-cancel-waiting]').length === 1 && document.querySelector('[data-runs-waiting]').textContent.includes('1')");
      await sleep(200);
      await shot('cancelled-' + lang + '-' + label);
    }
    if (win.isVisible()) throw Error('Fixture became visible');
  } catch (e) { errors.push(e.stack || String(e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({ checks, errors }, null, 2));
  console.log(JSON.stringify({ checks, errors }, null, 1));
  app.exit(errors.length ? 1 : 0);
});
