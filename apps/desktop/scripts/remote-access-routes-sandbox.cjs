// Captures Settings > Remote access with both routes down (remote-access-routes-fixture.tsx)
// in a hidden, non-focusable window, and reports where each route's reason shows (#5161).
// Run through layout-evidence-integration.cjs with
// NEKKO_LAYOUT_FIXTURE=remote-access-routes-fixture.tsx NEKKO_LAYOUT_SANDBOX=remote-access-routes-sandbox.cjs.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { outputDir, useProfile, isolate, sleep } = require('./evidence-runtime.cjs');
const out = outputDir();
useProfile(app, out);
const label = process.env.NEKKO_TEST_LABEL || 'head';
app.whenReady().then(async () => {
  isolate(session);
  const win = new BrowserWindow({ width: 800, height: 760, useContentSize: true, show: false, focusable: false, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const report = { errors: [], captures: [], checks: {} };
  win.on('show', () => report.errors.push('Window became visible'));
  win.on('focus', () => report.errors.push('Window took focus'));
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 3) report.errors.push(message.slice(0, 200)); });
  const run = s => win.webContents.executeJavaScript(s, true);
  try {
    await win.loadFile(path.join(out, 'index.html'));
    for (let i = 0; i < 100 && !(await run("!!document.querySelector('[data-shot=\"connect-through\"]')")); i++) await sleep(100);
    await sleep(800);
    const count = text => run(`document.body.innerText.split(${JSON.stringify(text)}).length - 1`);
    report.checks.directReasonShown = await count("Can't find gomi.tailfd6474.ts.net");
    report.checks.cloudReasonShown = await count('No answer from nekko-agent-relay.fly.dev (timed out)');
    await run('document.getAnimations().forEach((a) => { try { a.finish(); } catch {} })');
    win.webContents.invalidate();
    await sleep(300);
    const f = path.join(out, `remote-access-routes-${label}.png`);
    fs.writeFileSync(f, (await win.capturePage(undefined, { stayHidden: true })).toPNG());
    report.captures.push(f);
    report.success = report.errors.length === 0;
  } catch (e) {
    report.errors.push(String(e?.stack || e));
  } finally {
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.success ? 0 : 1;
    app.exit(process.exitCode);
  }
});
