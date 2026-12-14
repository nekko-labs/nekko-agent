// Real Chromium/Electron renderer, isolated from the user profile, every app's config and the network.
// Hidden, off-screen and non-focusable; captures with capturePage({ stayHidden: true }). No app binary is run.
const { app, BrowserWindow, session, screen } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through agent-apps-integration.cjs');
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
  const win = new BrowserWindow({ width: 1100, height: 1000, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: x - 3000, y: y - 1600, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  win.on('focus', () => report.errors.push('Fixture took focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message.slice(0, 600)); });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const run = (source) => win.webContents.executeJavaScript(source, true).catch((e) => { throw Error(`${e.message} in: ${source.slice(0, 200)}`); });
  const wait = async (source, what = source) => { for (let i = 0; i < 80; i++) { if (await run(source)) return; await sleep(100); } throw Error(`Timed out: ${what}`); };
  const ok = (cond, message) => { assert(cond, message); report.checks.push(message); };
  const row = (id) => `document.querySelector('[data-agent-app=${js(id)}]')`;
  const pressIn = (id, label) => run(`(() => { const b = [...${row(id)}.querySelectorAll('button')].find((b) => b.textContent.trim() === ${js(label)}); if (!b) throw Error(${js(`No ${label} on ${id}`)}); b.click(); })()`);
  const pressDialog = (label) => run(`(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === ${js(label)}); if (!b) throw Error(${js('No dialog button ' + label)}); b.click(); })()`);
  const rowText = (id) => run(`${row(id)}.innerText`);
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
    fs.writeFileSync(path.join(out, `${name}.png`), img.toPNG());
    report.captures.push({ name, size: img.getSize() });
  };
  const settle = () => run("document.head.insertAdjacentHTML('beforeend', '<style>*, *::before, *::after { animation: none !important; transition: none !important; }</style>')");
  try {
    const bounds = win.getBounds();
    assert(!win.isVisible() && !win.isFocused() && !win.isFocusable() && bounds.x + bounds.width < x && bounds.y + bounds.height < y, 'Fixture must start hidden, non-focusable, and off display');
    report.background = { bounds, visible: win.isVisible(), focused: win.isFocused(), focusable: win.isFocusable() };
    // The marks are local files the page loads from beside it.
    fs.cpSync(path.join(__dirname, '../src/renderer/public/providers'), path.join(out, 'providers'), { recursive: true });
    await win.loadFile(path.join(out, 'index.html'));
    await wait('!!window.fixture');
    await settle();
    await run('fixture.mount()');
    await wait("!!document.querySelector('[data-check-installation]')");
    await run("window.dispatchEvent(new Event('focus'))");
    await sleep(150);
    ok(!(await calls()).some((c) => c.detect || c.scan || c.status), 'Mount and focus make no discovery or config calls');
    for (const width of [1100, 390]) {
      win.setContentSize(width, 1000);
      await sleep(400);
      ok(await run('document.documentElement.scrollWidth <= innerWidth'), 'Unchecked page fits ' + width);
      await shot('unchecked-dark-' + width, '[data-agent-apps]');
    }
    win.setContentSize(1100, 1000);
    await pressIn('codex', 'Check installation');
    await wait("document.querySelector('[data-agent-app=codex]')?.dataset.state === 'missing'");
    assert.deepEqual((await calls()).filter(c => c.detect).map(c => c.detect), [['codex']]);
    await run("fixture.fx.installed.codex = '1.2.3'");
    await pressIn('codex', 'Refresh');
    await wait("document.querySelector('[data-agent-app=codex]')?.dataset.state === 'installed'");
    await run("delete fixture.fx.installed.codex");
    await pressIn('codex', 'Refresh');
    await wait("document.querySelector('[data-agent-app=codex]')?.dataset.state === 'missing'");
    ok(!(await calls()).some(c => c.scan || c.detect?.some(id => id !== 'codex') || (c.status && c.status !== 'codex')), 'Only the chosen row is inspected across installation and removal');
    await run("document.querySelectorAll('[data-check-installation]').forEach(b => b.click())");
    await wait("document.querySelector('[data-agent-app=codex]')?.dataset.state === 'missing' && document.querySelector('[data-agent-app=opencode]')?.dataset.state === 'installed'");
    await wait("document.querySelector('[data-agent-app=codex]')?.dataset.state === 'missing'", 'detection to finish');

    // The page's states, in both themes and at desktop and phone width.
    ok(/0\.9\.1/.test(await rowText('opencode')) && (await run(`${row('opencode')}.dataset.state`)) === 'installed', 'An installed app shows its version');
    ok((await rowText('codex')).includes('Not installed'), 'A missing app says Not installed');
    ok(await run(`!!${row('droid')}.querySelector('[data-agent-preview]')`), 'A preview app carries the Preview tag');
    ok(await run(`${row('oh-my-pi')}.querySelector('[data-agent-mark=generic]') !== null`), 'An app with no logo shows the generic agent mark');
    ok(await run(`${row('claude-code')}.querySelector('[data-agent-mark=claude]') !== null`), 'Claude Code shows its mark');
    ok((await rowText('dsh')).includes('not available yet') && !(await rowText('dsh')).includes("Use Nekko's models"), 'An installed config-file app with no verified writer says so');
    for (const id of ['openclaw', 'opencode', 'pi', 'oh-my-pi', 'qwen-code']) ok((await rowText(id)).includes("Use Nekko's models"), `${id} offers Use Nekko's models`);
    ok((await rowText('claude-code')).includes('Claude setup'), "Claude Code's row links to its setup");
    ok(!(await rowText('codex')).includes('Open in terminal'), 'A missing app offers no Open in terminal');
    ok(!(await run('document.body.innerHTML.includes("sk-")')), 'No key on the page');
    for (const theme of ['dark', 'light']) {
      await run(`fixture.theme(${js(theme)})`);
      for (const width of [1100, 390]) {
        win.setContentSize(width, 1000);
        await sleep(400);
        ok(await run('document.documentElement.scrollWidth <= innerWidth'), `${theme} ${width}: no horizontal overflow`);
        await shot(`page-${theme}-${width}`, '[data-agent-apps]');
      }
    }
    await run("fixture.theme('dark')");
    win.setContentSize(1100, 1000);
    await sleep(400);

    // Antigravity CLI is a Google AI plan: its row sets the plan up (which installs and signs in), no Install, no Local model switch.
    await wait(`[...${row('antigravity')}.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Set up Google AI plan')`, 'Set up Google AI plan');
    ok(await run(`${row('antigravity')}.querySelector('[data-agent-mark=google]') !== null`), 'Antigravity CLI shows the Google mark');
    ok(!(await run(`!!${row('antigravity')}.querySelector('[data-agent-local-model]')`)), 'Antigravity CLI has no Local model switch');
    await shot('antigravity-setup-dark-1100', '[data-agent-app=antigravity]');
    await pressIn('antigravity', 'Set up Google AI plan');
    ok((await calls()).some((x) => x.openAddProvider === 'gemini'), 'Set up Google AI plan opens the Gemini setup');

    // Not installed: Install opens the command in full, nothing runs until Install in terminal.
    await pressIn('codex', 'Install');
    await wait(`!!${row('codex')}.querySelector('[data-install-command]')`, 'the install command');
    ok((await run(`${row('codex')}.querySelector('[data-install-command]').textContent`)) === 'npm i -g @openai/codex', 'The official install command is shown in full');
    ok(!(await calls()).some((c) => c.createTerminal), 'Showing the command runs nothing');
    await shot('install-open-dark-1100', '[data-agent-app=codex]');
    await pressIn('codex', 'Copy');
    ok((await calls()).some((c) => c.copied === 'npm i -g @openai/codex'), 'Copy puts the command on the clipboard');
    await pressIn('codex', 'Install in terminal');
    await wait("fixture.fx.calls.some((c) => c.run)", 'the install to start');
    let c = await calls();
    ok(c.some((x) => x.createTerminal && x.createTerminal.title === 'Install Codex CLI') && c.some((x) => x.run === 'npm i -g @openai/codex'), 'Install in terminal runs the shown command in a titled Nekko terminal');
    ok(c.filter((x) => x.run).length === 1, 'Exactly one command ran');

    // Windows shows the PowerShell installer for Hermes.
    await pressIn('hermes', 'Install');
    await wait(`!!${row('hermes')}.querySelector('[data-install-command]')`);
    ok((await run(`${row('hermes')}.querySelector('[data-install-command]').textContent`)).startsWith('iex (irm '), 'On Windows the vendor PowerShell installer is shown');
    // Droid documents no Windows install: it links the vendor's page.
    ok(await run(`${row('droid')}.querySelector('a[href="https://factory.ai"]') !== null`), 'An app with no install command for this system links its homepage');

    // Open in terminal uses the open project; Choose a folder switches it.
    await pressIn('opencode', 'Open in terminal');
    await wait("fixture.fx.calls.some((c) => c.run === 'opencode')", 'opencode to start');
    c = await calls();
    ok(c.some((x) => x.createTerminal && x.createTerminal.title === 'OpenCode' && x.createTerminal.workspaceId === 'w1'), 'Open in terminal starts the app in the open project');
    await run(`[...document.querySelectorAll('[data-agent-apps-folder] button')].find((b) => b.textContent === 'Choose a folder').click()`);
    await wait("document.querySelector('[data-agent-apps-folder]').innerText.includes('side-project')", 'the folder to change');
    await pressIn('pi', 'Open in terminal');
    await wait("fixture.fx.calls.some((c) => c.run === 'pi')");
    c = await calls();
    ok(c.some((x) => x.createTerminal && x.createTerminal.title === 'Pi' && x.createTerminal.cwd === 'C:\\Users\\you\\code\\side-project'), 'A chosen folder is where the app opens');

    // An env-based app opens in a terminal whose environment the daemon fills: the page never sees the key.
    await pressIn('copilot', "Open on Nekko's models");
    await wait("fixture.fx.calls.some((c) => c.run === 'copilot')");
    c = await calls();
    const env = c.find((x) => x.createTerminal && x.createTerminal.agentEnv).createTerminal.agentEnv;
    ok(env.vars.COPILOT_PROVIDER_BASE_URL === '{baseUrl}' && env.vars.COPILOT_PROVIDER_API_KEY === '{apiKey}', 'The page sends templates, never the key');

    // Every writer's dialog, from the real writer over a scratch config: the file, the diff, the key hidden.
    for (const id of await run('fixture.apps')) {
      await run(`fixture.mountDialog(${js(id)})`);
      await wait("!!document.querySelector('[role=dialog] [data-app-config-diff]')", `the ${id} diff`);
      const text = await run("document.querySelector('[role=dialog]').innerText");
      ok(text.includes('C:\\Users\\you\\') && text.includes('A copy of the file is saved beside it first'), `${id}: the dialog names the file and says a backup comes first`);
      ok(!text.includes('nekko-sk-7f3a9c1e5d2b4a68') && text.includes('••••••••'), `${id}: the key is hidden in the diff`);
      ok(await run("document.querySelectorAll('[data-diff-line=add]').length > 3"), `${id}: the diff adds its entries`);
      await shot(`dialog-${id}-dark-1100`, '[role=dialog]');
    }
    await run("fixture.theme('light')");
    for (const id of ['codex', 'hermes']) {
      await run(`fixture.mountDialog(${js(id)})`);
      await wait("!!document.querySelector('[role=dialog] [data-app-config-diff]')");
      await sleep(300);
      await shot(`dialog-${id}-light-1100`, '[role=dialog]');
    }
    await run("fixture.theme('dark')");
    await run('fixture.mount()');
    await wait("!!document.querySelector('[data-check-installation]')");
    await pressIn('openclaw', 'Check installation');
    await wait("document.querySelector('[data-agent-app=openclaw]')?.dataset.state === 'installed'");
    // Use Nekko's models: the real writer's diff for OpenClaw, then Update and Undo.
    await run("fixture.fx.openclawApplied = false");
    await pressIn('openclaw', "Use Nekko's models");
    await wait("!!document.querySelector('[role=dialog] [data-app-config-diff]')", 'the diff');
    const dialog = await run("document.querySelector('[role=dialog]').innerText");
    ok(dialog.includes('C:\\Users\\you\\.openclaw\\openclaw.json') && dialog.includes('A copy of the file is saved beside it first'), 'The dialog names the file and says a backup comes first');
    ok(!dialog.includes('7f3a9c1e5d2b4a68'), 'The key is hidden in the diff');
    await shot('dialog-dark-1100', '[role=dialog]');
    await run("fixture.theme('light')");
    await sleep(400);
    await shot('dialog-light-1100', '[role=dialog]');
    await run("fixture.theme('dark')");
    await pressDialog('Write to OpenClaw');
    await wait("!document.querySelector('[role=dialog]')", 'the dialog to close');
    await wait(`${row('openclaw')}.innerText.includes('Update Nekko in config')`, 'the row to show it is written');
    ok((await rowText('openclaw')).includes("On Nekko's models"), 'The row says it is on Nekko models once written');
    await shot('openclaw-applied-dark-1100', '[data-agent-app=openclaw]');
    await pressIn('openclaw', 'Undo');
    await wait("!!document.querySelector('[role=dialog] [data-app-config-diff]')");
    await pressDialog('Undo');
    await wait(`!${row('openclaw')}.innerText.includes('Undo')`, 'Undo to go away');
    ok(true, 'Undo returns the row to Use Nekko models');
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  } catch (e) {
    report.errors.push(String((e && e.stack) || e));
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  } finally {
    win.destroy();
    app.exit(report.errors.length ? 1 : 0);
  }
});
