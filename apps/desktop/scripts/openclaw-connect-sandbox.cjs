// Real Chromium/Electron renderer, isolated from the user profile, engine, OpenClaw config and network.
// Hidden, off-screen and non-focusable; captures with capturePage({ stayHidden: true }).
const { app, BrowserWindow, session, screen } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through openclaw-connect-integration.cjs');
const baseline = process.env.NEKKO_TEST_LABEL === 'openclaw-connect-before';
app.setPath('userData', fs.mkdtempSync(path.join(out, 'profile-')));
const js = (v) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  const report = { captures: [], checks: [], errors: [] };
  session.defaultSession.webRequest.onBeforeRequest((req, done) => done({ cancel: !/^(file:|data:|blob:)/.test(req.url) }));
  session.defaultSession.setPermissionRequestHandler((_c, _p, done) => done(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  const displays = screen.getAllDisplays().map((d) => d.bounds);
  const x = Math.min(...displays.map((d) => d.x));
  const y = Math.min(...displays.map((d) => d.y));
  const win = new BrowserWindow({ width: 1100, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: x - 3000, y: y - 1600, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('Fixture took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message.slice(0, 600)); });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const run = (source) => win.webContents.executeJavaScript(source, true).catch((e) => { throw Error(`${e.message} in: ${source.slice(0, 200)}`); });
  const wait = async (source, what = source) => { for (let i = 0; i < 80; i++) { if (await run(source)) return; await sleep(100); } throw Error(`Timed out: ${what}`); };
  const ok = (cond, message) => { assert(cond, message); report.checks.push(message); };
  const press = (label) => run(`(() => { const b = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${js(label)}); if (!b) throw Error(${js('No button ' + label)}); b.click(); })()`);
  const pressDialog = (label) => run(`(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === ${js(label)}); if (!b) throw Error(${js('No dialog button ' + label)}); b.click(); })()`);
  const has = (label) => run(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === ${js(label)})`);
  const text = () => run('document.body.innerText');
  const fill = async (selector, value) => { await run(`(() => { const i = document.querySelector(${js(selector)}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${js(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); })()`); await sleep(150); };
  const calls = () => run('fixture.fx.calls');
  const shot = async (name, selector) => {
    win.webContents.invalidate();
    await run('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    await sleep(250);
    let rect;
    if (selector) {
      rect = await run(`(() => { const e = document.querySelector(${js(selector)}); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); const pad = 16; const x = Math.max(0, Math.floor(r.x - pad)); const y = Math.max(0, Math.floor(r.y - pad)); return { x, y, width: Math.min(innerWidth - x, Math.ceil(r.width + 2 * pad)), height: Math.ceil(r.height + 2 * pad) }; })()`);
      await sleep(250);
    }
    const img = await win.capturePage(rect, { stayHidden: true });
    assert(!img.isEmpty(), `Empty capture ${name}`);
    const file = path.join(out, `${name}.png`);
    fs.writeFileSync(file, img.toPNG());
    report.captures.push({ file, size: img.getSize() });
  };
  const settle = () => run("document.head.insertAdjacentHTML('beforeend', '<style>*, *::before, *::after { animation: none !important; transition: none !important; }</style>')");
  try {
    const bounds = win.getBounds();
    report.background = { bounds, visible: win.isVisible(), focused: win.isFocused(), focusable: win.isFocusable() };
    assert(!report.background.visible && !report.background.focused && !report.background.focusable && bounds.x + bounds.width < x && bounds.y + bounds.height < y, 'Fixture must start hidden, non-focusable, and off display');
    // The marks are local files the page loads from beside it.
    fs.cpSync(path.join(__dirname, '../src/renderer/public/providers'), path.join(out, 'providers'), { recursive: true });
    await win.loadFile(path.join(out, 'index.html'));
    await wait('!!window.fixture');
    await settle();

    // The Model server section: before (no action) and after (Use with OpenClaw beside the address).
    await run('fixture.mountModels()');
    await wait("!!document.querySelector('[data-model-server]')");
    await sleep(500);
    for (const theme of ['dark', 'light']) {
      await run(`fixture.theme(${js(theme)})`);
      for (const width of [1100, 390]) {
        win.setContentSize(width, 900);
        await sleep(400);
        await shot(`server-header-${theme}-${width}`, '[data-model-server]');
      }
    }
    if (baseline) {
      ok(!(await text()).includes('Use with OpenClaw'), 'The base revision has no OpenClaw action');
      fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
      return;
    }

    await run("fixture.theme('dark')");
    win.setContentSize(1100, 900);
    await wait("!!document.querySelector('[data-use-with-openclaw]')", 'the Use with OpenClaw button');
    ok(await has('Use with OpenClaw'), 'The Model server section offers Use with OpenClaw');
    ok(!(await has('Undo')), 'There is no Undo before Nekko has written anything');

    // The dialog: the change, the file, a backup note, and the key hidden.
    await press('Use with OpenClaw');
    await wait("!!document.querySelector('[role=dialog] [data-app-config-diff]')", 'the diff');
    const dialog = () => run("document.querySelector('[role=dialog]').innerText");
    let t = await dialog();
    ok(t.includes('C:\\Users\\you\\.openclaw\\openclaw.json'), 'The dialog names the file');
    ok(t.includes('A copy of the file is saved beside it first'), 'The dialog says a backup comes first');
    ok(!t.includes('7f3a9c1e5d2b4a68') && t.includes('••••••••'), 'The key is hidden in the diff');
    ok(await run("document.querySelectorAll('[data-diff-line=add]').length > 5 && document.querySelectorAll('[data-diff-line=del]').length === 0"), 'Without the default switch the diff only adds');
    ok(await run("[...document.querySelectorAll('[data-diff-line=ctx]')].some((l) => l.textContent.includes('moonshot'))"), 'The neighbouring provider is shown untouched, as context');
    await shot('dialog-use-nekko-dark-1100', '[role=dialog]');
    win.setContentSize(390, 900);
    await sleep(400);
    await shot('dialog-use-nekko-dark-390', '[role=dialog]');
    await run("fixture.theme('light')");
    win.setContentSize(1100, 900);
    await sleep(400);
    await shot('dialog-use-nekko-light-1100', '[role=dialog]');
    await run("fixture.theme('dark')");

    // The default switch changes the plan.
    await run("document.querySelector('[role=dialog] [role=switch], [role=dialog] input[type=checkbox]').click()");
    await wait("[...document.querySelectorAll('[data-diff-line=del]')].some((l) => l.textContent.includes('anthropic/claude-sonnet-4-5'))", 'the default-model change');
    ok(true, 'Turning on the default switch shows the default model changing');
    await shot('dialog-use-nekko-default-dark-1100', '[role=dialog]');

    // Writing: the reviewed plan's fingerprint goes back, then the section reflects it.
    await pressDialog('Write to OpenClaw');
    await wait("!document.querySelector('[role=dialog]')", 'the dialog to close');
    const applied = (await calls()).find((c) => c.apply === 'use-nekko');
    ok(applied && applied.options.makeDefault === true && /^[0-9a-f]{16}$/.test(applied.fingerprint), 'Apply carries the options and the reviewed fingerprint');
    await wait("[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Undo')", 'Undo to appear');
    ok(await has('Update OpenClaw'), 'The action becomes Update OpenClaw once written');
    await shot('server-header-applied-dark-1100', '[data-model-server]');

    // Undo shows its diff too.
    await press('Undo');
    await wait("!!document.querySelector('[role=dialog] [data-app-config-diff]')", 'the undo diff');
    t = await dialog();
    ok(t.includes('Removed models.providers.nekko.') && t.includes('back to what it was'), 'Undo says what it removes and restores');
    ok(!t.includes('7f3a9c1e5d2b4a68'), 'The undo diff hides the key as well');
    await shot('dialog-undo-dark-1100', '[role=dialog]');
    await pressDialog('Undo');
    await wait("!document.querySelector('[role=dialog]')", 'the undo dialog to close');
    await wait("[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Use with OpenClaw')", 'the button to reset');
    ok(!(await has('Undo')), 'Undo goes away once undone');

    // The plain refusals: no models, and a server that is off.
    await run('fixture.fx.noModels = true');
    await press('Use with OpenClaw');
    await wait("!!document.querySelector('[data-app-config-error]')", 'the no-models message');
    t = await dialog();
    ok(t.includes('has no models yet') && !(await run("!!document.querySelector('[data-app-config-write]')")), 'With no models the dialog says so and offers no write');
    await shot('dialog-no-models-dark-1100', '[role=dialog]');
    await pressDialog('Close');
    await run('fixture.fx.noModels = false; fixture.fx.running = false');
    await press('Use with OpenClaw');
    await wait("!!document.querySelector('[role=dialog] [data-app-config-diff]')");
    t = await dialog();
    ok(t.includes('Model Server is not running right now'), 'A stopped Model Server is called out');
    await shot('dialog-not-running-dark-1100', '[role=dialog]');
    await pressDialog('Cancel');
    await run('fixture.fx.running = true');

    // The OpenClaw gateway preset.
    for (const config of ['on', 'off']) {
      await run(`fixture.fx.config = ${js(config)}; fixture.mountPreset()`);
      await wait("!!document.querySelector('input[type=password]')", 'the preset form');
      await sleep(300);
      t = await text();
      ok(t.includes('OpenClaw gateway') && t.includes('Gateway token') && t.includes('(optional)'), `Preset (${config}) asks for the gateway token, which may be empty`);
      ok(await run("[...document.querySelectorAll('.provider-setup-heading img')].some((i) => i.src.includes('openclaw.svg') && i.complete && i.naturalWidth > 0)"), 'The preset shows the OpenClaw mark');
      ok(await run("!!document.querySelector('details.provider-setup-more')"), 'The address sits under Connection settings');
      if (config === 'on') ok(!(await run("!!document.querySelector('[data-openclaw-notice]')")), 'No notice while the chat endpoint is on');
      for (const [theme, width] of [['dark', 1100], ['light', 1100], ['dark', 390]]) {
        await run(`fixture.theme(${js(theme)})`);
        win.setContentSize(width, 900);
        await sleep(400);
        await shot(`preset-${config}-${theme}-${width}`, '.models-providers');
      }
      win.setContentSize(1100, 900);
      await run("fixture.theme('dark')");
    }
    ok(await run("document.querySelector('[data-openclaw-notice]')?.dataset.openclawNotice === 'off'"), 'A config with the endpoint off shows the notice');
    await press("Turn it on in OpenClaw's config");
    await wait("!!document.querySelector('[role=dialog] [data-app-config-diff]')", 'the enable diff');
    t = await dialog();
    ok(t.includes('chatCompletions') && t.includes('Restart the OpenClaw gateway'), 'The enable dialog names the key and the restart');
    ok(await run("document.querySelectorAll('[data-diff-line=add]').length > 0 && document.querySelectorAll('[data-diff-line=del]').length === 0"), 'Enabling only adds the one key');
    await shot('dialog-enable-gateway-dark-1100', '[role=dialog]');
    await pressDialog('Write to OpenClaw');
    await wait("document.querySelector('[data-openclaw-notice]')?.dataset.openclawNotice === 'on'", 'the on notice');
    await shot('preset-turned-on-dark-1100', '.models-providers');
    await press('Undo');
    await wait("!!document.querySelector('[role=dialog] [data-app-config-diff]')", 'the undo of the endpoint');
    await pressDialog('Undo');
    await wait("document.querySelector('[data-openclaw-notice]')?.dataset.openclawNotice === 'off'", 'the off notice again');

    // Connecting saves the gateway as an OpenAI-compatible provider that pins openclaw/default.
    await run('fixture.fx.config = "on"; fixture.fx.applied["enable-gateway"] = false; fixture.fx.calls.length = 0; fixture.mountPreset()');
    await wait("!!document.querySelector('input[type=password]')");
    await fill('input[type=password]', 'gateway-token-for-the-fixture');
    await press('Connect');
    await wait('fixture.fx.saved.length === 1', 'the provider to save');
    const saved = await run('fixture.fx.saved[0]');
    ok(saved.kind === 'openai-compat' && saved.baseUrl === 'http://127.0.0.1:18789/v1' && saved.customModelId === 'openclaw/default' && saved.apiKey === 'gateway-token-for-the-fixture' && saved.auth === 'apikey', 'Connect saves an OpenAI-compatible provider pinned to openclaw/default with the token as its key');

    // A 404 from a gateway whose config Nekko cannot find: say why, name the key.
    await run('fixture.fx.config = "missing"; fixture.fx.testFailure = "HTTP 404"; fixture.fx.saved.length = 0; fixture.mountPreset()');
    await wait("!!document.querySelector('input[type=password]')");
    await press('Connect');
    await wait("document.querySelector('[data-openclaw-notice]')?.dataset.openclawNotice === 'off'", 'the 404 notice');
    t = await text();
    ok(t.includes('The gateway answered 404: its chat endpoint is off.') && t.includes('gateway.http.endpoints.chatCompletions.enabled'), 'A 404 says the endpoint is off and names the key to set');
    ok(!(await has("Turn it on in OpenClaw's config")), 'With no readable config there is no button that could not work');
    ok(await run('fixture.fx.saved.length === 0'), 'A failed check never saves');
    await shot('preset-404-dark-1100', '.models-providers');

    // A config that does not parse is reported, not guessed at.
    await run('fixture.fx.config = "broken"; fixture.fx.testFailure = ""; fixture.mountPreset()');
    await wait("document.querySelector('[data-openclaw-notice]')?.dataset.openclawNotice === 'unreadable'", 'the unreadable notice');
    await shot('preset-unreadable-dark-1100', '.models-providers');

    // Layout: nothing overflows at phone width.
    win.setContentSize(390, 900);
    await sleep(300);
    ok(await run('document.documentElement.scrollWidth <= innerWidth'), 'No page overflow at 390px');
    ok(report.errors.length === 0, `No console errors: ${report.errors.join(' | ')}`);
  } catch (error) {
    report.errors.push(String(error && error.stack || error));
    try { report.lastText = (await text()).slice(0, 1500); await shot('failure'); } catch { /* the page is gone */ }
    process.exitCode = 1;
  } finally {
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ checks: report.checks.length, captures: report.captures.length, errors: report.errors }, null, 2));
    if (report.errors.length) process.exitCode = 1;
    app.quit();
  }
});
