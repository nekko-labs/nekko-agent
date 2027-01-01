// Run through layout-evidence-integration.cjs. The bridge is synthetic and the
// renderer stays hidden, off-screen, non-focusable and offline throughout.
const { app, BrowserWindow, screen, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
const baseline = process.env.NEKKO_CONNECTOR_BASELINE === '1';
const report = { captures: [], checks: [], errors: [] };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
app.disableHardwareAcceleration();
app.setPath('userData', path.join(out, 'profile'));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: !/^(file:|data:|blob:|devtools:)/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  const displays = screen.getAllDisplays();
  const win = new BrowserWindow({ width: 1200, height: 840, useContentSize: true, show: false, focusable: false, skipTaskbar: true,
    x: Math.min(...displays.map((d) => d.bounds.x)) - 4000, y: Math.min(...displays.map((d) => d.bounds.y)) - 4000,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false, offscreen: true } });
  win.on('show', () => report.errors.push('Window became visible'));
  win.on('focus', () => report.errors.push('Window took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message); });
  const run = (s) => win.webContents.executeJavaScript(s, true);
  const check = async (name, expr) => {
    if (!(await run(expr))) throw Error('Check failed: ' + name);
    report.checks.push(name);
  };
  const saveImage = async (name) => {
    const file = path.join(out, name + '.png');
    const image = await win.capturePage(undefined, { stayHidden: true });
    if (image.isEmpty()) throw Error('Empty capture');
    fs.writeFileSync(file, image.toPNG());
    report.captures.push(file);
  };
  const configure = async (theme, width) => {
    win.setContentSize(width, 840);
    await run(`(() => {
      const f = layoutFixture;
      f.settings.theme = ${JSON.stringify(theme)};
      f.store.setState({ settings: { ...f.settings } });
      document.documentElement.dataset.theme = f.settings.theme;
    })()`);
    await pause(500);
    const viewport = await run(`({ width: innerWidth, theme: document.documentElement.dataset.theme, card: document.querySelector('[data-connector=linear]')?.getBoundingClientRect().width })`);
    if (Math.abs(viewport.width - width) > 2 || viewport.theme !== theme || !viewport.card) throw Error('Unexpected viewport: ' + JSON.stringify(viewport));
    report.checks.push(theme + ' ' + viewport.width + 'px viewport');
  };
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 60 && !(await run("!!window.layoutFixture && !!document.querySelector('.rail')")); i++) await pause(100);
    await run(`(() => {
      const f = layoutFixture, b = f.bridge;
      window.connectorCalls = [];
      f.settings.connectors = [{ kind: 'github', connected: true }, { kind: 'linear', connected: true }];
      b.listConnectors = async () => f.settings.connectors;
      b.detectConnectors = async () => { connectorCalls.push(['detect']); return {}; };
      b.connectorRepos = async (kind) => { connectorCalls.push(['repos', kind]); return { repos: [], providers: [{ kind }] }; };
      b.fetchConnector = async (...args) => {
        connectorCalls.push(['fetch', ...args]);
        return [{ id: 'lin-23', title: 'Launch checklist', subtitle: 'OPS-23', body: 'Before release: confirm help links and check the status page.' },
          { id: 'lin-24', title: 'Release owners', subtitle: 'OPS-24', body: 'Morgan coordinates approvals. Avery checks the ship checklist.' }];
      };
      const update = b.updateSettings;
      b.updateSettings = async (patch) => { if ('connectorChatDefaults' in patch) connectorCalls.push(['settings', patch]); return update(patch); };
      f.store.setState({ settings: { ...f.settings } });
      f.store.getState().setView('connectors');
    })()`);
    await pause(750);
    await run(`document.querySelector('[aria-label="Close Connectors guide"]')?.click()`);
    await configure('light', 1200);
    await saveImage('connectors-desktop-light-' + (baseline ? 'before' : 'after'));
    await configure('dark', 360);
    await saveImage('connectors-narrow-dark-' + (baseline ? 'before' : 'after'));
    if (baseline) return;
    const linear = "document.querySelector('[data-connector=linear]')";
    const github = "document.querySelector('[data-connector=github]')";
    // Keep control lookup and its arguments inside the renderer; do not splice
    // selectors or labels into executable source.
    await run(`window.clickConnectorControl = (scope, selector, label) => {
      const root = scope ? document.querySelector(scope) : document;
      const element = [...root.querySelectorAll(selector)].find((e) => e.textContent.trim().startsWith(label) && e.getClientRects().length);
      if (!element) throw Error('Missing control: ' + label);
      element.click();
    }; void 0`);
    const select = (id) => run(`(() => {
      const element = ${linear}.querySelector('select');
      element.value = ${JSON.stringify(id)};
      element.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    const headline = 'Before release: confirm help links and check the status page.';
    await check('no passive connector reads on first render or resize', 'connectorCalls.length === 0');
    await run("clickConnectorControl('[data-connector=github]', 'button', 'Repositories')");
    await pause(150);
    await check('opening Repositories makes one explicit GitHub read', `JSON.stringify(connectorCalls) === '[["repos","github"]]'`);
    await run("clickConnectorControl('[data-connector=github]', 'button', 'Repositories')");
    await run("clickConnectorControl('[data-connector=linear]', 'button', 'Browse resources')");
    await pause(250);
    await check('browse sends no query or chat text', `JSON.stringify(connectorCalls.at(-1)) === '["fetch","linear"]'`);
    await check('browse does not persist and no resource is preselected', `!${linear}.querySelector('select').value && !${linear}.textContent.includes('Add to every new chat') && connectorCalls.length === 2`);
    await select('lin-23');
    await run("clickConnectorControl('[data-connector=linear]', 'summary', 'What will be saved?')");
    await run(`${linear}.scrollIntoView({ block: 'nearest' })`);
    await pause(300);
    await check('narrow preview shows exact text, consent and no connector message sharing', `${linear}.textContent.includes(${JSON.stringify(headline)}) && ${linear}.textContent.includes('This does not send chat messages to Linear.') && document.documentElement.scrollWidth <= innerWidth`);
    await saveImage('connectors-narrow-dark-preview');
    await configure('light', 1200);
    await run(`${github}.scrollIntoView({ block: 'start' })`);
    await pause(250);
    await saveImage('connectors-desktop-light-preview');
    const frames = path.join(out, 'motion');
    fs.mkdirSync(frames, { recursive: true });
    const startTime = Date.now();
    for (let i = 0; i < 48; i++) {
      if (i === 4) await run("clickConnectorControl('[data-connector=linear]', 'button', 'Add to every new chat')");
      if (i === 18) await run("clickConnectorControl('[data-connector=linear]', 'summary', 'Saved for new chats')");
      if (i === 30) await run("clickConnectorControl('[data-connector=linear]', 'button', 'Remove')");
      const image = await win.capturePage(undefined, { stayHidden: true });
      fs.writeFileSync(path.join(frames, String(i).padStart(3, '0') + '.png'), image.toPNG());
      if (i === 24) await saveImage('connectors-desktop-light-saved');
      await pause(Math.max(0, startTime + (i + 1) * 65 - Date.now()));
    }
    await check('save and remove persist only the reviewed snapshot, without fetching', `JSON.stringify(connectorCalls.slice(2)) === ${JSON.stringify(JSON.stringify([['settings', { connectorChatDefaults: [{ origin: 'linear', id: 'lin-23', label: 'Launch checklist', body: headline }] }], ['settings', { connectorChatDefaults: [] }]]))}`);
    await run("clickConnectorControl(null, 'button', 'Undo')");
    await pause(250);
    await check('undo restores the saved snapshot without a fetch', `layoutFixture.settings.connectorChatDefaults[0].body === ${JSON.stringify(headline)} && connectorCalls.length === 5`);
    await run("layoutFixture.store.getState().setView('command')");
    await pause(300);
    await run("layoutFixture.store.getState().setView('connectors')");
    await pause(400);
    await check('saved snapshot returns on revisiting the page without fetching', `${linear}.textContent.includes('Saved for new chats (1)') && connectorCalls.length === 5`);
  } catch (error) {
    report.errors.push(String(error.stack || error));
  } finally {
    report.hidden = !win.isVisible();
    report.windowBounds = win.getBounds();
    report.connectorCalls = await run('window.connectorCalls').catch(() => []);
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    win.destroy();
    app.exit(report.errors.length ? 1 : 0);
  }
});
