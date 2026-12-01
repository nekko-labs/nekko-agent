// Run with NEKKO_LAYOUT_SANDBOX=chat-pins-sandbox.cjs via layout-evidence-integration.cjs.
// NEKKO_PINS_BASE=1 captures the same menu and sidebar before the feature.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Run through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'profile'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const base = process.env.NEKKO_PINS_BASE === '1';
const record = process.env.NEKKO_PINS_RECORD === '1';
const report = { checks: [], errors: [] };
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest(({ url }, done) => done({ cancel: !/^(file:|data:|blob:)/.test(url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const win = new BrowserWindow({ title: 'Chat pins isolated evidence', width: 1200, height: 760,
    useContentSize: true, show: false, focusable: false, x: -12000, y: -12000,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('show', () => report.errors.push('Window shown'));
  win.on('focus', () => report.errors.push('Window focused'));
  win.webContents.on('preload-error', (_event, _path, error) => report.errors.push(String(error)));
  const run = (code) => win.webContents.executeJavaScript(code, true);
  const check = async (label, expr) => {
    for (let i = 0; i < 50; i++) {
      if (await run(expr)) { report.checks.push(label); return; }
      await sleep(80);
    }
    throw Error(label);
  };
  const row = (id) => `document.querySelector('[data-archive-row="${id}"]')`;
  const group = `document.querySelector('[data-agent-group="__pinned"]')`;
  const inPins = (id) => `${row(id)}?.closest('[data-agent-group]')?.dataset.agentGroup === '__pinned'`;
  const menuItem = (label) => `[...document.querySelectorAll('[role=menuitem]')].find(b => b.textContent.trim() === '${label}')`;
  const rightClick = async (id) => {
    await run(`(() => { const row = ${row(id)}; const r = row.getBoundingClientRect(); row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: r.left + 36, clientY: r.top + 14 })); })()`);
    await check('Chat context menu opens', `!!${menuItem('Rename')}`);
  };
  const shot = async (name, width = 590) => {
    await sleep(420);
    fs.writeFileSync(path.join(out, `${name}.png`), (await win.capturePage({ x: 0, y: 0, width, height: 590 }, { stayHidden: true })).toPNG());
  };
  const load = () => win.loadFile(path.join(out, 'index.html'));
  const ready = async () => {
    await check('Agent list loads', `!!${row('b')}`);
    for (let i = 0; i < 3; i++) { await run("document.querySelector('[aria-modal=true] [aria-label=Close]')?.click()"); await sleep(220); }
  };
  try {
    await load();
    await run(`localStorage.clear();
      localStorage.setItem('nekko.agentPanelView', JSON.stringify({ groupBy: 'status', showEmptyGroups: false }));
      localStorage.setItem('fixture.running', JSON.stringify(['a', 'c']));
      localStorage.setItem('fixture.summaries', JSON.stringify({ d: { title: 'Archived fixture chat', archivedAt: 42, pinned: true } }));`);
    await load(); await ready();
    await check('No Pinned group with no visible pins', `!${group}`);
    await shot('sidebar', 325);
    await rightClick('b'); await shot('menu');
    if (!base) {
      // This bridge stands in for the computer and keeps its summary across a renderer reload.
      await run(`(() => { window.layoutFixture.bridge.setSessionOptions = async (id, patch) => {
        if (Object.keys(patch).join() !== 'pinned') throw Error('Expected only the pin flag');
        const saved = JSON.parse(localStorage.getItem('fixture.summaries'));
        saved[id] = { ...saved[id], ...patch };
        localStorage.setItem('fixture.summaries', JSON.stringify(saved));
        return { ...(await window.layoutFixture.bridge.getSession(id)), ...saved[id] };
      }; })()`);
      const frame = async (i) => fs.writeFileSync(path.join(out, `pin-frame-${String(i).padStart(2, '0')}.png`),
        (await win.capturePage({ x: 60, y: 56, width: 345, height: 500 }, { stayHidden: true })).toPNG());
      if (record) await frame(0);
      await run(`${menuItem('Pin chat')}.click()`);
      if (record) for (let i = 1; i <= 12; i++) { await sleep(60); await frame(i); }
      await check('Pinned chat appears once and in the top group', `${inPins('b')} && document.querySelectorAll('[data-archive-row="b"]').length === 1 && document.querySelector('[data-agent-group]') === ${group}`);
      await shot('pinned', 325);
      await rightClick('b'); await check('Pinned row offers Unpin instead of Pin', `!!${menuItem('Unpin chat')} && !${menuItem('Pin chat')}`);
      await run(`${menuItem('Unpin chat')}.click()`);
      await check('Unpin restores the row and hides the last empty pin group', `!!${row('b')} && !${group}`);
      await rightClick('b'); await run(`${menuItem('Pin chat')}.click()`);
      await check('Repin succeeds', inPins('b'));
      for (const grouping of ['project', 'date', 'none']) {
        await run(`localStorage.setItem('nekko.agentPanelView', JSON.stringify({ groupBy: '${grouping}', showEmptyGroups: true }))`);
        await load(); await ready();
        await check(`Saved pin survives reload and ${grouping} grouping`, inPins('b'));
      }
    }
    report.window = { visible: win.isVisible(), focused: win.isFocused(), bounds: win.getBounds() };
  } catch (e) { report.errors.push(String(e.stack || e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  win.destroy(); app.exit(report.errors.length ? 1 : 0);
});
