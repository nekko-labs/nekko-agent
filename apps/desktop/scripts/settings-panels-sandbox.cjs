// Hidden, isolated evidence for the Settings pages as panels (#5880): every page, dark, light, narrow and German.
// NEKKO_LAYOUT_SANDBOX=settings-panels-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs
// (NEKKO_TEST_SOURCE=<main checkout> NEKKO_TEST_LABEL=before for "before".) Stub bridge only: no host, cloud or web.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir();
useProfile(app, out);
const js = JSON.stringify;
const report = { captures: [], checks: [], heights: {}, errors: [] };
const defaults = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../crates/nekko-settings/src/defaults.json'), 'utf8')).defaults;
// The theme comes from the preset below, not from the engine's default accent.
for (const k of Object.keys(defaults)) if (/^(theme|accent)/.test(k)) delete defaults[k];
const before = process.env.NEKKO_TEST_LABEL === 'before';

app.whenReady().then(async () => {
  isolate(session, { devtools: true });
  const win = new BrowserWindow({ width: 1180, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message.slice(0, 300)); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const shot = async (name) => { win.webContents.invalidate(); await sleep(350); const f = path.join(out, `${name}.png`); fs.writeFileSync(f, (await win.capturePage(undefined, { stayHidden: true })).toPNG()); report.captures.push(f); };
  const check = async (name, expression) => report.checks.push({ name, ok: !!(await run(expression)) });
  const open = async ({ theme = 'dark', language = 'en' } = {}) => {
    await run(`(() => { const f = layoutFixture, b = f.bridge;
      b.connectionsStatus = async () => ({ connections: [] }); b.importBatches = async () => []; b.listChatWorktrees = async () => []; b.listShells = async () => [{ id: 'zsh', label: 'zsh', path: '/bin/zsh' }];
      b.getRemoteStatus = async () => ({ enabled: false, devices: [] }); b.listRunnerImages = async () => []; b.listConnectorAccounts = async () => []; b.voicePacks = async () => ({ packs: [] }); b.getCustomizations = async () => ({ deviceOnly: [] });
      Object.assign(f.settings, ${js(defaults)}, { language: '${language}', userName: 'Alex', theme: '${theme}', themePreset: '${theme === 'dark' ? 'x-plum-dark' : 'x-plum-white'}' });
      f.store.setState({ view: 'artifacts', settings: { ...f.settings } }); f.store.getState().applyTheme(); })()`);
    await sleep(250);
    await run("layoutFixture.store.setState({ view: 'settings' })");
    await sleep(900);
  };
  const pages = () => run("[...document.querySelectorAll('[data-settings-group]')].map((g) => g.dataset.settingsGroup)");
  /** Pages are asked for by id, the way the rail's own handler and every link do it. */
  const go = async (id) => { await run(`window.dispatchEvent(new CustomEvent('nekko:settings-page', { detail: ${js(id)} }))`); await sleep(450); await run("document.querySelector('.settings-content').scrollTop = 0"); };
  const fits = (name) => check(`${name}: nothing wider than the page`, "(() => { const p = document.querySelector('.settings-page').getBoundingClientRect(); const bad = [...document.querySelectorAll('.settings-page *')].filter((e) => e.getClientRects().length && !e.closest('.sr-only, svg') && e.getBoundingClientRect().right > p.right + 1); if (bad.length) window.wide = bad.map((e) => e.outerHTML.slice(0, 160)).slice(0, 4); return !bad.length; })()");
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 100 && !(await run('!!window.layoutFixture')); i++) await sleep(100);
    await open();
    const ids = await pages();
    report.rail = await run("[...document.querySelectorAll('.settings-rail .settings-nav-item')].map((b) => b.textContent.trim())");
    for (const id of ids) {
      win.setContentSize(1180, 900); await go(id);
      report.heights[id] = await run("document.querySelector('.settings-content').scrollHeight");
      await shot(id); await fits(id);
      if (before) { win.setContentSize(1180, Math.min(7000, report.heights[id] + 60)); await sleep(300); await shot(`${id}-full`); }
    }
    win.setContentSize(1180, 900);
    if (!before) {
      for (const id of ids) { // Every panel open, the whole page at once.
        await go(id);
        await run("window.shutPanels = [...document.querySelectorAll('.settings-fold-body[hidden]')]; window.shutPanels.forEach((b) => { b.hidden = false; })"); await sleep(500);
        win.setContentSize(1180, Math.min(7000, (await run("document.querySelector('.settings-content').scrollHeight")) + 60)); await sleep(300);
        await shot(`${id}-open`); await fits(`${id}, open`);
        await run('window.shutPanels.forEach((b) => { b.hidden = true; })');
        win.setContentSize(1180, 900); await sleep(200);
      }
      // One panel at a time: opening one closes the other, and the row you pressed stays under the pointer.
      const press = (id) => run(`(async () => { const s = document.querySelector('.settings-content'), b = document.querySelector('#settings-${id} > h3 > button');
        const y = () => Math.round(b.getBoundingClientRect().top); const before = y(), was = s.scrollTop; b.click(); await new Promise((r) => setTimeout(r, 400));
        return { id: '${id}', before, after: y(), was, scrollTop: s.scrollTop, open: [...b.closest('[data-settings-group]').querySelectorAll('.settings-fold > h3 > button[aria-expanded=true]')].map((x) => x.closest('section').dataset.settingsPanel) }; })()`);
      const show = (id, y) => run(`(() => { const s = document.querySelector('.settings-content'); s.scrollTop += document.getElementById('settings-${id}').getBoundingClientRect().top - ${y}; })()`);
      report.presses = [];
      const held = async (name, id) => { const r = await press(id); report.presses.push({ name, ...r }); report.checks.push({ name: `${name}: only it is open, and its row did not move`, ok: r.open.join() === id && Math.abs(r.after - r.before) <= 1 }); };
      win.setContentSize(1180, 500); await sleep(300);
      await go('safety'); await run("document.querySelector('#settings-connections > h3 > button').click()"); await sleep(500);
      report.presses.push({ name: 'the closed panel above was tall', ...(await press('agents-may')) });
      await show('rules', 60); await held('opening the one below a tall panel', 'rules');
      await show('connections', 200); await held('opening the last one, scrolled down', 'connections');
      await show('security', 60); const last = await press('security'); report.presses.push({ name: 'opening one above the open one', ...last });
      report.checks.push({ name: 'opening one above the open one: its row did not move', ok: last.open.join() === 'security' && Math.abs(last.after - last.before) <= 1 });
      const shut = await press('security'); report.presses.push({ name: 'closing it', ...shut });
      report.checks.push({ name: 'closing the open one: its row did not move', ok: !shut.open.length && Math.abs(shut.after - shut.before) <= 1 });
      await go('git'); await check('another page has no spare height left over', "document.querySelector('.settings-page').style.minHeight === ''");
      win.setContentSize(1180, 900); await sleep(200);
      await go('agents'); await run("layoutFixture.panels.setState({}, true)"); await sleep(300);
      await check('at the top of a page, where the row has to move, it slides there', "(() => { const b = document.querySelector('#settings-agent-hooks > h3 > button'), y = b.getBoundingClientRect().top; b.click(); const p = b.closest('section'), slides = p.getAnimations().length === 1, near = Math.abs(b.getBoundingClientRect().top - y) < 2; p.getAnimations().forEach((x) => x.finish()); return slides && near && b.getBoundingClientRect().top < y - 100; })()");
      await shot('agents-hooks');
      for (const id of ['server', 'connections', 'computers']) { // Pages once, panels now: a link opens the panel.
        await go(id);
        await check(`${id}: a link to it opens its panel`, `(() => { const p = document.getElementById('settings-${id}'); return p.checkVisibility() && p.querySelector('button').getAttribute('aria-expanded') === 'true'; })()`);
      }
      await run(`document.querySelector('.settings-rail [aria-label="Search settings"]').click()`); await sleep(400);
      await check('searching opens every panel', "[...document.querySelectorAll('.settings-fold > h3 > button')].every((b) => b.checkVisibility() && b.getAttribute('aria-expanded') === 'true')");
      await shot('search');
      await run(`document.querySelector('[aria-label="Close search"]').click()`); await sleep(400);
      await open({ theme: 'light' }); for (const id of ['agents', 'customize', 'system']) { await go(id); await shot(`${id}-light`); }
      await open({ language: 'de' }); for (const id of ids) { await go(id); await fits(`${id}, German`); } await go('agents'); await shot('agents-de');
      await open(); win.setContentSize(400, 860); await sleep(300); for (const id of ids) { await go(id); await fits(`${id}, narrow`); } await go('agents'); await shot('agents-narrow');
    }
    if (win.isVisible()) throw Error('fixture became visible');
  } catch (e) { report.errors.push(String(e.stack || e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  const wide = await run('window.wide').catch(() => null);
  console.log(JSON.stringify({ wide, rail: report.rail, heights: report.heights, checks: report.checks.filter((c) => !c.ok), errors: [...new Set(report.errors)], n: report.captures.length }, null, 1));
  app.exit(report.errors.length || report.checks.some((c) => !c.ok) ? 1 : 0);
});
