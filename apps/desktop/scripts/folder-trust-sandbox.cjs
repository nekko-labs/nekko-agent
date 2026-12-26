// Trusting a folder's own Claude Code settings from the chat: the notice, its
// review, and what it says once trusted. Real ChatPane via the layout fixture,
// synthetic bridge only. Hidden, off-screen, non-focusable.
//   NEKKO_LAYOUT_SANDBOX=folder-trust-sandbox.cjs node apps/desktop/scripts/layout-evidence-integration.cjs
// Baseline: add NEKKO_TEST_SOURCE=<base worktree>.
const { app, BrowserWindow, session, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir('Use layout-evidence-integration.cjs');
const before = !!process.env.NEKKO_TEST_SOURCE;
const shots = path.resolve(out, '../../../.shots/folder-trust');
fs.mkdirSync(shots, { recursive: true });
useProfile(app, out, { sessionData: true });
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  isolate(session, { devtools: true });
  const report = { before, checks: [], errors: [] };
  const check = (name, passed) => report.checks.push({ name, passed: !!passed });
  let win;
  const run = (js) => win.webContents.executeJavaScript(js, true);
  const capture = async (name) => {
    await sleep(400);
    win.webContents.invalidate();
    await sleep(150);
    fs.writeFileSync(path.join(shots, `${before ? 'before' : 'after'}-${name}.png`), (await win.capturePage(undefined, { stayHidden: true, stayAwake: false })).toPNG());
  };
  try {
    for (const width of [1100, 560]) {
      if (win) win.destroy();
      win = new BrowserWindow({ width, height: 760, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: Math.min(...screen.getAllDisplays().map((d) => d.bounds.x)) - 3000, y: -2000, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
      win.on('focus', () => report.errors.push('Fixture took focus'));
      await win.loadFile(path.join(out, 'index.html'));
      win.showInactive();
      await sleep(1600);
      await run(`(() => {
        const f = layoutFixture, s = f.records[0], folder = '/Users/sam/code/storefront';
        const waiting = [{ folder, files: [folder + '/.mcp.json', folder + '/.claude/settings.json'] }];
        f.bridge.claudeFolderTrust = async () => ({ waiting, trusted: [] });
        f.bridge.claudeTrustFolder = async (id, name, on) => { window.trustCall = [id, name, on]; return { waiting: [], trusted: [name] }; };
        s.messages = [{ id: 'u1', role: 'user', content: 'Check the build and tell me what fails.', createdAt: 1781690400000 }, { id: 'a1', role: 'assistant', content: 'The build passes. Two tests in the checkout fail on a missing price.', createdAt: 1781690410000 }];
        s.connectivityNotices = [{ id: 'claude_folder_settings', kind: 'folderSettings', createdAt: 1781690405000, content: 'This folder has its own Claude Code settings (hooks, MCP servers, permissions or skills that can run commands). Claude Code has not been told to trust the folder, so they were left out. To use them, run \`claude\` in the folder once and accept its trust question.' }];
        window.trustChat = s.id;
        f.putCachedSession(s); f.store.getState().setView('chat'); f.store.getState().openChatPane(s.id);
      })()`);
      await sleep(1500);
      await run(`document.querySelector('.zones-intro button[aria-label="Close"]')?.click()`);
      await sleep(1500);
      await capture(`notice-${width}`);
      if (before) continue;
      check(`asks in the chat (${width})`, await run(`!!document.querySelector('[data-folder-trust=waiting]')`));
      check(`no trust button before the review (${width})`, await run(`!document.querySelector('[data-folder-trust-accept]')`));
      await run(`document.querySelector('[data-folder-trust-review]').click()`);
      await sleep(300);
      await run(`document.querySelector('[data-folder-trust-accept]').scrollIntoView({ block: 'center' })`);
      check(`names the files (${width})`, await run(`document.querySelector('[data-folder-trust]').textContent.includes('.claude/settings.json')`));
      check(`no horizontal overflow (${width})`, await run(`document.documentElement.scrollWidth <= innerWidth`));
      await capture(`review-${width}`);
      await run(`document.querySelector('[data-folder-trust-accept]').click()`);
      await sleep(400);
      check(`trusts that folder for that chat (${width})`, await run(`JSON.stringify(window.trustCall) === JSON.stringify([window.trustChat, '/Users/sam/code/storefront', true])`));
      check(`says when it applies (${width})`, await run(`!!document.querySelector('[data-folder-trust=done]')`));
      await capture(`trusted-${width}`);
    }
  } catch (e) { report.errors.push(String(e.stack || e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  app.exit(report.errors.length || report.checks.some((c) => !c.passed) ? 1 : 0);
});
