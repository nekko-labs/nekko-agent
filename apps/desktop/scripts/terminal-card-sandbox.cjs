// Hidden synthetic evidence for the live terminal card (#3783).
// NEKKO_FIXTURE=terminal-card-fixture.tsx NEKKO_SANDBOX=terminal-card-sandbox.cjs
// node apps/desktop/scripts/chat-search-integration.cjs
// Off-screen, non-focusable, its own profile, network blocked.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Launch through chat-search-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'profile'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const before = !!process.env.NEKKO_TEST_REVISION;

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((request, done) => done({ cancel: !/^(file:|data:|blob:)/.test(request.url) }));
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  const bounds = screen.getAllDisplays().map((display) => display.bounds);
  const report = { checks: [], failed: [], errors: [] };
  const win = new BrowserWindow({
    width: 900, height: 900, useContentSize: true, show: false, focusable: false, skipTaskbar: true,
    x: Math.min(...bounds.map((b) => b.x)) - 1600, y: Math.min(...bounds.map((b) => b.y)) - 1600,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win.on('focus', () => report.errors.push('Fixture took focus'));
  win.webContents.on('console-message', (details) => { if (details.level === 'error') report.errors.push(details.message); });
  const run = (source) => win.webContents.executeJavaScript(source, true);
  const check = async (name, source) => { (await run(source) ? report.checks : report.failed).push(name); };
  const capture = async (name) => {
    win.webContents.invalidate();
    await sleep(300);
    fs.writeFileSync(path.join(out, name + '.png'), (await win.capturePage(undefined, { stayHidden: true, stayAwake: false })).toPNG());
  };
  const frame = (id) => `document.querySelector('[data-frame="${id}"]')`;
  try {
    await win.loadFile(path.join(out, 'index.html'));
    win.showInactive();
    await sleep(1200);
    // Open the settled rows, the way a person checks a command's output.
    // The group opens first, then its row.
    for (const id of ['done', 'failed']) for (let i = 0; i < 3; i++) { await run(`${frame(id)}.querySelector('button[aria-expanded="false"]')?.click()`); await sleep(150); }
    if (before) {
      // The before renderer keeps a running row closed: open it too, to show what it offered.
      for (let i = 0; i < 3; i++) { await run(`${frame('live')}.querySelector('button[aria-expanded="false"]')?.click()`); await sleep(150); }
    }
    await sleep(400);
    // Output arriving while the command runs, then Claude Code naming its task.
    const lines = ['\\u001b[1mBenchmark pipeline\\u001b[0m tier 1 + tier 2\\r\\n', '\\u001b[32m✓\\u001b[0m warmup (12 models)\\r\\n', '\\u001b[32m✓\\u001b[0m tier 1: 48/48 cases\\r\\n', '\\u001b[33m…\\u001b[0m tier 2: case 17/64 (qwen3-32b, 41.8 tok/s)\\r\\n'];
    for (const chunk of lines) { await run(`terminalCard.emit({ type: 'tool_output_chunk', toolCallId: 'toolu_bench', chunk: '${chunk}' })`); await sleep(120); }
    await run(`terminalCard.emit({ type: 'tool_task_started', toolCallId: 'toolu_bench', taskId: 'task_b3' })`);
    await sleep(800);
    if (!before) {
      await check('a running command opens as a raised live card', `!!${frame('live')}.querySelector('[data-tool-shell-card][data-live]')`);
      await check('its output streams into a terminal', `${frame('live')}.querySelector('[data-shell-xterm]')?.textContent.includes('tier 2: case 17/64')`);
      await check('a Claude Code task offers Background and Stop task', `[...${frame('live')}.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Background') && [...${frame('live')}.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Stop task')`);
      await check('a finished command settles flat with the done glyph', `!${frame('done')}.querySelector('[data-live]') && !!${frame('done')}.querySelector('[data-tool-shell-card] [aria-label="Done"]') && ${frame('done')}.textContent.includes('Finished \`dev\` profile')`);
      await check('a failed command shows the error glyph', `!!${frame('failed')}.querySelector('[data-tool-shell-card] [aria-label="Stopped on an error"]')`);
    }
    await capture('terminal-card');
    if (!before) {
      await run(`[...${frame('live')}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Stop task').click()`);
      await run(`[...${frame('live')}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Background').click()`);
      await sleep(200);
      await check('Stop task and Background reach the bridge for this call', `JSON.stringify(terminalCard.calls()) === JSON.stringify([['stopTask', 'chat-fixture', 'toolu_bench'], ['backgroundTask', 'chat-fixture', 'toolu_bench']])`);
    }
  } catch (e) {
    report.errors.push(String(e));
  }
  win.destroy();
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  app.exit(report.failed.length || report.errors.length ? 1 : 0);
});
