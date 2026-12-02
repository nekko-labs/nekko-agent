// The real Changes pane in a hidden, off-screen, non-focusable Electron window: Revert file
// and Revert all offer Undo, write the originals only once the toast leaves, and leave a
// file the agent edited again in the meantime (#2406).
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.NEKKO_INTEGRATION_OUT;
if (!out) throw Error('Run through layout-evidence-integration.cjs');
app.setPath('userData', path.join(out, 'profile'));
app.setPath('sessionData', path.join(out, 'profile'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((r, done) => done({ cancel: !/^(file:|data:|blob:)/.test(r.url) }));
  session.defaultSession.setPermissionRequestHandler((_c, _p, done) => done(false));
  const win = new BrowserWindow({ width: 760, height: 760, useContentSize: true, show: false, focusable: false, skipTaskbar: true, x: -12000, y: -12000, webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  const report = { checks: [], errors: [] };
  win.on('focus', () => report.errors.push('Unexpected window focus'));
  win.webContents.on('console-message', (e) => { if (e.level === 'error') report.errors.push(e.message); });
  const run = (code) => win.webContents.executeJavaScript(code, true);
  const wait = async (src) => { for (let i = 0; i < 80; i++) { if (await run(src)) return true; await sleep(100); } return false; };
  const check = async (name, src) => { const ok = await wait(src); report.checks.push(`${ok ? 'ok' : 'FAIL'} ${name}`); if (!ok) report.errors.push(name); };
  const shot = async (name) => { win.webContents.invalidate(); await sleep(200); fs.writeFileSync(path.join(out, name + '.png'), (await win.capturePage(undefined, { stayHidden: true })).toPNG()); };
  const clickText = (text, n = 0) => run(`[...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === ${JSON.stringify(text)})[${n}].click()`);
  const rows = `[...document.querySelectorAll('[data-quiet-row] .truncate')].map((e) => e.textContent).join(',')`;
  const undo = (msg) => `[...document.querySelectorAll('[data-toast-action]')].find((b) => b.textContent === 'Undo' && b.closest('[data-toast]').innerText.includes(${JSON.stringify(msg)}))`;
  try {
    await win.loadFile(path.join(out, 'index.html'));
    await check('both files are listed', `${rows} === 'app.ts,README.md'`);
    await shot('diff-revert-before');
    await clickText('Revert file', 0);
    await check('Revert file hides the file at once and writes nothing yet', `${rows} === 'README.md' && fixture.writes.length === 0`);
    await check('a toast offers Undo', `!!(${undo('Reverted app.ts.')})`);
    await shot('diff-revert-undo-toast');
    await run(`(${undo('Reverted app.ts.')}).click()`);
    await check('Undo brings it back and writes nothing', `${rows} === 'app.ts,README.md' && fixture.writes.length === 0`);
    await clickText('Revert all');
    await check('Revert all hides every file and writes nothing yet', `${rows} === '' && fixture.writes.length === 0 && !!(${undo('Reverted 2 files.')})`);
    await sleep(5600);
    await check('once the toast leaves, both originals are written and the list is empty', `fixture.writes.join(',') === '/repo/src/app.ts=38,/repo/README.md=7' && document.body.innerText.includes('No pending changes')`);
    await run('fixture.reset()');
    await check('reset', `${rows} === 'app.ts,README.md'`);
    await clickText('Revert file', 0);
    await run(`fixture.agentEdits('/repo/src/app.ts')`);
    await sleep(5600);
    await check('a file the agent changed again is not written, comes back, and says why', `fixture.writes.length === 0 && ${rows}.startsWith('app.ts') && [...document.querySelectorAll('[data-toast=error]')].some((t) => t.innerText.includes('app.ts changed again, so it was not reverted.'))`);
    await shot('diff-revert-changed-again');
  } catch (e) { report.errors.push(String(e.stack || e)); }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  win.destroy(); app.exit(report.errors.length ? 1 : 0);
});
