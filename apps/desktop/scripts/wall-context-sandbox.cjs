// #3798: hidden real App, with an active child in a chat without a plan.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
app.disableHardwareAcceleration();
const narrow = process.env.NEKKO_WALL_CONTEXT_NARROW === '1';
const baseline = process.env.NEKKO_WALL_CONTEXT_BASELINE === '1';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const report = { errors: [], checks: [] };
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ width: narrow ? 850 : 1320, height: 820, useContentSize: true, show: false, focusable: false, x: -10000, y: -10000, webPreferences: { backgroundThrottling: false, sandbox: true } });
  const run = code => win.webContents.executeJavaScript(code);
  const wait = async (name, code) => {
    for (let i = 0; i < 60; i++) {
      if (await run(code)) { report.checks.push(name); return; }
      await sleep(100);
    }
    report.debug = await run(`({ text: document.body.innerText.slice(-1400), cells: [...document.querySelectorAll('[data-grid-cell]')].map(e=>e.dataset.gridCell), drafts: localStorage.getItem('nekko.composerDrafts'), mode: localStorage.getItem('nekko.chatMode') })`);
    throw Error(name);
  };
  const shot = async name => fs.writeFileSync(path.join(out, `${name}.png`), (await win.capturePage(undefined, { stayHidden: true })).toPNG());
  win.webContents.on('console-message', e => { if (e.level === 'error') report.errors.push(e.message); });
  try {
    const wall = { root: { id: 'row', dir: 'row', children: [{ id: 'a-pane', kind: 'chat', refId: 'a' }, { id: 'b-pane', kind: 'chat', refId: 'b' }], sizes: [0.6, 0.4] }, hero: 'a', watermark: 1, autoAdd: false, layout: { mode: 'grid' }, dock: { show: false }, agentPanel: { show: false }, zones: true, zonesIntro: true, activeZone: 'a-pane' };
    const index = path.join(out, 'index.html');
    // Seed in the fixture's file origin before its first React render.
    fs.writeFileSync(path.join(out, 'wall-context-seed.js'), `
      localStorage.setItem('fixture.commandWall', ${JSON.stringify(JSON.stringify(wall))});
      localStorage.setItem('nekko.chatMode', 'expert');
      localStorage.setItem('nekko.composerDrafts', JSON.stringify({ a: { text: 'Also compare the totals for the last two weeks.' } }));
    `);
    fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replace('<script src="fixture.js">', '<script src="wall-context-seed.js"></script><script src="fixture.js">'));
    await win.loadFile(index);
    await wait('App mounted', '!!window.layoutFixture');
    await run(`(() => { const h = document.documentElement, off = () => h.removeAttribute('data-app-inactive'); off(); new MutationObserver(off).observe(h, { attributes: true, attributeFilter: ['data-app-inactive'] }); })()`);
    await run(`(() => {
      const f = layoutFixture, [parent,,child] = f.records, at = Date.now() - 60_000;
      parent.title = 'Review weekly totals';
      parent.messages = [{id:'u', role:'user', content:'Review the weekly report.', createdAt:at}, {id:'r', role:'assistant', content:'I asked a subagent to check the source totals.', createdAt:at+1000}];
      Object.assign(child, { title:'Check source totals', parentSessionId:'a' });
      f.records.forEach(f.putCachedSession);
      f.store.setState({ running: new Set(['c']) });
      f.bridge.previewContext = async id => ({ contextWindow:128000, items:[{ included:true, tokens:id==='a'?24500:4200, source:'conversation' }] });
      return f.store.getState().refreshSessions();
    })()`);
    await run(`layoutFixture.emitAgent({ type: 'text', sessionId: 'c', delta: 'Checking totals.' })`);
    const pane = `document.querySelector('[data-grid-cell="chat:a"]')`;
    const gauge = '.context-bar';
    await wait('Suggestions ready', `!!${pane}?.querySelector('.composer-suggestions-chip')`);
    await wait('Subagent remains visible inside the chat', `${pane}?.textContent.includes('Check source totals')`);
    await wait('Expected floating shortcut state', `Boolean(${pane}?.querySelector('[data-working-subagents]')) === ${baseline}`);
    const ordered = `(() => {
      const row = ${pane}.querySelector('[data-composer-mode-row]');
      const chip = row.querySelector('.composer-suggestions-chip');
      const meter = row.querySelector('${gauge}');
      if (!chip || !meter) return false;
      const a=chip.getBoundingClientRect(), b=meter.getBoundingClientRect(), r=row.getBoundingClientRect();
      return a.right <= b.left && a.top < b.bottom && b.right <= r.right && r.right-b.right < 20;
    })()`;
    if (!baseline) {
      await wait('Meter follows Suggestions at the far right', ordered);
      await wait('Other window has its own meter without Suggestions', `!!document.querySelector('[data-grid-cell="chat:b"] [data-composer-mode-row] ${gauge}') && !document.querySelector('[data-grid-cell="chat:b"] .composer-suggestions-chip')`);
    }
    await sleep(450);
    await shot('agent-footer');
    if (!baseline && narrow) {
      await run(`${pane}.querySelector('${gauge}').focus()`);
      await wait('Keyboard opens breakdown inside the window', `(() => {
        const meter = ${pane}.querySelector('${gauge}');
        const tip = meter.nextElementSibling.getBoundingClientRect(), p = ${pane}.getBoundingClientRect();
        return tip.width > 0 && tip.left >= p.left && tip.right <= p.right;
      })()`);
      await run(`${pane}.querySelector('${gauge}').blur()`);
    }

    assert.equal(win.isVisible(), false);
    assert.equal(win.isFocused(), false);
  } catch (error) {
    report.errors.push(String(error.stack || error));
    process.exitCode = 1;
  } finally {
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    app.exit(process.exitCode || 0);
  }
});
