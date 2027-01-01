// #4804. Run via layout-evidence-integration.cjs with:
// NEKKO_LAYOUT_FIXTURE=fusion-primary-fixture.tsx
// NEKKO_LAYOUT_SANDBOX=fusion-primary-sandbox.cjs
// NEKKO_TEST_LABEL=fusion-primary-after (or -before)
// Baseline only: NEKKO_FUSION_PRIMARY_BEFORE=1 and NEKKO_TEST_SOURCE=<main checkout>.
const { app, BrowserWindow, screen, session, nativeTheme } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const encode = require('./fusion-evidence-gif.cjs');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through layout-evidence-integration.cjs');
const before = process.env.NEKKO_FUSION_PRIMARY_BEFORE === '1';
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nekko-fusion-primary-'));
app.setPath('userData', profile);
app.setPath('sessionData', profile);
app.commandLine.appendSwitch('disable-background-networking');
app.on('window-all-closed', () => {});
const report = { before, source: process.env.NEKKO_TEST_SOURCE || process.cwd(), windows: [], checks: [], errors: [] };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const picker = 'document.querySelector("[data-model-picker]")';
const chip = 'document.querySelector("[data-model-chip-name]")';
const toggle = `document.querySelector('[data-fusion-column] [role="switch"][aria-label="Automatic for this chat"]')`;
const legacy = 'document.querySelector("[data-fusion-use]")';
const state = 'window.fusionPrimaryEvidence.state()';
const cloud = 'document.querySelector(\'[data-model-column="cloud"]\')';
const more = `${cloud}?.querySelector('[data-model-show-more]')`;
const older = 'gpt-4o-mini';
const model = (id) => `[...document.querySelectorAll('[role="option"]')].find(b => b.querySelector('[data-model-name]')?.textContent === ${JSON.stringify(id)})`;

async function check(run, label, expression) {
  for (let n = 0; n < 50; n++) {
    if (await run(`!!(${expression})`)) {
      report.checks.push({ label, passed: true });
      return;
    }
    await sleep(50);
  }
  report.checks.push({ label, passed: false, details: await run(`({state: window.fusionPrimaryEvidence?.state(), text: document.body.innerText})`) });
  throw Error(label);
}

async function frame(win) {
  if (win.isVisible() || win.isFocused()) throw Error('Fixture escaped hidden mode');
  win.webContents.invalidate();
  return (await win.capturePage(undefined, { stayHidden: true, stayAwake: false })).toPNG();
}

async function still(win, name) {
  await frame(win);
  await sleep(250);
  fs.writeFileSync(path.join(out, `${name}.png`), await frame(win));
}

async function journey(name, width, height, left) {
  const win = new BrowserWindow({ title: 'Fusion primary evidence (isolated)', width, height, useContentSize: true,
    x: left - 3000, y: -2000, show: false, focusable: false, skipTaskbar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, offscreen: true },
  });
  const run = (js) => win.webContents.executeJavaScript(js);
  const verify = (label, expr) => check(run, `${name}: ${label}`, expr);
  win.on('show', () => report.errors.push(`${name}: window shown`));
  win.on('focus', () => report.errors.push(`${name}: window focused`));
  win.webContents.on('console-message', (event) => { if (event.level === 'error') report.errors.push(`${name}: ${event.message}`); });
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  try {
    await win.loadFile(path.join(out, 'index.html'), { query: before ? { before: '1' } : {} });
    await verify('picker and both catalogs rendered', `${picker}?.dataset.modelLayout === '${name === 'wide' ? 'three' : 'stack'}' && document.querySelector('[data-fusion-column]') && ${model('Qwen 3.5 32B')}`);
    await run('document.fonts.ready.then(() => true)');
    const viewport = await run('({ width: innerWidth, height: innerHeight, theme: document.documentElement.dataset.theme, preset: document.documentElement.dataset.preset ?? null })');
    report.windows.push({ name, viewport, bounds: win.getBounds(), visible: win.isVisible(), focused: win.isFocused() });
    await verify('matched viewport without horizontal clipping', `innerWidth === ${width} && innerHeight === ${height} && ${picker}.getBoundingClientRect().right <= innerWidth && ${picker}.getBoundingClientRect().left >= 0`);
    await verify('Fusion is off with a concrete model', `${state}.mode === 'off' && ${state}.modelId === 'gpt-5' && ` + (before ? `${legacy} && !${toggle}` : `${toggle}?.getAttribute('aria-checked') === 'false'`));
    await still(win, `${name}-off`);
    await run(`${before ? legacy : toggle}.click()`);
    await verify('Fusion turns on', `${state}.mode === 'all' && ${toggle}?.getAttribute('aria-checked') === 'true'`);
    await still(win, `${name}-on`);
    await verify('new primary can be selected', model('gpt-5-mini'));
    await run(`${model('gpt-5-mini')}.click()`);
    await verify('primary changes; expected Fusion mode and chip remain', `${state}.modelId === 'gpt-5-mini' && ${state}.mode === '${before ? 'off' : 'all'}' && !${picker} && ${chip}.textContent === '${before ? 'gpt-5-mini' : 'Auto · gpt-5-mini'}'`);
    await still(win, `${name}-picked`);
    await run(`${chip}.closest('button').click()`);
    await verify('picker reopens', picker);
    if (!before) {
      await verify('Fusion stays on after reopening', `${toggle}?.getAttribute('aria-checked') === 'true'`);
      await run(`${toggle}.click()`);
      await verify('turning Fusion off preserves the primary', `${toggle}?.getAttribute('aria-checked') === 'false' && ${state}.mode === 'off' && ${state}.modelId === 'gpt-5-mini' && !${chip}.textContent.startsWith('Fusion')`);
    }
    if (name === 'narrow') await run(`${cloud}.scrollIntoView({ block: 'start' })`);
    await still(win, `${name}-catalog`);
    if (before) {
      await verify('baseline lists the older model without a disclosure', `${model(older)} && !${more}`);
    } else {
      await verify('Show more starts closed and hides an older model', `${more}?.getAttribute('aria-expanded') === 'false' && !${model(older)}`);
      if (name === 'wide') {
        await run(`${more}.scrollIntoView({ block: 'nearest' })`);
        await frame(win);
        const frames = [await frame(win)];
        await run(`${more}.click()`);
        for (let i = 0; i < 12; i++) { frames.push(await frame(win)); await sleep(75); }
        await verify('Show more reveals the older model', `${more}?.getAttribute('aria-expanded') === 'true' && ${model(older)}`);
        await run(`${more}.click()`);
        for (let i = 0; i < 5; i++) { frames.push(await frame(win)); await sleep(75); }
        if (new Set(frames.map(f => createHash('sha256').update(f).digest('hex'))).size < 2) throw Error('Recording did not capture a pixel change');
        fs.writeFileSync(path.join(out, 'show-more.gif'), encode(frames));
      } else {
        await run(`${more}.click()`);
        await verify('Show more reveals the older model', `${more}?.getAttribute('aria-expanded') === 'true' && ${model(older)}`);
        await run(`${more}.click()`);
      }
      await verify('Show less hides the older model again', `${more}?.getAttribute('aria-expanded') === 'false' && !${model(older)}`);
      await run(`(() => {
        const input = document.querySelector('[aria-label="Filter models"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '${older}');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await verify('search finds the older model without opening Show more', `${model(older)} && !${more}`);
    }
  } finally {
    win.destroy();
  }
}

app.whenReady().then(async () => {
  if (process.platform === 'darwin') app.dock.hide();
  nativeTheme.themeSource = 'light'; // Pin the light variant of the default palette across both runs.
  session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.webRequest.onBeforeRequest((request, done) => done({ cancel: !/^(file:|data:|blob:)/.test(request.url) }));
  const left = Math.min(...screen.getAllDisplays().map(d => d.bounds.x));
  await journey('wide', 1200, 900, left);
  await journey('narrow', 390, 900, left);
}).catch((e) => report.errors.push(String(e.stack || e))).finally(() => {
  try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
  catch (e) { report.errors.push(`Profile cleanup: ${e.message}`); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  if (report.errors.length) console.error(report.errors.join('\n'));
  app.exit(report.errors.length ? 1 : 0);
});
