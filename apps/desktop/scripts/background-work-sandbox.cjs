// Hidden synthetic evidence for the background-work list (#3781).
// NEKKO_FIXTURE=background-work-fixture.tsx NEKKO_SANDBOX=background-work-sandbox.cjs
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

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((request, done) => done({ cancel: !/^(file:|data:|blob:)/.test(request.url) }));
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  const bounds = screen.getAllDisplays().map((display) => display.bounds);
  const report = { checks: [], failed: [], errors: [] };
  const win = new BrowserWindow({
    width: 760, height: 620, useContentSize: true, show: false, focusable: false, skipTaskbar: true,
    x: Math.min(...bounds.map((b) => b.x)) - 1600, y: Math.min(...bounds.map((b) => b.y)) - 1600,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win.on('focus', () => report.errors.push('Fixture took focus'));
  win.webContents.on('console-message', (details) => { if (details.level === 'error') report.errors.push(details.message); });
  await win.loadFile(path.join(out, 'index.html'));
  win.showInactive();
  for (const width of [760, 420]) {
    const run = (source) => win.webContents.executeJavaScript(source, true);
    const check = async (name, source) => { (await run(source) ? report.checks : report.failed).push(`${name} (${width})`); };
    try {
      win.setContentSize(width, 620);
      await sleep(1200);
      const frame = (label) => `document.querySelector('[data-frame="${label}"]')`;
      if (!process.env.NEKKO_TEST_REVISION) {
        await check('counts commands and watches by kind', `${frame('Background commands and a watch')}.textContent.includes('Waiting on 2 background commands and 1 watch')`);
        await check('each row has a status glyph and its status', `${frame('Background commands and a watch')}.querySelectorAll('[data-background-item] [role=img]').length === 3 && ${frame('Background commands and a watch')}.textContent.includes('Command · running 12m 34s')`);
        await check('a failed command says so, and is no longer waited on', `${frame('One command failed')}.textContent.includes('Command · failed: exit code 1') && ${frame('One command failed')}.textContent.includes('Waiting on 1 background command and 1 watch')`);
        await check('sub-agents and commands share one list', `${frame('Sub-agents and a command together')}.textContent.includes('Waiting on 2 sub-agents and 1 background command') && ${frame('Sub-agents and a command together')}.querySelectorAll('ul').length === 1`);
        await check('no horizontal overflow', 'document.documentElement.scrollWidth <= innerWidth');
      }
      win.webContents.invalidate();
      await sleep(300);
      fs.writeFileSync(path.join(out, `background-work-${width}.png`), (await win.capturePage(undefined, { stayHidden: true, stayAwake: false })).toPNG());
    } catch (e) {
      report.errors.push(String(e));
    }
  }
  win.destroy();
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  app.exit(report.failed.length || report.errors.length ? 1 : 0);
});
