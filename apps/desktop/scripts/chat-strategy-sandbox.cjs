// Isolated full-ChatPane evidence. No host, network, or user's app data.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Use layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'profile'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
// NEKKO_TEST_LABEL=before captures an older renderer without asserting this one's rows.
const before = process.env.NEKKO_TEST_LABEL === 'before';
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ title: 'Chat strategy isolated verification', width: process.env.NEKKO_STRATEGY_NARROW ? 460 : 1050, height: process.env.NEKKO_STRATEGY_NARROW ? 1100 : 960, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -10000, y: -10000, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const report = { checks: [], errors: [], captures: [] };
  win.on('show', () => report.errors.push('Window was shown'));
  win.on('focus', () => report.errors.push('Window took focus'));
  const run = code => win.webContents.executeJavaScript(code, true);
  const capture = async (name) => {
    // Finite entrances only: finishing an infinite one (the mascot) throws.
    await run(`document.getAnimations().forEach(a => { try { a.finish(); } catch {} })`);
    // A hidden window paints only when asked: flush a few frames first.
    for (let i = 0; i < 5; i++) { win.webContents.invalidate(); await sleep(60); await win.capturePage({ x: 0, y: 0, width: 4, height: 4 }, { stayHidden: true }); }
    const file = path.join(out, name);
    fs.writeFileSync(file, (await win.capturePage(undefined, { stayHidden: true })).toPNG());
    report.captures.push(file);
  };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 50 && !await run('!!window.layoutFixture'); i++) await sleep(100);
    await run('layoutFixture.showStrategy()');
    for (let i = 0; i < 50 && !await run(`document.body.innerText.includes('Pushed and opened the pull request.')`); i++) await sleep(100);
    const rows = `Array.from(document.querySelectorAll('section[data-turn-strategy]'))`;
    if (!before) {
      const lines = await run(`${rows}.map(e => e.querySelector('[data-strategy-summary]').textContent.replace(/\\s+/g, ' ').trim())`);
      const direct = 'Tool list · gpt-fixture';
      assert.deepEqual(lines, [direct, direct, 'Code mode · Orchestration · Fusion → gpt-fixture · gpt-fixture-mini', 'Claude Code · claude-opus-5-5 · sonnet']);
      assert.deepEqual(await run(`${rows}.map(e => !!e.querySelector('[data-gf-icon="bots"]'))`), [false, false, true, true]);
      assert(await run(`${rows}.every(e => e.querySelector('[data-gf-icon="workflow"]') && e.querySelector('button').getAttribute('aria-expanded') === 'false' && !e.querySelector('[data-strategy-metrics]'))`));
      // One line each when collapsed: the summary never wraps.
      assert(await run(`${rows}.every(e => { const s = e.querySelector('[data-strategy-summary]'); return s.getBoundingClientRect().height <= parseFloat(getComputedStyle(s).lineHeight) + 1; })`));
      report.checks.push({ lines });
      assert(await run(`document.body.innerText.indexOf('Delegate the ledger review') < document.body.innerText.indexOf('Fusion → gpt-fixture') && document.body.innerText.indexOf('Fusion → gpt-fixture') < document.body.innerText.indexOf('The two ledgers agree')`));
    }
    assert(await run('document.documentElement.scrollWidth <= innerWidth'));
    await capture('chat-strategy.png');
    if (!before) {
      await run(`${rows}[2].querySelector('button').click()`);
      await sleep(1500); // the icon plays once on click; capture it at rest
      const metrics = await run(`${rows}[2].querySelector('[data-strategy-metrics]').innerText.split(String.fromCharCode(10)).filter(Boolean)`);
      assert.deepEqual(metrics, ['Tools', 'Code mode · 4 + 38 in code', 'Role', 'Orchestration · requested', 'Fusion', 'Local first · complex · switched provider', 'Model', 'gpt-fixture', 'Provider', 'ChatGPT (subscription)', 'Sub-agents', 'gpt-fixture-mini', 'Effort', 'High', 'Runs in', 'Worktree']);
      assert.equal(await run(`${rows}[2].querySelector('button').getAttribute('aria-expanded')`), 'true');
      report.checks.push({ metrics });
      await capture('chat-strategy-expanded.png');
    }
  } catch (e) { report.errors.push(String(e.stack || e)); }
  fs.writeFileSync(path.join(out, 'strategy-report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  win.destroy(); app.exit(report.errors.length ? 1 : 0);
});
